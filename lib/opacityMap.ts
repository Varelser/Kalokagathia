import * as THREE from 'three';
import type { ParticleConfig } from '../types';

/**
 * Opacity channel (WP27): the per-system opacity scalars
 * that stand beside metalness / roughness, plus the
 * opacity map.
 *
 * What already stood before this unit: the metaball
 * system had its own scalar (gpgpuMetaballOpacity) and
 * the volume system its own (gpgpuVolumetricOpacity);
 * the GEOMETRY system borrowed the shared particle
 * opacity (gpgpuOpacity) outright. This unit gives the
 * geometry system its own scalar (gpgpuGeomOpacity) and
 * adds the map: the geometry fragment samples the map's
 * luminance at the world XY projection and multiplies.
 *
 * The combination is fixed by the placement sheet:
 *   final opacity = (existing controls) x scalar x map
 * with every new factor defaulting to the identity
 * (scalar 1, no map), so existing scenes render
 * identically. The channel coexists with — never
 * replaces — the existing opacity controls (age curves,
 * layer maps, splats, layers), per the supplement's
 * boundary.
 */

type OpacityConfig = Pick<ParticleConfig, 'gpgpuOpacity' | 'gpgpuGeomOpacity' | 'gpgpuOpacityMapSource'>;

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);

/** The geometry system's supplied uOpacity: the shared
 *  particle opacity times its own scalar. */
export function resolveGeomOpacityScalar(config: OpacityConfig): number {
  return clamp01(config.gpgpuOpacity ?? 1) * clamp01(config.gpgpuGeomOpacity ?? 1);
}

/** True while an opacity map source is set (the geometry
 *  fragment's map variant stands exactly then). */
export function opacityMapActive(config: Pick<ParticleConfig, 'gpgpuOpacityMapSource'>): boolean {
  return typeof config.gpgpuOpacityMapSource === 'string' && config.gpgpuOpacityMapSource.length > 0;
}

/** The map value at (u, v): bilinear luminance of an
 *  RGBA pixel buffer — the CPU twin of the fragment's
 *  dot(texture, vec3(0.2126, 0.7152, 0.0722)) read. */
export function sampleOpacityMapLuma(
  data: ArrayLike<number>,
  width: number,
  height: number,
  u: number,
  v: number,
): number {
  if (width < 1 || height < 1 || data.length < width * height * 4) return 1;
  const x = Math.min(1, Math.max(0, u)) * (width - 1);
  const y = Math.min(1, Math.max(0, v)) * (height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const lumaAt = (px: number, py: number): number => {
    const i = (py * width + px) * 4;
    return (data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722) / 255;
  };
  const top = lumaAt(x0, y0) + (lumaAt(x1, y0) - lumaAt(x0, y0)) * fx;
  const bottom = lumaAt(x0, y1) + (lumaAt(x1, y1) - lumaAt(x0, y1)) * fx;
  return top + (bottom - top) * fy;
}

// ── Texture supply ─────────────────────────────────────
// One cached texture per source string. Until the image
// decodes, a 1x1 white texture stands in (factor 1 = the
// identity), so a loading map never darkens the render.

interface OpacityMapCacheEntry {
  texture: THREE.Texture;
  ready: boolean;
}

const textureCache = new Map<string, OpacityMapCacheEntry>();

function whitePlaceholder(): THREE.Texture {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.needsUpdate = true;
  return tex;
}

export function getOpacityMapTexture(source: string): OpacityMapCacheEntry {
  const cached = textureCache.get(source);
  if (cached) return cached;
  const entry: OpacityMapCacheEntry = { texture: whitePlaceholder(), ready: false };
  textureCache.set(source, entry);
  if (typeof Image !== 'undefined' && typeof document !== 'undefined') {
    const img = new Image();
    img.onload = () => {
      const tex = new THREE.Texture(img);
      tex.needsUpdate = true;
      entry.texture = tex;
      entry.ready = true;
    };
    img.src = source;
  }
  return entry;
}
