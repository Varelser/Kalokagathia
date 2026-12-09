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

function openHandleDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(FILE_HANDLE_DB_NAME, FILE_HANDLE_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(FILE_HANDLE_STORE_NAME)) {
          db.createObjectStore(FILE_HANDLE_STORE_NAME, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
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
      try {
        const tx = db.transaction(FILE_HANDLE_STORE_NAME, mode);
        const request = operation(tx.objectStore(FILE_HANDLE_STORE_NAME));
        request.onsuccess = () => {
          db.close();
          resolve(request.result ?? null);
        };
        request.onerror = () => {
          db.close();
          resolve(null);
        };
        tx.onerror = () => {
          db.close();
          resolve(null);
        };
      } catch {
        db.close();
        resolve(null);
      }
    });
  }).catch(() => null);
}

/** Persist a handle under the given key. Returns false on any failure. */
export async function saveFileHandleRecord(
  key: string,
  handle: OpenFileHandleLike | null | undefined,
): Promise<boolean> {
  const record = buildFileHandleRecord(key, handle);
  if (!record) return false;
  const result = await runHandleTransaction<IDBValidKey>('readwrite', (store) => store.put(record));
  return result !== null;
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
