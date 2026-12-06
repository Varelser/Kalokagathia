// FLIP3D unit-conversion defect fix — dedicated test.
//
// Defect (triage record: expanded-ruler/
// pic-apic-loss-triage-record-20261206.md): the P2G splat
// deposited raw particle velocities while the grid is
// specified in cells/second (the pyroGridVelScale
// convention). The couple converted back with velScale, so
// the conversion applied twice and pic/apic lost a factor
// velScale per step (measured gain 0.117/step vs the
// coefficient 0.1171875). The fix converts at the splat:
// deposit = vel * uVelToGrid, uVelToGrid = 1/velScale. The
// APIC reconstruction C * d is already in grid units (C is
// formed from grid samples) and is added unconverted.
//
// Pins: (1) the shader/passes/material wiring, (2) the
// product arithmetic itself — a frozen-position transfer
// loop in the column-65 scene form, run with and without
// the conversion: with it, pic/apic/flip retain their
// velocity over 30 steps (the S1-F line in arithmetic
// form); without it, pic/apic collapse, reproducing the
// defect the test guards against.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.flip3d-units-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { flip3dP2GTransfer, flip3dGridVelocityFromTransfer, flip3dG2PTransfer, flip3dPressureProject, flip3dChiFromWeights } from './lib/flip3d.ts';
      export { pyroGridVelScale } from './lib/pyroGrid.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { flip3dP2GTransfer, flip3dGridVelocityFromTransfer, flip3dG2PTransfer, flip3dPressureProject, flip3dChiFromWeights, pyroGridVelScale } = lib;

// ---- (1) wiring pins ----------------------------------------
const splatSrc = readFileSync(join(ROOT, 'components/gpgpuShaderSimulationFlip3d.ts'), 'utf8');
const passesSrc = readFileSync(join(ROOT, 'components/gpgpuFlip3dPasses.ts'), 'utf8');
const assetsSrc = readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
check('splat shader declares uVelToGrid', splatSrc.includes('uniform float uVelToGrid;'));
check('splat converts the particle velocity on deposit', splatSrc.includes('vec3 deposit = vel * uVelToGrid;'));
check('APIC reconstruction is added after the conversion', splatSrc.includes('deposit += vec3(dot(r0, d), dot(r1, d), dot(r2, d));'));
check('the raw unconverted deposit form is gone', !splatSrc.includes('deposit = vel + vec3(dot(r0, d)'));
check('passes set uVelToGrid to the inverse couple scale',
  passesSrc.includes('uVelToGrid.value = 1 / pyroGridVelScale(flip3dHalfExtent(config), targets.resolution)'));
check('splat material declares uVelToGrid (default 1)', assetsSrc.includes('uVelToGrid:    { value: 1.0 }'));

// ---- (2) product arithmetic ---------------------------------
// Column-65 scene constants: halfExtent 225, N 64.
const velScale65 = pyroGridVelScale(225, 64);
check('column-65 velScale is 0.1171875', Math.abs(velScale65 - 0.1171875) < 1e-12, String(velScale65));
check('conversion is the exact inverse', Math.abs((1 / velScale65) * velScale65 - 1) < 1e-12);

