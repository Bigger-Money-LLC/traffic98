// Traffic98 OSM loader + simple demand. Classic script (load after net.js) that also exports for node tests.
// OpenStreetMap (Overpass JSON) -> net.js base map in local meters. Works for any place OSM covers (design 11e).
// Topology only from shared OSM nodes (design 5b); bridge/tunnel/layer tags set the road's level.

const OSM_CLASS = {   // highway tag -> [rank, default speed mph] (US defaults; a posted maxspeed tag wins)
  motorway: [5, 55], trunk: [5, 45], primary: [4, 35], secondary: [3, 35], tertiary: [2, 30],
  unclassified: [1, 25], residential: [1, 25], living_street: [1, 15],
  motorway_link: [4, 35], trunk_link: [4, 30], primary_link: [3, 25], secondary_link: [3, 25], tertiary_link: [2, 25],
};
const OSM_HIGHWAY_RE = '^(' + Object.keys(OSM_CLASS).join('|') + ')$';
const MPH = 0.44704;

function osmSpeed(tag, cls) {
  const m = /^(\d+(?:\.\d+)?)\s*(mph)?/.exec(tag || '');
  if (m) return m[2] ? +m[1] * MPH : +m[1] / 3.6;
  return OSM_CLASS[cls][1] * MPH;
}

// Overpass query for the roads in a [south, west, north, east] box
function osmQuery(bbox) {
  return `[out:json][timeout:90];way["highway"~"${OSM_HIGHWAY_RE}"](${bbox.join(',')});(._;>;);out body;`;
}
// the query behind one /osm request (map.html, serve.js and osmcut.js all build it here - its hash names the cache
// file, so they must agree to the character). bld: 0 roads, 1 roads + buildings, 2 buildings only
function osmCellQuery(bbox, bld) {
  if (bld === 2) return `[out:json][timeout:90];way["building"](${bbox.join(',')});out geom;`;
  // going-out spots (tod.js OUT.KIND): bars, restaurants, clubs, theatres - points, or a building's center
  if (bld === 3) return `[out:json][timeout:90];nwr["amenity"~"^(nightclub|bar|pub|biergarten|theatre|cinema|restaurant)$"](${bbox.join(',')});out center;`;
  const q = osmQuery(bbox);
  return bld === 1 || bld === true ? q.replace('out body;', 'out body;way["building"](' + bbox.join(',') + ');out geom;') : q;
}

// Reversible lanes (oneway=reversible: I-395 / I-95 Express Lanes, Kennedy Expressway, ...): ONE direction at a
// time, the whole facility the same way. OSM only says "reversible", so: before noon inbound toward the nearest
// downtown, after noon outbound (VDOT runs the 395 Express north ~2-11 am weekdays, south ~1 pm-midnight). The
// longest reversible run is pointed by "which end is nearer downtown"; the rest follow it across shared nodes by
// the gore angle: a ramp leaving the flow's way is an exit (flows out), one pointing back against it is an
// entrance (flows in). The old rule made reversible motorways one-way in drawn order and reversible ramps two-way:
// cars met head-on and U-turned in the middle of 395. -> Map(run index -> +1 drawn direction, -1 reversed)
function reversibleDirs(runs, pt, rev) {
  const out = new Map(), at = new Map(), idx = [];
  runs.forEach((r, k) => { if (r.way.tags.oneway === 'reversible') { idx.push(k); r.ids.forEach((id, m) => { let l = at.get(id); if (!l) at.set(id, (l = [])); l.push([k, m]); }); } });
  if (!idx.length) return out;
  const tan = (r, m) => {   // drawn-direction tangent at node m, over ~30 m each side (OSM nodes can be 1 m apart)
    const P = (j) => pt[r.ids[j]];
    let a = m, b = m;
    while (a > 0 && Math.hypot(P(a)[0] - P(m)[0], P(a)[1] - P(m)[1]) < 30) a--;
    while (b < r.ids.length - 1 && Math.hypot(P(b)[0] - P(m)[0], P(b)[1] - P(m)[1]) < 30) b++;
    const dx = P(b)[0] - P(a)[0], dy = P(b)[1] - P(a)[1], L = Math.hypot(dx, dy) || 1;
    return [dx / L, dy / L];
  };
  const len = (r) => r.ids.reduce((s, id, i) => (i ? s + Math.hypot(pt[id][0] - pt[r.ids[i - 1]][0], pt[id][1] - pt[r.ids[i - 1]][1]) : 0), 0);
  const left = new Set(idx);
  while (left.size) {
    // seed: the longest unset reversible run (prefer the motorway itself over its ramps)
    const seed = [...left].sort((a, b) => (runs[b].way.tags.highway === 'motorway') - (runs[a].way.tags.highway === 'motorway') || len(runs[b]) - len(runs[a]))[0];
    const r = runs[seed], p0 = pt[r.ids[0]], p1 = pt[r.ids[r.ids.length - 1]];
    const rule = rev.ruleOf ? rev.ruleOf(r) : null;   // a facility with a known schedule (reversible.js)
    let d = rev.inbound ? 1 : -1;   // no downtown known: drawn direction in the morning
    if (rule) d = rule.state === 'X' ? 0 : (p1[1] > p0[1]) === (rule.state === 'N') ? 1 : -1;
    else if (rev.cx != null) { const fwdIn = Math.hypot(p1[0] - rev.cx, p1[1] - rev.cy) < Math.hypot(p0[0] - rev.cx, p0[1] - rev.cy); d = fwdIn === rev.inbound ? 1 : -1; }
    out.set(seed, d); left.delete(seed);
    // spread: strongest angle first, so a ramp meeting at a right angle is set by a clearer neighbour if it has one
    const q = [seed];
    while (q.length) {
      const k = q.shift(), rk = runs[k], dk = out.get(k);
      if (dk === 0) {   // closed for reversal: everything reversible joined to it is shut too
        rk.ids.forEach((id) => { for (const [j] of at.get(id) || []) if (left.has(j)) { out.set(j, 0); left.delete(j); q.push(j); } });
        continue;
      }
      const cand = [];
      rk.ids.forEach((id, m) => {
        const l = at.get(id); if (!l || l.length < 2) return;
        const t = tan(rk, m), flow = [t[0] * dk, t[1] * dk];
        for (const [j, mj] of l) {
          if (!left.has(j)) continue;
          const tj = tan(runs[j], mj), c = tj[0] * flow[0] + tj[1] * flow[1];
          cand.push([j, c]);
        }
      });
      cand.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
      for (const [j, c] of cand) if (left.has(j)) { out.set(j, c >= 0 ? 1 : -1); left.delete(j); q.push(j); }
    }
  }
  return out;
}

