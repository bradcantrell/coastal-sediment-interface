// Headless harness for the coastal MODEL (model.js) and its site (site.js).
// The shared interface has its own harness, dev/interface_harness.js; run both.
// Takes index.html, extracts the inline script, appends model.js and site.js as the page
// loads them, mocks p5 + the DOM, then:
//   1. seeds the mock controls from the real markup's value="" defaults
//   2. runs setup() and 30 draw() frames
//   3. asserts the wave field is live and the physics responds to its controls
//
//   node dev/headless_harness.js index.html

const fs = require("fs");
const path = require("path");

const HTML = process.argv[2] || "index.html";
const html = fs.readFileSync(HTML, "utf8");

// The page is three files: index.html (the shared interface), then model.js (the coastal
// model), then site.js (the XBeach export), loaded in that order into one scope. This loads
// them the same way, and reads control defaults from all three, because the model's and the
// site's controls are markup inside their own files.
const PAGE_DIR = require("path").dirname(require("path").resolve(HTML));
const sibling = (name) => {
  const file = require("path").join(PAGE_DIR, name);
  if (!html.includes('<script src="' + name + '"></script>')) return "";
  if (!fs.existsSync(file)) { console.error("FAIL: the page loads " + name + " but there is none next to it"); process.exit(1); }
  return fs.readFileSync(file, "utf8");
};
const modelSrc = sibling("surface_ui.js") + "\n;" + sibling("model.js");   // the shared surface tool loads before the model
const siteSrc = sibling("site.js");
const markup = html + "\n" + modelSrc + "\n" + siteSrc;

// ---------------------------------------------------------------- defaults from the markup
const DEFAULTS = {};
for (const m of markup.matchAll(/id="([^"]+)"[^>]*?value="([^"]*)"/g)) DEFAULTS[m[1]] = m[2];
// select elements carry no value=; take the first option
for (const m of markup.matchAll(/<select[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
  const opt = m[2].match(/value="([^"]*)"/);
  if (opt && !(m[1] in DEFAULTS)) DEFAULTS[m[1]] = opt[1];
}

// ---------------------------------------------------------------- p5 / DOM mocks
const noop = () => {};
const ctx = () => ({
  remove: noop,                 // p5.Graphics.remove(), called when a buffer is rebuilt
  background: noop, clear: noop, fill: noop, stroke: noop, noStroke: noop, noFill: noop,
  rect: noop, ellipse: noop, line: noop, circle: noop, text: noop, textSize: noop,
  textAlign: noop, push: noop, pop: noop, translate: noop, rotate: noop, scale: noop,
  image: noop, beginShape: noop, endShape: noop, vertex: noop, strokeWeight: noop,
  point: noop, quad: noop, triangle: noop, arc: noop, curve: noop, bezier: noop,
  curveVertex: noop, bezierVertex: noop, curveTightness: noop, endContour: noop,
  rectMode: noop, ellipseMode: noop, imageMode: noop, angleMode: noop,
  strokeCap: noop, strokeJoin: noop, blendMode: noop, tint: noop, noTint: noop,
  textLeading: noop, textStyle: noop, textWrap: noop,
  rotateX: noop, rotateY: noop, rotateZ: noop, applyMatrix: noop, resetMatrix: noop,
  shearX: noop, shearY: noop, erase: noop, noErase: noop,
  save: noop, restore: noop, createImageData: () => ({ data: new Uint8ClampedArray(4) }),
  getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }),
  putImageData: noop, drawImage: noop,
  clearRect: noop, fillRect: noop, strokeRect: noop, beginPath: noop, closePath: noop,
  moveTo: noop, lineTo: noop, arc2: noop, quadraticCurveTo: noop,
  setTransform: noop, resetTransform: noop, transform: noop, clip: noop,
  fillText: noop, strokeText: noop, measureText: () => ({ width: 10 }),
  createLinearGradient: () => ({ addColorStop: noop }),
  createRadialGradient: () => ({ addColorStop: noop }),
  createPattern: () => ({}), isPointInPath: () => false,
  fillStyle: "#000", strokeStyle: "#000", lineWidth: 1, font: "10px sans-serif",
  globalAlpha: 1, lineCap: "butt", lineJoin: "miter", globalCompositeOperation: "source-over",
  canvas: { width: 1200, height: 800 },
});

const els = new Map();
function el(id) {
  if (els.has(id)) return els.get(id);
  const e = {
    id, textContent: "", innerHTML: "", checked: false,
    value: id in DEFAULTS ? DEFAULTS[id] : "0",
    width: 200, height: 120, style: {}, dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    addEventListener: noop, removeEventListener: noop, appendChild: noop, removeChild: noop,
    getContext: () => ctx(), setAttribute: noop, getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 120 }),
    querySelector: () => el(id + "-child"), querySelectorAll: () => [],
    focus: noop, blur: noop, scrollTo: noop,
  };
  els.set(id, e);
  return e;
}

global.window = {
  addEventListener: noop, removeEventListener: noop,
  innerWidth: 1200, innerHeight: 800, devicePixelRatio: 1,
  location: { href: "http://localhost/", search: "" },
  requestAnimationFrame: noop, localStorage: { getItem: () => null, setItem: noop },
};
global.document = {
  getElementById: el, createElement: () => el("created"),
  addEventListener: noop, removeEventListener: noop,
  body: el("body"), documentElement: el("html"),
  querySelector: () => el("q"), querySelectorAll: () => [],
};
global.navigator = { userAgent: "node", language: "en" };


// ============================================================ software rasterizer (PRECISION=1)
function makeRaster(w, h) {
  const buf = new Float32Array(w * h * 4);          // RGBA, 0..255, source-over composited
  let fillCol = [0, 0, 0, 255], strokeCol = [0, 0, 0, 255];
  let doFill = true, doStroke = true;

  const norm = (a) => {
    if (a.length === 1) return [a[0], a[0], a[0], 255];
    if (a.length === 2) return [a[0], a[0], a[0], a[1]];
    if (a.length === 3) return [a[0], a[1], a[2], 255];
    return [a[0], a[1], a[2], a[3]];
  };

  const px = (x, y, c) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = ((y | 0) * w + (x | 0)) * 4;
    const a = c[3] / 255;
    if (a <= 0) return;
    buf[i]     = buf[i]     * (1 - a) + c[0] * a;
    buf[i + 1] = buf[i + 1] * (1 - a) + c[1] * a;
    buf[i + 2] = buf[i + 2] * (1 - a) + c[2] * a;
    buf[i + 3] = Math.min(255, buf[i + 3] + c[3]);
  };

  const g = {
    width: w, height: h, _buf: buf, remove: noop,
    clear() { buf.fill(0); },
    background(...a) { const c = norm(a); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px(x, y, c); },
    fill(...a) { fillCol = norm(a); doFill = true; },
    noFill() { doFill = false; },
    stroke(...a) { strokeCol = norm(a); doStroke = true; },
    noStroke() { doStroke = false; },
    strokeWeight() {},
    rect(x, y, ww, hh) {
      if (!doFill) return;
      const x0 = Math.round(x), y0 = Math.round(y);
      const x1 = Math.round(x + ww), y1 = Math.round(y + hh);
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) px(xx, yy, fillCol);
    },
    point(x, y) { if (doStroke) px(Math.round(x), Math.round(y), strokeCol); },
    ellipse(x, y, d) { if (doFill) px(Math.round(x), Math.round(y), fillCol); },
    line(x1, y1, x2, y2) { if (doStroke) { px(x1, y1, strokeCol); px(x2, y2, strokeCol); } },
    push() {}, pop() {}, translate() {}, rotate() {}, scale() {},
    image() {}, text() {}, textAlign() {}, textSize() {}, triangle() {}, quad() {},
    beginShape() {}, endShape() {}, vertex() {}, bezier() {}, arc() {}, curve() {},
    loadPixels() {}, updatePixels() {},
  };
  return g;
}

globalThis.__rasters = [];

let W = 1200, H = 800;
Object.defineProperty(global, "windowWidth",  { get: () => W, set: v => W = v });
Object.defineProperty(global, "windowHeight", { get: () => H, set: v => H = v });
Object.defineProperty(global, "width",        { get: () => W, set: v => W = v });
Object.defineProperty(global, "height",       { get: () => H, set: v => H = v });

Object.assign(global, {
  PI: Math.PI, TWO_PI: Math.PI * 2, HALF_PI: Math.PI / 2,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, atan2: Math.atan2, asin: Math.asin,
  sqrt: Math.sqrt, pow: Math.pow, abs: Math.abs, floor: Math.floor, ceil: Math.ceil,
  round: Math.round, min: Math.min, max: Math.max, exp: Math.exp, log: Math.log,
  dist: (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1),
  radians: d => d * Math.PI / 180, degrees: r => r * 180 / Math.PI,
  constrain: (v, a, b) => Math.min(Math.max(v, a), b),
  lerp: (a, b, t) => a + (b - a) * t,
  map: (v, a, b, c, d) => c + ((v - a) / ((b - a) || 1)) * (d - c),
  // Under PRECISION the RNG must be seeded: particle deposition is random, and an unstable
  // bed makes a rendering comparison measure noise instead of the code change.
  random: (() => {
    let seed = 12345;
    const rnd = () => {
      if (process.env.PRECISION || process.env.SCORE) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
      return Math.random();
    };
    return (a, b) => (a === undefined ? rnd() : (b === undefined ? rnd() * a : a + rnd() * (b - a)));
  })(),
  noise: () => 0.5, noiseDetail: noop, randomSeed: noop, frameRate: noop,
  keyIsDown: () => false, key: "", keyCode: 0, mouseIsPressed: false, mouseX: 0, mouseY: 0,
  mouseButton: "left", touches: [], cursor: noop, noCursor: noop,
  mag: (x, y) => Math.hypot(x, y), sq: x => x * x, sign: Math.sign,
  norm: (v, a, b) => (v - a) / ((b - a) || 1), fract: x => x - Math.floor(x),
  int: v => Math.trunc(v), float: v => parseFloat(v),
  red: () => 0, green: () => 0, blue: () => 0, alpha: () => 255,
  color: () => ({ levels: [0, 0, 0, 255] }), lerpColor: () => ({ levels: [0, 0, 0, 255] }),
  // p5 drawing API, at global scope (the app calls these bare, not on a context)
  createCanvas: () => ({ parent: noop, style: {}, elt: el("canvas"), id: () => "c" }),
  pixelDensity: noop, background: noop, noFill: noop, textFont: noop,
  textWidth: () => 10,
  createGraphics: (w, h) => {
    if (process.env.PRECISION) {
      const g = makeRaster(w || W, h || H);
      globalThis.__rasters.push(g);
      return g;
    }
    return Object.assign(ctx(), { width: W, height: H });
  },
  loadImage: noop, redraw: noop, frameCount: 0, noLoop: noop, loop: noop,
  resizeCanvas: (w, h) => { W = w; H = h; },
  clear: noop, fill: noop, stroke: noop, noStroke: noop, strokeWeight: noop,
  rect: noop, ellipse: noop, line: noop, circle: noop, point: noop, quad: noop,
  triangle: noop, arc: noop, curve: noop, bezier: noop, image: noop,
  text: noop, textSize: noop, textAlign: noop, textLeading: noop, textStyle: noop,
  push: noop, pop: noop, translate: noop, rotate: noop, scale: noop,
  // drawGhost() styles the 2D context directly for shadow effects; the mock needs one.
  // drawGhost() and friends drive the 2D context directly. A Proxy no-ops any method and
  // stores any property, so the mock does not need to enumerate the canvas API.
  drawingContext: new Proxy({ shadowBlur: 0, shadowColor: "", globalAlpha: 1,
                              globalCompositeOperation: "source-over",
                              canvas: { width: 1200, height: 800 } }, {
    get: (t, k) => (k in t ? t[k] : () => {}),
    set: (t, k, v) => { t[k] = v; return true; },
  }),
  beginShape: noop, endShape: noop, vertex: noop, curveVertex: noop, bezierVertex: noop,
  curveTightness: noop, endContour: noop, rectMode: noop, ellipseMode: noop,
  imageMode: noop, angleMode: noop, strokeCap: noop, strokeJoin: noop, blendMode: noop,
  tint: noop, noTint: noop, applyMatrix: noop, resetMatrix: noop, shearX: noop, shearY: noop,
  erase: noop, noErase: noop, rotateX: noop, rotateY: noop, rotateZ: noop,
  CENTER: "center", LEFT: "left", RIGHT: "right", TOP: "top", BOTTOM: "bottom",
  BASELINE: "alphabetic", CORNER: "corner", CORNERS: "corners", RADIUS: "radius",
  CLOSE: "close", OPEN: "open", CHORD: "chord", PIE: "pie", PROJECT: "square",
  ROUND: "round", SQUARE: "butt", MITER: "miter", BEVEL: "bevel", RGB: "rgb", HSB: "hsb",
  HSL: "hsl", ADD: "lighter", MULTIPLY: "multiply", SCREEN: "screen", OVERLAY: "overlay",
  REPLACE: "source-over", DIFFERENCE: "difference", EXCLUSION: "exclusion",
  UP_ARROW: 38, DOWN_ARROW: 40, LEFT_ARROW: 37, RIGHT_ARROW: 39,
  ENTER: 13, RETURN: 13, ESCAPE: 27, BACKSPACE: 8, DELETE: 46, TAB: 9, SHIFT: 16,
  CONTROL: 17, ALT: 18, OPTION: 18, SPACE: 32,
});
global.p5 = { disableFriendlyErrors: true, prototype: {}, Vector: function () {} };

// ---------------------------------------------------------------- load the app
const m = html.match(/<script>\s*\n([\s\S]*?)\n<\/script>/);
if (!m) { console.error("FAIL: no inline <script> found"); process.exit(1); }
const src = m[1] + "\n;" + modelSrc + "\n;" + siteSrc;

try {
  new Function(src + `
;globalThis.__app = {
  setup: typeof setup==='function'?setup:null,
  draw: typeof draw==='function'?draw:null,
  waveFieldStep: typeof waveFieldStep==='function'?waveFieldStep:null,
  run: (code) => eval(code),
  computeBarDist: typeof computeBarDistance==='function'?computeBarDistance:null,
  getState: () => ({
    comps: typeof waveComponents!=='undefined' ? waveComponents : null,
    cond: typeof conditions!=='undefined' ? conditions : null,
    runup: typeof runupR2!=='undefined' ? runupR2 : null,
    xi: typeof iribarren!=='undefined' ? iribarren : null,
    breakHb: typeof breakHb!=='undefined' ? breakHb : null,
    breakDepth: typeof breakDepth!=='undefined' ? breakDepth : null,
    H: typeof waveH!=='undefined' ? waveH : null,
    D: typeof waveDepth!=='undefined' ? waveDepth : null,
    U: typeof u!=='undefined' ? u : null,
    P: typeof particles!=='undefined' ? particles : null,
    depo: typeof depoGrid!=='undefined' ? depoGrid : null,
    pick: typeof pickGrid!=='undefined' ? pickGrid : null,
    qPeak: typeof qPeak!=='undefined' ? qPeak : null,
    qMean: typeof qMean!=='undefined' ? qMean : null,
    qLong: typeof qLong!=='undefined' ? qLong : null,
    longGrid: typeof longGrid!=='undefined' ? longGrid : null,
    modelYears: typeof modelYears!=='undefined' ? modelYears : null,
    solid: typeof solid!=='undefined' ? solid : null,
    loopTime: typeof timelineLoopTime==='function' ? timelineLoopTime() : null,
    activeCount: typeof obstacles!=='undefined'
      ? obstacles.filter(o => isObstacleActive(o)).length : null,

    morph: typeof morphGrid!=='undefined' ? morphGrid : null,
    gw: typeof GW!=='undefined' ? GW : null,
    gh: typeof GH!=='undefined' ? GH : null,
    storm: typeof stormNow!=='undefined' ? stormNow : null,
    bar: typeof barDistanceM!=='undefined' ? barDistanceM : null,
  }),
  bedZ: typeof bedZ==='function' ? bedZ : null,
  bedZ0: typeof bedZ0==='function' ? bedZ0 : null,
  morphZFn: typeof morphZ==='function' ? morphZ : null,
  eq: typeof equilibriumZ==='function' ? equilibriumZ : null,
  deanA: typeof deanA==='function' ? deanA : null,
  morphStep: typeof morphologyStep==='function' ? morphologyStep : null,
  convergenceProbe: typeof convergenceProbe==='function' ? convergenceProbe : null,
  convVerdict: typeof convVerdict==='function' ? convVerdict : null,
  computeLongshore: typeof computeLongshore==='function' ? computeLongshore : null,
  applyLongshore: typeof applyLongshore==='function' ? applyLongshore : null,
  applyNourishment: typeof applyNourishment==='function' ? applyNourishment : null,
  buildXBeach: typeof buildXBeach==='function' ? buildXBeach : null,
  zipStore: typeof zipStore==='function' ? zipStore : null,
  dirToNautical: typeof dirToNautical==='function' ? dirToNautical : null,
  spreadToS: typeof spreadToS==='function' ? spreadToS : null,
  xbBedAt: typeof xbBedAt==='function' ? xbBedAt : null,
  cond: typeof conditions!=='undefined' ? conditions : null,
  setYear: (y) => { if (typeof modelYears === 'number') modelYears = y; },
  longshoreStats: typeof longshoreStats==='function' ? longshoreStats : null,
  longZFn: typeof longZ==='function' ? longZ : null,
  buildSolid: typeof buildSolidMask==='function' ? buildSolidMask : null,
  obstacles: typeof obstacles!=='undefined' ? obstacles : null,
  updateParticles: typeof updateParticles==='function' ? updateParticles : null,
  tick: (dt) => { if (typeof simTime === 'number') simTime += dt; },
  // rendering/draw internals, for the frame profile
  rDrawFlow: typeof drawFlowField==='function'?drawFlowField:null,
  rSpot: typeof drawSpotElevations==='function'?drawSpotElevations:null,
  rParticles: typeof drawParticles==='function'?drawParticles:null,
  rObstacles: typeof drawObstacles==='function'?drawObstacles:null,
  rBedProfile: typeof drawBedProfile==='function'?drawBedProfile:null,
  rGhost: typeof drawGhost==='function'?drawGhost:null,
  rTimeline: typeof drawTimeline==='function'?drawTimeline:null,
  rDeposition: typeof drawDeposition==='function'?drawDeposition:null,
  rParticlesToBuffer: typeof drawParticlesToBuffer==='function'?drawParticlesToBuffer:null,
  rUpdateBedBuffer: typeof updateBedBuffer==='function'?updateBedBuffer:null,
  rRedrawDepo: typeof redrawDepoBuffer==='function'?redrawDepoBuffer:null,
  rApplyLong: typeof applyLongshore==='function'?applyLongshore:null,
  rApplyNourish: typeof applyNourishment==='function'?applyNourishment:null,
  rBarDist: typeof computeBarDistance==='function'?computeBarDistance:null,
  bedSurfaceRef: () => (typeof bedSurface !== 'undefined' ? bedSurface : null),
  // grid probes for the precision scorer
  gridDims: () => ({ NX, NY, GW, GH }),
  groupVel: (T, h) => groupVelocity(T, h),
  waveAt: (i, j) => ({ H: waveH[IX(i, j)], depth: waveDepth[IX(i, j)],
                       breaking: waveBreaking[IX(i, j)] ? 1 : 0 }),
  bedAtIJ: (i, j) => bedZ(i * cellW, j * cellH) * M_PER_BED_UNIT,
  setPaused: (v) => { if (typeof paused !== 'undefined') paused = v; },
  isPaused: () => (typeof paused !== 'undefined' ? paused : null),
  setPaused: (v) => { if (typeof paused !== 'undefined') paused = v; },
  resetMorph: typeof resetMorphology==='function' ? resetMorphology : null,
  shorelineYPx: typeof shorelineXPx==='function' ? shorelineXPx : null,
  shoreRef: typeof shoreRefAt==='function' ? shoreRefAt : null,
  // The long-profile strip mapping. Exposed so the harness can assert that a drawn transect
  // can reach below still water, which is the difference between a sea and a dry slope.
  // The interface's one mapping between elevation and the transect chart.
  bedStripZ: typeof bedChartZOf==='function' ? bedChartZOf : null,
  bedStripY: typeof bedChartYOf==='function' ? bedChartYOf : null,
  initParticles: typeof initParticles === 'function' ? initParticles : null,
  barDistM: () => (typeof barDistanceM !== 'undefined' ? barDistanceM : null),
  setDuneRate: (v) => { duneRate = v; },
  getDuneRate: () => duneRate,
  deposited: () => (typeof deposited !== 'undefined' ? deposited : null),
  setBedMode: (v) => { if (typeof bedMode !== 'undefined') bedMode = v; },
  toggleBedMode: typeof toggleBedMode === 'function' ? toggleBedMode : null,
  isPaused: () => (typeof paused !== 'undefined' ? paused : null),
  setBedPoints: (pts) => {
    if (typeof bedPoints === 'undefined') return false;
    bedPoints.length = 0;
    for (const q of pts) bedPoints.push({ x: q.x, z: q.z });
    bedPoints.sort((a, b) => a.x - b.x);
    if (typeof rebuildUserBedGrid === 'function') rebuildUserBedGrid();
    return true;
  },
  barDist: typeof computeBarDistance==='function' ? computeBarDistance : null,
  dims: {
    get along() { return typeof REACH_ALONGSHORE !== 'undefined' ? REACH_ALONGSHORE : 400; },
    get cross() { return typeof REACH_CROSSSHORE !== 'undefined' ? REACH_CROSSSHORE : 300; },
    get mpbu()  { return typeof M_PER_BED_UNIT !== 'undefined' ? M_PER_BED_UNIT : 0.05; },
    // GW and GH are assigned in setup(), so these must be live getters, not a snapshot
    get gw()    { return typeof GW !== 'undefined' ? GW : 0; },
    get gh()    { return typeof GH !== 'undefined' ? GH : 0; },
  },
  probeMorphZ: (x, y) => {
    const fx = x / DEPO_CELL - 0.5, fy = y / DEPO_CELL - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy);
    const inb = !(i < 0 || j < 0 || i >= GW - 1 || j >= GH - 1);
    return { DEPO_CELL, GW, GH, fx, fy, i, j, inb,
             a: morphGrid ? morphGrid[j * GW + i] : null,
             d: morphGrid ? morphGrid[(j + 1) * GW + i + 1] : null,
             gridNull: !morphGrid };
  },
  diag: () => {
    const out = {
      enabled: typeof morphEnabled!=='undefined' ? morphEnabled : null,
      len: morphGrid ? morphGrid.length : -1,
      nonzero: 0, nan: 0, cols: 0, shoreNull: 0, shoreFirst: null,
      storm: typeof stormNow!=='undefined' ? stormNow : null,
      bar: typeof barDistanceM!=='undefined' ? barDistanceM : null,
      relaxDays: typeof relaxDays!=='undefined' ? relaxDays : null,
    };
    if (morphGrid) for (let i = 0; i < morphGrid.length; i++) {
      if (!isFinite(morphGrid[i])) out.nan++; else if (morphGrid[i] !== 0) out.nonzero++;
    }
    if (typeof shorelineYPx === 'function' && typeof GW !== 'undefined') {
      for (let gx = 0; gx < GW; gx += 10) {
        out.cols++;
        const s = shorelineYPx(gx);
        if (s === null) out.shoreNull++;
        else if (out.shoreFirst === null) out.shoreFirst = s;
      }
    }
    return out;
  },
};
`)();
} catch (e) {
  console.error("LOAD FAILED:", e.message);
  process.exit(1);
}

