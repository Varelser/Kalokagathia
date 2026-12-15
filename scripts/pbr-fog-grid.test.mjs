// Phase B unit G (heterogeneous media): dedicated checks.
// (1) half-float encoding roundtrip, (2) the density field
// builder (uniform / clustered / empty), (3) a CPU twin of
// the shader estimator (Woodcock event sampling + marched
// transmittance) against analytic values on slab densities,
// (4) extension resolution + uniform packing, (5) source pins.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-fogg-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export {
        PBR_RENDER_EXTENSIONS_OFF, PBR_RENDER_COMPUTE_WGSL,
        resolvePbrRenderExtensions, pbrRenderSceneFromConfig,
        buildPbrRenderUniformData, resolvePbrRenderParams, PBR_RENDER_UNIFORM_SIZE,
        buildPbrFogDensityField, pbrFloatToHalfBits, PBR_FOG_GRID_DIM,
        buildPbrParticleGrid,
      } from './lib/gpgpuPbrRender.ts';
      export { PBR_RENDER_GL_TRACE_GLSL } from './lib/gpgpuPbrRenderGl.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

function halfToFloat(h) {
  const sign = (h >> 15) & 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return (sign ? -1 : 1) * (frac / 1024) * Math.pow(2, -14);
  if (exp === 31) return frac === 0 ? (sign ? -Infinity : Infinity) : NaN;
  return (sign ? -1 : 1) * (1 + frac / 1024) * Math.pow(2, exp - 15);
}

// ---- (1) half encoding ----
{
  check('half(0) = 0', M.pbrFloatToHalfBits(0) === 0);
  check('half(1) = 0x3c00', M.pbrFloatToHalfBits(1) === 0x3c00);
  check('half(0.5) roundtrip', near(halfToFloat(M.pbrFloatToHalfBits(0.5)), 0.5, 1e-4));
  check('half(0.1) roundtrip', near(halfToFloat(M.pbrFloatToHalfBits(0.1)), 0.1, 1e-3));
  check('half(0.999) roundtrip', near(halfToFloat(M.pbrFloatToHalfBits(0.999)), 0.999, 1e-3));
  check('half clamps >65504 to inf', M.pbrFloatToHalfBits(1e6) === 0x7c00);
}

