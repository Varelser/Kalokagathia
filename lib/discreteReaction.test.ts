// 追271 / 追269. Standalone diagnostic runner. No auto-run or product thresholds.
// A structural contradiction throws. Absence of a throw is NOT a numerical verdict.
import {
  advanceReaction, createReaction, gillespieReference, recountEvents, referenceBinomial,
  restoreReaction, REACTION_VERSION, RNG_VERSION, snapshotReaction, uniform01,
} from './discreteReaction.ts';

export type ReactionMetric = 'mean' | 'variance' | 'pmf' | 'cdf' | 'tail' | 'conditional';
export interface ReactionTestOptions {
  readonly trials?: number;
  readonly tolerances?: Partial<Record<ReactionMetric, number>>; // absolute, per metric
}

const count = 8, rate = 1, seed = 0x27100;
const times = [0.9, 0.5, 0.1].map(p => -Math.log(p) / rate);
const config = (trial: number) => ({ count, rate, seed, trial });
const bins = () => Array<number>(count + 1).fill(0);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

function invariant(ok: boolean, why: string): void {
  if (!ok) throw new Error('discreteReaction: ' + why);
}
function rejects(f: () => unknown, why: string): void {
  try { f(); } catch { return; }
  throw new Error('Expected rejection: ' + why);
}

// Independent small-N oracle; not the mode recurrence in the module.
function bin(n: number, p: number): number[] {
  let choose = 1;
  return bins().map((_, k) => {
    if (k > n) return 0;
    if (k) choose = choose * (n - k + 1) / k;
    return choose * p ** k * (1 - p) ** (n - k);
  });
}
function increment(h: number[], k: number): void {
  invariant(Number.isInteger(k) && k >= 0 && k < h.length, 'count outside support');
  h[k] = h[k]! + 1;
}

function structuralChecks() {
  // Random123 philox4x32-10 zero vector, first two words: 6627e8d5 e169c58d.
  const word = (0x6627e8d5 >>> 6) * 2 ** 26 + (0xe169c58d >>> 6);
  invariant(uniform01(0, 0, 'reaction', 0) === (word + 0.5) / 2 ** 52, 'RNG/encoding changed');
  const cfg = config(0);
  for (const c of [{ ...cfg, count: 0 }, { ...cfg, rate: 0 }]) {
    const s = advanceReaction(createReaction(c), 100);
    invariant(s.events.length === 0 && snapshotReaction(s).A === c.count, 'empty/inert path');
    invariant(gillespieReference(c, times).every(a => a === c.count), 'empty/inert SSA');
  }
  rejects(() => createReaction({ ...cfg, rate: -1 }), 'negative rate');
  rejects(() => createReaction({ ...cfg, count: 1.5 }), 'non-integer count');
  const one = createReaction({ ...cfg, count: 1, rate: 2 });
  const t = -Math.log(uniform01(seed, 0, 'reaction', 0)) / 2;
  const left = advanceReaction(one, t / 2);
  const at = advanceReaction(left, t);
  invariant(snapshotReaction(left).A === 1 && snapshotReaction(at).B === 1 &&
    at.events[0]?.time === t && advanceReaction(at, t).events.length === 1, 'interval (previous,t]');
  rejects(() => advanceReaction(at, t / 2), 'time reversal');
  const e = at.events[0]!;
  const next = { ...e, time: 2 * t, generationBefore: 1, generationAfter: 2, generation: 2 };
  invariant(recountEvents(2, [e, { ...next, id: 1 }]).B === 2, 'two distinct IDs');
  rejects(() => recountEvents(2, [e, next]), 'repeat reaction');
  rejects(() => restoreReaction({ ...at, events: [] }), 'lost event during checkpoint replay');

  const initial = createReaction(cfg);
  const via = advanceReaction(initial, times[0]!);
  const restored = restoreReaction(JSON.parse(JSON.stringify(via)));
  // Enumerate by reversed ID; no dependence on traversal order or incidental draws.
  const perID = new Map<number, number>();
  for (let id = count - 1; id >= 0; --id) {
    uniform01(seed, 0, 'display', id);
    uniform01(seed, 0, 'validation', id, 30);
    perID.set(id, -Math.log(uniform01(seed, 0, 'reaction', id)) / rate);
  }
  const end = Math.max(...perID.values());
  const finish = advanceReaction(restored, end);
  const replay = advanceReaction(createReaction(cfg), end);
  invariant(initial.events.length === 0 && finish.events.length === count &&
    JSON.stringify(finish.events) === JSON.stringify(replay.events) &&
    finish.events.every(ev => ev.time === perID.get(ev.id)), 'restart / schedule / ID order');
  invariant(recountEvents(finish.count, finish.events, via.time).A === snapshotReaction(via).A,
    'prefix of completed event ledger');
  const addresses = (['reaction', 'validation', 'display'] as const).map(domain =>
    Array.from({ length: count }, (_, i) => uniform01(seed, 0, domain, i)));
  invariant(addresses.flat().every(x => x > 0 && x < 1) &&
    new Set(addresses.map(xs => xs.join(','))).size === 3, 'domain streams alias on fixture');
  // A fixed logical canary makes the nesting detector testable even with one trial.
  const canary = arm();
  observe(canary, [2, 1, 0], [new Set([0, 1]), new Set([2]), new Set<number>()]);
  invariant(canary.lags[0]!.hiddenResurrections === 1 && canary.lags[0]!.countIncreases === 0,
    'an ID resurrected despite a decreasing count');
  return { replay: 'checked', exactClock: t, finalEventCount: finish.events.length };
}

