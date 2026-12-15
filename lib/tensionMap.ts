/**
 * Tension map (ANGELO-TENSION, isolated clean-room unit).
 *
 * Idea source: the "tension map" concept as found in DCC tools
 * (show where a deforming surface stretches and compresses, live).
 * This file is an original implementation written from the concept
 * alone — no Angelo / Blender code was read or copied. It exists
 * in isolation (kalokagathia-pro/angelo-trio/tension/) and is NOT
 * imported by the product tree; see PLACEMENT.md for the gap
 * analysis and the proposed product placement.
 *
 * What it computes
 * ----------------
 * Given a REFERENCE shape (rest positions) and a CURRENT shape
 * (same vertex order) plus a connection table (edges), the
 * per-edge engineering strain is
 *
 *     strain(e) = (|cur_b - cur_a| - |ref_b - ref_a|) / |ref_b - ref_a|
 *
 * (positive = stretched, negative = compressed, 0 = unchanged).
 * Per-vertex tension is an aggregation of the strains of the
 * edges incident to that vertex. The result is a signed scalar
 * field over the vertices, plus a colour conversion and an
 * AOV-style numeric packing, so the same field can drive a
 * viewport overlay, a material input, or a diagnostic export.
 *
 * Why this is not already in the product tree (checked 2026-12-11):
 *  - lib/vellumMeshTearing.ts computes per-LINK strain, but only
 *    to compare against a tear threshold (sticky alive/dead); it
 *    never aggregates to vertices and has no signed field output.
 *  - lib/conservationDiagnostics.ts reduces the whole particle
 *    set to single totals — the opposite granularity.
 *  - lib/diagnosticPasses.ts is a per-particle AOV registry, but
 *    every pass reads ONE state buffer; tension needs TWO states
 *    (reference + current) and a connection table, so it cannot
 *    be expressed as an existing pass. This module is the CPU
 *    reference for that missing two-state quantity, in the same
 *    pure-module discipline (no app imports, inputs never
 *    written, loud refusal on shape errors).
 *  - lib/vellumMeshTopology.ts already builds exactly the input
 *    this module wants (unique edges with rest lengths), and
 *    lib/xpbdConstraints.ts links work for grid cloth: both can
 *    feed `edges` without changes.
 *
 * Degenerate-input discipline
 * ----------------------------
 *  - A reference edge of length <= epsilon (or with a non-finite
 *    endpoint in either state) is SKIPPED and counted in
 *    `skippedEdges`; it contributes nothing, never NaN.
 *  - A vertex with no valid incident edge gets tension 0 and
 *    `edgeCounts[v] === 0`, so "no data" is distinguishable from
 *    "measured zero" through the count (and through the AOV
 *    validity channel).
 *  - Shape errors that are programmer errors (reference/current
 *    length mismatch, edge index out of range, non-triple
 *    position arrays) throw, following the product's
 *    reported-not-faked discipline. Invalid option values
 *    (unknown aggregation / palette, non-finite epsilon or
 *    kNearest, a missing edges or RGBA buffer) throw the same
 *    way instead of silently falling back to a different mode.
 *  - Duplicate edges count with multiplicity: a strain listed
 *    twice weighs twice in 'mean' (inputs built by
 *    vellumMeshTopology / buildNeighborhoodEdges are already
 *    deduplicated, so this only matters for hand-built tables).
 *  - The field array is Float32 (the proposed product shape).
 *    Strains are accumulated in Float64 and the statistics are
 *    computed from the Float64 values, but a strain whose
 *    magnitude exceeds the Float32 range (~3.4e38) saturates to
 *    +/-Infinity in `tension` itself (and therefore in the AOV
 *    R channel). Real deformation fields are orders of
 *    magnitude below that; it is a documented range limit, not
 *    a silent wrap.
 *
 * Pure module: no imports, no state between calls.
 */

export type TensionAggregation = 'mean' | 'maxAbs';

export interface TensionFieldOptions {
  /** How incident edge strains combine at a vertex.
   *  'mean' (default): arithmetic mean — the overall local
   *  stretch. 'maxAbs': the incident strain with the largest
   *  absolute value, sign preserved — the worst local event. */
  aggregation?: TensionAggregation;
  /** Reference edges at or below this length are degenerate and
   *  skipped. Default 1e-12. */
  epsilon?: number;
}

