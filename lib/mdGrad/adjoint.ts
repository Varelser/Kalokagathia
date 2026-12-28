/**
 * U6-3 — hand-written discrete adjoint for gradients with respect
 * to many parameters (J1). One reverse sweep yields the gradient
 * for every initial position and velocity, for the physical
 * parameters and for the control force.
 *
 * The sweep is the exact transpose of the step in forward.ts and
 * must be rewritten together with it. With h = dt/2, one step is
 *     u  = v + h (F(x) - zeta m v) / m
 *     x' = x + dt u
 *     v' = u + h (F(x') - zeta m v) / m
 *     z' = zeta + dt (sum m v'^2 - 3 n T) / Q
 * A control force c adds c to F in both half-kicks of its step, so
 * its cotangent is h (cotangent of u + cotangent of v') / m.
 * The force Jacobian is symmetric, so its transpose product is
 * forceJvp. Each position's two products (end of one step, start of
 * the next) are merged into one: steps + 1 products in total.
 *
 * Record (J2): 'checkpoint' (default) keeps the state every C steps
 * and recomputes one segment at a time; 'full' keeps every step.
 */

import {
  PHYSICAL_PARAMETERS, parameterCount, refusedGradient,
  type GradientResult, type PhysicalParameter, type ZetaField,
} from './contract.ts';
import { createForceJvpOutput, forceJvp } from './pairKernel.ts';
import {
  advance, assembleGradient, controlOffset, finalStateOf, parameterDefect, problemDefect, savedControl, savedControlDefect, startRun,
  type ControlForce, type GradientOptions, type MdCotangent, type MdGradProblem, type MdObjective, type MdRun, type ResumeResult,
} from './forward.ts';

export interface AdjointOptions extends GradientOptions {
  record?: 'checkpoint' | 'full';
  /** Steps between checkpoints; default ceil(sqrt(steps)). */
  interval?: number;
}

// ----------------------------------------------------------------------
// Trajectory record
// ----------------------------------------------------------------------

/** States at consecutive steps first, first+1, ... Velocities and
 *  zeta are kept only where something reads them. */
interface StateBlock { first: number; pos: Float64Array; vel: Float64Array | null; zeta: Float64Array | null }

export interface TrajectoryRecord {
  mode: 'checkpoint' | 'full';
  interval: number;
  /** checkpoint: states at 0, C, 2C, ...; full: every state. */
  kept: StateBlock;
  /** checkpoint only: the recomputed segment. */
  segment: StateBlock | null;
}

function createBlock(slots: number, size: number, withVel: boolean, withZeta: boolean): StateBlock {
  return {
    first: 0, pos: new Float64Array(slots * size),
    vel: withVel ? new Float64Array(slots * size) : null,
    zeta: withZeta ? new Float64Array(slots) : null,
  };
}

function putState(block: StateBlock, slot: number, run: MdRun): void {
  const size = run.pos.length;
  block.pos.set(run.pos, slot * size);
  block.vel?.set(run.vel, slot * size);
  if (block.zeta) block.zeta[slot] = run.zeta;
}

const blockBytes = (b: StateBlock): number =>
  b.pos.byteLength + (b.vel?.byteLength ?? 0) + (b.zeta?.byteLength ?? 0);

/** Bytes of the arrays the record holds. */
export function recordBytes(r: TrajectoryRecord): number {
  return blockBytes(r.kept) + (r.segment ? blockBytes(r.segment) : 0);
}

function recordTrajectory(
  p: MdGradProblem, mode: 'checkpoint' | 'full', interval: number,
): { record: TrajectoryRecord; run: MdRun } {
  const size = p.system.n * 3;
  const nh = p.thermostat.kind !== 'none';
  const run = startRun(p, true);
  const action = new Float64Array(size);
  const full = mode === 'full';
  const record: TrajectoryRecord = {
    mode, interval,
    kept: full
      ? createBlock(p.steps + 1, size, nh, nh)
      : createBlock(Math.ceil(p.steps / interval), size, true, nh),
    segment: full ? null : createBlock(Math.min(interval, p.steps) + 1, size, nh, nh),
  };
  if (record.segment) record.segment.first = -1;
  for (;;) {
    if (full) putState(record.kept, run.step, run);
    else if (run.step < p.steps && run.step % interval === 0) putState(record.kept, run.step / interval, run);
    if (run.step === p.steps) break;
    advance(run, action);
  }
  return { record, run };
}

