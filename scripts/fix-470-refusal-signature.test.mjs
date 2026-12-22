// #470 body FIX-470-REFUSAL-SIGNATURE dedicated test:
// the creation-refusal signature determination and the
// verification form in the Canvas-remount recovery
// layer (lib/gpgpuCanvasRecovery.ts) + the third
// stage's handover composition
// (lib/gpgpuRecoveryStage3.ts).
//
// The unit's basis (design materials #470, D2
// determined): within one document's lifecycle a
// creation refusal does not recover — the journal
// captures (cumulative 8 episodes / 32 attempts / 64
// refusal entries, all identical) showed every
// refusal carrying one signature and no attempt ever
// succeeding. The body therefore determines a refusal
// carrying the signature at the refusal itself and
// hands the episode to the third stage, instead of
// spending a ladder the measurements show never
// clears; and it composes the verification form
// (fixation point 4) from the journal and the
// handover record.
//
// This test drives the real libs (bundled with
// esbuild) under a fake clock / fake timers and pins:
// (a) a signature refusal is determined at the
//     refusal instant (not at the window deadline),
//     as 'creation-refused', with no rung spent; the
//     journal records the disposition and the
//     determination; the third stage writes its
//     record with the new kind and reloads once;
// (b) near-signature refusals (another message,
//     another size, no size reported) keep the #445
//     ladder's answer unchanged, failing at the
//     original deadline as 'c08-timeout';
// (c) a signature refusal arriving while an unsigned
//     refusal's retry is pending determines at once
//     and the pending rung never fires;
// (d) the adopted continuation opens its journal
//     with the handover's provenance, and a signature
//     refusal there determines the same way;
// (e) the verification form's entries on the success
//     path: frozen-write-back at the write-back,
//     creation-succeeded at C08, frames-standing at
//     C10 with its evidence, episode-closed as
//     recovered at C11 — each independently readable;
// (f) the three paths stay separate: rebuild-error
//     and relost keep their own kinds;
// (g) the snapshot shape is unchanged.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'fix-470-body-entry.ts');
fs.writeFileSync(entry, `
export {
  createCanvasRecoveryMachine,
  CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
  CANVAS_RECOVERY_CREATION_RETRY_DELAYS_MS,
  CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_MESSAGE,
  CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_CANVAS_WIDTH,
  CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_CANVAS_HEIGHT,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
export {
  createRecoveryStage3Controller,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuRecoveryStage3.ts'))};
`);
const out = join(tmpdir(), 'fix-470-body-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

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
const SIG = M.CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_MESSAGE;
const SW = M.CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_CANVAS_WIDTH;
const SH = M.CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_CANVAS_HEIGHT;
const kinds = (j) => j.map((e) => e.kind);
const sigDetail = { canvasWidth: SW, canvasHeight: SH };

// --- S: the signature's measured values ---
ok('S signature message is the measured fixed wording', SIG === 'Web page caused context loss and was blocked');
ok('S signature size is the just-created default 300x150', SW === 300 && SH === 150);

// --- (a) signature refusal: determined at the refusal ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.advance(74);
  h.machine.noteContextCreationFailed(1, SIG, sigDetail);
  ok('a failure is determined at the refusal instant, not the deadline', h.failures.length === 1 && h.failures[0].at === 74);
  ok('a the failure kind is creation-refused', h.failures[0].kind === 'creation-refused');
  ok('a the failure record carries the message', h.failures[0].message === SIG);
  ok('a the snapshot stands failed', h.machine.getSnapshot().phase === 'failed');
  const j = h.machine.getCreationJournal();
  ok('a journal chain', kinds(j).join(',') === 'episode-opened,rebuild-started,creation-refused,failure-determined');
  const r = j[2];
  ok('a the refusal disposition is signature-determined', r.refusalDisposition === 'signature-determined' && r.message === SIG && r.canvasWidth === SW && r.canvasHeight === SH);
  const det = j[3];
  ok('a the determination entry carries kind and count', det.failureKind === 'creation-refused' && det.refusalCount === 1 && det.atMs === 74);
  h.advance(W * 3);
  ok('a no rung ever fires after the determination', h.retries.length === 0 && h.failures.length === 1);
}

