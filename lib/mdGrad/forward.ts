/**
 * U6-3 — the differentiated problem, its forward propagation, and
 * forward-mode (dual number) derivatives. Forward mode is the
 * default for a few parameters (J1); adjoint.ts covers many.
 *
 * The position/velocity update is a copy of stepVelocityVerlet in
 * lib/mdSolver.ts, pinned bitwise by the dedicated test. The only
 * difference is that the force at the end of a step is carried to
 * the start of the next one (same positions, same bits), so a step
 * costs one force evaluation instead of two.
 *
 * THERMOSTAT — the update order is the one fixed by the U6-2
 * interface contract (lib/mdForwardContract.ts, version 1) and
 * implemented by lib/mdThermostat.ts:
 *     action  = -zeta(t) m v(t)
 *     (x, v)  = velocity Verlet with that external force, the same
 *               in both half-kicks
 *     zeta   += dt (2 KE(t+dt) - 3 n T) / Q
 * The dedicated test pins every frame bitwise to the contract's own
 * record. The matching reverse step is in adjoint.ts; the two are
 * changed together or not at all.
 *
 * CONTROL FORCE (J3, supplement P-16 A) — a prescribed force per
 * particle, held constant over each step. It enters where
 * stepVelocityVerlet takes its external force: the same value in both
 * half-kicks, added to the thermostat action when there is one. The
 * U6-2 interface contract has no field for it, so a problem made from
 * a contract spec has none until the consumer adds it.
 */

import { MD_FORWARD_CONTRACT, checkMdForwardSpec, type MdForwardSpec } from '../mdForwardContract.ts';
import { createMdSystem, type MdSystem } from '../mdSolver.ts';
import {
  BREAKDOWN_REASON, PHYSICAL_PARAMETERS, classifyDerivative, parameterCount, probeDerivativeJump, refusedGradient, validZeroCoefficient, writeComponent,
  type DerivativeResult, type DiscontinuityReport, type GradientResult, type JumpCheckReport,
  type ZetaField,
} from './contract.ts';
import {
  branchSignature, createBranchTracker, createForceJvpOutput, evaluateForces, forceJvp,
  type BranchTracker, type LjKernelParameters,
} from './pairKernel.ts';

// ----------------------------------------------------------------------
// Problem
// ----------------------------------------------------------------------

export type ThermostatSetting =
  | { kind: 'none' }
  | { kind: 'nose-hoover'; Q: number; targetTemperature: number };

/** Force applied to the particles from outside, in the units of the
 *  pair force. 'constant': n*3 values used in every step. 'per-step':
 *  steps*n*3 values, those of step k (from t_k to t_k+1) at k*n*3. */
export interface ControlForce {
  kind: 'constant' | 'per-step';
  values: Float64Array;
}

export interface MdGradProblem {
  /** Initial state. Read only; never modified. */
  system: MdSystem;
  /** J13: always present; { kind: 'none' } without a thermostat. */
  zeta: ZetaField;
  lj: LjKernelParameters;
  thermostat: ThermostatSetting;
  dt: number;
  steps: number;
  /** Net periodic wraps already contained in the initial positions
   *  (continuous = pos + L * images). Omitted means none. */
  images?: Int32Array;
  /** Omitted means none: its components are then not parameters. To
   *  differentiate at zero force, give zeros. Read only. */
  controlForce?: ControlForce;
}

/** The state an objective reads. `continuous` has no wraps in it
 *  (J15); use it, not `pos`, to compare against target positions. */
export interface MdFinalState {
  n: number; L: number; mass: Float64Array;
  pos: Float64Array; continuous: Float64Array; vel: Float64Array; zeta: ZetaField;
}

export interface MdCotangent { pos: Float64Array; vel: Float64Array; zeta: number }

/** A scalar function of the final state with its own gradient. */
export interface MdObjective {
  name: string;
  /** Cause when the objective does not fit n particles. */
  defect?(n: number): string | null;
  value(s: MdFinalState): number;
  /** Write d(value)/d(state) into `out` (zero-filled on entry). */
  cotangent(s: MdFinalState, out: MdCotangent): void;
}

/** Final temperature 2 KE / (3 n), in mdSolver.temperatureOf's
 *  operation order. */