/** Block holding the states at step k and k+1. */
function blockFor(p: MdGradProblem, r: TrajectoryRecord, k: number): StateBlock {
  if (r.segment === null) return r.kept;
  const seg = r.segment;
  const index = Math.floor(k / r.interval);
  const first = index * r.interval;
  if (seg.first !== first) {
    const size = p.system.n * 3;
    const zeta: ZetaField = r.kept.zeta ? { kind: 'nose-hoover', value: r.kept.zeta[index] } : { kind: 'none' };
    const vel = r.kept.vel as Float64Array;
    const run = startRun({
      ...p, images: undefined, zeta,
      system: {
        ...p.system,
        pos: r.kept.pos.subarray(index * size, (index + 1) * size),
        vel: vel.subarray(index * size, (index + 1) * size),
      },
    }, false);
    run.step = first; // a per-step control force is read by step number
    const action = new Float64Array(size);
    const length = Math.min(r.interval, p.steps - first);
    putState(seg, 0, run);
    for (let s = 1; s <= length; s++) { advance(run, action); putState(seg, s, run); }
    seg.first = first;
  }
  return seg;
}

// ----------------------------------------------------------------------
// Reverse sweep
// ----------------------------------------------------------------------

/** Cotangents of the state at step `step`. `pending` is the force
 *  cotangent at that step not yet pushed through the Jacobian. */
export interface AdjointSweep {
  version: 1;
  step: number;
  pos: Float64Array; vel: Float64Array; zeta: ZetaField;
  pending: Float64Array;
  /** Sums of |terms| behind pos / vel / zeta (J8). */
  posScale: Float64Array; velScale: Float64Array; zetaScale: number;
  /** Physical-parameter cotangents (J3) and the sums of |terms|
   *  behind them (J8). */
  physical: Record<PhysicalParameter, number>;
  physicalScale: Record<PhysicalParameter, number>;
  /** The same two for the control force (J3), laid out like its
   *  values; empty without one. */
  control: Float64Array;
  controlScale: Float64Array;
}

function startSweep(run: MdRun, objective: MdObjective): AdjointSweep {
  const size = run.pos.length;
  const c: MdCotangent = { pos: new Float64Array(size), vel: new Float64Array(size), zeta: 0 };
  objective.cotangent(finalStateOf(run), c);
  return {
    version: 1, step: run.step, pos: c.pos, vel: c.vel,
    zeta: run.problem.thermostat.kind === 'none' ? { kind: 'none' } : { kind: 'nose-hoover', value: c.zeta },
    pending: new Float64Array(size),
    posScale: c.pos.map(Math.abs), velScale: c.vel.map(Math.abs), zetaScale: Math.abs(c.zeta),
    physical: { epsilon: 0, sigma: 0, targetTemperature: 0, Q: 0 },
    physicalScale: { epsilon: 0, sigma: 0, targetTemperature: 0, Q: 0 },
    control: new Float64Array(run.problem.controlForce?.values.length ?? 0),
    controlScale: new Float64Array(run.problem.controlForce?.values.length ?? 0),
  };
}

/** Sweep back to step `until`; at 0 the sweep is complete. */
function sweepBack(p: MdGradProblem, record: TrajectoryRecord, s: AdjointSweep, until: number): void {
  const { system: { n, L, mass }, lj, dt, thermostat, controlForce } = p;
  const size = n * 3;
  const h = 0.5 * dt;
  const out = createForceJvpOutput(n, true);
  const { pos: xb, vel: vb, pending: w, posScale: xs, velScale: vs } = s;
  let zb = s.zeta.kind === 'none' ? 0 : s.zeta.value;

  const pushForce = (x: Float64Array): void => {
    forceJvp(n, x, L, lj, w, 0, 0, out);
    const scale = out.scale as Float64Array;
    for (let k = 0; k < size; k++) { xb[k] += out.dforce[k]; xs[k] += scale[k]; }
    s.physical.epsilon += out.dotEpsilon;
    s.physical.sigma += out.dotSigma;
    s.physicalScale.epsilon += out.dotEpsilonScale;
    s.physicalScale.sigma += out.dotSigmaScale;
    w.fill(0);
  };

  while (s.step > until) {
    const k0 = s.step - 1;
    const block = blockFor(p, record, k0);
    const at0 = (k0 - block.first) * size, at1 = at0 + size;
    if (thermostat.kind !== 'none') {
      // Transpose of the zeta update, which reads v'.
      const v1 = (block.vel as Float64Array).subarray(at1, at1 + size);
      const { Q, targetTemperature } = thermostat;
      let mv2 = 0;
      for (let i = 0; i < n; i++) {
        for (let k = i * 3; k < i * 3 + 3; k++) {
          mv2 += mass[i] * v1[k] * v1[k];
          const t = (zb * 2 * dt * mass[i] * v1[k]) / Q;
          vb[k] += t; vs[k] += Math.abs(t);
        }
      }
      const excess = mv2 - 3 * n * targetTemperature;
      s.physical.targetTemperature -= (zb * dt * 3 * n) / Q;
      s.physical.Q -= (zb * dt * excess) / (Q * Q);
      // zb is itself a sum that can cancel; zetaScale is what is behind it.
      s.physicalScale.targetTemperature += (s.zetaScale * dt * 3 * n) / Q;
      s.physicalScale.Q += (s.zetaScale * dt * Math.abs(excess)) / (Q * Q);
    }
    for (let i = 0; i < n; i++) {
      for (let k = i * 3; k < i * 3 + 3; k++) w[k] += (h * vb[k]) / mass[i];
    }
    pushForce(block.pos.subarray(at1, at1 + size));

    const zeta0 = block.zeta ? block.zeta[k0 - block.first] : 0;
    const v0 = block.vel && thermostat.kind !== 'none' ? block.vel.subarray(at0, at0 + size) : null;
    const atControl = controlForce ? controlOffset(controlForce, k0, size) : 0;
    let zdot = 0, zabs = 0;
    for (let i = 0; i < n; i++) {
      for (let k = i * 3; k < i * 3 + 3; k++) {
        const ub = vb[k] + dt * xb[k]; // cotangent of u
        const us = vs[k] + dt * xs[k];
        if (controlForce) {
          s.control[atControl + k] += (h * (vb[k] + ub)) / mass[i];
          s.controlScale[atControl + k] += (h * (vs[k] + us)) / mass[i];
        }
        if (v0 !== null) {
          const t = v0[k] * (vb[k] + ub);
          zdot += t; zabs += Math.abs(t);
          vb[k] = ub - h * zeta0 * (vb[k] + ub);
          vs[k] = us + Math.abs(h * zeta0) * (vs[k] + us);
        } else {
          vb[k] = ub;
          vs[k] = us;
        }
        w[k] = (h * ub) / mass[i];
      }
    }
    zb -= h * zdot;
    s.zetaScale += h * zabs;
    s.step = k0;
  }
  if (s.step === 0 && until === 0) {
    pushForce(p.system.pos);
  }
  if (s.zeta.kind !== 'none') s.zeta = { kind: 'nose-hoover', value: zb };
}

