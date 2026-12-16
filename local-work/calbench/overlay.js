// overlay.js - draws the road map onto saved camera pictures (data/calref), through a camera pose, so the fit can be
// judged by eye. Writes overlay/<cam>.json (road lines in pixels for each pose); overlay.py draws them.
//   node overlay.js            poses: 'saved' (the view the picture was saved with) and 'prior' (campose first guess)
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '../../sandbox');
const N = require(SB + '/net.js'), O = require(SB + '/osm.js'), CP = require(SB + '/campose.js'), A = require(SB + '/autocal.js');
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
const safe = (k) => k.replace(/[^A-Za-z0-9]+/g, '_');
const { roadLines, toPix } = require('./overlaylib.js');

const out = [];
for (const f of fs.readdirSync(SB + '/data/calref').sort()) {
  const [n, rest] = f.split('__'), t = Number(rest.split('_')[0]), slot = rest.includes('night') ? 'night' : 'day';
  const key = Object.keys(cams).find((k) => safe(k) === n); if (!key) continue;
  const c = cams[key], views = c.views && c.views.length ? c.views : [c];
  const v = views.find((q) => q.t === t) || views.find((q) => Math.abs((q.t || 0) - t) < 5000);
  if (!v || !v.cam) continue;
  const ll = c.at || [v.cam.lon, v.cam.lat], a = areas.find((q) => inside(q.bbox, ll[0], ll[1]));
  if (!a) continue;
  const W = v.W || 640, H = v.H || 480, P = a.proj;
  const loc = (lon, lat) => ({ x: (lon - P.lon0) * P.kx, y: (lat - P.lat0) * P.ky });
  const saved = { ...v.cam, ...loc(v.cam.lon, v.cam.lat) };
  const g = loc(ll[0], ll[1]);
  const pri = CP.camPriors({ name: key, lon: ll[0], lat: ll[1] }, a.net, g);
  const priors = pri.slice(0, 4).map((_, i) => CP.camPriorPose({ name: key }, a.net, g, W, H, i, pri)).filter(Boolean);
  const lines = roadLines(a.net, g);
  const brg = (p) => Math.round((((90 - p.yaw / D) % 360) + 360) % 360);
  const rec = { file: f, name: key, slot, manual: !!v.manual, W, H, saved: { brg: brg(saved), h: saved.h, pitch: +(saved.pitch / D).toFixed(1), lines: toPix(lines, saved, W, H) },
    priors: priors.map((p) => ({ brg: brg(p), h: p.h, pitch: +(p.pitch / D).toFixed(1), lines: toPix(lines, p, W, H) })) };
  fs.writeFileSync(path.join(__dirname, 'overlay', safe(key) + '__' + t + '.json'), JSON.stringify(rec));
  out.push(`${key.padEnd(40)} ${slot.padEnd(5)} ${v.manual ? 'hand' : 'auto'}  saved ${rec.saved.brg}  priors ${rec.priors.map((q) => q.brg).join(',')}`);
}
console.log(out.join('\n') + `\n${out.length} pictures inside the bundled road areas`);
