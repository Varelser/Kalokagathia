/**
 * Terrain derived maps (Phase AE): the height field as a source
 * of information, not just a surface.
 *
 * The terrain field (lib/gpgpuMorphTargets.ts `terrainHeightAt`,
 * shared by the morph target and the polygon mesh) is sampled on
 * the mesh's own vertex grid ([-TERRAIN_MESH_EXTENT, +E]^2,
 * 129 x 129) and differentiated once, deterministically:
 *
 *  - normal map    — RGB = normalize(-dh/dx, 1, -dh/dz) remapped
 *                    to [0, 1] (tangent-space convention, +Y up).
 *  - slope map     — luma = |gradient| normalised by the grid's
 *                    own maximum, so the steepest cell in THIS
 *                    terrain is white and flat ground is black.
 *  - curvature map — luma = 0.5 + 0.5 * laplacian / max|laplacian|
 *                    (mid grey = flat, bright = convex ridge,
 *                    dark = concave hollow).
 *  - flow / deposit / erosion / moisture maps (Phase 20
 *                    stage 3) — luma bakes of the erosion sim's
 *                    read-only measurement (droplet traffic,
 *                    total deposited / eroded material, and
 *                    smoothed flow weighted toward flat
 *                    ground), each normalised by its own grid
 *                    maximum and all zero while erosion is off.
 *  - gradient tex  — the shader-facing bake for the slope force:
 *                    R/G encode the unit DOWNHILL direction,
 *                    B the normalised slope magnitude.
 *  - collider tex  — the shader-facing bake for the terrain
 *                    collider (Phase AI): RG pack the height as a
 *                    16-bit value, B/A carry the gradient
 *                    components; decoded by the sim shaders with
 *                    a manual bilinear (see TerrainDerivedMaps).
 *
 * Everything is a pure function of (terrain params, bake seed):
 * the same config bakes bit-identically, which the unit tests
 * pin. Row order in every bake is row 0 = fz = -E (the v = 0
 * side), matching what lib/mapImageTexture.ts produces when it
 * decodes an image (it flips rows), so an internally supplied
 * derived texture samples identically to the exported PNG of the
 * same map loaded back as an image.
 *
 * Supply: a derived map reaches the Layer Maps and the raster /
 * kill mask through a sentinel source string
 * (`terrain-derived:slope` etc.) stored in the EXISTING source
 * keys (gpgpuMapSizeSource / ... / gpgpuMaskSource) — no new
 * config keys for the maps themselves. `resolveMapSourceTexture`
 * is the single resolution point: sentinel sources resolve here,
 * everything else delegates to the Phase X image cache.
 */

import * as THREE from 'three';
import {
  createTerrainErosionMeasure,
  erodeHeightGridInPlace,
  erosionRngSeedFor,
  resolveTerrainErosion,
  terrainFieldSeedFor,
  terrainHeightAt,
  tiledTerrainHeightAt,
  erosionMaskImageGridHash,
  type GpgpuMorphTerrainOptions,
  type TerrainErosionMeasure,
} from './gpgpuMorphTargets';
import { TERRAIN_MESH_EXTENT, TERRAIN_MESH_RESOLUTION } from './terrainMesh';
import { getMapImageTexture, type MapImageTextureState } from './mapImageTexture';
import {
  buildNoiseFieldLuma,
  noiseFieldCacheKey,
  noiseFieldSettingsFromConfig,
  resolveAfMapSourceTexture,
  resolveNoiseFieldDomainRadius,
} from './mapSourceSupply';
import type { ParticleConfig } from '../types';

export type TerrainDerivedMapKind = 'normal' | 'slope' | 'curvature' | 'flow' | 'deposit' | 'erosion' | 'moisture';

export const TERRAIN_DERIVED_KINDS: readonly TerrainDerivedMapKind[] = [
  'normal', 'slope', 'curvature', 'flow', 'deposit', 'erosion', 'moisture',
];

/** Vertex-grid side length of the derived bakes: the terrain
 *  mesh's own grid (TERRAIN_MESH_RESOLUTION segments + 1). */
export const TERRAIN_DERIVED_SIZE = TERRAIN_MESH_RESOLUTION + 1;

export const TERRAIN_DERIVED_SOURCE_PREFIX = 'terrain-derived:';

export function terrainDerivedSource(kind: TerrainDerivedMapKind): string {
  return TERRAIN_DERIVED_SOURCE_PREFIX + kind;
}

export function parseTerrainDerivedSource(source: string): TerrainDerivedMapKind | null {
  if (!source || !source.startsWith(TERRAIN_DERIVED_SOURCE_PREFIX)) return null;
  const kind = source.slice(TERRAIN_DERIVED_SOURCE_PREFIX.length);
  return (TERRAIN_DERIVED_KINDS as readonly string[]).includes(kind) ? (kind as TerrainDerivedMapKind) : null;
}

export function isTerrainDerivedSource(source: string): boolean {
  return parseTerrainDerivedSource(source) !== null;
}

// ---------------------------------------------------------------------------
// Height grid + differentiation (pure)

export interface TerrainHeightGrid {
  size: number;
  /** Row-major heights, row 0 = fz = -extent. */
  heights: Float32Array;
  extent: number;
  /** Grid spacing in field units. */
  step: number;
  /** Erosion measurement (Phase 20 stage 3): the read-only
   *  flow / deposit / erosion accumulation of the sim run that
   *  carved this grid, or null while erosion is inactive. The
   *  measurement never feeds back into the heights. */
  erosionMeasure: TerrainErosionMeasure | null;
}