function readIDs(state: ReturnType<typeof createReaction>): Set<number> {
  const view = snapshotReaction(state);
  const byID = new Map(state.events.map(e => [e.id, e]));
  const fromLog = recountEvents(count, state.events, state.time);
  invariant(view.time === state.time && view.generation === state.generation &&
    view.trial === state.trial && state.pending.length === view.A &&
    state.pending.every(ev => ev.time > state.time), 'snapshot metadata / pending clocks');
  invariant(view.A + view.B === count && view.A === fromLog.A && view.B === fromLog.B &&
    byID.size === view.B && byID.size === state.events.length && state.generation === view.B,
    'ledger / conservation trial=' + state.trial + ' t=' + state.time);
  const alive = new Set<number>(), seen = new Set<number>();
  for (const item of view.individuals) {
    const { id, species, weight, reactionTime, generation } = item;
    invariant(Number.isInteger(id) && id >= 0 && id < count && !seen.has(id) && weight === 1,
      'ID missing, repeated, out of range or reweighted');
    seen.add(id);
    const ev = byID.get(id);
    if (species === 'A') {
      invariant(!ev && reactionTime === null && generation === 0, 'spurious A history');
      alive.add(id);
    } else {
      invariant(species === 'B' && !!ev && ev.time === reactionTime && ev.generation === generation &&
        ev.time <= state.time, 'B event mismatch');
    }
  }
  invariant(seen.size === count && alive.size === view.A, 'population mismatch');
  return alive;
}

function arm() {
  return {
    hist: times.map(bins),
    lags: times.slice(1).map(() => ({
      table: bins().map(bins), countIncreases: 0, nestingViolations: 0, hiddenResurrections: 0,
    })),
  };
}
function observe(x: ReturnType<typeof arm>, path: number[], ids?: Set<number>[]) {
  invariant(path.length === times.length, 'missing observation');
  path.forEach((b, j) => {
    increment(x.hist[j]!, b);
    if (!j) return;
    const a = path[j - 1]!, lag = x.lags[j - 1]!;
    increment(lag.table[a]!, b);
    if (b > a) lag.countIncreases++;
    if (ids && [...ids[j]!].some(id => !ids[j - 1]!.has(id))) {
      lag.nestingViolations++;
      if (b <= a) lag.hiddenResurrections++; // invisible to count monotonicity
    }
  });
}

