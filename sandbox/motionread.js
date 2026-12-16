// motionread.js - which way a camera looks, from moving traffic (bench tool; the app does not use it).
//
// A still picture can't tell a road from its reverse. Moving cars can, once the map says which way each lane's
// traffic goes: on a divided highway the carriageway nearer the camera carries one direction, so whether its cars
// come toward the camera or drive away settles the facing; on a two-way street the cars keep to the right of their
// own direction. Car paths also give the road's line across the picture exactly, by day (cars) and at night
// (headlights). So: measure motion in a short clip, predict the motion every candidate aim would show from the map,
// keep the aim whose prediction matches.
//
//   mrFrames(tsFile, opts)      decode a clip (ffmpeg) to small grey frames
//   mrFlow(frames)              motion vectors on moving things: [{u, v, du, dv, w}] in the frame's pixels
//   mrLanes(net, g, R)          the map's travel lanes near the camera: directed centre lines, right-hand offset
//   mrScore(p, W, H, lanes, V)  how well an aim explains the measured motion (-1 worst .. 1 best)
//   mrSynth(p, W, H, lanes, o)  motion that aim p would see (for testing the scorer without clips)
'use strict';
const { execFileSync } = require('child_process');
const AC = require('./autocal.js'), LC = require('./linecal.js');

function mrFrames(file, o = {}) {
  const W = o.W || 320, fps = o.fps || 6, H = o.H || Math.round(W * 0.75);
  const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', file, '-vf', `fps=${fps},scale=${W}:${H}`, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
  const n = Math.floor(raw.length / (W * H)), F = [];
  for (let i = 0; i < n; i++) F.push(new Uint8Array(raw.buffer, raw.byteOffset + i * W * H, W * H));
  return { W, H, fps, frames: F };
}

// moving blocks between frames k and k+s, matched by block search (sum of absolute differences), kept only where the
// block differs from the still background (median of all frames) so parked cars and signs don't count
function mrFlow(clip, o = {}) {
  const { W, H, frames: F } = clip, B = o.block || 8, R = o.search || 10, step = o.step || 1, top = o.top || 0;
  if (F.length < 3) return [];
  const bg = new Uint8Array(W * H), col = new Uint8Array(F.length);
  for (let i = 0; i < W * H; i++) { for (let k = 0; k < F.length; k++) col[k] = F[k][i]; bg[i] = col.slice().sort()[F.length >> 1]; }
  const out = [];
  for (let k = 0; k + step < F.length; k++) {
    const a = F[k], b = F[k + step];
    for (let y = Math.max(top, R); y + B + R < H; y += B) for (let x = R; x + B + R < W; x += B) {
      let fg = 0, tex = 0;
      for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) { const q = (y + j) * W + x + i; fg += Math.abs(a[q] - bg[q]); if (i) tex += Math.abs(a[q] - a[q - 1]); }
      if (fg < B * B * 18 || tex < B * B * 4) continue;   // background, or a flat patch that matches anywhere
      let best = 1e9, bx = 0, by = 0, s0 = 0;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        let s = 0;
        for (let j = 0; j < B && s < best; j++) for (let i = 0; i < B; i++) s += Math.abs(a[(y + j) * W + x + i] - b[(y + j + dy) * W + x + i + dx]);
        if (!dx && !dy) s0 = s;
        if (s < best) { best = s; bx = dx; by = dy; }
      }
      if (!bx && !by) continue;
      if (best > 0.7 * s0) continue;   // no clear match
      out.push({ u: x + B / 2, v: y + B / 2, du: bx, dv: by, w: 1 });
    }
  }
  return out;
}

const segD = (x, y, a, b) => { const vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / L2));
  const px = a[0] + t * vx, py = a[1] + t * vy, L = Math.sqrt(L2); return { d: Math.hypot(x - px, y - py), side: ((x - a[0]) * vy - (y - a[1]) * vx) / L, tx: vx / L, ty: vy / L }; };

