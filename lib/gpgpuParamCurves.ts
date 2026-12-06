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
 * x-range, y linearly interpolated between anchors (the
 * Bézier handles belong to the path reading of the same
 * asset and are not used here). The track's value at
 * time T is that y at the window-normalized position,
 * clamped to the catalog entry's [min, max].
 *
 * Consumption: resolveParamCurves is the frame-time
 * resolution point — it returns the config with the
 * tracked parameters' effective values overwritten for
 * the given simulation time. With no tracks authored it
 * returns the SAME config object, so untracked scenes
 * stay bit-identical. The per-frame visual sync consumes
 * it (components/sceneGpgpuSystem.tsx); loop-internal
 * physics reads follow in the next stage of the plan.
 */

export const PARAM_CURVES_MAX_TRACKS = 64;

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

export interface ParamCurveProblem {
  param: string;
  reason: 'param-not-numeric' | 'curve-not-found' | 'curve-empty';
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
  if (!data) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  const rawTracks = (parsed as { tracks?: unknown })?.tracks;
  if (!Array.isArray(rawTracks)) return [];
  const out: ParamCurveTrack[] = [];
  const seen = new Set<string>();
  for (const raw of rawTracks) {
    if (out.length >= PARAM_CURVES_MAX_TRACKS) break;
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
    out.push({ param, curve, timeStart, timeEnd });
  }
  return out;
}

export function serializeParamCurves(tracks: readonly ParamCurveTrack[]): string {
  if (tracks.length === 0) return '';
  return JSON.stringify({ tracks: [...tracks] });
}

/** Read a curve as a function of its normalized x: the
 *  anchors sorted by x, linear interpolation of y. */
export function evaluateCurveFunction(curve: CurveDef, tNorm: number): number | null {
  const anchors = [...curve.anchors].sort((a, b) => a.p[0] - b.p[0]);
  if (anchors.length === 0) return null;
  if (anchors.length === 1) return anchors[0].p[1];
  const minX = anchors[0].p[0];
  const maxX = anchors[anchors.length - 1].p[0];
  if (!(maxX > minX)) return anchors[0].p[1];
  const x = minX + Math.min(1, Math.max(0, tNorm)) * (maxX - minX);
  for (let i = 0; i + 1 < anchors.length; i += 1) {
    const a = anchors[i];
    const b = anchors[i + 1];
    if (x <= b.p[0] || i + 2 === anchors.length) {
      const span = b.p[0] - a.p[0];
      const f = span > 0 ? (x - a.p[0]) / span : 0;
      return a.p[1] + (b.p[1] - a.p[1]) * Math.min(1, Math.max(0, f));
    }
  }
  return anchors[anchors.length - 1].p[1];
}

export interface ParamCurveResolution<T> {
  config: T;
  applied: { param: string; value: number }[];
  problems: ParamCurveProblem[];
}

export function resolveParamCurves<T extends { gpgpuParamCurves?: string; gpgpuCurveAssets?: string }>(
  config: T,
  timeSeconds: number,
): ParamCurveResolution<T> {
  const tracks = parseParamCurves(config.gpgpuParamCurves);
  if (tracks.length === 0) return { config, applied: [], problems: [] };
  const curves = parseCurveAsset(config.gpgpuCurveAssets).curves;
  const byName = new Map(curves.map((c) => [c.name, c]));
  let out: T | null = null;
  const applied: { param: string; value: number }[] = [];
  const problems: ParamCurveProblem[] = [];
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
    const tNorm = (timeSeconds - track.timeStart) / (track.timeEnd - track.timeStart);
    const raw = evaluateCurveFunction(curve, tNorm);
    if (raw === null) {
      problems.push({ param: track.param, reason: 'curve-empty' });
      continue;
    }
    const value = Math.min(entry.max, Math.max(entry.min, raw));
    if (!out) out = { ...config };
    (out as unknown as Record<string, unknown>)[track.param] = value;
    applied.push({ param: track.param, value });
  }
  return { config: out ?? config, applied, problems };
}
