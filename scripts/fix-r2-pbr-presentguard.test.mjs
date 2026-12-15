// FIX-R2-PBR-PRESENTGUARD dedicated test (rebuilt 2026-12-14
// for the #196 rebuild on the chained cumulative base, uniform
// 624 -> 640; the 2026-12-11 recreation for the 544 -> 560 form
// is the lineage parent of this file — slots and pins are
// re-derived for the cumulative base, it is not a byte copy).
// Subject: S3 #10 remainder in lib/gpgpuPbrRender.ts —
// (1) the present shader's resX/resY lower-bound guard,
// (2) the WGSL zero-vector normalize guard (kaloPtSafeNorm, 7
// call sites), (3) the ior guard in buildPbrRenderUniformData
// (judged on the value as stored in float32), (4) the PBR-1
// material parameter transfer (specularLevel / clearcoat /
// clearcoatRoughness / subsurface at floats 156..159, uniform
// 624 -> 640 bytes) with the transfer-time specularLevel
// fallback to the material default 0.5, and the dielectric
// f0 = 0.08 * specularLevel correction (3 sites in kaloPtTrace
// on this base).
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.presentguard-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        PBR_RENDER_UNIFORM_SIZE, PBR_RENDER_PHOTON_TOTAL_OFFSET,
        PBR_RENDER_BVH_FLAGS_OFFSET,
        PBR_RENDER_COMPUTE_WGSL, PBR_RENDER_PHOTON_WGSL,
        PBR_RENDER_PRESENT_WGSL, buildPbrRenderUniformData,
      } from './lib/gpgpuPbrRender.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const baseMaterial = {
  baseColor: [0.62, 0.62, 0.64], metallic: 0.1, roughness: 0.35,
  specularLevel: 0.8, clearcoat: 0.6, clearcoatRoughness: 0.2, subsurface: 0.45,
  sheen: 0.1, sheenRoughness: 0.5, anisotropy: 0.2, anisotropyRotation: 0.25,
  iridescence: 0.3, iridescenceIor: 1.3, iridescenceThickness: 400,
  envIntensity: 0.9,
};
const makeScene = (ior, material = baseMaterial) => ({
  material, transmission: 0, ior,
  light: { pos: [10, 18, 6], intensity: 900, radius: 2 },
  envRot: 0,
  camera: { pos: [0, 8, 26], target: [0, 6, 0], focal: 3.1152, focusDist: 26 },
  mesh: { center: [0, 6.35, 0], radius: 6.2 },
  particles: null, aov: 0, rot: 0, rotCenter: [0, 6.35, 0],
});
const params = { full: true, quality: 3, samples: 256, bounces: 4, aperture: 0 };
const f32arr = (ior, material) =>
  new Float32Array(M.buildPbrRenderUniformData(makeScene(ior, material), params, 0, 64, 64));
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

// ── (3) ior guard behaviour ────────────────────────────────
for (const bad of [0, -1.5, NaN, Infinity, -Infinity]) {
  check(`ior guard: ior=${String(bad)} falls back to 1.5`, near(f32arr(bad)[32], 1.5), `${f32arr(bad)[32]}`);
}
for (const good of [1.33, 2.4, 1.5]) {
  check(`ior guard: ior=${good} passes through`, near(f32arr(good)[32], good), `${f32arr(good)[32]}`);
}
// (#196 finding 2a) the guard judges the value as stored in
// float32: a finite double that overflows f32 must fall back.
check('ior guard: ior=1e39 (finite double, infinite in f32) falls back to 1.5',
  near(f32arr(1e39)[32], 1.5), `${f32arr(1e39)[32]}`);
check('ior guard: ior=3.5e38 (above the f32 maximum) falls back to 1.5',
  near(f32arr(3.5e38)[32], 1.5), `${f32arr(3.5e38)[32]}`);
check('ior guard: ior=1e38 (finite in f32) passes through as f32',
  f32arr(1e38)[32] === Math.fround(1e38), `${f32arr(1e38)[32]}`);