// osm = Overpass JSON, bbox = [s, w, n, e]: roads are cut where they leave the box (cut ends = map edge)
// opt.rev = { states (reversible.js revStates: { generic: 'in'|'out', va95: 'N'|'S'|'X' }), lon, lat (downtown) }
// (old form { inbound } still works)
function osmToBase(osm, bbox, opt = {}) {
  const [s, w, n, e] = bbox, lat0 = (s + n) / 2, lon0 = (w + e) / 2;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110574;
  const proj = { lat0, lon0, kx, ky };
  const pt = {}, sigs = [];
  for (const el of osm.elements) {
    if (el.type !== 'node') continue;
    pt[el.id] = [(el.lon - lon0) * kx, (el.lat - lat0) * ky, el.lat >= s && el.lat <= n && el.lon >= w && el.lon <= e];
    if (el.tags && el.tags.highway === 'traffic_signals' && pt[el.id][2]) sigs.push({ id: String(el.id), x: pt[el.id][0], y: pt[el.id][1] });
  }
  // stretches of each way that are inside the box
  const runs = [];
  for (const el of osm.elements) {
    if (el.type !== 'way' || !OSM_CLASS[el.tags && el.tags.highway]) continue;
    let cur = [];
    // off = index of the run's first node in the way: a way that leaves the map and comes back makes 2+ runs,
    // and edge ids must stay unique across them (a duplicate id silently replaced one piece: cars teleported)
    el.nodes.forEach((id, k) => {
      if (pt[id] && pt[id][2]) { if (!cur.length) cur.off = k; cur.push(id); }
      else { if (cur.length > 1) runs.push({ way: el, ids: cur, off: cur.off }); cur = []; }
    });
    if (cur.length > 1) runs.push({ way: el, ids: cur, off: cur.off });
  }
  // a road splits wherever it meets another road (shared node) or ends
  const use = {};
  for (const r of runs) r.ids.forEach((id, i) => { use[id] = (use[id] || 0) + (i === 0 || i === r.ids.length - 1 ? 2 : 1); });
  const nodes = {}, edges = [];
  const RV = typeof revStates === 'function' ? { revStates, revRule } : require('./reversible.js');
  const rv = opt.rev || {}, st = rv.states || RV.revStates();
  const inbound = rv.inbound != null ? rv.inbound : st.generic === 'in';
  const ruleOf = (r) => {
    const m = pt[r.ids[r.ids.length >> 1]], rule = RV.revRule(r.way.tags, lon0 + m[0] / kx, lat0 + m[1] / ky);
    return rule && st[rule.id] ? { state: st[rule.id] } : null;
  };
  const revD = reversibleDirs(runs, pt, { inbound, ruleOf, cx: rv.lon == null ? null : (rv.lon - lon0) * kx, cy: rv.lat == null ? null : (rv.lat - lat0) * ky });
  runs.forEach((r, k) => {
    const t = r.way.tags, cls = t.highway, ow = t.oneway, rd = revD.get(k), isR = rd !== undefined;
    const fwd = isR ? rd > 0 : ow !== '-1', back = isR ? rd < 0 : !(ow === 'yes' || ow === 'true' || ow === '1' || ow === '-1' || t.junction === 'roundabout' || cls === 'motorway');
    const level = t.layer ? parseInt(t.layer, 10) || 0 : t.bridge && t.bridge !== 'no' ? 1 : t.tunnel && t.tunnel !== 'no' ? -1 : 0;
    const props = { rank: OSM_CLASS[cls][0], vmax: osmSpeed(t.maxspeed, cls), name: t.name || t.ref || cls, ref: t.ref || undefined, cls, level, rev: isR ? 1 : undefined,
      lanes: +t.lanes || null, way: r.way.id, ring: t.junction === 'roundabout' || t.junction === 'circular' || undefined };
    // lanes per direction: lanes:forward/backward if tagged, else lanes (a two-way road's total split in half, an odd
    // middle lane = center turn lane), else a class default (estimated, flagged nlEst)
    const lt = +t.lanes || 0, two = fwd && back, est = !lt && !+t['lanes:forward'] && !+t['lanes:backward'];
    const dir = (tag) => Math.min(MAX_LANES, +t[tag] || (lt ? (two ? Math.max(1, Math.floor(lt / 2)) : lt) : osmDefLanes(cls)));
    const nlF = dir('lanes:forward'), nlB = dir('lanes:backward');
    // real lane markings (turn:lanes, OSM order = left to right across the road), used at the junction the way ends
    // at: net.js laneTagged. A two-way road needs the :forward/:backward form; plain turn:lanes there is ambiguous.
    const tl = (s) => (s ? String(s).split('|').map((x) => x.split(';').map((y) => y.trim())) : undefined);
    const tlF = tl(t['turn:lanes:forward'] || (two ? null : t['turn:lanes'])), tlB = tl(t['turn:lanes:backward'] || (two ? null : t['turn:lanes']));
    const wayEnd = r.off + r.ids.length === r.way.nodes.length, wayStart = r.off === 0;
    let start = 0;
    for (let i = 1; i < r.ids.length; i++) {
      if (i < r.ids.length - 1 && use[r.ids[i]] < 2) continue;
      const ids = r.ids.slice(start, i + 1), pts = [];
      for (const id of ids) { const q = pt[id]; if (!pts.length || Math.hypot(q[0] - pts[pts.length - 1][0], q[1] - pts[pts.length - 1][1]) > 0.05) pts.push([q[0], q[1]]); }
      const a = String(ids[0]), b = String(ids[ids.length - 1]);
      if (pts.length > 1 && a !== b) {
        nodes[a] = { x: pt[ids[0]][0], y: pt[ids[0]][1] }; nodes[b] = { x: pt[ids[ids.length - 1]][0], y: pt[ids[ids.length - 1]][1] };
        const id = `${r.way.id}.${start + r.off}`;
        if (fwd) edges.push({ id: id + 'f', from: a, to: b, pts, ...props, nl: nlF, nlEst: est, tl: wayEnd && i === r.ids.length - 1 ? tlF : undefined });
        if (back) edges.push({ id: id + 'r', from: b, to: a, pts: pts.slice().reverse(), ...props, nl: nlB, nlEst: est, tl: wayStart && start === 0 ? tlB : undefined });
      }
      start = i;
    }
  });
  // closed for reversal: the gates also shut the one-way approach pieces (express lanes / ramps tagged oneway=yes) that
  // only lead into or out of the closed lanes - drop them, walking out from the closed runs, so nothing dead-ends
  const shut = new Set();
  runs.forEach((r, k) => { if (revD.get(k) === 0) for (const id of r.ids) shut.add(String(id)); });
  if (shut.size) {
    for (let go = true; go;) {
      go = false;
      const outN = {}, inN = {};
      for (const e of edges) { outN[e.from] = (outN[e.from] || 0) + 1; inN[e.to] = (inN[e.to] || 0) + 1; }
      for (let i = edges.length - 1; i >= 0; i--) {
        const e = edges[i];
        if (!(e.cls === 'motorway' || e.cls === 'motorway_link')) continue;
        const deadEnd = shut.has(e.to) && !outN[e.to], noIn = shut.has(e.from) && !inN[e.from];
        if (!deadEnd && !noIn) continue;
        edges.splice(i, 1); shut.add(e.from); shut.add(e.to); go = true;
        outN[e.from]--; inN[e.to]--;
      }
    }
  }
  const merged = mergeClusters(nodes, edges, sigs);
  junctionBoxes(nodes, merged);
  return { nodes, edges: merged, signals: sigs, proj, bbox };
}

