// REVIEW2 S5 storage hardening (isolated unit REVIEW2-S5-STORAGE-B):
// browser entry point for the B-9 connection-recovery checks in
// lib/storageDb.ts. Bundled for the browser and driven by
// scripts/review2-s5-storageb.test.mjs inside a headless Chrome page
// (real IndexedDB), because the behaviour under test — a cached
// IDBDatabase connection dying and later calls recovering — only
// exists against a real IndexedDB implementation.
//
//   B-9 — openDatabase() cached its promise forever: a failed open
//     (resolved null) was reused for the whole session, and a
//     connection that died later (browser-side close, or a version
//     change requested by another tab) stayed cached, so every later
//     transaction threw and silently resolved null/false — saves and
//     verified writes never recovered. Pinned here: a database
//     deletion is not blocked by the module's connection, writes
//     recover after the connection dies, and a transiently failed
//     open is retried by the next call instead of being cached.
export {
  IDB_DATABASE_NAME,
  ensureStorageHydration,
  getHydratedPayload,
  isIndexedDbAvailable,
  putStoragePayload,
  writePayloadVerified,
} from '../lib/storageDb';
