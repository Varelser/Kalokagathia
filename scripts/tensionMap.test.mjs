// Dedicated tests for ANGELO-TENSION (lib/tensionMap.ts):
// signed per-vertex tension field from reference/current
// positions plus a connection table, colour conversion and
// AOV packing. Plain node, no test framework, exit code is
// the verdict: 0 = all pass.
// Run: node scripts/tensionMap.test.mjs
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const tmp = mkdtempSync(join(tmpdir(), 'tension-map-'));
const bundlePath = join(tmp, 'bundle.mjs');
await build({
  stdin: {
    contents: `export { computeTensionField, tensionToColor, tensionFieldToColors, tensionFieldToColors8, encodeTensionAov, extractXyzFromRgba, buildNeighborhoodEdges } from '${join(ROOT, 'lib/tensionMap.ts')}';`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: bundlePath, logLevel: 'silent',
});
const {
  computeTensionField,
  tensionToColor,
  tensionFieldToColors,
  tensionFieldToColors8,
  encodeTensionAov,
  extractXyzFromRgba,
  buildNeighborhoodEdges,
} = await import(bundlePath);

let failures = 0;
let checks = 0;
function check(name, cond) {
  checks += 1;
  if (!cond) {
    failures += 1;
    console.error(`FAIL: ${name}`);
  }
}
function near(name, got, want, eps = 1e-6) {
  check(`${name} (got ${got}, want ${want})`, Number.isFinite(got) && Math.abs(got - want) <= eps);
}
function throws(name, fn, pattern) {
  try {
    fn();
    check(`${name} (did not throw)`, false);
  } catch (e) {
    check(`${name} (threw: ${e.message})`, pattern.test(e.message));
  }
}

// --- 1. No deformation -> all zeros -------------------------------
// Square in the z=0 plane, cycle edges + one diagonal.
const square = new Float32Array([
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
]);
const squareEdges = new Uint32Array([0, 1, 1, 2, 2, 3, 3, 0, 0, 2]);
{
  const f = computeTensionField(square, square, squareEdges);
  check('identity: vertexCount', f.vertexCount === 4);
  check('identity: validEdges', f.validEdges === 5);
  check('identity: skippedEdges', f.skippedEdges === 0);
  for (let v = 0; v < 4; v += 1) near(`identity: tension[${v}]`, f.tension[v], 0);
  near('identity: meanAbs', f.meanAbs, 0);
  near('identity: rms', f.rms, 0);
  check('identity: no stretched/compressed', f.stretchedVertices === 0 && f.compressedVertices === 0);
  check('identity: none unmeasured', f.unmeasuredVertices === 0);
}

// --- 2. Uniform stretch x2 -> strain exactly +1 everywhere --------
{
  const scaled = new Float32Array(square.length);
  for (let i = 0; i < square.length; i += 1) scaled[i] = square[i] * 2;
  const f = computeTensionField(square, scaled, squareEdges);
  for (let v = 0; v < 4; v += 1) near(`stretch2x: tension[${v}]`, f.tension[v], 1);
  near('stretch2x: min', f.min, 1);
  near('stretch2x: max', f.max, 1);
  check('stretch2x: all stretched', f.stretchedVertices === 4);
}

// --- 3. Uniform compression x0.5 -> strain exactly -0.5 -----------
{
  const scaled = new Float32Array(square.length);
  for (let i = 0; i < square.length; i += 1) scaled[i] = square[i] * 0.5;
  const f = computeTensionField(square, scaled, squareEdges);
  for (let v = 0; v < 4; v += 1) near(`compress: tension[${v}]`, f.tension[v], -0.5);
  check('compress: all compressed', f.compressedVertices === 4);
  check('compress: values negative', f.max < 0);
}

// --- 4. Single edge: known values, both endpoints -----------------
{
  const ref = new Float32Array([0, 0, 0, 3, 0, 0]);
  const cur = new Float32Array([0, 0, 0, 4, 0, 0]); // length 3 -> 4
  const f = computeTensionField(ref, cur, new Uint32Array([0, 1]));
  near('single edge: tension[0]', f.tension[0], 1 / 3);
  near('single edge: tension[1]', f.tension[1], 1 / 3);
  check('single edge: counts', f.edgeCounts[0] === 1 && f.edgeCounts[1] === 1);
}

// --- 5. Mixed field: mean aggregation is the incident mean --------
// Triangle: edges (0,1) stretched +1, (1,2) unchanged, (0,2) unchanged.
{
  const ref = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const cur = new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 0]);
  const edges = new Uint32Array([0, 1, 1, 2, 0, 2]);
  const f = computeTensionField(ref, cur, edges);
  // Edge strains: (0,1): +1; (1,2): |(2,0,0)-(0,1,0)|=sqrt5 vs sqrt2 -> sqrt(5/2)-1;
  // (0,2): 0. Vertex means combine accordingly.
  const s12 = Math.sqrt(5 / 2) - 1;
  near('mixed: tension[0]', f.tension[0], (1 + 0) / 2);
  near('mixed: tension[1]', f.tension[1], (1 + s12) / 2);
  near('mixed: tension[2]', f.tension[2], (s12 + 0) / 2);
}

