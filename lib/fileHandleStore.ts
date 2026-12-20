// Persistence for File System Access file handles (FSA-OPEN-HANDLES).
//
// Handles are structured-cloneable, so they can live in IndexedDB and be
// re-opened on a later visit (subject to a fresh permission check — see
// queryFileHandlePermission / requestFileHandlePermission in
// lib/platformFeatures.ts). This store is deliberately a SEPARATE
// database from lib/storageDb.ts: that DB is string-payload only, and
// handles are not strings, so they cannot ride on it. A dedicated DB
// also means zero migration risk for the existing payload store.
//
// Every function here is failure-silent: on any error (no IndexedDB,
// private mode, quota, blocked upgrade) the read functions return
// null / [] and the write functions return false. Nothing throws into
// React render or event paths.

import type { OpenFileHandleLike } from './platformFeatures';

export const FILE_HANDLE_DB_NAME = 'kalokagathia-file-handles';
export const FILE_HANDLE_DB_VERSION = 1;
export const FILE_HANDLE_STORE_NAME = 'handles';

/** Well-known record keys for the two import paths that persist handles. */
export const PROJECT_FILE_HANDLE_KEY = 'project';
export const LIBRARY_FILE_HANDLE_KEY = 'preset-library';

export type FileHandleRecord = {
  key: string;
  handle: OpenFileHandleLike;
  name: string;
  savedAt: number;
};

/**
 * Shape a record for storage. Returns null when the key or handle is
 * unusable (a handle must at least expose a name and getFile), so the
 * store never persists a record the reload path cannot consume.
 */
export function buildFileHandleRecord(
  key: string,
  handle: OpenFileHandleLike | null | undefined,
  savedAt: number = Date.now(),
): FileHandleRecord | null {
  if (!key || !handle) return null;
  if (typeof handle.name !== 'string' || handle.name.length === 0) return null;
  if (typeof handle.getFile !== 'function') return null;
  return { key, handle, name: handle.name, savedAt };
}

/**
 * Validate an unknown value read back from IndexedDB into a record.
 * Returns null for anything that does not carry a usable handle.
 */
export function normalizeFileHandleRecord(value: unknown): FileHandleRecord | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<FileHandleRecord>;
  if (typeof candidate.key !== 'string' || candidate.key.length === 0) return null;
  if (typeof candidate.name !== 'string' || candidate.name.length === 0) return null;
  if (typeof candidate.savedAt !== 'number' || !Number.isFinite(candidate.savedAt)) return null;
  const handle = candidate.handle as OpenFileHandleLike | undefined;
  if (!handle || typeof handle.getFile !== 'function') return null;
  return { key: candidate.key, handle, name: candidate.name, savedAt: candidate.savedAt };
}

/**
 * Versioned upgrade step (R3 M11, file-handle DB). Runs from
 * onupgradeneeded with the DB's previous version (0 = brand new). Each
 * future schema change adds an `if (oldVersion < N)` block here instead of
 * editing the v1 step, so existing databases are migrated, not recreated.
 */
export function upgradeFileHandleDb(
  db: Pick<IDBDatabase, 'objectStoreNames' | 'createObjectStore'>,
  oldVersion: number,
): void {
  if (oldVersion < 1 && !db.objectStoreNames.contains(FILE_HANDLE_STORE_NAME)) {
    db.createObjectStore(FILE_HANDLE_STORE_NAME, { keyPath: 'key' });
  }
}

function openHandleDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    // R3 L4: once the promise has settled (e.g. via onblocked) a connection
    // that is delivered later has no owner, so it must be closed here —
    // otherwise it stays open and blocks the next version upgrade.
    let settled = false;
    const settle = (db: IDBDatabase | null) => {
      if (settled) {
        if (db) {
          try { db.close(); } catch { /* already closed */ }
        }
        return;
      }
      settled = true;
      resolve(db);
    };
    try {
      const request = indexedDB.open(FILE_HANDLE_DB_NAME, FILE_HANDLE_DB_VERSION);
      request.onupgradeneeded = (event) => {
        upgradeFileHandleDb(request.result, (event as IDBVersionChangeEvent).oldVersion ?? 0);
      };
      request.onsuccess = () => settle(request.result);
      request.onerror = () => settle(null);
      request.onblocked = () => settle(null);
    } catch {
      settle(null);
    }
  });
}

