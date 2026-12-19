/**
 * 追273 — 1D1V electrostatic PIC, periodic, uniform stationary ion background.
 * No UI, product state, random stream or external numerical dependency.
 * Use one consistent unit system (SI or normalized); e is a positive magnitude.
 */
export interface PlasmaConfig {
  readonly length: number;       // periodic length L, nodes x_j=j*L/cells
  readonly cells: number;        // power of two, >= 4
  readonly area: number;         // transverse area of the slab
  readonly epsilon0: number;
  readonly electronCharge: number; // e > 0; electron charge is -e
  readonly electronMass: number;
  readonly density: number;      // n0, real electrons per volume; fixed ions carry +e*n0
  readonly neutralityTolerance: number; // absolute allowed |mean(rho)|, charge/volume
}

export interface PlasmaFields {
  readonly rho: Float64Array;     // raw total charge density, before removing DC
  readonly phi: Float64Array;     // zero-mean periodic potential (up to roundoff)
  readonly faceE: Float64Array;   // faceE[j] at j+1/2; use THIS for Gauss' law
  readonly nodeE: Float64Array;   // centered for particle gather
  readonly rawMeanRho: number;
}

function fieldPositive(x: number, name: string): void {
  if (!(x > 0 && Number.isFinite(x))) throw new RangeError(name + ' must be finite and positive');
}

function fieldFinite(x: number, name: string): number {
  if (!Number.isFinite(x)) throw new RangeError(name + ' must be finite');
  return x;
}

export function validateConfig(c: PlasmaConfig): void {
  const n = c.cells;
  if (!Number.isInteger(n) || n < 4 || n > 2 ** 31 || (n & (n - 1)) !== 0)
    throw new RangeError('cells must be a power of two in [4, 2^31]');
  fieldPositive(c.length, 'length');
  fieldPositive(c.area, 'area');
  fieldPositive(c.epsilon0, 'epsilon0');
  fieldPositive(c.electronMass, 'electronMass');
  fieldPositive(c.electronCharge, 'electronCharge');
  fieldPositive(c.density, 'density');
  fieldPositive(c.area * (c.length / n), 'cell volume');
  fieldPositive(c.electronCharge * c.density, 'background charge density');
  if (!(c.neutralityTolerance >= 0 && Number.isFinite(c.neutralityTolerance)))
    throw new RangeError('neutralityTolerance must be finite and nonnegative');
}

export function wrapPosition(x: number, L: number): number {
  fieldPositive(L, 'length');
  const r = fieldFinite(x, 'position') % L;
  const p = r < 0 ? r + L : r;
  return p === 0 || p === L ? 0 : p; // canonical +0, including rounding up to L
}

// Single source for both directions of the CIC transfer, including the periodic seam.
function fieldStencil(c: PlasmaConfig, x: number): readonly [number, number, number] {
  const q = (wrapPosition(x, c.length) / c.length) * c.cells;
  const j = Math.floor(q);
  return [j % c.cells, (j + 1) % c.cells, q - j];
}

/** Each weight is a positive number of real electrons, not a probability or charge. */
export function depositCharge(
  c: PlasmaConfig, x: ArrayLike<number>, weights: ArrayLike<number>,
): Float64Array {
  validateConfig(c);
  if (!Number.isSafeInteger(x.length) || x.length < 1 || x.length !== weights.length)
    throw new RangeError('x and weights must have the same nonzero length');
  const rho = new Float64Array(c.cells);
  for (let i = 0; i < x.length; i++) {
    const w = weights[i]!;
    fieldPositive(w, 'particle weight');
    const [j, r, f] = fieldStencil(c, x[i]!);
    rho[j] = rho[j]! + w * (1 - f);
    rho[r] = rho[r]! + w * f;
  }
  const volume = c.area * (c.length / c.cells);
  const background = c.electronCharge * c.density;
  for (let j = 0; j < c.cells; j++)
    rho[j] = fieldFinite(background - (c.electronCharge * rho[j]!) / volume, 'rho');
  return rho;
}

