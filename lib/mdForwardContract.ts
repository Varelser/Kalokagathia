/**
 * Forward interface contract for the general molecular-dynamics
 * solver — 86-row plan phase 6, unit U6-2 stage 3 ("the C5
 * forward side"); science row C5 (the forward half).
 *
 * Canonical spec: kalokagathia-pro/expanded-ruler/
 * determination-u62-md-solver-20261224.md (§1 the C5 boundary,
 * §2 completion condition K5, §4 the three-stage split) and
 * brief-u62-md-solver-20261224.md (stage 3: fix the forward
 * interface contract).
 *
 * THE CONTRACT. U6-2 owns the forward side of C5: the MD
 * solver's forward computation, offered to the gradient side
 * (U6-3) through the contract fixed here. The contract has
 * four parts, all in this module:
 *
 *   1. SPEC (input). A forward run is declared as DATA only —
 *      an MdForwardSpec: the initial state (particle count,
 *      box, masses, initial positions and velocities), the
 *      potential declared in data form, the timestep and step
 *      count, the neighbour-list settings, and the thermostat
 *      declared in data form (or none). No closures cross
 *      this boundary: a potential is declared as
 *      { kind: 'lennard-jones', sigma, epsilon, cutoff } —
 *      Lennard-Jones is the required reference case (K1), and
 *      it is the one potential the contract's data form names.
 *      Naming a further potential in the data form is a
 *      revision of this contract, not an implementation
 *      detail.
 *   2. RUN + RECORD (output). runMdForward executes the spec
 *      by composing the stage-1 / stage-2 drivers exactly as
 *      they are (this module re-implements no dynamics) and
 *      records, for every step boundary, a frame (post-step
 *      state and observables) and, for every step, a step
 *      record (the bath's action for that step). The recorded
 *      quantities are the ones a gradient computation needs
 *      from the forward pass: the trajectory itself (positions
 *      and velocities at every step boundary), the pair forces
 *      at those states, the energies and the virial, and the
 *      thermostat's per-step action and control-variable
 *      values — so a consumer can re-evaluate force Jacobians
 *      at the recorded states and account for the bath's
 *      action step by step.
 *   3. READ (the consumer's side of the contract).
 *      validateMdForwardRecord checks a record structurally
 *      against this contract (name, version, shapes,
 *      finiteness, spec echo). replayMdForwardRecord re-runs
 *      the forward computation from the record's own spec and
 *      compares every recorded value bit-exactly: a record
 *      that passes replay IS the forward computation the
 *      contract defines, and a tampered or foreign record is
 *      refused with the first mismatch named.
 *   4. SERIALISATION. Specs and records convert to and from a
 *      plain-data form (ordinary number arrays), with the
 *      defaults normalised on the way out. The round trip
 *      preserves replay: a record that crossed a process or
 *      storage boundary as plain data still replays
 *      bit-exactly. The contract therefore holds whichever
 *      side the gradient computation lives on (the placement
 *      is U6-3's determination to make — §1 of the U6-2
 *      determination).
 *
 * UPDATE ORDER (fixed; the per-step sequence the record
 * follows, also published in MD_FORWARD_CONTRACT.updateOrder):
 *   1. the thermostat action is computed from the current
 *      zeta and the start-of-step velocities (only when a
 *      thermostat is declared and enabled);
 *   2. first half-kick and drift — velocity Verlet, with the
 *      thermostat action entering both half-kicks through
 *      the external-force channel of stepVelocityVerlet;
 *   3. pair forces are evaluated at the new positions by the
 *      neighbour-list force provider (the list is rebuilt
 *      when stale, and the rebuild count is recorded);
 *   4. second half-kick;
 *   5. the bath's work for the step is recorded directly from
 *      the particles' actual displacements, then zeta is
 *      advanced once from the post-step kinetic energy
 *      (thermostat steps only — the stage-2 order, unchanged);
 *   6. the frame (post-step state and observables) and the
 *      step record are appended to the record.
 * Frame 0 is the initial state itself, with its observables
 * evaluated before any step.
 *
 * NOT in this module / stage:
 *   - gradients, optimisation, inverse problems: U6-3's
 *     territory. This module records what the gradient side
 *     needs; it computes no derivative of anything;
 *   - the dynamics themselves: owned by lib/mdSolver.ts
 *     (stage 1) and lib/mdThermostat.ts (stage 2), composed
 *     here without re-implementation (K6 collation: nothing
 *     already landed is re-implemented — see the unit's
 *     implementation record);
 *   - Langevin dynamics: owned by lib/brownianMotion.ts
 *     (#321), not imported here;
 *   - NPT: out of scope for U6-2 by the determination.
 *
 * This module registers no config key and is imported by
 * nobody yet — the same standalone science-module shape as
 * lib/mdSolver.ts and lib/mdThermostat.ts.
 */

