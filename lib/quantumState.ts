// quantumState.ts · #299 stage 1 · one spatial dimension, ħ = m = 1.
// Only fftInPlace changes caller-owned buffers. No UI, persistence, external FFT,
// shared mutable registry, or implicit rescaling during real time evolution.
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

export function createGrid(config: { length: number; size?: number; origin?: number }): QuantumGrid {
  const grid = { length: config.length, size: config.size ?? 1024, origin: config.origin ?? 0 };
  validateGrid(grid);
  return grid;
}

export function normalizeWave(grid: QuantumGrid, wave: Wave): Wave {
  const norm = Math.sqrt(norm2(grid, wave));
  if (!(norm > 0)) throw new RangeError('zero or underflowed norm');
  const re = new Float64Array(wave.re), im = new Float64Array(wave.im);
  for (let j = 0; j < grid.size; j++) {
    re[j] = re[j]! / norm;
    im[j] = im[j]! / norm;
  }
  validateWave(grid, { re, im });
  return { re, im };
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

export type Potential =
  | { kind: 'free' }
  | { kind: 'oscillator'; center?: number; omega?: number }
  | { kind: 'barrier'; center: number; width: number; height: number }
  | { kind: 'well' };

/**
 * V(x_j) on the periodic grid. A rectangular barrier is half-open [left,right).
 * The infinite well is a DOMAIN restriction, not a tall barrier: the periodic
 * grid of length 2L represents an odd extension of a Dirichlet state on [0,L]
 * relative to origin. V is zero on the embedding; validateWell is essential.
 */
export function potentialValues(grid: QuantumGrid, p: Potential): Float64Array {
  const dx = validateGrid(grid), origin = grid.origin ?? 0;
  const values = new Float64Array(grid.size);
  switch (p.kind) {
    case 'free':
      return values;
    case 'well':
      if (grid.size < 4) throw new RangeError('well requires at least one interior sample');
      return values;
    case 'oscillator': {
      const center = p.center ?? 0, omega = p.omega ?? 1;
      if (!Number.isFinite(center) || !Number.isFinite(omega) || omega <= 0)
        throw new RangeError('invalid oscillator parameters');
      for (let j = 0; j < grid.size; j++) {
        const z = omega * (origin + j * dx - center);
        values[j] = 0.5 * z * z;
        if (!Number.isFinite(values[j])) throw new RangeError('oscillator potential overflow');
      }
      return values;
    }
    case 'barrier': {
      const { center, width, height } = p;
      const left = center - width / 2, right = center + width / 2;
      if (!Number.isFinite(height) || height < 0 || !Number.isFinite(center) ||
          !Number.isFinite(width) || !(origin <= left && left < right && right <= origin + grid.length))
        throw new RangeError('expected a non-wrapping rectangular barrier inside the grid');
      let count = 0;
      for (let j = 0; j < grid.size; j++) {
        const x = origin + j * dx;
        if (left <= x && x < right) { values[j] = height; count++; }
      }
      if (count === 0 && height > 0) throw new RangeError('barrier unresolved on this grid');
      return values;
    }
    default:
      throw new RangeError('unknown potential');
  }
}

/** Structural roundoff guard only, not a physical acceptance threshold. */
export function validateWell(grid: QuantumGrid, wave: Wave): void {
  validateWave(grid, wave);
  const n = grid.size;
  if (n < 4) throw new RangeError('well requires grid.size >= 4');
  let scale = 0, defect = 0;
  for (const a of [wave.re, wave.im]) {
    for (let j = 0; j < n; j++) scale = Math.max(scale, Math.abs(a[j]!));
    defect = Math.max(defect, Math.abs(a[0]!), Math.abs(a[n / 2]!));
    for (let j = 1; j < n / 2; j++)
      defect = Math.max(defect, Math.abs(a[j]! + a[n - j]!));
  }
  if (defect > 128 * Number.EPSILON * (1 + Math.log2(n)) * scale)
    throw new RangeError('well requires an odd periodic extension with both wall nodes zero');
}

// Only repair roundoff in an already validated odd field. No norm correction.
function enforceOdd(grid: QuantumGrid, wave: Wave): void {
  validateWell(grid, wave);
  const n = grid.size;
  for (const a of [wave.re, wave.im]) {
    a[0] = a[n / 2] = 0;
    for (let j = 1; j < n / 2; j++) {
      const s = 0.5 * (a[j]! - a[n - j]!);
      a[j] = s; a[n - j] = -s;
    }
  }
}

function rotationTable(n: number, angle: (j: number) => number): Wave {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const theta = angle(j);
    if (!Number.isFinite(theta)) throw new RangeError('non-finite phase increment');
    re[j] = Math.cos(theta); im[j] = Math.sin(theta);
  }
  return { re, im };
}

