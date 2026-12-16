// posetest.js - does campose.js point new cameras the way Justin points them by hand?  node posetest.js
// Truth: every hand-set view in data/shared-calib.json whose camera sits inside one of the bundled OSM areas
// (rev395.json: Shirlington -> Pentagon; arlington.js: Rosslyn / I-66; fairfax.js: Old Town Fairfax). The prior starts from the camera's LISTED
// spot (the saved 'at'), as a brand-new camera would, and is scored on heading only (the paint match does the rest).
const fs = require('fs');
const N = require('./net.js'), O = require('./osm.js'), CPm = require('./campose.js');
const D = Math.PI / 180;
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fail++; };

function sample(file) {   // the bundled sample areas are browser scripts that set window.T98_SAMPLE
  const w = {}; new Function('window', fs.readFileSync(__dirname + '/data/' + file, 'utf8'))(w); return w.T98_SAMPLE;
}
const prep = (a) => { const base = O.osmToBase(a.osm, a.bbox); return { ...a, net: N.buildNet(base), proj: base.proj }; };
// the gate runs on the areas shipped in the repo, so it gives the same answer on every machine
const areas = [
  { osm: JSON.parse(fs.readFileSync(__dirname + '/data/rev395.json', 'utf8')), bbox: [38.824, -77.107, 38.878, -77.043] },
  (() => { const s = sample('arlington.js'); return { osm: s.osm, bbox: s.bbox }; })(),
  (() => { const s = sample('fairfax.js'); return { osm: s.osm, bbox: s.bbox }; })(),
].map(prep);
// Extra (report only): every area serve.js has fetched from OpenStreetMap on this machine (data/osmcache). On the PC
// that covers most cameras ever opened; `node posetest.js --fetch` with serve.js running asks it for the rest.
function cacheAreas() {
  const dir = __dirname + '/data/osmcache', out = [];
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir)) {
    try {
      const osm = JSON.parse(fs.readFileSync(dir + '/' + f, 'utf8')), ns = (osm.elements || []).filter((e) => e.type === 'node');
      if (ns.length < 20) continue;
      const lat = ns.map((e) => e.lat), lon = ns.map((e) => e.lon);
      out.push(prep({ osm, bbox: [Math.min(...lat), Math.min(...lon), Math.max(...lat), Math.max(...lon)], file: f }));
    } catch (e) {}
  }
  return out;
}

const cams = JSON.parse(fs.readFileSync(__dirname + '/data/shared-calib.json', 'utf8')).cams;
const handViews = (c) => (c.views && c.views.length ? c.views : [c]).filter((v) => v.manual && v.cam);
// where a brand-new camera would start: its listed spot ('at'); older saves without one use the hand-set position
const spot = (c) => c.at || (handViews(c)[0] && [handViews(c)[0].cam.lon, handViews(c)[0].cam.lat]);
const inside = (b, lon, lat) => lat > b[0] + 0.001 && lat < b[2] - 0.001 && lon > b[1] + 0.001 && lon < b[3] - 0.001;
function score(areaList) {
  const rows = [];
  for (const [name, c] of Object.entries(cams)) {
    const ll = spot(c); if (!ll || !handViews(c).length) continue;
    const [lon, lat] = ll;
    const a = areaList.find((q) => inside(q.bbox, lon, lat));
    if (!a) continue;
    const g = { x: (lon - a.proj.lon0) * a.proj.kx, y: (lat - a.proj.lat0) * a.proj.ky };
    const pri = CPm.camPriors({ name, lon, lat }, a.net, g);
    for (const v of handViews(c)) {
      const brg = (((90 - v.cam.yaw / D) % 360) + 360) % 360;
      const k = pri.findIndex((q) => Math.abs(((q.brg - brg + 540) % 360) - 180) < 30);
      rows.push({ name, k, n: pri.length, brg, t: v.t, ptz: handViews(c).length > 1, pose: CPm.camPriorPose({ name }, a.net, g, v.W || 640, v.H || 480, 0, pri), cls: CPm.camClass({ name }, a.net, g) });
    }
  }
  return rows;
}
const report = (rows, label) => {
  const n = rows.length, at = (m) => rows.filter((r) => r.k >= 0 && r.k < m).length, pc = (x) => Math.round((100 * x) / Math.max(1, n));
  console.log(`${n} hand-set views ${label}; heading prior within 30 deg of the hand heading:`);
  console.log(`  first ${at(1)} (${pc(at(1))}%), first two ${at(2)} (${pc(at(2))}%), first four ${at(4)} (${pc(at(4))}%), any ${at(99)} (${pc(at(99))}%)`);
  if (process.env.V) for (const r of rows) console.log(`  ${r.name.padEnd(36)} ${r.cls.padEnd(7)} hand ${String(Math.round(r.brg)).padStart(3)}  rank ${r.k}${r.ptz ? '  (one of several views)' : ''}`);
  return { n, at };
};
const all = Object.values(cams).reduce((m, c) => m + handViews(c).length, 0);
console.log(`${all} hand-set views on ${Object.values(cams).filter((c) => handViews(c).length).length} cameras in shared-calib.json`);

