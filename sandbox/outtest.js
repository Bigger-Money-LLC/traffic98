// tod.js going-out check: on a Thursday at 5 pm, Key Bridge INTO Georgetown should queue harder than out of it
// (Justin drove it 2026-12-17: inbound backed up off the bridge into Rosslyn, outbound mostly clear) - and harder
// than the same hour with the going-out layer off. Needs serve.js running (roads + spots from its OSM cache).
// node outtest.js  [MIN=10]
const N = require('./net.js'), O = require('./osm.js'), T = require('./tod.js');
const BBOX = [38.893, -77.085, 38.912, -77.055], MIN = +(process.env.MIN || 10);
const get = async (bld) => (await (await fetch(`http://localhost:8098/osm?bbox=${BBOX.join(',')}&bld=${bld}`)).json()).elements;
(async () => {
  const osm = { elements: await get(0) }, spotsEl = await get(3);
  const base = O.osmToBase(osm, BBOX), net = N.buildNet(base), P = base.proj, city = T.cityNear(P.lon0, P.lat0);
  const spots = T.outSpots(spotsEl, P);
  const bridge = net.list.filter((e) => /Key Bridge/.test(e.name || ''));
  console.log(`${net.list.length} edges, ${spots.length} going-out spots, ${bridge.length} Key Bridge edges, city ${city && city.name}`);
  // inbound = bridge pieces heading north (into Georgetown); plus everything within 400 m south of the bridge's south end
  const nodes = net.nodes, north = (e) => nodes[e.to].y > nodes[e.from].y;
  const inb = new Set(bridge.filter(north).map((e) => e.id)), outb = new Set(bridge.filter((e) => !north(e)).map((e) => e.id));
  const h = 17, b = T.rushAt(h), vph = Math.round(0.6 * O.osmDemand(net) / 0.5);
  let fail = 0;
  const res = {};
  for (const [name, dow] of [['off', -1], ['Mon', 1], ['Thu', 4], ['Fri', 5]]) {
    const S = N.createNetSim(net, { seed: 1 });
    S.city = city;
    T.todSet(S, b, (city.lon - P.lon0) * P.kx, (city.lat - P.lat0) * P.ky);
    T.outSet(S, dow < 0 ? 0 : T.outAt(h, dow), spots);
    O.fillRoads(S, vph, 1500);
    let qi = 0, qo = 0, qr = 0, n = 0;   // qr: queued in Rosslyn, waiting to get onto the bridge into DC
    while (S.t < MIN * 60) {
      O.spawnTick(S, vph, 1500, 0.5); N.stepNet(S);
      if (S.k % 20 || S.t < 120) continue;
      n++;
      for (const c of S.cars) { const id = c.route[c.ri]; if (c.v < 3) { if (inb.has(id)) qi++; else if (outb.has(id)) qo++; else if (c.route.slice(c.ri, c.ri + 6).some((r) => inb.has(r))) qr++; } }
    }
    res[name] = { in: qi / n + qr / n, out: qo / n, bad: S.collisions + S.boxConflicts };
    console.log(`${name.padEnd(3)} go ${(S.out ? S.out.go : 0).toFixed(2)}  slow cars on Key Bridge: inbound ${(qi / n).toFixed(1)} (+${(qr / n).toFixed(1)} queued in Rosslyn)  outbound ${(qo / n).toFixed(1)}  trips ${S.done}  collisions+box ${res[name].bad}`);
    if (res[name].bad) fail++;
  }
  if (!(res.Thu.in > res.off.in)) { console.log('FAIL: going out did not add inbound queue'); fail++; }
  if (!(res.Thu.in > res.Thu.out)) { console.log('FAIL: Thursday 5 pm inbound not worse than outbound'); fail++; }
  console.log(fail ? `FAIL ${fail}` : 'PASS');
  process.exit(fail ? 1 : 0);
})();
