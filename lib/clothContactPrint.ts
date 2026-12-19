/**
 * Cloth contact print (registration #448 CLOTH-CONTACT-PRINT):
 * a pattern print left on a cloth by its own folds.
 *
 * A seed pattern is placed on one part of the cloth. While
 * two cloth-distant regions are in real contact, pattern
 * amount is exchanged along the contact edges only; after
 * separation, a reaction-diffusion advance runs along the
 * cloth's fixed adjacency, so the print's edge progresses
 * in a way tied to the fold geometry.
 *
 * The contact source is the bake stepper's contact outlet
 * (#452 BAKECLOTH-CONTACT-OUTLET): the print consumes the
 * per-substep contact lists the stepper itself consumes,
 * through `ClothBakeOptions.contactOutlet`. Per the
 * registration's 2026-12-19 revision, the scope is the
 * vertex-vertex contact flow of `lib/bakeCloth.ts` only:
 * the point-triangle / barycentric clause of the original
 * §2.1 does not fire (no face-contact mechanism exists in
 * the cloth solvers), and the GPU cloth path and the
 * vellumMesh family stay out of scope.
 *
 * Form fixed at implementation time (the registration
 * leaves these to the implementation stage):
 *
 * - Exchange (§2.1): per observation, each contact pair
 *   (i, j) with j >= 0 carries the symmetric weight
 *   `exchangeRate`; the transfer along the pair is
 *   w * (c_i - c_j), applied antisymmetrically (Jacobi:
 *   all transfers are computed from the pre-step snapshot
 *   and applied together). When an end's total incident
 *   weight S exceeds 1, the pair weight is divided by
 *   max(1, S_i, S_j) — the larger end's total — so no
 *   end's total weight exceeds the unit amount. Duplicate
 *   pairs inside one observation are removed before the
 *   exchange. Floor pairs (j = -1) are not exchange
 *   edges: the floor holds no concentration. With this
 *   form the exchange conserves the total amount exactly
 *   (up to floating-point rounding of the paired adds).
 * - Reaction-diffusion (§2.2): the diffusion part is the
 *   same normalized Jacobi form over the fixed adjacency
 *   (the sheet's non-bend links, deduplicated), with base
 *   weight `diffusionRate` per edge; the reaction part is
 *   the Fisher term `reactionRate * c * (1 - c)` applied
 *   after the diffusion part of each step. Both rates are
 *   per-step dimensionless numbers. The diffusion part on
 *   its own conserves the total amount.
 * - Fixed adjacency edges and temporary contact edges are
 *   held separately: contact edges are consumed per
 *   observation and never enter the reaction-diffusion
 *   adjacency.
 * - The concentration is additional state held here, in a
 *   Float64Array of one entry per cloth vertex. The
 *   physical input state is read-only to this module —
 *   it is never written (positions are not even read);
 *   the bake output is therefore unchanged by attaching
 *   a print.
 * - Opt-in (§2.2): `enabled` defaults to false. While
 *   disabled, observation application and the
 *   reaction-diffusion advance are no-ops and the
 *   concentration stays exactly as seeded — the existing
 *   path passes through unchanged. Nothing in the
 *   product wires this module yet (the same unwired
 *   form as the #452 outlet).
 */
import type {
  ClothContactObservation,
  ClothContactOutlet,
  ClothSheet,
} from './bakeCloth';

export interface ClothContactPrintOptions {
  /** Master switch (§2.2: opt-in, default disabled). */
  enabled?: boolean;
  /** Symmetric weight of one contact edge for one
   *  observation (before the §2.1 normalization).
   *  Default 0.5. Must satisfy 0 < rate <= 1. */
  exchangeRate?: number;
  /** Base weight of one fixed adjacency edge per
   *  reaction-diffusion step (before normalization).
   *  Default 0.2. Must satisfy 0 <= rate <= 1. */
  diffusionRate?: number;
  /** Fisher reaction rate per reaction-diffusion step.
   *  Default 0.1. Must satisfy 0 <= rate <= 1. */
  reactionRate?: number;
}

export interface ClothContactPrint {
  readonly vertexCount: number;
  readonly enabled: boolean;
  /** A copy of the concentration field (one entry per
   *  cloth vertex). Mutating it does not affect the
   *  print. */
  concentration(): Float64Array;
  /** Add `amount` (may be negative, for test particles)
   *  to one vertex's concentration. */
  seed(vertex: number, amount: number): void;
  /** Sum of the concentration over all vertices. */
  totalAmount(): number;
  /** Run one observation's exchange along its contact
   *  pairs. Returns the number of exchange edges used
   *  (after floor-pair filtering and deduplication).
   *  No-op returning 0 while disabled. */
  applyObservation(observation: ClothContactObservation): number;
  /** Apply every observation recorded by `outlet` that
   *  this print has not consumed yet, in order. Returns
   *  the number of observations applied. While disabled
   *  the observations are acknowledged and dropped
   *  (return 0). */
  syncOutlet(outlet: ClothContactOutlet): number;
  /** Advance the reaction-diffusion along the fixed
   *  adjacency by `steps` steps. No-op while disabled. */
  advanceReactionDiffusion(steps: number): void;
  /** Zero the concentration and forget consumed
   *  observations. */
  reset(): void;
}

