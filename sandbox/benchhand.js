// benchhand.js - score the automatic camera aim against Justin's hand-set views, offline.
//   NODE_PATH=<dir with jpeg-js + pngjs> node benchhand.js [--method prior,guided,...] [--only text] [--png dir] [--group hwy|int|ptz]
// Cases: every hand view that has a saved picture taken when it was set (data/calref) or since (data/handbench, from
// grabhand.js), and roads around it (data/handbench/osm, else one of the bundled areas). The automatic aim starts
// from the camera's LISTED spot, as a brand-new camera would, and never sees the hand view.
// Groups (Justin, 2026-12-16): highway (reads parallel lane lines), intersection (reads crosswalks), PTZ (left alone).
// Scores per group: heading error, where the picture's centre lands vs the hand view's (m), % within 15 deg / 25 m.
// --png dir: an overlay per case (frame with the hand view's lanes green and the auto aim's red; map beside it).
'use strict';
const fs = require('fs'), path = require('path');
const N = require('./net.js'), O = require('./osm.js'), CP = require('./campose.js'), LCm = require('./linecal.js'), AC = require('./autocal.js');
let RR = null; try { RR = require('./roadread.js'); } catch (e) { /* new reader not there yet */ }
const jpeg = require('jpeg-js'), { PNG } = require('pngjs');
const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const LOOSE = argv.includes("--loose");
const D = Math.PI / 180, DATA = path.join(__dirname, 'data');
const wrap = (a) => ((a % 360) + 360) % 360, diff = (a, b) => Math.abs(wrap(a - b + 180) - 180);
const key = (n) => String(n).replace(/[^A-Za-z0-9]+/g, '_').slice(0, 80);
const comp = (yaw) => wrap(90 - yaw / D);

// ---------- areas (roads) ----------
const sample = (f) => { const w = {}; new Function('window', fs.readFileSync(path.join(DATA, f), 'utf8'))(w); return w.T98_SAMPLE; };
const prep = (osm, bbox) => {
  const base = O.osmToBase(osm, bbox), pr = base.proj;
  const xings = osm.elements.filter((e) => e.type === 'node' && e.tags && (e.tags.highway === 'crossing' || e.tags.crossing || e.tags.highway === 'traffic_signals'))
    .map((e) => ({ x: (e.lon - pr.lon0) * pr.kx, y: (e.lat - pr.lat0) * pr.ky, sig: e.tags.highway === 'traffic_signals' }));
  return { bbox, net: N.buildNet(base), proj: pr, xings };
};
const BUNDLED = [];
function bundled() {
  if (BUNDLED.length) return BUNDLED;
  BUNDLED.push(prep(JSON.parse(fs.readFileSync(path.join(DATA, 'rev395.json'), 'utf8')), [38.824, -77.107, 38.878, -77.043]));
  for (const f of ['arlington.js', 'fairfax.js']) { const s = sample(f); BUNDLED.push(prep(s.osm, s.bbox)); }
  return BUNDLED;
}
const inside = (b, lon, lat, m = 0.003) => lat > b[0] + m && lat < b[2] - m && lon > b[1] + m && lon < b[3] - m;
const AREA = {};
function areaFor(name, lon, lat) {
  if (AREA[name] !== undefined) return AREA[name];
  const f = path.join(DATA, 'handbench', 'osm', key(name) + '.json');
  if (fs.existsSync(f)) { const o = JSON.parse(fs.readFileSync(f, 'utf8')); return (AREA[name] = prep(o.osm, o.bbox)); }
  return (AREA[name] = bundled().find((a) => inside(a.bbox, lon, lat)) || null);
}
const toXY = (a, lon, lat) => ({ x: (lon - a.proj.lon0) * a.proj.kx, y: (lat - a.proj.lat0) * a.proj.ky });

// ---------- pictures ----------
function readImg(f) {
  const b = fs.readFileSync(f);
  if (b[0] === 0x89) { const p = PNG.sync.read(b); return { W: p.width, H: p.height, rgba: new Uint8ClampedArray(p.data) }; }
  const j = jpeg.decode(b, { useTArray: true, formatAsRGBA: true }); return { W: j.width, H: j.height, rgba: new Uint8ClampedArray(j.data) };
}

