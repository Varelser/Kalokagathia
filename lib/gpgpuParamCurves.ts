import { PARAMETER_CATALOG, type ParameterCatalogEntry } from './parameterCatalog';
import { parseCurveAsset, type CurveDef } from './gpgpuCurveAssets';

/**
 * Parameter keyframe tracks (unit F1 PARAM-KEYFRAME):
 * the stage-1 generalization of the curve idea from the
 * age curves to parameters in general. A track binds one
 * numeric parameter (a PARAMETER_CATALOG key — the catalog
 * is the house's numeric-parameter list, so boolean /
 * string / document keys are not eligible and a track
 * naming one is dropped with a reason) to one curve of
 * the curve asset (config key gpgpuCurveAssets, referenced
 * by name — the curve data itself is never duplicated
 * here) and a time window in simulation seconds.
 *
 * Evaluation law: the curve is read as a function — its
 * anchors sorted by x, x normalized over the anchor
 * x-range, and each segment read as the cubic Bézier
 * the asset defines (anchor, anchor + out, next anchor
 * + in, next anchor), solved for the y at the given x
 * (unit CURVE-READ-REFINE: the function reading now
 * follows the same handles the path reading draws, so
 * what the author sees is what the track reads). A
 * segment whose x(t) runs backwards is not a function
 * there; the read takes the FIRST arrival at the given
 * x and the resolution reports the curve once per
 * track with the reason 'curve-non-monotone', so the
 * authoring surface can show it. Segments with zero
 * handles read exactly as the linear interpolation
 * they are. The track's value at time T is that y at
 * the window-normalized position, clamped to the
 * catalog entry's [min, max].
 *
 * Consumption: resolveParamCurves is the frame-time
 * resolution point — it returns the config with the
 * tracked parameters' effective values overwritten for
 * the given simulation time. With no tracks authored it
 * returns the SAME config object, so untracked scenes
 * stay bit-identical. The per-frame visual sync consumes
 * it (components/sceneGpgpuSystem.tsx); loop-internal
 * physics reads follow in the next stage of the plan.
 *
 * Layering (unit TIME-LAYERING, grammar stage): the same
 * document may carry a `layers` array next to `tracks`.
 * A layer is a named stack of clips; a clip places one
 * base track (referenced by its param) onto the timeline
 * interval [start, end), and evaluating the clip reads
 * the base track's curve with the clip's normalized
 * position mapped proportionally onto the track's own
 * window — placement is the shift, the length ratio is
 * the stretch, and several clips may reference the same
 * track (reuse). Layers compose per parameter inside
 * resolveParamCurves, in array order, over the base
 * track's resolved value, with the parameter's authored
 * (static config) value as the neutral element:
 *   replace — blend the accumulation toward the clip
 *     value by the layer weight;
 *   add — add the clip value's deviation from the
 *     authored value, scaled by the weight;
 *   multiply — scale the accumulation by the clip
 *     value's ratio to the authored value, the ratio
 *     itself interpolated toward 1 by the weight (a clip
 *     whose authored value is 0 has no ratio and is
 *     dropped with a reason).
 * After all layers the value is clamped to the catalog
 * range, exactly like a base track value. A clip outside
 * its interval contributes nothing; a muted layer
 * contributes nothing and is not a problem. Clips whose
 * param has no base track, clips with an invalid window,
 * clips overlapping an earlier clip for the same param
 * inside one layer (the earlier clip wins), layers with
 * an unknown mode, and anything over the caps are dropped
 * with a reason in the same problem list the base tracks
 * use, so the authoring surface can recompute the same
 * diagnosis from the document alone. With neither tracks
 * nor layers authored, resolveParamCurves returns the
 * SAME config object.
 */

export const PARAM_CURVES_MAX_TRACKS = 64;
export const PARAM_LAYERS_MAX = 16;
export const PARAM_LAYER_CLIPS_MAX = 32;

