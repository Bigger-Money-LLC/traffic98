// Traffic98 network engine: cars on a road graph instead of one track.
// - Topology only from shared node ids (design 5b): two roads drawn over each other never interact.
// - Network = base map + list of edits, rebuilt every load (design 11k).
// - Every slowed car records WHY, passed down queues to the root cause (design 11j).
// Multi-lane: e.nl lanes per direction (lane 0 = curb, nl-1 = next to the center line), one sorted queue per lane,
// MOBIL lane changes (discretionary + mandatory for the next turn / a lane drop), US lane-use rules at junctions.
// Classic script (works from file://) that also exports for node tests.

const NDEF = {
  vmax: 50 / 3.6, T: 1.0, s0: 1.5, a: 2.0, b: 2.0,   // same calibrated driver means as sim.js
  tau: 0.5, noise: 0.3, spread: 0.15, len: 4.5, dt: 0.1, seed: 1,
  box: 8,          // m, conflict area around a junction node (front of car within box/2 of the node = inside)
  approach: 80,    // m, drivers start negotiating a junction this far out
};
const N_TAU_MAX = 2.0, N_B_EMERG = 9.0, LOOK = 300;
const NH = Math.ceil(N_TAU_MAX / 0.1) + 1;  // shortcut: history sized for dt = 0.1, derive from dt if it ever changes

function nRng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
const nGauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const nClamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
function nIdm(v, dv, s, v0, T, s0, a, b) {
  const ss = s0 + Math.max(0, v * T + (v * dv) / (2 * Math.sqrt(a * b)));
  // over the desired speed (a lower limit just began, e.g. on an exit ramp): slow at most at comfortable b, not the
  // raw (v/v0)^4 term, which braked at emergency rate the moment a freeway car entered a 35 mph ramp
  return a * (1 - Math.min(Math.pow(v / v0, 4), 1 + b / a) - Math.pow(ss / Math.max(s, 0.1), 2));
}

// ---------- network: base + edits ----------
// base = { nodes: {id: {x, y}}, edges: [{id, from, to, pts: [[x,y],...], level}] } in meters.
// edits: {op:'set', edge, key, value} | {op:'join', keep, drop}  (join = two nodes become one junction)
//        | {op:'close', edge}  (road closed in that direction)
//        | {op:'signal', node, off?, cycle?, split?, offset?}  (remove / add / retime a signal; split = main road's
//          share of the green)
// Driving side. Everything below is written for right-hand traffic; left-hand countries (UK, Ireland, Japan,
// Australia...) mirror it: net.sg = -1 flips which side lanes sit on, which turn crosses traffic (and yields / uses the
// inner lane), the lane ends on the junction circle and fork/merge order. Lane 0 stays the CURB lane either way.
// Auto from the area's center (rough boxes - border areas can be wrong); DRIVE_SIDE = 'left'/'right' overrides.
var DRIVE_SIDE = 'auto';
const LHT_BOX = [   // [w, s, e, n] regions that drive on the left
  [-10.7, 49.85, 1.8, 60.9],    // UK + Ireland
  [-2.7, 49.15, -2.0, 49.75],   // Channel Islands
  [129.7, 30, 146, 45.6], [128.5, 30, 129.7, 34.75], [122.9, 24, 131.5, 30],   // Japan (Korea next door drives right)
  [112, -44, 154, -10],         // Australia
  [166, -47.5, 179, -34],       // New Zealand
  [11.5, -35, 33.1, -15.5],     // South Africa, Namibia, Botswana, Zimbabwe, Zambia, Mozambique south...
  [68, 6.5, 92.5, 30.4], [73.5, 30.4, 79.5, 35.5],   // India, Pakistan, Bangladesh, Sri Lanka
  [80, 26.3, 88.3, 30.5],       // Nepal
  [97.3, 5.6, 105.7, 20.5],     // Thailand
  [95, -11, 141, 5.5],          // Malaysia, Singapore, Indonesia
  [113.8, 22.1, 114.5, 22.6],   // Hong Kong
  [29.5, -11.8, 41.9, 4.6],     // Kenya, Uganda, Tanzania
];
function lhtAt(lon, lat) {
  if (lon >= 120 && lon <= 127 && lat >= 4.5 && lat <= 21.5) return false;   // Philippines (inside the box above)
  if (lon >= 28.8 && lon <= 30.9 && lat >= -4.5 && lat <= -1) return false;   // Rwanda, Burundi
  if (lon >= 88.3 && lon <= 97.5 && lat >= 28.3) return false;                               // Tibet (China) above India's box
  return LHT_BOX.some(([w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n);
}
function driveLeft(base) {
  if (DRIVE_SIDE === 'left' || DRIVE_SIDE === 'right') return DRIVE_SIDE === 'left';
  return !!(base.proj && lhtAt(base.proj.lon0, base.proj.lat0));
}
function buildNet(base, edits = []) {
  const nodes = {};
  for (const id in base.nodes) nodes[id] = { ...base.nodes[id] };
  const list = base.edges.map((e) => ({ level: 0, ...e })), closedAt = new Set();
  for (const ed of edits) {
    if (ed.op === 'set') {
      const e = list.find((x) => x.id === ed.edge);
      if (!e) throw new Error(`edit: no edge ${ed.edge}`);
      e[ed.key] = ed.value;
    } else if (ed.op === 'close') {
      const k = list.findIndex((x) => x.id === ed.edge);
      if (k < 0) throw new Error(`edit: no edge ${ed.edge}`);
      closedAt.add(list[k].from); closedAt.add(list[k].to);
      list.splice(k, 1);
    } else if (ed.op === 'signal') {
      continue;   // applied after signals are built, below
    } else if (ed.op === 'join') {
      if (!nodes[ed.keep] || !nodes[ed.drop]) throw new Error(`edit: no node ${ed.keep}/${ed.drop}`);
      for (const e of list) { if (e.from === ed.drop) e.from = ed.keep; if (e.to === ed.drop) e.to = ed.keep; }
      delete nodes[ed.drop];
    } else throw new Error(`edit: unknown op ${ed.op}`);
  }
  const edges = {}, ins = {}, outs = {};
  for (const id in nodes) { ins[id] = []; outs[id] = []; }
  for (const e of list) {
    if (!nodes[e.from] || !nodes[e.to]) throw new Error(`edge ${e.id} references a missing node`);
    let len = 0;
    e.cum = [0];
    for (let i = 1; i < e.pts.length; i++) {
      len += Math.hypot(e.pts[i][0] - e.pts[i - 1][0], e.pts[i][1] - e.pts[i - 1][1]);
      e.cum.push(len);
    }
    e.len = len;
    edges[e.id] = e; outs[e.from].push(e.id); ins[e.to].push(e.id);
  }
  // junction = node touching more than 2 other nodes (a two-way street's shape point touches 2, so it isn't one)
  const deg = {}, roads = {};
  for (const id in nodes) {
    deg[id] = new Set([...ins[id].map((e) => edges[e].from), ...outs[id].map((e) => edges[e].to)]).size;
    // two roads can run between the same pair of nodes, so also count roads (an f/r pair is one road)
    roads[id] = new Set([...ins[id], ...outs[id]].map((e) => e.replace(/[fr]$/, ''))).size;
  }
  // ...or where more lanes come in than go out (a merge: one-way joins, or a road closure turning a bend into one)
  const junctions = new Set(Object.keys(nodes).filter((id) => ins[id].length && (deg[id] > 2 || roads[id] > 2 || ins[id].length > outs[id].length)));
  const flow = flowKinds(edges, ins, outs, junctions);
  smoothLanes(edges, nodes, ins, outs, junctions, new Set(edits.filter((x) => x.op === 'set' && x.key === 'nl').map((x) => x.edge)), flow);

  // Movement conflicts: every lane end at a junction is a point on a circle around the node. Right-hand traffic:
  // the inbound lane sits just counter-clockwise of the road's direction, the outbound lane just clockwise.
  // Two movements conflict if they leave into the same edge (merge) or their chords cross.
  const arm = {}, lht = driveLeft(base), sg = lht ? -1 : 1;   // left-hand traffic: mirror image
  for (const id of junctions) {
    for (const eid of ins[id]) arm[id + '|' + eid] = edgeDir(edges[eid], true) + sg * ARM_D;
    for (const eid of outs[id]) arm[id + '|' + eid] = edgeDir(edges[eid], false) - sg * ARM_D;
  }

  // Signals (design 5c): a signal tag snaps to its junction (or the nearest one within 30 m). Timing is estimated:
  // two phases split by approach direction, major road gets 60% of the green. Labelled "estimated" in the UI.
  const signals = {};
  for (const sg of base.signals || []) {
    let j = junctions.has(String(sg.id)) ? String(sg.id) : null, best = 30;
    if (!j) for (const id of junctions) { const dd = Math.hypot(nodes[id].x - sg.x, nodes[id].y - sg.y); if (dd < best) { best = dd; j = id; } }
    if (!j || signals[j]) continue;
    const s = makeSignal(edges, ins, j);
    if (s) signals[j] = s;
  }
  coordinate(signals, edges, outs);
  for (const ed of edits) {
    if (ed.op !== 'signal') continue;
    if (!junctions.has(ed.node)) throw new Error(`edit: ${ed.node} is not a junction`);
    if (ed.off) { delete signals[ed.node]; continue; }
    const s = signals[ed.node] || makeSignal(edges, ins, ed.node);
    if (!s) throw new Error(`edit: can't signal ${ed.node} (all approaches on one axis)`);
    retimeSignal(s, ed.cycle ?? s.cycle, ed.split ?? s.split, ed.offset ?? s.offset);
    s.estimated = false;   // the user set it
    signals[ed.node] = s;
  }
  return { nodes, edges, list, ins, outs, junctions, deg, arm, signals, closedAt, turnCache: {}, lht, sg, flow };
}

// Signal timing is estimated (design 5c): two phases split by approach direction, main road gets 60% of the green.
// Labelled "estimated" in the UI until the user sets it.
function makeSignal(edges, ins, j) {
  const app = ins[j].map((eid) => ({ eid, ax: ((edgeDir(edges[eid], true) % Math.PI) + Math.PI) % Math.PI, rank: edges[eid].rank || 1 }));
  if (!app.length) return null;
  const ref = app.reduce((a, b) => (b.rank > a.rank ? b : a));
  const phaseOf = {};
  let nA = 0;
  for (const a of app) { const d = Math.abs(a.ax - ref.ax), near = Math.min(d, Math.PI - d) < Math.PI / 4; phaseOf[a.eid] = near ? 0 : 1; nA += near; }
  if (nA === 0 || nA === app.length) return null;   // all approaches on one axis: nothing to separate
  const s = { phaseOf, estimated: true };
  retimeSignal(s, ref.rank >= 3 ? 90 : 60, 0.6, 0);
  return s;
}
const SIG_MIN_G = 5;
// Coordination (green wave): real arterial signals sharing a cycle are offset so the main road's green starts when the
// platoon released by the previous signal arrives. With every offset 0 the whole city went green at once and a car
// stopped at most lights on a corridor (sim arterials: 2-4 stops/km, stopped ~50% of the time; real ~1-2, ~30%).
// Walk the main road from a seed signal (straightest same-axis continuation, <= 1.5 km, at the limit) and chain the
// offsets; one-way progression away from the seed, like a real time-space plan for the peak direction.
function coordinate(signals, edges, outs) {
  const head = (e) => edgeDir(e, true) + Math.PI, turn = (a, b) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
  const done = new Set(), ids = Object.keys(signals).sort();
  for (const seed of ids) {
    if (done.has(seed)) continue;
    done.add(seed);
    const q = [seed];
    while (q.length) {
      const j = q.shift(), sj = signals[j];
      for (const o of outs[j]) {
        const tt = (e) => e.len / (e.vmax || 13.9);
        let cur = edges[o], t = tt(cur), d = cur.len;
        // only main-road departures: the edge's axis is the phase-0 axis of this signal
        const inMain = Object.keys(sj.phaseOf).some((ie) => sj.phaseOf[ie] === 0 && turn(head(edges[ie]), edgeDir(cur, false)) < 0.5);
        if (!inMain) continue;
        while (!signals[cur.to] && d < 1500) {
          let nx = null, best = 0.5;
          for (const k of outs[cur.to] || []) { const a = turn(head(cur), edgeDir(edges[k], false)); if (a < best) { best = a; nx = edges[k]; } }
          if (!nx) break;
          cur = nx; t += tt(cur); d += cur.len;
        }
        const k = cur.to, sk = signals[k];
        if (!sk || done.has(k) || sk.cycle !== sj.cycle || sk.phaseOf[cur.id] !== 0) continue;
        sk.offset = ((sj.offset - t) % sk.cycle + sk.cycle) % sk.cycle;   // green starts t s after j's
        done.add(k); q.push(k);
      }
    }
  }
}
function retimeSignal(s, cycle, split, offset) {
  const green = Math.max(2 * SIG_MIN_G, cycle - 2 * (SIG_Y + SIG_AR));
  const g0 = Math.min(green - SIG_MIN_G, Math.max(SIG_MIN_G, green * split));
  Object.assign(s, { cycle: green + 2 * (SIG_Y + SIG_AR), split, offset, g: [g0, green - g0] });
}

// conflict-area size: a merged multi-node intersection carries its own (node.box), else the default
const boxOf = (S, node) => S.net.nodes[node].box || S.p.box;
const ARM_D = 0.2, SIG_Y = 4, SIG_AR = 1;   // rad lane offset on the arm circle; yellow and all-red seconds

// direction (radians) from the node out along the edge: atEnd = the edge's end node (inbound), else its start
function edgeDir(e, atEnd) {
  const p = e.pts, n = p.length;
  // a stub into a merged junction's center (osm.js mergeClusters) says nothing about the road's direction: skip it
  const k0 = (atEnd ? e.stubB : e.stubA) && n > 2 ? 1 : 0;
  const o = atEnd ? p[n - 1 - k0] : p[k0];
  for (let k = k0 + 1; k < n; k++) {
    const q = atEnd ? p[n - 1 - k] : p[k];
    if (Math.hypot(q[0] - o[0], q[1] - o[1]) > 0.5) return Math.atan2(q[1] - o[1], q[0] - o[0]);
  }
  return 0;
}

// Lane counts along one road (between junctions), cleaned before driving. OSM splits a road into pieces and lane tags
// are patchy: an untagged piece gets a class default (2 lanes where both neighbours say 3), and a short piece tagged
// one lane fewer sits in a road that really keeps its lanes (crosswalk, bridge deck, mapper detail). Each became a
// lane drop + lane gain the sim forced every car through - a jam where real traffic never slows.
//  - estimated count, tagged road on either side: take the tagged count (the larger if they differ)
//  - a piece < DIP_M shorter in lanes than BOTH neighbours: raise it to the smaller neighbour
// Only plain nodes (one way in, one way on, same direction). User edits are kept as set.
const DIP_M = 80, WEAVE_M = 200, FLOW_ANG = 0.8;   // ~46 deg: exit ramps often leave at 35-40 deg in OSM
// Flow nodes: a fork or merge of one-way roads only (freeway exits, on-ramps, carriageways splitting / joining), all
// branches within ~35 deg of straight. They still run as junctions (claims keep merging cars apart) but nobody
// stops there: the map draws them without a box and the lanes run straight on into the branches.
function flowKinds(edges, ins, outs, junctions) {
  const two = (id) => /[fr]$/.test(id) && edges[id.slice(0, -1) + (id.endsWith('f') ? 'r' : 'f')];
  const turn = (i, o) => { const a = edgeDir(edges[o], false) - edgeDir(edges[i], true) - Math.PI; return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))); };
  const k = {};
  for (const id of junctions) {
    const I = ins[id], O = outs[id];
    if (!I.length || !O.length || [...I, ...O].some(two)) continue;
    if (I.length === 1 && O.length > 1 && O.every((o) => turn(I[0], o) < FLOW_ANG)) k[id] = 'fork';
    else if (O.length === 1 && I.length > 1 && I.every((i) => turn(i, O[0]) < FLOW_ANG)) k[id] = 'merge';
  }
  return k;
}
function smoothLanes(edges, nodes, ins, outs, junctions, fixed, flow = {}) {
  const nextOf = (e) => { if (junctions.has(e.to)) return null; const o = outs[e.to].filter((x) => edges[x].to !== e.from); return o.length === 1 ? edges[o[0]] : null; };
  const prevOf = (e) => { if (junctions.has(e.from)) return null; const i = ins[e.from].filter((x) => edges[x].from !== e.to); return i.length === 1 ? edges[i[0]] : null; };
  for (let pass = 0; pass < 3; pass++) {
    let changed = 0;
    for (const id in edges) {
      const e = edges[id];
      if (fixed.has(id)) continue;
      const a = prevOf(e), b = nextOf(e), na = a && a.nl, nb = b && b.nl;
      let want = e.nl;
      if (e.nlEst) {
        const tagged = [a, b].filter((x) => x && !x.nlEst).map((x) => x.nl);
        if (tagged.length) want = Math.max(...tagged);
      } else if (na && nb && e.len < DIP_M && e.nl < Math.min(na, nb)) want = Math.min(na, nb);
      else if (e.len < WEAVE_M && (flow[e.from] === 'merge' || flow[e.to] === 'fork')) {
        // a short piece from an on-ramp merge to the next exit / lane gain with fewer lanes than come in AND go out: a
        // weave section mapped as lane drop + re-add. Real roads carry an auxiliary lane through it; the sim forced
        // every ramp car to zipper in and then cross back out, a jam right where the drawing showed a lane missing
        const sum = (l) => l.reduce((t, x) => t + (edges[x].nl || 1), 0);
        const up = flow[e.from] === 'merge' ? sum(ins[e.from]) : na, dn = flow[e.to] === 'fork' ? sum(outs[e.to]) : nb;
        if (up && dn && e.nl < Math.min(up, dn)) want = Math.min(up, dn);
      }
      if (want && want !== e.nl) { e.nl = want; e.nlSmoothed = true; changed++; }
    }
    if (!changed) break;
  }
}

