/**
 * Same-system spawn (SPAWN), stage 2: the frame drive.
 *
 * Stage 1 (lib/gpgpuSpawnKin.ts) is the deterministic
 * planner: given the matched parents, their states and the
 * pool's death set, it plans births into free slots. This
 * module is the drive core that feeds it from the frame's
 * readbacks and turns the plan into the birth supply the
 * sim passes consume:
 *
 *   - Deaths: between two drive cycles a slot whose age
 *     (the position texture's w channel) dropped sharply
 *     has died and re-entered through the shared respawn
 *     block — kill conditions, collision kills and plain
 *     age-outs all end there. Those slots are the birth
 *     supply (the placement sheet's fixed rule: reuse comes
 *     from dead particles; a full pool births nothing).
 *   - Triggers: a parent whose live-rule spawn pulse
 *     (REP mask bit 13, LIVE_RULE_SPAWN_BIT) stands in the
 *     readback asks for the per-trigger count of children.
 *   - Supply: the plan's births are packed into two RGBA
 *     arrays the runtime uploads as data textures — birth
 *     position (xyz + generation + 1; 0 in w means no
 *     birth) and birth velocity (xyz + a 1.0 flag). The
 *     position pass respawns a flagged slot at the birth
 *     position; the velocity pass hands it the birth
 *     velocity on the same step. The runtime clears the
 *     supply after that one step, so a birth applies once.
 *
 * The core is pure: readback arrays in, plan and supply
 * arrays out, no GPU and no wall clock. Identical readback
 * sequences on an identical initial state produce
 * identical supplies (the planner's determinism, carried
 * through the drive: the per-cycle seed mixes the scene
 * seed with the cycle counter only).
 *
 * Route scope: the drive stands on the WebGL route, where
 * the REP and the position/velocity passes live; the
 * runtime gates it on the route and on the REP's presence,
 * with the same suppression discipline as the rule spawn
 * gate. While gpgpuSpawnKinEnabled is off (the default)
 * nothing here runs and no variant stands.
 */

import type { ParticleConfig } from '../types';
import {
  SpawnKinPlanner,
  resolveSpawnKinCaps,
  spawnKinActive,
  type SpawnKinParentState,
  type SpawnKinPlan,
} from './gpgpuSpawnKin';
import { LIVE_RULE_SPAWN_BIT } from './gpgpuParticleRulesLive';
import { spawnCollideQualifies, type SpawnCollideColliderSlice } from './gpgpuSpawnCollide';

export type SpawnKinDriveConfigSlice = Pick<ParticleConfig,
  'gpgpuSpawnKinEnabled' | 'gpgpuSpawnKinMaxTotal' | 'gpgpuSpawnKinPerTrigger' | 'gpgpuSpawnKinMaxGeneration' | 'gpgpuSpawnKinOnDeath' | 'gpgpuSpawnKinOnCollision' | 'gpgpuBounceRadius' | 'gpgpuSdfEnabled' | 'gpgpuSdfShape' | 'gpgpuSdfX' | 'gpgpuSdfY' | 'gpgpuSdfZ' | 'gpgpuSdfSize' | 'gpgpuSeed' | 'gpgpuAgeMax'>;

/** Frames between two drive cycles while the drive stands.
 *  The readbacks are the cost being throttled; the value is
 *  an internal constant (stage 2 adds no keys). */
export const SPAWN_KIN_DRIVE_CADENCE = 4;

/** An age drop larger than this (seconds of age) between
 *  two cycles reads as a death + respawn, not as ageing. */
export const SPAWN_KIN_DEATH_AGE_DROP = 0.5;

/** S2-22: the death threshold scales with the age span —
 *  a quarter of it, capped at the legacy constant. At the
 *  default span (8) the cap binds and the behaviour is
 *  exactly the legacy one; below a span of 2 the scaled
 *  threshold keeps the detection reachable at all. A
 *  non-positive or non-finite span falls back to the
 *  legacy constant. */