export interface ParamCurveTrack {
  /** PARAMETER_CATALOG key (numeric parameters only). */
  param: string;
  /** Curve name inside the curve asset. */
  curve: string;
  /** Window start, simulation seconds. */
  timeStart: number;
  /** Window end, simulation seconds (> timeStart). */
  timeEnd: number;
}

export type ParamLayerMode = 'replace' | 'add' | 'multiply';

export interface ParamLayerClip {
  /** Param of the base track this clip places. */
  param: string;
  /** Interval start, simulation seconds. */
  start: number;
  /** Interval end, simulation seconds (> start). */
  end: number;
}

export interface ParamLayer {
  name: string;
  mode: ParamLayerMode;
  /** 0..1, default 1. */
  weight: number;
  muted: boolean;
  clips: ParamLayerClip[];
}

export type ParamCurveProblemReason =
  | 'param-not-numeric'
  | 'curve-not-found'
  | 'curve-empty'
  | 'clip-track-not-found'
  | 'clip-window-invalid'
  | 'clip-overlap-in-layer'
  | 'layer-mode-invalid'
  | 'multiply-base-zero'
  | 'layer-cap-exceeded'
  | 'clip-cap-exceeded'
  | 'curve-non-monotone';

export interface ParamCurveProblem {
  param: string;
  reason: ParamCurveProblemReason;
  /** Layer index in the document, for layer/clip problems. */
  layerIndex?: number;
  /** Clip index inside its layer, for clip problems. */
  clipIndex?: number;
}

const CATALOG_BY_KEY: ReadonlyMap<string, ParameterCatalogEntry> = new Map(
  PARAMETER_CATALOG.map((entry) => [entry.key, entry]),
);

/** The catalog entry a track may drive, or null when the
 *  key is not a numeric parameter of the house. */
export function paramCurveTarget(param: string): ParameterCatalogEntry | null {
  return CATALOG_BY_KEY.get(param) ?? null;
}

export function parseParamCurves(data: string | null | undefined): ParamCurveTrack[] {
  return parseParamCurveDocument(data).tracks;
}

export interface ParamCurveDocument {
  tracks: ParamCurveTrack[];
  /** Effective layers: invalid layers/clips are dropped
   *  (and reported in problems), never repaired. */
  layers: ParamLayer[];
  /** Problems diagnosable from the document alone. */
  problems: ParamCurveProblem[];
}

/** Parse the whole track document: base tracks (the F1
 *  reading, unchanged) plus the layers array. Layer and
 *  clip problems that the document alone decides are
 *  reported here; resolution adds the ones that depend
 *  on the config or the curves (curve-not-found,
 *  curve-empty, multiply-base-zero). */