// ---------- cases ----------
const shared = JSON.parse(fs.readFileSync(path.join(DATA, 'shared-calib.json'), 'utf8')).cams;
function handViews(c) { return (c.views && c.views.length ? c.views : [c]).filter((v) => v.manual && v.cam); }
// cameras marked PTZ (data/ptz-cams.json, the app's PTZ marks list): left out of the hwy/int scores, reported as ptz.
// --no-ptzlist groups them the old way (by their hand views and name only).
const PTZLIST = new Set(argv.includes('--no-ptzlist') || !fs.existsSync(path.join(DATA, 'ptz-cams.json')) ? [] : JSON.parse(fs.readFileSync(path.join(DATA, 'ptz-cams.json'), 'utf8')).cams);
function group(name, c, a, g) {
  if (PTZLIST.has(name)) return 'ptz';
  const hv = handViews(c), yaws = hv.map((v) => comp(v.cam.yaw));
  if (yaws.some((y) => yaws.some((z) => diff(y, z) > 25))) return 'ptz';   // hand views looking different ways: it swings
  // a mile-marker camera watches the highway; one named "X at Y" watches a junction, even on US-1 or Lee Hwy
  if (/\bMM\b/i.test(name)) return 'hwy';
  if (/\bat\b/i.test(name)) return 'int';
  return CP.camClass({ name }, a.net, g) === 'freeway' ? 'hwy' : 'int';
}
function cases() {
  const out = [], byKey = {};
  for (const n of Object.keys(shared)) byKey[key(n)] = n;
  const add = (name, file, slot, t) => {
    const c = shared[name]; if (!c) return;
    const hv = handViews(c); if (!hv.length) return;
    // the hand view in force when the picture was taken: the one set closest before it (else the nearest)
    const v = hv.filter((x) => (x.t || 0) <= t + 6e5).sort((p, q) => (q.t || 0) - (p.t || 0))[0] || hv[0];
    const at = c.at || [v.cam.lon, v.cam.lat], a = areaFor(name, at[0], at[1]);
    if (!a) return;
    const g = toXY(a, at[0], at[1]);
    out.push({ name, file, slot, t, v, a, g, grp: group(name, c, a, g) });
  };
  const cr = path.join(DATA, 'calref');
  if (fs.existsSync(cr)) for (const f of fs.readdirSync(cr)) {
    const [k, rest] = [f.slice(0, f.lastIndexOf('__')), f.slice(f.lastIndexOf('__') + 2)], t = +rest.split('_')[0], n = byKey[k];
    if (!n) continue;
    const vs = handViews(shared[n]); if (!LOOSE && !vs.some((x) => Math.abs((x.t || 0) - t) < 6e5)) continue;   // a reference of a machine view: skip (--loose keeps it for fixed cameras)
    add(n, path.join(cr, f), /night/.test(f) ? 'night' : 'day', t);
  }
  const hi = path.join(DATA, 'handbench', 'index.json');
  if (fs.existsSync(hi) && !argv.includes('--calref')) for (const [n, e] of Object.entries(JSON.parse(fs.readFileSync(hi, 'utf8')))) for (const x of e.files || []) add(n, path.join(DATA, 'handbench', x.f), x.slot, x.t);
  return out;
}

// ---------- poses ----------
function handPose(cs, W) {   // the hand view as a camera in this area's plane, at this picture's size
  const c = cs.v.cam, k = W / (cs.v.W || W), g = toXY(cs.a, c.lon, c.lat);
  return { x: g.x, y: g.y, h: c.h, yaw: c.yaw, pitch: c.pitch, f: c.f * k, roll: c.roll || 0 };
}
function centre(p, W, H) {   // where the middle of the picture lands (capped 400 m along the heading above the horizon)
  const r = LCm.camRay(p, W, H, W / 2, H / 2);
  if (r && r.r < 400) return r;
  return { x: p.x + Math.cos(p.yaw) * 400, y: p.y + Math.sin(p.yaw) * 400, r: 400 };
}

