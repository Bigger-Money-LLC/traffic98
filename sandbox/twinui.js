// Traffic98 camera twin, browser side (engine pieces live in twin.js).
// 1. Calibrate. Help calibrate (offered when an uncalibrated camera opens): the user clicks the pole on the map, then
//    where the middle of the picture lands, and types the height; position + height are then known, so only the aim
//    and zoom are searched against the road paint in the aerial photo (linecal.js), a few seconds over the pool.
//    Auto (one click, optional): watch
//    the traffic ~45-90 s, then work out the camera (autocal.js, in a Web Worker). The aim is then kept straight by
//    hand if needed: Adjust view sliders bend it, Move on map relocates the camera and its warp points.
//    Manual fallback: click a spot in the picture, then the same spot on the map; 4+ pairs (6 is better).
// 2. The picture is warped onto the ground in its true place (WebGL, drawn under the roads and cars).
// 3. Start twin: a car detector runs on the live picture in this browser (COCO-SSD, TensorFlow.js, nothing
//    leaves the machine, no frame is stored). Detected cars are tracked, become sim cars inside the view, and
//    carry on as normal sim cars with the same speed and direction when they leave it.
// 4. PTZ watch: about once a second a small edge thumbnail of the picture is compared with the one saved with the
//    calibration. If the camera pans/tilts/zooms, the twin and the ground picture pause; once the picture is steady
//    it is checked against every view saved for this camera (PTZ cameras cycle through a few presets) and, if none
//    match, re-aimed from the road paint and curbs in the state aerial photo (linecal.js, Web Worker), position kept.
//    Each camera keeps its views with their last good calibration in localStorage.
// The calibration / ground picture / PTZ functions take a camera state (default tw, the window's camera); camfleet.js
// runs the same ones on the hidden cameras it preloads. One WebGL context warps every camera (Chrome allows ~16).
// Uses the page's globals: map, A, S, L (live data), $, esc, toXYp, osmLonLat, FC, simSpeed.

// fixed markup constants below (no data in them), so insertAdjacentHTML is safe here
// menu bar goes ABOVE the livestream (afterbegin), everything else below it (beforeend)
document.querySelector('#cam .window-body').insertAdjacentHTML('afterbegin', `
  <div class="menu" id="twMenubar">
    <span data-m="twfile"><u>F</u>ile</span>
    <span data-m="twedit"><u>E</u>dit</span>
    <span data-m="twview"><u>V</u>iew</span>
  </div>
`);
document.querySelector('#cam .window-body').insertAdjacentHTML('beforeend', `
  <!-- hidden command row: the menu items click these buttons, so all the existing enable/disable and
       label logic (twAuto "Cancel", twGo "Stop twin", disabled until calibrated...) stays exactly where it is -->
  <div class="btns" id="twCmds" hidden>
    <button id="twHelp">Help calibrate...</button>
    <button id="twAuto">Auto calibrate</button>
    <button id="twMove" disabled>Move on map...</button>
    <button id="twAdj" disabled>Adjust view...</button>
    <button id="twCal">Points...</button>
    <button id="twTrim">Trim video...</button>
    <button id="twGo" disabled>Start twin</button>
  </div>
  <p class="note" id="twAutoMsg" hidden></p>
  <p class="note" id="twLock" hidden></p>
  <div class="btns" id="twPtzBox" hidden><button id="twUndoAim" title="Go back to the calibration this camera had before the automatic re-aim">Back to last good</button></div>
  <div id="twHelpBox" hidden>
    <p class="note" id="twHelpMsg"></p>
    <div class="row"><label for="twHelpH">Camera height (m)</label><input type="number" id="twHelpH" min="3" max="80" step="1" value="10" style="width:60px">
      <span class="note">&nbsp;street pole ~9-12, highway mast ~15-25</span></div>
    <div class="row"><label><input type="checkbox" id="twHelpPtz"> PTZ camera (it swings between views)</label>
      <span id="twHelpSwBox" hidden>&nbsp;Views: <input type="number" id="twHelpSw" min="2" max="6" step="1" value="2" style="width:40px"></span></div>
    <div class="btns"><button id="twHelpPos">Camera spot</button><button id="twHelpDir">View direction</button><button id="twHelpGo" disabled>Calibrate</button><button id="twHelpX">Close</button></div>
  </div>
  <div id="twMoveBox" hidden>
    <p class="note">Drag the magenta marker to move the camera (its aim stays). Drag a cyan warp point to bend the view onto that spot on the map - the picture follows live, releasing saves.</p>
    <div class="btns"><button id="twMoveAdd" title="Then click the map where a feature you see in the video is">+ Add warp point</button><button id="twMoveAuto" title="Throw away the manual alignment and go back to what auto calibrate found">Back to auto</button><button id="twMoveDone">Done</button></div>
  </div>
  <div id="twAdjBox" hidden>
    <p class="note">The camera's own settings - move a slider and the picture on the map follows live. Height = how high the pole is; direction = which way it looks; tilt = down toward the road; zoom = how wide the view is.</p>
    <div class="row"><label for="twAdjH">Height</label><input type="range" id="twAdjH" min="3" max="40" step="0.1" style="flex:1"><span class="note" id="twAdjHv" style="width:56px">10 m</span></div>
    <div class="row"><label for="twAdjY">Direction</label><input type="range" id="twAdjY" min="0" max="359" step="0.1" style="flex:1"><span class="note" id="twAdjYv" style="width:56px">0&deg;</span></div>
    <div class="row"><label for="twAdjP">Tilt / skew</label><input type="range" id="twAdjP" min="-10" max="80" step="0.1" style="flex:1"><span class="note" id="twAdjPv" style="width:56px">10&deg;</span></div>
    <div class="row"><label for="twAdjR">Roll</label><input type="range" id="twAdjR" min="-30" max="30" step="0.1" style="flex:1"><span class="note" id="twAdjRv" style="width:56px">0&deg;</span></div>
    <div class="row"><label for="twAdjF">Zoom</label><input type="range" id="twAdjF" min="15" max="140" step="0.5" style="flex:1"><span class="note" id="twAdjFv" style="width:56px">45&deg;</span></div>
    <div class="row"><span class="note" id="twLockMsg" style="flex:1">Tip: click a spot in the video that already lines up to lock it. Sliders then pivot around it.</span><button id="twLockClr" disabled>Clear locks</button></div>
    <div class="btns"><button id="twAdjMap" title="Turn and tilt the map until it looks like the video (right-drag), put what the middle of the video shows in the middle of the map and the video's bottom edge at the map's bottom edge, then click: sets Direction, Tilt and Zoom from the map">Match map view</button><button id="twAdjSnap" title="Get it roughly right with the sliders, then Snap: matches the video against the aerial photo and locks the aim exactly (~10-40 s)">Snap</button><button id="twAdjSnapUndo" disabled title="Go back to the aim from before the last Snap">Undo snap</button><button id="twAdjAuto" title="Go back to the calibration the machine found">Back to auto</button><button id="twAdjDone">Done</button></div>
    <p class="note" id="twSnapMsg"></p>
    <label class="note" title="Test (off by default): Snap gets the video at full size instead of 320 wide, and its wider second try also tries other zooms. PC only. Takes about 2-3 times longer."><input type="checkbox" id="twSnapPlus"> Snap test: full-size picture + also try zoom (slower)</label>
    <label class="note" id="twPtzMarkL" hidden title="Marked: this camera is never placed or re-aimed by itself; when it swings back to a view you saved, that view comes back. Only in this browser."><input type="checkbox" id="twPtzMark"> PTZ camera (it swings): leave it to me</label>
  </div>
  <div id="twCalBox" hidden>
    <p class="note" id="twMsg"></p>
    <div class="btns"><button id="twUndo">Undo point</button><button id="twClear">Clear all</button><button id="twDone">Done</button></div>
  </div>
  <div id="twTrimBox" hidden>
    <p class="note" id="twTrimMsg">Drag a rectangle on the picture: what's inside is kept, what's outside is cut from the display, the warp onto the map and the calibration.</p>
    <div class="btns"><button id="twTrimReset">Reset trim</button><button id="twTrimDone">Done</button></div>
  </div>
  <div class="row" style="margin-top:4px"><label for="twOp" title="For this camera only (saved per camera). All the way left = Off: this camera is not drawn on the map, not lined up in the background and not used to steer live traffic - for cameras in tunnels and the like.">Video on map</label>
    <input type="range" id="twOp" min="0" max="100" value="75" style="flex:1"><span class="note" id="twOpv" style="width:36px">75%</span></div>
  <div class="row" style="margin-top:4px"><label for="twLinesOp">Traffic lines</label>
    <input type="range" id="twLinesOp" min="0" max="100" value="55" style="flex:1"><span class="note" id="twLinesOpv" style="width:36px">55%</span></div>
  <div style="margin-top:4px" title="Every camera's picture on the map at full strength, even when unsure (the status line says so instead), with an outline and an arrow for where the open camera points, its heading and why it was chosen. Untick for the old dimming."><input type="checkbox" id="twShowAim" checked><label for="twShowAim">Show aim (full strength, outline and arrow)</label></div>
  <div class="btns" style="margin-top:4px"><button id="twPointBtn" title="Wrong way? Click this, then click the map where the middle of the picture looks. The picture turns and tilts there and is kept as your own view; Edit > Adjust view... only for fine-tuning after.">Point where it looks...</button></div>
  <div style="margin-top:4px" title="Test setting, off unless ticked. On: a camera with no hand view shows four small copies of its picture, each with the roads drawn for one of the four directions its roads suggest. Click the one that lines up; it is kept as your own view (only the direction is set - Point where it looks... nudges it). With this on, a new camera skips the automatic paint search."><input type="checkbox" id="twPickOn"><label for="twPickOn">Pick-a-direction panel (test)</label></div>
  <div style="margin-top:4px" title="Test setting, off unless ticked. On: a camera marked PTZ (it swings between views) is left to you. It gets no pick-a-direction panel and is not placed or re-aimed by itself; when it swings back to a view you saved, that view comes back. 54 cameras start marked (from your hand views); Edit > Adjust view... has the tick to mark or unmark one."><input type="checkbox" id="twPtzOn"><label for="twPtzOn">PTZ marks (test)</label></div>
  <div style="margin-top:4px" title="Test setting, off unless ticked. PC only. On: after you pick a direction for an intersection camera, Snap runs by itself (the faster kind, without the zoom tries) and its answer is kept only when it locks on. Highway cameras and PTZ-marked cameras are skipped: on your hand views Snap halved the miss at intersections but made highways worse. If the aim changes while it runs, its answer is dropped. Undo snap in Adjust view... goes back."><input type="checkbox" id="twAutoSnapOn"><label for="twAutoSnapOn">Auto Snap at intersections (test)</label></div>
  <div id="twPick" hidden style="margin-top:4px">
    <p class="note" id="twPickMsg">Which one lines up with the picture? Click it. Hover to see its direction on the map.</p>
    <div id="twPickGrid" style="display:grid;grid-template-columns:1fr 1fr;gap:4px"></div>
    <div class="btns" style="margin-top:4px"><button id="twPickNone" title="Opens Point where it looks...: click the map where the middle of the picture looks.">None of these</button><button id="twPickClose">Close</button></div>
  </div>`);
$('camV').insertAdjacentHTML('afterend', '<canvas id="twOv" style="position:absolute;pointer-events:none"></canvas>');
$('camV').parentElement.style.position = 'relative';

let TW = null;            // running twin (twin.js state)
const tw = { cam: null, pairs: [], pend: null, fit: null, view: null, calib: false, gl: null, model: null, dets: [], busy: false,
  camP: null, autoP: null, pins: [], lines: [], run: 0,
  views: [], vi: -1, ptz: newPtz(), move: false, marks: [], mdrag: null, madd: false, adj: false,
  trim: null, trimMode: false, tdrag: null };
function newPtz() { return { ref: null, base: 0, alts: [], recent: null, moving: 0, last: null, busy: false, held: null, fa: 0 }; }
const say = (s, m) => { if (s === tw) autoMsg(m); else s.msg = m; };

// Camera-window menu bar, same Win9x mechanism as the main window's (map.html MENUS/showMenu/wireMenu):
// File = make a calibration, Edit = bend one by hand, View = run/stop the twin. Items click the hidden
// #twCmds buttons so every existing enable/disable and label side effect keeps working untouched.
MENUS.twfile = () => [
  ['Help calibrate...', () => $('twHelp').click(), '', $('twHelp').disabled],
  [tw.autoBusy ? 'Cancel auto calibrate' : 'Auto calibrate', () => $('twAuto').click(), '', $('twAuto').disabled],
  ['Points...', () => $('twCal').click(), '', $('twCal').disabled],
];
MENUS.twedit = () => [
  [tw.ok ? 'Checked: looks right (click to undo)' : 'Mark as checked (looks right)', () => { tw.ok = !tw.ok; saveViews(); }, '', !tw.camP],
  '-',
  ['Adjust view...', () => $('twAdj').click(), '', $('twAdj').disabled],
  ['Move on map...', () => $('twMove').click(), '', $('twMove').disabled],
  ['Match map view (tilt the map like the video first)', () => mapMatch(), '', !tw.cam],
  [tw.point ? 'Point where it looks (click the map...)' : 'Point where it looks...', () => pointOpen(!tw.point), '', !(tw.camP || tw.estP)],
  [tw.alts && tw.alts.cam === tw.cam ? `Try another direction (${tw.altI + 1} of ${tw.alts.list.length})` : 'Try another direction', () => useDirAlt(tw.altI + 1), '', !(tw.alts && tw.alts.cam === tw.cam)],
  ...(pickOn() ? [['Pick a direction...', () => pickStart(tw.cam, true), '', !tw.cam]] : []),
  ['Trim video...', () => $('twTrim').click(), '', false],
  '-',
  ['Back to last good', () => $('twUndoAim').click(), '', $('twPtzBox').hidden],
];
MENUS.twview = () => [
  [TW ? 'Stop twin' : 'Start twin', () => $('twGo').click(), '', $('twGo').disabled],
];
for (const sp of $('twMenubar').children) wireMenu(sp);

// ---------- picture <-> video pixels ----------
function vidRect() {   // where the picture is drawn inside the <video> box (object-fit: contain)
  const v = $('camV'), W = v.videoWidth || 640, H = v.videoHeight || 480, bw = v.clientWidth, bh = v.clientHeight;
  const k = Math.min(bw / W, bh / H);
  return { W, H, k, ox: (bw - W * k) / 2, oy: (bh - H * k) / 2 };
}
// Trim = a keep-shape the user draws ON THE MAP, over the video as it is projected on the ground.
// Stored as four lon/lat corners ({poly: [[lon,lat] x4]}) so it survives pan, zoom and area re-anchoring; it can be
// rotated and each corner moved on its own, so the cut can follow a road at any angle (older saves: {ll: two
// corners of a north-up box}, read as that box). It cuts the PROJECTION only: the warp's ground box is cut to the
// shape's bounds and the shader drops every pixel outside the shape itself; detections whose ground point falls
// outside never become cars. The video window keeps the full frame. null = no cut.
function trimLL(t) {   // the trim as four [lon, lat] corners, or null
  if (!t) return null;
  if (t.poly && t.poly.length >= 3) return t.poly;
  if (t.ll) { const [[a, b], [c, d]] = t.ll; return [[a, b], [c, b], [c, d], [a, d]]; }
  return null;
}
function inPoly(P, x, y) {   // even-odd point-in-polygon (P = [[x, y], ...])
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function trimRect(s = tw) {   // the keep-shape in local ground meters: its bounds + corners P, or null
  const ll = trimLL(s.trim);
  if (!ll) return null;
  if (!A || !A.proj) return null;   // no anchored area yet: nothing to cut the projection against
  const P = ll.map(([lo, la]) => { const g = toXYp(lo, la); return [g.x, g.y]; });
  const xs = P.map((q) => q[0]), ys = P.map((q) => q[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), P };
}
$('camV').addEventListener('click', (e) => {
  if (tw.adj && !tw.calib) return lockAdd(e);
  if (!tw.calib) return;
  const r = vidRect(), u = (e.offsetX - r.ox) / r.k, v = (e.offsetY - r.oy) / r.k;
  tw.pend = [u, v];
  calMsg();
});
map.on('click', (e) => {
  if (!tw.calib || !tw.pend) return;
  const g = toXYp(e.lngLat.lng, e.lngLat.lat);
  tw.pairs.push({ img: tw.pend, gnd: [g.x, g.y], ll: [e.lngLat.lng, e.lngLat.lat] });
  tw.pend = null;
  refit();
});

function calMsg() {
  const n = tw.pairs.length;
  let m = tw.pend ? `Point ${n + 1}: now click the SAME spot on the map.`
    : `Point ${n + 1}: click a spot on the ground in the picture (lane-line end, stop bar corner, curb corner).`;
  if (n < 4) m += ` ${4 - n} more needed.`;
  else if (tw.fit) m += ` Fit error ${tw.fit.rms.toFixed(1)} m (worst ${Math.max(...tw.fit.err).toFixed(1)} m)` +
    (tw.fit.rms > 3 ? ' - too loose, check or undo the worst points.' : n < 6 ? ' - 6+ points spread out is better.' : ' - good.');
  $('twMsg').textContent = m;
}

function refit() {
  tw.camP = tw.autoP = null; tw.pins = [];   // hand-clicked points replace the auto camera
  tw.fit = tw.pairs.length >= 4 ? fitHomography(tw.pairs) : null;
  if (tw.fit) {
    const r = vidRect();
    tw.view = { Hi: tw.fit.Hi, W: r.W, H: r.H, cut: horizonCut(tw.fit, r.W, r.H) };
    localStorage.setItem('twin:' + tw.cam.name, JSON.stringify({ pairs: tw.pairs.map((p) => ({ img: p.img, ll: p.ll })), W: r.W, H: r.H }));
  } else tw.view = null;
  $('twGo').disabled = !tw.view || !!TW;
  drawCalPts(); buildProj(); calMsg();
}
// rows near the horizon map to huge, wrong ground distances: only trust the picture up to ~150 m from its bottom
function horizonCut(fit, W, H) {
  const base = applyH(fit.H, W / 2, H - 1);
  for (let v = 0; v < H; v += 2) {
    const g = applyH(fit.H, W / 2, v);
    if (g.w > 0 && Math.hypot(g.x - base.x, g.y - base.y) < 150) return v;
  }
  return H;
}
function drawCalPts() {
  map.getSource('twPts').setData(FC(tw.pairs.map((p, i) => ({ type: 'Feature', properties: { i },
    geometry: { type: 'Point', coordinates: p.ll } }))));
}

// ---------- overlay on the video: calibration points, detections ----------
function drawOverlay() {
  const ov = $('twOv'), v = $('camV'), r = vidRect();
  ov.style.left = v.offsetLeft + 'px'; ov.style.top = v.offsetTop + 'px';
  if (ov.width !== v.clientWidth) ov.width = v.clientWidth;
  if (ov.height !== v.clientHeight) ov.height = v.clientHeight;
  const c = ov.getContext('2d');
  c.clearRect(0, 0, ov.width, ov.height);
  const P = (u, w) => [r.ox + u * r.k, r.oy + w * r.k];
  c.font = 'bold 11px sans-serif'; c.lineWidth = 2;
  if (tw.calib || !TW) {
    tw.pairs.forEach((p, i) => {
      const [x, y] = P(...p.img);
      c.strokeStyle = '#ff0'; c.beginPath(); c.arc(x, y, 5, 0, 7); c.stroke();
      c.fillStyle = '#ff0'; c.fillText(String(i + 1), x + 6, y - 6);
      if (tw.fit) {   // where the fit puts the map point: should sit on the yellow circle
        const q = applyH(tw.fit.Hi, p.gnd[0], p.gnd[1]), [qx, qy] = P(q.x, q.y);
        c.strokeStyle = '#0ff'; c.beginPath(); c.moveTo(qx - 4, qy); c.lineTo(qx + 4, qy); c.moveTo(qx, qy - 4); c.lineTo(qx, qy + 4); c.stroke();
      }
    });
    if (tw.pend) { const [x, y] = P(...tw.pend); c.strokeStyle = '#f0f'; c.beginPath(); c.arc(x, y, 6, 0, 7); c.stroke(); }
  }
  if (tw.adj && tw.locks && tw.locks.length && tw.camP) tw.locks.forEach((L, i) => {   // locked points: orange = where you clicked, cyan + = where the map spot lands now
    const [x, y] = P(...L.img);
    c.strokeStyle = '#ff8c00'; c.beginPath(); c.arc(x, y, 7, 0, 7); c.stroke();
    c.fillStyle = '#ff8c00'; c.fillText('L' + (i + 1), x + 8, y - 8);
    const q = camProj(tw.camP, tw.view.W, tw.view.H, L.g[0], L.g[1], 0);
    if (q) { const [qx, qy] = P(q.u, q.v); c.strokeStyle = '#0ff'; c.beginPath(); c.moveTo(qx - 4, qy); c.lineTo(qx + 4, qy); c.moveTo(qx, qy - 4); c.lineTo(qx, qy + 4); c.stroke(); }
  });
  if (tw.view && tw.view.cut > 0 && !tw.estP) { c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(0, 0, ov.width, r.oy + tw.view.cut * r.k); }
  for (const d of tw.dets) {
    const [x, y] = P(d.bx, d.by);
    c.strokeStyle = d.ok ? '#00e5ff' : '#888'; c.strokeRect(x, y, d.bw * r.k, d.bh * r.k);
  }
}

// ---------- auto calibration (one click) ----------
const autoMsg = (m) => { $('twAutoMsg').hidden = !m; $('twAutoMsg').textContent = m || ''; };
function camInArea(c) {
  const b = A && A.base && A.base.bbox;
  return !!(b && S && c && isFinite(c.lat) && isFinite(c.lon) && c.lat > b[0] && c.lat < b[2] && c.lon > b[1] && c.lon < b[3]);
}
// Watch the traffic on video v for ~45-90 s and work out camera c (the window and the background fleet both use it).
// alive(): false = cancelled; msg(text): progress; boxes(list): live detections to draw; onWorker(w): for cancelling.
// -> the autocalw.js result ({ ok, r }) or null if cancelled / no video
async function autoCalCore(c, v, alive, msg, boxes = () => {}, onWorker = () => {}) {
  for (let i = 0; i < 100 && v.readyState < 2; i++) { msg('Waiting for the video...'); await new Promise((ok) => setTimeout(ok, 200)); if (!alive()) return null; }
  if (v.readyState < 2) { msg("The video isn't playing, so there's nothing to calibrate from."); return null; }
  await getModel();
  if (!alive()) return null;
  // watch: at least 45 s, then until 25 cars have been followed, at most 90 s
  const frames = [], t0 = performance.now() / 1000, W = v.videoWidth, H = v.videoHeight;
  let n = 0;
  for (;;) {
    const t = performance.now() / 1000 - t0, f0 = performance.now();
    if (t >= 90 || (t >= 45 && n >= 25)) break;
    let preds = [];
    if (!v.paused) try { preds = await detect(v, 40, 0.3); } catch (err) { console.error(err); }
    if (!alive()) { boxes([]); return null; }
    const dets = [], bx = [];
    for (const q of preds) {
      if (!VEH.has(q.class)) continue;
      const [x, y, w, h] = q.bbox;
      bx.push({ bx: x, by: y, bw: w, bh: h, ok: true });
      if (h > H * 0.6) continue;
      dets.push({ u: x + w / 2, v: y + h * 0.85, bu: x + w / 2, vb: y + h, bw: w, bh: h, cls: q.class === 'car' ? 'car' : q.class });
    }
    boxes(bx);
    frames.push({ t, dets });
    if (frames.length % 6 === 0) n = linkTracks(frames, W).length;
    msg(`Auto calibrate: watching the traffic, ${Math.round(t)} s - ${n} cars followed so far (about 45-90 s).`);
    await new Promise((ok) => setTimeout(ok, Math.max(0, 160 - (performance.now() - f0))));
  }
  boxes([]);
  const obs = linkTracks(frames, W), g = toXYp(c.lon, c.lat);
  msg(`Auto calibrate: ${obs.length} cars followed. Working out the camera angle (up to ~1 min)...`);
  const ids = {};
  for (const e of A.net.list) ids[e.id] = 1;
  const net = { edges: ids, list: A.net.list.filter((e) => e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < 320)).map((e) => ({ id: e.id, pts: e.pts, nl: e.nl })) };
  const res = await new Promise((ok) => {
    const wk = new Worker('autocalw.js');
    wk.onmessage = (m) => { wk.terminate(); ok(m.data); };
    wk.onerror = (err) => { wk.terminate(); ok({ ok: false, error: err.message || 'worker failed' }); };
    onWorker(wk);
    wk.postMessage({ net, cam: { x: g.x, y: g.y }, obs, W, H });
  });
  onWorker(null);
  return alive() ? { ...res, W, H } : null;
}
async function autoCal() {
  const c = tw.cam, pg = PLANE_GEN;
  if (!c) return;
  helpOpen(false);
  if (!camInArea(c)) return autoMsg('Auto calibrate needs this camera inside the simulated area: move the map over it, press "Simulate this view", then press Auto calibrate.');
  const run = ++tw.run, alive = () => tw.run === run && tw.cam === c;
  stopTwin(); tw.calib = false; $('twCalBox').hidden = true; moveOpen(false);
  tw.autoBusy = true; $('twAuto').textContent = 'Cancel';
  try {
    const res = await autoCalCore(c, $('camV'), alive, autoMsg, (b) => { tw.dets = b; }, (w) => { tw.worker = w; });
    if (!res || !alive()) return;
    if (!res.ok) return autoMsg('Auto calibrate failed: ' + res.error);
    if (!res.r) { autoMsg('Not enough moving traffic was seen to work out the camera. Try again when the road is busier, or use Points... to calibrate by hand.'); return; }
    tw.pairs = []; tw.autoP = res.r.p; tw.pins = [];
    if (pg !== PLANE_GEN) return autoMsg('The map area changed while calibrating - run Auto calibrate again.');
    setCamModel(res.r.p, res.W, res.H);
    autoMsg(res.r.ambiguous || res.r.onLane < 0.8
      ? `Not sure about this one (${Math.round(res.r.onLane * 100)}% of cars landed in a lane${res.r.ambiguous ? ', and another camera angle fits almost as well' : ''}). Adjust view... to bend it onto the paint by hand.`
      : `Done: ${Math.round(res.r.onLane * 100)}% of ${res.r.cars} cars landed in a lane. If the view is off, Adjust view... bends it by hand.`);
  } catch (err) { if (alive()) autoMsg('Auto calibrate failed: ' + err.message); }
  finally { if (tw.run === run) { tw.autoBusy = false; $('twAuto').textContent = 'Auto calibrate'; } }
}
function cancelAuto() { tw.run++; tw.autoBusy = false; if (tw.worker) { tw.worker.terminate(); tw.worker = null; } tw.dets = []; $('twAuto').textContent = 'Auto calibrate'; }

