// R1 M-3 / M-9 — boot-time restore of the autosaved project.
//  M-9: App decided "recovered fallback" by the NAME 'Recovered Project',
//       so (a) a corrupt payload was dropped silently and (b) a real
//       project the user named 'Recovered Project' was never restored.
//       Now loadProjectData marks synthesized fallbacks by identity
//       (isRecoveredProject) and App notifies + copies the raw payload aside.
//  M-3: normalizeConfig(saved.currentConfig) ran inside a setConfig updater
//       (executed during render): a throw failed the whole render, and the
//       stored data made every reload fail the same way. Now computed
//       outside the updater, inside a try, failure -> notice + quarantine.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.R1_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };

// ---- App wiring (source pins, repo style) ----
const app = readFileSync(join(ROOT, 'App.tsx'), 'utf8');
const effStart = app.indexOf('REVIEW2-ZOOM-FIX (finding 3): restore the autosaved');
const effEnd = app.indexOf('const {\n    dismissFrameNotice', effStart);
const eff = effStart >= 0 && effEnd > effStart ? app.slice(effStart, effEnd) : '';
check('restore effect located', eff.length > 200);
check("M-9: no longer decides by the name string 'Recovered Project'", eff.length > 0 && !eff.includes("saved.name === 'Recovered Project'"));
check('M-9: uses isRecoveredProject()', eff.includes('isRecoveredProject(saved)'));
check('M-9: the user is told (setLibraryNotice) when the saved data is unreadable', eff.includes('setLibraryNotice(') && eff.includes("'unreadable'"));
check('M-9/M-3: raw payload is copied aside (quarantine), not deleted', eff.includes('quarantineRawPayload('));
const updaterMatch = eff.match(/setConfig\(\(prev\) => \([\s\S]*?\)\);/);
check('M-3: normalizeConfig is NOT inside the setConfig updater', !!updaterMatch && !updaterMatch[0].includes('normalizeConfig'));
check('M-3: normalizeConfig runs inside tryRun()', /tryRun\(\(\) => normalizeConfig\(saved\.currentConfig\)\)/.test(eff));
check('M-3: broken-config failure is reported', eff.includes("'broken-config'"));

// ---- library behaviour ----
const store = new Map();
globalThis.window = globalThis;
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
const BUNDLE = join(ROOT, 'scripts', `.r1-m3-test-${process.pid}.mjs`);
let lib = null;
try {
  await build({
    stdin: {
      contents: `
        export * from './lib/bootRestoreGuard.ts';
        export { loadProjectData, buildProjectData, hasPersistedProjectPayload } from './lib/projectStateStorage.ts';
        export * as shared from './lib/projectStateShared.ts';
        export { normalizeConfig } from './lib/appStateConfig.ts';
        export * as ps from './lib/projectState.ts';
      `,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  });
  lib = await import(pathToFileURL(BUNDLE).href);
  unlinkSync(BUNDLE);
} catch (error) {
  check(`modules bundle (${String(error.message).split('\n')[0]})`, false);
}

if (lib) {
  const warn = console.warn; console.warn = () => {};
  const { loadProjectData, buildProjectData, shared, normalizeConfig, ps } = lib;
  const KEY = shared.PROJECT_STORAGE_KEY;
  const isRecovered = ps.isRecoveredProject;
  check('projectState re-exports isRecoveredProject', typeof isRecovered === 'function');

  // corrupt payload -> synthesized fallback, flagged
  store.set(KEY, '{"this is": not json');
  const fallback = loadProjectData();
  check('corrupt payload still yields the fallback project (unchanged behaviour)', fallback?.name === 'Recovered Project');
  check('M-9: the synthesized fallback is flagged', isRecovered?.(fallback) === true);

  // a genuine project that the user happened to name 'Recovered Project'
  const real = buildProjectData({
    name: 'Recovered Project', config: normalizeConfig({ cameraDistance: 7 }), activePresetId: null,
    presetBlendDuration: 1.5, sequenceLoopEnabled: true, presets: [], presetSequence: [],
    ui: { isPanelOpen: true, isPlaying: true, videoDurationSeconds: 5, videoExportMode: 'realtime', videoFps: 30 },
  });
  store.set(KEY, JSON.stringify(real));
  const loaded = loadProjectData();
  check('a real project named "Recovered Project" parses', loaded?.name === 'Recovered Project');
  check('M-9: ...and is NOT flagged as recovered (so it is restored)', isRecovered?.(loaded) === false);
  check('flag is not serialized into the project payload', !JSON.stringify(fallback).includes('recovered'));
  check('null / undefined are not recovered', isRecovered?.(null) === false && isRecovered?.(undefined) === false);
  console.warn = warn;

  // guard helpers
  const ok = lib.tryRun(() => 41 + 1);
  check('tryRun ok', ok.ok === true && ok.value === 42);
  const bad = lib.tryRun(() => { throw new Error('nope'); });
  check('tryRun captures a throw', bad.ok === false && bad.error.message === 'nope');
  const mem = new Map();
  const st = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v); } };
  check('quarantine copies the raw payload', lib.quarantineRawPayload('{"a":1}', st) === true && mem.get(lib.PROJECT_QUARANTINE_KEY) === '{"a":1}');
  lib.quarantineRawPayload('{"b":2}', st);
  check('quarantine never overwrites an earlier copy', mem.get(lib.PROJECT_QUARANTINE_KEY) === '{"a":1}');
  check('quarantine ignores empty / non-string / oversized / no storage',
    lib.quarantineRawPayload('', st) === false && lib.quarantineRawPayload(null, st) === false
    && lib.quarantineRawPayload('x'.repeat(lib.QUARANTINE_MAX_CHARS + 1), st) === false
    && lib.quarantineRawPayload('x', null) === false);
  check('quarantine survives a throwing storage', lib.quarantineRawPayload('x', { getItem: () => null, setItem() { throw new Error('quota'); } }) === false);
  check('message mentions the backup only when one exists',
    lib.restoreFailureMessage('unreadable', true).includes('退避') && !lib.restoreFailureMessage('unreadable', false).includes('退避'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
