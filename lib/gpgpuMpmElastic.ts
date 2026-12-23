// U5-1 stage 1, step 4 — the common elastic part: fixed
// corotational elasticity as a standalone, reusable part.
//
// Determination (determination-u51-stage1-20261222.md item
// 3, answer-534's boundary): the common elastic computation
// is held as a part in U5-1 — U5-2 uses fixed corotational
// elasticity as an internal part for snow — while whether
// pure elasticity is PUBLISHED as a material preset is not
// decided in stage 1. This module is therefore a part, not
// a preset: nothing in the shipped solver paths calls it,
// and the sand path (dpv=6, Hencky elasticity inside
// mpmConstitutiveStep) is untouched. Its verification is
// scripts/u51-mpm-materials.test.mjs (verification B).
//
// The law (the PoC jelly / Stomakhin-form fixed corotational
// model): with the polar decomposition F = R * S (R the
// rotation from the SVD of F, as in svd3),
//   Psi(F) = mu * ||F - R||_F^2 + (lambda / 2) * (J - 1)^2
//   P      = 2*mu*(F - R) + lambda*(J - 1) * cof(F)
//   tau    = P * F^T          (Kirchhoff stress)
// where J = det F and cof(F) = J * F^-T is formed from the
// SVD as U diag(s1*s2, s0*s2, s0*s1) V^T, so no inverse is
// ever formed. Matrices are row-major number[9], the
// gpgpuMpm.ts convention.
//
// Domain note: the model is stated for J > 0 (the regime
// the solver's log-strain path also assumes). The cofactor
// form keeps every returned value finite for degenerate F,
// and the result reports J so a caller can judge inversion
// or degeneracy itself — this part takes no policy on it
// (the disposition for inverted / degenerate states is an
// open item of the elastic-preset question, not of the part).

import { svd3 } from './gpgpuMpm';

export interface MpmElasticResult {
  /** First Piola stress P (row-major 3x3). */
  P: number[];
  /** Kirchhoff stress tau = P * F^T (row-major 3x3,
   *  symmetric). */
  tau: number[];
  /** The polar rotation R (row-major 3x3). */
  R: number[];
  /** det F. */
  J: number;
  /** Elastic energy density Psi. */
  energy: number;
}

function mul3(A: readonly number[], B: readonly number[]): number[] {
  const out = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += A[r * 3 + k] * B[k * 3 + c];
      out[r * 3 + c] = sum;
    }
  }
  return out;
}

function transpose3(A: readonly number[]): number[] {
  return [
    A[0], A[3], A[6],
    A[1], A[4], A[7],
    A[2], A[5], A[8],
  ];
}

function det3(F: readonly number[]): number {
  return (
    F[0] * (F[4] * F[8] - F[5] * F[7])
    - F[1] * (F[3] * F[8] - F[5] * F[6])
    + F[2] * (F[3] * F[7] - F[4] * F[6])
  );
}

/** The polar rotation and cofactor of F from one SVD. */
function polarAndCofactor(F: readonly number[]): { R: number[]; cof: number[]; sig: [number, number, number] } {
  const { U, sig, V } = svd3(F);
  const Vt = transpose3(V);
  const R = mul3(U, Vt);
  // cof(F) = U diag(s1*s2, s0*s2, s0*s1) V^T
  const d = [sig[1] * sig[2], sig[0] * sig[2], sig[0] * sig[1]];
  const UD = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let k = 0; k < 3; k++) UD[r * 3 + k] = U[r * 3 + k] * d[k];
  }
  const cof = mul3(UD, Vt);
  return { R, cof, sig };
}

/** Elastic energy density of the fixed corotational law. */
export function mpmFixedCorotationalEnergy(
  F: readonly number[],
  mu: number,
  lambda: number,
): number {
  const { R } = polarAndCofactor(F);
  let fro = 0;
  for (let i = 0; i < 9; i++) {
    const d = F[i] - R[i];
    fro += d * d;
  }
  const J = det3(F);
  return mu * fro + 0.5 * lambda * (J - 1) * (J - 1);
}

/** Fixed corotational stress: P, Kirchhoff tau, the polar
 *  rotation, J and the energy density, from F and the two
 *  Lamé parameters (derived from E / nu by the caller, the
 *  ResolvedMpm derivation). */
export function mpmFixedCorotationalStress(
  F: readonly number[],
  mu: number,
  lambda: number,
): MpmElasticResult {
  const { R, cof } = polarAndCofactor(F);
  const J = det3(F);
  const P = Array.from({ length: 9 }, (_, i) => 2 * mu * (F[i] - R[i]) + lambda * (J - 1) * cof[i]);
  const tau = mul3(P, transpose3(F));
  let fro = 0;
  for (let i = 0; i < 9; i++) {
    const d = F[i] - R[i];
    fro += d * d;
  }
  return {
    P,
    tau,
    R,
    J,
    energy: mu * fro + 0.5 * lambda * (J - 1) * (J - 1),
  };
}