// ── (4) size + transfer behaviour ──────────────────────────
{
  const buf = M.buildPbrRenderUniformData(makeScene(1.5), params, 0, 64, 64);
  check('uniform size is 640 bytes', M.PBR_RENDER_UNIFORM_SIZE === 640 && buf.byteLength === 640,
    `${M.PBR_RENDER_UNIFORM_SIZE} ${buf.byteLength}`);
  check('photon / BVH offsets unchanged', M.PBR_RENDER_PHOTON_TOTAL_OFFSET === 444
    && M.PBR_RENDER_BVH_FLAGS_OFFSET === 512,
    `${M.PBR_RENDER_PHOTON_TOTAL_OFFSET} ${M.PBR_RENDER_BVH_FLAGS_OFFSET}`);
  const f = new Float32Array(buf);
  check('material transfer: floats 156..159 carry the PBR-1 parameters',
    near(f[156], 0.8) && near(f[157], 0.6) && near(f[158], 0.2) && near(f[159], 0.45),
    `${f[156]} ${f[157]} ${f[158]} ${f[159]}`);
}

// ── (4 / finding 3) specularLevel transfer-time fallback ───
{
  const noSpec = { ...baseMaterial };
  delete noSpec.specularLevel;
  const f = f32arr(1.5, noSpec);
  check('specularLevel missing: transfer falls back to the material default 0.5 (no NaN)',
    f[156] === 0.5 && Number.isFinite(f[156]), `${f[156]}`);
  const half = f32arr(1.5, { ...baseMaterial, specularLevel: 0.5 });
  check('specularLevel 0.5: f0 = 0.08 * 0.5 is bit-identical to 0.04 in f32',
    Math.fround(Math.fround(0.08) * half[156]) === Math.fround(0.04),
    `${Math.fround(Math.fround(0.08) * half[156])} vs ${Math.fround(0.04)}`);
  check('specularLevel missing: the fallback keeps the same f0 bit value',
    Math.fround(Math.fround(0.08) * f[156]) === Math.fround(0.04),
    `${Math.fround(Math.fround(0.08) * f[156])}`);
}

// ── (1) present guard shape ────────────────────────────────
check('present WGSL: resX/resY lower-bound guard',
  M.PBR_RENDER_PRESENT_WGSL.includes('let resX = max(u32(pb.y), 1u);')
  && M.PBR_RENDER_PRESENT_WGSL.includes('let resY = max(u32(pb.z), 1u);'));

// ── (2) kaloPtSafeNorm shape + 7 call sites ────────────────
const C = M.PBR_RENDER_COMPUTE_WGSL;
check('compute WGSL: kaloPtSafeNorm defined with 1e-6 threshold and +Y fallback',
  C.includes('fn kaloPtSafeNorm(v: vec3f) -> vec3f')
  && C.includes('if (l > 1e-6) { return v / l; }')
  && C.includes('return vec3f(0.0, 1.0, 0.0);'));
const sites = [
  ['tangent cross', 'return kaloPtSafeNorm(cross(a, n));'],
  ['ggx direction', 'let h = kaloPtSafeNorm(t * (sth * cos(phi))'],
  ['cosine direction', 'return kaloPtSafeNorm(t * (r * cos(phi))'],
  ['key light point', 'let toL = kaloPtSafeNorm(c - n);'],
  ['array light point', 'let toL = kaloPtSafeNorm(c - p);'],
];
for (const [name, needle] of sites) {
  check(`compute WGSL: ${name} goes through kaloPtSafeNorm`, C.includes(needle));
}
check('compute WGSL: both half-vector sites go through kaloPtSafeNorm',
  (C.match(/let hv2 = kaloPtSafeNorm\(v \+ ld2\);/g) ?? []).length === 2);
check('compute WGSL: no raw degenerate normalize remains at the guarded sites',
  !C.includes('let hv2 = normalize(v + ld2);')
  && !C.includes('let toL = normalize(c - n);')
  && !C.includes('let toL = normalize(c - p);')
  && !C.includes('return normalize(cross(a, n));'));
