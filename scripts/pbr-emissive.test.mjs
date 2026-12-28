// Phase B unit D dedicated test: emissive mesh sphere.
// Pins (1) the extension resolution (emissive defaults off,
// colour via the sRGB hex path, intensity clamped 0..8, OFF
// stays the resolver's image of {}), (2) the uniform packing
// (the appended block at bytes 560..591: colour f[140..142],
// intensity f[143], stand u[144], registered u[145]; the
// buffer grows 560 -> 592), (3) the light registration (a
// free slot takes the sphere as a sampled light; a full list
// is never displaced), (4) the shader contents (the Le term
// and the appended struct block in both WGSL structs and the
// GLSL mirror), (5) the registry (3 new keys, 2018 total in // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys
// the landed tree, the fingerprint recomputes), and (6) the
// many-lights combination (unit E's delivery path: emissive
// on + manyLights on + a free slot leaves the light list
// untouched and the registered flag down, because the kernel
// then samples the lights texture, which the uniform-array
// registration does not reach).
// Landed form (#225, 2026-12-14): registry pins re-based to
// the landing tree (2,011 + 3 = 2,016); section (6) added
// with the landing form's registration condition.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-emissive-bundle-${process.pid}.mjs`);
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
        PBR_RENDER_EXTENSIONS_OFF, PBR_RENDER_COMPUTE_WGSL, PBR_RENDER_PHOTON_WGSL,
        resolvePbrRenderExtensions, pbrRenderSceneFromConfig,
        buildPbrRenderUniformData, resolvePbrRenderParams, PBR_RENDER_UNIFORM_SIZE,
      } from './lib/gpgpuPbrRender.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ---- (1) extension resolution ----
{
  const off = M.resolvePbrRenderExtensions({});
  check('OFF equals resolve({})', JSON.stringify(off) === JSON.stringify(M.PBR_RENDER_EXTENSIONS_OFF));
  check('emissive defaults off', off.emissive === false);
  check('emissive colour defaults white', JSON.stringify(off.emissiveColor) === '[1,1,1]', JSON.stringify(off.emissiveColor));
  check('emissive intensity defaults 1', off.emissiveIntensity === 1);
  const red = M.resolvePbrRenderExtensions({ gpgpuPbrEmissive: true, gpgpuPbrEmissiveColor: '#ff0000', gpgpuPbrEmissiveIntensity: 2.5 });
  check('red hex resolves to [1,0,0]', near(red.emissiveColor[0], 1) && near(red.emissiveColor[1], 0) && near(red.emissiveColor[2], 0), JSON.stringify(red.emissiveColor));
  check('intensity passes through', near(red.emissiveIntensity, 2.5));
  check('intensity clamps to 8', M.resolvePbrRenderExtensions({ gpgpuPbrEmissiveIntensity: 99 }).emissiveIntensity === 8);
  check('intensity clamps to 0', M.resolvePbrRenderExtensions({ gpgpuPbrEmissiveIntensity: -1 }).emissiveIntensity === 0);
}

