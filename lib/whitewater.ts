import { dmHash11 } from './gpgpuRandom';
// Whitewater (Phase BC): the foam layer derived from the FLIP
// field (Phase AT). This module is the TS twin of the GLSL in
// components/gpgpuShaderWhitewater.ts — the field operators
// (vorticity / divergence / foam factor), the spawn gate and the
// field<->world mapping mirror the shader term for term, so the
// unit tests (phasebc_test.mjs) measure the shipped logic.
//
// The system is a ONE-WAY dependent of the FLIP layer: foam
// slots sample the projected 64x64 field, spawn where the
// field's agitation (vorticity magnitude + convergence) passes
// the threshold, are carried by the field, age and die. Nothing
// is ever written back into the field, the FLIP pipeline or the
// main pool.
//
// Honest scope: the FLIP layer is a 2D planar (xz) solver, so
// the foam lives on a thin sheet around the field plane. There
// is no free surface, no curvature / energy criterion and no
// foam-vs-spray separation — one foam population only.

/** Foam pool texture side (WW_TEX_SIZE in the shader file). */
export const WHITEWATER_TEX_SIZE = 64;
/** FLIP field grid side (FLUID_SIZE). */
export const WHITEWATER_FIELD_SIZE = 64;
/** Upward pop speed a fresh foam particle is born with. */
export const WHITEWATER_POP_SPEED = 5.0;
/** Random spread added to the spawn velocity (per axis, ±half). */
export const WHITEWATER_SPREAD_SPEED = 4.0;
/** Foam sheet half-thickness, as a fraction of the field extent. */
export const WHITEWATER_SHEET_FRACTION = 0.06;
/** Rate at which a live foam particle relaxes onto the field flow. */
export const WHITEWATER_CARRY_RATE = 4.0;

/** The shader hash (Phase DM vector hash11), same form as GLSL. */

export function whitewaterHash(n: number): number {
  return dmHash11(n);
}

const clampI = (i: number) => Math.max(0, Math.min(WHITEWATER_FIELD_SIZE - 1, i));

/** Field sample: interleaved xy per cell, index j * 64 + i
 *  (i = world-x cell, j = world-z cell; xy = (vx, vz)). */
export function whitewaterFieldAt(field: Float32Array, i: number, j: number): { x: number; y: number } {
  const k = (clampI(j) * WHITEWATER_FIELD_SIZE + clampI(i)) * 2;
  return { x: field[k], y: field[k + 1] };
}

/** Vorticity about the vertical axis, per-cell units, central
 *  differences with edge-clamped taps (mirrors wwVorticity):
 *  omega = dvz/dx - dvx/dz. Each difference is divided by the
 *  actual span between the clamped taps (2 in the interior, 1
 *  at an edge) — MED-09, review S1 B-4: the old uniform * 0.5
 *  halved the gradient of every boundary cell. */
export function whitewaterVorticity(field: Float32Array, i: number, j: number): number {
  const vR = whitewaterFieldAt(field, i + 1, j);
  const vL = whitewaterFieldAt(field, i - 1, j);
  const vT = whitewaterFieldAt(field, i, j + 1);
  const vB = whitewaterFieldAt(field, i, j - 1);
  const spanI = Math.min(i + 1, WHITEWATER_FIELD_SIZE - 1) - Math.max(i - 1, 0);
  const spanJ = Math.min(j + 1, WHITEWATER_FIELD_SIZE - 1) - Math.max(j - 1, 0);
  return (vR.y - vL.y) / (spanI > 0 ? spanI : 1) - (vT.x - vB.x) / (spanJ > 0 ? spanJ : 1);
}

/** Divergence with backward differences — the same one-sided
 *  stencil the pressure Jacobi solves against (mirrors
 *  wwDivergence). Negative = convergence. */
export function whitewaterDivergence(field: Float32Array, i: number, j: number): number {
  const vC = whitewaterFieldAt(field, i, j);
  const vL = whitewaterFieldAt(field, i - 1, j);
  const vB = whitewaterFieldAt(field, i, j - 1);
  return (vC.x - vL.x) + (vC.y - vB.y);
}

/** Agitation source: vorticity magnitude + convergence. Still
 *  water scores exactly 0 everywhere. */
export function whitewaterSource(field: Float32Array, i: number, j: number): number {
  return Math.abs(whitewaterVorticity(field, i, j)) + Math.max(0, -whitewaterDivergence(field, i, j));
}

/** Foam factor in [0, 1]: 0 at or below the threshold, 1 once
 *  the source reaches twice the threshold (mirrors
 *  wwFoamFactor). */
export function whitewaterFoamFactor(source: number, threshold: number): number {
  const t = Math.max(threshold, 0.001);
  return Math.min(1, Math.max(0, (source - t) / t));
}

/** The candidate cell a slot probes on a given 60 Hz tick —
 *  a deterministic hash of (slot, tick), as in findWwSpawn. */
export function whitewaterCandidateCell(wwIdx: number, tick: number): { i: number; j: number } {
  return {
    i: Math.floor(whitewaterHash(wwIdx * 3.71 + tick * 13.13) * WHITEWATER_FIELD_SIZE),
    j: Math.floor(whitewaterHash(wwIdx * 7.93 + tick * 5.37) * WHITEWATER_FIELD_SIZE),
  };
}

/** Spawn gate roll for (slot, tick), as in findWwSpawn. */
export function whitewaterSpawnGate(wwIdx: number, tick: number): number {
  return whitewaterHash(wwIdx * 11.17 + tick * 7.71);
}

export interface WhitewaterSpawn {
  spawned: boolean;
  cellI: number;
  cellJ: number;
  factor: number;
  /** World position (before the in-cell jitter the shader adds). */
  x: number;
  y: number;
  z: number;
  /** Spawn velocity (before the hash spread the shader adds). */
  vx: number;
  vy: number;
  vz: number;
}

/** The full spawn decision for one slot on one tick, mirroring
 *  findWwSpawn minus the hash jitter / spread (which only move
 *  the particle inside its cell / inside the spread bound). */
