// quantumScattering.ts | 追261 · standalone hypothesis material, not integrated.
// 1D periodic fields in ħ = m = 1 units. No renderer, storage, RNG or external solver.
// All high-level operations leave their inputs untouched. Only fftInPlace writes
// caller-owned work arrays; signed FFT mode order is [0,...,G/2−1,−G/2,...,−1].
export interface ScatteringGrid { size: number; length: number; origin?: number }
export interface ScatteringWave { re: Float64Array; im: Float64Array }
export interface ScatteringState {
  wave: ScatteringWave;
  time: number;
  /** Cumulative RAW integrated losses. Divide only once by initialNorm to report. */
  absorbedLeft: number;
  absorbedRight: number;
  initialNorm: number;
}
export interface ScatteringAbsorber { left: Float64Array; right: Float64Array }
export type ScatteringBarrier =
  | { kind: 'rectangular'; center: number; width: number; height: number }
  | { kind: 'gaussian'; center: number; sigma: number; height: number }
  | { kind: 'double'; center: number; width: number; gap: number; height: number };
export interface ScatteringPacket { center: number; sigma: number; k: number }

/** x_j = (origin ?? 0) + j Δx, j = 0,...,size-1. No duplicated endpoint. */
export function validateGrid(grid: ScatteringGrid): number {
  const { size, length, origin = 0 } = grid;
  if (!Number.isSafeInteger(size) || size < 2 || size > 0x40000000 ||
      (size & (size - 1)) !== 0)
    throw new RangeError("grid.size must be a radix-2 length in [2, 2^30]");
  const dx = length / size, end = origin + length;
  if (!(dx > 0) || !Number.isFinite(length) || !Number.isFinite(origin) ||
      !Number.isFinite(end) || origin + dx === origin || end - dx === end)
    throw new RangeError("grid length, origin or spacing not representable");
  return dx;
}

/** Zero is a valid field (e.g. full absorption); it is not a normalizable input. */
export function validateWave(grid: ScatteringGrid, wave: ScatteringWave): void {
  validateGrid(grid);
  const { re, im } = wave;
  if (!(re instanceof Float64Array) || !(im instanceof Float64Array) ||
      re.length !== grid.size || im.length !== grid.size)
    throw new RangeError("expected one real and imaginary sample per grid point");
  for (let j = 0; j < grid.size; j++)
    if (!Number.isFinite(re[j]) || !Number.isFinite(im[j]))
      throw new RangeError("non-finite wave sample");
}

/** Discrete ∫|ψ|² dx. Compensated summation, without a hidden renormalization. */
export function norm2(grid: ScatteringGrid, wave: ScatteringWave): number {
  validateWave(grid, wave);
  let sum = 0, carry = 0;
  for (let j = 0; j < grid.size; j++) {
    const a = wave.re[j]!, b = wave.im[j]!;
    const y = a * a + b * b - carry, next = sum + y;
    carry = (next - sum) - y;
    sum = next;
  }
  const mass = sum * (grid.length / grid.size);
  if (!Number.isFinite(mass)) throw new RangeError("wave mass overflow");
  return mass;
}

/**
 * Low-level radix-2 transform on caller-owned, non-overlapping work buffers.
 * Forward: sum_j f[j] exp(-2πi j n/G). Inverse: opposite sign, divided by G.
 * Only this explicitly named scratch primitive mutates its arguments.
 */
