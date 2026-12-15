// FIX-PBR-SPECULARLEVEL-GL-FIXED (#278) dedicated test
// (2026-12-14): the GL path tracer's dielectric f0 was the last
// fixed-0.04 site of the specularLevel family:
//   vec3 f0 = mix(vec3(0.04), alb, metal);
// in the GLSL twin of kaloPtTrace (lib/gpgpuPbrRenderGl.ts).
// The material path (lib/gpgpuPbrMaterial.ts) and
// FIX-R2-PBR-PRESENTGUARD (#196, finding 3) derive f0 from the
// scene material's specularLevel:
//   F0 = mix(0.08 * specularLevel, baseColor, metallic)
// with specularLevel 0.5 reproducing the prototype's 0.04.
// This unit appends the PBR-1 material block (specularLevel /
// clearcoat / clearcoatRoughness / subsurface) at the tail of
// the shared KaloPtU uniform block (bytes 624..639; the block
// size goes 624 -> 640), wires the host transfer in
// buildPbrRenderUniformData (specularLevel falls back to the
// material default 0.5 at transfer time), and switches the
// GLSL f0 to the same derivation. The WGSL f0 sites are #196's
// scope and stay untouched here; the Schlick fsch form
// (0.04 + 0.96 * ...) is a different constant and also stays.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix278-bundle-${process.pid}.mjs`);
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
        PBR_RENDER_COMPUTE_WGSL, PBR_RENDER_PHOTON_WGSL,
        buildPbrRenderUniformData,
      } from './lib/gpgpuPbrRender.ts';
      export {
        PBR_RENDER_GL_TRACE_GLSL, PBR_RENDER_GL_PHOTON_VERTEX_GLSL,
      } from './lib/gpgpuPbrRenderGl.ts';
      export { PBR_MATERIAL_WGSL } from './lib/gpgpuPbrMaterial.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const glSrc = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRenderGl.ts'), 'utf8');
const matSrc = readFileSync(join(ROOT, 'lib', 'gpgpuPbrMaterial.ts'), 'utf8');

// ── (1) uniform block growth ────────────────────────────────
check('uniform size is 640 bytes (PBR-1 material block appended)',
  M.PBR_RENDER_UNIFORM_SIZE === 640, String(M.PBR_RENDER_UNIFORM_SIZE));
check('photonTotal offset unchanged at 444',
  M.PBR_RENDER_PHOTON_TOTAL_OFFSET === 444, String(M.PBR_RENDER_PHOTON_TOTAL_OFFSET));

// ── (2) struct tails carry the block, in order ──────────────
const WGSL_TAIL = 'specularLevel: f32, clearcoat: f32, clearcoatRoughness: f32, subsurface: f32';
for (const [label, src] of [['compute', M.PBR_RENDER_COMPUTE_WGSL], ['photon', M.PBR_RENDER_PHOTON_WGSL]]) {
  check(`WGSL ${label} struct: PBR-1 block declared`,
    src.includes(WGSL_TAIL));
  check(`WGSL ${label} struct: block appends after the G block (tail)`,
    src.indexOf(WGSL_TAIL) > src.indexOf('fogBoxMin: vec3f, fogBoxSpan: f32,')
    && src.indexOf(WGSL_TAIL) > 0);
}
const GLSL_TAIL = 'float specularLevel; float clearcoat; float clearcoatRoughness; float subsurface;';
check('GLSL block: PBR-1 block declared in the trace shader',
  M.PBR_RENDER_GL_TRACE_GLSL.includes(GLSL_TAIL));
check('GLSL block: PBR-1 block declared in the photon shader (shared block)',
  M.PBR_RENDER_GL_PHOTON_VERTEX_GLSL.includes(GLSL_TAIL));
{
  const t = M.PBR_RENDER_GL_TRACE_GLSL;
  check('GLSL block: tail order keeps specularLevel at byte 624 (fogBoxSpan < specularLevel)',
    t.indexOf('float fogBoxSpan;') >= 0
    && t.indexOf('float specularLevel;') > t.indexOf('float fogBoxSpan;'));
}

// ── (3) the GL f0 derivation ────────────────────────────────
check('GLSL trace: f0 derives from u.specularLevel',
  M.PBR_RENDER_GL_TRACE_GLSL.includes('vec3 f0 = mix(vec3(0.08 * u.specularLevel), alb, metal);'));
check('GLSL trace: no fixed-0.04 f0 remains',
  !M.PBR_RENDER_GL_TRACE_GLSL.includes('vec3(0.04)')
  && !M.PBR_RENDER_GL_PHOTON_VERTEX_GLSL.includes('vec3(0.04)'));
