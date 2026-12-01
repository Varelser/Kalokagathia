/**
 * Curve assets (path bundle, curve asset unit): authored
 * cubic Bézier curves held as ONE entity — a versioned
 * asset document with multiple named curves — under the
 * designer section's management, and supplied to the path
 * asset as its fourth source (after the legacy string, the
 * JSON point lists, and SVG).
 *
 * The format carries a version (`v: 1`) so later kinds
 * (NURBS weights are the named extension) can be added
 * without making existing assets unreadable: unknown
 * versions and unknown fields resolve tolerantly, the
 * entity keys' discipline — bad data resolves to fewer
 * curves, never a throw.
 *
 * A curve is a list of anchors. Each anchor carries its
 * point and two handle OFFSETS (in / out, relative to the
 * point; a zero offset is a corner). The segment between
 * anchors i and i+1 is the cubic Bézier through
 * p_i, p_i + out_i, p_{i+1} + in_{i+1}, p_{i+1}; a closed
 * curve wraps the last anchor back to the first.
 *
 * The exit is sampling: each curve converts to a polyline
 * (16 samples per segment) and from there to the path
 * asset's arc-length-table form (lib/gpgpuPathAssets.ts),
 * which is what follow / distribution / sweep all consume.
 * Editing lives in the separate curve editor window
 * (components/CurveAssetsWindow.tsx); the panel keeps only
 * the summary.
 */
import type { Vec3Like } from './steering';
import { PATH_ASSET_MAX_POINTS } from './gpgpuColumnLayout';

export const CURVE_ASSET_FORMAT_VERSION = 1;
export const CURVE_ASSET_MAX_CURVES = 16;
export const CURVE_ASSET_MAX_ANCHORS = 64;
export const CURVE_ASSET_SAMPLES_PER_SEGMENT = 16;

export interface CurveAnchor {
  /** The anchor point [x, y, z]. */
  p: [number, number, number];
  /** Incoming handle offset from the point [x, y, z]. */
  in: [number, number, number];
  /** Outgoing handle offset from the point [x, y, z]. */
  out: [number, number, number];
}

export interface CurveDef {
  name: string;
  closed: boolean;
  anchors: CurveAnchor[];
}

export interface CurveAsset {
  v: number;
  curves: CurveDef[];
}

const num3 = (raw: unknown): [number, number, number] | null => {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 3) return null;
  const x = Number(raw[0]);
  const y = Number(raw[1]);
  const z = raw.length === 3 ? Number(raw[2]) : 0;
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
};

export function sanitizeCurveAnchor(raw: unknown): CurveAnchor | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const p = num3(r.p);
  if (!p) return null;
  return {
    p,
    in: num3(r.in) ?? [0, 0, 0],
    out: num3(r.out) ?? [0, 0, 0],
  };
}

export function sanitizeCurveDef(raw: unknown): CurveDef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.anchors)) return null;
  const anchors: CurveAnchor[] = [];
  for (const a of r.anchors) {
    const anchor = sanitizeCurveAnchor(a);
    if (anchor) anchors.push(anchor);
    if (anchors.length >= CURVE_ASSET_MAX_ANCHORS) break;
  }
  if (anchors.length === 0) return null;
  return {
    name: typeof r.name === 'string' ? r.name.slice(0, 80) : '',
    closed: r.closed === true,
    anchors,
  };
}

/** Parse the entity key's asset document. An absent /
 *  unparseable / foreign-version document resolves to the
 *  empty asset (the legacy behaviour). A bare array is
 *  also accepted as the curve list of a v1 asset. */
export function parseCurveAsset(data: string | null | undefined): CurveAsset {
  const empty: CurveAsset = { v: CURVE_ASSET_FORMAT_VERSION, curves: [] };
  if (!data) return empty;
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return empty;
  }
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).curves)
      ? ((raw as Record<string, unknown>).curves as unknown[])
      : null);
  if (!list) return empty;
  const curves: CurveDef[] = [];
  for (const item of list) {
    const def = sanitizeCurveDef(item);
    if (def) curves.push(def);
    if (curves.length >= CURVE_ASSET_MAX_CURVES) break;
  }
  return { v: CURVE_ASSET_FORMAT_VERSION, curves };
}

export function serializeCurveAsset(asset: { v: number; curves: readonly CurveDef[] }): string {
  if (asset.curves.length === 0) return '';
  return JSON.stringify({
    v: CURVE_ASSET_FORMAT_VERSION,
    curves: asset.curves.map((c) => ({
      name: c.name,
      closed: c.closed,
      anchors: c.anchors.map((a) => ({ p: a.p, in: a.in, out: a.out })),
    })),
  });
}

/** One point on a cubic Bézier segment. */
export function cubicBezierPoint(
  p0: readonly [number, number, number],
  c1: readonly [number, number, number],
  c2: readonly [number, number, number],
  p1: readonly [number, number, number],
  t: number,
): [number, number, number] {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return [
    w0 * p0[0] + w1 * c1[0] + w2 * c2[0] + w3 * p1[0],
    w0 * p0[1] + w1 * c1[1] + w2 * c2[1] + w3 * p1[1],
    w0 * p0[2] + w1 * c1[2] + w2 * c2[2] + w3 * p1[2],
  ];
}

const add = (a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] =>
  [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/**
 * Sample a curve into a polyline: each segment contributes
 * CURVE_ASSET_SAMPLES_PER_SEGMENT samples (segment starts;
 * the curve's final endpoint closes the list for open
 * curves — a closed curve wraps without duplicating its
 * first point, the SVG precedent). Capped at the path
 * asset's point cap.
 */
export function sampleCurveToPoints(curve: CurveDef): Vec3Like[] {
  const anchors = curve.anchors;
  if (anchors.length < 2) return [];
  const segCount = curve.closed ? anchors.length : anchors.length - 1;
  const out: Vec3Like[] = [];
  for (let s = 0; s < segCount; s++) {
    const a0 = anchors[s];
    const a1 = anchors[(s + 1) % anchors.length];
    const c1 = add(a0.p, a0.out);
    const c2 = add(a1.p, a1.in);
    for (let k = 0; k < CURVE_ASSET_SAMPLES_PER_SEGMENT; k++) {
      const [x, y, z] = cubicBezierPoint(a0.p, c1, c2, a1.p, k / CURVE_ASSET_SAMPLES_PER_SEGMENT);
      out.push({ x, y, z });
      if (out.length >= PATH_ASSET_MAX_POINTS) return out;
    }
  }
  if (!curve.closed) {
    const last = anchors[anchors.length - 1].p;
    out.push({ x: last[0], y: last[1], z: last[2] });
  }
  return out.slice(0, PATH_ASSET_MAX_POINTS);
}

/** The curves of the asset as path-shaped point lists —
 *  the form the path asset's resolution composes (it adds
 *  the arc-length tables). Curves that sample to fewer
 *  than 2 points never join. */
export function curveAssetPaths(data: string | null | undefined): { name: string; points: Vec3Like[]; closed: boolean }[] {
  const asset = parseCurveAsset(data);
  const out: { name: string; points: Vec3Like[]; closed: boolean }[] = [];
  for (const curve of asset.curves) {
    const points = sampleCurveToPoints(curve);
    if (points.length >= 2) out.push({ name: curve.name, points, closed: curve.closed });
  }
  return out;
}
