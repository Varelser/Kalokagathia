// 追290 / A10c. Independent, opt-in, SI. No pressure-to-streaming conversion.
// Pressure identifiers are provenance, never an inferred mean velocity or force.
export type MeanTransportVec3 = readonly [number, number, number];

export interface MeanTransportConfig {
  readonly enabled?: boolean;
  readonly clockId: string;
  readonly frameId: string;
  readonly pressureFieldId: string;
  readonly pressureGeneration: number;
  readonly streamingEnabled: boolean;
  readonly radiationEnabled: boolean;
  readonly maxAgeS: number; // measured from the representative time, not publication
}

export interface MeanTransportParticle {
  readonly id: string;
  readonly generation: number;
  readonly timeS: number;
  readonly positionM: MeanTransportVec3;
  readonly clockId: string;
  readonly frameId: string;
  readonly mobilityMPerNs: number; // m/(N s), not mass or a relaxation time
}

export interface MeanTransportPoint {
  readonly id: string; // report ID, distinct in meaning from particle ID
  readonly fieldId: string;
  readonly fieldGeneration: number;
  readonly pressureFieldId: string;
  readonly pressureGeneration: number;
  readonly clockId: string;
  readonly frameId: string;
  readonly timeS: number; // representative time within the completed averaging window
  readonly windowStartS: number;
  readonly windowEndS: number;
  readonly availableS: number;
  readonly positionM: MeanTransportVec3; // exact query position in frameId
}

export type StreamingReport = MeanTransportPoint & {
  readonly kind: 'streaming';
  readonly source: 'separate-streaming-solve' | 'measured-cycle-mean' | 'prescribed-test';
  readonly unit: 'm/s';
} & (
  | { readonly valid: true; readonly velocityMPerS: MeanTransportVec3 }
  | { readonly valid: false; readonly velocityMPerS: null }
);

export type RadiationTransportReport = MeanTransportPoint & {
  readonly kind: 'radiation';
  readonly source: 'separate-radiation-model' | 'measured-cycle-mean' | 'prescribed-test';
  readonly unit: 'N';
} & (
  | { readonly valid: true; readonly forceN: MeanTransportVec3 }
  | { readonly valid: false; readonly forceN: null }
);

export type MeanChannelStatus =
  | 'off' | 'missing' | 'not-yet-available' | 'invalid' | 'stale' | 'active';

export interface MeanChannelReading {
  readonly status: MeanChannelStatus;
  readonly reportId: string | null;
  readonly fieldId: string | null;
  readonly fieldGeneration: number | null;
  readonly validUntilS: number | null;
  readonly value: MeanTransportVec3 | null;
}

function meanId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0;
}

function meanGeneration(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 0;
}

function meanVec3(v: MeanTransportVec3, label: string): MeanTransportVec3 {
  if (!Array.isArray(v) || v.length !== 3) throw new TypeError(label + ': expected xyz');
  const x = v[0], y = v[1], z = v[2];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError(label + ': expected finite xyz');
  }
  return Object.freeze([x, y, z] as const);
}

function snapshotMeanConfig(config: MeanTransportConfig): MeanTransportConfig | null {
  const enabled = config.enabled;
  if (enabled === undefined || enabled === false) return null;
  const { clockId, frameId, pressureFieldId, pressureGeneration,
          streamingEnabled, radiationEnabled, maxAgeS } = config;
  if (enabled !== true || !meanId(clockId) || !meanId(frameId) || !meanId(pressureFieldId)
      || !meanGeneration(pressureGeneration) || typeof streamingEnabled !== 'boolean'
      || typeof radiationEnabled !== 'boolean' || !Number.isFinite(maxAgeS) || maxAgeS <= 0) {
    throw new RangeError('Invalid mean transport configuration');
  }
  return Object.freeze({ enabled, clockId, frameId, pressureFieldId, pressureGeneration,
    streamingEnabled, radiationEnabled, maxAgeS });
}

function snapshotMeanParticle(input: MeanTransportParticle): MeanTransportParticle {
  const { id, generation, timeS, positionM, clockId, frameId, mobilityMPerNs } = input;
  if (!meanId(id) || !meanGeneration(generation) || !Number.isFinite(timeS)
      || !meanId(clockId) || !meanId(frameId) || !Number.isFinite(mobilityMPerNs)
      || mobilityMPerNs < 0) {
    throw new RangeError('Invalid mean transport particle');
  }
  return Object.freeze({ id, generation, timeS, positionM: meanVec3(positionM, 'positionM'),
    clockId, frameId, mobilityMPerNs });
}

