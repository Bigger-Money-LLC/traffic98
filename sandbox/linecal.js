// Traffic98: calibrating a camera from the road paint and curbs (no traffic needed), and noticing when a PTZ camera
// is moved.
//
// Ground side: bright paint + curb/edge lines picked out of the Virginia state aerial photo (VBMP, ~0.23 m/px), kept
// only on / next to OSM roads (so roofs and trees don't count). Picture side: the same kind of features in one video
// frame. A camera is right when
//   a. the aerial's features, seen through it, land on features in the video, and
//   b. the video's features (lower part of the picture = the road) are explained by the aerial's.
// (a) alone would reward zooming out until everything lands on something; (b) alone would reward zooming in.
// Both are chamfer distances: a distance-to-nearest-feature image, looked up per point (cheap: ~1 ms per camera).
//
// PTZ: when the camera's position is known (it was calibrated once), only the aim changes: heading, tilt, zoom,
// roll. That is a 4-number search from the last aim, a couple of seconds. Moves are noticed by comparing a small
// edge thumbnail of the picture against the one saved with the calibration, about once a second.
//
// Pure (node-testable). Needs camProj and nelderMead from autocal.js.

const LC = { CAP: 40, R: 110, MINPTS: 40 };   // CAP: farthest a distance map reaches (px); coarse search 40, then 12 -> 6 -> 3

const gray = (rgba, n) => { const g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = 0.3 * rgba[4 * i] + 0.59 * rgba[4 * i + 1] + 0.11 * rgba[4 * i + 2]; return g; };

function boxMean(g, W, H, r) {   // mean of the (2r+1)^2 box around each pixel, via an integral image
  const S = new Float64Array((W + 1) * (H + 1)), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += g[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } }
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
      out[y * W + x] = (S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}
function sobel(g, W, H) {
  const M = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    const gx = g[i - W + 1] + 2 * g[i + 1] + g[i + W + 1] - g[i - W - 1] - 2 * g[i - 1] - g[i + W - 1];
    const gy = g[i + W - 1] + 2 * g[i + W] + g[i + W + 1] - g[i - W - 1] - 2 * g[i - W] - g[i - W + 1];
    M[i] = Math.hypot(gx, gy) / 4;
  }
  return M;
}
function quantile(a, q, step = 7) { const s = []; for (let i = 0; i < a.length; i += step) s.push(a[i]); s.sort((x, y) => x - y); return s[Math.floor(q * (s.length - 1))] || 0; }

// feature mask: 1 = paint (thin line clearly brighter than its surroundings), 2 = strong edge (curbs, road edges).
// o.r: neighbourhood radius (px), o.paint: how much brighter paint must be, o.edge: keep the strongest (1-edge) of edges.
// o.edgeOn:false = paint only (no edge channel); o.gmin = absolute brightness floor for paint. At night the edge
// channel is every lit window and pole (the top decile of sobel is clutter), and dim asphalt beats no threshold at
// all - both sides of the matcher use paint only so the score compares paint to paint.
function features(g, W, H, o = {}) {
  const m = boxMean(g, W, H, o.r || 4), G = sobel(g, W, H), F = new Uint8Array(W * H);
  const tg = o.edgeOn === false ? Infinity : Math.max(o.minEdge || 12, quantile(G, o.edge || 0.9)), tp = o.paint || 16, top = o.top || 0, gm = o.gmin || 0;
  for (let i = top * W; i < W * H; i++) F[i] = g[i] - m[i] > tp && g[i] >= gm ? 1 : G[i] >= tg ? 2 : 0;
  return F;
}

// distance (px) to the nearest set pixel, chamfer 1 / 1.41 two-pass, capped
function distT(F, W, H, cap = LC.CAP) {
  const D = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) D[i] = F[i] ? 0 : cap;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; let v = D[i];
    if (!v) continue;
    if (x > 0 && D[i - 1] + 1 < v) v = D[i - 1] + 1;
    if (y > 0) {
      if (D[i - W] + 1 < v) v = D[i - W] + 1;
      if (x > 0 && D[i - W - 1] + 1.41 < v) v = D[i - W - 1] + 1.41;
      if (x < W - 1 && D[i - W + 1] + 1.41 < v) v = D[i - W + 1] + 1.41;
    }
    D[i] = v;
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x; let v = D[i];
    if (!v) continue;
    if (x < W - 1 && D[i + 1] + 1 < v) v = D[i + 1] + 1;
    if (y < H - 1) {
      if (D[i + W] + 1 < v) v = D[i + W] + 1;
      if (x < W - 1 && D[i + W + 1] + 1.41 < v) v = D[i + W + 1] + 1.41;
      if (x > 0 && D[i + W - 1] + 1.41 < v) v = D[i + W - 1] + 1.41;
    }
    D[i] = v;
  }
  return D;
}

