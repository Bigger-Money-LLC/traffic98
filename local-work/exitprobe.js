// Freeway-exit probe: does the sim make a jam at every exit? For each freeway fork (motorway in, a *_link out),
// measure speed / vmax of THROUGH cars and EXITING cars in the 400 m before the gore, by lane, vs the same cars
// 400-1000 m upstream. Also why cars near forks are slow (car root cause, 'turn' slowdown, lane-change waits).
// usage: node exitprobe.js [secs=600] [area]
const D = 'C:/Users/godis/projects/traffic98/sandbox/', fs = require('fs');
const N = require(D + 'net.js'), O = require(D + 'osm.js');
const share = 0.5, INSIDE = 0.5, T = +(process.argv[2] || 600), only = process.argv[3];
const AREAS = {
  i395_arl: [38.845, -77.085, 38.868, -77.050],
  i66_arl: [38.876, -77.130, 38.892, -77.090],
  la_405: [33.930, -118.375, 33.945, -118.360],
  houston_katy: [29.780, -95.565, 29.792, -95.545],
};
const fast = (e) => e && (e.cls === 'motorway' || e.cls === 'trunk');
(async () => {
  for (const [name, b] of Object.entries(AREAS)) {
    if (only && only !== name) continue;
    let osm;
    for (let k = 0; k < 4 && !osm; k++) { try { osm = await (await fetch(`http://localhost:8098/osm?bbox=${b.join(',')}&bld=0`)).json(); } catch (e) { await new Promise((r) => setTimeout(r, 3000)); } }
    const net = N.buildNet(O.osmToBase({ elements: osm.elements.filter((e) => e.type === 'node' || (e.tags && e.tags.highway)) }, b));
    // freeway exits: fork flow nodes whose in-edge is a freeway and one out is a link
    const forks = Object.keys(net.flow).filter((id) => net.flow[id] === 'fork' && net.ins[id].some((i) => fast(net.edges[i])) && net.outs[id].some((o) => /_link$/.test(net.edges[o].cls)));
    const forkSet = new Set(forks);
    const laneKm = net.list.reduce((s, e) => s + e.len * (e.nl || 1), 0) / 1000;
    const vph = Math.round(share * O.osmDemand(net) / (1 - INSIDE)), maxCars = Math.max(600, Math.min(8000, Math.round(25 * laneKm)));
    const S = N.createNetSim(net, { seed: 1 }); O.fillRoads(S, vph, maxCars);
    const t0 = Date.now(), still = new Map();
    // distance to next fork along route (freeway pieces only), and whether the car exits there
    const nearFork = (c) => {
      let e = c.route[c.ri], dist = net.edges[e].len - c.s;
      for (let j = 1; dist < 1000; j++) {
        const nx = c.route[c.ri + j];
        if (!nx || !fast(net.edges[e])) return null;
        const to = net.edges[e].to;
        if (forkSet.has(to)) return { node: to, dist, exit: /_link$/.test(net.edges[nx].cls) };
        e = nx; dist += net.edges[e].len;
      }
      return null;
    };
    const acc = {};   // key -> [sum v/vmax, n]
    const add = (k, x) => { const a = (acc[k] ||= [0, 0]); a[0] += x; a[1]++; };
    const slowWhy = {};
    while (S.t < T) {
      O.spawnTick(S, vph, maxCars, INSIDE); N.stepNet(S);
      if (S.k % 10) continue;
      for (const c of S.cars) { if (c.v < 0.5) { if (!still.has(c)) still.set(c, S.t); } else still.delete(c); }
      if (S.t < 120) continue;   // warm-up
      for (const c of S.cars) {
        if (c.ext || c.blk) continue;
        const F = nearFork(c);
        if (!F) continue;
        const e = net.edges[c.route[c.ri]], r = c.v / (e.vmax || 25);
        const zone = F.dist < 400 ? 'near' : 'up';
        add(`${zone} ${F.exit ? 'exit' : 'thru'}`, r);
        if (zone === 'near') add(`near ${F.exit ? 'exit' : 'thru'} lane${c.lane}/${e.nl || 1}`, r);
        if (zone === 'near' && r < 0.5) { const k = `${F.exit ? 'exit' : 'thru'}: ${c.root} @ ${forkSet.has(c.at) ? 'THIS-FORK' : c.at}`; slowWhy[k] = (slowWhy[k] || 0) + 1; }
      }
    }
    const stuck = [...still.entries()].filter(([c, t]) => S.cars.includes(c) && S.t - t > 120).length;
    const lostFork = Object.entries(S.blame).filter(([k]) => forkSet.has(k.split(' @ ')[1])).reduce((s, [, v]) => s + v, 0);
    console.log(`${name}: ${forks.length} freeway exits, cars ${S.cars.length} done ${S.done} coll ${S.collisions} box ${S.boxConflicts} wrong ${S.wrongLane} missed ${S.missedExits||0} reroutes ${S.reroutes||0} stuck>2m ${stuck} lost ${(S.lost / 3600).toFixed(1)} veh-h, at exit forks ${(lostFork / 3600).toFixed(1)} veh-h (${(Date.now() - t0) / 1000 | 0} s)`);
    for (const k of Object.keys(acc).sort()) console.log(`  ${k.padEnd(22)} v/vmax ${(acc[k][0] / acc[k][1]).toFixed(2)}  n=${acc[k][1]}`);
    console.log('  slow (<50%) near exits, by cause:', Object.entries(slowWhy).sort((a, b) => b[1] - a[1]).slice(0, 8));
    console.log('  top blame', N.topBlame(S, 5).map((x) => `${x.why} ${(x.share * 100).toFixed(0)}%`).join(' | '));
  }
})();