export function whitewaterSpawnDecision(args: {
  field: Float32Array;
  wwIdx: number;
  tick: number;
  threshold: number;
  amount: number;
  bounceRadius: number;
  fluidScale: number;
  fluidInfluence: number;
}): WhitewaterSpawn {
  const { field, wwIdx, tick, threshold, amount, bounceRadius, fluidScale, fluidInfluence } = args;
  const { i, j } = whitewaterCandidateCell(wwIdx, tick);
  const factor = whitewaterFoamFactor(whitewaterSource(field, i, j), threshold);
  const gate = whitewaterSpawnGate(wwIdx, tick);
  const extent = bounceRadius * fluidScale;
  const fv = whitewaterFieldAt(field, i, j);
  const fScale = fluidInfluence * 60;
  const y01 = whitewaterHash(wwIdx * 5.13 + tick * 3.31);
  return {
    spawned: gate < Math.min(1, Math.max(0, factor * amount)),
    cellI: i,
    cellJ: j,
    factor,
    x: ((i + 0.5) / WHITEWATER_FIELD_SIZE - 0.5) * 2 * extent,
    y: (y01 * 2 - 1) * extent * WHITEWATER_SHEET_FRACTION,
    z: ((j + 0.5) / WHITEWATER_FIELD_SIZE - 0.5) * 2 * extent,
    vx: fv.x * fScale,
    vy: (0.25 + 0.75 * whitewaterHash(wwIdx * 9.31 + tick)) * WHITEWATER_POP_SPEED,
    vz: fv.y * fScale,
  };
}

/** Expected spawn count over the whole pool for one tick: the
 *  sum of the per-slot spawn probabilities (each slot probes its
 *  own hashed cell). This is the quantity the unit tests assert
 *  on: 0 in still water, growing with the field's vorticity. */
export function whitewaterExpectedSpawns(args: {
  field: Float32Array;
  tick: number;
  threshold: number;
  amount: number;
  slots?: number;
}): number {
  const slots = args.slots ?? WHITEWATER_TEX_SIZE * WHITEWATER_TEX_SIZE;
  let sum = 0;
  for (let s = 0; s < slots; s++) {
    const { i, j } = whitewaterCandidateCell(s, args.tick);
    const factor = whitewaterFoamFactor(whitewaterSource(args.field, i, j), args.threshold);
    sum += Math.min(1, Math.max(0, factor * args.amount));
  }
  return sum;
}

/** Life variation at spawn (mirrors the passes): the key's life
 *  scaled into [0.6, 1.4) by the (slot, tick) hash. */
export function whitewaterSpawnLife(wwIdx: number, tick: number, baseLife: number): number {
  return baseLife * (0.6 + 0.8 * whitewaterHash(wwIdx * 11.3 + tick));
}

/** Field uv -> world xz (the inverse of the mapping the
 *  velocity pass samples the field with). */
export function whitewaterWorldFromFieldUv(
  u: number, v: number, bounceRadius: number, fluidScale: number,
): { x: number; z: number } {
  const extent = bounceRadius * fluidScale;
  return { x: (u - 0.5) * 2 * extent, z: (v - 0.5) * 2 * extent };
}

/** World xz -> field uv (the velocity pass's sampling map). */
export function whitewaterFieldUvFromWorld(
  x: number, z: number, bounceRadius: number, fluidScale: number,
): { u: number; v: number } {
  const extent = bounceRadius * fluidScale;
  return { u: x / extent * 0.5 + 0.5, v: z / extent * 0.5 + 0.5 };
}

// ── Whitewater 3D (Phase 19 stage 2) ─────────────────────────
// The 3D twin of components/gpgpuShaderWhitewater3d.ts, active
// only while the FLIP mode is '3d'. The 2D system above is
// untouched: in 3D mode the spawn source moves from the planar
// field's thin sheet to the FLIP3D free surface — a candidate
// cell must sit in the surface band (|phi| <= 1.5 cells), on
// the liquid side (chi >= 0.5), and pass the same agitation
// gate (now with the full 3D curl vector). The birth position
// is projected onto the surface (phi = 0) along the phi
// gradient, and the birth pop runs along the surface normal
// instead of straight up. Still one foam population (no
// foam/spray split) and still one-way: nothing is written back
// into the grid. Field layout matches lib/flip3d.ts: cell
// index (z * n + y) * n + x, velocities interleaved xyz.

/** Surface band half-width, in cells (the sheet's replacement). */
export const WHITEWATER3D_SURFACE_BAND = 1.5;

const clampCell3 = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));
const idx3 = (n: number, x: number, y: number, z: number) => (z * n + y) * n + x;

/** The candidate cell a slot probes on a tick — the (slot,
 *  tick) hash extended to 3D with an independent constant for
 *  k (mirrors findWw3Spawn). */
export function whitewater3dCandidateCell(wwIdx: number, tick: number, n: number): { i: number; j: number; k: number } {
  return {
    i: Math.floor(whitewaterHash(wwIdx * 3.71 + tick * 13.13) * n),
    j: Math.floor(whitewaterHash(wwIdx * 7.93 + tick * 5.37) * n),
    k: Math.floor(whitewaterHash(wwIdx * 13.71 + tick * 7.37) * n),
  };
}

/** Grid velocity at a cell (edge-clamped), cells/second. */
export function whitewater3dFieldAt(
  vel: Float32Array, n: number, x: number, y: number, z: number,
): { x: number; y: number; z: number } {
  const c = idx3(n, clampCell3(x, n), clampCell3(y, n), clampCell3(z, n)) * 3;
  return { x: vel[c], y: vel[c + 1], z: vel[c + 2] };
}

/** The span between a cell's edge-clamped taps along one
 *  axis: 2 in the interior, 1 at an edge, 0 for a degenerate
 *  single-cell axis. Central differences divide by this span
 *  (MED-09, review S1 B-4) instead of a uniform 2. */
const clampedTapSpan = (c: number, n: number) => Math.min(c + 1, n - 1) - Math.max(c - 1, 0);

/** Full 3D curl, per-cell units, central differences with
 *  edge-clamped taps (mirrors ww3Curl). */
export function whitewater3dCurl(
  vel: Float32Array, n: number, x: number, y: number, z: number,
): { x: number; y: number; z: number } {
  const spanX = clampedTapSpan(x, n) > 0 ? clampedTapSpan(x, n) : 1;
  const spanY = clampedTapSpan(y, n) > 0 ? clampedTapSpan(y, n) : 1;
  const spanZ = clampedTapSpan(z, n) > 0 ? clampedTapSpan(z, n) : 1;
  const duzDy = (whitewater3dFieldAt(vel, n, x, y + 1, z).z - whitewater3dFieldAt(vel, n, x, y - 1, z).z) / spanY;
  const duyDz = (whitewater3dFieldAt(vel, n, x, y, z + 1).y - whitewater3dFieldAt(vel, n, x, y, z - 1).y) / spanZ;
  const duxDz = (whitewater3dFieldAt(vel, n, x, y, z + 1).x - whitewater3dFieldAt(vel, n, x, y, z - 1).x) / spanZ;
  const duzDx = (whitewater3dFieldAt(vel, n, x + 1, y, z).z - whitewater3dFieldAt(vel, n, x - 1, y, z).z) / spanX;
  const duyDx = (whitewater3dFieldAt(vel, n, x + 1, y, z).y - whitewater3dFieldAt(vel, n, x - 1, y, z).y) / spanX;
  const duxDy = (whitewater3dFieldAt(vel, n, x, y + 1, z).x - whitewater3dFieldAt(vel, n, x, y - 1, z).x) / spanY;
  return { x: duzDy - duyDz, y: duxDz - duzDx, z: duyDx - duxDy };
}

