/**
 * General molecular-dynamics solver core — 86-row plan phase 6,
 * unit U6-2 stage 1 ("MD body"); science rows C3 and the forward
 * half of C5.
 *
 * Canonical spec: kalokagathia-pro/expanded-ruler/
 * determination-u62-md-solver-20261224.md (§1 the C5 boundary,
 * §2 completion conditions K1–K7, §4 the three-stage split).
 * This stage covers:
 *
 *   - particle state and the state update (velocity Verlet) —
 *     the MD-body side of K2. A thermostat computes its action
 *     and returns it; the MD side reflects it through the
 *     external-force channel of stepVelocityVerlet. No
 *     thermostat is implemented here (stage 2 owns K2's
 *     thermostat side and K3);
 *   - pair potentials behind a potential-independent interface,
 *     with Lennard-Jones as the required reference case (K1);
 *   - a Verlet neighbour list with a skin and an explicit
 *     staleness criterion, plus the brute-force reference the
 *     list path is pinned against (K1);
 *   - the unit contract (K4): the dimensions of the quantities
 *     this module handles are declared with lib/physicalUnits.ts
 *     dimensions, and physical → scene conversion of the solver
 *     parameters goes through that module only. No second unit
 *     layer is created (the prototype unitLayer.ts is
 *     deliberately NOT carried over).
 *
 * NOT in this stage (later stages of U6-2 / other units):
 *   - thermostats and NVT observation / exchange records
 *     (stage 2, K2 thermostat side + K3);
 *   - the C5 forward interface-contract records (stage 3, K5);
 *   - gradients, optimisation, inverse problems (U6-3);
 *   - Langevin dynamics: owned by lib/brownianMotion.ts (#321).
 *     This module is deterministic Newtonian dynamics and does
 *     not re-implement it (K6 collation — see the unit's start
 *     record, expanded-ruler/record-500-u62-stage1-start-20261224.md §5-1);
 *   - NPT (out of scope by the determination).
 *
 * Provenance: generalised from the new-axis prototype B module
 * lib/mdLennardJones.ts (project-newaxis-prototypes, stage B-4 /
 * row C3). With sigma = epsilon = 1 and unit masses the LJ
 * formulas reduce exactly to the prototype's reduced-unit
 * forms; the dedicated test (scripts/md-solver-u62-stage1-500
 * .test.mjs) pins that agreement and the B1-S14 verification
 * shape (neighbour list exact vs brute force; bounded NVE
 * drift over 2000 steps).
 *
 * This module registers no config key and is imported by
 * nobody yet — the same standalone science-module shape as
 * lib/physicalUnits.ts and lib/brownianMotion.ts. All solver
 * quantities are in the caller's consistent unit system
 * (reduced LJ units are the reference case); §K4 below is how
 * physical parameters enter that system.
 */

import {
  makeDimension,
  type PhysicalDimension,
  type SceneScale,
  quantityToSceneValue,
} from './physicalUnits.ts';

// ----------------------------------------------------------------------
// Particle state. Positions live in a cubic periodic box [0, L).
// Masses are per particle (the prototype's implicit unit mass is
// the special case mass[i] = 1).
// ----------------------------------------------------------------------

export interface MdSystem {
  /** Particle count. */
  n: number;
  /** Positions, n*3, in the cubic box [0, L). */
  pos: Float64Array;
  /** Velocities, n*3. */
  vel: Float64Array;
  /** Per-particle masses, n. */
  mass: Float64Array;
  /** Box edge length (solver length units). */
  L: number;
}

function checkStateArrays(
  n: number,
  pos: Float64Array,
  vel: Float64Array,
  mass: Float64Array,
  L: number,
): void {
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`mdSolver: particle count must be a positive integer, got ${n}`);
  }
  if (pos.length !== n * 3 || vel.length !== n * 3) {
    throw new Error(`mdSolver: pos/vel must have length n*3 = ${n * 3}, got ${pos.length}/${vel.length}`);
  }
  if (mass.length !== n) {
    throw new Error(`mdSolver: mass must have length n = ${n}, got ${mass.length}`);
  }
  if (!Number.isFinite(L) || L <= 0) {
    throw new Error(`mdSolver: box length L must be a finite positive number, got ${L}`);
  }
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(mass[i]) || mass[i] <= 0) {
      throw new Error(`mdSolver: mass[${i}] must be a finite positive number, got ${mass[i]}`);
    }
  }
}

