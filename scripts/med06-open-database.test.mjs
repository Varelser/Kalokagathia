// med06-open-database.test.mjs — MED-06 (review S5 B-9)
// dedicated test: a failed IndexedDB open and a closed
// connection must not stick — the next caller retries.
// Drives the public writePayloadVerified against a fake
// IndexedDB whose open outcomes are scripted.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---- fake IndexedDB -------------------------------------------------------
const store = new Map();
let openOutcomes = [];
let openCalls = 0;
let lastDb = null;

class FakeDb {
  constructor() {
    this.closed = false;
    this.onclose = null;
    this.onversionchange = null;
    this.objectStoreNames = { contains: () => true };
    lastDb = this;
  }
  close() { this.closed = true; }
  transaction() {
    if (this.closed) throw new Error('The database connection is closing.');
    const tx = { oncomplete: null, onerror: null, onabort: null };
    tx.objectStore = () => ({
      get: (key) => {
        const req = { result: store.get(key), onsuccess: null, onerror: null };
        queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
        return req;
      },
      put: (record) => {
        store.set(record.key, record);
        queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
        return {};
      },
    });
    return tx;
  }
}

const fakeIndexedDB = {
  open() {
    openCalls += 1;
    const outcome = openOutcomes.length > 0 ? openOutcomes.shift() : 'success';
    const req = { result: null, error: null, onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null };
    queueMicrotask(() => {
      if (outcome === 'success') {
        req.result = new FakeDb();
        if (req.onsuccess) req.onsuccess();
      } else if (req.onerror) {
        req.onerror();
      }
    });
    return req;
  },
};

Reflect.set(globalThis, 'window', {
  indexedDB: fakeIndexedDB,
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
});

// ---- module under test ------------------------------------------------------
const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med06-'));
const entry = join(outDir, 'storage.mjs');
writeFileSync(join(outDir, 'entry.ts'), `export * from ${JSON.stringify(join(root, 'lib/storageDb.ts'))};`);
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: entry, logLevel: 'silent' });
const S = await import(pathToFileURL(entry).href);

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name}`); }
}

// 1) Healthy path: hydration opens once, the write verifies.
openOutcomes = ['success'];
const r1 = await S.writePayloadVerified('k1', 'v1');
check('a healthy open writes and verifies (idb)', r1 === 'idb');
check('the healthy connection is cached (one open)', openCalls === 1);

// 2) The connection closes (another tab, browser action).
const db1 = lastDb;
db1.closed = true;
if (db1.onclose) db1.onclose();

// 3) The first reopen attempt fails: the call reports
//    unavailable — and, crucially, does not reuse the dead
//    connection (which would surface as 'failed').
openOutcomes = ['error', 'success'];
const r2 = await S.writePayloadVerified('k2', 'v2');
check('a failed reopen reports unavailable, not a dead-connection failure', r2 === 'unavailable');

// 4) The next caller retries the open instead of reusing
//    the null result, and the write succeeds.
const r3 = await S.writePayloadVerified('k3', 'v3');
check('the next call retries the open and succeeds (idb)', r3 === 'idb');
check('the retry really reopened (three opens in total)', openCalls === 3);

// 5) The recovered connection is cached again.
const r4 = await S.writePayloadVerified('k4', 'v4');
check('the recovered connection is cached (no further open)', r4 === 'idb' && openCalls === 3);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
