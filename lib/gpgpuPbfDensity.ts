/**
 * PBF density constraint — grammar and CPU twin
 * (SOLVER-PBF-DENSITY step 2).
 *
 * The density constraint of XP §5-23 in the XPBD form of
 * the shared nucleus (lib/xpbdConstraints.ts): one
 * constraint per particle,
 *
 *   C_i = ρ_i / ρ0 − 1,   ρ_i = Σ_j W(|p_i − p_j|, h)
 *
 * with unit particle mass. Per substep λ resets to zero,
 * every Δλ is computed from the substep's starting
 * positions (snapshot-Jacobi, the nucleus's order) through
 * the shared xpbdDeltaLambda, and the corrections are
 * applied together, scaled by the density solve's own
 * relaxation (calibrated separately from the cloth value —
 * see the calibration record).
 *
 * The kernels are the classic PBF pair, defined
 * independently of the product's SPH density (whose
 * w = 1 − q² form has a vanishing gradient at r → 0):
 * Poly6 for the density, Spiky for its gradient.
 *
 * This module is the twin: step 3's GPU pass mirrors these
 * formulas exactly, and the calibration experiments that
 * fixed the constants ran against this code.
 */

import { xpbdAlphaTilde, xpbdDeltaLambda } from './xpbdConstraints';

export interface PbfDensityParams {
  /** Kernel support radius h. Step 1's design: the
   *  default aligns with the grains cell size so the frame
   *  cell sort is shared. */
  h: number;
  /** Rest density ρ0, in kernel-sum units (unit mass). */
  restDensity: number;
  /** XPBD compliance α (0 = rigid). */
  alpha: number;
  /** Snapshot-Jacobi relaxation for the density solve. */
  relaxation: number;
  /** Artificial pressure (s_corr) strength k; 0 = off. */
  sCorrK: number;
  /** s_corr reference distance as a fraction of h. */
  sCorrDeltaQ: number;
  /** s_corr exponent n. */
  sCorrN: number;
}

export const PBF_DENSITY_DEFAULTS: PbfDensityParams = {
  h: 1,
  restDensity: 1,
  alpha: 0,
  relaxation: 0.5,
  sCorrK: 0.001,
  sCorrDeltaQ: 0.3,
  sCorrN: 4,
};

/** Poly6 kernel: 315 / (64π h⁹) · (h² − r²)³ for r < h. */
export function pbfPoly6(r: number, h: number): number {
  if (r >= h || h <= 0) return 0;
  const h2 = h * h;
  const t = h2 - r * r;
  return (315 / (64 * Math.PI * Math.pow(h, 9))) * t * t * t;
}

/** Spiky gradient magnitude factor: ∇W = −45 / (π h⁶) ·
 *  (h − r)² · (p / r). Returns the scalar multiplying the
 *  unit direction (p_i − p_j) / r. */
export function pbfSpikyGradFactor(r: number, h: number): number {
  if (r >= h || r <= 1e-9 || h <= 0) return 0;
  const t = h - r;
  return (-45 / (Math.PI * Math.pow(h, 6))) * t * t;
}

type Vec3 = [number, number, number];

function gradW(pi: Vec3, pj: Vec3, h: number, out: Vec3): void {
  const dx = pi[0] - pj[0];
  const dy = pi[1] - pj[1];
  const dz = pi[2] - pj[2];
  const r = Math.hypot(dx, dy, dz);
  const f = pbfSpikyGradFactor(r, h);
  if (f === 0 || r <= 1e-9) {
    out[0] = 0; out[1] = 0; out[2] = 0;
    return;
  }
  out[0] = (f * dx) / r;
  out[1] = (f * dy) / r;
  out[2] = (f * dz) / r;
}

/**
 * Neighbour lists by brute force (the twin's reference) —
 * index order, so iteration is deterministic. The grid
 * search below must return the same lists.
 */
export function pbfNeighborsBruteForce(positions: readonly Vec3[], h: number): number[][] {
  const n = positions.length;
  const lists: number[][] = Array.from({ length: n }, () => []);
  const h2 = h * h;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const dx = positions[i][0] - positions[j][0];
      const dy = positions[i][1] - positions[j][1];
      const dz = positions[i][2] - positions[j][2];
      if (dx * dx + dy * dy + dz * dz < h2) lists[i].push(j);
    }
  }
  return lists;
}

/**
 * Neighbour lists through a uniform grid with cell size h
 * (the twin of the frame cell sort's discipline: cells are
 * scanned in a fixed order and candidates are collected in
 * index order, so the result equals the brute-force lists
 * exactly).
 */
