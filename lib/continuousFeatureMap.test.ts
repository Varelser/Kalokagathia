/** 追279 isolated verification: caller sets absolute tolerances, never a release grade. */
export interface A1Check {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function a1Check(
  metric: string, observed: number | null, expected: number | null,
  tolerances: Readonly<Record<string, number>>, reason: string | null = null,
): A1Check {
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
import * as timeA1 from './continuousFeatureMap.ts';

/** 決定的な解析対照。時刻・係数は刺激の定義であり合否線ではない。 */
export function runA1Timing(tolerances: Readonly<Record<string, number>> = {}): A1Check[] {
  const rows: A1Check[] = [];
  const measure = (key: string, value: number | null, expected: number) => {
    rows.push(a1Check('timing.' + key, value, expected, tolerances,
      value === null ? 'required-observation-unavailable' : null));
  };
  const requireShape = (ok: boolean, key: string) => {
    if (!ok) throw new Error('A1 timing: ' + key);
  };
  const track = {featureId: 'amp', unit: 'linear', tauS: 0.5, maxAgeS: 4};
  const sample = (timeS: number, value: number | null, availableS = timeS) => ({
    featureId: track.featureId, unit: track.unit, windowStartS: timeS,
    windowEndS: timeS, timeS, availableS, valid: value !== null, value,
    ...(value === null ? {reason: 'gap'} : {}),
  });
  const binding = {
    kind: 'force', id: 'lift', target: 'grain', axis: [1, 0, 0],
    inputMin: 0, inputMax: 1, outAtMin: 0, outAtMax: 4, limitMin: 0, limitMax: 3,
  } as const;
  const config = {enabled: true, track, bindings: [binding]};
  const release = 1.25;
  const step = [sample(0, 0), {
    ...sample(1, 1, release), windowStartS: 0.875, windowEndS: 1.125,
  }];
  const up = timeA1.createContinuousMapper(config, step);
  const down = timeA1.createContinuousMapper({...config, bindings: [
    {...binding, outAtMin: 4, outAtMax: 0, limitMax: 4},
  ]}, step);
  const level = (t: number) => 1 - Math.exp(-Math.max(0, t - release) / track.tauS);
  // An analysis timestamp is not permission to see a feature early.
  const prefix = timeA1.createContinuousMapper(config, [sample(0, 0)]);
  requireShape(JSON.stringify(prefix.read(1.1875)) === JSON.stringify(up.read(1.1875)),
    'unavailable suffix changed the present');
  const times = [1.125, release, release + 0.125, release + track.tauS, release + 1];
  for (const [i, t] of times.entries()) {
    const frame = up.read(t), d = frame.diagnostics[0];
    requireShape(frame.feature?.status === 'valid' && frame.physics.length === 1 &&
      frame.appearance.length === 0 && d !== undefined, 'step command missing');
    measure('step.held.' + i, frame.feature?.held ?? null, t < release ? 0 : 1);
    measure('step.filter.' + i, frame.feature?.filtered ?? null, level(t));
    measure('step.unclipped.' + i, d?.unclipped ?? null, 4 * level(t));
    measure('step.force.' + i, frame.physics[0]?.value ?? null, Math.min(3, 4 * level(t)));
    measure('step.inverse.' + i, down.read(t).physics[0]?.value ?? null, 4 * (1 - level(t)));
    requireShape(d?.outputClipped === (4 * level(t) > 3), 'output clip trace');
  }
  const instant = timeA1.createContinuousMapper({...config, track: {...track, tauS: 0}},
    [...step, sample(2, 2), sample(3, 0)]);
  measure('bypass.atRelease', instant.read(release).feature?.filtered ?? null, 1);
  measure('bypass.noTail', instant.read(3).physics[0]?.value ?? null, 0);
  const clipped = instant.read(2).diagnostics[0];
  requireShape(clipped?.inputClipped === true && clipped.outputClipped, 'clip order');
  measure('bypass.clampedInput', clipped?.clampedInput ?? null, 1);
  measure('bypass.preLimit', clipped?.unclipped ?? null, 4);
  measure('bypass.limited', instant.read(2).physics[0]?.value ?? null, 3);

  // Staircase ramp, ZOH. Sum the geometric series independently of the runtime recurrence.
  const h = 0.25, r = Math.exp(-h / track.tauS);
  const ramp = Array.from({length: 5}, (_, k) => sample(k * h, k / 4));
  const sparse = timeA1.createContinuousMapper(config, ramp);
  const dense = timeA1.createContinuousMapper(config, ramp);
  for (let j = 0; j <= 32; j++) dense.read(j / 32);
  for (const k of [4, 1, 3, 0, 2]) {
    const atK = (k - (1 - r ** k) / (1 - r)) / 4;
    const mid = k * h + h / 2;
    const target = k / 4 + (atK - k / 4) * Math.exp(-h / (2 * track.tauS));
    const f = sparse.read(mid);
    measure('ramp.edge.' + k, sparse.read(k * h).feature?.filtered ?? null, atK);
    measure('ramp.mid.' + k, f.feature?.filtered ?? null, target);
    measure('ramp.force.' + k, f.physics[0]?.value ?? null, Math.min(3, 4 * target));
    requireShape(JSON.stringify(dense.read(mid)) === JSON.stringify(f), 'query cadence/order');
  }
  const gaps = timeA1.createContinuousMapper({...config, track: {...track, maxAgeS: 1}}, [
    sample(0, 0.75, 0.25), sample(1.25, 0), sample(1.5, null), sample(2, 0.25),
  ]);
  for (const [t, status] of [[0, 'not-arrived'], [1, 'stale'], [1.5, 'missing']] as const) {
    const f = gaps.read(t);
    requireShape(f.feature?.status === status && f.feature.filtered === null &&
      f.physics.length === 0 && f.appearance.length === 0 && Boolean(f.reason), status);
  }
  measure('gaps.prime', gaps.read(0.25).feature?.filtered ?? null, 0.75);
  measure('gaps.expiry', gaps.read(0.25).feature?.nextBoundaryS ?? null, 1);
  requireShape(gaps.read(1.25).feature?.status === 'valid', 'measured silence');
  measure('gaps.measuredSilence', gaps.read(1.25).physics[0]?.value ?? null, 0);
  measure('gaps.reprime', gaps.read(2).feature?.filtered ?? null, 0.25);
  const batched = timeA1.createFeatureTrack({...track, maxAgeS: 1}, [
    sample(0, 1), sample(0.5, 0.25, 1), sample(0.75, 0.5, 1), sample(2, 1, 3),
  ]);
  measure('batch.latest', batched.read(1).held, 0.5);
  measure('batch.contiguous', batched.read(1).filtered, 1);
  measure('batch.after', batched.read(1.5).filtered, 0.5 + 0.5 * Math.exp(-1));
  requireShape(batched.read(3).status === 'stale', 'expired on arrival');
  return rows;
}
import * as dynA1 from './continuousFeatureMap.ts';

/** Independent, deterministic 1-D test host, not a Kalokagathia integrator.
 * It consumes the actual frame at each physical tick and holds it for 1 s.
 * Numeric fixtures define stimuli and analytic references, not tolerances.
 */
export function runA1Dynamics(tolerances: Readonly<Record<string, number>> = {}): A1Check[] {
  const rows: A1Check[] = [];
  function record(name: string, observed: number, expected: number) {
    rows.push(a1Check('dynamics.' + name, observed, expected, tolerances));
  }
  const mass = 2, h = 1, x0 = 5;
  const base = {target: 'grain', inputMin: 0, inputMax: 1, outAtMin: 0,
    outAtMax: 4, limitMin: 0, limitMax: 2} as const;
  const force = {...base, id: 'push', kind: 'force', axis: [3, 0, 0]} as const;
  const drag = {...base, id: 'brake', kind: 'drag'} as const;
  const glow = {...base, id: 'glow', kind: 'appearance', key: 'emission', unit: 'gain'} as const;
  const track = {featureId: 'amp', unit: 'linear', tauS: 0, maxAgeS: 2};
  const sample = (value: number, i: number): dynA1.FeatureSample => ({
    featureId: track.featureId, unit: track.unit, timeS: i*h, availableS: i*h,
    windowStartS: i*h, windowEndS: i*h, value, valid: true,
  });
  const step = [0, 1, 1, 1].map(sample);
  const off = dynA1.createContinuousMapper({track, bindings: [force, glow]}, step);
  const arm = (binding: dynA1.FeatureBinding) =>
    dynA1.createContinuousMapper({enabled: true, track, bindings: [binding]}, step);
  const lit = arm(glow), pushed = arm(force), braked = arm(drag);
  function run(mapper: typeof off, target: string, v0: number) {
    let x = x0, v = v0, emission = 0;
    return step.map(({timeS}) => {
      const frame = mapper.read(timeS);
      let F = 0, gamma = 0;
      emission = 0; // empty frame removes only this mapper's contribution
      for (const c of frame.physics) {
        if (c.target !== target) continue;
        if (c.kind === 'force' && c.unit === 'N') F += c.value * c.axis[0];
        else if (c.kind === 'drag' && c.unit === 'kg/s') gamma += c.value;
        else throw new Error('Unexpected test-host physics route');
      }
      for (const c of frame.appearance) {
        if (c.target !== target) continue;
        if (c.kind !== 'appearance' || c.key !== 'emission' || c.unit !== 'gain')
          throw new Error('Unexpected test-host appearance route');
        emission = c.value;
      }
      // Exact substep for m dv/dt = F - gamma v with piecewise constant commands.
      if (gamma === 0) {
        x += v*h + F*h*h/(2*mass);
        v += F*h/mass;
      } else {
        const rate = gamma/mass, steady = F/gamma, decay = Math.exp(-rate*h);
        x += steady*h + (v-steady)*(-Math.expm1(-rate*h))/rate;
        v = steady + (v-steady)*decay;
      }
      return {x, v, emission, frame};
    });
  }
  // Independent reference: after one ballistic tick, F=+2 N or gamma=2 kg/s.
  // Equal signed velocity changes under force; opposite under drag, none at rest.
  for (const v0 of [-3, 0, 3]) {
    const free = run(off, 'grain', v0), view = run(lit, 'grain', v0);
    const push = run(pushed, 'grain', v0), brake = run(braked, 'grain', v0);
    for (let i = 0; i < step.length; ++i) {
      const t = (i+1)*h, dt = t-h, refX = x0+v0*t;
      const b = free[i]!, a = view[i]!, f = push[i]!, d = brake[i]!;
      if (b.frame.physics.length || b.frame.appearance.length ||
          a.frame.physics.length || a.frame.appearance.length !== 1 ||
          f.frame.appearance.length || f.frame.physics[0]?.kind !== 'force' ||
          d.frame.appearance.length || d.frame.physics[0]?.kind !== 'drag')
        throw new Error('A1 channel separation or default-off violation');
      const key = 'step.v' + v0 + '.t' + t + '.';
      record(key+'off.x', b.x, refX);
      record(key+'off.v', b.v, v0);
      record(key+'appearance.dx', a.x-b.x, 0);
      record(key+'appearance.dv', a.v-b.v, 0);
      record(key+'appearance.gain', a.emission, i === 0 ? 0 : 2);
      record(key+'force.dx', f.x-b.x, dt*dt/2);
      record(key+'force.dv', f.v-b.v, dt);
      record(key+'drag.dx', d.x-b.x, v0*(1-Math.exp(-dt)-dt));
      record(key+'drag.dv', d.v-b.v, v0*(Math.exp(-dt)-1));
    }
  }
  const both = dynA1.createContinuousMapper({enabled: true, track, bindings: [force, glow]}, step);
  for (const [i, b] of run(both, 'other', 3).entries()) {
    record('other.x.'+i, b.x, x0+3*(i+1)*h);
    record('other.v.'+i, b.v, 3);
    record('other.gain.'+i, b.emission, 0);
  }
  // Ramp 0, 1/4, 1/2, 3/4. A one-tick half-life gives filtered levels
  // 0, 0, 1/8, 5/16 at the four left edges; bypass hits the upper limit.
  for (const [name, tauS, expectedN] of [
    ['raw', 0, [0, 1, 2, 2]], ['lag', h/Math.LN2, [0, 0, 0.5, 1.25]],
  ] as const) {
    const ramp = dynA1.createContinuousMapper({enabled: true, track: {...track, tauS},
      bindings: [force]}, [0, 0.25, 0.5, 0.75].map(sample));
    for (const [i, b] of run(ramp, 'grain', 0).entries()) {
      const impulses = expectedN.slice(0, i+1);
      const v = impulses.reduce<number>((s, F) => s + F*h/mass, 0);
      const x = impulses.reduce<number>((s, F, j) => s + F*h*h*(i-j+0.5)/mass, x0);
      record('ramp.'+name+'.x.'+i, b.x, x);
      record('ramp.'+name+'.v.'+i, b.v, v);
    }
  }
  return rows;
}

/** No tests run at import time; numeric records default to unrated. */
export function runA1Checks(tolerances: Readonly<Record<string, number>> = {}): A1Check[] {
  return [...runA1Timing(tolerances),...runA1Dynamics(tolerances)];
}
