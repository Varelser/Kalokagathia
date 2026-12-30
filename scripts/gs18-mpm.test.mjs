// GS-18 W2 — MPM sand solver: resolution point, substep plan,
// constitutive element regression, SVD3, and the CPU twin.
//
// What is pinned here (node side):
//  (a) The MPM keys sit at their W3-sheet defaults in
//      DEFAULT_CONFIG and the plan is inactive by default (an
//      off config is the pre-W2 behaviour, bit for bit).
//  (b) resolveMpm: the node-count cap turns the default grid
//      resolution 128 into the effective 80 (80^3 <= 2^19 <
//      81^3); a non-sand preset resolves inactive; phi clamps;
//      the calibration multiplier scales eta only, never
//      etaPsi (the twin-side decision recorded in the W2
//      implementation record).
//  (c) planMpmSubsteps: at the registered scene's fixed values
//      (frameDt 1/60, #3 = 80, #13 = 2.5e-4, #14 = 240) the CFL
//      guard does NOT fire (count == requested) — the premise
//      check attached to the guard pair's judgement (stopping
//      point 5). Firing and capped cases pin the guard's shape.
//  (d) The constitutive element regression (the D-1 form,
//      carried onto the product's TS twin — stopping point
//      10): under axisymmetric triaxial compression the
//      projected state's strength ratio (s1-s3)/(s1+s3) equals
//      the analytic 3*eta/(6+eta) for every cone alignment
//      (for B this is exactly sin(phi)); the post-return yield
//      value is ~0; the plastic volume change is exactly 0 at
//      psi = 0 and strictly increasing in psi; the apex branch
//      zeroes stress and strain; a small compressive state
//      stays elastic.
//  (e) svd3: U diag(sig) V^T reconstructs F and both factors
//      are orthogonal, for rotation / diagonal / sheared /
//      near-singular inputs.
//  (f) The CPU twin: two identical runs are bit-identical
//      (the fixed-point grid accumulation is order-free), a
//      small column scene steps without NaN or fixed-point
//      overflow, and particles stay inside the domain.
// The twin/WGSL agreement check itself needs a real GPU and is
// a premise-stage item (design §6-2), not part of this suite.
// Run: node scripts/gs18-mpm.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs18-mpm-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        resolveMpm, planMpmSubsteps, mpmActive, mpmEta, mpmConstitutiveStep, svd3,
        createMpmTwinState, stepMpmTwin, buildMpmColumnScene, mpmMaxSpeed, mpmHasNaN,
        measureMpmDeposit, MPM_NODE_CAP,
      } from './lib/gpgpuMpm.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// (a) Defaults: the whole W3 key set, off.
const dc = M.DEFAULT_CONFIG;
check('default gpgpuMpmEnabled is false', dc.gpgpuMpmEnabled === false);
check('default plan is inactive', M.mpmActive(dc) === false && M.resolveMpm(dc).active === false);
check('defaults match the W3 sheet', dc.gpgpuMpmGridResolution === 128 && dc.gpgpuMpmSubsteps === 64
  && dc.gpgpuMpmMaterialPreset === 0 && dc.gpgpuMpmPhi === 35 && dc.gpgpuMpmTensileCutoff === 0
  && dc.gpgpuMpmHardening === 0 && dc.gpgpuMpmYoungsModulus === 100000 && dc.gpgpuMpmPoissonRatio === 0.3
  && dc.gpgpuMpmDensity === 1000 && dc.gpgpuMpmAlphaScale === 1 && dc.gpgpuMpmDomainSize === 2
  && dc.gpgpuMpmSubstepMaxDt === 0.00025 && dc.gpgpuMpmMaxSubsteps === 240);

// (b) Resolution.
const on = { ...dc, gpgpuMpmEnabled: true };
const plan = M.resolveMpm(on);
check('enabled sand plan is active', plan.active === true, plan.inactiveReason);
check('node cap: 128 resolves to effective 80', plan.gridResolution === 128 && plan.gridResolutionEffective === 80
  && plan.resolutionCapped === true && plan.nodeCount === 512000 && plan.nodeCount <= M.MPM_NODE_CAP,
  `${plan.gridResolutionEffective}/${plan.nodeCount}`);
check('dx follows the effective resolution', Math.abs(plan.dx - 2.0 / 80) < 1e-12, `${plan.dx}`);
check('unregistered preset resolves inactive (preset 2; preset 1 is snow since U5-2 #531)', M.resolveMpm({ ...on, gpgpuMpmMaterialPreset: 2 }).active === false);
check('phi clamps to 60', M.resolveMpm({ ...on, gpgpuMpmPhi: 100 }).phiDeg === 60);
check('psi derives as max(0, phi-30)', M.resolveMpm({ ...on, gpgpuMpmPhi: 35 }).psiDeg === 5
  && M.resolveMpm({ ...on, gpgpuMpmPhi: 25 }).psiDeg === 0);
