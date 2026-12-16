// roadread.js - read a traffic camera's own picture for how it is aimed, before any map matching.
//   Highway cameras: the lane lines and road edges are parallel on the ground, so in the picture they meet at one
//   point (the road's vanishing point). Where that point sits gives the camera's tilt and its angle to the road
//   (Dubska, Sochor & Herout 2014, BMVC; Schoepflin & Dailey 2003).
//   Intersection cameras: crosswalk stripes run along the road they cross and sit in a band across it, so one
//   crosswalk gives two square-on directions at once; together they give the zoom too (Caprile & Torre 1990).
// Pure functions on a grey picture (Uint8 / Float32, W x H); classic script that also exports for node.
// Needs nothing else. Used by the camera window (twinui.js) and the offline bench (benchhand.js).

const RR = { SEG_MIN: 12, SEG_WIDTH: 1.6, VP_TOL: 0.03 };

function rrGray(rgba, n) { const g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]; return g; }

// straight edge pieces: pixels with a strong gradient whose directions agree, grown into regions and fitted with a
// line (a light version of the LSD detector, von Gioi et al. 2010). top: rows to skip (the 511 banner).
function rrSegments(g, W, H, top = 0, o = {}) {
  const b = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; b[i] = (g[i - W] + g[i + W] + g[i - 1] + g[i + 1] + 4 * g[i]) / 8; }
  const m = new Float32Array(W * H), q = new Int8Array(W * H);
  const ms = [];
  for (let y = Math.max(2, top); y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
    const i = y * W + x, gx = b[i + 1] - b[i - 1], gy = b[i + W] - b[i - W], mm = Math.hypot(gx, gy);
    m[i] = mm; let a = Math.atan2(gy, gx) * 180 / Math.PI; a = (a + 360) % 180; q[i] = Math.floor(a / 11.25) % 16;
    if (mm > 0) ms.push(mm);
  }
  // the burnt-in logo bottom right
  for (let y = Math.floor(H * 0.88); y < H; y++) for (let x = Math.floor(W * 0.72); x < W; x++) m[y * W + x] = 0;
  ms.sort((a, c) => a - c);
  const thr = Math.max(o.gmin || 6, ms.length ? ms[Math.floor(ms.length * (o.pct || 0.8))] : 6);
  const lab = new Int32Array(W * H).fill(-1), segs = [], stack = [];
  let id = 0;
  for (let i0 = 0; i0 < W * H; i0++) {
    if (m[i0] <= thr || lab[i0] >= 0) continue;
    const qq = q[i0]; let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sw = 0;
    const pts = []; stack.length = 0; stack.push(i0); lab[i0] = id;
    while (stack.length) {
      const i = stack.pop(), x = i % W, y = (i - x) / W; pts.push(i);
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sw += m[i];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx; if (m[j] <= thr || lab[j] >= 0) continue;
        const d = (q[j] - qq + 16) % 16; if (d > 1 && d < 15) continue;
        lab[j] = id; stack.push(j);
      }
    }
    id++;
    if (n < RR.SEG_MIN) continue;
    const mx = sx / n, my = sy / n, cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
    const tr = cxx + cyy, det = cxx * cyy - cxy * cxy, l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det)), l2 = tr - l1;
    let dx = cxy, dy = l1 - cxx; if (Math.abs(dx) + Math.abs(dy) < 1e-9) { dx = 1; dy = 0; } const dl = Math.hypot(dx, dy); dx /= dl; dy /= dl;
    if (Math.sqrt(Math.max(0, l2)) > RR.SEG_WIDTH) continue;
    let t0 = Infinity, t1 = -Infinity;
    for (const i of pts) { const t = ((i % W) - mx) * dx + (Math.floor(i / W) - my) * dy; if (t < t0) t0 = t; if (t > t1) t1 = t; }
    const L = t1 - t0; if (L < RR.SEG_MIN) continue;
    segs.push({ a: [mx + dx * t0, my + dy * t0], b: [mx + dx * t1, my + dy * t1], c: [mx, my], d: [dx, dy], L, w: sw / n });
  }
  return segs;
}
const rrLine = (s) => { const [x1, y1] = s.a, [x2, y2] = s.b; return [y1 - y2, x2 - x1, x1 * y2 - x2 * y1]; };
// how far off pointing at (vx, vy) a segment is (sin of the angle)
function rrOff(s, vx, vy) { const tx = vx - s.c[0], ty = vy - s.c[1], tl = Math.hypot(tx, ty) || 1; return Math.abs(s.d[0] * ty - s.d[1] * tx) / tl; }

