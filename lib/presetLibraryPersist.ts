// Verified persistence for the preset library (small-fix bundle, 2026-11-11).
// The library lives in localStorage as a RAW ARRAY of preset records under
// PRESET_STORAGE_KEY. Saving used to be fire-and-forget: a quota error was
// only console.warn'd, and a read-back that did not contain the new record
// went unnoticed (seen once during the AI Phase 2 gate). This helper writes
// and then reads back and verifies — the payload must parse as an array and
// contain every record id — so failures can be surfaced to the user instead
// of silently losing presets.
//
// Why compaction is required (diagnosed 2026-11-11 on the iMac gate): the
// starter library holds 444 records with fully-normalized configs, which
// serialize to ~9.1M characters — above both the app's own 4,000,000-char
// read cap (lib/appStateLibrary.ts ignores larger payloads) and the browser
// localStorage quota. ANY change to the library therefore failed to persist
// at all, silently. Records are stored with their configs compacted to the
// keys that differ from DEFAULT_CONFIG; every reader normalizes configs on
// load (normalizeConfig merges the defaults back), so the stored format —
// a raw array of {id, name, config, ...} records — is unchanged and the
// compaction is lossless. The starter library compacts to ~366K characters.
//
// R3-PERSIST H1 (2026-12-17): "lossless" used to hold only while
// DEFAULT_CONFIG stayed unchanged — compaction dropped keys equal to the
// LIVE default and readers re-filled them from the (possibly newer) live
// default, so changing a default silently changed every saved preset.
// Compaction and expansion now both use the FROZEN baseline in
// lib/presetCompactBaseline.json (a snapshot of DEFAULT_CONFIG taken when
// this fix landed). Rules:
//   - NEVER regenerate or edit that file: it is part of the stored format.
//     Changing it changes the meaning of every already-saved preset.
//   - A key is omitted on save only if it equals the baseline value; on
//     load every reader calls expandPresetConfig (baseline first, stored
//     keys on top) before normalizeConfig fills keys newer than the
//     baseline from the live default.
//   - Keys that are not in the baseline are always stored explicitly.
// Records saved before this fix were compacted against the live default of
// their day, which is not recoverable; they load exactly as before.

import { getHydratedPayload, LS_MIRROR_MAX_CHARS, writePayloadVerifiedDetailed } from './storageDb';
import PRESET_COMPACT_BASELINE_JSON from './presetCompactBaseline.json';
import type { ParticleConfig, PresetRecord } from '../types';

export interface PresetStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  /** Optional: used to drop a broken value when there was nothing to restore. */
  removeItem?: (key: string) => void;
}

export type PresetPersistFailureReason =
  | 'serialize'
  | 'too-large'
  | 'write'
  | 'readback-missing'
  | 'readback-invalid'
  | 'readback-mismatch';

export type PresetPersistResult =
  | { ok: true }
  /** `restored` (R3 M1): the previous value was put back after a failed
   *  read-back (true), or there was none and the broken value was removed. */
  | { ok: false; reason: PresetPersistFailureReason; restored?: boolean };

// Must stay readable: lib/appStateLibrary.ts ignores payloads above this.
// Must stay readable: lib/appStateLibrary.ts ignores payloads above this.
// R3-PERSIST H3: single source of truth is storageDb.LS_MIRROR_MAX_CHARS
// (the readers in appStateLibrary / userPresetStore / projectStateStorage
// import the same constant instead of keeping their own copies).
export const MAX_PRESET_PAYLOAD_CHARS = LS_MIRROR_MAX_CHARS;

/** Frozen snapshot of DEFAULT_CONFIG — see the H1 note in the header. */
export const PRESET_COMPACT_BASELINE = PRESET_COMPACT_BASELINE_JSON as unknown as Record<string, unknown>;

export function compactPresetConfig(
  config: ParticleConfig,
  baseline: Record<string, unknown> = PRESET_COMPACT_BASELINE,
): Partial<ParticleConfig> {
  const source = config as unknown as Record<string, unknown>;
  const compacted: Record<string, unknown> = {};
  for (const [configKey, value] of Object.entries(source)) {
    if (!(configKey in baseline)
      || JSON.stringify(value) !== JSON.stringify(baseline[configKey])) {
      compacted[configKey] = value;
    }
  }
  return compacted as Partial<ParticleConfig>;
}

/**
 * Inverse of compactPresetConfig for a STORED config: baseline values
 * first, the stored keys on top. Callers still pass the result through
 * normalizeConfig (which fills keys newer than the baseline from the live
 * default). Non-object input is returned untouched so the caller's own
 * handling of garbage stays exactly as before.
 */