export function finalTemperatureObjective(): MdObjective {
  return {
    name: 'final-temperature',
    value: (s) => (2 * kinetic(s.n, s.vel, s.mass)) / (3 * s.n),
    cotangent(s, out) {
      for (let i = 0; i < s.n; i++) {
        for (let k = i * 3; k < i * 3 + 3; k++) out.vel[k] = (2 * s.mass[i] * s.vel[k]) / (3 * s.n);
      }
    },
  };
}

/** Mean squared distance of the final continuous positions from the
 *  given targets (continuous coordinates, n*3). */
export function targetPositionsObjective(targets: Float64Array): MdObjective {
  return {
    name: 'target-positions',
    defect: (n) => (finiteArray(targets, n * 3) ? null : 'targets must be n*3 finite numbers'),
    value(s) {
      let sum = 0;
      for (let k = 0; k < targets.length; k++) {
        const d = s.continuous[k] - targets[k];
        sum += d * d;
      }
      return sum / s.n;
    },
    cotangent(s, out) {
      for (let k = 0; k < s.n * 3; k++) out.pos[k] = (2 * (s.continuous[k] - targets[k])) / s.n;
    },
  };
}

function kinetic(n: number, vel: Float64Array, mass: Float64Array): number {
  let ke = 0;
  for (let i = 0; i < n; i++) {
    const vx = vel[i * 3], vy = vel[i * 3 + 1], vz = vel[i * 3 + 2];
    ke += mass[i] * (vx * vx + vy * vy + vz * vz);
  }
  return 0.5 * ke;
}

const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0;
const finiteArray = (a: unknown, length: number): boolean =>
  a instanceof Float64Array && a.length === length && a.every(Number.isFinite);

/** Null when the problem (and the objective, when given) is
 *  acceptable, otherwise the cause. */
export function problemDefect(p: MdGradProblem, objective?: MdObjective): string | null {
  const s = p.system;
  if (!s || !Number.isInteger(s.n) || s.n <= 0) return 'particle count must be a positive integer';
  if (!finiteArray(s.pos, s.n * 3)) return 'positions must be n*3 finite numbers';
  if (!finiteArray(s.vel, s.n * 3)) return 'velocities must be n*3 finite numbers';
  if (!finiteArray(s.mass, s.n) || !s.mass.every((m) => m > 0)) return 'masses must be n finite positive numbers';
  if (!positive(s.L)) return 'box length must be a finite positive number';
  if (!p.lj || !positive(p.lj.sigma) || !positive(p.lj.epsilon) || !positive(p.lj.cutoff)) {
    return 'sigma, epsilon and cutoff must be finite positive numbers';
  }
  if (p.lj.cutoff > s.L / 2) return `cutoff ${p.lj.cutoff} exceeds half the box edge ${s.L / 2}`;
  if (!positive(p.dt)) return 'timestep must be a finite positive number';
  if (!Number.isInteger(p.steps) || p.steps < 0) return 'steps must be a non-negative integer';
  if (p.images !== undefined && !(p.images instanceof Int32Array && p.images.length === s.n * 3)) {
    return 'images must be n*3 integers';
  }
  const c = p.controlForce;
  if (c !== undefined) {
    if (c?.kind !== 'constant' && c?.kind !== 'per-step') return 'control force must be "constant" or "per-step"';
    if (!finiteArray(c.values, c.kind === 'constant' ? s.n * 3 : p.steps * s.n * 3)) {
      return `control force (${c.kind}) must be ${c.kind === 'constant' ? 'n*3' : 'steps*n*3'} finite numbers`;
    }
  }
  if (!p.zeta) return 'the zeta field is missing (state "none" explicitly when there is no thermostat)';
  if (!p.thermostat) return 'the thermostat field is missing';
  if (p.thermostat.kind !== p.zeta.kind) {
    return `thermostat "${p.thermostat.kind}" does not match the zeta field "${p.zeta.kind}"`;
  }
  if (p.thermostat.kind === 'nose-hoover') {
    if (!positive(p.thermostat.Q) || !positive(p.thermostat.targetTemperature)) {
      return 'thermostat Q and target temperature must be finite positive numbers';
    }
    if (p.zeta.kind !== 'nose-hoover' || !Number.isFinite(p.zeta.value)) return 'zeta must be a finite number';
  }
  return objective?.defect?.(s.n) ?? null;
}

// ----------------------------------------------------------------------
// From the U6-2 interface contract
// ----------------------------------------------------------------------

