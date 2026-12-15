// FIX-S1-E3 — cpuShapeSignature must carry every bake
// input buildCpuMorphData reads. The terrain kind /
// terrace / erosion family, the scatter family (with the
// PCG graph) and the mask family were missing, so
// changing them alone never rebuilt the baked shape.
// Each family joins as a gated suffix block, so configs
// that use none of them keep the legacy signature string.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix-e3-')), 'bundle.mjs');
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

// Legacy preservation: a plain morph config carries none
// of the new blocks.
{
  const s = sig(BASE);
  ok(!s.includes('|terrain2:') && !s.includes('|scatter:') && !s.includes('|mask:'), 'legacy morph signature carries no new blocks');
  ok(sig({ ...BASE, gpgpuMorphEnabled: false }) === sig({ ...BASE, gpgpuMorphEnabled: false, gpgpuMorphTerrainKind: 'ridge' }), 'morph-off configs ignore terrain keys entirely');
}

// Terrain family (gate: morph target is terrain).
{
  const t = { ...BASE, gpgpuMorphTarget: 'terrain' };
  ok(sig(t).includes('|terrain2:'), 'terrain target adds the terrain2 block');
  differs(t, { ...t, gpgpuMorphTerrainKind: 'ridge' }, 'terrain kind changes the signature');
  differs(t, { ...t, gpgpuMorphTerrainTerraceSteps: 5 }, 'terrace steps change the signature');
  differs(t, { ...t, gpgpuMorphTerrainErosionDroplets: 2000 }, 'erosion droplets change the signature');
  differs(t, { ...t, gpgpuMorphTerrainErosionSeed: 9 }, 'erosion seed changes the signature');
  differs(t, { ...t, gpgpuMorphTerrainErosionMaskMode: 'image', gpgpuMorphTerrainErosionMaskImageGrid: [0.1, 0.9, 0.4] }, 'erosion mask grid changes the signature');
  differs(t, { ...t, gpgpuTerrainMeshTunnel: true }, 'terrain mesh tunnel changes the signature');
  // The key is a real bake input: kind alone changes the
  // baked targets.
  const count = resolveCpuParticleCount(t);
  const a = buildCpuMorphData(t, count, {});
  const b = buildCpuMorphData({ ...t, gpgpuMorphTerrainKind: 'ridge' }, count, {});
  let maxD = 0;
  for (let i = 0; i < a.targets.length; i++) maxD = Math.max(maxD, Math.abs(a.targets[i] - b.targets[i]));
  ok(maxD > 0, 'terrain kind changes the baked targets', `maxD=${maxD}`);
}

// Scatter family (gate: scatter enabled).
{
  const s = { ...BASE, gpgpuMorphScatterEnabled: true };
  ok(sig(s).includes('|scatter:'), 'scatter on adds the scatter block');
  differs(s, { ...s, gpgpuMorphScatterDensity: 0.5 }, 'scatter density changes the signature');
  differs(s, { ...s, gpgpuMorphScatterBend: 0.3 }, 'scatter bend changes the signature');
  differs(s, { ...s, gpgpuPcgGraphEnabled: true, gpgpuPcgGraphData: '{"nodes":[]}' }, 'PCG graph changes the signature');
}

// Mask family (gate: mask mode on with a map present).
{
  const m = { ...BASE, gpgpuMaskMode: 'luma', gpgpuMaskMap: [0.2, 0.8], gpgpuMaskMapWidth: 2, gpgpuMaskMapHeight: 1 };
  ok(sig(m).includes('|mask:'), 'mask on adds the mask block');
  differs(m, { ...m, gpgpuMaskThreshold: 0.7 }, 'mask threshold changes the signature');
  differs(m, { ...m, gpgpuMaskMap: [0.2, 0.3] }, 'mask map content changes the signature');
  differs(m, { ...m, gpgpuMaskInvert: true }, 'mask invert changes the signature');
}

console.log(`fix-s1-e3: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
