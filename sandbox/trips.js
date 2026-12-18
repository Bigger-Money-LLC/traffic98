// trips.js - Where trips start and end. People drive between homes and workplaces: a trip starts where cars are
// parked (houses, apartments, offices, shops - OSM buildings by floor area), goes to another such place or leaves the
// map, and parks there. The map edge only feeds traffic coming in from outside. Nobody starts or parks on a freeway.
// Built to scale to a whole city: weights live per road edge, destinations are grouped into DEST_CELL cells (a few
// stops each), and each destination gets one shared "next edge toward it" table (lazy, LRU), so routing a trip is a
// table walk, not a search.
// shortcut: routes are free-flow fastest paths (no congestion feedback beyond the gridlock / missed-turn reroutes in
// net.js); everyone headed to the same stop takes the same path.

// ---- trip generation rates (rush hour, "100% traffic") ----
// Floor area -> cars leaving per hour. ITE Trip Generation peak-hour trip ends: single-family ~1.0 per house
// (~250 m2), apartments ~0.5 per unit (~90 m2), office ~1.5 per 1000 ft2 -> ~0.004-0.016 trip ends per m2, mostly
// housing -> ~0.005; half of them leave -> 0.0025 per m2. UNVERIFIED blend (land use isn't split out).
const ORIG_PER_M2 = 0.0025;
// Dense transit cities drive far less (DC: ~1/3 of commuters drive alone vs ~3/4 nationally, ACS). Within
// DENSE_KM of these downtowns, car trips x DENSE_DRIVE. UNVERIFIED single factor; real share falls off gradually.
const DENSE = ['Washington', 'New York', 'Boston', 'San Francisco', 'Chicago', 'Philadelphia'], DENSE_KM = 8, DENSE_DRIVE = 0.5;
// No buildings loaded (a big map): cars leaving per hour per km of each side of the street. UNVERIFIED: ~50 homes
// per km per side on a residential street x ~0.6 departures per home in the peak hour; busier streets have shops.
const FRONTAGE = { residential: 30, living_street: 15, unclassified: 20, service: 10, tertiary: 35, secondary: 40, primary: 45 };
const NEAR_M = 120;     // a building further than this from any street has no car access we know of: skipped
const DEST_CELL = 400;  // destinations grouped per this many metres...
const DEST_PER_CELL = 3;   // ...into this many stops (the busiest frontages), so routing tables stay few
const DEST_MAX = 1500;  // a whole city has thousands of 400 m cells: cells grow so stops + exits stay under this
const DECAY_M = 8000;   // trip-length decay to another stop (gravity model); leaving the map has none
const TREE_CAP = 300;   // routing tables kept (at least; a big map keeps more, see TREE_MB)
const TREE_MB = 200;    // memory for routing tables: 1 byte per road edge each (a whole city: ~70k edges -> ~2800 tables)

const isLocal = (e) => !(e.cls === 'motorway' || e.cls === 'trunk' || /_link$/.test(e.cls));
const BLD_SKIP = new Set(['garage', 'garages', 'shed', 'roof', 'carport', 'hut', 'kiosk', 'bunker', 'construction', 'ruins', 'toilets', 'service', 'transformer_tower']);

// nodes on the map's border (where the bbox cut a road): the only places cars come in from / go out to the rest of the
// world. The cut lands on the last OSM node inside the box, up to ~100 m in, so: a dead end within BORDER_M of the
// map's extent whose road runs out toward that side (a court near the edge runs along it or inward: not a border).
const BORDER_M = 150;
function borderNodes(net) {
  if (net._border) return net._border;
  const ns = Object.values(net.nodes);
  let X0 = Infinity, X1 = -Infinity, Y0 = Infinity, Y1 = -Infinity;
  for (const n of ns) { X0 = Math.min(X0, n.x); X1 = Math.max(X1, n.x); Y0 = Math.min(Y0, n.y); Y1 = Math.max(Y1, n.y); }
  const b = new Set(), nb = {};
  for (const e of net.list) { nb[e.from] ||= e.to; nb[e.to] ||= e.from; }
  for (const id in net.nodes) {
    const n = net.nodes[id];
    if (net.deg[id] > 1 || !nb[id]) continue;
    const ds = [n.x - X0, X1 - n.x, n.y - Y0, Y1 - n.y], side = ds.indexOf(Math.min(...ds));
    if (ds[side] > BORDER_M) continue;
    // direction from the road toward the dead end, along that side's outward normal
    const o = net.nodes[nb[id]], out = [[-1, 0], [1, 0], [0, -1], [0, 1]][side], d = Math.hypot(n.x - o.x, n.y - o.y) || 1;
    if (ds[side] < 25 || ((n.x - o.x) * out[0] + (n.y - o.y) * out[1]) / d > 0.3) b.add(id);
  }
  return (net._border = b);
}

