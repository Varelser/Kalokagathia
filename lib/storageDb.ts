import { useEffect, useState } from 'react';
import { LOCAL_STORAGE_PAYLOAD_MAX_CHARS } from './persistLimits';

/**
 * IndexedDB payload storage (Phase 1 renewal, 2026-11-13).
 *
 * The app's large payloads — the persisted project snapshot, the preset
 * library, the preset sequence and the custom product packs — used to live
 * only in localStorage, where a 4,000,000-character cap (and the browser
 * quota behind it) made oversized saves silently fail or get pruned. They
 * now live primarily in IndexedDB, which has no such practical cap for
 * this app's data:
 *
 *   DB:      `kalokagathia` (version 1)
 *   Store:   `payloads`, keyPath `key`
 *   Record:  { key, value, updatedAt, sourceVersion } — `value` is the
 *            EXACT JSON string localStorage used to hold for that key, so
 *            migration is a verbatim copy and verification is a string
 *            comparison.
 *
 * Migration (one-time, asynchronous, never blocks first paint):
 * for each migrated key, if IndexedDB has no value and localStorage has
 * one, the localStorage string is copied verbatim, read back, and only
 * marked migrated when the strings match exactly. localStorage data is
 * NEVER deleted or truncated by the migration.
 *
 * Read path: IndexedDB first (via the in-memory cache filled by
 * hydration), localStorage fallback. Write path: IndexedDB, plus a
 * localStorage mirror while the payload is safely under the old cap
 * (see putStoragePayload / the per-caller notes). When IndexedDB is
 * unavailable (private mode, old browser, …) everything degrades to the
 * previous localStorage-only behaviour.
 *
 * Small keys (BYOK credentials, folds, AI usage, GPU tier, …) are NOT
 * migrated and keep using localStorage directly.
 */

export const IDB_DATABASE_NAME = 'kalokagathia';
export const IDB_DATABASE_VERSION = 1;
export const IDB_PAYLOAD_STORE = 'payloads';
export const IDB_MIGRATION_FLAG_KEY = 'kalokagathia.idbMigrated.v1';

/** Payloads at or below this size are still mirrored into localStorage. */
export const LS_MIRROR_MAX_CHARS = LOCAL_STORAGE_PAYLOAD_MAX_CHARS;

export const PROJECT_PAYLOAD_KEY = 'monosphere-project-v3';
export const PRESETS_PAYLOAD_KEY = 'monosphere-presets-v1';
export const PRESET_SEQUENCE_PAYLOAD_KEY = 'monosphere-preset-sequence-v1';
export const CUSTOM_PRODUCT_PACKS_PAYLOAD_KEY = 'monosphere.custom-product-packs.v1';
/**
 * User presets (My Presets): records the visitor saved themselves in the
 * public build, kept strictly separate from the bundled library payload
 * (PRESETS_PAYLOAD_KEY), which stays read-only in public scope. The value
 * is the same raw-array JSON format the preset library uses.
 */
export const USER_PRESETS_PAYLOAD_KEY = 'monosphere-user-presets-v1';

export const MIGRATED_PAYLOAD_KEYS: readonly string[] = [
  PROJECT_PAYLOAD_KEY,
  PRESETS_PAYLOAD_KEY,
  PRESET_SEQUENCE_PAYLOAD_KEY,
  CUSTOM_PRODUCT_PACKS_PAYLOAD_KEY,
  USER_PRESETS_PAYLOAD_KEY,
];

interface PayloadRecord {
  key: string;
  value: string;
  updatedAt: string;
  sourceVersion: number;
}

const payloadCache = new Map<string, string | null>();
/**
 * Keys whose payload IndexedDB provably holds: read back during
 * hydration, migrated with a matching read-back, or written
 * successfully since. The guarded startup prune
 * (pruneOversizedMirroredPayloads) consults this set — never the cache
 * alone — because the cache may serve a localStorage session fallback
 * for a key IndexedDB does not hold (FIX-456 (c)).
 */
const idbHeldKeys = new Set<string>();
let hydrationSettled = false;
let idbAvailable = false;
let hydrationPromise: Promise<boolean> | null = null;
const settleListeners = new Set<() => void>();

function notifySettled() {
  for (const listener of [...settleListeners]) {
    listener();
  }
}

