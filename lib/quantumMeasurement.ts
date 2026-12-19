// quantumMeasurement.ts · 追262 · isolated proposal, not a product integration.
// Complex fields on a periodic #299 grid, ħ=m=1. A displayed position is
// a same-time sample, not a path of a particle. No renderer or persistence.
export interface MeasurementGrid { size: number; length: number; origin?: number }
export interface Wave { re: Float64Array; im: Float64Array }
export interface Branch<R extends string | number = string | number> {
  outcome: R;
  p: number;
  /** Conditional normalized field; a zero-weight outcome has no state. */
  wave: Wave | null;
}
export type ProjectivePair = readonly [Branch<1>, Branch<-1>];

export function validateGrid(g: MeasurementGrid): number {
  const { size, length, origin = 0 } = g;
  if (!Number.isSafeInteger(size) || size < 2 || size > 0x40000000 || (size & (size - 1)) !== 0)
    throw new RangeError("grid size must be a power of two in [2, 2^30]");
  const dx = length / size, end = origin + length;
  if (!Number.isFinite(length) || !Number.isFinite(origin) || !Number.isFinite(end) ||
      !(dx > 0 && origin + dx > origin && end - dx < end))
    throw new RangeError("invalid grid extent or unrepresentable spacing");
  return dx;
}
export function validateWave(g: MeasurementGrid, w: Wave): void {
  validateGrid(g);
  if (!(w.re instanceof Float64Array && w.im instanceof Float64Array &&
        w.re.length === g.size && w.im.length === g.size))
    throw new RangeError("expected two real arrays matching the measurement grid");
  for (let j=0; j<g.size; j++)
    if (!Number.isFinite(w.re[j]) || !Number.isFinite(w.im[j]))
      throw new RangeError("non-finite wave component");
}

/** Discrete inner product dx Σ conj(a[j]) b[j], with compensated sums. */
export function inner(g: MeasurementGrid, a: Wave, b: Wave): {re:number; im:number} {
  validateWave(g,a);
  if (a !== b) validateWave(g,b);
  let re=0, im=0, cr=0, ci=0;
  for (let j=0; j<g.size; j++) {
    const ar=a.re[j]!, ai=a.im[j]!, br=b.re[j]!, bi=b.im[j]!;
    const r=ar*br+ai*bi, i=ar*bi-ai*br, nr=re+r, ni=im+i;
    cr += Math.abs(re) >= Math.abs(r) ? (re-nr)+r : (r-nr)+re;
    ci += Math.abs(im) >= Math.abs(i) ? (im-ni)+i : (i-ni)+im;
    re=nr; im=ni;
  }
  const dx=g.length/g.size;
  re=(re+cr)*dx; im=(im+ci)*dx;
  if (!Number.isFinite(re) || !Number.isFinite(im)) throw new RangeError("inner product overflow");
  return {re,im};
}
export function norm2(g: MeasurementGrid, w: Wave): number { return inner(g,w,w).re; }

function measurementZeroWave(n: number): Wave {
  return {re:new Float64Array(n), im:new Float64Array(n)};
}
function measurementUnit(w: Wave, mass: number): Wave {
  if (!(mass > 0 && Number.isFinite(mass))) throw new RangeError("cannot normalize a zero or invalid field");
  const size=w.re.length, scale=Math.sqrt(mass), out=measurementZeroWave(size);
  for (let j=0; j<size; j++) {
    out.re[j]=w.re[j]!/scale;
    out.im[j]=w.im[j]!/scale;
  }
  return out;
}
export function normalizeWave(g: MeasurementGrid, w: Wave): Wave {
  return measurementUnit(w,norm2(g,w));
}
export function planeWave(g: MeasurementGrid, mode: number): Wave {
  validateGrid(g);
  if (!Number.isSafeInteger(mode) || Math.abs(mode) >= g.size/2)
    throw new RangeError("periodic mode outside the open Nyquist band");
  const w=measurementZeroWave(g.size), amp=1/Math.sqrt(g.length);
  const offset=((g.origin ?? 0) % g.length)/g.length;
  for (let j=0; j<g.size; j++) {
    const angle=2*Math.PI*mode*(offset+j/g.size);
    w.re[j]=amp*Math.cos(angle); w.im[j]=amp*Math.sin(angle);
  }
  return w;
}