/** Build a system from raw arrays (copied). Velocities default
 *  to zero, masses to 1. Throws on malformed input — a malformed
 *  state is a programming error, never silently repaired. */
export function createMdSystem(input: {
  positions: ArrayLike<number>;
  velocities?: ArrayLike<number>;
  masses?: ArrayLike<number>;
  L: number;
}): MdSystem {
  const n = Math.floor(input.positions.length / 3);
  const pos = Float64Array.from(input.positions);
  const vel = input.velocities
    ? Float64Array.from(input.velocities)
    : new Float64Array(n * 3);
  const mass = input.masses
    ? Float64Array.from(input.masses)
    : new Float64Array(n).fill(1);
  checkStateArrays(n, pos, vel, mass, input.L);
  return { n, pos, vel, mass, L: input.L };
}

/** Deterministic simple-cubic lattice initialisation (the
 *  prototype's makeLatticeSystem form): nSide^3 particles at
 *  the given number density, zero velocities, uniform mass. */
export function makeLatticeSystem(
  nSide: number,
  rho: number,
  opts: { mass?: number } = {},
): MdSystem {
  const n = nSide * nSide * nSide;
  const L = Math.cbrt(n / rho);
  const pos = new Float64Array(n * 3);
  let idx = 0;
  for (let x = 0; x < nSide; x++) for (let y = 0; y < nSide; y++) for (let z = 0; z < nSide; z++) {
    pos[idx * 3] = ((x + 0.5) / nSide) * L;
    pos[idx * 3 + 1] = ((y + 0.5) / nSide) * L;
    pos[idx * 3 + 2] = ((z + 0.5) / nSide) * L;
    idx++;
  }
  const mass = new Float64Array(n).fill(opts.mass ?? 1);
  return { n, pos, vel: new Float64Array(n * 3), mass, L };
}

// ----------------------------------------------------------------------
// Pair potentials (K1). The solver core is potential-independent:
// a potential supplies, as a function of the squared separation
// r2, the scalar force factor f in F_i += f * (x_i - x_j) and
// the (unshifted) pair energy. The cutoff is part of the
// potential; pairs at r >= cutoff do not interact.
// ----------------------------------------------------------------------

export interface MdPairPotential {
  /** Registry-style name ('lennard-jones', or a caller's own). */
  name: string;
  /** Cutoff distance in solver length units. */
  cutoff: number;
  /** Force factor: force on i from j is forceFactor(r2) * (x_i - x_j). */
  forceFactor(r2: number): number;
  /** Unshifted pair energy at squared separation r2. */
  pairEnergy(r2: number): number;
  /** pairEnergy(cutoff^2); subtracted once per interacting pair
   *  when the shifted form is requested. */
  shiftEnergy: number;
}

export interface LjParameters {
  sigma: number;
  epsilon: number;
  /** Cutoff in solver length units (commonly 2.5 sigma). */
  cutoff: number;
}

/** Lennard-Jones 12-6, the required reference case (K1).
 *  Force factor 24 eps (2 sr12 - sr6) / r2 and pair energy
 *  4 eps (sr12 - sr6) with sr6 = (sigma^2 / r2)^3; at
 *  sigma = epsilon = 1 these are exactly the prototype's
 *  reduced-unit formulas. */
export function makeLennardJonesPotential(params: LjParameters): MdPairPotential {
  const { sigma, epsilon, cutoff } = params;
  if (!Number.isFinite(sigma) || sigma <= 0) {
    throw new Error(`mdSolver: LJ sigma must be a finite positive number, got ${sigma}`);
  }
  if (!Number.isFinite(epsilon) || epsilon <= 0) {
    throw new Error(`mdSolver: LJ epsilon must be a finite positive number, got ${epsilon}`);
  }
  if (!Number.isFinite(cutoff) || cutoff <= 0) {
    throw new Error(`mdSolver: LJ cutoff must be a finite positive number, got ${cutoff}`);
  }
  const s2 = sigma * sigma;
  const pairEnergy = (r2: number): number => {
    const sr6 = Math.pow(s2 / r2, 3);
    return 4 * epsilon * (sr6 * sr6 - sr6);
  };
  return {
    name: 'lennard-jones',
    cutoff,
    forceFactor(r2: number): number {
      const sr6 = Math.pow(s2 / r2, 3);
      return (24 * epsilon * (2 * sr6 * sr6 - sr6)) / r2;
    },
    pairEnergy,
    shiftEnergy: pairEnergy(cutoff * cutoff),
  };
}

