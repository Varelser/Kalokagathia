// R1 L-3 / L-4 — impure updater / render-time ref writes in App.tsx.
//  L-3: the starter fill-in assigned starterConfigRef.current INSIDE a
//       setConfig updater. React may invoke updaters twice (StrictMode —
//       index.tsx mounts <React.StrictMode>), so the ref could end up
//       holding a different object than the state that was adopted, and
//       the identity tests (shareSceneEdited, autosave restore) misfire.
//  L-4: validPresetIdsRef was written during render (now an effect), and
//       loadPresetSequence in render is wrapped so a throw degrades to [].
//       The hadPersisted* latches are DELIBERATELY left (pinned by
//       fix-s5-idb-latch, and React documents the lazy `ref === null`
//       initialisation pattern as render-safe) — see report.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.R1_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };
const app = readFileSync(join(ROOT, 'App.tsx'), 'utf8');

// L-3
const fillStart = app.indexOf('useEffect(() => {\n    if (isPublicLibraryMode || !starterLibrary) {');
const fill = fillStart >= 0 ? app.slice(fillStart, app.indexOf('}, [isPublicLibraryMode, starterLibrary, setConfig, setPresetSequence]);', fillStart)) : '';
check('starter fill-in effect located', fill.length > 100);
const upd = fill.match(/setConfig\(\(prev\) => \{[\s\S]*?\n    \}\);/) ?? fill.match(/setConfig\(\(prev\) => [^\n]*\n?[^\n]*\);/);
check('L-3: the setConfig updater contains no ref assignment', !!upd && !/Ref\.current\s*=/.test(upd[0]));
check('L-3: the updater does not call loadInitialPrivateConfig (no work inside the updater)', !!upd && !upd[0].includes('loadInitialPrivateConfig'));
check('L-3: starterConfigRef is assigned once, outside any updater, guarded by null', /if \(starterConfigRef\.current === null\) \{\s*starterConfigRef\.current = loadInitialPrivateConfig\(starterLibrary\);/.test(fill));
check('L-3: updater returns the ref object (same object for double invocation)', !!upd && upd[0].includes('starterConfigRef.current'));

// model: why the old shape breaks and the new one does not (React double-invokes updaters)
{
  const run = (makeUpdater) => {
    const initial = { id: 'initial' }; const ref = { current: null };
    const updater = makeUpdater(initial, ref);
    // React (updateReducerImpl, StrictMode) adopts the FIRST result and
    // discards the result of the second, checking invocation.
    const first = updater(initial);
    updater(initial);
    return { adopted: first, ref: ref.current };
  };
  const oldShape = run((initial, ref) => (prev) => { if (prev !== initial) return prev; const filled = { id: 'filled' }; ref.current = filled; return filled; });
  check('model: OLD shape — ref ends up different from the adopted state', oldShape.ref !== oldShape.adopted);
  const newShape = run((initial, ref) => { ref.current = { id: 'filled' }; return (prev) => (prev === initial ? ref.current : prev); });
  check('model: NEW shape — ref IS the adopted state', newShape.ref === newShape.adopted);
}

// autosave restore updater stays pure (also M-3 pin)
const restoreStart = app.indexOf('REVIEW2-ZOOM-FIX (finding 3): restore the autosaved');
const restore = restoreStart >= 0 ? app.slice(restoreStart, app.indexOf('const {\n    dismissFrameNotice', restoreStart)) : '';
check('L-3: restore updater has no side effects / no normalizeConfig', !/setConfig\(\(prev\) => \([\s\S]*?\)\);/.test(restore) || !/setConfig\(\(prev\) => \([\s\S]*?(normalizeConfig|Ref\.current\s*=)[\s\S]*?\)\);/.test(restore));

// L-4
check('L-4: validPresetIdsRef is no longer written during render', !/\n  validPresetIdsRef\.current = validPresetIds;\n/.test(app));
check('L-4: validPresetIdsRef is written in an effect declared before the fill-in effect',
  /useEffect\(\(\) => \{\s*validPresetIdsRef\.current = validPresetIds;\s*\}, \[validPresetIds\]\);/.test(app)
  && app.indexOf('validPresetIdsRef.current = validPresetIds;') < app.indexOf('const starterSequence = loadPresetSequence('));
const seqStart = app.indexOf('if (initialPresetSequenceRef.current === null) {');
const seq = seqStart >= 0 ? app.slice(seqStart, seqStart + 500) : '';
check('L-4: render-time loadPresetSequence is guarded (throw -> [])', seq.includes('tryRun(() => loadPresetSequence(validPresetIds))'));
check('L-4: the hadPersisted* latches are untouched (fix-s5-idb-latch pins them)',
  app.includes('hadPersistedPresetsRef.current = !isPublicLibraryMode && hasPersistedPresetRecords();')
  && app.includes('hadPersistedSequenceRef.current = !isPublicLibraryMode && hasPersistedPresetSequence();'));
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