// ---- (2) density field builder ----
const DIM = M.PBR_FOG_GRID_DIM;
function makeGrid(positions, gridMin = [0, 0, 0], gridCell = 0.5, gridDim = 16) {
  const flat = new Float32Array(positions.length * 3);
  positions.forEach((p, i) => { flat[i * 3] = p[0]; flat[i * 3 + 1] = p[1]; flat[i * 3 + 2] = p[2]; });
  return M.buildPbrParticleGrid(flat, 0.2, { gridMin, gridCell, gridDim });
}
function decodeField(u16) {
  const out = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) out[i] = halfToFloat(u16[i]);
  return out;
}
{
  check('null grid -> null field', M.buildPbrFogDensityField(null) === null);
  // dense lattice over the box (span = 0.5*16 = 8): one
  // particle per field texel on average
  const pos = [];
  for (let x = 0; x < 32; x++) for (let y = 0; y < 32; y++) for (let z = 0; z < 32; z++) pos.push([(x + 0.5) * 0.25, (y + 0.5) * 0.25, (z + 0.5) * 0.25]);
  const f = decodeField(M.buildPbrFogDensityField(makeGrid(pos)));
  let mn = Infinity, mx = 0;
  for (let z = 2; z < DIM - 2; z++) for (let y = 2; y < DIM - 2; y++) for (let x = 2; x < DIM - 2; x++) {
    const v = f[(z * DIM + y) * DIM + x];
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  check('uniform lattice: max is 1', near(mx, 1, 1e-3), `${mx}`);
  check('uniform lattice: interior near-uniform (min > 0.2)', mn > 0.2, `${mn}`);
  // one tight cluster at (1,1,1): peak near that corner, far corner ~0
  const cluster = [];
  for (let i = 0; i < 200; i++) cluster.push([1 + (i % 5) * 0.05, 1 + ((i / 5 | 0) % 5) * 0.05, 1 + ((i / 25 | 0) % 5) * 0.05]);
  const fc = decodeField(M.buildPbrFogDensityField(makeGrid(cluster)));
  const at = (x, y, z) => fc[(z * DIM + y) * DIM + x];
  check('cluster: max is 1', near(Math.max(...fc), 1, 1e-3));
  check('cluster: peak near the cluster', at(4, 4, 4) > 0.5, `${at(4, 4, 4)}`);
  check('cluster: far corner is empty', at(28, 28, 28) === 0, `${at(28, 28, 28)}`);
}

// ---- (3) CPU twin of the estimator on slab densities ----
// 1D medium on [0, L]: g(x) piecewise constant per slab.
// Event sampling = Woodcock with majorant mu; no-event
// weight = exp(-mu * marched tau). The twin mirrors the
// shader's branch structure (box = the whole segment here).
let seed = 987654321;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
function twinSegment(mu, L, g) {
  let t = 0;
  for (let e = 0; e < 200; e++) {
    t += -Math.log(Math.max(rnd(), 1e-6)) / mu;
    if (t >= L) break;
    if (rnd() < g(t)) return { event: true, at: t };
  }
  const steps = Math.min(512, Math.max(1, Math.ceil(L / (8 / 32))));
  const dt = L / steps;
  let tau = 0;
  for (let s = 0; s < steps; s++) tau += g((s + 0.5) * dt) * dt;
  return { event: false, w: Math.exp(-mu * tau) };
}
{
  const mu = 0.35, L = 8;
  const N = 60000;
  // uniform g = 1: event probability 1 - exp(-mu L); exit weight exp(-mu L)
  let ev = 0, wSum = 0;
  for (let i = 0; i < N; i++) { const r = twinSegment(mu, L, () => 1); if (r.event) ev++; else wSum += r.w; }
  const pEv = 1 - Math.exp(-mu * L);
  check('twin uniform: event rate matches 1-exp(-mu L)', Math.abs(ev / N - pEv) < 0.01, `${ev / N} vs ${pEv}`);
  check('twin uniform: exit weight is exp(-mu L)', near(wSum / (N - ev), Math.exp(-mu * L), 1e-3), `${wSum / (N - ev)}`);
  // two slabs: g = 0.25 on [0,4), 1.0 on [4,8]: T = exp(-mu*(0.25*4 + 1*4))
  const g2 = (x) => (x < 4 ? 0.25 : 1.0);
  let ev2 = 0, wSum2 = 0;
  for (let i = 0; i < N; i++) { const r = twinSegment(mu, L, g2); if (r.event) ev2++; else wSum2 += r.w; }
  const tExact = Math.exp(-mu * (0.25 * 4 + 1.0 * 4));
  check('twin slabs: Woodcock survival P(no event) ~ T', Math.abs((N - ev2) / N - tExact) / tExact < 0.03, `${(N - ev2) / N} vs ${tExact}`);
  check('twin slabs: exit weight ~ T (marched)', Math.abs(wSum2 / (N - ev2) - tExact) / tExact < 0.01, `${wSum2 / (N - ev2)} vs ${tExact}`);
  // energy: exit weight never exceeds 1
  let maxW = 0;
  for (let i = 0; i < 5000; i++) { const r = twinSegment(mu, L, g2); if (!r.event && r.w > maxW) maxW = r.w; }
  check('twin: exit weight <= 1 (no energy creation)', maxW <= 1, `${maxW}`);
}

// ---- (4) extensions + uniform ----
const CAM = { camera: { pos: [0, 8.85, 26], target: [0, 6.85, 0], focal: 3.1152, focusDist: 26 } };
{
  check('fogGrid defaults off', M.resolvePbrRenderExtensions({}).fogGrid === false);
  check('fogGrid resolves on', M.resolvePbrRenderExtensions({ gpgpuPbrFogGrid: true }).fogGrid === true);
  const grid = makeGrid([[4, 4, 4], [5, 4, 4]]);
  const scene = M.pbrRenderSceneFromConfig({ gpgpuPbrFogEnabled: true, gpgpuPbrFogGrid: true }, { ...CAM, particles: grid });
  const buf = M.buildPbrRenderUniformData(scene, M.resolvePbrRenderParams({}), 0, 64, 64);
  const f = new Float32Array(buf);
  check('uniform size is 640', buf.byteLength === 640 && M.PBR_RENDER_UNIFORM_SIZE === 640, `${buf.byteLength}`); // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
  check('uniform: fogGrid flag f[148] = 1', f[148] === 1, `${f[148]}`);
  check('uniform: box min f[152..154]', near(f[152], 0) && near(f[153], 0) && near(f[154], 0), `${f[152]},${f[153]},${f[154]}`);
  check('uniform: box span f[155] = 8', near(f[155], 8), `${f[155]}`);
  const sceneOff = M.pbrRenderSceneFromConfig({}, { ...CAM, particles: grid });
  const fOff = new Float32Array(M.buildPbrRenderUniformData(sceneOff, M.resolvePbrRenderParams({}), 0, 64, 64));
  check('uniform: flag 0 when the key is off', fOff[148] === 0);
}

// ---- (5) source pins ----
{
  const wgsl = M.PBR_RENDER_COMPUTE_WGSL;
  check('WGSL binds texture_3d at 30', wgsl.includes('@binding(30) var fogTex: texture_3d<f32>'));
  check('WGSL has the Woodcock accept', wgsl.includes('kaloPtRnd() < kaloPtFogGridAt(p)'));
  check('WGSL struct carries fogBoxSpan', wgsl.includes('fogBoxMin: vec3f, fogBoxSpan: f32'));
  const glsl = M.PBR_RENDER_GL_TRACE_GLSL;
  check('GLSL declares sampler3D uFogTex', glsl.includes('uniform sampler3D uFogTex'));
  check('GLSL has the Woodcock accept', glsl.includes('kaloPtRnd() < kaloPtFogGridAt(p)'));
  const reg = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
  check('registry holds gpgpuPbrFogGrid', reg.keys.some((k) => k.key === 'gpgpuPbrFogGrid'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