/** Divergence with backward differences (mirrors ww3Divergence). */
export function whitewater3dDivergence(vel: Float32Array, n: number, x: number, y: number, z: number): number {
  const vC = whitewater3dFieldAt(vel, n, x, y, z);
  const vL = whitewater3dFieldAt(vel, n, x - 1, y, z);
  const vB = whitewater3dFieldAt(vel, n, x, y - 1, z);
  const vD = whitewater3dFieldAt(vel, n, x, y, z - 1);
  return (vC.x - vL.x) + (vC.y - vB.y) + (vC.z - vD.z);
}

/** Agitation source: |curl| + convergence (mirrors ww3Source). */
export function whitewater3dSource(vel: Float32Array, n: number, x: number, y: number, z: number): number {
  const w = whitewater3dCurl(vel, n, x, y, z);
  return Math.hypot(w.x, w.y, w.z) + Math.max(0, -whitewater3dDivergence(vel, n, x, y, z));
}

/** Surface normal from phi's gradient (the flip3dNormal
 *  arithmetic, kept local so this module stays dependency-free
 *  like the 2D twin). */
export function whitewater3dNormal(
  phi: Float32Array, n: number, x: number, y: number, z: number,
): { x: number; y: number; z: number } {
  const spanX = clampedTapSpan(x, n) > 0 ? clampedTapSpan(x, n) : 1;
  const spanY = clampedTapSpan(y, n) > 0 ? clampedTapSpan(y, n) : 1;
  const spanZ = clampedTapSpan(z, n) > 0 ? clampedTapSpan(z, n) : 1;
  const gx = (phi[idx3(n, clampCell3(x + 1, n), y, z)] - phi[idx3(n, clampCell3(x - 1, n), y, z)]) / spanX;
  const gy = (phi[idx3(n, x, clampCell3(y + 1, n), z)] - phi[idx3(n, x, clampCell3(y - 1, n), z)]) / spanY;
  const gz = (phi[idx3(n, x, y, clampCell3(z + 1, n))] - phi[idx3(n, x, y, clampCell3(z - 1, n))]) / spanZ;
  const len = Math.hypot(gx, gy, gz);
  if (len < 1e-9) return { x: 0, y: 0, z: 0 };
  return { x: gx / len, y: gy / len, z: gz / len };
}

export interface Whitewater3dSpawn {
  spawned: boolean;
  cellI: number;
  cellJ: number;
  cellK: number;
  factor: number;
  /** World birth position, projected onto the surface. */
  x: number;
  y: number;
  z: number;
  /** Birth velocity: grid PIC + normal pop (before hash spread). */
  vx: number;
  vy: number;
  vz: number;
}

/** The full 3D spawn decision for one slot on one tick,
 *  mirroring findWw3Spawn minus the in-cell jitter / spread. */
export function whitewater3dSpawnDecision(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  wwIdx: number;
  tick: number;
  threshold: number;
  amount: number;
  halfExtent: number;
  /** Grid -> particle velocity scale (pyroGridVelScale form). */
  velScale: number;
}): Whitewater3dSpawn {
  const { vel, phi, chi, n, wwIdx, tick, threshold, amount, halfExtent, velScale } = args;
  const { i, j, k } = whitewater3dCandidateCell(wwIdx, tick, n);
  const idx = idx3(n, i, j, k);
  const phiHere = phi[idx];
  const inBand = Math.abs(phiHere) <= WHITEWATER3D_SURFACE_BAND && chi[idx] >= 0.5;
  const factor = inBand ? whitewaterFoamFactor(whitewater3dSource(vel, n, i, j, k), threshold) : 0;
  const gate = whitewaterSpawnGate(wwIdx, tick);
  const spawned = gate < Math.min(1, Math.max(0, factor * amount));
  const normal = whitewater3dNormal(phi, n, i, j, k);
  const cellWorld = (2 * halfExtent) / n;
  // Cell centre in world, then projected onto phi = 0 along the
  // gradient: world offset = -normal * phi (phi is in cells).
  const cx = ((i + 0.5) / n - 0.5) * 2 * halfExtent - normal.x * phiHere * cellWorld;
  const cy = ((j + 0.5) / n - 0.5) * 2 * halfExtent - normal.y * phiHere * cellWorld;
  const cz = ((k + 0.5) / n - 0.5) * 2 * halfExtent - normal.z * phiHere * cellWorld;
  const gv = whitewater3dFieldAt(vel, n, i, j, k);
  const pop = (0.25 + 0.75 * whitewaterHash(wwIdx * 9.31 + tick)) * WHITEWATER_POP_SPEED;
  return {
    spawned,
    cellI: i,
    cellJ: j,
    cellK: k,
    factor,
    x: cx,
    y: cy,
    z: cz,
    vx: gv.x * velScale + normal.x * pop,
    vy: gv.y * velScale + normal.y * pop,
    vz: gv.z * velScale + normal.z * pop,
  };
}

/** Expected spawn count over the pool for one tick (the 3D
 *  analogue of whitewaterExpectedSpawns). */
export function whitewater3dExpectedSpawns(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  tick: number;
  threshold: number;
  amount: number;
  slots?: number;
}): number {
  const slots = args.slots ?? WHITEWATER_TEX_SIZE * WHITEWATER_TEX_SIZE;
  let sum = 0;
  for (let s = 0; s < slots; s++) {
    const { i, j, k } = whitewater3dCandidateCell(s, args.tick, args.n);
    const idx = idx3(args.n, i, j, k);
    if (Math.abs(args.phi[idx]) > WHITEWATER3D_SURFACE_BAND || args.chi[idx] < 0.5) continue;
    const factor = whitewaterFoamFactor(whitewater3dSource(args.vel, args.n, i, j, k), args.threshold);
    sum += Math.min(1, Math.max(0, factor * args.amount));
  }
  return sum;
}

