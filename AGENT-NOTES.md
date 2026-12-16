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
- **2026-12-16, Hermes (traffic):** compared the sim against real detectors (`sens-*.xml`) and HCM numbers with
  `local-work/_pat.js` (virtual loops: flow, speed, density, headways, lane use, arterial stops; summary with
  `python _patrep.py <prefix>`) and `local-work/_cap.js` (capacity lab on textbook roads). Three fixes in net.js:
  1. Freeway merges: no stop-short-of-the-node (`exitRoom`) at flow nodes. A merge was discharging ~1300 veh/h/lane
     (real ~1900). 2+1->2 merge 1686 -> 3426 veh/h.
  2. Desired speed: freeway v0 = limit x 1.10 +- 0.10 (was limit +- 15%). Real free flow is ~69-70 mph median.
     Plain-lane capacity is now 2390 veh/h (HCM 2400 at 70 mph FFS).
  3. Keep-right bias (asymmetric MOBIL, `LC_BIAS` 0.2) on motorway/trunk.
  Full demand, 15 min, congested lane-minutes before -> after: I-395 12.3 -> 5.5%, Houston 15.1 -> 0%, LA 43.5 -> 16.1%,
  I-66 13.6 -> 1.0%. Peak lane flow 1224 -> ~1700 (real peaks 1680-1790). Trips done +5-23%. 0 collisions.
  Still open: I-395 and LA jam at lane drops (60-66% of freeway time is slow). Check whether those drops are real or
  OSM artifacts. Arterials run slow too (mean 9-15 km/h, 47-64% of time stopped; real ~25-40 km/h).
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

### 2026-12-16 ~04:00 UTC - Claude (camera branch `claude/camera-auto-projection`)
sandbox/twinui.js only: no move check after dark (view kept until daylight); machine aims at the zoom search's widest
(>= 113.5 deg) dropped at load, even a camera's only one; one map picture per camera (the background copy of the open
camera never draws); a picture reaches at most 250 m from its camera; Edit > Point where it looks... now also works on
a road or night guess (heading and tilt aimed at the click) and saves it as a hand view. No traffic files touched.
Next phase (Justin, 03:51Z): PTZ cameras should swing their map picture round with the camera on their own.

- 2026-12-16 (Hermes): twinui.js relocFromBank now returns null in drive mode (window.DRIVE.on) - the 50 MB on-device matcher was running out the phone tab mid-drive. camfleet.js caps drive mode at 6 attached / 3 live cameras, 5 s keep. Please keep both guards when merging.
