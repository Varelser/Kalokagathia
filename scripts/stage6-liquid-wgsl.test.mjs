// #479 (U4-4 stage 1) — DFSPH WebGPU port, dedicated pins.
//
// What is pinned here (node side; the GPU behaviour itself is
// gate-verified separately):
//  (a) Buffer ledger (determination D-3, completion
//      condition 4): the per-entry storage-binding counts of
//      lib/webgpuLiquidDfsph.ts, their measured maximum (6),
//      and the design target LIQUID_REQUIRED_STORAGE_BUFFERS
//      (8) the step's standing test enforces.
//  (b) D-6 shared judgment: liquidWgpuSolveStands' truth
//      table — the single function both the pass layer's
//      speed resolution and the step's engagement read.
//  (c) Grid plan (D-3): the counting-sort grid plan never
//      exceeds the total-cell cap; past the cap the cells
//      widen (capped flag) instead of dropping particles.
//  (d) Mechanism pins against the product GLSL (D-2):
//      coefficient derivation equals the twin's formulas,
//      the encode order is density → factor → stages
//      [divergence, density] × (source → accel → operator →
//      update) → final accel → apply → commit → advance,
//      the density stage's dtScale is subDt² while the
//      divergence stage's is subDt, the respawn gate is
//      framePos.w < frameDt × 1.5, the source stage carries
//      the fixed relaxation and the divergence-neighbour
//      suppression constant, and the checkpoint substep
//      note is emitted per substep.
//  (e) Capability routing (D-8, completion conditions 1–2):
//      the plain liquid config can run on the WebGPU route;
//      CFL / adaptive / Verlet / DEM / MPM alongside cannot.
//  (f) Checkpoint & state cache (D-4, completion
//      condition 3): the checkpoint bridge keeps refusing
//      the WebGPU route, and the state-cache provider
//      refuses WebGPU-route captures while the liquid
//      stands instead of silently dropping q.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6lw-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const approx = (a, b) => Math.abs(a - b) <= Math.max(1, Math.abs(b)) * 1e-12;