import {
  createMdSystem,
  kineticEnergy,
  makeLennardJonesPotential,
  makeNeighborListForceProvider,
  pressureOf,
  stepVelocityVerlet,
  temperatureOf,
  totalMomentum,
  type MdForceProvider,
  type MdForceResult,
  type MdSystem,
} from './mdSolver.ts';
import {
  createNoseHooverThermostat,
  exchangeRecord,
  stepVelocityVerletWithThermostat,
  type MdExchangeRecord,
  type MdThermostat,
} from './mdThermostat.ts';

// ----------------------------------------------------------------------
// The contract descriptor: name, version, the quantities a
// frame and a step record carry, and the update order. The
// dedicated test pins the descriptor against the records the
// runner actually produces, so the published contract cannot
// drift away from the implemented one.
// ----------------------------------------------------------------------

export const MD_FORWARD_CONTRACT = Object.freeze({
  name: 'md-forward',
  version: 1,
  frameQuantities: Object.freeze([
    'pos', 'vel', 'force',
    'potentialEnergy', 'virial', 'kineticEnergy', 'temperature',
    'totalEnergy', 'pressure', 'momentum',
  ]),
  stepQuantities: Object.freeze([
    'acted', 'workByBath', 'zetaBefore', 'zetaAfter',
  ]),
  updateOrder: Object.freeze([
    'thermostat action from the current zeta and the start-of-step velocities',
    'first half-kick and drift (velocity Verlet; the thermostat action enters both half-kicks through the external-force channel)',
    'pair forces at the new positions (neighbour-list provider; rebuilt when stale)',
    'second half-kick',
    'bath work recorded directly from the actual displacements, then zeta advanced once from the post-step kinetic energy',
    'frame and step record appended',
  ]),
});

// ----------------------------------------------------------------------
// The spec (contract part 1): a forward run declared as data.
// Array fields are Float64Array in-process; the serialised
// plain form (below) carries ordinary number arrays, and the
// runtime checks accept any array-like of finite numbers.
// ----------------------------------------------------------------------

export interface MdForwardPotentialSpec {
  /** The one potential the contract's data form names: the
   *  required reference case (K1). */
  kind: 'lennard-jones';
  sigma: number;
  epsilon: number;
  /** Cutoff in solver length units; must not exceed L / 2
   *  (the minimum-image convention, as in lib/mdSolver.ts). */
  cutoff: number;
}

export interface MdForwardThermostatSpec {
  /** The one thermostat mechanism the determination names
   *  (K2): Nosé–Hoover, as implemented by lib/mdThermostat.ts. */
  kind: 'nose-hoover';
  targetTemperature: number;
  couplingMass: number;
  /** A declared-but-disabled bath has no action (stage-2
   *  semantics: OFF is the absence of action). */
  enabled: boolean;
  initialZeta: number;
}

