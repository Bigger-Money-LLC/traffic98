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
  const alternating = /alternating/i.test(s), lanes = {}, NUM = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  for (const m of s.matchAll(/\b(\d|one|two|three|four|five) (north|south|east|west)(?:bound)? lanes? (?:is|are) closed/gi))
    lanes[m[2].toLowerCase()] = +m[1] || NUM[m[1].toLowerCase()];
  const note = (s.match(/(all (?:north|south|east|west)(?:bound)? lanes are [a-z ]+|\d+ (?:north|south|east|west)(?:bound)? lanes? (?:is|are) closed|lane closures exist|the (?:north|south|east|west)(?:bound)? [a-z ]*?(?:shoulder|ramp)[a-z ]*?(?:closed|narrows)|shoulder is closed)/gi) || [])
    .map((x) => x.toLowerCase()).join('; ');
  return { closed, alternating, note, lanes };
}

// SmarterRoads (VDOT's keyed data portal) incident TMDD XML -> { id: { lat, lon, dirs: { north: { cnt, closed, full, types } } } }
// im:lanesAffected is a hex 16-bit mask: low bits = travel lanes from the left, 0x8000 = left shoulder, 0x4000 = right shoulder.
const SR_INC = 'https://data.511-atis-ttrip-prod.iteriscloud.com/smarterRoads/incidentFiltered/incidentFilteredTMDD/current/incidentFiltered_tmdd.xml';
function srLanes(xml) {
  const out = {}, tag = (s, t) => { const m = new RegExp('<' + t + '>([^<]*)<').exec(s); return m ? m[1].trim() : null; };
  for (const inc of String(xml).split('<local:incidentDescription>').slice(1)) {
    const id = tag(inc, 'im:senderIncidentID'); if (!id) continue;
    if (/<status>event cleared</.test(inc)) { out[id] = { cleared: true, dirs: {} }; continue; }
    const r = out[id] = { lat: +tag(inc, 'latitude') / 1e6, lon: +tag(inc, 'longitude') / 1e6, dirs: {} };
    for (const al of inc.split('<affectedLane>').slice(1)) {
      const body = al.split('</affectedLane>')[0];
      const dir = tag(body, 'im:location'), cnt = +tag(body, 'im:laneCnt') || 0;
      if (!dir || tag(body, 'im:condition') !== 'closed') continue;
      let mask = 0; for (const m of body.matchAll(/<im:lanesAffected>([0-9a-fA-F]+)</g)) mask |= parseInt(m[1], 16);
      const types = [...body.matchAll(/<im:type>([^<]*)</g)].map((m) => m[1]);
      let closed = 0; for (let b = 0; b < 14; b++) if (mask & (1 << b)) closed++;
      const full = types.includes('through lanes') || (cnt > 0 && closed >= cnt);
      const d = r.dirs[dir] || (r.dirs[dir] = { cnt: 0, closed: 0, full: false, types: [] });
      d.cnt = Math.max(d.cnt, cnt); d.closed = Math.max(d.closed, closed); d.full = d.full || full;
      for (const t of types) if (!d.types.includes(t)) d.types.push(t);
    }
  }
  return out;
}
// overwrite the sentence-guessed lane fields with VDOT's structured lane data where SmarterRoads has the incident
function srApply(events, sr) {
  if (!sr) return events;
  return events.filter((e) => !(sr[e.id] && sr[e.id].cleared)).map((e) => {
    const r = sr[e.id]; if (!r || e.kind === 'work zone') return e;
    // an all-zero mask with no lane types carries no information (VDOT often leaves it blank) - keep the 511 sentence
    const dirs = Object.entries(r.dirs).filter(([, d]) => d.full || d.closed || d.types.length);
    if (!dirs.length) return e;
    const full = dirs.filter(([, d]) => d.full).map(([k]) => k);
    const part = dirs.filter(([, d]) => !d.full && (d.closed || d.types.length));
    return { ...e, laneSource: 'smarterroads', allLanes: full.length > 0,
      closedLanes: Object.fromEntries(part.filter(([, d]) => d.closed > 0).map(([k, d]) => [k, d.closed])),   // partial closures, travel lanes only
      direction: full.length === 1 ? full[0] + 'bound' : full.length ? null : e.direction,
      vehicleImpact: full.length ? 'all-lanes-closed' : part.length ? 'some-lanes-closed' : e.vehicleImpact,
      laneNote: dirs.map(([k, d]) => `${k}: ${d.full ? 'all lanes closed' : d.closed ? d.closed + '/' + (d.cnt || '?') + ' lanes closed' : d.types.join(', ') + ' closed'}`).join('; ') };
  });
}
async function srFetch(fetchFn, key) {
  const r = await fetchFn(SR_INC + '?token=' + encodeURIComponent(key), { signal: AbortSignal.timeout(30e3) });
  if (!r.ok) throw new Error('SmarterRoads HTTP ' + r.status);
  return srLanes(await r.text());
}

