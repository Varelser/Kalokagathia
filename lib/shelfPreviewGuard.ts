/**
 * R1 M-2 / M-8 / L-1: small pure helpers for the shelf hover preview
 * (components/controlPanelShelfPreview.tsx).
 */

/** Value used when the contact amount cannot be computed (no contact). */
export function safeContactAmount<C>(config: C, compute: (config: C) => number): number {
  try {
    const value = compute(config);
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  } catch (error) {
    console.warn('[kalokagathia] shelf preview: contact amount failed, using 0:', error);
    return 0;
  }
}

/** Technical error strings can be very long; the 168px frame shows a short one. */
export function truncateErrorMessage(message: string, max = 80): string {
  const flat = message.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, Math.max(0, max - 1))}…` : flat;
}

const identityTokens = new WeakMap<object, number>();
let nextIdentityToken = 1;

/** Stable small integer per object identity; changes when the object is replaced. */
export function configIdentityToken(value: object | null | undefined): number {
  if (!value) return 0;
  let token = identityTokens.get(value);
  if (token === undefined) {
    token = nextIdentityToken;
    nextIdentityToken += 1;
    identityTokens.set(value, token);
  }
  return token;
}

export const SHELF_PREVIEW_DEBOUNCE_KEY = 'kalokagathia.shelfPreviewDebounceMs';
export const SHELF_PREVIEW_DEBOUNCE_DEFAULT_MS = 100;

/**
 * Hover → preview-scene delay. Every hover target change mounts a new
 * AppScene (a separate WebGL context); sweeping the pointer across the
 * shelf used to create one per card passed. A short settle delay skips
 * the cards the pointer merely crosses. Quality is untouched (the
 * preview that finally mounts is identical); set the key to 0 to restore
 * the previous immediate behaviour.
 */
export function readShelfPreviewDebounceMs(
  storage: { getItem(key: string): string | null } | null | undefined,
): number {
  try {
    const raw = storage?.getItem(SHELF_PREVIEW_DEBOUNCE_KEY);
    if (raw === null || raw === undefined || raw === '') return SHELF_PREVIEW_DEBOUNCE_DEFAULT_MS;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return SHELF_PREVIEW_DEBOUNCE_DEFAULT_MS;
    return Math.min(1000, Math.floor(parsed));
  } catch {
    return SHELF_PREVIEW_DEBOUNCE_DEFAULT_MS;
  }
}