// the point most long, road-like segments meet at, above the bottom of the picture. o.box: [u0, v0, u1, v1] limits.
function rrVanish(segs, W, H, o = {}) {
  const deg = (s) => Math.abs(Math.atan2(s.d[1], s.d[0]) * 180 / Math.PI) % 180;
  const S = segs.filter((s) => { const a = deg(s); return a > 8 && a < 172 && !(a > 84 && a < 96) && s.c[1] > H * (o.low || 0.3); })
    .sort((p, q) => q.L - p.L).slice(0, o.max || 70);
  const box = o.box || [-2 * W, -3 * H, 3 * W, 0.6 * H], tol = o.tol || RR.VP_TOL;
  const score = (vx, vy) => { let sc = 0; for (const s of S) { if (s.c[1] < vy) continue; const c = rrOff(s, vx, vy); if (c < tol) sc += s.L * (1 - c / tol); } return sc; };
  const Ls = S.map(rrLine);
  let best = null;
  for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) {
    const a = Ls[i], b = Ls[j], z = a[0] * b[1] - a[1] * b[0]; if (Math.abs(z) < 1e-9) continue;
    const vx = (a[1] * b[2] - a[2] * b[1]) / z, vy = (a[2] * b[0] - a[0] * b[2]) / z;
    if (vx < box[0] || vx > box[2] || vy < box[1] || vy > box[3]) continue;
    const sc = score(vx, vy); if (!best || sc > best.score) best = { u: vx, v: vy, score: sc };
  }
  if (!best) return null;
  // refine: least squares over the segments that agree (weighted by length)
  let A = 0, B = 0, C = 0, E = 0, F = 0, n = 0;
  for (const s of S) { if (s.c[1] < best.v || rrOff(s, best.u, best.v) > tol) continue; const l = rrLine(s), k = Math.hypot(l[0], l[1]), w = s.L; const a = l[0] / k, b = l[1] / k, c = l[2] / k; A += w * a * a; B += w * a * b; C += w * b * b; E += -w * a * c; F += -w * b * c; n++; }
  const det = A * C - B * B;
  if (n >= 3 && Math.abs(det) > 1e-6) { best.u = (E * C - B * F) / det; best.v = (A * F - B * E) / det; }
  best.pts = S.filter((s) => s.c[1] >= best.v && rrOff(s, best.u, best.v) <= tol).map((s) => (s.a[1] > s.b[1] ? s.a : s.b));
  best.n = n; best.total = S.reduce((s, x) => s + x.L, 0); best.share = best.score / (best.total || 1);
  return best;
}