export function fftInPlace(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (!(re instanceof Float64Array) || !(im instanceof Float64Array) ||
      n !== im.length || !n || !Number.isInteger(Math.log2(n)) ||
      typeof inverse !== 'boolean') {
    throw new RangeError('FFT requires equal, nonempty radix-2 Float64Array buffers and a boolean direction');
  }
  if (re.buffer === im.buffer && Math.abs(re.byteOffset - im.byteOffset) < re.byteLength) {
    throw new RangeError('FFT work buffers overlap');
  }
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(re[i]) || !Number.isFinite(im[i])) throw new RangeError('non-finite FFT input');
  }
  // Arithmetic bit reversal avoids signed 32-bit shifts on the length.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n / 2;
    while (j >= bit) {
      j -= bit;
      bit /= 2;
    }
    j += bit;
    if (i < j) {
      const r = re[i]!, u = im[i]!;
      re[i] = re[j]!; im[i] = im[j]!;
      re[j] = r; im[j] = u;
    }
  }
  for (let width = 2; width <= n; width *= 2) {
    const half = width / 2;
    const step = (inverse ? 2 : -2) * Math.PI / width;
    for (let j = 0; j < half; j++) {
      const c = Math.cos(step * j), s = Math.sin(step * j);
      for (let a = j; a < n; a += width) {
        const b = a + half;
        const tr = c * re[b]! - s * im[b]!, ti = s * re[b]! + c * im[b]!;
        const ar = re[a]!, ai = im[a]!;
        re[a] = ar + tr; im[a] = ai + ti;
        re[b] = ar - tr; im[b] = ai - ti;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (inverse) { re[i] = re[i]! / n; im[i] = im[i]! / n; }
    if (!Number.isFinite(re[i]) || !Number.isFinite(im[i])) throw new RangeError('FFT overflow');
  }
}

/**
 * Left-incident exp[−(x−center)²/(4σ²)+ikx], normalized on the actual grid.
 * σ is the untruncated POSITION density standard deviation, Δk = 1/(2σ).
 * Check the overlap, truncated tails and k≤0/Nyquist weight before interpretation.
 */
export function gaussianPacket(grid: ScatteringGrid, spec: ScatteringPacket): ScatteringWave {
  const dx = validateGrid(grid), x0 = grid.origin ?? 0;
  const { center, sigma, k } = spec;
  if (!(Number.isFinite(center) && center >= x0 && center < x0 + grid.length &&
        Number.isFinite(sigma) && sigma > 0 && Number.isFinite(k) && k > 0 && k * dx < Math.PI))
    throw new RangeError('invalid Gaussian center, width or incident carrier');
  const re = new Float64Array(grid.size), im = new Float64Array(grid.size);
  for (let j = 0; j < grid.size; j++) {
    const x = x0 + dx * j, z = (x - center) / sigma, angle = k * x;
    const envelope = Math.exp(-0.25 * z * z);
    re[j] = envelope * Math.cos(angle);
    im[j] = envelope * Math.sin(angle);
  }
  const amp = Math.sqrt(norm2(grid, { re, im }));
  if (!(amp > 0)) throw new RangeError('Gaussian cannot be resolved on this grid');
  for (let j = 0; j < grid.size; j++) {
    re[j] = re[j]! / amp;
    im[j] = im[j]! / amp;
  }
  validateWave(grid, { re, im });
  return { re, im };
}

/** No initial normalization here: the input probability remains the denominator. */
export function createScatteringState(grid: ScatteringGrid, wave: ScatteringWave): ScatteringState {
  const initialNorm = norm2(grid, wave);
  if (!(initialNorm > 0)) throw new RangeError('incoming probability must be positive');
  return {
    wave: { re: wave.re.slice(), im: wave.im.slice() },
    time: 0, absorbedLeft: 0, absorbedRight: 0, initialNorm,
  };
}

/**
 * Sample a real static barrier at x_j. Each rectangle is [left,right).
 * For 'double', width is per slab; gap is the inner face-to-face distance.
 * A positive gap must contain a grid point. Gaussian sigma is the SD of the
 * potential shape, not the wavefunction. Check the tails at the periodic seam.
 */
export function barrierPotential(grid: ScatteringGrid, spec: ScatteringBarrier): Float64Array {
  const dx = validateGrid(grid), x0 = grid.origin ?? 0, x1 = x0 + grid.length;
  const { center, height } = spec;
  if (!(Number.isFinite(center) && x0 <= center && center < x1 &&
        Number.isFinite(height) && height >= 0)) throw new RangeError('invalid barrier center or height');
  const v = new Float64Array(grid.size);
  if (spec.kind === 'gaussian') {
    if (!(spec.sigma > 0 && Number.isFinite(spec.sigma))) throw new RangeError('invalid barrier sigma');
    let peak = 0;
    for (let j = 0; j < grid.size; j++) {
      const z = (x0 + dx * j - center) / spec.sigma;
      v[j] = height * Math.exp(-0.5 * z * z);
      peak = Math.max(peak, v[j]!);
    }
    if (height > 0 && !(peak > 0)) throw new RangeError('Gaussian barrier not resolved');
    return v;
  }
  if (spec.kind !== 'rectangular' && spec.kind !== 'double') throw new RangeError('unknown barrier');
  const width = spec.width, gap = spec.kind === 'double' ? spec.gap : 0;
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(gap) && gap >= 0))
    throw new RangeError('invalid slab width or gap');
  const innerL = center - gap / 2, innerR = center + gap / 2;
  const outerL = spec.kind === 'double' ? innerL - width : center - width / 2;
  const outerR = spec.kind === 'double' ? innerR + width : center + width / 2;
  if (!(x0 <= outerL && outerL < outerR && outerR <= x1))
    throw new RangeError('barrier must fit entirely within the domain');
  let nLeft = 0, nGap = 0, nRight = 0;
  for (let j = 0; j < grid.size; j++) {
    const x = x0 + j * dx;
    if (x < outerL || x >= outerR) continue;
    if (spec.kind === 'rectangular' || x < innerL) { v[j] = height; nLeft++; }
    else if (x >= innerR) { v[j] = height; nRight++; }
    else nGap++;
  }
  if (!nLeft || (spec.kind === 'double' && (!nRight || (gap > 0 && !nGap))))
    throw new RangeError('unresolved slab or gap');
  return v;
}

