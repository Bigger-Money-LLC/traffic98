// benchspot.js - Justin's ask (Dec 16, bench only): where does each camera really stand, and can it be guessed?
// Truth: the camera spot of each hand view (data/shared-calib.json). Listed spot: the feed's own location (index.json
// lat/lon, else the saved "at"). No aerial photo here (that host is closed to this computer), so this tests only what
// the road map can tell:
//   listed     the feed's spot as is
//   roadside   pushed off the road surface to its nearest edge + 3 m (cameras stand beside the road)
//   corner     at a junction: the four corners of the nearest junction (road edges + 3 m); the one nearest the listed spot
//   corner*    the best of those corners (what one more click on the right corner would get)
// Each guess is scored by its distance to the hand spot and by the line-up: the hand view's tilt/zoom/height, aimed at
// the same middle of the picture from the guessed spot (only the spot wrong), median px at 320 wide.
// Usage: NODE_PATH=... node benchspot.js [--csv out.csv]
const R2 = require('module').createRequire('' + __dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,CP,LCm,AC};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const { shared, handViews, group, areaFor, toXY, comp, diff, CP, LCm: LC, AC } = m.exports;
const W = 320, H = 240, D = Math.PI / 180, LANE = AC.LANE || 3.5, idx = JSON.parse(fs.readFileSync('data/handbench/index.json', 'utf8'));
const csv = fs.readFileSync('data/handbench/results/hand-views-vs-today.csv', 'utf8').trim().split('\n').slice(1).map((l) => l.match(/("[^"]*"|[^,]*)(,|$)/g).map((s) => s.replace(/,$/, '').replace(/^"|"$/g, '')));
function pixErr(hp, sp) {
  const e = [];
  for (let u = 16; u < W; u += 32) for (let v = 40; v < H; v += 20) {
    const r = LC.camRay(hp, W, H, u, v); if (!r || r.r < 15 || r.r > 120) continue;
    const q = AC.camProj(sp, W, H, r.x, r.y, 0);
    e.push(q && isFinite(q.u) ? Math.min(400, Math.hypot(q.u - u, q.v - v)) : 400);
  }
  e.sort((a, b) => a - b); return e.length ? e[e.length >> 1] : null;
}
function reaim(hp, x, y) {   // the hand view moved to (x, y), turned and tilted to look at the same middle
  const r = LC.camRay(hp, W, H, W / 2, H / 2), t = r && r.r < 400 ? r : { x: hp.x + Math.cos(hp.yaw) * 120, y: hp.y + Math.sin(hp.yaw) * 120 };
  const d = Math.hypot(t.x - x, t.y - y) || 1;
  return { ...hp, x, y, yaw: Math.atan2(t.y - y, t.x - x), pitch: Math.atan2(hp.h, d) };
}
// road pieces with half-widths: a two-way pair (id ...f / ...r) is one road 2 x lanes wide about its centre line
function roads(net) {
  const out = [];
  for (const e of net.list) {
    if (!e.pts || e.pts.length < 2) continue;
    const pair = /[fr]$/.test(e.id) && net.edges[e.id.slice(0, -1) + (e.id.endsWith('f') ? 'r' : 'f')];
    if (pair && e.id.endsWith('r')) continue;
    out.push({ pts: e.pts, hw: (pair ? (e.nl || 1) : (e.nl || 1) / 2) * LANE + 0.5, e });
  }
  return out;
}
const segD = (x, y, a, b) => { const vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / L2));
  const px = a[0] + t * vx, py = a[1] + t * vy; return { d: Math.hypot(x - px, y - py), px, py }; };
