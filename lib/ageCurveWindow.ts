import {
  AGE_CURVE_TARGET_KEYS,
  AGE_CURVE_TARGETS,
  type AgeCurveTarget,
} from './gpgpuAgeFreeCurves';
import {
  flattenFreeCurvePoints,
  normalizeFreeCurvePoints,
} from './freeCurve';

/**
 * Lifetime (age) curve editor window (lifetime curve
 * editor unit): the free-curve editing surface for the
 * five age targets is a large surface, so per the shell
 * rules it lives in its own window; the panel keeps only
 * the per-target summary (sparkline + point count) and
 * the entry.
 *
 * The mechanism follows the established window discipline
 * (lib/scriptBakeWindow.ts): the popup is the same app
 * routed by ?appMode=age-curves (AppModeGate); host and
 * window talk over postMessage with a session id and
 * origin checks; the host stays the single source of
 * truth and validates every patch before applying it.
 *
 * The window may write only the ten free-curve keys (per
 * target: FreeEnabled + FreePoints). The fixed 5-point
 * curves stay panel-authored; the window displays their
 * re-read form and can adopt it into the free points
 * (the conversion in lib/gpgpuAgeFreeCurves.ts), never
 * rewrite the 5-point asset itself.
 */

export const AGE_CURVE_WINDOW_MODE_PARAM = 'appMode';
export const AGE_CURVE_WINDOW_MODE_VALUE = 'age-curves';
export const AGE_CURVE_WINDOW_SESSION_PARAM = 'ageCurveBridgeSession';
export const AGE_CURVE_WINDOW_NAME = 'kalokagathia-age-curves';

export interface AgeCurveWindowTargetSlice {
  freeEnabled: boolean;
  /** Flat [t, v, …] free-curve asset. */
  freePoints: number[];
  /** The target's fixed 5-point curve (display + the
   *  conversion source; never window-writable). */
  points5: number[];
}

export type AgeCurveWindowSlice = Record<AgeCurveTarget, AgeCurveWindowTargetSlice>;

export type AgeCurveWindowPatch = Partial<Record<AgeCurveTarget, {
  freeEnabled?: boolean;
  freePoints?: number[];
}>>;

type AgeCurveSliceSource = {
  [K in string]: unknown;
};

export function buildAgeCurveWindowSlice(config: AgeCurveSliceSource): AgeCurveWindowSlice {
  const slice = {} as AgeCurveWindowSlice;
  for (const target of AGE_CURVE_TARGETS) {
    const keys = AGE_CURVE_TARGET_KEYS[target];
    slice[target] = {
      freeEnabled: config[keys.freeEnabled] === true,
      freePoints: Array.isArray(config[keys.freePoints]) ? [...(config[keys.freePoints] as number[])] : [],
      points5: Array.isArray(config[keys.points]) ? [...(config[keys.points] as number[])] : [],
    };
  }
  return slice;
}

/** Keep only the writable fields from an incoming patch,
 *  normalising the point assets through the free curve's
 *  own normaliser, so the window can never write outside
 *  the ten free-curve keys or store a malformed asset. */
export function pickAgeCurveWindowPatch(patch: AgeCurveWindowPatch): AgeCurveWindowPatch {
  const out: AgeCurveWindowPatch = {};
  if (!patch || typeof patch !== 'object') return out;
  for (const target of AGE_CURVE_TARGETS) {
    const entry = patch[target];
    if (!entry || typeof entry !== 'object') continue;
    const clean: { freeEnabled?: boolean; freePoints?: number[] } = {};
    if (typeof entry.freeEnabled === 'boolean') clean.freeEnabled = entry.freeEnabled;
    if (Array.isArray(entry.freePoints)) {
      clean.freePoints = flattenFreeCurvePoints(normalizeFreeCurvePoints(entry.freePoints));
    }
    if (clean.freeEnabled !== undefined || clean.freePoints !== undefined) out[target] = clean;
  }
  return out;
}

export type AgeCurveWindowHostMessage =
  | { type: 'age-curve-window-connect'; sessionId: string; slice: AgeCurveWindowSlice }
  | { type: 'age-curve-window-slice'; sessionId: string; slice: AgeCurveWindowSlice };

export type AgeCurveWindowClientMessage =
  | { type: 'age-curve-window-ready'; sessionId: string }
  | { type: 'age-curve-window-patch'; sessionId: string; patch: AgeCurveWindowPatch }
  | { type: 'age-curve-window-closed'; sessionId: string };

export function isAgeCurveWindowHostMessage(value: unknown): value is AgeCurveWindowHostMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('age-curve-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'age-curve-window-connect' || v.type === 'age-curve-window-slice');
}

export function isAgeCurveWindowClientMessage(value: unknown): value is AgeCurveWindowClientMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('age-curve-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'age-curve-window-ready'
      || v.type === 'age-curve-window-patch'
      || v.type === 'age-curve-window-closed');
}

export function createAgeCurveWindowSessionId() {
  return `age-curve-window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildAgeCurveWindowUrl(baseHref: string, sessionId: string) {
  const url = new URL(baseHref);
  url.searchParams.set(AGE_CURVE_WINDOW_MODE_PARAM, AGE_CURVE_WINDOW_MODE_VALUE);
  url.searchParams.set(AGE_CURVE_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}

export function ageCurveWindowFeatures() {
  return 'popup=yes,width=900,height=780,resizable=yes,scrollbars=yes';
}
