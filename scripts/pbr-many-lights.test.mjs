/**
 * Phase B unit E (many lights): dedicated checks.
 * 1) The authoring cap is 256 and an over-limit document is
 *    truncated with 'over-limit' reasons reported.
 * 2) packPbrLightsTextureData agrees with the uniform writer
 *    (count u[96], flag f[114], emissive registration u[145])
 *    and packs two texels per light in the sheet's layout.
 * 3) OFF keeps the 4-light cap in the uniform count.
 * 4) Source pins for the WGSL/GLSL light fetch path.
 */
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const bundle = async (entry) => {
  const out = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const mod = await bundle('lib/gpgpuPbrRender.ts');
const lightsMod = await bundle('lib/gpgpuPbrLights.ts');

let fails = 0;
const check = (name, cond) => {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
  if (!cond) fails++;
};

// --- registry / uniform size (source level) ---
const reg = JSON.parse(readFileSync('lib/keyRegistry/key_registry.json', 'utf8'));
check('registry has gpgpuPbrManyLights', reg.keys.some((k) => k.key === 'gpgpuPbrManyLights'));
check('registry keyCount 2020', reg.keyCount === 2074); // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
const renderSrc = readFileSync('lib/gpgpuPbrRender.ts', 'utf8');
check('uniform size still 640', /PBR_RENDER_UNIFORM_SIZE = 640/.test(renderSrc)); // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)

// --- authoring cap ---
check('PBR_CUSTOM_LIGHTS_MAX is 256', lightsMod.PBR_CUSTOM_LIGHTS_MAX === 256);
const mkDoc = (n) => JSON.stringify({
  v: 1,
  lights: Array.from({ length: n }, (_, i) => ({
    pos: [i * 0.5 - 20, 10 + (i % 5), -5 + (i % 7)],
    col: [1, 0.9, 0.8], intensity: 30 + i, radius: 0.6,
  })),
});
const parsed300 = lightsMod.parsePbrLightsDocument(mkDoc(300));
check('300-light document truncates to 256', parsed300.lights.length === 256);
check('over-limit reasons reported (44)', parsed300.problems.filter((p) => p.reason === 'over-limit').length === 44);
const parsed3 = lightsMod.parsePbrLightsDocument(mkDoc(3));
check('3-light document keeps 3', parsed3.lights.length === 3 && parsed3.problems.length === 0);

// --- scene -> uniform + texture agreement ---
const CAM = { camera: { pos: [0, 8.85, 26], target: [0, 6.85, 0], focal: 3.1152, focusDist: 26 } };
const uniOf = (scene) => mod.buildPbrRenderUniformData(scene, mod.resolvePbrRenderParams({}), 0, 64, 64);
const sceneOn = mod.pbrRenderSceneFromConfig({
  gpgpuPbrLights: mkDoc(5), gpgpuPbrManyLights: true,
}, CAM);
const uni = uniOf(sceneOn);
const uf = new Float32Array(uni); const uu = new Uint32Array(uni);
check('ON: uniform lightCount is 5', uu[96] === 5);
check('ON: manyLights flag f[114] is 1', uf[114] === 1);
const data = mod.packPbrLightsTextureData(sceneOn);
check('texture data is 512 texels x 4', data.length === 2048);
check('texel A of light 0 = pos + intensity',
  data[0] === -20 && data[1] === 10 && data[2] === -5 && data[3] === 30);
const parsed1 = lightsMod.parsePbrLightsDocument(mkDoc(1)).lights[0];
check('texel B of light 0 = col + radius',
  Math.abs(data[4] - parsed1.col[0]) < 1e-6 && Math.abs(data[5] - parsed1.col[1]) < 1e-6 && Math.abs(data[6] - parsed1.col[2]) < 1e-6 && Math.abs(data[7] - 0.6) < 1e-6);
check('texel A of light 4 offset by 32 floats', data[32] === -18 && data[35] === 34);

const sceneOff = mod.pbrRenderSceneFromConfig({
  gpgpuPbrLights: mkDoc(5), gpgpuPbrManyLights: false,
}, CAM);
const uniOff = uniOf(sceneOff);
const ufOff = new Float32Array(uniOff); const uuOff = new Uint32Array(uniOff);
check('OFF: uniform lightCount capped at 4', uuOff[96] === 4);
check('OFF: manyLights flag f[114] is 0', ufOff[114] === 0);

// Emissive registration agreement (unit D rule under E):
// on the uniform path the registration stands as unit D
// landed it.
const sceneEm = mod.pbrRenderSceneFromConfig({
  gpgpuPbrLights: mkDoc(3), gpgpuPbrManyLights: false,
  gpgpuPbrEmissive: true, gpgpuPbrEmissiveColor: '#ffffff', gpgpuPbrEmissiveIntensity: 2,
}, CAM);
const uniEm = uniOf(sceneEm);
const uuEm = new Uint32Array(uniEm);
const dataEm = mod.packPbrLightsTextureData(sceneEm);
check('emissive: uniform count 4 (3 + registered)', uuEm[96] === 4);
check('emissive: registered flag u[145] is 1', uuEm[145] === 1);
check('emissive: texture slot 3 carries intensity 2', dataEm[3 * 8 + 3] === 2);

// The same rule on the many-lights path (unit D's landed
// form): while manyLights stands there is no registration,
// in the uniform writer and in the texture packing alike.
const sceneEmOn = mod.pbrRenderSceneFromConfig({
  gpgpuPbrLights: mkDoc(3), gpgpuPbrManyLights: true,
  gpgpuPbrEmissive: true, gpgpuPbrEmissiveColor: '#ffffff', gpgpuPbrEmissiveIntensity: 2,
}, CAM);
const uniEmOn = uniOf(sceneEmOn);
const uuEmOn = new Uint32Array(uniEmOn);
const dataEmOn = mod.packPbrLightsTextureData(sceneEmOn);
check('emissive ON-path: no registration, count stays 3', uuEmOn[96] === 3);
check('emissive ON-path: registered flag u[145] is 0', uuEmOn[145] === 0);
check('emissive ON-path: texture slot 3 stays empty', dataEmOn[3 * 8 + 3] === 0);

// --- source pins: WGSL ---
check('WGSL binding 24 lightsTex', /@binding\(24\) var lightsTex: texture_2d<f32>/.test(renderSrc));
check('WGSL kaloPtLightAt defined', /fn kaloPtLightAt\(li: i32\) -> KaloPtLight/.test(renderSrc));
check('WGSL loops fetch via helper (4)', (renderSrc.match(/kaloPtLightAt\(li\)/g) ?? []).length === 4);
check('WGSL loop bounds widened (4)', (renderSrc.match(/li < 256/g) ?? []).length === 4);
check('WGSL struct carries manyLights (2)', (renderSrc.match(/manyLights: f32/g) ?? []).length === 2);
check('PBR_MANY_LIGHTS_MAX is 256', mod.PBR_MANY_LIGHTS_MAX === 256);

// --- source pins: GLSL ---
const glSrc = readFileSync('lib/gpgpuPbrRenderGl.ts', 'utf8');
check('GLSL uLightsTex sampler', /uniform sampler2D uLightsTex;/.test(glSrc));
check('GLSL kaloPtLightAt defined', /KaloPtLight kaloPtLightAt\(int li\)/.test(glSrc));
check('GLSL loops fetch via helper (3)', (glSrc.match(/kaloPtLightAt\(li\)/g) ?? []).length === 3);
check('GL sampler bound to unit 7', /setSampler\(traceProg, 'uLightsTex', 7\)/.test(glSrc));
check('GL struct carries manyLights', /float sssRadius; float manyLights;/.test(glSrc));

console.log(fails === 0 ? 'ALL PASS' : 'FAILURES: ' + fails);
process.exit(fails === 0 ? 0 : 1);
