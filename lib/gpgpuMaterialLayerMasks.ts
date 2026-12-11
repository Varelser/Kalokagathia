/**
 * Material layer masks — per-particle evaluation (unit 1).
 *
 * The layer document (lib/gpgpuMaterialLayers.ts) defines
 * masks as descriptors ({kind, threshold, invert}) and the
 * composition folds every layer unconditionally into ONE
 * material. This module evaluates the masks per particle:
 * for each particle it computes the field values the mask
 * kinds read, turns them into smooth factors, and replays
 * the composition with each masked layer's weight scaled
 * by its factor. The replay goes through
 * composeMaterialLayers itself (with its weight-scale
 * hook), so the fold semantics — field selection, anchors,
 * opacity — have exactly one definition.
 *
 * Unit-1 kinds: height, density, smart-height. Unit 2 adds
 * speed and age, evaluated when the grid carries the data
 * (buildPbrParticleGrid's speeds / ages); without data
 * their factor stays 1 — the layer then applies exactly as
 * the flat composition applies it today. smart-cavity
 * stays at factor 1 until unit 4.
 *
 * Field definitions (the approved normalization):
 * - height: the particle's Y over the cloud's Y range.
 * - density: a NEIGHBOURHOOD COUNT PROXY — the number of
 *   particles registered in the 3x3x3 cells around the
 *   particle's own cell of the renderer's uniform grid,
 *   normalized over the cloud's min..max of that count.
 *   This is NOT the product's SPH density field; it is a
 *   grid-derived proxy and is recorded as such wherever
 *   the mask is described.
 * - smart-height: the particle's Y over the Y range of
 *   its neighbourhood (the same 3x3x3 cells) — an adaptive,
 *   local normalization of height.
 * A degenerate range (min == max) normalizes to 0.5.
 *
 * The mask factor is a smoothstep centred on the
 * threshold over a fixed band of +/-0.125 of the
 * normalized range (the approved smooth transition, not a
 * step); invert flips the result.
 *
 * Output packing (6 floats per particle): baseColor rgb,
 * metallic, roughness, envIntensity. These are exactly the
 * layer-touchable fields the PT kernel consumes — the
 * material's clearcoat / clearcoatRoughness /
 * specularLevel / subsurface never reach the PT uniform
 * (the kernel's sss is a separate extension toggle), so
 * they stay at their flat-composition values there, which
 * is the current behaviour for those fields.
 */

import {
  composeMaterialLayers,
  type MaterialLayerDef,
  type MaterialLayerMask,
} from './gpgpuMaterialLayers';
import type { PbrMaterialParams } from './gpgpuPbrMaterial';
import type { PbrParticleGrid } from './gpgpuPbrRender';

/** Half-width of the smooth transition band around a threshold. */
export const MASK_BAND = 0.125;

/** Floats per particle in the packed output. */
export const PARTICLE_MATERIAL_FLOATS = 6;

