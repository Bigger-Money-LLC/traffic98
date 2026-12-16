// Traffic98 live sensor fusion: every live feed that says something about the roads in the sim steers the sim,
// next to the cameras (livedemand.js). Loaded after livedemand.js; same "Live traffic" checkbox.
//  1. Road speed sensors (VDOT SmarterRoads detector stations, 1-min samples): each station is put on the sim road
//     it sits on, in its direction of travel, and becomes a watched stretch exactly like a camera's: its
//     density (cars per metre, from flow / speed, or occupancy when crawling) goes into the same steering
//     (area level + per-entry multipliers). Counts from loops/radar are more trustworthy than video counts with a
//     guessed detection rate, so a sensor stretch weighs SENSOR_W x a camera stretch of the same length.
//     Speed is not steered directly: once the density matches, the sim's speed follows from its drivers; the
//     sim-vs-real speed gap is shown (status line) as the check on that.
//  2. Partial lane closures (511 "1 northbound lane is closed", SmarterRoads lane masks): the closed lanes are
//     blocked in the running sim by a parked cone-taper object (BLOCK_LEN m) on the curb-side lanes - the feeds
//     give how many lanes, not which (curb side is an ASSUMPTION). Cars merge around it. No restart.
//  3. Full closures: applied as road edits automatically (same as the Live window's Apply), removed again when the
//     feed stops reporting them. That rebuilds the sim, so only when the set of closed roads changes.
// Polls the same 'live?bbox=' the Live window uses (PC helper, or static.js directly from VDOT on the phone).
// Uses the page's globals: S, A, LIVE, liveReset, liveShow, toXYp, DIRS, laneKey, addCar, sortEdges, snapLive,
// isFull, rebuild, simSpeed, $.
const FUSE = {
  POLL: 60e3, SENSOR_W: 2, HALF: 60, SNAP_D: 35, BLOCK_LEN: 80,
  last: null, lastT: 0, busy: false, S: null, blocks: new Map(), nSens: 0, nLane: 0, nFull: 0, err: '',
};
const fuseWord = (d) => (d ? String(d).toLowerCase().replace(/bound$/, '') : null);
const fuseAng = (a, b) => Math.abs(((a - b + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);

// point + direction word -> { e, s, th } on the nearest sim road heading that way (within SNAP_D), or null.
// route ('I-395S ...', 'VA-110W ...'): only roads whose OSM ref carries that route number - the ramp or the US-1
// next to a freeway sensor is a different road. No matching road nearby -> null (better unused than wrong).
// Direction words are the route's signed direction (I-395 'south' runs SW at the Pentagon): within 90 deg.
const fuseRoute = (s) => { const m = /^(I|US|VA|SR)[- ]?(\d+)/i.exec(String(s || '').trim()); return m ? (m[1].toUpperCase() === 'SR' ? 'VA' : m[1].toUpperCase()) + ' ' + m[2] : null; };
const fuseRefs = (e) => String(e.ref || '').split(/;\s*/).map((x) => fuseRoute(x)).filter(Boolean);
function fuseSnap(net, x, y, dir, route) {
  const want = dir && DIRS[dir] != null ? DIRS[dir] : null;
  let best = null;
  for (const e of net.list) {
    if (route && (/_link$/.test(e.cls || '') || !fuseRefs(e).includes(route))) continue;
    for (let i = 0; i + 1 < e.pts.length; i++) {
      const [ax, ay] = e.pts[i], [bx, by] = e.pts[i + 1], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
      const th = Math.atan2(dy, dx);
      if (want !== null && fuseAng(th, want) >= Math.PI / 2) continue;
      const f = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)), d = Math.hypot(x - ax - f * dx, y - ay - f * dy);
      if (d > FUSE.SNAP_D) continue;
      const sc = d - 4 * Math.min(e.nl || 1, 4);
      if (!best || sc < best.sc) best = { sc, e: e.id, s: e.cum[i] + f * Math.sqrt(L2), th, d };
    }
  }
  return best;
}

