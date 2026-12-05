// FIX-R2-GS-DETRENDER (REVIEW2 fix group 5, findings GS-8 /
// GS-9) — re-implementation for the rebuild queue (the
// original isolated tree was lost; this test is a
// re-creation from the unit manifest, pinning the same
// behaviour as the original 19 checks).
//
// GS-9 (lib/deterministicRender.ts): handler calls from
// renderDeterministicSequence are serialised through the
// module-level chain. Driven here with a fake manager
// handler over the REAL sequence entry: the control phase
// shows the fake handler itself overlaps when invoked
// directly (the meter is not idling), then concurrent
// jobs through the lib must run one at a time, in call
// order, each keeping its own parts / manifest; a failed
// job rejects with its own error and neither the next
// job nor the chain is poisoned; the warmup resolution
// hand-off into the handler is unchanged.
//
// GS-8 (components/DeterministicRenderManager.tsx): the
// component cannot be mounted in node, so — after the
// codebase precedent of source-shape pins — this pins
// that the resolution-resize throw sits inside the
// handler's try / finally and that the finally still
// restores the frameloop, the size and the job flags.
// Real-browser behaviour is the gate slot's territory
// and is NOT covered here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-gs-detrender-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        registerDeterministicRenderHandler, renderDeterministicSequence,
        resolveWarmupFrames, DEFAULT_WARMUP_FRAMES,
      } from './lib/deterministicRender.ts';
      export { default as JSZip } from 'jszip';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  registerDeterministicRenderHandler, renderDeterministicSequence,
  resolveWarmupFrames, DEFAULT_WARMUP_FRAMES, JSZip,
} = lib;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ── Fake manager handler ────────────────────────────────
// Records concurrency, call order and the warmup value it
// was handed. Streams its frames through job.onFrame when
// the lib supplies one (the sequence path always does).
let active = 0;
let maxActive = 0;
const events = [];
const warmupSeen = new Map();
const fakeHandler = async (job, onProgress) => {
  const id = job.appVersion ?? '?';
  active += 1;
  maxActive = Math.max(maxActive, active);
  events.push(`${id}:start`);
  warmupSeen.set(id, job.warmupFrames);
  await sleep(60);
  if (id === 'FAIL') {
    active -= 1;
    events.push(`${id}:fail`);
    throw new Error('handler boom');
  }
  const blobs = [];
  for (let i = 0; i < job.frames; i += 1) {
    const blob = new Blob([`frame-${id}-${i}`], { type: 'image/png' });
    if (job.onFrame) {
      await job.onFrame({ index: i, blob, width: 4, height: 3 });
    } else {
      blobs.push(blob);
    }
    if (onProgress) onProgress(i + 1, job.frames);
  }
  active -= 1;
  events.push(`${id}:end`);
  return { frames: blobs, width: 4, height: 3, warmupFrames: job.warmupFrames ?? 0, loop: null };
};
const resetMeter = () => {
  active = 0;
  maxActive = 0;
  events.length = 0;
};

