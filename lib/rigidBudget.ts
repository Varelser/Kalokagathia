/**
 * The rigid budget's three layers and their collator
 * (U3-2 stage 1, determinations U-02 / U-03; design input:
 * dot 追576's three-layer split and 追582's collator rules).
 *
 * The layers are judged INDEPENDENTLY and never converted
 * into one another:
 *
 * 1. CAPACITY — the fixed structural capacity, 256 bodies
 *    (RIGID_BODY_MAX). Enforced by the existing gates (the
 *    fracture builders refuse larger tables; the solver
 *    clamps). This module only REFERENCES the literal mirror;
 *    it does not move it (U-02: 固定容量256は引き上げない).
 * 2. PRACTICAL BUDGET — versioned registry rows. A row is a
 *    VERIFIED combination (operation × generation source ×
 *    shape kind × counting-rule version) with measured
 *    comparison lines, recorded from an actual measurement —
 *    never a product of per-axis maxima, never an implicit
 *    extrapolation (追582's rules). A scene no row covers is
 *    'unevaluated' on this axis, which is a different verdict
 *    from 'exceeded'.
 * 3. SCENE CONDITIONS — the conditions a row was verified
 *    under (condition id + version, referenced from the row).
 *    Conditions are part of the row's identity: a scene that
 *    does not meet a row's conditions does not match the row.
 *
 * The QUALITY axis (the hull approximation's support-loss
 * bound ε) is collated alongside but never traded against
 * the budget (追576: 品質は予算と引き換えにしない): an ε
 * allowance is its own registry with its own rows.
 *
 * Stage-1 effect: OBSERVATION AND WARNING ONLY. The collator
 * reports; nothing in the solver's physics reads a verdict
 * as a gate (U-02 初段). Promotion to a formal guard is a
 * later unit's determination.
 *
 * Initial registry state (pre-registered in the U3-2
 * implementation record): version 'u32-budget-1' with ZERO
 * practical-budget rows and ZERO quality-allowance rows. No
 * measured product combination exists yet (追576: 現行製品の
 * 混在場面の実測・256以外の実用値は未確認), and the audit
 * ledger's 64, the fracture route's practical guide and the
 * 追570 prototype's safety frame are three different things
 * that are NOT converted into product budget rows. Until a
 * row is registered from a real measurement, every scene
 * collates as 'unevaluated' on the budget and quality axes —
 * that is the honest initial state, not a failure.
 */

import type { RigidTableSource } from './rigidGeneration';

// Mirror of RIGID_BODY_MAX in lib/rigidBodies.ts (see
// lib/rigidGeneration.ts for the mirror pattern).
const RIGID_BODY_MAX = 256;

/** Layer 1: the fixed capacity. Referenced, never moved. */
export const RIGID_CAPACITY_BODIES = RIGID_BODY_MAX;

/** Registry version of the rows shipped in this module.
 *  Changing any row's values or effect requires a new
 *  version (追576's version discipline: rows are immutable
 *  under a version). */
export const RIGID_BUDGET_REGISTRY_VERSION = 'u32-budget-1';

/** The operations a budget row can cover. Stage 1 knows the
 *  solver build only. */
export type RigidBudgetOperation = 'rigid-solver-build';

/** Shape kinds a scene can present. 'hull' is the exact hull;
 *  'hull-approx' is the capped inner approximation (its ε
 *  rides the quality axis). */
export type RigidShapeKind = 'sphere' | 'obb' | 'hull' | 'hull-approx';

export interface RigidBudgetRow {
  /** Row id (unique within the registry version). */
  id: string;
  operation: RigidBudgetOperation;
  /** Provenance the row was verified for. */
  source: RigidTableSource;
  /** Shape kind the row was verified for. */
  shapeKind: RigidShapeKind;
  /** Counting-rule version the row's numbers were measured
   *  under (a body count is only comparable under the same
   *  counting rule). */
  countingRuleVersion: string;
  /** Scene-condition id + version the verification ran
   *  under. A scene must name the same condition to match. */
  conditionId: string;
  conditionVersion: string;
  /** The verified comparison line: scenes at or below this
   *  body count are 'within' for this row. */
  maxBodies: number;
  /** The measurement record this row rests on (document id /
   *  path). A row without a real measurement behind it must
   *  not be registered. */
  basis: string;
  /** Declared effect. Stage 1 registers 'observe' rows only;
   *  the collator never gates on any row in this stage. */
  purpose: 'observe';
}

export interface RigidQualityRow {
  id: string;
  operation: RigidBudgetOperation;
  source: RigidTableSource;
  /** The largest support-loss bound ε this row allows. */
  maxSupportLoss: number;
  countingRuleVersion: string;
  conditionId: string;
  conditionVersion: string;
  basis: string;
  purpose: 'observe';
}

/**
 * The shipped registries. Both start EMPTY (see the header:
 * no measured product combination exists yet). Rows are added
 * only from real measurements, under a new registry version.
 */
