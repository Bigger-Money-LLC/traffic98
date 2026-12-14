// Watch one PTZ camera in the real app for hours and log every move and how it was re-aimed (bank / paint / weak /
// known view / failed). Read-only for the project: sharedCalSync is stubbed, and reference pictures are kept in memory
// as data URLs instead of POSTed to data/calref.   node fairwatch.js "<cam name>" <port> <hours>
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const NAME = process.argv[2], PORT = +process.argv[3] || 9350, HOURS = +process.argv[4] || 3;
const fn = NAME.replace(/[^A-Za-z0-9]/g, '_'), OUT = path.join(__dirname, 'fairwatch'), SHOT = path.join(OUT, 'shots');
fs.mkdirSync(SHOT, { recursive: true });
const LOG = path.join(OUT, fn + '.jsonl'), log = (o) => { const l = JSON.stringify({ t: new Date().toISOString(), ...o }); fs.appendFileSync(LOG, l + '\n'); console.log(l.slice(0, 300)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', prof = path.join(process.env.TMPDIR || __dirname, 'fw-prof-' + PORT);
const ed = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--autoplay-policy=no-user-gesture-required',
  '--window-size=1280,800', '--enable-unsafe-webgpu', '--js-flags=--max-old-space-size=4096', 'about:blank'], { stdio: 'ignore' });
