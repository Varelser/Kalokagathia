// FIX-GS16-RECOVERY-U2-REBUILD dedicated test: the
// Canvas-remount recovery layer (lib/gpgpuCanvasRecovery.ts)
// behaviour + wiring pins.
//
// The defect class: the first stage (#216) asks the browser
// to restore the lost context in place, but a browser may
// refuse for the whole episode, and every rebuild path in
// the product stood on the lost context. The second stage
// retires the lost generation and remounts the main Canvas
// (S1) so a fresh context rebuilds every resource from the
// seed path. This test drives the real lib (bundled with
// esbuild) under a fake clock / fake timers and pins:
// the generation discipline (a retired generation's late
// restored / marks / frames never act on the new one —
// C12), the one-attempt-per-episode budget, C08 (seed run +
// hooks / applier registered) gating re-application, the
// C10 / C11 completion evidence (completed frames only —
// never all-zero reads or captureState — with C11 backed
// by the state evidence advancing between frames,
// addendum 1 §1), the seed mark standing only after the
// async initialization completes (addendum 1 §1), the
// episode identity of addendum 5 No.11 (a re-loss after a
// determined failure recounts no budget), and the four
// failure forms of addendum 5 No.2.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'gs16-u2-entry.ts');
fs.writeFileSync(entry, `
export {
  createCanvasRecoveryMachine,
  CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
`);
const out = join(tmpdir(), 'gs16-u2-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// --- fake clock / timers ---
function makeHarness() {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map();
  const h = {
    remounts: [],
    recovered: [],
    failures: [],
    now: () => nowMs,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: nowMs + ms }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    advance: (ms) => {
      const target = nowMs + ms;
      for (;;) {
        let best = null;
        for (const [id, t] of timers) {
          if (t.at <= target && (best === null || t.at < best.t.at)) best = { id, t };
        }
        if (best === null) break;
        timers.delete(best.id);
        nowMs = best.t.at;
        best.t.fn();
      }
      nowMs = target;
    },
    pending: () => timers.size,
  };
  h.machine = M.createCanvasRecoveryMachine({
    onRemountRequest: (g) => { h.remounts.push(g); },
    onRecovered: (g) => { h.recovered.push(g); },
    onFailed: (f) => { h.failures.push(f); },
    now: h.now,
    setTimer: h.setTimer,
    clearTimer: h.clearTimer,
  });
  return h;
}

const W = M.CANVAS_RECOVERY_OBSERVATION_WINDOW_MS;

// --- pre-registered constants ---
ok('observation window is the pre-registered 6000ms (V0 max init 1.21s x ~5)', W === 6000);

// --- idle: nothing to trigger ---
{
  const h = makeHarness();
  const s = h.machine.getSnapshot();
  ok('initial snapshot is idle at generation 0', s.phase === 'idle' && s.generation === 0 && s.episode === 0);
  ok('no rebuild available while idle', s.canRequestRebuild === false && s.rebuilding === false);
  ok('trigger outside an episode does not fire', h.machine.requestRebuild() === false && h.remounts.length === 0);
  ok('reapply is not blocked while idle', h.machine.reapplyBlockReason() === null);
  h.machine.dispose();
}

// --- a loss opens an episode; the first stage can still close it ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  let s = h.machine.getSnapshot();
  ok('loss opens episode 1 in lost phase', s.phase === 'lost' && s.episode === 1 && s.canRequestRebuild === true);
  h.machine.contextLost(0);
  ok('a repeated loss inside the episode is a no-op', h.machine.getSnapshot().episode === 1);
  ok('reapply is not blocked while merely lost', h.machine.reapplyBlockReason() === null);
  ok('current-generation restored reports current', h.machine.contextRestored(0) === 'current');
  s = h.machine.getSnapshot();
  ok('first-stage restore closes the episode as recovered', s.phase === 'idle' && h.recovered.length === 1 && h.recovered[0] === 0);
  ok('the spent episode no longer offers the trigger', h.machine.requestRebuild() === false);
  h.machine.dispose();
}