// ── Whitewater populations: splash / mist separation (#465) ──
// The separation layer on top of the 3D foam above (RealFlow
// §4's foam / splash / mist distinction). The foam population
// is the system above, re-anchored as-is: its spawn gate, its
// grid-carried motion and its parameters are unchanged, and
// with the separation key off nothing in this section runs.
// Splash and mist are SEPARATE pools (their own ping-pong
// targets, passes and parameters in
// components/gpgpuShaderWhitewaterSeparation.ts), each with
// its own spawn condition and its own motion:
//
//   splash — droplets that DETACH from the free surface: the
//     candidate cell must sit in the surface band on the
//     liquid side (like foam) AND the agitation source must
//     pass splash's own, higher threshold. Birth velocity is
//     the grid velocity plus a strong normal pop, and the
//     flight is ballistic: gravity only, no grid carry. A
//     droplet dies at its life end or when it falls back into
//     the liquid (phi < 0 at its cell), whichever comes first.
//   mist — fine droplets born of breakup in the MOST agitated
//     part of the band: the candidate cell must sit in the
//     surface band (either side — mist is the airborne
//     fraction, so no liquid-side requirement) AND the source
//     must pass mist's own, highest threshold. Motion is a
//     slow drift: velocity relaxes toward a fraction of the
//     grid velocity, a gentle buoyancy lifts it, and a hashed
//     diffusion jitter spreads it. It dies by age only, with
//     the longest life of the three populations.
//
// 3D only, honestly: the 2D sheet has no free surface (no
// phi), so the detachment and airborne conditions have no 2D
// counterpart to carry over unchanged; the 2D path keeps the
// single foam population exactly as before. Still one-way:
// neither pool writes back into the grid.

export type Whitewater3dPopulation = 'foam' | 'splash' | 'mist';

/** Splash birth pop speed along the surface normal (foam's
 *  WHITEWATER_POP_SPEED is 5.0; splash must LEAVE the surface,
 *  so its pop is well above foam's). */
export const WHITEWATER3D_SPLASH_POP_SPEED = 13.0;
/** Mist drift: the fraction of the grid velocity the mist
 *  velocity relaxes toward. */
export const WHITEWATER3D_MIST_DRIFT = 0.3;
/** Mist carry rate (1/s; foam's grid carry is 4.0 — mist is
 *  dragged far more weakly, so it lingers). */
export const WHITEWATER3D_MIST_CARRY_RATE = 1.5;
/** Mist buoyancy (pool velocity units per second added to
 *  vy before the carry relax bounds it). */
export const WHITEWATER3D_MIST_BUOYANCY = 2.2;
/** Mist diffusion: hashed per-tick position jitter scale
 *  (world units per second of random walk). */
export const WHITEWATER3D_MIST_DIFFUSION = 0.35;

/** vec3 hash in [-0.5, 0.5)^3 (mirrors ww3Hash3 in the foam
 *  shader and wwpHash3 in the separation shader). */
export function whitewater3dHash3(n: number): { x: number; y: number; z: number } {
  return {
    x: whitewaterHash(n + 0.13) - 0.5,
    y: whitewaterHash(n + 17.71) - 0.5,
    z: whitewaterHash(n + 41.37) - 0.5,
  };
}

/** The candidate cell a SPLASH slot probes on a tick — its
 *  own hash salts, independent of foam's and mist's, so the
 *  three pools never probe in lockstep (mirrors
 *  findWwsSpawn). */
export function whitewater3dSplashCandidateCell(wwIdx: number, tick: number, n: number): { i: number; j: number; k: number } {
  return {
    i: Math.floor(whitewaterHash(wwIdx * 17.71 + tick * 7.13) * n),
    j: Math.floor(whitewaterHash(wwIdx * 5.39 + tick * 19.77) * n),
    k: Math.floor(whitewaterHash(wwIdx * 11.93 + tick * 3.61) * n),
  };
}

/** The candidate cell a MIST slot probes on a tick — its own
 *  hash salts again (mirrors findWwmSpawn). */
export function whitewater3dMistCandidateCell(wwIdx: number, tick: number, n: number): { i: number; j: number; k: number } {
  return {
    i: Math.floor(whitewaterHash(wwIdx * 7.31 + tick * 11.77) * n),
    j: Math.floor(whitewaterHash(wwIdx * 19.13 + tick * 5.93) * n),
    k: Math.floor(whitewaterHash(wwIdx * 3.97 + tick * 17.31) * n),
  };
}

export interface Whitewater3dPopulationSpawn extends Whitewater3dSpawn {
  /** The agitation source at the candidate cell (0 when the
   *  cell is outside the population's band rule). */
  source: number;
}

const populationBirth = (
  phi: Float32Array, n: number, i: number, j: number, k: number, halfExtent: number,
): { x: number; y: number; z: number; nx: number; ny: number; nz: number } => {
  const phiHere = phi[idx3(n, i, j, k)];
  const normal = whitewater3dNormal(phi, n, i, j, k);
  const cellWorld = (2 * halfExtent) / n;
  return {
    x: ((i + 0.5) / n - 0.5) * 2 * halfExtent - normal.x * phiHere * cellWorld,
    y: ((j + 0.5) / n - 0.5) * 2 * halfExtent - normal.y * phiHere * cellWorld,
    z: ((k + 0.5) / n - 0.5) * 2 * halfExtent - normal.z * phiHere * cellWorld,
    nx: normal.x,
    ny: normal.y,
    nz: normal.z,
  };
};

/** The full SPLASH spawn decision for one slot on one tick,
 *  mirroring findWwsSpawn minus the in-cell jitter / spread.
 *  Distinct from foam's decision in condition (own candidate
 *  salts, own threshold, own gate salt) and in birth velocity
 *  (the detachment pop). */
export function whitewater3dSplashSpawnDecision(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  wwIdx: number;
  tick: number;
  threshold: number;
  amount: number;
  halfExtent: number;
  velScale: number;
}): Whitewater3dPopulationSpawn {
  const { vel, phi, chi, n, wwIdx, tick, threshold, amount, halfExtent, velScale } = args;
  const { i, j, k } = whitewater3dSplashCandidateCell(wwIdx, tick, n);
  const idx = idx3(n, i, j, k);
  const inBand = Math.abs(phi[idx]) <= WHITEWATER3D_SURFACE_BAND && chi[idx] >= 0.5;
  const source = inBand ? whitewater3dSource(vel, n, i, j, k) : 0;
  const factor = inBand ? whitewaterFoamFactor(source, threshold) : 0;
  const gate = whitewaterHash(wwIdx * 23.17 + tick * 9.71);
  const spawned = gate < Math.min(1, Math.max(0, factor * amount));
  const b = populationBirth(phi, n, i, j, k, halfExtent);
  const gv = whitewater3dFieldAt(vel, n, i, j, k);
  const pop = (0.6 + 0.8 * whitewaterHash(wwIdx * 13.97 + tick)) * WHITEWATER3D_SPLASH_POP_SPEED;
  return {
    spawned,
    cellI: i,
    cellJ: j,
    cellK: k,
    factor,
    source,
    x: b.x,
    y: b.y,
    z: b.z,
    vx: gv.x * velScale + b.nx * pop,
    vy: gv.y * velScale + b.ny * pop,
    vz: gv.z * velScale + b.nz * pop,
  };
}

