// Golden Showcase GS-04 — deterministic mode (isolated
// tree): the two config keys (registration + normalizeConfig
// survival + AI catalog / description presence), the
// measurement runner's validation, and the runner driven
// over the REAL renderDeterministicSequence with a fake
// manager handler and a step-tagged fake frame provider —
// the onSimFrame seam itself, including the per-frame
// provider re-resolution the job remount requires.
// Design: kalokagathia-pro/showcase-stage1/
// design-gs04-determinism.md §3–§4.
// The live GPU readback itself (real provider over real
// render targets, real browser, two independent page loads)
// is NOT covered here — it is the GS-04 re-measurement,
// which waits for the real-GPU slot.
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs04-deterministic-mode-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { runDeterministicMeasurement } from './lib/gpgpuDeterministicMeasure.ts';
      export { registerStateCacheFrameProvider, getStateCacheFrameProvider } from './lib/gpgpuStateCacheCapture.ts';
      export { registerDeterministicRenderHandler, MAX_DETERMINISTIC_FRAMES, DEFAULT_WARMUP_FRAMES } from './lib/deterministicRender.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { AI_SPEC_BY_KEY } from './lib/aiControlCatalog.ts';
      export { getParameterDescription } from './lib/parameterDescriptions.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  runDeterministicMeasurement,
  registerStateCacheFrameProvider, getStateCacheFrameProvider,
  registerDeterministicRenderHandler, MAX_DETERMINISTIC_FRAMES, DEFAULT_WARMUP_FRAMES,
  normalizeConfig, AI_SPEC_BY_KEY, getParameterDescription,
} = lib;

const sha256 = (f32) => createHash('sha256')
  .update(Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength)).digest('hex');

const throwsWith = async (fn, needle) => {
  try {
    await fn();
    return false;
  } catch (error) {
    return error instanceof Error && error.message.includes(needle);
  }
};

// ── 1. Key registration ────────────────────────────────────
{
  const def = normalizeConfig({});
  check('1 defaults: mode off, fps 60', def.gpgpuDeterministicMode === false && def.gpgpuDeterministicFps === 60,
    `mode=${def.gpgpuDeterministicMode} fps=${def.gpgpuDeterministicFps}`);
  const on = normalizeConfig({ gpgpuDeterministicMode: true, gpgpuDeterministicFps: 30 });
  check('1 opt-in values survive normalizeConfig', on.gpgpuDeterministicMode === true && on.gpgpuDeterministicFps === 30);
  const modeSpec = AI_SPEC_BY_KEY.get('gpgpuDeterministicMode');
  const fpsSpec = AI_SPEC_BY_KEY.get('gpgpuDeterministicFps');
  check('1 AI catalog: mode is boolean', modeSpec?.kind === 'boolean');
  check('1 AI catalog: fps is number 1..240 step 1',
    fpsSpec?.kind === 'number' && fpsSpec.min === 1 && fpsSpec.max === 240 && fpsSpec.step === 1,
    JSON.stringify(fpsSpec));
  check('1 descriptions present for both keys',
    typeof getParameterDescription('gpgpuDeterministicMode') === 'string'
    && typeof getParameterDescription('gpgpuDeterministicFps') === 'string');
}

// ── 2. Runner validation (no provider registered yet) ────
{
  check('2 registry starts empty', getStateCacheFrameProvider() === null);
  check('2 missing provider refused',
    await throwsWith(() => runDeterministicMeasurement({ fps: 60, warmupSteps: 3, sampleSteps: [4] }), 'not connected'));
  check('2 bad fps refused',
    await throwsWith(() => runDeterministicMeasurement({ fps: 0, sampleSteps: [31] }), 'fps'));
  check('2 empty sample steps refused',
    await throwsWith(() => runDeterministicMeasurement({ fps: 60, sampleSteps: [] }), 'at least one sample step'));
  check('2 sample step at/below warmup refused',
    await throwsWith(() => runDeterministicMeasurement({ fps: 60, warmupSteps: 10, sampleSteps: [10] }), 'above the warmup'));
  check('2 sample step over the job cap refused',
    await throwsWith(
      () => runDeterministicMeasurement({ fps: 60, warmupSteps: 0, sampleSteps: [MAX_DETERMINISTIC_FRAMES + 1] }),
      'exceeds the job cap'));
}