export interface MdForwardSpec {
  /** Box edge length (solver length units). */
  L: number;
  /** Per-particle masses; the length of this array IS the
   *  particle count n of the contract. */
  masses: Float64Array;
  /** Initial positions, n*3, in the cubic box [0, L). */
  initialPositions: Float64Array;
  /** Initial velocities, n*3. */
  initialVelocities: Float64Array;
  potential: MdForwardPotentialSpec;
  /** Timestep (solver time units). */
  dt: number;
  /** Number of forward steps. 0 is allowed and records the
   *  initial state only. */
  steps: number;
  /** Neighbour-list skin (default 0.3, the provider default
   *  of lib/mdSolver.ts). Part of the spec because it is part
   *  of what makes the recorded run the run it is. */
  skin?: number;
  /** Whether pair energies are shifted at the cutoff
   *  (default true, as in lib/mdSolver.ts). */
  shift?: boolean;
  /** The thermostat declaration, or null / absent for a pure
   *  NVE forward run. */
  thermostat?: MdForwardThermostatSpec | null;
}

function isFiniteSeq(v: unknown, len: number): v is ArrayLike<number> {
  if (v == null || typeof v === 'string') return false;
  const a = v as ArrayLike<number>;
  if (typeof a.length !== 'number' || a.length !== len) return false;
  for (let i = 0; i < len; i++) {
    if (typeof a[i] !== 'number' || !Number.isFinite(a[i])) return false;
  }
  return true;
}

function checkPositiveFinite(what: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`mdForwardContract: ${what} must be a finite positive number, got ${value}`);
  }
}

/** Validate a forward spec against the contract. Throws with
 *  the reason on the first violation — a malformed spec is a
 *  programming error, never silently repaired. */
export function checkMdForwardSpec(spec: MdForwardSpec): void {
  if (spec == null || typeof spec !== 'object') {
    throw new Error('mdForwardContract: spec must be an object');
  }
  checkPositiveFinite('box length L', spec.L);
  const massesLen = (spec.masses as ArrayLike<number> | undefined)?.length;
  if (typeof massesLen !== 'number' || massesLen === 0 || !isFiniteSeq(spec.masses, massesLen)) {
    throw new Error('mdForwardContract: masses must be a non-empty array of finite numbers');
  }
  const n = spec.masses.length;
  for (let i = 0; i < n; i++) {
    if (!(spec.masses[i] > 0)) {
      throw new Error(`mdForwardContract: masses[${i}] must be positive, got ${spec.masses[i]}`);
    }
  }
  if (!isFiniteSeq(spec.initialPositions, n * 3)) {
    throw new Error(`mdForwardContract: initialPositions must hold n*3 = ${n * 3} finite numbers`);
  }
  if (!isFiniteSeq(spec.initialVelocities, n * 3)) {
    throw new Error(`mdForwardContract: initialVelocities must hold n*3 = ${n * 3} finite numbers`);
  }
  const pot = spec.potential;
  if (pot == null || pot.kind !== 'lennard-jones') {
    throw new Error(
      `mdForwardContract: the contract's data form names the 'lennard-jones' potential only, got ${pot?.kind}`,
    );
  }
  checkPositiveFinite('potential sigma', pot.sigma);
  checkPositiveFinite('potential epsilon', pot.epsilon);
  checkPositiveFinite('potential cutoff', pot.cutoff);
  if (pot.cutoff > spec.L / 2) {
    throw new Error(
      `mdForwardContract: potential cutoff ${pot.cutoff} exceeds half the box edge ${spec.L / 2} (minimum-image convention)`,
    );
  }
  checkPositiveFinite('timestep dt', spec.dt);
  if (!Number.isInteger(spec.steps) || spec.steps < 0) {
    throw new Error(`mdForwardContract: steps must be a non-negative integer, got ${spec.steps}`);
  }
  if (spec.skin !== undefined) checkPositiveFinite('neighbour-list skin', spec.skin);
  if (spec.shift !== undefined && typeof spec.shift !== 'boolean') {
    throw new Error(`mdForwardContract: shift must be a boolean when given, got ${spec.shift}`);
  }
  const th = spec.thermostat;
  if (th != null) {
    if (th.kind !== 'nose-hoover') {
      throw new Error(
        `mdForwardContract: the contract's data form names the 'nose-hoover' thermostat only, got ${th.kind}`,
      );
    }
    checkPositiveFinite('thermostat targetTemperature', th.targetTemperature);
    checkPositiveFinite('thermostat couplingMass', th.couplingMass);
    if (typeof th.enabled !== 'boolean') {
      throw new Error(`mdForwardContract: thermostat enabled must be a boolean, got ${th.enabled}`);
    }
    if (!Number.isFinite(th.initialZeta)) {
      throw new Error(`mdForwardContract: thermostat initialZeta must be finite, got ${th.initialZeta}`);
    }
  }
}