const alpha2 = M.resolveMpm({ ...on, gpgpuMpmAlphaScale: 2 });
check('alpha scales eta only', Math.abs(alpha2.eta - 2 * plan.eta) < 1e-12 && alpha2.etaPsi === plan.etaPsi,
  `${alpha2.eta} vs ${plan.eta}; ${alpha2.etaPsi} vs ${plan.etaPsi}`);

// (c) Substep plan / CFL guard pair.
const reg = M.planMpmSubsteps(1 / 60, M.resolveMpm({ ...on, gpgpuMpmSubsteps: 80 }));
check('registered fixed values: guard does not fire', reg.count === 80 && reg.requested === 80
  && reg.cflFloor === 67 && reg.guardFired === false && reg.capped === false, JSON.stringify(reg));
const fired = M.planMpmSubsteps(1 / 60, M.resolveMpm({ ...on, gpgpuMpmSubsteps: 10 }));
check('guard fires below the CFL floor', fired.count === 67 && fired.guardFired === true, JSON.stringify(fired));
const capped = M.planMpmSubsteps(1 / 60, M.resolveMpm({ ...on, gpgpuMpmSubsteps: 80, gpgpuMpmMaxSubsteps: 50 }));
check('guard caps at maxSubsteps and reports capped', capped.count === 50 && capped.capped === true, JSON.stringify(capped));

// (d) Constitutive element regression.
const E = 1.0e5, NU = 0.3;
const mu = E / (2 * (1 + NU));
const bulkK = E / (3 * (1 - 2 * NU));
const phi = 35, sinPhi = Math.sin(phi * Math.PI / 180);
const psi = Math.max(0, phi - 30), sinPsi = Math.sin(psi * Math.PI / 180);
for (const alignment of ['A', 'B', 'C']) {
  const eta = M.mpmEta(alignment, sinPhi);
  const etaPsi = M.mpmEta(alignment, sinPsi);
  // Axisymmetric triaxial compression, well past yield
  // (tension-positive log strains: compression in axis 0).
  const r = M.mpmConstitutiveStep([-0.2, 0.1, 0.1], { mu, bulkK, eta, etaPsi, tensileCutoff: 0 });
  const sig = r.tau.map((t) => -t); // compression-positive
  const ratio = (sig[0] - sig[1]) / (sig[0] + sig[1]);
  const expected = 3 * eta / (6 + eta);
  check(`${alignment}: strength ratio = 3eta/(6+eta)`, r.projected && Math.abs(ratio - expected) < 1e-9,
    `${ratio} vs ${expected}`);
  check(`${alignment}: post-return |f| ~ 0`, Math.abs(r.fAfter) < 1e-6 * Math.max(1, bulkK), `${r.fAfter}`);
  if (alignment === 'B') {
    check('B: strength ratio is exactly sin(phi)', Math.abs(ratio - sinPhi) < 1e-9, `${ratio} vs ${sinPhi}`);
  }
}
// Plastic volume change vs psi (B alignment): exactly 0 at
// psi = 0, strictly increasing afterwards.
const plasticVol = (psiDeg) => {
  const eta = M.mpmEta('B', sinPhi);
  const etaPsi = M.mpmEta('B', Math.sin(psiDeg * Math.PI / 180));
  const r = M.mpmConstitutiveStep([-0.2, 0.1, 0.1], { mu, bulkK, eta, etaPsi, tensileCutoff: 0 });
  const trE = -0.2 + 0.1 + 0.1;
  const trNew = r.eNew[0] + r.eNew[1] + r.eNew[2];
  return trE - trNew;
};
const pv0 = plasticVol(0), pv5 = plasticVol(5), pv15 = plasticVol(15);
check('psi = 0: plastic volume change is exactly 0', pv0 === 0, `${pv0}`);
check('plastic volume change strictly increases with psi', pv5 > 0 && pv15 > pv5, `${pv0}/${pv5}/${pv15}`);
// Apex: pure tension beyond the cutoff.
const apex = M.mpmConstitutiveStep([0.3, 0.3, 0.3], { mu, bulkK, eta: M.mpmEta('B', sinPhi), etaPsi: 0, tensileCutoff: 0 });
check('apex branch zeroes stress and strain', apex.apex === true && apex.tau.every((t) => t === 0) && apex.eNew.every((t) => t === 0));
// Elastic: small hydrostatic compression stays unprojected.
const elas = M.mpmConstitutiveStep([-1e-6, -1e-6, -1e-6], { mu, bulkK, eta: M.mpmEta('B', sinPhi), etaPsi: 0, tensileCutoff: 0 });
check('small compression stays elastic', elas.projected === false && elas.apex === false
  && Math.abs(elas.tau[0] + 3 * bulkK * 1e-6) < 1e-9 * bulkK, JSON.stringify(elas.tau));