// ── Phase 0: no handler registered ─────────────────────
{
  let message = '';
  try {
    await renderDeterministicSequence({ fps: 30, frames: 1, appVersion: 'NONE' }, () => {});
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  check('0 unregistered handler rejects as not ready', message === 'deterministic renderer is not ready', message);
}

const unregister = registerDeterministicRenderHandler(fakeHandler);

// ── Phase 1: control (direct calls overlap), then the
// lib serialises concurrent jobs in call order ─────────
{
  resetMeter();
  await Promise.all([
    fakeHandler({ appVersion: 'C1', frames: 1 }, () => {}),
    fakeHandler({ appVersion: 'C2', frames: 1 }, () => {}),
  ]);
  check('1 control: direct fake-handler calls overlap', maxActive === 2, `maxActive=${maxActive}`);

  resetMeter();
  const [partsA, partsB] = await Promise.all([
    renderDeterministicSequence({ fps: 30, frames: 2, appVersion: 'A' }, () => {}),
    renderDeterministicSequence({ fps: 24, frames: 3, appVersion: 'B' }, () => {}),
  ]);
  check('1 lib jobs never overlap in the handler', maxActive === 1, `maxActive=${maxActive} events=${events.join(',')}`);
  check('1 lib jobs run in call order', events.join(',') === 'A:start,A:end,B:start,B:end', events.join(','));
  check('1 job A keeps its own part + manifest', partsA.length === 1
    && partsA[0].manifest.appVersion === 'A'
    && partsA[0].manifest.fps === 30
    && partsA[0].frames === 2,
  `parts=${partsA.length} manifest=${JSON.stringify(partsA[0]?.manifest)}`);
  check('1 job B keeps its own part + manifest', partsB.length === 1
    && partsB[0].manifest.appVersion === 'B'
    && partsB[0].manifest.fps === 24
    && partsB[0].frames === 3,
  `parts=${partsB.length} manifest=${JSON.stringify(partsB[0]?.manifest)}`);
  const zipA = await JSZip.loadAsync(await partsA[0].blob.arrayBuffer());
  const textA0 = await zipA.file('frame-0000.png').async('string');
  const textA1 = await zipA.file('frame-0001.png').async('string');
  check('1 job A part carries job A frame bytes', textA0 === 'frame-A-0' && textA1 === 'frame-A-1', `${textA0}/${textA1}`);
  const zipB = await JSZip.loadAsync(await partsB[0].blob.arrayBuffer());
  const textB2 = await zipB.file('frame-0002.png').async('string');
  check('1 job B part carries job B frame bytes', textB2 === 'frame-B-2', textB2);
}

// ── Phase 2: a failed job rejects with its own error
// and poisons neither the next job nor the chain ───────
{
  resetMeter();
  let message = '';
  try {
    await renderDeterministicSequence({ fps: 30, frames: 1, appVersion: 'FAIL' }, () => {});
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  check('2 failed job rejects with its own error', message === 'handler boom', message);
  const partsAfter = await renderDeterministicSequence({ fps: 30, frames: 1, appVersion: 'AFTER' }, () => {});
  check('2 the next job still completes after a failure', partsAfter.length === 1
    && partsAfter[0].manifest.appVersion === 'AFTER',
  `parts=${partsAfter.length}`);
  const partsAfter2 = await renderDeterministicSequence({ fps: 30, frames: 1, appVersion: 'AFTER2' }, () => {});
  check('2 the chain is alive for the job after that', partsAfter2.length === 1
    && partsAfter2[0].manifest.appVersion === 'AFTER2',
  `parts=${partsAfter2.length}`);
  check('2 failure + successors each ran alone, in order',
    events.join(',') === 'FAIL:start,FAIL:fail,AFTER:start,AFTER:end,AFTER2:start,AFTER2:end',
    events.join(','));
}

// ── Phase 3: warmup resolution hand-off is unchanged ───
{
  await renderDeterministicSequence({ fps: 30, frames: 1, appVersion: 'W-DEFAULT' }, () => {});
  check('3 default warmup resolves to DEFAULT_WARMUP_FRAMES for the handler',
    warmupSeen.get('W-DEFAULT') === DEFAULT_WARMUP_FRAMES && DEFAULT_WARMUP_FRAMES === 30,
    `seen=${warmupSeen.get('W-DEFAULT')}`);
  await renderDeterministicSequence({ fps: 30, frames: 1, warmupFrames: 0, appVersion: 'W-ZERO' }, () => {});
  check('3 explicit warmup 0 reaches the handler as 0', warmupSeen.get('W-ZERO') === 0, `seen=${warmupSeen.get('W-ZERO')}`);
  await renderDeterministicSequence({ fps: 30, frames: 1, warmupFrames: 7, appVersion: 'W-SEVEN' }, () => {});
  check('3 explicit warmup 7 reaches the handler as 7', warmupSeen.get('W-SEVEN') === 7, `seen=${warmupSeen.get('W-SEVEN')}`);
  check('3 resolveWarmupFrames itself is unchanged',
    resolveWarmupFrames({ fps: 30, frames: 1 }) === DEFAULT_WARMUP_FRAMES
    && resolveWarmupFrames({ fps: 30, frames: 1, warmupFrames: 0 }) === 0
    && resolveWarmupFrames({ fps: 30, frames: 1, warmupFrames: 2.9 }) === 2);
}

unregister();

// ── Phase 4: GS-8 source-shape pins ────────────────────
{
  const src = readFileSync(join(ROOT, 'components/DeterministicRenderManager.tsx'), 'utf8');
  const tryAt = src.indexOf('try {');
  const throwAt = src.indexOf('resolution resize to');
  const finallyAt = src.indexOf('} finally {');
  check('4 the resize throw sits inside the handler try', tryAt >= 0 && throwAt > tryAt && throwAt < finallyAt,
    `try@${tryAt} throw@${throwAt} finally@${finallyAt}`);
  const finallyBlock = finallyAt >= 0 ? src.slice(finallyAt) : '';
  check('4 finally restores the frameloop and the size',
    finallyBlock.includes("setFrameloop('always')") && finallyBlock.includes('restoreSize()'));
  check('4 finally releases the job-active flag; restoreSize is declared before the try',
    finallyBlock.includes('setDeterministicJobActive(false)')
    && src.indexOf('let restoreSize') >= 0 && src.indexOf('let restoreSize') < tryAt);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