function nearest(R, x, y) { let b = null; for (const r of R) for (let i = 1; i < r.pts.length; i++) { const s = segD(x, y, r.pts[i - 1], r.pts[i]); const gap = s.d - r.hw; if (!b || gap < b.gap) b = { ...s, gap, r }; } return b; }
function roadside(R, x, y) {   // off every road surface, 3 m past the nearest edge
  let p = [x, y];
  for (let k = 0; k < 4; k++) {
    const n = nearest(R, p[0], p[1]); if (!n || n.gap >= 3) break;
    let ux = p[0] - n.px, uy = p[1] - n.py, L = Math.hypot(ux, uy);
    if (L < 0.01) { ux = 1; uy = 0; L = 1; }
    p = [n.px + (ux / L) * (n.r.hw + 3), n.py + (uy / L) * (n.r.hw + 3)];
  }
  return p;
}
function corners(net, R, x, y) {   // corners of the nearest junction within 60 m: between neighbouring arms, both edges + 3 m
  let J = null;
  for (const id of net.junctions || []) { const n = net.nodes[id]; if (!n) continue; const d = Math.hypot(n.x - x, n.y - y); if (d < 60 && (!J || d < J.d)) J = { id, n, d }; }
  if (!J) return [];
  const arms = [];
  for (const k of [...(net.ins[J.id] || []), ...(net.outs[J.id] || [])]) {
    const e = typeof k === 'object' ? k : net.edges[k]; if (!e || !e.pts || e.pts.length < 2) continue;
    const a = e.pts[0], z = e.pts[e.pts.length - 1], atStart = Math.hypot(a[0] - J.n.x, a[1] - J.n.y) < Math.hypot(z[0] - J.n.x, z[1] - J.n.y);
    const q = atStart ? e.pts[Math.min(e.pts.length - 1, 1)] : e.pts[Math.max(0, e.pts.length - 2)];
    const ang = Math.atan2(q[1] - J.n.y, q[0] - J.n.x);
    const pair = /[fr]$/.test(e.id) && net.edges[e.id.slice(0, -1) + (e.id.endsWith('f') ? 'r' : 'f')];
    const hw = (pair ? (e.nl || 1) : (e.nl || 1) / 2) * LANE + 0.5;
    const same = arms.find((r) => Math.abs(((ang - r.ang + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) < 20 * D);
    if (same) same.hw = Math.max(same.hw, hw); else arms.push({ ang, hw });
  }
  if (arms.length < 2) return [];
  arms.sort((p, q) => p.ang - q.ang);
  const out = [];
  for (let i = 0; i < arms.length; i++) {
    const A = arms[i], B = arms[(i + 1) % arms.length];
    let th = B.ang - A.ang; if (th <= 0) th += 2 * Math.PI;
    if (th > 170 * D) continue;   // a straight-through gap has no corner
    const s = Math.sin(th), ua = [Math.cos(A.ang), Math.sin(A.ang)], ub = [Math.cos(B.ang), Math.sin(B.ang)];
    const t = (A.hw + 3) / s, u = (B.hw + 3) / s;   // u along A (keeps B's edge distance), t along B
    out.push([J.n.x + u * ua[0] + t * ub[0], J.n.y + u * ua[1] + t * ub[1]]);
  }
  return out;
}
const rows = []; let row = 0;
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length) continue;
  const first = row; row += hv.length;
  const e = idx[name], listed = e && e.lon != null ? [e.lon, e.lat] : c.at; if (!listed) continue;
  const a = areaFor(name, listed[0], listed[1]); if (!a) continue;
  const g = toXY(a, listed[0], listed[1]), grp = group(name, c, a, g), R = roads(a.net), cs = corners(a.net, R, g.x, g.y);
  hv.forEach((v, vi) => {
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat), st = (csv[first + vi] || [])[1] || '?';
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    const hn = nearest(R, hp.x, hp.y);
    const G = { listed: [g.x, g.y], roadside: roadside(R, g.x, g.y) };
    if (cs.length) {
      G.corner = cs.reduce((p, q) => (Math.hypot(q[0] - g.x, q[1] - g.y) < Math.hypot(p[0] - g.x, p[1] - g.y) ? q : p));
      G['corner*'] = cs.reduce((p, q) => (Math.hypot(q[0] - hp.x, q[1] - hp.y) < Math.hypot(p[0] - hp.x, p[1] - hp.y) ? q : p));
    }
    const r = { name, vi, grp, st, handGap: hn ? hn.gap : null, nCorners: cs.length };
    for (const [kk, p] of Object.entries(G)) { r['d_' + kk] = Math.hypot(p[0] - hp.x, p[1] - hp.y); r['px_' + kk] = pixErr(hp, reaim(hp, p[0], p[1])); }
    rows.push(r);
  });
}
const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const pct = (a, f) => `${a.filter(f).length}/${a.length} (${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%)`;
function report(label, s) {
  if (!s.length) return;
  console.log(`\n[${label}] ${s.length} hand views`);
  console.log(`  hand spot vs nearest road edge: median ${med(s.map((r) => r.handGap)).toFixed(1)} m outside (negative = on the road); on the road surface ${pct(s, (r) => r.handGap < 0)}`);
  for (const kk of ['listed', 'roadside', 'corner', 'corner*']) {
    const t = s.filter((r) => r['d_' + kk] != null); if (!t.length) continue;
    console.log(`  ${kk.padEnd(9)} (${t.length}) spot off median ${med(t.map((r) => r['d_' + kk])).toFixed(0).padStart(3)} m, within 9 m ${pct(t, (r) => r['d_' + kk] <= 9)}; lines off median ${String(Math.round(med(t.map((r) => r['px_' + kk])))).padStart(3)} px, within 20 px ${pct(t, (r) => r['px_' + kk] <= 20)}`);
  }
  const t = s.filter((r) => r.d_corner != null);
  if (t.length) console.log(`  same views, listed spot: lines off median ${Math.round(med(t.map((r) => r.px_listed)))} px; nearest corner closer than listed ${pct(t, (r) => r.d_corner < r.d_listed - 2)}, farther ${pct(t, (r) => r.d_corner > r.d_listed + 2)}`);
}
report('all', rows);
for (const gname of ['int', 'hwy', 'ptz']) report(gname, rows.filter((r) => r.grp === gname));
report('still match today', rows.filter((r) => /still matches/.test(r.st)));
const o = process.argv.indexOf('--csv');
if (o > 0) { const K = ['listed', 'roadside', 'corner', 'corner*'];
  fs.writeFileSync(process.argv[o + 1], 'camera,view,group,today,hand_spot_outside_road_m,corners,' + K.map((k) => `spot_off_${k}_m,px_${k}`).join(',') + '\n' +
    rows.map((r) => [JSON.stringify(r.name), r.vi, r.grp, JSON.stringify(r.st), r.handGap != null ? r.handGap.toFixed(1) : '', r.nCorners, ...K.flatMap((k) => [r['d_' + k] != null ? r['d_' + k].toFixed(1) : '', r['px_' + k] != null ? Math.round(r['px_' + k]) : ''])].join(',')).join('\n') + '\n'); }