// --- the manual trigger spends the attempt and bumps the generation first ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  ok('trigger fires inside the episode', h.machine.requestRebuild() === true);
  const s = h.machine.getSnapshot();
  ok('generation bumped to 1 and remount requested for it', s.generation === 1 && h.remounts.length === 1 && h.remounts[0] === 1);
  ok('phase waits for C08 and the attempt is spent', s.phase === 'rebuilding-c08' && s.canRequestRebuild === false && s.rebuilding === true);
  ok('a second trigger in the same episode does not fire', h.machine.requestRebuild() === false && h.remounts.length === 1);
  ok('reapply is blocked with a reason while C08 is pending', typeof h.machine.reapplyBlockReason() === 'string');
  h.machine.dispose();
}

// --- generation discipline: the retired generation cannot act (C12) ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  ok('retired-generation restored is stale', h.machine.contextRestored(0) === 'stale');
  h.machine.noteSeed(0);
  h.machine.noteLiveHooks(0);
  h.machine.noteApplier(0);
  ok('retired-generation marks do not fake C08', h.machine.getSnapshot().c08Reached === false && h.machine.getSnapshot().phase === 'rebuilding-c08');
  h.machine.noteFrame(0);
  h.machine.noteError(0, 'stale error');
  h.machine.contextLost(0);
  ok('retired-generation frame / error / loss are all ignored', h.machine.getSnapshot().phase === 'rebuilding-c08' && h.failures.length === 0);
  h.machine.dispose();
}

// --- C08 needs all three marks of the new generation, in any order ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteFrame(1);
  ok('frames before C08 do not count toward C10', h.machine.getSnapshot().c10Reached === false);
  h.machine.noteApplier(1);
  h.machine.noteSeed(1);
  ok('two of three marks keep the C08 wait', h.machine.getSnapshot().phase === 'rebuilding-c08');
  h.machine.noteSeed(1);
  ok('a duplicate mark is a no-op', h.machine.getSnapshot().phase === 'rebuilding-c08');
  h.machine.noteLiveHooks(1);
  const s = h.machine.getSnapshot();
  ok('the third mark lands C08 and opens the frames wait', s.phase === 'rebuilding-frames' && s.c08Reached === true);
  ok('reapply is unblocked once C08 landed', h.machine.reapplyBlockReason() === null);
  h.machine.dispose();
}

// --- landing fix B (addendum 1 §1): C08 waits for the seed
// part — in the product the seed note stands only after the
// async WebGPU initialization completes (wiring pins below),
// so an early "seed-equivalent" completion cannot fake C08 ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  ok('C08 does not land while the seed part is outstanding', h.machine.getSnapshot().phase === 'rebuilding-c08' && h.machine.getSnapshot().c08Reached === false);
  h.machine.noteSeed(1);
  ok('C08 lands when the seed part arrives last', h.machine.getSnapshot().phase === 'rebuilding-frames' && h.machine.getSnapshot().c08Reached === true);
  h.machine.dispose();
}

// --- C10 / C11: the first completed frame after C08 is C10;
// a later frame whose state evidence advanced is C11 ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  h.machine.noteFrame(1, { simTimeSec: 2.5, totalSubsteps: 120 });
  let s = h.machine.getSnapshot();
  ok('the first frame after C08 is C10, still rebuilding', s.c10Reached === true && s.phase === 'rebuilding-frames' && h.recovered.length === 0);
  h.machine.noteFrame(1, { simTimeSec: 2.516, totalSubsteps: 124 });
  s = h.machine.getSnapshot();
  ok('a frame with advanced state evidence is C11 and closes the episode recovered', s.phase === 'idle' && h.recovered.length === 1 && h.recovered[0] === 1);
  ok('no window timer survives a completed recovery', h.pending() === 0);
  h.advance(10 * W);
  ok('nothing fires after recovery', h.failures.length === 0);
  h.machine.dispose();
}

