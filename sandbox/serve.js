// Local server for map.html: serves this folder + a pass-through for live traffic feeds.
// Why: the MDOT CHART feeds send no CORS header, so a page can't fetch them directly.
// Only the fixed list below is fetched (public, no signup, no key); results cached 60 s; nothing stored on disk.
// Also /osm: OpenStreetMap roads (+ buildings) for a box, raced across Overpass mirrors and kept in data/osmcache
// (OSM data is ODbL, fine to keep a local copy) so loading the same place again is instant.
// Also /cams + /cam: traffic camera positions from public DOT feeds worldwide (see cams.js).
// Run:  node serve.js   then open http://localhost:8098/map.html
const http = require('http'), fs = require('fs'), path = require('path');
const NZ = require('../local-work/normalize.js');
const { osmQuery } = require('./osm.js');
const crypto = require('crypto');
const CAMS = require('./cams.js');
const VA = require('./va511.js');
// SmarterRoads key: env SMARTERROADS_KEY or ~/.config/traffic98/smarterroads.key (never in the repo)
// SmarterRoads per-dataset tokens: ~/.config/traffic98/smarterroads.json (never in the repo)
const SR_CFG = (() => { try { return JSON.parse(require('fs').readFileSync(require('path').join(require('os').homedir(), '.config/traffic98/smarterroads.json'), 'utf8')); } catch { return null; } })();
const VA_CACHE = {};   // vaLive's feed cache

const PORT = +process.env.PORT || 8098, ROOT = __dirname;
const CHART = 'https://chartexp1.sha.maryland.gov/CHARTExportClientService/';
const FEEDS = {
  events: CHART + 'getEventMapDataJSON.do',
  closures: CHART + 'getActiveClosureMapDataJSON.do',
  cameras: CHART + 'getCameraMapDataJSON.do',
  speeds: CHART + 'getTSSMapDataJSON.do',
  wzdx: 'https://filter.ritis.org/wzdx_v4.1/mdot.geojson',
};
const TTL = 60e3, cache = {};
async function feed(name) {
  const c = cache[name];
  if (c && Date.now() - c.t < TTL) return c.data;
  const r = await fetch(FEEDS[name], { signal: AbortSignal.timeout(20e3) });
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const data = await r.json();
  cache[name] = { t: Date.now(), data };
  return data;
}

// GET /live?bbox=s,w,n,e  ->  { events, cameras, speeds, errors, fetched }
// events/speeds: inside the bbox (+300 m); cameras: the 6 nearest within 5 km (there are rarely any inside a small area)
async function live(bbox) {
  const raw = {}, errors = [];
  await Promise.all(Object.keys(FEEDS).map(async (k) => {
    try { raw[k] = await feed(k); } catch (e) { errors.push(String(e.message || e)); raw[k] = null; }
  }));
  let va = [], vaSpeeds = [], vaSrc = '';
  if (VA.vaTouches(bbox)) {
    try { const r = await VA.vaLive(fetch, SR_CFG, bbox, VA_CACHE); va = r.events; vaSpeeds = r.speeds; errors.push(...r.errors); vaSrc = r.source + ', '; }
    catch (e) { errors.push('VA 511: ' + (e.message || e)); }
  }
  const o = NZ.normalizeAll({ wzdx: raw.wzdx, events: raw.events, closures: raw.closures, cameras: raw.cameras, speeds: raw.speeds, dcCameras: null },
    { bbox, now: Date.now() });
  const [s, w, n, e] = bbox, pad = 0.003, lat0 = (s + n) / 2;
  const near = (r) => r.lat >= s - pad && r.lat <= n + pad && r.lon >= w - pad && r.lon <= e + pad;
  const km = (r) => Math.hypot((r.lon - (w + e) / 2) * 111.32 * Math.cos((lat0 * Math.PI) / 180), (r.lat - lat0) * 110.574);
  const cameras = o.cameras.filter((c) => c.streamUrl && km(c) < 5).sort((a, b) => km(a) - km(b)).slice(0, 6)
    .map((c) => ({ ...c, km: +km(c).toFixed(2) }));
  return { events: va.concat(o.events.filter(near)), speeds: vaSpeeds.concat(o.speedObs.filter(near)), cameras, errors, fetched: new Date().toISOString(),
    source: vaSrc + 'Maryland DOT SHA - CHART / MDOT WZDx' };
}

