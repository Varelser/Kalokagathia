// PM-G dedicated tests: the group-material resolution
// (gate, packing, last-wins) and the shader variants
// (byte identity while off, resolved channels while on).
// Run: node scripts/pm-g.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pm-g-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export { buildGroupMaterialData, groupMaterialVariantOn, GM_CHANNELS } from './lib/gpgpuGroupMaterialResolve.ts';
      export { gmRewritePbrChunk } from './lib/gpgpuGroupMaterialGlsl.ts';
      export { PBR_MATERIAL_GLSL } from './lib/gpgpuPbrMaterial.ts';
      export { buildDrawVert, buildDrawFrag, DRAW_VERT, DRAW_FRAG } from './components/gpgpuShaderPoints.ts';
      export { buildGeomVertShader, buildGeomFragShader, GEOM_VERT, GEOM_FRAG } from './components/gpgpuShaderVolumes.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// -- the resolution -------------------------------------------------------------
const groups = JSON.stringify([
  { id: 'g1', name: 'low', source: { kind: 'predicate', predicate: { slot: 0, mode: 'below', low: 0, high: 0.5, invert: false } }, materialId: 'm1' },
  { id: 'g2', name: 'all', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } }, materialId: 'm2' },
  { id: 'g3', name: 'none', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0, high: 1, invert: false } } },
]);
const materials = JSON.stringify([
  { id: 'm1', name: 'a', channels: { gpgpuPbrMetallic: 0.9, gpgpuOpacity: 0.5 } },
  { id: 'm2', name: 'b', channels: { gpgpuPbrMetallic: 0.2, gpgpuGeomOpacity: 0.25 } },
]);
const cfg = (over = {}) => ({ gpgpuGroupsData: groups, gpgpuParticleMaterials: materials, ...over });
{
  check('the variant stands when an assigned group defines an in-scope channel',
    M.groupMaterialVariantOn(cfg()) === true);
  check('the variant falls without assignments',
    M.groupMaterialVariantOn(cfg({ gpgpuParticleMaterials: '' })) === false);
  check('the variant falls when only out-of-scope channels are defined',
    M.groupMaterialVariantOn(cfg({
      gpgpuParticleMaterials: JSON.stringify([{ id: 'm1', name: 'a', channels: { gpgpuPbrBaseColor: '#ffffff' } }, { id: 'm2', name: 'b', channels: {} }]),
    })) === false);

  // texSize 2 (4 particles); attr slot 0 values: 0.25, 0.75, 0.1, 2.
  const attr = new Float32Array(4 * 4);
  [0.25, 0.75, 0.1, 2].forEach((v, i) => { attr[i * 4] = v; });
  const data = M.buildGroupMaterialData(cfg(), attr, 4, 2);
  const bit = (i, b) => Math.floor(data.mask[i * 4] / 2 ** b) % 2;
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  check('particle 0 (in g1 and g2): the later group wins metallic, g1 keeps opacity, g2 adds geomOpacity',
    near(data.values0[0], 0.2) && near(data.values1[1], 0.5) && near(data.values2[0], 0.25)
    && bit(0, 0) === 1 && bit(0, 5) === 1 && bit(0, 8) === 1, JSON.stringify({ v0: [...data.values0.slice(0, 4)], mask: data.mask[0] }));
  check('particle 1 (in g2 only): only g2 channels resolve',
    near(data.values0[4], 0.2) && bit(1, 5) === 0 && bit(1, 8) === 1);
  check('any is set', data.any === true);
  const empty = M.buildGroupMaterialData(cfg({ gpgpuParticleMaterials: '' }), attr, 4, 2);
  check('no assignments resolve nothing', empty.any === false && empty.mask.every((v) => v === 0));
}

