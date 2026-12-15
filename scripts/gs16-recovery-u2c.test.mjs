// FIX-GS16-RECOVERY-U2C-CONSISTENCY dedicated test: the
// frozen sim time handover (lib/gpgpuCanvasRecovery.ts)
// behaviour + wiring pins.
//
// The defect: on a Canvas-remount rebuild (U2, #260) the
// new generation's sim clock — the scene's timeRef, the
// clock's only owner (#257 U0a) — restarted at zero,
// because a mount always initialises the ref. The frozen
// value rule (fixation addendum 5 No.4 / addendum 6): the
// recovery layer reads the owner's value at the start of
// the episode through the owner's own port (never the
// checkpoint bridge's hook), holds it across the remount,
// and writes it back through the new generation's own
// port, so the rebuild resumes from the frozen value and
// no step from the loss interval enters the resumed
// clock. This test drives the real lib (bundled with
// esbuild) under a fake clock / fake timers and pins the
// read, the hold, the write-back, the discards, and the
// source wiring.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'gs16-u2c-entry.ts');
fs.writeFileSync(entry, `
export {
  createCanvasRecoveryMachine,
  CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
`);
const out = join(tmpdir(), 'gs16-u2c-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// --- fake clock / timers (same harness shape as U2) ---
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

// A fake owner clock: a mutable cell behind a port, the
// shape the scene registers (closures over its timeRef).
function makeOwner(initial) {
  const cell = { value: initial, writes: [] };
  cell.port = {
    read: () => cell.value,
    write: (v) => { cell.writes.push(v); cell.value = v; },
  };
  return cell;
}

const W = M.CANVAS_RECOVERY_OBSERVATION_WINDOW_MS;

// --- the frozen value is read at the episode's start ---
{
  const h = makeHarness();
  const owner = makeOwner(42.5);
  h.machine.registerSimTimePort(0, owner.port);
  h.machine.contextLost(0);
  const s = h.machine.getSnapshot();
  ok('the frozen value is read from the owner at the loss', s.frozenSimTimeSec === 42.5);
  ok('reading the frozen value writes nothing back', owner.writes.length === 0);
  h.machine.dispose();
}

// --- without a port the layer holds nothing (pre-U2c shape) ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  ok('no port registered: no frozen value is held', h.machine.getSnapshot().frozenSimTimeSec === null);
  h.machine.requestRebuild();
  const next = makeOwner(0);
  h.machine.registerSimTimePort(1, next.port);
  ok('no port registered: the rebuilt generation is written nothing', next.writes.length === 0);
  h.machine.dispose();
}

// --- a port of another generation is never read ---
{
  const h = makeHarness();
  const other = makeOwner(7.25);
  h.machine.registerSimTimePort(9, other.port);
  h.machine.contextLost(0);
  ok('a port tagged with another generation is not read at the loss', h.machine.getSnapshot().frozenSimTimeSec === null);
  h.machine.dispose();
}

// --- the write-back lands on the rebuilt generation only ---
{
  const h = makeHarness();
  const owner = makeOwner(42.5);
  h.machine.registerSimTimePort(0, owner.port);
  h.machine.contextLost(0);
  // Real time passes during the loss interval; the frozen
  // value must not absorb any of it.
  h.advance(20000);
  ok('the manual trigger fires the rebuild', h.machine.requestRebuild() === true && h.remounts.length === 1);
  // A stale registration (the retired generation's port
  // arriving late) receives nothing.
  const stale = makeOwner(0);
  h.machine.registerSimTimePort(0, stale.port);
  ok('a stale generation registration receives no write-back', stale.writes.length === 0);
  // The rebuilt generation's owner starts at zero (a fresh
  // mount) and receives exactly the frozen value.
  const rebuilt = makeOwner(0);
  h.machine.registerSimTimePort(1, rebuilt.port);
  ok('the rebuilt generation receives exactly the frozen value', rebuilt.writes.length === 1 && rebuilt.writes[0] === 42.5 && rebuilt.value === 42.5);
  // The same port instance registering again writes nothing more.
  h.machine.registerSimTimePort(1, rebuilt.port);
  ok('the same port instance is not written twice', rebuilt.writes.length === 1);
  // A fresh port instance for the same rebuilding
  // generation (its clock restarted with its mount)
  // receives the value again.
  const remounted = makeOwner(0);
  h.machine.registerSimTimePort(1, remounted.port);
  ok('a fresh port instance of the rebuilding generation receives the value', remounted.writes.length === 1 && remounted.writes[0] === 42.5);
  h.machine.dispose();
}

