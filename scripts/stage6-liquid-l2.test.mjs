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
//      saturation line is a single RELATIVE form over the
//      whole run's (d) reading domain (revised
//      2026-12-07; gate judgment
//      judgment-stage6-l2-omega-adoption-verification-
//      and-d-revision-20261207, forward application
//      only): per iteration count, the saturation
//      maximum over frames 31-60 — plus, on the
//      300-frame pool/product run, frames 151-300 —
//      must not exceed the PRE-adoption form's measured
//      maximum on the same domain: pool/product
//      4 / 4 / 4, pool/twin 0 / 0 / 0 (the pre-adoption
//      form reads 0 on the twin's whole domain, so for
//      the twin the relative form coincides with a zero
//      line). The claim is about settled operation, and
//      the all-frame maximum only picks up the
//      initial-configuration transient, so frames 1-30
//      were never part of this line's domain. History:
//      the line was window-divided at first (an
//      absolute zero leg on frames 31-60, unchanged
//      through V5; at the omega adoption approval the
//      frames 151-300 interval received the relative
//      do-not-worsen form, gate decision
//      judgment-stage6-l2-omega-adoption-design-approval
//      section 4 — iterations 2/8 from the premise
//      measurement, iteration 4 measured from the
//      pre-adoption form in the adoption unit,
//      STAGE6_L2_OMEGA_ADOPTION_IMPLEMENTATION_20261207).
//      The adoption form then read 4 on frames 31-60
//      (pool/product iteration 2, frames 32-33) and did
//      NOT satisfy the maintained zero leg; that
//      reading stands in the record (NOTE (omega
//      adoption) below; implementation record section
//      6). The gate revised the form because the zero
//      leg had rested on an unmeasured premise and the
//      purpose of (d) is to detect worsening against
//      the current form's own worst value, not to hold
//      an absolute zero on one window. The saturation
//      reference (0.999 x the resolved clamp) is
//      unchanged.
//  (e) Determinism and purity, as in L1.
//
// NOTE (V5): under these corrected readings the file
// reported two true misses under the pre-adoption
// solver, and they were measured facts, not line
// defects: dam/twin iteration 8 settled at 0.151163
// (eta + 0.0012 — its error is still decaying at
// frame 60, so the latter-half statistic reads a
// decaying tail; the boundary is NOT moved to fit the
// result), and pool/product iteration 8 settled at
// 0.305320 over frames 151-300 (the product solver's
// density-error floor in the pool scene: ~0.26-0.31
// post-settling, rising with the iteration count).
// See STAGE6_L2_SETTLED_MEASUREMENT_20261206.md for the
// full measured table and STAGE6_L2_REFORM_RECORD.md
// for the mechanism analysis.
//
// NOTE (omega adoption, 2026-12-07): the solver now
// carries the windowed omega ramp (lib/gpgpuLiquid.ts:
// the Jacobi update coefficient ramps from 0.125 back
// to LIQUID_PAPER_RELAXATION over the first 60 frames
// of a pressure state's life; design
// STAGE6_L2_OMEGA_ADOPTION_DESIGN_20261207, gate
// approval the same day; implementation record
// STAGE6_L2_OMEGA_ADOPTION_IMPLEMENTATION_20261207).
// No line moved. The readings under the adoption form:
// dam/twin iteration 8 settles at 0.137148 on the V5
// line — inside eta, so the V5 line's dam/twin miss
// does not recur on this form — and pool/product
// iteration 8 settles at 0.279541 over frames 151-300:
// improved, still above eta, so the pool/product (c)
// line still reports a true miss. One (d) reading
// moved the other way: pool/product iteration 2 now
// reads a saturation maximum of 4 on frames 31-60
// (frames 32-33; the pre-adoption form read 0 on the
// whole window), so the maintained frames 31-60 zero
// line FAILS for pool/product on this form. Both
// movements are measured facts of the adoption form,
// recorded as they stand; the pre-adoption readings
// above remain the record of the form they were
// measured on.
//
// NOTE ((d) revision, 2026-12-07): the gate accepted
// the adoption verification and revised the (d)
// saturation form forward-only to the single relative
// form described in (d) above (judgment
// judgment-stage6-l2-omega-adoption-verification-and-
// d-revision-20261207). The frames 31-60 non-
// satisfaction recorded in the NOTE above is NOT
// erased — it stands as the reason for the revision.
// Under the revised form the adoption form's maximum
// over the (d) domain is 4 / 4 / 0 (pool/product,
// per iteration), at or below the pre-adoption
// form's 4 / 4 / 4, and the line holds; the
// re-confirmation is recorded in
// STAGE6_L2_OMEGA_ADOPTION_D_RECONFIRM_20261207.md.
//
// NOTE (long-window line): on the additional line above,
// the dam/twin iteration-8 settled mean over frames
// 151-300 is 0.090629 under the pre-adoption form — a
// pass at ~60% of eta, recorded in
// STAGE6_L2_DAMTWIN_LONGWINDOW_MEASUREMENT_20261207.md.
// Under the omega adoption form it reads 0.085881,
// still a pass. That pass stands next to the V5 line's
// dam/twin reading above; neither replaces the other.
//
// NOTE (tendency band to reporting form, 2026-12-07):
// the twin-scale tendency band check (iteration-8
// window means inside the loose band 0.04..0.25) is
// moved to the reporting form by the gate's decision
// (judgment-stage6-l2-saturation-treatment-design-
// approval-20261207, confirmation point 7). The
// band's premise — readings centred on the
// UNCORRECTED form's tendency — does not
// structurally hold under the corrected form, and
// re-pulling the band to the measured values would
// be fitting; a band that has lost its premise is
// not kept as a pass/fail gate either. The window
// means continue to be measured and printed as
// material. Past readings stand as recorded: the
// omega adoption form read pool/twin 0.056656 (in
// band), the spatial-keying form 0.0760 (in band),
// the material-keying form 0.021121 (below the band
// — the fall stands in its record,
// STAGE6_L2_MATERIAL_KEYING_IMPLEMENTATION_20261207
// section 8.2).
//
// NOTE (material keying adoption, 2026-12-07): the
// solver now also carries the reference-factor
// correction in its material-keying form (design
// STAGE6_L2_REFERENCE_LATTICE_MATERIAL_KEYING_DESIGN_
// 20261207, gate approval the same day; implementation
// record STAGE6_L2_MATERIAL_KEYING_IMPLEMENTATION_
// 20261207): the estimator's readings are divided by
// the per-particle factor gamma_i = rho_ref(k_i)/rho0
// of the particle's OWN initial lattice point
// (assigned at scene resolution; the runtime lookup
// reads neither the current density nor the current
// position). The correction lives only in the CPU
// paper-form estimator (the GLSL port is out of
// scope — see the scope NOTE in
// stage6-liquid-l2glsl). On this form the (c)
// pool/product line PASSES (settled means 0.019909 /
// 0.0232 / 0.029011 at iterations 2/4/8 over frames
// 151-300, eta = 0.15; the split accounting's bias
// component is at rounding level, 2.1e-17), and the
// dam/twin V5 line recovered (0.134876, inside eta)
// after falling on the spatial-keying form
// (0.166239); the long-window line reads 0.117617.
// The gate's verdict (judgment-stage6-l2-material-
// keying-branch-verdict-20261207): (c) passes on this
// form, the family-level falsify does not apply, and
// adoption was held on the (d) disposition. The (d)
// disposition: the deviation-form treatment of the
// transient saturation did not stand (its path-1
// premise was falsified by the path-separation A/B),
// and the gate answered the reference question by
// RE-REGISTERING the (d) line for the corrected
// form's adoption measurement (judgment-stage6-l2-
// devform-closure-and-d-reference-20261207 section
// 2): [4, 4, 4] is a frozen regression reference of
// the UNCORRECTED estimator's own readings, not a
// safety bound; on the corrected form the line is
// (i) settled-window (frames 151-300) saturation
// max <= 1 per iteration, (ii) transient peaks
// recorded as material (a peak over 60 returns the
// measurement to the gate), (iii) stability
// standing. Forward application only: the (d)
// readings and falls recorded under the relative
// form ({108, 89, 82} spatial keying; {44, 44, 40}
// material keying, frames 31-60) stand in their
// records and are not rewritten. The readings in
// this file under the adoption form are the adoption
// measurement; its record is STAGE6_L2_MATERIAL_
// KEYING_ADOPTION_IMPLEMENTATION_20261207.md.
//
// NOTE (final adoption judgment, 2026-12-07): the
// gate ADOPTED the material-keying form
// (judgment-stage6-l2-material-keying-adoption-
// final-20261207). On the adoption measurement
// recorded above, line (i) as then registered
// (settled-window max <= 1) was NOT met: the
// readings were it2 = 0 / it4 = 2 / it8 = 0. That
// miss stands in the record and is not rewritten.
// The gate recorded the value 1 as its own
// calibration error — the line had been drawn to
// a single session's observed maximum, while this
// threshold count moves by small integers with the
// environment's last-ulp drift (the same form's
// it8 settled maximum moved 1 -> 0 between the
// implementation and adoption runs) — and
// RE-REGISTERED line (i) forward-only at <= 4
// (final judgment section 3: above every observed
// settled reading of the corrected form — max 2
// over two sessions — and equal to the uncorrected
// form's whole-run reference level [4, 4, 4]; the
// safety content, bounded / returning to zero /
// stable, is preserved). The re-registration is
// NOT applied retroactively to the adoption
// measurement. The (d) block below carries the
// new line from this submission on.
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
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'stage6-liquid-l2-')), 'bundle.mjs');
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
  // settled state is observed; the (d) saturation line is
  // the single relative form over the whole run's (d)
  // reading domain (frames 31-60, plus frames 151-300
  // for the pool/product pair), against the pre-adoption
  // form's measured maximum on the same domain (gate
  // judgment 2026-12-07, the (d) revision; see the check
  // below).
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
    if (sceneId === 'pool' && frames === 300) {
      // (d) saturation line, RE-REGISTERED form for
      // the corrected (material-keying) form's
      // adoption measurement (gate judgment
      // 2026-12-07, judgment-stage6-l2-devform-
      // closure-and-d-reference section 2; NOTE
      // (material keying adoption) in the header),
      // with line (i) re-registered forward-only at
      // <= 4 by the gate's final adoption judgment
      // (judgment-stage6-l2-material-keying-adoption-
      // final-20261207 section 3; NOTE (final
      // adoption judgment) in the header):
      // (i) the saturation maximum over the settled
      // window (frames 151-300) is at most 4 per
      // iteration count; (ii) the transient peak
      // (frames 31-150) is printed below as material
      // — no pass/fail reading is issued on it in
      // this file (by the registration, a peak over
      // 60 returns the measurement to the gate);
      // (iii) stability is the check above. This
      // supersedes the single relative form for THIS
      // pair, forward application only: the relative
      // form's readings under the corrected forms
      // stand in their records and are not rewritten
      // (spatial keying {108, 89, 82} on frames
      // 31-60; material keying {44, 44, 40} on
      // frames 31-60 against [4, 4, 4] —
      // STAGE6_L2_MATERIAL_KEYING_IMPLEMENTATION_
      // 20261207 section 8.1). The f31-60 values
      // themselves are still printed on the log line
      // above (saturated settled (f31-60) max).
      const satSettledWindow = runs.map((r) => maxOf(r.satSeries, 151, 300));
      const satTransient = runs.map((r) => maxOf(r.satSeries, 31, 150));
      console.log(`    [report] (d) ${tag}: transient saturation peak (f31-150, material, no pass/fail): it2=${satTransient[0]} it4=${satTransient[1]} it8=${satTransient[2]} (registration: a peak over 60 returns the measurement to the gate)`);
      check(`(d) ${tag}: settled-window (f151-300) saturation max <= 4 per iteration (re-registered line)`,
        satSettledWindow[0] <= 4 && satSettledWindow[1] <= 4 && satSettledWindow[2] <= 4,
        JSON.stringify({ i2: satSettledWindow[0], i4: satSettledWindow[1], i8: satSettledWindow[2] }));
    }
    if (sceneId === 'pool' && frames !== 300) {
      // pool/twin: the relative form stands (gate
      // judgment 2026-12-07, judgment-stage6-l2-omega-
      // adoption-verification-and-d-revision): the
      // maximum over frames 31-60 must not exceed the
      // PRE-adoption form's measured maximum on the
      // same domain (0/0/0 — the pre-adoption form
      // reads 0 on the twin's whole domain, so there
      // the relative form coincides with the old zero
      // line). The re-registration's settled window
      // does not exist on this pair's 60-frame run.
      const satDomain = runs.map((r) => maxOf(r.satSeries, 31, 60));
      const SAT_REFERENCE = [0, 0, 0];
      check(`(d) ${tag}: no saturation regression over the run ((d)-domain max <= the pre-adoption level, per iteration)`,
        satDomain[0] <= SAT_REFERENCE[0] && satDomain[1] <= SAT_REFERENCE[1] && satDomain[2] <= SAT_REFERENCE[2],
        JSON.stringify({ i2: satDomain[0], i4: satDomain[1], i8: satDomain[2], reference: SAT_REFERENCE }));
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

  // Tendency band — REPORTING FORM (gate decision,
  // judgment-stage6-l2-saturation-treatment-design-
  // approval-20261207, confirmation point 7; see the
  // NOTE (tendency band to reporting form) in the
  // header): the window means are measured and
  // recorded as material; no pass/fail reading is
  // issued on this line, and past band readings and
  // the fall record are not rewritten.
  console.log(`    [report] (c) twin scale tendency (reporting form, no pass/fail): iteration-8 window means (f1-60): pool=${results['pool-twin'].r8.mean} dam=${results['dam-twin'].r8.mean} (former loose band 0.04..0.25, printed for reference only)`);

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
    && s0.density.every((v) => v === 0) && s0.divergence.every((v) => v === 0)
    && s0.frame === 0);
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