// -- the PBR chunk rewrite ---------------------------------------------------------
{
  const rewritten = M.gmRewritePbrChunk(M.PBR_MATERIAL_GLSL);
  const count = (hay, needle) => hay.split(needle).length - 1;
  check('the rewrite keeps each channel uniform declaration exactly once',
    count(rewritten, 'uniform float uPbrMetallic;') === 1 && count(rewritten, 'uniform float uPbrClearcoatRoughness;') === 1);
  // Pin re-fixed at the PBR-MASK3 (#115) re-landing (commander-approved):
  // MASK3 split the shading body into kaloPbrShadeM (the channels are
  // parameters now), so the chunk's only metallic read is the wrapper
  // kaloPbrShade's argument. The rewritten reality is the global
  // declaration plus that single routed read (2 occurrences), with
  // uPbrMetallic surviving only as its protected declaration. If the
  // rewrite stops routing the read, the count and the wrapper call
  // below both break and this check fails.
  check('the rewrite declares the globals and routes the reads to them',
    rewritten.includes('float kaloGmMetallic;') && count(rewritten, 'kaloGmMetallic') === 2
    && rewritten.includes('kaloPbrShadeM(N, worldPos, uPbrBaseColor, kaloGmMetallic, kaloGmRoughness, uPbrEnvIntensity)')
    && count(rewritten, 'uPbrMetallic') === 1, `uPbrMetallic x${count(rewritten, 'uPbrMetallic')}`);
  check('clearcoat and clearcoatRoughness are not confused',
    count(rewritten, 'uPbrClearcoat;') === 1 && rewritten.includes('float kaloGmClearcoat;')
    && rewritten.includes('float kaloGmClearcoatRoughness;'));
}

// -- the shader variants -------------------------------------------------------------
{
  check('the stock draw strings are byte-identical while the variant is off',
    M.buildDrawVert() === M.DRAW_VERT && M.buildDrawFrag() === M.DRAW_FRAG);
  check('the stock geom strings are byte-identical while the variant is off',
    M.buildGeomVertShader() === M.GEOM_VERT && M.buildGeomFragShader() === M.GEOM_FRAG);
  const dv = M.buildDrawVert({ groupMaterials: true });
  const df = M.buildDrawFrag({ groupMaterials: true, pbr: true });
  check('the draw variant samples the resolved textures and resolves opacity',
    dv.includes('uGmTex0') && dv.includes('vGmMask') && df.includes('kaloGmOpacity')
    && df.includes('shapeAlpha * kaloGmOpacity * opacityMul'));
  check('the draw variant routes the PBR channels through the globals',
    df.includes('kaloGmMetallic = gmMix(uPbrMetallic, vGm0.x, vGmMask, 0.0);'));
  const dfNoPbr = M.buildDrawFrag({ groupMaterials: true });
  check('without PBR the draw variant resolves opacity only',
    dfNoPbr.includes('kaloGmOpacity = gmMix(uOpacity, vGm1.y, vGmMask, 5.0);') && !dfNoPbr.includes('kaloGmMetallic ='));
  const gv = M.buildGeomVertShader({ groupMaterials: true });
  const gf = M.buildGeomFragShader({ groupMaterials: true, pbr: true });
  check('the geom variant samples at the instance texel and resolves its channels',
    gv.includes('uGmTex0') && gf.includes('kaloGmGeomMetalness') && gf.includes('kaloGmGeomRoughness')
    && gf.includes('vec4(col, kaloGmOpacity * vDensityMul)'));
  check('the geom variant keeps the opacity-map uniform intact',
    M.buildGeomFragShader({ groupMaterials: true, opacityMap: true }).includes('uniform sampler2D uOpacityMap;'));
  check('the geom variant keeps the scene uniform declarations exactly once',
    (gf.split('uniform float uOpacity;').length - 1) === 1
    && (gf.split('uniform float uMetalness;').length - 1) === 1
    && (gf.split('uniform float uRoughness;').length - 1) === 1);
  check('the draw variant keeps the PBR declarations exactly once',
    (df.split('uniform float uPbrMetallic;').length - 1) === 1
    && (df.split('uniform float uPbrClearcoatRoughness;').length - 1) === 1);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