// --- unregistering stops the handover ---
{
  const h = makeHarness();
  const owner = makeOwner(11);
  const unregister = h.machine.registerSimTimePort(0, owner.port);
  unregister();
  h.machine.contextLost(0);
  ok('an unregistered port is not read at the loss', h.machine.getSnapshot().frozenSimTimeSec === null);
  h.machine.dispose();
}

// --- a first-stage recovery discards the frozen value ---
{
  const h = makeHarness();
  const owner = makeOwner(42.5);
  h.machine.registerSimTimePort(0, owner.port);
  h.machine.contextLost(0);
  ok('restored reports current', h.machine.contextRestored(0) === 'current');
  const s = h.machine.getSnapshot();
  ok('the episode closed as recovered and the frozen value is discarded', s.phase === 'idle' && s.frozenSimTimeSec === null && h.recovered.length === 1);
  ok('the owner was never written (its clock never reset)', owner.writes.length === 0);
  h.machine.dispose();
}

// --- a completed rebuild releases the layer's copy ---
{
  const h = makeHarness();
  const owner = makeOwner(42.5);
  h.machine.registerSimTimePort(0, owner.port);
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  const rebuilt = makeOwner(0);
  h.machine.registerSimTimePort(1, rebuilt.port);
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  // C10 / C11 evidence: the resumed clock starts at the
  // frozen value and advances from it.
  rebuilt.value = 42.5 + 0.016;
  h.machine.noteFrame(1, { simTimeSec: rebuilt.value, totalSubsteps: 10 });
  rebuilt.value = 42.5 + 0.033;
  h.machine.noteFrame(1, { simTimeSec: rebuilt.value, totalSubsteps: 12 });
  const s = h.machine.getSnapshot();
  ok('the rebuild completes as recovered', s.phase === 'idle' && h.recovered.length === 1 && h.recovered[0] === 1);
  ok('the frozen copy is released once the episode closes', s.frozenSimTimeSec === null);
  h.machine.dispose();
}

// --- a determined failure keeps the frozen value (U3's input) ---
{
  const h = makeHarness();
  const owner = makeOwner(42.5);
  h.machine.registerSimTimePort(0, owner.port);
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.advance(W + 1); // C08 never arrives: failure form (b)
  const s = h.machine.getSnapshot();
  ok('the failure is determined', s.failure !== null && s.failure.kind === 'c08-timeout');
  ok('the frozen value survives the failure determination', s.frozenSimTimeSec === 42.5);
  h.machine.dispose();
}

// --- wiring pins (source level) ---
{
  const scene = fs.readFileSync(join(CWD, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  const layer = fs.readFileSync(join(CWD, 'lib/gpgpuCanvasRecovery.ts'), 'utf8');
  ok('the scene registers its sim time port with the recovery layer',
    scene.includes('registerCanvasRecoverySimTimePort(canvasRecoveryGen, {'));
  ok('the port reads the owner clock directly', scene.includes('read: () => timeRef.current'));
  ok('the port writes the owner clock directly', /write: \(value\) => \{\s*timeRef\.current = value;/.test(scene));
  ok('the port registration sits with the live-hooks registration (same mount effect)',
    scene.indexOf('noteCanvasRecoveryLiveHooks(canvasRecoveryGen)') < scene.indexOf('registerCanvasRecoverySimTimePort(canvasRecoveryGen, {'));
  ok('the recovery layer never imports the checkpoint bridge (addendum 5 No.4)',
    !/^\s*import[^;]*gpgpuCheckpointBridge/m.test(layer));
  ok('the layer exposes the frozen value on its snapshot', layer.includes('frozenSimTimeSec'));
}

console.log(`gs16-recovery-u2c: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
