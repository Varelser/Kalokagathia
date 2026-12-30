// Phase 19 stage 4 — Pyro volume raymarch render path.
// Identity: gpgpuPyroVolumeRender defaults to 'fog', the new
// system mounts only in 'raymarch' mode with the grid enabled,
// and the solver files are hash-pinned to their pre-stage
// values, so the legacy path is untouched by construction.
// The numerics are pinned through the CPU mirrors in
// lib/pyroVolumeMath.ts and lib/shadowOcclusion.ts.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'p19pv-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export { rayBoxInterval, pyroVolumeBeerLambert, pyroVolumeCubeTransmittance, pyroVolumeJitter, pyroVolumeRenderMode, pyroVolumeActive, resolvePyroVolumeSteps, clampPyroVolumeShadowSteps, clampPyroVolumeDensity, PYRO_VOLUME_TIER_STEPS } from './lib/pyroVolumeMath.ts';
      export { pyroGridCellUv, pyroGridCellOfWorld } from './lib/pyroGrid.ts';
      export { cubeSampleTransmittance } from './lib/shadowOcclusion.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  rayBoxInterval, pyroVolumeBeerLambert, pyroVolumeCubeTransmittance, pyroVolumeJitter,
  pyroVolumeRenderMode, pyroVolumeActive, resolvePyroVolumeSteps,
  clampPyroVolumeShadowSteps, clampPyroVolumeDensity, PYRO_VOLUME_TIER_STEPS,
  pyroGridCellUv, pyroGridCellOfWorld, cubeSampleTransmittance, APP_STATE_DEFAULT_GPGPU,
} = lib;

// --- identity pins ---------------------------------------------------
{
  const d = APP_STATE_DEFAULT_GPGPU;
  check("volume render defaults to 'fog' (legacy identity)", d.gpgpuPyroVolumeRender === 'fog');
  check('volume steps defaults to 0 (tier auto)', d.gpgpuPyroVolumeSteps === 0);
  check('volume density defaults to 1', d.gpgpuPyroVolumeDensity === 1.0);
  check('volume shadow steps defaults to 0 (no self-shadow)', d.gpgpuPyroVolumeShadowSteps === 0);
  check("mode resolution: missing/garbage resolves to 'fog'",
    pyroVolumeRenderMode({}) === 'fog' && pyroVolumeRenderMode({ gpgpuPyroVolumeRender: 'bogus' }) === 'fog'
    && pyroVolumeRenderMode({ gpgpuPyroVolumeRender: 'raymarch' }) === 'raymarch');
  check('active only in raymarch mode AND grid enabled',
    pyroVolumeActive({ gpgpuPyroVolumeRender: 'raymarch', gpgpuPyroGridEnabled: true }) === true
    && pyroVolumeActive({ gpgpuPyroVolumeRender: 'raymarch', gpgpuPyroGridEnabled: false }) === false
    && pyroVolumeActive({ gpgpuPyroVolumeRender: 'fog', gpgpuPyroGridEnabled: true }) === false
    && pyroVolumeActive({}) === false);
}