// do movements (in1->out1) and (in2->out2) through junction `node` cross?
function movesConflict(net, node, i1, o1, i2, o2) {
  if (i1 === i2) return false;   // same approach: that's car-following, not a conflict
  if (o1 === o2) return true;    // merge into the same exit
  const A = net.arm, k = node + '|', T = 2 * Math.PI;
  const a = A[k + i1], b = A[k + o1], span = (((b - a) % T) + T) % T;
  const btw = (x) => { const off = (((x - a) % T) + T) % T; return off > 0 && off < span; };
  return btw(A[k + i2]) !== btw(A[k + o2]);
}

// turn angle (radians, + = left) going from edge i into edge o
function turnAngle(net, i, o) {
  const m = (net.turnCache[i] ||= {});   // nested, so no key string is built per call (hot path)
  if (m[o] === undefined) {
    const hin = edgeDir(net.edges[i], true) + Math.PI, hout = edgeDir(net.edges[o], false);
    m[o] = Math.atan2(Math.sin(hout - hin), Math.cos(hout - hin));
  }
  return m[o];
}

// Actuated control for ESTIMATED signals. A fixed 90 s plan gave the side street its 32 s even with nobody there
// and capped the main road at 48 s, so any busy main road slowly backed up at every light. Most real signals off a
// downtown grid run on loops/cameras instead: rest on green, serve the other phase only when a car is waiting
// (call), keep the green while cars keep arriving (a gap of ACT_GAP s ends it), never past that phase's green
// from the estimated plan (max green). Timing set by the user or read from a camera stays fixed-time.
const ACT_MIN_G = 6, ACT_GAP = 2.5, ACT_STOPBAR = 12, ACT_CALL = 40;
const actuated = (sg) => sg.estimated && !sg.fromCam;
// distance from the stop line to the nearest car coming down approach eid (looks one road back on short pieces).
// Measured from the STOP LINE (box edge), where real loops sit: from the node center, a big merged junction's line
// (box up to 40 m, line 20 m out) was never "on the detector" - a queue waiting at it gapped out after the 6 s
// minimum green every cycle (Key Bridge into Georgetown backed up across the river)
function approachGap(S, eid, back = 0, depth = 0) {
  const e = S.net.edges[eid];
  const line = depth === 0 && S.net.junctions.has(e.to) ? boxOf(S, e.to) / 2 : 0, L = e.len - line;
  let best = Infinity;
  for (let l = 0; l < (e.nl || 1); l++) {
    const q = S.on[laneKey(eid, l)];
    if (!q) continue;
    for (const c of q) { if (c.blk) continue; const d = back + L - c.s; best = Math.min(best, d - c.v * ACT_GAP); break; }
  }
  if (best === Infinity && depth < 2 && back + L < ACT_CALL) for (const u of S.net.ins[e.from] || []) best = Math.min(best, approachGap(S, u, back + L, depth + 1));
  return best;   // <= ACT_STOPBAR: on the detector or due there within ACT_GAP s
}
function actuate(S) {
  const dt = S.p.dt, sigs = S.net.signals;
  S.sigSt ||= {};
  for (const node in sigs) {
    const sg = sigs[node];
    if (!actuated(sg)) { delete S.sigSt[node]; continue; }
    const st = (S.sigSt[node] ||= { k: 0, m: 'G', t: 0 });
    st.t += dt;
    if (st.m === 'Y') { if (st.t >= SIG_Y) { st.m = 'AR'; st.t = 0; } continue; }
    if (st.m === 'AR') { if (st.t >= SIG_AR) { st.m = 'G'; st.k = 1 - st.k; st.t = 0; } continue; }
    if (st.t < ACT_MIN_G) continue;
    const near = (k, lim) => { for (const ie in sg.phaseOf) if (sg.phaseOf[ie] === k && approachGap(S, ie) <= lim) return true; return false; };
    if (!near(1 - st.k, ACT_CALL)) continue;   // nobody waiting the other way: rest on green
    if (st.t >= sg.g[st.k] || !near(st.k, ACT_STOPBAR)) { st.m = 'Y'; st.t = 0; }
  }
}

// 'G' | 'Y' | 'R' for an approach, or null if the junction has no signal
function signalState(S, node, inEdge) {
  const sg = S.net.signals[node];
  if (!sg || sg.phaseOf[inEdge] === undefined) return null;
  const ph = sg.phaseOf[inEdge];
  const st = S.sigSt && actuated(sg) && S.sigSt[node];
  if (st) return st.m === 'AR' || st.k !== ph ? 'R' : st.m;
  let t = (((S.t + sg.offset) % sg.cycle) + sg.cycle) % sg.cycle;
  for (let k = 0; k < 2; k++) {
    if (t < sg.g[k]) return k === ph ? 'G' : 'R';
    t -= sg.g[k];
    if (t < SIG_Y) return k === ph ? 'Y' : 'R';
    t -= SIG_Y + SIG_AR;
    if (t < 0) return 'R';
  }
  return 'R';
}

// point + heading at distance s along an edge (for drawing)
function edgePoint(e, s) {
  const c = e.cum, p = e.pts;
  let i = 1;
  while (i < c.length - 1 && c[i] < s) i++;
  const f = nClamp((s - c[i - 1]) / Math.max(c[i] - c[i - 1], 1e-9), 0, 1);
  const dx = p[i][0] - p[i - 1][0], dy = p[i][1] - p[i - 1][1];
  return { x: p[i - 1][0] + f * dx, y: p[i - 1][1] + f * dy, th: Math.atan2(dy, dx) };
}