export function parseParamCurveDocument(data: string | null | undefined): ParamCurveDocument {
  const empty: ParamCurveDocument = { tracks: [], layers: [], problems: [] };
  if (!data) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return empty;
  }
  const doc = parsed as { tracks?: unknown; layers?: unknown };
  const tracks: ParamCurveTrack[] = [];
  if (Array.isArray(doc?.tracks)) {
    const seen = new Set<string>();
    for (const raw of doc.tracks) {
      if (tracks.length >= PARAM_CURVES_MAX_TRACKS) break;
      if (typeof raw !== 'object' || raw === null) continue;
      const t = raw as Record<string, unknown>;
      const param = typeof t.param === 'string' ? t.param : '';
      const curve = typeof t.curve === 'string' ? t.curve : '';
      const timeStart = Number(t.timeStart);
      const timeEnd = Number(t.timeEnd);
      if (!param || !CATALOG_BY_KEY.has(param) || seen.has(param)) continue;
      if (!curve) continue;
      if (!Number.isFinite(timeStart) || !Number.isFinite(timeEnd) || !(timeEnd > timeStart)) continue;
      seen.add(param);
      tracks.push({ param, curve, timeStart, timeEnd });
    }
  }
  const problems: ParamCurveProblem[] = [];
  const layers: ParamLayer[] = [];
  if (Array.isArray(doc?.layers)) {
    const trackParams = new Set(tracks.map((t) => t.param));
    doc.layers.forEach((rawLayer, layerIndex) => {
      if (layers.length >= PARAM_LAYERS_MAX) {
        problems.push({ param: '', reason: 'layer-cap-exceeded', layerIndex });
        return;
      }
      if (typeof rawLayer !== 'object' || rawLayer === null) return;
      const l = rawLayer as Record<string, unknown>;
      const mode = typeof l.mode === 'string' ? l.mode : '';
      if (mode !== 'replace' && mode !== 'add' && mode !== 'multiply') {
        const firstClip = Array.isArray(l.clips) ? (l.clips[0] as Record<string, unknown> | undefined) : undefined;
        problems.push({
          param: typeof firstClip?.param === 'string' ? firstClip.param : '',
          reason: 'layer-mode-invalid',
          layerIndex,
        });
        return;
      }
      const name = typeof l.name === 'string' ? l.name : '';
      const weightRaw = Number(l.weight);
      const weight = Number.isFinite(weightRaw) ? Math.min(1, Math.max(0, weightRaw)) : 1;
      const muted = l.muted === true;
      const clips: ParamLayerClip[] = [];
      const acceptedByParam = new Map<string, { start: number; end: number }[]>();
      if (Array.isArray(l.clips)) {
        l.clips.forEach((rawClip, clipIndex) => {
          if (typeof rawClip !== 'object' || rawClip === null) return;
          const c = rawClip as Record<string, unknown>;
          const param = typeof c.param === 'string' ? c.param : '';
          const start = Number(c.start);
          const end = Number(c.end);
          if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
            problems.push({ param, reason: 'clip-window-invalid', layerIndex, clipIndex });
            return;
          }
          if (!trackParams.has(param)) {
            problems.push({ param, reason: 'clip-track-not-found', layerIndex, clipIndex });
            return;
          }
          if (clips.length >= PARAM_LAYER_CLIPS_MAX) {
            problems.push({ param, reason: 'clip-cap-exceeded', layerIndex, clipIndex });
            return;
          }
          const accepted = acceptedByParam.get(param) ?? [];
          if (accepted.some((iv) => start < iv.end && iv.start < end)) {
            problems.push({ param, reason: 'clip-overlap-in-layer', layerIndex, clipIndex });
            return;
          }
          accepted.push({ start, end });
          acceptedByParam.set(param, accepted);
          clips.push({ param, start, end });
        });
      }
      layers.push({ name, mode, weight, muted, clips });
    });
  }
  return { tracks, layers, problems };
}

export function serializeParamCurves(tracks: readonly ParamCurveTrack[]): string {
  return serializeParamCurveDocument(tracks, []);
}

export function serializeParamCurveDocument(
  tracks: readonly ParamCurveTrack[],
  layers: readonly ParamLayer[],
): string {
  if (tracks.length === 0 && layers.length === 0) return '';
  const doc: { tracks: ParamCurveTrack[]; layers?: ParamLayer[] } = { tracks: [...tracks] };
  if (layers.length > 0) doc.layers = layers.map((l) => ({ ...l, clips: l.clips.map((c) => ({ ...c })) }));
  return JSON.stringify(doc);
}

/** Sample count of the inverse solve: the scan brackets
 *  the first arrival of x(t) at the target x and doubles
 *  as the non-monotonicity probe. Fixed, so the read is
 *  deterministic. */
const CURVE_READ_SAMPLES = 64;
/** Bisection steps after bracketing: the parameter is
 *  pinned to far below any visible tolerance. */
const CURVE_READ_BISECT_STEPS = 60;

function cubicAt(p0: number, c1: number, c2: number, p1: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * p1;
}

type SortedAnchor = CurveDef['anchors'][number];

function segmentControls(a: SortedAnchor, b: SortedAnchor) {
  return {
    x0: a.p[0], x1: a.p[0] + a.out[0], x2: b.p[0] + b.in[0], x3: b.p[0],
    y0: a.p[1], y1: a.p[1] + a.out[1], y2: b.p[1] + b.in[1], y3: b.p[1],
  };
}

/** Whether any segment's x(t) runs backwards (the curve
 *  is not a function on that segment). Probed on the
 *  same fixed sample grid the read uses. */
