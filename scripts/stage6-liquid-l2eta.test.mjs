// Limit plan stage 6, L2 — η-reach measurement of the
// paper-form DFSPH (GATE_STAGE6_L2_PREREG_V2 §2; record
// STAGE6_L2_ETA_RECORD).
//
// The re-registered characteristic yardstick measures
// each pressure stage by the number of Jacobi iterations
// until its residual (mean predicted relative density
// error) reaches a target η — the papers' reporting form
// ([BK17]; T3 eta-iterations) — instead of the density
// error at fixed iteration counts 2/4/8, a yardstick
// built for the broken K1 form (see the L2 test header
// and STAGE6_L2_REFORM_RECORD §5.5/§6: the production
// form's fixed-count error is not monotone in the count,
// by formulation, not by defect).
//
// The measurement mode (liquidPaper*Eta in
// lib/gpgpuLiquid.ts) is a variant of the production
// stage: identical iteration arithmetic, plus a residual
// evaluation after each update and an early stop at
// etaStop. These checks pin the variant's bookkeeping:
//
//  (a) Equivalence: with the early stop disabled
//      (etaStop < 0) and cap = N, the η mode reproduces
//      the fixed-N solver BIT-EXACTLY (positions and
//      velocities) — the measurement does not touch the
//      solver's math.
//  (b) Reach bookkeeping: for every substep record, the
//      residual trace has iterations+1 entries, each
//      level's reach is the trace's first crossing (or
//      −1 = stuck), reach is ordered by level, and the
//      performed iteration count equals the etaStop
//      crossing (or the cap when stuck).
//  (b2) Aggregation form: the residual is the reference
//      implementation's compression-side mean
//      (min(residuum, 0) in SPlisHSPlasH's
//      pressureSolveIteration), NOT a two-sided mean.
//      Pinned independently: at a fresh pool frame the
//      first density trace entry must equal the mean
//      over-density mean_i max(rho_i/rho0 - 1, 0)
//      computed from the exported density functions
//      (velocities are zero, the divergence stage is
//      inert, gravity is uniform so D-hat = 0, and the
//      warm-started field is zero, hence applied = 0).
//  (c) Early stop: a huge etaStop performs 0 iterations
//      and reports reach 0 at every level.
//  (d) Stuck bookkeeping: at an unreachable η the reach
//      is −1, the performed count is the cap, and the
//      summary's stuck rate / capped mean match a manual
//      recount.
//  (e) The summary function on synthetic records
//      (hand-computed means, incl. the all-stuck NaN
//      case of the reached-only mean).
//  (f) Determinism and purity, as in L1/L2.
//
// The full η measurement table (both scenes x both
// scales, 60 frames) and the 300-frame pool trajectories
// live in STAGE6_L2_ETA_RECORD — this file verifies the
// instrument, it does not re-run the measurement.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6l2eta-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (arr) => createHash('sha256').update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)).digest('hex');