function applyRotation(w: Wave, table: Wave): void {
  for (let j = 0; j < w.re.length; j++) {
    const a = w.re[j]!, b = w.im[j]!, c = table.re[j]!, s = table.im[j]!;
    w.re[j] = c * a - s * b;
    w.im[j] = s * a + c * b;
  }
}

/**
 * Real time only. Strang: X(dt/2), F, K(dt), inverse F, X(dt/2).
 * Static real V; X(t)=exp(-i V t), K(t)=exp(-i k²t/2). No imaginary
 * projection, boundary absorber or stepwise normalization. Negative dt is
 * the reverse map. All outputs, including a zero-step copy, own their buffers.
 */
export function advanceReal(
  grid: QuantumGrid, wave: Wave, p: Potential, dt: number, steps = 1,
): Wave {
  validateWave(grid, wave);
  if (!Number.isFinite(dt) || !Number.isSafeInteger(steps) || steps < 0)
    throw new RangeError('expected finite dt and nonnegative integer steps');
  const V = potentialValues(grid, p);
  const out = { re: new Float64Array(wave.re), im: new Float64Array(wave.im) };
  if (p.kind === 'well') validateWell(grid, out);
  if (!steps || dt === 0) return out;
  const X = p.kind === 'free' || p.kind === 'well'
    ? undefined : rotationTable(grid.size, j => -0.5 * dt * V[j]!);
  const K = rotationTable(grid.size, j => {
    const k = waveNumber(grid, j);
    return -0.5 * dt * k * k;
  });
  for (let i = 0; i < steps; i++) {
    if (X) applyRotation(out, X);
    fftInPlace(out.re, out.im);
    applyRotation(out, K);
    fftInPlace(out.re, out.im, true);
    if (X) applyRotation(out, X);
    if (p.kind === 'well') enforceOdd(grid, out);
  }
  validateWave(grid, out);
  return out;
}


/**
 * φ_n on the physical box (origin,origin+L), L=grid.length/2. The odd
 * extension has unit norm over 2L. For position sampling specify 'well':
 * the negative copy is an FFT device, not another physical box.
 */
export function prepareWellEigenstate(grid: QuantumGrid, index: number): Wave {
  validateGrid(grid);
  const n = grid.size, half = n / 2;
  if (!Number.isInteger(index) || index < 1 || index >= half)
    throw new RangeError('well modes are indexed 1 through size/2-1');
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let j = 1; j < half; ++j) {
    // Exact phase-bin residue modulo a power of two, including internal nodes.
    const phaseBin = Math.imul(j, index) & (n - 1);
    const v = phaseBin % half === 0 ? 0 : Math.sin(Math.PI * phaseBin / half);
    re[j] = v; re[n-j] = -v;
  }
  return normalizeWave(grid, {re, im});
}

/**
 * Analytic oscillator eigenfunction, n=0 is the ground state. Scale the
 * normalized Hermite recurrence in pairs to avoid factorials and huge
 * intermediate polynomials. Choose a box with negligible tails at BOTH ends.
 */
