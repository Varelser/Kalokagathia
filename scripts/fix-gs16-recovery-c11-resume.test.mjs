// FIX-GS16-RECOVERY-C11-RESUME dedicated test: the
// post-continuation stability watch in the canvas
// recovery layer (lib/gpgpuCanvasRecovery.ts).
//
// The defect (frame determination for #302 / #336):
// on a page that adopted a reload continuation, the
// episode closes as recovered (phase returns to idle
// at C11) and afterwards frame completion is deferred
// for a long stretch — the scene's root and subtrees
// stay alive, pre-sim returns normally, yet completed
// frames stop arriving and no product-side exit
// exists: the observation window only ever ran while
// the phase was rebuilding, so once the phase stood
// at idle nothing watched frame completion at all.
//
// The fix: when an adopted continuation's episode
// closes as recovered, the machine arms a stability
// watch for a bounded start-up span. Every completed
// frame re-arms the observation window; the frame
// that reaches the watch's count ends the watch as
// satisfied, and the cap ends it regardless. A window
// that expires with no completed frame — the page
// visible, the phase standing at idle — declares the
// recovery stalled: the frozen sim time is read
// through the registered port exactly as at a loss
// detection, a new episode opens, and the second
// stage starts at once for a fresh generation. A
// hidden page stands the watch down instead (its
// frames are stopped by the browser's own rule). The
// watch is spent once it fires, is satisfied, or is
// capped, and never arms on a page that did not adopt
// a continuation.
//
// This test drives the real lib (bundled with
// esbuild) under fake timers. On the unpatched
// machine the stall cases fail: no watch exists, so
// the silence after the recovery close changes
// nothing.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'gs16-c11-resume-entry.ts');
fs.writeFileSync(entry, `
export {
  createCanvasRecoveryMachine,
  CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
  CANVAS_RECOVERY_CONTINUATION_WATCH_FRAMES,
  CANVAS_RECOVERY_CONTINUATION_WATCH_CAP_MS,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
`);
const out = join(tmpdir(), 'gs16-c11-resume-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// --- fake clock / timers (same harness shape as U1 / U2c / U3) ---
function makeTimers() {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map();
  return {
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
  };
}

const WINDOW = M.CANVAS_RECOVERY_OBSERVATION_WINDOW_MS;
const WATCH_FRAMES = M.CANVAS_RECOVERY_CONTINUATION_WATCH_FRAMES;
const WATCH_CAP = M.CANVAS_RECOVERY_CONTINUATION_WATCH_CAP_MS;

ok('the watch constants are the fixed values', WINDOW === 6000 && WATCH_FRAMES === 90 && WATCH_CAP === 60000);

// Drive a machine's current generation through C08 and
// C10 / C11 to the recovered close (phase idle).
function driveToRecovered(m, gen) {
  m.noteSeed(gen);
  m.noteLiveHooks(gen);
  m.noteApplier(gen);
  m.noteFrame(gen, { simTimeSec: 10, totalSubsteps: 100 });
  m.noteFrame(gen, { simTimeSec: 10.5, totalSubsteps: 130 });
}

// --- A: an adopted continuation stalls after its
//        recovery close -> the watch fires ----------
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
  ok('A adoption accepted', m.adoptReloadContinuation(7.25) === true);
  ok('A the adopted frozen value is written back at registration', writes0.length === 1 && writes0[0] === 7.25);
  driveToRecovered(m, 0);
  const s0 = m.getSnapshot();
  ok('A the continuation closed as recovered', s0.phase === 'idle' && s0.generation === 0 && recovered === 1);
  t.advance(WINDOW - 1);
  ok('A no rebuild before the window expires', m.getSnapshot().generation === 0 && remounts.length === 0);
  t.advance(2);
  const s1 = m.getSnapshot();
  ok('A the stall opens a new episode', s1.episode === s0.episode + 1);
  ok('A the second stage starts for a fresh generation', s1.phase === 'rebuilding-c08' && s1.generation === 1);
  ok('A the remount was requested for the new generation', remounts.length === 1 && remounts[0] === 1);
  const writes1 = [];
  m.registerSimTimePort(1, { read: () => 43, write: (v) => writes1.push(v) });
  ok('A the frozen value read at the stall is written into the new generation', writes1.length === 1 && writes1[0] === 42.5);

  // F: the watch is spent — the rebuild's own close is
  //    not watched again.
  driveToRecovered(m, 1);
  ok('F the watch rebuild itself recovers', m.getSnapshot().phase === 'idle' && recovered === 2);
  t.advance(WINDOW * 5);
  ok('F no second watch rebuild after a long silence', m.getSnapshot().generation === 1 && remounts.length === 1);
  m.dispose();
}

// --- B: frames keep completing -> the watch is
//        satisfied and stands down ------------------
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
  ok('B a living continuation is never rebuilt by the watch', s.generation === 0 && s.phase === 'idle' && remounts.length === 0);
  m.dispose();
}

// --- C: no adoption -> no watch, however long the
//        silence (both closure forms) ---------------
{
  const t = makeTimers();
  const remounts = [];
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    onRemountRequest: (g) => remounts.push(g),
  });
  m.contextLost(0);
  ok('C first-stage restore closes the episode', m.contextRestored(0) === 'current' && m.getSnapshot().phase === 'idle');
  t.advance(WINDOW * 20);
  ok('C silence after a first-stage restore rebuilds nothing', m.getSnapshot().generation === 0 && remounts.length === 0);
  m.dispose();
}
{
  const t = makeTimers();
  const remounts = [];
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    onRemountRequest: (g) => remounts.push(g),
  });
  m.contextLost(0);
  ok('C manual rebuild starts', m.requestRebuild() === true);
  driveToRecovered(m, 1);
  t.advance(WINDOW * 20);
  const s = m.getSnapshot();
  ok('C silence after an ordinary rebuild close rebuilds nothing', s.generation === 1 && s.phase === 'idle' && remounts.length === 1);
  m.dispose();
}

// --- D: a hidden page at the expiry -> the watch
//        stands down, no rebuild --------------------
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
  t.advance(WINDOW * 20);
  const s = m.getSnapshot();
  ok('D a hidden page is not declared stalled', s.generation === 0 && s.phase === 'idle' && remounts.length === 0);
  m.dispose();
}

// --- E: the cap ends the watch even when sparse
//        frames keep re-arming the window -----------
{
  const t = makeTimers();
  const remounts = [];
  const m = M.createCanvasRecoveryMachine({
    setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now,
    onRemountRequest: (g) => remounts.push(g),
  });
  m.adoptReloadContinuation(null);
  driveToRecovered(m, 0);
  // One frame every 5 s: the window never expires, but
  // the count stays far below the watch's span.
  for (let i = 0; i < 11; i++) {
    t.advance(5000);
    m.noteFrame(0);
  }
  ok('E sparse frames alone trigger nothing', m.getSnapshot().generation === 0 && remounts.length === 0);
  // Past the cap the watch has stood down: a long
  // silence afterwards is no longer its business.
  t.advance(10000);
  t.advance(WINDOW * 5);
  const s = m.getSnapshot();
  ok('E after the cap, silence rebuilds nothing', s.generation === 0 && s.phase === 'idle' && remounts.length === 0);
  m.dispose();
}

console.log(`fix-gs16-recovery-c11-resume: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
