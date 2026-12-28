// Aux spawn inheritance (Grammar 2.0 stage 1, slice 1D-1).
//
// Design: kalokagathia-pro/STAGE1_1D_SPAWN_DESIGN.md §3 / §5.
// At spawn time the Aux velocity pass's decision is mirrored
// into a per-level inheritance texture (128x128 RGBA float, one
// per chain level, NOT ping-ponged — it is written only on the
// spawn frame by a sparse-write pass and read everywhere else):
//
//   .r/.g/.b = the parent's attribute slots 0/1/2, raw values at
//              spawn time (main pool parent: the attribute
//              texture; Aux parent: the parent's own inheritance
//              texture, copied verbatim — multi-level propagation
//              without decay)
//   .a       = the parent's species, normalised to [0, 1]
//              (main pool parent: the plSpecies derivation; Aux
//              parent: the parent's .a, carried down)
//
// This module is the pure, unit-tested source of truth for when
// the inheritance machinery is active and for the value
// semantics; the GLSL lives in components/gpgpuShaderAux.ts
// (buildAuxInheritFrag / the inherit variants of the velocity
// and draw builders) and mirrors the twins below.
//
// GS-03 gap closure, unit 1 adds two families here: the slot
// inheritance rates (gap 2 — a consumer-side mix over the
// inherited texel, twins below) and the lineage record
// (gap 1, stage A — the parentId / birth-snapshot texture,
// twins at the bottom of this file; GLSL in buildAuxLineageFrag).

import type { ParticleConfig } from '../types';
import { attrSpeciesValue } from './gpgpuAttributes';
import { auxLevelMode } from './auxChain';
import { attrDefinitionSlotSpans, type AttrDefinition } from './gpgpuAttrDefs';

export type AuxInheritConfig = Pick<
  ParticleConfig,
  'gpgpuAuxInheritSlots' | 'gpgpuAuxInheritVelScale' | 'gpgpuAuxInheritColor'
>;

export type AuxInheritSlotMixConfig = Pick<
  ParticleConfig,
  | 'gpgpuAuxInheritSlots'
  | 'gpgpuAuxInheritColor'
  | 'gpgpuAuxInheritSlot0Mix'
  | 'gpgpuAuxInheritSlot1Mix'
  | 'gpgpuAuxInheritSlot2Mix'
>;

/**
 * GS-03 gap 2 (slot inheritance rates): the draw's inherited-
 * slot read carries the per-slot mix variant while the colour
 * mix read exists (auxInheritColorActive — the only consumer
 * read of the inheritance texture) AND at least one slot rate
 * differs from 1: at exactly 1 the mix expression reduces to
 * the parent's value verbatim, so the stock inherit strings
 * stay assembled (the same splice discipline as the velocity
 * scale above).
 *
 * Priority (normalisation note): the rates are subordinate
 * to gpgpuAuxInheritSlots. While slots are 0 the inheritance
 * texture does not exist, auxInheritColorActive is false and
 * the rates have no effect at all — they are read only
 * through this predicate, never on their own.
 */
export function auxInheritSlotMixActive(config: AuxInheritSlotMixConfig): boolean {
  return auxInheritColorActive(config)
    && (config.gpgpuAuxInheritSlot0Mix !== 1
      || config.gpgpuAuxInheritSlot1Mix !== 1
      || config.gpgpuAuxInheritSlot2Mix !== 1);
}

/**
 * Twin of one slot's consumer-side mix (design §2.1 of the
 * GS-03 gaps sheet): child slot value =
 * mix × parent value + (1 − mix) × base value, where the
 * base value is what the child carries with no inheritance.
 * The product's consumer read has no per-child attribute
 * default source (an Aux particle's slots exist only inside
 * the inheritance texture, and the no-inheritance read is
 * the zero record), so the base value in the product is 0;
 * it stays a parameter here so the semantics are stated in
 * full. At mix 1 the parent's value is returned verbatim.
 */
