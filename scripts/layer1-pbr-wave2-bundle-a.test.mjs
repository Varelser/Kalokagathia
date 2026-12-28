// PBR-W2 bundle A dedicated test (2026-12-07): the sheen /
// anisotropy / iridescence lobes of the Phase B wave-2 bundle
// (prototype units (15)(16)(17)) ported into the product.
// Pins (1) the resolve defaults / clamps of the seven new
// material keys, (2) the TS twin numerics — Daniso at strength
// 0 is the isotropic GGX, the film Fresnel disperses with
// thickness, the sheen terms are non-negative and peak toward
// grazing, (3) the strength-0 invariance of shadePbrMaterial
// (the pre-W2 model) and the lobes' activity above 0, (4) the
// PT uniform block at 512 bytes with the W2 fields at floats
// 120..126 (photon offset unchanged), (5) the lobe vocabulary
// in every shader implementation (raster GLSL / WGSL, PT WGSL
// trace + photon structs, PT GLSL), and (6) the wiring points
// (defaults / catalog / panel / registry).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbrw2a-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

await build({
  stdin: {
    contents: `
      export {
        PBR_MATERIAL_DEFAULTS, PBR_MATERIAL_GLSL, PBR_MATERIAL_WGSL,
        resolvePbrMaterial, shadePbrMaterial,
        pbrDGGX, pbrDAniso, pbrSheenCharlieD, pbrSheenVisibility, pbrFilmFresnel,
      } from './lib/gpgpuPbrMaterial.ts';
      export {
        PBR_RENDER_UNIFORM_SIZE, PBR_RENDER_PHOTON_TOTAL_OFFSET,
        PBR_RENDER_COMPUTE_WGSL, PBR_RENDER_PHOTON_WGSL,
        resolvePbrRenderParams, pbrRenderSceneFromConfig, buildPbrRenderUniformData,
      } from './lib/gpgpuPbrRender.ts';
      export { PBR_RENDER_GL_TRACE_GLSL, PBR_RENDER_GL_PHOTON_VERTEX_GLSL } from './lib/gpgpuPbrRenderGl.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ── (1) Resolve defaults / clamps ────────────────────────────
const d = M.resolvePbrMaterial({});
check('defaults: sheen 0', d.sheen === 0);
check('defaults: sheenRoughness 0.5', d.sheenRoughness === 0.5);
check('defaults: anisotropy 0', d.anisotropy === 0);
check('defaults: anisotropyRotation 0', d.anisotropyRotation === 0);
check('defaults: iridescence 0', d.iridescence === 0);
check('defaults: iridescenceIor 1.3 (KHR)', d.iridescenceIor === 1.3);
check('defaults: iridescenceThickness 400 (KHR)', d.iridescenceThickness === 400);
check('PBR_MATERIAL_DEFAULTS carries the same seven', M.PBR_MATERIAL_DEFAULTS.sheen === 0
  && M.PBR_MATERIAL_DEFAULTS.sheenRoughness === 0.5 && M.PBR_MATERIAL_DEFAULTS.anisotropy === 0
  && M.PBR_MATERIAL_DEFAULTS.iridescence === 0 && M.PBR_MATERIAL_DEFAULTS.iridescenceIor === 1.3
  && M.PBR_MATERIAL_DEFAULTS.iridescenceThickness === 400);
const clamped = M.resolvePbrMaterial({
  gpgpuPbrSheen: 7, gpgpuPbrIridescenceIor: 0.2, gpgpuPbrIridescenceThickness: 5000,
  gpgpuPbrAnisotropyRotation: -1,
});
check('clamps: sheen to 1', clamped.sheen === 1);
check('clamps: iridescenceIor to [1, 3]', clamped.iridescenceIor === 1);
check('clamps: iridescenceThickness to [0, 1000]', clamped.iridescenceThickness === 1000);
check('clamps: anisotropyRotation to [0, 1]', clamped.anisotropyRotation === 0);

// ── (2) TS twin numerics ─────────────────────────────────────
const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
let anisoIso = true;
for (const [N, H, rough] of [
  [[0, 1, 0], norm([0.3, 0.9, 0.2]), 0.35],
  [[0, 0, 1], norm([0.1, 0.4, 0.9]), 0.6],
  [norm([0.2, 0.9, 0.1]), norm([0.5, 0.6, 0.3]), 0.15],
  [[1, 0, 0], norm([0.8, 0.3, 0.3]), 0.9],
]) {
  const ndh = Math.max(N[0] * H[0] + N[1] * H[1] + N[2] * H[2], 0);
  if (!near(M.pbrDAniso(N, H, rough, 0, 0), M.pbrDGGX(ndh, rough), 1e-4)) anisoIso = false;
  if (!near(M.pbrDAniso(N, H, rough, 0, 0.37), M.pbrDGGX(ndh, rough), 1e-4)) anisoIso = false;
}
check('Daniso at anisotropy 0 equals isotropic GGX (any rotation)', anisoIso);
const N0 = [0, 1, 0];
const Hoff = norm([0.85, 0.45, 0.1]);
const dIso = M.pbrDAniso(N0, Hoff, 0.35, 0, 0);
const dAni = M.pbrDAniso(N0, Hoff, 0.35, 0.9, 0);
const dAniRot = M.pbrDAniso(N0, Hoff, 0.35, 0.9, 0.25);
check('Daniso at anisotropy 0.9 differs from isotropic off-axis', !near(dAni, dIso, 1e-3), `${dAni} vs ${dIso}`);
check('Daniso rotation turns the lobe', !near(dAniRot, dAni, 1e-3), `${dAniRot} vs ${dAni}`);

const film400 = M.pbrFilmFresnel(0.9, 1.3, 400, 1.5);
check('film Fresnel channels in [0, 1]', film400.every((x) => x >= 0 && x <= 1), film400.join(','));
check('film Fresnel disperses (channels not all equal)', Math.max(...film400) - Math.min(...film400) > 0.005, film400.join(','));
let filmMoves = false;
for (const t of [120, 260, 530, 880]) {
  const f = M.pbrFilmFresnel(0.75, 1.3, t, 1.5);
  if (Math.abs(f[0] - film400[0]) > 0.01 || Math.abs(f[2] - film400[2]) > 0.01) filmMoves = true;
}
check('film Fresnel moves with thickness', filmMoves);
const filmNormal = M.pbrFilmFresnel(1, 1.3, 400, 1.5);
check('film Fresnel finite at normal incidence', filmNormal.every((x) => Number.isFinite(x) && x > 0), filmNormal.join(','));

check('sheen visibility at 0.5/0.5 is 1/3', near(M.pbrSheenVisibility(0.5, 0.5), 1 / 3, 1e-9));
const sheenHead = M.pbrSheenCharlieD(1, 0.5);
const sheenGrazing = M.pbrSheenCharlieD(0.1, 0.5);
check('Charlie D non-negative', sheenHead >= 0 && sheenGrazing >= 0);
check('Charlie D grows toward grazing (retroreflective)', sheenGrazing > sheenHead, `${sheenGrazing} vs ${sheenHead}`);

// ── (3) shadePbrMaterial invariance / activity ───────────────
const light = { pos: [4, 6, 2], intensity: 2.5, radius: 30 };
const baseParams = M.resolvePbrMaterial({});
const shadeBase = M.shadePbrMaterial(baseParams, [0, 1, 0], [0, 0, 0], [0, 3, 6], light);
const shadeInert = M.shadePbrMaterial(
  { ...baseParams, iridescenceIor: 2.1, iridescenceThickness: 777, anisotropyRotation: 0.6, sheenRoughness: 0.05 },
  [0, 1, 0], [0, 0, 0], [0, 3, 6], light,
);
check('strength 0: film/aniso/sheen parameters are inert', shadeBase.every((x, i) => near(x, shadeInert[i], 1e-9)),
  `${shadeBase} vs ${shadeInert}`);
const shadeSheen = M.shadePbrMaterial({ ...baseParams, sheen: 1 }, [0, 1, 0], [0, 0, 0], [5.5, 0.6, 0], light);
const shadeNoSheen = M.shadePbrMaterial(baseParams, [0, 1, 0], [0, 0, 0], [5.5, 0.6, 0], light);
check('sheen 1 brightens the grazing view', shadeSheen.some((x, i) => x > shadeNoSheen[i] + 1e-4),
  `${shadeSheen} vs ${shadeNoSheen}`);
const shadeIrid = M.shadePbrMaterial({ ...baseParams, iridescence: 1 }, [0, 1, 0], [0, 0, 0], [0, 3, 6], light);
check('iridescence 1 changes the direct shading', shadeIrid.some((x, i) => !near(x, shadeBase[i], 1e-4)),
  `${shadeIrid} vs ${shadeBase}`);
const shadeAniso = M.shadePbrMaterial({ ...baseParams, anisotropy: 0.9 }, [0, 1, 0], [0, 0, 0], [0, 3, 6], light);
check('anisotropy 0.9 changes the direct shading', shadeAniso.some((x, i) => !near(x, shadeBase[i], 1e-4)),
  `${shadeAniso} vs ${shadeBase}`);

// ── (4) PT uniform block ─────────────────────────────────────
check('PBR_RENDER_UNIFORM_SIZE is 640', M.PBR_RENDER_UNIFORM_SIZE === 640); // 512 at bundle A; (24) appended the BVH flags block; re-pinned by MASK-EVAL-1: 544 -> 560 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by PBR-FOGGRID-G: 592 -> 624 (fog grid block appended) // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
check('photon total offset unchanged at 444', M.PBR_RENDER_PHOTON_TOTAL_OFFSET === 444);
const cfg = {
  gpgpuPbrSheen: 0.11, gpgpuPbrSheenRoughness: 0.22, gpgpuPbrAnisotropy: 0.33,
  gpgpuPbrAnisotropyRotation: 0.44, gpgpuPbrIridescence: 0.55, gpgpuPbrIridescenceIor: 1.66,
  gpgpuPbrIridescenceThickness: 777,
};
const scene = M.pbrRenderSceneFromConfig(cfg, {
  camera: { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 },
});
const buf = M.buildPbrRenderUniformData(scene, M.resolvePbrRenderParams(cfg), 0, 64, 64);
const f32 = new Float32Array(buf);
check('uniform buffer is 640 bytes', buf.byteLength === 640); // re-pinned by MASK-EVAL-1: 544 -> 560 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
check('W2 block at floats 120..126', near(f32[120], 0.11, 1e-6) && near(f32[121], 0.22, 1e-6)
  && near(f32[122], 0.33, 1e-6) && near(f32[123], 0.44, 1e-6) && near(f32[124], 0.55, 1e-6)
  && near(f32[125], 1.66, 1e-6) && near(f32[126], 777, 1e-6),
  [120, 121, 122, 123, 124, 125, 126].map((i) => f32[i]).join(','));
check('W2 padding float 127 is 0', f32[127] === 0);

// ── (5) Shader vocabulary ────────────────────────────────────
for (const [name, src, needles] of [
  ['raster GLSL', M.PBR_MATERIAL_GLSL, ['uPbrSheen', 'uPbrAnisotropy', 'uPbrIridescence', 'uPbrIridescenceThickness', 'kaloPbrDAniso', 'kaloPbrFilmFresnel', 'kaloPbrSheenCharlieD']],
  ['raster WGSL', M.PBR_MATERIAL_WGSL, ['sheenRoughness', 'anisotropyRotation', 'iridescenceThickness', 'kaloPbrDAniso', 'kaloPbrFilmFresnel', 'kaloPbrSheenCharlieD']],
  ['PT WGSL trace', M.PBR_RENDER_COMPUTE_WGSL, ['iridescenceIor', 'iridescenceThickness', 'kaloPtDaniso', 'kaloPtFilmFresnel', 'kaloPtSheenDV', 'u.sheen']],
  ['PT WGSL photon struct', M.PBR_RENDER_PHOTON_WGSL, ['iridescenceIor', 'iridescenceThickness', 'restirTemporal']], // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): uniform field padW2A renamed restirTemporal
  ['PT GLSL trace', M.PBR_RENDER_GL_TRACE_GLSL, ['iridescenceIor', 'iridescenceThickness', 'kaloPtDaniso', 'kaloPtFilmFresnel', 'kaloPtSheenDV', 'u.sheen']],
  ['PT GLSL photon struct', M.PBR_RENDER_GL_PHOTON_VERTEX_GLSL, ['iridescenceIor', 'restirTemporal']], // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): uniform field padW2A renamed restirTemporal
]) {
  const missing = needles.filter((n) => !src.includes(n));
  check(`${name} carries the W2 lobes`, missing.length === 0, `missing: ${missing.join(', ')}`);
}

// ── (6) Wiring points ────────────────────────────────────────
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const defaultsSrc = read('lib/appStateDefaultGpgpu.ts');
check('defaults file carries the seven keys', ['gpgpuPbrSheen: 0', 'gpgpuPbrSheenRoughness: 0.5', 'gpgpuPbrAnisotropy: 0',
  'gpgpuPbrAnisotropyRotation: 0', 'gpgpuPbrIridescence: 0', 'gpgpuPbrIridescenceIor: 1.3', 'gpgpuPbrIridescenceThickness: 400',
].every((s) => defaultsSrc.includes(s)));
const catalogSrc = read('lib/parameterCatalog.ts');
check('parameter catalog carries the seven keys', ['gpgpuPbrSheen', 'gpgpuPbrSheenRoughness', 'gpgpuPbrAnisotropy',
  'gpgpuPbrAnisotropyRotation', 'gpgpuPbrIridescence', 'gpgpuPbrIridescenceIor', 'gpgpuPbrIridescenceThickness',
].every((s) => catalogSrc.includes(`key: '${s}'`)));
const panelSrc = read('components/controlPanelGlobalDisplayGpgpu.tsx');
check('panel carries the seven sliders', ['gpgpuPbrSheen', 'gpgpuPbrSheenRoughness', 'gpgpuPbrAnisotropy',
  'gpgpuPbrAnisotropyRotation', 'gpgpuPbrIridescence', 'gpgpuPbrIridescenceIor', 'gpgpuPbrIridescenceThickness',
].every((s) => panelSrc.includes(`updateConfig('${s}'`)));
const registry = JSON.parse(read('lib/keyRegistry/key_registry.json'));
const regByKey = new Map(registry.keys.map((k) => [k.key, k]));
// re-pinned by PBR-NEXT1-STAGE1 (landing integration, 2026-12-09): 1,982 -> 1,984 keys, fingerprint 5cc4d257 -> 025cac26.
// re-pinned by GS14-10M-RA (landing integration, 2026-12-09): 1,984 -> 1,985 keys, fingerprint 025cac26 -> 8b4550fd.
// re-pinned by BATCH3-U1-BLENDER-DYNAMIC-PAINT (landing integration, 2026-12-10): 1,985 -> 1,993 keys, fingerprint 8b4550fd -> 4d1e743b.
// re-pinned by BATCH3-U6-NEURAL-MATERIAL (landing integration, 2026-12-10): 1,993 -> 1,995 keys, fingerprint 4d1e743b -> 81625a54.
// re-pinned by E04-S1B (landing integration, 2026-12-11): 1,995 -> 1,998 keys, fingerprint 81625a54 -> 9fda9214.
// re-pinned by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): 1,998 -> 1,999 keys, fingerprint 9fda9214 -> 8d7f17df.
// re-pinned by PBR-EXPORT4 (landing integration, 2026-12-11): 1,999 -> 2,000 keys, fingerprint 8d7f17df -> dc2e93fd.
// re-pinned by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): 2,000 -> 2,001 keys, fingerprint dc2e93fd -> d1471b2d.
// re-pinned by CAND43-SPEC-CORE (landing integration, 2026-12-13): 2,001 -> 2,002 keys, fingerprint d1471b2d -> 3c1ecf93.
check('registry holds 2005 keys', registry.keyCount === 2074 && registry.keys.length === 2074); // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
check('registry defaults for the seven keys', regByKey.get('gpgpuPbrSheen')?.default === 0
  && regByKey.get('gpgpuPbrSheenRoughness')?.default === 0.5
  && regByKey.get('gpgpuPbrAnisotropy')?.default === 0
  && regByKey.get('gpgpuPbrAnisotropyRotation')?.default === 0
  && regByKey.get('gpgpuPbrIridescence')?.default === 0
  && regByKey.get('gpgpuPbrIridescenceIor')?.default === 1.3
  && regByKey.get('gpgpuPbrIridescenceThickness')?.default === 400);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
