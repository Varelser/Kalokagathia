// ── Fracture pair light (#451) ───────────────────────────────
// The interface materialization (#450) gives every point of a
// fracture division a reading of its primary face: (faceId,
// side, in-plane (u, v), signed distance). The two fragments of
// one face therefore read as the same (u, v) point set seen
// from opposite sides. This module is the reader that turns
// that pair form into light: a branch pattern drawn once on
// the parent face (in the face's own (u, v) plane) carries an
// edge-length shortest-path distance field d from the pattern's
// source, and both sides' points interpolate the same d from
// their parent coordinates alone. A thin brightness wave rides
// the field: a point peaks when the elapsed time t reaches
// d / v, so a streak crossing one fragment's face lights the
// companion fragment's face at the same (u, v) at the same
// moment, however far apart the fragments have moved — current
// world positions never enter the reading (probe
// probe-h2-20261219, stage 1: identical copies of one cut face
// read with arrival difference 0 and matching branch order
// after one side was rigidly moved).
//
// Shape of the construction (fixed by this implementation,
// within the registration's design):
// - A pattern is a graph of segments in one face's (u, v)
//   plane, rooted at a source that must be a segment endpoint.
//   Node distances are the edge-length shortest paths from the
//   source (Dijkstra over the segment graph, edge weight =
//   segment length) — the registration's "辺長最短距離場".
//   The distance at an interior point of a segment is the
//   shorter of the two along-segment arrivals, so the field is
//   defined on the whole graph, not only at nodes.
// - A reading point's d is the field value at its projection
//   (the closest point of the graph to its (u, v)); its streak
//   distance is the (u, v) distance to that projection, and the
//   brightness falls off across the streak half width, so the
//   light stays a thin streak along the branches instead of
//   washing the whole face. Points whose primary face is not
//   the pattern's face read nothing (NaN field, brightness 0):
//   an unrelated face can never be lit by this face's pattern.
// - The wave is a triangular pulse in (d - v t) with the
//   configured half width; the peak time of a point is exactly
//   d / v. Branch passage order is therefore the order of the
//   branches' field values, fixed by the pattern's geometry.
// - Opt-in: the builder returns null unless the caller passes
//   enabled: true (既定は無効). While disabled nothing is
//   built and the existing paths run untouched. No registry
//   key is added: like the interface data itself, this is a
//   derived artifact of the bake, not a user-facing toggle.
// - The physical state is read-only here: the builder reads
//   the interface data and never writes to it, no mass is
//   transported, and the pair state lives in its own arrays,
//   indexed by the same point order as the interface data (so
//   event id, face id, (u, v) and side are carried by the
//   interface data and d is added here).
//
// Scope (registration §2, as it lands on this form): the
// parent-face mapping the readings rest on is exact for
// subdivisions that stay on the face — d is a function of
// (u, v) and the pattern only, so refining the reading set on
// the plane cannot change a shared (u, v)'s d. Reading claims
// require coverage 1.000: a branch sample with no reading on
// one side reads nothing there (NaN), never a fabricated
// value, so insufficient density (cf. #450 §6: the sparse
// corner of few points and many cells thins the per-face
// readings) shows up as absence, not as a false reading.
// Subdivisions whose points leave the plane are out of scope:
// they would need nearest-point re-correspondence, which is
// the control version this design is measured against, not
// the mechanism. Pure and deterministic: the same interface
// data + pattern + options always produce byte-identical
// output.

import type { FractureInterfaceData } from './fractureInterface';

/** A branch pattern drawn on one face of an interface data set. */
export interface FracturePairBranchPattern {
  /** Face of the interface data this pattern belongs to. */
  faceId: number;
  /** Wave source in the face's (u, v) plane; must be a segment endpoint. */
  sourceUv: readonly [number, number];
  /** Segments of the branch graph, as (u, v) endpoint pairs. */
  segments: ReadonlyArray<
    readonly [readonly [number, number], readonly [number, number]]
  >;
}

export interface FracturePairLightOptions {
  /**
   * Opt-in flag. The builder returns null unless this is
   * exactly true (既定は無効 — while disabled, nothing is
   * built and the existing paths run untouched).
   */
  enabled?: boolean;
  /** Wave speed v, in (u, v) units per second. Must be > 0. */
  speed: number;
  /** Half width of the brightness wave, in (u, v) units. Must be > 0. */
  waveHalfWidth: number;
  /** Half width of the streak across the branches, in (u, v) units. Must be > 0. */
  streakHalfWidth: number;
}