/** NIST LJ reference values, carried over from the prototype
 *  (from the NIST LJ reference data summary): critical point
 *  Tc* = 1.3120(7), rho_c* = 0.316(1), pc* = 0.1279(6); triple
 *  point Tt* = 0.661, rho_t* = 0.864 (liquid). */
export const LJ_NIST_REFERENCE = {
  criticalT: 1.3120, criticalRho: 0.316, criticalP: 0.1279,
  tripleT: 0.661, tripleRhoLiquid: 0.864,
} as const;

/** Long-range correction per particle (BULK ONLY — homogeneous
 *  fluid beyond the cutoff; never for interfacial systems):
 *  energy and pressure, generalised from the prototype's
 *  sigma = epsilon = 1 form. */
export function ljLongRangeCorrection(
  rho: number,
  params: LjParameters,
): { uLrc: number; pLrc: number } {
  const { sigma, epsilon, cutoff } = params;
  const src3 = Math.pow(sigma / cutoff, 3);
  const src9 = Math.pow(sigma / cutoff, 9);
  const s3 = sigma * sigma * sigma;
  const uLrc = (8 / 3) * Math.PI * rho * epsilon * s3 * ((1 / 3) * src9 - src3);
  const pLrc = (16 / 3) * Math.PI * rho * rho * epsilon * s3 * ((2 / 3) * src9 - src3);
  return { uLrc, pLrc };
}

// ----------------------------------------------------------------------
// Forces (K1). Two paths over the same pair loop body: the
// brute-force reference (every i<j pair) and the neighbour-list
// path. Both return the force array, the (shifted, by default)
// potential energy and the virial sum f * r2 over interacting
// pairs.
// ----------------------------------------------------------------------

export interface MdForceResult {
  force: Float64Array;
  potentialEnergy: number;
  virial: number;
}

function minImage(d: number, L: number): number {
  return d - L * Math.round(d / L);
}

function checkCutoff(sys: MdSystem, potential: MdPairPotential): void {
  // The minimum-image convention is only exact when the cutoff
  // does not exceed half the box edge.
  if (potential.cutoff > sys.L / 2) {
    throw new Error(
      `mdSolver: potential cutoff ${potential.cutoff} exceeds half the box edge ${sys.L / 2} (minimum-image convention)`,
    );
  }
}

function accumulatePair(
  sys: MdSystem,
  potential: MdPairPotential,
  force: Float64Array,
  i: number,
  j: number,
  shift: boolean,
  acc: { pe: number; virial: number },
): void {
  const { pos, L } = sys;
  const dx = minImage(pos[i * 3] - pos[j * 3], L);
  const dy = minImage(pos[i * 3 + 1] - pos[j * 3 + 1], L);
  const dz = minImage(pos[i * 3 + 2] - pos[j * 3 + 2], L);
  const r2 = dx * dx + dy * dy + dz * dz;
  const rc = potential.cutoff;
  if (r2 >= rc * rc || r2 === 0) return;
  const f = potential.forceFactor(r2);
  force[i * 3] += f * dx; force[i * 3 + 1] += f * dy; force[i * 3 + 2] += f * dz;
  force[j * 3] -= f * dx; force[j * 3 + 1] -= f * dy; force[j * 3 + 2] -= f * dz;
  acc.pe += potential.pairEnergy(r2) - (shift ? potential.shiftEnergy : 0);
  acc.virial += f * r2;
}

/** Brute-force reference: every i<j pair, in lexicographic
 *  order. This is the reference the list path is pinned
 *  against (K1). */
