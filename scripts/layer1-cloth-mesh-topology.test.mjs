// Cloth stage 1 (meshify): the pure mesh → connection-table
// conversion and the XPBD mirror that solves over it.
// Known meshes pin the structural/bend counts and rest
// lengths; the caps report out-of-scope instead of
// truncating; a hanging triangulated sheet settles with
// bounded strain and its pins do not move.
// Run: node scripts/layer1-cloth-mesh-topology.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'cloth-s1-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-9;
await build({
  stdin: {
    contents: `
      export {
        buildVellumMeshTopology, createXpbdMeshMirror, stepXpbdMeshMirror,
        VELLUM_MESH_MAX_VERTICES,
      } from './lib/vellumMeshTopology.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// -- a two-triangle quad ------------------------------------------------------------
const quadPos = new Float32Array([
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
]);
const quad = M.buildVellumMeshTopology({ positions: quadPos, indices: [0, 1, 2, 0, 2, 3] });
check('quad builds', quad.ok === true);
check('quad structural links = 5 (4 sides + the shared diagonal)', quad.structuralCount === 5);
check('quad bend links = 1 (the shared edge joins the opposite vertices)', quad.bendCount === 1);
const diag = quad.links.find((l) => l.bend === 0 && l.a === 0 && l.b === 2);
check('diagonal rest length is sqrt(2)', diag && near(diag.rest, Math.SQRT2));
check('links are ordered structural-first, then by (a, b)',
  quad.links[0].bend === 0 && quad.links[quad.links.length - 1].bend === 1);

// -- a triangulated grid ---------------------------------------------------------------
function gridMesh(n) {
  const positions = new Float32Array(n * n * 3);
  const indices = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = 0;
    }
  }
  for (let y = 0; y < n - 1; y++) {
    for (let x = 0; x < n - 1; x++) {
      const a = y * n + x;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      indices.push(a, b, d, a, d, c);
    }
  }
  return { positions, indices };
}
const g3 = gridMesh(3);
const topo3 = M.buildVellumMeshTopology({ positions: g3.positions, indices: g3.indices });
check('3x3 grid structural = 16 (6 horizontal + 6 vertical + 4 diagonals)',
  topo3.ok && topo3.structuralCount === 16);
check('3x3 grid has bend links', topo3.ok && topo3.bendCount > 0);

// -- pins ---------------------------------------------------------------------------------
const pinned = M.buildVellumMeshTopology({
  positions: g3.positions,
  indices: g3.indices,
  pinMask: [1, 1, 1, 0, 0, 0, 0, 0, 0],
});
check('mask >= threshold pins the vertex', pinned.ok
  && pinned.invMass[0] === 0 && pinned.invMass[1] === 0 && pinned.invMass[4] === 1);

// -- caps: reported, never truncated --------------------------------------------------------
const bigPos = new Float32Array((M.VELLUM_MESH_MAX_VERTICES + 1) * 3);
const big = M.buildVellumMeshTopology({ positions: bigPos, indices: [0, 1, 2] });
check('a mesh beyond the vertex cap is out of scope, not truncated',
  big.ok === false && big.reason === 'vertex-cap');
const empty = M.buildVellumMeshTopology({ positions: new Float32Array(0), indices: [] });
check('a degenerate mesh is reported', empty.ok === false && empty.reason === 'degenerate-mesh');

// -- the mirror solves over the table ---------------------------------------------------------
const g4 = gridMesh(4);
const mask4 = new Array(16).fill(0);
for (let x = 0; x < 4; x++) mask4[3 * 4 + x] = 1; // top row (y = 3)
const topo4 = M.buildVellumMeshTopology({ positions: g4.positions, indices: g4.indices, pinMask: mask4 });
check('4x4 topology builds', topo4.ok === true);
const mirror = M.createXpbdMeshMirror(g4.positions, topo4.links, topo4.invMass);
let strain = 0;
for (let f = 0; f < 90; f++) {
  strain = M.stepXpbdMeshMirror(mirror, {
    dt: 1 / 60, substeps: 4, gravity: -9.8, compliance: 1e-6, bendCompliance: 1e-4, damping: 0.05,
  });
}
check('the hanging mesh cloth settles with bounded strain', Number.isFinite(strain) && strain < 0.5, `strain=${strain}`);
check('all positions stay finite', [...mirror.pos].every(Number.isFinite));
const topIdx = (3 * 4 + 0) * 3;
check('pinned vertices do not move',
  near(mirror.pos[topIdx], g4.positions[topIdx]) && near(mirror.pos[topIdx + 1], g4.positions[topIdx + 1]));
const bottomIdx = (0 * 4 + 0) * 3;
check('free vertices fall under gravity', mirror.pos[bottomIdx + 1] < g4.positions[bottomIdx + 1]);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
