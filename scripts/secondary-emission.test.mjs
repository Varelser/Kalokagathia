// SECONDARY-EMISSION — the secondary emission grammar:
// the document parses and resolves, parents qualify by the
// baked speed / age thresholds and the optional SDF surface
// condition, the plan lands on the bake's pool head with the
// child's remaining life in the age lane, and an empty
// document leaves the bake bit-identical.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'secondary-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.secondary-entry.ts'), `
export { parseSecondaryEmission, resolveSecondaryEmission, secondaryEmissionActive, planSecondarySpawns } from '${ROOT}/lib/gpgpuSecondaryEmission';
export { buildGpgpuInitialData } from '${ROOT}/lib/gpgpuInitialData';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({ entryPoints: [join(ROOT, 'scripts/.secondary-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } };

const base = { ...M.APP_STATE_DEFAULT_GPGPU };
const doc = JSON.stringify({ rules: [{ perParent: 2 }] });

// ── Parse / resolve ──────────────────────────────────────
ok(M.parseSecondaryEmission('') === null, 'empty document parses to null');
ok(M.parseSecondaryEmission('not json') === null, 'invalid JSON parses to null');
ok(M.parseSecondaryEmission('{"rules":[]}') === null, 'no rules parses to null');
ok(M.parseSecondaryEmission('{"rules":[{"sdfMaxDist":-1}]}') === null, 'a negative surface distance is invalid');
{
  const p = M.parseSecondaryEmission(doc);
  ok(p !== null && p.rules.length === 1 && p.rules[0].perParent === 2, 'the document parses with its per-parent count');
}
ok(M.secondaryEmissionActive({ ...base, gpgpuSecondaryEmission: doc }) === true, 'active with a document');
ok(M.secondaryEmissionActive(base) === false, 'inactive by default');
{
  const r = M.resolveSecondaryEmission({ ...base, gpgpuSecondaryEmission: doc });
  ok(r !== null && r.speedMin === 0 && r.ageMin === 0 && r.life === 1 && r.spread === 0.35 && r.sdf === null,
    'resolution reads the numeric keys (defaults) and no SDF while disabled');
}

// ── Planning over synthetic arrays ───────────────────────
{
  const count = 4;
  const pos = new Float32Array([0, 0, 0, 5, 10, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
  const vel = new Float32Array([3, 0, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0]);
  const r = M.resolveSecondaryEmission({ ...base, gpgpuSecondaryEmission: doc, gpgpuSecondarySpeedMin: 2, gpgpuSecondaryAgeMin: 0 });
  const spawns = M.planSecondarySpawns(pos, vel, count, 8, r, 7);
  ok(spawns.length === 4, `only the fast parent qualifies and yields perParent children capped at the pool (got ${spawns.length})`);
  ok(spawns.every((s) => s.age === 7), 'the child age encodes the remaining life (ageMax - life)');
  ok(spawns.every((s) => Math.abs(s.position.x) <= 0.25 && Math.abs(s.position.y) <= 0.25), 'children sit at the parent position plus jitter');
  const r2 = M.resolveSecondaryEmission({ ...base, gpgpuSecondaryEmission: doc, gpgpuSecondaryAgeMin: 6 });
  ok(M.planSecondarySpawns(pos, vel, count, 8, r2, 7).length === 0, 'the age threshold filters the young parent out');
}

// ── The SDF surface condition ────────────────────────────
{
  const count = 2;
  // SDF sphere at origin, size 10: parent 0 sits ON the
  // surface (distance 0), parent 1 sits at the centre.
  const pos = new Float32Array([10, 0, 0, 0, 0, 0, 0, 0]);
  const vel = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0]);
  const cfg = {
    ...base,
    gpgpuSecondaryEmission: JSON.stringify({ rules: [{ perParent: 1, sdfMaxDist: 0.5 }] }),
    gpgpuSdfEnabled: true, gpgpuSdfShape: 'sphere', gpgpuSdfX: 0, gpgpuSdfY: 0, gpgpuSdfZ: 0, gpgpuSdfSize: 10,
  };
  const spawns = M.planSecondarySpawns(pos, vel, count, 8, M.resolveSecondaryEmission(cfg), 3);
  ok(spawns.length === 1 && Math.abs(spawns[0].position.x - 10) <= 0.25, 'only the on-surface parent spawns under the surface condition');
  const off = { ...cfg, gpgpuSdfEnabled: false };
  ok(M.planSecondarySpawns(pos, vel, count, 8, M.resolveSecondaryEmission(off), 3).length === 0,
    'a surface rule never matches while the SDF collider is disabled');
}

// ── Bake consumption ─────────────────────────────────────
{
  const TEX = 16; const COUNT = TEX * TEX;
  const legacy = M.buildGpgpuInitialData(TEX, 10, 'sphere', 11, 8, null, null);
  const resolved = M.resolveSecondaryEmission({ ...base, gpgpuSecondaryEmission: doc });
  const plan = M.planSecondarySpawns(legacy.posData, legacy.velData, COUNT, 8, resolved, 11);
  ok(plan.length > 0, 'the plan is non-empty over a real bake (fixture)');
  const baked = M.buildGpgpuInitialData(TEX, 10, 'sphere', 11, 8, null, { secondary: resolved });
  let headOk = true;
  for (let i = 0; i < plan.length; i++) {
    const s = plan[i];
    if (baked.posData[i * 4] !== Math.fround(s.position.x) || baked.posData[i * 4 + 3] !== Math.fround(s.age)) headOk = false;
    if (baked.velData[i * 4] !== Math.fround(s.velocity.x)) headOk = false;
  }
  ok(headOk, 'the pool head carries the secondary spawns (position, life-age, velocity)');
  let restSame = true;
  for (let i = plan.length; i < COUNT; i++) {
    for (let k = 0; k < 4; k++) {
      if (baked.posData[i * 4 + k] !== legacy.posData[i * 4 + k]) restSame = false;
      if (baked.velData[i * 4 + k] !== legacy.velData[i * 4 + k]) restSame = false;
    }
  }
  ok(restSame, 'particles beyond the plan are bit-identical to the legacy bake');
  const noDoc = M.buildGpgpuInitialData(TEX, 10, 'sphere', 11, 8, null, { secondary: null });
  let allSame = true;
  for (let i = 0; i < COUNT * 4; i++) {
    if (noDoc.posData[i] !== legacy.posData[i] || noDoc.velData[i] !== legacy.velData[i]) allSame = false;
  }
  ok(allSame, 'a null resolution leaves the bake bit-identical');
}

// ── Wiring gate pins (revision) ──────────────────────────
// The bake's emit options are built only while the gate
// condition stands; the secondary grammar must be one of
// the gate's terms, or a scene authoring only the secondary
// document would bake with null options and never consume.
{
  const { readFileSync } = await import('node:fs');
  const runtimeSrc = readFileSync(join(ROOT, 'components/useGpgpuRuntime.ts'), 'utf8');
  const gateStart = runtimeSrc.indexOf("=== 'light' || emitterTransformActive");
  ok(gateStart >= 0, 'the bake gate condition is present in the runtime');
  const gateBlock = runtimeSrc.slice(gateStart, runtimeSrc.indexOf('? {', gateStart));
  ok(gateBlock.includes('secondaryEmissionActive(config)'), 'the gate condition includes the secondary active term');
  ok(gateBlock.includes('crowdPopulateActive(config)'), 'the gate condition still includes the crowd term');
  ok(runtimeSrc.includes('secondary: secondaryEmissionActive(config)'), 'the options carry the resolved secondary grammar');
}

console.log(`secondary-emission: ${pass} PASS / ${fail} FAIL`);
process.exit(fail > 0 ? 1 : 0);
