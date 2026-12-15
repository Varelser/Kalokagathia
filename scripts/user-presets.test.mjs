// User presets ("My Presets") — the visitor's own preset store for the
// public build. Identity: records live under their own payload key
// (monosphere-user-presets-v1), strictly separate from the bundled
// library key; the payload format is the library's raw-array JSON with
// configs compacted on write and normalised on read, so an old record
// with fewer config keys (e.g. 722) loads with defaults filled in. The
// save limit is 2,000 records; overwriting never grows the list and
// stays allowed at the limit.
import { build } from 'esbuild';
import {mkdtempSync,  readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'user-presets-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const storageWrites = [];
const storageData = new Map();
globalThis.window = {
  localStorage: {
    getItem: (k) => (storageData.has(k) ? storageData.get(k) : null),
    setItem: (k, v) => { storageWrites.push(k); storageData.set(k, String(v)); },
    removeItem: (k) => { storageData.delete(k); },
  },
  history: { replaceState: () => {} },
  location: { pathname: '/', search: '' },
};

await build({
  stdin: {
    contents: `
      export { USER_PRESET_LIMIT, USER_PRESETS_STORAGE_KEY, checkUserPresetCapacity, loadUserPresetRecords, parseUserPresetRecords } from './lib/userPresetStore.ts';
      export { createPresetRecord, duplicatePresetRecord } from './lib/presetRecordFactory.ts';
      export { compactPresetRecord } from './lib/presetLibraryPersist.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { PRESETS_PAYLOAD_KEY, USER_PRESETS_PAYLOAD_KEY } from './lib/storageDb.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  USER_PRESET_LIMIT, USER_PRESETS_STORAGE_KEY, checkUserPresetCapacity,
  loadUserPresetRecords, parseUserPresetRecords,
  createPresetRecord, duplicatePresetRecord, compactPresetRecord,
  DEFAULT_CONFIG, normalizeConfig, PRESETS_PAYLOAD_KEY, USER_PRESETS_PAYLOAD_KEY,
} = lib;

const fullKeyCount = Object.keys(DEFAULT_CONFIG).length;
const numericKey = Object.keys(DEFAULT_CONFIG).find((k) => typeof DEFAULT_CONFIG[k] === 'number');
const tweakedValue = DEFAULT_CONFIG[numericKey] + 0.375;

// --- key separation -------------------------------------------------
check('user payload key is monosphere-user-presets-v1', USER_PRESETS_PAYLOAD_KEY === 'monosphere-user-presets-v1');
check('store key matches payload key', USER_PRESETS_STORAGE_KEY === USER_PRESETS_PAYLOAD_KEY);
check('user key differs from bundled library key', USER_PRESETS_PAYLOAD_KEY !== PRESETS_PAYLOAD_KEY && PRESETS_PAYLOAD_KEY === 'monosphere-presets-v1');

// --- capacity (limit 2,000) ----------------------------------------
check('limit is 2000', USER_PRESET_LIMIT === 2000);
const dummy = (n) => Array.from({ length: n }, (_, i) => ({ id: `d${i}` }));
check('capacity ok at 1999', checkUserPresetCapacity(dummy(1999)).ok === true);
check('capacity refused at 2000', (() => { const c = checkUserPresetCapacity(dummy(2000)); return c.ok === false && c.reason === 'limit-reached'; })());
check('capacity refused above 2000', checkUserPresetCapacity(dummy(2001)).ok === false);

// --- round trip: create -> compact (persist format) -> parse -------
const sourceConfig = { ...DEFAULT_CONFIG, [numericKey]: tweakedValue };
const record = createPresetRecord(sourceConfig, 'Round Trip', 0);
const compacted = compactPresetRecord(record);
const untouchedKey = Object.keys(DEFAULT_CONFIG).find((k) => k !== numericKey && typeof DEFAULT_CONFIG[k] === 'number');
check('compacted record keeps only the tweaked key', compacted.config[numericKey] === tweakedValue && !(untouchedKey in compacted.config), `compact keys: ${Object.keys(compacted.config).join(',')}`);
const payload = JSON.stringify([record].map(compactPresetRecord));
const parsed = parseUserPresetRecords(payload);
check('round trip yields one record', parsed.length === 1);
check('round trip keeps name', parsed[0]?.name === 'Round Trip');
check('round trip keeps tweaked value', parsed[0]?.config[numericKey] === tweakedValue);
check('round trip config equals normalised source', JSON.stringify(parsed[0]?.config) === JSON.stringify(normalizeConfig(record.config)));
check('round trip config is full-size', Object.keys(parsed[0]?.config ?? {}).length === fullKeyCount, `got ${Object.keys(parsed[0]?.config ?? {}).length} of ${fullKeyCount}`);

// duplicate keeps config, gets a fresh id and " Copy" name
const dup = duplicatePresetRecord(record);
check('duplicate has fresh id and Copy name', dup.id !== record.id && dup.name === 'Round Trip Copy');
check('duplicate config matches source', JSON.stringify(dup.config) === JSON.stringify(normalizeConfig(record.config)));

// --- old record with only 722 keys ----------------------------------
const oldKeys = [numericKey, ...Object.keys(DEFAULT_CONFIG).filter((k) => k !== numericKey).slice(0, 721)];
const oldConfig = Object.fromEntries(oldKeys.map((k) => [k, DEFAULT_CONFIG[k]]));
oldConfig[numericKey] = tweakedValue;
check('old record fixture has 722 keys', Object.keys(oldConfig).length === 722, `got ${Object.keys(oldConfig).length}`);
const oldRecord = { id: 'old-722', name: 'Old Build Preset', config: oldConfig, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
const oldParsed = parseUserPresetRecords(JSON.stringify([oldRecord].map(compactPresetRecord)));
check('old 722-key record parses', oldParsed.length === 1 && oldParsed[0]?.name === 'Old Build Preset');
check('old record config filled to full size', Object.keys(oldParsed[0]?.config ?? {}).length === fullKeyCount, `got ${Object.keys(oldParsed[0]?.config ?? {}).length} of ${fullKeyCount}`);
check('old record keeps its tweaked value', oldParsed[0]?.config[numericKey] === tweakedValue);
const missingKey = Object.keys(DEFAULT_CONFIG).find((k) => !(k in oldConfig));
check('old record missing key filled with default', oldParsed[0]?.config[missingKey] === DEFAULT_CONFIG[missingKey]);

// --- empty / invalid payloads ---------------------------------------
check('null payload yields []', Array.isArray(parseUserPresetRecords(null)) && parseUserPresetRecords(null).length === 0);
check('empty array payload yields []', parseUserPresetRecords('[]').length === 0);
check('garbage payload yields []', parseUserPresetRecords('not json').length === 0);

// --- synchronous load: localStorage fallback + library separation ---
storageData.clear(); storageWrites.length = 0;
const mine = createPresetRecord(sourceConfig, 'Mine', 0);
const bundled = createPresetRecord(DEFAULT_CONFIG, 'Bundled', 0);
storageData.set(USER_PRESETS_PAYLOAD_KEY, JSON.stringify([mine].map(compactPresetRecord)));
storageData.set(PRESETS_PAYLOAD_KEY, JSON.stringify([bundled].map(compactPresetRecord)));
const loaded = loadUserPresetRecords();
check('load returns only user records', loaded.length === 1 && loaded[0]?.name === 'Mine');
check('load performs no storage writes', storageWrites.length === 0, `writes: ${storageWrites.join(',')}`);
check('bundled payload untouched by load', storageData.get(PRESETS_PAYLOAD_KEY).includes('Bundled'));
storageData.clear();
check('load with empty storage yields []', loadUserPresetRecords().length === 0);

// --- wiring / scope guards (source-level) ---------------------------
const usePresetLibrarySrc = readFileSync(join(ROOT, 'lib', 'usePresetLibrary.ts'), 'utf8');
check('bundled library public read-only guard intact', usePresetLibrarySrc.includes('Public library is read-only in this build.'));
const appSrc = readFileSync(join(ROOT, 'App.tsx'), 'utf8');
check('useUserPresets enabled only in public scope', appSrc.includes('useUserPresets({') && appSrc.includes('enabled: isPublicLibraryMode'));
const globalPresetsSrc = readFileSync(join(ROOT, 'components', 'controlPanelGlobalPresets.tsx'), 'utf8');
check('My Presets block gated on public scope', globalPresetsSrc.includes('isPublicLibrary && userPresets') && globalPresetsSrc.includes('ControlPanelUserPresets'));
const hookSrc = readFileSync(join(ROOT, 'lib', 'useUserPresets.ts'), 'utf8');
check('hook persists only under the user key', hookSrc.includes('persistPresetRecordsVerifiedIdb(USER_PRESETS_STORAGE_KEY') && !hookSrc.includes('PRESETS_PAYLOAD_KEY'));
check('hook refuses create/duplicate at limit via capacity check', (hookSrc.match(/checkUserPresetCapacity/g) ?? []).length >= 2);

console.log(failures === 0 ? 'ALL PASS (user-presets)' : `${failures} FAILURES (user-presets)`);
process.exit(failures === 0 ? 0 : 1);
