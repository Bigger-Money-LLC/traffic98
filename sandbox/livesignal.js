// Traffic98 live signals: a camera that sees the approaches of a signalised junction reads its light timing.
// Cameras can't see the lights themselves (too small, often out of frame), but they see what the lights do:
// cars waiting at the stop line, then moving off together. So:
// 1. Watch. While live demand samples a camera (livedemand.js), every frame the cars on each approach within ~50 m
//    of a signal's stop line are sorted into moving (> 3 m/s) and stopped (< 1.2 m/s). Kept per junction with the
//    clock time, last 30 min. Wall-clock time, not sim time: the real lights run on the real clock.
// 2. Fit. y = (moving - stopped) / (moving + stopped), sign-flipped for the cross street (its green is the main
//    road's red), folded on every cycle length 40-180 s. The right cycle lines the samples up (green/red stop
//    smearing); its score is the share of y explained by the folded pattern, corrected for what noise alone gives.
//    Multiples of the cycle fit just as well, so the shortest cycle close to the best wins. On that cycle the best
//    on/off square wave gives when the main road's green starts and how long it lasts.
// 3. Apply. The sim's two-phase signal gets that cycle and split, and its offset is re-synced to the clock every
//    second, so the sim's light turns green when the real one does (at 1x speed). Labelled "from camera".
// Limits: two phases only (protected lefts, actuated/varying cycles fit poorly and are then left as estimated);
// needs some traffic on both streets; a signal the user timed by hand is never overwritten.
// Shared by the page and the node test (livesignaltest.js); the page parts only run in the browser.

const SIG = {
  on: true,
  obs: new Map(),   // junction -> [{ t, eid, mov, stp }]
  fits: new Map(),  // junction -> last fit { C, gMain, g0s, score, n, span, cam, tFit }
  cam: new Map(),   // junction -> name of the camera that watched it last
  KEEP: 1800, MIN_SPAN: 360, MIN_N: 80,   // s of history kept; needed before a first fit
  NEAR: 30,         // m before the stop line that count: the front of the queue (cars further back start late)
  V_MOV: 3, V_STP: 1.2,   // m/s
  LAG: 3,           // s from green to the waiting cars visibly moving (start-up)
  Y: 4, AR: 1,      // yellow, all-red: as in net.js (SIG_Y, SIG_AR)
  MIN_SCORE: 0.15,   // fit must explain this much of the swing, else the estimate stays
  epoch: Date.now() / 1000,
  now: null,        // clock (s); the test swaps in its truth sim's time
  lastFit: 0, lastSync: 0,
};
const sigNow = () => (SIG.now ? SIG.now() : Date.now() / 1000 - SIG.epoch);

// approaches a camera stretch list covers: stretch ends at a signal and reaches within 15 m of the stop line
function sigApproaches(net, p, list) {
  const out = [];
  for (const st of list) {
    const e = net.edges[st.e];
    if (!e || !net.signals[e.to] || net.signals[e.to].phaseOf[st.e] === undefined) continue;
    const stop = e.len - (net.nodes[e.to].box || p.box) / 2, lo = Math.max(0, stop - SIG.NEAR);
    if (st.s1 < stop - 15 || st.s0 > lo + 20) continue;   // can't see the stop line or most of the queue area
    out.push({ eid: st.e, j: e.to, lo: Math.max(lo, st.s0), hi: stop + 3 });
  }
  return out;
}
// speeds for this frame's detections from the last frame's: nearest car on the same road that is not ahead
// (same matching livedemand.js always used). cur/prev: [{ e, s }]; sets c.v (m/s) where a match exists.
function sigSpeeds(prev, cur, dt) {
  if (!prev || !(dt > 0) || dt >= 1.5) return;
  for (const c of cur) {
    let ds = null;
    for (const q of prev) if (q.e === c.e) { const d = c.s - q.s; if (d > -1 && d < 45 * dt && (ds === null || Math.abs(d) < Math.abs(ds))) ds = d; }
    if (ds !== null) c.v = Math.max(0, ds) / dt;
  }
}
// one frame: tally moving/stopped per watched approach
function sigFrame(apps, cur, t, cam) {
  for (const a of apps) {
    let mov = 0, stp = 0;
    // only the last 15 m before the stop line counts: there moving = leaving on green, stopped = held by red. Further
    // back a car rolling up to the queue mid-red also moves (an 80 s cycle read as 112 s), and the back of a queue
    // still stands for seconds after green (the green read late and short)
    for (const c of cur) if (c.e === a.eid && c.v !== undefined && c.s >= Math.max(a.lo, a.hi - 15) && c.s <= a.hi) { if (c.v > SIG.V_MOV) mov++; else if (c.v < SIG.V_STP) stp++; }
    if (!mov && !stp) continue;
    let L = SIG.obs.get(a.j);
    if (!L) SIG.obs.set(a.j, L = []);
    L.push({ t, eid: a.eid, mov, stp });
    if (cam) SIG.cam.set(a.j, cam);
  }
}

