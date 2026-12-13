// Traffic98 live demand: the traffic cameras set how busy each road is; the sim makes its own cars.
// Nothing seen on video is copied into the sim (that is the camera twin, Start twin in the camera window). Instead:
// 1. Watch. Every lined-up camera that is streaming (background fleet + the open window's camera when no twin runs)
//    takes turns: ~8 s of the car detector on its live picture. Each detection's ground point is put on the road
//    stretch it sits on (direction by side of the road, right-hand traffic); per stretch that gives a density
//    (cars per metre seen) and, from frame-to-frame matches, a speed. Kept as a ~3 min running average.
//    Only the part of the picture where a car is >= ~14 px long counts (far cars are missed by the detector).
// 2. Compare. Once a second (sim time) the sim's own cars on the same stretches are counted the same way, and
//    tallied by where they came from (osm.js tags every car with its source: a map-edge entry or an inside road).
// 3. Steer. Every minute, ratio r = camera density / sim density per stretch:
//    - area level G (all sources) moves toward the length-weighted mean ratio over every watched stretch
//      (so roads no camera sees follow the cameras too: a quiet night drops the whole map);
//    - each source feeding a watched stretch gets its own multiplier toward what is left of that stretch's ratio,
//      weighted by its share of the stretch's sim cars (more cars from entry X on that road -> X takes more of the fix).
//    Small damped steps (the effect shows up a minute or two later, when spawned cars reach the camera).
// The sim keeps its own drivers, routes and signals; only how many cars enter where is steered.
// Uses the page's globals: map, A, S, $, FLEET, tw, TW, vidOf, getModel, detect, VEH, applyH, edgePoint, trimRect,
// inPoly, laneKey, LANE_WIDTH, camInArea, osmLonLat, simSpeed, running.

const LIVE = {
  on: localStorage.getItem('liveDemand') !== '0',
  S: null, obs: new Map(),   // 'cam|edge' -> watched stretch
  geo: new WeakMap(),        // camera state -> { key, list: visible stretches }
  G: 1, m: new Map(),        // area level, per-source multipliers (log kept in m)
  busy: false, simT: 0, ctlT: 0, realTimeSet: false, last: '',
  TAU_CAM: 120, TAU_SIM: 60,    // running-average time constants, s
  CTL_DT: 60,                   // s between steering steps: longer than it takes a new car to reach a camera
  DET_EFF: 0.85,                // share of the cars in the counted band the detector finds. UNVERIFIED guess
  GAIN_G: 0.3, GAIN_L: 0.3,     // per step, on log ratios
};

