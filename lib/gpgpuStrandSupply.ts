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

/** Sanity caps for the resolver (E03S1B-3): far above any
 *  authored value (defaults are 64 strands / 8 segments), they
 *  exist so a corrupt or hand-edited config cannot allocate an
 *  unbounded CPU bundle. */
export const STRAND_COUNT_MAX = 2048;
export const STRAND_SEGMENTS_MAX = 128;

const finOr = (v: number, fallback: number): number =>
  (Number.isFinite(v) ? v : fallback);
const clampTo = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

/** Authored keys → twin bundle parameters. */
export function resolveStrandBundleParams(
  config: ParticleConfig,
): StrandBundleParams {
  const d = STRAND_BUNDLE_DEFAULTS;
  // Finiteness + bounds (E03S1B-3): previously only lower bounds
  // were applied and stiffness / damping passed through raw, so
  // a NaN or 1e9 in a shared config flowed straight into the
  // twin. Every field now falls back to the default when
  // non-finite and clamps to its documented range; the resolved
  // defaults are unchanged.
  const segments = clampTo(
    Math.floor(finOr(config.gpgpuStrandSegments, d.particlesPerStrand - 1)),
    2, STRAND_SEGMENTS_MAX,
  );
  const length = clampTo(
    finOr(config.gpgpuStrandLength, d.segmentLength * (d.particlesPerStrand - 1)),
    1, 10000,
  );
  return {
    ...d,
    strandCount: clampTo(Math.floor(finOr(config.gpgpuStrandCount, d.strandCount)), 1, STRAND_COUNT_MAX),
    particlesPerStrand: segments + 1,
    segmentLength: length / segments,
    rootSpacing: clampTo(finOr(config.gpgpuStrandRootSpacing, d.rootSpacing), 0.5, 1000),
    rootY: 0,
    stretchStiffness: clampTo(finOr(config.gpgpuStrandStretch, d.stretchStiffness), 0, 1),
    bendStiffness: clampTo(finOr(config.gpgpuStrandBend, d.bendStiffness), 0, 1),
    damping: clampTo(finOr(config.gpgpuStrandDamping, d.damping), 0, 1),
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
