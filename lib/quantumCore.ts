// quantumCore.ts · shared core of the quantum module family (#299, #305-#308).
// Neutral home for the parts the five modules used to carry as private copies:
// the grid/wave types, grid and wave validation, the compensated norm, the
// radix-2 FFT, the signed-bin wavenumber, the barrier-scattering readout
// shared by #299 and #306, the packet sampler and plane wave shared by #305
// and #308, and the Philox uniform core shared by #299 and #307. The
// implementations are the former per-module copies moved unchanged;
// module-specific physics and potentials stay in their own modules.
export interface QuantumGrid { size: number; length: number; origin?: number }
export interface Wave { re: Float64Array; im: Float64Array }

/** x_j = (origin ?? 0) + j Δx, j = 0,...,size-1. No duplicated endpoint. */
export function validateGrid(grid: QuantumGrid): number {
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

/** Zero is a valid field, but not a normalizable state. */
export function validateWave(grid: QuantumGrid, wave: Wave): void {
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
export function norm2(grid: QuantumGrid, wave: Wave): number {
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

/** FFT bins are unshifted; the Nyquist bin uses the negative representative. */
export function waveNumber(grid: QuantumGrid, bin: number): number {
  validateGrid(grid);
  if (!Number.isInteger(bin) || bin < 0 || bin >= grid.size) throw new RangeError('invalid FFT bin');
  const mode = bin < grid.size / 2 ? bin : bin - grid.size;
  const k = 2 * Math.PI * mode / grid.length;
  if (!Number.isFinite(k)) throw new RangeError('wavenumber overflow');
  return k;
}

// Scattering readout shared by the barrier (#299) and scattering (#306)
// modules: the spectrum-averaged stationary transmission, the regional
// R/T/U/A readout against the original norm, the ballistic guard-arrival
// bound and the read-window selection. Both modules re-export these under
// their historical names (readBarrier in #299, readScattering in #306).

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
  g: QuantumGrid, w: Wave, transmission: (energy: number) => number,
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

/** Physical cuts: enclose the barrier with a central [left,right) region. */
export interface ScatteringCuts { left: number; right: number; guardWidth: number }
export interface ScatteringRead {
  time: number;
  R: number; T: number; U: number; A: number;
  Aleft: number; Aright: number;
  closure: number; residual: number;
  leftGuard: number; rightGuard: number;
}

/** Absorption-ledger state consumed by the scattering readout: a wave, its
 * clock and the RAW cumulative losses against the original norm (losses and
 * initialNorm are ∫|ψ|² dx, not fractions). #299 BarrierState and #306
 * ScatteringState both have exactly this shape. */
export interface ScatteringLedgerState {
  wave: Wave; time: number; initialNorm: number;
  absorbedLeft: number; absorbedRight: number;
}

/**
 * Before separation, R and T are just left and right regional probabilities:
 * the incident packet also contributes to R. U is the middle-region mass.
 * All terms use the original norm. The guards are subsets, not extra mass.
 * No inferred loss, conditioning on exits, or division by the surviving norm.
 */
export function readScattering(
  g: QuantumGrid, state: ScatteringLedgerState, cuts: ScatteringCuts,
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
  g: QuantumGrid,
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

// Initial-state generation shared by the phase (#305) and spin (#308)
// modules: the packet sampler and the plane wave were carried as identical
// copies by both. The sampler returns the UNNORMALIZED field; each module
// normalizes with its own preparation, whose rejection check and message
// are module-specific and stay in the modules.

export interface PacketSpec { center: number; sigma: number; k?: number }

/**
 * Sample exp[-(x-center)^2/(4 sigma^2) + i k x] WITHOUT normalization.
 * sigma is the untruncated density SD, not amplitude width. This is a
 * finite window, not a sum over images: check both boundary tails and
 * spectral margins before free flight.
 */
export function sampleGaussianPacket(grid: QuantumGrid, spec: PacketSpec): Wave {
  const dx = validateGrid(grid), x0 = grid.origin ?? 0;
  const { center, sigma, k = 0 } = spec;
  if (!(center >= x0 && center < x0 + grid.length) || !Number.isFinite(center) ||
      !(sigma > 0) || !Number.isFinite(sigma) || !Number.isFinite(k) ||
      Math.abs(k) * dx >= Math.PI)
    throw new RangeError("invalid Gaussian center, width or unresolved carrier");
  const re = new Float64Array(grid.size), im = new Float64Array(grid.size);
  for (let j = 0; j < grid.size; j++) {
    const x = x0 + j * dx, z = (x - center) / sigma, angle = k * x;
    const env = Math.exp(-0.25 * z * z);
    re[j] = env * Math.cos(angle);
    im[j] = env * Math.sin(angle);
  }
  return { re, im };
}

/** Periodic e^(i 2π mode x/L)/√L. Excludes the ambiguous Nyquist mode. */
export function planeWave(grid: QuantumGrid, mode: number): Wave {
  validateGrid(grid);
  if (!Number.isSafeInteger(mode) || Math.abs(mode) >= grid.size / 2)
    throw new RangeError("mode outside the open Nyquist band");
  const re = new Float64Array(grid.size), im = new Float64Array(grid.size);
  const offset = ((grid.origin ?? 0) % grid.length) / grid.length;
  const amplitude = 1 / Math.sqrt(grid.length);
  for (let j = 0; j < grid.size; j++) {
    const angle = 2 * Math.PI * mode * (offset + j / grid.size);
    re[j] = amplitude * Math.cos(angle);
    im[j] = amplitude * Math.sin(angle);
  }
  return { re, im };
}

// Philox2x32-10 uniform core shared by the Born display stream (#299) and
// the measurement/display streams (#307). The domain bit is the caller's
// choice: #299 always sets it (its stream is display-only), #307 selects
// it per channel. The stream version strings and the stream state types
// stay in their own modules, unchanged.

/** Stateless Philox2x32-10 block, counter=(lo,hi|domain), key=seed.
 * Integer products for the high word use 16-bit limbs exactly. One block
 * yields one 53-bit uniform [0,1), not a cryptographic random source. */
export function philoxUniform(seed: number, index: number, domain: boolean): number {
  let x = index >>> 0;
  let y = Math.floor(index / 4294967296) + (domain ? 0x80000000 : 0);
  let key = seed;
  for (let round = 0; round < 10; ++round) {
    const u = x >>> 16, v = x & 0xffff;
    const middle = u * 0xd193 + v * 0xd256 + Math.floor(v * 0xd193 / 65536);
    const high = u * 0xd256 + Math.floor(middle / 65536);
    const lo = Math.imul(x, 0xd256d193);
    x = (high ^ y ^ key) >>> 0;
    y = lo >>> 0;
    key = (key + 0x9e3779b9) >>> 0;
  }
  return ((x >>> 5) * 67108864 + (y >>> 6)) / 9007199254740992;
}