// ---------- 1. what part of which roads a camera sees ----------
function liveGeom(s) {
  if (!s.view || !s.fit || !s.camP || !S || !A || !A.proj) return null;
  const key = [S.net, A.proj, s.view.Hi, s.trim && JSON.stringify(s.trim)];
  const old = LIVE.geo.get(s);
  if (old && old.key.every((k, i) => k === key[i])) return old;
  const V = s.view, Hi = V.Hi, cx = s.camP.x, cy = s.camP.y, tr = trimRect(s), STEP = 2, list = [];
  const px = (x, y) => { const q = applyH(Hi, x, y); return q.w > 0 ? q : null; };
  for (const e of S.net.list) {
    if (!e.pts.some(([x, y]) => Math.hypot(x - cx, y - cy) < 400)) continue;
    const pts = [];
    for (let sv = 0; sv <= e.len; sv += STEP) {
      const p = edgePoint(e, sv);
      if (Math.hypot(p.x - cx, p.y - cy) > 300) continue;
      const a = px(p.x, p.y);
      if (!a || a.x < 0 || a.x >= V.W || a.y < V.cut + 4 || a.y >= V.H) continue;
      if (tr && !inPoly(tr.P, p.x, p.y)) continue;
      // a car here must be big enough in the picture to be found: project 4.5 m along the road
      const b = px(p.x + 4.5 * Math.cos(p.th), p.y + 4.5 * Math.sin(p.th));
      if (!b || Math.hypot(b.x - a.x, b.y - a.y) < 14 * (V.W / 704)) continue;
      pts.push({ s: sv, x: p.x, y: p.y, th: p.th });
    }
    if (pts.length * STEP < 15) continue;   // under 15 m of road seen: too little to count on
    list.push({ e: e.id, nl: e.nl || 1, two: /[fr]$/.test(e.id) && !!S.net.edges[e.id.slice(0, -1) + (e.id.endsWith('f') ? 'r' : 'f')],
      s0: pts[0].s, s1: pts[pts.length - 1].s, len: pts.length * STEP, pts });
  }
  const g = { key, list };
  LIVE.geo.set(s, g);
  return g;
}
// ground point -> { st (stretch), s along the road } or null
function liveSnap(G, x, y) {
  let best = null;
  for (const st of G.list) {
    const half = (st.nl * LANE_WIDTH) / 2 + 2.5;
    for (const p of st.pts) {
      const dx = x - p.x, dy = y - p.y, d = Math.hypot(dx, dy);
      if (d > (st.two ? st.nl * LANE_WIDTH + 2.5 : half) || (best && d >= best.d)) continue;
      const lat = dx * Math.sin(p.th) - dy * Math.cos(p.th);   // + = right of the road's direction
      if (st.two ? lat < -1 : Math.abs(lat) > half) continue;   // two-way: cars drive on the right
      best = { st, s: p.s, d };
    }
  }
  return best;
}

