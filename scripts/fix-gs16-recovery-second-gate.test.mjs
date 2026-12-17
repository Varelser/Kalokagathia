// FIX-GS16-RECOVERY-C11-SECOND-GATE dedicated test:
// the second gate behind the #302 post-continuation
// deferral, and the stability watch's answer to it
// (lib/gpgpuCanvasRecovery.ts).
//
// The identification (confirmation frame + A/B
// discrimination, 2026-12-16): after an adopted
// continuation's episode closes as recovered (C11,
// phase idle), the deferral that remains is a single
// frame tick blocked inside its own execution — in
// f02 the tick that entered at doc t=7127 completed
// at doc t~64578, and the watch's stall declaration
// (episode 2) followed the completion by 35 ms. The
// declaration was not the release; both were released
// by the block ending. The watch's window timer had
// been due since ~8.5 s and could not run during the
// block: the layer's answer to a block-caused silence
// depended on overdue timers happening to run, in a
// workable order, once the thread freed.
//
// The defect this fix closes: the watch evaluates its
// evidence only through its timers. A counted frame
// that ends a full observation window of silence is
// the evidence landing — and after a long block the
// frame's completion (a rendering task) can run
// before the overdue timers, re-arming the window,
// after which the overdue cap stands the watch down
// unseen. The sparse-completion pattern (R2) then
// leaves a chronically stalling continuation with no
// guard at all. The fix evaluates the same stall
// condition on the evidence itself: at the counted
// frame that ends a full window of silence, and at
// the cap when such a silence is already in evidence.
// The window, count and cap values are unchanged,
// and every behaviour #336 pinned is preserved (its
// dedicated test runs unmodified against this form).
//
// This test drives the real lib (bundled with
// esbuild) under fake timers, extended with a
// block() primitive: the clock advances without any
// timer running (a parked main thread), and release()
// then runs the overdue timers in due order. On the
// unpatched machine (the #336 landed form) cases G
// and J fail: the declaration never comes. On the
// patched machine every case passes.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'gs16-second-gate-entry.ts');
fs.writeFileSync(entry, `
export {
  createCanvasRecoveryMachine,
  CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
  CANVAS_RECOVERY_CONTINUATION_WATCH_FRAMES,
  CANVAS_RECOVERY_CONTINUATION_WATCH_CAP_MS,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
`);
const out = join(tmpdir(), 'gs16-second-gate-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// --- fake clock / timers: advance() runs due timers
// in due order; block() advances the clock with no
// timer running (a parked main thread); release()
// runs the overdue timers in due order. ---
function makeTimers() {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map();
  const runDue = (target) => {
    for (;;) {
      let best = null;
      for (const [id, t] of timers) {
        if (t.at <= target && (best === null || t.at < best.t.at)) best = { id, t };
      }
      if (best === null) break;
      timers.delete(best.id);
      // An overdue timer released after a block observes
      // the current time, not its due time — and a timer
      // it arms is due from that current time.
      nowMs = Math.max(nowMs, best.t.at);
      best.t.fn();
    }
  };
  return {
    now: () => nowMs,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: nowMs + ms }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    advance: (ms) => { const target = nowMs + ms; runDue(target); nowMs = target; },
    block: (ms) => { nowMs += ms; },
    release: () => { runDue(nowMs); },
  };
}

const WINDOW = M.CANVAS_RECOVERY_OBSERVATION_WINDOW_MS;
const WATCH_FRAMES = M.CANVAS_RECOVERY_CONTINUATION_WATCH_FRAMES;
const WATCH_CAP = M.CANVAS_RECOVERY_CONTINUATION_WATCH_CAP_MS;

ok('the watch constants are unchanged', WINDOW === 6000 && WATCH_FRAMES === 90 && WATCH_CAP === 60000);

// Drive a machine's current generation through C08 and
// C10 / C11 to the recovered close (phase idle).
function driveToRecovered(m, gen) {
  m.noteSeed(gen);
  m.noteLiveHooks(gen);
  m.noteApplier(gen);
  m.noteFrame(gen, { simTimeSec: 10, totalSubsteps: 100 });
  m.noteFrame(gen, { simTimeSec: 10.5, totalSubsteps: 130 });
}

