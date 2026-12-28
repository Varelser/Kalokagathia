/**
 * U6-3 (automatic differentiation, in-product) — the return
 * contract of a derivative: value + availability + reason.
 *
 * Canonical spec: determination-u63-design-20261225.md §3–§5
 * (J6–J16). This file depends on nothing.
 *
 *   J6  ok / valid-zero carry a reason WORD, never null.
 *   J7  nondifferentiable still reports one-sided values, in a
 *       separate field (never in `value`).
 *   J8  valid-zero: |value| <= C * 2^-52 * sum|terms|.
 *   J9  a derivative jump is decided by extra forward runs at
 *       several step sizes h, not by a fixed gap threshold.
 *   J10 availability is per component.
 *   J11 non-finite results get their own reason, distinct from
 *       'invalid-input' (the word itself is PROVISIONAL).
 *   J13 the thermostat variable zeta always has a field; a system
 *       without a thermostat says so explicitly.
 *   J14/J15 passing a discontinuity is recorded in a mandatory
 *       field and does not by itself make a derivative unusable;
 *       wraps are reported as counts AND continuous coordinates.
 */

// ----------------------------------------------------------------------
// Vocabulary
// ----------------------------------------------------------------------

/** Index = numeric code. Code 0 is 'unavailable' on purpose: a
 *  zero-filled, never-written status array must not read as ok. */
export const DERIVATIVE_STATUSES = [
  'unavailable', 'ok', 'valid-zero', 'nondifferentiable',
] as const;
export type DerivativeStatus = (typeof DERIVATIVE_STATUSES)[number];

/** J11: PROVISIONAL WORD. The design determination leaves the word
 *  for "the computation broke down (NaN / infinity)" open. This
 *  constant is the only place the word is spelled; every other
 *  module refers to the constant. */
export const BREAKDOWN_REASON = 'numerical-breakdown' as const;

/** Index = numeric code. Code 0 is reserved for "never written". */
export const DERIVATIVE_REASONS = [
  'unset',
  'smooth',            // with ok (J6)
  'below-noise-scale', // with valid-zero (J6)
  'invalid-input',     // refused input, incl. incomplete saved data (J12) and rc > L/2 (J16)
  'guard-branch',      // the solver took a guard instead of computing
  'derivative-jump',   // the evaluation point sits on a discontinuity
  BREAKDOWN_REASON,    // J11
] as const;
export type DerivativeReason = Exclude<(typeof DERIVATIVE_REASONS)[number], 'unset'>;

export const statusCode = (s: DerivativeStatus): number => DERIVATIVE_STATUSES.indexOf(s);
export const reasonCode = (r: DerivativeReason): number => DERIVATIVE_REASONS.indexOf(r);

/** Reference values for a nondifferentiable component (J7). */
export interface OneSidedReference {
  /** Derivative along the branch the solver actually took. */
  branchValue: number;
  /** Difference quotients from below / above at step h. They
   *  diverge when the objective itself jumps. */
  left: number;
  right: number;
  h: number;
}

export type DerivativeResult =
  | { status: 'ok'; value: number; reason: 'smooth'; oneSided: null }
  | { status: 'valid-zero'; value: 0; reason: 'below-noise-scale'; oneSided: null }
  | { status: 'nondifferentiable'; value: null; reason: 'derivative-jump'; oneSided: OneSidedReference }
  | { status: 'unavailable'; value: null; reason: 'invalid-input' | 'guard-branch' | typeof BREAKDOWN_REASON; oneSided: null };

/** Only 'ok' and 'valid-zero' may be consumed as numbers. */
export function isUsable(code: number): boolean {
  return code === 1 || code === 2;
}

// ----------------------------------------------------------------------
// Zeta (J13)
// ----------------------------------------------------------------------

export type ZetaField = { kind: 'none' } | { kind: 'nose-hoover'; value: number };
export type ZetaDerivative = { kind: 'none' } | { kind: 'nose-hoover'; derivative: DerivativeResult };

// ----------------------------------------------------------------------
// Discontinuities (J14, J15)
// ----------------------------------------------------------------------

export type DiscontinuityReport =
  | {
    observed: true;
    /** Pairs entering or leaving the cutoff between evaluations. */
    cutoffCrossings: number;
    /** Minimum-image switches of a pair that stays in range. */
    imageSwitches: number;
    /** Periodic wraps (each moves a stored coordinate by L). */
    wrapCount: number;
    /** Final positions without wrapping, n*3. */
    continuousPositions: Float64Array;
  }
  /** The run was refused, so nothing was counted. Not "zero". */
  | { observed: false };

/** How the evaluation point was checked for a jump (J9). A caller
 *  that switches the check off sees that here. */
export interface JumpCheckReport {
  performed: boolean;
  /** Extra forward runs spent. */
  forwardRuns: number;
  /** True when the all-components probe split and components were
   *  then probed one by one. */
  resolvedPerComponent: boolean;
}