export function buildTerrainHeightGrid(
  terrain: GpgpuMorphTerrainOptions,
  seed: number,
  size: number = TERRAIN_DERIVED_SIZE,
): TerrainHeightGrid {
  const n = Math.max(2, Math.floor(size));
  const extent = TERRAIN_MESH_EXTENT;
  const step = (extent * 2) / (n - 1);
  const fieldSeed = terrainFieldSeedFor(seed, terrain.seed);
  // Terrain erosion (Phase AP): the derived bakes differentiate
  // the ERODED grid, so the normal / slope / curvature maps, the
  // slope-force gradient and the collider all describe the same
  // carved landscape the bake and the mesh read. The sim is the
  // shared erodeHeightGridInPlace over this same base grid, so
  // the result agrees cell for cell with the eroded field.
  // Phase 20 stage 3: the run also carries a read-only measure
  // (flow / deposit / erosion totals) for the new derived kinds.
  // Phase 30: the resolution moves above the sampling because
  // wrapX changes the BASE grid (the cross-fade tiled field).
  const erosion = resolveTerrainErosion(terrain.erosion);
  const heights = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const fz = -extent + j * step;
    for (let i = 0; i < n; i++) {
      const fx = -extent + i * step;
      heights[j * n + i] = erosion?.wrapX
        ? tiledTerrainHeightAt(fx, fz, terrain, fieldSeed)
        : terrainHeightAt(fx, fz, terrain, fieldSeed);
    }
  }
  const erosionMeasure = erosion ? createTerrainErosionMeasure(n) : null;
  if (erosion) {
    erodeHeightGridInPlace(heights, n, step, erosion, erosionRngSeedFor(fieldSeed, erosion.seed), erosionMeasure);
  }
  return { size: n, heights, extent, step, erosionMeasure };
}

