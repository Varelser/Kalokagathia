/**
 * particleSleeping.ts — Ki-10 particle Sleeping core (isolated).
 *
 * CPU-side sleep state machine for SPH particles, built WITHOUT
 * touching the product tree. It is a deliberate transplant of the
 * product's rigid-body sleeping design
 * (`lib/rigidBodies.ts`, verified in the product tree):
 *
 *   - constants:  SLEEP_LIN_SPEED = 2.5, SLEEP_ANG_SPEED = 0.2,
 *                 SLEEP_DELAY = 0.5 s, WAKE_DELTA_V = 2.5
 *   - updateSleep: an awake body whose linear AND angular speed
 *                 stay below the thresholds accumulates
 *                 sleepTimer += h; at >= SLEEP_DELAY it sleeps
 *                 and its velocities are zeroed. Any step above
 *                 a threshold resets the timer to 0.
 *   - wakeBody:   sleeping = false, sleepTimer = 0 (idempotent).
 *   - activation paths in the rigid solver:
 *       (a) wake-by-force — a sleeping body whose sampled
 *           |externalAccel| >= externalWakeThreshold wakes BEFORE
 *           integration, so the force acts in the same substep.
 *           The threshold is inert at 0 / absent.
 *       (b) impact — a collision that WOULD change a sleeper's
 *           velocity by more than WAKE_DELTA_V (strictly greater)
 *           wakes it. The test uses the would-be delta-v, because
 *           a sleeper counts as infinite mass and receives zero.
 *       (c) structural — bond breaks / joint events wake partners.
 *       (d) support loss — a connected component of sleepers with
 *           nothing supporting it wakes as a whole.
 *   - sleeping bodies are skipped by the integrator and count as
 *     infinite mass in contacts.
 *
 * Particle adaptation (this module):
 *   - Particles have no angular velocity, so the calm test is the
 *     linear speed alone (the rigid ANG condition drops out).
 *   - The rigid thresholds are kept as DEFAULTS only. Rigid
 *     bodies and SPH particles live at different scales (the
 *     product SPH radius default is 40 world units), so the
 *     thresholds are configuration, and calibration against real
 *     SPH scenes is listed as remaining work in the README. No
 *     claim is made that 2.5 is the right particle value.
 *     (After the scene ladder ran, the C-group C7 key-ification
 *     made sleepSpeed a registry key on the product side —
 *     gpgpuParticleSleepSpeed, default 2.5. This core's default
 *     mirrors the key default and stays the semantic reference;
 *     the other thresholds remain internal defaults here.)
 *   - Wake conditions, per the lane-2 design
 *     (foundation-closing/lane2-coupling-pipeline.md, Ki-10):
 *       (1) external force field: |externalAccel| >= wakeAccel
 *           (rigid path (a), inert when wakeAccel <= 0);
 *       (2) neighbour disturbance: an AWAKE neighbour whose speed
 *           reaches neighbourWakeSpeed, or an explicit impulse
 *           event with deltaV > wakeDeltaV (rigid path (b));
 *       (3) boundary change: a caller-supplied boundary version
 *           counter; when it changes, every sleeper wakes
 *           (conservative particle analogue of rigid path (c) —
 *           a moved wall / collider can invalidate any sleeper);
 *       (4) support loss: a sleeper with NO neighbours at all in
 *           the supplied neighbour list wakes (particle analogue
 *           of rigid path (d): nothing is holding it up, so it
 *           must not hang in the air asleep). Only evaluated when
 *           a neighbour list is supplied.
 *   - Neighbours are supplied by the caller in CSR form
 *     (offsets/indices), exactly what a grid neighbour search
 *     produces; this module never builds the grid.
 *
 * Skip management (the point of sleeping):
 *   The manager maintains an integrate mask and a compact awake
 *   index list. A sleeping particle is excluded from both, which
 *   is what a CPU integrator loop consumes here, and what a GPU
 *   integration later consumes as an alive list feeding indirect
 *   dispatch (Ki-2). Sleeping particles' positions are never
 *   written by this module, and on falling asleep the velocity
 *   is zeroed (rigid behaviour), so a sleeper cannot drift.
 *
 * State storage is typed arrays (sleeping: Uint8, sleepTimer:
 * Float32) so the layout mirrors what a WGSL storage buffer /
 * attribute slot would carry on product integration.
 *
 * Determinism: no Math.random, no wall clock. Identical inputs
 * give identical state transitions.
 */

