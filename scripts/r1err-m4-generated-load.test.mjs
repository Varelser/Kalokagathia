// R1 M-4 — handleLoadGeneratedPreset: fetch failure was unhandled and a
// late result was applied over the visitor's edits. Pins the extracted
// guarded loader (behaviour) and App's use of it (source pin).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.R1_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };

const app = readFileSync(join(ROOT, 'App.tsx'), 'utf8');
const start = app.indexOf('const handleLoadGeneratedPreset = useCallback(');
const body = start >= 0 ? app.slice(start, app.indexOf('const controlPanelProps', start)) : '';
check('App.handleLoadGeneratedPreset located', body.length > 100);
check('App delegates to loadGeneratedPresetGuarded', body.includes('loadGeneratedPresetGuarded('));
check('App no longer awaits fetchCatalogPreset bare in the handler', !/const rec = await fetchCatalogPreset\(presetId\);/.test(body));
check('App feeds the live config accessor (latestConfigRef)', body.includes('latestConfigRef.current'));

const BUNDLE = join(ROOT, 'scripts', `.r1-m4-test-${process.pid}.mjs`);
let lib = null;
try {
  await build({
    stdin: { contents: "export * from './lib/guardedGeneratedLoad.ts';", resolveDir: ROOT, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  });
  lib = await import(pathToFileURL(BUNDLE).href);
  unlinkSync(BUNDLE);
} catch (error) {
  check(`guardedGeneratedLoad bundles (${String(error.message).split('\n')[0]})`, false);
}

if (lib) {
  const warn = console.warn; console.warn = () => {};
  const rec = { id: 'g1', name: 'Gen One', config: { marker: 'rec' } };
  const make = (over = {}) => {
    const log = [];
    let live = { marker: 'start' };
    const deps = {
      presetId: 'g1',
      hasPreset: () => false,
      loadExisting: (id) => log.push(`loadExisting:${id}`),
      fetchPreset: async () => rec,
      getConfig: () => live,
      guardEdits: true,
      stopSequencePlayback: () => log.push('stop'),
      warnHeavy: () => log.push('warn'),
      addToLibrary: () => log.push('add'),
      applyInstant: () => log.push('apply'),
      notify: (n) => log.push(`notify:${n.tone}`),
      ...over,
    };
    return { deps, log, edit: () => { live = { marker: 'edited' }; } };
  };

  { const t = make({ hasPreset: () => true });
    const ok = await lib.loadGeneratedPresetGuarded(t.deps);
    check('library hit: loads normally, no fetch', ok === true && t.log.join() === 'loadExisting:g1'); }
  { const t = make();
    const ok = await lib.loadGeneratedPresetGuarded(t.deps);
    check('happy path keeps the old order: stop, warn, add, apply', ok === true && t.log.join() === 'stop,warn,add,apply'); }
  { const t = make({ fetchPreset: async () => { throw new Error('offline'); } });
    let escaped = null; let ok;
    try { ok = await lib.loadGeneratedPresetGuarded(t.deps); } catch (e) { escaped = e; }
    check('fetch reject does NOT escape as an unhandled rejection', escaped === null);
    check('fetch reject -> false, user notified, nothing applied', ok === false && t.log.join() === 'notify:error'); }
  { const t = make({ fetchPreset: async () => null });
    const ok = await lib.loadGeneratedPresetGuarded(t.deps);
    check('catalog miss -> false quietly (shelf shows its own note)', ok === false && t.log.length === 0); }
  { const t = make({ fetchPreset: async () => { t.edit(); return rec; } });
    const ok = await lib.loadGeneratedPresetGuarded(t.deps);
    check('edit during the fetch: scene NOT overwritten, preset still added to the library',
      ok === true && !t.log.includes('apply') && !t.log.includes('stop') && t.log.includes('add') && t.log.includes('notify:success')); }
  { const t = make({ guardEdits: false, fetchPreset: async () => { t.edit(); return rec; } });
    const ok = await lib.loadGeneratedPresetGuarded(t.deps);
    check('guardEdits=false (sequence / morph rewriting config) still applies', ok === true && t.log.includes('apply')); }
  { const t = make({ warnHeavy: () => { throw new Error('warn boom'); } });
    const ok = await lib.loadGeneratedPresetGuarded(t.deps);
    check('a throwing heavy-preset warning no longer aborts the load', ok === true && t.log.join() === 'stop,add,apply'); }
  { const t = make({ applyInstant: () => { throw new Error('apply boom'); } });
    let escaped = null; let ok;
    try { ok = await lib.loadGeneratedPresetGuarded(t.deps); } catch (e) { escaped = e; }
    check('a throwing apply is contained: false + notice', escaped === null && ok === false && t.log.includes('notify:error')); }
  console.warn = warn;
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
