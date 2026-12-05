// med07-library-persistence.test.mjs — MED-07 (review S8 #13)
// dedicated test: seconds fields refuse NaN/Infinity, and
// hasPersistedPresetRecords falls through to localStorage
// when the IndexedDB payload does not affirmatively parse.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---- environment: corrupt IDB payloads, valid LS payloads -------------------
const idbStore = new Map([
  ['monosphere-presets-v1', { key: 'monosphere-presets-v1', value: 'corrupt{{{' }],
  ['monosphere-preset-sequence-v1', { key: 'monosphere-preset-sequence-v1', value: 'corrupt{{{' }],
]);
const lsData = new Map([
  ['monosphere-presets-v1', JSON.stringify([{ id: 'p1', name: 'One' }])],
  ['monosphere-preset-sequence-v1', JSON.stringify([{ id: 's1', presetId: 'p1' }])],
]);
class FakeDb {
  constructor() {
    this.onclose = null;
    this.onversionchange = null;
    this.objectStoreNames = { contains: () => true };
  }
  close() {}
  transaction() {
    const tx = { oncomplete: null, onerror: null, onabort: null };
    tx.objectStore = () => ({
      get: (key) => {
        const req = { result: idbStore.get(key), onsuccess: null, onerror: null };
        queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
        return req;
      },
      put: (record) => {
        idbStore.set(record.key, record);
        queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
        return {};
      },
    });
    return tx;
  }
}
Reflect.set(globalThis, 'window', {
  location: { search: '' },
  indexedDB: {
    open() {
      const req = { result: null, onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null };
      queueMicrotask(() => { req.result = new FakeDb(); if (req.onsuccess) req.onsuccess(); });
      return req;
    },
  },
  localStorage: {
    getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
    setItem: (k, v) => { lsData.set(k, String(v)); },
    removeItem: (k) => { lsData.delete(k); },
  },
});

// ---- module under test (one bundle: the library reads the
// storage module's payload cache, so they must share it) ----
const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med07-'));
const entry = join(outDir, 'lib.mjs');
writeFileSync(join(outDir, 'entry.ts'), [
  `export * from ${JSON.stringify(join(root, 'lib/storageDb.ts'))};`,
  `export * from ${JSON.stringify(join(root, 'lib/appStateLibrary.ts'))};`,
].join('\n'));
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: entry, logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' } });
const L = await import(pathToFileURL(entry).href);

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name}`); }
}

// ---- the has* asymmetry ------------------------------------------------------
await L.ensureStorageHydration();
check('records: a corrupt IDB payload falls through to LS (true)',
  L.hasPersistedPresetRecords() === true);
check('sequence: the same fall-through (true, symmetric)',
  L.hasPersistedPresetSequence() === true);

// ---- seconds fields ------------------------------------------------------------
// In-memory payloads reach parsePresetLibraryData directly
// (the public seed does), so NaN itself is reachable there;
// through JSON text, 1e999 parses to Infinity.
const libSeq = (item) => L.parsePresetLibraryData({
  presets: [{ id: 'p1', name: 'One' }], presetSequence: [item],
});
const sNaN = libSeq({ id: 's1', presetId: 'p1', holdSeconds: NaN, transitionSeconds: Infinity });
check('a NaN holdSeconds falls back to the default 2', sNaN !== null && sNaN.presetSequence[0].holdSeconds === 2);
check('an infinite transitionSeconds falls back to the default 1.5', sNaN !== null && sNaN.presetSequence[0].transitionSeconds === 1.5);
const sFin = libSeq({ id: 's1', presetId: 'p1', holdSeconds: 0.1, transitionSeconds: 3 });
check('finite seconds keep the floor and the value', sFin !== null && sFin.presetSequence[0].holdSeconds === 0.2 && sFin.presetSequence[0].transitionSeconds === 3);
const seqJson = L.parsePersistedPresetSequence(
  '[{"id":"s1","presetId":"p1","holdSeconds":1e999}]',
  new Set(['p1']),
);
check('a JSON 1e999 holdSeconds (Infinity) falls back to 2', seqJson !== null && seqJson[0].holdSeconds === 2);

const lib = (blend) => L.parsePresetLibraryData({
  presets: [{ id: 'p1', name: 'One' }], presetSequence: [], presetBlendDuration: blend,
});
check('a NaN presetBlendDuration falls back to 1.5', lib(NaN)?.presetBlendDuration === 1.5);
check('an infinite presetBlendDuration falls back to 1.5', lib(Infinity)?.presetBlendDuration === 1.5);
check('a finite presetBlendDuration keeps floor and value', lib(0.1)?.presetBlendDuration === 0.2 && lib(2.5)?.presetBlendDuration === 2.5);

// ---- isPlainObject (already present in the current tree;
// confirmed here so the record can close that sub-finding) ----
check('an array payload is refused by parsePresetLibraryData', L.parsePresetLibraryData([1, 2]) === null);
check('a null payload is refused', L.parsePresetLibraryData(null) === null);
check('a plain object payload parses', lib(1.5) !== null);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