export interface ParticleSleepConfig {
  /** Calm threshold: speed strictly below this accumulates sleep time. Default 2.5 (rigid SLEEP_LIN_SPEED). On the product (WGSL) side this threshold is key-driven (registry key gpgpuParticleSleepSpeed, default 2.5 = this default) since the C-group C7 key-ification; this core stays the semantic reference and its default mirrors the key default. */
  sleepSpeed: number;
  /** Seconds of sustained calm before sleeping. Default 0.5 (rigid SLEEP_DELAY). */
  sleepDelay: number;
  /** Impulse wake: an impulse event with deltaV strictly greater than this wakes a sleeper. Default 2.5 (rigid WAKE_DELTA_V). */
  wakeDeltaV: number;
  /** Wake-by-force: |externalAccel| >= this wakes a sleeper before the step. <= 0 disables (rigid: inert at 0/absent). Default 0. */
  wakeAccel: number;
  /** Neighbour wake: an awake neighbour with speed >= this wakes a sleeper. Default: same as sleepSpeed's counterpart — set explicitly; default 2.5. */
  neighbourWakeSpeed: number;
  /** Zero the velocity when a particle falls asleep (rigid behaviour). Default true. */
  zeroVelocityOnSleep: boolean;
}

export const DEFAULT_PARTICLE_SLEEP_CONFIG: ParticleSleepConfig = {
  sleepSpeed: 2.5,
  sleepDelay: 0.5,
  wakeDeltaV: 2.5,
  wakeAccel: 0,
  neighbourWakeSpeed: 2.5,
  zeroVelocityOnSleep: true,
};

/** CSR neighbour list: neighbours of particle i are
 *  indices[offsets[i] .. offsets[i+1]). offsets has count+1 entries. */
export interface NeighbourList {
  offsets: ArrayLike<number>;
  indices: ArrayLike<number>;
}

/** An impulse that a collision / coupling pass computed for a
 *  particle this step. deltaV is the WOULD-BE velocity change
 *  (rigid path (b) semantics: a sleeper receives zero until it
 *  wakes, so the test must use the hypothetical value). */
export interface ImpulseEvent {
  index: number;
  deltaV: number;
}

export interface ParticleSleepStepInput {
  /** Step length in seconds (> 0). */
  dt: number;
  /** Particle velocities, count*3. Read for the calm / neighbour
   *  tests; written ONLY to zero a particle that falls asleep
   *  (when zeroVelocityOnSleep is on). */
  velocities: Float32Array;
  /** Optional external acceleration field, count*3 (wake-by-force). */
  externalAccel?: Float32Array | null;
  /** Optional CSR neighbour list (neighbour wake + support loss). */
  neighbours?: NeighbourList | null;
  /** Optional impulse events from a collision / coupling pass. */
  impulses?: readonly ImpulseEvent[] | null;
  /** Optional boundary version counter (colliders / domain).
   *  When it differs from the previous step's value, all sleepers
   *  wake. Omit to disable boundary waking. */
  boundaryVersion?: number;
}

export interface ParticleSleepStepResult {
  woke: number;
  fellAsleep: number;
  sleepingCount: number;
  awakeCount: number;
}

export class ParticleSleepManager {
  readonly count: number;
  readonly config: ParticleSleepConfig;
  /** 1 = sleeping, 0 = awake. */
  readonly sleeping: Uint8Array;
  /** Seconds of sustained calm accumulated while awake. */
  readonly sleepTimer: Float32Array;
  /** 1 = integrate this particle, 0 = skip (sleeping). */
  readonly integrateMask: Uint8Array;
  private awakeList: Int32Array;
  private awakeListLength: number;
  private lastBoundaryVersion: number | null;
  /** Cumulative transition counters (diagnostics / tests). */
  totalWakes: number;
  totalSleeps: number;

  constructor(count: number, config?: Partial<ParticleSleepConfig>) {
    if (!Number.isInteger(count) || count < 0) throw new Error(`invalid particle count: ${count}`);
    this.count = count;
    this.config = { ...DEFAULT_PARTICLE_SLEEP_CONFIG, ...(config ?? {}) };
    this.sleeping = new Uint8Array(count);
    this.sleepTimer = new Float32Array(count);
    this.integrateMask = new Uint8Array(count).fill(1);
    this.awakeList = new Int32Array(count);
    this.awakeListLength = count;
    for (let i = 0; i < count; i++) this.awakeList[i] = i;
    this.lastBoundaryVersion = null;
    this.totalWakes = 0;
    this.totalSleeps = 0;
  }

  isSleeping(index: number): boolean {
    return this.sleeping[index] === 1;
  }

  get sleepingCount(): number {
    return this.count - this.awakeListLength;
  }