// Where cars stop. The OSM node is the CENTER of the intersection; the stop bar sits behind the cross street's
// curb plus a crosswalk. So the conflict box (= stop bar to stop bar) is sized from the widest road meeting there:
// half its paved width + ~2.5 m setback, plus the spread of merged junction points. Width comes from the lanes tag,
// else a per-class default (3.3 m/lane). Capped so short blocks between junctions still leave room to queue.
// widest road per direction we model (LA's I-405 has 7-lane stretches each way; Houston's Katy Fwy mainline up to 6 + HOV)
const MAX_LANES = 8;
// Rush-hour flow one lane of each road class carries, veh/h/lane (rank -> flow). Demand is sized from lanes x this, so a
// 5-lane freeway gets ~5x a 1-lane ramp and ~25x a side street. UNVERIFIED round numbers: freeway lanes run ~1,600-2,000
// at capacity (HCM), arterials are held near half that by their signals, local streets carry a few dozen.
const PER_LANE = { 5: 1700, 4: 700, 3: 450, 2: 250, 1: 60 };
const laneFlow = (e) => (e.nl || 1) * (PER_LANE[e.rank] || 60);
const LANE_W = 3.3, STOP_SETBACK = 2.5, DEF_LANES = { 1: 2, 2: 2, 3: 4, 4: 4, 5: 6 };   // total, both directions
// untagged road: lanes per direction by class (ramps 1, freeway 3, primary/secondary 2, the rest 1). UNVERIFIED defaults
function osmDefLanes(cls) { return /_link$/.test(cls) ? 1 : Math.max(1, (DEF_LANES[OSM_CLASS[cls][0]] || 2) / 2); }
function junctionBoxes(nodes, edges) {
  const key = (e) => e.id.slice(0, -1), twoWay = new Set(), byKey = {};
  for (const e of edges) { if (byKey[key(e)]) twoWay.add(key(e)); byKey[key(e)] = e; }
  const width = (e) => (e.lanes || Math.max(1, (DEF_LANES[e.rank] || 2) / (twoWay.has(key(e)) ? 1 : 2))) * LANE_W;
  const len = (e) => { let s = 0; for (let i = 1; i < e.pts.length; i++) s += Math.hypot(e.pts[i][0] - e.pts[i - 1][0], e.pts[i][1] - e.pts[i - 1][1]); return s; };
  const at = {};
  for (const e of edges) for (const n of [e.from, e.to]) (at[n] ||= new Map()).set(key(e), e);
  for (const id in at) {
    if (at[id].size < 3) continue;   // not a junction
    const roads = [...at[id].values()];
    const ext = nodes[id].merged ? nodes[id].box / 2 - 5 : 0;   // spread of merged points (see mergeClusters)
    let half = Math.max(...roads.map(width)) / 2 + STOP_SETBACK + ext;
    half = Math.min(half, 0.4 * Math.min(...roads.map(len)), 25);
    nodes[id].box = 2 * Math.max(half, 4);
  }
}

