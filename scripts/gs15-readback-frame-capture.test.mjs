// Golden Showcase GS-15 — readback redesign (isolated
// tree): the deterministic frame capture entry. The lib
// wrapper (runDeterministicFrameCapture) is driven over
// the REAL renderDeterministicSequence with a fake
// manager handler, so the ZIP-part seam the wrapper
// unwraps is the production one; the returned PNG bytes
// must be the manager's frame bytes verbatim, and the
// size / warmup must be the manifest's actually-captured
// values. The ?diag=1 hook entry (runDeterministicRender)
// is pinned by source shape: mode-off refusal first,
// size validation, the wrapper call, the pngBase64
// hand-off. Design: kalokagathia-pro/showcase-stage1/
// plan-gs15-readback-redesign.md §2-1 / §2-3 / §7.
// The live presented frame itself (real browser, real
// GPU) is NOT covered here — it is the gate proof /
// calibration re-take, which waits for the real-GPU slot.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs15rb-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { runDeterministicFrameCapture } from './lib/gpgpuDeterministicMeasure.ts';
      export { registerDeterministicRenderHandler, DEFAULT_WARMUP_FRAMES } from './lib/deterministicRender.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { runDeterministicFrameCapture, registerDeterministicRenderHandler, DEFAULT_WARMUP_FRAMES } = lib;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const throwsWith = async (fn, needle) => {
  try {
    await fn();
    return false;
  } catch (error) {
    return error instanceof Error && error.message.includes(needle);
  }
};

// A stand-in "PNG": the PNG magic plus a payload. The
// wrapper must hand these bytes back byte-identically —
// what is pinned here is the transport, not the encoding.
const PNG_BYTES = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10,
  ...Array.from({ length: 64 }, (_, i) => (i * 37 + 11) % 256),
]);

// Emulates DeterministicRenderManager's contract: warmup
// advances happen first (no hooks), then each captured
// frame is handed to onFrame at the job's size (the
// manager pins DPR to 1 and resizes to the job size, so
// the frame's size IS the job's width/height).
const fakeManager = async (job, onProgress) => {
  const warmup = job.warmupFrames ?? 0;
  for (let i = 0; i < job.frames; i++) {
    if (job.onFrame) {
      await job.onFrame({ index: i, blob: PNG_BYTES, width: job.width, height: job.height });
    }
    onProgress(i + 1, job.frames);
  }
  return { frames: [], width: job.width, height: job.height, warmupFrames: warmup, loop: null };
};

// ── 1. No handler: the job cannot start ─────────────────
{
  check('1 missing render handler refused',
    await throwsWith(
      () => runDeterministicFrameCapture({ fps: 60, width: 1028, height: 900 }),
      'not ready'));
}

// ── 2. Request validation ───────────────────────────────
{
  check('2 bad fps refused',
    await throwsWith(() => runDeterministicFrameCapture({ fps: 0, width: 1028, height: 900 }), 'fps'));
  check('2 zero width refused',
    await throwsWith(() => runDeterministicFrameCapture({ fps: 60, width: 0, height: 900 }), 'width'));
  check('2 fractional height refused',
    await throwsWith(() => runDeterministicFrameCapture({ fps: 60, width: 1028, height: 2.5 }), 'height'));
}

// ── 3. Capture over the real sequence seam ──────────────
{
  const unregisterHandler = registerDeterministicRenderHandler(fakeManager);
  const result = await runDeterministicFrameCapture({ fps: 60, width: 1028, height: 900, warmupFrames: 7 });
  check('3 PNG bytes are the manager frame bytes verbatim',
    sha256(result.png) === sha256(PNG_BYTES),
    `got ${result.png.length} bytes, want ${PNG_BYTES.length}`);
  check('3 size is the captured size', result.width === 1028 && result.height === 900,
    `${result.width}x${result.height}`);
  check('3 warmup is the stepped warmup', result.warmupFrames === 7, `${result.warmupFrames}`);
  check('3 fps is named', result.fps === 60, `${result.fps}`);

  const defaulted = await runDeterministicFrameCapture({ fps: 60, width: 2056, height: 1800 });
  check('3 omitted warmup defaults to DEFAULT_WARMUP_FRAMES',
    defaulted.warmupFrames === DEFAULT_WARMUP_FRAMES, `${defaulted.warmupFrames}`);
  check('3 the 2x size comes back as captured',
    defaulted.width === 2056 && defaulted.height === 1800,
    `${defaulted.width}x${defaulted.height}`);
  unregisterHandler();
}

// ── 4. The ?diag=1 hook entry (source shape) ────────────
{
  const source = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  const at = source.indexOf('runDeterministicRender');
  check('4 hook entry exists', at >= 0);
  const block = at >= 0 ? source.slice(at, at + 2200) : '';
  const modeOffAt = block.indexOf("error: 'deterministic-mode-off'");
  const callAt = block.indexOf('runDeterministicFrameCapture');
  check('4 mode-off refusal precedes the wrapper call',
    modeOffAt >= 0 && callAt >= 0 && modeOffAt < callAt,
    `modeOff@${modeOffAt} call@${callAt}`);
  check('4 size validation refuses with size-required', block.includes("error: 'size-required'"));
  check('4 the frame is handed back as pngBase64', block.includes('pngBase64'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
