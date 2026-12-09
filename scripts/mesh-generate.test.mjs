// Mesh generation (Forma stage 2, milestone M2-1): the own
// generator for the basic solids, extrusions and revolves.
//
// Every generated solid is put through the M2-0 verification
// equipment (lib/meshVerify.ts) and must come out watertight and
// consistently oriented, with the analytic volume / genus of the
// shape it claims to be. Design:
// forma-integration/phase2-m21-impl-design-20261208.md
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.mesh-generate-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const nearRel = (a, b, rel) => Math.abs(a - b) <= Math.abs(b) * rel;

await build({
  stdin: {
    contents: `
      export { generatePrimitiveMesh, generateExtrudeMesh, generateRevolveMesh } from './lib/meshGenerate.ts';
      export { verifyMeshGeometry } from './lib/meshVerify.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: BUNDLE,
});
const { generatePrimitiveMesh, generateExtrudeMesh, generateRevolveMesh, verifyMeshGeometry } =
  await import(pathToFileURL(BUNDLE).href);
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

const prim = (kind, size = 2, segments = 64, offset = [0, 0, 0]) =>
  generatePrimitiveMesh({ kind, size, segments, offset });

// --- 1. Cube -----------------------------------------------------------------

{
  const mesh = prim('cube');
  check('cube: typed arrays', mesh.positions instanceof Float32Array && mesh.indices instanceof Uint32Array);
  const r = expectSolid('cube', mesh);
  check('cube: V8 F12', r.vertexCount === 8 && r.faceCount === 12,
    `V=${r.vertexCount} F=${r.faceCount}`);
  check('cube: volume exactly 8', near(r.signedVolume, 8, 1e-9), `got ${r.signedVolume}`);
  check('cube: bounds size 2,2,2',
    r.bounds !== null && r.bounds.size.every((v) => near(v, 2, 1e-9)),
    JSON.stringify(r.bounds));
}

// --- 2. Sphere -----------------------------------------------------------------

{
  const mesh = prim('sphere', 2, 64);
  const r = expectSolid('sphere', mesh);
  check('sphere: volume within 1% of 4*pi/3',
    nearRel(r.signedVolume, (4 / 3) * Math.PI, 0.01), `got ${r.signedVolume}`);
  check('sphere: bounds size 2,2,2',
    r.bounds !== null && r.bounds.size.every((v) => near(v, 2, 1e-9)),
    JSON.stringify(r.bounds));
}

// --- 3. Cylinder -----------------------------------------------------------------

{
  const mesh = prim('cylinder', 2, 64);
  const r = expectSolid('cylinder', mesh);
  check('cylinder: volume within 0.5% of 2*pi',
    nearRel(r.signedVolume, 2 * Math.PI, 0.005), `got ${r.signedVolume}`);
  check('cylinder: bounds size 2,2,2',
    r.bounds !== null && r.bounds.size.every((v) => near(v, 2, 1e-9)),
    JSON.stringify(r.bounds));
}

// --- 4. Cone (the existing frustum: radii size/4 -> size/2) -----------------------

{
  const mesh = prim('cone', 2, 64);
  const r = expectSolid('cone', mesh);
  const analytic = (Math.PI * 2 / 3) * (1 + 0.5 + 0.25); // pi*h/3*(R^2+R*r+r^2)
  check('cone: volume within 1% of the frustum value',
    nearRel(r.signedVolume, analytic, 0.01), `got ${r.signedVolume} want ${analytic}`);
}

// --- 5. Torus -----------------------------------------------------------------------

{
  const mesh = prim('torus', 2, 64);
  const r = expectSolid('torus', mesh, { genus: 1 });
  const analytic = 2 * Math.PI * Math.PI * 1 * 0.09; // 2 pi^2 R tube^2
  check('torus: volume within 6% of 2*pi^2*R*tube^2',
    nearRel(r.signedVolume, analytic, 0.06), `got ${r.signedVolume} want ${analytic}`);
  check('torus: bounds x/y 2.6, z 0.6',
    r.bounds !== null && near(r.bounds.size[0], 2.6, 1e-6) && near(r.bounds.size[1], 2.6, 1e-6) &&
    near(r.bounds.size[2], 0.6, 1e-6),
    JSON.stringify(r.bounds));
}

// --- 6. Offset -------------------------------------------------------------------------

{
  const mesh = prim('cube', 2, 32, [1, 2, 3]);
  const r = verifyMeshGeometry(mesh);
  check('offset cube: bounds min 0,1,2',
    r.bounds !== null && near(r.bounds.min[0], 0, 1e-9) && near(r.bounds.min[1], 1, 1e-9) &&
    near(r.bounds.min[2], 2, 1e-9),
    JSON.stringify(r.bounds));
}

// --- 7. Extrude: square profile -------------------------------------------------------------

{
  const mesh = generateExtrudeMesh({
    profile: 'square', size: 2, segments: 4, height: 3,
    divisions: 0, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0],
  });
  const r = expectSolid('extrude square', mesh);
  check('extrude square: volume exactly 12', near(r.signedVolume, 12, 1e-9),
    `got ${r.signedVolume}`);
  check('extrude square: bounds z size 3',
    r.bounds !== null && near(r.bounds.size[2], 3, 1e-9), JSON.stringify(r.bounds));
}

// --- 8. Extrude: circle profile -----------------------------------------------------------------

{
  const mesh = generateExtrudeMesh({
    profile: 'circle', size: 2, segments: 32, height: 2,
    divisions: 0, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0],
  });
  const r = expectSolid('extrude circle', mesh);
  check('extrude circle: volume within 1% of 2*pi',
    nearRel(r.signedVolume, 2 * Math.PI, 0.01), `got ${r.signedVolume}`);
}

// --- 9. Extrude: polygon profile (hexagon prism) ----------------------------------------------------

{
  const mesh = generateExtrudeMesh({
    profile: 'polygon', size: 2, segments: 6, height: 2,
    divisions: 0, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0],
  });
  const r = expectSolid('extrude hexagon', mesh);
  const area = 3 * Math.sin(Math.PI / 3); // (n/2) R^2 sin(2pi/n), R = 1
  check('extrude hexagon: volume is polygon area * height',
    near(r.signedVolume, area * 2, 1e-6), `got ${r.signedVolume} want ${area * 2}`);
}

// --- 10. Extrude: scaleTop ------------------------------------------------------------------------------

{
  const mesh = generateExtrudeMesh({
    profile: 'square', size: 2, segments: 4, height: 3,
    divisions: 2, twistDegrees: 0, scaleTop: 0.5, offset: [0, 0, 0],
  });
  const r = expectSolid('extrude scaleTop', mesh);
  // Linear scale 1 -> 0.5: V = h * A * (1 + s + s^2) / 3 = 3 * 4 * 1.75 / 3.
  check('extrude scaleTop: volume exactly 7', near(r.signedVolume, 7, 1e-6),
    `got ${r.signedVolume}`);
}

// --- 11. Extrude: twist -------------------------------------------------------------------------------------

{
  const mesh = generateExtrudeMesh({
    profile: 'square', size: 2, segments: 4, height: 3,
    divisions: 4, twistDegrees: 90, scaleTop: 1, offset: [0, 0, 0],
  });
  const r = expectSolid('extrude twist', mesh);
  // A twisted prism is not volume-preserving: the discrete
  // construction (divisions + 1 steps, the side diagonal that
  // bows outward) gives 13.040294... for this spec, matching the
  // library construction's measured volume to 7 digits (cross-
  // checked against manifold-3d during the M2-1 implementation).
  check('extrude twist: volume matches the measured twisted-prism value',
    near(r.signedVolume, 13.040294, 1e-3), `got ${r.signedVolume}`);
}

// --- 12. Extrude: custom concave (L) profile ---------------------------------------------------------------------

{
  const mesh = generateExtrudeMesh({
    profile: 'custom', size: 1, segments: 4, height: 2,
    divisions: 0, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0],
    customPolygons: [[[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]]],
  });
  const r = expectSolid('extrude L', mesh);
  check('extrude L: volume is area 3 * height 2', near(r.signedVolume, 6, 1e-6),
    `got ${r.signedVolume}`);
}

// --- 13. Extrude: two disjoint custom squares -----------------------------------------------------------------------

{
  const mesh = generateExtrudeMesh({
    profile: 'custom', size: 1, segments: 4, height: 1,
    divisions: 0, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0],
    customPolygons: [
      [[0, 0], [1, 0], [1, 1], [0, 1]],
      [[3, 0], [4, 0], [4, 1], [3, 1]],
    ],
  });
  const r = expectSolid('extrude two squares', mesh, { components: 2 });
  check('extrude two squares: total volume 2', near(r.signedVolume, 2, 1e-6),
    `got ${r.signedVolume}`);
}

// --- 14. Extrude: self-intersecting profile is rejected --------------------------------------------------------------

{
  let threw = false;
  try {
    generateExtrudeMesh({
      profile: 'custom', size: 1, segments: 4, height: 1,
      divisions: 0, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0],
      customPolygons: [[[0, 0], [2, 2], [2, 0], [0, 2]]],
    });
  } catch {
    threw = true;
  }
  check('extrude bowtie: throws', threw);
}

// --- 15. Revolve: barrel (closed loop touching the axis at both ends) ----------------------------------------------------

{
  const mesh = generateRevolveMesh({
    profile: [[0, -1], [0.8, -1], [1, 0], [0.8, 1], [0, 1]],
    segments: 64,
    offset: [0, 0, 0],
  });
  const r = expectSolid('revolve barrel', mesh);
  const frustum = (r1, r2, h) =>
    (Math.PI * h / 3) * (r1 * r1 + r1 * r2 + r2 * r2);
  const analytic = frustum(0.8, 1, 1) + frustum(1, 0.8, 1);
  check('revolve barrel: volume within 1% of the frustum sum',
    nearRel(r.signedVolume, analytic, 0.01), `got ${r.signedVolume} want ${analytic}`);
}

// --- 16. Revolve: torus from a circle profile ------------------------------------------------------------------------------

{
  const profile = [];
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2;
    profile.push([1 + 0.3 * Math.cos(a), 0.3 * Math.sin(a)]);
  }
  const mesh = generateRevolveMesh({ profile, segments: 48, offset: [0, 0, 0] });
  const r = expectSolid('revolve torus', mesh, { genus: 1 });
  const analytic = 2 * Math.PI * Math.PI * 1 * 0.09;
  check('revolve torus: volume within 6% of 2*pi^2*R*tube^2',
    nearRel(r.signedVolume, analytic, 0.06), `got ${r.signedVolume} want ${analytic}`);
}

// --- 17. Revolve: open profile with both ends on the axis ---------------------------------------------------------------------

{
  // A pointed dome: axis -> out -> up -> axis, not closed in the
  // list; the axis edge closes it.
  const mesh = generateRevolveMesh({
    profile: [[0, 0], [1, 0], [0.7, 0.8], [0, 1.2]],
    segments: 48,
    offset: [0, 0, 0],
  });
  const r = expectSolid('revolve dome', mesh);
  check('revolve dome: positive volume', r.signedVolume > 0.5, `got ${r.signedVolume}`);
}

// --- 18. Revolve: malformed profiles throw -------------------------------------------------------------------------------------

{
  const bad = [
    [[-1, 0], [1, 0], [0, 1]], // negative radius
    [[0, 0], [1, 1]], // fewer than 3 points
    [[0, 0], [1, 0], [1, 0], [0, 1]], // zero-length edge
  ];
  bad.forEach((profile, i) => {
    let threw = false;
    try {
      generateRevolveMesh({ profile, segments: 16, offset: [0, 0, 0] });
    } catch {
      threw = true;
    }
    check(`revolve bad profile ${i}: throws`, threw);
  });
}

// --- 19. Determinism ------------------------------------------------------------------------------------------------------------

{
  const a = prim('sphere', 2, 32);
  const b = prim('sphere', 2, 32);
  const same =
    a.positions.length === b.positions.length &&
    a.indices.length === b.indices.length &&
    a.positions.every((v, i) => v === b.positions[i]) &&
    a.indices.every((v, i) => v === b.indices[i]);
  check('determinism: same spec, byte-identical arrays', same);
}

// --- 20. Malformed primitive spec throws -------------------------------------------------------------------------------------------

{
  let threw = false;
  try {
    generatePrimitiveMesh({ kind: 'sphere', size: Number.NaN, segments: 16, offset: [0, 0, 0] });
  } catch {
    threw = true;
  }
  check('primitive: non-finite size throws', threw);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