const OSM_HOSTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const OSM_DIR = path.join(ROOT, 'data', 'osmcache'), OSM_DAYS = 30;   // same as the map page's browser cache
async function osm(bbox, bld) {
  // bld: 0 roads, 1 roads + buildings, 2 buildings only (the map page asks for roads and buildings as separate grid squares)
  let q = bld === 2 ? `[out:json][timeout:90];way["building"](${bbox.join(',')});out geom;` : osmQuery(bbox);
  if (bld === 1) q = q.replace('out body;', 'out body;way["building"](' + bbox.join(',') + ');out geom;');
  const f = path.join(OSM_DIR, crypto.createHash('sha1').update(q).digest('hex').slice(0, 16) + '.json');
  if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < OSM_DAYS * 864e5) return { hit: true, body: fs.readFileSync(f) };
  // public servers are often full (429/502/504) or a mirror's database is down (200 with an error page):
  // ask all of them, retry the busy ones with backoff, first good answer wins and the rest are cancelled
  const ctl = new AbortController(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const body = await Promise.any(OSM_HOSTS.map(async (h) => {
    let err;
    for (let k = 0; k < 4 && !ctl.signal.aborted; k++) {
      if (k) await wait(3000 * 2 ** (k - 1));
      try {
        const r = await fetch(h, { method: 'POST', signal: ctl.signal, body: 'data=' + encodeURIComponent(q),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'traffic98/0.1 (personal hobby traffic simulator)' } });
        const t = await r.text();
        if (r.ok && t.startsWith('{') && t.includes('"elements"') && !t.includes('"remark": "runtime error')) return t;
        err = new Error(`${new URL(h).host}: HTTP ${r.status}${r.ok ? ' (server error page)' : ''}`);
        if (![429, 502, 503, 504].includes(r.status)) break;   // a broken mirror won't fix itself in seconds
      } catch (e) { err = e; if (ctl.signal.aborted) break; }
    }
    throw err;
  })).catch((e) => { throw new Error('OpenStreetMap servers busy, try again in a minute (' + (e.errors || [e]).map((x) => x.message).join('; ') + ')'); });
  ctl.abort();
  fs.mkdirSync(OSM_DIR, { recursive: true }); fs.writeFileSync(f, body);
  return { hit: false, body };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png' };
