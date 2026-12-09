// FFT shared component (FFT core unit): a two-dimensional
// FFT over a square grid of complex values, as a shared
// building block for field consumers (the ocean unit is
// the first planned consumer). Stage 1 scope, per the
// placement sheet: sizes are powers of two from 64 to 512;
// 1024, rectangular shapes, and 1D transforms are later
// extensions. No config keys, no panel — the component is
// used from inside consumers' definitions.
//
// The CPU twin in this file is the SPECIFICATION: a direct
// separable radix-2 FFT. The GPU side is a chain of
// texture passes (one bit-reversal pass and log2(N)
// butterfly passes per axis), generated from the size by
// buildFftPlan; applyFftPassCpu applies one pass's exact
// semantics on a CPU grid, so the whole GPU chain can be
// verified against the specification without a GPU. The
// emitted GLSL is the same formulas transcribed; the
// dedicated test pins both fragment sources so the
// transcription cannot drift silently.
//
// Data layout everywhere: interleaved complex values in a
// row-major grid — index (x + y * size) * 2 + 0 = real,
// + 1 = imaginary. On the GPU the pair rides the .rg
// channels of a float texture.

export const FFT_SIZES: readonly number[] = [64, 128, 256, 512];

export function isFftSize(size: number): boolean {
  return FFT_SIZES.includes(size);
}

const isPow2 = (n: number): boolean => n >= 2 && (n & (n - 1)) === 0;

// ---------------------------------------------------------------------------
// CPU twin (the specification)
// ---------------------------------------------------------------------------

const fft1dInPlace = (
  re: Float64Array,
  im: Float64Array,
  offset: number,
  stride: number,
  n: number,
  inverse: boolean,
): void => {
  // Bit-reversal permutation.
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const a = offset + i * stride;
      const b = offset + j * stride;
      [re[a], re[b]] = [re[b], re[a]];
      [im[a], im[b]] = [im[b], im[a]];
    }
    let m = n >> 1;
    while (m >= 1 && (j & m) !== 0) { j &= ~m; m >>= 1; }
    j |= m;
  }
  const sign = inverse ? 1 : -1;
  for (let block = 2; block <= n; block *= 2) {
    const half = block / 2;
    for (let base = 0; base < n; base += block) {
      for (let k = 0; k < half; k++) {
        const ang = (sign * 2 * Math.PI * k) / block;
        const wr = Math.cos(ang);
        const wi = Math.sin(ang);
        const p = offset + (base + k) * stride;
        const q = offset + (base + k + half) * stride;
        const tr = re[q] * wr - im[q] * wi;
        const ti = re[q] * wi + im[q] * wr;
        re[q] = re[p] - tr;
        im[q] = im[p] - ti;
        re[p] += tr;
        im[p] += ti;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      const a = offset + i * stride;
      re[a] /= n;
      im[a] /= n;
    }
  }
};

/** Reusable work arrays for fft2d (HOTSPOT-01): the split
 *  real/imaginary planes and the interleaved output. The
 *  arithmetic is identical whether the arrays are fresh or
 *  reused — only their storage location changes. A scratch
 *  is valid for one grid size; a size mismatch falls back
 *  to fresh allocation. The returned output aliases
 *  scratch.out, so callers must consume it before the next
 *  transform that shares the scratch. */
export interface Fft2dScratch {
  size: number;
  re: Float64Array;
  im: Float64Array;
  out: Float32Array;
}

export function createFft2dScratch(size: number): Fft2dScratch {
  return {
    size,
    re: new Float64Array(size * size),
    im: new Float64Array(size * size),
    out: new Float32Array(size * size * 2),
  };
}

