/** A5. All acoustic and physical times are seconds on the same timeline. */
export interface BeatPhaseSample {
  readonly featureId: string;
  readonly unit: 'rad';
  readonly windowStartS: number;
  readonly windowEndS: number;
  readonly timeS: number;
  readonly availableS: number;
  readonly valid: boolean;
  readonly phaseRad: number | null;
  readonly omegaRadPerS: number | null;
  readonly reason?: string;
}
export interface BeatTrackConfig {
  readonly featureId: string;
  readonly startS: number;
  readonly endS: number;
  readonly maxAgeS: number;
}
export interface BeatPhaseSegment {
  readonly startS: number;
  readonly endS: number;
  readonly status: 'valid' | 'not-arrived' | 'missing' | 'stale';
  readonly phaseAtStartRad: number | null;
  readonly omegaARadPerS: number | null;
  readonly sample: BeatPhaseSample | null;
  readonly reason: string | null;
}

/** Principal phase in [-π,π); zero is always +0. */
export function wrapPhase(rad: number): number {
  if (!Number.isFinite(rad)) throw new RangeError('A5: nonfinite angle');
  const turn = 2 * Math.PI;
  let x = rad % turn;
  if (x >= Math.PI) x -= turn;
  else if (x < -Math.PI) x += turn;
  return x === 0 ? 0 : x;
}

function beatLabel(x: unknown): x is string {
  return typeof x === 'string' && x.trim().length !== 0;
}

/**
 * Compile a contiguous [startS,endS) track, with no interpolation toward
 * future input. Strictly increasing representative times; nondecreasing
 * release times. Last representative wins on simultaneous release.
 * A missing sample cancels the previous hold. Age starts at timeS, not
 * availableS: late data may already be stale at release.
 */
export function compileBeatPhase(c: BeatTrackConfig,
  samples: readonly BeatPhaseSample[]): readonly BeatPhaseSegment[] {
  if (!c || !beatLabel(c.featureId) || !Array.isArray(samples)
    || ![c.startS, c.endS, c.endS - c.startS, c.maxAgeS].every(Number.isFinite)
    || !(c.startS < c.endS && c.maxAgeS > 0))
    throw new RangeError('A5: invalid beat track config or samples');
  const releases: BeatPhaseSample[] = [];
  for (const s of samples as readonly BeatPhaseSample[]) {
    if (!s || s.featureId !== c.featureId || s.unit !== 'rad'
      || ![s.windowStartS, s.timeS, s.windowEndS, s.availableS].every(Number.isFinite)
      || !(s.windowStartS <= s.timeS && s.timeS <= s.windowEndS && s.windowEndS <= s.availableS)
      || typeof s.valid !== 'boolean'
      || (s.valid
        ? !Number.isFinite(s.phaseRad) || !Number.isFinite(s.omegaRadPerS)
          || s.omegaRadPerS === null || s.omegaRadPerS < 0
        : s.phaseRad !== null || s.omegaRadPerS !== null)
      || (s.reason !== undefined && !beatLabel(s.reason)))
      throw new RangeError('A5: malformed beat, units or timestamps');
    const expiry = s.timeS + c.maxAgeS;
    if (s.valid && (!Number.isFinite(expiry) || expiry <= s.timeS))
      throw new RangeError('A5: unrepresentable expiry');
    const prev = releases[releases.length - 1];
    if (prev && (s.timeS <= prev.timeS || s.availableS < prev.availableS))
      throw new RangeError('A5: out-of-order beat');
    if (prev && s.availableS === prev.availableS) releases.pop();
    releases.push(Object.freeze({
      featureId: s.featureId, unit: s.unit, windowStartS: s.windowStartS,
      windowEndS: s.windowEndS, timeS: s.timeS, availableS: s.availableS,
      valid: s.valid, phaseRad: s.phaseRad, omegaRadPerS: s.omegaRadPerS,
      ...(s.reason === undefined ? {} : {reason: s.reason})
    }));
  }

  const segments: BeatPhaseSegment[] = [];
  let cursor = c.startS;
  function emit(endS: number, status: BeatPhaseSegment['status'],
    sample: BeatPhaseSample | null): void {
    if (endS <= cursor) return;
    let phaseAtStartRad: number | null = null;
    let omegaARadPerS: number | null = null;
    if (status === 'valid') {
      const s = sample!;
      omegaARadPerS = s.omegaRadPerS!;
      if (!Number.isFinite(omegaARadPerS * (endS - s.timeS)))
        throw new RangeError('A5: unrepresentable phase advance');
      phaseAtStartRad = wrapPhase(wrapPhase(s.phaseRad!)
        + wrapPhase(omegaARadPerS * (cursor - s.timeS)));
    }
    const reason = status === 'valid' ? null : status === 'missing'
      ? sample?.reason ?? 'missing' : status;
    segments.push(Object.freeze({startS: cursor, endS, status,
      phaseAtStartRad, omegaARadPerS, sample, reason}));
    cursor = endS;
  }
  for (let i = 0; i < releases.length; i++) {
    const s = releases[i]!;
    if (s.availableS >= c.endS) break;
    const until = Math.min(c.endS, releases[i + 1]?.availableS ?? c.endS);
    if (until <= cursor) continue;
    emit(s.availableS, 'not-arrived', null);
    if (!s.valid) emit(until, 'missing', s);
    else {
      emit(Math.min(until, s.timeS + c.maxAgeS), 'valid', s);
      emit(until, 'stale', s);
    }
  }
  emit(c.endS, 'not-arrived', null);
  return Object.freeze(segments);
}