// ---------- 1. speed sensors -> watched stretches ----------
function fuseSensors(speeds) {
  if (!S || !LIVE.on) return 0;
  if (LIVE.S !== S) liveReset();
  const now = performance.now() / 1000, hr = new Date().getHours(), used = new Set();
  let n = 0;
  for (const r of speeds || []) {
    if (r.kLane == null || !r.lanes || !r.dir) continue;
    // all detectors read 0 cars / 0% in the daytime on a road in the sim: a dead station, not an empty road
    if (!r.flow && !r.occ && r.speedTop == null && hr >= 6 && hr < 22) continue;
    const key = 'vds:' + r.id;
    let o = LIVE.obs.get(key);
    if (!o) {
      const p = toXYp(r.lon, r.lat), m = fuseSnap(S.net, p.x, p.y, fuseWord(r.dir), fuseRoute(r.name));
      if (!m) continue;
      const e = S.net.edges[m.e], s0 = Math.max(0, m.s - FUSE.HALF), s1 = Math.min(e.len, m.s + FUSE.HALF);
      if (s1 - s0 < 30) continue;
      o = { cam: key, sensor: r.name.trim(), e: m.e, s0, s1, len: s1 - s0, kC: null, vC: null, vR: null, nB: 0, tC: now,
        kS: null, vS: null, tS0: S.t, src: new Map(), wK: FUSE.SENSOR_W, tSens: 0 };
      LIVE.obs.set(key, o);
    }
    used.add(key);
    if (r.t && r.t <= o.tSens) { n++; continue; }   // same 1-min sample as last poll
    const e = S.net.edges[o.e], k = r.kLane * (e.nl || 1), v = r.speedTop != null ? r.speedTop * 0.44704 : null;
    const a = o.kC === null ? 1 : 1 - Math.exp(-60 / LIVE.TAU_CAM);
    o.kC = o.kC === null ? k : o.kC + a * (k - o.kC);
    if (v !== null) o.vC = o.vC === null ? v : o.vC + a * (v - o.vC);
    o.nB++; o.tC = now; o.tSens = r.t || Date.now(); n++;
  }
  for (const k of [...LIVE.obs.keys()]) if (k.startsWith('vds:') && !used.has(k)) LIVE.obs.delete(k);   // station dropped out
  if (n && !LIVE.realTimeSet) {   // live readings only mean something at real time
    LIVE.realTimeSet = true;
    if (simSpeed !== 1) { simSpeed = 1; $('speed').value = '1'; if ($('speed').onchange) $('speed').onchange(); }
  }
  return n;
}

// ---------- 2. partial lane closures -> parked blockers in the closed lanes ----------
function fuseBlockAdd(S, edgeId, sMid, nClosed) {
  const net = S.net, e = net.edges[edgeId], nl = e.nl || 1;
  if (!e || nClosed >= nl) return [];   // every lane: that is a full closure (3.)
  const box = (n) => (net.junctions.has(n) && typeof boxOf === 'function' ? boxOf(S, n) / 2 + 2 : 0);
  const len = Math.min(FUSE.BLOCK_LEN, e.len - box(e.from) - box(e.to) - 10);
  if (len < 20) return [];
  const front = Math.min(e.len - box(e.to) - 5, Math.max(box(e.from) + 5 + len, sMid + len / 2));
  // a car already inside the closed stretch would sit overlapping the blocker forever (and hold its lane shut behind
  // it): it is taken off the road, as if it had got past before the closure was set up
  const inside = S.cars.filter((c) => !c.blk && c.route[c.ri] === edgeId && c.lane < nClosed && c.s > front - len - 2 && c.s - c.len < front + 2);
  if (inside.length) { const g = new Set(inside); S.cars = S.cars.filter((c) => !g.has(c)); }
  const out = [];
  for (let l = 0; l < nClosed; l++) {
    const c = addCar(S, [edgeId], 0, front, 0, false);
    c.ext = true; c.blk = true; c.len = len; c.lane = l; c.hv.fill(0);
    out.push(c);
  }
  sortEdges(S);
  return out;
}
function fuseLanes(events) {
  if (!S || !A) return 0;
  if (FUSE.S !== S) { FUSE.S = S; FUSE.blocks.clear(); }   // new sim: its old blockers went with it
  const want = new Map();
  for (const r of events || []) {
    if (isFull(r) || !r.closedLanes) continue;
    for (const [dir, n] of Object.entries(r.closedLanes)) {
      if (!(n > 0) || DIRS[dir] == null) continue;
      const p = toXYp(r.lon, r.lat), m = fuseSnap(S.net, p.x, p.y, dir);
      if (m) want.set(`${r.id || r.lat + ',' + r.lon}|${dir}`, { m, n });
    }
  }
  const drop = (cs) => { const gone = new Set(cs); S.cars = S.cars.filter((c) => !gone.has(c)); sortEdges(S); };
  for (const [k, cs] of FUSE.blocks) if (!want.has(k)) { drop(cs); FUSE.blocks.delete(k); }
  for (const [k, w] of want) if (!FUSE.blocks.has(k)) FUSE.blocks.set(k, fuseBlockAdd(S, w.m.e, w.m.s, w.n));
  return [...FUSE.blocks.values()].filter((cs) => cs.length).length;
}