// SmarterRoads issues one token per dataset; cfg = ~/.config/traffic98/smarterroads.json { name: { path, token, base? } }
async function srGet(fetchFn, cfg, name, timeout = 60e3) {
  const d = cfg && cfg[name]; if (!d) throw new Error('SmarterRoads ' + name + ': no token');
  const r = await fetchFn((d.base || 'https://data.511-atis-ttrip-prod.iteriscloud.com/smarterRoads') + d.path + '?token=' + encodeURIComponent(d.token), { signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error('SmarterRoads ' + name + ': HTTP ' + r.status);
  return r.text();
}
// VDOT traffic sensor stations (TMDD XML) -> CHART-style speedObs { id, name, lat, lon, speedTop, zones: [{ direction, speed }] }
// count-weighted mean of the station's 1-min detector speeds; readings older than maxAge are dropped
function srSensors(xml, now = Date.now(), maxAge = 15 * 60e3) {
  const out = [], tag = (s, t) => { const m = new RegExp('<' + t + '>([^<]*)<').exec(s); return m ? m[1].trim() : null; };
  const DIR = { n: 'north', s: 'south', e: 'east', w: 'west' };
  for (const st of String(xml).split('<orci:station>').slice(1)) {
    const lat = +tag(st, 'latitude') / 1e6, lon = +tag(st, 'longitude') / 1e6;
    if (!lat || !lon) continue;
    // detectors flagged SENSOR_FAILURE in the inventory are skipped (their zeros are not an empty road)
    const bad = new Set();
    for (const d of st.split('<detector>').slice(1)) if (/<orci:zone-status>SENSOR_FAILURE</.test(d)) bad.add(tag(d, 'device-id'));
    let sw = 0, n = 0, q = 0, occ = 0, kl = 0, lanes = 0, tMax = 0;
    const rows = [];
    for (const d of st.split('<detector-data-detail>').slice(1)) {
      if (bad.has(tag(d, 'detector-id'))) continue;
      const t = Date.parse(tag(d, 'qfree:iso-8601')), v = +tag(d, 'vehicle-speed'), cnt = +tag(d, 'vehicle-count');
      const per = +tag(d, 'orci:sample-period') || 60, oc = +tag(d, 'vehicle-occupancy');
      if (!(now - t < maxAge) || !(cnt >= 0) || !(oc >= 0 && oc <= 100)) continue;
      rows.push({ t, v, cnt, per, oc });
    }
    // a lane stuck at high occupancy with no cars and no speed while the station's other lanes move is a stuck
    // detector (seen live: I-395N lane 5 at 100% / 0 / 0 next to lanes at 52-70 mph), not a jam in one lane
    const moving = rows.filter((r) => r.v >= 25).length;
    for (const { t, v, cnt, per, oc } of rows) {
      if (cnt === 0 && v === 0 && oc >= 40 && moving >= Math.max(1, rows.length / 2)) continue;
      // one detector = one lane. Density per lane (veh/m): flow / speed while moving (exact identity), occupancy /
      // effective vehicle length when crawling (speed readings get poor there) OR when the count is impossible for one
      // lane (> 2600 veh/h: some stations label 5-min counts as 60 s; occupancy does not depend on the period).
      // 6.7 m = 5 m car + ~1.7 m loop/zone. UNVERIFIED for VDOT's radar zones.
      const qs = cnt / per, vms = v * 0.44704, sane = qs * 3600 <= 2600;
      kl += v >= 20 && v < 120 && sane ? qs / vms : oc / 100 / 6.7;
      q += sane ? qs * 3600 : (oc / 100 / 6.7) * vms * 3600; occ += oc; lanes++; tMax = Math.max(tMax, t);
      if (v > 0 && v < 120) { sw += v * (cnt || 1); n += cnt || 1; }
    }
    const speed = n ? Math.round(sw / n) : null, dir = DIR[tag(st, 'link-direction')] || null;
    out.push({ id: tag(st, 'device-id'), name: (tag(st, 'link-name') || '') + ' ' + (tag(st, 'device-name') || ''), lat, lon, source: 'vdot-sensor',
      speedTop: speed, zones: speed == null ? [] : [{ direction: dir ? dir + 'bound' : null, speed }],
      // for the sim (livefeed.js): mph speed is speedTop; flow veh/h over the reporting lanes; mean occupancy %; per-lane density veh/m
      dir, lanes, flow: lanes ? Math.round(q) : null, occ: lanes ? +(occ / lanes).toFixed(1) : null, kLane: lanes ? kl / lanes : null, t: tMax || null });
  }
  return out;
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
        laneNote: li.note || null, closedLanes: kind === 'work zone' || li.alternating ? {} : li.lanes,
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

// VDOT WZDx GeoJSON -> Live events (same shape as local-work/normalize.js normalizeWzdx): one 'work-zone' per zone active
// right now, plus one 'closed-lane' per closed lane. Point = centroid of the zone's coordinates.
function srWzdxEvents(json, now = Date.now()) {
  const out = [];
  for (const f of (json && json.features) || []) {
    const p = f.properties || {}, s = Date.parse(p.start_date), e = Date.parse(p.end_date);
    if ((isFinite(s) && now < s) || (isFinite(e) && now > e)) continue;
    const pts = []; (function walk(c) { if (typeof c[0] === 'number') pts.push(c); else c.forEach(walk); })((f.geometry && f.geometry.coordinates) || []);
    if (!pts.length) continue;
    const lon = pts.reduce((a, c) => a + c[0], 0) / pts.length, lat = pts.reduce((a, c) => a + c[1], 0) / pts.length;
    const base = { kind: 'work-zone', source: 'vdot-wzdx', id: f.id || null, lon, lat, startDate: p.start_date || null, endDate: p.end_date || null,
      vehicleImpact: p.vehicle_impact || null, details: p.core_details || null };
    out.push(base);
    for (const ln of p.lanes || []) if (ln && String(ln.status).toLowerCase() === 'closed')
      out.push({ ...base, kind: 'closed-lane', laneOrder: ln.order ?? null, laneType: ln.type || null });
  }
  return out;
}
// SmarterRoads dataset paths (public); tokens are per user/dataset and never live in this repo
const SR_PATHS = { incidents: '/incidentFiltered/incidentFilteredTMDD/current/incidentFiltered_tmdd.xml',
  wzdx: '/workzone/workZoneJSON/current/workZone.json', sensors: '/trafficSensor/detectorTMDD/current/trafficSensor_tmdd.xml' };
// tokens { incidents, wzdx, sensors } -> cfg for srGet
const srCfg = (tok) => tok && Object.fromEntries(Object.entries(SR_PATHS).filter(([k]) => tok[k]).map(([k, path]) => [k, { path, token: tok[k] }]));
// The whole Virginia live answer, used by BOTH serve.js (PC) and static.js (phone) so they can't drift apart.
// cache: an object kept by the caller between calls (511 + incidents + sensors 60 s, WZDx 10 min - it is 1.8 MB on the wire)
async function vaLive(fetchFn, cfg, bbox, cache, now = Date.now()) {
  const errors = [], pad = 0.003, [s, w, n, e] = bbox;
  const near = (r) => r.lat >= s - pad && r.lat <= n + pad && r.lon >= w - pad && r.lon <= e + pad;
  const get = async (k, ttl, fn) => {
    const c = cache[k]; if (c && now - c.t < ttl) return c.data;
    try { const data = await fn(); cache[k] = { t: now, data }; return data; }
    catch (err) { errors.push(String(err.message || err)); return c ? c.data : null; }  // stale beats nothing
  };
  const [va, sr, wz, sn] = await Promise.all([
    get('va511', 60e3, () => va511Fetch(fetchFn)),
    cfg && cfg.incidents ? get('sr', 60e3, () => srGet(fetchFn, cfg, 'incidents').then(srLanes)) : null,
    cfg && cfg.wzdx ? get('wz', 600e3, () => srGet(fetchFn, cfg, 'wzdx', 120e3).then(JSON.parse)) : null,
    cfg && cfg.sensors ? get('sn', 60e3, () => srGet(fetchFn, cfg, 'sensors').then(srSensors)) : null,
  ]);
  if (va) errors.push(...va.errors);
  let events = va ? srApply(va511Events(va.cols, bbox, now), sr) : [];
  if (wz) events = events.filter((r) => r.kind !== 'work zone').concat(srWzdxEvents(wz, now).filter(near));
  const speeds = sn ? sn.filter(near).map((r) => ({ ...r, zones: now - (cache.sn?.t || 0) > 15 * 60e3 ? [] : r.zones })) : [];
  const used = [sr && 'lanes', wz && 'work zones', sn && 'sensors'].filter(Boolean);
  return { events, speeds, errors, source: 'VDOT 511' + (used.length ? ' + SmarterRoads (' + used.join(', ') + ')' : '') };
}

if (typeof module !== 'undefined') module.exports = { vaLive, srCfg, SR_PATHS, srWzdxEvents, srGet, srSensors, srLanes, srApply, srFetch, va511Events, va511Fetch, vaTouches, laneInfo, routeDir, VA511_LAYERS };