await build({
  stdin: {
    contents: `
      export { liquidWgpuSolveStands, LIQUID_REQUIRED_STORAGE_BUFFERS, LIQUID_GRID_MAX_CELLS, resolveLiquidGridPlan, liquidGridPlanKey, liquidWgslDerived, LIQUID_DFSH_ENTRY_STORAGE_BINDINGS, LIQUID_DFSH_MAX_STORAGE_BINDINGS, LIQUID_DFSH_WGSL } from './lib/webgpuLiquidDfsph.ts';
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
    liquidWgpuSolveStands, LIQUID_REQUIRED_STORAGE_BUFFERS, LIQUID_GRID_MAX_CELLS,
    resolveLiquidGridPlan, liquidGridPlanKey, liquidWgslDerived,
    LIQUID_DFSH_ENTRY_STORAGE_BINDINGS, LIQUID_DFSH_MAX_STORAGE_BINDINGS, LIQUID_DFSH_WGSL,
    getWebgpuComputeCapabilityReport, DEFAULT_CONFIG,
  } = m;
  const cfg = (patch) => ({ ...DEFAULT_CONFIG, ...patch });

  // ── (a) buffer ledger ──────────────────────────────────
  check('(a) design target is 8 storage buffers per stage', LIQUID_REQUIRED_STORAGE_BUFFERS === 8);
  check('(a) measured maximum per entry is 6', LIQUID_DFSH_MAX_STORAGE_BINDINGS === 6,
    JSON.stringify(LIQUID_DFSH_ENTRY_STORAGE_BINDINGS));
  check('(a) every entry is within the target', Object.values(LIQUID_DFSH_ENTRY_STORAGE_BINDINGS)
    .every((n) => n <= LIQUID_REQUIRED_STORAGE_BUFFERS), JSON.stringify(LIQUID_DFSH_ENTRY_STORAGE_BINDINGS));
  check('(a) the widest entries are factor and source at 6', LIQUID_DFSH_ENTRY_STORAGE_BINDINGS.factor === 6
    && LIQUID_DFSH_ENTRY_STORAGE_BINDINGS.source === 6, JSON.stringify(LIQUID_DFSH_ENTRY_STORAGE_BINDINGS));

  // ── (b) D-6 shared judgment ────────────────────────────
  const okParams = { active: true, substeps: 9, subDt: 1 / 540 };
  check('(b) stands: active params at the limit of 8', liquidWgpuSolveStands(okParams, 8) === true);
  check('(b) stands: active params above the limit', liquidWgpuSolveStands(okParams, 10) === true);
  check('(b) stands down: below the limit', liquidWgpuSolveStands(okParams, 7) === false);
  check('(b) stands down: null params', liquidWgpuSolveStands(null, 8) === false);
  check('(b) stands down: inactive params', liquidWgpuSolveStands({ ...okParams, active: false }, 8) === false);
  check('(b) stands down: zero substeps', liquidWgpuSolveStands({ ...okParams, substeps: 0 }, 8) === false);
  check('(b) stands down: zero subDt', liquidWgpuSolveStands({ ...okParams, subDt: 0 }, 8) === false);
  const passesSrc = read('components/gpgpuSimulationPasses.ts');
  const computeSrc = read('lib/webgpuCompute.ts');
  check('(b) both D-6 sites call the shared function', passesSrc.includes('liquidWgpuSolveStands(')
    && computeSrc.includes('liquidWgpuSolveStands('));
  check('(b) the pass layer resolves the 1/60 gain from the standing test',
    /liquidWgpuSolveStands\([\s\S]{0,200}?\)\s*\?\s*1 \/ 60\s*:\s*config\.gpgpuSpeed/.test(passesSrc));

  // ── (c) grid plan ──────────────────────────────────────
  const planSmall = resolveLiquidGridPlan(1, 0.1, 0.05);
  check('(c) small plan is uncapped and consistent', planSmall.capped === false
    && planSmall.cellCount === planSmall.dimX * planSmall.dimY * planSmall.dimZ
    && planSmall.cellCount <= LIQUID_GRID_MAX_CELLS, JSON.stringify(planSmall));
  const planHuge = resolveLiquidGridPlan(10, 0.01, 0.01);
  check('(c) huge plan is capped at the total-cell cap', planHuge.capped === true
    && planHuge.cellCount <= LIQUID_GRID_MAX_CELLS, JSON.stringify(planHuge));
  check('(c) capping widens the cells', planHuge.cellSize > planSmall.cellSize,
    `${planHuge.cellSize} vs ${planSmall.cellSize}`);
  check('(c) plan key is stable and plan-sensitive', liquidGridPlanKey(planSmall) === liquidGridPlanKey(resolveLiquidGridPlan(1, 0.1, 0.05))
    && liquidGridPlanKey(planSmall) !== liquidGridPlanKey(planHuge));

  // ── (d) mechanism pins ─────────────────────────────────
  const h = 0.05;
  const derived = liquidWgslDerived(h);
  check('(d) spacing/mass derivation (0.4h, spacing^3)', approx(derived.mass, (0.4 * h) ** 3), `${derived.mass}`);
  check('(d) Poly6 coefficient equals the twin formula', approx(derived.poly6Coef, 315 / (64 * Math.PI * h ** 9)), `${derived.poly6Coef}`);
  check('(d) Spiky coefficient equals the twin formula', approx(derived.spikyCoef, -45 / (Math.PI * h ** 6)), `${derived.spikyCoef}`);
  check('(d) W(0) equals poly6 * (h^2)^3', approx(derived.kernelWZero, derived.poly6Coef * (h * h) ** 3), `${derived.kernelWZero}`);
  const moduleSrc = read('lib/webgpuLiquidDfsph.ts');
  const order = ["dispatch('density'", "dispatch('factor'", 'for (const stage of [1, 0]', "dispatch('source'", "dispatch('accel'", "dispatch('operator'", "dispatch('update'", "dispatch('apply'", "dispatch('commit'", "dispatch('advance'"];
  const idx = order.map((s) => moduleSrc.indexOf(s));
  check('(d) encode order matches the product stage order', idx.every((v, i) => v >= 0 && (i === 0 || v > idx[i - 1])),
    JSON.stringify(idx));
  check('(d) density-stage dtScale is subDt^2, divergence is subDt', moduleSrc.includes('params.subDt * params.subDt')
    && moduleSrc.includes('fill(SLOT_SOURCE_DIV, 1, params.subDt,'));
  check('(d) respawn gate is framePos.w < frameDt * 1.5', LIQUID_DFSH_WGSL.includes('framePos[i].w < u.frameDt * 1.5'));
  check('(d) source carries the fixed relaxation', LIQUID_DFSH_WGSL.includes('u.relaxation * parked'));
  check('(d) divergence suppression constant reaches the uniform', moduleSrc.includes('LIQUID_PAPER_MIN_DIVERGENCE_NEIGHBORS'));
  check('(d) checkpoint substep note is emitted per substep', moduleSrc.includes('noteCheckpointLiquidSubsteps(1)'));
  check('(d) measurement dispatches are armed-only', moduleSrc.includes('if (args.measure)'));

  // ── (e) capability routing ─────────────────────────────
  const plain = getWebgpuComputeCapabilityReport(cfg({ gpgpuLiquidEnabled: true }));
  check('(e) plain liquid config can run on the WebGPU route', plain.canRunRequestedConfig === true
    && plain.requestedFeatures.includes('liquid-solver'));
  const combos = [
    ['liquid-cfl', { gpgpuLiquidCflEnabled: true }],
    ['liquid-adaptive', { gpgpuLiquidAdaptiveEnabled: true }],
    ['liquid-with-verlet', { gpgpuVerletEnabled: true }],
    ['liquid-with-dem', { gpgpuGrainsEnabled: true, gpgpuGrainsDemEnabled: true }],
    ['liquid-with-mpm', { gpgpuMpmEnabled: true }],
  ];
  for (const [feature, patch] of combos) {
    const report = getWebgpuComputeCapabilityReport(cfg({ gpgpuLiquidEnabled: true, ...patch }));
    check(`(e) ${feature} falls back to WebGL`, report.unsupportedFeatures.includes(feature)
      && report.canRunRequestedConfig === false, JSON.stringify(report.unsupportedFeatures));
  }

  // ── (f) checkpoint & state cache ───────────────────────
  const bridgeSrc = read('lib/gpgpuCheckpointBridge.ts');
  check('(f) checkpoint bridge still refuses the WebGPU route (save)', bridgeSrc.includes('evaluateCheckpointSaveRefusal')
    && bridgeSrc.includes("'webgpu'"));
  check('(f) checkpoint bridge still refuses the WebGPU route (restore)', bridgeSrc.includes('planCheckpointRestore'));
  const sceneSrc = read('components/sceneGpgpuSystem.tsx');
  check('(f) state-cache provider refuses liquid frames on the WebGPU route',
    sceneSrc.includes("'liquid-q-not-served-on-webgpu-route'") && sceneSrc.includes('ctx.liquidActive'));
  check('(f) frame context publishes liquidActive every frame', sceneSrc.includes('liquidActive: liquidSolverActive(simConfig)'));
  const aovSrc = read('components/gpgpuDiagnosticAov.ts');
  check('(f) diagnostic frame context carries the liquidActive field', aovSrc.includes('liquidActive?: boolean'));
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
