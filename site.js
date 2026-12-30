// site.js for the coastal interface: the XBeach case export.
//
// index.html is the shared interface and model.js is the coastal model. This file is what
// this repo does with the scene: it writes the drawn beach and the wave conditions as an
// XBeach case and downloads it as a ZIP, entirely in the browser. See SITE EXTENSION POINT
// in index.html for what a backend can provide.


// ─────────────────────────────────────────────
// XBEACH EXPORT  (Phase 5)
// ─────────────────────────────────────────────
// Frames the current state as a case XBeach can read. Units are the whole story here:
// params.txt wants D50 in METRES, this interface works in millimetres; bed.dep wants
// elevations positive UP, so posdwn = -1 rather than flipping the data.

const XB_NX = 120;          // cross-shore cells

const XB_NY = 40;           // alongshore cells

const XB_DTHETA = 10;       // directional resolution, degrees

let xbHours = 6;            // simulated storm duration

let xbMorfac = 10;          // morphological acceleration factor

let xbStatus = '';

const CRC_TABLE = (function () {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}


/** Minimal store-only ZIP. One file in, three files out, no library. */
function zipStore(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;

  for (let f = 0; f < files.length; f++) {
    const nameBytes = enc.encode(files[f].name);
    const data = files[f].data;
    const crc = crc32(data), size = data.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(8, 0, true);            // stored, no compression
    // A valid DOS date, 1 January 1980 (it was 0, which unzip tools report as invalid)
    dv.setUint16(10, 0, true); dv.setUint16(12, 0x0021, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, size, true);
    dv.setUint32(22, size, true);
    dv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    parts.push(lh, data);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(12, 0, true); cv.setUint16(14, 0x0021, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    central.push(ch);

    offset += lh.length + size;
  }

  let cSize = 0;
  for (let i = 0; i < central.length; i++) cSize += central[i].length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cSize + 22);
  let p = 0;
  for (let i = 0; i < parts.length; i++) { out.set(parts[i], p); p += parts[i].length; }
  for (let i = 0; i < central.length; i++) { out.set(central[i], p); p += central[i].length; }
  out.set(eocd, p);
  return out;
}


/** Bed level at an XBeach grid corner, metres, positive up. */
// A structure (groyne, breakwater, seawall) as XBeach sees it: a cell of the case grid that
// lies in a structure of the scene. It is written as hard ground, raised to the structure's
// crest (its height slider, metres above datum) and with no erodible sand (ne_layer 0), so a
// surge over the crest overtops it in XBeach as in the model. The export used to leave every
// structure out (2026-11-17 stress test), then raised every one to 3 m above the water, as in
// the groyne reference runs (dev/xbeach-groyne-reference.json), until heights came in
// (2026-11-18). Returns the crest, or NaN.
function xbCrestAt(i, j) {
  const px = i * (REACH_CROSSSHORE / XB_NX) * (width / REACH_CROSSSHORE);
  const py = j * (REACH_ALONGSHORE / XB_NY) * (height / REACH_ALONGSHORE);
  const fi = Math.max(1, Math.min(NX, Math.round(px / cellW)));
  const fj = Math.max(1, Math.min(NY, Math.round(py / cellH)));
  coastStructures();
  return structCrest[IX(fi, fj)];
}

function xbBedAt(i, j) {
  const xm = i * (REACH_CROSSSHORE / XB_NX);       // offshore at 0, dune at the land edge
  const ym = j * (REACH_ALONGSHORE / XB_NY);
  const px = xm * (width / REACH_CROSSSHORE);
  const py = ym * (height / REACH_ALONGSHORE);
  return bedZ(px, py) * M_PER_BED_UNIT;
}


/** Directional spread in degrees to the JONSWAP s parameter: s = 2/sigma^2 - 1. */
function spreadToS(deg) {
  const sig = Math.max(1, deg) * Math.PI / 180;
  const s = 2 / (sig * sig) - 1;
  return Math.min(1000, Math.max(1, s));
}


/** Shore-normal angle to nautical mainang. 270 deg is waves from the west, travelling +x. */
function dirToNautical(dirDeg) {
  let a = ((270 - dirDeg) % 360 + 360) % 360;
  if (a < 180) a += 360;
  return a;
}

function buildXBeach(opts) {
  opts = opts || {};
  const hours  = opts.hours  || xbHours;
  const morfac = opts.morfac || xbMorfac;
  const tstop  = Math.round(hours * 3600);
  const dx = REACH_CROSSSHORE / XB_NX;
  const dy = REACH_ALONGSHORE / XB_NY;

  // ---------------- params.txt
  const L = [];
  L.push('%%% XBeach case exported from the Coastal Sediment Interface');
  L.push('%%% Bed elevations are positive UP, posdwn -1.');   // no "=" in a comment: XBeach reads it as a key
  L.push('');
  L.push('%%% Grid parameters %%%');
  L.push('depfile   = bed.dep');
  L.push('posdwn    = -1');
  L.push('nx        = ' + XB_NX);
  L.push('ny        = ' + XB_NY);
  L.push('dx        = ' + dx.toFixed(6));
  L.push('dy        = ' + dy.toFixed(6));
  L.push('vardx     = 0');
  L.push('alfa      = 0');
  L.push('xori      = 0');
  L.push('yori      = 0');
  L.push('');
  L.push('%%% Directional grid %%%');
  L.push('thetamin  = 180');
  L.push('thetamax  = 360');
  L.push('dtheta    = ' + XB_DTHETA);
  L.push('thetanaut = 1');
  L.push('');
  L.push('%%% Model time %%%');
  L.push('tstart    = 0');
  L.push('tstop     = ' + tstop);
  L.push('');
  L.push('%%% Physical processes %%%');
  L.push('swave     = 1');
  L.push('lwave     = 1');
  L.push('flow      = 1');
  L.push('sedtrans  = 1');
  L.push('morphology = 1');
  L.push('nonh      = 0');
  L.push('');
  L.push('%%% Constants %%%');
  L.push('rho       = ' + RHO);
  L.push('g         = ' + GRAV);
  L.push('');
  L.push('%%% Water level %%%');
  L.push('zs0       = ' + conditions.waterLevel.toFixed(4));
  L.push('');
  L.push('%%% Wave boundary condition %%%');
  L.push('instat    = jons');
  L.push('bcfile    = jonswap.txt');
  L.push('rt        = 3600');
  L.push('dtbc      = 0.5');
  L.push('');
  L.push('%%% Sediment %%%');
  L.push('%%% D50 and D90 are in METRES here; the interface works in millimetres.');
  L.push('D50       = ' + (conditions.d50 / 1000).toFixed(6));
  L.push('D90       = ' + (conditions.d50 * 2 / 1000).toFixed(6));
  L.push('rhos      = 2650');
  L.push('por       = 0.4');
  L.push('ngd       = 1');
  L.push('nd        = 30');
  L.push('');
  // ---------------- structures
  buildSolidMask();
  let nStruct = 0;
  const hard = [];
  for (let j = 0; j <= XB_NY; j++) { const r = []; for (let i = 0; i <= XB_NX; i++) { const h = xbCrestAt(i, j); r.push(h); if (Number.isFinite(h)) nStruct++; } hard.push(r); }
  if (nStruct) {
    L.push('%%% Structures: hard cells in ne_layer.dep (0 m of erodible sand) %%%');
    L.push('struct    = 1');
    L.push('ne_layer  = ne_layer.dep');
    L.push('');
  }

  L.push('%%% Morphology %%%');
  L.push('morfac    = ' + morfac);
  L.push('morstart  = 0');
  L.push('morfacopt = 1');
  L.push('wetslp    = 0.3');
  L.push('dryslp    = 1.0');
  L.push('');
  L.push('%%% Output %%%');
  // fortran = unformatted binary, which the plain (non-netCDF) executable supports.
  // A build configured --with-netcdf can switch this to netcdf.
  L.push('outputformat = fortran');
  L.push('tintg     = ' + Math.max(60, Math.round(tstop / 20)));
  L.push('nglobalvar = 3');
  L.push('zb');
  L.push('zs');
  L.push('H');
  const params = L.join('\n') + '\n';

  // ---------------- bed.dep : ny+1 rows of nx+1 values, positive up
  const rows = [];
  for (let j = 0; j <= XB_NY; j++) {
    const vals = [];
    for (let i = 0; i <= XB_NX; i++) {
      const z = xbBedAt(i, j);
      vals.push((Number.isFinite(hard[j][i]) ? Math.max(z, hard[j][i]) : z).toFixed(4));
    }
    rows.push(vals.join(' '));
  }
  const bed = rows.join('\n') + '\n';
  // erodible sand thickness: none in a structure, more than the model can move elsewhere
  const neLayer = nStruct ? hard.map(r => r.map(h => (Number.isFinite(h) ? 0 : 10).toFixed(1)).join(' ')).join('\n') + '\n' : null;

  // ---------------- jonswap.txt
  const J = [];
  J.push('Hm0 = ' + conditions.Hs.toFixed(3));
  J.push('Tp = ' + conditions.Tp.toFixed(2));
  J.push('mainang = ' + dirToNautical(conditions.dirDeg).toFixed(1));
  J.push('gammajsp = 3.3');
  J.push('s = ' + spreadToS(conditions.spreadDeg).toFixed(1));
  // The spectrum's top frequency must lie above its peak: 0.3 Hz is below the peak of waves
  // shorter than 3.3 s.
  J.push('fnyq = ' + Math.max(0.3, 2 / Math.max(conditions.Tp, 0.5)).toFixed(3));
  const jonswap = J.join('\n') + '\n';

  return { params: params, bed: bed, jonswap: jonswap, neLayer: neLayer, nStruct: nStruct, nx: XB_NX, ny: XB_NY, tstop: tstop };
}

// run.sh and run.bat: one command that runs the case. They use the xbeach on the PATH, or
// the binary named in the XBEACH variable. A ZIP made in the browser carries no executable
// bit, so the README runs the shell script through sh.
function xbRunSh() {
  return [
    '#!/bin/sh',
    '# Runs this XBeach case:  sh run.sh',
    '# Uses the xbeach on the PATH, or the one you name:  XBEACH=/path/to/xbeach sh run.sh',
    'cd "$(dirname "$0")" || exit 1',
    'XB="${XBEACH:-xbeach}"',
    'if ! command -v "$XB" >/dev/null 2>&1; then',
    '  echo "XBeach was not found. Put xbeach on the PATH, or run:" >&2',
    '  echo "  XBEACH=/path/to/xbeach sh run.sh" >&2',
    '  exit 1',
    'fi',
    '"$XB" || { echo "XBeach stopped with an error, see XBlog.txt" >&2; exit 1; }',
    'echo "done. Bed levels over time are in zb.dat, the log is XBlog.txt"',
  ].join('\n') + '\n';
}

// make_result.py: after XBeach has run, writes result.json, which the "open scene" button reads back:
// the scene, the bed as sent and as XBeach left it, and the wave height at the end. Python 3 with
// nothing else installed. zb.dat is plain doubles, (nx+1) x (ny+1) a record, x fastest, no header
// (see dev/record_xbeach.py for the convention).
function xbMakeResultPy() {
  return [
    '#!/usr/bin/env python3',
    '"""Writes result.json from this XBeach run, for the Coastal Sediment Interface: open it there',
    'with the "open scene" button to see what XBeach did to the beach beside what the interface does.',
    'Run it in this folder after XBeach:  python3 make_result.py"""',
    'import json, os, re, struct, sys, time',
    'os.chdir(os.path.dirname(os.path.abspath(__file__)))',
    'def param(name, cast=float):',
    '    m = re.search(r"^\\s*" + name + r"\\s*=\\s*([^\\s%]+)", open("params.txt").read(), re.M)',
    '    return cast(m.group(1)) if m else None',
    'nx, ny = param("nx", int), param("ny", int)',
    'n = (nx + 1) * (ny + 1)',
    'def records(name):',
    '    if not os.path.exists(name): return 0, None',
    '    size = os.path.getsize(name) // (8 * n)',
    '    if size == 0: return 0, None',
    '    with open(name, "rb") as f:',
    '        f.seek((size - 1) * 8 * n)',
    '        return size, struct.unpack("<%dd" % n, f.read(8 * n))',
    'outs, zb = records("zb.dat")',
    'if not zb: sys.exit("no zb.dat here: run XBeach first")',
    'zb0 = [float(v) for v in open("bed.dep").read().split()]',
    'if len(zb0) != n: sys.exit("bed.dep does not have (nx+1) x (ny+1) values")',
    '_, H = records("H.dat")',
    'r4 = lambda a: [round(v, 4) for v in a]',
    'tstop, morfac = param("tstop"), param("morfac") or 1',
    'res = {"kind": "xbeach-result", "v": 1, "tab": "coast", "solver": "XBeach",',
    '       "made": time.strftime("%Y-%m-%dT%H:%M:%S"), "nx": nx, "ny": ny, "dx": param("dx"), "dy": param("dy"),',
    '       "tstop": tstop, "morfac": morfac, "morphDays": tstop * morfac / 86400, "outputs": outs,',
    '       "zb0": r4(zb0), "zb": r4(zb), "H": r4(H) if H else None,',
    '       "scene": json.load(open("scene.json"))}',
    'json.dump(res, open("result.json", "w"), separators=(",", ":"))',
    'print("wrote result.json: %d outputs, the bed after %.2f days of beach change" % (outs, res["morphDays"]))',
  ].join('\n') + '\n';
}

function xbRunBat() {
  return [
    '@echo off',
    'rem Runs this XBeach case. Double-click it, or run it from a command prompt.',
    'rem Uses xbeach.exe on the PATH, or the one you name:  set XBEACH=C:\\path\\to\\xbeach.exe',
    'cd /d "%~dp0"',
    'if "%XBEACH%"=="" set XBEACH=xbeach.exe',
    '"%XBEACH%"',
    'if errorlevel 1 (',
    '  echo.',
    '  echo XBeach did not run or stopped with an error. If it was not found, put xbeach.exe',
    '  echo on the PATH or set XBEACH to its full path. Otherwise see XBlog.txt.',
    ')',
    'pause',
  ].join('\r\n') + '\r\n';
}

function xbReadme(p, hours, morfac) {
  const outs = Math.floor(p.tstop / Math.max(60, Math.round(p.tstop / 20))) + 1;
  return [
    '# Coastal Sediment Interface -> XBeach case',
    '',
    'This folder is a complete XBeach case made from the scene in the interface: the bed as it',
    'is at the moment of export (drawn, then moved by the model), the structures as hard ground,',
    'the waves and water level as they were set. A nourishment adds sand only while the model',
    'runs, so the case has what it had placed by then and no more.',
    'Rock objects are the structures. A zone of sand or soft ground is written as ordinary',
    'sand: the case has one sand, so a zone moves at that sand\'s rate and toward that sand\'s',
    'profile in XBeach, whatever grain it was given in the interface.',
    '',
    '## Run',
    '',
    'You need an XBeach executable (https://xbeach.org, source at github.com/openearth/xbeach).',
    'A serial build without netCDF is enough. Unpack the ZIP, then from this folder:',
    '',
    '    sh run.sh        Linux and macOS',
    '    run.bat          Windows',
    '',
    'Both use the xbeach on the PATH. To use another one, set XBEACH to its full path first.',
    'A Windows build made with MSYS2 also needs C:\\msys64\\mingw64\\bin on the PATH.',
    'Running by hand is the same thing: start xbeach in this folder and it reads params.txt.',
    '',
    '## What is in the case',
    '',
    '    params.txt   the run: ' + p.nx + ' x ' + p.ny + ' cells, ' + hours + ' h of storm (tstop ' + p.tstop + ' s), morfac ' + morfac,
    '    bed.dep      bed levels in metres, positive up, one cross-shore transect per row,',
    '                 offshore first: ' + (p.ny + 1) + ' rows of ' + (p.nx + 1) + ' values',
    '    jonswap.txt  the wave spectrum at the offshore boundary',
  ].concat(p.neLayer ? [
    '    ne_layer.dep the erodible sand over each cell, same layout as bed.dep: 0 in the ' + p.nStruct + ' cells',
    '                 of structures (raised to their crests in bed.dep), 10 m elsewhere',
  ] : []).concat([
    '    run.sh, run.bat   run the case',
    '    scene.json   the scene itself, for the interface',
    '',
    'With morfac ' + morfac + ' the bed changes as it would over ' + (hours * morfac) + ' h.',
    '',
    '## What comes out',
    '',
    '    zb.dat   bed level        zs.dat   water level        H.dat   wave height',
    '',
    'Each is a plain file of 8-byte reals with no header: ' + ((p.nx + 1) * (p.ny + 1)) + ' values (' + (p.nx + 1) + ' x ' + (p.ny + 1) + ') for',
    'each of about ' + outs + ' output times. xy.dat holds the grid, dims.dat its size, and XBlog.txt the log.',
    'For netCDF output, use a build with netCDF and set outputformat = netcdf in params.txt.',
    '',
    '## Open the scene again',
    '',
    'In the Coastal Sediment Interface, on the coast tab, press "open scene" and pick scene.json or',
    'the ZIP itself. The drawing and the settings come back; the run starts fresh.',
  ]).join('\n') + '\n';
}

// Everything the export packs, as text: the case, the scripts that run it, and the scene.
function xbeachCaseFiles(opts) {
  opts = opts || {};
  const hours = opts.hours || xbHours, morfac = opts.morfac || xbMorfac;
  const p = buildXBeach({ hours: hours, morfac: morfac });
  return [
    { name: 'params.txt',  text: p.params  },
    { name: 'bed.dep',     text: p.bed     },
    { name: 'jonswap.txt', text: p.jonswap },
  ].concat(p.neLayer ? [{ name: 'ne_layer.dep', text: p.neLayer }] : []).concat([
    { name: 'README.md',   text: xbReadme(p, hours, morfac) },
    { name: 'run.sh',      text: xbRunSh() },
    { name: 'run.bat',     text: xbRunBat() },
    { name: 'make_result.py', text: xbMakeResultPy() },
    { name: 'scene.json',  text: sceneFileText() },
  ]);
}

function exportXBeach() {
  const enc = new TextEncoder();
  const files = xbeachCaseFiles().map(function (f) { return { name: f.name, data: enc.encode(f.text) }; });
  const zip = zipStore(files);
  const blob = new Blob([zip], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'xbeach-case.zip';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 2000);

  const el = document.getElementById('xb-status');
  if (el) el.textContent = 'exported ' + (zip.length / 1024).toFixed(1) + ' KB · ' +
                           XB_NX + 'x' + XB_NY + ' cells · run.sh or run.bat runs it, "open scene" reads it back';
}

// THE XBEACH RESULT
// result.json from a run of the exported case (make_result.py writes it), opened with "open scene" or from
// the desktop's Runs. The page has already opened the scene inside it (see RUN RESULTS in index.html).
// Then the interface runs its own beach for the same morphological time XBeach did (tstop x morfac),
// from the beach as drawn and under the same waves, the way dev/headless_harness.js scores it against
// the recorded XBeach runs, and runs on from there. Three maps show the change of bed in each and the difference,
// on XBeach's grid, and the sidebar gives the numbers README.md uses: the middle rows' profiles, clear
// of the side boundaries, their correlation, the peak amplitude and the sand deposited.
let xbResult = null;
let xbResultShown = true;

function xbCornerBed() {
  const out = new Float32Array((XB_NX + 1) * (XB_NY + 1));
  for (let j = 0; j <= XB_NY; j++) for (let i = 0; i <= XB_NX; i++) out[j * (XB_NX + 1) + i] = xbBedAt(i, j);
  return out;
}

function xbMidProfile(dz, j0, j1) {
  const p = new Float64Array(XB_NX + 1);
  for (let i = 0; i <= XB_NX; i++) { let s = 0; for (let j = j0; j <= j1; j++) s += dz[j * (XB_NX + 1) + i]; p[i] = s / (j1 - j0 + 1); }
  return p;
}

function xbCorrelation(a, b) {
  const n = a.length; let ma = 0, mb = 0;
  for (let k = 0; k < n; k++) { ma += a[k]; mb += b[k]; }
  ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let k = 0; k < n; k++) { const x = a[k] - ma, y = b[k] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : NaN;
}

function xbOpenResult(res) {
  if (res.kind !== 'xbeach-result') throw new Error('that is not an XBeach result');
  if (res.nx !== XB_NX || res.ny !== XB_NY) throw new Error('its grid is ' + res.nx + ' x ' + res.ny + ' cells, this page writes ' + XB_NX + ' x ' + XB_NY);
  const N = (XB_NX + 1) * (XB_NY + 1);
  if (!res.zb || res.zb.length !== N || !res.zb0 || res.zb0.length !== N) throw new Error('its beds are not the size of its grid');
  const dzX = new Float32Array(N);
  for (let k = 0; k < N; k++) dzX[k] = res.zb[k] - res.zb0[k];

  // The interface, from the beach as drawn, for the same beach change.
  resetMorphology();
  modelYears = 0;
  buildSolidMask();
  const before = xbCornerBed();
  let startGap = 0;
  let ground = 0;                                  // a structure's cells are raised to its crest in the case: not counted
  for (let j = 0; j <= XB_NY; j++) for (let i = 0; i <= XB_NX; i++) {
    if (Number.isFinite(xbCrestAt(i, j))) continue;
    startGap += Math.abs(before[j * (XB_NX + 1) + i] - res.zb0[j * (XB_NX + 1) + i]); ground++;
  }
  startGap /= Math.max(ground, 1);
  const steps = 400, dt = res.morphDays * 86400 / steps, drift = solid.some(c => c);
  for (let k = 0; k < steps; k++) {
    if (typeof waveFieldStep === 'function') waveFieldStep(0.1);
    if (typeof computeBarDistance === 'function') computeBarDistance();
    morphologyStep(dt);
    // A structure makes the drift uneven, which moves sand along the shore, in XBeach as well. (On an open
    // beach the drift brings each row what it takes away, and the score is run without it.)
    if (drift) { computeLongshore(); applyLongshore(dt); }
  }
  const after = xbCornerBed();
  const dzM = new Float32Array(N);
  for (let k = 0; k < N; k++) dzM[k] = after[k] - before[k];

  const j0 = Math.round(0.3 * XB_NY), j1 = Math.round(0.7 * XB_NY), dx = res.dx || REACH_CROSSSHORE / XB_NX;
  const pX = xbMidProfile(dzX, j0, j1), pM = xbMidProfile(dzM, j0, j1);
  const amp = (p) => p.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const dep = (p) => p.reduce((s, v) => s + Math.max(v, 0), 0) * dx;
  const ero = (p) => -p.reduce((s, v) => s + Math.min(v, 0), 0) * dx;
  const sorted = Array.from(dzX, Math.abs).sort((a, b) => a - b);
  xbResult = {
    res, dzX, dzM, startGap,
    scale: Math.max(0.02, sorted[Math.floor(0.98 * (N - 1))]),
    rows: [j0, j1],
    stats: { r: xbCorrelation(pX, pM), rAll: xbCorrelation(dzX, dzM), ampRatio: amp(pX) > 0 ? amp(pM) / amp(pX) : NaN,
             depX: dep(pX), depM: dep(pM), eroX: ero(pX), eroM: ero(pM) },
    g: null,
  };
  xbResultShown = true;
  xbShowResultNote();
  return xbResult;
}

function xbShowResultNote() {
  const el = document.getElementById('xb-result');
  if (!el) return;
  if (!xbResult) { el.style.display = 'none'; return; }
  const r = xbResult, s = r.stats, f = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');
  el.style.display = '';
  document.getElementById('xb-result-text').innerHTML =
    'XBeach ran ' + (r.res.tstop / 3600).toFixed(1) + ' h of waves at morfac ' + r.res.morfac + ', ' + f(r.res.morphDays, 2) + ' days of beach change. ' +
    'The interface ran the same from the beach as drawn. The maps hold both at the end of that time, and the page runs on from there.<br>' +
    'middle rows ' + r.rows[0] + ' to ' + r.rows[1] + ': correlation ' + f(s.r, 2) + ', peak ' + f(s.ampRatio, 2) + ' of XBeach\'s, ' +
    'deposit ' + f(s.depM, 1) + ' against ' + f(s.depX, 1) + ' m³/m, erosion ' + f(s.eroM, 1) + ' against ' + f(s.eroX, 1) + ' m³/m<br>' +
    'all cells: correlation ' + f(s.rAll, 2) +
    (r.startGap > 0.05 ? '<br><span style="color:#fc9">XBeach started from the beach as it was at export, ' + (100 * r.startGap).toFixed(0) + ' cm from the drawn one on average.</span>' : '');
  document.getElementById('xb-result-hide').textContent = xbResultShown ? 'hide maps' : 'show maps';
}

// The three maps, top left: XBeach, the interface, and the interface less XBeach. Deposit blue,
// erosion orange, on one scale (XBeach's 98th percentile of |change|).
function xbResultColor(v, s) {
  const t = Math.max(-1, Math.min(1, v / s)), a = Math.min(1, Math.abs(t) * 1.4);
  return t >= 0 ? [40 + 30 * (1 - a), 120 + 60 * a, 255, 40 + 215 * a] : [255, 150 - 50 * a, 40, 40 + 215 * a];
}

function xbDrawResult() {
  if (!xbResult || !xbResultShown) return;
  const r = xbResult, W = XB_NX + 1, H = XB_NY + 1;
  if (!r.g) {
    r.g = [r.dzX, r.dzM, r.dzM.map((v, k) => v - r.dzX[k])].map(dz => {
      const g = createGraphics(W, H);
      g.pixelDensity(1);
      g.loadPixels();
      for (let k = 0; k < W * H; k++) { const c = xbResultColor(dz[k], r.scale); g.pixels.set(c, 4 * k); }
      g.updatePixels();
      return g;
    });
  }
  const pw = Math.min(240, width / 4), ph = pw * height / width, pad = 14, y = 30;   // top left, clear of the key list and the guide
  push();
  noSmooth();
  textFont('Courier New'); textSize(10); textAlign(LEFT, BOTTOM);
  ['XBeach', 'interface', 'interface - XBeach'].forEach((label, k) => {
    const x = pad + k * (pw + pad);
    noStroke(); fill(8, 10, 18, 220); rect(x - 4, y - 18, pw + 8, ph + 40, 3);
    image(r.g[k], x, y, pw, ph);
    noFill(); stroke(140, 200, 255, 90); rect(x, y, pw, ph);
    noStroke(); fill(200, 220, 255); text(label, x, y - 4);
    if (k === 0) { const [a, b] = r.rows; stroke(255, 255, 255, 70); line(x, y + ph * a / XB_NY, x + pw, y + ph * a / XB_NY); line(x, y + ph * b / XB_NY, x + pw, y + ph * b / XB_NY); noStroke(); }
  });
  fill(160, 190, 230); textAlign(LEFT, TOP);
  text('bed change, blue deposit, orange erosion, full color ±' + r.scale.toFixed(2) + ' m. Lines: the middle rows.', pad, y + ph + 4);
  pop();
}

registerBackend({
  id: 'xbeach',
  openResult(res) { xbOpenResult(res); },
  frame() { xbDrawResult(); },
  title: 'Coastal Sediment Interface',
  // This site's step in the interface's guide (see THE GUIDE in index.html).
  guide: [
    { id: 'xbeach', target: () => [document.querySelector('#site-slot .sect-label'), document.getElementById('xb-status')], title: 'Export to XBeach', text:
      `<p><b>export case</b> writes this beach and these waves as a case for XBeach, a model coastal engineers widely use to test storms against beaches and dunes, and downloads it as a ZIP. Inside are the ground, the wave conditions, a README, scripts to run it on Mac, Linux or Windows, and scene.json, which is this scene.</p>
       <p><b>run</b> is how many hours of storm to simulate. <b>morfac</b> speeds up the beach change, so a short run stands for a longer one. At 10, each hour of waves changes the beach as much as ten would. The line underneath says whether the case has been exported.</p>
       <p>Once the XBeach case has run, <b>python3 make_result.py</b> in the case folder writes result.json. Load that file with the <b>open scene</b> button and the beach comes back, and the interface runs it through the same storm. Three maps show the bed change in XBeach, the bed change in the interface, and the difference between them, and the numbers are in the sidebar. The <b>close</b> button puts them away.</p>` },
  ],
  mount(slot) {
    // The sidebar is a flex column with a gap; the slot is a plain block, so this keeps the
    // rows spaced the way the rest of the sidebar is.
    slot.innerHTML = '<div style="display:flex;flex-direction:column;gap:5px;">' + `
<div class="sect-label">export · xbeach</div>
<div class="ctrl-row"><label>run <span class="val" id="xb-dur-val">6 h</span></label><input type="range" id="xb-dur" min="1" max="48" value="6" step="1"></div>
<div class="ctrl-row"><label>morfac <span class="val" id="xb-mf-val">10</span></label><input type="range" id="xb-mf" min="1" max="50" value="10" step="1"></div>
<div class="export-row"><button id="export-xb" class="export-btn">⬇ export case</button><div class="export-info">XBeach · .zip</div></div>
<div id="xb-status" style="font-size:9px;color:rgba(140,200,255,0.65);line-height:1.5;"></div>
<div id="xb-result" style="display:none;font-size:9px;color:rgba(200,225,255,0.85);line-height:1.5;">
<div class="sect-label">xbeach result</div>
<div id="xb-result-text"></div>
<div class="ctrl-row2" style="margin-top:4px;"><button id="xb-result-hide">hide maps</button><button id="xb-result-close">close</button></div>
</div>
` + '</div>';
    document.getElementById('xb-dur').addEventListener('input', function(){
      xbHours = parseFloat(this.value);
      document.getElementById('xb-dur-val').textContent = xbHours.toFixed(0) + ' h';
    });
    document.getElementById('xb-mf').addEventListener('input', function(){
      xbMorfac = parseFloat(this.value);
      document.getElementById('xb-mf-val').textContent = xbMorfac.toFixed(0);
    });
    document.getElementById('export-xb').addEventListener('click', function(){ exportXBeach(); });
    document.getElementById('xb-result-hide').addEventListener('click', function(){ xbResultShown = !xbResultShown; xbShowResultNote(); });
    document.getElementById('xb-result-close').addEventListener('click', function(){ xbResult = null; xbShowResultNote(); });
    xbShowResultNote();
  },
});