// ---------- 1b. sample one camera for ~8 s ----------
async function liveSample(s) {
  const v = vidOf(s), G = liveGeom(s);
  if (!v || !G || !G.list.length) return 0;
  await getModel();
  const counts = new Map(G.list.map((st) => [st.e, { n: 0, sp: [] }])), kx = s.view.W / v.videoWidth;
  let frames = 0, prev = null, prevT = 0;
  const t0 = performance.now();
  // watching a signal's approaches: look longer, so the light timing (livesignal.js) gets whole cycles, not
  // 8 s snippets that alias. Once that light's timing is found, back to short looks.
  const apps = typeof sigApproaches === 'function' && SIG.on ? sigApproaches(S.net, S.p, G.list) : [];
  const long = apps.some((a) => !SIG.fits.has(a.j) || sigNow() - SIG.fits.get(a.j).tFit > 600);
  const dur = apps.length ? (long ? 30000 : 15000) : 8000;
  while (performance.now() - t0 < dur) {
    const f0 = performance.now();
    if (v.readyState < 2 || v.paused || !LIVE.on || (s.ptz && (s.ptz.moving || s.ptz.held)) || S !== LIVE.S) break;
    let preds = [];
    try { preds = await detect(v, 40, 0.3); } catch (err) { console.error(err); break; }
    const t = performance.now() / 1000, cur = [];
    for (const q of preds) {
      if (!VEH.has(q.class)) continue;
      const [bx, by, bw, bh] = q.bbox;
      if (bh * kx > s.view.H * 0.6) continue;
      const g = applyH(s.fit.H, (bx + bw / 2) * kx, (by + bh * 0.85) * kx);
      if (g.w <= 0) continue;
      const hit = liveSnap(G, g.x, g.y);
      if (!hit) continue;
      counts.get(hit.st.e).n++;
      cur.push({ e: hit.st.e, s: hit.s });
    }
    if (prev && t - prevT < 1.5) {   // speed: nearest car on the same stretch in the last frame, moving forward
      const dt = t - prevT;
      for (const c of cur) {
        let ds = null;
        for (const p of prev) if (p.e === c.e) { const d = c.s - p.s; if (d > -1 && d < 45 * dt && (ds === null || Math.abs(d) < Math.abs(ds))) ds = d; }
        if (ds !== null) { c.v = Math.max(0, ds) / dt; counts.get(c.e).sp.push(c.v); }
      }
    }
    if (apps.length && prev && t - prevT < 1.5) sigFrame(apps, cur, sigNow(), s.cam.name);
    prev = cur; prevT = t; frames++;
    await new Promise((ok) => setTimeout(ok, Math.max(0, 330 - (performance.now() - f0))));
  }
  if (frames < 8) return 0;
  const now = performance.now() / 1000;
  for (const st of G.list) {
    const c = counts.get(st.e), k = c.n / frames / LIVE.DET_EFF / st.len;   // cars per metre, all lanes
    const key = s.cam.name + '|' + st.e;
    let o = LIVE.obs.get(key);
    if (!o) LIVE.obs.set(key, o = { cam: s.cam.name, e: st.e, s0: st.s0, s1: st.s1, len: st.len, kC: k, vC: null, nB: 0, tC: now, kS: null, vS: null, tS0: S.t, src: new Map() });
    else {
      const a = 1 - Math.exp(-(now - o.tC) / LIVE.TAU_CAM);
      o.kC += Math.max(a, 0.2) * (k - o.kC); o.s0 = st.s0; o.s1 = st.s1; o.len = st.len;
    }
    if (c.sp.length >= 4) { const sp = c.sp.sort((p, q) => p - q), med = sp[sp.length >> 1]; o.vC = o.vC === null ? med : o.vC + 0.3 * (med - o.vC); }
    o.nB++; o.tC = now;
  }
  return frames;
}
function liveCands() {
  const out = [];
  if (typeof FLEET !== 'undefined') for (const s of FLEET.cams.values())
    if (s.cam && s.camP && !s.inWin && !(typeof sameCam === 'function' && sameCam(s)) && camInArea(s.cam)) out.push(s);
  if (tw.cam && tw.camP && !TW && camInArea(tw.cam)) out.push(tw);   // the twin already puts that camera's real cars in
  return out.filter((s) => { if (camOff(s)) return false; const v = vidOf(s); return v && v.readyState >= 2 && !v.paused && !(s.ptz && (s.ptz.moving || s.ptz.held)); });
}
async function liveNext() {
  if (!LIVE.on || LIVE.busy || !S || document.hidden || (typeof FLEET !== 'undefined' && FLEET.aligning)) return;
  if (LIVE.S !== S) liveReset();
  for (const [k, o] of LIVE.obs) if (localStorage.getItem('camOp:' + o.cam) === '0') LIVE.obs.delete(k);   // camera switched off: forget its counts
  const c = liveCands().sort((a, b) => (a.liveT || 0) - (b.liveT || 0))[0];
  if (!c) return;
  LIVE.busy = true; c.liveT = Date.now();
  try { await liveSample(c); } catch (err) { console.error(err); }
  LIVE.busy = false;
  if (LIVE.obs.size && !LIVE.realTimeSet) {   // live counts only mean something at real time
    LIVE.realTimeSet = true;
    if (simSpeed !== 1) { simSpeed = 1; $('speed').value = '1'; if ($('speed').onchange) $('speed').onchange(); }
  }
  liveShow();
}

// ---------- 2. the sim's own count on the same stretches (called every sim step) ----------
function liveStep() {
  if (!LIVE.on || !S || LIVE.S !== S || !LIVE.obs.size || S.t - LIVE.simT < 1) return;
  const dt = S.t - LIVE.simT; LIVE.simT = S.t;
  const a = 1 - Math.exp(-dt / LIVE.TAU_SIM);
  for (const o of LIVE.obs.values()) {
    const e = S.net.edges[o.e];
    if (!e) continue;
    let n = 0, vs = 0; const here = new Map();
    for (let l = 0; l < (e.nl || 1); l++) for (const c of S.on[laneKey(o.e, l)] || []) {
      if (c.s < o.s0 || c.s > o.s1 || c.ext) continue;
      n++; vs += c.v; if (c.src) here.set(c.src, (here.get(c.src) || 0) + 1);
    }
    const k = n / o.len;
    if (o.kS === null) { o.kS = k; o.vS = n ? vs / n : null; }
    else { o.kS += a * (k - o.kS); if (n) o.vS = o.vS === null ? vs / n : o.vS + a * (vs / n - o.vS); }
    for (const [src, w] of o.src) { const nw = w * (1 - a); if (nw < 1e-3) o.src.delete(src); else o.src.set(src, nw); }
    for (const [src, cnt] of here) o.src.set(src, (o.src.get(src) || 0) + a * cnt);
  }
  if (S.t - LIVE.ctlT >= LIVE.CTL_DT) { LIVE.ctlT = S.t; liveControl(); }
}