export function curveHasNonMonotoneSegment(curve: CurveDef): boolean {
  const anchors = [...curve.anchors].sort((m, n) => m.p[0] - n.p[0]);
  for (let i = 0; i + 1 < anchors.length; i += 1) {
    const c = segmentControls(anchors[i], anchors[i + 1]);
    let prev = c.x0;
    for (let k = 1; k <= CURVE_READ_SAMPLES; k += 1) {
      const v = cubicAt(c.x0, c.x1, c.x2, c.x3, k / CURVE_READ_SAMPLES);
      if (v < prev - 1e-9) return true;
      prev = v;
    }
  }
  return false;
}

/** Read one segment as a function at x: the y of the
 *  first arrival of x(t) at x, or null when the segment
 *  never reaches x. Zero-handle segments take the exact
 *  linear form (the Bézier read of a zero-handle segment
 *  IS the linear interpolation, bit for bit). */
function readCurveSegment(a: SortedAnchor, b: SortedAnchor, x: number): number | null {
  const c = segmentControls(a, b);
  if (a.out[0] === 0 && a.out[1] === 0 && b.in[0] === 0 && b.in[1] === 0) {
    if (x < c.x0 || x > c.x3) return null;
    const span = c.x3 - c.x0;
    const f = span > 0 ? (x - c.x0) / span : 0;
    return c.y0 + (c.y3 - c.y0) * Math.min(1, Math.max(0, f));
  }
  let prevT = 0;
  let prevD = c.x0 - x;
  if (prevD === 0) return c.y0;
  for (let k = 1; k <= CURVE_READ_SAMPLES; k += 1) {
    const t = k / CURVE_READ_SAMPLES;
    const d = cubicAt(c.x0, c.x1, c.x2, c.x3, t) - x;
    if (d === 0) return cubicAt(c.y0, c.y1, c.y2, c.y3, t);
    if ((prevD < 0 && d > 0) || (prevD > 0 && d < 0)) {
      let lo = prevT;
      let hi = t;
      let dLo = prevD;
      for (let s = 0; s < CURVE_READ_BISECT_STEPS; s += 1) {
        const mid = (lo + hi) / 2;
        const dm = cubicAt(c.x0, c.x1, c.x2, c.x3, mid) - x;
        if (dm === 0) { lo = mid; hi = mid; break; }
        if ((dLo < 0 && dm < 0) || (dLo > 0 && dm > 0)) { lo = mid; dLo = dm; } else { hi = mid; }
      }
      return cubicAt(c.y0, c.y1, c.y2, c.y3, (lo + hi) / 2);
    }
    prevT = t;
    prevD = d;
  }
  return null;
}

/** Read a curve as a function of its normalized x: the
 *  anchors sorted by x, each segment read as the cubic
 *  Bézier the asset defines (see the evaluation law in
 *  the file header). Anchor values, the end holding,
 *  the single-anchor and degenerate-range readings are
 *  exactly the pre-refinement ones. */
export function evaluateCurveFunction(curve: CurveDef, tNorm: number): number | null {
  const anchors = [...curve.anchors].sort((a, b) => a.p[0] - b.p[0]);
  if (anchors.length === 0) return null;
  if (anchors.length === 1) return anchors[0].p[1];
  const minX = anchors[0].p[0];
  const maxX = anchors[anchors.length - 1].p[0];
  if (!(maxX > minX)) return anchors[0].p[1];
  const x = minX + Math.min(1, Math.max(0, tNorm)) * (maxX - minX);
  for (let i = 0; i + 1 < anchors.length; i += 1) {
    const y = readCurveSegment(anchors[i], anchors[i + 1], x);
    if (y !== null) return y;
  }
  return anchors[anchors.length - 1].p[1];
}

/** curveHasNonMonotoneSegment over pre-sorted anchors:
 *  the same fixed-grid probe, with the per-call anchor
 *  copy+sort factored out (sorting an already sorted
 *  list with the same (stable) comparator is the
 *  identity, so the probe's verdict cannot change). */