// In-place complex radix-2 transform. Forward exponent -i, inverse +i with 1/N.
function fieldFFT(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >>> 1;
    while (j & bit) {
      j ^= bit;
      bit >>>= 1;
    }
    j ^= bit;
    if (j > i) {
      const a = re[i]!, b = im[i]!;
      re[i] = re[j]!; im[i] = im[j]!;
      re[j] = a; im[j] = b;
    }
  }
  for (let span = 2; span <= n; span *= 2) {
    const half = span / 2;
    for (let k = 0; k < half; k++) {
      const phase = (inverse ? 2 : -2) * Math.PI * k / span;
      const wr = Math.cos(phase), wi = Math.sin(phase);
      for (let i = k; i < n; i += span) {
        const j = i + half;
        const ar = re[i]!, ai = im[i]!;
        const br = wr * re[j]! - wi * im[j]!;
        const bi = wr * im[j]! + wi * re[j]!;
        re[i] = ar + br; im[i] = ai + bi;
        re[j] = ar - br; im[j] = ai - bi;
      }
    }
  }
  if (inverse) {
    for (let j = 0; j < n; j++) {
      re[j] = re[j]! / n;
      im[j] = im[j]! / n;
    }
  }
}

/** Solve -Δ_h phi = (rho - mean(rho))/epsilon0. Never silently neutralize a bad input. */
export function solvePoisson(c: PlasmaConfig, rho: ArrayLike<number>): PlasmaFields {
  validateConfig(c);
  const n = c.cells;
  if (rho.length !== n) throw new RangeError('rho length must equal cells');
  const h = c.length / n;
  const raw = new Float64Array(n);
  let mean = 0, correction = 0;
  for (let j = 0; j < n; j++) {
    const value = fieldFinite(rho[j]!, 'rho');
    raw[j] = value;
    const term = value / n;
    const next = mean + term;
    correction += Math.abs(mean) >= Math.abs(term) ? (mean - next) + term : (term - next) + mean;
    mean = next;
  }
  const rawMeanRho = fieldFinite(mean + correction, 'mean charge density');
  if (Math.abs(rawMeanRho) > c.neutralityTolerance)
    throw new RangeError('periodic Poisson: non-neutral mean charge density ' + rawMeanRho);

  const phi = new Float64Array(n), im = new Float64Array(n);
  for (let j = 0; j < n; j++) phi[j] = raw[j]! - rawMeanRho;
  fieldFFT(phi, im, false);
  phi[0] = 0; im[0] = 0; // gauge; no imposed uniform electric field
  for (let j = 1; j < n; j++) {
    // Even positive symbol for the negative three-point periodic Laplacian.
    const kh = (2 * Math.sin(Math.PI * Math.min(j, n - j) / n)) / h;
    fieldPositive(kh, 'discrete wave number');
    phi[j] = phi[j]! / kh / kh / c.epsilon0;
    im[j] = im[j]! / kh / kh / c.epsilon0;
  }
  fieldFFT(phi, im, true);
  const faceE = new Float64Array(n), nodeE = new Float64Array(n);
  for (let j = 0; j < n; j++)
    faceE[j] = fieldFinite((phi[j]! - phi[(j + 1) % n]!) / h, 'face field');
  for (let j = 0; j < n; j++)
    nodeE[j] = 0.5 * faceE[(j + n - 1) % n]! + 0.5 * faceE[j]!;
  return { rho: raw, phi, faceE, nodeE, rawMeanRho };
}

/**
 * The centered periodic gradient times the symmetric Poisson inverse is skew.
 * Using the very same weights w on both sides makes w^T G w = 0 (up to roundoff).
 * Thus no ad hoc own-cell subtraction; a Nyquist-only mode has zero nodal force.
 */
