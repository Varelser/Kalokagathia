/** Isolated 追283 verification. No implicit numerical grade. */
export interface A5Check {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function a5Check(
  metric: string, observed: number | null, expected: number | null,
  tolerances: Readonly<Record<string, number>>, reason: string | null = null,
): A5Check {
  const tolerance = Object.prototype.hasOwnProperty.call(tolerances, metric)
    ? tolerances[metric] ?? null : null;
  if (tolerance !== null && (!Number.isFinite(tolerance) || tolerance < 0))
    throw new RangeError('Invalid absolute tolerance: ' + metric);
  if (expected !== null && !Number.isFinite(expected)) throw new RangeError('Invalid reference: ' + metric);
  if (observed === null || !Number.isFinite(observed))
    return {metric,observed:null,expected,error:null,tolerance,pass:null,reason:reason??'observation-unavailable'};
  if (expected === null)
    return {metric,observed,expected,error:null,tolerance,pass:null,reason:reason??'descriptive-only'};
  const error = Math.abs(observed - expected);
  if (!Number.isFinite(error))
    return {metric,observed,expected,error:null,tolerance,pass:null,reason:reason??'difference-not-finite'};
  return {metric,observed,expected,error,tolerance,pass:tolerance===null?null:error<=tolerance,reason};
}

import * as dynA5 from './beatPhaseFollower.ts';

/**
 * 追278 A5. Deterministic inputs, unit level throughout (not a control input).
 * At 1 s change tempo WITHOUT moving the beat, or jump the beat WITHOUT
 * changing tempo. Each has a K=0 arm; no instantaneous particle reset.
 * Band, dwell and sampling interval define this observer, not a pass line.
 */
export function runA5DynamicsTrace() {
  const omegaP = 2 * Math.PI, K = 2, disturbanceS = 1, tick = 1 / 64;
  const bandRad = 0.05, dwellS = 0.25, level = 1;
  const featureId = 'A5.constant-level.beat';
  const track = {featureId, startS: 0, endS: 6, maxAgeS: 8};
  function beat(t: number, phaseRad: number, omegaRadPerS: number): dynA5.BeatPhaseSample {
    return {featureId, unit: 'rad', timeS: t, availableS: t, valid: true,
      windowStartS: t, windowEndS: t, phaseRad, omegaRadPerS};
  }
  const scenarios = [
    {name: 'tempoUp', delta: 1, jump: 0}, {name: 'tempoDown', delta: -1, jump: 0},
    {name: 'jumpAhead', delta: 0, jump: Math.PI / 2},
    {name: 'jumpBack', delta: 0, jump: -Math.PI / 2}
  ];
  return scenarios.flatMap(({name, delta, jump}) => {
    const omegaA = omegaP + delta;
    const samples = [beat(0, 0, omegaP), beat(disturbanceS, jump, omegaA)];
    // Independent exact reference: e = audio - particle, e' = delta - K sin(e).
    // For z=tan(e/2), z'=delta(1+z²)/2-Kz. These separate probes start
    // at e=0 for tempo, and have delta=0 for jumps. No calls to the solver.
    const beta = Math.sqrt(K * K - delta * delta);
    const zs = delta / (K + beta), targetRad = Math.asin(delta / K);
    const zRatio = delta === 0 ? null
      : Math.tan((targetRad - Math.sign(delta) * bandRad) / 2) / zs;
    const exactElapsedS = zRatio === null
      ? Math.log(Math.abs(Math.tan(jump / 2)) / Math.tan(bandRad / 2)) / K
      : Math.log((1 - zRatio * zs * zs) / (1 - zRatio)) / beta;
    const observer = {disturbanceS, targetRad, bandRad, dwellS, maxObservationGapS: tick};
    return [K, 0].map(coupling => {
      const config = {enabled: true, track,
        initialPhaseRad: 0, omegaP, coupling, maxStepS: 1 / 256, maxSteps: 10000};
      const follower = dynA5.createBeatPhaseFollower(config, samples);
      const finer = dynA5.createBeatPhaseFollower({...config, maxStepS: 1 / 512}, samples);
      const trace = Array.from({length: 321}, (_, i) => {
        const t = i * tick, s = t - disturbanceS;
        const out = follower.read(t);
        const decay = Math.exp(-beta * Math.max(s, 0));
        const z = delta === 0 ? Math.tan(jump / 2) * decay
          : zs * (1 - decay) / (1 - zs * zs * decay);
        const lag = s < 0 ? 0 : coupling === 0 ? jump + delta * s : 2 * Math.atan(z);
        const expectedErrorRad = Math.atan2(Math.sin(lag), Math.cos(lag));
        const expectedVelocity = omegaP + coupling * Math.sin(lag);
        const expectedPhase = omegaP * t + (s < 0 ? 0 : jump + delta * s - lag);
        return {level, out, finerPhaseRad: finer.read(t).phasePRad,
          expectedErrorRad, expectedVelocity, expectedPhase};
      });
      // Both arms use the SAME target band of the driven solution. A free
      // oscillator can cross this band but cannot dwell there in these probes.
      const recovery = dynA5.observePhaseRecovery(trace.map(r => r.out), observer);
      return {name, coupling, omegaP, omegaA, trace, observer, tick, recovery,
        exactElapsedS: coupling === 0 ? null : exactElapsedS};
    });
  });
}

export function runA5Dynamics(tolerances: Readonly<Record<string, number>> = {}): A5Check[] {
  const checks: A5Check[] = [];
  for (const arm of runA5DynamicsTrace()) {
    const {name, coupling, trace, tick, observer, recovery: rec, exactElapsedS} = arm;
    const prefix = 'dynamics.' + name + (coupling === 0 ? '.free.' : '.driven.');
    function check(key: string, value: number | null, reference: number | null,
      reason: string | null = null) {
      checks.push(a5Check(prefix + key, value, reference, tolerances, reason));
    }
    const available = trace.every(r => r.out.status === 'valid' && r.out.errorRad !== null &&
      r.out.phasePRad !== null && r.out.velocityRadPerS !== null && r.finerPhaseRad !== null);
    check('completeTrace', Number(available), 1);
    for (const dt of [0, 0.25, 1, 4]) {
      const r = trace[(observer.disturbanceS + dt) / tick]!;
      check('signedLagRad@' + dt, r.out.errorRad, r.expectedErrorRad, r.out.reason);
    }
    const peak = (f: (r: typeof trace[number]) => number) =>
      available ? Math.max(...trace.map(r => Math.abs(f(r)))) : null;
    check('peakLagErrorRad', peak(r => r.out.errorRad! - r.expectedErrorRad), 0);
    check('peakPhaseErrorRad', peak(r => r.out.phasePRad! - r.expectedPhase), 0);
    check('peakFinerErrorRad', peak(r => r.finerPhaseRad! - r.expectedPhase), 0);
    check('peakStepChangeRad', peak(r => r.finerPhaseRad! - r.out.phasePRad!), 0);
    check('peakVelocityErrorRadPerS', peak(r => r.out.velocityRadPerS! - r.expectedVelocity), 0);
    const steady = dynA5.stablePhaseLag(arm.omegaA, arm.omegaP, coupling);
    if (exactElapsedS === null) {
      check('noStableTarget', Number(steady === null), 1);
      check('noRecovery', Number(rec.status === 'not-observed' && rec.elapsedS === null), 1);
    } else {
      check('targetRad', steady, observer.targetRad);
      const firstTick = Math.ceil(exactElapsedS / tick) * tick;
      const firstS = observer.disturbanceS + firstTick;
      check('observed', Number(rec.status === 'observed'), 1);
      check('elapsedS', rec.elapsedS, firstTick, rec.reason);
      check('bracketFromS', rec.bracketFromS, firstS - tick, rec.reason);
      check('entranceS', rec.entranceS, firstS, rec.reason);
      check('confirmationS', rec.confirmationS, firstS + observer.dwellS, rec.reason);
      const crossing = observer.disturbanceS + exactElapsedS;
      check('bracketsExactCrossing', rec.bracketFromS === null || rec.entranceS === null
        ? null : Number(rec.bracketFromS < crossing && crossing <= rec.entranceS), 1, rec.reason);
    }
  }
  return checks;
}

import * as edgeA5 from './beatPhaseFollower.ts';

/** Causality, continuous state across releases, and input/solver guards. */
export function runA5Edges(tolerances: Readonly<Record<string, number>> = {}): A5Check[] {
  const rows: A5Check[] = [];
  function compare(name: string, observed: number | null, expected: number | null): void {
    rows.push(a5Check('edge.' + name, observed, expected, tolerances));
  }
  function flag(name: string, holds: boolean): void { compare(name, Number(holds), 1); }
  function rejects(name: string, f: () => unknown): void {
    try { f(); } catch (e) { if (e instanceof RangeError) { flag(name, true); return; } throw e; }
    flag(name, false);
  }
  const make = edgeA5.createBeatPhaseFollower;
  const track = {featureId: 'pulse', startS: 0, endS: 4, maxAgeS: 2};
  const base = {track, initialPhaseRad: 0, omegaP: 2, coupling: 1.5, maxStepS: 1 / 128, maxSteps: 2048};
  const on = {...base, enabled: true};
  const a = {featureId: 'pulse', unit: 'rad' as const, windowStartS: 0, timeS: 0,
    windowEndS: 0, availableS: 0, valid: true, phaseRad: 0, omegaRadPerS: 2};
  const jump = {...a, windowStartS: 0.25, timeS: 0.5, windowEndS: 0.75,
    availableS: 1, phaseRad: 1 + Math.PI / 2};
  const missing = {...a, timeS: 1.5, windowEndS: 1.5, availableS: 1.5,
    valid: false, phaseRad: null, omegaRadPerS: null, reason: 'gap'};
  const samples = [a, jump, missing];
  const off = make(base, samples).read(0);
  flag('defaultOff', off.status === 'disabled' && off.phasePRad === null
    && off.velocityRadPerS === null && off.errorRad === null && off.sample === null);
  for (const sign of [1, -1]) {
    const p = sign * (Math.PI - 0.125);
    const x = make({...on, initialPhaseRad: p}, [{...a, phaseRad: -p}]).read(0);
    compare('wrap.' + sign, x.errorRad, sign * 0.25);
    compare('antipode.' + sign, edgeA5.wrapPhase(sign * Math.PI), -Math.PI);
  }
  const run = make(on, samples);
  const prefix = make(on, [a]);
  const before = run.read(0.875);
  flag('noFutureRecord', before.sample?.timeS === 0);
  compare('noFuturePhase', before.phasePRad, prefix.read(0.875).phasePRad);
  compare('noFutureVelocity', before.velocityRadPerS, 2);
  const at = run.read(1);
  compare('noTeleport', at.phasePRad, 2);
  compare('ageCompensatedPhase', at.errorRad, Math.PI / 2);
  compare('velocityAtRelease', at.velocityRadPerS, 3.5);
  // A later, off-grid release must not repartition driven steps in the past.
  const tilted = {...a, phaseRad: 1};
  const shifted = {...jump, availableS: 1.013};
  const driven = make(on, [tilted]);
  const changed = make(on, [tilted, shifted]);
  compare('causalGrid', changed.read(1.012).phasePRad, driven.read(1.012).phasePRad);
  compare('causalBoundary', changed.read(1.013).phasePRad, driven.read(1.013).phasePRad);
  const coalesced = make(on, [{...a, availableS: 1}, jump]).read(1);
  compare('simultaneousRelease', coalesced.sample?.timeS ?? null, jump.timeS);
  const tooLate = make(on, [{...a, availableS: 2.25}]).read(2.25);
  flag('staleOnArrival', tooLate.status === 'stale' && tooLate.errorRad === null);
  const lateOnly = make(on, [jump]);
  const early = lateOnly.read(0.875);
  flag('notArrived', early.status === 'not-arrived' && early.sample === null && early.errorRad === null);
  compare('beforeReleaseFree', early.phasePRad, 1.75);
  const gap = run.read(1.5);
  flag('missing', gap.status === 'missing' && gap.reason === 'gap' && gap.errorRad === null);
  compare('missingFree', run.read(2.25).phasePRad, gap.phasePRad === null ? null : gap.phasePRad + 1.5);
  const expired = lateOnly.read(2.5);
  flag('ageFromRepresentative', expired.status === 'stale' && expired.errorRad === null);
  compare('staleFreeVelocity', expired.velocityRadPerS, 2);
  compare('staleFree', lateOnly.read(3.5).phasePRad, expired.phasePRad === null ? null : expired.phasePRad + 2);
  compare('zeroCouplingUnwrapped', make({...on, coupling: 0}, samples).read(3.75).phasePRad, 7.5);
  const dense = make(on, samples);
  for (let j = 0; j < 90; ++j) dense.read(j / 67);
  const probe = 1.371;
  const direct = make(on, samples).read(probe);
  compare('queryCadence', dense.read(probe).phasePRad, direct.phasePRad);
  compare('reverseQuery', run.read(probe).phasePRad, direct.phasePRad);
  const src = {...jump};
  const cfg = {...on, track: {...track}};
  const snap = make(cfg, [a, src, missing]);
  src.phaseRad = 0; cfg.track.endS = 0.5; cfg.omegaP = 0;
  compare('snapshotPhase', snap.read(probe).phasePRad, direct.phasePRad);
  compare('snapshotSample', snap.read(probe).sample?.phaseRad ?? null, jump.phaseRad);
  rejects('endExcluded', () => run.read(track.endS));
  rejects('beforeStart', () => run.read(-1));
  rejects('nonFiniteTime', () => run.read(NaN));
  rejects('badWindow', () => make(on, [{...jump, windowEndS: 1.25}]));
  rejects('badOrder', () => make(on, [jump, a]));
  rejects('wrongTrack', () => make(on, [{...a, featureId: 'other'}]));
  rejects('invalidWithPhase', () => make(on, [{...a, valid: false}]));
  rejects('nonFinitePhase', () => make(on, [{...a, phaseRad: Infinity}]));
  rejects('badStep', () => make({...on, maxStepS: 0}, samples));
  rejects('budget', () => make({...on, maxSteps: 1}, samples));
  return rows;
}

import * as recoveryA5 from './beatPhaseFollower.ts';

/** Synthetic observations isolate the recovery meter from the integrator.
 * Times, bands and dwell below define stimuli, not acceptance tolerances. */
export function runA5Recovery(tolerances: Readonly<Record<string, number>> = {}): A5Check[] {
  const out: A5Check[] = [];
  function add(name: string, actual: number | null, ref: number): void {
    out.push(a5Check('recovery.' + name, actual, ref, tolerances));
  }
  const {stablePhaseLag: lag, observePhaseRecovery: read} = recoveryA5;
  add('positive-lag-rad', lag(5, 4, 2), Math.PI / 6);
  add('negative-lag-rad', lag(3, 4, 2), -Math.PI / 6);
  const c = {disturbanceS: 8, targetRad: 0, bandRad: 0.1, dwellS: 2, maxObservationGapS: 1};
  const rows = (...e: (number | null)[]) => e.map((errorRad, i) => ({timeS: 8 + i, errorRad}));
  const initial = read(rows(-Math.PI + 0.02, Math.PI - 0.01, -Math.PI),
    {...c, targetRad: Math.PI - 0.03});
  const again = read([{timeS: 7, errorRad: 0}, ...rows(0.5, 0, 0.5, 0.1, 0, 0)], c);
  const restart = read(rows(0, null, 0, 0, 0), c);
  const interrupted = read(rows(0, null, 0, 0), c);
  const missingTick = read(rows(0, 0, 0, 0).filter(r => r.timeS !== 9), c);
  const pending = read(rows(0.5, 0.5, 0), c);
  const never = read(rows(0.5, 0.5, 0.5), c);
  for (const [name, r, entry, confirmed] of [
    ['initial', initial, 8, 10], ['reentry', again, 11, 13], ['restart', restart, 10, 12],
  ] as const) {
    add(name + '.entrance-s', r.entranceS, entry);
    add(name + '.confirmation-s', r.confirmationS, confirmed);
    add(name + '.elapsed-s', r.elapsedS, entry - c.disturbanceS);
  }
  add('reentry.bracket-from-s', again.bracketFromS, 10);
  function flag(name: string, value: boolean): void { add(name, Number(value), 1); }
  flag('no-attracting-lag', lag(4, 4, 0) === null && lag(2, 4, 2) === null && lag(7, 4, 2) === null);
  flag('initial-kind', initial.entranceKind === 'initial' && initial.bracketFromS === null);
  flag('reentry-kind', again.entranceKind === 'bracketed' && !again.coverageInterrupted);
  flag('left-censored', restart.entranceKind === 'left-censored'
    && restart.coverageInterrupted && restart.bracketFromS === null);
  flag('outside', never.status === 'not-observed' && never.elapsedS === null);
  for (const [name, r] of [['interrupted', interrupted], ['gap', missingTick],
    ['pending', pending], ['empty', read([], c)]] as const) {
    flag(name, r.status === 'insufficient-data' && r.elapsedS === null && !!r.reason);
  }
  function rejects(name: string, inspect: () => unknown): void {
    try { inspect(); } catch (e) {
      if (e instanceof RangeError) { flag(name, true); return; }
      throw e;
    }
    flag(name, false);
  }
  rejects('duplicate-tick', () => read([...rows(0, 0, 0), ...rows(0)], c));
  rejects('nonfinite', () => read(rows(0, NaN), c));
  rejects('invalid-gap', () => read(rows(0), {...c, maxObservationGapS: 0}));
  rejects('undefined-target', () => read(rows(0), {...c, targetRad: NaN}));
  return out;
}

/** No work at import; supply absolute tolerances by metric name if desired. */
export function runA5Checks(tolerances: Readonly<Record<string, number>> = {}): A5Check[] {
  return [...runA5Dynamics(tolerances),...runA5Edges(tolerances),...runA5Recovery(tolerances)];
}
