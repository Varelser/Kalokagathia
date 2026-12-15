/**
 * FIX-S2-BRIDGE — checkpoint restore atomicity
 * (review S2 #7). The restore used to apply the particle
 * state first and inject the liquid q second, so a failed
 * injection left checkpoint particles under the old clock
 * and old q. Now the q is injected first (a failure
 * writes nothing), and if the particle apply then
 * refuses, the previous q is put back.
 */
import { build } from 'esbuild';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
let passes = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { failures++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix-s2-bridge-')), 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuCheckpointBridge.ts';
      export * from './lib/bakeV21Checkpoint.ts';
      export * from './lib/gpgpuInitialState.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  saveLiveCheckpoint, restoreLiveCheckpoint, registerCheckpointLiveHooks,
  noteCheckpointFrame, resetCheckpointClock, getLastRestoredCheckpoint,
  registerStateCacheInitialStateApplier, clearLastAppliedInitialState,
} = lib;

const TEX = 4;
const COUNT = TEX * TEX;
const eqF32 = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const positions = new Float32Array(COUNT * 4);
const velocities = new Float32Array(COUNT * 4);
const orientations = new Float32Array(COUNT * 4);
for (let i = 0; i < COUNT; i++) {
  positions[i * 4] = i * 0.5 - 4;
  positions[i * 4 + 1] = (i % 4) * 0.25;
  positions[i * 4 + 2] = -i * 0.125;
  positions[i * 4 + 3] = i * 0.0625;
  velocities[i * 4] = 1.5 - i * 0.25;
  velocities[i * 4 + 1] = i * 0.5;
  velocities[i * 4 + 2] = -0.75 + i * 0.0625;
  velocities[i * 4 + 3] = (i % 5) * 0.5 - 1;
  orientations[i * 4] = 0.5;
  orientations[i * 4 + 1] = -0.5;
  orientations[i * 4 + 2] = 0.25 * (i % 3);
  orientations[i * 4 + 3] = 1;
}
const qDen = Float32Array.from({ length: COUNT }, (_, i) => 0.125 * i - 1);
const qDiv = Float32Array.from({ length: COUNT }, (_, i) => -0.0625 * i + 0.5);
const prevQDen = Float32Array.from({ length: COUNT }, (_, i) => 9 + i);
const prevQDiv = Float32Array.from({ length: COUNT }, (_, i) => -9 - i);
const clearCtx = {
  route: 'webgl', cflEnabled: false, adaptiveEnabled: false,
  spawnEpochRestarted: false, spawnEnvelopeEnabled: false, unextractableAttributes: [],
};

// Mutable fake scene.
let simTime = 12.345;
let injectBehavior = () => true;
let applierBehavior = () => ({ ok: true });
let injectCalls = [];
let appliedRequest = null;
let callOrder = [];
clearLastAppliedInitialState();
resetCheckpointClock();
const unregisterApplier = registerStateCacheInitialStateApplier((request) => {
  callOrder.push('apply');
  appliedRequest = request;
  return applierBehavior();
});
let liveQ = { qDen, qDiv };
const unregisterHooks = registerCheckpointLiveHooks({
  captureFrame: () => ({ texSize: TEX, positions, velocities, orientations }),
  readLiquidQ: () => liveQ,
  hasLiquidPass: () => true,
  injectLiquidQ: (den, div) => { callOrder.push('inject'); injectCalls.push({ den, div }); return injectBehavior(); },
  getTexSize: () => TEX,
  getSimTimeSec: () => simTime,
  setSimTimeSec: (value) => { simTime = value; },
  getSaveContext: () => ({ ...clearCtx, seed: 7, ageMax: 4.5, sphRadius: 0.3, recipeHash: 'recipe-test', envFingerprint: 'env-test' }),
});
noteCheckpointFrame(1 / 60);
const saved = saveLiveCheckpoint();
check('fixture save ok', saved.ok, saved.ok ? '' : saved.error);
const bytes = saved.bytes;
// From here the live scene holds a DIFFERENT q (the
// pre-restore run's), which a refused restore must keep.
liveQ = { qDen: prevQDen, qDiv: prevQDiv };

// (a) Injection failure: nothing is applied.
{
  injectCalls = []; appliedRequest = null; callOrder = [];
  injectBehavior = () => false;
  simTime = 0;
  const r = restoreLiveCheckpoint(bytes, 'atomicity-a');
  check('injection failure refuses the restore', !r.ok);
  check('injection failure leaves the applier untouched', appliedRequest === null);
  check('injection failure leaves the sim clock untouched', simTime === 0);
  check('injection failure keeps no restore record', getLastRestoredCheckpoint() === null);
}

// (b) Apply failure after injection: the previous q is
// put back (second inject carries the pre-restore q).
{
  injectCalls = []; appliedRequest = null; callOrder = [];
  injectBehavior = () => true;
  applierBehavior = () => ({ ok: false, error: 'applier refused (fixture)' });
  simTime = 0;
  const r = restoreLiveCheckpoint(bytes, 'atomicity-b');
  check('apply failure refuses the restore', !r.ok);
  check('apply failure re-injects the previous q',
    injectCalls.length === 2 && eqF32(injectCalls[0].den, qDen) && eqF32(injectCalls[1].den, prevQDen) && eqF32(injectCalls[1].div, prevQDiv),
    `calls=${injectCalls.length}`);
  check('apply failure leaves the sim clock untouched', simTime === 0);
  applierBehavior = () => ({ ok: true });
}

// (c) Healthy restore: q injected before the apply, and
// the restore completes.
{
  injectCalls = []; appliedRequest = null; callOrder = [];
  simTime = 0;
  const r = restoreLiveCheckpoint(bytes, 'atomicity-c');
  check('healthy restore succeeds', r.ok, r.ok ? '' : r.error);
  check('healthy restore injects before applying', callOrder.join(',') === 'inject,apply', callOrder.join(','));
  check('healthy restore sets the sim clock', simTime === 12.345);
}

unregisterHooks();
unregisterApplier();
console.log(`fix-s2-bridge: ${passes} pass, ${failures} fail`);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