function emptyMeanChannel(status: Exclude<MeanChannelStatus, 'active'>): MeanChannelReading {
  return Object.freeze({ status, reportId: null, fieldId: null, fieldGeneration: null,
    validUntilS: null, value: null });
}

function readMeanChannel(
  config: MeanTransportConfig | null, particle: MeanTransportParticle,
  report: StreamingReport | RadiationTransportReport | null,
  kind: 'streaming' | 'radiation',
): MeanChannelReading {
  if (!config || config.enabled !== true) return emptyMeanChannel('off');
  if (config.clockId !== particle.clockId || config.frameId !== particle.frameId) {
    throw new RangeError('Particle/config clock or frame mismatch');
  }
  if (!(kind === 'streaming' ? config.streamingEnabled : config.radiationEnabled)) {
    return emptyMeanChannel('off');
  }
  if (report == null) return emptyMeanChannel('missing');
  try {
    // Until available, even report IDs and window metadata must stay hidden.
    const availableS = report.availableS;
    if (report.clockId !== config.clockId || !Number.isFinite(availableS)) {
      return emptyMeanChannel('invalid');
    }
    if (availableS > particle.timeS) return emptyMeanChannel('not-yet-available');
    const { windowStartS, timeS, windowEndS } = report;
    const validUntilS = timeS + config.maxAgeS;
    if (!Number.isFinite(windowStartS) || !Number.isFinite(timeS) || !Number.isFinite(windowEndS)
        || !(windowStartS < windowEndS && windowStartS <= timeS && timeS <= windowEndS
             && windowEndS <= availableS)
        || !Number.isFinite(validUntilS) || validUntilS <= timeS) {
      return emptyMeanChannel('invalid');
    }
    const { id, fieldId, fieldGeneration, source, unit, kind: actualKind } = report;
    if (!meanId(id) || !meanId(fieldId) || !meanGeneration(fieldGeneration)
        || report.frameId !== config.frameId
        || report.pressureFieldId !== config.pressureFieldId
        || report.pressureGeneration !== config.pressureGeneration
        || actualKind !== kind || unit !== (kind === 'streaming' ? 'm/s' : 'N')
        || (source !== 'measured-cycle-mean' && source !== 'prescribed-test'
            && source !== (kind === 'streaming' ? 'separate-streaming-solve' : 'separate-radiation-model'))
        || report.valid !== true) {
      return emptyMeanChannel('invalid');
    }
    const xyz = meanVec3(report.positionM, 'report.positionM');
    if (xyz.some((x, i) => x !== particle.positionM[i])) return emptyMeanChannel('invalid');
    if (particle.timeS >= validUntilS) {
      return Object.freeze({ status: 'stale', reportId: id, fieldId, fieldGeneration,
        validUntilS, value: null });
    }
    const value = actualKind === 'streaming'
      ? meanVec3(report.velocityMPerS, 'velocityMPerS')
      : meanVec3(report.forceN, 'forceN');
    return Object.freeze({ status: 'active', reportId: id, fieldId, fieldGeneration,
      validUntilS, value });
  } catch {
    // An unreadable or malformed external sample is not an observed physical zero.
    return emptyMeanChannel('invalid');
  }
}

function readMeanStreaming(
  config: MeanTransportConfig | null, particle: MeanTransportParticle, report: StreamingReport | null,
): MeanChannelReading {
  return readMeanChannel(config, particle, report, 'streaming');
}

function readMeanRadiation(
  config: MeanTransportConfig | null, particle: MeanTransportParticle, report: RadiationTransportReport | null,
): MeanChannelReading {
  return readMeanChannel(config, particle, report, 'radiation');
}


export interface MeanTransportInputs {
  readonly streaming: StreamingReport | null;
  readonly radiation: RadiationTransportReport | null;
}

export interface MeanTransportReading {
  readonly status: 'disabled' | 'blocked' | 'active';
  readonly particle: MeanTransportParticle;
  readonly pressureFieldId: string | null;
  readonly pressureGeneration: number | null;
  readonly streaming: MeanChannelReading; // m/s
  readonly radiation: MeanChannelReading; // N
  readonly streamingVelocityMPerS: MeanTransportVec3 | null;
  readonly radiationVelocityMPerS: MeanTransportVec3 | null;
  readonly totalVelocityMPerS: MeanTransportVec3 | null;
}

export type MeanTransportStep =
  | { readonly status: 'disabled' | 'blocked' | 'expires-during-step';
      readonly reading: MeanTransportReading; readonly next: null; readonly displacementM: null }
  | { readonly status: 'active'; readonly reading: MeanTransportReading;
      readonly next: MeanTransportParticle; readonly displacementM: MeanTransportVec3 };

