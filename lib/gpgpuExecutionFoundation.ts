import type { ParticleConfig } from '../types';
import { getWebgpuComputeCapabilityReport } from './webgpuComputeFoundation';
import { liquidSolverActive } from './gpgpuLiquid';
import { oceanActive } from './gpgpuOcean';

export type GpgpuExecutionBackend = 'disabled' | 'webgl-gpgpu' | 'webgpu-compute';
export type GpgpuExecutionPath = 'points' | 'lines' | 'surface' | 'volume' | 'mixed';

export interface GpgpuExecutionFoundation {
  enabled: boolean;
  backend: GpgpuExecutionBackend;
  requestedBackend: GpgpuExecutionBackend;
  path: GpgpuExecutionPath;
  features: string[];
  supportedFeatures: string[];
  unsupportedFeatures: string[];
  reason: string;
}

export interface GpgpuExecutionResolveOptions {
  webgpuAvailable?: boolean;
}

function getRequestedBackend(config: ParticleConfig): GpgpuExecutionBackend {
  if (!config.gpgpuEnabled) return 'disabled';
  if (config.gpgpuExecutionPreference === 'webgl') return 'webgl-gpgpu';
  if (config.gpgpuExecutionPreference === 'webgpu') return 'webgpu-compute';
  return config.gpgpuWebGPUEnabled ? 'webgpu-compute' : 'webgl-gpgpu';
}

export function resolveGpgpuExecutionFoundation(
  config: ParticleConfig,
  options: GpgpuExecutionResolveOptions = {},
): GpgpuExecutionFoundation {
  if (!config.gpgpuEnabled) {
    return {
      enabled: false,
      backend: 'disabled',
      requestedBackend: 'disabled',
      path: 'points',
      features: [],
      supportedFeatures: [],
      unsupportedFeatures: [],
      reason: 'gpgpu disabled',
    };
  }

  const features: string[] = ['particles'];
  let path: GpgpuExecutionPath = 'points';

  if (config.gpgpuSmoothTubeEnabled || config.gpgpuRibbonEnabled || config.gpgpuTrailEnabled || config.gpgpuTubeEnabled) {
    path = 'lines';
  }
  if (config.gpgpuMetaballEnabled) {
    path = path === 'lines' ? 'mixed' : 'surface';
    features.push('metaball');
  }
  if (config.gpgpuVolumetricEnabled) {
    path = path === 'points' ? 'volume' : 'mixed';
    features.push('volumetric');
  }
  if (config.gpgpuSmoothTubeEnabled) features.push('smooth-tube');
  if (config.gpgpuRibbonEnabled) features.push('ribbon');
  if (config.gpgpuTubeEnabled) features.push('tube');
  if (config.gpgpuTrailEnabled) features.push('trail');
  if (config.gpgpuFluidEnabled) features.push('fluid-field');
  if (config.gpgpuSphEnabled) features.push('sph');
  // Liquid solver (Limit plan stage 6, L0): requested while
  // the DFSPH solver stands; the capability report below
  // declares it WGSL-unsupported, so WebGPU requests fall
  // back to WebGL (see webgpuComputeFoundation.ts).
  if (liquidSolverActive(config)) features.push('liquid-solver');
  // Ocean (U4-6 unit 1): requested while the ocean
  // stands; the capability report declares it
  // WGSL-unsupported, so WebGPU requests fall back to
  // WebGL (see webgpuComputeFoundation.ts).
  if (oceanActive(config)) features.push('ocean');
  if (config.gpgpuBoidsEnabled) features.push('boids');
  if (config.gpgpuAttractorEnabled) features.push('attractor');
  if (config.gpgpuVortexEnabled) features.push('vortex');
  if (config.gpgpuCurlEnabled) features.push('curl');

  const requestedBackend = getRequestedBackend(config);
  const capability = getWebgpuComputeCapabilityReport(config);
  let backend = requestedBackend;
  let reason = requestedBackend === 'webgpu-compute' ? 'gpgpu webgpu requested' : 'gpgpu fragment simulation';

  if (requestedBackend === 'webgpu-compute' && options.webgpuAvailable === false) {
    backend = 'webgl-gpgpu';
    reason = 'webgpu requested, fell back to webgl (unavailable)';
  } else if (requestedBackend === 'webgpu-compute' && !capability.canRunRequestedConfig) {
    backend = 'webgl-gpgpu';
    reason = `webgpu requested, fell back to webgl (unsupported: ${capability.unsupportedFeatures.join(', ')})`;
  } else if (requestedBackend === 'webgpu-compute') {
    reason = 'gpgpu webgpu compute';
  }

  return {
    enabled: true,
    backend,
    requestedBackend,
    path,
    features,
    supportedFeatures: capability.supportedFeatures,
    unsupportedFeatures: capability.unsupportedFeatures,
    reason,
  };
}

// ---------------------------------------------------------------------------
// WEBGPU-LAZY-INIT: two-stage WebGPU availability.
//
// Stage 1 — selection intent + environment: whether the config
// asks for the WebGPU backend (the requestedBackend above) and
// whether the environment exposes the WebGPU API at all. This
// stage is a pure function of the config and the environment;
// it never touches a device.
// Stage 2 — initialization-complete state: whether a
// WebGPUComputeState actually stands. That is what the
// `webgpuAvailable` option above (and the frame routing's
// useWebGPU gate) keeps consuming, unchanged.
//
// The split exists because the initialization trigger must be
// decided from stage 1 alone. Deriving it from stage 2 (the
// pre-lazy-init shape, where "available" meant "state stands")
// deadlocks: not initialized -> unavailable -> WebGL selected
// -> never initialized. Routing keeps stage 2 so a requested-
// but-failed init still resolves to the WebGL fallback with
// the same reason text as before; only the decision to START
// an initialization moved to stage 1.

export interface WebgpuInitDecisionInput {
  requestedBackend: GpgpuExecutionBackend;
  /** Stage 1: the environment exposes the WebGPU API. */
  environmentSupported: boolean;
  /** Stage 2: a compute state already stands. */
  initialized: boolean;
}

export interface WebgpuInitDecision {
  /** Start initWebGPUCompute now. */
  shouldInitialize: boolean;
  /** Frames may run on the WebGPU path right now. */
  webgpuReady: boolean;
}

export function resolveWebgpuInitDecision(input: WebgpuInitDecisionInput): WebgpuInitDecision {
  const requested = input.requestedBackend === 'webgpu-compute';
  return {
    shouldInitialize: requested && input.environmentSupported && !input.initialized,
    webgpuReady: requested && input.initialized,
  };
}

/** Stage 1 environment probe: API presence only. Reading
 * `navigator.gpu` creates no adapter and no device, so this
 * stays free of the initialization cost the lazy gate avoids. */
export function detectWebgpuEnvironmentSupported(): boolean {
  return typeof navigator !== 'undefined'
    && !!(navigator as { gpu?: unknown }).gpu;
}

export interface WebgpuInitGate {
  requestedBackend: GpgpuExecutionBackend;
  shouldInitialize: boolean;
}

/** The seed/intent gate: stage 1 only (nothing stands yet at
 * the moment the gate is asked, so stage 2 enters as false). */
export function resolveWebgpuInitGate(
  config: ParticleConfig,
  environmentSupported: boolean,
): WebgpuInitGate {
  const requestedBackend = getRequestedBackend(config);
  return {
    requestedBackend,
    shouldInitialize: resolveWebgpuInitDecision({
      requestedBackend,
      environmentSupported,
      initialized: false,
    }).shouldInitialize,
  };
}