function oracleK(cs, fr, k) {
  const cam = { name: cs.name }, L = CP.camPriors(cam, cs.a.net, cs.g).slice(0, k), hy = comp(cs.v.cam.yaw);
  let best = null;
  for (let i = 0; i < L.length; i++) { const p = CP.camPriorPose(cam, cs.a.net, cs.g, fr.W, fr.H, i, L); if (p && (!best || diff(comp(p.yaw), hy) < diff(comp(best.yaw), hy))) best = p; }
  return best;
}
function namedK(cs, fr, off, k = 6) {
  const cam = { name: cs.name }, L = CP.camPriors(cam, cs.a.net, cs.g).slice(0, k), m = cs.name.match(/\b(NB|EB|SB|WB)\b/i);
  if (!m) return CP.camPriorPose(cam, cs.a.net, cs.g, fr.W, fr.H, 0, L);
  const want = wrap({ NB: 0, EB: 90, SB: 180, WB: 270 }[m[1].toUpperCase()] + off);
  let best = null, bi = 0;
  for (let i = 0; i < L.length; i++) { const p = CP.camPriorPose(cam, cs.a.net, cs.g, fr.W, fr.H, i, L); if (p && (!best || diff(comp(p.yaw), want) < diff(comp(best.yaw), want))) best = p; }
  return best;
}
function namedJunction(net, name, g, R = 250) {
  const parts = CP.cpNameParts(name), STOP = new Set(['n', 's', 'e', 'w', 'north', 'south', 'east', 'west', 'nb', 'sb', 'eb', 'wb', 'rd', 'road', 'st', 'street', 'ave', 'blvd', 'dr', 'hwy', 'pike', 'ln', 'lane', 'pkwy']);
  const sig = parts.map((p) => p.filter((t) => !STOP.has(t)));
  const words = (e) => new Set([...CP.cpWords(e.ref || ''), ...CP.cpWords(e.name || '')]);
  const hit = (e, p) => { const w = words(e); return p.length && p.some((t) => w.has(t)); };
  let best = null;
  for (const id of net.junctions || []) {
    const n = net.nodes[id]; if (!n) continue;
    const d = Math.hypot(n.x - g.x, n.y - g.y); if (d > R) continue;
    const es = [...(net.ins[id] || []), ...(net.outs[id] || [])].map((k) => (typeof k === 'object' ? k : net.edges[k])).filter(Boolean);
    const m = sig.filter((p) => es.some((e) => hit(e, p))).length;
    const sc = m * 1000 - d;
    if (m >= Math.min(2, sig.length) && (!best || sc > best.sc)) best = { sc, n, d, m };
  }
  return best;
}
function xjuncPose(cs, fr) {
  const cam = { name: cs.name }, p0 = CP.camPriorPose(cam, cs.a.net, cs.g, fr.W, fr.H, 0); if (!p0) return null;
  const J = namedJunction(cs.a.net, cs.name, cs.g);
  if (!J || J.d < 5) return p0;
  const dx = J.n.x - cs.g.x, dy = J.n.y - cs.g.y, d = Math.hypot(dx, dy);
  // a camera watching a junction sits near a corner: if the mark is far, slide it in to 25 m, keeping its side
  const k = d > 60 ? (d - 25) / d : 0, x = cs.g.x + dx * k, y = cs.g.y + dy * k, dd = d * (1 - k);
  return { ...p0, x, y, yaw: Math.atan2(dy, dx), pitch: Math.max(p0.pitch, Math.atan2(p0.h, dd + 8)) };
}
// Justin: an intersection camera sits on one of the junction's corners and most often looks down one of its roads,
// across the middle. Candidates: from the listed spot, aim 40 m down each road leaving the named junction.
function armPoses(cs, fr) {
  const cam = { name: cs.name }, p0 = CP.camPriorPose(cam, cs.a.net, cs.g, fr.W, fr.H, 0); if (!p0) return [];
  const net = cs.a.net, J = namedJunction(net, cs.name, cs.g); if (!J) return [p0];
  const id = Object.keys(net.nodes).find((k) => net.nodes[k] === J.n), arms = [];
  for (const k of [...(net.outs[id] || []), ...(net.ins[id] || [])]) {
    const e = typeof k === 'object' ? k : net.edges[k]; if (!e || !e.pts) continue;
    const st = e.from === id ? e.pts : [...e.pts].reverse(), q = st.find((p) => Math.hypot(p[0] - J.n.x, p[1] - J.n.y) > 25) || st[st.length - 1];
    const a = Math.atan2(q[1] - J.n.y, q[0] - J.n.x);
    if (!arms.some((b) => Math.abs(wrap((a - b.a) * 180 / Math.PI + 180) - 180) < 20)) arms.push({ a, rank: e.rank || 0 });
  }
  arms.sort((u, v) => v.rank - u.rank);
  return arms.map(({ a }) => { const x = J.n.x + 40 * Math.cos(a), y = J.n.y + 40 * Math.sin(a), d = Math.hypot(x - cs.g.x, y - cs.g.y);
    return { ...p0, yaw: Math.atan2(y - cs.g.y, x - cs.g.x), pitch: Math.max(p0.pitch, Math.atan2(p0.h, d + 20)) }; });
}
const METHODS = {
  arm(cs, fr) { return armPoses(cs, fr)[0] || null; },
  armo(cs, fr) { const hy = comp(cs.v.cam.yaw); let b = null; for (const p of armPoses(cs, fr)) if (!b || diff(comp(p.yaw), hy) < diff(comp(b.yaw), hy)) b = p; return b; },
  armpick(cs, fr) {
    const P = armPoses(cs, fr); if (P.length < 2) return P[0] || null;
    const G = CP.cpLaneLines(cs.a.net, cs.g), V = LCm.videoFeatures(fr.rgba, fr.W, fr.H, fr.top), S = LCm.lineSetup(G, V, cs.g.x, cs.g.y), SF = { ...S, ...S.full };
    let best = null;
    P.forEach((p0, i) => { for (const dy of [-8, 0, 8]) for (const dp of [-5, 0, 5]) {
      const p = { ...p0, yaw: p0.yaw + dy * D, pitch: p0.pitch + dp * D }, c = LCm.lineCost(p, SF, 12) + 0.01 * i;
      if (!best || c < best.c) best = { c, p }; } });
    return best && best.p;
  },
  // what a new camera gets with no picture help: the top road prior, class defaults
  prior(cs, fr) { return CP.camPriorPose({ name: cs.name }, cs.a.net, cs.g, fr.W, fr.H, 0); },
  // not a method: the best of the road priors, cheating with the hand view (how good a perfect picker could be)
  oracle4(cs, fr) { return oracleK(cs, fr, 4); },
  // highways (Justin): settle which way by bridges. Per road guess, where the map's overpasses ahead would cross the
  // picture; reward a guess whose overpass rows have long level edges in the picture, and one with no overpass ahead
  // where the picture shows none.
  bridge(cs, fr) {
    const cam = { name: cs.name }, L = CP.camPriors(cam, cs.a.net, cs.g).slice(0, 4); if (!L.length) return null;
    const W = fr.W, H = fr.H, g = RR.rrGray(fr.rgba, W * H), S = RR.rrSegments(g, W, H, fr.top);
    const rows = new Float32Array(H);
    for (const sg of S) { const a = Math.abs(Math.atan2(sg.d[1], sg.d[0]) * 180 / Math.PI) % 180; if ((a < 14 || a > 166) && sg.L > W * 0.08) for (let y = Math.max(0, Math.round(sg.c[1]) - 3); y <= Math.min(H - 1, Math.round(sg.c[1]) + 3); y++) rows[y] += sg.L; }
    const band = (v) => { let m = 0; for (let y = Math.max(0, Math.round(v) - 12); y <= Math.min(H - 1, Math.round(v) + 12); y++) m = Math.max(m, rows[y]); return m / W; };
    let strongest = 0; for (let y = fr.top; y < H * 0.85; y++) strongest = Math.max(strongest, rows[y] / W);
    const bridges = cs.a.net.list.filter((e) => (e.level || 0) > 0 && e.pts && e.pts.some(([x, y]) => Math.hypot(x - cs.g.x, y - cs.g.y) < 400));
    let best = null;
    for (let i = 0; i < L.length; i++) {
      const p = CP.camPriorPose(cam, cs.a.net, cs.g, W, H, i, L); if (!p) continue;
      let vs = [];
      for (const e of bridges) { if (L[i].road && (e.name || e.ref || e.cls) === L[i].road) continue; const us = []; for (const [x, y] of e.pts) { const d = Math.hypot(x - p.x, y - p.y); if (d < 25 || d > 350) continue; const q = AC.camProj(p, W, H, x, y, 6); if (q && q.v > fr.top && q.v < H) { us.push(q.u); vs.push(q.v); } } if (us.length < 2 || Math.max(...us) - Math.min(...us) < W * 0.3) vs.length -= Math.min(vs.length, us.length); }
      let sc;
      if (vs.length) { vs.sort((a, b) => a - b); sc = band(vs[Math.floor(vs.length / 2)]); }
      else sc = 0.35 - strongest;    // no overpass ahead: fits a picture without a long level band
      sc -= 0.08 * i;
      if (!best || sc > best.sc) best = { sc, p };
    }
    return best && best.p;
  },
  // look at the middle of the junction the camera's name gives ("A at B": where roads A and B meet), else the nearest
  xjunc(cs, fr) { return xjuncPose(cs, fr); },
  // look at the middle of the nearest junction (intersection cameras watch the junction, not along one road)
  junc(cs, fr) {
    const cam = { name: cs.name }, p0 = CP.camPriorPose(cam, cs.a.net, cs.g, fr.W, fr.H, 0); if (!p0) return null;
    const net = cs.a.net; let best = null;
    for (const id of net.junctions || []) { const n = net.nodes[id]; if (!n) continue; const d = Math.hypot(n.x - cs.g.x, n.y - cs.g.y); if (d > 8 && d < 90 && (!best || d < best.d)) best = { d, n }; }
    if (!best) return p0;
    return { ...p0, yaw: Math.atan2(best.n.y - cs.g.y, best.n.x - cs.g.x), pitch: Math.atan2(p0.h, best.d) };
  },
  // pick among the road guesses by how well the map's lane lines, drawn from each, sit on the picture's lines
  pick(cs, fr) {
    const cam = { name: cs.name }, L = CP.camPriors(cam, cs.a.net, cs.g).slice(0, 6);
    if (!L.length) return null;
    const G = CP.cpLaneLines(cs.a.net, cs.g), V = LCm.videoFeatures(fr.rgba, fr.W, fr.H, fr.top), S = LCm.lineSetup(G, V, cs.g.x, cs.g.y), SF = { ...S, ...S.full };
    let best = null;
    for (let i = 0; i < L.length; i++) {
      const p0 = CP.camPriorPose(cam, cs.a.net, cs.g, fr.W, fr.H, i, L); if (!p0) continue;
      for (const dy of [-10, 0, 10]) for (const dp of [-6, 0, 6]) for (const zk of [0.8, 1, 1.25]) {
        const p = { ...p0, yaw: p0.yaw + dy * D, pitch: p0.pitch + dp * D, f: p0.f * zk };
        const c = LCm.lineCost(p, SF, 12) + 0.02 * i; if (!best || c < best.c) best = { c, p };
      }
    }
    return best && best.p;
  },
  // the road guess nearest the way the camera's name says (NB / EB / SB / WB), or its opposite
  named(cs, fr) { return namedK(cs, fr, 0); },
  namedopp(cs, fr) { return namedK(cs, fr, 180); },
  oracle8(cs, fr) { return oracleK(cs, fr, 8); },
  // the app's daylight chain when the aerial photo can't be had: guided paint match against the road map's lanes
  guided(cs, fr) {
    const cam = { name: cs.name }, list = CP.camPriors(cam, cs.a.net, cs.g).slice(0, 4);
    const p0 = list.length && CP.camPriorPose(cam, cs.a.net, cs.g, fr.W, fr.H, 0, list);
    if (!p0) return null;
    const G = CP.cpLaneLines(cs.a.net, cs.g), V = LCm.videoFeatures(fr.rgba, fr.W, fr.H, fr.top);
    let best = null;
    for (const c of list) for (let k = 0; k < 2; k++) {
      const r = LCm.lineCalibrate(G, V, { ...p0, yaw: c.yaw + (-20 + (2 * k + 1) * 10) * D }, { lock: true, yawSpan: 10, pitchSpan: 12, zoomSpan: 1.6 });
      if (r && (!best || r.cost < best.cost)) best = r;
    }
    return best && best.p;
  },
};
if (RR) Object.assign(METHODS, RR.methods(METHODS, { CP, LCm, AC, D }));