export function pbfNeighborsGrid(positions: readonly Vec3[], h: number): number[][] {
  const n = positions.length;
  const cells = new Map<string, number[]>();
  const keyOf = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const cellOf = (p: Vec3): [number, number, number] => [
    Math.floor(p[0] / h), Math.floor(p[1] / h), Math.floor(p[2] / h),
  ];
  for (let i = 0; i < n; i++) {
    const [cx, cy, cz] = cellOf(positions[i]);
    const k = keyOf(cx, cy, cz);
    const arr = cells.get(k);
    if (arr) arr.push(i); else cells.set(k, [i]);
  }
  const h2 = h * h;
  const lists: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const [cx, cy, cz] = cellOf(positions[i]);
    const found: number[] = [];
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
      const arr = cells.get(keyOf(cx + ox, cy + oy, cz + oz));
      if (!arr) continue;
      for (const j of arr) {
        if (j === i) continue;
        const dx = positions[i][0] - positions[j][0];
        const dy = positions[i][1] - positions[j][1];
        const dz = positions[i][2] - positions[j][2];
        if (dx * dx + dy * dy + dz * dz < h2) found.push(j);
      }
    }
    found.sort((a, b) => a - b);
    lists[i] = found;
  }
  return lists;
}

/** Densities ρ_i for the given neighbour lists. */
export function pbfDensities(
  positions: readonly Vec3[],
  neighbors: readonly number[][],
  h: number,
): Float64Array {
  const rho = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i++) {
    let sum = pbfPoly6(0, h); // self contribution
    for (const j of neighbors[i]) {
      const dx = positions[i][0] - positions[j][0];
      const dy = positions[i][1] - positions[j][1];
      const dz = positions[i][2] - positions[j][2];
      sum += pbfPoly6(Math.hypot(dx, dy, dz), h);
    }
    rho[i] = sum;
  }
  return rho;
}

export interface PbfSolveResult {
  /** Σ|C_i| after the substep. */
  totalAbsC: number;
  /** Largest single correction length applied. */
  maxCorrection: number;
}

/**
 * One XPBD substep of the density constraint over the
 * given positions (mutated in place). λ resets at the
 * start (the nucleus's discipline); all Δλ come from the
 * substep's starting positions; corrections are applied
 * together, scaled by the relaxation.
 */
export function pbfDensitySubstep(
  positions: Vec3[],
  neighbors: readonly number[][],
  params: PbfDensityParams,
  dtSub: number,
): PbfSolveResult {
  const n = positions.length;
  const { h, restDensity, alpha, relaxation } = params;
  const rho0 = Math.max(restDensity, 1e-9);
  const alphaTilde = xpbdAlphaTilde(alpha, dtSub);
  const rho = pbfDensities(positions, neighbors, h);
  const g: Vec3 = [0, 0, 0];

  // Δλ per particle from the snapshot.
  const dLambda = new Float64Array(n);
  for (let i = 0; i < positions.length; i++) {
    const c = rho[i] / rho0 - 1;
    // denom = (1/ρ0²) [ |Σ_j ∇W_ij|² + Σ_j |∇W_ij|² ]
    let sx = 0, sy = 0, sz = 0, sq = 0;
    for (const j of neighbors[i]) {
      gradW(positions[i], positions[j], h, g);
      sx += g[0]; sy += g[1]; sz += g[2];
      sq += g[0] * g[0] + g[1] * g[1] + g[2] * g[2];
    }
    const denom = (sx * sx + sy * sy + sz * sz + sq) / (rho0 * rho0);
    dLambda[i] = xpbdDeltaLambda(c, 0, alphaTilde, denom);
  }

  // s_corr reference: W at the fixed fraction distance.
  const wDeltaQ = params.sCorrK > 0 ? pbfPoly6(params.sCorrDeltaQ * h, h) : 0;

  // Corrections from the snapshot, applied together.
  const corr: Vec3[] = Array.from({ length: n }, () => [0, 0, 0] as Vec3);
  for (let i = 0; i < n; i++) {
    for (const j of neighbors[i]) {
      gradW(positions[i], positions[j], h, g);
      let s = 0;
      if (params.sCorrK > 0 && wDeltaQ > 0) {
        const dx = positions[i][0] - positions[j][0];
        const dy = positions[i][1] - positions[j][1];
        const dz = positions[i][2] - positions[j][2];
        const w = pbfPoly6(Math.hypot(dx, dy, dz), h);
        s = -params.sCorrK * Math.pow(w / wDeltaQ, params.sCorrN);
      }
      const scale = (dLambda[i] + dLambda[j] + s) / rho0;
      corr[i][0] += scale * g[0];
      corr[i][1] += scale * g[1];
      corr[i][2] += scale * g[2];
    }
  }
  let maxCorrection = 0;
  for (let i = 0; i < n; i++) {
    const cx = corr[i][0] * relaxation;
    const cy = corr[i][1] * relaxation;
    const cz = corr[i][2] * relaxation;
    positions[i][0] += cx;
    positions[i][1] += cy;
    positions[i][2] += cz;
    const len = Math.hypot(cx, cy, cz);
    if (len > maxCorrection) maxCorrection = len;
  }
  const rhoAfter = pbfDensities(positions, neighbors, h);
  let totalAbsC = 0;
  for (let i = 0; i < n; i++) totalAbsC += Math.abs(rhoAfter[i] / rho0 - 1);
  return { totalAbsC, maxCorrection };
}

