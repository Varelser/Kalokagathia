/**
 * PBR export wiring — unit 1 (core).
 * Pins: the event-bridge contract (names, request/answer
 * round trip, timeout to null); the view-camera derivation
 * (focal from vertical fov, focus distance); the tone map
 * (ACES fit values, sRGB encode, linear->canvas bytes with
 * a stub canvas); the particle radius (the product's
 * representative diameter, halved); and the no-new-keys
 * rule for this unit (registry stays at the landed total).
 */
import { build } from 'esbuild';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.pbr-export-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.pbr-export-bundle.mjs');

let failures = 0;
function check(name, cond, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

writeFileSync(ENTRY, `
export {
  pbrExportCamera, pbrExportAces, pbrExportSrgb,
  pbrExportLinearToCanvas, pbrExportParticleRadius,
  requestPbrExportPositions,
  requestPbrExportParticleData,
  pbrExportAgesFromPositions, pbrExportSpeedsFromVelocities,
  PBR_EXPORT_AOV_CHANNELS, pbrExportDataToCanvas, renderPbrExportSet,
} from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrExport.ts'))};
export {
  PBR_EXPORT_POSITIONS_EVENT, PBR_EXPORT_POSITIONS_REQUEST_EVENT,
} from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrExportEvents.ts'))};
export { KEY_REGISTRY } from ${JSON.stringify(join(ROOT, 'lib/keyRegistry/index.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
try { rmSync(ENTRY); rmSync(BUNDLE); } catch {}

// --- registry total ---
// re-pinned by E04-S1B (landing integration, 2026-12-11): 1,995 -> 1,998 keys (the 3 crowd ORCA keys).
// re-pinned by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): 1,998 -> 1,999 keys (the 1 particle sleep speed key).
// re-pinned by PBR-EXPORT4 (landing integration, 2026-12-11): 1,999 -> 2,000 keys (export wiring unit 4 adds the 1 format key; units 1-3 added none).
// re-pinned by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): 2,000 -> 2,001 keys (the 1 SPH adaptive grid auto key).
// re-pinned by CAND43-SPEC-CORE (landing integration, 2026-12-13): 2,001 -> 2,002 keys (the 1 speculative sim key).
check('registry total is 2005 keys (units 1-3 added none, unit 4 adds the format key)', M.KEY_REGISTRY.length === 2074, `got ${M.KEY_REGISTRY.length}`); // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys

// --- event contract ---
check('request event name', M.PBR_EXPORT_POSITIONS_REQUEST_EVENT === 'kalokagathia:pbr-export-positions-request');
check('answer event name', M.PBR_EXPORT_POSITIONS_EVENT === 'kalokagathia:pbr-export-positions');

// fake window with a listener registry
function fakeWindow() {
  const listeners = new Map();
  return {
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
    },
    removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
    dispatchEvent(ev) {
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
  };
}
{
  const w = fakeWindow();
  globalThis.window = w;
  const pos = new Float32Array([1, 2, 3, 0.5]);
  w.addEventListener(M.PBR_EXPORT_POSITIONS_REQUEST_EVENT, () => {
    w.dispatchEvent(new CustomEvent(M.PBR_EXPORT_POSITIONS_EVENT, { detail: { positions: pos } }));
  });
  const got = await M.requestPbrExportPositions(500);
  check('bridge round trip returns the positions', got === pos);
}
{
  const w = fakeWindow();
  globalThis.window = w;
  const got = await M.requestPbrExportPositions(30);
  check('bridge timeout resolves null', got === null);
}
{
  const w = fakeWindow();
  globalThis.window = w;
  w.addEventListener(M.PBR_EXPORT_POSITIONS_REQUEST_EVENT, () => {
    w.dispatchEvent(new CustomEvent(M.PBR_EXPORT_POSITIONS_EVENT, { detail: { positions: null } }));
  });
  const got = await M.requestPbrExportPositions(500);
  check('bridge null answer resolves null', got === null);
}
delete globalThis.window;
check('no window resolves null', (await M.requestPbrExportPositions(10)) === null);

// --- mask unit 2 (stack B): particle data bridge + helpers ---
{
  const w = fakeWindow();
  globalThis.window = w;
  const pos = new Float32Array([1, 2, 3, 7, 4, 5, 6, 3]);
  const vel = new Float32Array([3, 4, 0, 0, 0, 2]);
  w.addEventListener(M.PBR_EXPORT_POSITIONS_REQUEST_EVENT, () => {
    w.dispatchEvent(new CustomEvent(M.PBR_EXPORT_POSITIONS_EVENT, { detail: { positions: pos, velocities: vel } }));
  });
  const data = await M.requestPbrExportParticleData(500);
  check('particle data carries positions and velocities', data?.positions === pos && data?.velocities === vel);
  const ages = M.pbrExportAgesFromPositions(pos);
  check('ages come from the w components', ages.length === 2 && ages[0] === 7 && ages[1] === 3);
  const speeds = M.pbrExportSpeedsFromVelocities(vel);
  check('speeds are velocity magnitudes', speeds.length === 2 && near(speeds[0], 5) && near(speeds[1], 2));
}
{
  const w = fakeWindow();
  globalThis.window = w;
  const pos = new Float32Array([1, 2, 3, 0.5]);
  w.addEventListener(M.PBR_EXPORT_POSITIONS_REQUEST_EVENT, () => {
    w.dispatchEvent(new CustomEvent(M.PBR_EXPORT_POSITIONS_EVENT, { detail: { positions: pos } }));
  });
  const data = await M.requestPbrExportParticleData(500);
  check('an answer without velocities resolves velocities null', data?.positions === pos && data?.velocities === null);
}
delete globalThis.window;
{
  const modSrc = readFileSync(join(ROOT, 'lib/gpgpuPbrExport.ts'), 'utf8');
  check('the export passes speeds/ages into the grid', modSrc.includes('{ speeds: req.speeds, ages: req.ages }'));
  const sysSrc = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  check('the answerer includes snapshot velocities', sysSrc.includes('snap.velocities'));
  const capSrc = readFileSync(join(ROOT, 'components/sceneCapture.tsx'), 'utf8');
  check('sceneCapture forwards ages and speeds', capSrc.includes('pbrExportAgesFromPositions(positions)') && capSrc.includes('speeds,'));
}

// --- camera ---
{
  const cam = M.pbrExportCamera({ pos: [0, 0, 10], target: [0, 0, 0], fovDeg: 60 });
  check('focal from 60deg fov', near(cam.focal, 1 / Math.tan(Math.PI / 6), 1e-9), `got ${cam.focal}`);
  check('focusDist is the view distance', near(cam.focusDist, 10, 1e-9));
  check('pos/target pass through', cam.pos[2] === 10 && cam.target[0] === 0);
  const clamped = M.pbrExportCamera({ pos: [0, 0, 1], target: [0, 0, 0], fovDeg: 400 });
  check('fov clamps to 170deg', near(clamped.focal, 1 / Math.tan((170 * Math.PI / 180) / 2), 1e-9));
}

// --- tone map ---
check('aces(0) = 0', M.pbrExportAces(0) === 0);
check('aces clamps at 1', M.pbrExportAces(1e6) === 1);
check('aces(0.18) matches the Narkowicz fit', near(M.pbrExportAces(0.18), (0.18 * (2.51 * 0.18 + 0.03)) / (0.18 * (2.43 * 0.18 + 0.59) + 0.14), 1e-12));
check('aces is monotonic', M.pbrExportAces(0.1) < M.pbrExportAces(0.5) && M.pbrExportAces(0.5) < M.pbrExportAces(2));
check('srgb(0) = 0 and srgb(1) = 1', M.pbrExportSrgb(0) === 0 && near(M.pbrExportSrgb(1), 1, 1e-12));
check('srgb linear segment', near(M.pbrExportSrgb(0.002), 12.92 * 0.002, 1e-12));

// --- linear -> canvas (stub) ---
{
  let captured = null;
  const stubCanvas = {
    width: 0, height: 0,
    getContext() {
      return {
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
        putImageData: (img) => { captured = img; },
      };
    },
  };
  const linear = new Float32Array([0.18, 0.0, -5, 1, Number.NaN, 4.0, 0.0031308, 1]);
  const out = M.pbrExportLinearToCanvas(linear, 2, 1, () => stubCanvas);
  check('canvas returned', out === stubCanvas);
  const expect0 = Math.round(M.pbrExportSrgb(M.pbrExportAces(0.18)) * 255);
  check('pixel 0 red is aces+srgb of 0.18', captured.data[0] === expect0, `got ${captured.data[0]} want ${expect0}`);
  check('zero and negative clamp to 0', captured.data[1] === 0 && captured.data[2] === 0);
  check('alpha is opaque', captured.data[3] === 255 && captured.data[7] === 255);
  check('NaN clamps to 0', captured.data[4] === 0);
  check('HDR value saturates near 255', captured.data[5] >= 250, `got ${captured.data[5]}`);
}

// --- particle radius ---
check('radius = representative diameter / 2', near(M.pbrExportParticleRadius({ gpgpuSize: 1.5, gpgpuBounceRadius: 10 }), 0.15, 1e-9));
check('radius floor for zero inputs', M.pbrExportParticleRadius({}) === 1e-4);
check('radius scales with size', near(M.pbrExportParticleRadius({ gpgpuSize: 3, gpgpuBounceRadius: 10 }), 0.3, 1e-9));

// --- unit 2: progress / cancel wiring ---
{
  const eventsSrc = readFileSync(join(ROOT, 'lib/gpgpuPbrExportEvents.ts'), 'utf8');
  check('progress event constant', eventsSrc.includes("PBR_EXPORT_PROGRESS_EVENT = 'kalokagathia:pbr-export-progress'"));
  check('cancel event constant', eventsSrc.includes("PBR_EXPORT_CANCEL_EVENT = 'kalokagathia:pbr-export-cancel'"));
  check('events module stays zero-import', !/^import /m.test(eventsSrc));
  const modSrc = readFileSync(join(ROOT, 'lib/gpgpuPbrExport.ts'), 'utf8');
  check('module calls onCancel at the cancel return', modSrc.includes('req.onCancel?.()'));
  const capSrc = readFileSync(join(ROOT, 'components/sceneCapture.tsx'), 'utf8');
  check('sceneCapture dispatches progress events', capSrc.includes('PBR_EXPORT_PROGRESS_EVENT'));
  check('sceneCapture listens for the cancel event', capSrc.includes('addEventListener(PBR_EXPORT_CANCEL_EVENT'));
  check('sceneCapture checks the cancelled flag before the raster fallback', capSrc.includes('pbrExportCancelledRef.current'));
  const chromeSrc = readFileSync(join(ROOT, 'components/controlPanelChrome.tsx'), 'utf8');
  check('footer renders the progress block', chromeSrc.includes('deck-pbr-progress'));
  check('footer dispatches the cancel event', chromeSrc.includes('PBR_EXPORT_CANCEL_EVENT'));
  check('footer disables Save while exporting', chromeSrc.includes('disabled={pbrProgress.active}'));
  const stringsSrc = readFileSync(join(ROOT, 'lib/uiStrings.ts'), 'utf8');
  check('uiStrings has the rendering label', stringsSrc.includes("'chrome.pbrRendering'"));
  check('uiStrings has the cancel label', stringsSrc.includes("'chrome.pbrCancel'"));
}


// --- unit 3: AOV channels ---
{
  check('AOV table has the five channels in order',
    M.PBR_EXPORT_AOV_CHANNELS.map((c) => c.key).join(',') === 'diffuse,specular,normal,depth,id'
    && M.PBR_EXPORT_AOV_CHANNELS.map((c) => c.aov).join(',') === '1,2,3,4,5'
    && M.PBR_EXPORT_AOV_CHANNELS[0].suffix === '-diffuse'
    && M.PBR_EXPORT_AOV_CHANNELS[2].kind === 'data'
    && M.PBR_EXPORT_AOV_CHANNELS[0].kind === 'radiance');
  // data present: clamp and write raw (no gamma, no tonemap)
  const values = new Float32Array([
    1.2, -0.5, 0.5, 9, // -> 255, 0, 128
    0, 0.25, 1, 9, // -> 0, 64, 255
  ]);
  const holder = {};
  M.pbrExportDataToCanvas(values, 2, 1, (w, h) => ({
    width: w, height: h,
    getContext: () => ({
      createImageData: (cw, ch) => ({ data: new Uint8ClampedArray(cw * ch * 4) }),
      putImageData: (img) => { holder.img = img; },
    }),
  }));
  const d = holder.img.data;
  check('data canvas clamps and writes raw bytes',
    d[0] === 255 && d[1] === 0 && d[2] === 128 && d[3] === 255 && d[5] === 64 && d[6] === 255);
  check('renderPbrExportSet is exported', typeof M.renderPbrExportSet === 'function');
  const capSrc = readFileSync(join(ROOT, 'lib/captureExport.ts'), 'utf8');
  check('capture options carry aovChannels defaulting to empty',
    capSrc.includes('aovChannels: string[]') && capSrc.includes('aovChannels: []'));
  const sceneSrc = readFileSync(join(ROOT, 'components/sceneCapture.tsx'), 'utf8');
  check('sceneCapture uses the set export and suffixes AOV files',
    sceneSrc.includes('renderPbrExportSet(req)') && sceneSrc.includes('aov.suffix'));
  const footerSrc = readFileSync(join(ROOT, 'components/controlPanelChrome.tsx'), 'utf8');
  check('footer has the AOV checkboxes',
    footerSrc.includes('deck-pbr-aov') && footerSrc.includes('deck-pbr-aov-') && footerSrc.includes('diffuse') && footerSrc.includes('id'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
