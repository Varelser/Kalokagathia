import type { Layer2Type, ParticleConfig } from '../types';
import {
  pipelineWindowFeatures,
  resolvePipelineWindowGeometry,
  type PipelineWindowAvail,
  type PipelineWindowGeometry,
} from './pipelineGraphWindow';

/**
 * Node graph window (unit U3): the Play tab's node graph
 * (GraphSection in components/controlPanelPlayTabGraph.tsx)
 * can be popped out into its own browser window.
 *
 * The mechanism follows the pipeline graph window
 * (lib/pipelineGraphWindow.ts), which itself follows the
 * standalone synth window's discipline:
 *   - the popup is the same app, routed by a URL parameter
 *     (?appMode=node-graph, see AppModeGate);
 *   - host and window talk over postMessage with a session
 *     id and origin checks on both sides;
 *   - the popup never owns the config: the host stays the
 *     single source of truth. The window renders the same
 *     GraphSection over a mirrored slice of the config and
 *     sends its writes back — plain key writes as one
 *     batched patch, motion-array writes as their own
 *     message so the host runs them through its own
 *     updateMotionArray (public-library and layer locks are
 *     then enforced on the host, exactly as for an in-panel
 *     edit). The host echoes the resulting slice, so a
 *     change on either side reaches the other.
 *
 * The node layout and window geometry are view preferences
 * only (localStorage); this feature adds no config keys.
 */

export const NODE_GRAPH_WINDOW_MODE_PARAM = 'appMode';
export const NODE_GRAPH_WINDOW_MODE_VALUE = 'node-graph';
export const NODE_GRAPH_WINDOW_SESSION_PARAM = 'nodeGraphBridgeSession';
export const NODE_GRAPH_WINDOW_NAME = 'kalokagathia-node-graph';

export const NODE_GRAPH_WINDOW_GEOMETRY_STORAGE_KEY = 'kalokagathia.nodeGraphWindow.geometry.v1';

/** Every config key GraphSection reads. The window renders
 *  only from these, and may write only these. Keep in step
 *  with GraphSection (scripts/node-graph-window-u3.test.mjs
 *  scans its source and fails on a key missing here). */
export const NODE_GRAPH_WINDOW_SLICE_KEYS = [
  // node on/off
  'layer1Enabled',
  'layer2Enabled',
  'layer3Enabled',
  'gpgpuEnabled',
  // Layer 2 · Source
  'layer2Source',
  'layer2SourceSpread',
  'layer2SourceCount',
  'layer2SourceRouteEnabled',
  'layer2SourceRouteFrom',
  // Layer 2 · Motion
  'layer2Type',
  'layer2FlowSpeed',
  'layer2Complexity',
  'layer2MotionMix',
  'layer2Motions',
  'layer2MotionChainEnabled',
  'layer2MotionChain',
  'layer2MotionRouteEnabled',
  'layer2MotionRouteFrom',
  'layer2MotionGraphEnabled',
  'layer2MotionGraph',
  'layer2MotionDagEnabled',
  'layer2MotionDag',
  'layer2MotionDagOutput',
  'layer2PositionFeedbackEnabled',
  'layer2PositionFeedback',
  'layer2PositionFeedbackDecay',
  'layer2WarpEnabled',
  'layer2WarpAmount',
  'layer2WarpScale',
  // Layer 2 · Render
  'layer2SpriteMode',
  'layer2ConnectionStyle',
  'layer2Count',
  'layer2BaseSize',
  // Layer 3 · Source
  'layer3Source',
  'layer3SourceSpread',
  'layer3SourceCount',
  'layer3SourceRouteEnabled',
  'layer3SourceRouteFrom',
  // Layer 3 · Motion
  'layer3Type',
  'layer3FlowSpeed',
  'layer3Complexity',
  'layer3MotionMix',
  'layer3Motions',
  'layer3MotionChainEnabled',
  'layer3MotionChain',
  'layer3MotionRouteEnabled',
  'layer3MotionRouteFrom',
  'layer3MotionGraphEnabled',
  'layer3MotionGraph',
  'layer3MotionDagEnabled',
  'layer3MotionDag',
  'layer3MotionDagOutput',
  'layer3PositionFeedbackEnabled',
  'layer3PositionFeedback',
  'layer3PositionFeedbackDecay',
  'layer3WarpEnabled',
  'layer3WarpAmount',
  'layer3WarpScale',
  // Layer 3 · Render
  'layer3SpriteMode',
  'layer3ConnectionStyle',
  'layer3Count',
  'layer3BaseSize',
  // Layer 1 · Core
  'layer1Count',
  'layer1SourceCount',
  'layer1SourceSpread',
  // GPGPU
  'gpgpuEmitShape',
  'gpgpuBounceRadius',
  'gpgpuSeed',
] as const;

export type NodeGraphWindowSliceKey = (typeof NODE_GRAPH_WINDOW_SLICE_KEYS)[number];
export type NodeGraphWindowSlice = Pick<ParticleConfig, NodeGraphWindowSliceKey>;
export type NodeGraphWindowPatch = Partial<ParticleConfig>;
export type NodeGraphMotionArrayKey = 'layer2Motions' | 'layer3Motions';

export function buildNodeGraphWindowSlice(config: ParticleConfig): NodeGraphWindowSlice {
  const slice = {} as Record<string, unknown>;
  for (const key of NODE_GRAPH_WINDOW_SLICE_KEYS) {
    slice[key] = config[key];
  }
  return slice as NodeGraphWindowSlice;
}

