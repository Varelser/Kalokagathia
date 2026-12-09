import type { ParticleConfig } from '../types';

/**
 * Bridge between the control panel and the PBR light editor
 * window (components/PbrLightsWindow.tsx). The window is a
 * separate browser window running this same app, routed by
 * ?appMode=pbr-lights — the same mechanism as the curve asset
 * editor (lib/curveAssetWindow.ts) and the shape graph asset
 * manager (lib/shapeGraphAssetWindow.ts).
 *
 * The popup never owns the config. The host (the panel row)
 * holds the config, applies the window's patches through
 * updateConfig, and echoes the slice back so the popup stays
 * in sync. Patches are restricted to the one document key
 * (gpgpuPbrLights): the window authors the custom light
 * array and nothing else. The slice also carries
 * gpgpuPbrLightPreset read-only, so the window can show
 * which preset stands while no custom array is in effect.
 *
 * Message law (same as the other bridges): a per-open
 * session id rides in the popup URL and in every message;
 * both sides check origin and session before acting.
 */

export const PBR_LIGHT_WINDOW_MODE_PARAM = 'appMode';
export const PBR_LIGHT_WINDOW_MODE_VALUE = 'pbr-lights';
export const PBR_LIGHT_WINDOW_SESSION_PARAM = 'pbrLightBridgeSession';
export const PBR_LIGHT_WINDOW_NAME = 'kalokagathia-pbr-lights';
export const PBR_LIGHT_WINDOW_FEATURES = 'width=860,height=680,resizable=yes,scrollbars=yes';

export type PbrLightWindowSlice = Pick<ParticleConfig, 'gpgpuPbrLights' | 'gpgpuPbrLightPreset'>;

export type PbrLightWindowPatch = Partial<Pick<ParticleConfig, 'gpgpuPbrLights'>>;

export type PbrLightWindowHostMessage =
  | { type: 'pbr-light-window-connect'; sessionId: string; slice: PbrLightWindowSlice }
  | { type: 'pbr-light-window-slice'; sessionId: string; slice: PbrLightWindowSlice };

export type PbrLightWindowClientMessage =
  | { type: 'pbr-light-window-ready'; sessionId: string }
  | { type: 'pbr-light-window-patch'; sessionId: string; patch: PbrLightWindowPatch }
  | { type: 'pbr-light-window-closed'; sessionId: string };

const CLIENT_MESSAGE_TYPES = new Set([
  'pbr-light-window-ready',
  'pbr-light-window-patch',
  'pbr-light-window-closed',
]);

export function createPbrLightWindowSessionId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildPbrLightWindowSlice(config: ParticleConfig): PbrLightWindowSlice {
  return {
    gpgpuPbrLights: typeof config.gpgpuPbrLights === 'string' ? config.gpgpuPbrLights : '',
    gpgpuPbrLightPreset: config.gpgpuPbrLightPreset === 'studio' ? 'studio' : 'single',
  };
}

/** Keep only the one writable key, and only as a string —
 *  the window cannot smuggle other config keys through the
 *  patch channel. */
export function pickPbrLightWindowPatch(value: unknown): PbrLightWindowPatch {
  if (!value || typeof value !== 'object') return {};
  const raw = value as Record<string, unknown>;
  const patch: PbrLightWindowPatch = {};
  if (typeof raw.gpgpuPbrLights === 'string') {
    patch.gpgpuPbrLights = raw.gpgpuPbrLights;
  }
  return patch;
}

export function isPbrLightWindowClientMessage(
  value: unknown,
  sessionId: string,
): value is PbrLightWindowClientMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Record<string, unknown>;
  return (
    typeof message.type === 'string'
    && CLIENT_MESSAGE_TYPES.has(message.type)
    && message.sessionId === sessionId
  );
}

export function isPbrLightWindowHostMessage(
  value: unknown,
  sessionId: string,
): value is PbrLightWindowHostMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Record<string, unknown>;
  return (
    (message.type === 'pbr-light-window-connect' || message.type === 'pbr-light-window-slice')
    && message.sessionId === sessionId
  );
}

export function buildPbrLightWindowUrl(baseUrl: string, sessionId: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set(PBR_LIGHT_WINDOW_MODE_PARAM, PBR_LIGHT_WINDOW_MODE_VALUE);
  url.searchParams.set(PBR_LIGHT_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}