// ---------- lanes ----------
// S.on key for a lane: lane 0 keeps the plain edge id, so single-lane networks are unchanged
// lane l>0 of an edge is the key 'eid~l'. Built once and reused: building a fresh string on every lookup (several per
// car per step) was a real cost on a whole-city map
const LANE_KEYS = new Map();
const laneKey = (eid, l) => {
  if (!l) return eid;
  let a = LANE_KEYS.get(eid);
  if (!a) LANE_KEYS.set(eid, (a = []));
  return a[l] || (a[l] = eid + '~' + l);
};
const nlOf = (net, eid) => net.edges[eid].nl || 1;
// lane after driving from edge i into o: in-lane l lands on out-lane l + shift (laneRange's 3rd value; a lane past
// the out road's last lane merges into it)
const laneTo = (net, l, i, o) => nClamp(l + (laneRange(net, i, o)[2] || 0), 0, nlOf(net, o) - 1);
// Lanes that may make movement i -> o, and where they land. Returns [lo, hi, shift]; lane 0 = curb (right) lane.
//  - fork (every way on within ~35 deg of straight: freeway exits, splits) and merge (all roads in lead to one road
//    out: on-ramps, carriageways joining): the branch that best continues the road (closest lane count, then
//    straightest) keeps its lanes lined up with it; branches to its right take the curb lanes, branches to its left
//    the inner lanes, side by side. Where there aren't enough lanes the boundary lane is shared (an option lane at an
//    exit, a zipper at an on-ramp). The old rule (through = curb lanes, any branch = one lane, everything in onto lane
//    0) left a 6-lane freeway's inner lanes nowhere to go at every exit and made every ramp fight the mainline.
//  - junction (cross streets): left from the inner lane, right from the curb lane, straight from the lanes the next
//    road still has. Turn class is relative: the exit closest to straight ahead (within 70 deg) is "through", the
//    others are left / right of it; a plain node (road just bends, or one way on) is always through.
// Cached per movement.
function laneRange(net, i, o) {
  // two-level cache (no string key per call: this runs for every car every step, ~20% of a whole-city step)
  const top = (net._lr ||= new Map());
  let m = top.get(i);
  if (!m) top.set(i, (m = new Map()));
  let r = m.get(o);
  if (!r) {
    // all movements off this road at once, so no lane is left leading nowhere: a lane no rule covers (3-lane
    // Whitehurst Fwy into a T whose straightest exit has one lane: curb lane -> everything right, inner lane -> the
    // left, middle lane -> nothing) held every car that ended up in it at the line as "wrong lane" through green
    // after green, and the freeway queue backed onto Key Bridge. It joins the nearest movement (curbward first).
    const node = net.edges[i].to, back = net.edges[i].from, n = nlOf(net, i);
    const outs = net.outs[node].filter((x) => net.edges[x].to !== back || net.outs[node].length === 1);
    const tag = laneTagged(net, i, outs);   // the road's real lane markings where OSM has them, else the guess
    const all = new Map(outs.map((x) => [x, tag?.get(x) || laneRule(net, i, x)]));
    if (!all.has(o)) all.set(o, laneRule(net, i, o));
    if (n > 1 && outs.length > 1) for (let l = 0; l < n; l++) {
      if (outs.some((x) => { const q = all.get(x); return l >= q[0] && l <= q[1]; })) continue;
      let bx = null, bd = Infinity;
      for (const x of outs) {
        const q = all.get(x), d = l < q[0] ? q[0] - l + 0.5 : l - q[1];
        const dd = d + Math.abs(turnAngle(net, i, x)) * 0.01;   // tie: the straighter movement
        if (dd < bd) { bd = dd; bx = x; }
      }
      const q = all.get(bx); all.set(bx, [Math.min(q[0], l), Math.max(q[1], l), q[2]]);
    }
    // weave: roads merge and split again within a few car lengths (OSM puts the merge point at the end of the gore;
    // the real ramp runs alongside and drivers cross over before it). Lane-changing across 2-3 lanes in 25 m is
    // impossible, so every lane may take either branch there - otherwise half the cars missed their exit
    const weave = net.flow?.[node] === 'fork' && weaveBack(net, i);
    for (const [x, q] of all) m.set(x, weave ? [0, n - 1, q[2]] : q);
    r = m.get(o);
  }
  return r;
}
// Lane markings from OSM turn:lanes (e.tl, set by osm.js on the piece where the tagged way ends): per movement off
// road i, [lo, hi, shift] for the lanes whose arrows point at it. Each arrow picks the exit nearest its angle on its
// own side (through = the straightest exit within 70 deg). Exits no arrow points at (driveways, untagged turns) get
// null and fall back to laneRule. Only at junctions (not ramp forks/merges, where the side-by-side rule already
// matches the paint), and only when the arrow count equals the road's lane count, else the tag is stale.
const TURN_ANG = { through: 0, none: 0, '': 0, merge_to_left: 0, merge_to_right: 0, slight_left: 0.6, left: 1.57, sharp_left: 2.4, slight_right: -0.6, right: -1.57, sharp_right: -2.4 };
function laneTagged(net, i, outs) {
  const e = net.edges[i], n = nlOf(net, i), tl = e.tl;
  if (!tl || tl.length !== n || outs.length < 2 || !net.junctions.has(e.to) || net.flow?.[e.to]) return null;
  if (tl.every((ts) => ts.every((t) => t === 'none' || t === ''))) return null;
  const ang = outs.map((x) => turnAngle(net, i, x)), hit = new Map();
  for (let l = 0; l < n; l++) for (const t of tl[(net.sg || 1) > 0 ? n - 1 - l : l]) {   // OSM lists left -> right; lane 0 = curb
    const want = TURN_ANG[t];
    if (want === undefined) continue;
    let bx = -1, bd = Infinity;
    ang.forEach((a, k) => {
      if (want === 0 ? Math.abs(a) >= 1.22 : want > 0 ? a <= 0.2 : a >= -0.2) return;
      if (Math.abs(a - want) < bd) { bd = Math.abs(a - want); bx = k; }
    });
    if (bx < 0) continue;
    const r = hit.get(outs[bx]);
    hit.set(outs[bx], r ? [Math.min(r[0], l), Math.max(r[1], l)] : [l, l]);
  }
  if (!hit.size) return null;
  const res = new Map(), thr = outs[ang.reduce((b, a, k) => (Math.abs(a) < Math.abs(ang[b]) ? k : b), 0)];
  for (const [x, [lo, hi]] of hit) {
    // land curb-aligned, except a turn across traffic, which lands in the far road's inner lane
    const across = !(x === thr && Math.abs(turnAngle(net, i, x)) < 1.22) && (net.sg || 1) * turnAngle(net, i, x) > 0;
    res.set(x, [lo, hi, across ? nlOf(net, x) - 1 - hi : -lo]);
  }
  return res;
}
const WEAVE_LEN = 120;   // m, merge->split piece shorter than this is a free weave
// does edge i end a short weave: a merge within WEAVE_LEN behind it, across plain one-in-one-out nodes (OSM often
// splits the piece where a lane is added)
function weaveBack(net, i) {
  let len = net.edges[i].len, n = net.edges[i].from;
  while (len < WEAVE_LEN) {
    if (net.flow?.[n] === 'merge') return true;
    const ins = net.ins[n];
    if (!ins || ins.length !== 1 || net.outs[n].length !== 1 || net.junctions.has(n)) return false;
    len += net.edges[ins[0]].len; n = net.edges[ins[0]].from;
  }
  return false;
}
const FORK_ANG = 0.6;
function sideOf(net, node, h, eid, out) {   // + = left of heading h, for a point ~40 m along edge eid from the node
  const e = net.edges[eid], q = edgePoint(e, out ? Math.min(40, e.len) : Math.max(0, e.len - 40)), N0 = net.nodes[node];
  return Math.cos(h) * (q.y - N0.y) - Math.sin(h) * (q.x - N0.x);
}
// branches ordered right -> left; n = lanes of the single road; mainIx = branch lined up with it.
// -> per branch [start, width]: its lanes sit at positions start..start+width-1 counted in the single road's lanes
//    (may run past either side: those lanes don't exist there and the edge lane is shared)
function sideBySide(ws, n, k) {
  const st = new Array(ws.length);
  st[k] = Math.max(0, Math.min(ws.slice(0, k).reduce((a, b) => a + b, 0), n - ws[k]));
  for (let j = k - 1, pos = st[k]; j >= 0; j--) { pos -= ws[j]; st[j] = pos; }
  for (let j = k + 1, pos = st[k] + ws[k]; j < ws.length; j++) { st[j] = pos; pos += ws[j]; }
  return st;
}
function mainOf(net, list, n, ang) {
  let k = 0, best = Infinity;
  list.forEach((x, j) => { const sc = Math.abs(nlOf(net, x) - n) * 10 + Math.abs(ang(x)); if (sc < best) { best = sc; k = j; } });
  return k;
}
function laneRule(net, i, o) {
  const n = nlOf(net, i), m = nlOf(net, o), node = net.edges[i].to, back = net.edges[i].from;
  const outs = net.outs[node].filter((x) => net.edges[x].to !== back || net.outs[node].length === 1);
  // fork: in-lane l -> out-lane l - start
  if (outs.length > 1 && outs.every((x) => Math.abs(turnAngle(net, i, x)) < FORK_ANG)) {
    const h = edgeDir(net.edges[i], true) + Math.PI, sg = net.sg || 1, ord = outs.slice().sort((a, b) => sg * (sideOf(net, node, h, a, true) - sideOf(net, node, h, b, true)));   // curb side first
    const j = ord.indexOf(o);
    if (j < 0) return [0, Math.min(n, m) - 1, 0];   // U-turn back
    const st = sideBySide(ord.map((x) => nlOf(net, x)), n, mainOf(net, ord, n, (x) => turnAngle(net, i, x)))[j];
    const lo = nClamp(st, 0, n - 1), hi = nClamp(st + m - 1, 0, n - 1);
    return [lo, Math.max(lo, hi), -st];
  }
  // merge: in-lane l -> out-lane l + start
  const ins = net.ins[node].filter((x) => net.edges[x].from !== net.edges[o].to);
  if (outs.length === 1 && ins.length > 1 && ins.every((x) => net.outs[node].filter((y) => net.edges[y].to !== net.edges[x].from).length === 1)) {
    const h = edgeDir(net.edges[o], false), sg = net.sg || 1, ord = ins.slice().sort((a, b) => sg * (sideOf(net, node, h, a, false) - sideOf(net, node, h, b, false)));
    const j = ord.indexOf(i);
    if (j >= 0) {
      const st = sideBySide(ord.map((x) => nlOf(net, x)), m, mainOf(net, ord, m, (x) => turnAngle(net, x, o)))[j];
      const lo = nClamp(-st, 0, n - 1), hi = nClamp(m - 1 - st, 0, n - 1);   // lanes that land on the road (else share the edge lane)
      return [Math.min(lo, hi), Math.max(lo, hi), st];
    }
  }
  if (n === 1) return [0, 0, 0];
  let thr = null, best = Infinity;
  for (const x of outs) { const a = Math.abs(turnAngle(net, i, x)); if (a < best) { best = a; thr = x; } }
  if (!net.junctions.has(node) || outs.length < 2 || (o === thr && best < 1.22)) return [0, Math.min(n, m) - 1, 0];
  // the turn across oncoming traffic (left here, right in left-hand countries) goes from the inner lane
  return (net.sg || 1) * (turnAngle(net, i, o) - (best < 1.22 ? turnAngle(net, i, thr) : 0)) > 0 ? [n - 1, n - 1, m - 1 - (n - 1)] : [0, 0, 0];
}
// lateral offset (m, + = right of the road's drawn line) of a lane's center, for drawing. Two-way OSM roads are drawn
// on the center line, so their lanes sit right of it; one-way roads are drawn down the middle.
const LANE_WIDTH = 3.3;
function laneOffset(net, eid, lane) {
  const n = nlOf(net, eid), two = /[fr]$/.test(eid) && net.edges[eid.slice(0, -1) + (eid.endsWith('f') ? 'r' : 'f')];
  return (net.sg || 1) * (two ? (n - lane - 0.5) * LANE_WIDTH : ((n - 1) / 2 - lane) * LANE_WIDTH);   // left-hand: mirrored
}
function laneAt(net, eid, off) {   // inverse of laneOffset: nearest lane to a lateral offset
  const n = nlOf(net, eid), two = /[fr]$/.test(eid) && net.edges[eid.slice(0, -1) + (eid.endsWith('f') ? 'r' : 'f')];
  off *= net.sg || 1;
  const l = Math.round(two ? n - 0.5 - off / LANE_WIDTH : (n - 1) / 2 - off / LANE_WIDTH);
  return nClamp(l, 0, n - 1);
}

