import type { ParticleConfig } from '../types';
/**
 * Shape graph asset management window (SHAPE-REGISTRY-A):
 * the recipe-form shape assets (lib/gpgpuShapeGraph.ts,
 * config key gpgpuShapeGraphAssets) had readers and
 * consumers but no product writer. The management surface
 * is a standalone window, following the curve asset
 * window's established discipline (lib/curveAssetWindow.ts):
 *   - the popup is the same app, routed by a URL parameter
 *     (?appMode=shape-graph-assets, see AppModeGate);
 *   - host and window talk over postMessage with a session
 *     id and origin checks on both sides;
 *   - the popup never owns the config: the host stays the
 *     single source of truth. The window sends its writes
 *     back as a patch limited to gpgpuShapeGraphAssets;
 *     the current pipeline graph (gpgpuPipelineGraph) rides
 *     the slice read-only, as the writer's source material.
 */
export const SHAPE_GRAPH_ASSET_WINDOW_MODE_PARAM = 'appMode';
export const SHAPE_GRAPH_ASSET_WINDOW_MODE_VALUE = 'shape-graph-assets';
export const SHAPE_GRAPH_ASSET_WINDOW_SESSION_PARAM = 'shapeGraphAssetBridgeSession';
export const SHAPE_GRAPH_ASSET_WINDOW_NAME = 'kalokagathia-shape-graph-assets';

export type ShapeGraphAssetWindowSlice = Pick<ParticleConfig, 'gpgpuShapeGraphAssets' | 'gpgpuPipelineGraph'>;
export type ShapeGraphAssetWindowPatch = Partial<Pick<ParticleConfig, 'gpgpuShapeGraphAssets'>>;

export function buildShapeGraphAssetWindowSlice(config: ParticleConfig): ShapeGraphAssetWindowSlice {
  return { gpgpuShapeGraphAssets: config.gpgpuShapeGraphAssets, gpgpuPipelineGraph: config.gpgpuPipelineGraph };
}

/** Keep only the asset key from an incoming patch, so the
 *  window can never write outside the shape assets'
 *  surface (in particular not the pipeline graph itself). */
export function pickShapeGraphAssetWindowPatch(patch: ShapeGraphAssetWindowPatch): ShapeGraphAssetWindowPatch {
  const out: ShapeGraphAssetWindowPatch = {};
  if (typeof patch.gpgpuShapeGraphAssets === 'string') out.gpgpuShapeGraphAssets = patch.gpgpuShapeGraphAssets;
  return out;
}

export type ShapeGraphAssetWindowHostMessage =
  | { type: 'shape-graph-asset-window-connect'; sessionId: string; slice: ShapeGraphAssetWindowSlice }
  | { type: 'shape-graph-asset-window-slice'; sessionId: string; slice: ShapeGraphAssetWindowSlice };

export type ShapeGraphAssetWindowClientMessage =
  | { type: 'shape-graph-asset-window-ready'; sessionId: string }
  | { type: 'shape-graph-asset-window-patch'; sessionId: string; patch: ShapeGraphAssetWindowPatch }
  | { type: 'shape-graph-asset-window-closed'; sessionId: string };

export function isShapeGraphAssetWindowHostMessage(value: unknown): value is ShapeGraphAssetWindowHostMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('shape-graph-asset-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'shape-graph-asset-window-connect' || v.type === 'shape-graph-asset-window-slice');
}

export function isShapeGraphAssetWindowClientMessage(value: unknown): value is ShapeGraphAssetWindowClientMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('shape-graph-asset-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'shape-graph-asset-window-ready'
      || v.type === 'shape-graph-asset-window-patch'
      || v.type === 'shape-graph-asset-window-closed');
}

export function createShapeGraphAssetWindowSessionId() {
  return `shape-graph-asset-window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildShapeGraphAssetWindowUrl(baseHref: string, sessionId: string) {
  const url = new URL(baseHref);
  url.searchParams.set(SHAPE_GRAPH_ASSET_WINDOW_MODE_PARAM, SHAPE_GRAPH_ASSET_WINDOW_MODE_VALUE);
  url.searchParams.set(SHAPE_GRAPH_ASSET_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}

export function shapeGraphAssetWindowFeatures() {
  return 'width=900,height=720,resizable=yes,scrollbars=yes';
}
