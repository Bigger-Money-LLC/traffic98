// Time-of-day commute direction (rush hours).
// Big cities pull traffic in on the morning rush (6-10 am) and push it out on the evening rush (3-7 pm). The sim's
// trips are random walks from the map edge / inside roads (osm.js), so the direction comes from three nudges, all
// scaled by the rush strength b (+1 = full AM inbound, -1 = full PM outbound, 0 = no direction):
//   1. entry roads at the map edge that head toward downtown get more cars in the AM, fewer in the PM (and back)
//   2. trips starting inside the map start farther out in the AM (homes), nearer downtown in the PM (offices), and on
//      roads pointing the commute way
//   3. at every junction a trip leans toward the exit that heads toward (AM) / away from (PM) downtown
// Within CORE m of downtown the lean fades out: downtown streets carry traffic every which way.
// shortcut: one downtown per metro (nearest from CITIES within 60 km); multi-center metros get a single pull.
const CITIES = [
  // [name, lat, lon]: downtown / main business district
  ['Washington', 38.8990, -77.0330], ['Baltimore', 39.2890, -76.6120], ['Philadelphia', 39.9526, -75.1652],
  ['New York', 40.7549, -73.9840], ['Boston', 42.3555, -71.0605], ['Pittsburgh', 40.4406, -79.9959],
  ['Richmond', 37.5407, -77.4360], ['Norfolk', 36.8508, -76.2859], ['Raleigh', 35.7796, -78.6382],
  ['Charlotte', 35.2271, -80.8431], ['Atlanta', 33.7550, -84.3900], ['Nashville', 36.1627, -86.7816],
  ['Jacksonville', 30.3290, -81.6560], ['Orlando', 28.5420, -81.3790], ['Tampa', 27.9480, -82.4580],
  ['Miami', 25.7743, -80.1937], ['Cleveland', 41.4993, -81.6944], ['Columbus', 39.9612, -82.9988],
  ['Cincinnati', 39.1031, -84.5120], ['Detroit', 42.3314, -83.0458], ['Indianapolis', 39.7684, -86.1581],
  ['Chicago', 41.8818, -87.6290], ['Milwaukee', 43.0389, -87.9065], ['Minneapolis', 44.9778, -93.2650],
  ['St. Louis', 38.6270, -90.1994], ['Kansas City', 39.0997, -94.5786], ['Louisville', 38.2527, -85.7585],
  ['Memphis', 35.1495, -90.0490], ['New Orleans', 29.9511, -90.0715], ['Houston', 29.7604, -95.3698],
  ['Dallas', 32.7801, -96.8003], ['Fort Worth', 32.7555, -97.3308], ['Austin', 30.2672, -97.7431],
  ['San Antonio', 29.4241, -98.4936], ['Oklahoma City', 35.4676, -97.5164], ['Denver', 39.7473, -104.9928],
  ['Salt Lake City', 40.7608, -111.8910], ['Phoenix', 33.4484, -112.0740], ['Las Vegas', 36.1699, -115.1398],
  ['Albuquerque', 35.0844, -106.6504], ['Los Angeles', 34.0500, -118.2500], ['San Diego', 32.7157, -117.1611],
  ['San Francisco', 37.7900, -122.4000], ['San Jose', 37.3337, -121.8907], ['Oakland', 37.8044, -122.2712],
  ['Sacramento', 38.5816, -121.4944], ['Portland', 45.5152, -122.6784], ['Seattle', 47.6062, -122.3321],
  ['Toronto', 43.6487, -79.3817], ['Montreal', 45.5017, -73.5673], ['Vancouver', 49.2827, -123.1207],
  ['Ottawa', 45.4215, -75.6972], ['Calgary', 51.0447, -114.0719], ['Mexico City', 19.4326, -99.1332],
  ['London', 51.5130, -0.0900], ['Paris', 48.8566, 2.3522], ['Berlin', 52.5200, 13.4050],
  ['Madrid', 40.4168, -3.7038], ['Rome', 41.9028, 12.4964], ['Amsterdam', 52.3676, 4.9041],
  ['Brussels', 50.8503, 4.3517], ['Munich', 48.1351, 11.5820], ['Milan', 45.4642, 9.1900],
  ['Dublin', 53.3498, -6.2603], ['Manchester', 53.4808, -2.2426], ['Birmingham UK', 52.4862, -1.8904],
  ['Tokyo', 35.6812, 139.7671], ['Osaka', 34.7025, 135.4959], ['Seoul', 37.5665, 126.9780],
  ['Beijing', 39.9042, 116.4074], ['Shanghai', 31.2304, 121.4737], ['Hong Kong', 22.2830, 114.1590],
  ['Singapore', 1.2830, 103.8510], ['Bangkok', 13.7563, 100.5018], ['Delhi', 28.6315, 77.2167],
  ['Mumbai', 18.9388, 72.8354], ['Sydney', -33.8688, 151.2093], ['Melbourne', -37.8136, 144.9631],
  ['Auckland', -36.8485, 174.7633], ['Sao Paulo', -23.5505, -46.6333], ['Buenos Aires', -34.6037, -58.3816],
  ['Johannesburg', -26.2041, 28.0473], ['Cairo', 30.0444, 31.2357], ['Istanbul', 41.0082, 28.9784],
];
const TOD = { REACH_KM: 60, CORE: 1500, ENTRY: 1.2, INSIDE: 0.8, TURN: 1.2 };