// fit one junction's samples: phaseOf = the sim signal's approach -> phase (0 = main road)
function sigFit(rows, phaseOf) {
  const R = [];
  for (const r of rows) {
    const ph = phaseOf[r.eid];
    if (ph === undefined) continue;
    const n = r.mov + r.stp, y = ((r.mov - r.stp) / n) * (ph === 0 ? 1 : -1);
    R.push({ t: r.t, y, y0: (r.mov - r.stp) / n, ph, w: Math.min(n, 3) });
  }
  if (R.length < SIG.MIN_N) return null;
  const span = R[R.length - 1].t - R[0].t;
  if (span < SIG.MIN_SPAN) return null;
  let tot = 0, Wt = 0;
  for (const r of R) { tot += r.w * r.y * r.y; Wt += r.w; }
  if (tot <= 0) return null;
  const B = 20, Sb = new Float64Array(B), Wb = new Float64Array(B), Nb = new Float64Array(B);
  const score = (C) => {   // share of the swing the folded pattern explains, minus what noise alone gives
    Sb.fill(0); Wb.fill(0); Nb.fill(0);
    for (const r of R) { const b = Math.floor((((r.t % C) + C) % C) / C * B) % B; Sb[b] += r.w * r.y; Wb[b] += r.w; Nb[b] += r.w * r.w * r.y * r.y; }
    let s = 0;
    for (let b = 0; b < B; b++) if (Wb[b] > 0) s += (Sb[b] * Sb[b] - Nb[b]) / Wb[b];
    return s / tot;
  };
  const cand = [];
  for (let C = 40; C <= 180; C += 0.25) cand.push({ C, s: score(C) });
  const best = cand.reduce((a, b) => (b.s > a.s ? b : a));
  if (best.s < SIG.MIN_SCORE) return { score: best.s, n: R.length, span };
  // a multiple of the real cycle scores as well: if best/k (k = 4..2) scores close to the best, that's the cycle
  let pick = best;
  for (let k = 4; k >= 2 && pick === best; k--) {
    const near = cand.filter((c) => Math.abs(c.C - best.C / k) <= 1.5);
    const top = near.length && near.reduce((a, b) => (b.s > a.s ? b : a));
    if (top && top.s >= 0.85 * best.s) pick = top;
  }
  let C = pick.C, sc = pick.s;   // refine: a 0.25 s error drifts the phase 0.25 s per cycle across the history
  for (let c = pick.C - 0.6; c <= pick.C + 0.6; c += 0.02) { const s = score(c); if (s > sc) { sc = s; C = c; } }
  // fixed-time signals run whole-second cycles: take the nearest whole second unless it clearly fits worse
  // (queues growing or shrinking over the history smear the peak by about a second)
  const Ci = Math.round(C), si = score(Ci);
  if (si >= 0.95 * sc) { C = Ci; sc = si; }
  // on that cycle: timing template fit. For every green start g (main road) and main green length m, 1 s
  // steps: main road's cars move in [g + LAG, g + m + Y + 1), the cross street's in [g + m + Y + AR + LAG,
  // g + C - AR + 1), else they wait. Score = sum of each street's own y (+ inside its window, - outside);
  // recent samples count most (a small cycle error then barely moves where the green is NOW).
  // Each street is taken relative to its own average: a saturated road whose queue never clears shows only a
  // dip in "stopped" during its green, never a majority moving.
  const nB = Math.round(C), S0 = new Float64Array(nB), S1 = new Float64Array(nB), tEnd = R[R.length - 1].t;
  const W0 = new Float64Array(nB), W1 = new Float64Array(nB);
  for (const r of R) {
    const b = Math.floor((((r.t % C) + C) % C) / C * nB) % nB, w = r.w * Math.exp(-(tEnd - r.t) / 300);
    (r.ph === 0 ? S0 : S1)[b] += w * r.y0; (r.ph === 0 ? W0 : W1)[b] += w;
  }
  // two-level step fit per street (best split into a "moving" window and the rest, each at its own level): not
  // relative to the street's average - with the main road red 60% of the cycle the average leans "stopped", the
  // half-moving seconds just after its yellow then counted as green and the fit read 51 s for a 38 s green
  const pre = (S) => { const P = new Float64Array(2 * nB + 1); for (let i = 0; i < 2 * nB; i++) P[i + 1] = P[i] + S[i % nB]; return P; };
  const P0 = pre(S0), P1 = pre(S1), Q0 = pre(W0), Q1 = pre(W1), T0 = P0[nB], T1 = P1[nB], U0 = Q0[nB], U1 = Q1[nB];
  const win = (P, Q, T, U, a, len) => {
    a = ((a % nB) + nB) % nB; len = Math.max(0, Math.min(nB, len));
    const si = P[a + len] - P[a], wi = Q[a + len] - Q[a], so = T - si, wo = U - wi;
    if (wi < 1e-9 || wo < 1e-9) return 0;
    const v = (si * si) / wi + (so * so) / wo - (T * T) / U;   // swing the step explains
    return si / wi >= so / wo ? v : -v;                         // moving inside the window, not outside
  };
  const lag = Math.round(SIG.LAG), Y = SIG.Y, AR = SIG.AR, minG = 8;
  let bg = 0, bm = 0, bv = -Infinity;
  for (let g = 0; g < nB; g++) for (let m = minG; m <= nB - 2 * (Y + AR) - minG; m++) {
    const v = win(P0, Q0, T0, U0, g + lag, m + Y + 1 - lag) + win(P1, Q1, T1, U1, g + m + Y + AR + lag, nB - m - Y - 2 * AR + 1 - lag);
    if (v > bv) { bv = v; bg = g; bm = m; }
  }
  return { C, gMain: bm, g0s: (bg / nB) * C, score: sc, n: R.length, span };
}

