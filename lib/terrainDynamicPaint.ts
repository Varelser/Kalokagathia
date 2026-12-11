/**
 * Terrain Dynamic Paint (Surface Canvas Simulation, Stage 2: Color + Wetness).
 *
 * Bake-time, CPU, deterministic iterative simulation over a 2D grid in the
 * terrain UV space (129x129, matching the terrain height / erosion grid).
 *
 * Independent from the erosion derived `moisture` map: this module owns its
 * own `wetness` (wetmap) and `paint` (color + coverage) fields and produces
 * visual-only surface output for `TerrainMesh` (no downstream map/force
 * supply).
 *
 * Inputs are strictly hand-drawn mask or pointer-brush grids (0..1); particle
 * brushes, wave propagation (Stage 3+), and live per-frame evaluation are
 * out of scope.
 */

import type { ParticleConfig } from '../types';

export const TERRAIN_PAINT_GRID_SIZE = 129;
export const TERRAIN_PAINT_MAX_STEPS = 64;
export const DEFAULT_TERRAIN_PAINT_COLOR = '#2b6cb0';

export type TerrainDynamicPaintInputMode = 'brush' | 'erosion-mask';

export interface TerrainDynamicPaintOptions {
  enabled: boolean;
  input: TerrainDynamicPaintInputMode;
  brushGrid: readonly number[];
  erosionMaskGrid: readonly number[];
  color: string;
  steps: number;
  spread: number;
  dry: number;
  colorDry: number;
  /** Wrap X boundaries seamlessly in tunnel mode. */
  wrapX?: boolean;
}

export interface TerrainDynamicPaintField {
  size: number;
  /** Paint coverage field in [0, 1]. */
  paint: Float32Array;
  /** Surface wetness field (wetmap) in [0, 1], independent from erosion moisture. */
  wetness: Float32Array;
  /** Color field channels in [0, 1]. */
  colorR: Float32Array;
  colorG: Float32Array;
  colorB: Float32Array;
  paintRgb: [number, number, number];
  colorDry: number;
}

