// E05-S1a — phase transition twin: temperature field -> per-particle
// phase (melt fraction) -> behaviour switch. Solver-agnostic CPU
// reference for the melting-wax phase decision (Showcase E05 layer 1,
// first half: the solid->liquid switch must happen reproducibly at a
// temperature threshold).
//
// Phase model (enthalpy method, minimal form): each particle carries a
// temperature T and a melt fraction phi in [0, 1]. T relaxes toward the
// sampled field temperature at rate `heatRate`. At the transition
// temperature the temperature is pinned and the excess heat is
// integrated into phi against the latent heat L; phi must traverse the
// full interval before T moves on. The switch therefore completes when
// the latent heat has been supplied, not when the threshold is first
// crossed, and oscillation around the threshold only moves phi back
// and forth (no label flapping).
//
// Behaviour resolution: anchor weight w = 1 - phi (a solid particle
// holds its shape, a liquid one does not), and the liquid damping rate
// scales with phi and the viscosity parameter. Anchors belong to the
// solid skeleton: while phi INCREASES (melting) they stay where the
// skeleton is; while phi DECREASES (solidifying) they re-form at the
// particle's current position — wax sets in the shape it currently
// has, it does not climb back into its pre-melt shape.
//
// The dynamics here are a minimal demonstration harness (anchors +
// short-range repulsion + floor), NOT a product solver; carrier
// connection (MPM first candidate) is a later unit. No heat conduction
// between particles: the field drives each particle independently.
//
// Design: expanded-ruler/e05-s1a-phase-transition-design-20261202.md

export interface PhaseBodyParams {
  countX: number;
  countY: number;
  countZ: number;
  spacing: number;
  meltTemperature: number;
  heatRate: number; // 1/s, field -> particle temperature relaxation
  latentHeat: number; // temperature-equivalent energy for phi 0 -> 1
  initialTemperature: number;
  gravityY: number;
  viscosity: number; // 0..1, liquid damping tier
  anchorStiffness: number; // 0..1, solid shape-holding weight at phi = 0
  repulsionStiffness: number; // gain of the liquid pressure force (soft-particle DEM, no friction)
  floorFriction: number; // 1/s, tangential damping rate on floor contact
  substeps: number;
}

export const PHASE_BODY_DEFAULTS: PhaseBodyParams = {
  countX: 3,
  countY: 8,
  countZ: 3,
  spacing: 10,
  meltTemperature: 1.0,
  heatRate: 1.2,
  latentHeat: 2.0,
  initialTemperature: 0.2,
  gravityY: -240,
  viscosity: 0.5,
  anchorStiffness: 1.0,
  repulsionStiffness: 2.0,
  floorFriction: 3.0,
  substeps: 4,
};

export type PhaseFieldSampler = (x: number, y: number, z: number) => number;

export interface PhaseBodyState {
  params: PhaseBodyParams;
  count: number;
  positions: Float32Array;
  velocities: Float32Array;
  anchors: Float32Array;
  temperatures: Float32Array;
  melt: Float32Array;
  stepCount: number;
}

export function createPhaseBody(params: Partial<PhaseBodyParams> = {}): PhaseBodyState {
  const p: PhaseBodyParams = { ...PHASE_BODY_DEFAULTS, ...params };
  const count = p.countX * p.countY * p.countZ;
  const positions = new Float32Array(count * 3);
  const anchors = new Float32Array(count * 3);
  const velocities = new Float32Array(count * 3);
  const temperatures = new Float32Array(count);
  const melt = new Float32Array(count);
  const r = p.spacing / 2;
  let i = 0;
  for (let iy = 0; iy < p.countY; iy++) {
    for (let iz = 0; iz < p.countZ; iz++) {
      for (let ix = 0; ix < p.countX; ix++) {
        const o = i * 3;
        positions[o] = (ix - (p.countX - 1) / 2) * p.spacing;
        positions[o + 1] = r + iy * p.spacing;
        positions[o + 2] = (iz - (p.countZ - 1) / 2) * p.spacing;
        anchors[o] = positions[o];
        anchors[o + 1] = positions[o + 1];
        anchors[o + 2] = positions[o + 2];
        temperatures[i] = p.initialTemperature;
        i++;
      }
    }
  }
  return { params: p, count, positions, velocities, anchors, temperatures, melt, stepCount: 0 };
}

