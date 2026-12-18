// FIX-R2-PBR-NANGUARD dedicated test (landing version 2026-12-17: layermat-apply pin added per landing-prep condition (2); base is the recreation of 2026-12-11 for
// the recovery group-3 re-implementation; the original test file
// was lost with the isolated tree — this recreation pins the
// manifest's items, it is not a byte copy of the original).
// Subject: S3 #12 — NaN guards in lib/gpgpuPbrMaterial.ts:
// atan(0, 0) at the azimuth of a straight up/down direction and
// normalize() of possibly-zero vectors, in the TS twin and in
// the GLSL / WGSL chunks (kaloPbrSafeNorm, same convention as
// the TS vNorm: length <= 1e-6 falls back to (0, 1, 0)).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.nanguard-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const finite3 = (v) => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));
const same3 = (a, b) => a.every((x, i) => x === b[i]);

await build({
  stdin: {
    contents: `
      export {
        PBR_MATERIAL_GLSL, PBR_MATERIAL_WGSL,
        PBR_POINTS_APPLY_GLSL, PBR_POINTS_APPLY_LAYERMAT_GLSL, PBR_GEOM_APPLY_GLSL,
        PBR_MATERIAL_DEFAULTS, pbrEnvSharp, pbrEnvMap,
        shadePbrMaterial,
      } from './lib/gpgpuPbrMaterial.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const sunDir = [0.3, 0.8, 0.2];
const light = { pos: [10, 18, 6], intensity: 900, radius: 2 };

// ── TS behaviour: degenerate directions stay finite ────────
for (const [name, d] of [['straight up', [0, 1, 0]], ['straight down', [0, -1, 0]]]) {
  const a = M.pbrEnvSharp(d, sunDir);
  const b = M.pbrEnvSharp(d, sunDir);
  check(`pbrEnvSharp ${name}: finite and deterministic`, finite3(a) && same3(a, b), JSON.stringify(a));
  const m = M.pbrEnvMap(d, 0.35, sunDir);
  check(`pbrEnvMap ${name}: finite`, finite3(m), JSON.stringify(m));
}
// TS source shape: the zero case is explicit, not atan2(0, 0).
{
  const src = readFileSync(join(ROOT, 'lib', 'gpgpuPbrMaterial.ts'), 'utf8');
  check('TS twin: azimuth zero case is explicit',
    src.includes('const az = (d[0] === 0 && d[2] === 0) ? 0 : Math.atan2(d[2], d[0]);'));
}
// ── TS behaviour: degenerate shade inputs stay finite ──────
{
  const p = M.PBR_MATERIAL_DEFAULTS;
  const cases = [
    ['zero normal', [0, 0, 0], [0, 6, 0], [0, 8, 26]],
    ['camera at the surface point', [0, 1, 0], [1, 2, 3], [1, 2, 3]],
  ];
  for (const [name, n, wp, cp] of cases) {
    const out = M.shadePbrMaterial(p, n, wp, cp, light);
    check(`shadePbrMaterial ${name}: finite`, finite3(out), JSON.stringify(out));
  }
  // L = -V: light placed so the half vector degenerates.
  const out = M.shadePbrMaterial(p, [0, 1, 0], [0, 0, 0], [0, 0, 10],
    { pos: [0, 0, -10], intensity: 900, radius: 2 });
  check('shadePbrMaterial opposing L/V: finite', finite3(out), JSON.stringify(out));
  // Ordinary input: shading still responds to the light.
  const lit = M.shadePbrMaterial(p, [0, 1, 0], [0, 6, 0], [0, 8, 26], light);
  check('shadePbrMaterial ordinary input: finite and lit',
    finite3(lit) && lit.some((x) => x > 0), JSON.stringify(lit));
}

// ── GLSL chunk shape ───────────────────────────────────────
const G = M.PBR_MATERIAL_GLSL;
check('GLSL: azimuth guard present in kaloPbrEnvSharp',
  G.includes('float az = (d.x == 0.0 && d.z == 0.0) ? 0.0 : atan(d.z, d.x);'));
check('GLSL: kaloPbrSafeNorm defined with 1e-6 threshold and +Y fallback',
  G.includes('vec3 kaloPbrSafeNorm(vec3 v)')
  && G.includes('return l > 1e-6 ? v / l : vec3(0.0, 1.0, 0.0);'));
check('GLSL: shade V and H go through kaloPbrSafeNorm',
  G.includes('vec3 V = kaloPbrSafeNorm(cameraPosition - worldPos);')
  && G.includes('vec3 H = kaloPbrSafeNorm(L + V);')
  && !G.includes('normalize(cameraPosition - worldPos)')
  && !G.includes('vec3 H = normalize(L + V);'));
check('GLSL points apply: normal goes through kaloPbrSafeNorm',
  M.PBR_POINTS_APPLY_GLSL.includes('vec3 pbrN = kaloPbrSafeNorm(pbrWorldFromView * pbrNView);'));
check('GLSL layermat apply: normal goes through kaloPbrSafeNorm',
  M.PBR_POINTS_APPLY_LAYERMAT_GLSL.includes('vec3 pbrN = kaloPbrSafeNorm(pbrWorldFromView * pbrNView);')
  && !M.PBR_POINTS_APPLY_LAYERMAT_GLSL.includes('vec3 pbrN = normalize(pbrWorldFromView * pbrNView);'));
check('GLSL geometry apply: normal goes through kaloPbrSafeNorm',
  M.PBR_GEOM_APPLY_GLSL.includes('col = kaloPbrShade(kaloPbrSafeNorm(vWorldNormal), vWorldPos);')
  && !M.PBR_GEOM_APPLY_GLSL.includes('col = kaloPbrShade(normalize(vWorldNormal), vWorldPos);'));

// ── WGSL chunk shape ───────────────────────────────────────
const W = M.PBR_MATERIAL_WGSL;
check('WGSL: azimuth guard present in kaloPbrEnvSharp (if-form)',
  W.includes('if (d.x != 0.0 || d.z != 0.0) { az = atan2(d.z, d.x); }'));
check('WGSL: kaloPbrSafeNorm defined with 1e-6 threshold and +Y fallback',
  W.includes('fn kaloPbrSafeNorm(v: vec3f) -> vec3f')
  && W.includes('if (l > 1e-6) { return v / l; }')
  && W.includes('return vec3f(0.0, 1.0, 0.0);'));
check('WGSL: shade V and H go through kaloPbrSafeNorm',
  W.includes('let V = kaloPbrSafeNorm(camPos - worldPos);')
  && W.includes('let H = kaloPbrSafeNorm(L + V);')
  && !W.includes('normalize(camPos - worldPos)')
  && !W.includes('let H = normalize(L + V);'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