// one video frame -> what the matcher needs. top: rows to ignore (the 511 banner / clock text)
// Paint only: edges (curbs, lit windows) are clutter the aerial photo cannot explain, and at night the edge
// channel alone would flood every candidate pose with "features" so no aim stands out.
function videoFeatures(rgba, W, H, top = Math.round(H * 0.1)) {
  const F = features(gray(rgba, W * H), W, H, { r: 4, paint: 14, edgeOn: false, gmin: 105, top });
  return prepVideo(F, W, H);
}
function prepVideo(F, W, H) {
  const dt = distT(F, W, H, LC.CAP), pts = [];
  // the video's own features in the lower 65% of the picture (that's mostly road); a fixed set for every candidate
  // camera, so what can never be explained (a building, a pole) costs all candidates the same
  for (let y = Math.floor(H * 0.35); y < H; y += 2) for (let x = 0; x < W; x += 2) if (F[y * W + x]) pts.push(y * W + x);
  return { W, H, F, dt, pts, mask: new Uint8Array(W * H) };
}

// aerial mosaic (rgba, w x h) -> ground feature points [x, y] (local meters), one per ~0.5 m cell.
// toG(px, py) -> [x, y]; onRoad(x, y) -> bool (within the road + a sidewalk's width)
function groundFeatures(rgba, w, h, toG, onRoad, cell = 0.5) {
  const F = features(gray(rgba, w * h), w, h, { r: 6, paint: 20, edgeOn: false, minEdge: 10 }), seen = new Set(), pts = [];
  for (let py = 1; py < h - 1; py++) for (let px = 1; px < w - 1; px++) {
    if (!F[py * w + px]) continue;
    const g = toG(px + 0.5, py + 0.5);
    if (!onRoad(g[0], g[1])) continue;
    const k = Math.round(g[0] / cell) + ',' + Math.round(g[1] / cell);
    if (!seen.has(k)) { seen.add(k); pts.push(g); }
  }
  return pts;
}

const dtAt = (dt, W, u, v, cap) => {   // bilinear, capped: smooth enough for the simplex search to slide along
  const i = Math.floor(u - 0.5), j = Math.floor(v - 0.5), a = u - 0.5 - i, b = v - 0.5 - j, k = j * W + i;
  const x = dt[k] * (1 - a) * (1 - b) + dt[k + 1] * a * (1 - b) + dt[k + W] * (1 - a) * b + dt[k + W + 1] * a * b;
  return x < cap ? x : cap;
};

// pixel -> ground point (Z = 0) for camera p, and how far it is (m); null above the horizon. Inverse of camProj.
function camRay(p, W, H, u, v) {
  const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  const cr = Math.cos(p.roll || 0), sr = Math.sin(p.roll || 0), A = (u - W / 2) / p.f, B = -(v - H / 2) / p.f;
  const a = cr * A - sr * B, b = sr * A + cr * B;
  const dx = cp * cy + a * sy + b * sp * cy, dy = cp * sy - a * cy + b * sp * sy, dz = -sp + b * cp;
  if (dz > -1e-3) return null;
  const t = -p.h / dz;
  return { x: p.x + t * dx, y: p.y + t * dy, r: t * Math.sqrt(dx * dx + dy * dy + dz * dz) };
}

// the aerial's features as a ground raster of distance-to-nearest-feature (m), built once per calibration
function groundMap(G, cx, cy, R = LC.R + 30, res = 0.25, capM = 8) {
  const n = Math.ceil((2 * R) / res), x0 = cx - R, y0 = cy - R, F = new Uint8Array(n * n);
  for (const g of G) { const i = Math.floor((g[0] - x0) / res), j = Math.floor((g[1] - y0) / res); if (i >= 0 && j >= 0 && i < n && j < n) F[j * n + i] = 1; }
  const d = distT(F, n, n, capM / res);
  for (let k = 0; k < d.length; k++) d[k] *= res;
  return { x0, y0, res, n, d, capM };
}

