// Random123 Philox4x32-10 (Salmon et al., SC11). No mutable stream or draw cursor.
// C = [counter, trial, lane, domain], K = [seed, 0]. Never mask invalid inputs:
// each stream address is unique, although projected reals can of course coincide.
export const RNG_VERSION = 'philox4x32-10/counter-trial-lane-domain/u52-midpoint/v1' as const;
export type RandomDomain = 'reaction' | 'display' | 'validation';

function requireRngWord(n: number, name: string): void {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError(name + ' must be uint32');
}

// Exact upper half of an unsigned 32x32 product via 16-bit limbs.
function philoxHi(a: number, b: number): number {
  const ah = a >>> 16, al = a & 65535, bh = b >>> 16, bl = b & 65535;
  const carry = Math.floor((ah * bl + al * bh + Math.floor(al * bl / 65536)) / 65536);
  return ah * bh + carry;
}

export function uniform01(seed: number, trial: number, domain: RandomDomain, counter: number, lane = 0): number {
  requireRngWord(seed, 'seed');
  requireRngWord(trial, 'trial');
  requireRngWord(counter, 'counter');
  requireRngWord(lane, 'lane');
  const tag = domain === 'reaction' ? 0 : domain === 'display' ? 1 : domain === 'validation' ? 2 : -1;
  if (tag < 0) throw new RangeError('unknown random domain');
  let x0 = counter, x1 = trial, x2 = lane, x3 = tag, k0 = seed, k1 = 0;
  const m0 = 0xd2511f53, m1 = 0xcd9e8d57;
  for (let r = 0; r < 10; r++) {
    const next0 = (philoxHi(m1, x2) ^ x1 ^ k0) >>> 0;
    const next2 = (philoxHi(m0, x0) ^ x3 ^ k1) >>> 0;
    x1 = Math.imul(m1, x2) >>> 0;
    x3 = Math.imul(m0, x0) >>> 0;
    x0 = next0;
    x2 = next2;
    k0 = (k0 + 0x9e3779b9) >>> 0;
    k1 = (k1 + 0xbb67ae85) >>> 0;
  }
  // Two high 26-bit words: the midpoints are exact in binary64, even at 1 - 2^-53.
  return ((x0 >>> 6) * 67108864 + (x1 >>> 6) + 0.5) / 4503599627370496;
}

// Closed, well mixed, irreversible A -> B. The only random draw for an ID
// is the lane-0 reaction clock at creation. No frame clock or display state.
export const REACTION_VERSION = 'individual-A-to-B/exp-clock/right-closed/id-ties/v1' as const;
export interface ReactionConfig {
  readonly count: number;
  readonly rate: number;
  readonly seed: number;
  readonly trial?: number;
}
export interface ReactionEvent {
  readonly id: number;
  readonly time: number;
  readonly from: 'A';
  readonly to: 'B';
  /** Generations refer to the global transition sequence, not render frames. */
  readonly generationBefore: number;
  readonly generationAfter: number;
  readonly generation: number;
}
export interface ReactionIndividual {
  readonly id: number;
  readonly weight: 1;
  readonly species: 'A' | 'B';
  readonly reactionTime: number | null;
  /** Last global transition affecting this ID; zero if still A. */
  readonly generation: number;
}
export interface ReactionSnapshot {
  readonly time: number;
  readonly trial: number;
  readonly generation: number;
  readonly A: number;
  readonly B: number;
  readonly individuals: readonly ReactionIndividual[];
}

function checkedReactionConfig(input: ReactionConfig): Required<ReactionConfig> {
  const { count, rate, seed, trial = 0 } = input;
  requireRngWord(count, 'count');
  requireRngWord(seed, 'seed');
  requireRngWord(trial, 'trial');
  if (!Number.isFinite(rate) || rate < 0) throw new RangeError('rate must be finite and nonnegative');
  return { count, rate, seed, trial };
}
function requireReactionTime(t: number): void {
  if (!Number.isFinite(t) || t < 0) throw new RangeError('expected a finite nonnegative physical time');
}