// ----------------------------------------------------------------------
// Gradient result
// ----------------------------------------------------------------------

/** Physical parameters (J3), in layout order. sigma is varied with
 *  the cutoff held fixed: the U6-2 contract declares the two as
 *  independent fields. The last two exist only with a thermostat.
 *
 *  ACCEPTED SCOPE: these were taken into the contract on a
 *  measurement of 36 conditions (n = 125, 1..400 steps) without a
 *  mismatch. In 10 of them, all at 50 steps or more and mostly for
 *  sigma, no difference reference could be established; those are
 *  outside the acceptance and still undecided. A result does not
 *  mark this: 'ok' there means "smooth", not "accepted". */
export const PHYSICAL_PARAMETERS = ['epsilon', 'sigma', 'targetTemperature', 'Q'] as const;
export type PhysicalParameter = (typeof PHYSICAL_PARAMETERS)[number];

/** Number of parameters a problem of n particles has.
 *  `controlComponents` is the length of its control force (0
 *  without one). */
export function parameterCount(n: number, hasThermostat: boolean, controlComponents = 0): number {
  return n * 6 + (hasThermostat ? 4 : 2) + controlComponents;
}

/** Index of a physical parameter in the layout of GradientResult. */
export function physicalParameterIndex(n: number, name: PhysicalParameter): number {
  return n * 6 + PHYSICAL_PARAMETERS.indexOf(name);
}

/** Index of a control-force component (J3, supplement P-16 A) in the
 *  layout of GradientResult: axis 0..2 of `particle` in `frame`. The
 *  frame is the step for a per-step force and 0 for a constant one. */
export function controlForceIndex(
  n: number, hasThermostat: boolean, frame: number, particle: number, axis: number,
): number {
  return parameterCount(n, hasThermostat) + (frame * n + particle) * 3 + axis;
}

export interface GradientResult {
  /** Objective value; NaN when it could not be computed. */
  objective: number;
  /** Component i differentiates parameter parameters[i]. Layout:
   *  0..3n-1 initial positions, 3n..6n-1 initial velocities, then
   *  6n epsilon, 6n+1 sigma (cutoff fixed) and, with a thermostat
   *  only, 6n+2 target temperature, 6n+3 Q. A problem that has a
   *  control force appends its components after those, in storage
   *  order (controlForceIndex); without one the layout ends there.
   *  The initial zeta is not in this list; it has its own field
   *  below. */
  parameters: Int32Array;
  /** NaN (never 0) wherever the component is not usable. */
  gradient: Float64Array;
  status: Uint8Array;
  reason: Uint8Array;
  /** One-sided references, keyed by component index (J7). */
  oneSided: Map<number, OneSidedReference>;
  /** Derivative with respect to the initial zeta (J13). */
  zeta: ZetaDerivative;
  discontinuities: DiscontinuityReport;
  jumpCheck: JumpCheckReport;
  /** Human-readable cause for refused input; null otherwise. */
  detail: string | null;
}

export function readComponent(g: GradientResult, i: number): DerivativeResult {
  if (!Number.isInteger(i) || i < 0 || i >= g.status.length) {
    throw new Error(`mdGrad: component ${i} is outside 0..${g.status.length - 1}`);
  }
  const status = DERIVATIVE_STATUSES[g.status[i]];
  const reason = DERIVATIVE_REASONS[g.reason[i]];
  if (status === 'ok' && reason === 'smooth') {
    return { status, value: g.gradient[i], reason, oneSided: null };
  }
  if (status === 'valid-zero' && reason === 'below-noise-scale') {
    return { status, value: 0, reason, oneSided: null };
  }
  if (status === 'nondifferentiable' && reason === 'derivative-jump') {
    const oneSided = g.oneSided.get(i);
    if (oneSided) return { status, value: null, reason, oneSided };
  }
  if (status === 'unavailable'
    && (reason === 'invalid-input' || reason === 'guard-branch' || reason === BREAKDOWN_REASON)) {
    return { status, value: null, reason, oneSided: null };
  }
  throw new Error(`mdGrad: inconsistent component ${i}: status ${status}, reason ${reason}`);
}

/** Store one component; the only writer of gradient/status/reason. */
export function writeComponent(g: GradientResult, i: number, r: DerivativeResult): void {
  g.gradient[i] = r.value === null ? NaN : r.value;
  g.status[i] = statusCode(r.status);
  g.reason[i] = reasonCode(r.reason);
  if (r.oneSided) g.oneSided.set(i, r.oneSided);
  else g.oneSided.delete(i);
}

/** Every component refused, for input that never reached the
 *  solver (J12, J16). */
