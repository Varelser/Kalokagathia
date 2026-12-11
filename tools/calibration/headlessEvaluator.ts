/**
 * Headless GPU deterministic measurement evaluator (batch3 u7 — corrected
 * premise: evaluates the product's real GPU sim headlessly via the
 * deterministic measurement hook window.__kaloDiag.runDeterministicCapture,
 * NEVER an in-product CPU twin).
 *
 * Route:
 *   1. Encode candidate config into #c=<deflate-raw base64url> (matching
 *      lib/shareLink.ts and scripts/headless-sweep.mjs) with
 *      gpgpuDeterministicMode: true and gpgpuDeterministicFps: fps.
 *   2. Navigate Playwright Chromium to `${appUrl}?diag=1&cpu=0#c=${hash}`.
 *   3. Await `window.__kaloDiag.runDeterministicCapture({ warmupSteps, sampleSteps })`
 *      which invokes `runDeterministicMeasurement` (lib/gpgpuDeterministicMeasure.ts).
 *   4. Convert readback samples into Float32Arrays and compute observables + loss.
 */

import zlib from 'node:zlib';
import { runBayesianOptimization } from './bayesOpt.ts';
import {
  evaluateDemHeapLoss,
  evaluateSphDropletLoss,
  measureDemHeapObservables,
  measureSphDropletObservables,
} from './observables.ts';
import {
  buildDemReposeTable,
  buildSphAkinciSigmaTable,
  formatDemReposeTableTs,
  formatSphAkinciSigmaTableTs,
} from './tableExport.ts';
import type {
  BayesOptOptions,
  BayesOptResult,
  BlackBoxEvaluator,
  DemReferenceTarget,
  DemReposeTableRow,
  HeadlessCaptureRequest,
  HeadlessCaptureResponse,
  HeadlessCaptureTransport,
  ParameterDimension,
  ReadbackSample,
  SphAkinciSigmaTableEntry,
  SphReferenceTarget,
} from './types.ts';

/**
 * Encode `{ name, config }` into the exact `#c=` deflate-raw base64url
 * payload accepted by `lib/shareLink.ts`.
 */
export function encodeConfigHash(name: string, config: Record<string, unknown>): string {
  const json = JSON.stringify({ name, config });
  return zlib.deflateRawSync(Buffer.from(json, 'utf8')).toString('base64url');
}

/** Decode a `#c=` deflate-raw base64url payload (round-trip verification). */
export function decodeConfigHash(hash: string): { name: string; config: Record<string, unknown> } {
  const clean = hash.startsWith('#c=') ? hash.slice(3) : hash;
  const raw = zlib.inflateRawSync(Buffer.from(clean, 'base64url')).toString('utf8');
  return JSON.parse(raw) as { name: string; config: Record<string, unknown> };
}

/**
 * Merge candidate parameter overrides with deterministic measurement flags
 * without modifying quality settings (particle count, resolution, render quality).
 */
export function buildDeterministicConfig(
  baseConfig: Record<string, unknown>,
  overrides: Record<string, unknown>,
  fps: number,
): Record<string, unknown> {
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`Deterministic evaluation requires positive finite fps (got ${fps})`);
  }
  return {
    ...baseConfig,
    ...overrides,
    gpgpuDeterministicMode: true,
    gpgpuDeterministicFps: Math.round(fps),
  };
}

/** Build the full `?diag=1&cpu=0#c=...` URL for headless GPU deterministic capture. */
export function buildDeterministicEvalUrl(
  appUrl: string,
  name: string,
  config: Record<string, unknown>,
  fps: number,
): string {
  const detConfig = buildDeterministicConfig(config, {}, fps);
  const hash = encodeConfigHash(name, detConfig);
  const base = appUrl.split('#')[0];
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}diag=1&cpu=0#c=${hash}`;
}

export interface PlaywrightTransportOptions {
  appUrl: string;
  chromePath?: string;
  useMetal?: boolean;
  viewport?: { width: number; height: number };
  settleMs?: number;
  loadTimeoutMs?: number;
}

interface RawDiagCaptureResult {
  error?: string;
  mode?: boolean;
  fps?: number;
  warmupSteps?: number;
  route?: string | null;
  samples?: Array<{
    step: number;
    timeSeconds: number;
    texSize: number;
    pos: number[];
    vel: number[];
  }>;
}

/**
 * Create a Playwright-backed HeadlessCaptureTransport that drives the product
 * GPU simulation via `window.__kaloDiag.runDeterministicCapture`.
 */
