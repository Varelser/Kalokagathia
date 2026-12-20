// flicker-dynres-fix dedicated test: the DynRes session lock
// (Plan A) and the session DPR store (Plan B) from the
// 2026-12-20 flicker fix in lib/dynres.ts.
//
// The defect (measured in the round-3/round-4 flicker
// investigation): on a machine whose frame time sits permanently
// above the slow threshold, the DynRes loop walked the DPR down
// step by step to the range floor (the user's real profile had
// settled values of 1.0 — the floor — for all four signatures),
// and every boot / signature switch re-ran "start at the range
// maximum, then apply the settled floor value". Each application
// reallocates the canvas and every render target; combined with
// R3F re-applying the dpr RANGE prop on config-driven re-renders
// (stomping the controller's value back to the maximum, which the
// controller then re-asserted), the view flickered continuously.
//
// Plan A: the first determination fixes the session DPR; later
// adaptations are learning only (persisted for the next launch).
// Plan B: the determined value is published to a session store
// and AppScene uses it AS the Canvas dpr prop, so a prop
// re-application sets the value already applied.
//
// (a) source pins for the wiring claims;
// (b) fresh-environment learning still works: the loop's first
//     decision applies — and locks the session;
// (c) after the lock, sustained slow frames never apply again,
//     while learning keeps tracking down to the floor;
// (d) a restored settled value, locked at construction (the
//     component's mount path), never moves under load;
// (e) retarget before the lock still applies a restored settled
//     value at once (first determination via a switch);
// (f) retarget after the lock does NOT apply the new signature's
//     settled value — it only reseeds learning;
// (g) the range still clamps a locked DPR (outer contract);
// (h) a fast-environment first decision (step UP) applies once
//     and locks, exactly like a step down;
// (i) the session store publishes once per distinct value and
//     honours unsubscribe;
// (j) the settled-value storage round-trips (the persistence
//     path Plan A's learning writes through).
import { build } from 'esbuild';
import fs from 'node:fs';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.flicker-dynres-bundle-${process.pid}.mjs`);
const read = (rel) => fs.readFileSync(join(ROOT, rel), 'utf8');
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures++;
};

await build({
  stdin: {
    contents: `
      export {
        DynResController,
        DYNRES_PERIOD_FRAMES,
        loadDynResSettled,
        saveDynResSettled,
        getDynResSessionDpr,
        publishDynResSessionDpr,
        subscribeDynResSessionDpr,
      } from './lib/dynres.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: BUNDLE,
});
const {
  DynResController,
  DYNRES_PERIOD_FRAMES,
  loadDynResSettled,
  saveDynResSettled,
  getDynResSessionDpr,
  publishDynResSessionDpr,
  subscribeDynResSessionDpr,
} = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// Feed one full measurement period of constant frame time and
// collect every value feed() asks to apply.
const feedPeriod = (core, ms) => {
  const applied = [];
  for (let i = 0; i < DYNRES_PERIOD_FRAMES; i++) {
    const v = core.feed(ms);
    if (v !== null) applied.push(v);
  }
  return applied;
};
const feedPeriods = (core, ms, n) => {
  const applied = [];
  for (let p = 0; p < n; p++) applied.push(...feedPeriod(core, ms));
  return applied;
};

// (a) source pins ------------------------------------------------------------
{
  const dynres = read('lib/dynres.ts');
  check('a1 dynres.ts defines the session lock', dynres.includes('lockSession()') && dynres.includes('sessionLocked'));
  check('a2 dynres.ts exposes learnedDpr', dynres.includes('get learnedDpr()'));
  check(
    'a3 dynres.ts defines the session DPR store',
    dynres.includes('export function getDynResSessionDpr') &&
      dynres.includes('export function publishDynResSessionDpr') &&
      dynres.includes('export function subscribeDynResSessionDpr'),
  );
  const ctrl = read('components/DynResController.tsx');
  check(
    'a4 controller locks on a restored settled value and publishes applications',
    ctrl.includes('core.lockSession()') && ctrl.includes('publishDynResSessionDpr'),
  );
  check('a5 controller persists locked learning via learnedDpr', ctrl.includes('core.learnedDpr'));
  const scene = read('components/AppScene.tsx');
  check(
    'a6 AppScene subscribes to the session store',
    scene.includes('useSyncExternalStore(subscribeDynResSessionDpr, getDynResSessionDpr'),
  );
  check(
    'a7 Canvas dpr prop prefers the published session DPR when the controller is enabled',
    scene.includes('dpr={(dynResEnabled ? sessionDpr : null) ?? adaptiveDpr}'),
  );
  const rig = read('components/AppSceneCameraRig.tsx');
  check(
    'a8 adaptive range caps are unchanged (the reachable ceiling is not lowered)',
    rig.includes('Math.min(1.1, maxDpr)') && rig.includes('Math.min(1.25, maxDpr)') && rig.includes('Math.min(1.35, maxDpr)'),
  );
}

