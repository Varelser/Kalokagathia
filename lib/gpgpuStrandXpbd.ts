/**
 * gpgpuStrandXpbd.ts — E03-S1a: XPBD chain twin for strand bundles.
 *
 * A CPU reference ("twin") for one-dimensional strand dynamics:
 * each strand is a chain of particles joined by XPBD distance
 * constraints (stretch) and skip-one joint-distance constraints
 * (bending), with the root particle pinned. Wind follows the
 * product's own definition — a global wind vector modulated per
 * particle by lib/gpgpuWindVolume.ts windVolumeWeight when a wind
 * volume is supplied — and the compliance math reuses
 * lib/xpbdConstraints.ts (xpbdAlphaFromStiffness / xpbdAlphaTilde /
 * xpbdDeltaLambda) so the twin and the product speak the same XPBD.
 *
 * Scope (E03 stage 1, see the design record): no twist (stage 2),
 * no self-collision, no strand-strand interaction. Constraint
 * projection is sequential (Gauss-Seidel) in index order — the CPU
 * reference choice; the cloth mirror's Jacobi form is the GPU-side
 * variant and matching it is a tolerance question for the GPU
 * connection stage, not for this twin.
 *
 * Deterministic: fixed dt, fixed iteration counts, index-order
 * sweeps, no wall-clock or random inputs inside the step.
 */

import {
  xpbdAlphaFromStiffness,
  xpbdAlphaTilde,
  xpbdDeltaLambda,
} from './xpbdConstraints';
import { windVolumeWeight, type WindVolumeParams } from './gpgpuWindVolume';

export interface StrandBundleParams {
  /** Number of strands in the bundle. */
  strandCount: number;
  /** Particles per strand, including the pinned root (>= 2). */
  particlesPerStrand: number;
  /** Rest length of one segment. */
  segmentLength: number;
  /** Root grid spacing (roots lie on a square grid in the XZ plane). */
  rootSpacing: number;
  /** Root grid centre height (roots at y = rootY, strands hang -Y). */
  rootY: number;
  /** XPBD stiffness (0..1) of the adjacent distance constraints. */
  stretchStiffness: number;
  /** XPBD stiffness (0..1) of the skip-one joint-distance constraints. */
  bendStiffness: number;
  /** Substeps per step. */
  substeps: number;
  /** Constraint iterations per substep. */
  iterations: number;
  /** Velocity damping applied once per step: v *= (1 - damping). */
  damping: number;
}

export const STRAND_BUNDLE_DEFAULTS: StrandBundleParams = {
  strandCount: 64,
  particlesPerStrand: 9,
  segmentLength: 10,
  rootSpacing: 12,
  rootY: 0,
  stretchStiffness: 1.0,
  bendStiffness: 0.9,
  substeps: 4,
  iterations: 10,
  damping: 0.01,
};

export interface StrandWindInput {
  /** Global wind acceleration vector (scene units / s^2). */
  wind: [number, number, number];
  /** Optional localising volume; weight from windVolumeWeight. */
  volume?: WindVolumeParams | null;
  /** Gravity acceleration (scene units / s^2), applied as (0, g, 0). */
  gravityY: number;
}

export interface StrandBundleState {
  params: StrandBundleParams;
  /** Particle count across all strands. */
  count: number;
  /** Positions, xyz per particle. */
  positions: Float32Array;
  /** Positions at the start of the current substep. */
  prevPositions: Float32Array;
  /** Velocities, xyz per particle. */
  velocities: Float32Array;
  /** Inverse masses (0 for pinned roots). */
  invMasses: Float32Array;
  /** Per-strand first particle index. */
  strandStart: Int32Array;
  /** Solver scratch (E03S1A-3): the XPBD lambda arrays, kept
   *  on the state and reused across steps instead of being
   *  reallocated at every step. Lazily created by the stepper
   *  so hand-built states still work. */
  distLambda?: Float32Array;
  jointLambda?: Float32Array;
}