// ---------- 3. steer the sources ----------
const LIVE_LIM = { G: [0.1, 4], m: [0.25, 4] };
function liveRatio(o) {   // camera / sim density, null until both sides have settled a bit
  if (o.kS === null || o.nB < 1 || S.t - o.tS0 < 30 || performance.now() / 1000 - o.tC > 600) return null;
  const eps = 0.5 / o.len;   // half a car on the stretch: keeps empty roads from blowing up the ratio
  return Math.min(3, Math.max(1 / 3, (o.kC + eps) / (o.kS + eps)));
}
function liveControl() {
  const rs = [];
  for (const o of LIVE.obs.values()) { const r = liveRatio(o); if (r !== null) rs.push({ o, lr: Math.log(r), w: o.len * Math.min(1, o.nB / 3) * (o.wK || 1) }); }
  if (!rs.length) return;
  const W = rs.reduce((a, b) => a + b.w, 0), mean = rs.reduce((a, b) => a + b.w * b.lr, 0) / W;
  if (Math.abs(mean) > 0.05) LIVE.G = Math.min(LIVE_LIM.G[1], Math.max(LIVE_LIM.G[0], LIVE.G * Math.exp(LIVE.GAIN_G * mean)));
  // per source: share-weighted residual of the stretches it feeds
  const num = new Map(), den = new Map();
  for (const { o, lr, w } of rs) {
    const tot = [...o.src.values()].reduce((a, b) => a + b, 0);
    if (tot < 0.5) continue;
    for (const [src, cnt] of o.src) { const sh = (cnt / tot) * w; num.set(src, (num.get(src) || 0) + sh * (lr - mean)); den.set(src, (den.get(src) || 0) + sh); }
  }
  for (const [src, lm] of LIVE.m) LIVE.m.set(src, lm * 0.97);   // pull back toward 1: forgets sources no camera sees any more, and keeps G and the sources from drifting against each other (only G x m matters)
  for (const [src, n] of num) {
    const d = num.get(src) / den.get(src), lm = (LIVE.m.get(src) || 0) + LIVE.GAIN_L * d;
    LIVE.m.set(src, Math.min(Math.log(LIVE_LIM.m[1]), Math.max(Math.log(LIVE_LIM.m[0]), lm)));
  }
  liveApply();
}
function liveApply() {   // multipliers -> the spawn weights osm.js reads (S.live)
  if (!S || !S.entries) return;
  const mul = (k) => Math.exp(LIVE.m.get(k) || 0);
  const ew = S.entries.map((en) => en.w * mul('E:' + en.id)), eB = S.entries.reduce((a, b) => a + b.w, 0);
  const L = { G: LIVE.G, ew, eK: eB ? ew.reduce((a, b) => a + b, 0) / eB : 1 };
  if (S.inner && S.inner.length) {
    L.iw = S.inner.map((q) => q.w * mul('I:' + q.id)); L.iwSum = L.iw.reduce((a, b) => a + b, 0); L.iK = S.innerW ? L.iwSum / S.innerW : 1;
  }
  S.live = L;
}
function liveReset() {
  LIVE.S = S; LIVE.obs.clear(); LIVE.m.clear(); LIVE.simT = S ? S.t : 0; LIVE.ctlT = LIVE.simT;
  if (S) S.live = null;   // area level G is kept: it is about the time of day, not this map
  if (S && LIVE.on) { S.live = { G: LIVE.G }; liveApply(); }
}

