// quantumState.ts · #299 stage 1 · one spatial dimension, ħ = m = 1.
// Only fftInPlace changes caller-owned buffers. No UI, persistence, external FFT,
// shared mutable registry, or implicit rescaling during real time evolution.
import { fftInPlace, norm2, philoxUniform, validateGrid, validateWave, waveNumber } from './quantumCore.ts';
import type { QuantumGrid, Wave } from './quantumCore.ts';
export { ballisticBoundaryTime, fftInPlace, momentumAverageTransmission, norm2, selectReadWindow, validateGrid, validateWave, waveNumber } from './quantumCore.ts';
export { readScattering as readBarrier } from './quantumCore.ts';
export type { QuantumGrid, ReadWindowOptions, ScatteringCuts, ScatteringRead, ScatteringWindow, TransmissionAverage, Wave } from './quantumCore.ts';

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
    const target = philoxUniform(seed, counter+i, true) * total; // Born stream is display-domain only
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
