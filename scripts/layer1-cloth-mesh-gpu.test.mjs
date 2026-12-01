// CLOTH-GPU: the mesh topology GPU supply — gates, texture
// packing, and the pass chain (λ + apply twins) against the
// CLOTH-S1 CPU mirror over one substep.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
function ok(name, cond) {
  if (!cond) { console.error('FAIL', name); process.exit(1); }
  passed++;
  console.log('PASS ', name);
}
function near(a, b, tol) { return Math.abs(a - b) <= tol; }

const dir = mkdtempSync(join(tmpdir(), 'clothgpu-'));
const root = process.cwd();
writeFileSync(join(dir, 'entry.ts'), `
export {
  buildVellumMeshGpuSupply, vellumMeshTopologyLive, buildVellumMeshPinMask,
  simulateVellumMeshLambdaPass, simulateVellumMeshApplyPass,
  VELLUM_MESH_MAX_DEGREE, VELLUM_MESH_LINK_TEX_WIDTH,
} from '${join(root, 'lib/vellumMeshGpuSupply.ts')}';
export { createXpbdMeshMirror, stepXpbdMeshMirror } from '${join(root, 'lib/vellumMeshTopology.ts')}';
export {
  SIM_VELLUM_MESH_LAMBDA_FRAG, SIM_VELLUM_MESH_APPLY_FRAG, SIM_VELLUM_MESH_VEL_FRAG,
} from '${join(root, 'components/gpgpuShaderVellumMesh.ts')}';
`);
const out = join(dir, 'bundle.mjs');
await build({
  entryPoints: [join(dir, 'entry.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out,
  absWorkingDir: process.cwd(),
});
const M = await import(out);

// A triangulated W×H grid as OBJ text (XY plane).
function gridObj(w, h) {
  const lines = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) lines.push(`v ${x} ${y} 0`);
  const idx = (x, y) => y * w + x + 1;
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    lines.push(`f ${idx(x, y)} ${idx(x + 1, y)} ${idx(x, y + 1)}`);
    lines.push(`f ${idx(x + 1, y)} ${idx(x + 1, y + 1)} ${idx(x, y + 1)}`);
  }
  return lines.join('\n');
}

const base = {
  gpgpuVellumEnabled: true,
  gpgpuVellumSolverMode: 'xpbd',
  gpgpuVellumTopologySource: 'mesh',
  gpgpuMorphObjSource: gridObj(5, 4),
  gpgpuBounceRadius: 2,
  gpgpuSeed: 7,
  gpgpuAgeMax: 8,
  gpgpuVellumPin: 'top',
};
const TEX = 8;

// ── Gates ──
ok('supply is null on the grid source', M.buildVellumMeshGpuSupply({ ...base, gpgpuVellumTopologySource: 'grid' }, TEX) === null);
ok('supply is null in legacy solver mode', M.buildVellumMeshGpuSupply({ ...base, gpgpuVellumSolverMode: 'legacy' }, TEX) === null);
ok('supply is null without an OBJ source', M.buildVellumMeshGpuSupply({ ...base, gpgpuMorphObjSource: '' }, TEX) === null);
ok('supply is null when the mesh exceeds the pool', M.buildVellumMeshGpuSupply(base, 4) === null);

const supply = M.buildVellumMeshGpuSupply(base, TEX);
ok('supply stands for a small grid mesh', !!supply);
ok('vertex count follows the OBJ', supply.vertexCount === 20);
ok('links carry structural and bend kinds', supply.links.some((l) => l.bend === 0) && supply.links.some((l) => l.bend === 1));

// ── Packing ──
ok('link texture packs (a, b, rest, bend) per link', supply.links.every((l, li) =>
  supply.linkData[li * 4] === l.a && supply.linkData[li * 4 + 1] === l.b
  && near(supply.linkData[li * 4 + 2], l.rest, 1e-6) && supply.linkData[li * 4 + 3] === l.bend));
ok('link texture layout derives from the link count',
  supply.linkTexWidth === M.VELLUM_MESH_LINK_TEX_WIDTH
  && supply.linkTexHeight === Math.max(1, Math.ceil(supply.linkCount / M.VELLUM_MESH_LINK_TEX_WIDTH)));

// Adjacency: every vertex's slots enumerate its incident
// links exactly once, with the right endpoint flag.
{
  let good = true;
  const seen = new Map();
  for (let v = 0; v < supply.vertexCount; v++) {
    const x = v % TEX; const y = Math.floor(v / TEX);
    for (let s = 0; s < M.VELLUM_MESH_MAX_DEGREE; s++) {
      const o = (y * supply.adjTexWidth + (x + s * TEX)) * 4;
      const lp1 = supply.adjData[o];
      if (lp1 < 0.5) continue;
      const li = lp1 - 1;
      const flag = supply.adjData[o + 1];
      const link = supply.links[li];
      if (!((flag === 0 && link.a === v) || (flag === 1 && link.b === v))) good = false;
      const key = `${v}:${li}`;
      if (seen.has(key)) good = false;
      seen.set(key, true);
    }
  }
  // Every link appears exactly twice (once per endpoint).
  if (seen.size !== supply.linkCount * 2) good = false;
  ok('adjacency enumerates each link once per endpoint with correct flags', good);
}

// Pins: 'top' pins the max-Y rim (the last grid row).
{
  const topRow = new Set();
  for (let x = 0; x < 5; x++) topRow.add(3 * 5 + x);
  let good = true;
  for (let v = 0; v < supply.vertexCount; v++) {
    const w = supply.invMassData[v * 4];
    if (topRow.has(v) ? w !== 0 : w !== 1) good = false;
  }
  ok('the top rim is pinned through the inverse-mass texture', good);
}