export async function createPlaywrightCaptureTransport(
  options: PlaywrightTransportOptions,
): Promise<HeadlessCaptureTransport> {
  const pw = await import('playwright');
  const launchArgs = ['--mute-audio'];
  if (options.useMetal) launchArgs.push('--use-angle=metal');
  const launchOpts: { headless: boolean; args: string[]; executablePath?: string } = {
    headless: true,
    args: launchArgs,
  };
  if (options.chromePath) launchOpts.executablePath = options.chromePath;

  const browser = await pw.chromium.launch(launchOpts);
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 1280, height: 720 },
  });
  const page = await context.newPage();
  const settleMs = options.settleMs ?? 2500;
  const loadTimeoutMs = options.loadTimeoutMs ?? 60000;

  return {
    async capture(req: HeadlessCaptureRequest): Promise<HeadlessCaptureResponse> {
      const url = buildDeterministicEvalUrl(options.appUrl, req.name, req.config, req.fps);
      await page.goto('about:blank');
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: loadTimeoutMs });
      await page.waitForSelector('canvas', { timeout: loadTimeoutMs });
      await page.waitForFunction(
        () => {
          const w = window as unknown as { __kaloDiag?: { runDeterministicCapture?: unknown } };
          return typeof w.__kaloDiag?.runDeterministicCapture === 'function';
        },
        { timeout: loadTimeoutMs },
      );
      if (settleMs > 0) await page.waitForTimeout(settleMs);

      const raw = (await page.evaluate(
        async ({ warmupSteps, sampleSteps }) => {
          const w = window as unknown as {
            __kaloDiag?: {
              runDeterministicCapture: (a: {
                warmupSteps: number;
                sampleSteps: number[];
              }) => Promise<unknown>;
            };
          };
          if (!w.__kaloDiag?.runDeterministicCapture) {
            return { error: 'diag-hook-missing' };
          }
          return await w.__kaloDiag.runDeterministicCapture({ warmupSteps, sampleSteps });
        },
        { warmupSteps: req.warmupSteps, sampleSteps: req.sampleSteps },
      )) as RawDiagCaptureResult;

      if (!raw || raw.error) {
        throw new Error(`Headless deterministic capture failed: ${raw?.error ?? 'empty-response'}`);
      }
      if (!raw.mode || !Array.isArray(raw.samples) || raw.samples.length === 0) {
        throw new Error('Headless deterministic capture returned no samples');
      }

      const samples: ReadbackSample[] = raw.samples.map((s) => ({
        step: s.step,
        timeSeconds: s.timeSeconds,
        texSize: s.texSize,
        positions: Float32Array.from(s.pos),
        velocities: Float32Array.from(s.vel),
      }));

      return {
        mode: true,
        fps: raw.fps ?? req.fps,
        warmupSteps: raw.warmupSteps ?? req.warmupSteps,
        route: raw.route ?? null,
        samples,
      };
    },
    async close(): Promise<void> {
      await browser.close();
    },
  };
}

/** Map BO parameter dict onto product config keys using ParameterDimension specs. */
export function mapParamsToConfigOverrides(
  params: Record<string, number>,
  dimensions: readonly ParameterDimension[],
): Record<string, number> {
  const overrides: Record<string, number> = {};
  for (const dim of dimensions) {
    const key = dim.configKey ?? dim.name;
    overrides[key] = params[dim.name];
  }
  return overrides;
}

export interface DemHeadlessEvaluatorSpec {
  baseConfig: Record<string, unknown>;
  dimensions: readonly ParameterDimension[];
  target: DemReferenceTarget;
  fps: number;
  warmupSteps: number;
  sampleSteps: number[];
  numBins?: number;
  sceneName?: string;
}

/**
 * Create a BlackBoxEvaluator for DEM angle-of-repose + heap-morphology
 * calibration backed by the headless GPU deterministic capture transport.
 */
export function createDemHeadlessEvaluator(
  transport: HeadlessCaptureTransport,
  spec: DemHeadlessEvaluatorSpec,
): BlackBoxEvaluator {
  return async (params, iteration) => {
    const t0 = Date.now();
    const overrides = mapParamsToConfigOverrides(params, spec.dimensions);
    // Ensure manual friction/rolling keys govern when calibrating the repose table
    // (gpgpuGrainsReposeAngle: 0 disables the existing table override).
    const config = buildDeterministicConfig(
      spec.baseConfig,
      {
        gpgpuGrainsEnabled: true,
        gpgpuGrainsDemEnabled: true,
        gpgpuGrainsReposeAngle: 0,
        ...overrides,
      },
      spec.fps,
    );
    const resp = await transport.capture({
      name: `${spec.sceneName ?? 'dem-cal'}-iter${iteration}`,
      config,
      fps: spec.fps,
      warmupSteps: spec.warmupSteps,
      sampleSteps: spec.sampleSteps,
    });
    const lastSample = resp.samples[resp.samples.length - 1];
    const obs = measureDemHeapObservables(lastSample, { numBins: spec.numBins });
    const outcome = evaluateDemHeapLoss(obs, spec.target);
    return {
      ...outcome,
      elapsedMs: Date.now() - t0,
      meta: {
        route: resp.route,
        fps: resp.fps,
        warmupSteps: resp.warmupSteps,
        step: lastSample.step,
        activeCount: obs.activeCount,
      },
    };
  };
}

