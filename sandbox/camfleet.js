// camfleet.js - street cameras worked on in the background (design 11m), with a stream governor
// Zoomed in on a small area (zoom >= 14), every live-video camera in view gets a hidden video: details fetched, stream
// attached, saved calibration loaded, aerial-photo paint prepared. Opening one is then instant. A camera with no calibration
// lines itself up in the background from the road paint vs the aerial photo (fleetAlign, one camera at a time); the
// user opens a camera only to fix one that came out off (Adjust view...) or that could not line itself up.
// "Zoomed in" = the Auto-load distance in the main window (map.html autoOn), or zoom >= 14 when that is Off.
// "Project all cams in view" lays every calibrated one on the map at once.
//
// Governor: decoding video is the expensive part, so only cameras the user can SEE are allowed to stream.
//   live    - projected on the map, on screen, nearest the middle first; at most FLEET.live of them. That number
//             adapts: it drops while the page runs under ~25 fps and climbs back while it has headroom.
//   peek    - projected and on screen but past the live limit: streams a few seconds every FLEET.PEEK so its
//             picture stays fresh (a slow slideshow instead of a frozen frame).
//   paused  - everything else (off screen, not projected, open in the camera window, tab hidden): download and
//             decode stopped, last frame kept, its map texture no longer re-uploaded each frame.
// New streams are attached a few per second so a big area doesn't open 40 connections at once.
// Uses twinui.js (camera state functions) and map.html's globals (map, CAMS, CAMV, A, $).
const FLEET = {
  ZOOM: 14,           // closer than this = "a small area"
  MAX: 48,            // cameras attached at most (Chrome caps media players per page around 75)
  LIVE_MIN: 2, LIVE_MAX: 40,
  live: 10,           // current live limit (adaptive)
  PEEKS: 2,           // live slots kept for peeking
  PEEK: 15e3,         // a paused on-screen camera gets fresh video this often...
  PEEK_LEN: 4e3,      // ...for this long
  FPS: 12,            // map pictures of fleet cameras refresh at most this often
  DRAW_MS: 6,         // time per animation frame spent warping fleet pictures
  ATTACH: 3,          // new streams started per second
  KEEP: 30e3,         // a camera that leaves the view is kept this long (panning back and forth)
  // drive mode (a phone): every attached camera holds a video decoder and its buffers, and iPhone Safari has no
  // performance.memory for the heap check in fleetAdapt. Up to 48 attached / 40 live (plus 30 s of cameras already
  // driven past) ran the tab out of memory mid-drive. Driving keeps a handful and lets passed ones go fast.
  DRIVE_MAX: 6, DRIVE_LIVE: 3, DRIVE_KEEP: 5e3,
  OVERLAP: 0.2,       // two ground pictures sharing more than this much: only the more relevant one is drawn
  cams: new Map(),    // camera index -> state
  info: new Map(),    // camera index -> details from /cam (cached for the session)
  perf: { ema: 16, last: 0, adjT: 0, rr: 0 },
};
const fleetAll = () => $('vProjAll').checked;
const sameCam = (s) => tw.cam && tw.cam.name === s.cam.name;

