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
 * the flat composition applies it today. Unit 4 adds
 * smart-cavity (see CAVITY below).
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
 * CAVITY (unit 4): an ABSOLUTELY calibrated field — flat
 * is 0.5 by construction, larger is more concave, smaller
 * more convex. This is an approved exception, scoped to
 * this descriptor, from the cloud-relative normalization
 * the other grid-derived fields use: cavity has a
 * geometric reference (a flat surface) that density and
 * smart-height do not. Two estimators combine:
 * - B (level-set mean curvature of the grid density
 *   field): the centre-count density, box-smoothed on
 *   the cell grid, has a gradient that points into the
 *   solid at a surface; the outward normal field is its
 *   normalized negative, and the mean curvature is half
 *   the divergence of that field (the classical
 *   level-set identity, in the line of the integral
 *   invariants of Pottmann et al. 2009). Flat: the
 *   normal field is constant, divergence zero. Convex:
 *   normals diverge. Concave: they converge. Because
 *   the normal is normalized, the estimate is invariant
 *   to the sampling density by construction. (Two
 *   earlier forms were measured and rejected during
 *   development: a centre-count ratio between two cell
 *   blocks — the surface layer biases the small block
 *   at lattice scale and a flat slab read as convex —
 *   and a sampled union-of-spheres occupancy, whose
 *   surface-layer term and sample noise swamp the
 *   curvature term at usable radii.)
 * - E1 (hemisphere occupancy, after Miller 1994 and the
 *   per-particle occlusion of Tarini et al. 2006): the
 *   outward direction is estimated as particle minus the
 *   centroid of its neighbours (surface particles have
 *   their centroid pulled inward); occupancy is the
 *   fraction of neighbours wrapping onto the outward side.
 *   A surface-likeness gate (the centroid offset) fades
 *   the whole field to neutral 0.5 for interior particles,
 *   where neither estimator has a surface to read.
 * The descriptor's ref, when present, scales the outer
 * block's half-width (default 2 cells, clamped 1..4). It
 * is consumed at FIELD BUILD time — the neighbourhood
 * size must be fixed before counting — unlike speed/age,
 * whose ref divides at factor time.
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

/** Cavity estimator weights (unit 4), calibrated against
 *  the synthetic known-answer suite in
 *  scripts/pbr-mask-eval.test.mjs and fixed here. */
export const CAVITY_K_CURVATURE = 1.5;
export const CAVITY_K_OCCUPANCY = 0.6;
/** Surface-likeness gate: centroid offset (in units of
 *  the outer block's half extent) below which a particle
 *  reads as interior; the field fades to neutral across
 *  [CAVITY_GATE_LO, CAVITY_GATE_HI]. */
export const CAVITY_GATE_LO = 0.12;
export const CAVITY_GATE_HI = 0.30;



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
  /** Smart-cavity field (unit 4): absolutely calibrated,
   *  0.5 = flat, > 0.5 concave, < 0.5 convex. */
  cavity: number;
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
    case 'smart-cavity': v = fields.cavity; break;
    default: return 1;
  }
  const f = smoothstep01((v - (mask.threshold - MASK_BAND)) / (2 * MASK_BAND));
  return mask.invert ? 1 - f : f;
}

/** True when any layer carries a mask this unit evaluates. */
/** True when any layer carries a mask of any kind other
 *  than 'none' (mask unit 3: the raster variant predicate —
 *  data-dependent evaluation is decided at texture build
 *  time, the variant only needs the potential). */
export function layersHaveAnyMask(layers: MaterialLayerDef[]): boolean {
  return layers.some((l) => !!l.mask);
}

export function layersHaveEvaluatedMask(layers: readonly MaterialLayerDef[]): boolean {
  return layers.some((l) => l.mask
    && (l.mask.kind === 'height' || l.mask.kind === 'density' || l.mask.kind === 'smart-height'
      || l.mask.kind === 'smart-cavity'));
}

/**
 * Normalized field values per particle, from the
 * renderer's uniform grid (positions + cells + entries).
 */