const fft2d = (field: Float32Array, size: number, inverse: boolean, scratch?: Fft2dScratch): Float32Array => {
  if (!isPow2(size) || field.length !== size * size * 2) {
    throw new Error(`fft2d: bad size ${size} or field length ${field.length}`);
  }
  const reuse = scratch !== undefined && scratch.size === size
    && scratch.re.length === size * size && scratch.im.length === size * size
    && scratch.out.length === size * size * 2;
  const re = reuse ? scratch.re : new Float64Array(size * size);
  const im = reuse ? scratch.im : new Float64Array(size * size);
  for (let i = 0; i < size * size; i++) {
    re[i] = field[i * 2];
    im[i] = field[i * 2 + 1];
  }
  // Rows (stride 1 along x, offset per row), then columns
  // (stride = size along y).
  for (let y = 0; y < size; y++) fft1dInPlace(re, im, y * size, 1, size, inverse);
  for (let x = 0; x < size; x++) fft1dInPlace(re, im, x, size, size, inverse);
  const out = reuse ? scratch.out : new Float32Array(size * size * 2);
  for (let i = 0; i < size * size; i++) {
    out[i * 2] = re[i];
    out[i * 2 + 1] = im[i];
  }
  return out;
};

/** The forward 2D FFT (unnormalized: a constant field c
 *  gives DC = c * size^2). The specification twin. */
export function fft2dForward(field: Float32Array, size: number, scratch?: Fft2dScratch): Float32Array {
  return fft2d(field, size, false, scratch);
}

/** The inverse 2D FFT (normalized: forward then inverse
 *  returns the input). The specification twin. */
export function fft2dInverse(field: Float32Array, size: number, scratch?: Fft2dScratch): Float32Array {
  return fft2d(field, size, true, scratch);
}

// ---------------------------------------------------------------------------
// GPU pass chain (generated from the size)
// ---------------------------------------------------------------------------

export interface FftPass {
  /** 0 = along x (rows), 1 = along y (columns). */
  axis: 0 | 1;
  kind: 'bitrev' | 'butterfly';
  /** Butterfly block size B (2, 4, …, size); 0 for bitrev. */
  blockSize: number;
  inverse: boolean;
  /** Output scale for this pass (the inverse chain puts
   *  1/size on each axis's bitrev pass, totalling 1/size^2;
   *  every other pass carries 1). */
  scale: number;
}

/** The pass chain for one 2D transform: per axis, a
 *  bit-reversal pass followed by log2(size) butterfly
 *  passes of doubling block size. Null outside the stage-1
 *  sizes. */
export function buildFftPlan(size: number, inverse = false): FftPass[] | null {
  if (!isFftSize(size)) return null;
  const passes: FftPass[] = [];
  for (const axis of [0, 1] as const) {
    passes.push({ axis, kind: 'bitrev', blockSize: 0, inverse, scale: inverse ? 1 / size : 1 });
    for (let block = 2; block <= size; block *= 2) {
      passes.push({ axis, kind: 'butterfly', blockSize: block, inverse, scale: 1 });
    }
  }
  return passes;
}

/** Apply one pass's exact semantics to a CPU grid — the
 *  twin of the emitted GLSL, for verification and CPU-side
 *  debugging. Returns a new field. */
export function applyFftPassCpu(field: Float32Array, size: number, pass: FftPass): Float32Array {
  const out = new Float32Array(field.length);
  const bits = Math.log2(size);
  const at = (x: number, y: number): [number, number] => {
    const i = (x + y * size) * 2;
    return [field[i], field[i + 1]];
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (x + y * size) * 2;
      if (pass.kind === 'bitrev') {
        const a = pass.axis === 0 ? x : y;
        let rev = 0;
        for (let b = 0; b < bits; b++) rev = (rev << 1) | ((a >> b) & 1);
        const [r, i] = pass.axis === 0 ? at(rev, y) : at(x, rev);
        out[o] = r * pass.scale;
        out[o + 1] = i * pass.scale;
      } else {
        const a = pass.axis === 0 ? x : y;
        const half = pass.blockSize / 2;
        const blockStart = Math.floor(a / pass.blockSize) * pass.blockSize;
        const j = a - blockStart;
        const lower = j < half ? a : a - half;
        const upper = lower + half;
        const jj = j < half ? j : j - half;
        const ang = ((pass.inverse ? 1 : -1) * 2 * Math.PI * jj) / pass.blockSize;
        const wr = Math.cos(ang);
        const wi = Math.sin(ang);
        const [lr, li] = pass.axis === 0 ? at(lower, y) : at(x, lower);
        const [hr, hi] = pass.axis === 0 ? at(upper, y) : at(x, upper);
        const tr = hr * wr - hi * wi;
        const ti = hr * wi + hi * wr;
        const s = j < half ? 1 : -1;
        out[o] = (lr + s * tr) * pass.scale;
        out[o + 1] = (li + s * ti) * pass.scale;
      }
    }
  }
  return out;
}