async function fleetInfo(i) {
  if (FLEET.info.has(i)) return FLEET.info.get(i);
  const r = await fetch(`cam?v=${CAMV}&i=${i}`);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const c = await r.json(), o = { name: c.n || c.src + ' camera', streamUrl: c.v, lon: c.lo, lat: c.la };
  FLEET.info.set(i, o);
  return o;
}
function fleetVideo(s) {   // hidden, muted, on-screen (Chrome stops decoding video that is display:none)
  let box = $('fleetBox');
  if (!box) { box = document.createElement('div'); box.id = 'fleetBox'; box.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;overflow:hidden;opacity:0.01;pointer-events:none;z-index:-1'; document.body.appendChild(box); }
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.autoplay = true; v.width = v.height = 2;
  box.appendChild(v); s.v = v; s.live = true; s.attachT = Date.now();
  const url = s.cam.streamUrl;
  if (/\.m3u8/.test(url) && window.Hls && Hls.isSupported()) {
    // small buffers (a map picture needs no more than a few seconds), catch up to the live edge after a pause
    s.hls = new Hls({ maxBufferLength: 4, maxMaxBufferLength: 8, backBufferLength: 0, liveSyncDurationCount: 2,
      liveMaxLatencyDurationCount: 6, enableWorker: true });
    let tries = 0;
    s.hls.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR && tries++ < 1) return s.hls.recoverMediaError();
      s.broken = d.details; fleetDrop(s.i);
    });
    s.hls.loadSource(url); s.hls.attachMedia(v);
  } else v.src = url;
  v.play().catch(() => {});
}
function fleetSetLive(s, on) {   // start / stop one camera's download + decode (keeps the last frame)
  if (!s.v || s.live === on) return;
  s.live = on;
  if (on) {
    if (s.hls) s.hls.startLoad(-1);
    s.v.play().catch(() => {});
    s.resumeT = Date.now();   // the PTZ watch waits a moment: the jump back to the live edge is not a camera move
    if (s.ptz) s.ptz.first = null;
    const src = map.getSource(s.layer); if (src && src.play) src.play();
  } else {
    if (s.hls) s.hls.stopLoad();
    s.v.pause();
    s.pausedT = Date.now();   // its map texture is frozen once the last frame has been drawn (fleetGovern)
  }
}
function fleetLoad(s) {   // saved calibration -> ground picture (if shown) + prepared paint; none -> wait for the user
  const saved = JSON.parse(localStorage.getItem('twin:' + s.cam.name) || 'null');
  s.savedAt = localStorage.getItem('twin:' + s.cam.name);
  if (saved && saved.cam) {
    const go = () => { if (!FLEET.cams.has(s.i)) return; s.ptz = newPtz(); loadCamModel(saved, s); groundFor(s.cam, s.camP).catch(() => {}); };
    if (s.v.videoWidth) go(); else s.v.addEventListener('loadedmetadata', go, { once: true });
  } else if (!saved) {   // not lined up yet: shown dimmed at once where its road says it looks (campose.js), until aligned
    const go = () => { if (FLEET.cams.get(s.i) === s && !s.camP && !s.estP) estimateCam(s, s.v.videoWidth, s.v.videoHeight); };
    if (s.v.videoWidth) go(); else s.v.addEventListener('loadedmetadata', go, { once: true });
  }
}
// Background auto-align: the same road-paint match the camera window runs on open (twinui.js autoChain step 1),
// on the fleet camera's own hidden video. Needs the camera inside the simulated area (auto-load brings it there).
// A confident fit (>= 45% of the paint lining up) is saved as that camera's calibration and shown on the map;
// otherwise the camera is left for the user (opening it runs the full chain, traffic-watch fallback included).
async function fleetAlign(s) {
  FLEET.aligning = s; s.alignTried = true; s.darkT = 0; s.msg = 'lining up';
  const c = s.cam, done = (msg) => { s.msg = msg; if (FLEET.aligning === s) FLEET.aligning = null; fleetStat(); };
  const alive = () => FLEET.cams.get(s.i) === s && !s.inWin && !sameCam(s) && camInArea(c);
  try {
    const g = toXYp(c.lon, c.lat), proj0 = A.proj;
    if (!A.net.list.some((e) => e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < LC.R))) return done('no roads near it');
    const frames = [];
    for (let k = 0; k < 5 && alive(); k++) { const f = grabFrame(s); if (f && (!frames.length || f.W === frames[0].W)) frames.push(f); await new Promise((ok) => setTimeout(ok, 600)); }
    if (!frames.length) return done('no picture');
    const fr = frames[0], n = fr.W * fr.H * 4, u = new Uint8ClampedArray(n);   // brightest-ever union (night: paint the beams swept)
    for (const f of frames) for (let i = 0; i < n; i++) u[i] = Math.max(u[i], f.rgba[i]);
    const frC = { ...fr, rgba: u }, D = Math.PI / 180, f0 = fr.W / 2 / Math.tan(22.5 * D);
    const night = lowLight(c, frC);   // night: road directions only, shown dimmed, nothing saved; tried again by day
    const G = await groundFor(c, g);
    // the headings along its roads first (campose.js); the blind circle only if they don't line up
    const guided = await aimGuided(G, frC, c, g, null, night ? 1.15 : null);   // night: keep the zoom near the road default
    if (night) {
      if (!alive() || A.proj !== proj0) { s.alignTried = false; return done(''); }
      if (guided && guided.r.fit >= 0.45 && !s.camP && !acrossRoad(guided.r.p.yaw, s)) setEstimate(scaleCam(guided.r.p, 1 / fr.k), Math.round(fr.W / fr.k), Math.round(fr.H / fr.k), s, true);
      s.darkT = Date.now(); return done('dark - lines up by day');
    }
    let best = guided && guided.r ? guided : null;
    if (!guided || guided.r.fit < 0.45) for (const h of [s.estP && s.estP.h > 14 ? 15 : 10]) {   // one mast height (speed)
      if (!alive() || A.proj !== proj0) { s.alignTried = false; return done(''); }   // area changed under it: try again later
      const r = await aimSplit(G, frC, { x: g.x, y: g.y, h, yaw: 0, pitch: Math.atan2(h, 60), f: f0, roll: 0 }, { lock: true, pitchSpan: 15, zoomSpan: 2 });
      if (r.ok && r.r && (!best || r.r.fit > best.r.fit)) best = r;
    }
    if (!alive() || A.proj !== proj0) { s.alignTried = false; return done(''); }
    if (localStorage.getItem('twin:' + c.name)) return done('');   // calibrated meanwhile (window): don't overwrite
    best = alongRoad(best, (guided && guided.all) || [], s);   // never across its highway (twinui.js acrossRoad)
    if (!best || !best.r || best.r.fit < 0.45) {   // keep the road-guided aim as a better rough placement if it found some paint
      if (guided && guided.r.fit >= 0.25 && !s.camP && !acrossRoad(guided.r.p.yaw, s)) setEstimate(scaleCam(guided.r.p, 1 / fr.k), Math.round(fr.W / fr.k), Math.round(fr.H / fr.k), s, true);
      return done('could not line up - open it to calibrate');
    }
    const p = scaleCam(best.r.p, 1 / fr.k);
    s.pins = []; s.autoP = p; s.views = []; s.vi = -1; s.ptz = newPtz();
    setCamModel(p, Math.round(fr.W / fr.k), Math.round(fr.H / fr.k), true, s);
    pinView(thumbOf(fr.rgba, fr.W, fr.H, fr.top), s);
    s.savedAt = localStorage.getItem('twin:' + c.name);
    done(`lined up ${Math.round(best.r.fit * 100)}%`);
  } catch (err) { console.error(err); done('aerial photo did not load'); }
}
function fleetAlignNext() {   // one at a time, nearest the middle of the screen first, only cameras in view
  if (FLEET.aligning || !A || !A.net || document.hidden || driveOn()) return;   // drive mode: no auto-align
  const s = [...FLEET.cams.values()].filter((q) => q.cam && q.v && q.v.readyState >= 2 && !q.camP && (!q.alignTried || (q.darkT && !lowLight(q.cam))) && !q.inWin && !sameCam(q) && !camOff(q) &&
    !localStorage.getItem('twin:' + q.cam.name) && camInArea(q.cam) && fleetOnScreen(q)).sort((a, b) => a.rank - b.rank)[0];
  if (s) fleetAlign(s);
}
function fleetDrop(i) {
  const s = FLEET.cams.get(i); if (!s) return;
  FLEET.cams.delete(i);
  s.show = false; buildProj(s);
  if (s.hls) s.hls.destroy();
  if (s.v) { s.v.removeAttribute('src'); s.v.load(); s.v.remove(); }
}
function fleetPick() {   // which cameras should be attached now (nearest the middle of the screen first)
  if (!CAMS || !$('vCams').checked || (AUTO.km ? !autoOn() : map.getZoom() < FLEET.ZOOM)) return [];
  const b = map.getBounds(), c = map.getCenter(), k = Math.cos((c.lat * Math.PI) / 180), out = [];
  CAMS.forEach(([lo, la, kind], i) => {
    if (kind === 2 && lo >= b.getWest() && lo <= b.getEast() && la >= b.getSouth() && la <= b.getNorth()) out.push([((lo - c.lng) * k) ** 2 + (la - c.lat) ** 2, i]);
  });
  return out.sort((a, b2) => a[0] - b2[0]).slice(0, driveOn() ? FLEET.DRIVE_MAX : FLEET.MAX).map((x) => x[1]);
}
async function fleetUpdate() {   // after a pan/zoom: register new cameras (attached later, a few per second), age out old
  const want = fleetPick(), now = Date.now();
  want.forEach((i, rank) => {
    const s = FLEET.cams.get(i);
    if (s) { s.seen = now; s.rank = rank; return; }
    FLEET.cams.set(i, { i, rank, seen: now, views: [], vi: -1, ptz: newPtz(), pins: [], layer: 'fleet' + i, show: false, msg: '', pending: true });
  });
  const keep = driveOn() ? FLEET.DRIVE_KEEP : FLEET.KEEP;
  for (const [i, s] of FLEET.cams) if (!want.includes(i) && now - s.seen > keep) fleetDrop(i);
  fleetStat();
}
async function fleetAttach(s) {
  s.pending = false;
  try { s.cam = await fleetInfo(s.i); } catch (err) { FLEET.cams.delete(s.i); return; }
  if (FLEET.cams.get(s.i) !== s || !s.cam.streamUrl) { FLEET.cams.delete(s.i); return; }
  fleetVideo(s);
  if (A) fleetLoad(s); else s.needLoad = true;
}
function fleetOnScreen(s) {   // is any of the camera's ground picture (or the camera itself) inside the view?
  const b = map.getBounds(), src = s.proj && map.getSource(s.layer);
  const pts = src && src.coordinates ? src.coordinates : [[s.cam.lon, s.cam.lat]];
  const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0]));
  const y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
  return x1 >= b.getWest() && x0 <= b.getEast() && y1 >= b.getSouth() && y0 <= b.getNorth();
}
function fleetGovern() {   // decide live / peek / paused for every attached camera
  const now = Date.now(), c = map.project(map.getCenter());
  const all = [...FLEET.cams.values()].filter((s) => s.v && s.cam);
  const hidden = document.hidden;
  // candidates: projected (or held off the map while a PTZ move is re-aimed - it needs video to find its view
  // again), on screen, not the window's camera
  const cand = hidden ? [] : all.filter((s) => (s.show || (fleetAll() && s.camP && s.ptz.held && !camOff(s)) || FLEET.aligning === s) && !s.inWin && fleetOnScreen(s));
  cand.forEach((s) => { const p = map.project([s.cam.lon, s.cam.lat]); s.dist = Math.hypot(p.x - c.x, p.y - c.y); });
  cand.sort((a, b) => !!a.estP - !!b.estP || a.dist - b.dist);   // lined-up cameras keep the live slots; road estimates take turns
  const lim = driveOn() ? Math.min(FLEET.live, FLEET.DRIVE_LIVE) : FLEET.live;
  const fixed = cand.length > lim ? Math.max(1, lim - FLEET.PEEKS) : cand.length;
  const want = new Set(cand.slice(0, Math.max(1, fixed)));
  // peeks: the rest take turns, oldest picture first
  const rest = cand.slice(want.size);
  rest.forEach((s) => { if (s.peekUntil && now > s.peekUntil) { s.peekUntil = 0; s.peekAt = now; } });
  const peeking = rest.filter((s) => s.peekUntil > now);
  rest.filter((s) => !(s.peekUntil > now) && now - (s.peekAt || 0) > FLEET.PEEK).sort((a, b) => (a.peekAt || 0) - (b.peekAt || 0))
    .slice(0, Math.max(0, FLEET.PEEKS - peeking.length)).forEach((s) => { s.peekUntil = now + FLEET.PEEK_LEN; peeking.push(s); });
  peeking.forEach((s) => want.add(s));
  for (const s of all) {
    // a just-attached camera streams until it has a first frame (and its size, for the calibration), then obeys
    const warming = s.v.readyState < 2 && now - s.attachT < 20e3;
    const on = !hidden && (want.has(s) || warming);
    fleetSetLive(s, on);
    s.state = want.has(s) ? (peeking.includes(s) ? 'peek' : 'live') : warming && !hidden ? 'warm' : 'paused';
    if (on && s.hls && s.hls.liveSyncPosition && s.hls.liveSyncPosition - s.v.currentTime > 10) s.v.currentTime = s.hls.liveSyncPosition;   // back to now after a pause
    // freeze the map texture of a paused camera once its last frame is up (saves a texture upload per frame)
    const src = s.proj && map.getSource(s.layer);
    if (src && src.pause && !on && s.proj.t !== -1 && now - (s.pausedT || 0) > 500 && performance.now() - (s.proj.drawT || 0) > 300) src.pause();
  }
}
function fleetAdapt() {   // grow / shrink the live limit from the measured frame time
  const P = FLEET.perf, now = performance.now();
  if (now - P.adjT < 2000 || document.hidden) return;
  P.adjT = now;
  const fps = 1000 / P.ema, liveNow = [...FLEET.cams.values()].filter((s) => s.state === 'live' || s.state === 'peek').length;
  const mem = performance.memory, heavy = mem && mem.usedJSHeapSize > 0.7 * mem.jsHeapSizeLimit;
  if (heavy) FLEET.live = Math.max(FLEET.LIVE_MIN, Math.floor(FLEET.live / 2));
  else if (fps < 25) FLEET.live = Math.max(FLEET.LIVE_MIN, FLEET.live - 2);
  else if (fps > 45 && liveNow >= FLEET.live) FLEET.live = Math.min(FLEET.LIVE_MAX, FLEET.live + 1);
}
// Declutter: where cameras' ground pictures cover the same road, only the most relevant one is drawn (and streamed).
// Relevance: the camera open in the window always wins; then the one whose picture is nearest the middle of the
// screen, with yours (green) counted as twice as close and the one already shown a bit closer (no flicker while
// panning). A loser comes back as soon as nothing more relevant overlaps it; opening it makes it the winner.
const FOOT_N = 10;   // footprint samples per side
function fleetFoot(s) {   // the ground picture's outline (local meters) + sample points inside it; null if none
  if (!s.view || !s.fit) return null;
  const tr = trimRect(s), key = s.view.W + ':' + s.fit.H.join(',') + ':' + (tr ? tr.P.join(',') : '');
  if (s.foot && s.foot.key === key) return s.foot.c ? s.foot : null;   // cached 'no footprint' too (it has no c)
  const V = s.view, P = [[0, V.cut], [V.W, V.cut], [V.W, V.H], [0, V.H]].map(([u, v]) => applyH(s.fit.H, u, v))
    .filter((g) => g.w > 0).map((g) => [g.x, g.y]);
  s.foot = { key, P: null, pts: [] };
  if (P.length < 3) return null;
  const inside = (q) => inPoly(q, P) && (!tr || inPoly(q, tr.P));
  // samples spread over the PICTURE (a long thin ground trapezoid would get almost none from a ground-box grid)
  for (let i = 0; i < FOOT_N; i++) for (let j = 0; j < FOOT_N; j++) {
    const g = applyH(s.fit.H, ((i + 0.5) / FOOT_N) * V.W, V.cut + ((j + 0.5) / FOOT_N) * (V.H - V.cut)), q = [g.x, g.y];
    if (g.w > 0 && (!tr || inPoly(q, tr.P))) s.foot.pts.push(q);
  }
  if (!s.foot.pts.length) return null;
  s.foot.P = P; s.foot.tr = tr; s.foot.inside = inside;
  const n = s.foot.pts.length;
  s.foot.c = [s.foot.pts.reduce((a, q) => a + q[0], 0) / n, s.foot.pts.reduce((a, q) => a + q[1], 0) / n];
  return s.foot;
}
function inPoly([x, y], P) {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++)
    if ((P[i][1] > y) !== (P[j][1] > y) && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) c = !c;
  return c;
}
const footCover = (a, b) => a.pts.filter((q) => b.inside(q)).length / a.pts.length;   // share of a under b
function fleetDeclutter(list) {   // -> the cameras to leave off the map
  const out = new Set(); if (!A || !A.proj) return out;
  const win = [], c = map.project(map.getCenter());
  const tf = tw && tw.proj && !tw.estP && fleetFoot(tw); if (tf) win.push(tf);   // a rough window estimate never hides a lined-up camera
  const rank = list.map((s) => {
    const f = fleetFoot(s); if (!f) return null;
    const p = map.project(osmLonLat(A.proj, f.c[0], f.c[1]));
    let d = Math.hypot(p.x - c.x, p.y - c.y);
    if (camManual(s.cam.name)) d *= 0.5;
    if (s.show) d *= 0.75;
    return { s, f, d, est: !!s.estP };
  }).filter(Boolean).sort((a, b) => a.est - b.est || a.d - b.d);   // lined-up cameras first: a road estimate never hides one
  for (const r of rank) {
    if (win.some((w) => footCover(r.f, w) > FLEET.OVERLAP || footCover(w, r.f) > FLEET.OVERLAP)) out.add(r.s);
    else win.push(r.f);
  }
  return out;
}
function fleetTick() {   // once a second: attach a few, govern, keep shown/hidden right, follow PTZ moves
  if (!FLEET.cams.size) return;
  [...FLEET.cams.values()].filter((s) => s.pending).sort((a, b) => a.rank - b.rank).slice(0, FLEET.ATTACH).forEach((s) => fleetAttach(s));
  const can = [];
  for (const s of FLEET.cams.values()) {
    if (!s.cam || !s.v) continue;
    if (s.needLoad && A) { s.needLoad = false; fleetLoad(s); }
    if (sameCam(s)) { s.inWin = true; s.under = false; if (s.show) { s.show = false; buildProj(s); } continue; }   // the window has it
    if (s.inWin) {   // the window just let go: pick up whatever it saved (new calibration, new views)
      s.inWin = false;
      if (localStorage.getItem('twin:' + s.cam.name) !== s.savedAt) { s.view = null; s.fit = null; s.camP = null; s.estP = null; fleetLoad(s); }
    }
    // drive: yours only; Off for this camera: not drawn, so not streamed either
    // a held camera (picture changed, maybe moved) stays drawn, dimmed, until a seen move takes its view away -
    // dropping it on every rain-scare made it flash on and off
    if (fleetAll() && !!s.view && !camOff(s) && (!driveOn() || camManual(s.cam.name))) can.push(s);
    else if (s.show || s.under) { s.show = s.under = false; buildProj(s); fleetDim(s); }
  }
  const hide = fleetDeclutter(can);
  for (const s of can) {
    const show = !hide.has(s);
    if (s.under !== !show) { s.under = !show; fleetDim(s); }
    if (show !== s.show || (show && !s.proj)) { s.show = show; buildProj(s); }
  }
  fleetGovern();
  fleetAdapt();
  fleetAlignNext();
  // PTZ watch: live cameras only (a paused picture can't move), spread over the second
  const list = [...FLEET.cams.values()].filter((s) => s.camP && !s.inWin && s.state === 'live' && !(Date.now() - (s.resumeT || 0) < 4000)), n = list.length;
  list.forEach((s, j) => setTimeout(() => { if (FLEET.cams.get(s.i) === s) ptzTick(s).catch((err) => console.error(err)); }, (1000 * j) / Math.max(1, n)));
  fleetStat();
}
function fleetDim(s) {   // a covered camera's map icon fades too, so the clump reads as one camera
  try { map.setFeatureState({ source: 'cams', id: s.i }, { dim: !!s.under }); } catch (e) {}
}
function fleetDraw() {   // every animation frame (twinui.js loop): new video frames onto the shown ground pictures
  const P = FLEET.perf, t0 = performance.now();
  if (P.last) P.ema = P.ema * 0.95 + Math.min(250, t0 - P.last) * 0.05;
  P.last = t0;
  if (!fleetAll()) return;
  const list = [...FLEET.cams.values()].filter((s) => s.show && s.proj);
  if (!list.length) return;
  // round robin from where the last frame stopped, within the time budget; each camera at most FPS times a second
  const n = list.length, start = P.rr % n;
  for (let k = 0; k < n; k++) {
    const s = list[(start + k) % n];
    if (s.proj.t !== -1 && t0 - (s.proj.drawT || 0) < 1000 / FLEET.FPS) continue;
    const before = s.proj.t;
    drawProj(s, s.v);
    if (s.proj && s.proj.t !== before) s.proj.drawT = t0;
    if (performance.now() - t0 > FLEET.DRAW_MS) { P.rr = start + k + 1; return; }
  }
  P.rr = start + n;
}
function fleetStat() {
  const el = $('fleetStat'); if (!el) return;
  const all = [...FLEET.cams.values()].filter((s) => s.cam), cal = all.filter((s) => s.camP).length, shown = all.filter((s) => s.show).length;
  const cnt = (k) => all.filter((s) => s.state === k).length, wait = [...FLEET.cams.values()].filter((s) => s.pending).length;
  const lining = FLEET.aligning && FLEET.aligning.cam ? ` Lining up ${FLEET.aligning.cam.name}...` : '';
  const left = all.filter((s) => !s.camP && /could not/.test(s.msg)).length, est = all.filter((s) => s.estP && !s.camP).length;
  el.textContent = !all.length && !wait ? ((AUTO.km ? autoOn() : map.getZoom() >= FLEET.ZOOM) ? '    No live cameras in view.' : '    Zoom in to start the cameras in view.')
    : `    ${all.length} cameras: ${cnt('live')} live, ${cnt('peek')} refreshing, ${cnt('paused')} paused` + (wait ? `, ${wait} starting` : '') +
      ` (limit ${FLEET.live}, ${Math.round(1000 / FLEET.perf.ema)} fps). ${cal} lined up` + (est ? `, ${est} placed from their road (dimmed)` : '') + (left ? `, ${left} need you (open to calibrate)` : '') + '.' + lining +
      (fleetAll() ? `, ${shown} on the map` : '') + (all.some((s) => s.under) ? `, ${all.filter((s) => s.under).length} hidden under a closer one` : '');
}
let fleetT = null;
mapReady.then(() => {
  map.on('moveend', () => { clearTimeout(fleetT); fleetT = setTimeout(() => fleetUpdate().catch((err) => console.error(err)), 400); });
  $('vProjAll').onchange = fleetTick;   // (the View menu toggles through onchange)
  document.addEventListener('visibilitychange', fleetTick);   // tab hidden: everything pauses at once
  setInterval(fleetTick, 1000);
});