// How badly camera p explains the video (lower = better; 0 perfect, ~2 nothing to go on). Two halves:
//  a. the aerial's features seen through p, against the video's distance image (px)
//  b. the video's road features cast onto the ground through p, against the aerial's distance map (m -> px at that
//     range); the best 60% only, so cars/poles/shadows that no map explains don't dominate
// cap: how far (px) a miss counts; big for the first coarse look (smooth), small at the end (exact)
function lineCost(p, S, cap = 6, out) {
  const { V, Ga, Vp, GM } = S, { W, H, dt } = V, R2 = LC.R * LC.R;
  let sa = 0, na = 0;
  for (let k = 0; k < Ga.length; k++) {
    const g = Ga[k], dx = g[0] - p.x, dy = g[1] - p.y;
    if (dx * dx + dy * dy > R2) continue;
    const m = camProj(p, W, H, g[0], g[1], 0);
    if (!m || m.u < 1 || m.v < 1 || m.u >= W - 1 || m.v >= H - 1) continue;
    na++; sa += dtAt(dt, W, m.u, m.v, cap);
  }
  if (na < LC.MINPTS * (Ga.length / (S.Gn || Ga.length))) return 2;
  const a = sa / na / cap, hist = S.hist || (S.hist = new Float64Array(66));
  hist.fill(0);
  const nb = Math.min(65, Math.ceil(cap));
  for (let k = 0; k < Vp.length; k += 2) {
    const g = camRay(p, W, H, Vp[k], Vp[k + 1]);
    let d = cap;
    if (g && g.r < LC.R + 20) {
      const i = Math.floor((g.x - GM.x0) / GM.res), j = Math.floor((g.y - GM.y0) / GM.res);
      if (i >= 0 && j >= 0 && i < GM.n && j < GM.n) d = Math.min(cap, (GM.d[j * GM.n + i] * p.f) / g.r);
    }
    hist[Math.min(nb, Math.floor(d / cap * nb))]++;
  }
  let keep = (Vp.length / 2) * 0.6, sb = 0, cnt = 0;
  for (let q = 0; q <= nb && keep > 0; q++) { const t = Math.min(hist[q], keep); sb += t * (q + 0.5) * cap / nb; cnt += t; keep -= t; }
  const b = cnt ? Math.min(1, sb / cnt / cap) : 1;
  if (out) { out.a = a; out.b = b; out.n = na; }
  return a + b;
}
// share of the visible aerial features that land within 2 px of a video feature (a plain "how good" number)
function lineFit(p, S) {
  const { W, H, dt } = S.V; let n = 0, hit = 0;
  for (const g of S.G) {
    if ((g[0] - p.x) ** 2 + (g[1] - p.y) ** 2 > LC.R * LC.R) continue;
    const m = camProj(p, W, H, g[0], g[1], 0);
    if (!m || m.u < 0 || m.v < 0 || m.u >= W || m.v >= H) continue;
    n++; if (dt[(m.v | 0) * W + (m.u | 0)] <= 2) hit++;
  }
  return n ? hit / n : 0;
}
const thin = (arr, n, stride = 1) => { const k = Math.max(1, Math.ceil(arr.length / stride / n)); if (k === 1) return arr; const o = []; for (let i = 0; i < arr.length; i += stride * k) for (let s = 0; s < stride; s++) o.push(arr[i + s]); return Array.isArray(arr) ? o : Float32Array.from(o); };
function lineSetup(G, V, cx, cy) {
  const Vp = new Float32Array(V.pts.length * 2);
  V.pts.forEach((i, k) => { Vp[2 * k] = (i % V.W) + 0.5; Vp[2 * k + 1] = Math.floor(i / V.W) + 0.5; });
  return { G, V, GM: groundMap(G, cx, cy), full: { Ga: thin(G, 2500), Vp: thin(Vp, 2000, 2) }, coarse: { Ga: thin(G, 300), Vp: thin(Vp, 300, 2) }, Gn: G.length };
}

