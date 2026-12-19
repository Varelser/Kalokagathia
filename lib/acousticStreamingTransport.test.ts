/** Isolated streaming and radiation trajectory diagnostics. Numerical thresholds are caller-owned. */
import {
  createAcousticStreamingTransport,
  type MeanTransportVec3, type MeanTransportConfig, type MeanTransportParticle, type MeanTransportPoint, type StreamingReport, type RadiationTransportReport,
} from "./acousticStreamingTransport.ts";

export interface A10cObservation {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function a10cCheck(tolerances: Readonly<Record<string, number>>, metric: string,
  observed: number | null, expected: number | null, reason?: string): A10cObservation {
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

/** Same pressure provenance, independently prescribed mean flow and radiation.
 * No mean source is inferred from acoustic pressure; these are transport fixtures,
 * not a test of the external streaming solver or a radiation-force law. */
function a10cArms(tolerances: Readonly<Record<string, number>>): A10cObservation[] {
  type V = MeanTransportVec3;
  const out: A10cObservation[] = [];
  const note = (name: string, value: number | null, reference: number, reason?: string) => {
    out.push(a10cCheck(tolerances, 'arms.' + name, value, reference, reason));
  };
  const axes = [0, 1, 2] as const;
  const env = { clockId: 'acoustic-clock', frameId: 'laboratory',
    pressureFieldId: 'shared-nonzero-standing-wave', pressureGeneration: 7 };
  const t0 = 1, dt = 1 / 8, count = 8, duration = count * dt;
  const x0: V = [1 / 8, 1 / 4, -1 / 8];
  const flow: V = [1 / 4, -1 / 8, 1 / 16], force: V = [-1 / 2, 1 / 4, -1 / 4];
  // Closed forms, independent of the command's reported velocity.
  const drift: V = [-1 / 8, 1 / 16, -1 / 16]; // mobility = 1/4 m/(N s)
  const mixed: V = [1 / 8, -1 / 16, 0]; // z cancels but x and y do not
  const stamps = [2, 4, 6, 8] as const;
  function run(name: string, streamingEnabled: boolean, radiationEnabled: boolean,
               mobilityMPerNs: number, referenceVelocity: V): { path: V[]; mean: V | null } {
    // Completed interval [t-dt,t], representative t-dt/2. Its lifetime must
    // cover all of [t,t+dt), not merely the instant at which we sample it.
    const transport = createAcousticStreamingTransport({ ...env, enabled: true,
      streamingEnabled, radiationEnabled, maxAgeS: 2 * dt });
    let particle: MeanTransportParticle = { id: 'tagged-grain', generation: 1,
      timeS: t0, positionM: x0, clockId: env.clockId, frameId: env.frameId, mobilityMPerNs };
    const path: V[] = [[...x0]];
    let matching = 0, matchingChannels = 0;
    const integral: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const t = t0 + i * dt;
      const point = { ...env, positionM: particle.positionM, fieldGeneration: 3,
        timeS: t - dt / 2, windowStartS: t - dt, windowEndS: t, availableS: t,
        source: 'prescribed-test', valid: true } as const;
      // Both reports stay present under each cut. Only the switches vary.
      const streaming: StreamingReport = { ...point, id: name + ':flow:' + i,
        fieldId: 'prescribed-mean-flow', kind: 'streaming', unit: 'm/s', velocityMPerS: flow };
      const radiation: RadiationTransportReport = { ...point, id: name + ':force:' + i,
        fieldId: 'prescribed-radiation', kind: 'radiation', unit: 'N', forceN: force };
      const result = transport.step(particle, { streaming, radiation }, dt);
      if (result.reading?.pressureFieldId === env.pressureFieldId &&
          result.reading.pressureGeneration === env.pressureGeneration) matching++;
      if (result.reading?.streaming.status === (streamingEnabled ? 'active' : 'off') &&
          result.reading.radiation.status === (radiationEnabled ? 'active' : 'off')) matchingChannels++;
      const next = result.next;
      if (!next || next.timeS !== t + dt || next.id !== particle.id ||
          next.generation !== particle.generation) break;
      for (const axis of axes) {
        integral[axis] += dt * (path[i]![axis] + next.positionM[axis]) / 2;
      }
      path.push([...next.positionM]);
      particle = next;
    }
    note(name + '.samePressureSteps', matching, count);
    note(name + '.channelSteps', matchingChannels, count);
    note(name + '.alignedSteps', path.length - 1, count);
    const mean: V | null = path.length === count + 1
      ? [integral[0] / duration, integral[1] / duration, integral[2] / duration] : null;
    for (const axis of axes) {
      for (const step of stamps) {
        const actual = path[step];
        note(name + '.xM.' + step + '.' + axis, actual?.[axis] ?? null,
          x0[axis] + referenceVelocity[axis] * (step * dt), actual ? undefined : 'missing-aligned-step');
      }
      // Trapezoidal average is exact for these affine paths. Never average a partial trace.
      note(name + '.timeMeanM.' + axis, mean?.[axis] ?? null,
        x0[axis] + referenceVelocity[axis] * duration / 2, mean ? undefined : 'incomplete-path');
    }
    return { path, mean };
  }
  const both = run('both', true, true, 1 / 4, mixed);
  const noFlow = run('cutStreaming', false, true, 1 / 4, drift);
  const noForce = run('cutRadiation', true, false, 1 / 4, flow);
  const neither = run('pressureOnly', false, false, 1 / 4, [0, 0, 0]);
  run('zeroMobility', true, true, 0, flow);
  for (const axis of axes) {
    const b = both.mean, r = noFlow.mean, s = noForce.mean, n = neither.mean;
    note('meanStreamingContrastM.' + axis, b && r ? b[axis] - r[axis] : null,
      flow[axis] * duration / 2, b && r ? undefined : 'unpaired-mean-flow-cut');
    note('meanRadiationContrastM.' + axis, b && s ? b[axis] - s[axis] : null,
      drift[axis] * duration / 2, b && s ? undefined : 'unpaired-mean-force-cut');
    note('meanInteractionM.' + axis, b && r && s && n ? b[axis] - r[axis] - s[axis] + n[axis] : null,
      0, b && r && s && n ? undefined : 'incomplete-mean-factorial');
  }
  for (const i of stamps) {
    const b = both.path[i], r = noFlow.path[i], s = noForce.path[i], n = neither.path[i];
    for (const axis of axes) {
      const suffix = '.' + i + '.' + axis;
      note('streamingContrastM' + suffix, b && r ? b[axis] - r[axis] : null,
        flow[axis] * (i * dt), b && r ? undefined : 'unpaired-flow-cut');
      note('radiationContrastM' + suffix, b && s ? b[axis] - s[axis] : null,
        drift[axis] * (i * dt), b && s ? undefined : 'unpaired-force-cut');
      // Superposition is expected ONLY for these uniform, time-independent inputs.
      note('interactionM' + suffix, b && r && s && n ? b[axis] - r[axis] - s[axis] + n[axis] : null,
        0, b && r && s && n ? undefined : 'incomplete-factorial');
    }
  }
  return out;
}

/** Structural observations use 1 for the named invariant and 0 for its violation;
 * as for trajectory errors, no tolerance is supplied by the fixture. */
function a10cEdges(tolerances: Readonly<Record<string, number>>): A10cObservation[] {
  const out: A10cObservation[] = [];
  const note = (name: string, actual: number | null, expected: number) => {
    out.push(a10cCheck(tolerances, 'edges.' + name, actual, expected));
  };
  const invariant = (name: string, value: boolean) => note(name, Number(value), 1);
  const frame = { clockId: 'lab-time', frameId: 'lab-space' };
  const env = { ...frame, pressureFieldId: 'fixed-p', pressureGeneration: 5 };
  const cfg: MeanTransportConfig = { ...env, streamingEnabled: true,
    radiationEnabled: true, maxAgeS: 2 };
  const p: MeanTransportParticle = { ...frame, id: 'p', generation: 8, timeS: 4,
    positionM: [1, 0, 0], mobilityMPerNs: 1 / 4 };
  const base: MeanTransportPoint = { ...env, positionM: p.positionM, id: 'flow-1',
    fieldId: 'stream', fieldGeneration: 7, timeS: 3, windowStartS: 2.5,
    windowEndS: 3.5, availableS: 4 };
  const s: StreamingReport = { ...base, kind: 'streaming', source: 'prescribed-test',
    valid: true, unit: 'm/s', velocityMPerS: [1, 0, 0] };
  const r: RadiationTransportReport = { ...base, id: 'force-1', fieldId: 'force',
    timeS: 2.5, windowStartS: 2, windowEndS: 3, kind: 'radiation',
    source: 'prescribed-test', valid: true, unit: 'N', forceN: [0, 2, 0] };
  const reports = { streaming: s, radiation: r };
  const both = createAcousticStreamingTransport({ ...cfg, enabled: true });
  const flow = createAcousticStreamingTransport({ ...cfg, enabled: true, radiationEnabled: false });
  const force = createAcousticStreamingTransport({ ...cfg, enabled: true, streamingEnabled: false });
  let reads = 0;
  const unused = {
    get streaming(): StreamingReport { reads++; return s; },
    get radiation(): RadiationTransportReport { reads++; return r; },
  };
  const disabled = createAcousticStreamingTransport(cfg).step(p, unused, 0.5);
  invariant('defaultOff', disabled.status === 'disabled' && disabled.next === null &&
    disabled.displacementM === null && disabled.reading.totalVelocityMPerS === null);
  const onlyS = flow.evaluate(p, { streaming: s, get radiation() { return unused.radiation; } });
  const onlyR = force.evaluate(p, { radiation: r, get streaming() { return unused.streaming; } });
  note('offChannelReads', reads, 0);
  invariant('explicitCuts', onlyS.status === 'active' && onlyS.radiation.status === 'off' &&
    onlyR.status === 'active' && onlyR.streaming.status === 'off');

  function blocked(name: string, report: StreamingReport | null,
                   status: 'invalid' | 'missing' | 'not-yet-available') {
    const b = both.step(p, { streaming: report, radiation: r }, 0.25);
    const read = b.reading;
    invariant(name, b.status === 'blocked' && b.next === null && b.displacementM === null &&
      read.totalVelocityMPerS === null && read.radiation.status === 'active' &&
      read.streaming.status === status && read.streaming.value === null);
    return read.streaming;
  }
  blocked('absentFlow', null, 'missing');
  blocked('invalidFlow', { ...s, valid: false, velocityMPerS: null }, 'invalid');
  const future = blocked('future', { ...s, availableS: 4.5,
    get velocityMPerS(): MeanTransportVec3 { reads++; return [2, 0, 0]; } }, 'not-yet-available');
  invariant('noFutureMetadata', future.reportId === null && future.fieldId === null &&
    future.fieldGeneration === null && future.validUntilS === null);
  note('unavailableReadsIncludingCuts', reads, 0);
  const malformed: Record<string, Partial<MeanTransportPoint>> = {
    badClock: { clockId: 'audio-time' }, badFrame: { frameId: 'screen' },
    badPressure: { pressureFieldId: 'other-p' }, badGeneration: { pressureGeneration: 4 },
    badPosition: { positionM: [1, 0, 1] }, emptyWindow: { windowStartS: 3, windowEndS: 3 },
    outsideWindow: { timeS: 3.75 }, prematurePublication: { windowEndS: 4.25 },
  };
  for (const [name, patch] of Object.entries(malformed)) blocked(name, { ...s, ...patch }, 'invalid');
  // Malformed external JSON must not convert a linear pressure field into streaming.
  blocked('linearPressureIsNotMeanFlow',
    { ...s, source: 'linear-pressure' } as unknown as StreamingReport, 'invalid');
  const absent = both.evaluate(p, { streaming: s, radiation: null });
  invariant('absentForce', absent.status === 'blocked' && absent.radiation.status === 'missing' &&
    absent.streaming.status === 'active' && absent.totalVelocityMPerS === null);
  const zero = flow.step(p, { streaming: { ...s, velocityMPerS: [0, 0, 0] }, radiation: null }, 0.5);
  invariant('observedZero', zero.status === 'active' && zero.reading.streaming.status === 'active');
  note('observedZero.xM', zero.next?.positionM[0] ?? null, 1);

  // Expiry measured from the representative time, not from publication.
  const end = both.step(p, reports, 0.5);
  note('firstExpiryS', end.reading.radiation.validUntilS, 4.5);
  note('secondExpiryS', end.reading.streaming.validUntilS, 5);
  note('atExpiryS', end.next?.timeS ?? null, 4.5);
  note('atExpiry.xM', end.next?.positionM[0] ?? null, 1.5);
  note('atExpiry.yM', end.next?.positionM[1] ?? null, 0.25);
  const over = both.step(p, reports, 0.75);
  invariant('noClippedPartialStep', over.status === 'expires-during-step' &&
    over.next === null && over.displacementM === null);
  const stale = both.evaluate({ ...p, timeS: 4.5 }, reports);
  invariant('expiryExcluded', stale.status === 'blocked' && stale.streaming.status === 'active' &&
    stale.radiation.status === 'stale' && stale.radiation.value === null);
  note('cutExcludesExpiryS', flow.step(p, reports, 1).next?.timeS ?? null, 5);

  // At x=1.5 the prescribed velocity changes from 1 to 3 m/s. The host must
  // re-query at the moved point, even while the old report is fresh in time.
  const mid = flow.step(p, reports, 0.5).next;
  invariant('movedNeedsResample', mid !== null &&
    flow.evaluate(mid, reports).streaming.status === 'invalid');
  const last = mid && flow.step(mid, { streaming: { ...s, id: 'flow-2', positionM: mid.positionM,
    velocityMPerS: [mid.positionM[0] >= 1.5 ? 3 : 1, 0, 0] }, radiation: null }, 0.5);
  note('resampled.xM', last?.next?.positionM[0] ?? null, 3);
  invariant('particleIdentity', last?.next?.id === p.id && last.next.generation === p.generation);
  note('repeatFromOriginal.xM', flow.step(p, reports, 0.5).next?.positionM[0] ?? null, 1.5);
  return out;
}

/** No numerical verdict unless a caller supplies a metric tolerance. */
export function runA10cChecks(tolerances: Readonly<Record<string, number>> = {}): readonly A10cObservation[] {
  const results = [...a10cArms(tolerances), ...a10cEdges(tolerances), ...a10cSpatial(tolerances)];
  if (new Set(results.map((r) => r.metric)).size !== results.length) {
    throw new Error("Duplicate A10c metric ID");
  }
  return results;
}

/** Standing-pressure fixture: the field is fixed in world space for all arms.
 * The supplied streaming is transversal and is not calculated from pressure. */
function a10cSpatial(tolerances: Readonly<Record<string, number>>): A10cObservation[] {
  const env = {clockId:'physical',frameId:'channel',pressureFieldId:'standing-p-fixture',pressureGeneration:4};
  const p0: MeanTransportParticle = {
    id:'sphere',generation:1,timeS:1,positionM:[0.25,0,0],mobilityMPerNs:0.5,
    clockId:env.clockId,frameId:env.frameId,
  };
  const k = Math.PI / 2, forcePeak = 0.5, flow = 0.125;
  const pAt = (x: number, t: number) => 8 * Math.cos(k * x) * Math.cos(2*Math.PI * t);
  const out: A10cObservation[] = [];
  let controlReadback: number[] | null = null;
  for (const [flowOn, forceOn] of [[false,false],[true,false],[false,true],[true,true]] as const) {
    for (const n of [8,32]) {
      const solver = createAcousticStreamingTransport({...env,enabled:true,
        streamingEnabled:flowOn,radiationEnabled:forceOn,maxAgeS:2});
      const key = `spatial.${Number(flowOn)}${Number(forceOn)}.n${n}.`;
      const h = 1/n;
      const pressure: number[] = [];
      let actual: MeanTransportParticle | null = p0;
      for (let i=0;i<n && actual!==null;i++) {
        const t = 1+i*h;
        // A fixed physical probe observes the same external pressure even when a
        // particle in another arm follows a different trajectory.
        pressure.push(pAt(0.25,t));
        const common: MeanTransportPoint = {
          ...env,id:'mean-'+i,fieldId:'fixture',fieldGeneration:0,
          timeS:t,windowStartS:t-1,windowEndS:t,availableS:t,positionM:actual.positionM,
        };
        const u: StreamingReport = {...common,fieldId:'transverse-fixture',kind:'streaming',
          source:'prescribed-test',unit:'m/s',valid:true,velocityMPerS:[0,flow,0]};
        const f: RadiationTransportReport = {...common,fieldId:'standing-force-fixture',kind:'radiation',
          source:'prescribed-test',unit:'N',valid:true,forceN:[forcePeak*Math.sin(2*k*actual.positionM[0]),0,0]};
        actual = solver.step(actual,{streaming:u,radiation:f},h).next;
      }
      if (controlReadback===null && n===32) controlReadback = pressure;
      const compare = n===32 && controlReadback!==null && pressure.length===32;
      if (compare) out.push(a10cCheck(tolerances,key+'pressureFixedProbeDifferencePa',
        Math.max(...pressure.map((v,i)=>Math.abs(v-controlReadback![i]!))),0));
      else if (n===32) out.push(a10cCheck(tolerances,key+'pressureFixedProbeDifferencePa',null,0,
        'incomplete pressure readback'));
      // dx/dt = B sin(2kx) => tan(kx(t))=tan(kx0) exp(2kBt).
      const expectedX = forceOn
        ? Math.atan(Math.tan(k*p0.positionM[0])*Math.exp(2*k*p0.mobilityMPerNs*forcePeak))/k
        : p0.positionM[0];
      out.push(a10cCheck(tolerances,key+'endXM',actual?.positionM[0]??null,expectedX));
      out.push(a10cCheck(tolerances,key+'endYM',actual?.positionM[1]??null,flowOn?flow:0));
      out.push(a10cCheck(tolerances,key+'endS',actual?.timeS??null,2));
    }
  }
  return out;
}
