// PBR-1 dedicated test (2026-12-02): the Principled BSDF core
// ported from the isolated prototype into
// lib/gpgpuPbrMaterial.ts. Pins (1) the TS twin's numerics
// against hand-computed values, (2) the predicate truth table,
// (3) the resolve clamps and defaults, (4) the GLSL / WGSL
// chunk contents, (5) the shader builders' stock invariance
// with the variant off and the splice positions with it on
// (including the OIT combination), and (6) the wiring points
// in the draw / mesh assets, the per-frame uniform sync and
// the panel.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'pbr1-')), 'bundle.mjs');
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
        PBR_MATERIAL_DEFAULTS, PBR_MATERIAL_GLSL, PBR_MATERIAL_WGSL,
        PBR_POINTS_APPLY_GLSL, PBR_GEOM_APPLY_GLSL, PBR_DEFAULT_BASE_COLOR_HEX,
        hexToLinearRgb, resolvePbrMaterial, normalizePbrTarget,
        pbrPointsActive, pbrGeometryActive,
        pbrDGGX, pbrGSchlick, pbrFSchlick, pbrEnvBRDF, pbrLightFalloff,
        shadePbrMaterial,
      } from './lib/gpgpuPbrMaterial.ts';
      export { buildDrawFrag } from './components/gpgpuShaderPoints.ts';
      export { buildGeomFragShader } from './components/gpgpuShaderVolumes.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ── TS twin numerics (hand-computed) ────────────────────────
check('DGGX peak at roughness 0.5 is 16/PI', near(M.pbrDGGX(1, 0.5), 16 / Math.PI, 1e-9),
  String(M.pbrDGGX(1, 0.5)));
check('DGGX at ndh 0 is a2/PI', near(M.pbrDGGX(0, 0.5), 0.0625 / Math.PI, 1e-9));
check('DGGX peak falls as roughness rises', M.pbrDGGX(1, 0.2) > M.pbrDGGX(1, 0.8));
check('GSchlick is 1 at x = 1', near(M.pbrGSchlick(1, 0.35), 1, 1e-12));
check('GSchlick(0.5, 0.5) matches the Smith-Schlick value',
  near(M.pbrGSchlick(0.5, 0.5), 0.5 / 0.515625, 1e-9), String(M.pbrGSchlick(0.5, 0.5)));
check('FSchlick at cos 1 returns F0', JSON.stringify(M.pbrFSchlick(1, [0.04, 0.04, 0.04])) === '[0.04,0.04,0.04]');
check('FSchlick at cos 0 returns white', JSON.stringify(M.pbrFSchlick(0, [0.2, 0.4, 0.6])) === '[1,1,1]');
{
  const [s, b] = M.pbrEnvBRDF(1, 0);
  check('envBRDF(1, 0) matches the Lazarov fit values', near(s, 0.994124, 1e-4) && near(b, 0.005877, 1e-4),
    `${s}/${b}`);
}
// PIN RE-RECORDED 2026-12-02 (FIX-S3-ATTEN): the two checks
// below pinned the defective law — (1 - d/R)^2 with radius 0
// returning 1. The canonical law (lib/gpgpuLight.ts
// lightFalloff) is (1 - (d/R)^2)^2 inside the radius and 0
// at / beyond it and for radius <= 0.
check('light falloff is 1 at the centre and 0 at the radius',
  M.pbrLightFalloff(0, 3) === 1 && M.pbrLightFalloff(3, 3) === 0 && near(M.pbrLightFalloff(1.5, 3), 0.5625, 1e-12));
check('light falloff with radius 0 is 0 (no light)', M.pbrLightFalloff(100, 0) === 0 && M.pbrLightFalloff(0, 0) === 0);

