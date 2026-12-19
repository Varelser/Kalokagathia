// #425 REVIEW2B-S1 residual E-3 — cpuShapeSignature must
// carry the Voronoi fracture bake input. buildCpuMorphData
// passes fractureOptionFromConfig(config) to the shared
// bake, but the signature never carried the fracture keys
// (FIX-S1-E3 covered terrain / scatter / mask only), so
// changing the fracture settings alone never rebuilt the
// baked shape. The fracture family joins as a gated suffix
// block in the same convention as the terrain / scatter /
// mask blocks (the REVIEW2B-S1 manifest's stated form), so
// configs with fracture off keep the legacy signature
// string.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'r2b-s1e3-')), 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export { cpuShapeSignature, buildCpuMorphData, resolveCpuParticleCount } from './lib/cpuParticleSim.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { cpuShapeSignature, buildCpuMorphData, resolveCpuParticleCount } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

const BASE = {
  layer1Enabled: true, layer1Count: 1200, layer1SourceCount: 1200,
  layer2Enabled: false, layer2Count: 0, layer3Enabled: false, layer3Count: 0,
  gpgpuEnabled: true, gpgpuCount: 4000, gpgpuSeed: 7,
  sphereRadius: 50, jitter: 0,
  gpgpuAttractorEnabled: false, gpgpuAttractorType: 'thomas', gpgpuAttractorScale: 1, gpgpuAttractorStrength: 1,
  gpgpuTurbulence: 0.3, gpgpuCurlEnabled: true, gpgpuCurlStrength: 0.8,
  gpgpuGravity: 0.2, gpgpuVortexEnabled: false, gpgpuVortexStrength: 0,
  gpgpuWindEnabled: false, gpgpuWindX: 0, gpgpuWindY: 0, gpgpuWindStrength: 0,
  gpgpuMorphEnabled: true, gpgpuMorphTarget: 'trefoil',
  gpgpuMorphStrength: 3.0, gpgpuMorphScale: 1.0, gpgpuMorphJitter: 0.05, gpgpuMorphOrbitSpeed: 0,
  gpgpuMorphSvgSource: '', gpgpuMorphObjSource: '', gpgpuMorphObjSampleMode: 'surface',
  gpgpuMorphObjNormalSpeed: 0,
  gpgpuMorphReplicaCount: 1, gpgpuMorphReplicaSpacing: 0.6, gpgpuMorphReplicaAxis: 'x',
  gpgpuMorphReplicaRotation: 0, gpgpuMorphReplicaScaleStep: 1, gpgpuMorphReplicaPhaseStep: 0,
  gpgpuMorphReplicaAgeStep: 0,
  gpgpuMorphTerrainAmplitude: 0.55, gpgpuMorphTerrainFrequency: 1.6, gpgpuMorphTerrainOctaves: 4, gpgpuMorphTerrainSeed: 0,
  gpgpuMorphTerrainKind: 'fbm', gpgpuMorphTerrainTerraceSteps: 0,
  gpgpuMorphTerrainErosionDroplets: 0, gpgpuMorphTerrainErosionSeed: 0, gpgpuMorphTerrainErosionWater: 0,
  gpgpuMorphTerrainErosionThermal: 0, gpgpuMorphTerrainErosionThermalPasses: 0, gpgpuMorphTerrainErosionTalus: 0,
  gpgpuMorphTerrainErosionDeposit: 0,
  gpgpuMorphTerrainErosionMaskMode: 'off', gpgpuMorphTerrainErosionMaskStrength: 0, gpgpuMorphTerrainErosionMaskInvert: false,
  gpgpuMorphTerrainErosionMaskLow: 0, gpgpuMorphTerrainErosionMaskHigh: 1,
  gpgpuMorphTerrainErosionMaskImageGrid: [], gpgpuMorphTerrainErosionMaskDrawnGrid: [],
  gpgpuTerrainMeshTunnel: false,
  gpgpuMorphScatterEnabled: false, gpgpuMorphScatterDensity: 0, gpgpuMorphScatterHeightMin: 0, gpgpuMorphScatterHeightMax: 1,
  gpgpuMorphScatterSlopeMax: 1, gpgpuMorphScatterAlignNormal: 0, gpgpuMorphScatterSpecies: '',
  gpgpuMorphScatterScaleRandom: 0, gpgpuMorphScatterRotRandom: 0, gpgpuMorphScatterBend: 0,
  gpgpuPcgGraphEnabled: false, gpgpuPcgGraphData: '',
  gpgpuMorphPathMode: 'off', gpgpuMorphPathWriteOnStart: 0, gpgpuMorphPathWriteOnEnd: 1,
  gpgpuMorphPathTaper: 0, gpgpuMorphPathTaperShape: 'linear', gpgpuMorphPathSubpathMode: 'proportional',
  gpgpuMorphPathOffset: 0,
  gpgpuMorphTextOnPathGlyphScale: 1, gpgpuMorphTextOnPathGlyphRotate: 0, gpgpuMorphTextOnPathGlyphFade: 0,
  gpgpuMorphContourSource: '', gpgpuMorphContourThreshold: 0.5,
  gpgpuMorphDisperseAmount: 0, gpgpuMorphDisperseDirection: 0,
  gpgpuMorphTwistAmount: 0, gpgpuMorphTwistAxis: 'y',
  gpgpuMorphFractalAmount: 0, gpgpuMorphFractalFrequency: 1, gpgpuMorphFractalEvolution: 0,
  gpgpuMorphStampSpacing: 0, gpgpuMorphStampSize: 1, gpgpuMorphStampShape: 'circle', gpgpuMorphStampAlign: 0,
  gpgpuMorphPolygonSides: 0,
  gpgpuMorphFractureEnabled: false, gpgpuMorphFractureCells: 12, gpgpuMorphFractureSeed: 1, gpgpuMorphFractureGap: 0.25,
  gpgpuMaskMode: 'off', gpgpuMaskMap: [], gpgpuMaskMapWidth: 0, gpgpuMaskMapHeight: 0,
  gpgpuMaskThreshold: 0.5, gpgpuMaskInvert: false,
  gpgpuAgeEnabled: false, gpgpuAgeMax: 8, gpgpuBounceRadius: 150,
  layer1LineJitter: 0, layer1LineJitterPaths: null,
  layer2TextMapText: 'TEXT', layer2TextMapFontFamily: 'Arial', layer2TextMapWeight: 700,
  layer2TextMapSize: 0.76, layer2TextMapPadding: 0.1, layer2TextMapInvert: false,
  layer2TextMapVertical: false,
  layer2MediaLumaMap: [], layer2MediaMapWidth: 0, layer2MediaMapHeight: 0,
};
const sig = (cfg) => cpuShapeSignature(cfg);
const differs = (a, b, name) => ok(sig(a) !== sig(b), name, 'signatures equal');
const same = (a, b, name) => ok(sig(a) === sig(b), name, 'signatures differ');

