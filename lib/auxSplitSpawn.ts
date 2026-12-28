// Aux split spawn (unit U3-6c2, #473).
//
// Design: kalokagathia-pro/expanded-ruler/
// determination-u36c-20261223.md (the two-unit split of
// U3-6c — c1 built the reservation junction, this unit is
// the spawn-side authoring and the birth wiring) and the
// parent/child design sheet §7 items 20 / 21.
//
// THE SPLIT LEVEL. A spawn element of the emitter list can
// author mode 'split' (lib/gpgpuEmitterList.ts): a level-1
// level bound, through its `rule` field, to one RESERVED
// lifecycle split (a split row carrying the fixed count of
// unit U3-6c1). The level plan (lib/auxChain.ts) resolves
// the binding against the lifecycle document and stands
// the level with the binding on its source; an unbound
// split level does not stand at all.
//
// THE TICK DECISION. This module is the level's birth and
// kill decision for one tick — the wiring that carries
// the junction's granted set to the execution path. The
// division of labour is the composition's own: the RULE
// side owns whether and how many (the split row's
// condition and its fixed count), the parents the rule
// fired for are this tick's candidates (their REP masks
// carry the pair — the true-kill latch, bit 6, and the
// spawn pulse, bit 13, standing together), and the
// JUNCTION (lib/auxSplitReservation.ts) owns the grant
// against the child pool's capacity for the tick. This
// module consumes the junction's decisions and does not
// re-decide them: a granted parent is true-killed and
// exactly N children are born for it in the granted slot
// range; a refused parent is not killed by the split,
// births nothing through it, and keeps its ordinary death
// routes. All-or-nothing is inherited from the junction,
// so the design sheet's item 20 — parent −1, children
// exactly +N, the same frame — holds by construction.
//
// PRIORITY (determination decision point 10). A parent
// never goes through both routes in one frame: the
// parents a granted split claims are removed from the
// tick's ordinary spawn candidates (applySplitPriority),
// and a refused parent stays in them untouched.
//
// LINEAGE. The born children are ordinary Aux children of
// the level: the U3-6b placement places them and the
// inheritance write records the parent for them, exactly
// like every other mode's spawns. Their lineage records
// are the auxInherit twins' — .r is the killed parent's
// index in its own pool and the generation advances by
// one (item 20's lineage clause). The lineage texture
// stands only while lineage is enabled (it is off by
// default — auxLineageEnabled / auxLevelStateRequests),
// so a verification of the clause enables it explicitly;
// the records below are what the write pass writes then.
//
// The WebGPU route is out of scope for the split (the
// determination, decision point 8): a config carrying a
// spawn element — split included — requests the 'aux'
// feature and falls back to WebGL whole, so no half-run
// (a parent killed with no children born) can occur
// there.

import {
  decideSplitReservations,
  splitReservationKillConfirmed,
  type SplitReservationDecision,
} from './auxSplitReservation';
import {
  auxLineageFromMain,
  auxLineageFromParent,
  type AuxLineageTexel,
} from './auxInherit';
import {
  LIVE_RULE_SPAWN_BIT,
  LIVE_RULE_TRUE_KILL_BIT,
} from './gpgpuParticleRulesLive';

/** The resolved binding of a split level: the reserved
 *  split's primary id and its rule-side fixed child count
 *  (the plan carries the same pair on the level's source). */
export interface SplitLevelBinding {
  ruleId: string;
  count: number;
}

/** One main-pool parent the caller attributes to the bound
 *  split for this tick: its pool index, its REP mask (.r)
 *  and REP .g snapshot at birth, and — when the parent is
 *  itself an Aux child — its own lineage texel (the
 *  generation and cohort the children continue). */
export interface SplitTickParent {
  index: number;
  mask: number;
  repG: number;
  lineage?: AuxLineageTexel;
}

function maskBit(mask: number, bit: number): boolean {
  if (!Number.isFinite(mask)) return false;
  return Math.floor(mask / bit) % 2 === 1;
}

/**
 * Whether the split pair stands for a parent this tick:
 * the true-kill latch (bit 6) AND the spawn pulse
 * (bit 13) in one REP mask — the U2-1 composition writes
 * the two together in one evaluation, so a candidate
 * carries both or neither. Twin of the GLSL bit tests
 * (the auxRuleMaskHasSpawn form).
 */
