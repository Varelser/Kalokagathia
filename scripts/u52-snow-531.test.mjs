// U5-2 stage 2 (#531) — the snow law (Stomakhin 2013):
// element-level closed forms for the plastic update, total
// deformation preservation, the hardening form, the
// registered failure conditions, and a multi-substep twin
// run. The pre-registered lines are
// prereg-u52-stage2-snow-20261227.md: element agreement
// 1e-9 (relative) against the closed forms; the twin/GPU
// run agreement line (2e-3) belongs to the stage's harness.
// Run: node scripts/u52-snow-531.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u52-snow-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        resolveMpm, createMpmSnowTwinState, stepMpmTwinSnow,
        mpmSnowPlasticUpdate, mpmSnowStressTau, buildMpmColumnScene,
        MPM_REASON_S1_NONFINITE, MPM_REASON_S2_INVERSION,
        MPM_REASON_S3_DEGENERATE, MPM_REASON_S4_DECOMP,
      } from './lib/gpgpuMpm.ts';
      export { mpmFixedCorotationalStress } from './lib/gpgpuMpmElastic.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const TC = 0.025, TS = 0.0075;
const det = (A) => A[0] * (A[4] * A[8] - A[5] * A[7])
  - A[1] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * A[7] - A[4] * A[6]);
const mul = (A, B) => {
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    out[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
  }
  return out;
};
const maxRelDiff = (a, b) => {
  let m = 0;
  for (let i = 0; i < 9; i++) {
    const s = Math.max(1, Math.abs(b[i]));
    m = Math.max(m, Math.abs(a[i] - b[i]) / s);
  }
  return m;
};
const upd = (Fe, Fp, C, dt = 1) => M.mpmSnowPlasticUpdate({ Fe, Fp, C, dt, thetaC: TC, thetaS: TS });
// C that makes (I + dt*C) the given trial factor T (dt = 1):
const cFor = (T) => T.map((v, i) => v - I[i]);

// ── Closed forms ────────────────────────────────────────
{
  const u = upd(I, I, cFor([1.005, 0, 0, 0, 1, 0, 0, 0, 1]));
  check('within-clamp stretch: Fe+ is the trial, Fp+ stays I',
    u.ok && maxRelDiff(u.FeNext, [1.005, 0, 0, 0, 1, 0, 0, 0, 1]) < 1e-9
    && maxRelDiff(u.FpNext, I) < 1e-9, JSON.stringify(u.FeNext));
}
{
  const u = upd(I, I, cFor([1.02, 0, 0, 0, 1, 0, 0, 0, 1]));
  check('beyond the stretch clamp: Fe+ clamps at 1 + thetaS, the excess moves to Fp',
    u.ok && maxRelDiff(u.FeNext, [1.0075, 0, 0, 0, 1, 0, 0, 0, 1]) < 1e-9
    && Math.abs(u.FpNext[0] - 1.02 / 1.0075) < 1e-9,
    `Fe=${u.FeNext[0]} Fp=${u.FpNext[0]}`);
}
{
  const u = upd(I, I, cFor([0.9, 0, 0, 0, 0.9, 0, 0, 0, 0.9]));
  check('isotropic compression beyond the clamp: Jp falls below 0.8 with NO stop (no Jp limits)',
    u.ok && u.stopBits === 0 && Math.abs(u.JpNext - (0.9 / 0.975) ** 3) < 1e-9
    && u.JpNext < 0.8, `Jp=${u.JpNext} bits=${u.stopBits}`);
}
{
  // Pure rotation: R is a rotation about z by 0.3 rad.
  const c = Math.cos(0.3), s = Math.sin(0.3);
  const R = [c, -s, 0, s, c, 0, 0, 0, 1];
  const u = upd(I, I, cFor(R));
  check('pure rotation: Fe+ is the rotation itself, Fp+ stays I (singular values all 1)',
    u.ok && maxRelDiff(u.FeNext, R) < 1e-9 && maxRelDiff(u.FpNext, I) < 1e-9,
    `err=${maxRelDiff(u.FeNext, R)}`);
}
{
  // A generic deformation: the total F is preserved.
  const Fe = [1.1, 0.05, 0, 0.02, 0.95, 0.01, 0, 0, 1.03];
  const Fp = [0.98, 0, 0.02, 0, 1.01, 0, 0.01, 0, 0.99];
  const T = [0.99, 0.03, 0, 0, 1.01, 0.02, 0.01, 0, 0.98];
  const u = upd(Fe, Fp, cFor(T));
  const totalBefore = det(mul(mul(T, Fe), Fp));
  const totalAfter = det(mul(u.FeNext, u.FpNext));
  check('total deformation preserved: det(Fe+ Fp+) = det(trial Fe Fp) to 1e-9',
    u.ok && Math.abs(totalAfter - totalBefore) / Math.abs(totalBefore) < 1e-9,
    `${totalAfter} vs ${totalBefore}`);
  check('JpNext is det FpNext',
    Math.abs(u.JpNext - det(u.FpNext)) < 1e-12, `${u.JpNext} vs ${det(u.FpNext)}`);
}