// --- 6. maxAbs aggregation keeps the worst signed strain ----------
{
  const ref = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]);
  // (0,1): 1 -> 1.3 (+0.3); (1,2): 1 -> 0.2 (-0.8). Vertex 1 sees both.
  const cur = new Float32Array([0, 0, 0, 1.3, 0, 0, 1.5, 0, 0]);
  const edges = new Uint32Array([0, 1, 1, 2]);
  const f = computeTensionField(ref, cur, edges, { aggregation: 'maxAbs' });
  near('maxAbs: tension[1]', f.tension[1], -0.8);
  near('maxAbs: tension[0]', f.tension[0], 0.3);
  const fm = computeTensionField(ref, cur, edges); // mean for contrast
  near('mean contrast: tension[1]', fm.tension[1], (0.3 - 0.8) / 2);
}

// --- 7. Degenerate inputs never break ------------------------------
// (a) zero-length reference edge is skipped, other edges still count.
{
  const ref = new Float32Array([0, 0, 0, 0, 0, 0, 1, 0, 0]); // vertices 0,1 coincide
  const cur = new Float32Array([0, 0, 0, 0, 0, 0, 2, 0, 0]);
  const edges = new Uint32Array([0, 1, 1, 2]); // (0,1) zero rest length
  const f = computeTensionField(ref, cur, edges);
  check('degenerate: one skipped', f.skippedEdges === 1);
  check('degenerate: one valid', f.validEdges === 1);
  near('degenerate: tension[2]', f.tension[2], 1);
  near('degenerate: tension[0] unmeasured=0', f.tension[0], 0);
  check('degenerate: vertex0 unmeasured', f.edgeCounts[0] === 0 && f.unmeasuredVertices === 1);
  check('degenerate: no NaN anywhere', [...f.tension].every(Number.isFinite));
}
// (b) NaN / Infinity in current positions: incident edges skipped.
{
  const ref = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]);
  const cur = new Float32Array([0, 0, 0, Number.NaN, 0, 0, 2, 0, 0]);
  const edges = new Uint32Array([0, 1, 1, 2]);
  const f = computeTensionField(ref, cur, edges);
  check('nan: both edges skipped', f.skippedEdges === 2 && f.validEdges === 0);
  check('nan: all zero, all finite', [...f.tension].every((t) => t === 0));
  check('nan: stats finite', Number.isFinite(f.meanAbs) && Number.isFinite(f.rms));
  const curInf = new Float32Array([0, 0, 0, Infinity, 0, 0, 2, 0, 0]);
  const fi = computeTensionField(ref, curInf, edges);
  check('inf: both edges skipped', fi.skippedEdges === 2);
}
// (c) empty edge list and empty vertex set are legal.
{
  const f = computeTensionField(square, square, new Uint32Array(0));
  check('empty edges: all unmeasured', f.unmeasuredVertices === 4 && f.validEdges === 0);
  const f0 = computeTensionField(new Float32Array(0), new Float32Array(0), new Uint32Array(0));
  check('empty set: vertexCount 0', f0.vertexCount === 0 && f0.meanAbs === 0);
}
// (d) shape errors are loud.
throws('mismatched lengths throw', () => computeTensionField(square, new Float32Array(3), squareEdges), /lengths differ/);
throws('non-triple positions throw', () => computeTensionField(new Float32Array(4), new Float32Array(4), squareEdges), /multiple of 3/);
throws('out-of-range edge throws', () => computeTensionField(square, square, new Uint32Array([0, 9])), /out-of-range/);
throws('odd edge list throws', () => computeTensionField(square, square, new Uint32Array([0, 1, 2])), /multiple of 2/);

