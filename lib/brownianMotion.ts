// 追259 · 独立した揺らぎ統計、SI。乱数の状態は保存先に依存しないデータ。
// The version covers seed expansion, the generator, uniform conversion and
// the Gaussian transform. xoshiro128** 1.1: D. Blackman & S. Vigna,
// https://prng.di.unimi.it/xoshiro128starstar.c (public-domain dedication).
export const RNG_VERSION = 'xoshiro128**-1.1/fmix32-weyl/open52/box-muller-v1';
export interface RandomState {
  readonly version: typeof RNG_VERSION;
  readonly seed: number; // uint32
  readonly words: readonly [number, number, number, number];
  readonly draws: number; // Gaussian variates already delivered, NOT uint32 count
  readonly spare: number | null; // second Box-Muller variate after an odd draw
}
function brownUint(x: unknown): x is number {
  return typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 0xffffffff;
}
/** Validate and copy a plain snapshot; this is not a checksum or a provenance test. */
export function restoreRandomState(saved: unknown): RandomState {
  if (!saved || typeof saved !== 'object') throw new RangeError('missing random state');
  const {version, seed, words, draws, spare} = saved as Partial<RandomState>;
  if (version !== RNG_VERSION || !brownUint(seed) || !Array.isArray(words) ||
      words.length !== 4 || !brownUint(words[0]) || !brownUint(words[1]) ||
      !brownUint(words[2]) || !brownUint(words[3]) || !words.some(w => w !== 0) ||
      typeof draws !== 'number' || !Number.isSafeInteger(draws) || draws < 0 ||
      (spare !== null && (typeof spare !== 'number' || !Number.isFinite(spare))) ||
      (spare !== null) !== (draws % 2 === 1))
    throw new RangeError('invalid random state or version');
  const copy: RandomState['words'] = [words[0],words[1],words[2],words[3]];
  return {version, seed, words:copy, draws, spare};
}
export function createRandomState(seed: number): RandomState {
  if (!brownUint(seed)) throw new RangeError('expected a uint32 seed');
  // Four distinct inputs to a bijective 32-bit mixer avoid an all-zero state.
  let cursor = seed;
  function expand() {
    cursor = (cursor + 0x9e3779b9) >>> 0;
    let z = Math.imul(cursor ^ (cursor >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  }
  return {version:RNG_VERSION, seed:seed >>> 0,
    words:[expand(),expand(),expand(),expand()], draws:0, spare:null};
}

/** Local cursor, no global state. Pass snapshot() to the next step or checkpoint.
 * Exact replay presumes the same math runtime, stable draw order and parameters. */
export function normalSampler(saved: RandomState) {
  const start = restoreRandomState(saved);
  let [a,b,c,d] = start.words;
  let {draws,spare} = start;
  function word() {
    const p = Math.imul(b, 5);
    const out = Math.imul((p << 7) | (p >>> 25), 9) >>> 0;
    const t = b << 9;
    c ^= a; d ^= b; b ^= c; a ^= d; c ^= t;
    d = (d << 11) | (d >>> 21);
    return out;
  }
  // Midpoints of 2^52 bins: strictly between 0 and 1 in binary64.
  function uniformOpen() {
    return ((word() >>> 6)*67108864 + (word() >>> 6) + 0.5)/4503599627370496;
  }
  function normal(): number {
    if (draws === Number.MAX_SAFE_INTEGER) throw new RangeError('random counter overflow');
    draws++;
    if (spare !== null) {
      const z = spare;
      spare = null;
      return z;
    }
    const radius = Math.sqrt(-2*Math.log(uniformOpen()));
    const angle = 2*Math.PI*uniformOpen();
    spare = radius*Math.sin(angle);
    return radius*Math.cos(angle);
  }
  function snapshot(): RandomState {
    return {version:RNG_VERSION, seed:start.seed,
      words:[a>>>0,b>>>0,c>>>0,d>>>0], draws, spare};
  }
  return {normal, snapshot};
}


// ── Constant, isotropic, stationary bath. All positions are unwrapped. ──
export const BOLTZMANN = 1.380649e-23; // exact SI definition [J/K]
export interface Particle {
  readonly id: string;
  readonly position: readonly number[]; // m; d = 1, 2, or 3. No velocity state.
}
export interface Frame {
  readonly particles: readonly Particle[];
  readonly time: number; // physical seconds, not render time
  readonly step: number;
}
export interface FreeModel {
  readonly kind: 'free';
  readonly temperature: number; // K
  readonly gamma: number; // kg/s, not a damping rate in s^-1
}
export interface TrapModel {
  readonly kind: 'trap';
  readonly temperature: number;
  readonly gamma: number;
  readonly k: number; // spring constant [N/m]
  readonly center: readonly number[]; // m
}
export type Model = FreeModel | TrapModel;
export interface BrownianStep {
  readonly frame: Frame;
  readonly rng: RandomState;
}

function validatePosition(v: readonly number[], d: number): void {
  if (!Array.isArray(v) || v.length !== d)
    throw new RangeError('dimension mismatch');
  for (let axis=0; axis<d; axis++)
    if (!Number.isFinite(v[axis])) throw new RangeError('nonfinite coordinate');
}

/** Validates identity within a snapshot, not continuity across a series. */
export function validateFrame(frame: Frame): number {
  if (!Number.isFinite(frame.time) || !Number.isSafeInteger(frame.step) || frame.step < 0)
    throw new RangeError('invalid clock');
  if (!Array.isArray(frame.particles) || frame.particles.length === 0)
    throw new RangeError('nonempty sample required');
  const d = frame.particles[0]?.position?.length;
  if (d !== 1 && d !== 2 && d !== 3) throw new RangeError('expected 1 to 3 dimensions');
  const ids = new Set<string>();
  for (const p of frame.particles) {
    if (!p || typeof p.id !== 'string' || !p.id || ids.has(p.id))
      throw new RangeError('expected unique, nonempty string IDs');
    ids.add(p.id);
    validatePosition(p.position,d);
  }
  return d;
}

function orderedParticles(frame: Frame): readonly Particle[] {
  const p = frame.particles;
  for (let j=1; j<p.length; j++) {
    if (p[j-1]!.id > p[j]!.id)
      return p.slice().sort((a,b)=>a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  return p;
}

function copyFrame(f: Frame): Frame {
  validateFrame(f);
  const particles = orderedParticles(f).map(p=>({id:p.id,position:p.position.slice()}));
  return {particles,time:f.time,step:f.step};
}

export function createFrame(particles: readonly Particle[], time=0): Frame {
  return copyFrame({particles,time,step:0});
}

function checkModel(model: Model, d: number): void {
  if (!(Number.isFinite(model.temperature) && model.temperature >= 0 &&
        Number.isFinite(model.gamma) && model.gamma > 0))
    throw new RangeError('expected T >= 0 and gamma > 0');
  if (model.kind === 'trap') {
    if (!(Number.isFinite(model.k) && model.k > 0)) throw new RangeError('expected k > 0');
    validatePosition(model.center,d);
  } else if (model.kind !== 'free') throw new RangeError('unknown model');
}

function nextBrownianFrame(frame: Frame, model: Model, h: number, rng: RandomState,
                           mode: 'advance'|'initial'|'redraw'): BrownianStep {
  const d=validateFrame(frame);
  checkModel(model,d);
  const init = mode === 'initial', fresh = mode !== 'advance';
  if (fresh && model.kind !== 'trap') throw new RangeError('trap required for equilibrium sampling');
  const time = init ? frame.time : frame.time+h, step = init ? frame.step : frame.step+1;
  if (!init && !(Number.isFinite(h) && h>0 && Number.isFinite(time) &&
                 time>frame.time && Number.isSafeInteger(step)))
    throw new RangeError('step must advance representable physical time and index');
  const kBT = BOLTZMANN * model.temperature;
  let variance: number, a = 1, decay = 0;
  if (model.kind === 'free') {
    const D = kBT/model.gamma;
    variance = (D*h)*2;
  } else {
    const sigma2 = kBT/model.k;
    if (fresh) variance = sigma2;
    else {
      const tauR = model.gamma/model.k;
      const q = h/tauR;
      if (!(tauR>0 && Number.isFinite(tauR) && q>0))
        throw new RangeError('relaxation scale out of numeric range');
      a = Math.exp(-q);
      decay = -Math.expm1(-q);
      variance = sigma2*(-Math.expm1(-2*q)); // avoid subtracting almost equal numbers
    }
  }
  if (!(Number.isFinite(variance) && variance>=0) || (variance===0 && model.temperature>0))
    throw new RangeError('transition variance out of numeric range');
  const sd=Math.sqrt(variance);
  const stream=normalSampler(rng);
  // Canonical UTF-16 ID order, then axis. A permutation of an unchanged
  // ensemble changes no trajectories. A different ID set is a different run.
  const particles = orderedParticles(frame).map(p=>{
    const position = p.position.map((x,j)=>{
      let mu=x;
      if (model.kind === 'trap') {
        const center=model.center[j]!;
        // Choose the stable form of the same exact OU mean. Retain the
        // drift for tiny h and the center for strongly relaxed steps.
        if (fresh || a===0) mu=center;
        else if (Number.isFinite(x-center))
          mu = a>0.5 ? x + decay*(center-x) : center + a*(x-center);
        else mu=a*x + decay*center;
      }
      const next = sd===0 ? mu : mu + sd*stream.normal();
      if (!Number.isFinite(next)) throw new RangeError('position out of numeric range');
      return next;
    });
    return {id:p.id,position};
  });
  return {frame:{particles,time,step},rng:stream.snapshot()};
}

/** No in-place updates or RNG consumption outside the returned snapshot. */
export function advance(frame: Frame, model: Model, h: number, rng: RandomState): BrownianStep {
  return nextBrownianFrame(frame,model,h,rng,'advance');
}

/** Start a new equilibrium ensemble with unchanged clock and ID set.
 * This is initialization, not a physical transition or a restart. */
export function equilibriumFrame(frame: Frame, model: TrapModel, rng: RandomState): BrownianStep {
  return nextBrownianFrame(frame,model,0,rng,'initial');
}

/** Negative control only: resample each ID independently of the previous
 * position. Keep the physical sampling interval identical to the trap arm. */
export function redrawEquilibrium(frame: Frame, model: TrapModel, h: number,
                                  rng: RandomState): BrownianStep {
  return nextBrownianFrame(frame,model,h,rng,'redraw');
}

/** Retain initial frame plus every physical step. For long runs, advance in
 * windows and join by ID, omitting the duplicate frame at each seam. */
export function runTrajectory(frame: Frame, model: Model, h: number, steps: number,
                              rng: RandomState): {frames:readonly Frame[];rng:RandomState} {
  if (!(Number.isSafeInteger(steps) && steps>=0 && steps<0xffffffff && h>0 && Number.isFinite(h)))
    throw new RangeError('invalid duration or step count');
  const initial = copyFrame(frame);
  checkModel(model,initial.particles[0]!.position.length);
  const frames=[initial];
  let state: BrownianStep={frame:initial,rng:restoreRandomState(rng)};
  for (let i=0;i<steps;i++) {
    state=advance(state.frame,model,h,state.rng);
    frames.push(state.frame);
  }
  return {frames,rng:state.rng};
}

// ── Read-only, equal-weight, complete-window trajectory meters ──
// Lag is an offset in *stored frames*, not a count of render frames or seconds.
// Counts include overlapping origins and must not be used as independent runs.
export interface LagReading {
  readonly value: number | null;
  readonly pairs: number;
  readonly lag: number | null; // seconds
  readonly reason?: string;
}
export interface VarianceReading {
  readonly value: number | null;
  readonly mean: number | null;
  readonly count: number;
  readonly reason?: string;
}
export interface CorrelationReading extends LagReading {
  readonly covariance: number | null;
  readonly variance: number | null;
}

type MeterWindow = {
  d: number; size: number; pitch: number;
  rows: Float64Array[];
};

// Align by stable ID, never by a presumed array index. A partial frame is not
// silently dropped or treated as a zero. No mutation or persistent meter cache.
function meterWindow(frames: readonly Frame[]): MeterWindow | string {
  if (!frames.length) return 'empty-window';
  const first = frames[0]!, last = frames[frames.length-1]!;
  const size = first.particles.length;
  if (!size) return 'empty-ensemble';
  const d = first.particles[0]!.position.length;
  if (d < 1 || d > 3) return 'invalid-dimension';
  const ids = new Map<string,number>();
  first.particles.forEach((p,i) => ids.set(p.id,i));
  const stride = frames.length > 1 ? frames[1]!.step-first.step : 1;
  const pitch = frames.length > 1 ? (last.time-first.time)/(frames.length-1) : 0;
  if (frames.length > 1 && (!(pitch > 0) || !Number.isFinite(pitch) || !(stride > 0)))
    return 'invalid-cadence';
  const rows: Float64Array[] = [];
  const seen = new Uint32Array(size);
  for (let i=0;i<frames.length;i++) {
    const f = frames[i]!;
    if (!Number.isSafeInteger(f.step) || f.step < 0 || !Number.isFinite(f.time))
      return 'invalid-frame-clock';
    if (i) {
      const prev=frames[i-1]!, elapsed=f.time-prev.time;
      if (f.step-prev.step !== stride) return 'nonuniform-step-stride';
      // Time subtraction can differ by a few ulps even at constant h.
      const scale=Math.max(Math.abs(first.time),Math.abs(last.time),pitch);
      const roundoff=8*Number.EPSILON*scale;
      const mismatch=Math.abs(elapsed-pitch);
      if (!(elapsed>0) || !Number.isFinite(elapsed) ||
          mismatch>roundoff) return 'nonuniform-time-spacing';
      // A large clock origin can make an ulp comparable to one interval.
      // Do not pool visibly different lags just because the clock is coarse.
      if (mismatch>Math.sqrt(Number.EPSILON)*pitch) return 'unresolved-time-spacing';
    }
    if (f.particles.length!==size) return 'incomplete-id-set';
    const row = new Float64Array(size*d);
    for (const p of f.particles) {
      const j=ids.get(p.id);
      if (typeof p.id!=='string' || !p.id.length || j===undefined) return 'unknown-id';
      if (seen[j]===i+1) return 'duplicate-id';
      seen[j]=i+1;
      if (p.position.length!==d) return 'inconsistent-dimension';
      for (let k=0;k<d;k++) {
        const x=p.position[k]!;
        if (!Number.isFinite(x)) return 'nonfinite-position';
        row[j*d+k]=x;
      }
    }
    rows.push(row);
  }
  return {d,size,pitch,rows};
}

function badLag(frames: readonly Frame[], lagSteps:number): string | null {
  if (!Number.isSafeInteger(lagSteps) || lagSteps<0) return 'invalid-lag';
  if (lagSteps>=frames.length) return 'insufficient-frames';
  return null;
}

/** Mean squared unwrapped displacement [m²], summed over axes per pair. */
export function meanSquaredDisplacement(frames:readonly Frame[],lagSteps:number): LagReading {
  const w=badLag(frames,lagSteps) ?? meterWindow(frames);
  if (typeof w==='string') return {value:null,lag:null,pairs:0,reason:w};
  const pairs=(w.rows.length-lagSteps)*w.size;
  let total=0;
  for (let i=lagSteps;i<w.rows.length;i++) {
    const a=w.rows[i-lagSteps]!, b=w.rows[i]!;
    for (let j=0;j<b.length;j++) {
      const dx=b[j]!-a[j]!;
      total+=dx*dx;
    }
  }
  const value=total/pairs, lag=lagSteps*w.pitch;
  return Number.isFinite(value) ? {value,pairs,lag} :
    {value:null,pairs,lag,reason:'msd-out-of-range'};
}

// Work with offsets to avoid cancellation for a large common translation.
function meterMoments(w:MeterWindow, axis:number, center?:number) {
  if (!Number.isInteger(axis) || axis<0 || axis>=w.d) return 'invalid-axis';
  if (center!==undefined && !Number.isFinite(center)) return 'invalid-center';
  const anchor=center ?? w.rows[0]![axis]!;
  const count=w.size*w.rows.length;
  let offset=0, n=0;
  for (const row of w.rows) for (let j=axis;j<row.length;j+=w.d) {
    offset+=((row[j]!-anchor)-offset)/(++n);
  }
  const mean=anchor+offset, shift=center===undefined ? offset : 0;
  let ss=0;
  for (const row of w.rows) for (let j=axis;j<row.length;j+=w.d) {
    const x=(row[j]!-anchor)-shift;
    ss+=x*x;
  }
  const variance=ss/count;
  if (!Number.isFinite(mean) || !Number.isFinite(variance)) return 'moment-out-of-range';
  return {mean,variance,count,anchor,shift};
}

/** Per-axis population variance [m²]. If a known center is given, report
 * E[(x-center)²] instead, with the empirical mean returned separately. */
export function positionVariance(frames:readonly Frame[],axis:number,center?:number): VarianceReading {
  const w=meterWindow(frames);
  const m=typeof w==='string' ? w : meterMoments(w,axis,center);
  return typeof m==='string' ? {value:null,mean:null,count:0,reason:m} :
    {value:m.variance,mean:m.mean,count:m.count};
}

/** Same-ID autocovariance averaged over eligible origins, divided by the
 * full-window zero-lag moment. No per-frame or per-ID re-centering; no
 * clipping (a finite-sample estimate at long lag can exceed unity). */
export function normalizedAutocorrelation(frames:readonly Frame[],axis:number,
                                           lagSteps:number,center?:number): CorrelationReading {
  const invalid=(reason:string):CorrelationReading =>
    ({value:null,covariance:null,variance:null,pairs:0,lag:null,reason});
  const w=badLag(frames,lagSteps) ?? meterWindow(frames);
  if (typeof w==='string') return invalid(w);
  const m=meterMoments(w,axis,center);
  if (typeof m==='string') return invalid(m);
  const {variance,anchor,shift}=m;
  const pairs=(w.rows.length-lagSteps)*w.size, lag=lagSteps*w.pitch;
  let total=0;
  for (let i=lagSteps;i<w.rows.length;i++) {
    const a=w.rows[i-lagSteps]!, b=w.rows[i]!;
    for (let j=axis;j<b.length;j+=w.d)
      total+=((a[j]!-anchor)-shift)*((b[j]!-anchor)-shift);
  }
  const covariance=total/pairs;
  if (!Number.isFinite(covariance)) return {value:null,covariance:null,variance,pairs,lag,reason:'covariance-out-of-range'};
  if (!(variance>0)) return {value:null,covariance,variance,pairs,lag,reason:'zero-variance'};
  const value=covariance/variance;
  return Number.isFinite(value) ? {value,covariance,variance,pairs,lag} :
    {value:null,covariance,variance,pairs,lag,reason:'correlation-out-of-range'};
}
