// campose.js - where a camera that has never been lined up most likely looks, from the roads around it.
//
// A new camera has no calibration, and the road-paint match alone picks the wrong heading about half the time
// (local-work/calbench/NOTES.md: right heading <= 25 deg on 4/14; but it IS among the paint's runner-ups on 10/14).
// The missing signal is a heading prior: traffic cameras look along a road, almost always the one in their name.
// Checked against Justin's hand-set views (shared-calib.json, the ones inside the bundled OSM areas; posetest.js):
// the hand heading is within 30 deg of one of the first two road directions listed here on ~70% of views and of
// the first four on ~80%. Which way along the road (the 180 deg choice) is NOT in the name - the NB/SB/EB/WB tags
// don't predict it - so the road-paint match settles that, searched only around these few headings.
//
//   camPriors(cam, net, g, W)   -> [{ yaw, brg, score, road, named }]   best first, distinct (>= 20 deg apart)
//   camPriorPose(cam, net, g, W, H, i) -> camera pose { x, y, h, yaw, pitch, f, roll } from prior i, or null
//   camClass(cam, net, g)       -> 'freeway' | 'street'   (sets the height / tilt / zoom defaults)
//
// cam: { name, lon, lat }. net: the sim network (net.list edges: pts in local meters, name, ref, cls, rank).
// g: the camera's listed spot in the same local meters { x, y }. Pure: no DOM, loads in node for posetest.js.

const CAMPOSE = {
  R: 80,         // roads farther than this from the listed spot are not what the camera looks along (m)
  AHEAD: 80,     // the heading points at the road this far along from where it passes the camera (m)
  SEP: 20,       // headings closer than this are one candidate (deg)
  MAX: 6,
  // zoom range a guided aim may search either side of the starting view. The paint score always likes a wider view,
  // so with x3 most aims ran to the 115 deg cap and came out skewed (calbench overlay pictures, 2026-12-16); x1.6
  // still covers 40-100 deg for a freeway camera and 47-110 deg for a street camera
  ZOOM: 1.6,
  LANE: 3.5,     // lane width for the road-map lane lines (m)
  // starting height / tilt / horizontal view from Justin's hand-set views (shared-calib.json, 146 views, median):
  // freeway cams sit higher and look flatter; street cams are on signal poles
  DEF: { freeway: { h: 19, pitch: 17, fov: 65 }, street: { h: 10, pitch: 22, fov: 75 } },
};
const CP_ABBR = { st: 'street', rd: 'road', dr: 'drive', ave: 'avenue', av: 'avenue', blvd: 'boulevard', hwy: 'highway', pkwy: 'parkway',
  ln: 'lane', ct: 'court', pl: 'place', cir: 'circle', fwy: 'freeway', expy: 'expressway', tpke: 'turnpike', n: 'north', s: 'south', e: 'east', w: 'west', mt: 'mount', ft: 'fort' };
const CP_STOP = new Set(['at', 'and', 'of', 'the', 'north', 'south', 'east', 'west', 'street', 'road', 'drive', 'avenue', 'boulevard', 'highway',
  'parkway', 'lane', 'court', 'place', 'circle', 'freeway', 'expressway', 'nb', 'sb', 'eb', 'wb', 'bound', 'northbound', 'southbound', 'eastbound',
  'westbound', 'on', 'off', 'ramp', 'corner', 'nw', 'ne', 'sw', 'se', 'exit', 'to', 'from', 'mm', 'mile', 'marker', 'near', 'cam', 'camera', 'cctv']);
