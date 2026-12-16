// osmaim.js - aims saved camera pictures against lane lines drawn from the OSM road map (no aerial photo), the same
// guided search the app runs (lock position, +-20 deg around the first road headings), and scores the saved view the
// same way. Needs overlay.js run first (it writes overlay/*.json and overlay.py writes overlay/raw/*.rgba).
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '../../sandbox');
const N = require(SB + '/net.js'), O = require(SB + '/osm.js'), CP = require(SB + '/campose.js'), L = require(SB + '/linecal.js');
const D = Math.PI / 180, LW = 3.5;
const sample = (f) => { const w = {}; new Function('window', fs.readFileSync(SB + '/data/' + f, 'utf8'))(w); return w.T98_SAMPLE; };
const prep = (a) => { const base = O.osmToBase(a.osm, a.bbox); return { ...a, net: N.buildNet(base), proj: base.proj }; };
const areas = [
  { osm: JSON.parse(fs.readFileSync(SB + '/data/rev395.json', 'utf8')), bbox: [38.824, -77.107, 38.878, -77.043] },
  (() => { const s = sample('arlington.js'); return { osm: s.osm, bbox: s.bbox }; })(),
  (() => { const s = sample('fairfax.js'); return { osm: s.osm, bbox: s.bbox }; })(),
].map(prep);
const inside = (b, lon, lat) => lat > b[0] + 0.001 && lat < b[2] - 0.001 && lon > b[1] + 0.001 && lon < b[3] - 0.001;
const cams = JSON.parse(fs.readFileSync(SB + '/data/shared-calib.json', 'utf8')).cams;
// lane lines of every road near g as ground points every 0.5 m (each lane boundary of each direction)
function laneLines(net, g, R = 150) {
  const pts = [], seen = new Set();
  for (const e of net.list) {
    if (!e.pts || e.pts.length < 2 || (e.level || 0) !== 0) continue;
    if (!e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < R + 50)) continue;
    const nl = e.nl || 1, side = e.rev != null ? 0 : -nl / 2;
    for (let i = 0; i + 1 < e.pts.length; i++) {
      const [ax, ay] = e.pts[i], [bx, by] = e.pts[i + 1], len = Math.hypot(bx - ax, by - ay) || 1, nx = (by - ay) / len, ny = -(bx - ax) / len;
      for (let s = 0; s < len; s += 0.5) {
        const x0 = ax + ((bx - ax) * s) / len, y0 = ay + ((by - ay) * s) / len;
        if (Math.hypot(x0 - g.x, y0 - g.y) > R) continue;
        for (let k = 0; k <= nl; k++) {
          const o = (side + k) * LW, x = x0 + nx * o, y = y0 + ny * o, key = Math.round(x * 2) + ',' + Math.round(y * 2);
          if (!seen.has(key)) { seen.add(key); pts.push([x, y]); }
        }
      }
    }
  }
  return pts;
}
const brg = (p) => Math.round((((90 - p.yaw / D) % 360) + 360) % 360);
const only = process.argv[2];
for (const f of fs.readdirSync(path.join(__dirname, 'overlay')).filter((x) => x.endsWith('.json') && !x.endsWith('.aim.json') && x.includes('__')).sort()) {
  if (only && !f.includes(only)) continue;
  const r = JSON.parse(fs.readFileSync(path.join(__dirname, 'overlay', f), 'utf8'));
  const c = cams[r.name], t = Number(f.split('__')[1].split('.')[0]);
  const views = c.views && c.views.length ? c.views : [c], v = views.find((q) => q.t === t) || views[0];
  const ll = c.at || [v.cam.lon, v.cam.lat], a = areas.find((q) => inside(q.bbox, ll[0], ll[1])), P = a.proj;
  const loc = (lon, lat) => ({ x: (lon - P.lon0) * P.kx, y: (lat - P.lat0) * P.ky });
  const g = loc(ll[0], ll[1]), W = r.W, H = r.H;
  const rgba = new Uint8ClampedArray(fs.readFileSync(path.join(__dirname, 'overlay/raw', f.replace('.json', '.rgba'))));
  const top = L.bannerTop(rgba, W, H), V = L.videoFeatures(rgba, W, H, top);
  const G = laneLines(a.net, g);
  const saved = { ...v.cam, ...loc(v.cam.lon, v.cam.lat) };
  const sc = L.lineScore(G, V, saved);
  const list = CP.camPriors({ name: r.name, lon: ll[0], lat: ll[1] }, a.net, g).slice(0, 4);
  const p0 = list.length && CP.camPriorPose({ name: r.name }, a.net, g, W, H, 0, list);
  const t0 = Date.now(); let best = null;
  if (p0) for (const cnd of list) {
    const res = L.lineCalibrate(G, V, { ...p0, yaw: cnd.yaw }, { lock: true, yawSpan: 20, pitchSpan: 12, zoomSpan: Number(process.env.ZS || 3) });
    if (res && (!best || res.cost < best.cost)) best = res;
  }
  const out = { file: f, saved: { brg: brg(saved), cost: +sc.cost.toFixed(3), fit: +sc.fit.toFixed(2) } };
  if (best) out.osm = { brg: brg(best.p), cost: +best.cost.toFixed(3), fit: +best.fit.toFixed(2), pitch: +(best.p.pitch / D).toFixed(1), fov: +(2 * Math.atan(W / 2 / best.p.f) / D).toFixed(0), p: best.p };
  const { roadLines, toPix } = require('./overlaylib.js');
  if (best) out.osm.lines = toPix(roadLines(a.net, g), best.p, W, H);
  fs.writeFileSync(path.join(__dirname, 'overlay', f.replace('.json', '.aim.json')), JSON.stringify(out));
  console.log(`${r.name.padEnd(40)} ${r.slot.padEnd(5)} saved ${out.saved.brg} cost ${out.saved.cost} fit ${out.saved.fit} | osm-aim ${best ? `${out.osm.brg} cost ${out.osm.cost} fit ${out.osm.fit} pitch ${out.osm.pitch} fov ${out.osm.fov}` : 'none'}  ${((Date.now() - t0) / 1000).toFixed(0)}s  G=${G.length} V=${V.pts.length}`);
}
