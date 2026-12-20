#!/usr/bin/env node
// r3-file-handle-store.test.mjs — R3 findings M12 (save resolves on commit),
// L4 (connection closed after a blocked open), L5 (save failure reasons,
// explicit stale pruning), M11-FSA (versioned upgrade step).
// Run: node scripts/r3-file-handle-store.test.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0; let checks = 0;
const check = (name, cond) => { checks += 1; if (!cond) { failures += 1; console.error(`FAIL: ${name}`); } };

const out = await build({ entryPoints: [join(ROOT, 'lib/fileHandleStore.ts')], bundle: true, format: 'esm', write: false, logLevel: 'silent' });
const S = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

// ---- fake IndexedDB ------------------------------------------------------------------
const behaviour = { commit: 'ok', blockedThenSuccess: false, rows: new Map(), closes: 0, putCalls: 0 };
const tick = (fn) => setTimeout(fn, 0);
function makeDb() {
  const db = {
    objectStoreNames: { contains: () => true },
    close: () => { behaviour.closes += 1; },
    transaction: () => {
      const tx = { oncomplete: null, onerror: null, onabort: null };
      const doRequest = (run) => {
        const req = { onsuccess: null, onerror: null, result: undefined };
        tick(() => {
          req.result = run();
          if (req.onsuccess) { req.onsuccess(); }
          // the transaction commits (or not) after the request succeeded
          tick(() => {
            if (behaviour.commit === 'ok') { if (tx.oncomplete) { tx.oncomplete(); } }
            else if (behaviour.commit === 'abort') { if (tx.onabort) { tx.onabort(); } }
            else { if (tx.onerror) { tx.onerror(); } }
          });
        });
        return req;
      };
      tx.objectStore = () => ({
        put: (record) => doRequest(() => { behaviour.putCalls += 1; if (behaviour.commit === 'ok') behaviour.rows.set(record.key, record); return record.key; }),
        get: (key) => doRequest(() => behaviour.rows.get(key)),
        getAll: () => doRequest(() => [...behaviour.rows.values()]),
        delete: (key) => doRequest(() => { behaviour.rows.delete(key); return undefined; }),
      });
      return tx;
    },
  };
  return db;
}
globalThis.indexedDB = {
  open: () => {
    const req = { onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null, result: makeDb() };
    tick(() => {
      if (behaviour.blockedThenSuccess) {
        if (req.onblocked) { req.onblocked(); }
        tick(() => req.onsuccess && req.onsuccess());
      } else {
        if (req.onsuccess) { req.onsuccess(); }
      }
    });
    return req;
  },
};
const reset = () => { behaviour.commit = 'ok'; behaviour.blockedThenSuccess = false; behaviour.rows.clear(); behaviour.closes = 0; behaviour.putCalls = 0; };
const goodHandle = (name = 'a.json') => ({ name, getFile: async () => ({}) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- M12 -----------------------------------------------------------------------------
reset();
check('m12a a committed save returns true', (await S.saveFileHandleRecord('project', goodHandle())) === true && behaviour.rows.has('project'));
reset(); behaviour.commit = 'abort';
check('m12b a save whose transaction aborts at commit returns false (was true)', (await S.saveFileHandleRecord('project', goodHandle())) === false);
reset(); behaviour.commit = 'error';
check('m12c a save whose transaction errors returns false', (await S.saveFileHandleRecord('project', goodHandle())) === false);
reset();
{ await S.saveFileHandleRecord('project', goodHandle()); const r = await S.loadFileHandleRecord('project');
  check('m12d reads still work after the change', r !== null && r.name === 'a.json'); }

// ---- L4 ------------------------------------------------------------------------------
reset(); behaviour.blockedThenSuccess = true;
{
  const r = await S.loadFileHandleRecord('project');
  await wait(20);
  check('l4a a blocked open still resolves as "unavailable"', r === null);
  check('l4b a connection that arrives after "blocked" is closed (was leaked)', behaviour.closes >= 1);
}

// ---- L5 ------------------------------------------------------------------------------
reset();
{
  check('l5a result API exists', typeof S.saveFileHandleRecordResult === 'function');
  const bad = await S.saveFileHandleRecordResult('project', { name: '', getFile: 1 });
  check('l5b an unusable handle is reported as invalid-handle', bad.ok === false && bad.reason === 'invalid-handle');
  behaviour.commit = 'abort';
  const failed = await S.saveFileHandleRecordResult('project', goodHandle());
  check('l5c a storage failure is reported as storage-failed', failed.ok === false && failed.reason === 'storage-failed');
  behaviour.commit = 'ok';
  const ok = await S.saveFileHandleRecordResult('project', goodHandle());
  check('l5d success is ok:true', ok.ok === true);
}
reset();
{
  const now = 1_000_000_000_000;
  const mk = (key, savedAt) => ({ key, handle: goodHandle(key), name: key, savedAt });
  behaviour.rows.set('old', mk('old', now - 100 * 86_400_000));
  behaviour.rows.set('new', mk('new', now - 1 * 86_400_000));
  const removed = await S.pruneStaleFileHandleRecords(30 * 86_400_000, now);
  check('l5e prune removes only records older than the age limit', removed === 1 && !behaviour.rows.has('old') && behaviour.rows.has('new'));
  const none = await S.pruneStaleFileHandleRecords(30 * 86_400_000, now);
  check('l5f prune is idempotent', none === 0);
}

// ---- M11 (file-handle DB) -------------------------------------------------------------
{
  check('m11a an upgrade step function exists', typeof S.upgradeFileHandleDb === 'function');
  const created = [];
  const fakeDb = { objectStoreNames: { contains: () => false }, createObjectStore: (n, o) => { created.push([n, o]); } };
  S.upgradeFileHandleDb(fakeDb, 0);
  check('m11b a fresh DB (oldVersion 0) gets the handles store', created.length === 1 && created[0][0] === 'handles' && created[0][1].keyPath === 'key');
  const created2 = [];
  S.upgradeFileHandleDb({ objectStoreNames: { contains: () => true }, createObjectStore: (n) => created2.push(n) }, 1);
  check('m11c an existing v1 DB is not recreated', created2.length === 0);
}

console.log(`r3-file-handle-store: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