const app = globalThis.__app;

// Forcing cases, hoisted above every block that scores or exports them.
const STORM_COND = { Hs: 3.4, Tp: 12.0, dirDeg: -28, spreadDeg: 18,
                     waterLevel: 0.8, slr: 0, d50: 0.30, slope: 0.020 };
// Moderate-energy companion case: half the wave height, shorter period, weaker surge. If the
// bar calibration has generalised it should still hold here; if it learned one storm it will not.
const CASE2_COND = { Hs: 2.0, Tp: 9.0, dirDeg: -15, spreadDeg: 10,
                     waterLevel: 0.3, slr: 0, d50: 0.30, slope: 0.020 };

if (!app.setup) { console.error("FAIL: no setup()"); process.exit(1); }

let failures = 0;
const check = (ok, label, detail) => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  — " + detail : ""}`);
  if (!ok) failures++;
};

console.log(`defaults from markup: ${Object.keys(DEFAULTS).length} controls`);

try {
  app.setup();
  console.log("\nsetup() OK");
} catch (e) {
  console.error("SETUP FAILED:", e.stack.split("\n").slice(0, 5).join("\n"));
  process.exit(1);
}

try {
  // paused is module-scoped (let paused = true at load), so global.paused never reached it.
  // Every prior harness run therefore exercised only the paused render path, never the
  // simulation path, and per-frame cost was invisible.
  app.setPaused(false);
  if (app.isPaused() !== false) { console.error("could not unpause the app"); process.exit(1); }
  app.setPaused(true);
  for (let i = 0; i < 30; i++) app.draw();
  console.log("30 draw() frames OK\n");
} catch (e) {
  console.error("DRAW FAILED:", e.stack.split("\n").slice(0, 6).join("\n"));
  process.exit(1);
}

const st = app.getState();
console.log("--- physics ---");
console.log(`conditions: Hs=${st.cond.Hs} Tp=${st.cond.Tp} dir=${st.cond.dirDeg} spread=${st.cond.spreadDeg} wl=${st.cond.waterLevel} slope=${st.cond.slope}`);
console.log(`components: ${st.comps.length}`);

let wet = 0, maxH = 0, maxD = 0, sumH = 0, broke = 0;
for (let i = 0; i < st.H.length; i++) {
  if (st.D[i] > 0.05) {
    wet++;
    if (st.H[i] > maxH) maxH = st.H[i];
    if (st.D[i] > maxD) maxD = st.D[i];
    sumH += st.H[i];
    if (st.H[i] >= 0.78 * st.D[i] * 0.97) broke++;
  }
}
console.log(`field: ${wet} wet cells, max depth ${maxD.toFixed(2)} m, max H ${maxH.toFixed(2)} m, mean H ${(sumH / Math.max(wet,1)).toFixed(3)} m`);
console.log(`runup R2 ${st.runup.toFixed(3)} m, Iribarren ${st.xi.toFixed(3)}`);
console.log("");

check(wet > 1000, "wave field populated", `${wet} wet cells`);
check(maxH > 0.1, "wave height non-zero", `max H ${maxH.toFixed(2)} m`);
check(maxH >= st.cond.Hs * 0.9, "shoaling reaches or exceeds offshore Hs", `${maxH.toFixed(2)} vs Hs ${st.cond.Hs}`);
check(maxH <= st.cond.Hs * 2.5, "no runaway shoaling", `${maxH.toFixed(2)} m`);
check(st.runup > 0.05 && st.runup < 3, "Stockdon runup plausible", `${st.runup.toFixed(2)} m`);
check(st.xi > 0, "Iribarren computed", st.xi.toFixed(3));
check(broke > 0, "a breaking zone exists", `${broke} cells`);

// --- responsiveness: the field must respond to its controls
const calm = { hb: st.breakHb, depth: st.breakDepth, runup: st.runup, maxH: maxH };

// 1. a bigger wave must break in deeper water and run up further
st.cond.Hs = 3.4; st.cond.Tp = 12.0;
app.waveFieldStep();
const storm = app.getState();
let stormMaxH = 0;
for (let i = 0; i < storm.H.length; i++) if (storm.H[i] > stormMaxH) stormMaxH = storm.H[i];

console.log("--- storm (Hs 3.4, Tp 12) ---");
console.log(`break ${storm.breakHb.toFixed(2)} m @ ${storm.breakDepth.toFixed(2)} m, runup ${storm.runup.toFixed(2)} m, max H ${stormMaxH.toFixed(2)} m`);

check(storm.breakDepth > calm.depth * 1.05, "storm breaks in deeper water",
      `${storm.breakDepth.toFixed(2)} vs ${calm.depth.toFixed(2)} m`);
check(storm.runup > calm.runup * 1.2, "storm runup exceeds calm",
      `${storm.runup.toFixed(2)} vs ${calm.runup.toFixed(2)} m`);
check(stormMaxH > calm.maxH, "storm field is taller", `${stormMaxH.toFixed(2)} vs ${calm.maxH.toFixed(2)} m`);

// 2. directional spread must expand into components without breaking anything
st.cond.Hs = 1.2; st.cond.Tp = 8.0; st.cond.dirDeg = 0; st.cond.spreadDeg = 15;
app.waveFieldStep();
const spread = app.getState();
const wsum = spread.comps.reduce((a, c) => a + c.weight, 0);
console.log("\n--- spread (15 deg) ---");
console.log(`${spread.comps.length} components, weights sum ${wsum.toFixed(4)}, max H ${Math.max(...Array.from(spread.H)).toFixed(2)} m`);
check(spread.comps.length === 7, "spread expands to 7 components", `${spread.comps.length}`);
check(Math.abs(wsum - 1) < 1e-6, "component weights sum to 1", wsum.toFixed(6));

// 3. oblique approach must reduce the shore-normal energy flux (refraction + cos)
st.cond.dirDeg = 0; st.cond.spreadDeg = 0;
app.waveFieldStep();
const normalMax = Math.max(...Array.from(app.getState().H));
st.cond.dirDeg = 55;
app.waveFieldStep();
const obliqueMax = Math.max(...Array.from(app.getState().H));
console.log("\n--- obliquity (0 vs 55 deg) ---");
console.log(`max H ${normalMax.toFixed(2)} m shore-normal vs ${obliqueMax.toFixed(2)} m oblique`);
check(obliqueMax < normalMax, "oblique approach lowers the tallest wave",
      `${obliqueMax.toFixed(2)} < ${normalMax.toFixed(2)} m`);

// 4. a dry control must not produce NaN anywhere
st.cond.dirDeg = 0; st.cond.Hs = 0.1; st.cond.spreadDeg = 0;
app.waveFieldStep();
const tiny = app.getState();
let nan = 0;
for (let i = 0; i < tiny.H.length; i++) if (!isFinite(tiny.H[i])) nan++;
console.log("\n--- edge case: Hs 0.1 m ---");
console.log(`runup ${tiny.runup.toFixed(3)} m, NaN cells ${nan}`);
check(nan === 0, "no NaN with a small wave", `${nan} bad cells`);

// ============================================================ PHASE 2: morphology
console.log("\n=== morphology ===");
const D = app.dims;
const VIEW_W = 1200, VIEW_H = 800;
const xMPerPx = D.cross / VIEW_W;               // cross-shore metres per pixel
const ROW = 400;                                // a fixed alongshore row, in pixels
const GROW = Math.floor(ROW / 4);               // same row in morph-grid units

const calmCond = () => { st.cond.Hs = 1.2; st.cond.Tp = 8.0; st.cond.waterLevel = 0; st.cond.slope = 0.02; st.cond.d50 = 0.30; };
const stormCond = () => { st.cond.Hs = 3.4; st.cond.Tp = 12.0; st.cond.waterLevel = 0.8; st.cond.slope = 0.02; st.cond.d50 = 0.30; };

function zM(xPx) { return app.bedZ(xPx, ROW) * D.mpbu; }

function meanDeviation() {
  const xS = app.shoreRef(GROW);
  if (xS === null) return NaN;
  const A = app.deanA(st.cond.d50);
  let sum = 0, n = 0;
  for (let x = 4; x < VIEW_W; x += 12) {
    const Y = (xS - x) * xMPerPx;
    if (Y < 8) continue;
    sum += Math.abs(zM(x) - app.eq(Y, app.getState().storm, A));
    n++;
  }
  return n ? sum / n : NaN;
}

const STEP = 86400 * 5;   // 5 model days per call

// --- Gate A: a perturbed profile relaxes toward Dean
calmCond(); app.waveFieldStep(); app.barDist();
app.resetMorph();
for (let i = 0; i < 30; i++) app.morphStep(STEP);          // settle
const devSettled = meanDeviation();

// perturb: raise a band of the offshore profile by 40 bed units (2.0 m)
for (let gx = Math.floor(D.gw * 0.35); gx < Math.floor(D.gw * 0.65); gx++) {
  for (let gy = 0; gy < D.gh; gy++) app.getState().morph[gy * D.gw + gx] += 40;
}
const devPerturbed = meanDeviation();
const sumMorph = () => {
  const m = app.getState().morph;
  let t = 0;
  for (let i = 0; i < m.length; i++) t += m[i];
  return t;
};
const volPerturbed = sumMorph();
for (let i = 0; i < 25; i++) app.morphStep(STEP);
const devRelaxed = meanDeviation();
const volRelaxed = sumMorph();

console.log(`Gate A  settled ${devSettled.toFixed(3)} m | perturbed ${devPerturbed.toFixed(3)} m -> relaxed ${devRelaxed.toFixed(3)} m`);
console.log(`        volume ${volPerturbed.toFixed(1)} -> ${volRelaxed.toFixed(1)} bed units`);
check(devPerturbed > devSettled * 1.5, "perturbation actually perturbs", `${devPerturbed.toFixed(3)} m`);
check(devRelaxed < devPerturbed, "profile relaxes toward Dean",
      `${devRelaxed.toFixed(3)} < ${devPerturbed.toFixed(3)} m`);
// The old relaxation pulled every cell toward its target independently and quietly created
// or destroyed sand. Diffusion conserves it, so this is the check that could not exist before.
const volErr = Math.abs(volRelaxed - volPerturbed) / Math.max(Math.abs(volPerturbed), 1);
check(volErr < 0.02, "cross-shore transport conserves volume", `${(volErr * 100).toFixed(2)}% drift`);

// --- Gate B: a storm pulse erodes the upper profile and builds a bar
calmCond(); app.waveFieldStep(); app.barDist();
app.resetMorph();
for (let i = 0; i < 30; i++) app.morphStep(STEP);

const xShore0 = app.shoreRef(GROW);
const upperX = xShore0 + 8 / xMPerPx;           // 8 m landward of the calm waterline
const zUpper0 = zM(upperX);

// The bar is not at the breakpoint. Until 2026-11-14 the target profile had a bump drawn in
// there and this gate measured the bed at that one point. XBeach builds its bar from the
// eroded beach sand, starting at the shoreline and moving seaward, and so does the model
// now. So: find the bar wherever it is, and check where the sand did and did not go.
stormCond(); app.waveFieldStep(); app.barDist();
const barDistStorm = app.getState().bar;        // breakpoint distance, for comparison only
const offs = [];
for (let Ym = 2; Ym <= 400; Ym += 2) offs.push(Ym);
const seaward = () => offs.map(Ym => zM(xShore0 - Ym / xMPerPx));
const sea0 = seaward();
const crestOf = (prof) => {
  let best = 0, at = 0;
  for (let k = 0; k < prof.length; k++) { const d = prof[k] - sea0[k]; if (d > best) { best = d; at = offs[k]; } }
  return { rise: best, Y: at };
};

// Ten days in quarter-day steps. Two 5-day steps cannot resolve a 10-day transient: the
// implicit solve is stable at any step, and at that size it smears the young bar flat.
for (let i = 0; i < 40; i++) app.morphStep(STEP / 20);           // 10 days of storm
const early = crestOf(seaward());
const zUpper10 = zM(upperX);

// --- the bar decays again once the storm passes. Measured on the 10-day bar, where it stood.
// Until 2026-11-14 this ran after 100 days of storm and measured at the crest of that. With
// the target following the live water level, a surge held for 100 days is a sea-level rise:
// the whole profile fills out to the storm's depth of closure, the highest point ends up
// 180 m offshore in 4.8 m of water, and calm 1.2 m waves do not reach it (their closure is
// 3 m). That sand stays where it is, which is reported below and is a real limit of the
// model, but it is not what "the bar decays" is about.
// In quarter-day steps, as the page takes them. In 5-day steps the implicit solve puts a
// lowered cell back in one jump, and the check cannot tell whether sand is allowed back
// above wave reach or not.
calmCond(); app.waveFieldStep(); app.barDist();
for (let i = 0; i < 500; i++) app.morphStep(STEP / 20);          // 125 calm days
const after = crestOf(seaward());
const atCrest = zM(xShore0 - early.Y / xMPerPx) - sea0[offs.indexOf(early.Y)];
const zUpperCalm = zM(upperX);

// --- then a long storm, for where the sand does not go
stormCond(); app.waveFieldStep(); app.barDist();
for (let i = 0; i < 20; i++) app.morphStep(STEP);                // 100 days of storm
const sea1 = seaward();
const late = crestOf(sea1);
const zUpper1 = zM(upperX);
const farRise = Math.max(...offs.map((Ym, k) => (Ym >= 350 ? Math.abs(sea1[k] - sea0[k]) : 0)));
console.log(`Gate B  storm intensity ${app.getState().storm.toFixed(2)}, breakpoint ${barDistStorm.toFixed(0)} m offshore`);
console.log(`        upper profile ${zUpper0.toFixed(2)} -> ${zUpper10.toFixed(2)} m after 10 d, ${zUpper1.toFixed(2)} m after the long storm`);
console.log(`        bar after 10 d: +${early.rise.toFixed(2)} m at ${early.Y} m offshore; after 125 calm days and 100 more of storm: +${late.rise.toFixed(2)} m at ${late.Y} m`);
console.log(`        largest bed change 350 to 400 m offshore: ${farRise.toFixed(4)} m`);
// The seaward end of the deposit: the largest change in rise between samples 2 m apart,
// beyond 100 m offshore, after the long storm.
let ledge = 0, ledgeAt = 0;
for (let k = 1; k < offs.length; k++) {
  if (offs[k] < 100) continue;
  const j = Math.abs((sea1[k] - sea0[k]) - (sea1[k - 1] - sea0[k - 1]));
  if (j > ledge) { ledge = j; ledgeAt = offs[k]; }
}
console.log(`        steepest end of the deposit: ${ledge.toFixed(3)} m in 2 m, ${ledgeAt} m offshore`);

// The storm target is the Dean curve with its slope capped at the terrace slope XBeach cuts
// (0.023). Read straight off the target function: it does not depend on the run above.
{
  const At = app.deanA(app.cond.d50);
  const eqRel = (Y, st) => app.eq(Y, st, At) - app.eq(1000, st, At);   // clear of the datum
  const stormSlope = (eqRel(-20, 1) - eqRel(20, 1)) / 40;
  const calmSlope  = (eqRel(-10, 0) - eqRel(0, 0)) / 10;   // the beach face (the berm top is 15 m up)
  // Above the berm top the calm target is the dune the bed is seeded with (until 2026-11-18 it
  // went on up at the beach slope, so a high surge took sand off the beach to build the dune).
  const duneSlope  = (eqRel(-60, 0) - eqRel(-30, 0)) / 30;
  const farSame    = Math.abs(eqRel(200, 1) - eqRel(200, 0));
  console.log(`        target slope across the waterline: storm ${stormSlope.toFixed(4)}, calm beach ${calmSlope.toFixed(3)}; storm vs calm 200 m offshore ${farSame.toFixed(4)} m`);
  check(Math.abs(stormSlope - 0.023) < 0.001, "the storm target is a 1 in 43 terrace across the waterline", stormSlope.toFixed(4));
  check(Math.abs(calmSlope - 0.10) < 0.001 && Math.abs(duneSlope - 0.05) < 0.001 && farSame < 1e-9, "the calm target keeps the seeded beach and dune, and deep water is Dean in both", `beach ${calmSlope.toFixed(3)}, dune ${duneSlope.toFixed(3)}, ${farSame.toExponential(1)}`);
}

check(app.getState().storm > 0.3, "storm preset registers as a storm", app.getState().storm.toFixed(2));
check(zUpper10 < zUpper0, "storm erodes the upper profile", `${(zUpper10 - zUpper0).toFixed(2)} m in 10 days`);
// 0.2 m: XBeach builds 0.2 to 0.4 m on its own runs at 2 m waves and up. The floor was 0.05 m
// while the bar was starved of sand (it measured 0.08 m); with the dune feeding the beach it
// measures 0.3 m, and the floor goes up with it.
check(early.rise > 0.2, "storm builds a bar from the eroded sand", `+${early.rise.toFixed(2)} m after 10 days`);
check(early.Y < 0.6 * barDistStorm, "the young bar sits inside the surf zone, not at the breakpoint",
      `${early.Y} m offshore, breakpoint ${barDistStorm.toFixed(0)} m`);
// Beyond the depth of closure the bed must not move at all. The old model laid a 0.1 m film
// out to the offshore edge of the grid.
check(farRise < 0.005, "no sand reaches the seabed beyond the depth of closure", `${farRise.toFixed(4)} m`);
// And it must fade out, not stop. With mobility falling in a straight line to zero at the
// closure depth the deposit ended in a ledge, 0.155 m in 2 m here: the last mobile cells
// filled as high as the rest. With the cubic fade it is 0.009 m. 0.03 m in 2 m is a slope
// change of 1.5%, about what the seabed itself has at that depth.
check(ledge < 0.03, "the deposit fades out toward the depth of closure, with no ledge", `${ledge.toFixed(3)} m in 2 m, ${ledgeAt} m offshore`);

console.log(`        after 125 calm days: +${atCrest.toFixed(2)} m where the 10-day crest was (${(atCrest - early.rise).toFixed(2)}), highest +${after.rise.toFixed(2)} m at ${after.Y} m; upper profile ${zUpper10.toFixed(2)} -> ${zUpperCalm.toFixed(2)} m`);
check(atCrest < early.rise - 0.02, "bar decays after the storm", `${(atCrest - early.rise).toFixed(2)} m at the crest`);
// To within 0.1 m of where it started. With sand not allowed back above wave reach it stops
// at 0.38 m of the original 0.80 m.
check(zUpperCalm > zUpper0 - 0.1, "the beach rebuilds in calm after a storm", `${zUpper0.toFixed(2)} -> ${zUpper10.toFixed(2)} -> ${zUpperCalm.toFixed(2)} m, 8 m landward of the calm waterline`);

// --- orientation: the waterline must sit in the right third
calmCond(); app.waveFieldStep(); app.barDist();
app.resetMorph();
const xShoreFinal = app.shoreRef(GROW);
const frac = xShoreFinal / VIEW_W;
console.log(`\n=== orientation ===`);
console.log(`waterline at x=${xShoreFinal.toFixed(0)}px (${(frac * 100).toFixed(0)}% of width)`);
check(frac > 0.66 && frac < 0.90, "waterline in the right third", `${(frac * 100).toFixed(0)}%`);

const uField = app.getState().U;
let velCells = 0;
for (let i = 0; i < uField.length; i++) if (isFinite(uField[i]) && uField[i] !== 0) velCells++;
console.log(`velocity field populated in ${velCells} cells`);
check(velCells > 500, "velocity field populated", `${velCells} cells`);

// --- particles must actually travel from the offshore edge toward the shore
console.log(`\n=== particles ===`);
calmCond(); app.waveFieldStep();
{
  const ps = app.getState().P;
  const meanBefore = ps.reduce((a, p) => a + p.x, 0) / ps.length;
  let maxX = 0;
  for (const p of ps) if (p.x > maxX) maxX = p.x;
  const xShore = app.shoreRef(GROW);
  console.log(`${ps.length} particles, mean x ${meanBefore.toFixed(0)} px, max x ${maxX.toFixed(0)} px`);
  console.log(`waterline at ${xShore.toFixed(0)} px`);

  // Spread: particles must cover open water, not sit in a band at the left edge.
  check(meanBefore > 200, "particles spread across the water", `mean x ${meanBefore.toFixed(0)} px`);
  check(maxX > 500, "particles reach the outer surf zone", `max x ${maxX.toFixed(0)} px`);

  // Net flow: average the onshore component over a FULL wave period. A single frame sits
  // at one phase of the oscillation and can legitimately point either way; the drift only
  // shows up when the cycle averages out.
  let acc = 0, cnt = 0;
  const steps = 24, dtPer = st.cond.Tp / steps;
  for (let k = 0; k < steps; k++) {
    app.tick(dtPer);
    app.waveFieldStep();
    const uf = app.getState().U;
    for (let i = 0; i < uf.length; i++) if (isFinite(uf[i]) && uf[i] !== 0) { acc += uf[i]; cnt++; }
  }
  const meanU = acc / cnt;
  console.log(`period-averaged onshore component ${meanU.toFixed(3)} cells/frame over ${cnt} samples`);
  check(meanU > 0, "net flow is onshore", `${meanU.toFixed(3)} cells/frame`);
}

// ============================================================ PHASE 3: longshore
console.log("\n=== longshore ===");
const setDir = (d) => { st.cond.dirDeg = d; app.waveFieldStep(); app.computeLongshore(); };

// These gates are about an open beach. The objects the page starts with stand in the water and cast
// a wave shadow, which draws a current of its own whatever the waves' angle, so they are put aside.
const startObjects = app.obstacles.splice(0);
app.buildSolid();

// --- Gate C: transport zero at shore-normal, peaking near 45 degrees
setDir(0);
const qNormal = app.getState().qPeak;
console.log(`shore-normal: peak Q ${qNormal.toFixed(6)} m3/s`);
check(Math.abs(qNormal) < 1e-4, "Q is zero at shore-normal", qNormal.toFixed(6));

const sweep = [];
for (let d = 0; d <= 85; d += 5) { setDir(d); sweep.push([d, app.getState().qPeak]); }
const best = sweep.reduce((a, b) => (b[1] > a[1] ? b : a));
console.log("angle sweep (deg: peak Q m3/s):", sweep.map(([d, q]) => `${d}:${q.toFixed(4)}`).join("  "));
check(Math.abs(best[0] - 45) <= 10, "Q peaks near 45 deg", `peak at ${best[0]} deg`);

// --- transport reverses with the approach direction
setDir(30);  const qPos = app.getState().qMean;
setDir(-30); const qNeg = app.getState().qMean;
console.log(`dir +30 -> mean Q ${qPos.toFixed(5)}; dir -30 -> ${qNeg.toFixed(5)} m3/s`);
check(qPos > 0 && qNeg < 0, "transport reverses with direction",
      `${qPos.toFixed(5)} vs ${qNeg.toFixed(5)}`);

