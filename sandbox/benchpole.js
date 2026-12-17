// benchpole.js - Justin's pole marks (Dec 16, bench only): he clicked the pole base on the aerial photo for ~70
// cameras (data/handbench/pole-marks.txt). Does putting the camera at the marked pole line the roads up better?
// His hand spots are one good answer, not the truth (his words: "my positions shouldnt be considered absolute
// gospel"), and aerial photos lean, so a mark can be a few metres off.
// For each hand view of a marked camera, the view is moved to each spot (listed / pole / his own) and turned and
// tilted to look at the same middle of the picture (tilt, zoom, height kept). Two line-up scores:
//   video  how well the map's lanes explain today's moving traffic (motionread mrScore + share of moving things on a
//          mapped road, as benchtraffic), after a small touch-up of heading/tilt/zoom at that spot. Higher is better.
//          No hand view needed.
//   hand   median px between where ground points land in the hand view and from that spot (320 wide).
// Usage: NODE_PATH=... node benchpole.js [--csv out.csv] [--shard i/n --json f] [--merge f1,f2]
const R2 = require('module').createRequire('' + __dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs'), os = require('os');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,CP,LCm,AC};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const { shared, handViews, group, areaFor, toXY, LCm: LC, AC } = m.exports;
const MR = R2('./motionread.js');
const W = 320, H = 240, fps = 8, D = Math.PI / 180, idx = JSON.parse(fs.readFileSync('data/handbench/index.json', 'utf8'));
const csv = fs.readFileSync('data/handbench/results/hand-views-vs-today.csv', 'utf8').trim().split('\n').slice(1).map((l) => l.match(/("[^"]*"|[^,]*)(,|$)/g).map((s) => s.replace(/,$/, '').replace(/^"|"$/g, '')));
const marks = {};
for (const l of fs.readFileSync('data/handbench/pole-marks.txt', 'utf8').split('\n')) {
  const q = l.match(/^(.*?)\s+pole (-?[\d.]+), (-?[\d.]+)/); if (q && !l.startsWith('#')) marks[q[1]] = [+q[3], +q[2]];
}
const flowOf = (name) => { const e = idx[name]; if (!e || !e.clips || !e.clips.length) return null;
  const cf = os.tmpdir() + '/t98flow_' + e.clips[0].f.replace(/\W/g, '_') + '_' + fps + '.json';
  if (fs.existsSync(cf)) return JSON.parse(fs.readFileSync(cf)); let V = []; try { V = MR.mrFlow(MR.mrFrames('data/handbench/' + e.clips[0].f, { W, H, fps }), { top: 24 }); } catch (err) {} fs.writeFileSync(cf, JSON.stringify(V)); return V; };
function pixErr(hp, sp) {
  const e = [];
  for (let u = 16; u < W; u += 32) for (let v = 40; v < H; v += 20) {
    const r = LC.camRay(hp, W, H, u, v); if (!r || r.r < 15 || r.r > 120) continue;
    const q = AC.camProj(sp, W, H, r.x, r.y, 0);
    e.push(q && isFinite(q.u) ? Math.min(400, Math.hypot(q.u - u, q.v - v)) : 400);
  }
  e.sort((a, b) => a - b); return e.length ? e[e.length >> 1] : null;
}
function reaim(hp, x, y) {
  const r = LC.camRay(hp, W, H, W / 2, H / 2), t = r && r.r < 400 ? r : { x: hp.x + Math.cos(hp.yaw) * 120, y: hp.y + Math.sin(hp.yaw) * 120 };
  const d = Math.hypot(t.x - x, t.y - y) || 1, d0 = Math.hypot(t.x - hp.x, t.y - hp.y) || 1;
  // keep the hand view's look-down angle to the middle (its tilt), adjusted for the new distance
  return { ...hp, x, y, yaw: Math.atan2(t.y - y, t.x - x), pitch: Math.atan2(hp.h, d) + (hp.pitch - Math.atan2(hp.h, d0)) };
}
function motionFit(p, lanes, V) {
  let on = 0;
  for (const v of V) { const a = LC.camRay(p, W, H, v.u, v.v); if (a && Math.hypot(a.x - p.x, a.y - p.y) < 350 && MR.laneDir(lanes, a.x, a.y)) on++; }
  return MR.mrScore(p, W, H, lanes, V) + on / Math.max(1, V.length);
}
function touchUp(p, lanes, V) {   // small heading/tilt/zoom touch-up at a fixed spot (two rounds of coordinate steps)
  let best = { s: motionFit(p, lanes, V), p };
  for (const [k, steps] of [['yaw', [-4, -2, 2, 4].map((x) => x * D)], ['pitch', [-3, -1.5, 1.5, 3].map((x) => x * D)], ['f', [0.85, 0.93, 1.07, 1.15]], ['yaw', [-1, 1].map((x) => x * D)], ['pitch', [-0.75, 0.75].map((x) => x * D)]]) {
    const b0 = best.p;
    for (const s of steps) { const q = { ...b0, [k]: k === 'f' ? b0.f * s : b0[k] + s }; const sc = motionFit(q, lanes, V); if (sc > best.s) best = { s: sc, p: q }; }
  }
  return best;
}
const SH = process.argv.includes('--shard') ? process.argv[process.argv.indexOf('--shard') + 1].split('/').map(Number) : null;
let rows = [], row = 0, camN = 0;
if (process.argv.includes('--merge')) for (const f of process.argv[process.argv.indexOf('--merge') + 1].split(',')) rows.push(...JSON.parse(fs.readFileSync(f)));
else for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length) continue;
  const first = row; row += hv.length;
  const pole = marks[name]; if (!pole) continue;
  if (SH && camN++ % SH[1] !== SH[0]) continue;
  const e = idx[name], listed = e && e.lon != null ? [e.lon, e.lat] : c.at; if (!listed) continue;
  const a = areaFor(name, listed[0], listed[1]); if (!a) continue;
  const g = toXY(a, listed[0], listed[1]), pg = toXY(a, pole[0], pole[1]), grp = group(name, c, a, g);
  const V = flowOf(name), lanes = V && V.length ? MR.mrLanes(a.net, g) : null, Vs = V && V.length > 400 ? V.filter((_, i) => i % Math.ceil(V.length / 400) === 0) : V;
  hv.forEach((v, vi) => {
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat), st = (csv[first + vi] || [])[1] || '?';
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    const r = { name, vi, grp, st, poleListed: Math.hypot(pg.x - g.x, pg.y - g.y), poleHand: Math.hypot(pg.x - hp.x, pg.y - hp.y), listedHand: Math.hypot(g.x - hp.x, g.y - hp.y), nV: V ? V.length : 0 };
    const S = { hand: hp, listed: reaim(hp, g.x, g.y), pole: reaim(hp, pg.x, pg.y) };
    for (const [kk, p] of Object.entries(S)) {
      r['px_' + kk] = kk === 'hand' ? 0 : pixErr(hp, p);
      if (lanes && Vs && Vs.length >= 30) { r['v0_' + kk] = motionFit(p, lanes, Vs); const t = touchUp(p, lanes, Vs); r['v_' + kk] = t.s; r['pxT_' + kk] = pixErr(hp, t.p); }
    }
    rows.push(r); process.stderr.write('.');
  });
}
process.stderr.write('\n');
if (process.argv.includes('--json')) { fs.writeFileSync(process.argv[process.argv.indexOf('--json') + 1], JSON.stringify(rows)); process.exit(0); }
const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const pct = (a, f) => `${a.filter(f).length}/${a.length} (${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%)`;
function report(label, s) {
  if (!s.length) return;
  const cams = [...new Set(s.map((r) => r.name))].length;
  console.log(`\n[${label}] ${s.length} hand views on ${cams} marked cameras`);
  console.log(`  pole vs listed: median ${med(s.map((r) => r.poleListed)).toFixed(1)} m, within 9 m ${pct(s, (r) => r.poleListed <= 9)}`);
  console.log(`  pole vs your spot: median ${med(s.map((r) => r.poleHand)).toFixed(1)} m, within 5 m ${pct(s, (r) => r.poleHand <= 5)}, within 9 m ${pct(s, (r) => r.poleHand <= 9)}`);
  console.log(`  listed vs your spot: median ${med(s.map((r) => r.listedHand)).toFixed(1)} m, within 9 m ${pct(s, (r) => r.listedHand <= 9)}; pole closer to your spot than listed ${pct(s, (r) => r.poleHand < r.listedHand - 2)}, farther ${pct(s, (r) => r.poleHand > r.listedHand + 2)}`);
  console.log(`  hand line-up (your view moved there, same middle): listed ${Math.round(med(s.map((r) => r.px_listed)))} px, pole ${Math.round(med(s.map((r) => r.px_pole)))} px; within 20 px listed ${pct(s, (r) => r.px_listed <= 20)}, pole ${pct(s, (r) => r.px_pole <= 20)}; pole better ${pct(s, (r) => r.px_pole < r.px_listed - 5)}, worse ${pct(s, (r) => r.px_pole > r.px_listed + 5)}`);
  const t = s.filter((r) => r.v_hand != null);
  if (t.length) {
    console.log(`  video line-up (${t.length} with traffic; higher = map lanes explain the moving cars better), after a small touch-up at each spot:`);
    console.log(`    median score: your spot ${med(t.map((r) => r.v_hand)).toFixed(3)}, pole ${med(t.map((r) => r.v_pole)).toFixed(3)}, listed ${med(t.map((r) => r.v_listed)).toFixed(3)}`);
    const tie = 0.01;
    console.log(`    pole vs listed: pole better ${pct(t, (r) => r.v_pole > r.v_listed + tie)}, listed better ${pct(t, (r) => r.v_listed > r.v_pole + tie)}`);
    console.log(`    pole vs your spot: pole better ${pct(t, (r) => r.v_pole > r.v_hand + tie)}, yours better ${pct(t, (r) => r.v_hand > r.v_pole + tie)}`);
    console.log(`    best of the three by the video: yours ${pct(t, (r) => r.v_hand >= r.v_pole && r.v_hand >= r.v_listed)}, pole ${pct(t, (r) => r.v_pole > r.v_hand && r.v_pole >= r.v_listed)}, listed ${pct(t, (r) => r.v_listed > r.v_hand && r.v_listed > r.v_pole)}`);
    console.log(`    after the touch-up, px from your view: listed ${Math.round(med(t.map((r) => r.pxT_listed)))}, pole ${Math.round(med(t.map((r) => r.pxT_pole)))}, yours ${Math.round(med(t.map((r) => r.pxT_hand)))}`);
  }
}
report('all', rows);
for (const gname of ['hwy', 'int', 'ptz']) report(gname, rows.filter((r) => r.grp === gname));
report('still match today', rows.filter((r) => /still matches/.test(r.st)));
report('pole more than 9 m from listed', rows.filter((r) => r.poleListed > 9));
const o = process.argv.indexOf('--csv');
if (o > 0) { const K = ['listed', 'pole', 'hand'];
  fs.writeFileSync(process.argv[o + 1], 'camera,view,group,today,pole_from_listed_m,pole_from_yours_m,listed_from_yours_m,' + K.map((k) => `px_${k},video_${k},video_touchup_${k},px_after_touchup_${k}`).join(',') + '\n' +
    rows.map((r) => [JSON.stringify(r.name), r.vi, r.grp, JSON.stringify(r.st), r.poleListed.toFixed(1), r.poleHand.toFixed(1), r.listedHand.toFixed(1),
      ...K.flatMap((k) => [r['px_' + k] != null ? Math.round(r['px_' + k]) : '', r['v0_' + k] != null ? r['v0_' + k].toFixed(3) : '', r['v_' + k] != null ? r['v_' + k].toFixed(3) : '', r['pxT_' + k] != null ? Math.round(r['pxT_' + k]) : ''])].join(',')).join('\n') + '\n'); }
