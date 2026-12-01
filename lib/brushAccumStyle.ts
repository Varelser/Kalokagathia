import type { ParticleConfig } from '../types';

/**
 * Brush accumulation stroke style (rendering family,
 * brush unit): the style grammar of the existing
 * 'brush-accum' post stage — the overlap mode of strokes
 * over their history, the stroke body profile applied as
 * the lines are taken in, and how far the accumulated
 * history is advected along a direction field (a
 * screen-space value-noise curl, the same noise family
 * the product's fields use).
 *
 * The defaults reproduce the legacy accumulation exactly:
 * overlap 'max', profile 'flat', follow 0 (no advection).
 * This module is the CPU twin of the pass's intake math
 * (components/brushAccumPass.ts); the GLSL mirrors it.
 */

export type BrushAccumStyleSlice = Pick<ParticleConfig,
  'layer1BrushAccumBlend' | 'layer1BrushAccumProfile' | 'layer1BrushAccumFieldFollow'>;

export const BRUSH_BLEND_INDEX: Record<ParticleConfig['layer1BrushAccumBlend'], number> = {
  max: 0, add: 1, screen: 2,
};
export const BRUSH_PROFILE_INDEX: Record<ParticleConfig['layer1BrushAccumProfile'], number> = {
  flat: 0, round: 1, sharp: 2,
};

/** How many texels the history shifts at follow = 1. */
export const BRUSH_FIELD_FOLLOW_RADIUS_TEXELS = 24;
/** The direction field's spatial scale (noise cells per
 *  unit of UV). */
export const BRUSH_FIELD_SCALE = 6;

export interface BrushAccumStyle {
  blendIndex: number;
  profileIndex: number;
  fieldFollow: number;
}

export function resolveBrushAccumStyle(config: BrushAccumStyleSlice): BrushAccumStyle {
  return {
    blendIndex: BRUSH_BLEND_INDEX[config.layer1BrushAccumBlend] ?? 0,
    profileIndex: BRUSH_PROFILE_INDEX[config.layer1BrushAccumProfile] ?? 0,
    fieldFollow: Number.isFinite(config.layer1BrushAccumFieldFollow)
      ? Math.min(1, Math.max(0, config.layer1BrushAccumFieldFollow))
      : 0,
  };
}

/** The stroke body profile, per channel. */
export function brushProfileValue(v: number, profileIndex: number): number {
  if (profileIndex === 1) return Math.sqrt(Math.max(0, v));
  if (profileIndex === 2) return v * v;
  return v;
}

/** The overlap combine, per channel: the fresh (profiled)
 *  line value over the decayed history value. */
export function brushCombineValue(line: number, prev: number, blendIndex: number): number {
  if (blendIndex === 1) return line + prev;
  if (blendIndex === 2) return 1 - (1 - line) * (1 - prev);
  return Math.max(line, prev);
}

// The direction field: value noise + curl, mirrored in
// the pass's GLSL.
function brushHash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
function brushNoise(x: number, y: number): number {
  const ix = Math.floor(x); const iy = Math.floor(y);
  const fx = x - ix; const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx); const uy = fy * fy * (3 - 2 * fy);
  const a = brushHash(ix, iy); const b = brushHash(ix + 1, iy);
  const c = brushHash(ix, iy + 1); const d = brushHash(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** The unit curl direction of the field at a UV point. */
export function brushFieldDirection(u: number, v: number): [number, number] {
  const e = 0.35;
  const x = u * BRUSH_FIELD_SCALE; const y = v * BRUSH_FIELD_SCALE;
  const gx = brushNoise(x, y + e) - brushNoise(x, y - e) + 1e-5;
  const gy = brushNoise(x - e, y) - brushNoise(x + e, y);
  const len = Math.max(Math.hypot(gx, gy), 1e-6);
  return [gx / len, gy / len];
}

/** The UV offset the history is sampled with: zero at
 *  follow 0, otherwise the field direction scaled by
 *  follow × radius, in texel units. */
export function brushFieldOffset(
  u: number, v: number, follow: number, texelX: number, texelY: number,
): [number, number] {
  if (!(follow > 0)) return [0, 0];
  const [dx, dy] = brushFieldDirection(u, v);
  const r = follow * BRUSH_FIELD_FOLLOW_RADIUS_TEXELS;
  return [dx * r * texelX, dy * r * texelY];
}
