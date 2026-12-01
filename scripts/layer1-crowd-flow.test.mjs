// Layer-1 test: crowd unit 1 (flow field and generation)
// — the field generated from a straight path points along
// it with a distance falloff; the sampler agrees; the
// populate definition parses tolerantly; the plan is
// deterministic, flow-aligned, and empty while disabled.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'crowd-flow-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.crowd-flow-entry.ts'), `
export {
  buildCrowdFlowField, sampleCrowdFlow, parseCrowdPopulate, serializeCrowdPopulate,
  planCrowdPopulate, crowdPopulateActive,
} from '${ROOT}/lib/gpgpuCrowdFlow';
export { buildAssetArcTable } from '${ROOT}/lib/gpgpuPathAssets';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.crowd-flow-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

const mkPath = (points) => {
  const { cum, total } = M.buildAssetArcTable(points);
  return { name: 'p', points, closed: false, cum, total };
};
const straight = mkPath([{ x: -1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }]);

// ── Field ──────────────────────────────────────────────
{
  const field = M.buildCrowdFlowField(straight, 16, 0.5);
  const onPath = M.sampleCrowdFlow(field, 0, 0, 0);
  ok(near(onPath.dx, 1) && near(onPath.dy, 0) && near(onPath.dz, 0), 'on the path the flow follows its tangent');
  // The grid quantises the peak: at resolution 16 the path
  // lies between cell centres (~0.088 away in y/z), so the
  // sampled peak is ~0.82 rather than 1.
  ok(onPath.strength > 0.75, 'on the path the strength is at its peak');
  const far = M.sampleCrowdFlow(field, 0, 0.95, 0);
  ok(far.strength === 0, 'beyond the radius the strength is zero');
  const mid = M.sampleCrowdFlow(field, 0, 0.25, 0);
  ok(mid.strength > 0 && mid.strength < onPath.strength, 'the strength falls off with distance');
  const empty = M.buildCrowdFlowField(mkPath([{ x: 0, y: 0, z: 0 }]), 8, 0.5);
  ok(M.sampleCrowdFlow(empty, 0, 0, 0).strength === 0, 'a degenerate path generates an empty field');
}

// ── Populate definition ────────────────────────────────
{
  const entries = M.parseCrowdPopulate('[{"entryPath":0,"flowPath":1,"density":40,"speed":2,"spread":0.1},{"bad":true},42]');
  ok(entries.length === 2 && entries[0].density === 40 && entries[1].entryPath === 0,
    'the definition parses tolerantly (a shapeless object resolves to defaults, non-objects drop)');
  ok(M.parseCrowdPopulate('not json').length === 0 && M.parseCrowdPopulate('').length === 0, 'malformed or empty definitions parse to none');
  const round = M.parseCrowdPopulate(M.serializeCrowdPopulate(entries));
  ok(JSON.stringify(round) === JSON.stringify(entries), 'the definition round-trips through serialization');
}

// ── Plan ───────────────────────────────────────────────
{
  const d = M.APP_STATE_DEFAULT_GPGPU;
  ok(d.gpgpuCrowdFlowEnabled === false && d.gpgpuCrowdFlowStrength === 1 && d.gpgpuCrowdPopulate === '', 'the defaults are off / 1 / empty');
  const cfg = {
    gpgpuCrowdFlowEnabled: true,
    gpgpuCrowdFlowStrength: 1,
    gpgpuCrowdPopulate: '[{"entryPath":0,"flowPath":0,"density":10,"speed":2,"spread":0.02}]',
  };
  const plan = M.planCrowdPopulate(cfg, [straight], 7);
  ok(plan.length === 20, 'density x entry length spawns are planned (10 x 2 = 20)');
  ok(plan.every((s) => Math.abs(s.position.y) <= 0.02 + 1e-9 && Math.abs(s.position.z) <= 0.02 + 1e-9),
    'spawns stay within the spread of the entry path');
  ok(plan.every((s) => s.velocity.x > 1.5 && Math.abs(s.velocity.y) < 0.6 && Math.abs(s.velocity.z) < 0.6),
    'initial velocities follow the flow (speed 2 along +X, damped only by the field falloff)');
  const again = M.planCrowdPopulate(cfg, [straight], 7);
  ok(JSON.stringify(plan) === JSON.stringify(again), 'the plan is deterministic for a fixed seed');
  const other = M.planCrowdPopulate(cfg, [straight], 8);
  ok(JSON.stringify(plan) !== JSON.stringify(other), 'a different seed gives a different plan');
  ok(M.planCrowdPopulate({ ...cfg, gpgpuCrowdFlowEnabled: false }, [straight], 7).length === 0,
    'while the flow is disabled the plan is empty');
  ok(M.planCrowdPopulate({ ...cfg, gpgpuCrowdPopulate: '[{"entryPath":5,"flowPath":0,"density":10,"speed":1,"spread":0}]' }, [straight], 7).length === 0,
    'an entry pointing at a missing path plans nothing');
  ok(M.crowdPopulateActive(cfg) && !M.crowdPopulateActive(d), 'the active predicate follows the switch and the definition');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
