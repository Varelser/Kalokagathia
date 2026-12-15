// FFT shared component (FFT core unit): the CPU twin is
// the specification — round trip, analytically known
// spectra (constant, delta, a single cosine), Parseval —
// and the GPU pass chain (bit-reversal + butterfly passes
// generated from the size) applied on CPU must reproduce
// the specification in both directions, since
// applyFftPassCpu carries the passes' exact semantics. The
// emitted GLSL fragments are pinned verbatim so the
// transcription of those semantics cannot drift silently.
// Run: node scripts/layer1-fft-core.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fft-core-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export { FFT_SIZES, isFftSize, fft2dForward, fft2dInverse, buildFftPlan, runFftPlanCpu, fftPassFragment, fftPassUniforms, FFT_BITREV_FRAG, FFT_BUTTERFLY_FRAG } from './lib/gpgpuFft.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const N = 64;
// Deterministic pseudo-random field in [-1, 1].
let seed = 1234567;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return (seed / 0x7fffffff) * 2 - 1;
};
const field = new Float32Array(N * N * 2);
for (let i = 0; i < field.length; i++) field[i] = rnd();
const maxErr = (a, b) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

// -- plan shape -----------------------------------------------------------------------------------
check('stage-1 sizes are 64..512 powers of two, and the plan is null outside them',
  M.FFT_SIZES.join(',') === '64,128,256,512'
  && M.isFftSize(256) && !M.isFftSize(1024) && !M.isFftSize(100)
  && M.buildFftPlan(1024) === null && M.buildFftPlan(100) === null);
check('the plan is per axis: bitrev then doubling butterfly blocks',
  (() => {
    const plan = M.buildFftPlan(N);
    if (!plan || plan.length !== 2 * (1 + 6)) return false;
    const axis0 = plan.filter((p) => p.axis === 0);
    return axis0[0].kind === 'bitrev'
      && axis0.slice(1).map((p) => p.blockSize).join(',') === '2,4,8,16,32,64'
      && plan.filter((p) => p.axis === 1).length === 7;
  })());

// -- specification: round trip and known spectra ------------------------------------------------------
check('forward then inverse returns the input',
  maxErr(M.fft2dInverse(M.fft2dForward(field, N), N), field) < 1e-3,
  `err ${maxErr(M.fft2dInverse(M.fft2dForward(field, N), N), field)}`);
check('a constant field concentrates everything at DC',
  (() => {
    const f = new Float32Array(N * N * 2);
    for (let i = 0; i < N * N; i++) f[i * 2] = 1;
    const s = M.fft2dForward(f, N);
    if (Math.abs(s[0] - N * N) > 1e-3 || Math.abs(s[1]) > 1e-6) return false;
    let rest = 0;
    for (let i = 1; i < N * N; i++) rest = Math.max(rest, Math.abs(s[i * 2]), Math.abs(s[i * 2 + 1]));
    return rest < 1e-3;
  })());
check('a delta at the origin gives a flat unit spectrum',
  (() => {
    const f = new Float32Array(N * N * 2);
    f[0] = 1;
    const s = M.fft2dForward(f, N);
    let m = 0;
    for (let i = 0; i < N * N; i++) m = Math.max(m, Math.abs(s[i * 2] - 1), Math.abs(s[i * 2 + 1]));
    return m < 1e-9;
  })());
check('a single cosine lands on its two frequency bins at N^2/2',
  (() => {
    const f = new Float32Array(N * N * 2);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        f[(x + y * N) * 2] = Math.cos((2 * Math.PI * (3 * x + 5 * y)) / N);
      }
    }
    const s = M.fft2dForward(f, N);
    const at = (u, v) => Math.abs(s[(u + v * N) * 2]);
    return Math.abs(at(3, 5) - (N * N) / 2) < 1e-3
      && Math.abs(at(N - 3, N - 5) - (N * N) / 2) < 1e-3;
  })());
check('Parseval holds (energy preserved up to the N^2 factor)',
  (() => {
    const s = M.fft2dForward(field, N);
    let ein = 0;
    let eout = 0;
    for (let i = 0; i < N * N; i++) {
      ein += field[i * 2] ** 2 + field[i * 2 + 1] ** 2;
      eout += s[i * 2] ** 2 + s[i * 2 + 1] ** 2;
    }
    return Math.abs(eout / (N * N) - ein) / ein < 1e-6;
  })());

// -- the pass chain reproduces the specification ----------------------------------------------------------
check('the forward pass chain matches the specification',
  maxErr(M.runFftPlanCpu(field, N, M.buildFftPlan(N)), M.fft2dForward(field, N)) < 1e-3,
  `err ${maxErr(M.runFftPlanCpu(field, N, M.buildFftPlan(N)), M.fft2dForward(field, N))}`);
check('the inverse pass chain matches the specification and round-trips',
  (() => {
    const spec = M.fft2dForward(field, N);
    const back = M.runFftPlanCpu(spec, N, M.buildFftPlan(N, true));
    return maxErr(back, M.fft2dInverse(spec, N)) < 1e-3 && maxErr(back, field) < 1e-3;
  })());
check('the chain also matches at 128 (plan derives from size)',
  (() => {
    const n = 128;
    const f = new Float32Array(n * n * 2);
    for (let i = 0; i < f.length; i++) f[i] = rnd();
    return maxErr(M.runFftPlanCpu(f, n, M.buildFftPlan(n)), M.fft2dForward(f, n)) < 1e-2;
  })());

// -- GLSL pins and uniforms ----------------------------------------------------------------------------------
check('the pass fragments are the pinned sources',
  M.FFT_BITREV_FRAG.includes('float rev = 0.0;')
  && M.FFT_BITREV_FRAG.includes('rev = rev * 2.0 + mod(x, 2.0);')
  && M.FFT_BUTTERFLY_FRAG.includes('float ang = (uInverse > 0.5 ? 1.0 : -1.0) * 6.283185307179586 * jj / uBlockSize;')
  && M.FFT_BUTTERFLY_FRAG.includes('vec2 v = j < half_ ? lo + cmul(w, hi) : lo - cmul(w, hi);')
  && M.fftPassFragment({ axis: 0, kind: 'bitrev', blockSize: 0, inverse: false, scale: 1 }) === M.FFT_BITREV_FRAG
  && M.fftPassFragment({ axis: 1, kind: 'butterfly', blockSize: 8, inverse: false, scale: 1 }) === M.FFT_BUTTERFLY_FRAG);
check('pass uniforms carry size, axis, bits, block size, direction, scale',
  (() => {
    const u = M.fftPassUniforms({ axis: 1, kind: 'butterfly', blockSize: 16, inverse: true, scale: 0.5 }, 256);
    return u.uSize === 256 && u.uAxis === 1 && u.uBits === 8 && u.uBlockSize === 16 && u.uInverse === 1 && u.uScale === 0.5;
  })());

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