export function auxInheritSlotMixValue(
  parentValue: number,
  mixRate: number,
  baseValue = 0,
): number {
  return mixRate * parentValue + (1 - mixRate) * baseValue;
}

/** Twin of the draw vertex's per-slot mix of an inherited texel. */
export function auxInheritSlotMix(
  inherit: AuxInheritTexel,
  config: Pick<ParticleConfig, 'gpgpuAuxInheritSlot0Mix' | 'gpgpuAuxInheritSlot1Mix' | 'gpgpuAuxInheritSlot2Mix'>,
): [number, number, number] {
  return [
    auxInheritSlotMixValue(inherit[0], config.gpgpuAuxInheritSlot0Mix),
    auxInheritSlotMixValue(inherit[1], config.gpgpuAuxInheritSlot1Mix),
    auxInheritSlotMixValue(inherit[2], config.gpgpuAuxInheritSlot2Mix),
  ];
}

// ── Lineage (GS-03 gap 1, stage A) ─────────────────────────
//
// A per-level lineage texture (128x128 RGBA float, one per
// chain level, NOT ping-ponged — written only on the spawn
// frame by a sparse-write pass mirroring the inheritance
// write) records, per aux slot, where the child came from:
//
//   .r = the parent's index in its own pool (parentId: the
//        main-pool index at level 1, the parent level's aux
//        index in the chain)
//   .g = the parent's REP .g value at birth (state id /
//        group proxy snapshot; chain levels carry the
//        parent's own birth snapshot down)
//   .b = the cohort key — the same birth group proxy value,
//        kept as its own read channel for cohort identity
//   .a = the generation (1 for a main-pool parent, the
//        parent's generation + 1 down the chain)
//
// The lineage texture is record-only: no consumer in unit 1
// reads it back into the simulation, so enabling it never
// changes particle motion. Stage B (an Aux-side REP seeded
// from the .g snapshot) is a separate unit and NOT part of
// this stage.
//
// The consumers arrived with the A5 unit (leakage inventory
// A5): the diag readback aggregation
// (lib/auxLineageStats.ts, via the diag hook's
// captureLineageStats) and the Aux draw's cohort colour
// variant (auxLineageColorActive below). Neither feeds back
// into the simulation — the readback is diag-only and the
// draw variant only colours — so enabling lineage still
// never changes particle motion.

export type AuxLineageConfig = Pick<ParticleConfig, 'gpgpuAuxLineageEnabled'>;

/** The lineage texture exists (and the write pass runs)
 *  while the lineage key is on. Default 0 = off. */
export function auxLineageEnabled(
  config: Pick<ParticleConfig, 'gpgpuAuxLineageEnabled'>,
): boolean {
  return config.gpgpuAuxLineageEnabled !== 0;
}

export type AuxLineageColorConfig = Pick<
  ParticleConfig,
  'gpgpuAuxLineageEnabled' | 'gpgpuAuxLineageColor'
>;

/**
 * The Aux draw shaders carry the lineage variant while the
 * lineage texture stands AND the cohort colour mix is above
 * 0: at 0 the draw is the level colour (plus any inheritance
 * mix) alone, stock strings — the auxInheritColorActive
 * shape (GS-03 consumer side, A5). The mix rate is its own
 * key, not gpgpuAuxInheritColor: that key's rates are read
 * only through auxInheritColorActive and must not gain a
 * second meaning.
 */
export function auxLineageColorActive(
  config: AuxLineageColorConfig,
): boolean {
  return auxLineageEnabled(config) && config.gpgpuAuxLineageColor > 0;
}

/** One lineage texel: parentId + birth REP .g + cohort key + generation. */
export type AuxLineageTexel = [number, number, number, number];

/**
 * Twin of the level-1 lineage write: the parent is a main
 * particle, so the record is its pool index, its REP .g
 * value at birth (0 while no REP stands — the no-membership
 * value of liveGroupStateValue) as both the snapshot and
 * the cohort key, and generation 1.
 */