// nearest downtown within REACH_KM of [lon, lat], or null
function cityNear(lon, lat) {
  let best = null, bd = Infinity;
  for (const [name, la, lo] of CITIES) {
    const d = Math.hypot((lo - lon) * 111.32 * Math.cos((lat * Math.PI) / 180), (la - lat) * 110.57);
    if (d < bd) { bd = d; best = { name, lat: la, lon: lo, km: d }; }
  }
  return best && bd <= TOD.REACH_KM ? best : null;
}
// rush strength for an hour of the day (0-24, fractional): +1 AM inbound (6-10, full 7-9), -1 PM outbound (15-19,
// full 16-18), ramping linearly over the first / last hour; 0 otherwise
function rushAt(h) {
  h = ((h % 24) + 24) % 24;
  const ramp = (a, b) => Math.max(0, Math.min(1, h - a, b - h));
  return ramp(6, 10) - ramp(15, 19);
}
function rushLabel(b, city) {
  if (!city) return 'no big city within 60 km: traffic has no rush direction';
  if (Math.abs(b) < 0.05) return `off-peak: no rush direction (downtown ${city.name}, ${city.km.toFixed(0)} km)`;
  return `${b > 0 ? 'AM rush: inbound toward' : 'PM rush: outbound from'} ${city.name} (${Math.round(Math.abs(b) * 100)}%)`;
}
// S.tod = { b, cx, cy } (cx, cy = downtown in the map's local meters). Caches per-edge "how much does this edge head
// toward downtown" u in [-1, 1] and the distance of its middle from downtown.
function todSet(S, b, cx, cy) {
  const T = S.tod;
  if (T && T.cx === cx && T.cy === cy) { T.b = b; return; }
  const net = S.net, u = {}, dc = {};
  for (const e of net.list) {
    const a = net.nodes[e.from], z = net.nodes[e.to], m = edgePoint(e, e.len / 2);
    u[e.id] = (Math.hypot(a.x - cx, a.y - cy) - Math.hypot(z.x - cx, z.y - cy)) / Math.max(1, Math.hypot(z.x - a.x, z.y - a.y));
    dc[e.id] = Math.hypot(m.x - cx, m.y - cy);
  }
  S.tod = { b, cx, cy, u, dc };
}
// lean of edge id: >0 = carries the commute way right now. Fades to 0 inside downtown.
function todLean(S, id) {
  const T = S.tod;
  if (!T || !T.b) return 0;
  return T.b * Math.max(-1, Math.min(1, T.u[id] || 0)) * Math.min(1, T.dc[id] / TOD.CORE);
}
// weight factors
const todEntry = (S, id) => Math.max(0.2, 1 + TOD.ENTRY * todLean(S, id));
function todInside(S, id) {
  const T = S.tod;
  if (!T || !T.b) return 1;
  const far = Math.tanh((T.dc[id] - TOD.CORE) / TOD.CORE);   // -1 downtown .. +1 well out
  return Math.max(0.2, (1 + TOD.INSIDE * T.b * far) * (1 + 0.6 * todLean(S, id)));
}
// a trip's stop (trips.js): AM toward downtown (offices), PM out to the homes - todInside flipped
function todDest(S, id) {
  const T = S.tod;
  if (!T || !T.b) return 1;
  return Math.max(0.2, 1 - TOD.INSIDE * T.b * Math.tanh((T.dc[id] - TOD.CORE) / TOD.CORE));
}
const todTurn = (S, id) => Math.exp(TOD.TURN * todLean(S, id));

