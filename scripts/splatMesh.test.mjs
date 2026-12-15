// Dedicated tests for ANGELO-SPLAT-MESH (lib/splatMesh.ts):
// splat-to-mesh conversion — importance-ordered budgeted mesh
// generation from a splat set. Pure data work only.
// Run: node scripts/splatMesh.test.mjs
// Exit code 0 = all checks pass.
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const tmp = mkdtempSync(join(tmpdir(), 'splat-mesh-'));
const bundlePath = join(tmp, 'bundle.mjs');
await build({
  stdin: {
    contents: `export { buildSplatMesh, SPLAT_MESH_LEVEL_TRIS } from '${join(ROOT, 'lib/splatMesh.ts')}';`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: bundlePath, logLevel: 'silent',
});
const { buildSplatMesh, SPLAT_MESH_LEVEL_TRIS } = await import(bundlePath);

let checks = 0;
function ok(cond, msg) { checks++; assert.ok(cond, msg); }
function eq(a, b, msg) { checks++; assert.equal(a, b, msg); }
function near(a, b, eps, msg) { checks++; assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`); }
function throws(fn, msg) { checks++; assert.throws(fn, undefined, msg); }

function makeSplats(list) {
  const n = list.length;
  const positions = new Float32Array(n * 3);
  const scales = new Float32Array(n * 3);
  const opacities = new Float32Array(n);
  const rotations = new Float32Array(n * 4);
  const colors = new Float32Array(n * 3);
  list.forEach((s, i) => {
    positions.set(s.position ?? [0, 0, 0], i * 3);
    scales.set(s.scale ?? [1, 1, 1], i * 3);
    opacities[i] = s.opacity ?? 1;
    rotations.set(s.rotation ?? [0, 0, 0, 1], i * 4);
    colors.set(s.color ?? [1, 1, 1], i * 3);
  });
  return { positions, scales, opacities, rotations, colors };
}

// Deterministic pseudo-random splat cloud.
function randomSplats(n, seed = 42) {
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const list = [];
  for (let i = 0; i < n; i++) {
    list.push({
      position: [rnd() * 10 - 5, rnd() * 10 - 5, rnd() * 10 - 5],
      scale: [0.05 + rnd() * 0.5, 0.05 + rnd() * 0.5, 0.05 + rnd() * 0.5],
      opacity: rnd(),
      color: [rnd(), rnd(), rnd()],
    });
  }
  return makeSplats(list);
}

function signedVolume(pos, idx) {
  let v = 0;
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f] * 3, b = idx[f + 1] * 3, c = idx[f + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

// 1. Single splat, tightest budget -> one octahedron shell.
{
  const splats = makeSplats([{ position: [1, 2, 3], scale: [0.5, 0.25, 0.125] }]);
  const m = buildSplatMesh(splats, { triangleBudget: 8 });
  eq(m.stats.triangleCount, 8, 'single splat tri count');
  eq(m.stats.vertexCount, 6, 'single splat vertex count');
  eq(m.indices.length, 24, 'index length');
  eq(m.colors, null, 'collision mode has no colors');
  // Octahedron +x vertex: centre + radiusSigma(2) * scale.x on x.
  near(m.positions[0], 1 + 2 * 0.5, 1e-6, '+x vertex x');
  near(m.positions[1], 2, 1e-6, '+x vertex y');
  near(m.positions[2], 3, 1e-6, '+x vertex z');
  ok(signedVolume(m.positions, m.indices) > 0, 'outward winding (positive volume)');
}

// 2. Budget is a hard cap across many budgets and a large cloud.
{
  const splats = randomSplats(500);
  for (const budget of [0, 7, 8, 9, 100, 999, 1000, 5000, 40000, 100000]) {
    const m = buildSplatMesh(splats, { triangleBudget: budget, mode: 'color' });
    ok(m.stats.triangleCount <= budget, `budget ${budget} respected`);
    eq(m.indices.length, m.stats.triangleCount * 3, 'indices match tri count');
    let maxIdx = -1;
    for (const ix of m.indices) if (ix > maxIdx) maxIdx = ix;
    ok(maxIdx < m.stats.vertexCount, 'indices in range');
    for (const p of m.positions) ok(Number.isFinite(p), 'positions finite');
  }
}

// 3. Tight budget keeps the highest-importance splats.
{
  const list = [];
  for (let i = 0; i < 10; i++) list.push({ position: [i * 10, 0, 0], scale: [i + 1, 1, 1], opacity: 1 });
  const m = buildSplatMesh(makeSplats(list), { triangleBudget: 16 });
  eq(m.stats.keptCount, 2, 'kept 2 of 10');
  eq(m.stats.droppedForBudget, 8, 'dropped 8');
  // Kept centres must be the two largest-scale splats (x = 80, 90).
  const xs = new Set();
  for (let v = 0; v < m.stats.vertexCount; v++) xs.add(Math.round(m.positions[v * 3] / 10) * 10);
  // Octahedron centres are not vertices; instead check vertex x range covers 80/90 shells only.
  let minX = Infinity, maxX = -Infinity;
  for (let v = 0; v < m.stats.vertexCount; v++) { const x = m.positions[v * 3]; if (x < minX) minX = x; if (x > maxX) maxX = x; }
  ok(minX >= 80 - 2 * 9, 'no small splat shell present (min bound)');
  ok(maxX <= 90 + 2 * 10 + 1e-4, 'max bound from largest splat');
  ok(xs.size >= 1, 'vertex scan ran');
}

// 4. Detail upgrades follow the budget exactly.
{
  const splats = makeSplats([{ scale: [1, 1, 1] }]);
  eq(buildSplatMesh(splats, { triangleBudget: 19 }).stats.triangleCount, 8, 'budget 19 stays L0');
  eq(buildSplatMesh(splats, { triangleBudget: 20 }).stats.triangleCount, 20, 'budget 20 -> L1');
  eq(buildSplatMesh(splats, { triangleBudget: 79 }).stats.triangleCount, 20, 'budget 79 stays L1');
  eq(buildSplatMesh(splats, { triangleBudget: 80 }).stats.triangleCount, 80, 'budget 80 -> L2');
  eq(buildSplatMesh(splats, { triangleBudget: 80 }).stats.levelCounts.level2, 1, 'level2 count');
  eq(SPLAT_MESH_LEVEL_TRIS.join(','), '8,20,80', 'level table');
}

// 5. Colour mode carries per-vertex RGBA; clamping applies.
{
  const splats = makeSplats([{ color: [0.25, 1.4, -0.5], opacity: 0.6 }]);
  const m = buildSplatMesh(splats, { triangleBudget: 8, mode: 'color' });
  ok(m.colors !== null, 'color mode emits colors');
  eq(m.colors.length, m.stats.vertexCount * 4, 'rgba length');
  near(m.colors[0], 0.25, 1e-6, 'r');
  near(m.colors[1], 1, 1e-6, 'g clamped');
  near(m.colors[2], 0, 1e-6, 'b clamped');
  near(m.colors[3], 0.6, 1e-6, 'alpha = opacity');
}

// 6. Rotation is honoured: 90 deg about Z maps +x extent to +y.
{
  const q = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const splats = makeSplats([{ scale: [2, 1, 1], rotation: q }]);
  const m = buildSplatMesh(splats, { triangleBudget: 8 });
  // Template vertex 0 is +x; after rotation it must sit at +y with extent 2*scale.x.
  near(m.positions[0], 0, 1e-5, 'rotated x');
  near(m.positions[1], 2 * 2, 1e-5, 'rotated y = radiusSigma * scale.x');
  near(m.positions[2], 0, 1e-5, 'rotated z');
}

// 7. Normals are unit length.
{
  const m = buildSplatMesh(randomSplats(20), { triangleBudget: 400 });
  for (let v = 0; v < m.stats.vertexCount; v++) {
    const l = Math.hypot(m.normals[v * 3], m.normals[v * 3 + 1], m.normals[v * 3 + 2]);
    near(l, 1, 1e-5, 'unit normal');
  }
}

// 8. Determinism: identical inputs -> byte-identical outputs.
{
  const splats = randomSplats(100);
  const a = buildSplatMesh(splats, { triangleBudget: 3000, mode: 'color' });
  const b = buildSplatMesh(splats, { triangleBudget: 3000, mode: 'color' });
  eq(Buffer.from(a.positions.buffer).toString('hex'), Buffer.from(b.positions.buffer).toString('hex'), 'positions identical');
  eq(Buffer.from(a.indices.buffer).toString('hex'), Buffer.from(b.indices.buffer).toString('hex'), 'indices identical');
}

// 9. Filters: opacity floor and degenerate splats.
{
  const splats = makeSplats([
    { opacity: 0.1 }, { opacity: 0.9 }, { scale: [0, 1, 1] }, { position: [NaN, 0, 0] },
  ]);
  const m = buildSplatMesh(splats, { triangleBudget: 100, minOpacity: 0.5 });
  eq(m.stats.filteredByOpacity, 1, 'one filtered by opacity');
  eq(m.stats.skippedDegenerate, 2, 'two degenerate skipped');
  eq(m.stats.keptCount, 1, 'one kept');
}

// 10. Malformed input fails loud.
{
  throws(() => buildSplatMesh(null, { triangleBudget: 8 }), 'null splats');
  throws(() => buildSplatMesh(makeSplats([{}]), { triangleBudget: -1 }), 'negative budget');
  throws(() => buildSplatMesh(makeSplats([{}]), { triangleBudget: 8.5 }), 'fractional budget');
  throws(() => buildSplatMesh(makeSplats([{}]), { triangleBudget: 8, mode: 'wire' }), 'bad mode');
  const bad = makeSplats([{}]); bad.opacities = new Float32Array(5);
  throws(() => buildSplatMesh(bad, { triangleBudget: 8 }), 'opacity length mismatch');
}

// 11. Empty input -> empty mesh, no crash.
{
  const empty = { positions: new Float32Array(0), scales: new Float32Array(0), opacities: new Float32Array(0) };
  const m = buildSplatMesh(empty, { triangleBudget: 1000 });
  eq(m.stats.triangleCount, 0, 'empty tri count');
  eq(m.positions.length, 0, 'empty positions');
}

// 12. radiusSigma option scales the shell.
{
  const splats = makeSplats([{ scale: [1, 1, 1] }]);
  const m = buildSplatMesh(splats, { triangleBudget: 8, radiusSigma: 1 });
  near(m.positions[0], 1, 1e-6, 'radiusSigma=1 extent');
}

// 13. Vertices lie on the ellipsoid surface; normals point outward.
// Rotation is +90 deg about Z, so R = [[0,-1,0],[1,0,0],[0,0,1]]
// and the local frame is recovered with R^T = [[0,1,0],[-1,0,0],[0,0,1]].
{
  const q = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const centre = [3, -2, 1], scale = [2, 0.5, 1.25];
  const splats = makeSplats([{ position: centre, scale, rotation: q }]);
  const m = buildSplatMesh(splats, { triangleBudget: 80 });
  eq(m.stats.vertexCount, 42, 'L2 vertex count');
  for (let v = 0; v < m.stats.vertexCount; v++) {
    const dx = m.positions[v * 3] - centre[0];
    const dy = m.positions[v * 3 + 1] - centre[1];
    const dz = m.positions[v * 3 + 2] - centre[2];
    // local = R^T * d
    const lx = dy, ly = -dx, lz = dz;
    const q2 = (lx / scale[0]) ** 2 + (ly / scale[1]) ** 2 + (lz / scale[2]) ** 2;
    near(Math.sqrt(q2), 2, 1e-4, 'vertex on ellipsoid (radiusSigma=2)');
    const ndot = m.normals[v * 3] * dx + m.normals[v * 3 + 1] * dy + m.normals[v * 3 + 2] * dz;
    ok(ndot > 0, 'normal points outward');
  }
}

// 14. Extreme rotations never produce NaN: non-finite components and
// a zero quaternion fall back to identity; a huge-but-finite
// quaternion (passed as a plain array) keeps its rotation.
{
  const base = makeSplats([{ scale: [2, 1, 1] }]);
  const identity = buildSplatMesh(base, { triangleBudget: 8 });
  const infRot = makeSplats([{ scale: [2, 1, 1], rotation: [Infinity, 0, 0, 0] }]);
  const mInf = buildSplatMesh(infRot, { triangleBudget: 8 });
  for (const p of mInf.positions) ok(Number.isFinite(p), 'inf rotation: positions finite');
  eq(Buffer.from(mInf.positions.buffer).toString('hex'),
    Buffer.from(identity.positions.buffer).toString('hex'), 'inf rotation = identity fallback');
  const zeroRot = makeSplats([{ scale: [2, 1, 1], rotation: [0, 0, 0, 0] }]);
  const mZero = buildSplatMesh(zeroRot, { triangleBudget: 8 });
  eq(Buffer.from(mZero.positions.buffer).toString('hex'),
    Buffer.from(identity.positions.buffer).toString('hex'), 'zero quaternion = identity fallback');
  const huge = {
    positions: new Float32Array([0, 0, 0]), scales: new Float32Array([2, 1, 1]),
    opacities: new Float32Array([1]),
    rotations: [0, 0, Math.SQRT1_2 * 1e308, Math.SQRT1_2 * 1e308],
  };
  const mHuge = buildSplatMesh(huge, { triangleBudget: 8 });
  for (const p of mHuge.positions) ok(Number.isFinite(p), 'huge quaternion: positions finite');
  near(mHuge.positions[1], 4, 1e-5, 'huge quaternion keeps rotation (+x extent -> +y)');
}

// 15. Colour sanitisation: NaN -> 0, +Inf -> 1, -Inf -> 0, all finite.
{
  const splats = makeSplats([{ color: [NaN, Infinity, -Infinity], opacity: 0.5 }]);
  const m = buildSplatMesh(splats, { triangleBudget: 8, mode: 'color' });
  near(m.colors[0], 0, 1e-6, 'NaN colour -> 0');
  near(m.colors[1], 1, 1e-6, '+Inf colour -> 1');
  near(m.colors[2], 0, 1e-6, '-Inf colour -> 0');
  for (const c of m.colors) ok(Number.isFinite(c), 'colours finite');
}

// 16. Determinism covers normals and colours too, not only positions.
{
  const splats = randomSplats(50);
  const a = buildSplatMesh(splats, { triangleBudget: 2000, mode: 'color' });
  const b = buildSplatMesh(splats, { triangleBudget: 2000, mode: 'color' });
  eq(Buffer.from(a.normals.buffer).toString('hex'), Buffer.from(b.normals.buffer).toString('hex'), 'normals identical');
  eq(Buffer.from(a.colors.buffer).toString('hex'), Buffer.from(b.colors.buffer).toString('hex'), 'colours identical');
}

// 17. Boundaries: minOpacity = 1, huge budget stays input-bounded,
// exact-fit budget, tiny radiusSigma.
{
  const splats = makeSplats([{ opacity: 1 }, { opacity: 0.999 }]);
  const m = buildSplatMesh(splats, { triangleBudget: 100, minOpacity: 1 });
  eq(m.stats.keptCount, 1, 'minOpacity=1 keeps only opacity==1');
  eq(m.stats.filteredByOpacity, 1, 'minOpacity=1 filters 0.999');
  const three = makeSplats([{}, {}, {}]);
  const big = buildSplatMesh(three, { triangleBudget: 1e9 });
  eq(big.stats.triangleCount, 240, 'huge budget: 3 splats capped at L2 (240 tris)');
  eq(big.stats.vertexCount, 126, 'huge budget: vertex count input-bounded');
  const exact = buildSplatMesh(three, { triangleBudget: 24 });
  eq(exact.stats.triangleCount, 24, 'exact-fit budget 8*3');
  eq(exact.stats.levelCounts.level0, 3, 'exact-fit: all level 0');
  const tiny = buildSplatMesh(makeSplats([{ scale: [1, 1, 1] }]), { triangleBudget: 8, radiusSigma: 1e-6 });
  for (const p of tiny.positions) ok(Number.isFinite(p), 'tiny radiusSigma: positions finite');
  near(tiny.positions[0], 1e-6, 1e-9, 'tiny radiusSigma extent');
}

console.log(`splatMesh.test.mjs: ALL PASS (${checks} checks)`);