// --- with directional spread, drift follows the mean direction
// The breaking angle once came from the most oblique edge bin of the spread, so straight-in
// waves with any spread drove strong one-way drift and three presets ran sand the wrong way
// (2026-11-17 stress test). The spread's own preset values are used: 15 and 18 deg.
{
  // The breaking mask has hysteresis, so these extra conditions would leave it different for
  // the checks below: it is put back afterwards, with the conditions.
  const spread0 = st.cond.spreadDeg, dir0 = st.cond.dirDeg, wb0 = app.run("waveBreaking.slice()");
  st.cond.spreadDeg = 15; setDir(0);
  const qSpread0 = app.getState().qMean;
  setDir(30); const qS30 = app.getState().qMean;
  st.cond.spreadDeg = 0; setDir(30); const qN30 = app.getState().qMean;
  st.cond.spreadDeg = 18; setDir(-28); const qStorm = app.getState().qMean;
  st.cond.spreadDeg = spread0; st.cond.dirDeg = dir0; globalThis.__wb0 = wb0; app.run("waveBreaking.set(globalThis.__wb0)");
  console.log(`spread 15: dir 0 -> mean Q ${qSpread0.toFixed(6)}, dir +30 -> ${qS30.toFixed(5)} (no spread ${qN30.toFixed(5)}); spread 18 dir -28 -> ${qStorm.toFixed(5)} m3/s`);
  check(Math.abs(qSpread0) < 0.05 * Math.abs(qS30), "straight-in waves with spread drive almost no drift",
        `${qSpread0.toFixed(6)} vs ${qS30.toFixed(5)} at +30`);
  check(qS30 > 0 && qStorm < 0, "with spread, drift follows the wave direction",
        `+30 -> ${qS30.toFixed(5)}, -28 -> ${qStorm.toFixed(5)}`);
  check(qS30 > 0.5 * qN30 && qS30 < 1.2 * qN30, "spread changes drift by no more than the spread should",
        `${qS30.toFixed(5)} with 15 deg spread, ${qN30.toFixed(5)} without`);
}

// --- a uniform shore produces no alongshore bed change
setDir(30);
app.resetMorph();
for (let k = 0; k < 3; k++) { app.computeLongshore(); app.applyLongshore(3600); }
{
  const ls = app.longshoreStats();
  console.log(`uniform shore: min ${ls.min.toFixed(4)} m, max ${ls.max.toFixed(4)} m`);
  check(Math.abs(ls.min) < 0.02 && Math.abs(ls.max) < 0.02,
        "uniform transport leaves the bed alone", `${ls.min.toFixed(4)} .. ${ls.max.toFixed(4)} m`);
}

// --- Gate D: a groyne accretes updrift and erodes downdrift
app.resetMorph();
const GROYNE_Y = 400;
app.obstacles.push({ type: 'rect', x: 760, y: GROYNE_Y, w: 420, h: 24, rotation: 0,
                     clips: [{ start: 0, dur: 10000 }] });   // dur >= loop => always active
setDir(30);
for (let k = 0; k < 10; k++) { app.computeLongshore(); app.applyLongshore(3600); }
{
  // Measure over the whole updrift and downdrift halves rather than a single pixel: the
  // fillet is a band, and picking one sample point tests the sampling, not the physics.
  const lg = app.getState().longGrid;
  let up = 0, upN = 0, dn = 0, dnN = 0;
  for (let gy = 0; gy < D.gh; gy++) {
    const yy = (gy + 0.5) * 4;
    for (let gx = 0; gx < D.gw; gx++) {
      const v = lg[gy * D.gw + gx] * D.mpbu;
      if (Math.abs(v) < 1e-6) continue;
      if (yy < GROYNE_Y - 12) { up += v; upN++; }
      else if (yy > GROYNE_Y + 12) { dn += v; dnN++; }
    }
  }
  const upMean = upN ? up / upN : 0;
  const dnMean = dnN ? dn / dnN : 0;
  const ls2 = app.longshoreStats();
  console.log(`groyne stats: min ${ls2.min.toFixed(3)} max ${ls2.max.toFixed(3)} m`);
  console.log(`  updrift mean ${upMean.toFixed(4)} m over ${upN} cells; downdrift mean ${dnMean.toFixed(4)} m over ${dnN} cells`);
  check(upMean > 0.0005, "groyne accretes updrift", `${upMean.toFixed(4)} m`);
  check(dnMean < -0.0005, "groyne erodes downdrift", `${dnMean.toFixed(4)} m`);
}

// remove the test groyne so nothing downstream sees it, and put the page's own objects back
app.obstacles.pop();
app.obstacles.push(...startObjects);
app.buildSolid();
app.resetMorph();

// --- Groynes over time, with the full step (waves, cross-shore, drift)
// Until the 2026-11-17 stress test a groyne blocked all of the drift or none of it, switching
// where its tip passed the outer breaker, and next to one the cross-shore and longshore layers
// grew against each other by about 11 m a year until both hit their clamps. These run the
// whole coastalStep, as the page does, at half-day steps.
{
  const saved = app.run("JSON.stringify({ c: conditions, r: modelDaysPerSec, y: modelYears, dt: globalThis.deltaTime === undefined ? null : globalThis.deltaTime })");
  const setup = (tipX) => app.run(`
    Object.assign(conditions, { Hs: 2.0, Tp: 9, dirDeg: 20, spreadDeg: 0, waterLevel: 0, d50: 0.3, slope: 0.02 });
    modelDaysPerSec = 8.333; globalThis.deltaTime = 60;
    obstacles.length = 0;
    ${tipX === null ? "" : `obstacles.push({ type: 'rect', kind: 'structure', x: (${tipX} + width) / 2, y: 0.5 * height, w: width - ${tipX}, h: 0.02 * height, rotation: 0, clips: [{ start: 0, dur: 1e6 }] });`}
    longGrid.fill(0); morphGrid.fill(0); shoreRef = null; modelYears = 0; solidMaskDirty = true;`);
  const stepTo = (yr) => app.run(`while (modelYears < ${yr}) coastalStep(); modelYears`);
  // the surf zone in the middle row, on the open beach
  setup(null); app.waveFieldStep();
  const zone = app.run(`(() => { const j = Math.round(NY / 2); let b = -1, sh = -1;
    for (let i = 1; i <= NX; i++) { if (b < 0 && waveBreaking[IX(i, j)]) b = i; if (depthAt(i, j) <= 0.05) { sh = i; break; } }
    return { b: b * cellW, s: sh * cellW }; })()`);
  // updrift fillet volume (m3) after 60 model days, for groynes reaching across a share of it
  const trapped = (f) => {
    setup(f > 0 ? zone.s - f * (zone.s - zone.b) : null); stepTo(60 / 365);
    return app.run(`(() => { const a = (DEPO_CELL * REACH_CROSSSHORE / width) * (DEPO_CELL * REACH_ALONGSHORE / height);
      let v = 0; const gy0 = Math.floor(0.5 * height / DEPO_CELL);
      for (let gy = 0; gy < gy0 - 3; gy++) for (let gx = 0; gx < GW; gx++) { const z = longGrid[gy * GW + gx]; if (z > 0) v += z; }
      return v * M_PER_BED_UNIT * a; })()`);
  };
  // FAST=1 leaves out the two long runs here (eight of the harness's eleven minutes): the fast set is for
  // work in progress, the whole harness is run before a push.
  if (!process.env.FAST) {
  const shares = [0.3, 0.6, 0.9, 1.3], vols = shares.map(trapped);
  const open = trapped(0);                          // no groyne: what the measure reads on a plain beach
  console.log(`surf zone ${zone.b.toFixed(0)}..${zone.s.toFixed(0)} px; fillet after 60 days by groyne reach: ` +
              shares.map((f, k) => `${f}: ${vols[k].toFixed(0)} m3`).join(", ") + `; open beach ${open.toFixed(0)} m3`);
  const rising = vols.every((v, k) => k === 0 || v > vols[k - 1]);
  // A short groyne fills to its tip quickly and then passes sand: what it can hold grows with
  // the square of its length, so a third of the reach holds a few percent of a full one.
  check(rising && vols[0] > 10 * Math.max(open, 1), "a groyne traps more the further it reaches, and a short one traps some",
        vols.map(v => v.toFixed(0)).join(" < ") + ` m3, open beach ${open.toFixed(0)}`);
  // Rising alone passed when every groyne held nearly the same (9352 < 9445 < 9468 < 9472 m3, 2026-12-29).
  check(vols[0] < 0.4 * vols[3] && vols[1] < 0.85 * vols[3], "a short groyne lets sand past it",
        `0.3 of the surf zone holds ${(100 * vols[0] / vols[3]).toFixed(0)}% of what a full one does, 0.6 holds ${(100 * vols[1] / vols[3]).toFixed(0)}%`);
  check(vols[3] - vols[2] < 2 * (vols[2] - vols[1]) + 0.05 * vols[3], "trapping grows smoothly past the breakers, with no switch",
        `0.6 -> 0.9: +${(vols[2] - vols[1]).toFixed(0)}, 0.9 -> 1.3: +${(vols[3] - vols[2]).toFixed(0)} m3`);

  }

  if (!process.env.FAST) {
  // two years next to a groyne that crosses the surf zone
  setup(zone.b - 40);
  const ext = () => app.run(`(() => { let lm = 0, mm = 0, bm = 0, clamp = 0;
    for (let q = 0; q < longGrid.length; q++) { const a = longGrid[q], b = morphGrid[q];
      lm = Math.max(lm, Math.abs(a)); mm = Math.max(mm, Math.abs(b)); bm = Math.max(bm, Math.abs(a + b));
      if (Math.abs(a) >= 299 || Math.abs(b) >= 299) clamp++; }
    return { long: lm * M_PER_BED_UNIT, morph: mm * M_PER_BED_UNIT, bed: bm * M_PER_BED_UNIT, clamp }; })()`);
  stepTo(1); const y1 = ext(); stepTo(2); const y2 = ext();
  console.log(`groyne, 2 years: year 1 long ${y1.long.toFixed(2)} morph ${y1.morph.toFixed(2)} bed ${y1.bed.toFixed(2)} m; ` +
              `year 2 long ${y2.long.toFixed(2)} morph ${y2.morph.toFixed(2)} bed ${y2.bed.toFixed(2)} m; ${y2.clamp} cells at a clamp`);
  check(y2.clamp === 0 && y2.long < 10 && y2.morph < 10, "next to a groyne no layer runs to its clamp in two years",
        `largest long ${y2.long.toFixed(2)} m, morph ${y2.morph.toFixed(2)} m`);
  check(y2.long - y1.long < y1.long, "the fillet slows as it fills", `+${y1.long.toFixed(2)} m in year 1, +${(y2.long - y1.long).toFixed(2)} m in year 2`);

  }

  // A groyne's crest (Brad, 2026-11-18: groynes work like the river's objects). Standing out
  // of the water it stops the drift in its row and the waves; under the water the waves pass
  // and it stops the share of the column below its crest; buried below the bed it does
  // nothing. A surge over the crest of a standing one turns it into the second kind.
  {
    const share = (top, wl) => {
      setup(zone.b - 40);
      app.run(`obstacles[0].top = ${top}; conditions.waterLevel = ${wl}; solidMaskDirty = true`);
      app.waveFieldStep(); app.run("computeLongshore()");
      return app.run(`(() => { const j = Math.round(0.5 * height / cellH); let n = 0; for (let k = 0; k < solid.length; k++) n += solid[k];
        return { pass: passShare[j], solid: n }; })()`);
    };
    const up = share(0.5, 0), low = share(-0.6, 0), buried = share(-30, 0), surge = share(0.5, 1.0);
    check(up.pass === 0 && up.solid > 0 && low.solid === 0 && low.pass > 0.05 && low.pass < 0.95 && buried.pass === 1 && surge.solid === 0 && surge.pass > 0 && surge.pass < 1,
      "a groyne's crest sets what it stops: all of it out of the water, part of it under, none buried",
      `drift passing its row: crest +0.5 m ${up.pass.toFixed(3)} (${up.solid} solid cells), -0.6 m ${low.pass.toFixed(3)} (${low.solid}), buried ${buried.pass.toFixed(3)}; a 1 m surge over +0.5 m ${surge.pass.toFixed(3)} (${surge.solid})`);
  }

  // A wave shadow. Behind a detached breakwater the waves that break are low, so the drift slows and
  // leaves its sand there, and a current runs into the calm from both sides even under waves that come
  // straight in. Checked against XBeach in dev/xbeach-lee-reference.json (reported in README.md).
  {
    const bw = (dir, x0, y0, y1, days) => {
      setup(null);
      app.run(`Object.assign(conditions, { Hs: 2, Tp: 9, dirDeg: ${dir}, spreadDeg: 10, waterLevel: 0.3 });
        ${x0 === null ? "" : `obstacles.push({ type: 'rect', kind: 'structure', x: (${x0} + 7) * width / 600, y: ${(y0 + y1) / 2} * height / 400, w: 14 * width / 600, h: ${y1 - y0} * height / 400, rotation: 0, top: 3, clips: [{ start: 0, dur: 1e6 }] });`}
        solidMaskDirty = true`);
      return app.run(`(() => { waveFieldStep(); computeLongshore(); const q0 = Array.from(qFace), on = shelterOn;
        for (let k = 0; k < ${days} * 4; k++) { waveFieldStep(); computeBarDistance(); advanceBed(21600); }
        const dx = REACH_CROSSSHORE / GW, rows = [];
        for (let gy = 0; gy < GH; gy++) { let v = 0; for (let gx = 0; gx < GW; gx++) v += longGrid[gy * GW + gx]; rows.push(v * M_PER_BED_UNIT * dx); }
        return { q0, on, rows }; })()`);
    };
    const at = (r, a, b) => { const n = r.length, s = r.slice(Math.round(a / 400 * n), Math.round(b / 400 * n)); return s.reduce((x, y) => x + y, 0) / s.length; };
    const open = bw(-15, null, 0, 0, 1), slant = bw(-15, 308, 140, 260, 1), straight = bw(0, 308, 140, 260, 10);
    const mid = at(straight.rows, 180, 220), side = at(straight.rows, 60, 120), side2 = at(straight.rows, 280, 340), edge = at(straight.rows, 140, 160);
    check(!open.on && slant.on, "shelter is worked out only where a structure stands in the water", `open beach ${open.on}, breakwater ${slant.on}`);
    // The drift runs toward y = 0 here. It carries on some way into the calm before it slows.
    const qe = Math.abs(open.q0[45]), low = Math.min(...slant.q0.slice(27, 60).map(Math.abs));
    check(low < 0.5 * qe && qe > 0, "the drift slows behind a breakwater", `down to ${low.toFixed(4)} m3/s in its lee, ${qe.toFixed(4)} on the open beach`);
    check(mid > 10 && side < 0 && side2 < 0 && mid > edge, "sand gathers behind a breakwater under waves that come straight in, most in the middle",
      `${mid.toFixed(1)} m3/m in the middle, ${edge.toFixed(1)} at its end, ${side.toFixed(1)} and ${side2.toFixed(1)} beside it after 10 days (XBeach about 105, 14, -24 and -23)`);
    check(Math.abs(mid) > 0 && Math.abs(side / side2 - 1) < 0.25, "and as much from one side as from the other", `${(side / side2).toFixed(2)}`);
  }

  setup(null);
  app.run(`(() => { const s = ${saved}; Object.assign(conditions, s.c); modelDaysPerSec = s.r; modelYears = s.y; obstacles.length = 0;
    if (s.dt === null) delete globalThis.deltaTime; else globalThis.deltaTime = s.dt; })()`);   // the frames after this use the page's own frame time
  app.buildSolid();
  app.resetMorph();
}

// ============================================================ PHASE 4: timeline objects
console.log("\n=== timeline (model years) ===");

// The clock must be model years, and the timeline must read it.
app.setYear(7.5);
const loopAt7 = app.getState().loopTime;
app.setYear(23.0);
const loopAt23 = app.getState().loopTime;
console.log(`year 7.5 -> loop time ${loopAt7.toFixed(1)}; year 23.0 -> ${loopAt23.toFixed(1)} (loop 20 yr)`);
check(Math.abs(loopAt7 - 7.5) < 0.01, "loop tracks model years", `${loopAt7.toFixed(1)}`);
check(Math.abs(loopAt23 - 3.0) < 0.01, "loop wraps at the loop length", `${loopAt23.toFixed(1)}`);

// --- Gate E: an object clipped to a later year does nothing until that year
// On a bed without the grains' lumps and hollows: the drift now answers them row by row (it
// used to be averaged over 13 rows), and this measures the object, not them.
app.resetMorph();
const gateEKeep = { depo: Float32Array.from(app.getState().depo), pick: Float32Array.from(app.getState().pick) };
app.getState().depo.fill(0); app.getState().pick.fill(0);
// clips act only while the timeline is on (with it off every object is there)
app.run("timelineEnabled = true");
app.obstacles.length = 0;
app.obstacles.push({ type: 'rect', x: 760, y: 400, w: 420, h: 24, rotation: 0,
                     clips: [{ start: 10, dur: 6 }] });   // groyne appears in year 10

setDir(30);
const meanLongshore = () => {
  const lg = app.getState().longGrid;
  let sum = 0;
  for (let i = 0; i < lg.length; i++) sum += Math.abs(lg[i]);
  return sum * D.mpbu;   // total |change|: conservative transport nets to zero by design
};

app.setYear(5);            // before the clip
app.buildSolid();
app.waveFieldStep();
for (let k = 0; k < 8; k++) { app.computeLongshore(); app.applyLongshore(3600); }
const beforeClip = meanLongshore();
const activeBefore = app.getState().activeCount;

app.setYear(13);           // inside the clip
app.buildSolid();
app.waveFieldStep();
for (let k = 0; k < 8; k++) { app.computeLongshore(); app.applyLongshore(3600); }
const afterClip = meanLongshore() - beforeClip;
const activeAfter = app.getState().activeCount;

console.log(`year 5: ${activeBefore} active, net longshore volume ${beforeClip.toFixed(4)}`);
console.log(`year 13: ${activeAfter} active, added ${afterClip.toFixed(4)}`);
check(activeBefore === 0, "object inactive before its clip", `${activeBefore} active`);
check(activeAfter === 1, "object active inside its clip", `${activeAfter} active`);
check(Math.abs(beforeClip) < 0.01, "no bed response before the clip", beforeClip.toFixed(4));
app.getState().depo.set(gateEKeep.depo); app.getState().pick.set(gateEKeep.pick);
app.run("timelineEnabled = false");
check(Math.abs(afterClip) > 0.01, "bed responds once the clip opens", afterClip.toFixed(4));

// --- object vocabulary: nourishment adds sand, and is not solid
app.obstacles.length = 0;
app.obstacles.push({ type: 'rect', kind: 'nourish', x: 820, y: 400, w: 120, h: 80,
                     rotation: 0, clips: [{ start: 0, dur: 10000 }] });
app.buildSolid();
const solidUnderNourish = (() => {
  let n = 0;
  for (let i = 0; i < app.getState().solid.length; i++) if (app.getState().solid[i]) n++;
  return n;
})();
app.resetMorph();
const zBefore = app.bedZ(820, 400) * D.mpbu;
for (let k = 0; k < 10; k++) app.applyNourishment(365 * 86400);   // 10 model years
const zAfter = app.bedZ(820, 400) * D.mpbu;
console.log(`nourishment: solid cells ${solidUnderNourish}, bed ${zBefore.toFixed(2)} -> ${zAfter.toFixed(2)} m`);
check(solidUnderNourish === 0, "nourishment is sand, not concrete", `${solidUnderNourish} solid cells`);
check(zAfter > zBefore + 1.0, "nourishment raises the bed", `+${(zAfter - zBefore).toFixed(2)} m`);

app.obstacles.length = 0;
app.buildSolid();
app.resetMorph();

