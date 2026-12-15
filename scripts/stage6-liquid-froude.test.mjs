// Limit plan stage 6, GS-17 — Froude scale derivation.
//
// What is pinned here (node side):
//  (a) The scale key sits at its default (1) in DEFAULT_CONFIG,
//      and resolution at λ=1 is the identity, byte for byte:
//      maxSpeed === LIQUID_MAX_SPEED, explodeSpeed ===
//      LIQUID_EXPLODE_SPEED, substepMaxDt === the stored key.
//  (b) The derivation: at λ the effective caps are the λ=1
//      values · √λ, resolved once in resolveLiquid; a missing
//      key falls back to λ=1 (old data behaves identically).
//  (c) The scale clamp: out-of-range / non-finite /
//      non-positive λ resolves into 0.01..100, defaulting to 1.
//  (d) Plan invariance: frameDt · √λ against the derived
//      substepMaxDt · √λ keeps the substep count of the λ=1
//      plan (the harness's Mode K premise).
//  (e) Metrics form A: liquidMeasureFrame3D's optional
//      thresholds default to the λ=1 constants (existing
//      callers unchanged), and explicit effective values move
//      the saturation count and the stable judgement.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6froude-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolveLiquid, planLiquidSubsteps, liquidMeasureFrame3D, liquidSceneDamBreak3D, liquidSceneFrame3D, LIQUID_MAX_SPEED, LIQUID_EXPLODE_SPEED } from './lib/gpgpuLiquid.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    resolveLiquid, planLiquidSubsteps, liquidMeasureFrame3D,
    liquidSceneDamBreak3D, liquidSceneFrame3D,
    LIQUID_MAX_SPEED, LIQUID_EXPLODE_SPEED, DEFAULT_CONFIG,
  } = m;

  // (a) Default and λ=1 identity.
  check('default key is 1', DEFAULT_CONFIG.gpgpuLiquidFroudeScale === 1,
    `got ${DEFAULT_CONFIG.gpgpuLiquidFroudeScale}`);
  const atDefault = resolveLiquid(DEFAULT_CONFIG);
  check('λ=1: froudeScale is 1', atDefault.froudeScale === 1);
  check('λ=1: maxSpeed is the constant exactly', atDefault.maxSpeed === LIQUID_MAX_SPEED,
    `got ${atDefault.maxSpeed}`);
  check('λ=1: explodeSpeed is the constant exactly', atDefault.explodeSpeed === LIQUID_EXPLODE_SPEED,
    `got ${atDefault.explodeSpeed}`);
  check('λ=1: substepMaxDt is the stored key exactly', atDefault.substepMaxDt === DEFAULT_CONFIG.gpgpuLiquidSubstepMaxDt,
    `got ${atDefault.substepMaxDt}`);

  // (b) Derivation by √λ; missing key falls back to λ=1.
  for (const lam of [0.25, 4, 10, 100]) {
    const r = resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidFroudeScale: lam });
    const s = Math.sqrt(lam);
    check(`λ=${lam}: maxSpeed = 10·√λ`, r.maxSpeed === LIQUID_MAX_SPEED * s, `got ${r.maxSpeed}`);
    check(`λ=${lam}: explodeSpeed = 20·√λ`, r.explodeSpeed === LIQUID_EXPLODE_SPEED * s, `got ${r.explodeSpeed}`);
    check(`λ=${lam}: substepMaxDt = key·√λ (clamped)`,
      r.substepMaxDt === Math.min(0.1, DEFAULT_CONFIG.gpgpuLiquidSubstepMaxDt * s),
      `got ${r.substepMaxDt}`);
  }
  const noKey = resolveLiquid({});
  check('missing key: falls back to λ=1 identity',
    noKey.froudeScale === 1 && noKey.maxSpeed === LIQUID_MAX_SPEED
      && noKey.explodeSpeed === LIQUID_EXPLODE_SPEED && noKey.substepMaxDt === 0.002,
    JSON.stringify(noKey));

  // (c) Scale clamp.
  check('λ=1000 clamps to 100', resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidFroudeScale: 1000 }).froudeScale === 100);
  check('λ=0.0001 clamps to 0.01', resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidFroudeScale: 0.0001 }).froudeScale === 0.01);
  check('λ=0 falls back to 1', resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidFroudeScale: 0 }).froudeScale === 1);
  check('λ=NaN falls back to 1', resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidFroudeScale: NaN }).froudeScale === 1);

  // (d) Plan invariance under the Froude drive.
  const plan1 = planLiquidSubsteps(1 / 60, atDefault);
  for (const lam of [0.01, 0.25, 4, 10]) {
    const r = resolveLiquid({ ...DEFAULT_CONFIG, gpgpuLiquidFroudeScale: lam });
    const plan = planLiquidSubsteps((1 / 60) * Math.sqrt(lam), r);
    check(`λ=${lam}: substep count matches the λ=1 plan`, plan.count === plan1.count,
      `got ${plan.count}, λ=1 plan ${plan1.count}`);
  }

  // (e) Metrics form A: defaults reproduce the λ=1 judgement;
  // explicit effective values move saturation and stable.
  const scene = liquidSceneDamBreak3D(0.018);
  const frame = liquidSceneFrame3D(scene);
  // One particle at 15 m/s: above the λ=1 clamp (saturated),
  // below the λ=1 explode threshold (stable).
  frame.velocities[0] = 15;
  const dflt = liquidMeasureFrame3D(frame);
  const expl = liquidMeasureFrame3D(frame, LIQUID_MAX_SPEED, LIQUID_EXPLODE_SPEED);
  check('measure defaults equal explicit λ=1 constants',
    JSON.stringify(dflt) === JSON.stringify(expl));
  check('measure at defaults: the 15 m/s particle saturates', dflt.saturatedParticles >= 1,
    `got ${dflt.saturatedParticles}`);
  check('measure at defaults: still stable', dflt.stable === true);
  const wide = liquidMeasureFrame3D(frame, 20, 20);
  check('measure with clamp 20: no saturation from the 15 m/s particle',
    wide.saturatedParticles === 0, `got ${wide.saturatedParticles}`);
  const strict = liquidMeasureFrame3D(frame, LIQUID_MAX_SPEED, 10);
  check('measure with explode 10: not stable', strict.stable === false);
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
