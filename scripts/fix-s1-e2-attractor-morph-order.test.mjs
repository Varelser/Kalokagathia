// FIX-S1-E2 — in attractor mode the morph relaxation and
// the OBJ normal kick must run BEFORE the position
// integration (the free-flight branch's order). They used
// to run after it: in the spread / frame space modes the
// next frame's loop head overwrites the velocity outright,
// so the morph never moved a particle at all, and in
// legacy / ring it landed a frame late.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix-e2-')), 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export { createCpuParticleState, stepCpuParticles, buildCpuMorphData, resolveCpuParticleCount } from './lib/cpuParticleSim.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { createCpuParticleState, stepCpuParticles, buildCpuMorphData, resolveCpuParticleCount } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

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
const runSteps = (state, cfg, steps, dt = 1 / 60) => {
  let t = 0;
  for (let s = 0; s < steps; s++) { t += dt; stepCpuParticles(state, cfg, dt, t); }
  return state;
};
const convergence = (spaceMode) => {
  const morphCfg = { ...BASE, gpgpuMorphEnabled: true, gpgpuAttractorSpaceMode: spaceMode };
  const count = resolveCpuParticleCount(morphCfg);
  const bake = buildCpuMorphData(morphCfg, count, {});
  const dist = (state) => {
    const div = state.attractorRenderDivisor;
    let sum = 0;
    for (let i = 0; i < state.count; i++) {
      sum += Math.hypot(
        state.pos[i * 3] / div - bake.targets[i * 4],
        state.pos[i * 3 + 1] / div - bake.targets[i * 4 + 1],
        state.pos[i * 3 + 2] / div - bake.targets[i * 4 + 2],
      );
    }
    return sum / state.count;
  };
  const withMorph = createCpuParticleState(morphCfg, null, bake.targets, bake.normals);
  const control = createCpuParticleState({ ...morphCfg, gpgpuMorphEnabled: false }, null, null, null);
  runSteps(withMorph, morphCfg, 300);
  runSteps(control, { ...morphCfg, gpgpuMorphEnabled: false }, 300);
  return { dM: dist(withMorph), dC: dist(control) };
};

// The dead case: spread mode overwrites the velocity at
// the loop head, so a post-integration morph never lands
// (pre-fix, the morph and control trajectories were
// bit-identical). After the fix the morph lands in the
// same frame. The long-run margin is smaller than
// legacy's: the attractor field re-injects its full
// velocity every frame, so the relaxation reaches an
// equilibrium against it — the same single-pass blend
// the velocity shader applies.
{
  const { dM, dC } = convergence('spread');
  ok(dM < dC * 0.95, 'spread mode: morph pulls particles onto targets', `morph=${dM.toFixed(4)} control=${dC.toFixed(4)}`);
  const morphCfg = { ...BASE, gpgpuMorphEnabled: true, gpgpuAttractorSpaceMode: 'spread' };
  const count = resolveCpuParticleCount(morphCfg);
  const bake = buildCpuMorphData(morphCfg, count, {});
  const on = createCpuParticleState(morphCfg, null, bake.targets, bake.normals);
  const off = createCpuParticleState({ ...morphCfg, gpgpuMorphEnabled: false }, null, null, null);
  runSteps(on, morphCfg, 1);
  runSteps(off, { ...morphCfg, gpgpuMorphEnabled: false }, 1);
  let maxD = 0;
  for (let i = 0; i < on.pos.length; i++) maxD = Math.max(maxD, Math.abs(on.pos[i] - off.pos[i]));
  ok(maxD > 0, 'spread mode: the morph moves particles within the first step', `maxD=${maxD}`);
}
// Frame mode shares the overwrite form.
{
  const { dM, dC } = convergence('frame');
  ok(dM < dC * 0.95, 'frame mode: morph pulls particles onto targets', `morph=${dM.toFixed(4)} control=${dC.toFixed(4)}`);
}
// Regression: legacy mode still converges.
{
  const { dM, dC } = convergence('legacy');
  ok(dM < dC * 0.6, 'legacy mode: morph still converges', `morph=${dM.toFixed(4)} control=${dC.toFixed(4)}`);
}
// Source order pin: in the attractor branch the morph
// block precedes the integration lines.
{
  const src = readFileSync(join(ROOT, 'lib/cpuParticleSim.ts'), 'utf8');
  const branchStart = src.indexOf("const spaceMode = config.gpgpuAttractorSpaceMode");
  const branch = src.slice(branchStart, src.indexOf('\n  } else {', branchStart));
  const morphAt = branch.indexOf('if (morphOn && morphTarget)');
  const integrateAt = branch.indexOf('pos[i3] += vel[i3] * step;');
  ok(morphAt >= 0 && integrateAt >= 0 && morphAt < integrateAt, 'attractor branch: morph block runs before integration');
}

console.log(`fix-s1-e2: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
