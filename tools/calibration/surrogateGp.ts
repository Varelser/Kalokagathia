/**
 * Pure TypeScript Gaussian Process Regression (Kriging) surrogate for the
 * offline gradient-free calibration loop (batch3 u7).
 *
 * Features:
 * - Matérn 5/2 and Squared-Exponential (RBF) ARD kernels on [0, 1]^d
 * - Output standardization (zero mean, unit variance) for scale invariance
 * - Cholesky factorization with adaptive diagonal jitter
 * - Exact posterior mean/variance prediction
 * - Log Marginal Likelihood (LML) evaluation + deterministic coordinate-search
 *   hyperparameter tuning
 */

import type { CalibrationKernelKind, GpHyperparameters, GpPrediction } from './types.ts';

const SQRT5 = Math.sqrt(5);
const TWO_PI = 2 * Math.PI;

/** Kernel evaluation k(x, y) in normalized [0, 1]^d coordinates. */
export function evaluateKernel(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  params: GpHyperparameters,
): number {
  let r2 = 0;
  for (let d = 0; d < x.length; d++) {
    const ls = Math.max(1e-4, params.lengthscales[d] ?? params.lengthscales[0] ?? 0.3);
    const diff = (x[d] - y[d]) / ls;
    r2 += diff * diff;
  }
  if (params.kernel === 'rbf') {
    return params.signalVariance * Math.exp(-0.5 * r2);
  }
  // Matérn 5/2
  const r = Math.sqrt(r2);
  const s = SQRT5 * r;
  return params.signalVariance * (1 + s + (5 / 3) * r2) * Math.exp(-s);
}

/**
 * Lower-triangular Cholesky decomposition A = L * L^T for a symmetric
 * positive-definite n x n matrix stored in row-major Float64Array.
 * Returns null if A is not positive definite.
 */
export function choleskyDecompose(matrix: Float64Array, n: number): Float64Array | null {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = matrix[i * n + j];
      for (let k = 0; k < j; k++) {
        sum -= L[i * n + k] * L[j * n + k];
      }
      if (i === j) {
        if (!(sum > 0) || !Number.isFinite(sum)) return null;
        L[i * n + j] = Math.sqrt(sum);
      } else {
        L[i * n + j] = sum / L[j * n + j];
      }
    }
  }
  return L;
}

/** Forward substitution: solve L * x = b where L is lower triangular. */
export function solveLowerTriangular(L: Float64Array, b: Float64Array, n: number): Float64Array {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) {
      sum -= L[i * n + k] * x[k];
    }
    x[i] = sum / L[i * n + i];
  }
  return x;
}

/** Backward substitution: solve L^T * x = b where L is lower triangular. */
export function solveUpperTriangularTranspose(
  L: Float64Array,
  b: Float64Array,
  n: number,
): Float64Array {
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = b[i];
    for (let k = i + 1; k < n; k++) {
      sum -= L[k * n + i] * x[k];
    }
    x[i] = sum / L[i * n + i];
  }
  return x;
}

export interface FittedGaussianProcess {
  readonly dim: number;
  readonly count: number;
  readonly hyperparameters: GpHyperparameters;
  readonly logMarginalLikelihood: number;
  predict(x: readonly number[]): GpPrediction;
}

interface FactorizedModel {
  L: Float64Array;
  alpha: Float64Array;
  lml: number;
}

function factorizeGram(
  X: readonly (readonly number[])[],
  yStd: Float64Array,
  params: GpHyperparameters,
): FactorizedModel | null {
  const n = X.length;
  const K = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      const val = evaluateKernel(X[i], X[j], params);
      K[i * n + j] = val;
      K[j * n + i] = val;
    }
  }

  let L: Float64Array | null = null;
  let jitter = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const diagBoost = Math.max(1e-8, params.noiseVariance) + jitter;
    const Kjit = Float64Array.from(K);
    for (let i = 0; i < n; i++) {
      Kjit[i * n + i] += diagBoost;
    }
    L = choleskyDecompose(Kjit, n);
    if (L) break;
    jitter = jitter === 0 ? 1e-6 : jitter * 10;
  }
  if (!L) return null;

  const z = solveLowerTriangular(L, yStd, n);
  const alpha = solveUpperTriangularTranspose(L, z, n);

  let dataFit = 0;
  let logDet = 0;
  for (let i = 0; i < n; i++) {
    dataFit += yStd[i] * alpha[i];
    logDet += Math.log(L[i * n + i]);
  }
  const lml = -0.5 * dataFit - logDet - 0.5 * n * Math.log(TWO_PI);
  if (!Number.isFinite(lml)) return null;
  return { L, alpha, lml };
}

export function defaultGpHyperparameters(
  dim: number,
  kernel: CalibrationKernelKind = 'matern52',
): GpHyperparameters {
  return {
    kernel,
    lengthscales: Array.from({ length: dim }, () => 0.35),
    signalVariance: 1.0,
    noiseVariance: 1e-4,
  };
}

