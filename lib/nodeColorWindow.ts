import type { ParticleConfig } from '../types';
/**
 * Node colour graph editor window (node bundle, node→GLSL
 * stage 1): the authoring graph is a large editing surface,
 * so per the shell rules it is authored in its own window
 * instead of being crammed into the control panel, which
 * keeps only a summary row (the colour family). The bridge
 * discipline follows the established window pattern
 * (lib/curveAssetWindow.ts): same app routed by a URL
 * parameter, postMessage with a session id and origin
 * checks, the host stays the single source of truth — the
 * window edits the graph + enable slice and sends writes
 * back as a patch.
 */
export const NODE_COLOR_WINDOW_MODE_PARAM = 'appMode';
export const NODE_COLOR_WINDOW_MODE_VALUE = 'node-color-graph';
export const NODE_COLOR_WINDOW_SESSION_PARAM = 'nodeColorBridgeSession';
export const NODE_COLOR_WINDOW_NAME = 'kalokagathia-node-color-graph';

export type NodeColorWindowSlice = Pick<ParticleConfig, 'gpgpuNodeColorGraph' | 'gpgpuNodeColorEnabled'>;
export type NodeColorWindowPatch = Partial<NodeColorWindowSlice>;

export function buildNodeColorWindowSlice(config: ParticleConfig): NodeColorWindowSlice {
  return {
    gpgpuNodeColorGraph: config.gpgpuNodeColorGraph,
    gpgpuNodeColorEnabled: config.gpgpuNodeColorEnabled,
  };
}

/** Keep only the slice keys from an incoming patch, so the
 *  window can never write outside the node colour surface. */
export function pickNodeColorWindowPatch(patch: NodeColorWindowPatch): NodeColorWindowPatch {
  const out: NodeColorWindowPatch = {};
  if (typeof patch.gpgpuNodeColorGraph === 'string') out.gpgpuNodeColorGraph = patch.gpgpuNodeColorGraph;
  if (typeof patch.gpgpuNodeColorEnabled === 'boolean') out.gpgpuNodeColorEnabled = patch.gpgpuNodeColorEnabled;
  return out;
}

export type NodeColorWindowHostMessage =
  | { type: 'node-color-window-connect'; sessionId: string; slice: NodeColorWindowSlice }
  | { type: 'node-color-window-slice'; sessionId: string; slice: NodeColorWindowSlice };

export type NodeColorWindowClientMessage =
  | { type: 'node-color-window-ready'; sessionId: string }
  | { type: 'node-color-window-patch'; sessionId: string; patch: NodeColorWindowPatch }
  | { type: 'node-color-window-closed'; sessionId: string };

export function isNodeColorWindowHostMessage(value: unknown): value is NodeColorWindowHostMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('node-color-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'node-color-window-connect' || v.type === 'node-color-window-slice');
}

export function isNodeColorWindowClientMessage(value: unknown): value is NodeColorWindowClientMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('node-color-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'node-color-window-ready'
      || v.type === 'node-color-window-patch'
      || v.type === 'node-color-window-closed');
}

export function createNodeColorWindowSessionId() {
  return `node-color-window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildNodeColorWindowUrl(baseHref: string, sessionId: string) {
  const url = new URL(baseHref);
  url.searchParams.set(NODE_COLOR_WINDOW_MODE_PARAM, NODE_COLOR_WINDOW_MODE_VALUE);
  url.searchParams.set(NODE_COLOR_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}

export function nodeColorWindowFeatures() {
  return 'width=920,height=760,resizable=yes,scrollbars=yes';
}
