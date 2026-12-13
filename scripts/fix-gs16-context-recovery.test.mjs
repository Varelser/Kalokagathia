// FIX-GS16-CONTEXT-RECOVERY dedicated test: the WebGL
// context-loss restore-request scheduler
// (lib/webglContextRecovery.ts) behaviour + wiring pins.
//
// The defect: audit fix 2 preventDefaulted webglcontextlost
// and rebuilt the pool when webglcontextrestored arrived,
// but nothing ever *asked* for the restoration, and a
// browser may never restore a prevented loss on its own —
// GS-16 froze permanently after its cold-start loss. The
// scheduler drives WEBGL_lose_context.restoreContext()
// with backoff inside an episode and a 3-per-minute episode
// budget across episodes. This test drives the real lib
// (bundled with esbuild) under a fake clock / fake timers.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'fix-gs16-entry.ts');
fs.writeFileSync(entry, `
export {
  createWebglRestoreScheduler,
  WEBGL_RESTORE_DELAYS_MS, WEBGL_RESTORE_EPISODE_LIMIT,
  WEBGL_RESTORE_EPISODE_WINDOW_MS,
} from ${JSON.stringify(join(CWD, 'lib/webglContextRecovery.ts'))};
`);
const out = join(tmpdir(), 'fix-gs16-bundle.mjs');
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
    requests: 0,
    giveUps: 0,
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
  h.scheduler = M.createWebglRestoreScheduler({
    requestRestore: () => { h.requests++; },
    onGiveUp: () => { h.giveUps++; },
    now: h.now,
    setTimer: h.setTimer,
    clearTimer: h.clearTimer,
  });
  return h;
}

// --- policy constants ---
ok('delays are the fixed backoff schedule',
  JSON.stringify(M.WEBGL_RESTORE_DELAYS_MS) === JSON.stringify([300, 1000, 2500, 5000, 10000, 20000, 40000]));
ok('episode budget mirrors the WebGPU 3-per-minute rule',
  M.WEBGL_RESTORE_EPISODE_LIMIT === 3 && M.WEBGL_RESTORE_EPISODE_WINDOW_MS === 60000);

// --- one episode: backoff requests, then give up once ---
{
  const h = makeHarness();
  h.scheduler.contextLost();
  ok('no request before the first delay', h.requests === 0 && h.pending() === 1);
  h.advance(299);
  ok('still no request at 299ms', h.requests === 0);
  h.advance(1);
  ok('first request at 300ms', h.requests === 1);
  h.advance(1000);
  ok('second request after 1000ms backoff', h.requests === 2);
  h.advance(2500);
  ok('third request after 2500ms backoff', h.requests === 3);
  h.advance(5000);
  ok('fourth request after 5000ms backoff', h.requests === 4);
  ok('no give-up before the schedule runs out', h.giveUps === 0);
  h.advance(10000);
  ok('fifth request after 10000ms backoff', h.requests === 5);
  ok('still no give-up mid-tail', h.giveUps === 0);
  h.advance(20000);
  ok('sixth request after 20000ms backoff', h.requests === 6);
  h.advance(40000);
  ok('seventh and last request after 40000ms backoff', h.requests === 7);
  ok('give-up fires once when the schedule runs out', h.giveUps === 1);
  h.advance(120000);
  ok('no further requests after giving up', h.requests === 7 && h.giveUps === 1 && h.pending() === 0);
}

// --- restore mid-episode cancels the pending request ---
{
  const h = makeHarness();
  h.scheduler.contextLost();
  h.advance(300);
  ok('one request made before the restore', h.requests === 1);
  h.scheduler.contextRestored();
  ok('restore cancels the pending request', h.pending() === 0);
  h.advance(60000);
  ok('no more requests after the restore', h.requests === 1 && h.giveUps === 0);
  // A later loss opens a fresh episode with the full schedule.
  h.scheduler.contextLost();
  h.advance(300);
  ok('a new episode restarts the schedule', h.requests === 2);
  h.scheduler.contextRestored();
}

// --- duplicate loss inside an episode does not double-schedule ---
{
  const h = makeHarness();
  h.scheduler.contextLost();
  h.scheduler.contextLost();
  h.scheduler.contextLost();
  ok('duplicate loss keeps a single pending timer', h.pending() === 1);
  h.advance(300);
  ok('duplicate loss still makes exactly one first request', h.requests === 1);
  h.scheduler.dispose();
}

// --- episode budget: the 4th episode inside a minute gets no requests ---
{
  const h = makeHarness();
  for (let i = 0; i < 3; i++) {
    h.scheduler.contextLost();
    h.advance(300);
    h.scheduler.contextRestored();
    h.advance(5000);
  }
  ok('three episodes inside the window each got a request', h.requests === 3 && h.giveUps === 0);
  h.scheduler.contextLost();
  ok('fourth episode inside the window gives up at once', h.giveUps === 1 && h.pending() === 0);
  h.advance(30000);
  ok('fourth episode makes no requests', h.requests === 3);
  // After the window slides past the early episodes, asking resumes.
  h.advance(61000);
  h.scheduler.contextLost();
  h.advance(300);
  ok('requests resume after the window slides', h.requests === 4);
  h.scheduler.dispose();
}

// --- dispose stops everything ---
{
  const h = makeHarness();
  h.scheduler.contextLost();
  h.scheduler.dispose();
  h.advance(60000);
  ok('dispose cancels the pending request', h.requests === 0 && h.pending() === 0);
  h.scheduler.contextLost();
  h.advance(60000);
  ok('calls after dispose are no-ops', h.requests === 0 && h.giveUps === 0);
}

// --- wiring pins ---
const read = (rel) => fs.readFileSync(join(CWD, rel), 'utf8');
const runtime = read('components/useGpgpuRuntime.ts');
ok('scheduler imported', runtime.includes("import { createWebglRestoreScheduler } from '../lib/webglContextRecovery';"));
ok('extension captured while the context is alive', runtime.includes(".getExtension('WEBGL_lose_context');"));
ok('restore requested through the extension', runtime.includes('loseContextExt?.restoreContext();'));
ok('loss opens an episode', runtime.includes('restoreScheduler.contextLost();'));
ok('restore closes the episode', runtime.includes('restoreScheduler.contextRestored();'));
ok('scheduler disposed on cleanup', runtime.includes('restoreScheduler.dispose();'));
ok('audit-fix-2 loss handler kept', runtime.includes("canvas.addEventListener('webglcontextlost', onLost);") && runtime.includes('event.preventDefault();') && runtime.includes('reportWebglContextLost();'));
ok('audit-fix-2 restore handler kept', runtime.includes("canvas.addEventListener('webglcontextrestored', onRestored);") && runtime.includes('reportWebglContextRestored();') && runtime.includes('setGpuRecoveryNonce((n) => n + 1);'));

console.log(`${pass} passed, ${fail} failed`);
console.log(fail === 0 ? 'ALL PASS' : 'FAILURES PRESENT');
process.exit(fail === 0 ? 0 : 1);