// where cars park, per edge: { w: {edgeId: cars leaving/h at 100%}, rate, src: 'buildings' | 'frontage' }
// bld: [{ h (m), r: [[lon, lat], ...], k (building tag) }] from the map loader; proj: { lon0, lat0, kx, ky }
function tripLots(net, bld, proj, city) {
  const ok = net.list.filter((e) => isLocal(e) && e.len > 40);
  const w = {};
  let src = 'frontage';
  if (bld && bld.length && proj) {
    src = 'buildings';
    // street sample points every 20 m in a 60 m grid -> nearest street for each building
    const G = 60, grid = new Map(), key = (x, y) => Math.floor(x / G) + ',' + Math.floor(y / G);
    for (const e of ok) for (let s = 10; s < e.len; s += 20) {
      const p = edgePoint(e, s), k = key(p.x, p.y);
      let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push([p.x, p.y, e.id]);
    }
    const twin = {};
    for (const e of ok) (twin[e.id.slice(0, -1)] ||= []).push(e.id);
    for (const b of bld) {
      if (b.k && BLD_SKIP.has(b.k)) continue;
      const P = b.r.map(([lon, lat]) => [(lon - proj.lon0) * proj.kx, (lat - proj.lat0) * proj.ky]);
      let A = 0, cx = 0, cy = 0;
      for (let i = 0, j = P.length - 1; i < P.length; j = i++) A += P[j][0] * P[i][1] - P[i][0] * P[j][1];
      A = Math.abs(A) / 2;
      if (A < 20) continue;
      for (const p of P) { cx += p[0]; cy += p[1]; }
      cx /= P.length; cy /= P.length;
      let best = null, bd = NEAR_M;
      const gx = Math.floor(cx / G), gy = Math.floor(cy / G);
      for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (const q of grid.get(gx + dx + ',' + (gy + dy)) || []) {
        const d = Math.hypot(q[0] - cx, q[1] - cy); if (d < bd) { bd = d; best = q[2]; }
      }
      if (!best) continue;
      const floors = Math.max(1, Math.round((b.h || 6) / 3.2)), cars = A * floors * ORIG_PER_M2;
      const both = twin[best.slice(0, -1)];   // a two-way street: they pull out either way
      for (const id of both) w[id] = (w[id] || 0) + cars / both.length;
    }
  } else for (const e of ok) w[e.id] = (e.len / 1000) * (FRONTAGE[e.cls] || 0);
  const dense = city && DENSE.includes(city.name) && city.km < DENSE_KM ? DENSE_DRIVE : 1;
  let rate = 0;
  for (const id in w) { w[id] *= dense; if (!w[id]) delete w[id]; else rate += w[id]; }
  return { w, rate, src, dense };
}

