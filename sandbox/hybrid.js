// Whole-city traffic: full detail (net.js, every car) only where you're looking, a light queue model everywhere else.
//
// The detailed sim costs ~23 us per car per step on any size of map, so a whole city's 25-50k cars won't run in
// real time. Here the city is one network; S.cars (the detailed cars) only live on the "focus" roads, and every other
// car is a "meso" car: a record sitting in a first-in-first-out queue on its current road. A meso car leaves a road
// once it has driven its length (at a speed that drops as the road fills up) and the road's outflow allows it
// (~1800 veh/h per lane, half at a junction); it can't enter a full road, so jams back up road by road (spillback).
// That's a standard mesoscopic queue model (MATSim-style): no lanes, no car-following, a few array ops per car per
// half second - cheap enough for a whole city.
//
// Hand-offs: a meso car whose next road is a focus road is placed into the detailed sim at the start of it (if
// there's room - otherwise it waits in its queue, like at the back of a jam); a detailed car that drives onto a road
// outside the focus becomes a meso car on it. Trips (trips.js) are made the same way for both, so a car keeps its
// route and its parking spot across hand-offs.
//
// shortcut: a detailed car driving out of the focus onto a full meso road is let in anyway (it doesn't stop at the
//   focus edge for the jam it can't see); meso junctions are capacity-only (no signal phases, no turn conflicts).

const MESO_DT = 0.5;      // s between queue-model updates
const SAT = 0.5;          // veh/s per lane: ~1800 veh/h, a free-flowing road
const JN_SHARE = 0.5;     // share of that through a junction (it's green / clear about half the time)
const JAM_M = 7.5;        // metres of road per stopped car
const MIN_V = 0.12;       // speed share when a road is full (a crawl, not a stop)
const STUCK_S = 20;
const OVERFILL = 1.5;     // ...but never past this share of a road's room
const COST_EVERY = 60;    // s between updates of the road times new trips are routed with
const TREE_REFRESH = 2;   // routing tables rebuilt per queue update with those times (all ~1300 of a city every ~5 min)       // a car held this long at the front of a road goes anyway (the queue model's gridlock breaker,
                          // as MATSim's stuckTime: storage limits alone lock up rings of full roads that real drivers
                          // squeeze through - blocking the box, turning elsewhere)

function hybridSetup(S) {
  const net = S.net;
  if (!S.trips) tripSetup(S, tripLots(net, S.bld, S.proj, S.city), laneFlow);
  const T = S.trips, n = net.list.length;
  if (!S.reroute) S.reroute = (first, rnd, c) => tripRest(S, first, rnd, c) || osmRoute(net, first, rnd, 120, S);
  const len = new Float64Array(n), vmax = new Float64Array(n), cap = new Float64Array(n), store = new Float64Array(n);
  net.list.forEach((e, i) => {
    const nl = e.nl || 1;
    len[i] = e.len; vmax[i] = Math.max(3, e.vmax || S.p.vmax);
    // a freeway's merges / splits aren't intersections: only a crossing street (a signal, a stop, a yield) shares
    // its time. And a road that narrows passes only what the narrower part does.
    const fwy = /^(motorway|trunk)/.test(e.cls || '');
    const crossing = net.junctions.has(e.to) && !fwy && (net.signals[e.to] || net.flow?.[e.to] !== 'merge');
    cap[i] = nl * SAT * (crossing ? JN_SHARE : 1);
    store[i] = Math.max(1, (nl * e.len) / JAM_M);
  });
  // where trips start: the same parked-car weights the detailed sim uses (spawnInside), and the map's border roads
  const cum = (l) => { let a = 0; return Float64Array.from(l, (x) => (a += x.w)); };
  const lots = Object.entries(T.lots.w).map(([id, w]) => ({ id, w }));
  const entries = osmEntries(net);
  // routes avoid jams: trips.js routes with T.cost (s per road); here it's free-flow time + what the queue model says
  // the road takes now, and the routing tables are rebuilt a few at a time with it (drivers know the usual jams)
  const free = Float64Array.from(net.list, (e) => e.len / Math.max(3, e.vmax || 13));
  T.cost = Float64Array.from(free);
  S.meso = {
    free, costT: S.t + COST_EVERY,
    q: new Array(n), active: new Set(), len, vmax, cap, store, budget: new Float64Array(n),
    focus: new Uint8Array(n), lots, lotsC: cum(lots), entries, entC: cum(entries), rng: nRng(S.p.seed * 17 + 9),
    acc: 0, accE: 0, nextT: S.t, count: 0, done: 0, made: 0, toMicro: 0, toMeso: 0, blocked: 0,
  };
  return S.meso;
}

