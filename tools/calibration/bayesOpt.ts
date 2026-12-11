/**
 * Gradient-free Bayesian Optimization loop (batch3 u7):
 * - Deterministic PRNG + Latin Hypercube (LHS) / Halton DoE
 * - Gaussian Process surrogate (Kriging)
 * - Acquisition functions: Expected Improvement (EI), Lower Confidence Bound (LCB),
 *   Probability of Improvement (PI)
 * - Global quasi-random + local coordinate refinement acquisition maximizer
 * - Pareto front extraction across multi-observable error components
 * - Credible parameter interval summary for uncertainty reporting
 */

import { defaultGpHyperparameters, fitGaussianProcess, type FittedGaussianProcess } from './surrogateGp.ts';
import type {
  AcquisitionKind,
  BayesOptOptions,
  BayesOptResult,
  BlackBoxEvaluator,
  CalibrationTrial,
  CredibleSummary,
  DoeMethod,
  GpHyperparameters,
  ParameterDimension,
  ParetoPoint,
} from './types.ts';

/** Deterministic Mulberry32 PRNG returning floats in [0, 1). */
export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal PDF phi(z). */
export function normalPdf(z: number): number {
  return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
}

/** Standard normal CDF Phi(z) (Abramowitz & Stegun 7.1.26, max err < 1.5e-7). */
export function normalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const poly = ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t;
  const erf = 1 - poly * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

const HALTON_PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53];

function radicalInverse(index: number, base: number): number {
  let result = 0;
  let f = 1 / base;
  let i = index;
  while (i > 0) {
    result += f * (i % base);
    i = Math.floor(i / base);
    f /= base;
  }
  return result;
}

/** Generate n deterministic space-filling samples in [0, 1]^dim. */
export function generateDoeSamples(
  n: number,
  dim: number,
  method: DoeMethod = 'lhs',
  seed = 1337,
): number[][] {
  if (n <= 0 || dim <= 0) return [];
  if (method === 'halton') {
    const out: number[][] = [];
    for (let i = 0; i < n; i++) {
      const pt: number[] = [];
      for (let d = 0; d < dim; d++) {
        const base = HALTON_PRIMES[d % HALTON_PRIMES.length];
        pt.push(radicalInverse(i + 1 + (seed % 97), base));
      }
      out.push(pt);
    }
    return out;
  }

  // Stratified Latin Hypercube Sampling (LHS)
  const rng = createSeededRng(seed);
  const perms: number[][] = [];
  for (let d = 0; d < dim; d++) {
    const idx = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = idx[i];
      idx[i] = idx[j];
      idx[j] = tmp;
    }
    perms.push(idx);
  }
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const pt: number[] = [];
    for (let d = 0; d < dim; d++) {
      pt.push((perms[d][i] + rng()) / n);
    }
    out.push(pt);
  }
  return out;
}