export function auxLineageFromMain(
  parentIndex: number,
  parentRepG: number,
): AuxLineageTexel {
  return [parentIndex, parentRepG, parentRepG, 1];
}

/**
 * Twin of the chain lineage write: the parent is an aux
 * particle of the level above. The birth snapshot and the
 * cohort key propagate from the parent's own lineage texel
 * (the cohort a grandchild belongs to is the one its parent
 * was born into), the parent id is the parent's index in
 * its own pool, and the generation advances by one.
 */
export function auxLineageFromParent(
  parentIndex: number,
  parent: AuxLineageTexel,
): AuxLineageTexel {
  return [parentIndex, parent[1], parent[2], parent[3] + 1];
}

/** The inheritance texture exists (and the write pass runs)
 *  while the slots key is on. Default 1 = on. */
export function auxInheritSlotsEnabled(
  config: Pick<ParticleConfig, 'gpgpuAuxInheritSlots'>,
): boolean {
  return config.gpgpuAuxInheritSlots !== 0;
}

/**
 * The velocity shaders carry the inherit-scale variant while
 * inheritance is on AND the scale differs from 1: at exactly 1
 * the legacy coefficients evaluate identically, so the stock
 * strings stay assembled (the Phase 19/20 splice discipline).
 */
export function auxInheritVelScaleActive(config: AuxInheritConfig): boolean {
  return auxInheritSlotsEnabled(config) && config.gpgpuAuxInheritVelScale !== 1;
}

/**
 * The draw shaders carry the inheritance variant while
 * inheritance is on AND the colour mix is above 0: at 0 the
 * draw is the legacy level colour alone, stock strings.
 */
export function auxInheritColorActive(
  config: Pick<ParticleConfig, 'gpgpuAuxInheritSlots' | 'gpgpuAuxInheritColor'>,
): boolean {
  return auxInheritSlotsEnabled(config) && config.gpgpuAuxInheritColor > 0;
}

export type AuxInheritAttrBakeConfig = Pick<
  ParticleConfig,
  'gpgpuAuxInheritSlots' | 'gpgpuAuxInheritColor'
> & Partial<Pick<ParticleConfig, 'gpgpuAuxMode' | 'gpgpuEmitters'>>;

/**
 * Whether spawn inheritance consumes the main attribute
 * texture (the scene's simAttrTex) — i.e. whether the
 * attribute bake must stand for inheritance's sake.
 *
 * The level-1 inheritance write re-evaluates the spawn
 * decision and reads the parent's attribute slots 0/1/2 out
 * of simAttrTex (AUX_INHERIT_MAIN), but the passes suppress
 * the write while that texture is null
 * (`if (inherit && inherit.mainAttrTex)`). The write can run
 * only while an aux mode is active (the aux passes return
 * early on 'none', and the chain levels stand only then),
 * and its product is read only by the draw colour mix
 * (auxInheritColorActive gates the draw variant at every
 * level; chain writes merely copy level 1's texels). So the
 * bake is a consumer dependency of inheritance exactly when
 * the colour mix is active AND a mode is selected.
 *
 * The velocity-scale variant is deliberately NOT part of
 * this predicate: it scales a coefficient of the parent
 * velocity term (read from the main VELOCITY texture) and
 * never touches the attribute texture or the inheritance
 * texture, so it needs no bake.
 *
 * Registered as a bake consumer in useGpgpuRuntime, by the
 * same reasoning as the baked / live rule lists: without it,
 * an inheritance-colour-only config (attribute expressions
 * set, no legacy consumer) leaves the bake down, the write
 * silently never runs, the inheritance texture stays zero
 * and children mix toward black instead of the parent's
 * slots (real-GPU gate finding, C4).
 */
export function auxInheritAttrBakeStands(config: AuxInheritAttrBakeConfig): boolean {
  // U3-6a: level 1 exists (spawn element or legacy mode) via the plan.
  return auxInheritColorActive(config) && auxLevelMode(config, 1) !== 'none';
}