// ---- going out (bars, restaurants, clubs, theatres): evening trips INTO nightlife districts ----
// Thursday 5 pm on Key Bridge: inbound to Georgetown backed up into Rosslyn while outbound flowed - the PM rush lean
// alone says the opposite (everyone heads home). Strength by weekday (0 Sun .. 6 Sat), ramping in from 4 pm, full
// 5:30-10 pm; Fri/Sat run till 2 am. Weekend brunch midday; Sunday evening quiet.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const OUT = { DAY: [0.3, 0.25, 0.25, 0.3, 0.65, 1, 1], DEST: 6, ENTRY: 1, R: 200, KIND: { nightclub: 3, bar: 2, pub: 2, biergarten: 2, theatre: 2, cinema: 1.5, restaurant: 1 } };
const OUT_TAGS = Object.keys(OUT.KIND).join('|');
function outAt(h, dow) {
  h = ((h % 24) + 24) % 24;
  const ramp = (a, b) => Math.max(0, Math.min(1, h - a, b - h));
  const late = dow === 5 || dow === 6;
  // happy hour builds 4-5:30 pm (Key Bridge was already backed up at 5), full through dinner, fades out by 11 pm / 2 am
  let g = OUT.DAY[dow] * Math.max(0, Math.min(1, (h - 16) / 1.5, (late ? 26 : 23) - h));
  if (h < 3) g = Math.max(g, (dow === 6 || dow === 0 ? 1 : 0) * Math.min(1, 2.5 - h));   // after midnight: yesterday's Fri/Sat night
  if (dow === 0 || dow === 6) g = Math.max(g, 0.5 * ramp(10, 15));   // weekend brunch
  return Math.max(0, Math.min(1, g));
}
function outLabel(g) { return g < 0.05 ? '' : ` | going out: ${Math.round(g * 100)}% (bars/restaurants busier)`; }
// spots: [{ x, y, w }] in the map's meters (kinds weighted by OUT.KIND). S.out = { go, fun: {edge: 0..1 nightlife
// nearby}, u: {edge: -1..1 heading toward the nightlife's weighted center} }; nothing when the map has no spots.
function outSet(S, go, spots) {
  if (!spots || !spots.length) { S.out = null; return; }
  if (S.out && S.out.spots === spots) { S.out.go = go; return; }
  const net = S.net, G = OUT.R * 2, grid = new Map(), key = (x, y) => Math.floor(x / G) + ',' + Math.floor(y / G);
  let cx = 0, cy = 0, tw = 0;
  for (const p of spots) { const k = key(p.x, p.y); (grid.get(k) || grid.set(k, []).get(k)).push(p); cx += p.x * p.w; cy += p.y * p.w; tw += p.w; }
  cx /= tw; cy /= tw;
  const fun = {}, u = {};
  let mx = 0;
  for (const e of net.list) {
    const m = edgePoint(e, e.len / 2), gx = Math.floor(m.x / G), gy = Math.floor(m.y / G);
    let f = 0;
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (const p of grid.get(gx + dx + ',' + (gy + dy)) || []) f += p.w * Math.exp(-Math.hypot(p.x - m.x, p.y - m.y) / OUT.R);
    fun[e.id] = f; mx = Math.max(mx, f);
    const a = net.nodes[e.from], z = net.nodes[e.to];
    u[e.id] = (Math.hypot(a.x - cx, a.y - cy) - Math.hypot(z.x - cx, z.y - cy)) / Math.max(1, Math.hypot(z.x - a.x, z.y - a.y));
  }
  for (const id in fun) fun[id] /= mx || 1;
  S.out = { go, spots, fun, u, cx, cy };
}
// a stop's pull: up to 1 + DEST x near the busiest strip; an entry road heading toward the strip gets busier
const outDest = (S, id) => (S.out && S.out.go ? 1 + OUT.DEST * S.out.go * S.out.fun[id] : 1);
const outEntry = (S, id) => (S.out && S.out.go ? Math.max(0.3, 1 + OUT.ENTRY * S.out.go * Math.max(-1, Math.min(1, S.out.u[id] || 0))) : 1);
// OSM elements (nodes, or ways/relations with center) -> spots in meters
function outSpots(els, proj) {
  const out = [];
  for (const x of els || []) {
    const w = x.tags && OUT.KIND[x.tags.amenity], p = x.center || x;
    if (!w || p.lat == null) continue;
    out.push({ x: (p.lon - proj.lon0) * proj.kx, y: (p.lat - proj.lat0) * proj.ky, w });
  }
  return out;
}

if (typeof module !== 'undefined') {
  globalThis.edgePoint ||= require('./net.js').edgePoint;
  module.exports = { CITIES, TOD, cityNear, rushAt, rushLabel, todSet, todLean, todEntry, todInside, todDest, todTurn, DAYS, OUT, OUT_TAGS, outAt, outLabel, outSet, outDest, outEntry, outSpots };
}
