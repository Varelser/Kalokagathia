import type { ParticleConfig } from '../types';

/**
 * Pipeline graph window (stage 5 follow-up, user request
 * 2026-11-30): the wiring canvas (PipelineCanvasSection)
 * can be popped out into its own browser window that opens
 * large, at a size and place the user chooses.
 *
 * The mechanism follows the standalone synth window's
 * established discipline (lib/audioBridge.ts):
 *   - the popup is the same app, routed by a URL parameter
 *     (?appMode=pipeline-graph, see AppModeGate);
 *   - host and window talk over postMessage with a session
 *     id and origin checks on both sides;
 *   - the popup never owns the config: the host stays the
 *     single source of truth. The window edits a slice of
 *     the config and sends its writes back as one batched
 *     patch; the host applies the patch through its own
 *     updateConfig and echoes the resulting slice, so a
 *     change on either side reaches the other.
 *
 * Window geometry is a view preference only (the graph
 * layout's discipline): presets and the last-used geometry
 * live in localStorage and never enter the config — this
 * feature adds no config keys.
 */

export const PIPELINE_WINDOW_MODE_PARAM = 'appMode';
export const PIPELINE_WINDOW_MODE_VALUE = 'pipeline-graph';
export const PIPELINE_WINDOW_SESSION_PARAM = 'pipelineBridgeSession';
export const PIPELINE_WINDOW_NAME = 'kalokagathia-pipeline-graph';

export const PIPELINE_WINDOW_GEOMETRY_STORAGE_KEY = 'kalokagathia.pipelineGraphWindow.geometry.v1';
export const PIPELINE_WINDOW_PRESET_STORAGE_KEY = 'kalokagathia.pipelineGraphWindow.preset.v1';

/** The config keys the window needs: the graph's three
 *  saved keys plus the attribute/group context the section
 *  reads for its save path and WebGPU coverage analysis. */
export const PIPELINE_WINDOW_SLICE_KEYS = [
  'gpgpuPipelineGraph',
  'gpgpuPipelineGroupAssets',
  'gpgpuPipelineGraphDefinitions',
  'gpgpuParticleRulesLive',
  'gpgpuForceOrder',
  'gpgpuAttrNames',
  'gpgpuAttrNames2',
  'gpgpuAttrExprs',
  'gpgpuAttrChainExprs',
  'gpgpuGroupsData',
  'gpgpuAttrDynEnabled',
  'gpgpuAttrFeedbackEnabled',
  'gpgpuAttrChainEnabled',
] as const;

export type PipelineWindowSliceKey = (typeof PIPELINE_WINDOW_SLICE_KEYS)[number];
export type PipelineWindowSlice = Pick<ParticleConfig, PipelineWindowSliceKey>;
export type PipelineWindowPatch = Partial<ParticleConfig>;

export function buildPipelineWindowSlice(config: ParticleConfig): PipelineWindowSlice {
  const slice = {} as Record<string, unknown>;
  for (const key of PIPELINE_WINDOW_SLICE_KEYS) {
    slice[key] = config[key];
  }
  return slice as PipelineWindowSlice;
}

/** Keep only slice keys from an incoming patch, so a window
 *  can never write outside the graph's surface. */
export function pickPipelineWindowPatch(patch: PipelineWindowPatch): PipelineWindowPatch {
  const picked: Record<string, unknown> = {};
  for (const key of PIPELINE_WINDOW_SLICE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      picked[key] = (patch as Record<string, unknown>)[key];
    }
  }
  return picked as PipelineWindowPatch;
}

// -- bridge messages -----------------------------------------------------------

export type PipelineWindowHostMessage =
  | { type: 'pipeline-window-connect'; sessionId: string; slice: PipelineWindowSlice; isPublicLibrary: boolean }
  | { type: 'pipeline-window-slice'; sessionId: string; slice: PipelineWindowSlice };

