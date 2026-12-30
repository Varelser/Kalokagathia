import type { ParticleConfig } from '../types';
import { parseSpeciesSet } from './gpgpuSpeciesGrammar';

/**
 * Particle types of the main pool's draw (U7-7 M stage 2).
 *
 * gpgpuGeomMode is the type selector. Its values fall into two
 * draw families:
 *   - the point family ('point' and 'streaklet'), drawn by the
 *     points material;
 *   - the solid family (every other value, 'quad' included),
 *     drawn by the instanced geometry material.
 * Every site that used to compare against 'point' asks here, so
 * a new type joins its family in one place.
 */
export function isPointFamilyGeomMode(mode: string): boolean {
  return mode === 'point' || mode === 'streaklet';
}

// ── Textured polygon ('quad') ───────────────────────────────
//
// One flat 1x1 plate per particle in the instance's local XY
// plane (normal +Z), so it follows the per-particle posture the
// solids already have (velocity align / spin / orient channel).
// The plate carries its own UV in a dedicated attribute:
// (u, v, 1). Any other base geometry drawn by the same material
// (another species zone) has no such attribute and reads the
// material's default (0, 0, 0), whose third component keeps the
// image off it. OBJ UVs are not involved anywhere.

/** Attribute name of the plate's (u, v, isPlate) triple. */
export const PLATE_UV_ATTRIBUTE = 'aPlateUv';

/** Whether any draw of the solid family contains the plate:
 *  the type itself, or a zone of an authored species set. */
export function texturedPlateActive(
  config: Pick<ParticleConfig, 'gpgpuGeomMode' | 'gpgpuSpeciesSet'>,
): boolean {
  if (isPointFamilyGeomMode(config.gpgpuGeomMode)) return false;
  if (config.gpgpuGeomMode === 'quad') return true;
  const authored = parseSpeciesSet(config.gpgpuSpeciesSet ?? '');
  if (!authored) return false;
  return authored.baseMode === 'quad' || authored.entries.some((e) => e.mode === 'quad');
}

// ── Streaklet ('streaklet') ─────────────────────────────────
//
// One particle is drawn as a main point plus `count` small
// points around it, all through the points material, so colour,
// opacity, age, point shape and sprite image act on every dot
// exactly as they act on a plain point.
//
// Fixed layout distribution (design record, U7-7 M stage 2).
// Unit: D = the main point's diameter on screen.
//   - angle     uniform in [0, 2π)
//   - distance  uniform by AREA over the annulus
//               [0.6 D, 2.0 D] from the main point's centre:
//               r = sqrt(lerp(0.6², 2.0², u))
//   - diameter  uniform in [0.15 D, 0.35 D]
// Three draws per dot, in that order, from one mulberry32
// stream started at the seed. Consequences: the same seed gives
// the same layout; changing the count adds or removes dots at
// the end without moving the others. The layout is shared by
// all particles and lies in the screen plane, like the points
// themselves.

export const STREAKLET_COUNT_MAX = 32;
export const STREAKLET_SIZE_MAX = 20;
export const STREAKLET_SEED_MAX = 9999;
export const STREAKLET_RADIUS_MIN = 0.6;
export const STREAKLET_RADIUS_MAX = 2.0;
export const STREAKLET_DOT_MIN = 0.15;
export const STREAKLET_DOT_MAX = 0.35;

function clampInt(value: unknown, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(max, Math.round(value)))
    : fallback;
}

export function normalizeStreakletCount(value: unknown): number {
  return clampInt(value, STREAKLET_COUNT_MAX, 8);
}

export function normalizeStreakletSeed(value: unknown): number {
  return clampInt(value, STREAKLET_SEED_MAX, 1);
}

export function normalizeStreakletSize(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(STREAKLET_SIZE_MAX, value))
    : 4;
}

/** The draw variant stands while the type is selected. */
export function streakletSelected(config: Pick<ParticleConfig, 'gpgpuGeomMode'>): boolean {
  return config.gpgpuGeomMode === 'streaklet';
}

/** Whether the point family draws anything: size 0 turns the
 *  streaklet off (nothing is mounted). */
export function pointFamilyDraws(
  config: Pick<ParticleConfig, 'gpgpuGeomMode' | 'gpgpuStreakletSize'>,
): boolean {
  if (config.gpgpuGeomMode === 'point') return true;
  return streakletSelected(config) && normalizeStreakletSize(config.gpgpuStreakletSize) > 0;
}

/**
 * The layout table: (count + 1) triples (offset x, offset y,
 * diameter), all in units of D. Entry 0 is the main point
 * (0, 0, 1).
 */
export function buildStreakletLayout(count: number, seed: number): Float32Array {
  const n = normalizeStreakletCount(count);
  let state = normalizeStreakletSeed(seed) >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = new Float32Array((n + 1) * 3);
  out[2] = 1;
  const r0 = STREAKLET_RADIUS_MIN * STREAKLET_RADIUS_MIN;
  const r1 = STREAKLET_RADIUS_MAX * STREAKLET_RADIUS_MAX;
  for (let i = 1; i <= n; i++) {
    const angle = next() * Math.PI * 2;
    const radius = Math.sqrt(r0 + (r1 - r0) * next());
    out[i * 3] = Math.cos(angle) * radius;
    out[i * 3 + 1] = Math.sin(angle) * radius;
    out[i * 3 + 2] = STREAKLET_DOT_MIN + (STREAKLET_DOT_MAX - STREAKLET_DOT_MIN) * next();
  }
  return out;
}
