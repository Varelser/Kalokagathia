// 追259: independent, deterministic diagnostics; no tests run on import.
// SI fixtures are examples, not product limits. All quantitative bands come from the caller.
import {
  createFrame, advance, equilibriumFrame, redrawEquilibrium, runTrajectory,
  createRandomState, restoreRandomState, RNG_VERSION,
  meanSquaredDisplacement, positionVariance, normalizedAutocorrelation,
} from './brownianMotion.ts';
import type {Frame, TrapModel} from './brownianMotion.ts';

const metrics = [
  'msdRel','varianceRel','meanSigmaAbs','distributionAbs','acfAbs',
  'relaxationRel','scalingRel','negativeAbs','separationMin','innovationAbs','driftAbs'
] as const;
type Metric = typeof metrics[number];
export type BrownianTolerances = Record<Metric,number>;
export interface BrownianCheck {
  name: string; metric: Metric | 'invariant'; rule: 'max' | 'min' | 'exact';
  measured: number | null; tolerance: number | null;
  status: 'pass' | 'fail' | 'unrated' | 'unknown'; reason?: string;
}
const relative = (actual:number,ref:number)=>Math.abs(actual/ref-1);
const maxMagnitude = (...x:number[])=>Math.max(...x.map(y=>Math.abs(y)));
const same = (x:unknown,y:unknown)=>JSON.stringify(x)===JSON.stringify(y);
function throws(f:()=>unknown) {try { f(); return false; } catch {return true;}}

// Use independent SI constants rather than asking the transition for its expected outputs.
const kB=1.380649e-23, T=300, k=4e-9, gamma=4e-9;
const sigma2=kB*T/k, sigma=Math.sqrt(sigma2), center=0.75e-6;
const N=384, steps=192, h=1/8;
const lags=[0,1,4,8,16,32] as const;
const centralGaussianMass=0.6826894921370859; // erf(1/sqrt(2))
function initial(d:number) {
  return createFrame(Array.from({length:N},(_,i)=>({
    id:'p'+i.toString().padStart(4,'0'),position:Array<number>(d).fill(0)
  })));
}

// Between-ID standard error of one time average per independent trajectory.
// Descriptive only, not a confidence bound. Overlapping origins are NOT replicates.
function perIdSummary(q:readonly number[]){
  const mean=q.reduce((a,b)=>a+b,0)/q.length;
  const sq=q.reduce((s,v)=>s+(v-mean)**2,0);
  return {ids:q.length,mean,se:Math.sqrt(sq/(q.length*(q.length-1)))};
}
function lockedOrder(frames:readonly Frame[]) {
  const ids=frames[0]!.particles.map(p=>p.id);
  return ids.length===N && new Set(ids).size===N &&
    frames.every(f=>f.particles.length===N&&f.particles.every((p,i)=>p.id===ids[i]));
}

