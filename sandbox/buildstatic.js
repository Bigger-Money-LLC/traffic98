// Builds the no-PC (phone / GitHub Pages) copy of the map into ../_site:
//   the page + its scripts, and data/cams-static.json = a snapshot of the camera feeds a browser is not allowed to
//   read directly (no CORS header). The 511 sites are skipped: each camera needs a lookup the browser can't make.
// The matcher model is added by the workflow (downloaded from its GitHub release, not stored in the repo).
// Run: node sandbox/buildstatic.js   (CI: .github/workflows/pages.yml)
const fs = require('fs'), path = require('path');
const { SOURCES } = require('./cams.js');
const SNAP = ['maryland', 'nyc', 'oregon', 'drivebc', 'newzealand'];
const OUT = path.join(__dirname, '..', '_site');
(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'data'), { recursive: true }); fs.mkdirSync(path.join(OUT, 'models'), { recursive: true });
  for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^_|test|bench|serve|pull|diag|night|build/.test(f) || f === 'map.html') fs.copyFileSync(path.join(__dirname, f), path.join(OUT, f));
  fs.copyFileSync(path.join(__dirname, 'data', 'arlington.js'), path.join(OUT, 'data', 'arlington.js'));
  const SC = path.join(__dirname, 'data', 'shared-calib.json');   // everyone's starting camera calibrations (sharedcal.js)
  if (fs.existsSync(SC)) fs.copyFileSync(SC, path.join(OUT, 'data', 'shared-calib.json'));
  const PM = path.join(__dirname, 'data', 'pole-marks.json');   // pole spots the pick-a-direction panel starts from (twinui.js)
  if (fs.existsSync(PM)) fs.copyFileSync(PM, path.join(OUT, 'data', 'pole-marks.json'));
  const PT = path.join(__dirname, 'data', 'ptz-cams.json');   // cameras marked PTZ to start with (twinui.js, PTZ marks test)
  if (fs.existsSync(PT)) fs.copyFileSync(PT, path.join(OUT, 'data', 'ptz-cams.json'));
  const CR = path.join(__dirname, 'data', 'calref');   // reference pictures the views' re-aim matches against (ENGINE.md L0)
  if (fs.existsSync(CR)) fs.cpSync(CR, path.join(OUT, 'data', 'calref'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'index.html'), '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=map.html"><a href="map.html">Traffic98</a>');
  fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
  const cams = [], counts = {}, errors = {};
  await Promise.all(SNAP.map(async (k) => {
    try { const a = (await SOURCES[k]()).filter((c) => isFinite(c.la) && isFinite(c.lo) && !(c.la === 0 && c.lo === 0)).map((c) => ({ ...c, from: k }));
      counts[k] = a.length; cams.push(...a); }
    catch (e) { errors[k] = String(e.message || e); }
  }));
  fs.writeFileSync(path.join(OUT, 'data', 'cams-static.json'), JSON.stringify({ t: Date.now(), counts, errors, cams }));
  console.log('site built:', fs.readdirSync(OUT).join(' '), '| snapshot cams:', JSON.stringify(counts), Object.keys(errors).length ? 'errors: ' + JSON.stringify(errors) : '');
})();
