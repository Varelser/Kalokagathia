// Stage 6 L2 — CFL substep estimation (FPS round 2).
//
// The gate's re-judgement left one failure: the FPS
// relative guard (liquid worseP99 +479% / +386% against a
// +25% line). The fixed substep derivation runs 9 substeps
// at the gate scenes regardless of how slowly the fluid
// moves; the CFL estimation (Bender & Koschier's velocity
// term, B-2 prototype form) may REDUCE the count below
// the fixed plan when the measured maximum speed allows
// it — and can never raise it above, so a fast frame runs
// the fixed plan exactly. Design and honest reach
// estimate: STAGE6_L2_CFL_RECORD.md.
//
// No GPU is available to this test; it pins:
//  (a) resolution — the CFL keys default to off / 0.4 and
//      the number clamps to its verified neighbourhood;
//  (b) the pure plan — ceiling semantics (never above
//      the fixed plan, identical to it whenever the CFL
//      demand meets the fixed count), the defensive
//      resolutions of unmeasurable speeds, monotonicity;
//  (c) the controller — immediate increase, one-step
//      decreases gated by the relax margin over the cool
//      window, reset;
//  (d) the wiring — the runner measures the entry speed
//      only while the CFL keys stand, before the substep
//      loop, and the pass's reduction + readback stand;
//  (e) the static ledger — 335 at the fixed plan, 336
//      with the CFL reduction pass at the same plan, 136
//      at one substep (control: 108).
//
// Floor round (stage 6, CFL floor): the registered floor
// gpgpuLiquidCflMinSubsteps (default 1 = the behaviour
// above, verbatim) bounds the reduction from below. The
// gate's scene-B physics failed at one substep (tail KE
// 0.539, surface 0.785), so floors 2 and 3 are re-measured;
// this test additionally pins (a2) the floor's resolution,
// (b2) the pure plan's floor semantics (never above the
// fixed plan, ignored while the estimation is off),
// (c2) the controller's floor (the count never passes
// below it; the descent toward it still obeys the
// hysteresis), (d2) the wiring of the floor into the
// controller call, (e2) the ledger at 2 and 3 substeps
// (161 / 186 passes).
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6lcfl-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

