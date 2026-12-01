/**
 * Same-system spawn (SPAWN): particles of the main pool
 * give birth to children IN THE SAME POOL — full particles
 * under the same rules, forces and draw as their parents.
 * This coexists with, and does not replace, the two older
 * consumptions of the live rules' spawn pulse: the aux
 * layer's ruleSpawn (children leave the pool) and the rule
 * spawn gate (a matched particle respawns ITSELF in place).
 *
 * This module is the mechanism's planning stage — the
 * deterministic core the frame drive consumes:
 *
 *   - Slot supply is the foundation free list
 *     (lib/freeList.ts, GpuFreeList — the Ki-2 semantics):
 *     births take PARKED (dead / unreleased) slots in its
 *     fixed order. A full pool yields NO birth — the sheet's
 *     fixed rule: never displace a living particle to make
 *     room. Unborn requests are counted and returned, never
 *     silently dropped.
 *   - Caps (all authored, all hard): the per-scene total
 *     of births, the per-trigger child count, and the
 *     generation depth (a child's generation is its
 *     parent's + 1; initial particles are generation 0).
 *     Every stop is counted by its cause.
 *   - The trigger is the live rules' spawn pulse: the
 *     caller hands the planner the matched parents (index
 *     + requested count, in any order — planning sorts by
 *     parent index, so the plan is a pure function of the
 *     trigger SET, the pool state and the seed).
 *   - The child's birth state: the parent's position, and
 *     a velocity of the parent's velocity plus the shared
 *     burst distribution (lib/auxRuleSpawn.ts
 *     auxRuleSpawnVelocity — the aux inheritance form),
 *     driven by this module's deterministic hash of
 *     (seed, parent, ordinal). Age starts at 0.
 *
 * The frame drive (REP readback cadence, birth-state
 * upload, the position pass's respawn override) is the
 * follow-on wiring stage; nothing here touches a texture.
 */

import type { ParticleConfig } from '../types';
import { auxRuleSpawnVelocity } from './auxRuleSpawn';
import { GpuFreeList } from './freeList';

export type SpawnKinConfigSlice = Pick<ParticleConfig,
  'gpgpuSpawnKinEnabled' | 'gpgpuSpawnKinMaxTotal' | 'gpgpuSpawnKinPerTrigger' | 'gpgpuSpawnKinMaxGeneration'>;

export function clampSpawnKinMaxTotal(v: number): number {
  return Math.round(Math.min(1_000_000, Math.max(0, Number.isFinite(v) ? v : 0)));
}
export function clampSpawnKinPerTrigger(v: number): number {
  return Math.round(Math.min(64, Math.max(1, Number.isFinite(v) ? v : 1)));
}
export function clampSpawnKinMaxGeneration(v: number): number {
  return Math.round(Math.min(16, Math.max(0, Number.isFinite(v) ? v : 0)));
}

/** The variant predicate: the mechanism stands only while
 *  enabled with a positive total cap. Off (the default)
 *  every consumer stays on the legacy path. */
export function spawnKinActive(config: SpawnKinConfigSlice): boolean {
  return config.gpgpuSpawnKinEnabled === true && clampSpawnKinMaxTotal(config.gpgpuSpawnKinMaxTotal ?? 0) > 0;
}

/** Deterministic hash in [0, 1) over (seed, parent,
 *  ordinal, salt) — splitmix32 finalisation over the
 *  mixed inputs. No Math.random, no wall clock. */
