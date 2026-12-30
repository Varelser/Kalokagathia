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
check('registry holds 2005 keys', M.KEY_REGISTRY_KEY_COUNT === 2102 && M.KEY_REGISTRY.length === 2102); // re-pinned by U7-7 B stage 2 (surface paint, 2026-12-26): 2,074 -> 2,094 keys // re-pinned by U7-7 P-3 (state / group split, 2026-12-26): 2,094 -> 2,095 keys // re-pinned by U7-7 M stage 2 (2026-12-26): 2,095 -> 2,098 keys, fingerprint b58d78f0… -> e668c0df… // re-pinned by #555 X-26 (2026-12-28): 2,098 -> 2,099 keys, fingerprint e668c0df… -> 06a033d8… // re-pinned by #532 U7-4 V9 uprez (landing, 2026-12-29): 2,099 -> 2,102 keys, fingerprint 06a033d8… -> 5a7b06ad…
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