// Dormant texels: pinned, coincident with vertex 0.
{
  let good = true;
  for (let i = supply.vertexCount; i < TEX * TEX; i++) {
    if (supply.invMass[i] !== 0) good = false;
    if (supply.posData[i * 4] !== supply.posData[0] || supply.posData[i * 4 + 1] !== supply.posData[1]) good = false;
  }
  ok('dormant texels are pinned at vertex 0', good);
}

// Degree cap: a 30-spoke fan hub exceeds 24 slots.
{
  const lines = ['v 0 0 0'];
  for (let i = 0; i < 30; i++) {
    const t = (i / 30) * Math.PI * 2;
    lines.push(`v ${Math.cos(t)} ${Math.sin(t)} 0`);
  }
  for (let i = 0; i < 30; i++) lines.push(`f 1 ${i + 2} ${((i + 1) % 30) + 2}`);
  ok('a hub past the degree cap rejects the supply',
    M.buildVellumMeshGpuSupply({ ...base, gpgpuMorphObjSource: lines.join('\n') }, 16) === null);
}

// ── Chain vs the CLOTH-S1 mirror (one substep) ──
{
  const rest = new Float32Array(supply.vertexCount * 3);
  for (let v = 0; v < supply.vertexCount; v++) {
    rest[v * 3] = supply.posData[v * 4];
    rest[v * 3 + 1] = supply.posData[v * 4 + 1];
    rest[v * 3 + 2] = supply.posData[v * 4 + 2];
  }
  const perturbed = new Float32Array(rest);
  for (let v = 0; v < supply.vertexCount; v++) {
    perturbed[v * 3] *= 1.3;
    perturbed[v * 3 + 2] += 0.05 * Math.sin(v * 1.7);
  }
  const invMassVerts = supply.invMass.slice(0, supply.vertexCount);
  const mirror = M.createXpbdMeshMirror(rest, supply.links, invMassVerts);
  mirror.pos.set(perturbed);
  const dt = 1 / 60;
  M.stepXpbdMeshMirror(mirror, { dt, substeps: 1, gravity: 0, compliance: 0.01, bendCompliance: 0.02 });

  const dl = M.simulateVellumMeshLambdaPass({
    links: supply.links, invMass: supply.invMass, pos: perturbed,
    compliance: 0.01, bendCompliance: 0.02, dtSub: dt,
  });
  const out = M.simulateVellumMeshApplyPass({
    links: supply.links, invMass: supply.invMass, pos: perturbed, rest, deltaLambda: dl,
  });
  let maxDiff = 0;
  for (let i = 0; i < rest.length; i++) maxDiff = Math.max(maxDiff, Math.abs(out[i] - mirror.pos[i]));
  ok(`the GPU pass chain matches the CPU mirror for one substep (max diff ${maxDiff.toExponential(2)})`, maxDiff < 1e-5);

  // The solve actually relaxes the stretch: rigid links
  // (α = 0) iterated over 20 substeps must pull the imposed
  // 30% strain well down. (One compliant substep barely
  // moves it — α̃ = α/dt² dominates the denominator — so the
  // trend is the honest assertion, not a single step.)
  const strain = (p) => {
    let m = 0;
    for (const l of supply.links) {
      if (l.bend) continue;
      const d = Math.hypot(p[l.b * 3] - p[l.a * 3], p[l.b * 3 + 1] - p[l.a * 3 + 1], p[l.b * 3 + 2] - p[l.a * 3 + 2]);
      m = Math.max(m, Math.abs(d - l.rest) / l.rest);
    }
    return m;
  };
  let cur = perturbed;
  for (let s = 0; s < 20; s++) {
    const dls = M.simulateVellumMeshLambdaPass({
      links: supply.links, invMass: supply.invMass, pos: cur,
      compliance: 0, bendCompliance: 0, dtSub: dt,
    });
    cur = M.simulateVellumMeshApplyPass({
      links: supply.links, invMass: supply.invMass, pos: cur, rest, deltaLambda: dls,
    });
  }
  ok(`iterating the chain relaxes the imposed strain (${strain(perturbed).toFixed(3)} -> ${strain(cur).toFixed(3)})`,
    strain(cur) < strain(perturbed) * 0.5);
}

// ── GLSL pins ──
ok('the lambda fragment computes Δλ per link from the table',
  M.SIM_VELLUM_MESH_LAMBDA_FRAG.includes('texture2D(uLinkTex, vUv)')
  && M.SIM_VELLUM_MESH_LAMBDA_FRAG.includes('xpbdDeltaLambda(dist - rest, 0.0, at, denom)'));
ok('the apply fragment walks adjacency slots with the degree bound',
  M.SIM_VELLUM_MESH_APPLY_FRAG.includes('for (int s = 0; s < 24; s++)')
  && M.SIM_VELLUM_MESH_APPLY_FRAG.includes('if (linkPlus1 < 0.5) continue;')
  && M.SIM_VELLUM_MESH_APPLY_FRAG.includes('pos += corr * uXpbdRelaxation;'));
ok('the apply fragment snaps pinned texels back to rest',
  M.SIM_VELLUM_MESH_APPLY_FRAG.includes('if (w <= 0.0)'));
ok('the velocity fragment zeroes pinned texels',
  M.SIM_VELLUM_MESH_VEL_FRAG.includes('if (w <= 0.0)')
  && M.SIM_VELLUM_MESH_VEL_FRAG.includes('(pos - prev) / max(uDt * 60.0 * uSpeed, 0.000000001)'));

console.log(`ALL PASS (${passed})`);