export function prepareOscillatorEigenstate(
  grid: QuantumGrid, index: number, options: {center?: number; omega?: number} = {},
): Wave {
  const dx = validateGrid(grid), center = options.center ?? 0, omega = options.omega ?? 1;
  if (!Number.isInteger(index) || index < 0 || index >= grid.size ||
      !Number.isFinite(center) || !(omega > 0) || !Number.isFinite(omega))
    throw new RangeError('invalid oscillator mode or parameters');
  const re = new Float64Array(grid.size), im = new Float64Array(grid.size);
  for (let j = 0; j < grid.size; ++j) {
    const x = Math.sqrt(omega) * ((grid.origin ?? 0) + j*dx - center);
    if (!Number.isFinite(x)) throw new RangeError('oscillator coordinate overflow');
    let prev = 0, now = 1, logScale = -0.5*x*x;
    for (let n = 1; n <= index; ++n) {
      const next = Math.sqrt(2/n)*x*now - Math.sqrt((n-1)/n)*prev;
      prev = now; now = next;
      const scale = Math.max(Math.abs(prev), Math.abs(now));
      if (scale > 1e100) {
        prev /= scale; now /= scale; logScale += Math.log(scale);
      }
    }
    re[j] = now === 0 ? 0 : Math.sign(now)*Math.exp(logScale + Math.log(Math.abs(now)));
  }
  return normalizeWave(grid, {re, im});
}

/** Initial unwrapped Gaussian. sigma is the standard deviation of |ψ|².
 * Require adequate tail clearance and spectral resolution before use. */
export function gaussianPacket(
  grid: QuantumGrid, options: {center: number; sigma: number; k?: number},
): Wave {
  const dx = validateGrid(grid), {center, sigma, k = 0} = options;
  const origin = grid.origin ?? 0;
  if (!(center >= origin && center < origin+grid.length) || !(sigma > 0) ||
      !Number.isFinite(sigma) || !Number.isFinite(k) || Math.abs(k)*dx >= Math.PI)
    throw new RangeError('invalid packet center, density width or unresolved carrier');
  const re = new Float64Array(grid.size), im = new Float64Array(grid.size);
  for (let j = 0; j < grid.size; ++j) {
    const x = origin + j*dx - center, q = x / sigma;
    const a = Math.exp(-0.25*q*q), phi = k*x;
    re[j] = a*Math.cos(phi); im[j] = a*Math.sin(phi);
  }
  return normalizeWave(grid, {re, im});
}

/**
 * Normalized imaginary-time Strang projection, for INITIAL PREPARATION ONLY.
 * A constant energy shift cancels on normalization. No physical clock,
 * no convergence claim, no automatic orthogonalization of excited states.
 */
export function prepareImaginary(
  grid: QuantumGrid, wave: Wave, p: Potential, dtau: number, steps = 1,
): {kind: 'imaginary-preparation'; wave: Wave; elapsedTau: number} {
  if (!(dtau > 0) || !Number.isSafeInteger(steps) || steps < 0 || !Number.isFinite(steps*dtau))
    throw new RangeError('invalid preparation interval');
  const V = potentialValues(grid, p), n = grid.size;
  if (p.kind === 'well') validateWell(grid, wave);
  let out = normalizeWave(grid, wave);
  let minV = Infinity;
  for (let j = 0; j < n; ++j) minV = Math.min(minV, V[j]!);
  const X = new Float64Array(n), K = new Float64Array(n);
  const kMin = p.kind === 'well' ? waveNumber(grid, 1) : 0;
  for (let j = 0; j < n; ++j) {
    X[j] = Math.exp(-0.5*dtau*(V[j]!-minV));
    // The Dirichlet embedding has no DC or Nyquist term.
    if (p.kind === 'well' && (j === 0 || j === n/2)) continue;
    const k = Math.abs(waveNumber(grid, j));
    K[j] = Math.exp(-0.5*dtau*(k-kMin)*(k+kMin));
  }
  const scale = (a: Float64Array): void => {
    for (let j = 0; j < n; ++j) {
      out.re[j] = out.re[j]! * a[j]!;
      out.im[j] = out.im[j]! * a[j]!;
    }
  };
  for (let t = 0; t < steps; ++t) {
    scale(X);
    fftInPlace(out.re, out.im);
    scale(K);
    if (p.kind === 'well') {
      // Enforce the validated odd subspace in Fourier space before inverse FFT.
      for (const a of [out.re, out.im]) for (let j = 1; j < n/2; ++j) {
        const antisymmetric = 0.5*(a[j]!-a[n-j]!);
        a[j] = antisymmetric; a[n-j] = -antisymmetric;
      }
    }
    fftInPlace(out.re, out.im, true);
    scale(X);
    if (p.kind === 'well') enforceOdd(grid, out);
    out = normalizeWave(grid, out);
  }
  return {kind:'imaginary-preparation', wave:out, elapsedTau:steps*dtau};
}

