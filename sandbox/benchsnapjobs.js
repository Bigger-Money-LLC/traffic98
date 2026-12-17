// benchsnapjobs.js - Dec 17: the job list for benchsnap.py (Snap on Justin's PC, Soap, where the aerial photo and
// the matcher model are). One job per hand view in results/edges-fit.json (pole-mark cameras, not PTZ, not "moved"):
// its dawn still, the area's lon/lat -> local metre frame, his hand view (truth), the panel's pick at his pole mark,
// the pick with the heading fitted from straight edges (benchedges.js --mode yaw), and the pick with its height
// by road type (benchhwy.js: interstates ~21 m, other mile-marker roads and intersections ~10 m; 'split').
// Usage: node benchsnapjobs.js   -> data/handbench/snapjobs.json
const R2 = require('module').createRequire(__dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,areaFor};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const { shared, handViews, areaFor } = m.exports, idx = require('./data/handbench/index.json');
const E = JSON.parse(fs.readFileSync('data/handbench/results/edges-fit.json', 'utf8'));
const HS = {}; for (const r of JSON.parse(fs.readFileSync('data/handbench/results/hwy-fit.json', 'utf8')).rows) HS[r.name] = r.hSplit;
const pose = (p) => ({ x: p.x, y: p.y, h: p.h, yaw: p.yaw, pitch: p.pitch, f: p.f, roll: p.roll || 0 });
const jobs = [];
for (const r of E.rows) {
  const c = shared[r.name], hv = handViews(c), at = c.at || [hv[0].cam.lon, hv[0].cam.lat], a = areaFor(r.name, at[0], at[1]);
  const still = ((idx[r.name] || {}).files || []).filter((f) => f.slot === 'dawn').map((f) => f.f)[0];
  if (!a || !still) continue;
  jobs.push({ name: r.name, grp: r.grp, still: 'data/handbench/' + still, W: 320, H: 240, top: 18,
    proj: { lon0: a.proj.lon0, lat0: a.proj.lat0, kx: a.proj.kx, ky: a.proj.ky },
    hand: pose(r.hp), pick: pose(r.p0), edge: pose(r.fit), split: { ...pose(r.p0), h: HS[r.name] != null ? HS[r.name] : r.p0.h } });
}
fs.writeFileSync('data/handbench/snapjobs.json', JSON.stringify({ note: 'benchsnapjobs.js: one job per hand view for benchsnap.py', jobs }, null, 0));
console.log('snapjobs.json:', jobs.length, 'jobs');