function readLocalStorageRaw(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocalStorageRaw(key: string, value: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (!dbPromise) {
    const promise = new Promise<IDBDatabase | null>((resolve) => {
      let request: IDBOpenDBRequest;
      try {
        request = window.indexedDB.open(IDB_DATABASE_NAME, IDB_DATABASE_VERSION);
      } catch {
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_PAYLOAD_STORE)) {
          db.createObjectStore(IDB_PAYLOAD_STORE, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // Connection recovery (REVIEW2 S5/B-9): a cached connection
        // that later dies must not poison every subsequent read/write.
        // When the browser closes this connection (onclose — storage
        // pressure, process teardown, …) or another tab asks for a
        // version change (onversionchange), forget the cached promise
        // so the next caller reopens a live connection instead of
        // transacting on a dead handle whose transactions throw and
        // silently resolve null/false forever.
        const forget = () => {
          if (dbPromise === promise) {
            dbPromise = null;
          }
        };
        db.onclose = forget;
        db.onversionchange = () => {
          // Close promptly so the other tab's upgrade (or a database
          // deletion) is not blocked by this stale connection.
          try {
            db.close();
          } catch {
            // Already closed; the forget below is what matters.
          }
          forget();
        };
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
    dbPromise = promise;
    // A failed open (transient error / blocked) must not be cached
    // forever either: once this promise settles to null, forget it so
    // the next openDatabase() call retries the open instead of
    // reusing the dead result for the rest of the session.
    void promise.then((db) => {
      if (db === null && dbPromise === promise) {
        dbPromise = null;
      }
    });
  }
  return dbPromise;
}

export type IdbGetResult =
  | { status: 'found'; value: string }
  | { status: 'missing' }
  | { status: 'error' };

/**
 * Reads one record, keeping "provably absent" ('missing') distinct
 * from "could not be read" ('error'). The distinction matters wherever
 * a null read used to be treated as proof of absence: a transient read
 * failure must never authorise overwriting IndexedDB from the
 * localStorage mirror (FIX-456 (a)).
 */
function idbGetDetailed(db: IDBDatabase, key: string): Promise<IdbGetResult> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_PAYLOAD_STORE, 'readonly');
      const request = tx.objectStore(IDB_PAYLOAD_STORE).get(key);
      request.onsuccess = () => {
        const record = request.result as PayloadRecord | undefined;
        resolve(
          record && typeof record.value === 'string'
            ? { status: 'found', value: record.value }
            : { status: 'missing' },
        );
      };
      request.onerror = () => resolve({ status: 'error' });
    } catch {
      resolve({ status: 'error' });
    }
  });
}

function idbGet(db: IDBDatabase, key: string): Promise<string | null> {
  // Collapses 'missing' and 'error' to null for callers that only need
  // the value (read-back comparisons treat both as "not the value we
  // wrote", which fails safe). Callers that decide whether IndexedDB
  // may be overwritten must use idbGetDetailed instead.
  return idbGetDetailed(db, key).then((result) =>
    result.status === 'found' ? result.value : null,
  );
}

