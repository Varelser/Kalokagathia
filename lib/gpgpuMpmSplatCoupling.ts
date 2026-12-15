// E01-S1R — MPM x 3DGS coupling (twin side), EXACT covariance form.
// Design: expanded-ruler/e01-s0-coupling-design-20261202.md §7
// (revision of the S1 polar form, settled 2026-12-02).
//
//   Sigma0 = R0 diag(s0^2) R0^T
//   Sigma' = F_c Sigma0 F_c^T,  (R', s') from eig(Sigma')
//   F_c = U diag(clamp(sigma)) V^T  — the S1 protection semantics
//   kept on F itself: singular values clamped to
//   [MPM_SPLAT_SIGMA_MIN, MPM_SPLAT_SIGMA_MAX]; an inverted F
//   (det < 0) is corrected by flipping the U column of the smallest
//   singular value before reconstruction. Where neither protection
//   fires, Sigma' is the exact PhysGaussian covariance evolution.
//
// Decomposition of F uses the MPM twin's svd3 (imported). The
// symmetric eigendecomposition of Sigma' is a classical Jacobi
// solver with a fixed sweep count, mirroring svd3's arithmetic.
// Output matches the WP7 supply form (scale + quaternion).

import { svd3 } from './gpgpuMpm';

export const MPM_SPLAT_SIGMA_MIN = 0.1;
export const MPM_SPLAT_SIGMA_MAX = 10;

export interface MpmSplatCoupling {
  quat: [number, number, number, number];
  scale: [number, number, number];
  clampedAxes: number;
  inverted: boolean;
}

type Mat3 = number[]; // row-major number[9]

