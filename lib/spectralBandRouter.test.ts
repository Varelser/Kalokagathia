/** 追280 isolated verification: caller sets absolute tolerances, never a release grade. */
export interface A2Check {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function a2Check(
  metric: string, observed: number | null, expected: number | null,
  tolerances: Readonly<Record<string, number>>, reason: string | null = null,
): A2Check {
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
import * as exchangeA2 from './spectralBandRouter.ts';

/**
 * Swap low and mid, keeping total energy and the high band fixed.
 * References are hand-calculated; the test does not call the router to
 * predict its own output. One-band probes distinguish intentional crossfeed
 * from leakage hidden by cancellation in a swap. No RNG or implicit grades.
 */
export function runA2Exchange(tolerances: Readonly<Record<string, number>> = {}): A2Check[] {
  const rows: A2Check[] = [];
  function record(name: string, observed: number | null, expected: number) {
    rows.push(a2Check('exchange.' + name, observed, expected, tolerances,
      observed === null ? 'missing-or-ambiguous-destination' : null));
  }
  const track = {streamId:'three-bands', unit:'J', bandIds:['low','mid','high'], maxAgeS:2};
  function sample(timeS: number, b: readonly [number,number,number], reverse=false) {
    const values = track.bandIds.map((bandId,i) => ({bandId,value:b[i]!}));
    return {streamId:track.streamId, unit:track.unit, windowStartS:timeS-0.5,
      windowEndS:timeS, timeS, availableS:timeS, valid:true,
      values:reverse ? values.reverse() : values};
  }
  const samples = [sample(1,[5,1,2]), sample(2,[1,5,2]), sample(3,[1,5,2],true),
    sample(4,[1,0,0]), sample(5,[0,1,0]), sample(6,[0,0,1])];
  const force = (id: string, target: string, weights: number[]) =>
    ({id,target,key:'forceX',kind:'physical',mode:'raw',weights,outputUnit:'N'} as const);
  for (const cross of [false,true]) {
    const arm = cross ? 'mixed.' : 'diagonal.';
    const routes = [
      force('x','groupA',cross ? [2,-0.5,0.25] : [2,0,0]),
      force('y','groupB',cross ? [0.25,3,-0.5] : [0,3,0]),
      force('z','groupC',[0,0,-1]),
      {id:'shape',target:'groupA',key:'glow',kind:'appearance',mode:'shape',
        weights:[0.25,0.75,0.5],outputUnit:'gain'},
      {id:'sum',target:'groupB',key:'glow',kind:'appearance',mode:'total',
        weights:[0.125],outputUnit:'gain'},
    ] as const;
    const off = exchangeA2.createBandRouter({track,routes},samples).read(1);
    record(arm+'defaultOff.commands',off.physics.length+off.appearance.length,0);
    const router = exchangeA2.createBandRouter({track,routes,enabled:true},samples);
    // Fetch the actual group/key command on the intended channel, not just a diagnostic.
    function observe(timeS: number, label: string, reference: readonly number[]) {
      const frame = router.read(timeS);
      record(arm+label+'.commandCount',frame.physics.length+frame.appearance.length,routes.length);
      const readings = routes.map((r,i) => {
        const channel = r.kind === 'physical' ? frame.physics : frame.appearance;
        const found = channel.filter(c => c.target === r.target && c.key === r.key);
        const c = found.length === 1 ? found[0] : undefined;
        const linked = !!c && c.id === r.id && c.mode === r.mode && c.kind === r.kind &&
          c.unit === r.outputUnit && c.timeS === timeS;
        const value = linked && c ? c.value : null;
        record(arm+label+'.'+r.id,value,reference[i]!);
        return value;
      });
      record(arm+label+".linkedCount",readings.filter(v => v !== null).length,routes.length);
      return readings;
    }
    const before = observe(1,'before',cross ? [10,3.25,-2,0.375,1] : [10,3,-2,0.375,1]);
    const swapped = cross ? [0,14.25,-2,0.625,1] : [2,15,-2,0.625,1];
    const after = observe(2,'after',swapped);
    const reordered = observe(3,'reordered',swapped);
    const delta = cross ? [-10,11,0,0.25,0] : [-8,12,0,0.25,0];
    routes.forEach((r,i) => {
      const a = before[i]!, b = after[i]!, c = reordered[i]!;
      record(arm+'signedDelta.'+r.id,b === null || a === null ? null : b-a,delta[i]!);
      record(arm+'wireOrderDelta.'+r.id,c === null || b === null ? null : c-b,0);
    });
    // Unit probes: the first three outputs must recover each column of W.
    observe(4,'lowOnly',[2,cross ? 0.25 : 0,0,0.25,0.125]);
    observe(5,'midOnly',[cross ? -0.5 : 0,3,0,0.75,0.125]);
    observe(6,'highOnly',[cross ? 0.25 : 0,cross ? -0.5 : 0,-1,0.5,0.125]);
  }
  return rows;
}


import * as shapeA2 from './spectralBandRouter.ts';

/** Same spectrum at different energy, and adversarial timing/input controls. */
export function runA2Shape(tolerances: Readonly<Record<string, number>> = {}): A2Check[] {
  const out: A2Check[] = [];
  const report = (name: string, actual: number | null, expected: number) => {
    out.push(a2Check('shape.' + name, actual, expected, tolerances,
      actual === null ? 'required-observation-unavailable' : null));
  };
  const contract = (ok: boolean, label: string) => {
    if (!ok) throw new Error('A2 shape contract: ' + label);
  };
  const track = {streamId: 'fft-energy', unit: 'J', bandIds: ['low','mid','high'], maxAgeS: 2};
  const routes = [
    {id: 'direct', target: 'cloud', key: 'forceX', kind: 'physical', mode: 'raw',
      weights: [2, -1, 0.5], outputUnit: 'N'},
    {id: 'global', target: 'cloud', key: 'emission', kind: 'appearance', mode: 'total',
      weights: [0.25], outputUnit: 'W'},
    {id: 'balance', target: 'dust', key: 'forceY', kind: 'physical', mode: 'shape',
      weights: [2, -1, 0.5], outputUnit: 'N'},
  ] as const;
  const cfg = {enabled: true, track, routes};
  const sample = (timeS: number, availableS: number, scale: number | null): shapeA2.BandSample => ({
    streamId: track.streamId, unit: track.unit, timeS, availableS,
    windowStartS: timeS - 0.125, windowEndS: timeS + 0.125, valid: scale !== null,
    // Deliberately not in matrix column order.
    values: scale === null ? null : [
      {bandId: 'high', value: 5 * scale}, {bandId: 'low', value: scale},
      {bandId: 'mid', value: 2 * scale},
    ],
    ...(scale === null ? {reason: 'gap'} : {}),
  });
  const first = sample(0.25, 0.5, 1);
  const samples = [first, sample(1, 2.25, 9), sample(1.5, 2.25, 3),
    sample(2.5, 2.75, 0), sample(3, 3.25, null), sample(4, 6, 1), sample(6.25, 6.5, 2 ** -80)];
  const router = shapeA2.createBandRouter(cfg, samples);
  for (const [name, t, s] of [
    ['base', 0.5, 1], ['scaled', 2.25, 3], ['faint', 6.5, 2 ** -80],
  ] as const) {
    const f = router.read(t);
    contract(f.feature?.status === 'valid' && f.physics.length === 2 && f.appearance.length === 1,
      name + ': output lanes');
    report(name + '.T', f.feature?.total ?? null, 8 * s);
    for (const [i, b] of [1, 2, 5].entries()) {
      report(name + '.b.' + i, f.feature?.raw?.[i] ?? null, b * s);
      report(name + '.normalized.' + i, f.feature?.shape?.[i] ?? null, b / 8);
    }
    // Independently expanded W rows: 2*1 - 2 + 5/2 = 5/2; T=8.
    report(name + '.direct', f.physics.find(c => c.id === 'direct')?.value ?? null, 2.5 * s);
    report(name + '.global', f.appearance.find(c => c.id === 'global')?.value ?? null, 2 * s);
    report(name + '.balance', f.physics.find(c => c.id === 'balance')?.value ?? null, 5 / 16);
    const parts = f.diagnostics.find(d => d.id === 'balance')?.contributions;
    contract(parts?.length === 3, 'missing shape contribution breakdown');
    for (const [i, ref] of [1/4, -1/4, 5/16].entries())
      report(name + '.balance.part.' + i, parts?.[i] ?? null, ref);
  }
  const zero = router.read(2.75);
  const suppressed = zero.diagnostics.find(d => d.id === 'balance');
  contract(zero.feature?.status === 'valid' && zero.feature.shape === null &&
    zero.physics.length === 1 && zero.physics[0]?.id === 'direct' &&
    zero.appearance.length === 1 && zero.appearance[0]?.id === 'global' &&
    suppressed?.value === null && suppressed.contributions === null &&
    suppressed.reason === 'undefined-shape-at-silence', 'silence is not missing');
  report('silence.T', zero.feature?.total ?? null, 0);
  report('silence.direct', zero.physics[0]?.value ?? null, 0);
  report('silence.global', zero.appearance[0]?.value ?? null, 0);

  for (const [t, status] of [[0.375, 'not-arrived'], [3.25, 'missing'], [6, 'stale'],
    [8.25, 'stale']] as const) {
    const f = router.read(t);
    contract(f.feature?.status === status && f.feature.raw === null &&
      f.feature.total === null && f.feature.shape === null && Boolean(f.feature.reason) &&
      f.physics.length === 0 && f.appearance.length === 0 &&
      f.diagnostics.every(d => d.value === null && d.contributions === null && Boolean(d.reason)),
      status + ': fabricated or held a command');
  }
  contract(router.read(3.25).feature?.reason === 'gap', 'lost gap provenance');
  // At 2.25 the prior hold expires and two analyses arrive together: newest wins.
  const prefix = shapeA2.createBandRouter(cfg, [first]);
  contract(JSON.stringify(prefix.read(2)) === JSON.stringify(router.read(2)), 'unreleased suffix');
  contract(prefix.read(2.25).feature?.status === 'stale', 'expiry from representative time');
  report('batch.representative', router.read(2.25).feature?.sample?.timeS ?? null, 1.5);
  report('batch.expiry', router.read(2.25).feature?.nextBoundaryS ?? null, 3.5);
  const dense = shapeA2.createBandRouter(cfg, samples.map(s =>
    ({...s, values: s.values ? [...s.values].reverse() : null})));
  for (let i = 0; i <= 72; i++) dense.read(i / 8);
  for (const t of [6.5, 2.75, 0.25, 2.25, 3.25, 2, 8.25]) {
    contract(JSON.stringify(dense.read(t)) === JSON.stringify(router.read(t)),
      'wire order, read cadence or seek changed output');
  }

  const rejects = (name: string, f: () => unknown) => {
    try { f(); } catch (e) {
      if (e instanceof TypeError || e instanceof RangeError) return;
      throw e;
    }
    throw new Error('A2 accepted ' + name);
  };
  const wire = first.values!;
  const invalid = (patch: Partial<shapeA2.BandSample>) =>
    shapeA2.createBandTrack(track, [{...first, ...patch}]);
  rejects('unit mismatch', () => invalid({unit: 'dB'}));
  rejects('foreign stream', () => invalid({streamId: 'other'}));
  rejects('partial vector', () => invalid({values: wire.slice(1)}));
  rejects('duplicate ID', () => invalid({values: [wire[0]!,wire[1]!,wire[1]!]}));
  rejects('foreign ID', () => invalid({values: [...wire.slice(1), {bandId: 'x', value: 1}]}));
  rejects('negative integral', () => invalid({values: [...wire.slice(1), {bandId: 'high', value: -1}]}));
  rejects('missing with values', () => invalid({valid: false}));
  rejects('release inside window', () => invalid({availableS: first.timeS}));
  rejects('duplicated columns', () => shapeA2.createBandTrack({...track, bandIds: ['x','x']}, []));
  rejects('out-of-order release', () => shapeA2.createBandTrack(track,
    [sample(1, 3, 1), sample(2, 2.5, 1)]));
  const withRow = (row: shapeA2.BandRoute) =>
    shapeA2.createBandRouter({...cfg, routes: [routes[0], row]}, [first]);
  rejects('duplicate route ID', () => withRow({...routes[1], id: routes[0].id}));
  rejects('duplicate destination', () => withRow({...routes[0], id: 'other'}));
  rejects('wide total row', () => withRow({...routes[1], weights: [1,1,1]}));
  rejects('short shape row', () => withRow({...routes[2], weights: [1,1]}));
  rejects('nonfinite weight', () => withRow({...routes[1], weights: [NaN]}));
  return out;
}

/** No tests run at import time; numeric records default to unrated. */
export function runA2Checks(tolerances: Readonly<Record<string, number>> = {}): A2Check[] {
  return [...runA2Exchange(tolerances),...runA2Shape(tolerances)];
}
