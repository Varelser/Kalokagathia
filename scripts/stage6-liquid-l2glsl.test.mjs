// Limit plan stage 6, L2 — paper-form DFSPH GLSL port
// (STAGE6_L2_PACKING_REVIEW candidate (a), GATE_STAGE6_L2_
// PREREG_V2 §2.1 / §5 item 5).
//
// The port replaces the K1-form pass group in
// components/gpgpuLiquidPass.ts with the paper form of
// Bender & Koschier (accumulated Jacobi + warm start,
// [BK17] eq. (11) vol² factor, stage order divergence →
// density), mirroring the CPU twin's liquidPaper* section.
// No GPU is available to this test; it pins the port's
// static contract:
//
//  (a) Liquid OFF invariance: the solver is off by default
//      and the stock velocity fragment is byte-identical
//      (the pass group is never built while off).
//  (b) Rotation bookkeeping: planLiquidStageRotation is a
//      pure function of the cap; for caps 1/2/3/8 the three
//      roles stay a permutation of the pool {0,1,2}, the
//      update reuses the acceleration target, roles chain
//      continuously, and the final q always lands at pool
//      0 with the stage-end acceleration at pool 1 and the
//      Δv landing at pool 2 (the spare).
//  (c) The factor guard is the twin's RELATIVE form: no
//      absolute `1e-12`-style denominator guard remains in
//      any solver fragment, the eval fragment selects on
//      `denom > uFactorEps`, and the CPU derivation matches
//      the twin's own kernel coefficient functions.
//  (d) Stage order: LIQUID_STAGE_ORDER is [1, 0]
//      (divergence → density) and the runner iterates it;
//      the K1-form entry points are gone from the runner.
//  (e) The scene signature is liquid-state-v2 (v1 gone).
//  (f) Sampler budget: every solver fragment declares at
//      most 4 samplers (the pass group's own budget).
//  (g) Packing semantics, pinned as fragment substrings:
//      eval writes (factor, parked.y, parked.z, ρ); the
//      source pass assembles both stages' sources and the
//      warm start; the update pass uses the unclamped
//      residual with the non-negative projection; the
//      commit feeds the stage's own parking channel; the
//      apply pass is the single Δv = Δt · a application.
//  (h) run() contract: stateB is seeded only under the
//      first-call guard (the warm start survives later
//      calls — the scene/runner double call is idempotent).