// Find the camera. p0: starting camera (last calibration, the traffic-based one, or the stated position).
// o.lock: position + height known (PTZ re-aim): only heading/tilt/zoom/roll move, plus a 1 m nudge.
// o.yawSpan / o.pitchSpan (deg either side of p0), o.zoomSpan (x either way), o.posErr (m) bound the search.
// Clutter (cars, poles, buildings) leaves the right aim standing out only within ~1-2 deg / ~10% zoom, so the coarse
// look is a fine grid (1 deg, 6% zoom) on a cheap, thinned version of the score, then the best few are polished.
function lineCalibrate(G, V, p0, o = {}) {
  const D = Math.PI / 180, lock = !!o.lock, posErr = o.posErr || (lock ? 1 : 20);
  const S = lineSetup(G, V, p0.x, p0.y), C0 = { ...S, ...S.coarse }, C1 = { ...S, ...S.full };
  const P = (v) => ({ x: p0.x + v[4], y: p0.y + v[5], h: p0.h * Math.exp(v[6]), yaw: p0.yaw + v[0], pitch: p0.pitch + v[1], f: p0.f * Math.exp(v[2]), roll: (p0.roll || 0) + v[3] });
  const prior = (v, p) => {
    let c = 0;
    const r = Math.hypot(v[4], v[5]); if (r > posErr) c += ((r - posErr) / 3) ** 2;
    if (lock) c += (v[6] / 0.05) ** 2;
    if (p.pitch < 1 * D || p.pitch > 75 * D) c += 1;
    if (Math.abs(p.roll || 0) > 6 * D) c += ((Math.abs(p.roll) - 6 * D) / (2 * D)) ** 2;
    const fov = 2 * Math.atan(V.W / 2 / p.f) / D; if (fov < 3 || fov > 115) c += 1;   // machine aims only: paint cost always prefers wider, so >115 is never trusted (the hand slider goes to 140)
    return c;
  };
  const ys = o.yawSpan == null ? 180 : o.yawSpan, psn = o.pitchSpan || 12, zsn = Math.log(o.zoomSpan || 2.5);
  const hs = lock ? [0] : o.heights || [-0.4, 0, 0.35], offs = [[0, 0]];
  if (!lock) for (let x = -posErr; x <= posErr; x += 2) for (let y = -posErr; y <= posErr; y += 2) if ((x || y) && x * x + y * y <= posErr * posErr) offs.push([x, y]);
  const top = [], K = o.polish || (ys >= 90 ? 16 : 8);   // best few distinct seeds, kept as we go (the grid is too big to store)
  const consider = (v, f) => {
    if (top.length >= K * 4 && f >= top[top.length - 1].f) return;
    top.push({ v, f }); top.sort((a, b) => a.f - b.f); if (top.length > K * 4) top.pop();
  };
  for (const h of hs) for (const [ox, oy] of offs) for (let dy = -ys; dy <= ys - (ys >= 180 ? 1 : 0); dy += 1) for (let dp = -psn; dp <= psn; dp += 1) {
    if (p0.pitch + dp * D < 1 * D) continue;
    for (let z = -zsn; z <= zsn + 1e-9; z += 0.06) { const v = [dy * D, dp * D, z, 0, ox, oy, h]; consider(v, lineCost(P(v), C0, 40) + prior(v, P(v))); }
  }
  const picks = [];
  for (const s of top) if (picks.length < K && picks.every((q) => Math.abs(s.v[0] - q.v[0]) > 2 * D || Math.abs(s.v[1] - q.v[1]) > 2 * D || Math.abs(s.v[2] - q.v[2]) > 0.12 || Math.hypot(s.v[4] - q.v[4], s.v[5] - q.v[5]) > 3)) picks.push(s);
  // polish: wide reach -> narrow, so the lines are pulled exactly onto the paint
  const step = [1 * D, 1 * D, 0.05, 0.7 * D, lock ? 0.5 : 2, lock ? 0.5 : 2, lock ? 0.02 : 0.08];
  let res = picks.map((s) => ({ x: s.v })), cap = 24;
  const fn = (v) => { const p = P(v); return lineCost(p, C1, cap) + prior(v, p); };
  for (const [c, k, it, keep] of [[24, 1, 120, 4], [12, 0.5, 150, 2], [6, 0.25, 150, 1], [3, 0.12, 120, 1]]) {
    cap = c;
    res = res.map((r) => nelderMead(fn, r.x, step.map((x) => x * k), it)).sort((a, b) => a.f - b.f).slice(0, keep);
  }
  if (!res.length) return null;
  const p = P(res[0].x), parts = {};
  const cost = lineCost(p, C1, 6, parts);   // reported at a fixed reach so costs compare across calls
  return { p, cost, fit: lineFit(p, S), a: parts.a, b: parts.b, n: parts.n };
}
// score a given camera the same way lineCalibrate reports it (for "is the saved calibration still right?")
function lineScore(G, V, p) { const S = lineSetup(G, V, p.x, p.y), parts = {}; const cost = lineCost(p, { ...S, ...S.full }, 6, parts); return { cost, fit: lineFit(p, S), ...parts }; }
// the full-circle re-aim split into n heading slices that run side by side (one per worker); lowest cost wins
const aimSlices = (n) => Array.from({ length: n }, (_, k) => ({ off: ((-180 + (360 / n) * (k + 0.5)) * Math.PI) / 180, span: 180 / n }));