export function spawnKinHash01(seed: number, parentIndex: number, ordinal: number, salt: number): number {
  let h = (seed >>> 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (parentIndex >>> 0), 0x85ebca6b);
  h = Math.imul(h ^ (ordinal >>> 0), 0xc2b2ae35);
  h = Math.imul(h ^ (salt >>> 0), 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** The child's velocity: the parent's velocity plus the
 *  shared burst (the aux inheritance form), the burst
 *  speed being the parent's speed (1 while the parent is
 *  stationary, so children still separate). */
export function composeSpawnKinChildVelocity(
  parentVelocity: readonly [number, number, number],
  h3: readonly [number, number, number],
  hA: number,
): [number, number, number] {
  const parentSpeed = Math.hypot(parentVelocity[0], parentVelocity[1], parentVelocity[2]);
  const burst = auxRuleSpawnVelocity(h3, hA, parentSpeed > 0 ? parentSpeed : 1);
  return [
    parentVelocity[0] + burst[0],
    parentVelocity[1] + burst[1],
    parentVelocity[2] + burst[2],
  ];
}

export interface SpawnKinTrigger {
  /** The matched parent's pool index. */
  parentIndex: number;
  /** Children requested for this trigger (before caps). */
  count: number;
}

export interface SpawnKinParentState {
  position: readonly [number, number, number];
  velocity: readonly [number, number, number];
}

export interface SpawnKinBirth {
  /** The pool slot the child occupies. */
  slot: number;
  parentIndex: number;
  /** The child's generation (the parent's + 1). */
  generation: number;
  position: [number, number, number];
  velocity: [number, number, number];
}

export interface SpawnKinPlan {
  births: SpawnKinBirth[];
  /** Requests that found no free slot (the pool was full)
   *  — reported, never silently dropped. */
  unborn: number;
  /** Requests stopped by the per-scene total cap. */
  cappedTotal: number;
  /** Requests beyond the per-trigger cap. */
  cappedPerTrigger: number;
  /** Requests stopped by the generation depth cap. */
  cappedGeneration: number;
}

export interface SpawnKinCaps {
  maxTotal: number;
  perTrigger: number;
  maxGeneration: number;
}

export function resolveSpawnKinCaps(config: SpawnKinConfigSlice): SpawnKinCaps {
  return {
    maxTotal: clampSpawnKinMaxTotal(config.gpgpuSpawnKinMaxTotal ?? 0),
    perTrigger: clampSpawnKinPerTrigger(config.gpgpuSpawnKinPerTrigger ?? 1),
    maxGeneration: clampSpawnKinMaxGeneration(config.gpgpuSpawnKinMaxGeneration ?? 0),
  };
}

/**
 * The planner: owns the free list and the per-slot
 * particle generations across frames. Construct with the
 * pool's capacity and the initially-alive slot set (the
 * baked pool); feed deaths through noteDeaths as the
 * frame drive observes them; plan births per trigger set.
 * Identical sequences of deaths and trigger sets on an
 * identical initial state produce identical plans.
 */
export class SpawnKinPlanner {
  readonly capacity: number;
  private readonly freeList: GpuFreeList;
  /** Particle generation per slot (meaningful while the
   *  slot is alive). Initial particles are generation 0. */
  readonly generations: Uint16Array;
  private bornTotal = 0;

  constructor(capacity: number, initiallyAlive: Iterable<number>, gateValues?: ArrayLike<number>) {
    this.capacity = Math.max(0, Math.floor(capacity));
    this.freeList = new GpuFreeList(this.capacity, gateValues ? { gateValues } : undefined);
    this.generations = new Uint16Array(this.capacity);
    this.freeList.syncAliveSet(Int32Array.from(initiallyAlive));
  }

  get totalBorn(): number {
    return this.bornTotal;
  }

  get aliveCount(): number {
    return this.freeList.aliveCount;
  }

  get freeCount(): number {
    return this.freeList.freeCount;
  }

  generationOf(slot: number): number {
    return this.generations[slot] ?? 0;
  }

  /** Free the slots whose particles died (dead slots are
   *  the birth supply, reused first). Unknown or already
   *  free indices are ignored by the free list's handle
   *  discipline. */
  noteDeaths(indices: Iterable<number>): void {
    for (const index of indices) {
      const handle = this.freeList.handleForIndex(index);
      if (handle) this.freeList.despawn(handle);
    }
  }

  /**
   * Plan one trigger set. Triggers are processed in
   * ascending parent index (duplicates merge), each
   * clamped to the per-trigger cap; every requested child
   * then meets, in order: the generation cap, the total
   * cap, and the free list. Committed births occupy their
   * slots immediately, so later triggers in the same set
   * see the reduced supply.
   */
  planBirths(
    triggers: readonly SpawnKinTrigger[],
    parentStates: ReadonlyMap<number, SpawnKinParentState>,
    caps: SpawnKinCaps,
    seed: number,
  ): SpawnKinPlan {
    const plan: SpawnKinPlan = { births: [], unborn: 0, cappedTotal: 0, cappedPerTrigger: 0, cappedGeneration: 0 };
    const merged = new Map<number, number>();
    for (const t of triggers) {
      if (!Number.isFinite(t.parentIndex) || !Number.isFinite(t.count)) continue;
      const parentIndex = Math.floor(t.parentIndex);
      if (parentIndex < 0 || parentIndex >= this.capacity) continue;
      merged.set(parentIndex, (merged.get(parentIndex) ?? 0) + Math.max(0, Math.floor(t.count)));
    }
    const ordered = [...merged.entries()].sort((a, b) => a[0] - b[0]);
    for (const [parentIndex, requested] of ordered) {
      const parent = parentStates.get(parentIndex);
      if (!parent) continue;
      const wanted = Math.min(requested, caps.perTrigger);
      plan.cappedPerTrigger += requested - wanted;
      const childGeneration = this.generations[parentIndex] + 1;
      for (let ordinal = 0; ordinal < wanted; ordinal++) {
        if (childGeneration > caps.maxGeneration) {
          plan.cappedGeneration += 1;
          continue;
        }
        if (this.bornTotal >= caps.maxTotal) {
          plan.cappedTotal += 1;
          continue;
        }
        const handle = this.freeList.spawn();
        if (!handle) {
          plan.unborn += 1;
          continue;
        }
        const h3: [number, number, number] = [
          spawnKinHash01(seed, parentIndex, ordinal, 11) - 0.5,
          spawnKinHash01(seed, parentIndex, ordinal, 23) - 0.5,
          spawnKinHash01(seed, parentIndex, ordinal, 37) - 0.5,
        ];
        const hA = spawnKinHash01(seed, parentIndex, ordinal, 53);
        this.generations[handle.index] = childGeneration;
        this.bornTotal += 1;
        plan.births.push({
          slot: handle.index,
          parentIndex,
          generation: childGeneration,
          position: [parent.position[0], parent.position[1], parent.position[2]],
          velocity: composeSpawnKinChildVelocity(parent.velocity, h3, hA),
        });
      }
    }
    return plan;
  }
}
