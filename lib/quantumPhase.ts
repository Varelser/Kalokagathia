// quantumPhase.ts · isolated proposal, dimensionless ħ = m = 1.
// Pure grid operations: no renderer, persistent state, random source, or side effects.
// A wave is a complex field on a half-open periodic grid, not a particle trajectory.
export interface PhaseGrid { size: number; length: number; origin?: number }
export interface Wave { re: Float64Array; im: Float64Array }
export interface PacketSpec { center: number; sigma: number; k?: number }
export interface PhaseRegion { start: number; end: number }

/** x_j = (origin ?? 0) + j Δx, j = 0,...,size-1. No duplicated endpoint. */
export function validateGrid(grid: PhaseGrid): number {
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

/** Zero is a valid field (e.g. a dark output); it is not a normalizable input. */
export function validateWave(grid: PhaseGrid, wave: Wave): void {
  validateGrid(grid);
  const { re, im } = wave;
  if (!(re instanceof Float64Array) || !(im instanceof Float64Array) ||
      re.length !== grid.size || im.length !== grid.size)
    throw new RangeError("expected one real and imaginary sample per grid point");
  for (let j = 0; j < grid.size; j++)
    if (!Number.isFinite(re[j]) || !Number.isFinite(im[j]))
      throw new RangeError("non-finite wave sample");
}

/** Density, not bin mass. Never normalize a port or path independently. */
export function density(grid: PhaseGrid, wave: Wave): Float64Array {
  validateWave(grid, wave);
  const rho = new Float64Array(grid.size);
  for (let j = 0; j < grid.size; j++) {
    const a = wave.re[j]!, b = wave.im[j]!;
    rho[j] = a * a + b * b;
    if (!Number.isFinite(rho[j])) throw new RangeError("density overflow");
  }
  return rho;
}

/** Discrete ∫|ψ|² dx. Compensated summation, without a hidden renormalization. */
export function norm2(grid: PhaseGrid, wave: Wave): number {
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

// The caller supplies a newly allocated field only. The optional scale is the
// sum of input L² norms: reject unresolved cancellation, not a physical cutoff.
function phasePrepare(grid: PhaseGrid, out: Wave, scale = 0): Wave {
  const norm = Math.sqrt(norm2(grid, out));
  if (!(norm > 8 * Number.EPSILON * scale))
    throw new RangeError("zero, underflowed, or numerically cancelled preparation");
  for (let j = 0; j < grid.size; j++) {
    out.re[j] = out.re[j]! / norm;
    out.im[j] = out.im[j]! / norm;
  }
  validateWave(grid, out);
  return out;
}

/**
 * Sample exp[-(x-center)²/(4 sigma²) + i k x] then normalize on this grid.
 * sigma is the untruncated density SD, not amplitude width. The carrier has
 * the SAME physical origin across both arms. This is a finite window, not a sum
 * over images: check both boundary tails and spectral margins before free flight.
 */
export function gaussianPacket(grid: PhaseGrid, spec: PacketSpec): Wave {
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
  return phasePrepare(grid, { re, im });
}

/** Periodic e^(i 2π mode x/L)/√L. Excludes the ambiguous Nyquist mode. */
export function planeWave(grid: PhaseGrid, mode: number): Wave {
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

/** Rotate an entire arm, or one non-wrapping physical interval [start,end).
 * Does not split paths by itself. A discontinuous mask can create high k.
 */
export function applyPhase(grid: PhaseGrid, wave: Wave, phi: number, region?: PhaseRegion): Wave {
  validateWave(grid, wave);
  const x0 = grid.origin ?? 0, dx = grid.length / grid.size;
  if (!Number.isFinite(phi)) throw new RangeError("phase must be finite (radians)");
  if (region !== undefined && !(Number.isFinite(region.start) && Number.isFinite(region.end) &&
      x0 <= region.start && region.start < region.end && region.end <= x0 + grid.length))
    throw new RangeError("expected a nonempty half-open interval inside the domain");
  const c = Math.cos(phi), s = Math.sin(phi);
  const re = wave.re.slice(), im = wave.im.slice();
  for (let j = 0; j < grid.size; j++) {
    const x = x0 + j * dx;
    if (region !== undefined && (x < region.start || x >= region.end)) continue;
    const a = wave.re[j]!, b = wave.im[j]!;
    re[j] = c * a - s * b;
    im[j] = s * a + c * b;
  }
  validateWave(grid, { re, im });
  return { re, im };
}

/** Prepare ψ ∝ a + e^(i phi)b; includes the overlap in the actual grid norm.
 * Not a beam splitter: destructive cancellation has no normalized output.
 */
export function superpose(grid: PhaseGrid, a: Wave, b: Wave, phi: number): Wave {
  const scale = Math.sqrt(norm2(grid, a)) + Math.sqrt(norm2(grid, b));
  const out = applyPhase(grid, b, phi);
  for (let j = 0; j < grid.size; j++) {
    out.re[j] = a.re[j]! + out.re[j]!;
    out.im[j] = a.im[j]! + out.im[j]!;
  }
  return phasePrepare(grid, out, scale);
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

export interface PhaseKinetics {
  readonly hbar?: number;
  readonly mass?: number;
  /** Signed dimensionless flux qΦ/ℏ. Zero for ordinary periodic free flight. */
  readonly alpha?: number;
}

/**
 * Exact spectral free step for the represented modes, or an ideal ring with
 * spatially uniform tangential A = Φ/L held constant throughout the flight.
 * H = (p − qA)²/(2m). Different static fluxes describe separate trials.
 * The physical origin cancels between transforms. Nyquist uses the negative
 * representative. A 2π flux shift requires a simultaneous +1 mode relabelling:
 * do not wrap alpha here. Gauge tests require support away from aliasing.
 * No angular cut, filter, norm correction, or changes to the original wave.
 */
export function propagateFree(
  grid: PhaseGrid, wave: Wave, time: number,
  { hbar = 1, mass = 1, alpha = 0 }: PhaseKinetics = {},
): Wave {
  validateGrid(grid);
  validateWave(grid, wave);
  if (!(Number.isFinite(time) && Number.isFinite(alpha) &&
        Number.isFinite(hbar) && hbar > 0 && Number.isFinite(mass) && mass > 0)) {
    throw new RangeError('free flight requires finite time and flux and positive finite hbar and mass');
  }
  const re = new Float64Array(wave.re), im = new Float64Array(wave.im);
  if (time === 0) return { re, im };
  fftInPlace(re, im);
  for (let i = 0; i < grid.size; i++) {
    const mode = i < grid.size / 2 ? i : i - grid.size;
    const k = (2 * Math.PI * mode - alpha) / grid.length;
    const phase = -(hbar / mass) * time * k * k / 2;
    if (!Number.isFinite(phase)) throw new RangeError('non-finite kinetic phase');
    const c = Math.cos(phase), s = Math.sin(phase);
    const r = re[i]!, u = im[i]!;
    re[i] = r * c - u * s;
    im[i] = r * s + u * c;
  }
  fftInPlace(re, im, true);
  return { re, im };
}

/** Signed charge and oriented enclosed magnetic flux; returns unwrapped radians. */
export function abPhase(charge: number, flux: number, hbar = 1): number {
  if (!(Number.isFinite(charge) && Number.isFinite(flux) && Number.isFinite(hbar) && hbar > 0)) {
    throw new RangeError('AB requires finite signed charge and flux and positive finite hbar');
  }
  if (charge === 0 || flux === 0) return 0;
  const phase = charge * flux / hbar;
  if (!Number.isFinite(phase) || phase === 0) throw new RangeError('AB phase outside arithmetic range');
  return phase;
}

/**
 * Lumped relative AB phase on ONE arm before recombination (unit winding).
 * Not a field solver or evidence of field exclusion. Do not also include
 * the same flux in propagateFree: the ring and arm are alternative models.
 */
export function applyABPhase(
  grid: PhaseGrid, wave: Wave,
  { charge, flux, hbar = 1 }: { charge: number; flux: number; hbar?: number },
): Wave {
  return applyPhase(grid, wave, abPhase(charge, flux, hbar));
}

/** Cross term in |a + exp(i phi)b|², BEFORE any normalization.
 * Compare against raw coherent density minus |a|² and |b|² at the same
 * amplitude scale. The sign matters; this is not a Born distribution.
 */
export function interferenceSignal(
  grid: PhaseGrid, a: Wave, b: Wave, phi: number,
): Float64Array {
  validateWave(grid, a);
  validateWave(grid, b);
  if (!Number.isFinite(phi)) throw new RangeError("non-finite relative phase");
  const c = Math.cos(phi), s = Math.sin(phi);
  const cross = new Float64Array(grid.size);
  for (let j = 0; j < grid.size; ++j) {
    const ar = a.re[j]!, ai = a.im[j]!, br = b.re[j]!, bi = b.im[j]!;
    const value = 2 * ((ar * br + ai * bi) * c - (ar * bi - ai * br) * s);
    if (!Number.isFinite(value)) throw new RangeError("cross term overflow");
    cross[j] = value;
  }
  return cross;
}

export type FringeBand = {
  minBin: number;
  maxBin: number;
  minAmplitude: number;
};
export type FringePeak = {
  bin: number;
  frequency: number;
  spacing: number;
  phase: number;
  amplitude: number;
};

/** Largest Fourier component in an inclusive positive-frequency band.
 * Units: cycles per length, length per cycle, radians at physical x=0,
 * and cosine amplitude 2 |DFT[bin]|/G in the signal's own units.
 * For a real C cos(2π f x + phi), C>0, an on-bin tone gives phase phi.
 * No DC or Nyquist bin, no implicit cutoff, no sub-bin interpolation.
 * An exact amplitude tie chooses the lower bin. A null result means
 * below or at the caller's floor, not proof of absence. The spacing is
 * L/bin, with frequency resolution 1/L. A Gaussian envelope itself has
 * non-DC content: use matched envelope controls or interferenceSignal.
 */
export function fringePeak(
  grid: PhaseGrid, signal: ArrayLike<number>, band: FringeBand,
): FringePeak | null {
  validateGrid(grid);
  const n = grid.size;
  const { minBin, maxBin, minAmplitude } = band;
  if (!Number.isSafeInteger(minBin) || !Number.isSafeInteger(maxBin)
      || minBin < 1 || maxBin < minBin || maxBin >= n / 2
      || !Number.isFinite(minAmplitude) || minAmplitude < 0) {
    throw new RangeError("invalid Fourier band or amplitude floor");
  }
  if (signal.length !== n) throw new RangeError("signal length differs from grid");
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let j = 0; j < n; ++j) {
    const value = signal[j]!;
    if (!Number.isFinite(value)) throw new RangeError("non-finite signal");
    re[j] = value / n;
  }
  fftInPlace(re, im);
  let bin = minBin, amplitude = 0;
  for (let k = minBin; k <= maxBin; ++k) {
    const candidate = 2 * Math.hypot(re[k]!, im[k]!);
    if (!Number.isFinite(candidate)) throw new RangeError("non-finite spectrum");
    if (candidate > amplitude) { amplitude = candidate; bin = k; }
  }
  if (amplitude <= minAmplitude) return null;
  const frequency = bin / grid.length, spacing = grid.length / bin;
  if (!Number.isFinite(frequency) || !(spacing > 0)) throw new RangeError("invalid spectral scale");
  const originCycles = ((grid.origin ?? 0) % grid.length) / grid.length;
  const theta = Math.atan2(im[bin]!, re[bin]!) - 2 * Math.PI * ((bin * originCycles) % 1);
  const phase = Math.atan2(Math.sin(theta), Math.cos(theta));
  return { bin, frequency, spacing, phase, amplitude };
}

export type PortReadout = {
  port1: Wave;
  port2: Wave;
  population1: number;
  population2: number;
  total: number;
};

/** Ideal balanced splitter, propagation in separate arms, and recombination.
 * Supply a,b as the independently propagated fields for a unit input
 * (do not include the first splitter's 1/sqrt(2) in either field).
 * Both splitter factors are included here. Preserve the relative scale
 * and phase even when the arms no longer have identical shapes.
 * total is the outgoing raw integrated probability. Fractions are measured
 * independently relative to (||a||² + ||b||²)/2 entering the last splitter.
 * Neither output is normalized by itself, including a dark port.
 */
export function machZehnder(
  grid: PhaseGrid, a: Wave, b: Wave, phi: number,
): PortReadout {
  if (!Number.isFinite(phi)) throw new RangeError("non-finite relative phase");
  const incoming = 0.5 * norm2(grid, a) + 0.5 * norm2(grid, b);
  if (!(incoming > 0) || !Number.isFinite(incoming)) {
    throw new RangeError("invalid total arm probability");
  }
  const c = Math.cos(phi), s = Math.sin(phi), n = grid.size;
  const port1 = { re: new Float64Array(n), im: new Float64Array(n) };
  const port2 = { re: new Float64Array(n), im: new Float64Array(n) };
  for (let j = 0; j < n; ++j) {
    const ar = a.re[j]! / 2, ai = a.im[j]! / 2;
    const br = b.re[j]! / 2, bi = b.im[j]! / 2;
    const rotatedRe = br * c - bi * s, rotatedIm = br * s + bi * c;
    port1.re[j] = ar + rotatedRe; port1.im[j] = ai + rotatedIm;
    port2.re[j] = ar - rotatedRe; port2.im[j] = ai - rotatedIm;
  }
  const mass1 = norm2(grid, port1), mass2 = norm2(grid, port2);
  const total = mass1 + mass2, population1 = mass1 / incoming, population2 = mass2 / incoming;
  if (!(total > 0) || !Number.isFinite(total)
      || !Number.isFinite(population1) || !Number.isFinite(population2)) {
    throw new RangeError("invalid output port probability");
  }
  return { port1, port2, population1, population2, total };
}

/**
 * Reads relative phase arg(conj(a) b) at one grid sample. No norm or state
 * changes. Both amplitudes must exceed the caller's declared magnitude floor;
 * at a node relative phase is undefined, not zero. A and B must share a
 * coordinate frame and a phase convention; independently rephasing an arm
 * changes this diagnostic.
 */
export function relativePhaseAt(
  grid: PhaseGrid, a: Wave, b: Wave, index: number, minMagnitude: number,
): number | null {
  validateGrid(grid);
  validateWave(grid, a);
  validateWave(grid, b);
  if (!Number.isSafeInteger(index) || index < 0 || index >= grid.size ||
      !Number.isFinite(minMagnitude) || minMagnitude < 0) {
    throw new RangeError('invalid phase sample index or magnitude floor');
  }
  const ar = a.re[index]!, ai = a.im[index]!, br = b.re[index]!, bi = b.im[index]!;
  if (Math.hypot(ar, ai) <= minMagnitude || Math.hypot(br, bi) <= minMagnitude) return null;
  const delta = Math.atan2(bi, br) - Math.atan2(ai, ar);
  return Math.atan2(Math.sin(delta), Math.cos(delta));
}
