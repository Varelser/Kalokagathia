import type { ParticleConfig } from '../types';
/**
 * Pyro source list editor window (WP23 smoke rows): the source
 * list of the Pyro grid solver is a large editing surface
 * (up to 8 sources x 7 fields), so per the shell rules it is
 * authored in its own window instead of being crammed into the
 * control panel, which keeps only a summary row.
 *
 * The mechanism follows the pipeline graph window's established
 * discipline (lib/pipelineGraphWindow.ts):
 *   - the popup is the same app, routed by a URL parameter
 *     (?appMode=pyro-sources, see AppModeGate);
 *   - host and window talk over postMessage with a session id
 *     and origin checks on both sides;
 *   - the popup never owns the config: the host stays the single
 *     source of truth. The window edits the gpgpuPyroSources
 *     slice and sends its writes back as a patch; the host
 *     applies the patch through its own updateConfig and echoes
 *     the resulting slice.
 */
export const PYRO_SOURCE_WINDOW_MODE_PARAM = 'appMode';
export const PYRO_SOURCE_WINDOW_MODE_VALUE = 'pyro-sources';
export const PYRO_SOURCE_WINDOW_SESSION_PARAM = 'pyroSourceBridgeSession';
export const PYRO_SOURCE_WINDOW_NAME = 'kalokagathia-pyro-sources';

export type PyroSourceWindowSlice = Pick<ParticleConfig, 'gpgpuPyroSources'>;
export type PyroSourceWindowPatch = Partial<Pick<ParticleConfig, 'gpgpuPyroSources'>>;

export function buildPyroSourceWindowSlice(config: ParticleConfig): PyroSourceWindowSlice {
  return { gpgpuPyroSources: config.gpgpuPyroSources };
}

/** Keep only the slice key from an incoming patch, so the
 *  window can never write outside the source list's surface. */
export function pickPyroSourceWindowPatch(patch: PyroSourceWindowPatch): PyroSourceWindowPatch {
  const out: PyroSourceWindowPatch = {};
  if (typeof patch.gpgpuPyroSources === 'string') out.gpgpuPyroSources = patch.gpgpuPyroSources;
  return out;
}

export type PyroSourceWindowHostMessage =
  | { type: 'pyro-source-window-connect'; sessionId: string; slice: PyroSourceWindowSlice }
  | { type: 'pyro-source-window-slice'; sessionId: string; slice: PyroSourceWindowSlice };

export type PyroSourceWindowClientMessage =
  | { type: 'pyro-source-window-ready'; sessionId: string }
  | { type: 'pyro-source-window-patch'; sessionId: string; patch: PyroSourceWindowPatch }
  | { type: 'pyro-source-window-closed'; sessionId: string };

export function isPyroSourceWindowHostMessage(value: unknown): value is PyroSourceWindowHostMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('pyro-source-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'pyro-source-window-connect' || v.type === 'pyro-source-window-slice');
}

export function isPyroSourceWindowClientMessage(value: unknown): value is PyroSourceWindowClientMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('pyro-source-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'pyro-source-window-ready'
      || v.type === 'pyro-source-window-patch'
      || v.type === 'pyro-source-window-closed');
}

export function createPyroSourceWindowSessionId() {
  return `pyro-source-window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildPyroSourceWindowUrl(baseHref: string, sessionId: string) {
  const url = new URL(baseHref);
  url.searchParams.set(PYRO_SOURCE_WINDOW_MODE_PARAM, PYRO_SOURCE_WINDOW_MODE_VALUE);
  url.searchParams.set(PYRO_SOURCE_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}

export function pyroSourceWindowFeatures() {
  return 'width=760,height=680,resizable=yes,scrollbars=yes';
}