export interface TensionField {
  /** Signed tension per vertex: > 0 stretched, < 0 compressed. */
  tension: Float32Array;
  /** Number of valid edges that contributed to each vertex. */
  edgeCounts: Uint32Array;
  vertexCount: number;
  /** Edges that produced a strain value. */
  validEdges: number;
  /** Edges skipped as degenerate / non-finite. */
  skippedEdges: number;
  min: number;
  max: number;
  /** Mean of |tension| over vertices that have data. */
  meanAbs: number;
  /** Root mean square of tension over vertices that have data. */
  rms: number;
  /** Vertices with tension > 0 / < 0 (exact zeros count as neither). */
  stretchedVertices: number;
  compressedVertices: number;
  /** Vertices with edgeCounts === 0 (no measurement). */
  unmeasuredVertices: number;
}

function requirePositions(
  name: 'referencePositions' | 'currentPositions',
  buffer: ArrayLike<number> | null | undefined,
): ArrayLike<number> {
  if (!buffer) {
    throw new Error(`tension map needs the ${name} buffer, which was not supplied`);
  }
  if (buffer.length % 3 !== 0) {
    throw new Error(
      `tension map: ${name} length ${buffer.length} is not a multiple of 3 (xyz triples)`,
    );
  }
  return buffer;
}

/**
 * Compute the signed per-vertex tension field.
 *
 * `edges` is a flat pair list [a0, b0, a1, b1, ...] of vertex
 * indices — the shape lib/vellumMeshTopology.ts produces (its
 * links' a/b fields flatten directly) and the shape
 * buildNeighborhoodEdges() below returns for connection-less
 * particle sets.
 */
export function computeTensionField(
  referencePositions: ArrayLike<number>,
  currentPositions: ArrayLike<number>,
  edges: ArrayLike<number>,
  options: TensionFieldOptions = {},
): TensionField {
  const ref = requirePositions('referencePositions', referencePositions);
  const cur = requirePositions('currentPositions', currentPositions);
  if (ref.length !== cur.length) {
    throw new Error(
      `tension map: reference (${ref.length}) and current (${cur.length}) position lengths differ`,
    );
  }
  if (!edges) {
    throw new Error('tension map needs the edges buffer, which was not supplied');
  }
  if (edges.length % 2 !== 0) {
    throw new Error(`tension map: edges length ${edges.length} is not a multiple of 2 (pairs)`);
  }
  const vertexCount = ref.length / 3;
  const aggregation: TensionAggregation = options.aggregation ?? 'mean';
  if (aggregation !== 'mean' && aggregation !== 'maxAbs') {
    throw new Error(
      `tension map: aggregation must be 'mean' or 'maxAbs', got ${String(aggregation)}`,
    );
  }
  const epsilon = options.epsilon ?? 1e-12;
  if (!Number.isFinite(epsilon) || epsilon < 0) {
    throw new Error(`tension map: epsilon must be a finite number >= 0, got ${epsilon}`);
  }

  const sums = new Float64Array(vertexCount);
  const best = new Float64Array(vertexCount); // for 'maxAbs'
  const edgeCounts = new Uint32Array(vertexCount);
  let validEdges = 0;
  let skippedEdges = 0;

  const edgeCount = edges.length / 2;
  for (let e = 0; e < edgeCount; e += 1) {
    const a = edges[e * 2];
    const b = edges[e * 2 + 1];
    if (
      !Number.isInteger(a) ||
      !Number.isInteger(b) ||
      a < 0 ||
      b < 0 ||
      a >= vertexCount ||
      b >= vertexCount
    ) {
      throw new Error(
        `tension map: edge ${e} has out-of-range vertex index (${a}, ${b}) for ${vertexCount} vertices`,
      );
    }
    const rax = ref[a * 3];
    const ray = ref[a * 3 + 1];
    const raz = ref[a * 3 + 2];
    const rbx = ref[b * 3];
    const rby = ref[b * 3 + 1];
    const rbz = ref[b * 3 + 2];
    const cax = cur[a * 3];
    const cay = cur[a * 3 + 1];
    const caz = cur[a * 3 + 2];
    const cbx = cur[b * 3];
    const cby = cur[b * 3 + 1];
    const cbz = cur[b * 3 + 2];
    const refLen = Math.hypot(rbx - rax, rby - ray, rbz - raz);
    const curLen = Math.hypot(cbx - cax, cby - cay, cbz - caz);
    if (!Number.isFinite(refLen) || !Number.isFinite(curLen) || refLen <= epsilon) {
      skippedEdges += 1;
      continue;
    }
    const strain = (curLen - refLen) / refLen;
    validEdges += 1;
    if (aggregation === 'maxAbs') {
      if (edgeCounts[a] === 0 || Math.abs(strain) > Math.abs(best[a])) best[a] = strain;
      if (edgeCounts[b] === 0 || Math.abs(strain) > Math.abs(best[b])) best[b] = strain;
    } else {
      sums[a] += strain;
      sums[b] += strain;
    }
    edgeCounts[a] += 1;
    edgeCounts[b] += 1;
  }

  const tension = new Float32Array(vertexCount);
  let min = 0;
  let max = 0;
  let sumAbs = 0;
  let sumSq = 0;
  let measured = 0;
  let stretchedVertices = 0;
  let compressedVertices = 0;
  for (let v = 0; v < vertexCount; v += 1) {
    if (edgeCounts[v] === 0) continue;
    const t = aggregation === 'maxAbs' ? best[v] : sums[v] / edgeCounts[v];
    tension[v] = t;
    measured += 1;
    if (v === 0 || measured === 1) {
      min = t;
      max = t;
    } else {
      if (t < min) min = t;
      if (t > max) max = t;
    }
    sumAbs += Math.abs(t);
    sumSq += t * t;
    if (t > 0) stretchedVertices += 1;
    else if (t < 0) compressedVertices += 1;
  }

  return {
    tension,
    edgeCounts,
    vertexCount,
    validEdges,
    skippedEdges,
    min: measured > 0 ? min : 0,
    max: measured > 0 ? max : 0,
    meanAbs: measured > 0 ? sumAbs / measured : 0,
    rms: measured > 0 ? Math.sqrt(sumSq / measured) : 0,
    stretchedVertices,
    compressedVertices,
    unmeasuredVertices: vertexCount - measured,
  };
}