/** endS is admitted only as this segment's left limit for integration.
 *  For a boundary observation, use the segment starting there instead. */
export function phaseInBeatSegment(seg: BeatPhaseSegment, t: number): number | null {
  if (!Number.isFinite(t) || !(seg.startS <= t && t <= seg.endS))
    throw new RangeError('A5: time outside beat segment');
  if (seg.status !== 'valid') return null;
  if (seg.phaseAtStartRad === null || seg.omegaARadPerS === null)
    throw new RangeError('A5: missing phase or tempo');
  return wrapPhase(seg.phaseAtStartRad + wrapPhase(seg.omegaARadPerS * (t - seg.startS)));
}

export interface PhaseFollowerConfig {
  readonly enabled?: boolean;
  readonly track: BeatTrackConfig;
  readonly initialPhaseRad: number;
  readonly omegaP: number;      // signed natural angular velocity, rad/s
  readonly coupling: number;    // attractive K >= 0, rad/s
  readonly maxStepS: number;    // RK4 grid spacing, seconds
  readonly maxSteps: number;    // whole-track budget of forced RK4 steps
}
export interface PhaseReading {
  readonly timeS: number;
  readonly status: BeatPhaseSegment['status'] | 'disabled';
  readonly phasePRad: number | null;       // unwrapped physical phase
  readonly phaseARad: number | null;       // principal audio phase
  readonly omegaARadPerS: number | null;
  readonly velocityRadPerS: number | null; // instantaneous dφp/dt
  readonly errorRad: number | null;        // signed wrap(φa − φp)
  readonly sample: BeatPhaseSample | null;
  readonly reason: string | null;
}
export interface BeatPhaseFollower {
  readonly read: (timeS: number) => PhaseReading;
}
interface PhaseAnchor {
  readonly t: number;
  readonly p: number;
  readonly seg: BeatPhaseSegment;
}

function finiteFollowerValue(x: number): number {
  if (!Number.isFinite(x)) throw new RangeError('A5: unrepresentable follower value');
  return x;
}

/**
 * Compile once on the physical time axis. Read order and display frequency
 * cannot perturb φp. Large unwrapped times/angles lose binary64 precision:
 * use local seconds and keep the horizon short enough to resolve each step.
 */