// ============================================================ PHASE 5: XBeach export
console.log("\n=== xbeach export ===");
{
  // The result of a run (site.js, THE XBEACH RESULT): the page reruns its own beach for XBeach's time.
  // Fed the interface's own change as XBeach's, the comparison finds them the same.
  const s = app.run(`(() => { const keep = Object.assign({}, conditions);
    Object.assign(conditions, { Hs: 3.4, Tp: 12, waterLevel: 0.8 });       // the storm: calm waves leave the beach as it is
    const N = (XB_NX + 1) * (XB_NY + 1), zb0 = Array.from(xbCornerBed());
    const base = { kind: 'xbeach-result', v: 1, nx: XB_NX, ny: XB_NY, dx: REACH_CROSSSHORE / XB_NX, tstop: 21600, morfac: 10, morphDays: 2.5, zb0, zb: zb0 };
    const own = xbOpenResult(base);
    const zb = zb0.map((z, k) => z + own.dzM[k]);
    const again = xbOpenResult(Object.assign({}, base, { zb }));
    const out = Object.assign({ moved: own.dzM.reduce((m, v) => Math.max(m, Math.abs(v)), 0) }, again.stats);
    Object.assign(conditions, keep); xbResult = null; resetMorphology(); modelYears = 0; return out; })()`);
  check(s && s.moved > 0.01 && s.r > 0.9999 && Math.abs(s.ampRatio - 1) < 1e-6 && Math.abs(s.depM - s.depX) < 1e-6,
        "the XBeach comparison of the interface against its own change finds them the same",
        s && `largest change ${s.moved.toFixed(3)} m, correlation ${s.r.toFixed(6)}, peak ${s.ampRatio.toFixed(6)}, deposit ${s.depM.toFixed(2)} and ${s.depX.toFixed(2)} m2/m`);


  const xb = app.buildXBeach({ hours: 6, morfac: 10 });
  const P = {};
  for (const line of xb.params.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith('%') || !t.includes('=')) continue;
    const k = t.split('=')[0].trim().toLowerCase();
    const v = t.split('=').slice(1).join('=').trim();
    P[k] = v;
  }
  console.log(`params.txt: ${xb.params.split("\n").length} lines, ${Object.keys(P).length} keywords`);

  // ---- required keywords present, per the manual
  const required = ['depfile','posdwn','nx','ny','dx','dy','tstop','instat','bcfile','zs0',
                    'D50'.toLowerCase(),'rhos','por','ngd','morfac','morphology','outputformat'];
  const missing = required.filter(k => !(k in P));
  check(missing.length === 0, "all required keywords present", missing.length ? "missing " + missing.join(",") : "17 present");

  // ---- orientations and units that are easy to get backwards
  check(P.posdwn === '-1', "bed written positive up", `posdwn = ${P.posdwn}`);
  const d50 = parseFloat(P['d50']);
  const d50Expected = app.cond.d50 / 1000;
  console.log(`D50: app ${app.cond.d50} mm -> params ${d50} m`);
  check(Math.abs(d50 - d50Expected) < 1e-9, "D50 converted mm to m", `${d50} m`);

  // ---- bed.dep shape and content
  const rows = xb.bed.trim().split("\n").map(r => r.trim().split(/\s+/));
  const nx = parseInt(P.nx, 10), ny = parseInt(P.ny, 10);
  console.log(`bed.dep: ${rows.length} rows x ${rows[0].length} cols (expect ${ny + 1} x ${nx + 1})`);
  check(rows.length === ny + 1, "bed.dep row count", `${rows.length}`);
  check(rows.every(r => r.length === nx + 1), "bed.dep column count", `${rows[0].length}`);

  let bad = 0;
  const flat = [];
  for (const r of rows) for (const v of r) { const z = parseFloat(v); if (!isFinite(z)) bad++; flat.push(z); }
  check(bad === 0, "bed values all finite", `${bad} bad`);

  const offshoreZ = flat[0];                       // i=0, j=0
  const landZ = flat[nx];                          // i=nx, j=0
  console.log(`profile: offshore ${offshoreZ.toFixed(2)} m, landward ${landZ.toFixed(2)} m`);
  check(offshoreZ < -2, "offshore end is below datum", `${offshoreZ.toFixed(2)} m`);
  check(landZ > 1, "landward end is above datum", `${landZ.toFixed(2)} m`);

  // ---- the exported bed must match the browser at the same physical point.
  // Independent of xbBedAt: recompute from bedZ by hand, so an axis or unit slip shows.
  let worst = 0;
  for (const [i, j] of [[0,0],[24,10],[60,20],[96,30],[120,40]]) {
    const xm = i * (300 / nx), ym = j * (400 / ny);
    const want = app.bedZ(xm * (width / 300), ym * (height / 400)) * D.mpbu;
    const got = parseFloat(rows[j][i]);
    worst = Math.max(worst, Math.abs(want - got));
  }
  console.log(`bed round-trip: worst |browser - exported| = ${worst.toFixed(4)} m`);
  check(worst < 0.01, "exported bed matches the browser", `${worst.toFixed(4)} m`);

  // ---- JONSWAP file
  const J = {};
  for (const line of xb.jonswap.split("\n")) {
    const t = line.trim();
    if (!t || !t.includes('=')) continue;
    J[t.split('=')[0].trim().toLowerCase()] = parseFloat(t.split('=')[1]);
  }
  console.log(`jonswap: Hm0 ${J.hm0}, Tp ${J.tp}, mainang ${J.mainang}, s ${J.s}`);
  check(Math.abs(J.hm0 - app.cond.Hs) < 1e-6, "Hm0 matches the interface", `${J.hm0} m`);
  check(Math.abs(J.tp - app.cond.Tp) < 1e-6, "Tp matches the interface", `${J.tp} s`);
  check(J.mainang >= 180 && J.mainang <= 360, "mainang inside the documented range", `${J.mainang}`);
  check(J.s >= 1 && J.s <= 1000, "spreading s inside the documented range", `${J.s}`);
  const fp = 1 / J.tp;
  check(fp >= 0.0625 && fp <= 0.4, "peak frequency inside the documented range", `${fp.toFixed(4)} 1/s`);

  // ---- angle mapping, both directions
  const a0 = app.dirToNautical(0), a30 = app.dirToNautical(30), am30 = app.dirToNautical(-30);
  console.log(`dir 0 -> ${a0}, dir +30 -> ${a30}, dir -30 -> ${am30} (nautical)`);
  check(a0 === 270, "shore-normal is 270 nautical", `${a0}`);
  check(a30 === 240 && am30 === 300, "oblique angles map symmetrically", `${a30} / ${am30}`);

  // ---- the ZIP is a real ZIP: signature, entry count, CRCs
  const enc = new TextEncoder();
  const zip = app.zipStore([
    { name: 'params.txt',  data: enc.encode(xb.params) },
    { name: 'bed.dep',     data: enc.encode(xb.bed) },
    { name: 'jonswap.txt', data: enc.encode(xb.jonswap) },
  ]);
  const dvz = new DataView(zip.buffer);
  const sig = dvz.getUint32(0, true);
  const eocdPos = zip.length - 22;
  const entries = dvz.getUint16(eocdPos + 10, true);
  const cdOffset = dvz.getUint32(eocdPos + 16, true);
  console.log(`zip: ${(zip.length / 1024).toFixed(1)} KB, signature 0x${sig.toString(16)}, ${entries} entries`);
  check(sig === 0x04034b50, "zip starts with a local file header", `0x${sig.toString(16)}`);
  check(entries === 3, "zip holds three files", `${entries}`);
  check(cdOffset > 0 && cdOffset < zip.length, "central directory offset is sane", `${cdOffset}`);

  // CRC of the first entry must match a recomputed CRC of params.txt
  const cNameLen = dvz.getUint16(26, true), cDataLen = dvz.getUint32(18, true);
  const cStored = dvz.getUint32(14, true);
  const dataStart = 30 + cNameLen;
  let c = 0xFFFFFFFF;
  const TBL = (() => { const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let x = n;
      for (let k = 0; k < 8; k++) x = (x & 1) ? (0xEDB88320 ^ (x >>> 1)) : (x >>> 1);
      t[n] = x >>> 0; } return t; })();
  for (let i = dataStart; i < dataStart + cDataLen; i++) c = TBL[(c ^ zip[i]) & 0xFF] ^ (c >>> 8);
  c = (c ^ 0xFFFFFFFF) >>> 0;
  check(c === cStored, "zip entry CRC is correct", `0x${c.toString(16)}`);

  if (process.env.XB_DUMP) {
    require('fs').writeFileSync(process.env.XB_DUMP, Buffer.from(zip));
    console.log(`wrote ${process.env.XB_DUMP}`);
  }
}

// ============================================================ a resize keeps the moved bed with the scene
// The coast's own layers (cross-shore, longshore, the grains' pickups) stretch with the canvas.
// Until 2026-11-17 they kept their old size: past the old edge nothing could move, and a resize
// mid-storm put the erosion 99 m seaward of the waterline instead of landward of it.
if (!process.env.SCORE) {
  const r = JSON.parse(app.run(`(() => {
    const W0 = width, H0 = height, keepM = morphGrid.slice(), keepL = longGrid.slice();
    morphGrid.fill(0); longGrid.fill(0);
    const gi = Math.floor(width * 0.6 / DEPO_CELL), gj = Math.floor(height * 0.5 / DEPO_CELL);
    morphGrid[gj * GW + gi] = -40; longGrid[gj * GW + gi] = 20;
    const at = (g) => { let m = 0, k = 0; for (let q = 0; q < g.length; q++) if (Math.abs(g[q]) > m) { m = Math.abs(g[q]); k = q; }
      return [((k % GW + 0.5) * DEPO_CELL) / width, ((Math.floor(k / GW) + 0.5) * DEPO_CELL) / height]; };
    const m0 = at(morphGrid);
    windowWidth = W0 + 270 + 360; windowHeight = H0 + 160; windowResized();
    const ok = morphGrid.length === GW * GH && longGrid.length === GW * GH && pickGrid.length === GW * GH;
    const m1 = at(morphGrid), l1 = at(longGrid);
    // a few steps on the new grid stay finite
    for (let i = 0; i < 5; i++) coastalStep();
    const fin = morphGrid.every(Number.isFinite) && longGrid.every(Number.isFinite);
    windowWidth = W0 + 270; windowHeight = H0; windowResized();
    morphGrid.fill(0); longGrid.fill(0);
    if (keepM.length === morphGrid.length) { morphGrid.set(keepM); longGrid.set(keepL); }
    return JSON.stringify({ ok, fin, m0, m1, l1 }); })()`));
  const same = (a, b) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
  check(r.ok && r.fin && same(r.m0, r.m1) && same(r.m0, r.l1), "a resize stretches the coast's moved bed with the scene",
        `layers sized ${r.ok}, finite ${r.fin}; mark at ${r.m0.map(v => v.toFixed(3)).join(",")} -> ${r.m1.map(v => v.toFixed(3)).join(",")} (cross-shore), ${r.l1.map(v => v.toFixed(3)).join(",")} (longshore)`);
}

// ============================================================ items from the 2026-11-17 stress test
if (!process.env.SCORE) {
  const r = JSON.parse(app.run(`(() => {
    const out = {};
    const keep = { c: Object.assign({}, conditions), y: modelYears, morph: morphGrid.slice(), long: longGrid.slice(), obs: obstacles.slice(),
                   bp: JSON.stringify(bedPoints), xs: JSON.stringify(bedXSections), seed: bedSeedD50 };
    // 30: bins heading out to sea are left out, the rest renormalised
    Object.assign(conditions, { Hs: 1.5, Tp: 9, dirDeg: 80, spreadDeg: 45, waterLevel: 0 });
    const comps = buildComponents();
    out.bins = { n: comps.length, max: Math.max(...comps.map(c => Math.abs(c.dirDeg))), w: comps.reduce((a, c) => a + c.weight, 0) };
    // 29: CERC with its sqrt(g)
    out.cerc = cercQ(1, Math.PI / 4) / ((CERC_K / (16 * (CERC_S - 1))) * Math.sqrt(GRAV / breakerGamma));
    // 17: one long step and many short ones give the same bed (substeps inside advanceBed)
    Object.assign(conditions, { Hs: 3.4, Tp: 12, dirDeg: -28, spreadDeg: 18, waterLevel: 0.8 });
    obstacles.length = 0; solidMaskDirty = true; resetMorphology(); waveFieldStep();
    // what the storm cuts, in m3 per metre of shore (the measure the bug showed in)
    const cut = () => { let v = 0; for (let q = 0; q < morphGrid.length; q++) if (morphGrid[q] < 0) v -= morphGrid[q]; return v * M_PER_BED_UNIT * (DEPO_CELL * REACH_CROSSSHORE / width) / GH; };
    const snapM = morphGrid.slice(), snapL = longGrid.slice();
    advanceBed(24 * 3600); const cOne = cut();
    morphGrid.set(snapM); longGrid.set(snapL);
    for (let k = 0; k < 96; k++) advanceBed(900); const cFine = cut();     // quarter-hour steps
    morphGrid.set(snapM); longGrid.set(snapL);
    morphologyStep(24 * 3600); const cRaw = cut();          // one step with no substeps, as it was
    out.step = { one: cOne, fine: cFine, raw: cRaw };
    // 28: D50 moved during a run leaves the bed; clear builds it for the new grain size
    Object.assign(conditions, keep.c); resetMorphology();
    modelYears = 1; const z0 = bedZ(width * 0.5, height * 0.5);
    conditions.d50 = 0.8; const z1 = bedZ(width * 0.5, height * 0.5);
    resetMorphology(); const z2 = bedZ(width * 0.5, height * 0.5);
    out.d50 = { kept: z1 === z0, rebuilt: z2 !== z0 };
    conditions.d50 = keep.c.d50; resetMorphology();
    // 16: drawing a bed after a run finds the waterline again
    shoreRefAt(0); const ref0 = shoreRef && shoreRef[100];
    bedPoints = [{ x: width * 0.3, z: -60 }, { x: width * 0.6, z: 40 }]; rebuildUserBedGrid();
    shoreRefAt(0); const ref1 = shoreRef && shoreRef[100];
    out.anchor = { before: ref0, after: ref1 };
    bedPoints = JSON.parse(keep.bp); bedXSections = JSON.parse(keep.xs); rebuildUserBedGrid();
    // 35: a turned nourishment puts its sand inside its outline
    morphGrid.fill(0);
    obstacles.length = 0; obstacles.push({ type: 'rect', kind: 'nourish', x: width * 0.7, y: height * 0.5, w: 200, h: 30, rotation: 45, clips: [{ start: 0, dur: 1e6 }] });
    applyNourishment(86400 * 30);
    let inside = 0, outside = 0; const a = -45 * Math.PI / 180;
    for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) { const v = morphGrid[gy * GW + gx]; if (!v) continue;
      const dx = (gx + 0.5) * DEPO_CELL - width * 0.7, dy = (gy + 0.5) * DEPO_CELL - height * 0.5;
      const rx = dx * Math.cos(a) - dy * Math.sin(a), ry = dx * Math.sin(a) + dy * Math.cos(a);
      if (Math.abs(rx) <= 100 + 3 && Math.abs(ry) <= 15 + 3) inside++; else outside++; }
    out.nourish = { inside, outside };
    // 37: R restarts the model year
    modelYears = 3; model.restart(); out.year = modelYears;
    Object.assign(conditions, keep.c); modelYears = keep.y; morphGrid.set(keep.morph); longGrid.set(keep.long);
    obstacles.length = 0; for (const o of keep.obs) obstacles.push(o); solidMaskDirty = true; bedSeedD50 = keep.seed;
    return JSON.stringify(out); })()`));
  check(r.bins.max < 90 && Math.abs(r.bins.w - 1) < 1e-9 && r.bins.n < 7, "wave bins heading out to sea are left out", `${r.bins.n} bins kept, widest ${r.bins.max.toFixed(1)} deg, weights ${r.bins.w.toFixed(4)}`);
  check(Math.abs(r.cerc - 1) < 1e-9, "CERC carries its sqrt(g)", `ratio to the full formula ${r.cerc.toFixed(6)}`);
  // within 6%: 1 h steps are themselves about 4% short of the converged cut
  check(Math.abs(r.step.one / r.step.fine - 1) < 0.06, "a day of storm in one frame cuts what quarter-hour steps cut",
        `${r.step.one.toFixed(2)} vs ${r.step.fine.toFixed(2)} m3/m (one unsplit step, as before: ${r.step.raw.toFixed(2)})`);
  check(r.d50.kept && r.d50.rebuilt, "D50 moved during a run leaves the bed, and clear builds it for the new sand", JSON.stringify(r.d50));
  check(r.anchor.before !== r.anchor.after, "a bed drawn after a run moves the waterline the target hangs from", `${r.anchor.before} -> ${r.anchor.after} px`);
  check(r.nourish.inside > 0 && r.nourish.outside === 0, "a turned nourishment lands inside its outline", `${r.nourish.inside} cells inside, ${r.nourish.outside} outside`);
  check(r.year === 0, "R puts the model year back to the start", `year ${r.year}`);
}

// ============================================================ Brad's decisions, 2026-11-18
// Items 31 (surge vs SLR), 33 (grain size), 34 (breaking energy) and the frame-time cache.
if (!process.env.SCORE) {
  const r = JSON.parse(app.run(`(() => {
    const out = {};
    const keep = { c: Object.assign({}, conditions), y: modelYears, morph: morphGrid.slice(), long: longGrid.slice(), obs: obstacles.slice(), seed: bedSeedD50 };
    obstacles.length = 0; solidMaskDirty = true;
    const cut = () => { let v = 0; for (let q = 0; q < morphGrid.length; q++) if (morphGrid[q] < 0) v -= morphGrid[q]; return v * M_PER_BED_UNIT * (DEPO_CELL * REACH_CROSSSHORE / width) / GH; };
    const run = (c, days, n) => { Object.assign(conditions, c); for (let k = 0; k < n; k++) { waveFieldStep(); morphologyStep(days * 86400 / n); } };
    const base = { Tp: 8, dirDeg: 0, spreadDeg: 0, d50: 0.3, slr: 0 };
    // 31: a surge under small waves cuts nothing; SLR does; after a storm surge calm brings sand back
    Object.assign(conditions, base, { Hs: 0.6, waterLevel: 2.0 }); resetMorphology();
    run({}, 10, 40); out.surge = cut();
    Object.assign(conditions, base, { Hs: 0.6, waterLevel: 0.5, slr: 0.5 }); resetMorphology();
    run({}, 30, 120); out.slr = cut();
    Object.assign(conditions, base, { Hs: 3.4, Tp: 12, waterLevel: 0.8 }); resetMorphology();
    run({}, 2, 48); out.storm = cut();
    run({ Hs: 0.9, Tp: 9, waterLevel: 0 }, 60, 240); out.after = cut();
    // 33: the storm terrace steepens with the grain size
    out.sFine = terraceSlope(deanA(0.3)); out.sCoarse = terraceSlope(deanA(0.5));
    // 34: the drift reads the breaker height at its peak, seaward of the first breaking cell
    Object.assign(conditions, base, { Hs: 3.4, Tp: 12, dirDeg: -28, spreadDeg: 18, waterLevel: 0.8 });
    waveBreaking.fill(0); for (let k = 0; k < 3; k++) { waveFieldStep(); applyField(); } computeLongshore();
    const jm = NY >> 1; let peak = 0;
    for (let i = 1; i <= NX; i++) { const q = IX(i, jm); if (waveH[q] > peak) peak = waveH[q]; if (waveBreaking[q]) break; }
    out.hb = { Hb: HbAt[jm], peak, Hs: conditions.Hs };
    // frame-time cache: the default bed is the same with the cache as worked out fresh
    bedSeedD50 = 0.3; let worst = 0;
    for (let x = 0; x <= width; x += 7.3) { const A = deanA(0.3); worst = Math.max(worst, Math.abs(defaultCoastalBedZ(x, 10) - defaultBedProfile(x, A))); }
    out.cache = worst;
    Object.assign(conditions, keep.c); modelYears = keep.y; morphGrid.set(keep.morph); longGrid.set(keep.long);
    obstacles.length = 0; for (const o of keep.obs) obstacles.push(o); solidMaskDirty = true; bedSeedD50 = keep.seed; shoreRef = null; shoreLive = null;
    return JSON.stringify(out); })()`));
  check(r.surge < 0.5, "a surge under small waves leaves the beach alone (a surge is not a sea-level rise)", `2 m surge, 0.6 m waves, 10 days: ${r.surge.toFixed(2)} m3/m cut`);
  check(r.slr > 1, "sea-level rise moves the beach", `0.5 m SLR, 30 days: ${r.slr.toFixed(2)} m3/m cut`);
  check(r.storm > 5 && r.after < 0.5 * r.storm, "a storm on a surge cuts the beach, and calm afterward brings most of it back",
        `2 storm days on 0.8 m: ${r.storm.toFixed(1)} m3/m; after 60 days of swell at datum: ${r.after.toFixed(1)}`);
  check(r.sCoarse > r.sFine && Math.abs(r.sFine - 0.023) < 1e-9, "the storm terrace is steeper on coarse sand", `0.3 mm ${r.sFine.toFixed(4)}, 0.5 mm ${r.sCoarse.toFixed(4)}`);
  check(Math.abs(r.hb.Hb - r.hb.peak) < 1e-6 && r.hb.Hb > 0.9 * r.hb.Hs, "the drift takes the breaker height at its peak, before breaking takes height off",
        `Hb ${r.hb.Hb.toFixed(2)} m, peak ${r.hb.peak.toFixed(2)} m, offshore ${r.hb.Hs} m`);
  check(r.cache < 1e-9, "the cached default bed is the bed worked out fresh", `largest difference ${r.cache.toExponential(1)}`);
}

// ============================================================ the grains move sand, they do not make it
// With the particles on, a grain takes its sand from where the waves stir the bed and puts the
// same down where it settles. Until 2026-11-17 grains appeared from nothing and every one
// that settled added sand: the default calm beach silted up in about 5 minutes of real time.
// 100 model days of the calm default, the page's own frame loop, particles running.
if (!process.env.SCORE) {
  const r = JSON.parse(app.run(`(() => {
    const keep = { c: Object.assign({}, conditions), r: modelDaysPerSec, y: modelYears, paused, dt: globalThis.deltaTime,
                   depo: depoGrid.slice(), pick: pickGrid.slice(), morph: morphGrid.slice(), long: longGrid.slice() };
    Object.assign(conditions, { Hs: 1.2, Tp: 8, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
    obstacles.length = 0; solidMaskDirty = true;
    modelDaysPerSec = 30; globalThis.deltaTime = 16.7; paused = false;
    const total = () => { let s = 0; for (let k = 0; k < depoGrid.length; k++) s += depoGrid[k] + pickGrid[k] + morphGrid[k] + longGrid[k];
      for (const q of particles) s += q.load || 0; return s; };
    const shore = () => { let s = 0, n = 0; for (let j = 5; j <= NY - 5; j++) { const x = shorelineXPx(Math.round(j * cellH / DEPO_CELL), false); if (x != null) { s += x; n++; } } return n ? s / n : NaN; };
    const a = total(), s0 = shore();
    let frames = 0; const y0 = modelYears;
    while ((modelYears - y0) * 365 < 100) { draw(); frames++; }
    const b = total(), s1 = shore();
    const toM3 = M_PER_BED_UNIT * (DEPO_CELL * REACH_CROSSSHORE / width) * (DEPO_CELL * REACH_ALONGSHORE / height) / REACH_ALONGSHORE;
    let moved = 0; for (let k = 0; k < pickGrid.length; k++) moved += Math.max(0, -(pickGrid[k] - keep.pick[k]));
    // grain sand left on cells that are dry now (above the water): there should be none
    let dry = 0;
    for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) {
      const k = gy * GW + gx, x = (gx + 0.5) * DEPO_CELL, y = (gy + 0.5) * DEPO_CELL;
      if (bedMeters(x, y) > conditions.waterLevel + 0.05) dry = Math.max(dry, (depoGrid[k] - keep.depo[k]) * M_PER_BED_UNIT);
    }
    const out = { frames, drift: (b - a) * toM3, moved: moved * toM3, shoreM: (s1 - s0) * REACH_CROSSSHORE / width, dry };
    Object.assign(conditions, keep.c); modelDaysPerSec = keep.r; modelYears = keep.y; paused = keep.paused; globalThis.deltaTime = keep.dt;
    depoGrid.set(keep.depo); pickGrid.set(keep.pick); morphGrid.set(keep.morph); longGrid.set(keep.long);
    return JSON.stringify(out); })()`));
  console.log(`grains, 100 calm days (${r.frames} frames): sand made ${r.drift.toFixed(4)} m3 per metre of shore, picked up ${r.moved.toFixed(2)}, waterline moved ${r.shoreM.toFixed(2)} m`);
  check(Math.abs(r.drift) < 0.01 && r.moved > 0.1, "the grains move sand and make none", `${r.drift.toFixed(4)} m3/m made while moving ${r.moved.toFixed(2)} m3/m`);
  check(Math.abs(r.shoreM) < 2, "the calm beach keeps its waterline with the grains running", `${r.shoreM.toFixed(2)} m in 100 days`);
  check(r.dry < 0.02, "grains settle in the water, not on the dry beach", `tallest new deposit on a dry cell ${r.dry.toFixed(3)} m`);
}

// ============================================================ the simulation actually runs
{
  app.setPaused(false);
  const frames = 60;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < frames; i++) app.draw();
  const msPerFrame = Number(process.hrtime.bigint() - t0) / 1e6 / frames;
  app.setPaused(true);

  const st = app.getState();
  let badBed = 0;
  for (let i = 0; i < st.morph.length; i++) if (!isFinite(st.morph[i])) badBed++;
  let badQ = 0;
  for (let i = 0; i < st.qLong.length; i++) if (!isFinite(st.qLong[i])) badQ++;
  const finiteH = Array.prototype.every.call(st.H, isFinite);

  console.log(`sim: ${frames} unpaused frames, ${msPerFrame.toFixed(2)} ms/frame ` +
              `(${(1000 / msPerFrame).toFixed(0)} fps), bed ${badBed} non-finite, q ${badQ}, H finite ${finiteH}`);
  check(badBed === 0, "bed stays finite while the simulation runs", `${badBed} cells`);
  check(badQ === 0, "longshore flux stays finite", `${badQ} cells`);
  check(finiteH, "wave field stays finite", "all cells");
  // A regression tripwire, not a claim of 60 fps. The recorded cost after the swarm fixes is
  // ~38 ms. Reaching 16.67 would need a coarser morphology grid or a slower model time --
  // a fidelity trade, not an optimisation, so it is left as a decision rather than assumed.
  // Re-recorded 2026-11-18 on the test machine after the frame-time pass (Dean A and the
  // default bed cached, one wavenumber solve per frame): about 55 ms, from about 110. The 38 ms
  // above was measured on a faster machine and this check had failed here since.
  check(msPerFrame < 70, "frame time no worse than the recorded 55 ms", `${msPerFrame.toFixed(2)} ms`);
}

