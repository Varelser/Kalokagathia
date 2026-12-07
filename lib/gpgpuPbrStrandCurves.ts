// lib/gpgpuPbrStrandCurves.ts
// (24) curve supply bridge, form 甲: at scene build time the
// strand bundle's current particle positions (the same CPU-side
// state the strand drawing consumes, gpgpuStrandXpbd.ts) are
// converted into curve segments for the PT renderer's BVH:
// consecutive particle pairs per strand become capsule segments
// carrying the strand index. The geometry is therefore identical
// to the drawn strands by construction; no GPU readback and no
// CPU regeneration twin is involved.

import type { StrandBundleState } from './gpgpuStrandXpbd';
import { buildCurveBlas, type CurveSegment, type PackedCurveBlas } from './gpgpuPbrBvh';

/** Convert a strand bundle snapshot into curve segments.
 *  `radius` is the strand radius resolved by the caller from the
 *  existing strand configuration (no new key is introduced). */
export function strandBundleToSegments(state: StrandBundleState, radius: number): CurveSegment[] {
  const { positions, strandStart, params } = state;
  const per = params.particlesPerStrand;
  const segments: CurveSegment[] = [];
  for (let s = 0; s < strandStart.length; s++) {
    const start = strandStart[s];
    for (let k = 0; k < per - 1; k++) {
      const i0 = (start + k) * 3;
      const i1 = (start + k + 1) * 3;
      segments.push({
        p0: [positions[i0], positions[i0 + 1], positions[i0 + 2]],
        p1: [positions[i1], positions[i1 + 1], positions[i1 + 2]],
        radius,
        strandId: s,
      });
    }
  }
  return segments;
}

/** Build the packed curve BLAS for a strand bundle snapshot. */
export function buildStrandCurveData(state: StrandBundleState, radius: number): PackedCurveBlas {
  return buildCurveBlas(strandBundleToSegments(state, radius));
}