/** The contract this module's update order, and its tangent and
 *  adjoint, were written against. Another version may carry another
 *  state variable, whose missing derivative would bend the gradient
 *  without any error, so it is refused rather than guessed at. */
export const SUPPORTED_FORWARD_CONTRACT = Object.freeze({ name: 'md-forward', version: 1 });

/** The problem whose forward run is runMdForward(spec): same
 *  positions, velocities, forces and zeta, bit for bit. For a
 *  record, pass record.spec.
 *
 *  A bath that is declared but disabled has no action and its zeta
 *  never moves, so it becomes a problem without a thermostat: its
 *  zeta field, and the zeta derivative of the result, say 'none'.
 *  skin and shift affect neither trajectory nor force and are not
 *  carried over. */
export function problemFromForwardSpec(spec: MdForwardSpec): ResumeResult<MdGradProblem> {
  const refuse = (detail: string): ResumeResult<MdGradProblem> => ({ ok: false, reason: 'invalid-input', detail });
  const { name, version } = SUPPORTED_FORWARD_CONTRACT;
  if (MD_FORWARD_CONTRACT.name !== name || MD_FORWARD_CONTRACT.version !== version) {
    return refuse(`forward contract ${MD_FORWARD_CONTRACT.name} v${MD_FORWARD_CONTRACT.version} is not ${name} v${version}`);
  }
  try {
    checkMdForwardSpec(spec);
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  const { sigma, epsilon, cutoff } = spec.potential;
  const bath = spec.thermostat?.enabled ? spec.thermostat : null;
  const problem: MdGradProblem = {
    system: createMdSystem({
      positions: spec.initialPositions, velocities: spec.initialVelocities, masses: spec.masses, L: spec.L,
    }),
    zeta: bath ? { kind: 'nose-hoover', value: bath.initialZeta } : { kind: 'none' },
    lj: { sigma, epsilon, cutoff },
    thermostat: bath
      ? { kind: 'nose-hoover', Q: bath.couplingMass, targetTemperature: bath.targetTemperature }
      : { kind: 'none' },
    dt: spec.dt, steps: spec.steps,
  };
  const defect = problemDefect(problem);
  return defect === null ? { ok: true, value: problem } : refuse(defect);
}

// ----------------------------------------------------------------------
// Forward propagation
// ----------------------------------------------------------------------

export interface MdRun {
  readonly problem: MdGradProblem;
  step: number;
  pos: Float64Array;
  vel: Float64Array;
  /** Meaningful only when problem.thermostat is not 'none'. */
  zeta: number;
  images: Int32Array;
  wrapCount: number;
  /** Force at the current positions. */
  force: Float64Array;
  tracker: BranchTracker | null;
}

export function startRun(p: MdGradProblem, track: boolean): MdRun {
  const { n, L } = p.system;
  const run: MdRun = {
    problem: p, step: 0,
    pos: Float64Array.from(p.system.pos), vel: Float64Array.from(p.system.vel),
    zeta: p.zeta.kind === 'none' ? 0 : p.zeta.value,
    images: p.images ? Int32Array.from(p.images) : new Int32Array(n * 3),
    wrapCount: 0, force: new Float64Array(n * 3),
    tracker: track ? createBranchTracker(n) : null,
  };
  evaluateForces(n, run.pos, L, p.lj, run.force, run.tracker, run.images);
  return run;
}

/** Where the control-force values of step `step` start. */
export const controlOffset = (c: ControlForce, step: number, size: number): number =>
  (c.kind === 'constant' ? 0 : step * size);

/** First half-kick and drift; returns the external force of the step
 *  (thermostat action plus control force) through `action`, left
 *  untouched when there is neither. */
function kickDrift(run: MdRun, action: Float64Array): void {
  const { system: { n, L, mass }, dt, thermostat, controlForce } = run.problem;
  const { pos, vel, force, images, zeta } = run;
  const hasThermostat = thermostat.kind !== 'none';
  const control = controlForce?.values;
  const at = controlForce ? controlOffset(controlForce, run.step, n * 3) : 0;
  for (let i = 0; i < n; i++) {
    const m = mass[i];
    for (let k = i * 3; k < i * 3 + 3; k++) {
      let f = force[k];
      if (hasThermostat || control) {
        action[k] = hasThermostat ? -zeta * m * vel[k] : 0;
        if (control) action[k] += control[at + k];
        f += action[k];
      }
      vel[k] += (0.5 * dt * f) / m;
      pos[k] += dt * vel[k];
      if (pos[k] < 0) { pos[k] += L; images[k]--; run.wrapCount++; }
      if (pos[k] >= L) { pos[k] -= L; images[k]++; run.wrapCount++; }
    }
  }
}

/** Second half-kick with run.force already at the new positions,
 *  then the zeta update. */
function kickAndThermostat(run: MdRun, action: Float64Array): void {
  const { system: { n, mass }, dt, thermostat, controlForce } = run.problem;
  const { vel, force } = run;
  const hasExternal = thermostat.kind !== 'none' || controlForce !== undefined;
  for (let i = 0; i < n; i++) {
    const m = mass[i];
    for (let k = i * 3; k < i * 3 + 3; k++) {
      const f = hasExternal ? force[k] + action[k] : force[k];
      vel[k] += (0.5 * dt * f) / m;
    }
  }
  if (thermostat.kind !== 'none') {
    run.zeta += (dt * (2 * kinetic(n, vel, mass) - 3 * n * thermostat.targetTemperature)) / thermostat.Q;
  }
  run.step++;
}

/** `action` is a caller-owned n*3 work array. */
export function advance(run: MdRun, action: Float64Array): void {
  const { system: { n, L }, lj } = run.problem;
  kickDrift(run, action);
  evaluateForces(n, run.pos, L, lj, run.force, run.tracker, run.images);
  kickAndThermostat(run, action);
}

export function finalStateOf(run: MdRun): MdFinalState {
  const { n, L, mass } = run.problem.system;
  const continuous = new Float64Array(n * 3);
  for (let k = 0; k < n * 3; k++) continuous[k] = run.pos[k] + L * run.images[k];
  return {
    n, L, mass, pos: run.pos, continuous, vel: run.vel,
    zeta: run.problem.thermostat.kind === 'none' ? { kind: 'none' } : { kind: 'nose-hoover', value: run.zeta },
  };
}

export function runToEnd(p: MdGradProblem, track: boolean): MdRun {
  const run = startRun(p, track);
  const action = new Float64Array(p.system.n * 3);
  while (run.step < p.steps) advance(run, action);
  return run;
}

export function discontinuitiesOf(run: MdRun): DiscontinuityReport {
  if (run.tracker === null) return { observed: false };
  return {
    observed: true,
    cutoffCrossings: run.tracker.cutoffCrossings,
    imageSwitches: run.tracker.imageSwitches,
    wrapCount: run.wrapCount,
    continuousPositions: finalStateOf(run).continuous,
  };
}

// ----------------------------------------------------------------------
// Tangent propagation. Zeta's tangent is part of every direction:
// dropping it leaves the values intact and silently bends the
// gradient (design §2-5).
// ----------------------------------------------------------------------

export interface MdDirection {
  pos?: Float64Array;
  vel?: Float64Array;
  zeta?: number;
  /** Physical parameters (J3; names as in PHYSICAL_PARAMETERS).
   *  The cutoff is held fixed when sigma varies. */
  epsilon?: number;
  sigma?: number;
  targetTemperature?: number;
  Q?: number;
  /** Control force, laid out like its values. Any direction will do,
   *  so a force described by a few numbers costs one per number. */
  controlForce?: Float64Array;
}

export interface TangentState { pos: Float64Array; vel: Float64Array; zeta: ZetaField }

export interface ForwardRun {
  run: MdRun;
  direction: MdDirection;
  dpos: Float64Array;
  dvel: Float64Array;
  dzeta: number;
  jvp: ReturnType<typeof createForceJvpOutput>;
}

export function startForward(p: MdGradProblem, d: MdDirection, track: boolean): ForwardRun {
  const { n, L } = p.system;
  const fr: ForwardRun = {
    run: startRun(p, track), direction: d,
    dpos: d.pos ? Float64Array.from(d.pos) : new Float64Array(n * 3),
    dvel: d.vel ? Float64Array.from(d.vel) : new Float64Array(n * 3),
    dzeta: d.zeta ?? 0,
    jvp: createForceJvpOutput(n, false),
  };
  forceJvp(n, fr.run.pos, L, p.lj, fr.dpos, d.epsilon ?? 0, d.sigma ?? 0, fr.jvp);
  return fr;
}

export function advanceForward(fr: ForwardRun, action: Float64Array, daction: Float64Array): void {
  const { run, dpos, dvel, direction: d } = fr;
  const { system: { n, L, mass }, dt, thermostat, lj, controlForce } = run.problem;
  const hasThermostat = thermostat.kind !== 'none';
  const df = fr.jvp.dforce;
  const dcontrol = controlForce && d.controlForce;
  const at = controlForce ? controlOffset(controlForce, run.step, n * 3) : 0;
  const hasExternal = hasThermostat || dcontrol !== undefined;
  for (let i = 0; i < n; i++) {
    const m = mass[i];
    for (let k = i * 3; k < i * 3 + 3; k++) {
      let f = df[k];
      if (hasExternal) {
        daction[k] = hasThermostat ? -m * (fr.dzeta * run.vel[k] + run.zeta * dvel[k]) : 0;
        if (dcontrol) daction[k] += dcontrol[at + k];
        f += daction[k];
      }
      dvel[k] += (0.5 * dt * f) / m;
      dpos[k] += dt * dvel[k];
    }
  }
  kickDrift(run, action);
  forceJvp(n, run.pos, L, lj, dpos, d.epsilon ?? 0, d.sigma ?? 0, fr.jvp);
  if (run.tracker !== null) evaluateForces(n, run.pos, L, lj, run.force, run.tracker, run.images);
  else run.force.set(fr.jvp.force);
  kickAndThermostat(run, action);
  for (let i = 0; i < n; i++) {
    const m = mass[i];
    for (let k = i * 3; k < i * 3 + 3; k++) {
      dvel[k] += (0.5 * dt * (hasExternal ? df[k] + daction[k] : df[k])) / m;
    }
  }
  if (thermostat.kind !== 'none') {
    let mvdv = 0;
    for (let i = 0; i < n; i++) {
      const a = i * 3;
      mvdv += mass[i] * (run.vel[a] * dvel[a] + run.vel[a + 1] * dvel[a + 1] + run.vel[a + 2] * dvel[a + 2]);
    }
    const { Q, targetTemperature } = thermostat;
    const excess = 2 * kinetic(n, run.vel, mass) - 3 * n * targetTemperature;
    fr.dzeta += (dt * (2 * mvdv - 3 * n * (d.targetTemperature ?? 0))) / Q
      - ((dt * excess) / (Q * Q)) * (d.Q ?? 0);
  }
}

export interface DirectionalDerivative { objective: number; derivative: number; termScale: number; run: MdRun }

function contract(fr: ForwardRun, objective: MdObjective): DirectionalDerivative {
  const s = finalStateOf(fr.run);
  const c: MdCotangent = { pos: new Float64Array(s.n * 3), vel: new Float64Array(s.n * 3), zeta: 0 };
  const value = objective.value(s);
  objective.cotangent(s, c);
  let derivative = c.zeta * fr.dzeta;
  let termScale = Math.abs(derivative);
  for (let k = 0; k < s.n * 3; k++) {
    const a = c.pos[k] * fr.dpos[k], b = c.vel[k] * fr.dvel[k];
    derivative += a + b;
    termScale += Math.abs(a) + Math.abs(b);
  }
  return { objective: value, derivative, termScale, run: fr.run };
}

/** A control direction must match the force it is a direction of;
 *  one without a force would otherwise be ignored silently. */
function directionDefect(p: MdGradProblem, d: MdDirection): string | null {
  if (d.controlForce === undefined || finiteArray(d.controlForce, p.controlForce?.values.length ?? -1)) return null;
  return 'the control-force direction does not match the control force of the problem';
}

/** Raw directional derivative of a problem that passed
 *  problemDefect. Throws on a defective problem. */
export function directionalDerivative(
  p: MdGradProblem, objective: MdObjective, d: MdDirection, track = false,
): DirectionalDerivative {
  const defect = problemDefect(p, objective) ?? directionDefect(p, d);
  if (defect !== null) throw new Error(`mdGrad: ${defect}`);
  const fr = startForward(p, d, track);
  const action = new Float64Array(p.system.n * 3), daction = new Float64Array(p.system.n * 3);
  while (fr.run.step < p.steps) advanceForward(fr, action, daction);
  return contract(fr, objective);
}

// ----------------------------------------------------------------------
// Save / resume (design §4). The unit is the whole state plus the
// whole tangent; a record that lacks zeta or its tangent is refused
// as invalid input (J12). The control force is part of the unit: a
// run continued with another one would differ without any error, so
// it is saved and must be the same on resuming.
// ----------------------------------------------------------------------

const copyControl = (c: ControlForce): ControlForce => ({ kind: c.kind, values: c.values.slice() });

/** The field a save holds: null says "no control force". */
export const savedControl = (p: MdGradProblem): ControlForce | null =>
  (p.controlForce ? copyControl(p.controlForce) : null);

/** Null when `saved` is the control force of `p`, otherwise the cause. */
export function savedControlDefect(p: MdGradProblem, saved: ControlForce | null | undefined): string | null {
  if (saved === undefined) return 'checkpoint has no control-force field';
  const c = p.controlForce;
  const same = saved === null || c === undefined
    ? saved === null && c === undefined
    : saved.kind === c.kind && finiteArray(saved.values, c.values.length) && saved.values.every((v, k) => v === c.values[k]);
  return same ? null : 'checkpoint control force differs from that of the problem';
}

export interface ForwardCheckpoint {
  version: 1;
  step: number;
  pos: Float64Array; vel: Float64Array; zeta: ZetaField;
  images: Int32Array;
  controlForce: ControlForce | null;
  tangent: TangentState;
}

export function saveForward(fr: ForwardRun): ForwardCheckpoint {
  const none = fr.run.problem.thermostat.kind === 'none';
  const field = (value: number): ZetaField => (none ? { kind: 'none' } : { kind: 'nose-hoover', value });
  return {
    version: 1, step: fr.run.step,
    pos: Float64Array.from(fr.run.pos), vel: Float64Array.from(fr.run.vel), zeta: field(fr.run.zeta),
    images: Int32Array.from(fr.run.images),
    controlForce: savedControl(fr.run.problem),
    tangent: { pos: Float64Array.from(fr.dpos), vel: Float64Array.from(fr.dvel), zeta: field(fr.dzeta) },
  };
}

const zetaMatches = (z: ZetaField | undefined, kind: ThermostatSetting['kind']): boolean =>
  !!z && z.kind === kind && (z.kind === 'none' || Number.isFinite(z.value));

export type ResumeResult<T> = { ok: true; value: T } | { ok: false; reason: 'invalid-input'; detail: string };

/** Continue a saved run of the same problem and direction. */
export function resumeForward(
  p: MdGradProblem, d: MdDirection, c: ForwardCheckpoint,
): ResumeResult<ForwardRun> {
  const refuse = (detail: string): ResumeResult<ForwardRun> => ({ ok: false, reason: 'invalid-input', detail });
  const defect = problemDefect(p) ?? directionDefect(p, d);
  if (defect !== null) return refuse(defect);
  const size = p.system.n * 3;
  if (!c || c.version !== 1) return refuse('unknown checkpoint version');
  if (!Number.isInteger(c.step) || c.step < 0 || c.step > p.steps) return refuse('checkpoint step out of range');
  if (!finiteArray(c.pos, size) || !finiteArray(c.vel, size)) return refuse('checkpoint state is incomplete');
  if (!(c.images instanceof Int32Array) || c.images.length !== size) return refuse('checkpoint images are incomplete');
  if (!zetaMatches(c.zeta, p.thermostat.kind)) return refuse('checkpoint zeta is missing or does not match the thermostat');
  const controlDefect = savedControlDefect(p, c.controlForce);
  if (controlDefect !== null) return refuse(controlDefect);
  if (!c.tangent || !finiteArray(c.tangent.pos, size) || !finiteArray(c.tangent.vel, size)) {
    return refuse('checkpoint tangent is incomplete');
  }
  if (!zetaMatches(c.tangent.zeta, p.thermostat.kind)) return refuse('checkpoint has no tangent for zeta');
  const at: MdGradProblem = { ...p, system: { ...p.system, pos: c.pos, vel: c.vel }, zeta: c.zeta, images: c.images };
  const fr = startForward(at, {
    ...d, pos: c.tangent.pos, vel: c.tangent.vel,
    zeta: c.tangent.zeta.kind === 'none' ? 0 : c.tangent.zeta.value,
  }, false);
  fr.run.step = c.step;
  return { ok: true, value: fr };
}

/** Run a (fresh or resumed) forward run to the end. */
export function finishForward(fr: ForwardRun, objective: MdObjective): DirectionalDerivative {
  const size = fr.run.problem.system.n * 3;
  const action = new Float64Array(size), daction = new Float64Array(size);
  while (fr.run.step < fr.run.problem.steps) advanceForward(fr, action, daction);
  return contract(fr, objective);
}

// ----------------------------------------------------------------------
// From raw derivatives to the contract. Shared with adjoint.ts.
// ----------------------------------------------------------------------

export interface GradientOptions {
  /** J9 needs extra forward runs. 'off' skips them, which the
   *  result states in jumpCheck.performed. Default 'on'. */
  jumpCheck?: 'on' | 'off';
}

export interface RawGradient {
  objective: number;
  values: Float64Array;
  scales: Float64Array;
  zeta: { value: number; scale: number };
}

/** All 6n initial-value parameters. */
export function allParameters(n: number): Int32Array {
  return Int32Array.from({ length: n * 6 }, (_, i) => i);
}

/** Stands for the initial zeta among parameter indices. Internal:
 *  the layout of GradientResult has no index for it. */
const ZETA_INDEX = -1;

/** Problem with parameter index `parameter` (or ZETA_INDEX) moved
 *  by h * amount. Moving sigma leaves the cutoff where it is. */
function shifted(p: MdGradProblem, moves: Iterable<[number, number]>, h: number): MdGradProblem {
  const size = p.system.n * 3;
  const pos = Float64Array.from(p.system.pos), vel = Float64Array.from(p.system.vel);
  let { zeta, thermostat, controlForce } = p;
  const controlStart = parameterCount(p.system.n, thermostat.kind !== 'none');
  if (controlForce) controlForce = copyControl(controlForce);
  const lj = { ...p.lj };
  for (const [parameter, amount] of moves) {
    if (parameter === ZETA_INDEX) {
      if (zeta.kind !== 'none') zeta = { kind: zeta.kind, value: zeta.value + h * amount };
    } else if (parameter < size) pos[parameter] += h * amount;
    else if (parameter < 2 * size) vel[parameter - size] += h * amount;
    else if (parameter >= controlStart) (controlForce as ControlForce).values[parameter - controlStart] += h * amount;
    else {
      const name = PHYSICAL_PARAMETERS[parameter - 2 * size];
      if (name === 'epsilon' || name === 'sigma') lj[name] += h * amount;
      else if (thermostat.kind !== 'none') thermostat = { ...thermostat, [name]: thermostat[name] + h * amount };
    }
  }
  return { ...p, system: { ...p.system, pos, vel }, zeta, lj, thermostat, controlForce };
}

/** Null when every index is an initial position or velocity. */
export function initialParameterDefect(p: MdGradProblem, parameters: Int32Array): string | null {
  const limit = p.system.n * 6;
  for (const q of parameters) {
    if (q < 0 || q >= limit) return `parameter ${q} is not an initial position or velocity (0..${limit - 1})`;
  }
  return null;
}

/** Null when every index is a parameter this problem has. Without a
 *  thermostat its target temperature and Q do not exist, nor do
 *  force components without a control force. */
export function parameterDefect(p: MdGradProblem, parameters: Int32Array): string | null {
  const limit = parameterCount(p.system.n, p.thermostat.kind !== 'none', p.controlForce?.values.length);
  for (const q of parameters) {
    if (q < 0 || q >= limit) return `parameter ${q} is not a parameter of this problem (0..${limit - 1})`;
  }
  return null;
}

export function assembleGradient(
  p: MdGradProblem, objective: MdObjective, parameters: Int32Array, raw: RawGradient,
  tracked: MdRun, options: GradientOptions,
): GradientResult {
  const size = p.system.n * 3;
  const count = parameters.length;
  const hasThermostat = p.thermostat.kind !== 'none';
  const breakdown: DerivativeResult = { status: 'unavailable', value: null, reason: BREAKDOWN_REASON, oneSided: null };
  const guard: DerivativeResult = { status: 'unavailable', value: null, reason: 'guard-branch', oneSided: null };
  const jumpCheck: JumpCheckReport = { performed: false, forwardRuns: 0, resolvedPerComponent: false };

  // Index `count` stands for the initial zeta.
  const total = hasThermostat ? count + 1 : count;
  const parameterAt = (c: number): number => (c < count ? parameters[c] : ZETA_INDEX);
  const coefficient = validZeroCoefficient(p.system.n);
  const results: DerivativeResult[] = [];
  const guards = tracked.tracker?.guards ?? [];
  const laterGuard = guards.some((g) => g.evaluation > 0);
  const touched = new Set(guards.flatMap((g) => [g.i, g.j]));
  for (let c = 0; c < total; c++) {
    const q = parameterAt(c);
    // A coincident pair at the start concerns only the positions of
    // that pair; one met later depends on every parameter.
    if (laterGuard || (q >= 0 && q < size && touched.has(Math.floor(q / 3)))) results.push(guard);
    else if (!Number.isFinite(raw.objective)) results.push(breakdown);
    else if (c < count) results.push(classifyDerivative(raw.values[c], raw.scales[c], coefficient));
    else results.push(classifyDerivative(raw.zeta.value, raw.zeta.scale, coefficient));
  }

  const probed: number[] = [];
  for (let c = 0; c < total; c++) if (results[c].status !== 'unavailable') probed.push(c);
  if ((options.jumpCheck ?? 'on') === 'on' && probed.length > 0) {
    jumpCheck.performed = true;
    const probe = (moves: [number, number][]) => {
      const r = probeDerivativeJump((h) => {
        const run = runToEnd(shifted(p, moves, h), true);
        return { value: objective.value(finalStateOf(run)), signature: branchSignature(run.tracker as BranchTracker) };
      });
      jumpCheck.forwardRuns += r.runs;
      return r;
    };
    // One probe moving every component at once (fixed pseudo-random
    // amounts, so differences between particles do not cancel). Only
    // if it finds a jump are the components probed one by one.
    let seed = 20261225;
    const all = probed.map((c): [number, number] => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      const u = seed / 0x7fffffff;
      return [parameterAt(c), u < 0.5 ? -(0.5 + u) : u];
    });
    if (probe(all).jump) {
      jumpCheck.resolvedPerComponent = true;
      for (const c of probed) {
        const r = probe([[parameterAt(c), 1]]);
        if (!r.jump) continue;
        results[c] = {
          status: 'nondifferentiable', value: null, reason: 'derivative-jump',
          oneSided: {
            branchValue: c < count ? raw.values[c] : raw.zeta.value, left: r.left, right: r.right, h: r.h,
          },
        };
      }
    }
  }

  const g: GradientResult = {
    objective: raw.objective, parameters,
    gradient: new Float64Array(count), status: new Uint8Array(count), reason: new Uint8Array(count),
    oneSided: new Map(),
    zeta: hasThermostat ? { kind: 'nose-hoover', derivative: results[count] } : { kind: 'none' },
    discontinuities: discontinuitiesOf(tracked), jumpCheck, detail: null,
  };
  for (let c = 0; c < count; c++) writeComponent(g, c, results[c]);
  return g;
}

