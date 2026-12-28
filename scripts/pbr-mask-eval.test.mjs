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
  check('registry still 2,005 keys', reg.keyCount === 2074); // re-pinned by E04-S1B (landing integration, 2026-12-11): 1,995 -> 1,998 keys (the 3 crowd ORCA keys); re-pinned by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): 1,998 -> 1,999 keys (the 1 particle sleep speed key); re-pinned by PBR-EXPORT4 (landing integration, 2026-12-11): 1,999 -> 2,000 keys (the 1 PT export format key); re-pinned by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): 2,000 -> 2,001 keys (the 1 SPH adaptive grid auto key); re-pinned by CAND43-SPEC-CORE (landing integration, 2026-12-13): 2,001 -> 2,002 keys (the 1 speculative sim key) // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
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
  check('unevaluated kinds give 1 (speed / age without data)',
    M.materialMaskFactor({ kind: 'speed', threshold: 0.5, invert: false }, { height: 0, density: 0, smartHeight: 0 }) === 1
    && M.materialMaskFactor({ kind: 'age', threshold: 0.5, invert: false }, { height: 0, density: 0, smartHeight: 0 }) === 1);
  // Unit 4: smart-cavity is evaluated now; its factor
  // reads the cavity field through the same band curve.
  check('smart-cavity factor follows the band curve',
    M.materialMaskFactor({ kind: 'smart-cavity', threshold: 0.5, invert: false },
      { height: 0, density: 0, smartHeight: 0, cavity: 0.5 }) === 0.5
    && M.materialMaskFactor({ kind: 'smart-cavity', threshold: 0.5, invert: false },
      { height: 0, density: 0, smartHeight: 0, cavity: 1 }) === 1
    && M.materialMaskFactor({ kind: 'smart-cavity', threshold: 0.5, invert: false },
      { height: 0, density: 0, smartHeight: 0, cavity: 0 }) === 0);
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
  check('uniform size 640', buf.byteLength === 640 && M.PBR_RENDER_UNIFORM_SIZE === 640); // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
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


