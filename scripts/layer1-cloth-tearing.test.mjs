// Layer-1 test: cloth stage 2 (CLOTH-S2) — mesh tearing
// (link state twin, sticky death, bend exemption), cut
// chain extraction (open chains, closed loops, branches),
// the fracture surface builder (ribbon counts, offsets
// along the vertex normals), the shader wiring pins and
// the fracture key's default. The GPU passes' CPU twins
// are the semantics; the GLSL carries the same formulas.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeFileSync } from 'node:fs';
const out = join(mkdtempSync(join(tmpdir(), 'cloth-s2-')), 'bundle.mjs');
writeFileSync(join(process.cwd(), 'scripts/.cloth-s2-entry.ts'), `
export {
  updateMeshLinkStates, cutLinkIndices, extractCutChains,
  meshVertexNormals, buildFractureSurface,
  FRACTURE_SURFACE_DEFAULT_WIDTH,
} from '${process.cwd()}/lib/vellumMeshTearing';
export { buildVellumMeshTopology } from '${process.cwd()}/lib/vellumMeshTopology';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(process.cwd(), 'scripts/.cloth-s2-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};

// A 3x3 flat grid in the z=0 plane (spacing 1): positions,
// indices (two triangles per cell), pins all free.
const gridPositions = new Float32Array([
  0, 0, 0, 1, 0, 0, 2, 0, 0,
  0, 1, 0, 1, 1, 0, 2, 1, 0,
  0, 2, 0, 1, 2, 0, 2, 2, 0,
]);
const gridIndices = new Uint32Array([
  0, 1, 3, 1, 4, 3, 1, 2, 4, 2, 5, 4,
  3, 4, 6, 4, 7, 6, 4, 5, 7, 5, 8, 7,
]);
const topo = M.buildVellumMeshTopology({
  positions: gridPositions, indices: gridIndices, pinMask: new Uint8Array(9),
});
ok(topo.ok === true, 'grid topology builds');
const links = topo.links;
const structural = links.filter((l) => l.bend === 0);
const bend = links.filter((l) => l.bend === 1);
ok(structural.length === 16 && bend.length > 0, 'grid link counts (16 structural: edges + face diagonals, plus bend links)');

// ── State twin: strain death, stickiness, bend exemption ──
const alive0 = new Float32Array(links.length).fill(1);
// Stretch vertex 4 far away: every structural link at 4
// strains past a 1.5 threshold.
const stretched = new Float32Array(gridPositions);
stretched[4 * 3] = 10; stretched[4 * 3 + 1] = 10;
const alive1 = M.updateMeshLinkStates(links, stretched, alive0, 1.5);
const deadAt4 = links.every((l, i) => {
  if (l.bend === 1) return alive1[i] === 1;
  if (l.a === 4 || l.b === 4) return alive1[i] === 0;
  return alive1[i] === 1;
});
ok(deadAt4, 'over-strained structural links die, bend links and others stay alive');
// Stickiness: back at rest, the dead stay dead.
const alive2 = M.updateMeshLinkStates(links, gridPositions, alive1, 1.5);
ok(links.every((l, i) => alive2[i] === alive1[i]), 'death is sticky at rest strain');
// tear = 0 disables tearing entirely.
const aliveOff = M.updateMeshLinkStates(links, stretched, alive0, 0);
ok(aliveOff.every((v) => v === 1), 'tear = 0 kills nothing');
// Below threshold: nothing dies.
const aliveCalm = M.updateMeshLinkStates(links, gridPositions, alive0, 1.5);
ok(aliveCalm.every((v) => v === 1), 'rest strain kills nothing');

// ── Chains: a straight cut across the middle row ──────
// Kill the three horizontal structural links of the
// middle row (3-4, 4-5) and the verticals 1-4, 4-7 to
// make an open chain 3-4-5 plus branches.
const aliveCut = new Float32Array(links.length).fill(1);
const killLink = (a, b) => {
  const i = links.findIndex((l) => l.bend === 0
    && ((l.a === a && l.b === b) || (l.a === b && l.b === a)));
  if (i >= 0) aliveCut[i] = 0;
};
killLink(3, 4); killLink(4, 5);
let chains = M.extractCutChains(links, aliveCut);
ok(chains.length === 1 && chains[0].closed === false
  && chains[0].vertices.join(',') === '3,4,5', 'straight cut is one open chain 3,4,5');
// A closed loop: kill the four links of the centre cell
// boundary 0-1? Use the ring 3-4 (already), 4-... build a
// loop from links 0-3? Structural ring: 1-4, 4-3? Simpler:
// kill 0-1, 1-4, 4-3, 3-0 — all structural edges of the
// top-left cell.
const aliveLoop = new Float32Array(links.length).fill(1);
const kill2 = (a, b) => {
  const i = links.findIndex((l) => l.bend === 0
    && ((l.a === a && l.b === b) || (l.a === b && l.b === a)));
  if (i >= 0) aliveLoop[i] = 0;
};
kill2(0, 1); kill2(1, 4); kill2(4, 3); kill2(3, 0);
chains = M.extractCutChains(links, aliveLoop);
ok(chains.length === 1 && chains[0].closed === true && chains[0].vertices.length === 4,
  'cell ring cut is one closed chain of 4 vertices');
// Branching: a T junction at vertex 4.
const aliveT = new Float32Array(links.length).fill(1);
const kill3 = (a, b) => {
  const i = links.findIndex((l) => l.bend === 0
    && ((l.a === a && l.b === b) || (l.a === b && l.b === a)));
  if (i >= 0) aliveT[i] = 0;
};
kill3(3, 4); kill3(4, 5); kill3(1, 4); kill3(4, 7);
chains = M.extractCutChains(links, aliveT);
ok(chains.length === 4 && chains.every((c) => !c.closed),
  'T junction splits into 4 open chains');

// ── Fracture surface over the straight cut ─────────────
const surface = M.buildFractureSurface(links, gridIndices, gridPositions, aliveCut, 9, 0.1);
ok(surface.chains.length === 1, 'surface carries the one chain');
ok(surface.positions.length === 3 * 2 * 3, 'ribbon emits 2 vertices per chain vertex');
ok(surface.indices.length === 2 * 6, 'two quads = 12 indices for a 3-vertex chain');
// Flat grid => normals are +Z, so ribbon pairs split in Z
// by exactly the width, sharing x/y with the source.
const p = surface.positions;
ok(Math.abs(p[0] - 0) < 1e-6 && Math.abs(p[1] - 1) < 1e-6 && Math.abs(p[2] - 0.05) < 1e-6,
  'first ribbon vertex is chain head + normal*half');
ok(Math.abs(p[5] - (-0.05)) < 1e-6, 'pair mate is - normal*half');
// No cuts => empty surface.
const calm = M.buildFractureSurface(links, gridIndices, gridPositions, alive0, 9, 0.1);
ok(calm.positions.length === 0 && calm.indices.length === 0 && calm.chains.length === 0,
  'no cuts, no surface');
// Closed chain wraps: 4 vertices, 4 quads.
const loopSurface = M.buildFractureSurface(links, gridIndices, gridPositions, aliveLoop, 9, 0.1);
ok(loopSurface.indices.length === 4 * 6, 'closed chain wraps into 4 quads');
// Vertex normals of the flat grid point +Z.
const normals = M.meshVertexNormals(9, gridIndices, gridPositions);
ok(Math.abs(normals[2] - 1) < 1e-6 && Math.abs(normals[4 * 3 + 2] - 1) < 1e-6,
  'flat grid normals are +Z');
ok(M.FRACTURE_SURFACE_DEFAULT_WIDTH > 0, 'default ribbon width is positive');

// ── Shader / wiring pins ───────────────────────────────
const meshShader = readFileSync(join(process.cwd(), 'components/gpgpuShaderVellumMesh.ts'), 'utf8');
ok(meshShader.includes('SIM_VELLUM_MESH_STATE_FRAG'), 'state fragment exists');
ok(meshShader.includes('dist / rest > uVellumTear'), 'state fragment carries the tear rule');
ok(meshShader.includes('uStateInit'), 'state fragment has the init flag');
ok(meshShader.includes('float alive = texture2D(uStateTex, vUv).r;'), 'lambda pass reads its link state');
ok(meshShader.includes('if (bend < 0.5 && alive < 0.5) dl = 0.0;'), 'lambda pass zeroes dead links');
ok(meshShader.includes('gapPush += (delta / dist) * (sign * uVellumTearGap * 0.5);'), 'apply pass carries the gap push');
const passes = readFileSync(join(process.cwd(), 'components/gpgpuSimulationPasses.ts'), 'utf8');
ok(passes.includes('Mesh link state update (cloth stage 2)'), 'passes run the state update');
ok(passes.includes('meshStateTex'), 'passes publish the current state texture');
const scene = readFileSync(join(process.cwd(), 'components/sceneGpgpuSystem.tsx'), 'utf8');
ok(scene.includes('buildFractureSurfaceInto('), 'scene builds the fracture surface');
ok(scene.includes('gpgpuVellumFractureSurface'), 'scene gates on the fracture key');
ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuVellumFractureSurface === false, 'fracture key defaults off');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