/** Splash life variation at spawn (mirrors the splash
 *  passes): the key's life scaled into [0.6, 1.4) by the
 *  splash pool's own (slot, tick) hash. */
export function whitewater3dSplashSpawnLife(wwIdx: number, tick: number, baseLife: number): number {
  return baseLife * (0.6 + 0.8 * whitewaterHash(wwIdx * 19.7 + tick * 1.3));
}

/** The full MIST spawn decision for one slot on one tick,
 *  mirroring findWwmSpawn minus the in-cell jitter / spread.
 *  Distinct from foam and splash in condition (band on EITHER
 *  side — no liquid-side requirement — and its own highest
 *  threshold) and in birth velocity (a slow drift, not a
 *  pop). */
export function whitewater3dMistSpawnDecision(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  wwIdx: number;
  tick: number;
  threshold: number;
  amount: number;
  halfExtent: number;
  velScale: number;
}): Whitewater3dPopulationSpawn {
  const { vel, phi, n, wwIdx, tick, threshold, amount, halfExtent, velScale } = args;
  const { i, j, k } = whitewater3dMistCandidateCell(wwIdx, tick, n);
  const idx = idx3(n, i, j, k);
  const inBand = Math.abs(phi[idx]) <= WHITEWATER3D_SURFACE_BAND;
  const source = inBand ? whitewater3dSource(vel, n, i, j, k) : 0;
  const factor = inBand ? whitewaterFoamFactor(source, threshold) : 0;
  const gate = whitewaterHash(wwIdx * 29.31 + tick * 13.71);
  const spawned = gate < Math.min(1, Math.max(0, factor * amount));
  const b = populationBirth(phi, n, i, j, k, halfExtent);
  const gv = whitewater3dFieldAt(vel, n, i, j, k);
  const lift = 0.3 + 0.5 * whitewaterHash(wwIdx * 7.77 + tick);
  return {
    spawned,
    cellI: i,
    cellJ: j,
    cellK: k,
    factor,
    source,
    x: b.x,
    y: b.y,
    z: b.z,
    vx: gv.x * velScale * WHITEWATER3D_MIST_DRIFT + b.nx * lift,
    vy: gv.y * velScale * WHITEWATER3D_MIST_DRIFT + b.ny * lift,
    vz: gv.z * velScale * WHITEWATER3D_MIST_DRIFT + b.nz * lift,
  };
}

/** Mist life variation at spawn (mirrors the mist passes):
 *  the key's life scaled into [0.75, 1.25) by the mist pool's
 *  own (slot, tick) hash — a narrower, longer-lived spread
 *  than foam's or splash's. */
export function whitewater3dMistSpawnLife(wwIdx: number, tick: number, baseLife: number): number {
  return baseLife * (0.75 + 0.5 * whitewaterHash(wwIdx * 27.3 + tick * 1.7));
}

/** Expected splash spawn count over the splash pool for one
 *  tick (per-slot probabilities summed, amount folded in). */
export function whitewater3dSplashExpectedSpawns(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  tick: number;
  threshold: number;
  amount: number;
  slots?: number;
}): number {
  const slots = args.slots ?? WHITEWATER_TEX_SIZE * WHITEWATER_TEX_SIZE;
  let sum = 0;
  for (let s = 0; s < slots; s++) {
    const { i, j, k } = whitewater3dSplashCandidateCell(s, args.tick, args.n);
    const idx = idx3(args.n, i, j, k);
    if (Math.abs(args.phi[idx]) > WHITEWATER3D_SURFACE_BAND || args.chi[idx] < 0.5) continue;
    const factor = whitewaterFoamFactor(whitewater3dSource(args.vel, args.n, i, j, k), args.threshold);
    sum += Math.min(1, Math.max(0, factor * args.amount));
  }
  return sum;
}

/** Expected mist spawn count over the mist pool for one tick.
 *  The band rule has no liquid-side requirement, so air-side
 *  band cells contribute here (and only here). */
export function whitewater3dMistExpectedSpawns(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  tick: number;
  threshold: number;
  amount: number;
  slots?: number;
}): number {
  const slots = args.slots ?? WHITEWATER_TEX_SIZE * WHITEWATER_TEX_SIZE;
  let sum = 0;
  for (let s = 0; s < slots; s++) {
    const { i, j, k } = whitewater3dMistCandidateCell(s, args.tick, args.n);
    const idx = idx3(args.n, i, j, k);
    if (Math.abs(args.phi[idx]) > WHITEWATER3D_SURFACE_BAND) continue;
    const factor = whitewaterFoamFactor(whitewater3dSource(args.vel, args.n, i, j, k), args.threshold);
    sum += Math.min(1, Math.max(0, factor * args.amount));
  }
  return sum;
}

export interface Whitewater3dParticleState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
}

/** The grid cell containing a world position (the inverse of
 *  the spawn mapping), edge-clamped. */
const worldToCell3 = (v: number, halfExtent: number, n: number): number =>
  clampCell3(Math.floor((v / (2 * halfExtent) + 0.5) * n), n);

const clampSpeed3 = (s: Whitewater3dParticleState): void => {
  const spd = Math.hypot(s.vx, s.vy, s.vz);
  if (spd > 350) {
    const f = 350 / spd;
    s.vx *= f;
    s.vy *= f;
    s.vz *= f;
  }
};

/** One SPLASH step (the twin of the splash velocity +
 *  position passes combined): gravity only — no grid carry,
 *  that absence IS the ballistic character. The droplet dies
 *  when its age reaches its life, or when the position it
 *  lands in is back inside the liquid (phi < 0): the position
 *  pass writes age = life, the pool's death encoding. */
export function whitewater3dSplashStep(args: {
  state: Whitewater3dParticleState;
  phi: Float32Array;
  n: number;
  halfExtent: number;
  dt: number;
  /** Scene gravity scale (gpgpuGravity; the passes apply it
   *  as gravity * 9.8, the main pool's form). */
  gravity: number;
}): Whitewater3dParticleState {
  const { state, phi, n, halfExtent, dt, gravity } = args;
  const s: Whitewater3dParticleState = { ...state };
  s.vy -= gravity * 9.8 * dt;
  clampSpeed3(s);
  s.x = Math.max(-halfExtent, Math.min(halfExtent, s.x + s.vx * dt * 60));
  s.y = Math.max(-halfExtent, Math.min(halfExtent, s.y + s.vy * dt * 60));
  s.z = Math.max(-halfExtent, Math.min(halfExtent, s.z + s.vz * dt * 60));
  s.age += dt;
  const ci = worldToCell3(s.x, halfExtent, n);
  const cj = worldToCell3(s.y, halfExtent, n);
  const ck = worldToCell3(s.z, halfExtent, n);
  if (phi[idx3(n, ci, cj, ck)] < 0 && s.age < s.life) s.age = s.life;
  return s;
}