export function expandPresetConfig(
  stored: unknown,
  baseline: Record<string, unknown> = PRESET_COMPACT_BASELINE,
): Partial<ParticleConfig> {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
    return stored as Partial<ParticleConfig>;
  }
  return { ...baseline, ...(stored as Record<string, unknown>) } as Partial<ParticleConfig>;
}

export function compactPresetRecord(record: PresetRecord): PresetRecord {
  return { ...record, config: compactPresetConfig(record.config) as ParticleConfig };
}

export function persistPresetRecordsVerified(
  storage: PresetStorageLike,
  key: string,
  presets: readonly PresetRecord[],
): PresetPersistResult {
  let payload: string;
  try {
    payload = JSON.stringify(presets.map(compactPresetRecord));
  } catch {
    return { ok: false, reason: 'serialize' };
  }
  if (payload.length > MAX_PRESET_PAYLOAD_CHARS) {
    return { ok: false, reason: 'too-large' };
  }

  // R3 M1: remember the last good value so a failed read-back can put it back
  // instead of leaving a broken/mismatching payload as the only copy.
  let previous: string | null = null;
  try {
    previous = storage.getItem(key);
  } catch {
    previous = null;
  }

  try {
    storage.setItem(key, payload);
  } catch {
    // setItem threw: the browser keeps the old value, nothing to restore.
    return { ok: false, reason: 'write' };
  }

  const rollback = (reason: PresetPersistFailureReason): PresetPersistResult => {
    let restored = false;
    try {
      if (previous !== null) {
        storage.setItem(key, previous);
        restored = true;
      } else if (storage.removeItem) {
        storage.removeItem(key);
        restored = true;
      }
    } catch {
      restored = false;
    }
    return { ok: false, reason, restored };
  };

  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return rollback('readback-missing');
  }
  if (!raw) {
    return rollback('readback-missing');
  }
  const verified = verifyPayloadContents(raw, presets);
  if (!verified.ok) return rollback(verified.reason);
  // R3 L1: ids and count matching is not enough — the stored text must be
  // exactly what was written (the IndexedDB path already compares strings).
  if (raw !== payload) return rollback('readback-mismatch');
  return { ok: true };
}

/** Parse a stored payload and check it holds every expected record id (single
 *  implementation shared by the localStorage and IndexedDB paths, R3 L1). */
export function verifyPayloadContents(payload: string, presets: readonly PresetRecord[]): PresetPersistResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return { ok: false, reason: 'readback-invalid' };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, reason: 'readback-invalid' };
  }
  if (parsed.length !== presets.length) {
    return { ok: false, reason: 'readback-mismatch' };
  }
  const ids = new Set(
    parsed.map((record) => (
      record && typeof record === 'object' ? (record as { id?: unknown }).id : undefined
    )),
  );
  for (const preset of presets) {
    if (!ids.has(preset.id)) {
      return { ok: false, reason: 'readback-mismatch' };
    }
  }
  return { ok: true };
}

// IndexedDB-backed verified persistence (Phase 1 renewal). The payload is
// built with the exact same compaction as the localStorage path, then
// written through storageDb's writePayloadVerified, which stores it in
// IndexedDB, reads it back and string-compares — the same guarantee the
// synchronous helper gives for localStorage, without the 4,000,000-char
// cap: oversized libraries now persist instead of failing with
// 'too-large'. When IndexedDB is unavailable the call degrades to the
// legacy synchronous localStorage path (cap included). Calls are
// serialized through a module-level chain so rapid successive saves can
// never land in IndexedDB out of order.
let idbPersistChain: Promise<unknown> = Promise.resolve();

export function persistPresetRecordsVerifiedIdb(
  key: string,
  presets: readonly PresetRecord[],
): Promise<PresetPersistResult> {
  const run = async (): Promise<PresetPersistResult> => {
    let payload: string;
    try {
      payload = JSON.stringify(presets.map(compactPresetRecord));
    } catch {
      return { ok: false, reason: 'serialize' };
    }

    const outcome = await writePayloadVerifiedDetailed(key, payload);
    if (outcome === 'idb') {
      const readBack = getHydratedPayload(key);
      if (typeof readBack !== 'string') {
        return { ok: false, reason: 'readback-missing' };
      }
      return verifyPayloadContents(readBack, presets);
    }
    // R3 L8: storageDb now says which step failed; the reason no longer
    // depends on what the in-memory cache happens to hold.
    if (outcome === 'write-failed') return { ok: false, reason: 'write' };
    if (outcome === 'readback-mismatch') return { ok: false, reason: 'readback-mismatch' };
    // IndexedDB unavailable: legacy localStorage verified write.
    if (typeof window === 'undefined') {
      return { ok: false, reason: 'write' };
    }
    return persistPresetRecordsVerified(window.localStorage, key, presets);
  };

  const result = idbPersistChain.then(run, run);
  idbPersistChain = result.catch(() => undefined);
  return result;
}
