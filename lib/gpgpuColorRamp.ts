/**
 * Colour ramp expansion (gradient LUT + age colour beyond
 * the points draw): the reachability resolution the splat
 * and Pyro volume paths consume.
 *
 * The points draw has every supply the gradient drivers
 * need (age, speed, seed, position, the noise field). The
 * other paths do not, and this module states — in code, not
 * prose — exactly what reaches them, so no path silently
 * substitutes a driver it cannot feed (the product's
 * no-faking discipline; the placement sheet for this unit
 * fixes the same rule):
 *
 *   - Splats (vertex colour): position-based drivers
 *     (spatial / height / image) always reach. The life
 *     driver and the age colour reach only the POOL form,
 *     whose centre texture is the simulation position
 *     texture (its w is the age numerator). The columns
 *     form's centre texture carries w = 1 constant — no age
 *     supply — so age-dependent features do not engage
 *     there. Velocity / prism / blackbody / noise never
 *     engage on splats: the splat vertex has no speed,
 *     seed, or noise-field supply.
 *   - Pyro volume: the gradient reaches with the driver
 *     FIXED to temperature (the volume has no particles and
 *     no age; the sheet fixes this, independent of the
 *     points driver key). Age colour does not apply.
 *
 * Callers pass the colour-master-resolved config
 * (resolveColorMaster), so with the master off every
 * predicate here is false and both paths keep their legacy
 * rendering byte-identically.
 */
import type { ParticleConfig } from '../types';

/** The splat vertex needs the ramp machinery while the
 *  master-resolved config has the gradient or the age
 *  colour on (the per-frame enables below decide what
 *  actually engages per form and driver). */
export function splatColorRampVariantOn(config: ParticleConfig): boolean {
  return !!config.gpgpuGradEnabled || !!config.gpgpuAgeColorEnabled;
}

/** Whether the gradient engages on the splat path for the
 *  authored driver and input form. */
export function splatGradReachesSplats(config: ParticleConfig, columnsForm: boolean): boolean {
  if (!config.gpgpuGradEnabled) return false;
  switch (config.gpgpuGradDriver) {
    case 'spatial':
    case 'height':
    case 'image':
      return true;
    case 'life':
      return !columnsForm;
    default:
      // velocity / prism / blackbody / noise: no supply in
      // the splat vertex.
      return false;
  }
}

/** Whether the age colour engages on the splat path (pool
 *  form only — the columns centre texture has no age). */
export function splatAgeColorReachesSplats(config: ParticleConfig, columnsForm: boolean): boolean {
  return !!config.gpgpuAgeColorEnabled && !columnsForm;
}

/** Whether the gradient engages on the Pyro volume path
 *  (driver fixed to temperature, independent of the points
 *  driver key). */
export function pyroVolumeGradReaches(config: ParticleConfig): boolean {
  return !!config.gpgpuGradEnabled;
}