/** One MIST step (the twin of the mist velocity + position
 *  passes combined): the velocity relaxes toward the drift
 *  fraction of the grid velocity at the particle's own cell,
 *  buoyancy lifts it gently against that relax, and a hashed
 *  diffusion jitter spreads the position. No surface death —
 *  mist fades by age alone. */
export function whitewater3dMistStep(args: {
  state: Whitewater3dParticleState;
  vel: Float32Array;
  n: number;
  halfExtent: number;
  dt: number;
  velScale: number;
  wwIdx: number;
  tick: number;
}): Whitewater3dParticleState {
  const { state, vel, n, halfExtent, dt, velScale, wwIdx, tick } = args;
  const s: Whitewater3dParticleState = { ...state };
  const ci = worldToCell3(s.x, halfExtent, n);
  const cj = worldToCell3(s.y, halfExtent, n);
  const ck = worldToCell3(s.z, halfExtent, n);
  const gv = whitewater3dFieldAt(vel, n, ci, cj, ck);
  const relax = Math.min(1, Math.max(0, dt * WHITEWATER3D_MIST_CARRY_RATE));
  s.vx += (gv.x * velScale * WHITEWATER3D_MIST_DRIFT - s.vx) * relax;
  s.vy += (gv.y * velScale * WHITEWATER3D_MIST_DRIFT - s.vy) * relax;
  s.vz += (gv.z * velScale * WHITEWATER3D_MIST_DRIFT - s.vz) * relax;
  s.vy += WHITEWATER3D_MIST_BUOYANCY * dt;
  clampSpeed3(s);
  const jit = whitewater3dHash3(wwIdx * 3.3 + tick);
  s.x = Math.max(-halfExtent, Math.min(halfExtent, s.x + s.vx * dt * 60 + jit.x * WHITEWATER3D_MIST_DIFFUSION * dt * 60));
  s.y = Math.max(-halfExtent, Math.min(halfExtent, s.y + s.vy * dt * 60 + jit.y * WHITEWATER3D_MIST_DIFFUSION * dt * 60));
  s.z = Math.max(-halfExtent, Math.min(halfExtent, s.z + s.vz * dt * 60 + jit.z * WHITEWATER3D_MIST_DIFFUSION * dt * 60));
  s.age += dt;
  return s;
}

// ── Whitewater groups: bubble / spray (U4-5) ──
// The U4-5 three-group separation (the ledger row's own
// vocabulary: Foam / Bubble / Spray — the surface, the liquid
// interior and the air above it), layered on top of the #465
// separation above. Foam is the pre-existing population at the
// head of this module, re-anchored by #465: its spawn gate,
// motion and parameters are unchanged, and with the groups key
// off nothing in this section runs.
//
// Bubble and spray are NEW, SEPARATE pools (their own ping-pong
// targets, passes and parameters in
// components/gpgpuShaderWhitewaterGroups.ts), each with its own
// spawn condition and its own motion:
//
//   bubble — air entrained INTO the liquid: the candidate cell
//     must sit in the surface band on the DEEP side
//     (-BAND <= phi < 0, liquid side) AND the agitation source
//     must pass bubble's own threshold. Birth is at the cell
//     itself (inside the liquid, not projected onto the
//     surface), with the grid velocity plus a small entrainment
//     pull into the liquid along -normal. Motion is the
//     liquid's own: the velocity relaxes toward the grid
//     velocity while buoyancy lifts it back up. A bubble dies
//     at its life end or when it reaches the surface
//     (phi >= 0 at its cell) and merges back into it.
//   spray — the airborne jet fraction ABOVE the surface: the
//     candidate cell must sit in the surface band on the AIR
//     side (0 < phi <= BAND, chi < 0.5) AND the source must
//     pass spray's own threshold. Birth is projected onto the
//     surface (phi = 0), with the grid velocity plus a fast,
//     narrow jet along the normal. Flight is ballistic with a
//     slight air drag. It dies at its life end or when it
//     falls back into the liquid (phi < 0 at its cell).
//
// These are NOT #465's splash / mist under new names, and the
// two systems are not folded into each other: splash detaches
// from the liquid side of the band and mist is born of the
// band's most agitated part on either side, while bubble lives
// below the surface and spray is born from the band's air
// side. A particle belongs to exactly one population by pool
// construction, across both systems. Identification is by pool
// composition only — no species IDs, no connection to the
// secondary-emission grammar or to the U2-2 species / group
// layers. Pool sizing and budget numbers are U4-3a's concern;
// this unit passes the group identification only, on the
// established fixed 64x64 pool form.
//
// 3D only, for the same reason as #465: the 2D sheet has no
// free surface (no phi), so neither condition has a 2D
// counterpart; the 2D path keeps the single foam population
// exactly as before. WebGL only, like the foam and #465
// systems it layers on. Still one-way: neither pool writes
// back into the grid.

/** U4-5's three groups. 'foam' names the pre-existing foam
 *  population (the system at the head of this module); 'bubble'
 *  and 'spray' are the new pools of this section. Distinct from
 *  Whitewater3dPopulation (#465's foam / splash / mist), which
 *  is a separate system with its own pools. */
export type Whitewater3dGroup = 'foam' | 'bubble' | 'spray';

/** Bubble entrainment pull at birth, into the liquid along
 *  -normal (pool velocity units; the birth hash scales it into
 *  [0.6, 1.4) of this value). */
export const WHITEWATER3D_BUBBLE_ENTRAIN = 2.0;
/** Bubble carry rate (1/s): the velocity relaxes toward the
 *  grid velocity at the bubble's own cell (foam's grid carry
 *  is 4.0; a bubble is dragged a little less willingly). */
export const WHITEWATER3D_BUBBLE_CARRY_RATE = 3.0;
/** Bubble buoyancy (pool velocity units per second added to
 *  vy before the carry relax bounds it): what makes a bubble a
 *  bubble — it rises back toward the surface it was torn from. */
export const WHITEWATER3D_BUBBLE_BUOYANCY = 5.0;
/** Spray jet speed along the surface normal at birth (foam's
 *  pop is 5.0, splash's detachment pop is 13.0; the spray jet
 *  is the fastest, narrowest ejection of the three). The birth
 *  hash scales it into [0.7, 1.3) of this value. */