/**
 * Fit a Gaussian Process surrogate to normalized inputs X in [0, 1]^d and
 * scalar targets y.
 */
export function fitGaussianProcess(
  X: readonly (readonly number[])[],
  y: readonly number[],
  hyperparameters?: GpHyperparameters,
  tuneHyperparameters = true,
): FittedGaussianProcess {
  const n = X.length;
  if (n === 0 || n !== y.length) {
    throw new Error(`GP fit requires non-empty matching X and y (got ${n} and ${y.length})`);
  }
  const dim = X[0].length;
  if (dim <= 0) {
    throw new Error('GP fit requires dimension >= 1');
  }

  let yMean = 0;
  for (let i = 0; i < n; i++) yMean += y[i];
  yMean /= n;

  let yVar = 0;
  for (let i = 0; i < n; i++) {
    const d = y[i] - yMean;
    yVar += d * d;
  }
  yVar /= n;
  const yStdScale = yVar > 1e-12 ? Math.sqrt(yVar) : 1;

  const yStd = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    yStd[i] = (y[i] - yMean) / yStdScale;
  }

  let bestParams: GpHyperparameters = hyperparameters
    ? {
        kernel: hyperparameters.kernel,
        lengthscales: [...hyperparameters.lengthscales],
        signalVariance: hyperparameters.signalVariance,
        noiseVariance: hyperparameters.noiseVariance,
      }
    : defaultGpHyperparameters(dim);

  let bestModel = factorizeGram(X, yStd, bestParams);
  if (!bestModel) {
    bestParams = defaultGpHyperparameters(dim, bestParams.kernel);
    bestModel = factorizeGram(X, yStd, bestParams);
  }
  if (!bestModel) {
    throw new Error('GP fit failed to factorize kernel matrix');
  }

  if (tuneHyperparameters && n >= 4) {
    // 1. Coarse isotropic sweep over lengthscale and noise variance
    const lsGrid = [0.08, 0.16, 0.3, 0.55, 1.0, 2.0];
    const noiseGrid = [1e-6, 1e-4, 1e-2, 5e-2];
    const sigGrid = [0.5, 1.0, 2.0];
    for (const ls of lsGrid) {
      for (const noise of noiseGrid) {
        for (const sig of sigGrid) {
          const cand: GpHyperparameters = {
            kernel: bestParams.kernel,
            lengthscales: Array.from({ length: dim }, () => ls),
            signalVariance: sig,
            noiseVariance: noise,
          };
          const model = factorizeGram(X, yStd, cand);
          if (model && model.lml > bestModel.lml) {
            bestModel = model;
            bestParams = cand;
          }
        }
      }
    }

    // 2. Per-dimension ARD coordinate refinement (2 passes)
    const factors = [0.5, 0.72, 1.4, 2.0];
    for (let pass = 0; pass < 2; pass++) {
      for (let d = 0; d < dim; d++) {
        const baseLs = bestParams.lengthscales[d];
        for (const f of factors) {
          const nextLs = Math.min(4.0, Math.max(0.03, baseLs * f));
          const lengthscales = [...bestParams.lengthscales];
          lengthscales[d] = nextLs;
          const cand: GpHyperparameters = { ...bestParams, lengthscales };
          const model = factorizeGram(X, yStd, cand);
          if (model && model.lml > bestModel.lml) {
            bestModel = model;
            bestParams = cand;
          }
        }
      }
      for (const f of [0.3, 0.6, 1.6, 3.0]) {
        const nextNoise = Math.min(0.25, Math.max(1e-7, bestParams.noiseVariance * f));
        const cand: GpHyperparameters = { ...bestParams, noiseVariance: nextNoise };
        const model = factorizeGram(X, yStd, cand);
        if (model && model.lml > bestModel.lml) {
          bestModel = model;
          bestParams = cand;
        }
      }
    }
  }

  const finalModel = bestModel;
  const finalParams = bestParams;
  const XCopy = X.map((row) => Float64Array.from(row));

  return {
    dim,
    count: n,
    hyperparameters: finalParams,
    logMarginalLikelihood: finalModel.lml,
    predict(x: readonly number[]): GpPrediction {
      const kStar = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        kStar[i] = evaluateKernel(x, XCopy[i], finalParams);
      }
      let muStd = 0;
      for (let i = 0; i < n; i++) {
        muStd += kStar[i] * finalModel.alpha[i];
      }
      const v = solveLowerTriangular(finalModel.L, kStar, n);
      let vNorm2 = 0;
      for (let i = 0; i < n; i++) {
        vNorm2 += v[i] * v[i];
      }
      const kSelf = evaluateKernel(x, x, finalParams);
      const varStd = Math.max(1e-12, kSelf - vNorm2);
      const mean = yMean + muStd * yStdScale;
      const variance = varStd * yStdScale * yStdScale;
      return {
        mean,
        variance,
        std: Math.sqrt(variance),
      };
    },
  };
}