// OSM draws a divided road meeting another road as 2-4 junction points a few meters apart. To drivers that's ONE
// intersection (one signal controller, one conflict area), so junction points joined by a short road are merged
// into one node at their center. Without this, cars get trapped on the stub between two separately-run signals.
const CLUSTER_M = 25;
function mergeClusters(nodes, edges, sigs = []) {
  const nb = {};
  for (const e of edges) { (nb[e.from] ||= new Set()).add(e.to); (nb[e.to] ||= new Set()).add(e.from); }
  const isJ = (id) => nb[id] && nb[id].size > 2;
  const len = (e) => { let s = 0; for (let i = 1; i < e.pts.length; i++) s += Math.hypot(e.pts[i][0] - e.pts[i - 1][0], e.pts[i][1] - e.pts[i - 1][1]); return s; };
  const par = {};
  const find = (x) => (par[x] === undefined || par[x] === x ? x : (par[x] = find(par[x])));
  // a median crossover / short link node: only two neighbours, both junctions, both close. It belongs to the same
  // intersection (else its 5 m stubs sit inside both junction boxes and two signals fight over one spot)
  const near = {};
  for (const e of edges) if (len(e) < CLUSTER_M) { (near[e.from] ||= new Set()).add(e.to); (near[e.to] ||= new Set()).add(e.from); }
  const isLink = (id) => nb[id] && nb[id].size === 2 && near[id] && near[id].size === 2 && [...near[id]].every(isJ);
  const joins = (id) => isJ(id) || isLink(id);
  // never across a short freeway-only link (e.g. an HOV/express lane access point: mainline -> 20 m link -> express):
  // both ends are a plain diverge and a plain merge, grade-separated, no crossing. Fused, they became one boxed
  // 2-in-2-out junction where 65 mph traffic queued for a junction claim (LA 405's top jam).
  const FWY = { motorway: 1, motorway_link: 1 }, fw = {};
  for (const e of edges) for (const n of [e.from, e.to]) fw[n] = (fw[n] ?? true) && !!FWY[e.cls];
  // nor between two points where nothing crosses: a plain diverge (1 in), a plain merge (1 out), or a two-way road
  // splitting into two one-way carriageways. Ohio Dr NW at the Potomac Fwy's south end: the split, the Memorial
  // Bridge link's diverge and the Fwy/Ohio Dr diverge sit 20-25 m apart. Fused, the southbound carriageway could
  // turn left onto the bridge link across the northbound one and waited at the box: a queue back up the Fwy ramp.
  const nIn = {}, nOut = {}, arc = new Set();
  for (const e of edges) { nIn[e.to] = (nIn[e.to] || 0) + 1; nOut[e.from] = (nOut[e.from] || 0) + 1; arc.add(e.from + '>' + e.to); }
  const twoWay = (n) => [...nb[n]].filter((m) => arc.has(n + '>' + m) && arc.has(m + '>' + n)).length;
  const lit = (n) => sigs.some((g) => Math.hypot(g.x - nodes[n].x, g.y - nodes[n].y) < 30);   // a signal there: keep it one junction
  const plain = (n) => nb[n] && nb[n].size === 3 && !lit(n) && (nIn[n] === 1 || nOut[n] === 1 || (nIn[n] === 2 && nOut[n] === 2 && twoWay(n) === 1));
  for (const e of edges) if (joins(e.from) && joins(e.to) && len(e) < CLUSTER_M && !(fw[e.from] && fw[e.to]) && !(plain(e.from) && plain(e.to))) { const a = find(e.from), b = find(e.to); if (a !== b) { par[a] = a; par[b] = a; } }
  const groups = {};
  for (const id in nodes) { const r = find(id); if (r !== id || par[id] !== undefined) (groups[r] ||= new Set()).add(id); }
  const to = {};
  for (const r in groups) {
    const ids = [...groups[r]];
    if (ids.length < 2) continue;
    const cx = ids.reduce((s, i) => s + nodes[i].x, 0) / ids.length, cy = ids.reduce((s, i) => s + nodes[i].y, 0) / ids.length;
    const ext = Math.max(...ids.map((i) => Math.hypot(nodes[i].x - cx, nodes[i].y - cy)));
    for (const i of ids) { to[i] = r; if (i !== r) delete nodes[i]; }
    nodes[r] = { x: cx, y: cy, box: Math.min(40, 2 * ext + 10), merged: ids };
  }
  const out = [];
  for (const e of edges) {
    const f = to[e.from] || e.from, t = to[e.to] || e.to;
    if (f === t) continue;   // the stub inside the intersection: gone
    const pts = e.pts.map((p) => p.slice());
    // keep the road's own end and add a stub to the merged center: the stub lies inside the junction box. (Moving the
    // end point itself bent a divided road's carriageway across the junction, and its approach direction with it -
    // a straight-through car read as a turn, so lanes, conflicts and priority were all wrong there.)
    // (every end in a merged group, the kept node too: it moved to the center as well. Testing f !== e.from skipped
    // the kept node's roads, which then ended up to ~30 m short of the junction and cars jumped the gap in one step)
    const mA = !!to[e.from], mB = !!to[e.to];
    const stubA = mA && Math.hypot(pts[0][0] - nodes[f].x, pts[0][1] - nodes[f].y) > 0.5;
    const stubB = mB && Math.hypot(pts[pts.length - 1][0] - nodes[t].x, pts[pts.length - 1][1] - nodes[t].y) > 0.5;
    if (mA) { if (stubA) pts.unshift([nodes[f].x, nodes[f].y]); else pts[0] = [nodes[f].x, nodes[f].y]; }
    if (mB) { if (stubB) pts.push([nodes[t].x, nodes[t].y]); else pts[pts.length - 1] = [nodes[t].x, nodes[t].y]; }
    out.push({ ...e, from: f, to: t, pts, stubA: stubA || undefined, stubB: stubB || undefined });
  }
  return out;
}

