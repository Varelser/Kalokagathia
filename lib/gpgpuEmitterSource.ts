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
import { parseEmitterList, type EmitterListResolution, type GpgpuEmitterListElement } from './gpgpuEmitterList';
import { sampleObjPointCloud } from './objMorph';

/** The asset systems a reference can draw on, as the bake
 *  caller supplies them (all from the config / runtime). */
export interface EmitterSourceAssets {
  /** The mesh asset document (gpgpuMorphObjSource). */
  objText?: string | null;
  /** The curve asset document (gpgpuCurveAssets). */
  curveData?: string | null;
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
  const elements = parseEmitterList(config.gpgpuEmitters ?? '');
  elements.forEach((element, index) => {
    if (element.srcKind === 'shape' || index >= clouds.length) return;
    let cloud: Float32Array | null = null;
    let reason: string | undefined;
    if (element.srcKind === 'surface') {
      cloud = sampleSurfaceCloud(assets, options);
      if (!cloud) reason = 'the mesh asset (gpgpuMorphObjSource) is empty or has no usable geometry';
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