export function createClothContactPrint(
  sheet: ClothSheet,
  opts: ClothContactPrintOptions = {},
): ClothContactPrint {
  const count = sheet.n * sheet.n;
  if (!Number.isInteger(sheet.n) || sheet.n < 1 || sheet.state.positions.length !== count * 3) {
    throw new Error(`createClothContactPrint: sheet state does not match an n x n cloth (n=${sheet.n})`);
  }
  const enabled = opts.enabled ?? false;
  const exchangeRate = opts.exchangeRate ?? 0.5;
  const diffusionRate = opts.diffusionRate ?? 0.2;
  const reactionRate = opts.reactionRate ?? 0.1;
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0 || exchangeRate > 1) {
    throw new Error(`createClothContactPrint: exchangeRate must satisfy 0 < rate <= 1 (got ${exchangeRate})`);
  }
  if (!Number.isFinite(diffusionRate) || diffusionRate < 0 || diffusionRate > 1) {
    throw new Error(`createClothContactPrint: diffusionRate must satisfy 0 <= rate <= 1 (got ${diffusionRate})`);
  }
  if (!Number.isFinite(reactionRate) || reactionRate < 0 || reactionRate > 1) {
    throw new Error(`createClothContactPrint: reactionRate must satisfy 0 <= rate <= 1 (got ${reactionRate})`);
  }

  // Fixed adjacency: the sheet's non-bend links,
  // deduplicated, held apart from the temporary contact
  // edges (which are consumed per observation and never
  // stored here).
  const adjacency: number[][] = Array.from({ length: count }, () => []);
  {
    const seen = new Set<number>();
    for (const link of sheet.links) {
      if (link.bend) continue;
      const a = Math.min(link.a, link.b);
      const b = Math.max(link.a, link.b);
      if (a === b) continue;
      const key = a * count + b;
      if (seen.has(key)) continue;
      seen.add(key);
      adjacency[a].push(b);
      adjacency[b].push(a);
    }
  }
  const degree = adjacency.map((list) => list.length);

  const concentration = new Float64Array(count);
  let consumed = 0;

  /** One exchange step over a contact list (§2.1 form).
   *  Returns the number of exchange edges used. */
  const exchange = (contacts: ClothContactObservation['contacts']): number => {
    const pairs: Array<[number, number]> = [];
    const seen = new Set<number>();
    for (const c of contacts) {
      if (c.j < 0) continue; // floor: holds no concentration
      const a = Math.min(c.i, c.j);
      const b = Math.max(c.i, c.j);
      if (a === b) continue;
      if (a < 0 || b >= count) continue;
      const key = a * count + b;
      if (seen.has(key)) continue; // §2.1: drop duplicate pairs
      seen.add(key);
      pairs.push([a, b]);
    }
    if (pairs.length === 0) return 0;
    const sums = new Float64Array(count);
    for (const [a, b] of pairs) {
      sums[a] += exchangeRate;
      sums[b] += exchangeRate;
    }
    const delta = new Float64Array(count);
    for (const [a, b] of pairs) {
      const w = exchangeRate / Math.max(1, sums[a], sums[b]);
      const t = w * (concentration[a] - concentration[b]);
      delta[a] -= t;
      delta[b] += t;
    }
    for (let i = 0; i < count; i++) concentration[i] += delta[i];
    return pairs.length;
  };

  return {
    vertexCount: count,
    enabled,
    concentration() {
      return new Float64Array(concentration);
    },
    seed(vertex, amount) {
      if (!Number.isInteger(vertex) || vertex < 0 || vertex >= count) {
        throw new Error(`createClothContactPrint: seed vertex out of range (got ${vertex})`);
      }
      if (!Number.isFinite(amount)) {
        throw new Error(`createClothContactPrint: seed amount must be finite (got ${amount})`);
      }
      concentration[vertex] += amount;
    },
    totalAmount() {
      let total = 0;
      for (let i = 0; i < count; i++) total += concentration[i];
      return total;
    },
    applyObservation(observation) {
      if (!enabled) return 0;
      return exchange(observation.contacts);
    },
    syncOutlet(outlet) {
      const observations = outlet.observations();
      if (observations.length < consumed) consumed = 0;
      if (!enabled) {
        consumed = observations.length;
        return 0;
      }
      let applied = 0;
      for (let k = consumed; k < observations.length; k++) {
        exchange(observations[k].contacts);
        applied++;
      }
      consumed = observations.length;
      return applied;
    },
    advanceReactionDiffusion(steps) {
      if (!Number.isInteger(steps) || steps < 0) {
        throw new Error(`createClothContactPrint: steps must be a non-negative integer (got ${steps})`);
      }
      if (!enabled) return;
      for (let s = 0; s < steps; s++) {
        if (diffusionRate > 0) {
          const delta = new Float64Array(count);
          for (let a = 0; a < count; a++) {
            if (degree[a] === 0) continue;
            const sumA = diffusionRate * degree[a];
            let acc = 0;
            for (const b of adjacency[a]) {
              const w = diffusionRate / Math.max(1, sumA, diffusionRate * degree[b]);
              acc += w * (concentration[b] - concentration[a]);
            }
            delta[a] = acc;
          }
          for (let i = 0; i < count; i++) concentration[i] += delta[i];
        }
        if (reactionRate > 0) {
          for (let i = 0; i < count; i++) {
            const c = concentration[i];
            concentration[i] = c + reactionRate * c * (1 - c);
          }
        }
      }
    },
    reset() {
      concentration.fill(0);
      consumed = 0;
    },
  };
}
