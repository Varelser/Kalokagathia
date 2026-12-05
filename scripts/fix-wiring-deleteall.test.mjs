// fix-wiring-deleteall.test.mjs — FIX-WIRING-DELETEALL dedicated test
// (全体精査 2026-12-05, code-audit-wiring.md 分類(4): プリセットと
// シーケンスの「全件削除」が保存されず復活する).
//
// The defect: both persist effects skipped the write when the list
// became empty, so a previously persisted non-empty payload survived a
// delete-all and the deleted records were read back on the next visit.
// The fix aligns both paths with useUserPresets: an edited-to-empty
// list IS persisted (as "[]", which every reader treats as absent),
// while an unedited empty list still skips the write (first visit
// touches no storage).
//
// Part A (behavioral, real modules): seeds a fake IndexedDB +
// localStorage with non-empty payloads for both keys, hydrates the
// real storageDb / appStateLibrary / presetLibraryPersist modules,
// performs the exact writes the fixed persist effects issue for the
// emptied state, then simulates a reload with a fresh module instance
// and asserts the deleted records do not come back through any reader
// (parse*, hasPersisted*, the synchronous loader).
// Part B (source pins, the fix-s5-idb-latch pattern for React wiring):
// pins the decision structure of the two persist effects, whose
// hook-level behaviour cannot run under node.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name}`); }
}

