// model.js: the coastal model for the Sediment Interface.
//
// index.html is the shared interface (canvas, sediment particles, drawn bed, obstacles and
// their timeline, 3D view, sidebar), vendored unchanged from the sediment-interface repo.
// It knows nothing about how water moves. This file is the model that tells it: a wave
// field transformed across the drawn beach (refraction, shoaling, breaking), the bed change
// it drives (cross-shore profile, longshore transport, nourishment), and model time.
//
// It runs in index.html's scope, after it, and registers itself at the bottom with
// registerModel(). See MODEL EXTENSION POINT in index.html for what the interface asks of
// a model. site.js (the XBeach export) loads after this and reads this file's state.
//
// Cross-shore runs along x: offshore at x = 0, the dune at x = width. Elevations are in bed
// units, M_PER_BED_UNIT metres each, zero at still water.

// ─────────────────────────────────────────────
// SEDIMENT RULES (read by the interface's particle code through model.rules)
// ─────────────────────────────────────────────
const MIN_PARTICLE_AGE = 0.8;

const MIN_TRAVEL_X = 100;

const MAX_PARTICLE_AGE = 30;

let settleThresh = 0.20;

let erosionThresh = 1.0;

let settleProb = 0.012;

let erosionProb = 0.02;

let modelYears = 0;           // elapsed model time: the clock the timeline and morphology share


/**
 * Default archetype beach profile, in bed units.
 *
 * Offshore shelf, rising shoreface, beach face crossing the waterline, berm, then dune.
 * Sections are fractions of the canvas height (y=0 offshore, y=height landward).
 * Replaced by the coastal-conditions panel once Phase 1 lands.
 */
let bedSeedD50 = null;
// The default bed depends on x alone, and the same few thousand x values are asked for over and
// over (cell centres, the render grid, the wave grid), so each is worked out once and kept
// until the canvas width or the grain size changes. Exact, not interpolated.
let _bedCache = new Map(), _bedCacheW = -1, _bedCacheA = -1;
function defaultCoastalBedZ(x, y) {
  // The grain size the beach was built for. The D50 slider used to rebuild the whole seabed
  // the moment it moved, with no sand budget and nothing in the change overlay; it now changes
  // how the sand moves, and clear builds the beach again for it (2026-11-17 stress test).
  const A = deanA(bedSeedD50 != null ? bedSeedD50 : conditions.d50);
  if (width !== _bedCacheW || A !== _bedCacheA || _bedCache.size > 50000) {
    _bedCache.clear(); _bedCacheW = width; _bedCacheA = A;
  }
  let z = _bedCache.get(x);
  if (z === undefined) { z = defaultBedProfile(x, A); _bedCache.set(x, z); }
  return z;
}
function defaultBedProfile(x, A) {
  // Cross-shore runs along x: offshore at x=0 (left), dune at x=width (right).
  // Waterline lands at 0.74 of the width, in the right third.
  //
  // Built FROM the equilibrium rather than hand-placed. Offshore is the Dean curve for the
  // configured sediment; landward is the beach gradient the equilibrium itself uses; beyond
  // the berm crest the dune rises at its own slope. Under calm the disequilibrium is zero,
  // so the profile does not lurch toward a target it was never seeded at.
  const xShore  = 0.74 * Math.max(width, 1);
  const xMPerPx = REACH_CROSSSHORE / Math.max(width, 1);
  const Y = (xShore - x) * xMPerPx;                 // metres offshore of the waterline
  // Datum, NOT the live water level. Water rises over a fixed bed; if the profile followed
  // conditions.waterLevel a surge would lift the seabed with it and erode nothing.
  const wl = 0;

  if (Y >= 0) {                                     // shoreface: Dean h = A y^(2/3)
    // cbrt(Y*Y), not pow(Y, 2/3): with nothing drawn every bed lookup lands here.
    return (wl - A * Math.cbrt(Y * Y)) / M_PER_BED_UNIT;
  }

  const run  = -Y;
  const zBch = wl + BEACH_SLOPE * run;
  if (zBch <= wl + BERM_TOP_M) {                    // beach face
    return zBch / M_PER_BED_UNIT;
  }
  const runAtBerm = BERM_TOP_M / BEACH_SLOPE;       // dune: continues from the berm crest
  return (wl + BERM_TOP_M + (run - runAtBerm) * DUNE_SLOPE) / M_PER_BED_UNIT;
}


// The bed without the morphology layer. The equilibrium profile is referenced to the
// waterline of THIS surface, not the evolving one: a Dean profile anchored at its own
// moving shoreline is degenerate, so re-anchoring each step makes the target chase the
// bed and diverge.
function bedZ0(x, y) { return userBedZ(x, y) + depoZ(x, y); }


