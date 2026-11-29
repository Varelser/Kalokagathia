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
//  (c) The verification lines, both scenes x both scales:
//      the 60-frame mean density error decreases
//      monotonically over iterations 2/4/8 and the
//      iteration-8 mean is <= 0.15. At the twin scale the
//      iteration-8 values should also stay in the
//      neighbourhood of the K1-form twin's tendency
//      (iteration 8 ~= 0.10-0.12; checked as the loose
//      band 0.04..0.25, not a pin).
//  (d) Every frame of every run is stable (finite, no
//      explosion, no escapes) and the speed clamp does
//      not saturate (saturated particle count reported
//      per run; the pool must be exactly 0).
//  (e) Determinism and purity, as in L1.
//
// NOTE: several (c)/(d) lines are EXPECTED TO FAIL with
// the values measured at pin time — see
// STAGE6_L2_REFORM_RECORD.md for the full table and the
// mechanism analysis. The checks encode the assignment's
// lines unchanged; this file reports, it does not move
// the lines.
//
// The (c) yardstick — density error at FIXED iteration
// counts 2/4/8 — is this project's own (the counts are
// the L0 key design's solver-iteration parameter). The
// papers' reporting form is different: a target average
// density error eta (0.01%..0.1%) is set first and the
// average iteration count needed to reach it is
// reported. The record states both readings of the
// measured table; the lines here stay as assigned.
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
    for (let i = 0; i < frames; i += 1) {
      const r = liquidPaperDfsphStepFrame(frame, state, dt, liquid);
      frame = { ...frame, positions: r.positions, velocities: r.velocities };
      state = r.pressureState;
      sum += r.metrics.densityErrMean;
      stable = stable && r.metrics.stable;
      escaped = Math.max(escaped, r.metrics.escapedParticles);
      saturated = Math.max(saturated, r.metrics.saturatedParticles);
      substeps = r.substeps;
    }
    return {
      mean: sum / frames, stable, escaped, saturated, substeps,
      restDensity: frame0.restDensity, particleCount: frame0.particleCount,
      finalHash: sha256(frame.positions),
    };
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

  // ── (c)+(d) the verification lines ─────────────────────
  const matrix = [
    ['pool', liquidScenePool3D, 0.018, 'twin'],
    ['pool', liquidScenePool3D, 4, 'product'],
    ['dam', liquidSceneDamBreak3D, 0.018, 'twin'],
    ['dam', liquidSceneDamBreak3D, 4, 'product'],
  ];
  const results = {};
  for (const [sceneId, sceneFn, spacing, scaleId] of matrix) {
    const r2 = runSim(sceneFn, spacing, 2);
    const r4 = runSim(sceneFn, spacing, 4);
    const r8 = runSim(sceneFn, spacing, 8);
    results[`${sceneId}-${scaleId}`] = { r2, r4, r8 };
    const tag = `${sceneId}/${scaleId}`;
    console.log(`    [${tag}] mean density error: it2=${r2.mean.toFixed(4)} it4=${r4.mean.toFixed(4)} it8=${r8.mean.toFixed(4)}; saturated max: it2=${r2.saturated} it4=${r4.saturated} it8=${r8.saturated}`);
    check(`(c) ${tag}: density error decreases monotonically (2 > 4 > 8)`,
      r2.mean > r4.mean && r4.mean > r8.mean,
      JSON.stringify({ i2: r2.mean, i4: r4.mean, i8: r8.mean }));
    check(`(c) ${tag}: iteration-8 mean density error <= 0.15`, r8.mean <= 0.15, JSON.stringify({ i8: r8.mean }));
    check(`(d) ${tag}: all runs stable, no escaped particles`,
      r2.stable && r4.stable && r8.stable && r2.escaped === 0 && r4.escaped === 0 && r8.escaped === 0);
    if (sceneId === 'pool') {
      check(`(d) ${tag}: no speed-clamp saturation in the pool`,
        r2.saturated === 0 && r4.saturated === 0 && r8.saturated === 0,
        JSON.stringify({ i2: r2.saturated, i4: r4.saturated, i8: r8.saturated }));
    }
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