// ---------- 3. full closures -> road edits (rebuilds the sim when the set changes) ----------
function fuseFull(events) {
  if (!A || !A.net0 || typeof snapLive !== 'function') return 0;
  const want = new Set();
  for (const r of events || []) if (isFull(r)) for (const id of snapLive(r).edges) want.add(id);
  const auto = A.edits.filter((x) => x.op === 'close' && x.auto), have = new Set(auto.map((x) => x.edge));
  const manual = new Set(A.edits.filter((x) => x.op === 'close' && !x.auto).map((x) => x.edge));
  const add = [...want].filter((id) => !have.has(id) && !manual.has(id)), gone = [...have].filter((id) => !want.has(id));
  if (add.length || gone.length) {
    A.edits = A.edits.filter((x) => !(x.auto && gone.includes(x.edge))).concat(add.map((edge) => ({ op: 'close', edge, live: true, auto: true })));
    rebuild();
  }
  return want.size;
}

async function fusePoll() {
  if (!LIVE.on || FUSE.busy || !S || !A || !A.base || document.hidden || location.protocol === 'file:') return;
  if (Date.now() - FUSE.lastT < FUSE.POLL && FUSE.S === S) return;
  FUSE.busy = true; FUSE.lastT = Date.now();
  try {
    const r = await fetch('live?bbox=' + A.base.bbox.join(','));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    FUSE.last = await r.json(); FUSE.err = '';
  } catch (err) { FUSE.err = String(err.message || err); }
  FUSE.busy = false;
  if (!FUSE.last || !S) return;
  try {
    FUSE.nFull = fuseFull(FUSE.last.events);          // may rebuild: do it first, then put the rest on the new sim
    FUSE.nSens = fuseSensors(FUSE.last.speeds);
    FUSE.nLane = fuseLanes(FUSE.last.events);
  } catch (err) { console.error(err); FUSE.err = String(err.message || err); }
  liveShow();
}
// re-place sensors + blockers right away on a new sim (driving reloads the area every ~minute)
setInterval(() => { if (S && FUSE.last && FUSE.S !== S && LIVE.on) { FUSE.lastT = 0; } fusePoll(); }, 3000);
// switching live off takes the blockers + automatic closures out again
$('liveOn').addEventListener('change', () => {
  if ($('liveOn').checked) { FUSE.lastT = 0; return; }
  if (S) { const all = new Set([...FUSE.blocks.values()].flat()); S.cars = S.cars.filter((c) => !all.has(c)); sortEdges(S); }
  FUSE.blocks.clear();
  if (A && A.edits.some((x) => x.auto)) { A.edits = A.edits.filter((x) => !x.auto); rebuild(); }
});
// status line add-on (livedemand.js liveShow calls it)
function fuseStatus() {
  if (!LIVE.on) return '';
  const sp = [];
  for (const o of LIVE.obs.values()) if (o.vC != null && o.vS != null && o.nB) sp.push(Math.abs(o.vC - o.vS) / 0.44704);
  sp.sort((a, b) => a - b);
  return (FUSE.nSens ? ` ${FUSE.nSens} road sensor${FUSE.nSens > 1 ? 's' : ''} steering.` : '') +
    (sp.length ? ` Speed vs real: typically ${Math.round(sp[sp.length >> 1])} mph off (${sp.length} stretches).` : '') +
    (FUSE.nLane ? ` ${FUSE.nLane} lane closure${FUSE.nLane > 1 ? 's' : ''} in the sim.` : '') +
    (FUSE.nFull ? ` ${FUSE.nFull} road${FUSE.nFull > 1 ? 's' : ''} closed (live).` : '') +
    (FUSE.err ? ` Live feed: ${FUSE.err}.` : '');
}
if (typeof module !== 'undefined') module.exports = { FUSE, fuseSnap, fuseBlockAdd };
