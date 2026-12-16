// benchtilt.js - score the picture readers alone, no road map needed: does the road's vanishing point they find sit on
// the horizon of Justin's hand view (so the tilt is right), and does the crosswalk zoom match his zoom?
//   NODE_PATH=<dir with jpeg-js + pngjs> node benchtilt.js [--loose] [--only text] [--v]
// Cases: every saved picture (data/calref, data/handbench) of a camera with a hand view. --loose also takes pictures of
// fixed cameras (hand views all within 25 deg) taken away from when the view was set.
// Error = how far (deg, with the hand view's zoom) the found point is above or below the hand view's horizon.
'use strict';
const fs = require('fs'), path = require('path');
const RR = require('./roadread.js'), LCm = require('./linecal.js');
const jpeg = require('jpeg-js'), { PNG } = require('pngjs');
const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const LOOSE = argv.includes('--loose'), VERB = argv.includes('--v'), only = opt('--only', '');
const D = Math.PI / 180, DATA = path.join(__dirname, 'data');
const wrap = (a) => ((a % 360) + 360) % 360, diff = (a, b) => Math.abs(wrap(a - b + 180) - 180), comp = (yaw) => wrap(90 - yaw / D);
const key = (n) => String(n).replace(/[^A-Za-z0-9]+/g, '_').slice(0, 80);
const shared = JSON.parse(fs.readFileSync(path.join(DATA, 'shared-calib.json'), 'utf8')).cams;
const handViews = (c) => (c.views && c.views.length ? c.views : [c]).filter((v) => v.manual && v.cam);
const isHwy = (n) => /\bMM\b|^\s*(I|SR|US|VA|RT)[-\s]?\d|\bI[-\s]\d+\b|interstate|freeway|expressway|beltway|parkway|pkwy/i.test(n);
function readImg(f) {
  const b = fs.readFileSync(f);
  if (b[0] === 0x89) { const p = PNG.sync.read(b); return { W: p.width, H: p.height, rgba: new Uint8ClampedArray(p.data) }; }
  const j = jpeg.decode(b, { useTArray: true, formatAsRGBA: true }); return { W: j.width, H: j.height, rgba: new Uint8ClampedArray(j.data) };
}
function cases() {
  const out = [], byKey = {};
  for (const n of Object.keys(shared)) byKey[key(n)] = n;
  const add = (n, file, slot, t) => {
    const hv = handViews(shared[n]); if (!hv.length) return;
    const yaws = hv.map((v) => comp(v.cam.yaw)), ptz = yaws.some((y) => yaws.some((z) => diff(y, z) > 25));
    const near = hv.filter((v) => Math.abs((v.t || 0) - t) < 6e5);
    const v = near[0] || (LOOSE && !ptz ? hv.sort((p, q) => Math.abs((p.t || 0) - t) - Math.abs((q.t || 0) - t))[0] : null);
    if (!v || ptz) return;
    out.push({ name: n, file, slot, v, grp: isHwy(n) ? 'hwy' : 'int', exact: !!near[0] });
  };
  const cr = path.join(DATA, 'calref');
  if (fs.existsSync(cr)) for (const f of fs.readdirSync(cr)) {
    const k = f.slice(0, f.lastIndexOf('__')), t = +f.slice(f.lastIndexOf('__') + 2).split('_')[0], n = byKey[k];
    if (n) add(n, path.join(cr, f), /night/.test(f) ? 'night' : 'day', t);
  }
  const hi = path.join(DATA, 'handbench', 'index.json');
  if (fs.existsSync(hi)) for (const [n, e] of Object.entries(JSON.parse(fs.readFileSync(hi, 'utf8')))) if (shared[n]) for (const x of e.files || []) add(n, path.join(DATA, 'handbench', x.f), x.slot, x.t);
  return out;
}

