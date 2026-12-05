// med10-cpu-nan.test.mjs — MED-10 (review S1 C-3 + C-4)
// dedicated test: the CPU boundary clamps recover from
// non-finite positions instead of NaN-ing the particle
// forever, and the DEM accumulator / quality ladder sanitize
// non-finite inputs instead of returning NaN forever.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med10-'));
writeFileSync(join(outDir, 'entry.ts'), [
  `export { createCpuParticleState, stepCpuParticles, buildCpuMorphData, resolveCpuParticleCount } from ${JSON.stringify(join(root, 'lib/cpuParticleSim.ts'))};`,
  `export { grainsDemAccumulate, grainsDemQualityStep, GRAINS_DEM_QUALITY_LADDER } from ${JSON.stringify(join(root, 'lib/gpgpuGrains.ts'))};`,
].join('\n'));
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: join(outDir, 'lib.mjs'), logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' } });
const L = await import(pathToFileURL(join(outDir, 'lib.mjs')).href);

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name} ${detail}`); }
}
const finite3 = (arr, i3) => Number.isFinite(arr[i3]) && Number.isFinite(arr[i3 + 1]) && Number.isFinite(arr[i3 + 2]);

const BASE = {
  layer1Enabled: true, layer1Count: 1200, layer1SourceCount: 1200,
  layer2Enabled: false, layer2Count: 0, layer3Enabled: false, layer3Count: 0,
  gpgpuEnabled: true, gpgpuCount: 4000, gpgpuSeed: 7,
  sphereRadius: 50, jitter: 0,
  gpgpuAttractorEnabled: true, gpgpuAttractorType: 'lorenz', gpgpuAttractorScale: 1, gpgpuAttractorStrength: 1,
  gpgpuTurbulence: 0, gpgpuCurlEnabled: false, gpgpuGravity: 0,
  gpgpuVortexEnabled: false, gpgpuVortexStrength: 0,
  gpgpuWindEnabled: false, gpgpuWindX: 0, gpgpuWindY: 0, gpgpuWindStrength: 0,
  gpgpuMorphEnabled: false, gpgpuMorphTarget: 'trefoil',
  gpgpuMorphStrength: 3.0, gpgpuMorphScale: 1.0, gpgpuMorphJitter: 0.05, gpgpuMorphOrbitSpeed: 0,
  gpgpuMorphSvgSource: '', gpgpuMorphObjSource: '', gpgpuMorphObjSampleMode: 'surface',
  gpgpuMorphObjNormalSpeed: 0,
  gpgpuMorphReplicaCount: 1, gpgpuMorphReplicaSpacing: 0.6, gpgpuMorphReplicaAxis: 'x',
  gpgpuMorphReplicaRotation: 0, gpgpuMorphReplicaScaleStep: 1, gpgpuMorphReplicaPhaseStep: 0,
  gpgpuMorphReplicaAgeStep: 0,
  gpgpuMorphTerrainAmplitude: 0.55, gpgpuMorphTerrainFrequency: 1.6, gpgpuMorphTerrainOctaves: 4, gpgpuMorphTerrainSeed: 0,
  gpgpuMorphPathMode: 'off', gpgpuMorphPathWriteOnStart: 0, gpgpuMorphPathWriteOnEnd: 1,
  gpgpuMorphPathTaper: 0, gpgpuMorphPathTaperShape: 'linear', gpgpuMorphPathSubpathMode: 'proportional',
  gpgpuMaskMode: 'off', gpgpuMaskMap: null, gpgpuMaskMapWidth: 0, gpgpuMaskMapHeight: 0,
  gpgpuMaskThreshold: 0.5, gpgpuMaskInvert: false,
  gpgpuAgeEnabled: false, gpgpuAgeMax: 8, gpgpuBounceRadius: 150,
  layer2TextMapText: 'TEXT', layer2TextMapFontFamily: 'Arial', layer2TextMapWeight: 700,
  layer2TextMapSize: 0.76, layer2TextMapPadding: 0.1, layer2TextMapInvert: false,
  layer2MediaLumaMap: [], layer2MediaMapWidth: 0, layer2MediaMapHeight: 0,
};

// ---- C-3 attractor safety net ----------------------------------------------
{
  const cfg = { ...BASE };
  const state = L.createCpuParticleState(cfg);
  state.pos[0] = 1e200; state.pos[1] = 1e200; state.pos[2] = 0;
  state.vel[0] = 0; state.vel[1] = 0; state.vel[2] = 0;
  L.stepCpuParticles(state, cfg, 1 / 60, 1 / 60);
  check('overflowed squares: the particle is finite after one step', finite3(state.pos, 0),
    `${state.pos[0]},${state.pos[1]},${state.pos[2]}`);
  const bound = state.attractorRenderDivisor * 2.6;
  const len = Math.hypot(state.pos[0], state.pos[1], state.pos[2]);
  check('overflowed squares: the particle is back inside the bound', len <= bound * 1.0001, `len=${len} bound=${bound}`);
  L.stepCpuParticles(state, cfg, 1 / 60, 2 / 60);
  check('the recovered particle stays finite on the next step', finite3(state.pos, 0));
}
{
  const cfg = { ...BASE };
  const state = L.createCpuParticleState(cfg);
  state.pos[0] = NaN; state.pos[1] = 0; state.pos[2] = 0;
  L.stepCpuParticles(state, cfg, 1 / 60, 1 / 60);
  check('a NaN position returns to the core instead of staying NaN', finite3(state.pos, 0),
    `${state.pos[0]},${state.pos[1]},${state.pos[2]}`);
}

// ---- C-3 morph containment sphere -------------------------------------------
{
  const cfg = { ...BASE, gpgpuAttractorEnabled: false, gpgpuMorphEnabled: true };
  const bake = L.buildCpuMorphData(cfg, L.resolveCpuParticleCount(cfg), {});
  const state = L.createCpuParticleState(cfg, null, bake.targets, bake.normals);
  check('the morph state is live for this case', state.morphTarget !== null);
  state.pos[0] = 1e200; state.pos[1] = 0; state.pos[2] = 0;
  state.vel[0] = 0; state.vel[1] = 0; state.vel[2] = 0;
  L.stepCpuParticles(state, cfg, 1 / 60, 1 / 60);
  check('morph containment: the particle is finite after one step', finite3(state.pos, 0),
    `${state.pos[0]},${state.pos[1]},${state.pos[2]}`);
  const len = Math.hypot(state.pos[0], state.pos[1], state.pos[2]);
  check('morph containment: the particle is inside the 1.3 sphere', len <= 1.3001, `len=${len}`);
}

// ---- C-4 accumulator ----------------------------------------------------------
{
  const a = L.grainsDemAccumulate(NaN, 1 / 60, 64);
  check('a NaN accumulator resets and the frame still counts', a.substeps === 64 && Number.isFinite(a.accumulator), JSON.stringify(a));
  const b = L.grainsDemAccumulate(0, NaN, 64);
  check('a NaN delta yields zero substeps and a finite accumulator', b.substeps === 0 && b.accumulator === 0, JSON.stringify(b));
  const c = L.grainsDemAccumulate(Infinity, Infinity, 64);
  check('infinite inputs stay finite', Number.isFinite(c.substeps) && Number.isFinite(c.accumulator), JSON.stringify(c));
  const d = L.grainsDemAccumulate(0, 1 / 60, 64);
  check('the normal 60fps case is unchanged', d.substeps === 64 && Math.abs(d.accumulator) < 1e-9);
  const e = L.grainsDemAccumulate(a.accumulator, 1 / 60, 64);
  check('the accumulator keeps working after a reset', e.substeps === 64 && Number.isFinite(e.accumulator));
}

// ---- C-4 quality ladder --------------------------------------------------------
{
  const ladder = L.GRAINS_DEM_QUALITY_LADDER;
  const a = L.grainsDemQualityStep(NaN, 100, 0, 64);
  check('a NaN ladder index resets to the top of the ladder', a.ladderIndex === 0 && a.maxSubsteps === Math.min(64, ladder[0]), JSON.stringify(a));
  const b = L.grainsDemQualityStep(0, NaN, NaN, 64);
  check('NaN ema and counter stay neutral', b.ladderIndex === 0 && b.framesPast === 0 && b.maxSubsteps === ladder[0], JSON.stringify(b));
  const c = L.grainsDemQualityStep(2, 5, 0, NaN);
  check('a NaN key cap falls back to the ladder value', c.maxSubsteps === ladder[2], JSON.stringify(c));
  const d = L.grainsDemQualityStep(0, 25, 44, 64);
  check('the normal hysteresis step is unchanged', d.ladderIndex === 1 && d.framesPast === 0 && d.maxSubsteps === Math.min(64, ladder[1]), JSON.stringify(d));
  const e = L.grainsDemQualityStep(a.ladderIndex, 100, a.framesPast, 64);
  check('the ladder keeps working after a reset', Number.isFinite(e.maxSubsteps) && Number.isFinite(e.ladderIndex));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
