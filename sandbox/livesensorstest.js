// Live sensor fusion checks (no browser): node livesensorstest.js [sensors.xml]
// A. srSensors on a real SmarterRoads detector file: densities physical, flows per lane possible.
// B. a closed lane (parked blocker) on a busy multi-lane road: no collisions, nobody drives through it,
//    traffic keeps flowing past it in the open lanes, nothing gets stuck behind it for good.
// C. fuseSnap honours the reported direction (picks the right carriageway of a two-way road).
const fs = require('fs'), vm = require('vm');
const N = require('./net.js'), O = require('./osm.js'), V = require('./va511.js');
let fails = 0;
const ok = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fails++; };

// ---- A ----
const xmlPath = process.argv[2] || __dirname + '/../local-work/sens-sample.xml';
if (fs.existsSync(xmlPath)) {
  const xml = fs.readFileSync(xmlPath, 'utf8'), tNew = Math.max(...[...xml.matchAll(/<qfree:iso-8601>([^<]+)</g)].map((m) => Date.parse(m[1])).filter(isFinite));
  const st = V.srSensors(xml, tNew).filter((s) => s.lanes);
  const kmax = Math.max(...st.map((s) => s.kLane * 1000)), qmax = Math.max(...st.map((s) => s.flow / s.lanes));
  ok(st.length > 50, `A ${st.length} stations with fresh data`);
  ok(kmax <= 160, `A max density ${kmax.toFixed(1)} veh/km/lane (jam ~150)`);
  ok(qmax <= 2700, `A max flow ${Math.round(qmax)} veh/h/lane`);
} else console.log('skip A (no ' + xmlPath + ')');
{ // stuck lane (live I-395N case): 4 lanes moving + 1 at 100% occupancy / 0 cars / 0 mph -> 4 lanes, ~free-flow density
  const det = (i, cnt, oc, v) => `<detector-data-detail><detector-id>X-${i}</detector-id><qfree:iso-8601>2026-12-13T15:46:32Z</qfree:iso-8601><vehicle-count>${cnt}</vehicle-count><vehicle-occupancy>${oc}</vehicle-occupancy><vehicle-speed>${v}</vehicle-speed><orci:sample-period>60</orci:sample-period></detector-data-detail>`;
  const xml = `<orci:station><device-id>X</device-id><latitude>38867924</latitude><longitude>-77047490</longitude><link-direction>n</link-direction><orci:data>` +
    det(1, 4, 2, 56) + det(2, 13, 6, 59) + det(3, 11, 5, 52) + det(4, 4, 2, 70) + det(5, 0, 100, 0) + '</orci:data>';
  const [s] = V.srSensors(xml, Date.parse('2026-12-13T15:47:00Z'));
  ok(s.lanes === 4 && s.kLane * 1000 < 10, `A stuck lane dropped: ${s.lanes} lanes, ${(s.kLane * 1000).toFixed(1)} veh/km/lane`);
  const [j] = V.srSensors(xml.replace(/<vehicle-speed>\d+</g, '<vehicle-speed>0<').replace(/<vehicle-count>\d+</g, '<vehicle-count>0<').replace(/<vehicle-occupancy>\d+</g, '<vehicle-occupancy>95<'), Date.parse('2026-12-13T15:47:00Z'));
  ok(j.lanes === 5 && j.kLane * 1000 > 100, `A whole station stopped = jam kept: ${(j.kLane * 1000).toFixed(0)} veh/km/lane`);
}

// ---- B + C: the livedemandtest area ----
const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
const net = N.buildNet(O.osmToBase(JSON.parse(fs.readFileSync(__dirname + '/data/raw.json', 'utf8')), BBOX));
Object.assign(globalThis, { $: () => ({ addEventListener() {}, checked: true }), setInterval: () => 0, window: globalThis, S: null, A: null, LIVE: { on: true },
  DIRS: { north: Math.PI / 2, south: -Math.PI / 2, east: 0, west: Math.PI }, addCar: N.addCar, sortEdges: N.sortEdges, boxOf: N.boxOf });
