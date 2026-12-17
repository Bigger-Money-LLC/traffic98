// osmcut.js - fill serve.js's OpenStreetMap cache from Geofabrik downloads instead of thousands of Overpass requests.
//
//   node osmcut.js district-of-columbia maryland virginia        (Geofabrik US region names; any number)
//   node osmcut.js --file my.osm.pbf --poly my.poly             (any .osm.pbf + its boundary .poly)
//   options: --roads-only  --force (overwrite newer Overpass squares too)  --keep (keep the .pbf after)
//
// The map page loads OSM in fixed world-grid squares (map.html osmLoad: roads 0.05 deg, buildings 0.02 deg) and asks
// serve.js /osm for each; serve.js keeps every answer in data/osmcache/<sha1 of the Overpass query>.json. This writes
// those SAME files - same squares, same query -> same file name, same Overpass JSON shape (nodes then ways, by id,
// 7-decimal coordinates) - straight from a Geofabrik extract. serve.js and the page need no change: a square written
// here is just a cache hit. Squares outside the downloaded area, or older than 30 days, still come from Overpass.
//
// Correctness rules:
// - Regions given together are cut together, so a square on the VA/MD/DC border gets roads from all of them.
// - Only squares lying wholly inside the downloaded boundary (.poly) are written: a half-covered square would be
//   silently missing roads, so those are left to Overpass.
// - A square holds every road (building) with a segment touching it - the same rule Overpass and osmLoad's trim use.
// - File times are set to the extract's date, so the 30-day refresh counts from the data's age, not today.
// - An existing square whose DATA is newer than the extract (live Overpass) is kept; it is compared instead, and
//   the differences are printed - a check that a cut square matches what Overpass returns.
// Re-run monthly (or whenever) to refresh: Geofabrik updates daily.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { OSM_CLASS, osmCellQuery } = require('./osm.js');

const GRID = { r: 0.05, b: 0.02 };   // must match map.html OSMC.G / OSMC.GB
const OSM_DIR = path.join(__dirname, 'data', 'osmcache');
// the cache file for a query - serve.js uses this too, so the two can never disagree
const cacheFile = (q) => path.join(OSM_DIR, crypto.createHash('sha1').update(q).digest('hex').slice(0, 16) + '.json');
const cellBox = (i, k, g) => { const f = (v) => +v.toFixed(2); return [f(i * g), f(k * g), f((i + 1) * g), f((k + 1) * g)]; };   // = map.html gridCells