// --- landing fix A (addendum 1 §1): C11 needs the state
// evidence to advance — a stopped scene, re-displayed with
// an unchanged fingerprint / statistics, never completes ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  const still = { simTimeSec: 4.25, totalSubsteps: 300 };
  h.machine.noteFrame(1, still);
  ok('the first evidenced frame after C08 is C10', h.machine.getSnapshot().c10Reached === true && h.machine.getSnapshot().phase === 'rebuilding-frames');
  h.machine.noteFrame(1, still);
  h.machine.noteFrame(1, { simTimeSec: 4.25, totalSubsteps: 300 });
  ok('repeated frames with unchanged state evidence never complete C11', h.machine.getSnapshot().phase === 'rebuilding-frames' && h.recovered.length === 0);
  h.machine.noteFrame(1, { simTimeSec: 4.25, totalSubsteps: 302 });
  ok('a frame whose substep count advanced completes C11', h.machine.getSnapshot().phase === 'idle' && h.recovered.length === 1 && h.recovered[0] === 1);
  h.machine.dispose();
}

// --- failure (b): C08 never arrives inside the window ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSeed(1);
  h.advance(W - 1);
  ok('no failure one ms before the C08 window closes', h.failures.length === 0);
  h.advance(1);
  const s = h.machine.getSnapshot();
  ok('C08 timeout determines the failure', s.phase === 'failed' && h.failures.length === 1 && h.failures[0].kind === 'c08-timeout');
  ok('the failure record names the attempt generation and episode', h.failures[0].generation === 1 && h.failures[0].episode === 1);
  ok('a failed episode offers no further trigger', h.machine.requestRebuild() === false);
  ok('reapply is not blocked after failure determination', h.machine.reapplyBlockReason() === null);
  h.machine.dispose();
}

// --- failure (c): frames never arrive after C08 ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  h.machine.noteFrame(1);
  h.advance(W - 1);
  ok('C10 alone holds the frames wait open', h.failures.length === 0 && h.machine.getSnapshot().phase === 'rebuilding-frames');
  h.advance(1);
  ok('frames timeout determines the failure', h.failures.length === 1 && h.failures[0].kind === 'frames-timeout');
  h.machine.dispose();
}

// --- failure (d): the new generation loses its own context before C11 ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  h.machine.contextLost(1);
  ok('a re-loss of the new generation determines the failure', h.failures.length === 1 && h.failures[0].kind === 'relost' && h.machine.getSnapshot().phase === 'failed');
  h.machine.dispose();
}

// --- failure (a): the rebuild path itself errors ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteError(1, 'new context creation failed');
  ok('a rebuild-path error determines the failure with its message', h.failures.length === 1 && h.failures[0].kind === 'rebuild-error' && h.failures[0].message === 'new context creation failed');
  h.machine.dispose();
}

// --- episode identity (addendum 5 No.11): a failure
// determination does not recount the budget — a re-loss
// while failed opens no new episode. Only a loss after a
// *recovered* episode opens a new episode. ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.advance(W);
  ok('first episode failed by timeout', h.failures.length === 1);
  h.machine.contextLost(1);
  let s = h.machine.getSnapshot();
  ok('a re-loss while failed keeps the same episode and phase', s.phase === 'failed' && s.episode === 1 && s.canRequestRebuild === false);
  ok('the failed episode offers no new attempt', h.machine.requestRebuild() === false && h.remounts.length === 1);
  h.machine.dispose();
}
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  h.machine.noteFrame(1, { simTimeSec: 1, totalSubsteps: 10 });
  h.machine.noteFrame(1, { simTimeSec: 1.016, totalSubsteps: 12 });
  ok('the episode recovered', h.machine.getSnapshot().phase === 'idle' && h.recovered.length === 1 && h.recovered[0] === 1);
  h.machine.contextLost(1);
  let s = h.machine.getSnapshot();
  ok('a loss after a recovered episode opens episode 2 with a fresh attempt', s.phase === 'lost' && s.episode === 2 && s.canRequestRebuild === true);
  ok('the new episode can spend its attempt', h.machine.requestRebuild() === true && h.machine.getSnapshot().generation === 2);
  h.machine.noteSeed(2);
  h.machine.noteLiveHooks(2);
  h.machine.noteApplier(2);
  h.machine.noteFrame(2, { simTimeSec: 0.5, totalSubsteps: 4 });
  h.machine.noteFrame(2, { simTimeSec: 0.516, totalSubsteps: 6 });
  s = h.machine.getSnapshot();
  ok('the second episode can recover', s.phase === 'idle' && h.recovered.length === 2 && h.recovered[1] === 2);
  h.machine.contextLost(2);
  ok('a loss after a recovered episode opens episode 3', h.machine.getSnapshot().episode === 3 && h.machine.getSnapshot().phase === 'lost');
  h.machine.dispose();
}

