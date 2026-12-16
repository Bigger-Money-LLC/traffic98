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
const DECAY_M = 8000;   // trip-length decay to another stop (gravity model); leaving the map has none
const TREE_CAP = 300;   // routing tables kept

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
  const mid = (e) => edgePoint(e, e.len / 2);
  const cells = new Map();
  for (const id in lots.w) {
    const p = mid(net.edges[id]), k = Math.floor(p.x / DEST_CELL) + ',' + Math.floor(p.y / DEST_CELL);
    let c = cells.get(k); if (!c) cells.set(k, (c = [])); c.push([id, lots.w[id]]);
  }
  const dests = [];
  for (const l of cells.values()) {
    l.sort((a, b) => b[1] - a[1]);
    const top = l.slice(0, DEST_PER_CELL), tw = top.reduce((s, x) => s + x[1], 0), cw = l.reduce((s, x) => s + x[1], 0);
    for (const [id, x] of top) { const p = mid(net.edges[id]); dests.push({ id, w: (cw * x) / tw, x: p.x, y: p.y, park: true }); }
  }
  // leaving the map: roads that run into the border, as busy as their class
  for (const e of net.list) if (B.has(e.to) && !net.closedAt.has(e.to)) dests.push({ id: e.id, w: laneFlow(e), park: false });
  S.trips = { lots, idx, prev, next, reach: new Map(), dests, trees: new Map(), dead: new Set(), rng: nRng(S.p.seed * 31 + 11), made: 0, parked: 0 };
}

// table for destination edge id: next[i] = list index of the edge to take after edge i (-2 = here, -1 = can't)
function treeTo(T, net, id) {
  let t = T.trees.get(id);
  if (t) { T.trees.delete(id); T.trees.set(id, t); return t; }   // LRU: most recent last
  const n = net.list.length, g = new Float64Array(n).fill(Infinity), nx = new Int32Array(n).fill(-1), d = T.idx[id];
  const cost = (i) => net.list[i].len / Math.max(3, net.list[i].vmax || 13);
  const H = [];   // binary heap of [g, i]
  const push = (a) => { H.push(a); let k = H.length - 1; while (k) { const p = (k - 1) >> 1; if (H[p][0] <= H[k][0]) break; [H[p], H[k]] = [H[k], H[p]]; k = p; } };
  const pop = () => { const top = H[0], last = H.pop(); if (H.length) { H[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < H.length && H[l][0] < H[m][0]) m = l; if (r < H.length && H[r][0] < H[m][0]) m = r; if (m === k) break; [H[m], H[k]] = [H[k], H[m]]; k = m; } } return top; };
  g[d] = cost(d); nx[d] = -2; push([g[d], d]);
  while (H.length) {
    const [gi, i] = pop();
    if (gi > g[i]) continue;
    for (const p of T.prev[i]) {
      const turn = Math.abs(turnAngle(net, net.list[p].id, net.list[i].id));
      const gp = gi + cost(p) + (turn > 0.5 ? 6 : 0);   // a turn costs ~6 s over going straight
      if (gp < g[p]) { g[p] = gp; nx[p] = i; push([gp, p]); }
    }
  }
  let got = 0; for (let i = 0; i < n; i++) if (nx[i] !== -1) got++;
  if (got < 0.2 * n) T.dead.add(id);   // a cut-off scrap of road (a bbox clip leaves some): nobody's going there
  T.trees.set(id, nx);
  if (T.trees.size > TREE_CAP) T.trees.delete(T.trees.keys().next().value);
  return nx;
}
// which destinations can a car on edge `from` get to at all (one-ways, a freeway with no exit in the map, a scrap of
// road cut off by the bbox)? Forward flood over the edges, cached per origin (LRU)
function reachFrom(T, net, from) {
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
  for (let n = 0; nx[i] !== -2; n++) { if (nx[i] < 0 || n > 4000) return null; i = nx[i]; route.push(net.list[i].id); }
  return route;
}

// a whole trip from edge `first`: { route, park } (park = metres along the last edge where it pulls in; null =
// leaves the map). fromEdge = came in at the border (no distance decay to the exits, nor to the stops: it already
// drove in from somewhere). Null if nothing is reachable.
function tripFrom(S, first, rnd, fromEdge = false) {
  const T = S.trips, net = S.net, e0 = net.edges[first], p0 = edgePoint(e0, e0.len / 2), can = reachFrom(T, net, first);
  const w = T.dests.map((d, i) => {
    if (!can[i] || d.id === first || d.id.slice(0, -1) === first.slice(0, -1) || T.dead.has(d.id)) return 0;   // not the street it's already on
    if (!d.park) return d.w;
    const dd = Math.hypot(d.x - p0.x, d.y - p0.y);
    return d.w * (fromEdge ? 1 : Math.exp(-dd / DECAY_M)) * (dd < 250 ? 0.1 : 1) * (S.tod && S.tod.b ? todDest(S, d.id) : 1);   // nobody drives 2 blocks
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
  module.exports = { tripLots, tripSetup, tripFrom, tripRest, pathTo, borderNodes, isLocal, ORIG_PER_M2, FRONTAGE };
}