// Headless run for "Test fix" (design 11k): same demand, same seeds, warm-up then measure. Returns averages over
// seeds plus the seed-to-seed spread so a difference smaller than the noise isn't sold as an improvement.
// node = optional junction to report local delay for. Generator: yields after each chunk so the UI stays live.
function* runScenario(net, { vph, minutes = 15, warm = 5, seeds = [1, 2, 3], node = null, maxCars = 600, inside = 0 }) {
  const out = [];
  for (const seed of seeds) {
    const S = createNetSim(net, { seed });
    if (inside) fillRoads(S, vph, maxCars);
    let d0 = 0, l0 = 0, n0 = 0, w0 = 0;
    const T = (warm + minutes) * 60;
    while (S.t < T) {
      for (let i = 0; i < 300 && S.t < T; i++) {
        spawnTick(S, vph, maxCars, inside); stepNet(S);
        if (S.k === warm * 600) { d0 = S.done; l0 = S.lost; n0 = S.tripSum; w0 = nodeLost(S, node); }
      }
      yield (out.length + S.t / T) / seeds.length;
    }
    const trips = S.done - d0;
    out.push({ trips, trip: (S.tripSum - n0) / Math.max(1, trips), lost: (S.lost - l0) / 3600, local: (nodeLost(S, node) - w0) / 3600,
      onRoad: S.cars.length, bad: S.collisions + S.boxConflicts });
  }
  const avg = (k) => out.reduce((s, r) => s + r[k], 0) / out.length;
  const spread = (k) => Math.max(...out.map((r) => r[k])) - Math.min(...out.map((r) => r[k]));
  return { runs: out, trips: avg('trips'), trip: avg('trip'), lost: avg('lost'), local: avg('local'), onRoad: avg('onRoad'),
    bad: out.reduce((s, r) => s + r.bad, 0), noise: { trip: spread('trip'), lost: spread('lost') } };
}
function nodeLost(S, node) {   // seconds lost blamed on one junction so far
  if (!node) return 0;
  let s = 0;
  for (const k in S.blame) if (k.endsWith(' @ ' + node)) s += S.blame[k];
  return s;
}

