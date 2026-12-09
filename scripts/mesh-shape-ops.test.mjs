// Mesh shape operations (Forma stage 2, milestone M2-3):
// sweeps, lofts and constructive through-holes.
//
// Every generated solid is put through the M2-0 verification
// equipment (lib/meshVerify.ts) and must come out watertight
// and consistently oriented, with the volume / genus the
// construction implies (for the holed extrusion the genus IS
// the hole count). Design:
// forma-integration/phase2-m23-impl-design-20261208.md
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.mesh-shape-ops-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const nearRel = (a, b, rel) => Math.abs(a - b) <= Math.abs(b) * rel;
const throws = (name, fn) => {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  check(name, threw, 'did not throw');
};
const bytesEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

await build({
  stdin: {
    contents: `
      export { generateSweepMesh, generateLoftMesh, generateHoledExtrudeMesh } from './lib/meshShapeOps.ts';
      export { verifyMeshGeometry } from './lib/meshVerify.ts';
      export { buildLoftMesh } from './lib/gpgpuShapeAuthoring.ts';
      export { bakeGeneratedMeshSdfGrid } from './lib/meshGenerateConnect.ts';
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
  generateSweepMesh,
  generateLoftMesh,
  generateHoledExtrudeMesh,
  verifyMeshGeometry,
  buildLoftMesh,
  bakeGeneratedMeshSdfGrid,
} = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// Shared expectations for every generated solid: the M2-0 gate.
const expectSolid = (name, mesh, { genus = 0, components = 1 } = {}) => {
  const r = verifyMeshGeometry(mesh);
  check(`${name}: watertight`, r.watertight === true,
    `b=${r.boundaryEdgeCount} nm=${r.nonManifoldEdgeCount}`);
  check(`${name}: consistently oriented`, r.consistentlyOriented === true,
    `oc=${r.orientationConflictCount}`);
  check(`${name}: no degenerate / duplicate faces`,
    r.degenerateFaceCount === 0 && r.duplicateFaceCount === 0,
    `deg=${r.degenerateFaceCount} dup=${r.duplicateFaceCount}`);
  check(`${name}: positive signed volume`, r.signedVolume > 0, `got ${r.signedVolume}`);
  check(`${name}: component count ${components}`, r.componentCount === components,
    `got ${r.componentCount}`);
  check(`${name}: genus ${genus} in every component`,
    r.components.every((c) => c.genus === genus),
    JSON.stringify(r.components.map((c) => c.genus)));
  return r;
};

const polyArea = (radius, seg) => 0.5 * seg * radius * radius * Math.sin((2 * Math.PI) / seg);

// --- 1. Sweep: straight path, square profile (= a prism) ----------------------

{
  const spec = {
    profile: 'square', size: 2, segments: 32,
    path: [[0, 0, -1.5], [0, 0, 1.5]], offset: [0, 0, 0],
  };
  const mesh = generateSweepMesh(spec);
  check('sweep straight: typed arrays',
    mesh.positions instanceof Float32Array && mesh.indices instanceof Uint32Array);
  const r = expectSolid('sweep straight', mesh);
  check('sweep straight: volume exactly 12 (area x length)',
    near(r.signedVolume, 12, 1e-6), `got ${r.signedVolume}`);
  check('sweep straight: bounds size 2,2,3',
    r.bounds !== null && r.bounds.size.every((v, i) => near(v, [2, 2, 3][i], 1e-6)),
    JSON.stringify(r.bounds));
}

// --- 2. Sweep: straight path, circle profile (= a cylinder) -------------------

{
  const mesh = generateSweepMesh({
    profile: 'circle', size: 2, segments: 64,
    path: [[0, 0, -2], [0, 0, 2]], offset: [0, 0, 0],
  });
  const r = expectSolid('sweep cylinder', mesh);
  check('sweep cylinder: volume within 0.5% of 4*pi',
    nearRel(r.signedVolume, 4 * Math.PI, 0.005), `got ${r.signedVolume}`);
}

// --- 3. Sweep: closed circular path (= a torus) --------------------------------

{
  const path = [];
  for (let i = 0; i < 48; i += 1) {
    const a = (i / 48) * Math.PI * 2;
    path.push([2 * Math.cos(a), 2 * Math.sin(a), 0]);
  }
  const mesh = generateSweepMesh({
    profile: 'circle', size: 0.6, segments: 32,
    path, closedPath: true, offset: [0, 0, 0],
  });
  const r = expectSolid('sweep torus', mesh, { genus: 1 });
  const analytic = 2 * Math.PI * Math.PI * 2 * 0.09; // 2 pi^2 R r^2
  check('sweep torus: volume within 3% of 2*pi^2*R*r^2',
    nearRel(r.signedVolume, analytic, 0.03), `got ${r.signedVolume} want ${analytic}`);
}

// --- 4. Sweep: L-shaped path -----------------------------------------------------

{
  const mesh = generateSweepMesh({
    profile: 'square', size: 1, segments: 32,
    path: [[0, 0, 0], [0, 0, 2], [2, 0, 2]], offset: [0, 0, 0],
  });
  const r = expectSolid('sweep L', mesh);
  // The corner station carries the 45-degree miter ring, so
  // the volume is the ruled-loft volume 2 + sqrt(2), not
  // area x path length (the miter cuts the corner).
  check('sweep L: volume is the mitered 2 + sqrt(2)',
    nearRel(r.signedVolume, 2 + Math.SQRT2, 1e-5), `got ${r.signedVolume}`);
}

// --- 5. Sweep: determinism and offset ---------------------------------------------

{
  const spec = {
    profile: 'square', size: 2, segments: 32,
    path: [[0, 0, -1.5], [0, 0, 1.5]], offset: [0, 0, 0],
  };
  const a = generateSweepMesh(spec);
  const b = generateSweepMesh(spec);
  check('sweep: deterministic (byte-identical repeat)',
    bytesEqual(a.positions, b.positions) && bytesEqual(a.indices, b.indices));
  const shifted = generateSweepMesh({ ...spec, offset: [1, 2, 3] });
  const r = verifyMeshGeometry(shifted);
  check('sweep: offset moves the bounds',
    r.bounds !== null &&
      r.bounds.min.every((v, i) => near(v, [0, 1, 1.5][i], 1e-6)) &&
      r.bounds.max.every((v, i) => near(v, [2, 3, 4.5][i], 1e-6)),
    JSON.stringify(r.bounds));
}

// --- 6. Sweep: malformed input throws ----------------------------------------------

{
  const base = { profile: 'square', size: 2, segments: 32, offset: [0, 0, 0] };
  throws('sweep: one-point path throws',
    () => generateSweepMesh({ ...base, path: [[0, 0, 0]] }));
  throws('sweep: duplicate consecutive points throw',
    () => generateSweepMesh({ ...base, path: [[0, 0, 0], [0, 0, 0], [0, 0, 1]] }));
  throws('sweep: reversing path throws',
    () => generateSweepMesh({ ...base, path: [[0, 0, 0], [0, 0, 1], [0, 0, 0.5]] }));
  throws('sweep: non-finite path point throws',
    () => generateSweepMesh({ ...base, path: [[0, 0, 0], [0, NaN, 1]] }));
  throws('sweep: closed path with 2 points throws',
    () => generateSweepMesh({ ...base, path: [[0, 0, 0], [0, 0, 1]], closedPath: true }));
  throws('sweep: self-intersecting (bowtie) profile throws',
    () => generateSweepMesh({
      profile: 'custom', size: 2, segments: 32,
      customPolygons: [[[0, 0], [2, 2], [2, 0], [0, 2]]],
      path: [[0, 0, 0], [0, 0, 1]], offset: [0, 0, 0],
    }));
}

// --- 7. Loft: two squares (a frustum, exact volume) ---------------------------------

{
  const section = (z, scale) => ({
    profile: 'square', size: 2, segments: 32,
    center: [0, 0], z, rotationDegrees: 0, scale,
  });
  const mesh = generateLoftMesh({ sections: [section(0, 1), section(3, 0.5)], offset: [0, 0, 0] });
  check('loft frustum: typed arrays',
    mesh.positions instanceof Float32Array && mesh.indices instanceof Uint32Array);
  const r = expectSolid('loft frustum', mesh);
  // h/3 * (A1 + A2 + sqrt(A1*A2)) = 1 * (4 + 1 + 2) = 7
  check('loft frustum: volume exactly 7', near(r.signedVolume, 7, 1e-6),
    `got ${r.signedVolume}`);
}

// --- 8. Loft: cross-check against the shape-authoring loft ---------------------------

{
  const mine = generateLoftMesh({
    sections: [
      { profile: 'circle', size: 2, segments: 24, center: [0, 0], z: 0, rotationDegrees: 0, scale: 1 },
      { profile: 'circle', size: 2, segments: 24, center: [0, 0], z: 2, rotationDegrees: 0, scale: 0.6 },
    ],
    offset: [0, 0, 0],
  });
  const r = expectSolid('loft circles', mine);
  const authored = buildLoftMesh({
    type: 'loft',
    sections: [
      { profile: 'circle', size: 2, segments: 24, z: 0, scale: 1, rotationDegrees: 0 },
      { profile: 'circle', size: 2, segments: 24, z: 2, scale: 0.6, rotationDegrees: 0 },
    ],
    pointsPerSection: 24,
    offset: [0, 0, 0],
  });
  const ra = verifyMeshGeometry(authored);
  check('loft circles: volume agrees with the authoring loft (0.01%)',
    nearRel(r.signedVolume, ra.signedVolume, 1e-4),
    `mine ${r.signedVolume} authored ${ra.signedVolume}`);
}

// --- 9. Loft: rotation and centre offset ------------------------------------------------

{
  const mesh = generateLoftMesh({
    sections: [
      { profile: 'square', size: 2, segments: 32, center: [0, 0], z: 0, rotationDegrees: 0, scale: 1 },
      { profile: 'square', size: 2, segments: 32, center: [1, 0.5], z: 2, rotationDegrees: 45, scale: 1 },
    ],
    offset: [0, 0, 0],
  });
  const r = expectSolid('loft rotated', mesh);
  // Top square rotated 45 degrees: half-diagonal sqrt(2) around (1, 0.5).
  // x spans the bottom square's -1 to the top's 1 + sqrt(2);
  // y spans the bottom's -1 to the top's 0.5 + sqrt(2).
  check('loft rotated: bounds size x = 2 + sqrt(2), y = 1.5 + sqrt(2), z 2',
    r.bounds !== null &&
      near(r.bounds.size[0], 2 + Math.SQRT2, 0.01) &&
      near(r.bounds.size[1], 1.5 + Math.SQRT2, 0.01) &&
      near(r.bounds.size[2], 2, 1e-6),
    JSON.stringify(r.bounds));
}

// --- 10. Loft: three sections, determinism -------------------------------------------------

{
  const spec = {
    sections: [
      { profile: 'circle', size: 2, segments: 24, center: [0, 0], z: 0, rotationDegrees: 0, scale: 1 },
      { profile: 'circle', size: 2, segments: 24, center: [0, 0], z: 1, rotationDegrees: 0, scale: 1.5 },
      { profile: 'circle', size: 2, segments: 24, center: [0, 0], z: 3, rotationDegrees: 0, scale: 0.5 },
    ],
    offset: [0, 0, 0],
  };
  const a = generateLoftMesh(spec);
  expectSolid('loft 3 sections', a);
  const b = generateLoftMesh(spec);
  check('loft: deterministic (byte-identical repeat)',
    bytesEqual(a.positions, b.positions) && bytesEqual(a.indices, b.indices));
}

// --- 11. Loft: malformed input throws ---------------------------------------------------------

{
  const section = (over) => ({
    profile: 'square', size: 2, segments: 32,
    center: [0, 0], z: 0, rotationDegrees: 0, scale: 1, ...over,
  });
  throws('loft: one section throws',
    () => generateLoftMesh({ sections: [section({})], offset: [0, 0, 0] }));
  throws('loft: non-ascending z throws',
    () => generateLoftMesh({ sections: [section({ z: 1 }), section({ z: 1 })], offset: [0, 0, 0] }));
  throws('loft: descending z throws',
    () => generateLoftMesh({ sections: [section({ z: 2 }), section({ z: 1 })], offset: [0, 0, 0] }));
  throws('loft: zero scale throws',
    () => generateLoftMesh({ sections: [section({}), section({ z: 1, scale: 0 })], offset: [0, 0, 0] }));
  throws('loft: mismatched section structure throws',
    () => generateLoftMesh({
      sections: [section({}), section({ z: 1, profile: 'circle', segments: 8 })],
      offset: [0, 0, 0],
    }));
}

// --- 12. Holed extrusion: one hole --------------------------------------------------------------

{
  const spec = {
    profile: 'square', size: 4, segments: 32, height: 2,
    holes: [{ center: [0, 0], radius: 0.5, segments: 64 }], offset: [0, 0, 0],
  };
  const mesh = generateHoledExtrudeMesh(spec);
  check('holed: typed arrays',
    mesh.positions instanceof Float32Array && mesh.indices instanceof Uint32Array);
  const r = expectSolid('holed one hole', mesh, { genus: 1 });
  const expected = (16 - polyArea(0.5, 64)) * 2;
  check('holed one hole: volume = (outer - hole polygon area) x height',
    nearRel(r.signedVolume, expected, 1e-4), `got ${r.signedVolume} want ${expected}`);
  check('holed one hole: bounds size 4,4,2',
    r.bounds !== null && r.bounds.size.every((v, i) => near(v, [4, 4, 2][i], 1e-6)),
    JSON.stringify(r.bounds));
}

// --- 13. Holed extrusion: two holes -----------------------------------------------------------------

{
  const mesh = generateHoledExtrudeMesh({
    profile: 'square', size: 4, segments: 32, height: 1,
    holes: [
      { center: [-1, 0], radius: 0.4, segments: 32 },
      { center: [1, 0], radius: 0.4, segments: 32 },
    ],
    offset: [0, 0, 0],
  });
  const r = expectSolid('holed two holes', mesh, { genus: 2 });
  const expected = 16 - 2 * polyArea(0.4, 32);
  check('holed two holes: volume matches',
    nearRel(r.signedVolume, expected, 1e-4), `got ${r.signedVolume} want ${expected}`);
}

// --- 14. Holed extrusion: circle profile --------------------------------------------------------------

{
  const mesh = generateHoledExtrudeMesh({
    profile: 'circle', size: 4, segments: 48, height: 1,
    holes: [{ center: [0, 0], radius: 0.5, segments: 32 }],
    offset: [0, 0, 0],
  });
  const r = expectSolid('holed circle', mesh, { genus: 1 });
  const expected = polyArea(2, 48) - polyArea(0.5, 32);
  check('holed circle: volume matches',
    nearRel(r.signedVolume, expected, 1e-4), `got ${r.signedVolume} want ${expected}`);
}

// --- 15. Holed extrusion: concave (L) profile with a hole ------------------------------------------------

{
  const lPoly = [[-2, -2], [2, -2], [2, 0], [0, 0], [0, 2], [-2, 2]];
  const mesh = generateHoledExtrudeMesh({
    profile: 'custom', size: 2, segments: 32, height: 1,
    customPolygons: [lPoly],
    holes: [{ center: [-1, -1], radius: 0.5, segments: 32 }],
    offset: [0, 0, 0],
  });
  const r = expectSolid('holed L profile', mesh, { genus: 1 });
  const expected = 12 - polyArea(0.5, 32); // L area = 16 - 4 = 12
  check('holed L profile: volume matches',
    nearRel(r.signedVolume, expected, 1e-4), `got ${r.signedVolume} want ${expected}`);
}

// --- 16. Holed extrusion: two outer polygons, one holed ------------------------------------------------------

{
  const sq = (cx) => [[cx - 1, -1], [cx + 1, -1], [cx + 1, 1], [cx - 1, 1]];
  const mesh = generateHoledExtrudeMesh({
    profile: 'custom', size: 2, segments: 32, height: 1,
    customPolygons: [sq(-2.5), sq(2.5)],
    holes: [{ center: [-2.5, 0], radius: 0.4, segments: 32 }],
    offset: [0, 0, 0],
  });
  const r = verifyMeshGeometry(mesh);
  check('holed two outers: watertight and oriented',
    r.watertight === true && r.consistentlyOriented === true &&
      r.degenerateFaceCount === 0 && r.duplicateFaceCount === 0,
    `b=${r.boundaryEdgeCount} nm=${r.nonManifoldEdgeCount} oc=${r.orientationConflictCount}`);
  check('holed two outers: 2 components, genera 1 and 0',
    r.componentCount === 2 &&
      r.components.map((c) => c.genus).sort().join(',') === '0,1',
    JSON.stringify(r.components.map((c) => c.genus)));
  const expected = 8 - polyArea(0.4, 32); // two 2x2 squares, one hole
  check('holed two outers: volume matches',
    nearRel(r.signedVolume, expected, 1e-4), `got ${r.signedVolume} want ${expected}`);
}

// --- 17. Holed extrusion: malformed input throws ---------------------------------------------------------------

{
  const base = { profile: 'square', size: 4, segments: 32, height: 1, offset: [0, 0, 0] };
  throws('holed: no holes throws',
    () => generateHoledExtrudeMesh({ ...base, holes: [] }));
  throws('holed: zero radius throws',
    () => generateHoledExtrudeMesh({ ...base, holes: [{ center: [0, 0], radius: 0, segments: 32 }] }));
  throws('holed: hole crossing the boundary throws',
    () => generateHoledExtrudeMesh({ ...base, holes: [{ center: [1.8, 0], radius: 0.5, segments: 32 }] }));
  throws('holed: hole outside the profile throws',
    () => generateHoledExtrudeMesh({ ...base, holes: [{ center: [5, 5], radius: 0.5, segments: 32 }] }));
  throws('holed: overlapping holes throw',
    () => generateHoledExtrudeMesh({
      ...base,
      holes: [
        { center: [0, 0], radius: 0.6, segments: 32 },
        { center: [0.8, 0], radius: 0.6, segments: 32 },
      ],
    }));
  throws('holed: hole tangent to the boundary throws',
    () => generateHoledExtrudeMesh({ ...base, holes: [{ center: [1.5, 0], radius: 0.5, segments: 32 }] }));
}

// --- 18. Holed extrusion: determinism ------------------------------------------------------------------------------

{
  const spec = {
    profile: 'square', size: 4, segments: 32, height: 2,
    holes: [{ center: [0, 0], radius: 0.5, segments: 64 }], offset: [0, 0, 0],
  };
  const a = generateHoledExtrudeMesh(spec);
  const b = generateHoledExtrudeMesh(spec);
  check('holed: deterministic (byte-identical repeat)',
    bytesEqual(a.positions, b.positions) && bytesEqual(a.indices, b.indices));
}

// --- 19. Connection: the M2-2 bake accepts all three operations ------------------------------------------------------

{
  const swept = generateSweepMesh({
    profile: 'square', size: 2, segments: 32,
    path: [[0, 0, -1.5], [0, 0, 1.5]], offset: [0, 0, 0],
  });
  check('connection: swept mesh bakes through the M2-2 gate',
    bakeGeneratedMeshSdfGrid(swept, 32) !== null);
  const lofted = generateLoftMesh({
    sections: [
      { profile: 'square', size: 2, segments: 32, center: [0, 0], z: 0, rotationDegrees: 0, scale: 1 },
      { profile: 'square', size: 2, segments: 32, center: [0, 0], z: 3, rotationDegrees: 0, scale: 0.5 },
    ],
    offset: [0, 0, 0],
  });
  check('connection: lofted mesh bakes through the M2-2 gate',
    bakeGeneratedMeshSdfGrid(lofted, 32) !== null);
  const holed = generateHoledExtrudeMesh({
    profile: 'square', size: 4, segments: 32, height: 2,
    holes: [{ center: [0, 0], radius: 0.5, segments: 64 }], offset: [0, 0, 0],
  });
  check('connection: holed mesh bakes through the M2-2 gate',
    bakeGeneratedMeshSdfGrid(holed, 32) !== null);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
