// Capacity lab: textbook freeway set-ups on synthetic roads, oversaturated, flow measured past the bottleneck.
// Real targets (HCM 7 / field studies): basic freeway lane ~2000-2400 veh/h at 65-70 mph FFS (observed max
// sustained 15-min flows ~1900-2200), queue discharge after breakdown ~5-15% lower (capacity drop),
// lane drop / merge bottleneck discharge ~1800-2000 veh/h per remaining lane.
// usage: node _cap.js [secs=900]
const N = require('C:/Users/godis/projects/traffic98/sandbox/net.js');
const T = +(process.argv[2] || 900), V = 65 * 0.44704;
const ed = (id, from, to, x0, x1, nl, extra = {}) => ({ id, from, to, pts: [[x0, extra.y0 || 0], [x1, extra.y1 || 0]], nl, vmax: V, rank: 6, cls: extra.cls || 'motorway', ...extra });
function run(name, base, entries, measureEdge, measureAt) {
  const net = N.buildNet(base), S = N.createNetSim(net, { seed: 3 }), rng = N.nRng(7);
  const acc = entries.map(() => 0); let n = 0, vs = 0; const prev = new Map(); const per = [];
  while (S.t < T) {
    entries.forEach(([route, vph], k) => {
      acc[k] += vph / 3600 * S.p.dt;
      while (acc[k] >= 1) {
        const e = net.edges[route[0]], lanes = [...Array(e.nl || 1).keys()].sort(() => rng() - 0.5);
        let placed = false;
        for (const l of lanes) {
          const q = S.on[N.laneKey(route[0], l)], tail = q && q[q.length - 1];
          if (tail && tail.s - tail.len < 25) continue;
          const c = N.addCar(S, route, 0, 0, tail ? Math.min(V * 0.9, tail.v) : V * 0.9, false); c.lane = l; N.sortEdges(S); placed = true; break;
        }
        if (!placed) { if (acc[k] > 2000) acc[k] = 2000; break; }   // keep the backlog (point queue at the entry)
        acc[k] -= 1;
      }
    });
    N.stepNet(S);
    for (const c of S.cars) {
      const eid = c.route[c.ri], p = prev.get(c); prev.set(c, [eid, c.s]);
      if (eid === measureEdge && p && p[0] === eid && p[1] < measureAt && c.s >= measureAt && S.t > 300) { n++; vs += c.v; const k = c.route[0] + ':L' + c.lane; (S._by ||= {})[k] = (S._by[k] || 0) + 1; }
    }
    if (S.k % 600 === 0) per.push(n);
  }
  const nl = net.edges[measureEdge].nl || 1, hrs = (T - 300) / 3600;
  console.log(`${name.padEnd(44)} ${Math.round(n / hrs)} veh/h = ${Math.round(n / hrs / nl)} per lane (${nl} ln), speed ${(vs / Math.max(n, 1) * 3.6).toFixed(0)} km/h, coll ${S.collisions}`, JSON.stringify(S._by), 'backlog', acc.map(Math.round), 'jw', Object.entries(S.cars.reduce((m, c) => (m[c.root + '@' + c.route[c.ri]] = (m[c.root + '@' + c.route[c.ri]] || 0) + (c.v < 3), m), {})).filter((x) => x[1] > 2));
  return n / hrs / nl;
}
const nodes = (xs) => Object.fromEntries(Object.entries(xs).map(([k, x]) => [k, { x: Array.isArray(x) ? x[0] : x, y: Array.isArray(x) ? x[1] : 0 }]));
// 1. one lane, 4 km, no bottleneck: maximum flow the car-following model can carry
run('1 lane, plain road (model capacity)', { nodes: nodes({ a: 0, b: 2000, c: 4000 }), edges: [ed('A', 'a', 'b', 0, 2000, 1), ed('B', 'b', 'c', 2000, 4000, 1)] }, [[['A', 'B'], 3000]], 'B', 1000);
run('3 lanes, plain road', { nodes: nodes({ a: 0, b: 2000, c: 4000 }), edges: [ed('A', 'a', 'b', 0, 2000, 3), ed('B', 'b', 'c', 2000, 4000, 3)] }, [[['A', 'B'], 9000]], 'B', 1000);
// 2. lane drop 3 -> 2
run('lane drop 3 -> 2 (discharge)', { nodes: nodes({ a: 0, b: 2000, c: 4000 }), edges: [ed('A', 'a', 'b', 0, 2000, 3), ed('B', 'b', 'c', 2000, 4000, 2)] }, [[['A', 'B'], 6000]], 'B', 1000);
// 3. on-ramp with an added lane that drops 300 m later: main 2 + ramp 1 -> 3 -> 2
run('on-ramp, accel lane 300 m (2+1 -> 3 -> 2)', { nodes: nodes({ a: 0, m: 2000, r: [1500, -150], d: 2300, c: 4000 }), edges: [
  ed('A', 'a', 'm', 0, 2000, 2), ed('R', 'r', 'm', 1500, 2000, 1, { y0: -150, y1: 0, cls: 'motorway_link', rank: 5 }), ed('M', 'm', 'd', 2000, 2300, 3), ed('B', 'd', 'c', 2300, 4000, 2)] },
  [[['A', 'M', 'B'], 3400], [['R', 'M', 'B'], 1000]], 'B', 1000);
// 4. on-ramp straight into the lanes (no added lane in the map): 2 + 1 -> 2
run('on-ramp, no added lane (2+1 -> 2)', { nodes: nodes({ a: 0, m: 2000, r: [1500, -150], c: 4000 }), edges: [
  ed('A', 'a', 'm', 0, 2000, 2), ed('R', 'r', 'm', 1500, 2000, 1, { y0: -150, y1: 0, cls: 'motorway_link', rank: 5 }), ed('B', 'm', 'c', 2000, 4000, 2)] },
  [[['A', 'B'], 3400], [['R', 'B'], 1000]], 'B', 1000);
