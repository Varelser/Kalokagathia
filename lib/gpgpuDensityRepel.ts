import type { ParticleConfig } from '../types';
import { DENSITY_SAMPLES } from './gpgpuDensity';

/**
 * Density repulsion operator (XP §2-08) — the standalone
 * modifier that reads each particle's local density and
 * pushes it away from the denser side, independent of
 * the fluid solvers' pressure solve and of the Boids
 * separation term.
 *
 * The density estimate is the existing density supply's
 * definition (lib/gpgpuDensity.ts: the fixed strided
 * sample set and the SPH kernel, normalised by the SPH
 * rest density) — the same quantity the `den` condition
 * variable reads, defined whether or not SPH itself is
 * enabled. The repulsion direction is derived from the
 * same sample set (the kernel-weighted sum of the
 * away-from-sample unit vectors), and the CPU twin of
 * the whole vector lives in lib/gpgpuDensity.ts
 * (densityRepelVector) next to the density twin.
 *
 * Placement: a variant-gated chunk ('density-repel') at
 * the end of the force order, spliced into the velocity
 * shader only while the enable key stands — so a config
 * with the operator off assembles byte-identically to
 * the pre-operator shader, and the WGSL velocity pass
 * carries the twin block behind its own enable uniform.
 */

export function densityRepelActive(config: ParticleConfig): boolean {
  return !!config.gpgpuDensityRepelEnabled;
}

export interface DensityRepelPlan {
  /** The authored strength (0 = no effect). */
  strength: number;
  /** The acting radius — the density definition's radius. */
  radius: number;
  /** The normalisation scale: the SPH rest density key,
   * exactly the scale `den` is normalised by. */
  restDensity: number;
  /** Sample stride over the position texture (count / S). */
  stride: number;
  /** Sample count S = min(DENSITY_SAMPLES, count). */
  samples: number;
  /** DENSITY_SAMPLES / S, the density definition's scale. */
  sampleScale: number;
}

/** Resolve the operator's runtime plan for a pool of
 *  texSize x texSize particles. Pure: the same resolution
 *  feeds the WebGL uniform supply and the WGSL uniform
 *  packing, so both routes apply the identical estimate. */
export function resolveDensityRepelPlan(
  config: ParticleConfig,
  texSize: number,
): DensityRepelPlan {
  const count = Math.max(1, texSize * texSize);
  const samples = Math.min(DENSITY_SAMPLES, count);
  return {
    strength: Math.max(config.gpgpuDensityRepelStrength ?? 1, 0),
    radius: Math.max(config.gpgpuDensityRepelRadius ?? 40, 0.001),
    restDensity: Math.max(config.gpgpuSphRestDensity ?? 2, 0.0001),
    stride: count / samples,
    samples,
    sampleScale: DENSITY_SAMPLES / samples,
  };
}