export interface TerrainDerivedMaps {
  size: number;
  /** RGBA bakes, row 0 = fz = -extent (see module doc). */
  normal: Uint8ClampedArray;
  slope: Uint8ClampedArray;
  curvature: Uint8ClampedArray;
  /** Shader bake: RG = unit downhill direction, B = |grad| / max. */
  gradient: Uint8ClampedArray;
  /**
   * Collider bake (Phase AI): RG = the height packed as a 16-bit
   * value over [-maxAbsHeight, +maxAbsHeight] (R = high byte,
   * G = low byte), B/A = the gradient components gx/gz encoded
   * over [-maxGradient, +maxGradient]. The sim shaders decode it
   * with a manual bilinear (hardware filtering would corrupt the
   * packed height at low-byte wraps), so the texture is created
   * with NearestFilter.
   */
  collider: Uint8ClampedArray;
  /**
   * Erosion-measurement bakes (Phase 20 stage 3), each a luma
   * bake normalised by its own grid maximum: flow = droplet
   * traffic, deposit / erosion = total material deposited /
   * removed by the droplet sim, moisture = smoothed flow
   * weighted toward flat ground. All zero (alpha opaque) while
   * erosion is inactive or no measure was supplied.
   */
  flow: Uint8ClampedArray;
  deposit: Uint8ClampedArray;
  erosion: Uint8ClampedArray;
  moisture: Uint8ClampedArray;
  maxGradient: number;
  maxAbsCurvature: number;
  /** Maximum |height| over the grid — the collider pack range and
   *  the decode scale (× worldScale) for the packed height. */
  maxAbsHeight: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function toByte(v: number): number {
  return Math.round(clamp01(v) * 255);
}

/**
 * Differentiate a height grid into the four bakes. Works on any
 * square grid, so the unit tests can feed analytic shapes (a
 * sine wave, a flat plane) and compare against theory.
 */
export function deriveMapsFromHeightGrid(
  heights: ArrayLike<number>,
  size: number,
  step: number,
  measure?: TerrainErosionMeasure | null,
): TerrainDerivedMaps {
  const n = Math.max(2, Math.floor(size));
  const count = n * n;
  const gx = new Float32Array(count);
  const gz = new Float32Array(count);
  const lap = new Float32Array(count);
  let maxGradient = 0;
  let maxAbsCurvature = 0;
  const invStep = 1 / Math.max(step, 1e-9);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const idx = j * n + i;
      const hl = heights[j * n + Math.max(0, i - 1)];
      const hr = heights[j * n + Math.min(n - 1, i + 1)];
      const hd = heights[Math.max(0, j - 1) * n + i];
      const hu = heights[Math.min(n - 1, j + 1) * n + i];
      const spanX = (Math.min(n - 1, i + 1) - Math.max(0, i - 1)) * step;
      const spanZ = (Math.min(n - 1, j + 1) - Math.max(0, j - 1)) * step;
      const dx = (hr - hl) / Math.max(spanX, 1e-9);
      const dz = (hu - hd) / Math.max(spanZ, 1e-9);
      gx[idx] = dx;
      gz[idx] = dz;
      const g = Math.sqrt(dx * dx + dz * dz);
      if (g > maxGradient) maxGradient = g;
      // The Laplacian needs a full stencil; border cells reuse
      // the centre value for the missing neighbour (zero second
      // derivative contribution on that axis), which keeps the
      // border flat-biased instead of inventing curvature.
      const hc = heights[idx];
      const lapX = ((i > 0 ? heights[idx - 1] : hc) + (i < n - 1 ? heights[idx + 1] : hc) - 2 * hc) * invStep * invStep;
      const lapZ = ((j > 0 ? heights[idx - n] : hc) + (j < n - 1 ? heights[idx + n] : hc) - 2 * hc) * invStep * invStep;
      lap[idx] = lapX + lapZ;
      const a = Math.abs(lap[idx]);
      if (a > maxAbsCurvature) maxAbsCurvature = a;
    }
  }
  let maxAbsHeight = 0;
  for (let idx = 0; idx < count; idx++) {
    const a = Math.abs(heights[idx]);
    if (a > maxAbsHeight) maxAbsHeight = a;
  }
  const normal = new Uint8ClampedArray(count * 4);
  const slope = new Uint8ClampedArray(count * 4);
  const curvature = new Uint8ClampedArray(count * 4);
  const gradient = new Uint8ClampedArray(count * 4);
  const collider = new Uint8ClampedArray(count * 4);
  // Erosion-measurement bakes (Phase 20 stage 3): normalised by
  // their own maxima; moisture is the 3x3-smoothed flow (also
  // normalised) weighted by (1 − normalised slope), so wet
  // ground reads as flat, much-trafficked cells. With no
  // measure every new bake stays zero (alpha set below).
  const flow = new Uint8ClampedArray(count * 4);
  const depositMap = new Uint8ClampedArray(count * 4);
  const erosionMap = new Uint8ClampedArray(count * 4);
  const moisture = new Uint8ClampedArray(count * 4);
  let maxFlow = 0;
  let maxDeposit = 0;
  let maxErosionTotal = 0;
  const smoothedFlow = new Float32Array(count);
  if (measure) {
    for (let k = 0; k < count; k++) {
      if (measure.flow[k] > maxFlow) maxFlow = measure.flow[k];
      if (measure.depositTotal[k] > maxDeposit) maxDeposit = measure.depositTotal[k];
      if (measure.erosionTotal[k] > maxErosionTotal) maxErosionTotal = measure.erosionTotal[k];
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        let sum = 0;
        let terms = 0;
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            const ii = i + di;
            const jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
            sum += measure.flow[jj * n + ii];
            terms += 1;
          }
        }
        smoothedFlow[j * n + i] = terms > 0 ? sum / terms : 0;
      }
    }
  }
  const gradNorm = maxGradient > 0 ? 1 / maxGradient : 0;
  const curvNorm = maxAbsCurvature > 0 ? 1 / maxAbsCurvature : 0;
  for (let idx = 0; idx < count; idx++) {
    const o = idx * 4;
    const dx = gx[idx];
    const dz = gz[idx];
    const invLen = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
    normal[o] = toByte(-dx * invLen * 0.5 + 0.5);
    normal[o + 1] = toByte(invLen * 0.5 + 0.5);
    normal[o + 2] = toByte(-dz * invLen * 0.5 + 0.5);
    normal[o + 3] = 255;
    const g = Math.sqrt(dx * dx + dz * dz);
    const s = g * gradNorm;
    const sb = toByte(s);
    slope[o] = sb; slope[o + 1] = sb; slope[o + 2] = sb; slope[o + 3] = 255;
    const cb = toByte(0.5 + 0.5 * lap[idx] * curvNorm);
    curvature[o] = cb; curvature[o + 1] = cb; curvature[o + 2] = cb; curvature[o + 3] = 255;
    if (g > 1e-12) {
      gradient[o] = toByte(-dx / g * 0.5 + 0.5);
      gradient[o + 1] = toByte(-dz / g * 0.5 + 0.5);
    } else {
      gradient[o] = 128; gradient[o + 1] = 128;
    }
    gradient[o + 2] = sb;
    gradient[o + 3] = 255;
    // Collider pack (Phase AI): height as a 16-bit value over
    // [-maxAbsHeight, +maxAbsHeight]; gradient components over
    // [-maxGradient, +maxGradient] (0.5 when the field is flat).
    const hv = maxAbsHeight > 0 ? clamp01(heights[idx] / maxAbsHeight * 0.5 + 0.5) : 0.5;
    const packed = Math.round(hv * 65535);
    collider[o] = (packed >> 8) & 255;
    collider[o + 1] = packed & 255;
    collider[o + 2] = toByte(maxGradient > 0 ? dx * gradNorm * 0.5 + 0.5 : 0.5);
    collider[o + 3] = toByte(maxGradient > 0 ? dz * gradNorm * 0.5 + 0.5 : 0.5);
    const fb = measure && maxFlow > 0 ? toByte(measure.flow[idx] / maxFlow) : 0;
    flow[o] = fb; flow[o + 1] = fb; flow[o + 2] = fb; flow[o + 3] = 255;
    const db = measure && maxDeposit > 0 ? toByte(measure.depositTotal[idx] / maxDeposit) : 0;
    depositMap[o] = db; depositMap[o + 1] = db; depositMap[o + 2] = db; depositMap[o + 3] = 255;
    const eb = measure && maxErosionTotal > 0 ? toByte(measure.erosionTotal[idx] / maxErosionTotal) : 0;
    erosionMap[o] = eb; erosionMap[o + 1] = eb; erosionMap[o + 2] = eb; erosionMap[o + 3] = 255;
    const mb = measure && maxFlow > 0 ? toByte((smoothedFlow[idx] / maxFlow) * (1 - s)) : 0;
    moisture[o] = mb; moisture[o + 1] = mb; moisture[o + 2] = mb; moisture[o + 3] = 255;
  }
  return {
    size: n, normal, slope, curvature, gradient, collider,
    flow, deposit: depositMap, erosion: erosionMap, moisture,
    maxGradient, maxAbsCurvature, maxAbsHeight,
  };
}

