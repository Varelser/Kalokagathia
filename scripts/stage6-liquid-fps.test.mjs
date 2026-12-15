// Limit plan stage 6, L2 FPS optimisation — the sort
// supply resolution (STAGE6_L2_FPS_PROFILE_RECORD).
//
// The gate's FPS relative guard failed on solver cost:
// at the gate plan (16,384 particles, texSize 128, 9
// substeps, iterations 2/2) a liquid-ON frame issued
// 1,395 passes, 1,166 of them the cell sort — 954 the
// rebuild at EVERY substep head. The profile record's
// replica verification (Kaggle) established that reusing
// the frame-head sort for every substep leaves the
// window statistics unchanged to replica precision
// (density error +3.0e-6 relative, missed pairs at most
// 1 in 595,524), because the walks judge every candidate
// by its CURRENT working position — only the cell
// membership is as old as the build, and the per-substep
// movement is bounded by |v| · subDt. This change
// resolves the sort supply ONCE per step:
//
//  - while the runner's frame sort stands on the
//    solver's own grid (liquidSortGrid), the solve
//    consumes it directly for all substeps and never
//    writes the shared pool, so the runner also skips
//    its post-solve rebuild (reuse path: 335 passes);
//  - otherwise the solve builds its own sort once, from
//    the just-seeded working positions, and the runner
//    rebuilds the frame sort after it, as before
//    (fallback path: 547 passes).
//
// No GPU is available to this test; it pins the static
// contract:
//  (a) no sort build is issued inside the substep loop,
//      the supply resolution precedes it, and the
//      runner's reuse resolution / rebuild gate stand;
//  (b) liquid OFF invariance — the solver is off by
//      default, the stock fragments keep their phase18
//      pins, and the reuse resolution is null while off;
//  (c) the static pass ledger at the gate plan matches
//      the profile record's design estimate (335);
//  (d) the layer-1 liquid block sha moved to the new
//      pinned value (the CFL wiring of FPS round 2
//      superseded the FPS-round value in turn; the GS-17
//      Froude clamp wiring superseded the WP12 phase C
//      value in turn).
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6lfps-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const count = (s, sub) => s.split(sub).length - 1;

