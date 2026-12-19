/** Isolated instantaneous drag diagnostics. Numerical thresholds are caller-owned. */
import {
  createInstantAcousticDrag,
  type DragVec3, type AcousticDragConfig, type AcousticDragParticle, type MediumVelocityReport,
} from "./instantAcousticDrag.ts";

export interface A10aObservation {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function a10aCheck(tolerances: Readonly<Record<string, number>>, metric: string,
  observed: number | null, expected: number | null, reason?: string): A10aObservation {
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

// 同じ媒質速度振幅を与え、ωm/γ と周期内の標本数だけを振る。
// 32周期を静止から進め（最短周期でも 50 緩和時間超）、続く整数8周期で
// u と v を同じ物理時刻に射影する。窓長・刻み・振幅は試験条件であり判定線ではない。
export function a10aSweep(tolerances: Readonly<Record<string, number>>): A10aObservation[] {
  const rows: A10aObservation[] = [];
  const config: AcousticDragConfig = {
    enabled: true, clockId: "sweep-clock", frameId: "lab", calibrationId: "velocity-SI",
    gammaKgPerS: Math.PI / 2, maxAgeS: 1
  };
  const drag = createInstantAcousticDrag(config);
  const massKg = 0.25, amplitude = 0.125, phase0 = 0.41;
  const warmCycles = 32, readCycles = 8;
  for (const periodS of [4, 2, 1, 0.5, 0.25]) {
    const ratio = 2 * Math.PI * massKg / (periodS * config.gammaKgPerS);
    const gain = 1 / Math.hypot(1, ratio), phase = -Math.atan(ratio);
    for (const n of [32, 256]) {
      const h = periodS / n, theta = 2 * Math.PI / n;
      const tag = "sweep.r" + ratio + ".n" + n + ".";
      let p: AcousticDragParticle = {
        id: "tracer", generation: 0, massKg, timeS: 0, positionM: [0, 0, 0],
        velocityMPerS: [0, 0, 0], clockId: config.clockId, frameId: config.frameId
      };
      let ur = 0, ui = 0, vr = 0, vi = 0, count = 0;
      let missing: string | undefined;
      for (let j = 0; j < (warmCycles + readCycles) * n; j++) {
        const t = j * h, angle = theta * (j % n);
        const input: DragVec3 = [amplitude * Math.cos(angle + phase0), 0, 0];
        const report: MediumVelocityReport = {
          id: tag + j, timeS: t, windowStartS: t, windowEndS: t, availableS: t,
          positionM: p.positionM, unit: "m/s", clockId: config.clockId, frameId: config.frameId,
          calibrationId: config.calibrationId, valid: true, velocityMPerS: input
        };
        const step = drag.step(p, report, h);
        const u = step.reading.mediumVelocityMPerS;
        if (step.status !== "active" || step.next === null || u === null ||
            step.reading.reportId !== report.id || u[0] !== input[0] ||
            p.timeS !== t || step.next.timeS !== t + h) {
          missing = "step/time mismatch at " + j + ": " + step.status;
          break;
        }
        if (j >= warmCycles * n) {
          const c = Math.cos(angle), s = Math.sin(angle);
          // 左端の入力 u[j] に対して v[j] を読む。v[j+1] では1刻みの見かけの進みになる。
          ur += u[0] * c; ui -= u[0] * s;
          vr += p.velocityMPerS[0] * c; vi -= p.velocityMPerS[0] * s;
          count++;
        }
        p = step.next;
      }
      const power = ur * ur + ui * ui;
      if (missing === undefined && (count !== readCycles * n || !(power > 0) ||
          !Number.isFinite(power + Math.hypot(vr, vi)))) missing = "invalid Fourier window";
      const record = (name: string, value: number, reference: number) => {
        rows.push(a10aCheck(tolerances, tag + name, missing === undefined ? value : null, reference, missing));
      };
      // H = V/U, e^(+iωt) 規約。偏角は負、遅れ量は正。実測を定常解で初期化しない。
      const re = missing === undefined ? (vr * ur + vi * ui) / power : NaN;
      const im = missing === undefined ? (vi * ur - vr * ui) / power : NaN;
      const observedGain = Math.hypot(re, im), observedPhase = Math.atan2(im, re);
      record("inputAmplitudeMPerS", count > 0 ? 2 * Math.sqrt(power) / count : NaN, amplitude);
      record("continuous.gain", observedGain, gain);
      record("continuous.phaseRad", observedPhase, phase);
      record("continuous.lagRad", -observedPhase, -phase);
      // 区間一定入力に対する離散伝達関数 (1-a)/(exp(iθ)-a) を別計算。
      // 連続正弦との差（保持誤差）を、積分器・時刻対応の誤差と混ぜない。
      const b = -Math.expm1(-h * config.gammaKgPerS / massKg);
      const xr = b - 2 * Math.sin(theta / 2) ** 2, xi = Math.sin(theta);
      const zGain = b / Math.hypot(xr, xi), zPhase = -Math.atan2(xi, xr);
      record("zoh.gain", observedGain, zGain);
      record("zoh.phaseRad", observedPhase, zPhase);
      record("hold.gainBias", observedGain - gain, zGain - gain);
      record("hold.phaseBiasRad", observedPhase - phase, zPhase - phase);
    }
  }
  return rows;
}

/** Static and provenance controls. Test stimuli below are not acceptance limits. */
function a10aStatic(tolerances: Readonly<Record<string, number>>): A10aObservation[] {
  const rows: A10aObservation[] = [];
  const scalar = (name: string, value: number | null, ref: number | null, reason?: string) => {
    rows.push(a10aCheck(tolerances, 'static.' + name, value, ref, reason));
  };
  const flag = (name: string, match: boolean, detail?: string) =>
    scalar(name, Number(match), 1, match ? undefined : detail);
  const axes = [0, 1, 2] as const;
  const zero: DragVec3 = [0, 0, 0];
  const common: AcousticDragConfig = {
    gammaKgPerS: 4, maxAgeS: 0.5, clockId: 'control-s', frameId: 'lab', calibrationId: 'si-test',
  };
  const active = createInstantAcousticDrag({ ...common, enabled: true });
  const initial: AcousticDragParticle = {
    id: 'moving', generation: 7, timeS: 1, massKg: 2,
    clockId: common.clockId, frameId: common.frameId,
    positionM: [1, -2, 3], velocityMPerS: [-2, 1, 0.5],
  };
  const sample = (p: AcousticDragParticle, u: DragVec3) => ({
    id: 'sample-' + p.id + '-' + p.timeS, valid: true, unit: 'm/s',
    clockId: p.clockId, frameId: p.frameId, calibrationId: common.calibrationId,
    timeS: p.timeS, windowStartS: p.timeS, windowEndS: p.timeS, availableS: p.timeS,
    positionM: p.positionM, velocityMPerS: u,
  } as const);
  const flow: DragVec3 = [1, -1, 2];
  const dt = common.maxAgeS; // ending exactly at expiry is allowed
  function constant(name: string, v: DragVec3, u: DragVec3, g: number) {
    const model = createInstantAcousticDrag({ ...common, enabled: true, gammaKgPerS: g });
    const p = { ...initial, velocityMPerS: v };
    const report = sample(p, u);
    const r = model.evaluate(p, report);
    const step = model.step(p, report, dt);
    flag(name + '.active', r.status === 'active' && step.status === 'active' && step.next !== null,
      r.status + '/' + step.status);
    flag(name + '.source', r.reportId === report.id);
    scalar(name + '.validUntilS', r.validUntilS, p.timeS + dt);
    scalar(name + '.timeS', step.next?.timeS ?? null, p.timeS + dt);
    // Independent analytic solution in a spatially uniform, steady medium.
    const rate = g / p.massKg;
    const decay = Math.exp(-rate * dt);
    const integral = rate === 0 ? dt : (1 - decay) / rate;
    for (const i of axes) {
      const key = name + '.' + 'xyz'[i] + '.';
      const dx = u[i] * dt + (v[i] - u[i]) * integral;
      scalar(key + 'mediumMPerS', r.mediumVelocityMPerS?.[i] ?? null, u[i]);
      scalar(key + 'driveN', r.driveForceN?.[i] ?? null, g * u[i]);
      scalar(key + 'dragN', r.dragForceN?.[i] ?? null, -g * v[i]);
      scalar(key + 'netN', r.forceN?.[i] ?? null, g * (u[i] - v[i]));
      scalar(key + 'velocityMPerS', step.next?.velocityMPerS[i] ?? null, u[i] + (v[i] - u[i]) * decay);
      scalar(key + 'displacementM', step.displacementM?.[i] ?? null, dx);
      scalar(key + 'positionM', step.next?.positionM[i] ?? null, p.positionM[i] + dx);
    }
    return step.next;
  }
  constant('rest', zero, zero, common.gammaKgPerS);
  constant('stillMedium', initial.velocityMPerS, zero, common.gammaKgPerS);
  constant('ballistic', initial.velocityMPerS, flow, 0);
  constant('comoving', flow, flow, common.gammaKgPerS);
  const full = constant('flow', initial.velocityMPerS, flow, common.gammaKgPerS);

  // Re-sample the *same uniform field* at the updated position and time.
  const first = active.step(initial, sample(initial, flow), dt / 4).next;
  const split = first && active.step(first, sample(first, flow), 3 * dt / 4).next;
  flag('subdivide.available', split !== null && full !== null);
  for (const i of axes) {
    const key = 'subdivide.' + 'xyz'[i] + '.';
    scalar(key + 'positionM', split?.positionM[i] ?? null, full?.positionM[i] ?? null);
    scalar(key + 'velocityMPerS', split?.velocityMPerS[i] ?? null, full?.velocityMPerS[i] ?? null);
  }

  // An unavailable observation must not turn into drag against fictitious still air.
  const quiet = sample(initial, zero);
  function blocked(name: string, report: MediumVelocityReport | null,
    expected: string, model = active) {
    const r = model.evaluate(initial, report);
    const step = model.step(initial, report, dt);
    flag(name + '.status', r.status === expected && step.status === expected, r.status + '/' + step.status);
    flag(name + '.noCommand', r.mediumVelocityMPerS === null && r.driveForceN === null &&
      r.dragForceN === null && r.forceN === null && step.next === null && step.displacementM === null);
    if (expected === 'not-yet-available') flag(name + '.hiddenId', r.reportId === null);
  }
  blocked('defaultOff', quiet, 'disabled', createInstantAcousticDrag(common));
  blocked('absent', null, 'missing');
  blocked('invalid', { ...quiet, valid: false, velocityMPerS: null }, 'invalid');
  blocked('late', { ...quiet, availableS: initial.timeS + dt / 2 }, 'not-yet-available');
  blocked('expired', sample({ ...initial, timeS: initial.timeS - dt }, zero), 'stale');
  blocked('clock', { ...quiet, clockId: 'other' }, 'invalid');
  blocked('frame', { ...quiet, frameId: 'other' }, 'invalid');
  blocked('calibration', { ...quiet, calibrationId: 'other' }, 'invalid');
  blocked('position', { ...quiet, positionM: zero }, 'invalid');
  blocked('window', { ...quiet, windowEndS: initial.timeS + dt }, 'invalid');
  const over = active.step(initial, quiet, 2 * dt);
  flag('expiresDuringStep', over.status === 'expires-during-step' && over.reading.status === 'active' &&
    over.next === null && over.displacementM === null, over.status);
  return rows;
}

/** No numerical verdict unless a caller supplies a metric tolerance. */
export function runA10aChecks(tolerances: Readonly<Record<string, number>> = {}): readonly A10aObservation[] {
  const results = [...a10aSweep(tolerances), ...a10aStatic(tolerances), ...a10aNumerical(tolerances)];
  if (new Set(results.map((r) => r.metric)).size !== results.length) {
    throw new Error("Duplicate A10a metric ID");
  }
  return results;
}

/** Binary64 corner cases, not physical parameter recommendations. */
function a10aNumerical(tolerances: Readonly<Record<string, number>>): A10aObservation[] {
  const config: AcousticDragConfig = {
    enabled: true, clockId:'num-s', frameId:'lab', calibrationId:'numeric-test',
    gammaKgPerS: 1e160, maxAgeS: 1e160,
  };
  const p: AcousticDragParticle = {
    id:'numeric-tracer', generation:0, timeS:0, massKg:1, positionM:[0,0,0],
    velocityMPerS:[1e100,0,0], clockId:config.clockId, frameId:config.frameId,
  };
  const quiet = (v: AcousticDragParticle): MediumVelocityReport => ({
    id:'numeric-quiet', timeS:v.timeS, windowStartS:v.timeS, windowEndS:v.timeS,
    availableS:v.timeS, positionM:v.positionM, unit:'m/s', clockId:v.clockId,
    frameId:v.frameId, calibrationId:config.calibrationId, valid:true, velocityMPerS:[0,0,0],
  });
  const stiff = createInstantAcousticDrag(config).step(p, quiet(p), 1e160);
  const clockFixture: AcousticDragParticle = {...p, timeS:2**52, velocityMPerS:[2,0,0]};
  const ballistic = createInstantAcousticDrag({...config, gammaKgPerS:0, maxAgeS:16})
    .step(clockFixture, quiet(clockFixture), 1.25);
  const weakParticle: AcousticDragParticle = {...p, massKg:1e300, velocityMPerS:[0,0,0]};
  let weakRejected = false;
  try {
    createInstantAcousticDrag({...config, gammaKgPerS:5e-24}).step(weakParticle,
      {...quiet(weakParticle), valid:true, velocityMPerS:[1e300,0,0]}, 1);
  } catch (error) { weakRejected = error instanceof RangeError; }
  return [
    a10aCheck(tolerances,'numeric.subnormalRateStepRejected',Number(weakRejected),1),
    a10aCheck(tolerances,'numeric.stiffTransientM',stiff.displacementM?.[0] ?? null,1e-60),
    a10aCheck(tolerances,'numeric.stiffFinalVelocityMPerS',stiff.next?.velocityMPerS[0] ?? null,0),
    a10aCheck(tolerances,'numeric.clockQuantizedElapsedS',
      ballistic.next === null ? null : ballistic.next.timeS-clockFixture.timeS,1),
    a10aCheck(tolerances,'numeric.clockQuantizedDisplacementM',ballistic.displacementM?.[0] ?? null,2),
  ];
}
