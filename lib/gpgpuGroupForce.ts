/**
 * Group force house (86-line plan phase 2, unit U2-2;
 * XP §4-20 / Houdini §8 group interaction): the execution
 * side of the force-kind group relations ('attract' /
 * 'repel' / 'collide', declared through
 * lib/gpgpuGroupRelations.ts and resolved there toward
 * this house).
 *
 * What this house owns:
 *
 *  - The species correspondence. A named group joins the
 *    Particle Life species space through the definition's
 *    `particleLifeSpecies` field (lib/gpgpuGroups.ts). A
 *    particle's species is the texel-hash identity the
 *    Particle Life subsystem already uses (plSpecies in
 *    the velocity shader, the attrHash twin in
 *    lib/gpgpuAttributes.ts) — this house defines no
 *    species identity of its own, so the group forces and
 *    the Particle Life matrix always agree on which
 *    species a particle is. The species count is the
 *    gpgpuParticleLifeSpecies key, shared identically.
 *  - The pair tables. Resolved force relations fold into
 *    a stride-6 weight table (the Particle Life uniform
 *    shape) plus a collide flag table: 'attract' adds its
 *    declared weight (absent = 1), 'repel' subtracts,
 *    ordered-pair sums clamp to [-1, 1]; 'collide' stands
 *    as a flag. Relations whose groups carry no species
 *    assignment are still reported by the resolution
 *    mouth but never reach the tables (the skipped count),
 *    the same mouth discipline as the predation house.
 *  - The force law (CPU twin below; GLSL twin = the
 *    'group-force' chunk of the velocity main forces):
 *    the Particle Life law with beta = 0.3 — universal
 *    short-range repulsion for r < beta and a triangular
 *    weight band for beta <= r < 1 peaking at
 *    r = (1 + beta) / 2 — restricted to declared pairs:
 *    a pair with no weight and no collide flag feels
 *    nothing from this house, not even the universal
 *    repulsion. 'collide' adds a short-range exclusion
 *    inside the beta band, scaled by the collide
 *    strength key.
 *
 * Candidate enumeration contract (shared with unit U3-5,
 * ShapeCollision): the house consumes neighbour
 * candidates as (position, species) pairs — on the GPU
 * the shared stride loop over the position texture
 * (lib/gpgpuNeighborLoop.ts), on the CPU an explicit
 * candidate list — and identifies a pair by the ordered
 * species pair (selfSpecies, otherSpecies) indexing the
 * stride-6 tables. A consumer with a different candidate
 * source supplies the same pair shape.
 *
 * WebGPU: this unit ships the GLSL side only. The WGSL
 * velocity pass carries no group-force terms (explicit
 * refusal, recorded in the unit's implementation
 * record); a config that enables the house on the
 * WebGPU path gets no group force until a WGSL twin is
 * written.
 */

import { PARTICLE_LIFE_MAX_SPECIES } from './gpgpuParticleLife';
import { parseGpgpuGroups } from './gpgpuGroups';
import {
  resolveGroupRelations,
  type ResolvedGroupRelation,
} from './gpgpuGroupRelations';

/** The universal-repulsion band edge, shared with the
 *  Particle Life law (plBeta in the velocity shader). */
export const GROUP_FORCE_BETA = 0.3;

/** Table stride: the Particle Life species cap, so the
 *  tables share the Particle Life uniform shape. */
export const GROUP_FORCE_STRIDE = PARTICLE_LIFE_MAX_SPECIES;

export interface GroupForceTables {
  /** Ordered-pair weights, stride 6, clamped to [-1, 1]. */
  weights: Float32Array;
  /** Ordered-pair collide flags, stride 6 (0 / 1). */
  collide: Uint8Array;
  /** Ordered pairs carrying a weight or a collide flag. */
  pairs: number;
  /** Force relations dropped for a missing species
   *  assignment on either side. */
  skipped: number;
}

const clampWeight = (v: number): number => Math.max(-1, Math.min(1, v));

/**
 * Fold resolved relations into the pair tables. Only the
 * force house's relations are read; every other house's
 * relations pass through untouched (they are not this
 * house's supply).
 */
export function buildGroupForceTables(
  resolved: readonly ResolvedGroupRelation[],
): GroupForceTables {
  const weights = new Float32Array(GROUP_FORCE_STRIDE * GROUP_FORCE_STRIDE);
  const collide = new Uint8Array(GROUP_FORCE_STRIDE * GROUP_FORCE_STRIDE);
  let skipped = 0;
  for (const relation of resolved) {
    if (relation.house !== 'force') continue;
    const a = relation.fromSpecies;
    const b = relation.toSpecies;
    if (a === null || b === null) {
      skipped += 1;
      continue;
    }
    const idx = a * GROUP_FORCE_STRIDE + b;
    if (relation.kind === 'attract') weights[idx] += relation.weight ?? 1;
    else if (relation.kind === 'repel') weights[idx] -= relation.weight ?? 1;
    else if (relation.kind === 'collide') collide[idx] = 1;
  }
  let pairs = 0;
  for (let i = 0; i < weights.length; i++) {
    weights[i] = clampWeight(weights[i]);
    if (weights[i] !== 0 || collide[i] === 1) pairs += 1;
  }
  return { weights, collide, pairs, skipped };
}