export function createBeatPhaseFollower(config: PhaseFollowerConfig,
  samples: readonly BeatPhaseSample[]): BeatPhaseFollower {
  if (!config || (config.enabled !== undefined && typeof config.enabled !== 'boolean'))
    throw new RangeError('A5: invalid enabled flag');
  if (config.enabled !== true) {
    return Object.freeze({read(timeS: number): PhaseReading {
      return Object.freeze({timeS: finiteFollowerValue(timeS), status: 'disabled',
        phasePRad: null, phaseARad: null, omegaARadPerS: null, velocityRadPerS: null,
        errorRad: null, sample: null, reason: 'disabled'});
    }});
  }
  const {initialPhaseRad, omegaP, coupling, maxStepS, maxSteps} = config;
  if (![initialPhaseRad, omegaP, coupling, maxStepS].every(Number.isFinite)
    || coupling < 0 || maxStepS <= 0 || !Number.isSafeInteger(maxSteps) || maxSteps <= 0)
    throw new RangeError('A5: invalid phase, frequency, coupling or integration budget');
  const segments = compileBeatPhase(config.track, samples);
  const {startS, endS} = config.track;
  const anchors: PhaseAnchor[] = [];

  function velocity(delta: number): number {
    return finiteFollowerValue(omegaP + coupling * Math.sin(delta));
  }
  function advance(a: PhaseAnchor, t: number): number {
    // Even the rounding of the free control is independent of beat releases.
    if (coupling === 0) return finiteFollowerValue(initialPhaseRad + omegaP * (t - startS));
    const h = t - a.t;
    if (h === 0) return a.p;
    if (a.seg.status !== 'valid') return finiteFollowerValue(a.p + omegaP * h);
    // During this step the old segment's tempo is constant. Evaluate the RK4
    // stages in relative phase; k4 uses its left limit, never the next beat.
    const delta = wrapPhase(phaseInBeatSegment(a.seg, a.t)! - wrapPhase(a.p));
    const omegaA = a.seg.omegaARadPerS!;
    const stage = (v: number, dt: number) =>
      velocity(wrapPhase(delta + wrapPhase((omegaA - v) * dt)));
    const k1 = velocity(delta);
    const k2 = stage(k1, h / 2);
    const k3 = stage(k2, h / 2);
    const k4 = stage(k3, h);
    const rate = (k1 / 6 + k4 / 6) + (k2 / 3 + k3 / 3);
    return finiteFollowerValue(a.p + h * rate);
  }

  let p = initialPhaseRad;
  let steps = 0;
  for (const seg of segments) {
    let t = seg.startS;
    if (seg.status !== 'valid' || coupling === 0) {
      const a = {t, p, seg};
      anchors.push(a);
      p = advance(a, seg.endS);
      continue;
    }
    const span = seg.endS - t;
    if (span / maxStepS > (maxSteps - steps) + 1)
      throw new RangeError('A5: RK4 step budget exceeded');
    // Do not redistribute h to fit a later release: a new future beat may
    // shorten only the last step, never change the already-consumed prefix.
    for (let n = 1; t < seg.endS; n++) {
      if (++steps > maxSteps) throw new RangeError('A5: RK4 step budget exceeded');
      const next = Math.min(seg.endS, seg.startS + n * maxStepS);
      if (!(next > t)) throw new RangeError('A5: RK4 clock cannot advance');
      const a = {t, p, seg};
      anchors.push(a);
      p = advance(a, next);
      t = next;
    }
  }

  function read(timeS: number): PhaseReading {
    if (!Number.isFinite(timeS) || !(startS <= timeS && timeS < endS))
      throw new RangeError('A5: time outside follower horizon');
    let lo = 0, hi = anchors.length;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (anchors[mid]!.t <= timeS) lo = mid;
      else hi = mid;
    }
    const a = anchors[lo]!;
    const phasePRad = advance(a, timeS);
    const phaseARad = phaseInBeatSegment(a.seg, timeS);
    const errorRad = phaseARad === null ? null : wrapPhase(phaseARad - wrapPhase(phasePRad));
    const velocityRadPerS = errorRad === null || coupling === 0 ? omegaP : velocity(errorRad);
    const {status, omegaARadPerS, sample, reason} = a.seg;
    return Object.freeze({timeS, status, phasePRad, phaseARad, omegaARadPerS,
      velocityRadPerS, errorRad, sample, reason});
  }
  return Object.freeze({read});
}

