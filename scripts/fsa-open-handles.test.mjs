// FSA-OPEN-HANDLES dedicated test: the File System Access
// "open side" helpers in lib/platformFeatures.ts (open picker +
// handle permission flow) and the record shaping / key constants
// in lib/fileHandleStore.ts, exercised against fake window /
// handle objects.
//
// NOTE: the IndexedDB round-trip of lib/fileHandleStore.ts is
// NOT covered here — Node has no IndexedDB, so the store's CRUD
// is only exercised through its failure-silent paths (no IDB ->
// false / null / []). The real round-trip is a browser-side
// acceptance item for this unit.
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const outdir = mkdtempSync(join(tmpdir(), 'fsaopen-'));
await build({
  entryPoints: [
    join(root, 'lib/platformFeatures.ts'),
    join(root, 'lib/fileHandleStore.ts'),
  ],
  bundle: true, format: 'esm', platform: 'node', outdir,
  splitting: true, logLevel: 'silent',
});
const P = await import(join(outdir, 'platformFeatures.js'));
const S = await import(join(outdir, 'fileHandleStore.js'));

let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
};

/* ---------- fake handles ---------- */
const makeFile = (name = 'picked.json') => new File(['{}'], name, { type: 'application/json' });
const makeHandle = (overrides = {}) => ({
  name: 'picked.json',
  getFile: async () => makeFile(),
  ...overrides,
});
const abortError = () => {
  const error = new Error('dismissed');
  error.name = 'AbortError';
  return error;
};

/* ---------- isOpenFilePickerSupported ---------- */
delete globalThis.window;
check('support: no window -> false', P.isOpenFilePickerSupported() === false);
globalThis.window = {};
check('support: window without picker -> false', P.isOpenFilePickerSupported() === false);
globalThis.window = { showOpenFilePicker: 'not-a-function' };
check('support: non-function picker -> false', P.isOpenFilePickerSupported() === false);
globalThis.window = { showOpenFilePicker: async () => [] };
check('support: function picker -> true', P.isOpenFilePickerSupported() === true);

/* ---------- pickOpenFile ---------- */
delete globalThis.window;
check('pick: unsupported -> null', (await P.pickOpenFile()) === null);

let seenPickerOptions = null;
globalThis.window = {
  showOpenFilePicker: async (options) => {
    seenPickerOptions = options;
    return [makeHandle()];
  },
};
const picked = await P.pickOpenFile({ description: 'JSON project', accept: { 'application/json': ['.json'] } });
check('pick: success returns a File', picked !== null && picked !== 'cancelled' && picked.file instanceof File);
check('pick: success returns the handle', picked !== null && picked !== 'cancelled' && picked.handle.name === 'picked.json');
check('pick: file carries the handle name', picked !== null && picked !== 'cancelled' && picked.file.name === 'picked.json');
check('pick: picker got the accept mapping', seenPickerOptions?.types?.[0]?.accept?.['application/json']?.[0] === '.json');
check('pick: picker got the description', seenPickerOptions?.types?.[0]?.description === 'JSON project');
check('pick: picker is single-select', seenPickerOptions?.multiple === false);

globalThis.window = { showOpenFilePicker: async () => { throw abortError(); } };
check('pick: AbortError -> cancelled', (await P.pickOpenFile()) === 'cancelled');

globalThis.window = { showOpenFilePicker: async () => [] };
check('pick: empty handle list -> cancelled', (await P.pickOpenFile()) === 'cancelled');

globalThis.window = { showOpenFilePicker: async () => { throw new Error('boom'); } };
check('pick: unexpected picker failure -> null (caller falls back)', (await P.pickOpenFile()) === null);

globalThis.window = {
  showOpenFilePicker: async () => [makeHandle({ getFile: async () => { throw new Error('gone'); } })],
};
check('pick: getFile failure -> null (caller falls back)', (await P.pickOpenFile()) === null);
delete globalThis.window;

