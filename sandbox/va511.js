// Virginia 511 (VDOT) live events: incidents, work zones, special events, weather closures.
// Source: the public VDOT 511 map (511.vdot.virginia.gov) - the same GeoJSON layers the site draws, served with
// Access-Control-Allow-Origin: * so the phone version can fetch them directly (no PC needed).
// Each feature: { id, properties: { route 'I-81N', type, priority, location(_description), message_511, start, end }, geometry Point }
// Output events match the Live panel (map.html loadLive): { kind, source, lon, lat, description, roadName, direction,
// allLanes, vehicleImpact, laneNote, startDate, endDate, priority }.

const VA511_BASE = 'https://511.vdot.virginia.gov/services/511/map/layers/map/';
const VA511_LAYERS = { hpIncidents: 'incident', incidents: 'incident', weatherClosures: 'weather closure', acon: 'work zone', sEvents: 'special event' };
// any part of a bbox [s, w, n, e] inside Virginia's rough box
const vaTouches = (b) => b[2] >= 36.5 && b[0] <= 39.47 && b[3] >= -83.7 && b[1] <= -75.2;

const DIRW = { n: 'north', s: 'south', e: 'east', w: 'west' };
// 'I-81N' / 'Rt. 640N (Northumberland County)' / 'US-60W' -> 'north' ...
function routeDir(route) {
  const m = /^[^(]*?\d+\s*([NSEW])\b/i.exec(route || '');
  return m ? DIRW[m[1].toLowerCase()] : null;
}
// what the 511 sentence says about lanes: which directions are fully closed, and a short note
function laneInfo(msg) {
  const s = String(msg || ''), closed = new Set();
  for (const m of s.matchAll(/all (north|south|east|west)(?:bound)? lanes are closed/gi)) closed.add(m[1].toLowerCase());
  if (/all lanes are closed|road is closed|closed in both directions/i.test(s)) { closed.add('*'); }
  const alternating = /alternating/i.test(s);
  const note = (s.match(/(all (?:north|south|east|west)(?:bound)? lanes are [a-z ]+|\d+ (?:north|south|east|west)(?:bound)? lanes? (?:is|are) closed|lane closures exist|the (?:north|south|east|west)(?:bound)? [a-z ]*?(?:shoulder|ramp)[a-z ]*?(?:closed|narrows)|shoulder is closed)/gi) || [])
    .map((x) => x.toLowerCase()).join('; ');
  return { closed, alternating, note };
}

function va511Events(cols, bbox, now = Date.now()) {
  const out = [], seen = new Set(), [s, w, n, e] = bbox, pad = 0.003;
  for (const [layer, kind] of Object.entries(VA511_LAYERS)) {
    const fc = cols[layer];
    for (const f of (fc && fc.features) || []) {
      const g = f.geometry, p = f.properties || {};
      if (!g || g.type !== 'Point') continue;
      const [lon, lat] = g.coordinates;
      if (!(lat >= s - pad && lat <= n + pad && lon >= w - pad && lon <= e + pad)) continue;
      const id = f.id || p.id; if (id && seen.has(id)) continue; seen.add(id);
      if (p.start && p.start * 1000 > now) continue;   // scheduled, not started
      if (p.end && p.end * 1000 < now) continue;
      const li = laneInfo(p.message_511);
      // work zones list their whole permit window (often nightly) - never treat them as a full closure right now
      const dirs = kind === 'work zone' || li.alternating ? [] : [...li.closed];
      const full = dirs.length > 0;
      const one = full && dirs.length === 1 && dirs[0] !== '*' ? dirs[0] : null;
      const dir = full ? one : routeDir(p.route);
      out.push({
        kind, source: 'va511', id, lon, lat, priority: p.priority || null, incidentType: p.type || null,
        roadName: [p.route, p.location || p.location_description].filter(Boolean).join(' - ').slice(0, 160),
        description: p.message_511 || p.type || kind,
        direction: dir ? dir + 'bound' : null,
        allLanes: full,
        vehicleImpact: full ? 'all-lanes-closed' : li.note && /closed|closures|narrows/.test(li.note) ? 'some-lanes-closed' : null,
        laneNote: li.note || null,
        startDate: p.start ? p.start * 1000 : null, endDate: p.end ? p.end * 1000 : null,
      });
    }
  }
  return out;
}

// fetch every layer (fetchFn = window.fetch or node fetch); missing layers become errors, not failures
async function va511Fetch(fetchFn) {
  const cols = {}, errors = [];
  await Promise.all(Object.keys(VA511_LAYERS).map(async (l) => {
    try {
      const r = await fetchFn(VA511_BASE + l, { signal: AbortSignal.timeout(20e3) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      cols[l] = await r.json();
    } catch (err) { errors.push(`VA 511 ${l}: ${err.message || err}`); }
  }));
  return { cols, errors };
}

if (typeof module !== 'undefined') module.exports = { va511Events, va511Fetch, vaTouches, laneInfo, routeDir, VA511_LAYERS };