/**
 * Strang half V−iW / full k²/2 / half V−iW. The optional absorber W is an
 * explicit diagnostic arm. Its left and right arrays must have nonnegative,
 * nonoverlapping ordered support. No norm defect is charged to the absorber.
 * External code must also keep absorption outside the interaction/reading zone.
 * Steps reuse their phase factors; sample often enough to track edge arrivals.
 */
export function advanceScattering(
  grid: ScatteringGrid, state: ScatteringState, potential: Float64Array,
  dt: number, steps: number, absorber?: ScatteringAbsorber,
): ScatteringState {
  const dx = validateGrid(grid), n = grid.size;
  validateWave(grid, state.wave);
  if (!(Number.isFinite(dt) && dt > 0 && Number.isSafeInteger(steps) && steps > 0 &&
        Number.isFinite(state.time) && state.time >= 0 && Number.isFinite(state.initialNorm) &&
        state.initialNorm > 0 && Number.isFinite(state.absorbedLeft) && state.absorbedLeft >= 0 &&
        Number.isFinite(state.absorbedRight) && state.absorbedRight >= 0))
    throw new RangeError('invalid step count, clock or probability ledger');
  if (!(potential instanceof Float64Array && potential.length === n) ||
      (absorber !== undefined &&
       (!(absorber.left instanceof Float64Array && absorber.left.length === n) ||
        !(absorber.right instanceof Float64Array && absorber.right.length === n))))
    throw new RangeError('potential and absorption profiles must match grid');
  const { initialNorm } = state;
  let { time, absorbedLeft, absorbedRight } = state;
  const re = state.wave.re.slice(), im = state.wave.im.slice();
  const vr = new Float64Array(n), vi = new Float64Array(n);
  const kr = new Float64Array(n), ki = new Float64Array(n);
  // Positive entries are left losses; negative entries designate the right side.
  const loss = new Float64Array(n);
  let sawRight = false;
  for (let j = 0; j < n; j++) {
    const wl = absorber ? absorber.left[j]! : 0, wr = absorber ? absorber.right[j]! : 0;
    if (wr > 0) sawRight = true;
    if (!(Number.isFinite(wl) && wl >= 0 && Number.isFinite(wr) && wr >= 0) ||
        (sawRight && wl > 0)) throw new RangeError('invalid, reversed or overlapping CAP profiles');
    const halfPhase = -0.5 * potential[j]! * dt;
    const k = 2 * Math.PI * (j < n / 2 ? j : j - n) / grid.length;
    const freePhase = -0.5 * dt * k * k, opacity = (wl + wr) * dt;
    if (!(Number.isFinite(halfPhase) && Number.isFinite(freePhase) && Number.isFinite(opacity)))
      throw new RangeError('non-finite split operator');
    const attenuation = Math.exp(-0.5 * opacity);
    vr[j] = attenuation * Math.cos(halfPhase);
    vi[j] = attenuation * Math.sin(halfPhase);
    kr[j] = Math.cos(freePhase);
    ki[j] = Math.sin(freePhase);
    if (opacity > 0) loss[j] = (wl > 0 ? -1 : 1) * Math.expm1(-opacity);
  }
  function applyHalfPotential(): void {
    let left = 0, right = 0;
    for (let j = 0; j < n; j++) {
      const ar = re[j]!, ai = im[j]!, p = loss[j]!;
      // Amplitude exp(−W·dt/2) makes the density loss fraction 1−exp(−W·dt).
      if (p > 0) left += (ar * ar + ai * ai) * p;
      else if (p < 0) right -= (ar * ar + ai * ai) * p;
      re[j] = ar * vr[j]! - ai * vi[j]!;
      im[j] = ar * vi[j]! + ai * vr[j]!;
    }
    absorbedLeft += dx * left;
    absorbedRight += dx * right;
  }
  for (let s = 0; s < steps; s++) {
    const next = time + dt;
    if (!Number.isFinite(next) || !(next > time)) throw new RangeError('time step not representable');
    applyHalfPotential();
    fftInPlace(re, im);
    for (let j = 0; j < n; j++) {
      const ar = re[j]!, ai = im[j]!;
      re[j] = ar * kr[j]! - ai * ki[j]!;
      im[j] = ar * ki[j]! + ai * kr[j]!;
    }
    fftInPlace(re, im, true);
    applyHalfPotential();
    time = next;
  }
  if (!Number.isFinite(absorbedLeft) || !Number.isFinite(absorbedRight))
    throw new RangeError('non-finite absorption ledger');
  validateWave(grid, { re, im });
  return { wave: { re, im }, time, absorbedLeft, absorbedRight, initialNorm };
}