// --- 8. Colour conversion ------------------------------------------
{
  const mid = tensionToColor(0);
  check('mono: zero is mid grey', mid[0] === 0.5 && mid[1] === 0.5 && mid[2] === 0.5);
  const hi = tensionToColor(0.5); // == default scale
  check('mono: +scale is white', hi[0] === 1 && hi[1] === 1 && hi[2] === 1);
  const lo = tensionToColor(-0.5);
  check('mono: -scale is black', lo[0] === 0 && lo[1] === 0 && lo[2] === 0);
  const beyond = tensionToColor(10);
  check('mono: beyond scale clamps', beyond[0] === 1);
  const nanCol = tensionToColor(Number.NaN);
  check('mono: NaN renders as zero grey', nanCol[0] === 0.5 && nanCol.every(Number.isFinite));
  const badScale = tensionToColor(0.25, { scale: 0 });
  check('mono: bad scale falls back (0.25/0.5 -> 0.75)', Math.abs(badScale[0] - 0.75) < 1e-9);
  const dPos = tensionToColor(0.5, { palette: 'diverging' });
  const dNeg = tensionToColor(-0.5, { palette: 'diverging' });
  check('diverging: stretch is warm (r>b)', dPos[0] > dPos[2]);
  check('diverging: compression is blue (b>r)', dNeg[2] > dNeg[0]);
  const dZero = tensionToColor(0, { palette: 'diverging' });
  check('diverging: zero is grey', dZero[0] === 0.5 && dZero[1] === 0.5 && dZero[2] === 0.5);

  const f = computeTensionField(square, square, squareEdges);
  const cols = tensionFieldToColors(f);
  check('colors: RGBA length', cols.length === 16);
  check('colors: alpha 1', cols[3] === 1 && cols[15] === 1);
  const cols8 = tensionFieldToColors8(f);
  check('colors8: zero -> 128 grey', cols8[0] === 128 && cols8[1] === 128 && cols8[2] === 128);
}

// --- 9. AOV packing -------------------------------------------------
{
  const ref = new Float32Array([0, 0, 0, 1, 0, 0, 5, 5, 5]); // vertex 2 isolated
  const cur = new Float32Array([0, 0, 0, 2, 0, 0, 5, 5, 5]);
  const f = computeTensionField(ref, cur, new Uint32Array([0, 1]));
  const aov = encodeTensionAov(f);
  check('aov: length 4n', aov.length === 12);
  near('aov: R is raw tension', aov[0], 1);
  near('aov: G is |tension|', aov[1], 1);
  check('aov: B validity measured', aov[2] === 1);
  check('aov: B validity isolated vertex', aov[2 * 4 + 2] === 0);
  check('aov: A is 1', aov[3] === 1 && aov[11] === 1);
}

// --- 10. RGBA adapter ------------------------------------------------
{
  const rgba = new Float32Array([1, 2, 3, 0.5, 4, 5, 6, 0.9]);
  const xyz = extractXyzFromRgba(rgba);
  check('rgba: length', xyz.length === 6);
  check('rgba: values', xyz[0] === 1 && xyz[1] === 2 && xyz[2] === 3 && xyz[3] === 4 && xyz[5] === 6);
  throws('rgba: bad length throws', () => extractXyzFromRgba(new Float32Array(3)), /multiple of 4/);
}

// --- 11. Neighbourhood edges for connection-less particles ---------
{
  // Line of 5 points spaced 1 apart; k=1 must yield the chain.
  const line = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 4, 0, 0]);
  const knn = buildNeighborhoodEdges(line, { kNearest: 1 });
  check('knn: not truncated', knn.truncated === false);
  check('knn: chain has 4 edges', knn.edges.length === 8);
  const asPairs = [];
  for (let i = 0; i < knn.edges.length; i += 2) asPairs.push(`${knn.edges[i]}-${knn.edges[i + 1]}`);
  check('knn: chain pairs', asPairs.join(',') === '0-1,1-2,2-3,3-4');
  // Radius 1.5 on the same line gives the same chain; radius 2.5 adds skips.
  const rad = buildNeighborhoodEdges(line, { radius: 1.5 });
  check('radius: chain has 4 edges', rad.edges.length === 8);
  const rad2 = buildNeighborhoodEdges(line, { radius: 2.5 });
  check('radius2: 7 edges (4 near + 3 skip-one)', rad2.edges.length === 14);
  // The built table feeds computeTensionField directly.
  const stretched = new Float32Array(line.length);
  for (let i = 0; i < line.length; i += 1) stretched[i] = line[i] * 1.5;
  const f = computeTensionField(line, stretched, knn.edges);
  for (let v = 0; v < 5; v += 1) near(`knn field: tension[${v}]`, f.tension[v], 0.5);
  // Cap reports truncation instead of silently partial results.
  const capped = buildNeighborhoodEdges(line, { kNearest: 4, maxEdges: 2 });
  check('cap: truncated flagged', capped.truncated === true && capped.edges.length === 4);
  // Coincident points do not create zero-length neighbourhood edges.
  const dup = new Float32Array([0, 0, 0, 0, 0, 0, 1, 0, 0]);
  const dupEdges = buildNeighborhoodEdges(dup, { radius: 2 });
  check('dup: no zero-length edge', dupEdges.edges.length === 4); // (0,2),(1,2) only
}

