/**
 * Guide-interpolated fibers (fiber bundle, guide
 * generation): a second generation path beside the
 * parametric morph fibers (lib/morphFiber.ts), selected
 * by gpgpuMorphFiberSource. The generation is a pure,
 * deterministic function evaluated ONCE per config
 * state (the overlay's memo) — a static generation, not
 * a per-frame dynamic re-evaluation.
 *
 * Guides are the curve assets (lib/gpgpuCurveAssets.ts):
 * every curve in the asset is one guide, sampled to a
 * polyline and scaled from path space into the root
 * cloud's world space by the cloud radius (the path
 * consumers' convention). Each picked root (the same
 * seeded Fisher–Yates picks as the parametric path, so
 * a strand count + seed picks the same roots in both
 * modes) inherits the SHAPE of the guides near its
 * position: the strand's offset at parameter t is the
 * distance-weighted average of the guides' own offsets
 * from their roots, rescaled so the strand's length is
 * the fiber length key. Guides outside the influence
 * radius do not contribute; when none are in radius
 * (or the radius is 0), the single nearest guide is
 * used. With no guides at all the result is empty.
 *
 * The output shape is MorphFiberResult (segment-pair
 * positions + the same root→tip brightness fade), so
 * the overlay consumes either generator identically.
 * Display only — nothing feeds back into the
 * simulation, exactly like the parametric path.
 */

import { mulberry32 } from './lSystem';
import { clampMorphFiberCount, clampMorphFiberLength, type MorphFiberResult } from './morphFiber';

export interface GuideCurve {
  /** The guide's first point (world space). */
  root: [number, number, number];
  /** Polyline points (world space), root first. */
  points: Float32Array;
  /** Total arc length of the polyline. */
  length: number;
}

/** Scale path-space polylines into world-space guides. */
export function prepareGuideCurves(
  paths: readonly { points: readonly { x: number; y: number; z: number }[] }[],
  scale: number,
): GuideCurve[] {
  const out: GuideCurve[] = [];
  for (const path of paths) {
    if (path.points.length < 2) continue;
    const points = new Float32Array(path.points.length * 3);
    let length = 0;
    for (let i = 0; i < path.points.length; i += 1) {
      points[i * 3] = path.points[i].x * scale;
      points[i * 3 + 1] = path.points[i].y * scale;
      points[i * 3 + 2] = path.points[i].z * scale;
      if (i > 0) {
        length += Math.hypot(
          points[i * 3] - points[(i - 1) * 3],
          points[i * 3 + 1] - points[(i - 1) * 3 + 1],
          points[i * 3 + 2] - points[(i - 1) * 3 + 2],
        );
      }
    }
    if (length < 1e-9) continue;
    out.push({
      root: [points[0], points[1], points[2]],
      points,
      length,
    });
  }
  return out;
}

/** Arc-length resample: (segments+1) offsets from the
 *  guide's root, at uniform arc-length parameters. */
export function resampleGuideOffsets(guide: GuideCurve, segments: number): Float32Array {
  const out = new Float32Array((segments + 1) * 3);
  const pts = guide.points;
  const count = pts.length / 3;
  // Cumulative arc lengths.
  const cum = new Float32Array(count);
  for (let i = 1; i < count; i += 1) {
    cum[i] = cum[i - 1] + Math.hypot(
      pts[i * 3] - pts[(i - 1) * 3],
      pts[i * 3 + 1] - pts[(i - 1) * 3 + 1],
      pts[i * 3 + 2] - pts[(i - 1) * 3 + 2],
    );
  }
  const total = cum[count - 1] || 1;
  let seg = 1;
  for (let k = 0; k <= segments; k += 1) {
    const target = (k / segments) * total;
    while (seg < count - 1 && cum[seg] < target) seg += 1;
    const segLen = cum[seg] - cum[seg - 1] || 1;
    const f = Math.min(1, Math.max(0, (target - cum[seg - 1]) / segLen));
    const a = (seg - 1) * 3;
    const b = seg * 3;
    out[k * 3] = pts[a] + (pts[b] - pts[a]) * f - guide.root[0];
    out[k * 3 + 1] = pts[a + 1] + (pts[b + 1] - pts[a + 1]) * f - guide.root[1];
    out[k * 3 + 2] = pts[a + 2] + (pts[b + 2] - pts[a + 2]) * f - guide.root[2];
  }
  return out;
}

export interface GuideFiberOptions {
  count: number;
  /** Strand length in world units (the fiber length key). */
  length: number;
  seed: number;
  /** Influence radius in world units; 0 = nearest only. */
  radius: number;
  segments?: number;
}

