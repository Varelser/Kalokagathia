/**
 * Kalokagathia / 追286 A8 — spatial control from timestamped audio features.
 * No audio processing, renderer, host clock, solver, storage or external imports.
 * One clock (seconds) and Cartesian frame (metres) per field, converted upstream.
 * A one-way causal control model, not a solution of the acoustic wave equation.
 */
export type Vec3 = readonly [number, number, number];

export type SpatialFieldConfig = Readonly<{
  enabled?: boolean;
  clockId: string;
  frameId: string;
  radiusM: number;
  maxAgeS: number; // Age from the representative instant, not from availability.
  delay: Readonly<{ kind: 'instant' } | { kind: 'propagate'; speedMPerS: number }>;
  forcePerAmplitudeN?: Vec3;
  inflowPerAmplitudePerS?: number;
  appearancePerAmplitude?: number;
}>;

export type SpatialFeatureSample = Readonly<{
  id: string;
  sourceId: string;
  timeS: number;
  windowStartS: number;
  windowEndS: number;
  availableS: number;
  unit: '1'; // Dimensionless nonnegative amplitude; zero is a valid observation.
} & (
  | { valid: true; positionM: Vec3; amplitude: number }
  | { valid: false; positionM: null; amplitude: null }
)>;

export type SpatialFieldSegment = Readonly<{
  sample: Extract<SpatialFeatureSample, { valid: true }>;
  emitStartS: number;
  emitEndS: number;
}>;

type PreparedSpatialField = Readonly<{
  clockId: string;
  frameId: string;
  radiusM: number;
  speedMPerS: number | null;
  forcePerAmplitudeN: Vec3 | null;
  inflowPerAmplitudePerS: number | null;
  appearancePerAmplitude: number | null;
  segments: readonly SpatialFieldSegment[];
  sourceCount: number;
}>;

function requireSpatialId(value: string, label: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(label + ': expected a nonblank identifier');
  }
}

function readVec3(value: Vec3, label: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) throw new TypeError(label + ': expected xyz');
  const [x, y, z] = value;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError(label + ': expected three finite coordinates');
  }
  return Object.freeze([x, y, z] as const);
}

function spatialGain(value: number | undefined, label: string): number | null {
  if (value === undefined) return null; // Unrouted, distinct from an explicit zero gain.
  if (!Number.isFinite(value) || value < 0) throw new RangeError(label + ': expected finite nonnegative gain');
  return value;
}

function spatialSnapshot(row: SpatialFeatureSample): SpatialFeatureSample {
  if (!row || typeof row !== 'object') throw new TypeError('missing feature report');
  const {id, sourceId, timeS, windowStartS, windowEndS, availableS, unit} = row;
  requireSpatialId(id, 'sample.id');
  requireSpatialId(sourceId, 'sample.sourceId');
  if (unit !== '1') throw new TypeError('expected unit 1: ' + id);
  if (![windowStartS, timeS, windowEndS, availableS].every(Number.isFinite) ||
      windowStartS > timeS || timeS > windowEndS || windowEndS > availableS) {
    throw new RangeError('invalid analysis window, time or availability: ' + id);
  }
  const base = {id, sourceId, timeS, windowStartS, windowEndS, availableS, unit} as const;
  if (row.valid === false && row.positionM === null && row.amplitude === null) {
    return Object.freeze({...base, valid: false as const, positionM: null, amplitude: null});
  }
  if (row.valid !== true) throw new TypeError('expected valid report or explicit null gap: ' + id);
  const amplitude = row.amplitude;
  if (!Number.isFinite(amplitude) || amplitude < 0) throw new RangeError('invalid amplitude: ' + id);
  const positionM = readVec3(row.positionM, 'positionM: ' + id);
  return Object.freeze({...base, valid: true as const, positionM, amplitude});
}

/**
 * Build half-open zero-order holds in emission time. A newer report, including
 * an explicit gap, stops emission at its availability, never retrospectively.
 * Each held position stays attached to its own segment even after a source moves.
 */
