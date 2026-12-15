// CONSTITUTIVE stage 2 — the GPU splice supply: the grid
// decision at the bake, the payload texture layouts, and
// the twin consistency (at the baked rest state the volume
// constraint is exactly satisfied, so every Δλ is 0).
import { build } from 'esbuild';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.cg-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'cg-')), 'bundle.mjs');
writeFileSync(ENTRY, `
export { resolveVellumTetGrid, vellumTetLive, vellumTetSupplySignature, buildVellumTetGpuSupply } from ${JSON.stringify(join(ROOT, 'lib/vellumTetGpuSupply.ts'))};
export { simulateVellumTetLambdaPass } from ${JSON.stringify(join(ROOT, 'lib/vellumTetConstraints.ts'))};
export { SIM_VELLUM_TET_LAMBDA_FRAG, SIM_VELLUM_TET_APPLY_FRAG, SIM_VELLUM_TET_RELAX_FRAG } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderVellumTet.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

// Grid decision.
{
  const g64 = M.resolveVellumTetGrid(64);
  ok(g64.nx === 16 && g64.vertexCount === 4096, 'texSize 64 -> 16^3 fills the pool exactly');
  const g128 = M.resolveVellumTetGrid(128);
  ok(g128.nx === 25 && g128.vertexCount === 15625 && g128.vertexCount <= 16384, 'texSize 128 -> 25^3, largest cube in the pool');
  const g16 = M.resolveVellumTetGrid(16);
  ok(g16.nx === 6 && g16.vertexCount === 216, 'texSize 16 -> 6^3');
}

// Live gating.
const base = { gpgpuVellumEnabled: true, gpgpuVellumSolverMode: 'xpbd', gpgpuVellumTetEnabled: true, gpgpuBounceRadius: 100, gpgpuSeed: 7, gpgpuAgeMax: 8 };
ok(M.vellumTetLive(base), 'live when vellum + xpbd + tet stand');
ok(!M.vellumTetLive({ ...base, gpgpuVellumSolverMode: 'legacy' }), 'legacy solver: not live');
ok(!M.vellumTetLive({ ...base, gpgpuVellumTetEnabled: false }), 'tet off: not live');
ok(M.vellumTetSupplySignature({ ...base, gpgpuVellumTetEnabled: false }, 16) === '', 'no signature while down');

// Supply shapes and bake (texSize 16 -> 6^3 grid, 750 tets).
{
  const s = M.buildVellumTetGpuSupply(base, 16);
  ok(!!s, 'supply builds');
  ok(s.vertexCount === 216 && s.tetCount === 750, 'vertex / tet counts', `${s.vertexCount}/${s.tetCount}`);
  ok(s.tetData.length === s.tetTexWidth * s.tetTexHeight * 4, 'tet texture payload sized to its layout');
  ok(s.adjData.length === s.adjTexWidth * s.adjTexHeight * 4 && s.adjTexWidth === 16 * s.maxDegree, 'adjacency payload in the pool-mirroring layout');
  ok(s.invMassData.length === 256 * 4, 'inverse-mass payload is pool-shaped');
  const half = 100 * 1.2 / 2;
  ok(Math.abs(s.posData[0] + half) < 1e-4 && Math.abs(s.posData[1] + half) < 1e-4 && Math.abs(s.posData[2] + half) < 1e-4, 'vertex 0 bakes at the centred block corner');
  const dormant = 216;
  ok(s.posData[dormant * 4] === s.posData[0] && s.posData[dormant * 4 + 1] === s.posData[1], 'dormant texels coincide with vertex 0');
  ok(s.invMassData[0] === 1 && s.invMassData[dormant * 4] === 0, 'inverse mass: live 1, dormant 0');
  // Rest volumes in the texture match the topology.
  let restOk = true;
  for (let t = 0; t < s.tetCount; t++) if (s.restData[t * 4] !== s.topology.restVolumes[t]) restOk = false;
  ok(restOk, 'rest texture carries the topology rest volumes');
  // Adjacency repack: vertex 0's slots in the pool layout
  // name the same (tet, corner) pairs as a direct topology
  // scan.
  const direct = new Set();
  for (let t = 0; t < s.tetCount; t++) for (let c = 0; c < 4; c++) if (s.topology.tets[t * 4 + c] === 0) direct.add(`${t}:${c}`);
  const packed = new Set();
  for (let slot = 0; slot < s.maxDegree; slot++) {
    const o = (0 + slot * 16) * 4; // vertex 0 row offset (oxlint erasing-op rewrite at integration, value identical)
    if (s.adjData[o] >= 0.5) packed.add(`${s.adjData[o] - 1}:${s.adjData[o + 1]}`);
  }
  ok(direct.size > 0 && [...direct].every((k) => packed.has(k)) && packed.size === direct.size, 'adjacency repack preserves vertex 0 pairs', `${direct.size} vs ${packed.size}`);
  // Twin consistency: at the baked rest state every Δλ
  // is exactly 0 (volume == target for every tet).
  const pos = new Float32Array(s.vertexCount * 3);
  for (let i = 0; i < s.vertexCount; i++) {
    const src = i;
    pos[i * 3] = s.topology.positions[src * 3];
    pos[i * 3 + 1] = s.topology.positions[src * 3 + 1];
    pos[i * 3 + 2] = s.topology.positions[src * 3 + 2];
  }
  const invMass = new Float32Array(s.vertexCount).fill(1);
  const lambdas = M.simulateVellumTetLambdaPass({ topology: s.topology, targetVolumes: s.topology.restVolumes, invMass, pos, compliance: 0, dtSub: 1 / 60 });
  ok(lambdas.every((v) => v === 0), 'rest state: every tet Δλ is 0');
}

// Shader strings carry the twin formulas.
{
  ok(M.SIM_VELLUM_TET_LAMBDA_FRAG.includes('xpbdDeltaLambda(volume - target, 0.0, uAlphaTilde, denom)'), 'lambda shader carries the twin Δλ form');
  ok(M.SIM_VELLUM_TET_LAMBDA_FRAG.includes('vellumTetGradients'), 'lambda shader computes the tet gradients');
  ok(M.SIM_VELLUM_TET_APPLY_FRAG.includes('corr += w * lambda * vellumTetCornerGrad(grads, adj.g);'), 'apply shader sums w λ grad per incident tet');
  ok(M.SIM_VELLUM_TET_APPLY_FRAG.includes('if (s >= uMaxDegree) break;'), 'apply shader walks to the supply degree');
  ok(M.SIM_VELLUM_TET_RELAX_FRAG.includes('prev + (volume - prev) * uRelaxK'), 'relax shader carries the creep form');
  ok(M.SIM_VELLUM_TET_RELAX_FRAG.includes('uTargetInit'), 'relax shader honours the init-from-rest flag');
}

console.log(`layer1-constitutive-gpu: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
