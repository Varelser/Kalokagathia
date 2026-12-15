// Wave C 基-1 (残り) — conversion-constant move to the coupling
// registry + calibration ladder re-run.
//
// The curl -> rigid conversion factor 20.0 * 60.0 used to be
// restated inline in fillRigidCurlAccel / fillRigidCurlAngAccel
// (lib/rigidBodies.ts). It now comes from the coupling registry
// (lib/coupling.ts, pair 'field-rigid-curl', calibration.scale).
// This test is the calibration ladder re-run the move owes:
// it proves the product wiring's outputs are BIT-IDENTICAL to
// the pre-registry formula, reconstructed independently here
// from sampleCurlFieldFast and the literal old expression
//   k = curlStrength * 20.0 * 60.0 * forceScale
// across the prototype ladder forceScale {0.01, 0.03, 0.1, 0.3,
// 1.0} (the calibration dial documented on fillRigidCurlAccel),
// a curlStrength sweep, several field parameter sets, and full
// 120-frame solver trajectories driven both ways.
//
// Bit-identity is achievable because the registry scale is
// 1200 = 20.0 * 60.0 exactly, and the wiring evaluates
// curlStrength * (scale / 60.0) * 60.0 * forceScale with
// scale / 60.0 === 20.0 exactly (1200 / 60 is exact in
// IEEE 754) — the same factors in the same order as before.
// (Regrouping to curlStrength * 1200 * forceScale would NOT be
// bit-identical: it differs on ~20% of random inputs by <= 2
// ulp. That is why the factorised form is used.)
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wki1-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        createRigidSolver, stepRigidBodies,
        fillRigidCurlAccel, fillRigidCurlAngAccel, rigidCurlParamsFromConfig,
        quatRotate,
      } from './lib/rigidBodies.ts';
      export { sampleCurlFieldFast } from './lib/fieldGlyphSampling.ts';
      export { couplingCalibrationScale, productCouplingRegistry } from './lib/coupling.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  createRigidSolver, stepRigidBodies,
  fillRigidCurlAccel, fillRigidCurlAngAccel, rigidCurlParamsFromConfig,
  quatRotate, sampleCurlFieldFast,
  couplingCalibrationScale, productCouplingRegistry,
} = lib;

// ── Scene helpers (same shape as phase41) ─────────────────────
function makeCells(specs) {
  const n = specs.length;
  const centroids = new Float32Array(n * 3);
  const radii = new Float32Array(n);
  const coreRadii = new Float32Array(n);
  const cellCounts = new Int32Array(n);
  specs.forEach((s, i) => {
    centroids[i * 3] = s.pos[0]; centroids[i * 3 + 1] = s.pos[1]; centroids[i * 3 + 2] = s.pos[2];
    radii[i] = s.radius; coreRadii[i] = s.radius; cellCounts[i] = s.count ?? 10;
  });
  return { assignment: new Int32Array(0), localOffsets: new Float32Array(0), centroids, radii, coreRadii, cellCounts, bodyCount: n };
}
function gridSpecs(count = 64) {
  const specs = [];
  const side = Math.ceil(Math.cbrt(count));
  for (let i = 0; i < count; i++) {
    const x = (i % side) - (side - 1) / 2;
    const y = Math.floor(i / side) % side;
    const z = Math.floor(i / (side * side));
    specs.push({ pos: [x * 6, 30 + y * 6, z * 6 - 6], radius: 2, count: 10 });
  }
  return specs;
}
const LADDER = [0.01, 0.03, 0.1, 0.3, 1.0];
const STRENGTHS = [0, 0.25, 0.5, 1, 2, 4];