/** The full mouth: raw group definitions + raw relation
 *  declarations → the pair tables. */
export function resolveGroupForceTables(
  groupsData: string | null | undefined,
  relationsData: string | null | undefined,
): GroupForceTables {
  return buildGroupForceTables(
    resolveGroupRelations(relationsData, parseGpgpuGroups(groupsData ?? '')),
  );
}

/** The collide table in the float shape the velocity
 *  material's uniform takes. */
export function flattenGroupForceCollide(tables: GroupForceTables): Float32Array {
  const out = new Float32Array(tables.collide.length);
  for (let i = 0; i < out.length; i++) out[i] = tables.collide[i];
  return out;
}

/**
 * The force law for one ordered pair at normalised
 * distance r = d / radius (CPU twin of the 'group-force'
 * chunk): positive = toward the other particle
 * (attraction), negative = away. Undeclared pairs
 * (weight 0, no collide) return exactly 0 at every r.
 */
export function groupForcePairScalar(
  weight: number,
  collide: boolean,
  r: number,
  collideStrength: number,
): number {
  if (!Number.isFinite(r) || r < 0 || r >= 1) return 0;
  if (weight === 0 && !collide) return 0;
  if (r < GROUP_FORCE_BETA) {
    let f = r / GROUP_FORCE_BETA - 1;
    if (collide) f -= (1 - r / GROUP_FORCE_BETA) * Math.max(0, collideStrength);
    return f;
  }
  const band = 1 - Math.abs(2 * r - 1 - GROUP_FORCE_BETA) / (1 - GROUP_FORCE_BETA);
  return band * weight;
}

/** One neighbour candidate, in the shared pair shape. */
export interface GroupForceCandidate {
  x: number;
  y: number;
  z: number;
  species: number;
}

/**
 * The house's force on one particle over an explicit
 * candidate list (CPU twin of the shader loop; the
 * shader's stride sampling is a GPU detail — the pair
 * identification and the law are the shared contract).
 * Returns the unnormalised accumulated force, before
 * the caller's strength / delta scaling.
 */
export function groupForceOnParticle(
  self: { x: number; y: number; z: number },
  selfSpecies: number,
  candidates: readonly GroupForceCandidate[],
  tables: GroupForceTables,
  radius: number,
  collideStrength: number,
): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  if (selfSpecies < 0 || selfSpecies >= GROUP_FORCE_STRIDE) return out;
  const rad = Math.max(radius, 1);
  for (const c of candidates) {
    if (c.species < 0 || c.species >= GROUP_FORCE_STRIDE) continue;
    const dx = c.x - self.x;
    const dy = c.y - self.y;
    const dz = c.z - self.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d >= rad || d <= 0.001) continue;
    const idx = selfSpecies * GROUP_FORCE_STRIDE + c.species;
    const s = groupForcePairScalar(
      tables.weights[idx],
      tables.collide[idx] === 1,
      d / rad,
      collideStrength,
    );
    if (s === 0) continue;
    out[0] += (dx / d) * s;
    out[1] += (dy / d) * s;
    out[2] += (dz / d) * s;
  }
  return out;
}

/** The config shape this house reads (structural subset
 *  of ParticleConfig). */
export interface GroupForceConfigShape {
  gpgpuGroupForceEnabled?: boolean;
  gpgpuGroupForceStrength?: number;
  gpgpuGroupForceRadius?: number;
  gpgpuGroupForceCollideStrength?: number;
  gpgpuGroupsData?: string;
  gpgpuGroupRelations?: string;
}

export interface GroupForceResolution {
  strength: number;
  radius: number;
  collideStrength: number;
}

const finiteOr = (v: number | undefined, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const clampRange = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));

/** Resolve the house's scalar keys with their defaults
 *  (off / 1 / 60 / 1) and clamps. */
export function resolveGroupForce(config: GroupForceConfigShape): GroupForceResolution {
  return {
    strength: clampRange(finiteOr(config.gpgpuGroupForceStrength, 1), 0, 3),
    radius: clampRange(finiteOr(config.gpgpuGroupForceRadius, 60), 1, 1000),
    collideStrength: clampRange(finiteOr(config.gpgpuGroupForceCollideStrength, 1), 0, 3),
  };
}

/**
 * The activity predicate the shader variant gates on:
 * the enable key stands AND at least one declared pair
 * reaches the tables. An enabled-but-undeclared config
 * keeps the stock shader byte-identical.
 */
export function groupForceActive(config: GroupForceConfigShape): boolean {
  if (config.gpgpuGroupForceEnabled !== true) return false;
  return resolveGroupForceTables(config.gpgpuGroupsData, config.gpgpuGroupRelations).pairs > 0;
}
