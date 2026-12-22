/**
 * Emitter source references (EMIT-REF): an emitter-list
 * element may name an asset system as its emission source
 * instead of an analytic shape — surface (the mesh asset),
 * texture (the image density map), line / text (a curve
 * asset: a path, or glyph outlines authored as a path).
 * The element holds only the reference (kind + identifier);
 * the asset stays with its own system.
 *
 * Sampling happens HERE, at the bake / apply step (a
 * definite operation, never per frame): each referenced
 * source is converted once into a sample point cloud in
 * the morph layout (count x RGBA, alpha 1), and the bake
 * (lib/gpgpuInitialData.ts, GpgpuEmitOptions.
 * emitterSources) places the element's particles from its
 * cloud exactly the way the pool-wide cloud source places
 * from its cloud — the shape sample is still drawn first,
 * so ages and velocities stay bit-identical, and the
 * element transform frames the cloud like any placement.
 *
 * Framing per kind:
 * - surface: lib/objMorph.ts sampleObjPointCloud (area-
 *   weighted, deterministic), normalised to radius 1 by
 *   that sampler and scaled here by the bounce radius, so
 *   the cloud sits in the same frame the shape law samples.
 * - line / text: the named curve asset's polyline
 *   (lib/gpgpuCurveAssets.ts curveAssetPaths), sampled at
 *   even arc-length positions (samplePathAt over the arc
 *   table); points are used in their authored units.
 * - texture: lib/gpgpuEmissionSource.ts
 *   buildBitmapEmissionCloud over the caller's luma grid,
 *   framed by the morph media world scale the caller
 *   passes — the same framing as the pool bitmap source.
 *
 * A reference that cannot resolve (missing asset, unknown
 * name, ambiguous empty reference) yields NO cloud and an
 * issue entry: the element falls back to its analytic
 * shape at bake time, and the failure is reported in the
 * result — never silently dropped.
 */

import type { ParticleConfig } from '../types';
import { curveAssetPaths } from './gpgpuCurveAssets';
import { buildBitmapEmissionCloud, buildPathArcTable, samplePathAt } from './gpgpuEmissionSource';
import { birthEmitterElements, effectiveEmitterElements, emitterIndexForIndex, type EmitterListResolution, type GpgpuEmitterListElement } from './gpgpuEmitterList';
import { resolveGraphShapePoints } from './gpgpuShapeGraph';
import { sampleObjPointCloud } from './objMorph';
import type { StateCacheData } from './gpgpuStateCache';

/** The asset systems a reference can draw on, as the bake
 *  caller supplies them (all from the config / runtime). */
export interface EmitterSourceAssets {
  /** The mesh asset document (gpgpuMorphObjSource). */
  objText?: string | null;
  /** The curve asset document (gpgpuCurveAssets). */
  curveData?: string | null;
  /** The shape graph asset document
   *  (gpgpuShapeGraphAssets; GEOMETRY-REGION stage 2). */
  shapeGraphData?: string | null;
  /** The held state cache a shape graph's trail node
   *  consumes (the playback panel's held store, read by
   *  the caller); null / absent = a trail node inside
   *  the graph cannot resolve. */
  trailCache?: StateCacheData | null;
  /** The image density grid (the layer-2 media luma map). */
  lumaMap?: { data: ArrayLike<number> | undefined; width: number; height: number } | null;
}

export interface EmitterSourceIssue {
  /** Index into the resolution's emitters. */
  index: number;
  kind: GpgpuEmitterListElement['srcKind'];
  ref: string;
  reason: string;
}

export interface EmitterSourceSamplingOptions {
  /** Cloud size (the pool's texSize squared). */
  count: number;
  /** Base seed (config gpgpuSeed) for the texture sampler. */
  seed: number;
  /** The shape law's frame radius (config gpgpuBounceRadius). */
  bounceRadius: number;
  /** Bitmap parameters (resolveBitmapEmission's output). */
  bitmap: { threshold: number; depth: number; invert: boolean };
  /** Texture framing (the morph media world scale). */
  bitmapWorldScale: number;
}