// Signed morphology change, same grid as depoGrid. Separated from depoGrid because
// deposition is clamped to [0, DEPO_MAX] and cannot represent erosion.
function morphZ(x, y) {
  if (!morphGrid) return 0;
  // Past the outermost cell centres the layer holds its edge value. It used to read zero
  // there, so the last row and column never saw their own change: the cross-shore step kept
  // relaxing a bed that, to it, never moved, until that row hit the clamp.
  let fx = Math.min(Math.max(x / DEPO_CELL - 0.5, 0), GW - 1);
  let fy = Math.min(Math.max(y / DEPO_CELL - 0.5, 0), GH - 1);
  let i = Math.min(Math.floor(fx), GW - 2), j = Math.min(Math.floor(fy), GH - 2);
  let tx = fx - i, ty = fy - j;
  let a = morphGrid[j * GW + i],     b = morphGrid[j * GW + i + 1];
  let c = morphGrid[(j + 1) * GW + i], d = morphGrid[(j + 1) * GW + i + 1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}


// Alongshore transport layer. Separate from morphGrid so the cross-shore relaxation
// cannot erode accretion that longshore transport deposited.
function longZ(x, y) {
  if (!longGrid) return 0;
  // Past the outermost cell centres the layer holds its edge value. It used to read zero
  // there, so the last row and column never saw their own change: the cross-shore step kept
  // relaxing a bed that, to it, never moved, until that row hit the clamp.
  let fx = Math.min(Math.max(x / DEPO_CELL - 0.5, 0), GW - 1);
  let fy = Math.min(Math.max(y / DEPO_CELL - 0.5, 0), GH - 1);
  let i = Math.min(Math.floor(fx), GW - 2), j = Math.min(Math.floor(fy), GH - 2);
  let tx = fx - i, ty = fy - j;
  let a = longGrid[j * GW + i],       b = longGrid[j * GW + i + 1];
  let c = longGrid[(j + 1) * GW + i], d = longGrid[(j + 1) * GW + i + 1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}


// ─────────────────────────────────────────────
// COASTAL WAVE FIELD
// ─────────────────────────────────────────────
// Column-by-column marching transformation, shoreward:
//   refraction by Snell (alongshore wavenumber conserved)
//   shoaling by energy-flux conservation on the oblique flux Cg*cos(theta)
//   breaking dissipation after Battjes & Janssen (1978)
//   runup after Stockdon et al. (2006)
//
//   diffraction around structures after Mase (2001), and the shelter it leaves (waveShelter)
// Infragravity is excluded by design (PLAN.md, scope boundary).

const GRAV = 9.81;

const RHO  = 1025;              // kg/m3, seawater

const VEL_GAIN = 120;           // visual gain: orbital m/s -> pixels/frame a viewer can read

let REACH_ALONGSHORE = 400;     // m, y (on an imported site: the site window's width)

let REACH_CROSSSHORE = 600;     // m, x (offshore at x=0, dune landward; on an imported site: the window's length)

const M_PER_BED_UNIT   = 0.05;  // metres of elevation per bed unit


// Morphology profile constants. BEACH_SLOPE is the subaerial beach gradient the equilibrium
// is built from — distinct from conditions.slope, which is the foreshore gradient feeding
// the runup formula. DUNE_SLOPE governs the dune beyond the berm crest.
const BEACH_SLOPE    = 0.10;

const DUNE_SLOPE     = 0.05;

const BERM_TOP_M     = 1.5;   // metres above still water: top of the active beach


// Cross-shore transport coefficient at the reference wave height, m2/s, scaled linearly with
// Hs in morphologyStep. It was 0.35 with Hs squared, which finished a storm's whole response
// inside the first model day; six XBeach runs on this bed are still cutting the beach at day
// ten, and their deposit spreads seaward about as fast at Hs 2 m as at 3.4 m. This value is
// set from the storm run's deposit, day by day (dev/PRECISION.md, 2026-11-14).
const TERRACE_SLOPE = 0.023;   // storm nearshore slope on 0.3 mm sand, read off six XBeach runs (0.021 to 0.024)
// The slope grows with the grain size, in proportion to Dean's A. It was one slope for every
// sand, fitted on 0.3 mm, so a coarse beach (steeper Dean seabed, same flat terrace) had far
// more to cut: 2.3 times the fine beach's erosion (2026-11-17 stress test, item 33). XBeach's
// three 0.5 mm runs end on 0.028 to 0.037 against 0.022 to 0.026 on 0.3 mm (1.27 to 1.47 times),
// and A is 1.29 times larger. Scaled with A, the terrace starts the same distance offshore on
// every sand and the storm profile is the fine one stretched in height.
const TERRACE_D50_REF = 0.30, TERRACE_A_EXP = 0.5;
let _terraceARef = 0;
function terraceSlope(A) {
  if (!_terraceARef) _terraceARef = deanA(TERRACE_D50_REF);
  return TERRACE_SLOPE * Math.pow(A / _terraceARef, TERRACE_A_EXP);
}
// Fitted to the six XBeach runs: at 0.10 and 0.20 the mean profile error is 0.107
// and 0.138 m against 0.092 m here. XBeach's scarp foot sits within 0.6 m of the still water
// level in every run, which is the same statement.
const WAVE_REACH_PER_HS = 0.15;
const SLUMP_WET = 0.3, SLUMP_DRY = 1.0;   // XBeach's wetslp and dryslp defaults
const SLUMP_PASSES = 4;
const TRANSPORT_D0   = 0.0023;

const TRANSPORT_HREF = 1.5;

// Alongshore spreading. The cross-shore step above works on each row by itself, so nothing
// evened the bed out from one row to the next, and the grains' deposits, which land at random,
// grew into stripes across the shore over a long run (120 storm days: 0.15 m of row-to-row
// roughness at 2.9 h steps, 0.30 m at 0.8 h). The same exchange now runs along each column,
// at the same diffusivity, over all the wet bed within wave reach, and stops at a structure,
// so a groyne still holds the sand on its updrift side. It reaches past the depth of closure
// on purpose: the grains settle out there too, and limited to the cross-shore mobility it
// left their deposits standing (0.32 m rough against 0.05 m, 40 storm days at 8.6 h steps).
// On a straight beach every row is the same and this moves nothing.
const ALONG_D_FACTOR = 1.0;   // alongshore diffusivity as a multiple of the cross-shore one   // alongshore diffusivity as a multiple of the cross-shore one

// The grains' deposits are sand settling out of the water, so they arrive at a rate in
// model time. A grain used to add the same height on every frame it settled, so the bed
// grew faster per model day the slower the model ran, or the faster the machine drew.
// A grain now carries DEPO_AMOUNT for every DEPO_DT_REF of model time in its frame: the
// amount it always carried at the default rate (2 model days a second at 60 frames).
const DEPO_DT_REF = (1 / 60) * 2.0 * 86400;   // model seconds

// Depth of closure in metres below the live water level: 2 m + 0.8 Hs. Seaward of it the bed
// does not move; mobility falls linearly to zero over the outer half of that depth. XBeach's
// deposit ends at 2.8 m depth in the calm run and 4 to 5.4 m in the storm runs. Without this
// the eroded sand spread as a thin film over the whole seabed out to the offshore edge.
// Swell reaches deeper than a sea of the same height. In the XBeach references wave height
// and period rise together (Tp is within half a second of 5.8 + 1.83 Hs in every run), so
// they cannot say which of the two sets the closure depth, and the fit above is written in
// height alone. The swell term is the period beyond that line: zero on every reference run,
// so it leaves the fit and the score untouched. Its size, 0.8 m per second, is a choice and
// is not fitted to anything. It is there so that a season of long, low swell (the recovery
// preset, 0.9 m at 9 s) can bring back the sand a storm left below the reach of a short sea.
const CLOSURE_PER_SWELL_S = 0.8, SWELL_T0 = 5.8, SWELL_T_PER_HS = 1.83;
const CLOSURE_FADE_END = 1.25;   // mobility reaches zero at this multiple of the closure depth
const CLOSURE_BASE_M = 2.0;

const CLOSURE_PER_HS = 0.8;

let conditions = {
  Hs: 1.20,          // m, offshore significant wave height
  Tp: 8.0,           // s, peak period
  dirDeg: 0,         // deg from shore-normal, +ve to the right
  spreadDeg: 0,      // deg, 0 = monochromatic
  waterLevel: 0.0,   // m above datum (tide + SLR)
  d50: 0.30,         // mm, not yet used by the wave field (Phase 2)
  slope: 0.020,      // foreshore gradient, used by runup
};

let breakerGamma = 0.78;


// Hysteresis band on the breaking mask, as fractions of breakerGamma*h.
// A single threshold re-tested every frame lets cells that sit near the limit flicker on
// and off. Kazolea (2024, HDR Université de Bordeaux) names this "intermittency of the
// detection" as one of the two causes of instability at a breaking / non-breaking
// interface, and it is the one cause we can remove without changing the physics: a cell
// starts breaking at BREAK_ON and keeps breaking down to BREAK_OFF, so the mask changes
// only when the wave height moves a real distance past the limit rather than crossing it.
// 0.85 and 0.77 since 2026-11-18. At 0.97 and 0.89 with Battjes-Janssen's full dissipation the
// waves lost so much height before reaching the limit that the surf zone narrowed by a third
// (100 m to 67 m for 2 m waves) and the half groyne trapped 1.7 times XBeach's fillet. At 0.85,
// about 6% of waves breaking, the surf zone is 107 m and the groyne fillets match (see
// longshoreGain).
const BREAK_ON  = 0.85;

const BREAK_OFF = 0.77;

let waveComponents = [];

let waveHComp      = [];
// The wavenumber in each cell from the latest march, and the period it was solved for. Every
// component has the peak period, so one solve serves them all and applyField() reads it back
// instead of solving again from the deep-water guess in every cell (frame time, 2026-11-18).
let waveK = null, waveKT = NaN;
// Energy-weighted direction of the components (sum of w H^2 sin th and w H^2 cos th), turned
// into waveAngle by combineComponents().
let waveDirS = new Float32Array(0), waveDirC = new Float32Array(0);

let waveH          = new Float32Array(SIZE);

let waveDepth      = new Float32Array(SIZE);

let waveBreaking   = new Uint8Array(SIZE);

let waveAngle      = new Float32Array(SIZE);   // breaking angle from shore-normal, rad

let runupR2 = 0, runupSetup = 0, runupSwash = 0, iribarren = 0;

let breakHb = 0, breakDepth = 0, breakCount = 0;


/** Newton solution of the linear dispersion relation w^2 = g k tanh(k h). */
function wavenumberK(T, h, kHint) {
  const w2 = Math.pow(2 * Math.PI / T, 2);
  // Seed from the neighbouring cell when one is available: adjacent depths are close, so
  // this converges in two or three iterations instead of marching from the deep-water guess.
  let k = (kHint && isFinite(kHint) && kHint > 0) ? kHint : w2 / GRAV;
  for (let it = 0; it < 12; it++) {
    const th = Math.tanh(k * h);
    const f  = GRAV * k * th - w2;
    const df = GRAV * (th + k * h * (1 - th * th));
    if (Math.abs(df) < 1e-12) break;
    const kn = k - f / df;
    if (!isFinite(kn) || kn <= 0) break;
    if (Math.abs(kn - k) < 1e-9) { k = kn; break; }
    k = kn;
  }
  return k;
}


/** Group velocity Cg = n*C from linear theory. */
function groupVelocity(T, h, kKnown) {
  const hh = Math.max(h, 0.05);
  // The caller has usually just solved for k at this same depth. Re-solving it here doubled
  // the dispersion cost of every cell in the march.
  const k  = (kKnown && isFinite(kKnown) && kKnown > 0) ? kKnown : wavenumberK(T, hh);
  const kh = k * hh;
  const c  = (2 * Math.PI / T) / k;
  const n  = 0.5 * (1 + (2 * kh) / Math.max(Math.sinh(2 * kh), 1e-9));
  return n * c;
}


/** Bed elevation in metres (bed units are not metres). */
function bedMeters(x, y) { return bedZ(x, y) * M_PER_BED_UNIT; }
// The bed at the centre of bed cell q = gy * GW + gx, in bed units: what bedZ() returns there, without its
// five bilinear lookups. At a cell centre each of them is the cell's own value, so this is the same number,
// added in the same order. The bed step reads every cell every frame (2026-12-11 profile: the lookups were
// 15% of the coast's time).
// Where no bed is drawn the base is the default beach or an imported site, which does not change from frame
// to frame: it is kept per cell (coastBaseCells(), called once at the start of a bed step) until the bed, the
// canvas or the grain size the beach was built for changes.
let baseCell = null, baseKey = '';
function coastBaseCells() {
  const key = drawnBedSig() + '|' + width + '|' + height + '|' + GW + '|' + GH + '|' + conditions.d50;
  if (baseCell && baseCell.length === GW * GH && key === baseKey) return;
  if (!baseCell || baseCell.length !== GW * GH) baseCell = new Float64Array(GW * GH);
  baseKey = key;
  for (let gy = 0; gy < GH; gy++) { const y = (gy + 0.5) * DEPO_CELL; for (let gx = 0; gx < GW; gx++) baseCell[gy * GW + gx] = userBedZ((gx + 0.5) * DEPO_CELL, y); }
}
function bedCellZ(q, x, y) {
  const base = (userBedGrid && bedPoints.length >= 2) ? userBedGrid[q] : baseCell[q];
  return base + (depoGrid ? depoGrid[q] : 0) + morphGrid[q] + longGrid[q] + (pickGrid ? pickGrid[q] : 0);
}


/** Still-water depth in metres at grid cell (i, j). Negative means dry land. */
// Inside a wave field step the bed does not change, and every component reads every cell's depth: the
// depths are worked out once at the start of the step and read from there until it ends (2026-12-11
// profile: the bed lookups were a third of the wave step).
let _depthGrid = null, _depthOn = false;
function depthAt(i, j) {
  if (_depthOn) return _depthGrid[IX(i, j)];
  return conditions.waterLevel - bedMeters(i * cellW, j * cellH);
}
function depthGridFill() {
  if (!_depthGrid || _depthGrid.length !== SIZE) _depthGrid = new Float64Array(SIZE);
  for (let j = 0; j <= NY + 1; j++) for (let i = 0; i <= NX + 1; i++) _depthGrid[IX(i, j)] = conditions.waterLevel - bedMeters(i * cellW, j * cellH);
}


/**
 * Expand the conditions into wave components.
 * Monochromatic when spreadDeg is ~0; otherwise 7 wrapped-Gaussian directional bins.
 * Weights sum to 1 so that sum(w*H^2) recovers the total offshore energy.
 */
function buildComponents() {
  if (conditions.spreadDeg <= 0.5) {
    return [{ Hs: conditions.Hs, Tp: conditions.Tp, dirDeg: conditions.dirDeg, weight: 1 }];
  }
  const n = 7;
  const sigma = conditions.spreadDeg * Math.PI / 180;
  const out = [];
  let wsum = 0;
  for (let i = 0; i < n; i++) {
    const t = (i - (n - 1) / 2) / ((n - 1) / 2);            // -1 .. 1
    const offset = t * 1.5 * sigma;                          // +/- 1.5 sigma
    const w = Math.exp(-0.5 * Math.pow(t * 1.5, 2));         // Gaussian in bin space
    const dirDeg = conditions.dirDeg + offset * 180 / Math.PI;
    // A bin at 90 deg or more is heading out to sea, not arriving: left out, as XBeach does.
    // (They were folded back as arriving waves, 39% of the energy at dir 80 / spread 45.)
    if (Math.abs(dirDeg) >= 90) continue;
    out.push({ Hs: conditions.Hs, Tp: conditions.Tp, dirDeg, weight: w });
    wsum += w;
  }
  if (!out.length) return [{ Hs: conditions.Hs, Tp: conditions.Tp, dirDeg: Math.max(-89, Math.min(89, conditions.dirDeg)), weight: 1 }];
  for (const c of out) c.weight /= wsum;
  return out;
}


/**
 * March one component shoreward, all alongshore rows together, one cross-shore column at a time.
 * State carried per row: H, theta, k, Cg.
 *
 * Each step: refraction (Snell, alongshore wavenumber kept) and shoaling (energy flux kept) along the
 * row, Battjes and Janssen breaking; then the energy moves alongshore, carried with the waves'
 * direction (upwind, tan(theta) dx / dy of a row per step) and spread by diffraction, Mase's (2001)
 * energy balance term with kappa = 2.5,
 *     d(E Cg cos theta)/dx = kappa / (2 omega) [ d/dy( C Cg cos^2 theta dE/dy ) - 1/2 C Cg cos^2 theta d2E/dy2 ],
 * solved implicitly across the rows (the explicit step would need dx far shorter than a cell).
 * Land and structures absorb: their cells hold no energy, so behind a structure the march starts
 * from nothing and diffraction fills the lee in from its sides.
 * (Stage 3 of the wave drawing work. Until then each row marched on its own and
 * skipped a structure's cells, so the waves came out behind it at full height: no shadow at all.)
 */
const DIFFRACTION_KAPPA = 2.5;
let diffractionOn = true;
// The shelter share: how much of the wave energy arriving at a cell got past the structures, 1 on an
// open beach and 0 against the back of a wall. It is carried and spread with the energy, by the same
// steps, but breaking takes nothing off it, so it tells shelter apart from breaking. The drift needs
// that (computeLongshore). Worked out only while a structure stands in the water, so an open beach is
// untouched. Dry land sends nothing and takes nothing, and the side of a wall takes nothing either: the
// water beside a groyne, on the side the waves come from, is not in its shadow.
let waveShelter = null, shelterOn = false;
function transformComponent(ci, comp) {
  const T = comp.Tp, w = 2 * Math.PI / T;
  const out = waveHComp[ci];
  out.fill(0);
  if (ci === 0) {
    if (!waveK || waveK.length !== SIZE) waveK = new Float64Array(SIZE);
    waveK.fill(0); waveKT = T;
  }

  // Step lengths in metres (marching is +x, from offshore to dune; rows are y).
  const dxm = cellW * (REACH_CROSSSHORE / Math.max(width, 1));
  const dym = cellH * (REACH_ALONGSHORE / Math.max(height, 1));
  const sin0 = Math.max(-0.999, Math.min(0.999, Math.sin(comp.dirDeg * Math.PI / 180)));

  const R = NY + 2;
  const Hp = new Float64Array(R), thp = new Float64Array(R), kp = new Float64Array(R), Cgp = new Float64Array(R);
  const E = new Float64Array(R), wet = new Uint8Array(R), hh = new Float64Array(R), kk = new Float64Array(R), th = new Float64Array(R), Cgc = new Float64Array(R);
  const a = new Float64Array(R), b = new Float64Array(R), c = new Float64Array(R), d = new Float64Array(R);
  const S = shelterOn ? new Float64Array(R).fill(1) : null;
  for (let j = 1; j <= NY; j++) {
    const h0 = Math.max(depthAt(1, j), 0.05);
    kp[j] = wavenumberK(T, h0); Cgp[j] = groupVelocity(T, h0); thp[j] = Math.asin(sin0); Hp[j] = comp.Hs;
  }

  for (let i = 1; i <= NX; i++) {          // shoreward, one column at a time
    // 1. along each row: refraction, shoaling, breaking
    for (let j = 1; j <= NY; j++) {
      const idx = IX(i, j), h = depthAt(i, j);
      if (h <= 0.05 || solid[idx]) { wet[j] = 0; E[j] = 0; continue; }
      wet[j] = 1; hh[j] = h;
      const k = wavenumberK(T, h, kp[j]);
      if (ci === 0) waveK[idx] = k;
      const Cg = groupVelocity(T, h, k);
      let sinT = Math.max(-0.999, Math.min(0.999, Math.sin(thp[j]) * (kp[j] / k)));
      const t = Math.asin(sinT);
      const fluxPrev = Math.max(Cgp[j] * Math.cos(thp[j]), 1e-6), flux = Math.max(Cg * Math.cos(t), 1e-6);
      let H = Hp[j] * Math.sqrt(fluxPrev / flux);
      const Hmax = breakerGamma * h, Hrms = H / Math.SQRT2;
      if (Hrms > 1e-6) {
        const Qb = Math.exp(-Math.pow(Hmax / Hrms, 2));
        const D = 0.25 * RHO * GRAV * (1 / T) * Qb * Hmax * Hmax;
        if (D > 0) {
          // H is the significant height, so the energy is rho g H^2 / 16 (rho g Hrms^2 / 8).
          // It was rho g H^2 / 8, which took off half the energy Battjes and Janssen do
          // (2026-11-17 stress test, item 34).
          const En = RHO * GRAV * H * H / 16, dE = D * dxm / flux;
          H = Math.sqrt(16 * Math.max(En - dE, 0) / (RHO * GRAV));
        }
      }
      E[j] = H * H; kk[j] = k; th[j] = t; Cgc[j] = Cg;
    }
    if (diffractionOn) {
      // 2. carried alongshore with the waves' direction: upwind, wet rows only
      d.set(E);
      for (let j = 1; j <= NY; j++) {
        if (!wet[j]) continue;
        const s = Math.tan(th[j]) * dxm / dym;              // rows crossed per step (|s| < 1 for |theta| < 50 deg here)
        const up = s >= 0 ? j - 1 : j + 1, sa = Math.min(Math.abs(s), 1);
        const Eu = (up >= 1 && up <= NY) ? (wet[up] ? d[up] : 0) : d[j];   // a dry or solid neighbour sends nothing
        E[j] = d[j] + sa * (Eu - d[j]);
      }
      // 3. diffraction, implicit across the rows: E - r (E[j+1] - 2E + E[j-1]) = E_old
      for (let j = 1; j <= NY; j++) {
        if (!wet[j]) { a[j] = 0; b[j] = 1; c[j] = 0; d[j] = 0; continue; }
        // Mase's term is kappa/(2 omega) [ d/dy(C Cg cos^2 dE/dy) - 1/2 C Cg cos^2 d2E/dy2 ]: with the
        // coefficient smooth across a few rows, half of it; per unit of energy flux (Cg cos theta) and with
        // C / omega = 1 / k, r = kappa cos(theta) dx / (4 k dy^2)
        const r = DIFFRACTION_KAPPA * Math.cos(th[j]) * dxm / (4 * kk[j] * dym * dym);
        // edges of the reach: no flux through them; a dry or solid neighbour holds no energy
        const lo = j > 1, hi = j < NY;
        a[j] = lo ? -r : 0; c[j] = hi ? -r : 0; b[j] = 1 + (lo ? r : 0) + (hi ? r : 0); d[j] = E[j];
        if (lo && !wet[j - 1]) a[j] = 0;
        if (hi && !wet[j + 1]) c[j] = 0;
      }
      // Thomas algorithm
      for (let j = 2; j <= NY; j++) { const m = a[j] / b[j - 1]; b[j] -= m * c[j - 1]; d[j] -= m * d[j - 1]; }
      E[NY] = d[NY] / b[NY];
      for (let j = NY - 1; j >= 1; j--) E[j] = (d[j] - c[j] * E[j + 1]) / b[j];
    }
    if (S) {
      // the shelter share, by steps 2 and 3
      for (let j = 1; j <= NY; j++) if (!wet[j]) S[j] = 0;
      if (diffractionOn) {
        d.set(S);
        for (let j = 1; j <= NY; j++) {
          if (!wet[j]) continue;
          const s = Math.tan(th[j]) * dxm / dym, up = s >= 0 ? j - 1 : j + 1, sa = Math.min(Math.abs(s), 1);
          const Su = up >= 1 && up <= NY && (wet[up] || solid[IX(i, up)]) ? d[up] : d[j];
          S[j] = d[j] + sa * (Su - d[j]);
        }
        for (let j = 1; j <= NY; j++) {
          a[j] = 0; b[j] = 1; c[j] = 0; d[j] = S[j];
          if (!wet[j]) continue;
          const r = DIFFRACTION_KAPPA * Math.cos(th[j]) * dxm / (4 * kk[j] * dym * dym);
          if (j > 1 && wet[j - 1])  { a[j] = -r; b[j] += r; }
          if (j < NY && wet[j + 1]) { c[j] = -r; b[j] += r; }
        }
        for (let j = 2; j <= NY; j++) { const m = a[j] / b[j - 1]; b[j] -= m * c[j - 1]; d[j] -= m * d[j - 1]; }
        S[NY] = d[NY] / b[NY];
        for (let j = NY - 1; j >= 1; j--) S[j] = (d[j] - c[j] * S[j + 1]) / b[j];
      }
      for (let j = 1; j <= NY; j++) if (wet[j]) waveShelter[IX(i, j)] += comp.weight * S[j];
    }
    // 4. write the column, cap at the breaker height, carry the state
    for (let j = 1; j <= NY; j++) {
      const idx = IX(i, j);
      if (!wet[j]) { Hp[j] = 0; continue; }                 // behind land or a structure the march starts from nothing
      let H = Math.sqrt(Math.max(E[j], 0));
      const Hmax = breakerGamma * hh[j];
      if (H > Hmax) H = Hmax;
      out[idx] = H;
      // Longshore transport and the crests follow the energy-weighted mean direction of the
      // components. (Bin 0 alone, as it once was, is the weakest, most oblique edge of the
      // spread, which ran the drift the wrong way. 2026-11-17 stress test.)
      const e = comp.weight * H * H;
      waveDirS[idx] += e * Math.sin(th[j]); waveDirC[idx] += e * Math.cos(th[j]);
      Hp[j] = H; thp[j] = th[j]; kp[j] = kk[j]; Cgp[j] = Cgc[j];
    }
  }
}


/** Energy-combine the component fields into waveH. */
function combineComponents() {
  const n = waveComponents.length;
  const acc = new Float32Array(SIZE);
  let wsum = 0;
  for (let c = 0; c < n; c++) {
    const arr = waveHComp[c], w = waveComponents[c].weight;
    for (let idx = 0; idx < SIZE; idx++) acc[idx] += w * arr[idx] * arr[idx];
    wsum += w;
  }
  for (let idx = 0; idx < SIZE; idx++) {
    if (waveDirC[idx] > 0 || waveDirS[idx] !== 0) waveAngle[idx] = Math.atan2(waveDirS[idx], waveDirC[idx]);
  }
  const inv = wsum > 0 ? 1 / wsum : 1;
  for (let idx = 0; idx < SIZE; idx++) waveH[idx] = Math.sqrt(acc[idx] * inv);
}


/** Orbital velocity, depth field and the breaking mask. */
function applyField() {
  const T = conditions.Tp;
  const ang = conditions.dirDeg * Math.PI / 180;
  const osc = Math.sin(simTime * (2 * Math.PI / T));
  const dtF = 1 / 60;                                   // assumed frame time
  const cWm = Math.max(cellW * (REACH_CROSSSHORE / Math.max(width, 1)), 1e-3);
  const cHm = Math.max(cellH * (REACH_ALONGSHORE / Math.max(height, 1)), 1e-3);
  breakCount = 0;

  for (let j = 1; j <= NY; j++) {
    for (let i = 1; i <= NX; i++) {
      const idx = IX(i, j);
      const h = depthAt(i, j);
      waveDepth[idx] = h;

      if (h <= 0.05 || solid[idx] || waveH[idx] <= 1e-4) {
        u[idx] = 0; v[idx] = 0; waveBreaking[idx] = 0; continue;
      }

      const k  = (waveKT === T && waveK[idx] > 0) ? waveK[idx] : wavenumberK(T, h);
      const sh = Math.max(Math.sinh(k * h), 1e-6);
      const amp = (waveH[idx] / 2) * ((2 * Math.PI / T) / sh);   // m/s near the bed

      // getVelocityAt() expects CELLS PER FRAME: it multiplies by cellW/cellH to get px.
      // Shore-normal is +x, so the alongshore component is sin(ang).
      // The +0.25 offset gives the oscillation a net onshore bias — a stand-in for Stokes
      // drift. Without it the particles slosh in place and the water reads as static.
      u[idx] = (amp * Math.cos(ang) * (osc + 0.6) * VEL_GAIN * dtF) / cWm;
      v[idx] = (amp * Math.sin(ang) * (osc + 0.6) * VEL_GAIN * dtF) / cHm;

      const Hb = breakerGamma * h;
      const hOn = Hb * BREAK_ON, hOff = Hb * BREAK_OFF;
      const keepBreaking = waveBreaking[idx] === 1;
      if (keepBreaking ? waveH[idx] >= hOff : waveH[idx] >= hOn) {
        waveBreaking[idx] = 1;
        breakCount++;
        if (waveH[idx] > breakHb) { breakHb = waveH[idx]; breakDepth = h; }
      } else {
        waveBreaking[idx] = 0;
      }
    }
  }
}


/**
 * Stockdon et al. (2006) eq. 18, R2 (2% exceedance runup) on a plane foreshore:
 *   R2 = 1.1 * ( 0.35*beta*sqrt(H0*L0) + 0.5*sqrt(H0*L0*(0.563*beta^2 + 0.004)) )
 * L0 is the deep-water wavelength g*T^2/(2*pi).
 */
function computeRunup() {
  const T = conditions.Tp, H0 = conditions.Hs, b = conditions.slope;
  const L0 = GRAV * T * T / (2 * Math.PI);
  const root = Math.sqrt(Math.max(H0 * L0, 0));
  runupSetup = 0.35 * b * root;
  runupSwash = 0.5 * Math.sqrt(Math.max(H0 * L0 * (0.563 * b * b + 0.004), 0));
  runupR2    = 1.1 * (runupSetup + runupSwash);
  iribarren  = b / Math.sqrt(Math.max(H0 / L0, 1e-9));
}

function waveFieldStep() {
  buildSolidMask();

  waveComponents = buildComponents();
  if (waveHComp.length !== waveComponents.length) {
    waveHComp = waveComponents.map(() => new Float32Array(SIZE));
  }

  breakHb = 0; breakDepth = 0;
  if (waveDirS.length !== SIZE) { waveDirS = new Float32Array(SIZE); waveDirC = new Float32Array(SIZE); }
  waveDirS.fill(0); waveDirC.fill(0);

  depthGridFill(); _depthOn = true;
  shelterOn = false;
  for (let c = 0; c < SIZE && !shelterOn; c++) if (solid[c] && _depthGrid[c] > 0.05) shelterOn = true;
  if (!waveShelter || waveShelter.length !== SIZE) waveShelter = new Float32Array(SIZE);
  waveShelter.fill(0);                                    // the component weights sum to 1
  try {
    for (let c = 0; c < waveComponents.length; c++) transformComponent(c, waveComponents[c]);
    combineComponents();
    applyField();
  } finally { _depthOn = false; }
  computeRunup();
}


// ─────────────────────────────────────────────
// CROSS-SHORE RESPONSE  (Phase 2)
// ─────────────────────────────────────────────
// Exner continuity with a relaxed equilibrium profile:
//
//   dz/dt = (z_eq - z) / T
//
// z_eq is the Dean profile h = A*y^(2/3) offshore, continued at the foreshore gradient
// on land. A comes from the settling velocity of the bed material (Soulsby 1997), so
// grain size controls the profile shape.
//
// Under wave energy z_eq is modified: the subaerial foreshore flattens (erosion of the
// upper profile) and a bar appears at the breakpoint (deposition where the waves break).
// Both are driven by the same storm intensity, so the two responses stay coupled.
//
// Limitation, stated plainly: relaxation is a target-seeking model, not a flux-conserving
// one. It does not conserve volume exactly. Volume conservation belongs with nourishment
// and alongshore transport in Phase 3.

const POROSITY = 0.40;

let morphGrid = null;

let modelDaysPerSec = 2.0;     // model days per real second

// Wind-blown dune recovery, m3 per metre of shore per year. Field rates of dune growth are
// roughly 5 to 15. XBeach has no wind, so unlike the storm numbers this is not fitted to
// anything; it is a slider.
let duneRate = 10;

let morphEnabled = true;

let lastMaxErosion = 0, lastMaxAccretion = 0, barDistanceM = 60, stormNow = 0;

let shoreRef = null, refWaterLevel = 0;   // per alongshore row (GH), at mean sea level
let shoreLive = null, liveWaterLevel = 0;  // the same at the live water level (tide or surge)
// Mean sea level: datum plus sea-level rise. The water level slider (tide or surge) rides on it.
function meanSeaLevel() { return conditions.slr || 0; }


/**
 * Waterline reference per row: where the bed WITHOUT the morphology layer meets the water.
 *
 * Two of them. The beach the waves rebuild in calm hangs from mean sea level (datum plus
 * SLR), so sea-level rise lifts it for good and sand comes off the beach to raise the
 * nearshore. The storm cut hangs from the live water level, so a surge lets a storm cut
 * higher while it lasts and lets go when the water goes down. Until 2026-11-18 the whole
 * target followed the live water level, so a surge acted as a sea-level rise: 0.1 m waves at
 * +1 m cut 5 m3/m in ten days, and the beach a one-day surge cut never came back (stress
 * test item 31).
 *
 * It is taken from the bed without the morphology layer on purpose. Re-anchoring to the
 * evolving shoreline each step makes the target chase the bed, which diverges.
 *
 * Until 2026-11-14 it was anchored at the first morphology step and held, because under the
 * old storm target re-anchoring on a water-level change cancelled the storm signal. That
 * meant the same storm gave a different answer depending on whether the surge was already
 * up when the bed was reset: the precision score saw a +0.17 m bar where the page saw
 * +0.08 m. The capped-slope target does not have that problem, since the terrace lies far
 * below the beach wherever the origin is.
 */
// The waterline the target hangs from is found again when the drawn bed is edited. It was kept
// until clear: a beach drawn after the model had run stayed tied to a waterline about 94 m
// away and cut three times too much in calm water (2026-11-17 stress test). Read from the
// drawn bed itself, so the every-8-frames bed refresh does not count as an edit.
let shoreSig = '';
function drawnBedSig() { return JSON.stringify(bedPoints) + JSON.stringify(bedXSections) + bedSeedD50 + (coastTerrain ? 'site' + coastTerrain.version : ''); }
function shoreRefAt(gy) {
  if (gy === 0) { const sig = drawnBedSig(); if (sig !== shoreSig) { shoreSig = sig; shoreRef = null; shoreLive = null; } }
  const msl = meanSeaLevel();
  if (!shoreRef || shoreRef.length !== GH || refWaterLevel !== msl) {
    shoreRef = new Float32Array(GH);
    refWaterLevel = msl;
    for (let j = 0; j < GH; j++) {
      const s = shorelineXPx(j, true, msl);
      shoreRef[j] = s === null ? -1 : s;
    }
  }
  return shoreRef[gy] >= 0 ? shoreRef[gy] : null;
}
/** The same reference at the live water level, which the storm cut hangs from. */
function shoreLiveAt(gy) {
  if (!shoreLive || shoreLive.length !== GH || liveWaterLevel !== conditions.waterLevel) {
    shoreLive = new Float32Array(GH);
    liveWaterLevel = conditions.waterLevel;
    for (let j = 0; j < GH; j++) {
      const s = shorelineXPx(j, true, liveWaterLevel);
      shoreLive[j] = s === null ? -1 : s;
    }
  }
  return shoreLive[gy] >= 0 ? shoreLive[gy] : null;
}


// THE DISTANCE TO THE SHORE ON A SITE (stage 3, step 3d, 2026-12-14). A row's waterline serves a
// straight beach: every cell's distance offshore is measured along its row. On an imported site
// the shore turns, and along a row that meets it at an angle the distance comes out too long, so
// the target lies too deep there and the profile step fills the middle of a bay and cuts its
// flanks: a pocket beach built at rest lost more than half its curve in 60 days. On a site the
// distance is measured square to the shore instead: to the nearest point of the waterline of the
// sea that faces offshore. The sea is the water joined to the offshore edge. Metres, positive in the sea and negative on land (a
// pond behind the beach is land). Worked out from the bed without the morphology layer, as the
// row waterlines are, once for a bed and a water level.
const _shoreFields = new Map();
let shoreFollow = true;                           // off: a site's rows are measured along the row, as before (for the checks)
function shoreDistance(level) {
  if (!coastTerrain || !GW || !GH) return null;
  coastBaseCells();
  const key = shoreSig + '|' + level + '|' + GW + '|' + GH + '|' + width + '|' + height;
  let f = _shoreFields.get(key);
  if (f !== undefined) return f;
  if (_shoreFields.size > 3) _shoreFields.clear();
  const n = GW * GH, zb = new Float32Array(n), sea = new Uint8Array(n);
  const useGrid = userBedGrid && bedPoints.length >= 2;
  for (let q = 0; q < n; q++) zb[q] = ((useGrid ? userBedGrid[q] : baseCell[q]) + (depoGrid ? depoGrid[q] : 0)) * M_PER_BED_UNIT - level;
  const stack = [];
  for (let gy = 0; gy < GH; gy++) if (zb[gy * GW] < 0) { sea[gy * GW] = 1; stack.push(gy * GW); }
  while (stack.length) {
    const q = stack.pop(), gx = q % GW, gy = (q - gx) / GW;
    if (gx > 0      && !sea[q - 1]  && zb[q - 1]  < 0) { sea[q - 1] = 1;  stack.push(q - 1); }
    if (gx < GW - 1 && !sea[q + 1]  && zb[q + 1]  < 0) { sea[q + 1] = 1;  stack.push(q + 1); }
    if (gy > 0      && !sea[q - GW] && zb[q - GW] < 0) { sea[q - GW] = 1; stack.push(q - GW); }
    if (gy < GH - 1 && !sea[q + GW] && zb[q + GW] < 0) { sea[q + GW] = 1; stack.push(q + GW); }
  }
  // the nearest waterline point of each cell, in cells: seeded where sea meets land, at the place
  // between the two cell centres where the bed crosses the water level, then carried outward
  const px = new Float32Array(n), py = new Float32Array(n), best = new Float64Array(n).fill(Infinity);
  const dxm = DEPO_CELL * REACH_CROSSSHORE / Math.max(width, 1), dym = DEPO_CELL * REACH_ALONGSHORE / Math.max(height, 1);
  const offer = (q, X, Y) => {
    const gx = q % GW, gy = (q - gx) / GW, ex = (X - gx) * dxm, ey = (Y - gy) * dym, d = ex * ex + ey * ey;
    if (d < best[q]) { best[q] = d; px[q] = X; py[q] = Y; }
  };
  let seeds = 0;
  for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) {
    const q = gy * GW + gx;
    // Only waterline that faces the sea: water on the offshore side, land on the other. The side or
    // the back of a block of land standing in deep water (a quay, a corner the model lacks, the lee of
    // an island) is not a beach, and counted as shore it drew sand off the beach to build one. A shore
    // that turns still has a crossing like this in every row it passes through.
    if (gx === GW - 1 || !sea[q] || sea[q + 1]) continue;
    const a = zb[q], b = zb[q + 1], t = b >= 0 ? Math.max(0, Math.min(1, a / (a - b))) : 0.5;
    offer(q, gx + t, gy); offer(q + 1, gx + t, gy); seeds++;
  }
  if (!seeds) { _shoreFields.set(key, null); return null; }
  for (let pass = 0; pass < 2; pass++) {
    for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) {
      const q = gy * GW + gx;
      if (gx > 0 && best[q - 1] < Infinity) offer(q, px[q - 1], py[q - 1]);
      if (gy > 0) {
        if (best[q - GW] < Infinity) offer(q, px[q - GW], py[q - GW]);
        if (gx > 0 && best[q - GW - 1] < Infinity) offer(q, px[q - GW - 1], py[q - GW - 1]);
        if (gx < GW - 1 && best[q - GW + 1] < Infinity) offer(q, px[q - GW + 1], py[q - GW + 1]);
      }
    }
    for (let gy = GH - 1; gy >= 0; gy--) for (let gx = GW - 1; gx >= 0; gx--) {
      const q = gy * GW + gx;
      if (gx < GW - 1 && best[q + 1] < Infinity) offer(q, px[q + 1], py[q + 1]);
      if (gy < GH - 1) {
        if (best[q + GW] < Infinity) offer(q, px[q + GW], py[q + GW]);
        if (gx < GW - 1 && best[q + GW + 1] < Infinity) offer(q, px[q + GW + 1], py[q + GW + 1]);
        if (gx > 0 && best[q + GW - 1] < Infinity) offer(q, px[q + GW - 1], py[q + GW - 1]);
      }
    }
  }
  f = new Float32Array(n);
  for (let q = 0; q < n; q++) f[q] = Math.sqrt(best[q]) * (sea[q] ? 1 : -1);
  _shoreFields.set(key, f);
  return f;
}


/** Soulsby (1997) settling velocity for a quartz grain, m/s. */
function settlingVelocity(d50mm) {
  const d = Math.max(d50mm, 0.05) / 1000;
  const nu = 1.36e-6;                                   // kinematic viscosity, m2/s
  const Dstar = d * Math.pow(GRAV * 1.65 / (nu * nu), 1 / 3);
  return (nu / d) * (Math.sqrt(10.36 * 10.36 + 1.049 * Math.pow(Dstar, 3)) - 10.36);
}


/** Dean profile coefficient A in m^(1/3), from grain size. */
// Kept for the last grain size asked: the default bed calls this for every cell it builds,
// and with the settling velocity it was half of the coast's frame time.
let _deanD50 = NaN, _deanAVal = 0;
function deanA(d50mm) {
  if (d50mm === _deanD50) return _deanAVal;
  const ws = Math.max(settlingVelocity(d50mm) * 100, 0.1);   // cm/s
  _deanD50 = d50mm; _deanAVal = 0.067 * Math.pow(ws, 0.44);
  return _deanAVal;
}


