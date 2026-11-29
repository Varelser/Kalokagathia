/**
 * Ki-14 USDA writer round-trip tests.
 * Generate -> parse back with the bundled minimal parser -> compare
 * prim paths, conventions, counts and values. Run: node test_roundtrip.mjs
 */
import { writeFileSync } from 'node:fs';
import {
  buildUsdaMesh,
  buildUsdaPoints,
  buildUsdaScene,
  parseUsda,
  pointsFromPointCloudTexels,
  sanitizePrimName,
} from './usdaWriter.mjs';

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} ${detail}`); }
}
function eqArr(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
function throws(name, fn) {
  try { fn(); check(name, false, '(did not throw)'); } catch { check(name, true); }
}

// Fixtures: tetrahedron mesh (product CsgResultData shape) + point set.
const tetraPositions = new Float32Array([
  0, 0, 0, 1.5, 0, 0, 0.5, 1.25, 0, 0.25, 0.5, 2,
]);
const tetraIndices = new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]);
const pointPositions = [0.1, 0.2, 0.3, -1, 2.5, 0, 3, -0.125, 4.75, 0, 0, -2];
const pointColors = [1, 0, 0, 0, 0.5, 0, 0, 0, 1, 0.25, 0.75, 0.5];
const pointRadii = [0.05, 0.1, 0.2, 0.333];

// 1. Header conventions
{
  const doc = buildUsdaMesh({ name: 'CsgResult', positions: tetraPositions, indices: tetraIndices });
  const parsed = parseUsda(doc);
  check('header: upAxis is Y (product convention)', parsed.upAxis === 'Y', parsed.upAxis);
  check('header: metersPerUnit is 1', parsed.metersPerUnit === 1, String(parsed.metersPerUnit));
  check('header: defaultPrim is World', parsed.defaultPrim === 'World', parsed.defaultPrim);
  check('header: text starts with #usda 1.0', doc.startsWith('#usda 1.0'));
}

// 2. Mesh round-trip
{
  const doc = buildUsdaMesh({ name: 'CsgResult', positions: tetraPositions, indices: tetraIndices });
  const parsed = parseUsda(doc);
  const mesh = parsed.prims.find((p) => p.type === 'Mesh');
  check('mesh: prim path /World/CsgResult', mesh?.path === '/World/CsgResult', mesh?.path);
  check('mesh: vertex count matches (4)', mesh && mesh.points.length / 3 === 4, String(mesh?.points.length));
  check('mesh: positions round-trip exactly', mesh && eqArr(mesh.points, Array.from(tetraPositions)));
  check('mesh: face count matches (4)', mesh && mesh.faceVertexCounts.length === 4);
  check('mesh: all faces are triangles', mesh && mesh.faceVertexCounts.every((c) => c === 3));
  check('mesh: indices round-trip exactly', mesh && eqArr(mesh.faceVertexIndices, Array.from(tetraIndices)));
  check('mesh: subdivisionScheme none', mesh?.subdivisionScheme === 'none', mesh?.subdivisionScheme);
}

// 3. Polygon (non-triangle) mesh via counts/indices form
{
  const doc = buildUsdaMesh({
    name: 'Quad',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    faceVertexCounts: [4],
    faceVertexIndices: [0, 1, 2, 3],
  });
  const mesh = parseUsda(doc).prims.find((p) => p.type === 'Mesh');
  check('quad mesh: count [4] preserved', mesh && eqArr(mesh.faceVertexCounts, [4]));
  check('quad mesh: indices preserved', mesh && eqArr(mesh.faceVertexIndices, [0, 1, 2, 3]));
}

// 4. Points round-trip with color + radius
{
  const doc = buildUsdaPoints({ name: 'Particles', positions: pointPositions, colors: pointColors, radii: pointRadii });
  const parsed = parseUsda(doc);
  const pts = parsed.prims.find((p) => p.type === 'Points');
  check('points: prim path /World/Particles', pts?.path === '/World/Particles', pts?.path);
  check('points: count matches (4)', pts && pts.points.length / 3 === 4, String(pts?.points.length));
  check('points: positions round-trip exactly', pts && eqArr(pts.points, pointPositions));
  check('points: displayColor round-trips', pts && eqArr(pts.displayColor, pointColors));
  check('points: widths are diameters (2*radius)', pts && eqArr(pts.widths, pointRadii.map((r) => 2 * r)),
    JSON.stringify(pts?.widths));
}

// 5. Points without optional channels omit the attributes
{
  const doc = buildUsdaPoints({ name: 'Bare', positions: [0, 0, 0] });
  check('points bare: no widths attribute', !doc.includes('widths'));
  check('points bare: no displayColor attribute', !doc.includes('displayColor'));
  const pts = parseUsda(doc).prims.find((p) => p.type === 'Points');
  check('points bare: single point parses', pts && pts.points.length === 3);
}

// 6. Scalar radius expands to per-point widths
{
  const doc = buildUsdaPoints({ name: 'S', positions: [0, 0, 0, 1, 1, 1], radius: 0.25 });
  const pts = parseUsda(doc).prims.find((p) => p.type === 'Points');
  check('points scalar radius: widths [0.5, 0.5]', pts && eqArr(pts.widths, [0.5, 0.5]), JSON.stringify(pts?.widths));
}

// 7. Product point-cloud texel adapter (RGBA xyz+age, NaN dropped)
{
  const texels = new Float32Array([
    1, 2, 3, 0.5, Number.NaN, 0, 0, 1, -0.5, 0.25, 8, 2, Infinity, 1, 1, 0,
  ]);
  const doc = buildUsdaScene({ points: [pointsFromPointCloudTexels(texels, 'Particles')] });
  const pts = parseUsda(doc).prims.find((p) => p.type === 'Points');
  check('texel adapter: non-finite dropped, 2 of 4 kept', pts && pts.points.length / 3 === 2, String(pts?.points.length));
  check('texel adapter: kept positions exact', pts && eqArr(pts.points, [1, 2, 3, -0.5, 0.25, 8]));
}

// 8. Combined scene: mesh + points side by side, paths unique
{
  const doc = buildUsdaScene({
    meshes: [{ name: 'CsgResult', positions: tetraPositions, indices: tetraIndices }],
    points: [{ name: 'Particles', positions: pointPositions }],
  });
  const parsed = parseUsda(doc);
  const paths = parsed.prims.map((p) => p.path);
  check('scene: root Xform present', paths.includes('/World'), paths.join(','));
  check('scene: mesh + points both present',
    paths.includes('/World/CsgResult') && paths.includes('/World/Particles'), paths.join(','));
  check('scene: prim paths unique', new Set(paths).size === paths.length);
  writeFileSync(new URL('./sample.usda', import.meta.url), doc);
  check('scene: sample.usda written', doc.length > 0);
}

// 9. Prim-name sanitizing
check('sanitize: spaces/dashes become underscores', sanitizePrimName('my mesh-1') === 'my_mesh_1');
check('sanitize: leading digit gets underscore prefix', sanitizePrimName('3dPoints') === '_3dPoints');

// 10. Validation errors (no silent bad output)
throws('error: mesh non-finite position', () =>
  buildUsdaMesh({ name: 'X', positions: new Float32Array([0, 0, Number.NaN]), indices: new Uint32Array([0, 0, 0]) }));
throws('error: mesh index out of range', () =>
  buildUsdaMesh({ name: 'X', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 9]) }));
throws('error: mesh counts/indices mismatch', () =>
  buildUsdaMesh({ name: 'X', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), faceVertexCounts: [3], faceVertexIndices: [0, 1] }));
throws('error: points colors length mismatch', () =>
  buildUsdaPoints({ name: 'X', positions: [0, 0, 0], colors: [1, 0] }));
throws('error: points negative radius', () =>
  buildUsdaPoints({ name: 'X', positions: [0, 0, 0], radii: [-0.1] }));
throws('error: duplicate prim names in one scene', () =>
  buildUsdaScene({ meshes: [{ name: 'A', positions: tetraPositions, indices: tetraIndices }], points: [{ name: 'A', positions: [0, 0, 0] }] }));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