// ── 3. Runner over the real sequence seam ──────────────────
const TEX = 2; const COUNT = TEX * TEX;
// The provider reads a shared "current step" the fake
// manager sets before each onSimFrame — the same discipline
// as the real provider reading the current render targets.
let currentStep = -1;
let providerTag = 0;
const taggedSnapshot = () => {
  const positions = new Float32Array(COUNT * 4);
  const velocities = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    positions.set([currentStep + providerTag * 10000, i, -i, currentStep], i * 4);
    velocities.set([providerTag, currentStep, i, 0], i * 4);
  }
  return { texSize: TEX, positions, velocities };
};
const fakeManager = (swapAtFrame = -1) => async (job, onProgress) => {
  // Emulates DeterministicRenderManager's contract: warmup
  // advances happen first (no hooks), then per captured
  // frame onFrame is awaited, then onSimFrame while the
  // stepped state is still current.
  const warmup = job.warmupFrames ?? 0;
  for (let i = 0; i < job.frames; i++) {
    if (i === swapAtFrame) {
      // The job remounted the scene: a NEW provider was
      // registered by the remounted system.
      providerTag = 1;
      registerStateCacheFrameProvider(taggedSnapshot);
    }
    currentStep = warmup + i + 1;
    if (job.onFrame) {
      await job.onFrame({ index: i, blob: new Uint8Array([137, 80, 78, 71]), width: 2, height: 2 });
    }
    if (job.onSimFrame) {
      await job.onSimFrame({ index: i, timeSeconds: currentStep / job.fps });
    }
    onProgress(i + 1, job.frames);
  }
  return { frames: [], width: 2, height: 2, warmupFrames: warmup, loop: null };
};

{
  const unregisterProvider = registerStateCacheFrameProvider(taggedSnapshot);
  const unregisterHandler = registerDeterministicRenderHandler(fakeManager());
  const result = await runDeterministicMeasurement({ fps: 60, warmupSteps: 3, sampleSteps: [5, 4] });
  check('3 samples land on the requested steps, sorted', result.samples.map((s) => s.step).join(',') === '4,5',
    JSON.stringify(result.samples.map((s) => s.step)));
  check('3 sample sim times are step/fps',
    result.samples[0].timeSeconds === 4 / 60 && result.samples[1].timeSeconds === 5 / 60);
  check('3 readbacks are the tagged state of their step',
    result.samples[0].positions[0] === 4 && result.samples[1].positions[0] === 5
    && result.samples[0].velocities[1] === 4 && result.samples[1].velocities[1] === 5);
  check('3 result names fps and warmup', result.fps === 60 && result.warmupSteps === 3);

  // The §4 premise, static scope: two independent runs over
  // a deterministic provider produce byte-identical
  // readbacks (identical SHA-256). The GPU-side half of the
  // premise is the re-measurement's, not this test's.
  const again = await runDeterministicMeasurement({ fps: 60, warmupSteps: 3, sampleSteps: [4, 5] });
  check('3 two runs: pos readback SHA-256 identical',
    result.samples.every((s, i) => sha256(s.positions) === sha256(again.samples[i].positions)));
  check('3 two runs: vel readback SHA-256 identical',
    result.samples.every((s, i) => sha256(s.velocities) === sha256(again.samples[i].velocities)));

  // Default warmup comes from the job machinery.
  const defaulted = await runDeterministicMeasurement({ fps: 60, sampleSteps: [DEFAULT_WARMUP_FRAMES + 1] });
  check('3 omitted warmup defaults to DEFAULT_WARMUP_FRAMES',
    defaulted.warmupSteps === DEFAULT_WARMUP_FRAMES && defaulted.samples[0].step === DEFAULT_WARMUP_FRAMES + 1);
  unregisterHandler();
  unregisterProvider();
}

{
  // Provider swap mid-job (the remount): samples after the
  // swap must come from the NEW provider — the runner
  // resolves the provider per sample, never up front.
  providerTag = 0;
  const unregisterProvider = registerStateCacheFrameProvider(taggedSnapshot);
  const unregisterHandler = registerDeterministicRenderHandler(fakeManager(1));
  const result = await runDeterministicMeasurement({ fps: 60, warmupSteps: 0, sampleSteps: [1, 2, 3] });
  check('3 provider re-resolved per sample across a mid-job swap',
    result.samples[0].positions[0] === 1
    && result.samples[1].positions[0] === 2 + 10000
    && result.samples[2].positions[0] === 3 + 10000,
    JSON.stringify(result.samples.map((s) => s.positions[0])));
  unregisterHandler();
  unregisterProvider();
  providerTag = 0;
}

{
  // A provider failure at a sample step aborts the run with
  // the step named — never a silent miss.
  const unregisterProvider = registerStateCacheFrameProvider(
    () => (currentStep === 2 ? { error: 'boom' } : taggedSnapshot()),
  );
  const unregisterHandler = registerDeterministicRenderHandler(fakeManager());
  check('3 provider error at a sample step aborts, naming the step',
    await throwsWith(
      () => runDeterministicMeasurement({ fps: 60, warmupSteps: 0, sampleSteps: [1, 2] }),
      'readback failed at step 2'));
  unregisterHandler();
  unregisterProvider();
  check('3 registry is empty again after unregister', getStateCacheFrameProvider() === null);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