await build({
  stdin: {
    contents: `
      export {
        resolveLiquid, planLiquidSubsteps, planLiquidSubstepsCfl, liquidCflStepDt,
        clampLiquidCflNumber, clampLiquidCflMinSubsteps, LiquidCflSubstepController,
        LIQUID_CFL_NUMBER_DEFAULT, LIQUID_CFL_MIN_SUBSTEPS_DEFAULT,
        LIQUID_CFL_RELAX_MARGIN, LIQUID_CFL_COOL_FRAMES,
        LIQUID_SPACING_PER_SUPPORT,
      } from './lib/gpgpuLiquid.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { liquidSolverDerived } from './components/gpgpuLiquidPass.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    resolveLiquid, planLiquidSubsteps, planLiquidSubstepsCfl, liquidCflStepDt,
    clampLiquidCflNumber, clampLiquidCflMinSubsteps, LiquidCflSubstepController,
    LIQUID_CFL_NUMBER_DEFAULT, LIQUID_CFL_MIN_SUBSTEPS_DEFAULT,
    LIQUID_CFL_RELAX_MARGIN, LIQUID_CFL_COOL_FRAMES,
    LIQUID_SPACING_PER_SUPPORT,
  } = m;
  const { DEFAULT_CONFIG } = m;
  const { liquidSolverDerived } = m;

  const gateLiquid = (over = {}) => resolveLiquid({
    ...DEFAULT_CONFIG, gpgpuLiquidEnabled: true, gpgpuLiquidCflEnabled: true, ...over,
  });
  const DT = 1 / 60;
  const SPACING = LIQUID_SPACING_PER_SUPPORT * 10; // h = 10 at the gate scenes

  // ── (a) resolution ──────────────────────────────────
  const rest = resolveLiquid(DEFAULT_CONFIG);
  check('(a) the CFL estimation is off at the key defaults', rest.cflEnabled === false);
  check('(a) the CFL number defaults to Bender & Koschier 0.4',
    rest.cflNumber === 0.4 && LIQUID_CFL_NUMBER_DEFAULT === 0.4, `got ${rest.cflNumber}`);
  check('(a) the config defaults carry the keys at rest',
    DEFAULT_CONFIG.gpgpuLiquidCflEnabled === false && DEFAULT_CONFIG.gpgpuLiquidCflNumber === 0.4);
  check('(a) the number clamps to [0.05, 1] and non-finite falls to 0.4',
    clampLiquidCflNumber(0) === 0.05 && clampLiquidCflNumber(5) === 1
    && clampLiquidCflNumber(Number.NaN) === 0.4 && clampLiquidCflNumber(0.4) === 0.4);
  check('(a) the solver spacing derivation is the CFL length source (0.4·h; mass = spacing³ = 64 at h=10)',
    LIQUID_SPACING_PER_SUPPORT === 0.4 && SPACING === 4 && liquidSolverDerived(10).mass === 64);

  // ── (a2) floor resolution ───────────────────────────
  // Re-pinned at the liquid integration (2026-11-29, product decision
  // 案B): the product ships the key default at 3 — the value the
  // stage-6 gate passed with — while the library fallback constant
  // stays 1 (the isolated tree's default).
  check('(a2) the CFL floor key default is 3 in the product (library fallback stays 1)',
    rest.cflMinSubsteps === 3 && LIQUID_CFL_MIN_SUBSTEPS_DEFAULT === 1
    && DEFAULT_CONFIG.gpgpuLiquidCflMinSubsteps === 3, `got ${rest.cflMinSubsteps}`);
  check('(a2) the floor clamps to [1, 16], rounds, and non-finite falls to 1',
    clampLiquidCflMinSubsteps(0) === 1 && clampLiquidCflMinSubsteps(99) === 16
    && clampLiquidCflMinSubsteps(2.6) === 3 && clampLiquidCflMinSubsteps(Number.NaN) === 1
    && clampLiquidCflMinSubsteps(3) === 3);
  check('(a2) the floor resolves from the key',
    gateLiquid({ gpgpuLiquidCflMinSubsteps: 3 }).cflMinSubsteps === 3
    && gateLiquid({ gpgpuLiquidCflMinSubsteps: 0 }).cflMinSubsteps === 1);

  // ── (b) the pure plan ───────────────────────────────
  const fixed = planLiquidSubsteps(DT, gateLiquid());
  check('(b) the gate fixed plan is 9 substeps', fixed.count === 9, `count=${fixed.count}`);
  const offPlan = planLiquidSubstepsCfl(DT, resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidEnabled: true }), 1, SPACING);
  check('(b) with the CFL keys off the plan is the fixed plan verbatim',
    offPlan.count === fixed.count && offPlan.subDt === fixed.subDt && offPlan.cflApplied === false);
  const slow = planLiquidSubstepsCfl(DT, gateLiquid(), 10, SPACING);
  // Re-pinned at the liquid integration (product floor default 3):
  // the requirement at vMax 10 is still 1, but the shipped floor
  // holds the plan at 3 substeps spanning the frame.
  check('(b) at the solver-clamped speed scale (vMax 10) the requirement is one substep, held at the floor',
    slow.dtCfl === 0.16 && slow.required === 1 && slow.count === 3 && slow.cflApplied === true,
    `dtCfl=${slow.dtCfl} req=${slow.required} count=${slow.count}`);
  check('(b) the floored plan spans the whole frame', slow.subDt === DT / 3);
  const mid = planLiquidSubstepsCfl(DT, gateLiquid(), 200, SPACING);
  check('(b) a mid speed demands its own count (vMax 200 → 3)',
    mid.required === 3 && mid.count === 3 && mid.cflApplied === true, `req=${mid.required}`);
  const fast = planLiquidSubstepsCfl(DT, gateLiquid(), 1000, SPACING);
  check('(b) a fast flow demands more than the fixed plan and gets the fixed plan exactly',
    fast.required > fixed.count && fast.count === fixed.count && fast.cflApplied === false
    && fast.subDt === fixed.subDt, `req=${fast.required} count=${fast.count}`);
  const still = planLiquidSubstepsCfl(DT, gateLiquid(), 0, SPACING);
  check('(b) a measured standstill relaxes to the floor (3 in the product)',
    still.dtCfl === Number.POSITIVE_INFINITY && still.count === 3 && still.cflApplied === true);
  const blind = planLiquidSubstepsCfl(DT, gateLiquid(), Number.POSITIVE_INFINITY, SPACING);
  const nan = planLiquidSubstepsCfl(DT, gateLiquid(), Number.NaN, SPACING);
  check('(b) an unmeasurable speed degrades to the fixed plan, never below it',
    blind.dtCfl === 0 && blind.count === fixed.count && blind.cflApplied === false
    && nan.count === fixed.count && nan.cflApplied === false);
  let monotone = true;
  let last = 0;
  for (const v of [0, 1, 5, 10, 30, 60, 90, 120, 200, 400, 800, 2000]) {
    const c = planLiquidSubstepsCfl(DT, gateLiquid(), v, SPACING).count;
    if (c < last || c > fixed.count) monotone = false;
    last = c;
  }
  check('(b) the count is monotone in the speed and never exceeds the fixed plan', monotone);
  check('(b) the step bound itself: 0.4·spacing/v, standstill ∞, unmeasurable 0',
    liquidCflStepDt(0.4, 4, 10) === 0.16
    && liquidCflStepDt(0.4, 4, 0) === Number.POSITIVE_INFINITY
    && liquidCflStepDt(0.4, 4, Number.NaN) === 0);

  // ── (b2) the pure plan under a floor ────────────────
  const floor1 = planLiquidSubstepsCfl(DT, gateLiquid({ gpgpuLiquidCflMinSubsteps: 1 }), 10, SPACING);
  // Re-pinned at the liquid integration: `slow` above now runs under
  // the product floor default (3), so the floor-1 plan is compared
  // against the pre-floor expectation itself (1 substep, whole frame).
  check('(b2) floor 1 reproduces the pre-floor plan exactly',
    floor1.count === 1 && floor1.subDt === DT && floor1.cflApplied === true);
  const floor3 = planLiquidSubstepsCfl(DT, gateLiquid({ gpgpuLiquidCflMinSubsteps: 3 }), 10, SPACING);
  check('(b2) floor 3 holds the slow-flow plan at 3 substeps spanning the frame',
    floor3.count === 3 && floor3.subDt === DT / 3 && floor3.cflApplied === true,
    `count=${floor3.count}`);
  const floor3mid = planLiquidSubstepsCfl(DT, gateLiquid({ gpgpuLiquidCflMinSubsteps: 3 }), 200, SPACING);
  check('(b2) a demand above the floor is untouched by it (vMax 200 → 3 either way)',
    floor3mid.count === 3 && floor3mid.required === 3);
  const floorHuge = planLiquidSubstepsCfl(DT, gateLiquid({ gpgpuLiquidCflMinSubsteps: 16 }), 10, SPACING);
  check('(b2) a floor above the fixed plan is clamped to it (the ceiling stands)',
    floorHuge.count === fixed.count && floorHuge.cflApplied === false, `count=${floorHuge.count}`);
  const floorOff = planLiquidSubstepsCfl(DT,
    resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidEnabled: true, gpgpuLiquidCflMinSubsteps: 3 }), 10, SPACING);
  check('(b2) with the estimation off the floor is ignored (the fixed plan verbatim)',
    floorOff.count === fixed.count && floorOff.cflApplied === false);
  const floorBlind = planLiquidSubstepsCfl(DT, gateLiquid({ gpgpuLiquidCflMinSubsteps: 3 }), Number.NaN, SPACING);
  check('(b2) an unmeasurable speed still degrades to the fixed plan under a floor',
    floorBlind.count === fixed.count && floorBlind.cflApplied === false);
  let monotoneFloor = true;
  let lastFloor = 0;
  for (const v of [0, 1, 5, 10, 30, 60, 90, 120, 200, 400, 800, 2000]) {
    const c = planLiquidSubstepsCfl(DT, gateLiquid({ gpgpuLiquidCflMinSubsteps: 2 }), v, SPACING).count;
    if (c < lastFloor || c < 2 || c > fixed.count) monotoneFloor = false;
    lastFloor = c;
  }
  check('(b2) under floor 2 the count is monotone and stays within [2, the fixed plan]', monotoneFloor);

  // ── (c) the controller ──────────────────────────────
  check('(c) the hysteresis constants are the prototype minimum configuration',
    LIQUID_CFL_RELAX_MARGIN === 1.25 && LIQUID_CFL_COOL_FRAMES === 8);
  const ctl = new LiquidCflSubstepController();
  check('(c) the first observation adopts the requirement at once',
    ctl.observe(DT, 0.0016, 11, 9) === 9);
  const dtCflSlow = 0.16;
  let stepped = ctl.current;
  for (let i = 0; i < LIQUID_CFL_COOL_FRAMES - 1; i++) ctl.observe(DT, dtCflSlow, 1, 9);
  check('(c) no step down before the cool window completes', ctl.current === stepped, `cur=${ctl.current}`);
  ctl.observe(DT, dtCflSlow, 1, 9);
  check('(c) exactly one step down when the window completes', ctl.current === stepped - 1, `cur=${ctl.current}`);
  check('(c) an increase applies immediately, mid-cool-down',
    ctl.observe(DT, 0.0016, 11, 9) === 9);
  const gated = new LiquidCflSubstepController();
  gated.observe(DT, DT / 1.1, 2, 9); // adopts 2
  for (let i = 0; i < 30; i++) gated.observe(DT, DT / 1.1, 1, 9);
  check('(c) a step down the margin cannot bless never applies (floor 2 > 1)',
    gated.current === 2, `cur=${gated.current}`);
  gated.reset();
  check('(c) reset clears the history', gated.current === null);

  // ── (c2) the controller under a floor ───────────────
  const fctl = new LiquidCflSubstepController();
  check('(c2) the first observation adopts the floored requirement at once',
    fctl.observe(DT, dtCflSlow, 1, 9, 3) === 3);
  const dctl = new LiquidCflSubstepController();
  dctl.observe(DT, 0.0016, 11, 9, 3); // adopts the ceiling 9
  let dMin = Infinity;
  for (let i = 0; i < 200; i++) dMin = Math.min(dMin, dctl.observe(DT, dtCflSlow, 1, 9, 3));
  check('(c2) a long comfortable descent settles exactly on the floor, never below',
    dctl.current === 3 && dMin === 3, `cur=${dctl.current} min=${dMin}`);
  const oneStep = new LiquidCflSubstepController();
  oneStep.observe(DT, 0.0016, 11, 9, 3);
  for (let i = 0; i < LIQUID_CFL_COOL_FRAMES; i++) oneStep.observe(DT, dtCflSlow, 1, 9, 3);
  check('(c2) the descent toward the floor still moves one step per cool window',
    oneStep.current === 8, `cur=${oneStep.current}`);
  const blocked = new LiquidCflSubstepController();
  blocked.observe(DT, DT / 2.1, 3, 9, 2); // adopts 3; comfort for one step down is 3
  for (let i = 0; i < 30; i++) blocked.observe(DT, DT / 2.1, 1, 9, 2);
  check('(c2) the floor does not bypass the comfort gate (descent to floor 2 withheld)',
    blocked.current === 3, `cur=${blocked.current}`);
  const raiser = new LiquidCflSubstepController();
  raiser.observe(DT, dtCflSlow, 1, 9, 1); // adopts 1
  check('(c2) raising the floor mid-run applies immediately, like any increase',
    raiser.observe(DT, dtCflSlow, 1, 9, 3) === 3);
  const over = new LiquidCflSubstepController();
  check('(c2) a floor above the ceiling is clamped to the ceiling',
    over.observe(DT, dtCflSlow, 1, 9, 16) === 9);
  const seqA = new LiquidCflSubstepController();
  const seqB = new LiquidCflSubstepController();
  let identical = true;
  const feed = [[0.0016, 11], [dtCflSlow, 1], [dtCflSlow, 1], [0.01, 5], [dtCflSlow, 1], [0.0016, 11]];
  for (let r = 0; r < 6; r++) {
    for (const [dc, rq] of feed) {
      if (seqA.observe(DT, dc, rq, 9) !== seqB.observe(DT, dc, rq, 9, 1)) identical = false;
    }
  }
  check('(c2) an explicit floor of 1 is the default behaviour verbatim', identical);

  // ── (d) the wiring ──────────────────────────────────
  const passes = read('components/gpgpuSimulationPasses.ts');
  const pass = read('components/gpgpuLiquidPass.ts');
  const stepStart = passes.indexOf('function runLiquidSolveStep(args: {');
  const step = passes.slice(stepStart, passes.indexOf('export const SDF_SHAPE_IDS'));
  const loopStart = step.indexOf('for (let s = 0; s < plan.count && supply; s++) {');
  check('(d) the runner measures the entry speed only while the CFL keys stand',
    step.includes('if (liquid.cflEnabled && plan.subDt > 0)')
    && step.includes('liquidPass.measureMaxSpeed(gl, velOut.texture)'));
  check('(d) the measurement and the controller feed precede the substep loop',
    step.indexOf('measureMaxSpeed') > 0 && step.indexOf('measureMaxSpeed') < loopStart
    && step.indexOf('cflController.observe') < loopStart);
  check('(d) the plan is replaced only below the fixed count',
    step.includes('if (count !== plan.count)'));
  check('(d) the pass holds the reduction, the readback and the controller',
    pass.includes('LIQUID_MAXSPEED_FRAG') && pass.includes('readRenderTargetPixels')
    && pass.includes('readonly cflController = new LiquidCflSubstepController()'));
  check('(d) a fresh seed resets the CFL history',
    pass.includes('this.cflController.reset();'));
  check('(d2) the runner feeds the resolved floor into the controller call',
    step.includes('cflController.observe(dt, pure.dtCfl, pure.required, plan.count, liquid.cflMinSubsteps)'));

  // ── (e) the static ledger ───────────────────────────
  const sortBuild = 106, seed = 2, frameRenders = 2, bodyPer = 25;
  const ledger = (n, cfl) => sortBuild + seed + bodyPer * n + frameRenders + (cfl ? 1 : 0);
  check('(e) the fixed plan stands at 335 passes (the FPS record ledger)',
    ledger(9, false) === 335, `got ${ledger(9, false)}`);
  check('(e) the CFL measurement adds exactly one pass at the same plan',
    ledger(9, true) === 336, `got ${ledger(9, true)}`);
  check('(e) one substep under CFL lands at 136 passes (control: 108)',
    ledger(1, true) === 136 && sortBuild + frameRenders === 108, `got ${ledger(1, true)}`);
  check('(e2) the floor landings: 2 substeps at 161 passes, 3 at 186 (control: 108)',
    ledger(2, true) === 161 && ledger(3, true) === 186,
    `got ${ledger(2, true)}/${ledger(3, true)}`);

  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAIL`);
  process.exitCode = failures === 0 ? 0 : 1;
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
