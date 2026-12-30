// FIX-SPEC-RESET-WIRING dedicated test.
//
// lib/gpgpuSpeculation.ts keeps its premise monitor in a
// module singleton (sharedMonitor) that the scene wiring and
// the bench/diag surface both read. The module's own docs
// assume a fresh mount starts clean (the latch "stays off
// until reset (a fresh mount)"), and resetSpeculationState()
// is the exported hygiene entry — but before this unit no
// production code called it, so the latch, the cumulative
// counters and the windows survived an unmount and the next
// mount inherited them (page-session scope instead of the
// documented mount scope).
//
// This test bundles lib/gpgpuSpeculation.ts with esbuild
// (the CAND43-SPEC-CORE test pattern) and pins:
//   1. the singleton semantics — getSpecPremiseMonitor()
//      returns the one shared instance, and the state dirtied
//      through it is the state resetSpeculationState()
//      clears;
//   2. the reset itself — after dirtying every field the
//      snapshot exposes (latch, cooldown, counters, windows,
//      quiet counter, last busy), one call returns the
//      snapshot to its initial values, and the public gate
//      stops answering 'latched:';
//   3. the scene wiring (source pins) — the name is imported
//      from ../lib/gpgpuSpeculation, there is exactly one
//      call site, and it sits inside the unmount cleanup
//      effect that disposes the speculation passes.
//
// Run from the project root:
//   node scripts/fix-spec-reset-wiring.test.mjs

import { buildSync } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed += 1; console.log(`PASS ${name}`); }
  else { failed += 1; console.log(`FAIL ${name}`); }
}
function eq(name, actual, expected) {
  check(`${name} (got ${actual}, want ${expected})`, actual === expected);
}