check('photon WGSL: the kaloPhTangent twin is out of scope and untouched',
  !M.PBR_RENDER_PHOTON_WGSL.includes('kaloPtSafeNorm')
  && M.PBR_RENDER_PHOTON_WGSL.includes('return normalize(cross(a, n));'));

// ── (2 / finding 1) SafeNorm numeric behaviour ─────────────
// JS f32 transcriptions of the WGSL helper, of the built-in
// normalize it replaces, and of the material twin's vNorm
// (v * (1 / l), same threshold and comparison direction).
// The claim pinned here is agreement WITHIN TOLERANCE (1e-6),
// not bit identity: v / l and v * (1 / l) can differ by ulps.
const fr = Math.fround;
const len3 = (v) => fr(Math.hypot(v[0], v[1], v[2]));
const safeNormT = (v) => {
  const l = len3(v);
  return l > fr(1e-6) ? [fr(v[0] / l), fr(v[1] / l), fr(v[2] / l)] : [0, 1, 0];
};
const builtinT = (v) => {
  const l = len3(v);
  return [fr(v[0] / l), fr(v[1] / l), fr(v[2] / l)];
};
const vNormT = (v) => {
  const l = len3(v);
  return l > fr(1e-6) ? [fr(v[0] * fr(1 / l)), fr(v[1] * fr(1 / l)), fr(v[2] * fr(1 / l))] : [0, 1, 0];
};
const maxDiff = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
check('SafeNorm numeric: zero input falls back to +Y',
  JSON.stringify(safeNormT([0, 0, 0])) === '[0,1,0]', JSON.stringify(safeNormT([0, 0, 0])));
for (const v of [[1, 2, 3], [-0.5, 0.25, 2], [10, -3, 0.001], [0, 0, -7], [123.4, -56.7, 8.9]]) {
  check(`SafeNorm numeric: ${JSON.stringify(v)} agrees with built-in normalize within 1e-6`,
    maxDiff(safeNormT(v), builtinT(v)) <= 1e-6, `${maxDiff(safeNormT(v), builtinT(v))}`);
  check(`SafeNorm numeric: ${JSON.stringify(v)} agrees with the vNorm twin within 1e-6`,
    maxDiff(safeNormT(v), vNormT(v)) <= 1e-6, `${maxDiff(safeNormT(v), vNormT(v))}`);
}
check('SafeNorm numeric: length exactly 1e-6 falls back to +Y (strict >)',
  JSON.stringify(safeNormT([1e-6, 0, 0])) === '[0,1,0]', JSON.stringify(safeNormT([1e-6, 0, 0])));
check('SafeNorm numeric: length just above 1e-6 normalizes',
  maxDiff(safeNormT([1.1e-6, 0, 0]), [1, 0, 0]) <= 1e-6, JSON.stringify(safeNormT([1.1e-6, 0, 0])));
check('SafeNorm numeric: length just below 1e-6 falls back to +Y',
  JSON.stringify(safeNormT([0.9e-6, 0, 0])) === '[0,1,0]', JSON.stringify(safeNormT([0.9e-6, 0, 0])));
check('SafeNorm numeric: a legitimate small vector (length 5e-7) also falls back to +Y',
  JSON.stringify(safeNormT([3e-7, 4e-7, 0])) === '[0,1,0]', JSON.stringify(safeNormT([3e-7, 4e-7, 0])));

// ── (4) struct fields + f0 shape ───────────────────────────
for (const [name, wgsl] of [['compute', M.PBR_RENDER_COMPUTE_WGSL], ['photon', M.PBR_RENDER_PHOTON_WGSL]]) {
  check(`${name} WGSL: struct KaloPtU carries the 4 PBR-1 fields`,
    wgsl.includes('specularLevel: f32, clearcoat: f32, clearcoatRoughness: f32, subsurface: f32,'));
}
check('compute WGSL: dielectric f0 uses 0.08 * u.specularLevel at all 3 sites',
  (C.match(/mix\(vec3f\(0\.08 \* u\.specularLevel\), alb, metal\);/g) ?? []).length === 3
  && !C.includes('mix(vec3f(0.04), alb, metal);'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
