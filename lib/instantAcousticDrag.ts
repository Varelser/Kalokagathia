/**
 * 追288 / A10a. One-way local linear drag in a common inertial frame (SI).
 * u' is a calibrated, signed medium velocity at the particle, not pressure,
 * an envelope, or RMS.  F = gamma (u' - v); no radiation force or back-reaction.
 * A reading is instantaneous. Its expiry bounds reuse in time, not in space.
 */
export type DragVec3 = readonly [number, number, number];

export interface AcousticDragConfig {
  readonly enabled?: boolean; // opt-in only
  readonly clockId: string;
  readonly frameId: string;
  readonly calibrationId: string;
  readonly gammaKgPerS: number; // nonnegative drag coefficient, kg/s
  readonly maxAgeS: number;     // positive lifetime from sample time, s
}

export interface AcousticDragParticle {
  readonly id: string;
  readonly generation: number;
  readonly timeS: number;
  readonly positionM: DragVec3;
  readonly velocityMPerS: DragVec3;
  readonly massKg: number;
  readonly clockId: string;
  readonly frameId: string;
}

export type MediumVelocityReport = {
  readonly id: string;
  readonly timeS: number;
  readonly windowStartS: number;
  readonly windowEndS: number;
  readonly availableS: number;
  readonly positionM: DragVec3;
  readonly unit: 'm/s';
  readonly clockId: string;
  readonly frameId: string;
  readonly calibrationId: string;
} & (
  | { readonly valid: true;  readonly velocityMPerS: DragVec3 }
  | { readonly valid: false; readonly velocityMPerS: null }
);

export interface AcousticDragReading {
  readonly status: 'disabled' | 'missing' | 'not-yet-available' | 'invalid' | 'stale' | 'active';
  readonly particle: AcousticDragParticle;
  readonly reportId: string | null;
  readonly validUntilS: number | null;
  readonly mediumVelocityMPerS: DragVec3 | null;
  readonly driveForceN: DragVec3 | null; // +gamma u'
  readonly dragForceN: DragVec3 | null;  // -gamma v
  readonly forceN: DragVec3 | null;      // net force, not a third additive term
}

function acousticId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isAcousticVector(value: unknown): value is DragVec3 {
  return Array.isArray(value) && value.length === 3 &&
    Number.isFinite(value[0]) && Number.isFinite(value[1]) && Number.isFinite(value[2]);
}

function vec3Acoustic(value: DragVec3, label: string): DragVec3 {
  if (!isAcousticVector(value)) throw new RangeError(label + ': expected a finite 3-vector');
  return Object.freeze([value[0], value[1], value[2]] as const);
}

function snapshotAcousticConfig(config: AcousticDragConfig): AcousticDragConfig | null {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('acoustic drag configuration must be an object');
  }
  const { enabled } = config;
  if (enabled === undefined || enabled === false) return null;
  const { clockId, frameId, calibrationId, gammaKgPerS, maxAgeS } = config;
  if (enabled !== true || !acousticId(clockId) || !acousticId(frameId) ||
      !acousticId(calibrationId) || !Number.isFinite(gammaKgPerS) || gammaKgPerS < 0 ||
      !Number.isFinite(maxAgeS) || maxAgeS <= 0) {
    throw new RangeError('invalid acoustic drag configuration');
  }
  return Object.freeze({ enabled, clockId, frameId, calibrationId, gammaKgPerS, maxAgeS });
}

function snapshotAcousticParticle(input: AcousticDragParticle): AcousticDragParticle {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('acoustic drag particle must be an object');
  }
  const { id, generation, timeS, positionM, velocityMPerS, massKg, clockId, frameId } = input;
  if (!acousticId(id) || !Number.isSafeInteger(generation) || generation < 0 ||
      !Number.isFinite(timeS) || !Number.isFinite(massKg) || massKg <= 0 ||
      !acousticId(clockId) || !acousticId(frameId)) {
    throw new RangeError('invalid acoustic drag particle');
  }
  return Object.freeze({
    id, generation, timeS, massKg, clockId, frameId,
    positionM: vec3Acoustic(positionM, 'particle.positionM'),
    velocityMPerS: vec3Acoustic(velocityMPerS, 'particle.velocityMPerS'),
  });
}

function acousticProduct(gamma: number, speed: number): number {
  if (gamma === 0 || speed === 0) return 0;
  const result = gamma * speed;
  if (!Number.isFinite(result) || result === 0) {
    throw new RangeError('acoustic force outside representable range');
  }
  return result;
}

