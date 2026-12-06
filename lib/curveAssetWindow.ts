import type { ParticleConfig } from '../types';
/**
 * Curve asset editor window (path bundle, curve asset
 * unit): the curve asset (lib/gpgpuCurveAssets.ts) is a
 * large editing surface — anchors, handles, a preview —
 * so per the shell rules it is authored in its own window
 * instead of being crammed into the control panel, which
 * keeps only a summary row (the Path Assets block).
 *
 * The mechanism follows the Pyro source window's
 * established discipline (lib/pyroSourceWindow.ts):
 *   - the popup is the same app, routed by a URL parameter
 *     (?appMode=curve-assets, see AppModeGate);
 *   - host and window talk over postMessage with a session
 *     id and origin checks on both sides;
 *   - the popup never owns the config: the host stays the
 *     single source of truth. The window edits the
 *     gpgpuCurveAssets slice and sends its writes back as
 *     a patch; the host applies the patch through its own
 *     updateConfig and echoes the resulting slice.
 */
export const CURVE_ASSET_WINDOW_MODE_PARAM = 'appMode';
export const CURVE_ASSET_WINDOW_MODE_VALUE = 'curve-assets';
export const CURVE_ASSET_WINDOW_SESSION_PARAM = 'curveAssetBridgeSession';
export const CURVE_ASSET_WINDOW_NAME = 'kalokagathia-curve-assets';

export type CurveAssetWindowSlice = Pick<ParticleConfig, 'gpgpuCurveAssets' | 'gpgpuParamCurves'>;
export type CurveAssetWindowPatch = Partial<Pick<ParticleConfig, 'gpgpuCurveAssets' | 'gpgpuParamCurves'>>;

export function buildCurveAssetWindowSlice(config: ParticleConfig): CurveAssetWindowSlice {
  return { gpgpuCurveAssets: config.gpgpuCurveAssets, gpgpuParamCurves: config.gpgpuParamCurves };
}

/** Keep only the slice key from an incoming patch, so the
 *  window can never write outside the curve asset's
 *  surface. */
export function pickCurveAssetWindowPatch(patch: CurveAssetWindowPatch): CurveAssetWindowPatch {
  const out: CurveAssetWindowPatch = {};
  if (typeof patch.gpgpuCurveAssets === 'string') out.gpgpuCurveAssets = patch.gpgpuCurveAssets;
  if (typeof patch.gpgpuParamCurves === 'string') out.gpgpuParamCurves = patch.gpgpuParamCurves;
  return out;
}

export type CurveAssetWindowHostMessage =
  | { type: 'curve-asset-window-connect'; sessionId: string; slice: CurveAssetWindowSlice }
  | { type: 'curve-asset-window-slice'; sessionId: string; slice: CurveAssetWindowSlice };

export type CurveAssetWindowClientMessage =
  | { type: 'curve-asset-window-ready'; sessionId: string }
  | { type: 'curve-asset-window-patch'; sessionId: string; patch: CurveAssetWindowPatch }
  | { type: 'curve-asset-window-closed'; sessionId: string };

export function isCurveAssetWindowHostMessage(value: unknown): value is CurveAssetWindowHostMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('curve-asset-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'curve-asset-window-connect' || v.type === 'curve-asset-window-slice');
}

export function isCurveAssetWindowClientMessage(value: unknown): value is CurveAssetWindowClientMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('curve-asset-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'curve-asset-window-ready'
      || v.type === 'curve-asset-window-patch'
      || v.type === 'curve-asset-window-closed');
}

export function createCurveAssetWindowSessionId() {
  return `curve-asset-window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildCurveAssetWindowUrl(baseHref: string, sessionId: string) {
  const url = new URL(baseHref);
  url.searchParams.set(CURVE_ASSET_WINDOW_MODE_PARAM, CURVE_ASSET_WINDOW_MODE_VALUE);
  url.searchParams.set(CURVE_ASSET_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}

export function curveAssetWindowFeatures() {
  return 'width=900,height=720,resizable=yes,scrollbars=yes';
}