export const WHITEWATER3D_SPRAY_JET_SPEED = 18.0;
/** Spray air drag (1/s): the flight velocity is scaled by
 *  max(0, 1 - DRAG * dt) each step, on top of gravity. Splash
 *  flies drag-free; the drag is spray's own character. */
export const WHITEWATER3D_SPRAY_DRAG_RATE = 0.6;

/** The candidate cell a BUBBLE slot probes on a tick — its own
 *  hash salts, independent of foam's, splash's, mist's and
 *  spray's, so the pools never probe in lockstep (mirrors
 *  findWwbSpawn). */
export function whitewater3dBubbleCandidateCell(wwIdx: number, tick: number, n: number): { i: number; j: number; k: number } {
  return {
    i: Math.floor(whitewaterHash(wwIdx * 23.71 + tick * 3.97) * n),
    j: Math.floor(whitewaterHash(wwIdx * 9.13 + tick * 21.31) * n),
    k: Math.floor(whitewaterHash(wwIdx * 15.57 + tick * 8.23) * n),
  };
}

/** The candidate cell a SPRAY slot probes on a tick — its own
 *  hash salts again (mirrors findWwrSpawn). */
export function whitewater3dSprayCandidateCell(wwIdx: number, tick: number, n: number): { i: number; j: number; k: number } {
  return {
    i: Math.floor(whitewaterHash(wwIdx * 27.13 + tick * 9.29) * n),
    j: Math.floor(whitewaterHash(wwIdx * 12.47 + tick * 4.71) * n),
    k: Math.floor(whitewaterHash(wwIdx * 6.83 + tick * 23.57) * n),
  };
}

/** The full BUBBLE spawn decision for one slot on one tick,
 *  mirroring findWwbSpawn minus the in-cell jitter / spread.
 *  Distinct from foam's and splash's decisions in condition
 *  (the DEEP side of the band: -BAND <= phi < 0, liquid side,
 *  own candidate salts, own threshold, own gate salt), in
 *  birth position (the cell itself, inside the liquid — no
 *  projection onto the surface) and in birth velocity (the
 *  entrainment pull into the liquid). */
export function whitewater3dBubbleSpawnDecision(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  wwIdx: number;
  tick: number;
  threshold: number;
  amount: number;
  halfExtent: number;
  velScale: number;
}): Whitewater3dPopulationSpawn {
  const { vel, phi, chi, n, wwIdx, tick, threshold, amount, halfExtent, velScale } = args;
  const { i, j, k } = whitewater3dBubbleCandidateCell(wwIdx, tick, n);
  const idx = idx3(n, i, j, k);
  const phiHere = phi[idx];
  const inBand = phiHere < 0 && phiHere >= -WHITEWATER3D_SURFACE_BAND && chi[idx] >= 0.5;
  const source = inBand ? whitewater3dSource(vel, n, i, j, k) : 0;
  const factor = inBand ? whitewaterFoamFactor(source, threshold) : 0;
  const gate = whitewaterHash(wwIdx * 31.73 + tick * 7.97);
  const spawned = gate < Math.min(1, Math.max(0, factor * amount));
  const normal = whitewater3dNormal(phi, n, i, j, k);
  const gv = whitewater3dFieldAt(vel, n, i, j, k);
  const entrain = (0.6 + 0.8 * whitewaterHash(wwIdx * 17.39 + tick)) * WHITEWATER3D_BUBBLE_ENTRAIN;
  return {
    spawned,
    cellI: i,
    cellJ: j,
    cellK: k,
    factor,
    source,
    x: ((i + 0.5) / n - 0.5) * 2 * halfExtent,
    y: ((j + 0.5) / n - 0.5) * 2 * halfExtent,
    z: ((k + 0.5) / n - 0.5) * 2 * halfExtent,
    vx: gv.x * velScale - normal.x * entrain,
    vy: gv.y * velScale - normal.y * entrain,
    vz: gv.z * velScale - normal.z * entrain,
  };
}

/** Bubble life variation at spawn (mirrors the bubble
 *  passes): the key's life scaled into [0.7, 1.3) by the
 *  bubble pool's own (slot, tick) hash. */
export function whitewater3dBubbleSpawnLife(wwIdx: number, tick: number, baseLife: number): number {
  return baseLife * (0.7 + 0.6 * whitewaterHash(wwIdx * 23.9 + tick * 1.9));
}

/** The full SPRAY spawn decision for one slot on one tick,
 *  mirroring findWwrSpawn minus the in-cell jitter / spread.
 *  Distinct from splash's decision in condition (the AIR side
 *  of the band: 0 < phi <= BAND, chi < 0.5 — spray is born
 *  from cells already above the surface — with own candidate
 *  salts, own threshold, own gate salt) and in birth velocity
 *  (the fast jet). The birth position is projected onto the
 *  surface, like foam's and splash's: spray is born AT the
 *  surface it is ejected from. */
export function whitewater3dSpraySpawnDecision(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  wwIdx: number;
  tick: number;
  threshold: number;
  amount: number;
  halfExtent: number;
  velScale: number;
}): Whitewater3dPopulationSpawn {
  const { vel, phi, chi, n, wwIdx, tick, threshold, amount, halfExtent, velScale } = args;
  const { i, j, k } = whitewater3dSprayCandidateCell(wwIdx, tick, n);
  const idx = idx3(n, i, j, k);
  const phiHere = phi[idx];
  const inBand = phiHere > 0 && phiHere <= WHITEWATER3D_SURFACE_BAND && chi[idx] < 0.5;
  const source = inBand ? whitewater3dSource(vel, n, i, j, k) : 0;
  const factor = inBand ? whitewaterFoamFactor(source, threshold) : 0;
  const gate = whitewaterHash(wwIdx * 37.19 + tick * 11.13);
  const spawned = gate < Math.min(1, Math.max(0, factor * amount));
  const b = populationBirth(phi, n, i, j, k, halfExtent);
  const gv = whitewater3dFieldAt(vel, n, i, j, k);
  const jet = (0.7 + 0.6 * whitewaterHash(wwIdx * 21.53 + tick)) * WHITEWATER3D_SPRAY_JET_SPEED;
  return {
    spawned,
    cellI: i,
    cellJ: j,
    cellK: k,
    factor,
    source,
    x: b.x,
    y: b.y,
    z: b.z,
    vx: gv.x * velScale + b.nx * jet,
    vy: gv.y * velScale + b.ny * jet,
    vz: gv.z * velScale + b.nz * jet,
  };
}