// ----------------------------------------------------------------------
// Entry points
// ----------------------------------------------------------------------

export interface AdjointRun {
  objective: number;
  sweep: AdjointSweep;
  record: TrajectoryRecord;
  run: MdRun;
}

/** Forward pass plus the reverse sweep down to `until` (default 0,
 *  the complete gradient). Throws on a defective problem. */
export function runAdjoint(
  p: MdGradProblem, objective: MdObjective, options: AdjointOptions = {}, until = 0,
): AdjointRun {
  const interval = options.interval ?? Math.max(1, Math.ceil(Math.sqrt(p.steps)));
  const defect = problemDefect(p, objective) ?? adjointOptionDefect(interval)
    ?? (Number.isInteger(until) && until >= 0 && until <= p.steps ? null : 'stop step out of range');
  if (defect !== null) throw new Error(`mdGrad: ${defect}`);
  const { record, run } = recordTrajectory(p, options.record ?? 'checkpoint', interval);
  const sweep = startSweep(run, objective);
  sweepBack(p, record, sweep, until);
  return { objective: objective.value(finalStateOf(run)), sweep, record, run };
}

const adjointOptionDefect = (interval: number): string | null =>
  Number.isInteger(interval) && interval >= 1 ? null : 'checkpoint interval must be a positive integer';

/** Saved mid-sweep data: the recorded states, the cotangents and
 *  the control force the trajectory was computed with. */
export interface AdjointCheckpoint {
  sweep: AdjointSweep; record: TrajectoryRecord; controlForce: ControlForce | null;
}

const copyBlock = (b: StateBlock): StateBlock => ({
  first: b.first, pos: b.pos.slice(), vel: b.vel ? b.vel.slice() : null, zeta: b.zeta ? b.zeta.slice() : null,
});

export function saveAdjoint(a: AdjointRun): AdjointCheckpoint {
  return { ...copySweep(a.sweep, a.record), controlForce: savedControl(a.run.problem) };
}

function copySweep(s: AdjointSweep, r: TrajectoryRecord): { sweep: AdjointSweep; record: TrajectoryRecord } {
  return {
    sweep: {
      ...s, pos: s.pos.slice(), vel: s.vel.slice(), zeta: { ...s.zeta }, pending: s.pending.slice(),
      posScale: s.posScale.slice(), velScale: s.velScale.slice(), physical: { ...s.physical },
      physicalScale: { ...s.physicalScale }, control: s.control.slice(), controlScale: s.controlScale.slice(),
    },
    record: { ...r, kept: copyBlock(r.kept), segment: r.segment ? copyBlock(r.segment) : null },
  };
}

/** Finish a saved sweep of the same problem. Data lacking any part
 *  of the state or cotangent is refused (J12). The saved data is
 *  not modified. */
