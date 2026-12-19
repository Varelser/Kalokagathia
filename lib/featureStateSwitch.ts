// A6 input contract: timestamps are seconds on one common clock.
export interface SwitchTrackConfig {
  readonly featureId: string;
  readonly unit: string;
  readonly startS: number;
  readonly endS: number;
  readonly maxAgeS: number;
}

export interface SwitchFeature {
  readonly featureId: string;
  readonly unit: string;
  readonly windowStartS: number;
  readonly windowEndS: number;
  readonly timeS: number;
  readonly availableS: number;
  readonly valid: boolean;
  readonly value: number | null;
  readonly reason?: string;
}

export interface SwitchSegment {
  readonly startS: number;
  readonly endS: number;
  readonly status: 'valid' | 'not-arrived' | 'missing' | 'stale';
  readonly value: number | null;
  readonly sample: SwitchFeature | null;
  readonly reason: string | null;
}

function switchTrackLabel(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Causal zero-order hold on [startS,endS). Only released information can act.
 * A valid observation expires at timeS + maxAgeS, not availableS + maxAgeS.
 * A missing report invalidates the hold until the next report, without fallback.
 * Include the predecessor when compiling a clipped interval. Equal release
 * times use the latest representative sample, with no transient intermediate.
 */
export function compileSwitchTrack(
  config: SwitchTrackConfig,
  samples: readonly SwitchFeature[],
): readonly SwitchSegment[] {
  const {featureId, unit, startS, endS, maxAgeS} = config;
  if (!switchTrackLabel(featureId) || !switchTrackLabel(unit))
    throw new TypeError('A6: featureId and unit must be nonempty');
  if (![startS, endS, endS - startS, maxAgeS].every(Number.isFinite) ||
      !(endS > startS && maxAgeS > 0))
    throw new RangeError('A6: finite ordered horizon and positive maxAgeS required');
  if (!Array.isArray(samples)) throw new TypeError('A6: expected sample array');
  const releases: SwitchFeature[] = [];
  for (const sample of samples as readonly SwitchFeature[]) {
    const {windowStartS, windowEndS, timeS, availableS, valid, value, reason} = sample;
    if (sample.featureId !== featureId || sample.unit !== unit)
      throw new TypeError('A6: featureId or unit mismatch');
    if (![windowStartS, windowEndS, timeS, availableS].every(Number.isFinite) ||
        !(windowStartS <= timeS && timeS <= windowEndS && windowEndS <= availableS))
      throw new RangeError('A6: invalid feature window, representative time or release');
    const previous = releases[releases.length - 1];
    if (previous && (timeS <= previous.timeS || availableS < previous.availableS))
      throw new RangeError('A6: representative times must increase and releases cannot regress');
    if (typeof valid !== 'boolean' || (valid ? !Number.isFinite(value) : value !== null) ||
        (reason !== undefined && !switchTrackLabel(reason)))
      throw new TypeError('A6: expected finite valid value or explicit null for missing');
    if (valid && (!Number.isFinite(timeS + maxAgeS) || timeS + maxAgeS <= timeS))
      throw new RangeError('A6: freshness endpoint is not representable');
    const copy: SwitchFeature = Object.freeze({
      featureId, unit, windowStartS, windowEndS, timeS, availableS, valid, value,
      ...(reason === undefined ? {} : {reason}),
    });
    if (previous && availableS === previous.availableS) releases[releases.length - 1] = copy;
    else releases.push(copy);
  }

  const segments: SwitchSegment[] = [];
  let cursor = startS;
  function emit(until: number, status: SwitchSegment['status'], sample: SwitchFeature | null): void {
    if (until <= cursor) return;
    segments.push(Object.freeze({
      startS: cursor, endS: until, status, sample,
      value: status === 'valid' ? sample!.value : null,
      reason: status === 'valid' ? null : status === 'missing' ? sample?.reason ?? 'missing' : status,
    }));
    cursor = until;
  }
  for (let i = 0; i < releases.length; i++) {
    const sample = releases[i]!;
    if (sample.availableS >= endS) break;
    const until = Math.min(endS, releases[i + 1]?.availableS ?? endS);
    if (until <= cursor) continue;
    emit(sample.availableS, 'not-arrived', null);
    if (sample.valid) {
      emit(Math.min(until, sample.timeS + maxAgeS), 'valid', sample);
      emit(until, 'stale', sample);
    } else emit(until, 'missing', sample);
  }
  emit(endS, 'not-arrived', null);
  return Object.freeze(segments);
}


export type StateMode = 'low' | 'high';
export interface ModeSelection {
  readonly motionLaw: string;
  readonly controlGroup: string;
}
export interface StateSwitchConfig {
  readonly enabled?: boolean;
  readonly track: SwitchTrackConfig;
  /** Stable, unique identity of this target/track epoch, not a render-frame ID. */
  readonly scopeId: string;
  readonly target: string;
  readonly initialMode: StateMode;
  readonly enterThreshold: number;
  readonly returnThreshold: number;
  readonly enterDwellS: number;
  readonly returnDwellS: number;
  readonly modes: { readonly low: ModeSelection; readonly high: ModeSelection };
}
export interface StateSwitchReading {
  readonly timeS: number;
  readonly status: SwitchSegment['status'] | 'disabled';
  readonly mode: StateMode | null;
  readonly selection: ModeSelection | null;
  readonly value: number | null;
  readonly pendingSinceS: number | null;
  /** Deadline if qualification continues, not a prediction of future input. */
  readonly dueS: number | null;
  readonly sample: SwitchFeature | null;
  readonly reason: string | null;
}
export interface StateSwitchEvent {
  readonly id: string;
  readonly target: string;
  readonly timeS: number;
  readonly from: StateMode;
  readonly to: StateMode;
  readonly selection: ModeSelection;
  readonly qualifiedSinceS: number;
  /** Source that started this uninterrupted dwell, not the one at delivery. */
  readonly sample: SwitchFeature | null;
}
export interface HistoryStateSwitch {
  readonly read: (timeS: number) => StateSwitchReading;
  readonly transitions: (fromS: number, toS: number) => readonly StateSwitchEvent[];
}
interface SwitchAnchor {
  readonly timeS: number;
  readonly segment: SwitchSegment;
  readonly mode: StateMode;
  readonly pendingSinceS: number | null;
  readonly dueS: number | null;
}
interface SwitchCandidate {
  readonly sinceS: number;
  readonly dueS: number;
  readonly sample: SwitchFeature;
}

function switchName(x: string): string {
  if (typeof x !== 'string' || !x.trim()) throw new RangeError('A6: empty or invalid identifier');
  return x;
}
function copySelection(m: ModeSelection): ModeSelection {
  if (!m) throw new RangeError('A6: missing mode selection');
  return Object.freeze({motionLaw: switchName(m.motionLaw), controlGroup: switchName(m.controlGroup)});
}
function switchIndex(items: readonly {readonly timeS: number}[], t: number, afterEqual: boolean): number {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const a = items[mid]!.timeS;
    if (a < t || (afterEqual && a === t)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Compile dwell intervals once, in seconds. No UI clock, no event consumption:
 * repeated queries return the same IDs. Observe [startS,endS); request
 * transitions(endS, Infinity) to recover a completion exactly on the last edge.
 * Use local times with representable deadlines; there is no time epsilon.
 */
export function createHistoryStateSwitch(
  config: StateSwitchConfig, samples: readonly SwitchFeature[]
): HistoryStateSwitch {
  if (!config || (config.enabled !== undefined && typeof config.enabled !== 'boolean'))
    throw new RangeError('A6: invalid enabled flag');
  const events: StateSwitchEvent[] = [];
  function transitions(fromS: number, toS: number): readonly StateSwitchEvent[] {
    if (!(Number.isFinite(fromS) || fromS === -Infinity)
      || !(Number.isFinite(toS) || toS === Infinity) || fromS > toS)
      throw new RangeError('A6: invalid event interval');
    return Object.freeze(events.slice(switchIndex(events, fromS, false), switchIndex(events, toS, false)));
  }
  if (config.enabled !== true) {
    return Object.freeze({transitions, read(timeS: number): StateSwitchReading {
      if (!Number.isFinite(timeS)) throw new RangeError('A6: invalid read time');
      return Object.freeze({timeS, status: 'disabled', mode: null, selection: null, value: null,
        pendingSinceS: null, dueS: null, sample: null, reason: 'disabled'});
    }});
  }

  const {scopeId, target, initialMode, enterThreshold, returnThreshold, enterDwellS, returnDwellS} = config;
  switchName(scopeId);
  switchName(target);
  if ((initialMode !== 'low' && initialMode !== 'high') || !config.modes)
    throw new RangeError('A6: invalid mode configuration');
  if (![enterThreshold, returnThreshold, enterDwellS, returnDwellS].every(Number.isFinite)
    || !(returnThreshold < enterThreshold) || enterDwellS <= 0 || returnDwellS <= 0)
    throw new RangeError('A6: expected ordered thresholds and positive dwell times');
  const modes = Object.freeze({low: copySelection(config.modes.low), high: copySelection(config.modes.high)});
  const segments = compileSwitchTrack(config.track, samples);
  const {startS, endS} = config.track;
  const anchors: SwitchAnchor[] = [];
  let mode: StateMode = initialMode;
  let pending: SwitchCandidate | null = null;

  for (const segment of segments) {
    const {value, sample} = segment;
    if (segment.status !== 'valid' || value === null || sample === null
      || !(mode === 'low' ? value >= enterThreshold : value <= returnThreshold)) {
      // Missing input is not zero. Cancel the pending timer, not the mode.
      pending = null;
    } else if (pending === null) {
      const sinceS = segment.startS;
      const dueS = sinceS + (mode === 'low' ? enterDwellS : returnDwellS);
      if (!Number.isFinite(dueS) || !(dueS > sinceS))
        throw new RangeError('A6: dwell deadline cannot be represented');
      pending = {sinceS, dueS, sample};
    }
    anchors.push({timeS: segment.startS, segment, mode,
      pendingSinceS: pending?.sinceS ?? null, dueS: pending?.dueS ?? null});

    // Finish the old interval BEFORE input replacement or expiry at a tie.
    // Disjoint guards imply at most one transition per constant segment.
    if (pending !== null && pending.dueS <= segment.endS) {
      const from: StateMode = mode;
      mode = from === 'low' ? 'high' : 'low';
      const timeS = pending.dueS;
      events.push(Object.freeze({id: JSON.stringify([scopeId, events.length]), target,
        timeS, from, to: mode, selection: modes[mode],
        qualifiedSinceS: pending.sinceS, sample: pending.sample}));
      pending = null;
      if (timeS < segment.endS)
        anchors.push({timeS, segment, mode, pendingSinceS: null, dueS: null});
    }
  }

  function read(timeS: number): StateSwitchReading {
    if (!Number.isFinite(timeS) || !(startS <= timeS && timeS < endS))
      throw new RangeError('A6: time outside switch horizon');
    const a = anchors[switchIndex(anchors, timeS, true) - 1]!;
    const {status, value, sample, reason} = a.segment;
    return Object.freeze({timeS, status, mode: a.mode, selection: modes[a.mode], value,
      pendingSinceS: a.pendingSinceS, dueS: a.dueS, sample, reason});
  }
  return Object.freeze({read, transitions});
}