/** Create a bundle at rest: straight strands hanging from their roots. */
export function createStrandBundle(
  params: Partial<StrandBundleParams> = {},
): StrandBundleState {
  const p: StrandBundleParams = { ...STRAND_BUNDLE_DEFAULTS, ...params };
  // Parameter boundaries (E03S1A-2): a non-positive or non-finite
  // segmentLength would poison every constraint rest length and
  // the strain readout's division; fall back to the default.
  if (!Number.isFinite(p.segmentLength) || p.segmentLength <= 0) {
    p.segmentLength = STRAND_BUNDLE_DEFAULTS.segmentLength;
  }
  const per = Math.max(2, Math.floor(p.particlesPerStrand));
  const strands = Math.max(1, Math.floor(p.strandCount));
  const count = strands * per;
  const positions = new Float32Array(count * 3);
  const prevPositions = new Float32Array(count * 3);
  const velocities = new Float32Array(count * 3);
  const invMasses = new Float32Array(count);
  const strandStart = new Int32Array(strands);
  const side = Math.ceil(Math.sqrt(strands));
  for (let s = 0; s < strands; s++) {
    strandStart[s] = s * per;
    const gx = (s % side) - (side - 1) / 2;
    const gz = Math.floor(s / side) - (side - 1) / 2;
    const rx = gx * p.rootSpacing;
    const rz = gz * p.rootSpacing;
    for (let k = 0; k < per; k++) {
      const i = s * per + k;
      positions[i * 3] = rx;
      positions[i * 3 + 1] = p.rootY - k * p.segmentLength;
      positions[i * 3 + 2] = rz;
      invMasses[i] = k === 0 ? 0 : 1;
    }
  }
  prevPositions.set(positions);
  return { params: p, count, positions, prevPositions, velocities, invMasses, strandStart };
}

/** One distance-constraint projection; returns nothing, mutates positions. */
function solveDistance(
  state: StrandBundleState,
  i: number,
  j: number,
  rest: number,
  alphaTilde: number,
  lambda: Float32Array,
  lambdaIndex: number,
): void {
  const { positions, invMasses } = state;
  const wi = invMasses[i];
  const wj = invMasses[j];
  const denom = wi + wj;
  if (denom <= 0) return;
  const dx = positions[i * 3] - positions[j * 3];
  const dy = positions[i * 3 + 1] - positions[j * 3 + 1];
  const dz = positions[i * 3 + 2] - positions[j * 3 + 2];
  const len = Math.hypot(dx, dy, dz);
  if (!(len > 1e-12)) return;
  const c = len - rest;
  const dl = xpbdDeltaLambda(c, lambda[lambdaIndex], alphaTilde, denom);
  lambda[lambdaIndex] += dl;
  const nx = dx / len;
  const ny = dy / len;
  const nz = dz / len;
  positions[i * 3] += wi * dl * nx;
  positions[i * 3 + 1] += wi * dl * ny;
  positions[i * 3 + 2] += wi * dl * nz;
  positions[j * 3] -= wj * dl * nx;
  positions[j * 3 + 1] -= wj * dl * ny;
  positions[j * 3 + 2] -= wj * dl * nz;
}