const mesoPick = (C, x) => { let lo = 0, hi = C.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (C[m] < x) lo = m + 1; else hi = m; } return lo; };
const mesoSpeed = (M, i) => M.vmax[i] * Math.max(MIN_V, 1 - (1 - MIN_V) * ((M.q[i] ? M.q[i].length : 0) / M.store[i]));

// put meso car m on edge i (index) at fraction f of the way along it
function mesoPut(S, m, i, f = 0) {
  const M = S.meso, q = (M.q[i] ||= []);
  const L = M.len[i], tt = L / mesoSpeed(M, i);
  const last = m.ri === m.route.length - 1;
  const end = last && m.park != null ? Math.min(1, m.park / L) : 1;   // parks partway along its last road
  m.tIn = S.t - f * tt; m.tOut = S.t + Math.max(0, end - f) * tt; m.e = i;
  q.push(m); M.active.add(i); M.count++;
}

// detailed car c joins the queue model where it is
function toMeso(S, c) {
  const M = S.meso, eid = c.route[c.ri], i = S.trips.idx[eid];
  const m = { route: c.route, ri: c.ri, park: c.park, dest: c.dest, born: c.born, src: c.src, id: c.id };
  mesoPut(S, m, i, Math.min(1, Math.max(0, c.s / M.len[i])));
  M.toMeso++;
}

// meso car m into the detailed sim on edge eid (its route[ri]) at s, if there's room. Like a car driving in at the
// map's edge (osm.js spawnTick) / pulling out of a driveway (spawnInside): needs a real gap both ways.
function toMicro(S, m, s, v) {
  const net = S.net, e = net.edges[m.route[m.ri]], nl = e.nl || 1;
  const clear = (nd) => (net.junctions.has(nd) ? (net.nodes[nd].box || S.p.box) / 2 + 1 : 0);
  s = Math.max(s, clear(e.from) + S.p.len);
  if (s > e.len - clear(e.to) - 15) return null;   // too short to come in on: carry on in the queue model
  const lane = nl > 1 ? pickLane(S, { route: m.route, ri: m.ri, s }, nl, S.meso.rng()) : 0;
  const arr = (S.on[laneKey(e.id, lane)] ||= []);
  let at = arr.findIndex((o) => o.s < s);
  if (at < 0) at = arr.length;
  const ahead = arr[at - 1], behind = arr[at];
  const gapA = ahead ? ahead.s - ahead.len - s : Infinity;
  if (gapA < 12 || (behind && s - S.p.len - behind.s < Math.max(12, 2 * behind.v))) return null;
  const FB = !behind && behindInLane(S, e.id, lane, s - S.p.len);
  if (FB && FB.gap < Math.max(12, 2 * FB.F.v)) return null;
  const c = addCar(S, m.route, m.ri, s, Math.min(v, gapA < 60 ? 0.3 * (e.vmax || S.p.vmax) : v), false);
  c.lane = lane; c.park = m.park; c.dest = m.dest; c.born = m.born; c.src = m.src;
  c.hv.fill(c.v);
  arr.splice(at, 0, c);
  for (let k = at; k < arr.length; k++) arr[k].idx = k;
  S.meso.toMicro++;
  return c;
}

// new trips at the same rates the detailed sim uses (osm.js spawnTick): vph at the border, inside = share starting
// at a parked car
function mesoSpawn(S, vph, inside, dt) {
  const M = S.meso, T = S.trips, net = S.net, edgeDemand = M.entries.reduce((a, b) => a + b.w, 0) || 1;
  const scale = (vph * (1 - inside)) / edgeDemand;
  M.acc += ((T.lots.rate * scale) / 3600) * dt;
  M.accE += ((vph * (1 - inside)) / 3600) * dt;
  const start = (eid, fromEdge) => {
    const trip = tripFrom(S, eid, M.rng, fromEdge);
    if (!trip) return;
    const m = { route: trip.route, ri: 0, park: trip.park, dest: trip.route[trip.route.length - 1], born: S.t, src: (fromEdge ? 'E:' : 'I:') + eid, id: S.nextId++ };
    M.made++;
    const i = T.idx[eid], e = net.edges[eid];
    if (M.focus[i] && toMicro(S, m, fromEdge ? 0 : e.len * (0.2 + 0.6 * M.rng()), fromEdge ? 0.8 * (e.vmax || S.p.vmax) : 3)) return;
    mesoPut(S, m, i, fromEdge ? 0 : 0.5);
  };
  for (; M.acc >= 1; M.acc--) if (M.lotsC.length) start(M.lots[mesoPick(M.lotsC, M.rng() * M.lotsC[M.lotsC.length - 1])].id, false);
  for (; M.accE >= 1; M.accE--) if (M.entC.length) start(M.entries[mesoPick(M.entC, M.rng() * M.entC[M.entC.length - 1])].id, true);
}