export function stepScattering(
  grid: ScatteringGrid, state: ScatteringState, potential: Float64Array,
  dt: number, absorber?: ScatteringAbsorber,
): ScatteringState {
  return advanceScattering(grid, state, potential, dt, 1, absorber);
}

/** Stationary comparisons. Exterior V=0, ℏ=m=1. Width is per rectangle.
 * Internal transfer coordinates are (ψ,ψ'/k). Factor exp(logScale) out
 * of each evanescent layer; neither cosh nor sinh needs to overflow.
 */
function scatteringLayer(energy: number, height: number, width: number) {
  if (![energy, height, width].every(x => Number.isFinite(x) && x >= 0))
    throw new RangeError("nonnegative finite energy, height and width required");
  if (width === 0 || height === 0) return 1;
  if (energy === 0) return 0; // k→0+ for a nonempty positive barrier
  const k = Math.SQRT2 * Math.sqrt(energy);
  const z = Math.SQRT2 * Math.sqrt(Math.abs(energy - height)) * width;
  if (!Number.isFinite(z)) throw new RangeError("barrier phase outside numeric range");
  const evanescent = energy < height;
  const logScale = evanescent ? z : 0;
  const c = evanescent ? 0.5 * (1 + Math.exp(-2*z)) : Math.cos(z);
  const s = z === 0 ? 1 : evanescent ? -0.5 * Math.expm1(-2*z) / z : Math.sin(z) / z;
  // b=(M12+M21)/2=height*width*sinc(z)/k before exponential scaling.
  // At E=V this yields T=1/(1+V*width²/2), without a threshold switch.
  const logB = Math.log(height) + Math.log(width) + Math.log(Math.abs(s))
    - Math.log(k) + logScale;
  return { k, c, s, logScale, logB };
}

function scatteringFromLogMismatch(logAbs: number): number {
  if (Number.isNaN(logAbs)) throw new RangeError("indeterminate transfer coefficient");
  if (logAbs <= 0) return 1 / (1 + Math.exp(2 * logAbs));
  const e = Math.exp(-2 * logAbs);
  return e / (1 + e); // May underflow; a floating zero need not be physical zero.
}

export function rectangularTransmission(energy: number, height: number, width: number): number {
  const m = scatteringLayer(energy, height, width);
  return typeof m === "number" ? m : scatteringFromLogMismatch(m.logB);
}