// NOTE (twin claim scope, 2026-12-07): the port above
// mirrors the CPU twin's solver arithmetic, but NOT
// the reference-factor correction. The corrected
// density (rho-hat = rho / gamma_i, material keying;
// STAGE6_L2_REFERENCE_LATTICE_MATERIAL_KEYING_DESIGN_
// 20261207) lives only in the CPU paper-form
// estimator in lib/gpgpuLiquid.ts; the GLSL density
// in this port is the UNCORRECTED estimator's reading
// and differs from the twin's corrected density by
// the factor gamma. Carrying the correction to the
// GLSL side is a separate unit's remainder. No pin
// in this file changes.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6l2glsl-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        LIQUID_INIT_FRAG, LIQUID_DENSITY_FRAG, LIQUID_EVAL_FRAG, LIQUID_SOURCE_FRAG,
        LIQUID_ACCEL_FRAG, LIQUID_OPERATOR_FRAG, LIQUID_UPDATE_FRAG, LIQUID_APPLY_FRAG,
        LIQUID_COMMIT_FRAG, LIQUID_ADVANCE_FRAG,
        LIQUID_STAGE_ORDER, planLiquidStageRotation, liquidSolverDerived,
      } from './components/gpgpuLiquidPass.ts';
      export { liquidSolverActive, liquidPaperFactorEpsilon, liquidPaperPoly6Coefficient, liquidPaperSpikyCoefficient } from './lib/gpgpuLiquid.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { buildVelocityFragment, SIM_VEL_FRAG } from './components/gpgpuShaderSimulationVelocity.ts';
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
    LIQUID_COMMIT_FRAG, LIQUID_ADVANCE_FRAG,
    LIQUID_STAGE_ORDER, planLiquidStageRotation, liquidSolverDerived,
    liquidSolverActive, liquidPaperFactorEpsilon, liquidPaperPoly6Coefficient, liquidPaperSpikyCoefficient,
    DEFAULT_CONFIG, buildVelocityFragment, SIM_VEL_FRAG,
  } = m;

  const solverFrags = {
    init: LIQUID_INIT_FRAG, density: LIQUID_DENSITY_FRAG, eval: LIQUID_EVAL_FRAG,
    source: LIQUID_SOURCE_FRAG, accel: LIQUID_ACCEL_FRAG, operator: LIQUID_OPERATOR_FRAG,
    update: LIQUID_UPDATE_FRAG, apply: LIQUID_APPLY_FRAG, commit: LIQUID_COMMIT_FRAG,
    advance: LIQUID_ADVANCE_FRAG,
  };

  // ── (a) liquid OFF invariance ──────────────────────────
  check('(a) solver off by default', liquidSolverActive(DEFAULT_CONFIG) === false);
  check('(a) flag off: built velocity fragment is the stock string byte-for-byte',
    buildVelocityFragment('', '', {}) === SIM_VEL_FRAG);

  // ── (b) rotation bookkeeping ───────────────────────────
  for (const cap of [1, 2, 3, 8]) {
    const plan = planLiquidStageRotation(cap);
    let ok = plan.iterations.length === cap
      && plan.finalQTarget === 0 && plan.finalAccelTarget === 1 && plan.applyTarget === 2
      && plan.sourceTarget === (cap > 0 ? plan.iterations[0].qTarget : 0);
    for (let k = 0; k < plan.iterations.length; k++) {
      const s = plan.iterations[k];
      const roles = [s.qTarget, s.accelTarget, s.operatorTarget].slice().sort().join(',');
      ok = ok && roles === '0,1,2' && s.updateTarget === s.accelTarget;
      if (k + 1 < plan.iterations.length) ok = ok && plan.iterations[k + 1].qTarget === s.updateTarget;
    }
    if (cap > 0) ok = ok && plan.iterations[cap - 1].updateTarget === plan.finalQTarget;
    check(`(b) rotation plan cap=${cap}: roles permute, update reuses accel, final q at pool 0`, ok,
      JSON.stringify(plan));
    check(`(b) rotation plan cap=${cap}: deterministic`, JSON.stringify(planLiquidStageRotation(cap)) === JSON.stringify(plan));
  }

  // ── (c) relative factor guard + twin derivation ────────
  const allFrags = Object.values(solverFrags).join('\n');
  check('(c) no absolute denominator guard remains (no 1e-12 / max(denom)',
    !allFrags.includes('0.000000000001') && !allFrags.includes('1e-12') && !allFrags.includes('max(denom'));
  check('(c) eval selects the factor on the relative guard uFactorEps',
    LIQUID_EVAL_FRAG.includes('denom > uFactorEps ? 1.0 / denom : 0.0'));
  const eps = liquidPaperFactorEpsilon(0.9875, 0.045);
  check('(c) twin guard is the relative form 1e-6 * (rho0/h)^2',
    Math.abs(eps - 1e-6 * (0.9875 / 0.045) ** 2) / eps < 1e-12, `eps=${eps}`);
  const derived = liquidSolverDerived(0.045);
  check('(c) CPU derivation matches the twin kernel coefficients (3D Poly6 / Spiky)',
    Math.abs(derived.poly6Coef - liquidPaperPoly6Coefficient(0.045)) / derived.poly6Coef < 1e-12
    && Math.abs(derived.spikyCoef - liquidPaperSpikyCoefficient(0.045)) / Math.abs(derived.spikyCoef) < 1e-12,
    JSON.stringify(derived));
  check('(c) CPU derivation: mass = (0.4h)^3, W(0) = coef * (h^2)^3',
    Math.abs(derived.mass - (0.4 * 0.045) ** 3) / derived.mass < 1e-12
    && Math.abs(derived.kernelWZero - derived.poly6Coef * (0.045 * 0.045) ** 3) / derived.kernelWZero < 1e-12);

  // ── (d) stage order ────────────────────────────────────
  check('(d) LIQUID_STAGE_ORDER is [divergence, density]',
    JSON.stringify(LIQUID_STAGE_ORDER) === '[1,0]', JSON.stringify(LIQUID_STAGE_ORDER));
  const runnerSrc = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
  check('(d) runner iterates LIQUID_STAGE_ORDER and the K1-form entry points are gone',
    runnerSrc.includes('for (const stage of LIQUID_STAGE_ORDER)')
    && !runnerSrc.includes('computeKappa') && !runnerSrc.includes('commitDivergenceState'));

  // ── (e) scene signature ────────────────────────────────
  const sceneSrc = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  check('(e) scene signature is liquid-state-v2, v1 gone',
    sceneSrc.includes('liquid-state-v2') && !sceneSrc.includes('liquid-state-v1'));

  // ── (f) sampler budget ─────────────────────────────────
  for (const [name, frag] of Object.entries(solverFrags)) {
    const samplers = (frag.match(/uniform sampler2D/g) || []).length;
    check(`(f) sampler budget: ${name} declares ${samplers} <= 4`, samplers <= 4);
  }

  // ── (g) packing semantics ──────────────────────────────
  check('(g) eval writes (factor, parked q_den, parked q_div, rho)',
    LIQUID_EVAL_FRAG.includes('vec4(factor, parked.y, parked.z, stateA.w)'));
  check('(g) source: divergence source is -max(rate, 0), density source is 1 - (rho/rho0 + dt*rate)',
    LIQUID_SOURCE_FRAG.includes('source = -max(rate, 0.0);')
    && LIQUID_SOURCE_FRAG.includes('source = 1.0 - (stateA.w / uRestDensity + uSubDt * rate);'));
  check('(g) source: warm start q0 = relaxation * parked when source < 0',
    LIQUID_SOURCE_FRAG.includes('? uRelaxation * parked : 0.0'));
  check('(g) update: unclamped residual, factor/dtScale, non-negative projection',
    LIQUID_UPDATE_FRAG.includes('float residuum = qState.y - aq * uDtScale;')
    && LIQUID_UPDATE_FRAG.includes('q = max(q - uRelaxation * residuum * (factor / uDtScale), 0.0);'));
  check('(g) commit feeds the stage\'s own parking channel',
    LIQUID_COMMIT_FRAG.includes('uMode == 0 ? q : stateB.y') && LIQUID_COMMIT_FRAG.includes('uMode == 1 ? q : stateB.z'));
  check('(g) apply is the single delta-v = dt * a(q_final) application with the speed clamp',
    LIQUID_APPLY_FRAG.includes('velIn.xyz + uSubDt * texture2D(uAccelTex, vUv).xyz')
    && LIQUID_APPLY_FRAG.includes('uMaxSpeed'));

  // ── (h) run() contract ─────────────────────────────────
  const passSrc = readFileSync(join(ROOT, 'components', 'gpgpuLiquidPass.ts'), 'utf8');
  const guardAt = passSrc.indexOf('if (!this.hasState) {');
  const bSeedAt = passSrc.indexOf('uInitKind.value = 1;');
  const aSeedAt = passSrc.indexOf('uInitKind.value = 0;');
  check('(h) run(): stateA seeded unconditionally, stateB only under the first-call guard',
    aSeedAt >= 0 && guardAt > aSeedAt && bSeedAt > guardAt,
    JSON.stringify({ aSeedAt, guardAt, bSeedAt }));
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
