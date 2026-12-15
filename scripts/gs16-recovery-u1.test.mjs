// FIX-GS16-RECOVERY-U1-DEADLINE dedicated test: the
// recovery deadline (30 s from the loss detection) and
// the automatic start of the second stage — behaviour +
// wiring pins.
//
// The defect: the first stage's restore ladder
// (lib/webglContextRecovery.ts, #216) ran its full 78.8 s
// tail with nothing cutting it off, and the second stage
// (lib/gpgpuCanvasRecovery.ts, #260) started only from
// the health banner's manual action — an unattended loss
// never recovered. The fixation (addendum 2 §1) makes
// the deadline authoritative: the ladder is cut off at
// 30 s (firing 0.3 / 1.3 / 3.8 / 8.8 / 18.8 s inside it),
// the recovery layer holds the deadline itself (armed at
// the detection, released by a first-stage restore), and
// at the deadline the second stage starts on the manual
// trigger's procedure — the scheduler's onGiveUp is never
// the transition's trigger. Addendum 5 No.2 keeps a
// deadline expiry distinct from a failure determination,
// and addendum 6 wires the automatic detection to the
// same frozen-value read U2c implemented. This test
// drives the real libs (bundled with esbuild) under a
// fake clock / fake timers.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'gs16-u1-entry.ts');
fs.writeFileSync(entry, `
export {
  createCanvasRecoveryMachine,
  CANVAS_RECOVERY_DEADLINE_MS,
  CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
export {
  createWebglRestoreScheduler,
  WEBGL_RESTORE_DEADLINE_MS,
  WEBGL_RESTORE_DELAYS_MS,
} from ${JSON.stringify(join(CWD, 'lib/webglContextRecovery.ts'))};
`);
const out = join(tmpdir(), 'gs16-u1-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// --- fake clock / timers (same harness shape as U2) ---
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
    at: () => nowMs,
  };
}

