# Calibration bench — status (2026-12-10, ~00:30 ET)

Bench: 42 cams captured (frames + aerial + OSM roads + Justin's saved hand calibration as truth).
`node bench.js <algo>` / `bash run.sh <algo> 4` (TRUST=1 = only the 16 cams whose hand cal still matches the view).
Tools: diag.js (paint score: truth vs found), diag2.js (dense gradient score), dbg.js (polar seeds), viz.js + sheet.py (overlay sheets).

## Findings
1. **ALL frames were captured at night.** Every result below is night-only; not representative of the daytime ~65%.
2. 26/42 saved calibrations no longer match the live view (PTZ moved / preset changed) — moveCheck flags them. Only 16 are usable truth.
3. **Hand-calibrated camera positions sit 10–35 m from the listed camera spot** (Burke 11 m, N Glebe 36 m, RT 50 34 m, Wilson 28 m, S Glebe 26 m...).
   The shipped chain locks position at the listed spot (posErr 1 m), so it cannot reach the right answer on those cams. Likely a big part of the 5-min manual fix.
4. Night, paint score (shipped): prefers a wrong pose over the hand cal on 15/16. base = 0/16, ~35 s per cam.
5. Dense gradient score (dense.js) prefers the hand cal over base's answer 12/15 locally, but globally wrong poses still beat truth at night.
6. Polar one-pass heading sweep (polar.js): ~1 s coarse, ~7 s total; finds the right heading when tilt/zoom are right (Veitch), but 0/16 end-to-end at night even with true position.

## Next
- Recapture in daylight (capture.js via browser, same truth.json) and rerun base / polarCal / dense.
- Free the position (search ±40 m, or one click on the pole) — test on day frames.

## Daylight rerun (2026-12-10 ~15:00 ET)
Night data moved to data_night/ raw_night/ results_night/ (trusted_night.json). Day capture = 24 cams; 14 trusted
(RT 50 + Gallows changed preset since last night). unpack.py = data -> raw.
- base (shipped): 0/14 OK, ~26 s/cam. baseTruthPos (given the TRUE position + height): still 0/14 (2 within 10 px).
  -> position is not the main blocker in daylight either.
- diag.js (paint score): prefers a wrong pose over the hand cal on 13/14 in DAYLIGHT. The score is the failure,
  not the search and not night. Polishing from the hand cal drifts 10-20 px.
- diag2.js (dense gradient score): prefers hand cal on 7/13; polish-from-truth drift <=9 px on 9/13. Better judge,
  still not decisive. polarTruthPos 0/14.
Conclusion: matching video against the aerial cannot reliably tell right from wrong on these cams with either score.
Next idea: geometry from car MOTION (vanishing point of traffic flow -> pitch/roll/focal; flow direction vs OSM road
bearings -> heading), then aerial match only for the final few-px polish. Needs ~30 s clips per cam (capture.js: more frames).

## Learned matcher test (2026-12-10 ~15:40 ET, daylight)
Justin calibrates by eye with the sliders (warp pins unused). Test: render aerial into the camera (rend.js, no mask),
match video<->render with SuperPoint+LightGlue ONNX (local-work/models/splg.onnx, CPU ~1.3 s/pair), RANSAC ground
homography (lgtest.py). Render at the hand pose lines up visibly with the video (rendcheck.png).
- Strong consistent matches (15-108 inliers) on ~5/14: Highland, Kirkwood, Burke, N Ft Myer, Key Bridge (+S Glebe weak);
  still matches with yaw off 8-20 deg / zoom x1.3 / pitch +6 on those. Inliers sit 10-40 px (640-wide) from the hand
  cal (hand cal itself ~15 px off at Highland crosswalk, so not all of that is matcher error).
- ~9/14 get <8 inliers: 320x240 frames are too low-res. Next: use native-resolution still (capture already saves it).
Product idea: rough slider set by Justin -> "Snap" button: render-match-homography refine loop.

## Direction test (2026-12-10, dirbench.js / dirrank.py / pointbench*.js, 14 trusted cams)
- Paint fit's best heading right (<=25 deg) on 4/14. Right heading is among the distinct alternatives (fit>=0.3, >30 deg apart, top 6 by fit) on 10/14, at rank 1,1,1,2,2,3,4,4,5,5.
- SuperPoint+LightGlue inliers vs aerial render do NOT pick direction (3/14; 2/14 with wider view) - 320x240 too coarse.
- Given the right heading (+-15 deg click), just rotating the auto pose gets 12/14 within 10 deg; a narrow paint re-search drifts (9/14).
- Shipped 69fbd08: Edit > Try another direction cycles the alternatives.

## Motion-first rethink (2026-12-13 evening, night clips)
60 s clips of the 14 trusted cams (clips/, ffmpeg -c copy from VDOT HLS, 320x240 15 fps). KLT tracks: motion.py.
Tools: trails.py (light-trail sheet), motion.py (tracks + VPs), audit.py (truth vs tonight's traffic), birdseye.py,
stage.py (staged VP->map solve), speedcue.py. Python venv: local-work/.venv (numpy, opencv-headless).
1. Traffic vanishing point is cheap and solid: 300-1300 straight tracks/cam/min; main VP sits within ~2 deg of the hand
   horizon on the cams whose hand cal still holds. Horizon (tilt+roll for a given zoom) can come from video alone.
2. TRUTH AUDIT: only 3/14 hand cals put tonight's cars on OSM roads running along them (Highland, Burke, N Ft Myer).
   Others: cars drive across roads (US 1 13% along, VA 236 4.1 13%) or view no longer matches (I-66 0.10, Key Br 0.25).
   -> PTZ cams were re-aimed since 12-10. The bench was grading against stale answers, and in the product any
   calibration silently goes stale when VDOT moves a camera. Re-aim detection is a first-class requirement.
3. stage.py (VP rotation + road-band/direction search over zoom/height/position): heading right at Highland (-1.4 deg)
   but zoom collapses to the widest setting (everything shrinks onto the road). Score prefers wrong over truth on
   Burke and Wilson. Same failure class as paint score: map-fit alone does not fix scale/zoom.
4. Speed as scale cue: x2 zoom error -> ~x1.7 speed error (Highland/Burke); real speeds vary +-30%, so weak alone.
Conclusion: zoom/scale is the unidentified quantity. Literature-standard answer (Dubska 2014, Sochor 2017,
BrnoCompSpeed): VP1 from motion + VP2 from edges perpendicular to travel (car fronts/backs by day, headlight PAIRS
at night) -> focal from orthogonality; scale from vehicle size. Map only for heading + position (stop lines / cross
traffic as along-road anchor).


## Arlington I-66/395 hand-set set (2026-12-13 night)
- truth_arl.json = 33 cams / 41 hand views from sandbox/data/shared-calib.json (manual views only; I-66 MM 64-75, I-395 MM 6-9, 14th St bridge, Glebe/I-395 ramp).
- caprun.js = headless Edge over raw CDP (browser_exec harness kills the tab during the synchronous road build). VGIN aerial tiles were 500ing, so groundFor is stubbed to [] (no paint points; motion bench doesn't need them). Road capture occasionally returns 0 roads (area-load order) - rerun that cam alone, it then works.
- getclips.py -> arl/clips/*.npy, 60 s @15 fps, all 33 OK. ovl.js/ovl.py -> arl/ovl{0..3}.png (OSM edges through hand views over the night trail map).
- Night of 12-13 the scene is snowy: the trail map (max-median) saturates, so the overlay check is only a rough eyeball and audit.py verdicts are all 'doubt' (thresholds + snow noise) - not trustworthy tonight. Re-capture clips in daylight/no snow before scoring.
- Eyeball read of ovl: clearly lined up ~10 (395 6.2, 395 8.7 v2, 66.1, 67.8, 69.4, 69.8, 70.3 EB, Sycamore ramp, 74.9, 71.7 rough); roughly right ~13; unclear/off ~10 (PTZ may have moved since hand set).

## 2026-12-14 - first aim on a never-seen view (the remaining hole)
- fovbench.js (position + height known, search yaw/pitch/zoom from paint): 0/24 cams within tolerance; fov ratio median 1.07 but yaw often 90-170 deg off. Paint alone can't pick the heading on a new view.
- Angle-normalised miss cap (LC.ANG experiment): no better; reverted, linecal.js unchanged.
- Mode y (truth pitch/zoom/roll given, yaw-only search): see results; cost at truth vs found shows the score itself prefers wrong headings on several cams.
- Traffic vanishing point vs true horizon (vpcheck.py, 13 daylight Arlington cams whose view still matches the hand-cal still): |hz| median 4.2 deg, only 38% within 2 deg. Not good enough to pin pitch.
- dayclips.py: 40 s daylight clips + same-view check (14/33 Arlington hand cams still match their calibration still).
- Conclusion: revisits are solved (0.00 deg drift); new views still need a person (or a known preset) - automatic first aim needs a new signal (e.g. heading prior from the listed road + direction of travel), not more tuning.

## 2026-12-16 - road heading prior + seamless placement (sandbox/campose.js, posetest.js)
- The new signal the 12-14 conclusion asked for: camPriors() lists the headings along the roads at the camera's listed spot, both ways, the road its name lists first (route numbers and abbreviations folded: "I-395 / MM 8.7 / NB" -> 395, "Army Navy Dr at South Eads St" -> army navy, eads), each looked ~80 m ahead along connected road pieces so a curve gives the heading the camera sees. camClass() picks freeway (h 19, pitch 17, fov 65) or street (h 10, pitch 22, fov 75) from the median of Justin's hand-set views.
- posetest.js (gate): 139 hand-set views on 128 cams in shared-calib.json (143 across its git history); 34 sit inside the bundled OSM areas. Hand heading within 30 deg: first 21%, first two 50%, first four 65%, any 68%. The misses look across a junction, not along a road. NB/SB/EB/WB in the name does not say which way along the road the camera looks (checked: no better than a coin), so both directions are kept.
- On the PC: `node posetest.js` also scores every area serve.js has cached (data/osmcache); `--fetch` with serve.js running fetches the rest. Some hand views are stale (PTZ moved since, see dayclips: 14/33 Arlington still matched), so the all-views number is a floor.
- Use: (1) an uncalibrated camera is drawn at once at the top prior, dimmed 55%, never saved, no s.camP (twin, live counts, PTZ watch ignore it; s.estP). (2) The paint match searches +-20 deg around the top 4 road headings first (aimGuided); >= 45% fit is taken, else the old blind full circle; a guided fit >= 25% stays as the better rough placement. (3) Every machine aim glides 0.7 s (ease in-out; position/height/tilt/roll linear, yaw the short way, zoom geometric) by moving the canvas source in place; new pictures fade in. Hand edits still follow at once.
- Not measured here (no browser / aerial access in that session): how often the guided paint search lands >= 45% on new cams vs the blind one. Next bench: fovbench with p0 from camPriorPose instead of truth position + blind yaw.

## 2026-12-16 (night) - Justin's first night test of the auto-placement branch
- Seen: good views knocked off at dark, pictures vanishing, "moved" whenever a car passes, first aims failing, slow.
- Cause 1 (old, made visible tonight): the move check correlated the WHOLE edge thumbnail, and the frame-to-frame "jump" test used the same; one car's headlights (big bright blobs, strongest edges in the frame) sank it. A "jump" took the picture off the map (hideHeld) and started a paint re-aim on a night frame, saved as the view in use. Fix (linecal.js moveCheck/thumbCompare): edges capped at their 90th percentile + 4x3 tile vote: a move needs >= 70% of tiles with detail displaced or lost (or 60% agreeing on one shift). movebench.js (real feed frames, synthetic headlights): night false alarms 17-22/24 -> 1-2/24; pans/zooms still 24/24 day and night. linecaltest has a night case (old detector: 6/6 false alarms; new 0-1/6).
- Cause 2: night itself. calref night pictures are as bright as day (mean 76-165, lit highways), so darkness is judged by the sun (sunAlt < -4, as the reference bank already did) or a black frame (mean < 45). At night: no frame-to-frame move counted, no paint re-aim, no machine aim saved; a saved view that matches still comes back; the held picture stays on the map dimmed. First aims at night try the road directions only and show the result dimmed, unsaved; background cameras retry by day.
- Cause 3 (this branch): road estimates competed with lined-up cameras: the window's estimate footprint could hide fleet cameras under it, and estimates took live video slots. Now lined-up cameras win both.
- Load: with no hand view, a machine aim made at night is not used over one made by day.
- Speed: the blind circle after a failed road-guided search runs one mast height (10 m street / 15 m freeway) instead of two.

## Looking at the aims on real pictures (2026-12-16, no browser available in the cloud session)
`overlay.js` + `overlay.py` draw the road map through a camera pose onto the saved reference pictures (data/calref);
`osmaim.js` + `aimdraw.py` re-run the guided aim (road headings +-20 deg, mast locked) against lane lines drawn from
the road map (the aerial photo host is blocked in the cloud session) and put picture | saved aim | new aim side by side.
Only 11 of the 61 reference pictures have road data in the bundled areas (I-66 near Rosslyn, Lee Hwy, Glebe Rd).
- Several saved machine aims are plainly off on their own picture (I-66 MM 74.3 WB day, MM 74.6 EB).
- The guided aim's zoom search (x3) ran to the 115 deg cap on every picture: the paint score always prefers a wider
  view. x1.6 (CAMPOSE.ZOOM) gave 94 and 78 deg on the two freeway pictures and lined the lanes up by eye.
- Road-map lane lines are good enough on freeways (direction and curve right) and poor at street intersections
  (OSM centre lines and lane counts are too rough there). Used only when the aerial photo fails or shows < 300 points.
- I-66 MM 74.9 WB: the new search is worse than the saved aim (still runs to the zoom cap). Not solved.
- VDOT freeway pictures carry a compass letter bottom-left (E, SE, ...). It agreed with only 2 of 10 hand-set
  views within 45 deg, so it is not used (it may be the preset's label, not where the camera points now).