function mat3Multiply(a: Mat3, b: Mat3): Mat3 {
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

function mat3Transpose(a: Mat3): Mat3 {
  return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
}

function mat3Det(a: Mat3): number {
  return (
    a[0] * (a[4] * a[8] - a[5] * a[7]) -
    a[1] * (a[3] * a[8] - a[5] * a[6]) +
    a[2] * (a[3] * a[7] - a[4] * a[6])
  );
}

export function quatToMat3(q: readonly [number, number, number, number]): Mat3 {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

export function mat3ToQuat(m: Mat3): [number, number, number, number] {
  // Input defense (E01-3): a non-orthonormal or non-finite
  // matrix (reflection, scaling, NaN) used to push negative
  // values into the branch square roots and return a NaN
  // quaternion. Non-finite input now yields the identity, the
  // roots are clamped at zero, and the result is normalized
  // (a zero / non-finite norm also falls back to identity).
  // Proper rotations are unaffected.
  for (let i = 0; i < 9; i++) {
    if (!Number.isFinite(m[i])) return [0, 0, 0, 1];
  }
  const trace = m[0] + m[4] + m[8];
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = Math.sqrt(Math.max(0, trace + 1)) * 2;
    w = 0.25 * s;
    x = (m[7] - m[5]) / s;
    y = (m[2] - m[6]) / s;
    z = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(Math.max(0, 1 + m[0] - m[4] - m[8])) * 2;
    w = (m[7] - m[5]) / s;
    x = 0.25 * s;
    y = (m[1] + m[3]) / s;
    z = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(Math.max(0, 1 + m[4] - m[0] - m[8])) * 2;
    w = (m[2] - m[6]) / s;
    x = (m[1] + m[3]) / s;
    y = 0.25 * s;
    z = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(Math.max(0, 1 + m[8] - m[0] - m[4])) * 2;
    w = (m[3] - m[1]) / s;
    x = (m[2] + m[6]) / s;
    y = (m[5] + m[7]) / s;
    z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w);
  if (!(n > 1e-12) || !Number.isFinite(n)) return [0, 0, 0, 1];
  let q: [number, number, number, number] = [x / n, y / n, z / n, w / n];
  if (q[3] < 0) q = [-q[0], -q[1], -q[2], -q[3]];
  return q;
}

/** Classical Jacobi eigendecomposition of a symmetric 3x3.
 *  Returns eigenvalues and the eigenvector matrix (columns). */
export function eigSym3(Ain: Mat3): { values: [number, number, number]; vectors: Mat3 } {
  const a = [...Ain];
  const v: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const pairs: Array<[number, number]> = [[0, 1], [0, 2], [1, 2]];
  for (let sweep = 0; sweep < 10; sweep++) {
    for (const [p, q] of pairs) {
      const apq = a[p * 3 + q];
      const app = a[p * 3 + p];
      const aqq = a[q * 3 + q];
      // Scale-relative skip (E01-2): the absolute 1e-12 threshold
      // skipped every rotation for a tiny splat (all off-diagonals
      // below it), leaving the eigenvectors at the identity
      // regardless of the matrix's actual anisotropy. The Jacobi
      // criterion is relative to the diagonal pair it annihilates.
      if (Math.abs(apq) <= 1e-12 * Math.sqrt(Math.abs(app * aqq))) continue;
      const tau = (aqq - app) / (2 * apq);
      const t = tau >= 0
        ? 1 / (tau + Math.sqrt(1 + tau * tau))
        : -1 / (-tau + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;
      // A <- J^T A J with J the (p,q) rotation zeroing a[p][q]:
      // columns first (A J), then rows (J^T .).
      for (let r = 0; r < 3; r++) {
        const arp = a[r * 3 + p], arq = a[r * 3 + q];
        a[r * 3 + p] = c * arp - s * arq;
        a[r * 3 + q] = s * arp + c * arq;
      }
      for (let cc = 0; cc < 3; cc++) {
        const apc = a[p * 3 + cc], aqc = a[q * 3 + cc];
        a[p * 3 + cc] = c * apc - s * aqc;
        a[q * 3 + cc] = s * apc + c * aqc;
      }
      // V <- V J (accumulate eigenvectors in the columns).
      for (let r = 0; r < 3; r++) {
        const vrp = v[r * 3 + p], vrq = v[r * 3 + q];
        v[r * 3 + p] = c * vrp - s * vrq;
        v[r * 3 + q] = s * vrp + c * vrq;
      }
    }
  }
  // Canonical signs (E01-4): Jacobi leaves each eigenvector's
  // sign arbitrary; fix it by making the vector's
  // largest-|component| entry positive (first such entry wins
  // ties). The axis ORDER is deliberately not canonicalized
  // here: the coupling's contract (see the diagonal-stretch
  // case in the dedicated test) is that a diagonal Sigma'
  // presents its axes in x/y/z order, and a size sort would
  // permute the (quat, scale) representation. Permutation
  // continuity across eigenvalue crossings needs a stateful
  // reference and is out of scope for this stateless helper.
  const vecs: Mat3 = [...v];
  for (let col = 0; col < 3; col++) {
    const bx = vecs[col];
    const by = vecs[3 + col];
    const bz = vecs[6 + col];
    const ay = Math.abs(by);
    const az = Math.abs(bz);
    let lead = bx;
    if (ay > Math.abs(lead)) lead = by;
    if (az > Math.abs(lead)) lead = bz;
    if (lead < 0) {
      vecs[col] = -bx;
      vecs[3 + col] = -by;
      vecs[6 + col] = -bz;
    }
  }
  return { values: [a[0], a[4], a[8]], vectors: vecs };
}

export function coupleMpmSplat(
  F: readonly number[],
  restQuat: readonly [number, number, number, number],
  restScale: readonly [number, number, number],
): MpmSplatCoupling {
  const sv = svd3(F);
  const U = [...sv.U];
  const sig = sv.sig;
  const inverted = mat3Det([...F]) < 0;
  if (inverted) {
    let minIdx = 0;
    for (let i = 1; i < 3; i++) if (sig[i] < sig[minIdx]) minIdx = i;
    for (let r = 0; r < 3; r++) U[r * 3 + minIdx] = -U[r * 3 + minIdx];
  }
  let clampedAxes = 0;
  const clamped: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const c = Math.min(MPM_SPLAT_SIGMA_MAX, Math.max(MPM_SPLAT_SIGMA_MIN, sig[i]));
    if (c !== sig[i]) clampedAxes++;
    clamped[i] = c;
  }
  // F_c = U diag(clamped) V^T
  const UD: Mat3 = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let cc = 0; cc < 3; cc++) UD[r * 3 + cc] = U[r * 3 + cc] * clamped[cc];
  }
  const Fc = mat3Multiply(UD, mat3Transpose(sv.V));
  // Sigma0 = R0 diag(s0^2) R0^T ; Sigma' = Fc Sigma0 Fc^T
  const R0 = quatToMat3(restQuat);
  const D0: Mat3 = [
    restScale[0] * restScale[0], 0, 0,
    0, restScale[1] * restScale[1], 0,
    0, 0, restScale[2] * restScale[2],
  ];
  const Sigma0 = mat3Multiply(mat3Multiply(R0, D0), mat3Transpose(R0));
  let SigmaP = mat3Multiply(mat3Multiply(Fc, Sigma0), mat3Transpose(Fc));
  // Symmetrize against rounding (the product is symmetric in exact
  // arithmetic; averaging keeps the eigensolver on its premise).
  const St = mat3Transpose(SigmaP);
  SigmaP = SigmaP.map((val, i) => 0.5 * (val + St[i]));
  const eig = eigSym3(SigmaP);
  const scale: [number, number, number] = [
    Math.sqrt(Math.max(0, eig.values[0])),
    Math.sqrt(Math.max(0, eig.values[1])),
    Math.sqrt(Math.max(0, eig.values[2])),
  ];
  let Rp = eig.vectors;
  if (mat3Det(Rp) < 0) {
    // Eigensolver handedness: flip the smallest axis (the
    // covariance is unchanged; the rotation becomes proper).
    let minIdx = 0;
    for (let i = 1; i < 3; i++) if (eig.values[i] < eig.values[minIdx]) minIdx = i;
    Rp = [...Rp];
    for (let r = 0; r < 3; r++) Rp[r * 3 + minIdx] = -Rp[r * 3 + minIdx];
  }
  return { quat: mat3ToQuat(Rp), scale, clampedAxes, inverted };
}
