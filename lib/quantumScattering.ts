// quantumScattering.ts | 追261 · standalone hypothesis material, not integrated.
// 1D periodic fields in ħ = m = 1 units. No renderer, storage, RNG or external solver.
// All high-level operations leave their inputs untouched. Only fftInPlace writes
// caller-owned work arrays; signed FFT mode order is [0,...,G/2−1,−G/2,...,−1].
import { fftInPlace, norm2, validateGrid, validateWave, waveNumber } from './quantumCore.ts';
import type { QuantumGrid, Wave } from './quantumCore.ts';
export { ballisticBoundaryTime, fftInPlace, momentumAverageTransmission, norm2, readScattering, selectReadWindow, validateGrid, validateWave } from './quantumCore.ts';
/** Cuts in physical coordinates. Enclose both slabs AND the cavity for a double
 * barrier; for a Gaussian, fix the tail convention before the run. */
export type { ReadWindowOptions, ScatteringCuts, ScatteringRead, ScatteringWindow, TransmissionAverage } from './quantumCore.ts';
export type ScatteringGrid = QuantumGrid;
export type ScatteringWave = Wave;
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
    const k = waveNumber(grid, j);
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