// camera parameters -> the picture/ground mapping everything else uses (same shape as a fitted homography)
function setCamModel(p, W, H, save = true, s = tw) {
  s.camP = p; s.ptz.gaveUp = false; s.estP = null;   // a real calibration replaces the road estimate (campose.js)
  const Hi = camHi(p, W, H), Hm = twInv(Hi);
  s.fit = { H: Hm, Hi, rms: 0, err: [0], model: true };
  s.view = { Hi, W, H, cut: horizonCut(s.fit, W, H), pose: p };
  // last line of defence: a MACHINE aim that puts the camera far from its listed spot is a bug (plane shift, wrong
  // basin), never a real move - show it but don't store it. Hand work (move/adjust/help, manual views) is trusted.
  if (save && s.cam && s.cam.lon != null && !(s.views[s.vi] && s.views[s.vi].manual) && !(s === tw && (tw.move || tw.adj || tw.help || tw.calib))) {
    const g = toXYp(s.cam.lon, s.cam.lat);
    if (Math.hypot(p.x - g.x, p.y - g.y) > 300) { save = false; if (s === tw) autoMsg('That aim put the camera far from its listed spot - not saved.'); }
  }
  if (save && s.cam) {
    const LL = (q) => { const [lon, lat] = osmLonLat(A.proj, q.x, q.y); return { ...q, x: undefined, y: undefined, lon, lat }; };
    const cur = { cam: LL(p), auto: s.autoP ? LL(s.autoP) : null, pins: s.pins.map((q) => ({ img: q.img, ll: osmLonLat(A.proj, q.gnd[0], q.gnd[1]) })), W, H };
    // this view's entry gets the new calibration; its picture fingerprint is retaken (the old one may be from before a move)
    if (s.vi < 0 || !s.views[s.vi]) { s.views.push({}); s.vi = s.views.length - 1; }
    Object.assign(s.views[s.vi], cur, { thumb: null, base: 0, alts: undefined, refs: null, via: undefined, t: Date.now() });
    s.ptz.ref = null; s.ptz.alts = []; s.ptz.recent = null;
    saveViews(s);
  }
  if (s === tw) { $('twGo').disabled = !!TW; $('twMove').disabled = false; $('twAdj').disabled = false; buildLines(); if (tw.move) moveDraw(); }
  buildProj(s);
}
// ---------- road estimate (campose.js) ----------
// Before a camera is lined up, put its picture where it most likely looks: listed spot, facing along the road its
// name lists, typical height / tilt / zoom for that kind of road. Drawn dimmed, never saved and never counted as
// calibrated (no s.camP), so the twin, live car counts, the PTZ watch and saves all ignore it. A real aim replaces it.
function setEstimate(p, W, H, s = tw, yawOnly = false) {
  // a guess is always level: a night paint search tilts it sideways on headlight streaks, and the picture comes out
  // lopsided (Braddock Rd at Ox Rd, heading right but sprawled over the houses to one side, 2026-12-16)
  p = { ...p, roll: 0 };
  // yawOnly (night or a weak paint fit): only the heading is taken from the paint; height, tilt and zoom are the
  // typical ones from Justin's hand-set views for this kind of road (campose.js DEF: the picture's middle about 25 m
  // out for a street camera, 60 m for a highway one). The paint score at night pulled the tilt flat and the zoom
  // wide, so street-corner guesses reached 200-300 m where his marks were 20-50 m out (Braddock Rd at Roberts Rd,
  // at Sideburn Rd, RT-617 at Alban Rd, Boudinot Dr, US-29 at West Ox Rd), 2026-12-16.
  if (yawOnly && s.cam && typeof CAMPOSE !== 'undefined' && typeof camClass === 'function' && A && A.net) {
    const d = CAMPOSE.DEF[camClass(s.cam, A.net, toXYp(s.cam.lon, s.cam.lat))], R = Math.PI / 180;
    if (d) p = { ...p, h: d.h, pitch: d.pitch * R, f: W / 2 / Math.tan((d.fov / 2) * R) };
  }
  const Hi = camHi(p, W, H), Hm = twInv(Hi);
  if (!Hm) return false;
  s.estP = p;
  s.fit = { H: Hm, Hi, rms: 0, err: [0], model: true, est: true };
  s.view = { Hi, W, H, cut: horizonCut(s.fit, W, H), pose: p };
  buildProj(s);
  return true;
}
function estimateCam(s, W, H) {   // false when there is no road in reach (or the camera is already lined up)
  if (s.camP || !s.cam || s.cam.lon == null || !W || !H || !A || !A.net || typeof camPriorPose !== 'function') return false;
  const p = camPriorPose(s.cam, A.net, toXYp(s.cam.lon, s.cam.lat), W, H);
  return !!p && setEstimate(p, W, H, s);
}
function saveViews(s = tw) {
  if (!s.cam) return;
  if (s.vi < 0 || !s.views[s.vi]) { s.views.push({}); s.vi = s.views.length - 1; }   // trim on an uncalibrated cam still has to survive the reload
  const v = s.views[s.vi];   // top level = the view in use now (what older saves had), plus every known view
  // keep: every hand-set view, the one in use, then the newest machine views up to 8 in all (machine re-aims chain off
  // the reference bank, so they must never push the user's own views out); then the in-memory list matches the save
  const keep = new Set(s.views.map((q, i) => (q && (q.manual || i === s.vi) ? i : -1)).filter((i) => i >= 0));
  for (let i = s.views.length - 1; i >= 0 && keep.size < 8; i--) keep.add(i);
  if (keep.size < s.views.length) { const cur = s.views[s.vi]; s.views = s.views.filter((_, i) => keep.has(i)); s.vi = s.views.indexOf(cur);
    if (s.ptz && s.ptz.prev != null) s.ptz.prev = null; }   // Undo aim index no longer valid
  localStorage.setItem('twin:' + s.cam.name, JSON.stringify({ cam: v.cam, auto: v.auto, pins: v.pins, W: v.W, H: v.H, vi: s.vi, manual: !!v.manual, swings: s.swings || null, trim: s.trim || null,
    views: s.views.map((q) => ({ cam: q.cam, auto: q.auto, pins: q.pins, W: q.W, H: q.H, thumb: q.thumb, base: q.base, alts: q.alts || undefined, t: q.t, manual: !!q.manual, refs: q.refs || null, via: q.via || undefined })),
    at: [s.cam.lon, s.cam.lat], ok: !!s.ok, savedT: Date.now() }));
  if (s === tw && typeof camMarks === 'function') camMarks();   // recolour this camera's map icon
  if (typeof sharedCalSync === 'function') sharedCalSync();   // PC: keep data/shared-calib.json current (sharedcal.js)
}
// a machine view that must never be brought back by a picture match or kept over others (2026-12-16, I-66 MM 72.9 WB):
// wider than 115 deg (a paint-score artifact), a weak fit, or aimed at night (headlights; its night fingerprint then
// matches every night picture better than the hand view's daylight one, so it would win at night and flip the camera)
// a machine aim turned more than 120 deg from every hand view of this camera: on a straight road the paint can't
// tell looking up the road from looking down it, so these are almost always 180 deg flips (9 of the 33 saved machine
// aims were; only 6 of 128 cameras have hand views that far apart). Hand views only: never compared to other guesses.
function awayFromHand(yaw, s = tw) {
  const H = (s.views || []).filter((v) => v && v.manual && v.cam && v.cam.yaw != null);
  if (!H.length || yaw == null) return false;
  const off = (a) => { const d = Math.abs(a - yaw) % (2 * Math.PI); return Math.min(d, 2 * Math.PI - d); };
  return H.every((v) => off(v.cam.yaw) > 120 * Math.PI / 180);
}
// a highway camera's machine aim more than 50 deg off its own highway, both ways: across the road, not along it.
// Justin flagged Beltway aims sitting sideways (I-495 MM 52.9 SB at 226 deg where the road runs about 150/330, 50.5 SB,
// 56.4 NB), 2026-12-16. Only cameras whose name starts with a highway that runs past them; hand views never.
function roadYaws(s = tw) {
  if (!s.cam || s.cam.lon == null || typeof A === 'undefined' || !A || !A.net || typeof camPriors !== 'function') return null;
  const k = s.cam.name + '|' + A.net.list.length;
  if (s.roadY && s.roadY.k === k) return s.roadY.v;
  let v = null;
  try {
    const g = toXYp(s.cam.lon, s.cam.lat);
    if (camClass(s.cam, A.net, g) === 'freeway') { const L = camPriors(s.cam, A.net, g).filter((c) => c.named === 2); if (L.length) v = L.map((c) => c.yaw); }
  } catch (e) { v = null; }
  s.roadY = { k, v };
  return v;
}
function acrossRoad(yaw, s = tw) {
  const R = roadYaws(s);
  if (!R || yaw == null) return false;
  const off = (a) => { const d = Math.abs(a - yaw) % (2 * Math.PI); return Math.min(d, 2 * Math.PI - d); };
  return R.every((a) => off(a) > 50 * Math.PI / 180);
}
// the best paint fit that runs along the camera's highway (best itself when it does, or nothing fits along it)
function alongRoad(best, all, s = tw) {
  if (!best || !best.r || !acrossRoad(best.r.p.yaw, s)) return best;
  let b = null;
  for (const q of all || []) if (q && q.r && q.r.p && !acrossRoad(q.r.p.yaw, s) && (!b || q.r.fit > b.r.fit)) b = q;
  return b && b.r.fit >= 0.45 ? b : null;
}
const WIDE_CAP = 113.5 * Math.PI / 180;   // machine aims this wide hit the zoom search's limit (see loadCamModel)
function viewUntrusted(v, s = tw) {
  if (!v || v.manual || !v.cam) return false;
  if (awayFromHand(v.cam.yaw, s)) return true;
  if (acrossRoad(v.cam.yaw, s)) return true;
  if (v.cam.f && v.W && 2 * Math.atan(v.W / 2 / v.cam.f) >= WIDE_CAP) return true;
  if (v.via === 'weak') return true;
  return !!v.t && !!s.cam && s.cam.lon != null && sunAlt(s.cam.lon, s.cam.lat, v.t) < -4;   // bank re-aims too: night pictures
}
function loadCamModel(saved, s = tw) {
  s.swings = saved.swings || null;   // PTZ: the user's marked view centers [[lon, lat], ...]
  s.trim = trimLL(saved.trim) ? { poly: trimLL(saved.trim) } : null;   // old two-corner saves come back as the same box   // the map-space keep-rectangle survives the reload like every other view edit
  s.views = saved.views && saved.views.length ? saved.views : [{ cam: saved.cam, auto: saved.auto, pins: saved.pins, W: saved.W, H: saved.H, manual: saved.manual }];
  // machine re-aims wider than 115 deg are paint-score artifacts (briefly allowed by cb75a12): drop them; hand views stay
  // and machine aims made at night or left weak: dropped too, as long as a trustworthy view remains (2026-12-16)
  // (a camera whose only views are night/flipped aims keeps them: one of them may be right, and an empty camera
  // falls back to the road guess, which can't tell up the road from down it - I-66 MM 70.6 EB, 2026-12-16)
  let dropped = false;
  // "too wide" = at the zoom search's widest (115 deg): the fit ran out of range rather than found the view. 60 machine
  // views sit at 113.5-115 and Justin flagged many of them (I-66 MM 62.5 EB at 194 deg looking SE, Beltway 50.5 SB,
  // 52.2 NB, Gallows Rd), 2026-12-16. Such views go even when they are a camera's only ones: the road guess is better.
  const wide = (v) => !v.manual && v.cam && v.cam.f && v.W && 2 * Math.atan(v.W / 2 / v.cam.f) >= WIDE_CAP;
  const wideBad = s.views.some((v) => !viewUntrusted(v, s)) ? (v) => viewUntrusted(v, s) : (v) => wide(v) || !v.manual && v.cam && (awayFromHand(v.cam.yaw, s) || acrossRoad(v.cam.yaw, s));
  if (s.views.some(wideBad)) {
    // the view in use was dropped: no index, so the newest hand view is picked below (not simply the first one:
    // I-66 MM 72.2 EB came back on its Dec 9 hand view at 39 deg instead of the Dec 11 one at 275, 2026-12-16)
    if (s.views.some((v) => !wideBad(v))) { const cur = s.views[saved.vi | 0]; s.views = s.views.filter((v) => !wideBad(v)); const k = s.views.indexOf(cur); saved.vi = Math.max(0, k); dropped = k < 0; }
    else { s.views = [{ ...s.views[0], cam: null, auto: null, thumb: null, refs: null }]; saved.vi = 0; }   // nothing trustworthy left: uncalibrated
  }
  s.vi = Math.min(s.views.length - 1, saved.vi == null ? 0 : saved.vi);
  // start from the user's newest hand-made view, not a machine re-aim stacked on top of it; if the camera is
  // pointing somewhere else right now, the PTZ check matches the live picture to the right saved view anyway
  if (dropped || !(s.views[s.vi] && s.views[s.vi].manual)) {
    let bi = -1; s.views.forEach((v, i) => { if (v.manual && v.cam && (bi < 0 || (v.t || 0) >= (s.views[bi].t || 0))) bi = i; });
    if (bi >= 0) s.vi = bi;
  }
  // no hand view: a machine aim made at night (headlights, glare) is not trusted over one made by day (2026-12-16)
  const byNight = (v) => v && v.cam && v.t && s.cam && s.cam.lon != null && sunAlt(s.cam.lon, s.cam.lat, v.t) < -4;
  if (!(s.views[s.vi] && s.views[s.vi].manual) && byNight(s.views[s.vi])) {
    let bi = -1; s.views.forEach((v, i) => { if (v.cam && !byNight(v) && (bi < 0 || (v.t || 0) >= (s.views[bi].t || 0))) bi = i; });
    if (bi >= 0) s.vi = bi;
  }
  useView(s.vi, false, s);
}
function useView(i, save = true, s = tw) {   // switch to one of this camera's saved views
  const saved = s.views[i]; s.vi = i;
  const XY = (q) => { if (!q) return null; const g = toXYp(q.lon, q.lat); return { x: g.x, y: g.y, h: q.h, yaw: q.yaw, pitch: q.pitch, f: q.f, roll: q.roll || 0 }; };
  s.autoP = XY(saved.auto);
  s.pins = (saved.pins || []).map((q) => { const g = toXYp(q.ll[0], q.ll[1]); return { img: q.img, gnd: [g.x, g.y] }; });
  if (saved.cam) setCamModel(XY(saved.cam), saved.W, saved.H, save, s);
  else { s.camP = null; s.fit = null; s.view = null; buildProj(s); }   // placeholder view (trim saved before calibration): nothing calibrated yet
  if (!save) { s.ptz.ref = saved.thumb ? thumbUnpack(saved.thumb) : null; s.ptz.base = saved.base || 0; s.ptz.alts = (saved.alts || []).map(thumbUnpack); s.ptz.recent = null; }
  if (s === tw) { if (tw.move) moveMarks(); }   // a view switch brings its own pins: rebuild the map handles
}