// ---------- show it: watched stretches on the map + a status line ----------
function liveShow() {
  if (!map.getSource('liveObs')) return;
  const feats = [];
  let ok = 0, n = 0;
  if (LIVE.on && S && LIVE.S === S) for (const o of LIVE.obs.values()) {
    const e = S.net.edges[o.e];
    if (!e) continue;
    const r = liveRatio(o), pts = [];
    for (let sv = o.s0; sv <= o.s1 + 0.01; sv += Math.max(2, (o.s1 - o.s0) / 30)) {
      const p = edgePoint(e, sv), off = (e.nl || 1) * LANE_WIDTH * 0.5 * (/[fr]$/.test(o.e) ? 1 : 0);   // draw on its own side
      pts.push(osmLonLat(A.proj, p.x + off * Math.sin(p.th), p.y - off * Math.cos(p.th)));
    }
    if (r !== null) { n++; if (Math.abs(Math.log(r)) < Math.log(1.25)) ok++; }
    feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts },
      properties: { c: r === null ? '#808080' : r > 1.25 ? '#0050ff' : r < 0.8 ? '#ff2020' : '#00c040' } });
  }
  map.getSource('liveObs').setData({ type: 'FeatureCollection', features: feats });
  const el = $('liveStat');
  if (!el) return;
  if (!LIVE.on) { el.textContent = ''; return; }
  const pct = Math.round(LIVE.G * 100);
  const nSen = [...LIVE.obs.keys()].filter((k) => k.startsWith('vds:')).length, nCam = LIVE.obs.size - nSen;
  const fz = typeof fuseStatus === 'function' ? fuseStatus() : '';
  el.textContent = !LIVE.obs.size ? '    Live traffic: waiting for a lined-up camera or road sensor in the simulated area.' + fz
    : `    Live traffic: ${nCam} road stretches watched by camera, ${nSen} by road sensor, ${n ? `${ok} of ${n} matched within 25%` : 'settling'}. ` +
      `Area traffic ${pct}% of the model's guess` + (LIVE.busy ? ' (sampling a camera...)' : '.') + fz + sigStatus();
}
mapReady.then(() => {
  const add = () => {
    if (map.getSource('liveObs')) return;
    map.addSource('liveObs', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'liveObs', type: 'line', source: 'liveObs', layout: { 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 3, 18, 9], 'line-opacity': 0.55 } });
  };
  try { add(); } catch (err) { map.once('idle', add); }
});
$('liveOn').checked = LIVE.on;
$('liveOn').onchange = () => {
  LIVE.on = $('liveOn').checked; localStorage.setItem('liveDemand', LIVE.on ? '1' : '0');
  if (!LIVE.on && S) S.live = null; else if (S) { liveReset(); }
  liveShow();
};
setInterval(() => {
  liveNext();
  SIG.on = LIVE.on;
  if (LIVE.on && S && A) sigTick(S, (j) => A.edits.some((x) => x.op === 'signal' && x.node === j));
  liveShow();
}, 2000);
function sigStatus() {   // lights timed from a camera in this map
  if (!S || !SIG.fits.size) return SIG.obs.size ? ` Reading ${SIG.obs.size} traffic light${SIG.obs.size > 1 ? 's' : ''} from camera...` : '';
  let n = 0; for (const j of SIG.fits.keys()) if (S.net.signals[j] && S.net.signals[j].fromCam) n++;
  const w = [...SIG.obs.keys()].filter((j) => !SIG.fits.has(j)).length;
  return (n ? ` ${n} traffic light${n > 1 ? 's' : ''} timed from camera.` : '') + (w ? ` Reading ${w} more...` : '');
}
window.liveStep = liveStep;
