// #470 stage 1 FIX-470-CREATION-JOURNAL dedicated test:
// the creation journal of the Canvas-remount recovery
// layer (lib/gpgpuCanvasRecovery.ts) + the layout wiring.
//
// The stage's purpose (design materials #470, D1 = (a)):
// the rebuild's context creation is refused and the
// product cannot see why — the layer's note handler
// discarded the refusal's statusMessage, and nothing
// recorded when each attempt was mounted, when it was
// refused, or what the layer did with the note. The
// journal pinned here records exactly that, as
// append-only side data.
//
// This test drives the real lib (bundled with esbuild)
// under a fake clock / fake timers and pins:
// (a) the #444-shaped chain (loss → rebuild → refusal
//     74 ms in → ladder → window expiry) is journaled
//     end to end, with the statusMessage verbatim, the
//     refused canvas's size, and each note's
//     disposition;
// (b) a retry's creation succeeding journals
//     creation-succeeded with the succeeding attempt,
//     and the episode's close as recovered; the journal
//     stays readable after the close;
// (c) a first-stage restore closes the episode as
//     restored, journaled;
// (d) the dispositions: duplicate-pending,
//     ladder-spent, past-window-deadline; notes the
//     layer ignores (stale generation, wrong phase)
//     leave no entry;
// (e) the layout's subtree-replaced note is journaled
//     only inside a rebuild and only for the current
//     generation;
// (f) behaviour invariance: the journal changes no
//     timing and no record — an all-refused rebuild
//     fails at the same instant with the same failure
//     record and the same snapshot shape as a machine
//     that never heard a note;
// (g) the journal is capped;
// (h) the adopted continuation opens a journal the
//     same way.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'fix-470-entry.ts');
fs.writeFileSync(entry, `
export {
  createCanvasRecoveryMachine,
  getCanvasRecoveryCreationJournal,
  CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
  CANVAS_RECOVERY_CREATION_RETRY_DELAYS_MS,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCanvasRecovery.ts'))};
`);
const out = join(tmpdir(), 'fix-470-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// --- fake clock / timers (same harness shape as the #445 test) ---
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
const kinds = (j) => j.map((e) => e.kind);

// --- S: exports ---
ok('S singleton journal accessor is exported', typeof M.getCanvasRecoveryCreationJournal === 'function');
{
  const h = makeHarness();
  ok('S machine journal accessor exists', typeof h.machine.getCreationJournal === 'function');
  ok('S journal starts empty', h.machine.getCreationJournal().length === 0);
}

// --- (a) the #444-shaped chain, journaled end to end ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.advance(74);
  h.machine.noteContextCreationFailed(1, 'TEST-STATUS-MESSAGE', { canvasWidth: 300, canvasHeight: 150 });
  let j = h.machine.getCreationJournal();
  ok('a journal opens with the episode and the rebuild', kinds(j).join(',') === 'episode-opened,rebuild-started,creation-refused');
  ok('a episode-opened stamps the loss time', j[0].atMs === 0 && j[0].episode === 1 && j[0].generation === 0);
  ok('a rebuild-started is attempt 0 at the rebuild start', j[1].mountAttempt === 0 && j[1].sinceRebuildStartMs === 0 && j[1].generation === 1);
  const r0 = j[2];
  ok('a refusal keeps the statusMessage verbatim', r0.message === 'TEST-STATUS-MESSAGE');
  ok('a refusal records the canvas size', r0.canvasWidth === 300 && r0.canvasHeight === 150);
  ok('a refusal stamps both clocks', r0.atMs === 74 && r0.sinceEpisodeOpenMs === 74 && r0.sinceRebuildStartMs === 74);
  ok('a first refusal schedules the first rung', r0.refusalDisposition === 'retry-scheduled' && r0.retryDelayMs === D[0]);
  h.advance(D[0]);
  j = h.machine.getCreationJournal();
  const fired = j[j.length - 1];
  ok('a retry firing is journaled with the new attempt', fired.kind === 'creation-retry-fired' && fired.mountAttempt === 1 && fired.atMs === 74 + D[0]);
  h.machine.noteContextCreationFailed(1, 'SECOND');
  h.advance(D[1]);
  h.machine.noteContextCreationFailed(1, 'THIRD');
  h.advance(D[2]);
  h.machine.noteContextCreationFailed(1, 'FOURTH');
  j = h.machine.getCreationJournal();
  const refusals = j.filter((e) => e.kind === 'creation-refused');
  ok('a four refusals recorded', refusals.length === 4);
  ok('a the spent ladder is the fourth disposition', refusals[3].refusalDisposition === 'ladder-spent');
  ok('a no failure before the deadline', h.failures.length === 0);
  h.advance(W - (74 + D[0] + D[1] + D[2]));
  j = h.machine.getCreationJournal();
  const det = j[j.length - 1];
  ok('a failure is determined at the original deadline', h.failures.length === 1 && h.failures[0].at === W && det.kind === 'failure-determined' && det.atMs === W);
  ok('a failure entry carries kind and refusal count', det.failureKind === 'c08-timeout' && det.refusalCount === 4);
  ok('a journal survives the failure determination', j.length === 10);
}