export function particleMaskFields(grid: PbrParticleGrid, cavityHalf = 2): ParticleMaskFields[] {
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
  // Unit 4: the cavity field. Unique-particle counts in
  // the inner (3x3x3) and outer blocks, the neighbour
  // centroid and the outward hemisphere occupancy, all
  // from the same grid. A stamp array dedupes particles
  // that appear in several cells of a block.
  const cavity = new Float64Array(count).fill(0.5);
  {
    const H = Math.max(1, Math.min(4, Math.floor(cavityHalf)));
    const stamp = new Int32Array(count).fill(-1);
    const neigh: number[] = [];
    // B: level-set curvature of the density field, all in
    // cell units. rho = centre counts per cell, box
    // blurred twice; n = normalized negative gradient;
    // div = divergence of n (mean curvature = div / 2);
    // gRel = gradient magnitude relative to the bulk.
    const dim3 = gridDim * gridDim * gridDim;
    const rho = new Float64Array(dim3);
    for (let i = 0; i < count; i++) {
      const [ccx, ccy, ccz] = cellOf(particleData[i * 4], particleData[i * 4 + 1], particleData[i * 4 + 2]);
      rho[(ccz * gridDim + ccy) * gridDim + ccx]++;
    }
    const blur = (src: Float64Array): Float64Array => {
      const dst = new Float64Array(dim3);
      for (let z = 0; z < gridDim; z++) for (let y = 0; y < gridDim; y++) for (let x = 0; x < gridDim; x++) {
        let sum = 0;
        let n = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          const nz = z + dz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= gridDim || ny >= gridDim || nz >= gridDim) continue;
          sum += src[(nz * gridDim + ny) * gridDim + nx];
          n++;
        }
        dst[(z * gridDim + y) * gridDim + x] = sum / n;
      }
      return dst;
    };
    const rhoS = blur(blur(rho));
    let rhoMax = 0;
    for (let i = 0; i < dim3; i++) if (rhoS[i] > rhoMax) rhoMax = rhoS[i];
    const gRel = new Float64Array(dim3);
    const at = (arr: Float64Array, x: number, y: number, z: number): number => arr[
      (Math.max(0, Math.min(gridDim - 1, z)) * gridDim
        + Math.max(0, Math.min(gridDim - 1, y))) * gridDim
        + Math.max(0, Math.min(gridDim - 1, x))];
    // Mean curvature of the density level sets, from the
    // first and second derivatives of rhoS directly (the
    // pointwise level-set formula). An earlier form —
    // divergence of a normalized-gradient field — was
    // measured and rejected: the normal field exists only
    // in a thin band around the surface, and its
    // divergence at the band's edge measures the band's
    // falloff more than the surface's rotation, which
    // made the reading depend on the sampling step.
    const div = new Float64Array(dim3);
    for (let z = 0; z < gridDim; z++) for (let y = 0; y < gridDim; y++) for (let x = 0; x < gridDim; x++) {
      const ci = (z * gridDim + y) * gridDim + x;
      const gx = (at(rhoS, x + 1, y, z) - at(rhoS, x - 1, y, z)) / 2;
      const gy = (at(rhoS, x, y + 1, z) - at(rhoS, x, y - 1, z)) / 2;
      const gz = (at(rhoS, x, y, z + 1) - at(rhoS, x, y, z - 1)) / 2;
      const gm = Math.sqrt(gx * gx + gy * gy + gz * gz);
      gRel[ci] = rhoMax > 0 ? gm / rhoMax : 0;
      if (gm <= 0) continue;
      const c0 = at(rhoS, x, y, z);
      const xx = at(rhoS, x + 1, y, z) - 2 * c0 + at(rhoS, x - 1, y, z);
      const yy = at(rhoS, x, y + 1, z) - 2 * c0 + at(rhoS, x, y - 1, z);
      const zz = at(rhoS, x, y, z + 1) - 2 * c0 + at(rhoS, x, y, z - 1);
      const xy = (at(rhoS, x + 1, y + 1, z) - at(rhoS, x + 1, y - 1, z)
        - at(rhoS, x - 1, y + 1, z) + at(rhoS, x - 1, y - 1, z)) / 4;
      const xz = (at(rhoS, x + 1, y, z + 1) - at(rhoS, x + 1, y, z - 1)
        - at(rhoS, x - 1, y, z + 1) + at(rhoS, x - 1, y, z - 1)) / 4;
      const yz = (at(rhoS, x, y + 1, z + 1) - at(rhoS, x, y + 1, z - 1)
        - at(rhoS, x, y - 1, z + 1) + at(rhoS, x, y - 1, z - 1)) / 4;
      const num = xx * (gy * gy + gz * gz) + yy * (gx * gx + gz * gz) + zz * (gx * gx + gy * gy)
        - 2 * (gx * gy * xy + gx * gz * xz + gy * gz * yz);
      // Stored as div = 2 * mean curvature with the sign
      // that reads positive on a convex density blob
      // (verified against the synthetic suite).
      div[ci] = -num / (gm * gm * gm);
    }
    for (let i = 0; i < count; i++) {
      const x = particleData[i * 4];
      const y = particleData[i * 4 + 1];
      const z = particleData[i * 4 + 2];
      const [cx, cy, cz] = cellOf(x, y, z);
      neigh.length = 0;
      let mx = 0;
      let my = 0;
      let mz = 0;
      for (let dz = -H; dz <= H; dz++) {
        for (let dy = -H; dy <= H; dy++) {
          for (let dx = -H; dx <= H; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            const nz = cz + dz;
            if (nx < 0 || ny < 0 || nz < 0 || nx >= gridDim || ny >= gridDim || nz >= gridDim) continue;
            const cell = (nz * gridDim + ny) * gridDim + nx;
            const start = cells[cell * 2];
            const cnt = cells[cell * 2 + 1];
            for (let k = 0; k < cnt; k++) {
              const j = entries[start + k];
              if (j === i || stamp[j] === i) continue;
              // Membership is by the neighbour's CENTRE
              // cell: the grid also registers a particle in
              // the cells its sphere overlaps, and those
              // registrations must not count here (they
              // would inflate the outer block more than
              // the inner one and tilt the ratio).
              const [jx, jy, jz] = cellOf(particleData[j * 4], particleData[j * 4 + 1], particleData[j * 4 + 2]);
              if (Math.abs(jx - cx) > H || Math.abs(jy - cy) > H || Math.abs(jz - cz) > H) continue;
              stamp[j] = i;
              neigh.push(j);
              mx += particleData[j * 4];
              my += particleData[j * 4 + 1];
              mz += particleData[j * 4 + 2];
            }
          }
        }
      }
      const n2 = neigh.length;
      if (n2 === 0) { cavity[i] = 0.5; continue; }

      const ox = x - mx / n2;
      const oy = y - my / n2;
      const oz = z - mz / n2;
      const off = Math.sqrt(ox * ox + oy * oy + oz * oz);
      const w = off / (H * gridCell);
      const gate = clamp01((w - CAVITY_GATE_LO) / (CAVITY_GATE_HI - CAVITY_GATE_LO));
      if (gate <= 0 || off <= 0) { cavity[i] = 0.5; continue; }
      let occ = 0;
      for (const j of neigh) {
        const qx = particleData[j * 4] - x;
        const qy = particleData[j * 4 + 1] - y;
        const qz = particleData[j * 4 + 2] - z;
        const ql = Math.sqrt(qx * qx + qy * qy + qz * qz);
        if (ql <= 0) continue;
        if ((qx * ox + qy * oy + qz * oz) / (ql * off) > 0.25) occ++;
      }
      const occFrac = occ / n2;
      const cellI = (cz * gridDim + cy) * gridDim + cx;
      const gateG = clamp01((gRel[cellI] - 0.10) / 0.15);
      // Saturation gate: interior cells sit at the bulk
      // density (rhoS near rhoMax) and must stay neutral
      // even when jitter noise gives them a gradient;
      // surface cells sit near half the bulk.
      const gateS = rhoMax > 0 ? clamp01((0.85 * rhoMax - rhoS[cellI]) / (0.30 * rhoMax)) : 0;
      const hCell = div[cellI] / 2;
      cavity[i] = clamp01(0.5 + gate * gateS * (gateG * -CAVITY_K_CURVATURE * hCell + CAVITY_K_OCCUPANCY * occFrac));
    }
  }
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
      cavity: cavity[i],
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
    return l.mask.kind === 'height' || l.mask.kind === 'density' || l.mask.kind === 'smart-height'
      || l.mask.kind === 'smart-cavity';
  });
  if (!anyEvaluated || grid.count === 0) return null;
  // Unit 4: the first smart-cavity mask's ref (when it
  // carries one) fixes the outer block for the field
  // build; several cavity masks with different refs share
  // the field built at the first one's scale.
  let cavityHalf = 2;
  for (const l of layers) {
    if (l.mask?.kind === 'smart-cavity') {
      if (typeof l.mask.ref === 'number' && l.mask.ref > 0) {
        cavityHalf = Math.max(1, Math.min(4, Math.round(2 * l.mask.ref)));
      }
      break;
    }
  }
  const fields = particleMaskFields(grid, cavityHalf);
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