// Compute both projected masses independently, never Q by 1−p. The sum
// equals the input norm in exact arithmetic. No small-probability cutoff.
// A theoretically forbidden branch can have floating-point dust if e.g.
// the supplied target is only numerically orthogonal. Inspect raw p.
function measurementPair(g: MeasurementGrid, yes: Wave, no: Wave): ProjectivePair {
  const a=norm2(g,yes), b=norm2(g,no), total=a+b;
  if (!(total > 0 && Number.isFinite(total))) throw new RangeError("zero or invalid input mass");
  function branch<R extends 1 | -1>(r: R, raw: Wave, mass: number): Branch<R> {
    if (mass === 0) {
      if (raw.re.some(v=>v!==0) || raw.im.some(v=>v!==0))
        throw new RangeError("projected mass underflow");
      return {outcome:r,p:0,wave:null};
    }
    const p=mass/total;
    if (!(p>0)) throw new RangeError("projection probability underflow");
    return {outcome:r,p,wave:measurementUnit(raw,mass)};
  }
  return [branch(1,yes,a),branch(-1,no,b)];
}

function measurementMask(g: MeasurementGrid, w: Wave, accepts: (j:number)=>boolean): ProjectivePair {
  validateWave(g,w);
  const yes=measurementZeroWave(g.size), no=measurementZeroWave(g.size);
  for (let j=0; j<g.size; j++) {
    const side=accepts(j)?yes:no;
    side.re[j]=w.re[j]!; side.im[j]=w.im[j]!;
  }
  return measurementPair(g,yes,no);
}

/** A single non-wrapping physical interval [start,end). Coherence inside
 * each side is retained. A sharp cut may introduce high spatial frequencies. */
export function projectRegion(
  g: MeasurementGrid, w: Wave, {start,end}: {start:number; end:number},
): ProjectivePair {
  const dx=validateGrid(g), x0=g.origin ?? 0;
  if (!(Number.isFinite(start) && Number.isFinite(end) &&
        x0<=start && start<end && end<=x0+g.length))
    throw new RangeError("invalid half-open region");
  return measurementMask(g,w,j=>{ const x=x0+j*dx; return start<=x && x<end; });
}

/** A binary single-site test is not a measurement distinguishing every site. */
export function projectPoint(g: MeasurementGrid, w: Wave, index: number): ProjectivePair {
  if (!Number.isSafeInteger(index) || index<0 || index>=g.size)
    throw new RangeError("invalid point index");
  return measurementMask(g,w,j=>j===index);
}

/** P=|target><target|/⟨target,target⟩, Q=I−P. Complex relative phase matters. */
export function projectMode(g: MeasurementGrid, w: Wave, target: Wave): ProjectivePair {
  const tt=norm2(g,target);
  if (!(tt>0)) throw new RangeError("mode target has zero norm");
  const ov=inner(g,target,w), c=ov.re/tt, s=ov.im/tt;
  if (!Number.isFinite(c) || !Number.isFinite(s)) throw new RangeError("projection coefficient overflow");
  const yes=measurementZeroWave(g.size), no=measurementZeroWave(g.size);
  for (let j=0; j<g.size; j++) {
    const r=target.re[j]!, i=target.im[j]!;
    const pr=r*c-i*s, pi=r*s+i*c;
    yes.re[j]=pr; yes.im[j]=pi;
    no.re[j]=w.re[j]!-pr; no.im[j]=w.im[j]!-pi;
  }
  return measurementPair(g,yes,no);
}

/** Born bin masses, not densities. Does not measure or modify the input. */
export function positionProbabilities(g: MeasurementGrid, w: Wave): Float64Array {
  const mass=norm2(g,w), dx=g.length/g.size;
  if (!(mass>0)) throw new RangeError("empty Born distribution");
  const probabilities=new Float64Array(g.size);
  for (let j=0; j<g.size; j++) {
    const r=w.re[j]!, i=w.im[j]!;
    const p=((r*r+i*i)*dx)/mass;
    if (!(p>=0 && Number.isFinite(p)) || (p===0 && (r!==0 || i!==0)))
      throw new RangeError("position probability outside numerical range");
    probabilities[j]=p;
  }
  return probabilities;
}

/** Full site measurement: generate outcomes lazily. The normalized eigenstate
 * retains the incident phase at the selected site. Materializing all states
 * costs O(G²); use positionProbabilities alone for a read-only histogram. */
