// FIX-R2-MED-CURVATURE dedicated test (MED-10): the GPU-form
// curvature (fetch-level clamp only) disagrees with the CPU
// twin at boundary cells; with the centre clamp it agrees
// everywhere. Plus source pins for both shader paths.
//
// Landing form (2026-12-13, #166): the numeric model is updated
// to the span-aware form. The preserved test modelled the GPU
// form with plain *0.5 differences, but the CPU twin
// (lib/flip3d.ts) has since gained the clampedTapSpan division
// (MED-09D form), so the preserved numeric checks failed on the
// stale model rather than on the fix (REAPPLY_PREP_RECORD
// 2026-12-10; the span-aware model below is the substance of
// source-materials-adapted/verify_r2_curvature_span_model.mjs,
// run on the same field). The preserved source pins are kept,
// and the pins are strengthened per the pre-landing review
// (Duet memo section 4): all six taps and the three spans must
// read from the clamped centre, flipNormalAt must keep no
// fetchPhi(cell ...) tap, and the GLSL clamp must sit at the
// head of flip3dNormalAt. The unused direct esbuild import of
// the preserved form is dropped (esbuild is loaded through
// createRequire below).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync, readFileSync } from 'node:fs';

const ROOT = process.cwd();
const esbuild = createRequire(join(ROOT, 'package.json'))('esbuild');
let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

const entry = join(tmpdir(), 'r2-curv-entry.ts');
writeFileSync(entry, `export { flip3dCurvatureAt, flip3dIndex } from ${JSON.stringify(join(ROOT, 'lib/flip3d.ts'))};\n`);
const outfile = join(tmpdir(), 'r2-curv-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const T = await import(outfile);

// Deterministic pseudo-random phi field (same field as the
// preserved test).
const n = 6;
const phi = new Float32Array(n * n * n);
let seed = 1234567;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (let i = 0; i < phi.length; i++) phi[i] = rnd() * 4 - 2;
const at = (x, y, z) => phi[T.flip3dIndex(n, x, y, z)];
const clampC = (v) => Math.max(0, Math.min(n - 1, v));
const fetchClamped = (x, y, z) => at(clampC(x), clampC(y), clampC(z));
// flipTapSpan / clampedTapSpan, with the shader's max(span, 1.0).
const spanDiv = (c) => Math.max(Math.min(c + 1, n - 1) - Math.max(c - 1, 0), 1);

// Current GPU form WITHOUT the centre clamp (fetches clamp, the
// span and taps are evaluated at the unclamped centre).
function gpuNormalOld(x, y, z) {
  const gx = (fetchClamped(x + 1, y, z) - fetchClamped(x - 1, y, z)) / spanDiv(x);
  const gy = (fetchClamped(x, y + 1, z) - fetchClamped(x, y - 1, z)) / spanDiv(y);
  const gz = (fetchClamped(x, y, z + 1) - fetchClamped(x, y, z - 1)) / spanDiv(z);
  const len = Math.hypot(gx, gy, gz);
  return len < 1e-9 ? { x: 0, y: 0, z: 0 } : { x: gx / len, y: gy / len, z: gz / len };
}
function gpuCurvOld(x, y, z) {
  return (gpuNormalOld(x + 1, y, z).x - gpuNormalOld(x - 1, y, z).x) / spanDiv(x)
    + (gpuNormalOld(x, y + 1, z).y - gpuNormalOld(x, y - 1, z).y) / spanDiv(y)
    + (gpuNormalOld(x, y, z + 1).z - gpuNormalOld(x, y, z - 1).z) / spanDiv(z);
}
// Current GPU form WITH the centre clamp (the fix): the centre
// is clamped first; taps and spans are evaluated at the clamped
// centre.
function gpuNormalNew(x, y, z) {
  return gpuNormalOld(clampC(x), clampC(y), clampC(z));
}
function gpuCurvNew(x, y, z) {
  return (gpuNormalNew(x + 1, y, z).x - gpuNormalNew(x - 1, y, z).x) / spanDiv(x)
    + (gpuNormalNew(x, y + 1, z).y - gpuNormalNew(x, y - 1, z).y) / spanDiv(y)
    + (gpuNormalNew(x, y, z + 1).z - gpuNormalNew(x, y, z - 1).z) / spanDiv(z);
}

let oldDisagree = 0, newDisagree = 0, boundaryOldDisagree = 0;
for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) for (let z = 0; z < n; z++) {
  const twin = T.flip3dCurvatureAt(phi, n, x, y, z);
  if (Math.abs(gpuCurvOld(x, y, z) - twin) > 1e-6) {
    oldDisagree++;
    if (x === 0 || y === 0 || z === 0 || x === n - 1 || y === n - 1 || z === n - 1) boundaryOldDisagree++;
  }
  if (Math.abs(gpuCurvNew(x, y, z) - twin) > 1e-6) newDisagree++;
}
check('the unclamped-centre form disagrees with the twin somewhere', oldDisagree > 0);
check('the disagreements are at boundary cells', boundaryOldDisagree > 0 && boundaryOldDisagree === oldDisagree);
check('the centre-clamped form agrees with the twin everywhere', newDisagree === 0);

const glsl = readFileSync(join(ROOT, 'components/gpgpuShaderSimulationFlip3d.ts'), 'utf8');
check('GLSL normal clamps its centre', glsl.includes('cell = pyroClampCell(cell);'));
const glslFnAt = glsl.indexOf('vec3 flip3dNormalAt(sampler2D phiTex, vec3 cell) {');
const glslHead = glsl.slice(glslFnAt, glsl.indexOf('vec3 g = vec3(', glslFnAt));
check('GLSL centre clamp sits at the head of flip3dNormalAt', glslHead.includes('cell = pyroClampCell(cell);'));
const wgsl = readFileSync(join(ROOT, 'lib/webgpuCompute.ts'), 'utf8');
check('WGSL normal clamps its centre', wgsl.includes('let c = clamp(cell, vec3f(0.0), vec3f(u.gridN - 1.0));'));
check('WGSL taps read from the clamped centre', [
  'fetchPhi(c + vec3f(1.0, 0.0, 0.0))', 'fetchPhi(c - vec3f(1.0, 0.0, 0.0))',
  'fetchPhi(c + vec3f(0.0, 1.0, 0.0))', 'fetchPhi(c - vec3f(0.0, 1.0, 0.0))',
  'fetchPhi(c + vec3f(0.0, 0.0, 1.0))', 'fetchPhi(c - vec3f(0.0, 0.0, 1.0))',
].every((t) => wgsl.includes(t)));
check('WGSL spans read from the clamped centre', [
  'flipTapSpan(c.x)', 'flipTapSpan(c.y)', 'flipTapSpan(c.z)',
].every((t) => wgsl.includes(t)));
const normalFn = wgsl.slice(wgsl.indexOf('fn flipNormalAt'), wgsl.indexOf('fn flipCurvatureAt'));
check('WGSL flipNormalAt keeps no unclamped-centre tap', !normalFn.includes('fetchPhi(cell'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
