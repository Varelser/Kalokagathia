// FIX-R2-LOW-MISC / MED-14 (existence check): with a
// fake IndexedDB seeded per case, the IDB-path answer of
// hasPersistedPresetRecords must equal the full-parse
// answer (parsePersistedPresetRecords(raw) !== null) —
// the fix only removes the normalization work.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'r2-lowmisc-storage-entry.ts');
fs.writeFileSync(entry, `
export { hasPersistedPresetRecords, parsePersistedPresetRecords, PRESET_STORAGE_KEY } from ${JSON.stringify(join(CWD, 'lib/appStateLibrary.ts'))};
export { ensureStorageHydration } from ${JSON.stringify(join(CWD, 'lib/storageDb.ts'))};
`);
const out = join(tmpdir(), 'r2-lowmisc-storage-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' } });

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

function seedWindow(raw) {
  const records = new Map();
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
        put: (record) => { records.set(record.key, record); setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0); return {}; },
      });
      return tx;
    },
  };
  Reflect.set(globalThis, 'window', {
    location: { search: '' },
    indexedDB: {
      open: () => {
        const req = { onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null, result: null };
        setTimeout(() => {
          req.result = fakeDb;
          if (req.onupgradeneeded) req.onupgradeneeded();
          if (req.onsuccess) req.onsuccess();
        }, 0);
        return req;
      },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
  });
  return records;
}

const cases = [
  ['a non-empty array of invalid items exists', '[{"id":"x"}]'],
  ['an empty array does not exist', '[]'],
  ['unparseable payload does not exist', 'garbage{'],
  ['a valid record exists', '[{"id":"a","name":"A"}]'],
];
let caseNo = 0;
for (const [name, raw] of cases) {
  caseNo++;
  const records = seedWindow(raw);
  const bundleUrl = pathToFileURL(out);
  bundleUrl.search = `?case=${caseNo}`;
  const M = await import(bundleUrl.href);
  records.set(M.PRESET_STORAGE_KEY, { key: M.PRESET_STORAGE_KEY, value: raw, updatedAt: '', sourceVersion: 1 });
  const hydrated = await M.ensureStorageHydration();
  ok(`hydration succeeds (case ${caseNo})`, hydrated === true);
  const expected = M.parsePersistedPresetRecords(raw) !== null;
  ok(`MED-14 existence matches the full-parse answer: ${name}`, M.hasPersistedPresetRecords() === expected);
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
