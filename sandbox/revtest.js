// Reversible lanes check (osm.js reversibleDirs) on the I-395 Express Lanes, Shirlington -> Pentagon:
// node revtest.js  -> morning all inbound (north-east, toward DC), evening all outbound, no dead ends or head-on
// meetings inside the map, and a short sim runs with no collisions.
const fs = require('fs'), N = require('./net.js'), O = require('./osm.js'), T = require('./tod.js'), RV = require('./reversible.js');
const BBOX = [38.835, -77.090, 38.870, -77.045];
const osm = JSON.parse(fs.readFileSync(__dirname + '/data/rev395.json', 'utf8'));
const city = T.cityNear((BBOX[1] + BBOX[3]) / 2, (BBOX[0] + BBOX[2]) / 2);
let fail = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
// published schedule (expresslanes.com/learn-the-lanes), Eastern time
const at = (iso) => RV.revStates({ date: new Date(iso) }).va95;
for (const [iso, want, what] of [
  ['2026-12-14T08:00:00-05:00', 'N', 'Mon 8 am'], ['2026-12-14T11:30:00-05:00', 'X', 'Mon 11:30 reversing'],
  ['2026-12-14T17:00:00-05:00', 'S', 'Mon 5 pm'], ['2026-12-15T00:30:00-05:00', 'S', 'Tue 0:30 (still south)'],
  ['2026-12-15T02:00:00-05:00', 'X', 'Tue 2 am reversing'], ['2026-12-15T06:00:00-05:00', 'N', 'Tue 6 am'],
  ['2026-12-19T10:00:00-05:00', 'S', 'Sat 10 am (south from Fri)'], ['2026-12-19T15:00:00-05:00', 'X', 'Sat 3 pm reversing'],
  ['2026-12-19T20:00:00-05:00', 'N', 'Sat 8 pm'], ['2026-12-13T12:00:00-05:00', 'N', 'Sun noon'],
  ['2026-07-08T10:30:00-04:00', 'X', 'summer Wed 10:30 reversing'], ['2026-07-08T13:30:00-04:00', 'S', 'summer Wed 1:30 pm'],
  ['2026-05-25T15:00:00-04:00', 'N', 'Memorial Day 3 pm'], ['2026-05-26T01:30:00-04:00', 'N', 'Tue after Memorial Day 1:30 am'],
  ['2026-12-14T13:00:00Z', 'N', 'Mon 8 am ET given in UTC'],
]) ok(at(iso) === want, `schedule ${what}: ${at(iso)} (want ${want})`);
ok(RV.parseLive('Open northbound') === 'N' && RV.parseLive('Open southbound') === 'S' && RV.parseLive('Closed for reversal') === 'X', 'live status text parsed');
for (const [inbound, va95] of [[true, 'N'], [false, 'S'], [true, 'X']]) {
  const base = O.osmToBase(osm, BBOX, { rev: { states: { generic: inbound ? 'in' : 'out', va95 }, lon: city.lon, lat: city.lat } });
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
  for (const e of va95 === 'X' ? base.edges : rev) {   // closed: nothing may lead into the shut lanes
    if (!(outN[e.to] || []).length && !near(e.to)) dead.push(e.id + ' ends');
    if (!(inN[e.from] || []).length && !near(e.from)) dead.push(e.id + ' starts');
  }
  const tag = va95;
  if (va95 === 'X') { ok(rev.length === 0, `X: express lanes closed, ${rev.length} reversible edges`); }
  else ok(rev.length > 10, `${tag}: ${rev.length} reversible edges`);
  ok(!both.length, `${tag}: none two-way (${both.length})`);
  if (va95 !== 'X') ok(inbound ? tow / all > 0.95 : tow / all < 0.05, `${tag}: express mainline toward DC ${(100 * tow / all).toFixed(0)}% (want ${inbound ? 'all' : 'none'})`);
  // closed: every edge is checked, against the open map's own dead ends (parking aisles etc. already end inside it)
  if (va95 === 'N') globalThis.BASE_DEAD = new Set(base.edges.filter((e) => !(outN[e.to] || []).length && !near(e.to)).map((e) => e.id + ' ends').concat(base.edges.filter((e) => !(inN[e.from] || []).length && !near(e.from)).map((e) => e.id + ' starts')));
  if (va95 === 'X') for (let i = dead.length - 1; i >= 0; i--) if (BASE_DEAD.has(dead[i])) dead.splice(i, 1);
  ok(dead.length === 0, `${tag}: new dead ends inside the map: ${dead.length}${dead.length ? ' ' + dead.slice(0, 4).join(', ') : ''}`);
  const net = N.buildNet(base), S = N.createNetSim(net, { seed: 1 }), vph = Math.round(0.3 * O.osmDemand(net) / 0.5);
  O.fillRoads(S, vph, 600);
  let onRev = 0;
  while (S.t < 300) { O.spawnTick(S, vph, 600, 0.5); N.stepNet(S); if (S.k % 20 === 0) onRev += S.cars.filter((c) => /r?$/.test(c.route[c.ri]) && net.edges[c.route[c.ri]] && net.edges[c.route[c.ri]].rev).length; }
  ok(S.collisions + S.boxConflicts === 0, `${tag}: 5 min sim: trips ${S.done}, collisions+box ${S.collisions + S.boxConflicts}, car-samples on express ${onRev}`);
}
console.log(fail ? 'FAIL' : 'ALL PASS');
