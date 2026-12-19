// #445 FIX-REMOUNT-CONTEXT-CREATION dedicated test: the
// remount creation retry of the Canvas-remount recovery
// layer (lib/gpgpuCanvasRecovery.ts) + the layout wiring.
//
// The defect (#444's identification): on a recovery
// remount the fresh WebGL context's creation was tried
// exactly once — 74 ms after the old context's loss it
// was refused (create-error), and no retry existed
// inside the 6 s observation window, so the success
// path (rebuild in place) was abandoned at its first
// link and the episode fell to the third stage. The
// failure path itself (window expiry → stage 3) worked
// as designed.
//
// The fix pinned here: a creation failure reported for
// the rebuilding generation is answered inside the same
// C08 window on the fixed ladder
// CANVAS_RECOVERY_CREATION_RETRY_DELAYS_MS — each retry
// bumps the snapshot's mountAttempt (which the layout
// folds into the scene subtree's key, re-asking for the
// mount). The window's timer is never re-armed and a
// retry whose turn would come at or after the window's
// deadline is never scheduled, so an all-refused
// rebuild fails at the window's original deadline,
// unchanged. The initial (non-recovery) mount path is
// not involved: the note is honoured only inside a
// rebuild's C08 wait.
//
// This test drives the real lib (bundled with esbuild)
// under a fake clock / fake timers and pins:
// (a) stall → declaration (rebuild) → remount → the
//     creation retries run inside the window, on the
//     ladder, bounded;
// (b) a retry's creation succeeding lets the markers
//     complete (C08 → C10 / C11) and the episode close
//     as recovered;
// (c) with every attempt refused, the failure is
//     determined at exactly the window's original
//     deadline — the same record at the same time as a
//     machine that never heard a creation note;
// (d) the episode-1-type normal recovery lines are
//     intact: a first-stage restore closes the episode
//     without spending the rebuild, and a rebuild whose
//     first creation succeeds never touches the ladder.
// Plus the guards: stale generation, wrong phase,
// duplicate notes while a retry is pending, a note too
// late for its rung, and the adopted-continuation
// rebuild (the third stage's successor page) sharing
// the same retry.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'gs16-445-entry.ts');
fs.writeFileSync(entry, `
export {
  createCanvasRecoveryMachine,
  noteCanvasRecoveryContextCreationFailed,
  CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
  CANVAS_RECOVERY_CREATION_RETRY_DELAYS_MS,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
`);
const out = join(tmpdir(), 'gs16-445-bundle.mjs');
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
    retries: [],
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
    onRemountRetry: (g, a) => { h.retries.push([g, a]); },
    onRecovered: (g) => { h.recovered.push(g); },
    onFailed: (f) => { h.failures.push({ ...f, at: h.now() }); },
    now: h.now,
    setTimer: h.setTimer,
    clearTimer: h.clearTimer,
  });
  return h;
}

const W = M.CANVAS_RECOVERY_OBSERVATION_WINDOW_MS;
const D = M.CANVAS_RECOVERY_CREATION_RETRY_DELAYS_MS;

// --- static pins on the ladder ---
ok('S window is 6000', W === 6000);
ok('S ladder has 3 rungs', D.length === 3);
ok('S ladder rungs positive and increasing', D[0] > 0 && D[1] > D[0] && D[2] > D[1]);
{
  // With a refusal reported at once, the retries fire at
  // the rungs' cumulative offsets — all inside the window.
  let t = 0;
  let inside = true;
  for (const d of D) { t += d; if (t >= W) inside = false; }
  ok('S cumulative retry turns land inside the window', inside);
}
ok('S singleton note is exported', typeof M.noteCanvasRecoveryContextCreationFailed === 'function');

// --- (a) retries run inside the window, on the ladder, bounded ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  ok('a loss opens the episode', h.machine.getSnapshot().phase === 'lost');
  ok('a rebuild fires', h.machine.requestRebuild() === true);
  ok('a remount requested for generation 1', h.remounts.length === 1 && h.remounts[0] === 1);
  ok('a first mount attempt is 0', h.machine.getSnapshot().mountAttempt === 0);
  h.machine.noteContextCreationFailed(1, 'THREE.WebGLRenderer: Error creating WebGL context.');
  h.advance(D[0] - 1);
  ok('a no retry before the first rung', h.retries.length === 0);
  h.advance(1);
  ok('a first retry at the first rung', h.retries.length === 1 && h.retries[0][0] === 1 && h.retries[0][1] === 1);
  ok('a mountAttempt bumped to 1', h.machine.getSnapshot().mountAttempt === 1);
  ok('a still waiting for C08', h.machine.getSnapshot().phase === 'rebuilding-c08');
  h.machine.noteContextCreationFailed(1);
  h.advance(D[1]);
  ok('a second retry at the second rung', h.retries.length === 2 && h.retries[1][1] === 2);
  h.machine.noteContextCreationFailed(1);
  h.advance(D[2]);
  ok('a third retry at the third rung', h.retries.length === 3 && h.retries[2][1] === 3);
  h.machine.noteContextCreationFailed(1);
  h.advance(W - (D[0] + D[1] + D[2]) - 1);
  ok('a ladder spent: no fourth retry', h.retries.length === 3);
  ok('a no failure before the window deadline', h.failures.length === 0);
  h.advance(1);
  ok('a failure lands at the original deadline', h.failures.length === 1 && h.failures[0].at === W);
  ok('a failure kind is c08-timeout', h.failures[0].kind === 'c08-timeout');
}