export interface FracturePairLightData {
  /** Fracture event id, carried over from the interface data. */
  eventId: string;
  /** Face this pattern was built for. */
  faceId: number;
  /** Wave speed v the field is read with. */
  speed: number;
  /** Wave half width the brightness is read with. */
  waveHalfWidth: number;
  /** Streak half width the brightness falls off across. */
  streakHalfWidth: number;
  /** Pattern graph nodes, in first-appearance order. */
  nodeCount: number;
  /** Per node: (u, v). 2 per node. */
  nodeCoords: Float32Array;
  /** Per node: edge-length shortest distance from the source. */
  nodeDistance: Float32Array;
  /** Pattern graph segments. */
  segmentCount: number;
  /** Per segment: the two node indices. 2 per segment. */
  segmentNodes: Int32Array;
  /** Points of the interface data (same order). */
  pointCount: number;
  /**
   * Per point: the field value d at the point's projection on
   * the pattern graph; NaN when the point's primary face is
   * not the pattern's face (the point does not read this
   * pattern).
   */
  pointWaveDistance: Float32Array;
  /**
   * Per point: (u, v) distance from the point to its
   * projection on the pattern graph; NaN under the same
   * condition as pointWaveDistance.
   */
  pointStreakDistance: Float32Array;
}

function isFinitePair(p: readonly [number, number]): boolean {
  return Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

/**
 * Builds the pair-light state for one face's branch pattern
 * over already-materialized interface data. Returns null when
 * the light is not enabled, when the options or the pattern
 * are malformed (non-finite values, a source that is not a
 * segment endpoint, a zero-length segment, a segment graph
 * that does not reach every node from the source), or when
 * the face does not exist in the interface data. The
 * interface data is only read, never written.
 */
export function buildFracturePairLightData(
  interfaceData: FractureInterfaceData | null,
  pattern: FracturePairBranchPattern | null,
  options: FracturePairLightOptions | null,
): FracturePairLightData | null {
  if (!options || options.enabled !== true) return null;
  const speed = options.speed;
  const waveHalfWidth = options.waveHalfWidth;
  const streakHalfWidth = options.streakHalfWidth;
  if (!Number.isFinite(speed) || !(speed > 0)) return null;
  if (!Number.isFinite(waveHalfWidth) || !(waveHalfWidth > 0)) return null;
  if (!Number.isFinite(streakHalfWidth) || !(streakHalfWidth > 0)) return null;
  if (!interfaceData || !pattern) return null;
  const faceId = pattern.faceId;
  if (!Number.isInteger(faceId) || faceId < 0 || faceId >= interfaceData.faceCount) {
    return null;
  }
  if (!isFinitePair(pattern.sourceUv)) return null;
  const segments = pattern.segments;
  if (!segments || segments.length === 0) return null;

  // Node set: unique segment endpoints in first-appearance
  // order, keyed by their exact coordinate text so identical
  // endpoints share one node.
  const nodeIndex = new Map<string, number>();
  const nodeCoords: number[] = [];
  const nodeOf = (p: readonly [number, number]): number => {
    const key = `${p[0]}|${p[1]}`;
    let idx = nodeIndex.get(key);
    if (idx === undefined) {
      idx = nodeCoords.length / 2;
      nodeIndex.set(key, idx);
      nodeCoords.push(p[0], p[1]);
    }
    return idx;
  };
  const segmentNodes: number[] = [];
  const segmentLengths: number[] = [];
  for (const seg of segments) {
    if (!seg || !isFinitePair(seg[0]) || !isFinitePair(seg[1])) return null;
    const du = seg[1][0] - seg[0][0];
    const dv = seg[1][1] - seg[0][1];
    const len = Math.sqrt(du * du + dv * dv);
    if (!(len > 0) || !Number.isFinite(len)) return null;
    segmentNodes.push(nodeOf(seg[0]), nodeOf(seg[1]));
    segmentLengths.push(len);
  }
  const nodeCount = nodeCoords.length / 2;
  const sourceKey = `${pattern.sourceUv[0]}|${pattern.sourceUv[1]}`;
  const source = nodeIndex.get(sourceKey);
  if (source === undefined) return null;

  // Edge-length shortest paths from the source (Dijkstra over
  // the segment graph; edge weight = segment length). The
  // scan order is fixed (lowest node index first, strict <),
  // so the field is deterministic.
  const adjacency: Array<Array<{ to: number; len: number }>> = Array.from(
    { length: nodeCount },
    () => [],
  );
  for (let s = 0; s < segmentLengths.length; s++) {
    const a = segmentNodes[s * 2];
    const b = segmentNodes[s * 2 + 1];
    adjacency[a].push({ to: b, len: segmentLengths[s] });
    adjacency[b].push({ to: a, len: segmentLengths[s] });
  }
  const nodeDistance = new Float64Array(nodeCount).fill(Infinity);
  nodeDistance[source] = 0;
  const settled = new Uint8Array(nodeCount);
  for (let step = 0; step < nodeCount; step++) {
    let cur = -1;
    let best = Infinity;
    for (let i = 0; i < nodeCount; i++) {
      if (!settled[i] && nodeDistance[i] < best) {
        best = nodeDistance[i];
        cur = i;
      }
    }
    if (cur < 0) break;
    settled[cur] = 1;
    for (const edge of adjacency[cur]) {
      const cand = nodeDistance[cur] + edge.len;
      if (cand < nodeDistance[edge.to]) nodeDistance[edge.to] = cand;
    }
  }
  for (let i = 0; i < nodeCount; i++) {
    if (!Number.isFinite(nodeDistance[i])) return null;
  }

  // Reading pass. A point reads the pattern only when its
  // primary face is the pattern's face; its d is the field
  // value at the closest point of the graph to its (u, v),
  // where the field along a segment is the shorter of the two
  // along-segment arrivals from its endpoints. Ties between
  // segments resolve to the smaller streak distance, then the
  // smaller field value, then the lower segment index.
  const pointCount = interfaceData.pointFace.length;
  const pointWaveDistance = new Float32Array(pointCount).fill(NaN);
  const pointStreakDistance = new Float32Array(pointCount).fill(NaN);
  for (let i = 0; i < pointCount; i++) {
    if (interfaceData.pointFace[i] !== faceId) continue;
    const pu = interfaceData.pointFaceCoords[i * 2];
    const pv = interfaceData.pointFaceCoords[i * 2 + 1];
    let bestDist = Infinity;
    let bestD = Infinity;
    for (let s = 0; s < segmentLengths.length; s++) {
      const a = segmentNodes[s * 2];
      const b = segmentNodes[s * 2 + 1];
      const au = nodeCoords[a * 2];
      const av = nodeCoords[a * 2 + 1];
      const eu = nodeCoords[b * 2] - au;
      const ev = nodeCoords[b * 2 + 1] - av;
      const len = segmentLengths[s];
      let t = ((pu - au) * eu + (pv - av) * ev) / (len * len);
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const qu = au + t * eu;
      const qv = av + t * ev;
      const du = pu - qu;
      const dv = pv - qv;
      const dist = Math.sqrt(du * du + dv * dv);
      const dAlong = Math.min(
        nodeDistance[a] + t * len,
        nodeDistance[b] + (1 - t) * len,
      );
      if (dist < bestDist || (dist === bestDist && dAlong < bestD)) {
        bestDist = dist;
        bestD = dAlong;
      }
    }
    pointWaveDistance[i] = bestD;
    pointStreakDistance[i] = bestDist;
  }

  return {
    eventId: interfaceData.eventId,
    faceId,
    speed,
    waveHalfWidth,
    streakHalfWidth,
    nodeCount,
    nodeCoords: Float32Array.from(nodeCoords),
    nodeDistance: Float32Array.from(nodeDistance),
    segmentCount: segmentLengths.length,
    segmentNodes: Int32Array.from(segmentNodes),
    pointCount,
    pointWaveDistance,
    pointStreakDistance,
  };
}

/**
 * The time at which the wave peaks at a point: d / v. NaN
 * when the point does not read the pattern (or the index is
 * out of range).
 */
export function fracturePairLightArrivalTime(
  data: FracturePairLightData | null,
  pointIndex: number,
): number {
  if (!data || !Number.isInteger(pointIndex)) return NaN;
  if (pointIndex < 0 || pointIndex >= data.pointCount) return NaN;
  const d = data.pointWaveDistance[pointIndex];
  if (!Number.isFinite(d)) return NaN;
  return d / data.speed;
}

/**
 * Brightness of the pair light at a point at elapsed time t:
 * a triangular wave in (d - v t), scaled by the falloff
 * across the streak. 0 when the point does not read the
 * pattern, when the wave has not reached it or has passed,
 * or when it stands outside the streak.
 */
export function fracturePairLightBrightness(
  data: FracturePairLightData | null,
  pointIndex: number,
  timeSeconds: number,
): number {
  if (!data || !Number.isInteger(pointIndex)) return 0;
  if (pointIndex < 0 || pointIndex >= data.pointCount) return 0;
  if (!Number.isFinite(timeSeconds)) return 0;
  const d = data.pointWaveDistance[pointIndex];
  if (!Number.isFinite(d)) return 0;
  const wave = 1 - Math.abs(d - data.speed * timeSeconds) / data.waveHalfWidth;
  if (wave <= 0) return 0;
  const amp = 1 - data.pointStreakDistance[pointIndex] / data.streakHalfWidth;
  if (amp <= 0) return 0;
  return wave * amp;
}