// ---- destinations + routing tables ----
function tripSetup(S, lots, laneFlow) {
  const net = S.net, idx = {}, B = borderNodes(net);
  net.list.forEach((e, i) => (idx[e.id] = i));
  // successors allowed, reversed for the tables. No U-turns, same rule as osmRoute: never back to the node just left,
  // and no hairpin over ~150 deg (a divided road's split or a ramp tip: southbound Ohio Dr NW was turning back north
  // where it splits at the Potomac Fwy). Only when every exit is a hairpin (OSM drew a sharp bend) go by nodes.
  const prev = net.list.map(() => []), next = net.list.map(() => []);
  for (const e of net.list) {
    const outs = (net.outs[e.to] || []).filter((o) => net.edges[o].to !== e.from);
    const ok = outs.filter((o) => Math.abs(turnAngle(net, e.id, o)) < 2.6);
    for (const o of ok.length ? ok : outs) { prev[idx[o]].push(idx[e.id]); next[idx[e.id]].push(idx[o]); }
  }
  // turn penalty per (edge, previous edge) pair, flattened once: turnAngle inside the search was ~15% of a city's time
  const pOff = new Int32Array(net.list.length + 1);
  prev.forEach((l, i) => (pOff[i + 1] = pOff[i] + l.length));
  // pSlot: where edge i sits in its predecessor p's list of ways on - a routing table stores that one byte per edge
  const pIdx = new Int32Array(pOff[net.list.length]), pTurn = new Uint8Array(pIdx.length), pSlot = new Uint8Array(pIdx.length);
  prev.forEach((l, i) => l.forEach((p, k) => {
    pIdx[pOff[i] + k] = p; pSlot[pOff[i] + k] = Math.min(253, next[p].indexOf(i));
    pTurn[pOff[i] + k] = Math.abs(turnAngle(net, net.list[p].id, net.list[i].id)) > 0.5 ? 1 : 0;
  }));
  const mid = (e) => edgePoint(e, e.len / 2);
  const ids = Object.keys(lots.w), ps = ids.map((id) => mid(net.edges[id]));
  // leaving the map: roads that run into the border, as busy as their class
  const exits = [];
  for (const e of net.list) if (B.has(e.to) && !net.closedAt.has(e.to)) { const p = edgePoint(e, e.len); exits.push({ id: e.id, w: laneFlow(e), park: false, x: p.x, y: p.y }); }
  // stops: the DEST_PER_CELL busiest frontages per cell; on a big map the cell grows until stops + exits fit DEST_MAX
  const stopsAt = (cell) => {
    const cells = new Map(), out = [];
    for (let j = 0; j < ids.length; j++) {
      const p = ps[j], k = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell);
      let c = cells.get(k); if (!c) cells.set(k, (c = [])); c.push([ids[j], lots.w[ids[j]], p]);
    }
    for (const l of cells.values()) {
      l.sort((a, b) => b[1] - a[1]);
      const top = l.slice(0, DEST_PER_CELL), tw = top.reduce((s, x) => s + x[1], 0), cw = l.reduce((s, x) => s + x[1], 0);
      for (const [id, x, p] of top) out.push({ id, w: (cw * x) / tw, x: p.x, y: p.y, park: true });
    }
    return out;
  };
  const room = Math.max(DEST_MAX / 2, DEST_MAX - exits.length);
  let cell = DEST_CELL, stops = stopsAt(cell);
  for (let k = 0; k < 6 && stops.length > room; k++) { cell *= Math.sqrt(stops.length / room) * 1.03; stops = stopsAt(cell); }
  const dests = stops.concat(exits);
  const n = net.list.length;
  S.trips = { lots, idx, prev, next, pOff, pIdx, pTurn, pSlot, reach: new Map(), dests, trees: new Map(), dead: new Set(), rng: nRng(S.p.seed * 31 + 11), made: 0, parked: 0,
    cap: Math.max(TREE_CAP, Math.floor((TREE_MB * 1e6) / n)), cell, big: cell > DEST_CELL };
  // the big strongly connected part of the network (nearly every street): everyone in it reaches the same places,
  // so one flood answers "where can I get to" for almost every car (it was one flood per car start, ~12% of a city)
  const flood = (i0, adj) => { const seen = new Uint8Array(n), st = [i0]; seen[i0] = 1; while (st.length) { const i = st.pop(); for (const o of adj[i]) if (!seen[o]) { seen[o] = 1; st.push(o); } } return seen; };
  const T = S.trips;
  for (const d of dests.slice(0, 5)) {
    const i0 = idx[d.id], f = flood(i0, next), b = flood(i0, prev);
    const inG = new Uint8Array(n); let size = 0;
    for (let i = 0; i < n; i++) if (f[i] && b[i]) { inG[i] = 1; size++; }
    if (size > 0.5 * n) { T.inG = inG; T.gReach = dests.map((x) => f[idx[x.id]] === 1); break; }
  }
}

