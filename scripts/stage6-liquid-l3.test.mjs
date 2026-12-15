// Limit plan stage 6, L3 — the integration connection
// (STAGE6_L2_V2_DIAGNOSIS §7/§8: the fix the L2 remeasure
// prescribed).
//
// The diagnosis fixed the main cause of the GPU/twin
// divergence: the DFSPH solver computes its Δv against a
// frame advance of Σ subDt · v = dt · v, but the app's
// position pass advanced vel · dt · speed · 60 (a 60×
// gain on every correction at speed 1), and the corrected
// velocity only reached the NEXT frame's integration
// (the solve ran at the runner's tail; the working
// positions' advance was discarded at frame end). L3
// connects the integration:
//
//  - the solve (runLiquidSolveStep) runs directly after
//    the velocity render, before the contact replay and
//    the position render, so the position pass integrates
//    the corrected velocity in the same frame;
//  - while the solve stands, the position pass's uSpeed
//    resolves to 1/60, so the advance totals dt · v —
//    the scale the Δv was computed against;
//  - the contact replay suppresses while the solve
//    stands (it cannot mirror the corrected velocity or
//    the solver gain), and the solve itself is resolved
//    off under Verlet (its spare is the previous-position
//    target the Verlet position pass still has to read,
//    and the Verlet advance form is not the solver's
//    premise);
//  - the frame cell sort is rebuilt after the solve, so
//    the position projection segment and the pile solver
//    read the frame sort they were promised;
//  - the liquid walks lose the 1.5-texel exclusion the
//    formula audit (§3-1) found nowhere in the twin.
//
// No GPU is available to this test; it pins the static
// contract:
//  (i)   liquid OFF invariance — the solver is off by
//        default, both stock shader strings keep their
//        phase18 pins, and the runner's gain resolution
//        degenerates to the config key verbatim;
//  (ii)  the gain ledger — the substep plan sums to dt
//        and the resolved advance coefficient is dt · v;
//  (iii) the same-frame path — source order: velocity
//        render → solve → contact → position render;
//  (iv)  no 1.5-texel exclusion remains in any liquid
//        fragment, and the twin's pair condition stands;
//  (v)   the other solvers' walks are untouched (pile /
//        position exclusions intact, velocity fragment
//        byte-identical — which also pins gravity's
//        stock once-per-frame placement);
//  (vi)  the composition resolutions (Verlet / contact /
//        sort rebuild) and the layer-1 block-pin
//        extraction still landing on the solve text.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6l3-')), 'bundle.mjs');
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
      export {
        LIQUID_INIT_FRAG, LIQUID_DENSITY_FRAG, LIQUID_EVAL_FRAG, LIQUID_SOURCE_FRAG,
        LIQUID_ACCEL_FRAG, LIQUID_OPERATOR_FRAG, LIQUID_UPDATE_FRAG, LIQUID_APPLY_FRAG,
        LIQUID_COMMIT_FRAG, LIQUID_ADVANCE_FRAG, LIQUID_STAGE_ORDER,
      } from './components/gpgpuLiquidPass.ts';
      export { liquidSolverActive, resolveLiquid, planLiquidSubsteps } from './lib/gpgpuLiquid.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { SIM_VEL_FRAG, buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { SIM_POS_FRAG, buildPositionFragment } from './components/gpgpuShaderSimulationPosition.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    LIQUID_INIT_FRAG, LIQUID_DENSITY_FRAG, LIQUID_EVAL_FRAG, LIQUID_SOURCE_FRAG,
    LIQUID_ACCEL_FRAG, LIQUID_OPERATOR_FRAG, LIQUID_UPDATE_FRAG, LIQUID_APPLY_FRAG,
    LIQUID_COMMIT_FRAG, LIQUID_ADVANCE_FRAG, LIQUID_STAGE_ORDER,
  } = m;
  const { liquidSolverActive, resolveLiquid, planLiquidSubsteps } = m;
  const { DEFAULT_CONFIG } = m;
  const { SIM_VEL_FRAG, SIM_POS_FRAG, buildPositionFragment } = m;

  const passes = read('components/gpgpuSimulationPasses.ts');
  const liquidSrc = read('components/gpgpuLiquidPass.ts');
  const pileSrc = read('components/gpgpuShaderSimulationGrainsPile.ts');
  const posSrc = read('components/gpgpuShaderSimulationPosition.ts');
  const baseline = JSON.parse(read('scripts/phase18-shader-hash.baseline.json'));

  // ── (i) liquid OFF invariance ─────────────────────────
  check('(i) the solver is off by default', liquidSolverActive(DEFAULT_CONFIG) === false);
  check('(i) the stock velocity fragment keeps its phase18 pin',
    sha256(SIM_VEL_FRAG) === baseline.parts.SIM_VEL_FRAG.sha256
    && SIM_VEL_FRAG.length === baseline.parts.SIM_VEL_FRAG.length,
    sha256(SIM_VEL_FRAG));
  check('(i) the stock position fragment keeps its phase18 pin',
    sha256(SIM_POS_FRAG) === baseline.parts.SIM_POS_FRAG.sha256
    && SIM_POS_FRAG.length === baseline.parts.SIM_POS_FRAG.length,
    sha256(SIM_POS_FRAG));
  check('(i) the default position build is the stock string, advance lines verbatim',
    buildPositionFragment() === SIM_POS_FRAG
    && SIM_POS_FRAG.includes('pos += vel * uDelta * uSpeed * 60.0;')
    && SIM_POS_FRAG.includes('pos = pos + (pos - prevPos) * 0.98 + vel * uDelta * uSpeed * 30.0;'));
  check('(i) the runner gain resolution degenerates to the key verbatim while off',
    passes.includes('posSimMat.uniforms.uSpeed.value = liquidIntegrate ? 1 / 60 : config.gpgpuSpeed;'));
  check('(i) the solve invocation is gated on the liquidIntegrate resolution',
    passes.includes('if (liquidIntegrate) {\n    runLiquidSolveStep({'));

  // ── (ii) the gain ledger ──────────────────────────────
  const liquidCfg = { ...DEFAULT_CONFIG, gpgpuLiquidEnabled: true };
  const plan = planLiquidSubsteps(1 / 60, resolveLiquid(liquidCfg));
  check('(ii) the substep plan sums to the frame dt (Σ subDt = dt)',
    plan.count > 0 && Math.abs(plan.count * plan.subDt - 1 / 60) < 1e-12,
    `count=${plan.count} subDt=${plan.subDt}`);
  check('(ii) the solver advance is vel · subDt per substep (the premise Σ subDt · v)',
    LIQUID_ADVANCE_FRAG.includes('stateA.xyz + vel * uSubDt'));
  check('(ii) the resolved position advance totals dt · v (uDelta · (1/60) · 60 = dt)',
    Math.abs((1 / 60) * (1 / 60) * 60 - 1 / 60) < 1e-15
    && SIM_POS_FRAG.includes('pos += vel * uDelta * uSpeed * 60.0;'));

  // ── (iii) the same-frame path ─────────────────────────
  const velRenderIdx = passes.indexOf('simMesh.material = velSimMat;');
  const solveIdx = passes.indexOf('runLiquidSolveStep({');
  const contactIdx = passes.indexOf('if (args.contactPass) {');
  const posRenderIdx = passes.indexOf('simMesh.material = posSimMat;');
  check('(iii) source order: velocity render → solve → contact → position render',
    velRenderIdx >= 0 && solveIdx > velRenderIdx && contactIdx > solveIdx && posRenderIdx > contactIdx,
    `vel=${velRenderIdx} solve=${solveIdx} contact=${contactIdx} pos=${posRenderIdx}`);
  check('(iii) the solve is invoked exactly once (the extracted step, called at the L3 slot)',
    count(passes, 'runLiquidSolveStep({') === 1
    && passes.includes('function runLiquidSolveStep(args: {'));
  const helper = passes.slice(passes.indexOf('function runLiquidSolveStep(args: {'));
  check('(iii) the step lands each stage correction over velOut (the texture the position pass reads)',
    helper.includes('gl.setRenderTarget(velOut);')
    && helper.includes('liquidPass.solveStage(gl, {')
    && passes.includes('posSimMat.uniforms.uVelTex.value = velOut.texture;'));
  check('(iii) the pre-L3 tail claim (correction reaches only the next frame) is gone',
    !passes.includes("the corrected velocity is what the next\n  // frame's integration sees"));
  check('(iii) stage order inside the step is still the paper form (LIQUID_STAGE_ORDER)',
    JSON.stringify(LIQUID_STAGE_ORDER) === '[1,0]'
    && helper.includes('for (const stage of LIQUID_STAGE_ORDER) {'));

  // ── (iv) the texel exclusion is gone from the liquid walks ──
  const frags = {
    LIQUID_INIT_FRAG, LIQUID_DENSITY_FRAG, LIQUID_EVAL_FRAG, LIQUID_SOURCE_FRAG,
    LIQUID_ACCEL_FRAG, LIQUID_OPERATOR_FRAG, LIQUID_UPDATE_FRAG, LIQUID_APPLY_FRAG,
    LIQUID_COMMIT_FRAG, LIQUID_ADVANCE_FRAG,
  };
  const EXCLUSION = 'length(sUv - vUv) < 1.5 / uTexSizeF';
  check('(iv) no liquid fragment carries the 1.5-texel exclusion',
    Object.entries(frags).every(([name, f]) => !f.includes(EXCLUSION) && !f.includes('< 1.5 / uTexSizeF')),
    Object.entries(frags).filter(([, f]) => f.includes(EXCLUSION)).map(([n]) => n).join(','));
  check('(iv) the liquid pass source has no texel exclusion anywhere',
    count(liquidSrc, EXCLUSION) === 0);
  check('(iv) the twin pair condition stands in the walk (0 < d < h, d > 0 is the j ≠ i half)',
    LIQUID_DENSITY_FRAG.includes('if (d < uRadius && d > 0.0) {')
    && LIQUID_ACCEL_FRAG.includes('if (d < uRadius && d > 0.0) {')
    && LIQUID_OPERATOR_FRAG.includes('if (d < uRadius && d > 0.0) {'));

  // ── (v) the other solvers' walks are untouched ────────
  check('(v) the pile walks keep their own exclusion convention (2 sites, unchanged)',
    count(pileSrc, EXCLUSION) === 2, String(count(pileSrc, EXCLUSION)));
  check('(v) the position walk keeps its own exclusion convention (1 site, unchanged)',
    count(posSrc, EXCLUSION) === 1, String(count(posSrc, EXCLUSION)));
  check('(v) the velocity MainSphGrains file keeps its layer-1 sha pin (untouched)',
    sha256(read('components/gpgpuShaderSimulationVelocityMainSphGrains.ts'))
      === '15941507f7c288f0f615b98d18aec35e566b545d22d6a2c95c21a69fbf0fa0ef');

  // ── (vi) composition resolutions + the block pin ──────
  check('(vi) the solve is resolved off under Verlet (spare conflict + advance-form mismatch)',
    passes.includes('&& dt > 0 && !config.gpgpuVerletEnabled;'));
  check('(vi) the contact replay suppresses while the solve stands',
    passes.includes('if (!liquidIntegrate && contactReplayEnabled({'));
  // Pin tracking 2026-12-11 (GPUTIMER-02-WEBGL2 landed): the three sort build
  // sites now call the timed wrapper runGrainsCellSortPassTimed, so the (vi)
  // site count follows the timed call form (offsets unchanged in intent).
  const rebuildIdx = passes.indexOf('posTexture: posIn.texture,', solveIdx);
  check('(vi) the frame sort is rebuilt from the frame-start positions after the solve',
    rebuildIdx > solveIdx && rebuildIdx < contactIdx
    && count(passes, 'runGrainsCellSortPassTimed({') === 3,
    `rebuild=${rebuildIdx} solve=${solveIdx} contact=${contactIdx}`);
  const liquidStart = passes.lastIndexOf(' // Liquid solver (Limit plan stage 6, L1-2)');
  const liquidBlock = passes.slice(liquidStart, passes.indexOf('export const SDF_SHAPE_IDS'));
  check('(vi) the layer-1 block extraction still lands on the solve text alone',
    liquidStart > passes.indexOf('export function runSimulationPasses')
    && liquidBlock.includes('function runLiquidSolveStep(args: {')
    && !liquidBlock.includes('function runSimulationPasses')
    && liquidBlock.length < 12000,
    `start=${liquidStart} len=${liquidBlock.length}`);
  console.log(`INFO  liquid block sha256 (layer-1 pin candidate): ${sha256(liquidBlock)}`);

  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAIL`);
  process.exitCode = failures === 0 ? 0 : 1;
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
