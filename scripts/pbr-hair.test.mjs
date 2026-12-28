// PBR-W2 bundle B dedicated checks: the hair material keys,
// the uniform hair block (floats 132..135), the Chiang WGSL,
// and the scene resolution. Bundle style follows
// scripts/pbr-bvh.test.mjs.
import { build } from 'esbuild';
import { writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ' — ' + detail}`);
  if (!ok) failures++;
};

const bundlePath = join(ROOT, 'scripts', '.pbr-hair-bundle.mjs');
await build({
  stdin: {
    contents: `
      export { PBR_RENDER_UNIFORM_SIZE, PBR_RENDER_BVH_FLAGS_OFFSET,
        PBR_HAIR_DEFAULTS, resolvePbrHairParams, buildPbrRenderUniformData,
        pbrRenderSceneFromConfig, resolvePbrRenderParams } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrRender.ts'))};
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: bundlePath, logLevel: 'silent',
});
const M = await import(bundlePath);
try { unlinkSync(bundlePath); } catch { /* best effort */ }

check('uniform size is 640', M.PBR_RENDER_UNIFORM_SIZE === 640, String(M.PBR_RENDER_UNIFORM_SIZE)); // re-pinned by MASK-EVAL-1: 544 -> 560 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by PBR-FOGGRID-G: 592 -> 624 (fog grid block appended) // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
check('BVH flags offset stays 512', M.PBR_RENDER_BVH_FLAGS_OFFSET === 512);

const d = M.resolvePbrHairParams({});
check('hair defaults resolve (sheet values)',
  d.roughness === 0.3 && d.melanin === 0.6 && d.pheomelanin === 0.0 &&
  Math.abs(d.tilt - (-2 * Math.PI / 180)) < 1e-12, JSON.stringify(d));
const c = M.resolvePbrHairParams({ gpgpuHairRoughness: 0.5, gpgpuHairMelanin: 1.0, gpgpuHairPheomelanin: 0.25, gpgpuHairTilt: 4 });
check('hair config resolves (tilt degrees -> radians)',
  c.roughness === 0.5 && c.melanin === 1.0 && c.pheomelanin === 0.25 &&
  Math.abs(c.tilt - 4 * Math.PI / 180) < 1e-12, JSON.stringify(c));

const cam = { pos: [0, 8.85, 26], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 };
const scene = M.pbrRenderSceneFromConfig({ gpgpuHairMelanin: 0.9 }, { camera: cam });
check('scene carries the resolved hair material',
  scene.hair && scene.hair.melanin === 0.9 && scene.hair.roughness === 0.3);
const buf = M.buildPbrRenderUniformData(scene, M.resolvePbrRenderParams({}));
const f = new Float32Array(buf);
check('uniform hair block at floats 132..135',
  Math.abs(f[132] - 0.3) < 1e-6 && Math.abs(f[133] - 0.9) < 1e-6 &&
  Math.abs(f[134] - 0.0) < 1e-9 && Math.abs(f[135] - (-2 * Math.PI / 180)) < 1e-6,
  `${f[132]},${f[133]},${f[134]},${f[135]}`);
check('writer leaves the BVH flag words zero (renderer patches them)',
  f[128] === 0 && f[129] === 0 && f[130] === 0 && f[131] === 0);

const src = readFileSync(join(ROOT, 'lib/gpgpuPbrRender.ts'), 'utf8');
check('WGSL carries the Chiang evaluation',
  src.includes('fn kaloHairEval(') && src.includes('fn kaloHairPath2D(') &&
  src.includes('fn kaloHairDirect(') && src.includes('fn kaloHairSigmaA('));
check('struct tail order: BVH block before the hair block',
  src.indexOf('bvhMode: u32') < src.indexOf('hairRough: f32'));
check('trace shades curve hits with the hair BSDF',
  src.includes('if (hitCurve)') && src.includes('kaloHairDirect(hitP, hitTan, hitN, rd, specTintV)'));

const reg = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
const byKey = new Map(reg.keys.map((e) => [e.key, e]));
check('registry holds the 4 hair keys with the sheet defaults',
  byKey.get('gpgpuHairRoughness')?.default === 0.3 &&
  byKey.get('gpgpuHairMelanin')?.default === 0.6 &&
  byKey.get('gpgpuHairPheomelanin')?.default === 0 &&
  byKey.get('gpgpuHairTilt')?.default === -2 &&
  reg.keyCount === 2074, `keyCount=${reg.keyCount}`); // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-NEXT1-STAGE1 (landing integration, 2026-12-09): 1,982 -> 1,984 keys; re-pinned by GS14-10M-RA (landing integration, 2026-12-09): 1,984 -> 1,985 keys; re-pinned by BATCH3-U1-BLENDER-DYNAMIC-PAINT (landing integration, 2026-12-10): 1,985 -> 1,993 keys; re-pinned by BATCH3-U6-NEURAL-MATERIAL (landing integration, 2026-12-10): 1,993 -> 1,995 keys; re-pinned by E04-S1B (landing integration, 2026-12-11): 1,995 -> 1,998 keys; re-pinned by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): 1,998 -> 1,999 keys; re-pinned by PBR-EXPORT4 (landing integration, 2026-12-11): 1,999 -> 2,000 keys; re-pinned by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): 2,000 -> 2,001 keys; re-pinned by CAND43-SPEC-CORE (landing integration, 2026-12-13): 2,001 -> 2,002 keys // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
