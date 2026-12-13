// VA 511 parsing gate. LIVE=1 also fetches the real feed.  node va511test.js
const V = require('./va511.js');
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
ok(V.routeDir('I-81N') === 'north' && V.routeDir('US-60W') === 'west' && V.routeDir('Rt. 640N (Northumberland County)') === 'north' && V.routeDir('VA-199E') === 'east' && V.routeDir('Main St') === null, 'route suffix -> direction');
const pt = (id, route, msg, extra = {}) => ({ type: 'Feature', id, properties: { route, message_511: msg, ...extra }, geometry: { type: 'Point', coordinates: [-77.1, 38.85] } });
const now = Date.parse('2026-12-13T12:00:00Z'), B = [38.8, -77.2, 38.9, -77.0];
const ev = V.va511Events({
  incidents: { features: [
    pt('a', 'I-395N', 'motorists can expect delays due to a vehicle crash. All north lanes are closed.'),
    pt('b', 'US-60W', 'All east lanes are closed. All west lanes are closed. Detour from U.S. 60.'),
    pt('c', 'I-66E', 'due to a disabled vehicle. The east right shoulder is closed.'),
    pt('d', 'I-81N', 'Lane closures exist.'),
  ] },
  hpIncidents: { features: [pt('a', 'I-395N', 'High priority copy. All north lanes are closed.')] },
  acon: { features: [
    pt('w1', 'I-495S', 'bridge work. All south lanes are closed.', { start: now / 1000 - 3600, end: now / 1000 + 3600 }),
    pt('w2', 'I-495S', 'paving', { start: now / 1000 + 3600, end: now / 1000 + 7200 }),
  ] },
  sEvents: { features: [{ ...pt('far', 'I-64E', 'x'), geometry: { type: 'Point', coordinates: [-76.3, 36.9] } }] },
}, B, now);
const by = Object.fromEntries(ev.map((e) => [e.id, e]));
ok(ev.length === 5, `5 events kept (dup, future work zone, outside bbox dropped): ${ev.map((e) => e.id).join(',')}`);
ok(by.a.allLanes && by.a.direction === 'northbound', 'all north lanes closed -> full, northbound');
ok(by.b.allLanes && by.b.direction === null, 'both directions closed -> full, both directions');
ok(!by.c.allLanes && by.c.direction === 'eastbound' && /shoulder/.test(by.c.laneNote), 'shoulder closed -> not full, eastbound');
ok(!by.d.allLanes && by.d.vehicleImpact === 'some-lanes-closed', 'lane closures -> partial');
ok(by.w1 && !by.w1.allLanes && by.w1.kind === 'work zone', 'work zone never auto-full (permit window, often nightly)');
ok(V.vaTouches([38.835, -77.09, 38.87, -77.045]) && !V.vaTouches([39.6, -76.8, 39.7, -76.7]), 'Virginia box');
(async () => {
  if (process.env.LIVE) {
    const r = await V.va511Fetch(fetch);
    const n = Object.fromEntries(Object.entries(r.cols).map(([k, v]) => [k, v.features.length]));
    ok(Object.keys(n).length === 5, `live layers: ${JSON.stringify(n)} ${r.errors.join('; ')}`);
    const all = V.va511Events(r.cols, [36.5, -83.7, 39.5, -75.2]);
    ok(all.length > 0, `live statewide events: ${all.length}, full closures ${all.filter((e) => e.allLanes).length}`);
    all.filter((e) => e.allLanes).slice(0, 3).forEach((e) => console.log('     ', e.roadName, '|', e.direction || 'both', '|', e.description.slice(0, 110)));
  }
  console.log(fails ? 'FAIL' : 'ALL PASS'); process.exit(fails ? 1 : 0);
})();