function copySpec(spec: MdForwardSpec): MdForwardSpec {
  return {
    L: spec.L,
    masses: Float64Array.from(spec.masses),
    initialPositions: Float64Array.from(spec.initialPositions),
    initialVelocities: Float64Array.from(spec.initialVelocities),
    potential: { ...spec.potential },
    dt: spec.dt,
    steps: spec.steps,
    skin: spec.skin,
    shift: spec.shift,
    thermostat: spec.thermostat ? { ...spec.thermostat } : (spec.thermostat ?? null),
  };
}

// ----------------------------------------------------------------------
// The record (contract part 2). frames[k] is the state AFTER
// step k (frames[0] is the initial state); stepRecords[k] is
// what step k+1 did. The record echoes its spec (a deep copy:
// later mutation of the caller's spec cannot corrupt it).
// ----------------------------------------------------------------------

export interface MdForwardFrame {
  /** Positions after the step, n*3, in the box [0, L). */
  pos: Float64Array;
  /** Velocities after the step, n*3. */
  vel: Float64Array;
  /** Pair forces at pos (the force provider's result for
   *  this state; the thermostat's action is NOT included —
   *  it is recorded per step, see MdForwardStepRecord). */
  force: Float64Array;
  potentialEnergy: number;
  /** Virial sum f * r2 over interacting pairs at this state. */
  virial: number;
  kineticEnergy: number;
  /** Solver temperature 2 KE / (3 N) (kB = 1 convention of
   *  lib/mdSolver.ts). */
  temperature: number;
  /** kineticEnergy + potentialEnergy. */
  totalEnergy: number;
  /** Virial pressure (2 KE + virial) / (3 V). */
  pressure: number;
  momentum: [number, number, number];
}

export interface MdForwardStepRecord {
  /** Whether the bath acted on this step (false when no
   *  thermostat is declared or the declared bath is off). */
  acted: boolean;
  /** DIRECT RECORD (stage 2, K3): the work the bath's force
   *  did on the system during this step; 0 when the bath did
   *  not act. */
  workByBath: number;
  /** The bath's zeta before the step (0 when no thermostat
   *  is declared). */
  zetaBefore: number;
  /** The bath's zeta after the step. */
  zetaAfter: number;
}

export interface MdForwardRecord {
  contract: { name: string; version: number };
  /** The spec this record was produced from (deep copy). */
  spec: MdForwardSpec;
  /** steps + 1 frames; frames[0] is the initial state. */
  frames: MdForwardFrame[];
  /** One record per step. */
  stepRecords: MdForwardStepRecord[];
  /** How many times the neighbour list was (re)built during
   *  the run, frame 0's initial build included. */
  neighborListRebuilds: number;
  /** The bath's direct exchange record at the end of the
   *  run (stage 2's exchangeRecord); null when no thermostat
   *  is declared. */
  finalExchange: MdExchangeRecord | null;
}