export interface TerrainDynamicPaintVisualSample {
  /** Multiplicative albedo RGB in [0, 1] (identity (1, 1, 1) where unpainted). */
  r: number;
  g: number;
  b: number;
  /** Multiplicative roughness factor in [0.22, 1] (1 = dry/matte, lower = wet/glossy). */
  roughnessFactor: number;
  paint: number;
  wetness: number;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Parse a #rrggbb or #rgb hex colour into [0..1] RGB. */
export function parsePaintHexColor(hex: string | null | undefined): [number, number, number] {
  const fallback: [number, number, number] = [0x2b / 255, 0x6c / 255, 0xb0 / 255];
  if (typeof hex !== 'string') return fallback;
  const trimmed = hex.trim();
  const m6 = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (m6) {
    const n = parseInt(m6[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const m3 = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (m3) {
    const r = parseInt(m3[1][0] + m3[1][0], 16);
    const g = parseInt(m3[1][1] + m3[1][1], 16);
    const b = parseInt(m3[1][2] + m3[1][2], 16);
    return [r / 255, g / 255, b / 255];
  }
  return fallback;
}

/** FNV-1a 32-bit hash of a numeric grid for deterministic cache identity. */
export function terrainPaintGridHash(grid: readonly number[] | null | undefined): string {
  if (!Array.isArray(grid) || grid.length === 0) return 'empty';
  let h = 0x811c9dc5;
  for (let i = 0; i < grid.length; i++) {
    const v = Number.isFinite(grid[i]) ? Math.round(clamp01(grid[i]) * 1000) : 0;
    h ^= v & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
    h ^= (v >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${grid.length}:${h.toString(16)}`;
}

/**
 * Resolve the active 129x129 input grid, or null when disabled,
 * malformed, or completely empty (all zero).
 */
export function resolveTerrainPaintInputGrid(
  options: TerrainDynamicPaintOptions | null | undefined,
): readonly number[] | null {
  if (!options || !options.enabled) return null;
  const src = options.input === 'erosion-mask' ? options.erosionMaskGrid : options.brushGrid;
  const expected = TERRAIN_PAINT_GRID_SIZE * TERRAIN_PAINT_GRID_SIZE;
  if (!Array.isArray(src) || src.length !== expected) return null;
  let hasNonZero = false;
  for (let i = 0; i < expected; i++) {
    const v = src[i];
    if (Number.isFinite(v) && v > 0) {
      hasNonZero = true;
      break;
    }
  }
  return hasNonZero ? src : null;
}

/** Build dynamic-paint options from a ParticleConfig. */
export function terrainDynamicPaintOptionsFromConfig(
  config: Pick<
    ParticleConfig,
    | 'gpgpuTerrainPaintEnabled'
    | 'gpgpuTerrainPaintInput'
    | 'gpgpuTerrainPaintCanvasGrid'
    | 'gpgpuMorphTerrainErosionMaskDrawnGrid'
    | 'gpgpuTerrainPaintColor'
    | 'gpgpuTerrainPaintSteps'
    | 'gpgpuTerrainPaintSpread'
    | 'gpgpuTerrainPaintDry'
    | 'gpgpuTerrainPaintColorDry'
    | 'gpgpuTerrainMeshTunnel'
  >,
  wrapXOverride?: boolean,
): TerrainDynamicPaintOptions {
  return {
    enabled: config.gpgpuTerrainPaintEnabled === true,
    input: config.gpgpuTerrainPaintInput === 'erosion-mask' ? 'erosion-mask' : 'brush',
    brushGrid: config.gpgpuTerrainPaintCanvasGrid,
    erosionMaskGrid: config.gpgpuMorphTerrainErosionMaskDrawnGrid,
    color: config.gpgpuTerrainPaintColor,
    steps: config.gpgpuTerrainPaintSteps,
    spread: config.gpgpuTerrainPaintSpread,
    dry: config.gpgpuTerrainPaintDry,
    colorDry: config.gpgpuTerrainPaintColorDry,
    wrapX: wrapXOverride ?? config.gpgpuTerrainMeshTunnel === true,
  };
}

// 8-neighbourhood offsets and isotropic weights (cardinal 1, diagonal 1/sqrt(2)).
const NB_DX = [-1, 1, 0, 0, -1, 1, -1, 1] as const;
const NB_DY = [0, 0, -1, 1, -1, -1, 1, 1] as const;
const NB_W = [1, 1, 1, 1, Math.SQRT1_2, Math.SQRT1_2, Math.SQRT1_2, Math.SQRT1_2] as const;

/**
 * Pure deterministic CPU bake of the 2-field (Color + Wetness) surface
 * canvas simulation.
 *
 * Each iteration performs:
 *  1. Spread: only wet paint (`wetness > 0`) spreads into neighbouring
 *     cells with lower coverage, carrying both pigment and wetness.
 *     Dried cells (`wetness === 0`) stop spreading.
 *  2. Dry: when `dry > 0`, wetness decays toward 0 in finite steps.
 *     When `dry === 0`, wetness is preserved so paint continues to spread
 *     across all iterations.
 */
export function bakeTerrainDynamicPaint(
  options: TerrainDynamicPaintOptions | null | undefined,
): TerrainDynamicPaintField | null {
  const inputGrid = resolveTerrainPaintInputGrid(options);
  if (!inputGrid || !options) return null;

  const size = TERRAIN_PAINT_GRID_SIZE;
  const total = size * size;
  const steps = Math.max(0, Math.min(TERRAIN_PAINT_MAX_STEPS, Math.round(Number.isFinite(options.steps) ? options.steps : 0)));
  const spread = clamp01(options.spread);
  const dry = clamp01(options.dry);
  const colorDry = clamp01(options.colorDry);
  const wrapX = options.wrapX === true;
  const paintRgb = parsePaintHexColor(options.color);

  let paint = new Float32Array(total);
  let wetness = new Float32Array(total);
  let colorR = new Float32Array(total);
  let colorG = new Float32Array(total);
  let colorB = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const v = clamp01(inputGrid[i]);
    paint[i] = v;
    wetness[i] = v;
    if (v > 0) {
      colorR[i] = paintRgb[0];
      colorG[i] = paintRgb[1];
      colorB[i] = paintRgb[2];
    } else {
      colorR[i] = 1;
      colorG[i] = 1;
      colorB[i] = 1;
    }
  }

  let nextPaint = new Float32Array(total);
  let nextWetness = new Float32Array(total);
  let nextColorR = new Float32Array(total);
  let nextColorG = new Float32Array(total);
  let nextColorB = new Float32Array(total);

  // Stability-bounded spread transfer rate.
  const kSpread = spread * 0.25;
  const dryLinear = dry * 0.04;
  const dryFactor = 1 - dry * 0.03;

  for (let step = 0; step < steps; step++) {
    let anyWet = false;
    for (let y = 0; y < size; y++) {
      const rowOff = y * size;
      for (let x = 0; x < size; x++) {
        const idx = rowOff + x;
        const p0 = paint[idx];
        const w0 = wetness[idx];

        let addP = 0;
        let addW = 0;
        let addR = 0;
        let addG = 0;
        let addB = 0;
        let addCW = 0;

        if (kSpread > 0) {
          let wSum = 0;
          for (let n = 0; n < 8; n++) {
            const ny = y + NB_DY[n];
            if (ny < 0 || ny >= size) continue;
            let nx = x + NB_DX[n];
            if (nx < 0 || nx >= size) {
              if (!wrapX) continue;
              nx = (nx + size) % size;
            }
            const nbWeight = NB_W[n];
            wSum += nbWeight;
            const nbIdx = ny * size + nx;
            const nbW = wetness[nbIdx];
            if (nbW <= 0) continue;
            const nbP = paint[nbIdx];
            if (nbP > p0) {
              const flowP = (nbP - p0) * nbW * nbWeight;
              addP += flowP;
              addR += colorR[nbIdx] * flowP;
              addG += colorG[nbIdx] * flowP;
              addB += colorB[nbIdx] * flowP;
              addCW += flowP;
            }
            if (nbW > w0) {
              addW += (nbW - w0) * nbW * nbWeight;
            }
          }
          if (wSum > 0) {
            const scale = kSpread / wSum;
            addP *= scale;
            addW *= scale;
            addR *= scale;
            addG *= scale;
            addB *= scale;
            addCW *= scale;
          }
        }

        const p1 = clamp01(p0 + addP);
        let w1 = clamp01(w0 + addW);
        if (dry > 0 && w1 > 0) {
          w1 = Math.max(0, w1 * dryFactor - dryLinear);
        }
        if (w1 > 0) anyWet = true;

        nextPaint[idx] = p1;
        nextWetness[idx] = w1;

        if (addCW > 0 && p1 > 0) {
          const totalW = p0 + addCW;
          if (totalW > 0) {
            nextColorR[idx] = (colorR[idx] * p0 + addR) / totalW;
            nextColorG[idx] = (colorG[idx] * p0 + addG) / totalW;
            nextColorB[idx] = (colorB[idx] * p0 + addB) / totalW;
          } else {
            nextColorR[idx] = paintRgb[0];
            nextColorG[idx] = paintRgb[1];
            nextColorB[idx] = paintRgb[2];
          }
        } else {
          nextColorR[idx] = colorR[idx];
          nextColorG[idx] = colorG[idx];
          nextColorB[idx] = colorB[idx];
        }
      }
    }

    // Swap buffers
    let tmp = paint; paint = nextPaint; nextPaint = tmp;
    tmp = wetness; wetness = nextWetness; nextWetness = tmp;
    tmp = colorR; colorR = nextColorR; nextColorR = tmp;
    tmp = colorG; colorG = nextColorG; nextColorG = tmp;
    tmp = colorB; colorB = nextColorB; nextColorB = tmp;

    if (!anyWet) break;
  }

  if (wrapX) {
    // Seam closure: columns 0 and size - 1 share the same physical tunnel line.
    for (let y = 0; y < size; y++) {
      const a = y * size;
      const b = a + size - 1;
      const mp = (paint[a] + paint[b]) * 0.5;
      const mw = (wetness[a] + wetness[b]) * 0.5;
      const mr = (colorR[a] + colorR[b]) * 0.5;
      const mg = (colorG[a] + colorG[b]) * 0.5;
      const mb = (colorB[a] + colorB[b]) * 0.5;
      paint[a] = mp; paint[b] = mp;
      wetness[a] = mw; wetness[b] = mw;
      colorR[a] = mr; colorR[b] = mr;
      colorG[a] = mg; colorG[b] = mg;
      colorB[a] = mb; colorB[b] = mb;
    }
  }

  return {
    size,
    paint,
    wetness,
    colorR,
    colorG,
    colorB,
    paintRgb,
    colorDry,
  };
}

let paintFieldCache: { key: string; field: TerrainDynamicPaintField | null } | null = null;

function paintCacheKey(options: TerrainDynamicPaintOptions): string {
  const activeGrid = options.input === 'erosion-mask' ? options.erosionMaskGrid : options.brushGrid;
  return [
    options.enabled ? 1 : 0,
    options.input,
    terrainPaintGridHash(activeGrid),
    options.color,
    Math.round(Number.isFinite(options.steps) ? options.steps : 0),
    clamp01(options.spread),
    clamp01(options.dry),
    clamp01(options.colorDry),
    options.wrapX ? 1 : 0,
  ].join('|');
}

/** Cached wrapper around bakeTerrainDynamicPaint (single-entry cache). */
export function getTerrainDynamicPaintField(
  options: TerrainDynamicPaintOptions | null | undefined,
): TerrainDynamicPaintField | null {
  if (!options || !options.enabled) return null;
  const key = paintCacheKey(options);
  if (paintFieldCache && paintFieldCache.key === key) {
    return paintFieldCache.field;
  }
  const field = bakeTerrainDynamicPaint(options);
  paintFieldCache = { key, field };
  return field;
}

function bilerpGrid(grid: Float32Array, size: number, u: number, v: number): number {
  const gx = clamp01(u) * (size - 1);
  const gy = clamp01(v) * (size - 1);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(size - 1, x0 + 1);
  const y1 = Math.min(size - 1, y0 + 1);
  const tx = gx - x0;
  const ty = gy - y0;
  const v00 = grid[y0 * size + x0];
  const v10 = grid[y0 * size + x1];
  const v01 = grid[y1 * size + x0];
  const v11 = grid[y1 * size + x1];
  const top = v00 * (1 - tx) + v10 * tx;
  const bot = v01 * (1 - tx) + v11 * tx;
  return top * (1 - ty) + bot * ty;
}

/**
 * Evaluate visual surface colour and wetness roughness factor at terrain UV (u, v).
 * Unpainted cells return identity { r: 1, g: 1, b: 1, roughnessFactor: 1 }.
 */
export function sampleTerrainDynamicPaintVisual(
  field: TerrainDynamicPaintField,
  u: number,
  v: number,
): TerrainDynamicPaintVisualSample {
  const paint = bilerpGrid(field.paint, field.size, u, v);
  const wetness = bilerpGrid(field.wetness, field.size, u, v);
  if (paint <= 1e-6 && wetness <= 1e-6) {
    return { r: 1, g: 1, b: 1, roughnessFactor: 1, paint: 0, wetness: 0 };
  }
  const cr = bilerpGrid(field.colorR, field.size, u, v);
  const cg = bilerpGrid(field.colorG, field.size, u, v);
  const cb = bilerpGrid(field.colorB, field.size, u, v);
  // Color Dry: dried paint shifts back toward the base surface colour (1, 1, 1).
  const dryFraction = paint > 1e-5 ? clamp01(1 - wetness / Math.max(paint, 1e-5)) : 0;
  const effectiveCoverage = clamp01(paint * (1 - field.colorDry * dryFraction * 0.75));
  // Wet surfaces darken slightly and become glossier (lower roughness).
  const wetDarken = 1 - 0.25 * wetness;
  const r = clamp01((1 - effectiveCoverage + effectiveCoverage * cr) * wetDarken);
  const g = clamp01((1 - effectiveCoverage + effectiveCoverage * cg) * wetDarken);
  const b = clamp01((1 - effectiveCoverage + effectiveCoverage * cb) * wetDarken);
  const roughnessFactor = Math.max(0.22, Math.min(1, 1 - 0.78 * wetness));
  return { r, g, b, roughnessFactor, paint, wetness };
}

/**
 * Build a 129x129 RGBA roughnessMap byte buffer from the baked wetness field.
 * Three.js MeshStandardMaterial reads the green channel of roughnessMap and
 * multiplies it by material.roughness (1.0 = dry/unchanged, ~0.22 = wet/glossy).
 */
export function buildTerrainDynamicPaintRoughnessBytes(
  field: TerrainDynamicPaintField,
): Uint8Array {
  const total = field.size * field.size;
  const out = new Uint8Array(total * 4);
  for (let i = 0; i < total; i++) {
    const w = clamp01(field.wetness[i]);
    const rf = Math.max(0.22, Math.min(1, 1 - 0.78 * w));
    const byte = Math.round(rf * 255);
    const o = i * 4;
    out[o] = byte;
    out[o + 1] = byte;
    out[o + 2] = byte;
    out[o + 3] = 255;
  }
  return out;
}
