// Traffic-pattern probe: measures the sim the way real loop detectors / studies measure real traffic, so the two
// can be compared number for number. usage: node _pat.js [secs=600] [area] [share=0.5]
// Virtual loop detector at the middle of every freeway piece (>=150 m), every lane, 60 s bins:
//   flow (veh/h/lane), time-mean speed, occupancy -> fundamental diagram (capacity, critical density, speed at capacity)
// Plus: free-flow speed vs posted limit, time headways, lane use by lane position, lane changes per veh-km,
// where slow traffic sits (merge / exit / lane drop / signal / plain road), arterial stops per km.
const D = 'C:/Users/godis/projects/traffic98/sandbox/', fs = require('fs');
const N = require(D + 'net.js'), O = require(D + 'osm.js');
const INSIDE = 0.5, T = +(process.argv[2] || 600), only = process.argv[3], share = +(process.argv[4] || 0.5);
const AREAS = {
  i395_arl: [38.845, -77.085, 38.868, -77.050],
  i66_arl: [38.876, -77.130, 38.892, -77.090],
  la_405: [33.930, -118.375, 33.945, -118.360],
  houston_katy: [29.780, -95.565, 29.792, -95.545],
};
// freeway = motorway, or a trunk built like one (>= 45 mph). A 35 mph signalized trunk (US-1 in Crystal City) is an
// arterial: counting its red-light queues as freeway congestion made I-395 look jammed
const fast = (e) => e && (e.cls === 'motorway' || (e.cls === 'trunk' && e.vmax >= 20));
const MPH = 0.44704, BIN = 60;
(async () => {
  const outAll = {};
  for (const [name, b] of Object.entries(AREAS)) {
    if (only && only !== name) continue;
    let osm;
    for (let k = 0; k < 4 && !osm; k++) { try { osm = await (await fetch(`http://localhost:8098/osm?bbox=${b.join(',')}&bld=0`)).json(); } catch (e) { await new Promise((r) => setTimeout(r, 3000)); } }
    const net = N.buildNet(O.osmToBase({ elements: osm.elements.filter((e) => e.type === 'node' || (e.tags && e.tags.highway)) }, b));
    const laneKm = net.list.reduce((s, e) => s + e.len * (e.nl || 1), 0) / 1000;
    const vph = Math.round(share * O.osmDemand(net) / (1 - INSIDE)), maxCars = Math.max(600, Math.min(8000, Math.round(25 * laneKm)));
    const S = N.createNetSim(net, { seed: 1 }); O.fillRoads(S, vph, maxCars);
    const dets = {};   // edgeId -> {mid, nl, vmax, lanes:[{bins:{}, last:-1}]}
    for (const e of net.list) if (fast(e) && e.len >= 150) dets[e.id] = { mid: e.len / 2, nl: e.nl || 1, vmax: e.vmax, lanes: Array.from({ length: e.nl || 1 }, () => ({ bins: {}, last: -1 })) };
    const prev = new Map();
    const R = { hw: [], ffs: [], ffsMph: [], lcFwy: 0, vkmFwy: 0, vkmArt: 0, stopsArt: 0, slowAt: {}, slowT: 0, fwyT: 0, laneUse: {}, artT: 0, artStopT: 0, artSigStopT: 0 };
    { let km = 0, sig = 0; for (const e of net.list) if (/^(primary|secondary|tertiary)$/.test(e.cls)) { km += e.len / 1000; if (net.signals[e.to]) sig++; } R.artKm = km; R.artSig = sig; }
    const stopped = new Set();
    const t0 = Date.now();
    while (S.t < T) {
      O.spawnTick(S, vph, maxCars, INSIDE); N.stepNet(S);
      const warm = S.t >= 120;
      for (const c of S.cars) {
        if (c.ext || c.blk) continue;
        const eid = c.route[c.ri], e = net.edges[eid], p = prev.get(c);
        prev.set(c, { eid, s: c.s, lane: c.lane });
        if (!warm || !e) continue;
        const dt = S.p.dt;
        if (fast(e)) {
          R.vkmFwy += c.v * dt / 1000; R.fwyT += dt;
          if (p && p.eid === eid && p.lane !== c.lane) R.lcFwy++;
          if (c.v < 0.5 * (e.vmax || 25)) {
            R.slowT += dt;
            // classify the spot: nearest feature ahead within 600 m along the route
            let kind = 'plain road', d = e.len - c.s, ee = e;
            for (let j = 1; d < 600; j++) {
              const f = net.flow?.[ee.to], nx = net.edges[c.route[c.ri + j]];
              if (f === 'merge') { kind = 'on-ramp merge'; break; }
              if (f === 'fork') { kind = nx && /_link$/.test(nx.cls) ? 'exit (taking it)' : 'exit/split (passing)'; break; }
              if (nx && (nx.nl || 1) < (ee.nl || 1)) { kind = 'lane drop'; break; }
              if (net.signals?.[ee.to] || net.sig?.[ee.to]) { kind = 'signal'; break; }
              if (!nx) break;
              ee = nx; d += ee.len;
            }
            R.slowAt[kind] = (R.slowAt[kind] || 0) + dt;
            const LE = N.laneEnd(S, c, c.lane, 600), sub = `${kind} | ${LE ? 'my lane ends ' + (LE.dist < 100 ? '<100' : LE.dist < 300 ? '<300' : '<600') : 'lane continues'} | ${c.root}`;
            (R.slowWhy ||= {})[sub] = ((R.slowWhy || {})[sub] || 0) + dt;
            if (c.root === 'junction wait' || c.root === 'car-following') { const kk = c.root + ' @' + c.at; (R.slowNode ||= {})[kk] = ((R.slowNode || {})[kk] || 0) + dt; }
            if (c.v < 1) R.stopT = (R.stopT || 0) + dt;
          }
        } else if (/^(primary|secondary|tertiary)$/.test(e.cls)) {
          R.vkmArt += c.v * dt / 1000; R.artT += dt;
          if (c.v < 1) { R.artStopT += dt; if (!stopped.has(c)) { stopped.add(c); R.stopsArt++; } } else if (c.v > 5) stopped.delete(c);
          if (c.v < 1 && net.signals[e.to] && e.len - c.s < 120) R.artSigStopT += dt;
        }
        const D_ = dets[eid];
        if (D_ && p && p.eid === eid && p.s < D_.mid && c.s >= D_.mid) {
          const L = D_.lanes[c.lane]; if (!L) continue;
          const bin = Math.floor(S.t / BIN), B = (L.bins[bin] ||= { n: 0, vs: 0, occ: 0, vinv: 0 });
          B.n++; B.vs += c.v; B.vinv += 1 / Math.max(c.v, 0.3); B.occ += Math.min(BIN, (c.len + 2) / Math.max(c.v, 0.3));
          const hw = L.last >= 0 ? S.t - L.last : null; L.last = S.t;
          if (hw != null && hw < 30) R.hw.push(+hw.toFixed(2));
          if (hw != null && hw > 6 && D_.vmax) { R.ffs.push(c.v / D_.vmax); R.ffsMph.push([D_.vmax / MPH, c.v / MPH]); }
          const lk = `${D_.nl}:${D_.nl - 1 - c.lane}`;   // lanes, position counted from the LEFT (0 = left/inside lane)
          R.laneUse[lk] = (R.laneUse[lk] || 0) + 1; const LV = ((R.laneV ||= {})[D_.nl] ||= Array.from({ length: D_.nl }, () => [0, 0])); LV[D_.nl - 1 - c.lane][0] += c.v; LV[D_.nl - 1 - c.lane][1]++;
        }
      }
      if (S.k % 600 === 0) for (const c of prev.keys()) if (!S.cars.includes(c)) prev.delete(c);
    }
    // fundamental diagram points (per lane-minute)
    const pts = [];
    for (const [eid, D_] of Object.entries(dets)) for (const L of D_.lanes) for (const [bin, B] of Object.entries(L.bins)) {
      if (+bin * BIN < 120 || (+bin + 1) * BIN > T) continue;
      const q = B.n * 3600 / BIN, vs = B.n / B.vinv, k = q / Math.max(vs * 3.6, 0.1);   // space-mean speed, k = q/v
      pts.push({ q, v: vs * 3.6, k, occ: B.occ / BIN, vr: vs / (D_.vmax || 25) });
    }
    outAll[name] = { pts, R, cars: S.cars.length, done: S.done, coll: S.collisions, lost: S.lost / 3600, secs: (Date.now() - t0) / 1000 | 0 };
    console.log(`${name}: ${pts.length} lane-minute samples, ${R.hw.length} headways (${outAll[name].secs} s)`);
  }
  fs.writeFileSync(process.env.PATOUT || '_pat.json', JSON.stringify(outAll));
})();
