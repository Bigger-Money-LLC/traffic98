# Traffic98 — design doc (working title)

City-scale microscopic traffic simulator that overlays any web map (Google Maps first).
Goal: let an engineer (Justin) spot intersections that fail *because of their design*.
Hobby project. UI: Windows 98 look, nothing "modern AI app".

Status: design phase. Build order is bottom-up: single-car logic → test tracks → one
neighborhood → all of DC → freeways + MD/VA cordon → map overlay.

---

## 1. Principles
- Every vehicle simulated everywhere (no meso fallback). Level-of-detail is rendering only.
- Deterministic given a seed: same morning replays exactly, so design changes are comparable.
- Calibrated, not "exact": show per-intersection confidence; validate with GEH < 5 on 85% of counted links.
- Design flaws show at every demand level → run demand at 80/100/120% stress tests.

## 2. Vehicle state
| Group | Fields |
|---|---|
| Physical | lane id, position `s` along lane, speed, accel, length, type |
| Route | edge list, required lane for next turn, distance to next turn |
| Driver profile | v0 factor, T, s0, a, b, politeness p, gap acceptance, yellow aggressiveness, block-box compliance |
| Mental state | mode (follow / lane-change / wait-turn / stopped-red / merging), wait timer, reaction-delay buffer |

Driver profile sampled per vehicle at spawn (heterogeneity is required for realistic jams).

## 3. Longitudinal: IDM + delay + noise
```
dv/dt = a [ 1 - (v/v0)^4 - (s*/s)^2 ]
s*    = s0 + v·T + v·Δv / (2·sqrt(a·b))
```
| Param | Distribution (initial guess, to calibrate) |
|---|---|
| v0 | speed limit × N(1.05, 0.10) |
| T | 1.0–1.8 s |
| s0 | 1.5–2.5 m |
| a | 1.0–2.0 m/s² (trucks ~0.5) |
| b | 1.5–2.5 m/s² |
| reaction delay | 0.3–1.0 s (driver acts on leader state from t − τ) |
| accel noise | small Gaussian, per step |

Hard braking cap (emergency ~ 7–8 m/s²) so delayed reactions stay collision-free; log any overlap as an engine bug.

## 4. Lateral: MOBIL
- Incentive: `ã_c − a_c + p·[(ã_n − a_n) + (ã_o − a_o)] > Δa_th`
- Safety: new follower `ã_n > −b_safe`
- **Discretionary**: standard MOBIL.
- **Mandatory** (route needs another lane): urgency rises as distance-to-turn shrinks → lower Δa_th,
  smaller accepted gaps, slow down to find a gap, finally stop and wait. If still impossible:
  **miss the turn and reroute**.
- Lane change takes ~2–4 s of lateral motion (occupies both lanes briefly) — affects followers in both.

## 5. Intersections
- **Junction internals**: each movement is a curved connector lane; turn speed limited by radius
  (v ≈ sqrt(a_lat · R), a_lat ~ 2–3 m/s²). Connectors crossing = conflict points; right-of-way decides who goes.
- **Queue discharge**: tune profiles to hit ~2 s start-up lost time and 1.9–2.1 s headways
  (1,800–1,900 veh/h/lane). Gate test before any map work.
- **Yellow (dilemma zone)**: stop if distance > v²/(2·b_comf) (adjusted by aggressiveness), else go.
  Small share runs early red.
- **Permissive left**: critical gap ~4–5.5 s (per driver), follow-up ~2.2 s; 1–2 "sneakers" clear on yellow/red.
- **Right on red**: only where allowed (DC bans many); full stop + gap check.
- **Stop control**: two-way → gap acceptance; all-way → first-arrived first-served.
- **Don't block the box**: compliant drivers wait for storage space past the junction;
  non-compliant share enters anyway → gridlock emerges naturally.

## 5b. Grade separation (overpasses, tunnels, stacked roads) — core rule, not a feature
**Two roads are connected only if the graph says so. Drawing over each other means nothing.**
- **Topology from shared nodes only.** OSM ways connect only where they share a node. Never create a junction from
  lines that merely cross on the map. The network builder never computes geometric intersections to create junctions.
- **Cars never interact spatially.** Leaders, gaps, merges, conflicts all come from the lane graph (same lane, connector
  conflict points inside a junction). No 2D "nearby cars" lookup anywhere in the engine — that's the bug that would make
  a car on a bridge brake for a car underneath. If a spatial index is ever needed (picking, rendering), key it by level.
- **Conflict points only inside a junction.** Connector-vs-connector crossings are computed within one junction's
  footprint, never across separate junctions or levels.
- **Every edge carries a level:** OSM `layer` (default 0), `bridge=*` (+), `tunnel=*` / `covered` (−), plus
  interchange ramps inheriting a gradual level between their ends. Used for draw order, picking and display only.
- **Elevation for physics:** grade matters (trucks on ramps, sag at underpass). Terrain from USGS 3DEP; bridge decks
  interpolated straight between the abutments, tunnels below the ground surface. Grade feeds into acceleration
  (a −= g·sinθ). Later, not in the first build.
- **Rendering:** draw in level order — tunnels faded/dashed under everything, ground roads, then bridges with a dark
  edge "shadow" so the overpass reads clearly on the satellite view. Cars inherit their edge's level, so a car under a
  bridge is hidden/faded, and clicking picks the topmost level.
- **Data checker (runs on import, results in a list the user can click through):**
  1. Two ways cross geometrically, no shared node, same level, neither bridge/tunnel → **"possible missing junction"**
     (or missing bridge tag). Highlight it; it's usually an OSM mistake.
  2. Shared node where one way is a bridge/tunnel and the other isn't (and it isn't the bridge's end) → **"suspicious
     junction"**, likely bad data.
  3. Ramp connecting different levels — normal, no flag.
- **Test locations (DC):** Dupont Circle (Connecticut Ave underpass below the circle), Thomas Circle (Massachusetts
  Ave underpass), Third Street Tunnel / I-395 under the Mall, 14th St bridges + I-395 ramps, Springfield
  Interchange "Mixing Bowl" (stacked ramps, worst case). Gate: through-traffic in the tunnel never stops for the circle's
  signals and vice versa.
- **Sandbox gate (first network build):** figure-8 track with a bridge at the crossing. Both loops run at full jam density
  with zero interaction at the crossing; same track with the bridge removed (shared node) must become a junction.

## 5c. Signal timing estimation (how engineers time a light; used wherever real plans aren't published)
Sources: ITE change-interval formula (as used in VDOT TE-306.1, MoDOT EPG 902.23), MUTCD 4I.06 ped timing,
FHWA Signal Timing Manual (FHWA-HOP-08-024). US rules; other countries need a rule pack (see end).
**Step 1 — Phasing (who moves together), from OSM geometry + estimated demand:**
- Standard US layout = NEMA dual-ring, 8 phases: through+right on 2/4/6/8, lefts on 1/3/5/7; a barrier separates
  main street from side street.