function prepareSpatialField(
  config: SpatialFieldConfig, samples: readonly SpatialFeatureSample[],
): PreparedSpatialField {
  const {clockId, frameId, radiusM, maxAgeS, delay} = config;
  requireSpatialId(clockId, 'clockId');
  requireSpatialId(frameId, 'frameId');
  if (!Number.isFinite(radiusM) || radiusM <= 0 || !Number.isFinite(maxAgeS) || maxAgeS <= 0) {
    throw new RangeError('radiusM and maxAgeS must be finite and positive');
  }
  if (!delay || (delay.kind !== 'instant' && delay.kind !== 'propagate')) {
    throw new TypeError('expected instant or propagate delay');
  }
  const speedMPerS = delay.kind === 'instant' ? null : delay.speedMPerS;
  if (delay.kind === 'propagate' && (!Number.isFinite(speedMPerS) || speedMPerS === null || speedMPerS <= 0)) {
    throw new RangeError('propagation requires finite, positive speedMPerS');
  }
  const forcePerAmplitudeN = config.forcePerAmplitudeN === undefined
    ? null : readVec3(config.forcePerAmplitudeN, 'forcePerAmplitudeN');
  const inflowPerAmplitudePerS = spatialGain(config.inflowPerAmplitudePerS, 'inflowPerAmplitudePerS');
  const appearancePerAmplitude = spatialGain(config.appearancePerAmplitude, 'appearancePerAmplitude');
  if (!Array.isArray(samples)) throw new TypeError('expected an array of feature reports');
  const seen = new Set<string>();
  const groups = new Map<string, SpatialFeatureSample[]>();
  for (const input of samples) {
    const row = spatialSnapshot(input);
    if (seen.has(row.id)) throw new RangeError('duplicate sample ID: ' + row.id);
    seen.add(row.id);
    const group = groups.get(row.sourceId) ?? [];
    const prior = group[group.length - 1];
    if (prior && (row.availableS <= prior.availableS || row.timeS < prior.timeS)) {
      throw new RangeError('out-of-order or simultaneous reports for source: ' + row.sourceId);
    }
    group.push(row);
    groups.set(row.sourceId, group);
  }

  const segments: SpatialFieldSegment[] = [];
  // Fixed UTF-16 key order makes the sum independent of inter-source packet order.
  for (const sourceId of [...groups.keys()].sort()) {
    const reports = groups.get(sourceId)!;
    for (const [index, sample] of reports.entries()) {
      if (!sample.valid) continue;
      const expiryS = sample.timeS + maxAgeS;
      if (!Number.isFinite(expiryS) || expiryS <= sample.timeS) {
        throw new RangeError('unrepresentable expiry; rebase the clock: ' + sample.id);
      }
      const emitStartS = sample.availableS;
      const emitEndS = Math.min(expiryS, reports[index + 1]?.availableS ?? expiryS);
      if (emitStartS < emitEndS) segments.push(Object.freeze({sample, emitStartS, emitEndS}));
    }
  }
  return Object.freeze({
    clockId, frameId, radiusM, speedMPerS, forcePerAmplitudeN,
    inflowPerAmplitudePerS, appearancePerAmplitude,
    segments: Object.freeze(segments), sourceCount: groups.size,
  });
}


/** One spatial detector, or one particle in its actual generation, at this instant. */
export type SpatialFieldProbe = Readonly<{
  id: string;
  generation: number;
  timeS: number;
  positionM: Vec3;
  clockId: string;
  frameId: string;
}>;

export type SpatialFieldArrival = Readonly<{
  sourceId: string;
  sampleId: string;
  distanceM: number;
  delayS: number;
  /** At the queried position, not along a trajectory. Both endS and emitEndS
   * are provisional horizons from the data available now, not realized stops. */
  startS: number;
  endS: number;
  kernel: number;
  contribution: number;
  emitStartS: number;
  emitEndS: number;
}>;

export type SpatialFieldReading = Readonly<{
  status: 'disabled' | 'no-arrival' | 'partial' | 'available';
  probe: SpatialFieldProbe;
  /** Distinct sources first reported by probe.timeS (including explicit gaps). */
  sourceCount: number;
  /** Of those, distinct sources with arrivals, including silence or zero kernel. */
  knownSourceCount: number;
  field: number | null;
  /** Continuous local commands only. No integration, spawns, or rendering here. */
  forceN: Vec3 | null;
  inflowPerS: number | null;
  appearance: number | null;
  arrivals: readonly SpatialFieldArrival[];
}>;

export type SpatialFeatureField = Readonly<{
  enabled: boolean;
  sample: (probe: SpatialFieldProbe) => SpatialFieldReading;
}>;

function snapshotSpatialProbe(probe: SpatialFieldProbe): SpatialFieldProbe {
  if (!probe || typeof probe !== 'object') throw new TypeError('missing probe');
  const { id, generation, timeS, positionM, clockId, frameId } = probe;
  requireSpatialId(id, 'probe.id');
  requireSpatialId(clockId, 'probe.clockId');
  requireSpatialId(frameId, 'probe.frameId');
  if (!Number.isSafeInteger(generation) || generation < 0 || !Number.isFinite(timeS)) {
    throw new RangeError('invalid probe generation or time');
  }
  return Object.freeze({ id, generation, timeS, positionM: readVec3(positionM, 'probe.positionM'),
    clockId, frameId });
}

function finiteSpatialValue(x: number, label: string): number {
  if (!Number.isFinite(x)) throw new RangeError('non-finite ' + label);
  return x === 0 ? 0 : x;
}

/**
 * A causal, non-consuming sample of a time-stamped feature book. Each valid
 * report emits from its own held position. Changing position cannot teleport
 * earlier emissions: two transported segments of one source can overlap, or
 * neither can be in flight at the current receiver. This is a control model,
 * not a physical acoustic solver or an assumption about the speed of sound.
 *
 * Receivers are resampled at their current positions, with time and distance
 * in the declared common clock / coordinate frame. All intervals are [start,end).
 * Reported ends are horizons known as of the query, not future commands.
 * Repeated queries do not accumulate impulses or change any playback cursor.
 */