// ============================================================ precision dump
if (process.env.PRECISION_DUMP) {
  const fs = require('fs');
  app.resetMorph();
  // Particle deposition is random, so it must be cleared or the dump differs run to run and
  // the metric measures noise instead of the code change.
  // Through app.getState(): this file's scope is not the page's, so a bare `depoGrid` here
  // is always undefined. Until 2026-11-14 these two lines tested exactly that and silently
  // did nothing, and the probes ran on a bed with lumps of particle deposit up to 0.5 m high.
  { const s0 = app.getState();
    if (!s0.depo || !s0.P || !s0.pick) { console.error("FAIL: cannot reach the deposit grid, the grains' pickup layer or the particles to clear them"); process.exit(1); }
    s0.depo.fill(0); s0.pick.fill(0); s0.P.length = 0; }
  for (let i = 0; i < 4; i++) app.morphStep(86400 * 5);   // give the bed something to draw
  app.rUpdateBedBuffer();
  {
    const st = app.getState();
    let s = 0;
    for (let i = 0; i < st.morph.length; i++) s += st.morph[i];
    let s2 = 0;
    if (st.depo) for (let i = 0; i < st.depo.length; i++) s2 += st.depo[i];
    const probe = [];
    for (let x = 100; x < 1200; x += 250) probe.push(app.bedZ(x, 400).toFixed(4));
    console.log("  diag bed sum " + s.toFixed(2) + " depo " + s2.toFixed(2) +
                " bar " + Number(st.bar).toFixed(3) + " storm " + Number(st.storm).toFixed(4) +
                " probe " + probe.join(","));
  }
  const g = app.bedSurfaceRef();
  if (!g || !g._buf) { console.error('no rasterized bedSurface'); process.exit(1); }
  fs.writeFileSync(process.env.PRECISION_DUMP, Buffer.from(g._buf.buffer));
  console.log("precision dump -> " + process.env.PRECISION_DUMP + " " + g.width + "x" + g.height);
}