function makeMachine(deadlineMs) {
  const t = makeTimers();
  const h = { t, remounts: [], recovered: [], failures: [] };
  h.machine = M.createCanvasRecoveryMachine({
    onRemountRequest: (g) => { h.remounts.push(g); },
    onRecovered: (g) => { h.recovered.push(g); },
    onFailed: (f) => { h.failures.push(f); },
    now: t.now,
    setTimer: t.setTimer,
    clearTimer: t.clearTimer,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  return h;
}

function makeScheduler(deadlineMs) {
  const t = makeTimers();
  const h = { t, requests: [], giveUps: [] };
  h.scheduler = M.createWebglRestoreScheduler({
    requestRestore: () => { h.requests.push(t.at()); },
    onGiveUp: () => { h.giveUps.push(t.at()); },
    now: t.now,
    setTimer: t.setTimer,
    clearTimer: t.clearTimer,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  return h;
}

const D = M.CANVAS_RECOVERY_DEADLINE_MS;

// --- pre-registered constants ---
ok('the recovery deadline is the pre-registered 30000ms', D === 30000);
ok('the ladder deadline is the pre-registered 30000ms', M.WEBGL_RESTORE_DEADLINE_MS === 30000);
ok('the two deadlines are pinned equal (addendum 2 §1)', D === M.WEBGL_RESTORE_DEADLINE_MS);

// --- machine: without a deadline nothing fires automatically ---
{
  const h = makeMachine(undefined);
  h.machine.contextLost(0);
  h.t.advance(120000);
  const s = h.machine.getSnapshot();
  ok('no deadline configured: no automatic rebuild (the pre-U1 shape)', h.remounts.length === 0 && s.phase === 'lost');
  h.machine.dispose();
}

// --- machine: the deadline starts the second stage ---
{
  const h = makeMachine(D);
  h.machine.contextLost(0);
  h.t.advance(D - 1);
  ok('before the deadline the second stage has not started', h.remounts.length === 0 && h.machine.getSnapshot().phase === 'lost');
  h.t.advance(1);
  const s = h.machine.getSnapshot();
  ok('at the deadline the rebuild starts automatically', h.remounts.length === 1 && h.remounts[0] === 1 && s.phase === 'rebuilding-c08' && s.generation === 1);
  ok('a deadline expiry is not a failure determination (addendum 5 No.2)', s.failure === null && h.failures.length === 0);
  // The auto-started rebuild completes on the same
  // evidence as a manual one.
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  h.machine.noteFrame(1, { simTimeSec: 1, totalSubsteps: 3 });
  h.machine.noteFrame(1, { simTimeSec: 2, totalSubsteps: 5 });
  ok('the auto-started rebuild completes as recovered', h.machine.getSnapshot().phase === 'idle' && h.recovered.length === 1);
  h.machine.dispose();
}

// --- machine: a first-stage restore releases the deadline ---
{
  const h = makeMachine(D);
  h.machine.contextLost(0);
  h.t.advance(10000);
  ok('restored reports current', h.machine.contextRestored(0) === 'current');
  h.t.advance(D + 60000);
  ok('after a first-stage restore the deadline never fires', h.remounts.length === 0 && h.machine.getSnapshot().phase === 'idle');
  h.machine.dispose();
}

// --- machine: a manual trigger spends the deadline ---
{
  const h = makeMachine(D);
  h.machine.contextLost(0);
  h.t.advance(5000);
  ok('the manual trigger fires first', h.machine.requestRebuild() === true && h.remounts.length === 1);
  h.t.advance(D + 60000); // far past the deadline; C08 window (W) also passes
  const s = h.machine.getSnapshot();
  ok('the deadline does not fire a second rebuild', h.remounts.length === 1);
  ok('the only determination is the C08 window failure', s.failure !== null && s.failure.kind === 'c08-timeout' && h.failures.length === 1);
  h.machine.dispose();
}

// --- machine: the automatic path reads the same frozen value (addendum 6) ---
{
  const h = makeMachine(D);
  const cell = { value: 42.5, writes: [] };
  const port = { read: () => cell.value, write: (v) => { cell.writes.push(v); cell.value = v; } };
  h.machine.registerSimTimePort(0, port);
  h.machine.contextLost(0);
  ok('the frozen value is read at the automatic path\'s detection too', h.machine.getSnapshot().frozenSimTimeSec === 42.5);
  h.t.advance(D);
  ok('the deadline started the rebuild', h.remounts.length === 1);
  const rebuilt = { value: 0, writes: [] };
  const rebuiltPort = { read: () => rebuilt.value, write: (v) => { rebuilt.writes.push(v); rebuilt.value = v; } };
  h.machine.registerSimTimePort(1, rebuiltPort);
  ok('the rebuilt generation receives the frozen value on the automatic path', rebuilt.writes.length === 1 && rebuilt.writes[0] === 42.5);
  h.machine.dispose();
}

// --- machine: a late restored after the deadline is generation-guarded ---
{
  const h = makeMachine(D);
  h.machine.contextLost(0);
  h.t.advance(D); // rebuild started; generation is now 1
  ok('a delayed restored for the retired generation reports stale', h.machine.contextRestored(0) === 'stale');
  ok('the rebuild is undisturbed by the late restored', h.machine.getSnapshot().phase === 'rebuilding-c08');
  h.machine.dispose();
}

// --- scheduler: without a deadline the ladder runs its full course ---
{
  const h = makeScheduler(undefined);
  h.scheduler.contextLost();
  h.t.advance(120000);
  ok('no deadline: all ladder requests fire', h.requests.length === M.WEBGL_RESTORE_DELAYS_MS.length);
  ok('no deadline: give-up comes only after the last rung', h.giveUps.length === 1 && h.giveUps[0] === 78800);
  h.scheduler.dispose();
}

// --- scheduler: the deadline cuts the ladder off ---
{
  const h = makeScheduler(M.WEBGL_RESTORE_DEADLINE_MS);
  h.scheduler.contextLost();
  h.t.advance(29999);
  ok('inside the deadline the ladder fires 0.3/1.3/3.8/8.8/18.8 s',
    JSON.stringify(h.requests) === JSON.stringify([300, 1300, 3800, 8800, 18800]));
  ok('no give-up before the deadline', h.giveUps.length === 0);
  h.t.advance(1);
  ok('give-up lands exactly at the deadline', h.giveUps.length === 1 && h.giveUps[0] === 30000);
  h.t.advance(120000);
  ok('no request is ever scheduled past the deadline', h.requests.length === 5);
  h.scheduler.dispose();
}

// --- scheduler: a restore before the deadline stops everything ---
{
  const h = makeScheduler(M.WEBGL_RESTORE_DEADLINE_MS);
  h.scheduler.contextLost();
  h.t.advance(5000);
  h.scheduler.contextRestored();
  h.t.advance(120000);
  ok('restored before the deadline: no give-up, no further requests', h.giveUps.length === 0 && h.requests.length === 3);
  h.scheduler.dispose();
}

// --- wiring pins (source level) ---
{
  const runtime = fs.readFileSync(join(CWD, 'components/useGpgpuRuntime.ts'), 'utf8');
  const layer = fs.readFileSync(join(CWD, 'lib/gpgpuCanvasRecovery.ts'), 'utf8');
  ok('the runtime passes the deadline to the restore scheduler',
    runtime.includes('deadlineMs: WEBGL_RESTORE_DEADLINE_MS'));
  ok('the runtime still leaves onGiveUp unconnected (the transition is not delegated)',
    !/createWebglRestoreScheduler\(\{[^}]*onGiveUp/s.test(runtime));
  ok('the singleton layer is created with the deadline',
    layer.includes('deadlineMs: CANVAS_RECOVERY_DEADLINE_MS'));
}

console.log(`gs16-recovery-u1: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
