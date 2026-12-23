// Aux split reservation junction (unit U3-6c1, #472).
//
// Design: kalokagathia-pro/expanded-ruler/
// determination-u36c-20261223.md (the two-unit split of
// U3-6c — this module is c1, the junction; c2 is the
// spawn-side authoring and birth wiring) and dot 491
// §2 / §4: do not look for children after killing the
// parent — secure the N child slots and the inheritance
// source first, and replace the parent only when all of
// them are secured.
//
// THE JUNCTION. A reserved split (a lifecycle split row
// carrying a fixed count — see LifecycleSplitDef.count in
// lib/gpgpuLifecycleRules.ts) fires in two steps that the
// U2-1 composition alone could not order: the rule pair's
// bits in the parent's REP mask are the REQUEST, and this
// module's grant is the CONFIRMATION. Only a granted
// request confirms the parent's true-kill, and exactly
// the reserved N children are born for it. A refused
// request confirms nothing: the parent is not killed by
// the split, no children are born through it, the refusal
// does not carry over to a later tick, and the parent's
// ordinary death routes are untouched (this module speaks
// only for the split it was asked about).
//
// All-or-nothing is the point: a reservation is granted
// only when the FULL count fits in the tick's remaining
// capacity, so a split never births a partial brood and
// never leaves a parent killed with fewer children than
// the rule promised (the design sheet's verification item
// 20 reads the count as exactly N — fixed by the U3-6c
// determination, decision point 2).
//
// The division of labour mirrors the ruleSpawn one
// (lib/auxRuleSpawn.ts): the RULE side owns whether and
// how many (the split row's condition and its fixed
// count), this junction owns the grant against the tick's
// capacity, and the Aux birth path owns where the granted
// children land and what they inherit (the U3-6b full
// placement). Unreserved splits never pass through here —
// they keep the existing probabilistic Aux gate, exactly
// as U2-1 landed them.
//
// Capacity is the caller's input: the child pool's
// reservable slots for this tick (the pool's size minus
// the tick's other commitments). The junction reads no
// pool constants, so the same decision serves any level
// or pool the caller points it at. Decisions are made in
// the order the requests are given — the caller orders
// them (rule order, then parent index) — and the function
// is pure and deterministic: the same requests and
// capacity always decide the same grants.
//
// This module is the pure, unit-tested source of truth
// for the grant decision. The runtime wiring that carries
// the granted set to the Aux birth path and the kill path
// is U3-6c2's connection scope; it consumes the decisions
// below and does not re-decide them.

/** One parent's reservation request for one tick: the
 *  split rule that fired for it and the rule-side fixed
 *  child count it asks to secure. */
export interface SplitReservationRequest {
  /** Primary id of the split composition
   *  (lifecycle-split-<n>). */
  id: string;
  /** The parent's index in its own pool (the main pool
   *  for the splits the lifecycle document authors). */
  parent: number;
  /** The fixed child count N (a positive integer, as the
   *  rule side guarantees at parse; anything else is
   *  refused here rather than partially honoured). */
  count: number;
}

/** The junction's decision for one request. */
export interface SplitReservationDecision {
  id: string;
  parent: number;
  count: number;
  /** True when all N slots were secured: only then is
   *  the parent's true-kill confirmed and exactly N
   *  children born. */
  granted: boolean;
  /** The first reserved child slot — the granted range
   *  is [slotStart, slotStart + count) in the child pool
   *  the caller named the capacity for — or -1 when
   *  refused. Granted ranges are pairwise disjoint and
   *  lie within [0, capacity). */
  slotStart: number;
  /** Children born through this split: exactly count
   *  when granted, 0 when refused. Never a partial
   *  count. */
  births: number;
}

/**
 * Decide one tick's reservation requests against the
 * tick's child-slot capacity, in request order,
 * all-or-nothing per request. A request that does not
 * fit whole in the remaining capacity is refused whole
 * and consumes nothing, so a later, smaller request can
 * still be granted. A non-positive-integer capacity
 * behaves as 0 (nothing is granted); a request whose
 * count is not a positive integer is refused and
 * consumes nothing. Never throws.
 */
export function decideSplitReservations(
  requests: readonly SplitReservationRequest[],
  capacity: number,
): SplitReservationDecision[] {
  const cap = Number.isInteger(capacity) && capacity > 0 ? capacity : 0;
  let next = 0;
  return requests.map((request) => {
    const count = Number.isInteger(request.count) && request.count > 0 ? request.count : 0;
    if (count > 0 && next + count <= cap) {
      const decision: SplitReservationDecision = {
        id: request.id,
        parent: request.parent,
        count: request.count,
        granted: true,
        slotStart: next,
        births: count,
      };
      next += count;
      return decision;
    }
    return {
      id: request.id,
      parent: request.parent,
      count: request.count,
      granted: false,
      slotStart: -1,
      births: 0,
    };
  });
}

/**
 * Whether this decision confirms the parent's true-kill.
 * The kill is the reservation's success made visible:
 * granted ⇔ the parent dies by the split and exactly N
 * children replace it; refused ⇔ the parent does not die
 * by the split at all.
 */
export function splitReservationKillConfirmed(decision: SplitReservationDecision): boolean {
  return decision.granted;
}

/** Total children born through a tick's decisions — the
 *  sum of the granted counts, never above the capacity
 *  the decisions were taken against. */
export function splitReservationTotalBirths(
  decisions: readonly SplitReservationDecision[],
): number {
  return decisions.reduce((sum, decision) => sum + decision.births, 0);
}
