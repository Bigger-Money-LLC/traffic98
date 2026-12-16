// grabhand.js - collect real pictures (and the roads around them) for every camera Justin lined up by hand, so the
// automatic aim can be built and scored against his hand views on a machine that cannot reach the camera feeds.
//   node grabhand.js            one still picture per hand-view camera, now (run it once by day and once at night)
//   node grabhand.js --osm      also save the roads around each camera (needs serve.js running; once is enough)
//   node grabhand.js --only "I-66"   just the cameras whose name contains this
//   node grabhand.js --clip     also save a few seconds of each camera's live video (data/handbench/clips/*.ts), so
//                               the bench can follow moving cars: which way the road runs and which side drives away
// Writes data/handbench/<camera>__<time>_<day|night>.<jpg|png> and data/handbench/osm/<camera>.json (roads only,
// trimmed to +-450 m), plus data/handbench/index.json. Reads data/shared-calib.json and data/camcache.json.
// Pictures are public VDOT stills; nothing is sent anywhere. Skips a camera it already grabbed in the last 2 hours.
'use strict';
const fs = require('fs'), path = require('path');
const argv = process.argv.slice(2), flag = (k) => argv.includes(k), opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const DATA = path.join(__dirname, 'data'), OUT = path.join(DATA, 'handbench'), OSMD = path.join(OUT, 'osm');
fs.mkdirSync(OSMD, { recursive: true });
const key = (n) => String(n).replace(/[^A-Za-z0-9]+/g, '_').slice(0, 80);
const norm = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const shared = JSON.parse(fs.readFileSync(path.join(DATA, 'shared-calib.json'), 'utf8')).cams;
const cc = JSON.parse(fs.readFileSync(path.join(DATA, 'camcache.json'), 'utf8'));
const list = cc.cams || cc.t || [];
const byName = new Map(); for (const c of list) if (c.n) byName.set(norm(c.n), c);
const hand = Object.entries(shared).filter(([n, c]) => (c.views && c.views.length ? c.views : [c]).some((v) => v.manual && v.cam))
  .filter(([n]) => !opt('--only') || n.includes(opt('--only')));
const idxF = path.join(OUT, 'index.json'), index = fs.existsSync(idxF) ? JSON.parse(fs.readFileSync(idxF, 'utf8')) : {};

async function still(c) {   // the agency's still picture, retried a few times
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(c.im, { headers: { 'User-Agent': 'traffic98/0.1 (personal hobby traffic simulator)' }, signal: AbortSignal.timeout(20e3) });
      if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length > 2000) return b; }
    } catch (e) { /* retry */ }
    await sleep(1500);
  }
  return null;
}
async function getText(u) { const r = await fetch(u, { headers: { 'User-Agent': 'traffic98/0.1 (personal hobby traffic simulator)' }, signal: AbortSignal.timeout(20e3) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); }
async function clip(c) {   // the newest 2-3 pieces of the camera's live stream (each a few seconds), joined: plain MPEG-TS
  let u = c.v, pl = await getText(u);
  if (/#EXT-X-STREAM-INF/.test(pl)) {   // a list of qualities: take the first one
    const v = pl.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#')); if (!v) return null;
    u = new URL(v, u).href; pl = await getText(u);
  }
  const segs = pl.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).slice(-3);
  const parts = [];
  for (const sg of segs) {
    const r = await fetch(new URL(sg, u).href, { headers: { 'User-Agent': 'traffic98/0.1 (personal hobby traffic simulator)' }, signal: AbortSignal.timeout(30e3) });
    if (r.ok) parts.push(Buffer.from(await r.arrayBuffer()));
  }
  const b = Buffer.concat(parts); return b.length > 20000 ? b : null;
}
async function roads(c) {   // roads around the camera through serve.js (its Overpass race + cache), roads only
  const d = 0.0042, bbox = [c.la - d, c.lo - d * 1.3, c.la + d, c.lo + d * 1.3].map((x) => +x.toFixed(5));
  const r = await fetch('http://localhost:8098/osm?bbox=' + bbox.join(','), { signal: AbortSignal.timeout(120e3) });
  if (!r.ok) throw new Error('osm HTTP ' + r.status);
  const j = await r.json(), els = j.elements || [];
  const ways = els.filter((e) => e.type === 'way' && e.tags && (e.tags.highway || e.tags.railway || e.tags.bridge));
  const need = new Set(ways.flatMap((w) => w.nodes || []));
  const nodes = els.filter((e) => e.type === 'node' && (need.has(e.id) || (e.tags && (e.tags.highway || e.tags.crossing))));
  return { bbox, osm: { ...j, elements: [...nodes, ...ways] } };
}

