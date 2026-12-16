// benchrank2.js - Justin's option 2 (bench only): re-rank the top-4 road headings so the first pick is right more often.
// Every candidate keeps its own heading (no re-search after the pick: NOTES.md line 46 showed a narrow paint re-search
// after a right-heading click drifted, 9/14 vs 12/14 for plain rotation). Evidence per candidate:
//   map:    rank, prior score, road named in the camera's name, road class, distance from the listed spot,
//           angle to the named junction (intersections aim at its middle), reversal pair
//   motion: today's daylight clip (data/handbench/clips, 8:21 AM): moving things on a mapped road, motion along the
//           road, car-like speeds, keep-right agreement (as benchrerank.js)
// A linear ranker is learned with leave-one-camera-out, per group, so no camera ever grades itself.
// Scored on all 139 hand views and on the 44 that still match today's video (data/handbench/results/hand-views-vs-today.csv).
const R2 = require('module').createRequire('' + __dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs'), os = require('os');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,CP,namedJunction};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const { shared, handViews, group, areaFor, toXY, comp, diff, CP, namedJunction } = m.exports;
const MR = R2('./motionread.js'), LC = R2('./linecal.js');
const W = 320, H = 240, fps = 8, dt = 1 / fps, K = 4, D = Math.PI / 180, idx = JSON.parse(fs.readFileSync('data/handbench/index.json', 'utf8'));
// which views still match today (same row order as benchstale.js: cameras in file order, hand views in order)
const csv = fs.readFileSync('data/handbench/results/hand-views-vs-today.csv', 'utf8').trim().split('\n').slice(1).map((l) => l.match(/("[^"]*"|[^,]*)(,|$)/g).map((s) => s.replace(/,$/, '').replace(/^"|"$/g, '')));
const segD = (x, y, a, b) => { const vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / L2)); return { d: Math.hypot(x - a[0] - t * vx, y - a[1] - t * vy), tx: vx / Math.sqrt(L2), ty: vy / Math.sqrt(L2) }; };
function nearRoad(lanes, x, y) { let b = null; for (const l of lanes) for (let i = 1; i < l.pts.length; i++) { const s = segD(x, y, l.pts[i - 1], l.pts[i]); if (!b || s.d < b.d) b = s; } return b; }
function motion(p, lanes, V) { let on = 0, al = 0, sp = 0, na = 0;
  for (const v of V) { const a = LC.camRay(p, W, H, v.u, v.v), b = LC.camRay(p, W, H, v.u + v.du, v.v + v.dv); if (!a || !b) continue;
    if (Math.hypot(a.x - p.x, a.y - p.y) > 350) continue; const r = nearRoad(lanes, a.x, a.y), gx = b.x - a.x, gy = b.y - a.y, gl = Math.hypot(gx, gy);
    if (gl / dt >= 2 && gl / dt <= 40) sp++; if (r && r.d < 12) { on++; if (gl > 1e-3) { al += Math.abs(gx * r.tx + gy * r.ty) / gl; na++; } } }
  const tot = Math.max(1, V.length); return { onroad: on / tot, along: na ? al / na : 0, speed: sp / tot, keep: MR.mrScore(p, W, H, lanes, V) }; }
const flowOf = (name) => { const e = idx[name]; if (!e || !e.clips || !e.clips.length) return null;
  const cf = os.tmpdir() + '/t98flow_' + e.clips[0].f.replace(/\W/g, '_') + '_' + fps + '.json';
  if (fs.existsSync(cf)) return JSON.parse(fs.readFileSync(cf)); let V = []; try { V = MR.mrFlow(MR.mrFrames('data/handbench/' + e.clips[0].f, { W, H, fps }), { top: 24 }); } catch (err) {} fs.writeFileSync(cf, JSON.stringify(V)); return V; };
const CLS = { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, unclassified: 1, residential: 1 };
const FEAT = ['first', 'rank', 'score', 'named2', 'named1', 'cls', 'link', 'dist', 'jcos', 'rev', 'onroad', 'along', 'speed', 'keep', 'axis'];
// ---- build one row per hand view, with its candidates ----
const cache = {}, views = []; let row = 0;
for (const name of Object.keys(shared)) {
  const hv = handViews(shared[name]); if (!hv.length) continue;
  for (const v of hv) {
    const st = (csv[row++] || [])[1] || '?', c = shared[name], at = c.at || [v.cam.lon, v.cam.lat], a = areaFor(name, at[0], at[1]);
    if (!a) continue;
    if (!cache[name]) {
      const g = toXY(a, at[0], at[1]), net = a.net, cam = { name }, L = CP.camPriors(cam, net, g).slice(0, K), grp = group(name, c, a, g);
      const Vf = flowOf(name), V = Vf && Vf.length >= 15 ? Vf : null, lanes = V ? MR.mrLanes(net, g) : null, j = namedJunction(net, name, g);
      const jb = j && j.d > 8 && j.d < 80 ? Math.atan2(j.n.y - g.y, j.n.x - g.x) : null;
      const C = L.map((q, i) => ({ i, q, p: CP.camPriorPose(cam, net, g, W, H, i, L) })).filter((x) => x.p);
      // traffic moving up/down the picture runs along the view; across the picture, it crosses it. A busy road seen
      // end-on means the camera looks along the bigger road (tilt/zoom free: only the motion's angle in the picture counts)
      let vw = 0, vt = 0; for (const q of V || []) { const w = q.w || 1; vt += w; if (Math.abs(q.dv) > Math.abs(q.du)) vw += w; }
      const vert = vt ? vw / vt : 0.5;
      for (const x of C) {
        const mo = V ? motion(x.p, lanes, V) : { onroad: 0, along: 0, speed: 0, keep: 0 };
        const rev = C.some((y) => y !== x && diff(comp(y.p.yaw), comp(x.p.yaw)) > 150) ? 1 : 0;
        x.f = { first: x.i === 0 ? 1 : 0, rank: x.i, score: x.q.score, named2: x.q.named === 2 ? 1 : 0, named1: x.q.named === 1 ? 1 : 0, cls: CLS[(x.q.cls || '').replace(/_link$/, '')] || 0,
          link: /_link$/.test(x.q.cls || '') ? 1 : 0, dist: x.q.d / 40, jcos: jb == null ? 0 : Math.cos(x.p.yaw - jb), rev, ...mo };
        x.vert = vert;
      }
      const mc = Math.max(...C.map((x) => x.f.cls));
      for (const x of C) x.f.axis = (2 * vert - 1) * (x.f.cls - (C.filter((y) => y.q.road !== x.q.road).reduce((s, y) => Math.max(s, y.f.cls), 0) || x.f.cls));
      cache[name] = { grp, C, clip: !!V, vert };
    }
    const cc = cache[name], hy = comp(v.cam.yaw);
    views.push({ name, st, grp: cc.grp, clip: cc.clip, vert: cc.vert, C: cc.C.map((x) => ({ f: x.f, e: diff(comp(x.p.yaw), hy) })) });
  }
}
// ---- learn a linear ranker (pairwise logistic, right vs wrong candidates), leave one camera out ----
const vec = (f) => FEAT.map((k) => f[k]);
function train(rows, feats) {
  const n = feats.length, w = new Array(n).fill(0), P = [];
  for (const r of rows) for (const a of r.C) if (a.e <= 30) for (const b of r.C) if (b.e > 30) P.push([feats.map((k) => a.f[k] - b.f[k])]);
  if (!P.length) return w;
  for (let it = 0; it < 300; it++) { const gr = new Array(n).fill(0);
    for (const [d] of P) { const z = d.reduce((s, x, k) => s + x * w[k], 0), q = 1 / (1 + Math.exp(z)); for (let k = 0; k < n; k++) gr[k] += q * d[k]; }
    for (let k = 0; k < n; k++) w[k] += 0.5 * (gr[k] / P.length - 0.02 * w[k]); }
  return w;
}
const pick = (r, feats, w) => r.C.reduce((a, b) => (feats.reduce((s, k, i) => s + w[i] * b.f[k], 0) > feats.reduce((s, k, i) => s + w[i] * a.f[k], 0) ? b : a));
function evalSet(label, filt, feats) {
  const out = {};
  for (const g of ['int', 'hwy', 'all']) {
    const test = views.filter((r) => r.C.length && filt(r) && (g === 'all' ? r.grp !== 'ptz' : r.grp === g));
    let f10 = 0, f30 = 0, r10 = 0, r30 = 0, c30 = 0;
    for (const r of test) {
      const trainRows = views.filter((q) => q.name !== r.name && q.C.length && (!process.env.TRAIN_MATCH || q.st === 'still matches') && (g === 'all' ? q.grp === r.grp : q.grp === g));   // all views except this camera's (both sets)
      const w = train(trainRows, feats), p = pick(r, feats, w);
      f10 += r.C[0].e <= 10; f30 += r.C[0].e <= 30; r10 += p.e <= 10; r30 += p.e <= 30; c30 += r.C.some((x) => x.e <= 30);
    }
    const pc = (x) => (test.length ? Math.round(100 * x / test.length) : 0) + '%';
    out[g] = `n ${String(test.length).padStart(3)} | first guess <=10 ${pc(f10)} <=30 ${pc(f30)} | re-ranked <=10 ${pc(r10)} <=30 ${pc(r30)} | best of 4 <=30 ${pc(c30)}`;
  }
  console.log(`\n${label}  [${feats.join(',')}]`); for (const [g, s] of Object.entries(out)) console.log(`  ${g.padEnd(4)} ${s}`);
}
const SETS = { all139: () => true, match44: (r) => r.st === 'still matches' };
const FSETS = (process.env.FSETS || 'map:first,rank,score,named2,named1,cls,link,dist,jcos,rev;motion:first,onroad,along,speed,keep;both:' + FEAT.join(',')).split(';').map((s) => s.split(':'));
console.log('views', views.length, 'with a clip', views.filter((r) => r.clip).length, 'PTZ views (left out of int/hwy)', views.filter((r) => r.grp === 'ptz').length);
for (const [sn, filt] of Object.entries(SETS)) for (const [fn, fl] of FSETS) evalSet(`${sn} / ${fn}`, (r) => filt(r) && r.clip, fl.split(','));
if (process.env.WEIGHTS) for (const g of ['int', 'hwy']) { const fl = FEAT, w = train(views.filter((q) => q.grp === g && q.C.length), fl); console.log(g, fl.map((k, i) => k + '=' + w[i].toFixed(2)).join(' ')); }
// evidence: for views where the top 4 hold a right and a wrong heading, how often each cue alone picks a right one
if (process.env.EVID) for (const [sn, filt] of Object.entries(SETS)) for (const g of ['int', 'hwy']) {
  const rs = views.filter((r) => filt(r) && r.clip && r.grp === g && r.C.some((x) => x.e <= 30) && r.C.some((x) => x.e > 30));
  const o = { cases: rs.length, chance: Math.round(rs.reduce((s, r) => s + r.C.filter((x) => x.e <= 30).length / r.C.length, 0)) };
  for (const k of FEAT) o[k] = rs.filter((r) => r.C.reduce((a, b) => (b.f[k] > a.f[k] ? b : a)).e <= 30).length;
  // busy road end-on: most motion up/down the picture <=> camera looks along the bigger road?
  const ax = views.filter((r) => filt(r) && r.clip && r.grp === g && r.C.some((x) => x.e <= 30));
  const big = ax.filter((r) => { const right = r.C.find((x) => x.e <= 30), mc = Math.max(...r.C.map((x) => x.f.cls)); return right.f.cls === mc; });
  o.lookAlongBigRoad = `${big.length}/${ax.length}`; o.vertWhenAlongBig = (big.reduce((s, r) => s + r.vert, 0) / Math.max(1, big.length)).toFixed(2);
  o.vertOtherwise = (ax.filter((r) => !big.includes(r)).reduce((s, r) => s + r.vert, 0) / Math.max(1, ax.length - big.length)).toFixed(2);
  console.log(sn, g, JSON.stringify(o));
}
