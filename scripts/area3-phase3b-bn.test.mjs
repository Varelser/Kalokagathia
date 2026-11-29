// Area 3 Phase 3B — BN-TPDF tests.
//
// The dither's value rests on the texture actually being
// blue noise: thresholded at mid-density its power spectrum
// must suppress low frequencies versus white noise of the
// same density. That property is checked numerically here
// (2D FFT, radially binned), alongside the rank field's
// uniformity and the pass wiring pins.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failures += 1;
}

const libSrc = readFileSync(join(ROOT, 'lib', 'blueNoise.ts'), 'utf8');
const m = libSrc.match(/BLUE_NOISE_BASE64 =\s*'([A-Za-z0-9+/=]+)'/);
check('blue noise base64 embedded', Boolean(m));
const bytes = Buffer.from(m[1], 'base64');
const N = 128;
check('texture is 128x128 bytes', bytes.length === N * N);

// Uniformity: the rank field scaled to 8 bit stays close to
// uniform (each 32-wide band holds ~1/8 of the pixels).
{
  const bands = new Array(8).fill(0);
  for (const b of bytes) bands[(b / 32) | 0] += 1;
  const expect = (N * N) / 8;
  check('rank field is near-uniform across bands', bands.every((c) => Math.abs(c - expect) < expect * 0.06));
}

// 2D FFT (iterative radix-2, rows then columns) on the
// mean-removed mid-density threshold pattern.
function fft2(re, im, n) {
  const idx = (x, y) => y * n + x;
  const rev = (v) => {
    let r = 0;
    for (let i = 0; i < 7; i++) r = (r << 1) | ((v >> i) & 1);
    return r;
  };
  const pass = (horizontal) => {
    for (let line = 0; line < n; line++) {
      const rowRe = new Float64Array(n);
      const rowIm = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const s = horizontal ? idx(rev(i), line) : idx(line, rev(i));
        rowRe[i] = re[s]; rowIm[i] = im[s];
      }
      for (let len = 2; len <= n; len *= 2) {
        const ang = (-2 * Math.PI) / len;
        for (let i = 0; i < n; i += len) {
          for (let k = 0; k < len / 2; k++) {
            const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
            const a = i + k, b = i + k + len / 2;
            const tr = rowRe[b] * wr - rowIm[b] * wi;
            const ti = rowRe[b] * wi + rowIm[b] * wr;
            rowRe[b] = rowRe[a] - tr; rowIm[b] = rowIm[a] - ti;
            rowRe[a] += tr; rowIm[a] += ti;
          }
        }
      }
      for (let i = 0; i < n; i++) {
        const d = horizontal ? idx(i, line) : idx(line, i);
        re[d] = rowRe[i]; im[d] = rowIm[i];
      }
    }
  };
  pass(true);
  pass(false);
}
function lowFreqFraction(field) {
  const re = Float64Array.from(field);
  const im = new Float64Array(N * N);
  fft2(re, im, N);
  let lo = 0, tot = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const fx = Math.min(x, N - x) / N, fy = Math.min(y, N - y) / N;
      const r = Math.sqrt(fx * fx + fy * fy);
      const p = re[y * N + x] ** 2 + im[y * N + x] ** 2;
      if (r > 0) tot += p;
      if (r > 0 && r < 0.1) lo += p;
    }
  }
  return lo / tot;
}
{
  const bn = new Float64Array(N * N);
  let mean = 0;
  for (let i = 0; i < N * N; i++) { bn[i] = bytes[i] >= 128 ? 1 : 0; mean += bn[i]; }
  mean /= N * N;
  for (let i = 0; i < N * N; i++) bn[i] -= mean;
  // White-noise control at the same density, seeded.
  let s = 1234567;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const wn = new Float64Array(N * N);
  for (let i = 0; i < N * N; i++) wn[i] = (rnd() < mean ? 1 : 0) - mean;
  const bnLo = lowFreqFraction(bn);
  const wnLo = lowFreqFraction(wn);
  console.log(`  low-frequency energy fraction: blue ${bnLo.toFixed(4)} vs white ${wnLo.toFixed(4)}`);
  check('blue noise suppresses low frequencies (< 40% of white)', bnLo < wnLo * 0.4);
}

const passSrc = readFileSync(join(ROOT, 'components', 'outputGradePass.ts'), 'utf8');
check('pass adds TPDF from two BN taps at the end of main', passSrc.includes('uBnEnabled > 0.5') && passSrc.includes('(n1 + n2 - 1.0) / 255.0') && passSrc.includes('gl_FragCoord.xy'));
check('BN offset is the fixed golden-ratio tap', passSrc.includes('vec2(0.754877666, 0.569840291)'));
const postFxSrc = readFileSync(join(ROOT, 'components', 'AppScenePostFx.tsx'), 'utf8');
check('host wires BN to its own opt-in key', postFxSrc.includes('outputGradePass.bnEnabled = config.postBnDitherEnabled === true;'));
const postDefaultsSrc = readFileSync(join(ROOT, 'lib', 'appStateDefaultPostAmbient.ts'), 'utf8');
check('BN key defaults to off (stock look preserved)', postDefaultsSrc.includes('postBnDitherEnabled: false'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