/**
 * Storm intensity 0..1: how far the waves have flattened the nearshore target (see
 * equilibriumZ). 0 at the default 1.2 m and below, so a calm beach is at rest; 1 from 2.0 m.
 * Wave height only. A surge acts through the water level itself, not through this number:
 * it used to add up to 0.4 here, which made a surge with no waves cut the beach.
 * XBeach cuts its terrace under 1.2 m waves too (dev/xbeach-reference-calm.json). Holding a
 * calm beach still is a design rule of this model, so the range starts above that.
 */
const STORM_HS_CALM = 1.2, STORM_HS_FULL = 2.0;
function stormIntensity() {
  return Math.max(0, Math.min(1, (conditions.Hs - STORM_HS_CALM) / (STORM_HS_FULL - STORM_HS_CALM)));
}


/** Waterline position in pixels for a morph-grid column, or null. */
/** Waterline position in pixels along x for a morph-grid row, or null. */
function shorelineXPx(gj, base, level) {
  const y = (gj + 0.5) * DEPO_CELL;
  const wlU = (level != null ? level : conditions.waterLevel) / M_PER_BED_UNIT;
  const fz = base ? bedZ0 : bedZ;
  let xPrev = 0, zPrev = fz(0, y);
  for (let x = DEPO_CELL; x <= width; x += DEPO_CELL) {
    const z = fz(x, y);
    if (zPrev < wlU && z >= wlU) {
      const t = (wlU - zPrev) / ((z - zPrev) || 1e-6);
      return xPrev + t * DEPO_CELL;
    }
    xPrev = x; zPrev = z;
  }
  return null;
}


/**
 * Equilibrium bed elevation in metres.
 * Y is metres offshore of the waterline: positive seaward, negative landward.
 */
function equilibriumZ(Y, storm, A, Ylive) {
  // The calm beach hangs from mean sea level, the storm cut from the live water level (see
  // shoreRefAt). Ylive is Y measured from the live waterline; without it both use Y.
  const wl = refWaterLevel;
  const wlLive = Ylive != null ? liveWaterLevel : wl;
  if (Ylive == null) Ylive = Y;
  // The Dean curve, with its slope capped. Dean steepens without limit toward the waterline;
  // under storm waves the bed cannot hold that. In all six XBeach reference runs the final
  // nearshore bed is one straight line at about 0.023 (1 in 43), from roughly 1.6 m of water
  // up to the foot of the scarp, whatever the wave height or surge. So the storm target is
  // Dean out to where Dean's own slope falls to the cap, and the tangent line landward of
  // that, on up the beach. Sand cut from above the line is what builds the bar.
  // Between calm and storm the target is a blend of the two profiles, so in calm it is
  // exactly the profile the default bed is seeded with and nothing moves.
  // cbrt(Y*Y) rather than pow(Y, 2/3): this runs once per cell per frame.
  // Landward of the waterline the calm beach is the one the default bed is built with: the
  // beach face up to the berm top, then the dune at its own slope. It used to go on up at the
  // beach slope, above the dune, so whenever water rose high enough to reach the dune the
  // target asked for sand there and took it from the beach (0.1 m waves on a 3 m surge cut
  // 10 m3/m in ten days).
  const calm = Y >= 0 ? wl - A * Math.cbrt(Y * Y)
             : -Y * BEACH_SLOPE <= BERM_TOP_M ? wl + BEACH_SLOPE * (-Y)
             : wl + BERM_TOP_M + (-Y - BERM_TOP_M / BEACH_SLOPE) * DUNE_SLOPE;
  if (storm <= 0) return calm;
  const sT = terraceSlope(A);
  const Yt = Math.pow((2 / 3) * A / sT, 3);           // where the Dean slope equals the cap
  const cut = Ylive >= Yt ? wlLive - A * Math.cbrt(Ylive * Ylive)
                          : wlLive - A * Math.cbrt(Yt * Yt) + sT * (Yt - Ylive);
  return calm + (cut - calm) * storm;
}


/** Mean distance from the waterline to the outermost breaking cell, in metres. */
function computeBarDistance() {
  const dxp = REACH_CROSSSHORE / Math.max(width, 1);
  let sum = 0, n = 0;
  for (let j = 1; j <= NY; j += 4) {          // one alongshore row in four
    let iBreak = -1, iShore = -1;
    for (let i = 1; i <= NX; i++) {
      const idx = IX(i, j);
      if (iBreak < 0 && waveBreaking[idx]) iBreak = i;
      if (iShore < 0 && depthAt(i, j) <= 0.05) { iShore = i; break; }
    }
    if (iBreak > 0 && iShore > iBreak) { sum += (iShore - iBreak) * cellW * dxp; n++; }
  }
  barDistanceM = n > 0 ? sum / n : 60;
}


// ---- convergence probe -------------------------------------------------------
// dt for the morphology step comes from frame time: dtModel = frameSeconds * rate * 86400,
// so at 30 fps the model advances twice as far per step as at 60 fps. The horizontal step
// is implicit (see (I - r*L) and the Thomas solve in morphologyStep), so there is no CFL
// limit to guard against. But implicit is not the same as accurate: a large r means each
// step makes a large correction, and the answer then depends on how finely the interval is
// divided. That dependence is not visible by looking at the screen — a frame-rate artefact
// and a result look identical.
//
// Kazolea (2024, HDR Université de Bordeaux) states the principle: if you cannot be sure
// the discretisation is adequate, a numerical artefact is easily mistaken for physics. So
// test rather than inspect. This runs the SAME interval of model time twice, at dt and at
// dt/2, from an identical bed state, and reports how far the answer moves.

// Tolerances, stated rather than hidden, and arguable on purpose. One morph cell is
// DEPO_CELL px, about 2.2 m cross-shore on a 1100 px canvas, so 5 m of bar position is
// roughly two cells. 0.05 m of mean bed change is a twentieth of a metre: below that the
// two timesteps describe the same beach, above it they describe different beaches.
const CONV_TOL_BAR_M  = 5.0;

const CONV_TOL_MEAN_M = 0.05;

// And no cell more than a quarter of a metre apart: an average over the whole grid hides a
// difference of metres in one place (beside a groyne, say).
const CONV_TOL_MAX_M = 0.25;

let convLast    = null;   // { dt, dBar, dMeanM, dMaxM, steps }

let lastDtModel = 0;      // the dt the last draw actually used, in model seconds


/**
 * Integrate `steps` frames of dtModel twice, at dt and at dt/2, and report the difference.
 * It runs what a frame runs (waves, then advanceBed(): cross-shore, drift, nourishment, with
 * its substeps), on the whole moved bed, and judges on the largest local difference as well
 * as the mean. Everything it touches is put back. (It used to step the cross-shore layer
 * alone and average over 60,000 cells, so it passed while the beds differed by about a metre,
 * or by metres beside a groyne, and it left the readouts overwritten. 2026-11-17.)
 */
function convergenceProbe(dtModel, steps) {
  if (!morphGrid || !morphEnabled || !(dtModel > 0)) return null;
  const keep = { morph: Float32Array.from(morphGrid), long: Float32Array.from(longGrid), pick: pickGrid ? Float32Array.from(pickGrid) : null,
                 brk: Float32Array.from(waveBreaking), shoreRef: shoreRef ? Float32Array.from(shoreRef) : null, refWaterLevel,
                 shoreLive: shoreLive ? Float32Array.from(shoreLive) : null, liveWaterLevel,
                 er: lastMaxErosion, ac: lastMaxAccretion, bar: barDistanceM, storm: stormNow, qPeak, qMean, years: modelYears, last: lastDtModel };
  const restore = () => {
    morphGrid.set(keep.morph); longGrid.set(keep.long); if (keep.pick) pickGrid.set(keep.pick);
    waveBreaking.set(keep.brk); shoreRef = keep.shoreRef ? Float32Array.from(keep.shoreRef) : null; refWaterLevel = keep.refWaterLevel;
    shoreLive = keep.shoreLive ? Float32Array.from(keep.shoreLive) : null; liveWaterLevel = keep.liveWaterLevel;
  };
  const runAt = function (dt, n) {
    restore();
    for (let k = 0; k < n; k++) { waveFieldStep(); advanceBed(dt); }
    computeBarDistance();
    const bed = new Float32Array(morphGrid.length);
    for (let q = 0; q < bed.length; q++) bed[q] = morphGrid[q] + longGrid[q];
    return { bar: barDistanceM, bed };
  };
  const coarse = runAt(dtModel, steps);
  const fine   = runAt(dtModel / 2, steps * 2);
  restore();                          // leave the live bed and the readouts as we found them
  lastMaxErosion = keep.er; lastMaxAccretion = keep.ac; barDistanceM = keep.bar; stormNow = keep.storm;
  qPeak = keep.qPeak; qMean = keep.qMean; modelYears = keep.years; lastDtModel = keep.last;
  waveFieldStep(); waveBreaking.set(keep.brk);

  // Compare the beds in metres. Not as a percentage of total volume: the layers are
  // perturbation fields that sum to about zero, so a ratio to their sum divides by noise.
  //
  // Interior only. The outer row and column of the grid sit off-canvas, and bedZ() clamps
  // them to their neighbours, so they act as a zero-gradient (Neumann) boundary condition.
  // That is a legitimate choice, but those cells converge less well than the interior.
  // Removing the row instead of measuring around it drops the precision score 62.6 -> 53.9,
  // so the edge is load-bearing and must not be "fixed" casually.
  let sumAbs = 0, maxAbs = 0, n = 0;
  for (let gy = 1; gy < GH - 1; gy++) {
    for (let gx = 1; gx < GW - 1; gx++) {
      const k = gy * GW + gx;
      const d = Math.abs(fine.bed[k] - coarse.bed[k]) * M_PER_BED_UNIT;
      sumAbs += d;
      if (d > maxAbs) maxAbs = d;
      n++;
    }
  }
  convLast = {
    dt: dtModel,
    dBar: Math.abs(fine.bar - coarse.bar),
    dMeanM: n > 0 ? sumAbs / n : 0,
    dMaxM: maxAbs,
    steps: steps,
  };
  return convLast;
}

function convVerdict(c) {
  if (!c) return null;
  const ok = c.dBar <= CONV_TOL_BAR_M && c.dMeanM <= CONV_TOL_MEAN_M && c.dMaxM <= CONV_TOL_MAX_M;
  return (ok ? '\u2713 ' : '\u2717 ') +
         '\u0394bar ' + c.dBar.toFixed(0) + ' m  \u0394bed ' + c.dMeanM.toFixed(3) + ' m, most ' + c.dMaxM.toFixed(2) + ' m';
}


// The longest step the bed takes. One morphology step freezes the active window and solves
// once, so the same storm cut 40 m3/m at 0.8 h steps and 32 at the rate slider's top (23 at
// 16 fps), and dune erosion went to nothing (2026-11-17 stress test). Measured, 48 h of the
// storm case cuts 17.6 / 19.6 / 20.5 / 21.1 / 21.4 / 21.5 m3/m at 4 / 2 / 1 / 0.5 / 0.25 /
// 0.125 h steps: 1 h is within 5% of the converged cut, and the default frame (0.8 h) is
// under it, so the default rate costs nothing extra.
const MAX_BED_DT = 3600;

/** The bed over dtModel seconds of model time: cross-shore, drift, nourishment, substepped. */
function advanceBed(dtModel) {
  if (!(dtModel > 0)) return;
  const n = Math.max(1, Math.ceil(dtModel / MAX_BED_DT)), dt = dtModel / n;
  for (let k = 0; k < n; k++) {
    if (k > 0) computeBarDistance();
    morphologyStep(dt);
    computeLongshore();
    applyLongshore(dt);
    applyNourishment(dt);
  }
}

/** One morphology step over dtModel seconds of model time. */
let _morphScratch = null;

function morphologyStep(dtModel) {
  if (!morphGrid || !morphEnabled || dtModel <= 0) return;

  stormNow = stormIntensity();
  const A = deanA(conditions.d50);
  const xMPerPx = REACH_CROSSSHORE / Math.max(width, 1);
  const dx = DEPO_CELL * xMPerPx;                    // metres per morph cell
  const POR = 0.4;

  const D = TRANSPORT_D0 * Math.max(conditions.Hs, 0.1) / TRANSPORT_HREF;
  const hClose = closureDepthM();
  const r = (D / (1 - POR)) * dtModel / (dx * dx);
  const reach = conditions.waterLevel + WAVE_REACH_PER_HS * conditions.Hs;
  // m2 of cross-section per metre of shore this step; none while storm waves are running
  const duneVol = duneRate * (1 - stormNow) * dtModel / (365.25 * 86400);

  let maxEr = 0, maxAc = 0;

  // Reused across frames: allocating seven typed arrays per frame was pure GC pressure.
  if (!_morphScratch || _morphScratch.u.length !== GW) {   // was .length, undefined on an object: it reallocated every frame
    _morphScratch = {
      u: new Float64Array(GW), un: new Float64Array(GW), diag: new Float64Array(GW),
      mob: new Float64Array(GW), zr: new Float64Array(GW),
      low: new Float64Array(GW), up: new Float64Array(GW), rhs: new Float64Array(GW),
      act: new Uint8Array(GW), colAny: new Uint8Array(GW),      // colAny: a column with a cell that can move along the shore
    };
  }
  if (!_morphScratch.Z || _morphScratch.Z.length !== GW * GH) {
    _morphScratch.Z = new Float64Array(GW * GH);      // the bed after the cross-shore step, m
    _morphScratch.M = new Uint8Array(GW * GH);        // 1 where it can move along the shore
    _morphScratch.MB = new Float32Array(GW * GH);     // and how freely: the cell's mobility (depth and material)
    _morphScratch.E = new Float32Array(GW * GH);      // how far a zone's own resting shape lies from the beach's, m
    _morphScratch.Ae = new Float64Array(GW);          // the profile coefficient of each cell in a row with a zone of its own grain
    const n = Math.max(GW, GH);
    Object.assign(_morphScratch, { cu: new Float64Array(n), cn: new Float64Array(n), cd: new Float64Array(n),
      cl: new Float64Array(n), cp: new Float64Array(n), cr: new Float64Array(n) });
  }
  const { u, un, diag, low, up, rhs, act, mob, zr, Z, M, MB, E, Ae, colAny } = _morphScratch;
  M.fill(0); MB.fill(0); colAny.fill(0);
  const R = coastMaterials();                        // how fast each cell's ground moves (MATERIALS)
  // A zone with a grain of its own rests on its own profile (matGrain, see MATERIALS). Rows with none
  // run exactly as before.
  const grains = matOwn ? matGrain : null;
  const a15 = grains ? new Map() : null;             // A^(3/2) by grain size, worked out once a step
  const A15 = Math.pow(A, 1.5);
  // On a site the distance offshore is measured square to the shore (shoreDistance), and the
  // exchange along the shore then works on what the bed lacks of its target, as the exchange
  // across it does: the target itself turns with the shore, and levelling the bed from row to
  // row would straighten it.
  shoreRefAt(0);                                     // the bed's signature, before the fields are looked up
  const Dref = coastTerrain && shoreFollow ? shoreDistance(meanSeaLevel()) : null;
  const Dlive = Dref && stormNow > 0 ? (shoreDistance(conditions.waterLevel) || Dref) : Dref;
  if (grains || Dref || _morphScratch.eUsed) { E.fill(0); _morphScratch.eUsed = !!(grains || Dref); }
  coastBaseCells();

  for (let gy = 0; gy < GH; gy++) {
    const xShore = shoreRefAt(gy);
    if (xShore === null && !Dref) continue;
    const xLive = stormNow > 0 ? shoreLiveAt(gy) : xShore;
    if (xLive === null && !Dref) continue;
    const y = (gy + 0.5) * DEPO_CELL;
    // The profile moves with the sand the drift has brought or taken: the longshore layer's
    // volume in this row, spread over the active height (closure depth to berm top), is how
    // far the shoreline has moved, and the target moves with it. Anchored at the original
    // shoreline instead, the step took away whatever the drift brought (morphGrid relaxed
    // toward minus longGrid), and next to a groyne the two layers grew against each other by
    // about 11 m a year until both hit their clamps (2026-11-17 stress test).
    let vLong = 0;
    for (let gx = 0; gx < GW; gx++) vLong += longGrid[gy * GW + gx];
    const shift = vLong * M_PER_BED_UNIT * dx / (hClose + BERM_TOP_M);

    // Sand that changes across the profile. Dean's curve comes from one rule: a grain size fixes the
    // wave energy lost per volume of water, which gives d(h^(3/2))/dy = A^(3/2). Carried through a
    // changing A, the depth is h^(3/2) = the sum of A^(3/2) dy out from the waterline, and that is
    // Dean's curve where A is one number. (Dean, Healy and Dommerholt 1993, Marine Geology 109, extend
    // the profile to sand that is not uniform; their equation was not read against this one.) Each cell gets the A that puts Dean's curve through that depth, so the target below
    // is unchanged in form, continuous across a zone's edge, and the storm cut scales with it.
    const own = grains && matRows[gy];
    if (own) {
      let I = 0, Yp = 0;
      for (let gx = GW - 1; gx >= 0; gx--) {
        const g = grains[gy * GW + gx];
        let c15 = A15;
        if (g > 0) { c15 = a15.get(g); if (c15 === undefined) { c15 = Math.pow(0.067 * Math.pow(Math.max(settlingVelocity(g) * 100, 0.1), 0.44), 1.5); a15.set(g, c15); } }
        const Y = (Dref ? Dref[gy * GW + gx] : (xShore - (gx + 0.5) * DEPO_CELL) * xMPerPx) - shift;
        if (Y <= 0) { Ae[gx] = Math.pow(c15, 2 / 3); continue; }
        if (Y > Yp) { I += c15 * (Y - Yp); Yp = Y; }
        Ae[gx] = Math.pow(I, 2 / 3) / Math.cbrt(Y * Y);
      }
    }

    let any = false;
    for (let gx = 0; gx < GW; gx++) {
      const x = (gx + 0.5) * DEPO_CELL;
      const z = bedCellZ(gy * GW + gx, x, y) * M_PER_BED_UNIT;
      zr[gx] = z;
      // A cell that cannot move (below the closure fade, or rock within the waves' reach) exchanges
      // nothing across any face, so its departure from the target is never used: the target, a cube
      // root a cell, is not worked out there. That is most of the grid (2026-12-11 profile: 16% of the step).
      if (z <= reach) {
        const fade0 = (CLOSURE_FADE_END * hClose - (conditions.waterLevel - z)) / ((CLOSURE_FADE_END - 0.5) * hClose);
        if (fade0 <= 0 || R[gy * GW + gx] === 0) { u[gx] = 0; act[gx] = 1; mob[gx] = 0; any = true; continue; }
      }
      const Y = (Dref ? Dref[gy * GW + gx] : (xShore - x) * xMPerPx) - shift;
      const Yl = (Dref ? Dlive[gy * GW + gx] : (xLive - x) * xMPerPx) - shift;
      let zEq = equilibriumZ(Y, stormNow, A, Yl);
      if (own && Ae[gx] !== A) { const zOwn = equilibriumZ(Y, stormNow, Ae[gx], Yl); E[gy * GW + gx] = zOwn - zEq; zEq = zOwn; }
      if (Dref) E[gy * GW + gx] = zEq;
      const du0 = z - zEq;
      // Waves cut the bed only as high as they reach: WAVE_REACH_PER_HS x Hs above the live
      // water level. Above that the bed is dry and is lowered only by slumping (below).
      // Sand can be put back higher than it can be cut, up to the berm top, so a beach
      // that a storm has lowered can rebuild in calm.
      if (z > reach && !(du0 < 0 && z <= conditions.waterLevel + BERM_TOP_M)) { act[gx] = 0; u[gx] = 0; continue; }
      u[gx] = du0;
      act[gx] = 1;
      // Mobility: 1 down to half the depth of closure, then linearly to 0 at closure.
      const depth = conditions.waterLevel - z;
      // The cube, and out to CLOSURE_FADE_END x the closure depth: a straight fade to zero at
      // the closure depth itself left a ledge there. At storm rates even a tenth of full
      // mobility spreads sand 30 m in ten days, so the last mobile cells filled as high as
      // the rest and the next cell out stayed empty. XBeach's deposit tapers off over 60 m.
      const fade = Math.max(0, Math.min(1, (CLOSURE_FADE_END * hClose - depth) / ((CLOSURE_FADE_END - 0.5) * hClose)));
      // and the material there: rock holds its ground, soft ground moves faster
      mob[gx] = fade * fade * fade * R[gy * GW + gx];
      any = true;
    }
    if (!any) continue;
    for (let gx = 0; gx < GW; gx++) {
      const x = (gx + 0.5) * DEPO_CELL;
      // A structure stops the exchange along the shore as it does in the field.
      const solidHere = solid[IX(Math.min(NX + 1, Math.round(x / cellW)), Math.min(NY + 1, Math.round(y / cellH)))];
      M[gy * GW + gx] = (act[gx] && !solidHere && zr[gx] < reach && R[gy * GW + gx] > 0) ? 1 : 0;
      MB[gy * GW + gx] = act[gx] ? mob[gx] : 0;
      if (M[gy * GW + gx] && mob[gx] > 0) colAny[gx] = 1;
    }

    // Implicit tridiagonal: (I - r*L) u_new = u. The exchange across each face is weighted by
    // the less mobile of its two cells, and the same weight is used from both sides, so what
    // leaves one cell arrives in the next: sand is conserved whatever the mobility does.
    // A face next to a dune cell, a closed cell or the grid edge carries nothing.
    for (let gx = 0; gx < GW; gx++) {
      const fL = (gx > 0      && act[gx] && act[gx - 1]) ? r * Math.min(mob[gx], mob[gx - 1]) : 0;
      const fR = (gx < GW - 1 && act[gx] && act[gx + 1]) ? r * Math.min(mob[gx], mob[gx + 1]) : 0;
      low[gx]  = -fL;
      up[gx]   = -fR;
      diag[gx] = 1 + fL + fR;
      rhs[gx]  = u[gx];
    }

    // Thomas algorithm.
    for (let gx = 1; gx < GW; gx++) {
      const f = low[gx] / diag[gx - 1];
      diag[gx] -= f * up[gx - 1];
      rhs[gx]  -= f * rhs[gx - 1];
    }
    un[GW - 1] = rhs[GW - 1] / diag[GW - 1];
    for (let gx = GW - 2; gx >= 0; gx--) {
      un[gx] = (rhs[gx] - up[gx] * un[gx + 1]) / diag[gx];
    }

    for (let gx = 0; gx < GW; gx++) {
      if (!act[gx]) continue;
      const du = un[gx] - u[gx];                      // metres
      if (!isFinite(du) || du === 0) continue;
      const idx = gy * GW + gx;
      morphGrid[idx] += du / M_PER_BED_UNIT;
      if (morphGrid[idx] >  300) morphGrid[idx] =  300;
      if (morphGrid[idx] < -300) morphGrid[idx] = -300;
      if (du < 0 && -du > maxEr) maxEr = -du;
      zr[gx] += du;
      if (du > 0 &&  du > maxAc) maxAc =  du;
    }

    // Slumping. Where the waves have cut the bed down, the bed behind it cannot stand
    // steeper than SLUMP_WET if the lower cell is within wave reach, or SLUMP_DRY above
    // that; the excess slides down one cell. This is how the dune feeds the beach: the
    // scarp retreats a cell at a time as its foot is carried away, which is why erosion
    // keeps growing through a storm instead of stopping when the beach is used up.
    // What leaves one cell lands in the next, so sand is conserved. The dry limit applies
    // only behind a cell the model has already lowered, so a steep bank the user has drawn
    // is left alone until the waves reach it.
    for (let pass = 0; pass < SLUMP_PASSES; pass++) {
      for (let gx = 0; gx < GW - 1; gx++) {
        // Either way round: a scarp faces the sea, the back of a shoal faces the land.
        const up = zr[gx + 1] >= zr[gx];
        const hi = up ? gx + 1 : gx, lo = up ? gx : gx + 1;
        if (zr[hi] <= conditions.waterLevel) continue;
        if (!(R[gy * GW + hi] > 0 && R[gy * GW + lo] > 0)) continue;     // rock does not slump, and holds what leans on it
        const lim = zr[lo] < reach ? SLUMP_WET * dx
                  : morphGrid[gy * GW + lo] < 0 ? SLUMP_DRY * dx : Infinity;
        const d = zr[hi] - zr[lo];
        if (d <= lim) continue;
        const m = 0.5 * (d - lim);
        zr[hi] -= m; zr[lo] += m;
        morphGrid[gy * GW + hi] -= m / M_PER_BED_UNIT;
        morphGrid[gy * GW + lo] += m / M_PER_BED_UNIT;
      }
    }

    // Dune recovery. Wind carries sand from the dry beach to a dune the waves have cut, and
    // the dune rebuilds toward the bed it had before. The sinks are cells that are dry, lower
    // than they were, and were dune to begin with (above the berm top); each takes a share
    // in proportion to how much it is missing. The sources are the dry beach cells seaward
    // of them, which give up an even layer, never below wave reach. What the beach loses the
    // cross-shore step above puts back from the nearshore, so the bar ends up feeding the
    // dune by way of the beach. Sand is conserved. Nothing moves under storm waves, and a
    // dune that was never cut has no sink cells and does not grow.
    if (duneVol > 0) {
      const bermTop = conditions.waterLevel + BERM_TOP_M;
      let need = 0, nSrc = 0, firstSink = -1;
      for (let gx = 0; gx < GW; gx++) {
        const m = morphGrid[gy * GW + gx] * M_PER_BED_UNIT;
        act[gx] = 0;                                    // reused: 1 = sink, 2 = source
        if (m < 0 && zr[gx] > reach && zr[gx] - m > bermTop) {
          act[gx] = 1; need -= m;
          if (firstSink < 0) firstSink = gx;
        }
      }
      if (firstSink >= 0) {
        for (let gx = 0; gx < firstSink; gx++) {
          if (zr[gx] > reach && zr[gx] <= bermTop) { act[gx] = 2; nSrc++; }
        }
      }
      if (need > 0 && nSrc > 0) {
        // Volumes here are thickness x dx per metre of shore; everything is in thickness.
        let give = Math.min(duneVol / dx, need);        // total thickness to move
        let got = 0;
        const layer = give / nSrc;
        for (let gx = 0; gx < firstSink; gx++) {
          if (act[gx] !== 2) continue;
          const t = Math.min(layer, zr[gx] - reach);
          zr[gx] -= t; got += t;
          morphGrid[gy * GW + gx] -= t / M_PER_BED_UNIT;
        }
        for (let gx = firstSink; gx < GW; gx++) {
          if (act[gx] !== 1) continue;
          const idx = gy * GW + gx;
          const t = got * (-morphGrid[idx] * M_PER_BED_UNIT) / need;
          zr[gx] += t;
          morphGrid[idx] += t / M_PER_BED_UNIT;
        }
      }
    }
    for (let gx = 0; gx < GW; gx++) Z[gy * GW + gx] = zr[gx];
  }

  // Alongshore: the same implicit exchange down each column, on the bed itself. Sand moves
  // only between two neighbouring wet cells, the same amount out of one as into the other,
  // so it is conserved, and nothing crosses a structure, the dry beach or a row with no
  // shoreline.
  const dy = DEPO_CELL * (REACH_ALONGSHORE / Math.max(height, 1));
  const ry = ALONG_D_FACTOR * (D / (1 - POR)) * dtModel / (dy * dy);
  const { cu, cn, cd, cl, cp, cr } = _morphScratch;
  for (let gx = 0; gx < GW; gx++) {
    if (!colAny[gx]) continue;                 // nothing in this column can move: deep water, the dune
    let any = false;
    for (let gy = 0; gy < GH; gy++) {
      const q = gy * GW + gx;
      // Weighted by the less mobile of the two cells, the same from both sides, as across the shore:
      // nothing moves below the depth of closure (on an imported site the deep bed is not the same
      // along the shore, and unweighted it was levelled at the surf zone's rate), rock holds, soft
      // ground moves faster.
      const fU = (gy > 0      && M[q] && M[q - GW]) ? ry * Math.min(MB[q], MB[q - GW]) : 0;
      const fD = (gy < GH - 1 && M[q] && M[q + GW]) ? ry * Math.min(MB[q], MB[q + GW]) : 0;
      if (fU || fD) any = true;
      // The drift's own layer is left out: its shape along the shore (a groyne's fillet) is
      // set by the transport and the shoreline feedback, and smoothing it here undid the
      // fillet as fast as the drift built it, into morphGrid, so the two layers grew apart
      // while the bed hardly moved.
      // Nor is a zone's own resting shape: where it lies above or below the beach's, that step
      // from row to row is the shape itself and is not evened out (E is zero everywhere else).
      cl[gy] = -fU; cp[gy] = -fD; cd[gy] = 1 + fU + fD; cr[gy] = cu[gy] = Z[q] - longGrid[q] * M_PER_BED_UNIT - E[q];
    }
    if (!any) continue;
    for (let gy = 1; gy < GH; gy++) {
      const f = cl[gy] / cd[gy - 1];
      cd[gy] -= f * cp[gy - 1];
      cr[gy] -= f * cr[gy - 1];
    }
    cn[GH - 1] = cr[GH - 1] / cd[GH - 1];
    for (let gy = GH - 2; gy >= 0; gy--) cn[gy] = (cr[gy] - cp[gy] * cn[gy + 1]) / cd[gy];
    for (let gy = 0; gy < GH; gy++) {
      const du = cn[gy] - cu[gy];
      if (!isFinite(du) || du === 0) continue;
      const q = gy * GW + gx;
      morphGrid[q] = Math.max(-300, Math.min(300, morphGrid[q] + du / M_PER_BED_UNIT));
    }
  }

  lastMaxErosion = maxEr;
  lastMaxAccretion = maxAc;
}