// ---------- test networks ----------
function ringBase(L) {
  const R = L / (2 * Math.PI), pts = [];
  for (let i = 0; i <= 720; i++) { const t = (i / 720) * 2 * Math.PI; pts.push([R * Math.cos(t), R * Math.sin(t)]); }
  // close exactly so the edge length is the polygon's; scale to hit L
  const raw = pts.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]), 0);
  return { nodes: { n0: { x: R, y: 0 } }, edges: [{ id: 'ring', from: 'n0', to: 'n0', pts: pts.map(([x, y]) => [x * L / raw, y * L / raw]) }] };
}

// Figure-8 (lemniscate) that crosses itself once. Base map: pass 1 is a bridge (level 1) over pass 2;
// the two passes have separate middle nodes m1/m2 at the same spot -> no junction. FIG8_NO_BRIDGE edits join them.
function fig8Base(A = 100) {
  const P = (t) => { const d = 1 + Math.sin(t) ** 2; return [A * Math.cos(t) / d, A * Math.sin(t) * Math.cos(t) / d]; };
  const seg = (t0, t1) => { const n = Math.max(2, Math.ceil(Math.abs(t1 - t0) / 0.01)), out = []; for (let i = 0; i <= n; i++) out.push(P(t0 + ((t1 - t0) * i) / n)); return out; };
  const h = Math.PI / 2, d = 0.15;   // ~15 m either side of the crossing
  const node = (t) => { const [x, y] = P(t); return { x, y }; };
  return {
    nodes: { n1a: node(h - d), m1: node(h), n1b: node(h + d), n2a: node(3 * h - d), m2: node(3 * h), n2b: node(3 * h + d) },
    edges: [
      { id: 'p1a', from: 'n1a', to: 'm1', pts: seg(h - d, h), level: 1 },
      { id: 'p1b', from: 'm1', to: 'n1b', pts: seg(h, h + d), level: 1 },
      { id: 'lobeL', from: 'n1b', to: 'n2a', pts: seg(h + d, 3 * h - d) },
      { id: 'p2a', from: 'n2a', to: 'm2', pts: seg(3 * h - d, 3 * h) },
      { id: 'p2b', from: 'm2', to: 'n2b', pts: seg(3 * h, 3 * h + d) },
      { id: 'lobeR', from: 'n2b', to: 'n1a', pts: seg(3 * h + d, 5 * h - d) },
    ],
  };
}
const FIG8_ROUTE = ['p1a', 'p1b', 'lobeL', 'p2a', 'p2b', 'lobeR'];
const FIG8_NO_BRIDGE = [
  { op: 'set', edge: 'p1a', key: 'level', value: 0 },
  { op: 'set', edge: 'p1b', key: 'level', value: 0 },
  { op: 'join', keep: 'm2', drop: 'm1' },
];

// ---------- simulation ----------
function createNetSim(net, params = {}) {
  const p = { ...NDEF, ...params };
  return { net, p, t: 0, k: 0, nextId: 0, cars: [], on: {}, collisions: 0, boxConflicts: 0,
    blame: {}, lost: 0, waits: 0, occ: {}, done: 0, tripSum: 0, redRuns: 0, spawnAcc: 0, laneChanges: 0, wrongLane: 0 };
}

// Each car has its own random stream, so adding/removing a car elsewhere never changes this driver.
function addCar(S, route, ri, s, v = 0, loop = true) {
  const r = nRng((S.p.seed * 1000003 + S.nextId * 7919) >>> 0);
  const c = { id: S.nextId++, route, ri, loop, s, v, acc: 0, len: S.p.len, odo: 0, r, z: [], lane: 0, lcT: -99,
    ho: new Float64Array(NH), hv: new Float64Array(NH), root: 'none', at: null, claim: null, brakeUntil: -1, born: S.t };
  for (let j = 0; j < 6; j++) c.z.push(nGauss(r));
  c.hv.fill(v);
  S.cars.push(c);
  return c;
}

// n cars spread evenly along a looping route, skipping junction boxes so nobody starts inside one
function placeEven(S, route, n) {
  const net = S.net, spans = [], clear = (n) => boxOf(S, n) / 2 + S.p.len;   // usable [ri, from, to] stretches
  route.forEach((id, ri) => {
    const e = net.edges[id];
    const a = net.junctions.has(e.from) ? clear(e.from) : 0, b = net.junctions.has(e.to) ? e.len - clear(e.to) : e.len;
    if (b > a) spans.push([ri, a, b]);
  });
  const total = spans.reduce((s, x) => s + x[2] - x[1], 0);
  for (let i = 0; i < n; i++) {
    let d = ((n - 1 - i) * total) / n, k = 0;
    while (d >= spans[k][2] - spans[k][1]) { d -= spans[k][2] - spans[k][1]; k++; }
    addCar(S, route, spans[k][0], spans[k][1] + d);
  }
  sortEdges(S);
}

const edgeOf = (c) => c.route[c.ri % c.route.length];
const nextEdge = (c, j) => (c.loop || c.ri + j < c.route.length ? c.route[(c.ri + j) % c.route.length] : null);

function nDrv(S, c) {
  const p = S.p, m = (j) => nClamp(1 + p.spread * c.z[j], 0.5, 1.5), e = S.net.edges[edgeOf(c)];
  let vm = e.vmax || p.vmax;
  const nx = nextEdge(c, 1), ne = nx && S.net.edges[nx];
  // slow down before a lower limit - but not on the freeway before an exit: drivers leave at speed and slow on the
  // ramp (pre-slowing in the through lane made a slowdown at every exit)
  if (ne && ne.vmax && ne.vmax < vm && e.len - c.s < 60 && S.net.flow?.[e.to] !== 'fork') vm = ne.vmax;
  // desired speed vs the posted limit, by road class (US field data, incl. this repo's VDOT detectors: freeway free
  // flow median ~69-70 mph on 55-65 mph roads, 85th ~78; urban arterials ~limit +2-5 mph). The old v0 = limit x
  // (1 +- 15%) had free-flow freeway traffic ~10 mph slower than real, with a too-wide spread
  const fwy = e.cls === 'motorway' || e.cls === 'trunk', art = e.cls === 'primary' || e.cls === 'secondary';
  const f0 = fwy ? nClamp(1.10 + 0.10 * c.z[0], 0.85, 1.35) : m(0) * (art ? 1.04 : 1);
  return { v0: vm * f0, T: p.T * m(1), s0: p.s0 * m(2), a: p.a * m(3), b: p.b * m(4),
    tau: nClamp(p.tau * m(5), 0, N_TAU_MAX) };
}

// weave (see stepNet): move a car that joined at a merge (or taper), while still on that road, into the lane its exit needs, lane by lane,
// only into a clear gap - no car in that lane within a safe headway either side, counting cars about to cross in
function weaveLane(S, c) {
  const net = S.net, eid = edgeOf(c), E = laneEnd(S, c, c.lane, 250);
  if (!E || net.flow?.[E.node] !== 'fork') return;
  // not once at the junction box (its right-of-way was claimed from the lane I'm in)
  if (net.edges[eid].len - c.s < boxOf(S, net.edges[eid].to) / 2 + 2 || c.claim?.inside) return;
  const clear = (l) => {
    // same headways a lane change accepts (a weave is a run of lane changes squeezed into the merge), plus room to
    // match speed with whoever is ahead in that lane - also past the end of this short road
    const ok = (L, g) => g > 1 + 0.3 * c.v + 1.5 * Math.max(0, c.v - L.v);
    for (const T of S.on[laneKey(eid, l)] || []) if (!(T.s > c.s ? ok(T, T.s - T.len - c.s) : c.s - c.len - T.s > 1 + T.v * LC_GAP_T)) return false;
    const A = aheadInLane(S, c, l, net.edges[eid].len - c.s);
    if (A && !ok(A.L, A.gap)) return false;
    const B = behindInLane(S, eid, l, c.s - c.len);
    return !B || B.gap > 1 + B.F.v * LC_GAP_T;
  };
  const dir = E.l < E.lo ? 1 : -1, n = nlOf(net, eid);
  let l = c.lane;
  while (l + dir >= 0 && l + dir < n && clear(l + dir)) { l += dir; if (!laneEnd(S, c, l, 250)) break; }
  if (l === c.lane) return;
  const a = S.on[laneKey(eid, c.lane)];
  a.splice(c.idx, 1); a.forEach((x, i) => (x.idx = i));
  c.lane = l;
  const b = (S.on[laneKey(eid, l)] ||= []);
  let i = 0; while (i < b.length && b[i].s > c.s) i++;
  b.splice(i, 0, c); b.forEach((x, k) => (x.idx = k));
}

function sortEdges(S) {
  S.on = {};
  for (const c of S.cars) (S.on[laneKey(edgeOf(c), c.lane)] ||= []).push(c);
  for (const id in S.on) S.on[id].sort((x, y) => y.s - x.s);   // index 0 = front
  for (const id in S.on) S.on[id].forEach((c, i) => (c.idx = i));
}

// ---------- crashes (opt-in: p.crashes; the live map turns them on) ----------
// Real crashes at real rates, not engine overlaps (those are bugs, counted in S.collisions).
// Rate: ~14.2M US crashes in 2019 incl. unreported (NHTSA, Blincoe et al. 2023) over ~5.2T vehicle-km = ~2.7 per
// million veh-km. Split by road type with FHWA's ratios (interstates ~half the average): freeway 1.3, other 3.0.
// shortcut: uniform per km within a road type; real crashes cluster at merges, weaves and stop-and-go fronts.
const CRASH_FWY = 1.3e-6, CRASH_OTHER = 3.0e-6;   // crashes per vehicle-metre is these / 1000
const crashRate = (e) => (e.cls === 'motorway' || e.cls === 'trunk' ? CRASH_FWY : CRASH_OTHER) / 1000;
// Severity (estimate from NHTSA's mix: ~half of crashes go unreported and are mostly minor):
//   shoulder 75% - cars pull off; passing drivers rubberneck (slow to 60% past the spot) for 10-20 min
//   lane     22% - wrecks stay where they hit, blocking their lane(s), 20-45 min, plus rubbernecking
//   closure   3% - every lane blocked, 60-120 min
function stageCrash(S, c) {
  const net = S.net, eid = edgeOf(c), e = net.edges[eid], nl = e.nl || 1, r = S.crashRng;
  const box = (n) => (net.junctions.has(n) ? boxOf(S, n) / 2 + 2 : 0);
  if (c.ext || c.blk || c.s - c.len < box(e.from) || e.len - c.s < box(e.to)) return false;   // not inside a junction box
  const u = r(), kind = S.p.crashKind || (u < 0.75 ? 'shoulder' : u < 0.97 ? 'lane' : 'closure');
  const mins = (a, b) => 60 * (a + (b - a) * r());
  const until = S.t + (kind === 'shoulder' ? mins(10, 20) : kind === 'lane' ? mins(20, 45) : mins(60, 120));
  // rear-end (the most common crash): close behind its leader, both are in it
  const LD = netLeaderOf(S, c);
  const cars = [c];
  if (LD && !LD.L.ext && edgeOf(LD.L) === eid && LD.gap < 2 + 1.5 * c.v) cars.push(LD.L);
  const front = Math.max(...cars.map((x) => x.s)), back = Math.min(...cars.map((x) => x.s - x.len));
  if (kind === 'closure') {   // other lanes: a car alongside is caught up in it, else the lane is coned off
    for (let l = 0; l < nl; l++) {
      if (cars.some((x) => x.lane === l)) continue;
      const hit = (S.on[laneKey(eid, l)] || []).find((x) => !x.ext && x.s > back - 3 && x.s - x.len < front + 3);
      if (hit) cars.push(hit);
      else { const b = addCar(S, [eid], 0, front, 0, false); b.lane = l; b.len = Math.max(6, front - back); cars.push(b); }
    }
  }
  const inc = { t: S.t, kind, edge: eid, s: front, cars: cars.map((x) => x.id), until,
    zone: { edge: eid, s0: back - 150, s1: front + 30, f: 0.6, until } };
  if (kind === 'shoulder') { const off = new Set(cars); S.cars = S.cars.filter((x) => !off.has(x)); }
  else for (const x of cars) { x.blk = x.ext = x.crash = true; x.v = 0; x.acc = 0; x.claim = null; x.clearAt = until; x.hv.fill(0); x.loop = false; }
  (S.incidents ||= []).push(inc);
  (S.zones ||= []).push(inc.zone);
  sortEdges(S);
  return true;
}
// each moving car may crash this step with probability rate x distance driven; wrecks are towed and zones lifted on time
function stepCrashes(S) {
  const r = (S.crashRng ||= nRng(((S.p.crashSeed ?? S.p.seed) * 2654435761 + 97) >>> 0)), dt = S.p.dt;
  for (const c of S.cars) {
    if (c.ext || c.v < 1) continue;
    if (r() < (S.p.crashMult || 1) * crashRate(S.net.edges[edgeOf(c)]) * c.v * dt && stageCrash(S, c)) break;   // one per step is plenty
  }
  if (S.cars.some((c) => c.crash && c.clearAt <= S.t)) { S.cars = S.cars.filter((c) => !(c.crash && c.clearAt <= S.t)); sortEdges(S); }
  if (S.zones && S.zones.length) S.zones = S.zones.filter((z) => z.until > S.t);
}
// rubbernecking: desired-speed factor for a car passing an incident (1 = none)
function zoneF(S, c) {
  let f = 1;
  for (const z of S.zones) if (z.edge === edgeOf(c) && c.s > z.s0 && c.s - c.len < z.s1) f = Math.min(f, z.f);
  return f;
}