function idbPut(db: IDBDatabase, key: string, value: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_PAYLOAD_STORE, 'readwrite');
      const record: PayloadRecord = {
        key,
        value,
        updatedAt: new Date().toISOString(),
        sourceVersion: 1,
      };
      tx.objectStore(IDB_PAYLOAD_STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Runs (once) the migration + cache fill. Resolves true when IndexedDB is
 * usable and the cache now reflects the authoritative payloads; resolves
 * false when IndexedDB is unavailable and callers must use localStorage
 * exactly as before. Either way the promise marks hydration "settled" so
 * write paths that gate on it can proceed.
 */
export function ensureStorageHydration(): Promise<boolean> {
  // A settled SUCCESS is final. A settled failure is not
  // (MED-13): the attempt still marked hydration settled
  // so fallback flows could proceed, but the next call
  // starts a fresh attempt rather than returning the
  // latched false forever.
  if (hydrationSettled && idbAvailable) {
    return Promise.resolve(true);
  }
  if (!hydrationPromise) {
    hydrationPromise = (async () => {
      let available = false;
      try {
        const db = await openDatabase();
        if (db) {
          const migratedKeys: string[] = [];
          const staged = new Map<string, string | null>();
          let readFailed = false;
          for (const key of MIGRATED_PAYLOAD_KEYS) {
            const read = await idbGetDetailed(db, key);
            if (read.status === 'error') {
              // A failed read proves nothing about what IndexedDB
              // holds. Migrating on top of it could overwrite a newer
              // IndexedDB payload with the stale localStorage mirror
              // (FIX-456 (a)), so the whole attempt reports
              // unavailable instead: nothing is staged into the cache,
              // nothing is written, and the next
              // ensureStorageHydration() call retries (MED-13 shape).
              readFailed = true;
              break;
            }
            let value: string | null = null;
            if (read.status === 'found') {
              value = read.value;
              idbHeldKeys.add(key);
            } else {
              const localValue = readLocalStorageRaw(key);
              if (localValue !== null) {
                const written = await idbPut(db, key, localValue);
                const readBack = written ? await idbGetDetailed(db, key) : null;
                if (readBack && readBack.status === 'found' && readBack.value === localValue) {
                  value = localValue;
                  idbHeldKeys.add(key);
                  migratedKeys.push(key);
                } else {
                  // The migration copy did not land. Serve the
                  // localStorage value for this session instead of
                  // caching null, which would have hidden an existing
                  // payload behind a false "does not exist" for the
                  // rest of the session. The key is NOT marked
                  // migrated or IndexedDB-held, so the guarded prune
                  // keeps the localStorage copy.
                  value = localValue;
                }
              }
            }
            staged.set(key, value);
          }
          if (readFailed) {
            throw new Error('storage hydration read failed');
          }
          for (const [key, value] of staged) {
            payloadCache.set(key, value);
          }
          available = true;
          if (migratedKeys.length > 0) {
            try {
              const previous = readLocalStorageRaw(IDB_MIGRATION_FLAG_KEY);
              const previousKeys = previous
                ? ((JSON.parse(previous) as { keys?: unknown }).keys as unknown)
                : null;
              const keys = new Set<string>([
                ...(Array.isArray(previousKeys) ? previousKeys.filter((k): k is string => typeof k === 'string') : []),
                ...migratedKeys,
              ]);
              writeLocalStorageRaw(
                IDB_MIGRATION_FLAG_KEY,
                JSON.stringify({ version: 1, keys: [...keys], at: new Date().toISOString() }),
              );
            } catch {
              // The flag is bookkeeping only; the cache above is the truth.
            }
          }
        }
      } catch {
        available = false;
      }
      idbAvailable = available;
      hydrationSettled = true;
      notifySettled();
      if (!available) {
        // Clear the attempt so a later call retries
        // (MED-13); concurrent callers of THIS attempt
        // already hold its promise and still get false.
        hydrationPromise = null;
      }
      return available;
    })();
  }
  return hydrationPromise;
}

export function isStorageHydrationSettled(): boolean {
  return hydrationSettled;
}

export function isIndexedDbAvailable(): boolean {
  return hydrationSettled && idbAvailable;
}

/**
 * The authoritative payload for a migrated key once hydration has settled
 * with IndexedDB available: a string when a payload exists, null when it
 * provably does not. Returns undefined while hydration is pending or when
 * IndexedDB is unavailable — callers must then use the localStorage path,
 * exactly as before this layer existed.
 */
export function getHydratedPayload(key: string): string | null | undefined {
  if (!hydrationSettled || !idbAvailable) {
    return undefined;
  }
  return payloadCache.has(key) ? (payloadCache.get(key) ?? null) : null;
}

// Writes are serialized through one chain, and every write waits for
// hydration to settle first, so an early write can never race the
// migration copy or clobber a not-yet-read IndexedDB value with a
// pre-hydration placeholder.
let writeChain: Promise<void> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const result = writeChain.then(task);
  // Individual failures are handled inside each task; the chain itself
  // must never stay rejected. The caller still receives the task's own
  // promise, so write outcomes can be observed (FIX-456 (b)).
  writeChain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export type PutStorageOutcome = 'idb' | 'unavailable' | 'failed';

/**
 * Writes a payload to IndexedDB and (by default) mirrors it into
 * localStorage while it fits safely under the old cap. Payloads above the
 * cap are stored in IndexedDB only — that is the point of the migration.
 * When IndexedDB is unavailable, falls back to a direct localStorage
 * write with the legacy semantics of the former direct writers
 * (best-effort setItem, errors swallowed) and reports 'unavailable'.
 *
 * The returned promise reports the outcome (FIX-456 (b)): 'failed'
 * means IndexedDB was usable but the write did not land. In that case
 * the localStorage mirror is deliberately NOT updated — mirroring a
 * value IndexedDB does not hold would leave a newer value where the
 * read path (IndexedDB first) can never see it — and the cache keeps
 * naming the previous durable value. Callers that ignore the promise
 * keep the old fire-and-forget behaviour; the write order through the
 * shared chain is unchanged.
 */
export function putStoragePayload(
  key: string,
  value: string,
  options?: { mirror?: boolean },
): Promise<PutStorageOutcome> {
  if (typeof window === 'undefined') return Promise.resolve('unavailable');
  const mirror = options?.mirror !== false;
  return enqueueWrite(async (): Promise<PutStorageOutcome> => {
    try {
      const available = await ensureStorageHydration();
      if (!available) {
        if (mirror) writeLocalStorageRaw(key, value);
        return 'unavailable';
      }
      const db = await openDatabase();
      if (!db) {
        if (mirror) writeLocalStorageRaw(key, value);
        return 'unavailable';
      }
      // The cache is the authoritative read path once hydration has
      // settled, so it may only name values IndexedDB actually
      // holds: update it after the write succeeds, never before.
      // A failed write leaves the previous durable value cached
      // instead of poisoning this session's reads with a value
      // that was never stored.
      const written = await idbPut(db, key, value);
      if (!written) return 'failed';
      payloadCache.set(key, value);
      idbHeldKeys.add(key);
      if (mirror && value.length <= LS_MIRROR_MAX_CHARS) {
        writeLocalStorageRaw(key, value);
      }
      return 'idb';
    } catch {
      return 'failed';
    }
  });
}

export type VerifiedWriteOutcome = 'idb' | 'unavailable' | 'failed';

/**
 * Writes a payload to IndexedDB and verifies it by reading it back and
 * comparing strings. On success the localStorage mirror is updated on a
 * best-effort basis when the payload fits the old cap (a mirror failure
 * never turns an IndexedDB success into a failure). Returns
 * 'unavailable' when IndexedDB cannot be used, so the caller can run its
 * legacy localStorage path instead.
 */
export async function writePayloadVerified(key: string, value: string): Promise<VerifiedWriteOutcome> {
  const detail = await writePayloadVerifiedDetailed(key, value);
  return detail === 'write-failed' || detail === 'readback-mismatch' ? 'failed' : detail;
}

/** Like VerifiedWriteOutcome, but 'failed' is split into the step that
 *  failed (R3 L8): the put itself, or the read-back comparison. */
export type VerifiedWriteDetail = 'idb' | 'unavailable' | 'write-failed' | 'readback-mismatch';

export async function writePayloadVerifiedDetailed(key: string, value: string): Promise<VerifiedWriteDetail> {
  if (typeof window === 'undefined') return 'unavailable';
  const available = await ensureStorageHydration();
  if (!available) return 'unavailable';
  const db = await openDatabase();
  if (!db) return 'unavailable';
  const written = await idbPut(db, key, value);
  if (!written) return 'write-failed';
  const readBack = await idbGet(db, key);
  if (readBack !== value) return 'readback-mismatch';
  // Only a verified write may enter the cache: setting it before
  // the read-back comparison would let a failed write poison this
  // session's reads with a value IndexedDB does not hold.
  payloadCache.set(key, value);
  idbHeldKeys.add(key);
  if (value.length <= LS_MIRROR_MAX_CHARS) {
    writeLocalStorageRaw(key, value);
  }
  return 'idb';
}

/**
 * Removes oversized localStorage copies of migrated payloads — the
 * startup prune index.tsx used to run unconditionally at module load.
 * A localStorage copy may only be removed once IndexedDB provably
 * holds that payload (hydration settled with IndexedDB available and
 * the key is in idbHeldKeys): before migration, the localStorage copy
 * can be the ONLY copy of a legitimate oversized payload, and deleting
 * it would destroy the payload before it is ever migrated
 * (FIX-456 (c)). Returns the number of copies removed.
 */
export function pruneOversizedMirroredPayloads(
  keys: readonly string[],
  maxChars: number = LOCAL_STORAGE_PAYLOAD_MAX_CHARS,
): number {
  if (typeof window === 'undefined' || !hydrationSettled || !idbAvailable) {
    return 0;
  }
  let removed = 0;
  for (const key of keys) {
    if (!idbHeldKeys.has(key)) continue;
    try {
      const raw = window.localStorage.getItem(key);
      if (raw && raw.length > maxChars) {
        console.warn(`Removing oversized localStorage payload for ${key}.`);
        window.localStorage.removeItem(key);
        removed += 1;
      }
    } catch (error) {
      console.warn(`Failed to inspect ${key}:`, error);
    }
  }
  return removed;
}

/**
 * React hook mirroring the lazyStarterLibrary pattern: kicks off
 * hydration when `enabled` and returns true once hydration has settled
 * (with or without IndexedDB), false while it is still in flight or when
 * disabled. Persist effects must not write before this returns true for
 * their key's scope, so they cannot clobber IndexedDB with pre-hydration
 * placeholder state.
 */
export function useStorageHydrated(enabled: boolean): boolean {
  const [settled, setSettled] = useState<boolean>(() => hydrationSettled);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const onSettled = () => {
      if (!cancelled) setSettled(true);
    };
    settleListeners.add(onSettled);
    // The listener covers a settle that happens after this effect runs;
    // the promise covers one that already happened (it resolves
    // immediately once settled). No synchronous setState is needed.
    ensureStorageHydration()
      .then(() => {
        if (!cancelled) setSettled(true);
      })
      .catch(() => {
        if (!cancelled) setSettled(true);
      });
    return () => {
      cancelled = true;
      settleListeners.delete(onSettled);
    };
  }, [enabled]);

  return enabled ? settled : false;
}
