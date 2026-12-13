import {
  SCRIPT_TARGETS,
  type GpgpuScriptConfigSlice,
} from './gpgpuScriptBake';

/**
 * Script bake authoring window (script bundle, authoring
 * window unit): the script's editing surface — source,
 * target, seed, checks and results — is a large surface,
 * so per the shell rules it is authored in its own window
 * instead of being crammed into the control panel, which
 * keeps only a summary row (the Script Bake block).
 *
 * The mechanism follows the established window discipline
 * (lib/pyroSourceWindow.ts, lib/curveAssetWindow.ts):
 *   - the popup is the same app, routed by a URL parameter
 *     (?appMode=script-bake, see AppModeGate);
 *   - host and window talk over postMessage with a session
 *     id and origin checks on both sides;
 *   - the popup never owns the config: the host stays the
 *     single source of truth. The window edits the six
 *     gpgpuScript* keys' slice and sends its writes back as
 *     a patch; the host validates the merged slice through
 *     the script contract and echoes the resulting slice.
 *
 * Only four keys are window-writable: enabled, target,
 * source and seed. The format version and the recorded
 * output hash are foundation-side state — the window
 * displays them but a patch can never move them.
 */

export const SCRIPT_BAKE_WINDOW_MODE_PARAM = 'appMode';
export const SCRIPT_BAKE_WINDOW_MODE_VALUE = 'script-bake';
export const SCRIPT_BAKE_WINDOW_SESSION_PARAM = 'scriptBakeBridgeSession';
export const SCRIPT_BAKE_WINDOW_NAME = 'kalokagathia-script-bake';

export type ScriptBakeWindowSlice = GpgpuScriptConfigSlice;
export type ScriptBakeWindowPatch = Partial<Pick<GpgpuScriptConfigSlice,
  'gpgpuScriptEnabled' | 'gpgpuScriptTarget' | 'gpgpuScriptSource' | 'gpgpuScriptSeed'>>;

export function buildScriptBakeWindowSlice(config: GpgpuScriptConfigSlice): ScriptBakeWindowSlice {
  return {
    gpgpuScriptEnabled: config.gpgpuScriptEnabled,
    gpgpuScriptTarget: config.gpgpuScriptTarget,
    gpgpuScriptSource: config.gpgpuScriptSource,
    gpgpuScriptSeed: config.gpgpuScriptSeed,
    gpgpuScriptFormatVersion: config.gpgpuScriptFormatVersion,
    gpgpuScriptOutputHash: config.gpgpuScriptOutputHash,
  };
}

/** Keep only the writable keys from an incoming patch, so
 *  the window can never write outside the script's
 *  authoring surface (never the format version or the
 *  recorded output hash). */
export function pickScriptBakeWindowPatch(patch: ScriptBakeWindowPatch): ScriptBakeWindowPatch {
  const out: ScriptBakeWindowPatch = {};
  if (typeof patch.gpgpuScriptEnabled === 'boolean') out.gpgpuScriptEnabled = patch.gpgpuScriptEnabled;
  if (typeof patch.gpgpuScriptTarget === 'string'
    && (SCRIPT_TARGETS as readonly string[]).includes(patch.gpgpuScriptTarget)) {
    out.gpgpuScriptTarget = patch.gpgpuScriptTarget as ScriptBakeWindowPatch['gpgpuScriptTarget'];
  }
  if (typeof patch.gpgpuScriptSource === 'string') out.gpgpuScriptSource = patch.gpgpuScriptSource;
  if (typeof patch.gpgpuScriptSeed === 'number' && Number.isFinite(patch.gpgpuScriptSeed)) {
    out.gpgpuScriptSeed = Math.min(4294967295, Math.max(0, Math.floor(patch.gpgpuScriptSeed)));
  }
  return out;
}

export type ScriptBakeWindowHostMessage =
  | { type: 'script-bake-window-connect'; sessionId: string; slice: ScriptBakeWindowSlice }
  | { type: 'script-bake-window-slice'; sessionId: string; slice: ScriptBakeWindowSlice }
  | { type: 'script-bake-window-bake-result'; sessionId: string; ok: boolean; summary: string; outputHash: string };

export type ScriptBakeWindowClientMessage =
  | { type: 'script-bake-window-ready'; sessionId: string }
  | { type: 'script-bake-window-patch'; sessionId: string; patch: ScriptBakeWindowPatch }
  | { type: 'script-bake-window-run-bake'; sessionId: string; source: string }
  | { type: 'script-bake-window-closed'; sessionId: string };

/** Structural check of a config slice payload
 *  (S2-20 / MED-11): the six fields with their types,
 *  the target inside the script contract's set. This is
 *  a shape check, not the script validation — the host
 *  still runs validateScriptConfig on what it applies. */
export function isScriptBakeWindowSlice(value: unknown): value is ScriptBakeWindowSlice {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.gpgpuScriptEnabled === 'boolean'
    && typeof v.gpgpuScriptTarget === 'string'
    && (SCRIPT_TARGETS as readonly string[]).includes(v.gpgpuScriptTarget)
    && typeof v.gpgpuScriptSource === 'string'
    && typeof v.gpgpuScriptSeed === 'number' && Number.isFinite(v.gpgpuScriptSeed)
    && typeof v.gpgpuScriptFormatVersion === 'number' && Number.isFinite(v.gpgpuScriptFormatVersion)
    && typeof v.gpgpuScriptOutputHash === 'string';
}

export function isScriptBakeWindowHostMessage(value: unknown): value is ScriptBakeWindowHostMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown; slice?: unknown; ok?: unknown; summary?: unknown; outputHash?: unknown };
  if (typeof v.type !== 'string'
    || !v.type.startsWith('script-bake-window-')
    || typeof v.sessionId !== 'string') return false;
  // S2-20 / MED-11: the envelope alone is not enough —
  // each variant's payload is shape-checked, because the
  // consumers dereference it directly.
  switch (v.type) {
    case 'script-bake-window-connect':
    case 'script-bake-window-slice':
      return isScriptBakeWindowSlice(v.slice);
    case 'script-bake-window-bake-result':
      return typeof v.ok === 'boolean'
        && typeof v.summary === 'string'
        && typeof v.outputHash === 'string';
    default:
      return false;
  }
}

export function isScriptBakeWindowClientMessage(value: unknown): value is ScriptBakeWindowClientMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown; patch?: unknown; source?: unknown };
  if (typeof v.type !== 'string'
    || !v.type.startsWith('script-bake-window-')
    || typeof v.sessionId !== 'string') return false;
  switch (v.type) {
    case 'script-bake-window-ready':
    case 'script-bake-window-closed':
      return true;
    case 'script-bake-window-patch':
      // The payload is part of the contract (MED-04, review
      // S2 #17): a missing or null patch used to pass this
      // guard and throw inside pickScriptBakeWindowPatch.
      return typeof v.patch === 'object' && v.patch !== null && !Array.isArray(v.patch);
    case 'script-bake-window-run-bake':
      return typeof v.source === 'string';
    default:
      return false;
  }
}

export function createScriptBakeWindowSessionId() {
  return `script-bake-window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildScriptBakeWindowUrl(baseHref: string, sessionId: string) {
  const url = new URL(baseHref);
  url.searchParams.set(SCRIPT_BAKE_WINDOW_MODE_PARAM, SCRIPT_BAKE_WINDOW_MODE_VALUE);
  url.searchParams.set(SCRIPT_BAKE_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}

export function scriptBakeWindowFeatures() {
  return 'popup=yes,width=880,height=760,resizable=yes,scrollbars=yes';
}