/** Depth of closure below the live water level, m (see CLOSURE_BASE_M). */
function closureDepthM() {
  return CLOSURE_BASE_M + CLOSURE_PER_HS * conditions.Hs
       + CLOSURE_PER_SWELL_S * Math.max(0, conditions.Tp - (SWELL_T0 + SWELL_T_PER_HS * conditions.Hs));
}


/** Flood / drain the morphology grid with spring sand, for the reset control. */
function resetMorphology() {
  if (!morphGrid) return;
  morphGrid.fill(0);
  if (longGrid) longGrid.fill(0);
  shoreRef = null; shoreLive = null;
  bedSeedD50 = conditions.d50;       // the beach is built again for the grain size now set
  // and the readouts start again with it (they kept the old run's numbers)
  lastMaxErosion = 0; lastMaxAccretion = 0; qPeak = 0; qMean = 0; convLast = null;
  updateBedBuffer();
}


// ─────────────────────────────────────────────
// LONGSHORE TRANSPORT  (Phase 3)
// ─────────────────────────────────────────────
// CERC bulk formula, applied per alongshore row at the break point:
//
//   Q = K / (16 (s-1)) * Hb^2.5 / sqrt(gamma) * sin(2 alpha_b)      [m3/s]
//
// sin(2a) makes transport zero at shore-normal and peak at 45 degrees, by construction.
// The bed then follows the divergence: dz/dt = -(1/(1-p)) * (dQ/dy) / W_active.
//
// Structures block the share of the drift that flows through the cells they cover (see
// computeLongshore); the gradient this leaves is the groyne effect, accretion updrift and
// erosion downdrift, and the shoreline feedback sets how far along the shore it reaches.

const CERC_K = 0.39;         // CERC coefficient for significant wave height

const CERC_S = 2.65;         // relative sediment density

const POROSITY_LS = 0.40;

let longGrid = null;

// Morphological rate multiplier for the alongshore term (the "longshore" slider): CERC as it
// stands moves the bed far faster than this model's other terms and the XBeach runs. It was 0.0096
// (the old 0.03 over sqrt(g), once the formula had its sqrt(g)). With Battjes-Janssen's full
// dissipation and the breaker height taken at its peak (2026-11-18) the drift came out 1.2 to 1.9
// times larger, and 0.0064 is refitted to the two XBeach groyne runs: the fillet within 50 m
// updrift is 80% of XBeach's for the long groyne and 105% for the half one (81% and 115% before).
let longshoreGain = 0.0064;

let qLong = new Float32Array(NY + 2);

let qPeak = 0, qMean = 0;    // m3/s



/** CERC longshore transport rate, m3/s. alpha is the breaking angle in radians. */
function cercQ(Hb, alpha) {
  if (Hb <= 0.02 || !isFinite(alpha)) return 0;
  // Q = K / (16 (s-1)) * sqrt(g / gamma) * Hb^2.5 * sin(2 alpha). The sqrt(g) was missing, so
  // the m3/s readouts were 3.13 times too low; the gain below was divided by the same factor,
  // so the bed moves exactly as it did.
  return (CERC_K / (16 * (CERC_S - 1))) *
         Math.sqrt(GRAV / breakerGamma) * Math.pow(Hb, 2.5) *
         Math.sin(2 * alpha);
}


// MATERIALS. An object is made of something, and that sets how fast the ground
// inside its outline changes. Rock or concrete does not move and holds the sand under it: it is
// the structure the coast has always had, with a crest that stops the waves and the drift while
// it stands above the water. Sand moves at the model's own rate. Soft fill or mud moves three
// times as fast. Sand and soft are zones of ground, not bodies: the waves and the drift pass over
// them and they have no crest. Where outlines overlap, rock wins, then soft.
//
// Each zone has a grain size (stage 3, step 3c, 2026-12-14), and with it a resting shape of its own:
// the profile the waves work the ground toward is Dean's for that grain inside the outline (see
// morphologyStep). A sand zone takes the beach's grain until it is given one. Soft ground is silt,
// SOFT_GRAIN, unless it is given another: about 0.7 m of water 100 m out, where 0.3 mm sand has 2.6 m.
// The grain belongs to the place and not to the sand: what leaves a zone is the beach's sand from
// there on (the model has one sediment class).
const SOFT_GRAIN = 0.06, GRAIN_MIN = 0.05, GRAIN_MAX = 2;
const MATERIALS = {
  rock: { rate: 0, label: 'rock or concrete', note: 'Does not move, and holds the ground under it. Stops the waves and the drift while its crest is above the water.' },
  sand: { rate: 1, label: 'sand', note: 'Ground that moves at the beach\'s own rate, toward the profile of its own grain. Coarser sand rests steeper. The waves pass over it.' },
  soft: { rate: 3, label: 'soft fill or mud', note: 'Ground that moves three times as fast as sand, toward the flat profile of its fine grain. The waves pass over it.' },
};
/** The grain a zone is made of, mm: its own, or the beach's for sand and SOFT_GRAIN for soft ground. Null for rock. */
function obGrain(ob) {
  const m = obMaterial(ob);
  if (!m || m === 'rock') return null;
  return ob.grain > 0 ? ob.grain : m === 'soft' ? SOFT_GRAIN : conditions.d50;
}
function setObGrain(ob, mm) {
  const m = obMaterial(ob);
  if (!m || m === 'rock') return;
  if (mm > 0 && isFinite(mm)) ob.grain = Math.max(GRAIN_MIN, Math.min(GRAIN_MAX, +mm)); else delete ob.grain;
  matLast = null;
}
function obMaterial(ob) {
  if (!ob || (ob.kind || 'structure') === 'nourish') return null;
  return MATERIALS[ob.material] ? ob.material : 'rock';
}
function setObMaterial(ob, m) {
  if (!ob || !obMaterial(ob) || !MATERIALS[m]) return;
  ob.material = m;
  if (m === 'rock') { if (ob.top == null) ob.top = STRUCT_TOP_M; } else delete ob.top;
  solidMaskDirty = true;                            // rock is solid, a zone is not
  matLast = null;
}
// The material box follows the selected object.
let matLast = null;
function matHud() {
  if (typeof document === 'undefined') return;
  const sel = document.getElementById('ob-material'); if (!sel) return;
  const ob = obstacles[selectedIdx], m = obMaterial(ob), gr = obGrain(ob), key = ob ? selectedIdx + ':' + m + ':' + gr : 'none';
  if (key === matLast) return;
  matLast = key;
  sel.disabled = !m;
  if (m) sel.value = m;
  const box = document.getElementById('ob-grain');
  if (box && document.activeElement !== box) { box.disabled = gr == null; box.value = gr == null ? '' : (+gr.toFixed(2)); }
  const note = document.getElementById('ob-material-note');
  if (note) note.textContent = m ? MATERIALS[m].note : ob ? 'A nourishment places sand. It has no material of its own.' : 'Select an object to say what it is made of.';
}
// Zones are drawn filled, so ground that moves reads apart from a structure's bare outline:
// sand in a pale yellow, soft ground in brown.
function drawMaterialZones() {
  const k = 1 / (typeof viewZ === 'number' && viewZ > 0 ? viewZ : 1);
  for (const ob of obstacles) {
    const m = obMaterial(ob);
    if (!m || m === 'rock' || !isObstacleActive(ob)) continue;
    push(); translate(ob.x, ob.y); rotate((ob.rotation || 0) * PI / 180);
    if (m === 'sand') { fill(240, 220, 150, 55); stroke(240, 220, 150, 150); } else { fill(150, 105, 70, 80); stroke(190, 140, 100, 170); }
    strokeWeight(k);
    if (ob.type === 'poly') { beginShape(); for (const p of ob.points) vertex(p.x, p.y); endShape(CLOSE); }
    else if (ob.type === 'circle') ellipse(0, 0, obW(ob));
    else { rectMode(CENTER); rect(0, 0, obW(ob), obH(ob)); }
    pop();
  }
}
// The rate per bed cell: 1 where nothing is drawn. Rebuilt when an object or its material changes.
// matGrain is the grain of each bed cell in mm where a zone's differs from the beach's, 0 elsewhere;
// matRows marks the rows that have such a cell, and matOwn says whether any row does.
let matGrid = null, matSig = null, matGrain = null, matRows = null, matOwn = false;
function coastMaterials() {
  if (!GW || !GH) return null;
  if (!matGrid || matGrid.length !== GW * GH) { matGrid = new Float32Array(GW * GH); matGrain = new Float32Array(GW * GH); matRows = new Uint8Array(GH); matSig = null; }
  const act = obstacles.filter(o => isObstacleActive(o) && obMaterial(o));
  const sig = JSON.stringify([GW, GH, cellW, cellH, act.map(o => [o.type, o.x, o.y, o.w, o.h, o.size, o.rotation, obMaterial(o), obGrain(o), o.points])]);
  if (sig === matSig) return matGrid;
  matSig = sig;
  matGrid.fill(1); matGrain.fill(0); matRows.fill(0); matOwn = false;
  if (!act.length) return matGrid;
  const flow = new Float32Array(SIZE).fill(1), rank = new Uint8Array(SIZE), grain = new Float32Array(SIZE);
  const order = { sand: 1, soft: 2, rock: 3 };
  for (const ob of act) {
    const m = obMaterial(ob), k = order[m], g = obGrain(ob), gOwn = g != null && Math.abs(g - conditions.d50) > 1e-6 ? g : 0;
    obstacleCells(ob, (c) => { if (k > rank[c]) { rank[c] = k; flow[c] = MATERIALS[m].rate; grain[c] = gOwn; } });
  }
  for (let gy = 0; gy < GH; gy++) {
    const j = Math.min(NY + 1, Math.round((gy + 0.5) * DEPO_CELL / cellH));
    for (let gx = 0; gx < GW; gx++) {
      const c = IX(Math.min(NX + 1, Math.round((gx + 0.5) * DEPO_CELL / cellW)), j);
      matGrid[gy * GW + gx] = flow[c];
      if (grain[c] > 0) { matGrain[gy * GW + gx] = grain[c]; matRows[gy] = 1; matOwn = true; }
    }
  }
  return matGrid;
}
function matRateAt(x, y) {
  const g = matGrid || coastMaterials(); if (!g) return 1;      // the grid is brought up to date by every bed step
  const gx = Math.min(GW - 1, Math.max(0, Math.floor(x / DEPO_CELL))), gy = Math.min(GH - 1, Math.max(0, Math.floor(y / DEPO_CELL)));
  return g[gy * GW + gx];
}

// Structure heights (groynes work as the river's objects do). Every
// structure has a crest, metres above datum (ob.top, the slider beside a selected object;
// obTop() gives STRUCT_TOP_M to one from before). With its crest above the water it is solid,
// as every structure used to be: it stops the waves and the drift through its cells. With the
// water above its crest (a surge, a low groyne) it is not: the waves pass over, and of the
// drift through each of its cells it stops the share of the water column below its crest.
const STRUCT_TOP_M = 0.5;
let structCrest = null, structSig = null;     // per flow cell, m above datum; NaN with no structure
function coastStructures() {
  if (!structCrest || structCrest.length !== SIZE) { structCrest = new Float32Array(SIZE); structSig = null; }
  const act = obstacles.filter(o => isObstacleActive(o) && obHasHeight(o));
  const sig = JSON.stringify(act.map(o => [o.type, o.x, o.y, o.w, o.h, o.size, o.rotation, obTop(o), o.points]));
  if (sig === structSig) return;
  structSig = sig;
  structCrest.fill(NaN);
  for (const ob of act) {
    const t = obTop(ob);
    obstacleCells(ob, (c) => { if (!(structCrest[c] >= t)) structCrest[c] = t; });
  }
}
// The share of the drift through flow cell (i, j) that a structure there stops.
function structBlock(i, j) {
  const c = IX(i, j);
  if (solid[c]) return 1;
  const crest = structCrest ? structCrest[c] : NaN;
  if (!Number.isFinite(crest)) return 0;
  const z = bedMeters(i * cellW, j * cellH), d = conditions.waterLevel - z;
  if (d <= 0) return crest > z ? 1 : 0;
  return Math.max(0, Math.min(1, (crest - z) / d));
}

// Per flow row, from the wave field: breaking height and angle at the outermost breaking cell,
// and the share of the drift a structure lets past. The drift itself is longshoreQ().
let HbAt = new Float64Array(NY + 2), alphaAt = new Float64Array(NY + 2);
let passShare = new Float64Array(NY + 2), hasBreak = new Uint8Array(NY + 2);
// The breaker height the row would have with no structure near, and the share of it that is left:
// HbAt = HbOpen * leeH. Their difference from row to row is what drives sand into a wave shadow.
let HbOpen = new Float64Array(NY + 2), leeH = new Float64Array(NY + 2).fill(1);
let surfSlope = 0.02;                          // the mean bed slope of the surf zone, breaker line to shore
let shoreShift = new Float64Array(NY + 2);     // m, seaward, from the longshore layer

/**
 * Transport rate per alongshore row.
 *
 * Height and angle are taken at the outermost breaking cell. Two things then shape it:
 *
 * Structures. The drift is spread across the surf zone, sin-shaped from the breaker line to
 * the shoreline (a simple stand-in for the measured distributions, which peak inside the surf
 * zone), and a structure blocks the share that flows through the cells it covers. A short
 * groyne holds back part of the drift, one reaching the breakers nearly all of it. (It used
 * to block all or nothing, switching at the outer breaker. 2026-11-17 stress test.)
 *
 * Shelter. Behind a detached breakwater, or beside a groyne, the waves that break are lower than
 * the ones seaward of the structure. The breaker height is cut by the shelter share (waveShelter)
 * over the row's surf zone, so the drift slows where the water is calm and leaves its sand there.
 * (It read the highest wave seaward of the breaker line, which behind a breakwater is the wave
 * outside it: the lee was calm and the drift ran through it at the full rate. 2026-12-29.)
 *
 * The shoreline (longshoreQ). The breaking angle is measured against the local shoreline
 * (one-line theory): where a fillet turns the shore to face the waves the drift falls, so a
 * groyne's fillet levels off and downdrift erosion spreads instead of digging in. Without it
 * the drift ran at the full rate next to a groyne for ever.
 */
function computeLongshore() {
  coastStructures();
  let slopeSum = 0, slopeN = 0;
  for (let j = 1; j <= NY; j++) {
    // The breaker height is the highest the wave stands before it breaks, at or seaward of the
    // first breaking cell, with its angle there. (It was the height in that cell, but breaking
    // takes height off before the mask turns on: with Battjes-Janssen's full dissipation a
    // 3.4 m storm wave was down to 2.1 m by then.)
    let iBreak = -1, iShore = -1, hPeak = 0, aPeak = 0, iWall = -1;
    leeH[j] = 1;
    for (let i = 1; i <= NX; i++) {
      const idx = IX(i, j);
      if (shelterOn && solid[idx]) iWall = i;
      if (iBreak < 0 && waveH[idx] > hPeak) { hPeak = waveH[idx]; aPeak = waveAngle[idx]; }
      if (iBreak < 0 && waveBreaking[idx]) { iBreak = i; HbAt[j] = hPeak; alphaAt[j] = aPeak; }
      if (depthAt(i, j) <= 0.05) { iShore = i; break; }
    }
    // Water behind a detached structure too calm to break anywhere: the row still has a surf zone,
    // with next to nothing in it. (A groyne reaches the shore and leaves no water behind it.)
    if (iBreak < 0 && iWall > 0 && iShore > iWall + 1) { iBreak = iWall + 1; HbAt[j] = hPeak; alphaAt[j] = aPeak; }
    hasBreak[j] = iBreak > 0 ? 1 : 0;
    // No breaking in a row a structure crosses: it covers the whole surf zone, and passes what
    // its lowest point lets over (nothing, for one standing out of the water).
    let block = 0;
    if (iBreak < 0) for (let i = 1; i <= NX && block < 1; i++) block = Math.max(block, structBlock(i, j));
    passShare[j] = 1 - block;
    if (iBreak > 0 && iShore > iBreak) {
      let all = 0, open = 0, lit = 0;
      const n = iShore - iBreak;
      for (let i = iBreak; i < iShore; i++) {
        const w = Math.sin(Math.PI * (i - iBreak + 0.5) / n);
        all += w;
        const o = w * (1 - structBlock(i, j));
        open += o;
        if (shelterOn) lit += o * Math.pow(Math.min(1, waveShelter[IX(i, j)]), 1.25);     // CERC goes as H^2.5, the share is of H^2
      }
      passShare[j] = all > 0 ? open / all : 1;
      if (shelterOn && open > 0) leeH[j] = Math.pow(lit / open, 0.4);
    }
    HbOpen[j] = HbAt[j];
    if (leeH[j] < 1) HbAt[j] *= leeH[j];
    if (iBreak > 0 && iShore > iBreak && leeH[j] > 0.9) {
      slopeSum += Math.max(depthAt(iBreak, j), 0) / ((iShore - iBreak) * cellW * (REACH_CROSSSHORE / Math.max(width, 1)));
      slopeN++;
    }
  }
  if (slopeN) surfSlope = Math.max(slopeSum / slopeN, 0.005);
  longshoreBase();
  longshoreShift();
  longshoreQ(qLong);

  let sum = 0, n = 0, peak = 0;
  for (let j = 1; j <= NY; j++) {
    sum += qLong[j]; n++;
    if (Math.abs(qLong[j]) > peak) peak = Math.abs(qLong[j]);
  }
  qPeak = peak;
  qMean = n ? sum / n : 0;
}