export interface SphHeadlessEvaluatorSpec {
  baseConfig: Record<string, unknown>;
  dimensions: readonly ParameterDimension[];
  target: SphReferenceTarget;
  fps: number;
  warmupSteps: number;
  sampleSteps: number[];
  kernelRadius: number;
  restDensity: number;
  eosStiffness?: number;
  useUnitKernel?: boolean;
  sceneName?: string;
}

/**
 * Create a BlackBoxEvaluator for SPH Akinci surface-tension sigma calibration
 * backed by the headless GPU deterministic capture transport.
 */
export function createSphHeadlessEvaluator(
  transport: HeadlessCaptureTransport,
  spec: SphHeadlessEvaluatorSpec,
): BlackBoxEvaluator {
  return async (params, iteration) => {
    const t0 = Date.now();
    const overrides = mapParamsToConfigOverrides(params, spec.dimensions);
    // Calibrate in raw 'coefficient' mode so strength is applied directly
    // without going through the existing SPH_AKINCI_SIGMA_TABLE inverse.
    const config = buildDeterministicConfig(
      spec.baseConfig,
      {
        gpgpuSphEnabled: true,
        gpgpuSphSurfaceTensionAkinciMode: 'coefficient',
        gpgpuSphRadius: spec.kernelRadius,
        gpgpuSphRestDensity: spec.restDensity,
        ...overrides,
      },
      spec.fps,
    );
    const resp = await transport.capture({
      name: `${spec.sceneName ?? 'sph-cal'}-iter${iteration}`,
      config,
      fps: spec.fps,
      warmupSteps: spec.warmupSteps,
      sampleSteps: spec.sampleSteps,
    });
    const lastSample = resp.samples[resp.samples.length - 1];
    const obs = measureSphDropletObservables(lastSample, {
      kernelRadius: spec.kernelRadius,
      restDensity: spec.restDensity,
      eosStiffness: spec.eosStiffness,
      useUnitKernel: spec.useUnitKernel,
    });
    const outcome = evaluateSphDropletLoss(obs, spec.target);
    return {
      ...outcome,
      elapsedMs: Date.now() - t0,
      meta: {
        route: resp.route,
        fps: resp.fps,
        warmupSteps: resp.warmupSteps,
        step: lastSample.step,
        activeCount: obs.activeCount,
      },
    };
  };
}

/** Default DEM contact parameter search space for GRAINS_DEM_REPOSE_TABLE calibration. */
export const DEFAULT_DEM_REPOSE_DIMENSIONS: readonly ParameterDimension[] = [
  { name: 'muS', configKey: 'gpgpuGrainsFriction', min: 0.05, max: 0.85 },
  { name: 'rollingFriction', configKey: 'gpgpuGrainsDemRollingFriction', min: 0.0, max: 0.6 },
];

/** Default SPH Akinci strength search space for SPH_AKINCI_SIGMA_TABLE calibration. */
export const DEFAULT_SPH_AKINCI_DIMENSIONS: readonly ParameterDimension[] = [
  { name: 'strength', configKey: 'gpgpuSphSurfaceTensionAkinci', min: 0.25, max: 6.0, logScale: true },
];

export interface DemTableCalibrationResult {
  runs: Array<{ targetAngleDeg: number; bo: BayesOptResult }>;
  rows: DemReposeTableRow[];
  valid: boolean;
  validationErrors: string[];
  tsSnippet: string;
}

/**
 * Run the BO calibration loop across a ladder of target repose angles
 * (e.g. [15, 20, 25, 30, 35, 40]) and assemble a GRAINS_DEM_REPOSE_TABLE.
 */