// --- landing fix C (addendum 5 No.11): a re-loss after a
// determined failure recounts no budget ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSeed(1);
  h.advance(W);
  ok('the attempt failed by C08 timeout', h.failures.length === 1 && h.machine.getSnapshot().phase === 'failed');
  const episodeBefore = h.machine.getSnapshot().episode;
  h.machine.contextLost(1);
  const s = h.machine.getSnapshot();
  ok('a re-loss after failure opens no new episode', s.episode === episodeBefore && s.phase === 'failed');
  ok('no fresh attempt is offered after failure', s.canRequestRebuild === false && h.machine.requestRebuild() === false && h.remounts.length === 1);
  ok('no second failure record is produced by the re-loss', h.failures.length === 1);
  h.machine.dispose();
}

// --- dispose stops everything ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.dispose();
  h.advance(10 * W);
  ok('dispose cancels the pending window', h.failures.length === 0 && h.pending() === 0);
  ok('calls after dispose are no-ops', h.machine.requestRebuild() === false && h.machine.contextRestored(1) === 'stale');
}

// --- wiring pins ---
const read = (rel) => fs.readFileSync(join(CWD, rel), 'utf8');
const lib = read('lib/gpgpuCanvasRecovery.ts');
ok('the layer clears the banner through the health store on recovery', lib.includes("import { reportWebglContextRestored } from './gpuDeviceHealth';"));
const runtime = read('components/useGpgpuRuntime.ts');
ok('runtime notes the loss to the recovery layer', runtime.includes('noteCanvasRecoveryContextLost('));
ok('runtime asks the layer before letting a restored act', runtime.includes('noteCanvasRecoveryContextRestored('));
ok('runtime notes the seed run', runtime.includes('noteCanvasRecoverySeed('));
ok('runtime defers the seed note to the WebGPU init completion (fix B)', runtime.includes('wgMorph ? wgMorph.normalData : null, () => {') && runtime.includes('onSettled?.()'));
ok('runtime notes the applier registration', runtime.includes('noteCanvasRecoveryApplier('));
ok('runtime keeps the audit-fix-2 handlers', runtime.includes("canvas.addEventListener('webglcontextlost', onLost);") && runtime.includes('reportWebglContextLost();'));
const scene = read('components/sceneGpgpuSystem.tsx');
ok('scene notes the live-hooks registration', scene.includes('noteCanvasRecoveryLiveHooks('));
ok('scene notes completed frames next to the checkpoint frame note', scene.includes('noteCanvasRecoveryFrame(') && scene.includes('noteCheckpointFrame(dt);'));
const layout = read('components/AppRootLayout.tsx');
ok('layout reads the recovery snapshot', layout.includes('useCanvasRecovery()'));
ok('layout keys the main scene by the recovery generation', layout.includes('key={canvasRecovery.generation}'));
ok('layout offers the manual rebuild trigger', layout.includes('requestCanvasRebuild()'));
const initialState = read('lib/gpgpuInitialState.ts');
ok('initial-state reapply passes the recovery gate', initialState.includes('canvasRecoveryReapplyBlockReason()'));
const bridge = read('lib/gpgpuCheckpointBridge.ts');
ok('checkpoint reapply passes the recovery gate', bridge.includes('canvasRecoveryReapplyBlockReason()'));
const strings = read('lib/uiStrings.ts');
ok('banner strings for the rebuild action exist', strings.includes("'app.webglRebuildAction'") && strings.includes("'app.webglRebuilding'") && strings.includes("'app.webglRebuildFailed'"));

console.log(`${pass} passed, ${fail} failed`);
console.log(fail === 0 ? 'ALL PASS' : 'FAILURES PRESENT');
process.exit(fail === 0 ? 0 : 1);