export function runBrownianTests(tolerances:Partial<BrownianTolerances>={},seed=259){
  if(!Number.isInteger(seed)||seed<0||seed>0xffffffff) throw RangeError('uint32 seed required');
  for(const [key,v] of Object.entries(tolerances)){
    if(!metrics.includes(key as Metric)||!Number.isFinite(v)||v<0)
      throw RangeError('Invalid tolerance: '+key);
  }
  const checks:BrownianCheck[]=[], records:Record<string,unknown>={};
  const check=(name:string,metric:Metric,value:number|null,reason?:string)=>{
    const tolerance=tolerances[metric]??null, min=metric==='separationMin';
    if(value!==null&&!Number.isFinite(value)) throw Error(name+': nonfinite value');
    const status=value===null?'unknown':tolerance===null?'unrated':
      (min?value>0&&value>=tolerance:value<=tolerance)?'pass':'fail';
    checks.push({name,metric,measured:value,tolerance,rule:min?'min':'max',status,
      ...(value===null?{reason:reason??'insufficient observations'}:{})});
  };
  function exact(name:string,ok:boolean){
    checks.push({name,metric:'invariant',measured:ok?0:1,tolerance:0,rule:'exact',status:ok?'pass':'fail'});
  }
  const stream=(i:number)=>createRandomState((seed+i)>>>0);
  records.fixture={N,steps,h,kB,T,k,gamma,sigma2,center,lags:[...lags],
    seeds:{free:seed,trap:stream(1).seed,negative:stream(2).seed,replay:stream(3).seed},
    note:'Gamma variants share innovations deliberately. Pair counts are not replicate counts.'};

  // Hand fixture: the order changes but the positions by ID are [1,3] and [3,1].
  const f0=createFrame([{id:'a',position:[1]},{id:'b',position:[3]}]);
  const f1:Frame={particles:[{id:'b',position:[1]},{id:'a',position:[3]}],step:1,time:1};
  const tiny=[f0,f1];
  exact('meter: ID alignment, variance and lag',meanSquaredDisplacement(tiny,1).value===4&&
    positionVariance(tiny,0).value===1&&normalizedAutocorrelation(tiny,0,1,2).value===-1);
  const missing=meanSquaredDisplacement([f0,{...f1,particles:f1.particles.slice(1)}],1);
  const zeroVar=normalizedAutocorrelation([initial(1)],0,0,0);
  exact('meter: missing ID and zero denominator are not zero',
    missing.value===null&&!!missing.reason&&zeroVar.value===null&&!!zeroVar.reason);

  // Version pinning: use integer state, not platform-specific transcendental results.
  const pinned=createRandomState(259);
  exact('RNG v1 seed expansion',pinned.version==='xoshiro128**-1.1/fmix32-weyl/open52/box-muller-v1'&&
    same(pinned.words,[280665082,1962880497,109150135,2882548644]));
  // Three draws put the spare Gaussian in the checkpoint.
  const odd=createFrame([{id:'c',position:[1]},{id:'a',position:[-1]},{id:'b',position:[0]}]);
  const free={kind:'free',temperature:T,gamma} as const;
  const one=advance(odd,free,h,stream(3));
  const raw=JSON.stringify(one);
  const saved=JSON.parse(raw) as {frame:Frame;rng:unknown};
  const resumed=runTrajectory(saved.frame,free,h,4,restoreRandomState(saved.rng));
  const whole=runTrajectory(odd,free,h,5,stream(3));
  exact('checkpoint: odd draw, positions, IDs, time, steps, RNG and suffix',
    one.rng.spare!==null&&same(resumed.frames,whole.frames.slice(1))&&
    same(resumed.rng,whole.rng)&&raw===JSON.stringify(one));
  exact('checkpoint: reject incompatible or broken state',
    throws(()=>restoreRandomState({...one.rng,version:'unknown'}))&&
    throws(()=>restoreRandomState({...one.rng,spare:null})));
  exact('reordering by ID leaves paths intact',
    same(one,advance({...odd,particles:[...odd.particles].reverse()},free,h,stream(3))));
  const cold=advance(f0,{...free,temperature:0},h,stream(3));
  exact('free, zero temperature: stationary',same(cold.frame.particles,f0.particles));

  const decimal=runTrajectory(f0,{...free,temperature:0},0.1,128,stream(3));
  exact('meter: nonbinary step and no draws at T=0',
    meanSquaredDisplacement(decimal.frames,1).value===0&&decimal.rng.draws===0);
  const irregular=[decimal.frames[0]!,decimal.frames[1]!,{...decimal.frames[2]!,time:0.21}];
  const skipped=meanSquaredDisplacement(irregular,1);
  exact('meter: unequal physical intervals are not pooled',skipped.value===null&&!!skipped.reason);

  // A: two unconstrained axes. Compare whole squared displacement, not a single component.
  const d=2,D=kB*T/gamma, frames=runTrajectory(initial(d),free,h,steps,stream(0)).frames;
  if(!lockedOrder(frames)) throw Error('A: trajectory ordering changed');
  const msd=lags.map(j=>{
    const m=meanSquaredDisplacement(frames,j),expected=2*d*D*j*h;
    if(j===0) exact('A: MSD(0)',m.value===0);
    else check('A: MSD at lag '+j,'msdRel',m.value===null?null:relative(m.value,expected),m.reason);
    exact('A: lag and pair count '+j,m.lag===j*h&&m.pairs===N*(frames.length-j));
    return {j,...m,expected};
  });
  const scale=Math.sqrt(2*D*h);
  let sx=0,sy=0,xx=0,yy=0,xy=0;
  for(let t=1;t<frames.length;t++) for(let i=0;i<N;i++){
    const p=frames[t-1]!.particles[i]!.position,q=frames[t]!.particles[i]!.position;
    const x=(q[0]!-p[0]!)/scale,y=(q[1]!-p[1]!)/scale;
    sx+=x;sy+=y;xx+=x*x;yy+=y*y;xy+=x*y;
  }
  const samples=N*steps;
  check('A: normalized drift','driftAbs',maxMagnitude(sx/samples,sy/samples));
  check('A: per-axis second moments and cross term','innovationAbs',
    maxMagnitude(xx/samples-1,yy/samples-1,xy/samples));
  records.A={msd,D,d,normalizedMeans:[sx/samples,sy/samples],
    secondMoments:[xx/samples,yy/samples,xy/samples]};

  // B–D: start in equilibrium; do not use a finite-estimate fit as the reference.
  function observe(label:string,g:number,negative:boolean){
    const model:TrapModel={kind:'trap',temperature:T,gamma:g,k,center:[center]};
    const start=equilibriumFrame(initial(1),model,stream(negative?2:1));
    function redraw(){
      let state=start;
      const f:Frame[]=[state.frame];
      for(let j=0;j<steps;j++){
        state=redrawEquilibrium(state.frame,model,h,state.rng);
        f.push(state.frame);
      }
      return f;
    }
    const f=negative?redraw():runTrajectory(start.frame,model,h,steps,start.rng).frames;
    if(!lockedOrder(f))throw Error(label+': invalid trajectory identity');
    const positions=positionVariance(f,0), known=positionVariance(f,0,center);
    const y=(t:number,i:number)=>(f[t]!.particles[i]!.position[0]!-center)/sigma;
    let within=0;
    for(let t=0;t<f.length;t++)for(let i=0;i<N;i++)if(Math.abs(y(t,i))<=1)within++;
    const centralMass=within/(N*f.length);
    check(label+': mean / sigma','meanSigmaAbs',
      positions.mean===null?null:Math.abs(positions.mean-center)/sigma,positions.reason);
    check(label+': empirical variance','varianceRel',
      positions.value===null?null:relative(positions.value,sigma2),positions.reason);
    check(label+': central Gaussian mass','distributionAbs',Math.abs(centralMass-centralGaussianMass));
    const tau=g/k;
    const curve=lags.map(j=>{
      const m=normalizedAutocorrelation(f,0,j,center);
      const expected=negative&&j>0?0:Math.exp(-j*h/tau);
      check(label+': C('+j+')',negative&&j>0?'negativeAbs':'acfAbs',
        m.value===null?null:Math.abs(m.value-expected),m.reason);
      exact(label+': lag and pair count '+j,m.lag===j*h&&m.pairs===N*(f.length-j));
      return {j,...m,expected};
    });
    // Infer time scale at the SAME nonzero physical lag in both runs.
    const observed=curve.find(p=>p.j===8)!.value;
    const fitted=observed!==null&&observed>0&&observed<1?-(8*h)/Math.log(observed):null;
    if(!negative)check(label+': time constant','relaxationRel',
      fitted===null?null:relative(fitted,tau),'positive-lag C outside (0,1)');
    const diagnostic=perIdSummary(f[0]!.particles.map((_,i)=>{
      let total=0;
      for(let t=8;t<f.length;t++)total+=y(t-8,i)*y(t,i);
      return total/(f.length-8);
    }));
    // Distinguish the Gaussian transition from a hold-or-refresh imposter.
    const a=negative?0:Math.exp(-h/tau),sd=Math.sqrt(1-a*a);
    let total=0,squares=0,oldCross=0,central=0,otherIdCross=0,prevZ=0;
    for(let j=1;j<f.length;j++)for(let i=0;i<N;i++){
      const old=y(j-1,i),z=(y(j,i)-a*old)/sd;
      total+=z;squares+=z*z;oldCross+=old*z;
      if(i%2===0)prevZ=z; else otherIdCross+=prevZ*z;
      if(Math.abs(z)<=1)central++;
    }
    const innovations={mean:total/samples,second:squares/samples,previousCross:oldCross/samples,
      otherIdCross:otherIdCross/(samples/2),centralMass:central/samples};
    check(label+': conditional innovation moments','innovationAbs',
      maxMagnitude(innovations.mean,innovations.second-1,innovations.previousCross,innovations.otherIdCross));
    check(label+': conditional central Gaussian mass','distributionAbs',
      Math.abs(innovations.centralMass-centralGaussianMass));
    records[label]={model,positions,known,centralMass,curve,tau:negative?null:tau,
      measuredTau:negative?null:fitted,perIdCovarianceInSigma2At1s:diagnostic,innovations};
    return {v:positions.value,observed,fitted};
  }
  const base=observe('B/C trap',gamma,false);
  const slower=observe('B/C gamma only',2*gamma,false);
  const iid=observe('D independent redraw',gamma,true);
  check('C: variance unchanged when gamma changes','scalingRel',
    base.v===null||base.v<=0||slower.v===null?null:relative(slower.v,base.v));
  check('C: measured tau scales with gamma','scalingRel',
    base.fitted===null||slower.fitted===null?null:relative(slower.fitted/base.fitted,2));
  check('D: separation at one reference relaxation time','separationMin',
    base.observed===null||iid.observed===null?null:base.observed-iid.observed);
  return {seed,rngVersion:RNG_VERSION,checks,records};
}

export function assertBrownianTests(tolerances:BrownianTolerances,seed=259){
  for(const m of metrics) if(tolerances?.[m]===undefined)
    throw RangeError('Missing tolerance: '+m);
  const result=runBrownianTests(tolerances,seed);
  const failures=result.checks.filter(c=>c.status!=='pass');
  if(failures.length) throw Error(JSON.stringify(failures));
  return result;
}