function runHandleTransaction<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  return openHandleDb().then((db) => {
    if (!db) return null;
    return new Promise<T | null>((resolve) => {
      let done = false;
      const finish = (value: T | null) => {
        if (done) return;
        done = true;
        try { db.close(); } catch { /* already closed */ }
        resolve(value);
      };
      try {
        const tx = db.transaction(FILE_HANDLE_STORE_NAME, mode);
        const request = operation(tx.objectStore(FILE_HANDLE_STORE_NAME));
        // R3 M12: a write is only durable once its transaction commits, so a
        // readwrite call resolves on tx.oncomplete (as deleteFileHandleRecord
        // already did). A request success followed by a commit failure used
        // to report true. Reads have nothing to commit and resolve on the
        // request as before.
        if (mode === 'readwrite') {
          tx.oncomplete = () => finish(request.result ?? null);
        } else {
          request.onsuccess = () => finish(request.result ?? null);
        }
        request.onerror = () => finish(null);
        tx.onerror = () => finish(null);
        tx.onabort = () => finish(null);
      } catch {
        finish(null);
      }
    });
  }).catch(() => null);
}

export type SaveFileHandleFailure = 'invalid-handle' | 'storage-failed';
export type SaveFileHandleResult = { ok: true } | { ok: false; reason: SaveFileHandleFailure };

/** Like saveFileHandleRecord, but says WHY a save failed (R3 L5): the
 *  handle was unusable, or the browser storage refused / was unavailable. */
export async function saveFileHandleRecordResult(
  key: string,
  handle: OpenFileHandleLike | null | undefined,
): Promise<SaveFileHandleResult> {
  const record = buildFileHandleRecord(key, handle);
  if (!record) return { ok: false, reason: 'invalid-handle' };
  const result = await runHandleTransaction<IDBValidKey>('readwrite', (store) => store.put(record));
  return result !== null ? { ok: true } : { ok: false, reason: 'storage-failed' };
}

/** Persist a handle under the given key. Returns false on any failure. */
export async function saveFileHandleRecord(
  key: string,
  handle: OpenFileHandleLike | null | undefined,
): Promise<boolean> {
  return (await saveFileHandleRecordResult(key, handle)).ok;
}

/** Load the record stored under the given key, or null when absent/unusable. */
export async function loadFileHandleRecord(key: string): Promise<FileHandleRecord | null> {
  if (!key) return null;
  const raw = await runHandleTransaction<unknown>('readonly', (store) => store.get(key) as IDBRequest<unknown>);
  return normalizeFileHandleRecord(raw);
}

/** Delete the record stored under the given key. Returns false on failure. */
export async function deleteFileHandleRecord(key: string): Promise<boolean> {
  if (!key) return false;
  const db = await openHandleDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(FILE_HANDLE_STORE_NAME, 'readwrite');
      tx.objectStore(FILE_HANDLE_STORE_NAME).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

/** List every stored record (invalid entries are filtered out). */
export async function listFileHandleRecords(): Promise<FileHandleRecord[]> {
  const raw = await runHandleTransaction<unknown[]>('readonly', (store) => store.getAll() as IDBRequest<unknown[]>);
  if (!Array.isArray(raw)) return [];
  const records: FileHandleRecord[] = [];
  for (const entry of raw) {
    const record = normalizeFileHandleRecord(entry);
    if (record) records.push(record);
  }
  return records;
}

/**
 * Delete records whose savedAt is older than `maxAgeMs` (R3 L5). Never
 * called automatically: a stale handle is harmless, and when to expire one
 * is a product decision. Returns how many records were removed.
 */
export async function pruneStaleFileHandleRecords(maxAgeMs: number, now: number = Date.now()): Promise<number> {
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return 0;
  let removed = 0;
  for (const record of await listFileHandleRecords()) {
    if (now - record.savedAt > maxAgeMs && await deleteFileHandleRecord(record.key)) removed += 1;
  }
  return removed;
}