// car ahead along my route (through nodes) in my lane, bumper-to-bumper gap now
function netLeaderOf(S, c) {
  if (c.idx > 0) { const L = S.on[laneKey(edgeOf(c), c.lane)][c.idx - 1]; return { L, gap: L.s - L.len - c.s }; }
  return aheadInLane(S, c, c.lane, S.net.edges[edgeOf(c)].len - c.s);
}
// first car past the end of my current edge, if I were in lane l of it; dist = my front bumper to the edge end
function aheadInLane(S, c, l, dist) {
  for (let j = 1, pe = edgeOf(c); dist < LOOK; j++) {
    const e = nextEdge(c, j);
    if (!e) return null;
    const [lo, hi] = laneRange(S.net, pe, e);
    if (l < lo || l > hi) return null;   // my lane ends here (I stop for it); cars beyond are beside me, not ahead
    l = landLane(S, c, l, pe, e, j); pe = e;
    const a = S.on[laneKey(e, l)];
    if (a && a.length) { const L = a[a.length - 1]; return L === c ? null : { L, gap: dist + L.s - L.len }; }
    dist += S.net.edges[e].len;
  }
  return null;
}
// nearest car on the roads feeding edge eid that will come out in lane l; gap = from its front bumper to `rear` (m on
// eid). Looks back up to LOOK_BACK through as many road pieces as that takes: OSM splits a freeway into pieces as short
// as ~10 m, and a fast car two pieces back was invisible to a lane change (it cut in, the car couldn't stop).
const LOOK_BACK = 160;
function behindInLane(S, eid, l, rear, path = [eid]) {
  const net = S.net;
  let best = null;
  for (const i of net.ins[net.edges[eid].from]) {
    if (path.includes(i)) continue;
    const li = net.edges[i].len;
    for (let k = 0; k < nlOf(net, i); k++) {
      if (laneTo(net, k, i, eid) !== l) continue;
      const a = S.on[laneKey(i, k)] || [];
      // the frontmost car in that lane that is headed down this same chain of pieces
      const F = a.find((q) => path.every((id, j) => nextEdge(q, j + 1) === id));
      let got = F ? { F, gap: rear + li - F.s } : null;
      // nobody in that piece (or nobody coming my way): keep looking further back
      if (!got && rear + li < LOOK_BACK) got = behindInLane(S, i, k, rear + li, [i, ...path]);
      if (got && (!best || got.gap < best.gap)) best = got;
    }
  }
  return best;
}
// lane for a car that appears mid-trip (map entry / inside spawn): one that can make its route for the next 1.2 km,
// like a real driver who has been on the road a while. Random lanes put exiting cars 300 m before their exit three
// lanes over - a car that hasn't existed yet can't have moved over. c needs only {route, ri, s}.
function pickLane(S, c, nl, r) {
  if (nl < 2) return 0;
  const ok = [];
  let best = 0, bd = -1;
  for (let l = 0; l < nl; l++) {
    const E = laneEnd(S, c, l, 1200);
    if (!E) ok.push(l); else if (E.dist > bd) { bd = E.dist; best = l; }
  }
  return ok.length ? ok[Math.min(ok.length - 1, Math.floor(r * ok.length))] : best;
}

// nearest point ahead (within range) where my lane l can't make my next movement: {dist, node, lo, hi, l} or null.
// lo..hi = the lanes that can, l = where my lane would be by then
function laneEnd(S, c, l, range) {
  const net = S.net;
  let e = edgeOf(c), dist = net.edges[e].len - c.s;
  for (let j = 1; dist < range; j++) {
    const nx = nextEdge(c, j);
    if (!nx) return null;
    const [lo, hi] = laneRange(net, e, nx);
    if (l < lo || l > hi) return { dist, node: net.edges[e].to, lo, hi, l };
    l = taperLane(S, c, l, e, nx, j); e = nx; dist += net.edges[e].len;
  }
  return null;
}
// lane a car lands in turning/crossing from e onto nx (nx = route step j). Normally laneTo (curb-aligned / the paint),
// but onto a SHORT link to another junction a driver picks the lane the next movement needs while turning: Gosnell Rd
// in Tysons has two signals 54 m apart, and cars landing in the lane matching the one they turned from sat at the
// front of the wrong lane (no room to change in a stopped 7-car queue) blocking it ~20 s each until they rerouted.
// Claims (junctionAhead), box occupancy and the leader look-ahead all use this, so boxClash/exitRoom see the real lane.
const SHORT_LINK = 150;
function landLane(S, c, l, e, nx, j) {
  const net = S.net, l2 = laneTo(net, l, e, nx), E = net.edges[nx], node = net.edges[e].to;
  if (!net.junctions.has(node) || net.flow?.[node] || E.len > SHORT_LINK || !net.junctions.has(E.to)) return l2;
  // only a real turn: through traffic keeps its lane (sweeping a through car three lanes over in the box hit the car
  // beside it - Leesburg Pike's 84 m pieces between side streets)
  if (Math.abs(turnAngle(net, e, nx)) < 0.6) return l2;
  const n2 = nextEdge(c, j + 1);
  if (!n2) return l2;
  const [lo, hi] = laneRange(net, nx, n2);
  return nClamp(l2, lo, Math.min(hi, nlOf(net, nx) - 1));
}
// lane l of edge e carried onto nx, counting the drift at a taper (see stepNet): a car in the edge lane where a lane
// opens up will take the new lane if the movement after needs it. Without this, a car lined up for a lane that only
// appears a few metres before its exit counted as "wrong" all the way and missed the exit.
function taperLane(S, c, l, e, nx, j) {
  const net = S.net, l2 = landLane(S, c, l, e, nx, j), nIn = nlOf(net, e), nOut = nlOf(net, nx);
  if (nOut <= nIn || l2 !== nIn - 1 || net.junctions.has(net.edges[e].to)) return l2;
  const n2 = nextEdge(c, j + 1);
  if (!n2) return l2;
  const [lo] = laneRange(net, nx, n2);
  return Math.min(nOut - 1, Math.max(l2, lo));
}

// first junction ahead within the approach zone: {node, dist (front bumper to node), inEdge, outEdge}
function junctionAhead(S, c, skip = 0) {   // skip = how many junctions to look past (1 = the one after next)
  const net = S.net;
  let e = edgeOf(c), dist = net.edges[e].len - c.s, l = c.lane;
  // look ~6 s ahead at speed: a fast car must announce itself before a side road decides it's clear
  // (at 110 km/h a fixed 80 m is 2.5 s - a ramp car merged in front of a car that could no longer stop)
  const range = Math.max(S.p.approach, c.v * 6);
  for (let j = 1; dist < range; j++) {
    const to = net.edges[e].to, nx = nextEdge(c, j);
    if (net.junctions.has(to) && nx && skip-- === 0) return { node: to, dist, inEdge: e, outEdge: nx, inLane: l, outLane: landLane(S, c, l, e, nx, j) };
    if (!nx) return null;
    l = taperLane(S, c, l, e, nx, j); e = nx; dist += net.edges[e].len;
  }
  return null;
}