// table for destination edge id (see below: one byte per edge, the way on to take)
function treeTo(T, net, id) {
  let t = T.trees.get(id);
  if (t) { T.trees.delete(id); T.trees.set(id, t); return t; }   // LRU: most recent last
  // table = for every edge, which way on (slot in T.next[edge]) leads to `id` fastest: 254 = this is `id`, 255 = can't get there
  const n = net.list.length, g = new Float64Array(n).fill(Infinity), nx = new Uint8Array(n).fill(255), d = T.idx[id];
  // seconds to drive each edge, read from a flat array (reading it off the edge objects was over half of a city's fill)
  const C = T.cost && T.cost.length === n ? T.cost : (T.cost = Float64Array.from(net.list, (e) => e.len / Math.max(3, e.vmax || 13)));
  const cost = (i) => C[i];
  // binary heap in typed arrays (keys + edge index), reused across searches; lazy deletion so it can outgrow n
  let hk = T.hk, hv = T.hv, hn = 0;
  if (!hk || hk.length < 2 * n) { hk = T.hk = new Float64Array(2 * n + 16); hv = T.hv = new Int32Array(2 * n + 16); }
  const push = (key, v) => {
    if (hn === hk.length) { const k2 = new Float64Array(hn * 2), v2 = new Int32Array(hn * 2); k2.set(hk); v2.set(hv); hk = T.hk = k2; hv = T.hv = v2; }
    let k = hn++;
    while (k) { const p = (k - 1) >> 1; if (hk[p] <= key) break; hk[k] = hk[p]; hv[k] = hv[p]; k = p; }
    hk[k] = key; hv[k] = v;
  };
  const { pOff, pIdx, pTurn, pSlot } = T;
  g[d] = cost(d); nx[d] = 254; push(g[d], d);
  while (hn) {
    const gi = hk[0], i = hv[0], lk = hk[--hn], lv = hv[hn];
    if (hn) {   // sift the last one down from the top
      let k = 0;
      for (;;) { const l = 2 * k + 1; if (l >= hn) break; const m = l + 1 < hn && hk[l + 1] < hk[l] ? l + 1 : l; if (hk[m] >= lk) break; hk[k] = hk[m]; hv[k] = hv[m]; k = m; }
      hk[k] = lk; hv[k] = lv;
    }
    if (gi > g[i]) continue;
    for (let q = pOff[i]; q < pOff[i + 1]; q++) {
      const p = pIdx[q], gp = gi + cost(p) + (pTurn[q] ? 6 : 0);   // a turn costs ~6 s over going straight
      if (gp < g[p]) { g[p] = gp; nx[p] = pSlot[q]; push(gp, p); }
    }
  }
  let got = 0; for (let i = 0; i < n; i++) if (nx[i] !== 255) got++;
  if (got < 0.2 * n) T.dead.add(id);   // a cut-off scrap of road (a bbox clip leaves some): nobody's going there
  T.trees.set(id, nx);
  if (T.trees.size > (T.cap || TREE_CAP)) T.trees.delete(T.trees.keys().next().value);
  return nx;
}
// which destinations can a car on edge `from` get to at all (one-ways, a freeway with no exit in the map, a scrap of
// road cut off by the bbox)? Forward flood over the edges, cached per origin (LRU)
function reachFrom(T, net, from) {
  if (T.inG && T.inG[T.idx[from]]) return T.gReach;
  let m = T.reach.get(from);
  if (m) { T.reach.delete(from); T.reach.set(from, m); return m; }
  const seen = new Uint8Array(net.list.length), st = [T.idx[from]];
  seen[st[0]] = 1;
  while (st.length) { const i = st.pop(); for (const o of T.next[i]) if (!seen[o]) { seen[o] = 1; st.push(o); } }
  m = T.dests.map((d) => seen[T.idx[d.id]] === 1);
  T.reach.set(from, m);
  if (T.reach.size > 2000) T.reach.delete(T.reach.keys().next().value);
  return m;
}
function pathTo(T, net, from, to) {
  const nx = treeTo(T, net, to), route = [from];
  let i = T.idx[from];
  for (let n = 0; nx[i] !== 254; n++) { if (nx[i] > 253 || n > 4000) return null; i = T.next[i][nx[i]]; route.push(net.list[i].id); }
  return route;
}