export interface AcousticStreamingTransport {
  readonly enabled: boolean;
  readonly evaluate: (particle: MeanTransportParticle, inputs: MeanTransportInputs) => MeanTransportReading;
  readonly step: (particle: MeanTransportParticle, inputs: MeanTransportInputs, dtS: number) => MeanTransportStep;
}

const meanZero = meanVec3([0, 0, 0], 'zero');

function scaleMeanVector(v: MeanTransportVec3, s: number, label: string): MeanTransportVec3 {
  if (s === 0) return meanZero;
  const result = meanVec3([v[0] * s, v[1] * s, v[2] * s], label);
  if (result.some((x, i) => x === 0 && v[i] !== 0)) throw new RangeError(label + ': underflow');
  return result;
}

/**
 * Dilute, overdamped transport in SI: dx/dt = u_stream(x,t) + mobility * F_rad(x,t).
 * The host supplies both independently estimated local means. Pressure is an identity
 * check, not a source of drift. This step is an alternative to applying the velocity
 * command in another integrator; never apply both to the same interval.
 */
export function createAcousticStreamingTransport(config: MeanTransportConfig): AcousticStreamingTransport {
  const cfg = snapshotMeanConfig(config);

  function evaluate(input: MeanTransportParticle, inputs: MeanTransportInputs): MeanTransportReading {
    const particle = snapshotMeanParticle(input);
    // An explicit cut must not sample that branch. Missing data on a selected branch
    // invalidate the total, even for zero mobility; the other reading stays inspectable.
    const streaming = readMeanStreaming(cfg, particle,
      cfg?.streamingEnabled ? inputs?.streaming ?? null : null);
    const radiation = readMeanRadiation(cfg, particle,
      cfg?.radiationEnabled ? inputs?.radiation ?? null : null);
    const usable = (c: MeanChannelReading) => c.status === 'active' || c.status === 'off';
    const status = !cfg ? 'disabled' : usable(streaming) && usable(radiation) ? 'active' : 'blocked';
    const cut = status === 'active' ? meanZero : null;
    const u = streaming.value ?? cut;
    const drift = radiation.value === null ? cut
      : scaleMeanVector(radiation.value, particle.mobilityMPerNs, 'radiationVelocityMPerS');
    const total = status === 'active' && u && drift
      ? meanVec3([u[0] + drift[0], u[1] + drift[1], u[2] + drift[2]], 'totalVelocityMPerS')
      : null;
    return Object.freeze({ status, particle, pressureFieldId: cfg?.pressureFieldId ?? null,
      pressureGeneration: cfg?.pressureGeneration ?? null, streaming, radiation,
      streamingVelocityMPerS: u, radiationVelocityMPerS: drift, totalVelocityMPerS: total });
  }

  function step(input: MeanTransportParticle, inputs: MeanTransportInputs, dtS: number): MeanTransportStep {
    if (!Number.isFinite(dtS) || dtS <= 0) throw new RangeError('Expected finite positive dtS');
    const reading = evaluate(input, inputs);
    if (reading.status !== 'active') {
      return Object.freeze({ status: reading.status, reading, next: null, displacementM: null });
    }
    const { particle, totalVelocityMPerS: velocity } = reading;
    if (!velocity) throw new Error('Active transport requires a complete velocity');
    const endS = particle.timeS + dtS;
    const spanS = endS - particle.timeS;
    if (!Number.isFinite(endS) || !Number.isFinite(spanS) || spanS <= 0) {
      throw new RangeError('Step endpoint not representable');
    }
    // Hold over [timeS, endS) only: exact expiry at the right boundary is allowed.
    // Never clip silently. The host splits on expiry or a new publication and
    // re-samples at the new position. Spatially varying fields use explicit Euler.
    for (const c of [reading.streaming, reading.radiation]) {
      if (c.validUntilS !== null && endS > c.validUntilS) {
        return Object.freeze({ status: 'expires-during-step' as const, reading, next: null, displacementM: null });
      }
    }
    const d = scaleMeanVector(velocity, spanS, 'displacementM');
    const x = particle.positionM;
    const positionM = meanVec3([x[0] + d[0], x[1] + d[1], x[2] + d[2]], 'next.positionM');
    if (positionM.some((p, i) => p === x[i] && d[i] !== 0)) {
      throw new RangeError('Displacement not representable at this origin');
    }
    const next = Object.freeze({ ...particle, timeS: endS, positionM });
    return Object.freeze({ status: 'active' as const, reading, next, displacementM: d });
  }

  return Object.freeze({ enabled: cfg !== null, evaluate, step });
}