// put a fit into the sim's signal (cycle, split); offset is synced separately
function sigApplyFit(sg, f) {
  const green = f.C - 2 * (SIG.Y + SIG.AR);
  const g0 = Math.min(green - 5, Math.max(5, f.gMain));
  sg.cycle = f.C; sg.split = g0 / green; sg.g = [g0, green - g0];
  sg.estimated = false; sg.fromCam = f;
}
// offset: sim phase position (S.t + offset) mod C must equal the real one (clock - g0s) mod C
function sigSync(S, j, f, now) {
  const sg = S.net.signals[j];
  if (!sg || sg.fromCam !== f) return;
  const C = f.C;
  sg.offset = ((((now - f.g0s - S.t) % C) + C) % C);
}

// every few s: refit junctions with new samples, (re)apply, sync offsets. userTimed(j): leave that signal alone.
function sigTick(S, userTimed) {
  if (!SIG.on || !S || !S.net) return;
  const now = sigNow();
  for (const [j, L] of SIG.obs) { while (L.length && L[0].t < now - SIG.KEEP) L.shift(); if (!L.length) SIG.obs.delete(j); }
  if (now - SIG.lastFit >= 30) {
    SIG.lastFit = now;
    for (const [j, L] of SIG.obs) {
      const sg = S.net.signals[j];
      if (!sg || (userTimed && userTimed(j))) continue;
      const f = sigFit(L, sg.phaseOf);
      if (f && f.C) { f.tFit = now; f.cam = SIG.cam.get(j) || ''; SIG.fits.set(j, f); }
      else if (f) { const old = SIG.fits.get(j); if (old) old.weak = f.score; }   // keep the last good one
    }
  }
  for (const [j, f] of SIG.fits) {
    const sg = S.net.signals[j];
    if (!sg || (userTimed && userTimed(j))) continue;
    if (sg.fromCam !== f) sigApplyFit(sg, f);   // also after a rebuild of the net (edits) made new signal objects
    sigSync(S, j, f, now);
  }
}

if (typeof module !== 'undefined') module.exports = { SIG, sigApproaches, sigSpeeds, sigFrame, sigFit, sigApplyFit, sigSync, sigTick, sigNow };
