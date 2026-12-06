/**
 * Extension viewer window (EXT-2, EXT-METHOD-DESIGN): the
 * read-only viewer for one registered extension package,
 * opened from the settings page's Extensions section.
 *
 * Per the shell rules a large surface is not crammed into
 * storage: the viewer is the same app routed by a URL
 * parameter (?appMode=extension-view, see AppModeGate), one
 * window at a time, and closing it returns fully to the host.
 * The window owns nothing: the extension store
 * (lib/gpgpuExtensionStore.ts) lives in this origin's
 * localStorage, so the viewer reads the same records the
 * host registered — no bridge and no second source of truth.
 */
export const EXTENSION_WINDOW_MODE_PARAM = 'appMode';
export const EXTENSION_WINDOW_MODE_VALUE = 'extension-view';
export const EXTENSION_WINDOW_ID_PARAM = 'extensionId';
export const EXTENSION_WINDOW_NAME = 'kalokagathia-extension-view';

export function buildExtensionWindowUrl(id: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set(EXTENSION_WINDOW_MODE_PARAM, EXTENSION_WINDOW_MODE_VALUE);
  url.searchParams.set(EXTENSION_WINDOW_ID_PARAM, id);
  return url.toString();
}

export function parseExtensionWindowId(search: string): string | null {
  const id = new URLSearchParams(search).get(EXTENSION_WINDOW_ID_PARAM);
  return id && id.length > 0 ? id : null;
}