// JSON-compatible data; use restoreReaction rather than casting parsed data.
// A pending event carries its anticipated generation; it is NOT an applied event.
class ReactionFrame implements Required<ReactionConfig> {
  readonly version = REACTION_VERSION;
  readonly rngVersion = RNG_VERSION;
  readonly count: number;
  readonly rate: number;
  readonly seed: number;
  readonly trial: number;
  readonly time: number;
  readonly generation: number;
  readonly events: readonly ReactionEvent[];
  readonly pending: readonly ReactionEvent[];
  constructor(config: Required<ReactionConfig>, time: number,
              events: readonly ReactionEvent[], pending: readonly ReactionEvent[]) {
    this.count = config.count;
    this.rate = config.rate;
    this.seed = config.seed;
    this.trial = config.trial;
    this.time = time;
    this.generation = events.length;
    this.events = Object.freeze(events);
    this.pending = Object.freeze(pending);
    Object.freeze(this);
  }
}
export type ReactionState = ReactionFrame;

export function createReaction(input: ReactionConfig): ReactionState {
  const cfg = checkedReactionConfig(input);
  const clocks: { id: number; time: number }[] = [];
  if (cfg.rate > 0) {
    for (let id = 0; id < cfg.count; ++id) {
      const u = uniform01(cfg.seed, cfg.trial, 'reaction', id, 0);
      const time = -Math.log(u) / cfg.rate;
      if (!(time > 0) || !Number.isFinite(time)) {
        throw new RangeError('reaction lifetime outside finite positive range; rescale physical time');
      }
      clocks.push({ id, time });
    }
  }
  clocks.sort((a, b) => a.time - b.time || a.id - b.id);
  const pending = clocks.map(({ id, time }, i): ReactionEvent => Object.freeze({
    id, time, from: 'A', to: 'B', generationBefore: i, generationAfter: i + 1, generation: i + 1,
  }));
  return new ReactionFrame(cfg, 0, [], pending);
}

/** Absolute physical time, (state.time, time]. Inputs are never mutated. */
export function advanceReaction(state: ReactionState, time: number): ReactionState {
  if (!(state instanceof ReactionFrame)) throw new TypeError('use restoreReaction for external data');
  requireReactionTime(time);
  if (time < state.time) throw new RangeError('cannot reverse a reaction history');
  if (time === state.time) return state;
  const { events, pending } = state;
  let n = 0;
  while (n < pending.length && pending[n]!.time <= time) ++n;
  return new ReactionFrame(state, time,
    n ? events.concat(pending.slice(0, n)) : events, n ? pending.slice(n) : pending);
}

export function snapshotReaction(state: ReactionState): ReactionSnapshot {
  if (!(state instanceof ReactionFrame)) throw new TypeError('use restoreReaction for external data');
  const individuals: ReactionIndividual[] = [];
  for (let id = 0; id < state.count; ++id) {
    individuals.push(Object.freeze({ id, weight: 1, species: 'A', reactionTime: null, generation: 0 }));
  }
  for (const event of state.events) {
    individuals[event.id] = Object.freeze({
      id: event.id, weight: 1, species: 'B', reactionTime: event.time, generation: event.generation,
    });
  }
  let A = 0;
  for (const individual of individuals) if (individual.species === 'A') ++A;
  return Object.freeze({ time: state.time, trial: state.trial, generation: state.generation,
    A, B: individuals.length - A, individuals: Object.freeze(individuals) });
}

/** Audit the entire supplied ledger, including entries beyond the requested cut.
 * Only the caller's applied ledger is known here; its absence of omissions
 * is checked by restoreReaction, which also has the seed and pending clocks. */
export function recountEvents(count: number, events: readonly ReactionEvent[], throughTime?: number):
    Readonly<{ A: number; B: number }> {
  requireRngWord(count, 'count');
  if (throughTime !== undefined) requireReactionTime(throughTime);
  if (!Array.isArray(events) || events.length > count) throw new RangeError('invalid ledger length');
  let B = 0;
  const seen = new Set<number>();
  let lastTime = 0, lastId = -1;
  for (let i = 0; i < events.length; ++i) {
    const e: ReactionEvent = events[i]!;
    if (!e || !Number.isInteger(e.id) || e.id < 0 || e.id >= count || seen.has(e.id) ||
        !Number.isFinite(e.time) || e.time <= 0 || e.time < lastTime ||
        (e.time === lastTime && e.id <= lastId) || e.from !== 'A' || e.to !== 'B' ||
        e.generationBefore !== i || e.generationAfter !== i + 1 || e.generation !== i + 1) {
      throw new RangeError('invalid or repeated reaction event at index ' + i);
    }
    seen.add(e.id);
    lastTime = e.time;
    lastId = e.id;
    if (throughTime === undefined || e.time <= throughTime) ++B;
  }
  return Object.freeze({ A: count - B, B });
}