export function refusedGradient(
  parameters: Int32Array, hasThermostat: boolean, detail: string,
): GradientResult {
  const n = parameters.length;
  const refused: DerivativeResult = {
    status: 'unavailable', value: null, reason: 'invalid-input', oneSided: null,
  };
  const g: GradientResult = {
    objective: NaN,
    parameters,
    gradient: new Float64Array(n),
    status: new Uint8Array(n),
    reason: new Uint8Array(n),
    oneSided: new Map(),
    zeta: hasThermostat ? { kind: 'nose-hoover', derivative: refused } : { kind: 'none' },
    discontinuities: { observed: false },
    jumpCheck: { performed: false, forwardRuns: 0, resolvedPerComponent: false },
    detail,
  };
  for (let i = 0; i < n; i++) writeComponent(g, i, refused);
  return g;
}

// ----------------------------------------------------------------------
// valid-zero (J8)
// ----------------------------------------------------------------------

/** PROVISIONAL COEFFICIENT C(n). J8 adopts "the value proposed in
 *  the draft", but the draft gives only the form of the test and
 *  measured residual ratios, no number. It is set from residuals
 *  measured through trajectories (exact zeros by mirror symmetry,
 *  n = 125..343, U63-IMPL-REPORT.md): up to 100 steps true zeros
 *  stayed below about 30 n, and real derivatives above 1e9. The
 *  residual also grows with the number of steps, because rounding
 *  in the trajectory itself is amplified; in longer runs (200 steps
 *  and more were seen to exceed the line) a true zero can come back
 *  as a tiny 'ok' value. The line is not widened for that: the
 *  opposite error would discard real derivatives. */
export function validZeroCoefficient(n: number): number {
  return 1024 * n;
}

/** Classify a derivative away from any jump or guard. `termScale`
 *  is the sum of the absolute values of the terms that were added
 *  up to form `value`. */
export function classifyDerivative(
  value: number, termScale: number, coefficient: number,
): DerivativeResult {
  if (!Number.isFinite(value) || !Number.isFinite(termScale)) {
    return { status: 'unavailable', value: null, reason: BREAKDOWN_REASON, oneSided: null };
  }
  if (Math.abs(value) <= coefficient * Number.EPSILON * termScale) {
    return { status: 'valid-zero', value: 0, reason: 'below-noise-scale', oneSided: null };
  }
  return { status: 'ok', value, reason: 'smooth', oneSided: null };
}

// ----------------------------------------------------------------------
// Jump decision (J9, form (b)): rerun forward at x-h, x, x+h for
// decreasing h and look at the gap between the two one-sided
// difference quotients. On a smooth point the gap shrinks in
// proportion to h; on a kink it stays; on a jump of the objective
// it grows.
//
// Where the evaluator can also report which discrete branches it
// took (`signature`), three runs on identical branches are the same
// smooth composition and the probe stops there. This keeps rounding
// noise at small h, and discontinuities merely NEAR the point, from
// being read as a jump AT the point.
// ----------------------------------------------------------------------

export interface JumpProbeSample { value: number; signature?: string }
export interface JumpProbeResult {
  jump: boolean;
  /** Evaluations spent (including the centre one). */
  runs: number;
  left: number;
  right: number;
  h: number;
}

const PROBE_H_WITH_SIGNATURE = [1e-5, 1e-6, 1e-7, 1e-8, 1e-9, 1e-10, 1e-11, 1e-12];
const PROBE_H_PLAIN = [1e-4, 1e-5, 1e-6];

export function probeDerivativeJump(evaluate: (h: number) => JumpProbeSample): JumpProbeResult {
  const centre = evaluate(0);
  let runs = 1;
  const signed = centre.signature !== undefined;
  const ladder = signed ? PROBE_H_WITH_SIGNATURE : PROBE_H_PLAIN;
  const samples: { h: number; left: number; right: number; gap: number }[] = [];
  for (const h of ladder) {
    const plus = evaluate(h);
    const minus = evaluate(-h);
    runs += 2;
    const right = (plus.value - centre.value) / h;
    const left = (centre.value - minus.value) / h;
    samples.push({ h, left, right, gap: Math.abs(right - left) });
    if (signed && plus.signature === centre.signature && minus.signature === centre.signature) {
      return { jump: false, runs, left, right, h };
    }
  }
  // Compare across two decades: smooth -> 1e-2, kink -> 1, value
  // jump -> 1e2. 0.1 is the geometric middle of the first two. With
  // signatures the pair 1e-8 / 1e-10 is used, where unrelated nearby
  // discontinuities have mostly dropped out.
  const [a, b] = signed ? [samples[3], samples[5]] : [samples[0], samples[2]];
  const roundingFloor = (1024 * Number.EPSILON * Math.abs(centre.value)) / b.h;
  const jump = b.gap > roundingFloor && !(b.gap <= 0.1 * a.gap);
  return { jump, runs, left: b.left, right: b.right, h: b.h };
}
