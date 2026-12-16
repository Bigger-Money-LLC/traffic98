// Drive mode: follow the phone's GPS. The map rides along heading-up with you low on the screen and the camera window
// keeps showing the nearest live camera ahead. Video only: no traffic sim, no road loading, no camera pictures put on
// the map (Justin: drive mode is for the cameras; the sim and projection only cost a phone memory).
// Needs https (GitHub Pages) or localhost: browsers only give GPS to secure pages.
const DRIVE = {
  on: false, camAuto: (typeof window === 'undefined' ? '1' : localStorage.getItem('t98:driveCam') ?? '1') === '1', watch: null, fix: null, head: null, hold: 0, camI: -1, camT: 0, lastEase: 0, autoKm0: null,
  slow: {}, hazT: 0, hazard: null, lock: null, marker: null, iv: null,
  AHEAD_M: 3000,     // cameras up to this far ahead
  CONE: 70,          // ... and within this many degrees of your heading (stopped / no heading: nearest any way)
  SWITCH: 0.7,       // a new camera must score this much better than the shown one to replace it
  CAM_HOLD: 15e3,    // ms: at least this long on one camera
  HOLD_MS: 20e3,     // ms: after you pan / zoom the map yourself, follow pauses this long (or press Recenter)
  HAZ_M: 2500, HAZ_CARS: 6,
};

// ---- pure helpers (node-tested in drivetest.js) ----
const D2R = Math.PI / 180;
function geoDist(lo1, la1, lo2, la2) {   // m, flat-earth (fine over a few km)
  const k = Math.cos(((la1 + la2) / 2) * D2R);
  return Math.hypot((lo2 - lo1) * 111320 * k, (la2 - la1) * 110574);
}
function geoBearing(lo1, la1, lo2, la2) {   // deg, 0 = north, clockwise
  const k = Math.cos(((la1 + la2) / 2) * D2R);
  return (Math.atan2((lo2 - lo1) * k, la2 - la1) / D2R + 360) % 360;
}
const angDiff = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
// score of camera [lon, lat, kind] for a driver at fix {lon, lat, head (deg | null)}: lower = better, Infinity = no.
// Live video (kind 2) beats a still photo; a camera straight ahead beats one off to the side.
function camScore(cam, fix, P = DRIVE) {
  const d = geoDist(fix.lon, fix.lat, cam[0], cam[1]);
  if (d > P.AHEAD_M) return Infinity;
  let off = 0;
  if (fix.head !== null && d > 60) {   // right under you counts either way
    off = angDiff(geoBearing(fix.lon, fix.lat, cam[0], cam[1]), fix.head);
    if (off > P.CONE) return Infinity;
  }
  return d * (cam[2] === 2 ? 1 : 1.6) * (1 + off / 90);
}
// which camera to show: best-scoring one; keep the current one unless it dropped out or a new one is clearly better
function pickCam(cams, fix, cur, P = DRIVE, ok = () => true) {
  let bi = -1, bs = Infinity;
  for (let i = 0; i < cams.length; i++) {
    if (Math.abs(cams[i][1] - fix.lat) > 0.03 || !ok(i)) continue;   // ~3.3 km: skip the far ones quickly
    const s = camScore(cams[i], fix, P);
    if (s < bs) { bs = s; bi = i; }
  }
  if (cur >= 0 && cur < cams.length) {
    const cs = camScore(cams[cur], fix, P);
    if (cs < Infinity && !(bs < P.SWITCH * cs)) return cur;
  }
  return bi;
}
// zoom for a speed (m/s): close in town, wider on the freeway so more road ahead is on screen
const driveZoom = (v) => Math.max(14.8, Math.min(16.8, 16.8 - Math.log2(1 + (v || 0) / 6)));

if (typeof window !== 'undefined') window.DRIVE = DRIVE;   // map.html checks window.DRIVE (a const isn't a window property)
if (typeof module !== 'undefined') module.exports = { DRIVE, geoDist, geoBearing, angDiff, camScore, pickCam, driveZoom };