// ── colour conversion + defaults ────────────────────────────
check('hex black is linear black', JSON.stringify(M.hexToLinearRgb('#000000')) === '[0,0,0]');
check('hex white is linear white', JSON.stringify(M.hexToLinearRgb('#ffffff')) === '[1,1,1]');
{
  const [r, g, b] = M.hexToLinearRgb('#9e9ea3');
  check('default base hex #9e9ea3 decodes to the prototype [0.62, 0.62, 0.64] in linear space',
    near(r, 0.3417, 2e-3) && near(g, 0.3417, 2e-3) && near(b, 0.3663, 2e-3), `${r}/${g}/${b}`);
}
check('default base colour hex is #9e9ea3', M.PBR_DEFAULT_BASE_COLOR_HEX === '#9e9ea3');
{
  const d = M.resolvePbrMaterial({});
  check('resolve of an empty config is the prototype defaults',
    d.metallic === 0 && d.roughness === 0.35 && d.specularLevel === 0.5
    && d.clearcoat === 0.25 && d.clearcoatRoughness === 0.25 && d.subsurface === 0.15
    && d.envIntensity === 0.9
    && JSON.stringify(d.baseColor) === JSON.stringify(M.PBR_MATERIAL_DEFAULTS.baseColor),
    JSON.stringify(d));
  const c = M.resolvePbrMaterial({ gpgpuPbrRoughness: 0, gpgpuPbrEnvIntensity: 5, gpgpuPbrMetallic: -1 });
  check('resolve clamps to the key ranges', c.roughness === 0.03 && c.envIntensity === 2 && c.metallic === 0,
    JSON.stringify(c));
}

// ── predicate truth table ───────────────────────────────────
check('predicates: disabled is dark for every target',
  !M.pbrPointsActive({ gpgpuPbrEnabled: false, gpgpuPbrTarget: 'both' })
  && !M.pbrGeometryActive({ gpgpuPbrEnabled: false, gpgpuPbrTarget: 'both' }));
check('predicates: target points lights points only',
  M.pbrPointsActive({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'points' })
  && !M.pbrGeometryActive({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'points' }));
check('predicates: target geometry lights geometry only',
  !M.pbrPointsActive({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'geometry' })
  && M.pbrGeometryActive({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'geometry' }));
check('predicates: target both lights both',
  M.pbrPointsActive({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'both' })
  && M.pbrGeometryActive({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'both' }));
check('predicates: an unknown target falls back to points',
  M.normalizePbrTarget('bogus') === 'points'
  && M.pbrPointsActive({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'bogus' })
  && !M.pbrGeometryActive({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'bogus' }));
check('predicates: a missing target defaults to points',
  M.pbrPointsActive({ gpgpuPbrEnabled: true }) && !M.pbrGeometryActive({ gpgpuPbrEnabled: true }));

