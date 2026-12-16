// movebench.js - camera "moved?" detector on real feed frames: same view with traffic (day, a bus in front, synthetic
// night with 2-6 headlights, NB=10 for more) must NOT flag; an 18 px pan / 15% zoom (day and night) must.
// python3 movebench_prep.py first. 2026-12-16: night false alarms 17-22/24 (old) -> 1-2/24 (scene-wide tiles).
const fs = require('fs'), L = require(process.env.LC || __dirname + '/../../sandbox/linecal.js');
const W = 320, H = 240, list = JSON.parse(fs.readFileSync(__dirname + '/clips/movebench/list.json'));
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const load = (f) => new Uint8ClampedArray(fs.readFileSync(__dirname + '/clips/movebench/' + f));
function night(im) {   // dark scene, a few headlight / taillight blobs with glow
  const o = new Uint8ClampedArray(im.length);
  for (let i = 0; i < im.length; i += 4) { for (let c = 0; c < 3; c++) o[i + c] = im[i + c] * 0.18 + 6; o[i + 3] = 255; }
  const n = 2 + Math.floor(rnd() * +(process.env.NB || 5));
  for (let k = 0; k < n; k++) {
    const cx = rnd() * W, cy = H * 0.35 + rnd() * H * 0.6, r = 3 + rnd() * 9, red = rnd() < 0.4;
    for (let y = Math.max(0, cy - 4 * r | 0); y < Math.min(H, cy + 4 * r); y++) for (let x = Math.max(0, cx - 4 * r | 0); x < Math.min(W, cx + 4 * r); x++) {
      const d = Math.hypot(x - cx, y - cy) / r, v = d < 1 ? 255 : 255 * Math.exp(-(d - 1) * 1.2) * 0.8, i = 4 * (y * W + x);
      o[i] = Math.max(o[i], v); o[i + 1] = Math.max(o[i + 1], red ? v * 0.2 : v); o[i + 2] = Math.max(o[i + 2], red ? v * 0.2 : v * 0.9);
    }
  }
  return o;
}
function warp(im, sx, k) {   // pan sx px and zoom k about the centre
  const o = new Uint8ClampedArray(im.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = Math.round((x - W / 2) / k + W / 2 + sx), v = Math.round((y - H / 2) / k + H / 2), i = 4 * (y * W + x);
    if (u < 0 || v < 0 || u >= W || v >= H) { o[i + 3] = 255; continue; }
    const j = 4 * (v * W + u); o[i] = im[j]; o[i + 1] = im[j + 1]; o[i + 2] = im[j + 2]; o[i + 3] = 255;
  }
  return o;
}
const T = (im) => L.thumbOf(im, W, H, L.bannerTop(im, W, H));
function bus(im) { const o = new Uint8ClampedArray(im); const x0 = rnd() * W * 0.6 | 0, y0 = H * 0.4 + rnd() * H * 0.3 | 0;
  for (let y = y0; y < Math.min(H, y0 + 70); y++) for (let x = x0; x < Math.min(W, x0 + 110); x++) { const i = 4 * (y * W + x); o[i] = o[i + 1] = o[i + 2] = 200 + 20 * ((x >> 3) & 1); } return o; }
const res = { bus: [0, 0], day: [0, 0], night: [0, 0], pan: [0, 0], zoom: [0, 0], npan: [0, 0], nzoom: [0, 0] };
const groups = {};
for (const f of list) (groups[f.split('_')[0]] = groups[f.split('_')[0]] || []).push(f);
for (const g of Object.values(groups)) {
  const ims = g.map(load), nims = ims.map(night);
  const ref = T(ims[0]), base = L.thumbCompare(ref, T(ims[1])).same, nref = T(nims[0]), nbase = L.thumbCompare(nref, T(nims[1])).same;
  for (let i = 2; i < ims.length; i++) {
    const add = (k, m, want) => { res[k][1]++; if (m.moved === want) res[k][0]++; };
    add('bus', L.moveCheck(ref, T(bus(ims[i])), base), false);
    add('day', L.moveCheck(ref, T(ims[i]), base), false);
    add('night', L.moveCheck(nref, T(nims[i]), nbase), false);
    add('pan', L.moveCheck(ref, T(warp(ims[i], 18, 1)), base), true);
    add('zoom', L.moveCheck(ref, T(warp(ims[i], 0, 1.15)), base), true);
    add('npan', L.moveCheck(nref, T(night(warp(ims[i], 18, 1))), nbase), true);
    add('nzoom', L.moveCheck(nref, T(night(warp(ims[i], 0, 1.15))), nbase), true);
  }
}
for (const [k, [ok, n]] of Object.entries(res)) console.log(k.padEnd(6), `${ok}/${n} right`);