/* ---------- permission helpers ---------- */
check('query: null handle -> unsupported', (await P.queryFileHandlePermission(null)) === 'unsupported');
check('query: handle without queryPermission -> unsupported', (await P.queryFileHandlePermission(makeHandle())) === 'unsupported');
for (const state of ['granted', 'denied', 'prompt']) {
  const handle = makeHandle({ queryPermission: async () => state });
  check(`query: ${state} passes through`, (await P.queryFileHandlePermission(handle)) === state);
}
{
  let seenMode = null;
  const handle = makeHandle({
    queryPermission: async (options) => { seenMode = options?.mode; return 'granted'; },
  });
  await P.queryFileHandlePermission(handle);
  check('query: default mode is read', seenMode === 'read');
  await P.queryFileHandlePermission(handle, 'readwrite');
  check('query: explicit mode is forwarded', seenMode === 'readwrite');
}
check('query: throwing queryPermission -> unsupported',
  (await P.queryFileHandlePermission(makeHandle({ queryPermission: async () => { throw new Error('x'); } }))) === 'unsupported');
check('query: unknown state string -> unsupported',
  (await P.queryFileHandlePermission(makeHandle({ queryPermission: async () => 'maybe' }))) === 'unsupported');

check('request: null handle -> unsupported', (await P.requestFileHandlePermission(null)) === 'unsupported');
check('request: handle without requestPermission -> unsupported', (await P.requestFileHandlePermission(makeHandle())) === 'unsupported');
for (const state of ['granted', 'denied', 'prompt']) {
  const handle = makeHandle({ requestPermission: async () => state });
  check(`request: ${state} passes through`, (await P.requestFileHandlePermission(handle)) === state);
}
check('request: throwing requestPermission -> denied',
  (await P.requestFileHandlePermission(makeHandle({ requestPermission: async () => { throw new Error('x'); } }))) === 'denied');

/* ---------- fileHandleStore: constants ---------- */
check('store: DB name', S.FILE_HANDLE_DB_NAME === 'kalokagathia-file-handles');
check('store: DB version', S.FILE_HANDLE_DB_VERSION === 1);
check('store: store name', S.FILE_HANDLE_STORE_NAME === 'handles');
check('store: project key', S.PROJECT_FILE_HANDLE_KEY === 'project');
check('store: library key', S.LIBRARY_FILE_HANDLE_KEY === 'preset-library');

/* ---------- fileHandleStore: record shaping ---------- */
const handle = makeHandle();
const record = S.buildFileHandleRecord('project', handle, 1234567890);
check('record: shaped with key/name/savedAt',
  record !== null && record.key === 'project' && record.name === 'picked.json' && record.savedAt === 1234567890);
check('record: keeps the handle reference', record !== null && record.handle === handle);
check('record: default savedAt is a finite number',
  Number.isFinite(S.buildFileHandleRecord('project', handle)?.savedAt));
check('record: null handle -> null', S.buildFileHandleRecord('project', null) === null);
check('record: empty key -> null', S.buildFileHandleRecord('', handle) === null);
check('record: handle without getFile -> null',
  S.buildFileHandleRecord('project', { name: 'x.json' }) === null);
check('record: handle with empty name -> null',
  S.buildFileHandleRecord('project', { name: '', getFile: async () => makeFile() }) === null);

const roundTripped = S.normalizeFileHandleRecord(record);
check('normalize: own record survives', roundTripped !== null && roundTripped.key === 'project' && roundTripped.handle === handle);
check('normalize: non-object -> null', S.normalizeFileHandleRecord('nope') === null);
check('normalize: null -> null', S.normalizeFileHandleRecord(null) === null);
check('normalize: missing savedAt -> null',
  S.normalizeFileHandleRecord({ key: 'project', name: 'a.json', handle }) === null);
check('normalize: handle without getFile -> null',
  S.normalizeFileHandleRecord({ key: 'project', name: 'a.json', savedAt: 1, handle: { name: 'a.json' } }) === null);
check('normalize: empty name -> null',
  S.normalizeFileHandleRecord({ key: 'project', name: '', savedAt: 1, handle }) === null);

/* ---------- fileHandleStore: failure-silent CRUD (no IndexedDB in Node) ---------- */
check('crud: save without IndexedDB -> false', (await S.saveFileHandleRecord('project', handle)) === false);
check('crud: load without IndexedDB -> null', (await S.loadFileHandleRecord('project')) === null);
check('crud: delete without IndexedDB -> false', (await S.deleteFileHandleRecord('project')) === false);
check('crud: list without IndexedDB -> []', Array.isArray(await S.listFileHandleRecords()) && (await S.listFileHandleRecords()).length === 0);
check('crud: load with empty key -> null', (await S.loadFileHandleRecord('')) === null);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
