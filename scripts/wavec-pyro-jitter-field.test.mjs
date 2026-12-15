// Wave C, foundation item 9 premise 1 — temporal blue-noise
// jitter for the Pyro raymarch.
//
// The march jitter used to be two different hashes (GLSL sin
// hash, CPU integer hash) that never agreed numerically. It is
// now one shared field: the 128x128 void-and-cluster rank field
// in lib/blueNoise.ts, read by the TS array (blueNoiseBytes)
// and by the GPU DataTexture (blueNoiseTexture) from the same
// bytes, sampled at a per-frame rotated offset supplied by the
// shared frame index (lib/frameIndex.ts). This suite pins the
// field, the rotation, the strict-twin sampling, and the
// shader / system wiring. Capture-level determinism and the
// time-average statistics live in the Wave C record's browser
// harness (SwiftShader), not here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-jitter-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { BLUE_NOISE_SIZE, BLUE_NOISE_FRAME_STEP_X, BLUE_NOISE_FRAME_STEP_Y, BLUE_NOISE_FRAME_PERIOD, blueNoiseBytes, blueNoiseFrameOffset, blueNoiseSample, blueNoiseTexture } from './lib/blueNoise.ts';
      export { getSharedFrameIndex, setSharedFrameIndex, advanceSharedFrameIndex, resetSharedFrameIndex, resolveSharedFrameIndex } from './lib/frameIndex.ts';
      export { pyroVolumeJitter } from './lib/pyroVolumeMath.ts';
      export { RepeatWrapping, NearestFilter } from 'three';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  BLUE_NOISE_SIZE, BLUE_NOISE_FRAME_STEP_X, BLUE_NOISE_FRAME_STEP_Y, BLUE_NOISE_FRAME_PERIOD,
  blueNoiseBytes, blueNoiseFrameOffset, blueNoiseSample, blueNoiseTexture,
  getSharedFrameIndex, setSharedFrameIndex, advanceSharedFrameIndex,
  resetSharedFrameIndex, resolveSharedFrameIndex, pyroVolumeJitter,
  RepeatWrapping, NearestFilter,
} = lib;

const S = BLUE_NOISE_SIZE;
const N = S * S;

// --- the shared field ------------------------------------------------
{
  const bytes = blueNoiseBytes();
  check('field is 128x128 bytes', bytes.length === N, `len=${bytes.length}`);
  const src = readFileSync(join(ROOT, 'lib', 'blueNoise.ts'), 'utf8');
  const m = src.match(/BLUE_NOISE_BASE64 =\s*'([A-Za-z0-9+/=]+)'/);
  check('embedded base64 present in lib/blueNoise.ts', !!m);
  const decoded = Buffer.from(m[1], 'base64');
  let identical = decoded.length === bytes.length;
  for (let i = 0; identical && i < bytes.length; i++) identical = decoded[i] === bytes[i];
  check('blueNoiseBytes() is byte-identical to the embedded field', identical);
  check('byte accessor is a stable singleton', blueNoiseBytes() === bytes);
  const tex = blueNoiseTexture();
  check('DataTexture uploads the same byte array', tex.image.data === bytes);
  check('DataTexture is Nearest / Repeat (texel-exact reads)',
    tex.magFilter === NearestFilter && tex.minFilter === NearestFilter && tex.wrapS === RepeatWrapping && tex.wrapT === RepeatWrapping);

  let sum = 0;
  const hist = new Array(256).fill(0);
  for (const v of bytes) { sum += v; hist[v] += 1; }
  check('field mean is exactly 0.5 (127.5 / 255)', Math.abs(sum / N - 127.5) < 1e-9, `mean=${sum / N}`);
  const hMin = Math.min(...hist);
  const hMax = Math.max(...hist);
  check('every byte value is well populated (rank field)', hMin >= 24 && hMax <= 80, `hist range ${hMin}..${hMax}`);

  // Blue-noise signature: neighbouring pixels are anti-correlated.
  const mean = sum / N / 255;
  let num = 0;
  let den = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const v = bytes[y * S + x] / 255 - mean;
    den += v * v;
    num += v * (bytes[y * S + ((x + 1) % S)] / 255 - mean);
    num += v * (bytes[((y + 1) % S) * S + x] / 255 - mean);
  }
  const lag1 = (num / 2) / den;
  check('lag-1 autocorrelation is negative (blue noise)', lag1 < -0.1, `lag1=${lag1.toFixed(3)}`);
}

// --- the rotation ------------------------------------------------------
{
  check('period is the field size', BLUE_NOISE_FRAME_PERIOD === S);
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  check('offset steps are coprime with 128 (full period)',
    gcd(BLUE_NOISE_FRAME_STEP_X, S) === 1 && gcd(BLUE_NOISE_FRAME_STEP_Y, S) === 1,
    `steps ${BLUE_NOISE_FRAME_STEP_X}/${BLUE_NOISE_FRAME_STEP_Y}`);
  const seen = new Set();
  let formulaOk = true;
  for (let f = 0; f < 256; f++) {
    const o = blueNoiseFrameOffset(f);
    const ff = f % S;
    if (o.x !== (ff * BLUE_NOISE_FRAME_STEP_X) % S || o.y !== (ff * BLUE_NOISE_FRAME_STEP_Y) % S) formulaOk = false;
    if (f < S) seen.add(`${o.x},${o.y}`);
  }
  check('offset matches the GLSL formula for two full periods', formulaOk);
  check('all 128 offsets in a period are distinct', seen.size === S, `distinct=${seen.size}`);
  const o0 = blueNoiseFrameOffset(0);
  const oP = blueNoiseFrameOffset(S);
  check('offset repeats after one period', o0.x === oP.x && o0.y === oP.y);
}