export const RIGID_BUDGET_ROWS: readonly RigidBudgetRow[] = [];
export const RIGID_QUALITY_ROWS: readonly RigidQualityRow[] = [];

/** The scene facts the collator judges. Assembled by the
 *  caller from the actual build (never estimated). */
export interface RigidSceneFacts {
  operation: RigidBudgetOperation;
  source: RigidTableSource;
  /** Shape kinds actually present in the scene (a body with
   *  no shape is 'sphere'; a capped hull is 'hull-approx'). */
  shapeKinds: readonly RigidShapeKind[];
  bodyCount: number;
  /** Largest hull support-loss bound ε in the scene (0 when
   *  no approximated hull is present). */
  maxSupportLoss: number;
  countingRuleVersion: string;
  /** The scene condition the caller asserts, if any. */
  conditionId?: string;
  conditionVersion?: string;
}

export type RigidAxisVerdict = 'within' | 'exceeded' | 'unevaluated' | 'not-applicable';

export interface RigidBudgetObservation {
  registryVersion: string;
  /** Layer 1 (capacity): judged from the literal alone. */
  capacity: RigidAxisVerdict;
  /** Layer 2 (practical budget): 'unevaluated' unless a
   *  registered row covers EVERY shape kind present. */
  budget: RigidAxisVerdict;
  /** Quality (ε): 'not-applicable' when no approximated hull
   *  is present; otherwise judged against the quality rows. */
  quality: RigidAxisVerdict;
  /** The combined observation: 'exceeded' if any axis is
   *  exceeded, else 'unevaluated' if any judged axis is
   *  unevaluated, else 'within'. Stage 1: a report, never a
   *  gate. */
  overall: RigidAxisVerdict;
  /** Human-readable reasons, one per non-'within' axis. */
  notes: string[];
}

const rowMatches = (
  row: { operation: string; source: string; countingRuleVersion: string; conditionId: string; conditionVersion: string },
  facts: RigidSceneFacts,
): boolean => (
  row.operation === facts.operation
  && row.source === facts.source
  && row.countingRuleVersion === facts.countingRuleVersion
  && facts.conditionId !== undefined
  && row.conditionId === facts.conditionId
  && row.conditionVersion === facts.conditionVersion
);

/**
 * Collate a scene against the three layers (追582's rules:
 * each axis independent; only verified combinations match;
 * no summing single-source rows, no per-axis-maximum
 * products, no implicit extrapolation; 'exceeded' and
 * 'unevaluated' are distinct verdicts).
 */
export function collateRigidBudget(
  facts: RigidSceneFacts,
  budgetRows: readonly RigidBudgetRow[] = RIGID_BUDGET_ROWS,
  qualityRows: readonly RigidQualityRow[] = RIGID_QUALITY_ROWS,
): RigidBudgetObservation {
  const notes: string[] = [];
  const capacity: RigidAxisVerdict = facts.bodyCount <= RIGID_CAPACITY_BODIES ? 'within' : 'exceeded';
  if (capacity === 'exceeded') {
    notes.push(`capacity: bodyCount ${facts.bodyCount} exceeds the fixed capacity ${RIGID_CAPACITY_BODIES}`);
  }
  let budget: RigidAxisVerdict;
  if (facts.shapeKinds.length === 0) {
    budget = 'unevaluated';
    notes.push('budget: no shape kinds reported');
  } else {
    let anyExceeded = false;
    let uncovered = false;
    for (const kind of facts.shapeKinds) {
      const row = budgetRows.find((r) => r.shapeKind === kind && rowMatches(r, facts));
      if (!row) {
        uncovered = true;
        continue;
      }
      if (facts.bodyCount > row.maxBodies) anyExceeded = true;
    }
    if (anyExceeded) {
      budget = 'exceeded';
      notes.push(`budget: bodyCount ${facts.bodyCount} exceeds a registered row's verified line`);
    } else if (uncovered) {
      budget = 'unevaluated';
      notes.push('budget: no registered row covers every shape kind in this scene');
    } else {
      budget = 'within';
    }
  }
  let quality: RigidAxisVerdict;
  if (!facts.shapeKinds.includes('hull-approx')) {
    quality = 'not-applicable';
  } else {
    const row = qualityRows.find((r) => rowMatches(r, facts));
    if (!row) {
      quality = 'unevaluated';
      notes.push('quality: approximated hulls present but no quality row is registered');
    } else if (facts.maxSupportLoss > row.maxSupportLoss) {
      quality = 'exceeded';
      notes.push(`quality: support-loss bound ${facts.maxSupportLoss} exceeds the registered allowance ${row.maxSupportLoss}`);
    } else {
      quality = 'within';
    }
  }
  const judged = [capacity, budget, quality].filter((v) => v !== 'not-applicable');
  const overall: RigidAxisVerdict = judged.includes('exceeded')
    ? 'exceeded'
    : judged.includes('unevaluated')
      ? 'unevaluated'
      : 'within';
  return {
    registryVersion: RIGID_BUDGET_REGISTRY_VERSION,
    capacity,
    budget,
    quality,
    overall,
    notes,
  };
}