export function gatherElectricField(c: PlasmaConfig, nodeE: ArrayLike<number>, x: number): number {
  validateConfig(c);
  if (nodeE.length !== c.cells) throw new RangeError('nodeE length must equal cells');
  const [j, r, f] = fieldStencil(c, x);
  return fieldFinite((1 - f) * nodeE[j]! + f * nodeE[r]!, 'gathered field');
}



/**
 * An integer-time snapshot: x, v, rho, phi and E are simultaneous.
 * Index i labels one macro-electron of charge -e*w_i and mass m_e*w_i.
 * Treat the typed arrays as read-only (they are not frozen by JavaScript).
 * To replace any particle data, use createPlasma so the cached fields agree.
 */
export interface PlasmaState {
  readonly config: PlasmaConfig;
  readonly x: Float64Array;
  readonly v: Float64Array;
  readonly weights: Float64Array;
  readonly fields: PlasmaFields;
  readonly time: number;
  readonly feedback: boolean;
}

/** Continuum reference in radians / time. Not used to advance the particles. */
export function plasmaFrequency(c: PlasmaConfig): number {
  validateConfig(c);
  const omega = Math.sqrt(c.density * c.electronCharge) *
    (Math.sqrt(c.electronCharge) / Math.sqrt(c.electronMass)) / Math.sqrt(c.epsilon0);
  fieldPositive(omega, 'plasma frequency');
  return omega;
}

export function createPlasma(
  c: PlasmaConfig, x: ArrayLike<number>, v: ArrayLike<number>,
  weights: ArrayLike<number>, feedback: boolean,
): PlasmaState {
  validateConfig(c);
  if (typeof feedback !== 'boolean') throw new TypeError('feedback must be a boolean');
  const n = x.length;
  if (!Number.isSafeInteger(n) || n < 1 || v.length !== n || weights.length !== n)
    throw new RangeError('x, v and weights must be nonempty and of equal length');
  const config = Object.freeze({ ...c });
  const xx = new Float64Array(n), vv = new Float64Array(n), ww = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xx[i] = wrapPosition(x[i]!, config.length);
    vv[i] = fieldFinite(v[i]!, 'velocity');
    ww[i] = weights[i]!;
  }
  const fields = solvePoisson(config, depositCharge(config, xx, ww));
  return { config, x: xx, v: vv, weights: ww, fields, time: 0, feedback };
}

function kineticCheckMode(c: PlasmaConfig, mode: number): void {
  if (!Number.isSafeInteger(mode) || mode < 1 || mode >= c.cells / 2)
    throw new RangeError('mode must be a positive integer below grid Nyquist');
}

/** Quiet start X=(i+1/2)L/N, x=X+a sin(kX), v=0. Use |k*a| << 1 for linear theory. */
export function coldStart(
  c: PlasmaConfig, particleCount: number, mode: number, displacement: number, feedback: boolean,
): PlasmaState {
  validateConfig(c);
  kineticCheckMode(c, mode);
  if (!Number.isSafeInteger(particleCount) || particleCount <= 2 * mode)
    throw new RangeError('particle lattice must resolve the mode');
  const phase = 2 * Math.PI * mode;
  if (!(Math.abs(phase * (displacement / c.length)) < 1))
    throw new RangeError('cold start requires finite displacement and |k*a| < 1');
  const w = c.density * c.area * (c.length / particleCount);
  fieldPositive(w, 'macro-electron weight');
  const x = new Float64Array(particleCount);
  for (let i = 0; i < particleCount; i++) {
    const u = (i + 0.5) / particleCount;
    x[i] = c.length * u + displacement * Math.sin(phase * u);
  }
  return createPlasma(c, x, new Float64Array(particleCount),
    new Float64Array(particleCount).fill(w), feedback);
}

/**
 * Kick-drift-kick leapfrog. OFF still deposits, solves and gathers at both
 * endpoints; only the applied field is fixed to zero. It is NOT a frozen
 * nonzero initial field, which would continue to accelerate the electrons.
 * No normalization by omega_pe, implicit substeps or artificial damping.
 */
