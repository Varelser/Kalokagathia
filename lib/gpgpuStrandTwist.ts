/**
 * gpgpuStrandTwist.ts — E03-S2a: Cosserat torsional-sector twin.
 *
 * The twist degree of freedom for the strand bundle of
 * lib/gpgpuStrandXpbd.ts, implemented as its own module so the
 * S1a twin stays untouched. Each particle carries a scalar twist
 * angle phi — the rotation of the material frame against the
 * parallel-transported (Bishop) frame, the discrete definition of
 * Bergou et al. (2008) — and the dynamics are the torsional sector
 * of the Cosserat rod (Spillmann & Teschner 2007):
 *
 *   J * phi''_i = (GJ / L) * (phi_{i+1} - 2 phi_i + phi_{i-1})
 *
 * with the root pinned (phi_0 = 0) and an applied torque at the
 * tip. The sector is deliberately DECOUPLED from the position
 * chain: bending does not generate twist and twist does not move
 * positions. Bend-twist coupling is out of scope for this twin
 * (see the design record's equivalence statement); the rendering
 * frames are built separately (Bishop interpolation, E03-S2b),
 * where this phi serves as the material rotation.
 *
 * Deterministic: fixed dt, fixed substep count, index-order
 * updates, no random inputs.
 */

export interface StrandTwistParams {
  /** Number of strands (mirrors the position bundle's shape). */
  strandCount: number;
  /** Particles per strand, including the pinned root (>= 2). */
  particlesPerStrand: number;
  /** Segment length L (same as the position bundle's). */
  segmentLength: number;
  /** Torsional rigidity GJ. */
  torsionalRigidity: number;
  /** Rotational inertia J per particle. */
  particleInertia: number;
  /** Substeps per step. */
  substeps: number;
}

export const STRAND_TWIST_DEFAULTS: StrandTwistParams = {
  strandCount: 1,
  particlesPerStrand: 9,
  segmentLength: 10,
  torsionalRigidity: 1000,
  particleInertia: 1.0,
  substeps: 4,
};

export interface StrandTwistInput {
  /** Torque applied at every strand's tip particle. */
  tipTorque: number;
  /** Angular-velocity damping applied once per step: w *= (1 - damping). */
  damping: number;
}

export interface StrandTwistState {
  params: StrandTwistParams;
  /** Particle count across all strands. */
  count: number;
  /** Twist angles (radians), one per particle. */
  phi: Float32Array;
  /** Angular velocities, one per particle. */
  omega: Float32Array;
  /** Per-strand first particle index. */
  strandStart: Int32Array;
}

/** Create a twist state at rest (all angles and velocities zero). */
export function createStrandTwist(
  params: Partial<StrandTwistParams> = {},
): StrandTwistState {
  const p: StrandTwistParams = { ...STRAND_TWIST_DEFAULTS, ...params };
  const per = Math.max(2, Math.floor(p.particlesPerStrand));
  const strands = Math.max(1, Math.floor(p.strandCount));
  const count = strands * per;
  const strandStart = new Int32Array(strands);
  for (let s = 0; s < strands; s++) strandStart[s] = s * per;
  return {
    params: p,
    count,
    phi: new Float32Array(count),
    omega: new Float32Array(count),
    strandStart,
  };
}

/** Set a strand's twist profile directly (scenario setup). */
export function setStrandTwistProfile(
  state: StrandTwistState,
  s: number,
  values: ArrayLike<number>,
): void {
  const per = Math.max(2, Math.floor(state.params.particlesPerStrand));
  const start = state.strandStart[s];
  for (let k = 0; k < per; k++) {
    state.phi[start + k] = values[k] ?? 0;
    state.omega[start + k] = 0;
  }
}

/** Advance the twist state by one step of dt seconds. */
export function stepStrandTwist(
  state: StrandTwistState,
  input: StrandTwistInput,
  dt: number,
): void {
  const p = state.params;
  const { phi, omega } = state;
  const per = Math.max(2, Math.floor(p.particlesPerStrand));
  const substeps = Math.max(1, Math.floor(p.substeps));
  const dtSub = dt / substeps;
  const k = p.torsionalRigidity / p.segmentLength; // segment stiffness GJ/L
  const invJ = 1 / Math.max(p.particleInertia, 1e-9);
  const accel = new Float32Array(per);

  for (let sub = 0; sub < substeps; sub++) {
    for (let s = 0; s < state.strandStart.length; s++) {
      const start = state.strandStart[s];
      for (let i = 1; i < per; i++) {
        const below = phi[start + i - 1];
        const here = phi[start + i];
        let torque = k * (below - here);
        if (i < per - 1) torque += k * (phi[start + i + 1] - here);
        if (i === per - 1) torque += input.tipTorque;
        accel[i] = torque * invJ;
      }
      for (let i = 1; i < per; i++) {
        omega[start + i] += accel[i] * dtSub;
        phi[start + i] += omega[start + i] * dtSub;
      }
      // Root stays pinned.
      phi[start] = 0;
      omega[start] = 0;
    }
  }
  if (input.damping > 0) {
    const keep = 1 - input.damping;
    for (let i = 0; i < omega.length; i++) omega[i] *= keep;
  }
}

/** Tip twist angle of strand s (radians). */
export function strandTipTwist(state: StrandTwistState, s: number): number {
  const per = Math.max(2, Math.floor(state.params.particlesPerStrand));
  return state.phi[state.strandStart[s] + per - 1];
}

/** Twist angle of particle k of strand s. */
export function strandTwistAt(state: StrandTwistState, s: number, k: number): number {
  return state.phi[state.strandStart[s] + k];
}

/** True when every angle and velocity is finite. */
export function strandTwistAllFinite(state: StrandTwistState): boolean {
  for (let i = 0; i < state.count; i++) {
    if (!Number.isFinite(state.phi[i]) || !Number.isFinite(state.omega[i])) return false;
  }
  return true;
}

/** FNV-1a hash over the twist bytes, for determinism checks. */
export function strandTwistHash(state: StrandTwistState): string {
  const bytes = new Uint8Array(
    state.phi.buffer, state.phi.byteOffset, state.phi.byteLength,
  );
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
