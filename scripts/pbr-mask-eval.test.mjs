/**
 * Mask evaluation (unit 1) dedicated checks: the CPU
 * evaluation core (factors, field extraction, fold
 * equivalence), the scene builder wiring, the uniform
 * switch, and the WGSL pins. Run: node
 * scripts/pbr-mask-eval.test.mjs — exits non-zero on any
 * failure.
 */
import { build } from 'esbuild';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.pbr-mask-eval-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.pbr-mask-eval-bundle.mjs');
writeFileSync(ENTRY, `
export { composeMaterialLayers, parseMaterialLayers, serializeMaterialLayers, resolveLayeredPbrMaterialParts } from ${JSON.stringify(join(ROOT, 'lib/gpgpuMaterialLayers.ts'))};
export { materialMaskFactor, particleMaskFields, computeParticleLayerMaterials, layersHaveEvaluatedMask, MASK_BAND, PARTICLE_MATERIAL_FLOATS } from ${JSON.stringify(join(ROOT, 'lib/gpgpuMaterialLayerMasks.ts'))};
export { resolvePbrMaterial } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrMaterial.ts'))};
export { buildPbrParticleGrid, pbrRenderSceneFromConfig, buildPbrRenderUniformData, resolvePbrRenderParams, PBR_RENDER_COMPUTE_WGSL, PBR_RENDER_UNIFORM_SIZE } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrRender.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent' });
rmSync(ENTRY, { force: true });
const M = await import(pathToFileURL(BUNDLE).href);


let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failures++;
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

// ── registry untouched (no new keys in this unit) ──────
{
  const reg = JSON.parse(readFileSync('lib/keyRegistry/key_registry.json', 'utf8'));
  check('registry still 1,999 keys', reg.keyCount === 1999); // re-pinned by E04-S1B (landing integration, 2026-12-11): 1,995 -> 1,998 keys (the 3 crowd ORCA keys); re-pinned by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): 1,998 -> 1,999 keys (the 1 particle sleep speed key)
}

// ── mask factor curve ──────────────────────────────────
{
  const f = (v, extra = {}) => M.materialMaskFactor(
    { kind: 'height', threshold: 0.5, invert: false, ...extra }, { height: v, density: 0, smartHeight: 0 });
  check('factor 0 below the band', f(0) === 0 && f(0.3) === 0);
  check('factor 1 above the band', f(0.7) === 1 && f(1) === 1);
  check('factor 0.5 at the threshold', near(f(0.5), 0.5, 1e-9));
  check('factor smooth mid-band (smoothstep 0.25)', near(f(0.4375), 0.15625, 1e-9));
  check('invert flips', near(M.materialMaskFactor(
    { kind: 'height', threshold: 0.5, invert: true }, { height: 1, density: 0, smartHeight: 0 }), 0, 1e-9));
  check('unevaluated kinds give 1 (speed / age / smart-cavity)',
    M.materialMaskFactor({ kind: 'speed', threshold: 0.5, invert: false }, { height: 0, density: 0, smartHeight: 0 }) === 1
    && M.materialMaskFactor({ kind: 'smart-cavity', threshold: 0.5, invert: false }, { height: 0, density: 0, smartHeight: 0 }) === 1);
  check('band constant is 0.125', M.MASK_BAND === 0.125);
}

// ── fold equivalence ───────────────────────────────────
{
  const base = M.resolvePbrMaterial({});
  const layers = M.parseMaterialLayers(JSON.stringify({ layers: [
    { name: 'coat', baseColor: '#ff0000', metallic: 0.5, mask: { kind: 'height', threshold: 0.5 } },
    { name: 'plain', roughness: 0.2 },
  ] }));
  const flat = M.composeMaterialLayers(base, layers).params;
  const scaled1 = M.composeMaterialLayers(base, layers, () => 1).params;
  check('weightScale () => 1 reproduces the flat fold',
    JSON.stringify(flat) === JSON.stringify(scaled1));
  const scaled0 = M.composeMaterialLayers(base, layers, (l) => (l.mask ? 0 : 1)).params;
  const noMasked = M.composeMaterialLayers(base, [layers[1]]).params;
  check('weightScale 0 for the masked layer equals dropping it',
    JSON.stringify(scaled0) === JSON.stringify(noMasked));
}

// ── field extraction on a synthetic grid ───────────────
{
  // a 5-particle cluster low, one lone particle high
  const centers = new Float32Array([
    0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0, 0, 0.1, 0.1, 0.1, 0.1,
    0, 10, 0,
  ]);
  const grid = M.buildPbrParticleGrid(centers, 0.05);
  const fields = M.particleMaskFields(grid);
  check('height: cluster at 0, lone at 1',
    fields[0].height === 0 && fields[5].height === 1);
  check('density proxy: cluster above lone',
    fields[0].density === 1 && fields[5].density === 0);
  check('smart-height: lone particle degenerate -> 0.5', fields[5].smartHeight === 0.5);
  check('packing width is 6', M.PARTICLE_MATERIAL_FLOATS === 6);
}

// ── per-particle materials ─────────────────────────────
{
  const centers = new Float32Array([0, 0, 0, 0, 10, 0]);
  const grid = M.buildPbrParticleGrid(centers, 0.05);
  const base = M.resolvePbrMaterial({});
  const layers = M.parseMaterialLayers(JSON.stringify({ layers: [
    { name: 'coat', baseColor: '#ff0000', mask: { kind: 'height', threshold: 0.5 } },
  ] }));
  const mats = M.computeParticleLayerMaterials(base, layers, grid);
  check('materials produced for a masked doc', !!mats && mats.length === 12);
  const flat = M.composeMaterialLayers(base, layers).params;
  // top particle (factor 1) equals the flat fold
  check('top particle equals the flat fold',
    near(mats[6], flat.baseColor[0]) && near(mats[7], flat.baseColor[1]) && near(mats[8], flat.baseColor[2]));
  // bottom particle (factor 0) equals the base
  check('bottom particle equals the base material',
    near(mats[0], base.baseColor[0]) && near(mats[1], base.baseColor[1]) && near(mats[2], base.baseColor[2]));
  const noMask = M.parseMaterialLayers(JSON.stringify({ layers: [{ name: 'plain', baseColor: '#00ff00' }] }));
  check('no evaluated mask -> null', M.computeParticleLayerMaterials(base, noMask, grid) === null);
  check('layersHaveEvaluatedMask', M.layersHaveEvaluatedMask(layers) && !M.layersHaveEvaluatedMask(noMask));
}

// ── scene builder + uniform switch ─────────────────────
{
  const cam = { camera: { pos: [0, 8.85, 26], target: [0, 6.85, 0], focal: 3.1152, focusDist: 26 } };
  const centers = new Float32Array([0, 0, 0, 0, 10, 0]);
  const grid = M.buildPbrParticleGrid(centers, 0.05);
  const doc = M.serializeMaterialLayers([
    { name: 'coat', baseColor: '#ff0000', mask: { kind: 'height', threshold: 0.5 } },
  ]);
  const scene = M.pbrRenderSceneFromConfig({ gpgpuMaterialLayers: doc }, { ...cam, particles: grid, mesh: null });
  check('scene carries layerMats', !!scene.layerMats && scene.layerMats.length === 12);
  const plain = M.pbrRenderSceneFromConfig({}, { ...cam, particles: grid, mesh: null });
  check('scene without a doc has no layerMats', !plain.layerMats);
  const params = M.resolvePbrRenderParams({});
  const buf = M.buildPbrRenderUniformData(scene, params, 0, 64, 64);
  const u32 = new Uint32Array(buf);
  check('uniform size 560', buf.byteLength === 560 && M.PBR_RENDER_UNIFORM_SIZE === 560);
  check('layerMask switch on for the masked scene', u32[136] === 1);
  const buf2 = M.buildPbrRenderUniformData(plain, params, 0, 64, 64);
  check('layerMask switch off otherwise', new Uint32Array(buf2)[136] === 0);
}

// ── WGSL pins ──────────────────────────────────────────
{
  const w = M.PBR_RENDER_COMPUTE_WGSL;
  check('WGSL declares binding 17', w.includes('@binding(17) var layerMats: texture_2d<f32>'));
  check('WGSL struct carries layerMask', w.includes('layerMask: u32'));
  check('WGSL override is gated on the switch + particle hit',
    w.includes('u.layerMask == 1u && hitIdx >= 0.0'));
  check('WGSL reads both texels', w.includes('kaloPtLayerMat(lpi, 0u)') && w.includes('kaloPtLayerMat(lpi, 1u)'));
}

// ── unit 2: descriptor ref ─────────────────────────────
{
  const layers = M.parseMaterialLayers(JSON.stringify({ layers: [
    { name: 'fast', baseColor: '#ff0000', mask: { kind: 'speed', threshold: 0.5, ref: 2.5 } },
  ] }));
  check('ref parsed from the document', layers[0].mask.ref === 2.5);
  const round = M.parseMaterialLayers(M.serializeMaterialLayers(layers));
  check('ref survives the serialize round trip', round[0].mask.ref === 2.5);
  const bad = M.parseMaterialLayers(JSON.stringify({ layers: [
    { name: 'bad', mask: { kind: 'speed', threshold: 0.5, ref: -3 } },
    { name: 'bad2', mask: { kind: 'age', threshold: 0.5, ref: 'x' } },
  ] }));
  check('non-positive / non-numeric ref is dropped', bad[0].mask.ref === undefined && bad[1].mask.ref === undefined);
}

// ── unit 2: speed / age fields and factors ─────────────
{
  const centers = new Float32Array([0, 0, 0, 5, 0, 0, 10, 0, 0]);
  const speeds = new Float32Array([0, 5, 10]);
  const ages = new Float32Array([0, 2, 4]);
  const grid = M.buildPbrParticleGrid(centers, 0.05, { speeds, ages });
  check('grid carries speeds and ages', grid.speeds === speeds && grid.ages === ages);
  const fields = M.particleMaskFields(grid);
  check('speed normalized by the cloud max', fields[2].speed === 1 && fields[0].speed === 0 && fields[1].hasSpeed === true);
  check('age normalized by the cloud max', fields[2].age === 1 && fields[1].age === 0.5 && fields[0].hasAge === true);
  const mask = { kind: 'speed', threshold: 0.5, invert: false };
  check('speed factor: fastest 1, slowest 0',
    M.materialMaskFactor(mask, fields[2]) === 1 && M.materialMaskFactor(mask, fields[0]) === 0);
  const maskRef = { kind: 'speed', threshold: 0.5, invert: false, ref: 20 };
  check('ref divides the raw value (10/20 = 0.5 -> factor 0.5)',
    near(M.materialMaskFactor(maskRef, fields[2]), 0.5));
  const bare = M.buildPbrParticleGrid(centers, 0.05);
  const bareFields = M.particleMaskFields(bare);
  check('no data -> speed and age factors stay 1',
    M.materialMaskFactor(mask, bareFields[0]) === 1
    && M.materialMaskFactor({ kind: 'age', threshold: 0.5, invert: false }, bareFields[0]) === 1);
  const short = M.buildPbrParticleGrid(centers, 0.05, { speeds: new Float32Array([1]) });
  check('a short speeds array is ignored', short.speeds === undefined);
}

// ── unit 2: per-particle materials via speed / age ─────
{
  const centers = new Float32Array([0, 0, 0, 10, 0, 0]);
  const base = M.resolvePbrMaterial({});
  const speedLayers = M.parseMaterialLayers(JSON.stringify({ layers: [
    { name: 'fast', baseColor: '#ff0000', mask: { kind: 'speed', threshold: 0.5 } },
  ] }));
  const noData = M.buildPbrParticleGrid(centers, 0.05);
  check('speed mask without data -> null (flat behaviour)',
    M.computeParticleLayerMaterials(base, speedLayers, noData) === null);
  const withData = M.buildPbrParticleGrid(centers, 0.05, { speeds: new Float32Array([0, 8]) });
  const mats = M.computeParticleLayerMaterials(base, speedLayers, withData);
  const flat = M.composeMaterialLayers(base, speedLayers).params;
  check('fast particle equals the flat fold',
    !!mats && near(mats[6], flat.baseColor[0]) && near(mats[8], flat.baseColor[2]));
  check('slow particle equals the base material',
    !!mats && near(mats[0], base.baseColor[0]) && near(mats[2], base.baseColor[2]));
  const ageLayers = M.parseMaterialLayers(JSON.stringify({ layers: [
    { name: 'old', baseColor: '#0000ff', mask: { kind: 'age', threshold: 0.5, ref: 4 } },
  ] }));
  const ageGrid = M.buildPbrParticleGrid(centers, 0.05, { ages: new Float32Array([0, 4]) });
  const ageMats = M.computeParticleLayerMaterials(base, ageLayers, ageGrid);
  const ageFlat = M.composeMaterialLayers(base, ageLayers).params;
  check('oldest particle (age == ref) equals the flat fold',
    !!ageMats && near(ageMats[6], ageFlat.baseColor[0]) && near(ageMats[8], ageFlat.baseColor[2]));
}

// ── unit 2: scene builder wiring ───────────────────────
{
  const cam = { camera: { pos: [0, 8.85, 26], target: [0, 6.85, 0], focal: 3.1152, focusDist: 26 } };
  const centers = new Float32Array([0, 0, 0, 10, 0, 0]);
  const doc = M.serializeMaterialLayers([
    { name: 'fast', baseColor: '#ff0000', mask: { kind: 'speed', threshold: 0.5 } },
  ]);
  const withData = M.buildPbrParticleGrid(centers, 0.05, { speeds: new Float32Array([0, 8]) });
  const scene = M.pbrRenderSceneFromConfig({ gpgpuMaterialLayers: doc }, { ...cam, particles: withData, mesh: null });
  check('scene carries layerMats when speed data exists', !!scene.layerMats);
  const noData = M.buildPbrParticleGrid(centers, 0.05);
  const scene2 = M.pbrRenderSceneFromConfig({ gpgpuMaterialLayers: doc }, { ...cam, particles: noData, mesh: null });
  check('scene has no layerMats when speed data is absent', !scene2.layerMats);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
