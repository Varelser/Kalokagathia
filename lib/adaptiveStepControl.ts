// Adaptive step control grammar (Layer 1 WP12, phase A) — error
// estimation and the dt decision, as pure functions.
//
// The WP12 survey (kalokagathia-pro/LAYER1_WP12_INVESTIGATION.md
// §2 C8) found no error-based step control anywhere: the liquid
// substep derivation splits dt by a CFL cap (equal split, capped
// count), DEM runs a fixed dt, Grains a fixed iteration count.
// This module is the grammar the wiring (phase C) will consume:
//
//   estimate  — three pure estimators: iteration-residual
//               extrapolation, before/after state difference, and
//               step doubling (one full step vs two half steps).
//   decide    — one decision function: given an error estimate,
//               a tolerance and the current dt, say whether the
//               step stands and what dt comes next, with a safety
//               factor, a deadband around "keep", and hard caps
//               on the per-step growth / shrink factor.
//
// The tolerance receptacle: `AdaptiveStepParams.tolerance` is
// where a resolved config tolerance lands when phase C wires a
// solver. The existing key gpgpuLiquidErrorTolerance was verified
// at phase A to be resolved (lib/gpgpuLiquid.ts resolveLiquid →
// ResolvedLiquid.errorTolerance, clamped) and declared as a GLSL
// uniform, but consumed NOWHERE — no shader reads the uniform, no
// JS assigns it, and the iteration counts are fixed keys. See the
// appendix appended to LAYER1_WP12_INVESTIGATION.md (2026-11-28).
// `adaptiveStepParamsFromTolerance` is the shaped receptacle for
// that resolved value; nothing calls it yet.
//
// Pure module: no imports from the app, no state, no solver
// wiring (phase C). An unused grammar module cannot change the
// default configuration's behaviour.

// ── Error estimation ─────────────────────────────────────────

export interface ResidualErrorEstimate {
  sampleCount: number;
  /** The last residual norm supplied. */
  finalResidual: number;
  /** Geometric mean of the successive ratios r[i+1] / r[i] over
   *  the pairs where r[i] > 0. 1 when there is no usable pair
   *  (no evidence of contraction); 0 once a residual hits 0. */
  reductionRatio: number;
  /** Estimated error still remaining after the last iteration:
   *  for a contracting ratio q < 1, last · q / (1 - q) (the tail
   *  of the geometric series). Infinity when the residuals are
   *  not contracting and the last residual is non-zero. */
  estimatedRemainingError: number;
  /** True when the tail estimate is finite. */
  contracting: boolean;
}

/**
 * Estimate the remaining error of an iterative solve from its
 * residual-norm history. Throws on an empty history or a
 * non-finite / negative residual (loud, by design: a fabricated
 * estimate is worse than a refusal).
 */
export function estimateResidualError(residuals: ArrayLike<number>): ResidualErrorEstimate {
  const n = residuals.length;
  if (n === 0) {
    throw new Error('residual error estimation needs at least one residual');
  }
  for (let i = 0; i < n; i += 1) {
    if (!Number.isFinite(residuals[i]) || residuals[i] < 0) {
      throw new Error(`residual error estimation: residual ${i} is ${residuals[i]}, not a finite norm`);
    }
  }
  const finalResidual = residuals[n - 1];
  if (finalResidual === 0) {
    return { sampleCount: n, finalResidual, reductionRatio: 0, estimatedRemainingError: 0, contracting: true };
  }
  let logSum = 0;
  let pairs = 0;
  for (let i = 1; i < n; i += 1) {
    if (residuals[i - 1] > 0) {
      logSum += Math.log(residuals[i] / residuals[i - 1]);
      pairs += 1;
    }
  }
  if (pairs === 0) {
    return {
      sampleCount: n,
      finalResidual,
      reductionRatio: 1,
      estimatedRemainingError: Number.POSITIVE_INFINITY,
      contracting: false,
    };
  }
  const reductionRatio = Math.exp(logSum / pairs);
  const contracting = reductionRatio < 1;
  return {
    sampleCount: n,
    finalResidual,
    reductionRatio,
    estimatedRemainingError: contracting
      ? (finalResidual * reductionRatio) / (1 - reductionRatio)
      : Number.POSITIVE_INFINITY,
    contracting,
  };
}

export interface StateErrorEstimate {
  /** Number of compared components. */
  count: number;
  /** RMS of (after - before). For step doubling this is the RMS
   *  of the scaled difference, i.e. of the error estimate itself. */
  rmsDifference: number;
  /** Max |(after - before)| (scaled, for step doubling). */
  maxDifference: number;
  /** rmsDifference relative to the reference scale: the supplied
   *  scale, else the RMS of the reference state (after / fine).
   *  0 when both difference and scale are 0; Infinity when the
   *  scale is 0 but the difference is not. */
  relativeRms: number;
}