// road times now: driving it at the current speed plus working through the queue at the end of it
function mesoCosts(S) {
  const M = S.meso, C = S.trips.cost, t = S.t;
  for (let i = 0; i < C.length; i++) C[i] = M.free[i];
  for (const i of M.active) {
    const q = M.q[i];
    let w = 0; for (const m of q) if (m.tOut <= t) w++;
    C[i] = Math.max(M.free[i], M.len[i] / mesoSpeed(M, i) + w / M.cap[i]);
  }
}

// one queue-model update: move every car whose time on its road is up, as far as the outflow and the room ahead allow
function mesoMove(S, dt) {
  const M = S.meso, T = S.trips, t = S.t;
  for (const i of [...M.active]) {
    const q = M.q[i];
    if (!q || !q.length) { M.active.delete(i); continue; }
    M.budget[i] = Math.min(Math.max(1, M.cap[i]), M.budget[i] + M.cap[i] * dt);
    let k = 0;
    for (; k < q.length; k++) {
      const m = q[k];
      if (m.tOut > t) break;
      if (m.ri === m.route.length - 1) { M.done++; S.done++; if (m.park != null) S.parked = (S.parked || 0) + 1; S.tripSum += t - m.born; continue; }   // parked / left the map
      if (M.budget[i] < 1) break;
      const nid = m.route[m.ri + 1], j = T.idx[nid];
      if (M.focus[j]) {
        m.ri++;
        if (!toMicro(S, m, 0, M.vmax[i] * 0.8)) {
          m.ri--;
          if (!M.focus[i] && t - m.tOut < STUCK_S) { M.blocked++; break; }   // waits at the end of its road for room in the detailed area
          if (!M.focus[i]) break;   // held too long: still has to wait (the detailed area is never overfilled)
        } else { M.budget[i]--; continue; }
      }
      const nj = M.q[j] ? M.q[j].length : 0;
      if (nj >= M.store[j] && (t - m.tOut < STUCK_S || nj >= OVERFILL * M.store[j])) break;   // next road full: spillback
      M.budget[i]--; m.ri++;
      mesoPut(S, m, j, 0);   // counted again here, uncounted by the splice below
    }
    if (k) { q.splice(0, k); M.count -= k; }
    if (!q.length) M.active.delete(i);
  }
}

// detailed cars that drove out of the focus become meso cars
function mesoCollect(S) {
  const M = S.meso, idx = S.trips.idx;
  let out = null;
  for (const c of S.cars) if (!M.focus[idx[c.route[c.ri]]] && !c.crash) (out ||= new Set()).add(c);
  if (!out) return;
  for (const c of out) toMeso(S, c);
  S.cars = S.cars.filter((c) => !out.has(c));
  sortEdges(S);
}

// how the queue model is doing: cars, moving share, full roads
function mesoStats(S) {
  const M = S.meso, t = S.t;
  let full = 0, wait = 0, vs = 0, n = 0;
  for (const i of M.active) { const q = M.q[i]; if (q.length >= M.store[i]) full++; for (const m of q) { if (m.tOut < t - 5) wait++; } vs += (mesoSpeed(M, i) / M.vmax[i]) * q.length; n += q.length; }
  return { cars: n, roads: M.active.size, full, waiting: wait, speedShare: n ? vs / n : 1 };
}

// every COST_EVERY s new road times; meanwhile the oldest routing tables are dropped (rebuilt on next use)
function mesoRoute(S, k = TREE_REFRESH) {
  const M = S.meso, T = S.trips;
  if (S.t >= M.costT) { mesoCosts(S); M.costT = S.t + COST_EVERY; }
  for (let j = 0; j < k && T.trees.size > 50; j++) T.trees.delete(T.trees.keys().next().value);
}

// one sim step for the whole city: the detailed area at full rate, the rest every MESO_DT
function hybridStep(S, vph, inside = 0.5) {
  const M = S.meso;
  stepNet(S);
  mesoCollect(S);
  if (S.t >= M.nextT) {
    const dt = MESO_DT + (S.t - M.nextT);
    mesoSpawn(S, vph, inside, dt);
    mesoMove(S, dt);
    mesoRoute(S);
    M.nextT = S.t + MESO_DT;
  }
}

// queue model only, for warming a city up before anything is shown (large steps are fine)
function mesoWarm(S, vph, inside, secs, dt = 2) {
  for (let t = 0; t < secs; t += dt) { S.t += dt; mesoSpawn(S, vph, inside, dt); mesoMove(S, dt); mesoRoute(S, Math.round((TREE_REFRESH * dt) / MESO_DT)); }
  S.meso.nextT = S.t;
}