// crosswalks: bright, long, thin paint blobs side by side in a row (ladder / zebra stripes). Returns groups, best
// first: { blobs, vp1 (where the stripes meet: the crossed road's direction), vp2 (where the band's two edges meet:
// across that road), f (zoom from the two, when they allow it) }
function rrCrosswalks(g, W, H, top = 0) {
  const n = W * H, I = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) { s += g[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + s; } }
  const r = 7, mean = (x, y) => { const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1); return (I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0)); };
  const M = new Uint8Array(n);
  for (let y = Math.max(top, Math.floor(H * 0.25)); y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (g[i] - mean(x, y) > 22 && g[i] > 90) M[i] = 1; }
  for (let y = Math.floor(H * 0.88); y < H; y++) for (let x = Math.floor(W * 0.72); x < W; x++) M[y * W + x] = 0;
  const lab = new Int32Array(n).fill(-1), blobs = [], st = [];
  for (let i0 = 0; i0 < n; i0++) {
    if (!M[i0] || lab[i0] >= 0) continue;
    st.length = 0; st.push(i0); lab[i0] = blobs.length; let k = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0; const pts = [];
    while (st.length) { const i = st.pop(), x = i % W, y = (i - x) / W; pts.push(i); k++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < n && M[j] && lab[j] < 0 && Math.abs((j % W) - x) <= 1) { lab[j] = blobs.length; st.push(j); } }
    const mx = sx / k, my = sy / k, cxx = sxx / k - mx * mx, cyy = syy / k - my * my, cxy = sxy / k - mx * my;
    const tr = cxx + cyy, det = cxx * cyy - cxy * cxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = Math.max(0.05, tr - l1);
    let dx = cxy, dy = l1 - cxx; if (Math.abs(dx) + Math.abs(dy) < 1e-9) { dx = 1; dy = 0; } const dl = Math.hypot(dx, dy); dx /= dl; dy /= dl;
    let t0 = Infinity, t1 = -Infinity; for (const i of pts) { const t = ((i % W) - mx) * dx + (Math.floor(i / W) - my) * dy; if (t < t0) t0 = t; if (t > t1) t1 = t; }
    blobs.push({ k, c: [mx, my], d: [dx, dy], L: t1 - t0, wid: 2 * Math.sqrt(l2), e1: [mx + dx * t0, my + dy * t0], e2: [mx + dx * t1, my + dy * t1] });
  }
  const S = blobs.filter((b) => b.k >= 8 && b.k < 900 && b.L >= 5 && b.L / Math.max(1, b.wid) >= 2.2);
  const ang = (b) => Math.atan2(b.d[1], b.d[0]);
  const groups = [];
  const used = new Set();
  // seeds: pairs of similar blobs; the row is the line through their centres; members: similar blobs on that row
  const cand = [];
  for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) {
    const a = S[i], b = S[j], da = Math.abs(Math.sin(ang(a) - ang(b)));
    const sep = Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]);
    if (da > 0.35 || sep > 4 * Math.max(a.L, b.L) || sep < 0.5 * Math.min(a.wid, b.wid) + 2) continue;
    const rx = (b.c[0] - a.c[0]) / sep, ry = (b.c[1] - a.c[1]) / sep;
    if (Math.abs(rx * a.d[0] + ry * a.d[1]) > 0.85) continue;   // the row runs across the stripes, not along them
    const mem = S.filter((c) => { const off = Math.abs((c.c[0] - a.c[0]) * ry - (c.c[1] - a.c[1]) * rx); return off < 0.45 * Math.max(a.L, c.L) && Math.abs(Math.sin(ang(c) - ang(a))) < 0.45 && c.L > 0.35 * a.L && c.L < 2.8 * a.L; });
    if (mem.length >= 4) cand.push(mem);
  }
  cand.sort((p, q) => q.length - p.length);
  for (const mem of cand) {
    if (mem.some((b) => used.has(b))) continue;
    mem.forEach((b) => used.add(b));
    // where the stripes meet (least squares); the band's edges: line through the near ends, line through the far ends
    const lsq = (lines) => { let A = 0, B = 0, C = 0, E = 0, F = 0; for (const [l, w] of lines) { const k = Math.hypot(l[0], l[1]) || 1, a = l[0] / k, b = l[1] / k, c = l[2] / k; A += w * a * a; B += w * a * b; C += w * b * b; E -= w * a * c; F -= w * b * c; } const det = A * C - B * B; return Math.abs(det) < 1e-9 ? null : [(E * C - B * F) / det, (A * F - B * E) / det]; };
    const vp1 = lsq(mem.map((b) => [rrLine({ a: b.e1, b: b.e2 }), b.L]));
    // ends sorted so that each stripe's "first" end is on the same side of the row line
    const a0 = mem[0], rowd = [mem[mem.length - 1].c[0] - a0.c[0], mem[mem.length - 1].c[1] - a0.c[1]];
    const side = (p) => (p[0] - a0.c[0]) * rowd[1] - (p[1] - a0.c[1]) * rowd[0];
    const E1 = [], E2 = []; for (const b of mem) { if (side(b.e1) > side(b.e2)) { E1.push(b.e1); E2.push(b.e2); } else { E1.push(b.e2); E2.push(b.e1); } }
    const fitLine = (P) => { const mx = P.reduce((s, p) => s + p[0], 0) / P.length, my = P.reduce((s, p) => s + p[1], 0) / P.length; let sxx = 0, syy = 0, sxy = 0; for (const [x, y] of P) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); } const t = 0.5 * Math.atan2(2 * sxy, sxx - syy), dx = Math.cos(t), dy = Math.sin(t); return rrLine({ a: [mx, my], b: [mx + dx, my + dy] }); };
    const vp2 = lsq([[fitLine(E1), 1], [fitLine(E2), 1]]);
    let f = null;
    if (vp1 && vp2) { const d = -((vp1[0] - W / 2) * (vp2[0] - W / 2) + (vp1[1] - H / 2) * (vp2[1] - H / 2)); if (d > 0) f = Math.sqrt(d); }
    groups.push({ blobs: mem, vp1: vp1 && { u: vp1[0], v: vp1[1] }, vp2: vp2 && { u: vp2[0], v: vp2[1] }, f, c: [mem.reduce((s, b) => s + b.c[0], 0) / mem.length, mem.reduce((s, b) => s + b.c[1], 0) / mem.length] });
  }
  return groups;
}