function makeFrame(sys: MdSystem, res: MdForceResult): MdForwardFrame {
  const ke = kineticEnergy(sys);
  return {
    pos: Float64Array.from(sys.pos),
    vel: Float64Array.from(sys.vel),
    force: Float64Array.from(res.force),
    potentialEnergy: res.potentialEnergy,
    virial: res.virial,
    kineticEnergy: ke,
    temperature: temperatureOf(sys),
    totalEnergy: ke + res.potentialEnergy,
    pressure: pressureOf(sys, res.virial),
    momentum: totalMomentum(sys),
  };
}

/** Execute a forward spec and record the run (contract part
 *  2). The dynamics are the stage-1 / stage-2 drivers composed
 *  as they are; the run does not mutate the spec. Deterministic:
 *  the same spec always produces a bit-identical record. */
export function runMdForward(spec: MdForwardSpec): MdForwardRecord {
  checkMdForwardSpec(spec);
  const echo = copySpec(spec);
  const potential = makeLennardJonesPotential({
    sigma: spec.potential.sigma,
    epsilon: spec.potential.epsilon,
    cutoff: spec.potential.cutoff,
  });
  const provider: MdForceProvider = makeNeighborListForceProvider(
    potential,
    spec.skin ?? 0.3,
    spec.shift ?? true,
  );
  const sys = createMdSystem({
    positions: spec.initialPositions,
    velocities: spec.initialVelocities,
    masses: spec.masses,
    L: spec.L,
  });
  const bath: MdThermostat | null = spec.thermostat
    ? createNoseHooverThermostat({
      targetTemperature: spec.thermostat.targetTemperature,
      couplingMass: spec.thermostat.couplingMass,
      enabled: spec.thermostat.enabled,
      initialZeta: spec.thermostat.initialZeta,
    })
    : null;

  const frames: MdForwardFrame[] = [makeFrame(sys, provider(sys))];
  const stepRecords: MdForwardStepRecord[] = [];
  for (let k = 0; k < spec.steps; k++) {
    if (bath) {
      const zetaBefore = bath.zeta;
      const { result, step } = stepVelocityVerletWithThermostat(sys, spec.dt, provider, bath);
      stepRecords.push({
        acted: step.acted,
        workByBath: step.workByBath,
        zetaBefore,
        zetaAfter: step.zetaAfter,
      });
      frames.push(makeFrame(sys, result));
    } else {
      const result = stepVelocityVerlet(sys, spec.dt, provider);
      stepRecords.push({ acted: false, workByBath: 0, zetaBefore: 0, zetaAfter: 0 });
      frames.push(makeFrame(sys, result));
    }
  }
  return {
    contract: { name: MD_FORWARD_CONTRACT.name, version: MD_FORWARD_CONTRACT.version },
    spec: echo,
    frames,
    stepRecords,
    neighborListRebuilds: provider.rebuilds,
    finalExchange: bath ? exchangeRecord(bath) : null,
  };
}

// ----------------------------------------------------------------------
// The read side (contract part 3): structural validation and
// replay. A consumer that receives a record — from either
// placement of the gradient side — reads it through these
// two functions and nothing else.
// ----------------------------------------------------------------------

export type MdForwardValidation =
  | { ok: true }
  | { ok: false; reason: string };