// --- (a2) the third stage composes the handover ---
{
  const h = makeHarness();
  let stored = null;
  let reloads = 0;
  const storage = {
    read: () => stored,
    write: (v) => { stored = v; },
    remove: () => { stored = null; },
  };
  const ctl = M.createRecoveryStage3Controller({
    storage,
    reload: () => { reloads += 1; },
    machine: {
      getSnapshot: () => h.machine.getSnapshot(),
      subscribe: (fn) => h.machine.subscribe(fn),
      adoptReloadContinuation: (f) => h.machine.adoptReloadContinuation(f),
    },
    now: h.now,
    setTimer: h.setTimer,
    clearTimer: h.clearTimer,
  });
  h.machine.registerSimTimePort(0, { read: () => 12.5, write: () => {} });
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.advance(74);
  h.machine.noteContextCreationFailed(1, SIG, sigDetail);
  ok('a2 the stage wrote a handover record', stored !== null);
  const rec = stored !== null ? JSON.parse(stored) : {};
  ok('a2 the record carries the new failure kind', rec.failureKind === 'creation-refused');
  ok('a2 the record carries the frozen value', rec.frozenSimTimeSec === 12.5);
  ok('a2 the record counts exactly one reload', rec.reloadsUsed === 1);
  ok('a2 the reload fired exactly once', reloads === 1);
  ctl.dispose();
}

// --- (b) near-signature refusals keep the ladder ---
{
  // (i) the signature message at the scene's real size
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteContextCreationFailed(1, SIG, { canvasWidth: 1388, canvasHeight: 906 });
  let j = h.machine.getCreationJournal();
  ok('b-i a real-size refusal is not signature-determined', j[j.length - 1].refusalDisposition === 'retry-scheduled' && h.failures.length === 0);
  h.advance(D[0]);
  h.machine.noteContextCreationFailed(1, SIG, { canvasWidth: 1388, canvasHeight: 906 });
  h.advance(D[1]);
  h.machine.noteContextCreationFailed(1, SIG, { canvasWidth: 1388, canvasHeight: 906 });
  h.advance(D[2]);
  h.machine.noteContextCreationFailed(1, SIG, { canvasWidth: 1388, canvasHeight: 906 });
  j = h.machine.getCreationJournal();
  const refs = j.filter((e) => e.kind === 'creation-refused');
  ok('b-i the ladder ran and spent as before', refs.map((e) => e.refusalDisposition).join(',') === 'retry-scheduled,retry-scheduled,retry-scheduled,ladder-spent');
  h.advance(W - (D[0] + D[1] + D[2]));
  ok('b-i the failure lands at the original deadline as c08-timeout', h.failures.length === 1 && h.failures[0].at === W && h.failures[0].kind === 'c08-timeout');
}
{
  // (ii) another message at the signature size
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteContextCreationFailed(1, 'THREE.WebGLRenderer: Error creating WebGL context.', sigDetail);
  const j = h.machine.getCreationJournal();
  ok('b-ii another message at 300x150 keeps the ladder', j[j.length - 1].refusalDisposition === 'retry-scheduled' && h.failures.length === 0);
}
{
  // (iii) the signature message with no size reported
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteContextCreationFailed(1, SIG);
  const j = h.machine.getCreationJournal();
  ok('b-iii the signature message without a size keeps the ladder', j[j.length - 1].refusalDisposition === 'retry-scheduled' && h.failures.length === 0);
}

// --- (c) signature while a rung is pending ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteContextCreationFailed(1, 'ANOTHER-MESSAGE', sigDetail);
  h.advance(100);
  h.machine.noteContextCreationFailed(1, SIG, sigDetail);
  ok('c the signature determines at once, mid-ladder', h.failures.length === 1 && h.failures[0].at === 100 && h.failures[0].kind === 'creation-refused');
  const j = h.machine.getCreationJournal();
  const det = j[j.length - 1];
  ok('c the determination counts both refusals', det.kind === 'failure-determined' && det.refusalCount === 2);
  h.advance(W);
  ok('c the pending rung never fires', h.retries.length === 0);
}