function curveHasNonMonotoneSegmentAtSorted(sortedAnchors: SortedAnchor[]): boolean {
  const anchors = sortedAnchors;
  for (let i = 0; i + 1 < anchors.length; i += 1) {
    const c = segmentControls(anchors[i], anchors[i + 1]);
    let prev = c.x0;
    for (let k = 1; k <= CURVE_READ_SAMPLES; k += 1) {
      const v = cubicAt(c.x0, c.x1, c.x2, c.x3, k / CURVE_READ_SAMPLES);
      if (v < prev - 1e-9) return true;
      prev = v;
    }
  }
  return false;
}

/** evaluateCurveFunction over pre-sorted anchors: the
 *  same reading in the same order, with the per-call
 *  anchor copy+sort factored out. */
function evaluateCurveFunctionAtSorted(sortedAnchors: SortedAnchor[], tNorm: number): number | null {
  const anchors = sortedAnchors;
  if (anchors.length === 0) return null;
  if (anchors.length === 1) return anchors[0].p[1];
  const minX = anchors[0].p[0];
  const maxX = anchors[anchors.length - 1].p[0];
  if (!(maxX > minX)) return anchors[0].p[1];
  const x = minX + Math.min(1, Math.max(0, tNorm)) * (maxX - minX);
  for (let i = 0; i + 1 < anchors.length; i += 1) {
    const y = readCurveSegment(anchors[i], anchors[i + 1], x);
    if (y !== null) return y;
  }
  return anchors[anchors.length - 1].p[1];
}

export interface ParamCurveResolution<T> {
  config: T;
  applied: { param: string; value: number }[];
  problems: ParamCurveProblem[];
}

/**
 * Frame-time memoization (unit HOTSPOT-20, hand-composed
 * onto the TIME-LAYERING + CURVE-READ-REFINE form):
 * resolveParamCurves runs every frame while the two
 * setting strings almost never change, so the PARSED
 * INPUTS are cached by the string itself: the parsed
 * track document of gpgpuParamCurves and, per
 * gpgpuCurveAssets string, the name map of curves with
 * their anchors pre-sorted by x. Only inputs are
 * cached — never a resolution result. Every call still
 * builds its own config copy, applied list and problem
 * list (the document's problem list is copied before
 * resolution adds to it), so a caller mutating what it
 * received cannot corrupt the cache, and the cached
 * structures themselves are only ever read here
 * (evaluation reads the pre-sorted anchor copy; it
 * never sorts or writes in place). The evaluation
 * arithmetic is unchanged — the internal AtSorted reads
 * above are evaluateCurveFunction /
 * curveHasNonMonotoneSegment with the per-call anchor
 * copy+sort factored out — so resolved values are
 * bit-identical to the uncached path. Both caches are
 * bounded and evict the oldest entry, so alternating
 * documents cannot grow them without limit.
 */
const PARAM_CURVE_CACHE_MAX = 8;

interface PreparedCurve {
  /** Anchors sorted by x (a copy; the parsed curve is untouched). */
  sortedAnchors: SortedAnchor[];
}

const documentsByString = new Map<string, ParamCurveDocument>();
const curvesByDocument = new Map<string, Map<string, PreparedCurve>>();

function cachePut<K, V>(cache: Map<K, V>, key: K, value: V): void {
  cache.set(key, value);
  while (cache.size > PARAM_CURVE_CACHE_MAX) {
    const oldest = cache.keys().next().value as K;
    cache.delete(oldest);
  }
}

function cachedDocument(data: string | null | undefined): ParamCurveDocument {
  const key = data ?? '';
  const hit = documentsByString.get(key);
  if (hit) {
    // Refresh recency so the live document is evicted last.
    documentsByString.delete(key);
    documentsByString.set(key, hit);
    return hit;
  }
  const parsed = parseParamCurveDocument(data);
  cachePut(documentsByString, key, parsed);
  return parsed;
}

