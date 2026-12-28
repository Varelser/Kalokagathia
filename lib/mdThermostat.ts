/**
 * Thermostat for the general molecular-dynamics solver —
 * 86-row plan phase 6, unit U6-2 stage 2 ("thermostat /
 * ensemble"); science row C3.
 *
 * Canonical spec: kalokagathia-pro/expanded-ruler/
 * determination-u62-md-solver-20261224.md (§2 completion
 * conditions K2 thermostat side and K3, §3 the attribution
 * isolation comparison, §4 the three-stage split) and
 * brief-u62-stage2-20261224.md.
 *
 * This stage covers:
 *
 *   - the thermostat side of K2: a Nosé–Hoover thermostat
 *     computes its action and returns it, and the MD side
 *     reflects it through the external-force channel of
 *     lib/mdSolver.ts' stepVelocityVerlet — the only point
 *     where the thermostat touches the MD state. The
 *     thermostat's control state (the Nosé–Hoover variable
 *     zeta) is owned and recorded HERE, on the thermostat
 *     object, and is distinguished from the particle state
 *     (MdSystem carries no thermostat field);
 *   - K3: NVT (temperature control) and its observation.
 *     The energy exchanged with the bath is recorded
 *     DIRECTLY for every interval the bath acted (see the
 *     exchange record below). Quantities obtained by
 *     derivation from that record are marked as derived.
 *     The kinetic-energy change over a step and the bath
 *     exchange over the same step are different quantities
 *     and are NOT identified with each other: pair forces
 *     also do work, so the two coincide only when no pair
 *     force acts (the dedicated test pins both facts).
 *
 * The bath action and the update order are fixed as follows
 * (one driver step, bath enabled):
 *
 *   1. the action is the friction force F_i = -zeta * m_i *
 *      v_i, computed from the CURRENT zeta and the velocities
 *      at the start of the step; it is constant across the
 *      step and is handed to stepVelocityVerlet as the
 *      external force (both half-kicks);
 *   2. the work the bath's force did during the step,
 *      W = sum_i F_i * dx_i with dx_i the particle's actual
 *      displacement over the step (minimum-image corrected;
 *      exact for a step-constant force), is added to the
 *      direct exchange record;
 *   3. zeta is advanced once, after the step, from the
 *      post-step kinetic energy:
 *        zeta += dt * (2 * KE - dof * T0) / Q,
 *      with dof = 3N (the same convention as mdSolver's
 *      temperatureOf) and kB = 1 reduced units throughout.
 *
 * A bath that is OFF has NO action: the driver then performs
 * the plain stepVelocityVerlet step with no external force,
 * and neither zeta nor the exchange record moves. OFF does
 * not mean "temperature held constant".
 *
 * NOT in this module / stage:
 *   - NPT (pressure / volume control): out of scope for
 *     U6-2 by the determination (§2 K3, §5). The virial
 *     pressure observable stays in lib/mdSolver.ts as an
 *     NVE/NVT observable; nothing here controls it;
 *   - Langevin / Ornstein–Uhlenbeck dynamics: owned by
 *     lib/brownianMotion.ts (#321). This module is a
 *     deterministic extended-system thermostat; it does not
 *     re-implement the stochastic route, and the two modules
 *     never import each other (K6 collation — see the unit's
 *     implementation record, expanded-ruler/
 *     record-505-u62-stage2-implementation-20261225.md);
 *   - statistical observables beyond the K3 record
 *     (distributions, correlations, structure factors,
 *     diffusion): not in determination K3; adding them is a
 *     change to the determination, not part of this stage
 *     (range fixed in the unit's start record §4);
 *   - gradients, optimisation, inverse problems (U6-3);
 *   - the C5 forward interface contract (U6-2 stage 3, K5).
 *
 * This module registers no config key and is imported by
 * nobody yet — the same standalone science-module shape as
 * lib/mdSolver.ts.
 */

import {
  kineticEnergy,
  temperatureOf,
  stepVelocityVerlet,
  type MdForceResult,
  type MdSystem,
} from './mdSolver.ts';

