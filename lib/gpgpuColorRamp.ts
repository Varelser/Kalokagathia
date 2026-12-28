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
 *     there. U7-5 stage 1 (#486) closed the remaining
 *     supply gaps (determination C-5, holes A-1..A-4):
 *     velocity and blackbody now reach the POOL form (the
 *     vertex samples the simulation velocity texture,
 *     which corresponds to the pool's particles only —
 *     the columns instances have no velocity or age
 *     counterpart, so neither engages there), and prism
 *     and noise now reach BOTH forms (the seed is the
 *     deterministic texel hash and the noise field is
 *     procedural in the centre position, so both supplies
 *     exist for either form).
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
import { colorMasterEnabled } from './appStateConfigNormalization';

/** The splat vertex needs the ramp machinery while the
 *  master-resolved config has the gradient or the age
 *  colour on (the per-frame enables below decide what
 *  actually engages per form and driver). */
export function splatColorRampVariantOn(config: ParticleConfig): boolean {
  return !!config.gpgpuGradEnabled || !!config.gpgpuAgeColorEnabled;
}

/** Whether the gradient engages on the splat path for the
 *  authored driver and input form. The velocity and
 *  blackbody drivers need the simulation velocity texture
 *  (and blackbody also needs the age), which correspond to
 *  the pool form's particles only; prism (texel-hash seed)
 *  and noise (procedural field at the centre position)
 *  carry their supply in both forms. */
export function splatGradReachesSplats(config: ParticleConfig, columnsForm: boolean): boolean {
  if (!config.gpgpuGradEnabled) return false;
  switch (config.gpgpuGradDriver) {
    case 'spatial':
    case 'height':
    case 'image':
    case 'prism':
    case 'noise':
      return true;
    case 'life':
    case 'velocity':
    case 'blackbody':
      return !columnsForm;
    default:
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

/** Whether the sprite image's own colour reaches the
 *  points draw (U7-5 stage 1, determination C-7): while
 *  the colour master is on, the sprite texture's colour
 *  version stands and the point fragment takes the
 *  image's colour; with the master off the legacy
 *  luminance bake is the whole story (the C-4 identity).
 *  Callers pass the master-resolved config; the master
 *  key itself survives resolution, so this reads the same
 *  either way. */
export function spriteImageColorReaches(
  config: Pick<ParticleConfig, 'gpgpuColorMasterEnabled'>,
): boolean {
  return colorMasterEnabled(config);
}