// ---- (2)+(3) uniform packing and registration ----
const CAM = { camera: { pos: [0, 8.85, 26], target: [0, 6.85, 0], focal: 3.1152, focusDist: 26 } };
const uni = (cfg, mutate) => {
  const scene = M.pbrRenderSceneFromConfig(cfg, CAM);
  if (mutate) mutate(scene);
  const buf = M.buildPbrRenderUniformData(scene, M.resolvePbrRenderParams(cfg), 0, 64, 64);
  return { f: new Float32Array(buf), u: new Uint32Array(buf), n: buf.byteLength };
};
{
  const { f, u, n } = uni({});
  check('uniform size is 640', n === 640 && M.PBR_RENDER_UNIFORM_SIZE === 640, `${n}`); // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
  check('off: stand u[144] = 0', u[144] === 0);
  check('off: registered u[145] = 0', u[145] === 0);
  check('off: colour block still carries the defaults', near(f[140], 1) && near(f[141], 1) && near(f[142], 1) && near(f[143], 1));
  check('off: lightCount stays 1', u[96] === 1, `${u[96]}`);
}
{
  const cfg = { gpgpuPbrEmissive: true, gpgpuPbrEmissiveColor: '#ff8040', gpgpuPbrEmissiveIntensity: 3 };
  const { f, u } = uni(cfg);
  check('on: stand u[144] = 1', u[144] === 1);
  check('on: registered u[145] = 1 (a slot is free)', u[145] === 1);
  check('on: lightCount grows to 2', u[96] === 2, `${u[96]}`);
  check('on: intensity f[143] = 3', near(f[143], 3));
  // The appended light is slot 1: base word 64 + 8 = 72.
  check('registered light pos = mesh centre', near(f[72], 0) && near(f[73], 6.35) && near(f[74], 0), `${f[72]},${f[73]},${f[74]}`);
  check('registered light intensity = 3', near(f[75], 3));
  check('registered light radius = mesh radius', near(f[79], 6.2), `${f[79]}`);
  check('registered light colour matches the block', near(f[76], f[140]) && near(f[77], f[141]) && near(f[78], f[142]));
  check('emissive colour is the sRGB-decoded hex', f[140] > 0.99 && f[141] > 0.2 && f[141] < 0.3 && f[142] > 0.05 && f[142] < 0.08, `${f[140]},${f[141]},${f[142]}`);
}
{
  const cfg = { gpgpuPbrEmissive: true, gpgpuPbrLightPreset: 'studio' };
  const { u } = uni(cfg);
  check('studio (3 lights): registered, lightCount 4', u[145] === 1 && u[96] === 4, `${u[145]},${u[96]}`);
}
{
  const four = [0, 1, 2, 3].map((i) => ({ pos: [i, 10, 0], col: [1, 1, 1], intensity: 1, radius: 1 }));
  const { u } = uni({ gpgpuPbrEmissive: true }, (scene) => { scene.lights = four; });
  check('full list: stand stays, registration given up', u[144] === 1 && u[145] === 0 && u[96] === 4, `${u[144]},${u[145]},${u[96]}`);
}

// ---- (6) the many-lights combination (unit E delivery path) ----
{
  const { u } = uni({ gpgpuPbrEmissive: true }, (scene) => { scene.extensions = { ...scene.extensions, manyLights: true }; });
  check('manyLights: stand stays, registration given up', u[144] === 1 && u[145] === 0 && u[96] === 1, `${u[144]},${u[145]},${u[96]}`);
}
{
  const { u } = uni({ gpgpuPbrEmissive: true, gpgpuPbrLightPreset: 'studio' }, (scene) => { scene.extensions = { ...scene.extensions, manyLights: true }; });
  check('manyLights studio (3 lights): no registration, count stays 3', u[145] === 0 && u[96] === 3, `${u[145]},${u[96]}`);
}

// ---- (4) shader contents ----
{
  const wgsl = M.PBR_RENDER_COMPUTE_WGSL;
  check('WGSL struct carries the emissive block', wgsl.includes('emissiveCol: vec3f, emissiveIntensity: f32'));
  check('WGSL Le term present', wgsl.includes('out.col += thr * u.emissiveCol * (u.emissiveIntensity * leW);'));
  check('WGSL Le gate is mesh-only', wgsl.includes('u.emissive > 0u && !isGround && hitIdx < 0.0 && !hitBvh'));
  check('photon WGSL struct also carries the block', M.PBR_RENDER_PHOTON_WGSL.includes('emissiveCol: vec3f, emissiveIntensity: f32'));
  const gl = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRenderGl.ts'), 'utf8');
  check('GLSL struct carries the emissive block', gl.includes('vec3 emissiveCol; float emissiveIntensity;'));
  check('GLSL Le term present', gl.includes('traceOut.col += thr * u.emissiveCol * (u.emissiveIntensity * leW);'));
}

// ---- (5) registry ----
{
  const reg = JSON.parse(readFileSync(join(ROOT, 'lib', 'keyRegistry', 'key_registry.json'), 'utf8'));
  check('registry holds 2018 keys', reg.keyCount === 2074 && reg.keys.length === 2074, `${reg.keyCount}`); // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
  const names = reg.keys.map((k) => k.key);
  for (const k of ['gpgpuPbrEmissive', 'gpgpuPbrEmissiveColor', 'gpgpuPbrEmissiveIntensity']) {
    check(`registry has ${k}`, names.includes(k));
  }
  const fp = createHash('sha256').update([...names].sort().join('\n') + '\n').digest('hex');
  check('fingerprint recomputes', fp === reg.legacyFingerprint.value, fp);
  const rec = JSON.parse(readFileSync(join(ROOT, 'scripts', 'validate-keys.fingerprint.json'), 'utf8'));
  check('recorded fingerprint matches', JSON.stringify(rec).includes(fp));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
