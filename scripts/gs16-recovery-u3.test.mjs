// FIX-GS16-RECOVERY-U3-OFFPAGE dedicated test: the
// third stage of the GS-16 recovery ladder — the
// page-outside evacuation (U3a) and the reload /
// manual-restart handover (U3b).
//
// The defect: when the second stage's rebuild was
// determined failed (addendum 5 No.2), the product
// could only show "please reload the page" — nothing
// reloaded, nothing carried the episode across a
// reload, and a reload discarded whatever the
// autosave still held in flight. The fixation
// (addendum 5 No.8 / No.9 / No.11, addendum 6 holes
// A / B / C / E): the edit contents evacuate on every
// change through the existing project store; the
// third stage adds a small page-outside record
// (sessionStorage) carrying the reload counter
// (incremented before the reload, cleared on a
// completed recovery), the frozen sim time and the
// viewpoint's standing snapshot (debounced writes,
// hole C); on a determined failure it flushes the
// edits synchronously and reloads — once per episode.
// The post-reload page adopts the continuation in the
// recovery machine (the fresh mount is the episode's
// second stage-2 attempt, hole A), receives the
// frozen value through the new generation's own port
// and the viewpoint through the scene's viewpoint
// port; a second failure hands the episode to the
// user's manual restart and nothing reloads
// automatically again. If the record cannot be held
// verifiably, the layer never reloads on its own (an
// unverifiable counter could loop forever).
//
// This test drives the real libs (bundled with
// esbuild) under fake timers / fake storage.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'gs16-u3-entry.ts');
fs.writeFileSync(entry, `
export {
  createCanvasRecoveryMachine,
  CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
export {
  createRecoveryStage3Controller,
  RECOVERY_STAGE3_STORAGE_KEY,
  RECOVERY_STAGE3_RECORD_VERSION,
  RECOVERY_STAGE3_VIEWPOINT_DEBOUNCE_MS,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuRecoveryStage3.ts'))};
`);
const out = join(tmpdir(), 'gs16-u3-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// --- fake clock / timers (same harness shape as U1 / U2c) ---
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

function makeStorage() {
  const s = { value: null, broken: false };
  return {
    s,
    read: () => s.value,
    write: (v) => { if (s.broken) throw new Error('storage unavailable'); s.value = v; },
    remove: () => { s.value = null; },
    record: () => (s.value === null ? null : JSON.parse(s.value)),
  };
}

function makeMachine(t, deadlineMs) {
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

function makeController(t, machine, storage) {
  const h = { t, reloads: 0 };
  h.controller = M.createRecoveryStage3Controller({
    storage,
    reload: () => { h.reloads += 1; },
    machine: {
      getSnapshot: () => machine.getSnapshot(),
      subscribe: (fn) => machine.subscribe(fn),
      adoptReloadContinuation: (v) => machine.adoptReloadContinuation(v),
    },
    now: t.now,
    setTimer: t.setTimer,
    clearTimer: t.clearTimer,
  });
  return h;
}

const W = M.CANVAS_RECOVERY_OBSERVATION_WINDOW_MS;
const VP = (x) => ({ position: [x, x + 1, x + 2], target: [0, 0, 0], fov: 50, zoom: 1 });

// --- pre-registered constants ---
ok('storage key', M.RECOVERY_STAGE3_STORAGE_KEY === 'monosphere-gs16-recovery-stage3-v1');
ok('record version', M.RECOVERY_STAGE3_RECORD_VERSION === 1);
ok('viewpoint debounce window', M.RECOVERY_STAGE3_VIEWPOINT_DEBOUNCE_MS === 1000);

// --- machine: adoption (unit) ---
{
  const t = makeTimers();
  const h = makeMachine(t);
  ok('adopt from idle fires', h.machine.adoptReloadContinuation(12.25) === true);
  const snap = h.machine.getSnapshot();
  ok('adopt enters the C08 wait', snap.phase === 'rebuilding-c08');
  ok('adopt opens an episode', snap.episode === 1);
  ok('adopt holds the frozen value', snap.frozenSimTimeSec === 12.25);
}
{
  const t = makeTimers();
  const h = makeMachine(t);
  h.machine.contextLost(0);
  ok('adopt refused while an episode is open', h.machine.adoptReloadContinuation(1) === false);
  ok('refused adopt leaves the phase alone', h.machine.getSnapshot().phase === 'lost');
}
{
  // Write-back at the port registration after adoption.
  const t = makeTimers();
  const h = makeMachine(t);
  h.machine.adoptReloadContinuation(7.5);
  const writes = [];
  h.machine.registerSimTimePort(0, { read: () => 0, write: (v) => { writes.push(v); } });
  ok('frozen written back at registration', writes.length === 1 && writes[0] === 7.5);
}
{
  // Write-back at adoption when the port registered first.
  const t = makeTimers();
  const h = makeMachine(t);
  const writes = [];
  h.machine.registerSimTimePort(0, { read: () => 0, write: (v) => { writes.push(v); } });
  h.machine.adoptReloadContinuation(3.25);
  ok('frozen written back at adoption', writes.length === 1 && writes[0] === 3.25);
}
{
  // The continuation recovers through the ordinary notes.
  const t = makeTimers();
  const h = makeMachine(t);
  h.machine.adoptReloadContinuation(9);
  h.machine.noteSeed(0); h.machine.noteLiveHooks(0); h.machine.noteApplier(0);
  h.machine.noteFrame(0, { simTimeSec: 9, totalSubsteps: 10 });
  h.machine.noteFrame(0, { simTimeSec: 9.4, totalSubsteps: 14 });
  ok('continuation completes the recovery', h.recovered.length === 1 && h.machine.getSnapshot().phase === 'idle');
  ok('frozen released after recovery', h.machine.getSnapshot().frozenSimTimeSec === null);
}
{
  const t = makeTimers();
  const h = makeMachine(t);
  h.machine.adoptReloadContinuation(null);
  t.advance(W);
  ok('continuation C08 timeout is a failure', h.failures.length === 1 && h.failures[0].kind === 'c08-timeout');
}
{
  const t = makeTimers();
  const h = makeMachine(t);
  h.machine.adoptReloadContinuation(null);
  h.machine.contextLost(0);
  ok('continuation re-loss is failure form (d)', h.failures.length === 1 && h.failures[0].kind === 'relost');
}

// --- controller: standing viewpoint (U3a) ---
{
  const t = makeTimers();
  const mh = makeMachine(t);
  const storage = makeStorage();
  const ch = makeController(t, mh.machine, storage);
  let current = VP(1);
  ch.controller.registerViewpointPort({ read: () => current, apply: () => true });
  ch.controller.noteViewpoint();
  current = VP(2);
  ch.controller.noteViewpoint();
  current = VP(3);
  ch.controller.noteViewpoint();
  t.advance(M.RECOVERY_STAGE3_VIEWPOINT_DEBOUNCE_MS - 1);
  ok('debounce holds the write back', storage.s.value === null);
  t.advance(1);
  const rec = storage.record();
  ok('debounced persist writes the latest viewpoint', rec !== null && rec.viewpoint.position[0] === 3);
  ok('standing record is not a handover', rec.failureKind === null && rec.reloadsUsed === 0);
  current = VP(4);
  ch.controller.flushViewpoint();
  ok('flush persists immediately', storage.record().viewpoint.position[0] === 4);
  // Notes stop while an episode is open: the remounted
  // generation's fresh camera must not overwrite the
  // loss-time viewpoint.
  mh.machine.contextLost(0);
  current = VP(99);
  ch.controller.noteViewpoint();
  ch.controller.flushViewpoint();
  t.advance(5000);
  ok('notes are ignored during an episode', storage.record().viewpoint.position[0] === 4);
  ch.controller.dispose();
}

// --- controller: failure → flush → reload (U3b, page 1) ---
{
  const t = makeTimers();
  const mh = makeMachine(t);
  const storage = makeStorage();
  const ch = makeController(t, mh.machine, storage);
  const lossVp = VP(10);
  ch.controller.registerViewpointPort({ read: () => lossVp, apply: () => true });
  ch.controller.noteViewpoint();
  t.advance(M.RECOVERY_STAGE3_VIEWPOINT_DEBOUNCE_MS);
  let flushes = 0;
  ch.controller.registerFlushPort(() => { flushes += 1; });
  mh.machine.registerSimTimePort(0, { read: () => 42.5, write: () => {} });
  mh.machine.contextLost(0);
  ok('manual rebuild fires', mh.machine.requestRebuild() === true);
  t.advance(W); // C08 never lands → failure determined
  ok('failure determined once', mh.failures.length === 1 && mh.failures[0].kind === 'c08-timeout');
  ok('edits flushed before the reload', flushes === 1);
  ok('automatic reload fired once', ch.reloads === 1);
  const rec = storage.record();
  ok('record carries the spent counter', rec.reloadsUsed === 1);
  ok('record carries the frozen value (hole B)', rec.frozenSimTimeSec === 42.5);
  ok('record carries the failure kind', rec.failureKind === 'c08-timeout');
  ok('record carries the loss-time viewpoint', rec.viewpoint.position[0] === 10);
  ch.controller.dispose();
}

// --- controller: the deadline path also reaches the reload ---
{
  const t = makeTimers();
  const mh = makeMachine(t, 30000);
  const storage = makeStorage();
  const ch = makeController(t, mh.machine, storage);
  mh.machine.contextLost(0);
  t.advance(30000); // deadline → second stage starts
  ok('deadline started the second stage', mh.remounts.length === 1);
  t.advance(W);
  ok('deadline-path failure reloads', ch.reloads === 1);
  ch.controller.dispose();
}

// --- controller: page 2 continuation and recovery ---
{
  const storage = makeStorage();
  storage.write(JSON.stringify({
    version: M.RECOVERY_STAGE3_RECORD_VERSION,
    reloadsUsed: 1, frozenSimTimeSec: 42.5, viewpoint: VP(10),
    failureKind: 'c08-timeout', episode: 1, savedAtMs: 0,
  }));
  const t = makeTimers();
  const mh = makeMachine(t);
  const ch = makeController(t, mh.machine, storage);
  ok('page 2 adopts the continuation', mh.machine.getSnapshot().phase === 'rebuilding-c08');
  ok('page 2 mode is continuation', ch.controller.getSnapshot().mode === 'continuation');
  const writes = [];
  mh.machine.registerSimTimePort(0, { read: () => 0, write: (v) => { writes.push(v); } });
  ok('page 2 frozen value written back', writes.length === 1 && writes[0] === 42.5);
  const applied = [];
  ch.controller.registerViewpointPort({
    read: () => VP(0),
    apply: (v) => { applied.push(v); return true; },
  });
  ok('handover viewpoint applied at registration', applied.length === 1 && applied[0].position[0] === 10);
  mh.machine.noteSeed(0); mh.machine.noteLiveHooks(0); mh.machine.noteApplier(0);
  mh.machine.noteFrame(0, { simTimeSec: 42.5, totalSubsteps: 3 });
  mh.machine.noteFrame(0, { simTimeSec: 43, totalSubsteps: 6 });
  ok('page 2 recovery completes', mh.machine.getSnapshot().phase === 'idle');
  ok('record cleared on recovery (No.11)', storage.s.value === null);
  ok('mode returns to idle', ch.controller.getSnapshot().mode === 'idle');
  ch.controller.dispose();
}

// --- controller: page 2 failure → manual handover, no second reload ---
{
  const storage = makeStorage();
  storage.write(JSON.stringify({
    version: M.RECOVERY_STAGE3_RECORD_VERSION,
    reloadsUsed: 1, frozenSimTimeSec: 7, viewpoint: null,
    failureKind: 'frames-timeout', episode: 1, savedAtMs: 0,
  }));
  const t = makeTimers();
  const mh = makeMachine(t);
  const ch = makeController(t, mh.machine, storage);
  t.advance(W); // the continuation's mount never reaches C08
  ok('page 2 failure determined', mh.failures.length === 1);
  ok('no second automatic reload', ch.reloads === 0);
  ok('mode is manual', ch.controller.getSnapshot().mode === 'manual');
  ok('manual snapshot carries the failure', ch.controller.getSnapshot().failure?.kind === 'c08-timeout');
  ch.controller.requestManualReload();
  ok('manual reload is the user action', ch.reloads === 1);
  ch.controller.dispose();
}

// --- controller: viewpoint apply retries until it lands ---
{
  const storage = makeStorage();
  storage.write(JSON.stringify({
    version: M.RECOVERY_STAGE3_RECORD_VERSION,
    reloadsUsed: 1, frozenSimTimeSec: null, viewpoint: VP(20),
    failureKind: 'rebuild-error', episode: 1, savedAtMs: 0,
  }));
  const t = makeTimers();
  const mh = makeMachine(t);
  const ch = makeController(t, mh.machine, storage);
  let attempts = 0;
  ch.controller.registerViewpointPort({
    read: () => null,
    apply: () => { attempts += 1; return attempts >= 2; },
  });
  ok('apply attempted at registration', attempts === 1);
  mh.machine.noteSeed(0); mh.machine.noteLiveHooks(0); mh.machine.noteApplier(0);
  ok('apply retried at C08 and landed', attempts === 2);
  mh.machine.noteFrame(0, { simTimeSec: 0, totalSubsteps: 1 });
  mh.machine.noteFrame(0, { simTimeSec: 1, totalSubsteps: 2 });
  ok('no further apply after it landed', attempts === 2);
  ch.controller.dispose();
}

// --- controller: unverifiable storage never reloads ---
{
  const t = makeTimers();
  const mh = makeMachine(t);
  const storage = makeStorage();
  const ch = makeController(t, mh.machine, storage);
  storage.s.broken = true; // writes throw: the counter cannot be held
  mh.machine.contextLost(0);
  mh.machine.requestRebuild();
  t.advance(W);
  ok('broken storage: no automatic reload', ch.reloads === 0);
  ok('broken storage: manual handover', ch.controller.getSnapshot().mode === 'manual');
  ch.controller.dispose();
}
{
  const t = makeTimers();
  const mh = makeMachine(t);
  const ch = makeController(t, mh.machine, null);
  mh.machine.contextLost(0);
  mh.machine.requestRebuild();
  t.advance(W);
  ok('no storage: no automatic reload', ch.reloads === 0);
  ok('no storage: manual handover', ch.controller.getSnapshot().mode === 'manual');
  ch.controller.dispose();
}

// --- controller: startup record hygiene ---
{
  const storage = makeStorage();
  storage.s.value = '{"version":1,"reloadsUsed":1,'; // corrupt JSON
  const t = makeTimers();
  const mh = makeMachine(t);
  const ch = makeController(t, mh.machine, storage);
  ok('corrupt record: no adoption', mh.machine.getSnapshot().phase === 'idle');
  ok('corrupt record: removed', storage.s.value === null);
  ok('corrupt record: mode idle', ch.controller.getSnapshot().mode === 'idle');
  ch.controller.dispose();
}
{
  const storage = makeStorage();
  storage.write(JSON.stringify({
    version: 99, reloadsUsed: 1, frozenSimTimeSec: 1, viewpoint: null,
    failureKind: 'c08-timeout', episode: 1, savedAtMs: 0,
  }));
  const t = makeTimers();
  const mh = makeMachine(t);
  const ch = makeController(t, mh.machine, storage);
  ok('version mismatch: no adoption', mh.machine.getSnapshot().phase === 'idle');
  ok('version mismatch: removed', storage.s.value === null);
  ch.controller.dispose();
}
{
  // A standing record (no failure) is not a handover,
  // and its viewpoint survives into the next failure.
  const storage = makeStorage();
  storage.write(JSON.stringify({
    version: M.RECOVERY_STAGE3_RECORD_VERSION,
    reloadsUsed: 0, frozenSimTimeSec: null, viewpoint: VP(30),
    failureKind: null, episode: 0, savedAtMs: 0,
  }));
  const t = makeTimers();
  const mh = makeMachine(t);
  const ch = makeController(t, mh.machine, storage);
  ok('standing record: no adoption', mh.machine.getSnapshot().phase === 'idle');
  mh.machine.contextLost(0);
  mh.machine.requestRebuild();
  t.advance(W);
  ok('standing viewpoint carried into the handover', storage.record().viewpoint.position[0] === 30);
  ok('standing-page failure reloads', ch.reloads === 1);
  ch.controller.dispose();
}
{
  // A first-stage restore closes the episode and clears
  // the standing record with the counter.
  const storage = makeStorage();
  const t = makeTimers();
  const mh = makeMachine(t);
  const ch = makeController(t, mh.machine, storage);
  ch.controller.registerViewpointPort({ read: () => VP(5), apply: () => true });
  ch.controller.flushViewpoint();
  ok('standing record written', storage.s.value !== null);
  mh.machine.contextLost(0);
  mh.machine.contextRestored(0);
  ok('record cleared when the first stage restores', storage.s.value === null);
  ch.controller.dispose();
}

// --- wiring pins ---
{
  const layout = fs.readFileSync(join(CWD, 'components/AppRootLayout.tsx'), 'utf8');
  ok('layout wires the stage-3 hook', layout.includes('useRecoveryStage3'));
  ok('layout wires the manual reload action', layout.includes('requestRecoveryManualReload'));
  ok('layout uses the manual reload string', layout.includes('app.webglManualReloadAction'));
  const scene = fs.readFileSync(join(CWD, 'components/AppScene.tsx'), 'utf8');
  ok('scene registers the viewpoint port', scene.includes('registerRecoveryViewpointPort'));
  ok('scene notes viewpoint changes', scene.includes('noteRecoveryViewpoint'));
  ok('scene flushes the viewpoint at interaction end', scene.includes('flushRecoveryViewpoint'));
  const transfer = fs.readFileSync(join(CWD, 'lib/useProjectTransfer.ts'), 'utf8');
  ok('autosave registers the flush port', transfer.includes('registerRecoveryFlushPort'));
  ok('autosave registers through the import-free slot', transfer.includes("from './gpgpuRecoveryFlushPort'"));
  const stage3 = fs.readFileSync(join(CWD, 'lib/gpgpuRecoveryStage3.ts'), 'utf8');
  ok('stage-3 layer bridges the flush slot', stage3.includes('subscribeRecoveryFlushPort'));
  const strings = fs.readFileSync(join(CWD, 'lib/uiStrings.ts'), 'utf8');
  ok('manual reload string exists', strings.includes("'app.webglManualReloadAction'"));
  const recovery = fs.readFileSync(join(CWD, 'lib/gpgpuCanvasRecovery.ts'), 'utf8');
  ok('machine exposes the adoption', recovery.includes('adoptReloadContinuation'));
}

console.log(`gs16-recovery-u3: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