// change which roads are in full detail (ids: Set or array of edge ids). Detailed cars now outside become meso cars;
// meso cars now inside come in where they are, room allowing (the rest come in at the next road).
function setFocus(S, ids) {
  const M = S.meso, idx = S.trips.idx, f = new Uint8Array(S.net.list.length);
  for (const id of ids) if (idx[id] !== undefined) f[idx[id]] = 1;
  M.focus = f;
  mesoCollect(S);
  for (const i of [...M.active]) {
    if (!f[i] || !M.q[i]) continue;
    const q = M.q[i], keep = [];
    const pos = mesoPositions(S, i);
    for (let k = 0; k < q.length; k++) {
      const m = q[k], last = m.ri === m.route.length - 1;
      if (last && m.park != null && pos[k] >= m.park - 5) { keep.push(m); continue; }
      if (!toMicro(S, m, pos[k], mesoSpeed(M, i))) keep.push(m);
      else M.count--;
    }
    M.q[i] = keep;
    if (!keep.length) M.active.delete(i);
  }
  sortEdges(S);
}

// metres along edge i of each meso car on it, front of the queue first: where its time on the road puts it, but
// never closer than a car length behind the one ahead (a queue stacks up from the end of the road)
function mesoPositions(S, i) {
  const M = S.meso, q = M.q[i] || [], L = M.len[i], out = new Array(q.length);
  let lim = L;
  for (let k = 0; k < q.length; k++) {
    const m = q[k], span = Math.max(0.1, m.tOut - m.tIn);
    const end = m.ri === m.route.length - 1 && m.park != null ? Math.min(L, m.park) : L;
    const s = Math.min(end, lim, (end * (S.t - m.tIn)) / Math.max(span, 0.1));
    out[k] = Math.max(0, s); lim = Math.max(0, s - JAM_M);
  }
  return out;
}

// every meso car as fn(x, y, edgeIndex, speedShare) - for drawing; box = [x0, y0, x1, y1] to skip far-off roads
function forEachMeso(S, fn, box) {
  const M = S.meso, net = S.net;
  for (const i of M.active) {
    const q = M.q[i];
    if (!q || !q.length) continue;
    const e = net.list[i];
    if (box) {
      const a = net.nodes[e.from], b = net.nodes[e.to];
      if (Math.max(a.x, b.x) < box[0] || Math.min(a.x, b.x) > box[2] || Math.max(a.y, b.y) < box[1] || Math.min(a.y, b.y) > box[3]) continue;
    }
    const pos = mesoPositions(S, i), v = mesoSpeed(M, i) / M.vmax[i];
    for (let k = 0; k < q.length; k++) { const p = edgePoint(e, pos[k]); fn(p.x, p.y, i, v); }
  }
}

// roads to show in full detail: those inside box [x0, y0, x1, y1] (metres), shrunk around its middle until their lanes
// add up to at most laneKm (the detailed sim's budget: ~25 cars per lane-km at most, 8000 cars ~ 320 lane-km)
function focusBox(S, box, laneKm = 320) {
  const net = S.net, cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
  const mids = net.list.map((e) => { const a = net.nodes[e.from], b = net.nodes[e.to]; return [(a.x + b.x) / 2, (a.y + b.y) / 2]; });
  const inside = (k) => {
    const hx = ((box[2] - box[0]) / 2) * k, hy = ((box[3] - box[1]) / 2) * k, out = [];
    let km = 0;
    net.list.forEach((e, i) => { if (Math.abs(mids[i][0] - cx) <= hx && Math.abs(mids[i][1] - cy) <= hy) { out.push(e.id); km += (e.len * (e.nl || 1)) / 1000; } });
    return { out, km };
  };
  let r = inside(1);
  if (r.km <= laneKm) return r.out;
  let lo = 0, hi = 1;
  for (let it = 0; it < 12; it++) { const m = (lo + hi) / 2, x = inside(m); if (x.km <= laneKm) { lo = m; r = x; } else hi = m; }
  return lo ? r.out : [];
}

if (typeof module !== 'undefined') {
  const N = require('./net.js'), O = require('./osm.js'), TR = require('./trips.js');
  Object.assign(globalThis, { tripSetup: TR.tripSetup, tripLots: TR.tripLots, tripFrom: TR.tripFrom, tripRest: TR.tripRest, laneFlow: O.laneFlow,
    osmRoute: O.osmRoute, osmEntries: O.osmEntries, nRng: N.nRng, pickLane: N.pickLane, laneKey: N.laneKey, behindInLane: N.behindInLane,
    addCar: N.addCar, sortEdges: N.sortEdges, stepNet: N.stepNet, edgePoint: N.edgePoint });
  module.exports = { mesoStats, hybridSetup, hybridStep, mesoWarm, setFocus, focusBox, forEachMeso, mesoPositions, MESO_DT };
}