// ── full BSDF evaluation ────────────────────────────────────
const baseParams = {
  baseColor: [1, 0, 0], metallic: 0, roughness: 0.35, specularLevel: 0.5,
  clearcoat: 0, clearcoatRoughness: 0.25, subsurface: 0, envIntensity: 0,
};
check('shade: no light and no env is exactly black',
  JSON.stringify(M.shadePbrMaterial(baseParams, [0, 0, 1], [0, 0, 0], [0, 0, 10], { pos: [0, 0, 10], intensity: 0, radius: 0 })) === '[0,0,0]');
{
  // PIN RE-RECORDED 2026-12-02 (FIX-S3-ATTEN): the lit
  // scenes below used radius: 0, which under the defective
  // falloff law meant unbounded light. Under the canonical
  // law radius 0 is no light, so the scenes now carry a real
  // radius (20, covering the distance 10; falloff 0.5625).
  const lit = M.shadePbrMaterial(baseParams, [0, 0, 1], [0, 0, 0], [0, 0, 10], { pos: [0, 0, 10], intensity: 1, radius: 20 });
  check('shade: head-on light on a red dielectric is finite, positive, red-dominant',
    lit.every((v) => Number.isFinite(v) && v >= 0) && lit[0] > lit[1] && lit[0] > 0.1, JSON.stringify(lit));
  const metal = M.shadePbrMaterial({ ...baseParams, metallic: 1 }, [0, 0, 1], [0, 0, 0], [0, 0, 10], { pos: [0, 0, 10], intensity: 1, radius: 20 });
  check('shade: a metal has no diffuse (green/blue stay 0 for a red base)',
    metal[1] === 0 && metal[2] === 0 && metal[0] > 0, JSON.stringify(metal));
  const envOnly = M.shadePbrMaterial({ ...baseParams, envIntensity: 0.9 }, [0, 1, 0], [0, 0, 0], [0, 0, 10], { pos: [0, 0, 10], intensity: 0, radius: 0 });
  check('shade: env-only shading is finite and positive',
    envOnly.every((v) => Number.isFinite(v) && v > 0), JSON.stringify(envOnly));
  const cc = M.shadePbrMaterial({ ...baseParams, clearcoat: 1 }, [0, 0, 1], [0, 0, 0], [0, 0, 10], { pos: [0, 0, 10], intensity: 1, radius: 20 });
  check('shade: clearcoat adds energy over the base lobe', cc[0] > lit[0], `${cc[0]} vs ${lit[0]}`);
  const sss = M.shadePbrMaterial({ ...baseParams, subsurface: 1 }, [0, 0, 1], [0, 0, 0], [0, 0, 10], { pos: [0, 0, 10], intensity: 1, radius: 20 });
  check('shade: subsurface adds energy over the base lobe', sss[0] > lit[0], `${sss[0]} vs ${lit[0]}`);
}

// ── shader chunks ───────────────────────────────────────────
for (const token of ['uniform vec3 uPbrBaseColor;', 'uniform float uPbrMetallic;', 'uniform vec3 uPbrLightPos;',
  'float kaloPbrDGGX(', 'float kaloPbrGSchlick(', 'vec3 kaloPbrFSchlick(', 'vec2 kaloPbrEnvBRDF(',
  'vec3 kaloPbrEnvMap(', 'vec3 kaloPbrShade(vec3 N, vec3 worldPos)']) {
  check(`GLSL chunk carries ${token}`, M.PBR_MATERIAL_GLSL.includes(token));
}
for (const token of ['struct KaloPbrParams', 'fn kaloPbrDGGX(', 'fn kaloPbrGSchlick(', 'fn kaloPbrFSchlick(',
  'fn kaloPbrEnvBRDF(', 'fn kaloPbrEnvMap(', 'fn kaloPbrShade(']) {
  check(`WGSL chunk carries ${token}`, M.PBR_MATERIAL_WGSL.includes(token));
}
check('points apply shades the sphere normal', M.PBR_POINTS_APPLY_GLSL.includes('col = kaloPbrShade(pbrN, vWorldPos);'));
check('geometry apply shades the surface normal', M.PBR_GEOM_APPLY_GLSL.includes('col = kaloPbrShade(kaloPbrSafeNorm(vWorldNormal), vWorldPos);'));

