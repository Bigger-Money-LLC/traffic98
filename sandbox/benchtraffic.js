// benchtraffic.js - Justin's ask (Dec 16, bench only): after a direction-panel pick, set tilt (and zoom) from the
// moving traffic, and see whether the road lines land closer to the hand view than the pick alone.
// Start: the pick a person would click (of the four road headings, the one closest to the hand view), with the road
// kind's default tilt/zoom/height at the listed spot (campose camPriorPose), as the panel sets it.
// Traffic: today's daylight clip (data/handbench/clips, 8 fps, motion from motionread.js mrFlow, cached as benchrank2).
//   A "lanes meet": the cars' paths meet at one point in the picture (vanishing point). Put the picked road's far
//     end on that point by turning tilt and heading; zoom/height stay the defaults.
//   B A + zoom and height: try zooms and heights, keep the lanes-meet point fixed, keep the one whose map lanes
//     best explain the cars' motion (motionread mrScore + share of moving things on a mapped road).
//   C B + the camera's spot moved up to 30 m.
// No paint search anywhere (NOTES.md line 46: a narrow paint re-search after a right-heading click drifted).
// Scored by where ground points the hand view sees (15-120 m ahead) land: median pixels at 320 wide.
// Usage: NODE_PATH=... node benchtraffic.js [--csv out.csv]
const R2 = require('module').createRequire('' + __dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs'), os = require('os');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,CP,LCm,AC};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const { shared, handViews, group, areaFor, toXY, comp, diff, CP, LCm: LC, AC } = m.exports;
const MR = R2('./motionread.js');
const W = 320, H = 240, fps = 8, D = Math.PI / 180, idx = JSON.parse(fs.readFileSync('data/handbench/index.json', 'utf8'));
const csv = fs.readFileSync('data/handbench/results/hand-views-vs-today.csv', 'utf8').trim().split('\n').slice(1).map((l) => l.match(/("[^"]*"|[^,]*)(,|$)/g).map((s) => s.replace(/,$/, '').replace(/^"|"$/g, '')));
const flowOf = (name) => { const e = idx[name]; if (!e || !e.clips || !e.clips.length) return null;
  const cf = os.tmpdir() + '/t98flow_' + e.clips[0].f.replace(/\W/g, '_') + '_' + fps + '.json';
  if (fs.existsSync(cf)) return JSON.parse(fs.readFileSync(cf)); let V = []; try { V = MR.mrFlow(MR.mrFrames('data/handbench/' + e.clips[0].f, { W, H, fps }), { top: 24 }); } catch (err) {} fs.writeFileSync(cf, JSON.stringify(V)); return V; };
const fovOf = (p) => (2 * Math.atan(W / 2 / p.f)) / D;
function pixErr(hp, sp) {
  const e = [];
  for (let u = 16; u < W; u += 32) for (let v = 40; v < H; v += 20) {
    const r = LC.camRay(hp, W, H, u, v); if (!r || r.r < 15 || r.r > 120) continue;
    const q = AC.camProj(sp, W, H, r.x, r.y, 0);
    e.push(q && isFinite(q.u) ? Math.min(400, Math.hypot(q.u - u, q.v - v)) : 400);
  }
  e.sort((a, b) => a - b); return e.length ? e[e.length >> 1] : null;
}
// ---- vanishing points of the motion: each moving block is a line through (u, v) along (du, dv) ----
function vps(V) {
  const L = V.filter((v) => Math.hypot(v.du, v.dv) >= 1.5).map((v) => { const n = Math.hypot(v.du, v.dv); return { u: v.u, v: v.v, a: v.du / n, b: v.dv / n, w: v.w || 1 }; });
  if (L.length < 20) return [];
  const sup = (P, l) => { const dx = P[0] - l.u, dy = P[1] - l.v, d = Math.hypot(dx, dy); if (d < 8) return 0; return Math.abs(dx * l.b - dy * l.a) / d < Math.sin(3 * D) ? 1 : 0; };
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const out = []; let left = L;
  for (let k = 0; k < 3 && left.length >= 20; k++) {
    let best = null;
    for (let it = 0; it < 1500; it++) {
      const p = left[Math.floor(rnd() * left.length)], q = left[Math.floor(rnd() * left.length)];
      const det = p.a * q.b - p.b * q.a; if (Math.abs(det) < Math.sin(4 * D)) continue;
      const t = ((q.u - p.u) * q.b - (q.v - p.v) * q.a) / det, P = [p.u + t * p.a, p.v + t * p.b];
      if (Math.abs(P[0]) > 6 * W || P[1] < -4 * H || P[1] > 2 * H) continue;
      let n = 0; for (const l of left) n += sup(P, l);
      if (!best || n > best.n) best = { P, n };
    }
    if (!best || best.n < 15) break;
    // refine: least squares on the supporting lines (perpendicular distance)
    const S = left.filter((l) => sup(best.P, l));
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
    for (const l of S) { const nx = -l.b, ny = l.a, c = nx * l.u + ny * l.v; a11 += nx * nx; a12 += nx * ny; a22 += ny * ny; b1 += nx * c; b2 += ny * c; }
    const det = a11 * a22 - a12 * a12, P = Math.abs(det) > 1e-9 ? [(a22 * b1 - a12 * b2) / det, (a11 * b2 - a12 * b1) / det] : best.P;
    out.push({ P, n: S.length, share: S.length / L.length });
    left = left.filter((l) => !sup(best.P, l));
  }
  return out;
}
// the road direction under where the pick looks (unit, map metres), from the map's lanes
function roadDir(lanes, p) {
  for (const R of [40, 25, 60, 15, 90]) {
    const x = p.x + Math.cos(p.yaw) * R, y = p.y + Math.sin(p.yaw) * R, d = MR.laneDir(lanes, x, y);
    if (d) { let dx = d.tx, dy = d.ty; if (dx * Math.cos(p.yaw) + dy * Math.sin(p.yaw) < 0) { dx = -dx; dy = -dy; } return [dx, dy]; }
  }
  return [Math.cos(p.yaw), Math.sin(p.yaw)];
}
const vpOf = (p, d) => AC.camProj({ ...p, h: 0.001 }, W, H, p.x + d[0] * 1e5, p.y + d[1] * 1e5, 0);
function aimAt(p, d, P) {   // turn heading/tilt so road direction d's far end lands on picture point P
  const fn = (x) => { const q = vpOf({ ...p, yaw: x[0], pitch: x[1] }, d); return q && isFinite(q.u) ? Math.hypot(q.u - P[0], q.v - P[1]) : 1e6; };
  const r = AC.nelderMead(fn, [p.yaw, p.pitch], [3 * D, 2 * D], 200);
  return r.f < 2 ? { ...p, yaw: r.x[0], pitch: Math.max(1 * D, Math.min(60 * D, r.x[1])) } : null;
}
function motionFit(p, lanes, V) {   // keep-right/along-lane agreement + share of moving things on a mapped road
  let on = 0, n = 0;
  for (const v of V) { const a = LC.camRay(p, W, H, v.u, v.v); if (!a) continue; n++; if (Math.hypot(a.x - p.x, a.y - p.y) < 350 && MR.laneDir(lanes, a.x, a.y)) on++; }
  return MR.mrScore(p, W, H, lanes, V) + (n ? on / Math.max(1, V.length) : 0);
}
const rows = []; let row = 0;
const SH = process.argv.includes('--shard') ? process.argv[process.argv.indexOf('--shard') + 1].split('/').map(Number) : null; let camN = 0;
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length) continue;
  const at = c.at || [hv[0].cam.lon, hv[0].cam.lat], a = areaFor(name, at[0], at[1]);
  const first = row; row += hv.length;
  if (!a || (only && !name.includes(only))) continue;
  if (SH && camN++ % SH[1] !== SH[0]) continue;
  const g = toXY(a, at[0], at[1]), grp = group(name, c, a, g), cam = { name }, L4 = CP.camPriors(cam, a.net, g).slice(0, 4);
  const V = flowOf(name); if (!V) continue;
  const lanes = MR.mrLanes(a.net, g), vp = vps(V), Vs = V.length > 400 ? V.filter((_, i) => i % Math.ceil(V.length / 400) === 0) : V;
  hv.forEach((v, vi) => {
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat), st = (csv[first + vi] || [])[1] || '?';
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    let p0 = null;
    L4.forEach((_, i) => { const p = CP.camPriorPose(cam, a.net, g, W, H, i, L4); if (p && (!p0 || diff(comp(p.yaw), comp(hp.yaw)) < diff(comp(p0.yaw), comp(hp.yaw)))) p0 = p; });
    if (!p0 || diff(comp(p0.yaw), comp(hp.yaw)) > 30) return;   // not among the four: the person falls back to Point where it looks
    const d = roadDir(lanes, p0), pred = vpOf(p0, d);
    // the lanes-meet point that belongs to the picked road: the strongest one within reach of where the pick puts it
    const cand = vp.filter((q) => pred && isFinite(pred.u) && Math.hypot(q.P[0] - pred.u, q.P[1] - pred.v) < 0.6 * W);
    const P = cand.length ? cand[0].P : null;
    const hvp = vpOf(hp, roadDir(lanes, hp));   // where the hand view puts that road's far end
    const r = { name, vi, grp, st, nV: V.length, vp: !!P, vpErr: P && hvp && isFinite(hvp.u) ? Math.hypot(P[0] - hvp.u, P[1] - hvp.v) : null, vpTilt: P && hvp && isFinite(hvp.v) ? Math.abs(P[1] - hvp.v) / hp.f / D : null, px0: pixErr(hp, p0), head0: diff(comp(p0.yaw), comp(hp.yaw)), tilt0: (p0.pitch - hp.pitch) / D };
    let pA = P ? aimAt(p0, d, P) : null;
    if (!pA) pA = p0;
    r.pxA = pixErr(hp, pA); r.headA = diff(comp(pA.yaw), comp(hp.yaw)); r.tiltA = (pA.pitch - hp.pitch) / D;
    // B: zoom x height, lanes-meet point held
    let best = { s: motionFit(pA, lanes, Vs), p: pA };
    for (const zk of [0.6, 0.75, 0.9, 1, 1.15, 1.35, 1.6, 1.9]) for (const h of [6, 8, 10, 12, 15, 19]) {
      let q = { ...pA, f: p0.f * zk, h }; if (P) q = aimAt(q, d, P); if (!q) continue;
      const s = motionFit(q, lanes, Vs); if (s > best.s) best = { s, p: q };
    }
    const pB = best.p; r.pxB = pixErr(hp, pB); r.zoomB = fovOf(pB) / fovOf(hp); r.zoom0 = fovOf(p0) / fovOf(hp);
    // C: also the spot, up to 30 m
    let bc = best;
    for (let dx = -30; dx <= 30; dx += 15) for (let dy = -30; dy <= 30; dy += 15) {
      if (!dx && !dy) continue;
      let q = { ...pB, x: pB.x + dx, y: pB.y + dy }; if (P) q = aimAt(q, roadDir(lanes, q), P); if (!q) continue;
      const s = motionFit(q, lanes, Vs); if (s > bc.s) bc = { s, p: q };
    }
    r.pxC = pixErr(hp, bc.p);
    rows.push(r);
    process.stderr.write('.');
  });
}
process.stderr.write('\n');
if (process.argv.includes('--json')) { fs.writeFileSync(process.argv[process.argv.indexOf('--json') + 1], JSON.stringify(rows)); process.exit(0); }
if (process.argv.includes('--merge')) { rows.length = 0; for (const f of process.argv[process.argv.indexOf('--merge') + 1].split(',')) rows.push(...JSON.parse(fs.readFileSync(f))); }
const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const pct = (a, f) => `${a.filter(f).length}/${a.length} (${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%)`;
const report = (label, s) => {
  if (!s.length) return;
  console.log(`\n[${label}] ${s.length} picks, lanes-meet point found on ${pct(s, (r) => r.vp)}`);
  console.log(`  lanes-meet point vs where the hand view puts that road's far end: median ${Math.round(med(s.map((r) => r.vpErr)))} px (up/down about ${med(s.map((r) => r.vpTilt)).toFixed(1)} deg of tilt); within 2 deg of tilt ${pct(s.filter((r) => r.vp), (r) => r.vpTilt <= 2)}`);
  for (const [k, t] of [['px0', 'pick alone'], ['pxA', 'A lanes meet (tilt+heading)'], ['pxB', 'B A + zoom/height'], ['pxC', 'C B + spot']])
    console.log(`  ${t.padEnd(28)} median ${String(Math.round(med(s.map((r) => r[k])))).padStart(3)} px; within 20 px ${pct(s, (r) => r[k] <= 20)}; within 40 px ${pct(s, (r) => r[k] <= 40)}; better than pick ${pct(s, (r) => r[k] < r.px0 - 5)}, worse ${pct(s, (r) => r[k] > r.px0 + 5)}`);
  console.log(`  tilt off: pick median |${med(s.map((r) => Math.abs(r.tilt0))).toFixed(1)}| deg -> A |${med(s.map((r) => Math.abs(r.tiltA))).toFixed(1)}|; heading off: pick ${med(s.map((r) => r.head0)).toFixed(1)} -> A ${med(s.map((r) => r.headA)).toFixed(1)} deg`);
  console.log(`  zoom (width vs hand): pick within x1.3 ${pct(s, (r) => r.zoom0 < 1.3 && r.zoom0 > 1 / 1.3)} -> B ${pct(s, (r) => r.zoomB < 1.3 && r.zoomB > 1 / 1.3)}`);
};
const still = rows.filter((r) => /still matches/.test(r.st));
report('still match today (truth holds)', still);
for (const gname of ['int', 'hwy', 'ptz']) report('  still match, ' + gname, still.filter((r) => r.grp === gname));
report('all picks with a clip (some hand views are stale)', rows);
const o = process.argv.indexOf('--csv');
if (o > 0) fs.writeFileSync(process.argv[o + 1], 'camera,view,group,today,lanes_meet_found,px_pick,px_A,px_B,px_C,tilt_off_pick,tilt_off_A,heading_off_pick,heading_off_A,zoom_ratio_pick,zoom_ratio_B\n' +
  rows.map((r) => [JSON.stringify(r.name), r.vi, r.grp, JSON.stringify(r.st), r.vp, r.px0, r.pxA, r.pxB, r.pxC, r.tilt0.toFixed(1), r.tiltA.toFixed(1), r.head0.toFixed(1), r.headA.toFixed(1), r.zoom0.toFixed(2), r.zoomB.toFixed(2)].map((x) => (typeof x === 'number' ? Math.round(x * 10) / 10 : x)).join(',')).join('\n') + '\n');
