// route.js - Plan a route: from -> to (OpenStreetMap routing via the free OSRM server), then EVERY traffic camera on
// that route, in driving order, so you can look far down the road before you get there.
// Drive mode (drive.js) asks routeNextCam(fix) and shows the next camera on the route ahead of you.
// The geometry part is plain functions (node routetest.js); the window part only runs in the browser.

const ROUTE_M = 80;          // a camera within this many metres of the route line counts as "on the route"
const ROUTE_OFF_M = 150;     // further than this from the line = you're off the route (drive mode falls back)
const CELL = 0.01;           // grid cell, degrees (~1.1 km north-south)

// local metres around a latitude: good enough per segment, even on a cross-country route
const mx = (lon, lat) => lon * 111320 * Math.cos((lat * Math.PI) / 180), my = (lat) => lat * 110574;
const cellKey = (lon, lat) => Math.floor(lon / CELL) + ',' + Math.floor(lat / CELL);

// coords: [[lon, lat], ...] -> { pts, cum (metres along the route at each point), grid (cell -> segment indexes), len }
function routeIndex(coords) {
  const cum = [0];
  for (let j = 1; j < coords.length; j++) {
    const [a, b] = [coords[j - 1], coords[j]], la = (a[1] + b[1]) / 2;
    cum.push(cum[j - 1] + Math.hypot(mx(b[0], la) - mx(a[0], la), my(b[1]) - my(a[1])));
  }
  const grid = new Map(), pad = 0.0025;   // ~200 m: covers ROUTE_M and ROUTE_OFF_M
  for (let j = 0; j + 1 < coords.length; j++) {
    const [a, b] = [coords[j], coords[j + 1]];
    const x0 = Math.floor((Math.min(a[0], b[0]) - pad / Math.cos((a[1] * Math.PI) / 180)) / CELL), x1 = Math.floor((Math.max(a[0], b[0]) + pad / Math.cos((a[1] * Math.PI) / 180)) / CELL);
    const y0 = Math.floor((Math.min(a[1], b[1]) - pad) / CELL), y1 = Math.floor((Math.max(a[1], b[1]) + pad) / CELL);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = x + ',' + y; let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(j);
    }
  }
  return { pts: coords, cum, grid, len: cum[cum.length - 1] };
}
// nearest point of segment j to (lon, lat): { d (m), s (m along the route) }
function segNear(R, j, lon, lat) {
  const [a, b] = [R.pts[j], R.pts[j + 1]], la = (a[1] + b[1]) / 2;
  const ax = mx(a[0], la), ay = my(a[1]), bx = mx(b[0], la) - ax, by = my(b[1]) - ay, px = mx(lon, la) - ax, py = my(lat) - ay;
  const L2 = bx * bx + by * by, t = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0;
  return { d: Math.hypot(px - t * bx, py - t * by), s: R.cum[j] + t * Math.sqrt(L2) };
}
// every place the route passes within maxM of (lon, lat): [{ d, s }] (a route can pass the same spot twice)
function routeHits(R, lon, lat, maxM) {
  const l = R.grid.get(cellKey(lon, lat)); if (!l) return [];
  const out = [];
  for (const j of l) { const h = segNear(R, j, lon, lat); if (h.d <= maxM) out.push(h); }
  return out;
}
// cameras [[lon, lat, kind], ...] on the route, sorted by distance along it: [{ i, s, d }]
function camsOnRoute(R, cams, maxM = ROUTE_M) {
  let w = 180, e = -180, so = 90, n = -90;
  for (const [lo, la] of R.pts) { w = Math.min(w, lo); e = Math.max(e, lo); so = Math.min(so, la); n = Math.max(n, la); }
  const out = [];
  cams.forEach((c, i) => {
    if (c[0] < w - 0.01 || c[0] > e + 0.01 || c[1] < so - 0.01 || c[1] > n + 0.01) return;
    const hs = routeHits(R, c[0], c[1], maxM); if (!hs.length) return;
    const h = hs.reduce((a, b) => (b.d < a.d ? b : a));   // passed twice: list it where it's closest
    out.push({ i, s: h.s, d: h.d });
  });
  return out.sort((a, b) => a.s - b.s);
}
// where you are along the route: { s, d } or null if you're off it. hint = last s, so a route that passes the
// same spot twice (loops, out-and-back) keeps counting forward instead of jumping back
function routePos(R, lon, lat, hint = 0) {
  const hs = routeHits(R, lon, lat, ROUTE_OFF_M); if (!hs.length) return null;
  const best = hs.reduce((a, b) => (b.d < a.d ? b : a));
  const fwd = hs.filter((h) => h.d < best.d + 40 && h.s >= hint - 100).sort((a, b) => a.s - b.s)[0];
  return fwd || best;
}
// the next camera on the route ahead of position s: { k (index in cams), d (m ahead) } or null
function nextOnRoute(cams, s, behind = 15) {
  const k = cams.findIndex((c) => c.s > s + behind);
  return k < 0 ? null : { k, d: cams[k].s - s };
}