// ----------------------------------------------------------------
// Colour conversion
// ----------------------------------------------------------------

export type TensionPalette = 'mono' | 'diverging';

export interface TensionColorOptions {
  /** Palette. 'mono' (default) follows the product's monochrome
   *  identity: compression darkens, stretch brightens, zero is
   *  mid grey. 'diverging' adds hue (blue = compressed, warm
   *  red = stretched) over the same mid-grey zero. */
  palette?: TensionPalette;
  /** The |tension| that maps to the palette's extreme. Values
   *  beyond it clamp. Default 0.5 (a 50% length change). Must
   *  be > 0; a non-positive or non-finite scale falls back to
   *  the default rather than producing NaN colours. */
  scale?: number;
}

function requirePalette(options: TensionColorOptions): TensionPalette {
  const palette: TensionPalette = options.palette ?? 'mono';
  if (palette !== 'mono' && palette !== 'diverging') {
    throw new Error(
      `tension map: palette must be 'mono' or 'diverging', got ${String(palette)}`,
    );
  }
  return palette;
}

const DEFAULT_COLOR_SCALE = 0.5;

function normalizeScale(options: TensionColorOptions): number {
  const s = options.scale ?? DEFAULT_COLOR_SCALE;
  return Number.isFinite(s) && s > 0 ? s : DEFAULT_COLOR_SCALE;
}

/** Map one signed tension value to an [r, g, b] triple in [0, 1]. */
export function tensionToColor(
  tension: number,
  options: TensionColorOptions = {},
): [number, number, number] {
  const scale = normalizeScale(options);
  const palette: TensionPalette = requirePalette(options);
  // A non-finite tension has no colour claim; render it as the
  // zero (mid grey) so a broken input stays visible as "no data"
  // instead of poisoning a texture upload with NaN.
  const t = Number.isFinite(tension) ? Math.max(-1, Math.min(1, tension / scale)) : 0;
  if (palette === 'mono') {
    const lum = 0.5 + 0.5 * t;
    return [lum, lum, lum];
  }
  // diverging: mid grey at 0, toward blue for compression,
  // toward a warm red for stretch; luminance still rises with
  // stretch so the field reads in greyscale print too.
  if (t >= 0) {
    return [0.5 + 0.45 * t, 0.5 - 0.15 * t, 0.5 - 0.3 * t];
  }
  const u = -t;
  return [0.5 - 0.3 * u, 0.5 - 0.05 * u, 0.5 + 0.4 * u];
}

