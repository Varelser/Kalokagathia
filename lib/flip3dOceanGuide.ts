import {
  sampleOceanHeight,
  sampleOceanWaterVelocity,
  type OceanSpectrum,
} from './gpgpuOcean';
import { flip3dIndex } from './flip3d';

/**
 * F12 ocean guide field (U4-6 unit 1, guide (A)): the
 * sea surface's water velocity, drawn from the ocean
 * source (lib/gpgpuOcean.ts, source extension), guides
 * the 3D FLIP fluid at the domain's edge — velocity
 * only, no water is added or removed (the volume is
 * fixed; there is no in/out stage).
 *
 * Form (pre-registered before implementation, CC 338):
 *   - Target: the source's water velocity evaluated at
 *     the sea-surface plane (depth 0) for the cell's
 *     column (x, z), converted to grid units
 *     (cells/second: world velocity / cell world size).
 *   - Range: liquid cells (chi >= 0.5) whose centre's
 *     world y lies below the column's sea-surface
 *     height (the source height field sampled at the
 *     column).
 *   - Band: the weight depends on the distance d
 *     (cells) from the nearest side wall (x/z faces):
 *     1 for d <= 2, a cosine fade
 *     0.5 * (1 + cos(pi * (d - 2) / 4)) over 2 < d < 6,
 *     0 for d >= 6.
 *   - Mix: v' = v + w * (u_target - v), applied to the
 *     live grid velocity AFTER the base-velocity record
 *     and BEFORE the pressure projection (the stage-1
 *     confirmation measured this position delivering
 *     0.8833 of the imposed band delta to the particles
 *     through the PIC blend and the pressure response,
 *     against the pre-registered lines >= 0.50 for this
 *     position and <= 0.15 before the record).
 *
 * This module is the numerics' home: the CPU blend
 * below is the twin of the WebGL guide pass
 * (FLIP3D_GUIDE_FRAG in
 * components/gpgpuShaderSimulationFlip3d.ts, stepped
 * by components/gpgpuFlip3dPasses.ts between the base
 * record and the pressure Jacobi). The guide exists
 * only on the WebGL route — the capability foundation
 * declares the ocean unsupported on WebGPU, so a
 * WebGPU request with the ocean standing falls back
 * to WebGL instead of silently losing the guide (and
 * the ocean's other actions).
 */

/** Band cells at full weight (pre-registered). */
export const FLIP3D_OCEAN_GUIDE_BAND_FULL_CELLS = 2;
/** Band fade width in cells (pre-registered): the
 *  weight reaches 0 at FULL + FADE = 6 cells in. */
export const FLIP3D_OCEAN_GUIDE_BAND_FADE_CELLS = 4;

/** The pre-registered band weight for a cell: distance
 *  d (cells) to the nearest side wall (x/z faces)
 *  decides — 1 up to 2 cells, cosine fade over the
 *  next 4, 0 from 6 cells in. */
export function flip3dOceanGuideBandWeight(cellX: number, cellZ: number, n: number): number {
  const d = Math.min(cellX, cellZ, n - 1 - cellX, n - 1 - cellZ);
  if (d <= FLIP3D_OCEAN_GUIDE_BAND_FULL_CELLS) return 1;
  if (d >= FLIP3D_OCEAN_GUIDE_BAND_FULL_CELLS + FLIP3D_OCEAN_GUIDE_BAND_FADE_CELLS) return 0;
  return 0.5 * (1 + Math.cos(Math.PI * (d - FLIP3D_OCEAN_GUIDE_BAND_FULL_CELLS) / FLIP3D_OCEAN_GUIDE_BAND_FADE_CELLS));
}

/** Per-column guide target over the FLIP grid: the
 *  target velocity in cells/second (the source's
 *  water velocity at the surface plane, sampled at
 *  the column's world (x, z) with the patch wrap) and
 *  the column's sea-surface height in world units.
 *  Column index is z * n + x. */
export interface Flip3dOceanGuideTarget {
  n: number;
  halfExtent: number;
  velX: Float32Array;
  velY: Float32Array;
  velZ: Float32Array;
  surfaceY: Float32Array;
}

