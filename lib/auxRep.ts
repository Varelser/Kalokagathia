// Aux-side REP (GS-03 gap 1, stage B).
//
// Design: kalokagathia-pro/expanded-ruler/prep2/gs03-gaps-
// design-sheet.md §1.1 (stage B) / §6. Stage A (unit 1) gave
// every Aux child a lineage record — parentId, the parent's
// REP .g at birth, the cohort key, the generation — but the
// child itself had no state: the live rule evaluation (REP)
// existed only for the main pool, so no later rule could
// target a child cohort. Stage B stands a REP per Aux chain
// level (128x128 ping-pong, the main REP's layout) and runs
// the SAME live rule list against the Aux textures as a
// second instance (buildAuxRuleEvalFragment /
// evaluateAuxRuleStep in lib/gpgpuParticleRulesLive.ts,
// which also fixes the enumeration of the action effects
// that are meaningful on the Aux side: set-state / set-group
// only — every other action's consumer lives on the main
// side and the action is invalid on Aux).
//
// Seeding: a child's Aux REP starts from its birth record.
// On the spawn frame a sparse-write pass (the seed write,
// components/gpgpuShaderAux.ts buildAuxRepSeedFrag — the
// lineage write's sibling, driven right after it in
// components/gpgpuSimulationPasses.ts) writes the fixed
// initial REP texel with the seed state into the Aux REP's
// current read target: mask = the full-permit initial
// value, .g = the birth snapshot (level 1: the parent's REP
// .g; chain: the propagated lineage .g), condition bits 0,
// display 0. The next evaluation then reads the seed as the
// state the particle carried in — snapshot semantics from
// birth, exactly as if the child had been a main particle
// with that initial state. A slot that has never spawned
// keeps the pass targets' initial state (state 0, the
// no-membership value).
//
// Activation: everything stands only while
// gpgpuAuxRulesEnabled is on (default 0 — no pass, no
// target, no seed write, and the frame is the legacy one).
// Enabling it pulls stage A on with it (the seed's source):
// resolveAuxRulesLineage in lib/appStateConfigNormalization.ts
// resolves the lineage key on wherever the rules key is on.
//
// This module is the pure, unit-tested source of truth for
// the stage's activation and seed semantics; the GLSL lives
// in components/gpgpuShaderAux.ts and mirrors the twins
// below.

import type { ParticleConfig } from '../types';
import { LIVE_RULE_MASK_FULL_PERMIT } from './gpgpuParticleRulesLive';
import type { AuxLineageTexel } from './auxInherit';

export type AuxRulesConfig = Pick<ParticleConfig, 'gpgpuAuxRulesEnabled'>;

/** The Aux REP machinery (targets, seed writes, per-level
 *  evaluations) stands while the stage-B key is on.
 *  Default 0 = off. */
export function auxRulesEnabled(
  config: Pick<ParticleConfig, 'gpgpuAuxRulesEnabled'>,
): boolean {
  return config.gpgpuAuxRulesEnabled !== 0;
}

/** One Aux REP texel: mask / state id (raw /255 form, as
 *  stored) / condition bits / display override. */
export type AuxRepTexel = [number, number, number, number];

/**
 * Twin of the seed write: the fixed initial REP texel with
 * the birth snapshot as its state. `parentRepG` is the raw
 * REP .g texture value (state / 255) the lineage record
 * carries — level 1 reads it from the parent's REP, the
 * chain from the parent's lineage texel — so the seeded
 * .g is bit-identical to the lineage .g of the same birth.
 * The mask is the REP targets' fixed initial value (full
 * permit, no kill / fracture bits), the condition bits and
 * the display override start at 0.
 */
export function auxRepSeedTexel(parentRepG: number): AuxRepTexel {
  return [LIVE_RULE_MASK_FULL_PERMIT, parentRepG, 0, 0];
}

/**
 * Twin of the chain seed write: the seed state propagates
 * from the parent's own lineage texel (its .g — the birth
 * snapshot the parent was born with, carried down by the
 * lineage write), so a grandchild starts in the cohort its
 * parent was born into.
 */
export function auxRepSeedFromParentLineage(parent: AuxLineageTexel): AuxRepTexel {
  return auxRepSeedTexel(parent[1]);
}
