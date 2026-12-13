// No-PC mode (GitHub Pages / phone): everything serve.js does, done in the page instead, by answering the
// page's own requests to serve.js. Turned on automatically on github.io, or with ?static=1.
//   cams/cam : camera feeds that allow browser access are fetched live (cams.js); the rest come from
//              data/cams-static.json, a snapshot the publish workflow builds. Cached 6 h on the device.
//   osm, geo : answered 404 -> map.html already falls back to calling Overpass / Nominatim directly
//   lastarea : kept on this device (IndexedDB)
//   live     : Maryland CHART feeds block browsers, so empty (with a note)
//   snap     : snapweb.js, the matcher running on this device
window.T98_STATIC = /\.github\.io$/.test(location.hostname) || new URLSearchParams(location.search).has('static');
if (window.T98_STATIC) (() => {
  const idb = (mode, fn) => new Promise((ok, no) => {
    const o = indexedDB.open('traffic98', 1);
    o.onupgradeneeded = () => o.result.createObjectStore('kv');
    o.onerror = () => no(o.error);
    o.onsuccess = () => { const t = o.result.transaction('kv', mode), q = fn(t.objectStore('kv')); t.oncomplete = () => ok(q && q.result); t.onerror = () => no(t.error); };
  });
  const kvGet = (k) => idb('readonly', (s) => s.get(k)).catch(() => null);
  const kvSet = (k, v) => idb('readwrite', (s) => s.put(v, k)).catch(() => null);
  const json = (o, st = 200) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { status: st, headers: { 'Content-Type': 'application/json' } });

  // browser-allowed feeds live; the 511 sites need a per-camera lookup browsers can't make, so they're left out
  const LIVE = ['virginia', 'caltrans', 'ohio', 'london', 'finland', 'hongkong', 'singapore', 'cars-mn', 'cars-co', 'cars-ia', 'cars-in', 'cars-ks', 'cars-ne', 'cars-ma'];
  const ok = (c) => isFinite(c.la) && isFinite(c.lo) && Math.abs(c.la) <= 90 && Math.abs(c.lo) <= 180 && !(c.la === 0 && c.lo === 0);
  let mem = null, pend = null;
  async function allCams() {
    if (mem) return mem;
    if (pend) return pend;
    return (pend = (async () => {
      const old = await kvGet('cams');
      if (old && Date.now() - old.t < 6 * 3600e3) return (mem = old);
      const S = window.T98Cams.SOURCES, cams = [], counts = {}, errors = {};
      await Promise.all([
        ...LIVE.filter((k) => S[k]).map(async (k) => {
          try { const a = (await S[k]()).filter(ok).map((c) => ({ ...c, from: k })); counts[k] = a.length; cams.push(...a); }
          catch (e) { errors[k] = String(e.message || e).slice(0, 120); const o = old && old.cams.filter((c) => c.from === k); if (o && o.length) { cams.push(...o); counts[k] = o.length; } }
        }),
        fetch('data/cams-static.json').then((r) => r.json()).then((j) => { for (const [k, n] of Object.entries(j.counts)) counts[k] = n; cams.push(...j.cams); })
          .catch((e) => { errors.snapshot = String(e.message || e); }),
      ]);
      mem = { t: Date.now(), counts, errors, cams };
      if (cams.length) kvSet('cams', mem);
      return mem;
    })().finally(() => { pend = null; }));
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const u = new URL(url, location.href);
    if (u.origin !== location.origin) return realFetch(input, init);
    const name = u.pathname.split('/').pop();
    try {
      if (name === 'ping') return new Response('traffic98');
      if (name === 'osm' || name === 'geo') return new Response('not here', { status: 404 });
      if (name === 'live') {   // Virginia 511 allows browsers; Maryland CHART does not
        const bbox = (u.searchParams.get('bbox') || '').split(',').map(Number), va = typeof vaTouches === 'function' && vaTouches(bbox);
        const r = va ? await va511Fetch(realFetch) : { cols: {}, errors: [] };
        return json({ events: va ? va511Events(r.cols, bbox) : [], speeds: [], cameras: [],
          errors: r.errors.concat(va ? [] : ['Live incidents work for Virginia on the phone; Maryland (CHART) needs the PC version.']),
          fetched: new Date().toISOString(), source: va ? 'VDOT Virginia 511' : 'none (phone version)' });
      }
      if (name === 'lastarea') {
        if ((init.method || 'GET') === 'POST') { await kvSet('lastarea', init.body); return json('{"ok":1}'); }
        const b = await kvGet('lastarea'); return b ? json(b) : json('{"error":"no saved area yet"}', 404);
      }
      if (name === 'cams') {
        const m = await allCams();
        return json({ v: m.t, counts: m.counts, errors: m.errors, pts: m.cams.map((c) => [+c.lo.toFixed(5), +c.la.toFixed(5), c.v ? 2 : 1]) });
      }
      if (name === 'cam') {
        const m = await allCams(), c = +u.searchParams.get('v') === m.t && m.cams[+u.searchParams.get('i')];
        return c ? json(c) : new Response('camera list changed, reload the page', { status: 409 });
      }
      if (name === 'snap') {
        if (!window.T98Snap) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'snapweb.js'; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
        return json(await window.T98Snap.run(JSON.parse(init.body), (t) => { const e = document.getElementById('twSnapMsg'); if (e) e.textContent = t; }));
      }
    } catch (e) { return json({ ok: false, error: String(e.message || e) }); }
    return realFetch(input, init);
  };
})();
