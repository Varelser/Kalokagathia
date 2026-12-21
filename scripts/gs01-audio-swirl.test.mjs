// Golden Showcase GS-01, candidate E — audio swirl
// (isolated tree): the new key gpgpuAudioSwirl (registration
// + normalizeConfig survival + AI catalog / parameter
// catalog / description presence), the swirl composition
// (swirl = blast x gain; gain 0 yields exactly 0), the
// velocity shader's byte-identity while the key is 0 (the
// Phase 19 variant discipline: the chunk and its uniform
// are spliced in only while the key is above zero), the
// tangential-only action of the force (a JS mirror of the
// GLSL chunk: the radial and axial components of vel are
// untouched, the tangential component grows by exactly
// swirl x 14 x dt), and the WebGPU twin's wiring (the
// repurposed pad slot 186, buffer still 768 bytes).
// Design: kalokagathia-pro/showcase-stage1/
// design-gs01-coupling.md §3 (candidate E).
// The live response itself (real GPU, premise stage E7)
// is NOT covered here — it waits for the real-GPU slot.
import { build } from 'esbuild';
import {mkdtempSync,  readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs01-audio-swirl-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolveGpgpuAudioBlast, resolveGpgpuAudioSwirl } from './components/gpgpuExecutionRouting.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { AI_SPEC_BY_KEY } from './lib/aiControlCatalog.ts';
      export { getParameterDescription } from './lib/parameterDescriptions.ts';
      export { PARAMETER_CATALOG } from './lib/parameterCatalog.ts';
      export { SIM_VEL_FRAG, buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { VEL_FRAG_PREAMBLE, buildVelocityPreamble } from './components/gpgpuShaderSimulationVelocityPreamble.ts';
      export { VEL_FRAG_MAIN_FORCES, buildMainForcesFragment } from './components/gpgpuShaderSimulationVelocityMainForces.ts';
      export { GPGPU_FORCE_CHUNK_NAMES, normalizeGpgpuForceOrder, isDefaultGpgpuForceOrder } from './lib/gpgpuForceOrder.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  resolveGpgpuAudioBlast, resolveGpgpuAudioSwirl, normalizeConfig,
  AI_SPEC_BY_KEY, getParameterDescription, PARAMETER_CATALOG,
  SIM_VEL_FRAG, buildVelocityFragment,
  VEL_FRAG_PREAMBLE, buildVelocityPreamble,
  VEL_FRAG_MAIN_FORCES, buildMainForcesFragment,
  GPGPU_FORCE_CHUNK_NAMES, normalizeGpgpuForceOrder, isDefaultGpgpuForceOrder,
} = lib;

// Deterministic PRNG so the sweeps are reproducible.
let seed = 1101;
const rand = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

// --- 1. key registration ---
{
  const def = normalizeConfig({});
  check('1a default gpgpuAudioSwirl is 0', def.gpgpuAudioSwirl === 0,
    `got ${def.gpgpuAudioSwirl}`);
  const on = normalizeConfig({ gpgpuAudioSwirl: 1.25 });
  check('1b opt-in value survives normalizeConfig', on.gpgpuAudioSwirl === 1.25,
    `got ${on.gpgpuAudioSwirl}`);
  const spec = AI_SPEC_BY_KEY.get('gpgpuAudioSwirl');
  check('1c AI catalog spec exists with range 0..4 step 0.05',
    !!spec && spec.kind === 'number' && spec.min === 0 && spec.max === 4 && spec.step === 0.05,
    JSON.stringify(spec));
  const entry = PARAMETER_CATALOG.find((e) => e.key === 'gpgpuAudioSwirl');
  check('1d parameter catalog entry exists (Audio Swirl, 0..4, 0.05)',
    !!entry && entry.label === 'Audio Swirl' && entry.min === 0 && entry.max === 4 && entry.step === 0.05,
    JSON.stringify(entry));
  check('1e parameter description exists',
    typeof getParameterDescription('gpgpuAudioSwirl') === 'string'
    && getParameterDescription('gpgpuAudioSwirl').length > 0);
}