function buildLines() {
  tw.lines = [];
  const p = tw.camP; if (!p || !A || !A.net) return;
  const LANE = AC.LANE, net = A.net;
  const offLine = (pts, off) => pts.map((q, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    return [q[0] + (dy / L) * off, q[1] - (dx / L) * off];   // + = right of travel
  });
  for (const e of net.list) {
    if (!e.pts.some(([x, y]) => Math.hypot(x - p.x, y - p.y) < 170)) continue;
    const two = /[fr]$/.test(e.id) && net.edges[e.id.slice(0, -1) + (e.id.endsWith('f') ? 'r' : 'f')], nl = e.nl || 1;
    if (two) {
      if (e.id.endsWith('f')) tw.lines.push({ k: 'c', pts: e.pts });
      tw.lines.push({ k: 'e', pts: offLine(e.pts, nl * LANE) });
      for (let i = 1; i < nl; i++) tw.lines.push({ k: 'l', pts: offLine(e.pts, i * LANE) });
    } else {
      tw.lines.push({ k: 'e', pts: offLine(e.pts, (-nl * LANE) / 2) }, { k: 'e', pts: offLine(e.pts, (nl * LANE) / 2) });
      for (let i = 1; i < nl; i++) tw.lines.push({ k: 'l', pts: offLine(e.pts, (-nl * LANE) / 2 + i * LANE) });
    }
  }
  // densify (2 m) so lines clip cleanly at the picture edge / behind the camera
  for (const ln of tw.lines) {
    const out = [];
    for (let i = 0; i + 1 < ln.pts.length; i++) {
      const [ax, ay] = ln.pts[i], [bx, by] = ln.pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
      for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    out.push(ln.pts[ln.pts.length - 1]); ln.pts = out;
  }
}
function refitPins() {   // every fit starts from the auto camera, so the order the warp points were added doesn't matter
  const base = tw.autoP || tw.camP;
  return pinFit(base, tw.pins, tw.view.W, tw.view.H);
}
$('twAuto').onclick = () => (tw.autoBusy ? (cancelAuto(), autoMsg('Auto calibrate cancelled.')) : autoCal());

// ---------- move on map: drag the camera spot and the warp points on the map itself ----------
// The manual fallback for when the picture will not sit right: grab the camera marker to place the pole
// where it really is, grab a warp point (a pinned dot's ground anchor) to bend the view onto it.
// Everything re-fits and redraws while the mouse moves; the release is what saves.
document.head.insertAdjacentHTML('beforeend', `<style>
  .twm { box-sizing: border-box; border-radius: 50%; border: 3px solid #000; cursor: grab; }
  .twm:active { cursor: grabbing; }
  .twm.cam { width: 22px; height: 22px; background: #ff00ff; border-color: #fff; box-shadow: 0 0 0 2px #000, 0 0 8px 3px rgba(255, 0, 255, 0.65); }
  .twm.pin { width: 18px; height: 18px; background: #00d5ff; }
  #twMoveAdd.armed { outline: 2px solid #00d5ff; }
</style>`);
let mvPend = false;
function mvApply() {   // live rebuild during a drag, coalesced to at most one per animation frame
  if (mvPend) return;
  mvPend = true;
  requestAnimationFrame(() => {
    mvPend = false;
    if (!tw.move || !tw.camP || !tw.view) return;
    if (tw.mdrag && tw.mdrag.kind === 'pin' && tw.pins.length) tw.camP = refitPins();
    setCamModel(tw.camP, tw.view.W, tw.view.H, false);
    moveDraw();
  });
}
function moveDragMove(kind, i, mk) {
  if (!tw.move) return;
  const ll = mk.getLngLat(), g = toXYp(ll.lng, ll.lat);
  tw.mdrag = { kind, i };
  if (kind === 'cam') {
    tw.camP.x = g.x; tw.camP.y = g.y;
    if (tw.autoP) { tw.autoP.x = g.x; tw.autoP.y = g.y; }   // the base the warp-point fits start from follows along
  } else {
    if (!tw.pins[i]) return;
    tw.pins[i].gnd = [g.x, g.y];
  }
  mvApply(); moveRay();
}
function moveDragEnd(kind) {
  tw.mdrag = null;
  if (!tw.move || !tw.camP) return;
  const v = tw.views[tw.vi]; if (v) v.manual = true;
  setCamModel(tw.camP, tw.view.W, tw.view.H, true);   // rebuild the ground picture + save
  moveDraw();
  autoMsg(kind === 'cam'
    ? 'Camera moved - the view follows. Drag a cyan warp point to fine-align.'
    : `View re-fitted from ${tw.pins.length} warp point${tw.pins.length === 1 ? '' : 's'}. Saved for this camera.`);
}
function moveDraw() {   // keep every marker on its ground spot (except the one under the mouse)
  if (!tw.move || !A) return;
  for (const m of tw.marks) {
    if (tw.mdrag && tw.mdrag.kind === m.kind && tw.mdrag.i === m.i) continue;
    if (m.kind === 'cam' && tw.camP) m.mk.setLngLat(osmLonLat(A.proj, tw.camP.x, tw.camP.y));
    else if (m.kind === 'pin' && tw.pins[m.i]) m.mk.setLngLat(osmLonLat(A.proj, tw.pins[m.i].gnd[0], tw.pins[m.i].gnd[1]));
  }
}
function moveRay() {   // dashed magenta ray: which way the camera looks, so moving it round is not guesswork
  const src = map.getSource && map.getSource('twMoveRay'); if (!src) return;
  const p = tw.camP;
  if (!tw.move || !p || !A) { src.setData(FC([])); return; }
  const L = 45;
  src.setData(FC([{ type: 'Feature', properties: {}, geometry: { type: 'LineString',
    coordinates: [osmLonLat(A.proj, p.x, p.y), osmLonLat(A.proj, p.x + Math.cos(p.yaw) * L, p.y + Math.sin(p.yaw) * L)] } }]));
}
function seedWarpPins(n = 4) {   // move mode needs warp points to bend the view with; auto/help calibrate leaves none, so plant them on the most visible junctions and curb corners
  const p = tw.camP, V = tw.view; if (!p || !V || !A) return;
  const cand = [];
  for (const j of A.net.junctions || []) { const nd = A.net.nodes[j]; if (nd) cand.push([nd.x, nd.y]); }
  for (const ln of tw.lines) if (ln.k === 'e') for (const i of [6, 15]) { if (ln.pts.length > 2 * i) cand.push(ln.pts[i], ln.pts[ln.pts.length - 1 - i]); }
  const vis = cand.map((g) => ({ g, m: camProj(p, V.W, V.H, g[0], g[1], 0) }))
    .filter(({ g, m }) => m && m.u > 25 && m.u < V.W - 25 && m.v > V.cut + 12 && m.v < V.H - 12 && Math.hypot(g[0] - p.x, g[1] - p.y) < 160);
  tw.pins = [];
  const pick = [];
  while (tw.pins.length < n && vis.length) {   // spread over the picture: take the most isolated candidate each time
    let bi = -1, bd = -1;
    vis.forEach((c, i) => { const d = pick.length ? Math.min(...pick.map((q) => Math.hypot(q.u - c.m.u, q.v - c.m.v))) : c.m.v; if (d > bd) { bd = d; bi = i; } });
    if (bd < 45) break;
    const c = vis.splice(bi, 1)[0];
    tw.pins.push({ gnd: c.g, img: [c.m.u, c.m.v] }); pick.push(c.m);
  }
}
function twMoveClick(e) {   // "+ Add warp point": the next map click plants one wherever the user says a feature they see in the video is
  if (!tw.move || !tw.madd || !tw.camP || !tw.view || !A) return;
  const g = toXYp(e.lngLat.lng, e.lngLat.lat);
  const m = camProj(tw.camP, tw.view.W, tw.view.H, g.x, g.y, 0);
  if (!m) { autoMsg('That spot is outside the camera view - pick somewhere you can see in the video.'); return; }
  const v = tw.views[tw.vi]; if (v) v.manual = true;
  tw.pins.push({ gnd: [g.x, g.y], img: [m.u, m.v] });
  setCamModel(tw.camP, tw.view.W, tw.view.H);
  moveMarks();
  autoMsg(`Warp point added (${tw.pins.length} total) - drag it onto where that spot really is.`);
}
function movePinRemove(i) {
  if (!tw.move || !tw.pins[i]) return;
  const v = tw.views[tw.vi]; if (v) v.manual = true;
  tw.pins.splice(i, 1);
  setCamModel(tw.autoP ? refitPins() : tw.camP, tw.view.W, tw.view.H);
  moveMarks();
  autoMsg(tw.pins.length ? `Warp point removed - ${tw.pins.length} left.` : 'All warp points removed.');
}
function moveMarks() {
  moveClear();
  if (!tw.move || !tw.camP || !A) return;
  const add = (kind, i, ll, cls, title) => {
    const el = document.createElement('div');
    el.className = 'twm ' + cls; el.title = title;
    let lp = null, gone = false;
    const rm = () => { if (!gone) { gone = true; movePinRemove(i); } };   // once: Android fires contextmenu on long-press too
    const noLp = () => { clearTimeout(lp); lp = null; };
    if (kind === 'pin') {
      el.addEventListener('contextmenu', (ev) => { ev.preventDefault(); rm(); });
      el.addEventListener('touchstart', () => { noLp(); lp = setTimeout(rm, 650); }, { passive: true });   // iOS has no contextmenu
      el.addEventListener('touchend', noLp); el.addEventListener('touchcancel', noLp);
    }
    const mk = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' }).setLngLat(ll).addTo(map);
    mk.on('dragstart', noLp);
    mk.on('drag', () => moveDragMove(kind, i, mk));
    mk.on('dragend', () => moveDragEnd(kind));
    tw.marks.push({ kind, i, el, mk });
  };
  add('cam', -1, osmLonLat(A.proj, tw.camP.x, tw.camP.y), 'cam', 'Camera spot - drag to move the camera (its aim stays)');
  tw.pins.forEach((q, i) => add('pin', i, osmLonLat(A.proj, q.gnd[0], q.gnd[1]), 'pin', 'Warp point - drag onto where that spot really is; right-click (or long-press) to remove'));
  moveRay();
}
function moveClear() {
  for (const m of tw.marks) m.mk.remove();
  tw.marks = []; tw.mdrag = null;
  if (map.getSource && map.getSource('twMoveRay')) map.getSource('twMoveRay').setData(FC([]));
}
function moveOpen(on) {
  if (on) adjOpen(false);
  tw.move = !!(on && tw.camP); $('twMoveBox').hidden = !tw.move;
  if (!tw.move) { tw.madd = false; $('twMoveAdd').textContent = '+ Add warp point'; $('twMoveAdd').classList.remove('armed'); map.off('click', twMoveClick); moveClear(); return; }
  helpOpen(false);
  if (tw.calib) { tw.calib = false; $('twCalBox').hidden = true; }
  if (!tw.pins.length) { seedWarpPins(); if (tw.pins.length) setCamModel(tw.camP, tw.view.W, tw.view.H); }   // auto/help calibrate leaves no warp points: plant some so there is something to bend the view with
  map.on('click', twMoveClick);
  moveMarks();
  autoMsg(tw.pins.length
    ? 'Drag the magenta marker to move the camera; drag a cyan warp point onto where that spot really is (right-click removes it). The picture follows live; releasing saves.'
    : 'Drag the magenta marker to move the camera. No warp points fit here - use "+ Add warp point" and click the map.');
}
$('twMove').onclick = () => moveOpen(!tw.move);
$('twMoveDone').onclick = () => moveOpen(false);
$('twMoveAdd').onclick = () => { tw.madd = !tw.madd; $('twMoveAdd').textContent = tw.madd ? 'Click the map...' : '+ Add warp point'; $('twMoveAdd').classList.toggle('armed', tw.madd); autoMsg(tw.madd ? 'Add warp point armed - click the map where a feature you see in the video is.' : 'Add warp point off.'); };
$('twMoveAuto').onclick = () => { if (!tw.autoP) return; const v = tw.views[tw.vi]; if (v) v.manual = false; tw.pins = []; setCamModel(tw.autoP, tw.view.W, tw.view.H); seedWarpPins(); moveMarks(); autoMsg('Back to the auto calibration, with fresh warp points.'); };

// ---------- adjust view: the camera's own parameters, by hand ----------
// Direction is a compass bearing (0 = north); the model's yaw is atan2(dy, dx) in ground metres (+y = north), so bearing = 90 - yaw.
const ADJ = {
  h: { el: 'twAdjH', lab: 'twAdjHv', get: (p) => p.h, set: (p, v) => { p.h = v; }, fmt: (v) => v.toFixed(1) + ' m' },
  yaw: { el: 'twAdjY', lab: 'twAdjYv', get: (p) => (90 - (p.yaw * 180) / Math.PI + 360) % 360,
    set: (p, v) => { p.yaw = ((90 - v) * Math.PI) / 180; }, fmt: (v) => v.toFixed(1) + '°' },
  pitch: { el: 'twAdjP', lab: 'twAdjPv', get: (p) => (p.pitch * 180) / Math.PI,
    set: (p, v) => { p.pitch = (v * Math.PI) / 180; }, fmt: (v) => v.toFixed(1) + '°' },
  roll: { el: 'twAdjR', lab: 'twAdjRv', get: (p) => ((p.roll || 0) * 180) / Math.PI,
    set: (p, v) => { p.roll = (v * Math.PI) / 180; }, fmt: (v) => v.toFixed(1) + '°' },
  fov: { el: 'twAdjF', lab: 'twAdjFv', get: (p, V) => (2 * Math.atan(V.W / 2 / p.f) * 180) / Math.PI,
    set: (p, v, V) => { p.f = V.W / 2 / Math.tan((v * Math.PI) / 360); }, fmt: (v) => v.toFixed(1) + '°' },
};
let adjPend = false;
function adjSync() {   // sliders <- current pose
  const p = tw.camP, V = tw.view; if (!p || !V) return;
  for (const k in ADJ) { const a = ADJ[k], v = a.get(p, V); $(a.el).value = v; $(a.lab).textContent = a.fmt(v); }
}
function adjOpen(on) {
  tw.adj = !!(on && tw.camP); $('twAdjBox').hidden = !tw.adj;
  if (!tw.adj) { lockClear(); return; }
  helpOpen(false); moveOpen(false);
  if (tw.calib) { tw.calib = false; $('twCalBox').hidden = true; }
  ptzMarkSync(); adjSync();
}
function adjApply(save, key) {   // sliders -> pose -> live rebuild (coalesced to one per frame while dragging)
  const p = tw.camP, V = tw.view; if (!tw.adj || !p || !V) return;
  const v = tw.views[tw.vi]; if (v) v.manual = true;   // hand-set aim: machine re-aims never overwrite it
  if (key && tw.locks && tw.locks.length) {   // locked points: move only the dragged slider, re-solve the others around the locks
    const a = ADJ[key]; a.set(p, +$(a.el).value, V); lockSolve(p, V, key); adjSync();
  } else for (const k in ADJ) { const a = ADJ[k], v = +$(a.el).value; a.set(p, v, V); $(a.lab).textContent = a.fmt(v); }
  if (save) { setCamModel(p, V.W, V.H, true); const w = tw.views[tw.vi]; if (w) w.manual = true; saveViews(tw); return; }
  if (adjPend) return;
  adjPend = true;
  requestAnimationFrame(() => { adjPend = false; if (tw.adj && tw.camP) setCamModel(tw.camP, tw.view.W, tw.view.H, false); });
}
// Adjust view never waits on auto-calibration: with no pose yet, stop the auto run and start the sliders from a
// rough pose (listed spot, 10 m mast, facing the nearest road) so a hand calibration can begin at once.
async function adjStart() {
  const c = tw.cam; if (!c) return;
  if (tw.camP) return adjOpen(!tw.adj);
  cancelAuto(); autoMsg('Manual: loading the roads around this camera...');
  if (!(A && A.net && camInArea(c)) && !(await ensureCamArea(c))) return autoMsg('Could not load the roads around this camera.');
  if (tw.cam !== c) return;
  if (tw.camP) { autoMsg('Manual: adjusting the saved calibration.'); return adjOpen(true); }
  const v = $('camV'), W = v.videoWidth || 320, H = v.videoHeight || 240, g = toXYp(c.lon, c.lat);
  // the road estimate (campose.js) when there is one: along the listed road, height/tilt/zoom for that kind of road
  let p = tw.estP && tw.view && tw.view.W === W ? { ...tw.estP } : typeof camPriorPose === 'function' ? camPriorPose(c, A.net, g, W, H) : null;
  if (!p) {
    let best = null;
    for (const e of A.net.list) for (const [x, y] of e.pts) { const d = Math.hypot(x - g.x, y - g.y); if (d > 4 && (!best || d < best.d)) best = { d, x, y }; }
    const yaw = best ? Math.atan2(best.y - g.y, best.x - g.x) : 0, h = 10;
    p = { x: g.x, y: g.y, h, yaw, pitch: Math.atan2(h, 50), roll: 0, f: W / 2 / Math.tan((30 * Math.PI) / 180) };
  }
  tw.autoP = null; tw.pairs = []; tw.pins = [];
  setCamModel(p, W, H, false);
  adjOpen(true);
  autoMsg('Manual: rough start pose (facing along the road it is listed on). Drag Direction first, then Tilt and Zoom, until the lines sit on the paint.');
}
$('twAdj').onclick = adjStart;
$('twAdjDone').onclick = () => adjOpen(false);
$('twAdjAuto').onclick = () => { if (!tw.autoP) return; const v = tw.views[tw.vi]; if (v) v.manual = false; setCamModel(tw.autoP, tw.view.W, tw.view.H); adjSync(); autoMsg('Back to the calibration the machine found.'); };
for (const k in ADJ) {
  $(ADJ[k].el).addEventListener('input', () => adjApply(false, k));
  $(ADJ[k].el).addEventListener('change', () => adjApply(true, k));
}

// ---------- locked points: pin a spot that already lines up; the sliders then pivot around it ----------
// A lock = video pixel + the ground spot it shows under the pose at click time. While locks exist, dragging one
// slider re-solves a few others (least squares, staying as close as possible to where they were) so every locked
// pixel keeps landing on its ground spot. The camera's listed position stays put except when Direction is
// dragged: then the camera orbits the lock(s) (that is the only way a swing can keep them in place).
const LOCK_FREE1 = { h: ['pitch', 'yaw'], fov: ['pitch', 'yaw'], roll: ['pitch', 'yaw'], pitch: ['h', 'yaw'], yaw: ['x', 'y'] };
const LOCK_ALL = ['yaw', 'pitch', 'roll', 'f', 'h'];
const LOCK_SIG = { yaw: 0.03, pitch: 0.03, roll: 0.03, f: 0, h: 1, x: 2, y: 2 };   // prior scale (rad / m; f: 3% of f)
function lockClear() { tw.locks = []; lockMsg(); }
function lockMsg() {
  const n = (tw.locks || []).length; $('twLockClr').disabled = !n;
  $('twLockMsg').textContent = !n ? 'Tip: click a spot in the video that already lines up to lock it. Sliders then pivot around it.'
    : n === 1 ? 'Locked 1 spot (orange). Sliders now pivot around it. Lock a second spot once it lines up too.'
    : 'Locked 2 spots. Each slider now only fixes what is still off. Clicking again replaces the oldest lock.';
}
function lockAdd(e) {
  const p = tw.camP, V = tw.view; if (!p || !V) return;
  const r = vidRect(), u = (e.offsetX - r.ox) / r.k, v = (e.offsetY - r.oy) / r.k;
  if (u < 0 || v < 0 || u > V.W || v > V.H) return;
  const g = camRay(p, V.W, V.H, u, v);
  if (!g || g.r > 400) return autoMsg('That spot is at or above the horizon, so it cannot be locked. Pick a spot on the road.');
  tw.locks = (tw.locks || []).concat([{ img: [u, v], g: [g.x, g.y] }]).slice(-2);
  lockMsg();
}
function lockSolve(p, V, key) {
  const L = tw.locks, free = L.length >= 2 ? LOCK_ALL.filter((k) => k !== (key === 'fov' ? 'f' : key)).concat(key === 'yaw' ? ['x', 'y'] : []) : LOCK_FREE1[key];
  const p0 = { ...p }, sig = (k) => (k === 'f' ? 0.03 * p0.f : LOCK_SIG[k]);
  const res = (q) => {
    const out = [];
    for (const l of L) { const z = camProj(q, V.W, V.H, l.g[0], l.g[1], 0); if (!z) { out.push(1e3, 1e3); continue; } out.push(z.u - l.img[0], z.v - l.img[1]); }
    for (const k of free) out.push((0.02 * ((q[k] || 0) - (p0[k] || 0))) / sig(k));   // gentle pull: change the others as little as possible
    return out;
  };
  const cost = (r) => r.reduce((s, x) => s + x * x, 0);
  let q = { ...p }, r0 = res(q), c0 = cost(r0), lam = 1e-3;
  for (let it = 0; it < 30 && c0 > 1e-6; it++) {
    const J = free.map((k) => { const e = 1e-4 * sig(k) * 10, t = { ...q, [k]: (q[k] || 0) + e }; return res(t).map((x, i) => (x - r0[i]) / e); });
    const n = free.length, A = free.map((_, i) => free.map((_, j) => J[i].reduce((s, x, m) => s + x * J[j][m], 0))), b = free.map((_, i) => -J[i].reduce((s, x, m) => s + x * r0[m], 0));
    let ok = false;
    for (let tries = 0; tries < 8 && !ok; tries++) {
      const M = A.map((row, i) => row.map((x, j) => x + (i === j ? lam * (A[i][i] + 1e-9) : 0)).concat([b[i]]));
      for (let i = 0; i < n; i++) {   // Gaussian elimination, partial pivot
        let piv = i; for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[piv][i])) piv = k;
        [M[i], M[piv]] = [M[piv], M[i]];
        for (let k = i + 1; k < n; k++) { const f = M[k][i] / (M[i][i] || 1e-12); for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j]; }
      }
      const d = new Array(n).fill(0);
      for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * d[j]; d[i] = s / (M[i][i] || 1e-12); }
      const t = { ...q }; free.forEach((k, i) => { t[k] = (t[k] || 0) + d[i]; });
      if (t.h < 1 || t.f < 20 || Math.abs(t.pitch) > 1.5) { lam *= 10; continue; }
      const rt = res(t), ct = cost(rt);
      if (ct < c0) { q = t; r0 = rt; c0 = ct; lam = Math.max(1e-7, lam / 10); ok = true; } else lam *= 10;
    }
    if (!ok) break;
  }
  for (const k of free) p[k] = q[k];
}
$('twLockClr').onclick = lockClear;

// ---------- Snap: rough slider aim -> exact. serve.js /snap runs snap.py (learned feature matcher, local CPU): it renders
// the aerial photo through the current aim, matches it to the video, solves the aim from the matched points, repeats.
async function aerialFor(p) {   // the same z19 mosaic groundLoad uses, as a JPEG + pixel -> local-meter affine
  const z = 19, n = 256 * 2 ** z, R = LC.R + 30;
  const [lon, lat] = osmLonLat(A.proj, p.x, p.y);
  const gx = ((lon + 180) / 360) * n, gy = ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const mpp = (156543.03 * Math.cos((lat * Math.PI) / 180)) / 2 ** z, rp = R / mpp;
  const tx0 = Math.floor((gx - rp) / 256), tx1 = Math.floor((gx + rp) / 256), ty0 = Math.floor((gy - rp) / 256), ty1 = Math.floor((gy + rp) / 256);
  const cv = document.createElement('canvas'); cv.width = (tx1 - tx0 + 1) * 256; cv.height = (ty1 - ty0 + 1) * 256;
  const c = cv.getContext('2d'), jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) jobs.push(new Promise((ok) => {
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => { c.drawImage(im, (tx - tx0) * 256, (ty - ty0) * 256); ok(1); }; im.onerror = () => ok(0);
    im.src = AERIAL.replace('{z}', z).replace('{y}', ty).replace('{x}', tx);
  }));
  const got = (await Promise.all(jobs)).reduce((a, b) => a + b, 0);
  if (got < jobs.length * 0.7) throw new Error('aerial photo tiles did not load');
  const ll = (px, py) => { const X = tx0 * 256 + px, Y = ty0 * 256 + py; return [(X / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * Y) / n))) * 180) / Math.PI]; };
  const P = (px, py) => { const [lo, la] = ll(px, py), g = toXYp(lo, la); return [g.x, g.y]; };
  const o = P(0, 0), ex = P(cv.width, 0), ey = P(0, cv.height);
  return { jpg: cv.toDataURL('image/jpeg', 0.9), aff: [(ex[0] - o[0]) / cv.width, (ey[0] - o[0]) / cv.height, o[0], (ex[1] - o[1]) / cv.width, (ey[1] - o[1]) / cv.height, o[1]] };
}
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
let snapBusy = false, snapPrev = null;
// Snap test (Justin, Dec 16; off by default, PC only): full-size picture + a second try that also changes zoom
// (calbench benchsnapreach.js: from pole-mark picks, zoom tries take Snap's reach from 62% to 83%)
const snapPlus = () => !window.T98_STATIC && localStorage.getItem('twin:snapPlus') === '1';
$('twSnapPlus').checked = snapPlus();
$('twSnapPlus').onchange = () => localStorage.setItem('twin:snapPlus', $('twSnapPlus').checked ? '1' : '0');
async function snapAim(o = {}) {   // o.auto: run by itself after a pick (Auto Snap test): plain Snap, answer dropped if the aim changed meanwhile
  const auto = o.auto === true, p = tw.camP, V = tw.view, pg = PLANE_GEN, cam0 = tw.cam, s0 = p && JSON.stringify(p);
  const msg = (t) => { $('twSnapMsg').textContent = t; if (auto) autoMsg(t); };
  if (snapBusy || !p || !V) return;
  snapBusy = true; $('twAdjSnap').disabled = true;
  try {
    msg(auto ? 'Auto Snap: lining the picked direction up with the aerial photo...' : 'Snap: grabbing a few video frames...');
    const frames = []; let fr0 = null, plus = !auto && snapPlus();
    const vv = vidOf(tw), fw = plus && vv && vv.videoWidth > PZ.W ? Math.min(960, vv.videoWidth) : PZ.W;
    for (let k = 0; k < 5; k++) {
      const fr = grabFrame(tw, fw);
      if (fr && (!fr0 || fr.W === fr0.W)) { fr0 = fr0 || fr; frames.push(b64(new Uint8Array(fr.rgba.buffer.slice(0)))); }
      if (k < 4) await new Promise((ok) => setTimeout(ok, 500));
    }
    if (!fr0) throw new Error('no video picture (is the stream playing?)');
    msg('Snap: loading the aerial photo...');
    const aer = await aerialFor(p);
    msg(window.T98_STATIC ? 'Snap: matching on this device (can take a minute or two on a phone)...' : (plus ? 'Snap test: matching the full-size video to the aerial, also trying zooms (about 1-2 min)...' : 'Snap: matching the video to the aerial (10-40 s)...'));
    const k = fr0.W / V.W, p0 = { x: p.x, y: p.y, h: p.h, yaw: p.yaw, pitch: p.pitch, roll: p.roll || 0, f: p.f * k };
    const r = await fetch('snap', { method: 'POST', body: JSON.stringify({ W: fr0.W, H: fr0.H, top: fr0.top, frames, aerial: aer.jpg, aff: aer.aff, p: p0, plus: plus && fr0.W > PZ.W }) }).then((x) => x.json());
    if (r.error) throw new Error(r.error);
    if (auto && (tw.cam !== cam0 || tw.camP !== p || JSON.stringify(p) !== s0)) return msg('Auto Snap: the aim changed while it ran, so its answer was not used.');
    if (!r.ok) { msg(auto ? `Auto Snap couldn't lock on (${r.inliers} matching points), so the picked direction stays. Point where it looks... or Adjust view... nudges it.` : `Snap couldn't lock on (${r.inliers} matching points, needs 20). Get the sliders closer - especially Direction and Zoom - and try again.`); return; }
    snapPrev = { ...p };
    const q = r.p; Object.assign(p, { x: q.x, y: q.y, h: q.h, yaw: q.yaw, pitch: q.pitch, roll: q.roll, f: q.f / k });
    const v = tw.views[tw.vi]; if (v) v.manual = true;   // treat like a hand-set aim
    if (pg !== PLANE_GEN) return msg('The map area changed during Snap - try again.');
    setCamModel(p, V.W, V.H, true); adjSync(); $('twAdjSnapUndo').disabled = false;
    msg(`${auto ? 'Auto Snap: snapped' : 'Snapped'}: ${r.inliers} matching points (${(r.ms / 1000).toFixed(0)} s)${r.inliers < 40 ? ' - weak lock, check it by eye' : ''}. ${auto ? 'If it looks worse, Adjust view... has Undo snap.' : 'Undo snap if it looks worse.'}`);
  } catch (err) { msg((auto ? 'Auto Snap failed, so the picked direction stays: ' : 'Snap failed: ') + (err.message || err)); }
  finally { snapBusy = false; $('twAdjSnap').disabled = false; }
}
$('twAdjSnap').onclick = snapAim;
// ---------- Match map view: the user turns/tilts the MAP until it looks like the video, then the map camera -> aim.
// Direction = map bearing (exact: road directions on screen don't depend on how high the viewer is). Tilt and zoom
// come from where the map center and the map's bottom edge land on the ground, seen from the camera's own spot and
// height (the map's virtual camera is much higher than a pole, so its pitch itself is not used).
// Bench (calbench/mapbench.js, 55 cams, distances off +-20 %): tilt/zoom come out close; the result hinges on the heading
// (within 5 deg: 4-5/9 land <= 20 px). Paint fit / Snap afterwards were coin flips (helped 24, hurt 23; Snap locked 1/23),
// so no automatic refine here - the user nudges Direction.
async function mapMatch() {
  const c = tw.cam; if (!c) return;
  if (!tw.camP) { await adjStart(); if (!tw.camP || tw.cam !== c) return; }
  cancelAuto();   // a running auto-aim would overwrite the hand aim
  const p = { ...tw.camP }, cvV = $('camV'), V = tw.view || { W: cvV.videoWidth || 320, H: cvV.videoHeight || 240 }, D = Math.PI / 180;
  const yaw = (90 - map.getBearing()) * D, cv = map.getCanvas(), w = cv.clientWidth, h = cv.clientHeight;
  const along = (ll) => { const g = toXYp(ll.lng, ll.lat); return (g.x - p.x) * Math.cos(yaw) + (g.y - p.y) * Math.sin(yaw); };
  const dc = along(map.getCenter()), db = along(map.unproject([w / 2, h - 1]));
  if (!(dc > 3)) return autoMsg('Match map view: first turn the map so it faces the way the camera looks, and put what the middle of the video shows in the middle of the map (ahead of the camera).');
  const pitch = Math.atan2(p.h, dc);
  let fov = 60;
  if (db > 0.5 && db < dc * 0.95) fov = (2 * Math.atan((V.W / V.H) * Math.tan(Math.atan2(p.h, db) - pitch))) / D;   // map bottom = picture bottom
  fov = Math.min(115, Math.max(5, fov));
  Object.assign(p, { yaw, pitch, roll: 0, f: V.W / 2 / Math.tan((fov * D) / 2) });
  const v = tw.views[tw.vi]; if (v) v.manual = true;
  lockClear(); setCamModel(p, V.W, V.H, true); adjOpen(true); adjSync();
  autoMsg(`Matched the map: compass ${Math.round(((90 - yaw / D) % 360 + 360) % 360)}\u00b0, tilt ${(pitch / D).toFixed(0)}\u00b0, zoom ${fov.toFixed(0)}\u00b0. Nudge Direction until the lines sit on the paint (1\u00b0 \u2248 6 px), then Done. Snap is optional.`);
}
$('twAdjMap').onclick = mapMatch;
$('twAdjSnapUndo').onclick = () => {
  if (!snapPrev || !tw.camP) return;
  Object.assign(tw.camP, snapPrev); snapPrev = null; $('twAdjSnapUndo').disabled = true;
  setCamModel(tw.camP, tw.view.W, tw.view.H, true); adjSync(); $('twSnapMsg').textContent = 'Back to the aim from before Snap.';
};