// ----------------------------------------------------------------------
// The thermostat object. Every field that describes the bath —
// its parameters, its control variable and its exchange
// record — lives here and nowhere in MdSystem (K2: the
// control state is owned and recorded by the thermostat side
// and distinguished from the particle state).
// ----------------------------------------------------------------------

export interface MdThermostat {
  /** Mechanism name. Stage 2 fixes the one mechanism the
   *  determination names (K2): Nosé–Hoover. */
  readonly kind: 'nose-hoover';
  /** Target temperature T0, in the solver's reduced units
   *  (the temperatureOf convention, kB = 1). */
  targetTemperature: number;
  /** Nosé–Hoover coupling mass Q (solver units: energy *
   *  time^2). Larger Q = gentler, slower temperature
   *  response. See noseHooverCouplingMass for the timescale
   *  parametrisation. */
  couplingMass: number;
  /** OFF means the bath has no action at all (see header). */
  enabled: boolean;
  /** Control variable zeta (1/time). Owned by the bath;
   *  advanced only by stepVelocityVerletWithThermostat and
   *  only on steps where the bath acted. */
  zeta: number;
  /** DIRECT RECORD: number of steps the bath acted. */
  stepsActed: number;
  /** DIRECT RECORD: total work done BY the bath's force ON
   *  the system, summed over exactly the steps the bath
   *  acted (W = sum_i F_i * dx_i per step). Negative when
   *  the bath on balance removed energy. This is a record
   *  of the acting intervals, not a derived difference of
   *  system energies. */
  totalWorkByBath: number;
  /** DIRECT RECORD: the work of the most recent acting
   *  step (0 before the first). */
  lastStepWork: number;
}

function checkPositiveFinite(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`mdThermostat: ${name} must be a finite positive number, got ${value}`);
  }
}

/** Create a Nosé–Hoover thermostat. Throws on malformed
 *  parameters — a malformed bath is a programming error,
 *  never silently repaired. */
export function createNoseHooverThermostat(opts: {
  targetTemperature: number;
  couplingMass: number;
  enabled?: boolean;
  initialZeta?: number;
}): MdThermostat {
  checkPositiveFinite('targetTemperature', opts.targetTemperature);
  checkPositiveFinite('couplingMass', opts.couplingMass);
  const initialZeta = opts.initialZeta ?? 0;
  if (!Number.isFinite(initialZeta)) {
    throw new Error(`mdThermostat: initialZeta must be finite, got ${initialZeta}`);
  }
  return {
    kind: 'nose-hoover',
    targetTemperature: opts.targetTemperature,
    couplingMass: opts.couplingMass,
    enabled: opts.enabled ?? true,
    zeta: initialZeta,
    stepsActed: 0,
    totalWorkByBath: 0,
    lastStepWork: 0,
  };
}

/** The standard Nosé–Hoover parametrisation of the coupling
 *  mass by a response timescale: Q = dof * T0 * tau^2, with
 *  dof = 3N for a system of N particles. */
export function noseHooverCouplingMass(
  dof: number,
  targetTemperature: number,
  timescale: number,
): number {
  if (!Number.isInteger(dof) || dof <= 0) {
    throw new Error(`mdThermostat: dof must be a positive integer, got ${dof}`);
  }
  checkPositiveFinite('targetTemperature', targetTemperature);
  checkPositiveFinite('timescale', timescale);
  return dof * targetTemperature * timescale * timescale;
}

// ----------------------------------------------------------------------
// The action (K2). The thermostat computes its action and
// returns it; the MD side reflects it. The action is the
// friction force F_i = -zeta * m_i * v_i evaluated at the
// system's current velocities. A disabled bath's action is
// zero — OFF is the absence of action, not a held
// temperature.
// ----------------------------------------------------------------------

export function thermostatForce(
  bath: MdThermostat,
  sys: MdSystem,
  out?: Float64Array,
): Float64Array {
  const force = out ?? new Float64Array(sys.n * 3);
  if (force.length !== sys.n * 3) {
    throw new Error(`mdThermostat: force target must have length n*3 = ${sys.n * 3}, got ${force.length}`);
  }
  if (!bath.enabled || bath.zeta === 0) {
    force.fill(0);
    return force;
  }
  const { n, vel, mass } = sys;
  const zeta = bath.zeta;
  for (let i = 0; i < n; i++) {
    const f = -zeta * mass[i];
    force[i * 3] = f * vel[i * 3];
    force[i * 3 + 1] = f * vel[i * 3 + 1];
    force[i * 3 + 2] = f * vel[i * 3 + 2];
  }
  return force;
}