export function spawnKinDeathAgeDrop(ageMax: number): number {
  if (!Number.isFinite(ageMax) || ageMax <= 0) return SPAWN_KIN_DEATH_AGE_DROP;
  return Math.min(SPAWN_KIN_DEATH_AGE_DROP, ageMax / 4);
}

export interface SpawnKinDriveState {
  readonly capacity: number;
  readonly planner: SpawnKinPlanner;
  /** Age per slot at the previous cycle (-1: no baseline). */
  readonly prevAges: Float32Array;
  /** Position / velocity per slot at the previous cycle
   *  (SPAWN-S3: a death's parent state is the last state
   *  observed alive, from these arrays). */
  readonly prevPos: Float32Array;
  readonly prevVel: Float32Array;
  /** Slots birthed by the previous cycle: their age wrap
   *  at the next cycle is the birth itself, not a death. */
  justBorn: Set<number>;
  /** HOTSPOT-18: the per-cycle birth supply arrays, held
   *  as state scratch. Each cycle zeroes and re-packs
   *  these same two arrays instead of allocating fresh
   *  ones, so a cycle with no births allocates nothing.
   *  A cycle result's birth arrays ARE these arrays: they
   *  stay valid only until the next cycle runs, and the
   *  one product caller copies them into the supply
   *  textures' data in the same step it receives them. */
  readonly birthPosScratch: Float32Array;
  readonly birthVelScratch: Float32Array;
  cycle: number;
}

export function createSpawnKinDriveState(
  capacity: number,
  initiallyAlive: Iterable<number>,
): SpawnKinDriveState {
  const cap = Math.max(0, Math.floor(capacity));
  const prevAges = new Float32Array(cap).fill(-1);
  return {
    capacity: cap,
    planner: new SpawnKinPlanner(cap, initiallyAlive),
    prevAges,
    prevPos: new Float32Array(cap * 4),
    prevVel: new Float32Array(cap * 4),
    justBorn: new Set(),
    birthPosScratch: new Float32Array(cap * 4),
    birthVelScratch: new Float32Array(cap * 4),
    cycle: 0,
  };
}

/** The readbacks one cycle consumes, each RGBA per pool
 *  index (stride 4): the REP output (the mask rides .r),
 *  the position texture (age rides .w) and the velocity
 *  texture, all from the same completed step. */
export interface SpawnKinDriveReadback {
  rep: ArrayLike<number>;
  pos: ArrayLike<number>;
  vel: ArrayLike<number>;
}

export interface SpawnKinDriveCycleResult {
  plan: SpawnKinPlan;
  /** Slots noted dead this cycle (the birth supply). */
  deaths: number[];
  /** RGBA per index: birth position xyz, w = generation
   *  + 1 (0 = no birth this cycle). HOTSPOT-18: this is
   *  the drive state's scratch array — its contents are
   *  overwritten by the next cycle, so a caller that
   *  needs them beyond the current step must copy them
   *  (the runtime does, via `.set(...)` into the supply
   *  data, in the same step). */
  birthPosData: Float32Array;
  /** RGBA per index: birth velocity xyz, w = 1 on a
   *  birth (0 = no birth this cycle). Same scratch
   *  ownership as birthPosData. */
  birthVelData: Float32Array;
}

/** The per-cycle seed: the scene seed mixed with the
 *  cycle counter, so consecutive cycles draw different
 *  burst hashes while the whole sequence stays a pure
 *  function of the inputs. */
export function spawnKinCycleSeed(sceneSeed: number, cycle: number): number {
  return ((sceneSeed >>> 0) ^ Math.imul((cycle + 1) >>> 0, 0x9e3779b9)) >>> 0;
}

/**
 * Run one drive cycle. Returns null while the mechanism
 * is off (the caller then uploads nothing and no variant
 * stands). Deaths are noted before planning, so a slot
 * freed this cycle can supply this cycle's births.
 */