// How far each row's shoreline has moved seaward because of the drift: the longshore layer's
// volume per metre of shore over the active height (closure depth to berm top). Read from the
// layer itself, not the waterline, which steps a whole cell at a time.
function longshoreShift() {
  shoreShift.fill(0);
  if (!longGrid) return;
  const dxm = DEPO_CELL * (REACH_CROSSSHORE / Math.max(width, 1));
  const Dact = closureDepthM() + BERM_TOP_M;
  const cnt = new Float64Array(NY + 2);
  for (let gy = 0; gy < GH; gy++) {
    const j = Math.max(1, Math.min(NY, Math.round((gy + 0.5) * DEPO_CELL / cellH)));
    let v = 0;
    for (let gx = 0; gx < GW; gx++) v += longGrid[gy * GW + gx];
    shoreShift[j] += v * M_PER_BED_UNIT * dxm / Dact; cnt[j]++;
  }
  for (let j = 1; j <= NY; j++) shoreShift[j] = cnt[j] ? shoreShift[j] / cnt[j] : 0;
  shoreShift[0] = shoreShift[1]; shoreShift[NY + 1] = shoreShift[NY];
}

// The drift on the faces between flow rows (qFace[j] is between rows j and j + 1, 0 and NY
// are the open ends), and its mean per row in qLong. One-line form: the drift through a face
// is the drift the waves alone would carry, minus 2 A cos(2 alpha) times the angle of the
// shoreline across that face, from the two rows on either side of it. (Taken from rows j - 1
// and j + 1 instead, on rows, it left a row-to-row zigzag undamped, which grew until the drift
// changed sign.)
let qFace = new Float64Array(NY + 1);
const qBase = new Float64Array(NY + 1), qAmpF = new Float64Array(NY + 1), cos2F = new Float64Array(NY + 1), passF = new Float64Array(NY + 1);
// Both numbers are fitted to three XBeach runs of ten days (dev/xbeach-lee-reference.json): the strength
// r of the current into a wave shadow against the drift's own, and the distance.
const LEE_CURRENT = 2;
// A current does not stop at the edge of a shadow or start at the far side of a groyne. It takes a
// distance to slow down and to build up, about depth / (2 x bed friction), and carries sand meanwhile.
const LEE_LAG_M = 50;
const _lagA = new Float64Array(NY + 1), _lagB = new Float64Array(NY + 1);
// The drift on the faces with that distance in it: what runs toward larger y is carried that way, what
// runs the other way the other. A face a structure blocks (passF < 1) takes its own value and starts it
// again. An even drift comes out as it went in.
function longshoreLag(q, signed) {
  const k = 1 - Math.exp(-cellH * (REACH_ALONGSHORE / Math.max(height, 1)) / LEE_LAG_M);
  const up = signed ? (v) => Math.max(v, 0) : (v) => 0.5 * v, dn = signed ? (v) => Math.min(v, 0) : up;
  _lagA[0] = up(q[0]); _lagB[NY] = dn(q[NY]);
  for (let f = 1; f <= NY; f++) _lagA[f] = passF[f] < 1 ? up(q[f]) : _lagA[f - 1] + k * (up(q[f]) - _lagA[f - 1]);
  for (let f = NY - 1; f >= 0; f--) _lagB[f] = passF[f] < 1 ? dn(q[f]) : _lagB[f + 1] + k * (dn(q[f]) - _lagB[f + 1]);
  for (let f = 0; f <= NY; f++) if (passF[f] === 1) q[f] = _lagA[f] + _lagB[f];
}
function longshoreBase() {
  const dyFlow = cellH * (REACH_ALONGSHORE / Math.max(height, 1));
  // Per row what the waves alone would carry, NaN where nothing breaks.
  const raw = new Float64Array(NY + 2), amp = new Float64Array(NY + 2), c2 = new Float64Array(NY + 2);
  for (let j = 1; j <= NY; j++) {
    if (!hasBreak[j]) { raw[j] = amp[j] = c2[j] = NaN; continue; }
    raw[j] = cercQ(HbAt[j], alphaAt[j]);
    amp[j] = cercQ(HbAt[j], Math.PI / 4);
    c2[j] = Math.cos(2 * alphaAt[j]);
  }
  raw[0] = raw[1]; raw[NY + 1] = raw[NY]; amp[0] = amp[1]; amp[NY + 1] = amp[NY]; c2[0] = c2[1]; c2[NY + 1] = c2[NY];
  const mean = (a, b) => Number.isFinite(a) ? (Number.isFinite(b) ? 0.5 * (a + b) : a) : (Number.isFinite(b) ? b : 0);
  // On each face: the mean of the rows either side that have breaking waves, and the share a
  // structure lets through, the smaller of the two rows'. A groyne's own rows pass only what
  // goes round its tip. (A smoothing over 13 rows used to stand in for all this, which let
  // about 12/13 of the drift through any groyne one row wide.)
  for (let f = 0; f <= NY; f++) {
    const pass = Math.min(f >= 1 ? passShare[f] : 1, f < NY ? passShare[f + 1] : 1);
    passF[f] = pass;
    // What rounds a structure's tip is driven by the waves at the tip, on both faces of its row. (With the
    // shaded row beyond it in the mean, less left the row than came in, and a short groyne's own row
    // filled until most of the drift went past.)
    let a = f, b = f + 1;
    if (shelterOn && pass < 1 && f >= 1 && f < NY && passShare[f] !== passShare[f + 1]) {
      const own = passShare[f] < passShare[f + 1] ? f : f + 1;
      if (hasBreak[own]) a = b = own;
    }
    qBase[f] = mean(raw[a], raw[b]) * pass;
    qAmpF[f] = mean(amp[a], amp[b]) * pass;
    cos2F[f] = mean(c2[f], c2[f + 1]);
    // Toward the calm. Where the breaking waves are lower along the shore the water stands lower too,
    // and a current runs from the high waves to the low ones, whatever their angle (the second term of
    // the GENESIS shoreline model, after Ozasa and Brampton):
    //   Q = - A * (2 r / tan(beta)) * cos(alpha) * dHb/dy,  A the drift at 45 degrees.
    // Not across a structure that blocks part of the face: the step from a groyne's lit row to the
    // shaded one beside it is not a slope in the water along the shore. (Read as one, it dug a short
    // groyne's far side out until the groyne held everything, whatever its length.)
    // Only the drop a structure makes counts here. Without this, waves arriving straight on would
    // leave no sand behind a breakwater at all.
    if (shelterOn && pass === 1 && f >= 1 && f < NY && hasBreak[f] && hasBreak[f + 1] && leeH[f] !== leeH[f + 1]) {
      const dH = 0.5 * (HbOpen[f] + HbOpen[f + 1]) * (leeH[f + 1] - leeH[f]) / dyFlow;
      const ca = Math.cos(0.5 * (alphaAt[f] + alphaAt[f + 1]));
      qBase[f] -= qAmpF[f] * (2 * LEE_CURRENT / surfSlope) * ca * dH;
    }
  }
  if (shelterOn) { longshoreLag(qBase, true); longshoreLag(qAmpF, false); }
}
function longshoreQ(out) {
  const dyFlow = cellH * (REACH_ALONGSHORE / Math.max(height, 1));
  qFace[0] = qBase[0]; qFace[NY] = qBase[NY];                    // open ends: what the waves carry
  for (let f = 1; f < NY; f++) {
    // A shoreline further seaward at larger y faces waves arriving at a positive angle more
    // squarely: the angle to the local shore is smaller, and so is the drift.
    // Not across a structure: a groyne divides the shore into two, and what crosses its line
    // is what goes round its tip. (Read across it, the step from the fillet to the groyne's
    // own row cancelled most of the blocking within one step.)
    if (passF[f] < 1) { qFace[f] = qBase[f]; continue; }
    const phi = Math.atan((shoreShift[f + 1] - shoreShift[f]) / dyFlow);
    qFace[f] = qBase[f] - 2 * qAmpF[f] * cos2F[f] * phi;
  }
  for (let j = 1; j <= NY; j++) out[j] = 0.5 * (qFace[j - 1] + qFace[j]);
  out[0] = out[1];
  out[NY + 1] = out[NY];
}


/**
 * Apply the transport divergence over a model-time step.
 * Volumetric: whatever leaves one row arrives in the next, so the alongshore layer conserves
 * sediment. The step is split so the shoreline feedback stays stable: it acts as diffusion
 * along the shore, eps = 2 Q / ((1 - p) D), and an explicit step needs eps dt / dy^2 below a
 * half. At the default rate one step is half a model day, about three times that limit.
 */
function applyLongshore(dtModel) {
  if (!longGrid || !morphEnabled || dtModel <= 0) return;

  const xMPerPx = REACH_CROSSSHORE / Math.max(width, 1);
  const dyFlow = cellH * (REACH_ALONGSHORE / Math.max(height, 1));     // metres per flow row
  const dxm = DEPO_CELL * xMPerPx;

  // The active profile of each row: from the depth of closure up to the berm top. The drift
  // adds or takes sand over all of it, so the profile moves as a whole and the shoreline with
  // it. (It used to go only between the breaker line and the waterline, which hardly moved
  // the shoreline: downdrift of a groyne the bed was dug down metres while the shore stood.)
  const hClose = closureDepthM(), top = conditions.waterLevel + BERM_TOP_M;
  const R = coastMaterials();
  coastBaseCells();
  const band0 = new Int32Array(GH).fill(-1), band1 = new Int32Array(GH).fill(-1);
  const wall = new Int32Array(GH).fill(-1);
  for (let gy = 0; gy < GH; gy++) {
    const y = (gy + 0.5) * DEPO_CELL, jr = Math.max(1, Math.min(NY, Math.round(y / cellH)));
    for (let gx = 0; gx < GW; gx++) {
      const z = bedCellZ(gy * GW + gx, (gx + 0.5) * DEPO_CELL, y) * M_PER_BED_UNIT;
      if (band0[gy] < 0 && conditions.waterLevel - z <= hClose) band0[gy] = gx;
      if (band0[gy] >= 0 && z >= top) { band1[gy] = gx - 1; break; }
      // Behind a detached structure the sand the drift brings stays behind it: the band starts again
      // at the structure's back. (One that reaches the shore, a groyne, has no ground behind it.)
      if (shelterOn && band0[gy] >= 0 && z < conditions.waterLevel && solid[IX(Math.min(NX + 1, Math.round((gx + 0.5) * DEPO_CELL / cellW)), jr)]) wall[gy] = gx;
    }
    if (wall[gy] >= 0 && wall[gy] + 2 <= band1[gy] && bedCellZ(gy * GW + wall[gy] + 2, (wall[gy] + 2.5) * DEPO_CELL, y) * M_PER_BED_UNIT < conditions.waterLevel) band0[gy] = wall[gy] + 1;
  }

  let qAmp = 0;
  for (let f = 0; f <= NY; f++) qAmp = Math.max(qAmp, Math.abs(qAmpF[f]));
  const eps = 2 * qAmp * longshoreGain / ((1 - POROSITY_LS) * (hClose + BERM_TOP_M));
  const nSub = Math.max(1, Math.min(64, Math.ceil(eps * dtModel / (dyFlow * dyFlow) / 0.25)));
  const dt = dtModel / nSub;

  for (let sub = 0; sub < nSub; sub++) {
    if (sub > 0) { longshoreShift(); longshoreQ(qLong); }
    for (let gy = 0; gy < GH; gy++) {
      const gx0 = band0[gy], gx1 = band1[gy];
      if (gx0 < 0 || gx1 < gx0) continue;
      const j = Math.max(1, Math.min(NY, Math.round((gy + 0.5) * DEPO_CELL / cellH)));
      // Rock in the band takes none of it: the row's sand goes to the ground that can move,
      // in proportion to how fast it moves, so the volume the drift brings is the volume placed.
      let wSum = 0;
      for (let gx = gx0; gx <= gx1; gx++) wSum += R[gy * GW + gx];
      if (!(wSum > 0)) continue;
      const Wact = Math.max(wSum * dxm, 10);                            // metres
      // The difference across the row's two faces, one flow row apart. (It used to be taken
      // over two flow rows and divided by two bed rows, which overstated it by about 2.2.)
      const dQdy = (qFace[j] - qFace[j - 1]) / dyFlow;                  // m2/s
      const dzdt = -(dQdy / ((1 - POROSITY_LS) * Wact)) * longshoreGain; // m/s
      if (!isFinite(dzdt) || dzdt === 0) continue;
      const dzUnits = dzdt * dt / M_PER_BED_UNIT;
      for (let gx = gx0; gx <= gx1; gx++) {
        const idx = gy * GW + gx;
        if (!(R[idx] > 0)) continue;
        longGrid[idx] += dzUnits * R[idx];
        if (longGrid[idx] >  300) longGrid[idx] =  300;
        if (longGrid[idx] < -300) longGrid[idx] = -300;
      }
    }
  }
}


/** Total and peak bed change held in the longshore layer, in metres. */
function longshoreStats() {
  if (!longGrid) return { min: 0, max: 0, mean: 0 };
  let mn = 0, mx = 0, sum = 0;
  for (let i = 0; i < longGrid.length; i++) {
    const v = longGrid[i];
    if (v < mn) mn = v;
    if (v > mx) mx = v;
    sum += v;
  }
  return { min: mn * M_PER_BED_UNIT, max: mx * M_PER_BED_UNIT,
           mean: sum / longGrid.length * M_PER_BED_UNIT };
}


// ─────────────────────────────────────────────
// OBJECT VOCABULARY  (Phase 4)
// ─────────────────────────────────────────────
// Objects carry a `kind`. Structural kinds block the wave field through buildSolidMask;
// nourishment does not — it is sand, not concrete.

/** Sand placed over a nourishment object's footprint, at 0.5 m per model year. */
const NOURISH_RATE = 0.5;

function applyNourishment(dtModel) {
  if (!morphGrid || dtModel <= 0) return;
  const dYears = dtModel / (365 * 86400);

  for (let o = 0; o < obstacles.length; o++) {
    const ob = obstacles[o];
    if ((ob.kind || 'structure') !== 'nourish') continue;
    if (!isObstacleActive(ob)) continue;

    const hw = obW(ob) / 2, hh = obH(ob) / 2;
    const dz = (NOURISH_RATE * dYears) / M_PER_BED_UNIT;
    // In the object's own turned frame, so the sand lands inside the outline as drawn (the
    // rotation used to be ignored). A circle is its round outline.
    const a = -(ob.rotation || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), rr = Math.max(hw, hh);

    for (let gy = 0; gy < GH; gy++) {
      const y = (gy + 0.5) * DEPO_CELL;
      if (Math.abs(y - ob.y) > rr * 1.5) continue;
      for (let gx = 0; gx < GW; gx++) {
        const x = (gx + 0.5) * DEPO_CELL;
        const dx = x - ob.x, dy = y - ob.y;
        if (ob.type === 'circle') { if (dx * dx + dy * dy > hw * hw) continue; }
        else { const rx = dx * ca - dy * sa, ry = dx * sa + dy * ca; if (Math.abs(rx) > hw || Math.abs(ry) > hh) continue; }
        const idx = gy * GW + gx;
        morphGrid[idx] += dz;
        if (morphGrid[idx] > 300) morphGrid[idx] = 300;
      }
    }
  }
}

// ── The grains' sand ──
// A grain is sand the waves have stirred off the bed: it takes its load from where it starts
// (pickGrid, a signed layer in the bed) and puts the same load down where it settles. A grain
// that leaves the canvas or ages out puts it back where it is. So the grains move sand and
// never make it. They used to appear out of nothing over the whole water and add sand
// wherever they settled: the default calm beach silted up in about 5 minutes of real time
// (2026-11-17 stress test).
let pickGrid = null;
function pickZ(x, y) {
  if (!pickGrid) return 0;
  let fx = Math.min(Math.max(x / DEPO_CELL - 0.5, 0), GW - 1);
  let fy = Math.min(Math.max(y / DEPO_CELL - 0.5, 0), GH - 1);
  let i = Math.min(Math.floor(fx), GW - 2), j = Math.min(Math.floor(fy), GH - 2);
  let tx = fx - i, ty = fy - j;
  let a = pickGrid[j * GW + i],       b = pickGrid[j * GW + i + 1];
  let c = pickGrid[(j + 1) * GW + i], d = pickGrid[(j + 1) * GW + i + 1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}
// The same 3 x 3 footprint the interface's addDeposit() uses (weights sum to 1), unclamped.
function stampPick(x, y, amt) {
  if (!pickGrid) return;
  const i = Math.floor(x / DEPO_CELL - 0.5), j = Math.floor(y / DEPO_CELL - 0.5);
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const ii = Math.min(GW - 1, Math.max(0, i + di)), jj = Math.min(GH - 1, Math.max(0, j + dj));
    pickGrid[jj * GW + ii] += amt * ((di === 0 && dj === 0) ? 0.5 : 0.0625);
  }
}
// A grain carries 3% of the deposit a grain used to add. The grains now move sand rather than
// make it, and at the old amount they moved about 3.5 m3 per metre of shore a day: far more
// than the profile step, so they set the beach shape on their own (the calm beach lost its
// waterline 50 m landward in 600 days). At 3% the calm beach holds its waterline over 600 days
// and no deposit passes about a metre. The size is a choice, not a fit.
let GRAIN_LOAD = 0.03;
function grainLoad() { return GRAIN_LOAD * (lastDtModel > 0 ? DEPO_AMOUNT * lastDtModel / DEPO_DT_REF : DEPO_AMOUNT); }

// Where a new grain starts: a point in the water, inside the depth of closure, taken with a
// chance that rises with how hard the waves stir the bed there (wave height over the height
// it breaks at). Breaking water lifts the most sand; deep water and the dry beach none.
function grainStart() {
  const hClose = closureDepthM();
  let x = 0, y = 0;
  for (let t = 0; t < 40; t++) {
    x = random(cellW, width - cellW); y = random(cellH, height - cellH);
    const i = Math.max(1, Math.min(NX, Math.round(x / cellW))), j = Math.max(1, Math.min(NY, Math.round(y / cellH)));
    const idx = IX(i, j), h = depthAt(i, j);
    if (h <= 0.05 || h > hClose || solid[idx] || matRateAt(x, y) <= 0) continue;   // no grain lifts off rock
    const stir = Math.min(1, waveH[idx] / Math.max(breakerGamma * h, 1e-3));
    if (random() < stir) return { x, y };
  }
  return null;
}

function spawnGrain(born) {
  let at = grainStart();
  if (!at) at = { x: random(cellW, width * 0.70), y: random(cellH, height - cellH) };   // no waves: the old spread
  const load = grainLoad();
  stampPick(at.x, at.y, -load);
  return { x: at.x, y: at.y, ox: at.x, oy: at.y, vx: random(0, 0.15) * cellW, vy: random(-0.3, 0.3) * cellH, born, load };
}
function spawnParticle() { return spawnGrain(simTime - random(0, MAX_PARTICLE_AGE)); }
function respawnParticle() { return spawnGrain(simTime); }
// A grain that ages out or leaves the canvas has not settled anywhere: its sand goes back
// where it came from (a grain lifted from a deposit, back to that deposit's place).
function grainLost(p) {
  if (!(p.load > 0)) return;
  const x = p.ox != null ? p.ox : p.x, y = p.oy != null ? p.oy : p.y;
  stampPick(Math.min(width - 1, Math.max(0, x)), Math.min(height - 1, Math.max(0, y)), p.load);
}
function grainWet(p) {
  if (!p) return true;
  const i = Math.max(1, Math.min(NX, Math.round(p.x / cellW))), j = Math.max(1, Math.min(NY, Math.round(p.y / cellH)));
  return depthAt(i, j) > 0.05;
}


// ── Bed surface render ──
let bedSample = null, bedDz = null;

const BED_Z_MIN = -150;                       // -7.5 m

const BED_Z_MAX = 170;                        // +8.5 m