// --- (d) the continuation: provenance + determination ---
{
  const h = makeHarness();
  ok('d continuation adopted', h.machine.adoptReloadContinuation(7.25) === true);
  let j = h.machine.getCreationJournal();
  ok('d the journal opens with the handover provenance', j[0].kind === 'episode-opened' && j[0].adoptedContinuation === true && j[0].frozenSimTimeSec === 7.25);
  h.machine.noteContextCreationFailed(0, SIG, sigDetail);
  j = h.machine.getCreationJournal();
  ok('d a signature refusal in the continuation determines the same way', h.failures.length === 1 && h.failures[0].kind === 'creation-refused' && j[j.length - 1].failureKind === 'creation-refused');
}

// --- (e) the verification form on the success path ---
{
  const h = makeHarness();
  const writes = [];
  h.machine.registerSimTimePort(0, { read: () => 3.5, write: () => {} });
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.registerSimTimePort(1, { read: () => 0, write: (v) => { writes.push(v); } });
  h.machine.noteContextCreationFailed(1, 'REFUSED-ONCE');
  h.advance(D[0]);
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  h.machine.noteFrame(1, { simTimeSec: 3.5, totalSubsteps: 40 });
  let j = h.machine.getCreationJournal();
  const standing = j[j.length - 1];
  ok('e C10 is journaled as frames-standing with its evidence', standing.kind === 'frames-standing' && standing.frameEvidence.simTimeSec === 3.5 && standing.frameEvidence.totalSubsteps === 40);
  ok('e the episode still waits for C11', h.machine.getSnapshot().phase === 'rebuilding-frames');
  h.machine.noteFrame(1, { simTimeSec: 4.5, totalSubsteps: 55 });
  j = h.machine.getCreationJournal();
  ok('e the verification chain reads independently, in order',
    kinds(j).join(',') === 'episode-opened,rebuild-started,frozen-write-back,creation-refused,creation-retry-fired,creation-succeeded,frames-standing,episode-closed');
  const wb = j.find((e) => e.kind === 'frozen-write-back');
  ok('e the write-back entry carries the frozen value', wb.frozenSimTimeSec === 3.5 && writes.length === 1 && writes[0] === 3.5);
  const closed = j[j.length - 1];
  ok('e the close is the C11 completion as recovered', closed.kind === 'episode-closed' && closed.closeReason === 'recovered');
}
{
  // the adoption's immediate write-back is journaled too
  const h = makeHarness();
  const writes = [];
  h.machine.registerSimTimePort(0, { read: () => 0, write: (v) => { writes.push(v); } });
  ok('e2 continuation adopted', h.machine.adoptReloadContinuation(9.5) === true);
  const j = h.machine.getCreationJournal();
  ok('e2 the adoption write-back is journaled with its value', kinds(j).join(',') === 'episode-opened,rebuild-started,frozen-write-back' && j[2].frozenSimTimeSec === 9.5 && writes.length === 1 && writes[0] === 9.5);
}

// --- (f) the three paths stay separate ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteError(1, 'REBUILD-BROKE');
  ok('f a rebuild error keeps its own kind', h.failures.length === 1 && h.failures[0].kind === 'rebuild-error');
}
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  h.machine.contextLost(1);
  ok('f a re-loss before C11 keeps its own kind', h.failures.length === 1 && h.failures[0].kind === 'relost');
}

// --- (g) snapshot shape unchanged ---
{
  const h = makeHarness();
  const keys = Object.keys(h.machine.getSnapshot()).sort().join(',');
  ok('g snapshot shape carries no new field', keys === 'c08Reached,c10Reached,canRequestRebuild,episode,failure,frozenSimTimeSec,generation,mountAttempt,phase,rebuilding');
}

// --- wiring pins (source shape) ---
{
  const lib = fs.readFileSync(join(CWD, 'lib/gpgpuCanvasRecovery.ts'), 'utf8');
  ok('w lib pins the signature wording as a named constant', lib.includes('CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_MESSAGE'));
  ok('w lib determines by the signature disposition', lib.includes("'signature-determined'"));
  ok('w lib carries the creation-refused failure kind', lib.includes("'creation-refused'"));
  const layout = fs.readFileSync(join(CWD, 'components/AppRootLayout.tsx'), 'utf8');
  ok('w layout still passes the refused canvas size as detail', layout.includes('canvasWidth: typeof refusedCanvas.width'));
}

console.log(`pass ${pass} fail ${fail}`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
