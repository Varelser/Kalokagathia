import type { PresetRecord } from '../types';
import { parsePersistedPresetRecords } from './appStateLibrary';
import { getHydratedPayload, LS_MIRROR_MAX_CHARS, USER_PRESETS_PAYLOAD_KEY } from './storageDb';

/**
 * User presets ("My Presets") — the store for records a visitor saved
 * themselves, introduced so the public build can offer saving without
 * unlocking the bundled library.
 *
 * Separation discipline (the whole point of this module):
 * - Records live under their OWN payload key
 *   (`monosphere-user-presets-v1`) in the IndexedDB payload store, never
 *   under the library key (`monosphere-presets-v1`). The bundled library
 *   stays read-only in public scope; nothing here reads or writes it.
 * - The payload format is exactly the library's: a raw JSON array of
 *   PresetRecord with configs compacted against DEFAULT_CONFIG on write
 *   (see lib/presetLibraryPersist.ts) and normalised on read, so a record
 *   saved by an older build (fewer config keys) loads unchanged in
 *   meaning — normalizeConfig fills the missing keys with defaults.
 * - No starter/bundled records are ever seeded into this store: it
 *   starts empty and only ever holds what the visitor saved.
 *
 * This module holds the pure/list logic and the synchronous read path;
 * the React state, hydration fill-in and verified persistence live in
 * lib/useUserPresets.ts, mirroring lib/usePresetLibrary.ts.
 */

export const USER_PRESETS_STORAGE_KEY = USER_PRESETS_PAYLOAD_KEY;

/** Save limit for user presets (decided by the user, 2026-11-30). */
export const USER_PRESET_LIMIT = 2000;

export type UserPresetCapacity =
  | { ok: true }
  | { ok: false; reason: 'limit-reached' };

/**
 * Whether one more record may be added. Overwriting an existing record
 * does not grow the list, so it stays allowed at the limit; creating and
 * duplicating do grow it and are refused here.
 */
export function checkUserPresetCapacity(records: readonly PresetRecord[]): UserPresetCapacity {
  return records.length >= USER_PRESET_LIMIT
    ? { ok: false, reason: 'limit-reached' }
    : { ok: true };
}

const MAX_LOCAL_STORAGE_PAYLOAD_CHARS = LS_MIRROR_MAX_CHARS;

function readLocalStorageRaw(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw || raw.length > MAX_LOCAL_STORAGE_PAYLOAD_CHARS) return null;
    return raw;
  } catch {
    return null;
  }
}

function isWellFormedEmptyArray(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length === 0;
  } catch {
    return false;
  }
}

/**
 * Synchronous read of the persisted user presets: the hydrated
 * IndexedDB payload when hydration has settled, otherwise the
 * localStorage mirror. Returns [] when nothing is stored (an absent or
 * empty payload is "no user presets", never an error).
 */
export function loadUserPresetRecords(): PresetRecord[] {
  const idbRaw = getHydratedPayload(USER_PRESETS_STORAGE_KEY);
  if (typeof idbRaw === 'string') {
    const fromIdb = parsePersistedPresetRecords(idbRaw);
    if (fromIdb) return fromIdb;
    // R4 M-2: an IDB payload that is a well-formed empty array is the
    // authoritative "no user presets" (e.g. after deleting them all), so
    // the possibly stale mirror must not resurrect records. Only an
    // unreadable payload (corrupt / not an array) falls through to the
    // localStorage mirror instead of hiding it behind [].
    if (isWellFormedEmptyArray(idbRaw)) return [];
  }
  const localRaw = readLocalStorageRaw(USER_PRESETS_STORAGE_KEY);
  if (localRaw !== null) {
    return parsePersistedPresetRecords(localRaw) ?? [];
  }
  return [];
}

/**
 * Parses a raw user-preset payload (from either backend) into records.
 * Exposed for the hydration fill-in in useUserPresets and for tests.
 */
export function parseUserPresetRecords(raw: string | null): PresetRecord[] {
  return parsePersistedPresetRecords(raw) ?? [];
}