// --- 2. composition: swirl = blast x gain, gain 0 is exactly 0 ---
{
  let zeroExact = true;
  let productExact = true;
  let gated = true;
  for (let i = 0; i < 2000; i++) {
    const levels = { bass: rand(), treble: rand(), pulse: rand() };
    const config = {
      gpgpuAudioReactive: true,
      audioEnabled: true,
      gpgpuAudioBlast: rand() * 4,
      gpgpuAudioTrebleBlast: rand() * 4,
      gpgpuAudioSwirl: 0,
    };
    const blast = resolveGpgpuAudioBlast(config, levels);
    if (resolveGpgpuAudioSwirl(config, blast) !== 0) zeroExact = false;
    const gain = rand() * 4;
    const withGain = { ...config, gpgpuAudioSwirl: gain };
    if (resolveGpgpuAudioSwirl(withGain, blast) !== blast * gain) productExact = false;
    const offReactive = { ...withGain, gpgpuAudioReactive: false };
    const offAudio = { ...withGain, audioEnabled: false };
    if (resolveGpgpuAudioSwirl(offReactive, resolveGpgpuAudioBlast(offReactive, levels)) !== 0) gated = false;
    if (resolveGpgpuAudioSwirl(offAudio, resolveGpgpuAudioBlast(offAudio, levels)) !== 0) gated = false;
  }
  check('2a gain 0: swirl is exactly 0 over 2000 random cases', zeroExact);
  check('2b gain g: swirl = blast x g exactly over 2000 random cases', productExact);
  check('2c gates inherited: reactive off or audio off yields swirl 0 even with a gain set', gated);
}

// --- 3. shader byte-identity while the key is 0 (variant discipline) ---
{
  check('3a stock fragment is the default build', buildVelocityFragment('', undefined, undefined) === SIM_VEL_FRAG);
  check('3b empty options keep the stock fragment', buildVelocityFragment('', undefined, {}) === SIM_VEL_FRAG);
  check('3c audioSwirl:false keeps the stock fragment', buildVelocityFragment('', undefined, { audioSwirl: false }) === SIM_VEL_FRAG);
  check('3d stock preamble is the default build', buildVelocityPreamble() === VEL_FRAG_PREAMBLE
    && buildVelocityPreamble({ audioSwirl: false }) === VEL_FRAG_PREAMBLE);
  check('3e stock main-forces is the default build', buildMainForcesFragment() === VEL_FRAG_MAIN_FORCES
    && buildMainForcesFragment(undefined, { audioSwirl: false }) === VEL_FRAG_MAIN_FORCES);
  check('3f stock fragment carries no swirl text', !SIM_VEL_FRAG.includes('uAudioSwirl')
    && !SIM_VEL_FRAG.includes('Audio swirl (Golden Showcase'));
  const on = buildVelocityFragment('', undefined, { audioSwirl: true });
  check('3g variant splices the uniform declaration', on.includes('uniform float uAudioSwirl;'));
  check('3h variant splices the tangential application',
    on.includes('vel += (tang / tl) * uAudioSwirl * 14.0 * uDelta;'));
  check('3i swirl applies right after the blast in the built order',
    on.indexOf('uAudioBlast * 14.0') >= 0
    && on.indexOf('uAudioSwirl * 14.0') > on.indexOf('uAudioBlast * 14.0'));
  const names = GPGPU_FORCE_CHUNK_NAMES;
  check('3j force order: audio-swirl sits immediately after audio-blast',
    names.indexOf('audio-swirl') === names.indexOf('audio-blast') + 1,
    `blast@${names.indexOf('audio-blast')} swirl@${names.indexOf('audio-swirl')}`);
  const normalized = normalizeGpgpuForceOrder('');
  check('3k normalised default order keeps the pair adjacent',
    normalized.indexOf('audio-swirl') === normalized.indexOf('audio-blast') + 1
    && isDefaultGpgpuForceOrder('') === true);
}