export function positionBranches(g: MeasurementGrid, w: Wave): IterableIterator<Branch<number>> {
  const p=positionProbabilities(g,w), dx=g.length/g.size, n=g.size;
  const re=w.re.slice(), im=w.im.slice();
  function* generate(): IterableIterator<Branch<number>> {
    for (let j=0; j<n; j++) {
      const weight=p[j]!;
      if (weight===0) { yield {outcome:j,p:0,wave:null}; continue; }
      const out=measurementZeroWave(n), mag=Math.hypot(re[j]!,im[j]!);
      out.re[j]=(re[j]!/mag)/Math.sqrt(dx);
      out.im[j]=(im[j]!/mag)/Math.sqrt(dx);
      yield {outcome:j,p:weight,wave:out};
    }
  }
  return generate();
}

function measurementBranchWave(branch: Branch): Wave | null {
  if (!(Number.isFinite(branch.p) && branch.p>=0 && branch.p<=1) ||
      (branch.p===0)!==(branch.wave===null))
    throw new RangeError("inconsistent branch mass and state");
  return branch.wave;
}

/** Nonselective measurement is a mixture, never an amplitude sum. A retained
 * subset keeps its original weights. Missing mass is not redistributed. */
export function ensembleDensity(g: MeasurementGrid, branches: Iterable<Branch>): Float64Array {
  validateGrid(g);
  const rho=new Float64Array(g.size);
  for (const branch of branches) {
    const w=measurementBranchWave(branch);
    if (w===null) continue;
    const mass=norm2(g,w);
    if (!(mass>0)) throw new RangeError("empty conditional state");
    for (let j=0; j<g.size; j++) {
      const r=w.re[j]!, i=w.im[j]!;
      rho[j]=rho[j]!+branch.p*((r*r+i*i)/mass);
      if (!Number.isFinite(rho[j])) throw new RangeError("mixture density overflow");
    }
  }
  return rho;
}
export function ensembleModeProbability(
  g: MeasurementGrid, branches: Iterable<Branch>, target: Wave,
): number {
  if (!(norm2(g,target)>0)) throw new RangeError("empty projector");
  let p=0, carry=0;
  for (const branch of branches) {
    const w=measurementBranchWave(branch);
    if (w===null) continue;
    const term=branch.p*projectMode(g,w,target)[0].p;
    const y=term-carry, next=p+y;
    carry=(next-p)-y; p=next;
  }
  if (!Number.isFinite(p)) throw new RangeError("mixture probability overflow");
  return p;
}

export type POVMInstrument = 'M' | 'K';

/**
 * A=P-Q, P=|u><u|, Q=I-P. On each orthogonal component E_r has
 * eigenvalue (1 ± r η)/2. M_r uses the positive square roots; K_r=A M_r
 * additionally reverses the Q component. Identical probabilities do not
 * imply the same conditional field. Only M is nondisturbing at η=0.
 * projectMode preserves each projected component's complex phase.
 */
export function twoOutcomePOVM(
  g: MeasurementGrid, w: Wave, eigenPlus: Wave, eta: number,
  instrument: POVMInstrument = 'M',
): readonly [Branch<1>, Branch<-1>] {
  if (!Number.isFinite(eta) || eta < 0 || eta > 1)
    throw new RangeError("POVM strength must be in [0,1]");
  if (instrument !== 'M' && instrument !== 'K') throw new RangeError("unknown POVM instrument");
  const [P, Q] = projectMode(g, w, eigenPlus);
  function branch<R extends 1 | -1>(outcome: R): Branch<R> {
    const a = 0.5 * (1 + outcome * eta) * P.p;
    const b = 0.5 * (1 - outcome * eta) * Q.p;
    const p = a + b;
    if (p === 0) return {outcome, p, wave:null};
    // Use conditional weights before forming the field to avoid a second
    // division by a very small probability amplitude in a rare branch.
    const c = Math.sqrt(a / p), s = (instrument === 'M' ? 1 : -1) * Math.sqrt(b / p);
    const re = new Float64Array(g.size), im = new Float64Array(g.size);
    for (let j = 0; j < g.size; ++j) {
      re[j] = c * (P.wave?.re[j] ?? 0) + s * (Q.wave?.re[j] ?? 0);
      im[j] = c * (P.wave?.im[j] ?? 0) + s * (Q.wave?.im[j] ?? 0);
    }
    return {outcome, p, wave:normalizeWave(g, {re,im})};
  }
  return [branch(1), branch(-1)];
}