// ---------- traffic line opacity: the drawn roads/lanes sit on top of the camera's video; fade them out of the way ----------
function linesOpApply(save) {
  const v = +$('twLinesOp').value / 100;
  $('twLinesOpv').textContent = Math.round(v * 100) + '%';
  if (map.getLayer('roads')) map.setPaintProperty('roads', 'line-opacity', v);
  if (map.getLayer('lanes')) map.setPaintProperty('lanes', 'line-opacity', v);
  if (save) localStorage.setItem('twin:linesOp', String(v));
}
$('twLinesOp').addEventListener('input', () => linesOpApply(false));
$('twLinesOp').addEventListener('change', () => linesOpApply(true));
{   // restore the saved fade; the line layers only exist once the style has loaded, so apply then
  const saved = localStorage.getItem('twin:linesOp');
  if (saved != null && +saved >= 0 && +saved <= 1) $('twLinesOp').value = String(Math.round(+saved * 100));
  $('twLinesOpv').textContent = $('twLinesOp').value + '%';
  mapReady.then(() => linesOpApply(false));
}

// ---------- the picture laid on the ground (WebGL warp into a MapLibre canvas source) ----------
// One WebGL context does the warp for every camera; each camera's ground picture is a plain 2D canvas it's copied into.
const VS = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }';
const FSH = `precision highp float;
uniform sampler2D tex; uniform mat3 Hi; uniform vec4 box; uniform vec2 cs; uniform vec3 img; uniform float op; uniform float gain;
uniform vec2 tp[4]; uniform float tn;   // trim shape corners in ground meters; tn = 0: no trim
void main(){
  vec2 f = gl_FragCoord.xy / cs;
  vec3 g = vec3(box.x + f.x * (box.z - box.x), box.y + f.y * (box.w - box.y), 1.0);
  if (tn > 0.5) {   // even-odd test against the (rotated / free-corner) trim shape
    bool inside = false;
    for (int i = 0; i < 4; i++) {
      vec2 a = tp[i], b = tp[i == 0 ? 3 : i - 1];
      if ((a.y > g.y) != (b.y > g.y) && g.x < (b.x - a.x) * (g.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    if (!inside) discard;
  }
  vec3 q = Hi * g;
  if (q.z <= 0.0) discard;
  vec2 uv = q.xy / q.z;
  if (uv.y < img.z || uv.x < 0.0 || uv.y < 0.0 || uv.x > img.x || uv.y > img.y) discard;
  gl_FragColor = vec4(texture2D(tex, uv / img.xy).rgb * gain, 1.0) * op;
}`;
let WARP = null;
function warpGL() {
  if (WARP && !WARP.gl.isContextLost()) return WARP;
  const cv = document.createElement('canvas'), gl = cv.getContext('webgl', { premultipliedAlpha: true, preserveDrawingBuffer: true });
  const sh = (t, src) => { const o = gl.createShader(t); gl.shaderSource(o, src); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FSH)); gl.linkProgram(pr); gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const ap = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(ap); gl.vertexAttribPointer(ap, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  const u = (n) => gl.getUniformLocation(pr, n);
  return (WARP = { gl, cv, Hi: u('Hi'), box: u('box'), cs: u('cs'), img: u('img'), op: u('op'), gain: u('gain'), tp: u('tp'), tn: u('tn') });
}
// per-camera "Video on map" (0-100, saved per camera; 0 = Off: not drawn, not auto-aligned, not used by live traffic)
const camOp = (s) => { if (!s || !s.cam) return 75; const v = localStorage.getItem('camOp:' + s.cam.name); return v === null ? 75 : +v; };
const camOff = (s) => camOp(s) === 0;
$('twShowAim').checked = localStorage.getItem('twin:showAim') !== '0';   // on unless unticked (Justin: dimming hides the misses)
$('twShowAim').onchange = () => { localStorage.setItem('twin:showAim', $('twShowAim').checked ? '1' : '0'); aimDraw.key = null; projDim(tw);
  if (window.FLEET) for (const q of FLEET.cams.values()) projDim(q); lockLine(); };
function camOpShow() { const v = camOp(tw); $('twOp').value = v; $('twOpv').textContent = v ? v + '%' : 'Off'; }
$('twOp').oninput = () => {
  if (!tw.cam) return;
  const was = camOp(tw), v = +$('twOp').value;
  localStorage.setItem('camOp:' + tw.cam.name, String(v)); $('twOpv').textContent = v ? v + '%' : 'Off';
  if (typeof sharedCalSync === 'function') sharedCalSync();   // PC: the Off setting goes to the phone with the calibration
  if (!was !== !v) buildProj(tw);   // turned off / back on: drop or make the map picture
  else if (tw.proj) tw.proj.t = -1;  // redraw the current frame at the new strength (paused video too)
};
// How strongly a ground picture is drawn: dimmed while a possible PTZ move is checked, and while the camera is only
// placed from the road it is on (estimate, campose.js) rather than lined up with the paint.
// The camera open in the window is never dimmed: Justin lines cameras up by hand against it, and a faded picture made
// that impossible (2026-12-16). Only the background cameras on the map dim.
const projOp = (s) => (s === tw || aimShown() ? 1 : s.ptz && s.ptz.held ? 0.35 : s.estP ? 0.55 : 1);   // Show aim (default on): never dimmed
// "Show aim": the open camera's picture at full strength however unsure, with its outline, a heading arrow and,
// in the status line, its heading in degrees and why that aim is the one in use (2026-12-16, asked for by Justin)
const aimShown = () => { const b = $('twShowAim'); return !!(b && b.checked); };
function aimPose(s = tw) { const V = s.view || (s.ptz && s.ptz.held && s.ptz.held.view); return (V && V.pose) || s.camP || s.estP || null; }
function aimWhy(s = tw) {
  const v = s.camP ? s.views[s.vi] : null, P = s.ptz || {};
  if (P.lost) return 'LOW CONFIDENCE - a re-aim was refused or unsure; last good view kept';
  if (P.held) return 'LOW CONFIDENCE - the picture no longer matches this view; it is kept until the camera can be lined up again';
  if (s.estP && !s.camP) return 'LOW CONFIDENCE - road guess from the map (no saved view)';
  if (!v) return 'not lined up';
  if (v.manual) return 'your hand-set view';
  const how = v.via === 'bank' ? 're-aimed from a saved picture' : v.via === 'paint' ? 'fitted to the road paint' : v.via === 'weak' ? 'weak paint fit' : 'auto calibrated';
  return (viewUntrusted(v, s) ? 'LOW CONFIDENCE - ' : '') + how + (viewUntrusted(v, s) ? ' (made at night, too wide or facing away from your views)' : '');
}
function aimDraw() {
  const src = map.getSource && map.getSource('twAim'); if (!src) return;
  const p = aimShown() && tw.cam && A ? aimPose(tw) : null, V = tw.view || (tw.ptz && tw.ptz.held && tw.ptz.held.view);
  const key = p ? [p.x, p.y, p.yaw, p.pitch, p.f, V && V.W].map((n) => (n || 0).toFixed(3)).join() : '';
  if (aimDraw.key === key) return; aimDraw.key = key;
  if (!p) { src.setData(FC([])); return; }
  const LL = (x, y) => osmLonLat(A.proj, x, y), R = 180, f = [];
  const W = (V && V.W) || 2 * p.f, H = (V && V.H) || 0.75 * W, cut = V && V.cut != null ? V.cut : 0;
  const Hm = V ? twInv(camHi(p, W, H)) : null;
  if (Hm) {   // footprint: the picture's edge below the horizon, out to R meters at most
    const ring = [], edge = [];
    for (let i = 0; i <= 12; i++) edge.push([(W * i) / 12, H]);
    for (let i = 0; i <= 12; i++) edge.push([W, H - ((H - cut - 1) * i) / 12]);
    for (let i = 0; i <= 12; i++) edge.push([W - (W * i) / 12, cut + 1]);
    for (let i = 0; i <= 12; i++) edge.push([0, cut + 1 + ((H - cut - 1) * i) / 12]);
    for (const [u, v] of edge) {
      const g = applyH(Hm, u, v); let dx = g.x - p.x, dy = g.y - p.y;
      if (!(g.w > 0) || !isFinite(dx)) continue;
      const d = Math.hypot(dx, dy); if (d > R) { dx *= R / d; dy *= R / d; }
      ring.push(LL(p.x + dx, p.y + dy));
    }
    if (ring.length > 2) { ring.push(ring[0]); f.push({ type: 'Feature', properties: { k: 'out' }, geometry: { type: 'LineString', coordinates: ring } }); }
  }
  const c = Math.cos(p.yaw), sn = Math.sin(p.yaw), L = 70, tip = [p.x + c * L, p.y + sn * L];
  const head = (a) => LL(tip[0] - 14 * Math.cos(p.yaw + a), tip[1] - 14 * Math.sin(p.yaw + a));
  f.push({ type: 'Feature', properties: { k: 'arrow' }, geometry: { type: 'LineString', coordinates: [LL(p.x, p.y), LL(...tip)] } });
  f.push({ type: 'Feature', properties: { k: 'arrow' }, geometry: { type: 'LineString', coordinates: [head(0.45), LL(...tip), head(-0.45)] } });
  src.setData(FC(f));
}
const GLIDE_MS = 700;   // a new aim slides to its place over this long instead of jumping
// the ground box + warp numbers for view V (H: picture -> ground), the trim applied; null if the trim cuts it all away
const PROJ_REACH = 250;   // meters
function projGeom(s, V, H) {
  const v0 = V.cut;   // pixels above the horizon cut are not ground
  const pts = [[0, v0], [V.W, v0], [V.W, V.H], [0, V.H], [V.W / 2, v0]].map(([u, v]) => applyH(H, u, v)).filter((g) => g.w > 0);
  if (!pts.length) return null;
  const xs = pts.map((g) => g.x), ys = pts.map((g) => g.y);
  let box = [Math.min(...xs) - 2, Math.min(...ys) - 2, Math.max(...xs) + 2, Math.max(...ys) + 2];
  // never further than PROJ_REACH from the camera: a flat tilt otherwise smears the picture to the horizon across whole
  // neighbourhoods (I-66 MM 61.6 EB night guess, 2026-12-16). Far off the picture is too blurred to be any use anyway.
  const cp = V.pose || s.camP || s.estP;
  if (cp && cp.x != null) box = [Math.max(box[0], cp.x - PROJ_REACH), Math.max(box[1], cp.y - PROJ_REACH), Math.min(box[2], cp.x + PROJ_REACH), Math.min(box[3], cp.y + PROJ_REACH)];
  if (box[2] - box[0] < 1 || box[3] - box[1] < 1) return null;
  const tr = trimRect(s);   // the user's map-space keep-rectangle cuts the projection: intersect, or drop entirely
  if (tr) {
    box = [Math.max(box[0], tr.x0), Math.max(box[1], tr.y0), Math.min(box[2], tr.x1), Math.min(box[3], tr.y1)];
    if (box[2] - box[0] < 1 || box[3] - box[1] < 1) return null;
  }
  const Hi = V.Hi;   // row-major 3x3 -> GLSL column-major
  return { box, Hi: [Hi[0], Hi[3], Hi[6], Hi[1], Hi[4], Hi[7], Hi[2], Hi[5], Hi[8]], img: [V.W, V.H, V.cut],
    tp: tr ? [].concat(...tr.P.slice(0, 4)) : [0, 0, 0, 0, 0, 0, 0, 0], tn: tr ? 1 : 0 };
}
const projCorners = (box) => { const ll = (x, y) => osmLonLat(A.proj, x, y); return [ll(box[0], box[3]), ll(box[2], box[3]), ll(box[2], box[1]), ll(box[0], box[1])]; };
function projApply(s, id, geo) {   // move an existing ground picture in place (no new layer, so no flash)
  const P = s.proj; Object.assign(P, { box: geo.box, Hi: geo.Hi, img: geo.img, tp: geo.tp, tn: geo.tn, t: -1 });   // t -1: redraw even a paused frame
  const ar = (geo.box[2] - geo.box[0]) / (geo.box[3] - geo.box[1]), sz = Math.max(P.cv.width, P.cv.height);
  if (Math.abs(Math.log(ar / (P.cv.width / P.cv.height))) > 0.4) {   // the footprint changed shape a lot: keep the canvas's pixels square-ish
    P.cv.width = ar >= 1 ? sz : Math.max(16, Math.round(sz * ar)); P.cv.height = ar >= 1 ? Math.max(16, Math.round(sz / ar)) : sz;
  }
  const src = map.getSource(id);
  if (src) { src.setCoordinates(projCorners(geo.box)); if (src.play) src.play(); }   // a frozen (paused) source re-reads the canvas once
}
// glide only for machine aims: while the user drags sliders, warp points or a trim, the picture must follow at once
const projGlideOK = (s) => !(s === tw && (tw.adj || tw.move || tw.calib || tw.trimMode));
function poseMoved(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y) > 0.3 || Math.abs(a.h - b.h) > 0.3 || Math.abs(Math.log(a.f / b.f)) > 0.01 ||
    Math.abs(a.pitch - b.pitch) > 0.004 || Math.abs((a.roll || 0) - (b.roll || 0)) > 0.004 || Math.abs(Math.atan2(Math.sin(a.yaw - b.yaw), Math.cos(a.yaw - b.yaw))) > 0.004;
}
function poseLerp(a, b, e) {
  const L = (k) => a[k] + (b[k] - a[k]) * e, dy = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
  return { x: L('x'), y: L('y'), h: L('h'), pitch: L('pitch'), roll: (a.roll || 0) + ((b.roll || 0) - (a.roll || 0)) * e, yaw: a.yaw + dy * e, f: a.f * Math.pow(b.f / a.f, e) };
}
// opening a camera: any background picture of it, or of another camera on the same pole, comes off the map now
function dropPoleTwins(c) {
  if (typeof FLEET === 'undefined' || !c || !A || !A.proj) return;
  const a = c.lon != null ? toXYp(c.lon, c.lat) : null;
  for (const q of FLEET.cams.values()) {
    if (!q.proj || !q.cam) continue;
    const b = q.cam.lon != null ? toXYp(q.cam.lon, q.cam.lat) : null;
    if (q.cam.name === c.name || (a && b && Math.hypot(a.x - b.x, a.y - b.y) < 40)) buildProj(q);
  }
}
function buildProj(s = tw) {   // (re)make camera s's ground picture; the fleet's are only shown when s.show
  const id = s === tw ? 'twProj' : s.layer;
  const drop = () => { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); s.proj = null; };
  if (!s.view || !s.fit || (s !== tw && !s.show) || !camOp(s)) return drop();   // Off for this camera: nothing on the map
  // one picture per camera: the background copy of the camera open in the window never draws (Justin saw two at once on
  // I-395 MM 6.2 NB and I-66 MM 61.6 EB, 2026-12-16)
  if (s !== tw && tw.cam && s.cam && tw.cam.name === s.cam.name) return drop();
  // ...and neither does another listed camera on the same pole (VDOT lists some spots twice, under other names: a
  // second picture fanned beside RT-617 MM 3.9 SB's in the window, 2026-12-16)
  if (s !== tw && tw.cam && s.cam && tw.cam.lon != null && s.cam.lon != null && A && A.proj) {
    const a = toXYp(tw.cam.lon, tw.cam.lat), b = toXYp(s.cam.lon, s.cam.lat);
    if (Math.hypot(a.x - b.x, a.y - b.y) < 40) return drop();
  }
  const V = s.view, geo = projGeom(s, V, s.fit.H);
  if (!geo) return drop();
  const P0 = s.proj, live = P0 && map.getSource(id) && map.getLayer(id), to = V.pose || null;
  const who = s.cam && s.cam.name;   // another camera opened in the window: start fresh, never glide from the last one
  if (live && P0.W === V.W && P0.H === V.H && P0.who === who) {   // already on the map: move it rather than make it again
    const from = P0.anim ? P0.cur : P0.pose;
    if (from && to && P0.gen === PLANE_GEN && projGlideOK(s) && poseMoved(from, to)) {
      P0.anim = { a: from, b: to, t0: performance.now(), end: geo };   // projAnim slides it there, frame by frame
    } else { P0.anim = null; projApply(s, id, geo); }
    P0.pose = to; P0.cur = to; P0.gen = PLANE_GEN;
    try { map.setPaintProperty(id, 'raster-opacity', projOp(s)); } catch (e) {}
    return;
  }
  drop();
  const box = geo.box, cv = document.createElement('canvas'), sz = s === tw ? 1024 : 768, ar = (box[2] - box[0]) / (box[3] - box[1]);
  cv.width = ar >= 1 ? sz : Math.round(sz * ar); cv.height = ar >= 1 ? Math.round(sz / ar) : sz;
  s.proj = { cv, ctx: cv.getContext('2d'), ...geo, t: -1, pose: to, cur: to, gen: PLANE_GEN, W: V.W, H: V.H, anim: null, who };
  try {
    map.addSource(id, { type: 'canvas', canvas: cv, animate: true, coordinates: projCorners(box) });
    // fades in rather than popping up; later opacity changes (dim / estimate -> lined up) fade the same way
    map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0, 'raster-opacity': 0, 'raster-opacity-transition': { duration: 500, delay: 0 } } }, 'roads');
    requestAnimationFrame(() => { try { if (map.getLayer(id)) map.setPaintProperty(id, 'raster-opacity', projOp(s)); } catch (e) {} });
  } catch (e) {
    // style not up yet (page just opened): retry when the map next idles instead of throwing.
    // NOTE: map.isStyleLoaded() must NOT be the gate - it stays false while aerial tiles load or after a pan,
    // which would starve the overlay exactly when cameras are opened.
    if (!buildProj.retry) { buildProj.retry = 1; map.once('idle', () => { buildProj.retry = 0; buildProj(s); }); }
  }
}
function projAnim(s) {   // every animation frame: one step of a glide in progress (ease in-out)
  const P = s.proj, a = P && P.anim;
  if (!a) return;
  const id = s === tw ? 'twProj' : s.layer;
  if (P.gen !== PLANE_GEN || !map.getSource(id)) { P.anim = null; return; }
  const k = Math.min(1, (performance.now() - a.t0) / GLIDE_MS), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  if (k >= 1) { P.anim = null; P.cur = a.b; projApply(s, id, a.end); return; }
  const q = poseLerp(a.a, a.b, e), Hi = camHi(q, P.W, P.H), Hm = twInv(Hi);
  if (!Hm) return;
  P.cur = q;
  const geo = projGeom(s, { Hi, W: P.W, H: P.H, cut: horizonCut({ H: Hm }, P.W, P.H) }, Hm);
  if (geo) projApply(s, id, geo);
}
function drawProj(s, v) {   // warp the current video frame onto s's ground picture (only when there is a new frame)
  const P = s.proj;
  if (!P || v.readyState < 2 || v.currentTime === P.t) return;
  P.t = v.currentTime;
  try {
    const G = warpGL(), gl = G.gl, { cv } = P;
    if (G.cv.width !== cv.width || G.cv.height !== cv.height) { G.cv.width = cv.width; G.cv.height = cv.height; }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v);
    gl.uniformMatrix3fv(G.Hi, false, P.Hi); gl.uniform4fv(G.box, P.box); gl.uniform2fv(G.cs, [cv.width, cv.height]);  gl.uniform3fv(G.img, P.img);
    gl.uniform1f(G.op, camOp(s) / 100);
    gl.uniform2fv(G.tp, P.tp); gl.uniform1f(G.tn, P.tn);
    // auto-exposure: night feeds are near-black on the map, so lift them toward a mid mean.
    // Measured on a 64x48 downscale (cheap), smoothed per camera so PTZ swings don't flicker.
    // (the readback stalls the GPU, so it is measured at most twice a second per camera)
    const now = performance.now();
    if (!(now - (s.gainT || 0) < 500)) { s.gainT = now; s.gainV = frameGain(s, v); }
    gl.uniform1f(G.gain, s.gainV);
    gl.viewport(0, 0, cv.width, cv.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    P.ctx.clearRect(0, 0, cv.width, cv.height); P.ctx.drawImage(G.cv, 0, 0);
  } catch (err) { s.proj = null; say(s, 'Cannot lay this video on the map: ' + err.message); }
}
const LUM = { cv: null, ctx: null };
function frameGain(s, v) {   // exposure multiplier so a dark frame lands near mid-grey; 1 for daylight
  try {
    if (!LUM.cv) { LUM.cv = document.createElement('canvas'); LUM.cv.width = 64; LUM.cv.height = 48; LUM.ctx = LUM.cv.getContext('2d', { willReadFrequently: true }); }
    LUM.ctx.drawImage(v, 0, 0, v.videoWidth || 64, v.videoHeight || 48, 0, 0, 64, 48);
    const d = LUM.ctx.getImageData(0, 0, 64, 48).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    const L = sum / (d.length / 4) / 255;
    s.lum = s.lum === undefined || s.lum < 0 ? L : s.lum * 0.85 + L * 0.15;
    return Math.min(4, Math.max(1, 0.45 / Math.max(s.lum, 0.02)));
  } catch (e) { return 1; }   // tainted frame or no 2D readback: leave exposure alone
}