export function computeForcesBrute(
  sys: MdSystem,
  potential: MdPairPotential,
  shift = true,
): MdForceResult {
  checkCutoff(sys, potential);
  const force = new Float64Array(sys.n * 3);
  const acc = { pe: 0, virial: 0 };
  for (let i = 0; i < sys.n; i++) {
    for (let j = i + 1; j < sys.n; j++) {
      accumulatePair(sys, potential, force, i, j, shift, acc);
    }
  }
  return { force, potentialEnergy: acc.pe, virial: acc.virial };
}

// ----------------------------------------------------------------------
// Verlet neighbour list (K1): pairs within cutoff + skin,
// positions at build time, and the staleness criterion — any
// particle displaced more than skin/2 since the build (two
// particles can then close at most skin, so no interacting pair
// can have been missed).
// ----------------------------------------------------------------------

export interface MdNeighborList {
  pairs: [number, number][];
  builtAt: Float64Array;
  skin: number;
  /** The potential cutoff the list was built for. */
  cutoff: number;
}

export function buildNeighborList(
  sys: MdSystem,
  potential: MdPairPotential,
  skin = 0.3,
): MdNeighborList {
  checkCutoff(sys, potential);
  if (!Number.isFinite(skin) || skin <= 0) {
    throw new Error(`mdSolver: neighbour-list skin must be a finite positive number, got ${skin}`);
  }
  const { n, pos, L } = sys;
  const rList = potential.cutoff + skin;
  const r2max = rList * rList;
  const pairs: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = minImage(pos[i * 3] - pos[j * 3], L);
      const dy = minImage(pos[i * 3 + 1] - pos[j * 3 + 1], L);
      const dz = minImage(pos[i * 3 + 2] - pos[j * 3 + 2], L);
      if (dx * dx + dy * dy + dz * dz < r2max) pairs.push([i, j]);
    }
  }
  return { pairs, builtAt: Float64Array.from(pos), skin, cutoff: potential.cutoff };
}

export function neighborListStale(sys: MdSystem, list: MdNeighborList): boolean {
  const lim = list.skin / 2;
  for (let i = 0; i < sys.n; i++) {
    const dx = minImage(sys.pos[i * 3] - list.builtAt[i * 3], sys.L);
    const dy = minImage(sys.pos[i * 3 + 1] - list.builtAt[i * 3 + 1], sys.L);
    const dz = minImage(sys.pos[i * 3 + 2] - list.builtAt[i * 3 + 2], sys.L);
    if (dx * dx + dy * dy + dz * dz > lim * lim) return true;
  }
  return false;
}

/** Forces through a neighbour list. Pairs are visited in the
 *  list's build order (lexicographic i<j), so with an identical
 *  pair set the accumulation order matches the brute-force
 *  reference exactly. */
export function computeForcesList(
  sys: MdSystem,
  potential: MdPairPotential,
  list: MdNeighborList,
  shift = true,
): MdForceResult {
  checkCutoff(sys, potential);
  const force = new Float64Array(sys.n * 3);
  const acc = { pe: 0, virial: 0 };
  for (const [i, j] of list.pairs) {
    accumulatePair(sys, potential, force, i, j, shift, acc);
  }
  return { force, potentialEnergy: acc.pe, virial: acc.virial };
}

/** A force provider that owns a neighbour list: rebuilds when
 *  the list is stale (or when the potential's cutoff changed)
 *  and counts its rebuilds. This is the provider shape the
 *  integrator consumes; stage 2/3 build on it. */
export interface MdForceProvider {
  (sys: MdSystem): MdForceResult;
  readonly rebuilds: number;
}

export function makeNeighborListForceProvider(
  potential: MdPairPotential,
  skin = 0.3,
  shift = true,
): MdForceProvider {
  let list: MdNeighborList | null = null;
  let rebuilds = 0;
  const provider = ((sys: MdSystem): MdForceResult => {
    if (
      list === null
      || list.cutoff !== potential.cutoff
      || neighborListStale(sys, list)
    ) {
      list = buildNeighborList(sys, potential, skin);
      rebuilds++;
    }
    return computeForcesList(sys, potential, list, shift);
  }) as MdForceProvider;
  Object.defineProperty(provider, 'rebuilds', { get: () => rebuilds });
  return provider;
}

