// Defect C regression pin (2026-12-01): the XPBD velocity
// reconstruction must invert the engine's integration
// convention. The position pass integrates
// pos += vel × dt × uSpeed × 60, so the stored velocity is a
// per-frame displacement at dt = 1/60 / uSpeed = 1, and a
// displacement-to-velocity reconstruction must divide by
// dt × 60 × uSpeed (the grains velocity update does exactly
// this). Both XPBD reconstruction shaders (grid + mesh)
// originally divided by dt alone, over-reading the velocity
// by 60 × uSpeed every frame: any force seed (gravity,
// turbulence) exploded geometrically to domain-scale speeds
// (5,000–18,000) on the real GPU, while a zero-force scene
// stayed exactly still and legacy (no reconstruction) stayed
// calm. These pins keep the divisor, the uSpeed uniform and
// its per-frame feeding from regressing.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const fragOf = (src, marker) => {
  const i = src.indexOf(marker);
  if (i < 0) return '';
  const end = src.indexOf('`;', i);
  return src.slice(i, end < 0 ? undefined : end);
};

const vellumShader = read('components/gpgpuShaderSimulationVellum.ts');
const meshShader = read('components/gpgpuShaderVellumMesh.ts');
const assets = read('components/useGpgpuSimulationAssets.ts');
const passes = read('components/gpgpuSimulationPasses.ts');

const gridVel = fragOf(vellumShader, 'SIM_VELLUM_XPBD_VEL_FRAG');
const meshVel = fragOf(meshShader, 'SIM_VELLUM_MESH_VEL_FRAG');
check('grid XPBD velocity fragment is present', gridVel.length > 0);
check('mesh XPBD velocity fragment is present', meshVel.length > 0);

for (const [label, frag] of [['grid', gridVel], ['mesh', meshVel]]) {
  check(`${label}: declares the uSpeed uniform`, frag.includes('uniform float uSpeed;'));
  check(
    `${label}: reconstruction divides by dt × 60 × uSpeed`,
    frag.includes('(pos - prev) / max(uDt * 60.0 * uSpeed,'),
  );
  check(
    `${label}: the old dt-only divisor is gone`,
    !frag.includes('(pos - prev) / max(uDt,'),
  );
}

const meshMat = fragOf(assets, 'createVellumMeshVelMaterial');
const gridMat = fragOf(assets, 'createVellumXpbdVelMaterial');
check('mesh velocity material declares uSpeed', meshMat.includes('uSpeed: { value: 1 }'));
check('grid velocity material declares uSpeed', gridMat.includes('uSpeed: { value: 1 }'));
check(
  'passes feed uSpeed from the config (mesh path)',
  passes.includes('mvU.uSpeed.value = config.gpgpuSpeed;'),
);
check(
  'passes feed uSpeed from the config (grid path)',
  passes.includes('xvU.uSpeed.value = config.gpgpuSpeed;'),
);

// The convention itself, in numbers: at dt = 1/60 and
// uSpeed = 1 the reconstruction of a displacement d must be
// d (identity); at uSpeed = 2 it must be d / 2. The old
// dt-only divisor returned 60 × d in the first case.
const recon = (d, dt, speed) => d / Math.max(dt * 60.0 * speed, 1e-9);
check('convention: identity at dt=1/60, speed=1', Math.abs(recon(3.25, 1 / 60, 1) - 3.25) < 1e-9);
check('convention: halves at speed=2', Math.abs(recon(3.25, 1 / 60, 2) - 1.625) < 1e-9);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