// One substep of the enthalpy bookkeeping for a single particle.
// Returns the new [T, phi]; the caller detects the phi -> 0 crossing
// for anchor re-capture.
function stepPhaseScalar(
  T: number,
  phi: number,
  fieldT: number,
  meltT: number,
  a: number,
  latentHeat: number,
): [number, number] {
  if (!(latentHeat > 0)) {
    // Zero / invalid latent heat (E05S1A-2): nothing pins T at
    // meltT and every division below would blow up, so the
    // enthalpy bookkeeping degenerates to its L -> 0 limit: T
    // follows the drive directly and phi snaps to the side T
    // lands on (unchanged when T lands exactly on meltT).
    const target = T + (fieldT - T) * a;
    if (target > meltT) return [target, 1];
    if (target < meltT) return [target, 0];
    return [target, phi];
  }
  if (phi > 0 && phi < 1) {
    // In transition: T pinned, the drive moves phi.
    const q = (fieldT - meltT) * a;
    let next = phi + q / latentHeat;
    if (next >= 1) {
      const leftover = (next - 1) * latentHeat;
      return [meltT + leftover, 1];
    }
    if (next <= 0) {
      const leftover = next * latentHeat; // negative
      return [meltT + leftover, 0];
    }
    return [meltT, next];
  }
  const drive = (fieldT - T) * a;
  const target = T + drive;
  // Boundary (E05S1A-1): T <= meltT, not T < meltT — with strict
  // inequalities a particle sitting exactly at meltT with phi = 0
  // (or phi = 1, below) never enters the transition branch and
  // stays phase-locked while the field drives it across.
  if (phi === 0 && T <= meltT && target > meltT) {
    const overshoot = target - meltT;
    const next = overshoot / latentHeat;
    if (next >= 1) return [meltT + (next - 1) * latentHeat, 1];
    return [meltT, next];
  }
  if (phi === 1 && T >= meltT && target < meltT) {
    const overshoot = target - meltT; // negative
    const next = 1 + overshoot / latentHeat;
    if (next <= 0) return [meltT + next * latentHeat, 0];
    return [meltT, next];
  }
  return [target, phi];
}