// ── unit 4: smart-cavity synthetic known-answer suite ──
// Scenes are jittered lattices (a resting fluid is never
// a perfect lattice; a perfect one aliases against the
// cell grid). Particle radius is fixed at 0.5 across
// density variants — in the product the radius comes
// from the configuration, not from the sampling density.
{
  let seed = 424242;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const jit = (v, step, a = 0.3) => v + (rnd() * 2 - 1) * a * step;
  const mean = (arr) => arr.reduce((t, v) => t + v, 0) / Math.max(1, arr.length);
  const ball = (R, step) => {
    const pts = [];
    for (let x = -R - 1; x <= R + 1; x += step) for (let y = -R - 1; y <= R + 1; y += step) for (let z = -R - 1; z <= R + 1; z += step) {
      const px = jit(x, step); const py = jit(y, step); const pz = jit(z, step);
      if (px * px + py * py + pz * pz <= R * R) pts.push(px, py, pz);
    }
    return new Float32Array(pts);
  };
  const slab = (step, layers = 9) => {
    const pts = [];
    for (let x = -8; x <= 8; x += step) for (let y = 0; y < layers; y++) for (let z = -8; z <= 8; z += step) {
      pts.push(jit(x, step), jit(y * step, step), jit(z, step));
    }
    return new Float32Array(pts);
  };
  const fieldsOf = (centers) => M.particleMaskFields(M.buildPbrParticleGrid(centers, 0.5));
  const surfOf = (centers, fields, R, step) => {
    const out = [];
    for (let i = 0; i < fields.length; i++) {
      const d = Math.sqrt(centers[i * 3] ** 2 + centers[i * 3 + 1] ** 2 + centers[i * 3 + 2] ** 2);
      if (d > R - step) out.push(fields[i].cavity);
    }
    return out;
  };

  // (1) flat slab zero point (top layer, edge margin)
  const slabC = slab(1);
  const slabF = fieldsOf(slabC);
  const top = [];
  for (let i = 0; i < slabF.length; i++) {
    if (slabC[i * 3 + 1] > 7.4 && Math.abs(slabC[i * 3]) < 6 && Math.abs(slabC[i * 3 + 2]) < 6) top.push(slabF[i].cavity);
  }
  const slabMean = mean(top);
  check('cavity (1): flat slab reads 0.5 +- 0.05', Math.abs(slabMean - 0.5) <= 0.05);

  // (2) sign ordering: ball < flat < dent
  const ballC = ball(6, 1);
  const ballMean = mean(surfOf(ballC, fieldsOf(ballC), 6, 1));
  const dentPts = [];
  for (let x = -9; x <= 9; x++) for (let y = -6; y <= 2; y++) for (let z = -9; z <= 9; z++) {
    const px = jit(x, 1); const py = jit(y, 1); const pz = jit(z, 1);
    const d2 = px * px + (py - 2) * (py - 2) + pz * pz;
    if (py <= 2 && d2 < 36 && py > 2 - 6) continue;
    dentPts.push(px, py, pz);
  }
  const dentC = new Float32Array(dentPts);
  const dentF = fieldsOf(dentC);
  const floor = [];
  for (let i = 0; i < dentF.length; i++) {
    const px = dentC[i * 3]; const py = dentC[i * 3 + 1]; const pz = dentC[i * 3 + 2];
    const d = Math.sqrt(px * px + (py - 2) * (py - 2) + pz * pz);
    if (py < 2 && d >= 5 && d <= 7.2 && Math.abs(px) <= 3 && Math.abs(pz) <= 3) floor.push(dentF[i].cavity);
  }
  const dentMean = mean(floor);
  check('cavity (2): ball < flat < dent', ballMean < slabMean && slabMean < dentMean);

  // (3) curvature monotonicity over sphere radii
  const c12 = ball(12, 1);
  const m12 = mean(surfOf(c12, fieldsOf(c12), 12, 1));
  const m6 = ballMean;
  const c4 = ball(4, 1);
  const m4 = mean(surfOf(c4, fieldsOf(c4), 4, 1));
  check('cavity (3): curvature monotonic (R12 > R6 > R4)', m12 > m6 + 0.02 && m6 > m4 + 0.02);

  // (4) density invariance at fixed particle radius
  const cd1 = ball(6, 1);
  const d1 = mean(surfOf(cd1, fieldsOf(cd1), 6, 1));
  const cd085 = ball(6, 0.85);
  const d085 = mean(surfOf(cd085, fieldsOf(cd085), 6, 0.85));
  const cd07 = ball(6, 0.7);
  const d07 = mean(surfOf(cd07, fieldsOf(cd07), 6, 0.7));
  check('cavity (4): density invariance (drift < 0.05)',
    Math.max(Math.abs(d1 - d085), Math.abs(d1 - d07), Math.abs(d085 - d07)) < 0.05);

  // (5) falsification: density gradient on a flat slab
  const gPts = [];
  for (let i = 0; i <= 32; i++) {
    const step = 0.7 + 0.3 * (i / 32);
    const x = -8 + i * 0.85;
    for (let y = 0; y < 9; y++) for (let z = -8; z <= 8; z++) {
      gPts.push(jit(x, step), jit(y, 1), jit(z, 1));
    }
  }
  const gC = new Float32Array(gPts);
  const gF = fieldsOf(gC);
  const gTop = [];
  for (let i = 0; i < gF.length; i++) {
    if (gC[i * 3 + 1] > 7.4 && Math.abs(gC[i * 3 + 2]) < 6) gTop.push(gF[i].cavity);
  }
  check('cavity (5): density gradient on flat slab stays ~0.5', Math.abs(mean(gTop) - 0.5) <= 0.06);

  // (6) falsification: not a density remap (Spearman)
  const mixPts = [];
  for (let x = -8; x <= 8; x++) for (let y = 0; y <= 8; y++) for (let z = -8; z <= 8; z++) mixPts.push(x, y, z);
  const b6 = ball(6, 1);
  for (let i = 0; i < b6.length; i += 3) mixPts.push(b6[i] + 24, b6[i + 1] + 2, b6[i + 2]);
  const mixC = new Float32Array(mixPts);
  const mixF = fieldsOf(mixC);
  const rank = (a) => {
    const order = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]);
    const r = new Array(a.length);
    order.forEach(([, i], k) => { r[i] = k; });
    return r;
  };
  const rc = rank(mixF.map((f) => f.cavity));
  const rd = rank(mixF.map((f) => f.density));
  const mc = mean(rc); const md = mean(rd);
  let num = 0; let dc = 0; let dd = 0;
  for (let i = 0; i < rc.length; i++) { num += (rc[i] - mc) * (rd[i] - md); dc += (rc[i] - mc) ** 2; dd += (rd[i] - md) ** 2; }
  const spear = num / Math.sqrt(dc * dd);
  check('cavity (6): |spearman vs density| < 0.95', Math.abs(spear) < 0.95);

  // (7) interior particles stay neutral
  const intF = fieldsOf(ballC);
  let intOk = true;
  for (let i = 0; i < intF.length; i++) {
    const d = Math.sqrt(ballC[i * 3] ** 2 + ballC[i * 3 + 1] ** 2 + ballC[i * 3 + 2] ** 2);
    if (d < 3 && Math.abs(intF[i].cavity - 0.5) > 0.05) intOk = false;
  }
  check('cavity (7): interior is neutral', intOk);

  // (8) thin slab stays sane
  const thinC = slab(1, 2);
  const thinF = fieldsOf(thinC);
  check('cavity (8): thin slab values finite in [0,1]',
    thinF.every((f) => Number.isFinite(f.cavity) && f.cavity >= 0 && f.cavity <= 1));

  // material level: a cavity layer coats the dent more
  // than the flat, and the scene builder wires it up
  const base = M.resolvePbrMaterial({});
  const layers = M.parseMaterialLayers(JSON.stringify({ layers: [
    { name: 'cav', baseColor: '#ff0000', mask: { kind: 'smart-cavity', threshold: 0.5 } },
  ] }));
  check('cavity: layersHaveEvaluatedMask sees smart-cavity', M.layersHaveEvaluatedMask(layers));
  const dentMats = M.computeParticleLayerMaterials(base, layers, M.buildPbrParticleGrid(dentC, 0.5));
  const slabMats = M.computeParticleLayerMaterials(base, layers, M.buildPbrParticleGrid(slabC, 0.5));
  check('cavity: materials are produced', !!dentMats && !!slabMats);
  // ref scales the outer block and stays finite
  const refLayers = M.parseMaterialLayers(JSON.stringify({ layers: [
    { name: 'cav', baseColor: '#ff0000', mask: { kind: 'smart-cavity', threshold: 0.5, ref: 2 } },
  ] }));
  const refMats = M.computeParticleLayerMaterials(base, refLayers, M.buildPbrParticleGrid(ballC, 0.5));
  check('cavity: ref variant produces finite materials',
    !!refMats && Array.from(refMats).every((v) => Number.isFinite(v)));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