function cachedCurvesByName(data: string | null | undefined): Map<string, PreparedCurve> {
  const key = data ?? '';
  const hit = curvesByDocument.get(key);
  if (hit) {
    curvesByDocument.delete(key);
    curvesByDocument.set(key, hit);
    return hit;
  }
  const byName = new Map<string, PreparedCurve>();
  for (const curve of parseCurveAsset(data).curves) {
    // Later duplicates win, exactly like the previous
    // `new Map(curves.map((c) => [c.name, c]))`.
    byName.set(curve.name, {
      sortedAnchors: [...curve.anchors].sort((a, b) => a.p[0] - b.p[0]),
    });
  }
  cachePut(curvesByDocument, key, byName);
  return byName;
}

export function resolveParamCurves<T extends { gpgpuParamCurves?: string; gpgpuCurveAssets?: string }>(
  config: T,
  timeSeconds: number,
): ParamCurveResolution<T> {
  const doc = cachedDocument(config.gpgpuParamCurves);
  const { tracks, layers } = doc;
  if (tracks.length === 0 && layers.length === 0) return { config, applied: [], problems: [] };
  const byName = cachedCurvesByName(config.gpgpuCurveAssets);
  const problems: ParamCurveProblem[] = [...doc.problems];
  const trackValueAt = (track: ParamCurveTrack, atSeconds: number): number | null => {
    const curve = byName.get(track.curve);
    if (!curve) return null;
    const tNorm = (atSeconds - track.timeStart) / (track.timeEnd - track.timeStart);
    return evaluateCurveFunctionAtSorted(curve.sortedAnchors, tNorm);
  };
  let out: T | null = null;
  const applied: { param: string; value: number }[] = [];
  const finalValues = new Map<string, number>();
  for (const track of tracks) {
    const entry = CATALOG_BY_KEY.get(track.param);
    if (!entry) {
      problems.push({ param: track.param, reason: 'param-not-numeric' });
      continue;
    }
    const curve = byName.get(track.curve);
    if (!curve) {
      problems.push({ param: track.param, reason: 'curve-not-found' });
      continue;
    }
    if (curveHasNonMonotoneSegmentAtSorted(curve.sortedAnchors)) {
      problems.push({ param: track.param, reason: 'curve-non-monotone' });
    }
    const raw = trackValueAt(track, timeSeconds);
    if (raw === null) {
      problems.push({ param: track.param, reason: 'curve-empty' });
      continue;
    }
    // Layer composition for this parameter, over the
    // base value, before the catalog clamp.
    let acc = raw;
    const authoredRaw = Number((config as unknown as Record<string, unknown>)[track.param]);
    const authored = Number.isFinite(authoredRaw) ? authoredRaw : raw;
    layers.forEach((layer, layerIndex) => {
      if (layer.muted) return;
      layer.clips.forEach((clip, clipIndex) => {
        if (clip.param !== track.param) return;
        if (!(timeSeconds >= clip.start && timeSeconds < clip.end)) return;
        const mapped = track.timeStart
          + ((timeSeconds - clip.start) / (clip.end - clip.start)) * (track.timeEnd - track.timeStart);
        const clipRaw = trackValueAt(track, mapped);
        if (clipRaw === null) return;
        if (layer.mode === 'replace') {
          acc = acc + (clipRaw - acc) * layer.weight;
        } else if (layer.mode === 'add') {
          acc = acc + (clipRaw - authored) * layer.weight;
        } else {
          if (authored === 0) {
            problems.push({ param: track.param, reason: 'multiply-base-zero', layerIndex, clipIndex });
            return;
          }
          const ratio = clipRaw / authored;
          acc = acc * (1 + (ratio - 1) * layer.weight);
        }
      });
    });
    const value = Math.min(entry.max, Math.max(entry.min, acc));
    finalValues.set(track.param, value);
  }
  for (const track of tracks) {
    const value = finalValues.get(track.param);
    if (value === undefined) continue;
    if (!out) out = { ...config };
    (out as unknown as Record<string, unknown>)[track.param] = value;
    applied.push({ param: track.param, value });
  }
  return { config: out ?? config, applied, problems };
}