// ---- browser ----
if (typeof window !== 'undefined') {
  const $d = (id) => document.getElementById(id);
  const metric = !/^en-(US|GB|LR|MM)/.test(navigator.language || 'en-US');   // mph in the US (and UK roads)
  const fmtV = (v) => (metric ? `${Math.round(v * 3.6)} km/h` : `${Math.round(v * 2.237)} mph`);
  const fmtD = (m) => (metric ? (m < 1000 ? `${Math.round(m / 50) * 50} m` : `${(m / 1000).toFixed(1)} km`) : `${(m / 1609).toFixed(1)} mi`);

  const bar = document.createElement('div');
  bar.id = 'driveBar'; bar.hidden = true;
  bar.style.cssText = 'position:fixed;left:50%;top:6px;transform:translateX(-50%);z-index:60;max-width:96vw;background:#c0c0c0;border:2px outset #fff;'
    + 'padding:3px 6px;font:12px/1.35 "MS Sans Serif",Tahoma,sans-serif;display:flex;gap:6px;align-items:center;box-shadow:1px 1px 0 #000';
  bar.innerHTML = '<span id="drvTxt" style="white-space:normal"></span><button id="drvRe" style="min-width:0;padding:2px 8px" hidden>Recenter</button>'
    + '<button id="drvCam" style="min-width:0;padding:2px 8px">Cam</button><button id="drvStop" style="min-width:0;padding:2px 8px">Stop</button>';
  document.body.appendChild(bar);
  // phone: one big thumb button starts drive mode (no menus); map.html CSS shows it only on touch phones
  const fab = document.createElement('button');
  fab.id = 'driveFab'; fab.textContent = 'Drive'; fab.title = 'Drive mode: follow my GPS, show the camera ahead';
  fab.onclick = () => { if (!DRIVE.camAuto) { DRIVE.camAuto = true; localStorage.setItem('t98:driveCam', '1'); } driveStart(); };
  document.body.appendChild(fab);

  function driveMsg() {
    const f = DRIVE.fix, parts = [];
    if (!f) parts.push('<b>Drive mode</b> - waiting for GPS...');
    else {
      parts.push(`<b>Drive</b> ${fmtV(f.v || 0)}`);
      if (!DRIVE.camAuto) parts.push('Auto camera off');
      else if (DRIVE.routeCam) parts.push(`Route cam #${DRIVE.routeCam.n} ${fmtD(DRIVE.routeCam.d)} ahead on route`);
      else if (DRIVE.routeCam === null) parts.push('No more cameras on your route');
      else if (DRIVE.camI >= 0 && CAMS && CAMS[DRIVE.camI]) parts.push(`Cam ${fmtD(geoDist(f.lon, f.lat, CAMS[DRIVE.camI][0], CAMS[DRIVE.camI][1]))} ahead`);
      else if (CAMS) parts.push('No camera ahead');
    }
    $d('drvTxt').innerHTML = parts.join(' &middot; ');   // only numbers + esc()'d OSM names go in
    $d('drvRe').hidden = !(Date.now() < DRIVE.hold);
    $d('drvCam').textContent = DRIVE.camAuto ? 'Cam off' : 'Cam on';
  }

  function marker() {
    if (DRIVE.marker) return DRIVE.marker;
    const el = document.createElement('div');
    el.style.cssText = 'width:26px;height:26px;pointer-events:none';
    el.innerHTML = '<svg viewBox="0 0 26 26" width="26" height="26"><path d="M13 1 L19 11 L7 11 Z" fill="#1a73e8" stroke="#fff" stroke-width="1.5" id="drvArrow"/>'
      + '<circle cx="13" cy="15" r="7" fill="#1a73e8" stroke="#fff" stroke-width="2.5"/></svg>';
    DRIVE.marker = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' });
    return DRIVE.marker;
  }

  // the shown camera's own pin (the camera icons are small and easy to lose next to the video)
  function camPin() {
    if (DRIVE.camPin) return DRIVE.camPin;
    const el = document.createElement('div');
    el.style.cssText = 'width:30px;height:30px;pointer-events:none';
    el.innerHTML = '<svg viewBox="0 0 30 30" width="30" height="30"><circle cx="15" cy="15" r="13" fill="#d00000" stroke="#fff" stroke-width="3"/>'
      + '<rect x="7" y="11" width="11" height="9" rx="1.5" fill="#fff"/><path d="M18 14 L23 11 L23 20 L18 17 Z" fill="#fff"/></svg>';
    DRIVE.camPin = new maplibregl.Marker({ element: el });
    return DRIVE.camPin;
  }
  const shownCam = () => (DRIVE.camI >= 0 && CAMS && CAMS[DRIVE.camI] && !$d('cam').hidden ? CAMS[DRIVE.camI] : null);
  // what the drive bar and the camera box cover: the map is laid out in the rest of the screen. Wide boxes cover the top
  // or bottom, narrow ones (a desktop camera window) a side; always leave at least 40% of the map free.
  function freePad() {
    const cv = map.getCanvas().getBoundingClientRect(), pad = { top: 0, bottom: 0, left: 0, right: 0 };
    for (const id of ['driveBar', 'cam']) {
      const el = $d(id); if (!el || el.hidden) continue;
      const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
      if (r.width > cv.width * 0.5) {
        if ((r.top + r.bottom) / 2 < cv.top + cv.height / 2) pad.top = Math.max(pad.top, r.bottom - cv.top);
        else pad.bottom = Math.max(pad.bottom, cv.bottom - r.top);
      } else if ((r.left + r.right) / 2 < cv.left + cv.width / 2) pad.left = Math.max(pad.left, r.right - cv.left);
      else pad.right = Math.max(pad.right, cv.right - r.left);
    }
    const fit = (a, b, n) => { const k = Math.min(1, (n * 0.6) / Math.max(1, pad[a] + pad[b])); pad[a] = Math.round(pad[a] * k); pad[b] = Math.round(pad[b] * k); };
    fit('top', 'bottom', cv.height); fit('left', 'right', cv.width);
    return pad;
  }
  function follow(force) {
    const f = DRIVE.fix;
    if (!f || (!force && Date.now() < DRIVE.hold)) return;
    const cv = map.getCanvas(), pad = freePad(), fw = cv.clientWidth - pad.left - pad.right, fh = cv.clientHeight - pad.top - pad.bottom;
    const bearing = f.head ?? map.getBearing(), cam = shownCam();
    DRIVE.lastEase = Date.now();
    DRIVE.easing = true;
    if (cam) {
      // a camera is up: zoom out to show you AND the camera (flat, heading-up), in the part of the map that's not covered
      camPin().setLngLat([cam[0], cam[1]]); if (!DRIVE.camPin._map) DRIVE.camPin.addTo(map);
      const k = Math.cos(f.lat * D2R), dx = (cam[0] - f.lon) * 111320 * k, dy = (cam[1] - f.lat) * 110574;
      const b = bearing * D2R, sx = Math.abs(dx * Math.cos(b) - dy * Math.sin(b)), sy = Math.abs(dx * Math.sin(b) + dy * Math.cos(b));
      const M = 50;   // px kept clear around the two pins
      const scale = Math.min((fw - 2 * M) / Math.max(sx, 1), (fh - 2 * M) / Math.max(sy, 1));   // px per m
      const zoom = Math.max(9, Math.min(driveZoom(f.v), Math.log2((40075016 * k * scale) / 512)));
      map.easeTo({ center: [(f.lon + cam[0]) / 2, (f.lat + cam[1]) / 2], zoom, pitch: 0, bearing, padding: pad,
        duration: force ? 800 : 950, easing: (t) => t });
    } else {
      if (DRIVE.camPin) DRIVE.camPin.remove();
      map.easeTo({ center: [f.lon, f.lat], zoom: driveZoom(f.v), pitch: 50, bearing, padding: pad,
        offset: [0, fh * 0.28], duration: force ? 800 : 950, easing: (t) => t });
    }
    map.once('moveend', () => { DRIVE.easing = false; });
  }

  // Standing still, a phone's fix wanders 5-30 m (more between buildings). Read as driving, that drift turned the map to
  // a random heading every few seconds and kept moving the area ahead, so the sim reloaded over and over until the
  // phone tab ran out of memory. Stopped = keep the last heading and leave the map where it is.
  const STOP_V = 1.5;   // m/s (~3 mph): below this the phone's own speed means stopped
  function onFix(p) {
    const c = p.coords, prev = DRIVE.fix, now = p.timestamp;
    const spd = c.speed != null && !isNaN(c.speed) && c.speed >= 0 ? c.speed : null;   // some phones send -1 / NaN
    const stopped = spd !== null && spd < STOP_V;
    let head = spd !== null && spd > 2 && c.heading != null && !isNaN(c.heading) ? c.heading : null;
    // some phones give no heading: take it from where we were 15+ m ago (one 1-s GPS step is under 15 m below ~34 mph),
    // and from further than the fix's own error (2x accuracy), or drift alone makes a heading
    const an = DRIVE.anchor, moved = an ? geoDist(an.lon, an.lat, c.longitude, c.latitude) : 0;
    const far = Math.max(15, 2 * (c.accuracy || 0));
    if (stopped) DRIVE.anchor = { lon: c.longitude, lat: c.latitude, t: now };   // heading starts fresh when you pull away
    else {
      if (head === null && an && moved > far) head = geoBearing(an.lon, an.lat, c.longitude, c.latitude);
      if (!an || moved > far) DRIVE.anchor = { lon: c.longitude, lat: c.latitude, t: now };
    }
    if (head === null && prev && (stopped || (an && now - an.t < 6000))) head = prev.head;   // keep the last one while stopped / rolling
    let v = spd;
    if (v === null && an && moved > far) v = moved / Math.max(0.5, (now - an.t) / 1000);
    else if (v === null && prev) v = an && now - an.t < 6000 ? prev.v : 0;
    DRIVE.fix = { lon: c.longitude, lat: c.latitude, head, v: v || 0, acc: c.accuracy, t: now };
    // not really moving (stopped, or still inside the fix's error from the last place we centred): hold the map
    const fc = DRIVE.fixC, still = fc && (stopped || (v || 0) < STOP_V) && head === fc.head
      && geoDist(fc.lon, fc.lat, c.longitude, c.latitude) < far;
    if (still) { DRIVE.fix.lon = fc.lon; DRIVE.fix.lat = fc.lat; }
    else DRIVE.fixC = { lon: c.longitude, lat: c.latitude, head };
    const m = marker().setLngLat([DRIVE.fix.lon, DRIVE.fix.lat]);
    if (!m._map) m.addTo(map);
    m.setRotation(head ?? 0); $d('drvArrow').style.display = head === null ? 'none' : '';
    if (!still) follow(false);
    camTick();
    driveMsg();
  }
  function onErr(e) {
    const why = e.code === 1 ? 'location permission was denied (allow it for this site in the browser settings)'
      : e.code === 2 ? 'no GPS position available' : 'GPS timed out - still trying';
    $d('drvTxt').innerHTML = '<b>Drive mode</b> - ' + why;
    if (e.code === 1) driveStop();
  }

  // nearest camera ahead -> the camera window (view-only: nothing loads for it)
  const camDead = (i) => typeof CAMDEAD !== 'undefined' && CAMDEAD.has(i);   // map.html: feed was dead this session
  function camTick() {
    const f = DRIVE.fix;
    if (!f || !CAMS || !DRIVE.camAuto || !$d('vCams').checked) return;
    if (typeof tw !== 'undefined' && (tw.help || tw.move || tw.adj || tw.calib)) return;   // the user is working on the camera: leave it
    // a planned route (route.js): the next camera ON the route ahead of you, however far - it opens view-only
    const rn = window.routeNextCam ? routeNextCam(f) : undefined;   // undefined = no route / you're off it
    if (rn !== undefined) {
      DRIVE.routeCam = rn;
      if (!rn || camDead(rn.i)) { if (DRIVE.camI >= 0) { DRIVE.camI = -1; closeCam(); } return; }
      if (rn.i !== DRIVE.camI) { DRIVE.camI = rn.i; DRIVE.camT = Date.now(); openCam(rn.i); }
      return;
    }
    DRIVE.routeCam = undefined;
    const inArea = (i) => !camDead(i);
    const cur = Date.now() - DRIVE.camT < DRIVE.CAM_HOLD && DRIVE.camI >= 0 ? DRIVE.camI : -1;
    const keep = cur >= 0 ? pickCam(CAMS, f, cur, { ...DRIVE, SWITCH: 0 }, inArea) : -1;   // hold time: keep it unless it dropped out
    const i = keep >= 0 ? keep : pickCam(CAMS, f, DRIVE.camI, DRIVE, inArea);
    if (i === DRIVE.camI || i < 0) {
      if (i < 0 && DRIVE.camI >= 0 && camScore(CAMS[DRIVE.camI], f) === Infinity) { DRIVE.camI = -1; closeCam(); follow(true); }   // it's behind you now: no stale feed
      return;
    }
    DRIVE.camI = i; DRIVE.camT = Date.now();
    openCam(i);
  }
  // open it, then reframe you + the camera once the box is up and again once the video has sized it
  function openCam(i) {
    Promise.resolve(openCamAt(i, true)).finally(() => { if (DRIVE.on && DRIVE.camI === i) { follow(true); setTimeout(() => DRIVE.on && follow(true), 1500); } });
  }

  async function driveStart() {
    if (!('geolocation' in navigator)) return winMsg('Drive mode', 'This browser has no GPS / location support.');
    if (!window.isSecureContext) return winMsg('Drive mode', 'Browsers only give your location to secure pages. Open Traffic98 from its https:// address (the phone link) or from localhost.');
    if (!localStorage.getItem('t98:driveOk')) {
      winMsg('Drive mode', `The map follows your GPS and shows the nearest live traffic camera ahead.<br><br>
        <b>For passengers, or a phone in a mount glanced at like a nav app.</b> Don't watch camera video while driving.<br><br>
        Your location stays on this phone: it is only used to move the map (nothing is sent or saved).`);
      localStorage.setItem('t98:driveOk', '1');
    }
    document.body.classList.add('driving');   // phone CSS: camera sheet = just a big video
    DRIVE.on = true; DRIVE.fix = null; DRIVE.fixC = null; DRIVE.anchor = null; DRIVE.hold = 0; DRIVE.camI = -1; DRIVE.slow = {}; DRIVE.hazard = null;
    DRIVE.autoKm0 = AUTO.km; AUTO.km = 0;   // no road loading while driving (not saved: back on Stop)
    if (map.getSource('cars')) map.getSource('cars').setData(FC([]));   // the sim is paused: don't leave frozen cars on screen
    if (!$d('vCams').checked) { $d('vCams').checked = true; $d('vCams').onchange(); }
    if (typeof PHONE === 'function' && PHONE() && !$d('ctlBody').hidden) $d('minCtl').click();   // phone: the map needs the screen
    bar.hidden = false; driveMsg();
    DRIVE.watch = navigator.geolocation.watchPosition(onFix, onErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
    DRIVE.iv = setInterval(driveMsg, 2000);
    try { DRIVE.lock = navigator.wakeLock ? await navigator.wakeLock.request('screen') : null; } catch (e) { DRIVE.lock = null; }
  }
  function driveStop() {
    document.body.classList.remove('driving');
    DRIVE.on = false;
    if (DRIVE.watch !== null) navigator.geolocation.clearWatch(DRIVE.watch);
    DRIVE.watch = null; clearInterval(DRIVE.iv);
    if (DRIVE.autoKm0 !== null) { AUTO.km = DRIVE.autoKm0; DRIVE.autoKm0 = null; }
    if (DRIVE.marker) DRIVE.marker.remove();
    if (DRIVE.camPin) DRIVE.camPin.remove();
    map.easeTo({ padding: { top: 0, bottom: 0, left: 0, right: 0 }, pitch: 0, duration: 300 });   // the map's own layout back
    if (DRIVE.lock) { DRIVE.lock.release().catch(() => {}); DRIVE.lock = null; }
    bar.hidden = true;
  }
  window.driveToggle = () => (DRIVE.on ? driveStop() : driveStart());
  // View menu: auto-show the nearest camera ahead. Needs your GPS, so switching it on also starts drive mode.
  window.driveCamToggle = () => {
    DRIVE.camAuto = !DRIVE.camAuto; localStorage.setItem('t98:driveCam', DRIVE.camAuto ? '1' : '0');
    if (DRIVE.camAuto && !DRIVE.on) return driveStart();
    if (DRIVE.camAuto) { DRIVE.camI = -1; camTick(); }
    driveMsg();
  };
  $d('drvStop').onclick = driveStop;
  $d('drvCam').onclick = () => { driveCamToggle(); if (!DRIVE.camAuto && DRIVE.camI >= 0) { DRIVE.camI = -1; closeCam(); follow(true); } };
  // a home-screen shortcut / bookmark to map.html?drive opens straight into drive mode
  if (/[?&]drive\b/.test(location.search)) setTimeout(() => fab.onclick(), 1500);
  $d('drvRe').onclick = () => { DRIVE.hold = 0; follow(true); driveMsg(); };
  document.addEventListener('visibilitychange', async () => {   // the wake lock drops when the tab is hidden
    if (DRIVE.on && document.visibilityState === 'visible' && navigator.wakeLock) try { DRIVE.lock = await navigator.wakeLock.request('screen'); } catch (e) {}
  });
  // you moved the map yourself (finger / mouse, not our follow): pause following, offer Recenter
  for (const ev of ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart'])
    map.on(ev, (e) => { if (DRIVE.on && e.originalEvent) { DRIVE.hold = Date.now() + DRIVE.HOLD_MS; driveMsg(); } });
}
