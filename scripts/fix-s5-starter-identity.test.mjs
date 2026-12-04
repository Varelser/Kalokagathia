// FIX-S5-STARTER dedicated checks: starter identity is a
// full-content question, not an id-list question. Before the
// fix, isStarterPresetSequence compared ids only, so editing
// just the hold time or label of a starter item left the
// sequence classified as "the untouched starter sequence":
// the persist path skipped it and the hydration fill-in
// could overwrite the edits with the persisted copy.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };

const entry = 'scripts/.starter-entry.mjs';
writeFileSync(ROOT + '/' + entry, `export { isStarterPresetSequence, presetSequenceItemsEqual } from ${JSON.stringify(ROOT + '/lib/lazyStarterLibrary.ts')};\n`);
let mod;
try {
  const bundled = await build({ entryPoints: [ROOT + '/' + entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  mod = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
} finally {
  rmSync(ROOT + '/' + entry, { force: true });
}

const item = (id, extra = {}) => ({
  id,
  presetId: 'preset-' + id,
  label: 'Label ' + id,
  holdSeconds: 2,
  transitionSeconds: 1.5,
  transitionEasing: 'ease-in-out',
  screenSequenceDriveMode: 'off',
  screenSequenceDriveStrengthMode: 'auto',
  screenSequenceDriveStrengthOverride: null,
  screenSequenceDriveMultiplier: 1,
  keyframeConfig: null,
  ...extra,
});
const starter = [item('s1'), item('s2'), item('s3')];
const library = { presets: [], presetSequence: starter, activePresetId: null, presetBlendDuration: 1.5 };
const clone = (items) => items.map((it) => ({ ...it }));

check('identical copy is the starter sequence', mod.isStarterPresetSequence(clone(starter), library) === true);
check('same object list is the starter sequence', mod.isStarterPresetSequence(starter, library) === true);
check('hold-time edit breaks starter identity', mod.isStarterPresetSequence((() => { const c = clone(starter); c[1].holdSeconds = 5; return c; })(), library) === false);
check('label edit breaks starter identity', mod.isStarterPresetSequence((() => { const c = clone(starter); c[0].label = 'Renamed'; return c; })(), library) === false);
check('transition edit breaks starter identity', mod.isStarterPresetSequence((() => { const c = clone(starter); c[2].transitionSeconds = 0.5; return c; })(), library) === false);
check('preset swap breaks starter identity', mod.isStarterPresetSequence((() => { const c = clone(starter); c[0].presetId = 'preset-other'; return c; })(), library) === false);
check('reorder breaks starter identity', mod.isStarterPresetSequence([starter[1], starter[0], starter[2]].map((it) => ({ ...it })), library) === false);
check('shorter list is not the starter sequence', mod.isStarterPresetSequence(clone(starter).slice(0, 2), library) === false);
check('keyframe config difference breaks equality', mod.presetSequenceItemsEqual(item('x'), item('x', { keyframeConfig: { gpgpuCount: 4096 } })) === false);
check('keyframe config equality holds', mod.presetSequenceItemsEqual(item('x', { keyframeConfig: { gpgpuCount: 4096 } }), item('x', { keyframeConfig: { gpgpuCount: 4096 } })) === true);
check('undefined keyframe equals null keyframe', mod.presetSequenceItemsEqual(item('x', { keyframeConfig: undefined }), item('x')) === true);

// Wiring pins: the fill-in and kiosk checks use the helper.
const playback = readFileSync(ROOT + '/lib/useSequencePlayback.ts', 'utf8');
check('fill-in untouched check is content-aware', playback.includes('presetSequenceItemsEqual(item, reference)'));
check('fill-in subsequence check is content-aware', playback.includes('presetSequenceItemsEqual(item, starterLibrary.presetSequence[foundAt])'));
const kiosk = readFileSync(ROOT + '/lib/useKioskMode.ts', 'utf8');
check('kiosk reference check is content-aware', kiosk.includes('presetSequenceItemsEqual(item, reference)'));

console.log(failures === 0 ? 'ALL PASS (14 checks)' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