// ---------- trim: drag a keep-rectangle on the live picture ----------
$('twTrim').onclick = () => {
  tw.trimMode = !tw.trimMode;
  $('twTrimBox').hidden = !tw.trimMode;
  if (!tw.trimMode) tw.tdrag = null;
  map.dragPan[tw.trimMode ? 'disable' : 'enable']();   // while trimming, dragging edits the shape instead of panning
  trimHelp();
  updateTrimLayer();
};
function trimHelp(m) {
  $('twTrimMsg').textContent = m || (tw.trim
    ? 'Drag a corner to move it, the round handle to rotate, inside the shape to slide it. [ and ] rotate 1 degree (Shift: 5). Drag outside it to start over.'
    : 'Drag a rectangle on the map over the projected video. Then rotate it with the round handle and drag any corner to fit the road exactly. What is outside is cut from the projection; the video window keeps the full frame.');
}
$('twTrimDone').onclick = () => { tw.trimMode = false; tw.tdrag = null; $('twTrimBox').hidden = true; map.dragPan.enable(); map.getCanvas().style.cursor = ''; updateTrimLayer(); };
$('twTrimReset').onclick = () => {
  tw.trim = null; buildProj(tw); saveViews(tw); updateTrimLayer();
  trimHelp('Trim reset - the whole projection is back. Drag a new rectangle to trim again.');
};
// local east/north meters around a lon/lat origin (shape edits are done in meters so rotating keeps right angles)
const trimM = (o, q) => [(q[0] - o[0]) * 111320 * Math.cos((o[1] * Math.PI) / 180), (q[1] - o[1]) * 110540];
const trimL = (o, m) => [o[0] + m[0] / (111320 * Math.cos((o[1] * Math.PI) / 180)), o[1] + m[1] / 110540];
const trimCenter = (P) => [P.reduce((a, q) => a + q[0], 0) / P.length, P.reduce((a, q) => a + q[1], 0) / P.length];
function trimRotHandle(P) {   // lon/lat of the rotate handle: past the middle of the edge P[2]-P[3], away from the center
  const c = trimCenter(P), m = [(P[2][0] + P[3][0]) / 2, (P[2][1] + P[3][1]) / 2], d = trimM(c, m), L = Math.hypot(...d) || 1;
  const px = 34 * (40075016 * Math.cos((c[1] * Math.PI) / 180)) / (512 * 2 ** map.getZoom());   // ~34 screen px out
  return trimL(c, [d[0] * (1 + px / L), d[1] * (1 + px / L)]);
}
function trimRotate(deg) {   // rotate the shape about its center
  const P = trimLL(tw.trim); if (!P) return;
  const c = trimCenter(P), r = (deg * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
  tw.trim = { poly: P.map((q) => { const [x, y] = trimM(c, q); return trimL(c, [x * cs - y * sn, x * sn + y * cs]); }) };
}
function trimSet() {   // after an edit: re-cut the projection, save, report
  buildProj(tw); saveViews(tw); updateTrimLayer();
  const tr = trimRect();
  if (!tr) return trimHelp('Kept shape saved. It cuts the projection once an area is anchored here.');
  let a = 0; for (let i = 0, j = 3; i < 4; j = i++) a += tr.P[j][0] * tr.P[i][1] - tr.P[i][0] * tr.P[j][1];
  const P = trimLL(tw.trim), e = trimM(P[0], P[1]), ang = ((Math.atan2(e[1], e[0]) * 180) / Math.PI + 360) % 180;
  trimHelp(`Kept ${Math.round(Math.abs(a) / 2)} m² of ground, turned ${ang.toFixed(0)}°. Corners, rotate handle and body stay draggable.` +
    (tw.proj ? '' : ' (Nothing of the projection is inside it right now.)'));
}
function updateTrimLayer() {   // the kept shape (or the live drag box) + its handles while editing
  if (!map.getSource('twTrim')) return;
  const ring = (P) => ({ type: 'Feature', properties: { k: 'shape' }, geometry: { type: 'Polygon', coordinates: [[...P, P[0]]] } });
  const pt = (c, k) => ({ type: 'Feature', properties: { k }, geometry: { type: 'Point', coordinates: c } });
  const fc = [];
  if (tw.tdrag && tw.tdrag.kind === 'new' && tw.tdrag.b) {
    const [a, b] = [tw.tdrag.a, tw.tdrag.b], q = [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]].map((x) => map.unproject(x)).map((l) => [l.lng, l.lat]);
    fc.push(ring(q));
  } else {
    const P = trimLL(tw.trim);
    if (P) {
      fc.push(ring(P));
      if (tw.trimMode) {
        P.forEach((c) => fc.push(pt(c, 'corner')));
        const h = trimRotHandle(P), m = [(P[2][0] + P[3][0]) / 2, (P[2][1] + P[3][1]) / 2];
        fc.push({ type: 'Feature', properties: { k: 'stalk' }, geometry: { type: 'LineString', coordinates: [m, h] } }, pt(h, 'rot'));
      }
    }
  }
  map.getSource('twTrim').setData({ type: 'FeatureCollection', features: fc });
}
function trimHit(px) {   // what is under screen point px: {k:'corner', i} | {k:'rot'} | {k:'body'} | null
  const P = trimLL(tw.trim); if (!P) return null;
  const d = (ll) => { const q = map.project(ll); return Math.hypot(q.x - px[0], q.y - px[1]); };
  const tol = matchMedia('(pointer: coarse)').matches ? 24 : 12;   // fingers need a bigger hit area
  if (d(trimRotHandle(P)) < tol) return { k: 'rot' };
  let best = -1, bd = tol;
  P.forEach((c, i) => { const v = d(c); if (v < bd) { bd = v; best = i; } });
  if (best >= 0) return { k: 'corner', i: best };
  const S = P.map((c) => { const q = map.project(c); return [q.x, q.y]; });
  return inPoly(S, px[0], px[1]) ? { k: 'body' } : null;
}
function trimDown(e, MV, UP) {   // mouse or one finger: same drag
  if (!tw.trimMode) return;
  const px = [e.point.x, e.point.y], hit = trimHit(px), P0 = trimLL(tw.trim), ll0 = [e.lngLat.lng, e.lngLat.lat];
  tw.tdrag = hit ? { kind: hit.k, i: hit.i, P0, ll0 } : { kind: 'new', a: px, b: null };
  const mv = (ev) => {
    const D = tw.tdrag; if (!D) return;
    const ll = [ev.lngLat.lng, ev.lngLat.lat];
    if (D.kind === 'new') { D.b = [ev.point.x, ev.point.y]; updateTrimLayer(); return; }
    if (D.kind === 'corner') { const P = D.P0.slice(); P[D.i] = ll; tw.trim = { poly: P }; }
    else if (D.kind === 'body') { const m = trimM(D.ll0, ll); tw.trim = { poly: D.P0.map((q) => trimL(D.ll0, [trimM(D.ll0, q)[0] + m[0], trimM(D.ll0, q)[1] + m[1]])) }; }
    else if (D.kind === 'rot') {
      const c = trimCenter(D.P0), a0 = trimM(c, D.ll0), a1 = trimM(c, ll);
      let deg = ((Math.atan2(a1[1], a1[0]) - Math.atan2(a0[1], a0[0])) * 180) / Math.PI;
      if (ev.originalEvent && ev.originalEvent.shiftKey) deg = Math.round(deg / 15) * 15;   // Shift snaps to 15 degrees
      tw.trim = { poly: D.P0 }; trimRotate(deg);
    }
    buildProj(tw); updateTrimLayer();   // live: the cut follows the drag
  };
  const up = () => {
    map.off(MV, mv); map.off(UP, up); map.off('touchcancel', up);
    const D = tw.tdrag; tw.tdrag = null;
    if (!D) return;
    if (D.kind === 'new') {
      if (!D.b || Math.abs(D.a[0] - D.b[0]) < 10 || Math.abs(D.a[1] - D.b[1]) < 10) { updateTrimLayer(); if (D.b) trimHelp('Too small - drag a bigger rectangle.'); return; }
      // the four SCREEN corners, so a rotated/tilted map gives a shape square to what you see
      tw.trim = { poly: [[D.a[0], D.b[1]], [D.b[0], D.b[1]], [D.b[0], D.a[1]], [D.a[0], D.a[1]]].map((x) => map.unproject(x)).map((l) => [l.lng, l.lat]) };
    }
    trimSet();
  };
  map.on(MV, mv); map.on(UP, up); if (UP === 'touchend') map.on('touchcancel', up);
}
map.on('mousedown', (e) => trimDown(e, 'mousemove', 'mouseup'));
map.on('touchstart', (e) => { if (e.points.length === 1) trimDown(e, 'touchmove', 'touchend'); });
map.on('mousemove', (e) => {   // cursor hint while trimming
  if (!tw.trimMode || tw.tdrag) return;
  const h = trimHit([e.point.x, e.point.y]);
  map.getCanvas().style.cursor = !h ? 'crosshair' : h.k === 'body' ? 'move' : h.k === 'rot' ? 'grab' : 'pointer';
});
document.addEventListener('keydown', (e) => {   // [ / ] rotate the trim 1 degree (Shift: 5) while trimming
  if (!tw.trimMode || !tw.trim || (e.key !== '[' && e.key !== ']') || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
  trimRotate((e.key === ']' ? -1 : 1) * (e.shiftKey ? 5 : 1)); trimSet(); e.preventDefault();
});

// ---------- detector + twin ----------
function loadScript(src) {
  return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('could not load ' + src)); document.head.appendChild(s); });
}
async function getModel() {
  if (tw.model) return tw.model;
  $('camS').textContent = 'Loading the car detector (~6 MB, first time only)...';
  if (!window.tf) await loadScript('https://unpkg.com/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
  if (!window.cocoSsd) await loadScript('https://unpkg.com/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js');
  tw.model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
  return tw.model;
}
const VEH = new Set(['car', 'truck', 'bus', 'motorcycle']);
let detQ = Promise.resolve();   // one detector, many cameras: calls take turns
function detect(v, n, th) { const p = detQ.then(() => tw.model.detect(v, n, th)); detQ = p.catch(() => {}); return p; }
async function detectLoop(W) {
  const v = $('camV');
  while (TW === W) {
    const t0 = performance.now();
    if (v.readyState >= 2 && !v.paused && S) {
      const t = S.t, r = vidRect();
      let preds = [];
      try { preds = await detect(v, 40, 0.25); } catch (err) { console.error(err); }
      if (TW !== W) break;
      tw.dets = []; const dets = [];
      for (const p of preds) {
        if (!VEH.has(p.class)) continue;
        const [bx, by, bw, bh] = p.bbox;
        // ground point = a bit above the box bottom (the bottom edge is the near bumper, not the middle of the car)
        const u = bx + bw / 2, w = by + bh * 0.85, ok = w > W.view.cut + 4 && bh < r.H * 0.6;
        tw.dets.push({ bx, by, bw, bh, ok });
        if (!ok) continue;
        const g = applyH(tw.fit.H, u, w);
        if (g.w <= 0) continue;
        const tr = trimRect();   // a car whose ground point is outside the map-space trim is not part of the twin
        if (tr && !inPoly(tr.P, g.x, g.y)) continue;
        dets.push({ x: g.x, y: g.y });
      }
      trackerUpdate(W.tracker, dets, t);
    }
    await new Promise((ok) => setTimeout(ok, Math.max(0, 150 - (performance.now() - t0))));
    tw.fps = 0.8 * (tw.fps || 0) + 0.2 * (1000 / (performance.now() - t0));   // real frames checked per second
  }
}
async function startTwin() {
  if (!tw.view || tw.estP || TW) return;   // a road estimate is not good enough to put real cars on the road
  // the camera's patch of ground has to be inside the simulated area
  const c = applyH(tw.fit.H, tw.view.W / 2, (tw.view.H + tw.view.cut) / 2), b = A.base.bbox;
  const [lon, lat] = osmLonLat(A.proj, c.x, c.y);
  if (lat < b[0] || lat > b[2] || lon < b[1] || lon > b[3]) {
    $('camS').textContent = 'This camera looks at roads outside the simulated area. Press "Simulate this view" over the camera first.';
    return;
  }
  try { await getModel(); } catch (err) { $('camS').textContent = 'Car detector failed to load: ' + err.message; return; }
  simSpeed = 1; $('speed').value = '1'; running = true; $('run').textContent = 'Pause';   // real time
  TW = createTwin(S, tw.view);
  tw.calib = false; $('twCalBox').hidden = true;
  $('twGo').textContent = 'Stop twin'; $('twGo').disabled = false;
  detectLoop(TW);
}
function stopTwin(keep = true) {
  if (!TW) return;
  if (keep && S && TW.S === S) twinStop(TW);   // tracked cars carry on as sim cars
  TW = null; tw.dets = [];
  $('twGo').textContent = 'Start twin'; $('twGo').disabled = !tw.view || !!tw.estP;
}
// loadArea re-anchors the metric plane to the new bbox's center, but this session's local coords
// (camera pose, auto pose, warp points, and the fit/overlay built from them) are in the OLD plane.
// Round-trip them through geo so the camera stays glued to its true spot - and so a save after the
// area change can never bake the plane shift into storage. Nothing to re-anchor with no session open.
let PLANE_GEN = 0;   // bumped whenever the map's metric plane is re-anchored (area load); see the async aims
function twinReanchor(oldProj) {
  if (!oldProj || !A || !A.proj) return;
  PLANE_GEN++;   // any aim still in flight was worked out in the old plane: it must not be saved through the new one
  for (const k in GROUND) delete GROUND[k];   // aerial paint is cut in plane meters: recut in the new plane
  // background cameras: reload their saved calibration (stored in lon/lat) into the new plane, save nothing
  if (typeof FLEET !== 'undefined') for (const s of FLEET.cams.values()) if (s.camP && s.cam && !s.inWin) {
    const saved = JSON.parse(localStorage.getItem('twin:' + s.cam.name) || 'null');
    if (saved && saved.cam) { s.ptz = newPtz(); loadCamModel(saved, s); s.savedAt = localStorage.getItem('twin:' + s.cam.name); }
  }
  // road estimates are recomputed in the new plane (they are cheap and stored nowhere)
  if (typeof FLEET !== 'undefined') for (const s of FLEET.cams.values()) if (s.estP && !s.camP && !s.inWin && s.view) { s.estP = null; s.view = null; s.fit = null; if (!estimateCam(s, s.v.videoWidth, s.v.videoHeight)) buildProj(s); }
  if (tw.estP && !tw.camP && tw.view) { const V = tw.view; tw.estP = null; tw.view = null; tw.fit = null; if (!estimateCam(tw, V.W, V.H)) buildProj(tw); }
  if (!tw.camP) return;
  const mv = (x, y) => { const g = toXYp(...osmLonLat(oldProj, x, y)); return [g.x, g.y]; };
  let g = mv(tw.camP.x, tw.camP.y); tw.camP.x = g[0]; tw.camP.y = g[1];
  if (tw.autoP) { g = mv(tw.autoP.x, tw.autoP.y); tw.autoP.x = g[0]; tw.autoP.y = g[1]; }
  tw.pins.forEach((q) => { g = mv(q.gnd[0], q.gnd[1]); q.gnd[0] = g[0]; q.gnd[1] = g[1]; });
  (tw.pairs || []).forEach((q) => { if (q.gnd) { g = mv(q.gnd[0], q.gnd[1]); q.gnd[0] = g[0]; q.gnd[1] = g[1]; } });
  if (tw.view) setCamModel(tw.camP, tw.view.W, tw.view.H, false);   // rebuild fit + overlay from the re-anchored pose, save nothing
  if (tw.move) moveMarks();
}
// called by the page's sim loop after every step
function twinStep() { if (TW && TW.S === S) twinSync(TW, S.t); }
function twinReset() { stopTwin(false); }
function twinStatus() {
  if (!TW) return;
  const live = Object.keys(TW.cars).length, st = TW.stats;
  $('camS').textContent = `Twin: ${live} real cars in view, ${st.released} handed to the sim, ${st.absorbed} sim cars replaced by the camera. ` +
    `Detector ${(tw.fps || 0).toFixed(1)} fps. Live view only - nothing is recorded.`;
}

// ---------- PTZ watch ----------
// Works on any camera state s: the window's camera (tw, video #camV) and every camera camfleet.js keeps running
// (s.v = its own hidden video). Each second: fingerprint the picture; a move holds the ground picture, then the
// camera's known views are tried, then a full re-aim from the road paint (split over the worker pool). A preset that
// comes back is left alone: measured on real feeds it lands within ~0.1 deg, far finer than a paint fit can tell
// (a periodic paint touch-up random-walked good aims 2-5 deg off, so it was removed).
const PZ = { W: 320 };   // analysis size (width; height follows the video)
const vidOf = (s) => (s === tw ? $('camV') : s.v);
function grabFrame(s = tw, w = PZ.W) {   // w: picture width (Snap test asks for the video's own size)
  const v = vidOf(s); if (!v || v.readyState < 2 || !v.videoWidth) return null;
  const W = w, H = Math.round((w * v.videoHeight) / v.videoWidth);
  const cv = w === PZ.W ? (s.ptzCv || (s.ptzCv = document.createElement('canvas'))) : (s.snapCv || (s.snapCv = document.createElement('canvas')));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.drawImage(v, 0, 0, W, H);
  let rgba; try { rgba = c.getImageData(0, 0, W, H).data; } catch (err) { return null; }   // CORS-blocked video
  return { rgba, W, H, k: W / v.videoWidth, top: bannerTop(rgba, W, H) };
}
const scaleCam = (p, k) => ({ ...p, f: p.f * k });
// worker pool for the paint matching: one per spare CPU thread (leaves 2 for the page and the sim worker)
const POOL = { n: Math.max(2, Math.min(16, (navigator.hardwareConcurrency || 4) - 2)), ws: [], id: 0, wait: new Map() };
function ptzCall(msg) {
  return new Promise((ok) => {
    if (POOL.ws.length < POOL.n && POOL.ws.every((w) => w.busy)) {
      const w = new Worker('linecalw.js'); w.busy = 0;
      w.onmessage = (m) => { w.busy--; const f = POOL.wait.get(m.data.id); if (f) { POOL.wait.delete(m.data.id); f(m.data); } };
      w.onerror = (err) => { w.terminate(); POOL.ws = POOL.ws.filter((x) => x !== w); for (const [id, f] of POOL.wait) if (f.w === w) { POOL.wait.delete(id); f({ ok: false, error: err.message || 'worker failed' }); } };
      POOL.ws.push(w);
    }
    const w = POOL.ws.reduce((a, b) => (b.busy < a.busy ? b : a)), id = ++POOL.id;
    ok.w = w; w.busy++; POOL.wait.set(id, ok); w.postMessage({ ...msg, id });
  });
}
async function aimSplit(G, fr, p0, o) {   // full-circle re-aim: heading slices side by side, best fit wins
  const sl = aimSlices(POOL.n), rs = await Promise.all(sl.map((q) => ptzCall({ type: 'aim', G, rgba: fr.rgba, W: fr.W, H: fr.H, top: fr.top, p0: { ...p0, yaw: p0.yaw + q.off }, o: { ...o, yawSpan: q.span } })));
  const good = rs.filter((r) => r.ok && r.r);
  const w = good.length ? good.reduce((a, b) => (b.r.cost < a.r.cost ? b : a)) : rs[0];
  return { ...w, all: good };   // every slice's best: the other directions the paint also fits
}
// The paint fits several headings about as well (lanes look alike both ways); auto calibrate's pick is right about
// half the time, but the right heading is among the distinct runner-ups ~70% (calbench dirbench.js). Keep them, best fit first.
function dirAlts(rs) {
  const D = Math.PI / 180, out = [];
  for (const r of rs.sort((a, b) => b.r.fit - a.r.fit))
    if (out.every((q) => Math.abs((((r.r.p.yaw - q.r.p.yaw) / D) % 360 + 540) % 360 - 180) > 30)) out.push(r);
  return out.slice(0, 6);
}
function useDirAlt(i) {   // Edit > Try another direction: swap to the next heading the paint also fit
  const a = tw.alts, c = tw.cam; if (!a || !c) return;
  tw.altI = i % a.list.length;
  const p = scaleCam(a.list[tw.altI].r.p, 1 / a.k);
  tw.pairs = []; tw.pins = []; tw.autoP = p; tw.views = []; tw.vi = -1; tw.ptz = newPtz();
  setCamModel(p, a.W, a.H);
  pinView(a.th);
  autoMsg(`Direction ${tw.altI + 1} of ${a.list.length} (compass ${Math.round(((90 - p.yaw * 180 / Math.PI) % 360 + 360) % 360)}\u00b0, ${Math.round(a.list[tw.altI].r.fit * 100)}% of the paint lines up). Edit > Try another direction for the next one.`);
}
// Layer 2 of the direction fix: one map click = where the middle of the picture looks. Only the heading turns; auto's
// tilt, zoom and height stay (calbench pointbench2.js: 12/14 within 10 deg; re-searching the paint after drifted, 9/14).
// Also works on a road or night guess (2026-12-16, Justin marked where US50 EB / I-66 really looks): there the guess's
// tilt is aimed at the click too, so the middle of the picture lands on it, and the result is kept as a hand view.
function pointOpen(on) {
  tw.point = !!(on && (tw.camP || tw.estP));
  map.getCanvas().style.cursor = tw.point ? 'crosshair' : '';
  if ($('twPointBtn')) $('twPointBtn').textContent = tw.point ? 'Click the map... (click here to cancel)' : 'Point where it looks...';
  if (tw.point) autoMsg('Click the map where the middle of the camera picture is looking (the road it points down).');
}
$('twPointBtn').onclick = () => pointOpen(!tw.point);   // the quick fix, right under the picture (Justin spent long on the sliders)
map.on('click', (e) => {
  if (!tw.point || !(tw.camP || tw.estP) || !tw.view) return;
  const guess = !tw.camP, p = tw.camP || tw.estP, g = toXYp(e.lngLat.lng, e.lngLat.lat), d = Math.hypot(g.x - p.x, g.y - p.y);
  pointOpen(false);
  if (d < 3) return autoMsg('That click is on the camera itself - click further out along the road it looks down.');
  const v = tw.views[tw.vi]; if (v && !guess) v.manual = true;   // aim set by hand
  const q = { ...p, yaw: Math.atan2(g.y - p.y, g.x - p.x) };
  if (guess) { q.pitch = Math.min(60, Math.max(2, Math.atan2(p.h || 10, d) * 180 / Math.PI)) * Math.PI / 180; q.roll = 0; tw.vi = -1; }
  if (tw.ptz.held) holdView(false, tw);
  tw.ptz.lost = false;
  setCamModel(q, tw.view.W, tw.view.H);
  { const w = tw.views[tw.vi]; if (w) { w.manual = true; saveViews(tw); } }
  if (tw.adj) adjSync();
  autoMsg(`Turned to compass ${Math.round(((90 - q.yaw * 180 / Math.PI) % 360 + 360) % 360)}\u00b0. Still a bit off? Edit > Adjust view... for fine control (Snap tightens it).`);
});
// ---------- pick a direction (test setting, off by default; Justin 2026-12-16) ----------
// No program picks the right one of the four road directions much better than the first guess (calbench benchrank2.js:
// 37% at best), but the right one is among the four on 85% of Justin's 139 hand views. So show all four as small
// copies of the live picture with the roads drawn through each, and let the person click the one that lines up.
// A pick sets the heading only (road kind's tilt/zoom/height, as the road guess) and is kept as a hand view. No paint
// search runs after it: a narrow re-search after a right-heading click drifted (calbench NOTES.md line 46).
// Write-up and click counts: local-work/proposals/pick-direction/README.md.
const pickOn = () => localStorage.getItem('twin:pickPanel') === '1';
$('twPickOn').checked = pickOn();
$('twPickOn').onchange = () => {
  localStorage.setItem('twin:pickPanel', $('twPickOn').checked ? '1' : '0');
  if (!$('twPickOn').checked) pickClose();
  else if (tw.cam && !camManual(tw.cam.name) && !ptzSkip(tw.cam.name)) pickStart(tw.cam);
};
const PK = { run: 0, list: null, cam: null, g: null };
// Justin's pole marks (Dec 16): the pole base he clicked on the aerial photo for ~70 cameras. Starting the panel there
// puts it close after a turn and a second click on 58% of his hand views, against 37% from the feed's listed spot
// (calbench data/handbench/results/after-the-pick-pole-spot.txt). Used by this panel only.
let POLES = null;
// PTZ marks (test setting, off unless ticked, Dec 17): cameras that swing between views are left to the user - no
// direction panel, no automatic placement (here or in the background, camfleet.js), and after a swing only a view he
// saved comes back (reAim stops after its known-view step). Starting list data/ptz-cams.json (54 cameras, from his
// hand views: views facing >25 deg apart, or none matching today's picture). Adjust view's tick overrides it, per browser.
const ptzMarksOn = () => localStorage.getItem('twin:ptzMarksOn') === '1';
let PTZL = null;
async function ptzListLoad() {
  if (PTZL) return PTZL;
  try { const r = await fetch('data/ptz-cams.json', { cache: 'no-cache' }); PTZL = new Set(r.ok ? (await r.json()).cams || [] : []); } catch (e) { PTZL = new Set(); }
  return PTZL;
}
ptzListLoad();
const ptzOwn = () => { try { return JSON.parse(localStorage.getItem('twin:ptzMark') || '{}') || {}; } catch (e) { return {}; } };
function ptzMarked(name) { if (!name) return false; const o = ptzOwn(); return name in o ? !!o[name] : !!(PTZL && PTZL.has(name)); }
function ptzSkip(name) { return ptzMarksOn() && ptzMarked(name); }   // camfleet.js uses it too
function ptzMarkSync() { $('twPtzMarkL').hidden = !ptzMarksOn() || !tw.cam; if (tw.cam) $('twPtzMark').checked = ptzMarked(tw.cam.name); }
// Auto Snap test (Justin, Dec 17; off by default, PC only): after a pick, intersection cameras get a plain Snap by
// themselves. Snap bench on Soap (benchsnap.py, 28 hand views): intersections 108 -> 53 px median, highways 89 -> 151
// (Snap was rarely sure there and mostly wrong when it was); the zoom tries took 2.5x as long for no gain.
const autoSnapOn = () => !window.T98_STATIC && localStorage.getItem('twin:autoSnap') === '1';
$('twAutoSnapOn').checked = autoSnapOn();
$('twAutoSnapOn').onchange = () => localStorage.setItem('twin:autoSnap', $('twAutoSnapOn').checked ? '1' : '0');
function snapKind(c, g) {   // the Snap bench's split (benchhand.js group()): 'ptz' | 'hwy' | 'int'
  if (!c || !c.name || ptzMarked(c.name)) return 'ptz';
  if (/\bMM\b/i.test(c.name)) return 'hwy';
  if (/\bat\b/i.test(c.name)) return 'int';
  return A && A.net && typeof camClass === 'function' && camClass(c, A.net, g || toXYp(c.lon, c.lat)) === 'freeway' ? 'hwy' : 'int';
}
$('twPtzOn').checked = ptzMarksOn();
$('twPtzOn').onchange = () => { localStorage.setItem('twin:ptzMarksOn', $('twPtzOn').checked ? '1' : '0'); ptzMarkSync(); if ($('twPtzOn').checked && tw.cam && ptzMarked(tw.cam.name)) pickClose(); };
$('twPtzMark').onchange = () => {
  const c = tw.cam; if (!c) return;
  const o = ptzOwn(); o[c.name] = $('twPtzMark').checked; localStorage.setItem('twin:ptzMark', JSON.stringify(o));
  if (o[c.name]) pickClose();
  autoMsg(o[c.name] ? 'Marked PTZ: this camera is left to you. It is not placed or re-aimed by itself; a view you saved comes back when it swings back to it.' : 'No longer marked PTZ: it is placed and re-aimed by itself again.');
};
async function polesLoad() {
  if (POLES) return POLES;
  try { POLES = typeof fetch === 'function' ? ((await fetch('data/pole-marks.json').then((r) => (r.ok ? r.json() : {}))).cams || {}) : {}; } catch (e) { POLES = {}; }
  return POLES;
}
function pickClose() {
  PK.run++; const was = tw.pick; tw.pick = false; PK.list = null;
  if (!was) return;   // panel never opened (the setting is off): touch nothing
  $('twPick').hidden = true; $('twPickGrid').innerHTML = '';
  aimDraw.key = null; aimDraw();
}
function pickRoads(p) {   // the road map's edges and lane lines near the camera (as buildLines), densified to 2 m
  const out = [], LANE = AC.LANE, net = A.net;
  const offLine = (pts, off) => pts.map((q, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    return [q[0] + (dy / L) * off, q[1] - (dx / L) * off];
  });
  for (const e of net.list) {
    if (!e.pts.some(([x, y]) => Math.hypot(x - p.x, y - p.y) < 170)) continue;
    const two = /[fr]$/.test(e.id) && net.edges[e.id.slice(0, -1) + (e.id.endsWith('f') ? 'r' : 'f')], nl = e.nl || 1;
    if (two) { if (e.id.endsWith('f')) out.push(e.pts); out.push(offLine(e.pts, nl * LANE)); }
    else out.push(offLine(e.pts, (-nl * LANE) / 2), offLine(e.pts, (nl * LANE) / 2));
  }
  return out.map((pts) => { const o = [];
    for (let i = 0; i + 1 < pts.length; i++) { const [ax, ay] = pts[i], [bx, by] = pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
      for (let k = 0; k < n; k++) o.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]); }
    o.push(pts[pts.length - 1]); return o; });
}
function pickDraw(cv, fr, p, roads) {   // the frame with the roads drawn through pose p
  cv.width = fr.W; cv.height = fr.H;
  const g = cv.getContext('2d');
  g.putImageData(new ImageData(new Uint8ClampedArray(fr.rgba), fr.W, fr.H), 0, 0);
  g.strokeStyle = '#ffe600'; g.lineWidth = 2; g.beginPath();
  for (const pts of roads) {
    let on = false;
    for (const [x, y] of pts) {
      const q = Math.hypot(x - p.x, y - p.y) < 170 ? camProj(p, fr.W, fr.H, x, y, 0) : null;
      if (!q || Math.abs(q.u) > 3 * fr.W || Math.abs(q.v) > 3 * fr.H || q.v < (fr.top || 0)) { on = false; continue; }
      if (on) g.lineTo(q.u, q.v); else { g.moveTo(q.u, q.v); on = true; }
    }
  }
  g.stroke();
}
function pickArrow(p) {   // this direction's arrow on the map (the Show aim layer), while the mouse is over its copy
  const src = map.getSource && map.getSource('twAim'); if (!src || !A) return;
  const LL = (x, y) => osmLonLat(A.proj, x, y), c = Math.cos(p.yaw), sn = Math.sin(p.yaw), L = 70, tip = [p.x + c * L, p.y + sn * L];
  const head = (a) => LL(tip[0] - 14 * Math.cos(p.yaw + a), tip[1] - 14 * Math.sin(p.yaw + a));
  src.setData(FC([{ type: 'Feature', properties: { k: 'arrow' }, geometry: { type: 'LineString', coordinates: [LL(p.x, p.y), LL(...tip)] } },
    { type: 'Feature', properties: { k: 'arrow' }, geometry: { type: 'LineString', coordinates: [head(0.45), LL(...tip), head(-0.45)] } }]));
  aimDraw.key = 'pick';
}
const compassOf = (yaw) => Math.round(((90 - (yaw * 180) / Math.PI) % 360 + 360) % 360);
async function pickStart(c, asked = false) {
  if (!c) return;
  const run = ++PK.run, alive = () => PK.run === run && tw.cam === c;
  tw.pick = true; $('twPick').hidden = false; $('twPickGrid').innerHTML = ''; $('twPickMsg').textContent = 'Loading the roads and the picture...';
  if (!A || !A.net || !camInArea(c)) { const ok = await ensureCamArea(c); if (!alive()) return;
    if (!ok || !camInArea(c)) { pickClose(); autoMsg('Could not load the roads around this camera, so there are no directions to pick from.'); return; } }
  const vE = $('camV');
  if (!tw.camP && !tw.estP && vE.videoWidth) estimateCam(tw, vE.videoWidth, vE.videoHeight);
  let fr = null;
  for (let k = 0; k < 30 && !fr && alive(); k++) { fr = grabFrame(); if (!fr) await new Promise((ok) => setTimeout(ok, 500)); }
  if (!alive()) return;
  if (!tw.camP && !tw.estP && vE.videoWidth) estimateCam(tw, vE.videoWidth, vE.videoHeight);
  const pole = (await polesLoad())[c.name]; if (!alive()) return;
  const g = pole ? toXYp(pole[0], pole[1]) : toXYp(c.lon, c.lat), L = camPriors(c, A.net, g).slice(0, 4);
  if (!fr || !L.length) {
    pickClose();
    autoMsg(!L.length ? 'No roads close enough to suggest a direction - Point where it looks... sets it by hand.' : 'The video gives no picture to preview - Point where it looks... sets it by hand.');
    return;
  }
  PK.list = L; PK.cam = c; PK.g = g;
  const roads = pickRoads({ x: g.x, y: g.y });
  $('twPickMsg').textContent = (pole ? 'Starting from your pole mark. ' : '') + 'Which one lines up with the picture? Click it. Hover to see its direction on the map.';
  L.forEach((q, i) => {
    const p = camPriorPose(c, A.net, g, fr.W, fr.H, i, L); if (!p) return;
    const box = document.createElement('div'); box.style.cursor = 'pointer';
    const cv = document.createElement('canvas'); cv.style.width = '100%'; cv.style.display = 'block'; cv.style.border = '2px solid #808080';
    pickDraw(cv, fr, p, roads);
    const cap = document.createElement('div'); cap.className = 'note';
    cap.textContent = `${i + 1}: facing ${compassOf(p.yaw)}° along ${q.road || 'the road'}`;
    box.append(cv, cap);
    box.onmouseenter = () => { cv.style.borderColor = '#ffe600'; pickArrow(p); };
    box.onmouseleave = () => { cv.style.borderColor = '#808080'; aimDraw.key = null; aimDraw(); };
    box.onclick = () => pickUse(i);
    $('twPickGrid').append(box);
  });
  if (!asked) autoMsg('Pick a direction: click the copy whose roads line up with the picture, or None of these.');
}
function pickUse(i) {   // set the picked direction and keep it as a hand view - nothing searched after it
  const c = PK.cam, L = PK.list, V = $('camV');
  if (!c || c !== tw.cam || !L || !A || !V.videoWidth) return pickClose();
  const W = V.videoWidth, H = V.videoHeight, p = camPriorPose(c, A.net, PK.g, W, H, i, L);
  if (!p) return pickClose();
  const snapAfter = autoSnapOn() && snapKind(c, PK.g) === 'int';
  cancelAuto(); pointOpen(false);
  const fr = grabFrame();
  if (tw.ptz.held) holdView(false, tw);
  tw.pairs = []; tw.pins = []; tw.autoP = p; tw.views = []; tw.vi = -1; tw.ptz = newPtz(); tw.alts = null;   // only shown with no hand view: machine views go
  setCamModel(p, W, H);
  const v = tw.views[tw.vi]; if (v) { v.manual = true; saveViews(tw); }
  if (fr) pinView(thumbOf(fr.rgba, fr.W, fr.H, fr.top));
  pickClose();
  if (tw.adj) adjSync();
  autoMsg(`Direction ${i + 1} set (facing ${compassOf(p.yaw)}°) and kept as your view. A bit off? Point where it looks... turns it; Adjust view... for tilt and zoom.`);
  if (snapAfter) snapAim({ auto: true });
}
$('twPickNone').onclick = () => { pickClose(); pointOpen(true); };
$('twPickClose').onclick = () => { pickClose(); autoMsg('Pick a direction closed. Edit > Pick a direction... opens it again.'); };
// PTZ with marked views: search +-20 deg around each marked view center (tilt aimed at it) instead of the full circle
async function aimSwings(G, fr, p0, swings) {
  const n = Math.max(1, Math.round(POOL.n / swings.length)), SPAN = 20, D = Math.PI / 180, jobs = [];
  for (const ll of swings) {
    const a = toXYp(ll[0], ll[1]), yaw = Math.atan2(a.y - p0.y, a.x - p0.x), pitch = Math.atan2(p0.h, Math.max(5, Math.hypot(a.x - p0.x, a.y - p0.y)));
    for (let k = 0; k < n; k++) jobs.push(ptzCall({ type: 'aim', G, rgba: fr.rgba, W: fr.W, H: fr.H, top: fr.top,
      p0: { ...p0, yaw: yaw + (-SPAN + ((2 * k + 1) * SPAN) / n) * D, pitch }, o: { lock: true, yawSpan: Math.ceil(SPAN / n), pitchSpan: 10, zoomSpan: 2 } }));
  }
  const rs = await Promise.all(jobs), good = rs.filter((r) => r.ok && r.r);
  return good.length ? good.reduce((a, b) => (b.r.cost < a.r.cost ? b : a)) : rs[0];
}
// Road-guided first aim (campose.js): search +-20 deg around the headings the roads at the camera suggest (its listed
// road first, both ways), at that road kind's height/tilt/zoom, before the blind full circle. The blind search's best
// paint fit is the right heading only ~1 time in 3 (calbench), and the paint alone can't tell which way a road is
// looked down; the road name narrows it to a few headings that are all plausible.
// base: a known position / height / tilt / zoom (a re-aim after a camera move, scaled to the frame): only the heading
// comes from the roads; without it the start is the road prior's own pose for this kind of camera
async function aimGuided(G, fr, cam, g, base = null, zoom = null) {   // zoom: how far the zoom may stray (night: little)
  const net = A && A.net, list = net && typeof camPriors === 'function' ? camPriors(cam, net, g).slice(0, 4) : [];
  const p0 = list.length && (base || camPriorPose(cam, net, g, fr.W, fr.H, 0, list));
  if (!p0) return null;
  const D = Math.PI / 180, SPAN = 20, n = Math.max(1, Math.round(POOL.n / list.length)), jobs = [], zs = zoom || (typeof CAMPOSE !== 'undefined' && CAMPOSE.ZOOM) || 1.6;
  for (const c of list) for (let k = 0; k < n; k++) jobs.push(ptzCall({ type: 'aim', G, rgba: fr.rgba, W: fr.W, H: fr.H, top: fr.top,
    p0: { ...p0, yaw: c.yaw + (-SPAN + ((2 * k + 1) * SPAN) / n) * D }, o: { lock: true, yawSpan: Math.ceil(SPAN / n), pitchSpan: 12, zoomSpan: zs } }));
  const rs = await Promise.all(jobs), good = rs.filter((r) => r.ok && r.r);
  if (!good.length) return null;
  return { ...good.reduce((a, b) => (b.r.cost < a.r.cost ? b : a)), all: good };
}
// road paint + curbs from the state aerial photo around the camera (z19 tiles, ~0.23 m/px), kept for this session
const GROUND = {};
// When the aerial photo won't load (or shows almost no paint), the lane lines of the road map stand in for it
// (campose.js cpLaneLines): coarser, but the camera still lines up with its road's direction and curve.
function groundFor(cam, p) {
  const key = cam.name;
  const lanes = () => (A && A.net && typeof cpLaneLines === 'function' ? cpLaneLines(A.net, p) : []);
  if (!GROUND[key]) GROUND[key] = groundLoad(p).then((G) => (G.length < 300 ? G.concat(lanes()) : G)).catch((err) => {
    delete GROUND[key];
    const L = lanes(); if (L.length < 300) throw err;
    console.warn('aerial photo failed (' + err.message + '): lining up against the road map\'s lane lines');
    return L;
  });
  return GROUND[key];
}
async function groundLoad(p) {
  const z = 19, n = 256 * 2 ** z, R = LC.R + 30;
  const [lon, lat] = osmLonLat(A.proj, p.x, p.y);
  const gx = ((lon + 180) / 360) * n, gy = ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const mpp = (156543.03 * Math.cos((lat * Math.PI) / 180)) / 2 ** z, rp = R / mpp;
  const tx0 = Math.floor((gx - rp) / 256), tx1 = Math.floor((gx + rp) / 256), ty0 = Math.floor((gy - rp) / 256), ty1 = Math.floor((gy + rp) / 256);
  const cv = document.createElement('canvas'); cv.width = (tx1 - tx0 + 1) * 256; cv.height = (ty1 - ty0 + 1) * 256;
  const c = cv.getContext('2d', { willReadFrequently: true }), jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) jobs.push(new Promise((ok) => {
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => { c.drawImage(im, (tx - tx0) * 256, (ty - ty0) * 256); ok(1); }; im.onerror = () => ok(0);
    im.src = AERIAL.replace('{z}', z).replace('{y}', ty).replace('{x}', tx);
  }));
  const got = (await Promise.all(jobs)).reduce((a, b) => a + b, 0);
  if (got < jobs.length * 0.7) throw new Error('aerial photo tiles did not load');
  // mosaic pixel -> local meters: affine from three corners (good to centimeters over 300 m)
  const ll = (px, py) => { const X = tx0 * 256 + px, Y = ty0 * 256 + py; return [(X / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * Y) / n))) * 180) / Math.PI]; };
  const P = (px, py) => { const [lo, la] = ll(px, py), g = toXYp(lo, la); return [g.x, g.y]; };
  const o = P(0, 0), ex = P(cv.width, 0), ey = P(0, cv.height);
  const aff = [(ex[0] - o[0]) / cv.width, (ey[0] - o[0]) / cv.height, o[0], (ex[1] - o[1]) / cv.width, (ey[1] - o[1]) / cv.height, o[1]];
  const roads = A.net.list.filter((e) => e.pts.some(([x, y]) => Math.hypot(x - p.x, y - p.y) < R + 40)).map((e) => ({ pts: e.pts, hw: ((e.nl || 1) * AC.LANE) * (/[fr]$/.test(e.id) ? 1 : 0.5) + 1 }));
  const res = await ptzCall({ type: 'ground', rgba: c.getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height, aff, roads });
  if (!res.ok) throw new Error(res.error);
  return res.G;
}
// Reference bank (calbench/ENGINE.md L0): each calibrated view keeps the full analysis-size picture it was calibrated
// on - one for day, one for night - so a moved PTZ camera can later be re-aimed by matching against it (pure
// rotation + zoom). Pictures go to data/calref/ via the PC server (published with shared-calib.json); the view keeps
// only their paths. Phone/static copies read them, never write.
// Night (sun 4+ deg below the horizon) or a black picture: headlights and glare, not paint. No machine aim is saved
// then, a jump in the picture is not taken as a camera move, and the last good calibration stays (2026-12-16).
const lowLight = (cam, fr) => (cam && cam.lon != null && sunAlt(cam.lon, cam.lat) < -4) || (fr && frameLight(fr.rgba, fr.W, fr.H, fr.top).dark);
function sunAlt(lon, lat, ms = Date.now()) {   // sun elevation in degrees (NOAA short form, ~0.5 deg)
  const D = Math.PI / 180, d = ms / 864e5 - 10957.5, g = (357.529 + 0.98560028 * d) * D, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D, e = (23.439 - 3.6e-7 * d) * D;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const H = ((280.46061837 + 360.98564736629 * d + lon) * D) - ra;
  return Math.asin(Math.sin(lat * D) * Math.sin(dec) + Math.cos(lat * D) * Math.cos(dec) * Math.cos(H)) / D;
}
function bankRef(s, v, onlyMissing = false) {
  const cv = s.ptzCv; if (!v || !cv || !cv.width || !s.cam || window.T98_STATIC || location.protocol === 'file:') return;
  if (onlyMissing && (v.refAsk || 0) > Date.now() - 600e3) return;   // at most one try per view per 10 min
  const slot = sunAlt(s.cam.lon, s.cam.lat) < -4 ? 'night' : 'day', t = v.t || 0, key = s.cam.name;   // lit highways are bright at night: go by the sun
  if (onlyMissing) { v.refAsk = Date.now(); if (v.refs && v.refs[slot]) return; }
  try {   // a grey "loading" / blank frame has nothing to match: never bank it (contrast below the banner)
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, y0 = Math.round(cv.height * 0.15) * cv.width * 4;
    let m = 0, q = 0, n = 0; for (let i = y0; i < d.length; i += 28) { const L = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; m += L; q += L * L; n++; }
    if (Math.sqrt(q / n - (m / n) ** 2) < 27) return;   // grey loading frame ~22, darkest real night ref ~33
  } catch (e) { return; }
  cv.toBlob((b) => {
    if (!b) return;
    fetch('/calref?' + new URLSearchParams({ cam: key, t, slot }), { method: 'POST', body: b }).then((r) => r.json()).then((o) => {
      if (!o.ok || v.t !== t) return;   // re-calibrated meanwhile: this picture no longer pairs with it
      v.refs = { ...(v.refs || {}), [slot]: { u: o.u, at: Date.now(), manual: !!v.manual } }; saveViews(s);
    }).catch((e) => console.warn('calref', e));
  }, 'image/jpeg', 0.85);
}
// Re-aim from the reference bank (ENGINE.md L0). Tries this camera's views that have a reference picture - the one for
// the current light (day/night) first, hand-set views first - and takes the strongest confident match, or null.
// Runs the same matcher as Snap (snapweb.js, on this device), so PC and phone re-aim identically.
// A reference picture saved at calibration time is the calibrated view by construction. One filled in later (a hand-set
// view seen live hours or days after) is trusted only if it clearly matches the view's fingerprint: same aim, no shift.
function refTrusted(c, rgba, W, H) {
  const r = Object.values(c.v.refs).find((q) => q && q.u === c.u);
  if (r && r.at && c.v.t && r.at - c.v.t < 600e3) return true;
  if (!c.v.thumb) return false;
  const m = moveCheck(thumbUnpack(c.v.thumb), thumbOf(rgba, W, H, bannerTop(rgba, W, H)), c.v.base || 1);
  return !m.moved && !(m.dx || m.dy) && m.same >= 0.6 * (c.v.base || 1);
}
async function relocFromBank(s, fr) {
  const slot = sunAlt(s.cam.lon, s.cam.lat) < -4 ? 'night' : 'day', other = slot === 'day' ? 'night' : 'day', C = [];
  s.views.forEach((v, i) => { if (!v || !v.cam || !v.refs || (v.via === 'weak' && !v.manual)) return;   // never chain off an aim nobody trusts
    for (const k of [slot, other]) if (v.refs[k] && v.refs[k].u) C.push({ v, i, u: v.refs[k].u, score: (k === slot ? 2 : 0) + (v.manual ? 1 : 0) }); });
  if (!C.length) return null;
  C.sort((a, b) => b.score - a.score || (b.v.t || 0) - (a.v.t || 0));
  try {
    if (!window.T98Snap || !T98Snap.reloc) await new Promise((ok, no) => { const e = document.createElement('script'); e.src = 'snapweb.js'; e.onload = ok; e.onerror = () => no(new Error('no snapweb.js')); document.head.appendChild(e); });
  } catch (err) { console.warn('reloc', err.message); return null; }
  say(s, `The camera moved to a new view. Matching it to ${Math.min(4, C.length)} saved reference picture${C.length > 1 ? 's' : ''}...`);
  let best = null;
  for (const c of C.slice(0, 4)) {
    const im = await new Promise((ok) => { const e = new Image(); e.onload = () => ok(e); e.onerror = () => ok(null); e.src = c.u; });
    if (!im || im.naturalWidth !== fr.W || im.naturalHeight !== fr.H) continue;   // another video size: the pose doesn't carry over
    const cv = document.createElement('canvas'); cv.width = fr.W; cv.height = fr.H;
    const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0);
    const rgba = g.getImageData(0, 0, fr.W, fr.H).data, gp = toXYp(c.v.cam.lon, c.v.cam.lat);
    if (!refTrusted(c, rgba, fr.W, fr.H)) { console.log('reloc skip (picture not clearly this view)', c.u); continue; }
    const p = { x: gp.x, y: gp.y, h: c.v.cam.h, yaw: c.v.cam.yaw, pitch: c.v.cam.pitch, roll: c.v.cam.roll || 0, f: c.v.cam.f * fr.W / (c.v.W || fr.W / fr.k) };
    let r; try { r = await T98Snap.reloc({ W: fr.W, H: fr.H, ref: { rgba, top: bannerTop(rgba, fr.W, fr.H), p }, live: { rgba: fr.rgba, top: fr.top } }); }
    catch (err) { console.warn('reloc', err.message || err); return best; }
    console.log('reloc', c.u, r.ok, r.inliers, r.matches, r.rms && r.rms.toFixed(2), r.ms + 'ms', r.ep);
    if (r.ok && (!best || r.inliers > best.r.inliers)) best = { r, v: c.v, i: c.i };
    if (best && best.r.inliers >= 60) break;   // plenty: no need to try the rest
  }
  return best;
}
function pinView(th, s = tw) {   // the view just calibrated from this exact picture: fingerprint it with that picture
  const v = s.views[s.vi]; if (!v) return;
  v.thumb = thumbPack(th); v.base = 1; s.ptz.ref = th; s.ptz.base = 1; s.ptz.first = null; bankRef(s, v); saveViews(s);
}
// The camera may have moved: no hand-offs until that's settled. The ground picture only dims while we check - rain,
// spray and dusk change the picture too, and dropping the overlay on every such scare made cameras flash on the map.
// It goes away for real only once the camera is seen panning (hideHeld) or no saved/known aim fits.
function holdView(on, s = tw) {
  if (on && !s.ptz.held) {
    s.ptz.held = { twin: s === tw && !!TW }; if (s === tw) { stopTwin(); $('twGo').disabled = true; }
    projDim(s);
  } else if (!on && s.ptz.held) {
    const was = s.ptz.held; s.ptz.held = null;
    if (!s.view && was.view && s.camP) { s.view = was.view; buildProj(s); }   // false alarm: same aim, picture back
    projDim(s);
    if (was.twin && s.view) startTwin();
  }
}
function hideHeld(s = tw) { if (s === tw) return; if (s.view && s.ptz.held) {   // the open camera stays on the map (see projOp)
   s.ptz.held.view = s.view; s.view = null; buildProj(s); } }
