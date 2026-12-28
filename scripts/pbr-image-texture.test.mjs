// Phase B unit B dedicated test (2026-12-11): the image
// texture (albedo modulation) wiring of the PT renderer.
// Pins (1) the resolve mapping and clamps of the two new keys,
// (2) the extensions-off defaults, (3) the uniform slots
// (scale f[131] ex padBvh2, flag f[139] ex padL3),
// (4) the WGSL form (bindings 18/19, the image factor, the
// multiply at the B7 point, the struct renames),
// (5) the registry entries, (6) the GL stubs (the recorded
// limitation: the fallback carries no image texture here).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-image-texture-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolvePbrRenderExtensions, buildPbrRenderUniformData, pbrRenderSceneFromConfig, PBR_RENDER_EXTENSIONS_OFF } from './lib/gpgpuPbrRender.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
      export { KEY_REGISTRY, KEY_REGISTRY_KEY_COUNT, getKeyEntry } from './lib/keyRegistry/index.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// (1) resolve mapping (the extensions resolver feeds the
// scene, and the uniform writer reads the scene's extensions).
const off = M.resolvePbrRenderExtensions({});
check('default resolve: imageTexture off', off.imageTexture === false);
check('default resolve: imageTexScale 1', off.imageTexScale === 1);
const onCfg = { gpgpuPbrImageTexture: true, gpgpuPbrImageTextureScale: 4 };
const on = M.resolvePbrRenderExtensions(onCfg);
check('resolve maps the switch on', on.imageTexture === true);
check('resolve maps the scale', on.imageTexScale === 4);
check('scale clamps high to 20', M.resolvePbrRenderExtensions({ gpgpuPbrImageTextureScale: 100 }).imageTexScale === 20);
check('scale clamps low to 0.05', M.resolvePbrRenderExtensions({ gpgpuPbrImageTextureScale: 0 }).imageTexScale === 0.05);
const appDef = M.resolvePbrRenderExtensions({ ...M.APP_STATE_DEFAULT_GPGPU });
check('app defaults resolve off / 1', appDef.imageTexture === false && appDef.imageTexScale === 1);

// (2) extensions-off defaults.
check('extensions-off: imageTexture false', M.PBR_RENDER_EXTENSIONS_OFF.imageTexture === false);
check('extensions-off: imageTexScale 1', M.PBR_RENDER_EXTENSIONS_OFF.imageTexScale === 1);

// (3) uniform slots (the writer reads the scene's extensions;
// buildPbrRenderUniformData's params argument is the tier
// params, for which the extensions-off-shaped minimal object
// suffices here because only the extension slots are read).
const CAMERA = { pos: [0, 8.85, 26], target: [0, 6.85, 0], focal: 3.1152, focusDist: 26 };
const TIER = { full: true, quality: 1, samples: 32, bounces: 4, aperture: 0 };
const sceneOff = M.pbrRenderSceneFromConfig({}, { camera: CAMERA });
const fOff = new Float32Array(M.buildPbrRenderUniformData(sceneOff, TIER, 0, 64, 64));
check('uniform flag f[139] is 0 while off', fOff[139] === 0, `got ${fOff[139]}`);
check('uniform scale f[131] stays 0 while off (BVH spare contract)', fOff[131] === 0, `got ${fOff[131]}`);
const sceneOn = M.pbrRenderSceneFromConfig(onCfg, { camera: CAMERA });
const fOn = new Float32Array(M.buildPbrRenderUniformData(sceneOn, TIER, 0, 64, 64));
check('uniform flag f[139] is 1 while on', fOn[139] === 1, `got ${fOn[139]}`);
check('uniform scale f[131] carries 4', fOn[131] === 4, `got ${fOn[131]}`);

// (4) WGSL / TS source form.
const src = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRender.ts'), 'utf8');
check('WGSL declares binding 18 (albedo texture)', src.includes('@group(0) @binding(18) var albedoTex: texture_2d<f32>;'));
check('WGSL declares binding 19 (sampler)', src.includes('@group(0) @binding(19) var albedoSampler: sampler;'));
check('WGSL has the image factor', src.includes('fn kaloPtImageFactor(p: vec3f, n: vec3f, isGround: bool) -> vec3f'));
check('image factor samples explicit LOD 0', src.includes('textureSampleLevel(albedoTex, albedoSampler, fract(uv), 0.0)'));
check('multiply stands at the B7 point', src.includes('let albT = alb * kaloPtTexFactor(texP) * kaloPtImageFactor(hitP, n, isGround);'));
check('ground branch carries the factor beside gtex', src.includes('let gimg = kaloPtImageFactor(hitP, n, true);')
  && src.includes('var gdir = thr * vec3f(0.055) * gtex * gimg * (glight + vec3f(0.30));')
  && src.includes('thr *= vec3f(0.40) * gtex * gimg;'));
check('struct renames stand (2 copies each)',
  (src.match(/texImageScale: f32/g) || []).length === 2 && (src.match(/texImage: f32/g) || []).length === 2);
check('renderer installs the white stand-in', src.includes('installWhiteAlbedo'));
check('bind group carries entries 18/19', src.includes('{ binding: 18, resource: albedoView }') && src.includes('{ binding: 19, resource: albedoSampler as PbrGpuTextureView }'));

// (5) registry entries.
check('registry holds 2005 keys', M.KEY_REGISTRY_KEY_COUNT === 2074 && M.KEY_REGISTRY.length === 2074); // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
const kb = M.getKeyEntry('gpgpuPbrImageTexture');
check('bool key registered (boolean, default false)', !!kb && kb.type === 'boolean' && kb.default === false);
const ks = M.getKeyEntry('gpgpuPbrImageTextureScale');
check('scale key registered (number, default 1)', !!ks && ks.type === 'number' && ks.default === 1);
check('scale key range is 0.05..20 step 0.05', !!ks && ks.range && ks.range.min === 0.05 && ks.range.max === 20 && ks.range.step === 0.05);

// (6) GL stubs.
const gl = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRenderGl.ts'), 'utf8');
check('GL carries the interface stubs', gl.includes('setAlbedoImage(_width, _height, _data) {}') && gl.includes('clearAlbedoImage() {}'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