// local meters -> [lon, lat]
const osmLonLat = (proj, x, y) => [proj.lon0 + x / proj.kx, proj.lat0 + y / proj.ky];

// A trip: enter at a map edge, wander the streets (mostly straight on, sometimes turning, no U-turns),
// leave at another edge. shortcut: random-walk trips stand in for real origin-destination demand (design 11i).
// S (optional): time-of-day lean (tod.js): at each junction lean toward the exit heading the commute way
// freeway refs a ramp starting with edge o leads onto (follows the ramp up to 6 pieces), for osmRoute
const isFast = (e) => e.cls === 'motorway' || e.cls === 'trunk';
const refsOf = (e) => (e.ref ? e.ref.split(';').map((x) => x.trim()) : [e.name]);
function rampOnto(net, o) {
  const m = (net._rampOnto ||= {});
  if (m[o]) return m[o];
  const out = new Set();
  let front = [o];
  for (let d = 0; d < 6 && front.length; d++) {
    const nx = [];
    for (const id of front) {
      const e = net.edges[id];
      if (isFast(e)) { refsOf(e).forEach((r) => out.add(r)); continue; }
      if (!/_link$/.test(e.cls)) continue;
      for (const k of net.outs[e.to]) if (net.edges[k].to !== e.from) nx.push(k);
    }
    front = nx;
  }
  return (m[o] = out);
}
function osmRoute(net, first, rnd, maxN = 120, S = null) {
  const lean = S && S.tod && S.tod.b ? S : null;
  const route = [first];
  let cur = first, left = null;   // the freeway this trip just got off: {refs, d = metres driven since}
  while (route.length < maxN) {
    const e = net.edges[cur];
    if (left) left.d += e.len;
    if (net.deg[e.to] <= 1) return route;   // reached a map edge / dead end: trip over
    let opts = net.outs[e.to].filter((o) => net.edges[o].to !== e.from && Math.abs(turnAngle(net, cur, o)) < 2.6);   // no U-turns
    // hairpin bends drawn in OSM make every exit look like a U-turn: then go by nodes, not angles. Never turn back to
    // the node I came from (a real U-turn drives head-on into the merge it creates); none left = trip ends here
    if (!opts.length) opts = net.outs[e.to].filter((o) => net.edges[o].to !== e.from);
    if (!opts.length) return route;
    const wts = opts.map((o) => {
      const ta = Math.abs(turnAngle(net, cur, o));
      // nobody gets off a freeway to take the next on-ramp straight back onto it (a random walk did, all the time:
      // on a Texas frontage road that's a 4-lane cut-across in 200 m, and half those cars missed the ramp)
      const back = left && left.d < 3000 && !isFast(e) && /_link$/.test(net.edges[o].cls) && [...rampOnto(net, o)].some((r) => left.refs.includes(r));
      return (ta < 0.5 ? 4 : 1) * (net.edges[o].rank >= e.rank ? 2 : 1) * (lean ? todTurn(lean, o) : 1) * (back ? 0.03 : 1);   // prefer straight, prefer staying on big roads
    });
    let x = rnd() * wts.reduce((a, b) => a + b, 0), k = 0;
    while ((x -= wts[k]) > 0) k++;
    if (isFast(e) && !isFast(net.edges[opts[k]])) left = { refs: refsOf(e), d: 0 };
    else if (isFast(net.edges[opts[k]])) left = null;
    cur = opts[k];
    route.push(cur);
  }
  return null;   // wandered too long: don't use this trip
}

