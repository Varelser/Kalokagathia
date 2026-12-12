// Dedicated checks for mask evaluation unit 3 (raster
// path): the texture packing, the variant predicate, the
// GLSL refactor (kaloPbrShadeM) and the stock purity of
// the draw shaders while the variant is off.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'pbr-mask-raster-'));
const entry = join(dir, 'entry.ts');
writeFileSync(entry, `
export { packLayerMaterialTextures } from ${JSON.stringify(join(ROOT, 'lib/gpgpuMaterialLayerTexture.ts'))};
export { layersHaveAnyMask } from ${JSON.stringify(join(ROOT, 'lib/gpgpuMaterialLayerMasks.ts'))};
export * as PBR from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrMaterial.ts'))};
export { buildDrawVert, buildDrawFrag } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderPoints.ts'))};
`);
const out = join(dir, 'bundle.mjs');
await build({ entryPoints: [entry], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
const M = await import(pathToFileURL(out).href);

let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failures++;
};

// --- packing ---
{
  const mats = new Float32Array([
    1, 0, 0, 0.5, 0.25, 2, // particle 0
    0, 1, 0, 0, 0.75, 1, // particle 1
  ]);
  const packed = M.packLayerMaterialTextures(mats, 2, 4);
  check('packing returns both arrays at texSize^2 * 4',
    !!packed && packed.a.length === 64 && packed.b.length === 64);
  check('texel 0 = rgb + metallic / roughness + env',
    packed.a[0] === 1 && packed.a[1] === 0 && packed.a[3] === 0.5 && packed.b[0] === 0.25 && packed.b[1] === 2);
  check('texel 1 follows in texel order',
    packed.a[5] === 1 && packed.a[7] === 0 && packed.b[4] === 0.75 && packed.b[5] === 1);
  check('packing of nothing is null',
    M.packLayerMaterialTextures(new Float32Array(0), 0, 4) === null);
}

// --- predicate ---
{
  check('no layers -> no mask', M.layersHaveAnyMask([]) === false);
  check('maskless layer -> no mask', M.layersHaveAnyMask([{ mask: undefined }]) === false);
  check('masked layer -> mask', M.layersHaveAnyMask([{ mask: { kind: 'height', threshold: 0.5, invert: false } }]) === true);
}

// --- GLSL refactor ---
{
  const glsl = M.PBR.PBR_MATERIAL_GLSL;
  check('shade body takes the four fields as parameters',
    glsl.includes('vec3 kaloPbrShadeM(vec3 N, vec3 worldPos, vec3 lmBaseColor, float lmMetallic, float lmRoughness, float lmEnvIntensity)'));
  check('the stock shade delegates with the uniforms',
    glsl.includes('return kaloPbrShadeM(N, worldPos, uPbrBaseColor, uPbrMetallic, uPbrRoughness, uPbrEnvIntensity);'));
  check('layered apply selects per-particle values',
    M.PBR.PBR_POINTS_APPLY_LAYERMAT_GLSL.includes('vLayerMatOn > 0.5 ? vLayerBaseColor : uPbrBaseColor')
    && M.PBR.PBR_POINTS_APPLY_LAYERMAT_GLSL.includes('col = kaloPbrShadeM(pbrN, vWorldPos, lmBase, lmMetal, lmRough, lmEnv);'));
  check('stock apply is unchanged',
    M.PBR.PBR_POINTS_APPLY_GLSL.includes('col = kaloPbrShade(pbrN, vWorldPos);'));
}

// --- draw shader assembly ---
{
  const stockVert = M.buildDrawVert();
  const stockFrag = M.buildDrawFrag({ pbr: true });
  check('stock vertex has no layer-mat reads', !stockVert.includes('uLayerMatTexA') && !stockVert.includes('vLayerMatOn'));
  check('stock fragment has no layer-mat varyings', !stockFrag.includes('vLayerMatOn'));
  const lmVert = M.buildDrawVert({ layerMat: true });
  const lmFrag = M.buildDrawFrag({ pbr: true, layerMat: true });
  check('layerMat vertex declares the textures and fetches at particleUv',
    lmVert.includes('uniform sampler2D uLayerMatTexA;') && lmVert.includes('texture2D(uLayerMatTexA, particleUv)'));
  check('layerMat fragment declares varyings and uses the layered apply',
    lmFrag.includes('varying float vLayerMatOn;') && lmFrag.includes('kaloPbrShadeM(pbrN, vWorldPos, lmBase, lmMetal, lmRough, lmEnv)'));
}

// --- wiring pins ---
{
  const assets = readFileSync(join(ROOT, 'components/useGpgpuDrawAssets.ts'), 'utf8');
  check('variant predicate requires pbr + a mask',
    assets.includes('export function layerMatVariantOn') && assets.includes('layersHaveAnyMask(parseMaterialLayers('));
  const updates = readFileSync(join(ROOT, 'components/gpgpuVisualUpdates.ts'), 'utf8');
  check('visual updates sync the layer-mat uniforms',
    updates.includes('uLayerMatEnabled') && updates.includes('args.layerMatTextures'));
  const system = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  check('scene loop builds and passes the textures',
    system.includes('buildLayerMaterialTexturesFromSnapshot') && system.includes('layerMatTextures: layerMatTexRef.current'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
