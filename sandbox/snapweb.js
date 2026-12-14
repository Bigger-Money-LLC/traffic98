// Snap in the browser: the same algorithm as snap.py, for when there is no PC helper (phone / GitHub Pages).
// Same request/response as POST /snap:  T98Snap.run(req, onProgress) -> {ok, p, inliers, rounds, coarse, ms}
// Matcher: SuperPoint + LightGlue ONNX (fabio-sim/LightGlue-ONNX, Apache-2.0) on onnxruntime-web: WebGPU if the
// browser has it, else WASM (CPU). Everything runs on this device; the model file (~50 MB) is fetched once and
// then the browser cache keeps it.
(() => {
  const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
  const MODEL = 'models/splg.onnx';
  const S = 2, D = Math.PI / 180;
  let sess = null, ep = '';

  const loadScript = (src) => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('could not load ' + src)); document.head.appendChild(s); });
  async function session(prog) {
    if (sess) return sess;
    if (!window.ort) await loadScript(ORT + 'ort.webgpu.min.js');
    ort.env.wasm.wasmPaths = ORT;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    prog && prog('Snap: loading the matcher (~50 MB, first time only)...');
    const r = await fetch(MODEL);
    if (!r.ok) throw new Error('matcher model not found (' + r.status + ')');
    const buf = new Uint8Array(await r.arrayBuffer());
    for (const e of navigator.gpu ? ['webgpu', 'wasm'] : ['wasm']) {
      try { sess = await ort.InferenceSession.create(buf, { executionProviders: [e], graphOptimizationLevel: 'all' }); ep = e; break; }
      catch (err) { console.warn('snap: ' + e + ' unavailable:', err.message || err); }
    }
    if (!sess) throw new Error('this browser cannot run the matcher');
    return sess;
  }

  // ---------- camera model (identical to snap.py) ----------
  function proj1(p, W, H, X, Y) {
    const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
    const cr = Math.cos(p.roll || 0), sr = Math.sin(p.roll || 0);
    const qx = X - p.x, qy = Y - p.y, qz = -p.h;
    const z = qx * cp * cy + qy * cp * sy - qz * sp, a = qx * sy - qy * cy, b = qx * sp * cy + qy * sp * sy + qz * cp;
    if (z < 0.5) return null;
    return [W / 2 + (p.f * (cr * a + sr * b)) / z, H / 2 - (p.f * (-sr * a + cr * b)) / z];
  }
  function render(m, p) {   // aerial photo seen through pose p, at video size x S; X/Y = ground point per pixel
    const W = m.W * S, H = m.H * S, f = p.f * S, n = W * H;
    const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
    const cr = Math.cos(p.roll || 0), sr = Math.sin(p.roll || 0);
    const [a_, , c_, , e_, f_] = m.aff, A = m.aer, aw = m.aw, ah = m.ah;
    const X = new Float32Array(n), Y = new Float32Array(n), ok = new Uint8Array(n), img = new Float32Array(n * 3);
    const top = m.top * S;
    for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
      const i = v * W + u;
      if (v < top) continue;
      const Au = (u + 0.5 - W / 2) / f, Bv = -(v + 0.5 - H / 2) / f, a = cr * Au - sr * Bv, b = sr * Au + cr * Bv;
      const dx = cp * cy + a * sy + b * sp * cy, dy = cp * sy - a * cy + b * sp * sy, dz = -sp + b * cp;
      if (dz >= -1e-3) continue;
      const t = -p.h / dz;
      if (t * Math.sqrt(dx * dx + dy * dy + dz * dz) >= 150) continue;
      const gx = p.x + t * dx, gy = p.y + t * dy, px = (gx - c_) / a_, py = (gy - f_) / e_;
      if (!(px >= 0 && py >= 0 && px < aw - 1 && py < ah - 1)) continue;
      X[i] = gx; Y[i] = gy; ok[i] = 1;
      const x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0, o = (y0 * aw + x0) * 4, o2 = o + aw * 4;
      for (let ch = 0; ch < 3; ch++)
        img[i * 3 + ch] = (A[o + ch] * (1 - fx) * (1 - fy) + A[o + 4 + ch] * fx * (1 - fy) + A[o2 + ch] * (1 - fx) * fy + A[o2 + 4 + ch] * fx * fy) / 255;
    }
    // match video brightness/contrast per channel on the valid area so the matcher sees similar images
    const V = m.vid; let cnt = 0;
    for (let i = 0; i < n; i++) cnt += ok[i];
    const vmean = [0, 0, 0];
    if (cnt > 100) for (let ch = 0; ch < 3; ch++) {
      let sa = 0, sa2 = 0, sv = 0, sv2 = 0;
      for (let i = 0; i < n; i++) if (ok[i]) { const a = img[i * 3 + ch], b = V[i * 3 + ch]; sa += a; sa2 += a * a; sv += b; sv2 += b * b; }
      const ma = sa / cnt, mv = sv / cnt, da = Math.sqrt(Math.max(0, sa2 / cnt - ma * ma)), dv = Math.sqrt(Math.max(0, sv2 / cnt - mv * mv));
      vmean[ch] = mv;
      for (let i = 0; i < n; i++) if (ok[i]) img[i * 3 + ch] = ((img[i * 3 + ch] - ma) / (da + 1e-6)) * dv + mv;
    }
    for (let i = 0; i < n; i++) {
      if (!ok[i]) for (let ch = 0; ch < 3; ch++) img[i * 3 + ch] = vmean[ch];
      for (let ch = 0; ch < 3; ch++) img[i * 3 + ch] = Math.min(1, Math.max(0, img[i * 3 + ch]));
    }
    return { img, X, Y, ok, cnt };
  }
  async function match(m, img) {   // -> [[videoPts], [renderPts]] in S-scaled pixels
    const W = m.W * S, H = m.H * S, n = W * H, inp = new Float32Array(2 * n);
    for (let i = 0; i < n; i++) {
      inp[i] = m.vid[i * 3] * 0.299 + m.vid[i * 3 + 1] * 0.587 + m.vid[i * 3 + 2] * 0.114;
      inp[n + i] = img[i * 3] * 0.299 + img[i * 3 + 1] * 0.587 + img[i * 3 + 2] * 0.114;
    }
    const o = await sess.run({ images: new ort.Tensor('float32', inp, [2, 1, H, W]) });
    const K = o.keypoints.data, Mm = o.matches.data, nk = o.keypoints.dims[1], kv = [], ka = [];
    for (let j = 0; j < Mm.length; j += 3) {
      if (Number(Mm[j]) !== 0) continue;
      const a = Number(Mm[j + 1]), b = Number(Mm[j + 2]);
      kv.push([Number(K[a * 2]), Number(K[a * 2 + 1])]); ka.push([Number(K[(nk + b) * 2]), Number(K[(nk + b) * 2 + 1])]);
    }
    return [kv, ka];
  }
  function corr(m, r, kv, ka) {   // keep matches whose render pixel hits ground and whose video pixel is below the banner
    const W = m.W * S, H = m.H * S, G = [], uv = [];
    for (let j = 0; j < kv.length; j++) {
      const x = Math.min(W - 1, Math.max(0, Math.round(ka[j][0]))), y = Math.min(H - 1, Math.max(0, Math.round(ka[j][1]))), i = y * W + x;
      if (r.ok[i] && kv[j][1] >= m.top * S) { G.push([r.X[i], r.Y[i]]); uv.push(kv[j]); }
    }
    return [G, uv];
  }

  // ---------- small linear algebra ----------
  function linsolve(A, b) {   // Gaussian elimination with partial pivoting; A is n x n (array of rows), copied
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let piv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      if (Math.abs(M[piv][c]) < 1e-12) return null;
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let r = c + 1; r < n; r++) { const k = M[r][c] / M[c][c]; for (let q = c; q <= n; q++) M[r][q] -= k * M[c][q]; }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let q = r + 1; q < n; q++) s -= M[r][q] * x[q]; x[r] = s / M[r][r]; }
    return x;
  }
  function ransac(G, uv, th) {   // ground -> image homography RANSAC (the ground is a plane): inlier mask
    const n = G.length, best = { k: 0, m: new Uint8Array(n) };
    if (n < 8) return best.m;
    let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000);
    for (let it = 0; it < 600; it++) {
      const idx = new Set(); while (idx.size < 4) idx.add((rnd() * n) | 0);
      const A = [], b = [];
      for (const i of idx) {
        const [x, y] = G[i], [u, v] = uv[i];
        A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
        A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
      }
      const h = linsolve(A, b); if (!h) continue;
      const msk = new Uint8Array(n); let k = 0;
      for (let i = 0; i < n; i++) {
        const [x, y] = G[i], w = h[6] * x + h[7] * y + 1;
        const e = Math.hypot((h[0] * x + h[1] * y + h[2]) / w - uv[i][0], (h[3] * x + h[4] * y + h[5]) / w - uv[i][1]);
        if (e < th) { msk[i] = 1; k++; }
      }
      if (k > best.k) { best.k = k; best.m = msk; }
    }
    return best.m;
  }
  const unpack = (x, p0) => ({ ...p0, yaw: x[0], pitch: x[1], roll: x[2], f: Math.exp(x[3]), x: x[4], y: x[5], h: x[6] });
  function solve(p0, G, uv, W, H, sig) {   // robust LM over yaw,pitch,roll,log f,x,y,h; soft prior holds position/height
    let x = [p0.yaw, p0.pitch, p0.roll || 0, Math.log(p0.f), p0.x, p0.y, p0.h];
    const x0 = x.slice(), wp = [0, 0, 0, 0, 1 / sig[0], 1 / sig[0], 1 / sig[1]], n = G.length;
    const res = (x) => { const p = unpack(x, p0), r = new Float64Array(2 * n);
      for (let i = 0; i < n; i++) { const q = proj1(p, W, H, G[i][0], G[i][1]); r[i] = q ? q[0] - uv[i][0] : 200; r[n + i] = q ? q[1] - uv[i][1] : 200; } return r; };
    const cost = (r, s, x) => { let c = 0; for (const e of r) c += Math.min(1, s / (Math.abs(e) + 1e-9)) * e * e; for (let i = 0; i < 7; i++) c += (wp[i] * (x[i] - x0[i])) ** 2; return c; };
    let lam = 1e-2;
    for (let it = 0; it < 15; it++) {
      const r = res(x), sorted = Array.from(r, Math.abs).sort((a, b) => a - b), s = sorted[sorted.length >> 1] * 1.5 + 2;
      const wt = Array.from(r, (e) => Math.min(1, s / (Math.abs(e) + 1e-9)));
      const J = [];
      for (let k = 0; k < 7; k++) { const dx = x.slice(), h = k < 4 ? 1e-5 : 1e-3; dx[k] += h; const rk = res(dx); J.push(Array.from(rk, (v, i) => (v - r[i]) / h)); }
      const A = [...Array(7)].map(() => new Array(7).fill(0)), g = new Array(7).fill(0);
      for (let a = 0; a < 7; a++) {
        for (let b = a; b < 7; b++) { let s2 = 0; for (let i = 0; i < r.length; i++) s2 += J[a][i] * wt[i] * J[b][i]; A[a][b] = A[b][a] = s2; }
        let s3 = 0; for (let i = 0; i < r.length; i++) s3 += J[a][i] * wt[i] * r[i]; g[a] = s3;
        A[a][a] += wp[a] * wp[a]; g[a] += wp[a] * wp[a] * (x[a] - x0[a]);
      }
      const Ad = A.map((row, i) => row.map((v, j) => (i === j ? v + lam * (v + 1e-9) : v)));
      const step = linsolve(Ad, g.map((v) => -v)); if (!step) break;
      const xn = x.map((v, i) => v + step[i]);
      if (cost(res(xn), s, xn) < cost(r, s, x)) { x = xn; lam *= 0.3; } else lam *= 10;
      if (Math.max(...step.map(Math.abs)) < 1e-6) break;
    }
    return unpack(x, p0);
  }

  async function snap(m, p, log, prog) {
    const W = m.W * S, H = m.H * S;
    for (let k = 0; k < 4; k++) {
      prog && prog(`Snap: matching, round ${k + 1}...`);
      const r = render(m, p), [kv, ka] = await match(m, r.img);
      if (!kv.length) break;
      const [G, uv] = corr(m, r, kv, ka), inl = ransac(G, uv, k === 0 ? 8 : 5);
      const Gi = G.filter((_, i) => inl[i]), ui = uv.filter((_, i) => inl[i]);
      log.push(Gi.length);
      if (Gi.length < 12) break;
      const ps = solve({ ...p, f: p.f * S }, Gi, ui, W, H, [6, 2]), pn = { ...ps, f: ps.f / S };
      const done = Math.abs(pn.yaw - p.yaw) < 0.05 * D && Math.abs(pn.pitch - p.pitch) < 0.05 * D;
      p = pn; if (done) break;
    }
    return p;
  }
  async function coarse(m, p, prog) {   // fan of wide renders around the rough aim; keep the candidate with most inliers
    const W = m.W * S, H = m.H * S; let best = [0, p], j = 0;
    for (const dy of [-30, -20, -10, 0, 10, 20, 30]) for (const dp of [-5, 0, 5]) {
      prog && prog(`Snap: weak lock, searching wider (${++j}/21)...`);
      const q = { ...p, yaw: p.yaw + dy * D, pitch: p.pitch + dp * D, f: p.f * 0.7 }, r = render(m, q);
      if (r.cnt < 2000) continue;
      const [kv, ka] = await match(m, r.img); if (kv.length < 12) continue;
      const [G, uv] = corr(m, r, kv, ka), inl = ransac(G, uv, 8), Gi = G.filter((_, i) => inl[i]), ui = uv.filter((_, i) => inl[i]);
      if (Gi.length > best[0] && Gi.length >= 12) { const ps = solve({ ...q, f: q.f * S }, Gi, ui, W, H, [10, 3]); best = [Gi.length, { ...ps, f: ps.f / S }]; }
    }
    return best;
  }

  // ---------- inputs: same JSON as /snap ----------
  const unb64 = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  const loadImg = (src) => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error('bad image')); im.src = src; });
  async function prepare(req) {
    const W = +req.W, H = +req.H, fr = req.frames.map(unb64), med = new Uint8ClampedArray(W * H * 4), tmp = new Array(fr.length);
    for (let i = 0; i < W * H * 4; i++) {
      if ((i & 3) === 3) { med[i] = 255; continue; }
      for (let k = 0; k < fr.length; k++) tmp[k] = fr[k][i];
      const s = tmp.slice(0, fr.length).sort((a, b) => a - b), h = s.length >> 1;
      med[i] = s.length & 1 ? s[h] : (s[h - 1] + s[h]) / 2;
    }
    const c1 = document.createElement('canvas'); c1.width = W; c1.height = H; c1.getContext('2d').putImageData(new ImageData(med, W, H), 0, 0);
    const c2 = document.createElement('canvas'); c2.width = W * S; c2.height = H * S;
    const g2 = c2.getContext('2d'); g2.imageSmoothingEnabled = true; g2.imageSmoothingQuality = 'high'; g2.drawImage(c1, 0, 0, W * S, H * S);
    const vd = g2.getImageData(0, 0, W * S, H * S).data, vid = new Float32Array(W * S * H * S * 3);
    for (let i = 0, j = 0; i < vd.length; i += 4, j += 3) { vid[j] = vd[i] / 255; vid[j + 1] = vd[i + 1] / 255; vid[j + 2] = vd[i + 2] / 255; }
    const im = await loadImg(req.aerial), c3 = document.createElement('canvas'); c3.width = im.naturalWidth; c3.height = im.naturalHeight;
    const g3 = c3.getContext('2d'); g3.drawImage(im, 0, 0);
    return { W, H, top: +req.top || 0, aff: req.aff, aer: g3.getImageData(0, 0, c3.width, c3.height).data, aw: c3.width, ah: c3.height, vid };
  }

  async function run(req, prog) {
    await session(prog);
    const m = await prepare(req), t = performance.now(), p0 = {};
    for (const [k, v] of Object.entries(req.p)) if (typeof v === 'number') p0[k] = v;
    if (p0.roll == null) p0.roll = 0;
    let lg = [], p1 = await snap(m, p0, lg, prog), n1 = lg.length ? lg[lg.length - 1] : 0, cn = null;
    if (n1 < 40) {
      const [c, pc] = await coarse(m, p0, prog); cn = c;
      if (c >= 12) { const lg2 = [c], p2 = await snap(m, pc, lg2, prog); if (lg2[lg2.length - 1] > n1) { p1 = p2; n1 = lg2[lg2.length - 1]; lg = lg2; } }
    }
    return { ok: n1 >= 20, p: p1, inliers: n1, rounds: lg, coarse: cn, ms: Math.round(performance.now() - t), ep };
  }
  // ---------- re-aim from a reference picture (calbench/ENGINE.md L0) ----------
  // Same camera, same mount: a PTZ move only turns and zooms the camera, so every matched point's viewing ray from
  // the reference pose must land on its match in the new picture. Fit yaw/pitch/roll/zoom to those rays; position and
  // height are the reference's. Reference and live picture are analysis size (W x H RGBA) with their banner rows.
  // req: {W, H, ref: {rgba, top, p}, live: {rgba, top}}  ->  {ok, p, inliers, matches, rms (px), ms}
  const gray2 = (rgba, W, H) => {   // RGBA -> grey at S x size, [0, 1]
    const c1 = document.createElement('canvas'); c1.width = W; c1.height = H;
    c1.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), W, H), 0, 0);
    const c2 = document.createElement('canvas'); c2.width = W * S; c2.height = H * S;
    const g = c2.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(c1, 0, 0, W * S, H * S);
    const d = g.getImageData(0, 0, W * S, H * S).data, o = new Float32Array(W * S * H * S);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) o[j] = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 255;
    return o;
  };
  const basis = (p) => {
    const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
    return [[cp * cy, cp * sy, -sp], [sy, -cy, 0], [sp * cy, sp * sy, cp]];
  };
  function pixRay(p, W, H, u, v) {   // world direction of the ray through pixel (u, v) - same convention as render()
    const [d, r, up] = basis(p), cr = Math.cos(p.roll || 0), sr = Math.sin(p.roll || 0);
    const A = (u - W / 2) / p.f, B = -(v - H / 2) / p.f, a = cr * A - sr * B, b = sr * A + cr * B;
    return [d[0] + a * r[0] + b * up[0], d[1] + a * r[1] + b * up[1], d[2] + a * r[2] + b * up[2]];
  }
  function rayPix(p, W, H, q) {   // pixel where world direction q appears (proj1 for a direction)
    const [d, r, up] = basis(p), cr = Math.cos(p.roll || 0), sr = Math.sin(p.roll || 0);
    const z = q[0] * d[0] + q[1] * d[1] + q[2] * d[2], a = q[0] * r[0] + q[1] * r[1], b = q[0] * up[0] + q[1] * up[1] + q[2] * up[2];
    if (z < 1e-3) return null;
    return [W / 2 + (p.f * (cr * a + sr * b)) / z, H / 2 - (p.f * (-sr * a + cr * b)) / z];
  }
  function fitTurn(p0, rays, uv, W, H) {   // robust LM over yaw, pitch, roll, log f
    let x = [p0.yaw, p0.pitch, p0.roll || 0, Math.log(p0.f)];
    const n = rays.length, P = (x) => ({ ...p0, yaw: x[0], pitch: x[1], roll: x[2], f: Math.exp(x[3]) });
    const res = (x) => { const p = P(x), r = new Float64Array(2 * n);
      for (let i = 0; i < n; i++) { const q = rayPix(p, W, H, rays[i]); r[i] = q ? q[0] - uv[i][0] : 200; r[n + i] = q ? q[1] - uv[i][1] : 200; } return r; };
    const cost = (r) => { let c = 0; for (const e of r) c += Math.min(1, 3 / (Math.abs(e) + 1e-9)) * e * e; return c; };
    let lam = 1e-3, r = res(x);
    for (let it = 0; it < 40; it++) {
      const wt = Array.from(r, (e) => Math.min(1, 3 / (Math.abs(e) + 1e-9))), J = [];
      for (let k = 0; k < 4; k++) { const dx = x.slice(); dx[k] += 1e-6; const rk = res(dx); J.push(Array.from(rk, (v, i) => (v - r[i]) / 1e-6)); }
      const A = [...Array(4)].map(() => new Array(4).fill(0)), g = new Array(4).fill(0);
      for (let a = 0; a < 4; a++) { for (let b = a; b < 4; b++) { let s = 0; for (let i = 0; i < r.length; i++) s += J[a][i] * wt[i] * J[b][i]; A[a][b] = A[b][a] = s; }
        let s = 0; for (let i = 0; i < r.length; i++) s += J[a][i] * wt[i] * r[i]; g[a] = s; }
      const step = linsolve(A.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lam) + 1e-9 : v))), g.map((v) => -v)); if (!step) break;
      const xn = x.map((v, i) => v + step[i]), rn = res(xn);
      if (cost(rn) < cost(r)) { x = xn; r = rn; lam *= 0.3; } else lam *= 10;
      if (Math.max(...step.map(Math.abs)) < 1e-8) break;
    }
    const e = []; for (let i = 0; i < n; i++) e.push(Math.hypot(r[i], r[n + i]));
    return { p: P(x), e };
  }
  async function reloc(req, prog) {
    await session(prog);
    const t = performance.now(), W = req.W, H = req.H, n = W * S * H * S, inp = new Float32Array(2 * n);
    inp.set(gray2(req.ref.rgba, W, H), 0); inp.set(gray2(req.live.rgba, W, H), n);
    const o = await sess.run({ images: new ort.Tensor('float32', inp, [2, 1, H * S, W * S]) });
    const K = o.keypoints.data, Mm = o.matches.data, nk = o.keypoints.dims[1], a = [], b = [];
    for (let j = 0; j < Mm.length; j += 3) {
      if (Number(Mm[j]) !== 0) continue;
      const i1 = Number(Mm[j + 1]), i2 = Number(Mm[j + 2]);
      const pa = [Number(K[i1 * 2]) / S, Number(K[i1 * 2 + 1]) / S], pb = [Number(K[(nk + i2) * 2]) / S, Number(K[(nk + i2) * 2 + 1]) / S];
      if (pa[1] >= (req.ref.top || 0) + 2 && pb[1] >= (req.live.top || 0) + 2) { a.push(pa); b.push(pb); }   // never the banner text
    }
    const out = { ok: false, inliers: 0, matches: a.length, ms: 0, ep };
    if (a.length < 15) return { ...out, ms: Math.round(performance.now() - t), why: 'too few matches' };
    const m = ransac(a, b, 2.5), ai = a.filter((_, i) => m[i]), bi = b.filter((_, i) => m[i]);   // picture -> picture homography
    if (ai.length < 15) return { ...out, inliers: ai.length, ms: Math.round(performance.now() - t), why: 'matches disagree' };
    const p0 = req.ref.p, rays = ai.map(([u, v]) => pixRay(p0, W, H, u, v));
    let f = fitTurn(p0, rays, bi, W, H);
    const keep = f.e.map((e) => e < 2.5), k2 = keep.filter(Boolean).length;   // refit on the points the turn model explains
    if (k2 >= 15 && k2 < rays.length) f = fitTurn(f.p, rays.filter((_, i) => keep[i]), bi.filter((_, i) => keep[i]), W, H);
    const es = f.e.slice().sort((x, y) => x - y), inl = f.e.filter((e) => e < 2.5).length;
    const rms = Math.sqrt(es.slice(0, inl).reduce((s, e) => s + e * e, 0) / Math.max(1, inl)), zoom = f.p.f / p0.f;
    const ok = inl >= 15 && inl >= 0.5 * ai.length && rms < 1.5 && zoom > 0.25 && zoom < 6;
    return { ok, p: f.p, inliers: inl, matches: a.length, rms, zoom, ms: Math.round(performance.now() - t), ep };
  }
  window.T98Snap = { run, reloc };
})();