export function buildGuideFiberStrands(
  points: ArrayLike<number>,
  pointCount: number,
  guides: readonly GuideCurve[],
  options: GuideFiberOptions,
): MorphFiberResult {
  const empty: MorphFiberResult = {
    positions: new Float32Array(0), colors: new Float32Array(0), strandCount: 0, segmentCount: 0,
  };
  const n = Math.max(0, Math.floor(pointCount));
  const segsPerStrand = Math.max(1, Math.min(8, Math.floor(options.segments ?? 4)));
  const want = Math.min(clampMorphFiberCount(options.count), n);
  if (n === 0 || want === 0 || guides.length === 0) return empty;
  const length = clampMorphFiberLength(options.length);
  const radius = Math.max(0, options.radius);

  // Resample every guide once, with its length for the
  // strand-length rescale.
  const guideOffsets = guides.map((g) => resampleGuideOffsets(g, segsPerStrand));

  // Root picks: the parametric path's exact discipline
  // (same seed mix + partial Fisher–Yates), so both
  // modes pick the same roots for a count + seed.
  const rng = mulberry32((Math.round(options.seed) * 2654435761) ^ 0x27d4eb2f);
  const idx = new Int32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  const roots = new Int32Array(want);
  for (let i = 0; i < want; i++) {
    const j = i + Math.floor(rng() * (n - i));
    const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp;
    roots[i] = idx[i];
  }

  const positions = new Float32Array(want * segsPerStrand * 6);
  const colors = new Float32Array(want * segsPerStrand * 6);
  let v = 0;
  for (let s = 0; s < want; s++) {
    const p = roots[s] * 3;
    const px = points[p] ?? 0;
    const py = points[p + 1] ?? 0;
    const pz = points[p + 2] ?? 0;
    // Guide weights for this root.
    let nearest = 0;
    let nearestDist = Infinity;
    const weights = new Float32Array(guides.length);
    let weightSum = 0;
    for (let gi = 0; gi < guides.length; gi += 1) {
      const g = guides[gi];
      const d = Math.hypot(px - g.root[0], py - g.root[1], pz - g.root[2]);
      if (d < nearestDist) { nearestDist = d; nearest = gi; }
      if (radius > 0 && d < radius) {
        const w = 1 - d / radius;
        weights[gi] = w;
        weightSum += w;
      }
    }
    if (weightSum <= 0) {
      weights[nearest] = 1;
      weightSum = 1;
    }
    // Blended offsets, rescaled so the strand's arc
    // length equals the length key: first blend at the
    // guides' own scale, then measure and rescale.
    const blended = new Float32Array((segsPerStrand + 1) * 3);
    for (let gi = 0; gi < guides.length; gi += 1) {
      if (weights[gi] <= 0) continue;
      const w = weights[gi] / weightSum;
      const offsets = guideOffsets[gi];
      for (let k = 0; k <= segsPerStrand; k += 1) {
        blended[k * 3] += offsets[k * 3] * w;
        blended[k * 3 + 1] += offsets[k * 3 + 1] * w;
        blended[k * 3 + 2] += offsets[k * 3 + 2] * w;
      }
    }
    let blendedLen = 0;
    for (let k = 1; k <= segsPerStrand; k += 1) {
      blendedLen += Math.hypot(
        blended[k * 3] - blended[(k - 1) * 3],
        blended[k * 3 + 1] - blended[(k - 1) * 3 + 1],
        blended[k * 3 + 2] - blended[(k - 1) * 3 + 2],
      );
    }
    const scale = blendedLen > 1e-9 ? length / blendedLen : 0;
    let prevX = px; let prevY = py; let prevZ = pz;
    for (let k = 1; k <= segsPerStrand; k++) {
      const qx = px + blended[k * 3] * scale;
      const qy = py + blended[k * 3 + 1] * scale;
      const qz = pz + blended[k * 3 + 2] * scale;
      const b0 = 0.8 - 0.5 * ((k - 1) / segsPerStrand);
      const b1 = 0.8 - 0.5 * (k / segsPerStrand);
      positions[v * 6] = prevX; positions[v * 6 + 1] = prevY; positions[v * 6 + 2] = prevZ;
      positions[v * 6 + 3] = qx; positions[v * 6 + 4] = qy; positions[v * 6 + 5] = qz;
      colors[v * 6] = b0; colors[v * 6 + 1] = b0; colors[v * 6 + 2] = b0;
      colors[v * 6 + 3] = b1; colors[v * 6 + 4] = b1; colors[v * 6 + 5] = b1;
      v += 1;
      prevX = qx; prevY = qy; prevZ = qz;
    }
  }
  return { positions, colors, strandCount: want, segmentCount: want * segsPerStrand };
}
