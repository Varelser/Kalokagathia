// XP §2-08 density repulsion operator: the standalone
// modifier that reads the local density (the
// lib/gpgpuDensity.ts definition) and pushes away from
// the denser side. Pins (1) the CPU twin's behaviour —
// a compressed cluster spreads under the operator,
// monotonically in strength, with no effect at strength
// 0 or in sparse regions — (2) the resolution grammar
// (defaults off, plan shape), (3) the assembly grammar:
// the chunk and its uniforms stand only while the
// variant stands, and the off assembly is byte-identical
// to stock, (4) the WGSL twin block and its uniform
// tail, and (5) the WebGPU feature registration.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
const failures = [];
function check(name, cond) {
  if (cond) passed += 1;
  else failures.push(name);
}

const dir = mkdtempSync(join(tmpdir(), 'density-repel-'));
const outfile = join(dir, 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export { densityRepelVector, densityNormalised, DENSITY_REPEL_ACCEL, DENSITY_SAMPLES } from './lib/gpgpuDensity.ts';
      export { densityRepelActive, resolveDensityRepelPlan } from './lib/gpgpuDensityRepel.ts';
      export { GPGPU_FORCE_CHUNK_NAMES, normalizeGpgpuForceOrder } from './lib/gpgpuForceOrder.ts';
      export { resolveForceChunkActive } from './lib/gpgpuForceChunkMeta.ts';
      export { buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
});
const mod = await import(outfile);
const {
  densityRepelVector, densityNormalised, DENSITY_REPEL_ACCEL, DENSITY_SAMPLES,
  densityRepelActive, resolveDensityRepelPlan,
  GPGPU_FORCE_CHUNK_NAMES, normalizeGpgpuForceOrder,
  resolveForceChunkActive, buildVelocityFragment, DEFAULT_CONFIG,
} = mod;

// --- The twin's behaviour --------------------------------
const texSize = 16;
const count = texSize * texSize;
const pos = new Float32Array(count * 4);
// Cluster: the first 128 particles packed within radius
// 4 of the origin; the rest spread on a wide ring.
for (let i = 0; i < count; i++) {
  if (i < 128) {
    const a = (i / 128) * Math.PI * 2;
    const r = 1 + (i % 7);
    pos[i * 4] = Math.cos(a) * r;
    pos[i * 4 + 1] = Math.sin(a) * r;
    pos[i * 4 + 2] = ((i % 5) - 2) * 0.8;
  } else {
    // A coarse grid spaced 100 apart: no neighbours
    // within the radius at all.
    const g = i - 128;
    pos[i * 4] = (g % 8) * 100;
    pos[i * 4 + 1] = Math.floor(g / 8) * 100;
    pos[i * 4 + 2] = 500;
  }
}
const radius = 40;
const rest = 2;

// An edge particle of the cluster is pushed away from
// the cluster centre.
const edgeIdx = 6; // r = 1 + 6 = 7 on the +x side
const ev = densityRepelVector(pos, texSize, edgeIdx, radius, rest);
check('edge particle: nonzero repel vector', Math.hypot(...ev) > 0);
check('edge particle: pushed away from the centre',
  ev[0] * pos[edgeIdx * 4] + ev[1] * pos[edgeIdx * 4 + 1] > 0);
// Its magnitude is the normalised density (unit dir x den).
const edgeDen = densityNormalised(pos, texSize, edgeIdx, radius, rest);
check('edge particle: magnitude equals den (unit direction)',
  Math.abs(Math.hypot(...ev) - edgeDen) < 1e-9 && edgeDen > 0);
// A sparse-region particle feels exactly nothing.
const sparseIdx = 200;
check('sparse particle: zero vector',
  densityRepelVector(pos, texSize, sparseIdx, radius, rest).every((v) => v === 0));

// The operator alone, integrated: at each step the
// cluster particles take exactly the velocity the
// shader would add (vector x strength x ACCEL) and
// move by it. The cluster's mean distance to its
// centroid grows monotonically in strength and the
// peak density falls; strength 0 changes nothing.
function measure(p) {
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < 128; i++) { mx += p[i * 4]; my += p[i * 4 + 1]; mz += p[i * 4 + 2]; }
  mx /= 128; my /= 128; mz /= 128;
  let spread = 0;
  for (let i = 0; i < 128; i++) {
    spread += Math.hypot(p[i * 4] - mx, p[i * 4 + 1] - my, p[i * 4 + 2] - mz);
  }
  let peak = 0;
  for (let i = 0; i < 128; i++) peak = Math.max(peak, densityNormalised(p, texSize, i, radius, rest));
  return { spread: spread / 128, peak };
}
function simulate(strength, steps = 60) {
  const p = new Float32Array(pos);
  const dt = 1 / 60;
  for (let s = 0; s < steps; s++) {
    const next = new Float32Array(p);
    for (let i = 0; i < 128; i++) {
      const v = densityRepelVector(p, texSize, i, radius, rest);
      next[i * 4] += v[0] * strength * DENSITY_REPEL_ACCEL * dt;
      next[i * 4 + 1] += v[1] * strength * DENSITY_REPEL_ACCEL * dt;
      next[i * 4 + 2] += v[2] * strength * DENSITY_REPEL_ACCEL * dt;
    }
    p.set(next);
  }
  return measure(p);
}
const base = measure(pos);
const s0 = simulate(0);
const s1 = simulate(1);
const s2 = simulate(2);
check('strength 0 equals the untouched spread and peak',
  Math.abs(s0.spread - base.spread) < 1e-9 && Math.abs(s0.peak - base.peak) < 1e-9);