/** Spray life variation at spawn (mirrors the spray passes):
 *  the key's life scaled into [0.6, 1.4) by the spray pool's
 *  own (slot, tick) hash. */
export function whitewater3dSpraySpawnLife(wwIdx: number, tick: number, baseLife: number): number {
  return baseLife * (0.6 + 0.8 * whitewaterHash(wwIdx * 25.7 + tick * 1.1));
}

/** Expected bubble spawn count over the bubble pool for one
 *  tick (per-slot probabilities summed, amount folded in).
 *  Only the deep side of the band contributes. */
export function whitewater3dBubbleExpectedSpawns(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  tick: number;
  threshold: number;
  amount: number;
  slots?: number;
}): number {
  const slots = args.slots ?? WHITEWATER_TEX_SIZE * WHITEWATER_TEX_SIZE;
  let sum = 0;
  for (let s = 0; s < slots; s++) {
    const { i, j, k } = whitewater3dBubbleCandidateCell(s, args.tick, args.n);
    const idx = idx3(args.n, i, j, k);
    const phiHere = args.phi[idx];
    if (!(phiHere < 0 && phiHere >= -WHITEWATER3D_SURFACE_BAND) || args.chi[idx] < 0.5) continue;
    const factor = whitewaterFoamFactor(whitewater3dSource(args.vel, args.n, i, j, k), args.threshold);
    sum += Math.min(1, Math.max(0, factor * args.amount));
  }
  return sum;
}

/** Expected spray spawn count over the spray pool for one
 *  tick. Only the air side of the band contributes (and only
 *  here — foam, splash and bubble all require the liquid
 *  side, mist takes either side). */
export function whitewater3dSprayExpectedSpawns(args: {
  vel: Float32Array;
  phi: Float32Array;
  chi: Float32Array;
  n: number;
  tick: number;
  threshold: number;
  amount: number;
  slots?: number;
}): number {
  const slots = args.slots ?? WHITEWATER_TEX_SIZE * WHITEWATER_TEX_SIZE;
  let sum = 0;
  for (let s = 0; s < slots; s++) {
    const { i, j, k } = whitewater3dSprayCandidateCell(s, args.tick, args.n);
    const idx = idx3(args.n, i, j, k);
    const phiHere = args.phi[idx];
    if (!(phiHere > 0 && phiHere <= WHITEWATER3D_SURFACE_BAND) || args.chi[idx] >= 0.5) continue;
    const factor = whitewaterFoamFactor(whitewater3dSource(args.vel, args.n, i, j, k), args.threshold);
    sum += Math.min(1, Math.max(0, factor * args.amount));
  }
  return sum;
}

/** One BUBBLE step (the twin of the bubble velocity + position
 *  passes combined): the velocity relaxes toward the grid
 *  velocity at the bubble's own cell, buoyancy lifts it
 *  against that relax, and the position integrates. The
 *  bubble dies when its age reaches its life, or when the
 *  position it lands in has reached the surface (phi >= 0):
 *  the position pass writes age = life, the pool's death
 *  encoding. No mist-style diffusion — a bubble is carried by
 *  the liquid, not spread by the air. */
export function whitewater3dBubbleStep(args: {
  state: Whitewater3dParticleState;
  vel: Float32Array;
  phi: Float32Array;
  n: number;
  halfExtent: number;
  dt: number;
  velScale: number;
}): Whitewater3dParticleState {
  const { state, vel, phi, n, halfExtent, dt, velScale } = args;
  const s: Whitewater3dParticleState = { ...state };
  const ci = worldToCell3(s.x, halfExtent, n);
  const cj = worldToCell3(s.y, halfExtent, n);
  const ck = worldToCell3(s.z, halfExtent, n);
  const gv = whitewater3dFieldAt(vel, n, ci, cj, ck);
  const relax = Math.min(1, Math.max(0, dt * WHITEWATER3D_BUBBLE_CARRY_RATE));
  s.vx += (gv.x * velScale - s.vx) * relax;
  s.vy += (gv.y * velScale - s.vy) * relax;
  s.vz += (gv.z * velScale - s.vz) * relax;
  s.vy += WHITEWATER3D_BUBBLE_BUOYANCY * dt;
  clampSpeed3(s);
  s.x = Math.max(-halfExtent, Math.min(halfExtent, s.x + s.vx * dt * 60));
  s.y = Math.max(-halfExtent, Math.min(halfExtent, s.y + s.vy * dt * 60));
  s.z = Math.max(-halfExtent, Math.min(halfExtent, s.z + s.vz * dt * 60));
  s.age += dt;
  const ni = worldToCell3(s.x, halfExtent, n);
  const nj = worldToCell3(s.y, halfExtent, n);
  const nk = worldToCell3(s.z, halfExtent, n);
  if (phi[idx3(n, ni, nj, nk)] >= 0 && s.age < s.life) s.age = s.life;
  return s;
}

/** One SPRAY step (the twin of the spray velocity + position
 *  passes combined): gravity pulls the jet down and the air
 *  drag scales the whole velocity, every step — the drag is
 *  what separates spray's flight from splash's drag-free
 *  ballistic arc. The droplet dies when its age reaches its
 *  life, or when the position it lands in is back inside the
 *  liquid (phi < 0): the position pass writes age = life. */
export function whitewater3dSprayStep(args: {
  state: Whitewater3dParticleState;
  phi: Float32Array;
  n: number;
  halfExtent: number;
  dt: number;
  /** Scene gravity scale (gpgpuGravity; the passes apply it
   *  as gravity * 9.8, the main pool's form). */
  gravity: number;
}): Whitewater3dParticleState {
  const { state, phi, n, halfExtent, dt, gravity } = args;
  const s: Whitewater3dParticleState = { ...state };
  s.vy -= gravity * 9.8 * dt;
  const drag = Math.max(0, 1 - WHITEWATER3D_SPRAY_DRAG_RATE * dt);
  s.vx *= drag;
  s.vy *= drag;
  s.vz *= drag;
  clampSpeed3(s);
  s.x = Math.max(-halfExtent, Math.min(halfExtent, s.x + s.vx * dt * 60));
  s.y = Math.max(-halfExtent, Math.min(halfExtent, s.y + s.vy * dt * 60));
  s.z = Math.max(-halfExtent, Math.min(halfExtent, s.z + s.vz * dt * 60));
  s.age += dt;
  const ci = worldToCell3(s.x, halfExtent, n);
  const cj = worldToCell3(s.y, halfExtent, n);
  const ck = worldToCell3(s.z, halfExtent, n);
  if (phi[idx3(n, ci, cj, ck)] < 0 && s.age < s.life) s.age = s.life;
  return s;
}