// --- strict twins -------------------------------------------------------
{
  const bytes = blueNoiseBytes();
  const frames = [0, 1, 2, 37, 91, 127, 128, 255, 1000, -1];
  const pixels = [[0, 0], [13, 7], [127, 127], [128, 3], [300, 511], [-5, -9], [13.9, 7.2], [63.5, 64.5]];
  let exact = true;
  let range = true;
  for (const f of frames) {
    const off = blueNoiseFrameOffset(f);
    for (const [px, py] of pixels) {
      const x = (((Math.floor(px) + off.x) % S) + S) % S;
      const y = (((Math.floor(py) + off.y) % S) + S) % S;
      const expect = bytes[y * S + x] / 255;
      if (pyroVolumeJitter(px, py, f) !== expect) exact = false;
      if (blueNoiseSample(px, py, f) !== expect) exact = false;
      const v = pyroVolumeJitter(px, py, f);
      if (!(v >= 0 && v < 1)) range = false;
    }
  }
  check('CPU twin reads the exact texel the GLSL formula names', exact);
  check('jitter stays in [0, 1)', range);
  check('default frame is frame 0', pyroVolumeJitter(13, 7) === pyroVolumeJitter(13, 7, 0));
}

// --- period statistics ---------------------------------------------------
{
  // A toroidal shift is a bijection, so every single frame has
  // exactly the field mean; and each pixel visits 128 distinct
  // cells per period, so its time average converges to the
  // field mean (worst pixel measured well under the bound).
  let frameMeansOk = true;
  for (let f = 0; f < S; f++) {
    let s = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) s += blueNoiseSample(x, y, f);
    if (Math.abs(s / N - 0.5) > 1e-9) frameMeansOk = false;
  }
  check('every frame in the period has mean exactly 0.5', frameMeansOk);
  let maxDev = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let s = 0;
    for (let f = 0; f < S; f++) s += blueNoiseSample(x, y, f);
    const dev = Math.abs(s / S - 0.5);
    if (dev > maxDev) maxDev = dev;
  }
  check('per-pixel period average converges to 0.5 (max dev < 0.08)', maxDev < 0.08, `maxDev=${maxDev.toFixed(4)}`);
  let diff = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    if (blueNoiseSample(x, y, 0) !== blueNoiseSample(x, y, 1)) diff += 1;
  }
  check('rotation actually changes the phase (frame 0 vs 1 differ on > 95% of pixels)', diff / N > 0.95, `frac=${(diff / N).toFixed(4)}`);
}

// --- the shared frame index ----------------------------------------------
{
  resetSharedFrameIndex();
  check('reset starts the count at 0', getSharedFrameIndex() === 0);
  check('advance returns and stores the next index', advanceSharedFrameIndex() === 1 && advanceSharedFrameIndex() === 2 && getSharedFrameIndex() === 2);
  setSharedFrameIndex(41);
  check('set anchors the store', getSharedFrameIndex() === 41);
  check('resolve(null) advances the live count', resolveSharedFrameIndex(null) === 42);
  check('resolve(step) adopts the deterministic step verbatim', resolveSharedFrameIndex(7) === 7 && getSharedFrameIndex() === 7);
  check('live advance continues from the adopted step', resolveSharedFrameIndex(null) === 8);
  check('resolve(0) re-anchors at the job start', resolveSharedFrameIndex(0) === 0);
  resetSharedFrameIndex();
}

// --- shader / system wiring pins -------------------------------------------
{
  const frag = readFileSync(join(ROOT, 'components', 'gpgpuShaderPyroVolume.ts'), 'utf8');
  check('fragment declares the shared field texture', frag.includes('uniform sampler2D uBlueNoise;'));
  check('fragment declares the frame uniform', frag.includes('uniform float uPyroFrame;'));
  // PIN RE-RECORDED 2026-12-02 (FIX-S8-NOISE): step Y 91 -> 31 in both
  // the TS constants and the GLSL mirror (91 summed with 37 to the
  // field size and degenerated the rotation onto one anti-diagonal).
  check('fragment offset formula mirrors blueNoiseFrameOffset',
    frag.includes('mod(f * 37.0, 128.0)') && frag.includes('mod(f * 31.0, 128.0)') && frag.includes('/ 128.0'));
  check('fragment samples the field for the jitter', frag.includes('texture2D(uBlueNoise, uv).r'));
  check('old sin hash is gone', !frag.includes('43758.5453'));
  check('march still offsets by the jitter', frag.includes('pyroVolumeJitter(gl_FragCoord.xy)'));
  const sys = readFileSync(join(ROOT, 'components', 'scenePyroVolumeSystem.tsx'), 'utf8');
  check('system binds the shared field texture', sys.includes('uBlueNoise: { value: blueNoiseTexture() }'));
  // PIN RE-RECORDED by FIX-RESTIR-FRAME-INDEX (2026-12-10): the
  // pyro system no longer advances the shared index as a feeding
  // side effect; it reads the value the single driver resolves.
  check('system supplies the frame from the shared store',
    sys.includes('u.uPyroFrame.value = getSharedFrameIndex();'));
  check('system resets the count on mount', sys.includes('resetSharedFrameIndex()'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