// ---------- noticing a PTZ move ----------
const TH = { W: 64, H: 48 };
// small edge picture of a frame (top 10% skipped: the banner/clock changes every second)
// DOT feeds burn a title banner / timestamp bar into the picture (e.g. "City of Fairfax ... 511.VDOT"): it is the
// same in every view, so it would make all views look alike and give the paint matcher text to explain. Its lower
// edge is a straight line right across the picture: the lowest such row in the top 30% (else 10%) is where the
// usable picture starts.
function bannerTop(rgba, W, H) {
  const g = gray(rgba, W * H); let top = Math.round(H * 0.1);
  for (let y = 2; y < H * 0.3; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) if (Math.abs(g[(y + 1) * W + x] - g[(y - 1) * W + x]) > 20) n++;
    if (n > 0.75 * W) top = Math.max(top, y + 3);
  }
  return top;
}
function thumbOf(rgba, W, H, topPx = Math.round(H * 0.1)) {
  const g = gray(rgba, W * H), t = new Float32Array(TH.W * TH.H), sx = W / TH.W, sy = H / TH.H;
  for (let y = 0; y < TH.H; y++) for (let x = 0; x < TH.W; x++) {
    let s = 0, n = 0;
    for (let yy = Math.floor(y * sy); yy < Math.floor((y + 1) * sy); yy++) for (let xx = Math.floor(x * sx); xx < Math.floor((x + 1) * sx); xx++) { s += g[yy * W + xx]; n++; }
    t[y * TH.W + x] = n ? s / n : 0;
  }
  const e = sobel(t, TH.W, TH.H);
  for (let y = 0; y < Math.min(TH.H, Math.ceil((topPx / H) * TH.H) + 1); y++) for (let x = 0; x < TH.W; x++) e[y * TH.W + x] = 0;
  return e;
}
// Has the camera moved since the reference thumbnail? base: how well the reference matches a later frame of the same
// view (traffic differs) - measured right after calibrating. A pan/tilt shows up as the best match being shifted;
// a zoom or a big move as no shift matching well.
// Measured on the City of Fairfax PTZ feeds: the same preset scores 0.4-1.0 (a big car in front drops it to ~0.4),
// different presets <= 0.2. A view's own baseline is often 1.0 (the feed repeats frames), so it only ever tightens
// the cutoff for noisy feeds, never raises it above 0.3.
// Scene-wide (2026-12-16): a camera move changes the WHOLE picture, a passing car or a pair of headlights only a
// patch of it. The picture is cut into 4x3 tiles; a move needs most tiles that have any detail to agree (shifted
// together for a pan, displaced or lost for a zoom / new view). Edge strength is capped at its 90th percentile, so
// a few glaring headlights can't outweigh the road edges. Bench (calbench movebench.js, 3 feeds, synthetic night
// with 2-11 headlights per frame): same view at night flagged as moved 17-22 of 24 before, 1-2 of 24 after;
// pans / zooms still caught 24/24, day and night.
const SAME_VIEW = 0.3, MV = { NX: 4, NY: 3, VOTE: 0.7, SHIFT_VOTE: 0.6, LOST: 0.3, DISP: 0.1, GLOBAL: 0.85, CAP: 0.9 };
function moveCheck(ref, cur, base = 1) {
  const c = thumbCompare(ref, cur), n = c.tiles.length || 1;
  const shiftVote = c.tiles.filter((t) => t.s > t.z + 0.05).length / n;   // tiles that line up better at the global shift
  const moveVote = c.tiles.filter((t) => t.z < MV.LOST || ((t.dx || t.dy) && t.b > t.z + MV.DISP)).length / n;   // tiles lost or displaced
  const shifted = (c.dx || c.dy) && c.best > c.same + 0.08 && shiftVote >= MV.SHIFT_VOTE;
  const changed = c.same < MV.GLOBAL && moveVote >= MV.VOTE;   // base kept for callers; the tile vote does the work now
  return { moved: !!(shifted || changed), ...c, shiftVote, moveVote };
}
const edgeCap = (t) => {   // edges capped at the 90th percentile of the non-zero ones (headlight glare stays bounded)
  const nz = []; for (let i = 0; i < t.length; i += 3) if (t[i] > 0) nz.push(t[i]);
  if (!nz.length) return t;
  nz.sort((a, b) => a - b);
  const c = nz[Math.floor(nz.length * MV.CAP)], o = new Float32Array(t.length);
  for (let i = 0; i < t.length; i++) o[i] = Math.min(t[i], c);
  return o;
};
// normalised correlation of two thumbnails, best over small shifts: { same (0..1, at no shift), best, dx, dy, tiles }
// tiles: per 4x3 tile with detail, z = correlation at no shift, s = at the global best shift, b/dx/dy = its own best
function thumbCompare(a0, b0, maxShift = 4) {
  const { W, H } = TH, top = Math.ceil(H * 0.1) + maxShift, a = edgeCap(a0), b = edgeCap(b0);
  const ncc = (dx, dy, x0 = maxShift, x1 = W - maxShift, y0 = top, y1 = H - maxShift) => {
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const p = a[y * W + x], q = b[(y + dy) * W + x + dx];
      sa += p; sb += q; saa += p * p; sbb += q * q; sab += p * q; n++;
    }
    const va = saa - (sa * sa) / n, vb = sbb - (sb * sb) / n;
    ncc.va = va / n;
    return va > 1e-6 && vb > 1e-6 ? (sab - (sa * sb) / n) / Math.sqrt(va * vb) : 0;
  };
  let best = -1, bx = 0, by = 0;
  for (let dy = -maxShift; dy <= maxShift; dy++) for (let dx = -maxShift; dx <= maxShift; dx++) { const c = ncc(dx, dy); if (c > best) { best = c; bx = dx; by = dy; } }
  const same = ncc(0, 0), tiles = [], tw = (W - 2 * maxShift) / MV.NX, th = (H - maxShift - top) / MV.NY;
  for (let j = 0; j < MV.NY; j++) for (let i = 0; i < MV.NX; i++) {
    const x0 = Math.round(maxShift + i * tw), x1 = Math.round(maxShift + (i + 1) * tw), y0 = Math.round(top + j * th), y1 = Math.round(top + (j + 1) * th);
    const z = ncc(0, 0, x0, x1, y0, y1); if (ncc.va < 1) continue;   // no detail here (sky, black night): no vote
    let tb = z, tdx = 0, tdy = 0;
    for (let dy = -maxShift; dy <= maxShift; dy++) for (let dx = -maxShift; dx <= maxShift; dx++) { const q = ncc(dx, dy, x0, x1, y0, y1); if (q > tb) { tb = q; tdx = dx; tdy = dy; } }
    tiles.push({ z, s: ncc(bx, by, x0, x1, y0, y1), b: tb, dx: tdx, dy: tdy });
  }
  return { same, best, dx: bx, dy: by, tiles };
}
// Is the picture too dark to see the road paint at all (dead feed, unlit road)? Lit highways are as bright at night
// as by day on these feeds (calref night pictures: mean 76-165), so night itself is judged by the sun (twinui.js
// lowLight); this only catches pictures that are actually black.
const DARK = { MEAN: 45 };
function frameLight(rgba, W, H, top = Math.round(H * 0.1)) {
  let s = 0, n = 0;
  for (let y = top; y < H; y += 2) for (let x = 0; x < W; x += 2) { const i = 4 * (y * W + x); s += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]; n++; }
  const mean = n ? s / n : 0;
  return { mean, dark: mean < DARK.MEAN };
}
const thumbPack = (t) => { const b = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) b[i] = Math.min(255, t[i]); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const thumbUnpack = (s) => { const r = atob(s), t = new Float32Array(r.length); for (let i = 0; i < r.length; i++) t[i] = r.charCodeAt(i); return t; };

if (typeof module !== 'undefined') {
  const AC_ = require('./autocal.js');
  Object.assign(globalThis, { camProj: AC_.camProj, nelderMead: AC_.nelderMead });
  if (typeof btoa === 'undefined') Object.assign(globalThis, { btoa: (s) => Buffer.from(s, 'binary').toString('base64'), atob: (s) => Buffer.from(s, 'base64').toString('binary') });
  module.exports = { bannerTop, moveCheck, frameLight, MV, DARK, LC, features, distT, prepVideo, videoFeatures, groundFeatures, lineCost, lineFit, lineCalibrate, lineScore, aimSlices, lineSetup, camRay, groundMap, thumbOf, thumbCompare, thumbPack, thumbUnpack, TH, sobel };
}