check('spread grows monotonically with strength',
  s1.spread > s0.spread && s2.spread > s1.spread);
check('peak density falls monotonically with strength',
  s1.peak <= s0.peak && s2.peak <= s1.peak && s2.peak < s0.peak);

// --- Resolution grammar ----------------------------------
check('defaults: operator off, strength 1, radius 40',
  DEFAULT_CONFIG.gpgpuDensityRepelEnabled === false
  && DEFAULT_CONFIG.gpgpuDensityRepelStrength === 1
  && DEFAULT_CONFIG.gpgpuDensityRepelRadius === 40);
check('densityRepelActive follows the key',
  densityRepelActive(DEFAULT_CONFIG) === false
  && densityRepelActive({ ...DEFAULT_CONFIG, gpgpuDensityRepelEnabled: true }) === true);
const plan256 = resolveDensityRepelPlan(DEFAULT_CONFIG, 256);
check('plan at texSize 256: 256 samples, stride 256, scale 1',
  plan256.samples === 256 && plan256.stride === 256 && plan256.sampleScale === 1);
const plan8 = resolveDensityRepelPlan(DEFAULT_CONFIG, 8);
check('plan at texSize 8: 64 samples, stride 1, scale 4',
  plan8.samples === 64 && plan8.stride === 1 && plan8.sampleScale === 4);
check('plan rest density rides the SPH rest density key',
  plan256.restDensity === Math.max(DEFAULT_CONFIG.gpgpuSphRestDensity, 0.0001));
check('plan clamps a negative strength to 0',
  resolveDensityRepelPlan({ ...DEFAULT_CONFIG, gpgpuDensityRepelStrength: -3 }, 16).strength === 0);

// --- Force order + chunk meta -----------------------------
check("'group-force' is appended after 'density-repel' as the last force chunk name (unit U2-2)",
  GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 1] === 'group-force'
  && GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 2] === 'density-repel');
check('normalisation keeps density-repel in the permutation',
  normalizeGpgpuForceOrder('density-repel,boids')[0] === 'density-repel'
  && normalizeGpgpuForceOrder('').includes('density-repel'));
check('chunk activity follows the key',
  resolveForceChunkActive('density-repel', DEFAULT_CONFIG) === 'inactive'
  && resolveForceChunkActive('density-repel', { ...DEFAULT_CONFIG, gpgpuDensityRepelEnabled: true }) === 'active');

// --- Assembly grammar --------------------------------------
const offA = buildVelocityFragment('', undefined, {});
const offB = buildVelocityFragment('', undefined, { densityRepel: false });
check('off assembly carries no trace of the operator',
  !offA.includes('uDensityRepel') && !offA.includes('Density repulsion'));
check('off assembly is byte-identical with the variant off',
  offA === offB);
const on = buildVelocityFragment('', undefined, { densityRepel: true });
check('on assembly splices the chunk and its uniforms',
  on.includes('uDensityRepelStrength') && on.includes('drAcc / drLen')
  && on.includes('uDensityRepelSampleScale'));
check('chunk loop bound is DENSITY_SAMPLES (256)',
  DENSITY_SAMPLES === 256 && on.includes('k < 256'));
check('chunk acceleration literal is DENSITY_REPEL_ACCEL (60)',
  DENSITY_REPEL_ACCEL === 60 && on.includes('uDelta * 60.0'));
check('chunk kernel form matches the twin',
  on.includes('max(0.0, 1.0 - q * q)') && on.includes('r2 > drH2 * 0.001'));

// --- WGSL twin + feature registration (source) --------------
const wgsl = readFileSync('lib/webgpuCompute.ts', 'utf8');
check('WGSL twin block stands behind its enable uniform',
  wgsl.includes('u.densityRepelEnabled > 0.5') && wgsl.includes('drAcc / drLen'));
check('WGSL uniform total is 832 bytes (re-pinned 2026-12-21 U1-7 — stick fields appended at the tail, indices 204-207)',
  wgsl.includes('const VEL_UNIFORM_BYTES = 832;'));
check('WGSL packing writes indices 196-202',
  wgsl.includes('velU[196] = f && f.densityRepelEnabled ? 1 : 0;')
  && wgsl.includes('velU[202] = f?.densityRepelPlan?.restDensity ?? 2;'));
const foundation = readFileSync('lib/webgpuComputeFoundation.ts', 'utf8');
check("feature 'density-repel' is supported and requested",
  foundation.includes("'density-repel'")
  && foundation.includes("features.push('density-repel')"));

if (failures.length) {
  console.log(`FAIL ${failures.length}: ${failures.join(' | ')}`);
  process.exit(1);
}
console.log(`PASS ${passed} checks (density-repel)`);