// ─────────────────────────────────────────────
// WHAT THE INTERFACE ASKS OF THE MODEL
// ─────────────────────────────────────────────
// The whole bed surface: where the bed has moved, the dry beach, and contours.
// An imported site under the coast's own bed drawing: the surface as a height map in one colour range, the
// still water's edge as a line, and the mesh as it was modelled over it (the shared surface tool draws all
// three). The wash and the contours below then show what the waves have changed.
function siteRenderBase(g) {
  const U = surfUI, T = coastTerrain, ctx = g.drawingContext;
  if (!T || !ctx || !ctx.drawImage || typeof document === 'undefined') return;
  const grid = (U.fine && U.fine.z.length === NX * NY * SURF_FINE * SURF_FINE) ? U.fine : { z: T.z, nx: NX, ny: NY };
  const level = T.sea + conditions.waterLevel + (conditions.slr || 0), sig = [T.version, grid.nx, level].join();
  if (!U.bedCanvas) U.bedCanvas = document.createElement('canvas');
  if (sig !== U.bedSig) { if (!U.bedCanvas.getContext || !U.bedCanvas.getContext('2d') || !U.bedCanvas.getContext('2d').createImageData) return; surfImage(U.bedCanvas, grid, level); U.bedSig = sig; }
  // put under what is already drawn (the wash, softened), so neither the map nor the mesh is blurred with it:
  // the mesh first, then the map beneath it
  ctx.save(); ctx.globalCompositeOperation = 'destination-over'; ctx.imageSmoothingEnabled = true;
  const wire = surfWireCanvas('site', U.shownWin, NX * cellW, NY * cellH);
  if (wire) ctx.drawImage(wire, cellW, cellH, NX * cellW, NY * cellH);
  ctx.globalAlpha = 0.85;
  ctx.drawImage(U.bedCanvas, cellW, cellH, NX * cellW, NY * cellH);
  ctx.restore();
}
function coastalRenderBed() {
  // Sample the bed ONCE per cell and let the wash, the height ramp and the contours all read
  // the same array. The earlier version called bedZ() independently in each of the three
  // passes -- around half a million lookups per refresh -- and that single function was 99 ms
  // of a 136 ms frame.
  const STEP = 4;
  const NW = Math.ceil(width / STEP), NH = Math.ceil(height / STEP);
  if (!bedSample || bedSample.length !== NW * NH) {
    bedSample = new Float32Array(NW * NH);
    bedDz = new Float32Array(NW * NH);
  }
  for (let iy = 0; iy < NH; iy++) {
    const py = iy * STEP;
    for (let ix = 0; ix < NW; ix++) {
      const px = ix * STEP, k = iy * NW + ix;
      // One lookup of each component instead of calling bedZ() AND bedZ0(), which together
      // walked userBedZ and depoZ twice per cell. The wash only needs the morphology layers.
      const mo = morphZ(px, py), lo = longZ(px, py);
      bedSample[k] = userBedZ(px, py) + depoZ(px, py) + mo + lo;
      bedDz[k] = (mo + lo) * M_PER_BED_UNIT;
    }
  }

  const ovStep = 8, os = ovStep / STEP;

  // Morphology-change wash. The height ramp below only colours the subaerial bed, so a bar
  // or a groyne fillet -- both underwater -- would otherwise be invisible. Warm is accretion,
  // cool is erosion; the layer is the difference from the base bed.
  for (let iy = 0; iy < NH; iy += os) {
    for (let ix = 0; ix < NW; ix += os) {
      const dz = bedDz[iy * NW + ix];
      if (Math.abs(dz) < 0.02) continue;
      const t = Math.min(1, Math.abs(dz) / 0.8);
      if (dz > 0) bedSurface.fill(255, 190, 90, 25 + t * 95);
      else        bedSurface.fill(90, 160, 255, 25 + t * 95);
      bedSurface.rect(ix * STEP, iy * STEP, ovStep, ovStep);
    }
  }

  // Subaerial height ramp. Not on an imported site: its height map carries the heights.
  const bedMaxZ = 160;
  bedSurface.noStroke();
  for (let iy = 0; iy < (coastTerrain ? 0 : NH); iy += os) {
    for (let ix = 0; ix < NW; ix += os) {
      const z = bedSample[iy * NW + ix];
      if (z <= 0) continue;
      const t = Math.min(1, z / bedMaxZ);
      bedSurface.fill(40 + t * 80, 20 + t * 35, 10 + t * 15, 10 + t * 40);
      bedSurface.rect(ix * STEP, iy * STEP, ovStep, ovStep);
    }
  }

  // The wash and the ramp are painted in 8 px blocks; smooth softens them into one wash.
  // The contours below stay sharp.
  if (smoothWash) softenBedSurface();
  if (coastTerrain) siteRenderBase(bedSurface);

  // Contours, straight off the sampled grid -- no further bed lookups.
  const levels = [20, 40, 60, 80, 100, 120, 140];
  for (const lvl of levels) {
    bedSurface.stroke(255, 200, 130, 25 + (lvl / bedMaxZ) * 50);
    bedSurface.strokeWeight(0.5);
    for (let iy = 0; iy < NH; iy++) {
      const row = iy * NW, py = iy * STEP;
      for (let ix = 1; ix < NW; ix++) {
        const prevZ = bedSample[row + ix - 1], currZ = bedSample[row + ix];
        if ((prevZ - lvl) * (currZ - lvl) < 0 && prevZ > 0 && currZ > 0) {
          const t = (lvl - prevZ) / (currZ - prevZ);
          bedSurface.point((ix - 1) * STEP + t * STEP, py);
        }
      }
    }
    for (let ix = 0; ix < NW; ix++) {
      const px = ix * STEP;
      for (let iy = 1; iy < NH; iy++) {
        const prevZ = bedSample[(iy - 1) * NW + ix], currZ = bedSample[iy * NW + ix];
        if ((prevZ - lvl) * (currZ - lvl) < 0 && prevZ > 0 && currZ > 0) {
          const t = (lvl - prevZ) / (currZ - prevZ);
          bedSurface.point(px, (iy - 1) * STEP + t * STEP);
        }
      }
    }
  }
}

// The readouts in the sidebar, every frame.
function coastalHud() {
  document.getElementById('modelyear').textContent = modelYears.toFixed(1);
  document.getElementById('tlyear').textContent    = timelineLoopTime().toFixed(1);
  document.getElementById('tldur').textContent     = timelineDuration.toFixed(0);
  document.getElementById('ro-hb').textContent     = breakHb > 0 ? breakHb.toFixed(2) : '–';
  document.getElementById('ro-db').textContent     = breakDepth > 0 ? breakDepth.toFixed(2) : '–';
  document.getElementById('ro-er').textContent    = lastMaxErosion.toFixed(2);
  document.getElementById('ro-ac').textContent    = lastMaxAccretion.toFixed(2);
  document.getElementById('ro-storm').textContent = stormNow.toFixed(2);
  document.getElementById('ro-qpk').textContent  = qPeak.toFixed(4);
  document.getElementById('ro-qnet').textContent = qMean.toFixed(4);
  {
    const st = longshoreStats();
    document.getElementById('ro-ls').textContent =
      (st.min < -0.005 ? 'erosion ' + st.min.toFixed(2) + ' m' : 'no erosion') +
      ' · ' + (st.max > 0.005 ? 'accretion ' + st.max.toFixed(2) + ' m' : 'no accretion');
  }
  document.getElementById('ro-bar').textContent   = barDistanceM > 0 ? barDistanceM.toFixed(0) : '–';
  {
    // dt is the timestep the last frame actually used, so a frame-rate change shows here
    // immediately rather than only inside a probe run.
    const dtNow = lastDtModel > 0 ? lastDtModel : (16.7 / 1000) * modelDaysPerSec * 86400;
    const el    = document.getElementById('ro-conv');
    if (el) {
      const v = convVerdict(convLast);
      el.textContent = 'dt ' + (dtNow / 3600).toFixed(2) + ' h' + (v ? '  ' + v : '');
      el.style.color = (v && v.charAt(0) === '\u2717')
        ? 'rgba(255,110,110,0.95)' : 'rgba(255,190,120,0.6)';
    }
  }
  document.getElementById('ro-runup').textContent  = runupR2.toFixed(2);
  document.getElementById('ro-xi').textContent     = iribarren.toFixed(2);
  document.getElementById('ro-zone').textContent   =
    (iribarren < 0.5 ? 'spilling' : iribarren < 3.3 ? 'plunging' : 'surging')   /* Battjes (1974), offshore xi */ +
    ' · ' + breakCount + ' breaking cells';
}

// One frame of the model: waves, then the bed they move, on model time.
function coastalStep() {
  // waveFieldStep() rasterizes obstacles itself; calling it here too ran the mask twice
  // per frame for nothing.
  waveFieldStep();
  const _dtF = (typeof deltaTime === 'number' ? Math.min(deltaTime, 60) : 16.7) / 1000;
  const dtModel = _dtF * modelDaysPerSec * 86400;      // model seconds this frame
  lastDtModel = dtModel;
  modelYears += dtModel / (365 * 86400);
  computeBarDistance();
  advanceBed(dtModel);
  if (morphEnabled && (frameCount % 8 === 0)) updateBedBuffer();
}


// ─────────────────────────────────────────────
// DRAWING THE WAVES, AND A SOFTER WASH
// ─────────────────────────────────────────────
// The waves toggle draws this model's wave field as moving crests. Height, depth, angle and
// breaking are the model's (waveH, waveDepth, waveAngle, waveBreaking). The crest spacing is the
// wavenumber at each cell's depth, and the phase is added up shoreward along each row from the
// alongshore wavenumber the offshore waves arrive with, so crests close up, turn and break where
// the model says the waves do, and leave a gap where it has no waves (behind a structure, on
// land). They move on the model clock at the peak period, the clock the grains sway on.
let showWaves = true, smoothWash = true;
let crestPhase = null, crestAmp = null, crestBreak = null;

function waveCrestField() {
  const N = (NX + 2) * (NY + 2);
  if (!crestPhase || crestPhase.length !== N) {
    crestPhase = new Float32Array(N); crestAmp = new Float32Array(N); crestBreak = new Float32Array(N);
  }
  const T = conditions.Tp;
  const dxm = cellW * (REACH_CROSSSHORE / Math.max(width, 1)), dym = cellH * (REACH_ALONGSHORE / Math.max(height, 1));
  const k0 = wavenumberK(T, Math.max(waveDepth[IX(1, (NY / 2) | 0)] || 5, 0.5));
  const ky = k0 * Math.sin(conditions.dirDeg * Math.PI / 180);
  let hmax = 1e-3;
  for (let j = 0; j <= NY + 1; j++) {
    let ph = ky * j * dym, kp, cp = 1;
    for (let i = 0; i <= NX + 1; i++) {
      const idx = IX(i, j), h = waveDepth[idx], H = waveH[idx];
      if (h > 0.05 && H > 1e-3 && !solid[idx]) {
        const k = wavenumberK(T, h, kp); kp = k;
        cp = Math.cos(waveAngle[idx]); ph += k * cp * dxm;
        crestAmp[idx] = H; if (H > hmax) hmax = H;
      } else {
        crestAmp[idx] = 0;
        // the phase carries through a structure at the rate it had before it (k cos theta: at k alone the
        // rows through it ran ahead and the crests stepped behind it), so crests line up behind it
        if (solid[idx] && kp) ph += kp * cp * dxm;
      }
      crestPhase[idx] = ph; crestBreak[idx] = waveBreaking[idx] ? 1 : 0;
    }
  }
  for (let q = 0; q < N; q++) crestAmp[q] /= hmax;
  return { phase: crestPhase, amp: crestAmp, brk: crestBreak, dxm, dym };
}

// The crests are drawn as lines (the soft quarter-resolution bands did not read): each crest
// is a contour of the phase field at the current crest phase, traced by marching squares on the model grid
// and stroked crisp at the screen's own resolution, a faint wide glow under a fine core, both brighter and
// heavier where the waves are higher. Where the model says they break the crest turns white and rough, and
// foam trails behind it as broken lines a little seaward, fading. Cells without waves (land, a structure's
// lee) end the line, so crests stop there rather than smearing across.
const CREST_STYLE = {
  glow: [110, 190, 235], core: [190, 230, 252], foam: [242, 248, 255],
  // the back of each crest: phase behind it (rad, negative = seaward) and alpha, so the face is sharp on the
  // shoreward side and fades behind, the way a swell catches the light
  back: Array.from({ length: 9 }, (_, b) => [-0.09 * (b + 1), 0.30 * Math.pow(1 - (b + 1) / 10, 1.6)]),
  foamTrail: [[-0.30, 0.60], [-0.62, 0.40], [-1.00, 0.24], [-1.45, 0.12]],
};

// one pass over the grid for the contours phase == wt + 2πn; returns [x0, y0, x1, y1, amp, brk, gx, gy] in grid
// units, where (gx, gy) is the phase gradient in the cell (radians per cell). The lines drawn behind a crest
// are this segment moved down the gradient, so they cost per segment rather than another pass per line.
function crestSegments(f, wt) {
  const P = f.phase, A = f.amp, B = f.brk, TWO = 2 * Math.PI, out = [];
  const cx = [0, 1, 1, 0], cy = [0, 0, 1, 1], ph = [0, 0, 0, 0], xs = [], ys = [];
  for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) {
    const q0 = IX(i, j), q1 = IX(i + 1, j), q2 = IX(i + 1, j + 1), q3 = IX(i, j + 1);
    if (A[q0] < 0.01 || A[q1] < 0.01 || A[q2] < 0.01 || A[q3] < 0.01) continue;
    ph[0] = P[q0]; ph[1] = P[q1]; ph[2] = P[q2]; ph[3] = P[q3];
    const lo = Math.min(ph[0], ph[1], ph[2], ph[3]), hi = Math.max(ph[0], ph[1], ph[2], ph[3]);
    const n0 = Math.ceil((lo - wt) / TWO);
    if (wt + TWO * n0 > hi) continue;
    const amp = (A[q0] + A[q1] + A[q2] + A[q3]) / 4, brk = (B[q0] + B[q1] + B[q2] + B[q3]) / 4;
    const gx = (ph[1] - ph[0] + ph[2] - ph[3]) / 2, gy = (ph[3] - ph[0] + ph[2] - ph[1]) / 2;
    for (let n = n0; wt + TWO * n <= hi; n++) {
      const level = wt + TWO * n; xs.length = 0; ys.length = 0;
      for (let c = 0; c < 4; c++) {
        const d = (c + 1) & 3, p0 = ph[c] - level, p1 = ph[d] - level;
        if ((p0 < 0) !== (p1 < 0)) { const t = p0 / (p0 - p1); xs.push(i + cx[c] + (cx[d] - cx[c]) * t); ys.push(j + cy[c] + (cy[d] - cy[c]) * t); }
      }
      if (xs.length >= 2) out.push([xs[0], ys[0], xs[1], ys[1], amp, brk, gx, gy]);
      if (xs.length === 4) out.push([xs[2], ys[2], xs[3], ys[3], amp, brk, gx, gy]);
    }
  }
  return out;
}

// slow variation along each crest (0.55..1), so swell reads as sets of crests rather than ruled lines
function crestVary(y, x, t) {
  return 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(y * 0.11 + x * 0.013 + t * 0.21) * Math.sin(y * 0.047 - t * 0.13 + 1.7));
}

function drawWaveCrests() {
  if (!showWaves) return 0;
  const f = waveCrestField(), wt = simTime * 2 * Math.PI / conditions.Tp;
  const g = drawingContext, sx = cellW, sy = cellH, NB = 16;
  const segs = crestSegments(f, wt);
  // each bucket is a flat list of x0, y0, x1, y1 in canvas pixels, stroked as one path
  const mk = (n) => Array.from({ length: n }, () => []);
  const P = { glow: mk(NB), core: mk(NB), foam: mk(NB), back: CREST_STYLE.back.map(() => mk(NB)), trail: mk(CREST_STYLE.foamTrail.length) };
  const strokeList = (L) => { if (!L.length) return; g.beginPath(); for (let q = 0; q < L.length; q += 4) { g.moveTo(L[q], L[q + 1]); g.lineTo(L[q + 2], L[q + 3]); } g.stroke(); };
  let lit = 0;
  for (const s of segs) {
    const k = Math.min(NB - 1, Math.floor(s[4] * crestVary(s[1], s[0], simTime) * NB));
    const X0 = s[0] * sx, Y0 = s[1] * sy, X1 = s[2] * sx, Y1 = s[3] * sy;
    P.glow[k].push(X0, Y0, X1, Y1); (s[5] > 0.5 ? P.foam[k] : P.core[k]).push(X0, Y0, X1, Y1); lit++;
    // a phase offset dp sits dp / |g|^2 * g away (grid units) down the gradient
    const g2 = s[6] * s[6] + s[7] * s[7]; if (g2 < 1e-6) continue;
    const ux = s[6] / g2, uy = s[7] / g2;
    if (s[5] <= 0.5) {
      CREST_STYLE.back.forEach(([dp], b) => { const ox = dp * ux * sx, oy = dp * uy * sy; P.back[b][k].push(X0 + ox, Y0 + oy, X1 + ox, Y1 + oy); });
    } else {
      // foam: broken, a piece kept or dropped by a hash of where it is, nudged off the line, thinning behind
      CREST_STYLE.foamTrail.forEach(([dp], t) => {
        const h = Math.sin((s[0] + s[2]) * 12.9898 + (s[1] + s[3]) * 78.233 + t * 37.7) * 43758.5453, r = h - Math.floor(h);
        if (r > 0.75 - 0.12 * t) return;
        const jx = (r - 0.35) * 0.6, u0 = (r * 7) % 1 * 0.5, u1 = u0 + 0.15 + (r * 13) % 1 * 0.35;
        const ox = (dp * ux + jx) * sx, oy = dp * uy * sy;
        P.trail[t].push(X0 + (X1 - X0) * u0 + ox, Y0 + (Y1 - Y0) * u0 + oy, X0 + (X1 - X0) * u1 + ox, Y0 + (Y1 - Y0) * u1 + oy);
      });
    }
  }
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;
  g.save(); g.globalCompositeOperation = 'screen'; g.lineCap = 'butt'; g.setLineDash([]); g.lineJoin = 'round';
  for (let k = 0; k < NB; k++) {
    const A = (k + 0.5) / NB;
    g.lineWidth = 9 + 7 * A; g.strokeStyle = rgba(CREST_STYLE.glow, 0.03 + 0.07 * A); strokeList(P.glow[k]);
    CREST_STYLE.back.forEach(([, al], b) => { g.lineWidth = 3.2; g.strokeStyle = rgba(CREST_STYLE.core, al * (0.25 + 0.75 * A)); strokeList(P.back[b][k]); });
    g.lineWidth = 1.0 + 1.8 * A; g.strokeStyle = rgba(CREST_STYLE.core, 0.25 + 0.65 * A); strokeList(P.core[k]);
    g.lineWidth = 2.4 + 2.6 * A; g.strokeStyle = rgba(CREST_STYLE.foam, 0.6 + 0.4 * A); strokeList(P.foam[k]);
  }
  g.lineCap = 'round';
  CREST_STYLE.foamTrail.forEach(([, al], t) => {
    g.lineWidth = 1.8 - 0.25 * t; g.strokeStyle = rgba(CREST_STYLE.foam, al); strokeList(P.trail[t]);
  });
  g.restore();
  return lit;
}

// The wave diagram, a drawing laid over the crests, its own toggle: wave rays traced from
// offshore along the model's wave direction until the wave breaks or meets land, the breaker line where each
// row first breaks, the shoreline, the surf zone between them hatched, the height at a few points along the
// middle ray, and one wavelength offshore drawn as a dimension. Everything is read from the wave field the
// model already solves; nothing here changes it.
let showDiagram = false;
const DIAG = { ink: [232, 190, 120], ray: [200, 225, 240], rays: 7, font: "11px 'Courier New', monospace" };

function traceRay(j0, dxm, dym, x0 = 1) {
  // half a cell at a time along the local wave direction; returns [[i, j, H, breaking, stopped], ...]
  const pts = [];
  let x = x0, y = j0;
  for (let n = 0; n < 4 * (NX + NY); n++) {
    const i = Math.round(x), j = Math.round(y);
    if (i < 1 || i > NX || j < 1 || j > NY) break;
    const idx = IX(i, j);
    if (solid[idx] || waveDepth[idx] <= 0.05 || waveH[idx] <= 1e-3) { pts.push([x, y, 0, 1, true]); break; }
    pts.push([x, y, waveH[idx], waveBreaking[idx] ? 1 : 0, false]);
    const a = waveAngle[idx], step = 0.5 * Math.min(dxm, dym);
    x += Math.cos(a) * step / dxm; y += Math.sin(a) * step / dym;
  }
  return pts;
}

function drawWaveDiagram() {
  const g = drawingContext, sx = cellW, sy = cellH;
  const dxm = cellW * (REACH_CROSSSHORE / Math.max(width, 1)), dym = cellH * (REACH_ALONGSHORE / Math.max(height, 1));
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  g.save(); g.globalCompositeOperation = 'source-over'; g.lineCap = 'round'; g.lineJoin = 'round'; g.font = DIAG.font;
  // breaker line and shoreline, one point per row
  const brk = [], shore = [];
  for (let j = 1; j <= NY; j++) {
    let ib = -1, is = -1;
    for (let i = 1; i <= NX; i++) {
      const idx = IX(i, j);
      if (ib < 0 && waveBreaking[idx]) ib = i;
      if (depthAt(i, j) <= 0.05) { is = i; break; }
    }
    brk.push(ib > 0 ? [ib, j] : null); shore.push(is > 0 ? [is, j] : null);
  }
  // the surf zone, hatched between the two
  g.strokeStyle = rgba(DIAG.ink, 0.13); g.lineWidth = 1; g.beginPath();
  for (let r = 0; r < brk.length; r += 2) {
    const b = brk[r], s = shore[r]; if (!b || !s || s[0] <= b[0]) continue;
    const y = (b[1] + 0.5) * sy;
    for (let x = b[0] * sx; x < s[0] * sx; x += 9) { g.moveTo(x, y - 3); g.lineTo(x + 6, y + 3); }
  }
  g.stroke();
  const polyline = (P, dash, col, w) => {
    g.beginPath(); let on = false;
    for (const q of P) { if (!q) { on = false; continue; } const X = (q[0] + 0.5) * sx, Y = (q[1] + 0.5) * sy; if (on) g.lineTo(X, Y); else g.moveTo(X, Y); on = true; }
    g.strokeStyle = 'rgba(8,8,16,0.7)'; g.lineWidth = w + 2.5; g.stroke();
    g.setLineDash(dash); g.strokeStyle = col; g.lineWidth = w; g.stroke(); g.setLineDash([]);
  };
  polyline(brk, [7, 4], rgba(DIAG.ink, 0.95), 1.6);
  polyline(shore, [], rgba(DIAG.ink, 0.7), 1.2);
  // rays
  // seeds spread so the rays arrive evenly along the shore: a trial ray from the middle gives the drift
  // alongshore, the seeds shift against it, and a seed that would start beyond the top or bottom edge starts
  // on that edge instead, where its ray enters the reach
  const trial = traceRay((NY + 1) / 2, dxm, dym), tEnd = trial[trial.length - 1];
  const drift = tEnd ? (tEnd[1] - (NY + 1) / 2) : 0, slope = tEnd && tEnd[0] > 1.5 ? drift / (tEnd[0] - 1) : 0;
  const rays = [];
  for (let r = 0; r < DIAG.rays; r++) {
    let j0 = 1 + (NY - 1) * (r + 0.5) / DIAG.rays - drift, x0 = 1;
    if (j0 < 1 && slope > 0) { x0 = 1 + (1 - j0) / slope; j0 = 1; }
    else if (j0 > NY && slope < 0) { x0 = 1 + (NY - j0) / slope; j0 = NY; }
    if (x0 < NX) rays.push(traceRay(j0, dxm, dym, x0));
  }
  for (const pts of rays) {
    if (pts.length < 2) continue;
    // a dark casing under a light core, so the ray reads over the sand and the trails
    g.beginPath();
    pts.forEach((p, k) => { const X = p[0] * sx, Y = p[1] * sy; if (k) g.lineTo(X, Y); else g.moveTo(X, Y); });
    g.strokeStyle = 'rgba(8,8,16,0.7)'; g.lineWidth = 3; g.stroke();
    g.strokeStyle = rgba(DIAG.ray, 0.8); g.lineWidth = 1; g.setLineDash([5, 4]); g.stroke(); g.setLineDash([]);
    // arrowheads every ~120 px along the ray
    let acc = 0;
    for (let k = 1; k < pts.length; k++) {
      const X0 = pts[k - 1][0] * sx, Y0 = pts[k - 1][1] * sy, X1 = pts[k][0] * sx, Y1 = pts[k][1] * sy, d = Math.hypot(X1 - X0, Y1 - Y0);
      acc += d;
      if (acc > 120 && d > 0) {
        acc = 0; const ux = (X1 - X0) / d, uy = (Y1 - Y0) / d;
        g.fillStyle = rgba(DIAG.ray, 0.95); g.strokeStyle = 'rgba(8,8,16,0.7)'; g.lineWidth = 2; g.beginPath();
        g.moveTo(X1 + ux * 5, Y1 + uy * 5); g.lineTo(X1 - ux * 4 - uy * 3.5, Y1 - uy * 4 + ux * 3.5); g.lineTo(X1 - ux * 4 + uy * 3.5, Y1 - uy * 4 - ux * 3.5); g.closePath(); g.stroke(); g.fill();
      }
    }
  }
  // labels: a small tick and the height at the start, the middle and the break of the middle ray
  const label = (X, Y, text, col, align = 'left') => {
    g.textAlign = align; g.textBaseline = 'middle';
    g.lineWidth = 3; g.strokeStyle = 'rgba(8,8,16,0.85)'; g.strokeText(text, X, Y);
    g.fillStyle = col; g.fillText(text, X, Y);
  };
  const mid = rays[Math.floor(DIAG.rays / 2)];
  if (mid && mid.length > 4) {
    const kb = mid.findIndex((p) => p[3] > 0.5 && !p[4]);
    const marks = [Math.min(4, mid.length - 1), kb > 0 ? Math.floor(kb / 2) : Math.floor(mid.length / 2)];
    if (kb > 0) marks.push(kb);
    for (const k of marks) {
      const p = mid[k]; if (!p || p[4]) continue;
      const X = p[0] * sx, Y = p[1] * sy;
      g.strokeStyle = rgba(DIAG.ink, 0.9); g.lineWidth = 1; g.beginPath(); g.moveTo(X, Y - 5); g.lineTo(X, Y + 5); g.stroke();
      // the one at the break sits seaward of its tick, clear of the breaker line
      if (k === kb) label(X - 6, Y - 12, `H ${p[2].toFixed(2)} m`, rgba(DIAG.ink, 0.95), 'right');
      else label(X + 4, Y - 12, `H ${p[2].toFixed(2)} m`, rgba(DIAG.ink, 0.95));
    }
  }
  // one wavelength offshore, as a dimension line along the middle ray's start
  if (mid && mid.length > 2) {
    const p = mid[1], idx = IX(Math.round(p[0]), Math.round(p[1])), h = waveDepth[idx];
    if (h > 0.05) {
      const L = 2 * Math.PI / wavenumberK(conditions.Tp, h), a = waveAngle[idx];
      const X0 = p[0] * sx, Y0 = p[1] * sy + 40, X1 = X0 + Math.cos(a) * L / dxm * sx, Y1 = Y0 + Math.sin(a) * L / dym * sy;
      g.strokeStyle = rgba(DIAG.ink, 0.8); g.lineWidth = 1; g.beginPath(); g.moveTo(X0, Y0); g.lineTo(X1, Y1);
      const nx = -Math.sin(a) * 5, ny = Math.cos(a) * 5;
      g.moveTo(X0 - nx, Y0 - ny); g.lineTo(X0 + nx, Y0 + ny); g.moveTo(X1 - nx, Y1 - ny); g.lineTo(X1 + nx, Y1 + ny); g.stroke();
      label((X0 + X1) / 2, (Y0 + Y1) / 2 + 12, `L ${L.toFixed(0)} m  T ${conditions.Tp.toFixed(1)} s`, rgba(DIAG.ink, 0.95), 'center');
    }
  }
  // names on the two lines, near the top
  const firstOf = (P, from) => { for (let r = from; r < P.length; r++) if (P[r]) return P[r]; return null; };
  const b0 = firstOf(brk, 4), s0 = firstOf(shore, 4);
  if (b0) { const hb = HbAt[b0[1]]; label(b0[0] * sx - 6, (b0[1] + 0.5) * sy, `breaker line${hb > 0 ? '  Hb ' + hb.toFixed(2) + ' m' : ''}`, rgba(DIAG.ink, 0.95), 'right'); }
  if (s0) label(s0[0] * sx + 6, (s0[1] + 0.5) * sy, 'shoreline', rgba(DIAG.ink, 0.8));
  if (b0 && s0 && s0[0] > b0[0] + 3) label((b0[0] + s0[0]) / 2 * sx, (b0[1] + 6.5) * sy, 'surf zone', rgba(DIAG.ink, 0.7), 'center');
  g.restore();
}