// ---------- .osm.pbf reader (protobuf by hand; spec: wiki.openstreetmap.org/wiki/PBF_Format) ----------
function* fields(b, s = 0, e = b.length) {   // -> [field, wiretype, value | [start, end]]
  let p = s;
  while (p < e) {
    let key = 0, sh = 0, c;
    do { c = b[p++]; key += (c & 127) * 2 ** sh; sh += 7; } while (c & 128);
    const f = Math.floor(key / 8), wt = key & 7;
    if (wt === 0) { let v = 0; sh = 0; do { c = b[p++]; v += (c & 127) * 2 ** sh; sh += 7; } while (c & 128); yield [f, 0, v]; }
    else if (wt === 2) { let n = 0; sh = 0; do { c = b[p++]; n += (c & 127) * 2 ** sh; sh += 7; } while (c & 128); yield [f, 2, [p, p + n]]; p += n; }
    else if (wt === 5) { p += 4; } else if (wt === 1) { p += 8; } else throw new Error('pbf: bad wire type ' + wt);
  }
}
function packed(b, [s, e], zig) {   // packed varints -> numbers (zigzag for sint)
  const out = []; let p = s;
  while (p < e) {
    let v = 0, sh = 0, c;
    do { c = b[p++]; v += (c & 127) * 2 ** sh; sh += 7; } while (c & 128);
    out.push(zig ? (v % 2 ? -(v + 1) / 2 : v / 2) : v);
  }
  return out;
}
function* blocks(file) {   // -> decoded PrimitiveBlock buffers
  const fd = fs.openSync(file, 'r'), hdr = Buffer.alloc(4);
  try {
    for (let pos = 0; ;) {
      if (fs.readSync(fd, hdr, 0, 4, pos) < 4) return;
      const hl = hdr.readUInt32BE(0), h = Buffer.alloc(hl); fs.readSync(fd, h, 0, hl, pos + 4);
      let type = '', size = 0;
      for (const [f, , v] of fields(h)) { if (f === 1) type = h.toString('utf8', v[0], v[1]); if (f === 3) size = v; }
      const blob = Buffer.alloc(size); fs.readSync(fd, blob, 0, size, pos + 4 + hl);
      pos += 4 + hl + size;
      if (type !== 'OSMData') continue;
      let data = null;
      for (const [f, , v] of fields(blob)) {
        if (f === 1) data = blob.subarray(v[0], v[1]);
        else if (f === 3) data = zlib.inflateSync(blob.subarray(v[0], v[1]));
        else if (f === 4 || f === 7) throw new Error('pbf: lzma/zstd blobs not supported');
      }
      if (data) yield data;
    }
  } finally { fs.closeSync(fd); }
}
function blockInfo(b) {   // string table, groups, coordinate scaling
  const st = [], groups = []; let gran = 100, lato = 0, lono = 0;
  for (const [f, , v] of fields(b)) {
    if (f === 1) for (const [g, , s] of fields(b, v[0], v[1])) { if (g === 1) st.push(b.toString('utf8', s[0], s[1])); }
    else if (f === 2) groups.push(v);
    else if (f === 17) gran = v; else if (f === 19) lato = v; else if (f === 20) lono = v;
  }
  return { st, groups, gran, lato, lono };
}
const tagsOf = (st, ks, vs) => { const t = {}; for (let i = 0; i < ks.length; i++) t[st[ks[i]]] = st[vs[i]]; return t; };

// ---------- boundary (.poly) ----------
function readPoly(txt) {   // -> [{ ring: [[lon,lat]...], hole }]
  const rings = [], L = txt.split(/\r?\n/).map((s) => s.trim());
  for (let i = 1; i < L.length; i++) {
    if (!L[i] || L[i] === 'END') continue;
    const r = { hole: L[i].startsWith('!'), ring: [] };
    for (i++; i < L.length && L[i] !== 'END'; i++) { const [x, y] = L[i].split(/\s+/).map(Number); r.ring.push([x, y]); }
    rings.push(r);
  }
  return rings;
}
// point-in-boundary by scanline: for a latitude, the sorted longitudes where each region's rings cross it (even-odd
// over all of a region's rings = outer minus holes). Rows are cached: squares in one grid row share them.
const ROWS = new Map();
function rowX(y, polys) {
  const key = y.toFixed(7); let r = ROWS.get(key);
  if (!r) {
    r = polys.map((p) => { const xs = []; for (const { ring } of p) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y)) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
    } return xs.sort((a, b) => a - b); });
    ROWS.set(key, r);
  }
  return r;
}
const inRow = (xs, x) => { let a = 0, z = xs.length; while (a < z) { const m = (a + z) >> 1; if (xs[m] < x) a = m + 1; else z = m; } return a % 2 === 1; };
// a square is "covered" if a 7x7 sample of points (edges included) all lie inside some region's boundary
const covered = (box, polys) => { for (let a = 0; a <= 6; a++) { const R = rowX(box[0] + ((box[2] - box[0]) * a) / 6, polys);
  for (let c = 0; c <= 6; c++) { const x = box[1] + ((box[3] - box[1]) * c) / 6; if (!R.some((xs) => inRow(xs, x))) return false; } } return true; };

