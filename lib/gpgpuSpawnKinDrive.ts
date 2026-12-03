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

export type SpawnKinDriveConfigSlice = Pick<ParticleConfig,
  'gpgpuSpawnKinEnabled' | 'gpgpuSpawnKinMaxTotal' | 'gpgpuSpawnKinPerTrigger' | 'gpgpuSpawnKinMaxGeneration' | 'gpgpuSeed'>;

/** Frames between two drive cycles while the drive stands.
 *  The readbacks are the cost being throttled; the value is
 *  an internal constant (stage 2 adds no keys). */
export const SPAWN_KIN_DRIVE_CADENCE = 4;

/** An age drop larger than this (seconds of age) between
 *  two cycles reads as a death + respawn, not as ageing. */
export const SPAWN_KIN_DEATH_AGE_DROP = 0.5;

export interface SpawnKinDriveState {
  readonly capacity: number;
  readonly planner: SpawnKinPlanner;
  /** Age per slot at the previous cycle (-1: no baseline). */
  readonly prevAges: Float32Array;
  /** Slots birthed by the previous cycle: their age wrap
   *  at the next cycle is the birth itself, not a death. */
  justBorn: Set<number>;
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
    justBorn: new Set(),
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
   *  + 1 (0 = no birth this cycle). */
  birthPosData: Float32Array;
  /** RGBA per index: birth velocity xyz, w = 1 on a
   *  birth (0 = no birth this cycle). */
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
    if (prev >= 0 && !state.justBorn.has(i) && age < prev - SPAWN_KIN_DEATH_AGE_DROP) {
      deaths.push(i);
    }
  }
  if (deaths.length > 0) planner.noteDeaths(deaths);
  state.justBorn.clear();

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

  const plan = planner.planBirths(
    triggers,
    parentStates,
    caps,
    spawnKinCycleSeed(config.gpgpuSeed ?? 0, state.cycle),
  );

  // Pack the supply and remember the birthed slots (their
  // next age wrap is the birth, not a death).
  const birthPosData = new Float32Array(capacity * 4);
  const birthVelData = new Float32Array(capacity * 4);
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

  // The age baseline for the next cycle.
  for (let i = 0; i < capacity; i++) state.prevAges[i] = pos[i * 4 + 3];
  state.cycle += 1;

  return { plan, deaths, birthPosData, birthVelData };
}