/** Map normalized [0, 1]^d point into raw parameter dictionary. */
export function unitToParams(
  unit: readonly number[],
  dimensions: readonly ParameterDimension[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (let d = 0; d < dimensions.length; d++) {
    const spec = dimensions[d];
    const u = Math.min(1, Math.max(0, unit[d]));
    if (spec.logScale) {
      if (!(spec.min > 0 && spec.max > spec.min)) {
        throw new Error(`Parameter "${spec.name}" with logScale requires 0 < min < max`);
      }
      const lo = Math.log(spec.min);
      const hi = Math.log(spec.max);
      out[spec.name] = Math.exp(lo + u * (hi - lo));
    } else {
      out[spec.name] = spec.min + u * (spec.max - spec.min);
    }
  }
  return out;
}

/** Map raw parameter dictionary into normalized [0, 1]^d point. */
export function paramsToUnit(
  params: Record<string, number>,
  dimensions: readonly ParameterDimension[],
): number[] {
  return dimensions.map((spec) => {
    const v = params[spec.name];
    if (spec.logScale) {
      const lo = Math.log(spec.min);
      const hi = Math.log(spec.max);
      return Math.min(1, Math.max(0, (Math.log(Math.max(spec.min, v)) - lo) / (hi - lo)));
    }
    const span = spec.max - spec.min;
    return span > 0 ? Math.min(1, Math.max(0, (v - spec.min) / span)) : 0;
  });
}

/**
 * Evaluate acquisition function to MAXIMIZE for a minimization problem.
 * Higher return value means a more promising candidate.
 */
export function evaluateAcquisition(
  mean: number,
  std: number,
  bestLoss: number,
  kind: AcquisitionKind,
  explorationWeight: number,
): number {
  const safeStd = Math.max(1e-12, std);
  if (kind === 'lcb') {
    // Minimizing (mean - kappa * std) is equivalent to maximizing -(mean - kappa * std)
    return -(mean - explorationWeight * safeStd);
  }
  const improvement = bestLoss - mean - explorationWeight;
  const z = improvement / safeStd;
  if (kind === 'pi') {
    return normalCdf(z);
  }
  // Expected Improvement (EI)
  return improvement * normalCdf(z) + safeStd * normalPdf(z);
}

function proposeNextPoint(
  gp: FittedGaussianProcess,
  observedX: readonly (readonly number[])[],
  bestX: readonly number[],
  bestLoss: number,
  kind: AcquisitionKind,
  explorationWeight: number,
  globalCandidates: number,
  localRefinementSteps: number,
  rng: () => number,
  iteration: number,
): { unit: number[]; acquisitionValue: number; predictedMean: number; predictedStd: number } {
  const dim = gp.dim;

  // Mix of Halton quasi-random + uniform random + perturbations around bestX
  const candidates: number[][] = [];
  const haltonCount = Math.floor(globalCandidates * 0.5);
  for (let i = 0; i < haltonCount; i++) {
    const pt: number[] = [];
    for (let d = 0; d < dim; d++) {
      const base = HALTON_PRIMES[d % HALTON_PRIMES.length];
      pt.push(radicalInverse(iteration * haltonCount + i + 1, base));
    }
    candidates.push(pt);
  }
  const localCount = Math.floor(globalCandidates * 0.25);
  for (let i = 0; i < localCount; i++) {
    const radius = i % 2 === 0 ? 0.15 : 0.04;
    const pt = bestX.map((v) => Math.min(1, Math.max(0, v + (rng() * 2 - 1) * radius)));
    candidates.push(pt);
  }
  while (candidates.length < globalCandidates) {
    candidates.push(Array.from({ length: dim }, () => rng()));
  }

  let bestCand = candidates[0];
  let bestScore = -Infinity;
  let bestPred = gp.predict(bestCand);

  const scorePoint = (pt: readonly number[]) => {
    const pred = gp.predict(pt);
    const acq = evaluateAcquisition(pred.mean, pred.std, bestLoss, kind, explorationWeight);
    return { acq, pred };
  };

  for (const pt of candidates) {
    const { acq, pred } = scorePoint(pt);
    if (acq > bestScore) {
      bestScore = acq;
      bestCand = pt;
      bestPred = pred;
    }
  }

  // Local stochastic coordinate refinement around the best candidate
  let current = [...bestCand];
  let stepSize = 0.08;
  for (let step = 0; step < localRefinementSteps; step++) {
    let improved = false;
    for (let d = 0; d < dim; d++) {
      for (const dir of [-1, 1]) {
        const trial = [...current];
        trial[d] = Math.min(1, Math.max(0, trial[d] + dir * stepSize));
        const { acq, pred } = scorePoint(trial);
        if (acq > bestScore) {
          bestScore = acq;
          current = trial;
          bestPred = pred;
          improved = true;
        }
      }
    }
    if (!improved) stepSize *= 0.55;
  }

  // Guard against exact duplicate proposal when EI collapses
  const minDistSq = observedX.reduce((acc, prev) => {
    let d2 = 0;
    for (let d = 0; d < dim; d++) {
      const diff = current[d] - prev[d];
      d2 += diff * diff;
    }
    return Math.min(acc, d2);
  }, Infinity);

  if (minDistSq < 1e-8) {
    // Pick the candidate with maximum posterior std (pure exploration tie-break)
    let maxStd = -1;
    for (const pt of candidates) {
      const pred = gp.predict(pt);
      if (pred.std > maxStd) {
        maxStd = pred.std;
        current = [...pt];
        bestPred = pred;
        bestScore = evaluateAcquisition(pred.mean, pred.std, bestLoss, kind, explorationWeight);
      }
    }
  }

  return {
    unit: current,
    acquisitionValue: bestScore,
    predictedMean: bestPred.mean,
    predictedStd: bestPred.std,
  };
}

/**
 * Extract the non-dominated Pareto front over trial error components
 * (minimization on every component). If components are empty, returns
 * the single best trial.
 */
export function extractParetoFront(trials: readonly CalibrationTrial[]): ParetoPoint[] {
  if (trials.length === 0) return [];
  const keys = Object.keys(trials[0].components);
  if (keys.length === 0) {
    let best = trials[0];
    for (const t of trials) if (t.loss < best.loss) best = t;
    return [{ iteration: best.iteration, params: { ...best.params }, loss: best.loss, components: {} }];
  }

  const front: ParetoPoint[] = [];
  for (let i = 0; i < trials.length; i++) {
    const a = trials[i];
    let dominated = false;
    for (let j = 0; j < trials.length; j++) {
      if (i === j) continue;
      const b = trials[j];
      let leAll = true;
      let ltAny = false;
      for (const k of keys) {
        const av = a.components[k] ?? Infinity;
        const bv = b.components[k] ?? Infinity;
        if (bv > av) {
          leAll = false;
          break;
        }
        if (bv < av) ltAny = true;
      }
      if (leAll && ltAny) {
        dominated = true;
        break;
      }
    }
    if (!dominated) {
      front.push({
        iteration: a.iteration,
        params: { ...a.params },
        loss: a.loss,
        components: { ...a.components },
      });
    }
  }
  front.sort((a, b) => a.loss - b.loss);
  return front;
}

/** Compute credible parameter intervals around the best observed loss. */
export function buildCredibleSummary(
  trials: readonly CalibrationTrial[],
  dimensions: readonly ParameterDimension[],
  best: CalibrationTrial,
  marginRatio: number,
): CredibleSummary {
  const lossThreshold = best.loss + Math.max(1e-6, Math.abs(best.loss) * marginRatio);
  const credible = trials.filter((t) => t.loss <= lossThreshold);
  const paramBounds: Record<string, { min: number; max: number; best: number }> = {};
  for (const spec of dimensions) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const t of credible) {
      const v = t.params[spec.name];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    paramBounds[spec.name] = {
      min: lo,
      max: hi,
      best: best.params[spec.name],
    };
  }
  return {
    lossThreshold,
    trialIterations: credible.map((t) => t.iteration),
    paramBounds,
  };
}