// Blur the blocks of the wash and the dry-beach ramp into one soft layer, in place.
let washScratch = null;
function softenBedSurface() {
  const c = bedSurface && (bedSurface.elt || bedSurface.canvas);
  if (!c || typeof c.getContext !== 'function') return false;
  if (!washScratch) washScratch = document.createElement('canvas');
  washScratch.width = c.width; washScratch.height = c.height;
  const t = washScratch.getContext('2d');
  t.clearRect(0, 0, c.width, c.height);
  t.filter = `blur(${Math.max(3, Math.round(c.width / 220))}px)`;
  t.drawImage(c, 0, 0);
  const g = c.getContext('2d');
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, c.width, c.height); g.drawImage(washScratch, 0, 0); g.restore();
  return true;
}

function coastUpdateToggles() {
  const w = document.getElementById('toggle-waves'), m = document.getElementById('toggle-smooth');
  if (w) w.className = showWaves ? 'tg-on' : 'tg-off';
  if (m) m.className = smoothWash ? 'tg-on' : 'tg-off';
  const d = document.getElementById('toggle-diagram');
  if (d) d.className = showDiagram ? 'tg-on' : 'tg-off';
}

// ─────────────────────────────────────────────
// AN IMPORTED SITE  (2026-12-12)
// ─────────────────────────────────────────────
// A surface modelled in Rhino or Blender, placed with the shared tool (surface_ui.js) so that the sea is at
// the window's left edge, takes the place of the archetype beach as the bed the model starts from. Nothing
// else changes: the waves shoal, break and bend over it, the drift runs along it, and the beach relaxes
// from it toward the equilibrium profile hung from its own waterline, row by row, as it does from the
// default bed (the imported surface is acted on and moves to a normalised beach).
// coastTerrain: { z (metres on the model's own heights at the NX x NY flow cells, row 0 the window's north
// edge, NaN where the model has no ground), cell (m), sea (the model's height of the datum, still water) }.
// The reach is the window at its real size (REACH_CROSSSHORE, REACH_ALONGSHORE; one cell of ring round the
// terrain), and the canvas takes the grid's proportions so a cell is square. Ground the model does not
// cover stands SITE_LAND_M above the datum: land. The drawn bed is put aside while a site is loaded.
const SITE_LAND_M = 4;
let coastTerrain = null, siteVersion = 0;
function siteBedZ(x, y) {
  const T = coastTerrain;
  const fx = Math.min(NX - 1, Math.max(0, x / cellW - 1.5)), fy = Math.min(NY - 1, Math.max(0, y / cellH - 1.5));
  const i = Math.min(NX - 2, Math.floor(fx)), j = Math.min(NY - 2, Math.floor(fy)), tx = fx - i, ty = fy - j;
  const at = (a, b) => { const v = T.z[a + NX * b]; return v === v ? v - T.sea : SITE_LAND_M; };
  return ((at(i, j) * (1 - tx) + at(i + 1, j) * tx) * (1 - ty) + (at(i, j + 1) * (1 - tx) + at(i + 1, j + 1) * tx) * ty) / M_PER_BED_UNIT;
}
function setCoastTerrain(t) {
  const had = !!coastTerrain;
  if (t) {
    if (!t.z || t.z.length !== NX * NY) throw new Error('site: z must have NX * NY heights');
    if (!had) coastKeptBed = { pts: bedPoints, xs: bedXSections };
    coastTerrain = { z: t.z, cell: +t.cell, sea: +t.sea || 0, name: t.name || 'site', version: ++siteVersion };
    bedPoints = []; bedXSections = [];
    REACH_CROSSSHORE = coastTerrain.cell * (NX + 2); REACH_ALONGSHORE = coastTerrain.cell * (NY + 2);
    if (!model.canvasAspect) { model.canvasAspect = (NX + 2) / (NY + 2); if (typeof windowResized === 'function') windowResized(); }
  } else {
    coastTerrain = null; REACH_CROSSSHORE = 600; REACH_ALONGSHORE = 400;
    if (had && coastKeptBed) { bedPoints = coastKeptBed.pts; bedXSections = coastKeptBed.xs; }
    coastKeptBed = null;
    if (model.canvasAspect) { delete model.canvasAspect; if (typeof windowResized === 'function') windowResized(); }
  }
  // the bed is another bed: the layers of change start again, with the waterlines they hang from
  if (typeof depoGrid !== 'undefined' && depoGrid) depoGrid.fill(0);
  if (typeof deposited !== 'undefined') deposited = [];
  if (pickGrid) pickGrid.fill(0);
  _bedCache.clear(); shoreSig = ''; modelYears = 0;
  rebuildUserBedGrid(); resetMorphology();
  solidMaskDirty = true; buildSolidMask(); waveFieldStep();
  if (typeof initParticles === 'function') initParticles(false);
  updateBedBuffer();
}
let coastKeptBed = null;

// the page: the shared tool's settings for the coast
Object.assign(surfUI, { sea: 0 });
function siteSyncControls() {
  const U = surfUI, has = !!(U.mesh || coastTerrain), set = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v; };
  const show = (id, on) => { const el = document.getElementById(id); if (el && el.style) el.style.display = on ? '' : 'none'; };
  show('surf-panel', has); show('surf-remove', has); show('surf-place', !!U.mesh); show('surf-apply', !!U.mesh);
  const len = U.win ? U.win.length : (coastTerrain ? coastTerrain.cell * NX : 0);
  set('surf-length', len ? len.toFixed(1) : ''); set('surf-level', String(Math.round(U.level * 1000) / 1000));
  const ln = document.getElementById('surf-length'); if (ln) ln.disabled = !U.mesh;
  const bb = document.getElementById('toggle-bed'); if (bb && bb.style) bb.style.display = coastTerrain ? 'none' : '';
}
// The site from the ground inside the window. The level in the box is the model's height of still water.
// The model's structures (every group that is not ground: a breakwater, a seawall, a quay) come in as
// rock objects with their outline and their crest, measured from still water. They are objects like any
// drawn here: they can be moved, turned, lowered, given another material or deleted.
function surfStructures() {
  const U = surfUI;
  if (!U.mesh || !U.win || typeof SURFACE === 'undefined' || !SURFACE.structures) return 0;
  obstacles = obstacles.filter(o => !o.fromModel);
  const w = U.win, co = Math.cos(w.rotation || 0), si = Math.sin(w.rotation || 0), cell = w.length / NX;
  const toCanvas = (x, y) => { const dx = x - w.cx, dy = y - w.cy, u = dx * co + dy * si + w.length / 2, v = w.width / 2 - (-dx * si + dy * co);      // u from the sea edge, v from the top
    return [(1 + u / cell) * cellW, (1 + v / cell) * cellH]; };
  let n = 0;
  for (const st of SURFACE.structures(U.mesh)) {
    const pts = st.outline.map(p => toCanvas(p[0], p[1]));
    let cx = 0, cy = 0; for (const p of pts) { cx += p[0]; cy += p[1]; } cx /= pts.length; cy /= pts.length;
    if (cx < cellW || cx > width - cellW || cy < cellH || cy > height - cellH) continue;          // it stands outside the window
    obstacles.push({ type: 'poly', kind: 'structure', material: 'rock', x: cx, y: cy, rotation: 0, points: pts.map(p => ({ x: p[0] - cx, y: p[1] - cy })),
                     clips: [{ start: 0, dur: 1e6 }], top: Math.max(-3, Math.min(5, Math.round((st.top - U.level) * 10) / 10)), name: st.name, fromModel: true });
    n++;
  }
  selectedIdx = -1; solidMaskDirty = true; buildSolidMask(); waveFieldStep();
  return n;
}
function surfApply() {
  const U = surfUI;
  if (!U.mesh || !U.win) return false;
  U.fine = SURFACE.heightGrid(U.mesh, U.win, NX * SURF_FINE, NY * SURF_FINE);
  if (typeof bedMode !== 'undefined' && bedMode) toggleBedMode();
  if (U.fresh) { obstacles = []; selectedIdx = -1; U.fresh = false; }     // a new site: the scene's earlier objects are cleared
  U.shownWin = Object.assign({}, U.win);          // the window this site was cut with: the wireframe is drawn for it
  setCoastTerrain({ z: surfCellGrid(U.fine), cell: U.win.length / NX, sea: U.level, name: U.name });
  U.structures = surfStructures();
  surfPlace(false); siteSyncControls();
  undoReset();
  return true;
}
function siteRemove() {
  const U = surfUI;
  surfPlace(false);
  U.mesh = null; U.win = null; U.shownWin = null; U.wires = null; U.bedSig = ''; U.fine = null; U.ov = null;
  if (coastTerrain) setCoastTerrain(null);
  siteSyncControls(); surfNote('');
  undoReset();
}
function siteSeaChanged() {
  if (!coastTerrain) return;
  // the model's structures keep their height in the model: their crests are measured from the new still water
  const d = surfUI.level - coastTerrain.sea;
  if (d) for (const ob of obstacles) if (ob.fromModel && ob.top != null) ob.top = Math.max(-3, Math.min(5, Math.round((ob.top - d) * 10) / 10));
  setCoastTerrain({ z: coastTerrain.z, cell: coastTerrain.cell, sea: surfUI.level, name: coastTerrain.name });
  if (d) undoReset();          // the crests before were measured from another sea
}
function siteHud() {
  if (coastTerrain && typeof bedMode !== 'undefined' && bedMode) toggleBedMode();      // the drawn bed is put aside on a site
  if (!coastTerrain || surfUI.placing || (surfUI.frame++ % 30)) return;
  let wet = 0, deep = 0;
  for (let j = 1; j <= NY; j++) for (let i = 1; i <= NX; i++) { const h = depthAt(i, j); if (h > 0.05) { wet++; if (h > deep) deep = h; } }
  const nSt = obstacles.filter(o => o.fromModel).length;
  surfNote(`${coastTerrain.name}: ${REACH_CROSSSHORE.toFixed(0)} m from the sea edge to the land edge by ${REACH_ALONGSHORE.toFixed(0)} m along the shore, cells ${coastTerrain.cell.toFixed(2)} m · ${(100 * wet / (NX * NY)).toFixed(0)}% under water, deepest ${deep.toFixed(1)} m${nSt ? ` · ${nSt} structure${nSt > 1 ? 's' : ''} from the model, as rock` : ''}${surfWireNote('site') ? ' · ' + surfWireNote('site') : ''}`);
}
function siteState() {
  if (!coastTerrain) return null;
  return { name: coastTerrain.name, cell: coastTerrain.cell, sea: coastTerrain.sea, nx: NX, ny: NY, z: Array.from(coastTerrain.z, v => (v === v ? Math.round(v * 1000) : null)) };
}
function siteRestore(t) {
  if (!t || !Array.isArray(t.z) || t.nx !== NX || t.ny !== NY || t.z.length !== NX * NY) return false;
  const U = surfUI; U.mesh = null; U.win = null; U.shownWin = null; U.wires = null; U.bedSig = ''; U.fine = null; U.ov = null; U.placing = false; U.level = +t.sea || 0; U.name = t.name || 'site';
  setCoastTerrain({ z: Float32Array.from(t.z, v => (v == null ? NaN : v / 1000)), cell: +t.cell, sea: U.level, name: U.name });
  siteSyncControls();
  return true;
}