function equalReactionList(actual: readonly unknown[], expected: readonly ReactionEvent[]): boolean {
  if (actual.length !== expected.length) return false;
  return expected.every((e, i) => {
    const a = actual[i] as Partial<ReactionEvent> | null;
    return !!a && a.id === e.id && a.time === e.time && a.from === e.from && a.to === e.to &&
      a.generationBefore === e.generationBefore && a.generationAfter === e.generationAfter &&
      a.generation === e.generation;
  });
}

/** Rebuild and check every ID and time. A Math.log discrepancy on a different
 * runtime is a replay mismatch, not permission to change event boundaries. */
export function restoreReaction(checkpoint: unknown): ReactionState {
  if (!checkpoint || typeof checkpoint !== 'object') throw new TypeError('invalid checkpoint');
  const c = checkpoint as Partial<ReactionState>;
  if (c.version !== REACTION_VERSION || c.rngVersion !== RNG_VERSION ||
      typeof c.count !== 'number' || typeof c.rate !== 'number' ||
      typeof c.seed !== 'number' || typeof c.trial !== 'number' || typeof c.time !== 'number' ||
      !Array.isArray(c.events) || !Array.isArray(c.pending) ||
      c.generation !== c.events.length ||
      c.events.length + c.pending.length !== (c.rate === 0 ? 0 : c.count)) {
    throw new TypeError('invalid or incompatible reaction checkpoint');
  }
  requireReactionTime(c.time);
  const replay = advanceReaction(createReaction({
    count: c.count, rate: c.rate, seed: c.seed, trial: c.trial,
  }), c.time);
  if (!equalReactionList(c.events, replay.events) || !equalReactionList(c.pending, replay.pending)) {
    throw new RangeError('reaction checkpoint and clock replay disagree');
  }
  return replay;
}

// Validation only. Gillespie direct method on the count process A.
// Every one of the a equiprobable identities gives the same jump a -> a-1,
// so marginalize that choice exactly. Validation lane 0 is the waiting time;
// lane 1 is reserved for a future identity-resolved SSA (not the main clocks).
export function gillespieReference(config: ReactionConfig, times: readonly number[]): number[] {
  const { count, rate, seed, trial } = checkedReactionConfig(config);
  let previous = 0;
  for (const t of times) {
    if (!Number.isFinite(t) || t < previous) {
      throw new RangeError('SSA times must be finite, nonnegative and nondecreasing');
    }
    previous = t;
  }
  const result: number[] = [];
  let a = count;
  let last = 0;
  while (a > 0 && rate > 0 && result.length < times.length) {
    const u = uniform01(seed, trial, 'validation', count - a, 0);
    // Divide in stages so that a * rate itself need not fit in binary64.
    const next = last + (-Math.log(u) / a) / rate;
    if (!(next > last)) throw new RangeError('SSA clock below time resolution');
    // Do not restart a waiting time at an observation. A jump at t counts at t.
    // A +Infinity wait is beyond every admissible observation and is not emitted.
    while (result.length < times.length && times[result.length]! < next) result.push(a);
    if (result.length === times.length) break;
    last = next;
    a--;
  }
  while (result.length < times.length) result.push(a);
  return result;
}

// Independent analytic reference, indexed by survivors 0..n. Normalize from a
// mode instead of starting at (1-p)^n (which may underflow in the central case).
// O(n) memory; extremely small tail masses can still underflow in binary64.
export function referenceBinomial(n: number, p: number): number[] {
  if (!Number.isInteger(n) || n < 0 || n >= 0xffffffff) {
    throw new RangeError('n must admit an array of n+1 probabilities');
  }
  if (!Number.isFinite(p) || p < 0 || p > 1) throw new RangeError('p must be in [0,1]');
  const mass = Array.from({ length: n + 1 }, () => 0);
  const mode = Math.min(n, Math.floor((n + 1) * p));
  mass[mode] = 1;
  if (p === 0 || p === 1 || n === 0) return mass;
  const q = 1 - p;
  for (let k = mode; k > 0; k--) {
    mass[k - 1] = mass[k]! * ((k * q) / ((n - k + 1) * p));
  }
  for (let k = mode; k < n; k++) {
    mass[k + 1] = mass[k]! * (((n - k) * p) / ((k + 1) * q));
  }
  let total = 0, carry = 0;
  for (const value of mass) {
    const add = value - carry;
    const sum = total + add;
    carry = (sum - total) - add;
    total = sum;
  }
  for (let k = 0; k <= n; k++) mass[k] = mass[k]! / total;
  return mass;
}