export interface ParticleMaskFields {
  height: number;
  density: number;
  smartHeight: number;
  /** |v| normalized by the cloud maximum (0 without data). */
  speed: number;
  /** Age normalized by the cloud maximum (0 without data). */
  age: number;
  /** Raw |v| / age, for the descriptor's ref division. */
  speedRaw: number;
  ageRaw: number;
  /** Whether the grid carried the data at all. Without it
   *  the speed / age factors are 1 (unit 1 behaviour). */
  hasSpeed: boolean;
  hasAge: boolean;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

function smoothstep01(x: number): number {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
}

/** The smooth mask factor for one mask and one particle's fields. */
export function materialMaskFactor(mask: MaterialLayerMask, fields: ParticleMaskFields): number {
  let v: number;
  switch (mask.kind) {
    case 'height': v = fields.height; break;
    case 'density': v = fields.density; break;
    case 'smart-height': v = fields.smartHeight; break;
    case 'speed':
      if (!fields.hasSpeed) return 1;
      v = typeof mask.ref === 'number' && mask.ref > 0
        ? clamp01(fields.speedRaw / mask.ref) : fields.speed;
      break;
    case 'age':
      if (!fields.hasAge) return 1;
      v = typeof mask.ref === 'number' && mask.ref > 0
        ? clamp01(fields.ageRaw / mask.ref) : fields.age;
      break;
    default: return 1; // smart-cavity: unit 4
  }
  const f = smoothstep01((v - (mask.threshold - MASK_BAND)) / (2 * MASK_BAND));
  return mask.invert ? 1 - f : f;
}

/** True when any layer carries a mask this unit evaluates. */
export function layersHaveEvaluatedMask(layers: readonly MaterialLayerDef[]): boolean {
  return layers.some((l) => l.mask
    && (l.mask.kind === 'height' || l.mask.kind === 'density' || l.mask.kind === 'smart-height'));
}

/**
 * Normalized field values per particle, from the
 * renderer's uniform grid (positions + cells + entries).
 */
export function particleMaskFields(grid: PbrParticleGrid): ParticleMaskFields[] {
  const { particleData, cells, entries, gridMin, gridCell, gridDim, count } = grid;
  const out: ParticleMaskFields[] = new Array(count);
  if (count === 0) return out;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const y = particleData[i * 4 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const rangeY = maxY - minY;
  const cellOf = (x: number, y: number, z: number): [number, number, number] => [
    Math.max(0, Math.min(gridDim - 1, Math.floor((x - gridMin[0]) / gridCell))),
    Math.max(0, Math.min(gridDim - 1, Math.floor((y - gridMin[1]) / gridCell))),
    Math.max(0, Math.min(gridDim - 1, Math.floor((z - gridMin[2]) / gridCell))),
  ];
  const rawDensity = new Float64Array(count);
  const localLo = new Float64Array(count);
  const localHi = new Float64Array(count);
  let dMin = Infinity;
  let dMax = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = particleData[i * 4];
    const y = particleData[i * 4 + 1];
    const z = particleData[i * 4 + 2];
    const [cx, cy, cz] = cellOf(x, y, z);
    let n = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          const nz = cz + dz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= gridDim || ny >= gridDim || nz >= gridDim) continue;
          const cell = (nz * gridDim + ny) * gridDim + nx;
          const start = cells[cell * 2];
          const cnt = cells[cell * 2 + 1];
          n += cnt;
          for (let k = 0; k < cnt; k++) {
            const py = particleData[entries[start + k] * 4 + 1];
            if (py < lo) lo = py;
            if (py > hi) hi = py;
          }
        }
      }
    }
    rawDensity[i] = n;
    localLo[i] = lo;
    localHi[i] = hi;
    if (n < dMin) dMin = n;
    if (n > dMax) dMax = n;
  }
  const dRange = dMax - dMin;
  // Unit 2: speed / age arrive on the grid when the scene's
  // source carried simulation data. Normalized by the cloud
  // maximum here; the descriptor's ref (when present) is
  // applied from the raw values in materialMaskFactor.
  const speedsArr = grid.speeds;
  const agesArr = grid.ages;
  const hasSpeed = Boolean(speedsArr) && (speedsArr as Float32Array).length >= count;
  const hasAge = Boolean(agesArr) && (agesArr as Float32Array).length >= count;
  let sMax = 0;
  let aMax = 0;
  if (hasSpeed) for (let i = 0; i < count; i++) sMax = Math.max(sMax, (speedsArr as Float32Array)[i]);
  if (hasAge) for (let i = 0; i < count; i++) aMax = Math.max(aMax, (agesArr as Float32Array)[i]);
  for (let i = 0; i < count; i++) {
    const y = particleData[i * 4 + 1];
    const localRange = localHi[i] - localLo[i];
    out[i] = {
      height: rangeY > 0 ? (y - minY) / rangeY : 0.5,
      density: dRange > 0 ? (rawDensity[i] - dMin) / dRange : 0.5,
      smartHeight: localRange > 0 ? (y - localLo[i]) / localRange : 0.5,
      speed: hasSpeed && sMax > 0 ? clamp01((speedsArr as Float32Array)[i] / sMax) : 0,
      age: hasAge && aMax > 0 ? clamp01((agesArr as Float32Array)[i] / aMax) : 0,
      speedRaw: hasSpeed ? (speedsArr as Float32Array)[i] : 0,
      ageRaw: hasAge ? (agesArr as Float32Array)[i] : 0,
      hasSpeed,
      hasAge,
    };
  }
  return out;
}

/**
 * Per-particle materials for a scene, or null when no
 * layer carries a mask this unit evaluates (the caller
 * then keeps the flat uniform material — numerically the
 * current behaviour). The fold replays through
 * composeMaterialLayers with per-layer weight scaling, so
 * a factor of 1 everywhere reproduces the flat composition
 * exactly.
 */
export function computeParticleLayerMaterials(
  base: PbrMaterialParams,
  layers: readonly MaterialLayerDef[],
  grid: PbrParticleGrid,
): Float32Array | null {
  const anyEvaluated = layers.some((l) => {
    if (!l.mask) return false;
    if (l.mask.kind === 'speed') return grid.speeds !== undefined && grid.speeds.length >= grid.count;
    if (l.mask.kind === 'age') return grid.ages !== undefined && grid.ages.length >= grid.count;
    return l.mask.kind === 'height' || l.mask.kind === 'density' || l.mask.kind === 'smart-height';
  });
  if (!anyEvaluated || grid.count === 0) return null;
  const fields = particleMaskFields(grid);
  const out = new Float32Array(grid.count * PARTICLE_MATERIAL_FLOATS);
  for (let i = 0; i < grid.count; i++) {
    const f = fields[i];
    const { params } = composeMaterialLayers(base, layers, (layer) => (
      layer.mask ? materialMaskFactor(layer.mask, f) : 1
    ));
    const o = i * PARTICLE_MATERIAL_FLOATS;
    out[o] = params.baseColor[0];
    out[o + 1] = params.baseColor[1];
    out[o + 2] = params.baseColor[2];
    out[o + 3] = params.metallic;
    out[o + 4] = params.roughness;
    out[o + 5] = params.envIntensity;
  }
  return out;
}