/** Two identical rectangles separated by a free interval of length gap.
 * For layer M and free rotation F, the mismatch of M F M is b·tr(M F).
 * Phase cancellation at an exponentially narrow resonance can exceed
 * double precision: refine the energy mesh and check an independent solver.
 */
export function doubleBarrierTransmission(
  energy: number, height: number, width: number, gap: number,
): number {
  if (!Number.isFinite(gap) || gap < 0) throw new RangeError("invalid free gap");
  const m = scatteringLayer(energy, height, width);
  if (typeof m === "number") return m;
  if (gap === 0) return rectangularTransmission(energy, height, 2*width);
  const theta = m.k * gap;
  const halfTrace = m.c * Math.cos(theta)
    - (energy + (energy - height)) * (width * m.s) * (Math.sin(theta) / m.k);
  if (!Number.isFinite(halfTrace)) throw new RangeError("gap transfer outside numeric range");
  if (halfTrace === 0) return 1;
  return scatteringFromLogMismatch(m.logB + m.logScale + Math.LN2 + Math.log(Math.abs(halfTrace)));
}

export interface TransmissionAverage {
  total: number;
  conditionalForward: number | null;
  forwardMass: number;
  backwardMass: number;
  zeroMass: number;
  nyquistMass: number;
}

/** Average the stationary transmission over the ACTUAL incident spectrum.
 * total has all initial mass in its denominator, not just forward mass.
 * conditionalForward is separately normalized. Zero, negative and ambiguous
 * Nyquist bins never call the stationary solver. No velocity weighting.
 */
export function momentumAverageTransmission(
  g: ScatteringGrid, w: ScatteringWave, transmission: (energy: number) => number,
): TransmissionAverage {
  validateWave(g, w);
  const re = w.re.slice(), im = w.im.slice(), n = g.size;
  fftInPlace(re, im);
  let scale = 0;
  for (let i = 0; i < n; i++) scale = Math.max(scale, Math.abs(re[i]!), Math.abs(im[i]!));
  if (!(scale > 0) || !Number.isFinite(scale)) throw new RangeError("invalid incident spectrum");
  let f = 0, b = 0, zero = 0, ny = 0, weighted = 0;
  for (let i = 0; i < n; i++) {
    const weight = (re[i]! / scale) ** 2 + (im[i]! / scale) ** 2;
    if (i === 0) zero = weight;
    else if (i === n / 2) ny = weight;
    else if (i > n / 2) b += weight;
    else if (weight > 0) {
      const k = (2 * Math.PI * i) / g.length;
      const energy = 0.5 * k * k;
      if (!(energy > 0) || !Number.isFinite(energy)) throw new RangeError("invalid spectral energy");
      const t = transmission(energy);
      if (!Number.isFinite(t) || t < 0 || t > 1) throw new RangeError("invalid reference transmission");
      weighted += weight * t;
      f += weight;
    }
  }
  const sum = f + b + zero + ny;
  return { total: weighted / sum, conditionalForward: f > 0 ? weighted / f : null,
    forwardMass: f / sum, backwardMass: b / sum, zeroMass: zero / sum, nyquistMass: ny / sum };
}

export interface ResonancePeak {
  index: number;
  energy: number;
  transmission: number;
  halfMaximumWidth: number | null;
}

/** A sampled maximum in a preselected energy range, not a fit or a lifetime.
 * Tied maxima / endpoint peaks are unresolved. Width is absolute FWHM
 * (zero baseline), linearly interpolated on strictly descending shoulders;
 * clipped shoulders or another rising flank before a crossing give null.
 */
