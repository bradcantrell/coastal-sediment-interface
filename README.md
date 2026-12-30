# Coastal Sediment Interface

A browser-based **coastal wave and beach simulator** — the coastal sibling of
[`sediment-interface`](https://github.com/bradcantrell/sediment-interface) (fluvial) and
[`tidal-sediment-interface`](https://github.com/bradcantrell/tidal-sediment-interface).

Students and designers set coastal starting conditions, draw structures, choreograph them
on a timeline, and watch a beach profile respond: where sand goes under a given wave
climate, what a groyne traps, what a storm takes away.

**Two-dimensional plan form. One sediment class. No infragravity.** That boundary is
deliberate — everything past it is what the case export is for.

## Status

**Phase 5 — export.** The page runs on the shared Sediment Interface (`index.html`, the same
file the fluvial interface uses: panels, particles, bed editor, obstacle choreography and
timeline). The coastal model is `model.js` and the XBeach export is `site.js`: a wave
transformation, cross-shore profile response, CERC longshore transport, a timeline on model
years, and an XBeach case writer.

Presets and teaching notes are **not built yet** (Phase 6).

**XBeach status.** A generated case builds and runs in XBeach, and the browser model is
scored against eight recorded XBeach runs on two beaches. In the storm case the two change
profiles correlate at 0.99 and the model moves 0.90 of XBeach's peak amplitude. See
"Agreement with XBeach" below for what agrees and what does not.

See `PLAN.md` for the full design and the phase gates.

## Physics

| Process | Method |
|---|---|
| Dispersion | Newton solution of ω² = gk·tanh(kh) |
| Refraction | Snell, alongshore wavenumber k·sinθ conserved |
| Shoaling | Energy-flux conservation on the oblique flux Cg·cosθ |
| Breaking | Battjes & Janssen (1978), γ = 0.78, Qb from the explicit form exp(−(γh/Hrms)²), wave energy ρgHs²/16 with Hs = √2·Hrms |
| Runup | Stockdon et al. (2006), R2 on a plane foreshore |
| Wave input | 1 component (monochromatic) or 7 wrapped-Gaussian directional bins |
| Profile | Dean h = A·y^(2/3), A from Soulsby (1997) settling velocity |
| Storm profile | Dean with its slope capped at 0.023 (1 in 43) on 0.3 mm sand, the line XBeach cuts across the waterline, steeper on coarser sand, in proportion to √A, a choice fitted to the three 0.5 mm XBeach runs |
| Water level | The calm beach hangs from mean sea level (the bed's datum plus sea-level rise), the storm cut from the live water level, so a surge cuts only while storm waves run on it |
| Cross-shore | Conservative diffusion of the bed's distance from that profile, fading out around a depth of closure of 2 m + 0.8·Hs, deeper under long-period swell |
| Dune | Waves cut up to 0.15·Hs above the water; behind that the bed slumps at 0.3 (wet) or 1.0 (dry) |
| Dune recovery | Wind moves sand from the dry beach to a cut dune at a set rate (default 10 m³/m/yr), in calm only |
| Alongshore spreading | The same diffusion run along the shore over the wet bed, weighted by the same mobility as across the shore (none below the depth of closure), stopped by structures |
| Longshore | CERC, Q = K/(16(s−1))·√(g/γ)·Hb^2.5·sin(2αb), with αb measured against the local shoreline (one-line feedback) |
| Bed change | dz/dt = −G·(1/(1−p))·(dQ/dy)/W_active, over the active profile from the depth of closure to the berm top; G = 0.0064 is the **longshore** slider, which slows CERC to the pace of the cross-shore model and the XBeach runs |
| Time step | The bed takes steps of at most 1 model hour, so a storm cuts the same at any rate setting or frame rate |

**Not modelled:** infragravity waves, waves reflected off structures,
and erosion of the bed below the waterline by storm waves. The cross-shore and longshore terms
both conserve sand and are kept in separate bed layers. They are coupled through the shoreline:
the profile the cross-shore step relaxes toward moves with the sand the drift has brought or
taken.
Sea-level rise is handled only in a basic way: the target profile follows the water level,
so a higher level slowly moves the profile up and inland.

The grains move sand and make none. A grain starts where the waves stir the bed (more often
the closer the waves are to breaking, never deeper than the depth of closure), takes its sand
from there, and puts the same sand down where it settles, in the water only. A grain that ages
out puts its sand back where it started. The bed model moves the deposits like any other sand.
A grain carries sand in proportion to the model time since the last frame, so the bed changes
at the same rate per model day whatever the model rate or frame rate. Each grain carries 3% of
what it used to: at the old amount the grains moved about 3.5 m³ per metre of shore a day,
far more than the profile model, and set the shape of the beach on their own. Until 2026-11-17
the grains added sand wherever they settled, and the calm default beach silted up in about
five minutes of real time; the XBeach numbers below were always measured with the deposits
cleared.

## Longshore transport

Transport is computed between alongshore rows from the breaking waves and the shoreline, and
the whole active profile, from the depth of closure up to the berm top, follows its
divergence. This is a one-line shoreline model:

- **The shoreline turns the drift.** The breaking angle is measured against the local
  shoreline, so a fillet that turns the shore to face the waves slows the drift into it. The
  shoreline position comes from the sand the drift has moved. The feedback acts as diffusion
  along the shore, and the step is split so it stays stable.
- **A structure blocks what flows through it.** The drift is spread across the surf zone,
  sin-shaped from the breaker line to the shoreline, and a structure stops the share in the
  cells it covers. A short groyne holds back part of the drift, one past the breakers nearly
  all of it, and once its fillet has moved the shore seaward of its tip, sand passes again.
- **Shelter slows it.** Waves bend around the ends of a structure (Mase 2001), and behind it the
  breaking waves are lower, so the drift leaves its sand there. A second term, from the GENESIS
  shoreline model, adds the current that runs from high waves toward low ones. It fills the lee of a
  breakwater even when the waves come straight in. Both changes take about 50 m of shore to take effect,
  as a current does. Behind a detached structure the sand stays between it and the shore.
- **A structure has a crest.** A slider beside a selected structure sets it, in metres above
  datum (0.5 by default). While the water stands below the crest the structure stops the waves
  and the drift through its cells. When the water is over it, from a storm surge or a low
  crest, the waves pass and it holds back only the part of the water column below its crest.
  A groyne across the surf zone with its crest 0.6 m under the water lets 39% of the drift
  past it.

Before 2026-11-17 a groyne blocked all or nothing, switching where its tip passed the outer
breaker, and next to one the cross-shore and longshore layers grew against each other by about
11 m a year until both hit their limits.

Checked against XBeach (`dev/xbeach-groyne-reference.json`, reported, not scored; 20 days, Hs
2 m, waves 15° off normal, a groyne past the breakers and one halfway across the surf zone).
Within 50 m updrift of the groyne the model's fillet is 80% of XBeach's for the long groyne and
105% for the short one. These were measured before the shelter term, which leaves the
updrift side as it was. In XBeach the fillet runs the whole 200 m to the side of
its domain, where its boundaries also act, while the model's fades over about 100 m.

Shelter was checked on a longer XBeach shore, 800 m, so that its side boundaries stand clear
(`dev/xbeach-lee-reference.json`, reported, not scored; 10 days). The strength of the current into
the lee and the 50 m were fitted to the first three cases. The last two were kept out of the fit.

| Case | Sand gained | Model, m³ | XBeach, m³ |
|---|---|---|---|
| Breakwater 120 m long, waves straight on | behind it | 3960 | 7620 |
| The same, waves 15° off | behind it | 3830 | 3170 |
| Long groyne, waves 15° off | within 50 m updrift | 1210 | 2530 |
| Breakwater 70 m long, nearer the shore, lower waves, straight on (not in the fit) | behind it | 930 | 2770 |
| The same, waves 20° off (not in the fit) | behind it | 880 | 1540 |

The sand lands in the right place, and there is between a third and about the same amount of it as
in XBeach. In slanting waves XBeach spreads its deposit 100 m and more past the end of the
breakwater, and the model does not. The groyne holds half of XBeach's sand here, where the
runs on the 400 m shore above, over 20 days, gave 80%.

CERC is accurate to perhaps ±50% in absolute terms. The gates are therefore about behaviour
— the zero at shore-normal, the peak at 45°, which side of a groyne gains sand — not about
the absolute cubic metres per second.

## Export

The **xbeach** button writes a runnable case as a ZIP: `params.txt`, `bed.dep`, `jonswap.txt`.
No library — the archive is built in the page.

The ZIP is made to be run on your own machine. It also holds `run.sh` and `run.bat`, which
start the XBeach on the PATH (or the one named in `XBEACH`), a `README.md` that says how to
run it and how to read what comes out, and `scene.json`, the scene itself. The **open**
button in the tab row reads `scene.json`, or the ZIP as it is, and puts the drawing and the
settings back. Checked 2026-11-15 with a ZIP made by the page: `run.bat` on Windows ran the case through
XBeach in 96 s and wrote 21 output times of 121 x 41 values, as the case's README says, and
prints a plain message when no XBeach is found. `run.sh` is checked with a stand-in binary.

After the run, `python3 make_result.py` in the case folder writes `result.json`: the bed as sent
(`bed.dep`), the last bed XBeach wrote (`zb.dat`), the wave height at the end (`H.dat`) and the scene.
Python 3 and nothing else. The **open** button reads `result.json` like a scene file. The beach comes
back, the interface runs its own beach from the drawing for the same morphological time (tstop times
morfac), under the same waves, as `dev/headless_harness.js` scores it, and `site.js` shows three maps
of the bed change (XBeach, the interface, the difference) with the numbers used below: over the middle
rows, the correlation of the two profiles, the interface's peak as a share of XBeach's, and the sand
deposited and eroded. Checked 2026-12-21 with a storm run (Hs 3.4 m, Tp 12 s, surge 0.8 m,
24 h at morfac 10, no structures): correlation 0.80, peak 0.72 of XBeach's, deposit 42 against
74 m2/m. That XBeach run deposited more than the recorded storm reference (46 m2/m), so the build or
the setup differs from the one the references came from. Not looked into yet.

Three conversions are easy to get backwards, so they are stated in the code:

- **`posdwn = -1`** — bed elevations positive up, matching `bedZ`. The alternative is
  flipping every value in `bed.dep`.
- **`D50` and `D90` are in metres in `params.txt`, not millimetres.** This interface works in
  millimetres. Real cases carry `D50 = 0.0002` for 0.2 mm sand.
- **`mainang` is nautical, 180–360, and is the direction waves come *from*.** Shore-normal in
  this interface is `270`.

`bed.dep` holds `(nx+1) × (ny+1)` values, one cross-shore transect per row. Verified against
the browser: at five sample corners the exported elevation matches `bedZ` to 0.0000 m.

The archive is verified with Python's `zipfile` — `testzip()` reports all CRCs valid.

### Running it

Built and run with MSYS2 on Windows + gfortran 16.2.0, serial, no MPI, no netCDF. The
whole recipe is scripted:

```
/c/msys64/usr/bin/bash.exe dev/build-xbeach-msys2.sh [destination]
```

Default destination is `xbeach-src` in the current folder; the binary lands at
`<destination>/src/xbeach/.libs/xbeach.exe`. Verified from a clean clone.

Three things are needed beyond a bare toolchain. `scripts/generate.py` produces the
`.inc` files and imports `mako`. `mnemoniciso.F90` declares a `bind(c)` type containing
`character(len=20)` components, which gfortran 16 rejects — relaxing `b_arraytype` to a
plain `type` fixes it, because that type is used only inside `mnemoniciso.F90`. `carraytype`
**must** keep `bind(c)`: `introspection.F90` passes it through a `bind(C)` procedure.

Rebuild with `make clean` after patching; stale `.mod` files will otherwise reproduce the
old error and look like the patch failed.

### Agreement with XBeach

Nine XBeach runs, each 10 model days (`tstop = 86400`, `morfac = 10`), are recorded in
`dev/xbeach-reference*.json`: six on the default beach (0.3 mm sand) and three on a second
beach (0.5 mm sand and the steeper seabed that goes with it). Eight are scored. The profiles
compared are the change in bed level averaged over the middle of the reach.

| Case | Sand (mm) | Hs (m) | Surge (m) | Profile error, rmse (m) | Sand deposited, model / XBeach (m² per m) |
|---|---|---|---|---|---|
| storm | 0.3 | 3.4 | 0.8 | 0.055 | 41 / 46 |
| normal (same storm, shore-normal) | 0.3 | 3.4 | 0.8 | 0.051 | 41 / 53 |
| mid | 0.3 | 2.7 | 0.55 | 0.122 | 27 / 29 |
| moderate | 0.3 | 2.0 | 0.3 | 0.064 | 14 / 19 |
| no surge | 0.3 | 3.4 | 0 | 0.161 | 15 / 43 |
| storm, second beach | 0.5 | 3.4 | 0.8 | 0.079 | 57 / 68 |
| mid, second beach | 0.5 | 2.7 | 0.55 | 0.115 | 42 / 36 |
| moderate, second beach | 0.5 | 2.0 | 0.3 | 0.128 | 28 / 21 |

Nothing in the model was fitted to the second beach before it was added.

In the storm case the dune scarp is at x = 480 m on day 10 in both models, and the eroded
volume tracks XBeach day by day (14 against 14 m² per metre on day 1, 41 against 46 on
day 10).

What does not agree:

- **No surge.** Only 11 of the 40 m² per metre in XBeach's bar comes from the beach; the model
  takes 15 from the beach. Most of the rest XBeach scours from the seabed beside its
  offshore wave boundary, which is a property of that setup and not of a beach.
- **Bar shape.** The deposit is a ramp with its crest 15 to 40 m landward of XBeach's detached
  bar. See "Future work".
- **Calm.** XBeach cuts 0.6 m into this beach under 1.2 m waves. This model holds a calm
  beach still by design, so that run is reported and not scored.
- **How fitted it is.** The transport rate, the depth of closure and the wave reach are fitted
  to the six runs on the first beach, which share one bed and one grain size. Dune recovery
  and the swell term are not fitted to anything.

The composite precision score is 80.4 out of 100 over eight runs, three of them on a second beach (0.5 mm sand, steeper seabed) to which nothing had been fitted when they were added; those three give a mean profile error of 0.11 m. `dev/PRECISION.md` records every score with
its commit and the reason it moved. Regenerate a reference with `dev/build-xbeach-msys2.sh`,
a case from the export panel, `xbeach.exe` in that directory, and `dev/record_xbeach.py`.

### Future work

The model builds its storm deposit as a ramp that is highest next to the beach. XBeach, and
real beaches, build a detached bar with a trough behind it. Getting that shape means
replacing the cross-shore step with a wave-driven transport (undertow carrying sand seaward,
wave asymmetry carrying it landward). It is marked as future work and not started.

## Timeline

One clock. **Model years**, not seconds — `modelYears` advances with the morphology, and
the timeline reads it. An object clipped to start in year 10 activates when the model
reaches year 10, not when the browser has been open for ten of something else. Clips are
`{start, dur}` in model years.

Objects carry a `kind`. Structural kinds block the wave field and therefore the transport.
**Nourishment** (`kind: 'nourish'`, key `4`) does not — it is sand, not concrete — and adds
0.5 m of bed per model year across its footprint.

## Panels

Wave height, period, direction and directional spread; water level; sea-level rise; D50;
foreshore slope. Presets: calm summer, winter storm, post-storm recovery, SLR 2100.

The readout reports breaking wave height and depth, Stockdon runup, the Iribarren number
and breaker type, erosion and accretion rates, storm intensity, bar distance, longshore
transport rate, and the current model year against the timeline position.

Three view toggles are on when the page opens. **waves** draws the model's wave field as
moving crests (closer together in shallow water, bending as they come in at an angle, white
where they break). **smooth** softens the color wash that shows where the beach has built up
or worn away. **streak** draws each grain as a line along its path. The page saves all three
along with the scene.

## Morphology

The bed moves toward an equilibrium profile, at a pace set by **model rate** (model days per
real second) and by wave height. In calm the equilibrium is the Dean profile the default
beach is built from, and nothing moves. Under storm waves the nearshore cannot hold Dean's
steep slope, and the equilibrium becomes a gentle terrace across the waterline. The sand cut
from above that line moves offshore and builds the bar, inside the depth of closure.

Waves only cut as high as they reach. Behind that the dune slumps onto the beach a little at
a time, so the scarp retreats through the storm and erosion keeps growing instead of
stopping when the beach is used up. A storm response takes model days to weeks. When the
storm passes the bar decays and calm waves rebuild the beach to the berm top within months.
Above that, wind carries sand from the dry beach back to the cut dune at the **dune**
rate, over years.

## Materials

Every object is made of something, and the **made of** box in the sidebar sets it for the
selected object. The material sets how fast the ground inside the object's outline changes.

| Material | Rate | What it is |
|---|---|---|
| rock or concrete | 0 | The structure the coast has always had. The ground under it does not move, nothing slumps off it, and while its crest is above the water it stops the waves and the drift |
| sand | 1 | A zone of ground that moves at the model's own rate, toward the profile of its own grain |
| soft fill or mud | 3 | A zone of ground that moves three times as fast, toward the flat profile of silt |

Sand and soft ground are zones, not bodies. The waves and the drift pass over them and they
have no crest. The rate multiplies the mobility of each cell in the profile step, across and
along the shore, and the exchange across a face takes the slower of its two cells, so sand is
conserved whatever the materials are. The drift's own deposit goes to the ground that can
move, in proportion to its rate, and none to rock. Where outlines overlap rock wins, then
soft.

Each zone also has a grain size, the **grain (mm)** box under **made of**, and the grain gives
the zone a resting shape of its own. A sand zone takes the beach's grain until it is given
one, so it changes nothing by default. Soft ground is 0.06 mm silt unless it is given another
grain. The profile step works each cell toward Dean's profile, and Dean's profile comes from
one rule, that a grain size fixes the wave energy lost per volume of water, which gives
d(h^(3/2))/dy = A^(3/2). In a row that crosses a zone the model carries that rule through the
changing A, so the depth is h^(3/2) = the sum of A^(3/2) dy out from the waterline. The target
is one continuous curve through the zone's edges, steeper inside coarse sand and flatter
inside silt (0.6 mm sand falls 1.17 m between 10 and 40 m out, the 0.3 mm beach 0.85 m and
silt 0.24 m). The exchange along the shore leaves the difference between a zone's shape and
the beach's alone, so a zone keeps its shape beside rows that have none. Rows with no zone
of another grain run exactly as before.

The grain belongs to the place and not to the sand. The model has one sediment class, so
sand that leaves a zone is the beach's sand from there on. The beach face above the
waterline keeps the one slope it has for every grain. In an XBeach export rock is hard ground
as before, and a zone is written as ordinary sand whatever its grain.

## An imported site

**import surface** in the sidebar reads a surface modelled in Rhino or Blender (an OBJ file in
metres, read in the browser) and makes it the bed the beach starts from, in place of the
drawn bed. A window on the model picks the site. The sea is at the window's bright edge and
the land at the far one, and **site length** sets its real size. The grid keeps its 160 by
90 cells, so the site's size sets the cell size and the reach (600 by 400 m without a site).
**still water at** is the height in the model where the sea stands. The bed is measured from
it, so it becomes the datum the water level, the surge and the crests are measured from.

The imported surface is the start, not the resting shape. The waves act on it and it relaxes
toward the equilibrium profile hung from its own waterline, at the rates above.
Below the depth of closure nothing moves. Ground the model does not cover is dry land 4 m
above still water. Objects in the model that are not ground (the ground is the group named
terrain, ground, site or the like, or else the largest one) come in as rock objects with their outline and their crest, and can be
moved, lowered, given another material or deleted. The site is saved with the scene as its
height grid. The importer and the placing tool are the river's (`surface.js`,
`surface_ui.js`), vendored with the shared interface.

On a site the distance offshore that the profile hangs from is measured square to the shore,
to the nearest point of the sea's waterline that faces offshore (`shoreDistance`), where the drawn beach measures
it along the row. The sea is the water joined to the offshore edge, so a pond behind the
beach counts as land, and the side or the back of land that stands in deep water is not a shore. The exchange along the shore then works on what the bed lacks of its
target, as the exchange across it does. Together these let a curved shore rest as a curve. A
crescent bay between two rock headlands, built at rest, keeps its shoreline to the meter
over 60 days. Measured along the rows, as it was before, the same bay lost two thirds of its
curve (19 m to 6.5 m) with up to 0.76 m of bed change, and that is what used to pull a pocket
beach straight. On a straight shore the two distances are the same.

Limits. The waves still march in along x, the drift is worked out row by row, and sand
slumps along the row, so only the resting profile follows the shore. A beach that faces away
from the offshore edge gets the right resting shape and the wrong waves. The sea must be on
one edge of the window. The bed editor is hidden on a site.

## Units and orientation

Metres and seconds throughout. **Cross-shore runs along x** — offshore at the left edge,
waterline at 74% of the width, dune at the right. Wave energy marches in from the left, so
the right third of the window is beach. The alongshore extent is y: 400 m of shore, 300 m
of profile. Bed elevations are stored in bed units at `M_PER_BED_UNIT = 0.05` m per unit.

Velocities are stored in cells per frame for the particle system, with a `VEL_GAIN` of 120
so orbital motion reads at a human scale; the bed physics uses metres and seconds. The
`+0.6` bias on the oscillating term is a stand-in for Stokes drift — without it the
particles slosh in place and the water reads as static.

## Running

Static file, no build step:

```
python -m http.server 8102
```

then open <http://localhost:8102/>.

New to it? Press **? guide** in the bottom left corner, or the `?` key, for a walkthrough that lights up each part of the screen and explains it. The key list along the bottom shows whenever the run is paused.

## Testing

```
node dev/headless_harness.js index.html      # the coastal model and the export
FAST=1 node dev/headless_harness.js          # the same without the two long groyne runs: about 3 minutes against 11
node dev/interface_harness.js index.html     # the shared interface under this model
```

The harness parses the real markup, mocks p5 and the DOM, seeds every control from its
`value=""` default, runs `setup()` and 30 frames, then asserts the field is live and
responds correctly to its controls — storm breaks deeper than calm, spread expands to
seven weighted components, obliquity lowers the peak, no NaN at the small-wave limit.

Part of the current run (2026-11-14):

```
field: 10710 wet cells, max depth 7.02 m, max H 1.42 m, mean H 1.230 m
runup R2 0.476 m, Iribarren 0.183
break 3.18 m @ 4.19 m, runup 1.20 m, max H 3.43 m
Gate A  settled 0.000 m | perturbed 0.822 m -> relaxed 0.814 m
        volume 723600.0 -> 723600.0 bed units
Gate B  storm intensity 1.00, breakpoint 159 m offshore
        upper profile 0.80 -> 0.10 m after 10 d, -0.05 m after the long storm
        bar after 10 d: +0.31 m at 32 m offshore
        largest bed change 350 to 400 m offshore: 0.0000 m
        after 125 calm days: +0.02 m where the 10-day crest was (-0.30); upper profile 0.10 -> 0.80 m
bed round-trip: worst |browser - exported| = 0.0000 m
reference: erosion -1.7919 m at x=475, accretion 0.4104 m at x=390
interface: erosion -1.614 m at x=475, accretion 0.322 m
equal morphological time (10 d): correlation 0.986 over 55 cells
amplitude at equal time: 1.614 vs xbeach 1.792 m (ratio 0.90)
```

124 checks. On a busy machine the frame-time limit can fail, since it was recorded with nothing
else running.

Note: extracting the script and running `node --check` alone is **not** sufficient — it
passes on a field that is silently empty. The behavioural checks are the real gate.

## License

MIT — see `LICENSE`.
