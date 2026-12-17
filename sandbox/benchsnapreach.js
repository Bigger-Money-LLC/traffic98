// benchsnapreach.js - Justin's ask (Dec 16, bench only): why does Snap (Adjust view) still miss after a good start?
// The aerial photo and the matcher can't run on this computer, so this measures what Snap is HANDED, by geometry only:
// start = the direction-panel pick from Justin's pole mark (as the panel now does), compared with his hand view.
// For a picture matcher (SuperPoint + LightGlue) to pair the video with the aerial drawn through the start pose, the
// two must show mostly the same ground (overlap) at about the same size (scale) and turn (rotation). Rule of thumb used
// here, from calbench NOTES.md (Dec 10: still matched with heading off 8-20 deg, zoom x1.3, tilt +6): overlap >= 40%,
// size within x1.4, turn within 15 deg. Snap's own steps (snap.py): (1) match at the start pose; (2) if weak, a fan of
// wider copies (zoom x0.7) at heading -30..+30 by 10 and tilt -5/0/+5; zoom and height are never searched.
// Also: how much of the picture the aerial covers (snap.py draws the ground only out to 150 m).
// Usage: NODE_PATH=... node benchsnapreach.js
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
const OV = 0.4, SC = 1.4, ROT = 15, RANGE = 150;
// ground under hand-view pixels -> where the start pose puts them: overlap share, median local size ratio and turn
function reach(hp, q) {
  let n = 0, inn = 0; const sc = [], rot = [];
  for (let u = 8; u < W; u += 16) for (let v = 8; v < H; v += 12) {
    const a = LC.camRay(hp, W, H, u, v); if (!a || a.r < 8 || a.r > RANGE) continue; n++;
    const P = AC.camProj(q, W, H, a.x, a.y, 0); if (!P || !isFinite(P.u) || P.u < 0 || P.u > W || P.v < 0 || P.v > H || Math.hypot(a.x - q.x, a.y - q.y) > RANGE) continue;
    inn++;
    const b = LC.camRay(hp, W, H, u + 4, v), c = LC.camRay(hp, W, H, u, v + 4); if (!b || !c) continue;
    const Pb = AC.camProj(q, W, H, b.x, b.y, 0), Pc = AC.camProj(q, W, H, c.x, c.y, 0); if (!Pb || !Pc || !isFinite(Pb.u) || !isFinite(Pc.u)) continue;
    const j11 = (Pb.u - P.u) / 4, j21 = (Pb.v - P.v) / 4, j12 = (Pc.u - P.u) / 4, j22 = (Pc.v - P.v) / 4;
    sc.push(Math.sqrt(Math.abs(j11 * j22 - j12 * j21))); rot.push(Math.abs(Math.atan2(j21 - j12, j11 + j22)) / D);
  }
  const med = (a) => (a.length ? a.sort((x, y) => x - y)[a.length >> 1] : NaN);
  const o = { ov: n ? inn / n : 0, sc: med(sc), rot: med(rot) };
  o.ok = o.ov >= OV && o.sc <= SC && o.sc >= 1 / SC && o.rot <= ROT; return o;
}
function cover(hp) {   // share of the picture (below the sky) whose ground is within 150 m - the part the aerial covers
  let g = 0, near = 0;
  for (let u = 8; u < W; u += 16) for (let v = 8; v < H; v += 12) { const a = LC.camRay(hp, W, H, u, v); if (!a) continue; g++; if (a.r <= RANGE) near++; }
  return g ? near / g : 0;
}
const rows = [];
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length || !marks[name]) continue;
  const at = c.at || [hv[0].cam.lon, hv[0].cam.lat], a = areaFor(name, at[0], at[1]); if (!a) continue;
  const g = toXY(a, marks[name][0], marks[name][1]), grp = group(name, c, a, g), cam = { name }, L = CP.camPriors(cam, a.net, g).slice(0, 4);
  hv.forEach((v) => {
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat);
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    let p0 = null; L.forEach((_, i) => { const p = CP.camPriorPose(cam, a.net, g, W, H, i, L); if (p && (!p0 || diff(comp(p.yaw), comp(hp.yaw)) < diff(comp(p0.yaw), comp(hp.yaw)))) p0 = p; });
    if (!p0 || diff(comp(p0.yaw), comp(hp.yaw)) > 30) return;
    const r = { name, grp, cover: cover(hp), s1: reach(hp, p0) };
    const fan = (ys, ps, fs, hs) => { let best = null; for (const dy of ys) for (const dp of ps) for (const fk of fs) for (const h of hs) {
      const q = { ...p0, yaw: p0.yaw + dy * D, pitch: p0.pitch + dp * D, f: p0.f * fk, h: h == null ? p0.h : h }, o = reach(hp, q);
      if (!best || (o.ok && !best.ok) || (o.ok === best.ok && Math.abs(Math.log(o.sc)) < Math.abs(Math.log(best.sc)))) best = o; } return best; };
    const Y = [-30, -20, -10, 0, 10, 20, 30], P = [-5, 0, 5];
    r.fan = fan(Y, P, [0.7], [null]);   // Snap's own fan
    r.fanZ = fan(Y, P, [0.5, 0.7, 1, 1.4], [null]);   // + zoom
    r.fanZ20 = fan([-20, -10, 0, 10, 20], P, [0.5, 0.7, 1, 1.4], [null]);   // + zoom, narrower heading (same cost x3)
    r.fanZH = fan(Y, P, [0.5, 0.7, 1, 1.4], [null, 6, 9, 13, 18]);   // + zoom + height
    r.dH = p0.h - hp.h; r.zoom = hp.f / p0.f;
    rows.push(r);
  });
}
const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const pct = (a, f) => `${a.filter(f).length}/${a.length} (${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%)`;
function report(label, s) {
  if (!s.length) return;
  console.log(`\n[${label}] ${s.length} picks from the pole mark`);
  console.log(`  picture the aerial covers (ground within 150 m): median ${Math.round(100 * med(s.map((r) => r.cover)))}%; under half ${pct(s, (r) => r.cover < 0.5)}`);
  console.log(`  start vs your view: same ground ${Math.round(100 * med(s.map((r) => r.s1.ov)))}%, size ratio x${med(s.map((r) => Math.exp(Math.abs(Math.log(r.s1.sc))))).toFixed(2)}, turn ${med(s.map((r) => r.s1.rot)).toFixed(0)} deg; camera height off ${med(s.map((r) => Math.abs(r.dH))).toFixed(1)} m`);
  console.log(`  matchable at the start (overlap>=${OV * 100}%, size within x${SC}, turn<=${ROT}): ${pct(s, (r) => r.s1.ok)}`);
  console.log(`  with Snap's own fan (heading/tilt only):                     ${pct(s, (r) => r.s1.ok || r.fan.ok)}`);
  console.log(`  if the fan also tried zoom:                                   ${pct(s, (r) => r.s1.ok || r.fanZ.ok)}`);
  console.log(`  zoom, heading only -20..+20 (about 3x Snap's fan):            ${pct(s, (r) => r.s1.ok || r.fanZ20.ok)}`);
  console.log(`  if the fan also tried zoom and height:                        ${pct(s, (r) => r.s1.ok || r.fanZH.ok)}`);
  const miss = s.filter((r) => !(r.s1.ok || r.fan.ok));
  if (miss.length) console.log(`  why Snap's fan misses (${miss.length}): size off ${pct(miss, (r) => !(r.fan.sc <= SC && r.fan.sc >= 1 / SC))}, too little same ground ${pct(miss, (r) => r.fan.ov < OV)}, turned ${pct(miss, (r) => r.fan.rot > ROT)}`);
}
report('all', rows);
for (const gname of ['hwy', 'int', 'ptz']) report(gname, rows.filter((r) => r.grp === gname));
