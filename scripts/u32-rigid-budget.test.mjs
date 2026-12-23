// U3-2 stage 1 (b) — the FractureCellData contract
// (lib/rigidGeneration.ts, determination U-10 / U-12) and the
// three-layer budget collator (lib/rigidBudget.ts, U-02 /
// U-03; dot 追576 / 追582). Dedicated tests in the identity
// style of the phase20 tests (esbuild bundle, PASS/FAIL
// lines, exit code).
//
// Behaviours pinned:
// - B1/B2: both existing generation routes produce tables
//   that satisfy the formalised contract; restore is a
//   REGENERATION source, classified apart (U-12)
// - B3: the contract refuses exactly the documented defects
//   (out-of-range counts, unassigned / out-of-range points,
//   empty bodies, count disagreement, non-finite values)
// - B4: the capacity layer is the literal 256, referenced
//   only; the shipped registries start empty (no measured
//   product combination exists yet)
// - B5-B8 (追582's collator rules): axes judged
//   independently; only verified combinations match;
//   'exceeded' and 'unevaluated' are distinct; no row
//   coverage -> 'unevaluated', never a silent pass
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u32budget-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { validateFractureCellData, isRegenerationSource } from './lib/rigidGeneration.ts';
      export {
        collateRigidBudget, RIGID_BUDGET_ROWS, RIGID_QUALITY_ROWS,
        RIGID_CAPACITY_BODIES, RIGID_BUDGET_REGISTRY_VERSION,
      } from './lib/rigidBudget.ts';
      export { buildFractureCellData, buildFractureCellDataFromAssignment } from './lib/voronoiFracture.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  validateFractureCellData, isRegenerationSource,
  collateRigidBudget, RIGID_BUDGET_ROWS, RIGID_QUALITY_ROWS,
  RIGID_CAPACITY_BODIES, RIGID_BUDGET_REGISTRY_VERSION,
  buildFractureCellData, buildFractureCellDataFromAssignment,
} = lib;

// Two well-separated clusters -> two bodies on the sites route.
function sitesTable() {
  const pts = [];
  const push = (cx, cy, cz) => {
    for (const sx of [-0.4, 0.4]) for (const sy of [-0.4, 0.4]) for (const sz of [-0.4, 0.4]) {
      pts.push(cx + sx, cy + sy, cz + sz, 1);
    }
  };
  push(-3, 0, 0);
  push(3, 0, 0);
  return buildFractureCellData(new Float32Array(pts), pts.length / 4, { cells: 2, seed: 7 });
}
const cloneTable = (t) => ({
  assignment: Int32Array.from(t.assignment),
  localOffsets: Float32Array.from(t.localOffsets),
  centroids: Float32Array.from(t.centroids),
  radii: Float32Array.from(t.radii),
  coreRadii: Float32Array.from(t.coreRadii),
  cellCounts: Int32Array.from(t.cellCounts),
  bodyCount: t.bodyCount,
});

// ── B1/B2: both routes satisfy the contract ──────────────────
{
  const sites = sitesTable();
  check('sites route: table built', !!sites && sites.bodyCount === 2, `bodyCount=${sites && sites.bodyCount}`);
  check('B1: sites table satisfies the contract', validateFractureCellData(sites).ok,
    JSON.stringify(validateFractureCellData(sites)));
  // Assignment route: two bodies over 16 points (xyzw input,
  // gap 0). The builder itself refuses empty bodies and spans
  // over the capacity — the contract below formalises it.
  const raw = [];
  for (let i = 0; i < 16; i++) raw.push((i % 4) - 1.5, Math.floor(i / 4) % 2 ? 0.5 : -0.5, (i % 3) - 1, 1);
  const assignment = new Int32Array(16);
  for (let i = 0; i < 16; i++) assignment[i] = i < 8 ? 0 : 1;
  const assigned = buildFractureCellDataFromAssignment(new Float32Array(raw), 16, assignment, 0);
  check('assignment route: table built', !!assigned);
  check('B2: assignment table satisfies the contract', !!assigned && validateFractureCellData(assigned).ok,
    assigned ? JSON.stringify(validateFractureCellData(assigned)) : 'null table');
  check('U-12: restore is a regeneration source', isRegenerationSource('fragment-restore') === true);
  check('U-12: generation routes are not regeneration', isRegenerationSource('voronoi-sites') === false
    && isRegenerationSource('external-assignment') === false);
}