  get awakeCount(): number {
    return this.awakeListLength;
  }

  /** Compact list of awake (to-be-integrated) particle indices.
   *  The returned array is the internal buffer; only the first
   *  `awakeCount` entries are valid. This is the CPU analogue of
   *  the alive list that Ki-2's indirect dispatch will consume. */
  collectAwakeIndices(): Int32Array {
    return this.awakeList;
  }

  /** Rigid wakeBody: idempotent, resets the calm timer. */
  wake(index: number): boolean {
    if (this.sleeping[index] !== 1) return false;
    this.sleeping[index] = 0;
    this.sleepTimer[index] = 0;
    this.integrateMask[index] = 1;
    this.totalWakes++;
    this.rebuildAwakeList();
    return true;
  }

  wakeAll(): number {
    let n = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.sleeping[i] === 1) {
        this.sleeping[i] = 0;
        this.sleepTimer[i] = 0;
        this.integrateMask[i] = 1;
        n++;
      }
    }
    if (n > 0) {
      this.totalWakes += n;
      this.rebuildAwakeList();
    }
    return n;
  }

  /** Wake every sleeper within `radius` of `center` in the given
   *  positions array (count*3). The localised-disturbance entry
   *  point: a splash / impact wakes its area, nothing else. */
  wakeInRadius(positions: ArrayLike<number>, center: readonly [number, number, number], radius: number): number {
    const r2 = radius * radius;
    let n = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.sleeping[i] !== 1) continue;
      const dx = positions[i * 3] - center[0];
      const dy = positions[i * 3 + 1] - center[1];
      const dz = positions[i * 3 + 2] - center[2];
      if (dx * dx + dy * dy + dz * dz <= r2) {
        this.sleeping[i] = 0;
        this.sleepTimer[i] = 0;
        this.integrateMask[i] = 1;
        n++;
      }
    }
    if (n > 0) {
      this.totalWakes += n;
      this.rebuildAwakeList();
    }
    return n;
  }

  /** Force a particle asleep immediately (spawn / bake restore).
   *  Does not touch velocities; the caller owns them. */
  forceSleep(index: number): void {
    if (this.sleeping[index] === 1) return;
    this.sleeping[index] = 1;
    this.sleepTimer[index] = this.config.sleepDelay;
    this.integrateMask[index] = 0;
    this.rebuildAwakeList();
  }

  /**
   * Advance the state machine by one step. Order mirrors the
   * rigid solver: wake checks run BEFORE the sleep update, so a
   * particle woken this step is integrated this step and only
   * starts re-accumulating calm time from its post-step velocity
   * on the NEXT step (the velocities passed in are the ones the
   * caller is about to integrate / has just produced — see the
   * README for the exact product hook-up).
   */
  step(input: ParticleSleepStepInput): ParticleSleepStepResult {
    const { dt, velocities } = input;
    if (!(dt > 0)) throw new Error(`dt must be > 0, got ${dt}`);
    if (velocities.length < this.count * 3) throw new Error('velocities array too small');
    const cfg = this.config;
    let woke = 0;

    // (3) Boundary change: wake everything, before anything else.
    if (input.boundaryVersion !== undefined) {
      if (this.lastBoundaryVersion !== null && input.boundaryVersion !== this.lastBoundaryVersion) {
        woke += this.wakeAllCounted();
      }
      this.lastBoundaryVersion = input.boundaryVersion;
    }

    // (1) Wake-by-force (rigid path (a)): before integration.
    const ext = input.externalAccel ?? null;
    if (ext && cfg.wakeAccel > 0) {
      for (let i = 0; i < this.count; i++) {
        if (this.sleeping[i] !== 1) continue;
        const ax = ext[i * 3]; const ay = ext[i * 3 + 1]; const az = ext[i * 3 + 2];
        if (Math.sqrt(ax * ax + ay * ay + az * az) >= cfg.wakeAccel) {
          if (this.wakeOne(i)) woke++;
        }
      }
    }

    // (2b) Impulse events (rigid path (b)): strictly greater.
    if (input.impulses) {
      for (const ev of input.impulses) {
        if (ev.index < 0 || ev.index >= this.count) continue;
        if (this.sleeping[ev.index] === 1 && ev.deltaV > cfg.wakeDeltaV) {
          if (this.wakeOne(ev.index)) woke++;
        }
      }
    }

    // (2a) Neighbour disturbance + (4) support loss.
    const nb = input.neighbours ?? null;
    if (nb) {
      for (let i = 0; i < this.count; i++) {
        if (this.sleeping[i] !== 1) continue;
        const start = nb.offsets[i]; const end = nb.offsets[i + 1];
        if (end - start <= 0) {
          // Support loss: nothing holds this particle up.
          if (this.wakeOne(i)) woke++;
          continue;
        }
        for (let k = start; k < end; k++) {
          const j = nb.indices[k];
          if (j === i || this.sleeping[j] === 1) continue;
          const vx = velocities[j * 3]; const vy = velocities[j * 3 + 1]; const vz = velocities[j * 3 + 2];
          if (Math.sqrt(vx * vx + vy * vy + vz * vz) >= cfg.neighbourWakeSpeed) {
            if (this.wakeOne(i)) woke++;
            break;
          }
        }
      }
    }

    // Sleep update (rigid updateSleep): sustained calm -> sleep.
    // Iterates the compact awake list, not the whole pool: when
    // most particles sleep, this pass is O(awake), not O(N).
    // (Wake checks above still scan sleepers, but only run their
    // inner work when the corresponding input is supplied.)
    let fellAsleep = 0;
    for (let k = 0; k < this.awakeListLength; k++) {
      const i = this.awakeList[k];
      const vx = velocities[i * 3]; const vy = velocities[i * 3 + 1]; const vz = velocities[i * 3 + 2];
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (speed < cfg.sleepSpeed) {
        this.sleepTimer[i] += dt;
        if (this.sleepTimer[i] >= cfg.sleepDelay) {
          this.sleeping[i] = 1;
          this.integrateMask[i] = 0;
          if (cfg.zeroVelocityOnSleep) {
            velocities[i * 3] = 0; velocities[i * 3 + 1] = 0; velocities[i * 3 + 2] = 0;
          }
          fellAsleep++;
          this.totalSleeps++;
        }
      } else {
        this.sleepTimer[i] = 0;
      }
    }

    if (woke > 0 || fellAsleep > 0) this.rebuildAwakeList();
    return { woke, fellAsleep, sleepingCount: this.sleepingCount, awakeCount: this.awakeCount };
  }

  /** Snapshot (rigid solver's serialize analogue): copies of the
   *  two state arrays, for bake / determinism checks. */
  snapshot(): { sleeping: Uint8Array; sleepTimer: Float32Array } {
    return { sleeping: new Uint8Array(this.sleeping), sleepTimer: new Float32Array(this.sleepTimer) };
  }

  restore(snap: { sleeping: Uint8Array; sleepTimer: Float32Array }): void {
    if (snap.sleeping.length !== this.count || snap.sleepTimer.length !== this.count) {
      throw new Error('snapshot size mismatch');
    }
    this.sleeping.set(snap.sleeping);
    this.sleepTimer.set(snap.sleepTimer);
    for (let i = 0; i < this.count; i++) this.integrateMask[i] = this.sleeping[i] === 1 ? 0 : 1;
    this.rebuildAwakeList();
  }

  private wakeOne(index: number): boolean {
    if (this.sleeping[index] !== 1) return false;
    this.sleeping[index] = 0;
    this.sleepTimer[index] = 0;
    this.integrateMask[index] = 1;
    this.totalWakes++;
    return true;
  }

  private wakeAllCounted(): number {
    let n = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.wakeOne(i)) n++;
    }
    return n;
  }

  private rebuildAwakeList(): void {
    let w = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.sleeping[i] !== 1) this.awakeList[w++] = i;
    }
    this.awakeListLength = w;
  }
}

/** Build a CSR neighbour list from positions with a plain O(n^2)
 *  scan. TEST / small-scene helper only — the product hook-up
 *  takes the list from the SPH grid search instead. A particle
 *  is its own neighbour's exclusion: i is never in its own list. */
export function buildNeighboursBruteForce(
  positions: ArrayLike<number>, count: number, radius: number,
): NeighbourList {
  const r2 = radius * radius;
  const lists: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      if (j === i) continue;
      const dx = positions[j * 3] - positions[i * 3];
      const dy = positions[j * 3 + 1] - positions[i * 3 + 1];
      const dz = positions[j * 3 + 2] - positions[i * 3 + 2];
      if (dx * dx + dy * dy + dz * dz <= r2) lists[i].push(j);
    }
  }
  const offsets = new Int32Array(count + 1);
  let total = 0;
  for (let i = 0; i < count; i++) { offsets[i] = total; total += lists[i].length; }
  offsets[count] = total;
  const indices = new Int32Array(total);
  for (let i = 0; i < count; i++) lists[i].forEach((j, k) => { indices[offsets[i] + k] = j; });
  return { offsets, indices };
}