// entry roads = roads leaving a map-edge node; bigger roads bring more cars
function osmEntries(net) {
  // a car must appear with room to see and negotiate the first junction, never inside its box
  const room = (e) => !net.junctions.has(e.to) || e.len > (net.nodes[e.to].box || 8) / 2 + 25;
  // only the map's border (trips.js borderNodes): a dead end inside the map - a court, a closed-off street, a road
  // closure - is not where the rest of the world drives in from
  const B = borderNodes(net);
  return net.list.filter((e) => B.has(e.from) && !net.closedAt.has(e.from) && room(e)).map((e) => ({ id: e.id, w: laneFlow(e) }));
}
// rush-hour veh/h coming in at the map edges: what a "100% traffic" setting means for this area
function osmDemand(net) { return osmEntries(net).reduce((a, b) => a + b.w, 0); }

// spawn cars at `vph` vehicles/hour spread over the entries (Poisson-ish, deterministic per seed).
// inside = share of those trips that start inside the map (a driveway, a parking lot) instead of at its edge:
// on a big map, trips from the edge alone never reach the middle.
// S.live (optional, set by livedemand.js from the traffic cameras): G = area-wide level, ew / iw = per-source
// weights (entries / inside roads, base weight x that source's multiplier), eK / iK = sum(new) / sum(base). Every car
// is tagged with where it came from (c.src 'E:edge' or 'I:edge') so the cameras can tell which sources feed a road.
function spawnTick(S, vph, maxCars = 600, inside = 0) {
  if (!S.entries) {
    S.entries = osmEntries(S.net); S.drng = nRng(S.p.seed * 7 + 3);
    S.edgeDemand = S.entries.reduce((a, b) => a + b.w, 0);
    // trips run between parked places (trips.js); the caller may set S.bld / S.proj / S.city first
    if (!S.trips) tripSetup(S, tripLots(S.net, S.bld, S.proj, S.city), laneFlow);
    S.reroute = (first, rnd, c) => tripRest(S, first, rnd, c) || osmRoute(S.net, first, rnd, 120, S);
  }
  if (S.live) vph *= S.live.G;
  const L = S.live && S.live.ew && S.live.ew.length === S.entries.length ? S.live : null;
  if (inside > 0) {
    // cars leaving homes / workplaces: what the buildings generate (trips.js), at the same share of rush hour as the
    // edge traffic (the Traffic slider), not a fixed share of the edge traffic
    const scale = S.edgeDemand ? (vph * (1 - inside)) / S.edgeDemand : vph / 3000;
    S.insideAcc = (S.insideAcc || 0) + (S.trips.lots.rate * scale * (L && L.iw ? L.iK : 1) / 3600) * S.p.dt;
    while (S.insideAcc >= 1) { S.insideAcc -= 1; if (S.cars.length < maxCars) spawnInside(S); }
    vph *= 1 - inside;
  }
  if (!S.entries.length) return;
  S.spawnAcc += (vph * (L ? L.eK : 1) / 3600) * S.p.dt;
  while (S.spawnAcc >= 1) {
    S.spawnAcc -= 1;
    if (S.cars.length >= maxCars) continue;
    let w = L ? L.ew : S.entries.map((b) => b.w);
    if (S.tod && S.tod.b) w = w.map((x, i) => x * todEntry(S, S.entries[i].id));   // rush hour: commute-way entries busier
    if (S.out && S.out.go) w = w.map((x, i) => x * outEntry(S, S.entries[i].id));   // evening: roads in toward the bars busier
    let x = S.drng() * w.reduce((a, b) => a + b, 0), k = 0;
    while ((x -= w[k]) > 0 && k < w.length - 1) k++;
    const trip = tripFrom(S, S.entries[k].id, S.drng, true);
    const route = trip ? trip.route : osmRoute(S.net, S.entries[k].id, S.drng, 120, S);
    if (!route) continue;
    const c = addCar(S, route, 0, 0, 0, false), nl = S.net.edges[route[0]].nl || 1;
    if (trip) { c.park = trip.park; c.dest = route[route.length - 1]; }
    c.src = 'E:' + S.entries[k].id;
    if (nl > 1) c.lane = pickLane(S, c, nl, S.drng());
    const arr = (S.on[laneKey(route[0], c.lane)] ||= []);   // s = 0 sorts last: append instead of re-sorting every road
    c.idx = arr.length; arr.push(c);
    const LD = netLeaderOf(S, c);
    const FB = behindInLane(S, route[0], c.lane, -c.len);   // a car arriving from behind in that lane
    if ((LD && LD.gap < 20) || (FB && FB.gap < Math.max(20, 2 * FB.F.v))) { S.cars.pop(); arr.pop(); continue; }   // no room: this car never shows up
    c.v = (LD && LD.gap < 60 ? 0.3 : 0.8) * (S.net.edges[route[0]].vmax || S.p.vmax);
    c.hv.fill(c.v);
  }
}

