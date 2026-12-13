// FIX-R2-MED-STORAGE (MED-13) dedicated test: with a
// fake IndexedDB whose first open fails and second
// succeeds, hydration must recover on the next call
// instead of latching IndexedDB off for good — while a
// failed attempt still settles (fallback flows proceed)
// and a success still settles permanently.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

// --- Fake window / IndexedDB / localStorage ----------
const records = new Map();
let openCalls = 0;
let failOpens = 1;
let storeExists = false;
const fakeDb = {
  objectStoreNames: { contains: () => storeExists },
  createObjectStore: () => { storeExists = true; return {}; },
  transaction: () => {
    const tx = { oncomplete: null, onerror: null, onabort: null };
    tx.objectStore = () => ({
      get: (key) => {
        const req = { onsuccess: null, onerror: null, result: undefined };
        setTimeout(() => { req.result = records.get(key); if (req.onsuccess) req.onsuccess(); }, 0);
        return req;
      },
      put: (record) => {
        records.set(record.key, record);
        setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
        return {};
      },
    });
    return tx;
  },
};
const fakeIdb = {
  open: () => {
    openCalls++;
    const req = { onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null, result: null };
    setTimeout(() => {
      if (failOpens > 0) {
        failOpens--;
        if (req.onerror) req.onerror();
        return;
      }
      req.result = fakeDb;
      if (req.onupgradeneeded) req.onupgradeneeded();
      if (req.onsuccess) req.onsuccess();
    }, 0);
    return req;
  },
};
const lsData = new Map();
Reflect.set(globalThis, 'window', {
  indexedDB: fakeIdb,
  localStorage: {
    getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
    setItem: (k, v) => { lsData.set(k, String(v)); },
  },
});

// --- Bundle the module under test --------------------
const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-storage-entry.ts');
fs.writeFileSync(entry, `
export { ensureStorageHydration, isStorageHydrationSettled, isIndexedDbAvailable, getHydratedPayload, PROJECT_PAYLOAD_KEY } from ${JSON.stringify(join(process.cwd(), 'lib/storageDb.ts'))};
`);
const out = join(tmpdir(), 'r2-storage-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const first = await M.ensureStorageHydration();
ok('first attempt fails while the open fails', first === false);
ok('a failed attempt still settles (fallback flows proceed)', M.isStorageHydrationSettled() === true);
ok('IndexedDB reported unavailable after the failure', M.isIndexedDbAvailable() === false);

const second = await M.ensureStorageHydration();
ok('the next call retries and recovers', second === true);
ok('IndexedDB reported available after recovery', M.isIndexedDbAvailable() === true);
ok('the hydrated cache answers after recovery', M.getHydratedPayload(M.PROJECT_PAYLOAD_KEY) === null);

const third = await M.ensureStorageHydration();
ok('a settled success is returned without reopening', third === true && openCalls === 2);

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