function projDim(s) {
  const id = s === tw ? 'twProj' : s.layer;
  try { if (map.getLayer(id)) map.setPaintProperty(id, 'raster-opacity', projOp(s)); } catch (e) {}
}
// a weather/light version of a view's fingerprint (kept: the newest 3), so rain or dusk is recognised next time
function addAlt(s, v, th) {
  if (!v) return;
  v.alts = [thumbPack(th), ...(v.alts || [])].slice(0, 3);
  if (s.views[s.vi] === v) s.ptz.alts = v.alts.map(thumbUnpack);
  saveViews(s);
}
// best "same view" reading of picture th against a view's fingerprints (+ the recent live picture, if given)
function viewCheck(ref, alts, base, th, recent) {
  let m = ref ? moveCheck(ref, th, base) : null;
  for (const a of alts || []) { if (m && !m.moved) break; const c = moveCheck(a, th, 1); if (!m || !c.moved || c.same > m.same) m = c; }
  if (recent && (!m || m.moved)) { const c = moveCheck(recent, th, 1); if (!m || !c.moved) m = { ...c, recent: true }; }
  return m;
}
async function ptzTick(s = tw) {
  const P = s.ptz;
  if (!s.cam || !s.camP || P.busy || P.gaveUp || s.autoBusy || (s === tw && (tw.calib || tw.adj || tw.move || tw.point || tw.pick || (tw.help && tw.help.mode))) || document.hidden) return;
  const fr = grabFrame(s); if (!fr) return;
  const th = thumbOf(fr.rgba, fr.W, fr.H, fr.top), dark = lowLight(s.cam, fr);
  if (!P.ref) {
    if (dark) return;   // a night fingerprint is mostly headlights: take the view's reference picture by day   // fingerprint of this view; how well it matches itself a few seconds later = the "same view" level
    if (!P.first) { P.first = { th, t: Date.now() }; return; }
    if (Date.now() - P.first.t < 3000) return;
    const b = thumbCompare(P.first.th, th);
    P.first = null;
    if (b.best > b.same + 0.08 && (b.dx || b.dy)) return;   // it moved while we were looking: try again
    P.ref = th; P.base = Math.max(0.15, b.same);
    const v = s.views[s.vi];
    // reference picture only right after a calibration: a view saved without a fingerprint, reopened later, may be
    // showing some other aim now, and a wrong picture paired with this pose would re-aim confidently wrong
    if (v) { v.thumb = thumbPack(th); v.base = P.base; if (Date.now() - (v.t || 0) < 600e3) bankRef(s, v); saveViews(s); }
    return;
  }
  // after dark the picture check is no use: headlights and glare make a camera that hasn't moved look moved, and a
  // correct view was held and dimmed all night (I-495 MM 54 SB, 48.6 SB, I-395 MM 6.2 NB, 2026-12-16). So at night
  // the view stays exactly as it is until daylight; a hold already running is let go.
  if (dark) { P.moving = 0; P.still = 0; P.ok = 0; if (P.held && !P.lost) { holdView(false, s); say(s, 'Night: keeping this view as it is until daylight (low confidence; the picture check needs light).'); } return; }
  // same view? Checked against the calibration fingerprint, its weather/light versions, and the live picture from
  // under a minute ago: rain, spray, wipers of glare and dusk change a picture slowly, a PTZ move changes it at once.
  const now = Date.now(), fresh = P.recent && now - P.recent.t < 30e3;
  const m = viewCheck(P.ref, P.alts, P.base, th, P.recent && now - P.recent.t < 90e3 ? P.recent.th : null);
  if (!P.held && !m.moved) {
    P.moving = 0;
    if (!P.recent || now - P.recent.t > 20e3) P.recent = { th, t: now };
    const vh = s.views[s.vi];   // a hand-set view seen live at its own aim: bank its day/night picture if it has none yet
    if (vh && vh.manual && vh.thumb && !m.recent && !(m.dx || m.dy) && m.same >= 0.6 * P.base) bankRef(s, vh, true);   // a clear same-view match only: a wrong picture would re-aim confidently wrong
    return;
  }
  if (!P.held) {   // three readings in a row (a bus filling the picture is one, a car's headlights sweeping past two)
    if (++P.moving < 3) return;
    holdView(true, s); P.last = th; P.still = 0; P.ok = 0; P.pan = !fresh; P.heldT = now;
    say(s, 'The picture changed - checking whether the camera moved' + (s === tw ? '...' : ' (overlay dimmed meanwhile)...'));
    return;
  }
  if (P.lost) {   // parked on a view we couldn't place: come back as soon as the picture matches a saved view
    const bi = knownView(th, -1, s);
    if (bi >= 0) { P.lost = false; useView(bi, false, s); holdView(false, s); say(s, `The camera moved back to a saved view - using that view's calibration.`); }
    return;
  }
  // frame-to-frame jump: the whole picture shifted or changed at once (scene-wide, so a car passing is not one)
  const jump = moveCheck(P.last, th, 1).moved; P.last = th;
  if (jump && !dark) P.pan = true;   // at night a jump is far more often headlights than a turn: not counted
  if (P.pan && !dark) hideHeld(s);  // a seen move: the old aim is wrong, take it off the map (at night: keep it, dimmed)
  // false alarm: the picture matches the view again (two readings) and no move was seen - keep the calibration,
  // and remember this weather/light look of the view so it isn't flagged again
  if (!m.moved && !P.pan) {
    if (++P.ok < 2) return;
    if (!m.recent || (m.same >= 0.5 && !(m.dx || m.dy))) addAlt(s, s.views[s.vi], th);
    P.recent = { th, t: now }; P.moving = 0; P.fa++;
    holdView(false, s);
    say(s, `Same view - the picture just looked different (rain / light). Calibration kept.`);
    return;
  }
  P.ok = 0;
  // moving: wait for two steady readings, then find the view
  if (jump) { P.still = 0; return; }
  if (++P.still < 2) return;
  // never re-aim a view without having seen the camera move: rain or a dirty lens alone keeps the calibration
  // (dimmed until the picture matches again); a move while nobody watched (no recent picture) still counts
  if (!P.pan) {
    if (now - P.heldT > 120e3 && P.recent && now - P.recent.t > 120e3) P.pan = true;   // long unclear: treat as moved
    else return;
  }
  // night: no re-aim from the paint (headlights; it would be saved over the good view). A saved view that matches
  // still comes back; otherwise the last good calibration stays on the map, dimmed, until daylight.
  if (dark) {
    const bi = knownView(th, s.vi, s);
    if (bi >= 0) { useView(bi, false, s); holdView(false, s); say(s, 'The camera moved to a view it had before - using that view\'s saved calibration.'); return; }
    if (!s.view && P.held && P.held.view) { s.view = P.held.view; buildProj(s); }   // back on the map, dimmed
    if (!P.darkSaid) { P.darkSaid = true; say(s, 'The picture changed, but it is too dark to line the camera up again - keeping the last good calibration ' + (aimShown() ? '(low confidence)' : '(dimmed)') + ' until there is light.'); }
    return;
  }
  P.darkSaid = false;
  P.busy = true;
  try { await reAim(fr, th, s); } finally { P.busy = false; P.recent = null; }
}
function knownView(th, skip = -1, s = tw) {   // best-matching saved view of this camera, or -1
  let bi = -1, bs = -1;
  const sure = s.views.some((v) => v && v.cam && !viewUntrusted(v, s));   // only skip the doubtful ones when there's a sure one
  s.views.forEach((v, i) => {
    if (!v.thumb || i === skip || (sure && viewUntrusted(v, s))) return;
    const c = viewCheck(thumbUnpack(v.thumb), (v.alts || []).map(thumbUnpack), v.base || 1, th);
    if (!c.moved && c.same > bs) { bs = c.same; bi = i; }
  });
  return bi;
}
async function reAim(fr, th, s = tw) {
  const P = s.ptz, cam0 = s.cam, win = s === tw, pg = PLANE_GEN;
  // 1. one of this camera's known views (presets)? PTZ cameras keep refocusing / re-exposing for a few seconds after
  //    they stop, so give the picture ~3 s to match before paying for a re-aim (some presets only last ~20 s).
  let bi = knownView(th, -1, s);
  for (let k = 0, n = 0; bi < 0 && k < 3 && n < 20; k++, n++) {
    await new Promise((ok) => setTimeout(ok, 1000));
    if (s.cam !== cam0) return;
    const f2 = grabFrame(s); if (!f2) continue;
    const t2 = thumbOf(f2.rgba, f2.W, f2.H, f2.top);
    if (moveCheck(th, t2).moved && thumbCompare(th, t2).best < 0.5) { fr = f2; th = t2; k = 0; continue; }   // still moving: restart the wait
    fr = f2; th = t2; bi = knownView(th, -1, s);
  }
  if (bi >= 0) {
    const was = s.vi; useView(bi, false, s); P.prev = was;
    holdView(false, s); if (win) $('twPtzBox').hidden = bi === was;
    say(s, `The camera moved back to a view it had before - using that view's saved calibration.`);
    return;
  }
  if (ptzSkip(cam0 && cam0.name)) {   // marked PTZ (test setting): no re-aim; parked until a saved view matches again
    P.lost = true;
    say(s, 'The camera swung to a view with no saved aim. It is marked PTZ, so it was not re-aimed; your saved view comes back when it swings back. Point where it looks... sets this one by hand.');
    return;
  }
  // 2. re-aim from a reference picture of one of this camera's calibrated views (ENGINE.md L0): a PTZ move only turns
  //    and zooms, so matching the new picture to a reference picture gives the new aim to a few hundredths of a degree
  const rb = await relocFromBank(s, fr);
  if (s.cam !== cam0) return;
  const flip = (q) => {   // a re-aim pointing away from all of this camera's hand views: not saved, nothing changes
    const away = awayFromHand(q.yaw, s), across = !away && acrossRoad(q.yaw, s);
    if (!away && !across) return false;
    P.lost = true;
    if (!s.view && P.held && P.held.view) { s.view = P.held.view; buildProj(s); }   // last good stays
    say(s, 'The camera moved, but the new aim ' + (away ? 'pointed the opposite way from your hand-set views' : 'pointed across its highway instead of along it') + ', so it was not used. Keeping the last good calibration (low confidence); Edit > Point where it looks... sets it by hand.');
    return true;
  };
  if (rb && flip(scaleCam(rb.r.p, 1 / fr.k))) return;
  if (rb) {
    const q = scaleCam(rb.r.p, 1 / fr.k), from = rb.v;
    P.prev = s.vi; s.vi = -1; s.pins = []; s.autoP = q;
    if (pg !== PLANE_GEN) return;   // area switched mid re-aim: the next tick redoes it in the new plane
    setCamModel(q, Math.round(fr.W / fr.k), Math.round(fr.H / fr.k), true, s);
    s.views[s.vi].via = 'bank'; pinView(th, s);
    if (win) { $('twPtzBox').hidden = false; }
    holdView(false, s);
    const D = 180 / Math.PI, fp = from.cam;
    say(s, `Re-aimed from a saved picture of ${from.manual ? 'a hand-set' : 'a calibrated'} view (${rb.r.inliers} matched points, ${rb.r.rms.toFixed(1)} px): turned ${((q.yaw - fp.yaw) * D).toFixed(1)} deg, tilted ${((q.pitch - fp.pitch) * D).toFixed(1)} deg, zoom x${rb.r.zoom.toFixed(2)}. Saved as a new view.`);
    return;
  }
  // 2. re-aim from the road paint: position and height kept, aim searched all the way round (split over the pool)
  say(s, `The camera moved to a new view. Re-aiming from the road paint and curbs in the aerial photo (${POOL.n} threads)...`);
  const cam = s.cam, p = s.camP;
  const fail = (m) => { P.gaveUp = true; say(s, 'Could not re-aim: ' + m + '. Press Auto calibrate, or Adjust view... to set it by hand.'); };
  let G;
  try { G = await groundFor(cam, p); } catch (err) { return fail(err.message); }
  if (s.cam !== cam) return;
  let res = s.swings && s.swings.length ? await aimSwings(G, fr, scaleCam(p, fr.k), s.swings) : null;
  if (s.cam !== cam) return;
  if (!res || !res.ok || !res.r || res.r.fit < 0.45) {   // not a marked view: try along the roads first (same mast, tilt, zoom)
    const rg = await aimGuided(G, fr, cam, { x: p.x, y: p.y }, scaleCam(p, fr.k));
    if (s.cam !== cam) return;
    if (rg && rg.r && (!res || !res.r || rg.r.fit > res.r.fit)) res = { ok: true, r: rg.r };
  }
  if (!res || !res.ok || !res.r || res.r.fit < 0.45) {   // not one of the marked views or a road heading: look all the way round
    const r2 = await aimSplit(G, fr, scaleCam(p, fr.k), { lock: true, pitchSpan: 15, zoomSpan: 2 });
    if (!res || !res.r || (r2.r && r2.r.cost < res.r.cost)) res = r2;
  }
  if (s.cam !== cam) return;
  if (!res.ok || !res.r) return fail(res.error || 'no answer');
  const r = res.r, q = scaleCam(r.p, 1 / fr.k);
  if (flip(q)) return;
  if (r.fit < 0.35 && !win) {   // background (no one watching): a weak guess is never saved over the user's views
    P.lost = true;   // ptzTick now only watches for the picture to match a saved view again (cheap, no re-aims)
    // the best fit along its roads stays on the map, dimmed and unsaved, rather than no picture at all (2026-12-16)
    const W0 = Math.round(fr.W / fr.k), H0 = Math.round(fr.H / fr.k), Hi = r.fit >= 0.2 && pg === PLANE_GEN ? camHi(q, W0, H0) : null, Hm = Hi && twInv(Hi);
    if (Hm) { s.view = { Hi, W: W0, H: H0, cut: horizonCut({ H: Hm, Hi }, W0, H0), pose: q }; buildProj(s); }
    say(s, `The camera moved to a view the road paint can't place for sure (${Math.round(r.fit * 100)}% matched). ` + (Hm ? 'Shown dimmed where its roads fit best, not saved' : 'Overlay off') + ' until it moves back to a saved view; open it to set this view by hand.');
    return;   // stays held (dimmed): nothing saved from a weak aim
  }
  if (pg !== PLANE_GEN) return;   // area switched mid re-aim: the next tick redoes it in the new plane
  P.prev = s.vi; s.vi = -1; s.pins = []; s.autoP = q;
  setCamModel(q, Math.round(fr.W / fr.k), Math.round(fr.H / fr.k), true, s);
  s.views[s.vi].via = r.fit < 0.35 ? 'weak' : 'paint'; pinView(th, s);
  if (r.fit < 0.35) {   // not confident: new view entry; the user bends it by hand (Adjust view...), twin not restarted
    say(s, `The camera moved and the road paint doesn't line up well enough to re-aim by itself (${Math.round(r.fit * 100)}% of the paint matched). Adjust view... to bend it onto the paint, or press Auto calibrate.`);
    if (win) { $('twPtzBox').hidden = false; }
    if (P.held) P.held.twin = false;
    holdView(false, s);
    return;
  }
  if (win) { $('twPtzBox').hidden = false; }
  holdView(false, s);
  say(s, `Re-aimed from the road paint: ${Math.round(r.fit * 100)}% of the paint lines up. Saved as a new view for this camera. If it is off, Adjust view... bends it by hand.`);
}
$('twUndoAim').onclick = () => {
  const P = tw.ptz; if (P.prev == null || !tw.views[P.prev]) return;
  const i = P.prev; P.prev = null; useView(i, false); saveViews(); $('twPtzBox').hidden = true;
  autoMsg('Back to the last good calibration for this camera.');
};
setInterval(() => { ptzTick().catch((err) => console.error(err)); lockLine(); }, 1000);
// "Aim set by ...": which layer locked the view on screen now (ENGINE.md gate) - one line, always honest
function lockLine() {
  const el = $('twLock'); if (!el) return;
  const v = tw.cam && tw.camP ? tw.views[tw.vi] : null, P = tw.ptz || {};
  let m = '';
  if (tw.cam && tw.camP && P.held) m = 'Aim: the picture changed - checking whether the camera moved (picture kept on the map, so you can line it up by hand).';
  else if (v && v.manual) m = 'Aim: set by hand.';
  else if (v && v.via === 'bank') m = 'Aim: re-aimed from a saved picture of this camera (checked to a fraction of a degree).';
  else if (v && v.via === 'paint') m = 'Aim: fitted to the road paint after a camera move - Adjust view... if it looks off.';
  else if (v && v.via === 'weak') m = 'Aim: needs you - the road paint only partly lines up. Adjust view... to set it.';
  else if (v) m = 'Aim: auto calibrated.';
  if (aimShown() && tw.cam) {
    const p = aimPose(tw);
    if (p) { const b = ((90 - (p.yaw * 180) / Math.PI) % 360 + 360) % 360, nm = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8];
      m = (m ? m + ' ' : '') + `Heading ${Math.round(b)}° (${nm}): ${aimWhy(tw)}.`; }
  }
  aimDraw();
  if (el.textContent !== m) { el.textContent = m; el.hidden = !m; }
}