// ── Step 3: the product plan ─────────────────────────────

/** Rest-density ratio: the rest spacing is this fraction
 *  of h (step 2's calibration geometry). */
export const PBF_DENSITY_REST_SPACING_RATIO = 0.55;

const restDensityCache = new Map<number, number>();

/** rho0 for a given h: the density of the centre particle
 *  of a 7x7x7 lattice at the rest spacing, computed with
 *  this module's own kernels (the step-2 definition). */
export function pbfRestDensityForH(h: number): number {
  const cached = restDensityCache.get(h);
  if (cached !== undefined) return cached;
  const d = PBF_DENSITY_REST_SPACING_RATIO * h;
  const pts: [number, number, number][] = [];
  for (let x = 0; x < 7; x++) for (let y = 0; y < 7; y++) for (let z = 0; z < 7; z++) {
    pts.push([x * d, y * d, z * d]);
  }
  const nb = pbfNeighborsBruteForce(pts, h);
  const rho = pbfDensities(pts, nb, h);
  const value = rho[3 * 49 + 3 * 7 + 3];
  restDensityCache.set(h, value);
  return value;
}

export interface PbfDensityPlan {
  active: boolean;
  /** Support radius = the shared cell grid's cell size. */
  h: number;
  restDensity: number;
  /** Compliance alpha (the unit's only parameter key). */
  alpha: number;
  relaxation: number;
  sCorrK: number;
}

/**
 * The single resolution point for the GPU density pass
 * (step 3). Active only while the enable key stands; h is
 * the shared cell grid's cell size (the step-1 sharing
 * condition, held by construction), rho0 follows from h.
 * alphaTilde is priced per frame by the caller (it needs
 * the frame dt): alphaTilde = alpha / dt^2 via
 * xpbdAlphaTilde.
 */
export function resolvePbfDensityPlan(
  config: { gpgpuPbfDensityEnabled?: boolean; gpgpuPbfDensityCompliance?: number },
  cellSize: number,
): PbfDensityPlan {
  const h = Math.max(0.001, cellSize);
  const alphaRaw = typeof config.gpgpuPbfDensityCompliance === 'number' && Number.isFinite(config.gpgpuPbfDensityCompliance)
    ? config.gpgpuPbfDensityCompliance
    : 0;
  return {
    active: pbfDensityEnabled(config),
    h,
    restDensity: pbfRestDensityForH(h),
    alpha: Math.min(1, Math.max(0, alphaRaw)),
    relaxation: PBF_DENSITY_DEFAULTS.relaxation,
    sCorrK: PBF_DENSITY_DEFAULTS.sCorrK,
  };
}

/**
 * The enable predicate the plan's `active` is built from,
 * exported so the runtime's allocation conditions
 * (components/useGpgpuRuntime.ts) read the same single
 * definition instead of re-deriving it (#463 / D233).
 */
export function pbfDensityEnabled(
  config: { gpgpuPbfDensityEnabled?: boolean },
): boolean {
  return !!config.gpgpuPbfDensityEnabled;
}

// ── #463 (D233): guard diagnosis ────────────────────────

/**
 * The prerequisites the GPU pass's guard names, as plain
 * booleans — the shape components/gpgpuSimulationPasses
 * can supply from its args without this module knowing
 * about render targets or materials.
 */
export interface PbfDensityGuardInputs {
  /** args.pbfDensityLambdaMat was supplied. */
  lambdaMaterial: boolean;
  /** args.pbfDensityDeltaMat was supplied. */
  deltaMaterial: boolean;
  /** args.grainsLambdaRT was supplied (allocated). */
  lambdaTarget: boolean;
  /** args.grainsPileSpareRT was supplied. */
  spareTarget: boolean;
  /** args.blitMat was supplied. */
  blitMaterial: boolean;
}

/**
 * Why an active plan would not run: the names of the
 * guard inputs that are missing, in guard order. An
 * inactive plan is never "blocked" (the pass was not
 * requested), so it reports []. #463 (D233): the pass
 * used to be skipped silently when the lambda target was
 * not allocated; the runner now records this diagnosis
 * (lib/pbfDensityPassDiag.ts) whenever it is non-empty.
 */
export function missingPbfDensityPrerequisites(
  plan: PbfDensityPlan,
  inputs: PbfDensityGuardInputs,
): string[] {
  if (!plan.active) return [];
  const missing: string[] = [];
  if (!inputs.lambdaMaterial) missing.push('pbfDensityLambdaMat');
  if (!inputs.deltaMaterial) missing.push('pbfDensityDeltaMat');
  if (!inputs.lambdaTarget) missing.push('grainsLambdaRT');
  if (!inputs.spareTarget) missing.push('grainsPileSpareRT');
  if (!inputs.blitMaterial) missing.push('blitMat');
  return missing;
}
