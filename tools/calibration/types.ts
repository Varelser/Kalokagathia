/**
 * Offline gradient-free calibration loop (batch3 u7 — candidate 1+14,
 * corrected premise): shared types for parameter spaces, Gaussian Process
 * surrogates, Bayesian Optimization, deterministic GPU readback observables,
 * and static calibration table export (DEM repose / SPH Akinci sigma).
 *
 * Strictly offline tool code: never imported by the runtime bundle and
 * introduces zero product config keys.
 */

import type { GrainsDemReposeRow } from '../../lib/gpgpuGrains.ts';

export type CalibrationKernelKind = 'matern52' | 'rbf';
export type AcquisitionKind = 'ei' | 'lcb' | 'pi';
export type DoeMethod = 'lhs' | 'halton';

export interface ParameterDimension {
  /** Parameter identifier (e.g. 'muS', 'rollingFriction', 'gpgpuSphSurfaceTensionAkinci'). */
  name: string;
  /** Optional product config key mapped directly when evaluating in headless GPU mode. */
  configKey?: string;
  min: number;
  max: number;
  /** Optional log-scale search space (requires min > 0). */
  logScale?: boolean;
}

export interface GpHyperparameters {
  kernel: CalibrationKernelKind;
  /** Per-dimension lengthscales in normalized [0, 1]^d space. */
  lengthscales: number[];
  /** Signal variance sigma_f^2 (> 0). */
  signalVariance: number;
  /** Observation noise variance sigma_n^2 (nugget >= 1e-8). */
  noiseVariance: number;
}

export interface GpPrediction {
  mean: number;
  variance: number;
  std: number;
}

export interface EvaluationOutcome {
  /** Scalar composite objective to MINIMIZE (must be finite). */
  loss: number;
  /** Optional per-observable component errors for multi-objective / Pareto analysis. */
  components?: Record<string, number>;
  /** Measured observables returned by the evaluator (e.g. angleDeg, sigmaFit, profile). */
  observables?: Record<string, unknown>;
  /** Wall-clock evaluation duration in ms. */
  elapsedMs?: number;
  /** Optional provenance metadata (e.g. GPU route, step count, sample SHA). */
  meta?: Record<string, unknown>;
}

export interface CalibrationTrial {
  iteration: number;
  phase: 'doe' | 'bo';
  /** Raw parameter values in original units. */
  params: Record<string, number>;
  /** Normalized coordinates in [0, 1]^d. */
  unit: number[];
  loss: number;
  components: Record<string, number>;
  observables: Record<string, unknown>;
  acquisitionValue: number | null;
  predictedMean: number | null;
  predictedStd: number | null;
  elapsedMs: number;
  meta: Record<string, unknown>;
}

export interface ParetoPoint {
  iteration: number;
  params: Record<string, number>;
  loss: number;
  components: Record<string, number>;
}

export interface CredibleSummary {
  /** Loss threshold used to collect near-optimal credible trials. */
  lossThreshold: number;
  /** Trials whose observed loss <= lossThreshold. */
  trialIterations: number[];
  /** Per-parameter min/max interval across credible trials. */
  paramBounds: Record<string, { min: number; max: number; best: number }>;
}

export interface BayesOptOptions {
  dimensions: readonly ParameterDimension[];
  /** Total evaluation budget (including initial DoE). */
  maxEvaluations: number;
  /** Initial DoE sample count (default: clamp(2*d + 2, 4, maxEvaluations)). */
  initialSamples?: number;
  doeMethod?: DoeMethod;
  kernel?: CalibrationKernelKind;
  acquisition?: AcquisitionKind;
  /** Exploration weight: xi for EI/PI (default 0.01), kappa for LCB (default 1.96). */
  explorationWeight?: number;
  /** Random seed for deterministic DoE + acquisition search. */
  seed?: number;
  /** Number of random/quasi-random global candidates per acquisition step (default 512). */
  acquisitionCandidates?: number;
  /** Number of local refinement steps around the top candidates (default 32). */
  localRefinementSteps?: number;
  /** Early-stop when loss <= targetLossTolerance (default 0 = disabled). */
  targetLossTolerance?: number;
  /** Relative margin above best loss for credible parameter set reporting (default 0.15). */
  credibleMarginRatio?: number;
  /** Re-tune GP hyperparameters every N BO iterations (default 2). */
  hyperparamTuneInterval?: number;
  /** Optional callback after each evaluation. */
  onTrial?: (trial: CalibrationTrial) => void;
}