function rmsOf(values: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) sum += values[i] * values[i];
  return Math.sqrt(sum / values.length);
}

function differenceEstimate(
  before: ArrayLike<number>,
  after: ArrayLike<number>,
  divisor: number,
  referenceScale: number | undefined,
  caller: string,
): StateErrorEstimate {
  if (before.length !== after.length) {
    throw new Error(`${caller}: length mismatch (${before.length} vs ${after.length})`);
  }
  if (before.length === 0) {
    throw new Error(`${caller}: empty state`);
  }
  let sumSq = 0;
  let max = 0;
  for (let i = 0; i < before.length; i += 1) {
    const d = Math.abs(after[i] - before[i]) / divisor;
    sumSq += d * d;
    if (d > max) max = d;
  }
  const rmsDifference = Math.sqrt(sumSq / before.length);
  let scale = referenceScale;
  if (scale === undefined) {
    scale = rmsOf(after);
    if (scale === 0) scale = rmsOf(before);
  }
  const relativeRms = scale > 0 ? rmsDifference / scale : rmsDifference === 0 ? 0 : Number.POSITIVE_INFINITY;
  return { count: before.length, rmsDifference, maxDifference: max, relativeRms };
}

/**
 * Error estimate from a before/after state difference: how far
 * one step (or one solve) moved the state, as RMS / max /
 * relative RMS. This is the estimate shape a step-doubling or
 * embedded pair produces before it reaches the controller.
 */
export function estimateStateDifferenceError(
  before: ArrayLike<number>,
  after: ArrayLike<number>,
  referenceScale?: number,
): StateErrorEstimate {
  return differenceEstimate(before, after, 1, referenceScale, 'state difference error estimation');
}

/**
 * Step-doubling estimate: given the state after one step of size
 * dt (`coarse`) and after two steps of size dt/2 (`fine`), the
 * error of the FINE result is (fine - coarse) / (2^order - 1)
 * for a method of the given order. RMS / max / relative RMS of
 * that error estimate.
 */
export function estimateStepDoublingError(
  coarse: ArrayLike<number>,
  fine: ArrayLike<number>,
  order: number,
  referenceScale?: number,
): StateErrorEstimate {
  if (!Number.isFinite(order) || order < 1) {
    throw new Error(`step doubling error estimation: order ${order} is not a finite number >= 1`);
  }
  return differenceEstimate(coarse, fine, Math.pow(2, order) - 1, referenceScale, 'step doubling error estimation');
}

// ── Step decision ────────────────────────────────────────────

export interface AdaptiveStepParams {
  /** Error tolerance the estimate is judged against. > 0. This
   *  is the receptacle a resolved config tolerance lands in
   *  (see the module header). */
  tolerance: number;
  /** Safety factor on the raw controller factor. (0, 1]. */
  safety: number;
  /** Hard floor for the per-step dt factor. (0, 1]. */
  minFactor: number;
  /** Hard cap for the per-step dt factor. >= 1. */
  maxFactor: number;
  /** Method order: the local error scales as dt^(order + 1), so
   *  the controller exponent is 1 / (order + 1). >= 0. */
  order: number;
  /** Raw factors within [1 / deadband, deadband] snap to exactly
   *  1 ("keep"). >= 1. */
  deadband: number;
  /** Optional absolute clamps for the decided dt. */
  dtMin?: number;
  dtMax?: number;
}

export const DEFAULT_ADAPTIVE_STEP_PARAMS: Omit<AdaptiveStepParams, 'tolerance'> = {
  safety: 0.9,
  minFactor: 0.2,
  maxFactor: 2,
  order: 2,
  deadband: 1.1,
};

/**
 * Fill defaults and validate. Throws on any out-of-range field
 * (loud, by design). `tolerance` is required.
 */
export function resolveAdaptiveStepParams(
  params: Partial<AdaptiveStepParams> & { tolerance: number },
): AdaptiveStepParams {
  const resolved: AdaptiveStepParams = { ...DEFAULT_ADAPTIVE_STEP_PARAMS, ...params };
  const fail = (field: string, value: number, rule: string): never => {
    throw new Error(`adaptive step params: ${field} = ${value} violates ${rule}`);
  };
  if (!Number.isFinite(resolved.tolerance) || resolved.tolerance <= 0) {
    fail('tolerance', resolved.tolerance, 'tolerance > 0');
  }
  if (!Number.isFinite(resolved.safety) || resolved.safety <= 0 || resolved.safety > 1) {
    fail('safety', resolved.safety, '0 < safety <= 1');
  }
  if (!Number.isFinite(resolved.minFactor) || resolved.minFactor <= 0 || resolved.minFactor > 1) {
    fail('minFactor', resolved.minFactor, '0 < minFactor <= 1');
  }
  if (!Number.isFinite(resolved.maxFactor) || resolved.maxFactor < 1) {
    fail('maxFactor', resolved.maxFactor, 'maxFactor >= 1');
  }
  if (!Number.isFinite(resolved.order) || resolved.order < 0) {
    fail('order', resolved.order, 'order >= 0');
  }
  if (!Number.isFinite(resolved.deadband) || resolved.deadband < 1) {
    fail('deadband', resolved.deadband, 'deadband >= 1');
  }
  if (resolved.dtMin !== undefined && (!Number.isFinite(resolved.dtMin) || resolved.dtMin < 0)) {
    fail('dtMin', resolved.dtMin, 'dtMin >= 0');
  }
  if (resolved.dtMax !== undefined && (!Number.isFinite(resolved.dtMax) || resolved.dtMax <= 0)) {
    fail('dtMax', resolved.dtMax, 'dtMax > 0');
  }
  if (resolved.dtMin !== undefined && resolved.dtMax !== undefined && resolved.dtMin > resolved.dtMax) {
    fail('dtMin', resolved.dtMin, 'dtMin <= dtMax');
  }
  return resolved;
}

