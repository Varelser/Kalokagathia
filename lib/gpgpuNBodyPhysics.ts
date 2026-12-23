import type { ParticleConfig } from '../types';

/**
 * GS-19 (product-path introduction): the N-Body physics
 * mode's resolution — the all-pairs force evaluation with
 * velocity Verlet integration (design candidate B) that
 * stands behind the gpgpuNBodyPhysicsMode key.
 *
 * The mode is a variant, not a replacement: it resolves on
 * only while the N-Body force itself is enabled AND the
 * pool fits the fixed internal cap below. Above the cap the
 * variant does not stand and the configuration is refused
 * VISIBLY (nbodyPhysicsOverCap drives the panel warning) —
 * never silently folded back to the sampled form.
 *
 * The cap is a mechanism constant, not a settings key: the
 * all-pairs loop's cost grows with the square of the pool,
 * and the acceleration pass's loop bound is compiled in at
 * this value (components/gpgpuShaderSimulationNBodyPhysics).
 */
export const NBODY_PHYSICS_MAX_PARTICLES = 16384;

/** The physics variant stands: N-Body on, physics key on,
 *  pool within the cap. */
export function nbodyPhysicsActive(
  config: Pick<ParticleConfig, 'gpgpuNBodyEnabled' | 'gpgpuNBodyPhysicsMode'>,
  texSize: number,
): boolean {
  return !!config.gpgpuNBodyEnabled
    && !!config.gpgpuNBodyPhysicsMode
    && texSize * texSize <= NBODY_PHYSICS_MAX_PARTICLES;
}

/** The visible-refusal predicate: the user asked for the
 *  physics mode (both keys on) but the pool exceeds the
 *  cap, so the mode cannot stand. The panel surfaces this;
 *  the shaders keep the legacy sampled form. */
export function nbodyPhysicsOverCap(
  config: Pick<ParticleConfig, 'gpgpuNBodyEnabled' | 'gpgpuNBodyPhysicsMode'>,
  texSize: number,
): boolean {
  return !!config.gpgpuNBodyEnabled
    && !!config.gpgpuNBodyPhysicsMode
    && texSize * texSize > NBODY_PHYSICS_MAX_PARTICLES;
}

/** U6-1 (tree half): the tree variant of the physics
 *  mode stands — the physics mode itself stands (same
 *  cap, so the over-cap behaviour is exactly the
 *  physics mode's own) AND the tree opt-in key is on.
 *  While it stands, the acceleration pass evaluates
 *  the Barnes–Hut tree walk (lib/gpgpuNBodyTree.ts)
 *  instead of the all-pairs sum; the integration and
 *  the all-pairs path are untouched. */
export function nbodyTreeActive(
  config: Pick<ParticleConfig, 'gpgpuNBodyEnabled' | 'gpgpuNBodyPhysicsMode' | 'gpgpuNBodyTreeMode'>,
  texSize: number,
): boolean {
  return nbodyPhysicsActive(config, texSize) && !!config.gpgpuNBodyTreeMode;
}