// ============================================================ precision probes
// --- Storm sand budget, every row including the off-canvas edge row.
// The calm conservation check above passed for months while the last grid row ran away in a
// storm: morphZ() read zero past the outermost cell centre, so that row never saw its own
// change, kept relaxing until its eroding cells hit the clamp, and then gained sand without
// limit. Half of it leaked into the alongshore-mean profile the precision score reads.
// Not run while scoring: the calm probes below read the storm intensity left by the last
// morphology step, so a storm run placed here would change what they measure.
if (!process.env.SCORE) {
  const condKeep = Object.assign({}, app.cond);
  const morphKeep = Float32Array.from(app.getState().morph);
  // On a bed without particle deposit, put back afterwards. The particles are seeded at
  // random outside a score run, so with their deposit left in, the numbers below changed
  // from run to run (the sand missing from the dune read 29.1, 29.4 and 31.7 m2/m), and
  // once in four runs a lump near the berm top gave the wind rule something to fill on a
  // bed that had never been cut.
  const depoNow = app.getState().depo;
  if (!depoNow) { console.error("FAIL: cannot reach the deposit grid"); process.exit(1); }
  const depoKeep = Float32Array.from(depoNow);
  depoNow.fill(0);
  // and the hollows the grains left where they picked their sand up
  const pickNow = app.getState().pick;
  if (!pickNow) { console.error("FAIL: cannot reach the grains' pickup layer"); process.exit(1); }
  const pickKeep = Float32Array.from(pickNow);
  pickNow.fill(0);
  const stormDays = runProfile(STORM_COND, 10, true);
  const g = app.getState().morph, gw = D.gw, gh = D.gh;
  const cellM = (D.cross / width) * 4;
  let worstNet = 0, moved = 0, edgeGap = 0;
  for (let r = 0; r < gh; r++) {
    let net = 0, pos = 0;
    for (let c = 0; c < gw; c++) { const v = g[r * gw + c]; net += v; if (v > 0) pos += v; }
    if (Math.abs(net) > Math.abs(worstNet)) worstNet = net;
    moved = Math.max(moved, pos);
  }
  for (let c = 0; c < gw; c++) {
    edgeGap = Math.max(edgeGap, Math.abs(g[(gh - 1) * gw + c] - g[(gh - 2) * gw + c]));
  }
  const toM2 = D.mpbu * cellM;
  check(moved * toM2 > 5, "a 10-day storm moves sand", `${(moved * toM2).toFixed(1)} m2 per metre of shore`);
  // 0.05 m2/m is a seven-hundredth of what a row moves; float32 accumulation over 400 steps
  // measures about a thousandth of that.
  check(Math.abs(worstNet) * toM2 < 0.05, "a storm neither makes nor loses sand in any row",
        `worst row net ${(worstNet * toM2).toFixed(4)} m2/m`);
  check(edgeGap * D.mpbu < 0.25, "the off-canvas edge row follows its neighbour in a storm",
        `largest gap ${(edgeGap * D.mpbu).toFixed(3)} m`);
  // One water level. The same storm must leave the same profile whether the surge was
  // already up when the bed was reset (how the precision score runs it) or arrived on a
  // beach set up in calm (how the page runs it). Until 2026-11-14 the target stayed hung
  // from the water level at reset, and the two disagreed.
  const calmFirst = runProfile(STORM_COND, 10, true,
    Object.assign({}, STORM_COND, { Hs: 1.2, Tp: 8.0, waterLevel: 0 }))[9];
  let setupGap = 0;
  for (let i = 0; i < calmFirst.length; i++) setupGap = Math.max(setupGap, Math.abs(calmFirst[i] - stormDays[9][i]));
  check(setupGap < 0.02, "a storm leaves the same profile whether the surge came before or after the reset",
        `largest difference ${setupGap.toFixed(3)} m`);
  // The dune feeds the beach: the scarp is further inland on day 10 than on day 1. Without
  // the slump the cut stops where the waves stop reaching and the storm runs out of sand.
  // Profiles are sampled every 5 m; the landward limit is the last point cut by over 5 cm.
  const scarpAt = (prof) => { let k = -1; for (let i = 0; i < prof.length; i++) if (prof[i] < -0.05) k = i; return k * 5; };
  const scarp1 = scarpAt(stormDays[0]), scarp10 = scarpAt(stormDays[9]);
  check(scarp10 - scarp1 >= 10, "the scarp retreats into the dune through a storm",
        `x ${scarp1} m on day 1, ${scarp10} m on day 10`);
  // --- Dune recovery. The bed is as the 10-day storm left it. Wind moves sand from the dry
  // beach to the cut dune, in calm only, and the beach is refilled from the nearshore.
  {
    const rowMid = Math.floor(gh / 2);
    // Sand missing from what was dune to begin with (bed without the morphology layer above
    // the calm berm top, 1.5 m), in m2 per metre of shore, on the middle row.
    const duneMissing = () => {
      let t = 0;
      for (let c = 0; c < gw; c++) {
        const mz = g[rowMid * gw + c] * D.mpbu;
        const z = app.bedZ((c + 0.5) * 4, (rowMid + 0.5) * 4) * D.mpbu;
        if (mz < 0 && z - mz > 1.5) t -= mz * cellM;
      }
      return t;
    };
    const rowNetNow = () => { let w = 0; for (let r = 0; r < gh; r++) { let n = 0; for (let c = 0; c < gw; c++) n += g[r * gw + c]; if (Math.abs(n) > Math.abs(w)) w = n; } return w * toM2; };
    const afterStorm = Float32Array.from(g);
    const missing0 = duneMissing();
    const rateKeep = app.getDuneRate();

    // Calm, two years, at 10 m3/m/yr and then the same from the same bed with the wind off.
    const calmYears = (rate) => {
      g.set(afterStorm); app.setDuneRate(rate);
      Object.assign(app.cond, { Hs: 1.2, Tp: 8.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
      if (app.waveFieldStep) app.waveFieldStep(0.1);
      if (app.computeBarDist) app.computeBarDist();
      for (let k = 0; k < 365; k++) app.morphStep(2 * 86400);
      return { missing: duneMissing(), net: rowNetNow() };
    };
    const off = calmYears(0), on = calmYears(10);
    console.log(`dune: ${missing0.toFixed(1)} m2/m missing after the storm; after 2 calm years ${off.missing.toFixed(1)} with the wind off, ${on.missing.toFixed(1)} at 10 m3/m/yr`);
    // Under storm waves the wind rule does nothing. Tested from the bed two calm years leave
    // with the wind off (beach rebuilt, dune still short), under 2 m waves with no surge, so
    // that there is a dry beach to take sand from. Straight after the big storm there is not,
    // and the rule would do nothing whether it was switched off for storms or not.
    const stormDays30 = (rate) => {
      calmYears(0); app.setDuneRate(rate);
      Object.assign(app.cond, { Hs: 2.0, Tp: 9.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
      if (app.waveFieldStep) app.waveFieldStep(0.1);
      if (app.computeBarDist) app.computeBarDist();
      for (let k = 0; k < 120; k++) app.morphStep(86400 / 4);
      return Float32Array.from(g);
    };
    const sOff = stormDays30(0), sOn = stormDays30(30);
    let stormGap = 0;
    for (let i = 0; i < g.length; i++) stormGap = Math.max(stormGap, Math.abs(sOn[i] - sOff[i]));
    check(stormGap === 0, "the dune does not rebuild while storm waves are running", `largest difference from the wind off ${(stormGap * D.mpbu).toFixed(4)} m`);

    // Most of what the storm took from the dune's footprint comes back without wind: calm
    // waves rebuild the beach up to the berm top, 1.5 m, and that covers the scarp. What is
    // left is the dune above the berm top, which only the wind can reach. So the test is
    // that the wind returns most of what the waves leave, and that the waves alone do not.
    check(off.missing > 2 && on.missing < 0.25 * off.missing, "wind rebuilds a cut dune in calm, and waves alone do not",
          `${off.missing.toFixed(1)} m2/m still missing with the wind off, ${on.missing.toFixed(1)} with it on`);
    check(Math.abs(on.net) < 0.05, "dune recovery neither makes nor loses sand in any row", `worst row net ${on.net.toFixed(4)} m2/m`);

    // A dune that was never cut does not grow: from a fresh bed the wind changes nothing.
    // Under calm conditions, set here: under the storm conditions the last check left behind
    // the wind is off and this would pass whatever the rule did.
    const fresh = (rate) => { app.resetMorph(); app.setDuneRate(rate);
      Object.assign(app.cond, { Hs: 1.2, Tp: 8.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
      if (app.waveFieldStep) app.waveFieldStep(0.1);
      for (let k = 0; k < 100; k++) app.morphStep(5 * 86400); return Float32Array.from(g); };
    const freshOff = fresh(0), freshOn = fresh(30);
    let grown = 0;
    for (let i = 0; i < g.length; i++) grown = Math.max(grown, Math.abs(freshOn[i] - freshOff[i]));
    check(grown === 0, "a dune that was never cut does not grow", `largest difference from the wind off ${(grown * D.mpbu).toExponential(2)} m`);

    // Swell flattens the bump a sea of the same height leaves offshore. From the bed the
    // storm left, 250 days of 0.9 m waves at 6 s and at 9 s, wind off. Measured as the highest
    // point of the deposit more than 100 m offshore of the calm waterline, middle row.
    // Not the volume out there: with the wind off the dune's sand has nowhere to go back to,
    // and it ends up as an even layer a few centimetres thick over the whole active profile,
    // which reaches further out under swell. What the short sea cannot do is level the bump
    // at the edge of its reach.
    const bumpOffshore = (Tp) => {
      g.set(afterStorm); app.setDuneRate(0);
      Object.assign(app.cond, { Hs: 0.9, Tp: Tp, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
      if (app.waveFieldStep) app.waveFieldStep(0.1);
      if (app.computeBarDist) app.computeBarDist();
      for (let k = 0; k < 250; k++) app.morphStep(86400);
      const xS = app.shoreRef(rowMid);
      let t = 0;
      for (let c = 0; c < gw; c++) {
        const Y = (xS - (c + 0.5) * 4) * (D.cross / width);
        if (Y > 100) t = Math.max(t, g[rowMid * gw + c] * D.mpbu);
      }
      return t;
    };
    const sea = bumpOffshore(6), swell = bumpOffshore(9);
    console.log(`recovery: highest deposit more than 100 m offshore after 250 days of 0.9 m waves: ${sea.toFixed(3)} m at 6 s, ${swell.toFixed(3)} m at 9 s`);
    check(swell < 0.6 * sea, "long swell flattens the storm deposit that a short sea leaves offshore", `${swell.toFixed(3)} against ${sea.toFixed(3)} m`);
    app.setDuneRate(rateKeep);
  }
  Object.assign(app.cond, condKeep);
  if (app.waveFieldStep) app.waveFieldStep(0.1);
  if (app.computeBarDist) app.computeBarDist();
  app.morphStep(1e-6);                       // puts the storm intensity back to these conditions
  app.getState().morph.set(morphKeep);
  depoNow.set(depoKeep);
  pickNow.set(pickKeep);
}

if (process.env.SCORE) {
  const fs = require("fs");
  const out = {};
  // Start from a clean, reproducible bed: residual deposition from earlier checks would
  // otherwise leak into every probe.
  // Through app.getState(): this file's scope is not the page's, so a bare `depoGrid` here
  // is always undefined. Until 2026-11-14 these two lines tested exactly that and silently
  // did nothing, and the probes ran on a bed with lumps of particle deposit up to 0.5 m high.
  { const s0 = app.getState();
    if (!s0.depo || !s0.P || !s0.pick) { console.error("FAIL: cannot reach the deposit grid, the grains' pickup layer or the particles to clear them"); process.exit(1); }
    s0.depo.fill(0); s0.pick.fill(0); s0.P.length = 0; }

  // --- calm drift: an equilibrium-seeded bed must not move at all under calm water
  {
    Object.assign(app.cond, { Hs: 0.6, Tp: 6.0, dirDeg: 0, spreadDeg: 0,
                              waterLevel: 0, slr: 0, d50: 0.30, slope: 0.020 });
    app.obstacles.length = 0; app.buildSolid();
    app.resetMorph(); app.setYear(0);
    app.waveFieldStep(); app.barDist();
    // Disequilibrium BEFORE anything moves: z - equilibriumZ at every active cell.
    {
      const gd0 = app.gridDims();
      const A0 = app.deanA(app.cond.d50);
      let worst = 0, worstY = 0, sum = 0, n = 0;
      for (let gy = 0; gy < gd0.GH; gy++) {
        const xShore = app.shoreRef(gy);          // shoreRefAt takes a GRID row, not a pixel row
        if (xShore === null) continue;
        for (let gx = 0; gx < gd0.GW; gx++) {
          const px = (gx + 0.5) * 4, py = (gy + 0.5) * 4;
          const z = app.bedZ(px, py) * app.dims.mpbu;
          const Y = (xShore - px) * (app.dims.cross / 1200);
          const zeq = app.eq(Y, app.getState().storm, A0);
          if (z > 1.5) continue;          // same dune exclusion morphologyStep uses
          const u = z - zeq;
          sum += u * u; n++;
          if (Math.abs(u) > Math.abs(worst)) { worst = u; worstY = Y; }
        }
      }
      out.init_diseq_max = +worst.toFixed(4);
      out.init_diseq_at_Y = +worstY.toFixed(1);
      out.init_diseq_rms = +Math.sqrt(sum / Math.max(n, 1)).toFixed(4);
      // shape of u along the profile: is it constant (datum), or growing offshore (A mismatch)?
      {
        const gy3 = Math.max(1, Math.floor(gd0.GH / 2));
        const xS = app.shoreRef(gy3);
        const mpp = app.dims.cross / 1200;
        const samp = [];
        for (let Yt of [0, 25, 60, 100, 160, 240, 340, 400]) {
          const px = xS - Yt / mpp, py = (gy3 + 0.5) * 4;
          const z = app.bedZ(px, py) * app.dims.mpbu;
          samp.push(Yt + ":" + (z - app.eq(Yt, app.getState().storm, A0)).toFixed(3));
        }
        out.diseq_shape = samp.join(" ");
      }
      out.init_diseq_n = n;
    }
    const snap = () => { const mm = app.getState().morph; let t = 0;
      for (let i = 0; i < mm.length; i++) t += mm[i]; return t; };
    for (let k = 0; k < 20; k++) app.morphStep(86400 * 5);
    const settle_sum = snap();
    const settleMap = Float32Array.from(app.getState().morph);
    for (let k = 0; k < 20; k++) app.morphStep(86400 * 5);   // second 100 days
    const m = app.getState().morph;
    // Ongoing drift: how much moves in the SECOND 100 days. A settling transient shows up in
    // the first window and should be near zero here if the bed is genuinely at equilibrium.
    out.calm_late_max = +((() => {
      const mm = app.getState().morph; let mx = 0;
      for (let i = 0; i < mm.length; i++) mx = Math.max(mx, Math.abs(mm[i] - settleMap[i]));
      return mx * app.dims.mpbu;
    })()).toFixed(5);
    const gd = app.gridDims();
    let maxd = 0, mi = -1;
    for (let i = 0; i < m.length; i++) if (Math.abs(m[i]) > maxd) { maxd = Math.abs(m[i]); mi = i; }
    out.calm_drift = maxd * app.dims.mpbu;
    if (mi >= 0) {
      const gx = mi % gd.GW, gy = (mi / gd.GW) | 0;
      out.calm_at = { gx, gy, xm: +(gx * 4 * (app.dims.cross / 1200)).toFixed(1) };
      const bits = [];
      for (let s2 = 0; s2 <= 6; s2++) {
        const ii = Math.min(gd.GW - 1, gx - 20 + s2 * 8);
        bits.push((m[gy * gd.GW + ii] * app.dims.mpbu).toFixed(3));
      }
      out.calm_profile = bits.join(",");
      const top = [];
      for (let i = 0; i < m.length; i++) top.push([Math.abs(m[i]), i]);
      top.sort((a, b) => b[0] - a[0]);
      const mpp = app.dims.cross / 1200;   // metres per pixel
      out.calm_top5 = top.slice(0, 5).map(([v, i2]) => {
        const gx2 = i2 % gd.GW;
        const xm2 = gx2 * 4 * mpp;
        const xShore = app.shoreRef(Math.max(1, Math.min(gd.GH - 1, ((i2 / gd.GW) | 0)) + 0.5) * 4);
        return { xm: +xm2.toFixed(1), Y: +((xShore - gx2 * 4) * mpp).toFixed(1),
                 dz: +(m[i2] * app.dims.mpbu).toFixed(4) };
      });
    }
  }

  // --- shoaling exponent against Green's law
  {
    const wave = [];
    const g = app.gridDims();
    const j = Math.max(2, Math.floor(g.NY / 2));
    for (let i = 2; i < g.NX - 1; i++) {
      const w = app.waveAt(i, j);
      if (w.breaking) continue;
      if (w.depth < 0.8 || w.depth > 5.0) continue;
      if (!(w.H > 0)) continue;
      wave.push([Math.log(w.depth), Math.log(w.H)]);
    }
    if (wave.length > 20) {
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (const [x, y] of wave) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
      const n = wave.length;
      out.shoaling_exp = (n * sxy - sx * sy) / (n * sxx - sx * sx);
      out.shoaling_n = n;
    } else {
      out.shoaling_exp = null; out.shoaling_n = wave.length;
    }

    // Flux conservation: in the absence of breaking, H^2 * Cg * cos(theta) must be the same
    // at every cell along a column. That is the invariant the march claims to conserve, and
    // its exact value is known (constant), so the spread measures how well it is honoured.
    const flux = [];
    for (let i = 2; i < g.NX - 1; i++) {
      const w = app.waveAt(i, j);
      if (w.breaking || w.depth < 0.8 || !(w.H > 0)) continue;
      // Dissipation is exp(-(gamma*h/Hrms)^2), so it is only negligible well below the cap.
      // A cell flagged non-breaking can still be dissipating, which would rightly break flux
      // conservation -- exclude the near-breaker band so the probe tests the shoaling march
      // and not the breaking model.
      if (w.H > 0.70 * 0.78 * w.depth) continue;
      flux.push(w.H * w.H * app.groupVel(app.cond.Tp, w.depth));
    }
    if (flux.length > 20) {
      const mean = flux.reduce((a, b) => a + b, 0) / flux.length;
      const sd = Math.sqrt(flux.reduce((a, b) => a + (b - mean) ** 2, 0) / flux.length);
      out.flux_resid = sd / Math.max(Math.abs(mean), 1e-9);
      out.flux_n = flux.length;
    } else {
      out.flux_resid = null; out.flux_n = flux.length;
    }
  }

  // --- CERC: Q must be proportional to sin(2*alpha)
  {
    const ang = [], q = [];
    Object.assign(app.cond, { Hs: 1.5, Tp: 8.0, spreadDeg: 0, waterLevel: 0 });
    for (let a = 5; a <= 40; a += 5) {
      app.cond.dirDeg = a;
      app.waveFieldStep(); app.barDist();
      app.computeLongshore();
      ang.push(Math.sin(2 * a * Math.PI / 180));
      q.push(Math.abs(app.getState().qPeak || 0));
    }
    const n = q.length;
    const mq = q.reduce((s, v) => s + v, 0) / n;
    let ss = 0, st = 0, sq = 0;
    for (let i = 0; i < n; i++) { ss += (ang[i] - ang.reduce((s, v) => s + v, 0) / n) ** 2; }
    // fit q = k * sin(2a) through the origin
    const k = q.reduce((s, v, i) => s + v * ang[i], 0) / Math.max(ang.reduce((s, v) => s + v * v, 0), 1e-9);
    for (let i = 0; i < n; i++) { const pred = k * ang[i]; st += (q[i] - mq) ** 2; sq += (q[i] - pred) ** 2; }
    out.cerc_r2 = st > 0 ? 1 - sq / st : 1;
  }

  // --- volume conservation under cross-shore transport
  {
    Object.assign(app.cond, { Hs: 1.2, Tp: 8.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
    app.resetMorph(); app.waveFieldStep(); app.barDist();
    for (let k = 0; k < 20; k++) app.morphStep(86400 * 5);
    const sum = () => { const m = app.getState().morph; let t = 0; for (let i = 0; i < m.length; i++) t += m[i]; return t; };
    const v0 = sum();
    for (let k = 0; k < 20; k++) app.morphStep(86400 * 5);
    const v1 = sum();
    out.vol_drift = Math.abs(v1 - v0) / Math.max(Math.abs(v0), 1);
    out.vol_abs = Math.abs(v1 - v0);
  }

  // --- storm bed-change profile against the recorded XBeach run.
  // The model time comes from the reference itself, so extending the XBeach run cannot leave
  // the two sides comparing different durations -- which is what a hardcoded 2.5 would do.
  // This used to look for the file one directory too deep and for modelDays at the top level
  // of the JSON, where it is not. Both misses fell back silently to 2.5, so the model was run
  // for 2.5 days and scored against XBeach's 10. A missing reference is now an error.
  const refMeta = (name) => {
    const m = JSON.parse(fs.readFileSync(__dirname + "/" + name, "utf8")).meta;
    if (!(m && m.modelDays > 0)) throw new Error(name + " has no meta.modelDays");
    return m;
  };
  out.storm_days = refMeta("xbeach-reference.json").modelDays;
  out.case2_days = refMeta("xbeach-reference-2.json").modelDays;
  out.storm_dz = runProfile(STORM_COND, out.storm_days);
  out.case2_dz = runProfile(CASE2_COND, out.case2_days);

  // Further XBeach cases on the same bed, reported and not scored. Their forcing is read
  // from the reference file, so the file is the one place a case is defined. Each also
  // records the profile once per model day, to compare with the reference's history.
  out.extra = {};
  // The three "coarse" cases are a second beach: 0.5 mm sand, and with it the steeper Dean
  // seabed the default bed takes for that grain size. Nothing was fitted to them.
  for (const name of ["normal", "nosurge", "mid", "calm", "coarse-storm", "coarse-moderate", "coarse-mid"]) {
    const m = refMeta("xbeach-reference-" + name + ".json");
    const cond = { Hs: m.Hs, Tp: m.Tp, dirDeg: m.dirDeg, spreadDeg: m.spreadDeg,
                   waterLevel: m.waterLevel, slr: 0, d50: m.d50, slope: 0.020 };
    out.extra[name] = { days: m.modelDays, dz: runProfile(cond, m.modelDays) };
  }
  out.storm_daily = runProfile(STORM_COND, out.storm_days, true);
  out.case2_daily = runProfile(CASE2_COND, out.case2_days, true);

  fs.writeFileSync(process.env.SCORE, JSON.stringify(out, null, 1));
  console.log("precision probes -> " + process.env.SCORE);
}

// --- a drawn transect can reach below still water
// This is the bug that made every user-drawn profile a dry slope: the strip mapped 0..bedMaxZ
// and the input clamped z to >= 0, so no transect could contain sea. Everything then settled at
// the left, where the bed met the waterline.
{
  if (app.bedStripZ && app.bedStripY) {
    const STRIP_H = 160;                         // BED_STRIP_H; the app's own constant
    const bottom = app.bedStripZ(height);        // value at the very bottom of the strip
    const top = app.bedStripZ(height - STRIP_H);
    const probeY = height - STRIP_H * 0.62;
    const round = app.bedStripY(app.bedStripZ(probeY));
    check(bottom < -50, "the bed strip reaches below still water", `bottom z=${bottom.toFixed(0)} bed units`);
    check(top > 100, "the bed strip still reaches the dune top", `top z=${top.toFixed(0)} bed units`);
    check(Math.abs(app.bedStripZ(round) - app.bedStripZ(probeY)) < 0.01,
          "the bed strip mapping round-trips", `${app.bedStripZ(round).toFixed(2)}`);
  }

  // a submerged ridge must shoal the wave before it breaks -- the expectation that an elevated
  // area makes a bigger wave is right in intermediate depth, and stops only at breaking.
  // Measured at MATCHED DEPTH, not at the domain maximum: the maximum sits where the two beds
  // are identical, so it cannot show shoaling.
  if (app.setBedPoints) {
    const hAtDepth = (lo, hi, z) => {
      app.setBedPoints([
        { x: 0, z: z[0] },
        { x: width * 0.5, z: z[1] },
        { x: width * 0.74, z: 0 },
        { x: width, z: 150 },
      ]);
      app.resetMorph(); app.waveFieldStep(0.1);
      const st = app.getState();
      const H = st.H, D = st.D;
      let sum = 0, n = 0;
      for (let i = 0; i < H.length; i++) {
        if (D[i] >= lo && D[i] <= hi) { sum += H[i]; n++; }
      }
      return n ? sum / n : 0;
    };
    app.cond = app.cond || {};
    Object.assign(app.cond, { Hs: 2.0, Tp: 9.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
    const flatDeep = hAtDepth(6.5, 7.5, [-140, -140]);
    const ridgeShallow = hAtDepth(4.5, 5.5, [-140, -100]);
    check(ridgeShallow > flatDeep * 1.02, "shallower water shoals the wave",
          `mean H at 7 m ${flatDeep.toFixed(2)} -> at 5 m ${ridgeShallow.toFixed(2)} m`);
    app.setBedPoints([]); app.resetMorph();
  }

  // Drawing a bed profile must not throw. The x-section strip kept a reference to a variable
  // that had been removed, so from the first placed point onward draw() threw every frame --
  // which also froze the simulation and made bed mode impossible to leave. Nothing exercised
  // this path, so it shipped.
  if (app.setBedMode && app.setBedPoints) {
    app.setBedPoints([{ x: 0, z: -140 }, { x: width * 0.5, z: -40 }, { x: width, z: 150 }]);
    app.setBedMode(true);
    let err = null;
    try { app.draw(); } catch (e) { err = e.message; }
    check(!err, "drawing a bed profile does not throw", err || "clean");
    app.setBedMode(false);
    if (app.toggleBedMode && app.isPaused && app.setPaused) {
      app.setBedMode(false);
      app.setPaused(false);                      // known starting state: running
      const before = app.isPaused();
      app.toggleBedMode();                       // enter bed mode
      const during = app.isPaused();
      app.toggleBedMode();                       // leave it
      const after = app.isPaused();
      check(during === true && after === before,
            "leaving bed mode restores the run state", `paused ${before} -> ${during} -> ${after}`);
    }
    app.setBedPoints([]); app.resetMorph();
  }

  // and a drawn beach profile must actually be wet over its offshore half
  if (app.setBedPoints) {
    const drew = app.setBedPoints([
      { x: 0, z: -140 },                          // -7 m offshore
      { x: width * 0.74, z: 0 },                  // waterline
      { x: width, z: 150 },                       // dune
    ]);
    if (drew) {
      app.resetMorph(); app.waveFieldStep(0.1);
      const D = app.getState().D;
      let wet = 0, maxd = 0;
      for (let i = 0; i < D.length; i++) if (D[i] > 0.1) { wet++; if (D[i] > maxd) maxd = D[i]; }
      check(wet > 0.2 * D.length, "a drawn beach profile contains water",
            `${wet}/${D.length} wet cells, max depth ${maxd.toFixed(2)} m`);
      app.setBedPoints([]);
      app.resetMorph();
    }
  }
}

// --- diagnostic: where the surf zone sits and where particles end up (PROBE=1)
if (process.env.PROBE) {
  Object.assign(app.cond, { Hs: 1.20, Tp: 8.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0, d50: 0.30, slope: 0.020 });
  app.resetMorph();
  if (app.initParticles) {
    app.initParticles();
    const Z = app.getState().P || [];
    const zz = new Array(10).fill(0);
    for (const q of Z) zz[Math.max(0, Math.min(9, Math.floor(q.x / width * 10)))]++;
    console.log(`PROBE spawn deciles: ${zz.join(' ')} (mean x ${(Z.reduce((a,q)=>a+q.x,0)/Z.length/width*100).toFixed(1)}%)`);
  }
  for (let i = 0; i < 20; i++) app.draw();
  app.waveFieldStep(0.1); app.barDist();
  const st = app.getState();
  const bd = app.barDistM ? app.barDistM() : null;
  console.log(`PROBE default cond Hs=${st.cond.Hs} barDistanceM=${bd}`);
  if (st.U) {
    let sum = 0, pos = 0, neg = 0, mx = 0;
    for (let i = 0; i < st.U.length; i++) { const v = st.U[i]; sum += v; if (v > 0) pos++; else if (v < 0) neg++; if (Math.abs(v) > Math.abs(mx)) mx = v; }
    console.log(`PROBE U: mean=${(sum/st.U.length).toFixed(4)} pos=${pos} neg=${neg} extreme=${mx.toFixed(4)}`);
  }
  if (st.D) {
    let wet = 0; for (let i = 0; i < st.D.length; i++) if (st.D[i] > 0.1) wet++;
    console.log(`PROBE D: wet cells ${wet}/${st.D.length}`);
  }
  const P = st.P || [];
  console.log(`PROBE waterline px=${app.shoreRef(0).toFixed(0)} width=${width}`);
  for (const wl of [0, 0.3, 0.6, 1.0]) {
    app.cond.waterLevel = wl; app.resetMorph(); app.waveFieldStep(0.1); app.barDist();
    const b2 = app.barDistM();
    console.log(`PROBE wl=${wl.toFixed(1)} break=${b2.toFixed(0)} m -> px ${(app.shoreRef(0) - b2 * (width / app.dims.cross)).toFixed(0)}`);
  }
  app.cond.waterLevel = 0; app.resetMorph(); app.waveFieldStep(0.1); app.barDist();
  if (bd != null) console.log(`PROBE breakpoint px=${(app.shoreRef(0) - bd * (width / app.dims.cross)).toFixed(0)} (centre=${(width/2).toFixed(0)})`);
  const dist = () => { const Q = app.getState().P || []; const b = new Array(10).fill(0);
    for (const q of Q) b[Math.max(0, Math.min(9, Math.floor(q.x / width * 10)))]++; return b; };
  {
    const q = (app.getState().P || [])[0];
    if (q) {
      const trace = [];
      for (let k = 0; k < 6; k++) { trace.push(`${q.x.toFixed(0)}/${q.vx.toFixed(2)}`); app.draw(); }
      console.log(`PROBE trace x/vx: ${trace.join('  ')}`);
    }
  }
  console.log(`PROBE t=0   deciles: ${dist().join(' ')}`);
  for (let i = 0; i < 20; i++) app.draw();
  console.log(`PROBE t=20  deciles: ${dist().join(' ')}`);
  for (let i = 0; i < 80; i++) app.draw();
  console.log(`PROBE t=100 deciles: ${dist().join(' ')}`);
  const Q = app.getState().P || [];
  const bins = new Array(10).fill(0);
  for (const q of Q) bins[Math.max(0, Math.min(9, Math.floor(q.x / width * 10)))]++;
  console.log(`PROBE particles n=${Q.length} deciles from left: ${bins.join(' ')}`);
  {
    const Dp = app.deposited ? app.deposited() : null;
    if (Dp) {
      const b = new Array(10).fill(0);
      for (const q of Dp) b[Math.max(0, Math.min(9, Math.floor(q.x / width * 10)))]++;
      console.log(`PROBE deposited n=${Dp.length} deciles: ${b.join(' ')}`);
    }
  }
  console.log(`PROBE mean particle x=${Q.length ? (Q.reduce((a,q)=>a+q.x,0)/Q.length/width*100).toFixed(1) : 'n/a'}% of width`);
}

// --- particles must fill the reach, not drain to the left wall
// Every replacement particle used to be injected one to three cells from the left edge, so
// settling particles were replaced at the inflow and the cloud migrated left: measured at 2986
// of 3000 in the leftmost tenth, mean x 4.2% of the width.
{
  if (app.initParticles) {
    Object.assign(app.cond, { Hs: 1.20, Tp: 8.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
    app.resetMorph();
    app.initParticles();
    for (let i = 0; i < 200; i++) app.draw();
    const Q = app.getState().P || [];
    const meanX = Q.reduce((a, q) => a + q.x, 0) / Math.max(Q.length, 1);
    const leftTenth = Q.filter(q => q.x < width * 0.1).length / Math.max(Q.length, 1);
    check(meanX > width * 0.2 && leftTenth < 0.5,
          "particles fill the reach rather than the left edge",
          `mean x ${(meanX / width * 100).toFixed(0)}% of width, ${(leftTenth * 100).toFixed(0)}% in the left tenth`);
  }
}

// --- the waves toggle draws the model's own wave field, and smooth softens the wash
// Crests: the spacing is the wavenumber at each cell's depth (closer in shallow water), rows
// are offset by the alongshore wavenumber the waves arrive with, there are none where the
// model has no waves, and the phase carries through a structure so crests line up behind it.
{
  Object.assign(app.cond, { Hs: 2.0, Tp: 10.0, dirDeg: 20, spreadDeg: 0, waterLevel: 0 });
  app.resetMorph(); app.waveFieldStep();
  const f = app.run("waveCrestField()"), H = app.getState().H, D = app.getState().D;
  const IXf = (i, j) => app.run(`IX(${i}, ${j})`), NXv = app.run("NX"), NYv = app.run("NY");
  const j = Math.floor(NYv / 2);
  const wet = []; for (let i = 1; i <= NXv; i++) { const q = IXf(i, j); if (H[q] > 1e-3 && D[q] > 0.05 && !app.run(`solid[${q}]`)) wet.push(i); }
  const iOff = wet[2], iIn = wet[wet.length - 3];
  const dphi = (i) => f.phase[IXf(i, j)] - f.phase[IXf(i - 1, j)];
  const kdx = (i) => { const q = IXf(i, j); return app.run(`wavenumberK(${app.cond.Tp}, ${D[q]}) * Math.cos(waveAngle[${q}])`) * f.dxm; };
  const spacingOk = Math.abs(dphi(iOff) - kdx(iOff)) < 1e-4 && Math.abs(dphi(iIn) - kdx(iIn)) < 1e-4 && dphi(iIn) > dphi(iOff) * 1.2;
  const k0 = app.run(`wavenumberK(${app.cond.Tp}, Math.max(waveDepth[IX(1, ${Math.floor(NYv / 2)})], 0.5))`);
  const rowStep = f.phase[IXf(0, j + 1)] - f.phase[IXf(0, j)], want = k0 * Math.sin(20 * Math.PI / 180) * f.dym;
  const obliqueOk = want > 0 && Math.abs(rowStep - want) < 1e-6 * Math.max(1, want);
  let dryOk = true, scaleOk = true, ratio = null;
  for (let q = 0; q < H.length; q++) {
    if (!(H[q] > 1e-3 && D[q] > 0.05) && f.amp[q] !== 0) dryOk = false;
    if (H[q] > 1e-3 && D[q] > 0.05 && f.amp[q] > 0) { const r = H[q] / f.amp[q]; if (ratio === null) ratio = r; else if (Math.abs(r - ratio) > 1e-4 * ratio) scaleOk = false; }
  }
  const iS = wet[Math.floor(wet.length / 3)], iD = wet[Math.floor(wet.length / 3) + 6], qS = IXf(iS, j);
  const before = f.phase[IXf(iD, j)];
  app.run(`solid[${qS}] = 1`); const g = app.run("waveCrestField()"); const after = g.phase[IXf(iD, j)], gapAmp = g.amp[qS];
  app.run(`solid[${qS}] = 0`); app.run("waveCrestField()");
  const carryOk = gapAmp === 0 && Math.abs(after - before) < 0.05;
  check(spacingOk && obliqueOk && dryOk && scaleOk && carryOk,
        "drawn crests follow the model's wave field: closer in shallow water, offset along the shore, none where there are no waves, in line behind a structure",
        `dφ offshore ${dphi(iOff).toFixed(3)} / inshore ${dphi(iIn).toFixed(3)} rad per cell (k·dx ${kdx(iOff).toFixed(3)} / ${kdx(iIn).toFixed(3)}), ` +
        `row offset ${rowStep.toFixed(4)} vs ${want.toFixed(4)}, dry cells clear ${dryOk}, height-scaled ${scaleOk}, through a structure Δφ ${(after - before).toFixed(3)} rad`);

  // Diffraction behind a semi-infinite breakwater (2026-12-06). The waves march with Mase's (2001)
  // energy balance diffraction term, kappa 2.5. The reference is built as Goda's random-wave
  // diffraction diagrams were: the Fresnel (knife-edge) solution for each component, energy-summed over a
  // Bretschneider-Mitsuyasu spectrum (T1/3 8 s) and Mitsuyasu spreading. Constant 8 m depth, the
  // breakwater across half the reach, Kd = H / H0 two and four wavelengths behind it, from 50 m into the
  // shadow to 24 m on the open side. The model's spread of 24 and 16 degrees against Smax 10 and 25 (the
  // same directional width), and no spread against swell (Smax 75) inside the lee. A monochromatic
  // Sommerfeld solution is not the reference: an energy model reads 0.71 on the shadow line by
  // construction, where Sommerfeld's phase-resolved wave reads 0.5.
  {
    const fresnelKd = (x) => { const n = 400, h = x / n; let c = 0, sn = 0;
      for (let q = 0; q <= n; q++) { const t = q * h, w = (q === 0 || q === n) ? 1 : (q % 2 ? 4 : 2); c += w * Math.cos(Math.PI * t * t / 2); sn += w * Math.sin(Math.PI * t * t / 2); }
      const re = c * h / 3 + 0.5, im = -(sn * h / 3 + 0.5); return Math.hypot((re - im) / 2, (re + im) / 2); };
    const kOf = (T, h) => { let k = 4 * Math.PI * Math.PI / (9.81 * T * T); for (let q = 0; q < 60; q++) k = (2 * Math.PI / T) ** 2 / (9.81 * Math.tanh(k * h)); return k; };
    const memo = new Map(), kdF = (sg) => { const q = Math.round(sg * 100) / 100; if (!memo.has(q)) memo.set(q, fresnelKd(q)); return memo.get(q); };
    const kdRandom = (x, y, Smax) => { const T13 = 8, fp = 1 / (1.05 * T13); let num = 0, den = 0;
      for (let a = 0; a < 30; a++) { const f = fp * (0.5 + 2.5 * a / 29), Sf = Math.pow(T13 * f, -5) * Math.exp(-1.03 * Math.pow(T13 * f, -4)), k = kOf(1 / f, 8), sp = Smax * Math.pow(f / fp, f <= fp ? 5 : -2.5);
        for (let b = 0; b < 61; b++) { const th = -Math.PI / 2 + Math.PI * b / 60, wgt = Sf * Math.pow(Math.cos(th / 2), 2 * sp);
          const xp = x * Math.cos(th) + y * Math.sin(th), yp = y * Math.cos(th) - x * Math.sin(th), kd = xp > 0 ? kdF(yp * Math.sqrt(k / (Math.PI * xp))) : 1;
          num += wgt * kd * kd; den += wgt; } }
      return Math.sqrt(num / den); };
    const run = (spread) => JSON.parse(app.run(`(() => {
      const d0 = depthAt, s0 = solid.slice(), c0 = Object.assign({}, conditions);
      depthAt = () => 8; Object.assign(conditions, { spreadDeg: ${spread}, dirDeg: 0, Hs: 1, Tp: 8 });
      solid.fill(0); for (let j = 1; j < 45; j++) solid[IX(20, j)] = 1;
      const comps = buildComponents(); waveHComp = comps.map(() => new Float32Array(SIZE)); waveDirS.fill(0); waveDirC.fill(0);
      comps.forEach((c, n) => transformComponent(n, c));
      const H = new Float64Array(SIZE); let ws = 0;
      comps.forEach((c, n) => { ws += c.weight; for (let q = 0; q < SIZE; q++) H[q] += c.weight * waveHComp[n][q] ** 2; });
      const out = { H: Array.from(H, v => Math.sqrt(v / ws)), k: wavenumberK(8, 8), dxm: cellW * (REACH_CROSSSHORE / width), dym: cellH * (REACH_ALONGSHORE / height), W: NX + 2 };
      depthAt = d0; solid.set(s0); Object.assign(conditions, c0); waveFieldStep();
      return JSON.stringify(out); })()`));
    const worst = [], rows = [];
    for (const [spread, sm, lee] of [[24, 10, false], [16, 25, false], [0, 75, true]]) {
      const r = run(spread), L = 2 * Math.PI / r.k; let w = 0;
      for (const nL of [2, 4]) { const i = 20 + Math.round(nL * L / r.dxm), x = (i - 20) * r.dxm;
        for (const dj of [-12, -8, -5, -1, 2, 5]) { if (lee && dj > -1) continue; const j = 45 + dj, y = (j - 44.5) * r.dym;
          w = Math.max(w, Math.abs(r.H[i + j * r.W] - kdRandom(x, y, sm))); } }
      const line = r.H[(20 + Math.round(2 * L / r.dxm)) + 45 * r.W];
      worst.push(w); rows.push(`spread ${spread} vs Smax ${sm}: worst ${w.toFixed(3)}, shadow line ${line.toFixed(2)}`);
    }
    check(worst[0] < 0.1 && worst[1] < 0.1 && worst[2] < 0.1,
          "waves diffract into a breakwater's lee as the random-wave diffraction diagrams do (Fresnel per component over a Mitsuyasu spectrum), within 0.1 in Kd",
          rows.join('; '));
  }

  // An imported site (2026-12-12): a surface takes the place of the archetype beach as the bed the model starts
  // from, at its real size, and the beach relaxes from it toward the normalised profile.
  {
    const keepC = Object.assign({}, app.cond), W0s = app.run("width"), H0s = app.run("height");
    const NXs = app.run("NX"), NYs = app.run("NY");
    // a plane beach in the model's own heights: still water stands at 10 m; the ground falls 1 in 40 seaward of
    // x = 200 m (cells of 2 m), with a corner of the model missing
    const site = (fn) => { globalThis.__sz = new Float32Array(NXs * NYs); for (let j = 0; j < NYs; j++) for (let i = 0; i < NXs; i++) globalThis.__sz[i + NXs * j] = fn(i, j); };
    site((i, j) => (i < 6 && j < 6) ? NaN : 10 + ((i + 0.5) * 2 - 200) / 40);
    Object.assign(app.cond, { Hs: 1.2, Tp: 8, dirDeg: 0, spreadDeg: 0, waterLevel: 0, slr: 0 });
    app.run("obstacles = []; setCoastTerrain({ z: globalThis.__sz, cell: 2, sea: 10, name: 'plane' })");
    const g = app.run(`({ cross: REACH_CROSSSHORE, along: REACH_ALONGSHORE, aspect: width / height, sq: cellW / cellH,
      zSea: bedMeters(21.5 * cellW, 46.5 * cellH), zLand: bedMeters(141.5 * cellW, 46.5 * cellH), zNone: bedMeters(2.5 * cellW, 2.5 * cellH),
      depth: depthAt(21, 46), drawn: bedPoints.length, brk: breakCount, hShoal: waveH[IX(60, 46)], hOff: waveH[IX(5, 46)], hDry: waveH[IX(120, 46)], hb: breakHb })`);
    // cell 21 (0-based 20) is 41 m from the sea edge: (41 - 200) / 40 = -3.975 m; cell 141 is at 281 m: +2.025 m
    check(g.cross === 2 * (NXs + 2) && g.along === 2 * (NYs + 2) && Math.abs(g.aspect - (NXs + 2) / (NYs + 2)) < 0.01 && Math.abs(g.sq - 1) < 0.01
          && Math.abs(g.zSea + 3.975) < 0.02 && Math.abs(g.zLand - 2.025) < 0.02 && Math.abs(g.zNone - 4) < 0.3 && Math.abs(g.depth - 3.975) < 0.1 && g.drawn === 0,
      "site: an imported surface is the bed, at its real size, measured from where still water stands on it; what the model lacks is land",
      `reach ${g.cross} m by ${g.along} m, cells ${g.sq.toFixed(3)} times as wide as tall; bed ${g.zSea.toFixed(2)} m at 41 m from the sea edge, ${g.zLand.toFixed(2)} m at 281 m, ${g.zNone.toFixed(2)} m where there is no ground`);
    check(g.brk > 20 && g.hDry === 0 && g.hShoal > 0.9 * g.hOff && g.hb > 1.0 && g.hb < 2.2, "site: the waves run on the imported bed: they shoal, break in the shallows and stop at the land",
      `1.2 m waves: ${g.hOff.toFixed(2)} m at the sea edge, ${g.hShoal.toFixed(2)} m over 2.5 m of water, breaking at ${g.hb.toFixed(2)} m in ${g.brk} cells, ${g.hDry} on the land`);

    // toward the normalised beach: the plane is not an equilibrium profile. Its departure from the Dean curve hung
    // from its own waterline, over the active shoreface, shrinks as the model runs.
    const misfit = () => app.run(`(() => { const A = deanA(conditions.d50), j = 46, xs = shorelineXPx(Math.round(j * cellH / DEPO_CELL), true, 0); let s = 0, n = 0;
      for (let i = 60; i <= 98; i++) { const x = i * cellW, Y = (xs - x) * REACH_CROSSSHORE / width; if (Y <= 2) continue; const z = bedMeters(x, j * cellH), zq = -A * Math.cbrt(Y * Y); s += Math.abs(z - zq); n++; }
      return n ? s / n : NaN; })()`);
    const m0 = misfit();
    for (let k = 0; k < 120; k++) app.run("waveFieldStep(); advanceBed(43200)");      // 60 model days
    const m1 = misfit();
    for (let k = 0; k < 240; k++) app.run("waveFieldStep(); advanceBed(43200)");      // 120 more
    const m2 = misfit(), fin = app.run("(() => { for (let k = 0; k < morphGrid.length; k++) if (!isFinite(morphGrid[k])) return false; return true; })()");
    const moved = app.run("(() => { let lo = 0, hi = 0; for (let k = 0; k < morphGrid.length; k++) { if (morphGrid[k] < lo) lo = morphGrid[k]; if (morphGrid[k] > hi) hi = morphGrid[k]; } return [-lo * M_PER_BED_UNIT, hi * M_PER_BED_UNIT]; })()");
    // (it is close within the first 60 days and then stays: the first version of this check asked for it to go on shrinking)
    check(m1 < 0.5 * m0 && m2 < m1 + 0.005 && moved[0] > 0.05 && moved[1] > 0.05 && fin, "site: the waves act on the imported surface and it moves toward the normalised beach, and stays there",
      `mean departure of the shoreface from the equilibrium profile: ${m0.toFixed(2)} m as imported, ${m1.toFixed(2)} m after 60 days, ${m2.toFixed(2)} m after 180; ${moved[0].toFixed(2)} m cut, ${moved[1].toFixed(2)} m built at most`);

    // saved with the scene and put back; removed, the drawn bed and the 600 by 400 m reach come back
    const savedS = JSON.stringify(app.run("captureScene()"));
    app.run("siteRemove()");
    const off = app.run("({ site: !!coastTerrain, cross: REACH_CROSSSHORE, along: REACH_ALONGSHORE, aspect: !!model.canvasAspect, z: bedMeters(21.5 * cellW, 46.5 * cellH) })");
    globalThis.__sc = JSON.parse(savedS); app.run("applySavedScene(globalThis.__sc)");
    const on = app.run("({ site: !!coastTerrain, cross: REACH_CROSSSHORE, sea: coastTerrain && coastTerrain.sea, z: coastTerrain ? coastTerrain.z[20 + NX * 45] : null, none: coastTerrain ? coastTerrain.z[0] : 0 })");
    app.run("siteRemove()");
    check(!off.site && off.cross === 600 && off.along === 400 && !off.aspect && on.site && on.cross === 2 * (NXs + 2) && on.sea === 10 && Math.abs(on.z - (10 - 3.975)) < 0.002 && !(on.none === on.none),
      "site: the site is saved with the scene and put back without the file; removed, the coast is its 600 by 400 m reach again",
      `removed: reach ${off.cross} by ${off.along} m; restored: reach ${on.cross} m, still water at ${on.sea} m, ground ${on.z.toFixed(3)} m, missing ground kept`);
    Object.assign(app.cond, keepC);
    app.run(`resizeCanvas(${W0s} + SIDEBAR_W, ${H0s}); windowResized(); resetMorphology(); waveFieldStep()`);
    const backSize = app.run("[width, height]");
    check(backSize[0] === W0s && backSize[1] === H0s, "site: with the site removed the canvas fills the window again", `canvas ${backSize[0]} x ${backSize[1]} (was ${W0s} x ${H0s})`);
  }

  // Materials (2026-12-12): an object is made of rock, sand or soft ground, and that sets how fast the ground
  // inside its outline moves. Three like outlines over the shoreface of a plane site, and a row with none.
  {
    const keepC = Object.assign({}, app.cond), W0s = app.run("width"), H0s = app.run("height");
    const NXs = app.run("NX"), NYs = app.run("NY");
    globalThis.__sz = new Float32Array(NXs * NYs);
    for (let j = 0; j < NYs; j++) for (let i = 0; i < NXs; i++) globalThis.__sz[i + NXs * j] = 10 + ((i + 0.5) * 2 - 200) / 40;
    Object.assign(app.cond, { Hs: 1.2, Tp: 8, dirDeg: 0, spreadDeg: 0, waterLevel: 0, slr: 0 });
    app.run(`obstacles = []; setCoastTerrain({ z: globalThis.__sz, cell: 2, sea: 10, name: 'plane' });
      for (const [m, j] of [['rock', 15], ['sand', 35], ['soft', 55]])
        obstacles.push({ type: 'rect', kind: 'structure', material: m, x: 85 * cellW, y: (j + 0.5) * cellH, w: 70 * cellW, h: 13 * cellH, rotation: 0, clips: [{ start: 0, dur: 1e6 }] });
      setObMaterial(obstacles[0], 'rock');
      setObGrain(obstacles[2], conditions.d50);      // the beach's own grain here, so only the rate differs (its own grain is checked below)
      buildSolidMask(); solidMaskDirty = false; resetMorphology(); waveFieldStep()`);
    const kinds = app.run(`obstacles.map(o => [obMaterial(o), obIsSolid(o), obHasHeight(o)])`);
    const zNow = () => app.run(`[15, 35, 55, 75].map(j => { const r = []; for (let i = 62; i <= 96; i++) r.push(bedMeters((i + 0.5) * cellW, (j + 0.5) * cellH)); return r; })`);
    // Each outline covers the whole active profile of its rows (a zone over part of it is held to the pace of the
    // sand that feeds it). The rate shows at the start, in the first two hours; later every row but the rock one
    // is at the same beach.
    const z0 = zNow(), change = (z1) => z1.map((row, r) => row.reduce((a, z, i) => a + Math.abs(z - z0[r][i]), 0) / row.length);
    for (let k = 0; k < 2; k++) app.run("waveFieldStep(); advanceBed(3600)");
    const [rock, sand, soft, bare] = change(zNow());
    for (let k = 0; k < 20; k++) app.run("waveFieldStep(); advanceBed(43200)");       // 10 model days more
    const [rockL, sandL, softL, bareL] = change(zNow());
    const tot = app.run("(() => { let s = 0, a = 0; for (let k = 0; k < morphGrid.length; k++) { s += morphGrid[k] + longGrid[k]; a += Math.abs(morphGrid[k] + longGrid[k]); } return [s * M_PER_BED_UNIT, a * M_PER_BED_UNIT]; })()");
    check(kinds[0][0] === 'rock' && kinds[0][1] && kinds[0][2] && kinds[1][0] === 'sand' && !kinds[1][1] && !kinds[1][2] && kinds[2][0] === 'soft' && !kinds[2][1] && !kinds[2][2],
      "materials: rock is a structure with a crest; sand and soft ground are zones the water passes over, with no crest", JSON.stringify(kinds));
    check(rock < 0.0005 && rockL < 0.0005 && bare > 0.005 && bareL > 0.2, "materials: rock holds the ground under it while the beach beside it moves",
      `mean change over the shoreface: ${rock.toFixed(4)} m under rock and ${bare.toFixed(4)} m with no object in 2 hours, ${rockL.toFixed(4)} m and ${bareL.toFixed(3)} m in 10 days`);
    // (within a fifth at two hours: the sand row lies nearer the rock object than the bare row, and the first hours
    //  there read 0.0091 to 0.0093 m against 0.0083 to 0.0091 from run to run; at ten days the two agree)
    check(Math.abs(sand / bare - 1) < 0.2 && Math.abs(sandL / bareL - 1) < 0.05, "materials: a sand zone moves at the beach's own rate",
      `${sand.toFixed(4)} m in the zone, ${bare.toFixed(4)} m with no object in 2 hours; ${sandL.toFixed(3)} m and ${bareL.toFixed(3)} m in 10 days`);
    check(soft / bare > 2.5 && soft / bare < 3.3 && Math.abs(softL / bareL - 1) < 0.05, "materials: soft ground of the beach's own grain moves three times as fast as sand, toward the same beach",
      `${soft.toFixed(4)} m in the zone, ${bare.toFixed(4)} m with no object in 2 hours: ${(soft / bare).toFixed(2)} times; ${softL.toFixed(3)} m and ${bareL.toFixed(3)} m in 10 days`);
    check(Math.abs(tot[0]) < 0.02 * tot[1], "materials: what leaves one cell lands in another whatever the materials", `net ${tot[0].toFixed(3)} m over the grid against ${tot[1].toFixed(1)} m moved`);
    // the material is part of the object, so it is saved with the scene
    const sc = JSON.stringify(app.run("captureScene()"));
    app.run("obstacles = []"); globalThis.__sc = JSON.parse(sc); app.run("applySavedScene(globalThis.__sc)");
    const back = app.run("obstacles.map(o => obMaterial(o))");
    check(back.join() === 'rock,sand,soft', "materials: an object's material is saved with the scene", back.join());

    // A zone's grain (stage 3, step 3c): the ground inside the outline rests on the profile of its own grain.
    // Coarse sand, soft ground at its silt, and a row with nothing, each over the whole active profile.
    app.run(`obstacles = [];
      for (const [m, j, g] of [['sand', 15, 0.6], ['soft', 40, 0], ['sand', 65, 0]])
        obstacles.push(Object.assign({ type: 'rect', kind: 'structure', material: m, x: 85 * cellW, y: (j + 0.5) * cellH, w: 70 * cellW, h: 13 * cellH, rotation: 0, clips: [{ start: 0, dur: 1e6 }] }, g ? { grain: g } : {}));
      buildSolidMask(); solidMaskDirty = false; resetMorphology(); waveFieldStep()`);
    const grainsSet = app.run("obstacles.map(o => obGrain(o))");
    // the fall of the bed between 10 m and 40 m out from the row's waterline, and Dean's for a grain
    const fall = () => app.run(`[15, 40, 65, 82].map(j => { const y = (j + 0.5) * cellH, xs = shoreRefAt(Math.floor(y / DEPO_CELL)), k = width / REACH_CROSSSHORE;
      return bedMeters(xs - 10 * k, y) - bedMeters(xs - 40 * k, y); })`);
    const dean = (g) => app.run(`0.067 * Math.pow(Math.max(settlingVelocity(${g}) * 100, 0.1), 0.44)`) * (Math.cbrt(1600) - Math.cbrt(100));
    for (let k = 0; k < 80; k++) app.run("waveFieldStep(); advanceBed(43200)");       // 40 model days
    const [fCoarse, fSoft, fSand, fBare] = fall();
    const dCoarse = dean(0.6), dSoft = dean(0.06), dBeach = dean(app.cond.d50);
    const tot2 = app.run("(() => { let s = 0, a = 0; for (let k = 0; k < morphGrid.length; k++) { s += morphGrid[k] + longGrid[k]; a += Math.abs(morphGrid[k] + longGrid[k]); } return [s * M_PER_BED_UNIT, a * M_PER_BED_UNIT]; })()");
    check(Math.abs(grainsSet[0] - 0.6) < 1e-6 && Math.abs(grainsSet[1] - 0.06) < 1e-6 && Math.abs(grainsSet[2] - app.cond.d50) < 1e-6,
      "grain: a zone has a grain size; soft ground is silt and a sand zone takes the beach's until it is given one", grainsSet.map(g => g.toFixed(2)).join(' / ') + ' mm');
    check(Math.abs(fCoarse / dCoarse - 1) < 0.15 && fCoarse > 1.2 * fBare, "grain: a zone of coarse sand rests steeper than the beach, on Dean's profile for its grain",
      `the bed falls ${fCoarse.toFixed(2)} m between 10 and 40 m out in 0.6 mm sand (Dean ${dCoarse.toFixed(2)} m), ${fBare.toFixed(2)} m on the beach (Dean ${dBeach.toFixed(2)} m)`);
    check(Math.abs(fSoft - dSoft) < 0.12 && fSoft < 0.5 * fBare, "grain: soft ground rests flatter than the beach, on the profile of its silt",
      `${fSoft.toFixed(2)} m between 10 and 40 m out (Dean for 0.06 mm ${dSoft.toFixed(2)} m), ${fBare.toFixed(2)} m on the beach`);
    check(Math.abs(fSand - fBare) < 0.03 && Math.abs(fBare / dBeach - 1) < 0.15, "grain: a sand zone with no grain of its own is the beach, and the beach is on its own profile",
      `${fSand.toFixed(2)} m in the zone, ${fBare.toFixed(2)} m with no object (Dean ${dBeach.toFixed(2)} m)`);
    check(Math.abs(tot2[0]) < 0.02 * tot2[1], "grain: what leaves one cell lands in another whatever the grains", `net ${tot2[0].toFixed(3)} m over the grid against ${tot2[1].toFixed(1)} m moved`);
    // A zone over part of the profile: the target is one curve through its edges, so the bed has no step there.
    app.run(`obstacles = [{ type: 'rect', kind: 'structure', material: 'sand', grain: 0.6, x: 88 * cellW, y: 40.5 * cellH, w: 10 * cellW, h: 30 * cellH, rotation: 0, clips: [{ start: 0, dur: 1e6 }] }];
      buildSolidMask(); solidMaskDirty = false; resetMorphology(); waveFieldStep()`);
    for (let k = 0; k < 80; k++) app.run("waveFieldStep(); advanceBed(43200)");
    const edge = app.run(`(() => { const y = 40.5 * cellH, r = []; for (let i = 70; i <= 99; i++) r.push(bedMeters((i + 0.5) * cellW, y)); let jump = 0, at = 0;
      for (let i = 1; i < r.length - 1; i++) { const d = Math.abs(r[i + 1] - 2 * r[i] + r[i - 1]); if (d > jump) { jump = d; at = 70 + i; } }
      const k = width / REACH_CROSSSHORE, xs = shoreRefAt(Math.floor(y / DEPO_CELL));
      return [jump, at, (r[r.length - 1] - r[0]) / (r.length - 1), (xs - 83 * cellW) / k, (xs - 93 * cellW) / k]; })()`);
    check(edge[0] < 0.08, "grain: a zone over part of the profile leaves no step in the bed at its edges",
      `the bed bends ${(edge[0] * 100).toFixed(1)} cm at most from cell to cell (at column ${edge[1]}; it climbs ${(edge[2] * 100).toFixed(1)} cm a cell; the zone lies ${edge[4].toFixed(0)} to ${edge[3].toFixed(0)} m out)`);
    // the grain is part of the object: saved, kept in range, and cleared back to what the material gives
    app.run("obstacles = [{ type: 'rect', kind: 'structure', material: 'soft', grain: 0.12, x: 85 * cellW, y: 40.5 * cellH, w: 20 * cellW, h: 13 * cellH, rotation: 0, clips: [{ start: 0, dur: 1e6 }] }]");
    const sc2 = JSON.stringify(app.run("captureScene()"));
    app.run("obstacles = []"); globalThis.__sc = JSON.parse(sc2); app.run("applySavedScene(globalThis.__sc)");
    const gBack = app.run("obGrain(obstacles[0])");
    const gRange = app.run("(() => { const o = obstacles[0]; setObGrain(o, 50); const hi = obGrain(o); setObGrain(o, NaN); const def = obGrain(o); setObMaterial(o, 'rock'); return [hi, def, obGrain(o)]; })()");
    check(Math.abs(gBack - 0.12) < 1e-6 && gRange[0] === 2 && Math.abs(gRange[1] - 0.06) < 1e-6 && gRange[2] === null,
      "grain: a zone's grain is saved with the scene, kept within 0.05 to 2 mm, and cleared back to silt; rock has none", `${gBack} mm back, ${gRange.join(' / ')}`);

    // A pocket beach (stage 3, step 3d): on a site the distance offshore is measured square to the shore.
    // A crescent bay between two rock headlands, built on Dean's profile measured square to its own shore and
    // on the model's own dry beach, is at rest under calm shore-normal waves and has to stay as it is.
    app.run(`globalThis.__bay = (() => {
      obstacles = [];
      const cell = 2, A = deanA(conditions.d50), z = new Float32Array(NX * NY), W = NX * cell, H = NY * cell;
      const yc = H / 2, half = 0.3 * H, sag = 0.6 * half, Rr = (half * half + sag * sag) / (2 * sag), xTip = 0.55 * W, cx = xTip + sag - Rr;
      const shoreX = (y) => Math.abs(y - yc) < half ? cx + Math.sqrt(Rr * Rr - (y - yc) * (y - yc)) : xTip;
      const pts = []; for (let y = 0; y <= H; y += 1) pts.push([shoreX(y), y]);
      for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
        const x = (i + 0.5) * cell, y = (j + 0.5) * cell; let d2 = 1e18;
        for (const q of pts) { const d = (q[0] - x) * (q[0] - x) + (q[1] - y) * (q[1] - y); if (d < d2) d2 = d; }
        const d = Math.sqrt(d2) * (x < shoreX(y) ? 1 : -1);
        z[i + NX * j] = 10 + (d >= 0 ? -A * Math.cbrt(d * d) : (-d * BEACH_SLOPE <= BERM_TOP_M ? BEACH_SLOPE * -d : BERM_TOP_M + (-d - BERM_TOP_M / BEACH_SLOPE) * DUNE_SLOPE));
      }
      setCoastTerrain({ z, cell, sea: 10, name: 'bay' });
      const k = width / (cell * (NX + 2));
      for (const y0 of [0, yc + half]) obstacles.push({ type: 'rect', kind: 'structure', material: 'rock', top: 3,
        x: (xTip + 10) * k, y: (y0 + (yc - half) / 2) * k, w: 60 * k, h: (yc - half) * k, rotation: 0, clips: [{ start: 0, dur: 1e6 }] });
      buildSolidMask(); solidMaskDirty = false; resetMorphology(); waveFieldStep();
      const sx = (f) => shorelineXPx(Math.floor((yc + f * half) * k / DEPO_CELL), false, 0) / k;
      return { curve: () => sx(0) - sx(0.85), mid: () => sx(0),
        most: () => { let m = 0; for (let q = 0; q < morphGrid.length; q++) m = Math.max(m, Math.abs(morphGrid[q] + longGrid[q]) * M_PER_BED_UNIT); return m; },
        net: () => { let s = 0; for (let q = 0; q < morphGrid.length; q++) s += morphGrid[q] + longGrid[q]; return s * M_PER_BED_UNIT; } };
    })()`);
    const bayRun = (days) => { for (let k = 0; k < days * 2; k++) app.run("waveFieldStep(); advanceBed(43200)"); return app.run("[__bay.curve(), __bay.mid(), __bay.most(), __bay.net()]"); };
    const bay0 = app.run("[__bay.curve(), __bay.mid()]");
    const bayRest = bayRun(60);
    check(Math.abs(bayRest[0] - bay0[0]) < 1 && Math.abs(bayRest[1] - bay0[1]) < 1 && bayRest[2] < 0.15, "pocket beach: a bay built at rest stays as it is",
      `the shoreline curves ${bay0[0].toFixed(1)} m between the middle of the bay and its flank, ${bayRest[0].toFixed(1)} m after 60 days; the middle moved ${(bayRest[1] - bay0[1]).toFixed(2)} m; the bed changed ${(bayRest[2] * 100).toFixed(0)} cm at most`);
    // measured along the rows, as a straight beach is, the same bay is pulled straight: the reason for the step
    app.run("shoreFollow = false; resetMorphology(); waveFieldStep()");
    const bayOld = bayRun(60);
    check(bayOld[0] < 0.6 * bay0[0] && bayOld[2] > 0.4, "pocket beach: with the distance measured along the rows the same bay is pulled straight",
      `curve ${bay0[0].toFixed(1)} m to ${bayOld[0].toFixed(1)} m in 60 days, the bed changed ${bayOld[2].toFixed(2)} m at most`);
    // and from that straightened bed the bay comes back, with the sand it has
    app.run("shoreFollow = true");
    const bayBack = bayRun(120);
    check(Math.abs(bayBack[0] - bay0[0]) < 0.25 * bay0[0] && bayBack[2] < 0.6 * bayOld[2] && Math.abs(bayBack[3] - bayOld[3]) < 0.02 * Math.max(1, Math.abs(bayOld[3])) + 0.5,
      "pocket beach: a bay that has been pulled straight comes most of the way back to its curve, with the sand it has",
      `curve ${bayOld[0].toFixed(1)} m back to ${bayBack[0].toFixed(1)} m in 120 days (${bay0[0].toFixed(1)} m at rest); the bed stands ${bayBack[2].toFixed(2)} m from rest at most; net ${bayOld[3].toFixed(2)} m before and ${bayBack[3].toFixed(2)} m after`);
    // on a straight shore the distance square to the shore is the distance along the row
    app.run(`obstacles = []; setCoastTerrain({ z: globalThis.__sz, cell: 2, sea: 10, name: 'plane' }); buildSolidMask(); solidMaskDirty = false; resetMorphology(); waveFieldStep()`);
    const straight = app.run(`(() => { shoreRefAt(0); const D = shoreDistance(0), mpp = REACH_CROSSSHORE / width; let worst = 0;
      for (let gy = 2; gy < GH - 2; gy++) { const xs = shoreRefAt(gy); for (let gx = 0; gx < GW; gx++) worst = Math.max(worst, Math.abs(D[gy * GW + gx] - (xs - (gx + 0.5) * DEPO_CELL) * mpp)); }
      return [worst, DEPO_CELL * mpp]; })()`);
    check(straight[0] < 0.5 * straight[1], "pocket beach: on a straight shore the distance square to the shore is the distance along the row",
      `${straight[0].toFixed(2)} m apart at most, with cells of ${straight[1].toFixed(2)} m`);
    app.run("obstacles = []; siteRemove()");
    Object.assign(app.cond, keepC);
    app.run(`buildSolidMask(); resizeCanvas(${W0s} + SIDEBAR_W, ${H0s}); windowResized(); resetMorphology(); waveFieldStep()`);
  }

  // The toggles: both on when the page opens. waves draws the crests each frame and nothing
  // when off; smooth blurs the wash on every bed refresh and not when off.
  const onAtStart = app.run("showWaves === true && smoothWash === true");
  const draws = () => app.run(`(() => { let n = 0; const g = drawingContext, d = g.stroke; g.stroke = () => { n++; };
    const lit = model.drawUnderlay(); g.stroke = d; return [n, lit]; })()`);
  const [nOn, litOn] = draws();
  app.run("showWaves = false"); const [nOff, litOff] = draws(); app.run("showWaves = true");
  const softens = () => app.run(`(() => { let n = 0; const s0 = softenBedSurface; softenBedSurface = () => { n++; return true; };
    updateBedBuffer(); softenBedSurface = s0; return n; })()`);
  const sOn = softens(); app.run("smoothWash = false"); const sOff = softens(); app.run("smoothWash = true");
  // And the softening itself: the bed surface is redrawn from a blurred copy of itself.
  const blur = app.run(`(() => { const rec = { cleared: 0, drawn: 0 }, scratch = { filter: '' };
    const fake = { width: 400, height: 300, getContext: () => ({ save() {}, restore() {}, setTransform() {},
      clearRect() { rec.cleared++; }, drawImage(src) { if (src === washScratch) rec.drawn++; } }) };
    const b0 = bedSurface; bedSurface = Object.assign({}, b0, { elt: fake });
    washScratch = { width: 0, height: 0, getContext: () => ({ clearRect() {}, drawImage() {},
      set filter(v) { scratch.filter = v; }, get filter() { return scratch.filter; } }) };
    const ok = softenBedSurface(); bedSurface = b0; washScratch = null;
    return { ok, filter: scratch.filter, cleared: rec.cleared, drawn: rec.drawn }; })()`);
  const blurOk = blur.ok && /^blur\(\d+px\)$/.test(blur.filter) && blur.cleared === 1 && blur.drawn === 1;
  check(onAtStart && nOn > 0 && litOn > 0 && nOff === 0 && litOff === 0 && sOn === 1 && sOff === 0 && blurOk,
        "waves and smooth are on when the page opens, waves draws crests only when on, smooth blurs the wash only when on",
        `on at start ${onAtStart}, crests drawn ${nOn} (lit ${litOn}) / off ${nOff}, wash softened ${sOn} / off ${sOff}, blur ${blur.filter}`);
  // Both are saved with the scene and put back from it.
  const kept = app.run(`(() => { showWaves = false; smoothWash = false; const sc = captureScene();
    showWaves = true; smoothWash = true; applySavedScene(sc); const back = [showWaves, smoothWash];
    showWaves = true; smoothWash = false; const sc2 = captureScene(); showWaves = false; smoothWash = true; applySavedScene(sc2);
    const back2 = [showWaves, smoothWash]; showWaves = true; smoothWash = true;
    return JSON.stringify({ saved: sc.view.model, back, back2 }); })()`);
  const kp = JSON.parse(kept);
  check(kp.back[0] === false && kp.back[1] === false && kp.back2[0] === true && kp.back2[1] === false,
        "waves and smooth are saved with the scene and put back", kept);
  // The wave diagram (2026-12-03): off when the page opens, drawn over the particles only when on, saved
  // with the scene. Its rays step along the model's own wave direction and stop on land, at a structure
  // or at the edge of the reach; its breaker line sits on each row's first breaking cell.
  const dg = JSON.parse(app.run(`(() => {
    const g = drawingContext, s0 = g.stroke; let n = 0; g.stroke = () => { n++; };
    const off0 = showDiagram; model.drawOverlay(); const nOff = n;
    showDiagram = true; n = 0; model.drawOverlay(); const nOn = n; g.stroke = s0;
    const sc = captureScene(); showDiagram = false; applySavedScene(sc); const back = showDiagram; showDiagram = false;
    const dxm = cellW * (REACH_CROSSSHORE / Math.max(width, 1)), dym = cellH * (REACH_ALONGSHORE / Math.max(height, 1));
    let worst = 0, ends = 0, rays = 0;
    for (const j0 of [10, 30, 50, 70]) {
      const pts = traceRay(j0, dxm, dym); rays++;
      for (let k = 1; k < pts.length; k++) {
        const a = pts[k - 1], b = pts[k], idx = IX(Math.round(a[0]), Math.round(a[1]));
        const ang = Math.atan2((b[1] - a[1]) * dym, (b[0] - a[0]) * dxm);
        worst = Math.max(worst, Math.abs(ang - waveAngle[idx]));
      }
      const e = pts[pts.length - 1], i = Math.round(e[0]), j = Math.round(e[1]);
      const edge = i < 1 || i > NX || j < 1 || j > NY || Math.round(e[0] + Math.cos(waveAngle[IX(i, j)]) * 0.5 * Math.min(dxm, dym) / dxm) > NX ||
        Math.round(e[1] + Math.sin(waveAngle[IX(i, j)]) * 0.5 * Math.min(dxm, dym) / dym) > NY || Math.round(e[1] + Math.sin(waveAngle[IX(i, j)]) * 0.5 * Math.min(dxm, dym) / dym) < 1;
      if (e[4] || edge) ends++;
    }
    return JSON.stringify({ off0, nOff, nOn, back, worst, ends, rays });
  })()`));
  check(dg.off0 === false && dg.nOff === 0 && dg.nOn > 0 && dg.back === true && dg.worst < 1e-6 && dg.ends === dg.rays,
        "the wave diagram is off when the page opens, draws only when on, is saved with the scene, and its rays follow the model's wave direction to land, a structure or the edge",
        JSON.stringify(dg));
  Object.assign(app.cond, { Hs: 1.20, Tp: 8.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
  app.resetMorph(); app.waveFieldStep();
}

console.log("");
// --- along the shore: the bed evens out from row to row, sand is kept, a structure stops it;
//     and a grain's deposit is sized by model time, not by the frame
{
  Object.assign(app.cond, { Hs: 1.20, Tp: 8.0, dirDeg: 0, spreadDeg: 0, waterLevel: 0 });
  app.resetMorph(); app.waveFieldStep();
  const r = JSON.parse(app.run(`(() => {
    const keepSolid = solid.slice(), keepDepo = depoGrid.slice(), keepPick = pickGrid.slice();
    depoGrid.fill(0); pickGrid.fill(0);
    // A wet cell in the surf zone halfway along, found from the live bed.
    const gy = Math.floor(GH / 2), gyA = gy - 6, gyB = gy + 6;
    let gx = -1;
    for (let g = 0; g < GW; g++) { const z = bedZ((g + 0.5) * DEPO_CELL, (gy + 0.5) * DEPO_CELL) * M_PER_BED_UNIT; if (z < -1.5 && z > -3) gx = g; }
    const at = (g, x) => morphGrid[g * GW + x];
    const run = (wall) => {
      resetMorphology(); solid.set(keepSolid);
      if (wall) { const x = (gx + 0.5) * DEPO_CELL; for (let i = 0; i <= NX + 1; i++) solid[IX(i, Math.round(((gyB - 0.5) * DEPO_CELL) / cellH))] = 1; }
      for (const g of [gyA, gyB]) morphGrid[g * GW + gx] = 20;     // one metre up, two rows
      let colBefore = 0; for (let g = 0; g < GH; g++) colBefore += at(g, gx);
      const tot0 = morphGrid.reduce((a, v) => a + v, 0);
      morphologyStep(3600);
      const tot1 = morphGrid.reduce((a, v) => a + v, 0);
      return { nbA: at(gyA + 1, gx), nbB: at(gyB - 1, gx), peakA: at(gyA, gx), tot0, tot1 };
    };
    const open = run(false), walled = run(true);
    resetMorphology(); solid.set(keepSolid); depoGrid.set(keepDepo); pickGrid.set(keepPick);
    // Deposit size: the same grain at the default rate and at four times the model time.
    const keep = lastDtModel;
    lastDtModel = DEPO_DT_REF; const a1 = model.rules.depositAmount();
    lastDtModel = 4 * DEPO_DT_REF; const a4 = model.rules.depositAmount();
    lastDtModel = keep;
    return JSON.stringify({ gx, open, walled, a1, a4, ref: GRAIN_LOAD * DEPO_AMOUNT });
  })()`));
  const o = r.open, w = r.walled;
  const spreads = o.nbA > 0.01 && o.nbB > 0.01 && o.peakA < 20;
  const kept = Math.abs(o.tot1 - o.tot0) / Math.abs(o.tot0 || 1) < 0.02;
  const stopped = Math.abs(w.nbB) < 1e-3 * w.nbA && w.nbA > 0.01;
  const sized = Math.abs(r.a1 - r.ref) < 1e-9 && Math.abs(r.a4 - 4 * r.ref) < 1e-9;
  check(r.gx >= 0 && spreads && kept && stopped && sized,
        "along the shore a bump spreads to the next rows and sand is kept, a structure stops it, and a grain's deposit grows with model time",
        `cell ${r.gx}: bump 1 m -> ${(o.peakA * 0.05).toFixed(2)} m, next rows +${(o.nbA * 50).toFixed(1)}/+${(o.nbB * 50).toFixed(1)} mm, ` +
        `sand ${o.tot0.toFixed(1)} -> ${o.tot1.toFixed(1)}, behind a wall ${(w.nbB * 50).toFixed(3)} mm (open side +${(w.nbA * 50).toFixed(1)}), ` +
        `deposit ${r.a1} at the default rate, ${r.a4} at four times`);
  app.resetMorph(); app.waveFieldStep();
}

console.log("");
// --- convergence probe: runs, reports a finite drift, and leaves the live bed untouched
{
  stormCond(); app.waveFieldStep();
  for (let i = 0; i < 6; i++) app.morphStep(900);
  const before = Array.from(app.getState().morph);
  const c = app.convergenceProbe(900, 12);
  const after  = Array.from(app.getState().morph);
  const restored = before.length === after.length && before.every((v, i) => v === after[i]);
  check(!!c && isFinite(c.dBar) && isFinite(c.dMeanM) && isFinite(c.dMaxM) && restored,
        "convergence probe reports a drift and restores the bed",
        c ? `dBar ${c.dBar.toFixed(2)} m, dMean ${c.dMeanM.toFixed(4)} m, dMax ${c.dMaxM.toFixed(3)} m, restored ${restored}` : "null");

  // The app's own timestep at 2 model days/s and a 60 Hz frame, which is the setting a
  // reader actually gets. Reported, not asserted: if this is not converged that is a
  // finding about the model, not a broken test.
  const dtApp = (16.7 / 1000) * 2.0 * 86400;
  const c2 = app.convergenceProbe(dtApp, 12);
  check(!!c2 && isFinite(c2.dMeanM) && isFinite(c2.dMaxM),
        "convergence probe runs at the default timestep",
        c2 ? `dt ${(dtApp / 3600).toFixed(2)} h, dBar ${c2.dBar.toFixed(1)} m, dMean ${c2.dMeanM.toFixed(4)} m, dMax ${c2.dMaxM.toFixed(2)} m` : "null");
}

if (failures === 0) console.log("HARNESS PASS");
else console.log(`HARNESS FAIL — ${failures} check(s)`);

// ============================================================ frame budget
if (process.env.BENCH) {
  const time = (label, fn, n) => {
    fn();
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < n; i++) fn();
    const ms = Number(process.hrtime.bigint() - t0) / 1e6 / n;
    console.log(`  ${label.padEnd(30)} ${ms.toFixed(2)} ms`);
    return ms;
  };
  console.log("\n=== frame budget (mean of N) ===");
  const full = time("draw()", () => app.draw(), 60);
  const wave = time("waveFieldStep()", () => app.waveFieldStep(), 60);
  const morph = time("morphStep(1 day)", () => app.morphStep(86400), 20);
  const long  = time("computeLongshore()", () => app.computeLongshore(), 20);
  const parts = time("updateParticles()", () => app.updateParticles(), 60);
  const bed   = time("buildSolidMask()", () => app.buildSolid(), 60);
  const r = (lbl, fn, n) => { if (typeof fn === 'function') { try { time(lbl, () => fn(), n); } catch(e) {} } };
  r('  drawFlowField()', app.rDrawFlow, 30);
  r('  drawParticles()', app.rParticles, 30);
  r('  drawParticlesToBuffer()', app.rParticlesToBuffer, 30);
  r('  drawSpotElevations()', app.rSpot, 30);
  r('  drawBedProfile()', app.rBedProfile, 30);
  r('  drawObstacles()', app.rObstacles, 30);
  r('  drawGhost()', app.rGhost, 30);
  r('  drawTimeline()', app.rTimeline, 30);
  r('  drawDeposition()', app.rDeposition, 30);
  r('  updateBedBuffer()', app.rUpdateBedBuffer, 10);
  r('  redrawDepoBuffer()', app.rRedrawDepo, 10);
  r('  applyLongshore(1d)', () => app.rApplyLong(app, 86400), 10);
  r('  computeBarDistance()', app.rBarDist, 30);
  let xb = 0;
  try { xb = time("buildXBeach()", () => app.buildXBeach({ hours: 6, morfac: 10 }), 5); } catch (e) {}
  console.log("");
  console.log(`  60 fps budget is 16.67 ms; measured draw() ${full.toFixed(2)} ms ` +
              `(${(1000 / full).toFixed(0)} fps ceiling)`);
  console.log(`  share: wave ${(wave / full * 100).toFixed(0)}%, morph ${(morph / full * 100).toFixed(0)}%, ` +
              `longshore ${(long / full * 100).toFixed(0)}%, particles ${(parts / full * 100).toFixed(0)}%`);
}


// ============================================================ XBeach comparison, against the recorded run
{
  const fs = require('fs');
  const refPath = require('path').join(require('path').dirname(require('path').resolve(process.argv[2] || 'index.html')), 'dev', 'xbeach-reference.json');
  if (fs.existsSync(refPath)) {
    const ref = JSON.parse(fs.readFileSync(refPath, 'utf8'));
    const m = ref.meta;

    // The reference is only meaningful if it was produced from this geometry.
    const geomOk = Math.abs(m.reachCross - D.cross) < 1e-6 &&
                   Math.abs(m.reachAlong - D.along) < 1e-6;
    const xb = ref.finalDz;
    const corr = (dz) => {
      const mask = dz.map((v, i) => Math.abs(v) > 0.03 || Math.abs(xb[i]) > 0.03);
      const idx = mask.map((v, i) => (v ? i : -1)).filter(i => i >= 0);
      if (idx.length < 3) return { r: 0, n: idx.length };
      const a = idx.map(i => xb[i]), b = idx.map(i => dz[i]);
      const ma = a.reduce((s, v) => s + v, 0) / a.length;
      const mb = b.reduce((s, v) => s + v, 0) / b.length;
      let num = 0, da = 0, db = 0;
      for (let i = 0; i < a.length; i++) {
        num += (a[i] - ma) * (b[i] - mb);
        da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2;
      }
      return { r: (da > 0 && db > 0) ? num / Math.sqrt(da * db) : 0, n: idx.length };
    };

    const dzEqual = runProfile(STORM_COND, m.modelDays);
    const dzCal   = runProfile(STORM_COND, m.browserDaysForPattern || m.modelDays);
    const eq = corr(dzEqual);
    const ca = corr(dzCal);
    const dz = dzCal;
    const idx = { length: ca.n };
    const r = ca.r;

    console.log(`\n=== xbeach comparison (recorded storm run) ===`);
    console.log(`reference: erosion ${ref.summary.min} m at x=${ref.summary.xMin}, accretion ${ref.summary.max} m at x=${ref.summary.xMax}`);
    console.log(`interface: erosion ${Math.min(...dz).toFixed(3)} m at x=${(dz.indexOf(Math.min(...dz)) * (D.cross / 120)).toFixed(0)}, ` +
                `accretion ${Math.max(...dz).toFixed(3)} m`);
    console.log(`equal morphological time (${m.modelDays} d): correlation ${eq.r.toFixed(3)} over ${eq.n} cells  [range ${Math.min(...dzEqual).toFixed(3)} .. ${Math.max(...dzEqual).toFixed(3)}]`);
    console.log(`pattern-calibrated   (${m.browserDaysForPattern} d): correlation ${ca.r.toFixed(3)} over ${ca.n} cells  [range ${Math.min(...dzCal).toFixed(3)} .. ${Math.max(...dzCal).toFixed(3)}]`);
    console.log(geomOk ? `` : `  NOTE: reference geometry differs from the current reach; comparison is stale.`);

    check(geomOk, "xbeach reference matches the current geometry",
          `reach ${D.cross}x${D.along} m`);
    check(idx.length > 5, "interface responds where xbeach responds", `${idx.length} active cells`);

    const bMin = Math.min(...dz), bMax = Math.max(...dz);
    check(Math.abs(bMax) > 0.02, "interface moves sediment under storm", `${bMax.toFixed(3)} m`);

    // Recorded, not asserted: the models do not agree yet. This is a regression tripwire,
    // not a pass mark. Raising it means the physics improved and the reference needs redoing.
    check(eq.r > 0.5, "spatial pattern matches xbeach", eq.r.toFixed(3));
    // The point of the transport rewrite: at equal morphological time the interface should
    // move a comparable amount of sand, not 15x less.
    const xbAmp = Math.max(...xb.map(Math.abs));
    const bAmp = Math.max(...dzEqual.map(Math.abs));
    const ratio = bAmp / xbAmp;
    console.log(`amplitude at equal time: ${bAmp.toFixed(3)} vs xbeach ${xbAmp.toFixed(3)} m (ratio ${ratio.toFixed(2)})`);
    check(ratio > 0.6 && ratio < 1.6, "moves comparable sediment at equal time", ratio.toFixed(2));
  }
}


// ============================================================ storm case for XBeach comparison
if (process.env.XB_STORM || process.env.XB_CASE2) {
  Object.assign(app.cond, process.env.XB_CASE2 ? CASE2_COND : STORM_COND);
  app.obstacles.length = 0;
  app.buildSolid();
  app.resetMorph();

  const sx = app.buildXBeach({ hours: 6, morfac: 10 });
  const e2 = new TextEncoder();
  const z2 = app.zipStore([
    { name: 'params.txt',  data: e2.encode(sx.params)  },
    { name: 'bed.dep',     data: e2.encode(sx.bed)     },
    { name: 'jonswap.txt', data: e2.encode(sx.jonswap) },
  ]);
  const dst = process.env.XB_CASE2 || process.env.XB_STORM;
  require('fs').writeFileSync(dst, Buffer.from(z2));
  console.log(`wrote case -> ${dst}`);
}

// ============================================================ any case for XBeach, as files
// XB_CASE='{"Hs":3.4,"Tp":12,"dirDeg":-28,"spreadDeg":18,"waterLevel":0.8,"d50":0.5}' XB_OUT=dir
// writes params.txt, bed.dep, jonswap.txt and conditions.json for a 10 model-day run
// (24 h at morfac 10), the length every reference in dev/ uses. The bed is the default bed
// for that grain size. conditions.json is what dev/record_xbeach.py takes as its last argument.
if (process.env.XB_CASE && process.env.XB_OUT) {
  const fs = require('fs');
  const c = Object.assign({}, STORM_COND, JSON.parse(process.env.XB_CASE));
  Object.assign(app.cond, c);
  // the live array: by this point the page has replaced the one app.obstacles holds
  app.run("obstacles").length = 0;
  // XB_GROYNE='{"tipM":330,"yM":200,"wM":8}': a groyne from the land edge out to tipM metres
  // from the offshore edge, wM wide, centred yM along the shore. XB_HOURS sets the run length.
  if (process.env.XB_GROYNE) {
    const g = JSON.parse(process.env.XB_GROYNE), W = app.run("width"), H = app.run("height");
    const tipPx = g.tipM * W / 600, yPx = g.yM * H / 400, hPx = (g.wM || 8) * H / 400;
    app.run("obstacles").push({ type: 'rect', kind: 'structure', x: (tipPx + W) / 2, y: yPx, w: W - tipPx, h: hPx,
                         rotation: 0, clips: [{ start: 0, dur: 1e6 }] });
  }
  app.buildSolid();
  app.resetMorph();
  const sx = app.buildXBeach({ hours: +(process.env.XB_HOURS || 24), morfac: 10 });
  fs.mkdirSync(process.env.XB_OUT, { recursive: true });
  fs.writeFileSync(process.env.XB_OUT + '/params.txt', sx.params);
  fs.writeFileSync(process.env.XB_OUT + '/bed.dep', sx.bed);
  fs.writeFileSync(process.env.XB_OUT + '/jonswap.txt', sx.jonswap);
  if (sx.neLayer) fs.writeFileSync(process.env.XB_OUT + '/ne_layer.dep', sx.neLayer);
  console.log(`structure cells in the case: ${sx.nStruct}`);
  fs.writeFileSync(process.env.XB_OUT + '/conditions.json', JSON.stringify(
    { Hs: c.Hs, Tp: c.Tp, dirDeg: c.dirDeg, spreadDeg: c.spreadDeg, waterLevel: c.waterLevel, d50: c.d50 }));
  console.log(`wrote XBeach case -> ${process.env.XB_OUT}`);
}

// ============================================================ storm profile, shared

function runProfile(cond, modelDays, daily, resetUnder) {
  // resetUnder: conditions the bed is reset and first stepped under, before cond is applied.
  // The page does this: the beach is set up in calm and the storm arrives afterwards.
  Object.assign(app.cond, resetUnder || cond);
  app.obstacles.length = 0;
  app.buildSolid();
  app.resetMorph();
  app.setYear(0);
  if (resetUnder) { app.morphStep(1e-6); Object.assign(app.cond, cond); }

  const sample = () => {
    const prof = [];
    for (let i = 0; i <= 120; i++) {
      let sum = 0;
      for (let j = 0; j <= 40; j++) {
        const xm = i * (D.cross / 120), ym = j * (D.along / 40);
        sum += app.bedZ(xm * (width / D.cross), ym * (height / D.along)) * D.mpbu;
      }
      prof.push(sum / 41);
    }
    return prof;
  };

  const before = sample();
  const dailyOut = [];
  const steps = 400;
  for (let k = 0; k < steps; k++) {
    // The breakpoint is measured from the breaking cells, so the wave field must exist before
    // it can be measured. Without this the dump scored against the stale default of 60 m while
    // the checks used the real one, which is why the scored profile and the check disagreed
    // about where the bar was.
    if (app.waveFieldStep) app.waveFieldStep(0.1);
    if (app.computeBarDist) app.computeBarDist();
    app.morphStep((modelDays * 86400) / steps);
    if (daily && (k + 1) % Math.round(steps / modelDays) === 0) {
      const now = sample();
      dailyOut.push(now.map((v, i) => +(v - before[i]).toFixed(5)));
    }
  }
  if (daily) return dailyOut;
  const after = sample();
  return after.map((v, i) => v - before[i]);
}

// ============================================================ profile dump
if (process.env.MORPH_DUMP) {
  const dz = runProfile(STORM_COND, process.env.MORPH_STORM ? 25 : 2.5);
  require('fs').writeFileSync(process.env.MORPH_DUMP, JSON.stringify({ dz }));
  console.log(`wrote profile -> ${process.env.MORPH_DUMP}`);
}

if (process.env.FAST) console.log('FAST=1: the two long groyne runs were left out. Run without FAST before a push.');
if (failures > 0) process.exit(1);