function weakBranches(
  g: MeasurementGrid, initial: Wave, eigenPlus: Wave, post: Wave,
  eta: number, instrument: POVMInstrument,
) {
  const [plus, minus] = twoOutcomePOVM(g, initial, eigenPlus, eta, instrument);
  // Postselect the *updated* conditional state, not the original preparation.
  const accept = (b: Branch) => b.wave === null ? 0 : projectMode(g, b.wave, post)[0].p;
  const successPlus = accept(plus), successMinus = accept(minus);
  return {plus, minus, successPlus, successMinus};
}

/** Exact branch enumeration (up to floating-point resolution).
 * For the signed joint difference, divide out η algebraically before
 * calculating the small-strength limit. Interference terms of the two
 * joint probabilities are identical, so they cancel in that difference.
 * No calibrated ratio is reported at η=0 or for empty postselection.
 */
export function weakPostselection(
  g: MeasurementGrid, initial: Wave, eigenPlus: Wave, post: Wave,
  eta: number, instrument: POVMInstrument = 'M',
) {
  const {plus,minus,successPlus,successMinus} =
    weakBranches(g,initial,eigenPlus,post,eta,instrument);
  const jointPlus = plus.p * successPlus, jointMinus = minus.p * successMinus;
  const postProbability = jointPlus + jointMinus;
  const [P,Q] = projectMode(g,initial,eigenPlus);
  const contribution = (b: Branch) => b.wave === null ? 0 : b.p * projectMode(g,b.wave,post)[0].p;
  const differencePerEta = contribution(P) - contribution(Q);
  const conditionalMean = postProbability > 0 ? (eta * differencePerEta) / postProbability : null;
  const calibratedMean = postProbability > 0 && eta > 0 ? differencePerEta / postProbability : null;
  return {
    jointPlus, jointMinus, postProbability, conditionalMean, calibratedMean,
    unconditionalMean: eta * (P.p - Q.p),
  };
}

/** Repeat the same fresh preparation. Conditional probabilities are cached;
 * each trial consumes a readout draw and a separate postselection draw even
 * at the endpoints. No display RNG is touched. standardError is the estimated
 * sample standard error of the calibrated mean among successful trials,
 * not an interval or a guarantee (especially for small or one-sided counts).
 */
export function runWeakTrials(
  g: MeasurementGrid, initial: Wave, eigenPlus: Wave, post: Wave,
  eta: number, trials: number, streams: RandomStreams, instrument: POVMInstrument = 'M',
) {
  if (!Number.isSafeInteger(trials) || trials <= 0) throw new RangeError("positive integer trials required");
  const b = weakBranches(g,initial,eigenPlus,post,eta,instrument);
  const pPlus = b.plus.p / (b.plus.p + b.minus.p);
  let rng = streams, plus = 0, postPlus = 0, postMinus = 0;
  for (let k = 0; k < trials; ++k) {
    const readout = nextMeasurement(rng), selection = nextMeasurement(readout.streams);
    rng = selection.streams;
    if (readout.value < pPlus) {
      ++plus;
      if (selection.value < b.successPlus) ++postPlus;
    } else if (selection.value < b.successMinus) ++postMinus;
  }
  const postselected = postPlus + postMinus;
  const conditionalMean = postselected > 0 ? (postPlus - postMinus) / postselected : null;
  const calibratedMean = conditionalMean !== null && eta > 0 ? conditionalMean / eta : null;
  const standardError = postselected > 1 && eta > 0
    ? 2 * Math.sqrt((postPlus / postselected) * (postMinus / postselected) / (postselected - 1)) / eta
    : null;
  if ((calibratedMean !== null && !Number.isFinite(calibratedMean)) ||
      (standardError !== null && !Number.isFinite(standardError)))
    throw new RangeError("calibrated sample statistics exceed numeric range");
  return {trials, plus, minus:trials - plus, postPlus, postMinus,
    postselected, rejected:trials - postselected, conditionalMean, calibratedMean,
    standardError, streams:rng};
}

/** Replayable counter streams. Store all four scalar fields together. The
 * high bit of the high counter word selects the display domain, so changing
 * display sample count never changes the physical random sequence. */