// ---------- overlay ----------
function overlay(file, cs, fr, hp, ap) {
  const MW = 240, W = fr.W + MW, H = Math.max(fr.H, 240), png = new PNG({ width: W, height: H });
  png.data.fill(30);
  for (let y = 0; y < fr.H; y++) for (let x = 0; x < fr.W; x++) { const i = (y * fr.W + x) * 4, o = (y * W + x) * 4; for (let k = 0; k < 3; k++) png.data[o + k] = fr.rgba[i + k] * 0.7; png.data[o + 3] = 255; }
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255;
  const put = (x, y, c) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= W || y >= H) return; const o = (y * W + x) * 4; png.data[o] = c[0]; png.data[o + 1] = c[1]; png.data[o + 2] = c[2]; };
  const L = CP.cpLaneLines(cs.a.net, cs.g, 200);
  for (const [p, col] of [[hp, [60, 255, 60]], [ap, [255, 60, 60]]]) if (p) for (const [gx, gy] of L) {
    const q = AC.camProj(p, fr.W, fr.H, gx, gy, 0); if (q && q.u >= 0 && q.u < fr.W && q.v >= 0 && q.v < fr.H) put(q.u, q.v, col);
  }
  // map: 1 px = 1 m around the listed spot, north up
  const ox = fr.W + MW / 2, oy = H / 2, M = (x, y) => [ox + (x - cs.g.x), oy - (y - cs.g.y)];
  for (const e of cs.a.net.list) for (let i = 0; i + 1 < e.pts.length; i++) {
    const [a, b] = [M(...e.pts[i]), M(...e.pts[i + 1])], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]));
    for (let s = 0; s <= n; s++) { const x = a[0] + ((b[0] - a[0]) * s) / (n || 1); if (x >= fr.W) put(x, a[1] + ((b[1] - a[1]) * s) / (n || 1), [110, 110, 110]); }
  }
  for (const [p, col] of [[hp, [60, 255, 60]], [ap, [255, 60, 60]]]) if (p) {
    const c = centre(p, fr.W, fr.H), [a0, a1] = M(p.x, p.y), [b0, b1] = M(c.x, c.y), n = Math.ceil(Math.hypot(b0 - a0, b1 - a1));
    for (let s = 0; s <= n; s++) { const x = a0 + ((b0 - a0) * s) / (n || 1); if (x >= fr.W) put(x, a1 + ((b1 - a1) * s) / (n || 1), col); }
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) put(b0 + dx, b1 + dy, col);
  }
  fs.writeFileSync(file, PNG.sync.write(png));
}

