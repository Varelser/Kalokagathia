/** 追273 — deterministic, isolated tests. No implicit numerical acceptance limits. */
import * as staticPic from './electrostaticPlasma.ts';

export interface StaticRecord {
  readonly metric: string;
  readonly observed: number;
  readonly expected: number;
  readonly error: number; // absolute difference, in the units of this metric
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: null;
}

/** Supply absolute tolerances by full metric name. Without one the row stays unrated. */
export function runStatics(tolerances: Readonly<Record<string, number>> = {}): StaticRecord[] {
  const rows: StaticRecord[] = [];
  function note(name: string, observed: number, expected = 0): void {
    const metric = 'static.' + name;
    const error = Math.abs(observed - expected);
    if (!Number.isFinite(error)) throw new Error('Non-finite result: ' + metric);
    const tolerance = tolerances[metric] ?? null;
    if (tolerance !== null && !(Number.isFinite(tolerance) && tolerance >= 0))
      throw new RangeError('Invalid absolute tolerance: ' + metric);
    rows.push({ metric, observed, expected, error, tolerance,
      pass: tolerance === null ? null : error <= tolerance, reason: null });
  }
  const N = 64;
  // Normalized fixture values, not product settings. neutralityTolerance guards
  // the solve input (roundoff in the signed sinusoid), not the accuracy tests.
  const c: staticPic.PlasmaConfig = {
    length: 8, cells: N, area: 2, epsilon0: 3, electronCharge: 2,
    electronMass: 3, density: 2, neutralityTolerance: N * 2 * Number.EPSILON,
  };
  const h = c.length / N, volume = c.area * h;
  const mean = (a: Float64Array) => a.reduce((s, x) => s + x, 0) / N;
  function maxAbs(f: (j: number) => number): number {
    let peak = 0;
    for (let j = 0; j < N; j++) peak = Math.max(peak, Math.abs(f(j)));
    return peak;
  }

  // Manufactured mode with nonzero phase: the discrete -Laplacian eigenvalue
  // is 4 sin²(kh/2)/h². Check both staggered and centered gradients independently.
  const kh = 2 * Math.PI * 3 / N, phase = (j: number) => kh * j + Math.PI / 7;
  const kd = 2 * Math.sin(kh / 2) / h;
  const amplitude = 2 / (c.epsilon0 * kd ** 2);
  const rho = Float64Array.from({ length: N }, (_, j) => 2 * Math.cos(phase(j)));
  const f = staticPic.solvePoisson(c, rho);
  note('gauge.meanPhi', mean(f.phi));
  note('gauge.meanFaceE', mean(f.faceE));
  note('mode.phiMaxError', maxAbs(j => f.phi[j]! - amplitude * Math.cos(phase(j))));
  note('mode.faceMaxError', maxAbs(j => f.faceE[j]! - amplitude * kd * Math.sin(phase(j + 0.5))));
  note('mode.nodeMaxError', maxAbs(j => f.nodeE[j]! - amplitude * Math.sin(kh) / h * Math.sin(phase(j))));
  note('mode.gaussMaxResidual', maxAbs(j =>
    c.epsilon0 * (f.faceE[j]! - f.faceE[(j + N - 1) % N]!) / h - (rho[j]! - f.rawMeanRho)));
  // The Nyquist mode is not a usable particle-force probe: faces are live,
  // while the centered electric field cancels.
  const alt = Float64Array.from({ length: N }, (_, j) => j % 2 === 0 ? 1 : -1);
  const nyquist = staticPic.solvePoisson(c, alt);
  note('nyquist.faceAmplitude', maxAbs(j => nyquist.faceE[j]!), h / (2 * c.epsilon0));
  note('nyquist.nodeMax', maxAbs(j => nyquist.nodeE[j]!));

  // Exercise both sides of the configured DC policy, without treating a
  // non-neutral state as a valid physical equilibrium.
  for (const dc of [-1 / 8, 1 / 8]) {
    const offset = alt.map(value => value + dc);
    const inspected = staticPic.solvePoisson({ ...c, neutralityTolerance: Math.abs(dc) }, offset);
    const sign = dc > 0 ? 'positive' : 'negative';
    note('dc.' + sign + '.reported', inspected.rawMeanRho, dc);
    note('dc.' + sign + '.unmodified', maxAbs(j => inspected.rho[j]! - offset[j]!));
    note('dc.' + sign + '.fieldDelta', maxAbs(j => inspected.faceE[j]! - nyquist.faceE[j]!));
    let rejected = false;
    try { staticPic.solvePoisson({ ...c, neutralityTolerance: 0 }, offset); }
    catch (err) { if (!(err instanceof RangeError)) throw err; rejected = true; }
    if (!rejected) throw new Error('Non-neutral periodic input silently accepted: ' + sign);
  }

  // One macro-electron crossing the seam: 1/4 on node N−1, 3/4 on node 0.
  const w = c.density * c.area * c.length, x0 = -h / 4;
  const bg = c.electronCharge * c.density, charge = -c.electronCharge * w;
  const reference = Float64Array.from({ length: N }, (_, j) =>
    bg + charge / volume * (j === 0 ? 3 / 4 : j === N - 1 ? 1 / 4 : 0));
  const one = staticPic.depositCharge(c, [x0], [w]);
  const shifted = staticPic.depositCharge(c, [x0 + c.length], [w]);
  note('cic.seamMaxError', maxAbs(j => one[j]! - reference[j]!));
  note('cic.periodicDeposit', maxAbs(j => shifted[j]! - one[j]!));
  note('cic.electronCharge', one.reduce((q, r) => q + (r - bg) * volume, 0), charge);
  const probe = new Float64Array(N);
  probe[N - 1] = -4; probe[0] = 8;
  note('cic.seamGather', staticPic.gatherElectricField(c, probe, x0), 5);
  note('cic.wrapGather', staticPic.gatherElectricField(c, probe, x0 + c.length), 5);

  // Independent 1D reference: integrate Gauss' law and remove only the
  // constant field. A self-force test with a globally zero field would be vacuous.
  let cumulative = 0;
  const prefix = reference.map(r => (cumulative += r * h / c.epsilon0));
  const dcField = mean(prefix);
  const single = staticPic.solvePoisson(c, one);
  note('single.gaussPrefixMaxError', maxAbs(j => single.faceE[j]! - (prefix[j]! - dcField)));
  const remote = N / 4;
  const remoteE = (prefix[remote - 1]! + prefix[remote]!) / 2 - dcField;
  if (remoteE === 0) throw new Error('Degenerate remote probe');
  note('single.remoteField', staticPic.gatherElectricField(c, single.nodeE, remote * h), remoteE);
  let selfMax = 0;
  for (const x of [x0, 0, h / 8, 2.5 * h, 11.375 * h, c.length - h / 16]) {
    const ef = staticPic.solvePoisson(c, staticPic.depositCharge(c, [x], [w]));
    selfMax = Math.max(selfMax, Math.abs(charge * staticPic.gatherElectricField(c, ef.nodeE, x)));
  }
  note('single.selfForceMax', selfMax);
  // Unequal physical weights: total internal force, not unweighted acceleration.
  const xs = [x0, 2.75 * h, 17.5 * h, 39.125 * h], ws = [1, 3, 5, w - 9];
  const many = staticPic.solvePoisson(c, staticPic.depositCharge(c, xs, ws));
  const forces = xs.map((x, i) => -c.electronCharge * ws[i]! *
    staticPic.gatherElectricField(c, many.nodeE, x));
  note('many.netCharge', mean(many.rho) * c.area * c.length);
  note('many.netForce', forces.reduce((sum, value) => sum + value, 0));
  return rows;
}



