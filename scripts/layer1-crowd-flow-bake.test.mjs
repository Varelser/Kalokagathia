// CROWD-FLOW stage 2 (bake consumption) — the populate
// plan reaches the bake: the pool's first spawns take the
// plan's position and velocity exactly, every other
// particle (and every age) stays bit-identical to the
// legacy bake, the plan is cut at the pool size, and the
// runtime wiring stands the supply only while the unit is
// active.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'crowd-bake-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.crowd-bake-entry.ts'), `
export { planCrowdPopulate, crowdPopulateActive, serializeCrowdPopulate } from '${ROOT}/lib/gpgpuCrowdFlow';
export { buildGpgpuInitialData } from '${ROOT}/lib/gpgpuInitialData';
export { buildAssetArcTable } from '${ROOT}/lib/gpgpuPathAssets';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({ entryPoints: [join(ROOT, 'scripts/.crowd-bake-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } };

const mkPath = (points) => {
  const { cum, total } = M.buildAssetArcTable(points);
  return { name: 'p', points, closed: false, cum, total };
};
const straight = mkPath([{ x: -40, y: 0, z: 0 }, { x: 40, y: 0, z: 0 }]);
const TEX = 16;
const COUNT = TEX * TEX;
const config = {
  ...M.APP_STATE_DEFAULT_GPGPU,
  gpgpuCrowdFlowEnabled: true,
  gpgpuCrowdFlowStrength: 1,
  gpgpuCrowdPopulate: M.serializeCrowdPopulate([{ entryPath: 0, flowPath: 0, density: 0.1, speed: 3, spread: 1 }]),
};
const plan = M.planCrowdPopulate(config, [straight], 11);
ok(plan.length === 8, `the plan spawns density x length spawns (got ${plan.length})`);

const legacy = M.buildGpgpuInitialData(TEX, 10, 'sphere', 11, 8, null, null);
const baked = M.buildGpgpuInitialData(TEX, 10, 'sphere', 11, 8, null, { crowdSpawns: plan });

// ── The planned particles carry the plan ─────────────────
{
  let exact = true;
  for (let i = 0; i < plan.length; i++) {
    const s = plan[i];
    // posData / velData are Float32Array: the stored value
    // is the plan value rounded to float32, so the exact
    // comparison runs through Math.fround.
    if (baked.posData[i * 4] !== Math.fround(s.position.x) || baked.posData[i * 4 + 1] !== Math.fround(s.position.y) || baked.posData[i * 4 + 2] !== Math.fround(s.position.z)) exact = false;
    if (baked.velData[i * 4] !== Math.fround(s.velocity.x) || baked.velData[i * 4 + 1] !== Math.fround(s.velocity.y) || baked.velData[i * 4 + 2] !== Math.fround(s.velocity.z)) exact = false;
  }
  ok(exact, 'the first spawns take the plan position and velocity exactly');
  ok(plan.some((s) => Math.abs(s.velocity.x) > 0.5), 'the plan velocity follows the flow (non-trivial fixture)');
}

// ── Everything else is bit-identical ─────────────────────
{
  let restSame = true;
  for (let i = plan.length; i < COUNT; i++) {
    for (let k = 0; k < 4; k++) {
      if (baked.posData[i * 4 + k] !== legacy.posData[i * 4 + k]) restSame = false;
      if (baked.velData[i * 4 + k] !== legacy.velData[i * 4 + k]) restSame = false;
    }
  }
  ok(restSame, 'particles beyond the plan are bit-identical to the legacy bake');
  let agesSame = true;
  for (let i = 0; i < plan.length; i++) {
    if (baked.posData[i * 4 + 3] !== legacy.posData[i * 4 + 3]) agesSame = false;
    if (baked.velData[i * 4 + 3] !== legacy.velData[i * 4 + 3]) agesSame = false;
  }
  ok(agesSame, 'planned particles keep their legacy age and phase (no draws added)');
}

// ── Determinism, cutting, empty ──────────────────────────
{
  const again = M.buildGpgpuInitialData(TEX, 10, 'sphere', 11, 8, null, { crowdSpawns: plan });
  ok(again.posData.every((v, i) => v === baked.posData[i]) && again.velData.every((v, i) => v === baked.velData[i]), 'the crowd bake is deterministic');
  const long = Array.from({ length: COUNT + 50 }, (_, i) => ({ position: { x: i, y: 0, z: 0 }, velocity: { x: 0, y: 1, z: 0 }, entryIndex: 0 }));
  const cut = M.buildGpgpuInitialData(TEX, 10, 'sphere', 11, 8, null, { crowdSpawns: long });
  ok(cut.posData[(COUNT - 1) * 4] === COUNT - 1 && cut.velData[(COUNT - 1) * 4 + 1] === 1, 'a plan longer than the pool is cut at the pool size');
  const empty = M.buildGpgpuInitialData(TEX, 10, 'sphere', 11, 8, null, { crowdSpawns: [] });
  ok(empty.posData.every((v, i) => v === legacy.posData[i]), 'an empty plan reproduces the legacy bake');
  const off = M.buildGpgpuInitialData(TEX, 10, 'sphere', 11, 8, null, { crowdSpawns: null });
  ok(off.posData.every((v, i) => v === legacy.posData[i]) && off.velData.every((v, i) => v === legacy.velData[i]), 'a null plan reproduces the legacy bake');
}

// ── Wiring pins ──────────────────────────────────────────
{
  const runtime = readFileSync(join(ROOT, 'components/useGpgpuRuntime.ts'), 'utf8');
  // re-pinned by MODULE-STACK (2026-12-06): the bake-need gate now wraps
  // every term in its module-stack stage guard, so the crowd term reads
  // (stageOn('crowd') && crowdPopulateActive(config)); with no stack the
  // guard is true and the term stands exactly while the unit is active —
  // the pin follows the wrapped form only, the assertion is unchanged.
  ok(runtime.includes("|| (stageOn('crowd') && crowdPopulateActive(config))"), 'the bake options stand while the unit is active');
  ok(runtime.includes('planCrowdPopulate(config, resolvePathAsset(config).paths, config.gpgpuSeed)'), 'the runtime plans over the resolved path asset with the bake seed');
  ok(M.crowdPopulateActive(config) === true && M.crowdPopulateActive({ ...config, gpgpuCrowdFlowEnabled: false }) === false, 'the active predicate follows the keys');
}

console.log(`crowd-flow-bake: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