// --- 12. Perfection pass additions (2026-12-11) ----------------------
// (a) Invalid option values are loud, never a silent mode switch.
throws('invalid aggregation throws', () => computeTensionField(square, square, squareEdges, { aggregation: 'bogus' }), /aggregation/);
throws('invalid palette throws', () => tensionToColor(0.1, { palette: 'rainbow' }), /palette/);
throws('invalid palette throws in field colors', () => tensionFieldToColors(computeTensionField(square, square, squareEdges), { palette: 'rainbow' }), /palette/);
throws('NaN epsilon throws', () => computeTensionField(square, square, squareEdges, { epsilon: Number.NaN }), /epsilon/);
throws('infinite epsilon throws', () => computeTensionField(square, square, squareEdges, { epsilon: Infinity }), /epsilon/);
throws('negative epsilon throws', () => computeTensionField(square, square, squareEdges, { epsilon: -1 }), /epsilon/);
throws('missing edges throw', () => computeTensionField(square, square, null), /edges buffer/);
throws('missing rgba buffer throws', () => extractXyzFromRgba(null), /RGBA buffer/);
throws('NaN kNearest throws', () => buildNeighborhoodEdges(square, { kNearest: Number.NaN }), /kNearest/);
throws('negative kNearest throws', () => buildNeighborhoodEdges(square, { kNearest: -2 }), /kNearest/);

// (b) AOV round-trip: R carries the raw field bit-exactly (Float32
// in, Float32 out), B carries the measured/unmeasured distinction.
{
  const ref = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 9, 9, 9]); // vertex 3 isolated
  const cur = new Float32Array([0, 0, 0, 1.7, 0, 0, 0, 0.4, 0, 9, 9, 9]);
  const edges = new Uint32Array([0, 1, 1, 2, 0, 2]);
  for (const agg of ['mean', 'maxAbs']) {
    const f = computeTensionField(ref, cur, edges, { aggregation: agg });
    const aov = encodeTensionAov(f);
    let exact = true;
    let validityOk = true;
    for (let v = 0; v < f.vertexCount; v += 1) {
      if (aov[v * 4] !== f.tension[v]) exact = false;
      if (aov[v * 4 + 1] !== Math.abs(f.tension[v])) exact = false;
      if ((aov[v * 4 + 2] === 1) !== (f.edgeCounts[v] > 0)) validityOk = false;
    }
    check(`aov round-trip (${agg}): R/G bit-exact`, exact);
    check(`aov round-trip (${agg}): B validity matches edgeCounts`, validityOk);
  }
}

// (c) Determinism: same inputs -> byte-identical outputs, twice.
{
  // Deterministic pseudo-random mesh (LCG, fixed seed).
  let s = 123456789;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const n = 120;
  const ref = new Float32Array(n * 3);
  const cur = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i += 1) { ref[i] = rnd() * 4; cur[i] = ref[i] * (0.7 + rnd() * 0.6); }
  const nb1 = buildNeighborhoodEdges(ref, { kNearest: 5 });
  const nb2 = buildNeighborhoodEdges(ref, { kNearest: 5 });
  check('determinism: neighbourhood edges identical', Buffer.from(nb1.edges.buffer).equals(Buffer.from(nb2.edges.buffer)));
  const f1 = computeTensionField(ref, cur, nb1.edges);
  const f2 = computeTensionField(ref, cur, nb2.edges);
  check('determinism: tension bytes identical', Buffer.from(f1.tension.buffer).equals(Buffer.from(f2.tension.buffer)));
  check('determinism: stats identical', f1.min === f2.min && f1.max === f2.max && f1.meanAbs === f2.meanAbs && f1.rms === f2.rms);
}

