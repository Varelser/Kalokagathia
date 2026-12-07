// Limit plan stage 6, L2 — DFSPH paper form, 3D (STAGE6_L2
// diagnosis / gate follow-up; record STAGE6_L2_REFORM_RECORD).
//
// The paper-form solver in lib/gpgpuLiquid.ts (liquidPaper*)
// implements the dimensionally consistent DFSPH of
// Bender & Koschier (SCA 2015 / TVCG 2017): 3D Poly6 +
// Spiky, mass = spacing^3, the alpha factor with the
// volume-squared first denominator term, the p/rho^2
// Jacobi iteration of the papers' Algorithms 2/3 as the
// authors' own code (SPlisHSPlasH) runs it, warm-started
// pressure, divergence -> gravity -> density stage order.
// It exists because the K1 twin's alpha is inconsistent
// under a change of length scale (STAGE6_L2_DIAGNOSIS:
// ~2900x growth at the product scale, velocity blow-up
// reproduced on CPU and on the real GPU).
//
// The scenes are spacing-unit grids, so the SAME scene
// definition runs at the twin scale (spacing 0.018,
// h 0.045) and at the product scale (spacing 4, h 10).
// Checks, per the L2 assignment's verification lines:
//
//  (a) Scene shape: particle counts and the median-rule
//      rest-density calibration (scale-free, so both
//      scales calibrate to the same rho0).
//  (a2) Similarity: the dimensionless INITIAL state is
//      scale-invariant — the frame-0 density error of the
//      spacing-unit scene agrees across scales.
//  (a3) Froude similarity of the FORMULATION: the pool at
//      λ = 4/0.018 with Δt and the substep cap scaled by
//      √λ (gravity unchanged) must reproduce the twin's
//      dimensionless density error while no particle
//      reaches the speed clamp at either scale. (The
//      PRODUCTION pair is not a similarity pair: Δt,
//      gravity and the clamp are absolute there by design.
//      From frame 3 of this probe the scaled run's fastest
//      particles reach the absolute clamp and the
//      agreement degrades to ~1e-4 — the clamp is the
//      designed similarity breaker. See the record.)
//  (b) Substeps: dt=1/60 -> 9 (the shared L0 derivation).
//  (c) The verification lines, both scenes x both scales,
//      as revised by GATE_STAGE6_L2_PREREG V5 (effective
//      2026-12-07; confirmation
//      judgment-stage6-liquid-l2-v5-confirmation-20261207.md).
//      The thresholds are unchanged (eta = 0.15, the twin
//      band 0.04..0.25); V5 changes only what is measured:
//      - the monotonic decrease over iterations 2/4/8 is
//        NO LONGER a pass/fail line. Monotonic decrease is
//        a tendency of the K1 form (2D, weak gain), not a
//        property of the 3D paper form — the reference
//        twin itself reverses at every frame in both
//        iteration forms. In its place the papers'
//        reporting form is printed as a REPORT (not a
//        check): per pair, the density-error trajectory
//        and the reached-iteration count for eta = 0.15
//        (the smallest of 2/4/8 whose window-mean error
//        is <= eta; "not reached" when no count reaches;
//        "undefined" when a smaller count reaches but a
//        larger one leaves it — the non-monotone case,
//        REFORM section 5.5).
//      - the iteration-8 line is read on the SETTLED
//        interval, the latter half of the measurement
//        window (frames 31-60 of a 60-frame window,
//        151-300 of a 300-frame window): the settled mean
//        must be <= 0.15. The pool at the product scale is
//        measured over 300 frames so that its settled
//        state is actually observed (at frame 60 its
//        error is still rising); the other pairs keep the
//        60-frame window.
//      - the dam break at the product scale is OUT OF
//        SCOPE for the (c) claim (unmeasurable: the scene
//        does not measure the claim — its error is
//        dominated by the velocity clamp, not by the
//        density iteration). The pair is neither passed
//        nor silently dropped: the grounds are printed
//        with its report (V5 section 2.4).
//      - at the twin scale the iteration-8 window means
//        should also stay in the neighbourhood of the
//        K1-form twin's tendency (iteration 8 ~= 0.10-0.12;
//        checked as the loose band 0.04..0.25, not a pin)
//        — unchanged from the original assignment.
//      - ADDITIONAL LINE (dam/twin only), coexisting with
//        the V5 line above: the dam break at the twin
//        scale is also measured over a 300-frame window
//        under GATE_STAGE6_L2_DAMTWIN_LONGWINDOW_PREREG
//        (effective 2026-12-07; gate confirmation
//        judgment-stage6-l2-damtwin-longwindow-
//        prereg-approval-20261207.md). The settled
//        interval is the SAME fractional rule applied to
//        the longer window (frames 151-300), and the
//        iteration-8 settled mean is read against the
//        same eta = 0.15. The two lines answer two
//        different questions (the latter-half statistic
//        of a 60-frame window vs the post-settling level
//        read on a long window) and their readings stand
//        SIDE BY SIDE: a pass on this line does not
//        overwrite the V5 line's dam/twin miss. The
//        reporting form is printed for this line too,
//        with the reached-iteration count read on the
//        settled mean (the gate's fixed interpretation
//        of V5 section 2.2). The (d) saturation line has
//        NO pass/fail reading on this long window: the
//        saturation over the full 300 frames is printed
//        as a reference record, and the long runs'
//        stability is confirmed as a premise only (a
//        long-window (d) reading would first need the
//        statistic form re-fixed, V5 section 2.5).
//        Premise for the whole line: each iteration's
//        first 60 frames of the 300-frame run must be
//        frame-identical to the pair's 60-frame run
//        (max diff 0.0); if the premise fails, no
//        reading is issued on this line (the
//        registration returns the measurement to triage
//        instead of absorbing it by moving a line or a
//        boundary).
//  (d) Every frame of every run is stable (finite, no
//      explosion, no escapes) — unchanged. The speed-clamp
//      saturation line is read on the settled interval of
//      the current 60-frame window (max over frames
//      31-60; the line is 0, unchanged): the claim is
//      about settled operation, and the all-frame maximum
//      only picks up the initial-configuration transient.
//      (The 300-frame pool/product run's rare 4-particle
//      blips in frames 151-300 are printed as a report; if
//      the (d) window is ever extended, the statistic
//      form must be re-fixed first — V5 section 2.5.)
//  (e) Determinism and purity, as in L1.
//
// NOTE (V5): under these corrected readings the file
// still reports two true misses, and they are measured
// facts, not line defects: dam/twin iteration 8 settles
// at 0.151163 (eta + 0.0012 — its error is still decaying
// at frame 60, so the latter-half statistic reads a
// decaying tail; the boundary is NOT moved to fit the
// result), and pool/product iteration 8 settles at
// 0.305320 over frames 151-300 (the product solver's
// density-error floor in the pool scene: ~0.26-0.31
// post-settling, rising with the iteration count).
// See STAGE6_L2_SETTLED_MEASUREMENT_20261206.md for the
// full measured table and STAGE6_L2_REFORM_RECORD.md
// for the mechanism analysis.
//
// NOTE (long-window line): on the additional line above,
// the dam/twin iteration-8 settled mean over frames
// 151-300 is 0.090629 — a pass at ~60% of eta, recorded
// in STAGE6_L2_DAMTWIN_LONGWINDOW_MEASUREMENT_20261207.md.
// That pass stands next to the V5 line's dam/twin miss
// above; neither replaces the other.
//
// The (c) yardstick — density error at FIXED iteration
// counts 2/4/8 — is this project's own (the counts are
// the L0 key design's solver-iteration parameter). The
// papers' reporting form is different: a target average
// density error eta (0.01%..0.1%) is set first and the
// average iteration count needed to reach it is
// reported. Since V5 both readings
// are in this file: the fixed-count settled reading is
// the pass/fail line, and the papers' eta form is the
// printed report.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.s6l2-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (arr) => createHash('sha256').update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)).digest('hex');