export function resonancePeak(
  energies: ArrayLike<number>, values: ArrayLike<number>,
): ResonancePeak | null {
  const n = energies.length;
  if (!Number.isSafeInteger(n) || n < 0 || n !== values.length) throw new RangeError("scan length mismatch");
  let index = 0, tied = false;
  for (let i = 0; i < n; i++) {
    const x = energies[i]!, y = values[i]!;
    if (!Number.isFinite(x) || x < 0 || (i > 0 && x <= energies[i-1]!) ||
        !Number.isFinite(y) || y < 0)
      throw new RangeError("scan requires ascending energies and finite nonnegative samples");
    if (y > values[index]!) { index = i; tied = false; }
    else if (i !== index && y === values[index]!) tied = true;
  }
  if (n < 3 || tied || index === 0 || index === n-1) return null;
  const peak = values[index]!, half = peak / 2;
  function crossing(dir: 1 | -1): number | null {
    if (half === 0) return null;
    for (let j = index + dir; j >= 0 && j < n; j += dir) {
      const i = j - dir, yi = values[i]!, yj = values[j]!;
      if (yj >= yi) return null;
      if (yj <= half) {
        if (yj === half && values[j+dir] === half) return null;
        return energies[i]! + ((yi-half)/(yi-yj)) * (energies[j]! - energies[i]!);
      }
    }
    return null;
  }
  const left = crossing(-1), right = crossing(1);
  return { index, energy: energies[index]!, transmission: peak,
    halfMaximumWidth: left === null || right === null || right <= left ? null : right - left };
}

/** Cuts in physical coordinates. Enclose both slabs AND the cavity for a double
 * barrier; for a Gaussian, fix the tail convention before the run. */
export interface ScatteringCuts { left: number; right: number; guardWidth: number }
export interface ScatteringRead {
  time: number;
  R: number; T: number; U: number; A: number;
  Aleft: number; Aright: number;
  closure: number; residual: number;
  leftGuard: number; rightGuard: number;
}

/**
 * Before separation, R and T are just left and right regional probabilities:
 * the incident packet also contributes to R. U is the middle-region mass.
 * All terms use the original norm. The guards are subsets, not extra mass.
 * No inferred loss, conditioning on exits, or division by the surviving norm.
 */
export function readScattering(
  g: ScatteringGrid, state: ScatteringState, cuts: ScatteringCuts,
): ScatteringRead {
  const dx = validateGrid(g), x0 = g.origin ?? 0, x1 = x0 + g.length;
  const { wave, time, initialNorm, absorbedLeft, absorbedRight } = state;
  const { left, right, guardWidth } = cuts;
  validateWave(g, wave);
  if (![left, right, guardWidth].every(Number.isFinite) ||
      !(guardWidth >= dx && x0 + guardWidth <= left && left < right && right <= x1 - guardWidth))
    throw new RangeError('cuts must leave room for both edge guards');
  if (![time, initialNorm, absorbedLeft, absorbedRight].every(Number.isFinite) ||
      !(time >= 0 && initialNorm > 0 && absorbedLeft >= 0 && absorbedRight >= 0))
    throw new RangeError('invalid clock, initial norm or CAP ledger');
  const sums = new Float64Array(5), carry = new Float64Array(5);
  function add(bin: number, val: number): void {
    const y = val - carry[bin]!, s = sums[bin]! + y;
    carry[bin] = (s - sums[bin]!) - y;
    sums[bin] = s;
  }
  let sawMiddle = false, sawLeftGuard = false, sawRightGuard = false;
  for (let j = 0; j < g.size; j++) {
    const x = x0 + j * dx, re = wave.re[j]!, im = wave.im[j]!;
    const density = re * re + im * im;
    if (x < left) add(0, density);
    else if (x < right) { add(1, density); sawMiddle = true; }
    else add(2, density);
    if (x < x0 + guardWidth) { add(3, density); sawLeftGuard = true; }
    if (x >= x1 - guardWidth) { add(4, density); sawRightGuard = true; }
  }
  if (!sawMiddle || !sawLeftGuard || !sawRightGuard)
    throw new RangeError('unresolved central region or edge guard');
  const fraction = (i: number) => sums[i]! * dx / initialNorm;
  const R = fraction(0), U = fraction(1), T = fraction(2);
  const Aleft = absorbedLeft / initialNorm, Aright = absorbedRight / initialNorm;
  const A = Aleft + Aright, closure = R + T + U + A;
  const leftGuard = fraction(3), rightGuard = fraction(4);
  if (![closure, leftGuard, rightGuard].every(Number.isFinite))
    throw new RangeError('non-finite scattering measurement');
  return {time, R, T, U, A, Aleft, Aright, closure, residual: 1 - closure, leftGuard, rightGuard};
}