vm.runInThisContext(fs.readFileSync(__dirname + '/livesensors.js', 'utf8') + '\n;globalThis.__F = { fuseSnap, fuseBlockAdd };');
const { fuseSnap, fuseBlockAdd } = globalThis.__F;

const VPH = 2500, MAXC = 600, S = N.createNetSim(net, { seed: 7 });
O.spawnTick(S, 0); O.fillRoads(S, VPH, MAXC);
const step = () => { O.spawnTick(S, VPH, MAXC, 0.3); N.stepNet(S); };
const pass = {};   // cars leaving each edge
const track = () => { const at = new Map(S.cars.map((c) => [c.id, c.route[c.ri]])); return at; };
while (S.t < 240) step();
// busiest multi-lane edge long enough for an 80 m closure
const busy = {}; for (let k = 0; k < 300; k++) { step(); for (const c of S.cars) busy[c.route[c.ri]] = (busy[c.route[c.ri]] || 0) + 1; }
const cand = net.list.filter((e) => (e.nl || 1) >= 2 && e.len > 180).sort((a, b) => (busy[b.id] || 0) - (busy[a.id] || 0));
ok(cand.length > 0, `B multi-lane edge found (${cand[0] && cand[0].id}, ${cand[0] && cand[0].nl} lanes, ${cand[0] && Math.round(cand[0].len)} m)`);
if (cand.length) {
  const E = cand[0], blk = fuseBlockAdd(S, E.id, E.len / 2, 1);
  ok(blk.length === 1 && blk[0].lane === 0, 'B blocker placed on the curb lane');
  const b = blk[0], col0 = S.collisions;
  let leftE = 0, through = 0, maxStop = 0; const stopT = new Map();
  let prev = track();
  for (let k = 0; k < 6000; k++) {   // 10 min
    step();
    const now = track();
    for (const [id, e] of prev) if (e === E.id && now.get(id) !== E.id) leftE++;
    prev = now;
    for (const c of S.cars) {
      if (c === b || c.route[c.ri] !== E.id) continue;
      if (c.lane === 0 && c.s - c.len < b.s && c.s > b.s - b.len) through++;   // overlapping the closed stretch in lane 0
      if (c.v < 0.3) { const t0 = stopT.get(c.id) ?? S.t; stopT.set(c.id, t0); maxStop = Math.max(maxStop, S.t - t0); } else stopT.delete(c.id);
    }
  }
  ok(S.cars.includes(b) && b.v === 0 && b.s > 0, `B blocker still parked at s=${b.s.toFixed(1)}`);
  ok(S.collisions === col0, `B collisions ${S.collisions - col0}`);
  ok(through === 0, `B car-steps inside the closed lane: ${through}`);
  ok(leftE > 20, `B ${leftE} cars got past along ${E.id} in 10 min`);
  ok(maxStop < 120, `B longest stop on that road ${maxStop.toFixed(0)} s (signals included)`);
}
// C: a two-way road: snapping a point on it with each direction lands on the matching carriageway
const two = net.list.find((e) => e.id.endsWith('f') && net.edges[e.id.slice(0, -1) + 'r'] && e.len > 100);
if (two) {
  const p = N.edgePoint(two, two.len / 2), th = p.th;
  const word = (a) => Object.entries(DIRS).sort((x, y) => Math.abs(((x[1] - a + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) - Math.abs(((y[1] - a + 3 * Math.PI) % (2 * Math.PI)) - Math.PI))[0][0];
  const f = fuseSnap(net, p.x, p.y, word(th)), r = fuseSnap(net, p.x, p.y, word(th + Math.PI));
  ok(f && f.e === two.id, `C ${word(th)} -> ${f && f.e} (want ${two.id})`);
  ok(r && r.e === two.id.slice(0, -1) + 'r', `C ${word(th + Math.PI)} -> ${r && r.e}`);
}
console.log(fails ? fails + ' FAILED' : 'all ok');
process.exit(fails ? 1 : 0);
