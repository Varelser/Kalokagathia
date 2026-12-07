// Mesh verification (Forma stage 2, milestone M2-0): the
// generation-independent mesh checker — welding, manifoldness,
// orientation consistency, components / Euler / genus, signed volume,
// area, bounds, degenerate and duplicate faces.
//
// Design: forma-integration/phase2-m20-impl-design-20261207.md
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.mesh-verify-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

await build({
  stdin: {
    contents: `export { verifyMeshGeometry } from './lib/meshVerify.ts';`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: BUNDLE,
});
const { verifyMeshGeometry } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// --- Shape builders -------------------------------------------------------

// Closed cube, side 2 centred on the origin, outward winding.
const CUBE_POS = [
  -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1,
  -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
];
const CUBE_IDX = [
  0, 2, 1, 0, 3, 2, // bottom
  4, 5, 6, 4, 6, 7, // top
  0, 1, 5, 0, 5, 4, // front
  3, 7, 6, 3, 6, 2, // back
  0, 4, 7, 0, 7, 3, // left
  1, 2, 6, 1, 6, 5, // right
];
const cube = (dx = 0) => ({
  positions: CUBE_POS.map((v, i) => (i % 3 === 0 ? v + dx : v)),
  indices: CUBE_IDX.slice(),
});

// Parametric torus, R = 2, r = 0.5.
const torus = (nu = 16, nv = 8) => {
  const positions = [];
  const indices = [];
  for (let i = 0; i < nu; i += 1) {
    for (let j = 0; j < nv; j += 1) {
      const th = (i / nu) * Math.PI * 2;
      const ph = (j / nv) * Math.PI * 2;
      const ring = 2 + 0.5 * Math.cos(ph);
      positions.push(ring * Math.cos(th), ring * Math.sin(th), 0.5 * Math.sin(ph));
    }
  }
  const at = (i, j) => ((i % nu) * nv + (j % nv));
  for (let i = 0; i < nu; i += 1) {
    for (let j = 0; j < nv; j += 1) {
      const a = at(i, j);
      const b = at(i + 1, j);
      const c = at(i + 1, j + 1);
      const d = at(i, j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }
  return { positions, indices };
};

// --- 1. Closed cube ---------------------------------------------------------

{
  const r = verifyMeshGeometry(cube());
  check('cube: welded vertex count 8', r.vertexCount === 8, `got ${r.vertexCount}`);
  check('cube: face count 12', r.faceCount === 12, `got ${r.faceCount}`);
  check('cube: edge count 18', r.edgeCount === 18, `got ${r.edgeCount}`);
  check('cube: one component', r.componentCount === 1, `got ${r.componentCount}`);
  check('cube: euler 2', r.eulerCharacteristic === 2, `got ${r.eulerCharacteristic}`);
  check('cube: genus 0', r.components[0]?.genus === 0, `got ${r.components[0]?.genus}`);
  check('cube: signed volume +8', near(r.signedVolume, 8, 1e-9), `got ${r.signedVolume}`);
  check('cube: surface area 24', near(r.surfaceArea, 24, 1e-9), `got ${r.surfaceArea}`);
  check('cube: bounds size 2,2,2',
    r.bounds !== null && r.bounds.size.every((s) => near(s, 2, 1e-9)),
    JSON.stringify(r.bounds));
  check('cube: watertight', r.watertight === true);
  check('cube: no boundary / non-manifold / conflicts',
    r.boundaryEdgeCount === 0 && r.nonManifoldEdgeCount === 0 && r.orientationConflictCount === 0,
    `b=${r.boundaryEdgeCount} nm=${r.nonManifoldEdgeCount} oc=${r.orientationConflictCount}`);
  check('cube: no degenerate / duplicate faces',
    r.degenerateFaceCount === 0 && r.duplicateFaceCount === 0);
}

// --- 2. Cube as an unwelded triangle soup -----------------------------------

{
  const soup = [];
  for (let f = 0; f < CUBE_IDX.length; f += 3) {
    for (let k = 0; k < 3; k += 1) {
      const v = CUBE_IDX[f + k];
      soup.push(CUBE_POS[v * 3], CUBE_POS[v * 3 + 1], CUBE_POS[v * 3 + 2]);
    }
  }
  const r = verifyMeshGeometry({ positions: soup });
  check('soup cube: input vertices 36', r.inputVertexCount === 36, `got ${r.inputVertexCount}`);
  check('soup cube: welds to 8 vertices', r.vertexCount === 8, `got ${r.vertexCount}`);
  check('soup cube: watertight after welding', r.watertight === true);
  check('soup cube: volume +8', near(r.signedVolume, 8, 1e-9), `got ${r.signedVolume}`);
}

// --- 3. Open box (cube without the top face) --------------------------------

{
  const open = cube();
  open.indices = CUBE_IDX.filter((_, i) => {
    const f = Math.floor(i / 3);
    return f !== 2 && f !== 3; // drop the two top triangles
  });
  const r = verifyMeshGeometry(open);
  check('open box: 10 faces', r.faceCount === 10, `got ${r.faceCount}`);
  check('open box: 4 boundary edges', r.boundaryEdgeCount === 4, `got ${r.boundaryEdgeCount}`);
  check('open box: not closed, not watertight', r.closed === false && r.watertight === false);
  check('open box: genus withheld (null)', r.components[0]?.genus === null,
    `got ${r.components[0]?.genus}`);
}

// --- 4. Torus ----------------------------------------------------------------

{
  const r = verifyMeshGeometry(torus(32, 16));
  check('torus: euler 0', r.eulerCharacteristic === 0, `got ${r.eulerCharacteristic}`);
  check('torus: genus 1', r.components[0]?.genus === 1, `got ${r.components[0]?.genus}`);
  check('torus: watertight and oriented', r.watertight === true && r.consistentlyOriented === true,
    `oc=${r.orientationConflictCount}`);
  check('torus: volume near analytic 2*pi^2*R*r^2',
    near(r.signedVolume, 2 * Math.PI * Math.PI * 2 * 0.25, 0.35),
    `got ${r.signedVolume}`);
}

// --- 5. Two disjoint cubes ----------------------------------------------------

{
  const a = cube();
  const b = cube(5);
  const positions = [...a.positions, ...b.positions];
  const indices = [...a.indices, ...b.indices.map((i) => i + 8)];
  const r = verifyMeshGeometry({ positions, indices });
  check('two cubes: 2 components', r.componentCount === 2, `got ${r.componentCount}`);
  check('two cubes: each genus 0',
    r.components.every((c) => c.genus === 0), JSON.stringify(r.components.map((c) => c.genus)));
  check('two cubes: total volume 16', near(r.volume, 16, 1e-9), `got ${r.volume}`);
  check('two cubes: total euler 4', r.eulerCharacteristic === 4, `got ${r.eulerCharacteristic}`);
}

// --- 6. One flipped face -------------------------------------------------------

{
  const flipped = cube();
  // Reverse the first triangle (0,2,1) -> (0,1,2).
  flipped.indices[1] = 1;
  flipped.indices[2] = 2;
  const r = verifyMeshGeometry(flipped);
  check('flipped face: orientation conflicts detected',
    r.orientationConflictCount === 3, `got ${r.orientationConflictCount}`);
  check('flipped face: not consistently oriented', r.consistentlyOriented === false);
  check('flipped face: genus withheld (null)', r.components[0]?.genus === null);
  check('flipped face: still edge-closed', r.closed === true && r.edgeManifold === true);
}

// --- 7. Non-manifold edge (three faces on one edge) ----------------------------

{
  const positions = [
    0, 0, 0, 1, 0, 0, // shared edge A-B
    0, 1, 0, 0, -1, 0, 0, 0, 1, // three apexes
  ];
  const indices = [0, 1, 2, 1, 0, 3, 0, 1, 4];
  const r = verifyMeshGeometry({ positions, indices });
  check('fan: non-manifold edge counted once',
    r.nonManifoldEdgeCount === 1, `got ${r.nonManifoldEdgeCount}`);
  check('fan: not edge-manifold, not watertight',
    r.edgeManifold === false && r.watertight === false);
}

// --- 8. Degenerate face is reported and excluded --------------------------------

{
  const soup = [];
  for (let f = 0; f < CUBE_IDX.length; f += 3) {
    for (let k = 0; k < 3; k += 1) {
      const v = CUBE_IDX[f + k];
      soup.push(CUBE_POS[v * 3], CUBE_POS[v * 3 + 1], CUBE_POS[v * 3 + 2]);
    }
  }
  soup.push(0, 0, 0, 0, 0, 0, 1, 0, 0); // collapsed triangle
  const r = verifyMeshGeometry({ positions: soup });
  check('degenerate: counted once', r.degenerateFaceCount === 1, `got ${r.degenerateFaceCount}`);
  check('degenerate: excluded from analysis (12 faces)',
    r.faceCount === 12, `got ${r.faceCount}`);
  check('degenerate: cube still watertight, volume intact',
    r.watertight === true && near(r.signedVolume, 8, 1e-9), `vol=${r.signedVolume}`);
}

// --- 9. Duplicate face ------------------------------------------------------------

{
  const dup = cube();
  dup.indices = [...CUBE_IDX, 0, 2, 1]; // repeat the first triangle
  const r = verifyMeshGeometry(dup);
  check('duplicate: counted once', r.duplicateFaceCount === 1, `got ${r.duplicateFaceCount}`);
  check('duplicate: its edges become non-manifold',
    r.nonManifoldEdgeCount === 3, `got ${r.nonManifoldEdgeCount}`);
}

// --- 10. Weld tolerance -------------------------------------------------------------

{
  // A quad split into two triangles, with one corner duplicated at a
  // 1e-6 offset: welded at the default tolerance, open at tolerance 0.
  const positions = [
    0, 0, 0, 1, 0, 0, 1, 1, 0,
    0, 0, 0, 1.000001, 1, 0, 0, 1, 0,
  ];
  const welded = verifyMeshGeometry({ positions });
  check('weld: 1e-6 offset welds at default tolerance',
    welded.vertexCount === 4, `got ${welded.vertexCount}`);
  check('weld: quad rim has 4 boundary edges after welding',
    welded.boundaryEdgeCount === 4, `got ${welded.boundaryEdgeCount}`);
  const exact = verifyMeshGeometry({ positions }, { weldTolerance: 0 });
  check('weld: tolerance 0 keeps the offset vertex separate',
    exact.vertexCount === 5, `got ${exact.vertexCount}`);
}

// --- 11. Tetrahedron ------------------------------------------------------------------

{
  const s = Math.sqrt(3) / 2;
  const positions = [0, 0, 0, 1, 0, 0, 0.5, s, 0, 0.5, s / 3, Math.sqrt(2 / 3)];
  const indices = [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
  const r = verifyMeshGeometry({ positions, indices });
  check('tetra: V4 F4 E6', r.vertexCount === 4 && r.faceCount === 4 && r.edgeCount === 6,
    `V=${r.vertexCount} F=${r.faceCount} E=${r.edgeCount}`);
  check('tetra: genus 0 and watertight', r.components[0]?.genus === 0 && r.watertight === true);
  check('tetra: positive volume', r.signedVolume > 0, `got ${r.signedVolume}`);
}

// --- 12. Malformed input throws ---------------------------------------------------------

{
  let threwNonFinite = false;
  try {
    verifyMeshGeometry({ positions: [0, 0, 0, Number.NaN, 0, 0, 1, 0, 0] });
  } catch {
    threwNonFinite = true;
  }
  check('malformed: non-finite position throws', threwNonFinite);
  let threwRange = false;
  try {
    verifyMeshGeometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 7] });
  } catch {
    threwRange = true;
  }
  check('malformed: out-of-range index throws', threwRange);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