// ---- fake storage backends (shared across the "reload") --------------------
const PRESETS_KEY = 'monosphere-presets-v1';
const SEQUENCE_KEY = 'monosphere-preset-sequence-v1';
const seededPresets = JSON.stringify([
  { id: 'p-del-1', name: 'Delete One', config: {}, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  { id: 'p-del-2', name: 'Delete Two', config: {}, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
]);
const seededSequence = JSON.stringify([
  { id: 's-del-1', presetId: 'p-del-1', label: 'K1', holdSeconds: 2, transitionSeconds: 1.5 },
  { id: 's-del-2', presetId: 'p-del-2', label: 'K2', holdSeconds: 2, transitionSeconds: 1.5 },
]);
const idbStore = new Map([
  [PRESETS_KEY, { key: PRESETS_KEY, value: seededPresets }],
  [SEQUENCE_KEY, { key: SEQUENCE_KEY, value: seededSequence }],
]);
const lsData = new Map([
  [PRESETS_KEY, seededPresets],
  [SEQUENCE_KEY, seededSequence],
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

// ---- bundle the real modules (one bundle: the readers share the
// storage module's payload cache, so they must share the instance) ----
const outDir = mkdtempSync(join(tmpdir(), 'fix-wiring-deleteall-'));
const entry = join(outDir, 'lib.mjs');
writeFileSync(join(outDir, 'entry.ts'), [
  `export * from ${JSON.stringify(join(ROOT, 'lib/storageDb.ts'))};`,
  `export * from ${JSON.stringify(join(ROOT, 'lib/appStateLibrary.ts'))};`,
  `export * from ${JSON.stringify(join(ROOT, 'lib/presetLibraryPersist.ts'))};`,
].join('\n'));
await build({
  entryPoints: [join(outDir, 'entry.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: entry,
  logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' },
});
const bundleUrl = pathToFileURL(entry).href;

// ---- Part A: session 1 — seeded payloads are live, then delete-all --------
const S1 = await import(bundleUrl);
check('A01 hydration settles with IndexedDB available', (await S1.ensureStorageHydration()) === true);
const seededRecords = S1.parsePersistedPresetRecords(S1.getHydratedPayload(PRESETS_KEY));
check('A02 seeded preset payload reads back (2 records)', Array.isArray(seededRecords) && seededRecords.length === 2);
check('A03 hasPersistedPresetRecords is true for the seeded payload', S1.hasPersistedPresetRecords() === true);
const seededItems = S1.parsePersistedPresetSequence(
  S1.getHydratedPayload(SEQUENCE_KEY), new Set(['p-del-1', 'p-del-2']));
check('A04 seeded sequence payload reads back (2 items)', Array.isArray(seededItems) && seededItems.length === 2);
check('A05 hasPersistedPresetSequence is true for the seeded payload', S1.hasPersistedPresetSequence() === true);

// The exact writes the fixed persist effects issue for the emptied state.
const emptySave = await S1.persistPresetRecordsVerifiedIdb(PRESETS_KEY, []);
check('A06 verified save of the emptied library succeeds', emptySave.ok === true);
S1.putStoragePayload(SEQUENCE_KEY, '[]');
let sequenceFlushed = false;
for (let i = 0; i < 100 && !sequenceFlushed; i += 1) {
  sequenceFlushed = S1.getHydratedPayload(SEQUENCE_KEY) === '[]';
  if (!sequenceFlushed) await new Promise((resolve) => { setTimeout(resolve, 20); });
}
check('A07 emptied sequence write lands in the payload cache', sequenceFlushed);
check('A08 IndexedDB now holds "[]" for the presets key', idbStore.get(PRESETS_KEY)?.value === '[]');
check('A09 IndexedDB now holds "[]" for the sequence key', idbStore.get(SEQUENCE_KEY)?.value === '[]');
check('A10 localStorage mirror holds "[]" for both keys',
  lsData.get(PRESETS_KEY) === '[]' && lsData.get(SEQUENCE_KEY) === '[]');
check('A11 in-session readers treat the emptied library as absent',
  S1.parsePersistedPresetRecords(S1.getHydratedPayload(PRESETS_KEY)) === null
  && S1.hasPersistedPresetRecords() === false);
check('A12 in-session readers treat the emptied sequence as absent',
  S1.parsePersistedPresetSequence(S1.getHydratedPayload(SEQUENCE_KEY), new Set(['p-del-1', 'p-del-2'])) === null
  && S1.hasPersistedPresetSequence() === false);

// ---- Part A: session 2 — simulated reload; nothing resurrects --------------
const S2 = await import(`${bundleUrl}?reload=1`);
check('A13 reload hydration settles', (await S2.ensureStorageHydration()) === true);
check('A14 after reload the deleted presets do not come back (parse)',
  S2.parsePersistedPresetRecords(S2.getHydratedPayload(PRESETS_KEY)) === null);
check('A15 after reload the deleted presets do not come back (loader)',
  Array.isArray(S2.loadPresetRecords()) && S2.loadPresetRecords().length === 0);
check('A16 after reload hasPersistedPresetRecords stays false', S2.hasPersistedPresetRecords() === false);
check('A17 after reload the deleted sequence items do not come back',
  S2.parsePersistedPresetSequence(S2.getHydratedPayload(SEQUENCE_KEY), new Set(['p-del-1', 'p-del-2'])) === null
  && S2.hasPersistedPresetSequence() === false);
// Guard against a vacuous harness: the same readers still see a payload
// when one is actually written.
const probeSave = await S2.persistPresetRecordsVerifiedIdb(PRESETS_KEY, [
  { id: 'p-new-1', name: 'Probe', config: {}, createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
]);
const probeRecords = S2.parsePersistedPresetRecords(S2.getHydratedPayload(PRESETS_KEY));
check('A18 harness sanity: a freshly written record reads back',
  probeSave.ok === true && Array.isArray(probeRecords) && probeRecords.length === 1 && probeRecords[0].id === 'p-new-1');

// ---- Part B: source pins for the two persist effects -----------------------
const libHook = readFileSync(join(ROOT, 'lib/usePresetLibrary.ts'), 'utf8');
check('B01 presets: the empty skip is gated on the library being unedited',
  libHook.includes('if (presets.length === 0 && !userEditedPresetsRef.current) {'));
check('B02 presets: the old unconditional empty skip is gone',
  !libHook.includes('every preset was deleted'));
check('B03 presets: the starter-identity skip only applies to non-empty lists',
  libHook.includes('if (presets.length > 0 && isStarterPresetLibrary(presets, starterLibrary)) {'));
check('B04 presets: the emptied list reaches the verified save',
  libHook.includes('persistPresetRecordsVerifiedIdb(PRESET_STORAGE_KEY, presets)'));
check('B05 presets: hydration gate before persisting is intact',
  libHook.includes('if (!presetsStorageReady) {'));

const seqHook = readFileSync(join(ROOT, 'lib/useSequencePlayback.ts'), 'utf8');
check('B06 sequence: the persisted latch exists',
  seqHook.includes('const sequencePersistedRef = useRef(false);'));
check('B07 sequence: the empty skip requires never-persisted',
  seqHook.includes('if (!hadPersistedSequence && !sequencePersistedRef.current) {'));
check('B08 sequence: an emptied persisted sequence is stored as "[]"',
  seqHook.includes("putStoragePayload(PRESET_SEQUENCE_STORAGE_KEY, '[]');"));
check('B09 sequence: a non-empty persist latches the ref',
  seqHook.includes('sequencePersistedRef.current = true;'));
check('B10 sequence: the old unconditional empty skip is gone',
  !seqHook.includes('every item was removed'));
check('B11 sequence: the non-empty write is unchanged',
  seqHook.includes('putStoragePayload(PRESET_SEQUENCE_STORAGE_KEY, JSON.stringify(presetSequence));'));
check('B12 sequence: the starter-identity skip is intact',
  seqHook.includes('if (isStarterPresetSequence(presetSequence, starterLibrary)) {'));

console.log(failures === 0 ? 'ALL PASS (30 checks)' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