/** Build the guide target from the source's fields at
 *  one time: the height field and the water velocity
 *  field (both over the ocean patch, world units),
 *  mapped onto the FLIP grid's columns. The FLIP
 *  domain is the cube of half extent `halfExtent`
 *  (world units) centred on the origin; a cell's
 *  centre world position is (index + 0.5 - n/2) *
 *  (2 * halfExtent / n) per axis. */
export function buildFlip3dOceanGuideTarget(args: {
  heights: Float32Array;
  vel: { velX: Float32Array; velY: Float32Array; velZ: Float32Array };
  oceanSize: number;
  oceanExtent: number;
  n: number;
  halfExtent: number;
}): Flip3dOceanGuideTarget {
  const { heights, vel, oceanSize, oceanExtent, n, halfExtent } = args;
  const cellWorld = (2 * halfExtent) / n;
  const velX = new Float32Array(n * n);
  const velY = new Float32Array(n * n);
  const velZ = new Float32Array(n * n);
  const surfaceY = new Float32Array(n * n);
  for (let cz = 0; cz < n; cz++) {
    for (let cx = 0; cx < n; cx++) {
      const wx = (cx + 0.5 - n / 2) * cellWorld;
      const wz = (cz + 0.5 - n / 2) * cellWorld;
      const col = cz * n + cx;
      surfaceY[col] = sampleOceanHeight(heights, oceanSize, oceanExtent, wx, wz);
      const v = sampleOceanWaterVelocity(vel, oceanSize, oceanExtent, wx, wz);
      velX[col] = v.x / cellWorld;
      velY[col] = v.y / cellWorld;
      velZ[col] = v.z / cellWorld;
    }
  }
  return { n, halfExtent, velX, velY, velZ, surfaceY };
}

/** Convenience form: build the target straight from a
 *  spectrum at a time (the scene's supply shape). */
export function buildFlip3dOceanGuideTargetAt(
  spectrum: OceanSpectrum,
  heights: Float32Array,
  vel: { velX: Float32Array; velY: Float32Array; velZ: Float32Array },
  n: number,
  halfExtent: number,
): Flip3dOceanGuideTarget {
  return buildFlip3dOceanGuideTarget({
    heights,
    vel,
    oceanSize: spectrum.params.size,
    oceanExtent: spectrum.params.extent,
    n,
    halfExtent,
  });
}

/** The CPU twin of the guide pass: blend the live grid
 *  velocity toward the target under the band weight.
 *  Reads `gridVel` (cells/second, flip3dIndex order)
 *  and `chi` (occupancy), writes a NEW array — the
 *  input is the step's base and stays untouched, like
 *  the GPU pass writing into the spare buffer. Cells
 *  outside the pre-registered range (air, above the
 *  surface, zero band weight) keep their velocity
 *  verbatim. Velocity only: chi, phi and the particle
 *  set are never touched, so the water volume is
 *  fixed by construction. */
export function applyFlip3dOceanGuide(
  gridVel: Float32Array,
  chi: Float32Array,
  n: number,
  target: Flip3dOceanGuideTarget,
): Float32Array {
  const out = new Float32Array(gridVel);
  const cellWorld = (2 * target.halfExtent) / n;
  for (let cz = 0; cz < n; cz++) {
    for (let cx = 0; cx < n; cx++) {
      const w = flip3dOceanGuideBandWeight(cx, cz, n);
      if (w <= 0) continue;
      const col = cz * n + cx;
      const surfaceY = target.surfaceY[col];
      for (let cy = 0; cy < n; cy++) {
        const c = flip3dIndex(n, cx, cy, cz);
        if (chi[c] < 0.5) continue;
        const worldY = (cy + 0.5 - n / 2) * cellWorld;
        if (!(worldY < surfaceY)) continue;
        out[c * 3] += w * (target.velX[col] - out[c * 3]);
        out[c * 3 + 1] += w * (target.velY[col] - out[c * 3 + 1]);
        out[c * 3 + 2] += w * (target.velZ[col] - out[c * 3 + 2]);
      }
    }
  }
  return out;
}
