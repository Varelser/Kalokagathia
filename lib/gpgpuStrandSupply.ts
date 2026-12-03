/**
 * gpgpuStrandSupply.ts — E03-S1b: config → strand twin resolution.
 *
 * Maps the authored gpgpuStrand* keys (plus the existing global
 * wind keys) onto the E03-S1a twin's parameter and input shapes
 * (lib/gpgpuStrandXpbd.ts). The wind mapping follows the product's
 * own CPU-twin convention (lib/gpgpuFieldInstances.ts): the gust
 * term is the shader's noise expression, so the CPU form is the
 * gust-free (dir × strength) vector, here scaled by the twin's
 * registered gain — strength 1.0 ↔ acceleration 120, the scale the
 * S1a scenario lines (W1/W2) were registered against. The wind
 * volume, when enabled, is carried as WindVolumeParams so the twin
 * weights particles with the product's windVolumeWeight.
 */

import type { ParticleConfig } from '../types';
import type { StrandBundleParams, StrandWindInput } from './gpgpuStrandXpbd';
import { STRAND_BUNDLE_DEFAULTS } from './gpgpuStrandXpbd';

/** Twin acceleration per unit of authored wind strength. */
export const STRAND_WIND_GAIN = 120;
/** The twin's registered scenario gravity (scene units / s^2). */
export const STRAND_GRAVITY_Y = -240;

/** Authored keys → twin bundle parameters. */
export function resolveStrandBundleParams(
  config: ParticleConfig,
): StrandBundleParams {
  const segments = Math.max(2, Math.floor(config.gpgpuStrandSegments));
  const length = Math.max(1, config.gpgpuStrandLength);
  return {
    ...STRAND_BUNDLE_DEFAULTS,
    strandCount: Math.max(1, Math.floor(config.gpgpuStrandCount)),
    particlesPerStrand: segments + 1,
    segmentLength: length / segments,
    rootSpacing: Math.max(0.5, config.gpgpuStrandRootSpacing),
    rootY: 0,
    stretchStiffness: config.gpgpuStrandStretch,
    bendStiffness: config.gpgpuStrandBend,
    damping: config.gpgpuStrandDamping,
  };
}

/** Authored wind keys → twin wind input (gust-free CPU form). */
export function resolveStrandWindInput(config: ParticleConfig): StrandWindInput {
  const wind: [number, number, number] = config.gpgpuWindEnabled
    ? [
        config.gpgpuWindX * config.gpgpuWindStrength * STRAND_WIND_GAIN,
        config.gpgpuWindY * config.gpgpuWindStrength * STRAND_WIND_GAIN,
        config.gpgpuWindZ * config.gpgpuWindStrength * STRAND_WIND_GAIN,
      ]
    : [0, 0, 0];
  const volume = config.gpgpuWindVolumeEnabled
    ? {
        centerX: config.gpgpuWindVolumeX,
        centerY: config.gpgpuWindVolumeY,
        centerZ: config.gpgpuWindVolumeZ,
        radius: config.gpgpuWindVolumeRadius,
        strength: config.gpgpuWindVolumeStrength,
      }
    : null;
  return { wind, volume, gravityY: STRAND_GRAVITY_Y };
}
