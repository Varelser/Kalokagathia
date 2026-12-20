// R4 (shelf + layers) medium/low findings — dedicated test.
//   L-1  writeShellPins: an undefined patch value leaves the pin alone
//   L-5  writeShellPins: unknown keys of the stored v2 object survive
//   M-2  loadUserPresetRecords: corrupt IDB payload falls back to the
//        localStorage mirror; a well-formed empty IDB payload stays []
//   L-10 importWithRetry: one retry before a chunk failure is surfaced
//   M-1 / M-5 / L-10 (source pins) in AppSceneLayerContent.tsx
// Run: node scripts/r4-shelf-layers.test.mjs  (exit 0 = pass)
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'r4-shelf-'));
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const store = new Map();
const ls = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
globalThis.localStorage = ls;
globalThis.window = { localStorage: ls, history: { replaceState() {} }, location: { pathname: '/', search: '' } };
globalThis.__idbPayload = undefined; // undefined = not hydrated

const stubStorageDb = {
  name: 'stub-storage-db',
  setup(b) {
    b.onResolve({ filter: /\/storageDb$/ }, () => ({ path: 'stub', namespace: 'stub-db' }));
    b.onLoad({ filter: /.*/, namespace: 'stub-db' }, () => ({
      contents: `export const USER_PRESETS_PAYLOAD_KEY='monosphere-user-presets-v1';
        export const getHydratedPayload = () => globalThis.__idbPayload;
        export const LS_MIRROR_MAX_CHARS = 4_000_000;
        export const writePayloadVerified = async () => 'unavailable';
        export const writePayloadVerifiedDetailed = async () => 'unavailable';`,
      loader: 'js',
    }));
  },
};
const outfile = join(dir, 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export { loadShellPins, writeShellPins, SHELL_PINS_STORAGE_KEY } from './lib/shellPinStore.ts';
      export { loadUserPresetRecords, USER_PRESETS_STORAGE_KEY } from './lib/userPresetStore.ts';
      export { importWithRetry } from './lib/lazyImportRetry.ts';
      export { createPresetRecord } from './lib/presetRecordFactory.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
  plugins: [stubStorageDb], define: { __LIBRARY_SCOPE__: '"private"' },
});
const lib = await import(pathToFileURL(outfile).href);
unlinkSync(outfile);
const { loadShellPins, writeShellPins, SHELL_PINS_STORAGE_KEY, loadUserPresetRecords, USER_PRESETS_STORAGE_KEY,
  importWithRetry, createPresetRecord, DEFAULT_CONFIG } = lib;

// ---- L-1
store.clear();
writeShellPins({ header: true, rail: true });
writeShellPins({ rail: undefined, shelf: true });
let pins = loadShellPins();
check('L-1 undefined patch keeps rail pinned', pins.rail === true && pins.header === true && pins.shelf === true, JSON.stringify(pins));
writeShellPins({ rail: false });
check('L-1 explicit false still unpins', loadShellPins().rail === false);

// ---- L-5
store.clear();
store.set(SHELL_PINS_STORAGE_KEY, JSON.stringify({ header: true, future: { a: 1 } }));
writeShellPins({ sheet: true });
const raw = JSON.parse(store.get(SHELL_PINS_STORAGE_KEY));
check('L-5 unknown key preserved', JSON.stringify(raw.future) === '{"a":1}', JSON.stringify(raw));
check('L-5 known keys intact', raw.header === true && raw.sheet === true && raw.rail === false);
check('L-5 loadShellPins still returns exactly 4 keys', Object.keys(loadShellPins()).length === 4);

// ---- M-2
const rec = createPresetRecord(DEFAULT_CONFIG, 'mine', 0);
const mirror = JSON.stringify([rec]);
store.clear();
store.set(USER_PRESETS_STORAGE_KEY, mirror);
globalThis.__idbPayload = '{not json';
check('M-2 corrupt IDB payload falls back to mirror', loadUserPresetRecords().length === 1);
globalThis.__idbPayload = '';
check('M-2 empty-string IDB payload falls back to mirror', loadUserPresetRecords().length === 1);
globalThis.__idbPayload = '{"a":1}';
check('M-2 non-array IDB payload falls back to mirror', loadUserPresetRecords().length === 1);
globalThis.__idbPayload = '[]';
check('M-2 well-formed [] in IDB stays authoritative (no resurrection)', loadUserPresetRecords().length === 0);
globalThis.__idbPayload = mirror;
store.clear();
check('M-2 valid IDB payload still wins', loadUserPresetRecords().length === 1);
globalThis.__idbPayload = '{bad';
check('M-2 corrupt IDB + no mirror -> []', loadUserPresetRecords().length === 0);
globalThis.__idbPayload = undefined;
store.set(USER_PRESETS_STORAGE_KEY, mirror);
check('M-2 not hydrated -> mirror (unchanged)', loadUserPresetRecords().length === 1);

// ---- L-10 helper
let calls = 0;
const flaky = () => { calls += 1; return calls === 1 ? Promise.reject(new Error('chunk')) : Promise.resolve('ok'); };
check('L-10 retries once then resolves', (await importWithRetry(flaky, { retries: 1, delayMs: 0 })) === 'ok' && calls === 2);
calls = 0;
let threw = false;
await importWithRetry(() => { calls += 1; return Promise.reject(new Error('dead')); }, { retries: 1, delayMs: 0 }).catch(() => { threw = true; });
check('L-10 persistent failure still surfaces after 1 retry', threw && calls === 2);
calls = 0;
await importWithRetry(() => { calls += 1; return Promise.resolve(1); }, { retries: 1, delayMs: 0 });
check('L-10 success path loads exactly once', calls === 1);

// ---- source pins: AppSceneLayerContent.tsx
const src = readFileSync(join(ROOT, 'components/AppSceneLayerContent.tsx'), 'utf8');
const count = (re) => (src.match(re) ?? []).length;
check('M-1 five Suspense boundaries (one per family)', count(/<React\.Suspense fallback=\{null\}>/g) === 5 && count(/<\/React\.Suspense>/g) === 5);
check('M-1 each Suspense wraps exactly one ParallaxGroup', count(/<React\.Suspense fallback=\{null\}>\s*<ParallaxGroup/g) === 5);
const l1 = src.indexOf('parallaxFactors.layer1'); const l2 = src.indexOf('parallaxFactors.layer2');
check('M-1 a Suspense closes between layer1 and layer2', src.slice(l1, l2).includes('</React.Suspense>'));
check('M-5 noteSceneComposition gated by stateCacheFrameProviderEnabled', /stateCacheFrameProviderEnabled !== false;[^]*?if \(!isMainScene\) return;[^]*?noteSceneComposition\(/.test(src));
check('L-10 lazy imports go through importWithRetry with explicit { retries: 1, delayMs: 0 }', count(/importWithRetry\(/g) === 2 && count(/\{ retries: 1, delayMs: 0 \}/g) === 2);
check('L-10 no bare lazy load() left', !/lazyExact\(\(\) => load\(\)/.test(src));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
