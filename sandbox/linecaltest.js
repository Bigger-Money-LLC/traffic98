// Paint/curb calibration + PTZ-move check on the real Fairfax map. node linecaltest.js
// A virtual pole camera (known pose) looks at painted roads (curbs, dashed lane lines, center lines, stop bars from the
// OSM lanes). Its "video" features: the paint seen through it, with faded/hidden stretches, building edges, car
// outlines and speckle. The "aerial" features: the same paint, jittered, with gaps and parked-car junk.
// Then: re-aim after PTZ moves (position known), first calibration from a wrong position with no idea of heading,
// and the move detector.
const fs = require('fs');
const N = require('./net.js'), O = require('./osm.js'), T = require('./twin.js'), C = require('./autocal.js'), L = require('./linecal.js');
const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
const net = N.buildNet(O.osmToBase(JSON.parse(fs.readFileSync(__dirname + '/data/raw.json', 'utf8')), BBOX));
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fail++; };
let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const W = 320, H = 240, D = Math.PI / 180, LANE = 3.3;

// ---- painted world: [x, y] every 0.15 m along every painted line ----
const paint = [];
const off = (pts, o) => pts.map((q, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [q[0] + (dy / l) * o, q[1] - (dx / l) * o]; });
const walk = (pts, dash, fn) => {   // dash: [on, off] meters or null for solid
  let s = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1], l = Math.hypot(bx - ax, by - ay);
    for (let t = 0; t < l; t += 0.15, s += 0.15) if (!dash || s % (dash[0] + dash[1]) < dash[0]) fn([ax + ((bx - ax) * t) / l, ay + ((by - ay) * t) / l]);
  }
};
for (const e of net.list) {
  const two = /[fr]$/.test(e.id) && net.edges[e.id.slice(0, -1) + (e.id.endsWith('f') ? 'r' : 'f')], nl = e.nl || 1, push = (g) => paint.push(g);
  if (two) {
    if (e.id.endsWith('f')) walk(off(e.pts, 0.1), null, push);
    walk(off(e.pts, nl * LANE), null, push);
    for (let i = 1; i < nl; i++) walk(off(e.pts, i * LANE), [3, 9], push);
  } else {
    walk(off(e.pts, (-nl * LANE) / 2), null, push); walk(off(e.pts, (nl * LANE) / 2), null, push);
    for (let i = 1; i < nl; i++) walk(off(e.pts, (-nl * LANE) / 2 + i * LANE), [3, 9], push);
  }
  if (net.junctions.has(e.to) && e.pts.length >= 2) {   // stop bar 4 m before the junction, across the lanes
    const k = e.pts.length - 1, [x1, y1] = e.pts[k], [x0, y0] = e.pts[k - 1], l = Math.hypot(x1 - x0, y1 - y0) || 1;
    if (l > 10) { const ux = (x1 - x0) / l, uy = (y1 - y0) / l, cx = x1 - ux * 8, cy = y1 - uy * 8; for (let w = 0; w < nl * LANE; w += 0.15) for (const d of [0, 0.25, 0.5]) paint.push([cx - ux * d + uy * (two ? w : w - (nl * LANE) / 2), cy - uy * d - ux * (two ? w : w - (nl * LANE) / 2)]); }
  }
}
// worn/hidden paint: knock out random 2 m chunks (different ones for the video and for the aerial)
const holes = (frac) => { const h = new Set(); return (g) => { const k = Math.round(g[0] / 2) + ',' + Math.round(g[1] / 2); if (!h.has(k + '?')) { h.add(k + '?'); if (rnd() < frac) h.add(k); } return !h.has(k); }; };

