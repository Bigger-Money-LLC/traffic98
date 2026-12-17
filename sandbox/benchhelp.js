// benchhelp.js - Justin's ask (Dec 16): what other desk marks (like the pole marks) would help placement most?
// Starts as the panel does now: the pick from his pole mark (road-kind tilt/zoom/height). Simulates each mark from his
// hand view, with click error, and scores the road line-up against the hand view (median px at 320 wide; ground
// points 15-120 m ahead), with the hand view as one good answer.
//   pick        the panel's pick alone (heading still to nudge)
//   look        + "where the middle of the picture looks": one click on the aerial (3 m error) sets heading and tilt
//   look+h      + a height choice out of four (6 / 9 / 13 / 18 m: signal arm, street pole, tall pole, highway mast)
//   pairs       four matching points clicked in a video still and on the aerial (pixel error 3 px at 640 wide,
//               ground error 1.5 m): heading, tilt, zoom, height (and spot within a few m) solved from them
// Usage: NODE_PATH=... node benchhelp.js
const R2 = require('module').createRequire('' + __dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,CP,LCm,AC};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const { shared, handViews, group, areaFor, toXY, comp, diff, CP, LCm: LC, AC } = m.exports;
const W = 320, H = 240, D = Math.PI / 180;
const marks = {};
for (const l of fs.readFileSync('data/handbench/pole-marks.txt', 'utf8').split('\n')) { const q = l.match(/^(.*?)\s+pole (-?[\d.]+), (-?[\d.]+)/); if (q && !l.startsWith('#')) marks[q[1]] = [+q[3], +q[2]]; }
const verdict = fs.readFileSync('data/handbench/results/hand-views-vs-today.csv', 'utf8').trim().split('\n').slice(1).map((l) => ((l.match(/("[^"]*"|[^,]*)(,|$)/g) || [])[1] || '').replace(/,$/, '').replace(/^"|"$/g, ''));
let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647), gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
function pixErr(hp, sp) {
  const e = [];
  for (let u = 16; u < W; u += 32) for (let v = 40; v < H; v += 20) {
    const r = LC.camRay(hp, W, H, u, v); if (!r || r.r < 15 || r.r > 120) continue;
    const q = AC.camProj(sp, W, H, r.x, r.y, 0);
    e.push(q && isFinite(q.u) ? Math.min(400, Math.hypot(q.u - u, q.v - v)) : 400);
  }
  e.sort((a, b) => a - b); return e.length ? e[e.length >> 1] : null;
}
function lookAt(p, L) {   // turn and tilt p so ground point L sits in the middle of the picture
  const d = Math.hypot(L[0] - p.x, L[1] - p.y) || 1;
  return { ...p, yaw: Math.atan2(L[1] - p.y, L[0] - p.x), pitch: Math.atan2(p.h, d) };
}
function solvePairs(p0, P) {   // P: [{u, v, x, y}] -> pose
  const fn = (x) => { const q = { ...p0, yaw: x[0], pitch: x[1], f: Math.exp(x[2]), h: x[3], x: x[4], y: x[5] }; if (q.h < 2 || q.pitch < 0) return 1e9;
    let s = 0; for (const a of P) { const r = AC.camProj(q, W, H, a.x, a.y, 0); s += r && isFinite(r.u) ? Math.min(1e4, (r.u - a.u) ** 2 + (r.v - a.v) ** 2) : 1e4; }
    return s + ((x[4] - p0.x) ** 2 + (x[5] - p0.y) ** 2) / 25; };   // spot stays within a few m of the pole
  let best = null;
  for (const h of [6, 10, 16]) for (const fk of [0.7, 1, 1.4]) {
    let r = AC.nelderMead(fn, [p0.yaw, p0.pitch, Math.log(p0.f * fk), h, p0.x, p0.y], [3 * D, 2 * D, 0.1, 1, 1, 1], 400);
    r = AC.nelderMead(fn, r.x, [1 * D, 0.5 * D, 0.03, 0.3, 0.3, 0.3], 400);
    if (!best || r.f < best.f) best = r;
  }
  const x = best.x; return { ...p0, yaw: x[0], pitch: x[1], f: Math.exp(x[2]), h: x[3], x: x[4], y: x[5] };
}
const rows = []; let row = 0;
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length) continue;
  const first = row; row += hv.length;
  if (!marks[name]) continue;
  const at = c.at || [hv[0].cam.lon, hv[0].cam.lat], a = areaFor(name, at[0], at[1]); if (!a) continue;
  const g = toXY(a, marks[name][0], marks[name][1]), grp = group(name, c, a, g), cam = { name }, L4 = CP.camPriors(cam, a.net, g).slice(0, 4);
  hv.forEach((v, vi) => {
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat);
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    let p0 = null; L4.forEach((_, i) => { const p = CP.camPriorPose(cam, a.net, g, W, H, i, L4); if (p && (!p0 || diff(comp(p.yaw), comp(hp.yaw)) < diff(comp(p0.yaw), comp(hp.yaw)))) p0 = p; });
    if (!p0) return;
    const r = { name, grp, st: verdict[first + vi] || '?', inTop4: diff(comp(p0.yaw), comp(hp.yaw)) <= 30, pole: Math.hypot(g.x - hp.x, g.y - hp.y) };
    r.pick = pixErr(hp, p0);
    const mid = LC.camRay(hp, W, H, W / 2, H / 2), M = mid && mid.r < 250 ? [mid.x, mid.y] : [hp.x + Math.cos(hp.yaw) * 80, hp.y + Math.sin(hp.yaw) * 80];
    const Ln = [M[0] + 3 * gauss(), M[1] + 3 * gauss()];
    r.look = pixErr(hp, lookAt(p0, Ln));
    const hc = [6, 9, 13, 18].reduce((x, y) => (Math.abs(y - hp.h) < Math.abs(x - hp.h) ? y : x));
    r.lookH = pixErr(hp, lookAt({ ...p0, h: hc }, Ln));
    const P = [];
    for (const [fu, fv] of [[0.25, 0.55], [0.75, 0.55], [0.2, 0.85], [0.8, 0.85], [0.5, 0.7], [0.35, 0.65], [0.65, 0.65]]) {
      if (P.length >= 4) break;
      const q = LC.camRay(hp, W, H, fu * W, fv * H); if (!q || q.r > 120 || q.r < 8) continue;
      P.push({ u: fu * W + 1.5 * gauss(), v: fv * H + 1.5 * gauss(), x: q.x + 1.5 * gauss(), y: q.y + 1.5 * gauss() });
    }
    r.pairs = P.length >= 4 ? pixErr(hp, solvePairs(p0, P)) : null;
    rows.push(r); process.stderr.write('.');
  });
}
process.stderr.write('\n');
const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const pct = (a, f) => `${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%`;
function report(label, s) {
  if (!s.length) return;
  console.log(`\n[${label}] ${s.length} hand views (marked cameras)`);
  for (const [k, t] of [['pick', 'panel pick from the pole'], ['look', '+ where the middle looks'], ['lookH', '+ that + height choice'], ['pairs', '4 matching point pairs']])
    console.log(`  ${t.padEnd(28)} median ${String(Math.round(med(s.map((r) => r[k])))).padStart(3)} px; within 20 px ${pct(s, (r) => r[k] <= 20).padStart(4)}; within 40 px ${pct(s, (r) => r[k] <= 40).padStart(4)}`);
}
report('all', rows);
for (const gname of ['hwy', 'int']) report(gname, rows.filter((r) => r.grp === gname));
report('hand view still matches today', rows.filter((r) => /still matches/.test(r.st)));
console.log(`\nhand views today (all ${verdict.length}): ` + Object.entries(verdict.reduce((o, v) => ((o[v || '?'] = (o[v || '?'] || 0) + 1), o), {})).map(([k, n]) => `${k} ${n}`).join(', '));