/**
 * Purely ballistic estimate of the first possible entrance into EITHER guard
 * from a caller-declared effective initial interval and speed bound. In these
 * units group speed is |k|. Neither a Gaussian nor a Schrödinger evolution has
 * a strict finite-speed support bound. Record the excluded tails separately.
 */
export function ballisticBoundaryTime(
  g: ScatteringGrid,
  {leftmost, rightmost, maxSpeed, guardWidth}: {
    leftmost: number; rightmost: number; maxSpeed: number; guardWidth: number;
  },
): number {
  const dx = validateGrid(g), lo = g.origin ?? 0, hi = lo + g.length;
  if (![leftmost, rightmost, maxSpeed, guardWidth].every(Number.isFinite) ||
      !(lo <= leftmost && leftmost <= rightmost && rightmost < hi &&
        maxSpeed > 0 && guardWidth >= dx && guardWidth < g.length / 2))
    throw new RangeError('invalid initial extent, speed or guards');
  const distance = Math.min(leftmost - (lo + guardWidth), hi - guardWidth - rightmost);
  const time = Math.max(0, distance) / maxSpeed;
  if (!Number.isFinite(time)) throw new RangeError('non-finite arrival estimate');
  return time;
}

export interface ReadWindowOptions {
  /** Strictly positive clearance time from an independent matched free arm. */
  notBefore: number;
  maxU: number;
  /** Maximum allowed on EACH side separately. */
  maxGuard: number;
  maxA: number;
  maxResidual: number;
  holdTime: number;
  maxSampleGap: number;
  /** Optional external cutoff in the same clock, never used to reopen a window. */
  boundaryArrivalTime?: number;
}
export interface ScatteringWindow {
  status: 'ready' | 'unavailable';
  startTime: number | null; endTime: number | null;
  boundaryTime: number | null;
  reason: string | null;
}

/**
 * First eligible observed interval, ending as soon as holdTime is covered.
 * Scan one unchanged run, starting at t=0. A guard crossing permanently closes
 * that run, even when the guard clears later. boundaryTime is the earlier of the
 * first observed over-limit sample and the optional external cutoff; null means
 * unknown, not infinity. A missing span cannot certify absence of a wrap.
 * This is a sampling diagnostic only: test denser sampling and a larger domain.
 */
export function selectReadWindow(
  rows: ReadonlyArray<ScatteringRead>, opts: ReadWindowOptions,
): ScatteringWindow {
  const {notBefore, maxU, maxGuard, maxA, maxResidual, holdTime, maxSampleGap} = opts;
  let boundaryTime = opts.boundaryArrivalTime ?? null;
  if (![notBefore, maxU, maxGuard, maxA, maxResidual, holdTime, maxSampleGap].every(Number.isFinite) ||
      !(notBefore > 0 && maxU >= 0 && maxGuard >= 0 && maxA >= 0 &&
        maxResidual >= 0 && holdTime >= 0 && maxSampleGap > 0) ||
      (boundaryTime !== null && !(Number.isFinite(boundaryTime) && boundaryTime >= 0)))
    throw new RangeError('invalid read-window conditions');
  const unavailable = (reason: string): ScatteringWindow =>
    ({status:'unavailable', startTime:null, endTime:null, boundaryTime, reason});
  if (rows.length === 0) return unavailable('empty_trace');
  if (rows[0]!.time !== 0) return unavailable('missing_initial_sample');
  let prev: ScatteringRead | undefined;
  for (const r of rows) {
    if (![r.time,r.R,r.T,r.U,r.A,r.Aleft,r.Aright,r.closure,r.leftGuard,r.rightGuard]
          .every(v => Number.isFinite(v) && v >= 0) || !Number.isFinite(r.residual))
      return unavailable('invalid_sample');
    if (prev && !(r.time > prev.time)) return unavailable('unordered_trace');
    if (prev && (r.Aleft < prev.Aleft || r.Aright < prev.Aright))
      return unavailable('inconsistent_absorption_history');
    if ((r.leftGuard > maxGuard || r.rightGuard > maxGuard) &&
        (boundaryTime === null || r.time < boundaryTime)) boundaryTime = r.time;
    prev = r;
  }
  let start: number | null = null;
  let reason = 'incident_not_cleared';
  prev = undefined;
  for (const r of rows) {
    if (boundaryTime !== null && r.time >= boundaryTime) return unavailable('boundary_cutoff');
    if (prev && r.time - prev.time > maxSampleGap) return unavailable('sampling_gap');
    prev = r;
    if (r.A > maxA) return unavailable('absorption_limit');
    if (Math.abs(r.residual) > maxResidual || Math.abs(1 - r.closure) > maxResidual ||
        Math.abs(1 - (r.R + r.T + r.U + r.A)) > maxResidual ||
        Math.abs(r.A - (r.Aleft + r.Aright)) > maxResidual)
      return unavailable('probability_ledger');
    if (r.time < notBefore) continue;
    if (r.U > maxU) { start = null; reason = 'unseparated'; continue; }
    if (start === null) start = r.time;
    if (r.time - start >= holdTime) return {
      status:'ready', startTime:start, endTime:r.time, boundaryTime, reason:null,
    };
    reason = 'insufficient_hold';
  }
  return unavailable(reason);
}

