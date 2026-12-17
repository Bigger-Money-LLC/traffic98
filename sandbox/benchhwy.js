// benchhwy.js - Dec 17: highway aim without Snap (Snap is rarely sure on highways and mostly wrong when it is).
// From the panel's pick at his pole mark, scored against his hand views (not "moved", not PTZ):
//   pick   = the panel's pick as it ships (road-kind height / tilt / zoom)
//   prior  = the pick's heading and tilt with height and zoom from his OTHER highway hand views (leave-one-camera-out medians)
//   split  = like prior, but highway cameras split by road: interstates (I-95, I-495: his views ~21 m up, tilt 12)
//            and other mile-marker roads (US-50, VA-123: ~10 m up, the same as intersections); the pick's heading
//   splitH = the pick as it ships, with only the height from that split
//   vp     = heading and tilt from the vanishing point of the long lines along the road (lane lines, edges of the
//            carriageway, barriers): the road's far end must sit where those lines meet. Height / zoom as in prior.
// Usage: NODE_PATH=... node benchhwy.js [--grp hwy|int|all] [--sig 2]   -> results/hwy-fit.txt and hwy-fit.json
const R2 = require('module').createRequire(__dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,CP,LCm,AC};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const C = m.exports, BI = require('./benchimg.js'), SB = __dirname, idx = require('./data/handbench/index.json');
const { shared, handViews, areaFor, toXY, comp, diff, CP, LCm: LC, AC } = C;
const W = 320, H = 240, D = Math.PI / 180, argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const GRP = opt('--grp', 'all'), SIG = +opt('--sig', 2) * D;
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
const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const fOf = (fov) => W / 2 / Math.tan((fov * D) / 2), fovOf = (f) => (2 * Math.atan(W / 2 / f)) / D;
const kindOf = (name) => (/^\s*I-?\s*\d/i.test(name) ? 'interstate' : /\bMM\b/i.test(name) ? 'otherMM' : 'int');
// 1. his hand views, by camera: height / tilt / zoom (for the leave-one-camera-out medians)
const hand = []; let row0 = 0;
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c), first = row0; row0 += hv.length;
  if (!hv.length || PTZ.has(name)) continue;
  hv.forEach((v, vi) => { if (/moved/.test(verdict[first + vi] || '')) return; hand.push({ name, h: v.cam.h, pitch: v.cam.pitch / D, fov: fovOf(v.cam.f * (W / (v.W || W))), hwy: /\bMM\b/i.test(name), kind: kindOf(name) }); });
}
function looPrior(name, grp, kind = null) {
  const s = hand.filter((r) => r.name !== name && (kind ? r.kind === kind : grp === 'hwy' ? r.hwy : !r.hwy));
  return { h: med(s.map((r) => r.h)), pitch: med(s.map((r) => r.pitch)), fov: med(s.map((r) => r.fov)) };
}
// 2. vanishing point of the road direction: support of edge pixels whose direction points at it
function vpScore(p, Es) {
  const far = AC.camProj(p, W, H, p.x + Math.cos(p.yaw) * 1e5, p.y + Math.sin(p.yaw) * 1e5, 0);
  if (!far || !isFinite(far.u)) return 0;
  let s = 0;
  for (const e of Es) {
    if (e.v <= far.v + 4) continue;   // lines along the road are on the ground, below the horizon
    const dx = far.u - e.u, dy = far.v - e.v, L = Math.hypot(dx, dy); if (L < 20) continue;
    const c = Math.min(1, Math.abs((dx * e.ex + dy * e.ey) / L)), a = Math.acos(c);
    s += Math.exp(-(a * a) / (2 * SIG * SIG));
  }
  return s / Math.max(1, Es.length);
}
function vpFit(p0, Es) {
  let best = null;
  for (let dy = -25; dy <= 25; dy += 1) for (let dp = -12; dp <= 12; dp += 1) {
    const q = { ...p0, yaw: p0.yaw + dy * D, pitch: p0.pitch + dp * D }; if (q.pitch < 2 * D) continue;
    const s = vpScore(q, Es); if (!best || s > best.s) best = { p: q, s };
  }
  for (let k = 0; k < 2; k++) for (let dy = -1; dy <= 1; dy += 0.25) for (let dp = -1; dp <= 1; dp += 0.25) {
    const q = { ...best.p, yaw: best.p.yaw + dy * D, pitch: best.p.pitch + dp * D }, s = vpScore(q, Es); if (s > best.s) best = { p: q, s };
  }
  return best;
}
const rows = []; let row = 0;
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length) continue;
  const first = row; row += hv.length;
  if (!marks[name] || PTZ.has(name)) continue;
  const e = idx[name]; if (!e || !e.clips || !e.clips.length) continue;
  const at = c.at || [hv[0].cam.lon, hv[0].cam.lat], a = areaFor(name, at[0], at[1]); if (!a) continue;
  const g = toXY(a, marks[name][0], marks[name][1]), cam = { name }, L4 = CP.camPriors(cam, a.net, g).slice(0, 4);
  const grp = C.group(name, c, a, g); if (grp === 'ptz' || (GRP !== 'all' && grp !== GRP)) continue;
  const am = BI.actMap(e.clips[0].f), Es0 = BI.edgesOf(am.bg, Math.max(18, am.top));
  const Es = Es0.filter((_, i) => i % Math.max(1, Math.ceil(Es0.length / 3000)) === 0);
  hv.forEach((v, vi) => {
    const st = verdict[first + vi] || '?'; if (/moved/.test(st)) return;
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat);
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    let p0 = null; L4.forEach((_, i) => { const p = CP.camPriorPose(cam, a.net, g, W, H, i, L4); if (p && (!p0 || diff(comp(p.yaw), comp(hp.yaw)) < diff(comp(p0.yaw), comp(hp.yaw)))) p0 = p; });
    if (!p0) return;
    const pr = looPrior(name, grp), p1 = { ...p0, h: pr.h, f: fOf(pr.fov) }, p1t = { ...p1, pitch: pr.pitch * D };
    const ps = looPrior(name, grp, kindOf(name)), p2 = { ...p0, h: ps.h, f: fOf(ps.fov), pitch: ps.pitch * D };
    const vf = vpFit(p1, Es), vf0 = vpFit(p0, Es);
    const r = { name, grp, st };
    r.pick = pixErr(hp, p0); r.prior = pixErr(hp, p1); r.priorTilt = pixErr(hp, p1t); r.vp = pixErr(hp, vf.p); r.vpShip = pixErr(hp, vf0.p);
    r.split = pixErr(hp, p2); r.splitH = pixErr(hp, { ...p0, h: ps.h }); r.kind = kindOf(name); r.hSplit = ps.h;
    r.handAim = pixErr(hp, { ...p1, yaw: hp.yaw, pitch: hp.pitch });   // his heading + tilt, prior height / zoom: what a perfect vp could give
    r.yPick = diff(comp(p0.yaw), comp(hp.yaw)); r.yVp = diff(comp(vf.p.yaw), comp(hp.yaw));
    r.tPick = Math.abs(p0.pitch - hp.pitch) / D; r.tVp = Math.abs(vf.p.pitch - hp.pitch) / D;
    r.sTrue = vpScore({ ...p1, yaw: hp.yaw, pitch: hp.pitch }, Es); r.sFit = vf.s;
    rows.push(r); process.stderr.write('.');
  });
}
process.stderr.write('\n');
const pct = (a, f) => `${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%`;
const out = [];
function report(label, s) {
  if (!s.length) return;
  out.push(`[${label}] ${s.length} views`);
  for (const k of ['pick', 'prior', 'priorTilt', 'split', 'splitH', 'vpShip', 'vp', 'handAim']) { const a = s.map((r) => r[k]); out.push(`  ${k.padEnd(9)} median ${med(a).toFixed(0).padStart(4)} px; within 20 px ${pct(a, (x) => x <= 20)}; within 40 px ${pct(a, (x) => x <= 40)}`); }
  out.push(`  heading off: pick ${med(s.map((r) => r.yPick)).toFixed(1)} -> vp ${med(s.map((r) => r.yVp)).toFixed(1)} deg; tilt off: pick ${med(s.map((r) => r.tPick)).toFixed(1)} -> vp ${med(s.map((r) => r.tVp)).toFixed(1)} deg; vp beats pick ${pct(s, (r) => r.vp < r.pick)}; his aim scores at least the fit ${pct(s, (r) => r.sTrue >= r.sFit - 0.005)}`);
}
report('all', rows); report('int', rows.filter((r) => r.grp === 'int')); report('hwy', rows.filter((r) => r.grp === 'hwy'));
report('hwy: interstates', rows.filter((r) => r.grp === 'hwy' && r.kind === 'interstate')); report('hwy: other mile-marker roads', rows.filter((r) => r.grp === 'hwy' && r.kind === 'otherMM'));
for (const k of ['interstate', 'otherMM', 'int']) { const q = looPrior('', '', k); out.push(`split prior ${k}: h ${q.h.toFixed(1)} m, tilt ${q.pitch.toFixed(0)}, zoom ${q.fov.toFixed(0)} deg (${hand.filter((r) => r.kind === k).length} hand views)`); }
const pr = looPrior('', 'hwy'), pi = looPrior('', 'int');
out.push(`priors from his hand views (not PTZ): hwy h ${pr.h.toFixed(1)} m, tilt ${pr.pitch.toFixed(0)}, zoom ${pr.fov.toFixed(0)} deg; int h ${pi.h.toFixed(1)} m, tilt ${pi.pitch.toFixed(0)}, zoom ${pi.fov.toFixed(0)} deg`);
console.log(out.join('\n'));
fs.writeFileSync('data/handbench/results/hwy-fit.txt', out.join('\n') + '\n');
fs.writeFileSync('data/handbench/results/hwy-fit.json', JSON.stringify({ note: 'benchhwy.js: per hand view, the height by road type (leave-one-camera-out) used by benchsnapjobs.js', rows: rows.map((r) => ({ name: r.name, grp: r.grp, kind: r.kind, hSplit: r.hSplit, pick: r.pick, splitH: r.splitH })) }));