export type BornDomain = 'periodic' | 'well';

/** Display distribution over lattice sites only. Use norm2 separately for
 * raw mass diagnostics; these probabilities condition on the selected domain. */
export function bornProbabilities(
  grid: QuantumGrid, wave: Wave, domain: BornDomain = 'periodic',
): Float64Array {
  const dx = validateGrid(grid);
  if (domain === 'well') validateWell(grid, wave);
  else if (domain === 'periodic') validateWave(grid, wave);
  else throw new RangeError('invalid Born domain');
  const probabilities = new Float64Array(grid.size);
  let total = 0, carry = 0;
  const well = domain === 'well', end = well ? grid.size/2 : grid.size;
  for (let j = well ? 1 : 0; j < end; ++j) {
    const r = wave.re[j]!, i = wave.im[j]!, mass = dx*(r*r+i*i);
    probabilities[j] = mass;
    const y = mass - carry, next = total + y;
    carry = (next-total)-y; total = next;
  }
  if (!(total > 0) || !Number.isFinite(total)) throw new RangeError('invalid Born mass');
  for (let j = 0; j < end; ++j) probabilities[j] = probabilities[j]! / total;
  return probabilities;
}

/** Save and restore all three fields. Display-only stream, not a physical measurement. */
export interface BornRng {
  readonly version: 'philox2x32-10/display-u53/v1';
  readonly seed: number;
  readonly counter: number;
}
export function createBornRng(seed: number): BornRng {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new RangeError('expected uint32 seed');
  return {version:'philox2x32-10/display-u53/v1', seed, counter:0};
}