function renderVideo(p, junk = 1) {   // feature mask of what this camera sees
  const F = new Uint8Array(W * H), keep = holes(0.25), set = (u, v) => { u |= 0; v |= 0; if (u >= 0 && v >= Math.round(H * 0.1) && u < W && v < H) F[v * W + u] = 1; };
  for (const g of paint) { if (Math.hypot(g[0] - p.x, g[1] - p.y) > 140 || !keep(g)) continue; const m = C.camProj(p, W, H, g[0], g[1], 0); if (m) set(m.u, m.v); }
  // building/pole edges: long lines in the upper half. They're fixed in the world, so they come from a fixed seed
  // and move with the camera's aim (shifted by the heading/tilt change from the 'home' aim, scaled by zoom)
  let bs = 77; const br = () => ((bs = (bs * 1103515245 + 12345) >>> 0) / 2 ** 32), home = p.home || p;
  const du = (p.yaw - home.yaw) * p.f, dv = (p.pitch - home.pitch) * p.f, sc = p.f / home.f;
  for (let k = 0; k < 25 * junk; k++) {
    const x = W / 2 + (br() * W - W / 2) * sc - du, y = H / 2 + (H * 0.1 + br() * H * 0.5 - H / 2) * sc + dv, a = br() * Math.PI, l = (20 + br() * 60) * sc;
    for (let t = 0; t < l; t++) set(x + Math.cos(a) * t, y + Math.sin(a) * t);
  }
  for (let k = 0; k < 12 * junk; k++) {   // cars: box outlines in the lower half
    const x = rnd() * W, y = H * 0.45 + rnd() * H * 0.5, w = 15 + rnd() * 30, h = w * 0.7;
    for (let t = 0; t < w; t++) { set(x + t, y); set(x + t, y + h); } for (let t = 0; t < h; t++) { set(x, y + t); set(x + w, y + t); }
  }
  for (let k = 0; k < W * H * 0.01 * junk; k++) set(rnd() * W, rnd() * H);
  return F;
}
function aerialPoints(cx, cy) {   // what groundFeatures would give: 0.5 m cells, 0.25 m jitter, gaps, parked-car junk
  const keep = holes(0.2), seen = new Set(), G = [];
  for (const g of paint) {
    if (Math.hypot(g[0] - cx, g[1] - cy) > 130 || !keep(g)) continue;
    const k = Math.round(g[0] / 0.5) + ',' + Math.round(g[1] / 0.5);
    if (seen.has(k)) continue; seen.add(k); G.push([g[0] + 0.25 * gauss(), g[1] + 0.25 * gauss()]);
  }
  const n = G.length;
  for (let k = 0; k < n * 0.15; k++) { const b = G[(rnd() * n) | 0]; G.push([b[0] + 3 * gauss(), b[1] + 3 * gauss()]); }
  return G;
}
const gErr = (pt, pf) => {   // ground error of the picture laid on the ground (m): median, 90%
  const Ht = T.twInv(C.camHi(pt, W, H)), Hf = T.twInv(C.camHi(pf, W, H)), e = [];
  for (let v = H * 0.45; v < H; v += 12) for (let u = 10; u < W; u += 25) {
    const a = T.applyH(Ht, u, v), b = T.applyH(Hf, u, v);
    if (a.w > 0 && Math.hypot(a.x - pt.x, a.y - pt.y) < 100) e.push(b.w > 0 ? Math.hypot(a.x - b.x, a.y - b.y) : 99);
  }
  e.sort((x, y) => x - y);
  return [e[e.length >> 1], e[Math.floor(e.length * 0.9)]];
};
const fmt = ([m, q]) => `median ${m.toFixed(2)} m / 90% ${q.toFixed(2)} m`;

