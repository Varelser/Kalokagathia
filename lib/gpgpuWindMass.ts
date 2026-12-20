/**
 * Wind mass / size link (XP §3, unit xp3-wind-mass).
 *
 * The single resolution point for the per-particle mass /
 * size linkage of the wind: the global wind chunk and the
 * wind-volume chunk gain variant forms whose contribution
 * is multiplied, per particle, by the value of one named
 * attribute slot (gpgpuWindMassSlot).
 *
 * Why this shape (the unit's fixed design, following the
 * Grammar 2.0 judgment-1 discipline the relative drag
 * established):
 *
 *   - The main pool has no fixed per-particle mass / size
 *     channel (the position texture's w is age, the velocity
 *     texture's w is phase state — no free channel), and the
 *     named attributes (Phase AK, lib/gpgpuAttributes.ts)
 *     are the product's general per-particle supply: a data
 *     column, an expression, the radius source. The supply
 *     side — what "mass" or "size" value a particle carries
 *     — stays with the attribute grammar; the wind side is
 *     only the receiver.
 *   - The slot value multiplies the wind's whole
 *     contribution (field + gust), exactly the relative
 *     drag's form ("slot value multiplies the coefficient").
 *     An author who wants the physical 1/m response authors
 *     the reciprocal into the attribute (the expression
 *     source can); the receiver does not presume it.
 *   - Slot -1 (the default) = no modulation. The shader
 *     variants exist only while a slot is set (the Phase 19
 *     splicing discipline), so the stock shader strings stay
 *     byte-identical, and while the attribute fetch itself
 *     is off the factor stays exactly 1.0 in the variant too.
 *
 * The WebGPU side is not wired here: the foundation's
 * feature list carries 'wind' / 'wind-volume' as before and
 * the WGSL velocity twin has no mass form yet (recorded as
 * this unit's leftover, with the material's §6-6 split).
 */
import type { ParticleConfig } from '../types';
import { normalizeAttrSlot } from './gpgpuAttributes';

export interface ResolvedWindMass {
  /** Attribute slot multiplying the wind's effect per
   *  particle, or -1 for no modulation. */
  slot: number;
}

export function resolveWindMass(
  config: Pick<ParticleConfig, 'gpgpuWindMassSlot'>,
): ResolvedWindMass {
  return { slot: normalizeAttrSlot(config.gpgpuWindMassSlot) };
}

/** The wind-mass shader variant stands only while a slot
 *  is set. */
export function windMassActive(
  config: Pick<ParticleConfig, 'gpgpuWindMassSlot'>,
): boolean {
  return normalizeAttrSlot(config.gpgpuWindMassSlot) >= 0;
}

/**
 * CPU twin of the variant wind chunks' factor law:
 *
 *   factor = 1
 *   if (attr fetch on && slot >= 0)
 *     factor = max(kaloAttrChannel(attrData, slot), 0)
 *
 * `attrData` is the particle's attribute texel (slots
 * 0/1/2/3 = r/g/b/a, the kaloAttrChannel pick), or null
 * while the attribute fetch is off — the fetch-off case is
 * exactly 1, so a variant shader over a config without an
 * attribute bake still reduces to the legacy wind.
 */
export function windMassFactor(
  attrData: readonly [number, number, number, number] | null,
  slot: number,
): number {
  if (!attrData || slot < 0) return 1;
  const v = slot === 0 ? attrData[0] : slot === 1 ? attrData[1] : slot === 2 ? attrData[2] : attrData[3];
  return Math.max(v, 0);
}
