// benchactivity.js - Dec 17 (Justin: "get the auto alignment mastered"): line up where traffic moves with the map.
// From the panel's pick at his pole mark, fit heading, tilt, zoom and height so the clip's activity map (benchimg.js
// actMap) correlates best with the map's travel lanes as that aim would see them. Scored against his hand views that
// still match today's picture (median px at 320x240, ground 15-120 m), PTZ-marked cameras apart.
// Usage: NODE_PATH=... node benchactivity.js [camera name] [--all]
const R2 = require('module').createRequire(__dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,CP,LCm,AC};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const C = m.exports, BI = require('./benchimg.js'), SB = __dirname, idx = require('./data/handbench/index.json');
const { shared, handViews, areaFor, toXY, comp, diff, CP, LCm: LC, AC } = C;
const W = 320, H = 240, D = Math.PI / 180, argv = process.argv.slice(2);
const marks = {};
for (const l of fs.readFileSync(SB + '/data/handbench/pole-marks.txt', 'utf8').split('\n')) { const q = l.match(/^(.*?)\s+pole (-?[\d.]+), (-?[\d.]+)/); if (q && !l.startsWith('#')) marks[q[1]] = [+q[3], +q[2]]; }
const verdict = fs.readFileSync(SB + '/data/handbench/results/hand-views-vs-today.csv', 'utf8').trim().split('\n').slice(1).map((l) => ((l.match(/("[^"]*"|[^,]*)(,|$)/g) || [])[1] || '').replace(/,$/, '').replace(/^"|"$/g, ''));
const PTZ = new Set(JSON.parse(fs.readFileSync(SB + '/data/ptz-cams.json', 'utf8')).cams);
function pixErr(hp, sp) {
  const e = [];
  for (let u = 16; u < W; u += 32) for (let v = 40; v < H; v += 20) {
    const r = LC.camRay(hp, W, H, u, v); if (!r || r.r < 15 || r.r > 120) continue;
    const q = AC.camProj(sp, W, H, r.x, r.y, 0);
    e.push(q && isFinite(q.u) ? Math.min(400, Math.hypot(q.u - u, q.v - v)) : 400);
  }
  e.sort((a, b) => a - b); return e.length ? e[e.length >> 1] : null;
}
const STEP = 4;
function prepAct(am) {
  const top = Math.max(18, am.top), P = [];
  for (let v = top + 2; v < H; v += STEP) for (let u = 2; u < W; u += STEP) P.push({ u, v, a: Math.sqrt(Math.min(1, am.A[v * W + u] * 4)) });
  const ma = P.reduce((s, p) => s + p.a, 0) / P.length; let sa = 0; for (const p of P) { p.a -= ma; sa += p.a * p.a; }
  return { P, sa: Math.sqrt(sa) || 1 };
}
function score(p, AP, RR) {   // Pearson correlation between activity and "this pixel sees a travel lane"
  let sm = 0, smm = 0, sam = 0; const n = AP.P.length;
  for (const q of AP.P) { const r = LC.camRay(p, W, H, q.u, q.v); let m = 0;
    if (r && r.r < 250) { const t = BI.rasterAt(RR, r.x, r.y); m = t === 1 ? 1 : t === 2 ? 0.6 : 0; }
    sm += m; smm += m * m; sam += q.a * m; }
  const vm = smm - (sm * sm) / n; return vm > 1e-6 ? sam / (Math.sqrt(vm) * AP.sa) : -1;
}
function fit(p0, AP, RR, o = {}) {
  const pr = o.prior ?? 0.02;   // weak pull toward the road kind's height/tilt/zoom (keeps it from degenerate aims)
  const fn = (x) => { const q = { ...p0, yaw: x[0], pitch: x[1], f: Math.exp(x[2]), h: x[3] };
    if (q.h < 3 || q.h > 40 || q.pitch < 1 * D || q.pitch > 60 * D || q.f < 80 || q.f > 1500) return 9;
    return -score(q, AP, RR) + pr * (((q.h - p0.h) / 6) ** 2 + ((q.pitch - p0.pitch) / (10 * D)) ** 2 + (Math.log(q.f / p0.f) / 0.5) ** 2); };
  const C0 = [];
  for (const dy of [-20, -10, 0, 10, 20]) for (const dp of [-6, 0, 6]) for (const fk of [0.7, 1, 1.4]) for (const h of [p0.h * 0.6, p0.h, p0.h * 1.5]) {
    const x = [p0.yaw + dy * D, p0.pitch + dp * D, Math.log(p0.f * fk), h]; C0.push({ x, f: fn(x) }); }
  C0.sort((a, b) => a.f - b.f);
  let best = null;
  for (const c of C0.slice(0, o.starts || 4)) {
    let r = AC.nelderMead(fn, c.x, [3 * D, 2 * D, 0.1, 1.5], 300); r = AC.nelderMead(fn, r.x, [1 * D, 0.7 * D, 0.04, 0.5], 300);
    if (!best || r.f < best.f) best = r;
  }
  const x = best.x; return { p: { ...p0, yaw: x[0], pitch: x[1], f: Math.exp(x[2]), h: x[3] }, s: -best.f };
}
const rows = []; let row = 0; const only = argv.find((a) => !a.startsWith('-'));
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length) continue;
  const first = row; row += hv.length;
  if (!marks[name] || (only && name !== only)) continue;
  const e = idx[name]; if (!e || !e.clips || !e.clips.length) continue;
  const at = c.at || [hv[0].cam.lon, hv[0].cam.lat], a = areaFor(name, at[0], at[1]); if (!a) continue;
  const g = toXY(a, marks[name][0], marks[name][1]), cam = { name }, L4 = CP.camPriors(cam, a.net, g).slice(0, 4);
  const am = BI.actMap(e.clips[0].f), AP = prepAct(am), RR = BI.roadRaster(a.net, g);
  hv.forEach((v, vi) => {
    const st = verdict[first + vi] || '?'; if (!/still/.test(st) && !argv.includes('--all')) return;
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat);
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    let p0 = null; L4.forEach((_, i) => { const p = CP.camPriorPose(cam, a.net, g, W, H, i, L4); if (p && (!p0 || diff(comp(p.yaw), comp(hp.yaw)) < diff(comp(p0.yaw), comp(hp.yaw)))) p0 = p; });
    if (!p0) return;
    const r = { name, ptz: PTZ.has(name), grp: C.group(name, c, a, g), st };
    r.pick = pixErr(hp, p0);
    const hpAtPole = { ...hp, x: g.x, y: g.y };   // the truth's aim from the pole spot: the best any aim-only fit can do
    r.ceil = pixErr(hp, hpAtPole);
    r.sTrue = score(hpAtPole, AP, RR); r.sPick = score(p0, AP, RR);
    const f1 = fit(p0, AP, RR); r.act = pixErr(hp, f1.p); r.sFit = f1.s;
    r.dyaw = diff(comp(f1.p.yaw), comp(hp.yaw)); r.dpit = (f1.p.pitch - hp.pitch) / D; r.fk = f1.p.f / hp.f; r.dh = f1.p.h - hp.h;
    rows.push(r); process.stderr.write('.');
  });
}
process.stderr.write('\n');

const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const pct = (a, f) => `${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%`;
function report(label, s) {
  if (!s.length) return;
  console.log(`\n[${label}] ${s.length} views`);
  for (const k of ['ceil', 'pick', 'act']) { const a = s.map((r) => r[k]); console.log(`  ${k.padEnd(5)} median ${med(a).toFixed(0).padStart(4)} px; within 20 px ${pct(a, (x) => x <= 20)}; within 40 px ${pct(a, (x) => x <= 40)}`); }
  console.log(`  fit beats pick ${pct(s, (r) => r.act < r.pick)}; truth scores higher than pick ${pct(s, (r) => r.sTrue > r.sPick)}; fit scores higher than truth ${pct(s, (r) => r.sFit > r.sTrue)}`);
  console.log(`  fit off: heading ${med(s.map((r) => r.dyaw)).toFixed(1)} deg, tilt |${med(s.map((r) => Math.abs(r.dpit))).toFixed(1)}| deg, zoom within x1.3 ${pct(s, (r) => r.fk < 1.3 && r.fk > 1 / 1.3)}, height |${med(s.map((r) => Math.abs(r.dh))).toFixed(1)}| m`);
}
const np = rows.filter((r) => !r.ptz);
report('not PTZ', np); report('not PTZ, int', np.filter((r) => r.grp === 'int')); report('not PTZ, hwy', np.filter((r) => r.grp === 'hwy')); report('PTZ', rows.filter((r) => r.ptz));
