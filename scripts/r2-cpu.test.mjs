// FIX-R2-MED-CPU (MED-15) dedicated test: a NaN dt must
// leave the state untouched; a normal dt still advances.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-cpu-entry.ts');
fs.writeFileSync(entry, `
export { createCpuParticleState, stepCpuParticles } from ${JSON.stringify(join(process.cwd(), 'lib/cpuParticleSim.ts'))};
`);
const out = join(tmpdir(), 'r2-cpu-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const cfg = {
  layer1Enabled: true, layer1Count: 120, layer1SourceCount: 120,
  layer2Enabled: false, layer2Count: 0, layer3Enabled: false, layer3Count: 0,
  gpgpuEnabled: true, gpgpuCount: 400, gpgpuSeed: 7,
  sphereRadius: 50, jitter: 0,
  gpgpuAttractorEnabled: false, gpgpuAttractorType: 'thomas', gpgpuAttractorScale: 1, gpgpuAttractorStrength: 1,
  gpgpuTurbulence: 0.3, gpgpuCurlEnabled: true, gpgpuCurlStrength: 0.8,
  gpgpuGravity: 0.2, gpgpuVortexEnabled: false, gpgpuVortexStrength: 0,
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

const state = M.createCpuParticleState(cfg, null);
const before = Float32Array.from(state.pos);
M.stepCpuParticles(state, cfg, NaN, 0);
let untouched = true;
for (let i = 0; i < before.length; i++) if (state.pos[i] !== before[i] || !Number.isFinite(state.pos[i])) untouched = false;
ok('NaN dt leaves every position untouched and finite', untouched);

M.stepCpuParticles(state, cfg, -1, 0);
let stillUntouched = true;
for (let i = 0; i < before.length; i++) if (state.pos[i] !== before[i]) stillUntouched = false;
ok('negative dt still early-returns', stillUntouched);

M.stepCpuParticles(state, cfg, 1 / 60, 0);
let moved = false, finite = true;
for (let i = 0; i < before.length; i++) { if (state.pos[i] !== before[i]) moved = true; if (!Number.isFinite(state.pos[i])) finite = false; }
ok('normal dt advances the state', moved);
ok('state stays finite after a normal step', finite);

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