- Left turn mode per approach:
  - **Permissive** (yield to oncoming) by default.
  - **Protected/permissive** (green arrow, then flashing yellow arrow) when there's a left-turn lane and
    left volume × opposing volume > ~50,000 (1 opposing lane) / ~100,000 (2+), with ≥2 lefts per cycle.
  - **Protected only** when the product is far higher (~150,000 / 300,000), or 3+ opposing lanes, or high speed
    (~45 mph+), or poor sight distance.
  - **Split phasing** (each side gets its own turn) when lefts share a lane with throughs and are heavy, or the
    approaches are offset.
- Right on red allowed unless signed/banned by local rule (DC bans it at many intersections; data from OSM/city).
- Leading pedestrian interval (walk starts 3–7 s before the parallel green) where the city uses them (DC widely,
  UNVERIFIED how widely).
**Step 2 — Change intervals (fixed by physics, the most standardized part):**
- **Yellow** Y = t + v / (2a + 2Gg): t = 1 s, a = 3.05 m/s² (10 ft/s²), G = grade, v = 85th-percentile approach
  speed (~speed limit + 5 mph if unknown). Clamp 3–6 s. 25 mph → 3.0 s, 35 → 3.6 s, 45 → 4.3 s, 55 → 5.0 s.
- **All-red** R = (W + L) / v: W = stop line to far side of the far crosswalk, L = 6.1 m (20 ft). Typically 1–2 s.
**Step 3 — Pedestrian minimums (often what sets the green on wide streets):**
- Walk ≥ 7 s (4 s allowed at low ped volume). Flashing Don't Walk = crossing distance / 1.07 m/s (3.5 ft/s);
  use 0.85 m/s (2.8 ft/s) near senior housing/hospitals. Phase green must cover walk + clearance (on ped recall
  downtown; only when pushed in the suburbs).
- Driver minimum green otherwise ~5–15 s by approach type.
**Step 4 — Cycle length (Webster):** C = (1.5·L + 5) / (1 − Y)
- L = lost time ≈ 4 s per phase in the sequence, Y = sum over critical phases of (demand / saturation flow).
- Clamp 60–120 s; up to 150–180 s on big suburban arterials at peak. Short downtown grids run short cycles
  (60–100 s). If Y ≥ ~0.9 → oversaturated: use the max cycle and flag the junction (that's a finding, not a bug).
**Step 5 — Splits:** green time shared in proportion to each critical phase's demand/saturation ratio, then raised
  to the ped and driver minimums.
**Step 6 — Coordination (corridors and grids):**
- Signals within ~0.5 mi run as a system: one common cycle (the longest any member needs; members within 10–15 s).
- Offsets so a platoon leaving one light arrives on green at the next: offset = distance / progression speed
  (≈ speed limit) in the peak direction. Two-way arterials: compromise bandwidth; short-block grids: simultaneous
  or alternating offsets. Downtown grids (DC) = fixed-time coordinated with ped recall.
**Step 7 — Control type:**
- **Fixed-time:** CBD/grids.
- **Actuated** (suburban): side street only gets green when a detector sees a car; phases skip when empty; green
  extends per car up to a max: min green ~5–10 s, passage (gap-out) ~2–3 s, max green ~1.25–1.5× the computed
  split. Main street rests in green. Coordinated-actuated = actuated inside a fixed cycle (most US arterials).
- **Time-of-day plans:** AM peak / midday / PM peak / night / weekend; late night may run free or flash.
  (Justin confirms from driving: timing visibly changes by time of day in parts of DC.) Estimator builds one plan per
  period from that period's demand: typical windows ~6–9:30 AM, 9:30 AM–3:30 PM, 3:30–7 PM, 7–10 PM, 10 PM–6 AM
  (UNVERIFIED, local plans vary). Peak plans: longer cycle, more green + offsets for the peak direction (inbound AM,
  outbound PM); off-peak: shorter cycle, two-way balanced; night: short cycle / actuated / flash. Plan switch takes
  a cycle or two of "transition" where coordination is off — model it, drivers notice it.
- **Not just signals change by time of day — the road itself does:** rush-hour parking bans that turn the curb lane
  into a travel lane, rush-hour turn bans, reversible lanes, one-way-at-rush-hour roads (DC has all of these, e.g.
  Rock Creek Pkwy / Canal Rd; specifics UNVERIFIED). Read OSM `*:conditional` tags (`oneway:conditional`,
  `parking:*:conditional`, `turn:lanes:conditional`, `access:conditional`); the lane graph is a function of sim clock.
**Rule packs by country (UNVERIFIED details):** UK/Europe use red+amber before green, fixed 3 s amber, "intergreen"
instead of all-red, no turn on red; Canada/Australia variations. Same pipeline, different constants.
**In the sim:** every estimated signal is badged "timing estimated" (11e), editable in a *Signal Timing...* dialog
(ring diagram + green bars, 98 style). Gate: on the sandbox signal track, the estimator's timing for a given demand
must keep delay near Webster's minimum and clear the queue every cycle when Y < 0.9.

## 6b. Lane blockages (double parking, crashes, stopped buses, work zones)
- **One object type: `Obstruction`** = {lane(s), from–to position, start time, duration, kind, salience}. Kinds: double-parked
  car/delivery truck, rideshare pickup, stopped bus, disabled vehicle, crash, work zone, police stop on shoulder.
  Shoulder kinds block nothing but still cause gawking (6c).
- **In the engine it's a parked "ghost car" (speed 0) in that lane.** IDM already makes drivers stop behind it; no
  new physics.
- **Getting around it = mandatory lane change.** The urge to change grows as the blockage gets closer (MOBIL bias, larger
  as distance shrinks); near the end, drivers accept smaller gaps and nose in, and cooperative drivers in the next lane
  let them in. Cars that can't get out stop and wait behind it (that's the real queue).
- **One-lane street, double-parked car (very DC):** drivers cross the center line when the oncoming gap is big enough
  (gap acceptance per driver, like a permissive left). Opposing traffic is slowed/blocked while they pass.
- **Partial blockage** (car sticking half into the lane, truck door open): lane stays open, but drivers slow (narrower
  effective lane → lower comfortable speed) instead of changing lanes.