export function splitPairStands(mask: number): boolean {
  return maskBit(mask, LIVE_RULE_TRUE_KILL_BIT) && maskBit(mask, LIVE_RULE_SPAWN_BIT);
}

/** One child born through a granted split: the parent it
 *  replaces, the child slot it occupies in the level pool
 *  (inside the junction's granted range), and the lineage
 *  record the birth writes for it. */
export interface SplitChildBirth {
  parent: number;
  slot: number;
  lineage: AuxLineageTexel;
}

/** The split level's decision for one tick. */
export interface SplitTickOutcome {
  /** The junction's decisions, unmodified — one per
   *  candidate parent, in candidate order. */
  decisions: SplitReservationDecision[];
  /** The parents whose true-kill the split confirms
   *  (exactly the granted decisions' parents). */
  confirmedKills: number[];
  /** Every child born through the tick's grants: exactly
   *  count per granted parent, in granted slot order. */
  births: SplitChildBirth[];
}

/**
 * Decide one tick of a split level: filter the attributed
 * parents to those the pair stands for, ask the junction
 * for the grants against the tick's child-pool capacity,
 * and read the outcome off the decisions. Pure and
 * deterministic; never throws (the junction refuses
 * degenerate inputs safely).
 */
export function decideSplitTick(
  binding: SplitLevelBinding,
  parents: readonly SplitTickParent[],
  capacity: number,
): SplitTickOutcome {
  const fired = parents.filter((p) => splitPairStands(p.mask));
  const decisions = decideSplitReservations(
    fired.map((p) => ({ id: binding.ruleId, parent: p.index, count: binding.count })),
    capacity,
  );
  const byIndex = new Map(fired.map((p) => [p.index, p]));
  const confirmedKills: number[] = [];
  const births: SplitChildBirth[] = [];
  for (const decision of decisions) {
    if (!splitReservationKillConfirmed(decision)) continue;
    confirmedKills.push(decision.parent);
    const parent = byIndex.get(decision.parent)!;
    for (let k = 0; k < decision.births; k++) {
      births.push({
        parent: decision.parent,
        slot: decision.slotStart + k,
        lineage: parent.lineage !== undefined
          ? auxLineageFromParent(parent.index, parent.lineage)
          : auxLineageFromMain(parent.index, parent.repG),
      });
    }
  }
  return { decisions, confirmedKills, births };
}

/**
 * The kill-side consumption of one tick (unit #501, the
 * killfix): run the tick over a REP readback and return
 * the per-parent confirmation array the position pass's
 * split gate reads — 1 at exactly the granted parents'
 * indices, 0 everywhere else. repTexels is the REP
 * target's interleaved RGBA readback in texel order (the
 * mask is .r, the birth snapshot the lineage records read
 * is .g — the same buffer shape the fracture readback
 * uses). Only pair-standing texels become candidates; the
 * junction inside decideSplitTick makes the grants against
 * the caller-supplied capacity (the level pool's
 * reservable slots for the tick). Pure: the caller owns
 * the readback and the texture upload.
 */
export function buildSplitKillConfirmation(
  binding: SplitLevelBinding,
  repTexels: ArrayLike<number>,
  texelCount: number,
  capacity: number,
): Float32Array {
  const confirmation = new Float32Array(texelCount);
  const parents: SplitTickParent[] = [];
  const available = Math.min(texelCount, Math.floor(repTexels.length / 4));
  for (let i = 0; i < available; i++) {
    const mask = repTexels[i * 4];
    if (splitPairStands(mask)) {
      parents.push({ index: i, mask, repG: repTexels[i * 4 + 1] });
    }
  }
  if (parents.length === 0) return confirmation;
  const outcome = decideSplitTick(binding, parents, capacity);
  for (const index of outcome.confirmedKills) confirmation[index] = 1;
  return confirmation;
}

/**
 * Decision point 10, the priority fix: the tick's ordinary
 * spawn candidates with the split-claimed parents removed.
 * A granted split and an ordinary spawn never both happen
 * for one parent in one frame; a parent the split refused
 * (or never fired for) stays in the list, order preserved.
 */
export function applySplitPriority<T extends { index: number }>(
  normalCandidates: readonly T[],
  outcome: Pick<SplitTickOutcome, 'confirmedKills'>,
): T[] {
  if (outcome.confirmedKills.length === 0) return [...normalCandidates];
  const claimed = new Set(outcome.confirmedKills);
  return normalCandidates.filter((c) => !claimed.has(c.index));
}