// ---------- cutting ----------
// kind 'r': ways whose highway tag is a class the simulator drives (= osmQuery), + all their nodes (with tags)
// kind 'b': ways with a building tag, with geometry (= way["building"];out geom)
function cut(files, polys, kind, opt) {
  const g = GRID[kind], want = kind === 'r' ? (t) => !!OSM_CLASS[t.highway] : (t) => t.building !== undefined;
  const t0 = Date.now(), log = (m) => console.log(`[${kind === 'r' ? 'roads' : 'buildings'} ${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
  // pass 1: the wanted ways (deduped across overlapping extracts)
  const ways = [], seen = new Set(); let need = new Float64Array(1 << 22), nn = 0;
  for (const file of files) for (const b of blocks(file)) {
    const B = blockInfo(b);
    for (const gr of B.groups) for (const [f, , v] of fields(b, gr[0], gr[1])) {
      if (f !== 3) continue;
      let id = 0, ks = [], vs = [], refs = [];
      for (const [h, , w] of fields(b, v[0], v[1])) {
        if (h === 1) id = w; else if (h === 2) ks = packed(b, w); else if (h === 3) vs = packed(b, w); else if (h === 8) refs = packed(b, w, true);
      }
      const t = tagsOf(B.st, ks, vs);
      if (!want(t) || seen.has(id)) continue;
      seen.add(id);
      for (let i = 1; i < refs.length; i++) refs[i] += refs[i - 1];
      ways.push({ id, refs: Float64Array.from(refs), t });   // typed: millions of buildings fit
      if (nn + refs.length > need.length) { const x = new Float64Array(Math.max(need.length * 2, nn + refs.length)); x.set(need); need = x; }
      for (const r of refs) need[nn++] = r;
    }
  }
  need = need.subarray(0, nn).sort();
  let u = 0; for (let i = 0; i < nn; i++) if (!i || need[i] !== need[i - 1]) need[u++] = need[i];
  need = need.slice(0, u);
  log(`${ways.length.toLocaleString()} ways, ${u.toLocaleString()} nodes needed`);
  // pass 2: those nodes' coordinates (+ tags for roads: signals, stops, crossings). PBF nodes are sorted by id within
  // a file, so a pointer walks the sorted wanted list in step - no lookups.
  const lat = new Int32Array(u), lon = new Int32Array(u), got = new Uint8Array(u), ntags = new Map();
  for (const file of files) {
    let j = 0;
    for (const b of blocks(file)) {
      const B = blockInfo(b);
      const take = (id, la, lo, t) => {
        while (j < u && need[j] < id) j++;
        if (j >= u || need[j] !== id || got[j]) return;
        got[j] = 1;
        lat[j] = Math.round((B.lato + B.gran * la) / 100); lon[j] = Math.round((B.lono + B.gran * lo) / 100);   // 1e-7 deg
        if (t && kind === 'r') ntags.set(j, t);
      };
      for (const gr of B.groups) for (const [f, , v] of fields(b, gr[0], gr[1])) {
        if (f === 2) {   // dense nodes
          let ids = [], las = [], los = [], kv = null;
          for (const [h, , w] of fields(b, v[0], v[1])) {
            if (h === 1) ids = packed(b, w, true); else if (h === 8) las = packed(b, w, true); else if (h === 9) los = packed(b, w, true);
            else if (h === 10 && kind === 'r') kv = packed(b, w);
          }
          let id = 0, la = 0, lo = 0, q = 0;
          for (let i = 0; i < ids.length; i++) {
            id += ids[i]; la += las[i]; lo += los[i];
            let t = null;
            if (kv) { for (; kv[q] !== 0 && q < kv.length; q += 2) (t || (t = {}))[B.st[kv[q]]] = B.st[kv[q + 1]]; q++; }
            take(id, la, lo, t);
          }
        } else if (f === 1) {   // plain nodes (rare)
          let id = 0, la = 0, lo = 0, ks = [], vs = [];
          for (const [h, , w] of fields(b, v[0], v[1])) {
            if (h === 1) id = w % 2 ? -(w + 1) / 2 : w / 2; else if (h === 2) ks = packed(b, w); else if (h === 3) vs = packed(b, w);
            else if (h === 8) la = w % 2 ? -(w + 1) / 2 : w / 2; else if (h === 9) lo = w % 2 ? -(w + 1) / 2 : w / 2;
          }
          take(id, la, lo, ks.length ? tagsOf(B.st, ks, vs) : null);
        }
      }
    }
  }
  const idx = (id) => { let a = 0, z = u - 1; while (a <= z) { const m = (a + z) >> 1; if (need[m] < id) a = m + 1; else if (need[m] > id) z = m - 1; else return got[m] ? m : -1; } return -1; };
  log(`${got.reduce((s, x) => s + x, 0).toLocaleString()} node positions read`);
  // ways -> every square one of their segments touches (closed boxes, a hair of slack: a superset is harmless, the
  // page trims to the asked box itself; a miss would drop a road)
  const cells = new Map(), E = 2e-7;
  for (let w = 0; w < ways.length; w++) {
    const W = ways[w]; W.ix = Int32Array.from(W.refs, idx);
    const mine = new Set();
    for (let s = 1; s < W.ix.length; s++) {
      const a = W.ix[s - 1], c = W.ix[s];
      if (a < 0 || c < 0) continue;   // a node beyond the extract (road leaving the area): that segment isn't here
      const la0 = Math.min(lat[a], lat[c]) / 1e7, la1 = Math.max(lat[a], lat[c]) / 1e7, lo0 = Math.min(lon[a], lon[c]) / 1e7, lo1 = Math.max(lon[a], lon[c]) / 1e7;
      for (let i = Math.floor((la0 - E) / g); i <= Math.floor((la1 + E) / g); i++) for (let k = Math.floor((lo0 - E) / g); k <= Math.floor((lo1 + E) / g); k++) {
        const bx = cellBox(i, k, g);
        if (la1 + E >= bx[0] && la0 - E <= bx[2] && lo1 + E >= bx[1] && lo0 - E <= bx[3]) mine.add(i + ',' + k);
      }
    }
    for (const key of mine) { if (!cells.has(key)) cells.set(key, []); cells.get(key).push(w); }
  }
  // every square inside the boundary gets a file - empty ones too (water, parks): "nothing here" is an answer
  let ext = [90, 180, -90, -180];
  for (const p of polys) for (const r of p) for (const [x, y] of r.ring) ext = [Math.min(ext[0], y), Math.min(ext[1], x), Math.max(ext[2], y), Math.max(ext[3], x)];
  const st = { written: 0, kept: 0, partial: 0, cmp: [], bytes: 0 };
  const mtime = opt.date / 1000, F = (v) => +(v / 1e7).toFixed(7);
  fs.mkdirSync(OSM_DIR, { recursive: true });
  for (let i = Math.floor(ext[0] / g); i * g < ext[2]; i++) for (let k = Math.floor(ext[1] / g); k * g < ext[3]; k++) {
    const box = cellBox(i, k, g);
    if (!covered(box, polys)) { if (cells.has(i + ',' + k)) st.partial++; continue; }
    const ws = (cells.get(i + ',' + k) || []).map((w) => ways[w]).sort((a, b) => a.id - b.id);
    const els = [];
    if (kind === 'r') {
      const ns = new Set(); for (const W of ws) for (const j of W.ix) if (j >= 0) ns.add(j);
      for (const j of [...ns].sort((a, b) => need[a] - need[b])) {
        const n = { type: 'node', id: need[j], lat: F(lat[j]), lon: F(lon[j]) };
        if (ntags.has(j)) n.tags = ntags.get(j);
        els.push(n);
      }
      for (const W of ws) els.push({ type: 'way', id: W.id, nodes: Array.from(W.refs).filter((r, q) => W.ix[q] >= 0), tags: W.t });
    } else for (const W of ws) {
      const ok = Array.from(W.ix).filter((j) => j >= 0); if (ok.length < 2) continue;
      const la = ok.map((j) => lat[j]), lo = ok.map((j) => lon[j]);
      els.push({ type: 'way', id: W.id, bounds: { minlat: F(Math.min(...la)), minlon: F(Math.min(...lo)), maxlat: F(Math.max(...la)), maxlon: F(Math.max(...lo)) },
        nodes: Array.from(W.refs).filter((r, q) => W.ix[q] >= 0), geometry: ok.map((j) => ({ lat: F(lat[j]), lon: F(lon[j]) })), tags: W.t });
    }
    const file = cacheFile(osmCellQuery(box, kind === 'r' ? 0 : 2));
    if (!opt.force && dataTime(file) > opt.date) {   // a live answer with newer data: keep it, compare
      try { st.cmp.push(compare(JSON.parse(fs.readFileSync(file, 'utf8')).elements, els, box)); } catch (e) {}
      st.kept++; continue;
    }
    const body = JSON.stringify({ version: 0.6, generator: `traffic98 osmcut (${opt.src})`,
      osm3s: { timestamp_osm_base: new Date(opt.date).toISOString().replace(/\.\d+Z$/, 'Z'), copyright: 'The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.' }, elements: els });
    fs.writeFileSync(file + '.tmp', body); fs.renameSync(file + '.tmp', file);   // never a half-written square
    fs.utimesSync(file, mtime, mtime);
    st.written++; st.bytes += body.length;
  }
  log(`${st.written.toLocaleString()} squares written (${(st.bytes / 1e6).toFixed(0)} MB), ${st.kept} newer live squares kept, ${st.partial} edge squares left to Overpass`);
  return st;
}
// the date of the OSM data in a cache file (Overpass's timestamp_osm_base) - NOT the file time: a backup Overpass
// mirror can answer today with a database months old (seen: June 2026 data served in December). 0 = none/unknown.
function dataTime(file) {
  try {
    const fd = fs.openSync(file, 'r'), b = Buffer.alloc(600), n = fs.readSync(fd, b, 0, 600, 0); fs.closeSync(fd);
    const m = /"timestamp_osm_base":\s*"([^"]+)"/.exec(b.toString('utf8', 0, n));
    return m ? Date.parse(m[1]) || 0 : 0;
  } catch (e) { return 0; }
}
function compare(live, mine, box) {   // live Overpass square vs the cut one: way ids + node positions
  const W = (a) => new Map(a.filter((x) => x.type === 'way').map((x) => [x.id, x])), N = (a) => new Map(a.filter((x) => x.type === 'node').map((x) => [x.id, x]));
  const lw = W(live), mw = W(mine), ln = N(live), mn = N(mine);
  let moved = 0, tagd = 0; for (const [id, n] of ln) { const m = mn.get(id); if (m && (Math.abs(m.lat - n.lat) > 2e-7 || Math.abs(m.lon - n.lon) > 2e-7)) moved++; }
  for (const [id, w] of lw) { const m = mw.get(id); const o = (t) => JSON.stringify(Object.entries(t || {}).sort()); if (m && o(m.tags) !== o(w.tags)) tagd++; }
  return { box: box.join(','), liveWays: lw.size, cutWays: mw.size, onlyLive: [...lw.keys()].filter((id) => !mw.has(id)).length,
    onlyCut: [...mw.keys()].filter((id) => !lw.has(id)).length, nodesMoved: moved, tagsDiffer: tagd };
}

// ---------- main ----------
async function download(url, to) {
  if (fs.existsSync(to) && Date.now() - fs.statSync(to).mtimeMs < 20 * 3600e3) return;   // fetched today already
  console.log('downloading', url);
  const r = await fetch(url, { headers: { 'User-Agent': 'traffic98/0.1 (personal hobby traffic simulator)' } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const total = +r.headers.get('content-length') || 0, out = fs.createWriteStream(to + '.part'); let got = 0, last = 0;
  for await (const c of r.body) {
    if (!out.write(c)) await new Promise((ok) => out.once('drain', ok));
    got += c.length; if (got - last > 50e6) { last = got; console.log(`  ${(got / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`); }
  }
  await new Promise((ok, no) => out.end((e) => (e ? no(e) : ok())));
  if (total && fs.statSync(to + '.part').size !== total) throw new Error(url + ': download cut short, run again');
  fs.renameSync(to + '.part', to);
}
async function main() {
  const a = process.argv.slice(2), dir = path.join(__dirname, 'data', 'geofabrik');
  const opt = { force: a.includes('--force'), keep: a.includes('--keep'), roadsOnly: a.includes('--roads-only') };
  const files = [], polys = [], names = []; let date = 0;
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--file') { files.push(a[++i]); names.push(path.basename(a[i])); }
    else if (a[i] === '--poly') polys.push(readPoly(fs.readFileSync(a[++i], 'utf8')));
    else if (!a[i].startsWith('--')) {
      const base = 'https://download.geofabrik.de/' + (a[i].includes('/') ? a[i] : 'north-america/us/' + a[i]), nm = path.basename(a[i]);
      const pbf = path.join(dir, nm + '-latest.osm.pbf'), poly = path.join(dir, nm + '.poly');
      await download(base + '-latest.osm.pbf', pbf); await download(base + '.poly', poly);
      files.push(pbf); polys.push(readPoly(fs.readFileSync(poly, 'utf8'))); names.push(nm);
    }
  }
  if (!files.length || files.length !== polys.length) {
    console.log('usage: node osmcut.js virginia maryland district-of-columbia   |   --file x.osm.pbf --poly x.poly'); process.exit(1);
  }
  for (const f of files) date = Math.max(date, fs.statSync(f).mtimeMs);
  // the extract's own timestamp (osmosis_replication_timestamp in the header) beats the file time
  for (const f of files) { const t = headerTime(f); if (t) date = Math.min(date, t); }
  opt.date = date; opt.src = 'Geofabrik ' + names.join(' + ') + ' ' + new Date(date).toISOString().slice(0, 10);
  console.log(opt.src);
  for (const kind of opt.roadsOnly ? ['r'] : ['r', 'b']) {
    const st = cut(files, polys, kind, opt);
    const bad = st.cmp.filter((c) => c.onlyLive || c.nodesMoved);
    if (st.cmp.length) console.log(`  checked against ${st.cmp.length} live Overpass squares: ${st.cmp.length - bad.length} match exactly` +
      (bad.length ? `; differences (newer edits / Overpass's rule at the edges):\n` + bad.slice(0, 8).map((c) => '   ' + JSON.stringify(c)).join('\n') : ''));
  }
  if (!opt.keep) for (const f of files) if (f.startsWith(dir)) fs.unlinkSync(f);
}
function headerTime(file) {
  const fd = fs.openSync(file, 'r'), h = Buffer.alloc(4); fs.readSync(fd, h, 0, 4, 0);
  const hl = h.readUInt32BE(0), hb = Buffer.alloc(hl); fs.readSync(fd, hb, 0, hl, 4);
  let size = 0; for (const [f, , v] of fields(hb)) if (f === 3) size = v;
  const blob = Buffer.alloc(size); fs.readSync(fd, blob, 0, size, 4 + hl); fs.closeSync(fd);
  for (const [f, , v] of fields(blob)) if (f === 3) {
    const d = zlib.inflateSync(blob.subarray(v[0], v[1]));
    for (const [g, , w] of fields(d)) if (g === 32) return w * 1000;   // osmosis_replication_timestamp (s)
  }
  return 0;
}

module.exports = { cacheFile, GRID, cellBox };
if (require.main === module) main().catch((e) => { console.error(e.message || e); process.exit(1); });