- **Where they come from:**
  - **Manual (the main engineer tool):** right-click a lane → *Place obstruction...* dialog (kind, length, duration).
    "What if a delivery truck parks here at 8 AM?" is the classic question.
  - **Random generator (background realism):** per curb segment, a rate that depends on land use (restaurants/shops
    from OSM points of interest, no loading zone), time of day (deliveries mid-morning, rideshare at night near bars),
    with a duration distribution (deliveries ~2–15 min). Seeded so runs replay exactly.
  - **Scheduled:** buses stopping in-lane at real stops on real schedules (WMATA GTFS). Work zones from DDOT permits
    and crash hot spots from DC open crash data are candidates (UNVERIFIED: check what's public and current).
- **Validation gate (freeway capacity remaining with an incident; HCM values from memory, VERIFY before use):**
  2 lanes: shoulder ~0.81, 1 lane blocked ~0.35. 3 lanes: shoulder ~0.83, 1 blocked ~0.49, 2 blocked ~0.17.
  The sim's capacity drop must emerge from lane changing + gawking, not be hard-coded.

## 6c. Rubbernecking (slowing for things that don't affect you)
- **Attractions** = anything worth looking at: crash, police stop (flashing lights = high salience), disabled car, tow
  truck, odd event. Every obstruction is also an attraction; shoulder events are attraction-only.
- **Visibility zone:** lanes within a radius (scaled by salience) that can actually see it: same level ±1 and
  **including the opposite direction** (the crash on the other side of the divided highway is the classic case).
  This is the ONE spatial lookup allowed in the engine (exception to 5b's "graph only" rule), and it's level-aware,
  so a crash on the bridge isn't visible from the tunnel below.
- **Per-driver curiosity trait** (another z-score, like aggression). Inside the zone a curious driver:
  lowers desired speed (×0.6–0.9 by curiosity and salience), keeps a longer gap, reacts slower (eyes off the road),
  drives a bit sloppier. Effect fades back to normal over a few hundred meters past it.
  Uncurious drivers barely change. The slowdown then spreads backward through normal car following, same as the ring jam.
- **Move-over laws** (VA/MD/DC): drivers next to a stopped emergency vehicle on the shoulder move over a lane or slow
  down. That's real lane-level behavior, separate from curiosity: mandatory-ish lane change away from the shoulder.
- **Calibration target:** empirical studies report large capacity drops in the *non-incident* direction from gawking
  (a helicopter study, Knoop et al., ~2008–09, reported very large drops; exact figures UNVERIFIED, look up).
- **Shows up in the UI:** gawk zone drawn as a dotted outline around the attraction; driver properties panel gets a
  *Curiosity* slider; clicking a car shows "rubbernecking" when it's in a zone.

## 6d. Sun glare (time of day + time of year)
- **Sun position** from lat/lon + date + clock time (standard NOAA solar position formulas, no data needed; DST handled
  by using real timezone). Gives sun azimuth + elevation for every sim second. Sim clock gains a **date**, not just a time.
- **Glare test per lane, per moment:** glare when the sun is low (elevation ~0–25°, worst under ~10°) AND roughly
  ahead (within ~±25–30° of the lane's driving direction). Strength = more as the sun is lower and more dead-ahead.
  Below the horizon or behind you = nothing. Precompute per edge per sim-minute (sun moves slowly) → cheap.
- **Blocked by buildings/terrain:** downtown, buildings shade the low sun most of the time. First version: horizon check
  along the sun direction using building heights (OSM `height`/`building:levels`, DC open 3D building data is a candidate,
  UNVERIFIED) + 3DEP terrain. Streets that line up with sunrise/sunset still get it ("DC-henge" days on east–west streets).
  Trees ignored at first.
- **Weather gate:** glare only on clear days. Scenario setting (clear / overcast) at first; later historical cloud cover.
- **Glare is a short spike, not a constant state (Justin: good drivers see it coming).** Per-driver state machine:
  1. **Anticipate:** most drivers put on sunglasses / drop the visor *before* the glare starts when it's predictable
     (sun low ahead, turning toward it, familiar commute). Prepared share and how early = per-driver trait
     (commuters on their usual route ~always prepared; visitors/inattentive less).
  2. **Surprise hit** (unprepared, turning a corner into the sun, reflected glare from 6e): brief blind spike
     ~0.3–1 s → big reaction delay + ease off the gas for that moment; then they mitigate within a couple of seconds.
  3. **Mitigated:** small residual only (slightly lower speed, slightly longer gap). Worst case left = sun right
     behind a signal head, where the visor can't block the sun without blocking the light.
  Net effect per lane comes mostly from the few unprepared drivers + transition moments, not everyone slowing the
  whole time. Reflected glare (6e) is naturally brief: the beam sweeps past as the car moves.
- **What it does during the spike** (per-driver sensitivity: age, eyes): lower desired speed, longer following gap,
  slower reaction, more sloppiness → same mechanics as rubbernecking (6c).
  **At signals it's worse:** a washed-out signal head → slower start on green (bigger lost time) and late/hard stops
  or more red-running on yellow. Sun dead-behind the signal head is the worst case.
- **The commuter pattern falls out for free:** inbound to DC from VA in the morning = eastbound into the rising sun
  (I-66, Rt 50, Constitution Ave); outbound in the evening = westbound into the sunset. Which weeks it's bad shifts
  through the year and jumps with DST — exactly the thing an engineer would want to see.
- **Calibration:** studies tie glare to more crashes and slower speeds; magnitudes UNVERIFIED, look up before tuning.
- **UI:** date picker next to the clock; small sun icon showing azimuth/elevation; glare-affected lanes get a yellow
  hatched overlay; clicking a car shows "sun glare". A "sweep the year" mode plays one rush hour across every week.

## 6e. Reflected glare (glass buildings)
Yes, modelable; it's mirror geometry. Real cases: 20 Fenchurch St "Walkie-Talkie" (London), Vdara (Las Vegas),
Disney Concert Hall (LA had to dull panels). Same math as the FAA's solar-panel glare checks near airports.
- **Facades = wall planes** from building footprints × height. Most are vertical, so the mirror flips only the sun's
  azimuth across the wall's facing direction; reflected elevation = sun elevation. Low sun → low reflected beam → hits
  drivers, same time-of-day pattern as direct glare but from unexpected directions (from the side or *behind-you* sun
  bouncing back into your face).
- **Hit test:** driver gets reflected glare when (a) the line of sight to the wall stays within the forward view
  (~±30°), (b) that sightline lands on the glass part of the wall (below roof height), and (c) it lines up with the
  mirrored sun direction within ~0.5° (sun's disk) plus a few degrees of spread for imperfect / slightly bowed glass.
  Concave or curved glass focuses it (special case, later). Reflected beam blocked by other buildings → ray check.
- **Weaker than direct sun:** glass reflects roughly 10–30% specularly (coated low-e more), so it uses a lower strength
  than 6d but the same driver effects. Numbers UNVERIFIED.
- **Which buildings are glass (the hard part):**
  1. OSM tags where present (`building:material=glass`, `building:facade:material`) — sparse.
  2. Manual: click a building → *Facade...* dialog (glass curtain wall / partly glass / masonry, per side). For a
     study area that's quick; the engineer usually knows or can look.
  3. Heuristic default for unknowns = not mirror-like, so we never invent glare. Optionally flag tall modern office
     buildings (NoMa, Navy Yard, Wharf, Rosslyn, Tysons) as "probably glass, please confirm".
- **Glare Finder (the payoff):** offline sweep over the year (sun position every ~10 min of daylight) × glass walls ×
  nearby lanes → list of "this lane, these weeks, this time of day, from this building". That surfaces the spots you'd
  never expect on paper. Results feed the sim as precomputed per-lane glare schedules, so the live sim stays cheap.
  Also works as a what-if: add a proposed glass building → see which roads it hits.

## 6f. Weather (visibility, grip, and who adapts)
Justin drives all day around DC: he's the subject-matter check for every behavior here.
- **Two physical effects, applied per lane (weather can vary across the map):**
  1. **Grip (μ):** sets the real braking limit, replacing the fixed B_EMERG with μ·g. Rough values (UNVERIFIED, look up):
     dry ~0.7–0.8, wet ~0.4–0.6, packed snow ~0.2–0.3, ice ~0.05–0.15. Extra slippery in the first rain after a dry spell
     (oil on the road). Standing water at speed → hydroplaning risk. Also limits acceleration (wheelspin in snow) and turn
     speed through junctions (v ≈ sqrt(μ_lat·g·R)).
  2. **Visibility distance:** clear ~unlimited, heavy rain / fog / snow → tens to a few hundred meters. Night +
     rain is worse (wet road glare, lane lines disappear). Truck spray cuts visibility for whoever is behind it.
- **Driver trait: caution/skill** (z-score, like aggression). This is now the trait behind the **following gap T**:
  good drivers keep a long gap always, and stretch it further in bad weather.
  - **Good drivers adapt:** slow to a speed they can stop from within what they can see and with the grip they have
    (stopping distance = v·reaction + v²/(2·μ·g) ≤ visibility), lengthen the gap, brake earlier and softer,
    fewer lane changes, leave more room before pulling into a gap.
  - **Bad drivers barely adapt:** keep dry-weather speed and gap, but physics still applies: their brakes only give
    μ·g. When they need more than that, they can't stop in time → **crash**, which becomes an obstruction (6b) and
    a rubbernecking attraction (6c). Crashes come out of the physics, not a random dice roll.
  - Mixed traffic is the real effect: careful drivers slowing down next to fast ones → bigger speed differences →
    more lane changes and braking waves.
- **At signals:** rain/snow → slower starts on green and longer gaps when the queue clears (lower saturation flow),
  more stops on yellow from cautious drivers, more sliding into the intersection from the rest.
- **Sudden onset (first drops, a downpour starting):** a short surprise spike for everyone before wipers/defog are
  sorted out, like glare (6d). Ongoing rain = no spike, just the adapted behavior.
- **Calibration targets (FHWA weather studies, from memory, VERIFY):** light rain speed −2–13%, capacity −4–11%;
  heavy rain speed −3–16%, capacity −10–30%; snow speed −5–40%, capacity −12–27%; fog speed −10–12%, capacity −12%.
  Must come out of the driver behavior, not be applied as a flat factor.
- **Data:** scenario setting first (clear / light rain / heavy rain / fog / snow / ice + night); later real conditions
  from NWS observations or radar for a chosen date. Combines with 6d: overcast cancels sun glare.
- **UI:** weather dropdown + intensity slider by the clock; rain/snow drawn as dithered pixels over the map (98 look);
  clicking a car shows its safe speed vs actual speed.

## 6. Merges / lane drops
Merging vehicle seeks gap in target lane; cooperative drivers (high p) open gaps, aggressive close them.
End of acceleration lane → stop and wait. Must reproduce capacity drop after breakdown.

## 7. Pedestrians (no walking agents)
- **Per-crosswalk busy flag**, random on/off process, only while that crosswalk's WALK/FDW is active.
- Only **turning** movements crossing that crosswalk (rights, permissive lefts) must yield. Through traffic unaffected.
  A blocked right-turner in a shared lane holds up the lane behind it (key realism).
- **Intensity per crosswalk** from proxies: distance to Metro entrance (strongest), LODES job density,
  OSM retail/restaurant POIs, time of day.
- **Signal-level ped effects (deterministic, in signal logic)**:
  - Min green ≥ walk + ped clearance (crossing width / 3.5 ft/s)
  - Leading Pedestrian Intervals (DC uses widely): turners lose LPI every cycle
  - Exclusive ped phase (Barnes dance) where it exists, e.g. Chinatown
  - Ped push-button calls at actuated signals (probabilistic by intensity)
- ~6k crosswalks in DC → just flags, negligible cost.

## 8. Vehicle classes
| Class | Length | Notes |
|---|---|---|
| Car/SUV | 4.5–5.2 m | |
| Box truck / semi | 8–18 m | low a, wide turns (may use 2 lanes on turns later) |
| Metrobus / Circulator | 12 m | dwells at stops, blocks lane (or pulls into bus bay if mapped) |

## 9. Engine
- Fixed step Δt = 0.1–0.2 s.
- Per-lane sorted arrays (Structure-of-Arrays, typed arrays) → O(1) leader/follower lookup.
- Same update rule for every vehicle; seeded RNG.
- Target: JS first for the sandbox, then Rust/C → WASM for city scale; WebGPU optional later.
- Rendering decoupled from sim (sim can run faster than real time).

## 10. Validation gates (must pass before scaling)
| Test | Pass criterion |
|---|---|
| Ring road (Sugiyama, ~22 cars, 230 m) | phantom jam emerges with no bottleneck |
| Single signal, saturated | 1,800–1,900 veh/h/lane; ~2 s start-up lost time |
| Shockwave | upstream propagation ~15–20 km/h |
| Lane drop | throughput falls below capacity after breakdown (capacity drop) |
| Permissive left vs. opposing flow | capacity curve close to HCM permitted-left model |
| Ped-heavy crosswalk | right-turn saturation flow reduction in HCM ballpark |

## 11. First build: Sandbox
Win98-style app with three tracks (ring road, single signalized intersection, on-ramp merge),
a Properties window with sliders for every driver param, a live stats readout, and run/pause/step/speed.
Purpose: watch emergent behavior and pass the validation gates.

## 11b. Map view (Justin: layout A + satellite + dynamic view/scale)
- Layout A: one Win98 window, map canvas left, docked Driver Properties panel right, status bar.
- Map: MapLibre GL JS (pan/zoom/rotate). Sim drawn as a custom WebGL layer → cars stay locked to the ground.
- Imagery: DC OCTO aerial orthophotos (very high-res, public — verify tile service) else Esri World Imagery
  (free w/ attribution). Google satellite tiles can't be used directly; Google is only the backdrop in overlay mode.
- Sim coordinates: local metric plane (meters), never lat/lon; convert only at render.
- Three independent "scales":
  1. Camera: zoom/pan/rotate anytime; sim keeps running.
  2. Sim extent: rubber-band box "Simulate this area" → load OSM network inside, boundary roads become entry/exit
     points. Grow up to whole DC.
  3. Time: pause / step / 1× / 4× / 16× / max.
- Rendering LOD by zoom: street = true-size rectangles + brake lights; neighborhood = dots; city = road density colors.
- "Imagery dim" slider: real cars in the photo clutter the view; dim/desaturate the satellite so sim cars stand out.
- Known issue: OSM centerlines can sit a few meters off the photo; lanes from lane count × ~3.3 m may look off-lane.
- Validation tests: synthetic tracks (ring, single signal, merge) on a plain "test pad"; real-world scenes
  (e.g. Washington Circle, a K St signal, an I-395 ramp) on satellite.

## 11c. Borrowed from BeamNG.Earth (github.com/TecnaGamer/BeamNG.Earth, MIT)
Not a traffic sim (it uses stock BeamNG AI, ~10 cars). Useful as a source of data endpoints and road-geometry ideas:
- **Imagery endpoints (from its SOURCES.md):** DC `imagery.dcgis.dc.gov`, Virginia `vginmaps.vdem.virginia.gov`,
  Maryland 15 cm `mdgeodata.md.gov`, NAIP `imagery.nationalmap.gov` (public domain). → DC + cordon covered with
  open aerials; no Esri needed. Exact layer URLs still to pull.
- **Road data:** OSM US Layercake (`data.openstreetmap.us`) = OSM road tags (lanes, width, speed, sidewalks) in bulk
  files — faster than Overpass for all of DC. Overture Maps transportation as an alternative/backup source.
- **Lane sections:** lane count changes between junctions (aux lanes before exits, drops after entrances); added lane
  tapers, through lanes stay straight. Same idea we need for turn-bay storage length.
- **Smooth bends:** OSM polylines → tangent arcs + transition spirals (moves line < 0.75 m). Gives real curvature
  → turn/curve speed limits for the sim, and nicer-looking car paths.
- **Default widths** measured from aerials when OSM has no width (narrow US small-town streets, etc.).
- **Port check:** capture outputs of the reference implementation, replay against the port, report the first
  differing value. Use for JS engine → Rust/WASM port (seeded runs must match).
To do: read their lane-section + road-graph code before writing our network builder.

## 11d. Street-level imagery
- **Google Street View: viewing only.** Maps Platform ToS 3.2.3 bans extracting/storing Street View images, creating
  content from them (their own example: indexing objects from Street View), and using them to train/test ML. Allowed
  use = an "Open in Street View" link-out so the engineer can look at a spot themselves.
- **Mapillary instead (CC BY-SA 4.0, free API, attribution required):** street photos + auto-detected map features
  (traffic signs, lane markings, crosswalks, poles/lights) as points. Use for signs (stop/yield/no-turn-on-red,
  lane-use arrows), turn bays, crosswalks. DC coverage/freshness UNVERIFIED — check.
- **Justin's dashcam: not a data source** (Justin: must work anywhere a map can point). At most an informal sanity check
  of behavior defaults; nothing in the product may depend on it.
- Prefer authoritative open data where it exists (DC/VA/MD open data: signals, signs, parking, bus stops) over
  image detection.

## 11e. Works anywhere: tiered data (core principle)
Every input needs a **global baseline**; local data only *improves* it. Never a feature that only works in DC.
| Input | Global baseline | Better where available | Fallback if nothing |
|---|---|---|---|
| Roads, lanes, junctions, levels | OSM | city GIS lane data | lanes from road class |
| Signs / markings | OSM tags + Mapillary detections | city sign inventories | rules by road class |
| Signal timing | — (rarely public) | city timing plans | estimate (Webster's method from demand + phases) |
| Buildings + heights | Overture Maps / OSM | city 3D models | height from `building:levels` or typical-by-area |
| Terrain | Copernicus GLO-30 DEM | USGS 3DEP (US) | flat |
| Weather | Open-Meteo / NWS-type APIs | — | user picks scenario |
| Sun | math (anywhere, any date) | — | — |
| Demand | OSM land use + population grids | census OD (LODES in US), traffic counts | gravity model |
| Transit | GTFS feeds (Mobility Database, global) | — | none |
| Driver behavior | universal calibrated defaults | local calibration from counts | defaults |
Sources/licenses of Overture, Copernicus, Open-Meteo, Mobility Database: UNVERIFIED, check before use.
- **Data confidence shown in the UI:** each area/lane marked measured / inferred / guessed, so the engineer knows when a
  result rests on estimates (e.g. "signal timing estimated"), with a dialog to override any value by hand.

## 11f. Demand over time (when is it busy)
Tiered like 11e. Output per road segment: share of daily traffic per hour (24 values), weekday vs weekend, per direction.
- **US national: FHWA TMAS** — hourly counts from every state's permanent count stations, public domain, Socrata API
  (data.transportation.gov; 2023 = `kv7k-jsg5`, 2022 = `ytjj-yht4`). Fields: state, road class, urban/rural,
  station, direction (TMG codes 1 N … 8 NW), lane, date, hour, count. **Pulled and works** (2023, DC = 22 stations,
  156,792 rows) → `data/dc_hourly_profile_tmas2023.json`.
  DC weekday: AM peak 7–9 (~5.9%/h), midday dip to ~5.0%, PM plateau 2–6 PM (~6.0%/h), night low 2 AM (0.7%).
  Weekend: no AM peak, broad midday hump peaking 1–2 PM (~6.1%). **Direction matters most:** eastbound (inbound)
  8.6% of its day at 8 AM vs 6.2% at 6 PM; southbound reversed (3.6% AM, 7.6% PM). Summing both directions hides
  the peak, so always use directional profiles.
- **US local:** state DOT counts (VDOT open data: AADT per segment, 15-min raw on request; DDOT/MDOT similar,
  UNVERIFIED). Gives volume level; TMAS gives the hourly shape.
- **Other countries:** UK DfT road traffic API (hourly raw counts, open); EU national portals (DATEX II);
  Telraam (citizen counters, worldwide, API); GraphHopper's open-traffic-collection list as the index.
- **Fallback anywhere:** standard profile by road class + urban/rural, built by averaging TMAS stations of that class
  (US shape is a reasonable default elsewhere, flagged "guessed"). Volume level from road class / OSM land use.
- **Not usable:** Google/TomTom/HERE/INRIX live traffic (paid and/or ToS bans storing), Uber Movement (shut down).
- **Feeds:** demand generator (how many cars per hour), and signal time-of-day plan windows (5c): plan boundaries
  = where the directional profile crosses thresholds, instead of hard-coded clock times.

## 11g. Inferring traffic from nothing (any city, any scale)
Justin: the sim must work in Bangkok or Beijing as well as DC. DC data in this doc is only a worked example /
validation set, never a dependency. Pipeline that runs with ONLY global open data:
1. **Who lives where:** global population grid (GHSL or WorldPop, ~100 m; licenses UNVERIFIED) → homes.
2. **Where they go:** OSM + Overture places/buildings → jobs, schools, shops, hospitals, transit hubs, by building
   footprint area × land-use type (office floor area ≈ jobs). Each zone gets trip productions/attractions.
3. **Trips between zones:** gravity model (trips fall off with travel time) or radiation model (parameter-free,
   works without local tuning). Purposes: work, school, shop, other, each with its own time-of-day curve.
4. **Mode share (car vs motorbike vs transit vs walk):** the big local difference. Estimate from city size, density,
   transit supply (GTFS stops/frequency), and country defaults; motorbike/scooter share is a separate vehicle type
   (Bangkok, Hanoi, Taipei, Jakarta) with its own driving model (lane filtering, packs at stoplines) — later.
5. **When:** time-of-day curves per purpose, shifted by local conventions: timezone + sunrise, work hours, lunch
   break / siesta, school times, weekend days (Fri–Sat in parts of the Middle East), plus public holidays
   (global holiday calendars). Gives AM/PM peaks without any counts.
6. **Which roads:** route trips on the OSM graph (fastest path, iterated with congestion = equilibrium assignment).
   Peaks and bottlenecks emerge; the inbound-AM/outbound-PM pattern falls out by itself.
7. **Correct with whatever is measured nearby:** counts (TMAS, UK DfT, EU portals, Telraam, city portals) and
   published congestion indices only *nudge* the estimate (origin–destination matrix estimation); GEH < 5 on 85% of
   counted links = calibrated. Each link labeled measured / inferred / guessed (11e).
- **Local rule packs** (data, not code): driving side, turn-on-red rule, signal conventions, speed defaults by road
  class, vehicle mix, driver behavior defaults (gap, aggression, lane discipline). Country from the map position.
- **Any scale = level of detail by zoom:** whole metro → zone-level demand + fast route assignment (seconds);
  district → mesoscopic queues per link; the visible streets → full per-car micro sim fed at its edges by the bigger
  model. Same demand everywhere, more detail where you're looking.
- **Honesty gate:** with zero local data, expect peak hours/directions and rough bottlenecks to be right, absolute
  volumes maybe ±30–50% (UNVERIFIED guess; test it: run the pipeline on a US/UK city *without* its counts, compare to
  the real counts, report the error).

## 11h. Data grade (A–D): how much to trust the sim at this spot
Justin: grade accuracy by how much real data we could grab where the user scrolled. Recomputed on every pan/zoom for
the visible area; shown as a badge in the status bar ("Data: B") with a *Data Sources...* dialog behind it.
- **Score by category, weighted by how much it moves the result** (not a raw count of points):
  | Category | Weight | Full marks when |
  |---|---|---|
  | Traffic counts (volume) | 30 | hourly counts on most major links in view, recent (≤3 yrs) |
  | Road network detail | 20 | OSM lanes + turn lanes + speed limits tagged on most links |
  | Signal timing | 20 | real timing plans for most signals in view |
  | Demand inputs | 15 | census OD / travel survey (vs. population grid + gravity only) |
  | Local rules + behavior | 10 | country rule pack calibrated against local measurements |
  | Conditions (weather, transit, events) | 5 | weather history + GTFS present |
  Each category scored 0–1 for **coverage** (share of visible links/signals it touches, weighted by traffic) ×
  **quality** (measured 1.0, inferred from nearby 0.6, default/guessed 0.2) × **freshness** (decays with age).
- **Grade:** A ≥ 80, B 60–79, C 40–59, D < 40. Ceilings: no traffic counts at all → max C; signals all estimated → max B.
  A single weak category can't be hidden by a strong one.
- **Grades must mean measured error, not just points (the important part):** test each grade by hiding data in
  well-measured cities (US TMAS states, UK DfT): rerun with only what a C-grade place would have, compare to the real
  counts. Publish per grade the typical error, e.g. "C = peak-hour volumes usually within ±X%". Thresholds/weights get
  tuned so the letters line up with real error bands. Until that's done, the badge says "grade (uncalibrated)".
- **Per-area, not just one letter:** optional overlay tints roads by their own grade, so a well-counted highway next to
  guessed side streets is visible. Panel lists what's missing and what would raise the grade ("add signal timing for
  12 signals → B"), plus manual entries count as measured.
- **Naming:** use "Data A–D" with a different badge style from HCM level of service (LOS A–F, a traffic-quality
  score) so the two letter grades are never confused.

## 11i. Sparse vs dense places (population density)
Justin: a rural view must get far fewer cars than a dense city. Rules:
- **Car count comes out of the demand model, never a fixed number per screen.** Trips are generated from the
  population grid + destinations (11g), so empty land produces almost no trips; dense cores produce many.
- **But not just local population — through traffic:** an interstate in the middle of nowhere is busy with trips
  between far-away cities. The view's demand = local trips + **external flows** at the edges, taken from the
  coarse regional/national model (whole-region gravity between cities, trucks on freight corridors). Otherwise rural
  highways come out empty, which is wrong.
- **Also by land use:** a low-population area can still be busy (stadium, airport, mall, industrial park, tourist
  spot); destinations count as well as homes.
- **Rural vs urban rule packs:** different hourly shapes (TMAS has a rural/urban flag; rural = flatter, smaller peaks),
  higher speeds, longer trips, more trucks, fewer signals (stop signs/none).
- **UI:** status bar shows "Area: rural, ~40 veh/h on main road" so a near-empty sim reads as correct, not broken.
  Optional "time warp" for sparse areas so something happens on screen.
- **Effect on the data grade (11h):** the *data* score stays the same, but the shown accuracy accounts for volume:
  - Errors are judged with GEH (made for this: tolerant of small absolute errors on low-volume roads, strict on big ones),
    so ±20 cars on a 100 veh/h road isn't graded like ±20% on a freeway.
  - A low-traffic area with no congestion is easy to get right (no queues → small sensitivity to bad inputs), so
    missing signal timing on empty rural roads costs less than downtown: category weights scale with how congested
    the view is (v/c). Must be confirmed by the hold-out test, not assumed.

## 11j. Root-cause diagnosis ("why is this jammed?") — the engineering tool
Justin: the operator must get the *reason* traffic forms, not guess from moving dots. The sim knows every car's
state every tick, so causes are measured, not inferred from pictures.
1. **Find the jam's head (active bottleneck), not its tail.** A queue is a symptom that spreads backward; the cause
   sits where cars go from slow to free-flowing. Detect per link per minute: queued upstream + free flow downstream
   = active bottleneck. Queues that are only spillback from a bottleneck further down are labeled as such and linked
   to it ("queue on K St caused by bottleneck at 17th & K"). Speed–time–space heatmap (stretch of road × clock time)
   shows the jam wave and where it starts.
2. **Blame log per car (core mechanism).** Every tick a car is slower than it wants to be, the engine records WHY
   (it already knows, because one rule is limiting its speed): red/yellow signal · car ahead (following) · waiting
   for a gap (left turn, merge, lane change) · blocked lane (double-park/bus/crash) · lane drop/merge · spillback
   (no room past the intersection) · curve/speed drop · rubbernecking · glare · weather · pedestrian conflict.
   "Car ahead" is passed down the chain to whatever stopped the FIRST car, so a 40-car queue is blamed on its real
   cause, not 39 × "car ahead". Lost time = actual travel time − free-flow time. Cheap: one small number per car per
   tick, summed per link.
3. **Classify each bottleneck by engineering cause** (rule checks on the measured data):
   | Cause | Test | Typical fix shown |
   |---|---|---|
   | Not enough green (signal capacity) | v/c > 1 on a movement, queue doesn't clear each cycle | retime split/cycle |
   | Left-turn bay overflow | left queue > bay storage, blocks through lane | longer bay / protected phase |
   | Permissive left starved | lefts waiting on high opposing flow | protected left |
   | Spillback / blocking the box | downstream link full, green wasted | coordination, shorter cycle, metering |
   | Poor coordination | arrivals on red at closely spaced signals | offsets |
   | Lane drop / merge / weave | flow breaks down at merge, weave length short | longer merge, lane balance |
   | Lane imbalance | one lane full, adjacent lane empty (bad lane assignment/signage) | lane markings |
   | Incident/blockage | breakdown begins at blockage | (temporary) |
   | Demand > road capacity | over capacity even with perfect timing | the road is just too small |
   | Phantom jam / stop-and-go | breakdown with no fixed cause, waves moving backward | (none at the spot) |
   | Behavior (rubbernecking, glare, weather) | blame log share | (informational) |
4. **What-if proof (counterfactual).** For a found cause, auto-run a fast-forward copy of the same period with that
   one cause removed (more green, longer bay, blockage gone, lane added) using the SAME random seed, and report
   "removing this cuts delay here by X veh-hours". Only then is it called a root cause. Ranked list = biggest
   savings first. Same machinery runs user-proposed changes (before/after comparison).
5. **UI (Win98):** *Diagnose...* window: hot-spot list ranked by vehicle-hours lost, each row = location · cause ·
   delay · confidence · Data grade (11h). Click → map zooms there, overlays the blame pie (% red light / % gap
   waiting / % spillback...), the queue-vs-storage bar, and the space-time heatmap. "Explain" button gives a
   plain-English sentence ("Eastbound left turns overflow the 60 m bay from 4:40–6:10 PM, blocking the through lane;
   lengthening the bay to 110 m cuts corridor delay 31%"). Export as CSV/PDF report with HCM LOS per approach.
- **Honesty:** each diagnosis carries the area's Data grade; a cause built on estimated signal timing says so
  ("cause depends on estimated timing — enter real timing to confirm").
- **Validation:** build known-broken test networks (short bay, missing protected left, lane drop, bad offsets) and
  check the tool names the right cause first.

## 11k. Edit & test ("fix it and see") — scenario editor
Justin: operator spots a jam, changes the road, sees if it's fixed. Built on the 11j what-if machinery.
- **Edits are a layer, never changes to the base map.** Every edit is a small record (what, where, old → new) stacked
  on top of the OSM-derived network = a *scenario*. Undo/redo, toggle each edit on/off, name and save scenarios
  ("Base", "Longer left bay", "Protected left + retime"). Saved as a JSON file; shareable; never written back to OSM.
- **What can be changed (v1 → later):**
  | Group | Edits |
  |---|---|
  | Signals | cycle, splits, offsets, phase order, protected/permissive left, lead/lag, ped timing, actuated vs fixed, plans by time of day, convert to stop sign/roundabout (later) |
  | Lanes | add/remove lane, change lane use (left-only, shared, right-only), extend/shorten turn bay, lane drop position, merge length |
  | Rules | speed limit, turn bans, no-turn-on-red, one-way / two-way, parking ban (curb lane → travel lane), bus lane, closures |
  | Geometry (later) | draw a new road/connector, move a stop line, add a junction, roundabout template, interchange ramps |
  | Demand / events | ± % traffic, add a development (homes/jobs → new trips), place a blockage/work zone, weather |
- **Editing in the Win98 UI:** click a road/intersection → Properties window with tabs (Lanes, Signal, Rules); lane
  diagram with drag handles for bay length; signal ring-and-barrier diagram with draggable split bars. Diagnose (11j)
  rows have a "Try fix" button that pre-fills the suggested edit. Edits are checked for validity (no lanes leading
  nowhere, no conflicting greens, ped minimums respected — warning, not blocked, so the engineer can override).
- **Comparing (the core of it):** each scenario re-runs the same period with the **same random seed and same demand**,
  several seeds averaged (results vary run to run; one run can fool you). Report before → after with a range:
  delay (veh-hours), travel time on the corridor, queue vs storage, stops, LOS per approach, throughput.
  Side-by-side or A/B swipe map, difference heatmap (green = better, red = worse).
- **Watch the ripple, not just the spot:** a fix often moves the jam one block over (more green here = less for the
  cross street; more capacity = more drivers re-route onto it). Compare the whole affected area, flag streets that got
  worse. Two modes: *quick* (same routes, instant, shows local effect) and *full* (drivers re-route, slower, shows
  network effect — induced/diverted traffic).
- **Speed:** a scenario run must take seconds to a minute for a corridor: re-simulate only the affected area + a buffer,
  fed by the base run's flows at its edges; fast-forward without drawing.
- **Honesty:** results carry the Data grade (11h); if the change involves estimated inputs (e.g. timing), say so.
  The result is an estimate, not a design approval — label "for exploration, not engineering sign-off".
- **Test:** on the known-broken test networks (11j), apply the textbook fix, confirm the sim shows the improvement and
  the size is plausible vs HCM.

## 11l. Rush-hour direction (tod.js) and Drive mode (drive.js)
- **Rush direction:** 6-10 am trips lean toward the nearest big-city downtown (CITIES list, <=60 km), 3-7 pm away
  (full 7-9 / 4-6). Leans entry weights, inside trip starts and junction turn choice; fades inside 1.5 km of
  downtown. Picker: Now / fixed hour (sim clock) / Off. Gate `node todtest.js`.
- **Drive mode** (File > Drive mode; View > Auto-show nearest camera ahead, separate on/off, starts drive mode):
  watchPosition GPS, map follows heading-up (pitch 50, you low on screen, zoom out with speed, never wider than the
  auto-load size), so auto-load simulates the road AHEAD. Heading from GPS course, else from the point 15+ m back.
  Camera: best live cam within 3 km and 70 deg of heading (photo x1.6 penalty), 15 s hold, switch only if 30%
  better, closed when it falls behind; only cams inside the sim area. Drive bar: speed, nearest sim backup ahead
  (>=6 cars under 1/3 the limit on your-direction roads, ~40 s memory), camera distance. Panning pauses follow
  20 s (Recenter). Screen wake lock. Passenger / glance use. Gate `node drivetest.js`.
  Known limit: each auto-load restarts the sim (roads pre-filled), about every 30-60 s at speed.
- **Plan a route** (route.js, File > Plan a route): From (empty = GPS / drive fix / map centre) + To, geocoded like
  the search box, routed by the public OSRM server (OpenStreetMap, free-flow time). Every camera within 80 m of
  the route line, in driving order (grid index; 40k cams in ~10 ms), numbered on the map + listed with mile and
  name; Prev / Next / Play all (12 s each). Cameras open "peek" (view only: no map jump, no area load outside the
  sim). Drive mode with a route: the camera window shows the NEXT camera on the route ahead, any distance
  (position tracked along the route, forward-only for loops); off route (>150 m) it falls back to nearest ahead.
  Gate `node routetest.js` (LIVE=1 adds a real Rosslyn -> Union Station route).
- **Reversible lanes** (osm.js reversibleDirs): oneway=reversible (395/95 Express) = one direction for the whole
  facility. 95/395 Express (reversible.js): Transurban/VDOT published schedule (weekday N 2:30-11, S 12-1 am;
  Sat S until 2 pm, N from 4 pm; Sun N; summer midday reversal 10 am-1 pm; Memorial/Labor Day N), overridden by
  the live status (serve.js /lanestatus -> expresslanes.com/maps-api/lane-status; not on the static phone site,
  which has no proxy) while the clock is "Now". "Closed for reversal" removes the lanes and the one-way approach
  pieces that only feed them. Other reversible roads: inbound to the nearest downtown before noon, outbound after
  (any change reloads the area). Longest run is pointed by which end is nearer downtown; ramps follow by the gore
  angle at shared nodes. Old rule: motorway pieces one-way in drawn order, ramps two-way -> head-on + U-turns.
  Gate `node revtest.js` (data/rev395.json, Shirlington -> Pentagon).
- **Drive mode cameras**: video goes on the road only for cameras YOU lined up (green: saved ok / manual view).
  Blue/new cameras just play; no auto-align (camfleet skips), no area load from the camera window.
## 12. Later (scale-up, not now)
- Network: OSM via Overpass → lane-level graph (lanes, turn:lanes, signals, speed, oneway, RTOR bans).
- Demand: global pipeline 11g (population grid + places → gravity/radiation → assignment); local OD/counts
  (e.g. LODES + DDOT/VDOT in the US test case) only as calibration where present.
- Routing: iterated "days" toward user equilibrium + share of en-route rerouting.
- Signals: Webster estimate, NEMA dual-ring, actuated; manual timing entry.
- Output: HCM LOS, v/c, delay/veh, 95th % queue vs storage, hot-spot ranking.
- Overlay: Chrome MV3 extension, viewport from URL `@lat,lng,zoom` (2D only).

## Open questions
- Sugiyama calibration: with T=1.2 s the dense ring's no-jam speed is only ~12 km/h (real experiment ~30 km/h);
  real drivers accept shorter gaps at low speed. Revisit T at the saturation-flow gate.

## Progress
- [x] Ring road engine (`sandbox/sim.js`) + Win98 sandbox (`sandbox/index.html`) + `node sandbox/test.js`:
  robots stay uniform, humans form a phantom jam, sparse ring flows, seeded replay exact, 0 collisions.
- [x] Signal approach (fixed-time, dilemma-zone yellow choice, Poisson demand, time-space diagram):
  calibrated T=1.0 s, s0=1.5 m, a=2.0, tau=0.5 s -> sat flow ~1840 veh/h/ln, lost time ~2.1 s,
  1st headway ~2.8 s (HCM band). Looming-brake reflex added (delayed drivers rear-ended queue tails without it).
  Ring still forms a phantom jam with the new params.
- [x] Small lane graph (nodes/edges/levels) + figure-8 bridge gate (5b) - `sandbox/net.js`, blame log + top causes.
- [x] Real map slice: `osm.js` loads OSM (Overpass) for any bbox -> net; `osmtest.js` on Old Town Fairfax:
  1500 veh/h -> ~20 km/h avg, 0 collisions, 0 crossing conflicts; 4000 veh/h saturates but never gridlocks.
  Fixes that got it there: (a) merge OSM junction points <25 m apart (divided roads) into ONE intersection with
  a bigger box - otherwise cars get trapped between two separately-run signals; (b) unsignalized priority = bigger
  road first, minor road waits for a ~5 s gap; straight/right before permissive left; (c) only the FRONT car of
  each approach takes part in first-come-first-served (a queued car's claim deadlocked junctions); (d) committed
  cars keep their slot; (e) no U-turns in random routes; (f) spawn only on entry roads long enough to stop
  before the first junction box.
- [x] 3D map view `sandbox/map.html` (layout A, Win98): MapLibre, VGIN aerial over Esri World Imagery fallback,
  OSM 3D buildings (height tag / levels x 3.2 m / per-type default), optional AWS terrain, signal heads per
  approach, cars colored by speed or by cause, road speed coloring, Diagnose window (ranked time-lost causes
  with street names, click = fly there). "Simulate this view" fetches roads+buildings for the visible area
  (clamped ~1.2x0.9 km) from Overpass anywhere (tested Dupont Circle DC: 58 junctions, 26 signals, 0 conflicts).
  Bundled sample `data/fairfax.js` so it opens from file://. Still single-lane per direction.
- [x] Stop lines behind the cross street (Justin: cars stopped mid-intersection). The OSM node is the intersection
  CENTER; the conflict box is now sized per junction = widest road's paved width/2 (lanes tag x 3.3 m, else class
  default) + 2.5 m stop-bar/crosswalk setback (+ merged-point spread), capped at 0.4x the shortest arm. Fairfax:
  median box 15 m (was a flat 8 m). Gridlock gate changed to "trips still finishing in the last 5 min" (the
  old throughput bar failed at oversaturated 4000 veh/h only because wider boxes clear slower - realistic).
- [x] Edit & test (11k, first slice). Edits are a list on top of the OSM base: `{op:'signal', node, off|cycle,split,offset}`,
  `{op:'close', edge}`. Map UI: "Edit roads" shows junction rings -> click (or click a Diagnose row) -> Win98
  Properties: signal on/off, cycle / main-road split / offset, approaches checklist (uncheck = closed).
  "Test fix" = `runScenario` before vs after: same demand, same 3 seeds, 5 min warm-up + 15 min measured, chunked
  so the map stays live (~10 s). Verdict judged on area delay (veh-h lost per hour) vs seed-to-seed spread - NOT
  trip time (stuck cars never finish a trip, so trip time looks better exactly when things get worse).
  Apply rebuilds the net; Undo all. `edittest.js` gates it (retime / remove / long cycle / closure: 0 conflicts,
  same seed -> identical). Engine fixes found by it: a closure can turn a bend into an uncontrolled merge ->
  a node is now also a junction when ins > outs; merging into the same exit isn't a box conflict once one car is
  past the node. Caveat: random-walk demand -> "remove the Main/Chain Bridge signal" tests as better; needs real
  turning counts (11i) before trusting signal verdicts.
- [x] OSM cache on one world grid. `map.html osmLoad` cuts every load into fixed squares (roads 0.05 deg, buildings
  0.02 deg); each square: browser IndexedDB -> `serve.js` data/osmcache (file = sha1 of `osmCellQuery`) -> Overpass,
  kept 30 days. Bulk fill from Geofabrik instead of Overpass: `cd sandbox && node osmcut.js district-of-columbia
  maryland virginia` (any US state name, or `--file x.osm.pbf --poly x.poly`) writes the same cache files straight from
  the extract - same squares, same JSON, file time = extract date so the 30-day refresh still applies. Regions are cut
  together (border squares need both); only squares wholly inside the downloaded boundary are written, edge squares
  stay on Overpass. Live squares newer than the extract are kept and compared. Re-run monthly to refresh.
  `osmcuttest.js` compares cut squares with live Overpass.
- [ ] Multi-lane + MOBIL, on-ramp merge
- [ ] Obstructions: ghost car + mandatory lane change, center-line pass on one-lane streets (6b)
- [ ] Rubbernecking: attractions, level-aware visibility, curiosity trait (6c)
- [ ] Sun glare: solar position + per-lane glare + building shading, signal washout (6d)
- [ ] Reflected glare from glass facades + year-sweep Glare Finder (6e)
- [ ] Weather: per-lane grip + visibility, caution/skill trait drives T + adaptation, physics-limited braking crashes (6f)
- Decided: sandbox in plain JS; scenario default weekday AM peak.
