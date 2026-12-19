/** Isolated spatial/temporal diagnostics. Numerical thresholds are caller-owned. */
import {
  createSpatialFeatureField,
  type Vec3, type SpatialFieldConfig, type SpatialFeatureSample, type SpatialFieldProbe,
} from "./spatialFeatureField.ts";

export interface A8Observation {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function a8Check(tolerances: Readonly<Record<string, number>>, metric: string,
  observed: number | null, expected: number | null, reason?: string): A8Observation {
  const tolerance = Object.prototype.hasOwnProperty.call(tolerances, metric)
    ? tolerances[metric] ?? NaN : null;
  if (tolerance !== null && (!Number.isFinite(tolerance) || tolerance < 0)) {
    throw new RangeError(`Invalid tolerance for ${metric}`);
  }
  if ((observed !== null && !Number.isFinite(observed)) ||
      (expected !== null && !Number.isFinite(expected))) {
    throw new RangeError(`Non-finite observation or reference for ${metric}`);
  }
  const error = observed === null || expected === null ? null : Math.abs(observed - expected);
  if (error !== null && !Number.isFinite(error)) throw new RangeError(`Non-finite error: ${metric}`);
  return { metric, observed, expected, error, tolerance,
    pass: error === null || tolerance === null ? null : error <= tolerance,
    reason: reason ?? (error === null ? "no-comparable-observation-or-reference" : null) };
}

// A8: analytic, deterministic exchange experiment. Spatial coordinates in m;
// The two sources retain their amplitudes, IDs and availability. Only their
// left/right positions change. Both detectors and the moving probe use the
// same reference frame; no host state integration is performed here.
function a8Space(tolerances: Readonly<Record<string, number>>): A8Observation[] {
  const rows: A8Observation[] = [];
  function record(name: string, observed: number | null, expected: number): void {
    rows.push(a8Check(tolerances, 'space.' + name, observed, expected,
      observed === null ? 'missing observation' : undefined));
  }
  const common: SpatialFieldConfig = {
    enabled: true, clockId: 'physics', frameId: 'world',
    delay: { kind: 'instant' }, radiusM: 4, maxAgeS: 16,
  };
  const routed: SpatialFieldConfig = {
    ...common, forcePerAmplitudeN: [-2, 0.5, 3],
    inflowPerAmplitudePerS: 4, appearancePerAmplitude: 0.5,
  };
  const make = (id: string, x: number, amplitude: number): SpatialFeatureSample => ({
    id: 'report-' + id, sourceId: id, timeS: 1, windowStartS: 0.875,
    windowEndS: 1.125, availableS: 1.25, unit: '1', valid: true,
    positionM: [x, 0, 0], amplitude,
  });
  const left = [make('strong', -1, 0.75), make('weak', 1, 0.25)];
  const right = [make('strong', 1, 0.75), make('weak', -1, 0.25)];
  const a = createSpatialFeatureField(routed, left);
  const b = createSpatialFeatureField(routed, right);
  const probe = (id: string, positionM: Vec3, timeS: number): SpatialFieldProbe =>
    ({ id, generation: 7, positionM, timeS, clockId: 'physics', frameId: 'world' });
  const delta = (u: number | null, v: number | null) => u === null || v === null ? null : u - v;
  // A nonlocal, synchronous fake uses the same input total at every position.
  const uniform = (input: readonly SpatialFeatureSample[], at: SpatialFieldProbe) =>
    input.reduce((sum, sample) => sample.valid && sample.availableS <= at.timeS &&
      at.timeS < sample.timeS + common.maxAgeS ? sum + sample.amplitude : NaN, 0);
  const globalA = uniform(left, probe('uniform', [0, 0, 0], 2));
  const globalB = uniform(right, probe('uniform', [0, 0, 0], 2));
  record('leftTotal', globalA, 1);
  record('rightTotal', globalB, 1);
  record('global.exchangeDifference', globalB - globalA, 0);

  // Hand-derived field at x=-5..5: source tents divided by 4, weighted
  // by 3/4 and 1/4. The second arm must yield the exact mirror image.
  const sixteenths = [0, 3, 6, 10, 14, 12, 10, 6, 2, 1, 0];
  for (const [index, numerator] of sixteenths.entries()) {
    const x = index - 5;
    const at: Vec3 = [x, 0, 0];
    const expectedA = numerator / 16;
    const expectedB = sixteenths[10 - index]! / 16;
    const detector = probe('station:' + x, at, 2);
    const walker = probe('walker', at, 2 + index);
    const fixedA = a.sample(detector), fixedB = b.sample(detector);
    const movingA = a.sample(walker), movingB = b.sample(walker);
    const key = 'station.' + x + '.';
    record(key + 'fixedLeft', fixedA.field, expectedA);
    record(key + 'fixedRight', fixedB.field, expectedB);
    record(key + 'walkerLeft', movingA.field, expectedA);
    record(key + 'walkerRight', movingB.field, expectedB);
    record(key + 'swappedMinusOriginal', delta(fixedB.field, fixedA.field), expectedB - expectedA);
    record(key + 'minusUniform', delta(movingA.field, uniform(left, walker)), expectedA - 1);
    record(key + 'sourcesPresent', fixedA.knownSourceCount, 2);
  }
  const leftDetector = probe('left', [-1, 0, 0], 2);
  const rightDetector = probe('right', [1, 0, 0], 2);
  record('contrast.strongLeft', delta(a.sample(leftDetector).field, a.sample(rightDetector).field), 0.25);
  record('contrast.strongRight', delta(b.sample(leftDetector).field, b.sample(rightDetector).field), -0.25);
  record('contrast.synchronousUniform', uniform(left, leftDetector) - uniform(left, rightDetector), 0);
  record('threeDimensionalRadius', a.sample(probe('off-axis', [0, 2, 2], 4)).field, 0.25);
  // Separate lanes: command magnitude, not velocity, emitted count or displayed color.
  const saved = JSON.stringify(leftDetector);
  const combined = a.sample(leftDetector);
  record('force.xN', combined.forceN?.[0] ?? null, -1.75);
  record('force.yN', combined.forceN?.[1] ?? null, 0.4375);
  record('force.zN', combined.forceN?.[2] ?? null, 2.625);
  record('inflow.rate', combined.inflowPerS, 3.5);
  record('appearance.value', combined.appearance, 0.4375);
  const onlyLook = createSpatialFeatureField({ ...common, appearancePerAmplitude: 0.5 }, left)
    .sample(leftDetector);
  record('appearanceOnly.appearance', onlyLook.appearance, 0.4375);
  record('appearanceOnly.physicalCommands', Number(onlyLook.forceN !== null) +
    Number(onlyLook.inflowPerS !== null), 0);
  const onlyFlow = createSpatialFeatureField({ ...common, inflowPerAmplitudePerS: 4 }, left)
    .sample(leftDetector);
  record('flowOnly.rate', onlyFlow.inflowPerS, 3.5);
  record('flowOnly.otherCommands', Number(onlyFlow.forceN !== null) +
    Number(onlyFlow.appearance !== null), 0);
  const onlyForce = createSpatialFeatureField({ ...common, forcePerAmplitudeN: [-2, 0.5, 3] }, left)
    .sample(leftDetector);
  record('forceOnly.xN', onlyForce.forceN?.[0] ?? null, -1.75);
  record('forceOnly.otherCommands', Number(onlyForce.appearance !== null) +
    Number(onlyForce.inflowPerS !== null), 0);
  record('probeMutation', Number(JSON.stringify(leftDetector) !== saved), 0);
  return rows;
}

// One physical clock, two source positions, same total input. All times, distances
// and analytic test values below are synthetic data, not acceptance thresholds.
function a8Time(tolerances: Readonly<Record<string, number>>): A8Observation[] {
  const rows: A8Observation[] = [];
  const read = (name: string, actual: number | null | undefined, reference: number) => {
    rows.push(a8Check(tolerances, 'time.' + name, actual ?? null, reference,
      actual == null ? 'missing required observation' : undefined));
  };
  const truth = (name: string, condition: boolean) => read(name, Number(condition), 1);
  const config: SpatialFieldConfig = {
    enabled: true, frameId: 'stage', clockId: 'physical', radiusM: 8, maxAgeS: 8,
    delay: {kind: 'propagate', speedMPerS: 2}, forcePerAmplitudeN: [1, -2, 0],
    inflowPerAmplitudePerS: 1, appearancePerAmplitude: 1,
  };
  const record = (sourceId: string, x: number, amplitude: number, availableS = 2): SpatialFeatureSample => ({
    id: sourceId + ':' + availableS, sourceId, windowStartS: availableS - 1.25,
    timeS: availableS - 1, windowEndS: availableS - 0.75,
    availableS, unit: '1', valid: true, positionM: [x, 0, 0], amplitude,
  });
  const probe = (timeS: number, x: number): SpatialFieldProbe => ({
    id: 'receiver', generation: 7, clockId: config.clockId, frameId: config.frameId,
    timeS, positionM: [x, 0, 0],
  });
  for (const speed of [2, 4]) {
    for (const swap of [false, true]) {
      const reports = [record('a', swap ? 3 : -3, 4), record('b', swap ? -3 : 3, 2)];
      const delayed = createSpatialFeatureField({...config,
        delay: {kind: 'propagate', speedMPerS: speed}}, reports);
      const immediate = createSpatialFeatureField({...config, delay: {kind: 'instant'}}, reports);
      for (const side of [-1, 1]) {
        const base = 'speed' + speed + '.' + (swap ? 'swapped' : 'normal') + '.' + side + '.';
        const x = 2 * side;
        const aNear = swap === (side === 1);
        const near = aNear ? 4 : 2, far = 6 - near;
        const first = 2 + 1 / speed, last = 2 + 5 / speed;
        const start = delayed.sample(probe(first, x));
        const both = delayed.sample(probe(last, x));
        const early = delayed.sample(probe(first - 1 / 16, x));
        truth(base + 'beforeFront', early.field === null && early.status === 'no-arrival');
        truth(base + 'firstOnly', start.status === 'partial' && start.knownSourceCount === 1);
        truth(base + 'firstSource', start.arrivals[0]?.sourceId === (aNear ? 'a' : 'b'));
        read(base + 'firstS', start.arrivals[0]?.startS, first);
        read(base + 'firstDelayS', start.arrivals[0]?.delayS, 1 / speed);
        read(base + 'firstField', start.field, near * 7 / 8);
        read(base + 'secondS', both.arrivals.find(r => r.sourceId === (aNear ? 'b' : 'a'))?.startS, last);
        truth(base + 'full', both.status === 'available' && both.knownSourceCount === 2);
        read(base + 'fullField', both.field, near * 7 / 8 + far * 3 / 8);
        read(base + 'instantFieldAtPublication', immediate.sample(probe(2, x)).field,
          near * 7 / 8 + far * 3 / 8);
        // Spatially uniform simultaneous control: sum of both amplitudes everywhere
        // from publication; neither exchange nor distance changes its onset.
        const globalAt = (t: number) => t >= 2 && t < 9 ? 6 : 0;
        read(base + 'globalMinusLocalAtFirst', start.field === null ? null : globalAt(first) - start.field,
          6 - near * 7 / 8);
        read(base + 'delayVsGlobalS', start.arrivals[0] ? start.arrivals[0].startS - 2 : null, 1 / speed);
      }
    }
  }

  const old = record('moving', 4, 4);
  const moved = record('moving', 0, 3, 3);
  const origin = createSpatialFeatureField(config, [old]);
  const track = createSpatialFeatureField(config, [old, moved]);
  // The first sample travels 4 m, the second travels 0 m. The second can
  // arrive first. Retiming an old wave with the new position would erase it.
  const overlap = track.sample(probe(4, 0));
  read('sourceMotion.beforeOldFront', track.sample(probe(3, 0)).field, 3);
  read('sourceMotion.overlap', overlap.field, 5);
  read('sourceMotion.oldEndS', overlap.arrivals.find(r => r.sampleId === old.id)?.endS, 5);
  read('sourceMotion.bothSegments', overlap.arrivals.length, 2);
  read('sourceMotion.sameEmitter', overlap.knownSourceCount, 1);
  read('sourceMotion.afterOldEnd', track.sample(probe(5, 0)).field, 3);
  // Exposure is capped by the representative time plus maxAge, then delayed.
  read('expiry.lastActive', origin.sample(probe(10.875, 0)).field, 2);
  truth('expiry.exactEnd', origin.sample(probe(11, 0)).field === null);
  const gap: SpatialFeatureSample = {...moved, valid: false, amplitude: null, positionM: null};
  const cut = createSpatialFeatureField(config, [old, gap]);
  read('gap.inFlight', cut.sample(probe(4.75, 0)).field, 2);
  const missing = cut.sample(probe(5, 0));
  truth('gap.noZeroFill', missing.field === null && missing.forceN === null &&
    missing.inflowPerS === null && missing.appearance === null);
  const silent = createSpatialFeatureField(config, [record('moving', 4, 0)]).sample(probe(4, 0));
  truth('silence.known', silent.status === 'available' && silent.field === 0 && silent.forceN?.[0] === 0);
  const expiredBeforePublication = createSpatialFeatureField({...config, maxAgeS: 1}, [old]);
  truth('expiry.noFreshHold', expiredBeforePublication.sample(probe(4, 0)).field === null);
  // Prepublication diagnostics must not disclose a future cut or move.
  const p = probe(2.5, 4);
  truth('causalPrefix', JSON.stringify(track.sample(p)) === JSON.stringify(origin.sample(p)));

  const extra = createSpatialFeatureField(config, [old, record('future', 0, 1, 3)]);
  truth('noFutureSourceLeak', JSON.stringify(extra.sample(p)) === JSON.stringify(origin.sample(p)));
  const after = extra.sample(probe(3, 4));
  truth('publicationIsNotArrival', after.sourceCount === 2 && after.knownSourceCount === 1 &&
    after.status === 'partial');

  // A receiver moving along x=t meets the front at t=2+t/2, hence t=4.
  const movingField = createSpatialFeatureField(config, [record('static', 0, 4)]);
  for (const subdivisions of [4, 8]) {
    for (const displayReads of [0, 3]) {
      let first: number | null = null;
      let atFive: number | null = null;
      let steps = 0;
      for (let i = 0; i <= 6 * subdivisions; ++i) {
        const t = i / subdivisions;
        for (let j = 0; j < displayReads; ++j) {
          movingField.sample(probe(t - j / (4 * subdivisions), 0));
        }
        const result = movingField.sample(probe(t, t));
        if (result.field !== null && first === null) first = t;
        if (t === 5) atFive = result.field;
        ++steps;
      }
      const label = 'receiverMotion.' + subdivisions + '.' + displayReads + '.';
      read(label + 'arrivalS', first, 4);
      read(label + 'fieldAt5', atFive, 1.5);
      read(label + 'hostSamples', steps, 6 * subdivisions + 1);
    }
  }

  const off: SpatialFieldConfig = {clockId: 'c', frameId: 'f', radiusM: 1, maxAgeS: 1,
    delay: {kind: 'instant'}};
  const disabled = createSpatialFeatureField(off, []).sample({...p, clockId: 'c', frameId: 'f'});
  truth('defaultOff', disabled.status === 'disabled' && disabled.field === null &&
    disabled.appearance === null && disabled.inflowPerS === null && disabled.forceN === null);
  const rejects = (name: string, call: () => unknown) => {
    let rejected = false;
    try { call(); } catch (error) { rejected = error instanceof TypeError || error instanceof RangeError; }
    truth('reject.' + name, rejected);
  };
  rejects('zeroSpeed', () => createSpatialFeatureField({...config, delay: {kind: 'propagate', speedMPerS: 0}}, [old]));
  rejects('invalidRadius', () => createSpatialFeatureField({...config, radiusM: NaN}, []));
  rejects('identity', () => createSpatialFeatureField(config, [old, old]));
  rejects('timeOrder', () => createSpatialFeatureField(config, [moved, old]));
  rejects('earlyAvailability', () => createSpatialFeatureField(config, [{...old, availableS: 0}]));
  rejects('frame', () => origin.sample({...p, frameId: 'foreign'}));
  rejects('clock', () => origin.sample({...p, clockId: 'foreign'}));
  rejects('generation', () => origin.sample({...p, generation: -1}));
  const vector: [number, number, number] = [4, 0, 0];
  const frozen = createSpatialFeatureField(config, [{...old, valid: true, positionM: vector, amplitude: 4}]);
  vector[0] = 0;
  read('snapshot.callerMutation', frozen.sample(probe(4, 0)).field, 2);
  return rows;
}

/** No numerical verdict unless a caller provides a tolerance for that metric. */
export function runA8Checks(tolerances: Readonly<Record<string, number>> = {}): readonly A8Observation[] {
  const results = [...a8Space(tolerances), ...a8Time(tolerances)];
  if (new Set(results.map((r) => r.metric)).size !== results.length) {
    throw new Error("Duplicate A8 metric ID");
  }
  return results;
}
