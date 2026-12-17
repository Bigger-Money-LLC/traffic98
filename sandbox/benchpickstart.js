// benchpickstart.js - after a pick in the direction panel, how far is the camera still from the hand view?
// The panel sets the picked road heading with the road kind's default tilt, zoom and height (campose camPriorPose).
// For every hand view whose right heading is among the four (the one a person would click = closest to the hand
// heading), compare that start pose with the hand view: heading, tilt, zoom, height, and how far the road lines land
// from where the hand view puts them (median pixels at 320 wide, ground points 15-120 m ahead that the hand view sees).
// Usage: NODE_PATH=... node benchpickstart.js [--csv out.csv] [--marked] [--pole]
//   --marked only cameras with a pole mark (data/handbench/pole-marks.txt); --pole also starts from the marked pole spot
const R2 = require('module').createRequire('' + __dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,CP,LCm,AC};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const { shared, handViews, group, areaFor, toXY, comp, diff, CP, LCm, AC } = m.exports;
const W = 320, H = 240, D = Math.PI / 180;
const verdict = {};
for (const ln of fs.readFileSync('data/handbench/results/hand-views-vs-today.csv', 'utf8').trim().split('\n').slice(1)) {
  const c = ln.match(/("([^"]|"")*"|[^,]*)/g).filter((x, i, a) => i % 2 === 0 || x !== '');
  const cells = ln.split(','); verdict[cells[0].replace(/"/g, '') + '|' + cells[1]] = cells;
}
const fov = (p) => 2 * Math.atan(W / 2 / p.f) / D;
function pixErr(hp, sp) {   // ground points the hand view sees (15-120 m ahead): where the start pose puts them
  const e = [];
  for (let u = 16; u < W; u += 32) for (let v = 40; v < H; v += 20) {
    const r = LCm.camRay(hp, W, H, u, v); if (!r || r.r < 15 || r.r > 120) continue;
    const q = AC.camProj(sp, W, H, r.x, r.y, 0);
    e.push(q && isFinite(q.u) ? Math.min(400, Math.hypot(q.u - u, q.v - v)) : 400);
  }
  e.sort((a, b) => a - b); return e.length ? e[e.length >> 1] : null;
}
const marks = {};
for (const l of fs.readFileSync('data/handbench/pole-marks.txt', 'utf8').split('\n')) { const q = l.match(/^(.*?)\s+pole (-?[\d.]+), (-?[\d.]+)/); if (q && !l.startsWith('#')) marks[q[1]] = [+q[3], +q[2]]; }
const onlyMarked = process.argv.includes('--marked') || process.argv.includes('--pole'), usePole = process.argv.includes('--pole');
const rows = [];
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length) continue;
  if (onlyMarked && !marks[name]) continue;
  const at = c.at || [hv[0].cam.lon, hv[0].cam.lat], a = areaFor(name, at[0], at[1]); if (!a) continue;
  const g = usePole ? toXY(a, marks[name][0], marks[name][1]) : toXY(a, at[0], at[1]), grp = group(name, c, a, g), cam = { name };
  const L = CP.camPriors(cam, a.net, g).slice(0, 4);
  hv.forEach((v, vi) => {
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat);
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    let best = null, bi = -1;
    L.forEach((_, i) => { const p = CP.camPriorPose(cam, a.net, g, W, H, i, L); if (p && (!best || diff(comp(p.yaw), comp(hp.yaw)) < diff(comp(best.yaw), comp(hp.yaw)))) { best = p; bi = i; } });
    if (!best) return;
    const dh = diff(comp(best.yaw), comp(hp.yaw));
    rows.push({ name, vi, grp, rank: bi + 1, inTop4: dh <= 30, dHead: dh, dTilt: (best.pitch - hp.pitch) / D, zoom: fov(best) / fov(hp),
      dH: best.h - hp.h, dPos: Math.hypot(best.x - hp.x, best.y - hp.y), px: pixErr(hp, best),
      pxRot: pixErr(hp, { ...hp, yaw: best.yaw }),   // only the heading wrong (tilt/zoom/height as the hand view)
      pxShape: pixErr(hp, { ...best, yaw: hp.yaw }),
      pxSpot: pixErr(hp, { ...hp, x: best.x, y: best.y }),   // only the camera's spot wrong (listed spot vs where the hand view put it)
      pxTZH: pixErr(hp, { ...hp, h: best.h, pitch: best.pitch, f: best.f }),   // only tilt/zoom/height wrong
      pxAfterNudge: pixErr(hp, { ...best, yaw: hp.yaw }),
      // a second click: nine small copies, tilt -6/0/+6 deg x zoom wider/as is/closer; the person clicks the best
      px2nd: Math.min(...[-6, 0, 6].flatMap((t) => [1.33, 1, 0.75].map((z) => pixErr(hp, { ...best, pitch: best.pitch + t * D, f: best.f / z })))),
      px2ndTurned: Math.min(...[-6, 0, 6].flatMap((t) => [1.33, 1, 0.75].map((z) => pixErr(hp, { ...best, yaw: hp.yaw, pitch: best.pitch + t * D, f: best.f / z })))) });   // what's left once the person turns it right   // heading right, tilt/zoom/height the road-kind defaults
  });
}
const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const pct = (a, f) => `${a.filter(f).length}/${a.length} (${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%)`;
const sets = { all: rows.filter((r) => r.inTop4) };
for (const gname of ['int', 'hwy', 'ptz']) sets[gname] = sets.all.filter((r) => r.grp === gname);
console.log(`hand views ${rows.length}; right heading among the four (within 30 deg): ${pct(rows, (r) => r.inTop4)}`);
for (const [k, s] of Object.entries(sets)) {
  if (!s.length) continue;
  console.log(`\n[${k}] ${s.length} picks`);
  console.log(`  heading off: median ${med(s.map((r) => r.dHead)).toFixed(0)} deg; within 8: ${pct(s, (r) => r.dHead <= 8)}, within 15: ${pct(s, (r) => r.dHead <= 15)}`);
  console.log(`  tilt off: median |${med(s.map((r) => Math.abs(r.dTilt))).toFixed(0)}| deg (pick minus hand ${med(s.map((r) => r.dTilt)).toFixed(0)}); within 6: ${pct(s, (r) => Math.abs(r.dTilt) <= 6)}`);
  console.log(`  zoom: median width ratio ${med(s.map((r) => r.zoom)).toFixed(2)}; within x1.3: ${pct(s, (r) => r.zoom < 1.3 && r.zoom > 1 / 1.3)}`);
  console.log(`  height off: median |${med(s.map((r) => Math.abs(r.dH))).toFixed(1)}| m; camera spot off: median ${med(s.map((r) => r.dPos)).toFixed(0)} m`);
  console.log(`  road lines off (median px at 320 wide): as picked ${med(s.map((r) => r.px)).toFixed(0)}, heading only wrong ${med(s.map((r) => r.pxRot)).toFixed(0)}, spot only wrong ${med(s.map((r) => r.pxSpot)).toFixed(0)}, tilt/zoom/height only wrong ${med(s.map((r) => r.pxTZH)).toFixed(0)}`);
  console.log(`  within 20 px of the hand view: as picked ${pct(s, (r) => r.px <= 20)}, after a perfect turn ${pct(s, (r) => r.pxAfterNudge <= 20)}, with the hand view's spot+tilt+zoom+height but picked heading ${pct(s, (r) => r.pxRot <= 20)}`);
  console.log(`  with a second click (9 copies: tilt -6/0/+6 x zoom): median ${med(s.map((r) => r.px2nd)).toFixed(0)} px, within 40 px ${pct(s, (r) => r.px2nd <= 40)}; and the heading nudged right too: median ${med(s.map((r) => r.px2ndTurned)).toFixed(0)} px, within 40 px ${pct(s, (r) => r.px2ndTurned <= 40)}, within 20 px ${pct(s, (r) => r.px2ndTurned <= 20)}`);
  console.log(`  inside Snap's known reach (heading <= 20, tilt <= 6, zoom within x1.3): ${pct(s, (r) => r.dHead <= 20 && Math.abs(r.dTilt) <= 6 && r.zoom < 1.3 && r.zoom > 1 / 1.3)}`);
}
const o = process.argv.indexOf('--csv');
if (o > 0) fs.writeFileSync(process.argv[o + 1], 'camera,view,group,rank,in_top4,heading_off,tilt_off,zoom_ratio,height_off,spot_off_m,px_as_picked,px_heading_only,px_shape_only\n' +
  rows.map((r) => [JSON.stringify(r.name), r.vi, r.grp, r.rank, r.inTop4, r.dHead.toFixed(1), r.dTilt.toFixed(1), r.zoom.toFixed(2), r.dH.toFixed(1), r.dPos.toFixed(1), r.px && r.px.toFixed(0), r.pxRot && r.pxRot.toFixed(0), r.pxShape && r.pxShape.toFixed(0)].join(',')).join('\n') + '\n');
