// UNIFICATION stage 2 — unified execution: the profile
// resolver, the goals GPU supply packing, and the Jacobi
// twins' convergence (the GPU form's semantics).
import { build } from 'esbuild';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.ue-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'ue-')), 'bundle.mjs');
writeFileSync(ENTRY, `
export { resolveProfileFamilies } from ${JSON.stringify(join(ROOT, 'lib/solverFamilyRegistry.ts'))};
export { xpbdGoalsLive, buildXpbdGoalsGpuSupply, simulateXpbdGoalsLambdaPass, simulateXpbdGoalsApplyPass } from ${JSON.stringify(join(ROOT, 'lib/xpbdGoalsGpuSupply.ts'))};
export { serializeXpbdGoals } from ${JSON.stringify(join(ROOT, 'lib/xpbdGoals.ts'))};
export { SIM_XPBD_GOALS_LAMBDA_FRAG, SIM_XPBD_GOALS_APPLY_FRAG } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderXpbdGoals.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

// Profile resolution.
{
  ok(M.resolveProfileFamilies('') === null, 'empty profile: legacy execution (null)');
  ok(M.resolveProfileFamilies('no-such-profile') === null, 'unknown profile: legacy execution (null)');
  const goals = M.resolveProfileFamilies('goals-only');
  ok(!!goals && goals.has('xpbd-goals') && !goals.has('vellum-mesh'), 'goals-only bundles xpbd-goals alone');
  const unified = M.resolveProfileFamilies('unified-cloth-tet');
  ok(!!unified && unified.has('vellum-mesh') && unified.has('vellum-tet') && !unified.has('xpbd-goals'), 'unified-cloth-tet bundles mesh + tet');
}

// Goals supply packing (texSize 16, pool 256).
const goalsText = M.serializeXpbdGoals([
  { id: 'd1', kind: 'distance', indices: [0, 5], target: 3, compliance: 0 },
  { id: 'a1', kind: 'anchor', indices: [7], target: 0, targetPos: [1, 2, 3], compliance: 0.001 },
]);
const cfg = { gpgpuVellumEnabled: true, gpgpuVellumSolverMode: 'xpbd', gpgpuXpbdGoals: goalsText, gpgpuSolverProfile: '' };
{
  ok(M.xpbdGoalsLive(cfg), 'goals live with vellum + xpbd + authoring');
  ok(!M.xpbdGoalsLive({ ...cfg, gpgpuXpbdGoals: '' }), 'no authoring: not live');
  const s = M.buildXpbdGoalsGpuSupply(cfg, 16);
  ok(!!s && s.goalCount === 2, 'supply builds with two goals');
  ok(s.goalData[0] === 0 && s.goalData[1] === 5, 'goal texture carries the indices');
  ok(s.paramData[0] === 3 && s.paramData[2] === 0 && s.paramData[3] === 2, 'distance param packing (target, kind 0, count 2)');
  ok(s.paramData[4 + 2] === 3 && s.paramData[4 + 3] === 1, 'anchor param packing (kind 3, count 1)');
  ok(s.anchorData[4] === 1 && s.anchorData[5] === 2 && s.anchorData[6] === 3, 'anchor texture carries the target position');
  // Adjacency: particle 5 has exactly one slot naming
  // goal 0 at corner 1.
  let found = 0;
  for (let slot = 0; slot < s.maxGoalDegree; slot++) {
    const o = (0 + (5 + slot * 16)) * 4; // row 0 of the adjacency texture (offset written in general form; avoids an erasing-op literal)
    if (s.adjData[o] === 1 && s.adjData[o + 1] === 1) found++;
  }
  ok(found === 1 && s.maxGoalDegree === 1, 'adjacency names (goal 0, corner 1) for particle 5');
  const bad = M.buildXpbdGoalsGpuSupply({ ...cfg, gpgpuXpbdGoals: M.serializeXpbdGoals([{ id: 'x', kind: 'distance', indices: [0, 9999], target: 1, compliance: 0 }]) }, 16);
  ok(bad === null, 'a goal outside the pool rejects the supply');
}

// Jacobi twins: a distance goal converges.
{
  const goals = [{ id: 'd', kind: 'distance', indices: [0, 1], target: 3, compliance: 0 }];
  const pos = new Float32Array([0, 0, 0, 10, 0, 0]);
  const invMass = new Float32Array([1, 1]);
  let cur = pos;
  let prevDist = 10;
  let monotone = true;
  for (let it = 0; it < 80; it++) {
    const lambdas = M.simulateXpbdGoalsLambdaPass({ goals, pos: cur, invMass, dtSub: 1 / 60 });
    cur = M.simulateXpbdGoalsApplyPass({ goals, lambdas, pos: cur, invMass });
    const d = Math.hypot(cur[3] - cur[0], cur[4] - cur[1], cur[5] - cur[2]);
    if (d > prevDist + 1e-9 && prevDist > 3) monotone = false;
    prevDist = d;
  }
  ok(Math.abs(prevDist - 3) < 0.05, 'distance goal converges to its target under the Jacobi twins', String(prevDist));
  ok(monotone, 'distance shrinks monotonically while above target');
}

// Jacobi twins: an anchor goal pulls its particle in.
{
  const goals = [{ id: 'a', kind: 'anchor', indices: [0], target: 0, targetPos: [0, 0, 0], compliance: 0 }];
  const pos = new Float32Array([4, 0, 0]);
  const invMass = new Float32Array([1]);
  let cur = pos;
  for (let it = 0; it < 40; it++) {
    const lambdas = M.simulateXpbdGoalsLambdaPass({ goals, pos: cur, invMass, dtSub: 1 / 60 });
    cur = M.simulateXpbdGoalsApplyPass({ goals, lambdas, pos: cur, invMass });
  }
  ok(Math.hypot(cur[0], cur[1], cur[2]) < 0.2, 'anchor goal pulls the particle to the target position', String(cur[0]));
}

// Shader strings carry the four evaluations.
{
  ok(M.SIM_XPBD_GOALS_LAMBDA_FRAG.includes('xpbdGoalEvaluate'), 'lambda shader evaluates goals through the shared form');
  ok(M.SIM_XPBD_GOALS_LAMBDA_FRAG.includes('xpbdDeltaLambda(c, 0.0, alphaTilde, denom)'), 'lambda shader carries the Δλ form');
  ok(M.SIM_XPBD_GOALS_APPLY_FRAG.includes('xpbdGoalCornerGrad(adj.g, g0, g1, g2, g3)'), 'apply shader picks the corner gradient');
  ok(M.SIM_XPBD_GOALS_APPLY_FRAG.includes('if (s >= uMaxGoalDegree) break;'), 'apply shader walks to the supply degree');
}

console.log(`layer1-unification-exec: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