/** Stable signed lag (audio minus particle) for a constant drive.
 * There is no attractive branch at the marginal equality or at K = 0. */
export function stablePhaseLag(omegaA: number, omegaP: number, coupling: number): number | null {
  if (![omegaA, omegaP, coupling].every(Number.isFinite) || coupling < 0)
    throw new RangeError('A5: invalid angular rate or coupling');
  const detuning = omegaA - omegaP;
  return Math.abs(detuning) < coupling ? Math.asin(detuning / coupling) : null;
}

export interface PhaseRecoveryConfig {
  readonly disturbanceS: number;
  readonly targetRad: number;
  readonly bandRad: number;
  readonly dwellS: number;
  readonly maxObservationGapS: number;
}
export interface PhaseRecovery {
  readonly status: 'observed' | 'not-observed' | 'insufficient-data';
  readonly entranceS: number | null;
  readonly confirmationS: number | null;
  readonly elapsedS: number | null;
  readonly bracketFromS: number | null;
  readonly entranceKind: 'initial' | 'bracketed' | 'left-censored' | null;
  readonly coverageInterrupted: boolean;
  readonly reason: string | null;
}

/**
 * Use ONE post-disturbance constant-target window. Include the right-hand
 * sample at disturbanceS and a null error for every unavailable interval.
 * The first qualifying sampled run is reported, not a continuous lock
 * between samples. elapsedS is to its first sample, NOT to confirmation.
 * bracketFromS is the immediately preceding contiguous outside sample.
 * After a gap, an earlier episode cannot be excluded. No interpolation.
 */
export function observePhaseRecovery(
  rows: ReadonlyArray<{readonly timeS: number; readonly errorRad: number | null}>,
  config: PhaseRecoveryConfig,
): PhaseRecovery {
  const {disturbanceS, targetRad, bandRad, dwellS, maxObservationGapS} = config;
  if (![disturbanceS, targetRad, bandRad, dwellS, maxObservationGapS].every(Number.isFinite)
    || bandRad < 0 || bandRad >= Math.PI || dwellS <= 0 || maxObservationGapS <= 0)
    throw new RangeError('A5: invalid recovery window');
  let last = -Infinity;
  for (const r of rows) {
    if (!r || !Number.isFinite(r.timeS) || r.timeS <= last
      || (r.errorRad !== null && !Number.isFinite(r.errorRad))
      || (r.timeS >= disturbanceS && !Number.isFinite(r.timeS - disturbanceS)))
      throw new RangeError('A5: invalid or unordered recovery samples');
    last = r.timeS;
  }
  const target = wrapPhase(targetRad);
  let prev: number | null = null;
  let start: number | null = null;
  let bracket: number | null = null;
  let interrupted = false;
  for (const {timeS: t, errorRad} of rows) {
    if (t < disturbanceS) continue;
    if (errorRad === null || (prev === null ? t !== disturbanceS : t > prev + maxObservationGapS)) {
      interrupted = true;
      prev = start = null;
      if (errorRad === null) continue;
    }
    if (Math.abs(wrapPhase(wrapPhase(errorRad) - target)) > bandRad) {
      start = null;
    } else if (start === null) {
      start = t;
      bracket = prev;
    } else if (t >= start + dwellS) {
      return {status: 'observed', entranceS: start, confirmationS: t,
        elapsedS: start - disturbanceS, bracketFromS: bracket,
        entranceKind: start === disturbanceS ? 'initial' : bracket === null ? 'left-censored' : 'bracketed',
        coverageInterrupted: interrupted, reason: null};
    }
    prev = t;
  }
  const reason = last < disturbanceS ? 'no-post-disturbance-samples'
    : interrupted ? 'coverage-interrupted'
    : last < disturbanceS + dwellS ? 'short-window'
    : start !== null ? 'unfinished-dwell' : null;
  return {status: reason === null ? 'not-observed' : 'insufficient-data',
    entranceS: null, confirmationS: null, elapsedS: null, bracketFromS: null, entranceKind: null,
    coverageInterrupted: interrupted, reason: reason ?? 'no-sustained-entry-in-window'};
}