await build({
  stdin: {
    contents: `
      export { resolveLiquid, liquidScenePool3D, liquidSceneDamBreak3D, liquidSceneFrame3D, liquidPaperInitialPressureState, liquidPaperDfsphStepFrame, liquidPaperDfsphStepFrameEta, liquidPaperSummarizeEta, liquidPaperBuildPairs3D, liquidPaperComputeDensity3D, LIQUID_PAPER_ETA_ITERATION_CAP, LIQUID_PAPER_ETA_LEVELS } from './lib/gpgpuLiquid.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    resolveLiquid, liquidScenePool3D, liquidSceneDamBreak3D, liquidSceneFrame3D,
    liquidPaperInitialPressureState, liquidPaperDfsphStepFrame, liquidPaperDfsphStepFrameEta,
    liquidPaperSummarizeEta, liquidPaperBuildPairs3D, liquidPaperComputeDensity3D,
    LIQUID_PAPER_ETA_ITERATION_CAP, LIQUID_PAPER_ETA_LEVELS, DEFAULT_CONFIG,
  } = m;
  const liquidFor = (iters) => resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidDensityIterations: iters, gpgpuLiquidDivergenceIterations: iters });
  const etaLevels = LIQUID_PAPER_ETA_LEVELS;

  const runFixed = (sceneFn, spacing, iters, frames) => {
    let frame = liquidSceneFrame3D(sceneFn(spacing));
    let state = liquidPaperInitialPressureState(frame.particleCount);
    for (let f = 0; f < frames; f += 1) {
      const r = liquidPaperDfsphStepFrame(frame, state, 1 / 60, liquidFor(iters));
      frame = { ...frame, positions: r.positions, velocities: r.velocities };
      state = r.pressureState;
    }
    return frame;
  };
  const runEta = (sceneFn, spacing, frames, options) => {
    let frame = liquidSceneFrame3D(sceneFn(spacing));
    let state = liquidPaperInitialPressureState(frame.particleCount);
    const records = [];
    for (let f = 0; f < frames; f += 1) {
      const r = liquidPaperDfsphStepFrameEta(frame, state, 1 / 60, liquidFor(2), options);
      frame = { ...frame, positions: r.positions, velocities: r.velocities };
      state = r.pressureState;
      records.push(...r.etaRecords);
    }
    return { frame, records };
  };

  // ── (a) equivalence with the fixed-N solver ────────
  for (const [sceneFn, spacing, n, frames, tag] of [
    [liquidScenePool3D, 0.018, 2, 3, 'pool/twin cap=2'],
    [liquidSceneDamBreak3D, 0.018, 4, 2, 'dam/twin cap=4'],
    [liquidScenePool3D, 4, 2, 1, 'pool/product cap=2'],
  ]) {
    const fixed = runFixed(sceneFn, spacing, n, frames);
    const eta = runEta(sceneFn, spacing, frames, { cap: n, etaStop: -1 });
    check(`(a) eta mode (stop disabled, cap=${n}) reproduces the fixed solver exactly: ${tag}`,
      sha256(eta.frame.positions) === sha256(fixed.positions)
      && sha256(eta.frame.velocities) === sha256(fixed.velocities));
    check(`(a) every stage ran the full cap: ${tag}`,
      eta.records.every((r) => r.densityIterations === n && r.divergenceIterations === n),
      JSON.stringify(eta.records.map((r) => [r.densityIterations, r.divergenceIterations])));
  }

  // ── (b) reach bookkeeping ───────────────────────────
  const probe = runEta(liquidScenePool3D, 0.018, 2, {});
  check('(b) one record per substep (2 frames x 9 substeps)',
    probe.records.length === 18, JSON.stringify({ records: probe.records.length }));
  const firstCrossing = (trace, eta) => {
    for (let k = 0; k < trace.length; k += 1) if (trace[k] <= eta) return k;
    return -1;
  };
  let bookkeepingOk = true;
  let detail = '';
  for (const [idx, r] of probe.records.entries()) {
    for (const [stage, trace, reach, iters] of [
      ['density', r.densityResiduals, r.densityReach, r.densityIterations],
      ['divergence', r.divergenceResiduals, r.divergenceReach, r.divergenceIterations],
    ]) {
      if (trace.length !== iters + 1) { bookkeepingOk = false; detail = `${idx}/${stage}: trace length ${trace.length} != iterations+1 ${iters + 1}`; }
      for (let l = 0; l < etaLevels.length; l += 1) {
        if (reach[l] !== firstCrossing(trace, etaLevels[l])) {
          bookkeepingOk = false; detail = `${idx}/${stage}: reach[${l}] ${reach[l]} != first crossing ${firstCrossing(trace, etaLevels[l])}`;
        }
      }
      if (reach[0] >= 0 && reach[1] >= 0 && reach[0] > reach[1]) {
        bookkeepingOk = false; detail = `${idx}/${stage}: reach not ordered by level (${reach[0]} > ${reach[1]})`;
      }
      // Performed iterations = the etaStop (smallest level) crossing, or the cap when stuck.
      const stopReach = firstCrossing(trace, Math.min(...etaLevels));
      const expectedIters = stopReach >= 0 ? stopReach : LIQUID_PAPER_ETA_ITERATION_CAP;
      if (iters !== expectedIters) {
        bookkeepingOk = false; detail = `${idx}/${stage}: iterations ${iters} != expected ${expectedIters}`;
      }
    }
  }
  check('(b) residual traces, reach values and performed counts are consistent', bookkeepingOk, detail);

  // ── (b2) compression-side aggregation, pinned ───────
  for (const spacing of [0.018, 4]) {
    const f = liquidSceneFrame3D(liquidScenePool3D(spacing));
    const rho = liquidPaperComputeDensity3D(
      liquidPaperBuildPairs3D(f.positions, f.particleCount, f.scene.supportRadius),
      f.particleCount, f.mass, f.scene.supportRadius, f.referenceGamma,
    );
    let overSum = 0;
    for (let i = 0; i < f.particleCount; i += 1) overSum += Math.max(rho[i] / f.restDensity - 1, 0);
    const expectedR0 = overSum / f.particleCount;
    const one = liquidPaperDfsphStepFrameEta(f, liquidPaperInitialPressureState(f.particleCount), 1 / 60, liquidFor(2), {});
    check(`(b2) first density residual is the compression-side mean (spacing ${spacing})`,
      Math.abs(one.etaRecords[0].densityResiduals[0] - expectedR0) < 1e-9,
      JSON.stringify({ got: one.etaRecords[0].densityResiduals[0], expected: expectedR0 }));
    check(`(b2) first divergence residual is 0 at a resting frame (spacing ${spacing})`,
      one.etaRecords[0].divergenceResiduals[0] === 0 && one.etaRecords[0].divergenceIterations === 0,
      JSON.stringify({ r0: one.etaRecords[0].divergenceResiduals[0], iters: one.etaRecords[0].divergenceIterations }));
  }

  // ── (c) early stop at a huge etaStop ────────────────
  // 0 iterations are performed; each level's reach is
  // then scored on the single-entry trace (0 when the
  // entry residual already meets the level, −1 when it
  // does not — the levels are scored independently of
  // the etaStop that halted the stage).
  const stopped = runEta(liquidScenePool3D, 0.018, 1, { etaStop: 1e9 });
  check('(c) huge etaStop: 0 iterations performed, reach scored on the entry residual',
    stopped.records.every((r) => r.densityIterations === 0 && r.divergenceIterations === 0
      && r.densityResiduals.length === 1 && r.divergenceResiduals.length === 1
      && r.densityReach.every((v, l) => v === (r.densityResiduals[0] <= etaLevels[l] ? 0 : -1))
      && r.divergenceReach.every((v, l) => v === (r.divergenceResiduals[0] <= etaLevels[l] ? 0 : -1))),
    JSON.stringify(stopped.records[0]));

  // ── (d) stuck bookkeeping at an unreachable eta ─────
  const stuckRun = runEta(liquidSceneDamBreak3D, 0.018, 1, { cap: 3, etaLevels: [1e-12], etaStop: 1e-12 });
  const stuckSummary = liquidPaperSummarizeEta(stuckRun.records, [1e-12], 3);
  let manualStuck = 0;
  for (const r of stuckRun.records) if (r.densityReach[0] < 0) manualStuck += 1;
  check('(d) stuck records ran the full cap and never crossed',
    stuckRun.records.every((r) => (r.densityReach[0] < 0)
      ? (r.densityIterations === 3 && r.densityResiduals.every((v) => v > 1e-12))
      : (r.densityIterations === r.densityReach[0])),
    JSON.stringify(stuckRun.records.map((r) => r.densityReach[0])));
  check('(d) summary stuck rate matches the manual recount',
    Math.abs(stuckSummary.densityStuckRate[0] - manualStuck / stuckRun.records.length) < 1e-12,
    JSON.stringify({ summary: stuckSummary.densityStuckRate[0], manual: manualStuck / stuckRun.records.length }));

  // ── (e) summary on synthetic records ────────────────
  const fake = (dReach, vReach, dIt = 0, vIt = 0) => ({
    densityReach: Float64Array.from(dReach), divergenceReach: Float64Array.from(vReach),
    densityIterations: dIt, divergenceIterations: vIt,
    densityResiduals: new Float64Array(0), divergenceResiduals: new Float64Array(0),
  });
  const synth = liquidPaperSummarizeEta(
    [fake([2, 5], [0, 1], 7, 3), fake([-1, 3], [4, -1], 9, 5), fake([4, -1], [2, 2], 8, 4)],
    [0.01, 0.001], 50,
  );
  check('(e) summary means (stuck counted at the cap) and stuck rates',
    Math.abs(synth.densityMeanReach[0] - (2 + 50 + 4) / 3) < 1e-12
    && Math.abs(synth.densityMeanReach[1] - (5 + 3 + 50) / 3) < 1e-12
    && Math.abs(synth.densityStuckRate[0] - 1 / 3) < 1e-12
    && Math.abs(synth.densityStuckRate[1] - 1 / 3) < 1e-12
    && Math.abs(synth.divergenceMeanReach[0] - (0 + 4 + 2) / 3) < 1e-12
    && Math.abs(synth.divergenceStuckRate[1] - 1 / 3) < 1e-12
    && Math.abs(synth.densityMeanIterations - 8) < 1e-12
    && Math.abs(synth.divergenceMeanIterations - 4) < 1e-12,
    JSON.stringify({
      dMean: Array.from(synth.densityMeanReach), dStuck: Array.from(synth.densityStuckRate),
      vMean: Array.from(synth.divergenceMeanReach), vStuck: Array.from(synth.divergenceStuckRate),
    }));
  check('(e) reached-only means exclude stuck substeps',
    Math.abs(synth.densityMeanReachReachedOnly[0] - 3) < 1e-12
    && Math.abs(synth.densityMeanReachReachedOnly[1] - 4) < 1e-12,
    JSON.stringify(Array.from(synth.densityMeanReachReachedOnly)));
  const allStuck = liquidPaperSummarizeEta([fake([-1, -1], [-1, -1])], [0.01, 0.001], 50);
  check('(e) all-stuck summary: reached-only mean is NaN, stuck rate 1, capped mean = cap',
    Number.isNaN(allStuck.densityMeanReachReachedOnly[0])
    && allStuck.densityStuckRate[0] === 1 && allStuck.densityMeanReach[0] === 50);

  // ── (f) determinism and purity ──────────────────────
  const detA = runEta(liquidScenePool3D, 0.018, 2, {});
  const detB = runEta(liquidScenePool3D, 0.018, 2, {});
  check('(f) determinism: identical eta runs give identical records and positions',
    sha256(detA.frame.positions) === sha256(detB.frame.positions)
    && detA.records.every((r, i) => r.densityResiduals.every((v, k) => v === detB.records[i].densityResiduals[k])
      && r.divergenceResiduals.every((v, k) => v === detB.records[i].divergenceResiduals[k])));
  const f0 = liquidSceneFrame3D(liquidScenePool3D(0.018));
  const s0 = liquidPaperInitialPressureState(f0.particleCount);
  const posCopy = Float64Array.from(f0.positions);
  const velCopy = Float64Array.from(f0.velocities);
  liquidPaperDfsphStepFrameEta(f0, s0, 1 / 60, liquidFor(2), {});
  check('(f) purity: eta step does not mutate its inputs (frame or pressure state)',
    f0.positions.every((v, i) => v === posCopy[i]) && f0.velocities.every((v, i) => v === velCopy[i])
    && s0.density.every((v) => v === 0) && s0.divergence.every((v) => v === 0));
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