/** Convert a whole field to RGBA float colours (alpha = 1). */
export function tensionFieldToColors(
  field: Pick<TensionField, 'tension'>,
  options: TensionColorOptions = {},
): Float32Array {
  requirePalette(options);
  const n = field.tension.length;
  const out = new Float32Array(n * 4);
  for (let v = 0; v < n; v += 1) {
    const [r, g, b] = tensionToColor(field.tension[v], options);
    out[v * 4] = r;
    out[v * 4 + 1] = g;
    out[v * 4 + 2] = b;
    out[v * 4 + 3] = 1;
  }
  return out;
}

/** Convert a whole field to RGBA bytes (for canvas / texture upload). */
export function tensionFieldToColors8(
  field: Pick<TensionField, 'tension'>,
  options: TensionColorOptions = {},
): Uint8Array {
  const floats = tensionFieldToColors(field, options);
  const out = new Uint8Array(floats.length);
  for (let i = 0; i < floats.length; i += 1) {
    out[i] = Math.round(Math.max(0, Math.min(1, floats[i])) * 255);
  }
  return out;
}

// ----------------------------------------------------------------
// AOV-style numeric output
// ----------------------------------------------------------------

/**
 * Pack the field as an AOV-style RGBA float buffer, in the
 * readback layout the product's diagnostic passes use:
 *   R = signed tension (raw, unnormalised)
 *   G = |tension|
 *   B = validity (1 = measured, 0 = no incident valid edge)
 *   A = 1
 * Keeping the raw value in R means a consumer can re-normalise
 * with any scale without recomputing the field.
 */
export function encodeTensionAov(field: TensionField): Float32Array {
  const n = field.vertexCount;
  const out = new Float32Array(n * 4);
  for (let v = 0; v < n; v += 1) {
    const t = field.tension[v];
    out[v * 4] = t;
    out[v * 4 + 1] = Math.abs(t);
    out[v * 4 + 2] = field.edgeCounts[v] > 0 ? 1 : 0;
    out[v * 4 + 3] = 1;
  }
  return out;
}

// ----------------------------------------------------------------
// Input adapters
// ----------------------------------------------------------------

/**
 * Extract xyz triples from an RGBA-strided buffer (the layout
 * of the product's position readbacks: RGBA = (x, y, z, age)).
 * The A channel is dropped. Use this to feed readback buffers
 * into computeTensionField without copying by hand.
 */
export function extractXyzFromRgba(buffer: ArrayLike<number>): Float32Array {
  if (!buffer) {
    throw new Error('tension map needs the RGBA buffer, which was not supplied');
  }
  if (buffer.length % 4 !== 0) {
    throw new Error(
      `tension map: RGBA buffer length ${buffer.length} is not a multiple of 4`,
    );
  }
  const n = buffer.length / 4;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    out[i * 3] = buffer[i * 4];
    out[i * 3 + 1] = buffer[i * 4 + 1];
    out[i * 3 + 2] = buffer[i * 4 + 2];
  }
  return out;
}

// ----------------------------------------------------------------
// Connection-less particle sets: neighbourhood edges
// ----------------------------------------------------------------

export interface NeighborhoodEdgeOptions {
  /** Connect each point to its k nearest neighbours (union of
   *  all points' lists, deduplicated). Ignored when `radius`
   *  is set. Default 4. */
  kNearest?: number;
  /** Connect every pair within this distance instead of kNN. */
  radius?: number;
  /** Safety cap on the returned edge count. When the cap is
   *  hit the build stops and reports `truncated: true` rather
   *  than silently returning a partial table as if complete. */
  maxEdges?: number;
}

export interface NeighborhoodEdgeResult {
  /** Flat pair list, sorted, deduplicated, a < b per pair. */
  edges: Uint32Array;
  truncated: boolean;
}