export function createSpatialFeatureField(
  config: SpatialFieldConfig,
  samples: readonly SpatialFeatureSample[],
): SpatialFeatureField {
  if (!config || typeof config !== 'object') throw new TypeError('missing spatial field config');
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean') {
    throw new TypeError('enabled must be boolean');
  }
  const compiled = config.enabled === true ? prepareSpatialField(config, samples) : null;
  const maxAgeS = compiled ? config.maxAgeS : 0;
  // Register each validated source only once its first report (valid or not)
  // is knowable. A future source must not affect current coverage or status.
  const firstReports = new Map<string, number>();
  if (compiled) {
    for (const row of samples) {
      if (!firstReports.has(row.sourceId)) firstReports.set(row.sourceId, row.availableS);
    }
  }
  const publishedAt = [...firstReports.values()].sort((a, b) => a - b);
  function rosterSize(t: number): number {
    let lo = 0, hi = publishedAt.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (publishedAt[mid]! <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  const empty: readonly SpatialFieldArrival[] = Object.freeze([]);
  function sample(input: SpatialFieldProbe): SpatialFieldReading {
    const probe = snapshotSpatialProbe(input);
    if (!compiled) return Object.freeze({
      status: 'disabled', probe, sourceCount: 0, knownSourceCount: 0, field: null,
      forceN: null, inflowPerS: null, appearance: null, arrivals: empty,
    });
    if (probe.clockId !== compiled.clockId || probe.frameId !== compiled.frameId) {
      throw new RangeError('probe clock or coordinate frame does not match the field');
    }
    const { radiusM, speedMPerS } = compiled;
    const sourceCount = rosterSize(probe.timeS);
    const arrivals: SpatialFieldArrival[] = [];
    const known = new Set<string>();
    let total = 0, correction = 0;
    for (const segment of compiled.segments) {
      const { sample: origin, emitStartS } = segment;
      if (probe.timeS < emitStartS) continue; // Not available, even at zero distance.
      const p = probe.positionM, q = origin.positionM;
      const distanceM = finiteSpatialValue(
        Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), 'source distance');
      const delayS = speedMPerS === null ? 0
        : finiteSpatialValue(distanceM / speedMPerS, 'propagation delay');
      const startS = finiteSpatialValue(emitStartS + delayS, 'start of arrival');
      if (speedMPerS !== null && distanceM > 0 && !(startS > emitStartS)) {
        throw new RangeError('delay below time resolution; rebase the physical clock');
      }
      if (probe.timeS < startS) continue;
      // A later report can shorten this horizon, but until available it must
      // not be observable through diagnostic metadata, even in a full replay.
      const emitEndS = segment.emitEndS <= probe.timeS
        ? segment.emitEndS : origin.timeS + maxAgeS;
      const endS = finiteSpatialValue(emitEndS + delayS, 'end of arrival');
      if (!(endS > startS) || (delayS > 0 && !(endS > emitEndS))) {
        throw new RangeError('arrival interval below time resolution; rebase the physical clock');
      }
      if (probe.timeS >= endS) continue;
      const kernel = distanceM >= radiusM ? 0 : (radiusM - distanceM) / radiusM;
      const contribution = finiteSpatialValue(origin.amplitude * kernel, 'local contribution');
      // Stable, deterministic series order; do not average or renormalize by coverage.
      const next = finiteSpatialValue(total + contribution, 'field accumulation');
      correction += total >= contribution
        ? (total - next) + contribution : (contribution - next) + total;
      total = next;
      known.add(origin.sourceId); // Silence and outside-support samples are known zeros.
      arrivals.push(Object.freeze({ sourceId: origin.sourceId, sampleId: origin.id,
        distanceM, delayS, startS, endS, kernel, contribution, emitStartS, emitEndS }));
    }
    const knownSourceCount = known.size;
    if (!knownSourceCount) return Object.freeze({
      status: 'no-arrival', probe, sourceCount, knownSourceCount, field: null,
      forceN: null, inflowPerS: null, appearance: null, arrivals: empty,
    });
    const field = finiteSpatialValue(total + correction, 'field');
    const scale = (gain: number) => finiteSpatialValue(field * gain, 'command');
    const axis = compiled.forcePerAmplitudeN;
    const forceN: Vec3 | null = axis === null ? null :
      Object.freeze([scale(axis[0]), scale(axis[1]), scale(axis[2])] as const);
    return Object.freeze({
      status: knownSourceCount === sourceCount ? 'available' : 'partial',
      probe, sourceCount, knownSourceCount, field, forceN,
      inflowPerS: compiled.inflowPerAmplitudePerS === null ? null : scale(compiled.inflowPerAmplitudePerS),
      appearance: compiled.appearancePerAmplitude === null ? null : scale(compiled.appearancePerAmplitude),
      arrivals: Object.freeze(arrivals),
    });
  }
  return Object.freeze({ enabled: compiled !== null, sample });
}