import * as dynamicPic from './electrostaticPlasma.ts';

export interface DynamicRecord {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}

/** Density contrast computed directly from the particles, without a mesh or a model clock. */
function dynamicCos(s: dynamicPic.PlasmaState, mode: number): number {
  const k = 2 * Math.PI * mode / s.config.length;
  let sum = 0, count = 0;
  for (let i = 0; i < s.x.length; ++i) {
    sum += s.weights[i]! * Math.cos(k * s.x[i]!);
    count += s.weights[i]!;
  }
  return 2 * sum / count;
}

/** Interpolate only strict negative-to-positive transitions. A zero touched and
 * left on the same side is not a crossing. Never take the absolute value of f. */
function dynamicCrossings(f: Float64Array, dt: number): number[] {
  const result: number[] = [];
  let previous = -1;
  for (let i = 0; i < f.length; ++i) {
    const y = f[i]!;
    if (!Number.isFinite(y)) throw new Error('Non-finite density mode');
    if (y === 0) continue;
    if (previous >= 0 && f[previous]! < 0 && y > 0) {
      const gap = i - previous;
      const fraction = gap === 1 ? -f[previous]! / (y - f[previous]!) : 0.5;
      result.push((previous + gap * fraction) * dt);
    }
    previous = i;
  }
  return result;
}

