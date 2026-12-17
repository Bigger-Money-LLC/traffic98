// benchimg.js - picture and map helpers for the Dec 17 alignment benches (bench tool; the app does not use them).
//   actMap(clip)            where things move in a clip: per pixel, how often it changes between frames 1/7 s apart
//                           (brightness drift removed), plus the still background (median frame); cached in tmp
//   roadRaster(net, g)      the map's travel lanes as a 0.5 m ground raster around g (1 lane, 2 bridge)
//   edgesOf(grey, top)      straight-edge pixels of a picture with their direction
//   dirField(net, g)        ground raster: direction of the nearest road (within 25 m)
'use strict';
const { execFileSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const MR = require('./motionread.js');
const W = 320, H = 240;
function actMap(rel, o = {}) {
  const fps = o.fps || 15, cf = path.join(os.tmpdir(), 't98act_' + rel.replace(/\W/g, '_') + '.json');
  if (fs.existsSync(cf)) return JSON.parse(fs.readFileSync(cf));
  const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', path.join(__dirname, 'data', 'handbench', rel), '-vf', `fps=${fps},scale=${W}:${H}`, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
  const n = Math.floor(raw.length / (W * H)), F = [];
  for (let i = 0; i < n; i++) F.push(raw.subarray(i * W * H, (i + 1) * W * H));
  const bg = new Uint8Array(W * H), col = new Uint8Array(n), A = new Float32Array(W * H), D = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { for (let k = 0; k < n; k++) col[k] = F[k][i]; const s = col.slice().sort(); bg[i] = s[n >> 1]; D[i] = Math.max(6, s[Math.floor(n * 0.75)] - s[Math.floor(n * 0.25)]); }
  // moving things only: change between frames 2 apart (1/7 s), after matching each frame's overall brightness to
  // the background (dawn auto-exposure drifts), and well above that pixel's own flicker
  const gain = F.map((f) => { let a = 0, b = 0; for (let i = 0; i < W * H; i += 7) { a += f[i]; b += bg[i]; } return b / Math.max(1, a); });
  for (let k = 2; k < n; k++) { const f = F[k], q = F[k - 2], gf = gain[k], gq = gain[k - 2];
    for (let i = 0; i < W * H; i++) { const d = Math.abs(f[i] * gf - q[i] * gq); if (d > Math.max(18, 1.5 * D[i])) A[i]++; } }
  for (let i = 0; i < W * H; i++) A[i] /= n;
  // a banner of text at the top (camera name, time) changes every second: drop rows that change across the width
  let top = 0;
  for (let y = 0; y < 40; y++) { let c = 0; for (let x = 0; x < W; x++) c += A[y * W + x] > 0.3 ? 1 : 0; if (c > W * 0.1) top = y + 1; }
  const out = { W, H, n, top, A: Array.from(A, (x) => Math.round(x * 1000) / 1000), bg: Array.from(bg) };
  fs.writeFileSync(cf, JSON.stringify(out)); return out;
}

function segD(x, y, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-9; let t = ((x - a[0]) * dx + (y - a[1]) * dy) / L2; t = Math.max(0, Math.min(1, t));
  const px = a[0] + t * dx - x, py = a[1] + t * dy - y, L = Math.sqrt(L2), tx = dx / L, ty = dy / L;
  return { d: Math.hypot(px, py), side: (x - a[0]) * ty - (y - a[1]) * tx, t };
}
function roadRaster(net, g, R = 260, res = 0.5) {
  const n = Math.ceil((2 * R) / res), x0 = g.x - R, y0 = g.y - R, M = new Uint8Array(n * n), lanes = MR.mrLanes(net, g, R + 40);
  for (const l of lanes) for (let i = 1; i < l.pts.length; i++) {
    const a = l.pts[i - 1], b = l.pts[i], pad = 2 * l.half + 2;
    const ia = Math.max(0, Math.floor((Math.min(a[0], b[0]) - pad - x0) / res)), ib = Math.min(n - 1, Math.ceil((Math.max(a[0], b[0]) + pad - x0) / res));
    const ja = Math.max(0, Math.floor((Math.min(a[1], b[1]) - pad - y0) / res)), jb = Math.min(n - 1, Math.ceil((Math.max(a[1], b[1]) + pad - y0) / res));
    for (let j = ja; j <= jb; j++) for (let i2 = ia; i2 <= ib; i2++) {
      const x = x0 + (i2 + 0.5) * res, y = y0 + (j + 0.5) * res, s = segD(x, y, a, b);
      if (s.t <= 0 || s.t >= 1) { if (s.d > l.half) continue; }
      const on = l.two ? s.side >= -0.3 && s.side <= 2 * l.half + 0.3 : s.d <= l.half;
      if (on) M[j * n + i2] = l.level > 0 ? 2 : 1;
    }
  }
  return { n, x0, y0, res, M, lanes };
}
const rasterAt = (RR, x, y) => { const i = Math.floor((x - RR.x0) / RR.res), j = Math.floor((y - RR.y0) / RR.res); return i < 0 || j < 0 || i >= RR.n || j >= RR.n ? -1 : RR.M[j * RR.n + i]; };

// along the local road (lane lines, curbs, crosswalk stripes), across it (stop bars) and straight up (poles).
// Directions alone fix heading, tilt, zoom and roll (not height): no need for the map's lines to sit exactly right.
function edgesOf(img, top) {   // img: grey 320x240 -> [{u, v, ex, ey, m}] strong edge pixels with edge direction
  const out = [], G = [];
  for (let v = top + 1; v < H - 1; v++) for (let u = 1; u < W - 1; u++) {
    const p = (x, y) => img[y * W + x];
    const gx = p(u + 1, v - 1) + 2 * p(u + 1, v) + p(u + 1, v + 1) - p(u - 1, v - 1) - 2 * p(u - 1, v) - p(u - 1, v + 1);
    const gy = p(u - 1, v + 1) + 2 * p(u, v + 1) + p(u + 1, v + 1) - p(u - 1, v - 1) - 2 * p(u, v - 1) - p(u + 1, v - 1);
    const m = Math.hypot(gx, gy); if (m > 60) G.push({ u, v, gx, gy, m });
  }
  // keep edge pixels whose neighbours along the edge share its direction (part of a straight edge, not texture)
  const key = new Map(); for (const g of G) key.set(g.v * W + g.u, g);
  for (const g of G) {
    const ex = -g.gy / g.m, ey = g.gx / g.m; let ok = 0;
    for (const s of [-2, -1, 1, 2]) { const q = key.get(Math.round(g.v + ey * s) * W + Math.round(g.u + ex * s)); if (q && Math.abs(ex * -q.gy / q.m + ey * q.gx / q.m) > 0.97) ok++; }
    if (ok >= 3) out.push({ u: g.u, v: g.v, ex, ey, m: g.m });
  }
  return out;
}
function dirField(net, g, R = 200, res = 1) {   // ground raster: direction (unit) of the nearest road within 25 m
  const n = Math.ceil((2 * R) / res), x0 = g.x - R, y0 = g.y - R, DX = new Float32Array(n * n), DY = new Float32Array(n * n), DD = new Float32Array(n * n).fill(1e9);
  const lanes = MR.mrLanes(net, g, R + 30);
  for (const l of lanes) for (let i = 1; i < l.pts.length; i++) {
    const a = l.pts[i - 1], b = l.pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 0.5) continue;
    const tx = (b[0] - a[0]) / L, ty = (b[1] - a[1]) / L, pad = 25;
    const ia = Math.max(0, Math.floor((Math.min(a[0], b[0]) - pad - x0) / res)), ib = Math.min(n - 1, Math.ceil((Math.max(a[0], b[0]) + pad - x0) / res));
    const ja = Math.max(0, Math.floor((Math.min(a[1], b[1]) - pad - y0) / res)), jb = Math.min(n - 1, Math.ceil((Math.max(a[1], b[1]) + pad - y0) / res));
    for (let j = ja; j <= jb; j++) for (let i2 = ia; i2 <= ib; i2++) {
      const s = segD(x0 + (i2 + 0.5) * res, y0 + (j + 0.5) * res, a, b), q = j * n + i2;
      if (s.d < DD[q] && s.d < pad) { DD[q] = s.d; DX[q] = tx; DY[q] = ty; }
    }
  }
  return { n, x0, y0, res, DX, DY, DD };
}

module.exports = { actMap, roadRaster, rasterAt, segD, edgesOf, dirField };