export function stepPhaseBody(
  state: PhaseBodyState,
  sampler: PhaseFieldSampler,
  dt: number,
): void {
  const p = state.params;
  const sub = Math.max(1, Math.floor(p.substeps));
  const h = dt / sub;
  const a = 1 - Math.exp(-p.heatRate * h);
  const radius = p.spacing / 2;
  const { positions, velocities, anchors, temperatures, melt } = state;
  const n = state.count;

  for (let s = 0; s < sub; s++) {
    // Phase update.
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const fieldT = sampler(positions[o], positions[o + 1], positions[o + 2]);
      const wasPhi = melt[i];
      const [nextT, nextPhi] = stepPhaseScalar(
        temperatures[i], wasPhi, fieldT, p.meltTemperature, a, p.latentHeat,
      );
      temperatures[i] = nextT;
      melt[i] = nextPhi;
      if (nextPhi < wasPhi) {
        // Solidifying: the skeleton re-forms at the current position.
        anchors[o] = positions[o];
        anchors[o + 1] = positions[o + 1];
        anchors[o + 2] = positions[o + 2];
      }
    }
    // Gravity + liquid damping.
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      velocities[o + 1] += p.gravityY * h;
      const dampRate = (0.1 + 5.0 * p.viscosity) * melt[i];
      if (dampRate > 0) {
        const d = Math.exp(-dampRate * h);
        velocities[o] *= d;
        velocities[o + 1] *= d;
        velocities[o + 2] *= d;
      }
    }
    // Liquid pressure: soft-particle central force inside the
    // interaction radius (no friction — the melt cannot hold a heap
    // the way a locked lattice of hard particles would). The pair
    // weight is the symmetric mean of the two melt fractions, so the
    // impulses are equal and opposite and the pair force conserves
    // momentum (E05S1A-3: the earlier per-side weighting by melt[i] /
    // melt[j] did not). For equal melt fractions the weight reduces
    // to that fraction, as before.
    {
      const r0 = p.spacing * 1.05;
      for (let i = 0; i < n; i++) {
        if (melt[i] <= 0) continue;
        const oi = i * 3;
        for (let j = i + 1; j < n; j++) {
          if (melt[j] <= 0) continue;
          const oj = j * 3;
          const dx = positions[oj] - positions[oi];
          const dy = positions[oj + 1] - positions[oi + 1];
          const dz = positions[oj + 2] - positions[oi + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= r0 * r0 || d2 === 0) continue;
          const d = Math.sqrt(d2);
          const w = 0.5 * (melt[i] + melt[j]);
          const f = (p.repulsionStiffness * 240 * (r0 - d)) / d;
          const fx = dx * f;
          const fy = dy * f;
          const fz = dz * f;
          velocities[oi] -= fx * w * h;
          velocities[oi + 1] -= fy * w * h;
          velocities[oi + 2] -= fz * w * h;
          velocities[oj] += fx * w * h;
          velocities[oj + 1] += fy * w * h;
          velocities[oj + 2] += fz * w * h;
        }
      }
    }
    // Integration.
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      positions[o] += velocities[o] * h;
      positions[o + 1] += velocities[o + 1] * h;
      positions[o + 2] += velocities[o + 2] * h;
    }
    // Anchors (solid shape holding), weight (1 - phi).
    for (let i = 0; i < n; i++) {
      const w = p.anchorStiffness * (1 - melt[i]);
      if (w <= 0) continue;
      const o = i * 3;
      positions[o] += (anchors[o] - positions[o]) * w;
      positions[o + 1] += (anchors[o + 1] - positions[o + 1]) * w;
      positions[o + 2] += (anchors[o + 2] - positions[o + 2]) * w;
      const keep = 1 - w;
      velocities[o] *= keep;
      velocities[o + 1] *= keep;
      velocities[o + 2] *= keep;
    }
    // Floor.
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      if (positions[o + 1] < radius) {
        positions[o + 1] = radius;
        if (velocities[o + 1] < 0) velocities[o + 1] = 0;
        const fr = Math.exp(-p.floorFriction * h);
        velocities[o] *= fr;
        velocities[o + 2] *= fr;
      }
    }
  }
  state.stepCount++;
}

export function phaseMeltFractionAt(state: PhaseBodyState, index: number): number {
  return state.melt[index];
}

export function phaseLabelAt(state: PhaseBodyState, index: number): 'solid' | 'mushy' | 'liquid' {
  const phi = state.melt[index];
  if (phi <= 0) return 'solid';
  if (phi >= 1) return 'liquid';
  return 'mushy';
}

export function phaseBodyMeanHeight(state: PhaseBodyState): number {
  let sum = 0;
  for (let i = 0; i < state.count; i++) sum += state.positions[i * 3 + 1];
  return sum / state.count;
}

export function phaseBodyAllFinite(state: PhaseBodyState): boolean {
  for (let i = 0; i < state.positions.length; i++) {
    if (!Number.isFinite(state.positions[i])) return false;
  }
  return true;
}

export function phaseBodyHash(state: PhaseBodyState): number {
  let hash = 2166136261 >>> 0;
  const mix = (v: number) => {
    hash ^= (v | 0) & 0xffff;
    hash = Math.imul(hash, 16777619);
    // High half (E05S1A-4): the old second fold took bits 8-15
    // again ((v >>> 8) & 0xff), so bits 16+ never entered the
    // hash and values differing only up there collided.
    hash ^= ((v | 0) >>> 16) & 0xffff;
    hash = Math.imul(hash, 16777619);
  };
  for (let i = 0; i < state.positions.length; i++) mix(Math.round(state.positions[i] * 4096));
  for (let i = 0; i < state.count; i++) mix(Math.round(state.melt[i] * 1048576));
  for (let i = 0; i < state.count; i++) mix(Math.round(state.temperatures[i] * 1048576));
  return hash >>> 0;
}