export function runSpawnKinDriveCycle(
  state: SpawnKinDriveState,
  config: SpawnKinDriveConfigSlice,
  readback: SpawnKinDriveReadback,
): SpawnKinDriveCycleResult | null {
  if (!spawnKinActive(config)) return null;
  const caps = resolveSpawnKinCaps(config);
  const { capacity, planner } = state;
  const { rep, pos, vel } = readback;

  // Deaths: an age that fell by more than the drop
  // threshold since the previous cycle means the particle
  // died and respawned in between. Slots birthed by the
  // previous cycle are exempt for one cycle — their wrap
  // is the birth itself.
  const deaths: number[] = [];
  for (let i = 0; i < capacity; i++) {
    const age = pos[i * 4 + 3];
    const prev = state.prevAges[i];
    if (prev >= 0 && !state.justBorn.has(i) && age < prev - spawnKinDeathAgeDrop(config.gpgpuAgeMax)) {
      deaths.push(i);
    }
  }
  if (deaths.length > 0) planner.noteDeaths(deaths);
  state.justBorn.clear();

  // SPAWN-S3: with the death trigger on, each observed
  // death is also a trigger — the dead particle is the
  // parent, with the state it was last observed alive in
  // (the previous cycle's readback). Death children are
  // planned FIRST (first claim on the slots the deaths
  // freed), one planner call per parent: a birth can land
  // on a later death parent's slot and overwrite its
  // generation record, so each parent's generation is
  // restored from the snapshot taken here before its own
  // call. The planner itself is unchanged.
  const seed = spawnKinCycleSeed(config.gpgpuSeed ?? 0, state.cycle);
  // Per-parent planning (the SPAWN-S3 discipline, shared by
  // the death and collision groups): one planner call per
  // parent, with the parent's generation restored from the
  // snapshot taken here before its own call.
  const planPerParent = (parents: number[]): SpawnKinPlan => {
    const gens = new Map<number, number>();
    for (const i of parents) gens.set(i, planner.generationOf(i));
    const acc: SpawnKinPlan = { births: [], unborn: 0, cappedTotal: 0, cappedPerTrigger: 0, cappedGeneration: 0 };
    for (const i of parents) {
      planner.generations[i] = gens.get(i) ?? 0;
      const o = i * 4;
      const parentStates = new Map<number, SpawnKinParentState>([[i, {
        position: [state.prevPos[o], state.prevPos[o + 1], state.prevPos[o + 2]],
        velocity: [state.prevVel[o], state.prevVel[o + 1], state.prevVel[o + 2]],
      }]]);
      const one = planner.planBirths([{ parentIndex: i, count: caps.perTrigger }], parentStates, caps, seed);
      acc.births.push(...one.births);
      acc.unborn += one.unborn;
      acc.cappedTotal += one.cappedTotal;
      acc.cappedPerTrigger += one.cappedPerTrigger;
      acc.cappedGeneration += one.cappedGeneration;
    }
    return acc;
  };
  // SPAWN-COLLIDE: deaths are attributed before planning.
  // A death whose last live state was a hard impact
  // (lib/gpgpuSpawnCollide.ts) belongs to the collision
  // group, which is planned FIRST and exclusively — with
  // both toggles on, a collision death is never planned
  // twice. The remaining deaths belong to the SPAWN-S3
  // death group.
  const collideDeaths: number[] = [];
  const plainDeaths: number[] = [];
  if (config.gpgpuSpawnKinOnCollision === true && deaths.length > 0) {
    const colliders: SpawnCollideColliderSlice = {
      bounceRadius: config.gpgpuBounceRadius ?? 0,
      sdfEnabled: config.gpgpuSdfEnabled === true,
      sdfShape: config.gpgpuSdfShape ?? 'sphere',
      sdfCenter: [config.gpgpuSdfX ?? 0, config.gpgpuSdfY ?? 0, config.gpgpuSdfZ ?? 0],
      sdfSize: config.gpgpuSdfSize ?? 0,
    };
    for (const i of deaths) {
      const o = i * 4;
      const qualifies = spawnCollideQualifies(
        [state.prevPos[o], state.prevPos[o + 1], state.prevPos[o + 2]],
        [state.prevVel[o], state.prevVel[o + 1], state.prevVel[o + 2]],
        colliders,
      );
      (qualifies ? collideDeaths : plainDeaths).push(i);
    }
  } else {
    plainDeaths.push(...deaths);
  }
  const collidePlan: SpawnKinPlan | null = collideDeaths.length > 0 ? planPerParent(collideDeaths) : null;
  const deathPlan: SpawnKinPlan | null = config.gpgpuSpawnKinOnDeath === true && plainDeaths.length > 0
    ? planPerParent(plainDeaths)
    : null;

  // Triggers: the REP spawn pulse (bit 13 of the mask in
  // .r). Each matched parent asks for the per-trigger
  // count; the planner applies the caps.
  const triggers: { parentIndex: number; count: number }[] = [];
  const parentStates = new Map<number, SpawnKinParentState>();
  for (let i = 0; i < capacity; i++) {
    const mask = rep[i * 4];
    if (Math.floor(mask / LIVE_RULE_SPAWN_BIT) % 2 === 1) {
      triggers.push({ parentIndex: i, count: caps.perTrigger });
      parentStates.set(i, {
        position: [pos[i * 4], pos[i * 4 + 1], pos[i * 4 + 2]],
        velocity: [vel[i * 4], vel[i * 4 + 1], vel[i * 4 + 2]],
      });
    }
  }

  const pulsePlan = planner.planBirths(triggers, parentStates, caps, seed);
  const plan: SpawnKinPlan = [collidePlan, deathPlan, pulsePlan]
    .filter((p): p is SpawnKinPlan => p !== null)
    .reduce<SpawnKinPlan>((acc, p) => ({
      births: [...acc.births, ...p.births],
      unborn: acc.unborn + p.unborn,
      cappedTotal: acc.cappedTotal + p.cappedTotal,
      cappedPerTrigger: acc.cappedPerTrigger + p.cappedPerTrigger,
      cappedGeneration: acc.cappedGeneration + p.cappedGeneration,
    }), { births: [], unborn: 0, cappedTotal: 0, cappedPerTrigger: 0, cappedGeneration: 0 });

  // Pack the supply and remember the birthed slots (their
  // next age wrap is the birth, not a death). HOTSPOT-18:
  // pack into the state's scratch pair (zeroed first, so
  // a slot with no birth this cycle reads 0 exactly as a
  // fresh array did) instead of allocating two fresh
  // arrays per cycle.
  const birthPosData = state.birthPosScratch;
  const birthVelData = state.birthVelScratch;
  birthPosData.fill(0);
  birthVelData.fill(0);
  for (const birth of plan.births) {
    const o = birth.slot * 4;
    birthPosData[o] = birth.position[0];
    birthPosData[o + 1] = birth.position[1];
    birthPosData[o + 2] = birth.position[2];
    birthPosData[o + 3] = birth.generation + 1;
    birthVelData[o] = birth.velocity[0];
    birthVelData[o + 1] = birth.velocity[1];
    birthVelData[o + 2] = birth.velocity[2];
    birthVelData[o + 3] = 1;
    state.justBorn.add(birth.slot);
  }

  // The baselines for the next cycle (age + the last
  // observed alive state).
  for (let i = 0; i < capacity; i++) state.prevAges[i] = pos[i * 4 + 3];
  for (let i = 0; i < capacity * 4; i++) {
    state.prevPos[i] = pos[i];
    state.prevVel[i] = vel[i];
  }
  state.cycle += 1;

  return { plan, deaths, birthPosData, birthVelData };
}