/** Absolute tolerances by full metric name. No RNG, thresholds or pass/fail defaults. */
export function runDynamics(tolerances: Readonly<Record<string, number>> = {}): DynamicRecord[] {
  const rows: DynamicRecord[] = [];
  function note(name: string, observed: number | null, expected = 0): void {
    const metric = 'dynamic.' + name;
    const tolerance = tolerances[metric] ?? null;
    if (tolerance !== null && !(Number.isFinite(tolerance) && tolerance >= 0))
      throw new RangeError('Invalid absolute tolerance: ' + metric);
    const error = observed === null ? null : Math.abs(observed - expected);
    if (error !== null && !Number.isFinite(error)) throw new Error('Non-finite result: ' + metric);
    rows.push({ metric, observed, expected, error, tolerance,
      pass: tolerance === null || error === null ? null : error <= tolerance,
      reason: observed === null ? 'insufficient-upcrossings-for-two-periods' : null });
  }

  // Fixed normalized fixture, not a product preset. Only n, the ion background,
  // and the physical weight of each macro-electron change between arms.
  const densities = [1, 2, 4] as const;
  const N = 1024, mode = 1, displacement = 0.002, steps = 1024, dt = 1 / 32;
  const length = 2 * Math.PI, cells = 128, area = 0.75;
  const electronCharge = 1.2, electronMass = 1.5, epsilon0 = 0.8;
  const frequencies: (number | null)[] = [];
  for (const density of densities) {
    const c: dynamicPic.PlasmaConfig = {
      length, cells, area, electronCharge, electronMass, epsilon0, density,
      // Absolute DC input guard for floating-point deposition, not a test limit.
      neutralityTolerance: N * Number.EPSILON * electronCharge * Math.max(...densities),
    };
    const label = 'n' + density + '.';
    const ref = Math.sqrt(density * electronCharge ** 2 / (epsilon0 * electronMass));
    note(label + 'referenceOmega', dynamicPic.plasmaFrequency(c), ref);
    let on = dynamicPic.coldStart(c, N, mode, displacement, true);
    let off = dynamicPic.coldStart(c, N, mode, displacement, false);
    const x0 = off.x.slice(), E0 = off.fields.nodeE.slice();
    if (!on.feedback || off.feedback || x0.length !== N || on.x.length !== N ||
        x0.some((x, i) => x !== on.x[i] || off.v[i] !== 0 || on.v[i] !== 0 ||
          on.weights[i] !== off.weights[i]) || E0.some((e, j) => e !== on.fields.nodeE[j]))
      throw new Error('ON and OFF must start from the same cold physical state');
    const field0 = dynamicPic.measureMode(off, mode).fieldSin;
    const initial = dynamicCos(off, mode);
    if (!(initial < 0 && field0 > 0)) throw new Error('Missing or reversed cold perturbation');
    // First-order continuum references, with finite CIC/mesh errors retained.
    note(label + 'initialContrast', initial, -2 * Math.PI * mode * displacement / length);
    note(label + 'off.initialFieldSin', field0, density * electronCharge * displacement / epsilon0);

    // An extra ballistic probe: even with force disabled the diagnostic field must
    // follow a one-cell displacement; reusing a stale field would fail here.
    const drift = length / cells / dt;
    const moving = dynamicPic.createPlasma(c, x0, new Float64Array(N).fill(drift), off.weights, false);
    const shifted = dynamicPic.stepPlasma(moving, dt);
    let shiftedError = 0;
    for (let j = 0; j < cells; ++j)
      shiftedError = Math.max(shiftedError, Math.abs(shifted.fields.nodeE[(j + 1) % cells]! - E0[j]!));
    note(label + 'off.ballisticFieldShiftError', shiftedError);
    let dxDrift = 0, dvDrift = 0;
    for (let i = 0; i < N; ++i) {
      const expectedX = (x0[i]! + length / cells) % length;
      dxDrift = Math.max(dxDrift, Math.abs(shifted.x[i]! - expectedX));
      dvDrift = Math.max(dvDrift, Math.abs(shifted.v[i]! - drift));
    }
    note(label + 'off.ballisticPositionError', dxDrift);
    note(label + 'off.ballisticSpeedError', dvDrift);

    const trace = new Float64Array(steps + 1), control = new Float64Array(steps + 1);
    let phaseError = 0, modeError = 0, clockError = 0;
    let deltaX = 0, deltaV = 0, deltaE = 0, deltaDensity = 0;
    for (let step = 0; step <= steps; ++step) {
      if (step > 0) {
        on = dynamicPic.stepPlasma(on, dt);
        off = dynamicPic.stepPlasma(off, dt);
      }
      const t = step * dt;
      clockError = Math.max(clockError, Math.abs(on.time - t), Math.abs(off.time - t));
      trace[step] = dynamicCos(on, mode);
      control[step] = dynamicCos(off, mode);
      modeError = Math.max(modeError, Math.abs(trace[step]! - dynamicPic.measureMode(on, mode).densityCos));
      phaseError = Math.max(phaseError, Math.abs(trace[step]! / initial - Math.cos(ref * t)));
      deltaDensity = Math.max(deltaDensity, Math.abs(control[step]! - initial));
      for (let i = 0; i < N; ++i) {
        deltaX = Math.max(deltaX, Math.abs(off.x[i]! - x0[i]!));
        deltaV = Math.max(deltaV, Math.abs(off.v[i]!));
      }
      for (let j = 0; j < cells; ++j)
        deltaE = Math.max(deltaE, Math.abs(off.fields.nodeE[j]! - E0[j]!));
    }
    note(label + 'clockMaxError', clockError);
    note(label + 'on.densityMeterMaxError', modeError);
    note(label + 'on.normalizedTraceMaxError', phaseError);
    note(label + 'off.maxPositionChange', deltaX);
    note(label + 'off.maxSpeed', deltaV);
    note(label + 'off.maxSelfFieldChange', deltaE);
    note(label + 'off.maxContrastChange', deltaDensity);
    note(label + 'off.upcrossings', dynamicCrossings(control, dt).length);

    // Use the entire signed trace, without selecting a band from the theoretical rate.
    const crossings = dynamicCrossings(trace, dt);
    const periods = crossings.slice(1).map((t, i) => t - crossings[i]!);
    const period = periods.length >= 2
      ? (crossings[crossings.length - 1]! - crossings[0]!) / periods.length : null;
    const omega = period === null ? null : 2 * Math.PI / period;
    frequencies.push(omega);
    note(label + 'on.period', period, 2 * Math.PI / ref);
    note(label + 'on.omega', omega, ref);
    note(label + 'on.periodRange', period === null ? null : Math.max(...periods) - Math.min(...periods));
    const base = frequencies[0] ?? null;
    if (density !== densities[0]) {
      const ratio = base === null || omega === null ? null : omega / base;
      const densityRatio = density / densities[0];
      note(label + 'on.omegaRatioToFirst', ratio, Math.sqrt(densityRatio));
      note(label + 'on.logSlopeToFirst', ratio === null ? null : Math.log(ratio) / Math.log(densityRatio), 0.5);
    }
  }
  return rows;
}

/** Caller-supplied absolute tolerances (by metric). No product decision here. */
export function runPlasmaChecks(tolerances: Readonly<Record<string, number>> = {}) {
  return [...runStatics(tolerances), ...runDynamics(tolerances)];
}
