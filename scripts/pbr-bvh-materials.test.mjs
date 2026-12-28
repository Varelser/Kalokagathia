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
check('registry keyCount is 2020', reg.keyCount === 2074, String(reg.keyCount)); // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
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