// camera angles from the road's vanishing point (u, v) for zoom f (px), level camera: tilt down and the road's
// direction relative to where the camera points (+ = road to the right of the picture's centre)
function rrAngles(vp, W, H, f) {
  const tilt = Math.atan2(H / 2 - vp.v, f), psi = Math.atan2((vp.u - W / 2) * Math.cos(tilt), f);
  return { tilt, psi };
}

// up to k vanishing points, strongest first: find one, drop the segments that point at it, look again
function rrVanishMulti(segs, W, H, k = 3, o = {}) {
  let left = segs.slice(); const out = [];
  for (let i = 0; i < k; i++) {
    const vp = rrVanish(left, W, H, { ...o, box: o.box || [-4 * W, -6 * H, 5 * W, 0.55 * H] });
    if (!vp || vp.n < 3) break;
    out.push(vp);
    left = left.filter((s) => !(s.c[1] >= vp.v && rrOff(s, vp.u, vp.v) <= 2 * (o.tol || RR.VP_TOL)));
  }
  return out;
}
// horizon from road vanishing points. Two of them at right angles on the ground give the zoom too
// (f^2 = -(a-c).(b-c)); otherwise the zoom comes from fDef. Returns { tilt, roll, f, n, pair } or null.
function rrHorizon(vps, W, H, fDef, o = {}) {
  const c = [W / 2, H / 2], fLo = o.fLo || 0.35 * W, fHi = o.fHi || 2.2 * W;
  const fromLine = (a, b, f) => {   // horizon through a and b
    let dx = b.u - a.u, dy = b.v - a.v; if (dx < 0) { dx = -dx; dy = -dy; }
    const roll = Math.atan2(dy, dx), nx = -Math.sin(roll), ny = Math.cos(roll), d = (c[0] - a.u) * nx + (c[1] - a.v) * ny;
    return { tilt: Math.atan2(d, f), roll, f };
  };
  let best = null;
  for (let i = 0; i < vps.length; i++) for (let j = i + 1; j < vps.length; j++) {
    const a = vps[i], b = vps[j], f2 = -((a.u - c[0]) * (b.u - c[0]) + (a.v - c[1]) * (b.v - c[1]));
    if (!(f2 > 0)) continue;
    const f = Math.sqrt(f2); if (f < fLo || f > fHi) continue;
    const h = fromLine(a, b, f); if (Math.abs(h.roll) > 8 * Math.PI / 180) continue;
    const sc = Math.min(a.score, b.score);
    if (!best || sc > best.sc) best = { ...h, n: a.n + b.n, sc, pair: true };
  }
  if (best) return best;
  if (!vps.length) return null;
  const a = vps[0]; return { tilt: Math.atan2(H / 2 - a.v, fDef), roll: 0, f: fDef, n: a.n, sc: a.score, pair: false };
}