check('GLSL: the Schlick fsch constant is untouched (different constant, out of scope)',
  (glSrc.match(/float fsch = 0\.04 \+ 0\.96 \* pow\(1\.0 - max\(dot\(n, v\), 0\.0\), 5\.0\);/g) ?? []).length === 1);
check('scope: the WGSL f0 sites carry the #196 landed form (0.08 * u.specularLevel at all 3 sites; was the fixed form until #196 landed)',
  (M.PBR_RENDER_COMPUTE_WGSL.match(/mix\(vec3f\(0\.08 \* u\.specularLevel\), alb, metal\)/g) ?? []).length === 3
  && !M.PBR_RENDER_COMPUTE_WGSL.includes('mix(vec3f(0.04), alb, metal)'));

// ── (4) derivation agreement with the material path ─────────
check('material WGSL derives f0 as 0.08 * p.specularLevel',
  M.PBR_MATERIAL_WGSL.includes('0.08 * p.specularLevel'));
check('material TS twin derives f0 as 0.08 * params.specularLevel',
  matSrc.includes('0.08 * params.specularLevel'));

// ── (5) host transfer ───────────────────────────────────────
const baseMaterial = {
  baseColor: [0.7, 0.7, 0.72], metallic: 0.1, roughness: 0.35, envIntensity: 1,
  specularLevel: 0.8, clearcoat: 0.6, clearcoatRoughness: 0.2, subsurface: 0.45,
  sheen: 0, sheenRoughness: 0, anisotropy: 0, anisotropyRotation: 0,
  iridescence: 0, iridescenceIor: 1.3, iridescenceThickness: 400,
};
const mkScene = (material) => ({
  material, transmission: 0, ior: 1.5,
  light: { pos: [10, 18, 6], intensity: 900, radius: 2 },
  envRot: 0,
  camera: { pos: [0, 8, 26], target: [0, 6, 0], focal: 3.1152, focusDist: 26 },
  mesh: { center: [0, 6.35, 0], radius: 6.2 },
  particles: null, aov: 0, rot: 0, rotCenter: [0, 6.35, 0],
});
const params = { full: true, quality: 3, samples: 256, bounces: 4, aperture: 0 };
const f32arr = (material) => new Float32Array(
  M.buildPbrRenderUniformData(mkScene(material), params, 7, 64, 32));

{
  const buf = M.buildPbrRenderUniformData(mkScene(baseMaterial), params, 7, 64, 32);
  check('builder: buffer is 640 bytes', buf.byteLength === 640, String(buf.byteLength));
  const f = new Float32Array(buf);
  check('transfer: f[156..159] carry specularLevel / clearcoat / clearcoatRoughness / subsurface',
    f[156] === Math.fround(0.8) && f[157] === Math.fround(0.6)
    && f[158] === Math.fround(0.2) && f[159] === Math.fround(0.45),
    `${f[156]} ${f[157]} ${f[158]} ${f[159]}`);
}
{
  const noSpec = { ...baseMaterial };
  delete noSpec.specularLevel;
  const f = f32arr(noSpec);
  check('specularLevel missing: transfer falls back to the material default 0.5 (no NaN)',
    f[156] === 0.5 && Number.isFinite(f[156]), String(f[156]));
  check('specularLevel 0.5: f0 = 0.08 * 0.5 is bit-identical to the legacy fixed 0.04 in f32',
    Math.fround(Math.fround(0.08) * f[156]) === Math.fround(0.04),
    `${Math.fround(Math.fround(0.08) * f[156])} vs ${Math.fround(0.04)}`);
}
{
  const half = f32arr({ ...baseMaterial, specularLevel: 0.5 });
  check('specularLevel 0.5 (explicit): same legacy f0 bit value',
    Math.fround(Math.fround(0.08) * half[156]) === Math.fround(0.04));
  const hi = f32arr({ ...baseMaterial, specularLevel: 0.8 });
  check('specularLevel 0.8: f0 scalar follows the derivation (0.064, not the fixed 0.04)',
    Math.fround(Math.fround(0.08) * hi[156]) === Math.fround(0.064)
    && Math.fround(Math.fround(0.08) * hi[156]) !== Math.fround(0.04),
    String(Math.fround(Math.fround(0.08) * hi[156])));
  const zero = f32arr({ ...baseMaterial, specularLevel: 0 });
  check('specularLevel 0: f0 scalar is 0',
    Math.fround(Math.fround(0.08) * zero[156]) === 0);
  const one = f32arr({ ...baseMaterial, specularLevel: 1 });
  check('specularLevel 1: f0 scalar is 0.08',
    Math.fround(Math.fround(0.08) * one[156]) === Math.fround(0.08));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