// ── 1. Registry is the source, with the documented value ─────
{
  const scale = couplingCalibrationScale('field-rigid-curl');
  check('registry: field-rigid-curl calibration.scale === 1200', scale === 1200, `${scale}`);
  check('registry: scale === 20.0 * 60.0 (the documented conversion)', scale === 20.0 * 60.0);
  check('registry: scale / 60.0 === 20.0 exactly (bit-identity premise)', scale / 60.0 === 20.0);
  const pair = productCouplingRegistry().get('field-rigid-curl');
  check('registry: pair is the stage-1 one-way field->rigid registration',
    !!pair && pair.a === 'field' && pair.b === 'rigid' && pair.direction === 'one-way' && pair.stageOrder === 1);
  let threw = false;
  try { couplingCalibrationScale('no-such-pair'); } catch { threw = true; }
  check('registry: unknown pair id throws (no silent default)', threw);
}

// ── 2. Gain arithmetic: factorised form === old expression ───
{
  let mismatch = 0;
  let total = 0;
  const scale = couplingCalibrationScale('field-rigid-curl');
  const perStep = scale / 60.0;
  const trial = (cs, fs) => {
    total++;
    if (!Object.is(cs * perStep * 60.0 * fs, cs * 20.0 * 60.0 * fs)) mismatch++;
  };
  for (const fs of LADDER) for (const cs of STRENGTHS) trial(cs, fs);
  let seed = 987654321;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < 200000; i++) trial(rnd() * 8, rnd() * 2);
  check(`gain: factorised registry form is bit-identical to the old expression (${total} trials)`,
    mismatch === 0, `${mismatch} mismatches`);
}

// ── Independent reconstruction of the pre-registry fillers ────
function oldFillAccel(state, params, curlStrength, forceScale, out) {
  const k = curlStrength * 20.0 * 60.0 * forceScale;
  for (let i = 0; i < state.bodies.length; i++) {
    const s = sampleCurlFieldFast(state.bodies[i].pos, params);
    out[i * 3] = s[0] * k;
    out[i * 3 + 1] = s[1] * k;
    out[i * 3 + 2] = s[2] * k;
  }
  return out;
}
function oldFillAngAccel(state, params, curlStrength, forceScale, out) {
  const k = curlStrength * 20.0 * 60.0 * forceScale;
  for (let i = 0; i < state.bodies.length; i++) {
    const body = state.bodies[i];
    const r = quatRotate(body.quat, [body.radius, 0, 0]);
    const ps = [body.pos[0] + r[0], body.pos[1] + r[1], body.pos[2] + r[2]];
    const s = sampleCurlFieldFast(ps, params);
    const fx = s[0] * k * body.mass;
    const fy = s[1] * k * body.mass;
    const fz = s[2] * k * body.mass;
    out[i * 3] = (r[1] * fz - r[2] * fy) * body.invInertia;
    out[i * 3 + 1] = (r[2] * fx - r[0] * fz) * body.invInertia;
    out[i * 3 + 2] = (r[0] * fy - r[1] * fx) * body.invInertia;
  }
  return out;
}
const arraysIdentical = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