// --- 4. the force acts tangentially only (JS mirror of the GLSL chunk) ---
// Mirrors VEL_FRAG_FORCE_AUDIO_SWIRL line for line:
//   if (uAudioSwirl > 0.001) {
//     vec3 tang = cross(vec3(0,1,0), pos);
//     float tl = length(tang);
//     if (tl > 0.001) vel += (tang / tl) * uAudioSwirl * 14.0 * uDelta;
//   }
const applySwirlMirror = (pos, vel, swirl, dt) => {
  const out = [vel[0], vel[1], vel[2]];
  if (swirl > 0.001) {
    const tang = [pos[2], 0, -pos[0]]; // cross((0,1,0), pos)
    const tl = Math.hypot(tang[0], tang[1], tang[2]);
    if (tl > 0.001) {
      const s = (swirl * 14.0 * dt) / tl;
      out[0] += tang[0] * s;
      out[1] += tang[1] * s;
      out[2] += tang[2] * s;
    }
  }
  return out;
};
{
  let radialKept = true;
  let axialKept = true;
  let tangentialExact = true;
  let gatedOff = true;
  const EPS = 1e-9;
  for (let i = 0; i < 2000; i++) {
    // Positions off the y axis (tl > 0.001 guaranteed by the
    // horizontal radius floor).
    const ang = rand() * Math.PI * 2;
    const hr = 1 + rand() * 200;
    const pos = [Math.cos(ang) * hr, (rand() - 0.5) * 300, Math.sin(ang) * hr];
    const vel = [(rand() - 0.5) * 20, (rand() - 0.5) * 20, (rand() - 0.5) * 20];
    const swirl = 0.01 + rand() * 4;
    const dt = 0.001 + rand() * 0.05;
    const after = applySwirlMirror(pos, vel, swirl, dt);
    const pl = Math.hypot(pos[0], pos[1], pos[2]);
    const rHat = [pos[0] / pl, pos[1] / pl, pos[2] / pl];
    const tl = Math.hypot(pos[2], 0, -pos[0]);
    const tHat = [pos[2] / tl, 0, -pos[0] / tl];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    if (Math.abs(dot(after, rHat) - dot(vel, rHat)) > EPS) radialKept = false;
    if (after[1] !== vel[1]) axialKept = false;
    if (Math.abs((dot(after, tHat) - dot(vel, tHat)) - swirl * 14.0 * dt) > EPS) tangentialExact = false;
    // Gates: swirl at/below the threshold, and positions on
    // the axis (tl = 0), change nothing at all.
    const off1 = applySwirlMirror(pos, vel, 0, dt);
    const off2 = applySwirlMirror([0, 100, 0], vel, swirl, dt);
    const off3 = applySwirlMirror([0, 0, 0], vel, swirl, dt);
    if (off1.some((v, k) => v !== vel[k])) gatedOff = false;
    if (off2.some((v, k) => v !== vel[k])) gatedOff = false;
    if (off3.some((v, k) => v !== vel[k])) gatedOff = false;
  }
  check('4a radial component v.r is unchanged over 2000 random cases', radialKept);
  check('4b axial component v.y is exactly unchanged over 2000 random cases', axialKept);
  check('4c tangential component grows by exactly swirl x 14 x dt over 2000 random cases', tangentialExact);
  check('4d gates: swirl 0 and on-axis / origin positions change nothing', gatedOff);
}

// --- 5. wiring: WebGL uniforms + WebGPU twin ---
{
  const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
  check('5a pass layer writes uAudioSwirl from the threaded swirl',
    passes.includes('velSimMat.uniforms.uAudioSwirl.value = swirl;')
    && passes.includes('audioSwirl: swirl,'));
  const assets = readFileSync(join(ROOT, 'components', 'useGpgpuSimulationAssets.ts'), 'utf8');
  check('5b velocity material declares the uAudioSwirl uniform',
    assets.includes('uAudioSwirl:'));
  check('5c variant resolves from the key (above zero only)',
    assets.includes('audioSwirl: (config.gpgpuAudioSwirl ?? 0) > 0'));
  const wgpu = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
  check('5d WGSL struct carries audioSwirl in the repurposed pad slot',
    wgpu.includes('audioSwirl : f32') && !wgpu.includes('particleRulesPad1'));
  check('5e JS writes slot 186 from the forces value',
    wgpu.includes('velU[186] = f ? (f.audioSwirl ?? 0) : 0;'));
  check('5f vel uniform buffer is 832 bytes (768 through the meander tail; re-pinned 2026-12-07 VEL-EFFECTS-WGSL; re-pinned 2026-12-21 U1-7 — stick fields appended at the tail, indices 204-207)',
    wgpu.includes('const VEL_UNIFORM_BYTES = 832;'));
  check('5g WGSL main applies the tangential term with the blast gain',
    wgpu.includes('u.audioSwirl > 0.001')
    && wgpu.includes('cross(vec3f(0.0, 1.0, 0.0), pos)')
    && wgpu.includes('vel += (tang / tl) * u.audioSwirl * 14.0 * u.delta;'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