function finiteScalar(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Structural validation of a record against the contract:
 *  name and version, the spec echo, shapes against the
 *  spec's n and steps, and finiteness of every recorded
 *  value. This checks that a record is READABLE as a
 *  contract record; replay (below) checks that it is the
 *  record the contract's forward computation produces. */
export function validateMdForwardRecord(record: MdForwardRecord): MdForwardValidation {
  const bad = (reason: string): MdForwardValidation => ({ ok: false, reason });
  if (record == null || typeof record !== 'object') return bad('record must be an object');
  if (record.contract?.name !== MD_FORWARD_CONTRACT.name) {
    return bad(`contract name must be '${MD_FORWARD_CONTRACT.name}', got ${record.contract?.name}`);
  }
  if (record.contract?.version !== MD_FORWARD_CONTRACT.version) {
    return bad(`contract version must be ${MD_FORWARD_CONTRACT.version}, got ${record.contract?.version}`);
  }
  try {
    checkMdForwardSpec(record.spec);
  } catch (e) {
    return bad(`spec echo is not a valid contract spec: ${e instanceof Error ? e.message : String(e)}`);
  }
  const n = record.spec.masses.length;
  const steps = record.spec.steps;
  if (!Array.isArray(record.frames) || record.frames.length !== steps + 1) {
    return bad(`frames must hold steps + 1 = ${steps + 1} entries, got ${record.frames?.length}`);
  }
  if (!Array.isArray(record.stepRecords) || record.stepRecords.length !== steps) {
    return bad(`stepRecords must hold steps = ${steps} entries, got ${record.stepRecords?.length}`);
  }
  for (let k = 0; k < record.frames.length; k++) {
    const f = record.frames[k];
    if (f == null || typeof f !== 'object') return bad(`frames[${k}] must be an object`);
    if (!isFiniteSeq(f.pos, n * 3)) return bad(`frames[${k}].pos must hold n*3 = ${n * 3} finite numbers`);
    if (!isFiniteSeq(f.vel, n * 3)) return bad(`frames[${k}].vel must hold n*3 = ${n * 3} finite numbers`);
    if (!isFiniteSeq(f.force, n * 3)) return bad(`frames[${k}].force must hold n*3 = ${n * 3} finite numbers`);
    for (const key of ['potentialEnergy', 'virial', 'kineticEnergy', 'temperature', 'totalEnergy', 'pressure'] as const) {
      if (!finiteScalar(f[key])) return bad(`frames[${k}].${key} must be a finite number, got ${f[key]}`);
    }
    if (!isFiniteSeq(f.momentum, 3)) return bad(`frames[${k}].momentum must hold 3 finite numbers`);
  }
  for (let k = 0; k < record.stepRecords.length; k++) {
    const s = record.stepRecords[k];
    if (s == null || typeof s !== 'object') return bad(`stepRecords[${k}] must be an object`);
    if (typeof s.acted !== 'boolean') return bad(`stepRecords[${k}].acted must be a boolean, got ${s.acted}`);
    for (const key of ['workByBath', 'zetaBefore', 'zetaAfter'] as const) {
      if (!finiteScalar(s[key])) return bad(`stepRecords[${k}].${key} must be a finite number, got ${s[key]}`);
    }
  }
  if (!Number.isInteger(record.neighborListRebuilds) || record.neighborListRebuilds < 0) {
    return bad(`neighborListRebuilds must be a non-negative integer, got ${record.neighborListRebuilds}`);
  }
  const hasBath = record.spec.thermostat != null;
  if (!hasBath && record.finalExchange !== null) {
    return bad('finalExchange must be null when the spec declares no thermostat');
  }
  if (hasBath) {
    const ex = record.finalExchange;
    if (ex == null || typeof ex !== 'object') return bad('finalExchange must be present when the spec declares a thermostat');
    if (!Number.isInteger(ex.stepsActed) || ex.stepsActed < 0 || ex.stepsActed > steps) {
      return bad(`finalExchange.stepsActed must be an integer in [0, steps], got ${ex.stepsActed}`);
    }
    if (!finiteScalar(ex.totalWorkByBath)) return bad('finalExchange.totalWorkByBath must be a finite number');
    if (!finiteScalar(ex.lastStepWork)) return bad('finalExchange.lastStepWork must be a finite number');
  }
  return { ok: true };
}

export type MdForwardReplay =
  | { ok: true }
  | { ok: false; mismatch: string };

function seqMismatch(a: ArrayLike<number>, b: ArrayLike<number>): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return i;
  }
  return -1;
}

/** Replay: re-run the forward computation from the record's
 *  own spec and compare every recorded value bit-exactly.
 *  A record that passes replay is exactly the forward
 *  computation the contract defines for its spec; the first
 *  mismatch is named otherwise. */