const nodes = [...net.junctions].map((j) => [j, net.list.filter((e) => e.to === j).reduce((s, e) => s + (e.nl || 1), 0)]).sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]);
nodes.forEach((j, i) => {
  const n = net.nodes[j], az = [40, 200, 300][i] * D, back = [30, 40, 25][i];
  const truth = { x: n.x - Math.cos(az) * back, y: n.y - Math.sin(az) * back, h: [9, 12, 7][i], yaw: az + [6, -8, 4][i] * D, pitch: [16, 13, 20][i] * D, f: W / 2 / Math.tan(([50, 40, 60][i] * D) / 2), roll: [0.5, -1, 0][i] * D };
  const G = aerialPoints(truth.x, truth.y), V = L.prepVideo(renderVideo(truth), W, H);
  const ts = L.lineScore(G, V, truth);
  console.log(`junction ${j}: ${G.length} aerial points; truth cost ${ts.cost.toFixed(3)} fit ${(100 * ts.fit).toFixed(0)}%`);

  // 1. PTZ: small pan + zoom (position known)
  {
    const t0 = Date.now(), p0 = { ...truth, yaw: truth.yaw + 25 * D, pitch: truth.pitch - 5 * D, f: truth.f * 1.5 };
    const r = L.lineCalibrate(G, V, p0, { lock: true, yawSpan: 40 }), e = gErr(truth, r.p), ms = Date.now() - t0;
    const pa = L.lineScore(G, V, truth), pb = L.lineScore(G, V, r.p);
    if (process.env.DBG) console.log(`     truth a ${pa.a.toFixed(3)} b ${pa.b.toFixed(3)} n ${pa.n} | found a ${pb.a.toFixed(3)} b ${pb.b.toFixed(3)} n ${pb.n}; found yaw ${((r.p.yaw - truth.yaw) / D).toFixed(1)} pitch ${((r.p.pitch - truth.pitch) / D).toFixed(1)} f x${(r.p.f / truth.f).toFixed(2)}`);
    console.log(`   re-aim after a 25 deg pan + zoom: ${fmt(e)}, fit ${(100 * r.fit).toFixed(0)}%, ${ms} ms`);
    check(e[0] < 0.7 && e[1] < 1.5, `junction ${j}: re-aim after a small PTZ move within 0.7 m median / 1.5 m 90%`);
    check(ms < 8000, `junction ${j}: small re-aim under 8 s`);
  }
  // 2. PTZ: turned to face somewhere else entirely (search all the way round)
  {
    const t0 = Date.now(), p0 = { ...truth, yaw: truth.yaw + 140 * D, pitch: truth.pitch + 6 * D, f: truth.f * 0.7 };
    const r = L.lineCalibrate(G, V, p0, { lock: true, yawSpan: 180 }), e = gErr(truth, r.p), ms = Date.now() - t0;
    console.log(`   re-aim after a 140 deg pan: ${fmt(e)}, fit ${(100 * r.fit).toFixed(0)}%, ${ms} ms`);
    check(e[0] < 0.7 && e[1] < 1.5, `junction ${j}: re-aim after a big PTZ move within 0.7 m median / 1.5 m 90%`);
    check(ms < 20000, `junction ${j}: full-circle re-aim under 20 s`);
  }
  // 2b. the same full-circle re-aim split into 8 heading slices (the app runs them on 8 workers side by side)
  {
    const p0 = { ...truth, yaw: truth.yaw + 140 * D, pitch: truth.pitch + 6 * D, f: truth.f * 0.7 };
    let best = null, slow = 0;
    for (const q of L.aimSlices(8)) {
      const t0 = Date.now(), r = L.lineCalibrate(G, V, { ...p0, yaw: p0.yaw + q.off }, { lock: true, yawSpan: q.span });
      slow = Math.max(slow, Date.now() - t0);
      if (r && (!best || r.cost < best.cost)) best = r;
    }
    const e = gErr(truth, best.p);
    console.log(`   split re-aim (8 slices): ${fmt(e)}, fit ${(100 * best.fit).toFixed(0)}%, slowest slice ${slow} ms`);
    check(e[0] < 0.7 && e[1] < 1.5, `junction ${j}: split full-circle re-aim within 0.7 m median / 1.5 m 90%`);
  }
  // 3. (info only, LINECAL_FIRST=1) first time: position off by 12 m, heading unknown, height/zoom guessed
  if (process.env.LINECAL_FIRST) {
    // what the traffic-based auto calibration typically gets: heading within ~10 deg, tilt ~5, height/zoom ~25%, 6 m
    const t0 = Date.now(), p0 = { x: truth.x + 5, y: truth.y - 3, h: truth.h * 1.25, yaw: truth.yaw - 9 * D, pitch: truth.pitch + 4 * D, f: truth.f * 0.8, roll: 0 };
    const r = L.lineCalibrate(G, V, p0, { yawSpan: 14, pitchSpan: 8, zoomSpan: 1.6, posErr: 8 }), e = gErr(truth, r.p), ms = Date.now() - t0;
    console.log(`   first calibration (from a traffic-quality start): ${fmt(e)}, fit ${(100 * r.fit).toFixed(0)}%, ${ms} ms`);
    // not a gate: with the position unknown the right answer only stands out within ~1 m / 1 deg, too fine to search
    // blind. The app takes position from the traffic calibration + drag dots, and uses the paint to re-aim.
  }
  // 4. move detector on the thumbnails (rendered features as a picture)
  {
    const pic = (F) => { const im = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < W * H; i++) { const g = F[i] ? 230 : 90 + 6 * rnd(); im[4 * i] = im[4 * i + 1] = im[4 * i + 2] = g; im[4 * i + 3] = 255; } return im; };
    const a = L.thumbOf(pic(renderVideo(truth)), W, H), b = L.thumbOf(pic(renderVideo(truth)), W, H), b2 = L.thumbOf(pic(renderVideo(truth)), W, H);
    const c = L.thumbOf(pic(renderVideo({ ...truth, yaw: truth.yaw + 4 * D, home: truth })), W, H), z = L.thumbOf(pic(renderVideo({ ...truth, f: truth.f * 1.15, home: truth })), W, H);
    const s0 = L.thumbCompare(a, b).same, s1 = L.thumbCompare(a, c).same, s2 = L.thumbCompare(a, z).same;
    console.log(`   thumbnails: same view (other cars/junk) ${s0.toFixed(2)}, panned 4 deg ${s1.toFixed(2)}, zoomed 15% ${s2.toFixed(2)}`);
    const base = L.thumbCompare(a, b).same, m0 = L.moveCheck(a, b2, base), m1 = L.moveCheck(a, c, base), m2 = L.moveCheck(a, z, base);
    console.log(`   move check: same view ${m0.moved}, pan ${m1.moved} (shift ${m1.dx},${m1.dy}), zoom ${m2.moved}`);
    check(!m0.moved && m1.moved && m2.moved, `junction ${j}: move detector tells a 4 deg pan / 15% zoom from new traffic`);
    // night: dark road, a few headlight blobs in other places each frame - must not read as a move; a pan still must
    const lights = (im, k) => { const o = new Uint8ClampedArray(im); for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) o[4 * i + c] = im[4 * i + c] * 0.2 + 5;
      for (let n = 0; n < 4; n++) { const cx = rnd() * W, cy = H * 0.4 + rnd() * H * 0.55, r = 3 + rnd() * 6;
        for (let y = Math.max(0, cy - 3 * r | 0); y < Math.min(H, cy + 3 * r); y++) for (let x = Math.max(0, cx - 3 * r | 0); x < Math.min(W, cx + 3 * r); x++) {
          const d = Math.hypot(x - cx, y - cy) / r, v = d < 1 ? 255 : 200 * Math.exp(-(d - 1)), i = 4 * (y * W + x); for (let c = 0; c < 3; c++) o[i + c] = Math.max(o[i + c], v); } }
      return o; };
    const na = L.thumbOf(lights(pic(renderVideo(truth))), W, H), nb = L.thumbOf(lights(pic(renderVideo(truth))), W, H);
    const nbase = L.thumbCompare(na, nb).same;
    let nfalse = 0; for (let k = 0; k < 6; k++) if (L.moveCheck(na, L.thumbOf(lights(pic(renderVideo(truth))), W, H), nbase).moved) nfalse++;
    const npan = L.moveCheck(na, L.thumbOf(lights(pic(renderVideo({ ...truth, yaw: truth.yaw + 4 * D, home: truth }))), W, H), nbase).moved;
    console.log(`   night (headlights): same view flagged ${nfalse}/6, pan caught ${npan}`);
    check(nfalse <= 1 && npan, `junction ${j}: at night, headlights moving about are not a camera move, a pan is`);
    check(L.frameLight(lights(pic(renderVideo(truth))), W, H).dark && !L.frameLight(pic(renderVideo(truth)), W, H).dark, `junction ${j}: night picture reads as too dark to aim, day picture does not`);
    const back = L.thumbCompare(a, L.thumbUnpack(L.thumbPack(b))).same;
    check(Math.abs(back - s0) < 0.05, `junction ${j}: thumbnail survives save/load`);
  }
});
console.log(fail ? `${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);
