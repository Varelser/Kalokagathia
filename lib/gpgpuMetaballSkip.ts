// CGROUP-C5-METABALL-HOLD-CAP: the pure decision core for
// skipping a MarchingCubes rebuild while the particle content
// the rebuild would read provably cannot have moved.
//
// The rebuild in MetaballSystem reads exactly three things:
// the position readback buffer, the MarchingCubes object
// itself, and a small set of config values (the signature
// below). The position buffer is written by the GPGPU
// simulation: a particle's displacement since the last
// rebuild is bounded by the effective speed cap (the same
// cap the sort-reuse judge uses, lib/gpgpuSortReuse.ts)
// times the simulated time that advanced in between — the
// theoretical bound B = effectiveSpeedCap * Σ|dt|. The hold
// is claimed ONLY at B = 0: the field is a continuous
// function of the positions, so for any positive bound the
// rebuilt float geometry is not guaranteed identical; at
// B = 0 (the sim clock did not advance, Σ|dt| = 0) plus the
// guards below, the buffer is bit-identical and the rebuild
// would reproduce the current geometry exactly.
//
// The guards (draft §2.3):
//  1. contentEpoch — the supply advances it on every
//     discrete position-content change the bound cannot see
//     (pool re-initialisation / reseed, initial-state
//     application, spawn-generation restart, FLIP3D reseed)
//     and on every frame a position path whose dt = 0
//     neutrality is not certified is active (the mode gate:
//     rigid composition, Verlet inertia, grains projection,
//     SDF / mesh-SDF push-out, Vellum projection passes,
//     pointer paint, mask kill, group kill, rule kills and
//     rule / predation births — see the supply side).
//  2. signature — every config value the rebuild reads.
//  3. identity — the readback buffer object and the
//     MarchingCubes object must be the same objects the last
//     rebuild read / wrote.
//  4. supply — no feed (or an invalid recorded state) never
//     holds.
//
// Pure module: no THREE, no DOM — unit-tested directly
// (scripts/cgroup-c5-metaball-hold-cap.test.mjs).

import { effectiveSpeedCap } from './gpgpuSortReuse';

/** The supply GpgpuSystem publishes once per stepped frame. */
export interface MetaballHoldFeed {
  /** Σ|dt| (seconds) accumulated over every stepped frame. */
  advancedAbsSec: number;
  /** Discrete position-content changes (guard 1). */
  contentEpoch: number;
}

/** What the last rebuild consumed, recorded by the consumer. */
export interface MetaballHoldState {
  valid: boolean;
  advancedAbsSec: number;
  contentEpoch: number;
  signature: string;
  posToken: unknown;
  mcToken: unknown;
}

export function createMetaballHoldState(): MetaballHoldState {
  return {
    valid: false,
    advancedAbsSec: 0,
    contentEpoch: 0,
    signature: '',
    posToken: null,
    mcToken: null,
  };
}

/** The config values the rebuild reads (guard 2). */
export interface MetaballHoldSignatureParts {
  texSize: number;
  particleLimit: number;
  strength: number;
  subtract: number;
  isoLevel: number;
  bounceRadius: number;
}

export function metaballHoldSignature(parts: MetaballHoldSignatureParts): string {
  return [
    parts.texSize,
    parts.particleLimit,
    parts.strength,
    parts.subtract,
    parts.isoLevel,
    parts.bounceRadius,
  ].join('|');
}

export interface MetaballHoldInput {
  feed: MetaballHoldFeed | null;
  signature: string;
  /** Identity of the readback buffer (the Float32Array). */
  posToken: unknown;
  /** Identity of the MarchingCubes object. */
  mcToken: unknown;
  /** gpgpuMaxSpeed (0 = unlimited), for the bound. */
  maxSpeed: number;
}

/**
 * The theoretical displacement bound since the recorded
 * rebuild: effectiveSpeedCap * (feed.advancedAbsSec -
 * state.advancedAbsSec). Negative when the feed went
 * backwards (a fresh supply), which never holds.
 */
export function metaballDisplacementBound(
  state: MetaballHoldState,
  feed: MetaballHoldFeed,
  maxSpeed: number,
): number {
  return effectiveSpeedCap(maxSpeed) * (feed.advancedAbsSec - state.advancedAbsSec);
}

/**
 * 'hold' only when every guard passes and the bound is
 * exactly 0 — the one case where the rebuild is provably a
 * no-op. Everything else rebuilds.
 */
export function decideMetaballHold(
  state: MetaballHoldState,
  input: MetaballHoldInput,
): 'hold' | 'rebuild' {
  if (!input.feed) return 'rebuild';
  if (!state.valid) return 'rebuild';
  if (input.signature !== state.signature) return 'rebuild';
  if (input.posToken !== state.posToken) return 'rebuild';
  if (input.mcToken !== state.mcToken) return 'rebuild';
  if (input.feed.contentEpoch !== state.contentEpoch) return 'rebuild';
  const advanced = input.feed.advancedAbsSec - state.advancedAbsSec;
  if (!(advanced >= 0)) return 'rebuild';
  return metaballDisplacementBound(state, input.feed, input.maxSpeed) === 0
    ? 'hold'
    : 'rebuild';
}

/** Record a rebuild that actually ran, so later frames can hold against it. */
export function noteMetaballRebuilt(
  state: MetaballHoldState,
  input: MetaballHoldInput & { feed: MetaballHoldFeed },
): void {
  state.valid = true;
  state.advancedAbsSec = input.feed.advancedAbsSec;
  state.contentEpoch = input.feed.contentEpoch;
  state.signature = input.signature;
  state.posToken = input.posToken;
  state.mcToken = input.mcToken;
}