const GEO = new Map();
let LANE = null;   // /lanestatus cache
// Never die on one bad request: a stray error (a Snap helper that quit early, a tab closed mid-download) is logged
// and the server keeps serving. Before this, one 'write EOF' from snap.py's stdin killed Traffic98 for every window.
process.on('uncaughtException', (e) => console.error(new Date().toISOString(), 'kept running after:', e && e.stack || e));
process.on('unhandledRejection', (e) => console.error(new Date().toISOString(), 'kept running after:', e && e.stack || e));
// Snap's python: $PYTHON, else the project venv that has numpy + onnxruntime (onnxruntime has no wheel for every new
// python yet, and whatever 'python' is first on PATH may lack them), else plain 'python'.
const SNAP_PY = process.env.PYTHON || ['../local-work/.dvenv/Scripts/python.exe', '../local-work/.dvenv/bin/python'].map((q) => path.join(ROOT, q)).find((q) => fs.existsSync(q)) || 'python';
let snapQ = Promise.resolve();   // Snap runs one at a time: each is a heavy python + model load (RAM/CPU)
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/ping') { res.writeHead(200, { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); return res.end('traffic98'); }   // * so a double-clicked map.html (file://) can find us and hop over   // launcher + page heartbeat
    if (u.pathname === '/live') {
      const bbox = (u.searchParams.get('bbox') || '').split(',').map(Number);
      if (bbox.length !== 4 || bbox.some(isNaN)) { res.writeHead(400); return res.end('bbox=s,w,n,e'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(await live(bbox)));
    }
    if (u.pathname === '/cams') {   // every camera as [lon, lat, kind] (kind 2 = live video, 1 = still image); ~1 MB
      const m = await CAMS.allCams();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ v: m.t, counts: m.counts, errors: m.errors,
        pts: m.cams.map((c) => [+c.lo.toFixed(5), +c.la.toFixed(5), c.v ? 2 : 1]) }));
    }
    if (u.pathname === '/cam') {    // one camera's details, by its index in the /cams list of version v
      const m = await CAMS.allCams(), c = +u.searchParams.get('v') === m.t && m.cams[+u.searchParams.get('i')];
      if (!c) { res.writeHead(409); return res.end('camera list changed, reload the page'); }
      const d = c.id.startsWith('511:') ? { ...c, ...(await CAMS.camDetail(c.id)) } : c;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(d));
    }
    if (u.pathname === '/lanestatus') {   // 95/395 Express Lanes direction (expresslanes.com), cached 2 min
      if (!LANE || Date.now() - LANE.t > 120e3) {
        const r = await fetch('https://www.expresslanes.com/maps-api/lane-status', { headers: { 'User-Agent': 'Mozilla/5.0 traffic98' } });
        if (!r.ok) throw new Error('lane status HTTP ' + r.status);
        const j = await r.json();
        LANE = { t: Date.now(), body: JSON.stringify({ road95and395: j.road95and395 || null }) };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(LANE.body);
    }
    if (u.pathname === '/geo') {    // address search: OSM Nominatim (1 req/s policy; we only call it on Enter), cached
      const q = (u.searchParams.get('q') || '').trim().slice(0, 200);
      if (!q) { res.writeHead(400); return res.end('q=address'); }
      let body = GEO.get(q.toLowerCase());
      if (!body) {
        const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=' + encodeURIComponent(q),
          { headers: { 'User-Agent': 'traffic98/0.1 (personal hobby traffic simulator)', 'Accept-Language': 'en' } });
        if (!r.ok) throw new Error('address search failed: HTTP ' + r.status);
        body = JSON.stringify((await r.json()).map((p) => ({ name: p.display_name, lat: +p.lat, lon: +p.lon, bb: p.boundingbox.map(Number) })));
        GEO.set(q.toLowerCase(), body);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(body);
    }
    // GET/POST /lastarea - the last area being simulated (roads + buildings + edits), kept on disk so a reload
// reopens driving the same network instead of fetching it again. POST body is the whole area JSON.
const LAST = path.join(ROOT, 'data', 'lastarea.json');
if (u.pathname === '/lastarea') {
  if (req.method === 'POST') {
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 60e6) { res.writeHead(413); return res.end('too big'); } chunks.push(c); }
    const body = Buffer.concat(chunks).toString('utf8');
    JSON.parse(body);   // refuse garbage: a half-write must never become the saved area
    fs.mkdirSync(path.dirname(LAST), { recursive: true });
    const tmp = LAST + '.tmp'; fs.writeFileSync(tmp, body); fs.renameSync(tmp, LAST);   // atomic: readers never see a half file
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end('{"ok":1}');
  }
  if (fs.existsSync(LAST)) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return fs.createReadStream(LAST).on('error', () => res.destroy()).pipe(res); }
  res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  return res.end('{"error":"no saved area yet"}');
}
// POST /calref?cam=&t=&slot=day|night - a calibrated view's reference picture (JPEG) for the re-aim bank
if (u.pathname === '/calref' && req.method === 'POST') {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 2e6) { res.writeHead(413); return res.end('too big'); } chunks.push(c); }
  const b = Buffer.concat(chunks), q = u.searchParams, slot = q.get('slot') === 'night' ? 'night' : 'day';
  if (b[0] !== 0xff || b[1] !== 0xd8) { res.writeHead(400); return res.end('not a jpeg'); }
  const safe = String(q.get('cam') || '').replace(/[^A-Za-z0-9]+/g, '_').slice(0, 80) || 'cam';
  const name = `${safe}__${Number(q.get('t')) || 0}_${slot}.jpg`, D = path.join(ROOT, 'data', 'calref');
  fs.mkdirSync(D, { recursive: true }); fs.writeFileSync(path.join(D, name), b);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify({ ok: 1, u: 'data/calref/' + name }));
}
// POST /sharedcal - File > Share my camera calibrations: writes data/shared-calib.json (published with the site)
if (u.pathname === '/sharedcal' && req.method === 'POST') {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 30e6) { res.writeHead(413); return res.end('too big'); } chunks.push(c); }
  const o = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!o || typeof o.cams !== 'object') { res.writeHead(400); return res.end('no cams'); }
  const F = path.join(ROOT, 'data', 'shared-calib.json'), tmp = F + '.tmp';
  // merge: newest per camera wins; cameras only in the file (another browser) are kept
  let old = {}; try { old = JSON.parse(fs.readFileSync(F, 'utf8')).cams || {}; } catch (e) { /* first share */ }
  const st = (x) => (x && (x.savedT || x.sharedT)) || 0, cams = { ...old };
  for (const [k, v] of Object.entries(o.cams)) if (!cams[k] || st(v) >= st(cams[k])) cams[k] = v;
  const keys = Object.keys(cams).sort(), sorted = {}; for (const k of keys) sorted[k] = cams[k];   // stable order = small git diffs
  fs.writeFileSync(tmp, JSON.stringify({ t: Math.max(o.t || 0, ...keys.map((k) => st(cams[k]))), cams: sorted }, null, 0).replace(/,"(?=[^"]+":\{"cam")/g, ',\n"'));
  fs.renameSync(tmp, F);
  try {   // reference pictures no calibration points at any more (re-calibrated views) are dropped
    const D = path.join(ROOT, 'data', 'calref'), used = new Set();
    for (const c of Object.values(cams)) for (const v of c.views || []) for (const r of Object.values((v && v.refs) || {})) if (r && r.u) used.add(path.basename(r.u));
    for (const f of fs.existsSync(D) ? fs.readdirSync(D) : []) if (!used.has(f) && Date.now() - fs.statSync(path.join(D, f)).mtimeMs > 600e3) fs.unlinkSync(path.join(D, f));
  } catch (e) { console.warn('calref prune', e.message); }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify({ ok: 1, n: keys.length }));
}
// POST /sharedcal/publish - File > Publish camera calibrations to phone: commit data/shared-calib.json and push
// (origin pushes to both repos). Only that file and data/calref/ (re-aim reference pictures) are committed.
if (u.pathname === '/sharedcal/publish' && req.method === 'POST') {
  const git = (...a) => new Promise((ok) => require('child_process').execFile('git', a, { cwd: ROOT, windowsHide: true, timeout: 120e3 },
    (err, so, se) => ok({ err, out: String(so || '') + String(se || '') })));
  const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  fs.mkdirSync(path.join(ROOT, 'data', 'calref'), { recursive: true });
  await git('add', '-A', 'data/shared-calib.json', 'data/calref');
  const d = await git('diff', '--cached', '--quiet', '--', 'data/shared-calib.json', 'data/calref');
  if (!d.err) return send({ ok: 1, same: 1 });
  const c = await git('commit', '-m', 'Camera calibrations from PC (shared-calib.json + reference pictures)', '--', 'data/shared-calib.json', 'data/calref');
  if (c.err) return send({ ok: 0, error: c.out.trim().slice(-400) });
  const h = (await git('rev-parse', '--short', 'HEAD')).out.trim();
  const p = await git('push');
  if (p.err) return send({ ok: 0, error: 'committed ' + h + ' but push failed: ' + p.out.trim().slice(-400) });
  return send({ ok: 1, commit: h });
}
// POST /snap - refine a camera pose: snap.py matches the video against the aerial rendered through the pose (local, CPU)
if (u.pathname === '/snap' && req.method === 'POST') {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 40e6) { res.writeHead(413); return res.end('too big'); } chunks.push(c); }
  const out = await (snapQ = snapQ.catch(() => {}).then(() => new Promise((ok) => {
    const py = require('child_process').spawn(SNAP_PY, [path.join(ROOT, 'snap.py')], { windowsHide: true });
    let so = '', se = ''; py.stdout.on('data', (d) => (so += d)); py.stderr.on('data', (d) => (se += d));
    const kill = setTimeout(() => py.kill(), 300e3);   // Snap test (full-size picture + zoom tries) runs longer
    py.on('error', (e) => { clearTimeout(kill); ok(JSON.stringify({ ok: false, error: 'python not found: ' + e.message })); });
    py.on('close', () => { clearTimeout(kill); ok(so.trim() || JSON.stringify({ ok: false, error: (se.trim().split('\n').pop() || 'snap failed') })); });
    py.stdin.on('error', () => {});   // python quit before reading the frames: 'close' reports its error instead
    py.stdin.end(Buffer.concat(chunks));
  })));
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  return res.end(out);
}
if (u.pathname === '/osm') {
      const bbox = (u.searchParams.get('bbox') || '').split(',').map(Number);
      if (bbox.length !== 4 || bbox.some(isNaN) || bbox[2] - bbox[0] > 0.1 || bbox[3] - bbox[1] > 0.1) { res.writeHead(400); return res.end('bbox=s,w,n,e (max 0.1 deg)'); }
      const o = await osm(bbox, +u.searchParams.get('bld') || 0);
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Cache': o.hit ? 'hit' : 'miss' });
      return res.end(o.body);
    }
    const f = path.join(ROOT, path.normalize(decodeURIComponent(u.pathname)).replace(/^([\\/]\.\.)+/, ''));
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });   // never run yesterday's page
    fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  } catch (e) { if (res.headersSent) res.destroy(); else { res.writeHead(500); res.end(String(e.message || e)); } }
}).on('error', (e) => {   // a second copy started by hand: say so and leave, instead of a scary stack trace
  if (e.code === 'EADDRINUSE') { console.log(`Traffic98 is already running: open http://localhost:${PORT}/map.html`); process.exit(0); }
  throw e;
}).listen(PORT, '127.0.0.1', () => console.log(`Traffic98: http://localhost:${PORT}/map.html`));