/** Run a whole plan on a CPU grid (verification path). */
export function runFftPlanCpu(field: Float32Array, size: number, plan: readonly FftPass[]): Float32Array {
  let cur = field;
  for (const pass of plan) cur = applyFftPassCpu(cur, size, pass);
  return cur;
}

// ---------------------------------------------------------------------------
// GLSL (the same formulas, transcribed — pinned by test)
// ---------------------------------------------------------------------------

export const FFT_BITREV_FRAG = /* glsl */ `
uniform sampler2D tInput;
uniform float uSize;
uniform float uAxis;
uniform float uBits;
uniform float uScale;
varying vec2 vUv;
void main() {
  vec2 cell = floor(vUv * uSize);
  float a = uAxis < 0.5 ? cell.x : cell.y;
  float rev = 0.0;
  float x = a;
  for (int i = 0; i < 10; i++) {
    if (float(i) >= uBits) break;
    rev = rev * 2.0 + mod(x, 2.0);
    x = floor(x * 0.5);
  }
  vec2 src = uAxis < 0.5 ? vec2(rev, cell.y) : vec2(cell.x, rev);
  vec2 v = texture2D(tInput, (src + 0.5) / uSize).rg;
  gl_FragColor = vec4(v * uScale, 0.0, 1.0);
}
`;

export const FFT_BUTTERFLY_FRAG = /* glsl */ `
uniform sampler2D tInput;
uniform float uSize;
uniform float uAxis;
uniform float uBlockSize;
uniform float uInverse;
uniform float uScale;
varying vec2 vUv;
vec2 cmul(vec2 a, vec2 b) {
  return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}
vec2 sampleAt(vec2 cell) {
  return texture2D(tInput, (cell + 0.5) / uSize).rg;
}
void main() {
  vec2 cell = floor(vUv * uSize);
  float a = uAxis < 0.5 ? cell.x : cell.y;
  float half_ = uBlockSize * 0.5;
  float blockStart = floor(a / uBlockSize) * uBlockSize;
  float j = a - blockStart;
  float lower = j < half_ ? a : a - half_;
  float upper = lower + half_;
  float jj = j < half_ ? j : j - half_;
  float ang = (uInverse > 0.5 ? 1.0 : -1.0) * 6.283185307179586 * jj / uBlockSize;
  vec2 w = vec2(cos(ang), sin(ang));
  vec2 lo = sampleAt(uAxis < 0.5 ? vec2(lower, cell.y) : vec2(cell.x, lower));
  vec2 hi = sampleAt(uAxis < 0.5 ? vec2(upper, cell.y) : vec2(cell.x, upper));
  vec2 v = j < half_ ? lo + cmul(w, hi) : lo - cmul(w, hi);
  gl_FragColor = vec4(v * uScale, 0.0, 1.0);
}
`;

/** The fragment source for a pass. */
export function fftPassFragment(pass: FftPass): string {
  return pass.kind === 'bitrev' ? FFT_BITREV_FRAG : FFT_BUTTERFLY_FRAG;
}

/** The uniform values for a pass at a size, ready to bind
 *  to fftPassFragment's program. */
export function fftPassUniforms(
  pass: FftPass,
  size: number,
): Record<string, number> {
  return {
    uSize: size,
    uAxis: pass.axis,
    uBits: Math.log2(size),
    uBlockSize: pass.blockSize,
    uInverse: pass.inverse ? 1 : 0,
    uScale: pass.scale,
  };
}