// ----------------------------------------------------------------------
// State update (K2, MD-body side): velocity Verlet. The force
// provider is called at the current positions and again after
// the drift (the standard VV pattern).
//
// The external-force channel is the reflection point for
// actions computed OUTSIDE the solver: a thermostat (stage 2)
// computes its action and returns it, and the MD side reflects
// it by passing it here as an additional force, applied in
// both half-kicks. With no external force the update is the
// pure conservative VV step. The solver does not interpret the
// external force — ownership of its meaning stays with the
// producer (K2).
// ----------------------------------------------------------------------

export function stepVelocityVerlet(
  sys: MdSystem,
  dt: number,
  forceProvider: (s: MdSystem) => MdForceResult,
  externalForce?: Float64Array | null,
): MdForceResult {
  if (!Number.isFinite(dt) || dt <= 0) {
    throw new Error(`mdSolver: timestep dt must be a finite positive number, got ${dt}`);
  }
  if (externalForce != null && externalForce.length !== sys.n * 3) {
    throw new Error(`mdSolver: externalForce must have length n*3 = ${sys.n * 3}, got ${externalForce.length}`);
  }
  const { n, pos, vel, mass, L } = sys;
  const totalForce = (res: MdForceResult): Float64Array => {
    if (externalForce == null) return res.force;
    const out = new Float64Array(n * 3);
    for (let i = 0; i < n * 3; i++) out[i] = res.force[i] + externalForce[i];
    return out;
  };
  let f = totalForce(forceProvider(sys));
  for (let i = 0; i < n; i++) {
    const m = mass[i];
    for (let k = 0; k < 3; k++) {
      const idx = i * 3 + k;
      vel[idx] += (0.5 * dt * f[idx]) / m;
      pos[idx] += dt * vel[idx];
      if (pos[idx] < 0) pos[idx] += L;
      if (pos[idx] >= L) pos[idx] -= L;
    }
  }
  const res = forceProvider(sys);
  f = totalForce(res);
  for (let i = 0; i < n; i++) {
    const m = mass[i];
    for (let k = 0; k < 3; k++) {
      const idx = i * 3 + k;
      vel[idx] += (0.5 * dt * f[idx]) / m;
    }
  }
  return res;
}

// ----------------------------------------------------------------------
// Observables.
// ----------------------------------------------------------------------

/** Kinetic energy 0.5 * sum_i m_i |v_i|^2 (mass-weighted; the
 *  prototype's unit-mass form is the special case). */
export function kineticEnergy(sys: MdSystem): number {
  let ke = 0;
  for (let i = 0; i < sys.n; i++) {
    const m = sys.mass[i];
    const vx = sys.vel[i * 3], vy = sys.vel[i * 3 + 1], vz = sys.vel[i * 3 + 2];
    ke += m * (vx * vx + vy * vy + vz * vz);
  }
  return 0.5 * ke;
}

/** Solver temperature 2 KE / (3 N): the reduced form with
 *  kB = 1, i.e. temperature measured in the solver's energy
 *  unit per particle. Physical temperature enters and leaves
 *  through the unit contract (physicalUnits' temperatureK
 *  scale and the boltzmann constant), not through this
 *  function. */
export function temperatureOf(sys: MdSystem): number {
  return (2 * kineticEnergy(sys)) / (3 * sys.n);
}

/** Total momentum [px, py, pz]. */
export function totalMomentum(sys: MdSystem): [number, number, number] {
  let px = 0, py = 0, pz = 0;
  for (let i = 0; i < sys.n; i++) {
    const m = sys.mass[i];
    px += m * sys.vel[i * 3];
    py += m * sys.vel[i * 3 + 1];
    pz += m * sys.vel[i * 3 + 2];
  }
  return [px, py, pz];
}

/** Pressure from the virial: p = (2 KE + virial) / (3 V). */
export function pressureOf(sys: MdSystem, virial: number): number {
  return (2 * kineticEnergy(sys) + virial) / (3 * sys.L ** 3);
}