export function runDiscreteReactionTests(options: ReactionTestOptions = {}) {
  const { trials = 4096, tolerances = {} } = options;
  if (!Number.isSafeInteger(trials) || trials < 1 || trials > 2 ** 32) throw new RangeError('trials');
  for (const [k, x] of Object.entries(tolerances)) {
    if (!['mean', 'variance', 'pmf', 'cdf', 'tail', 'conditional'].includes(k) ||
        !Number.isFinite(x) || x < 0) throw new RangeError('tolerances.' + k);
  }
  function compare(kind: ReactionMetric, observed: number, expected: number) {
    const delta = observed - expected, tolerance = tolerances[kind];
    const status = tolerance === undefined ? 'unrated' : Math.abs(delta) <= tolerance ? 'within' : 'outside';
    return { observed, expected, delta, status };
  }
  const checks = structuralChecks();
  const clock = arm(), ssa = arm(), shared = arm(), redraw = arm(), rounded = arm();
  for (let trial = 0; trial < trials; trial++) {
    let state = createReaction(config(trial));
    const real = times.map(t => {
      state = advanceReaction(state, t);
      return readIDs(state);
    });
    observe(clock, real.map(ids => ids.size), real);
    observe(ssa, gillespieReference(config(trial), times));
    const common = -Math.log(uniform01(seed, trial, 'validation', 0, 10)) / rate;
    observe(shared, times.map(t => common > t ? count : 0));
    // Fresh binomial count and matching uniform subset of IDs at each observation,
    // constructed by independent Bernoulli draws, not a continuation of the path.
    const fake = times.map((t, j) => {
      const ids = new Set<number>();
      for (let id = 0; id < count; id++)
        if (uniform01(seed, trial, 'validation', id, 20 + j) < Math.exp(-rate * t)) ids.add(id);
      return ids;
    });
    observe(redraw, fake.map(ids => ids.size), fake);
    observe(rounded, times.map(t => Math.round(count * Math.exp(-rate * t))));
  }
  invariant(clock.lags.every(lag => !lag.nestingViolations && !lag.countIncreases) &&
    ssa.lags.every(lag => !lag.countIncreases), 'population resurrection');

  function distribution(h: number[], expected: number[], conditional: boolean) {
    const m = sum(h);
    if (!m) return { trials: 0, expected, reason: 'no trials with this starting count' };
    let F = 0, cumulative = 0, maxPMF = 0, maxCDF = 0;
    const cells = h.map((hits, k) => {
      const r = expected[k]!;
      cumulative += hits;
      F += r;
      maxPMF = Math.max(maxPMF, Math.abs(hits / m - r));
      maxCDF = Math.max(maxCDF, Math.abs(cumulative / m - F));
      return { k, hits, pmf: hits / m, cdf: cumulative / m, expectedPMF: r, expectedCDF: F,
        expectedHits: m * r, hitSD: Math.sqrt(m * r * (1 - r)),
        probNoHits: Math.exp(m * Math.log1p(-r)) };
    });
    return { trials: m, cells, maxPMF: compare(conditional ? 'conditional' : 'pmf', maxPMF, 0),
      maxCDF: compare(conditional ? 'conditional' : 'cdf', maxCDF, 0) };
  }
  function summary(h: number[], p: number, law: number[], targetVar = count * p * (1 - p)) {
    invariant(sum(h) === trials, 'lost trials');
    const mean = sum(h.map((hits, k) => hits * k)) / trials;
    const variance = trials < 2 ? { reason: 'sample variance requires ≥2 trials' } :
      compare('variance', sum(h.map((hits, k) => hits * (k - mean) ** 2)) / (trials - 1), targetVar);
    return { mean: compare('mean', mean, count * p), variance,
      zero: compare('tail', h[0]! / trials, law[0]!),
      all: compare('tail', h[count]! / trials, law[count]!),
      ...distribution(h, law, false) };
  }
  const marginals = times.map((time, j) => {
    const p = Math.exp(-rate * time), iid = bin(count, p);
    const twoMass = bins(); twoMass[0] = 1 - p; twoMass[count] = p;
    const reference = referenceBinomial(count, p);
    const err = Math.max(...iid.map((r, k) => Math.abs(reference[k]! - r)));
    return {
      time, p, oraclePMFError: compare('pmf', err, 0),
      clock: summary(clock.hist[j]!, p, iid), ssa: summary(ssa.hist[j]!, p, iid),
      redraw: summary(redraw.hist[j]!, p, iid), roundedVsIID: summary(rounded.hist[j]!, p, iid),
      sharedVsIID: summary(shared.hist[j]!, p, iid),
      sharedVsOwnLaw: summary(shared.hist[j]!, p, twoMass, count ** 2 * p * (1 - p)),
    };
  });
  const conditional = clock.lags.map((lag, i) => {
    const s = times[i]!, t = times[i + 1]!, q = Math.exp(-rate * (t - s));
    const prior = bin(count, Math.exp(-rate * s));
    const fake = redraw.lags[i]!;
    const rows = lag.table.map((h, a) => {
      // Keep the entire 0..N support; never truncate and renormalize fictitious b>a.
      const law = bin(a, q);
      return { a, expectedTrials: trials * prior[a]!, clock: distribution(h, law, true),
        ssa: distribution(ssa.lags[i]!.table[a]!, law, true),
        redrawVsHistory: distribution(fake.table[a]!, law, true) };
    });
    return { s, t, q, rows, trials, trueNestingViolations: lag.nestingViolations,
      redrawNestingViolationObserved: fake.nestingViolations > 0,
      redrawCountIncreases: fake.countIncreases, redrawNestingViolations: fake.nestingViolations,
      redrawResurrectionsDespiteNonincrease: fake.hiddenResurrections,
      expectedRedrawViolationProbability: 1 - (1 - (1 - Math.exp(-rate*s))*Math.exp(-rate*t)) ** count };
  });
  return { fixture: { count, rate, seed, times: [...times], trials,
      version: REACTION_VERSION, rngVersion: RNG_VERSION },
    tolerances: { ...tolerances }, checks, marginals, conditional };
}