// may car c enter junction J now? Rules, in order:
//  1. nothing crossing my path is inside the box
//  2. a car that has already committed to a crossing movement keeps its slot
//  3. priority: unsignalized -> bigger road first; then straight/right before left (permissive left yields to
//     oncoming). The lower-priority driver waits for a ~5 s gap; the higher one ignores it until it commits.
//  4. equal priority: first come first served between the FRONT cars of each approach (a car stuck behind the
//     front car can't go anyway, so its claim must not block others)
//  5. room past the box (don't block the box)
// two cars in the box conflict if their paths cross. Merging into the same exit is fine once one of them is past
// the node: the other is simply following it (car-following handles the gap)
// Lanes: two cars heading into DIFFERENT lanes of the same road go side by side (dual turns, a ramp joining the curb
// lane while the mainline keeps the others); two lanes of one approach squeezing into one lane do conflict.
function boxClash(net, node, a, b) {
  if (a.outEdge === b.outEdge) {
    if ((a.outLane || 0) !== (b.outLane || 0) || a.past || b.past) return false;
    return a.inEdge !== b.inEdge || (a.inLane || 0) !== (b.inLane || 0);
  }
  // same approach, different exits: paths cross only if the lanes swap sides (a weave - roads merge and split again
  // within a few metres, see laneRange); a normal exit takes the lanes on its own side, so they never do
  if (a.inEdge === b.inEdge) {
    if (a.past || b.past || a.inLane === b.inLane) return false;
    const pos = (x) => (x.outLane || 0) - (laneRange(net, x.inEdge, x.outEdge)[2] || 0);   // out lane, in in-road lanes
    return (a.inLane - b.inLane) * (pos(a) - pos(b)) < 0;
  }
  return movesConflict(net, node, a.inEdge, a.outEdge, b.inEdge, b.outEdge);
}
function moveLevel(S, node, i, o, signal) {
  const net = S.net, e = net.edges[i];
  const cross = (net.sg || 1) * turnAngle(net, i, o) > 0.5 ? 0 : 1;   // turning across oncoming traffic yields
  // roundabout: traffic already on the ring has priority over everyone entering (UK / everywhere modern)
  const ring = !signal && e.ring ? 1000 : 0;
  return ring + (signal ? 0 : 10 * (e.rank || 1)) + cross;
}
// room for a whole car just past the box on that exit? (don't block the box)
function exitRoom(S, node, outEdge, len, lane = 0) {
  const exit = S.on[laneKey(outEdge, lane)];
  if (!exit || !exit.length) return true;
  const tail = exit[exit.length - 1];
  // a car that is moving off counts where it will be in ~2 s: real drivers follow a moving leader through the
  // junction instead of waiting for a full car length of standing room. The static rule made every car crossing
  // any junction stop and restart behind its leader - ~4.3 s headways, ~840 veh/h/lane through an empty
  // intersection (real saturation flow ~1800-1900). A stopped / crawling exit queue still blocks entry.
  // ...but only as far as it CAN move: a tail rolling up to a stopped queue (a short link between two close
  // signals) stops a few metres on and leaves my back end in the box - two such boxes on Gosnell Rd in Tysons
  // (54 m apart) each held a car blocking the cross street the other one's queue was waiting on, forever
  let ahead = 0;
  if (tail.v > 3) {
    const L = exit[exit.length - 2], E = S.net.edges[outEdge];
    // no car ahead on this road: it can roll at most to the stop line of the junction at the far end
    const end = E.len - (S.net.junctions.has(E.to) ? boxOf(S, E.to) / 2 : 0);
    const free = L ? L.s - L.len - tail.s - 2 + (L.v > 3 ? Math.max(0, Math.min(2 * L.v, end - L.s)) : 0) : end - tail.s;
    ahead = Math.max(0, Math.min(2 * tail.v, free));
  }
  return tail.s - tail.len + ahead >= boxOf(S, node) / 2 + len + 1;
}
function mayEnter(S, c, J) {
  const signal = !!S.net.signals[J.node], mine = moveLevel(S, J.node, J.inEdge, J.outEdge, signal);
  for (const o of S.occ[J.node] || []) if (boxClash(S.net, J.node, J, o)) return false;
  // only the FRONT car of each other approach matters: a car stuck behind it can't enter anyway, and letting
  // a queued car's claim block others deadlocks the junction
  const head = {};
  for (const o of S.claimAt[J.node] || []) {   // cars that claimed this junction (index built in stepNet)
    const k = o.claim;
    // (a car facing yellow/red that hasn't committed is stopping: not coming. Counting a stopping car on the yellow
    // as oncoming kept the waiting left-turner from clearing in the yellow, its only chance against a steady stream)
    if (o === c || !k || k.node !== J.node || (k.inEdge === J.inEdge && (k.inLane || 0) === (J.inLane || 0)) || k.inside || (k.red && !k.go) || (k.wrong && !k.go) ||
      (signal && !k.go && signalState(S, J.node, k.inEdge) === 'Y')) continue;
    const hk = k.inEdge + '~' + (k.inLane || 0);   // front car of each LANE of each approach
    if (!head[hk] || k.dist < head[hk].claim.dist) head[hk] = o;
  }
  for (const id in head) {
    const o = head[id], k = o.claim;
    if (!boxClash(S.net, J.node, J, k)) continue;
    if (k.go) return false;
    // it can't go anyway (its exit is backed up): real drivers stop waiting for a car that isn't coming. Without
    // this a left-turner yielded forever to an oncoming car stuck behind spillback, on a green light with a clear path
    if (!exitRoom(S, J.node, k.outEdge, o.len, k.outLane || 0)) continue;
    let lv = moveLevel(S, J.node, k.inEdge, k.outEdge, signal);
    // a MERGE (same exit, paths don't cross) isn't a stop-sign crossing: you slot in behind it, so a ~2 s gap does,
    // and in crawling traffic it's a zipper (take turns). A 5 s rule here jammed on-ramps behind busy freeways
    const merge = k.outEdge === J.outEdge;
    if (merge && lv > mine && Math.max(o.v, c.v) < 5) lv = mine;
    // impatience: the gap a side-street driver accepts shrinks from 5 s to 3 s over a minute of waiting.
    // A freeway merge at speed (flow node, merger rolling): drivers slot into ~1.2 s gaps and the mainline car
    // lifts off a little; demanding 2 s at 1700 veh/h/lane (mean headway 2.1 s) stopped express-lane mergers dead
    // at the end of a 15 m link on LA 405 (its top two jams)
    const fm = merge && S.net.flow?.[J.node] && c.v > 10;
    const gap = fm ? 1.2 : merge ? 2 : Math.max(3, 5 - (S.t - c.claim.t) / 30);
    if (lv > mine) { if (k.dist < (merge ? 8 : 15) || k.dist / Math.max(o.v, 0.5) < gap) return false; continue; }
    if (lv < mine) continue;
    if (k.t < c.claim.t || (k.t === c.claim.t && o.id < c.id)) return false;
  }
  // don't block the box: need room for my whole car past the box on the exit edge. Not at a freeway merge / split
  // (flow node): there is no box, nothing crosses there, and car-following through the node keeps the spacing. The
  // stop-short-of-the-node rule made every car in a slow queue halt at the gore, wait for a car length of room and
  // pull away again - a merge carried ~1300 veh/h/lane where real ones carry ~1900
  return S.net.flow?.[J.node] ? true : exitRoom(S, J.node, J.outEdge, c.len, J.outLane);
}

// Gridlock ring: every queue waits for the next block to clear and the last waits for the first, so nobody can ever
// move (seen around Fairfax Blvd / US 29 / Blenheim). Real drivers break it by turning somewhere else. A car that
// has waited over a minute ONLY because its exit is full takes another exit that has room (not back where it came
// from) and gets a fresh route from there via S.reroute (set by the map loader). Returns true if it re-planned.
// Same for a car stuck at the stop line in the wrong lane for its turn (couldn't get over): after 20 s it misses the
// turn and goes where its lane may go.
const REROUTE_WAIT = 60, WRONG_LANE_WAIT = 20;
function rerouteIfGridlocked(S, c, J, miss = false) {
  const net = S.net, [lo, hi] = laneRange(net, J.inEdge, J.outEdge), wrong = J.inLane < lo || J.inLane > hi;
  if (!wrong && exitRoom(S, J.node, J.outEdge, c.len, J.outLane)) { c.claim.fullSince = undefined; return false; }
  c.claim.fullSince ??= S.t;
  if (!miss && S.t - c.claim.fullSince < (wrong ? WRONG_LANE_WAIT : REROUTE_WAIT)) return false;
  const back = net.edges[J.inEdge].from, k = c.route.indexOf(J.inEdge, c.ri);
  if (k < 0) return false;
  for (const o of net.outs[J.node]) {
    const [a, b] = laneRange(net, J.inEdge, o);
    if (o === J.outEdge || net.edges[o].to === back || J.inLane < a || J.inLane > b || !exitRoom(S, J.node, o, c.len, laneTo(net, J.inLane, J.inEdge, o))) continue;
    const tail = S.reroute(o, c.r, c);
    if (!tail) continue;
    c.route = c.route.slice(0, k + 1).concat(tail);
    c.claim = null; S.reroutes = (S.reroutes || 0) + 1;
    return true;
  }
  c.claim.fullSince = S.t;   // nowhere better right now: wait another minute before looking again
  // safety net for a lane that leads nowhere it can use (no movement at all, or none it can re-plan from): after a
  // minute of that a real driver forces the turn from the lane he's in. Logged per lane (S.deadLanes) so the cause
  // gets found - laneRange's own fill should keep this at 0
  if (wrong && S.t - (c.claim.wrongSince ??= S.t - WRONG_LANE_WAIT) >= DEAD_LANE_WAIT) {
    c.claim.forced = true;
    const key = J.inEdge + '~' + J.inLane;
    const d = ((S.deadLanes ||= {})[key] ||= { node: J.node, inEdge: J.inEdge, lane: J.inLane, cars: 0 });
    d.cars++;
  }
  return false;
}
const DEAD_LANE_WAIT = 60;