// ----------------------------------------------------------------------
// The driver: one velocity-Verlet step with the thermostat
// reflected through the external-force channel, plus the
// exchange record and the zeta update, in the order fixed
// in the header. The force provider is the MD side's own
// (brute force, neighbour list, ...) and is not interpreted
// here.
// ----------------------------------------------------------------------

export interface MdThermostatStepRecord {
  /** Whether the bath acted on this step. */
  acted: boolean;
  /** DIRECT RECORD for this step: the work the bath's force
   *  did on the system during the step (0 when the bath did
   *  not act). */
  workByBath: number;
  /** Kinetic energy after the step (an MD observable,
   *  recorded alongside — NOT the bath exchange; the two
   *  are not identified, see the header). */
  kineticEnergyAfter: number;
  /** Solver temperature after the step. */
  temperatureAfter: number;
  /** The bath's zeta after the step. */
  zetaAfter: number;
}

function minImage(d: number, L: number): number {
  return d - L * Math.round(d / L);
}

export function stepVelocityVerletWithThermostat(
  sys: MdSystem,
  dt: number,
  forceProvider: (s: MdSystem) => MdForceResult,
  bath: MdThermostat,
): { result: MdForceResult; step: MdThermostatStepRecord } {
  if (!bath.enabled) {
    const result = stepVelocityVerlet(sys, dt, forceProvider);
    return {
      result,
      step: {
        acted: false,
        workByBath: 0,
        kineticEnergyAfter: kineticEnergy(sys),
        temperatureAfter: temperatureOf(sys),
        zetaAfter: bath.zeta,
      },
    };
  }
  const force = thermostatForce(bath, sys);
  const posBefore = Float64Array.from(sys.pos);
  const result = stepVelocityVerlet(sys, dt, forceProvider, force);
  // Direct record: the work of the step-constant bath force
  // along the particles' actual displacements this step.
  let work = 0;
  for (let i = 0; i < sys.n * 3; i++) {
    work += force[i] * minImage(sys.pos[i] - posBefore[i], sys.L);
  }
  bath.stepsActed += 1;
  bath.totalWorkByBath += work;
  bath.lastStepWork = work;
  const ke = kineticEnergy(sys);
  const dof = 3 * sys.n;
  bath.zeta += (dt * (2 * ke - dof * bath.targetTemperature)) / bath.couplingMass;
  return {
    result,
    step: {
      acted: true,
      workByBath: work,
      kineticEnergyAfter: ke,
      temperatureAfter: temperatureOf(sys),
      zetaAfter: bath.zeta,
    },
  };
}

// ----------------------------------------------------------------------
// The exchange record (K3). The directly recorded quantities
// are read off the bath object; an interval's exchange is
// the difference of two snapshots, so any interval the bath
// acted over can be read exactly. Derived quantities are
// named and documented as derived.
// ----------------------------------------------------------------------

export interface MdExchangeRecord {
  /** Steps the bath acted in the recorded span. */
  stepsActed: number;
  /** Directly recorded total work by the bath's force. */
  totalWorkByBath: number;
  /** Directly recorded work of the most recent acting step. */
  lastStepWork: number;
}

/** Snapshot of the direct exchange record. */
export function exchangeRecord(bath: MdThermostat): MdExchangeRecord {
  return {
    stepsActed: bath.stepsActed,
    totalWorkByBath: bath.totalWorkByBath,
    lastStepWork: bath.lastStepWork,
  };
}

/** DERIVED quantity: the bath-side energy change implied by
 *  the direct record, defined as the negative of the
 *  recorded work by the bath. This is a derivation from
 *  totalWorkByBath, not an independently recorded quantity,
 *  and it is not the change of any system energy: over the
 *  same interval the system's kinetic-energy change also
 *  carries the pair forces' work (K3: the two are not
 *  identified). */
export function bathEnergyChangeDerived(bath: MdThermostat): number {
  return -bath.totalWorkByBath;
}