await build({
  stdin: {
    contents: `
      export { resolveLiquid, liquidScenePool3D, liquidSceneDamBreak3D, liquidSceneFrame3D, liquidPaperInitialPressureState, liquidPaperDfsphStepFrame, liquidMeasureFrame3D } from './lib/gpgpuLiquid.ts';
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
    liquidPaperInitialPressureState, liquidPaperDfsphStepFrame, liquidMeasureFrame3D, DEFAULT_CONFIG,
  } = m;
  const liquidFor = (iters) => resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidDensityIterations: iters, gpgpuLiquidDivergenceIterations: iters });

  const runSim = (sceneFn, spacing, iters, frames = 60, dt = 1 / 60) => {
    const frame0 = liquidSceneFrame3D(sceneFn(spacing));
    let frame = frame0;
    let state = liquidPaperInitialPressureState(frame.particleCount);
    const liquid = liquidFor(iters);
    let sum = 0;
    let stable = true;
    let escaped = 0;
    let saturated = 0;
    let substeps = 0;
    const errSeries = [];
    const satSeries = [];
    for (let i = 0; i < frames; i += 1) {
      const r = liquidPaperDfsphStepFrame(frame, state, dt, liquid);
      frame = { ...frame, positions: r.positions, velocities: r.velocities };
      state = r.pressureState;
      sum += r.metrics.densityErrMean;
      errSeries.push(r.metrics.densityErrMean);
      satSeries.push(r.metrics.saturatedParticles);
      stable = stable && r.metrics.stable;
      escaped = Math.max(escaped, r.metrics.escapedParticles);
      saturated = Math.max(saturated, r.metrics.saturatedParticles);
      substeps = r.substeps;
    }
    return {
      mean: sum / frames, stable, escaped, saturated, substeps,
      errSeries, satSeries, frames,
      restDensity: frame0.restDensity, particleCount: frame0.particleCount,
      finalHash: sha256(frame.positions),
    };
  };
  // Frame ranges below are 1-based and inclusive, as in
  // the records; the series arrays are 0-based.
  const meanOf = (series, from, to) => {
    let s = 0;
    for (let i = from - 1; i < to; i += 1) s += series[i];
    return s / (to - from + 1);
  };
  const maxOf = (series, from, to) => {
    let mx = 0;
    for (let i = from - 1; i < to; i += 1) mx = Math.max(mx, series[i]);
    return mx;
  };

  // ── (a) scene shape + calibration ──────────────────────
  const poolTwin = liquidSceneFrame3D(liquidScenePool3D(0.018));
  const poolProd = liquidSceneFrame3D(liquidScenePool3D(4));
  const damTwin = liquidSceneFrame3D(liquidSceneDamBreak3D(0.018));
  const damProd = liquidSceneFrame3D(liquidSceneDamBreak3D(4));
  check('(a) particle counts (pool 2880, dam 1440, both scales)',
    poolTwin.particleCount === 2880 && poolProd.particleCount === 2880
    && damTwin.particleCount === 1440 && damProd.particleCount === 1440,
    JSON.stringify({ pool: poolTwin.particleCount, dam: damTwin.particleCount }));
  check('(a) rest-density calibration is scale-free (pool ~0.9875, dam ~0.9796)',
    Math.abs(poolTwin.restDensity - 0.9875) < 0.005 && Math.abs(poolProd.restDensity - 0.9875) < 0.005
    && Math.abs(damTwin.restDensity - 0.9796) < 0.005 && Math.abs(damProd.restDensity - 0.9796) < 0.005,
    JSON.stringify({ pool: poolTwin.restDensity, dam: damTwin.restDensity }));

  // ── (a2) similarity of the initial state ───────────────
  const err0 = (f) => liquidMeasureFrame3D(f).densityErrMean;
  check('(a2) similarity: frame-0 density error agrees across scales (dimensionless initial state)',
    Math.abs(err0(poolTwin) - err0(poolProd)) < 0.001 && Math.abs(err0(damTwin) - err0(damProd)) < 0.001,
    JSON.stringify({ poolTwin: err0(poolTwin), poolProd: err0(poolProd), damTwin: err0(damTwin), damProd: err0(damProd) }));

  // ── (a3) Froude similarity of the formulation ──────────
  const froudeRun = (spacing, frameDt, substepMaxDt, frames) => {
    let frame = liquidSceneFrame3D(liquidScenePool3D(spacing));
    let state = liquidPaperInitialPressureState(frame.particleCount);
    const liquid = resolveLiquid({
      ...DEFAULT_CONFIG,
      gpgpuLiquidDensityIterations: 8, gpgpuLiquidDivergenceIterations: 8,
      gpgpuLiquidSubstepMaxDt: substepMaxDt,
    });
    const errs = [];
    for (let f = 0; f < frames; f += 1) {
      const r = liquidPaperDfsphStepFrame(frame, state, frameDt, liquid);
      frame = { ...frame, positions: r.positions, velocities: r.velocities };
      state = r.pressureState;
      errs.push(r.metrics.densityErrMean);
    }
    return errs;
  };
  const SQRT_LAMBDA = Math.sqrt(4 / 0.018);
  const frA = froudeRun(0.018, 1 / 60, 0.002, 2);
  const frB = froudeRun(4, SQRT_LAMBDA / 60, 0.002 * SQRT_LAMBDA, 2);
  const frDiff = Math.max(Math.abs(frA[0] - frB[0]), Math.abs(frA[1] - frB[1]));
  check('(a3) Froude similarity: dimensionless density error agrees across the scaled pair (pre-clamp frames)',
    frDiff < 1e-4, JSON.stringify({ twin: frA, froudeProd: frB, maxDiff: frDiff }));

  // ── (b) substeps ───────────────────────────────────────
  const oneFrame = liquidPaperDfsphStepFrame(poolTwin, liquidPaperInitialPressureState(poolTwin.particleCount), 1 / 60, liquidFor(2));
  check('(b) substeps dt=1/60 -> 9 (shared L0 derivation)', oneFrame.substeps === 9, JSON.stringify({ substeps: oneFrame.substeps }));

  // ── (c)+(d) the verification lines (V5 readings) ───────
  // The settled interval is the latter half of the pair's
  // measurement window (V5 section 2.1). The pool at the
  // product scale is measured over 300 frames so that its
  // settled state is observed; the (d) saturation reading
  // stays on the current 60-frame window for every pair
  // (settled max over frames 31-60, V5 section 2.5).
  const ETA = 0.15;
  const ITER_COUNTS = [2, 4, 8];
  const matrix = [
    ['pool', liquidScenePool3D, 0.018, 'twin', 60],
    ['pool', liquidScenePool3D, 4, 'product', 300],
    ['dam', liquidSceneDamBreak3D, 0.018, 'twin', 60],
    ['dam', liquidSceneDamBreak3D, 4, 'product', 60],
  ];
  const trajectoryOf = (series, frames) => {
    const points = frames === 300 ? [1, 50, 100, 150, 200, 250, 300] : [1, 10, 20, 30, 40, 50, 60];
    return points.map((f) => `f${f}=${series[f - 1].toFixed(4)}`).join(' ');
  };
  const results = {};
  for (const [sceneId, sceneFn, spacing, scaleId, frames] of matrix) {
    const r2 = runSim(sceneFn, spacing, 2, frames);
    const r4 = runSim(sceneFn, spacing, 4, frames);
    const r8 = runSim(sceneFn, spacing, 8, frames);
    const runs = [r2, r4, r8];
    results[`${sceneId}-${scaleId}`] = { r2, r4, r8 };
    const tag = `${sceneId}/${scaleId}`;
    const sFrom = Math.floor(frames / 2) + 1;
    // Window means on the original 60-frame window (for
    // the pool/product 300-frame run, frames 1-60 are
    // frame-identical to the 60-frame run — verified in
    // STAGE6_L2_SETTLED_MEASUREMENT_20261206 section 2.1).
    const m60 = runs.map((r) => meanOf(r.errSeries, 1, 60));
    const settled = runs.map((r) => meanOf(r.errSeries, sFrom, frames));
    const satSettled = runs.map((r) => maxOf(r.satSeries, 31, 60));
    console.log(`    [${tag}] frames=${frames}; mean density error (f1-60): it2=${m60[0].toFixed(4)} it4=${m60[1].toFixed(4)} it8=${m60[2].toFixed(4)}; settled mean (f${sFrom}-${frames}): it2=${settled[0].toFixed(4)} it4=${settled[1].toFixed(4)} it8=${settled[2].toFixed(4)}; saturated max: it2=${r2.saturated} it4=${r4.saturated} it8=${r8.saturated}; saturated settled (f31-60) max: it2=${satSettled[0]} it4=${satSettled[1]} it8=${satSettled[2]}`);
    // (c) reporting form (V5 section 2.2): a report, not a
    // check. Reached-iteration count for eta on the
    // window mean; "undefined" for the non-monotone case.
    console.log(`    [report] (c) ${tag}: it8 density-error trajectory: ${trajectoryOf(r8.errSeries, frames)}`);
    const firstReach = m60.findIndex((v) => v <= ETA);
    let reachedReport;
    if (firstReach === -1) {
      reachedReport = 'not reached';
    } else if (m60.slice(firstReach).every((v) => v <= ETA)) {
      reachedReport = `reached at iteration ${ITER_COUNTS[firstReach]}`;
    } else {
      reachedReport = `undefined (non-monotone: iteration ${ITER_COUNTS[firstReach]} reaches eta, a larger iteration count leaves it)`;
    }
    console.log(`    [report] (c) ${tag}: reached-iteration count for eta=${ETA} (window mean, f1-60): ${reachedReport} (it2=${m60[0].toFixed(6)} it4=${m60[1].toFixed(6)} it8=${m60[2].toFixed(6)})`);
    // (c) pass/fail line: the iteration-8 settled mean.
    if (tag === 'dam/product') {
      console.log(`    [note] (c) dam/product: out of scope for the (c) claim (unmeasurable: the scene does not measure the claim). Grounds: iteration sensitivity it2->it8 = ${(m60[2] - m60[0] >= 0 ? '+' : '') + (m60[2] - m60[0]).toFixed(4)} on the window mean (near-insensitive); the fall speed ~30.7 exceeds the velocity clamp 10, so the error is dominated by the clamp-slowed collapse and is still rising at frame 60. Not a pass and not a silent exclusion (V5 section 2.4).`);
    } else {
      check(`(c) ${tag}: iteration-8 settled-interval mean density error <= 0.15 (settled = f${sFrom}-${frames})`,
        settled[2] <= ETA, JSON.stringify({ i8settled: settled[2] }));
    }
    check(`(d) ${tag}: all runs stable, no escaped particles`,
      r2.stable && r4.stable && r8.stable && r2.escaped === 0 && r4.escaped === 0 && r8.escaped === 0);
    if (sceneId === 'pool') {
      check(`(d) ${tag}: no speed-clamp saturation in the pool (settled interval, f31-60 max)`,
        satSettled[0] === 0 && satSettled[1] === 0 && satSettled[2] === 0,
        JSON.stringify({ i2: satSettled[0], i4: satSettled[1], i8: satSettled[2] }));
      if (tag === 'pool/product') {
        const satLong = runs.map((r) => maxOf(r.satSeries, 151, 300));
        console.log(`    [report] (d) pool/product: saturated max over f151-300 (the 300-frame settled interval): it2=${satLong[0]} it4=${satLong[1]} it8=${satLong[2]} — reference only. The (d) line is fixed on the current 60-frame window (the settled max over f31-60 checked above); the premise measurement recorded rare 4-particle blips in f151-300. If the (d) window is ever extended, the statistic form must be re-fixed first (V5 section 2.5).`);
      }
    }
  }
  // ── (c) dam/twin long-window line (300 frames) ───────
  // An additional measurement line that coexists with
  // the V5 line above (GATE_STAGE6_L2_DAMTWIN_
  // LONGWINDOW_PREREG, effective 2026-12-07). The V5
  // readings printed above are untouched; this line's
  // reading is printed and checked next to them, and a
  // pass here does not overwrite the V5 line's miss.
  const lwRuns = [
    runSim(liquidSceneDamBreak3D, 0.018, 2, 300),
    runSim(liquidSceneDamBreak3D, 0.018, 4, 300),
    runSim(liquidSceneDamBreak3D, 0.018, 8, 300),
  ];
  const shortDam = [results['dam-twin'].r2, results['dam-twin'].r4, results['dam-twin'].r8];
  const lwMaxDiff = lwRuns.map((r, k) => {
    let mx = 0;
    for (let i = 0; i < 60; i += 1) mx = Math.max(mx, Math.abs(r.errSeries[i] - shortDam[k].errSeries[i]));
    return mx;
  });
  const lwSettled = lwRuns.map((r) => meanOf(r.errSeries, 151, 300));
  console.log(`    [dam/twin long-window] frames=300; settled mean (f151-300): it2=${lwSettled[0].toFixed(4)} it4=${lwSettled[1].toFixed(4)} it8=${lwSettled[2].toFixed(4)}; it8 final frame=${lwRuns[2].errSeries[299].toFixed(4)}; fidelity max diff (first 60 frames vs the 60-frame runs): it2=${lwMaxDiff[0]} it4=${lwMaxDiff[1]} it8=${lwMaxDiff[2]}; saturated max (all 300 frames, reference): it2=${lwRuns[0].saturated} it4=${lwRuns[1].saturated} it8=${lwRuns[2].saturated}`);
  // Reporting form for this line (registration
  // section 2.3): trajectory plus the reached-iteration
  // count, read on the settled mean (the gate's fixed
  // interpretation of V5 section 2.2).
  console.log(`    [report] (c) dam/twin long-window: it8 density-error trajectory: ${trajectoryOf(lwRuns[2].errSeries, 300)}`);
  const lwFirstReach = lwSettled.findIndex((v) => v <= ETA);
  let lwReachedReport;
  if (lwFirstReach === -1) {
    lwReachedReport = 'not reached';
  } else if (lwSettled.slice(lwFirstReach).every((v) => v <= ETA)) {
    lwReachedReport = `reached at iteration ${ITER_COUNTS[lwFirstReach]}`;
  } else {
    lwReachedReport = `undefined (non-monotone: iteration ${ITER_COUNTS[lwFirstReach]} reaches eta, a larger iteration count leaves it)`;
  }
  console.log(`    [report] (c) dam/twin long-window: reached-iteration count for eta=${ETA} (settled mean, f151-300): ${lwReachedReport} (it2=${lwSettled[0].toFixed(6)} it4=${lwSettled[1].toFixed(6)} it8=${lwSettled[2].toFixed(6)})`);
  console.log(`    [report] (d) dam/twin long-window: NO pass/fail reading on this line. The saturation over the full 300 frames (printed above) is a reference record, and the runs' stability is confirmed as a premise below — a long-window (d) reading would first need the statistic form re-fixed (V5 section 2.5).`);
  // Premise (registration section 2.2): frame-identity
  // of the first 60 frames, plus the stability premise
  // for the long runs. If the premise fails, no reading
  // is issued on this line.
  const lwPremise = lwMaxDiff.every((d) => d === 0)
    && lwRuns.every((r) => r.stable && r.escaped === 0);
  check('(premise) dam/twin long-window: first 60 frames frame-identical to the 60-frame runs (max diff 0.0), long runs stable, no escapes',
    lwPremise, JSON.stringify({ maxDiff: lwMaxDiff, stable: lwRuns.map((r) => r.stable), escaped: lwRuns.map((r) => r.escaped) }));
  if (lwPremise) {
    check('(c) dam/twin [long-window line]: iteration-8 settled-interval mean density error <= 0.15 (settled = f151-300 of the 300-frame window)',
      lwSettled[2] <= ETA, JSON.stringify({ i8settled: lwSettled[2] }));
  } else {
    console.log('    [note] (c) dam/twin long-window: premise failed — no reading is issued on this line; the measurement returns to triage (registration section 2.2).');
  }

  check('(c) twin scale: iteration-8 values stay near the K1-form tendency (loose band 0.04..0.25)',
    results['pool-twin'].r8.mean >= 0.04 && results['pool-twin'].r8.mean <= 0.25
    && results['dam-twin'].r8.mean >= 0.04 && results['dam-twin'].r8.mean <= 0.25,
    JSON.stringify({ pool: results['pool-twin'].r8.mean, dam: results['dam-twin'].r8.mean }));

  // ── (e) determinism and purity ─────────────────────────
  const damRepeat = runSim(liquidSceneDamBreak3D, 0.018, 8);
  check('(e) determinism: identical runs give identical final positions',
    damRepeat.finalHash === results['dam-twin'].r8.finalHash);
  const f0 = liquidSceneFrame3D(liquidScenePool3D(0.018));
  const s0 = liquidPaperInitialPressureState(f0.particleCount);
  const posCopy = Float64Array.from(f0.positions);
  const velCopy = Float64Array.from(f0.velocities);
  liquidPaperDfsphStepFrame(f0, s0, 1 / 60, liquidFor(2));
  check('(e) purity: step does not mutate its inputs (frame or pressure state)',
    f0.positions.every((v, i) => v === posCopy[i]) && f0.velocities.every((v, i) => v === velCopy[i])
    && s0.density.every((v) => v === 0) && s0.divergence.every((v) => v === 0));
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
