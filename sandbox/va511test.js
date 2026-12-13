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
const X = (id, dir, cnt, masks, types = []) => `<local:incidentDescription><im:senderIncidentID>${id}</im:senderIncidentID><status>confirmed report</status><latitude>38850000</latitude><longitude>-77100000</longitude><affectedLane>${masks.map((m) => `<im:lanesAffected>${m}</im:lanesAffected>`).join('')}<im:laneCnt>${cnt}</im:laneCnt><im:types>${types.map((t) => `<im:type>${t}</im:type>`).join('')}</im:types><im:location>${dir}</im:location><im:condition>closed</im:condition></affectedLane></local:incidentDescription>`;
const sr = V.srLanes('<x>' + X('c', 'east', 3, ['0003']) + X('d', 'north', 2, ['0001', '0002']) + X('b', 'west', 1, ['c001'], ['through lanes']) + X('a', 'north', 2, ['8000'], ['left shoulder']) + '</x>');
ok(sr.c.dirs.east.closed === 2 && !sr.c.dirs.east.full && sr.d.dirs.north.full && sr.b.dirs.west.full && sr.a.dirs.north.closed === 0, 'SmarterRoads lane masks: 2/3 partial, 1|2 of 2 full, through lanes full, shoulder bit not a lane');
const ap = Object.fromEntries(V.srApply(ev, sr).map((e) => [e.id, e]));
ok(!ap.a.allLanes && ap.a.laneSource === 'smarterroads', 'SmarterRoads overrides sentence (a: shoulder only -> not full)');
ok(ap.c.vehicleImpact === 'some-lanes-closed' && /2\/3/.test(ap.c.laneNote) && ap.d.allLanes && ap.d.direction === 'northbound', 'partial + full from lane data');
ok(ap.b.allLanes && ap.b.direction === 'westbound', 'SR west-only beats sentence both-ways');
{
  const now = Date.parse('2026-12-13T15:05:00Z'), D = (t, v, c) => `<detector-data-detail><qfree:iso-8601>${t}</qfree:iso-8601><vehicle-count>${c}</vehicle-count><vehicle-speed>${v}</vehicle-speed></detector-data-detail>`;
  const xml = `<orci:stationList><orci:station><device-id>S1</device-id><latitude>38800000</latitude><longitude>-77100000</longitude><device-name>X</device-name><link-name>I-95N</link-name><link-direction>n</link-direction>${D('2026-12-13T15:04:00Z', 60, 30)}${D('2026-12-13T15:04:00Z', 30, 10)}${D('2026-12-12T15:04:00Z', 5, 99)}</orci:station></orci:stationList>`;
  const s = V.srSensors(xml, now)[0];
  ok(s.speedTop === 53 && s.zones[0].direction === 'northbound' && s.lat === 38.8, 'sensor: count-weighted speed, stale reading dropped, n -> northbound');
}
(async () => {
  const fs = require('fs'), os = require('os'), kp = require('path').join(os.homedir(), '.config/traffic98/smarterroads.key');
  if (process.env.LIVE && fs.existsSync(kp)) {
    const s = await V.srFetch(fetch, fs.readFileSync(kp, 'utf8').trim());
    ok(Object.keys(s).length > 0, `live SmarterRoads incidents: ${Object.keys(s).length} ` + Object.entries(s).map(([k, v]) => k + ' ' + JSON.stringify(v.dirs)).join(' | ').slice(0, 500));
  }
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
