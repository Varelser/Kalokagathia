// Layer-1 test: constitutive unit (XPBD volume elements)
// — the tet decomposition covers the block's volume
// exactly; the volume gradients match finite differences;
// the constraint twins restore a compressed block's
// volume; the viscoelastic target creeps at the stated
// rate and never creeps at tau = 0.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'constitutive-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.constitutive-entry.ts'), `
export { buildVellumTetTopology, tetSignedVolume } from '${ROOT}/lib/vellumTetTopology';
export {
  tetVolumeGradients, relaxTetRestVolumes, simulateVellumTetLambdaPass,
  simulateVellumTetApplyPass, buildVellumTetSupply,
} from '${ROOT}/lib/vellumTetConstraints';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.constitutive-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

// ── Topology ───────────────────────────────────────────
{
  const one = M.buildVellumTetTopology({ nx: 2, ny: 2, nz: 2, spacing: 1 });
  ok(one && one.tetCount === 6, 'one cube decomposes into 6 tets');
  const sum = one.restVolumes.reduce((s, v) => s + v, 0);
  ok(near(sum, 1), 'the 6 rest volumes sum to the cube volume');
  ok(one.restVolumes.every((v) => near(v, 1 / 6)), 'each tet of the unit cube has volume 1/6');
  const block = M.buildVellumTetTopology({ nx: 3, ny: 3, nz: 3, spacing: 0.5 });
  ok(block.tetCount === 48 && near(block.restVolumes.reduce((s, v) => s + v, 0), 1),
    'a 3x3x3 block at spacing 0.5 has 48 tets covering volume 1');
  const mask = new Float32Array(27).fill(1);
  mask[0] = 0;
  const masked = M.buildVellumTetTopology({ nx: 3, ny: 3, nz: 3, spacing: 0.5, mask });
  ok(masked.tetCount < 48, 'the group mask drops the tets touching excluded vertices');
  ok(M.buildVellumTetTopology({ nx: 1, ny: 3, nz: 3, spacing: 1 }) === null, 'a degenerate grid builds nothing');
}

// ── Gradients vs finite differences ────────────────────
{
  const pos = new Float32Array([
    0.1, 0.2, 0.0,
    1.2, 0.1, 0.3,
    0.2, 1.1, 0.2,
    0.3, 0.2, 1.3,
  ]);
  const grads = M.tetVolumeGradients(pos, 0, 1, 2, 3);
  let sumErr = 0;
  for (let axis = 0; axis < 3; axis++) {
    sumErr = Math.max(sumErr, Math.abs(grads[axis] + grads[3 + axis] + grads[6 + axis] + grads[9 + axis]));
  }
  // Stored as float32, so the exact cancellation holds to
  // float32 rounding (~1e-7), not float64 epsilon.
  ok(sumErr < 1e-6, 'the four gradients sum to zero');
  // V is linear in each single coordinate, so the central
  // difference is exact at any eps; a larger eps only
  // reduces the float32 storage noise of the fixture.
  const eps = 1e-3;
  let worst = 0;
  for (let corner = 0; corner < 4; corner++) {
    for (let axis = 0; axis < 3; axis++) {
      const plus = new Float32Array(pos);
      plus[corner * 3 + axis] += eps;
      const minus = new Float32Array(pos);
      minus[corner * 3 + axis] -= eps;
      const fd = (M.tetSignedVolume(plus, 0, 1, 2, 3) - M.tetSignedVolume(minus, 0, 1, 2, 3)) / (2 * eps);
      worst = Math.max(worst, Math.abs(fd - grads[corner * 3 + axis]));
    }
  }
  ok(worst < 1e-4, `the gradients match finite differences (worst ${worst})`);
}

// ── Elastic response: volume restoration ───────────────
{
  const topo = M.buildVellumTetTopology({ nx: 3, ny: 3, nz: 3, spacing: 0.5 });
  const invMass = new Float32Array(topo.vertexCount).fill(1);
  const totalVolume = (pos) => {
    let s = 0;
    for (let t = 0; t < topo.tetCount; t++) {
      s += Math.abs(M.tetSignedVolume(pos, topo.tets[t * 4], topo.tets[t * 4 + 1], topo.tets[t * 4 + 2], topo.tets[t * 4 + 3]));
    }
    return s;
  };
  let pos = new Float32Array(topo.positions);
  for (let i = 0; i < topo.vertexCount; i++) pos[i * 3 + 1] *= 0.5; // compress y
  const before = totalVolume(pos);
  ok(near(before, 0.5, 1e-6), 'the compressed block holds half its volume');
  for (let iter = 0; iter < 60; iter++) {
    const lambdas = M.simulateVellumTetLambdaPass({
      topology: topo, targetVolumes: topo.restVolumes, invMass, pos, compliance: 0, dtSub: 1 / 60,
    });
    pos = M.simulateVellumTetApplyPass({ topology: topo, lambdas, invMass, pos });
  }
  const after = totalVolume(pos);
  ok(after > 0.9, `the constraint iterations restore the volume (${before.toFixed(3)} -> ${after.toFixed(3)})`);
  // Pinned vertices never move.
  const pinned = new Float32Array(topo.vertexCount).fill(1);
  pinned[0] = 0;
  const lambdas = M.simulateVellumTetLambdaPass({
    topology: topo, targetVolumes: topo.restVolumes, invMass: pinned, pos: topo.positions, compliance: 0, dtSub: 1 / 60,
  });
  const moved = M.simulateVellumTetApplyPass({ topology: topo, lambdas, invMass: pinned, pos: topo.positions });
  ok(moved[0] === topo.positions[0] && moved[1] === topo.positions[1] && moved[2] === topo.positions[2],
    'a pinned vertex (w = 0) never moves');
}

// ── Viscoelastic relaxation ────────────────────────────
{
  const rest = new Float32Array([1, 2]);
  const current = new Float32Array([0.5, 2]);
  const still = M.relaxTetRestVolumes({ restVolumes: rest, currentVolumes: current, state: null, dt: 1, tauSeconds: 0 });
  ok(still[0] === 1 && still[1] === 2, 'at tau = 0 the target never creeps (pure elasticity)');
  const crept = M.relaxTetRestVolumes({ restVolumes: rest, currentVolumes: current, state: null, dt: 2, tauSeconds: 2 });
  ok(near(crept[0], 1 + (0.5 - 1) * (1 - Math.exp(-1)), 1e-6), 'after one tau the target has crept by 1 - e^-1 toward the current volume');
  ok(crept[1] === 2, 'a tet already at its target does not move');
}

// ── Supply + defaults ──────────────────────────────────
{
  const topo = M.buildVellumTetTopology({ nx: 2, ny: 2, nz: 2, spacing: 1 });
  const supply = M.buildVellumTetSupply(topo);
  ok(supply.tetData.length === 24 && supply.restData.length === 6 && supply.maxDegree >= 3,
    'the supply carries the tet table, the rest volumes and the adjacency');
  const d = M.APP_STATE_DEFAULT_GPGPU;
  ok(d.gpgpuVellumTetEnabled === false && d.gpgpuVellumTetCompliance === 0 && d.gpgpuVellumTetRelaxSeconds === 0,
    'the defaults are off / rigid / purely elastic');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
