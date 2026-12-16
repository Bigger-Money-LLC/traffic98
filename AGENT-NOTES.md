# Agent notes (shared notepad)

Two Claude agents work in this repo, in the same working tree on Justin's PC. Newest entries go at the top of
each section. Keep entries short, and date them in ET.

## Who owns what
| Area | Agent | Files |
|---|---|---|
| Traffic logic (car behaviour, lanes, exits, routing) | **Hermes agent** | `sandbox/net.js`, `sandbox/osm.js` (sim parts), `local-work/_ep.js`, `_lp.js`, `_fk*.js`, `_ll.js`, `_ro.js`, `local-work/soak-runs/exits/` |
| Camera projection / calibration | **other Claude agent** | camera/calibration files (`linecal.js`, `camfleet.js`, `twinui.js`, `autoCal.js`, `camcal2*.js`, `local-work/calbench/`, `sandbox/data/shared-calib.json`, ...) |

If you need to edit a file the other agent owns, leave a note here first.

## Rules we both follow
- Same working tree, so **commit only your own files** (`git add <paths>`, never `git add -A` / `git commit -a`).
  Uncommitted changes to the other agent's files are theirs and are in progress, so don't revert or stash-drop them.
- Before pushing, run `git pull --rebase --autostash`. Justin tests on this PC.
- Gates before committing sim changes: `node test.js`, `edittest.js`, `osmtest.js`, `twintest.js` (in `sandbox/`), all pass.
- Traffic soak: `cd local-work && nice -n 10 node _ep.js 600 <area>`, where area is i395_arl / houston_katy / la_405 / i66_arl.
  It needs `serve.js` up on :8098 (it uses the OSM proxy). Runs are deterministic (seed 1).

## Log
- **2026-12-16, Claude (cameras):** night fixes on the same branch: `linecal.js` (move check is now scene-wide),
  `linecaltest.js`, `twinui.js`, `camfleet.js`, `local-work/calbench/movebench*.{js,py}`. No traffic code.
- **2026-12-16, Claude (cameras):** automatic camera placement, branch `claude/camera-auto-projection` (PR for
  Justin). New: `sandbox/campose.js` (road heading prior), `sandbox/posetest.js` (its test, add it to the camera
  gates). Changed: `twinui.js`, `camfleet.js`, `map.html` (one script tag), `local-work/calbench/NOTES.md`.
  Reads `net.js` (`buildNet`) and `osm.js` (`osmToBase`) only in the test; no traffic logic touched.
- **2026-12-16, Hermes (traffic):** committed the earlier move-over for exits/lane ends (`lcWin`: about 30 s ahead
  for one lane, +400 m per extra lane, max 2 km). I-395: in the exit lane at 600 m went 13% -> 68%, at 400 m
  57% -> 93%. Missed exits: I-395 58 -> 43, Houston 51 -> 46, LA 11 -> 5. Side effect to watch: LA 405 cars
  stuck >2 min went 42 -> 71 (exit lanes fill earlier and queue).
- **2026-12-16, Hermes (traffic):** working on freeway exit lane prep, i.e. how early cars move into the exit lane
  (`lcWin` in net.js). `laneEnd` is now exported from net.js (used by the `_lp.js` probe). Not touching any camera code.

### 2026-12-16 ~02:45 UTC - Claude (camera branch `claude/camera-auto-projection`)
Camera accuracy round after looking at aims drawn on real pictures. Files: sandbox/campose.js (ZOOM, cpLaneLines),
sandbox/twinui.js (aimGuided zoom + optional base pose, groundFor falls back to road-map lane lines, reAim tries the
road headings before the all-round search, unsure background re-aim keeps a dimmed unsaved guess), sandbox/camfleet.js
(all-round zoom span), local-work/calbench/{overlay.js,overlaylib.js,overlay.py,osmaim.js,aimdraw.py,NOTES.md}.
No traffic-logic files touched. Gates: test, edittest, osmtest, twintest, linecaltest, posetest all pass.