export function stepPlasma(s: PlasmaState, dt: number): PlasmaState {
  fieldPositive(dt, 'dt');
  const time = fieldFinite(s.time + dt, 'time');
  if (!(time > s.time)) throw new RangeError('dt does not advance the clock');
  const c = s.config, n = s.x.length;
  validateConfig(c);
  if (n < 1 || n !== s.v.length || n !== s.weights.length || typeof s.feedback !== 'boolean')
    throw new RangeError('invalid plasma snapshot');
  const x = new Float64Array(n), v = new Float64Array(n), weights = s.weights.slice();
  // F_i/M_i = (-e*w_i) E_i / (m_e*w_i). Never count the weight twice.
  const halfKick = fieldFinite(-0.5 * dt * (c.electronCharge / c.electronMass), 'kick factor');
  for (let i = 0; i < n; i++) {
    const e0 = gatherElectricField(c, s.fields.nodeE, s.x[i]!);
    v[i] = fieldFinite(s.v[i]! + (s.feedback ? halfKick * e0 : 0), 'half velocity');
    x[i] = wrapPosition(s.x[i]! + dt * v[i]!, c.length);
  }
  const fields = solvePoisson(c, depositCharge(c, x, weights));
  for (let i = 0; i < n; i++) {
    const e1 = gatherElectricField(c, fields.nodeE, x[i]!);
    v[i] = fieldFinite(v[i]! + (s.feedback ? halfKick * e1 : 0), 'velocity');
  }
  return { config: c, x, v, weights, fields, time, feedback: s.feedback };
}

export interface PlasmaMode {
  readonly densityCos: number;
  readonly densitySin: number;
  readonly gridDensityCos: number;
  readonly gridDensitySin: number;
  readonly fieldCos: number;
  readonly fieldSin: number;
  readonly velocityCos: number;
  readonly velocitySin: number;
}

/**
 * Signed Fourier amplitudes, NOT magnitude or power (which can double frequency).
 * Density is contrast (n_e - n0)/n0; the first pair uses particles directly,
 * the second uses raw charge density at j*h. Field is the nodal E; velocity is
 * the particle number flux divided by n0, not an unweighted cell-velocity mean.
 */
export function measureMode(s: PlasmaState, mode: number): PlasmaMode {
  const c = s.config;
  validateConfig(c);
  kineticCheckMode(c, mode);
  const phase = 2 * Math.PI * mode;
  const total = c.density * c.area * c.length;
  fieldPositive(total, 'reference electron count');
  let densityCos = 0, densitySin = 0, velocityCos = 0, velocitySin = 0;
  let gridDensityCos = 0, gridDensitySin = 0, fieldCos = 0, fieldSin = 0;
  for (let i = 0; i < s.x.length; i++) {
    const arg = phase * (s.x[i]! / c.length), scale = 2 * (s.weights[i]! / total);
    const a = scale * Math.cos(arg), b = scale * Math.sin(arg);
    densityCos += a; densitySin += b;
    velocityCos += s.v[i]! * a; velocitySin += s.v[i]! * b;
  }
  for (let j = 0; j < c.cells; j++) {
    const arg = phase * (j / c.cells);
    const a = (2 / c.cells) * Math.cos(arg), b = (2 / c.cells) * Math.sin(arg);
    const contrast = -s.fields.rho[j]! / (c.electronCharge * c.density);
    gridDensityCos += contrast * a; gridDensitySin += contrast * b;
    fieldCos += s.fields.nodeE[j]! * a; fieldSin += s.fields.nodeE[j]! * b;
  }
  const result = { densityCos, densitySin, gridDensityCos, gridDensitySin,
    fieldCos, fieldSin, velocityCos, velocitySin };
  for (const value of Object.values(result)) fieldFinite(value, 'mode coefficient');
  return result;
}