// --- solver files untouched (hash pins) -------------------------------
{
  const pin = (rel, expected) => {
    const h = createHash('sha256').update(readFileSync(join(ROOT, rel))).digest('hex');
    check(`solver file untouched: ${rel}`, h === expected, h);
  };
  // lib/pyroGrid.ts pin updated 2026-11-25 (FLIP atlas S1): the
  // only change is the additive pyroGridMergedLayout helper
  // (merged Vel/Base atlas layout); solver math untouched.
  // Record: ~/workspace/kalokagathia-pro/PIN_RERECORD_20261125_FLIP3D.md
  // Pin updated again 2026-11-28 (Layer 1 WP6 Phase B2): additive
  // append only — buoyancy/cooling twins, radiative cooling and the
  // combustion species model; existing functions untouched.
  // Record: ~/workspace/kalokagathia-pro/LAYER1_WP6_IMPL_RECORD.md
  // Pin updated 2026-12-20 (U2-3 V3 combustion wiring): additive
  // species section (second atlas design + apply-burn twin) and
  // the pass count's optional species term; existing functions'
  // arithmetic untouched, layout section untouched.
  // Pin updated 2026-12-20 (U2-4 V4 heat conduction): additive
  // PYRO_GRID_TEMP_DIFFUSE constant and the scalar diffuse
  // coefficient twin; at the shipped default the temperature
  // coefficient equals the shared one, so solver arithmetic is
  // unchanged; layout section untouched.
  // Pin updated 2026-12-20 (U2-5 V6 shaping grammar): the pass
  // count gains the optional shaping term; existing functions'
  // arithmetic untouched, layout section untouched.
  // Pin updated 2026-12-21 (U4-1p pyroGrid 128 pre-unit):
  // additive only — the PYRO_GRID_LAYOUTS table gains the 128
  // entry (L1 single atlas 16x8, gate G1 measured); the entry is
  // not in PYRO_GRID_RESOLUTIONS, so no solver path can select
  // it; existing functions' arithmetic untouched, all other
  // layout entries byte-identical. Record:
  // expanded-ruler/record-u4-1p-pyrogrid-pre-implementation-20261221.md
  // Pin updated 2026-12-28 (#532 U7-4 V9 uprez): the pass count
  // gains the optional uprez term (default false = shipped
  // counts); existing functions' arithmetic untouched.
  pin('lib/pyroGrid.ts', 'ab47ff392ad4205c965e1aaf4c47448897248aaf727e5d17dfe6731fe7123cfc');
  // Pins updated 2026-12-01 (WP23 V5 radiative cooling wiring):
  // the scalar-update chunk gains the guarded radiative step and
  // the passes runner supplies its two uniforms; volume rendering
  // math untouched. Record:
  // ~/workspace/kalokagathia-pro/PIN_RERECORD_20261201_V5.md
  // Pins updated 2026-12-01 (WP23 smoke rows, source list): the
  // scalar-update emission becomes a loop over the source arrays
  // and the passes runner supplies the list (or the legacy single
  // source); volume rendering math untouched. Record:
  // ~/workspace/kalokagathia-pro/PIN_RERECORD_20261201_SMOKE3.md
  // Pins updated 2026-12-20 (U2-3 V3 combustion wiring): the
  // scalar update gains the guarded species block (oxidizer cap
  // + burn publication, inert at flag 0) and the species-update
  // shader; the passes runner gains the two species passes
  // behind gpgpuPyroSpeciesEnabled; volume rendering math
  // untouched.
  // Pin updated 2026-12-20 (U2-4 V4 heat conduction): the scalar
  // update's diffusion becomes a per-channel coefficient vector
  // (temperature channel = uTempDiffuse, the rest = uDiffuse);
  // at the shipped default the two are equal, so the step is
  // term-for-term the shipped diffusion; species update and
  // volume rendering math untouched.
  // Pins updated 2026-12-20 (U2-5 V6 shaping grammar): the
  // scalar update gains the shaping loop (count 0 = zero
  // iterations, inert) and the velocity shaping fragment is
  // added; the passes runner gains the velocity shaping step
  // behind the authored list; volume rendering math untouched.
  // Pins updated 2026-12-28 (#532 U7-4 V9 uprez): the shader
  // file gains the additive uprez fragment (transfer + detail;
  // no existing chunk changed) and the passes runner gains the
  // uprez stage behind gpgpuPyroUprezEnabled, its target fields
  // and the fine-texture accessor; volume rendering math
  // untouched.
  pin('components/gpgpuShaderPyroGrid.ts', '0908694adf4a2fface740ba5f6288c422c1a3fd27eacdf81f04db3baf799df24');
  pin('components/gpgpuPyroGridPasses.ts', '3eea8f203c8c79bdf64f816ac7298b8ac9dc7cb710b5ca27c8a4b5f5d4da9324');
}