// --- G: the R2 / f02 straddle — a counted frame ends
//        a long block before the overdue timers run;
//        the cap then stands the unpatched watch down
//        unseen, and a second block is never answered.
{
  const t = makeTimers();
  const remounts = [];
  let recovered = 0;
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    onRemountRequest: (g) => remounts.push(g),
    onRecovered: () => { recovered++; },
  });
  const writes0 = [];
  m.registerSimTimePort(0, { read: () => 42.5, write: (v) => writes0.push(v) });
  ok('G adoption accepted', m.adoptReloadContinuation(7.25) === true);
  driveToRecovered(m, 0);
  const s0 = m.getSnapshot();
  ok('G the continuation closed as recovered', s0.phase === 'idle' && s0.generation === 0 && recovered === 1);
  t.advance(100);
  m.noteFrame(0); // one healthy counted frame
  t.block(100000); // the next tick is parked inside its own execution
  m.noteFrame(0); // the tick completes: the frame task runs before the overdue timers
  const s1 = m.getSnapshot();
  ok('G the completing frame itself declares the stall', s1.episode === s0.episode + 1 && s1.generation === 1 && s1.phase === 'rebuilding-c08');
  ok('G the remount was requested for the new generation', remounts.length === 1 && remounts[0] === 1);
  const writes1 = [];
  m.registerSimTimePort(1, { read: () => 43, write: (v) => writes1.push(v) });
  ok('G the frozen value read at the stall is written into the new generation', writes1.length === 1 && writes1[0] === 42.5);
  // The recovery the declaration started completes
  // through the normal path.
  driveToRecovered(m, 1);
  ok('G the declared rebuild itself recovers', m.getSnapshot().phase === 'idle' && recovered === 2);
  t.release();
  t.advance(WATCH_CAP * 2);
  ok('G no second declaration follows from the overdue timers', m.getSnapshot().generation === 1 && remounts.length === 1);
  t.advance(WINDOW * 5);
  ok('G the spent watch does not fire again', m.getSnapshot().generation === 1 && remounts.length === 1);
  m.dispose();
}

// --- J: the cap reaches the evaluation first — sparse
//        frames, then a block; at the release the
//        cap (due earlier) runs before the window.
{
  const t = makeTimers();
  const remounts = [];
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    onRemountRequest: (g) => remounts.push(g),
  });
  m.adoptReloadContinuation(null);
  driveToRecovered(m, 0);
  for (let i = 0; i < 11; i++) {
    t.advance(5000);
    m.noteFrame(0);
  }
  ok('J sparse frames alone trigger nothing', m.getSnapshot().generation === 0 && remounts.length === 0);
  t.block(30000); // a block outlasts both timers' due times
  t.release(); // the cap is due before the re-armed window and runs first
  const s = m.getSnapshot();
  ok('J the cap declares on the silence already in evidence', s.generation === 1 && s.phase === 'rebuilding-c08' && remounts.length === 1);
  m.dispose();
}

// --- I: f02 consistency — a block with no completion
//        at all; at the release the window's expiry
//        declares, as it did in the frame.
{
  const t = makeTimers();
  const remounts = [];
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    onRemountRequest: (g) => remounts.push(g),
  });
  m.adoptReloadContinuation(null);
  driveToRecovered(m, 0);
  t.advance(100);
  m.noteFrame(0);
  t.block(70000);
  t.release();
  const s = m.getSnapshot();
  ok('I the window expiry still declares after a completion-less block', s.generation === 1 && s.phase === 'rebuilding-c08' && remounts.length === 1);
  m.dispose();
}

// --- L: the plain window path (#336 case A shape) ---
{
  const t = makeTimers();
  const remounts = [];
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    onRemountRequest: (g) => remounts.push(g),
  });
  const writes0 = [];
  m.registerSimTimePort(0, { read: () => 42.5, write: (v) => writes0.push(v) });
  m.adoptReloadContinuation(7.25);
  driveToRecovered(m, 0);
  const s0 = m.getSnapshot();
  t.advance(WINDOW - 1);
  ok('L no rebuild before the window expires', m.getSnapshot().generation === 0 && remounts.length === 0);
  t.advance(2);
  const s = m.getSnapshot();
  ok('L the stall opens a new episode at the window expiry', s.episode === s0.episode + 1 && s.generation === 1 && s.phase === 'rebuilding-c08' && remounts.length === 1);
  m.dispose();
}

// --- H: a hidden page at the gap-ending completion —
//        the watch stands down, no rebuild.
{
  const t = makeTimers();
  const remounts = [];
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    isVisible: () => false,
    onRemountRequest: (g) => remounts.push(g),
  });
  m.adoptReloadContinuation(null);
  driveToRecovered(m, 0);
  t.block(30000);
  m.noteFrame(0); // a frame lands after the hidden stretch
  t.release();
  t.advance(WINDOW * 20);
  const s = m.getSnapshot();
  ok('H a hidden page is not declared stalled', s.generation === 0 && s.phase === 'idle' && remounts.length === 0);
  m.dispose();
}

// --- K: ordinary starts and resumes are untouched ---
{
  const t = makeTimers();
  const remounts = [];
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    onRemountRequest: (g) => remounts.push(g),
  });
  m.contextLost(0);
  ok('K first-stage restore closes the episode', m.contextRestored(0) === 'current' && m.getSnapshot().phase === 'idle');
  t.advance(WINDOW * 20);
  ok('K silence after a first-stage restore rebuilds nothing', m.getSnapshot().generation === 0 && remounts.length === 0);
  m.dispose();
}
{
  const t = makeTimers();
  const remounts = [];
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    onRemountRequest: (g) => remounts.push(g),
  });
  m.adoptReloadContinuation(null);
  driveToRecovered(m, 0);
  for (let i = 0; i < WATCH_FRAMES; i++) {
    t.advance(100);
    m.noteFrame(0);
  }
  t.advance(WINDOW * 20);
  const s = m.getSnapshot();
  ok('K a living continuation is never rebuilt by the watch', s.generation === 0 && s.phase === 'idle' && remounts.length === 0);
  m.dispose();
}

console.log(`fix-gs16-recovery-second-gate: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
