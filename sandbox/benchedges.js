// benchedges.js - Dec 17: fit the aim from straight edges. Lane lines, curbs and crosswalk stripes run along the
// road, stop bars across it, poles straight up; with the map's road directions those fix heading, tilt and zoom
// without the map's lines having to sit exactly right (height is not seen). From the panel's pick at his pole mark,
// scored against his hand views (not "moved", not PTZ). --mode all|yawpitch|yaw picks what is fitted.
// Writes results/edges-fit.json (per view: pick, fit, hand pose) for benchsnapjobs.js.
// Usage: NODE_PATH=... node benchedges.js [--mode yaw] [camera name]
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
const SIG = (argv.includes('--sig') ? +argv[argv.indexOf('--sig') + 1] : 4) * D;
function escore(p, Es, DF) {   // mean agreement (0..1) of edge directions with the map's expected directions
  let s = 0, n = 0;
  for (const e of Es) {
    const r = LC.camRay(p, W, H, e.u, e.v);
    // straight up: image direction toward the vertical vanishing point
    const top = AC.camProj(p, W, H, r ? r.x : p.x + Math.cos(p.yaw) * 50, r ? r.y : p.y + Math.sin(p.yaw) * 50, 3);
    const cands = [];
    if (r && top) { const dx = top.u - e.u, dy = top.v - e.v, L = Math.hypot(dx, dy); if (L > 1e-6) cands.push([dx / L, dy / L, 0.6]); }
    if (r && r.r < 180) {
      const i = Math.floor((r.x - DF.x0) / DF.res), j = Math.floor((r.y - DF.y0) / DF.res);
      if (i >= 0 && j >= 0 && i < DF.n && j < DF.n && DF.DD[j * DF.n + i] < 25) {
        const tx = DF.DX[j * DF.n + i], ty = DF.DY[j * DF.n + i];
        for (const [ax, ay, w] of [[tx, ty, 1], [-ty, tx, 0.7]]) {
          const q = AC.camProj(p, W, H, r.x + ax * 2, r.y + ay * 2, 0);
          if (q) { const dx = q.u - e.u, dy = q.v - e.v, L = Math.hypot(dx, dy); if (L > 1e-6) cands.push([dx / L, dy / L, w]); }
        }
      }
    }
    let b = 0;
    for (const [dx, dy, w] of cands) { const c = Math.min(1, Math.abs(dx * e.ex + dy * e.ey)), ang = Math.acos(c); b = Math.max(b, w * Math.exp(-(ang * ang) / (2 * SIG * SIG))); }
    s += b; n++;
  }
  return n ? s / n : 0;
}
const MODE = argv.includes('--mode') ? argv[argv.indexOf('--mode') + 1] : 'all';
function fit(p0, Es, DF) {
  const fn = (x) => { const q = { ...p0, yaw: x[0], pitch: MODE === 'yaw' ? p0.pitch : x[1], f: MODE === 'all' ? Math.exp(x[2]) : p0.f, roll: x[3] };
    if (q.pitch < 1 * D || q.pitch > 60 * D || q.f < 80 || q.f > 1500 || Math.abs(q.roll) > 8 * D) return 9;
    return -escore(q, Es, DF) + 0.01 * ((Math.log(q.f / p0.f) / 0.5) ** 2 + (q.roll / (3 * D)) ** 2); };
  const C0 = [];
  for (const dy of [-20, -10, 0, 10, 20]) for (const dp of [-8, -4, 0, 4, 8]) for (const fk of [0.6, 0.85, 1.2, 1.7]) {
    const x = [p0.yaw + dy * D, p0.pitch + dp * D, Math.log(p0.f * fk), 0]; C0.push({ x, f: fn(x) }); }
  C0.sort((a, b) => a.f - b.f);
  let best = null;
  for (const c of C0.slice(0, 4)) {
    let r = AC.nelderMead(fn, c.x, [3 * D, 2 * D, 0.1, 1 * D], 250); r = AC.nelderMead(fn, r.x, [1 * D, 0.7 * D, 0.04, 0.5 * D], 250);
    if (!best || r.f < best.f) best = r;
  }
  const x = best.x; return { p: { ...p0, yaw: x[0], pitch: MODE === 'yaw' ? p0.pitch : x[1], f: MODE === 'all' ? Math.exp(x[2]) : p0.f, roll: x[3] }, s: -best.f };
}
const rows = []; let row = 0; const only = argv.find((a, i) => !a.startsWith('-') && !(i && argv[i - 1].startsWith('--')));
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length) continue;
  const first = row; row += hv.length;
  if (!marks[name] || (only && name !== only) || PTZ.has(name)) continue;
  const e = idx[name]; if (!e || !e.clips || !e.clips.length) continue;
  const at = c.at || [hv[0].cam.lon, hv[0].cam.lat], a = areaFor(name, at[0], at[1]); if (!a) continue;
  const g = toXY(a, marks[name][0], marks[name][1]), cam = { name }, L4 = CP.camPriors(cam, a.net, g).slice(0, 4);
  const am = BI.actMap(e.clips[0].f), Es0 = BI.edgesOf(am.bg, Math.max(18, am.top)), DF = BI.dirField(a.net, g);
  const Es = Es0.filter((_, i) => i % Math.max(1, Math.ceil(Es0.length / 2500)) === 0);
  hv.forEach((v, vi) => {
    const st = verdict[first + vi] || '?'; if (/moved/.test(st)) return;
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat);
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    let p0 = null; L4.forEach((_, i) => { const p = CP.camPriorPose(cam, a.net, g, W, H, i, L4); if (p && (!p0 || diff(comp(p.yaw), comp(hp.yaw)) < diff(comp(p0.yaw), comp(hp.yaw)))) p0 = p; });
    if (!p0) return;
    const r = { name, grp: C.group(name, c, a, g), st, nE: Es.length };
    const hpAtPole = { ...hp, x: g.x, y: g.y }, hAim = { ...p0, yaw: hp.yaw, pitch: hp.pitch, f: hp.f, roll: hp.roll };
    r.ceil = pixErr(hp, hpAtPole); r.pick = pixErr(hp, p0); r.aimOnly = pixErr(hp, hAim);   // aimOnly: the hand view's aim, road-kind height
    r.sTrue = escore(hpAtPole, Es, DF); r.sPick = escore(p0, Es, DF);
    const f1 = fit(p0, Es, DF); r.edge = pixErr(hp, f1.p); r.sFit = f1.s;
    r.dyaw = diff(comp(f1.p.yaw), comp(hp.yaw)); r.dpit = (f1.p.pitch - hp.pitch) / D; r.fk = f1.p.f / hp.f;
    r.pyaw = diff(comp(p0.yaw), comp(hp.yaw)); r.ppit = (p0.pitch - hp.pitch) / D; r.pfk = p0.f / hp.f;
    r.fit = f1.p; r.hp = hp; r.p0 = p0;
    rows.push(r); process.stderr.write('.');
  });
}
process.stderr.write('\n');
if (!only) fs.writeFileSync('data/handbench/results/edges-fit.json', JSON.stringify({ mode: MODE, rows: rows.map((r) => ({ name: r.name, grp: r.grp, st: r.st, pick: r.pick, edge: r.edge, p0: r.p0, fit: r.fit, hp: r.hp })) }));
const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const pct = (a, f) => `${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%`;
function report(label, s) {
  if (!s.length) return;
  console.log(`\n[${label}] ${s.length} views`);
  for (const k of ['ceil', 'aimOnly', 'pick', 'edge']) { const a = s.map((r) => r[k]); console.log(`  ${k.padEnd(7)} median ${med(a).toFixed(0).padStart(4)} px; within 20 px ${pct(a, (x) => x <= 20)}; within 40 px ${pct(a, (x) => x <= 40)}`); }
  console.log(`  fit beats pick ${pct(s, (r) => r.edge < r.pick)}; truth scores higher than pick ${pct(s, (r) => r.sTrue > r.sPick)}; fit higher than truth ${pct(s, (r) => r.sFit > r.sTrue + 0.005)}`);
  console.log(`  heading off: pick ${med(s.map((r) => r.pyaw)).toFixed(1)} -> fit ${med(s.map((r) => r.dyaw)).toFixed(1)} deg; tilt off: pick |${med(s.map((r) => Math.abs(r.ppit))).toFixed(1)}| -> fit |${med(s.map((r) => Math.abs(r.dpit))).toFixed(1)}| deg; zoom within x1.3: pick ${pct(s, (r) => r.pfk < 1.3 && r.pfk > 1 / 1.3)} -> fit ${pct(s, (r) => r.fk < 1.3 && r.fk > 1 / 1.3)}`);
}
report('not PTZ, all', rows); report('still matches', rows.filter((r) => /still/.test(r.st))); report('int', rows.filter((r) => r.grp === 'int')); report('hwy', rows.filter((r) => r.grp === 'hwy'));
