// #530 U4-1c context-recovery dedicated test: the
// same-context resume judgment (lib/webglContextResume.ts)
// behaviour + the unit's wiring pins.
//
// The defect (U4-1c's product-side disposition, brief
// 2026-12-27): the first stage of the GS-16 ladder restored
// a lost WebGL context in place and the seed effect rebuilt
// every render target from the bake — but nothing decided
// what the scene resumed FROM on that path. The CPU-side
// records that survive a loss (the last restored
// checkpoint, the last applied initial state) were
// re-applied only by the deterministic capture job and
// under the remount path's C08 discipline, so a same-context
// restore silently restarted from the seed even when a
// resumable record stood, and the user was never told.
// Alongside it: the sim kept stepping against the dead
// context during the loss, and the scene error boundary's
// retry remounted the subtree from scratch — presupposing
// a fresh context — without the recovery layer's judgment.
//
// This test drives the real lib (bundled with esbuild)
// with fake re-application ports and pins:
// (a) the judgment's order — checkpoint first, then the
//     applied initial state, then the seed restart — with
//     the preserved / not-resumed accounting per outcome;
// (b) a refusal stops the judgment (no fall-through to a
//     lesser record) and carries the reason;
// (c) the published-notice store: the two outcomes that
//     lose the scene's place raise the notice, successful
//     resumes do not, dismissal is per-epoch;
// (d) the wiring: the runtime arms the judgment in its
//     restored handler and runs it from the recovery
//     re-seed; the scene's frame head stops while the
//     context is lost; the scene boundary's retry is
//     routed through the recovery layer; the layout shows
//     the resume notice; the classic boundary retry form
//     is intact for the unrouted path.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'u41c-530-entry.ts');
fs.writeFileSync(entry, `
export {
  judgeSameContextResume,
  publishContextResumeJudgment,
  getContextResumeNoticeState,
  dismissContextResumeNotice,
  contextResumeNoticeVisible,
} from ${JSON.stringify(join(CWD, 'lib/webglContextResume.ts'))};
`);
const out = join(tmpdir(), 'u41c-530-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const eqSet = (a, b) => a.length === b.length && a.every((v) => b.includes(v));

// --- (a) + (b): the judgment's branches ---
function ports({ checkpoint, initialState }) {
  const calls = { checkpoint: 0, initialState: 0 };
  return {
    calls,
    ports: {
      now: () => 4242,
      applyCheckpoint: () => { calls.checkpoint++; return checkpoint; },
      applyInitialState: () => { calls.initialState++; return initialState; },
    },
  };
}

{
  const { calls, ports: p } = ports({ checkpoint: { ok: true }, initialState: { ok: true } });
  const j = M.judgeSameContextResume(p);
  ok('checkpoint ok: outcome', j.outcome === 'resumed-from-checkpoint');
  ok('checkpoint ok: preserved', eqSet(j.preserved, ['live-config', 'checkpoint-record']));
  ok('checkpoint ok: notResumed', eqSet(j.notResumed, ['evolved-pool-state']));
  ok('checkpoint ok: initial port untouched', calls.initialState === 0);
  ok('checkpoint ok: atMs from the injected clock', j.atMs === 4242);
  ok('checkpoint ok: no reason', j.reason === undefined);
}
{
  const { calls, ports: p } = ports({ checkpoint: null, initialState: { ok: true } });
  const j = M.judgeSameContextResume(p);
  ok('initial ok: outcome', j.outcome === 'resumed-from-initial-state');
  ok('initial ok: preserved', eqSet(j.preserved, ['live-config', 'initial-state-record']));
  ok('initial ok: notResumed', eqSet(j.notResumed, ['evolved-pool-state']));
  ok('initial ok: both ports consulted', calls.checkpoint === 1 && calls.initialState === 1);
}
{
  const { ports: p } = ports({ checkpoint: null, initialState: null });
  const j = M.judgeSameContextResume(p);
  ok('no records: outcome', j.outcome === 'restarted-from-seed');
  ok('no records: preserved is live-config only', eqSet(j.preserved, ['live-config']));
  ok('no records: notResumed', eqSet(j.notResumed, ['evolved-pool-state']));
}
{
  const { calls, ports: p } = ports({ checkpoint: { ok: false, error: 'checkpoint refused' }, initialState: { ok: true } });
  const j = M.judgeSameContextResume(p);
  ok('checkpoint refused: outcome', j.outcome === 'resume-failed');
  ok('checkpoint refused: reason carried', j.reason === 'checkpoint refused');
  ok('checkpoint refused: no fall-through to the initial port', calls.initialState === 0);
  ok('checkpoint refused: notResumed names the record', eqSet(j.notResumed, ['checkpoint-record', 'evolved-pool-state']));
  ok('checkpoint refused: preserved is live-config only', eqSet(j.preserved, ['live-config']));
}
{
  const { ports: p } = ports({ checkpoint: null, initialState: { ok: false, error: 'initial refused' } });
  const j = M.judgeSameContextResume(p);
  ok('initial refused: outcome', j.outcome === 'resume-failed');
  ok('initial refused: reason carried', j.reason === 'initial refused');
  ok('initial refused: notResumed names the record', eqSet(j.notResumed, ['initial-state-record', 'evolved-pool-state']));
}

// --- (c): the published-notice store ---
{
  const s0 = M.getContextResumeNoticeState();
  ok('store: starts empty and invisible', s0.judgment === null && !M.contextResumeNoticeVisible(s0));
  M.publishContextResumeJudgment({ outcome: 'resumed-from-checkpoint', preserved: ['live-config', 'checkpoint-record'], notResumed: ['evolved-pool-state'], atMs: 1 });
  const s1 = M.getContextResumeNoticeState();
  ok('store: a successful resume publishes but raises no notice', s1.judgment?.outcome === 'resumed-from-checkpoint' && !M.contextResumeNoticeVisible(s1));
  M.publishContextResumeJudgment({ outcome: 'restarted-from-seed', preserved: ['live-config'], notResumed: ['evolved-pool-state'], atMs: 2 });
  const s2 = M.getContextResumeNoticeState();
  ok('store: seed restart raises the notice', M.contextResumeNoticeVisible(s2));
  M.dismissContextResumeNotice();
  const s3 = M.getContextResumeNoticeState();
  ok('store: dismissal hides the notice for that epoch', !M.contextResumeNoticeVisible(s3));
  M.publishContextResumeJudgment({ outcome: 'resume-failed', preserved: ['live-config'], notResumed: ['checkpoint-record', 'evolved-pool-state'], reason: 'refused', atMs: 3 });
  const s4 = M.getContextResumeNoticeState();
  ok('store: a later failure raises a fresh notice', M.contextResumeNoticeVisible(s4) && s4.judgment?.reason === 'refused');
  ok('store: epochs are monotonic', s1.epoch < s2.epoch && s2.epoch < s4.epoch);
}

// --- (d): wiring pins ---
const read = (rel) => fs.readFileSync(join(CWD, rel), 'utf8');

{
  const runtime = read('components/useGpgpuRuntime.ts');
  ok('wiring: runtime imports the judgment', runtime.includes("from '../lib/webglContextResume'"));
  ok('wiring: runtime arms the judgment in the restored handler',
    runtime.includes('pendingSameContextResumeRef.current = true;'));
  ok('wiring: the judgment drives the checkpoint port first',
    runtime.includes('applyCheckpoint: () => reapplyLastRestoredCheckpoint()'));
  ok('wiring: the judgment drives the initial-state port',
    runtime.includes('applyInitialState: () => (getLastAppliedInitialState() ? reapplyLastAppliedInitialState() : null)'));
  ok('wiring: the judgment is published', runtime.includes('publishContextResumeJudgment(judgeSameContextResume({'));
  ok('wiring: the first stage itself is untouched',
    runtime.includes('createWebglRestoreScheduler({') && runtime.includes("canvas.addEventListener('webglcontextlost', onLost)"));
}
{
  const scene = read('components/sceneGpgpuSystem.tsx');
  const frameAt = scene.indexOf('useFrame(({ gl: glCtx, camera }, delta) => {');
  const guardAt = scene.indexOf('glCtx.getContext().isContextLost()', frameAt);
  const spanAt = scene.indexOf('beginWebGL2SpanFrame', frameAt);
  ok('wiring: the frame head stops while the context is lost',
    frameAt >= 0 && guardAt > frameAt && spanAt > guardAt);
}
{
  const boundary = read('components/AppErrorBoundary.tsx');
  ok('wiring: the boundary takes a registered retry override',
    boundary.includes('export function registerErrorBoundaryRetryOverride('));
  ok('wiring: the override short-circuits the remount',
    boundary.includes('errorBoundaryRetryOverrides.get(this.props.label)') && boundary.includes('if (override?.()) return;'));
  ok('wiring: the classic remount form is intact', boundary.includes('attempt: (this.state.attempt ?? 0) + 1'));
}
{
  const layout = read('components/AppRootLayout.tsx');
  ok('wiring: the layout registers the scene boundary routing',
    layout.includes("registerErrorBoundaryRetryOverride('scene', () => {"));
  ok('wiring: the scene boundary keeps its bare form', layout.includes('<AppErrorBoundary label="scene">'));
  ok('wiring: the routing can reach the layer rebuild', layout.includes('requestCanvasRebuild();'));
  ok('wiring: the routing can reach the stage-3 manual reload', layout.includes('requestRecoveryManualReload();'));
  ok('wiring: the routing holds with no episode-free shortcut',
    layout.includes("if (!gpuHealth.webglLost && canvasRecovery.phase === 'idle') return false;"));
  ok('wiring: the layout stacks the resume notice', layout.includes('contextResumeNoticeVisible(contextResume)'));
  ok('wiring: the notice texts are the new keys',
    layout.includes("t('app.webglRestartedFromSeed')") && layout.includes("t('app.webglResumeFailed', { reason:"));
}
{
  const strings = read('lib/uiStrings.ts');
  ok('wiring: uiStrings carries both new keys with ja + en',
    strings.includes("'app.webglRestartedFromSeed': {") && strings.includes("'app.webglResumeFailed': {")
    && strings.includes('初期状態から再開しました') && strings.includes('({reason})'));
}

console.log(`u41c-context-recovery-530: ${pass} checks passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
