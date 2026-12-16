# Pick the direction in one click (write-up only, nothing built)

2026-12-16. Justin asked for this after the re-ranking bench (sandbox/benchrank2.js) showed no program can pick
the right one of the four road directions much better than the current first guess (37% at best), while the right
direction is among the four on 85% of his 139 hand views. So let the person pick, and make that one click.

## What the person sees

When a camera has no hand view yet, the camera window shows four small copies of the live picture in a 2 x 2 grid.
Each copy has the road map drawn over it as it would look if the camera faced one of the four suggested directions
(campose.js `camPriors`, the same list the road guess already uses). Each copy also gets a compass arrow, and hovering
over a copy shows its arrow on the map from the camera's spot.

- Click the copy whose roads line up with the picture: that direction is set and saved as a hand view.
- If none line up: click **None of these** under the grid. That opens **Point where it looks...** (one more click on the
  map), exactly as today.
- If the picked direction is close but a little off: the existing **Point where it looks...** turns it
  (pointbench2: 12/14 within 10 deg). No search runs after a pick: a narrow paint re-search after a right-heading
  click drifted (calbench NOTES.md line 46: 9/14 within 10 deg against 12/14 for plain turning).

Mock-ups, drawn offline from this morning's video with the bench's road lines (green bar = the direction of
Justin's own hand view; the real panel would have no green bar):

- `mock-rt1-33rd.png` (RT 1 at 33rd St): only copy 2 lines up with the divided road. An easy pick.
- `mock-lee-hwy-harrison.png` (Lee Hwy at N Harrison St): copies 1, 3 and 4 all show a long straight road, because
  a straight road and its reverse draw almost the same lines. The map arrow on hover is what tells them apart
  (which side the cross street and the shops are on). This is the hard case and the reason for the arrow.

## Clicks, measured on the 139 hand views

Where the right direction (within 30 deg of the hand view) sits in the four suggestions:

| | all 139 | highway 73 | intersection 52 | PTZ 14 | still match today (44) |
|---|---|---|---|---|---|
| suggestion 1 (shown first) | 51 (37%) | 30 | 15 | 6 | 13 |
| suggestion 2, 3 or 4 | 67 (48%) | 37 | 23 | 7 | 21 |
| none of the four | 21 (15%) | 6 | 14 | 1 | 10 |

Clicks to get every one of the 139 views pointed the right way (heading within 30 deg):

- **One-click panel:** 0 when suggestion 1 is right, 1 for suggestions 2 to 4, 2 for none of these
  (None of these, then the map). 0 x 51 + 1 x 67 + 2 x 21 = **109 clicks, under 1 per camera**.
- Point where it looks on every wrong first guess (today): 2 x 88 = 176 clicks.
- Edit > Try another direction, stepping through the same list (today, 2 clicks a step through the menu), then
  Point where it looks if none fit: 80 + 44 + 96 + 168 = 388 clicks.

Honest catch: the four suggestions follow the roads, not the exact aim. Of the 118 picks, 49 land within 10 deg of
the hand view and 69 are 10 to 30 deg off and would want a nudge with Point where it looks (2 more clicks). With
every nudge taken that is 109 + 138 = 247 clicks: more clicks than Point where it looks alone (176), but each step
is recognising a picture rather than knowing where on the map the camera looks. Intersections miss most (14 of 52
have no right suggestion), because those cameras often look across the junction rather than down a road.

## How it would be built on what exists (nothing changed yet)

- The list: `CP.camPriors(cam, net, g).slice(0, 4)` and `CP.camPriorPose(..., i, list)`, already used for the dimmed
  road guess (`s.estP`). Today Edit > Try another direction (69fbd08, `dirAlts` / `useDirAlt`) cycles paint-fit
  alternatives instead, which need the aerial photo and daylight; the road list needs neither.
- The copies: the current video frame drawn into four small canvases, with road lines projected through each
  candidate pose (the same projection the overlay uses, as in calbench `overlaylib.js`).
- The click: the same path as `useDirAlt` and the Point where it looks click handler: `setCamModel(p, W, H)`, mark
  the view `manual`, `saveViews`. Tilt, zoom and height stay at the road kind's defaults, as for the road guess.
- When it shows: only for a camera with no hand view, and only when opened (never on its own, never covering a lined-up
  camera). A saved view that the moved check still matches keeps coming back as today. Edit > Pick a direction... opens
  it again later.
- Night: the copies still work (road lines over a dark picture are harder to judge), so the panel says so and offers
  to wait for daylight.

The counts come from `clicks.js` here (same heading test as sandbox/benchstale.js: all 139 hand views, road map from
data/handbench/osm), the mock-ups from `mock.js` here.