export type PipelineWindowClientMessage =
  | { type: 'pipeline-window-ready'; sessionId: string }
  | { type: 'pipeline-window-patch'; sessionId: string; patch: PipelineWindowPatch }
  | { type: 'pipeline-window-closed'; sessionId: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isPipelineWindowHostMessage(value: unknown): value is PipelineWindowHostMessage {
  return isObject(value)
    && typeof value.type === 'string'
    && typeof value.sessionId === 'string'
    && value.type.startsWith('pipeline-window-')
    && (value.type === 'pipeline-window-connect' || value.type === 'pipeline-window-slice');
}

export function isPipelineWindowClientMessage(value: unknown): value is PipelineWindowClientMessage {
  return isObject(value)
    && typeof value.type === 'string'
    && typeof value.sessionId === 'string'
    && value.type.startsWith('pipeline-window-')
    && (value.type === 'pipeline-window-ready'
      || value.type === 'pipeline-window-patch'
      || value.type === 'pipeline-window-closed');
}

export function createPipelineWindowSessionId() {
  return `pipeline-window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildPipelineGraphWindowUrl(baseHref: string, sessionId: string) {
  const url = new URL(baseHref);
  url.searchParams.set(PIPELINE_WINDOW_MODE_PARAM, PIPELINE_WINDOW_MODE_VALUE);
  url.searchParams.set(PIPELINE_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}

// -- window geometry -----------------------------------------------------------

export type PipelineWindowPreset = 'last' | 'right-half' | 'left-half' | 'full';

export const PIPELINE_WINDOW_PRESETS: readonly PipelineWindowPreset[] = ['last', 'right-half', 'left-half', 'full'];

export interface PipelineWindowGeometry {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PipelineWindowAvail {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const PIPELINE_WINDOW_MIN_WIDTH = 420;
export const PIPELINE_WINDOW_MIN_HEIGHT = 320;

function clampGeometry(geometry: PipelineWindowGeometry, avail: PipelineWindowAvail): PipelineWindowGeometry {
  const width = Math.round(Math.min(Math.max(geometry.width, PIPELINE_WINDOW_MIN_WIDTH), Math.max(avail.width, PIPELINE_WINDOW_MIN_WIDTH)));
  const height = Math.round(Math.min(Math.max(geometry.height, PIPELINE_WINDOW_MIN_HEIGHT), Math.max(avail.height, PIPELINE_WINDOW_MIN_HEIGHT)));
  const maxLeft = avail.left + Math.max(0, avail.width - width);
  const maxTop = avail.top + Math.max(0, avail.height - height);
  return {
    left: Math.round(Math.min(Math.max(geometry.left, avail.left), maxLeft)),
    top: Math.round(Math.min(Math.max(geometry.top, avail.top), maxTop)),
    width,
    height,
  };
}

/** The default when nothing was ever stored: large and
 *  centred (85% of the available screen). */
export function defaultPipelineWindowGeometry(avail: PipelineWindowAvail): PipelineWindowGeometry {
  const width = Math.round(avail.width * 0.85);
  const height = Math.round(avail.height * 0.85);
  return clampGeometry({
    left: avail.left + Math.round((avail.width - width) / 2),
    top: avail.top + Math.round((avail.height - height) / 2),
    width,
    height,
  }, avail);
}

export function resolvePipelineWindowGeometry(
  preset: PipelineWindowPreset,
  avail: PipelineWindowAvail,
  stored: PipelineWindowGeometry | null,
): PipelineWindowGeometry {
  switch (preset) {
    case 'full':
      return clampGeometry({ left: avail.left, top: avail.top, width: avail.width, height: avail.height }, avail);
    case 'right-half': {
      const width = Math.round(avail.width / 2);
      return clampGeometry({ left: avail.left + avail.width - width, top: avail.top, width, height: avail.height }, avail);
    }
    case 'left-half': {
      const width = Math.round(avail.width / 2);
      return clampGeometry({ left: avail.left, top: avail.top, width, height: avail.height }, avail);
    }
    case 'last':
    default:
      return stored ? clampGeometry(stored, avail) : defaultPipelineWindowGeometry(avail);
  }
}

export function pipelineWindowFeatures(geometry: PipelineWindowGeometry): string {
  return `popup=yes,width=${geometry.width},height=${geometry.height},left=${geometry.left},top=${geometry.top},resizable=yes,scrollbars=yes`;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function isFiniteGeometry(value: unknown): value is PipelineWindowGeometry {
  if (!isObject(value)) return false;
  return Number.isFinite(value.left) && Number.isFinite(value.top)
    && Number.isFinite(value.width) && Number.isFinite(value.height);
}

export function loadPipelineWindowGeometry(storage: StorageLike | undefined): PipelineWindowGeometry | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PIPELINE_WINDOW_GEOMETRY_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isFiniteGeometry(parsed)
      ? { left: parsed.left, top: parsed.top, width: parsed.width, height: parsed.height }
      : null;
  } catch {
    return null;
  }
}

export function savePipelineWindowGeometry(storage: StorageLike | undefined, geometry: PipelineWindowGeometry): void {
  if (!storage) return;
  try {
    storage.setItem(PIPELINE_WINDOW_GEOMETRY_STORAGE_KEY, JSON.stringify(geometry));
  } catch {
    /* storage unavailable — the window simply opens at the default next time */
  }
}

export function loadPipelineWindowPreset(storage: StorageLike | undefined): PipelineWindowPreset {
  if (!storage) return 'last';
  try {
    const raw = storage.getItem(PIPELINE_WINDOW_PRESET_STORAGE_KEY);
    return PIPELINE_WINDOW_PRESETS.includes(raw as PipelineWindowPreset) ? (raw as PipelineWindowPreset) : 'last';
  } catch {
    return 'last';
  }
}

export function savePipelineWindowPreset(storage: StorageLike | undefined, preset: PipelineWindowPreset): void {
  if (!storage) return;
  try {
    storage.setItem(PIPELINE_WINDOW_PRESET_STORAGE_KEY, preset);
  } catch {
    /* storage unavailable */
  }
}
