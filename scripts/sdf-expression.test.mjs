// SDF expression (Forma phase 1, unit SDF-EXPR): serialised
// expression trees, the TS-canonical evaluator (including the
// interior-distance correction for unions), legacy-twin
// agreement, the grid bake, the volume fill, the new keys, and
// the redesigned session-advancement contract.
//
// Design: forma-integration/phase1-impl-design-20261206.md §8
// (items 1-9) + the §10-6 ruling (item 10: the expression pump
// is time-budgeted; the mesh pump's fixed 3-slab contract is
// untouched).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.sdf-expression-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

await build({
  stdin: {
    contents: `
      export {
        parseSdfExpression, serializeSdfExpression, evaluateSdfExpression,
        evaluateSdfExpressionNormal, sdfExpressionBounds, sdfExpressionNodeCount,
        sampleSdfExpressionVolume, sampleSdfExpressionFill,
        SDF_EXPR_MAX_LENGTH, SDF_EXPR_MAX_NODES, SDF_EXPR_MAX_DEPTH,
      } from './lib/gpgpuSdfExpression.ts';
      export { sdfDistance } from './lib/particleLifeBehavior.ts';
      export {
        createSdfExpressionBake, getSdfExpressionCollider,
        getSdfExpressionBakeStatus, isSdfExpressionRequested,
        SDF_EXPR_PUMP_BUDGET_MS,
      } from './lib/sdfExpressionCollider.ts';
      export { createMeshSdfBake, queryMeshSdf } from './lib/meshSdfCollider.ts';
      export { parseObjGeometry, SAMPLE_OBJ_SPHERE } from './lib/objMorph.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  parseSdfExpression, serializeSdfExpression, evaluateSdfExpression,
  evaluateSdfExpressionNormal, sdfExpressionBounds, sdfExpressionNodeCount,
  sampleSdfExpressionVolume, sampleSdfExpressionFill,
  SDF_EXPR_MAX_LENGTH, SDF_EXPR_MAX_NODES, SDF_EXPR_MAX_DEPTH,
  sdfDistance,
  createSdfExpressionBake, getSdfExpressionCollider,
  getSdfExpressionBakeStatus, isSdfExpressionRequested,
  SDF_EXPR_PUMP_BUDGET_MS,
  createMeshSdfBake, queryMeshSdf,
  parseObjGeometry, SAMPLE_OBJ_SPHERE,
  APP_STATE_DEFAULT_GPGPU,
} = lib;

const treeOf = (root) => {
  const p = parseSdfExpression(JSON.stringify({ v: 1, root }));
  if (!p || !p.ok) throw new Error(`parse failed: ${p && p.reason}`);
  return p.tree;
};
const ev = (t, x, y, z) => evaluateSdfExpression(t, x, y, z);
const sphere = (c, r) => ({ op: 'sphere', c, r });

// ── 1. parse / serialize ─────────────────────────────────────
{
  const canonical = '{"v":1,"root":{"op":"sphere","c":[0,0,0],"r":1}}';
  const p = parseSdfExpression(canonical);
  check('1a canonical source parses', !!p && p.ok);
  check('1b serialize(parse(canonical)) is byte-identical', p && p.ok && serializeSdfExpression(p.tree) === canonical);
  const composite = treeOf({
    op: 'diff',
    a: { op: 'sunion', k: 0.25, a: sphere([0, 0, 0], 2), b: { op: 'box', c: [1, 0, 0], rot: [0, 30, 0], h: [1, 2, 3] } },
    b: { op: 'offset', d: 0.1, a: { op: 'gyroid', c: [0, 0, 0], size: 2, clip: 3 } },
  });
  const s1 = serializeSdfExpression(composite);
  const p2 = parseSdfExpression(s1);
  check('1c composite round trip is byte-stable', !!p2 && p2.ok && serializeSdfExpression(p2.tree) === s1);
  check('1d empty source is "no expression"', parseSdfExpression('') === null && parseSdfExpression('   ') === null);
  const bad = parseSdfExpression('{"v":1,"root":{"op":"nope","c":[0,0,0]}}');
  check('1e unknown op refused with reason', !!bad && !bad.ok && bad.reason === 'unknown-op', bad && bad.reason);
  const nonFinite = parseSdfExpression('{"v":1,"root":{"op":"sphere","c":[0,0,0],"r":1e999}}');
  check('1f non-finite number refused', !!nonFinite && !nonFinite.ok);
  const tooLong = parseSdfExpression(`${canonical}${' '.repeat(SDF_EXPR_MAX_LENGTH)}`);
  check('1g over-length source refused', !!tooLong && !tooLong.ok && tooLong.reason === 'too-long');
  // Balanced fold (depth stays ~8) so the NODE limit, not the
  // depth limit, is what fires.
  let level = Array.from({ length: SDF_EXPR_MAX_NODES + 1 }, (_, i) => sphere([i * 3, 0, 0], 1));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 < level.length ? { op: 'union', a: level[i], b: level[i + 1] } : level[i]);
    }
    level = next;
  }
  const tooMany = parseSdfExpression(JSON.stringify({ v: 1, root: level[0] }));
  check('1h node limit refused', !!tooMany && !tooMany.ok && tooMany.reason === 'too-many-nodes', tooMany && tooMany.reason);
  let deep = sphere([0, 0, 0], 1);
  for (let i = 0; i < SDF_EXPR_MAX_DEPTH; i += 1) deep = { op: 'offset', d: 0, a: deep };
  const tooDeep = parseSdfExpression(JSON.stringify({ v: 1, root: deep }));
  check('1i depth limit refused', !!tooDeep && !tooDeep.ok && tooDeep.reason === 'too-deep', tooDeep && tooDeep.reason);
  let okDeep = sphere([0, 0, 0], 1);
  for (let i = 0; i < SDF_EXPR_MAX_DEPTH - 1; i += 1) okDeep = { op: 'offset', d: 0, a: okDeep };
  const okDeepParsed = parseSdfExpression(JSON.stringify({ v: 1, root: okDeep }));
  check('1j depth at the limit parses', !!okDeepParsed && okDeepParsed.ok);
  check('1k node count', sdfExpressionNodeCount(treeOf({ op: 'union', a: sphere([0, 0, 0], 1), b: sphere([2, 0, 0], 1) })) === 3);
}

// ── 2. Primitive analytic pins ───────────────────────────────
{
  const s = treeOf(sphere([0, 0, 0], 2));
  check('2a sphere axis', near(ev(s, 3, 0, 0), 1, 1e-12) && near(ev(s, 0, 0, 0), -2, 1e-12));
  check('2b sphere diagonal', near(ev(s, 1, 1, 1), Math.sqrt(3) - 2, 1e-12));
  const b = treeOf({ op: 'box', c: [0, 0, 0], h: [1, 2, 3] });
  check('2c box axis-wise sizes', near(ev(b, 2, 0, 0), 1, 1e-12) && near(ev(b, 0, 1.5, 0), -0.5, 1e-12));
  check('2d box outside edge', near(ev(b, 2, 3, 0), Math.SQRT2, 1e-12));
  const t = treeOf({ op: 'torus', c: [0, 0, 0], R: 3, r: 0.5 });
  check('2e torus tube centre / surface', near(ev(t, 3, 0, 0), -0.5, 1e-12) && near(ev(t, 3, 0.5, 0), 0, 1e-12));
  check('2f torus hole centre', near(ev(t, 0, 0, 0), 2.5, 1e-12));
  const cap = treeOf({ op: 'capsule', c: [0, 0, 0], h: 1, r: 0.4 });
  check('2g capsule cap / side', near(ev(cap, 0, 1, 0), -0.4, 1e-12) && near(ev(cap, 0, 2, 0), 0.6, 1e-12) && near(ev(cap, 0.4, 0, 0), 0, 1e-12));
  const cyl = treeOf({ op: 'cylinder', c: [0, 0, 0], h: 1, r: 2 });
  check('2h cylinder cap / side / rim', near(ev(cyl, 0, 2, 0), 1, 1e-12) && near(ev(cyl, 3, 0, 0), 1, 1e-12) && near(ev(cyl, 2, 1, 0), 0, 1e-12));
  check('2i cylinder interior / corner', near(ev(cyl, 0, 0, 0), -1, 1e-12) && near(ev(cyl, 2.5, 1.5, 0), Math.SQRT1_2, 1e-12));
  const g = treeOf({ op: 'gyroid', c: [0, 0, 0], size: 2, clip: 100 });
  check('2j gyroid centre / quarter period', near(ev(g, 0, 0, 0), 0, 1e-12) && near(ev(g, 1, 0, 0), 0.454, 1e-9));
}

// ── 3. Transforms ────────────────────────────────────────────
{
  const moved = treeOf(sphere([5, 0, 0], 1));
  check('3a translation', near(ev(moved, 5, 0, 0), -1, 1e-12) && near(ev(moved, 7, 0, 0), 1, 1e-12));
  const rotBox = treeOf({ op: 'box', c: [0, 0, 0], rot: [0, 0, 90], h: [2, 0.5, 0.5] });
  check('3b rotated box inside / outside', near(ev(rotBox, 0, 1.5, 0), -0.5, 1e-9) && near(ev(rotBox, 1.5, 0, 0), 1, 1e-9));
  const rotCap = treeOf({ op: 'capsule', c: [0, 0, 0], rot: [0, 0, 90], h: 1, r: 0.4 });
  check('3c rotated capsule axis', near(ev(rotCap, 1.5, 0, 0), 0.1, 1e-9) && near(ev(rotCap, 0, 1.5, 0), 1.1, 1e-9));
}

// ── 4. Composition ───────────────────────────────────────────
{
  const disjoint = treeOf({ op: 'union', a: sphere([-3, 0, 0], 1), b: sphere([3, 0, 0], 1) });
  check('4a union outside equals min', near(ev(disjoint, 0, 0, 0), 2, 1e-12));
  const hollow = treeOf({ op: 'diff', a: sphere([0, 0, 0], 2), b: sphere([0, 0, 0], 1) });
  check('4b diff hollow centre / material', near(ev(hollow, 0, 0, 0), 1, 1e-12) && near(ev(hollow, 1.5, 0, 0), -0.5, 1e-12));
  const inter = treeOf({ op: 'inter', a: sphere([-1, 0, 0], 2), b: sphere([1, 0, 0], 2) });
  check('4c intersection', near(ev(inter, 0, 0, 0), -1, 1e-12) && near(ev(inter, 3, 0, 0), 2, 1e-12));
  const grown = treeOf({ op: 'offset', d: -0.2, a: sphere([0, 0, 0], 1) });
  check('4d offset expansion', near(ev(grown, 0, 0, 0), -1.2, 1e-12) && near(ev(grown, 1.1, 0, 0), -0.1, 1e-12));
  const shrunk = treeOf({ op: 'offset', d: 0.3, a: sphere([0, 0, 0], 1) });
  check('4e offset shrink', near(ev(shrunk, 0.85, 0, 0), 0.15, 1e-12) && near(ev(shrunk, 0.5, 0, 0), -0.2, 1e-12));
  const shell = treeOf({ op: 'diff', a: sphere([0, 0, 0], 1), b: sphere([0, 0, 0], 0.7) });
  check('4f shell wall / cavity signs', near(ev(shell, 0.85, 0, 0), -0.15, 1e-12) && near(ev(shell, 0.5, 0, 0), 0.2, 1e-12));
  const blend = treeOf({ op: 'sunion', k: 0.5, a: sphere([-1.5, 0, 0], 1), b: sphere([1.5, 0, 0], 1) });
  const mid = ev(blend, 0, 0, 0);
  check('4g sunion midpoint bulge', near(mid, 0.375, 1e-12) && mid < 0.5, `mid=${mid}`);
  const farA = ev(blend, 10, 3, 0);
  const farMin = Math.min(
    Math.hypot(10 + 1.5, 3, 0) - 1,
    Math.hypot(10 - 1.5, 3, 0) - 1,
  );
  check('4h sunion far field equals min', near(farA, farMin, 1e-9), `${farA} vs ${farMin}`);
}

// ── 5. Legacy twin agreement (design §4.1 table) ─────────────
{
  const size = 10;
  const c = { x: 1, y: 2, z: 3 };
  const cases = [
    ['sphere', 0, sphere([1, 2, 3], size)],
    ['box', 1, { op: 'box', c: [1, 2, 3], h: [size, size, size] }],
    ['torus', 2, { op: 'torus', c: [1, 2, 3], R: size, r: 0.35 * size }],
    ['capsule', 3, { op: 'capsule', c: [1, 2, 3], h: size, r: 0.4 * size }],
    ['gyroid', 4, { op: 'gyroid', c: [1, 2, 3], size, clip: 100 * size }],
  ];
  const coords = [-15, -5, 0, 5, 15];
  for (const [name, shapeId, node] of cases) {
    const t = treeOf(node);
    let worst = 0;
    for (const x of coords) for (const y of coords) for (const z of coords) {
      const mine = ev(t, x, y, z);
      const legacy = sdfDistance(shapeId, { x, y, z }, c, size);
      worst = Math.max(worst, Math.abs(mine - legacy));
    }
    check(`5 legacy agreement: ${name}`, worst <= 1e-6, `worst=${worst}`);
  }
}

// ── 6. Interior-distance correction (design §4.3 + ruling) ───
{
  const overlap = treeOf({ op: 'union', a: sphere([-0.5, 0, 0], 1), b: sphere([0.5, 0, 0], 1) });
  const centre = ev(overlap, 0, 0, 0);
  check('6a overlap core: closed-form true distance', near(centre, -Math.sqrt(0.75), 1e-9), `centre=${centre}`);
  check('6b overlap core: naive min underestimates', centre < -0.5 - 0.3, `centre=${centre}`);
  check('6c inside one operand: exact min', near(ev(overlap, -1.2, 0, 0), -0.3, 1e-9));
  check('6d outside: correction never applies', near(ev(overlap, 3, 0, 0), 1.5, 1e-12));
  const mixed = treeOf({
    op: 'union',
    a: sphere([0, 0, 0], 1),
    b: { op: 'box', c: [0.3, 0, 0], h: [0.9, 0.9, 0.9] },
  });
  check('6e buried non-sphere core keeps naive min', near(ev(mixed, 0.15, 0, 0), -0.85, 1e-9), `got ${ev(mixed, 0.15, 0, 0)}`);
  const bounds = sdfExpressionBounds(overlap);
  check('6f bounds of the overlap', near(bounds.radius, 1.5, 1e-12) && near(bounds.center[0], 0, 1e-12));
}

// ── 7. Bake ──────────────────────────────────────────────────
{
  const t = treeOf(sphere([0, 0, 0], 1));
  const session = createSdfExpressionBake(t, 32);
  let steps = 0;
  while (!session.step() && steps < 64) steps += 1;
  check('7a bake completes', !!session.result && !session.failure, `failure=${session.failure}`);
  const grid = session.result;
  const centreIdx = 16 + 32 * (16 + 32 * 16);
  check('7b centre cell negative / corner positive', grid.grid[centreIdx] < 0 && grid.grid[0] > 0,
    `centre=${grid.grid[centreIdx]} corner=${grid.grid[0]}`);
  check('7c queryMeshSdf at centre ≈ -1', near(queryMeshSdf(grid, 0, 0, 0), -1, 0.12),
    `q=${queryMeshSdf(grid, 0, 0, 0)}`);
  check('7d queryMeshSdf near surface', near(queryMeshSdf(grid, 0.9, 0, 0), -0.1, 0.1),
    `q=${queryMeshSdf(grid, 0.9, 0, 0)}`);
  const meshSession = createMeshSdfBake(parseObjGeometry(SAMPLE_OBJ_SPHERE), 32);
  while (!meshSession.step()) { /* bounded by construction */ }
  check('7e sideNorm / voxelNorm match the mesh bake',
    grid.sideNorm === meshSession.result.sideNorm && grid.voxelNorm === meshSession.result.voxelNorm,
    `${grid.sideNorm}/${grid.voxelNorm} vs ${meshSession.result.sideNorm}/${meshSession.result.voxelNorm}`);
  check('7f grid contract fields', grid.triangleCount === 0 && session.nodeCount === 1 && grid.resolution === 32);
  const degenerate = createSdfExpressionBake(treeOf(sphere([0, 0, 0], 0)), 32);
  check('7g degenerate tree refused', degenerate.failure === 'no-geometry' && degenerate.result === null);
}

// ── 8. Fill ──────────────────────────────────────────────────
{
  const t = treeOf(sphere([0, 0, 0], 1));
  const fill = sampleSdfExpressionVolume(t, 512);
  check('8a fill returns the requested count', !!fill && fill.points.length === 512 * 3 && fill.normals.length === 512 * 3);
  let allInside = true;
  let unitNormals = true;
  for (let i = 0; i < 512; i += 1) {
    const px = fill.points[i * 3];
    const py = fill.points[i * 3 + 1];
    const pz = fill.points[i * 3 + 2];
    if (ev(t, px, py, pz) > 1e-6) allInside = false;
    const nl = Math.hypot(fill.normals[i * 3], fill.normals[i * 3 + 1], fill.normals[i * 3 + 2]);
    if (!near(nl, 1, 1e-6)) unitNormals = false;
  }
  check('8b all fill points inside', allInside);
  check('8c normals are unit length', unitNormals);
  check('8d solid sphere needs no top-up', fill.toppedUp === false && fill.closed === true && fill.effectiveMode === 'volume');
  const again = sampleSdfExpressionVolume(t, 512);
  const bytesA = Buffer.from(fill.points.buffer, fill.points.byteOffset, fill.points.byteLength);
  const bytesB = Buffer.from(again.points.buffer, again.points.byteOffset, again.points.byteLength);
  check('8e fill is deterministic (byte-identical)', bytesA.equals(bytesB));
  const empty = treeOf({ op: 'diff', a: sphere([0, 0, 0], 1), b: sphere([0, 0, 0], 1) });
  const emptyFill = sampleSdfExpressionVolume(empty, 64);
  check('8f empty solid tops up', !!emptyFill && emptyFill.toppedUp === true && emptyFill.points.length === 64 * 3);
  check('8g fill from source string', !!sampleSdfExpressionFill('{"v":1,"root":{"op":"sphere","c":[0,0,0],"r":1}}', 32)
    && sampleSdfExpressionFill('not json') === null && sampleSdfExpressionFill('') === null);
  const n = evaluateSdfExpressionNormal(t, 2, 0, 0);
  check('8h normal points outward', near(n[0], 1, 1e-9) && near(n[1], 0, 1e-9) && near(n[2], 0, 1e-9));
}

// ── 9. Keys ──────────────────────────────────────────────────
{
  const d = APP_STATE_DEFAULT_GPGPU;
  check('9a six new keys with the design defaults',
    d.gpgpuSdfExprEnabled === false && d.gpgpuSdfExprSource === '' && d.gpgpuSdfExprResolution === 64
    && d.gpgpuSdfExprBounce === 0.5 && d.gpgpuSdfExprFriction === 0.25 && d.gpgpuSdfExprFillEnabled === false);
  check('9b existing mesh SDF defaults unchanged',
    d.gpgpuMeshSdfEnabled === false && d.gpgpuMeshSdfResolution === 64
    && d.gpgpuMeshSdfBounce === 0.5 && d.gpgpuMeshSdfFriction === 0.25);
}

// ── 10. Session advancement contract (§10-6 ruling) ──────────
{
  check('10a budget constant is frame-scale', SDF_EXPR_PUMP_BUDGET_MS > 0 && SDF_EXPR_PUMP_BUDGET_MS <= 16,
    `budget=${SDF_EXPR_PUMP_BUDGET_MS}`);
  const meshSrc = readFileSync(join(ROOT, 'lib', 'meshSdfCollider.ts'), 'utf8');
  check('10b mesh pump contract untouched (fixed 3 slabs)', meshSrc.includes('s < 3'));
  const exprSrc = readFileSync(join(ROOT, 'lib', 'sdfExpressionCollider.ts'), 'utf8');
  check('10c expression pump is time-budgeted', exprSrc.includes('SDF_EXPR_PUMP_BUDGET_MS') && exprSrc.includes('performance.now()'));
  const cfg32 = {
    gpgpuSdfExprEnabled: true,
    gpgpuSdfExprSource: '{"v":1,"root":{"op":"sphere","c":[0,0,0],"r":1}}',
    gpgpuSdfExprResolution: 32,
  };
  check('10d requested gate', isSdfExpressionRequested(cfg32)
    && !isSdfExpressionRequested({ ...cfg32, gpgpuSdfExprEnabled: false })
    && !isSdfExpressionRequested({ ...cfg32, gpgpuSdfExprSource: '' }));
  const waitReady = async (cfg, timeoutMs) => {
    const start = Date.now();
    for (;;) {
      const st = getSdfExpressionBakeStatus(cfg);
      if (st.state === 'ready') return { st, ms: Date.now() - start };
      if (Date.now() - start > timeoutMs) return { st, ms: Date.now() - start };
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const r32 = await waitReady(cfg32, 5000);
  check('10e async bake reaches ready (32^3)', r32.st.state === 'ready' && r32.st.nodeCount === 1,
    `state=${r32.st.state} ms=${r32.ms}`);
  const data32 = getSdfExpressionCollider(cfg32);
  check('10f collider data after ready', !!data32 && data32.grid.resolution === 32);
  const cfg64 = {
    gpgpuSdfExprEnabled: true,
    gpgpuSdfExprSource: JSON.stringify({
      v: 1,
      root: {
        op: 'union',
        a: { op: 'union', a: sphere([-0.6, 0, 0], 1), b: sphere([0.6, 0, 0], 1) },
        b: { op: 'box', c: [0, 0.8, 0], h: [0.5, 0.5, 0.5] },
      },
    }),
    gpgpuSdfExprResolution: 64,
  };
  const t0 = Date.now();
  getSdfExpressionCollider(cfg64);
  const r64 = await waitReady(cfg64, 10000);
  const wall64 = Date.now() - t0;
  console.log(`INFO  64^3 bake wall time via the budgeted pump: ${wall64} ms (mesh contract floor: ~22 macrotasks)`);
  check('10g 64^3 bake completes promptly', r64.st.state === 'ready' && wall64 < 3000, `state=${r64.st.state} wall=${wall64}ms`);
  const invalid = getSdfExpressionBakeStatus({ ...cfg32, gpgpuSdfExprSource: '{"v":1,"root":{"op":"nope"}}' });
  check('10h invalid source status', invalid.state === 'invalid', `state=${invalid.state}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
