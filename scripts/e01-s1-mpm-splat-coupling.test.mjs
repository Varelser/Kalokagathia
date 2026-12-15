// E01-S1R dedicated test — coupling in the EXACT covariance form.
// Design: expanded-ruler/e01-s0-coupling-design-20261202.md §7.
// The joint (quat, scale) pair is checked through the covariance it
// reconstructs (the pair's axis assignment is the eigensolver's;
// the rendered Gaussian is the pair's Sigma').
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.e01-s1r-entry.ts');
const BUNDLE = join(here, '.e01-s1r-bundle.mjs');
writeFileSync(ENTRY, [
  `export * from ${JSON.stringify(join(root, 'lib', 'gpgpuMpmSplatCoupling.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}
const close = (a, b, tol) => Math.abs(a - b) <= tol;
const vecClose = (a, b, tol) => a.every((v, i) => close(v, b[i], tol));
const matClose = (a, b, tol) => a.every((v, i) => close(v, b[i], tol));
const matMul = (a, b) => {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
    o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
const transpose = (a) => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
const det3 = (a) => a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6]);
const normQuat = (q) => {
  const n = Math.hypot(...q);
  const out = q.map((v) => v / n);
  return out[3] < 0 ? out.map((v) => -v) : out;
};
const sigma0 = (R0, s0) => {
  const Rm = M.quatToMat3(R0);
  return matMul(matMul(Rm, [s0[0] ** 2, 0, 0, 0, s0[1] ** 2, 0, 0, 0, s0[2] ** 2]), transpose(Rm));
};
const reconstruct = (r) => {
  const Rm = M.quatToMat3(r.quat);
  return matMul(matMul(Rm, [r.scale[0] ** 2, 0, 0, 0, r.scale[1] ** 2, 0, 0, 0, r.scale[2] ** 2]), transpose(Rm));
};
const sorted = (v) => [...v].sort((a, b) => a - b);

const R0 = normQuat([0.2, -0.3, 0.5, 0.8]);
const S0 = [2, 3, 4];
const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// ── identity ──────────────────────────────────────────────────
{
  const r = M.coupleMpmSplat(I3, R0, S0);
  ok('identity: Sigma\' = Sigma0', matClose(reconstruct(r), sigma0(R0, S0), 1e-9));
  ok('identity: scale set = s0', vecClose(sorted(r.scale), sorted(S0), 1e-9));
  ok('identity: proper rotation, no clamp, no inversion',
    close(det3(M.quatToMat3(r.quat)), 1, 1e-9) && r.clampedAxes === 0 && !r.inverted);
}

// ── pure rotation ─────────────────────────────────────────────
{
  const axis = [1, 2, 3].map((v) => v / Math.sqrt(14));
  const half = 0.35;
  const Q = normQuat([axis[0] * Math.sin(half), axis[1] * Math.sin(half), axis[2] * Math.sin(half), Math.cos(half)]);
  const F = M.quatToMat3(Q);
  const r = M.coupleMpmSplat(F, R0, S0);
  const want = matMul(matMul(F, sigma0(R0, S0)), transpose(F));
  ok('rotation: Sigma\' = Q Sigma0 Q^T', matClose(reconstruct(r), want, 1e-9),
    `maxDiff=${Math.max(...reconstruct(r).map((v, i) => Math.abs(v - want[i]))).toExponential(2)}`);
  ok('rotation: scale set = s0', vecClose(sorted(r.scale), sorted(S0), 1e-9));
  ok('rotation: no clamp, no inversion', r.clampedAxes === 0 && !r.inverted);
}

// ── diagonal stretch (diagonal Sigma' — axes stay ordered) ────
{
  const F = [2, 0, 0, 0, 0.5, 0, 0, 0, 3];
  const r = M.coupleMpmSplat(F, [0, 0, 0, 1], S0);
  ok('stretch: quat = identity', vecClose(r.quat, [0, 0, 0, 1], 1e-9), `q=${r.quat.join(',')}`);
  ok('stretch: scale = (a,b,c) x s0', vecClose(r.scale, [4, 1.5, 12], 1e-9), `s=${r.scale.join(',')}`);
}

// ── shear: exactness against F Sigma0 F^T itself ──────────────
{
  const gamma = 0.6;
  const F = [1, gamma, 0, 0, 1, 0, 0, 0, 1];
  const r1 = M.coupleMpmSplat(F, [0, 0, 0, 1], [1, 1, 1]);
  const want1 = matMul(F, transpose(F));
  ok('shear (isotropic): Sigma\' = F F^T to 1e-9', matClose(reconstruct(r1), want1, 1e-9),
    `maxDiff=${Math.max(...reconstruct(r1).map((v, i) => Math.abs(v - want1[i]))).toExponential(2)}`);
  const s0b = [2, 1, 0.5];
  const r2 = M.coupleMpmSplat(F, R0, s0b);
  const want2 = matMul(matMul(F, sigma0(R0, s0b)), transpose(F));
  ok('shear (anisotropic, rotated rest): Sigma\' = F Sigma0 F^T to 1e-8', matClose(reconstruct(r2), want2, 1e-8),
    `maxDiff=${Math.max(...reconstruct(r2).map((v, i) => Math.abs(v - want2[i]))).toExponential(2)}`);
  ok('shear: no clamp, no inversion', r1.clampedAxes === 0 && !r1.inverted && r2.clampedAxes === 0 && !r2.inverted);
}

// ── general F exactness ───────────────────────────────────────
{
  const F = [1.3, 0.4, 0.1, -0.2, 0.8, 0.3, 0.05, -0.1, 1.6];
  const r = M.coupleMpmSplat(F, R0, S0);
  const want = matMul(matMul(F, sigma0(R0, S0)), transpose(F));
  ok('general F: Sigma\' = F Sigma0 F^T to 1e-8', matClose(reconstruct(r), want, 1e-8),
    `maxDiff=${Math.max(...reconstruct(r).map((v, i) => Math.abs(v - want[i]))).toExponential(2)}`);
  ok('general F: finite', r.scale.every(Number.isFinite) && r.quat.every(Number.isFinite));
}

// ── clamp (applied on F's singular values) ────────────────────
{
  const hi = M.coupleMpmSplat([20, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0, 1], S0);
  ok('clamp: sigma 20 -> 10 (scale x = 10 * s0x)', close(hi.scale[0], 20, 1e-9) && hi.clampedAxes >= 1, `s=${hi.scale.join(',')} clamped=${hi.clampedAxes}`);
  const lo = M.coupleMpmSplat([0.01, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0, 1], S0);
  ok('clamp: sigma 0.01 -> 0.1', close(lo.scale[0], 0.2, 1e-9) && lo.clampedAxes >= 1, `s=${lo.scale.join(',')} clamped=${lo.clampedAxes}`);
}

// ── reflection ────────────────────────────────────────────────
{
  const r = M.coupleMpmSplat([-1, 0, 0, 0, 1, 0, 0, 0, 1], R0, S0);
  ok('reflection: flagged inverted', r.inverted === true);
  ok('reflection: corrected F = I, so Sigma\' = Sigma0', matClose(reconstruct(r), sigma0(R0, S0), 1e-9));
  ok('reflection: proper rotation', close(det3(M.quatToMat3(r.quat)), 1, 1e-9));
}

// ── determinism ───────────────────────────────────────────────
{
  const F = [1.3, 0.4, 0.1, -0.2, 0.8, 0.3, 0.05, -0.1, 1.6];
  const a = M.coupleMpmSplat(F, R0, S0);
  const b = M.coupleMpmSplat(F, R0, S0);
  ok('determinism: identical output', JSON.stringify(a) === JSON.stringify(b));
}



// ── E01-1: degenerate F must not collapse the splat ──────────
// svd3 used to return a zero U column for sig <= 1e-5, so the
// SIGMA_MIN clamp was defeated and the axis mapped to zero.
{
  const r = M.coupleMpmSplat([1, 0, 0, 0, 1, 0, 0, 0, 0], [0, 0, 0, 1], S0);
  const eig = M.eigSym3(reconstruct(r));
  const vals = sorted(eig.values);
  ok('E01-1: flat F keeps every splat axis positive', vals[0] > 0.01, `min=${vals[0]}`);
  ok('E01-1: clamped axis lands at SIGMA_MIN scale', close(vals[0], (0.1 * 4) ** 2, 0.01), `min=${vals[0]} expected ~0.16`);
  const rz = M.coupleMpmSplat([0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1], S0);
  const eigZ = M.eigSym3(reconstruct(rz));
  ok('E01-1: zero F still yields a positive splat', sorted(eigZ.values)[0] > 0.01,
    `min=${sorted(eigZ.values)[0]}`);
}

// ── E01-2: tiny splats still get their rotation ──────────────
// The absolute 1e-12 Jacobi skip left eigenvectors at identity
// for matrices at the 1e-14 scale.
{
  const th = Math.PI / 6;
  const c = Math.cos(th), s = Math.sin(th);
  const R = [c, -s, 0, s, c, 0, 0, 0, 1];
  const D = [3e-14, 0, 0, 0, 1e-14, 0, 0, 0, 2e-14];
  const A = matMul(matMul(R, D), transpose(R));
  const eig = M.eigSym3(A);
  const rec = matMul(matMul(eig.vectors, [eig.values[0], 0, 0, 0, eig.values[1], 0, 0, 0, eig.values[2]]), transpose(eig.vectors));
  ok('E01-2: tiny matrix reconstructs from its eigendecomposition', matClose(rec, A, 1e-27));
  const offDiag = Math.max(Math.abs(eig.vectors[1]), Math.abs(eig.vectors[3]));
  ok('E01-2: tiny matrix eigenvectors are rotated, not identity', offDiag > 0.1, `off=${offDiag}`);
}

// ── E01-3/-4: quaternion defense + canonical eigen order ─────
{
  const refl = M.mat3ToQuat([1, 0, 0, 0, 1, 0, 0, 0, -1]);
  ok('E01-3: reflection input yields a finite unit quaternion',
    refl.every(Number.isFinite) && Math.abs(Math.hypot(...refl) - 1) < 1e-9, `q=${refl}`);
  const nan = M.mat3ToQuat([Number.NaN, 0, 0, 0, 1, 0, 0, 0, 1]);
  ok('E01-3: NaN input yields the identity quaternion',
    nan[0] === 0 && nan[1] === 0 && nan[2] === 0 && nan[3] === 1, `q=${nan}`);
  const e = M.eigSym3([2, 0, 0, 0, 5, 0, 0, 0, 3]);
  let signsOk = true;
  for (let col = 0; col < 3; col++) {
    const c = [e.vectors[col], e.vectors[3 + col], e.vectors[6 + col]];
    const lead = c.reduce((acc, x) => (Math.abs(x) > Math.abs(acc) ? x : acc), c[0]);
    if (lead < 0) signsOk = false;
  }
  ok('E01-4: eigenvector signs are canonical (largest component positive)',
    signsOk && e.values[0] === 2 && e.values[1] === 5 && e.values[2] === 3,
    `values=${e.values} vectors=${e.vectors}`);
}

// ── E01-4 (fix-20261214): a non-diagonal case where the sign
// actually flips. The diagonal case above cannot distinguish
// the canonicalization (the raw Jacobi vectors are already
// canonical there). The matrix below was measured against the
// pre-canonicalization form (probe on the current tree,
// 2026-12-14): its column 1 comes back with lead component
// -0.6026, so the sign check below FAILS there and passes only
// once E01-4's canonicalization is in place. The eigenvalues
// are well separated (2.64, -0.71, -1.29), so this is not a
// near-tie artifact. The reconstruction (the covariance the
// column represents) is unchanged by the flip. This is also
// the shape of the discontinuity the 2026-12-14 declaration
// records: when two components of a column nearly tie in
// magnitude, a tiny input change swaps which component leads
// and the column's sign flips.
{
  const A = [1.536872, 1.117739, -1.113999, 1.117739, -0.470798, -0.844642, -1.113999, -0.844642, -0.425688];
  const e = M.eigSym3(A);
  let signsOk = true;
  for (let col = 0; col < 3; col++) {
    const cc = [e.vectors[col], e.vectors[3 + col], e.vectors[6 + col]];
    const lead = cc.reduce((acc, x) => (Math.abs(x) > Math.abs(acc) ? x : acc), cc[0]);
    if (lead < 0) signsOk = false;
  }
  ok('E01-4: non-diagonal eigenvector signs are canonical (a column actually flips)',
    signsOk, `vectors=${e.vectors}`);
  const rec = matMul(matMul(e.vectors, [e.values[0], 0, 0, 0, e.values[1], 0, 0, 0, e.values[2]]), transpose(e.vectors));
  ok('E01-4: non-diagonal reconstruction is unchanged by the flip', matClose(rec, A, 1e-9));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