/**
 * Run the full gradient-free Bayesian Optimization loop:
 *   1. Initial space-filling DoE (LHS or Halton)
 *   2. Fit Gaussian Process surrogate (with periodic LML hyperparameter tuning)
 *   3. Maximize acquisition function (EI / LCB / PI) to pick next candidate
 *   4. Evaluate black-box objective and repeat until budget or tolerance
 */
export async function runBayesianOptimization(
  evaluator: BlackBoxEvaluator,
  options: BayesOptOptions,
): Promise<BayesOptResult> {
  const { dimensions, maxEvaluations } = options;
  if (dimensions.length === 0) {
    throw new Error('Bayesian optimization requires at least one parameter dimension');
  }
  if (!Number.isInteger(maxEvaluations) || maxEvaluations < 2) {
    throw new Error(`maxEvaluations must be an integer >= 2 (got ${maxEvaluations})`);
  }
  for (const d of dimensions) {
    if (!Number.isFinite(d.min) || !Number.isFinite(d.max) || d.max <= d.min) {
      throw new Error(`Invalid bounds for dimension "${d.name}": [${d.min}, ${d.max}]`);
    }
  }

  const dim = dimensions.length;
  const defaultInit = Math.min(maxEvaluations, Math.max(4, 2 * dim + 2));
  const initialSamples = Math.min(maxEvaluations, Math.max(2, options.initialSamples ?? defaultInit));
  const doeMethod: DoeMethod = options.doeMethod ?? 'lhs';
  const kernel = options.kernel ?? 'matern52';
  const acquisition: AcquisitionKind = options.acquisition ?? 'ei';
  const explorationWeight = options.explorationWeight ?? (acquisition === 'lcb' ? 1.96 : 0.01);
  const seed = options.seed ?? 20261209;
  const acquisitionCandidates = options.acquisitionCandidates ?? 512;
  const localRefinementSteps = options.localRefinementSteps ?? 28;
  const targetLossTolerance = options.targetLossTolerance ?? 0;
  const credibleMarginRatio = options.credibleMarginRatio ?? 0.15;
  const hyperparamTuneInterval = Math.max(1, options.hyperparamTuneInterval ?? 2);

  const rng = createSeededRng(seed ^ 0x9e3779b9);
  const doeUnits = generateDoeSamples(initialSamples, dim, doeMethod, seed);

  const trials: CalibrationTrial[] = [];
  const observedX: number[][] = [];
  const observedY: number[] = [];
  let best: CalibrationTrial | null = null;
  let convergedEarly = false;

  const evaluatePoint = async (
    unit: number[],
    phase: 'doe' | 'bo',
    acqValue: number | null,
    predMean: number | null,
    predStd: number | null,
  ): Promise<CalibrationTrial> => {
    const iteration = trials.length;
    const params = unitToParams(unit, dimensions);
    const t0 = Date.now();
    const outcome = await evaluator(params, iteration);
    const elapsedMs = outcome.elapsedMs ?? Date.now() - t0;
    if (!Number.isFinite(outcome.loss)) {
      throw new Error(`Evaluator returned non-finite loss at iteration ${iteration}: ${outcome.loss}`);
    }
    const trial: CalibrationTrial = {
      iteration,
      phase,
      params,
      unit: [...unit],
      loss: outcome.loss,
      components: { ...(outcome.components ?? {}) },
      observables: { ...(outcome.observables ?? {}) },
      acquisitionValue: acqValue,
      predictedMean: predMean,
      predictedStd: predStd,
      elapsedMs,
      meta: { ...(outcome.meta ?? {}) },
    };
    trials.push(trial);
    observedX.push([...unit]);
    observedY.push(trial.loss);
    if (!best || trial.loss < best.loss) {
      best = trial;
    }
    options.onTrial?.(trial);
    return trial;
  };

  // Phase 1: Initial DoE
  for (let i = 0; i < doeUnits.length; i++) {
    const trial = await evaluatePoint(doeUnits[i], 'doe', null, null, null);
    if (targetLossTolerance > 0 && trial.loss <= targetLossTolerance) {
      convergedEarly = true;
      break;
    }
  }

  let hyperparams: GpHyperparameters = defaultGpHyperparameters(dim, kernel);

  // Phase 2: Surrogate + Acquisition BO loop
  let boStep = 0;
  while (!convergedEarly && trials.length < maxEvaluations) {
    const shouldTune = boStep === 0 || boStep % hyperparamTuneInterval === 0;
    const gp = fitGaussianProcess(observedX, observedY, hyperparams, shouldTune);
    hyperparams = gp.hyperparameters;

    const currentBest = best!;
    const proposal = proposeNextPoint(
      gp,
      observedX,
      currentBest.unit,
      currentBest.loss,
      acquisition,
      explorationWeight,
      acquisitionCandidates,
      localRefinementSteps,
      rng,
      boStep + 1,
    );
    const trial = await evaluatePoint(
      proposal.unit,
      'bo',
      proposal.acquisitionValue,
      proposal.predictedMean,
      proposal.predictedStd,
    );
    boStep += 1;
    if (targetLossTolerance > 0 && trial.loss <= targetLossTolerance) {
      convergedEarly = true;
      break;
    }
  }

  // Final surrogate fit for reporting
  if (trials.length >= 2) {
    const finalGp = fitGaussianProcess(observedX, observedY, hyperparams, false);
    hyperparams = finalGp.hyperparameters;
  }

  const finalBest = best!;
  return {
    best: finalBest,
    trials,
    hyperparameters: hyperparams,
    paretoFront: extractParetoFront(trials),
    credibleSet: buildCredibleSummary(trials, dimensions, finalBest, credibleMarginRatio),
    convergedEarly,
  };
}
