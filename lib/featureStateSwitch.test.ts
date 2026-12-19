/** Isolated 追284 verification. No implicit numerical grade. */
export interface A6Check {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function a6Check(
  metric: string, observed: number | null, expected: number | null,
  tolerances: Readonly<Record<string, number>>, reason: string | null = null,
): A6Check {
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

import * as historyA6 from './featureStateSwitch.ts';

/** Physical-time fixtures. Route codes read both exported commands, not the mode bit. */
export function runA6History(
  tolerances: Readonly<Record<string, number>> = {},
): A6Check[] {
  const cfg = {
    enabled: true, scopeId: 'history', target: 'grains', initialMode: 'low',
    track: { featureId: 'amp', unit: 'linear', startS: 0, endS: 6, maxAgeS: 10 },
    enterThreshold: 0.75, returnThreshold: 0.25, enterDwellS: 0.5, returnDwellS: 0.75,
    modes: {
      low: { motionLaw: 'glide', controlGroup: 'quiet' },
      high: { motionLaw: 'whirl', controlGroup: 'active' },
    },
  } as const;
  type Pair = readonly [number, number];
  const make = (rows: readonly Pair[], initialMode: 'high' | 'low' = 'low') =>
    historyA6.createHistoryStateSwitch({ ...cfg, initialMode },
      rows.map(([t, value]) => ({
        featureId: cfg.track.featureId, unit: cfg.track.unit,
        windowStartS: t, windowEndS: t, timeS: t, availableS: t, valid: true, value,
      })));
  const checks: A6Check[] = [];
  function record(name: string, observed: number | null | undefined, expected: number) {
    checks.push(a6Check('history.' + name, observed ?? null, expected, tolerances,
      observed == null ? 'missing-observation' : null));
  }
  const modeCode = (mode: unknown) => mode === 'high' ? 1 : mode === 'low' ? 0 : null;
  type Route = { readonly motionLaw: string; readonly controlGroup: string };
  function routeCode(selection: Route | null | undefined) {
    if (selection?.motionLaw === 'whirl' && selection.controlGroup === 'active') return 1;
    if (selection?.motionLaw === 'glide' && selection.controlGroup === 'quiet') return 0;
    return null;
  }

  // Same initial mode, same signal from t=1 onwards. A change of sample inside
  // a qualifying interval must not move its deadline. Dwell is asymmetric.
  const tail: Pair[] = [[1, 0.5], [2, 0.25], [2.5, 0.125], [3, 0.5],
    [4, 0.75], [4.5, 0.5], [5.25, 0.25]];
  const above = make([[0, 0.875], [0.25, 0.75], ...tail]);
  const below = make([[0, 0.125], [0.25, 0.25], ...tail]);
  const a = above.read(1.5), b = below.read(1.5);
  record('above.current', a.value, 0.5);
  record('below.current', b.value, 0.5);
  record('above.mode', modeCode(a.mode), 1);
  record('below.mode', modeCode(b.mode), 0);
  record('above.route', routeCode(a.selection), 1);
  record('below.route', routeCode(b.selection), 0);
  // A deterministic instantaneous binary map must pick the same output for
  // equal inputs. Try both possible choices at that input, not just one cutoff.
  const mismatches = [0, 1].map(y =>
    Number(y !== routeCode(a.selection)) + Number(y !== routeCode(b.selection)));
  record('instantaneous.bestMismatchCount',
    a.value != null && a.value === b.value && routeCode(a.selection) !== null &&
    routeCode(b.selection) !== null ? Math.min(...mismatches) : null, 1);
  record('entry.pendingSinceS', above.read(0.375).pendingSinceS, 0);
  record('entry.dueS', above.read(0.375).dueS, 0.5);
  record('entry.before', modeCode(above.read(0.375).mode), 0);
  record('entry.at', routeCode(above.read(0.5).selection), 1);
  record('return.pendingSinceS', above.read(2.625).pendingSinceS, 2);
  record('return.dueS', above.read(2.625).dueS, 2.75);
  record('return.before', routeCode(above.read(2.625).selection), 1);
  record('return.at', routeCode(above.read(2.75).selection), 0);
  record('rejoin.below', routeCode(below.read(2.75).selection), 0);
  record('entry.exactThresholdAndReplacement', routeCode(above.read(4.5).selection), 1);
  const all = above.transitions(0, 6);
  record('above.count', all.length, 3);
  record('below.count', below.transitions(0, 6).length, 1);
  record('below.firstS', below.transitions(0, 6)[0]?.timeS, 4.5);
  [0.5, 2.75, 4.5].forEach((t, i) => {
    const event = all[i], key = 'event' + i + '.';
    record(key + 'timeS', event?.timeS, t);
    record(key + 'from', modeCode(event?.from), i % 2);
    record(key + 'to', modeCode(event?.to), 1 - i % 2);
    record(key + 'route', routeCode(event?.selection), 1 - i % 2);
    record(key + 'target', Number(event?.target === cfg.target), 1);
  });
  record('entry.qualifiedSinceS', all[0]?.qualifiedSinceS, 0);
  record('return.qualifiedSinceS', all[1]?.qualifiedSinceS, 2);
  const terminal = above.transitions(6, Infinity);
  record('terminal.count', terminal.length, 1);
  record('terminal.timeS', terminal[0]?.timeS, 6);
  record('terminal.returnRoute', routeCode(terminal[0]?.selection), 0);
  const cuts = [0, 0.125, 0.5, 1.25, 2.75, 4.5, 4.875, 6];
  const chunks = cuts.slice(1).flatMap((t, i) => above.transitions(cuts[i]!, t));
  record('partition.count', chunks.length, 3);
  record('partition.unique', new Set(chunks.map(e => e.id)).size, 3);
  record('partition.sameSequence', Number(chunks.length === all.length &&
    chunks.every((e, i) => e.id === all[i]?.id && e.timeS === all[i]?.timeS)), 1);
  record('partition.untilFirst', above.transitions(0, 0.5).length, 0);
  record('partition.firstAtStart', above.transitions(0.5, 2.75).length, 1);

  // Repeated alternating quarter-second passes never complete either dwell;
  // the final sustained input must still switch at the original full delay.
  const hops = Array.from({ length: 16 }, (_, i): Pair => [i / 4, i % 2 ? 0.125 : 0.875]);
  for (const start of ['low', 'high'] as const) {
    const low = start === 'low';
    const model = make([...hops, [4, 0.5], [4.5, low ? 0.875 : 0.125]], start);
    const prefix = 'chatter.' + start + '.';
    record(prefix + 'count', model.transitions(0, 4.5).length, 0);
    record(prefix + 'heldRoute', routeCode(model.read(4.25).selection), low ? 0 : 1);
    const events = model.transitions(4.5, 6);
    record(prefix + 'sustainedCount', events.length, 1);
    record(prefix + 'sustainedTimeS', events[0]?.timeS, low ? 5 : 5.25);
    record(prefix + 'sustainedRoute', routeCode(model.read(5.5).selection), low ? 1 : 0);
  }
  return checks;
}
import * as edgeA6 from './featureStateSwitch.ts';

/** Deterministic dyadic times: exact ties can be exercised without a hidden epsilon. */
export function runA6Edges(tolerances: Readonly<Record<string, number>> = {}): A6Check[] {
  const rows: A6Check[] = [];
  const observe = (key: string, value: number | null, ref: number) =>
    rows.push(a6Check('edge.' + key, value, ref, tolerances));
  const check = (key: string, actual: boolean) => observe(key, Number(actual), 1);
  const rejected = (fn: () => unknown): boolean => {
    try { fn(); return false; } catch (e) { return e instanceof RangeError || e instanceof TypeError; }
  };
  const featureId = 'level:α', unit = 'linear';
  const sample = (timeS: number, value: number | null, availableS = timeS) => ({
    featureId, unit, windowStartS: timeS - 1 / 16, windowEndS: timeS, timeS, availableS,
    value, valid: value !== null, ...(value === null ? { reason: 'gap' } : {}),
  });
  const config = {
    track: {featureId, unit, startS: 0, endS: 4, maxAgeS: 4},
    scopeId: 'edge|α', target: '群:1|β', initialMode: 'low' as const,
    enterThreshold: 2, returnThreshold: 1, enterDwellS: 0.5, returnDwellS: 0.25,
    modes: {low: {motionLaw: 'drift', controlGroup: '静:β'}, high: {motionLaw: 'spin', controlGroup: '動|α'}},
  };
  const on = {...config, enabled: true};
  const create = edgeA6.createHistoryStateSwitch;
  const gap = [
    sample(0, 2), sample(0.25, null), sample(0.5, 2), sample(1, 1.5),
    sample(1.25, 0), sample(1.375, null), sample(1.5, 0), sample(1.75, 2), sample(2.25, 1.5),
  ];
  const off = create(config, gap);
  check('off', off.read(1).status === 'disabled' && off.read(1).mode === null &&
    off.read(1).selection === null && off.transitions(0, 4).length === 0);
  const plan = create(on, gap);
  const missing = plan.read(1.375), zero = plan.read(1.5);
  check('missing', missing.status === 'missing' && missing.reason === 'gap' &&
    missing.value === null && missing.mode === 'high' && missing.pendingSinceS === null && missing.dueS === null);
  check('zero', zero.status === 'valid' && zero.value === 0 && zero.mode === 'high');
  observe('entryResumeS', plan.read(0.5).pendingSinceS, 0.5);
  observe('returnResumeS', zero.pendingSinceS, 1.5);
  observe('returnDueS', zero.dueS, 1.75);
  const all = plan.transitions(0, 4);
  observe('eventCount', all.length, 3);
  observe('entryS', all[0]?.timeS ?? null, 1);
  observe('returnS', all[1]?.timeS ?? null, 1.75);
  observe('entryAgainS', all[2]?.timeS ?? null, 2.25);
  check('replacementTie', all[0]?.sample?.timeS === 0.5 && all[0]?.qualifiedSinceS === 0.5 &&
    all[1]?.sample?.value === 0 && all[1]?.qualifiedSinceS === 1.5 &&
    plan.read(1).mode === 'high' && plan.read(1).value === 1.5 &&
    plan.read(1.75).mode === 'low' && plan.read(1.75).pendingSinceS === 1.75);
  const pieces = [...plan.transitions(0, 1), ...plan.transitions(1, 1.75),
    ...plan.transitions(1.75, 2.25), ...plan.transitions(2.25, 4)];
  check('partitions', plan.transitions(0, 1).length === 0 && plan.transitions(1, 1.75).length === 1 &&
    JSON.stringify(pieces) === JSON.stringify(all));
  check('identity', new Set(all.map(e => e.id)).size === 3 &&
    all.every(e => e.target === config.target && e.from !== e.to &&
      e.selection.motionLaw === config.modes[e.to].motionLaw &&
      e.selection.controlGroup === config.modes[e.to].controlGroup));
  const replay = create(on, gap).transitions(0, 4);
  const other = create({...on, scopeId: on.scopeId + ':2'}, gap).transitions(0, 4);
  check('scopedIds', replay.length === 3 && other.length === 3 &&
    all.every((e, i) => replay[i]?.id === e.id && !other.some(f => f.id === e.id)));
  check('seek', plan.read(2.25).selection?.controlGroup === '動|α' &&
    plan.read(0.875).selection?.motionLaw === 'drift' && plan.read(1.75).selection?.controlGroup === '静:β');
  const stale = create({...on, track: {...on.track, maxAgeS: 0.375}},
    [sample(0, 2), sample(0.5, 2), sample(0.75, 3), sample(1.25, 1)]);
  check('stale', stale.read(0.375).status === 'stale' && stale.read(0.375).pendingSinceS === null &&
    stale.read(0.375).value === null && stale.read(1.125).mode === 'high' && stale.read(1.125).dueS === null);
  observe('staleRestartS', stale.transitions(0, 4)[0]?.timeS ?? null, 1);
  observe('exactReturnThresholdS', stale.transitions(0, 4)[1]?.timeS ?? null, 1.5);
  const expires = create({...on, track: {...on.track, maxAgeS: 0.5}}, [sample(0, 2)]);
  check('expiryTie', expires.read(0.5).status === 'stale' && expires.read(0.5).mode === 'high' &&
    expires.transitions(0.5, 1)[0]?.sample?.timeS === 0);
  const late = create(on, [sample(0, 2, 0.75)]);
  check('notEarly', late.read(0.625).status === 'not-arrived' && late.read(0.625).value === null &&
    late.read(1).mode === 'low');
  observe('availableS', late.read(0.75).pendingSinceS, 0.75);
  observe('lateEntryS', late.transitions(0, 4)[0]?.timeS ?? null, 1.25);
  const old = create({...on, track: {...on.track, maxAgeS: 0.5}}, [sample(0, 2, 0.75)]);
  check('expiredOnArrival', old.read(0.75).status === 'stale' && old.transitions(0, 4).length === 0);
  const batch = create(on, [sample(0, 2), sample(0.125, 0, 0.25), sample(0.25, 2, 0.25)]);
  check('latestRelease', batch.read(0.25).sample?.timeS === 0.25 && batch.read(0.25).pendingSinceS === 0 &&
    batch.transitions(0, 4)[0]?.timeS === 0.5);
  const horizon = create(on, [sample(3.5, 2), sample(4, 0)]);
  check('finiteHorizon', rejected(() => horizon.read(-0.125)) && rejected(() => horizon.read(4)) &&
    horizon.transitions(0, 4).length === 0 && horizon.transitions(4, 4.5)[0]?.timeS === 4);
  const source = sample(0, 2);
  const mutable = {...on, modes: {...on.modes, high: {...on.modes.high}}};
  const copy = create(mutable, [source]);
  source.value = 0;
  mutable.modes.high.motionLaw = 'edited';
  check('snapshot', copy.read(1).value === 2 && copy.read(1).selection?.motionLaw === 'spin' &&
    copy.transitions(0, 4)[0]?.sample?.value === 2);
  check('readOnly', Object.isFrozen(all) && all.every(e => Object.isFrozen(e) &&
    Object.isFrozen(e.selection) && Object.isFrozen(e.sample)) && Object.isFrozen(zero) &&
    Object.isFrozen(zero.selection) && Object.isFrozen(zero.sample));
  check('badFeature', rejected(() => create(on, [{...sample(0, 2), unit: 'dB'}])) &&
    rejected(() => create(on, [sample(0, 2, 1), sample(0.25, 1)])));
  return rows;
}

/** No work at import; supply absolute tolerances by metric name if desired. */
export function runA6Checks(tolerances: Readonly<Record<string, number>> = {}): A6Check[] {
  return [...runA6History(tolerances),...runA6Edges(tolerances)];
}
