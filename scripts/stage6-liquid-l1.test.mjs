// Limit plan stage 6, L1-1 — DFSPH twin (K1 reference form)
// (STAGE6_L0_DESIGN_DRAFT §7 kernel choice, STAGE6 K1 result).
//
// The twin in lib/gpgpuLiquid.ts ports the K1 harness
// (kaggle-k1-liquid-method/k1_sweep.py) formula for formula:
// Poly6 density, Spiky gradient, alpha from the volume-weighted
// gradient sums, kappa = alpha * err / dt^2, density solve then
// divergence solve, CFL substeps from planLiquidSubsteps.
// The scene jitter stream differs from K1 (mulberry32 here vs
// numpy PCG64 there), so values are pinned as TRENDS against
// the K1 CSV, not as bit equality:
//
//  (a) Rest density calibration (median of the initial
//      density) matches K1's scenes: dam 0.9889, pool 0.9895.
//  (b) Substeps: dt=1/60 -> 9, dt=1/120 -> 5 (K1 CSV substeps).
//  (c) Density error mean over 1 s at dt=1/60 decreases
//      monotonically with iterations (pool 2 > 4 > 8) and the
//      iteration-8 value lands in the K1 band 0.09..0.13 for
//      both scenes (K1: pool 0.1054, dam 0.1194; twin measured
//      pool 0.1081, dam 0.1176 at pin time).
//  (d) Every frame of every run is stable (finite, no speed
//      explosion, no escaped particles).
//  (e) Determinism and purity: identical runs give identical
//      final positions; the step does not mutate its inputs.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6l1-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (arr) => createHash('sha256').update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)).digest('hex');

await build({
  stdin: {
    contents: `
      export { resolveLiquid, liquidSceneFrame, liquidDfsphStepFrame, liquidSceneDamBreak, liquidSceneStaticPool } from './lib/gpgpuLiquid.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const { resolveLiquid, liquidSceneFrame, liquidDfsphStepFrame, liquidSceneDamBreak, liquidSceneStaticPool, DEFAULT_CONFIG } = m;
  const liquidFor = (iters) => resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidDensityIterations: iters, gpgpuLiquidDivergenceIterations: iters });

  const runSim = (sceneFn, iters, frames = 60, dt = 1 / 60) => {
    let f = liquidSceneFrame(sceneFn());
    const liquid = liquidFor(iters);
    let sum = 0;
    let stable = true;
    let escaped = 0;
    let substeps = 0;
    for (let i = 0; i < frames; i += 1) {
      const r = liquidDfsphStepFrame(f.positions, f.velocities, f.particleCount, dt, liquid, f.restDensity);
      f = { ...f, positions: r.positions, velocities: r.velocities };
      sum += r.metrics.densityErrMean;
      stable = stable && r.metrics.stable;
      escaped = Math.max(escaped, r.metrics.escapedParticles);
      substeps = r.substeps;
    }
    return { mean: sum / frames, stable, escaped, substeps, finalHash: sha256(f.positions) };
  };

  // ── (a) calibration ────────────────────────────────────
  const damFrame = liquidSceneFrame(liquidSceneDamBreak());
  const poolFrame = liquidSceneFrame(liquidSceneStaticPool());
  check('(a) rest density calibration matches K1 scenes', Math.abs(damFrame.restDensity - 0.9889) < 0.005 && Math.abs(poolFrame.restDensity - 0.9895) < 0.005,
    JSON.stringify({ dam: damFrame.restDensity, pool: poolFrame.restDensity }));

  // ── (b) substeps ───────────────────────────────────────
  const oneFrame = (dt) => {
    const f = liquidSceneFrame(liquidSceneStaticPool());
    return liquidDfsphStepFrame(f.positions, f.velocities, f.particleCount, dt, liquidFor(2), f.restDensity).substeps;
  };
  check('(b) substeps dt=1/60 -> 9, dt=1/120 -> 5 (K1 CSV)', oneFrame(1 / 60) === 9 && oneFrame(1 / 120) === 5,
    JSON.stringify({ a: oneFrame(1 / 60), b: oneFrame(1 / 120) }));

  // ── (c)+(d) trends and stability ───────────────────────
  const pool2 = runSim(liquidSceneStaticPool, 2);
  const pool4 = runSim(liquidSceneStaticPool, 4);
  const pool8 = runSim(liquidSceneStaticPool, 8);
  const dam8 = runSim(liquidSceneDamBreak, 8);
  check('(c) pool density error decreases monotonically with iterations', pool2.mean > pool4.mean && pool4.mean > pool8.mean,
    JSON.stringify({ i2: pool2.mean, i4: pool4.mean, i8: pool8.mean }));
  check('(c) iteration-8 density error in the K1 band 0.09..0.13 (both scenes)', pool8.mean >= 0.09 && pool8.mean <= 0.13 && dam8.mean >= 0.09 && dam8.mean <= 0.13,
    JSON.stringify({ pool: pool8.mean, dam: dam8.mean }));
  check('(d) all runs stable, no escaped particles', pool2.stable && pool4.stable && pool8.stable && dam8.stable
    && pool2.escaped === 0 && pool4.escaped === 0 && pool8.escaped === 0 && dam8.escaped === 0);

  // ── (e) determinism and purity ─────────────────────────
  const dam8Repeat = runSim(liquidSceneDamBreak, 8);
  check('(e) determinism: identical runs give identical final positions', dam8Repeat.finalHash === dam8.finalHash);
  const f0 = liquidSceneFrame(liquidSceneStaticPool());
  const posCopy = Float64Array.from(f0.positions);
  const velCopy = Float64Array.from(f0.velocities);
  liquidDfsphStepFrame(f0.positions, f0.velocities, f0.particleCount, 1 / 60, liquidFor(2), f0.restDensity);
  check('(e) purity: step does not mutate its inputs', f0.positions.every((v, i) => v === posCopy[i]) && f0.velocities.every((v, i) => v === velCopy[i]));
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
