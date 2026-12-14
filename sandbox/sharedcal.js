// Shared camera calibrations: data/shared-calib.json ships with the site, so every copy of the map (PC, phone,
// anyone's) starts with the cameras already lined up. Each entry is the same object saveViews keeps in
// localStorage 'twin:<camera name>' (all lon/lat, so it works on any device), plus sharedT = when it was shared.
// The PC is where cameras get set up; the phone uses those settings:
//   sync   : on the PC (serve.js) every calibration save also goes into data/shared-calib.json (a few seconds later,
//            merged server-side: newest per camera wins, cameras from another browser are kept).
//   publish: File > Publish camera calibrations to phone - commits that file and pushes; GitHub Pages rebuilds in ~1 min.
//   load   : on page load a shared calibration replaces this browser's copy unless this browser's is a hand-made
//            one that is at least as new. Phone auto-calibrations never block the PC's settings.
//   share  : on the phone / GitHub Pages, File > Share downloads the file instead.
(() => {
  const URL_ = 'data/shared-calib.json';
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const hasCal = (o) => o && ((o.views && o.views.some((v) => v && v.cam)) || o.cam || o.trim);
  const stamp = (o) => (o && (o.savedT || o.sharedT)) || 0;
  const isPC = () => !window.T98_STATIC && location.protocol !== 'file:';

  window.sharedCalLoad = async () => {
    let S;
    try { const r = await fetch(URL_, { cache: 'no-cache' }); if (!r.ok) return 0; S = await r.json(); } catch (e) { return 0; }
    let n = 0;
    for (const [name, o] of Object.entries(S.cams || {})) {
      const k = 'twin:' + name, cur = read(k);
      // keep ours only if it is the same shared copy or newer, or a hand-made one at least as new as the shared one
      if (cur && stamp(cur) >= stamp(o) && (cur.sharedT || cur.manual)) continue;
      try { localStorage.setItem(k, JSON.stringify(o)); n++; } catch (e) { break; }   // storage full: stop quietly
    }
    // "Video on map" (0 = Off: a camera the PC user could not line up). The phone always follows the PC;
    // a PC browser keeps its own slider value once it has one.
    for (const [name, o] of Object.entries(S.cams || {})) {
      if (o.op == null) continue;
      const k = 'camOp:' + name;
      if (!isPC() || localStorage.getItem(k) === null) try { localStorage.setItem(k, String(o.op)); n++; } catch (e) { break; }
    }
    if (n && typeof camMarks === 'function') camMarks();   // recolour the map icons
    return n;
  };

  const collect = () => {
    const t = Date.now(), cams = {};
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith('twin:')) continue;
      const o = read(k); if (!hasCal(o)) continue;
      const name = k.slice(5), op = localStorage.getItem('camOp:' + name);
      cams[name] = { ...o, sharedT: o.savedT || o.sharedT || t };
      if (op !== null) cams[name].op = +op; else delete cams[name].op;
    }
    return { t, cams };
  };
  const post = async (body) => {
    const r = await fetch('/sharedcal', { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };

  // PC: debounced write after each calibration save
  let syncT = 0;
  window.sharedCalSync = () => {
    if (!isPC()) return;
    clearTimeout(syncT);
    syncT = setTimeout(() => post(collect()).catch((e) => console.warn('sharedcal sync', e)), 4000);
  };

  window.sharedCalPublish = async () => {
    if (!isPC()) return alert('Publishing works from the PC version (Traffic98 launcher). Set cameras up there.');
    try {
      clearTimeout(syncT);
      const w = await post(collect());
      const r = await fetch('/sharedcal/publish', { method: 'POST' }), p = await r.json();
      if (!p.ok) return alert('Saved ' + w.n + ' calibrations to the project, but publishing failed:\n' + p.error);
      alert(p.same ? `Phone already has these ${w.n} camera calibrations - nothing new to publish.`
        : `Published ${w.n} camera calibrations (commit ${p.commit}). The phone site updates in about a minute; reload it there.`);
    } catch (e) { alert('Publish failed: ' + (e.message || e)); }
  };

  window.sharedCalExport = async () => {
    const body = collect(), n = Object.keys(body.cams).length;
    if (!n) return alert('No camera calibrations saved in this browser yet.');
    if (isPC()) {
      try { await post(body); return alert(`Shared ${n} camera calibrations: saved to the project as ${URL_}. Use File > Publish camera calibrations to phone to send them out.`); }
      catch (e) { /* fall through to a download */ }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(body)], { type: 'application/json' }));
    a.download = 'shared-calib.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    alert(`Downloaded ${n} camera calibrations as shared-calib.json. Send that file over to get it published for everyone.`);
  };

  sharedCalLoad();
})();