function readAcousticDrag(
  config: AcousticDragConfig | null,
  input: AcousticDragParticle,
  report: MediumVelocityReport | null,
): AcousticDragReading {
  const particle = snapshotAcousticParticle(input);
  const inactive = (
    status: Exclude<AcousticDragReading['status'], 'active'>,
    reportId: string | null = null,
    validUntilS: number | null = null,
  ): AcousticDragReading => Object.freeze({
    status, particle, reportId, validUntilS,
    mediumVelocityMPerS: null, driveForceN: null, dragForceN: null, forceN: null,
  });
  if (config === null) return inactive('disabled');
  if (particle.clockId !== config.clockId || particle.frameId !== config.frameId) {
    throw new RangeError('particle clock/frame does not match the acoustic drag configuration');
  }
  if (report === null) return inactive('missing');
  if (typeof report !== 'object' || Array.isArray(report)) return inactive('invalid');
  // Do not expose the ID, validity flag, or payload of a future observation.
  const { availableS } = report;
  if (!Number.isFinite(availableS) || report.clockId !== config.clockId) return inactive('invalid');
  if (availableS > particle.timeS) return inactive('not-yet-available');
  const { id, timeS, windowStartS, windowEndS, positionM } = report;
  if (!acousticId(id)) return inactive('invalid');
  if (report.unit !== 'm/s' || report.frameId !== config.frameId ||
      report.calibrationId !== config.calibrationId ||
      !Number.isFinite(timeS) || !Number.isFinite(windowStartS) || !Number.isFinite(windowEndS) ||
      !(windowStartS <= timeS && timeS <= windowEndS && windowEndS <= availableS) ||
      !isAcousticVector(positionM) || !positionM.every((x, i) => x === particle.positionM[i]) ||
      report.valid !== true || !isAcousticVector(report.velocityMPerS)) {
    return inactive('invalid', id);
  }
  const validUntilS = timeS + config.maxAgeS;
  if (!Number.isFinite(validUntilS) || validUntilS <= timeS) return inactive('invalid', id);
  if (particle.timeS >= validUntilS) return inactive('stale', id, validUntilS);

  const u = vec3Acoustic(report.velocityMPerS, 'medium.velocityMPerS');
  const v = particle.velocityMPerS;
  const g = config.gammaKgPerS;
  const drive = vec3Acoustic([acousticProduct(g, u[0]), acousticProduct(g, u[1]),
    acousticProduct(g, u[2])], 'driveForceN');
  const drag = vec3Acoustic([acousticProduct(g, -v[0]), acousticProduct(g, -v[1]),
    acousticProduct(g, -v[2])], 'dragForceN');
  // Subtract first for nearly matching speeds. Opposite extreme speeds may
  // overflow the subtraction even when the scaled sum is representable.
  const net = (i: 0 | 1 | 2): number => {
    const difference = u[i] - v[i];
    return Number.isFinite(difference) ? acousticProduct(g, difference) : drive[i] + drag[i];
  };
  const forceN = vec3Acoustic([net(0), net(1), net(2)], 'forceN');
  return Object.freeze({
    status: 'active', particle, reportId: id, validUntilS, mediumVelocityMPerS: u,
    driveForceN: drive, dragForceN: drag, forceN,
  });
}


export type AcousticDragStep = Readonly<{
  status: AcousticDragReading['status'] | 'expires-during-step';
  reading: AcousticDragReading; // Instantaneous, at the LEFT endpoint (not an impulse).
  next: AcousticDragParticle | null;
  displacementM: DragVec3 | null;
}>;

export type InstantAcousticDrag = Readonly<{
  enabled: boolean;
  evaluate(particle: AcousticDragParticle, report: MediumVelocityReport | null): AcousticDragReading;
  step(particle: AcousticDragParticle, report: MediumVelocityReport | null, dtS: number): AcousticDragStep;
}>;

// r = gamma * dt / m. Reorder operations if the intermediate quotient is
// subnormal or overflows, even though the product can be represented.
function acousticRateStep(gamma: number, dt: number, m: number): number {
  if (gamma === 0) return 0;
  const rate = gamma / m;
  const minNormal = 2 ** -1022;
  if (rate >= minNormal && Number.isFinite(rate)) return rate * dt;
  const impulseScale = gamma * dt;
  if (impulseScale >= minNormal && Number.isFinite(impulseScale)) return impulseScale / m;
  return (dt / m) * gamma;
}

// Two convex combinations, respectively final v and interval-average v.
// wU + wV = 1 analytically. Preserve the smaller coefficient directly, and
// do not construct an overflowing (u - v) for opposite-sign velocities.
function acousticBlend(v: number, u: number, wV: number, wU: number): number {
  if (v === u) return v;
  if ((v < 0) !== (u < 0)) return wV * v + wU * u;
  return wU <= wV ? v + wU * (u - v) : u + wV * (v - u);
}