// ---------- help calibrate: the user marks the pole, where the picture's middle lands, and the height ----------
// tw.help: { mode: 'pos' | 'dir' | null (what the next map click sets), pos, aims: [[lon, lat], ...] }
// PTZ: tick "PTZ camera" and say how many views it swings between; each view's center gets marked (the order doesn't
// matter). Calibrate works out which marked view the camera is on now; when it swings, the re-aim searches around
// the marked views first (quick, sure) and only looks all the way round if none of them fits.
const helpN = () => ($('twHelpPtz').checked ? Math.min(6, Math.max(2, +$('twHelpSw').value || 2)) : 1);
function helpDraw() {
  const h = tw.help, f = [], P = (c, k) => ({ type: 'Feature', properties: { k }, geometry: { type: 'Point', coordinates: c } });
  if (h && h.pos) f.push(P(h.pos, 'cam'));
  if (h && h.pos) h.aims.forEach((a) => f.push(P(a, 'aim'), { type: 'Feature', properties: { k: 'ray' }, geometry: { type: 'LineString', coordinates: [h.pos, a] } }));
  const src = map.getSource && map.getSource('twHelp'); if (src) src.setData(FC(f));   // style may not be up yet (then there is nothing to clear)
}
function helpMsg(m) {
  const h = tw.help; if (!h) return;
  $('twHelpMsg').textContent = m || (h.mode === 'pos' ? "1. Click the camera's exact spot on the map (the pole). Its listed spot is marked - if that's right, press View direction."
    : h.mode === 'dir' ? (helpN() === 1 ? "2. Click the spot on the map that sits in the MIDDLE of the video picture (the camera's center of view)."
      : `2. Click the center of view of each view the camera swings to (${h.aims.length} of ${helpN()} marked) - the middle of the picture in each.`)
    : '3. Set the height, then press Calibrate. (Click Camera spot / View direction to change either.)');
  $('twHelpGo').disabled = !(h.pos && h.aims.length >= helpN()) || !!h.busy;
  $('twHelpSwBox').hidden = !$('twHelpPtz').checked;
  $('twHelpPos').disabled = $('twHelpDir').disabled = !!h.busy;
  map.getCanvas().style.cursor = h.mode ? 'crosshair' : '';
}
function helpOpen(on) {
  if (on && tw.cam) {
    tw.help = { mode: 'pos', pos: [tw.cam.lon, tw.cam.lat], aims: [] };
    $('twHelpPtz').checked = !!(tw.swings && tw.swings.length > 1);
    if (tw.swings && tw.swings.length > 1) $('twHelpSw').value = tw.swings.length;
    tw.calib = false; $('twCalBox').hidden = true; moveOpen(false); adjOpen(false);
    // zoom in on the camera, off to the side of its window, so the pole and the road it watches are clickable
    const r = $('cam').getBoundingClientRect(), mc = map.getCanvas().getBoundingClientRect(), left = r.left + r.width / 2 > mc.left + mc.width / 2;
    const pos = tw.help.pos;   // (after the window's own fly-to the camera, which this replaces)
    setTimeout(() => map.easeTo({ center: pos, zoom: Math.max(map.getZoom(), 18), offset: [PHONE() ? 0 : (left ? -1 : 1) * mc.width / 4, 0], duration: 800 }), 0);
  } else { if (tw.help) tw.run++; tw.help = null; map.getCanvas().style.cursor = ''; }
  $('twHelpBox').hidden = !tw.help; helpDraw(); helpMsg();
}
map.on('click', (e) => {
  const h = tw.help; if (!h || !h.mode) return;
  const ll = [e.lngLat.lng, e.lngLat.lat];
  if (h.mode === 'pos') { h.pos = ll; h.mode = 'dir'; }
  else { h.aims.push(ll); if (h.aims.length >= helpN()) { h.aims = h.aims.slice(-helpN()); h.mode = null; } }
  helpDraw(); helpMsg();
});
async function helpFit() {
  const h = tw.help, c = tw.cam, pg = PLANE_GEN; if (!h || !c || !h.pos || h.aims.length < helpN()) return;
  if (!A || !A.net) return helpMsg('Press "Simulate this view" with the camera in it first - the roads around it are needed.');
  const fr = grabFrame(); if (!fr) return helpMsg("The video isn't playing yet (or the feed blocks reading its picture), so there's nothing to line up.");
  const g = toXYp(h.pos[0], h.pos[1]), Hm = Math.min(80, Math.max(2, +$('twHelpH').value || 10));
  if (!A.net.list.some((e) => e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < LC.R))) return helpMsg('No simulated roads near that spot - move the map over the camera and press "Simulate this view" first.');
  const run = ++tw.run, alive = () => tw.run === run && tw.cam === c && tw.help === h, D = Math.PI / 180;
  const f0 = fr.W / 2 / Math.tan(22.5 * D), aims = h.aims.slice();
  stopTwin(); h.busy = true; helpMsg(`Lining up the road paint from the aerial photo (${POOL.n} threads, a few seconds)...`);
  try {
    delete GROUND[c.name];   // the paint is cut out around the camera: it moved
    const G = await groundFor(c, { x: g.x, y: g.y });
    if (!alive()) return;
    // position known: search heading +-30 deg around each marked view center (a PTZ is on one of them now), tilt
    // +-12, zoom 3x either way of a 45 deg lens; the height as typed, a bit lower, a bit higher. Over the worker pool.
    const SPAN = 30, n = Math.max(1, Math.round(POOL.n / 3 / aims.length)), jobs = [];
    for (const ll of aims) {
      const a = toXYp(ll[0], ll[1]), dist = Math.max(5, Math.hypot(a.x - g.x, a.y - g.y)), yaw = Math.atan2(a.y - g.y, a.x - g.x);
      for (const hk of [0.75, 1, 1.35]) for (let k = 0; k < n; k++) {
        const off = -SPAN + ((2 * k + 1) * SPAN) / n, hh = Hm * hk;
        jobs.push(ptzCall({ type: 'aim', G, rgba: fr.rgba, W: fr.W, H: fr.H, top: fr.top,
          p0: { x: g.x, y: g.y, h: hh, yaw: yaw + off * D, pitch: Math.atan2(hh, dist), f: f0, roll: 0 },
          o: { lock: true, yawSpan: Math.ceil(SPAN / n), pitchSpan: 12, zoomSpan: 3 } }));
      }
    }
    const good = (await Promise.all(jobs)).filter((r) => r.ok && r.r);
    if (!alive()) return;
    if (!good.length) return helpMsg('Could not line it up. Check the two marks and the height, then try again - or use Points... to click matching spots.');
    const r = good.reduce((x, y) => (y.r.cost < x.r.cost ? y : x)).r, q = scaleCam(r.p, 1 / fr.k);
    tw.pairs = []; tw.pins = []; tw.autoP = q; tw.views = []; tw.vi = -1; tw.ptz = newPtz();   // old views were from the wrong spot
    tw.swings = aims.length > 1 ? aims : null;
    if (pg !== PLANE_GEN) return helpMsg('The map area changed while fitting - try again.');
    setCamModel(q, Math.round(fr.W / fr.k), Math.round(fr.H / fr.k));
    pinView(thumbOf(fr.rgba, fr.W, fr.H, fr.top));
    helpOpen(false);
    autoMsg((aims.length > 1 ? `PTZ with ${aims.length} views marked; when it swings, it re-aims around those first. ` : '') +
      `Calibrated from your marks: ${Math.round(r.fit * 100)}% of the road paint lines up (height ${q.h.toFixed(0)} m, ` +
      `${(2 * Math.atan(fr.W / 2 / r.p.f) / D).toFixed(0)} deg wide view).` + (r.fit < 0.35 ? ' Not a clear match - re-mark and try again, or Adjust view... to bend it by hand.' : ' If the view is off the paint, Adjust view... bends it by hand.'));
  } catch (err) { if (alive()) helpMsg('Could not line it up: ' + err.message); }
  finally { if (tw.help === h) { h.busy = false; helpMsg(); } }
}
$('twHelp').onclick = () => helpOpen(!tw.help);
$('twHelpPos').onclick = () => { tw.help.mode = 'pos'; helpMsg(); };
$('twHelpDir').onclick = () => { tw.help.mode = 'dir'; tw.help.aims = []; helpDraw(); helpMsg(); };
$('twHelpPtz').onchange = $('twHelpSw').onchange = () => { const h = tw.help; if (!h) return; h.aims = h.aims.slice(-helpN()); if (h.mode !== 'pos') h.mode = h.aims.length < helpN() ? 'dir' : null; helpDraw(); helpMsg(); };
$('twHelpGo').onclick = () => helpFit();
$('twHelpX').onclick = () => helpOpen(false);