(async () => {
  // time of day by this computer's clock (Justin's, Eastern): dawn 6-9, day 9-16, dusk 16-18, night otherwise. --slot x overrides.
  const hour = new Date().getHours(), si = process.argv.indexOf('--slot');
  const slot = si > 0 ? process.argv[si + 1] : hour >= 6 && hour < 9 ? 'dawn' : hour >= 9 && hour < 16 ? 'day' : hour >= 16 && hour < 18 ? 'dusk' : 'night';
  let got = 0, clips = 0, miss = [];
  for (const [name] of hand) {
    let c = byName.get(norm(name));
    const at = shared[name].at;   // renamed in the feed: the listed camera within 40 m of where it was
    if (!c && at) { let bd = 40; for (const q of list) { const dm = Math.hypot((q.lo - at[0]) * 86700, (q.la - at[1]) * 111200); if (dm < bd && q.im) { bd = dm; c = q; } } }
    if (!c) { miss.push(name + ' (not in camera list)'); continue; }
    const e = index[name] || (index[name] = { id: c.id, lat: c.la, lon: c.lo, files: [] });
    if (flag('--osm') && !e.osm) {
      try { const o = await roads(c); const f = 'osm/' + key(name) + '.json'; fs.writeFileSync(path.join(OUT, f), JSON.stringify(o)); e.osm = f; console.log('roads   ', name); }
      catch (err) { console.log('roads failed', name, err.message); }
    }
    if (flag('--clip') && c.v && /^https?:/.test(c.v)) {
      const cl = e.clips || (e.clips = []), lc = cl.length ? cl[cl.length - 1].t : 0;
      if (Date.now() - lc >= 2 * 3600e3) {
        try {
          const b = await clip(c);
          if (b) { const t = Date.now(), f = `clips/${key(name)}__${t}_${slot}.ts`; fs.mkdirSync(path.join(OUT, 'clips'), { recursive: true }); fs.writeFileSync(path.join(OUT, f), b); cl.push({ f, t, slot }); clips++; console.log('video   ', name); }
          else miss.push(name + ' (video did not load)');
        } catch (err) { miss.push(name + ' (video: ' + err.message + ')'); }
      }
    }
    const last = e.files.length ? e.files[e.files.length - 1].t : 0;
    if (Date.now() - last < 2 * 3600e3) continue;
    if (!c.im) { miss.push(name + ' (no still picture)'); continue; }
    const b = await still(c);
    if (!b) { miss.push(name + ' (picture did not load)'); continue; }
    const ext = b[0] === 0x89 ? 'png' : 'jpg', t = Date.now(), f = `${key(name)}__${t}_${slot}.${ext}`;
    fs.writeFileSync(path.join(OUT, f), b); e.files.push({ f, t, slot }); got++;
    console.log('picture ', name);
    fs.writeFileSync(idxF, JSON.stringify(index, null, 1));
    await sleep(400);
  }
  fs.writeFileSync(idxF, JSON.stringify(index, null, 1));
  console.log(`\n${got} pictures and ${clips} video clips saved (${slot}) of ${hand.length} hand-view cameras in data/handbench.`);
  if (miss.length) console.log('Skipped:\n  ' + miss.join('\n  '));
})().catch((e) => { console.error('grabhand:', e.message); process.exit(1); });