export function resumeAdjoint(p: MdGradProblem, saved: AdjointCheckpoint): ResumeResult<AdjointSweep> {
  const refuse = (detail: string): ResumeResult<AdjointSweep> => ({ ok: false, reason: 'invalid-input', detail });
  const defect = problemDefect(p);
  if (defect !== null) return refuse(defect);
  const size = p.system.n * 3;
  const nh = p.thermostat.kind !== 'none';
  const array = (a: unknown, length: number): boolean => a instanceof Float64Array && a.length === length;
  const s = saved?.sweep, r = saved?.record;
  if (!s || s.version !== 1 || !r) return refuse('unknown adjoint checkpoint');
  if (!Number.isInteger(s.step) || s.step < 1 || s.step > p.steps) return refuse('adjoint checkpoint step out of range');
  if (![s.pos, s.vel, s.pending, s.posScale, s.velScale].every((a) => array(a, size)) || !s.physical
    || !Number.isFinite(s.zetaScale) || !PHYSICAL_PARAMETERS.every((q) => Number.isFinite(s.physicalScale?.[q]))) {
    return refuse('adjoint checkpoint cotangents are incomplete');
  }
  const controlDefect = savedControlDefect(p, saved.controlForce);
  if (controlDefect !== null) return refuse(controlDefect);
  if (![s.control, s.controlScale].every((a) => array(a, p.controlForce?.values.length ?? 0))) {
    return refuse('adjoint checkpoint control-force cotangents are incomplete');
  }
  if (!s.zeta || s.zeta.kind !== p.thermostat.kind || (s.zeta.kind !== 'none' && !Number.isFinite(s.zeta.value))) {
    return refuse('adjoint checkpoint has no cotangent for zeta');
  }
  if (r.mode !== 'full' && r.mode !== 'checkpoint') return refuse('unknown record mode');
  const intervalDefect = adjointOptionDefect(r.interval);
  if (intervalDefect !== null) return refuse(intervalDefect);
  const blockOk = (b: StateBlock | null, slots: number, withVel: boolean): boolean =>
    !!b && array(b.pos, slots * size) && (!withVel || array(b.vel, slots * size)) && (!nh || array(b.zeta, slots));
  const recordOk = r.mode === 'full'
    ? blockOk(r.kept, p.steps + 1, nh)
    : blockOk(r.kept, Math.ceil(p.steps / r.interval), true)
      && blockOk(r.segment, Math.min(r.interval, p.steps) + 1, nh);
  if (!recordOk) return refuse('adjoint checkpoint state record is incomplete');
  const copy = copySweep(s, r);
  sweepBack(p, copy.record, copy.sweep, 0);
  return { ok: true, value: copy.sweep };
}

/** Every index of the GradientResult layout; none when n itself is
 *  unusable. */
const everyParameter = (n: number, hasThermostat: boolean, controlComponents: number): Int32Array =>
  Int32Array.from({ length: Number.isInteger(n) && n > 0 ? parameterCount(n, hasThermostat, controlComponents) : 0 }, (_, i) => i);

/** Gradient through the contract. Default: every parameter of the
 *  problem, physical ones and the control force included. */
export function adjointGradient(
  p: MdGradProblem, objective: MdObjective, options: AdjointOptions = {}, parameters?: Int32Array,
): GradientResult {
  const interval = options.interval ?? 1;
  const defect = problemDefect(p, objective) ?? adjointOptionDefect(interval)
    ?? (parameters ? parameterDefect(p, parameters) : null);
  const hasThermostat = p.thermostat?.kind === 'nose-hoover';
  const chosen = parameters ?? everyParameter(p.system?.n, hasThermostat, p.controlForce?.values?.length ?? 0);
  if (defect !== null) return refusedGradient(chosen, hasThermostat, defect);
  const a = runAdjoint(p, objective, options);
  const size = p.system.n * 3;
  const controlStart = parameterCount(p.system.n, hasThermostat);
  const pick = (pos: Float64Array, vel: Float64Array, physical: AdjointSweep['physical'], control: Float64Array): Float64Array =>
    Float64Array.from(chosen, (q) => {
      if (q < size) return pos[q];
      if (q >= controlStart) return control[q - controlStart];
      return q < 2 * size ? vel[q - size] : physical[PHYSICAL_PARAMETERS[q - 2 * size]];
    });
  return assembleGradient(p, objective, chosen, {
    objective: a.objective,
    values: pick(a.sweep.pos, a.sweep.vel, a.sweep.physical, a.sweep.control),
    scales: pick(a.sweep.posScale, a.sweep.velScale, a.sweep.physicalScale, a.sweep.controlScale),
    zeta: { value: a.sweep.zeta.kind === 'none' ? 0 : a.sweep.zeta.value, scale: a.sweep.zetaScale },
  }, a.run, options);
}
