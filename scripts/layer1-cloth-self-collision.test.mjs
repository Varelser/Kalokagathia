// Layer-1 test: cloth stage 3 (CLOTH-S3) — mesh
// self-collision. The CPU twin is the specification: the
// cell hash (exact integer-valued float arithmetic,
// shared with the GLSL), the last-wins table build, and
// the Jacobi resolution (inverse-mass sharing, link
// exclusion, the vertex cap). Plus GLSL / wiring pins
// and the keys' defaults.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'cloth-s3-')), 'bundle.mjs');
writeFileSync(join(process.cwd(), 'scripts/.cloth-s3-entry.ts'), `
export {
  selfCollisionCellHash, selfCollisionCellOf, buildSelfCollisionHash,
  buildLinkNeighbourSets, resolveSelfCollisions,
  SELF_COLLISION_TABLE_SIZE, SELF_COLLISION_MAX_VERTICES,
} from '${process.cwd()}/lib/vellumMeshSelfCollision';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(process.cwd(), 'scripts/.cloth-s3-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const dist = (p, a, b) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);

// ── Hash ───────────────────────────────────────────────
ok(M.selfCollisionCellHash(0, 0, 0) === 0, 'hash of origin cell is 0');
ok(M.selfCollisionCellHash(1, 0, 0) === 73, 'hash x step is 73');
ok(M.selfCollisionCellHash(0, 1, 0) === 149, 'hash y step is 149');
ok(M.selfCollisionCellHash(0, 0, 1) === 211, 'hash z step is 211');
ok(M.selfCollisionCellHash(-1, 0, 0) === M.SELF_COLLISION_TABLE_SIZE - 73, 'negative cells wrap into range');
{
  let inRange = true;
  for (let i = -50; i < 50; i += 7) {
    const h = M.selfCollisionCellHash(i, i * 3, -i);
    if (!(h >= 0 && h < M.SELF_COLLISION_TABLE_SIZE && Number.isInteger(h))) inRange = false;
  }
  ok(inRange, 'hash stays an integer inside the table');
}
ok(M.selfCollisionCellOf(0.13, -0.02, 0.99, 0.05).join(',') === '2,-1,19', 'cell of a point floors per axis');

// ── Table build: last writer wins ──────────────────────
{
  const positions = new Float32Array([0, 0, 0, 0.01, 0, 0, 5, 5, 5]);
  const table = M.buildSelfCollisionHash(positions, 3, 0.05);
  const cell = M.selfCollisionCellHash(0, 0, 0);
  ok(table[cell] === 2, 'two vertices in one cell: the later index wins');
  ok(table[M.selfCollisionCellHash(100, 100, 100)] === 3, 'far vertex lands in its own cell');
}

// ── Resolution: the two-vertex cases ───────────────────
const noLinks = [new Set(), new Set()];
const near = (a, b) => Math.abs(a - b) < 1e-6;
{
  // Same cell: the table keeps the later vertex, so in
  // one step only the other side moves (by its share);
  // iterating separates the pair to the thickness.
  const positions = new Float32Array([0, 0, 0, 0.02, 0, 0]);
  const invMass = new Float32Array([1, 1]);
  const outP = M.resolveSelfCollisions(positions, invMass, noLinks, 2, 0.05);
  ok(near(outP[0], -0.015) && near(outP[3], 0.02), 'one step: the visible side moves by its share');
  ok(positions[0] === 0 && near(positions[3], 0.02), 'the input snapshot is not mutated');
  let cur = outP;
  for (let i = 0; i < 4; i += 1) cur = M.resolveSelfCollisions(cur, invMass, noLinks, 2, 0.05);
  ok(dist(cur, 0, 1) >= 0.0499, 'iterating separates the pair to the thickness');
}
{
  // Straddling a cell boundary, both sides see each
  // other and the shares apply symmetrically in one step.
  const positions = new Float32Array([0.07, 0, 0, 0.13, 0, 0]);
  const invMass = new Float32Array([1, 1]);
  const outP = M.resolveSelfCollisions(positions, invMass, noLinks, 2, 0.08);
  ok(near(dist(outP, 0, 1), 0.08), 'two-cell pair separates to exactly the thickness in one step');
  ok(near(outP[0], 0.06) && near(outP[3], 0.14), 'the push splits evenly by mass');
}
{
  // Pinned partner across the boundary: the free vertex
  // takes the whole push (share 1).
  const positions = new Float32Array([0.07, 0, 0, 0.13, 0, 0]);
  const invMass = new Float32Array([0, 1]);
  const outP = M.resolveSelfCollisions(positions, invMass, noLinks, 2, 0.08);
  ok(near(outP[0], 0.07) && near(dist(outP, 0, 1), 0.08), 'pinned vertex stays, the free one takes the whole push');
}
{
  const positions = new Float32Array([0, 0, 0, 0.02, 0, 0]);
  const invMass = new Float32Array([1, 1]);
  const linked = [new Set([1]), new Set([0])];
  const outP = M.resolveSelfCollisions(positions, invMass, linked, 2, 0.05);
  ok(outP[0] === 0 && near(outP[3], 0.02), 'linked neighbours are excluded (they are supposed to be close)');
}
{
  const positions = new Float32Array([0, 0, 0, 0.5, 0, 0]);
  const outP = M.resolveSelfCollisions(positions, new Float32Array([1, 1]), noLinks, 2, 0.05);
  ok(outP[3] === 0.5, 'a pair beyond the thickness is untouched');
  const off = M.resolveSelfCollisions(new Float32Array([0, 0, 0, 0.02, 0, 0]), new Float32Array([1, 1]), noLinks, 2, 0);
  ok(near(off[3], 0.02), 'thickness 0 resolves nothing');
}

// ── Folded layers: iteration separates them ────────────
{
  // Two 2x2 layers 0.03 apart, thickness 0.08. In-layer
  // spacing is 1 (no in-layer interaction); links exist
  // only inside each layer.
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0,
    0, 0, 0.03, 1, 0, 0.03, 0, 1, 0.03, 1, 1, 0.03,
  ]);
  const links = [];
  const layerEdges = [[0, 1], [0, 2], [1, 3], [2, 3]];
  for (const [a, b] of layerEdges) {
    links.push({ a, b, rest: 1, bend: 0 });
    links.push({ a: a + 4, b: b + 4, rest: 1, bend: 0 });
  }
  const sets = M.buildLinkNeighbourSets(links, 8);
  const invMass = new Float32Array(8).fill(1);
  let cur = positions;
  for (let i = 0; i < 12; i += 1) {
    cur = M.resolveSelfCollisions(cur, invMass, sets, 8, 0.08);
  }
  let minCross = Infinity;
  for (let a = 0; a < 4; a += 1) {
    for (let b = 4; b < 8; b += 1) minCross = Math.min(minCross, dist(cur, a, b));
  }
  ok(minCross >= 0.079, `folded layers separate to the thickness (min cross distance ${minCross.toFixed(4)})`);
  ok(Math.abs(dist(cur, 0, 1) - 1) < 1e-9, 'in-layer edges keep their length');
  const again = M.resolveSelfCollisions(positions, invMass, sets, 8, 0.08);
  const first = M.resolveSelfCollisions(positions, invMass, sets, 8, 0.08);
  ok(again.every((v, i) => v === first[i]), 'resolution is deterministic');
}

// ── The cap ────────────────────────────────────────────
{
  const n = M.SELF_COLLISION_MAX_VERTICES + 1;
  const positions = new Float32Array(n * 3);
  const invMass = new Float32Array(n).fill(1);
  const sets = Array.from({ length: n }, () => new Set());
  const outP = M.resolveSelfCollisions(positions, invMass, sets, n, 0.05);
  ok(outP.every((v) => v === 0), 'above the vertex cap nothing is resolved (and nothing moves)');
}

// ── GLSL / wiring pins + defaults ──────────────────────
const shader = readFileSync(join(process.cwd(), 'components/gpgpuShaderVellumMesh.ts'), 'utf8');
ok(shader.includes('SIM_VELLUM_MESH_SPLAT_VERT') && shader.includes('SIM_VELLUM_MESH_COLLIDE_FRAG'), 'splat + collide shaders exist');
ok(shader.includes('floor(pos / uCellSize)'), 'splat hashes the position cell');
ok(shader.includes('cell.x * 73.0 + cell.y * 149.0') && shader.includes('cell.z * 211.0'), 'GLSL hash matches the twin constants');
ok(shader.includes('isLinkNeighbour'), 'collide pass excludes link neighbours');
ok(shader.includes('(uThickness - dist) * (w / wSum)'), 'collide push shares by inverse mass');
const passes = readFileSync(join(process.cwd(), 'components/gpgpuSimulationPasses.ts'), 'utf8');
ok(passes.includes('Self-collision (cloth stage 3)'), 'passes run the splat + collide steps');
const scene = readFileSync(join(process.cwd(), 'components/sceneGpgpuSystem.tsx'), 'utf8');
ok(scene.includes('SELF_COLLISION_MAX_VERTICES'), 'scene folds the cap into the live condition');
ok(scene.includes('gpgpuVellumSelfCollide'), 'scene gates on the self-collision key');
ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuVellumSelfCollide === false, 'self-collision key defaults off');
ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuVellumSelfThickness === 0.05, 'thickness defaults to 0.05');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