export interface BayesOptResult {
  best: CalibrationTrial;
  trials: CalibrationTrial[];
  hyperparameters: GpHyperparameters;
  paretoFront: ParetoPoint[];
  credibleSet: CredibleSummary;
  convergedEarly: boolean;
}

export type BlackBoxEvaluator = (
  params: Record<string, number>,
  iteration: number,
) => Promise<EvaluationOutcome> | EvaluationOutcome;

/**
 * Deterministic GPU readback sample shape — matches
 * DeterministicMeasureSample in lib/gpgpuDeterministicMeasure.ts.
 */
export interface ReadbackSample {
  step: number;
  timeSeconds: number;
  texSize: number;
  /** count * 4 Float32Array (x, y, z, age). */
  positions: Float32Array;
  /** count * 4 Float32Array (vx, vy, vz, phase). */
  velocities: Float32Array;
}

export interface DemHeapObservables {
  activeCount: number;
  parkedFraction: number;
  centroidXZ: [number, number];
  floorY: number;
  peakHeight: number;
  baseRadiusP95: number;
  aspectRatio: number;
  /** Surface angle of repose in degrees (slope of flank height profile). */
  angleDeg: number;
  /** R^2 goodness-of-fit of the flank linear regression. */
  flankR2: number;
  /** Radial bin centers (world units). */
  radialBins: number[];
  /** Upper-surface (P95) height above floorY per radial bin (full-field profile). */
  heightProfile: number[];
  /** Mean speed of active particles (settling diagnostic). */
  meanSpeed: number;
}

export interface DemReferenceTarget {
  targetAngleDeg: number;
  /** Optional full-field normalized radial height profile (same bin count as measurement). */
  referenceProfile?: readonly number[];
  /** Optional target heap aspect ratio (peakHeight / baseRadiusP95). */
  targetAspectRatio?: number;
  /** Speed threshold above which an unsettled-pile penalty is added (default 0.5). */
  maxSettledSpeed?: number;
  weights?: {
    angle?: number;
    profile?: number;
    aspectRatio?: number;
    unsettled?: number;
  };
}

export interface SphDropletObservables {
  activeCount: number;
  centroid: [number, number, number];
  radiusOfGyration: number;
  /** Effective droplet surface radius R = sqrt(5/3) * Rg (sphere equivalence). */
  effectiveRadius: number;
  /** Surface shell P95 radius from centroid. */
  radiusP95: number;
  /** Sphericity proxy in (0, 1]: ratio of min to max principal RMS spread. */
  sphericity: number;
  /** Mean interior density estimated from the readback particle positions. */
  interiorDensity: number;
  /** Interior EOS pressure p_in = eosStiffness * max(0, rho_in - restDensity). */
  interiorPressure: number;
  /** Static Laplace surface tension fit: sigma_fit = p_in * R / 2. */
  sigmaFit: number;
  /** Separable table value T_fit = sigma_fit * restDensity. */
  tableTFit: number;
  /** RMS particle speed (equilibration diagnostic). */
  rmsSpeed: number;
}

export interface SphReferenceTarget {
  /** Target static Laplace surface tension sigma (or specify targetT). */
  targetSigma?: number;
  /** Target separable table value T = sigma * rho0. */
  targetT?: number;
  /** Optional target effective droplet radius. */
  targetRadius?: number;
  /** Minimum acceptable sphericity before anisotropy penalty applies (default 0.85). */
  minSphericity?: number;
  /** RMS speed threshold above which an unequilibrated penalty applies (default 0.5). */
  maxRmsSpeed?: number;
  weights?: {
    sigma?: number;
    radius?: number;
    sphericity?: number;
    speed?: number;
  };
}

export interface HeadlessCaptureResponse {
  mode: true;
  fps: number;
  warmupSteps: number;
  route: string | null;
  samples: ReadbackSample[];
}

export interface HeadlessCaptureRequest {
  name: string;
  config: Record<string, unknown>;
  fps: number;
  warmupSteps: number;
  sampleSteps: number[];
}

export interface HeadlessCaptureTransport {
  capture(req: HeadlessCaptureRequest): Promise<HeadlessCaptureResponse>;
  close?(): Promise<void>;
}

export type DemReposeTableRow = GrainsDemReposeRow;
export type SphAkinciSigmaTableEntry = readonly [number, number];