// --- (b) success on a retry: creation-succeeded + close as recovered ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteContextCreationFailed(1, 'REFUSED-ONCE');
  h.advance(D[0]);
  h.machine.noteSeed(1);
  h.machine.noteLiveHooks(1);
  h.machine.noteApplier(1);
  let j = h.machine.getCreationJournal();
  const succ = j[j.length - 1];
  ok('b creation-succeeded names the succeeding attempt', succ.kind === 'creation-succeeded' && succ.mountAttempt === 1);
  h.machine.noteFrame(1, { simTimeSec: 3, totalSubsteps: 40 });
  h.machine.noteFrame(1, { simTimeSec: 4, totalSubsteps: 55 });
  j = h.machine.getCreationJournal();
  const closed = j[j.length - 1];
  ok('b episode closes as recovered', h.machine.getSnapshot().phase === 'idle' && closed.kind === 'episode-closed' && closed.closeReason === 'recovered');
  ok('b journal stays readable after the close', j.length === 7 && kinds(j).join(',') === 'episode-opened,rebuild-started,creation-refused,creation-retry-fired,creation-succeeded,frames-standing,episode-closed');
}

// --- (c) first-stage restore closes as restored ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  ok('c restore closes the episode', h.machine.contextRestored(0) === 'current');
  const j = h.machine.getCreationJournal();
  ok('c journal is opened then closed as restored', kinds(j).join(',') === 'episode-opened,episode-closed' && j[1].closeReason === 'restored');
}

// --- (d) dispositions and ignored notes ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.noteContextCreationFailed(0, 'IN-LOST-PHASE');
  ok('d a note in the lost phase leaves no entry', h.machine.getCreationJournal().length === 1);
  h.machine.requestRebuild();
  h.machine.noteContextCreationFailed(0, 'STALE-GEN');
  ok('d a stale generation note leaves no entry', h.machine.getCreationJournal().length === 2);
  h.machine.noteContextCreationFailed(1, 'FIRST');
  h.machine.noteContextCreationFailed(1, 'DUPLICATE');
  const j = h.machine.getCreationJournal();
  const last = j[j.length - 1];
  ok('d a duplicate while a retry is pending is journaled as such', last.kind === 'creation-refused' && last.refusalDisposition === 'duplicate-pending' && last.message === 'DUPLICATE');
  ok('d the duplicate stacked no second rung', h.retries.length === 0);
  h.advance(D[0]);
  ok('d the one pending retry still fires once', h.retries.length === 1);
}
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.advance(W - 300);
  h.machine.noteContextCreationFailed(1, 'TOO-LATE');
  const j = h.machine.getCreationJournal();
  const last = j[j.length - 1];
  ok('d a note whose rung crosses the deadline is journaled as past-window', last.kind === 'creation-refused' && last.refusalDisposition === 'past-window-deadline');
  h.advance(300);
  ok('d nothing was scheduled and the failure is at the deadline', h.retries.length === 0 && h.failures.length === 1 && h.failures[0].at === W);
}

// --- (e) subtree-replaced notes ---
{
  const h = makeHarness();
  h.machine.noteSceneSubtreeReplaced(0, 0);
  ok('e a subtree note in idle is ignored', h.machine.getCreationJournal().length === 0);
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  h.machine.noteSceneSubtreeReplaced(0, 0);
  ok('e a stale generation subtree note is ignored', h.machine.getCreationJournal().filter((x) => x.kind === 'subtree-replaced').length === 0);
  h.advance(120);
  h.machine.noteSceneSubtreeReplaced(1, 0);
  const subs = h.machine.getCreationJournal().filter((x) => x.kind === 'subtree-replaced');
  ok('e a subtree note inside the rebuild is journaled with its timing', subs.length === 1 && subs[0].mountAttempt === 0 && subs[0].sinceRebuildStartMs === 120);
}