/** Forward-mode gradient for selected parameters. One
 *  propagation per parameter (plus one for zeta with a thermostat). */
export function forwardGradient(
  p: MdGradProblem, objective: MdObjective, parameters: Int32Array, options: GradientOptions = {},
): GradientResult {
  const defect = problemDefect(p, objective) ?? parameterDefect(p, parameters);
  if (defect !== null) return refusedGradient(parameters, p.thermostat?.kind === 'nose-hoover', defect);
  const size = p.system.n * 3;
  const controlStart = parameterCount(p.system.n, p.thermostat.kind !== 'none');
  const tracked = runToEnd(p, true);
  const raw: RawGradient = {
    objective: objective.value(finalStateOf(tracked)),
    values: new Float64Array(parameters.length), scales: new Float64Array(parameters.length),
    zeta: { value: 0, scale: 0 },
  };
  for (let c = 0; c < parameters.length; c++) {
    const q = parameters[c];
    let direction: MdDirection;
    if (q < 2 * size) {
      const unit = new Float64Array(size);
      unit[q % size] = 1;
      direction = q < size ? { pos: unit } : { vel: unit };
    } else if (q >= controlStart) {
      const unit = new Float64Array((p.controlForce as ControlForce).values.length);
      unit[q - controlStart] = 1;
      direction = { controlForce: unit };
    } else direction = { [PHYSICAL_PARAMETERS[q - 2 * size]]: 1 };
    const r = directionalDerivative(p, objective, direction);
    raw.values[c] = r.derivative;
    raw.scales[c] = r.termScale;
  }
  if (p.thermostat.kind !== 'none') {
    const r = directionalDerivative(p, objective, { zeta: 1 });
    raw.zeta = { value: r.derivative, scale: r.termScale };
  }
  return assembleGradient(p, objective, parameters, raw, tracked, options);
}