function sampleSurfaceCloud(
  assets: EmitterSourceAssets,
  options: EmitterSourceSamplingOptions,
): Float32Array | null {
  const objText = assets.objText ?? '';
  if (!objText) return null;
  const triples = sampleObjPointCloud(objText, options.count);
  if (!triples) return null;
  const out = new Float32Array(options.count * 4);
  const r = options.bounceRadius;
  for (let i = 0; i < options.count; i++) {
    out[i * 4] = triples[i * 3] * r;
    out[i * 4 + 1] = triples[i * 3 + 1] * r;
    out[i * 4 + 2] = triples[i * 3 + 2] * r;
    out[i * 4 + 3] = 1;
  }
  return out;
}

function sampleLineCloud(
  element: GpgpuEmitterListElement,
  assets: EmitterSourceAssets,
  options: EmitterSourceSamplingOptions,
): { cloud: Float32Array | null; reason?: string } {
  const paths = curveAssetPaths(assets.curveData ?? '');
  if (paths.length === 0) return { cloud: null, reason: 'no curve assets are authored' };
  const path = element.srcRef
    ? paths.find((p) => p.name === element.srcRef) ?? null
    : paths.length === 1
      ? paths[0]
      : null;
  if (!path) {
    return {
      cloud: null,
      reason: element.srcRef
        ? `curve asset '${element.srcRef}' not found`
        : 'an empty reference is ambiguous while several curve assets exist',
    };
  }
  const points = path.closed && path.points.length >= 2
    ? [...path.points, path.points[0]]
    : path.points;
  if (points.length < 2) return { cloud: null, reason: `curve asset '${path.name}' has fewer than 2 points` };
  const { cum, total } = buildPathArcTable(points);
  if (!(total > 0)) return { cloud: null, reason: `curve asset '${path.name}' has zero length` };
  const out = new Float32Array(options.count * 4);
  for (let j = 0; j < options.count; j++) {
    const s = samplePathAt(points, cum, total, (j + 0.5) / options.count);
    out[j * 4] = s.pos.x;
    out[j * 4 + 1] = s.pos.y;
    out[j * 4 + 2] = s.pos.z;
    out[j * 4 + 3] = 1;
  }
  return { cloud: out };
}

function sampleTextureCloud(
  assets: EmitterSourceAssets,
  options: EmitterSourceSamplingOptions,
): Float32Array | null {
  const map = assets.lumaMap;
  if (!map || !map.data || map.width <= 0 || map.height <= 0) return null;
  return buildBitmapEmissionCloud({
    map: map.data,
    width: map.width,
    height: map.height,
    threshold: options.bitmap.threshold,
    depth: options.bitmap.depth,
    invert: options.bitmap.invert,
    count: options.count,
    seed: options.seed,
    worldScale: options.bitmapWorldScale,
  });
}

/**
 * Build the per-element source clouds for a resolved list.
 * `clouds[i]` aligns with `resolution.emitters[i]`; null
 * means the element places by its analytic shape (either
 * it never referenced a source, or the reference failed —
 * the issues list distinguishes the two). While the list
 * is not authored the single fallback element never
 * references a source, so every cloud is null.
 */
/**
 * Graph source (GEOMETRY-REGION stage 2): the named shape
 * graph asset's regenerated point set, cycled into the
 * pool-sized RGBA cloud (w = 1). The recipe's own point
 * count fixes the cycle; the set is deterministic, so the
 * bake and the respawn agree point for point.
 */
function sampleGraphCloud(
  element: GpgpuEmitterListElement,
  assets: EmitterSourceAssets,
  options: EmitterSourceSamplingOptions,
): { cloud: Float32Array | null; reason?: string } {
  const set = resolveGraphShapePoints(element.srcRef, assets.shapeGraphData, assets.curveData, assets.trailCache);
  if (!set || set.positions.length < 3) {
    return {
      cloud: null,
      reason: element.srcRef
        ? `shape graph asset '${element.srcRef}' not found or unresolved`
        : 'the graph source names no shape graph asset',
    };
  }
  const setCount = Math.floor(set.positions.length / 3);
  const out = new Float32Array(options.count * 4);
  for (let i = 0; i < options.count; i++) {
    const s = i % setCount;
    out[i * 4] = set.positions[s * 3];
    out[i * 4 + 1] = set.positions[s * 3 + 1];
    out[i * 4 + 2] = set.positions[s * 3 + 2];
    out[i * 4 + 3] = 1;
  }
  return { cloud: out };
}