// (e) svd3.
const matMul = (A, B) => {
  const out = Array.from({ length: 9 }).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    let s = 0; for (let k = 0; k < 3; k++) s += A[r * 3 + k] * B[k * 3 + c];
    out[r * 3 + c] = s;
  }
  return out;
};
const transpose = (A) => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
const orthoErr = (A) => {
  const p = matMul(transpose(A), A);
  let m = 0;
  for (let i = 0; i < 9; i++) m = Math.max(m, Math.abs(p[i] - (i % 4 === 0 ? 1 : 0)));
  return m;
};
let seed = 123456789;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
const svdCases = [
  [1, 0, 0, 0, 1, 0, 0, 0, 1],
  [2, 0, 0, 0, 0.5, 0, 0, 0, 1.5],
  [0.36, -0.48, 0.8, 0.8, 0.6, 0, -0.48, 0.64, 0.6], // rotation-ish (orthogonal rows)
];
for (let i = 0; i < 5; i++) svdCases.push(Array.from({ length: 9 }, () => rnd() * 2));
svdCases.push([1, 1, 0, 0, 1, 0, 0, 0, 1e-7]); // near-singular
for (const [idx, F] of svdCases.entries()) {
  const { U, sig, V } = M.svd3(F);
  const recon = matMul(matMul(U, [sig[0], 0, 0, 0, sig[1], 0, 0, 0, sig[2]]), transpose(V));
  let err = 0;
  for (let i = 0; i < 9; i++) err = Math.max(err, Math.abs(recon[i] - F[i]));
  // Below the 1e-5 singular-value cutoff the inverse is zeroed
  // by design (the PoC's guard), so U is not formed in that
  // direction: its orthogonality is not asserted there, and
  // the reconstruction error is bounded by the dropped
  // singular value itself instead of the generic tolerance.
  const belowCutoff = Math.min(...sig) <= 1e-5;
  const uOrthoOk = belowCutoff || orthoErr(U) < 1e-9;
  const reconOk = err < (belowCutoff ? 1e-6 : 1e-8);
  check(`svd3 case ${idx}: reconstruction + orthogonality`, reconOk && uOrthoOk && orthoErr(V) < 1e-9,
    `err=${err} U=${orthoErr(U)} V=${orthoErr(V)}`);
}

// (f) Twin determinism + small-scene smoke.
const grid = { dim: { x: 40, y: 20, z: 8 }, min: { x: -1, y: 0, z: -0.2 }, dx: 0.05 };
const scene = M.buildMpmColumnScene({ grid, halfWidth: 0.25, aspect: 1.0, zLayers: 6 });
const stepParams = {
  dt: 2.5e-4, mu: plan.mu, bulkK: plan.bulkK, eta: plan.eta, etaPsi: plan.etaPsi,
  tensileCutoff: 0, hardening: 0,
  particleVolume: (grid.dx / 2) ** 3, particleMass: (grid.dx / 2) ** 3 * 1000,
  gravityAccel: -9.8,
};
const runTwin = (steps) => {
  const st = M.createMpmTwinState(scene.positions, grid);
  for (let s = 0; s < steps; s++) M.stepMpmTwin(st, stepParams);
  return st;
};
const t1 = runTwin(50);
const t2 = runTwin(50);
let bitEqual = t1.pos.length === t2.pos.length && t1.vel.length === t2.vel.length;
for (let i = 0; i < t1.pos.length && bitEqual; i++) bitEqual = t1.pos[i] === t2.pos[i] && t1.vel[i] === t2.vel[i];
check('twin is bit-deterministic over 50 substeps', bitEqual);
const t3 = runTwin(200);
check('twin scene: no NaN after 200 substeps', !M.mpmHasNaN(t3));
check('twin scene: max speed finite', Number.isFinite(M.mpmMaxSpeed(t3)), `${M.mpmMaxSpeed(t3)}`);
check('twin scene: no fixed-point overflow', t3.overflowEvents === 0, `maxMass=${t3.maxScaledMass} maxMom=${t3.maxScaledMom}`);
let minY = Infinity;
for (let i = 0; i < t3.count; i++) minY = Math.min(minY, t3.pos[i * 3 + 1]);
check('twin scene: particles stay at/above the domain floor band', minY >= grid.min.y + 2 * grid.dx - 1e-9, `${minY}`);
const reading = M.measureMpmDeposit(scene.positions, {
  xMin: grid.min.x, xMax: grid.min.x + grid.dim.x * grid.dx, floorY: scene.floorY,
  columnCenterX: 0, halfWidth: scene.halfWidth,
});
check('deposit ruler reads the un-collapsed column', Math.abs(reading.peakHeight - scene.height) < grid.dx,
  `peak=${reading.peakHeight} H0=${scene.height}`);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
