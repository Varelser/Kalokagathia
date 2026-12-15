// ruleScatter.ts — Layered rule-based scatter placement (isolated unit ANGELO-SCATTER).
//
// Clean-room implementation from the IDEA of rule-based scattering
// (slope / height / mask / distance rules applied in layers).
// No code from Angelo or Blender was read for, or copied into,
// this module; the rules are the generic vocabulary of scatter
// tools, implemented here from scratch in this project's style.
//
// What this adds over the product tree's existing pieces (survey
// in SURVEY.md next to this file):
//   - the Phase AI terrain scatter grammar (lib/gpgpuMorphTargets.ts)
//     filters the morph bake's own grid cells by density, a
//     normalised height band and a normalised slope cap — it has
//     no spatial mask, no minimum-distance thinning, no layers,
//     and no existence outside that bake;
//   - lib/gpgpuPlacement.ts places grid / ring / path / sphere
//     point sets — it has no terrain surface and no rules;
//   - lib/terrainHeightfield.ts publishes height + normal
//     sampling, but only while the erosion grammar is active.
// This module is the missing standalone piece: given ANY surface
// sampler (a height grid or an analytic height function), it
// generates placements by RULES — slope-angle range, world
// height range, a mask function, and a Poisson-disc-style
// minimum distance — applied LAYER BY LAYER, and returns plain
// instance data (position / normal / scale / Y rotation /
// layer id). It is a pure function of (surface, layers, seed):
// the same inputs always produce byte-identical outputs.
//
// Determinism discipline: no Math.random, no Date, no iteration
// over unordered structures that could affect output order.
// All stochastic values come from the seeded stream below,
// consumed in a fixed order (per layer: candidate x, candidate
// z, mask draw, then on acceptance the scale draw — only when
// the layer's scale range is non-degenerate — and the rotation
// draw, which is always consumed on acceptance).
//
// No external dependencies. Erasable TypeScript syntax only, so
// the file also runs under node's type stripping for tests.

// ---------------------------------------------------------------------------
// Seeded stream
// ---------------------------------------------------------------------------

/**
 * A small seeded PRNG stream (mulberry family): given the same
 * seed it yields the same sequence of [0, 1) values on every
 * platform, because it uses only 32-bit integer arithmetic
 * (Math.imul / >>>), which ECMAScript defines exactly.
 */