export function replayMdForwardRecord(record: MdForwardRecord): MdForwardReplay {
  const v = validateMdForwardRecord(record);
  if (!v.ok) return { ok: false, mismatch: `invalid record: ${v.reason}` };
  const rerun = runMdForward(record.spec);
  const bad = (mismatch: string): MdForwardReplay => ({ ok: false, mismatch });
  for (let k = 0; k < rerun.frames.length; k++) {
    const a = record.frames[k];
    const b = rerun.frames[k];
    for (const key of ['pos', 'vel', 'force'] as const) {
      const at = seqMismatch(a[key], b[key]);
      if (at >= 0) return bad(`frames[${k}].${key}[${at}]: recorded ${a[key][at]} !== replayed ${b[key][at]}`);
    }
    for (const key of ['potentialEnergy', 'virial', 'kineticEnergy', 'temperature', 'totalEnergy', 'pressure'] as const) {
      if (a[key] !== b[key]) return bad(`frames[${k}].${key}: recorded ${a[key]} !== replayed ${b[key]}`);
    }
    const at = seqMismatch(a.momentum, b.momentum);
    if (at >= 0) return bad(`frames[${k}].momentum[${at}]: recorded ${a.momentum[at]} !== replayed ${b.momentum[at]}`);
  }
  for (let k = 0; k < rerun.stepRecords.length; k++) {
    const a = record.stepRecords[k];
    const b = rerun.stepRecords[k];
    if (a.acted !== b.acted) return bad(`stepRecords[${k}].acted: recorded ${a.acted} !== replayed ${b.acted}`);
    for (const key of ['workByBath', 'zetaBefore', 'zetaAfter'] as const) {
      if (a[key] !== b[key]) return bad(`stepRecords[${k}].${key}: recorded ${a[key]} !== replayed ${b[key]}`);
    }
  }
  if (record.neighborListRebuilds !== rerun.neighborListRebuilds) {
    return bad(`neighborListRebuilds: recorded ${record.neighborListRebuilds} !== replayed ${rerun.neighborListRebuilds}`);
  }
  const ea = record.finalExchange;
  const eb = rerun.finalExchange;
  if ((ea === null) !== (eb === null)) return bad('finalExchange presence differs from the replay');
  if (ea && eb) {
    if (ea.stepsActed !== eb.stepsActed) return bad(`finalExchange.stepsActed: recorded ${ea.stepsActed} !== replayed ${eb.stepsActed}`);
    if (ea.totalWorkByBath !== eb.totalWorkByBath) return bad(`finalExchange.totalWorkByBath: recorded ${ea.totalWorkByBath} !== replayed ${eb.totalWorkByBath}`);
    if (ea.lastStepWork !== eb.lastStepWork) return bad(`finalExchange.lastStepWork: recorded ${ea.lastStepWork} !== replayed ${eb.lastStepWork}`);
  }
  return { ok: true };
}

// ----------------------------------------------------------------------
// Serialisation (contract part 4): plain-data forms with
// ordinary number arrays. Serialising normalises the spec's
// defaults (skin / shift are written at their effective
// values), so a deserialised spec is the same run, stated in
// full. Deserialising validates, and throws on malformed
// plain data.
// ----------------------------------------------------------------------

export interface MdForwardSpecPlain {
  L: number;
  masses: number[];
  initialPositions: number[];
  initialVelocities: number[];
  potential: MdForwardPotentialSpec;
  dt: number;
  steps: number;
  skin: number;
  shift: boolean;
  thermostat: MdForwardThermostatSpec | null;
}

export interface MdForwardFramePlain {
  pos: number[];
  vel: number[];
  force: number[];
  potentialEnergy: number;
  virial: number;
  kineticEnergy: number;
  temperature: number;
  totalEnergy: number;
  pressure: number;
  momentum: [number, number, number];
}