export interface RandomStreams {
  readonly version: "philox2x32-10/u53/v1";
  readonly seed: number;
  readonly measurement: number;
  readonly display: number;
}
function checkedStreams(s: RandomStreams): void {
  if (s.version !== "philox2x32-10/u53/v1" || !Number.isSafeInteger(s.seed) ||
      s.seed < 0 || s.seed > 0xffffffff || !Number.isSafeInteger(s.measurement) ||
      s.measurement < 0 || !Number.isSafeInteger(s.display) || s.display < 0)
    throw new RangeError("invalid random stream version, uint32 seed, or counters");
}
export function createRandomStreams(seed: number): RandomStreams {
  const s: RandomStreams = {version:"philox2x32-10/u53/v1",seed,measurement:0,display:0};
  checkedStreams(s);
  return s;
}

/** Stateless Philox2x32-10 block, counter=(lo,hi|domain), key=seed.
 * Integer products for the high word use 16-bit limbs exactly. One block
 * yields one 53-bit uniform [0,1), not a cryptographic random source. */
function measurementUniform(seed: number, index: number, display: boolean): number {
  let x = index >>> 0;
  let y = Math.floor(index / 4294967296) + (display ? 0x80000000 : 0);
  let key = seed;
  for (let round = 0; round < 10; ++round) {
    const u = x >>> 16, v = x & 0xffff;
    const middle = u * 0xd193 + v * 0xd256 + Math.floor(v * 0xd193 / 65536);
    const high = u * 0xd256 + Math.floor(middle / 65536);
    const lo = Math.imul(x,0xd256d193);
    x = (high ^ y ^ key) >>> 0;
    y = lo >>> 0;
    key = (key + 0x9e3779b9) >>> 0;
  }
  return ((x >>> 5) * 67108864 + (y >>> 6)) / 9007199254740992;
}
function streamDraw(s: RandomStreams, channel: "measurement"|"display") {
  checkedStreams(s);
  const index = s[channel];
  if (index >= Number.MAX_SAFE_INTEGER) throw new RangeError("random stream exhausted");
  return { value: measurementUniform(s.seed,index,channel==="display"),
    streams: { ...s, [channel]: index+1 } as RandomStreams };
}
export function nextMeasurement(streams: RandomStreams) {
  return streamDraw(streams,"measurement");
}
export function nextDisplay(streams: RandomStreams) {
  return streamDraw(streams,"display");
}

/** CDF of a complete distribution. Permit only floating-point closure
 * error, not missing outcomes. A flat segment never selects a zero branch. */
function measurementCDF(n: number, probability: (i: number) => number): Float64Array {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError("empty outcome set");
  const cdf = new Float64Array(n);
  let sum = 0, correction = 0;
  for (let j=0;j<n;j++) {
    const p = probability(j);
    if (!(Number.isFinite(p) && p >= 0)) throw new RangeError("invalid outcome probability");
    const old = sum;
    sum += p;
    correction += old >= p ? (old-sum)+p : (p-sum)+old;
    cdf[j] = sum + correction;
  }
  const allowance = 64 * Number.EPSILON * (1+Math.ceil(Math.log2(n)));
  if (Math.abs(cdf[n-1]!-1) > allowance)
    throw new RangeError("outcome probabilities do not close");
  return cdf;
}
function measurementIndex(cdf: Float64Array, u: number): number {
  const total = cdf[cdf.length-1]!;
  const mark = u*total;
  // Search first CDF strictly greater than mark. If u*total rounded up
  // to total, select the last nonempty interval, not a trailing zero bin.
  let lo = 0, hi = cdf.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi-lo)/2);
    if (mark < total ? cdf[mid]! <= mark : cdf[mid]! < total) lo = mid+1;
    else hi = mid;
  }
  return lo;
}

/** One physical draw, including deterministic instruments. Does not mutate
 * the prior state or RNG. The selected wave is a private copy. */
