// FIX-S5-IDB dedicated checks: the "had persisted" latches
// must be taken after IndexedDB hydration settles, not during
// the first render (when getHydratedPayload is always
// undefined and an IndexedDB-only payload reads as "nothing
// persisted"). Source-pin checks, the CAM/LOCK pattern for
// React render-timing wiring.
import { readFileSync } from 'node:fs';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };

const app = readFileSync(ROOT + '/App.tsx', 'utf8');
check('App keeps the settled flag', app.includes('const storageHydrated = useStorageHydrated(true);'));
check('App no longer discards the hook result', !app.includes('\n  useStorageHydrated(true);'));
check('App presets latch is gated on settled', app.includes('if (hadPersistedPresetsRef.current === null && storageHydrated) {'));
check('App sequence latch is gated on settled', app.includes('if (hadPersistedSequenceRef.current === null && storageHydrated) {'));
const appLatchAt = app.indexOf('hadPersistedPresetsRef.current = !isPublicLibraryMode && hasPersistedPresetRecords()');
const appHookAt = app.indexOf('const storageHydrated = useStorageHydrated(true);');
check('App latch is taken after the hook call', appLatchAt > appHookAt && appHookAt >= 0);

const lib = readFileSync(ROOT + '/lib/usePresetLibrary.ts', 'utf8');
check('library latch is gated on settled', lib.includes('if (hadPersistedPresetsRef.current === null && (isPublicLibraryMode || storageHydrated)) {'));
const libLatchAt = lib.indexOf('hadPersistedPresetsRef.current = !isPublicLibraryMode && hasPersistedPresetRecords()');
const libHookAt = lib.indexOf('const storageHydrated = useStorageHydrated(!isPublicLibraryMode);');
check('library latch is taken after its hook call', libLatchAt > libHookAt && libHookAt >= 0);
check('library starter fill-in still reads the latch', lib.includes('if (isPublicLibraryMode || !starterLibrary || hadPersistedPresetsRef.current) {'));

console.log(failures === 0 ? 'ALL PASS (8 checks)' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