// (b)+(c) fresh environment: first decision applies and locks;
// sustained load never applies again, learning reaches the floor.
{
  const core = new DynResController([1, 1.5], 1.5);
  check('b1 fresh core starts unlocked at the range maximum', !core.sessionLocked && core.applied === 1.5);
  const warm = feedPeriods(core, 25, 2); // warmup periods: no decisions
  check('b2 warmup periods apply nothing', warm.length === 0, JSON.stringify(warm));
  const first = feedPeriods(core, 25, 2); // two consecutive slow periods -> one downgrade
  check('b3 the first decision applies exactly once (1.5 -> 1.16)', first.length === 1 && first[0] === 1.16, JSON.stringify(first));
  check('b4 the first decision locks the session', core.sessionLocked && core.applied === 1.16);
  const later = feedPeriods(core, 25, 8); // sustained heavy load
  check('c1 after the lock, sustained slow frames apply nothing', later.length === 0, JSON.stringify(later));
  check('c2 the applied DPR never moves after the lock', core.applied === 1.16, String(core.applied));
  check('c3 learning kept tracking down to the range floor', core.learnedDpr === 1.0, String(core.learnedDpr));
}

// (d) restored settled value locked at construction (mount path).
{
  const core = new DynResController([1, 1.5], 1.0); // settled floor value
  core.lockSession(); // what the component does when a settled value exists
  const applied = feedPeriods(core, 25, 10);
  check('d1 a locked settled floor value never moves under load', applied.length === 0 && core.applied === 1.0, JSON.stringify(applied));
}

// (e) retarget before the lock: a restored settled value applies at once.
{
  const core = new DynResController([1, 1.5], 1.5);
  core.retarget([1, 2], 1.32);
  check('e1 unlocked retarget applies the restored settled value', core.applied === 1.32, String(core.applied));
  core.lockSession(); // the component locks when it applies it (first determination)
  const applied = feedPeriods(core, 25, 6);
  check('e2 after that determination the session is fixed', applied.length === 0 && core.applied === 1.32, JSON.stringify(applied));
}

// (f) retarget after the lock: settled value reseeds learning only.
{
  const core = new DynResController([1, 1.5], 1.0);
  core.lockSession();
  core.retarget([1, 2], 1.32);
  check('f1 locked retarget does not move the applied DPR', core.applied === 1.0, String(core.applied));
  check('f2 locked retarget reseeds learning from the settled value', core.learnedDpr === 1.32, String(core.learnedDpr));
  check('f3 the lock survives the retarget', core.sessionLocked);
  const applied = feedPeriods(core, 25, 6);
  check('f4 no application follows a locked retarget', applied.length === 0 && core.applied === 1.0, JSON.stringify(applied));
}

// (g) the range still clamps a locked DPR.
{
  const core = new DynResController([1, 1.5], 1.5);
  core.lockSession();
  core.retarget([1, 1.2], null);
  check('g1 a new range maximum clamps the locked DPR', core.applied === 1.2, String(core.applied));
  const core2 = new DynResController([1, 1.5], 1.0);
  core2.lockSession();
  core2.retarget([1.3, 2], null);
  check('g2 a new range minimum clamps the locked DPR', core2.applied === 1.3, String(core2.applied));
}

// (h) fast environment: the first step UP applies once and locks.
{
  const core = new DynResController([1, 1.5], 1.0);
  const warm = feedPeriods(core, 8, 2);
  const decisions = feedPeriods(core, 8, 4); // good periods must exceed the wait (3)
  check('h1 warmup applies nothing on the fast path either', warm.length === 0, JSON.stringify(warm));
  check('h2 the first step-up decision applies exactly once (1.0 -> 1.15)', decisions.length === 1 && decisions[0] === 1.15, JSON.stringify(decisions));
  check('h3 the step-up decision locks the session', core.sessionLocked && core.applied === 1.15);
  const later = feedPeriods(core, 8, 12);
  check('h4 no further application while fast frames continue', later.length === 0 && core.applied === 1.15, JSON.stringify(later));
  check('h5 learning keeps rising toward the range maximum', core.learnedDpr === 1.5, String(core.learnedDpr));
}

// (i) session DPR store (Plan B).
{
  check('i1 the store starts unpublished', getDynResSessionDpr() === null);
  let fires = 0;
  const unsubscribe = subscribeDynResSessionDpr(() => {
    fires++;
  });
  publishDynResSessionDpr(1.28);
  check('i2 the first publication lands and notifies once', getDynResSessionDpr() === 1.28 && fires === 1, `${getDynResSessionDpr()}/${fires}`);
  publishDynResSessionDpr(1.28);
  check('i3 republishing the same value does not notify again', fires === 1, String(fires));
  publishDynResSessionDpr(1.0);
  check('i4 a new value lands and notifies', getDynResSessionDpr() === 1.0 && fires === 2, `${getDynResSessionDpr()}/${fires}`);
  unsubscribe();
  publishDynResSessionDpr(1.1);
  check('i5 after unsubscribe no notification, value still lands', getDynResSessionDpr() === 1.1 && fires === 2, `${getDynResSessionDpr()}/${fires}`);
}

// (j) settled-value storage round-trip.
{
  const mem = new Map();
  const fake = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
  };
  saveDynResSettled('balanced|s0.5|g0', 1.0, fake);
  const loaded = loadDynResSettled(fake);
  check('j1 a learned value persists and reloads', loaded['balanced|s0.5|g0'] === 1.0, JSON.stringify(loaded));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
