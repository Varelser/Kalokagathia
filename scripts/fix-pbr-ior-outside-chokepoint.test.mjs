// #277 FIX-PBR-IOR-OUTSIDE-CHOKEPOINT tests:
// buildPbrRenderUniformData writes the iridescence IOR
// into f[125] (u.iridescenceIor). The authoring path
// clamps the value to [1, 3] (gpgpuPbrMaterial), but a
// directly built scene bypasses that clamp, and the
// shader-side max(u.iridescenceIor, 1.0) cannot repair
// Infinity (a finite f64 such as 1e39 overflows f32) or
// NaN. The fix guards the write in the same form as the
// #196 guard for f[32] (u.ior): judge the value AS
// STORED in f32 (Math.fround); when it is not finite and
// positive, write the material default 1.3 instead.
// This unit's claim is limited to u.iridescenceIor as
// written into f[125]; f[32] (u.ior) is #196's territory
// and is not touched here.
//   A. Overflow: 1e39 -> 1.3; 3.5e38 -> 1.3 (both become
//      Infinity in f32); Infinity itself -> 1.3.
//   B. Invalid values: NaN, 0, -0, negative -> 1.3.
//   C. Pass-through: normal values (1.0, 1.3, 1.5, 3.0)
//      and a large but f32-finite value (1e38) are
//      written unchanged (as f32).
//   D. Neighbours untouched: f[124] (iridescence) and
//      f[126] (iridescenceThickness) still carry the
//      material values, and f[32] still carries
//      scene.ior exactly as before this unit.
//   E. Edge values (landing-side addition, 2026-12-17,
//      per the manifest errata section 4 handed over at
//      submission): -0, undefined and null also fall
//      back to 1.3 (Math.fround judges -0 as not > 0,
//      undefined as NaN, and null as 0).
// Run: node scripts/fix-pbr-ior-outside-chokepoint.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const BUNDLE = join(ROOT, 'scripts', `.fixior277-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `export * from './lib/gpgpuPbrRender.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const CAM = { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 };
const params = M.resolvePbrRenderParams({});
const writeAt = (iridIor, extra = {}) => {
  const scene = M.pbrRenderSceneFromConfig({}, { camera: CAM });
  scene.material.iridescenceIor = iridIor;
  Object.assign(scene.material, extra);
  const buf = M.buildPbrRenderUniformData(scene, params, 0, 64, 64);
  return new Float32Array(buf);
};

/* ============ A. overflow ================================ */
check('A: 1e39 (f32 -> Infinity) falls back to 1.3', writeAt(1e39)[125] === Math.fround(1.3),
  String(writeAt(1e39)[125]));
check('A: 3.5e38 (f32 -> Infinity) falls back to 1.3', writeAt(3.5e38)[125] === Math.fround(1.3),
  String(writeAt(3.5e38)[125]));
check('A: Infinity falls back to 1.3', writeAt(Infinity)[125] === Math.fround(1.3));
check('A: -Infinity falls back to 1.3', writeAt(-Infinity)[125] === Math.fround(1.3));

/* ============ B. invalid values ========================== */
check('B: NaN falls back to 1.3', writeAt(NaN)[125] === Math.fround(1.3));
check('B: 0 falls back to 1.3', writeAt(0)[125] === Math.fround(1.3));
check('B: -2 falls back to 1.3', writeAt(-2)[125] === Math.fround(1.3));

/* ============ C. pass-through ============================ */
for (const v of [1.0, 1.3, 1.5, 3.0, 0.5]) {
  check(`C: normal value ${v} passes through`, writeAt(v)[125] === Math.fround(v),
    String(writeAt(v)[125]));
}
check('C: 1e38 (finite in f32) passes through', writeAt(1e38)[125] === Math.fround(1e38),
  String(writeAt(1e38)[125]));

/* ============ D. neighbours untouched ==================== */
{
  const f = writeAt(1e39, { iridescence: 0.7, iridescenceThickness: 400 });
  check('D: f[124] iridescence still carries the material value', f[124] === Math.fround(0.7),
    String(f[124]));
  check('D: f[126] iridescenceThickness still carries the material value',
    f[126] === Math.fround(400), String(f[126]));
  const scene = M.pbrRenderSceneFromConfig({}, { camera: CAM });
  const f2 = new Float32Array(M.buildPbrRenderUniformData(scene, params, 0, 64, 64));
  check('D: f[32] still carries scene.ior unchanged (#196 territory, untouched)',
    f2[32] === Math.fround(scene.ior), `${f2[32]} vs ${scene.ior}`);
  check('D: default material writes f[125] = 1.3', f2[125] === Math.fround(1.3),
    String(f2[125]));
}

/* ============ E. edge values (landing-side addition) ===== */
check('E: -0 falls back to 1.3', writeAt(-0)[125] === Math.fround(1.3),
  String(writeAt(-0)[125]));
check('E: undefined falls back to 1.3', writeAt(undefined)[125] === Math.fround(1.3),
  String(writeAt(undefined)[125]));
check('E: null falls back to 1.3', writeAt(null)[125] === Math.fround(1.3),
  String(writeAt(null)[125]));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