if (typeof module !== 'undefined') module.exports = { routeIndex, camsOnRoute, routePos, nextOnRoute, ROUTE_M };

// ---- browser ----
if (typeof window !== 'undefined') {
  const $r = (id) => document.getElementById(id);
  const RT = (window.ROUTE = { R: null, cams: [], names: [], sel: -1, lastS: 0, play: null, from: null, to: null });
  const mi = (m) => (m / 1609.34 < 0.1 ? Math.round(m * 3.281) + ' ft' : (m / 1609.34).toFixed(m < 16093 ? 1 : 0) + ' mi');
  const dur = (s) => (s < 3600 ? Math.round(s / 60) + ' min' : Math.floor(s / 3600) + ' h ' + Math.round((s % 3600) / 60) + ' min');
  const say = (t) => { $r('rStat').innerHTML = t; };

  async function geocode(q) {
    const ll = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);   // "38.89, -77.07"
    if (ll) return { name: q.trim(), lat: +ll[1], lon: +ll[2] };
    let r = location.protocol === 'file:' ? null : await fetch('geo?q=' + encodeURIComponent(q)).catch(() => null), hits;
    if (r && r.ok) hits = await r.json();
    else {
      r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + encodeURIComponent(q));
      if (!r.ok) throw new Error('address search HTTP ' + r.status);
      hits = (await r.json()).map((p) => ({ name: p.display_name, lat: +p.lat, lon: +p.lon }));
    }
    if (!hits.length) throw new Error(`couldn't find "${q}" - try adding the city or state`);
    return hits[0];
  }
  function here() {   // empty From = where you are: drive-mode fix, else a one-off GPS read, else the map centre
    if (window.DRIVE && DRIVE.fix) return Promise.resolve({ name: 'your location', lon: DRIVE.fix.lon, lat: DRIVE.fix.lat });
    const mid = () => { const c = map.getCenter(); return { name: 'the middle of the map (no GPS)', lon: c.lng, lat: c.lat }; };
    if (!navigator.geolocation) return Promise.resolve(mid());
    return new Promise((ok) => navigator.geolocation.getCurrentPosition(
      (p) => ok({ name: 'your location', lon: p.coords.longitude, lat: p.coords.latitude }), () => ok(mid()),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 }));
  }

  function layers() {
    if (map.getSource('route')) return;
    map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addSource('routeCams', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'routeCase', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 9, 'line-opacity': 0.85 } });
    map.addLayer({ id: 'routeLine', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#1a73e8', 'line-width': 5, 'line-opacity': 0.8 } });
    map.addLayer({ id: 'routeCamDot', type: 'circle', source: 'routeCams', paint: {
      'circle-radius': ['case', ['get', 'sel'], 11, 8], 'circle-color': ['case', ['get', 'sel'], '#c00000', ['==', ['get', 'kind'], 2], '#000080', '#606060'],
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'routeCamNum', type: 'symbol', source: 'routeCams', layout: { 'text-field': ['to-string', ['get', 'n']],
      'text-font': ['Noto Sans Regular'], 'text-size': 10, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#ffffff' } });
    map.on('click', 'routeCamDot', (e) => { const f = e.features && e.features[0]; if (f) pick(f.properties.n - 1); });
    map.on('mouseenter', 'routeCamDot', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'routeCamDot', () => { map.getCanvas().style.cursor = ''; });
  }
  function drawCams() {
    if (!map.getSource('routeCams')) return;
    map.getSource('routeCams').setData({ type: 'FeatureCollection', features: RT.cams.map((c, k) => ({ type: 'Feature',
      properties: { n: k + 1, kind: CAMS[c.i][2], sel: k === RT.sel }, geometry: { type: 'Point', coordinates: [CAMS[c.i][0], CAMS[c.i][1]] } })) });
  }
  function rowHtml(c, k) {
    const nm = RT.names[k] || '...', kind = CAMS[c.i][2] === 2 ? 'video' : 'photo';
    return `<tr data-k="${k}"${k === RT.sel ? ' class="highlighted"' : ''}><td>${k + 1}</td><td style="white-space:nowrap">${mi(c.s)}</td><td>${esc(nm)}</td><td>${kind}</td></tr>`;
  }
  function list() { $r('rList').innerHTML = RT.cams.map(rowHtml).join(''); }
  function pick(k, fly = true) {
    if (k < 0 || k >= RT.cams.length) return;
    RT.sel = k; list(); drawCams();
    const row = $r('rList').querySelector(`[data-k="${k}"]`); if (row) row.scrollIntoView({ block: 'nearest' });
    const c = CAMS[RT.cams[k].i];
    if (!$r('vCams').checked) { $r('vCams').checked = true; $r('vCams').onchange(); }
    openCamAt(RT.cams[k].i, true);
    if (fly && !(window.DRIVE && DRIVE.on)) map.easeTo({ center: [c[0], c[1]], zoom: Math.max(map.getZoom(), 13), duration: 900 });
    $r('rNow').textContent = `Camera ${k + 1} of ${RT.cams.length}, ${mi(RT.cams[k].s)} along the route`;
  }
  async function names() {   // the camera list only has positions: look up each name, a few at a time
    const want = RT.cams.slice(0, 2000), gen = RT.R;
    let next = 0, dirty = false;
    const tick = setInterval(() => { if (dirty) { dirty = false; list(); } }, 400);
    const worker = async () => {
      while (next < want.length && RT.R === gen) {
        const k = next++;
        try {
          const r = await fetch(`cam?v=${CAMV}&i=${want[k].i}`); if (!r.ok) continue;
          const c = await r.json(); RT.names[k] = c.n || c.src + ' camera'; dirty = true;
        } catch (e) { /* a missing name just stays "..." */ }
      }
    };
    await Promise.all([1, 2, 3, 4, 5, 6].map(worker));
    clearInterval(tick); if (RT.R === gen) list();
  }

  async function plan() {
    const toQ = $r('rTo').value.trim(), fromQ = $r('rFrom').value.trim();
    if (!toQ) return say('Type where you want to go.');
    if (!CAMS) return say('The camera list is still loading - try again in a moment.');
    stopPlay(); $r('rGo').disabled = true;
    try {
      say('Finding the places...');
      const [a, b] = await Promise.all([fromQ ? geocode(fromQ) : here(), geocode(toQ)]);
      say('Planning the route...');
      const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`);
      const j = await r.json();
      if (!r.ok || j.code !== 'Ok' || !j.routes || !j.routes.length) throw new Error('no driving route found' + (j.message ? ' (' + j.message + ')' : ''));
      const rt = j.routes[0];
      RT.R = routeIndex(rt.geometry.coordinates); RT.cams = camsOnRoute(RT.R, CAMS); RT.names = []; RT.sel = -1; RT.lastS = 0;
      RT.from = a; RT.to = b;
      layers();
      map.getSource('route').setData({ type: 'Feature', properties: {}, geometry: rt.geometry });
      drawCams(); list();
      const nv = RT.cams.filter((c) => CAMS[c.i][2] === 2).length;
      say(`<b>${mi(rt.distance)}, about ${dur(rt.duration)}</b> (no traffic) from ${esc(a.name.split(',')[0])} to ${esc(b.name.split(',').slice(0, 2).join(','))}.<br>`
        + (RT.cams.length ? `<b>${RT.cams.length} cameras</b> on the route (${nv} live video, ${RT.cams.length - nv} photo), in driving order. Click one to look.`
          : 'No traffic cameras on this route.'));
      $r('rNow').textContent = '';
      for (const id of ['rPrev', 'rNext', 'rPlay']) $r(id).disabled = !RT.cams.length;
      if (!(window.DRIVE && DRIVE.on)) {
        let w = 180, e = -180, s = 90, n = -90;
        for (const [lo, la] of rt.geometry.coordinates) { w = Math.min(w, lo); e = Math.max(e, lo); s = Math.min(s, la); n = Math.max(n, la); }
        map.fitBounds([[w, s], [e, n]], { padding: 60, duration: 1200, bearing: 0, pitch: 0 });
      }
      names();
    } catch (e) { say('Could not plan it: ' + esc(e.message)); }
    $r('rGo').disabled = false;
  }
  function clearRoute() {
    stopPlay(); RT.R = null; RT.cams = []; RT.names = []; RT.sel = -1;
    if (map.getSource('route')) { map.getSource('route').setData({ type: 'FeatureCollection', features: [] }); drawCams(); }
    list(); say(''); $r('rNow').textContent = '';
    for (const id of ['rPrev', 'rNext', 'rPlay']) $r(id).disabled = true;
  }
  // Play all: step through the route's cameras in order, 12 s each
  function stopPlay() { if (RT.play) { clearInterval(RT.play); RT.play = null; } $r('rPlay').textContent = 'Play all'; }
  function togglePlay() {
    if (RT.play) return stopPlay();
    pick(RT.sel < 0 || RT.sel >= RT.cams.length - 1 ? 0 : RT.sel + 1);
    RT.play = setInterval(() => (RT.sel >= RT.cams.length - 1 ? stopPlay() : pick(RT.sel + 1)), 12000);
    $r('rPlay').textContent = 'Stop';
  }

  // drive mode: next camera on the route ahead of you. undefined = no route or you're off it (drive.js does its
  // usual nearest-camera-ahead), null = none left on the route
  window.routeNextCam = (f) => {
    if (!RT.R || !RT.cams.length) return undefined;
    const p = routePos(RT.R, f.lon, f.lat, RT.lastS); if (!p) return undefined;
    RT.lastS = Math.max(RT.lastS, p.s - 50);
    const nx = nextOnRoute(RT.cams, p.s); if (!nx) return null;
    if (RT.sel !== nx.k) { RT.sel = nx.k; list(); drawCams(); const row = $r('rList').querySelector(`[data-k="${nx.k}"]`); if (row) row.scrollIntoView({ block: 'nearest' }); }
    return { i: RT.cams[nx.k].i, n: nx.k + 1, d: nx.d };
  };
  window.routeOpen = () => { $r('route').hidden = false; fitOnScreen($r('route')); $r('rTo').focus(); };

  $r('rGo').onclick = plan;
  for (const id of ['rFrom', 'rTo']) $r(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') plan(); });
  $r('rClr').onclick = clearRoute;
  $r('rPrev').onclick = () => { stopPlay(); pick(Math.max(0, RT.sel - 1)); };
  $r('rNext').onclick = () => { stopPlay(); pick(Math.min(RT.cams.length - 1, RT.sel + 1)); };
  $r('rPlay').onclick = togglePlay;
  $r('rList').onclick = (e) => { const tr = e.target.closest('[data-k]'); if (tr) { stopPlay(); pick(+tr.dataset.k); } };
  $r('rX').onclick = () => { stopPlay(); $r('route').hidden = true; };   // closing keeps the route (and drive mode's use of it)
}