const outDir = mkdtempSync(join(tmpdir(), 'fix-spec-reset-wiring-test-'));
const outfile = join(outDir, 'gpgpuSpeculation.mjs');
buildSync({
  entryPoints: ['lib/gpgpuSpeculation.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
});
const spec = await import(pathToFileURL(outfile).href);
const {
  SpecPremiseMonitor,
  getSpecPremiseMonitor,
  resetSpeculationState,
} = spec;

// --- 1. Singleton semantics --------------------------------
eq('getSpecPremiseMonitor is exported', typeof getSpecPremiseMonitor, 'function');
eq('resetSpeculationState is exported', typeof resetSpeculationState, 'function');
const monitor = getSpecPremiseMonitor();
check('shared monitor is a SpecPremiseMonitor', monitor instanceof SpecPremiseMonitor);
check('getSpecPremiseMonitor returns the same instance', getSpecPremiseMonitor() === monitor);

// --- 2. Dirty every snapshot field, then reset --------------
// Start from a known-clean slate (the singleton is fresh in
// this process, but do not rely on test order).
resetSpeculationState();
const clean = monitor.snapshot(0);
eq('fresh snapshot: hits', clean.hits, 0);
eq('fresh snapshot: latchedOff', clean.latchedOff, false);

// Idle window + quiet counter: 35 unchanged frames at 12 ms.
for (let i = 0; i < 35; i += 1) monitor.observeFrame(12, false);
// Counters: hits, misses, discards, promotions, last busy.
monitor.observeOutcome(true, 500);
monitor.observeOutcome(true, 500);
monitor.observeDiscard();
monitor.notePromotion();
monitor.noteSpecBusy(3.25);
// Miss-rate cooldown: 10 straight misses at t=1000 engage
// the stop (window >= 10 samples, miss fraction 1 > 0.5),
// stoppedUntilMs = 1000 + 3000.
for (let i = 0; i < 10; i += 1) monitor.observeOutcome(false, 1000);
// One-way latch (set last; it is the heaviest carry-over).
monitor.latchOff('test-anomaly');

const dirty = monitor.snapshot(2000);
eq('dirty: latchedOff', dirty.latchedOff, true);
eq('dirty: latchReason', dirty.latchReason, 'test-anomaly');
eq('dirty: inCooldown', dirty.inCooldown, true);
eq('dirty: hits', dirty.hits, 2);
eq('dirty: misses', dirty.misses, 10);
eq('dirty: discards', dirty.discards, 1);
eq('dirty: promotions', dirty.promotions, 1);
check('dirty: hitRate is the cumulative ratio', dirty.hitRate === 2 / 12);
eq('dirty: idleSamples', dirty.idleSamples, 35);
eq('dirty: idleP50Ms', dirty.idleP50Ms, 12);
eq('dirty: quietFrames', dirty.quietFrames, 35);
eq('dirty: lastSpecBusyMs', dirty.lastSpecBusyMs, 3.25);
const gateDirty = monitor.canSpeculate(2000, 0, 0.5);
eq('dirty gate: not ok', gateDirty.ok, false);
eq('dirty gate: latch reason wins', gateDirty.reason, 'latched:test-anomaly');

resetSpeculationState();
const after = monitor.snapshot(2000);
eq('after reset: latchedOff', after.latchedOff, false);
eq('after reset: latchReason', after.latchReason, null);
eq('after reset: inCooldown', after.inCooldown, false);
eq('after reset: hits', after.hits, 0);
eq('after reset: misses', after.misses, 0);
eq('after reset: discards', after.discards, 0);
eq('after reset: promotions', after.promotions, 0);
eq('after reset: hitRate', after.hitRate, null);
eq('after reset: missRateWindow', after.missRateWindow, null);
eq('after reset: idleP50Ms', after.idleP50Ms, null);
eq('after reset: idleSamples', after.idleSamples, 0);
eq('after reset: quietFrames', after.quietFrames, 0);
eq('after reset: lastSpecBusyMs', after.lastSpecBusyMs, null);
const gateAfter = monitor.canSpeculate(2000, 0, 0.5);
eq('after reset gate: not ok yet (warming)', gateAfter.ok, false);
eq('after reset gate: latch no longer reported', gateAfter.reason, 'idle-window-warming');

// Reset on an already-clean monitor is a no-op, not an error.
resetSpeculationState();
const again = monitor.snapshot(2000);
eq('second reset: still clean (hits)', again.hits, 0);
eq('second reset: still clean (latchedOff)', again.latchedOff, false);

// --- 3. Scene wiring source pins ----------------------------
const scene = readFileSync('components/sceneGpgpuSystem.tsx', 'utf8');
const importMatch = scene.match(/import \{([^}]*)\} from '\.\.\/lib\/gpgpuSpeculation';/s);
check('scene imports from ../lib/gpgpuSpeculation', importMatch !== null);
check(
  'import list includes resetSpeculationState',
  importMatch !== null && importMatch[1].includes('resetSpeculationState'),
);
// Count updated for U7-7 P-2 (2026-12-29): a successful
// checkpoint restore now also resets every live-evaluation
// holder to its fresh-mount state (brief supplement 5,
// general form), which adds a second call site of the
// exported hygiene entry inside the restore-success reset.
// The unmount cleanup call below is unchanged.
const nameCount = scene.split('resetSpeculationState').length - 1;
eq('scene mentions resetSpeculationState three times (import + two calls)', nameCount, 3);
const callCount = scene.split('resetSpeculationState();').length - 1;
eq('scene call sites of resetSpeculationState()', callCount, 2);

// Locate the unmount cleanup by its pass-dispose lines and
// take the enclosing effect span (other effects may also
// return cleanups, so do not just take the first match).
const disposeIdx = scene.indexOf('attrDynPassRef.current?.dispose()');
check('cleanup disposes the dyn pass somewhere in scene', disposeIdx >= 0);
const cleanupStart = disposeIdx >= 0
  ? scene.lastIndexOf('useEffect(() => () => {', disposeIdx)
  : -1;
check('unmount cleanup effect exists', cleanupStart >= 0);
const cleanupEnd = disposeIdx >= 0 ? scene.indexOf('}, []);', disposeIdx) : -1;
check('unmount cleanup effect closes with }, []);', cleanupEnd > disposeIdx);
const cleanupBody = cleanupStart >= 0 && cleanupEnd > disposeIdx
  ? scene.slice(cleanupStart, cleanupEnd)
  : '';
check('cleanup disposes the dyn pass', cleanupBody.includes('attrDynPassRef.current?.dispose()'));
check('cleanup disposes the feedback pass', cleanupBody.includes('attrFeedbackPassRef.current?.dispose()'));
check('cleanup calls resetSpeculationState()', cleanupBody.includes('resetSpeculationState();'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