// ── B3: the contract refuses the documented defects ──────────
{
  const base = sitesTable();
  const t1 = cloneTable(base);
  t1.bodyCount = 0;
  check('B3: bodyCount 0 refused', validateFractureCellData(t1).reason === 'body-count-out-of-range');
  const t2 = cloneTable(base);
  t2.bodyCount = 257;
  check('B3: bodyCount 257 refused (capacity is a hard bound)', validateFractureCellData(t2).reason === 'body-count-out-of-range');
  const t3 = cloneTable(base);
  t3.assignment[0] = 7;
  check('B3: out-of-range assignment refused', validateFractureCellData(t3).reason === 'assignment-out-of-range');
  const t4 = cloneTable(base);
  t4.cellCounts[0] += 1;
  check('B3: count disagreement refused', validateFractureCellData(t4).reason === 'count-mismatch');
  const t5 = cloneTable(base);
  t5.localOffsets[1] = NaN;
  check('B3: non-finite refused', validateFractureCellData(t5).reason === 'non-finite');
  const t6 = cloneTable(base);
  t6.localOffsets = new Float32Array(3);
  check('B3: length mismatch refused', validateFractureCellData(t6).reason === 'length-mismatch');
  // An uncompressed span with an empty middle body cannot be
  // expressed: hand-build the shape the builders refuse.
  const empty = {
    assignment: new Int32Array([0, 0, 2, 2]),
    localOffsets: new Float32Array(12),
    centroids: new Float32Array(9),
    radii: new Float32Array([1, 1, 1]),
    coreRadii: new Float32Array([1, 1, 1]),
    cellCounts: new Int32Array([2, 0, 2]),
    bodyCount: 3,
  };
  check('B3/U-10: empty body refused (never silently re-assigned)',
    validateFractureCellData(empty).reason === 'empty-body', JSON.stringify(validateFractureCellData(empty)));
}

// ── B4: registry initial state ────────────────────────────────
{
  check('B4: capacity layer is the literal 256', RIGID_CAPACITY_BODIES === 256);
  check('B4: registry version is u32-budget-1', RIGID_BUDGET_REGISTRY_VERSION === 'u32-budget-1');
  check('B4: no practical-budget rows shipped (none measured yet)', RIGID_BUDGET_ROWS.length === 0);
  check('B4: no quality rows shipped', RIGID_QUALITY_ROWS.length === 0);
}

// ── Collator with the shipped (empty) registries ─────────────
const facts = (over = {}) => ({
  operation: 'rigid-solver-build',
  source: 'voronoi-sites',
  shapeKinds: ['obb'],
  bodyCount: 64,
  maxSupportLoss: 0,
  countingRuleVersion: 'fracture-cell-table-v1',
  ...over,
});
{
  const o = collateRigidBudget(facts());
  check('collate: capacity within at 64', o.capacity === 'within');
  check('collate: budget unevaluated with no rows (not a silent pass)', o.budget === 'unevaluated');
  check('collate: quality not-applicable without approximated hulls', o.quality === 'not-applicable');
  check('collate: overall unevaluated', o.overall === 'unevaluated');
  const over = collateRigidBudget(facts({ bodyCount: 300 }));
  check('collate: capacity exceeded at 300', over.capacity === 'exceeded' && over.overall === 'exceeded');
  const approx = collateRigidBudget(facts({ shapeKinds: ['hull-approx'], maxSupportLoss: 0.25 }));
  check('collate: quality unevaluated when approximated hulls have no row', approx.quality === 'unevaluated');
}

// ── Collator rules with injected rows (追582) ─────────────────
{
  const row = {
    id: 'test-row-1', operation: 'rigid-solver-build', source: 'voronoi-sites',
    shapeKind: 'obb', countingRuleVersion: 'fracture-cell-table-v1',
    conditionId: 'lab-flat', conditionVersion: '1', maxBodies: 100,
    basis: 'test fixture', purpose: 'observe',
  };
  const qrow = {
    id: 'test-q-1', operation: 'rigid-solver-build', source: 'voronoi-sites',
    maxSupportLoss: 0.5, countingRuleVersion: 'fracture-cell-table-v1',
    conditionId: 'lab-flat', conditionVersion: '1', basis: 'test fixture', purpose: 'observe',
  };
  const scene = (over = {}) => facts({ conditionId: 'lab-flat', conditionVersion: '1', ...over });
  check('row: covered scene within the line is within',
    collateRigidBudget(scene({ bodyCount: 80 }), [row], []).budget === 'within');
  check('row: covered scene over the line is exceeded',
    collateRigidBudget(scene({ bodyCount: 120 }), [row], []).budget === 'exceeded');
  check('row: condition mismatch does not match (unevaluated, not exceeded)',
    collateRigidBudget(scene({ bodyCount: 120, conditionId: 'other' }), [row], []).budget === 'unevaluated');
  check('row: an uncovered shape kind keeps the axis unevaluated',
    collateRigidBudget(scene({ shapeKinds: ['obb', 'hull'] }), [row], []).budget === 'unevaluated');
  check('row: source mismatch does not match',
    collateRigidBudget(scene({ source: 'fragment-restore' }), [row], []).budget === 'unevaluated');
  const q1 = collateRigidBudget(scene({ shapeKinds: ['hull-approx'], maxSupportLoss: 0.3 }), [], [qrow]);
  check('quality: eps within the allowance is within', q1.quality === 'within');
  const q2 = collateRigidBudget(scene({ shapeKinds: ['hull-approx'], maxSupportLoss: 0.7 }), [], [qrow]);
  check('quality: eps over the allowance is exceeded (never traded against budget)', q2.quality === 'exceeded' && q2.overall === 'exceeded');
  const mixed = collateRigidBudget(scene({ bodyCount: 120, shapeKinds: ['obb', 'hull-approx'], maxSupportLoss: 0.3 }), [row], [qrow]);
  check('axes independent: budget exceeded + quality within -> overall exceeded',
    mixed.budget === 'exceeded' && mixed.quality === 'within' && mixed.overall === 'exceeded',
    JSON.stringify(mixed));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
