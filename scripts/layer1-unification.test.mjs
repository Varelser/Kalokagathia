// layer1-unification.test.mjs — unification framework
// stage 1: XPBD goals (definitions + evaluation, gradients
// checked against finite differences) and the solver family
// registry (profiles + validation). Run from the project
// root on the mini lane.
import { build } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const TMPD = mkdtempSync(join(tmpdir(), 'layer1-unification-'));
process.on('exit', () => { try { rmSync(TMPD, { recursive: true, force: true }); } catch {} });
const entry = join(TMPD, 'entry.ts');
writeFileSync(entry, `
export {
  parseXpbdGoals, serializeXpbdGoals, evaluateXpbdGoal, applyXpbdGoals, tetSignedVolume,
} from '${process.cwd()}/lib/xpbdGoals';
export {
  SOLVER_FAMILIES, SOLVER_PROFILES, solverFamily, solverProfile, validateSolverProfile,
} from '${process.cwd()}/lib/solverFamilyRegistry';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: join(TMPD, 'bundle.mjs') });
const M = await import(pathToFileURL(join(TMPD, 'bundle.mjs')).href);

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass += 1; } else { fail += 1; console.log('FAIL:', label); } };
const approx = (a, b, eps) => Math.abs(a - b) <= eps;

// --- defaults ---
ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuXpbdGoals === '' && M.APP_STATE_DEFAULT_GPGPU.gpgpuSolverProfile === '', 'both keys default to empty');

// --- gradient check by finite differences ---
function gradCheck(goal, positions, label) {
  const ev = M.evaluateXpbdGoal(goal, positions);
  ok(ev !== null, `${label}: evaluates`);
  const eps = 1e-5;
  let worst = 0;
  for (let k = 0; k < goal.indices.length; k++) {
    const idx = goal.indices[k];
    for (const axis of ['x', 'y', 'z']) {
      const plus = positions.map((p) => ({ ...p }));
      const minus = positions.map((p) => ({ ...p }));
      plus[idx][axis] += eps; minus[idx][axis] -= eps;
      const cPlus = M.evaluateXpbdGoal(goal, plus).c;
      const cMinus = M.evaluateXpbdGoal(goal, minus).c;
      const fd = (cPlus - cMinus) / (2 * eps);
      worst = Math.max(worst, Math.abs(fd - ev.grads[k][axis]));
    }
  }
  ok(worst < 1e-3, `${label}: analytic gradient matches finite differences (worst ${worst.toExponential(2)})`);
}

const P = (x, y, z) => ({ x, y, z });
gradCheck(
  { id: 'd', kind: 'distance', indices: [0, 1], target: 5, compliance: 0 },
  [P(0, 0, 0), P(3, 4, 0), P(9, 9, 9)], 'distance goal',
);
gradCheck(
  { id: 'v', kind: 'volume', indices: [0, 1, 2, 3], target: 2, compliance: 0 },
  [P(0, 0, 0), P(2, 0.3, 0), P(0.2, 2, 0.1), P(0.1, 0.2, 2)], 'volume goal',
);
gradCheck(
  { id: 'a', kind: 'angle', indices: [0, 1, 2], target: 1.0, compliance: 0 },
  [P(2, 0.5, 0), P(0, 0, 0), P(0.5, 2, 0.3)], 'angle goal',
);
gradCheck(
  { id: 'an', kind: 'anchor', indices: [0], target: 0, targetPos: [5, 5, 5], compliance: 0 },
  [P(1, 2, 3)], 'anchor goal',
);

// angle value sanity: right angle = pi/2
{
  const ev = M.evaluateXpbdGoal(
    { id: 'a', kind: 'angle', indices: [0, 1, 2], target: Math.PI / 2, compliance: 0 },
    [P(1, 0, 0), P(0, 0, 0), P(0, 1, 0)],
  );
  ok(approx(ev.c, 0, 1e-9), 'angle goal reads a right angle as zero residual');
}

// --- projection: goals actually project ---
{
  const positions = [P(0, 0, 0), P(10, 0, 0)];
  const goals = [{ id: 'd', kind: 'distance', indices: [0, 1], target: 4, compliance: 0 }];
  let residual = Infinity;
  for (let i = 0; i < 8; i++) residual = M.applyXpbdGoals(goals, positions, [1, 1], 1 / 60);
  const d = Math.hypot(positions[1].x - positions[0].x, positions[1].y - positions[0].y, positions[1].z - positions[0].z);
  ok(approx(d, 4, 1e-6) && residual < 1e-6, 'distance goal projects the pair to the target length');
}
{
  const positions = [P(0, 0, 0)];
  const goals = [{ id: 'an', kind: 'anchor', indices: [0], target: 0, targetPos: [3, 4, 0], compliance: 0 }];
  M.applyXpbdGoals(goals, positions, [1], 1 / 60);
  ok(approx(positions[0].x, 3, 1e-9) && approx(positions[0].y, 4, 1e-9), 'anchor goal projects the point onto the target');
}
{
  // compliance softens: a compliant distance goal does not fully project in one pass
  const positions = [P(0, 0, 0), P(10, 0, 0)];
  const goals = [{ id: 'd', kind: 'distance', indices: [0, 1], target: 4, compliance: 0.1 }];
  M.applyXpbdGoals(goals, positions, [1, 1], 1 / 60);
  const d = Math.abs(positions[1].x - positions[0].x);
  ok(d > 4 && d < 10, 'compliance softens the projection');
}

// --- definitions round trip ---
{
  const goals = [
    { id: 'g1', kind: 'distance', indices: [0, 1], target: 5, compliance: 0 },
    { id: 'g2', kind: 'anchor', indices: [2], target: 0, targetPos: [1, 2, 3], compliance: 0.01, groupId: 'grp' },
  ];
  const parsed = M.parseXpbdGoals(M.serializeXpbdGoals(goals));
  ok(parsed.length === 2 && parsed[1].groupId === 'grp' && parsed[1].targetPos[2] === 3, 'goal definitions round-trip');
  ok(M.parseXpbdGoals('[{"id":"x","kind":"angle","indices":[0,1],"target":1,"compliance":0}]').length === 0, 'wrong index count is refused');
  ok(M.parseXpbdGoals('junk').length === 0, 'corrupt goal data parses to empty');
}

// --- registry ---
{
  ok(M.SOLVER_FAMILIES.length === 4 && M.solverFamily('vellum-tet') !== null, 'four families registered');
  ok(M.solverProfile('') === null && M.solverProfile('goals-only') !== null, 'profile lookup (empty = legacy)');
  const v = M.validateSolverProfile(M.solverProfile('unified-cloth-tet'));
  ok(v.ok === true, 'built-in cloth+tet profile validates');
  ok(v.overlaps.some((o) => o.includes('volume')), 'the volume kind overlap between mesh and tet is surfaced');
  const bad = M.validateSolverProfile({ name: 'bad', entries: [{ familyId: 'nope' }] });
  ok(bad.ok === false && bad.problems.length === 1, 'unknown family is a validation problem');
  const badGroup = M.validateSolverProfile(
    { name: 'bg', entries: [{ familyId: 'xpbd-goals', groupId: 'ghost' }] },
    new Set(['real']),
  );
  ok(badGroup.ok === false, 'unknown group reference is a validation problem');
}

console.log(`pass ${pass} / fail ${fail}`);
if (fail === 0) console.log('ALL PASS');
process.exit(fail === 0 ? 0 : 1);