// roads near g as segments with their half width (m)
function rrRoads(net, g, R) {
  const out = [];
  for (const e of net.list) {
    if (!e.pts || e.pts.length < 2 || (e.level || 0) !== 0) continue;
    if (!e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < R)) continue;
    const hw = ((e.nl || 1) * 3.5) * (e.rev != null ? 1 : 0.5) + 1.5;
    for (let i = 0; i + 1 < e.pts.length; i++) out.push({ a: e.pts[i], b: e.pts[i + 1], hw });
  }
  return out;
}
function rrRoadDist(roads, x, y) {   // how far outside the nearest road's surface (m), 0 on it
  let best = 1e9;
  for (const r of roads) {
    const [ax, ay] = r.a, [bx, by] = r.b, dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
    const d = Math.hypot(x - ax - t * dx, y - ay - t * dy) - r.hw; if (d < best) best = d;
  }
  return Math.max(0, best);
}
// does this camera put what the picture shows where the map has it? lane-line bottoms on a road surface; a crosswalk
// on a road, at a mapped crossing or signal
function rrJudge(p, W, H, hy, roads, xings) {
  const LCr = typeof camRay === 'function' ? camRay : require('./linecal.js').camRay;
  let c = 0;
  if (hy.pts && hy.pts.length) {
    const ds = []; for (const [u, v] of hy.pts) { const q = LCr(p, W, H, u, v); ds.push(q && q.r < 250 ? Math.min(12, rrRoadDist(roads, q.x, q.y)) : 12); }
    ds.sort((a, b) => a - b); c += ds[Math.floor(ds.length / 2)] / 3;
  }
  if (hy.xw) {
    const q = LCr(p, W, H, hy.xw.c[0], hy.xw.c[1]);
    if (!q || q.r > 150) c += 4;
    else {
      c += Math.min(12, rrRoadDist(roads, q.x, q.y)) / 3;
      let dx = 1e9; for (const s of xings) dx = Math.min(dx, Math.hypot(s.x - q.x, s.y - q.y));
      if (xings.length) c += Math.min(40, dx) / 12;
    }
  }
  return c;
}