// words of a name or ref, with route numbers folded together: 'I-395', 'I 395', 'RT 1', 'US 1', 'VA-27' -> 'R395', 'R1', 'R27'
function cpWords(s) {
  return String(s || '').toLowerCase().replace(/[.,()#]/g, ' ')
    .replace(/\b(?:i|us|va|md|dc|sr|ca|tx|state route|route|rt|hwy|highway|interstate|sh|cr)\s*-?\s*(\d+[a-z]?)\b/g, ' r$1 ')
    .split(/[^a-z0-9]+/).filter(Boolean).map((t) => (t in CP_ABBR ? CP_ABBR[t] : t));
}
// the roads a camera name mentions, in order: 'Army Navy Dr at South Eads St' -> [['army','navy'], ['eads']]
function cpNameParts(name) {
  return String(name || '').split(/\s+(?:at|and|@|near|&)\s+|\s*[\/&@:]\s*/i)
    .map((p) => cpWords(p).filter((t) => !CP_STOP.has(t) && !/^\d+(\.\d+)?$/.test(t))).filter((p) => p.length);
}
function cpRoadWords(e) { return new Set([...cpWords(e.ref), ...cpWords(e.name)].filter((t) => !CP_STOP.has(t))); }
const cpWrap = (a) => ((a % 360) + 360) % 360;
const cpDiff = (a, b) => Math.abs(cpWrap(a - b + 180) - 180);
function cpNearest(pts, g) {   // nearest point of a polyline to g: { d, i (segment), t, s (arc length) }
  let best = null, s = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9;
    const t = Math.max(0, Math.min(1, ((g.x - ax) * dx + (g.y - ay) * dy) / (L * L))), d = Math.hypot(ax + t * dx - g.x, ay + t * dy - g.y);
    if (!best || d < best.d) best = { d, s: s + t * L };
    s += L;
  }
  return best && { ...best, len: s };
}
function cpIndex(net) {   // edges by the node they start / end at (cached per network)
  if (net.__cpIdx && net.__cpIdx.n === net.list.length) return net.__cpIdx;
  const from = new Map(), to = new Map(), add = (m, k, e) => { if (!m.has(k)) m.set(k, []); m.get(k).push(e); };
  for (const e of net.list) if (e.pts && e.pts.length > 1) { add(from, e.from, e); add(to, e.to, e); }
  return (net.__cpIdx = { n: net.list.length, from, to });
}
// the point dist meters along the road from arc length s0 on edge e, forwards (sg 1) or backwards (sg -1); at the
// end of the piece it carries on into the piece with the same name (else the straightest), as the road does
function cpAhead(net, e, s0, sg, dist) {
  const I = cpIndex(net), seen = new Set([e]);
  let pts = sg > 0 ? e.pts : e.pts.slice().reverse(), len = 0;
  for (let i = 0; i + 1 < pts.length; i++) len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
  let s = sg > 0 ? s0 : len - s0, left = dist, cur = e;
  for (let hop = 0; hop < 12; hop++) {
    let acc = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1], L = Math.hypot(bx - ax, by - ay) || 1e-9;
      if (acc + L >= s + left) { const t = (s + left - acc) / L; return [ax + t * (bx - ax), ay + t * (by - ay)]; }
      acc += L;
    }
    left -= Math.max(0, acc - s);
    const end = pts[pts.length - 1], prev = pts[pts.length - 2], hd = Math.atan2(end[1] - prev[1], end[0] - prev[0]);
    const nb = (sg > 0 ? I.from.get(cur.to) : I.to.get(cur.from)) || [];
    let best = null;
    for (const n of nb) {
      if (seen.has(n) || (n.from === cur.to && n.to === cur.from)) continue;   // not straight back the way it came
      const q = sg > 0 ? n.pts : n.pts.slice().reverse(), h2 = Math.atan2(q[1][1] - q[0][1], q[1][0] - q[0][0]);
      const turn = Math.abs(((h2 - hd + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      const sc = turn - ((n.name && n.name === cur.name) || (n.ref && n.ref === cur.ref) ? 1 : 0);
      if (turn < Math.PI / 3 && (!best || sc < best.sc)) best = { n, q, sc };
    }
    if (!best) return [end[0] + Math.cos(hd) * left, end[1] + Math.sin(hd) * left];   // road ends: straight on
    seen.add(best.n); cur = best.n; pts = best.q; s = 0;
  }
  return pts[pts.length - 1];
}
function camPriors(cam, net, g) {
  if (!net || !net.list || !g) return [];
  const parts = cpNameParts(cam && cam.name), out = [];
  for (const e of net.list) {
    if (!e.pts || e.pts.length < 2) continue;
    const n = cpNearest(e.pts, g);
    if (!n || n.d > CAMPOSE.R) continue;
    const words = cpRoadWords(e);
    let named = 0;   // 2: the first road in the camera's name, 1: another road it names
    parts.forEach((p, k) => { if (p.some((t) => words.has(t))) named = Math.max(named, k === 0 ? 2 : 1); });
    const link = /_link$/.test(e.cls || '') ? 1 : 0, rank = (e.rank || 1) - link;
    for (const sg of [1, -1]) {   // both ways along it: a camera can look against the traffic as easily as with it
      const q = cpAhead(net, e, n.s, sg, CAMPOSE.AHEAD), dx = q[0] - g.x, dy = q[1] - g.y;
      if (Math.hypot(dx, dy) < 5) continue;
      const yaw = Math.atan2(dy, dx), brg = cpWrap(90 - (yaw * 180) / Math.PI);
      out.push({ yaw, brg, score: named * 3 + rank * 0.5 - n.d / 40, road: e.name || e.ref || e.cls, named, cls: e.cls, d: n.d });
    }
  }
  out.sort((a, b) => b.score - a.score);
  const list = [];
  for (const c of out) if (list.every((q) => cpDiff(q.brg, c.brg) >= CAMPOSE.SEP)) list.push(c);
  return list.slice(0, CAMPOSE.MAX);
}
function camClass(cam, net, g) {
  if (/\bMM\b|^\s*(I|SR|US)[-\s]?\d|\bI[-\s]\d+\b|interstate|freeway|expressway|beltway|turnpike/i.test((cam && cam.name) || '')) return 'freeway';
  const top = camPriors(cam, net, g)[0];
  return top && /^(motorway|trunk)/.test(top.cls || '') && top.d < 60 ? 'freeway' : 'street';
}
// i-th prior as a whole camera pose, with height / tilt / zoom from the class defaults (W, H: picture size in px)
function camPriorPose(cam, net, g, W, H, i = 0, list = null) {
  const L = list || camPriors(cam, net, g), c = L[i];
  if (!c) return null;
  const d = CAMPOSE.DEF[camClass(cam, net, g)], D = Math.PI / 180;
  return { x: g.x, y: g.y, h: d.h, yaw: c.yaw, pitch: d.pitch * D, roll: 0, f: W / 2 / Math.tan((d.fov / 2) * D) };
}

// Lane lines drawn from the road map: points every 0.5 m along each lane boundary of every road within R of g, in the
// same form as the aerial photo's paint points (linecal groundFeatures). Used when the aerial photo can't be had, so
// a camera can still be lined up against where its roads' lanes are. OSM centre lines are off by a few meters, so
// this is coarser than the paint; it does get the road's direction and curve right (calbench overlay pictures).
function cpLaneLines(net, g, R = 150) {
  const pts = [], seen = new Set(), LW = CAMPOSE.LANE;
  for (const e of net.list) {
    if (!e.pts || e.pts.length < 2 || (e.level || 0) !== 0) continue;
    if (!e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < R + 50)) continue;
    const nl = e.nl || 1, side = e.rev != null ? 0 : -nl / 2;   // two-way: lanes right of the line; one-way: centred
    for (let i = 0; i + 1 < e.pts.length; i++) {
      const [ax, ay] = e.pts[i], [bx, by] = e.pts[i + 1], len = Math.hypot(bx - ax, by - ay) || 1, nx = (by - ay) / len, ny = -(bx - ax) / len;
      for (let s = 0; s < len; s += 0.5) {
        const x0 = ax + ((bx - ax) * s) / len, y0 = ay + ((by - ay) * s) / len;
        if (Math.hypot(x0 - g.x, y0 - g.y) > R) continue;
        for (let k = 0; k <= nl; k++) {
          const o = (side + k) * LW, x = x0 + nx * o, y = y0 + ny * o, key = Math.round(x * 2) + ',' + Math.round(y * 2);
          if (!seen.has(key)) { seen.add(key); pts.push([x, y]); }
        }
      }
    }
  }
  return pts;
}
if (typeof module !== 'undefined' && module.exports) module.exports = { CAMPOSE, camPriors, camPriorPose, camClass, cpNameParts, cpWords, cpLaneLines };
