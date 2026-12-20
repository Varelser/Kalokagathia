// R1 L-6 / L-7 — failures that only reached the console.
//  L-6: useStarterPresetLibrary swallowed a load failure (console.warn);
//       private mode silently stayed on the placeholder config.
//  L-7: the persistent-storage outcome never reached the UI.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.R1_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };
const app = readFileSync(join(ROOT, 'App.tsx'), 'utf8');
check('L-6: App reads the load error (useStarterPresetLibraryState)', app.includes('useStarterPresetLibraryState('));
check('L-6: App surfaces it through setLibraryNotice', /starterLibraryError[\s\S]{0,400}setLibraryNotice\(/.test(app));
check('L-7: App passes a result observer to requestPersistentStorageOnce', /requestPersistentStorageOnce\(\(result\)/.test(app));
check('L-7: App gates the notice with shouldShowPersistNotice (opt-in, once)', app.includes('shouldShowPersistNotice('));

const BUNDLE = join(ROOT, 'scripts', `.r1-l6l7-test-${process.pid}.mjs`);
let lib = null;
try {
  await build({
    stdin: {
      contents: `
        export { runStarterLoad } from './lib/lazyStarterLibrary.ts';
        export * from './lib/platformFeatures.ts';
      `,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent', external: ['react'],
  });
  lib = await import(pathToFileURL(BUNDLE).href);
  unlinkSync(BUNDLE);
} catch (error) {
  check(`modules bundle (${String(error.message).split('\n')[0]})`, false);
}
if (lib) {
  const warn = console.warn; const info = console.info; console.warn = () => {}; console.info = () => {};
  const tick = () => new Promise((r) => setTimeout(r, 0));
  // L-6
  { const got = []; const lib1 = { presets: [], marker: 1 };
    lib.runStarterLoad(async () => lib1, { isCancelled: () => false, onLoaded: (l) => got.push(['loaded', l]), onError: (e) => got.push(['error', e]) });
    await tick();
    check('L-6: success -> onLoaded', got.length === 1 && got[0][0] === 'loaded' && got[0][1] === lib1); }
  { const got = [];
    lib.runStarterLoad(async () => { throw new Error('chunk 404'); }, { isCancelled: () => false, onLoaded: () => got.push('loaded'), onError: (e) => got.push(['error', e.message]) });
    await tick();
    check('L-6: async failure -> onError (no longer console-only)', got.length === 1 && got[0][0] === 'error' && got[0][1] === 'chunk 404'); }
  { const got = [];
    lib.runStarterLoad(() => { throw new Error('sync'); }, { isCancelled: () => false, onLoaded: () => got.push('loaded'), onError: () => got.push('error') });
    check('L-6: synchronous throw is contained -> onError', got.join() === 'error'); }
  { const got = []; let cancelled = false;
    lib.runStarterLoad(async () => { cancelled = true; throw new Error('late'); }, { isCancelled: () => cancelled, onLoaded: () => got.push('loaded'), onError: () => got.push('error') });
    await tick();
    check('L-6: a cancelled load reports nothing', got.length === 0); }

  // L-7
  const run = async (storage) => { let r = null; lib.requestPersistentStorage(storage, (x) => { r = x; }); await tick(); return r; };
  check('L-7: granted -> persistent', (await run({ persisted: async () => false, persist: async () => true })) === 'persistent');
  check('L-7: already persisted -> persistent', (await run({ persisted: async () => true, persist: async () => false })) === 'persistent');
  check('L-7: refused -> best-effort', (await run({ persisted: async () => false, persist: async () => false })) === 'best-effort');
  check('L-7: no API -> unsupported', (await run({})) === 'unsupported' && (await run(undefined)) === 'unsupported');
  check('L-7: rejecting API -> unsupported', (await run({ persisted: async () => { throw new Error('x'); }, persist: async () => true })) === 'unsupported');
  check('L-7: a throwing observer cannot break boot', await (async () => { lib.requestPersistentStorage({}, () => { throw new Error('obs'); }); return true; })());
  const mem = new Map(); const st = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v); } };
  check('L-7: default is OFF (no opt-in key -> no notice, no marker written)', lib.shouldShowPersistNotice('best-effort', st) === false && mem.size === 0);
  mem.set(lib.PERSIST_NOTICE_OPT_IN_KEY, '1');
  check('L-7: opted in + best-effort -> shown once', lib.shouldShowPersistNotice('best-effort', st) === true && lib.shouldShowPersistNotice('best-effort', st) === false);
  mem.delete(lib.PERSIST_NOTICE_SHOWN_KEY);
  check('L-7: persistent / unsupported never notify', lib.shouldShowPersistNotice('persistent', st) === false && lib.shouldShowPersistNotice('unsupported', st) === false);
  check('L-7: broken storage never notifies', lib.shouldShowPersistNotice('best-effort', { getItem() { throw new Error('x'); }, setItem() {} }) === false);
  console.warn = warn; console.info = info;
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