// ── builder invariance + splice positions ───────────────────
const stockFrag = M.buildDrawFrag();
check('points: the stock fragment carries no PBR code', !stockFrag.includes('kaloPbr'));
check('points: empty options assemble the stock fragment', M.buildDrawFrag({}) === stockFrag);
{
  const pbrFrag = M.buildDrawFrag({ pbr: true });
  const applyAt = pbrFrag.indexOf('col = kaloPbrShade(pbrN, vWorldPos);');
  const outAt = pbrFrag.indexOf('gl_FragColor = vec4(col, shapeAlpha * uOpacity * opacityMul * vPhaseMix * vDensityMul);');
  check('points: the pbr variant splices the chunk and applies before the output line',
    pbrFrag.includes('uniform vec3 uPbrBaseColor;') && applyAt > 0 && outAt > applyAt,
    `apply ${applyAt} / out ${outAt}`);
  const oitFrag = M.buildDrawFrag({ pbr: true, oitAccum: true });
  check('points: pbr + OIT accumulation combine (apply kept, output swapped)',
    oitFrag.includes('col = kaloPbrShade(pbrN, vWorldPos);') && oitFrag.includes('float oitAlpha = shapeAlpha'),
    '');
}
const stockGeom = M.buildGeomFragShader();
check('geometry: the stock fragment carries no PBR code', !stockGeom.includes('kaloPbr'));
check('geometry: empty options assemble the stock fragment', M.buildGeomFragShader({}) === stockGeom);
{
  const pbrGeom = M.buildGeomFragShader({ pbr: true });
  const applyAt = pbrGeom.indexOf('col = kaloPbrShade(kaloPbrSafeNorm(vWorldNormal), vWorldPos);');
  const outAt = pbrGeom.indexOf('gl_FragColor = vec4(col, uOpacity * vDensityMul);');
  check('geometry: the pbr variant splices the chunk and applies before the output line',
    pbrGeom.includes('uniform vec3 uPbrBaseColor;') && applyAt > 0 && outAt > applyAt,
    `apply ${applyAt} / out ${outAt}`);
}

// ── wiring points (source text) ─────────────────────────────
const drawAssets = readFileSync(join(ROOT, 'components', 'useGpgpuDrawAssets.ts'), 'utf8');
check('wiring: the draw assets build the points variant from the predicate',
  drawAssets.includes('pbr: pbrVariantOn(drawConfig)') && drawAssets.includes('export function pbrVariantOn'));
check('wiring: the draw material carries the PBR uniform entries',
  drawAssets.includes('uPbrBaseColor:') && drawAssets.includes('uPbrLightRadius:'));
const meshAssets = readFileSync(join(ROOT, 'components', 'useGpgpuMeshAssets.ts'), 'utf8');
check('wiring: the mesh assets build the geometry variant from the predicate',
  meshAssets.includes('pbr: pbrGeometryVariantOn(config)') && meshAssets.includes('uPbrBaseColor:'));
const visual = readFileSync(join(ROOT, 'components', 'gpgpuVisualUpdates.ts'), 'utf8');
check('wiring: the per-frame sync fills both materials from the layered resolution',
  (visual.match(/resolveLayeredPbrMaterial\(config\)/g) ?? []).length === 2
  && visual.includes('drawMat.uniforms.uPbrLightIntensity') && visual.includes('geomMat.uniforms.uPbrLightIntensity'));
check('wiring: the sync zeroes the direct term while the 3D light is disabled',
  visual.includes("config.gpgpuLightEnabled ? config.gpgpuLightIntensity : 0"));
const panel = readFileSync(join(ROOT, 'components', 'controlPanelGlobalDisplayGpgpu.tsx'), 'utf8');
check('wiring: the panel exposes the PBR section',
  panel.includes('PBR Material (PBR-1)') && panel.includes("updateConfig('gpgpuPbrEnabled', v)")
  && panel.includes("updateConfig('gpgpuPbrTarget', v)") && panel.includes("updateConfig('gpgpuPbrBaseColor', e.target.value)"));
const defaultsSrc = readFileSync(join(ROOT, 'lib', 'appStateDefaultGpgpu.ts'), 'utf8');
for (const line of ['gpgpuPbrEnabled: false,', "gpgpuPbrTarget: 'points' as const,", "gpgpuPbrBaseColor: '#9e9ea3',",
  'gpgpuPbrMetallic: 0,', 'gpgpuPbrRoughness: 0.35,', 'gpgpuPbrSpecularLevel: 0.5,',
  'gpgpuPbrClearcoat: 0.25,', 'gpgpuPbrClearcoatRoughness: 0.25,', 'gpgpuPbrSubsurface: 0.15,',
  'gpgpuPbrEnvIntensity: 0.9,']) {
  check(`defaults carry ${line}`, defaultsSrc.includes(line));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