// a whole trip from edge `first`: { route, park } (park = metres along the last edge where it pulls in; null =
// leaves the map). fromEdge = came in at the border (no distance decay to the exits, nor to the stops: it already
// drove in from somewhere). Null if nothing is reachable.
function tripFrom(S, first, rnd, fromEdge = false) {
  const T = S.trips, net = S.net, e0 = net.edges[first], p0 = edgePoint(e0, e0.len / 2), can = reachFrom(T, net, first);
  const w = T.dests.map((d, i) => {
    if (!can[i] || d.id === first || d.id.slice(0, -1) === first.slice(0, -1) || T.dead.has(d.id)) return 0;   // not the street it's already on
    const dd = Math.hypot(d.x - p0.x, d.y - p0.y);
    // leaving the map: no decay on a small map (wherever it's going is past the edge anyway); across a whole city the
    // far side's exits are a long drive away, and trips there were ~2x too long on average (19 km in DC)
    if (!d.park) return d.w * (T.big && !fromEdge ? Math.exp(-dd / DECAY_M) : 1);
    // (outDest: evening, a stop on a bar/restaurant strip pulls up to 7x - from inside the map and from the border)
    return d.w * (fromEdge ? 1 : Math.exp(-dd / DECAY_M)) * (dd < 250 ? 0.1 : 1) * (S.tod && S.tod.b ? todDest(S, d.id) : 1) * outDest(S, d.id);   // nobody drives 2 blocks
  });
  const tot = w.reduce((a, b) => a + b, 0);
  for (let tries = 0; tries < 8 && tot > 0; tries++) {
    let x = rnd() * tot, k = 0;
    while ((x -= w[k]) > 0 && k < w.length - 1) k++;
    const D = T.dests[k], route = pathTo(T, net, first, D.id);
    if (!route) { T.fail = (T.fail || 0) + 1; continue; }
    T.made++;
    if (!D.park) { T.toExit = (T.toExit || 0) + 1; return { route, park: null }; }
    T.toPark = (T.toPark || 0) + 1;
    const e = net.edges[D.id], clr = (n) => (net.junctions.has(n) ? (net.nodes[n].box || S.p.box) / 2 + 10 : 5);
    const lo = clr(e.from), hi = e.len - clr(e.to);
    return { route, park: hi > lo ? lo + rnd() * (hi - lo) : e.len / 2 };
  }
  return null;
}
// rest of a trip from edge o (a car that had to take another exit): same stop if it can still get there
function tripRest(S, o, rnd, c) {
  if (c && c.dest) {
    const r = pathTo(S.trips, S.net, o, c.dest);
    if (r) return r;
  }
  const t = tripFrom(S, o, rnd);
  if (t && c) { c.park = t.park; c.dest = t.route[t.route.length - 1]; }
  return t && t.route;
}

if (typeof module !== 'undefined') {
  const N = require('./net.js');
  Object.assign(globalThis, { edgePoint: N.edgePoint, turnAngle: N.turnAngle, nRng: N.nRng });
  globalThis.todDest ||= require('./tod.js').todDest;
  globalThis.outDest ||= require('./tod.js').outDest;
  module.exports = { tripLots, tripSetup, tripFrom, tripRest, pathTo, borderNodes, isLocal, ORIG_PER_M2, FRONTAGE };
}