export function sampleBranch<R extends string|number>(
  branches: readonly Branch<R>[], streams: RandomStreams,
): {branch: Branch<R> & {wave: Wave}; streams: RandomStreams} {
  const cdf = measurementCDF(branches.length, j => {
    const b = branches[j]!;
    const w = measurementBranchWave(b); // p in [0,1], p=0 iff null
    if (b.p > 0 && (!w || !(w.re instanceof Float64Array) || !(w.im instanceof Float64Array) ||
        w.re.length === 0 || w.re.length !== w.im.length))
      throw new RangeError("invalid positive branch state");
    return b.p;
  });
  const draw = nextMeasurement(streams);
  const selected = branches[measurementIndex(cdf,draw.value)]!;
  if (!(selected.p > 0 && selected.wave)) throw new RangeError("invalid sampled branch");
  const {re,im} = selected.wave;
  let nonzero = false;
  for (let j=0;j<re.length;++j) {
    if (!Number.isFinite(re[j]) || !Number.isFinite(im[j])) throw new RangeError("invalid sampled field");
    if (re[j] !== 0 || im[j] !== 0) nonzero = true;
  }
  if (!nonzero) throw new RangeError("empty positive branch state");
  return {branch:{...selected,wave:{re:selected.wave.re.slice(),im:selected.wave.im.slice()}},
    streams:draw.streams};
}

/** Samples at one instant, not trajectories, updates or a physical measurement.
 * Repeated draws use only the display counter. The returned indices are bin IDs. */
export function sampleBornDisplay(
  g: MeasurementGrid, w: Wave, count: number, streams: RandomStreams,
): {indices: Uint32Array; streams: RandomStreams} {
  checkedStreams(streams);
  if (!Number.isSafeInteger(count) || count < 0 ||
      !Number.isSafeInteger(streams.display + count))
    throw new RangeError("invalid display count or exhausted display stream");
  const p = positionProbabilities(g,w);
  const cdf = measurementCDF(p.length,j=>p[j]!);
  const indices = new Uint32Array(count);
  for (let j=0;j<count;j++)
    indices[j] = measurementIndex(cdf,measurementUniform(streams.seed,streams.display+j,true));
  return {indices, streams:{...streams,display:streams.display+count}};
}

export interface ZenoResult {
  survival: number;
  /** Conditional P probabilities on the surviving path up to its first
   * impossible branch, inclusive. No fictitious continuation is created. */
  conditional: number[];
  /** Unconditional probabilities of the first Q at each event. */
  firstFailure: number[];
  /** Squared L² norms of actual propagated inputs, before projection. */
  preMeasurementNorms: number[];
  /** failedAt is one-based. An omitted seed requests only the deterministic path. */
  sampled: {survived:boolean;failedAt:number|null;streams:RandomStreams}|null;
}

/**
 * Unitary free propagation is provided by the caller on the same grid.
 * Intervals are actual elapsed times; the final interval ends in a measurement.
 * Use a deterministic linear, norm-preserving propagator. Inspect the recorded
 * norms separately: this conditional-probability calculation is NOT a loss model.
 * Survival follows P only; first failure terminates the optional sampled trial
 * without consuming subsequent measurement draws. No closed-form Zeno oracle.
 */
export function runZeno(
  g: MeasurementGrid, w: Wave, target: Wave, intervals: readonly number[],
  evolve: (wave: Wave,dt: number)=>Wave, streams?: RandomStreams,
): ZenoResult {
  if (intervals.length === 0) throw new RangeError("a terminal measurement is required");
  for (const dt of intervals)
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError("invalid time interval");
  if (streams !== undefined) checkedStreams(streams);
  const direction = normalizeWave(g,target);
  let state = normalizeWave(g,w), survival = 1;
  const conditional: number[] = [], preMeasurementNorms: number[] = [];
  const firstFailure = Array<number>(intervals.length).fill(0);
  let sampled: ZenoResult["sampled"] = streams === undefined ? null :
    {survived:true,failedAt:null,streams:{...streams}};
  for (let j=0;j<intervals.length;j++) {
    const evolved = evolve(state,intervals[j]!);
    preMeasurementNorms.push(norm2(g,evolved));
    const branches = projectMode(g,evolved,direction);
    const [yes,no] = branches;
    conditional.push(yes.p);
    firstFailure[j] = survival * no.p;
    survival *= yes.p;
    if (sampled?.survived) {
      const draw = sampleBranch<1|-1>(branches,sampled.streams);
      const survived = draw.branch.outcome === 1;
      sampled = {survived,failedAt:survived ? null : j+1,streams:draw.streams};
    }
    if (!yes.wave) break;
    state = yes.wave;
  }
  return {survival, conditional, firstFailure, preMeasurementNorms, sampled};
}
