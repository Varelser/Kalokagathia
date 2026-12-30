// Phase B unit K (per-instance BVH materials): the key is
// registered (bool, default off), the uniform size is
// unchanged with the flag at f[150], the TLAS packs the
// instance material index into the free .z slot of the
// second instance texel (-1 when omitted), the WGSL reads
// records from binding 25 only while the flag stands, and
// the hit record carries the winning instance's index.
// The GPU-side render agreement is verified separately on
// the mini harness (see the unit manifest).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-bvh-materials-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { buildBlasFromTriangles, buildTlas, icosphereTris } from './lib/gpgpuPbrBvh.ts';
      export {
        PBR_RENDER_UNIFORM_SIZE, PBR_RENDER_COMPUTE_WGSL,
        resolvePbrRenderExtensions, buildPbrRenderUniformData, pbrRenderSceneFromConfig,
      } from './lib/gpgpuPbrRender.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE,
});
const M = await import(pathToFileURL(BUNDLE).href);
const reg = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
const wgsl = M.PBR_RENDER_COMPUTE_WGSL;
const glSrc = readFileSync(join(ROOT, 'lib/gpgpuPbrRenderGl.ts'), 'utf8');

// ---------- (1) key registration
const entry = reg.keys.find(k => k.key === 'gpgpuPbrBvhMaterials');
check('registry contains gpgpuPbrBvhMaterials', !!entry);
check('registry key type is boolean', entry && entry.type === 'boolean', entry && entry.type);
check('registry keyCount is 2020', reg.keyCount === 2102, String(reg.keyCount)); // re-pinned by U7-7 B stage 2 (surface paint, 2026-12-26): 2,074 -> 2,094 keys // re-pinned by U7-7 P-3 (state / group split, 2026-12-26): 2,094 -> 2,095 keys // re-pinned by U7-7 M stage 2 (2026-12-26): 2,095 -> 2,098 keys, fingerprint b58d78f0… -> e668c0df… // re-pinned by #555 X-26 (2026-12-28): 2,098 -> 2,099 keys, fingerprint e668c0df… -> 06a033d8… // re-pinned by #532 U7-4 V9 uprez (landing, 2026-12-29): 2,099 -> 2,102 keys, fingerprint 06a033d8… -> 5a7b06ad…
check('default config has the key off', M.APP_STATE_DEFAULT_GPGPU.gpgpuPbrBvhMaterials === false);

// ---------- (2) uniform: size unchanged, flag at f[150]
check('uniform size stays 640', M.PBR_RENDER_UNIFORM_SIZE === 640, String(M.PBR_RENDER_UNIFORM_SIZE)); // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
const cfg = { ...M.APP_STATE_DEFAULT_GPGPU, gpgpuPbrRenderBvh: true };
const CAM = { camera: { pos: [0, 8.85, 26], target: [0, 6.85, 0], focal: 3.1152, focusDist: 26 } };
const scene = M.pbrRenderSceneFromConfig(cfg, CAM);
const fOff = new Float32Array(M.buildPbrRenderUniformData(scene, { full: false, quality: 2, samples: 64, bounces: 9, aperture: 0 }, 0, 160, 100));
check('flag f[150] is 0 by default', fOff[150] === 0, String(fOff[150]));
const cfgOn = { ...cfg, gpgpuPbrBvhMaterials: true };
const sceneOn = M.pbrRenderSceneFromConfig(cfgOn, CAM);
check('extension resolves on', M.resolvePbrRenderExtensions(cfgOn).bvhMaterials === true);
check('extension resolves off by default', M.resolvePbrRenderExtensions(cfg).bvhMaterials === false);
const fOn = new Float32Array(M.buildPbrRenderUniformData(sceneOn, { full: false, quality: 2, samples: 64, bounces: 9, aperture: 0 }, 0, 160, 100));
check('flag f[150] is 1 when on', fOn[150] === 1, String(fOn[150]));
let sameElsewhere = true;
for (let i = 0; i < 156; i++) { if (i !== 150 && fOff[i] !== fOn[i]) sameElsewhere = false; }
check('only f[150] differs between off and on', sameElsewhere);

// ---------- (3) TLAS packing of the material index
const tris = M.icosphereTris(2, 1, [0, 0, 0]);
const blas = M.buildBlasFromTriangles(tris);
const matZ = (inst) => M.buildTlas([inst], blas.rootMin, blas.rootMax).instData[6];
check('instance with mat=3 packs 3', matZ({ pos: [0, 0, 0], rotY: 0, scale: 1, mat: 3 }) === 3);
check('instance without mat packs -1', matZ({ pos: [0, 0, 0], rotY: 0, scale: 1 }) === -1);
check('instance with mat=0 packs 0', matZ({ pos: [0, 0, 0], rotY: 0, scale: 1, mat: 0 }) === 0);

// ---------- (4) WGSL wiring
check('WGSL declares binding 25', wgsl.includes('@binding(25) var bvhMats: texture_2d<f32>;'));
check('WGSL has the record reader', wgsl.includes('fn kaloPtBvhMat(mi: u32, k: u32) -> vec4f'));
check('hit record carries mat', wgsl.includes('curve: bool, mat: i32 };'));
check('TLAS winner records the material index', wgsl.includes('best.mat = i32(floor(iB.z + 0.5));'));
check('bounce reads the record only when the flag stands',
  wgsl.includes('if (u.bvhMaterials > 0.5 && hitBvh && hitMat >= 0)'));
check('uniform struct names the flag', wgsl.includes('fogGrid: f32, causticParticleCount: f32, bvhMaterials: f32, causticParticles: f32,')); // re-pinned by PBR-CAUSTICS-I (#231): G-block tail fields renamed
check('GL struct mirrors the flag name', glSrc.includes('float fogGrid; float causticParticleCount; float bvhMaterials; float causticParticles;')); // re-pinned by PBR-CAUSTICS-I (#231): G-block tail fields renamed

unlinkSync(BUNDLE);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