// Transfer loop in the column-65 scene form (N=64, 16,384
// particles, rigid rotation blob), positions frozen so only
// the transfer arithmetic is exercised.
const N = 64, COUNT = 16384, CENTER = (N - 1) / 2, RADIUS = 15.7, OMEGA = 0.04;
const velScale = pyroGridVelScale(225, N);
const K = 1 / velScale;
let s = 1234;
const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
const pos = new Float32Array(COUNT * 3);
const vel0 = new Float32Array(COUNT * 3);
for (let i = 0; i < COUNT; i++) {
  let x, y, z;
  do { x = (rand() * 2 - 1) * RADIUS; y = (rand() * 2 - 1) * RADIUS; z = (rand() * 2 - 1) * RADIUS; }
  while (x * x + y * y + z * z > RADIUS * RADIUS);
  pos.set([x + CENTER, y + CENTER, z + CENTER], i * 3);
  vel0.set([-OMEGA * y, OMEGA * x, 0], i * 3);
}
const stats = (vel) => {
  let L = 0, mx = 0;
  for (let i = 0; i < COUNT; i++) {
    const px = pos[i * 3] - CENTER, py = pos[i * 3 + 1] - CENTER;
    const vx = vel[i * 3], vy = vel[i * 3 + 1];
    L += px * vy - py * vx;
    mx = Math.max(mx, Math.hypot(vx, vy, vel[i * 3 + 2]));
  }
  return { L, mx };
};
const S0 = stats(vel0);
const avgW = COUNT / (N * N * N);

function run(scheme, convert, steps = 30) {
  const P = { pos, vel: new Float32Array(vel0), affine: new Float32Array(COUNT * 9) };
  for (let step = 0; step < steps; step++) {
    // Deposit: with the fix the centre velocity is scaled
    // by K (the twin P2G adds the affine reconstruction in
    // grid units on top, exactly like the fixed shader).
    const depVel = new Float32Array(P.vel);
    if (convert) for (let i = 0; i < depVel.length; i++) depVel[i] *= K;
    const dep = { pos, vel: depVel, affine: P.affine };
    const { momentum, weights } = flip3dP2GTransfer(dep, N, scheme === 'flip' ? 'pic' : scheme);
    const grid0 = flip3dGridVelocityFromTransfer(momentum, weights);
    const chi = flip3dChiFromWeights(weights, N, avgW);
    const proj = flip3dPressureProject(grid0, chi, N, 16);
    // Couple: pic/apic take the projected sample; flip adds
    // the projected-minus-base delta. Both are converted
    // back by velScale (x1 in the unconverted control run,
    // which then double-applies nothing on deposit but
    // still converts on the way back — the defect).
    const sampleP = flip3dG2PTransfer(proj.vel, proj.vel, { pos, vel: P.vel, affine: P.affine }, N, 'pic', 0, 1).vel;
    const back = velScale; // the couple conversion is present in both runs; only the deposit differs
    if (scheme === 'flip') {
      const sampleB = flip3dG2PTransfer(grid0, grid0, { pos, vel: P.vel, affine: P.affine }, N, 'pic', 0, 1).vel;
      for (let i = 0; i < P.vel.length; i++) {
        const picV = sampleP[i] * back;
        const flipV = P.vel[i] + (sampleP[i] - sampleB[i]) * back;
        P.vel[i] = picV + (flipV - picV) * 0.95;
      }
    } else {
      for (let i = 0; i < P.vel.length; i++) P.vel[i] = sampleP[i] * back;
    }
    if (scheme === 'apic') {
      const out = flip3dG2PTransfer(proj.vel, grid0, { pos, vel: P.vel, affine: P.affine }, N, 'apic', 0, 1);
      P.affine = out.affine;
    }
  }
  return stats(P.vel);
}

for (const scheme of ['pic', 'apic', 'flip']) {
  const fixed = run(scheme, true);
  check(`${scheme}: L retention at step 30 with the fix >= 0.80`, fixed.L / S0.L >= 0.80, (fixed.L / S0.L).toFixed(4));
  check(`${scheme}: max-speed retention at step 30 with the fix >= 0.80`, fixed.mx / S0.mx >= 0.80, (fixed.mx / S0.mx).toFixed(4));
  check(`${scheme}: no blow-up with the fix (max speed <= 1.5x)`, fixed.mx / S0.mx <= 1.5, (fixed.mx / S0.mx).toFixed(4));
}
for (const scheme of ['pic', 'apic']) {
  const broken = run(scheme, false);
  check(`${scheme}: without the fix the loop collapses (retention <= 0.05)`, broken.L / S0.L <= 0.05, (broken.L / S0.L).toExponential(2));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