// --- (b) a retry's creation succeeds: markers complete, episode recovers ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteContextCreationFailed(1);
  h.advance(D[0]);
  ok('b retry fired once', h.retries.length === 1);
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  ok('b C08 reached after the retry', h.machine.getSnapshot().phase === 'rebuilding-frames' && h.machine.getSnapshot().c08Reached);
  h.machine.noteContextCreationFailed(1);
  h.advance(D[0] + D[1]);
  ok('b a creation note after C08 is ignored', h.retries.length === 1 && h.failures.length === 0);
  h.machine.noteFrame(1, { simTimeSec: 3, totalSubsteps: 40 });
  ok('b C10 reached', h.machine.getSnapshot().c10Reached);
  h.machine.noteFrame(1, { simTimeSec: 4, totalSubsteps: 55 });
  ok('b episode recovered', h.machine.getSnapshot().phase === 'idle' && h.recovered.length === 1 && h.recovered[0] === 1);
  ok('b no failure recorded', h.failures.length === 0);
}

// --- (c) all refused: failure timing identical to a machine without the note ---
{
  const withRetry = makeHarness();
  withRetry.machine.contextLost(0);
  withRetry.machine.requestRebuild();
  withRetry.machine.noteContextCreationFailed(1);
  withRetry.advance(D[0]);
  withRetry.machine.noteContextCreationFailed(1);
  withRetry.advance(D[1]);
  withRetry.machine.noteContextCreationFailed(1);
  withRetry.advance(D[2]);
  withRetry.machine.noteContextCreationFailed(1);

  const plain = makeHarness();
  plain.machine.contextLost(0);
  plain.machine.requestRebuild();
  plain.advance(D[0] + D[1] + D[2]);

  ok('c neither has failed before the deadline', withRetry.failures.length === 0 && plain.failures.length === 0);
  withRetry.advance(W - (D[0] + D[1] + D[2]));
  plain.advance(W - (D[0] + D[1] + D[2]));
  ok('c both fail at the same instant', withRetry.failures.length === 1 && plain.failures.length === 1 && withRetry.failures[0].at === plain.failures[0].at && withRetry.failures[0].at === W);
  ok('c failure records agree', withRetry.failures[0].kind === plain.failures[0].kind && withRetry.failures[0].generation === plain.failures[0].generation && withRetry.failures[0].episode === plain.failures[0].episode);
}
{
  // A refusal reported so late that its rung would come
  // at or after the deadline is never scheduled.
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.advance(W - 300);
  h.machine.noteContextCreationFailed(1);
  h.advance(299);
  ok('c late note schedules nothing', h.retries.length === 0 && h.failures.length === 0);
  h.advance(1);
  ok('c late note still fails at the deadline', h.failures.length === 1 && h.failures[0].at === W && h.retries.length === 0);
}

// --- (d) the normal recovery lines are intact ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  ok('d first-stage restore closes the episode', h.machine.contextRestored(0) === 'current' && h.machine.getSnapshot().phase === 'idle');
  ok('d recovered without a remount', h.recovered.length === 1 && h.remounts.length === 0);
  h.machine.noteContextCreationFailed(0);
  h.advance(W + 1000);
  ok('d a creation note outside a rebuild is ignored', h.retries.length === 0 && h.failures.length === 0);
}
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  h.machine.noteFrame(1, { simTimeSec: 1, totalSubsteps: 10 });
  h.machine.noteFrame(1, { simTimeSec: 2, totalSubsteps: 21 });
  ok('d first-attempt success recovers as before', h.recovered.length === 1 && h.machine.getSnapshot().phase === 'idle');
  ok('d mountAttempt never moved', h.machine.getSnapshot().mountAttempt === 0 && h.retries.length === 0);
}

// --- guards ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.noteContextCreationFailed(0);
  h.advance(1000);
  ok('g a note in the lost phase is ignored', h.retries.length === 0);
  h.machine.requestRebuild();
  h.machine.noteContextCreationFailed(0);
  h.advance(D[0] + 100);
  ok('g a stale generation note is ignored', h.retries.length === 0 && h.machine.getSnapshot().mountAttempt === 0);
  h.machine.noteContextCreationFailed(1);
  h.machine.noteContextCreationFailed(1);
  h.advance(D[0]);
  ok('g duplicate notes stack no second rung', h.retries.length === 1);
}
{
  // The adopted continuation (the third stage's
  // successor page) enters the same C08 wait, and its
  // creation refusal — the second create-error of
  // #444's chain — is answered by the same ladder.
  const h = makeHarness();
  ok('g continuation adopted', h.machine.adoptReloadContinuation(null) === true);
  h.machine.noteContextCreationFailed(0);
  h.advance(D[0]);
  ok('g continuation creation is retried', h.retries.length === 1 && h.retries[0][0] === 0 && h.retries[0][1] === 1);
}

// --- wiring pins (source shape) ---
{
  const layout = fs.readFileSync(join(CWD, 'components/AppRootLayout.tsx'), 'utf8');
  ok('w layout reports creation failures to the layer', layout.includes('noteCanvasRecoveryContextCreationFailed'));
  ok('w layout folds mountAttempt into the scene wrapper key', layout.includes('canvasRecovery.mountAttempt'));
  ok('w layout listens for the creation refusal event', layout.includes('webglcontextcreationerror'));
  ok('w scene boundary keeps its pinned bare form', layout.includes('<AppErrorBoundary label="scene">'));
  const lib = fs.readFileSync(join(CWD, 'lib/gpgpuCanvasRecovery.ts'), 'utf8');
  ok('w lib exports the singleton note', lib.includes('export function noteCanvasRecoveryContextCreationFailed'));
}

console.log(`pass ${pass} fail ${fail}`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
