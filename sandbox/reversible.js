// Reversible lanes: which way a reversible facility runs right now.
// osm.js asks revDirFor(run tags, start, end) per reversible OSM run; map.html passes the time and any live status.
//
// I-95 / I-395 Express Lanes (Transurban for VDOT): published "approximate schedule", expresslanes.com/learn-the-lanes
// (checked 2026-12-13), Eastern time:
//   Mon      northbound 0:00-11:00 (carried over from Sunday, no overnight reversal) | closed 11-12 | southbound 12-24
//   Tue-Fri  southbound 0:00-1:00 | closed 1:00-2:30 | northbound 2:30-11:00 | closed 11-12 | southbound 12-24
//   Sat      southbound 0:00-14:00 (carried over from Friday) | closed 14-16 | northbound 16-24
//   Sun      northbound all day
//   Summer (Thursday before Memorial Day through Labor Day): the midday reversal starts at 10 am and the lanes are
//   open southbound by about 1 pm. Memorial Day and Labor Day: northbound all day, no reversal.
// Holidays, events and incidents change it: the live status (expresslanes.com/maps-api/lane-status, proxied by
// serve.js /lanestatus) wins whenever we have it. "Closed for reversal" = gates shut: no cars on the lanes at all.
// Any other reversible road: inbound to the nearest downtown before noon, outbound after (no schedule known).

const REV_RULES = [{
  id: 'va95', name: '95/395 Express Lanes',
  box: [38.2, -77.7, 38.89, -77.02],   // [s, w, n, e]: Fredericksburg extension to the 14th St Bridge
  // the reversible lanes there are the Express Lanes and their ramps (ref I 95 / I 395, or unnamed ramps)
  match: (t) => /\b(95|395)\b/.test(t.ref || '') || /express/i.test(t.name || '') || t.highway === 'motorway_link',
  north: true,   // 'N' means heading north (toward DC)
  sched: va95Sched,
}];

// Eastern-time calendar parts of a Date (works on any device timezone)
function etParts(date = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric',
    weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), h: (+p.hour % 24) + +p.minute / 60 };
}
const nthMonday = (y, m, n) => { const f = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); return 1 + ((8 - f) % 7) + 7 * (n - 1); };
const lastMonday = (y, m) => { const last = new Date(Date.UTC(y, m, 0)); return last.getUTCDate() - ((last.getUTCDay() + 6) % 7); };
// 'N' | 'S' | 'X' (closed for reversal) from the published schedule. p = etParts()
function va95Sched(p) {
  const mem = lastMonday(p.y, 5), lab = nthMonday(p.y, 9, 1);
  const key = p.m * 100 + p.d, summer = key >= 500 + mem - 4 && key <= 900 + lab;
  let dow = p.dow;
  if ((p.m === 5 && p.d === mem) || (p.m === 9 && p.d === lab)) dow = 0;   // holiday Monday: like a Sunday (north all day)
  const tueAfter = (p.m === 5 && p.d === mem + 1) || (p.m === 9 && p.d === lab + 1);   // no overnight reversal after one
  const h = p.h, mid0 = summer ? 10 : 11, mid1 = summer ? 13 : 12;
  if (dow === 0) return 'N';
  if (dow === 6) return h < 14 ? 'S' : h < 16 ? 'X' : 'N';
  if (dow === 1 || tueAfter) return h < mid0 ? 'N' : h < mid1 ? 'X' : 'S';
  return h < 1 ? 'S' : h < 2.5 ? 'X' : h < mid0 ? 'N' : h < mid1 ? 'X' : 'S';
}
// live status text -> 'N' | 'S' | 'X' | null
function parseLive(s) {
  if (!s) return null;
  if (/clos|revers|transition/i.test(s)) return 'X';
  if (/north/i.test(s)) return 'N';
  if (/south/i.test(s)) return 'S';
  return null;
}
const inBox = (b, lon, lat) => lat >= b[0] && lat <= b[2] && lon >= b[1] && lon <= b[3];
// which rule covers a reversible run (tags, its middle in lon/lat), or null
function revRule(tags, lon, lat) { return REV_RULES.find((r) => inBox(r.box, lon, lat) && r.match(tags)) || null; }
// state of every rule plus the generic noon rule, for a time. ctx = { date, hour (override, ET), live: { va95: 'N' } }
function revStates(ctx = {}) {
  const p = etParts(ctx.date || new Date());
  if (ctx.hour != null) p.h = ctx.hour;
  const out = { generic: p.h < 12 ? 'in' : 'out' };
  for (const r of REV_RULES) out[r.id] = (ctx.hour == null && ctx.live && ctx.live[r.id]) || r.sched(p);
  return out;
}
const REV_TXT = { N: 'northbound', S: 'southbound', X: 'closed (reversing)' };

if (typeof module !== 'undefined') module.exports = { REV_RULES, etParts, va95Sched, parseLive, revRule, revStates, REV_TXT };