// Philox2x32-10 with the high domain bit set. High product from 16-bit limbs.
function bornUniform(seed: number, index: number): number {
  let x = index >>> 0, y = Math.floor(index / 4294967296) + 0x80000000, key = seed;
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

/**
 * Inverse CDF, with replacement. Each point is a same-time position sample,
 * never a continuous particle trajectory or a state-changing measurement.
 * Supply the returned rng to continue a stream. Inputs are not mutated.
 */
export function sampleBorn(
  grid: QuantumGrid, wave: Wave, count: number, rng: BornRng, domain: BornDomain = 'periodic',
): {indices: Uint32Array; positions: Float64Array; rng: BornRng} {
  const dx = validateGrid(grid), {seed, counter, version} = rng;
  if (version !== createBornRng(seed).version || !Number.isSafeInteger(counter) || counter < 0 ||
      !Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(counter+count))
    throw new RangeError('invalid Born stream or count');
  const cdf = bornProbabilities(grid, wave, domain);
  let sum = 0, correction = 0;
  for (let j = 0; j < cdf.length; ++j) {
    const p = cdf[j]!, prev = sum;
    sum += p;
    correction += prev >= p ? (prev-sum)+p : (p-sum)+prev;
    cdf[j] = sum+correction;
  }
  const indices = new Uint32Array(count), positions = new Float64Array(count);
  const total = cdf[cdf.length-1]!;
  for (let i = 0; i < count; ++i) {
    const target = bornUniform(seed, counter+i) * total;
    let lo = 0, hi = cdf.length;
    // First CDF > target. If target rounded up to total, first CDF == total.
    while (lo < hi) {
      const mid = lo + Math.floor((hi-lo)/2);
      if (target < total ? cdf[mid]! <= target : cdf[mid]! < total) lo = mid+1;
      else hi = mid;
    }
    indices[i] = lo; positions[i] = (grid.origin ?? 0) + lo*dx;
  }
  return {indices, positions, rng:{version, seed, counter:counter+count}};
}

/** Barrier ledger. Losses and initialNorm are RAW ∫|ψ|² dx, not fractions. */
export interface BarrierState {
  wave: Wave; time: number; initialNorm: number;
  absorbedLeft: number; absorbedRight: number;
}
export interface BarrierAbsorber { left: Float64Array; right: Float64Array }

export function createBarrierState(g: QuantumGrid, w: Wave): BarrierState {
  const initialNorm = norm2(g, w);
  if (!(initialNorm > 0)) throw new RangeError('empty incident packet');
  return {wave: {re: w.re.slice(), im: w.im.slice()}, time: 0, initialNorm,
          absorbedLeft: 0, absorbedRight: 0};
}

/**
 * Periodic baseline: exactly advanceReal, with no inferred absorption.
 * Explicit diagnostic only: W >= 0 in V-iW. Each half damping commutes
 * with the local real potential. Keep CAP outside the interaction zone,
 * use fixed profiles for the run and check guard arrival independently.
 */
export function advanceBarrier(
  g: QuantumGrid, state: BarrierState, p: Potential, dt: number, steps = 1,
  absorber?: BarrierAbsorber,
): BarrierState {
  const dx = validateGrid(g), n = g.size, {initialNorm} = state;
  let {absorbedLeft, absorbedRight} = state;
  if (p.kind !== 'free' && p.kind !== 'barrier') throw new RangeError('expected free or barrier arm');
  if (!(dt > 0 && Number.isFinite(dt) && Number.isSafeInteger(steps) && steps >= 0 &&
        Number.isFinite(state.time) && state.time >= 0 && Number.isFinite(initialNorm) &&
        initialNorm > 0 && Number.isFinite(absorbedLeft) && absorbedLeft >= 0 &&
        Number.isFinite(absorbedRight) && absorbedRight >= 0))
    throw new RangeError('invalid clock, step count or absorption ledger');
  const time = state.time + steps * dt;
  if (!Number.isFinite(time) || (steps > 0 && (!(time > state.time) || time - dt === time)))
    throw new RangeError('elapsed time not representable');
  if (absorber === undefined)
    return {wave: advanceReal(g, state.wave, p, dt, steps), time, initialNorm, absorbedLeft, absorbedRight};
  if (!(absorber.left instanceof Float64Array && absorber.left.length === n &&
        absorber.right instanceof Float64Array && absorber.right.length === n))
    throw new RangeError('CAP profiles must match grid');
  let wave = advanceReal(g, state.wave, p, dt, 0);
  const amp = new Float64Array(n), loss = new Float64Array(n);
  let sawRight = false;
  for (let j = 0; j < n; j++) {
    const l = absorber.left[j]!, r = absorber.right[j]!, opacity = (l + r) * dt;
    if (r > 0) sawRight = true;
    if (!(l >= 0 && r >= 0 && Number.isFinite(opacity)) || (sawRight && l > 0))
      throw new RangeError('invalid, reversed or overlapping CAP profiles');
    amp[j] = Math.exp(-0.5 * opacity);
    // Positive = left, negative = right; the fraction lost is 1-exp(-W dt).
    loss[j] = (l > 0 ? -1 : 1) * Math.expm1(-opacity);
  }
  function dampHalf(): void {
    let left = 0, right = 0;
    for (let j = 0; j < n; j++) {
      const f = loss[j]!;
      if (f === 0) continue;
      const a = wave.re[j]!, b = wave.im[j]!;
      if (f > 0) left += (a * a + b * b) * f;
      else right -= (a * a + b * b) * f;
      wave.re[j] = a * amp[j]!;
      wave.im[j] = b * amp[j]!;
    }
    absorbedLeft += left * dx; absorbedRight += right * dx;
  }
  for (let s = 0; s < steps; s++) {
    dampHalf();
    wave = advanceReal(g, wave, p, dt);
    dampHalf();
  }
  if (!Number.isFinite(absorbedLeft) || !Number.isFinite(absorbedRight))
    throw new RangeError('non-finite absorption ledger');
  return {wave, time, initialNorm, absorbedLeft, absorbedRight};
}

/** Stationary reference only, exterior V=0, ℏ=m=1. Evaluate
 * T=1/(1+B²) with scaled sinh(z)/z below the barrier and sinc(z)
 * above it. This has no dependence on the simulated transmission.
 */
export function rectangularTransmission(energy: number, height: number, width: number): number {
  if (![energy, height, width].every(x => Number.isFinite(x) && x >= 0))
    throw new RangeError("nonnegative finite energy, height and width required");
  if (width === 0 || height === 0) return 1;
  if (energy === 0) return 0; // k→0+ for a nonempty positive barrier
  const k = Math.SQRT2 * Math.sqrt(energy);
  const z = Math.SQRT2 * Math.sqrt(Math.abs(energy - height)) * width;
  if (!Number.isFinite(z)) throw new RangeError("barrier phase outside numeric range");
  const evanescent = energy < height;
  const logScale = evanescent ? z : 0;
  const s = z === 0 ? 1 : evanescent ? -0.5 * Math.expm1(-2*z) / z : Math.sin(z) / z;
  // b=(M12+M21)/2=height*width*sinc(z)/k before exponential scaling.
  // At E=V this yields T=1/(1+V*width²/2), without a threshold switch.
  const logB = Math.log(height) + Math.log(width) + Math.log(Math.abs(s))
    - Math.log(k) + logScale;
  if (Number.isNaN(logB)) throw new RangeError("indeterminate transfer coefficient");
  if (logB <= 0) return 1 / (1 + Math.exp(2 * logB));
  const e = Math.exp(-2 * logB);
  return e / (1 + e); // May underflow; a floating zero need not be physical zero.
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

/**
 * Before separation, R and T are just left and right regional probabilities:
 * the incident packet also contributes to R. U is the middle-region mass.
 * All terms use the original norm. The guards are subsets, not extra mass.
 * No inferred loss, conditioning on exits, or division by the surviving norm.
 */
export function readBarrier(
  g: QuantumGrid, state: BarrierState, cuts: ScatteringCuts,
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

/** Prepare one coherent state from finite complex coefficients on the same
 * grid. Normalize only after adding the fields; orthogonality is not assumed.
 * A zero-norm sum has no normalized state. This is not an incoherent mixture.
 */
export function prepareSuperposition(
  grid: QuantumGrid, terms: readonly { wave:Wave; coefficient:{re:number; im:number} }[],
): Wave {
  validateGrid(grid);
  if (terms.length === 0) throw new RangeError("superposition requires at least one term");
  const re = new Float64Array(grid.size), im = new Float64Array(grid.size);
  for (const {wave,coefficient:{re:a,im:b}} of terms) {
    validateWave(grid,wave);
    if (!(Number.isFinite(a) && Number.isFinite(b)))
      throw new RangeError("non-finite complex coefficient");
    for (let j = 0; j < grid.size; ++j) {
      const r = wave.re[j]!, i = wave.im[j]!;
      re[j] = re[j]! + (a*r - b*i);
      im[j] = im[j]! + (a*i + b*r);
    }
  }
  return normalizeWave(grid,{re,im});
}