// --- ray x box interval ----------------------------------------------
{
  const c = { x: 0, y: 0, z: 0 };
  const through = rayBoxInterval({ x: -10, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, c, 5);
  check('ray through box: interval [5, 15]', through !== null && near(through[0], 5) && near(through[1], 15), JSON.stringify(through));
  const inside = rayBoxInterval({ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, c, 5);
  check('ray from inside: t0 = 0, t1 = 5', inside !== null && near(inside[0], 0) && near(inside[1], 5), JSON.stringify(inside));
  const miss = rayBoxInterval({ x: -10, y: 10, z: 0 }, { x: 1, y: 0, z: 0 }, c, 5);
  check('parallel ray outside slab: miss', miss === null);
  const behind = rayBoxInterval({ x: 10, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, c, 5);
  check('box behind origin: miss', behind === null);
  const diag = rayBoxInterval({ x: -10, y: -10, z: 0 }, { x: 1, y: 1, z: 0 }, c, 5);
  check('diagonal ray: enters at 5, exits at 15', diag !== null && near(diag[0], 5) && near(diag[1], 15), JSON.stringify(diag));
  const offCenter = rayBoxInterval({ x: -20, y: 100, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 100, z: 0 }, 10);
  check('off-centre box: interval [10, 30]', offCenter !== null && near(offCenter[0], 10) && near(offCenter[1], 30), JSON.stringify(offCenter));
}

// --- world -> cell -> uv roundtrip (existing solver mapping) ----------
{
  const n = 32;
  const half = 150;
  let ok = true;
  for (const p of [{ x: 0, y: 0, z: 0 }, { x: -149, y: 20, z: 75 }, { x: 149, y: -140, z: -149 }]) {
    const cell = pyroGridCellOfWorld(p, half, n);
    const uv = pyroGridCellUv(n, { x: Math.round(cell.x), y: Math.round(cell.y), z: Math.round(cell.z) });
    if (!uv || !(uv.u >= 0 && uv.u <= 1 && uv.v >= 0 && uv.v <= 1)) ok = false;
  }
  check('world->cell->uv stays inside the atlas for in-domain points', ok);
  const centre = pyroGridCellOfWorld({ x: 0, y: 0, z: 0 }, half, n);
  check('domain centre maps to the middle cell', near(centre.x, (n - 1) / 2, 1e-6) && near(centre.y, (n - 1) / 2, 1e-6), JSON.stringify(centre));
}

// --- Beer-Lambert mirror ----------------------------------------------
{
  const n = 16;
  const totalLen = 300;
  const segLen = totalLen / n;
  const densities = new Array(n).fill(0.8);
  const temps = new Array(n).fill(0);
  const r = pyroVolumeBeerLambert(densities, temps, segLen, 1 / totalLen);
  check('uniform field: alpha = 1 - exp(-sigma * L)',
    near(r.alpha, 1 - Math.exp(-0.8), 1e-12) && near(r.transmittance, Math.exp(-0.8), 1e-12),
    `alpha=${r.alpha}`);
  const empty = pyroVolumeBeerLambert(new Array(n).fill(0), temps, segLen, 1);
  check('empty field: alpha 0, transmittance 1', empty.alpha === 0 && empty.transmittance === 1);
  const hot = pyroVolumeBeerLambert([1, 1], [0, 2], 10, 0.1);
  const a1 = 1 - Math.exp(-1);
  const expectedTemp = (a1 * 0 + (1 - a1) * a1 * 2) / (a1 + (1 - a1) * a1);
  check('temperature is the absorption-weighted mean', near(hot.temperature, expectedTemp, 1e-12), `${hot.temperature} vs ${expectedTemp}`);
  const denser = pyroVolumeBeerLambert(densities, temps, segLen, 2 / totalLen);
  check('doubling the extinction scale raises alpha', denser.alpha > r.alpha && denser.alpha < 1);
}

// --- cube transmittance twins ------------------------------------------
{
  const field = () => 0.5;
  const t1 = pyroVolumeCubeTransmittance(field, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 100, 8, 0.01);
  check('cube transmittance: uniform field = exp(-d * scale * L)', near(t1, Math.exp(-0.5), 1e-12), `${t1}`);
  const t2 = cubeSampleTransmittance(field, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 100, 8, 0.01);
  check('shadowOcclusion twin agrees with the volume mirror', near(t2, t1, 1e-15));
  check('transmittance with 0 steps is 1 (self-shadow off)',
    pyroVolumeCubeTransmittance(field, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 100, 0, 0.01) === 1
    && cubeSampleTransmittance(field, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 100, 0, 0.01) === 1);
}

// --- steps / clamps ------------------------------------------------------
{
  check('tier step table is 16/24/32/32',
    PYRO_VOLUME_TIER_STEPS.entry === 16 && PYRO_VOLUME_TIER_STEPS.standard === 24
    && PYRO_VOLUME_TIER_STEPS.high === 32 && PYRO_VOLUME_TIER_STEPS.flagship === 32);
  check('steps: 0 falls back to the tier default',
    resolvePyroVolumeSteps('entry', 0) === 16 && resolvePyroVolumeSteps('standard', 0) === 24
    && resolvePyroVolumeSteps('flagship', 0) === 32);
  check('steps: manual 8..64 wins, out-of-range falls back',
    resolvePyroVolumeSteps('entry', 48) === 48 && resolvePyroVolumeSteps('entry', 8) === 8
    && resolvePyroVolumeSteps('entry', 4) === 16 && resolvePyroVolumeSteps('entry', 128) === 16);
  check('shadow steps clamp to [0, 8]', clampPyroVolumeShadowSteps(-2) === 0 && clampPyroVolumeShadowSteps(3.9) === 3 && clampPyroVolumeShadowSteps(99) === 8);
  check('density clamp: negative/NaN -> 0, cap 8',
    clampPyroVolumeDensity(-1) === 0 && clampPyroVolumeDensity(NaN) === 0 && clampPyroVolumeDensity(99) === 8 && clampPyroVolumeDensity(1.5) === 1.5);
  check('jitter is deterministic and in [0, 1)',
    pyroVolumeJitter(13, 7) === pyroVolumeJitter(13, 7)
    && pyroVolumeJitter(13, 7) >= 0 && pyroVolumeJitter(13, 7) < 1
    && pyroVolumeJitter(14, 7) !== pyroVolumeJitter(13, 7));
  check('jitter rotates with the frame and repeats after the 128-frame period (Wave C temporal jitter)',
    pyroVolumeJitter(13, 7, 0) === pyroVolumeJitter(13, 7)
    && pyroVolumeJitter(13, 7, 1) !== pyroVolumeJitter(13, 7, 0)
    && pyroVolumeJitter(13, 7, 128) === pyroVolumeJitter(13, 7, 0));
}

// --- structural pins ------------------------------------------------------
{
  const frag = readFileSync(join(ROOT, 'components/gpgpuShaderPyroVolume.ts'), 'utf8');
  check('fragment shader embeds the solver sampling chunk', frag.includes('PYRO_GRID_SAMPLING') && frag.includes('pyroSample'));
  check('fragment shader embeds the world mapping chunk', frag.includes('PYRO_GRID_WORLD') && frag.includes('pyroCellOfWorld'));
  check('fragment marches with Beer-Lambert (no analytic sphere density)',
    frag.includes('1.0 - exp(-dens * norm * segLen)') && !frag.includes('exp(-d2 * 4)') && !frag.includes('exp(-d * d'));
  check('fragment has early termination and jitter offset',
    frag.includes('transmittance < 0.02') && frag.includes('pyroVolumeJitter'));
  check('fragment clamps the march by scene depth when bound', frag.includes('uDepthReady') && frag.includes('kaloViewDepthFromBuffer'));
  const mount = readFileSync(join(ROOT, 'components/AppSceneLayerContent.tsx'), 'utf8');
  check("mount is gated on the 'raymarch' key in the scene graph",
    mount.includes("config.gpgpuPyroVolumeRender === 'raymarch'") && mount.includes('PyroVolumeSystem'));
  const sys = readFileSync(join(ROOT, 'components/scenePyroVolumeSystem.tsx'), 'utf8');
  check('system reads the shared pyro feed ref (no solver change)',
    sys.includes('pyroFeedRef') && sys.includes('pyroVolumeActive'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