/**
 * Independent open-lead stationary solve on a uniform grid, with one sampled
 * potential value at each site and V=0 outside. Uses the centered spatial
 * difference equation, NOT the periodic split-step solver or continuum
 * formula. Lattice lead dispersion is E dx²=1−cos(k dx) for ħ=m=1.
 * Meaningful comparison to continuum needs grid convergence and a negligible
 * V tail at the endpoint; R+T alone does not test either approximation.
 */
export function stationaryGridScattering(
  grid: ScatteringGrid, potential: Float64Array, energy: number,
): {R:number; T:number; closure:number; logT:number} {
  const dx = validateGrid(grid);
  if (!(potential instanceof Float64Array) || potential.length !== grid.size)
    throw new RangeError("one stationary potential sample per grid site required");
  const eh = energy * dx * dx;
  if (!(eh > 0 && eh < 2 && Number.isFinite(energy)))
    throw new RangeError("stationary lattice leads require a positive energy inside the numerical band");
  const co = 1 - eh, si = Math.sqrt(eh * (2 - eh));
  // With unit outgoing wave at index G, index G-1 is fixed by the free
  // equation at G. Back-propagate to the two samples -1 and 0.
  let nextR = 1, nextI = 0, currR = co, currI = -si, logScale = 0;
  for (let j = grid.size - 1; j >= 0; --j) {
    const v = potential[j]!;
    const coeff = 2 * (1 + (v - energy)*dx*dx);
    if (!Number.isFinite(coeff)) throw new RangeError("stationary recurrence coefficient overflow");
    const pre = Math.abs(coeff);
    if (pre > 1e100) {
      nextR /= pre; nextI /= pre; currR /= pre; currI /= pre;
      logScale += Math.log(pre);
    }
    const prevR = coeff*currR - nextR, prevI = coeff*currI - nextI;
    nextR = currR; nextI = currI; currR = prevR; currI = prevI;
    const mag = Math.max(Math.abs(currR),Math.abs(currI),Math.abs(nextR),Math.abs(nextI));
    if (!Number.isFinite(mag) || mag === 0) throw new RangeError("stationary recurrence outside arithmetic range");
    if (mag > 1e100 || mag < 1e-100) {
      currR /= mag; currI /= mag; nextR /= mag; nextI /= mag;
      logScale += Math.log(mag);
    }
  }
  // Solve u[0]=a+b and u[-1]=a e^-ikdx + b e^ikdx.
  const incoming = Math.hypot(co*nextR - si*nextI - currR, si*nextR + co*nextI - currI);
  const reflected = Math.hypot(currR - co*nextR - si*nextI, currI - co*nextI + si*nextR);
  if (!(incoming > 0) || !Number.isFinite(incoming+reflected))
    throw new RangeError("stationary incident normalization unresolved");
  const logT = 2*(Math.log(2*si) - Math.log(incoming) - logScale);
  const T = Math.exp(logT), R = (reflected/incoming)**2, closure = T+R;
  if (!Number.isFinite(closure)) throw new RangeError("non-finite stationary flux");
  return {R,T,closure,logT};
}