export interface MdForwardRecordPlain {
  contract: { name: string; version: number };
  spec: MdForwardSpecPlain;
  frames: MdForwardFramePlain[];
  stepRecords: MdForwardStepRecord[];
  neighborListRebuilds: number;
  finalExchange: MdExchangeRecord | null;
}

export function serializeMdForwardSpec(spec: MdForwardSpec): MdForwardSpecPlain {
  checkMdForwardSpec(spec);
  return {
    L: spec.L,
    masses: Array.from(spec.masses),
    initialPositions: Array.from(spec.initialPositions),
    initialVelocities: Array.from(spec.initialVelocities),
    potential: { ...spec.potential },
    dt: spec.dt,
    steps: spec.steps,
    skin: spec.skin ?? 0.3,
    shift: spec.shift ?? true,
    thermostat: spec.thermostat ? { ...spec.thermostat } : null,
  };
}

export function deserializeMdForwardSpec(plain: MdForwardSpecPlain): MdForwardSpec {
  if (plain == null || typeof plain !== 'object') {
    throw new Error('mdForwardContract: plain spec must be an object');
  }
  const spec: MdForwardSpec = {
    L: plain.L,
    masses: Float64Array.from(plain.masses ?? []),
    initialPositions: Float64Array.from(plain.initialPositions ?? []),
    initialVelocities: Float64Array.from(plain.initialVelocities ?? []),
    potential: plain.potential,
    dt: plain.dt,
    steps: plain.steps,
    skin: plain.skin,
    shift: plain.shift,
    thermostat: plain.thermostat ?? null,
  };
  checkMdForwardSpec(spec);
  return spec;
}

export function serializeMdForwardRecord(record: MdForwardRecord): MdForwardRecordPlain {
  const v = validateMdForwardRecord(record);
  if (!v.ok) throw new Error(`mdForwardContract: cannot serialise an invalid record: ${v.reason}`);
  return {
    contract: { ...record.contract },
    spec: serializeMdForwardSpec(record.spec),
    frames: record.frames.map((f) => ({
      pos: Array.from(f.pos),
      vel: Array.from(f.vel),
      force: Array.from(f.force),
      potentialEnergy: f.potentialEnergy,
      virial: f.virial,
      kineticEnergy: f.kineticEnergy,
      temperature: f.temperature,
      totalEnergy: f.totalEnergy,
      pressure: f.pressure,
      momentum: [f.momentum[0], f.momentum[1], f.momentum[2]],
    })),
    stepRecords: record.stepRecords.map((s) => ({ ...s })),
    neighborListRebuilds: record.neighborListRebuilds,
    finalExchange: record.finalExchange ? { ...record.finalExchange } : null,
  };
}

export function deserializeMdForwardRecord(plain: MdForwardRecordPlain): MdForwardRecord {
  if (plain == null || typeof plain !== 'object') {
    throw new Error('mdForwardContract: plain record must be an object');
  }
  const record: MdForwardRecord = {
    contract: plain.contract,
    spec: deserializeMdForwardSpec(plain.spec),
    frames: (plain.frames ?? []).map((f) => ({
      pos: Float64Array.from(f?.pos ?? []),
      vel: Float64Array.from(f?.vel ?? []),
      force: Float64Array.from(f?.force ?? []),
      potentialEnergy: f?.potentialEnergy,
      virial: f?.virial,
      kineticEnergy: f?.kineticEnergy,
      temperature: f?.temperature,
      totalEnergy: f?.totalEnergy,
      pressure: f?.pressure,
      momentum: [f?.momentum?.[0], f?.momentum?.[1], f?.momentum?.[2]],
    })),
    stepRecords: (plain.stepRecords ?? []).map((s) => ({ ...s })),
    neighborListRebuilds: plain.neighborListRebuilds,
    finalExchange: plain.finalExchange ? { ...plain.finalExchange } : null,
  };
  const v = validateMdForwardRecord(record);
  if (!v.ok) throw new Error(`mdForwardContract: deserialised record is not a valid contract record: ${v.reason}`);
  return record;
}
