// Reversible lanes check (osm.js reversibleDirs) on the I-395 Express Lanes, Shirlington -> Pentagon:
// node revtest.js  -> morning all inbound (north-east, toward DC), evening all outbound, no dead ends or head-on
// meetings inside the map, and a short sim runs with no collisions.
const fs = require('fs'), N = require('./net.js'), O = require('./osm.js'), T = require('./tod.js');
const BBOX = [38.835, -77.090, 38.870, -77.045];
const osm = JSON.parse(fs.readFileSync(__dirname + '/data/rev395.json', 'utf8'));
const city = T.cityNear((BBOX[1] + BBOX[3]) / 2, (BBOX[0] + BBOX[2]) / 2);
let fail = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
for (const inbound of [true, false]) {
  const base = O.osmToBase(osm, BBOX, { rev: { inbound, lon: city.lon, lat: city.lat } });
  const P = base.proj, cx = (city.lon - P.lon0) * P.kx, cy = (city.lat - P.lat0) * P.ky;
  const rev = base.edges.filter((e) => e.rev);
  const keys = new Set(rev.map((e) => e.id.slice(0, -1)));
  const both = [...keys].filter((k) => rev.some((e) => e.id === k + 'f') && rev.some((e) => e.id === k + 'r'));
  // mainline: share of motorway length heading toward downtown
  let tow = 0, all = 0;
  for (const e of rev.filter((q) => q.cls === 'motorway')) {
    const a = e.pts[0], b = e.pts[e.pts.length - 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    all += L; if (Math.hypot(b[0] - cx, b[1] - cy) < Math.hypot(a[0] - cx, a[1] - cy)) tow += L;
  }
  // a node inside the map where reversible edges only arrive (or only leave) and nothing else connects = dead end
  const inN = {}, outN = {};
  for (const e of base.edges) { (outN[e.from] ||= []).push(e); (inN[e.to] ||= []).push(e); }
  const near = (n) => { const q = base.nodes[n]; return Math.abs(q.x) > (BBOX[3] - BBOX[1]) / 2 * P.kx - 30 || Math.abs(q.y) > (BBOX[2] - BBOX[0]) / 2 * P.ky - 30; };
  const dead = [];
  for (const e of rev) {
    if (!(outN[e.to] || []).length && !near(e.to)) dead.push(e.id + ' ends');
    if (!(inN[e.from] || []).length && !near(e.from)) dead.push(e.id + ' starts');
  }
  const tag = inbound ? 'AM' : 'PM';
  ok(rev.length > 10, `${tag}: ${rev.length} reversible edges`);
  ok(!both.length, `${tag}: none two-way (${both.length})`);
  ok(inbound ? tow / all > 0.95 : tow / all < 0.05, `${tag}: express mainline toward downtown ${(100 * tow / all).toFixed(0)}% (want ${inbound ? 'all' : 'none'})`);
  ok(dead.length === 0, `${tag}: dead ends inside the map: ${dead.length}${dead.length ? ' ' + dead.slice(0, 4).join(', ') : ''}`);
  const net = N.buildNet(base), S = N.createNetSim(net, { seed: 1 }), vph = Math.round(0.3 * O.osmDemand(net) / 0.5);
  O.fillRoads(S, vph, 600);
  let onRev = 0;
  while (S.t < 300) { O.spawnTick(S, vph, 600, 0.5); N.stepNet(S); if (S.k % 20 === 0) onRev += S.cars.filter((c) => /r?$/.test(c.route[c.ri]) && net.edges[c.route[c.ri]] && net.edges[c.route[c.ri]].rev).length; }
  ok(S.collisions + S.boxConflicts === 0, `${tag}: 5 min sim: trips ${S.done}, collisions+box ${S.collisions + S.boxConflicts}, car-samples on express ${onRev}`);
}
console.log(fail ? 'FAIL' : 'ALL PASS');
