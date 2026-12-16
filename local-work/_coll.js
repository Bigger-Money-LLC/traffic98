// Collision probe: replays _pat.js's la_405 run (same seed/steps) and dumps every collision with edge context.
// usage: node _coll.js [secs=900] [area=la_405]
const D = 'C:/Users/godis/projects/traffic98/sandbox/';
const N = require(D + 'net.js'), O = require(D + 'osm.js');
const AREAS = { i395_arl: [38.845, -77.085, 38.868, -77.050], i66_arl: [38.876, -77.130, 38.892, -77.090], la_405: [33.930, -118.375, 33.945, -118.360], houston_katy: [29.780, -95.565, 29.792, -95.545] };
const T = +(process.argv[2] || 900), name = process.argv[3] || 'la_405', b = AREAS[name], INSIDE = 0.5, share = +(process.argv[4] || 0.5);
(async () => {
  const osm = await (await fetch(`http://localhost:8098/osm?bbox=${b.join(',')}&bld=0`)).json();
  const net = N.buildNet(O.osmToBase({ elements: osm.elements.filter((e) => e.type === 'node' || (e.tags && e.tags.highway)) }, b));
  const laneKm = net.list.reduce((s, e) => s + e.len * (e.nl || 1), 0) / 1000;
  const vph = Math.round(share * O.osmDemand(net) / (1 - INSIDE)), maxCars = Math.max(600, Math.min(8000, Math.round(25 * laneKm)));
  const S = N.createNetSim(net, { seed: +(process.argv[5] || 1) }); O.fillRoads(S, vph, maxCars);
  const E = (id) => net.edges[id] || net.list.find((e) => e.id === id);
  const desc = (id) => { const e = E(id); return e ? `${id} ${e.cls} "${e.name || ''}" nl=${e.nl} len=${e.len | 0} ${e.from}->${e.to} toFlow=${net.flow && net.flow[e.to] || '-'} toSig=${!!net.signals[e.to]}` : id; };
  let n = 0;
  while (S.t < T) {
    O.spawnTick(S, vph, maxCars, INSIDE); N.stepNet(S);
    if (S.collisions > n) {
      n = S.collisions; const h = S.lastHit;
      const car = S.cars.find((c) => c.id === h.car), L = S.cars.find((c) => c.id === h.leader);
      console.log(`#${n} t=${h.t.toFixed(1)} gap=${h.gap.toFixed(2)} car ${h.car} v=${h.v.toFixed(1)} s=${h.s.toFixed(1)} lane=${car && car.lane} | leader ${h.leader} s=${h.ls.toFixed(1)} v=${L && L.v.toFixed(1)} lane=${L && L.lane}`);
      console.log('   car edge   :', desc(h.edge)); console.log('   leader edge:', desc(h.ledge));
      if (car) console.log('   car route  :', JSON.stringify((car.route || []).slice(0, 4)), 'claim', JSON.stringify(car.claim || null), 'lc', car.lcT, car.lcFrom);
    }
  }
  console.log('done t=', S.t, 'collisions', S.collisions);
})();