export async function calibrateDemReposeTable(
  transport: HeadlessCaptureTransport,
  spec: {
    baseConfig: Record<string, unknown>;
    targetAnglesDeg: readonly number[];
    fps: number;
    warmupSteps: number;
    sampleSteps: number[];
    dimensions?: readonly ParameterDimension[];
    boOptions?: Omit<BayesOptOptions, 'dimensions'>;
    referenceProfilesByAngle?: Record<number, readonly number[]>;
  },
): Promise<DemTableCalibrationResult> {
  const dimensions = spec.dimensions ?? DEFAULT_DEM_REPOSE_DIMENSIONS;
  const runs: Array<{ targetAngleDeg: number; bo: BayesOptResult }> = [];
  const rawRows: DemReposeTableRow[] = [];

  for (let i = 0; i < spec.targetAnglesDeg.length; i++) {
    const angleDeg = spec.targetAnglesDeg[i];
    const evaluator = createDemHeadlessEvaluator(transport, {
      baseConfig: spec.baseConfig,
      dimensions,
      target: {
        targetAngleDeg: angleDeg,
        referenceProfile: spec.referenceProfilesByAngle?.[angleDeg],
      },
      fps: spec.fps,
      warmupSteps: spec.warmupSteps,
      sampleSteps: spec.sampleSteps,
      sceneName: `dem-repose-${angleDeg}`,
    });
    const bo = await runBayesianOptimization(evaluator, {
      dimensions,
      maxEvaluations: spec.boOptions?.maxEvaluations ?? 18,
      initialSamples: spec.boOptions?.initialSamples,
      doeMethod: spec.boOptions?.doeMethod,
      kernel: spec.boOptions?.kernel,
      acquisition: spec.boOptions?.acquisition,
      seed: (spec.boOptions?.seed ?? 20261209) + i * 101,
      targetLossTolerance: spec.boOptions?.targetLossTolerance,
    });
    runs.push({ targetAngleDeg: angleDeg, bo });
    rawRows.push({
      angleDeg,
      muS: bo.best.params.muS ?? 0,
      rollingFriction: bo.best.params.rollingFriction ?? 0,
    });
  }

  const built = buildDemReposeTable(rawRows, { enforceMonotoneRolling: true });
  return {
    runs,
    rows: built.rows,
    valid: built.ok,
    validationErrors: built.errors,
    tsSnippet: formatDemReposeTableTs(built.rows),
  };
}

export interface SphSigmaTableCalibrationResult {
  runs: Array<{ targetSigma: number; bo: BayesOptResult }>;
  entries: SphAkinciSigmaTableEntry[];
  valid: boolean;
  validationErrors: string[];
  maxRelativeResidual: number;
  tsSnippet: string;
}

/**
 * Run the BO calibration loop across a ladder of target static surface
 * tensions sigma (at a given restDensity) and assemble an SPH_AKINCI_SIGMA_TABLE.
 */
export async function calibrateSphAkinciSigmaTable(
  transport: HeadlessCaptureTransport,
  spec: {
    baseConfig: Record<string, unknown>;
    targetSigmas: readonly number[];
    kernelRadius: number;
    restDensity: number;
    eosStiffness?: number;
    useUnitKernel?: boolean;
    fps: number;
    warmupSteps: number;
    sampleSteps: number[];
    dimensions?: readonly ParameterDimension[];
    boOptions?: Omit<BayesOptOptions, 'dimensions'>;
  },
): Promise<SphSigmaTableCalibrationResult> {
  const dimensions = spec.dimensions ?? DEFAULT_SPH_AKINCI_DIMENSIONS;
  const runs: Array<{ targetSigma: number; bo: BayesOptResult }> = [];
  const fittedNodes: Array<{ strength: number; tableT: number }> = [];

  for (let i = 0; i < spec.targetSigmas.length; i++) {
    const targetSigma = spec.targetSigmas[i];
    const evaluator = createSphHeadlessEvaluator(transport, {
      baseConfig: spec.baseConfig,
      dimensions,
      target: { targetSigma },
      kernelRadius: spec.kernelRadius,
      restDensity: spec.restDensity,
      eosStiffness: spec.eosStiffness,
      useUnitKernel: spec.useUnitKernel,
      fps: spec.fps,
      warmupSteps: spec.warmupSteps,
      sampleSteps: spec.sampleSteps,
      sceneName: `sph-sigma-${i}`,
    });
    const bo = await runBayesianOptimization(evaluator, {
      dimensions,
      maxEvaluations: spec.boOptions?.maxEvaluations ?? 14,
      initialSamples: spec.boOptions?.initialSamples,
      doeMethod: spec.boOptions?.doeMethod,
      kernel: spec.boOptions?.kernel,
      acquisition: spec.boOptions?.acquisition,
      seed: (spec.boOptions?.seed ?? 20261209) + i * 131,
      targetLossTolerance: spec.boOptions?.targetLossTolerance,
    });
    runs.push({ targetSigma, bo });
    const measuredT =
      typeof bo.best.observables.tableTFit === 'number' && bo.best.observables.tableTFit > 0
        ? bo.best.observables.tableTFit
        : targetSigma * spec.restDensity;
    fittedNodes.push({
      strength: bo.best.params.strength,
      tableT: measuredT,
    });
  }

  const built = buildSphAkinciSigmaTable(fittedNodes);
  return {
    runs,
    entries: built.entries,
    valid: built.ok,
    validationErrors: built.errors,
    maxRelativeResidual: built.maxRelativeResidual,
    tsSnippet: formatSphAkinciSigmaTableTs(built.entries),
  };
}