// ── 3. Filler outputs: bit-identical across ladder x params ──
{
  const CFGS = [
    { gpgpuCurlEnabled: true, gpgpuCurlStrength: 1, gpgpuCurlScale: 0.008, gpgpuCurlSpeed: 1, gpgpuCurlMode: 'curl', gpgpuCurlOctaves: 1, gpgpuCurlSymmetry: 'none' },
    { gpgpuCurlEnabled: true, gpgpuCurlStrength: 1, gpgpuCurlScale: 0.02, gpgpuCurlSpeed: 1.7, gpgpuCurlMode: 'vortex', gpgpuCurlOctaves: 3, gpgpuCurlSymmetry: 'radial4' },
    { gpgpuCurlEnabled: true, gpgpuCurlStrength: 1, gpgpuCurlScale: 0.004, gpgpuCurlSpeed: 0.4, gpgpuCurlMode: 'ridged', gpgpuCurlOctaves: 2, gpgpuCurlSymmetry: 'octahedral' },
  ];
  let combos = 0;
  let bad = '';
  outer:
  for (const cfg of CFGS) {
    for (const time of [0, 2.75, 17.3]) {
      const state = createRigidSolver(makeCells(gridSpecs()), { glueEnabled: false, startSleeping: false });
      const params = rigidCurlParamsFromConfig(cfg, time);
      const n = state.bodies.length * 3;
      for (const fs of LADDER) {
        for (const cs of STRENGTHS) {
          const aNew = fillRigidCurlAccel(state, params, cs, fs, new Float32Array(n));
          const aOld = oldFillAccel(state, params, cs, fs, new Float32Array(n));
          if (!arraysIdentical(aNew, aOld)) { bad = `accel cfg ${cfg.gpgpuCurlMode} t=${time} fs=${fs} cs=${cs}`; break outer; }
          const gNew = fillRigidCurlAngAccel(state, params, cs, fs, new Float32Array(n));
          const gOld = oldFillAngAccel(state, params, cs, fs, new Float32Array(n));
          if (!arraysIdentical(gNew, gOld)) { bad = `angAccel cfg ${cfg.gpgpuCurlMode} t=${time} fs=${fs} cs=${cs}`; break outer; }
          combos++;
        }
      }
    }
  }
  check(`fillers: bit-identical to the pre-registry formula (${combos} ladder x strength x params combos, linear + angular)`,
    bad === '', bad);
}

// ── 4. Solver trajectories over the ladder: bit-identical ────
{
  const GRAVITY = -0.2 * 9.8 * 60;
  const BASE_OPTS = {
    gravityY: GRAVITY, floorEnabled: false, floorY: 0, bounceRadius: 1000,
    restitution: 0.2, friction: 0.5, glueEnabled: false, glueStrength: 45,
  };
  const CFG = {
    gpgpuCurlEnabled: true, gpgpuCurlStrength: 1, gpgpuCurlScale: 0.008,
    gpgpuCurlSpeed: 1, gpgpuCurlMode: 'curl', gpgpuCurlOctaves: 1, gpgpuCurlSymmetry: 'none',
  };
  const runDriven = (scale, useRegistryFillers, frames = 120) => {
    const state = createRigidSolver(makeCells(gridSpecs()), { glueEnabled: false, startSleeping: false });
    const accel = new Float32Array(state.bodies.length * 3);
    const angAccel = new Float32Array(state.bodies.length * 3);
    for (let f = 0; f < frames; f++) {
      const params = rigidCurlParamsFromConfig(CFG, state.time);
      if (useRegistryFillers) {
        fillRigidCurlAccel(state, params, CFG.gpgpuCurlStrength, scale, accel);
        fillRigidCurlAngAccel(state, params, CFG.gpgpuCurlStrength, scale, angAccel);
      } else {
        oldFillAccel(state, params, CFG.gpgpuCurlStrength, scale, accel);
        oldFillAngAccel(state, params, CFG.gpgpuCurlStrength, scale, angAccel);
      }
      stepRigidBodies(state, 1 / 60, { ...BASE_OPTS, externalAccel: accel, externalAngAccel: angAccel });
    }
    return state;
  };
  const stateIdentical = (a, b) => a.bodies.every((body, i) => {
    const o = b.bodies[i];
    return body.pos.every((v, j) => v === o.pos[j])
      && body.vel.every((v, j) => v === o.vel[j])
      && body.angVel.every((v, j) => v === o.angVel[j])
      && body.quat.every((v, j) => v === o.quat[j]);
  });
  let badScale = null;
  for (const scale of LADDER) {
    const viaRegistry = runDriven(scale, true);
    const viaOldFormula = runDriven(scale, false);
    if (!stateIdentical(viaRegistry, viaOldFormula)) { badScale = scale; break; }
  }
  check('trajectories: 120-frame coupled runs are bit-identical at every ladder scale (pos/vel/angVel/quat)',
    badScale === null, `first differing scale ${badScale}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