// camera car, or handed off by the camera under 5 s ago (twin.js)
const camFresh = (S, c) => !!c.ext || (c.freedAt !== undefined && S.t - c.freedAt < 5);
function stepNet(S) {
  const p = S.p, dt = p.dt, net = S.net;
  const roots = [];
  actuate(S);
  // junction -> cars holding a claim on it; a claim made this step is appended, a stale entry fails k.node below
  S.claimAt = {};
  const index = (c) => (S.claimAt[c.claim.node] ||= []).push(c);
  for (const c of S.cars) if (c.claim) index(c);
  for (const c of S.cars) {
    // c.ext = a real car tracked on a camera (twin.js): position/speed come from the video, not from a driver model
    // c.blk = a closed lane (livesensors.js): a parked object, claims nothing
    if (c.blk) { c.acc = 0; c.v = 0; roots.push([c, c.crash ? 'crash' : 'none', c.crash ? edgeOf(c) : null]); continue; }
    if (c.ext) {   // it still announces where it's going, so simulated cars yield to it at the junction ahead
      const J = junctionAhead(S, c);
      if (J) { const was = c.claim?.node; c.claim = { node: J.node, inEdge: J.inEdge, outEdge: J.outEdge, inLane: J.inLane, outLane: J.outLane, t: S.t, go: true, inside: was === J.node && c.claim.inside, dist: J.dist }; if (was !== J.node) index(c); }
      c.acc = 0; roots.push([c, 'none', null]); continue;
    }
    const d = nDrv(S, c), v0n = d.v0;
    const rn = S.zones && S.zones.length ? zoneF(S, c) : 1;   // rubbernecking past a crash
    if (rn < 1) d.v0 *= rn;
    // pulling in to park (trips.js): slow to ~4 m/s for the driveway over the last stretch
    if (c.park != null && c.ri === c.route.length - 1) d.v0 = Math.min(d.v0, Math.max(4, 0.35 * (c.park - c.s)));
    const lag = Math.min(Math.round(d.tau / dt), NH - 1, S.k), h = (S.k - lag) % NH;
    const myMoved = c.odo - c.ho[h], ov = c.hv[h];   // driver acts on what it saw tau ago
    let acc = d.a * (1 - Math.min(Math.pow(ov / d.v0, 4), 1 + d.b / d.a)), why = 'free', lead = null, at = null;

    const LD = netLeaderOf(S, c);
    if (LD) {
      const L = LD.L, gapSeen = LD.gap - (L.odo - L.ho[h]) + myMoved;
      let a1 = nIdm(ov, ov - L.hv[h], gapSeen, d.v0, d.T, d.s0, d.a, d.b);
      if (LD.gap < d.s0) a1 = Math.min(a1, nIdm(c.v, c.v - L.v, LD.gap, d.v0, d.T, d.s0, d.a, d.b));
      if (c.v > L.v) {   // looming reflex, no delay (see engine-implementation.md)
        const need = (c.v * c.v - L.v * L.v) / (2 * Math.max(LD.gap - 0.5, 0.05));
        if (need > d.b) a1 = Math.min(a1, -need);
      }
      if (a1 < acc) { acc = a1; why = 'leader'; lead = L; }
    }
    // cooperative merging: a car next to me signalling that it must get into my lane (exit / lane drop ahead) and
    // can't find a gap - I ease off to let it in, braking no harder than comfortable (b). Without this, cars running
    // parallel at the same speed never line up with a gap and missed their exits in dense traffic.
    const Y = c.yieldTo;
    if (Y) {
      if (S.t - c.yieldT > 1 || S.on[laneKey(edgeOf(Y), Y.lane)]?.[Y.idx] !== Y || edgeOf(Y) !== edgeOf(c) || Y.s <= c.s) c.yieldTo = null;
      else {
        // behind its back bumper: follow it as a leader. Still alongside: drop back at comfortable braking, but only
        // while the merger is moving - braking alongside a STOPPED merger just parked both of them
        const g = Y.s - Y.len - c.s;
        const a3 = g >= 1 ? Math.max(-d.b, nIdm(c.v, c.v - Y.v, g, d.v0, d.T, d.s0, d.a, d.b)) : Y.v > 2 && c.v > Y.v - 3 ? -Math.min(d.b, 1.5) : null;
        if (a3 === null) c.yieldTo = null;
        else if (a3 < acc) { acc = a3; why = 'leader'; lead = Y; }
      }
    }
    // the merger itself: blocked by a car alongside in the target lane late in the run-up -> drop back behind it
    if (c.dropT && S.t - c.dropT < 1 && c.v > 3) acc = Math.min(acc, -1);

    const J = junctionAhead(S, c);
    if (J) {
      if (!c.claim || c.claim.node !== J.node) { c.claim = { node: J.node, inEdge: J.inEdge, outEdge: J.outEdge, t: S.t, go: false, inside: false }; index(c); }
      c.claim.dist = J.dist; c.claim.inLane = J.inLane; c.claim.outLane = J.outLane;
      const [llo, lhi] = laneRange(net, J.inEdge, J.outEdge), wrong = !c.claim.forced && (J.inLane < llo || J.inLane > lhi);
      c.claim.wrong = wrong;   // can't go from this lane: holds no right-of-way over anyone
      const bx = boxOf(S, J.node), stopAt = J.dist - bx / 2 - 0.5;   // stop line
      const edge = J.dist - bx / 2, sig = signalState(S, J.node, J.inEdge);
      c.claim.red = sig === 'R';
      // re-checked every step until inside: a box that fills up (spillback) stops anyone who can still stop
      // before the box edge with hard (not emergency) braking
      if (!c.claim.inside) {
        // (+1: a slow car that crept up to 1 m over the line can still stop there, same tolerance as the box check)
        const mustGo = c.v > 0.5 && edge + 1 < (c.v * c.v) / (2 * 6);
        // on red a car may only CONTINUE a commitment it already had; a car that was stopping and creeps over the
        // line must not newly commit (cross traffic already has green)
        if (sig === 'R') {
          // a sneaker that couldn't clear during the yellow still may in the all-red (oncoming has stopped by then)
          const sneak = c.claim.sneak && (c.claim.go || (S.t < c.claim.sneak && !wrong && mayEnter(S, c, J)));   // once rolling it finishes
          c.claim.go = (c.claim.go && mustGo) || !!sneak;
          if (c.claim.go && !sneak && !c.claim.ran) { c.claim.ran = true; S.redRuns++; }
        }
        // shortcut: one comfortable-stop rule for yellow; per-driver yellow aggressiveness comes with driver traits
        // ...except a left-turner already waiting AT the line through the green for a gap in oncoming traffic: a real
        // one has pulled into the box and clears on the yellow / all-red (the 1-2 "sneakers" per cycle every
        // permissive left relies on). Without it a steady opposing stream (35th St onto Key Bridge) starved the
        // bridge's left turn through light after light, and the queue backed up across the river.
        else if (sig === 'Y') {
          if (c.claim.sneak === true) c.claim.sneak = S.t + SIG_Y + SIG_AR;   // clearance window ends with the all-red
          c.claim.go = (c.claim.go && edge < (c.v * c.v) / (2 * 3)) || (!!c.claim.sneak && !wrong && mayEnter(S, c, J));
        }
        else c.claim.go = mustGo || (!wrong && mayEnter(S, c, J));
        if (sig === 'G' && !c.claim.go && !wrong && c.v < 0.5 && edge < 3 && moveLevel(S, J.node, J.inEdge, J.outEdge, true) === 0) c.claim.sneak = true;
      }
      // freeway exit / split (flow fork) reached in the wrong lane: real drivers don't stop on the freeway to wait
      // for a gap - they miss the exit and carry on, re-planning from the road their lane leads to. Decided at the
      // last point they could still stop, so lane changing gets every chance first.
      // (also when already too close to stop: carrying on along its own lane beats cutting across at the gore)
      const missIt = wrong && !c.claim.inside && S.reroute && !c.loop && net.flow?.[J.node] === 'fork' && c.v > 0.5 &&
        stopAt < (c.v * c.v) / (2 * d.b) + 5 && rerouteIfGridlocked(S, c, J, true);
      if (missIt) { S.missedExits = (S.missedExits || 0) + 1; }
      else if (!c.claim.go && S.reroute && !c.loop && c.v < 0.5 && sig !== 'R' && sig !== 'Y' && rerouteIfGridlocked(S, c, J)) {
        acc = Math.min(acc, -2); why = 'junction'; at = J.node;   // hold still; new plan: ask the junction again next step
      } else if (!c.claim.go) {
        const a2 = nIdm(ov, ov, stopAt + myMoved, d.v0, d.T, 0.5, d.a, d.b);
        if (a2 < acc) { acc = a2; why = sig === 'R' || sig === 'Y' ? 'signal' : 'junction'; at = J.node; lead = null; }
        if (c.v < 0.5) S.waits++;
      } else {
        // junctions close together: I can only claim the next one once I'm past this one, so cross this one slow
        // enough to still stop at the next stop line (else a fast car is committed by physics before it may ask)
        const J2 = junctionAhead(S, c, 1);
        if (J2 && J2.node !== J.node) {
          const a3 = nIdm(ov, ov, J2.dist - boxOf(S, J2.node) / 2 - 0.5 + myMoved, d.v0, d.T, 0.5, d.a, d.b);
          if (a3 < acc) { acc = a3; why = 'junction'; at = J2.node; lead = null; }
        }
        // take turns at turning speed (~25 km/h for a gentle turn, ~15 km/h for a right angle)
        const ta = Math.abs(turnAngle(net, J.inEdge, J.outEdge));
        if (ta > 0.5 && !net.flow?.[J.node]) {
          const vt = ta > 1.2 ? 4.5 : 7, need = (c.v * c.v - vt * vt) / (2 * Math.max(edge, 1));
          if (need > 0.3 && -need < acc) { acc = -need; why = 'turn'; lead = null; }
        }
      }
    }

    // my lane ends ahead (a lane drop between junctions) and I haven't merged yet: stop before the end
    if (nlOf(net, edgeOf(c)) > 1) {
      const LE = laneEnd(S, c, c.lane, Math.max(S.p.approach, c.v * 6));
      if (LE && !net.junctions.has(LE.node)) {
        // drivers in an ending lane hold speed and look for a gap; they only slow when the end gets close, with the
        // steady braking that just stops them at it. (Treating the end as a parked car 6 s ahead had IDM brake hard
        // ~100 m out, every car, gap or no gap - a slowdown at every lane drop that real roads don't have.)
        const dd = LE.dist - 1 + myMoved, needB = (ov * ov) / (2 * Math.max(dd - 2, 0.5));
        const a4 = dd < 15 ? nIdm(ov, ov, dd, d.v0, d.T, 0.5, d.a, d.b) : needB > 0.5 * d.b ? -needB : Infinity;
        if (a4 < acc) { acc = a4; why = 'lane'; at = LE.node; lead = null; }
      }
    }

    acc += p.noise * nGauss(c.r);
    if (S.t < c.brakeUntil) acc = Math.min(acc, -3);
    c.acc = nClamp(acc, -N_B_EMERG, d.a * 1.5);

    // blame (11j): lost time = time not spent at desired speed, charged to the root cause
    let root = c.root, rat = c.at;
    if (why === 'junction' || why === 'signal' || why === 'lane') { root = why === 'signal' ? 'red light' : why === 'lane' ? 'lane drop' : 'junction wait'; rat = at; }
    else if (why === 'turn') { root = 'none'; rat = null; }   // slowing to turn is normal driving, not delay
    else if (why === 'leader') {
      if (lead.root === 'none') { root = 'car-following'; rat = edgeOf(c); } else { root = lead.root; rat = lead.at; }
    } else if (c.v > 0.95 * d.v0) { root = rn < 1 ? 'rubbernecking' : 'none'; rat = rn < 1 ? edgeOf(c) : null; }
    roots.push([c, root, rat]);
    const loss = dt * Math.max(0, 1 - c.v / v0n);
    if (loss > 0 && root !== 'none') { const key = `${root} @ ${rat}`; S.blame[key] = (S.blame[key] || 0) + loss; S.lost += loss; }
  }
  for (const [c, root, rat] of roots) { c.root = root; c.at = rat; }   // order-independent

  // integrate + move across nodes
  const gone = [];
  for (const c of S.cars) {
    const v1 = c.v + c.acc * dt;
    const ds = v1 < 0 ? (c.v > 0 ? -(c.v * c.v) / (2 * c.acc) : 0) : c.v * dt + 0.5 * c.acc * dt * dt;
    c.v = Math.max(0, v1); c.s += ds; c.odo += ds;
    if (c.park != null && c.ri === c.route.length - 1 && c.s >= c.park) { gone.push(c); S.done++; S.parked = (S.parked || 0) + 1; S.tripSum += S.t - c.born; continue; }
    while (c.s >= net.edges[edgeOf(c)].len) {
      c.s -= net.edges[edgeOf(c)].len;
      if (!nextEdge(c, 1)) { gone.push(c); S.done++; S.tripSum += S.t - c.born; break; }
      const from = edgeOf(c), to = nextEdge(c, 1), [lo, hi] = laneRange(net, from, to);
      if (c.lane < lo || c.lane > hi) S.wrongLane++;   // made a movement its lane may not (should stay ~0)
      c.ri++;
      if (c.loop && c.ri >= c.route.length) c.ri -= c.route.length;
      c.lane = landLane(S, c, c.lane, from, to, 0);
      // a lane opens up (more lanes out than in, road just continues): the driver drifts into whichever of the
      // lanes it now borders suits the route, as on a real taper, instead of needing a lane change afterwards
      const nIn = nlOf(net, from), nOut = nlOf(net, to);
      if (nOut > nIn && c.lane === nIn - 1 && !net.junctions.has(net.edges[from].to)) {
        const keep = c.lane;
        // room ahead in lane l, also past the end of this road: OSM tapers can be ~7 m long, and the queue on the next
        // piece (its last car's rear still on this one) was missed - the car drifted in and hit it at speed
        const room = (l) => {
          const a = S.on[laneKey(to, l)], T = a && a[a.length - 1];
          if (T && T !== c) return T.s - T.len > c.s + 2 + c.v;
          const A = aheadInLane(S, c, l, net.edges[to].len - c.s);
          return !A || A.gap > 2 + c.v + 1.5 * Math.max(0, c.v - A.L.v);
        };
        for (let l = keep; l < nOut; l++) { if (l > keep && !room(l)) break; c.lane = l; if (!laneEnd(S, c, l, LC_LOOK)) break; c.lane = keep; }
      }
      // weave: OSM often draws an on-ramp merge and the next exit fork only 20-50 m apart on one widened road, where
      // the real painted weave is far longer. A car joining there whose exit is just ahead takes the lane it needs
      // as it joins (gap permitting) - no driver could change two lanes in 25 m, and they used to all miss the exit.
      // Decided below, once every car has moved this step.
      // (same at a taper whose new lane is the one the exit right after needs, when the drift above found no gap)
      if ((nOut > nIn || net.flow?.[net.edges[from].to] === 'merge') && nOut > 1) c.wvE = to;
    }
  }
  if (gone.length) { const g = new Set(gone); S.cars = S.cars.filter((c) => !g.has(c)); }
  sortEdges(S);
  for (const c of S.cars) if (c.wvE && c.wvE === edgeOf(c)) weaveLane(S, c);   // retried every step on that road
  laneChanges(S);

  // non-overlap check: any hit is an engine bug, counted and shown (never silently ok)
  for (const c of S.cars) {
    const LD = netLeaderOf(S, c);
    // a car that just turned in from a side road still has its rear on that road, not on my path
    const fromSide = LD && c.idx === 0 && LD.L.s < LD.L.len && LD.L.route[LD.L.ri - 1] !== edgeOf(c);
    // overlaps involving a camera-tracked car (or one handed off <5 s ago, placed where the camera last saw it) are
    // measurement noise, not an engine bug: same rule as the box check. The overlap is still resolved below.
    const noise = camFresh(S, c) || (LD && camFresh(S, LD.L));
    if (LD && LD.gap < -0.05 && !fromSide && (c.ext || LD.L.ext || noise)) { if (noise && !c.ext && !LD.L.ext && c.idx > 0) { c.s = LD.L.s - LD.L.len - 0.05; c.v = Math.min(c.v, LD.L.v); } }
    else if (LD && LD.gap < -0.05 && !fromSide) {
      S.collisions++;
      S.lastHit = { t: S.t, car: c.id, edge: edgeOf(c), s: c.s, v: c.v, leader: LD.L.id, ledge: edgeOf(LD.L), ls: LD.L.s, gap: LD.gap, idx: c.idx };
      if (c.idx > 0) { c.s = LD.L.s - LD.L.len - 0.05; c.v = Math.min(c.v, LD.L.v); }
    }
  }

  // junction box occupancy; two approaches inside the same box at once = conflict (must stay 0).
  // A stopped nose up to 1 m over the line is not in the box (a hard stop for a red overshoots a little).
  S.occ = {};
  for (const c of S.cars) {
    const e = net.edges[edgeOf(c)], prev = c.ri > 0 || c.loop ? c.route[(c.ri - 1 + c.route.length) % c.route.length] : null;
    if (net.junctions.has(e.to) && e.len - c.s < boxOf(S, e.to) / 2 - 1 && nextEdge(c, 1)) (S.occ[e.to] ||= []).push({ id: c.id, inEdge: edgeOf(c), outEdge: nextEdge(c, 1), inLane: c.lane, outLane: landLane(S, c, c.lane, edgeOf(c), nextEdge(c, 1), 1), ext: camFresh(S, c) });
    else if (net.junctions.has(e.from) && c.s - c.len < boxOf(S, e.from) / 2 && prev) (S.occ[e.from] ||= []).push({ id: c.id, inEdge: prev, outEdge: edgeOf(c), inLane: -1, outLane: c.lane, past: true, ext: camFresh(S, c) });
    if (c.claim) {
      const inBox = (S.occ[c.claim.node] || []).some((o) => o.id === c.id);
      if (inBox) c.claim.inside = true;
      else if (c.claim.inside) c.claim = null;   // left the box
    }
  }
  for (const id in S.occ) {   // two crossing movements inside the same box at once = conflict (must stay 0)
    const L = S.occ[id];
    // a clash involving a camera car (or one just handed off) means reality disagreed with the sim's own traffic:
    // counted separately, it is not an engine fault
    const hit = (a, b) => boxClash(net, id, a, b);
    if (L.some((a, i) => L.some((b, j) => j > i && !a.ext && !b.ext && hit(a, b)))) { S.boxConflicts++; S.lastBox = { node: id, L }; }
    else if (L.some((a, i) => L.some((b, j) => j > i && hit(a, b)))) S.camConflicts = (S.camConflicts || 0) + 1;
  }

  if (p.crashes) stepCrashes(S);
  S.k++; S.t += dt;
  const hi = S.k % NH;
  for (const c of S.cars) { c.ho[hi] = c.odo; c.hv[hi] = c.v; }
}