// ---------- run ----------
const methods = opt('--method', 'prior,guided').split(','), only = opt('--only', ''), pngDir = opt('--png', ''), gsel = opt('--group', '');
if (pngDir) fs.mkdirSync(pngDir, { recursive: true });
const rows = [];
for (const cs of cases()) {
  if (only && !cs.name.includes(only)) continue;
  if (gsel && cs.grp !== gsel) continue;
  const fr = readImg(cs.file); fr.top = LCm.bannerTop(fr.rgba, fr.W, fr.H);
  const hp = handPose(cs, fr.W), hc = centre(hp, fr.W, fr.H), row = { name: cs.name, grp: cs.grp, slot: cs.slot, r: {} };
  for (const m of methods) {
    const t0 = Date.now(); let p = null;
    try { p = METHODS[m](cs, fr); } catch (e) { console.error(m, cs.name, e.message); }
    if (!p) { row.r[m] = null; continue; }
    const c = centre(p, fr.W, fr.H);
    row.r[m] = { dh: diff(comp(p.yaw), comp(hp.yaw)), dc: Math.hypot(c.x - hc.x, c.y - hc.y), ms: Date.now() - t0, p };
    if (pngDir && m === methods[methods.length - 1]) overlay(path.join(pngDir, `${cs.grp}_${key(cs.name)}_${cs.slot}_${m}.png`), cs, fr, hp, p);
  }
  rows.push(row);
  console.log(`${cs.grp.padEnd(3)} ${cs.slot.padEnd(5)} ${cs.name.slice(0, 34).padEnd(34)} ` + methods.map((m) => { const r = row.r[m]; return `${m}: ${r ? `${String(Math.round(r.dh)).padStart(3)}deg ${String(Math.round(r.dc)).padStart(4)}m` : '   -        '}`; }).join('  '));
}
console.log('\nscore: % within 15 deg | % within 25 m (centre) | median heading err | median centre err   (n = cases)');
for (const gname of ['hwy', 'int', 'ptz']) for (const slot of ['dawn', 'day', 'dusk', 'night', 'all']) {
  const rs = rows.filter((r) => r.grp === gname && (slot === 'all' || r.slot === slot));
  if (!rs.length) continue;
  const line = methods.map((m) => {
    const v = rs.map((r) => r.r[m]), ok = v.filter(Boolean), med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
    return `${m}: ${String(Math.round((100 * ok.filter((x) => x.dh <= 15).length) / rs.length)).padStart(3)}% ${String(Math.round((100 * ok.filter((x) => x.dc <= 25).length) / rs.length)).padStart(3)}% ${String(Math.round(med(ok.map((x) => x.dh)))).padStart(3)}deg ${String(Math.round(med(ok.map((x) => x.dc)))).padStart(4)}m`;
  }).join('   ');
  console.log(`${gname.padEnd(3)} ${slot.padEnd(5)} n${String(rs.length).padStart(3)}  ${line}`);
}
if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify(rows.map((r) => ({ ...r, r: Object.fromEntries(Object.entries(r.r).map(([k, v]) => [k, v && { dh: v.dh, dc: v.dc }])) }))));