(async () => {
if (process.argv.includes('--fetch')) {   // warm data/osmcache through a running serve.js (it races the Overpass mirrors)
  const have = cacheAreas().concat(areas);
  for (const [name, c] of Object.entries(cams)) {
    const ll = spot(c); if (!ll || !handViews(c).length || have.some((q) => inside(q.bbox, ll[0], ll[1]))) continue;
    const r = 0.006, b = [ll[1] - r, ll[0] - r, ll[1] + r, ll[0] + r].map((x) => +x.toFixed(5));
    try { const res = await fetch('http://localhost:8098/osm?bbox=' + b.join(',')); console.log(`  ${name}: ${res.status} ${res.headers.get('x-cache') || ''}`); }
    catch (e) { console.log('  serve.js is not running (node serve.js), so nothing was fetched'); break; }
  }
}
const extra = cacheAreas();
if (extra.length) report(score(areas.concat(extra)), `with a road map on this machine (${extra.length} cached areas + the bundled ones)`);
const rows = score(areas), { n, at } = report(rows, 'inside the bundled areas (the gate)');
check(n >= 30, 'enough truth views to judge (' + n + ')');
// floors just under what was measured when this was written (34 views: first two 50%, first four 65%, any 68%): a
// change to campose.js that makes these worse fails here. The rest of the misses look across a junction, not along a road.
check(at(2) / n >= 0.45, 'right heading among the first two road directions on >= 45% of views');
check(at(4) / n >= 0.6, 'right heading among the first four on >= 60% of views');
const reach = rows.filter((r) => r.n);
check(reach.length >= n - 4 && reach.every((r) => r.pose && isFinite(r.pose.f) && r.pose.pitch > 0), `every camera with a road in reach gets a whole starting pose (${reach.length}/${n} in reach)`);
check(rows.filter((r) => /MM/.test(r.name)).every((r) => r.cls === 'freeway'), 'mile-marker cameras get the freeway defaults');
// no road nearby -> no guess (the caller then leaves the camera for the paint search / the user)
const empty = CPm.camPriors({ name: 'Nowhere' }, areas[0].net, { x: 1e6, y: 1e6 });
check(empty.length === 0 && CPm.camPriorPose({ name: 'Nowhere' }, areas[0].net, { x: 1e6, y: 1e6 }, 640, 480) === null, 'no roads within reach -> no guess');
check(JSON.stringify(CPm.cpNameParts('I-395 / MM 8.7 / NB')) === '[["r395"]]' && JSON.stringify(CPm.cpNameParts('Army Navy Dr at South Eads St')) === '[["army","navy"],["eads"]]', 'camera names split into the roads they mention');
console.log(fail ? `${fail} FAILED` : 'ALL PASS');
process.exit(fail ? 1 : 0);
})();