// (d) Self-loop edges and duplicate-edge multiplicity semantics.
{
  const ref = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]);
  const cur = new Float32Array([0, 0, 0, 2, 0, 0, 2, 0, 0]); // (0,1): +1, (1,2): -1
  const loop = computeTensionField(ref, cur, new Uint32Array([0, 1, 1, 1, 1, 2]));
  check('self-loop: skipped and counted', loop.skippedEdges === 1 && loop.validEdges === 2);
  const dup = computeTensionField(ref, cur, new Uint32Array([0, 1, 0, 1, 1, 2]));
  near('duplicate edge: multiplicity weighs in mean', dup.tension[1], (1 + 1 - 1) / 3);
  check('duplicate edge: counts reflect multiplicity', dup.edgeCounts[1] === 3);
}

// (e) Neighbourhood builder: k=0, radius-mode truncation.
{
  const line = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 4, 0, 0]);
  const k0 = buildNeighborhoodEdges(line, { kNearest: 0 });
  check('k=0: no edges, not truncated', k0.edges.length === 0 && k0.truncated === false);
  const capR = buildNeighborhoodEdges(line, { radius: 2.5, maxEdges: 3 });
  check('radius cap: truncated flagged', capR.truncated === true && capR.edges.length === 6);
  const fullR = buildNeighborhoodEdges(line, { radius: 2.5, maxEdges: 7 });
  check('radius exact-fit cap: not truncated', fullR.truncated === false && fullR.edges.length === 14);
}

// (f) Large grid mesh: uniform stretch stays exact at scale.
{
  const g = 64;
  const n = g * g;
  const ref = new Float32Array(n * 3);
  const cur = new Float32Array(n * 3);
  for (let y = 0; y < g; y += 1) {
    for (let x = 0; x < g; x += 1) {
      const i = y * g + x;
      ref[i * 3] = x; ref[i * 3 + 1] = y; ref[i * 3 + 2] = 0;
      cur[i * 3] = x * 1.25; cur[i * 3 + 1] = y * 1.25; cur[i * 3 + 2] = 0;
    }
  }
  const edges = [];
  for (let y = 0; y < g; y += 1) {
    for (let x = 0; x < g; x += 1) {
      const i = y * g + x;
      if (x + 1 < g) edges.push(i, i + 1);
      if (y + 1 < g) edges.push(i, i + g);
    }
  }
  const f = computeTensionField(ref, cur, new Uint32Array(edges));
  check('large grid: vertexCount', f.vertexCount === 4096);
  check('large grid: all edges valid', f.validEdges === edges.length / 2 && f.skippedEdges === 0);
  check('large grid: none unmeasured', f.unmeasuredVertices === 0);
  let allOk = true;
  for (let v = 0; v < n; v += 1) if (Math.abs(f.tension[v] - 0.25) > 1e-6) allOk = false;
  check('large grid: uniform tension 0.25 everywhere', allOk);
  near('large grid: meanAbs', f.meanAbs, 0.25, 1e-6);
}

// (g) 8-bit colour extremes and the RGBA adapter used end-to-end.
{
  const ref = new Float32Array([0, 0, 0, 1, 0, 0]);
  const cur = new Float32Array([0, 0, 0, 2, 0, 0]);
  const f = computeTensionField(ref, cur, new Uint32Array([0, 1]));
  const c8 = tensionFieldToColors8(f); // tension +1 at scale 0.5 -> clamps to white
  check('colors8: stretch clamps to 255', c8[0] === 255 && c8[1] === 255 && c8[2] === 255 && c8[3] === 255);
  const rgbaRef = new Float32Array([0, 0, 0, 0.25, 1, 0, 0, 0.5]);
  const rgbaCur = new Float32Array([0, 0, 0, 0.25, 2, 0, 0, 0.5]);
  const viaAdapter = computeTensionField(extractXyzFromRgba(rgbaRef), extractXyzFromRgba(rgbaCur), new Uint32Array([0, 1]));
  near('rgba adapter end-to-end: tension', viaAdapter.tension[0], 1);
}

// (h) Documented range limit: a strain beyond the Float32 range
// saturates in the field array, while Float64 statistics stay finite.
{
  const ref = new Float32Array([0, 0, 0, 1e-20, 0, 0]);
  const cur = new Float32Array([0, 0, 0, 1e20, 0, 0]); // strain ~1e40
  const f = computeTensionField(ref, cur, new Uint32Array([0, 1]), { epsilon: 0 });
  check('extreme strain: field saturates to +Infinity (documented)', f.tension[0] === Infinity);
  check('extreme strain: stats stay finite', Number.isFinite(f.meanAbs) && Number.isFinite(f.rms));
}

console.log(`tensionMap.test: ${checks} checks, ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);
