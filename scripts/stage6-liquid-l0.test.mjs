// Limit plan stage 6, L0 — Liquid solver foundation
// (STAGE6_L0_DESIGN_DRAFT §6 L0-1..L0-5, DECISIONS: 案A 主プール,
// DFSPH 本命 + サブステップ前提, K1 最終確認済み).
//
// What is pinned here (node side):
//  (a) Resolution: the 6 new keys sit at their defaults, the
//      solver is off at the defaults, and resolveLiquid clamps
//      (iterations integer 1..8, maxSubsteps 1..16, substepMaxDt
//      and errorTolerance floored at their positive minima).
//  (b) Substep derivation: dt=1/60 with maxDt 0.002 gives n=9
//      (the K1 harness's count), equal split keeps frame
//      boundaries exact, and a capped plan is flagged, never
//      silently stretched.
//  (c) Empty solver: liquidSolverStep is the identity however
//      many iterations are configured, pure (input untouched),
//      and deterministic; the A/B channel packing round-trips.
//  (d) Fixed scenes: dam break 672 and static pool 780
//      particles (the K1 CSV's measured counts), droplet 317,
//      and scene generation is deterministic (hash-pinned).
//  (e) Capability split (#479, U4-4 stage 1; determination
//      D-8 — supersedes the L0-era pin): an enabled solver
//      requests 'liquid-solver' and it IS supported (the
//      fixed-plan DFSPH form runs on the WebGPU route);
//      the combinations the first form does not implement
//      (CFL, adaptive, DEM / MPM / Verlet alongside) declare
//      their own unsupported features and fall back to
//      WebGL; the defaults request nothing.
//  (f) Builder skeleton: at the defaults (flag off) the built
//      velocity fragment is the stock string byte-for-byte and
//      carries no uLiquid trace; the liquid-only variant
//      differs from stock, equals its builder export, and adds
//      no sampler (16 in both).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6l0-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const samplerCount = (s) => (s.match(/uniform sampler[23]D /g) || []).length;