/**
 * The receptacle for a resolved config tolerance (e.g.
 * ResolvedLiquid.errorTolerance, from the gpgpuLiquidErrorTolerance
 * key): build controller params around it. Phase C wiring feeds
 * the solver's error estimate and this params object to
 * decideAdaptiveStep and applies `nextDt` to its step derivation.
 */
export function adaptiveStepParamsFromTolerance(
  tolerance: number,
  overrides: Partial<AdaptiveStepParams> = {},
): AdaptiveStepParams {
  return resolveAdaptiveStepParams({ ...overrides, tolerance });
}

export type AdaptiveStepAction = 'grow' | 'keep' | 'shrink' | 'reject';

export interface AdaptiveStepDecision {
  /** False when the error estimate exceeded the tolerance: the
   *  step does not stand and must be retried at the smaller dt. */
  accepted: boolean;
  action: AdaptiveStepAction;
  errorEstimate: number;
  tolerance: number;
  /** errorEstimate / tolerance. */
  errorRatio: number;
  /** safety · (tolerance / error)^(1 / (order + 1)), before the
   *  deadband and the factor caps. Infinity for a zero estimate. */
  rawFactor: number;
  /** The decided per-step dt factor, after deadband + caps. */
  factor: number;
  /** The dt that was judged. */
  dt: number;
  /** dt · factor, clamped to [dtMin, dtMax] when those are set. */
  nextDt: number;
}

/**
 * Judge one step. Grammar:
 *   error > tolerance  → reject; factor shrinks dt, floored at
 *                        minFactor (never grows on a rejection).
 *   error <= tolerance → accept; the raw factor inside the
 *                        deadband keeps dt unchanged, above it
 *                        grows (capped at maxFactor), below it
 *                        shrinks the NEXT step (floored at
 *                        minFactor).
 *   error = 0          → accept and grow at maxFactor.
 */
export function decideAdaptiveStep(input: {
  errorEstimate: number;
  dt: number;
  params: AdaptiveStepParams;
}): AdaptiveStepDecision {
  const { errorEstimate, dt } = input;
  const params = resolveAdaptiveStepParams(input.params);
  if (!Number.isFinite(errorEstimate) || errorEstimate < 0) {
    throw new Error(`adaptive step decision: error estimate ${errorEstimate} is not a finite number >= 0`);
  }
  if (!Number.isFinite(dt) || dt <= 0) {
    throw new Error(`adaptive step decision: dt ${dt} is not a finite number > 0`);
  }
  const tolerance = params.tolerance;
  const errorRatio = errorEstimate / tolerance;
  const exponent = 1 / (params.order + 1);
  const rawFactor =
    errorEstimate === 0
      ? Number.POSITIVE_INFINITY
      : params.safety * Math.pow(tolerance / errorEstimate, exponent);

  let accepted: boolean;
  let action: AdaptiveStepAction;
  let factor: number;
  if (errorEstimate > tolerance) {
    accepted = false;
    action = 'reject';
    factor = Math.max(params.minFactor, Math.min(rawFactor, 1));
  } else if (rawFactor > params.deadband) {
    accepted = true;
    factor = Math.min(rawFactor, params.maxFactor);
    action = factor > 1 ? 'grow' : 'keep';
  } else if (rawFactor < 1 / params.deadband) {
    accepted = true;
    action = 'shrink';
    factor = Math.max(rawFactor, params.minFactor);
  } else {
    accepted = true;
    action = 'keep';
    factor = 1;
  }
  let nextDt = dt * factor;
  if (params.dtMin !== undefined) nextDt = Math.max(nextDt, params.dtMin);
  if (params.dtMax !== undefined) nextDt = Math.min(nextDt, params.dtMax);
  return { accepted, action, errorEstimate, tolerance, errorRatio, rawFactor, factor, dt, nextDt };
}
