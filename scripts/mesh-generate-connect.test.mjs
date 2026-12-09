// Generated-mesh connection (Forma stage 2, milestone M2-2):
// the fixed entry from a generated mesh (lib/meshGenerate.ts)
// into the existing SDF grid bake and the volume fill.
//
// The connection must produce the same grid as the existing OBJ
// route for the same mesh, refuse what the M2-0 verification
// refuses (in the mesh bake's failure vocabulary), and fill the
// volume in the stage-1 contract (ObjSampleResult, normalised
// domain, deterministic). Design:
// forma-integration/phase2-m22-impl-design-20261208.md
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.mesh-generate-connect-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

await build({
  stdin: {
    contents: `
      export { generatePrimitiveMesh, generateExtrudeMesh, generateRevolveMesh } from './lib/meshGenerate.ts';
      export { verifyMeshGeometry } from './lib/meshVerify.ts';
      export {
        csgMeshDataToObjGeometry,
        createGeneratedMeshSdfBake,
        bakeGeneratedMeshSdfGrid,
        sampleGeneratedMeshVolume,
      } from './lib/meshGenerateConnect.ts';
      export { bakeMeshSdfGrid, queryMeshSdf } from './lib/meshSdfCollider.ts';
      export { parseObjGeometry } from './lib/objMorph.ts';
      export { buildIndexedObjText } from './lib/csgCore.ts';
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
  generatePrimitiveMesh,
  generateExtrudeMesh,
  generateRevolveMesh,
  csgMeshDataToObjGeometry,
  createGeneratedMeshSdfBake,
  bakeGeneratedMeshSdfGrid,
  sampleGeneratedMeshVolume,
  bakeMeshSdfGrid,
  queryMeshSdf,
  parseObjGeometry,
  buildIndexedObjText,
} = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const prim = (kind, size = 2, segments = 48) =>
  generatePrimitiveMesh({ kind, size, segments, offset: [0, 0, 0] });
const viaObjRoute = (mesh) =>
  parseObjGeometry(buildIndexedObjText(mesh.positions, mesh.indices, 'connect-check'));

// --- 1. Conversion -----------------------------------------------------------

{
  const mesh = prim('cube');
  const geo = csgMeshDataToObjGeometry(mesh);
  check('convert: counts follow the source mesh',
    geo.vertexCount === mesh.positions.length / 3
      && geo.triangleCount === mesh.indices.length / 3
      && geo.faceCount === geo.triangleCount,
    `V=${geo.vertexCount} T=${geo.triangleCount}`);
  let same = geo.vertices.length === mesh.positions.length
    && geo.triangles.length === mesh.indices.length;
  for (let i = 0; i < mesh.positions.length; i += 1) {
    if (geo.vertices[i] !== mesh.positions[i]) same = false;
  }
  for (let i = 0; i < mesh.indices.length; i += 1) {
    if (geo.triangles[i] !== mesh.indices[i]) same = false;
  }
  check('convert: vertices / triangles are the source arrays, unchanged', same);
  let normalsOk = geo.vertexNormals.length === mesh.positions.length;
  for (let v = 0; v < geo.vertexCount; v += 1) {
    const len = Math.hypot(
      geo.vertexNormals[v * 3], geo.vertexNormals[v * 3 + 1], geo.vertexNormals[v * 3 + 2]);
    if (!near(len, 1, 1e-6)) normalsOk = false;
  }
  check('convert: cube vertex normals are unit length', normalsOk);

  const parsed = viaObjRoute(mesh);
  let routeSame = parsed !== null
    && parsed.vertexCount === geo.vertexCount
    && parsed.triangleCount === geo.triangleCount;
  if (routeSame) {
    for (let i = 0; i < geo.vertices.length; i += 1) {
      if (parsed.vertices[i] !== geo.vertices[i]) routeSame = false;
    }
    for (let i = 0; i < geo.triangles.length; i += 1) {
      if (parsed.triangles[i] !== geo.triangles[i]) routeSame = false;
    }
  }
  check('convert: identical to the OBJ text route for the same mesh', routeSame);
}

// --- 2. Bake equivalence with the existing OBJ route -------------------------

const bakeCases = [
  ['cube', prim('cube')],
  ['sphere', prim('sphere')],
  ['torus', prim('torus')],
  ['extrude square', generateExtrudeMesh({
    profile: 'square', size: 2, segments: 4, height: 3,
    divisions: 0, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0],
  })],
  ['revolve barrel', generateRevolveMesh({
    profile: [[0, -1], [0.8, -1], [1, 0], [0.8, 1], [0, 1]],
    segments: 48,
    offset: [0, 0, 0],
  })],
];
for (const [name, mesh] of bakeCases) {
  const a = bakeGeneratedMeshSdfGrid(mesh, 32);
  const b = bakeMeshSdfGrid(viaObjRoute(mesh), 32);
  check(`${name}: both routes bake`, a !== null && b !== null);
  if (a && b) {
    check(`${name}: grid contract matches (resolution / side / voxel / triangles)`,
      a.resolution === b.resolution && a.sideNorm === b.sideNorm
        && a.voxelNorm === b.voxelNorm && a.triangleCount === b.triangleCount,
      `tri ${a.triangleCount} vs ${b.triangleCount}`);
    let maxDiff = 0;
    for (let i = 0; i < a.grid.length; i += 1) {
      const d = Math.abs(a.grid[i] - b.grid[i]);
      if (d > maxDiff) maxDiff = d;
    }
    check(`${name}: grid values match the OBJ route (max diff <= 1e-4)`,
      maxDiff <= 1e-4, `maxDiff=${maxDiff}`);
    check(`${name}: minFeatureVoxels matches`,
      near(a.minFeatureVoxels, b.minFeatureVoxels, 1e-9),
      `${a.minFeatureVoxels} vs ${b.minFeatureVoxels}`);
  }
}

// --- 3. Grid sanity (cube) ----------------------------------------------------

{
  const grid = bakeGeneratedMeshSdfGrid(prim('cube'), 32);
  check('cube grid: baked', grid !== null);
  if (grid) {
    const centre = queryMeshSdf(grid, 0, 0, 0);
    // Cube size 2: bounding sphere radius sqrt(3), half-side in
    // normalised units = 1/sqrt(3) = 0.5774; centre depth = -0.5774.
    check('cube grid: centre is inside at the analytic depth',
      near(centre, -1 / Math.sqrt(3), 0.05), `got ${centre}`);
    check('cube grid: outside the solid but inside the sphere is positive',
      queryMeshSdf(grid, 0.8, 0, 0) > 0.1, `got ${queryMeshSdf(grid, 0.8, 0, 0)}`);
    check('cube grid: outside the domain is +Infinity',
      queryMeshSdf(grid, 2, 0, 0) === Infinity);
  }
}

// --- 4. Session contract and refusals -----------------------------------------

{
  const session = createGeneratedMeshSdfBake(prim('sphere'), 32);
  let lastProgress = -1;
  let monotonic = true;
  let guard = 0;
  while (!session.step()) {
    if (session.progress < lastProgress) monotonic = false;
    lastProgress = session.progress;
    guard += 1;
    if (guard > 1000) break;
  }
  check('session: completes with a result and no failure',
    session.result !== null && session.failure === null);
  check('session: progress is monotonic', monotonic && guard <= 1000);
  check('session: triangleCount follows the mesh',
    session.triangleCount === prim('sphere').indices.length / 3,
    `got ${session.triangleCount}`);
}
{
  const cube = prim('cube');
  const open = {
    positions: cube.positions,
    indices: cube.indices.slice(0, cube.indices.length - 3),
  };
  const s = createGeneratedMeshSdfBake(open, 32);
  check('refusal: open mesh is not-closed, no result, step already done',
    s.failure === 'not-closed' && s.result === null && s.step() === true && s.progress === 1,
    `failure=${s.failure}`);
  check('refusal: sync bake of an open mesh is null',
    bakeGeneratedMeshSdfGrid(open, 32) === null);
}
{
  const cube = prim('cube');
  const flipped = { positions: cube.positions, indices: new Uint32Array(cube.indices) };
  const t = flipped.indices[0];
  flipped.indices[0] = flipped.indices[1];
  flipped.indices[1] = t;
  const s = createGeneratedMeshSdfBake(flipped, 32);
  check('refusal: one flipped triangle is not-closed (orientation gate)',
    s.failure === 'not-closed' && s.result === null, `failure=${s.failure}`);
}
{
  const empty = { positions: new Float32Array(0), indices: new Uint32Array(0) };
  const s = createGeneratedMeshSdfBake(empty, 32);
  check('refusal: empty mesh is no-geometry',
    s.failure === 'no-geometry' && s.result === null, `failure=${s.failure}`);
}

// --- 5. Bake determinism -------------------------------------------------------

{
  const mesh = prim('sphere');
  const a = bakeGeneratedMeshSdfGrid(mesh, 32);
  const b = bakeGeneratedMeshSdfGrid(mesh, 32);
  let same = a !== null && b !== null && a.grid.length === b.grid.length;
  if (same) {
    for (let i = 0; i < a.grid.length; i += 1) {
      if (a.grid[i] !== b.grid[i]) { same = false; break; }
    }
  }
  check('bake: deterministic (two bakes are byte-identical)', same);
}

// --- 6. Volume fill --------------------------------------------------------------

{
  const mesh = prim('sphere');
  const grid = bakeGeneratedMeshSdfGrid(mesh, 64);
  const fill = sampleGeneratedMeshVolume(mesh, 512);
  check('fill: sphere fill returns', fill !== null && grid !== null);
  if (fill && grid) {
    check('fill: exact count and result shape',
      fill.points.length === 512 * 3 && fill.normals.length === 512 * 3
        && fill.requestedMode === 'volume' && fill.effectiveMode === 'volume'
        && fill.fellBack === false && fill.closed === true
        && typeof fill.toppedUp === 'boolean');
    let allInside = true;
    let worst = -Infinity;
    for (let i = 0; i < 512; i += 1) {
      const d = queryMeshSdf(grid,
        fill.points[i * 3], fill.points[i * 3 + 1], fill.points[i * 3 + 2]);
      if (d > worst) worst = d;
      if (d > 1e-3) allInside = false;
    }
    check('fill: every point is inside the grid solid (<= 1e-3)', allInside,
      `worst=${worst}`);
    let normalsOk = true;
    for (let i = 0; i < 512; i += 1) {
      const len = Math.hypot(
        fill.normals[i * 3], fill.normals[i * 3 + 1], fill.normals[i * 3 + 2]);
      if (!near(len, 1, 1e-3)) normalsOk = false;
    }
    check('fill: normals are unit length', normalsOk);
    const again = sampleGeneratedMeshVolume(mesh, 512);
    let det = again !== null && again.points.length === fill.points.length;
    if (det) {
      for (let i = 0; i < fill.points.length; i += 1) {
        if (again.points[i] !== fill.points[i]) { det = false; break; }
      }
    }
    check('fill: deterministic (two fills are byte-identical)', det);
  }
}
{
  const mesh = prim('torus');
  const fill = sampleGeneratedMeshVolume(mesh, 256);
  check('fill: torus fill returns the exact count',
    fill !== null && fill.points.length === 256 * 3);
}
{
  const cube = prim('cube');
  const open = {
    positions: cube.positions,
    indices: cube.indices.slice(0, cube.indices.length - 3),
  };
  check('fill: open mesh returns null', sampleGeneratedMeshVolume(open, 64) === null);
}
{
  const fill = sampleGeneratedMeshVolume(prim('cube'));
  check('fill: default count is the morph sample count (8192)',
    fill !== null && fill.points.length === 8192 * 3);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