// Legacy preservation: fracture off (the product default)
// carries no fracture block, and the fracture keys are
// ignored entirely while the family is off -- the legacy
// signature string is untouched.
{
  const s = sig(BASE);
  ok(!s.includes('|fracture:'), 'fracture-off signature carries no fracture block');
  same(BASE, { ...BASE, gpgpuMorphFractureCells: 99 }, 'cells ignored while fracture is off');
  same(BASE, { ...BASE, gpgpuMorphFractureSeed: 42 }, 'seed ignored while fracture is off');
  same(BASE, { ...BASE, gpgpuMorphFractureGap: 0.9 }, 'gap ignored while fracture is off');
  same(
    { ...BASE, gpgpuMorphEnabled: false, gpgpuMorphFractureEnabled: true },
    { ...BASE, gpgpuMorphEnabled: false, gpgpuMorphFractureEnabled: true, gpgpuMorphFractureCells: 99 },
    'morph-off configs ignore fracture keys entirely');
}

// Fracture family (gate: morph active + fracture enabled).
{
  const f = { ...BASE, gpgpuMorphFractureEnabled: true };
  ok(sig(f).includes('|fracture:12,1,0.25'), 'fracture on adds the block with the default option', sig(f));
  differs(f, { ...f, gpgpuMorphFractureCells: 24 }, 'cells change the signature');
  differs(f, { ...f, gpgpuMorphFractureSeed: 2 }, 'seed changes the signature');
  differs(f, { ...f, gpgpuMorphFractureGap: 0.5 }, 'gap changes the signature');
  differs(f, BASE, 'enabling fracture changes the signature');
  // The block carries the config keys verbatim, in the
  // same convention as the other family blocks: a raw
  // spelling change is a signature change (the bake-side
  // normalisation in fractureOptionFromConfig is not
  // mirrored here).
  ok(sig({ ...f, gpgpuMorphFractureCells: 12.9 }).includes('|fracture:12.9,1,0.25'), 'cells are carried verbatim', sig({ ...f, gpgpuMorphFractureCells: 12.9 }));
  // The keys are real bake inputs: the fracture settings
  // alone change the baked targets.
  const count = resolveCpuParticleCount(f);
  const off = buildCpuMorphData(BASE, count, {});
  const on = buildCpuMorphData(f, count, {});
  let maxD = 0;
  for (let i = 0; i < off.targets.length; i++) maxD = Math.max(maxD, Math.abs(off.targets[i] - on.targets[i]));
  ok(maxD > 0, 'enabling fracture changes the baked targets', `maxD=${maxD}`);
  const more = buildCpuMorphData({ ...f, gpgpuMorphFractureCells: 48 }, count, {});
  let maxD2 = 0;
  for (let i = 0; i < on.targets.length; i++) maxD2 = Math.max(maxD2, Math.abs(on.targets[i] - more.targets[i]));
  ok(maxD2 > 0, 'fracture cells change the baked targets', `maxD2=${maxD2}`);
}

// Coexistence: the fracture block composes with the other
// gated blocks (here the terrain family) without disturbing
// them.
{
  const t = { ...BASE, gpgpuMorphTarget: 'terrain', gpgpuMorphFractureEnabled: true };
  ok(sig(t).includes('|terrain2:') && sig(t).includes('|fracture:'), 'fracture block coexists with the terrain2 block');
  differs(t, { ...t, gpgpuMorphFractureSeed: 5 }, 'seed changes the signature alongside terrain');
}

console.log(`review2b-s1-e3-fracture: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