await build({
  stdin: {
    contents: `
      export { resolveLiquid, liquidSolverActive, planLiquidSubsteps, liquidInitialState, liquidStateAChannels, liquidStateBChannels, liquidStateFromChannels, liquidSolverStep, liquidSolverStepAll, liquidSceneDamBreak, liquidSceneStaticPool, liquidSceneDroplet } from './lib/gpgpuLiquid.ts';
      export { buildVelocityFragment, SIM_VEL_FRAG } from './components/gpgpuShaderSimulationVelocity.ts';
      export { buildVelocitySphGrains } from './components/gpgpuShaderSimulationVelocityMainSphGrains.ts';
      export { getWebgpuComputeCapabilityReport } from './lib/webgpuComputeFoundation.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    resolveLiquid, liquidSolverActive, planLiquidSubsteps, liquidInitialState,
    liquidStateAChannels, liquidStateBChannels, liquidStateFromChannels,
    liquidSolverStep, liquidSolverStepAll, liquidSceneDamBreak,
    liquidSceneStaticPool, liquidSceneDroplet, buildVelocityFragment,
    SIM_VEL_FRAG, buildVelocitySphGrains, getWebgpuComputeCapabilityReport,
    DEFAULT_CONFIG,
  } = m;
  const cfg = (patch) => ({ ...DEFAULT_CONFIG, ...patch });
  const resolved = (patch) => resolveLiquid(cfg(patch));

  // ── (a) registration & resolution ──────────────────────
  check('(a) defaults: solver off', DEFAULT_CONFIG.gpgpuLiquidEnabled === false && liquidSolverActive(DEFAULT_CONFIG) === false);
  check('(a) defaults: iteration/substep/tolerance values', DEFAULT_CONFIG.gpgpuLiquidDensityIterations === 2
    && DEFAULT_CONFIG.gpgpuLiquidDivergenceIterations === 2
    && DEFAULT_CONFIG.gpgpuLiquidSubstepMaxDt === 0.002
    && DEFAULT_CONFIG.gpgpuLiquidMaxSubsteps === 12
    && DEFAULT_CONFIG.gpgpuLiquidErrorTolerance === 0.01,
    JSON.stringify({ d: DEFAULT_CONFIG.gpgpuLiquidDensityIterations, m: DEFAULT_CONFIG.gpgpuLiquidMaxSubsteps }));
  check('(a) resolve: defaults pass through', (() => {
    const r = resolved({});
    return r.densityIterations === 2 && r.divergenceIterations === 2 && r.substepMaxDt === 0.002 && r.maxSubsteps === 12 && r.errorTolerance === 0.01;
  })());
  check('(a) resolve: iterations integer-clamped 1..8', resolved({ gpgpuLiquidDensityIterations: 99 }).densityIterations === 8
    && resolved({ gpgpuLiquidDensityIterations: 0 }).densityIterations === 1
    && resolved({ gpgpuLiquidDivergenceIterations: 3.6 }).divergenceIterations === 4);
  check('(a) resolve: maxSubsteps clamped 1..16', resolved({ gpgpuLiquidMaxSubsteps: 99 }).maxSubsteps === 16
    && resolved({ gpgpuLiquidMaxSubsteps: 0 }).maxSubsteps === 1);
  check('(a) resolve: substepMaxDt floored at positive minimum', resolved({ gpgpuLiquidSubstepMaxDt: 0 }).substepMaxDt > 0
    && resolved({ gpgpuLiquidSubstepMaxDt: -1 }).substepMaxDt === resolved({ gpgpuLiquidSubstepMaxDt: 0 }).substepMaxDt);
  check('(a) resolve: errorTolerance 0 falls to the floor', resolved({ gpgpuLiquidErrorTolerance: 0 }).errorTolerance > 0
    && resolved({ gpgpuLiquidErrorTolerance: -0.5 }).errorTolerance === resolved({ gpgpuLiquidErrorTolerance: 0 }).errorTolerance);

  // ── (b) substep derivation ─────────────────────────────
  const plan60 = planLiquidSubsteps(1 / 60, resolved({}));
  check('(b) dt=1/60, maxDt=0.002 gives n=9 (K1 count)', plan60.count === 9, `count=${plan60.count}`);
  check('(b) equal split: count × subDt = frameDt exactly', plan60.count * plan60.subDt === 1 / 60 && plan60.capped === false);
  const plan30 = planLiquidSubsteps(1 / 30, resolved({}));
  check('(b) dt=1/30 hits the cap and is flagged, not stretched', plan30.count === 12 && plan30.capped === true,
    JSON.stringify(plan30));

  // ── (c) empty solver ───────────────────────────────────
  const s0 = liquidInitialState([0.25, 0.5, 0.75], 1000);
  check('(c) initial state: prediction = position, density = rest, errors 0', s0.predictedPosition[0] === 0.25
    && s0.predictedDensity === 1000 && s0.alpha === 0 && s0.divergenceError === 0 && s0.kappaDivergence === 0 && s0.density === 1000);
  const sCustom = { predictedPosition: [0.1, 0.2, 0.3], predictedDensity: 990, alpha: 0.5, divergenceError: 1.5, kappaDivergence: 2.5, density: 995 };
  const snapshot = JSON.stringify(sCustom);
  const stepped = liquidSolverStep(sCustom, resolved({ gpgpuLiquidDensityIterations: 8, gpgpuLiquidDivergenceIterations: 8 }));
  check('(c) empty solver is the identity at max iterations', JSON.stringify(stepped) === snapshot);
  check('(c) empty solver is pure (input untouched, fresh object)', JSON.stringify(sCustom) === snapshot && stepped !== sCustom);
  const pool = [s0, sCustom];
  check('(c) stepAll maps in order and stays identity', liquidSolverStepAll(pool, resolved({})).every((s, i) => JSON.stringify(s) === JSON.stringify(pool[i])));
  const roundTrip = liquidStateFromChannels(liquidStateAChannels(sCustom), liquidStateBChannels(sCustom));
  check('(c) A/B channel packing round-trips', JSON.stringify(roundTrip) === snapshot);

  // ── (d) fixed scenes ───────────────────────────────────
  const dam = liquidSceneDamBreak();
  const poolScene = liquidSceneStaticPool();
  const drop = liquidSceneDroplet();
  check('(d) scene counts match K1 measured values (672 / 780), droplet 317', dam.particleCount === 672 && poolScene.particleCount === 780 && drop.particleCount === 317,
    JSON.stringify({ dam: dam.particleCount, pool: poolScene.particleCount, drop: drop.particleCount }));
  check('(d) particleCount equals positions length', dam.particleCount === dam.positions.length && poolScene.particleCount === poolScene.positions.length);
  const damHash = sha256(JSON.stringify(dam.positions));
  check('(d) scene generation is deterministic', sha256(JSON.stringify(liquidSceneDamBreak().positions)) === damHash);
  check('(d) scene hash pin', damHash === 'fdf59c0cd07c7b14b804f4296d96b9055dcc46bf23c327b2ae30b1a16f42e3ac', damHash);
  check('(d) droplet has no jitter (all points on the spacing grid)', drop.positions.every(([x, y]) => Math.abs((x - 0.32) / 0.018 - Math.round((x - 0.32) / 0.018)) < 1e-9));

  // ── (e) capability split ───────────────────────────────
  const supOff = getWebgpuComputeCapabilityReport(DEFAULT_CONFIG);
  check('(e) defaults request no liquid feature', !supOff.requestedFeatures.includes('liquid-solver') && supOff.canRunRequestedConfig);
  const supOn = getWebgpuComputeCapabilityReport(cfg({ gpgpuLiquidEnabled: true }));
  check('(e) enabled solver requests liquid-solver and it is supported (#479 D-8)', supOn.requestedFeatures.includes('liquid-solver')
    && !supOn.unsupportedFeatures.includes('liquid-solver') && supOn.canRunRequestedConfig === true);
  const supCfl = getWebgpuComputeCapabilityReport(cfg({ gpgpuLiquidEnabled: true, gpgpuLiquidCflEnabled: true }));
  check('(e) CFL on declares liquid-cfl unsupported (WebGL fallback)', supCfl.unsupportedFeatures.includes('liquid-cfl')
    && supCfl.canRunRequestedConfig === false);
  const supAdaptive = getWebgpuComputeCapabilityReport(cfg({ gpgpuLiquidEnabled: true, gpgpuLiquidAdaptiveEnabled: true }));
  check('(e) adaptive on declares liquid-adaptive unsupported (WebGL fallback)', supAdaptive.unsupportedFeatures.includes('liquid-adaptive')
    && supAdaptive.canRunRequestedConfig === false);
  const supVerlet = getWebgpuComputeCapabilityReport(cfg({ gpgpuLiquidEnabled: true, gpgpuVerletEnabled: true }));
  check('(e) Verlet alongside declares liquid-with-verlet unsupported (WebGL fallback)', supVerlet.unsupportedFeatures.includes('liquid-with-verlet')
    && supVerlet.canRunRequestedConfig === false);
  const supDem = getWebgpuComputeCapabilityReport(cfg({ gpgpuLiquidEnabled: true, gpgpuGrainsEnabled: true, gpgpuGrainsDemEnabled: true }));
  check('(e) DEM alongside declares liquid-with-dem unsupported (WebGL fallback)', supDem.unsupportedFeatures.includes('liquid-with-dem')
    && supDem.canRunRequestedConfig === false);
  const supMpm = getWebgpuComputeCapabilityReport(cfg({ gpgpuLiquidEnabled: true, gpgpuMpmEnabled: true }));
  check('(e) MPM alongside declares liquid-with-mpm unsupported (WebGL fallback)', supMpm.unsupportedFeatures.includes('liquid-with-mpm')
    && supMpm.canRunRequestedConfig === false);

  // ── (f) builder skeleton ───────────────────────────────
  const stockBuilt = buildVelocityFragment('');
  check('(f) flag off: built fragment is the stock string byte-for-byte', stockBuilt === SIM_VEL_FRAG);
  check('(f) flag off: no uLiquid trace in stock', !stockBuilt.includes('uLiquid'));
  const liquidBuilt = buildVelocityFragment('', undefined, { liquidSolver: true });
  check('(f) liquid-only variant differs from stock', liquidBuilt !== SIM_VEL_FRAG);
  check('(f) liquid-only adds no sampler (16 in both)', samplerCount(SIM_VEL_FRAG) === 16 && samplerCount(liquidBuilt) === 16,
    JSON.stringify({ stock: samplerCount(SIM_VEL_FRAG), liquid: samplerCount(liquidBuilt) }));
  const sphLiquid = buildVelocitySphGrains({ liquidSolver: true });
  check('(f) liquid SphGrains head differs from stock head and declares no sampler', sphLiquid !== buildVelocitySphGrains({}) && samplerCount(sphLiquid) === samplerCount(buildVelocitySphGrains({})));
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