/** Advance the bundle by one step of dt seconds. */
export function stepStrandBundle(
  state: StrandBundleState,
  input: StrandWindInput,
  dt: number,
): void {
  // Entry validation (E03S1A-1): the velocity reconstruction
  // divides by dtSub, so dt <= 0 or a non-finite dt would turn
  // every velocity into NaN. A non-positive step is a no-op.
  if (!Number.isFinite(dt) || dt <= 0) return;
  const p = state.params;
  const { positions, prevPositions, velocities, invMasses } = state;
  const substeps = Math.max(1, Math.floor(p.substeps));
  const iterations = Math.max(1, Math.floor(p.iterations));
  const dtSub = dt / substeps;
  const per = Math.max(2, Math.floor(p.particlesPerStrand));
  const segLen = p.segmentLength;
  const stretchAlphaTilde = xpbdAlphaTilde(xpbdAlphaFromStiffness(p.stretchStiffness), dtSub);
  const bendAlphaTilde = xpbdAlphaTilde(xpbdAlphaFromStiffness(p.bendStiffness), dtSub);
  // Scratch reuse (E03S1A-3): allocate once per state, not
  // once per step.
  if (!state.distLambda || state.distLambda.length !== state.count) {
    state.distLambda = new Float32Array(state.count);
  }
  if (!state.jointLambda || state.jointLambda.length !== state.count) {
    state.jointLambda = new Float32Array(state.count);
  }
  const distLambda = state.distLambda;
  const jointLambda = state.jointLambda;
  const [wx, wy, wz] = input.wind;
  const volume = input.volume ?? null;

  for (let sub = 0; sub < substeps; sub++) {
    // Predict.
    for (let i = 0; i < state.count; i++) {
      prevPositions[i * 3] = positions[i * 3];
      prevPositions[i * 3 + 1] = positions[i * 3 + 1];
      prevPositions[i * 3 + 2] = positions[i * 3 + 2];
      if (invMasses[i] === 0) continue;
      let ax = wx;
      let ay = wy + input.gravityY;
      let az = wz;
      if (volume) {
        const w = windVolumeWeight(
          positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], volume,
        );
        ax = wx * w;
        ay = wy * w + input.gravityY;
        az = wz * w;
      }
      velocities[i * 3] += ax * dtSub;
      velocities[i * 3 + 1] += ay * dtSub;
      velocities[i * 3 + 2] += az * dtSub;
      positions[i * 3] += velocities[i * 3] * dtSub;
      positions[i * 3 + 1] += velocities[i * 3 + 1] * dtSub;
      positions[i * 3 + 2] += velocities[i * 3 + 2] * dtSub;
    }
    // Solve.
    distLambda.fill(0);
    jointLambda.fill(0);
    for (let iter = 0; iter < iterations; iter++) {
      for (let s = 0; s < state.strandStart.length; s++) {
        const start = state.strandStart[s];
        for (let k = 0; k < per - 1; k++) {
          solveDistance(state, start + k, start + k + 1, segLen, stretchAlphaTilde, distLambda, start + k);
        }
        for (let k = 0; k < per - 2; k++) {
          solveDistance(state, start + k, start + k + 2, segLen * 2, bendAlphaTilde, jointLambda, start + k);
        }
      }
    }
    // Derive velocities.
    for (let i = 0; i < state.count; i++) {
      if (invMasses[i] === 0) {
        velocities[i * 3] = 0;
        velocities[i * 3 + 1] = 0;
        velocities[i * 3 + 2] = 0;
        continue;
      }
      velocities[i * 3] = (positions[i * 3] - prevPositions[i * 3]) / dtSub;
      velocities[i * 3 + 1] = (positions[i * 3 + 1] - prevPositions[i * 3 + 1]) / dtSub;
      velocities[i * 3 + 2] = (positions[i * 3 + 2] - prevPositions[i * 3 + 2]) / dtSub;
    }
  }
  // Damping boundary (E03S1A-2): keep is clamped to [0, 1] — an
  // out-of-range damping used to flip and amplify velocities
  // (damping > 1) or amplify them outright (damping < 0).
  const keep = Math.min(1, Math.max(0, 1 - p.damping));
  if (keep < 1) {
    for (let i = 0; i < velocities.length; i++) velocities[i] *= keep;
  }
}

/** Tip (last particle) position of strand s: [x, y, z]. */
export function strandTipPosition(state: StrandBundleState, s: number): [number, number, number] {
  const per = Math.max(2, Math.floor(state.params.particlesPerStrand));
  const i = state.strandStart[s] + per - 1;
  return [state.positions[i * 3], state.positions[i * 3 + 1], state.positions[i * 3 + 2]];
}

/** Root position of strand s: [x, y, z]. */
export function strandRootPosition(state: StrandBundleState, s: number): [number, number, number] {
  const i = state.strandStart[s];
  return [state.positions[i * 3], state.positions[i * 3 + 1], state.positions[i * 3 + 2]];
}

/** Maximum absolute segment strain |len - rest| / rest over the bundle. */
export function strandMaxStrain(state: StrandBundleState): number {
  const per = Math.max(2, Math.floor(state.params.particlesPerStrand));
  const rest = state.params.segmentLength;
  // Strain is a ratio over rest; an invalid rest has no strain
  // readout (creation sanitizes it, this guards hand-built state).
  if (!Number.isFinite(rest) || rest <= 0) return 0;
  let max = 0;
  for (let s = 0; s < state.strandStart.length; s++) {
    const start = state.strandStart[s];
    for (let k = 0; k < per - 1; k++) {
      const a = start + k;
      const b = a + 1;
      const len = Math.hypot(
        state.positions[a * 3] - state.positions[b * 3],
        state.positions[a * 3 + 1] - state.positions[b * 3 + 1],
        state.positions[a * 3 + 2] - state.positions[b * 3 + 2],
      );
      const strain = Math.abs(len - rest) / rest;
      if (strain > max) max = strain;
    }
  }
  return max;
}

/** True when every position component is finite. */
export function strandAllFinite(state: StrandBundleState): boolean {
  for (let i = 0; i < state.positions.length; i++) {
    if (!Number.isFinite(state.positions[i])) return false;
  }
  return true;
}

/** FNV-1a hash over the position bytes, for determinism checks. */
export function strandBundleHash(state: StrandBundleState): string {
  const bytes = new Uint8Array(
    state.positions.buffer, state.positions.byteOffset, state.positions.byteLength,
  );
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