let ws, id = 0, sid; const pend = new Map();
const send = (method, params = {}, sessionId) => new Promise((ok, no) => { const i = ++id; pend.set(i, { ok, no }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
const ev = async (expr, timeout = 120000) => {
  const r = await Promise.race([send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sid), sleep(timeout).then(() => ({ timeout: 1 }))]);
  if (r.timeout) throw new Error('eval timeout'); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value;
};
const SETUP = String.raw`
window.sharedCalSync = () => {};   // never write the shared calibration file
window.bankRef = function (s, v, onlyMissing = false) {   // same rules as the app, but the picture stays in memory
  const cv = s.ptzCv; if (!v || !cv || !cv.width || !s.cam) return;
  if (onlyMissing && (v.refAsk || 0) > Date.now() - 600e3) return;
  const slot = sunAlt(s.cam.lon, s.cam.lat) < -4 ? 'night' : 'day';
  if (onlyMissing) { v.refAsk = Date.now(); if (v.refs && v.refs[slot]) return; }
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, y0 = Math.round(cv.height * 0.15) * cv.width * 4;
  let m = 0, q = 0, n = 0; for (let i = y0; i < d.length; i += 28) { const L = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; m += L; q += L * L; n++; }
  if (Math.sqrt(q / n - (m / n) ** 2) < 27) { window.__ev.push({ k: 'bank-refused-blank' }); return; }
  v.refs = { ...(v.refs || {}), [slot]: { u: cv.toDataURL('image/jpeg', 0.85), at: Date.now(), manual: !!v.manual } };
  window.__ev.push({ k: 'banked', cam: s.cam.name, slot, via: v.via || null, manual: !!v.manual }); saveViews(s);
};
window.__ev = [];
const _log = console.log; console.log = (...a) => { if (a[0] === 'reloc' || a[0] === 'reloc skip (picture not clearly this view)') window.__ev.push({ k: 'console', m: a.map((x) => String(x).startsWith('data:') ? 'mem' : String(x)).join(' ').slice(0, 200) }); _log(...a); };
`;
const WATCH = String.raw`
window.__vk = new WeakMap(); let __vn = 0;   // stable id per view object (indexes shift when views are trimmed)
window.__meas = (tag) => {   // save the frame + the pose the app is using; matched offline (no in-page matcher: it froze the page)
  const v = tw.views[tw.vi], cv = tw.ptzCv; if (!v || !v.cam || !cv || !cv.width) return;
  if (!window.__vk.has(v)) window.__vk.set(v, ++__vn);
  window.__ev.push({ k: 'frame', tag, vi: tw.vi, vid: window.__vk.get(v), via: v.via || null, manual: !!v.manual, W: v.W, H: v.H, cam: { ...v.cam }, img: cv.toDataURL('image/jpeg', 0.92) });
};
new MutationObserver(() => { const m = $('twAutoMsg').textContent;
  if (/moved back to a view/.test(m)) setTimeout(() => window.__meas('back'), 1200);
  if (/Touched up/.test(m)) setTimeout(() => window.__meas('touched'), 300);
  if (/^Re-aimed/.test(m)) setTimeout(() => window.__meas('new'), 300);
  if (m) { const v = tw.views[tw.vi];
  window.__ev.push({ k: 'msg', m, vi: tw.vi, n: tw.views.length, via: v && v.via || null, manual: !!(v && v.manual), fit: null }); } })
  .observe($('twAutoMsg'), { childList: true, characterData: true, subtree: true });
setInterval(() => { if (tw.ptz && tw.ptz.gaveUp && !tw.ptz.__gu) tw.ptz.__gu = Date.now();
  if (tw.ptz && tw.ptz.gaveUp && Date.now() - tw.ptz.__gu > 90e3) { tw.ptz.gaveUp = false; tw.ptz.__gu = 0; window.__ev.push({ k: 'harness-cleared-gaveUp' }); } }, 5000);
0`;
(async () => {
  let ver; for (let k = 0; k < 40 && !ver; k++) { await sleep(500); ver = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null); }
  ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => { const o = JSON.parse(m.data); if (o.id && pend.has(o.id)) { const p = pend.get(o.id); pend.delete(o.id); o.error ? p.no(new Error(o.error.message)) : p.ok(o.result); }
    if (o.method === 'Inspector.targetCrashed') log({ k: 'TAB CRASH' });
    if (o.method === 'Debugger.paused') { log({ k: 'HANG-STACK', frames: o.params.callFrames.slice(0, 12).map((f) => `${f.functionName || '(anon)'} ${(f.url || '').split('/').pop()}:${f.location.lineNumber + 1}`) });
      send('Debugger.resume', {}, o.sessionId).catch(() => {}); } };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  sid = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await send('Runtime.enable', {}, sid); await send('Inspector.enable', {}, sid).catch(() => {}); await send('Page.enable', {}, sid);
  await send('Page.navigate', { url: 'http://localhost:8098/map.html' }, sid); await sleep(10000);
  await ev(SETUP + ';0');
  const r = await ev(`(async()=>{await loadAllCams();const T=JSON.parse(localStorage.getItem('twin:'+${JSON.stringify(NAME)})||'null');if(!T)return 'no saved cal';
    const c=T.at||[T.cam.lon,T.cam.lat];const near=CAMS.map((q,i)=>({i,d:Math.hypot((q[0]-c[0])*86000,(q[1]-c[1])*111000)})).sort((a,b)=>a.d-b.d).slice(0,25);
    for(const q of near){const o=await fleetInfo(q.i).catch(()=>null);if(o&&o.name===${JSON.stringify(NAME)}){openCamAt(q.i);return 'opening '+q.i+' views '+(T.views||[]).length;}}return 'not found'})()`);
  log({ k: 'open', r });
  if (!/^opening/.test(r)) { ed.kill(); process.exit(1); }
  for (let k = 0; k < 60; k++) { await sleep(5000); if (await ev(`!!(tw.camP && $('camV').readyState >= 2)`).catch(() => false)) break; }
  // (no snapweb preload: loading it here froze the page; the app loads it on its first reference match)
  await ev(WATCH); log({ k: 'watching', state: await ev(`JSON.stringify({vi:tw.vi,n:tw.views.length,area:camInArea(tw.cam)})`) });
  const end = Date.now() + HOURS * 3600e3; let hb = 0, nshot = 0, nfr = 0, hang = 0; const FR = path.join(OUT, 'frames'); fs.mkdirSync(FR, { recursive: true });
  while (Date.now() < end) {
    await sleep(3000);
    let evs; try { evs = await ev(`window.__ev.splice(0)`, 30000); hang = 0; } catch (e) { log({ k: 'eval-error', e: e.message });
      if (++hang <= 3) { await send('Debugger.enable', {}, sid).catch(() => {}); await send('Debugger.pause', {}, sid).catch((x) => log({ k: 'pause-err', e: x.message })); await sleep(3000); await send('Debugger.disable', {}, sid).catch(() => {}); }
      continue; }
    for (const e of evs) {
      if (e.img) { const f = `${fn}_f${String(++nfr).padStart(4, '0')}.jpg`; fs.writeFileSync(path.join(FR, f), Buffer.from(e.img.split(',')[1], 'base64')); e.img = f; }
      log(e);
      if (e.k === 'msg' && /^Re-aimed|Touched|Could not/.test(e.m) && nshot < 150) {
        // look straight down on the camera's ground picture so alignment with the aerial can be judged
        await ev(`void (()=>{const p=tw.camP;if(!p)return;const c=osmLonLat(A.proj,p.x+Math.cos(p.yaw)*45,p.y+Math.sin(p.yaw)*45);if($('vBld').checked)$('vBld').click();
          map.jumpTo({center:c,zoom:18.4,pitch:0,bearing:0});const w=$('cam');if(w){w.style.left='auto';w.style.right='4px';w.style.top='4px';}
          const m=document.querySelector('.window');if(m&&m!==w)m.style.display='none';})()`).catch(() => {});
        await sleep(4000);   // tiles + overlay redraw
        try { const b = await ev(`JSON.stringify($('cam').getBoundingClientRect())`).then(JSON.parse);
          const s = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }, sid); void b;
          const f = `${fn}_${String(++nshot).padStart(3, '0')}.jpg`; fs.writeFileSync(path.join(SHOT, f), Buffer.from(s.data, 'base64')); log({ k: 'shot', f });
        } catch (err) { log({ k: 'shot-error', e: err.message }); }
      }
    }
    if (Date.now() - hb > 600e3) { hb = Date.now();
      log({ k: 'hb', s: await ev(`JSON.stringify({vi:tw.vi,n:tw.views.length,held:!!tw.ptz.held,lost:!!tw.ptz.lost,gaveUp:!!tw.ptz.gaveUp,vt:$('camV').currentTime|0,rs:$('camV').readyState,heap:(performance.memory&&performance.memory.usedJSHeapSize/1e6|0)})`).catch((e) => e.message) }); }
  }
  log({ k: 'done' }); ed.kill(); process.exit(0);
})().catch((e) => { log({ k: 'fatal', e: String(e.stack || e) }); ed.kill(); process.exit(1); });
