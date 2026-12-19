// quantumSpin.ts · isolated z-basis spinor on a periodic 1D grid.
// No renderer, persistence, implicit RNG, per-spin normalization, or product imports.
export interface SpinGrid { size: number; length: number; origin?: number }
export interface Wave { re: Float64Array; im: Float64Array }
export interface PacketSpec { center: number; sigma: number; k?: number }
export interface Spinor { up: Wave; down: Wave }
export type SpinVector = readonly [number, number, number];

/** x_j = (origin ?? 0) + j Δx, j = 0,...,size-1. No duplicated endpoint. */
export function validateGrid(grid: SpinGrid): number {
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

/** Zero is a valid field (e.g. a vanishing spin branch); it is not a normalizable input. */
export function validateWave(grid: SpinGrid, wave: Wave): void {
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
export function waveNorm2(grid: SpinGrid, wave: Wave): number {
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


export function validateSpinor(grid: SpinGrid, spin: Spinor): void {
  validateWave(grid, spin.up);
  validateWave(grid, spin.down);
}

/** ∫ (|ψ↑|² + |ψ↓|²) dx; no assumption of unit mass. */
export function spinNorm2(grid: SpinGrid, spin: Spinor): number {
  const mass = waveNorm2(grid, spin.up) + waveNorm2(grid, spin.down);
  if (!Number.isFinite(mass)) throw new RangeError("spinor mass overflow");
  return mass;
}

/** Preparation only: normalize the new scalar envelope once, before tensoring. */
function spinPreparePacket(grid: SpinGrid, out: Wave): Wave {
  const norm = Math.sqrt(waveNorm2(grid, out));
  if (!(norm > 0)) throw new RangeError("zero or underflowed packet");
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
 * the same physical origin for both components. This is a finite window, not a sum
 * over images: check both boundary tails and spectral margins before free flight.
 */
export function gaussianPacket(grid: SpinGrid, spec: PacketSpec): Wave {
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
  return spinPreparePacket(grid, { re, im });
}

/** Periodic e^(i 2π mode x/L)/√L. Excludes the ambiguous Nyquist mode. */
export function planeWave(grid: SpinGrid, mode: number): Wave {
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


/**
 * ψ(x) ⊗ (cos(θ/2), exp(iφ) sin(θ/2))ᵀ. Angles in radians. Preserves
 * scalar mass and global phase. The nominal poles have exact dark branches.
 */
export function productSpinor(
  grid: SpinGrid, wave: Wave, theta: number, phi = 0
): Spinor {
  validateWave(grid, wave);
  if (!Number.isFinite(theta) || !Number.isFinite(phi))
    throw new RangeError("non-finite spin preparation angle");
  const up = { re: new Float64Array(grid.size), im: new Float64Array(grid.size) };
  const down = { re: new Float64Array(grid.size), im: new Float64Array(grid.size) };
  const c = Math.abs(theta) === Math.PI ? 0 : Math.cos(theta / 2);
  const s = Math.sin(theta / 2);
  const dr = s * Math.cos(phi), di = s * Math.sin(phi);
  for (let j = 0; j < grid.size; j++) {
    const a = wave.re[j]!, b = wave.im[j]!;
    if (c !== 0) { up.re[j] = c * a; up.im[j] = c * b; }
    if (s !== 0) { down.re[j] = dr * a - di * b; down.im[j] = dr * b + di * a; }
  }
  validateWave(grid, down);
  return { up, down };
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


/** X = V I + ħ Ω·σ/2, K = ħ² k² I/(2m) + k(β σx − α σy).
 * Signed Ω in radians/time; gradientZ adds slope*(x-center) to Ωz.
 * α (rashba), β (dresselhaus) in energy·length, x=[100], ky=0.
 */
export interface SpinHamiltonian {
  hbar?: number;
  mass?: number;
  potential?: Float64Array;
  omega?: SpinVector;
  gradientZ?: { slope: number; center?: number };
  rashba?: number;
  dresselhaus?: number;
}

function spinUnits(hbar: number, mass: number): void {
  if (!(hbar > 0 && mass > 0) || !Number.isFinite(hbar) || !Number.isFinite(mass))
    throw new RangeError("hbar and mass must be finite and positive");
}

function spinCheckVector(b: SpinVector): void {
  if (b.length !== 3 || !Number.isFinite(b[0]) ||
      !Number.isFinite(b[1]) || !Number.isFinite(b[2]))
    throw new RangeError("expected three finite spin coefficients");
}

// exp(-i c u) [cos(z) I - i u sinc(z) b·σ], u=dt/ħ, z=u|b|.
// Each block is interleaved complex, row-major. Never divide by |b|.
function spinBlockInto(
  table: Float64Array, i: number, c: number,
  bx: number, by: number, bz: number, u: number
): void {
  const z = u * Math.hypot(bx, by, bz), phase = c * u;
  if (!Number.isFinite(z) || !Number.isFinite(phase))
    throw new RangeError("non-finite Pauli phase or coefficient");
  const q = u * (z === 0 ? 1 : Math.sin(z) / z);
  const t = Math.cos(z), x = q * bx, y = q * by, w = q * bz;
  const r = Math.cos(phase), s = Math.sin(phase);
  // Multiply (r−is) by [[t−iw, −y−ix], [y−ix, t+iw]].
  table[i]     = r * t - s * w; table[i + 1] = -s * t - r * w;
  table[i + 2] = -r * y - s * x; table[i + 3] = s * y - r * x;
  table[i + 4] = r * y - s * x; table[i + 5] = -s * y - r * x;
  table[i + 6] = r * t + s * w; table[i + 7] = -s * t + r * w;
}

/** exp[-i(cI+b·σ)dt/ħ]: [Re U00, Im U00, Re U01, Im U01, ..., Im U11]. */
export function pauliExponential(c: number, b: SpinVector, dt: number, hbar = 1): Float64Array {
  spinUnits(hbar, 1);
  spinCheckVector(b);
  if (!Number.isFinite(c) || !Number.isFinite(dt)) throw new RangeError("invalid energy or dt");
  const out = new Float64Array(8);
  spinBlockInto(out, 0, c, b[0], b[1], b[2], dt / hbar);
  return out;
}

function spinApplyBlocks(s: Spinor, blocks: Float64Array): void {
  const { up, down } = s;
  for (let j = 0; j < up.re.length; j++) {
    const i = 8 * j;
    const a = up.re[j]!, b = up.im[j]!, c = down.re[j]!, d = down.im[j]!;
    const ur = blocks[i]!, ui = blocks[i + 1]!, vr = blocks[i + 2]!, vi = blocks[i + 3]!;
    const wr = blocks[i + 4]!, wi = blocks[i + 5]!, yr = blocks[i + 6]!, yi = blocks[i + 7]!;
    up.re[j] = ur * a - ui * b + (vr * c - vi * d);
    up.im[j] = ur * b + ui * a + (vr * d + vi * c);
    down.re[j] = wr * a - wi * b + (yr * c - yi * d);
    down.im[j] = wr * b + wi * a + (yr * d + yi * c);
  }
}

/**
 * Constant Hamiltonian for all requested steps. For time-varying X, supply the
 * midpoint field to stepSpin and split pulses exactly at whole-step boundaries.
 * A linear gradient has a seam on a periodic grid: use only while the packet
 * stays clear of the seam and of the Nyquist band. No norm/phase correction.
 */
export function advanceSpin(
  g: SpinGrid, s: Spinor, dt: number, steps: number, H: SpinHamiltonian = {}
): Spinor {
  const dx = validateGrid(g), n = g.size, x0 = g.origin ?? 0;
  validateSpinor(g, s);
  const { hbar = 1, mass = 1, potential: V, omega = [0, 0, 0],
          gradientZ, rashba = 0, dresselhaus = 0 } = H;
  spinUnits(hbar, mass);
  spinCheckVector(omega);
  const slope = gradientZ === undefined ? 0 : gradientZ.slope;
  const center = gradientZ?.center ?? 0;
  if (!Number.isFinite(dt) || !Number.isSafeInteger(steps) || steps < 0 ||
      !Number.isFinite(slope) || !Number.isFinite(center) ||
      !Number.isFinite(rashba) || !Number.isFinite(dresselhaus))
    throw new RangeError("invalid time step, count, gradient or spin-orbit coupling");
  if (V !== undefined && (!(V instanceof Float64Array) || V.length !== n || !V.every(Number.isFinite)))
    throw new RangeError("expected one finite real potential per grid point");

  const out: Spinor = {
    up: { re: s.up.re.slice(), im: s.up.im.slice() },
    down: { re: s.down.re.slice(), im: s.down.im.slice() },
  };
  if (!steps || !dt) return out;
  const X = new Float64Array(8 * n), K = new Float64Array(8 * n);
  const u = dt / hbar, half = hbar / 2;
  for (let j = 0; j < n; j++) {
    const oz = omega[2] + (slope === 0 ? 0 : slope * (x0 + j * dx - center));
    spinBlockInto(X, 8 * j, V === undefined ? 0 : V[j]!,
      half * omega[0], half * omega[1], half * oz, u / 2);
    // Signed bins: 0, ..., n/2-1, -n/2, ..., -1. K carries free phase once.
    const k = 2 * Math.PI * (j < n / 2 ? j : j - n) / g.length;
    const p = hbar * k;
    spinBlockInto(K, 8 * j, (p / mass) * p / 2,
      k * dresselhaus, -k * rashba, 0, u);
  }
  for (let it = 0; it < steps; it++) {
    spinApplyBlocks(out, X);
    fftInPlace(out.up.re, out.up.im);
    fftInPlace(out.down.re, out.down.im);
    spinApplyBlocks(out, K);
    fftInPlace(out.up.re, out.up.im, true);
    fftInPlace(out.down.re, out.down.im, true);
    spinApplyBlocks(out, X);
  }
  validateSpinor(g, out);
  return out;
}

export function stepSpin(g: SpinGrid, s: Spinor, dt: number, H: SpinHamiltonian = {}): Spinor {
  return advanceSpin(g, s, dt, 1, H);
}

/** Analytic single-mode reference only. Not used in evolution or in reading phases. */
export function socEnergies(
  k: number, rashba: number, dresselhaus: number,
  { hbar = 1, mass = 1 }: { hbar?: number; mass?: number } = {}
): { lower: number; upper: number; gap: number } {
  spinUnits(hbar, mass);
  if (![k, rashba, dresselhaus].every(Number.isFinite)) throw new RangeError("invalid SOC parameters");
  const p = hbar * k, e = (p / mass) * p / 2;
  const d = Math.abs(k) * Math.hypot(rashba, dresselhaus);
  if (!Number.isFinite(e + d) || !Number.isFinite(2 * d))
    throw new RangeError("SOC energy overflow");
  return { lower: e - d, upper: e + d, gap: 2 * d };
}
// Observables. A display mask must never remove a branch from an integral.
function spinSum() {
  let sum = 0, correction = 0;
  return {
    add(x: number): void {
      const next = sum + x;
      correction += Math.abs(sum) >= Math.abs(x) ? (sum - next) + x : (x - next) + sum;
      sum = next;
    },
    value(): number {
      const y = sum + correction;
      if (!Number.isFinite(y)) throw new RangeError("spin observable overflow");
      return y;
    }
  };
}

export interface PolarizationReadout {
  density: Float64Array;                // raw ρ, not ρ Δx
  local: (SpinVector | null)[];         // dimensionless Bloch vector or undefined
  mean: SpinVector;                    // integral of ψ†σψ divided by norm
  norm: number;                        // raw ∫ρ dx (squared Hilbert norm)
  purity: number;                      // Tr ρ_spin² after tracing out position
  undefinedProbability: number;        // masked mass / norm
}

export function readPolarization(
  g: SpinGrid, s: Spinor, minDensity = 0
): PolarizationReadout {
  const dx = validateGrid(g), norm = spinNorm2(g, s);
  if (!(norm > 0) || !Number.isFinite(minDensity) || minDensity < 0)
    throw new RangeError("positive spinor norm and nonnegative finite density floor required");
  const density = new Float64Array(g.size), local: (SpinVector | null)[] = [];
  const sx = spinSum(), sy = spinSum(), sz = spinSum(), masked = spinSum();
  for (let j = 0; j < g.size; j++) {
    const a = s.up.re[j]!, b = s.up.im[j]!, c = s.down.re[j]!, d = s.down.im[j]!;
    const u = a*a + b*b, v = c*c + d*d, rho = u + v;
    const x = 2*(a*c + b*d), y = 2*(a*d - b*c), z = u - v;
    density[j] = rho;
    sx.add(x * dx); sy.add(y * dx); sz.add(z * dx);
    if (rho <= minDensity) {
      local.push(null);
      masked.add(rho * dx);
    } else {
      // Ratios formed from rescaled amplitudes stay well conditioned in tails.
      const r = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
      const ar = a/r, br = b/r, cr = c/r, dr = d/r;
      const ur = ar*ar + br*br, vr = cr*cr + dr*dr, t = ur + vr;
      local.push([2*(ar*cr + br*dr)/t, 2*(ar*dr - br*cr)/t, (ur - vr)/t]);
    }
  }
  const mean: SpinVector = [sx.value()/norm, sy.value()/norm, sz.value()/norm];
  const purity = (1 + mean[0]**2 + mean[1]**2 + mean[2]**2) / 2;
  return { density, local, mean, norm, purity, undefinedProbability: masked.value()/norm };
}

export interface BranchMoment {
  mass: number;                        // ∫|ψ_s|² dx
  probability: number;                 // mass / norm
  centroid: number | null;             // physical linear x, not a circular mean
  variance: number | null;             // conditional position variance
  momentum: number | null;             // conditional canonical momentum
  guardProbability: number | null;     // conditional edge probability; null if not requested
  nyquistProbability: number | null;   // conditional, sign ambiguous in sampled data
}

/**
 * z branches, not spatial bins. A zero-weight branch has no conditional moments.
 * The optional guard is [0,w) ∪ [L−w,L) relative to the grid origin.
 * Use centroids before wraparound; inspect edge mass throughout propagation.
 * Forward FFT modes are 0,...,G/2-1,-G/2,...,-1. Nyquist weight is reported
 * separately because the sampled wave alone cannot determine its physical sign.
 */
export function spinBranchMoments(
  g: SpinGrid, s: Spinor,
  { hbar = 1, guardWidth: w }: { hbar?: number; guardWidth?: number } = {}
): { up: BranchMoment; down: BranchMoment; separation: number | null } {
  const dx = validateGrid(g), norm = spinNorm2(g, s);
  if (!(norm > 0) || !(hbar > 0) || !Number.isFinite(hbar) ||
      (w !== undefined && !(w > 0 && w <= g.length/2)))
    throw new RangeError("invalid spinor mass, hbar or guard width");
  function branch(wave: Wave): BranchMoment {
    const mass = waveNorm2(g, wave);
    if (mass === 0) return { mass, probability: 0, centroid: null, variance: null,
      momentum: null, guardProbability: null, nyquistProbability: null };
    const first = spinSum(), second = spinSum(), guard = spinSum();
    const weight = (j: number) => (wave.re[j]!**2 + wave.im[j]!**2) * dx / mass;
    for (let j = 0; j < g.size; j++) {
      const x = j * dx, p = weight(j);
      first.add(p * x);
      if (w !== undefined && (x < w || (g.size-j)*dx <= w)) guard.add(p);
    }
    const center = first.value();
    for (let j = 0; j < g.size; j++) second.add(weight(j) * (j * dx - center)**2);
    const re = wave.re.slice(), im = wave.im.slice();
    fftInPlace(re, im);
    const spectral = spinSum(), signed = spinSum();
    let nyquist = 0;
    for (let j = 0; j < g.size; j++) {
      const mode = j < g.size/2 ? j : j - g.size;
      const p = re[j]!**2 + im[j]!**2;
      if (j === g.size/2) nyquist = p;
      spectral.add(p); signed.add(mode * p);
    }
    const sum = spectral.value();
    const momentum = (signed.value()/sum) * (2*Math.PI*hbar/g.length);
    if (!Number.isFinite(momentum)) throw new RangeError("unresolved spectral momentum");
    return { mass, probability: mass/norm, centroid: (g.origin ?? 0) + center,
      variance: second.value(), momentum, guardProbability: w === undefined ? null : guard.value(),
      nyquistProbability: nyquist/sum };
  }
  const up = branch(s.up), down = branch(s.down);
  const separation = up.centroid === null || down.centroid === null
    ? null : Math.abs(up.centroid - down.centroid);
  return { up, down, separation };
}

/**
 * Born probabilities for (site, spin sign on the specified axis), summing to one
 * JOINTLY. No sampling, state update or collapse. Square projected amplitudes
 * rather than subtracting nearly equal densities for an almost-dark outcome.
 */
export function spinAxisProbabilities(
  g: SpinGrid, s: Spinor, axis: SpinVector
): { plus: Float64Array; minus: Float64Array } {
  const dx = validateGrid(g), norm = spinNorm2(g, s);
  const scale = Math.max(Math.abs(axis[0]), Math.abs(axis[1]), Math.abs(axis[2]));
  if (!(norm > 0) || !(scale > 0) || !Number.isFinite(scale))
    throw new RangeError("nonzero spinor and nonzero finite axis required");
  const x = axis[0]/scale, y = axis[1]/scale, z = axis[2]/scale;
  const r = Math.hypot(x,y,z), nx = x/r, ny = y/r, nz = z/r;
  const plus = new Float64Array(g.size), minus = new Float64Array(g.size);
  for (let j = 0; j < g.size; j++) {
    const a = s.up.re[j]!, b = s.up.im[j]!, c = s.down.re[j]!, d = s.down.im[j]!;
    const u = nz*a + nx*c + ny*d, v = nz*b + nx*d - ny*c;
    const p = nx*a - ny*b - nz*c, q = nx*b + ny*a - nz*d;
    plus[j] = (((a+u)/2)**2 + ((b+v)/2)**2 + ((c+p)/2)**2 + ((d+q)/2)**2) * dx / norm;
    minus[j] = (((a-u)/2)**2 + ((b-v)/2)**2 + ((c-p)/2)**2 + ((d-q)/2)**2) * dx / norm;
  }
  return { plus, minus };
}

export interface GradientPulse {
  /** dΩz/dx in angular frequency per length (signed). */
  slope: number;
  /** Ωz at x=center, with H_Z=ħ Ωz σ_z /2. */
  offsetOmega?: number;
  center?: number;
  pulseTime: number;
  driftTime: number;
  pulseSteps: number;
  driftSteps: number;
  hbar?: number;
  mass?: number;
}

/** Fixed z-axis effective 1D pulse, then free flight. The switch occurs at
 * the exact event boundary in the requested clock, never inside a step.
 * This is not a 3D magnetic field solve. The caller must check edge-guard
 * and wave-number margins through the evolution; a periodic seam is not
 * part of the linear-gradient physics. Results are not collapsed states.
 */
export function runGradientPulse(
  grid: SpinGrid, spin: Spinor, {
    slope, offsetOmega = 0, center = 0,
    pulseTime, driftTime, pulseSteps, driftSteps, hbar = 1, mass = 1,
  }: GradientPulse,
): {afterPulse:Spinor; final:Spinor} {
  validateSpinor(grid, spin);
  if (![slope, offsetOmega, center, pulseTime, driftTime, hbar, mass].every(Number.isFinite) ||
      pulseTime < 0 || driftTime < 0 || hbar <= 0 || mass <= 0 ||
      !Number.isSafeInteger(pulseSteps) || pulseSteps < 0 ||
      !Number.isSafeInteger(driftSteps) || driftSteps < 0 ||
      (pulseTime > 0 && pulseSteps === 0) ||
      (driftTime > 0 && driftSteps === 0))
    throw new RangeError("invalid gradient pulse or drift specification");
  function copy(s:Spinor):Spinor {
    return {up:{re:s.up.re.slice(),im:s.up.im.slice()},down:{re:s.down.re.slice(),im:s.down.im.slice()}};
  }
  const hp = pulseTime === 0 ? 0 : pulseTime/pulseSteps;
  const hd = driftTime === 0 ? 0 : driftTime/driftSteps;
  if ((pulseTime>0 && hp===0) || (driftTime>0 && hd===0))
    throw new RangeError("gradient step outside arithmetic range");
  const afterPulse = pulseTime === 0 ? copy(spin) :
    advanceSpin(grid, spin, hp, pulseSteps, {hbar,mass,omega:[0,0,offsetOmega],gradientZ:{slope,center}});
  const final = driftTime === 0 ? copy(afterPulse) :
    advanceSpin(grid, afterPulse, hd, driftSteps, {hbar,mass});
  return {afterPulse,final};
}