// one trip starting partway along a road inside the map, clear of junction boxes and other cars
function spawnInside(S) {
  const net = S.net;
  if (!S.trips) tripSetup(S, tripLots(net, S.bld, S.proj, S.city), laneFlow);
  if (!S.inner) {   // streets cars pull out onto, weighted by the parked cars along them (trips.js; never a freeway / ramp)
    S.inner = Object.entries(S.trips.lots.w).map(([id, w]) => ({ id, w }));
    S.innerW = S.inner.reduce((a, b) => a + b.w, 0); S.irng = nRng(S.p.seed * 13 + 5);
  }
  if (!S.inner.length) return null;
  const L = S.live && S.live.iw && S.live.iw.length === S.inner.length ? S.live : null;
  let W = L ? L.iw : null, sum = L ? L.iwSum : S.innerW;
  if (S.tod && S.tod.b) {   // rush hour: trips start out in the suburbs in the AM, downtown in the PM (cached per 5% of b / live update)
    const key = Math.round(S.tod.b * 20) + (L ? '|' + L.iwSum : '');
    if (!S.innerTod || S.innerTod.key !== key) {
      const w = S.inner.map((it, i) => (L ? L.iw[i] : it.w) * todInside(S, it.id));
      S.innerTod = { key, w, sum: w.reduce((a, b) => a + b, 0) };
    }
    W = S.innerTod.w; sum = S.innerTod.sum;
  }
  let x = S.irng() * sum, k = 0;
  while ((x -= W ? W[k] : S.inner[k].w) > 0 && k < S.inner.length - 1) k++;
  const e = net.edges[S.inner[k].id];
  const clear = (n) => (net.junctions.has(n) ? (net.nodes[n].box || S.p.box) / 2 : 0);
  // room to see the junction ahead: >= 30 m and ~4 s at the speed it appears with (a freeway car popping up 30 m
  // before a ramp merge at 20 m/s had no time to negotiate it)
  const lo = clear(e.from) + S.p.len + 2, hi = e.len - clear(e.to) - Math.max(30, 4 * 0.7 * (e.vmax || S.p.vmax));
  if (hi <= lo) return null;
  const s = lo + S.irng() * (hi - lo);
  // a street that only leads out of the map / into a scrap reaches no stop: then the old wander-off route
  const trip = tripFrom(S, e.id, S.irng) || { route: osmRoute(net, e.id, S.irng, 120, S), park: null };
  if (!trip.route) return null;
  const route = trip.route;
  const lane = pickLane(S, { route, ri: 0, s }, e.nl || 1, S.irng()), arr = (S.on[laneKey(e.id, lane)] ||= []);
  let at = arr.findIndex((o) => o.s < s);   // arr runs front -> back
  if (at < 0) at = arr.length;
  const ahead = arr[at - 1], behind = arr[at];
  // pulling out of a driveway / garage at walking pace: needs a real gap in the traffic coming up behind
  if ((ahead && ahead.s - ahead.len - s < 20) || (behind && s - S.p.len - behind.s < Math.max(20, 4 * behind.v))) return null;
  // nobody behind on this road: a fast car about to come in from the road before still needs room (a freeway car
  // rear-ended a car that appeared 20 m into the next stretch)
  const FB = !behind && behindInLane(S, e.id, lane, s - S.p.len);
  if (FB && FB.gap < Math.max(20, 4 * FB.F.v)) return null;
  const v = S.filling ? (ahead && ahead.s - s < 60 ? 0.3 : 0.7) * (e.vmax || S.p.vmax) : 3;   // prefill: already driving
  const c = addCar(S, route, 0, s, v, false);
  c.lane = lane; c.src = 'I:' + e.id; c.park = trip.park; c.dest = route[route.length - 1];
  arr.splice(at, 0, c);
  for (let i = at; i < arr.length; i++) arr[i].idx = i;
  return c;
}

// Start a map already busy instead of empty: about as many cars as the demand keeps on the roads
// (vph x ~2 min trips, from the Old Town runs), placed inside the map.
function fillRoads(S, vph, maxCars = 600) {
  const n = Math.min(maxCars, Math.round((vph / 3600) * 120));
  S.filling = true;
  for (let i = 0; i < n * 3 && S.cars.length < n; i++) spawnInside(S);
  S.filling = false;
  sortEdges(S);
  return S.cars.length;
}

if (typeof module !== 'undefined') {
  // node: pull net.js helpers into scope
  const N = require('./net.js');
  Object.assign(globalThis, require('./tod.js'));
  Object.assign(globalThis, require('./trips.js'));
  Object.assign(globalThis, { createNetSim: N.createNetSim, stepNet: N.stepNet, turnAngle: N.turnAngle, nRng: N.nRng, addCar: N.addCar, sortEdges: N.sortEdges, netLeaderOf: N.netLeaderOf, laneKey: N.laneKey, behindInLane: N.behindInLane, pickLane: N.pickLane });
  module.exports = { runScenario, OSM_CLASS, osmQuery, osmCellQuery, osmToBase, osmLonLat, osmRoute, osmEntries, osmDemand, laneFlow, PER_LANE, MAX_LANES, spawnTick, spawnInside, fillRoads };
}
