// benchstale.js - Justin's option 1 (bench only): is each hand view still what the camera shows today?
// For every hand-set view: run the app's own "did the camera move" check (linecal moveCheck, the same order as
// twinui viewCheck: saved fingerprint, its alternates, plus the reference picture in data/calref taken when the view
// was set) against a frame from today's clip (data/handbench/clips). Then score the automatic aim (road heading
// guesses, campose) only on the views that still match: first guess and top 4 within 10 and 30 degrees.
// Usage: node benchstale.js [--list]   (NODE_PATH must reach jpeg-js and pngjs, as for benchhand.js)
const R2 = require('module').createRequire('' + __dirname + '/x.js'); process.chdir(__dirname);
const fs = require('fs'), cp = require('child_process');
const src = fs.readFileSync('benchhand.js', 'utf8'), cut = src.indexOf('// ---------- run ----------');
const m = { exports: {} };
new Function('require', 'module', 'exports', '__dirname', 'process', src.slice(0, cut) +
  ';module.exports={shared,handViews,group,areaFor,toXY,comp,diff,key,CP,readJpeg:typeof readJpeg!=="undefined"?readJpeg:null};')(R2, m, m.exports, __dirname, { ...process, argv: ['', ''] });
const { shared, handViews, group, areaFor, toXY, comp, diff, key, CP } = m.exports;
const L = require('./linecal.js'), jpeg = R2('jpeg-js');
if (typeof globalThis.atob === 'undefined') { globalThis.atob = (s) => Buffer.from(s, 'base64').toString('binary'); globalThis.btoa = (s) => Buffer.from(s, 'binary').toString('base64'); }
const W = 320, H = 240, idx = JSON.parse(fs.readFileSync('data/handbench/index.json', 'utf8'));
const T = (im, w, h) => L.thumbOf(im, w, h, L.bannerTop(im, w, h));
function clipFrame(f) {   // middle of today's clip as RGBA 320x240
  try { const b = cp.execFileSync('ffmpeg', ['-v', 'error', '-ss', '6', '-i', 'data/handbench/' + f, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', W + 'x' + H, '-'], { maxBuffer: 1 << 24 });
    return b.length === W * H * 4 ? new Uint8ClampedArray(b) : null; } catch (e) { return null; } }
const calref = fs.readdirSync('data/calref');
function refPic(name, t) {   // reference picture saved when the view was set (within 10 min)
  const k = key(name); let best = null;
  for (const f of calref) { if (f.slice(0, f.lastIndexOf('__')) !== k) continue; const ft = +f.slice(f.lastIndexOf('__') + 2).split('_')[0];
    if (Math.abs(ft - (t || 0)) < 6e5 && (!best || Math.abs(ft - t) < best.d)) best = { f, d: Math.abs(ft - t) }; }
  if (!best) return null;
  const j = jpeg.decode(fs.readFileSync('data/calref/' + best.f), { useTArray: true, formatAsRGBA: true });
  return { f: best.f, th: T(new Uint8ClampedArray(j.data), j.width, j.height) };
}
function viewCheck(ref, alts, base, th) {   // twinui.js viewCheck, without the "recent" picture
  let m = ref ? L.moveCheck(ref, th, base) : null;
  for (const a of alts || []) { if (m && !m.moved) break; const c = L.moveCheck(a, th, 1); if (!m || !c.moved || c.same > m.same) m = c; }
  return m;
}
const rows = [];
for (const name of Object.keys(shared)) {
  const hv = handViews(shared[name]); if (!hv.length) continue;
  const e = idx[name], clip = e && e.clips && e.clips[0];
  const fr = clip ? clipFrame(clip.f) : null, th = fr ? T(fr, W, H) : null;
  for (const v of hv) {
    const r = { name, t: v.t, size: (v.W || '?') + 'x' + (v.H || '?') };
    if (!th) { r.status = 'no clip'; rows.push(r); continue; }
    const alts = (v.alts || []).map(L.thumbUnpack), ref = v.thumb ? L.thumbUnpack(v.thumb) : null, rp = refPic(name, v.t);
    if (rp) alts.push(rp.th);
    if (!ref && !alts.length) { r.status = 'no saved picture'; rows.push(r); continue; }
    const mm = viewCheck(ref, alts, v.base || 1, th);
    Object.assign(r, { same: +mm.same.toFixed(2), best: +mm.best.toFixed(2), moved: mm.moved, status: mm.moved ? 'moved' : 'matches', calref: !!rp, v });
    rows.push(r);
  }
}
if (process.argv.includes('--list')) for (const r of rows) console.log([r.name, r.status, r.same ?? '', r.best ?? '', r.calref ? 'calref' : ''].join('\t'));
const cnt = (s) => rows.filter((r) => r.status === s).length;
console.log(`hand views ${rows.length} on ${new Set(rows.map((r) => r.name)).size} cameras: matches ${cnt('matches')}, moved ${cnt('moved')}, no clip ${cnt('no clip')}, no saved picture ${cnt('no saved picture')}`);
// rescore the automatic aim: first guess and top 4 road headings (campose) within 10 and 30 deg of the hand heading
const pc = (a, n) => n ? Math.round(100 * a / n) + '%' : '-';
// views the matcher called moved that a look at then / last night / today shows are the same view (rain or dark reference)
const EYE_SAME = ['I-495 / MM 49 / NB', 'I-66 / MM 65.3 / WB', 'I-66 / MM 67.3 / WB', 'US-29 / MM 238 / NB'];
function score(label, list) {
  const S = { all: { n: 0, f10: 0, f30: 0, t10: 0, t30: 0, cams: new Set() } }; let noArea = 0;
  for (const r of list) {
    const c = shared[r.name], at = c.at || [r.v.cam.lon, r.v.cam.lat], a = areaFor(r.name, at[0], at[1]);
    if (!a) { noArea++; continue; }
    const g = toXY(a, at[0], at[1]), grp = group(r.name, c, a, g), hy = comp(r.v.cam.yaw), cam = { name: r.name };
    const Lp = CP.camPriors(cam, a.net, g).slice(0, 8);
    const P = Lp.map((_, i) => CP.camPriorPose(cam, a.net, g, W, H, i, Lp)).filter(Boolean).map((p) => diff(comp(p.yaw), hy));
    for (const k of ['all', grp]) { const s = S[k] = S[k] || { n: 0, f10: 0, f30: 0, t10: 0, t30: 0, cams: new Set() };
      s.n++; s.cams.add(r.name); const e0 = P.length ? P[0] : 999, e4 = P.length ? Math.min(...P.slice(0, 4)) : 999;
      s.f10 += e0 <= 10; s.f30 += e0 <= 30; s.t10 += e4 <= 10; s.t30 += e4 <= 30; }
  }
  console.log(`\n${label}` + (noArea ? ` (${noArea} with no road map here, left out)` : ''));
  for (const [k, s] of Object.entries(S)) console.log(`  ${k.padEnd(4)} views ${s.n} cams ${s.cams.size} | first <=10 ${pc(s.f10, s.n)} <=30 ${pc(s.f30, s.n)} | top-4 <=10 ${pc(s.t10, s.n)} <=30 ${pc(s.t30, s.n)}`);
}
const withV = (x) => x.v || (x.v = handViews(shared[x.name]).find((v) => v.t === x.t));
score('A. every hand view (no stale filter)', rows.filter(withV));
score('B. only views the matcher says still match today', rows.filter((x) => x.status === 'matches'));
score('C. B plus the moved calls a look showed were the same view', rows.filter((x) => x.status === 'matches' || (x.status === 'moved' && EYE_SAME.includes(x.name))));
// lighting of the reference: a view set in the dark compared with today's daylight clip is not a fair match
const dark = (t) => { const h = new Date(t - 5 * 3600e3).getUTCHours() + new Date(t - 5 * 3600e3).getUTCMinutes() / 60; return h < 7.3 || h >= 17.1; };
if (process.argv.includes('--light')) for (const r of rows.filter((x) => x.status === 'moved')) console.log(['LIGHT', r.name, dark(r.v.t) ? 'set-in-dark' : 'set-in-day', r.same].join('\t'));
// second opinion for views set in the dark: same check against last night's picture (data/handbench, same lighting)
const { PNG } = R2('pngjs');
function nightThumb(name) { const e = idx[name], f = e && (e.files || []).find((x) => x.slot === 'night'); if (!f) return null;
  const p = PNG.sync.read(fs.readFileSync('data/handbench/' + f.f)); return { f: f.f, th: T(new Uint8ClampedArray(p.data), p.width, p.height) }; }
if (process.argv.includes('--night')) for (const r of rows.filter((x) => x.status === 'moved' && dark(x.v.t))) {
  const nt = nightThumb(r.name); if (!nt) { console.log(['NIGHT', r.name, 'no night picture'].join('\t')); continue; }
  const alts = (r.v.alts || []).map(L.thumbUnpack), rp = refPic(r.name, r.v.t); if (rp) alts.push(rp.th);
  const mm = viewCheck(r.v.thumb ? L.thumbUnpack(r.v.thumb) : null, alts, r.v.base || 1, nt.th);
  console.log(['NIGHT', r.name, mm.moved ? 'moved-by-last-night' : 'held-at-night', mm.same.toFixed(2), nt.f].join('\t'));
}
if (process.argv.includes('--pairs')) for (const r of rows.filter((x) => x.status === 'moved')) { const rp = refPic(r.name, r.v.t), e = idx[r.name] || {}, nf = (e.files || []).find((x) => x.slot === 'night');
  if (rp) console.log(['PAIR', r.name, 'data/calref/' + rp.f, nf ? 'data/handbench/' + nf.f : '', 'data/handbench/' + e.clips[0].f].join('\t')); }
