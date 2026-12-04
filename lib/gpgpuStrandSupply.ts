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
import type { StrandTwistInput, StrandTwistParams } from './gpgpuStrandTwist';
import { STRAND_TWIST_DEFAULTS } from './gpgpuStrandTwist';
import { normalizeLightDir } from './gpgpuLight';
import type { HairScatterParams } from './gpgpuHairScatter';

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

/** Authored keys -> twist twin parameters (E03-S2b). The shape
 *  follows the bundle's; GJ comes from the twist rigidity key;
 *  the rotational inertia stays the twin's internal value. */
export function resolveStrandTwistParams(
  config: ParticleConfig,
): StrandTwistParams {
  const bundle = resolveStrandBundleParams(config);
  return {
    ...STRAND_TWIST_DEFAULTS,
    strandCount: bundle.strandCount,
    particlesPerStrand: bundle.particlesPerStrand,
    segmentLength: bundle.segmentLength,
    torsionalRigidity: config.gpgpuStrandTwistRigidity,
  };
}

/** Authored keys -> twist twin input. The damping is the shared
 *  bundle damping key (no separate twist damping key). */
export function resolveStrandTwistInput(config: ParticleConfig): StrandTwistInput {
  return {
    tipTorque: config.gpgpuStrandTwistTorque,
    damping: config.gpgpuStrandDamping,
  };
}

/** Everything the strand drawing needs for Marschner hair
 *  scattering (E03-S2c): the BCSDF parameters from the scatter
 *  keys (angles authored in degrees, converted here; the
 *  absorption key is gray and expands to RGB), the scene light
 *  direction from the existing light keys, and the light
 *  intensity (the light key's value while the scene light is
 *  enabled, else 1). Returns null while the scatter key is
 *  off — the component then keeps the baked gradient colors
 *  untouched. */
export interface StrandScatterSetup {
  params: HairScatterParams;
  lightDir: [number, number, number];
  intensity: number;
}

export function resolveStrandScatterParams(
  config: ParticleConfig,
): StrandScatterSetup | null {
  if (!config.gpgpuStrandScatterEnabled) return null;
  const deg = Math.PI / 180;
  const a = config.gpgpuStrandScatterAbsorption;
  return {
    params: {
      betaR: config.gpgpuStrandScatterRoughness * deg,
      alphaR: config.gpgpuStrandScatterShift * deg,
      sigmaA: [a, a, a],
      eta: config.gpgpuStrandScatterIndex,
    },
    lightDir: normalizeLightDir(
      config.gpgpuLightDirX, config.gpgpuLightDirY, config.gpgpuLightDirZ,
    ),
    intensity: config.gpgpuLightEnabled ? config.gpgpuLightIntensity : 1,
  };
}