export function buildTerrainDerivedMaps(
  terrain: GpgpuMorphTerrainOptions,
  seed: number,
  size: number = TERRAIN_DERIVED_SIZE,
): TerrainDerivedMaps {
  const grid = buildTerrainHeightGrid(terrain, seed, size);
  return deriveMapsFromHeightGrid(grid.heights, grid.size, grid.step, grid.erosionMeasure);
}

export function terrainDerivedMapBytes(maps: TerrainDerivedMaps, kind: TerrainDerivedMapKind): Uint8ClampedArray {
  switch (kind) {
    case 'normal': return maps.normal;
    case 'slope': return maps.slope;
    case 'curvature': return maps.curvature;
    case 'flow': return maps.flow;
    case 'deposit': return maps.deposit;
    case 'erosion': return maps.erosion;
    case 'moisture': return maps.moisture;
  }
}

/** Luma grid of one derived map (row 0 = fz = -extent), for the
 *  raster-mask numeric bake the UI captures on assignment. */
export function terrainDerivedMapLuma(maps: TerrainDerivedMaps, kind: TerrainDerivedMapKind): Float32Array {
  const bytes = terrainDerivedMapBytes(maps, kind);
  const out = new Float32Array(maps.size * maps.size);
  for (let i = 0; i < out.length; i++) {
    out[i] = (0.2126 * bytes[i * 4] + 0.7152 * bytes[i * 4 + 1] + 0.0722 * bytes[i * 4 + 2]) / 255;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Config-side helpers

export function terrainOptionsFromConfig(config: ParticleConfig): GpgpuMorphTerrainOptions {
  return {
    amplitude: config.gpgpuMorphTerrainAmplitude,
    frequency: config.gpgpuMorphTerrainFrequency,
    octaves: config.gpgpuMorphTerrainOctaves,
    seed: config.gpgpuMorphTerrainSeed,
    kind: config.gpgpuMorphTerrainKind,
    terraceSteps: config.gpgpuMorphTerrainTerraceSteps,
    // Terrain erosion (Phase AP + Phase 30): the options are
    // carried in BOTH modes now. Plane mode is the Phase AP
    // behaviour verbatim; tunnel mode sets wrapX (below) so
    // the droplet sim circulates across the seam instead of
    // the options being stripped. (The collider / slope force
    // still turn off in tunnel mode — they need a planar
    // downhill, a different question from the height field.)
    erosion: {
      water: config.gpgpuMorphTerrainErosionWater,
      droplets: config.gpgpuMorphTerrainErosionDroplets,
      deposit: config.gpgpuMorphTerrainErosionDeposit,
      thermal: config.gpgpuMorphTerrainErosionThermal,
      talus: config.gpgpuMorphTerrainErosionTalus,
      thermalPasses: config.gpgpuMorphTerrainErosionThermalPasses,
      seed: config.gpgpuMorphTerrainErosionSeed,
      // Erosion mask (Phase 20 stage 3): an extra field on the
      // erosion options, carried by every config-side builder.
      mask: {
        mode: config.gpgpuMorphTerrainErosionMaskMode,
        strength: config.gpgpuMorphTerrainErosionMaskStrength,
        invert: config.gpgpuMorphTerrainErosionMaskInvert,
        low: config.gpgpuMorphTerrainErosionMaskLow,
        high: config.gpgpuMorphTerrainErosionMaskHigh,
        imageGrid: config.gpgpuMorphTerrainErosionMaskImageGrid,
        drawnGrid: config.gpgpuMorphTerrainErosionMaskDrawnGrid,
      },
      wrapX: config.gpgpuTerrainMeshTunnel,
    },
  };
}

function derivedCacheKey(config: ParticleConfig): string {
  return [
    config.gpgpuMorphTerrainAmplitude,
    config.gpgpuMorphTerrainFrequency,
    config.gpgpuMorphTerrainOctaves,
    config.gpgpuMorphTerrainSeed,
    // Phase AI: the generation recipe reshapes every bake, so it
    // is part of the cache identity.
    config.gpgpuMorphTerrainKind,
    config.gpgpuMorphTerrainTerraceSteps,
    // Phase AP: the erosion params re-carve every bake, so they
    // are part of the cache identity too (a key miss would serve
    // the un-eroded landscape's maps against an eroded field).
    config.gpgpuMorphTerrainErosionWater,
    config.gpgpuMorphTerrainErosionDroplets,
    config.gpgpuMorphTerrainErosionDeposit,
    config.gpgpuMorphTerrainErosionThermal,
    config.gpgpuMorphTerrainErosionTalus,
    config.gpgpuMorphTerrainErosionThermalPasses,
    config.gpgpuMorphTerrainErosionSeed,
    // Phase 20 stage 3: the erosion mask re-carves every bake,
    // so it is part of the cache identity too.
    config.gpgpuMorphTerrainErosionMaskMode,
    config.gpgpuMorphTerrainErosionMaskStrength,
    config.gpgpuMorphTerrainErosionMaskInvert,
    config.gpgpuMorphTerrainErosionMaskLow,
    config.gpgpuMorphTerrainErosionMaskHigh,
    // Phase 30: the mask image content re-carves too.
    // Round 83 gap 1: the hand-drawn grid re-carves the same way.
    config.gpgpuMorphTerrainErosionMaskMode === 'image'
      ? erosionMaskImageGridHash(config.gpgpuMorphTerrainErosionMaskImageGrid)
      : config.gpgpuMorphTerrainErosionMaskMode === 'drawn'
        ? erosionMaskImageGridHash(config.gpgpuMorphTerrainErosionMaskDrawnGrid)
        : 'noimg',
    config.gpgpuSeed,
  ].join('|');
}

const mapsCache = new Map<string, TerrainDerivedMaps>();

export function getTerrainDerivedMaps(config: ParticleConfig): TerrainDerivedMaps {
  const key = derivedCacheKey(config);
  const existing = mapsCache.get(key);
  if (existing) return existing;
  const maps = buildTerrainDerivedMaps(terrainOptionsFromConfig(config), config.gpgpuSeed);
  mapsCache.clear();
  mapsCache.set(key, maps);
  return maps;
}

// ---------------------------------------------------------------------------
// THREE textures (cached; the cache holds one terrain generation
// at a time — a parameter change replaces it wholesale)

interface DerivedTextureEntry {
  key: string;
  maps: TerrainDerivedMaps;
  byKind: Map<TerrainDerivedMapKind, THREE.DataTexture>;
  gradientTex: THREE.DataTexture | null;
  colliderTex: THREE.DataTexture | null;
}

let textureEntry: DerivedTextureEntry | null = null;

function makeDerivedDataTexture(bytes: Uint8ClampedArray, size: number): THREE.DataTexture {
  const data = new Uint8Array(bytes.length);
  data.set(bytes);
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * The collider texture is the one NearestFilter bake: the packed
 * 16-bit height must reach the shader unfiltered, because the
 * manual bilinear in the sim shaders decodes each corner texel
 * before interpolating (hardware filtering interpolates the two
 * bytes independently and corrupts the value at low-byte wraps).
 */
function makeColliderDataTexture(bytes: Uint8ClampedArray, size: number): THREE.DataTexture {
  const data = new Uint8Array(bytes.length);
  data.set(bytes);
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function getTextureEntry(config: ParticleConfig): DerivedTextureEntry {
  const key = derivedCacheKey(config);
  if (textureEntry && textureEntry.key === key) return textureEntry;
  if (textureEntry) {
    textureEntry.byKind.forEach((t) => t.dispose());
    textureEntry.gradientTex?.dispose();
    textureEntry.colliderTex?.dispose();
  }
  textureEntry = { key, maps: getTerrainDerivedMaps(config), byKind: new Map(), gradientTex: null, colliderTex: null };
  return textureEntry;
}

export function getTerrainDerivedTexture(kind: TerrainDerivedMapKind, config: ParticleConfig): MapImageTextureState {
  const entry = getTextureEntry(config);
  let tex = entry.byKind.get(kind);
  if (!tex) {
    tex = makeDerivedDataTexture(terrainDerivedMapBytes(entry.maps, kind), entry.maps.size);
    entry.byKind.set(kind, tex);
  }
  return { texture: tex, ready: true };
}

/** Hand-drawn mask sentinel (Round 83 gap 1): the painted
 *  erosion-mask grid as a Layer Map / raster / kill-mask source,
 *  sibling to the terrain-derived sentinels. */
export const HAND_DRAWN_MASK_SOURCE = 'hand-drawn:mask';

/** RGBA bytes of the hand-drawn grid (luma in RGB, A = 255),
 *  at the grid's own side length. An absent / invalid grid
 *  yields null — the source then resolves to not-ready, like
 *  an image that has not loaded. */
export function handDrawnMaskBytes(grid: readonly number[] | null | undefined): { bytes: Uint8ClampedArray; size: number } | null {
  if (!Array.isArray(grid) || grid.length < 4) return null;
  const side = Math.round(Math.sqrt(grid.length));
  if (side * side !== grid.length) return null;
  const bytes = new Uint8ClampedArray(grid.length * 4);
  for (let i = 0; i < grid.length; i++) {
    const v = Number.isFinite(grid[i]) ? Math.min(1, Math.max(0, grid[i])) : 0;
    const b = Math.round(v * 255);
    bytes[i * 4] = b;
    bytes[i * 4 + 1] = b;
    bytes[i * 4 + 2] = b;
    bytes[i * 4 + 3] = 255;
  }
  return { bytes, size: side };
}

let handDrawnCache: { hash: string; tex: THREE.DataTexture } | null = null;
export function getHandDrawnMaskTexture(config: ParticleConfig): MapImageTextureState {
  const built = handDrawnMaskBytes(config.gpgpuMorphTerrainErosionMaskDrawnGrid);
  if (!built) return { texture: null, ready: false };
  const hash = erosionMaskImageGridHash(config.gpgpuMorphTerrainErosionMaskDrawnGrid);
  if (!handDrawnCache || handDrawnCache.hash !== hash) {
    handDrawnCache?.tex.dispose();
    handDrawnCache = { hash, tex: makeDerivedDataTexture(built.bytes, built.size) };
  }
  return { texture: handDrawnCache.tex, ready: true };
}

/**
 * The single resolution point for Layer Map / mask sources:
 * sentinel sources resolve to the live derived texture (which
 * tracks the terrain parameters), everything else delegates to
 * the Phase X image cache.
 */
export function resolveMapSourceTexture(source: string, config: ParticleConfig): MapImageTextureState {
  const kind = parseTerrainDerivedSource(source);
  if (kind) return getTerrainDerivedTexture(kind, config);
  if (source === HAND_DRAWN_MASK_SOURCE) return getHandDrawnMaskTexture(config);
  // Phase AF supplies (text / path / edge sentinels) resolve in
  // lib/mapSourceSupply.ts; everything else is an image source.
  const af = resolveAfMapSourceTexture(source, config);
  if (af) return af;
  // Layer 1 WP7 phase E: generalized derived maps (derived:*)
  // resolve in the section at the bottom of this file — the
  // differential engine off the terrain, with its own cache.
  const generalized = parseGeneralizedDerivedSource(source);
  if (generalized) return getGeneralizedDerivedTexture(generalized.source, generalized.kind, config);
  return getMapImageTexture(source);
}

/**
 * Slope force gate, resolved CPU-side like the Phase AB kill
 * mask: the force exists only while the terrain itself is live
 * (mesh enabled, plane mode — the tunnel wraps the field, so a
 * planar downhill direction is meaningless there).
 */
export function isSlopeForceActive(config: ParticleConfig): boolean {
  return !!config.gpgpuSlopeForceEnabled
    && !!config.gpgpuTerrainMeshEnabled
    && !config.gpgpuTerrainMeshTunnel;
}

export function getTerrainSlopeGradientTexture(config: ParticleConfig): THREE.Texture | null {
  if (!isSlopeForceActive(config)) return null;
  const entry = getTextureEntry(config);
  if (!entry.gradientTex) {
    entry.gradientTex = makeDerivedDataTexture(entry.maps.gradient, entry.maps.size);
  }
  return entry.gradientTex;
}

/** World-units multiplier of the terrain field (the mesh's own
 *  worldScale: normalized position × this = world position, and
 *  field height × this = world height). */
export function terrainMeshWorldScale(config: ParticleConfig): number {
  return Math.max(
    config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48 * config.gpgpuTerrainMeshScale,
    0,
  );
}

/** World half-extent of the terrain plane (mesh worldScale x E). */
export function terrainSlopeWorldExtent(config: ParticleConfig): number {
  return TERRAIN_MESH_EXTENT * terrainMeshWorldScale(config);
}

// ---------------------------------------------------------------------------
// Terrain collider (Phase AI)

/**
 * Collider gate, resolved CPU-side exactly like the slope force:
 * the height field only exists as a collider while the terrain
 * itself is live (mesh enabled, plane mode — the tunnel wraps the
 * field, so a planar height test is meaningless there).
 */
export function isTerrainColliderActive(config: ParticleConfig): boolean {
  return !!config.gpgpuTerrainColliderEnabled
    && !!config.gpgpuTerrainMeshEnabled
    && !config.gpgpuTerrainMeshTunnel;
}

export function getTerrainColliderTexture(config: ParticleConfig): THREE.Texture | null {
  if (!isTerrainColliderActive(config)) return null;
  const entry = getTextureEntry(config);
  if (!entry.colliderTex) {
    entry.colliderTex = makeColliderDataTexture(entry.maps.collider, entry.maps.size);
  }
  return entry.colliderTex;
}

/**
 * The collider bake for the slope force's derived read
 * (ETC-SAMPLER R2 stage 2 — the rule velocity-effects
 * variant returns the slope sampler and derives the slope
 * force's vector from this bake's B/A gradient components;
 * see VEL_FRAG_FORCE_SLOPE_DERIVED). The bake is the same
 * cached texture getTerrainColliderTexture returns, but
 * the gate is the terrain FIELD's liveness alone (mesh
 * enabled, plane mode): the derivation needs the bake
 * whenever the slope force resolves in that variant, even
 * while the collider's own key is off. Generating it costs
 * the one CPU bake the collider would have made anyway;
 * the collider force itself stays governed by
 * isTerrainColliderActive.
 */
export function getTerrainFieldColliderTexture(config: ParticleConfig): THREE.Texture | null {
  if (!config.gpgpuTerrainMeshEnabled || config.gpgpuTerrainMeshTunnel) return null;
  const entry = getTextureEntry(config);
  if (!entry.colliderTex) {
    entry.colliderTex = makeColliderDataTexture(entry.maps.collider, entry.maps.size);
  }
  return entry.colliderTex;
}

/**
 * Decode scale for the packed collider height, in world units:
 * world height = (packed × 2 − 1) × maxAbsHeight × worldScale.
 * 0 for a flat field (every packed value is then the midpoint and
 * the decoded height is 0 regardless).
 */
export function terrainColliderHeightWorld(config: ParticleConfig): number {
  return getTerrainDerivedMaps(config).maxAbsHeight * terrainMeshWorldScale(config);
}

/** Decode scale for the packed collider gradient components:
 *  field gradient = (byte × 2 − 1) × maxGradient. The gradient is
 *  world-scale invariant (height and XZ share the world scale). */
export function terrainColliderGradientScale(config: ParticleConfig): number {
  return getTerrainDerivedMaps(config).maxGradient;
}

// ---------------------------------------------------------------------------
// Canvas / PNG (browser side; follows the terrainMesh canvas
// precedent — image rows are flipped so the map reads as a map,
// north = +Z up)

export function getTerrainDerivedMapCanvas(
  kind: TerrainDerivedMapKind,
  terrain: GpgpuMorphTerrainOptions,
  seed: number,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const maps = buildTerrainDerivedMaps(terrain, seed);
  const n = maps.size;
  const bytes = terrainDerivedMapBytes(maps, kind);
  const canvas = document.createElement('canvas');
  canvas.width = n;
  canvas.height = n;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const imageData = ctx.createImageData(n, n);
  const rowBytes = n * 4;
  for (let y = 0; y < n; y++) {
    const srcRow = n - 1 - y; // canvas top = fz = +extent
    imageData.data.set(bytes.subarray(srcRow * rowBytes, (srcRow + 1) * rowBytes), y * rowBytes);
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

// ---------------------------------------------------------------------------
// Generalized derived maps (Layer 1 WP7 phase E): the derived-map
// engine off the terrain.
//
// The differential core above (deriveMapsFromHeightGrid) was
// always grid-generic; what tied the maps to the terrain was
// everything around it — the height grid could only be built
// from the morph terrain options, on the terrain mesh's grid,
// behind the terrain parameter cache. This section adds the
// Phase AF-style supply for OTHER height sources the app already
// authors, following the same conventions as every supply:
//
//  - A sentinel string in the EXISTING source keys, resolved by
//    the single point above (`resolveMapSourceTexture` delegates
//    here after the AF sentinels). No new config keys.
//  - Grammar: `derived:<source>:<kind>` — the source is named in
//    the string (the AF suffix precedent), so one source key can
//    ask for any (source, kind) pair.
//  - Sources: 'noise' (the noise field's static slice, the same
//    raster lib/mapSourceSupply.ts supplies as `noise-field`,
//    read as heights over its world box), 'drawn' (the
//    hand-drawn grid stored in the config) and 'image' (the
//    stored image grid). Stored grids keep their own resolution
//    and are read as heights over the normalised [-1, 1]^2 box,
//    in stored order (row 0 = the v = 0 side, the direct-copy
//    convention of handDrawnMaskBytes).
//  - Kinds: only the differential kinds (normal / slope /
//    curvature) generalise. The erosion-measurement kinds (flow /
//    deposit / erosion / moisture) are by-products of the terrain
//    erosion sim and are TERRAIN-ONLY in the grammar —
//    parseGeneralizedDerivedSource rejects them, so they stay
//    available only as `terrain-derived:*`.
//  - Cache: this section keeps its OWN cache, one entry per
//    source, keyed by the source material's identity (the noise
//    field definition key / the stored grid's content hash). The
//    terrain cache and texture entry above are never read,
//    cleared or disposed from here, so a terrain bake and the
//    generalized bakes coexist in the same frame.
//  - The shader-facing bakes (gradient / collider) stay terrain
//    supplies: they encode the terrain field's own scales for
//    the slope force and the collider, which have no meaning for
//    an arbitrary source.

export type GeneralizedDerivedSourceId = 'noise' | 'drawn' | 'image';

export const GENERALIZED_DERIVED_SOURCES: readonly GeneralizedDerivedSourceId[] = ['noise', 'drawn', 'image'];

/** The kinds any height source can differentiate: the pure
 *  differential bakes of the height grid itself. */
export const GENERALIZED_DERIVED_KINDS: readonly TerrainDerivedMapKind[] = ['normal', 'slope', 'curvature'];

/** The erosion-measurement kinds: by-products of the terrain
 *  erosion sim, TERRAIN-ONLY in the sentinel grammar (see the
 *  section doc above). */
export const TERRAIN_ONLY_DERIVED_KINDS: readonly TerrainDerivedMapKind[] = ['flow', 'deposit', 'erosion', 'moisture'];

export const GENERALIZED_DERIVED_SOURCE_PREFIX = 'derived:';

/** Bake side length of the generalized noise slice: the terrain
 *  bakes' own resolution. Stored grids keep their own side. */
export const GENERALIZED_DERIVED_SIZE = TERRAIN_DERIVED_SIZE;

export function generalizedDerivedSource(source: GeneralizedDerivedSourceId, kind: TerrainDerivedMapKind): string {
  return `${GENERALIZED_DERIVED_SOURCE_PREFIX}${source}:${kind}`;
}

export interface GeneralizedDerivedRef {
  source: GeneralizedDerivedSourceId;
  kind: TerrainDerivedMapKind;
}

export function parseGeneralizedDerivedSource(source: string): GeneralizedDerivedRef | null {
  if (!source || !source.startsWith(GENERALIZED_DERIVED_SOURCE_PREFIX)) return null;
  const rest = source.slice(GENERALIZED_DERIVED_SOURCE_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep < 0) return null;
  const sourceId = rest.slice(0, sep);
  const kind = rest.slice(sep + 1);
  if (!(GENERALIZED_DERIVED_SOURCES as readonly string[]).includes(sourceId)) return null;
  // Terrain-only kinds are rejected here, in the grammar: a
  // generalized source has no erosion measurement to bake from.
  if (!(GENERALIZED_DERIVED_KINDS as readonly string[]).includes(kind)) return null;
  return { source: sourceId as GeneralizedDerivedSourceId, kind: kind as TerrainDerivedMapKind };
}

export function isGeneralizedDerivedSource(source: string): boolean {
  return parseGeneralizedDerivedSource(source) !== null;
}

// ---------------------------------------------------------------------------
// Generalized height grids (pure)

/** A stored config grid (the hand-drawn grid / the image grid)
 *  read as heights: values clamped to [0, 1], non-finite cells 0,
 *  at the grid's own side length. Null for an absent / invalid
 *  grid — the source then resolves to not-ready, like an image
 *  that has not loaded. */
function storedGridHeights(
  grid: readonly number[] | null | undefined,
): { heights: Float32Array; size: number } | null {
  if (!Array.isArray(grid) || grid.length < 4) return null;
  const side = Math.round(Math.sqrt(grid.length));
  if (side * side !== grid.length) return null;
  const heights = new Float32Array(grid.length);
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    heights[i] = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
  }
  return { heights, size: side };
}

export function buildGeneralizedHeightGrid(
  source: GeneralizedDerivedSourceId,
  config: ParticleConfig,
): TerrainHeightGrid | null {
  if (source === 'noise') {
    const settings = noiseFieldSettingsFromConfig(config);
    const n = GENERALIZED_DERIVED_SIZE;
    const luma = buildNoiseFieldLuma(settings, n);
    // buildNoiseFieldLuma is image order (row 0 = top, y up);
    // the derived convention is row 0 = fz = -extent — flip, so
    // the bake differentiates the field as the consumers see it.
    const heights = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      const srcRow = n - 1 - j;
      for (let i = 0; i < n; i++) heights[j * n + i] = luma[srcRow * n + i];
    }
    const extent = resolveNoiseFieldDomainRadius(settings.domainRadius);
    return { size: n, heights, extent, step: (extent * 2) / (n - 1), erosionMeasure: null };
  }
  const stored = storedGridHeights(source === 'drawn'
    ? config.gpgpuMorphTerrainErosionMaskDrawnGrid
    : config.gpgpuMorphTerrainErosionMaskImageGrid);
  if (!stored) return null;
  const extent = 1;
  return {
    size: stored.size,
    heights: stored.heights,
    extent,
    step: (extent * 2) / Math.max(1, stored.size - 1),
    erosionMeasure: null,
  };
}

// ---------------------------------------------------------------------------
// Generalized cache + textures (own cache — the terrain cache
// above is never touched from here)

function generalizedCacheIdentity(source: GeneralizedDerivedSourceId, config: ParticleConfig): string | null {
  if (source === 'noise') return noiseFieldCacheKey(noiseFieldSettingsFromConfig(config));
  const grid = source === 'drawn'
    ? config.gpgpuMorphTerrainErosionMaskDrawnGrid
    : config.gpgpuMorphTerrainErosionMaskImageGrid;
  if (!Array.isArray(grid) || grid.length < 4) return null;
  return erosionMaskImageGridHash(grid);
}

interface GeneralizedDerivedEntry {
  identity: string;
  maps: TerrainDerivedMaps;
  byKind: Map<TerrainDerivedMapKind, THREE.DataTexture>;
}

const generalizedEntries = new Map<GeneralizedDerivedSourceId, GeneralizedDerivedEntry>();

export function getGeneralizedDerivedMaps(
  source: GeneralizedDerivedSourceId,
  config: ParticleConfig,
): TerrainDerivedMaps | null {
  const identity = generalizedCacheIdentity(source, config);
  const existing = generalizedEntries.get(source);
  if (identity === null) {
    // The source material is gone: drop this source's entry
    // (and only this source's) so nothing stale is served.
    if (existing) {
      existing.byKind.forEach((t) => t.dispose());
      generalizedEntries.delete(source);
    }
    return null;
  }
  if (existing && existing.identity === identity) return existing.maps;
  const grid = buildGeneralizedHeightGrid(source, config);
  if (!grid) return null;
  const maps = deriveMapsFromHeightGrid(grid.heights, grid.size, grid.step, null);
  if (existing) {
    existing.byKind.forEach((t) => t.dispose());
    existing.byKind.clear();
    existing.identity = identity;
    existing.maps = maps;
    return maps;
  }
  generalizedEntries.set(source, { identity, maps, byKind: new Map() });
  return maps;
}

export function getGeneralizedDerivedTexture(
  source: GeneralizedDerivedSourceId,
  kind: TerrainDerivedMapKind,
  config: ParticleConfig,
): MapImageTextureState {
  const maps = getGeneralizedDerivedMaps(source, config);
  if (!maps) return { texture: null, ready: false };
  const entry = generalizedEntries.get(source);
  if (!entry) return { texture: null, ready: false };
  let tex = entry.byKind.get(kind);
  if (!tex) {
    tex = makeDerivedDataTexture(terrainDerivedMapBytes(maps, kind), maps.size);
    entry.byKind.set(kind, tex);
  }
  return { texture: tex, ready: true };
}

/** Canvas of one generalized bake (browser side; the same
 *  row flip as getTerrainDerivedMapCanvas — canvas top reads as
 *  the map's north). Null without a DOM or without material. */
export function getGeneralizedDerivedMapCanvas(
  source: GeneralizedDerivedSourceId,
  kind: TerrainDerivedMapKind,
  config: ParticleConfig,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const maps = getGeneralizedDerivedMaps(source, config);
  if (!maps) return null;
  const n = maps.size;
  const bytes = terrainDerivedMapBytes(maps, kind);
  const canvas = document.createElement('canvas');
  canvas.width = n;
  canvas.height = n;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const imageData = ctx.createImageData(n, n);
  const rowBytes = n * 4;
  for (let y = 0; y < n; y++) {
    const srcRow = n - 1 - y; // canvas top = fz = +extent
    imageData.data.set(bytes.subarray(srcRow * rowBytes, (srcRow + 1) * rowBytes), y * rowBytes);
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}