/**
 * Build a connection table for a particle set that has none
 * (SPH / MPM / DEM point clouds), from the REFERENCE positions.
 * Build it once when the rest shape is fixed and reuse the same
 * table every frame — rebuilding per frame from current
 * positions would make the reference itself drift and the
 * tension would measure neighbourhood churn, not deformation.
 *
 * This CPU reference is O(n^2) in the point count (a full
 * pairwise scan per point for kNN / radius). That is deliberate
 * for a reference implementation: it is exact and deterministic.
 * The production route for large sets is a spatial hash / grid
 * bucket build (see PLACEMENT.md), which must reproduce this
 * function's output set for the same inputs.
 */
export function buildNeighborhoodEdges(
  referencePositions: ArrayLike<number>,
  options: NeighborhoodEdgeOptions = {},
): NeighborhoodEdgeResult {
  const ref = requirePositions('referencePositions', referencePositions);
  const n = ref.length / 3;
  const maxEdges = options.maxEdges ?? Number.POSITIVE_INFINITY;
  if (!(maxEdges > 0)) {
    throw new Error(`tension map: maxEdges must be > 0, got ${maxEdges}`);
  }
  const radius = options.radius;
  const useRadius = radius !== undefined;
  if (useRadius && !(Number.isFinite(radius) && radius > 0)) {
    throw new Error(`tension map: radius must be a positive finite number, got ${radius}`);
  }
  const kRaw = options.kNearest ?? 4;
  if (!Number.isFinite(kRaw) || kRaw < 0) {
    throw new Error(`tension map: kNearest must be a finite number >= 0, got ${kRaw}`);
  }
  const k = Math.floor(kRaw);

  const seen = new Set<number>();
  const pairs: number[] = [];
  let truncated = false;
  const addEdge = (a: number, b: number): boolean => {
    if (a === b) return true;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = lo * n + hi;
    if (seen.has(key)) return true;
    if (pairs.length / 2 >= maxEdges) {
      truncated = true;
      return false;
    }
    seen.add(key);
    pairs.push(lo, hi);
    return true;
  };

  const radiusSq = useRadius ? (radius as number) * (radius as number) : 0;
  outer: for (let i = 0; i < n; i += 1) {
    const ix = ref[i * 3];
    const iy = ref[i * 3 + 1];
    const iz = ref[i * 3 + 2];
    if (!Number.isFinite(ix) || !Number.isFinite(iy) || !Number.isFinite(iz)) continue;
    if (useRadius) {
      for (let j = i + 1; j < n; j += 1) {
        const dx = ref[j * 3] - ix;
        const dy = ref[j * 3 + 1] - iy;
        const dz = ref[j * 3 + 2] - iz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (Number.isFinite(d2) && d2 <= radiusSq && d2 > 0) {
          if (!addEdge(i, j)) break outer;
        }
      }
    } else if (k > 0) {
      // Exact k nearest by a bounded insertion list (k is small).
      const bestIdx: number[] = [];
      const bestD2: number[] = [];
      for (let j = 0; j < n; j += 1) {
        if (j === i) continue;
        const dx = ref[j * 3] - ix;
        const dy = ref[j * 3 + 1] - iy;
        const dz = ref[j * 3 + 2] - iz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (!Number.isFinite(d2) || d2 === 0) continue;
        let pos = bestD2.length;
        while (pos > 0 && bestD2[pos - 1] > d2) pos -= 1;
        if (pos < k) {
          bestIdx.splice(pos, 0, j);
          bestD2.splice(pos, 0, d2);
          if (bestIdx.length > k) {
            bestIdx.length = k;
            bestD2.length = k;
          }
        }
      }
      for (const j of bestIdx) {
        if (!addEdge(i, j)) break outer;
      }
    }
  }

  // Deterministic order: sort pairs by (a, b).
  const edgeCount = pairs.length / 2;
  const order = Array.from({ length: edgeCount }, (_, i) => i);
  order.sort((p, q) => pairs[p * 2] - pairs[q * 2] || pairs[p * 2 + 1] - pairs[q * 2 + 1]);
  const edges = new Uint32Array(pairs.length);
  for (let i = 0; i < edgeCount; i += 1) {
    edges[i * 2] = pairs[order[i] * 2];
    edges[i * 2 + 1] = pairs[order[i] * 2 + 1];
  }
  return { edges, truncated };
}