export function scatterSeedStream(seed: number): () => number {
  let a = (Number.isFinite(seed) ? Math.floor(seed) : 0) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mix a base seed with a layer index so layers never share a stream. */
export function scatterLayerSeed(seed: number, layerIndex: number): number {
  const s = (Number.isFinite(seed) ? Math.floor(seed) : 0) >>> 0;
  const l = (Number.isFinite(layerIndex) ? Math.floor(layerIndex) : 0) >>> 0;
  return (s ^ Math.imul(l + 1, 0x9e3779b9)) >>> 0;
}

// ---------------------------------------------------------------------------
// Surfaces
// ---------------------------------------------------------------------------

/** A sampleable surface over the XZ plane. */
export interface ScatterSurface {
  /** World height at (x, z). */
  heightAt(x: number, z: number): number;
  /** Unit surface normal at (x, z), as [nx, ny, nz] with ny >= 0 for heightfields. */
  normalAt(x: number, z: number): [number, number, number];
}

function clampNum(v: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
}

function normalFromGradient(gx: number, gz: number): [number, number, number] {
  const inv = 1 / Math.hypot(gx, 1, gz);
  return [-gx * inv, inv, -gz * inv];
}

/**
 * A surface from a square height grid: `size` x `size` samples,
 * row-major, row 0 at z = -extent, column along +X, covering
 * [-extent, +extent]^2 — the same layout convention as the
 * product tree's published terrain heightfield. Heights are
 * bilinearly interpolated; outside the domain the edge clamps.
 * Normals come from central differences of the sampled height.
 */
export function gridScatterSurface(
  heights: ArrayLike<number>,
  size: number,
  extent: number,
): ScatterSurface {
  const n = Math.max(2, Math.floor(size));
  const ext = Number.isFinite(extent) && extent > 0 ? extent : 1;
  const step = (2 * ext) / (n - 1);
  const at = (col: number, row: number): number => {
    const c = Math.max(0, Math.min(n - 1, col));
    const r = Math.max(0, Math.min(n - 1, row));
    const v = heights[r * n + c];
    return Number.isFinite(v) ? v : 0;
  };
  const heightAt = (x: number, z: number): number => {
    const fx = Math.max(0, Math.min(n - 1, (x + ext) / step));
    const fz = Math.max(0, Math.min(n - 1, (z + ext) / step));
    const c0 = Math.floor(fx);
    const r0 = Math.floor(fz);
    const tx = fx - c0;
    const tz = fz - r0;
    const top = at(c0, r0) * (1 - tx) + at(c0 + 1, r0) * tx;
    const bottom = at(c0, r0 + 1) * (1 - tx) + at(c0 + 1, r0 + 1) * tx;
    return top * (1 - tz) + bottom * tz;
  };
  const normalAt = (x: number, z: number): [number, number, number] => {
    const gx = (heightAt(x + step, z) - heightAt(x - step, z)) / (2 * step);
    const gz = (heightAt(x, z + step) - heightAt(x, z - step)) / (2 * step);
    return normalFromGradient(gx, gz);
  };
  return { heightAt, normalAt };
}

/**
 * A surface from an analytic height function h(x, z) — the form
 * tests and procedural terrains use. Normals come from central
 * differences with step `eps` (default 1e-3, in world units).
 */
export function analyticScatterSurface(
  heightAt: (x: number, z: number) => number,
  eps = 1e-3,
): ScatterSurface {
  const e = Number.isFinite(eps) && eps > 0 ? eps : 1e-3;
  const normalAt = (x: number, z: number): [number, number, number] => {
    const gx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
    const gz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
    return normalFromGradient(gx, gz);
  };
  return { heightAt, normalAt };
}

/**
 * A mask function from a square grid of 0..1 values (same layout
 * as gridScatterSurface), bilinearly sampled — the painted-mask
 * form of the mask rule. Values clamp to [0, 1].
 */
export function gridScatterMask(
  values: ArrayLike<number>,
  size: number,
  extent: number,
): (x: number, z: number) => number {
  const grid = gridScatterSurface(values, size, extent);
  return (x, z) => clampNum(grid.heightAt(x, z), 0, 1, 0);
}

// ---------------------------------------------------------------------------
// Layer specification
// ---------------------------------------------------------------------------

/** A mask: returns an acceptance weight in [0, 1] for a candidate. */
export type ScatterMaskFn = (x: number, z: number, height: number) => number;

export interface ScatterLayerSpec {
  /** Target number of accepted placements in this layer. */
  count: number;
  /** Slope range in degrees from vertical (0 = flat ground).
   *  Defaults: min 0, max 90 (no restriction). Hard bounds. */
  slopeMinDeg?: number;
  slopeMaxDeg?: number;
  /** World height range. Defaults: unbounded. Hard bounds. */
  heightMin?: number;
  heightMax?: number;
  /** Mask function; a candidate is accepted with probability
   *  equal to the mask value (one stream draw). Absent = 1. */
  mask?: ScatterMaskFn | null;
  /** Minimum XZ distance between accepted points (Poisson-disc
   *  style thinning). 0 / absent = no thinning. Applies within
   *  this layer and — unless respectPreviousLayers is false —
   *  against every point accepted by earlier layers. */
  minDistance?: number;
  /** Default true: this layer's minDistance also applies against
   *  earlier layers' points. False thins only within the layer. */
  respectPreviousLayers?: boolean;
  /** Uniform scale range for accepted placements.
   *  Defaults: min = max = 1 (scale draw not consumed). */
  scaleMin?: number;
  scaleMax?: number;
  /** Candidate budget: at most count * maxAttempts candidates
   *  are tried before the layer stops short. Default 20. */
  maxAttempts?: number;
}

export interface ScatterDomain {
  /** Square domain [-extent, +extent]^2 on XZ. */
  extent: number;
}

export interface ScatterResult {
  count: number;
  /** xyz per point, y = surface height. */
  positions: Float32Array;
  /** Unit normals per point. */
  normals: Float32Array;
  scales: Float32Array;
  /** Y rotation per point, radians in [0, 2π). */
  rotations: Float32Array;
  /** Layer index per point. */
  layerIds: Uint16Array;
  /** Accepted count per layer, in layer order. */
  perLayerCounts: number[];
  /** Candidates tried per layer, in layer order. */
  perLayerAttempts: number[];
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

interface ResolvedLayer {
  count: number;
  slopeMinDeg: number;
  slopeMaxDeg: number;
  heightMin: number;
  heightMax: number;
  mask: ScatterMaskFn | null;
  minDistance: number;
  respectPreviousLayers: boolean;
  scaleMin: number;
  scaleMax: number;
  maxAttempts: number;
}

function resolveLayer(spec: ScatterLayerSpec): ResolvedLayer {
  let slopeMinDeg = clampNum(spec.slopeMinDeg ?? 0, 0, 90, 0);
  let slopeMaxDeg = clampNum(spec.slopeMaxDeg ?? 90, 0, 90, 90);
  if (slopeMaxDeg < slopeMinDeg) {
    const t = slopeMinDeg;
    slopeMinDeg = slopeMaxDeg;
    slopeMaxDeg = t;
  }
  let heightMin = Number.isFinite(spec.heightMin) ? (spec.heightMin as number) : -Infinity;
  let heightMax = Number.isFinite(spec.heightMax) ? (spec.heightMax as number) : Infinity;
  if (heightMax < heightMin) {
    const t = heightMin;
    heightMin = heightMax;
    heightMax = t;
  }
  let scaleMin = Number.isFinite(spec.scaleMin) ? Math.max(0, spec.scaleMin as number) : 1;
  let scaleMax = Number.isFinite(spec.scaleMax) ? Math.max(0, spec.scaleMax as number) : 1;
  if (scaleMax < scaleMin) {
    const t = scaleMin;
    scaleMin = scaleMax;
    scaleMax = t;
  }
  return {
    count: Number.isFinite(spec.count) ? Math.max(0, Math.floor(spec.count)) : 0,
    slopeMinDeg,
    slopeMaxDeg,
    heightMin,
    heightMax,
    mask: typeof spec.mask === 'function' ? spec.mask : null,
    minDistance: Number.isFinite(spec.minDistance) ? Math.max(0, spec.minDistance as number) : 0,
    respectPreviousLayers: spec.respectPreviousLayers !== false,
    scaleMin,
    scaleMax,
    maxAttempts: Number.isFinite(spec.maxAttempts)
      ? Math.max(1, Math.floor(spec.maxAttempts as number))
      : 20,
  };
}

/**
 * Slope angle in degrees from vertical, from a normal. The
 * normal is normalised by its length first, so a surface that
 * returns a non-unit normal still gets the geometrically true
 * slope (for a unit normal the length is 1 and the result is
 * unchanged). A zero-length or non-finite normal has no slope:
 * the result is NaN, and scatterOnSurface rejects such
 * candidates instead of storing a broken normal.
 */
export function scatterSlopeDeg(normal: [number, number, number]): number {
  const len = Math.hypot(normal[0], normal[1], normal[2]);
  if (!Number.isFinite(len) || len === 0) return NaN;
  const ny = Math.max(-1, Math.min(1, normal[1] / len));
  return (Math.acos(ny) * 180) / Math.PI;
}

/**
 * Largest |x / cell| for which the spatial-hash cell scan is used.
 * 2^50 keeps ix + 1 exactly representable (the hard limit is 2^53).
 */
const SCATTER_GRID_INDEX_LIMIT = 2 ** 50;

/**
 * Generate layered rule-based placements on a surface.
 *
 * Layers apply in array order; each layer has its own seeded
 * stream (scatterLayerSeed), so editing one layer's spec never
 * shifts another layer's candidate sequence — except through
 * the shared minimum-distance constraint, which is the point of
 * layering. Pure: same (surface behaviour, domain, layers, seed)
 * in, identical arrays out.
 */
export function scatterOnSurface(
  surface: ScatterSurface,
  domain: ScatterDomain,
  layers: readonly ScatterLayerSpec[],
  seed: number,
): ScatterResult {
  const extent = Number.isFinite(domain.extent) && domain.extent > 0 ? domain.extent : 1;
  const positions: number[] = [];
  const normals: number[] = [];
  const scales: number[] = [];
  const rotations: number[] = [];
  const layerIds: number[] = [];
  const perLayerCounts: number[] = [];
  const perLayerAttempts: number[] = [];
  // XZ of every accepted point so far, in acceptance order.
  const acceptedXZ: Array<[number, number]> = [];

  layers.forEach((rawSpec, layerIndex) => {
    const spec = resolveLayer(rawSpec);
    const rand = scatterSeedStream(scatterLayerSeed(seed, layerIndex));
    let accepted = 0;
    let attempts = 0;

    // Spatial hash for the minimum-distance rule, rebuilt per
    // layer with this layer's cell size. Seeded with the earlier
    // layers' points when this layer respects them.
    const d = spec.minDistance;
    const cell = d > 0 ? d : 1;
    const hash = new Map<string, number[]>();
    const cellKey = (cx: number, cz: number): string => cx + ':' + cz;
    const hashInsert = (idx: number, x: number, z: number): void => {
      const k = cellKey(Math.floor(x / cell), Math.floor(z / cell));
      const arr = hash.get(k);
      if (arr) arr.push(idx);
      else hash.set(k, [idx]);
    };
    if (d > 0 && spec.respectPreviousLayers) {
      for (let i = 0; i < acceptedXZ.length; i++) {
        hashInsert(i, acceptedXZ[i][0], acceptedXZ[i][1]);
      }
    }
    // Termination guard (#218). The 3x3 cell scan below steps ix/iz
    // with ++. Once |x / cell| reaches 2^53, ix + 1 === ix in IEEE-754
    // doubles (and Infinity + 1 === Infinity), so "ix <= cx + 1" never
    // becomes false and the loop never ends. The grid is only used
    // when both cell indices are far below that limit (2^50, a margin
    // of 8x); otherwise the cell grid cannot resolve the minimum
    // distance and we compare against every stored point exactly.
    // Below the limit the code path is the original, unchanged.
    const farEnough = (x: number, z: number): boolean => {
      if (d <= 0) return true;
      const rx = x / cell;
      const rz = z / cell;
      const d2 = d * d;
      if (!(Math.abs(rx) < SCATTER_GRID_INDEX_LIMIT && Math.abs(rz) < SCATTER_GRID_INDEX_LIMIT)) {
        // Also true for NaN / +-Infinity ratios (negated comparison).
        for (const arr of hash.values()) {
          for (const idx of arr) {
            const dx = acceptedXZ[idx][0] - x;
            const dz = acceptedXZ[idx][1] - z;
            if (dx * dx + dz * dz < d2) return false;
          }
        }
        return true;
      }
      const cx = Math.floor(rx);
      const cz = Math.floor(rz);
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        for (let iz = cz - 1; iz <= cz + 1; iz++) {
          const arr = hash.get(cellKey(ix, iz));
          if (!arr) continue;
          for (const idx of arr) {
            const dx = acceptedXZ[idx][0] - x;
            const dz = acceptedXZ[idx][1] - z;
            if (dx * dx + dz * dz < d2) return false;
          }
        }
      }
      return true;
    };

    const budget = spec.count * spec.maxAttempts;
    while (accepted < spec.count && attempts < budget) {
      attempts++;
      const x = (rand() * 2 - 1) * extent;
      const z = (rand() * 2 - 1) * extent;
      const h = surface.heightAt(x, z);
      if (!Number.isFinite(h)) continue;
      if (h < spec.heightMin || h > spec.heightMax) continue;
      const n = surface.normalAt(x, z);
      const slope = scatterSlopeDeg(n);
      // A non-finite slope means the surface returned a broken
      // (zero-length / NaN / infinite) normal: reject the
      // candidate so a broken normal can never reach the output.
      if (!Number.isFinite(slope)) continue;
      if (slope < spec.slopeMinDeg || slope > spec.slopeMaxDeg) continue;
      if (spec.mask) {
        const m = clampNum(spec.mask(x, z, h), 0, 1, 0);
        if (rand() >= m) continue;
      }
      if (!farEnough(x, z)) continue;
      // Accepted: scale draw then rotation draw, fixed order.
      const scale =
        spec.scaleMax > spec.scaleMin
          ? spec.scaleMin + rand() * (spec.scaleMax - spec.scaleMin)
          : spec.scaleMin;
      const rotation = rand() * Math.PI * 2;
      const idx = acceptedXZ.length;
      acceptedXZ.push([x, z]);
      if (d > 0) hashInsert(idx, x, z);
      positions.push(x, h, z);
      normals.push(n[0], n[1], n[2]);
      scales.push(scale);
      rotations.push(rotation);
      layerIds.push(layerIndex);
      accepted++;
    }
    perLayerCounts.push(accepted);
    perLayerAttempts.push(attempts);
  });

  return {
    count: layerIds.length,
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    scales: Float32Array.from(scales),
    rotations: Float32Array.from(rotations),
    layerIds: Uint16Array.from(layerIds),
    perLayerCounts,
    perLayerAttempts,
  };
}