/** One inheritance texel: slots 0/1/2 raw + species in .a. */
export type AuxInheritTexel = [number, number, number, number];

/**
 * Twin of the level-1 inheritance write: the parent's
 * attribute slots 0/1/2 verbatim, plus its species value
 * (the plSpecies twin, lib/gpgpuAttributes.attrSpeciesValue).
 */
export function auxInheritFromMain(
  slots: readonly [number, number, number],
  parentIndex: number,
  speciesCount: number,
): AuxInheritTexel {
  return [slots[0], slots[1], slots[2], attrSpeciesValue(parentIndex, speciesCount)];
}

/**
 * Twin of the chain inheritance write: the parent's texel is
 * copied verbatim, so slots and species propagate to
 * grandchildren without decay.
 */
export function auxInheritFromParent(parent: AuxInheritTexel): AuxInheritTexel {
  return [parent[0], parent[1], parent[2], parent[3]];
}

/**
 * U7-2 stage 1: the definitions whose values ride this
 * inheritance. The inheritance texel copies the parent's
 * attribute slots 0/1/2 verbatim — and the texture it reads
 * (simAttrTex) is the attribute bake AFTER the definition
 * application (applyAttrDefinitionsToBake runs inside the
 * bake, before every consumer), so a definition-based
 * attribute inherits by exactly the slot rule above, with
 * no definition-specific path: a definition whose span
 * intersects slots 0..2 has those components carried to
 * children (a vector starting at slot 2 carries only its
 * first component — the texel has three channels). The
 * chain write then propagates the texel verbatim, so the
 * carried components reach grandchildren unchanged.
 */
export function auxInheritedAttrDefinitions(
  defs: readonly AttrDefinition[],
): AttrDefinition[] {
  const spans = attrDefinitionSlotSpans(defs);
  return defs.filter((_, i) => {
    const span = spans[i];
    return span !== null && span !== undefined && span.start <= 2;
  });
}

/**
 * The legacy parent-velocity coefficients of the event modes
 * (components/gpgpuShaderAux.ts): sparkTrail inherits 0.15 of
 * the parent velocity, birthBurst 0.25; deathBurst and
 * bounceSplash inherit none. Slice 1D-1 scales exactly these
 * two terms by gpgpuAuxInheritVelScale and adds no new
 * inheritance to the other modes (the "do not widen legacy
 * behaviour" rule of the design).
 */
export const AUX_INHERIT_VEL_COEFFS: Record<'deathBurst' | 'bounceSplash' | 'sparkTrail' | 'birthBurst', number> = {
  deathBurst: 0,
  bounceSplash: 0,
  sparkTrail: 0.15,
  birthBurst: 0.25,
};

/** Twin of the scaled parent-velocity term of a spawn. */
export function auxInheritParentVelTerm(
  mode: keyof typeof AUX_INHERIT_VEL_COEFFS,
  parentVel: readonly [number, number, number],
  velScale: number,
): [number, number, number] {
  const k = AUX_INHERIT_VEL_COEFFS[mode] * velScale;
  return [parentVel[0] * k, parentVel[1] * k, parentVel[2] * k];
}

/**
 * Twin of the draw colour mix (the design's simplified form
 * for stage 1): the inherited texel's rgb is clamped to
 * [0, 1] and mixed with the level colour by
 * gpgpuAuxInheritColor; at 0 the level colour is returned
 * untouched.
 */
export function auxInheritColorMix(
  levelColor: readonly [number, number, number],
  inherit: AuxInheritTexel,
  mixRate: number,
): [number, number, number] {
  const m = Math.min(1, Math.max(0, mixRate));
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return [
    levelColor[0] + (c(inherit[0]) - levelColor[0]) * m,
    levelColor[1] + (c(inherit[1]) - levelColor[1]) * m,
    levelColor[2] + (c(inherit[2]) - levelColor[2]) * m,
  ];
}