// the readers under test. Each returns candidate points {u, v, f?, src}; the first is the reader's pick.
const READERS = {
  def(fr, g, fd) { return [{ tilt: (fd < fr.W / 2 / Math.tan(70 * D / 2) ? 17 : 22) * D, src: 'def' }]; },   // class default, no reading
  seg(fr, g, fd) { const S = RR.rrSegments(g, fr.W, fr.H, fr.top), vp = RR.rrVanish(S, fr.W, fr.H); return vp && vp.n >= 3 ? [{ tilt: Math.atan2(fr.H / 2 - vp.v, fd), src: 'seg' }] : []; },
  // the strongest of up to 3 points whose tilt is believable for this kind of camera (2..45 deg with the class zoom)
  segp(fr, g, fd) {
    const S = RR.rrSegments(g, fr.W, fr.H, fr.top), V = RR.rrVanishMulti(S, fr.W, fr.H, 3);
    const ok = V.map((vp) => ({ vp, t: Math.atan2(fr.H / 2 - vp.v, fd) })).filter((x) => x.t > 2 * D && x.t < 45 * D);
    ok.sort((p, q) => q.vp.score - p.vp.score);
    return ok.length ? [{ tilt: ok[0].t, src: 'segp' }] : [];
  },
  xwalk(fr, g) {
    const out = [];
    for (const x of RR.rrCrosswalks(g, fr.W, fr.H, fr.top).slice(0, 1)) {
      if (x.vp2) out.push({ ...x.vp2, f: x.f, src: 'xw2' });
      if (x.vp1) out.push({ ...x.vp1, f: x.f, src: 'xw1' });
    }
    return out;
  },
  // several vanishing points; two at right angles give the horizon and zoom together
  man(fr, g, fd) {
    const S = RR.rrSegments(g, fr.W, fr.H, fr.top), V = RR.rrVanishMulti(S, fr.W, fr.H, 3), h = RR.rrHorizon(V, fr.W, fr.H, fd);
    return h ? [{ tilt: h.tilt, f: h.pair ? h.f : null, src: h.pair ? 'pair' : 'one' }] : [];
  },
};
if (RR.readers) Object.assign(READERS, RR.readers(RR));

const rows = [];
for (const cs of cases()) {
  if (only && !cs.name.includes(only)) continue;
  const fr = readImg(cs.file); fr.top = LCm.bannerTop(fr.rgba, fr.W, fr.H);
  const g = RR.rrGray(fr.rgba, fr.W * fr.H), c = cs.v.cam, f = c.f * (fr.W / (cs.v.W || fr.W)), pitch = c.pitch;
  const fd = fr.W / 2 / Math.tan((cs.grp === 'hwy' ? 65 : 75) * D / 2);   // class zoom, what a reader without its own zoom must use
  const row = { name: cs.name, grp: cs.grp, slot: cs.slot, exact: cs.exact, r: {} };
  for (const [m, fn] of Object.entries(READERS)) {
    let L = []; try { L = fn(fr, g, fd) || []; } catch (e) { console.error(m, cs.name, e.message); }
    const p = L[0];
    if (!p || !(isFinite(p.v) || isFinite(p.tilt))) { row.r[m] = null; continue; }
    const tilt = isFinite(p.tilt) ? p.tilt : Math.atan2(fr.H / 2 - p.v, f);
    row.r[m] = { e: Math.abs(tilt - pitch) / D, fk: p.f ? p.f / f : null, src: p.src };
  }
  rows.push(row);
  if (VERB) console.log(`${cs.grp} ${cs.slot.padEnd(5)} ${cs.exact ? ' ' : '~'} ${cs.name.slice(0, 34).padEnd(34)} pitch ${(pitch / D).toFixed(0).padStart(3)} ` +
    Object.keys(READERS).map((m) => { const r = row.r[m]; return `${m}: ${r ? `${r.e.toFixed(1).padStart(5)}${r.fk ? ' f x' + r.fk.toFixed(2) : ''}` : '   -'}`; }).join('  '));
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
console.log('\ntilt read from the picture: found / % within 4 deg of the hand view / median error   (n = pictures)');
for (const gname of ['hwy', 'int']) for (const slot of ['dawn', 'day', 'dusk', 'night']) {
  const rs = rows.filter((r) => r.grp === gname && r.slot === slot); if (!rs.length) continue;
  console.log(`${gname} ${slot.padEnd(5)} n${String(rs.length).padStart(3)}  ` + Object.keys(READERS).map((m) => {
    const ok = rs.map((r) => r.r[m]).filter(Boolean), fk = ok.map((x) => x.fk).filter(Boolean);
    return `${m}: ${String(ok.length).padStart(2)} ${String(Math.round((100 * ok.filter((x) => x.e <= 4).length) / rs.length)).padStart(3)}% ${med(ok.map((x) => x.e)).toFixed(1).padStart(5)}deg` + (fk.length ? ` (zoom x${med(fk).toFixed(2)}, ${fk.length})` : '');
  }).join('   '));
}
