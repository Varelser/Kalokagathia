// Layer-1 test: same-system spawn (SPAWN) — the planner
// that births children into the main pool's free slots:
// the foundation free list is the supply (a full pool
// births nothing and counts the unborn), the three caps
// stop by their own causes, generations deepen by one per
// birth, deaths recycle slots, and the whole plan is a
// deterministic function of the trigger set, the pool
// state and the seed.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'spawn-kin-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.spawn-kin-entry.ts'), `
export {
  clampSpawnKinMaxTotal, clampSpawnKinPerTrigger, clampSpawnKinMaxGeneration,
  spawnKinActive, spawnKinHash01, composeSpawnKinChildVelocity,
  resolveSpawnKinCaps, SpawnKinPlanner,
} from '${ROOT}/lib/gpgpuSpawnKin';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.spawn-kin-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const D = M.APP_STATE_DEFAULT_GPGPU;

// ── Registration + predicate ───────────────────────────
ok(D.gpgpuSpawnKinEnabled === false && D.gpgpuSpawnKinMaxTotal === 4096
  && D.gpgpuSpawnKinPerTrigger === 4 && D.gpgpuSpawnKinMaxGeneration === 1,
  'the defaults register the four keys (off, 4096 / 4 / 1)');
ok(M.spawnKinActive(D) === false, 'the mechanism is off at the defaults');
ok(M.spawnKinActive({ ...D, gpgpuSpawnKinEnabled: true }) === true, 'enabled with a positive total cap stands');
ok(M.spawnKinActive({ ...D, gpgpuSpawnKinEnabled: true, gpgpuSpawnKinMaxTotal: 0 }) === false, 'a zero total cap never stands');
ok(M.clampSpawnKinPerTrigger(0) === 1 && M.clampSpawnKinPerTrigger(100) === 64
  && M.clampSpawnKinMaxGeneration(-1) === 0 && M.clampSpawnKinMaxTotal(-5) === 0,
  'the clamps bound the caps');

// ── Planner: supply, unborn, determinism ───────────────
const CAPS = { maxTotal: 100, perTrigger: 4, maxGeneration: 1 };
const aliveExcept = (cap, free) => Array.from({ length: cap }, (_, i) => i).filter((i) => !free.includes(i));
const parentAt = (x) => new Map([[0, { position: [x, 0, 0], velocity: [1, 0, 0] }]]);
{
  const p = new M.SpawnKinPlanner(16, aliveExcept(16, [3, 7]));
  ok(p.freeCount === 2 && p.aliveCount === 14, 'the planner starts from the pool state (2 free of 16)');
  const plan = p.planBirths([{ parentIndex: 0, count: 4 }], parentAt(2), CAPS, 42);
  ok(plan.births.length === 2 && plan.unborn === 2, 'a full pool births only into free slots and counts the unborn');
  ok(plan.births.map((b) => b.slot).join(',') === '3,7', 'births take the free slots in the free-list order');
  ok(plan.births.every((b) => b.generation === 1 && b.parentIndex === 0), 'children are generation parent+1');
  ok(plan.births[0].position.join(',') === '2,0,0', 'the child is born at the parent position');
  const h3 = [M.spawnKinHash01(42, 0, 0, 11) - 0.5, M.spawnKinHash01(42, 0, 0, 23) - 0.5, M.spawnKinHash01(42, 0, 0, 37) - 0.5];
  const expected = M.composeSpawnKinChildVelocity([1, 0, 0], h3, M.spawnKinHash01(42, 0, 0, 53));
  ok(plan.births[0].velocity.every((v, i) => Math.abs(v - expected[i]) < 1e-12), 'the child velocity is the parent velocity plus the hashed burst');
  const p2 = new M.SpawnKinPlanner(16, aliveExcept(16, [3, 7]));
  const plan2 = p2.planBirths([{ parentIndex: 0, count: 4 }], parentAt(2), CAPS, 42);
  ok(JSON.stringify(plan2) === JSON.stringify(plan), 'the same state, triggers and seed plan identically (determinism)');
  const p3 = new M.SpawnKinPlanner(16, aliveExcept(16, [3, 7]));
  const plan3 = p3.planBirths([{ parentIndex: 0, count: 4 }], parentAt(2), CAPS, 43);
  ok(plan3.births[0].velocity.join() !== plan.births[0].velocity.join(), 'a different seed bursts differently');
}

// ── Caps stop by their own causes ──────────────────────
{
  const p = new M.SpawnKinPlanner(16, aliveExcept(16, [3, 7, 9, 11]));
  const plan = p.planBirths([{ parentIndex: 0, count: 10 }], parentAt(0), CAPS, 1);
  ok(plan.births.length === 4 && plan.cappedPerTrigger === 6, 'the per-trigger cap clamps and counts the excess');
}
{
  const p = new M.SpawnKinPlanner(16, aliveExcept(16, [3, 7, 9, 11]));
  const plan = p.planBirths([{ parentIndex: 0, count: 4 }], parentAt(0), { ...CAPS, maxTotal: 1 }, 1);
  ok(plan.births.length === 1 && plan.cappedTotal === 3 && p.totalBorn === 1, 'the total cap stops the scene budget');
}
{
  const p = new M.SpawnKinPlanner(16, aliveExcept(16, [3, 7, 9, 11]));
  const plan = p.planBirths([{ parentIndex: 0, count: 2 }], parentAt(0), { ...CAPS, maxGeneration: 0 }, 1);
  ok(plan.births.length === 0 && plan.cappedGeneration === 2, 'generation depth 0 stops every birth');
  const plan2 = p.planBirths([{ parentIndex: 0, count: 1 }], parentAt(0), CAPS, 1);
  const childSlot = plan2.births[0].slot;
  const states = new Map([[childSlot, { position: [0, 0, 0], velocity: [0, 0, 0] }]]);
  const plan3 = p.planBirths([{ parentIndex: childSlot, count: 1 }], states, CAPS, 1);
  ok(plan3.births.length === 0 && plan3.cappedGeneration === 1, 'a generation-1 child cannot birth at depth cap 1');
}

// ── Deaths recycle; trigger order does not matter ──────
{
  const p = new M.SpawnKinPlanner(8, aliveExcept(8, []));
  const full = p.planBirths([{ parentIndex: 0, count: 1 }], parentAt(0), CAPS, 5);
  ok(full.unborn === 1 && p.freeCount === 0, 'a completely full pool births nothing');
  p.noteDeaths([5]);
  ok(p.freeCount === 1, 'a death returns its slot to the supply');
  const plan = p.planBirths([{ parentIndex: 0, count: 1 }], parentAt(0), CAPS, 5);
  ok(plan.births.length === 1 && plan.births[0].slot === 5, 'the recycled slot is the next birthplace');
}
{
  const states = new Map([
    [0, { position: [0, 0, 0], velocity: [0, 0, 0] }],
    [1, { position: [1, 0, 0], velocity: [0, 0, 0] }],
  ]);
  const a = new M.SpawnKinPlanner(16, aliveExcept(16, [3, 7]));
  const b = new M.SpawnKinPlanner(16, aliveExcept(16, [3, 7]));
  const pa = a.planBirths([{ parentIndex: 0, count: 1 }, { parentIndex: 1, count: 1 }], states, CAPS, 7);
  const pb = b.planBirths([{ parentIndex: 1, count: 1 }, { parentIndex: 0, count: 1 }], states, CAPS, 7);
  ok(JSON.stringify(pa) === JSON.stringify(pb), 'the plan depends on the trigger set, not the arrival order');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