/** Keep only slice keys from an incoming patch, so a window
 *  can never write outside the node graph's surface. */
export function pickNodeGraphWindowPatch(patch: NodeGraphWindowPatch): NodeGraphWindowPatch {
  const picked: Record<string, unknown> = {};
  for (const key of NODE_GRAPH_WINDOW_SLICE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      picked[key] = (patch as Record<string, unknown>)[key];
    }
  }
  return picked as NodeGraphWindowPatch;
}

/** Merge an incoming slice into a local config; returns the
 *  same object when nothing changed (so React can skip). */
export function mergeNodeGraphWindowSlice<T extends Record<string, unknown>>(prev: T, slice: Partial<NodeGraphWindowSlice>): T {
  let changed = false;
  const next = { ...prev } as Record<string, unknown>;
  for (const key of NODE_GRAPH_WINDOW_SLICE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(slice, key)) continue;
    const incoming = (slice as Record<string, unknown>)[key];
    if (JSON.stringify(prev[key]) !== JSON.stringify(incoming)) {
      next[key] = incoming;
      changed = true;
    }
  }
  return changed ? (next as T) : prev;
}

/** The local mirror of the host's updateMotionArray (the
 *  window applies it at once; the host's echo then settles
 *  the authoritative value). */
export function applyNodeGraphMotionArray(
  current: readonly Layer2Type[] | undefined,
  index: number,
  value: Layer2Type,
): Layer2Type[] {
  const next = [...(current ?? [])];
  while (next.length <= index) next.push('flow');
  next[index] = value;
  return next;
}

// -- bridge messages -----------------------------------------------------------

export type NodeGraphWindowHostMessage =
  | { type: 'node-graph-window-connect'; sessionId: string; slice: NodeGraphWindowSlice; isPublicLibrary: boolean }
  | { type: 'node-graph-window-slice'; sessionId: string; slice: NodeGraphWindowSlice; isPublicLibrary: boolean };

export type NodeGraphWindowClientMessage =
  | { type: 'node-graph-window-ready'; sessionId: string }
  | { type: 'node-graph-window-patch'; sessionId: string; patch: NodeGraphWindowPatch }
  | { type: 'node-graph-window-motion-array'; sessionId: string; key: NodeGraphMotionArrayKey; index: number; value: Layer2Type }
  | { type: 'node-graph-window-closed'; sessionId: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isNodeGraphWindowHostMessage(value: unknown): value is NodeGraphWindowHostMessage {
  return isObject(value)
    && typeof value.sessionId === 'string'
    && (value.type === 'node-graph-window-connect' || value.type === 'node-graph-window-slice')
    && isObject(value.slice)
    && typeof value.isPublicLibrary === 'boolean';
}

export function isNodeGraphWindowClientMessage(value: unknown): value is NodeGraphWindowClientMessage {
  if (!isObject(value) || typeof value.sessionId !== 'string') return false;
  switch (value.type) {
    case 'node-graph-window-ready':
    case 'node-graph-window-closed':
      return true;
    case 'node-graph-window-patch':
      return isObject(value.patch);
    case 'node-graph-window-motion-array':
      return (value.key === 'layer2Motions' || value.key === 'layer3Motions')
        && Number.isInteger(value.index)
        && (value.index as number) >= 0
        && (value.index as number) < 8
        && typeof value.value === 'string';
    default:
      return false;
  }
}

export function createNodeGraphWindowSessionId() {
  return `node-graph-window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildNodeGraphWindowUrl(baseHref: string, sessionId: string) {
  const url = new URL(baseHref);
  url.searchParams.set(NODE_GRAPH_WINDOW_MODE_PARAM, NODE_GRAPH_WINDOW_MODE_VALUE);
  url.searchParams.set(NODE_GRAPH_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}

// -- window geometry -----------------------------------------------------------
// Same clamp/default rules as the pipeline window (reused),
// under this window's own storage key.

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function isFiniteGeometry(value: unknown): value is PipelineWindowGeometry {
  if (!isObject(value)) return false;
  return Number.isFinite(value.left) && Number.isFinite(value.top)
    && Number.isFinite(value.width) && Number.isFinite(value.height);
}

export function loadNodeGraphWindowGeometry(storage: StorageLike | undefined): PipelineWindowGeometry | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(NODE_GRAPH_WINDOW_GEOMETRY_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isFiniteGeometry(parsed)
      ? { left: parsed.left, top: parsed.top, width: parsed.width, height: parsed.height }
      : null;
  } catch {
    return null;
  }
}

export function saveNodeGraphWindowGeometry(storage: StorageLike | undefined, geometry: PipelineWindowGeometry): void {
  if (!storage) return;
  try {
    storage.setItem(NODE_GRAPH_WINDOW_GEOMETRY_STORAGE_KEY, JSON.stringify(geometry));
  } catch {
    /* storage unavailable — the window simply opens at the default next time */
  }
}

/** Last stored geometry (clamped into the screen), or the
 *  large centred default when nothing was stored. */
export function nodeGraphWindowFeatures(avail: PipelineWindowAvail, stored: PipelineWindowGeometry | null): string {
  return pipelineWindowFeatures(resolvePipelineWindowGeometry('last', avail, stored));
}