export function buildEmitterSourceClouds(
  config: Pick<ParticleConfig, 'gpgpuEmitters'>,
  resolution: EmitterListResolution,
  assets: EmitterSourceAssets,
  options: EmitterSourceSamplingOptions,
): { clouds: (Float32Array | null)[]; issues: EmitterSourceIssue[] } {
  const clouds: (Float32Array | null)[] = resolution.emitters.map(() => null);
  const issues: EmitterSourceIssue[] = [];
  if (!resolution.listAuthored) return { clouds, issues };
  // The elements parse in the same order the resolution
  // resolved them (one parse, one map), so indices align.
  // UE5 #04: the hierarchy folds in (effectiveEmitter-
  // Elements), so a srcKind / srcRef a child inherits from
  // its parent supplies the child's cloud exactly as the
  // resolution's folded transform places it.
  // U3-6a: spawn elements are not birth emitters (resolveEmitterList).
  const elements = effectiveEmitterElements(birthEmitterElements(config.gpgpuEmitters));
  elements.forEach((element, index) => {
    if (element.srcKind === 'shape' || index >= clouds.length) return;
    let cloud: Float32Array | null = null;
    let reason: string | undefined;
    if (element.srcKind === 'surface') {
      cloud = sampleSurfaceCloud(assets, options);
      if (!cloud) reason = 'the mesh asset (gpgpuMorphObjSource) is empty or has no usable geometry';
    } else if (element.srcKind === 'graph') {
      const sampled = sampleGraphCloud(element, assets, options);
      cloud = sampled.cloud;
      reason = sampled.reason;
    } else if (element.srcKind === 'line' || element.srcKind === 'text') {
      const sampled = sampleLineCloud(element, assets, options);
      cloud = sampled.cloud;
      reason = sampled.reason;
    } else if (element.srcKind === 'texture') {
      cloud = sampleTextureCloud(assets, options);
      if (!cloud) reason = 'no image density map is available to the bake';
    }
    if (cloud) {
      clouds[index] = cloud;
    } else {
      issues.push({ index, kind: element.srcKind, ref: element.srcRef, reason: reason ?? 'the source could not be sampled' });
    }
  });
  return { clouds, issues };
}

/**
 * EMIT-REF stage 2: combine the per-element clouds into
 * the single pool-sized texture data the respawn consumes.
 * Each particle takes its own element's cloud point at its
 * own texel — the bake's per-particle resolution
 * (lib/gpgpuInitialData.ts reads emitSources[ekIndex] at
 * the same index) carried into data: xyz the cloud point,
 * w = 1 while the particle's element carries a cloud,
 * w = 0 (and xyz 0) otherwise, so the shader falls back to
 * its analytic law exactly where the bake falls back to
 * the shape sample. The element transform is NOT applied
 * here — the respawn applies it after the placement, like
 * the bake. Returns null while no element carries a cloud
 * (the supply does not stand).
 */
export function combineEmitterSourceClouds(
  resolution: EmitterListResolution,
  clouds: readonly (Float32Array | null)[],
  texSize: number,
): Float32Array | null {
  if (!clouds.some((c) => c)) return null;
  const size = Math.max(1, Math.floor(texSize));
  const count = size * size;
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const el = emitterIndexForIndex(resolution.emitters, i, size);
    const cloud = el >= 0 ? clouds[el] ?? null : null;
    if (!cloud) continue;
    out[i * 4] = cloud[i * 4];
    out[i * 4 + 1] = cloud[i * 4 + 1];
    out[i * 4 + 2] = cloud[i * 4 + 2];
    out[i * 4 + 3] = 1;
  }
  return out;
}