// ---------- lane changes (MOBIL) ----------
// Run after the move, on the sorted queues, one car at a time (each change updates the queues, so two cars never take
// the same gap). Changes are instant in the engine; the map slides the car over.
//  - mandatory: my lane can't make my next movement (turn / lane drop) within LC_LOOK: move toward lanes that can,
//    accepting harder braking from the new follower the closer the end is; stopped at the line, any gap that fits
//  - discretionary (MOBIL): my gain - politeness x the new follower's loss > threshold, no move into a lane that
//    can't make my route, 4 s between changes
//  - safety for both: nobody (me or my new follower) needs more than bsafe to not hit (kinematic, reaction-free
//    looming reflex handles up to emergency braking, so this can't cause a collision), plus room for the follower's
//    reaction time
const LC_LOOK = 200, LC_POLITE = 0.3, LC_THR = 0.3, LC_GAP_T = 0.5, LC_BIAS = 0.2;
// how far ahead a driver starts moving over for a lane end / exit that is k lanes away. Real drivers start at the
// 1-mile / 1/2-mile signs: ~30 s ahead (800 m at freeway speed) for one lane, ~400 m more per extra lane. The old
// 12 s/lane window left only ~13% of exiting cars in the exit lane at 600 m and packed every move into the last 400 m
const lcWin = (c, k) => Math.min(2000, Math.max(250, Math.max(300, c.v * 32) + 400 * (k - 1)));
function laneChanges(S) {
  const net = S.net;
  for (const c of S.cars) {
    const eid = edgeOf(c), e = net.edges[eid], n = e.nl || 1;
    if (n < 2 || c.ext || (S.k + c.id) % 5) continue;            // looked at every 0.5 s
    // committed to the junction ahead (its go was checked against the lane it's in): stay in lane until through
    if (c.claim && (c.claim.inside || (c.claim.go && c.claim.dist < boxOf(S, c.claim.node) / 2 + 20 + c.v * c.v / 3))) continue;
    const fromBox = net.junctions.has(e.from) ? boxOf(S, e.from) / 2 : 0, toBox = net.junctions.has(e.to) ? boxOf(S, e.to) / 2 : 0;
    if (c.s - c.len < fromBox + 3) continue;   // not while still leaving a box
    // how far ahead a driver starts moving over for an exit / lane drop: ~8 s per lane to cross at speed (a freeway
    // driver three lanes from the exit starts ~800 m out, like the 1/2-mile signs), never under LC_LOOK. A flat 200 m
    // had exiting cars reach the gore in the wrong lane and stop on the freeway to wait for a gap.
    let end = laneEnd(S, c, c.lane, lcWin(c, n - 1));
    if (end && end.dist > lcWin(c, end.l < end.lo ? end.lo - end.l : end.l - end.hi)) end = null;
    // not inside the box ahead; a forced merge may still happen while waiting right at the stop line
    if (e.len - c.s < (toBox ? toBox + (end ? -0.5 : 0.2) : 0.5)) continue;
    // a closed lane (parked blocker) ahead in my lane on this road: go around it in a lane beside, even one that can't
    // make my turn — the lane-end logic brings me back in once I'm past it (real drivers do this; without it the queue
    // behind a closure waited for good when its turn needed the closed lane)
    const LB = netLeaderOf(S, c), blkd = !!(LB && LB.L.blk && edgeOf(LB.L) === eid && LB.gap < 150);
    if (blkd) end = null;
    let tries;
    if (blkd) tries = [c.lane + 1, c.lane - 1];
    else if (end) tries = [c.lane + (end.l < end.lo ? 1 : -1)];
    else if ((S.k + c.id) % 10 === 0 && S.t - c.lcT > 4) tries = [c.lane + 1, c.lane - 1];
    else continue;
    const d = nDrv(S, c), W = end ? lcWin(c, end.l < end.lo ? end.lo - end.l : end.l - end.hi) : LC_LOOK;
    let moved = false, blockF = null, blockL = false, uu = 0;
    for (const tl of tries) {
      if (tl < 0 || tl >= n) continue;
      // never move over for a far lane end into a lane that ends SOONER (an exit right ahead, needing the lane I'm
      // in, followed by a split on the ramp that wants the other side: cars spawned in the exit lane moved away
      // from it to "prepare" for the ramp split and missed the exit itself)
      if (end) { const E2 = laneEnd(S, c, tl, end.dist); if (E2 && E2.dist < end.dist - 1) continue; }
      const arr = S.on[laneKey(eid, tl)] || [];
      let i = 0;
      while (i < arr.length && arr[i].s >= c.s) i++;
      const LD = i > 0 ? { L: arr[i - 1], gap: arr[i - 1].s - arr[i - 1].len - c.s } : aheadInLane(S, c, tl, e.len - c.s);
      const FD = i < arr.length ? { F: arr[i], gap: c.s - c.len - arr[i].s } : behindInLane(S, eid, tl, c.s - c.len);
      if (LD && LD.L === c) continue;
      if (LD && LD.L.blk) continue;   // never move in right behind a closed lane
      // urgency 0..1 as the end nears; stopped at the end, the wait relaxes it further
      const u = end ? nClamp(1 - end.dist / W, 0, 1) : blkd ? nClamp(1 - LB.gap / 150, 0, 1) : 0;
      const bsafe = end || blkd ? 2 + 3 * u + (c.v < 0.5 ? 1 : 0) : 2;
      uu = u;
      const need = (vb, va, g) => (vb > va ? (vb * vb - va * va) / (2 * Math.max(g - 1, 0.05)) : 0);
      if (LD && (LD.gap < 1 || need(c.v, LD.L.v, LD.gap) > bsafe)) { if (LD.gap < 1 && edgeOf(LD.L) === eid) blockL = true; continue; }
      if (FD) {
        if ((FD.F.ext && !FD.F.blk) || FD.gap < 1 + FD.F.v * LC_GAP_T || need(FD.F.v, c.v, FD.gap) > bsafe) { blockF = FD.F; continue; }
        const fd = nDrv(S, FD.F);
        if (nIdm(FD.F.v, FD.F.v - c.v, FD.gap, fd.v0, fd.T, fd.s0, fd.a, fd.b) < -bsafe) { blockF = FD.F; continue; }
      }
      if (!end && !blkd) {   // discretionary: worth it, and not into a lane that can't make my route
        if (laneEnd(S, c, tl, lcWin(c, 2))) continue;
        const accIn = (L) => (L ? nIdm(c.v, c.v - L.L.v, L.gap, d.v0, d.T, d.s0, d.a, d.b) : d.a * (1 - Math.pow(c.v / d.v0, 4)));
        let gain = accIn(LD) - accIn(netLeaderOf(S, c));
        if (FD) {
          const fd = nDrv(S, FD.F), FL = i > 0 ? arr[i - 1] : LD && LD.L;
          const before = FL ? nIdm(FD.F.v, FD.F.v - FL.v, FD.gap + c.len + (LD ? LD.gap : 0), fd.v0, fd.T, fd.s0, fd.a, fd.b) : fd.a;
          const after = nIdm(FD.F.v, FD.F.v - c.v, FD.gap, fd.v0, fd.T, fd.s0, fd.a, fd.b);
          gain -= LC_POLITE * Math.max(0, before - after);
        }
        // keep right (asymmetric MOBIL, Treiber & Kesting): on a freeway a driver drifts back toward the curb when it
        // costs nothing and only moves out for a real gain. Without it every lane carried the same share at the same
        // speed; real US freeways run the median lane fastest and the curb lanes slower and emptier at low flow
        if (e.cls === 'motorway' || e.cls === 'trunk') gain += tl < c.lane ? LC_BIAS : -LC_BIAS;
        if (gain < LC_THR) continue;
      }
      // move between queues
      const old = S.on[laneKey(eid, c.lane)];
      old.splice(c.idx, 1);
      for (let k = c.idx; k < old.length; k++) old[k].idx = k;
      c.lane = tl; c.lcT = S.t; S.laneChanges++;
      const to = (S.on[laneKey(eid, tl)] ||= []);
      to.splice(i, 0, c);
      for (let k = i; k < to.length; k++) to[k].idx = k;
      moved = true;
      break;
    }
    // mandatory change failed: ask the car beside/behind me in the target lane to let me in (all drivers yield, at
    // most comfortable braking), and once the end is close, drop back behind a car that sits alongside me
    if ((end || blkd) && !moved) {
      // (only a car behind me can be asked, so two cars swapping lanes can never wait on each other)
      if (blockF && !blockF.ext && edgeOf(blockF) === eid) { blockF.yieldTo = c; blockF.yieldT = S.t; }
      if (blockL && uu > 0.4) c.dropT = S.t;
    }
  }
}

function netStats(S) {
  let sum = 0, min = Infinity;
  for (const c of S.cars) { sum += c.v; min = Math.min(min, c.v); }
  const n = S.cars.length;
  return { n, mean: n ? sum / n : 0, min: n ? min : 0 };
}

// root causes ranked by vehicle-seconds lost
function topBlame(S, k = 5) {
  return Object.entries(S.blame).sort((a, b) => b[1] - a[1]).slice(0, k)
    .map(([why, s]) => ({ why, secs: s, share: S.lost ? s / S.lost : 0 }));
}

if (typeof module !== 'undefined') module.exports = { netLeaderOf, laneEnd, pickLane, NDEF, lhtAt, buildNet, edgePoint, ringBase, fig8Base, FIG8_ROUTE,
  FIG8_NO_BRIDGE, createNetSim, stageCrash, CRASH_FWY, CRASH_OTHER, addCar, placeEven, stepNet, netStats, topBlame, nRng, sortEdges, netLeaderOf,
  movesConflict, turnAngle, signalState, edgeDir, laneKey, laneRange, laneRule, laneTagged, behindInLane, laneOffset, laneAt, LANE_WIDTH };
