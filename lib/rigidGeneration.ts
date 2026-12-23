/**
 * Rigid generation sources and the FractureCellData contract
 * (U3-2 stage 1, determination U-10 / U-12).
 *
 * The solver's cell tables reach it through exactly two
 * generation routes today, and the determination formalises
 * them instead of adding new ones:
 *
 * - 'voronoi-sites': the morph bake's site route
 *   (buildFractureCellData). Every point is assigned; the
 *   table is compressed over non-empty cells.
 * - 'external-assignment': the assignment route
 *   (buildFractureCellDataFromAssignment) — a caller-supplied
 *   compressed assignment (fragment collection bake).
 *
 * A third label classifies the RESTORE route separately
 * (U-12: restore is a REGENERATION source, not a generation
 * source):
 *
 * - 'fragment-restore': a table produced by re-reading a
 *   saved collection (resolveFragmentRestore and its merge
 *   into the bake). It is classified apart so budget
 *   observations and diagnostics never mistake restored
 *   bodies for freshly generated ones.
 *
 * Both generation builders already share the tail arithmetic
 * (buildCellDataFromCompactAssignment), so their outputs agree
 * on the contract below. The contract is the formalisation of
 * what the builders and the existing gates already enforce —
 * this module adds no new gate; validateFractureCellData is
 * the read-only checker the budget collator (lib/rigidBudget)
 * and diagnostics consume. In particular (U-10):
 *
 * - an input that would leave points unassigned (an
 *   uncompressed span) is REFUSED at the builders' gates, not
 *   silently re-assigned — FractureCellData has no
 *   representation for an unassigned point;
 * - an empty body cannot be expressed in a compressed table
 *   (span entries are non-empty by construction); the
 *   assignment builder refuses spans with empty bodies;
 * - no generation-source key is added to the config surface
 *   by this stage (U-10: 初段は既存2経路の形式化まで).
 */

import type { FractureCellData } from './voronoiFracture';

// Mirror of RIGID_BODY_MAX in lib/rigidBodies.ts (the literal
// is the capacity layer of the U3-2 three-layer split — see
// lib/rigidBudget.ts). A literal mirror, not an import: the
// established pattern in voronoiFracture.ts /
// fragmentCollection.ts, and it keeps this module cycle-free.
const RIGID_BODY_MAX = 256;

/** Generation sources (fresh table construction). */
export type RigidGenerationSource = 'voronoi-sites' | 'external-assignment';

/** Regeneration sources (a saved table read back). Kept as a
 *  separate union so the two classes can never be conflated
 *  by accident (U-12). */
export type RigidRegenerationSource = 'fragment-restore';

/** Any provenance label a cell table can carry. */
export type RigidTableSource = RigidGenerationSource | RigidRegenerationSource;

export const isRegenerationSource = (
  source: RigidTableSource,
): source is RigidRegenerationSource => source === 'fragment-restore';

export type FractureCellDataVerdict =
  | { ok: true }
  | {
      ok: false;
      /** Machine-readable refusal reason, one of:
       *  'body-count-out-of-range' (not 1..RIGID_BODY_MAX),
       *  'length-mismatch' (assignment / offsets / counts /
       *  centroids / radii lengths disagree),
       *  'assignment-out-of-range' (a point's body index is
       *  outside 0..bodyCount-1),
       *  'empty-body' (a body in 0..bodyCount-1 holds no
       *  points — impossible in a compressed table),
       *  'count-mismatch' (cellCounts disagrees with the
       *  assignment tally),
       *  'non-finite' (a numeric field holds NaN / Infinity). */
      reason: string;
      detail: string;
    };

/**
 * Read-only contract check for a FractureCellData table (the
 * U-10 formalisation). Pure: no mutation, no allocation beyond
 * the tally. The builders' own gates stay the enforcement
 * points; this checker exists so consumers (budget collation,
 * diagnostics, tests) can verify a table without re-deriving
 * the rules.
 */
export function validateFractureCellData(cells: FractureCellData): FractureCellDataVerdict {
  const bodyCount = cells.bodyCount;
  if (!Number.isInteger(bodyCount) || bodyCount < 1 || bodyCount > RIGID_BODY_MAX) {
    return {
      ok: false,
      reason: 'body-count-out-of-range',
      detail: `bodyCount=${bodyCount} (contract: integer 1..${RIGID_BODY_MAX})`,
    };
  }
  const pointCount = cells.assignment.length;
  if (
    cells.localOffsets.length !== pointCount * 3
    || cells.cellCounts.length !== bodyCount
    || cells.centroids.length !== bodyCount * 3
    || cells.radii.length !== bodyCount
    || cells.coreRadii.length !== bodyCount
  ) {
    return {
      ok: false,
      reason: 'length-mismatch',
      detail: `assignment=${pointCount} offsets=${cells.localOffsets.length} cellCounts=${cells.cellCounts.length} centroids=${cells.centroids.length} radii=${cells.radii.length} coreRadii=${cells.coreRadii.length} bodyCount=${bodyCount}`,
    };
  }
  const tally = Array.from({ length: bodyCount }, () => 0);
  for (let i = 0; i < pointCount; i++) {
    const a = cells.assignment[i];
    if (!Number.isInteger(a) || a < 0 || a >= bodyCount) {
      return {
        ok: false,
        reason: 'assignment-out-of-range',
        detail: `assignment[${i}]=${a} (contract: integer 0..${bodyCount - 1})`,
      };
    }
    tally[a] += 1;
  }
  for (let b = 0; b < bodyCount; b++) {
    if (tally[b] === 0) {
      return {
        ok: false,
        reason: 'empty-body',
        detail: `body ${b} holds no points (compressed tables have no empty bodies)`,
      };
    }
    if (cells.cellCounts[b] !== tally[b]) {
      return {
        ok: false,
        reason: 'count-mismatch',
        detail: `cellCounts[${b}]=${cells.cellCounts[b]} but the assignment tally is ${tally[b]}`,
      };
    }
  }
  const numericFields: Array<[string, ArrayLike<number>]> = [
    ['localOffsets', cells.localOffsets],
    ['centroids', cells.centroids],
    ['radii', cells.radii],
    ['coreRadii', cells.coreRadii],
  ];
  for (const [name, arr] of numericFields) {
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) {
        return {
          ok: false,
          reason: 'non-finite',
          detail: `${name}[${i}]=${arr[i]}`,
        };
      }
    }
  }
  return { ok: true };
}