/**
 * One-way SI drag of an isolated particle. At t, evaluate u' at x(t) once
 * and hold it on [t,t+dt). This is exact for the held input, not a claim
 * about interpolation of a moving or time-varying field. The represented
 * elapsed time h = (t + dtS) - t is used for both velocity and drift.
 * Use evaluate() as a force OR step() as the drag+drift propagator, never
 * both. A null next state is a refusal, not free flight or a zero command.
 */
export function createInstantAcousticDrag(config: AcousticDragConfig): InstantAcousticDrag {
  const cfg = snapshotAcousticConfig(config);

  function evaluate(particle: AcousticDragParticle, report: MediumVelocityReport | null): AcousticDragReading {
    return readAcousticDrag(cfg, particle, report);
  }

  function step(particle: AcousticDragParticle, report: MediumVelocityReport | null, dtS: number): AcousticDragStep {
    const reading = evaluate(particle, report);
    if (reading.status !== 'active') {
      return Object.freeze({ status: reading.status, reading, next: null, displacementM: null });
    }
    const p = reading.particle;
    const u = reading.mediumVelocityMPerS;
    if (cfg === null || u === null || reading.validUntilS === null) {
      throw new Error('Inconsistent active drag reading');
    }
    const end = p.timeS + dtS;
    if (!Number.isFinite(dtS) || !(dtS > 0) || !Number.isFinite(end) || !(end > p.timeS)) {
      throw new RangeError('dtS must be positive with a finite, advancing end time');
    }
    const h = end - p.timeS;
    if (!Number.isFinite(h)) throw new RangeError('Unrepresentable elapsed time');
    if (end > reading.validUntilS) {
      return Object.freeze({ status: 'expires-during-step', reading, next: null, displacementM: null });
    }

    const r = acousticRateStep(cfg.gammaKgPerS, h, p.massKg);
    // A subnormal r can round r/2 to zero before multiplication by a large
    // velocity, losing a still-representable displacement. Reject that regime.
    if (!(r >= 0) || (cfg.gammaKgPerS > 0 && r < 2 ** -1022)) {
      throw new RangeError('Unrepresentable or subnormal dimensionless drag step');
    }
    const wV = Math.exp(-r);
    const wU = -Math.expm1(-r);
    // phi = 1 - (1 - exp(-r)) / r; regular limit at r=0.
    // Avoid cancellation for weak drag and keep the residual drift for strong drag.
    const small = r < 0.01;
    const meanV = small ? 1 : wU / r;
    const phi = small
      ? r * (1 / 2 + r * (-1 / 6 + r * (1 / 24 + r * (-1 / 120 +
          r * (1 / 720 + r * (-1 / 5040 + r / 40320))))))
      : 1 - meanV;
    const v = p.velocityMPerS;
    const velocity = (i: 0 | 1 | 2) => {
      // An underflowing exp(-r) may still scale a large, finite velocity.
      if (wV < 2 ** -1022) {
        const halfDecay = Math.exp(-r / 2);
        return u[i] + (v[i] * halfDecay) * halfDecay;
      }
      return acousticBlend(v[i], u[i], wV, wU);
    };
    const drift = (i: 0 | 1 | 2) => {
      if (v[i] === u[i]) return h * v[i];
      // When 1-exp(-r) rounds to unity, v/r may underflow even though
      // the initial transient has finite displacement. Weight in seconds.
      if (wU === 1) {
        const tau = p.massKg / cfg.gammaKgPerS;
        const initial = v[i] === 0 ? 0 : Math.sign(v[i]) *
          acousticRateStep(p.massKg, Math.abs(v[i]), cfg.gammaKgPerS);
        const dx = initial + (h - tau) * u[i];
        if (Number.isFinite(dx)) return dx;
        // Opposite-sign terms may overflow separately yet cancel below.
      }
      return h * acousticBlend(v[i], u[i], small ? 1 - phi : meanV, phi);
    };
    const velocityMPerS = vec3Acoustic([velocity(0), velocity(1), velocity(2)], 'next.velocityMPerS');
    const d = vec3Acoustic([drift(0), drift(1), drift(2)], 'displacementM');
    const x = p.positionM;
    const positionM = vec3Acoustic([x[0] + d[0], x[1] + d[1], x[2] + d[2]], 'next.positionM');
    const next = Object.freeze({ ...p, timeS: end, positionM, velocityMPerS });
    return Object.freeze({ status: 'active', reading, next, displacementM: d });
  }

  return Object.freeze({ enabled: cfg !== null, evaluate, step });
}