registerModel({
  id: 'coast',

  // The coast's steps in the interface's guide (see THE GUIDE in index.html).
  guide: [
    // What an object does here (the river's version promises a lee, which the coast has not).
    { id: 'coast-objects', after: 'draw', target: guideCanvas, title: 'What an object does', text:
      `<p>Then watch. On a beach an object changes how the waves carry sand along the shore. A groyne, a low wall built out into the water, holds back the sand coming from the side the waves arrive from. The beach builds up on that side and wears away on the other. The farther it reaches out across the breaking waves, the more it holds, until the sand piled against it reaches the tip of the groyne and starts to pass around it again.</p>
       <p>A groyne has a height slider too, beside it when it is selected. It sets the crest, measured from datum, the model's mean sea level. While the water stands below the crest the groyne casts a shadow in the waves and holds back the sand moving along the shore. A low crest or a storm surge puts it under the water, and then the waves pass over it and some of the sand gets across.</p>
       <p>A breakwater, a wall that stands in the water parallel to the shore, leaves a patch of calm behind it, and some of the waves bend in around its ends. Sand drifts into the calm and settles there, so the beach grows out toward the breakwater and wears back a little on either side. The longer the wall, the more sand it gathers.</p>` },
    { id: 'coast-material', after: 'draw', target: '#ob-material', title: 'What an object is made of', text:
      `<p>Every object is made of something, and <b>made of</b> sets it for the object you have selected. <b>rock or concrete</b> is the groyne or the breakwater you have already met. It does not move, it holds the ground under it, and while its crest stands above the water it stops the waves, and it stops sand from moving past it along the shore.</p>
       <p><b>sand</b> and <b>soft fill or mud</b> are patches of ground rather than walls. The waves pass over them and they have no crest. Sand moves at the same pace as the beach around it. Soft ground moves about three times as fast, so a soft patch is the first part of the shore to be reshaped. Both are drawn filled, sand in pale yellow and soft ground in brown.</p>
       <p>A patch also has a grain size, in the <b>grain (mm)</b> box under <b>made of</b>, and the grain sets how steep the ground inside the outline comes to rest. On a beach coarse sand rests steeper and fine sand rests flatter. A sand patch starts with the grain of the beach around it, so it changes nothing until you give it a different grain. A patch of soft ground starts as silt, which rests much flatter than the beach. Give a sand patch a coarser grain and over the following weeks of model time the ground inside it steepens while the beach beside it keeps its own slope.</p>
       <p>The grain belongs to the place and not to the sand. Sand that leaves the outline becomes ordinary beach sand, and sand that enters it takes on the patch's grain.</p>` },
    { id: 'coast-view', after: 'toggles', target: ['#toggle-waves', '#toggle-smooth'], title: 'Waves and the wash', text:
      `<p><b>waves</b> draws the wave crests the model works out. They close up as the water gets shallow, bend as they come in at an angle, and turn white where the model has them breaking. Where a groyne or a breakwater stands there is a gap in the crests.</p>
       <p><b>smooth</b> softens the colored wash that shows where the beach has changed. Warm colors show sand building up and blue shows it wearing away. Turn it off to see the cells the model works on.</p>` },
    { id: 'coast', after: 'welcome', title: 'The coast', text:
      `<p>This model is a beach seen from above. The sea is on the left and the land is on the right, with the dune at the far right edge. Waves come in from the left, break as the water gets shallow and run up the beach.</p>
       <p>Time here is model years, and the <b>year</b> line in the numbers counts them. One second on screen stands for days of model time, so you can watch a beach change over seasons and storms. Use it to ask what a groyne, a breakwater or a nourishment does to the shore over years.</p>` },
    { id: 'coast-nourish', after: 'draw', target: guideCanvas, title: 'Nourishment', text:
      `<p>The heap of sand in the bar, or <b>4</b>, places a nourishment instead of a solid object. Click on the site, or drag to give it its size. A nourishment is sand added to the beach, the way coastal managers rebuild a shore that is wearing away.</p>
       <p>The waves pass over it rather than around it. While it is in place it adds sand to the ground under it, about half a meter a model year. Watch where the waves take that sand afterwards.</p>` },
    { id: 'coast-waves', after: 'thumb', target: guideSection('reset-coastal', 'coastal-readout'), title: 'Waves and water', text:
      `<p>These are the conditions the beach faces. <b>preset</b> loads a set of them, a calm summer, a winter storm, the recovery after a storm, or SLR 2100, a calm summer with 0.9 meters of sea level rise. Moving any slider switches it back to custom.</p>
       <p><b>Hs</b> is the wave height, the average of the biggest third of the waves. <b>Tp</b> is the time between wave crests. Longer periods are swell from far away, and at the same height they carry more energy. <b>direction</b> is the angle the waves arrive from, where 0 is straight at the shore, and <b>spread</b> is how much that angle varies.</p>
       <p><b>water level</b> is the tide or a storm surge, and <b>SLR</b> is sea level rise added on top. In this model the beach settles around mean sea level, so SLR moves it for good. A surge lets storm waves cut higher up the beach while it lasts. Afterward calmer waves slowly bring sand back, and the beach can rebuild at least partly. <b>D50</b> is the grain size of the sand in millimeters. Fine sand is about 0.2 and coarse sand about 1. A new D50 changes how the sand moves. Press <b>clear</b> to build the beach again for that grain size. <b>runup slope</b> is the steepness of the beach face used only for the runup and ξ readouts. It does not reshape the beach you see.</p>
       <p>The blue lines read the result. How high the waves are where they break and how deep the water is there, how far up the beach they run (<b>runup R2</b>), and <b>ξ</b>, which says how they break, spilling gently on a flat beach or plunging and surging on a steep one.</p>` },
    { id: 'coast-morph', after: 'coast-waves', target: guideSection('reset-morph', 'morph-readout'), title: 'How the beach changes', text:
      `<p>This section is the beach changing shape over time. <b>model rate</b> is how many days of model time pass each second, so you can watch years go by in a minute. <b>dune</b> is how much sand the wind adds to the dune each year. <b>longshore</b> is how strongly the waves carry sand along the shore rather than up and down it.</p>
       <p>The orange lines read the change. The first <b>erosion</b> and <b>accretion</b> are for the latest moment only, so they can read zero on a beach a storm has already cut. After them come how stormy the waves are, where they break, and how much sand is moving along the shore. The last line is the ground that sand moving along the shore has built up and worn away since the start.</p>
       <p><b>clear</b> wipes the change and starts the beach again. <b>conv</b> is a check on the model itself. It runs the same stretch of time in smaller steps and reports how much the answer moves. A small number means the size of the step is not what is driving the answer.</p>` },
    { id: 'coast-physics', after: 'coast-morph', target: guideSection('reset-physics', 'erosion-prob'), title: 'Grains', text:
      `<p>These four set how the moving grains you see behave. <b>settle thresh</b> is the speed below which a grain can settle, and <b>settle prob</b> is how likely it is to settle each moment once it is that slow. <b>erode thresh</b> and <b>erode prob</b> are the same for lifting a deposit back up. <b>reset</b> puts them back.</p>` },
    { id: 'coast-site', after: 'coast-physics', target: '#surf-import', title: 'A shore of your own', text:
      `<p><b>import surface</b> brings in a shore of your own, a surface modeled in Rhino or Blender and saved as an OBJ file in meters. The file is read in your browser and is not uploaded. The whole model appears from above with a window on it. Drag the window onto the stretch of shore you want and turn it with the round handle so the sea is at the edge drawn bright and the land is at the far one. Set the <b>site length</b> in meters, and set <b>still water at</b> to the height in the model where the sea stands on a calm day.</p>
       <p><b>run on it</b> starts the waves on that ground. The surface you bring in is where the beach starts. The waves then work on it and it moves toward the shape a beach of that sand settles into, quickly where the waves break and not at all in deep water. That shape is measured square to the shore, so a beach that curves between two headlands keeps its curve. A breakwater or a seawall that you modeled as its own object, separate from the ground, comes in as a rock object with its own outline and crest. You can move it, lower it or give it another material.</p>
       <p>While a site is loaded the bed editor is hidden, and ground the model does not cover is treated as high dry land. The site is saved with the scene in your browser, and <b>export case</b> writes it at its real size.</p>` },
  ],

  // The bed is drawn on both sides of still water.
  bed: { zMin: BED_Z_MIN, zMax: BED_Z_MAX, datumLabel: 'still water', scale: M_PER_BED_UNIT, unit: 'm' },
  defaultBedZ(x, y) { return coastTerrain ? siteBedZ(x, y) : defaultCoastalBedZ(x, y); },      // an imported site is the bed the beach starts from
  // z is the drawn bed plus deposit; the model adds what the waves have moved.
  bedTotal(z, x, y) { return z + morphZ(x, y) + longZ(x, y) + pickZ(x, y); },
  // The window changed size: the model's own bed layers stretch with the scene, as the
  // interface's deposit does. (The coast registered no gridResized before 2026-11-17, so past
  // the old canvas edge there was no moved bed, and a resize mid-storm moved the erosion from
  // landward of the waterline to 99 m seaward of it.) The waterline the target hangs from is
  // found again on the new grid.
  gridResized(ogw, ogh) {
    if (!(ogw && ogh)) return;
    if (morphGrid && morphGrid.length === ogw * ogh) morphGrid = resampleBedGrid(morphGrid, ogw, ogh);
    if (longGrid && longGrid.length === ogw * ogh) longGrid = resampleBedGrid(longGrid, ogw, ogh);
    if (pickGrid && pickGrid.length === ogw * ogh) pickGrid = resampleBedGrid(pickGrid, ogw, ogh);
    shoreRef = null; shoreLive = null;
  },
  bedGridsReady() {
    morphGrid = new Float32Array(GW * GH);
    longGrid = new Float32Array(GW * GH);
    pickGrid = new Float32Array(GW * GH);
    rebuildUserBedGrid();          // seed the coastal profile into the cached bed grid
  },
  renderBed: coastalRenderBed,

  controls: {
    stats: `year: <span class="hv" id="modelyear">0.0</span> &nbsp; <span class="hv" id="tlyear">0.0</span> / <span class="hv" id="tldur">20</span> yr<br>`,
    html: `
<div class="sect-label">coastal <button class="reset-btn" id="reset-coastal">reset</button></div>
<div class="ctrl-row" style="margin-bottom:2px;">
  <label style="font-size:8px;color:rgba(255,255,255,0.3);">preset</label>
  <select id="coastal-preset" style="flex:1;background:#161616;color:rgba(255,255,255,0.72);border:1px solid rgba(255,255,255,0.14);border-radius:2px;font-size:9px;padding:1px 2px;outline:none;">
    <option value="custom">custom</option>
    <option value="calm">calm summer</option>
    <option value="storm">winter storm</option>
    <option value="recovery">post-storm recovery</option>
    <option value="slr">SLR 2100</option>
  </select>
</div>
<div class="ctrl-row"><label>Hs <span class="val" id="c-hs-val">1.20</span> m</label><input type="range" id="c-hs" min="0.1" max="6" value="1.2" step="0.05"></div>
<div class="ctrl-row"><label>Tp <span class="val" id="c-tp-val">8.0</span> s</label><input type="range" id="c-tp" min="3" max="20" value="8" step="0.5"></div>
<div class="ctrl-row"><label>direction <span class="val" id="c-dir-val">0</span>&deg;</label><input type="range" id="c-dir" min="-80" max="80" value="0" step="1"></div>
<div class="ctrl-row"><label>spread <span class="val" id="c-spread-val">0</span>&deg;</label><input type="range" id="c-spread" min="0" max="45" value="0" step="1"></div>
<div class="ctrl-row"><label>water level <span class="val" id="c-wl-val">0.00</span> m</label><input type="range" id="c-wl" min="-0.5" max="3" value="0" step="0.05"></div>
<div class="ctrl-row"><label>SLR <span class="val" id="c-slr-val">0.00</span> m</label><input type="range" id="c-slr" min="0" max="2" value="0" step="0.05"></div>
<div class="ctrl-row"><label>D50 <span class="val" id="c-d50-val">0.30</span> mm</label><input type="range" id="c-d50" min="0.08" max="2" value="0.3" step="0.01"></div>
<div class="ctrl-row"><label>runup slope <span class="val" id="c-slope-val">0.020</span></label><input type="range" id="c-slope" min="0.005" max="0.15" value="0.02" step="0.005"></div>
<div id="coastal-readout" style="font-size:9px;color:rgba(110,190,255,0.6);line-height:1.5;margin:4px 0 3px 0;font-variant-numeric:tabular-nums;">
  break <span id="ro-hb">–</span> m @ <span id="ro-db">–</span> m<br>
  runup R2 <span id="ro-runup">–</span> m &nbsp; &xi; <span id="ro-xi">–</span><br>
  <span id="ro-zone">–</span>
</div>

<div class="sect-label">morphology <button class="reset-btn" id="btn-conv" title="run the same interval of model time at dt and at dt/2 and report how far the answer moves">conv</button> <button class="reset-btn" id="reset-morph">clear</button></div>
<div class="ctrl-row"><label>model rate <span class="val" id="mrate-val">2.0</span> d/s</label><input type="range" id="m-rate" min="0.1" max="30" value="2" step="0.1"></div>
<div class="ctrl-row"><label>dune <span class="val" id="dune-val">10</span> m&sup3;/m/yr</label><input type="range" id="m-dune" min="0" max="30" value="10" step="1"></div>
<div class="ctrl-row"><label>longshore <span class="val" id="ls-val">0.0064</span></label><input type="range" id="m-long" min="0" max="0.06" value="0.0064" step="0.0002"></div>
<div id="morph-readout" style="font-size:9px;color:rgba(255,190,120,0.6);line-height:1.5;margin:4px 0 3px 0;font-variant-numeric:tabular-nums;">
  erosion <span id="ro-er">0.00</span> m &nbsp; accretion <span id="ro-ac">0.00</span> m<br>
  storm <span id="ro-storm">0.00</span> &nbsp; breakpoint <span id="ro-bar">–</span> m<br>
  Q peak <span id="ro-qpk">–</span> m&sup3;/s &nbsp; net <span id="ro-qnet">–</span> m&sup3;/s<br>
  <span id="ro-ls">–</span><br>
  <span id="ro-conv">–</span>
</div>
<div class="sect-label">physics <button class="reset-btn" id="reset-physics">reset</button></div>
<div class="ctrl-row"><label>settle thresh <span class="val" id="settle-thresh-val">0.20</span></label><input type="range" id="settle-thresh" min="0.05" max="0.8" value="0.20" step="0.01"></div>
<div class="ctrl-row"><label>settle prob <span class="val" id="settle-prob-val">0.012</span></label><input type="range" id="settle-prob" min="0.002" max="0.08" value="0.012" step="0.001"></div>
<div class="ctrl-row"><label>erode thresh <span class="val" id="erosion-thresh-val">1.00</span></label><input type="range" id="erosion-thresh" min="0.2" max="3.0" value="1.0" step="0.01"></div>
<div class="ctrl-row"><label>erode prob <span class="val" id="erosion-prob-val">0.02</span></label><input type="range" id="erosion-prob" min="0.005" max="0.1" value="0.02" step="0.005"></div>
<div class="sect-label">object material</div>
<div class="ctrl-row"><label>made of</label><select id="ob-material" disabled title="What the selected object is made of" style="flex:1;min-width:0;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);border-radius:2px;color:rgba(255,255,255,0.8);font:inherit;padding:2px 3px"><option value="rock">rock or concrete</option><option value="sand">sand</option><option value="soft">soft fill or mud</option></select></div>
<div class="ctrl-row"><label>grain (mm)</label><input type="number" id="ob-grain" disabled min="0.05" max="2" step="0.01" title="The grain size of the selected zone. It sets the profile the ground inside the outline rests on. Clear the box to go back to the beach's sand, or to silt for soft ground." style="width:56px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);border-radius:2px;color:rgba(255,255,255,0.8);font:inherit;padding:2px 3px"></div>
<div id="ob-material-note" style="font-size:9px;color:rgba(255,255,255,0.45);line-height:1.5;margin:2px 0 4px">Select an object to say what it is made of.</div>
<div class="sect-label">site <button class="reset-btn" id="surf-remove" style="display:none">remove</button></div>
<div class="ctrl-toggles"><button id="surf-import" title="A surface modelled in Rhino or Blender, as an OBJ file in metres">import surface (.obj)</button><input type="file" id="surf-file" accept=".obj" style="display:none"></div>
<div id="surf-panel" style="display:none">
<div class="ctrl-toggles" style="margin:4px 0"><button id="surf-place">place window</button><button id="surf-apply" class="tg-on">run on it</button></div>
<div class="ctrl-row"><label>site length (m)</label><input type="number" id="surf-length" min="8" step="1" style="flex:1;min-width:0;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);border-radius:2px;color:rgba(255,200,100,0.8);font:9px 'Courier New',monospace;padding:2px 4px"></div>
<div class="ctrl-row"><label>still water at (m)</label><input type="number" id="surf-level" step="0.05" style="flex:1;min-width:0;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);border-radius:2px;color:rgba(255,200,100,0.8);font:9px 'Courier New',monospace;padding:2px 4px"></div>
<div id="surf-note" style="font-size:9px;color:rgba(255,255,255,0.45);line-height:1.5;margin:4px 0 2px"></div>
</div>
`,
    toggles: `<button id="toggle-waves" class="tg-on">waves</button><button id="toggle-diagram" class="tg-off">diagram</button><button id="toggle-smooth" class="tg-on">smooth</button>`,
    wire() {
      // ---- Coastal conditions
      const CP = {
        hs: 'c-hs', tp: 'c-tp', dir: 'c-dir', spread: 'c-spread',
        wl: 'c-wl', slr: 'c-slr', d50: 'c-d50', slope: 'c-slope',
      };
      function readCoastal() {
        const g = id => parseFloat(document.getElementById(id).value);
        conditions.Hs        = g(CP.hs);
        conditions.Tp        = g(CP.tp);
        conditions.dirDeg    = g(CP.dir);
        conditions.spreadDeg = g(CP.spread);
        conditions.slr       = g(CP.slr);   // mean sea level: the beach hangs from it (shoreRefAt)
        conditions.waterLevel = g(CP.wl) + conditions.slr;
        conditions.d50       = g(CP.d50);
        // Before the run has started (a page load restoring its scene, or setting up) the beach
        // is built for the grain size; once it runs, clear does that.
        if (modelYears === 0) bedSeedD50 = conditions.d50;
        conditions.slope     = g(CP.slope);
        document.getElementById('c-hs-val').textContent    = conditions.Hs.toFixed(2);
        document.getElementById('c-tp-val').textContent    = conditions.Tp.toFixed(1);
        document.getElementById('c-dir-val').textContent   = conditions.dirDeg.toFixed(0);
        document.getElementById('c-spread-val').textContent= conditions.spreadDeg.toFixed(0);
        document.getElementById('c-wl-val').textContent    = g(CP.wl).toFixed(2);
        document.getElementById('c-slr-val').textContent   = g(CP.slr).toFixed(2);
        document.getElementById('c-d50-val').textContent   = conditions.d50.toFixed(2);
        document.getElementById('c-slope-val').textContent = conditions.slope.toFixed(3);
      }
      function writeCoastal(c) {
        document.getElementById('c-hs').value    = c.Hs;
        document.getElementById('c-tp').value    = c.Tp;
        document.getElementById('c-dir').value   = c.dirDeg;
        document.getElementById('c-spread').value= c.spreadDeg;
        document.getElementById('c-wl').value    = c.waterLevel;
        document.getElementById('c-slr').value   = c.slr || 0;
        document.getElementById('c-d50').value   = c.d50;
        document.getElementById('c-slope').value = c.slope;
        readCoastal();
      }
      const PRESETS = {
        calm:     { Hs: 0.6, Tp: 6.0, dirDeg: 8,  spreadDeg: 12, waterLevel: 0.2, slr: 0, d50: 0.30, slope: 0.020 },
        storm:    { Hs: 3.4, Tp: 12.0, dirDeg: -28, spreadDeg: 18, waterLevel: 0.8, slr: 0, d50: 0.30, slope: 0.020 },
        recovery: { Hs: 0.9, Tp: 9.0, dirDeg: 4,  spreadDeg: 20, waterLevel: 0.3, slr: 0, d50: 0.30, slope: 0.020 },
        slr:      { Hs: 0.6, Tp: 6.0, dirDeg: 8,  spreadDeg: 12, waterLevel: 0.2, slr: 0.9, d50: 0.30, slope: 0.020 },
      };
      ['c-hs','c-tp','c-dir','c-spread','c-wl','c-slr','c-d50','c-slope'].forEach(id => {
        document.getElementById(id).addEventListener('input', function() {
          document.getElementById('coastal-preset').value = 'custom';
          readCoastal();
        });
      });
      document.getElementById('coastal-preset').addEventListener('change', function() {
        const p = PRESETS[this.value];
        if (p) writeCoastal(p);
      });
      document.getElementById('reset-coastal').addEventListener('click', function() {
        document.getElementById('coastal-preset').value = 'custom';
        writeCoastal({ Hs: 1.2, Tp: 8.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0, slr: 0, d50: 0.30, slope: 0.020 });
      });
      readCoastal();

      // ---- Morphology
      document.getElementById('m-rate').addEventListener('input', function(){
        modelDaysPerSec = parseFloat(this.value);
        document.getElementById('mrate-val').textContent = modelDaysPerSec.toFixed(1);
      });
      document.getElementById('m-dune').addEventListener('input', function(){
        duneRate = parseFloat(this.value);
        document.getElementById('dune-val').textContent = duneRate.toFixed(0);
      });
      document.getElementById('m-long').addEventListener('input', function(){
        longshoreGain = parseFloat(this.value);
        document.getElementById('ls-val').textContent = longshoreGain.toFixed(4);
      });
      document.getElementById('reset-morph').addEventListener('click', function(){ resetMorphology(); });
      {
        const bconv = document.getElementById('btn-conv');
        if (bconv) bconv.addEventListener('click', function () {
          bconv.blur();                       // keep Space and the other keys working
          const dt = lastDtModel > 0 ? lastDtModel : (16.7 / 1000) * modelDaysPerSec * 86400;
          const res = convergenceProbe(dt, 12);   // 12 frames, waves and all: about two seconds
          bconv.textContent = res ? 'conv' : 'off';
        });
      }

      // Physics sliders
      document.getElementById('settle-thresh').addEventListener('input', function(){settleThresh=parseFloat(this.value);document.getElementById('settle-thresh-val').textContent=settleThresh.toFixed(2);});
      document.getElementById('settle-prob').addEventListener('input', function(){settleProb=parseFloat(this.value);document.getElementById('settle-prob-val').textContent=settleProb.toFixed(3);});
      document.getElementById('erosion-thresh').addEventListener('input', function(){erosionThresh=parseFloat(this.value);document.getElementById('erosion-thresh-val').textContent=erosionThresh.toFixed(2);});
      document.getElementById('erosion-prob').addEventListener('input', function(){erosionProb=parseFloat(this.value);document.getElementById('erosion-prob-val').textContent=erosionProb.toFixed(3);});

      {
        const el = (id) => document.getElementById(id), on = (id, ev, fn) => { const e = el(id); if (e) e.addEventListener(ev, fn); };
        const num = (id) => { const e = el(id), v = e ? parseFloat(e.value) : NaN; return isFinite(v) ? v : null; };
        on('surf-import', 'click', function () { this.blur(); const f = el('surf-file'); if (f) { f.value = ''; f.click(); } });
        on('surf-file', 'change', function () {
          const file = this.files && this.files[0]; if (!file) return;
          surfNote('reading ' + file.name + ' ...');
          surfReadFile(file, (err, m) => {
            if (err) { surfNote('That file could not be read: ' + err.message); return; }
            try { if (surfUse(m, file.name)) surfNote(`${m.counts.triangles.toLocaleString()} triangles, read as ${m.up.toUpperCase()}-up. Turn the window so the sea is at its blue edge, set where still water stands, then run on it.`); }
            catch (e) { surfNote('That file could not be read: ' + e.message); }
          });
        });
        on('surf-place', 'click', function () { this.blur(); surfPlace(!surfUI.placing); });
        on('surf-apply', 'click', function () { this.blur(); surfApply(); });
        on('surf-remove', 'click', function () { this.blur(); siteRemove(); });
        on('ob-material', 'change', function () { this.blur(); setObMaterial(obstacles[selectedIdx], this.value); });
        on('ob-grain', 'change', function () { this.blur(); setObGrain(obstacles[selectedIdx], parseFloat(this.value)); });
        on('surf-length', 'change', () => { const v = num('surf-length'); if (v && surfUI.win) { surfSetLength(Math.max(8, v)); siteSyncControls(); } });
        on('surf-level', 'change', () => { const v = num('surf-level'); if (v !== null) { surfUI.level = v; siteSeaChanged(); } });
      }
      document.getElementById('toggle-waves').addEventListener('click', function () { showWaves = !showWaves; coastUpdateToggles(); });
      document.getElementById('toggle-diagram').addEventListener('click', function () { showDiagram = !showDiagram; coastUpdateToggles(); });
      document.getElementById('toggle-smooth').addEventListener('click', function () { smoothWash = !smoothWash; updateBedBuffer(); coastUpdateToggles(); });
      coastUpdateToggles();

      document.getElementById('reset-physics').addEventListener('click',function(){
        settleThresh=0.20;erosionThresh=1.0;settleProb=0.012;erosionProb=0.02;
        document.getElementById('settle-thresh').value=0.20;document.getElementById('settle-thresh-val').textContent='0.20';
        document.getElementById('settle-prob').value=0.012;document.getElementById('settle-prob-val').textContent='0.012';
        document.getElementById('erosion-thresh').value=1.0;document.getElementById('erosion-thresh-val').textContent='1.00';
        document.getElementById('erosion-prob').value=0.02;document.getElementById('erosion-prob-val').textContent='0.02';
      });
    },
  },
  help: '4 nourish',
  tools: [{ type: 'nourish', title: 'nourishment, sand placed on the beach: click, or drag to size it (4)', label: 'nourishment',
            icon: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 15.5 C5.5 15.5 7 9.5 10 9.5 S14.5 15.5 17.5 15.5 Z"/><circle cx="7" cy="5" r="0.6"/><circle cx="10" cy="3.6" r="0.6"/><circle cx="13" cy="5" r="0.6"/><circle cx="10" cy="6.6" r="0.6"/></svg>' }],
  drawUnderlay: drawWaveCrests,
  drawOverlay() { if (surfUI.placing && surfUI.ov) { surfDrawPlacing(); return; } drawMaterialZones(); if (showDiagram) drawWaveDiagram(); },   // over the particles, so the trails do not hide it
  updateToggles: coastUpdateToggles,
  // Both toggles are saved with the scene, so the page opens the way it was left.
  viewState() { const o = { waves: showWaves, diagram: showDiagram, smooth: smoothWash }, t = siteState(); if (t) o.site = t; return o; },
  applyViewState(v) {
    if (typeof v.waves === 'boolean') showWaves = v.waves;
    if (typeof v.diagram === 'boolean') showDiagram = v.diagram;
    if (typeof v.smooth === 'boolean') smoothWash = v.smooth;
    if (v.site) siteRestore(v.site); else if (coastTerrain) siteRemove();
    coastUpdateToggles();
  },
  render: { slowColor: '#ff44aa', fastColor: '#ddeeff', flowOpacity: 140 },

  // The timeline runs on model years.
  clock() { return modelYears; },
  formatDuration(t) { return (t >= 1 ? Math.round(t) + ' yr' : Math.round(t * 12) + ' mo'); },
  timeline: { duration: 20, objectDuration: 5, min: 5, max: 100, step: 5 },

  // A nourishment is sand placed on the bed: the waves pass over it and it feeds the profile.
  // A structure is solid while its crest stands above the water (see structBlock()).
  isSolid(ob) { return obMaterial(ob) === 'rock' && obTop(ob) > conditions.waterLevel; },
  objectHeight: {
    default: STRUCT_TOP_M, min: -3, max: 5, step: 0.1,
    applies: (ob) => obMaterial(ob) === 'rock',          // a zone of sand or soft ground has no crest
    label: (t) => Math.abs(t) < 0.05 ? 'crest at datum' : `crest ${Math.abs(t).toFixed(1)} m ${t > 0 ? 'above' : 'below'} datum`,
    note: (t) => t > conditions.waterLevel ? 'Above the water now. It holds back the waves and the sand along the shore.'
      : `The water stands at ${conditions.waterLevel.toFixed(1)} m now, over the crest. Waves pass over it and part of the sand gets across.`,
  },
  // A row of copies runs along the shore, and its spacing is told in metres.
  rowDirection: 90,
  metresPerPx() { return { x: REACH_CROSSSHORE / Math.max(width, 1), y: REACH_ALONGSHORE / Math.max(height, 1) }; },
  makeObstacle(type, x, y, rot) {
    if (type !== 'nourish') return null;
    return { type: 'rect', kind: 'nourish', x, y, w: ghostSize, h: ghostSize * 0.6,
             rotation: 0, clips: [{ start: timelineLoopTime(), dur: DEFAULT_OBJ_DUR }] };
  },
  // What the coast does with the shared surface tool (surface_ui.js): the sea is at the window's left edge.
  surface: { hint: 'the sea is at the blue edge, the land at the far one', syncControls() { siteSyncControls(); } },
  pointer(phase, x, y) { return surfUI.placing ? surfPointer(phase, x, y) : false; },
  key(k) {
    if (surfUI.placing && k === 'Enter') { surfApply(); return true; }
    if (k === '4') { setGhostType('nourish'); return true; }
    return false;
  },
  sceneReady() {
  // Default obstacles: spread across the loop so the timeline is meaningful out of
  // the box; drag/resize them on the timeline bar to re-choreograph.
  obstacles[0].clips = [{ start: 0, dur: timelineDuration / 3 }];
  obstacles[1].clips = [{ start: timelineDuration / 3, dur: timelineDuration / 3 }];
  obstacles[2].clips = [{ start: 2 * timelineDuration / 3, dur: timelineDuration / 3 }];
  },

  spinUp() {
  for (let k=0; k<80; k++) { simTime+=DT; buildSolidMask(); waveFieldStep(); }
  },
  step: coastalStep,
  hud() { coastalHud(); siteHud(); matHud(); },

  rules: {
    get settleThresh() { return settleThresh; },
    get settleProb() { return settleProb; },
    get erosionThresh() { return erosionThresh; },
    get erosionProb() { return erosionProb; },
    minTravelX: MIN_TRAVEL_X, minAge: MIN_PARTICLE_AGE, maxAge: MAX_PARTICLE_AGE,
    bedSettleOnBed: 1,
    // A grain puts down the sand it took up (see spawnGrain).
    depositAmount(p) { return p && p.load != null ? p.load : grainLoad(); },
    // Sediment slides on the dry beach only, and gently: under water the waves move it.
    slope(p, gradX, gradY, bedHere) {
      if (bedHere > 0) {
        p.vy += gradY * cellH * 0.15;
        p.vx += gradX * cellW * 0.05;
      }
    },
    // Grains settle in the water only. They used to settle five times as readily on high
    // ground, and stranded grains stopped dead on the dry beach (no flow there) and settled
    // into a ridge along the waterline that the waves could not reach to cut back.
    bedSettleChance(bedHere, settleProb, p) { return grainWet(p) ? settleProb : 0; },
    settleBoost(bedHere, p) { return grainWet(p) ? 1.0 : 0; },
  },
  spawnParticle, respawnParticle,
  particleLost: grainLost,
  // R clears the deposits; the sand the grains took up goes with them.
  // R restarts the run: the model year and the timeline go back to the start too.
  restart() { if (pickGrid) pickGrid.fill(0); modelYears = 0; },
});