// travel lanes: every directed road piece near the camera. A two-way road's traffic runs right of its centre line
// (offset +1.8 m per lane in from the line); a one-way piece (motorway carriageway, ramp) is centred on its line.
function mrLanes(net, g, R = 320) {
  const ids = new Set(net.list.map((e) => e.id)), L = [];
  for (const e of net.list) {
    if (!e.pts || e.pts.length < 2 || (e.cls && /footway|path|cycleway|steps|service|track|pedestrian/.test(e.cls))) continue;
    if (!e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < R)) continue;
    const twin = /f$/.test(e.id) ? ids.has(e.id.slice(0, -1) + 'r') : /r$/.test(e.id) ? ids.has(e.id.slice(0, -1) + 'f') : false;
    const nl = e.nl || 1;
    L.push({ pts: e.pts, two: twin, half: Math.max(1.8, nl * 1.8), level: e.level || 0, rank: e.rank || 0 });
  }
  return L;
}
// the travel direction (unit, map metres) of the lane under ground point (x, y), or null if no lane is there
function laneDir(lanes, x, y) {
  let best = null;
  for (const l of lanes) {
    for (let i = 1; i < l.pts.length; i++) {
      const s = segD(x, y, l.pts[i - 1], l.pts[i]);
      if (s.d > 14) continue;
      // side = signed distance, positive = right of travel (map y points north). Two-way: traffic keeps right.
      let off;
      if (l.two) { const r = s.side; if (r < -1 || r > 2 * l.half + 1) continue; off = Math.abs(r - l.half); }
      else { off = Math.max(0, s.d - l.half); }
      const sc = off + (l.level ? 0.5 : 0);
      if (!best || sc < best.sc) best = { sc, tx: s.tx, ty: s.ty };
    }
  }
  return best;
}
// ground point under picture pixel (u, v) for aim p (null above the horizon)
function ground(p, W, H, u, v) { const r = LC.camRay(p, W, H, u, v); return r ? (Array.isArray(r) ? { x: r[0], y: r[1] } : r) : null; }

// predicted picture direction of motion at (u, v): project the ground point and a 3 m step along its lane
function predDir(p, W, H, lanes, u, v) {
  const gp = ground(p, W, H, u, v); if (!gp || Math.hypot(gp.x - p.x, gp.y - p.y) > 300) return null;
  const ld = laneDir(lanes, gp.x, gp.y); if (!ld) return null;
  const a = AC.camProj(p, W, H, gp.x, gp.y, 0), b = AC.camProj(p, W, H, gp.x + 3 * ld.tx, gp.y + 3 * ld.ty, 0);
  if (!a || !b) return null;
  const du = b.u - a.u, dv = b.v - a.v, n = Math.hypot(du, dv); return n > 1e-6 ? [du / n, dv / n] : null;
}
// mean agreement of measured motion with the aim's prediction; motion on no road counts against the aim
function mrScore(p, W, H, lanes, V, o = {}) {
  const miss = o.miss != null ? o.miss : -0.3;
  let s = 0, n = 0;
  for (const m of V) {
    const n0 = Math.hypot(m.du, m.dv); if (n0 < 0.5) continue;
    const d = predDir(p, W, H, lanes, m.u, m.v), w = m.w || 1;
    s += w * (d ? (m.du * d[0] + m.dv * d[1]) / n0 : miss); n += w;
  }
  return n ? s / n : 0;
}
// motion that aim p would show: points along the lanes, moving with traffic, as the camera sees them
function mrSynth(p, W, H, lanes, o = {}) {
  const out = [], noise = o.noise || 0, rnd = o.rnd || Math.random, top = o.top || 0;
  for (const l of lanes) {
    if (l.level > 0 && o.skipBridges) continue;
    for (let i = 1; i < l.pts.length; i++) {
      const a = l.pts[i - 1], b = l.pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 0.5) continue;
      const tx = (b[0] - a[0]) / L, ty = (b[1] - a[1]) / L, rx = ty, ry = -tx;   // right of travel (y-up frame)
      for (let s = 0; s < L; s += 6) {
        const off = l.two ? l.half : 0, x = a[0] + tx * s + rx * off, y = a[1] + ty * s + ry * off;
        const q0 = AC.camProj(p, W, H, x, y, 0), q1 = AC.camProj(p, W, H, x + tx * 1.5, y + ty * 1.5, 0);
        if (!q0 || !q1 || q0.u < 0 || q0.u >= W || q0.v < top || q0.v >= H) continue;
        out.push({ u: q0.u, v: q0.v, du: q1.u - q0.u + noise * (rnd() - 0.5), dv: q1.v - q0.v + noise * (rnd() - 0.5), w: 1 });
      }
    }
  }
  return out;
}
module.exports = { mrFrames, mrFlow, mrLanes, mrScore, mrSynth, laneDir, predDir };