await build({
  stdin: {
    contents: `
      export { liquidSolverActive, resolveLiquid, planLiquidSubsteps } from './lib/gpgpuLiquid.ts';
      export { grainsCellGrid } from './lib/gpgpuGrains.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { SIM_VEL_FRAG } from './components/gpgpuShaderSimulationVelocity.ts';
      export { SIM_POS_FRAG } from './components/gpgpuShaderSimulationPosition.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const { liquidSolverActive, resolveLiquid, planLiquidSubsteps } = m;
  const { grainsCellGrid } = m;
  const { DEFAULT_CONFIG } = m;
  const { SIM_VEL_FRAG, SIM_POS_FRAG } = m;

  const passes = read('components/gpgpuSimulationPasses.ts');
  const baseline = JSON.parse(read('scripts/phase18-shader-hash.baseline.json'));

  const stepStart = passes.indexOf('function runLiquidSolveStep(args: {');
  const step = passes.slice(stepStart, passes.indexOf('export const SDF_SHAPE_IDS'));
  const loopStart = step.indexOf('for (let s = 0; s < plan.count && supply; s++) {');

  // Pin tracking 2026-12-11 (GPUTIMER-02-WEBGL2 landed): the three sort build
  // sites now call the timed wrapper runGrainsCellSortPassTimed (the wrapper
  // delegates to runGrainsCellSortPass with identical arguments), so the (a)
  // counts follow the timed call form. The loop guard below keeps the bare
  // name, which also matches the timed form as a substring.
  // ── (a) no per-substep sort rebuild ─────────────────
  check('(a) the solve step stands and its substep loop is supply-gated',
    stepStart >= 0 && loopStart >= 0);
  check('(a) exactly one sort build remains inside the step, before the loop',
    count(step, 'runGrainsCellSortPassTimed({') === 1
    && step.indexOf('runGrainsCellSortPassTimed({') < loopStart,
    `sites=${count(step, 'runGrainsCellSortPassTimed({')}`);
  check('(a) no sort build is issued inside the substep loop',
    !step.slice(loopStart).includes('runGrainsCellSortPass'));
  check('(a) the supply resolves once, from the offered frame sort first',
    step.includes('let supply: LiquidSortSupply | null = args.frameSort ?? null;')
    && step.indexOf('let supply: LiquidSortSupply | null') < loopStart
    && step.includes('if (!supply) {'));
  check('(a) the step takes the frame sort as an optional supply',
    step.includes('frameSort?: LiquidSortSupply | null;'));
  check('(a) the runner offers the frame sort to the solve',
    passes.includes('frameSort: liquidFrameSort,'));
  check('(a) the reuse resolution compares the frame grid against the solver grid',
    passes.includes('const liquidFrameSort: LiquidSortSupply | null = (() => {')
    && passes.includes('const lg = liquidSortGrid(config);')
    && passes.includes('lg.cellSize !== grainsGrid.cellSize'));
  check('(a) the post-solve frame rebuild is skipped while the frame sort was reused',
    passes.includes('if (grainsCellTex && !liquidFrameSort) {'));
  check('(a) the solver grid has a single source (helper used by runner and step alike)',
    count(passes, 'liquidSortGrid(config)') === 2
    && step.includes('const liquidGrid = liquidSortGrid(config);')
    && count(passes, 'function liquidSortGrid(config: ParticleConfig)') === 1,
    `uses=${count(passes, 'liquidSortGrid(config)')}`);
  check('(a) the file still holds exactly three sort build sites (frame / rebuild / step)',
    count(passes, 'runGrainsCellSortPassTimed({') === 3,
    `sites=${count(passes, 'runGrainsCellSortPassTimed({')}`);

  // The grid predicate's inputs: the frame grid (support
  // = the liquid h while the pile plan is off) and the
  // solver grid are the same grainsCellGrid call, hence
  // equal field-for-field; an enlarged pile support
  // changes the frame grid and the reuse resolution
  // correctly falls null.
  const gLiquid = grainsCellGrid(200, 4, 10);
  const gFramePlain = grainsCellGrid(200, 4, 10);
  const gFramePile = grainsCellGrid(200, 4, Math.max(25, 10));
  check('(a) grid equality holds on the plain route (identical fields)',
    gLiquid.origin === gFramePlain.origin && gLiquid.cellSize === gFramePlain.cellSize
    && gLiquid.dimX === gFramePlain.dimX && gLiquid.dimY === gFramePlain.dimY && gLiquid.dimZ === gFramePlain.dimZ);
  check('(a) an enlarged pile support makes the grids differ (fallback exists for a reason)',
    gFramePile.cellSize !== gLiquid.cellSize,
    `pile=${gFramePile.cellSize} liquid=${gLiquid.cellSize}`);

  // ── (b) liquid OFF invariance ───────────────────────
  check('(b) the solver is off by default', liquidSolverActive(DEFAULT_CONFIG) === false);
  check('(b) the stock velocity fragment keeps its phase18 pin',
    sha256(SIM_VEL_FRAG) === baseline.parts.SIM_VEL_FRAG.sha256
    && SIM_VEL_FRAG.length === baseline.parts.SIM_VEL_FRAG.length,
    sha256(SIM_VEL_FRAG));
  check('(b) the stock position fragment keeps its phase18 pin',
    sha256(SIM_POS_FRAG) === baseline.parts.SIM_POS_FRAG.sha256
    && SIM_POS_FRAG.length === baseline.parts.SIM_POS_FRAG.length,
    sha256(SIM_POS_FRAG));
  check('(b) the reuse resolution is null while the solve does not stand',
    passes.includes('if (!liquidIntegrate || !grainsCellTex) return null;'));
  check('(b) the solve invocation stays gated on the liquidIntegrate resolution',
    passes.includes('if (liquidIntegrate) {\n    runLiquidSolveStep({'));

  // ── (c) the static pass ledger at the gate plan ─────
  // Per-unit numbers are the profile record's: one sort
  // build at texSize 128 costs 1 (cell key) + 105
  // (bitonic: stages 0..13 of log2(128²)=14) = 106
  // passes; the liquid body costs 25 passes per substep
  // at iterations 2/2 (blits included); the seed is 2;
  // the velocity and position renders are 1 each.
  const logN = Math.log2(128 * 128);
  const sortBuild = 1 + (logN * (logN + 1)) / 2;
  const plan = planLiquidSubsteps(1 / 60, resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidEnabled: true }));
  const body = 25 * plan.count;
  const seed = 2, frameRenders = 2;
  const before = sortBuild * (1 + plan.count + 1) + body + seed + frameRenders;
  const reuse = sortBuild * 1 + body + seed + frameRenders;
  const fallback = sortBuild * 3 + body + seed + frameRenders;
  check('(c) the gate plan is 9 substeps and one build is 106 passes',
    plan.count === 9 && sortBuild === 106, `count=${plan.count} build=${sortBuild}`);
  check('(c) the pre-optimisation ledger reproduces the profile record (1,395)',
    before === 1395, `before=${before}`);
  check('(c) the reuse path matches the design estimate (335 passes, -76%)',
    reuse === 335, `reuse=${reuse}`);
  check('(c) the fallback path is the bounded middle case (547 passes)',
    fallback === 547, `fallback=${fallback}`);

  // ── (d) the layer-1 block pin ───────────────────────
  const liquidStart = passes.lastIndexOf(' // Liquid solver (Limit plan stage 6, L1-2)');
  const liquidBlock = passes.slice(liquidStart, passes.indexOf('export const SDF_SHAPE_IDS'));
  const blockSha = sha256(liquidBlock);
  // Pin updated 2026-11-30 (WP12 phase C product integration): the
  // adaptive substep control was wired into runLiquidSolveStep's plan
  // determination under the opt-in key gpgpuLiquidAdaptiveEnabled —
  // the block sha 341a1f25… is the isolated tree's full-form pin
  // verbatim, which the transplant reproduces byte for byte.
  // Pin updated 2026-12-01 (GS-17): the resolved effective clamp
  // (ResolvedLiquid.maxSpeed) is handed to the pass at the head of
  // runLiquidSolveStep (liquidPass.setMaxSpeed) — a plain assignment
  // under the Froude scale key; at λ=1 the value is the stock
  // constant, so the solve's arithmetic is unchanged.
  check('(d) the liquid block sha is the new pinned value (WP12 phase C adaptive wiring superseded by the GS-17 Froude clamp wiring)',
    // Pin updated 2026-12-11 (GPUTIMER-02-WEBGL2 landed: the liquid block's cell-sort call was renamed to the timed wrapper runGrainsCellSortPassTimed (instrumentation only, same arguments); new block sha pinned here).
    blockSha === '04437f3f717be57bfbf0c3a5e88ccb97eb6f6971713769d3fea0c9ecdadf0823'
    && blockSha !== '341a1f2570b9a1e3da629dfe8f0ff82138574fddc0107dbb10892bba1c1885b3',
    blockSha);
  console.log(`INFO  liquid block sha256 (layer-1 pin candidate): ${blockSha}`);

  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAIL`);
  process.exitCode = failures === 0 ? 0 : 1;
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