// methods for benchhand.js: each takes (case, frame) and returns a camera or null
function rrMethods(BASE, L) {
  const { CP, LCm, D } = L;
  return {
    // the road's vanishing point fixes tilt and the angle to the road for each zoom; the road map supplies the road's
    // direction (a short list of roads near the pole, both ways); the lane lines of that map pick among them
    vp(cs, fr) {
      const g = rrGray(fr.rgba, fr.W * fr.H), segs = rrSegments(g, fr.W, fr.H, fr.top), vp = rrVanish(segs, fr.W, fr.H);
      const cam = { name: cs.name }, list = CP.camPriors(cam, cs.a.net, cs.g).slice(0, 6), cls = CP.camClass(cam, cs.a.net, cs.g);
      if (!list.length) return null;
      const DEF = CP.CAMPOSE.DEF[cls];
      if (!vp || vp.n < 3) return CP.camPriorPose(cam, cs.a.net, cs.g, fr.W, fr.H, 0, list);
      const G = CP.cpLaneLines(cs.a.net, cs.g), V = LCm.videoFeatures(fr.rgba, fr.W, fr.H, fr.top), S = LCm.lineSetup(G, V, cs.g.x, cs.g.y);
      let best = null;
      for (const c of list) for (let fov = 36; fov <= 104; fov += 4) {
        const f = fr.W / 2 / Math.tan((fov / 2) * D), { tilt, psi } = rrAngles(vp, fr.W, fr.H, f);
        if (tilt < 1 * D || tilt > 60 * D) continue;
        const p = { x: cs.g.x, y: cs.g.y, h: DEF.h, yaw: c.yaw + psi, pitch: tilt, f, roll: 0 };
        const cost = LCm.lineCost(p, { ...S, ...S.full }, 12) + 0.15 * Math.abs(fov - DEF.fov) / 10;
        if (!best || cost < best.cost) best = { p, cost };
      }
      return best && best.p;
    },
    // every direction the picture shows (the lane lines' meeting point, each crosswalk's two) x every road near the pole
    // (both ways) x zoom; a crosswalk that fixes the zoom itself narrows it to that. The map's lane lines pick.
    read(cs, fr) {
      const g = rrGray(fr.rgba, fr.W * fr.H), W = fr.W, H = fr.H;
      const cam = { name: cs.name }, list = CP.camPriors(cam, cs.a.net, cs.g).slice(0, 6), cls = CP.camClass(cam, cs.a.net, cs.g);
      if (!list.length) return null;
      const DEF = CP.CAMPOSE.DEF[cls], hyps = [];
      const vp = rrVanish(rrSegments(g, W, H, fr.top), W, H);
      if (vp && vp.n >= 3) hyps.push({ vp, f: null, w: 1, pts: vp.pts });
      for (const x of rrCrosswalks(g, W, H, fr.top).slice(0, 3)) {
        const fov = x.f ? 2 * Math.atan(W / 2 / x.f) / D : 0, fok = fov > 30 && fov < 112;
        if (x.vp1) hyps.push({ vp: x.vp1, f: fok ? x.f : null, w: 1, xw: x });
        if (x.vp2 && fok) hyps.push({ vp: x.vp2, f: x.f, w: 1, xw: x });
      }
      if (!hyps.length) return CP.camPriorPose(cam, cs.a.net, cs.g, W, H, 0, list);
      const G = CP.cpLaneLines(cs.a.net, cs.g), V = LCm.videoFeatures(fr.rgba, W, H, fr.top), S = LCm.lineSetup(G, V, cs.g.x, cs.g.y), SF = { ...S, ...S.full };
      const roads = rrRoads(cs.a.net, cs.g, 260);
      let best = null;
      for (const hy of hyps) for (const c of list) for (const fov of hy.f ? [2 * Math.atan(W / 2 / hy.f) / D] : [40, 48, 56, 64, 72, 80, 90, 100]) {
        const f = W / 2 / Math.tan((fov / 2) * D), { tilt, psi } = rrAngles(hy.vp, W, H, f);
        if (tilt < 2 * D || tilt > 55 * D || Math.abs(psi) > 60 * D) continue;
        for (const hk of [0.7, 1, 1.4]) {
          const p = { x: cs.g.x, y: cs.g.y, h: DEF.h * hk, yaw: c.yaw + psi, pitch: tilt, f, roll: 0 };
          const cost = 0.3 * LCm.lineCost(p, SF, 12) + rrJudge(p, W, H, hy, roads, cs.a.xings || []) + 0.1 * Math.abs(fov - DEF.fov) / 10 + 0.2 * Math.abs(Math.log(hk));
          if (!best || cost < best.cost) best = { p, cost };
        }
      }
      return best && best.p;
    },
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { RR, rrGray, rrSegments, rrCrosswalks, rrVanish, rrVanishMulti, rrHorizon, rrAngles, rrOff, methods: rrMethods };