// ── Failure conditions (element level) ──────────────────
{
  const u = upd(I, I, cFor([-2, 0, 0, 0, 1, 0, 0, 0, 1]));
  check('inverted trial (det < 0): S-2 stop',
    u.ok === false && (u.stopBits & M.MPM_REASON_S2_INVERSION) !== 0, `${u.stopBits}`);
}
{
  const C = cFor(I); C[0] = Number.NaN;
  const u = upd(I, I, C);
  check('non-finite trial: S-1 stop',
    u.ok === false && (u.stopBits & M.MPM_REASON_S1_NONFINITE) !== 0, `${u.stopBits}`);
}
{
  const u = upd(I, I, cFor([5e-6, 0, 0, 0, 1, 0, 0, 0, 1]));
  check('smallest singular value at/below 1e-5: S-4 stop (registered supplement)',
    u.ok === false && (u.stopBits & M.MPM_REASON_S4_DECOMP) !== 0, `${u.stopBits}`);
}
{
  const u = upd(I, I, cFor([5e-4, 0, 0, 0, 1, 0, 0, 0, 1]));
  check('smallest singular value 5e-4: S-3 diagnostic only, the update proceeds (clamped)',
    u.ok === true && (u.diagBits & M.MPM_REASON_S3_DEGENERATE) !== 0
    && Math.abs(u.FeNext[0] - 0.975) < 1e-9,
    `ok=${u.ok} diag=${u.diagBits} Fe=${u.FeNext[0]}`);
}
{
  const u = upd(I, I, cFor([0.999, 0, 0, 0, 1, 0, 0, 0, 1]));
  check('ordinary elastic compression: no stop, no diagnostic',
    u.ok === true && u.stopBits === 0 && u.diagBits === 0);
}

// ── Hardening ───────────────────────────────────────────
{
  const dc = M.DEFAULT_CONFIG;
  const plan = M.resolveMpm({ ...dc, gpgpuMpmEnabled: true, gpgpuMpmMaterialPreset: 1 });
  const Fe = [1.02, 0.01, 0, 0, 0.99, 0, 0, 0, 1.01];
  const tau1 = M.mpmSnowStressTau(Fe, 1, plan.mu, plan.lambda, plan.snowXi);
  const tauH = M.mpmSnowStressTau(Fe, 0.9, plan.mu, plan.lambda, plan.snowXi);
  let ratioOk = true;
  for (let i = 0; i < 9; i++) {
    if (Math.abs(tau1[i]) < 1e-9) continue;
    ratioOk &&= Math.abs(tauH[i] / tau1[i] - Math.E) < 1e-9;
  }
  check('hardening: Jp = 0.9 scales the stress by exp(xi * 0.1) = e (mu and lambda both)',
    ratioOk);
  const direct = M.mpmFixedCorotationalStress(Fe, plan.mu, plan.lambda).tau;
  check('at Jp = 1 the hardening is 1 and the stress is the elastic part itself',
    maxRelDiff(tau1, direct) < 1e-12);
  const tauZero = M.mpmSnowStressTau(I, 0.8, plan.mu, plan.lambda, plan.snowXi);
  check('identity Fe gives zero stress at any Jp',
    tauZero.every((v) => v === 0));
}

// ── Twin run ────────────────────────────────────────────
{
  const dc = M.DEFAULT_CONFIG;
  const plan = M.resolveMpm({ ...dc, gpgpuMpmEnabled: true, gpgpuMpmMaterialPreset: 1 });
  const grid = { dim: { x: 40, y: 20, z: 8 }, min: { x: -1, y: 0, z: -0.2 }, dx: 0.05 };
  const scene = M.buildMpmColumnScene({ grid, halfWidth: 0.25, aspect: 1.0, zLayers: 6 });
  const p = {
    dt: 2.5e-4, mu: plan.mu, lambda: plan.lambda,
    thetaC: plan.snowThetaC, thetaS: plan.snowThetaS, xi: plan.snowXi,
    particleVolume: plan.particleVolume, particleMass: plan.particleMass,
    gravityAccel: -9.8,
  };
  const st = M.createMpmSnowTwinState(scene.positions, grid);
  let ok = true;
  for (let s = 0; s < 64; s++) ok = M.stepMpmTwinSnow(st, p) && ok;
  let finite = true;
  for (const v of st.pos) finite &&= Number.isFinite(v);
  for (const v of st.Fe) finite &&= Number.isFinite(v);
  for (const v of st.Fp) finite &&= Number.isFinite(v);
  let jpPositive = true;
  for (const v of st.Jp) jpPositive &&= v > 0;
  check('twin: 64 substeps commit without a stop, state finite, Jp > 0 throughout',
    ok && st.generation === 64 && st.stopped === false && finite && jpPositive,
    `gen=${st.generation} stopped=${st.stopped}`);
  let moved = 0;
  for (let i = 0; i < st.count; i++) {
    const dy = st.pos[i * 3 + 1] - scene.positions[i * 3 + 1];
    if (Math.abs(dy) > 1e-6) moved += 1;
  }
  check('twin: the column actually moves under gravity (the run is not inert)',
    moved > st.count / 2, `moved=${moved}/${st.count}`);
  // Determinism: a second identical run is bit-identical.
  const st2 = M.createMpmSnowTwinState(scene.positions, grid);
  for (let s = 0; s < 64; s++) M.stepMpmTwinSnow(st2, p);
  let bitEq = st.pos.length === st2.pos.length;
  for (let i = 0; i < st.pos.length; i++) bitEq &&= st.pos[i] === st2.pos[i];
  for (let i = 0; i < st.Jp.length; i++) bitEq &&= st.Jp[i] === st2.Jp[i];
  check('twin: identical runs are bit-identical', bitEq);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