// ----------------------------------------------------------------------
// Unit contract (K4). The dimensions of the quantities this
// module handles, declared with lib/physicalUnits.ts — the
// product's sole unit contract (U2-6). No other unit layer is
// created and the prototype unitLayer.ts is not carried over.
// ----------------------------------------------------------------------

export interface MdQuantityDimension {
  quantity: string;
  dimension: PhysicalDimension;
  note: string;
}

const DIM_LENGTH = makeDimension({ L: 1 });
const DIM_TIME = makeDimension({ T: 1 });
const DIM_MASS = makeDimension({ M: 1 });
const DIM_TEMPERATURE = makeDimension({ TH: 1 });
const DIM_VELOCITY = makeDimension({ L: 1, T: -1 });
const DIM_ACCELERATION = makeDimension({ L: 1, T: -2 });
const DIM_FORCE = makeDimension({ M: 1, L: 1, T: -2 });
const DIM_ENERGY = makeDimension({ M: 1, L: 2, T: -2 });
const DIM_DENSITY = makeDimension({ M: 1, L: -3 });
const DIM_PRESSURE = makeDimension({ M: 1, L: -1, T: -2 });

export const MD_QUANTITY_DIMENSIONS: readonly MdQuantityDimension[] = Object.freeze([
  { quantity: 'position', dimension: DIM_LENGTH, note: 'particle positions and the box edge L' },
  { quantity: 'time', dimension: DIM_TIME, note: 'the timestep dt and run durations' },
  { quantity: 'mass', dimension: DIM_MASS, note: 'per-particle masses' },
  { quantity: 'velocity', dimension: DIM_VELOCITY, note: 'particle velocities' },
  { quantity: 'acceleration', dimension: DIM_ACCELERATION, note: 'force / mass, incl. external actions reflected by the MD side' },
  { quantity: 'force', dimension: DIM_FORCE, note: 'pair forces and the external-force channel' },
  { quantity: 'energy', dimension: DIM_ENERGY, note: 'potential / kinetic energy; the LJ epsilon carries this dimension' },
  { quantity: 'density', dimension: DIM_DENSITY, note: 'number density is its dimensionless-per-volume special case (count / L^3)' },
  { quantity: 'pressure', dimension: DIM_PRESSURE, note: 'the virial pressure' },
  { quantity: 'temperature', dimension: DIM_TEMPERATURE, note: 'physical temperature converts through physicalUnits (temperatureK scale, boltzmann constant); inside the solver temperatureOf is the reduced kB = 1 form' },
  { quantity: 'ljSigma', dimension: DIM_LENGTH, note: 'the LJ length parameter' },
  { quantity: 'ljEpsilon', dimension: DIM_ENERGY, note: 'the LJ energy parameter' },
]);

export type MdPhysicalQuantity = { value: number; unit: string };

export type LjParametersFromPhysicalResult =
  | { ok: true; sigma: number; epsilon: number; mass: number }
  | { ok: false; reason: string };

/** Convert physical LJ parameters (sigma as a length, epsilon
 *  as an energy, particle mass as a mass — each stated in any
 *  unit physicalUnits knows) into the solver's scene-unit
 *  parameters under a declared scene scale. Every conversion
 *  goes through lib/physicalUnits.ts (K4); a dimension
 *  mismatch or an unknown unit is refused with that module's
 *  reason, never silently coerced. The returned values are in
 *  scene units: pass sigma/epsilon (with a cutoff in the same
 *  scene length unit) to makeLennardJonesPotential and mass to
 *  createMdSystem / makeLatticeSystem. */
export function ljParametersFromPhysical(
  input: { sigma: MdPhysicalQuantity; epsilon: MdPhysicalQuantity; mass: MdPhysicalQuantity },
  scale: SceneScale,
): LjParametersFromPhysicalResult {
  const sigma = quantityToSceneValue(input.sigma, DIM_LENGTH, scale);
  if (!sigma.ok) return sigma;
  const epsilon = quantityToSceneValue(input.epsilon, DIM_ENERGY, scale);
  if (!epsilon.ok) return epsilon;
  const mass = quantityToSceneValue(input.mass, DIM_MASS, scale);
  if (!mass.ok) return mass;
  return { ok: true, sigma: sigma.value, epsilon: epsilon.value, mass: mass.value };
}