// --- (f) behaviour invariance ---
{
  const withNotes = makeHarness();
  withNotes.machine.contextLost(0);
  withNotes.machine.requestRebuild();
  withNotes.machine.noteContextCreationFailed(1, 'X');
  withNotes.advance(D[0]);
  withNotes.machine.noteContextCreationFailed(1, 'X');
  withNotes.advance(D[1]);
  withNotes.machine.noteContextCreationFailed(1, 'X');
  withNotes.advance(D[2]);
  withNotes.machine.noteContextCreationFailed(1, 'X');

  const plain = makeHarness();
  plain.machine.contextLost(0);
  plain.machine.requestRebuild();
  plain.advance(D[0] + D[1] + D[2]);

  withNotes.advance(W - (D[0] + D[1] + D[2]));
  plain.advance(W - (D[0] + D[1] + D[2]));
  ok('f failure instant and record are unchanged by the journal', withNotes.failures.length === 1 && plain.failures.length === 1 && withNotes.failures[0].at === plain.failures[0].at && withNotes.failures[0].kind === plain.failures[0].kind);
  ok('f the retries ran on the ladder exactly as #445 pinned', JSON.stringify(withNotes.retries) === JSON.stringify([[1, 1], [1, 2], [1, 3]]) && plain.retries.length === 0);
  const strip = (s) => { const c = { ...s }; delete c.mountAttempt; return JSON.stringify(c); };
  ok('f snapshots agree apart from the retry-driven mountAttempt', strip(withNotes.machine.getSnapshot()) === strip(plain.machine.getSnapshot()));
  const keys = Object.keys(withNotes.machine.getSnapshot()).sort().join(',');
  ok('f snapshot shape carries no journal field', keys === 'c08Reached,c10Reached,canRequestRebuild,episode,failure,frozenSimTimeSec,generation,mountAttempt,phase,rebuilding');
}

// --- (g) the cap ---
{
  const h = makeHarness();
  h.machine.contextLost(0);
  h.machine.requestRebuild();
  for (let i = 0; i < 600; i++) h.machine.noteContextCreationFailed(1, 'SPAM');
  const j = h.machine.getCreationJournal();
  ok('g journal is capped at 512', j.length === 512);
  ok('g the opening entries survive the cap', j[0].kind === 'episode-opened' && j[1].kind === 'rebuild-started');
}

// --- (h) the adopted continuation ---
{
  const h = makeHarness();
  ok('h continuation adopted', h.machine.adoptReloadContinuation(null) === true);
  const j0 = h.machine.getCreationJournal();
  ok('h continuation opens a journal with its rebuild', kinds(j0).join(',') === 'episode-opened,rebuild-started' && j0[0].generation === 0);
  h.machine.noteContextCreationFailed(0, 'CONTINUATION-REFUSAL');
  h.advance(D[0]);
  const j = h.machine.getCreationJournal();
  ok('h continuation refusal and retry are journaled', kinds(j).join(',') === 'episode-opened,rebuild-started,creation-refused,creation-retry-fired');
}

// --- wiring pins (source shape) ---
{
  const layout = fs.readFileSync(join(CWD, 'components/AppRootLayout.tsx'), 'utf8');
  ok('w layout reports subtree replacement to the journal', layout.includes('noteCanvasRecoverySceneSubtreeReplaced('));
  ok('w layout keys the scene wrapper by the shared subtree key', layout.includes('key={sceneSubtreeKey}'));
  ok('w layout passes the refused canvas size as detail', layout.includes('canvasWidth: typeof refusedCanvas.width'));
  const lib = fs.readFileSync(join(CWD, 'lib/gpgpuCanvasRecovery.ts'), 'utf8');
  ok('w lib exports the singleton journal accessor', lib.includes('export function getCanvasRecoveryCreationJournal'));
  ok('w lib keeps the message parameter (no longer discarded)', lib.includes('noteContextCreationFailed(gen: number, message?: string, detail?:'));
}

console.log(`pass ${pass} fail ${fail}`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