// ---------- click -> overlay: the automatic chain for an uncalibrated camera ----------
// Open a camera with no saved calibration and it calibrates itself: the roads around it get loaded if they
// are not, the road paint is lined up from the aerial photo (seconds; retroreflective paint reads at night
// too), and only when the paint does not agree enough does it fall back to watching cars in the traffic.
// The confident answer is applied, saved as this camera's calibration and overlaid on the map - no clicks,
// no dots. Help calibrate stays as the manual path if the chain cannot settle one.
function bboxAroundCam(c) {
  return [c.lat - 0.006, c.lon - 0.008, c.lat + 0.006, c.lon + 0.008].map((v) => +v.toFixed(4));
}
let camAreaLoad = null;   // the loadBox in flight for the camera just opened, so twinOpenCam and autoChain share it
function ensureCamArea(c) {   // clicking a camera should give you its roads AND traffic running there: load what is missing, resume the sim if paused
  if (A && camInArea(c)) return Promise.resolve(true);
  if (camAreaLoad && camAreaLoad.c === c) return camAreaLoad.p;
  const p = loadBox(bboxAroundCam(c), 'camera ' + c.name).then((ok) => {
    if (camAreaLoad && camAreaLoad.c === c) camAreaLoad = null;
    if (ok && !running) { running = true; $('run').textContent = 'Pause'; }
    return ok;
  });
  camAreaLoad = { c, p };
  return p;
}
async function autoChain(c) {
  const run = ++tw.run, alive = () => tw.run === run && tw.cam === c;
  let pg = PLANE_GEN;
  stopTwin(); helpOpen(false); tw.calib = false; $('twCalBox').hidden = true;
  const step = (m) => { if (alive()) autoMsg(m); };
  // C1: the roads around the camera, without asking
  if (!A || !A.net || !camInArea(c)) {
    step('Auto-calibrating: loading the roads around this camera from OpenStreetMap...');
    const ok = await ensureCamArea(c);
    if (!alive()) return;
    if (!ok || !camInArea(c)) { helpOpen(true); return autoMsg('Auto-calibrating: could not load the roads around this camera - use Help calibrate to mark it instead.'); }
  }
  const g = toXYp(c.lon, c.lat);
  if (!A.net.list.some((e) => e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < LC.R))) { helpOpen(true); return autoMsg('Auto-calibrating: no roads near this camera in OpenStreetMap - nothing to overlay it on.'); }
  // C1b: put the picture on the map at once where the road says it most likely looks (dimmed until lined up)
  const vE = $('camV'), est = () => { if (alive() && !tw.camP && !tw.estP && vE.videoWidth) estimateCam(tw, vE.videoWidth, vE.videoHeight); };
  est(); if (!tw.estP) vE.addEventListener('loadedmetadata', est, { once: true });
  let fr = null;
  for (let k = 0; k < 30 && !fr && alive(); k++) { fr = grabFrame(); if (!fr) await new Promise((ok) => setTimeout(ok, 500)); }
  if (!alive()) return;
  if (!fr) { helpOpen(true); return autoMsg((tw.estP ? 'Placed from the road it is listed on (dimmed: not lined up). ' : '') + 'The video gives no picture to line up, so it stays rough - Help calibrate or Adjust view... set it by hand.'); }
  // Union of a few frames (brightest ever seen, ~2.5 s): at night one frame only shows paint where the beams
  // happen to be falling, so a single-frame mask is a lucky patch and the aim becomes a lottery. The union covers
  // every lane the beams swept while passing cars stay sparse one-frame blobs the chamfer ignores.
  const frames = [fr];
  for (let k = 0; k < 4 && alive(); k++) { await new Promise((ok) => setTimeout(ok, 600)); const f2 = grabFrame(); if (f2 && f2.W === fr.W) frames.push(f2); }
  let frC = fr;
  if (frames.length > 1) {
    const n = fr.W * fr.H * 4, u = new Uint8ClampedArray(n);
    for (const f of frames) for (let i = 0; i < n; i++) u[i] = Math.max(u[i], f.rgba[i]);
    frC = { ...fr, rgba: u };
  }
  // too dark to see the road paint (night): don't guess. The road estimate stays on the map, dimmed; the paint match
  // and the traffic watch both need light (calbench: 0/16 at night), so it is tried again when the camera is next opened.
  const night = lowLight(c, frC);   // night: try the road directions only, show the result dimmed, save nothing
  // step 1: road paint from the aerial photo: heading all the way round, tilt and zoom searched, two mast heights
  step(`Auto-calibrating: lining up the road paint from the aerial photo (${POOL.n} threads)...`);
  const D = Math.PI / 180, f0 = fr.W / 2 / Math.tan(22.5 * D);
  let best = null, all = [], guided = null;
  try {
    delete GROUND[c.name];   // cut the paint around this camera fresh
    const G = await groundFor(c, g);
    if (!alive()) return;
    // step 1a: only the headings along the roads at the camera; a good fit there is taken without the blind circle
    guided = await aimGuided(G, frC, c, g, null, night ? 1.15 : null);   // night: the paint score widens a guess past the road (I-395 MM 3.9 NB)
    if (!alive()) return;
    if (guided) { all.push(...guided.all); best = guided; }
    if (guided && guided.r.fit < 0.45) step(`Auto-calibrating: the roads' directions did not line up well enough (${Math.round(guided.r.fit * 100)}%) - searching all the way round...`);
    // blind circle: one mast height, the one for this kind of road (two doubled the wait for little gain)
    if (!night && (!guided || guided.r.fit < 0.45)) for (const h of [tw.estP && tw.estP.h > 14 ? 15 : 10]) {
      const r = await aimSplit(G, frC, { x: g.x, y: g.y, h, yaw: 0, pitch: Math.atan2(h, 60), f: f0, roll: 0 }, { lock: true, pitchSpan: 15, zoomSpan: 2 });
      if (!alive()) return;
      all.push(...(r.all || []));
      if (r.ok && r.r && (!best || r.r.fit > best.r.fit)) best = r;
    }
  } catch (err) { if (alive()) step('Auto-calibrating: the aerial photo would not load (' + err.message + '); watching traffic instead.'); }
  best = alongRoad(best, all, tw); if (guided && guided.r && acrossRoad(guided.r.p.yaw, tw)) guided = null;   // never across its highway
  if (night) {
    if (pg === PLANE_GEN && guided && guided.r.fit >= 0.45 && !tw.camP) setEstimate(scaleCam(guided.r.p, 1 / fr.k), Math.round(fr.W / fr.k), Math.round(fr.H / fr.k), tw, true);
    return autoMsg('It is dark, so the road paint can\'t be trusted: shown dimmed ' + (guided && guided.r.fit >= 0.45 ? 'where the paint best fits its road' : 'where its road says it looks') +
      ', nothing saved. It lines itself up when you open it in daylight. Wrong? Point where it looks... below, then one click on the map.');
  }
  if (best && best.r && best.r.fit >= 0.45) {
    const p = scaleCam(best.r.p, 1 / fr.k);
    tw.pairs = []; tw.pins = []; tw.autoP = p; tw.views = []; tw.vi = -1; tw.ptz = newPtz();
    if (pg !== PLANE_GEN) return autoMsg('The map area changed while aiming - try again.');
    setCamModel(p, Math.round(fr.W / fr.k), Math.round(fr.H / fr.k));   // glides from the estimate (buildProj)
    const th = thumbOf(fr.rgba, fr.W, fr.H, fr.top);
    pinView(th);
    const list = dirAlts(all.filter((r) => r.r.fit >= 0.3));
    tw.alts = list.length > 1 ? { cam: c, list, k: fr.k, W: Math.round(fr.W / fr.k), H: Math.round(fr.H / fr.k), th } : null; tw.altI = 0;
    autoMsg(`Auto-calibrated from the road paint: ${Math.round(best.r.fit * 100)}% of the paint lines up. Overlay is on and saved for this camera - ` +
      `facing the wrong way? Edit > ${tw.alts ? `Try another direction (${list.length - 1} more) or ` : ''}Point where it looks... ` + 'Adjust view... if it still looks off.');
    return;
  }
  // the paint did not settle it: the road-guided aim, if it found some paint, is still a better rough placement
  if (pg === PLANE_GEN && guided && guided.r.fit >= 0.25 && !tw.camP && alive()) setEstimate(scaleCam(guided.r.p, 1 / fr.k), Math.round(fr.W / fr.k), Math.round(fr.H / fr.k), tw, true);
  // step 2: the paint did not agree enough - watch traffic for cars (slower; needs cars in the picture)
  step('Auto-calibrating: the paint did not agree enough - watching the traffic for cars (up to ~90 s)' + (tw.estP ? '; meanwhile it is shown dimmed where the road says it looks' : '') + '...');
  await autoCal();
}

// ---------- wiring ----------
function twinOpenCam(c) {   // called by openCam: load this camera's saved calibration, or ask for help
  cancelAuto(); autoMsg(''); helpOpen(false); pointOpen(false); pickClose();
  stopTwin(); tw.cam = c; camOpShow(); dropPoleTwins(c); tw.pairs = []; tw.pend = null; tw.fit = null; tw.view = null; tw.calib = false;
  tw.camP = tw.autoP = tw.estP = null; tw.pins = []; tw.lines = [];
  // the last camera's picture comes off the map now: left up, it kept its last frame where that camera looks until
  // the new one had a view, and for a camera that never got one it stayed for good ("picking up the last two cams and
  // glitching them side by side", Justin, 2026-12-16)
  buildProj();
  $('twMove').disabled = true; moveOpen(false);
  $('twAdj').disabled = true; adjOpen(false);
  tw.views = []; tw.vi = -1; tw.swings = null; tw.ptz = newPtz(); $('twPtzBox').hidden = true;
  tw.trim = null; tw.trimMode = false; tw.tdrag = null; $('twTrimBox').hidden = true;
  $('twCalBox').hidden = true;
  if (c.peek && !(A && camInArea(c))) { autoMsg('Viewing only. Move the map here and press Simulate this view to overlay it.'); return; }
  if (driveOn() && !camManual(c.name)) { autoMsg('Drive mode: video only (not lined up by you, so it is not put on the road).'); return; }
  $('twAdj').disabled = false;   // hand adjust is available at once, auto-calibration or not
  ensureCamArea(c);   // clicking a camera = its roads load and traffic runs there, without being asked
  const saved = JSON.parse(localStorage.getItem('twin:' + c.name) || 'null');
  tw.ok = !!(saved && saved.ok);
  if (saved && !saved.cam && saved.trim) {   // trim-only save: lon/lat needs no roads - apply now, load roads behind it
    loadCamModel(saved); ensureCamArea(c); return;
  }
  if (saved && (saved.cam || saved.trim)) {   // a trim drawn before calibration still has to come back
    const v = $('camV');
    let fired = false;
    const go = () => { if (fired) return; fired = true;
      const done = (ok) => { if (tw.cam !== c) return;
        if (ok || !saved.cam) loadCamModel(saved);   // a trim-only save lives in lon/lat: it needs no roads
        else autoMsg('Could not load the roads around this camera - the overlay needs them.');
        if (ok && pickOn() && !camManual(c.name) && !ptzSkip(c.name)) pickStart(c);   // machine aims only: still offer the four directions
      };
      ensureCamArea(c).then(done, () => done(false));
    };
    if (v.videoWidth) go(); else { v.addEventListener('loadedmetadata', go, { once: true }); setTimeout(go, 5000); }   // a dead stream must not strand the saved trim
    return;
  }
  if (!saved) ptzListLoad().then(() => {   // first time: calibrate itself from the picture (roads + road paint, then traffic as fallback);
    if (tw.cam !== c) return;
    if (ptzSkip(c.name)) return autoMsg('Marked PTZ: not placed by itself. Point where it looks... or Adjust view... sets it by hand.');
    if (pickOn()) pickStart(c);   // test setting: four direction previews to click instead of the paint search
    else autoChain(c);   // Help calibrate stays one click away as the manual path if the chain cannot settle one
  });
  if (saved && A) tw.pairs = saved.pairs.map((p) => { const g = toXYp(p.ll[0], p.ll[1]); return { img: p.img, ll: p.ll, gnd: [g.x, g.y] }; });
  const v = $('camV');
  if (tw.pairs.length >= 4) { if (v.videoWidth) refit(); else v.addEventListener('loadedmetadata', refit, { once: true }); }
  else { drawCalPts(); buildProj(); $('twGo').disabled = true; }
}
function twinCloseCam() { pickClose(); cancelAuto(); helpOpen(false); moveOpen(false); adjOpen(false); $('twMove').disabled = true; $('twAdj').disabled = true; tw.camP = tw.estP = null; stopTwin(); tw.cam = null; tw.view = null; buildProj(); map.getSource('twPts').setData(FC([])); }
$('twCal').onclick = () => {
  tw.calib = !tw.calib; if (tw.calib) { helpOpen(false); moveOpen(false); } $('twCalBox').hidden = !tw.calib;
  if (tw.calib) { $('cam').style.width = '660px'; fitOnScreen($('cam')); stopTwin(); calMsg(); }
  else $('cam').style.width = '372px';
};
$('twDone').onclick = () => { tw.calib = false; $('twCalBox').hidden = true; $('cam').style.width = '372px'; };
$('twUndo').onclick = () => { if (tw.pend) tw.pend = null; else tw.pairs.pop(); refit(); };
$('twClear').onclick = () => { tw.pairs = []; tw.pend = null; refit(); };
$('twGo').onclick = () => (TW ? stopTwin() : startTwin());
const twLayers = () => {
  map.addSource('twPts', { type: 'geojson', data: FC([]) });
  map.addLayer({ id: 'twPts', type: 'circle', source: 'twPts',
    paint: { 'circle-radius': 6, 'circle-color': '#ffff00', 'circle-stroke-color': '#000', 'circle-stroke-width': 2, 'circle-pitch-alignment': 'map' } });
  map.addSource('twHelp', { type: 'geojson', data: FC([]) });
  map.addLayer({ id: 'twHelpRay', type: 'line', source: 'twHelp', filter: ['==', ['get', 'k'], 'ray'],
    paint: { 'line-color': '#ff00ff', 'line-width': 3, 'line-dasharray': [2, 1] } });
  map.addLayer({ id: 'twHelpPts', type: 'circle', source: 'twHelp', filter: ['!=', ['get', 'k'], 'ray'],
    paint: { 'circle-radius': ['match', ['get', 'k'], 'cam', 8, 6], 'circle-color': ['match', ['get', 'k'], 'cam', '#ff00ff', '#ffffff'],
      'circle-stroke-color': '#000', 'circle-stroke-width': 2 } });
  map.addSource('twTrim', { type: 'geojson', data: FC([]) });   // the map-space keep-rectangle over the projection
  map.addLayer({ id: 'twTrimF', type: 'fill', source: 'twTrim', paint: { 'fill-color': '#00e5ff', 'fill-opacity': 0.06 } });
  map.addLayer({ id: 'twTrimL', type: 'line', source: 'twTrim', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': '#00e5ff', 'line-width': 2, 'line-dasharray': [3, 2] } });
  map.addLayer({ id: 'twTrimH', type: 'circle', source: 'twTrim', filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': ['match', ['get', 'k'], 'rot', 7, 6], 'circle-color': ['match', ['get', 'k'], 'rot', '#ffd400', '#ffffff'],
      'circle-stroke-color': '#00a5b8', 'circle-stroke-width': 2 } });
  map.addSource('twAim', { type: 'geojson', data: FC([]) });   // "Show aim": footprint outline + heading arrow
  map.addLayer({ id: 'twAim', type: 'line', source: 'twAim',
    paint: { 'line-color': ['match', ['get', 'k'], 'arrow', '#ff2d2d', '#ffe600'], 'line-width': ['match', ['get', 'k'], 'arrow', 4, 2.5], 'line-opacity': 0.95 } });
  map.addSource('twMoveRay', { type: 'geojson', data: FC([]) });   // where the camera looks while "Move on map..." is on
  map.addLayer({ id: 'twMoveRay', type: 'line', source: 'twMoveRay',
    paint: { 'line-color': '#ff00ff', 'line-width': 2.5, 'line-dasharray': [3, 2], 'line-opacity': 0.9 } });
};
mapReady.then(twLayers);   // same moment map.html adds its own layers (not 'load', which waits for every aerial tile)
setInterval(twinStatus, 1000);
(function loop() {
  if (tw.cam) { projAnim(tw); drawProj(tw, $('camV')); drawOverlay(); }
  if (window.FLEET) for (const s of FLEET.cams.values()) if (s.proj && s.proj.anim) projAnim(s);
  if (window.fleetDraw) fleetDraw();
  requestAnimationFrame(loop);
})();
