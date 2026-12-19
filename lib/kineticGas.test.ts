// 追257 / 追250: detached test entry. Imports perform no trials or I/O.
// Fixture sizes, seeds, bins and durations are inputs to diagnostics, NOT verdict lines.
import {
  BOLTZMANN, cellIndex, createRng, diagnoseCells, freeFlight, collideHardSpheres,
  probeHardSphereCandidates, scatterElastic,
} from './kineticGas.ts';
import type { GasState, Particle, Rng, Vec3 } from './kineticGas.ts';

const keys = [
  'positionAbs', 'diagnosticAbs', 'fourthRel', 'conservationRel',
  'isotropyAbs', 'frozenRateRel', 'equilibriumAbs', 'varianceRel',
  'kurtosisAbs', 'relaxationMin', 'rateRel', 'pathRel', 'scalingRel',
] as const;
type Key = (typeof keys)[number];
// positionAbs: m. diagnosticAbs: maximum absolute discrepancy in the meter's
// stated SI numerical coordinates after division by mass for rho and pressure.
// *Rel: dimensionless relative error, with momentum normalized by g (B0 pair)
// or thermal sigma (B1 mean). CDF gaps are absolute probabilities;
// kurtosisAbs: absolute deviation of fourth/sigma_ref^4 from 3.
// relaxationMin: minimum positive reduction in vx CDF gap. scalingRel also
// requires the observed rate ratio to exceed unity (only when provided).
export type GasTolerances = Record<Key, number>;
export type GasCheck = {
  name: string; metric: Key | 'invariant'; error: number | null;
  tolerance: number | null; rule: 'max' | 'min' | 'exact';
  status: 'pass' | 'fail' | 'unrated' | 'unknown'; reason?: string; directionOK?: boolean;
};

// Isolated SI fixtures: box volume 1 m³; s=1 m/s, m chosen for T=1 K.
const box: Vec3 = [1,1,1], one: Vec3 = [1,1,1];
const mass = BOLTZMANN, n0 = 1e10, d0 = 3e-6, h = 1/16;
const a = Math.sqrt(0.9), b = Math.sqrt(0.1), s = Math.hypot(a,b);
const xyz = [0,1,2] as const;
function map3(f:(j:0|1|2)=>number):Vec3 { return [f(0),f(1),f(2)]; }
function dist(v:Vec3, w:Vec3):number {
  return Math.hypot(v[0]-w[0],v[1]-w[1],v[2]-w[2]);
}
function gauss(r:Rng):number {
  return Math.sqrt(-2*Math.log1p(-r.next())) * Math.cos(2*Math.PI*r.next());
}
function state(particles:readonly Particle[]):GasState {
  return {particles,generation:0,time:0};
}
// Balanced mixture signs alternate; spatial sampling is independent of sign.
function initial(N:number,seed:number) {
  const r=createRng(seed), single:Particle[]=[], beams:Particle[]=[];
  for(let i=0;i<N;i++){
    const p={id:String(i),position:map3(()=>r.next()),weight:n0/N};
    const y=s*gauss(r),z=s*gauss(r);
    single.push({...p,velocity:[s*gauss(r),y,z]});
    beams.push({...p,velocity:[(i%2 ? a : -a)+b*gauss(r),y,z]});
  }
  return {single:state(single),beams:state(beams)};
}
// Independent equal-weight reductions; never fit a reference to a final snapshot.
function moments(g:GasState) {
  const p=g.particles, N=p.length;
  const mean=map3(j=>p.reduce((q,x)=>q+x.velocity[j],0)/N);
  const central=(power:number)=>map3(j=>p.reduce((q,x)=>q+(x.velocity[j]-mean[j])**power,0)/N);
  const variance=central(2), fourth=central(4);
  const sigma=Math.sqrt((variance[0]+variance[1]+variance[2])/3);
  return {mean,variance,fourth,sigma,temperature:mass*sigma**2/BOLTZMANN};
}
function rel(v:number,ref:number) {return Math.abs(v/ref-1);}
function signedHistogram(g:GasState,local:boolean) {
  const bins = Array<number>(local ? 4*9 : 9).fill(0);
  const edges=[-2,-1.25,-.75,-.25,.25,.75,1.25,2]; // includes both unbounded tails
  for(const p of g.particles){
    const cell=local ? Math.floor(4*p.position[0]) : 0;
    let i=0; while(i<edges.length && p.velocity[0]>=edges[i]!) i++;
    const slot=9*cell+i;
    bins[slot]=bins[slot]!+1;
  }
  return bins;
}
function same(v:readonly number[],w:readonly number[]) {
  return v.length===w.length && v.every((x,i)=>x===w[i]);
}
function ledger(c:{candidates:number;rejected:number;accepted:number}) {
  return [c.candidates,c.rejected,c.accepted].every(n=>Number.isSafeInteger(n)&&n>=0)
    && c.candidates===c.rejected+c.accepted;
}
function energy(g:GasState){
  return g.particles.reduce((q,p)=>q+p.weight*(p.velocity[0]**2+p.velocity[1]**2+p.velocity[2]**2),0);
}
// N(0,1) CDF by independent composite Simpson quadrature on [0,|x|] (|x| <= 3).
function phi(x:number){return Math.exp(-x*x/2)/Math.sqrt(2*Math.PI);}
function cdf(x:number){
  const count=512, dx=x/count;
  let sum=phi(0)+phi(x);
  for(let k=1;k<count;k++) sum+=(k%2===0 ? 2 : 4)*phi(k*dx);
  return .5+dx*sum/3;
}
function compareMaxwell(g:GasState,ref:ReturnType<typeof moments>) {
  const cur=moments(g), N=g.particles.length;
  const gap=map3(j=>Math.max(...[-3,-2,-1.5,-1,-.5,0,.5,1,1.5,2,3].map(z=>{
    const x=ref.mean[j]+ref.sigma*z;
    const F=g.particles.reduce((c,p)=>c+Number(p.velocity[j]<=x),0)/N;
    return Math.abs(F-cdf(z));
  })));
  const speedGap=Math.max(...[.5,1,1.5,2,2.5,3].map(z=>{
    const F=g.particles.reduce((c,p)=>c+Number(dist(p.velocity,ref.mean)<=ref.sigma*z),0)/N;
    return Math.abs(F-(2*cdf(z)-1-2*z*phi(z))); // 3D Maxwell speed
  }));
  return {gap,speedGap,cur,
    varianceErr:Math.max(...cur.variance.map(v=>rel(v,ref.sigma**2))),
    fourthErr:Math.max(...cur.fourth.map(v=>Math.abs(v/ref.sigma**4-3)))};
}

// Explicit OFF never invokes collision code. Equal-weight, no external forces.
// Accumulate actual straight-line flight length in the initial COM, not wrapped displacement.
function run(start:GasState,steps:number,d:number|null,seed:number) {
  const rng=createRng(seed), frame=moments(start).mean;
  let gas=start, accepted=0, rejected=0, candidates=0, travelled=0, retries=0;
  for(let i=0;i<steps;i++){
    for(const p of gas.particles) travelled+=dist(p.velocity,frame)*h;
    const moved=freeFlight(gas,box,h);
    if(d===null) { gas=moved; continue; }
    const result=collideHardSpheres(moved,box,one,d,h,rng);
    if(result.majorantRetries!==0) throw Error('invalid run: collision majorant retry');
    if(!ledger(result.counts) || result.state.time!==moved.time ||
       result.state.generation!==moved.generation+1) throw Error('collision ledger/time/generation');
    accepted+=result.counts.accepted;
    candidates+=result.counts.candidates;
    rejected+=result.counts.rejected;
    retries+=result.majorantRetries;
    gas=result.state;
  }
  if(gas.particles.length!==start.particles.length || gas.time!==start.time+h*steps ||
     gas.generation!==start.generation+steps*(d===null?1:2)) throw Error('state clock/count');
  return {gas,log:{seed,steps,h,travelled,candidates,rejected,accepted,retries,
    generation:gas.generation,time:gas.time, sampleSeconds:steps*h*start.particles.length,draws:rng.draws}};
}

export function runKineticGasTests(tolerances:Partial<GasTolerances>={},seed=257){
  if(!Number.isInteger(seed)||seed<0||seed>0xffffffff) throw RangeError('uint32 seed');
  for(const [key,t] of Object.entries(tolerances)){
    if(!keys.includes(key as Key)||!Number.isFinite(t)||t<0) throw RangeError('invalid tolerance: '+key);
  }
  const checks:GasCheck[]=[], records:Record<string,unknown>={};
  function check(name:string,metric:Key,error:number|null,reason?:string,directionOK?:boolean){
    const tolerance=tolerances[metric]??null, min=metric==='relaxationMin';
    if(error!==null && !Number.isFinite(error)) throw Error(name+': nonfinite metric');
    const status=error===null ? 'unknown' : tolerance===null ? 'unrated'
      : directionOK!==false && (min ? error>0 && error>=tolerance : error<=tolerance) ? 'pass' : 'fail';
    checks.push({name,metric,error,tolerance,rule:min?'min':'max',status,
      ...(reason?{reason}:{}),...(directionOK===undefined?{}:{directionOK})});
  }
  function exact(name:string,ok:boolean){
    checks.push({name,metric:'invariant',error:ok?0:1,tolerance:0,rule:'exact',status:ok?'pass':'fail'});
  }
  const stream=(k:number)=>(seed+k)>>>0;
  records.fixture={box,mass,n0,d0,h,grid:one,a,b,s,initialSeed:seed,groupSeed:stream(1)};

  // 15/22*22 can round below 15. Retain the immediately lower binary64 cell too.
  const line: Vec3=[22,1,1];
  exact('meter: half-open cells',cellIndex([15,0,0],line,line)===15 &&
    cellIndex([15-2**-49,0,0],line,line)===14 && cellIndex([22,0,0],line,line)===0);
  // Hand-constructed two-cell meter: volume per cell 1, W=4, u=(1,1.5,0).
  const fixture=state([
    {id:'p',position:[.1,.2,.3],velocity:[4,0,0],weight:1},
    {id:'q',position:[.8,.2,.3],velocity:[0,2,0],weight:3},
  ]);
  const cells=diagnoseCells(fixture,[2,1,1],[2,1,1],mass);
  const full=cells[0]!, empty=cells[1]!;
  exact('meter: empty',cells.length===2&&empty.status==='empty'&&empty.sampleCount===0&&
    empty.numberDensity===0&&empty.massDensity===0&&empty.meanVelocity===null&&empty.temperature===null);
  const tensor:readonly Vec3[]=[[12,-6,0],[-6,3,0],[0,0,0]];
  const meterError=Math.max(Math.abs(full.numberDensity-4),Math.abs(full.massDensity/mass-4),
    dist(full.meanVelocity!,[1,1.5,0]), Math.abs(full.temperature!-1.25),
    ...xyz.flatMap(i=>xyz.map(j=>Math.abs(full.pressureTensor[i][j]/mass-tensor[i]![j]))));
  check('meter: n, rho/m, u, Pi/m, T','diagnosticAbs',meterError);

  // A: compare unaltered global velocities AND per-ID endpoint positions.
  const A=initial(16384,seed);
  const aSingle=moments(A.single),aBeams=moments(A.beams);
  const delta4=aSingle.fourth[0]-aBeams.fourth[0];
  records.A={N:A.single.particles.length,aSingle,aBeams,delta4,expected:2*a**4};
  check('A: central fourth single minus beams','fourthRel',rel(delta4,2*a**4));
  for(const arm of ['single','beams'] as const) {
    const start=A[arm], ref=state(start.particles.map(p=>({...p,position:map3(j=>{
      const q=p.position[j]+p.velocity[j]*(17*h);
      return q-Math.floor(q);
    })})));
    const {gas,log}=run(start,17,null,stream(2));
    const byId=new Map(gas.particles.map(p=>[p.id,p]));
    let error=0, ok=byId.size===start.particles.length;
    for(const p of ref.particles){
      const last=byId.get(p.id);
      if(!last) {ok=false;continue;}
      ok=ok&&same(last.velocity,p.velocity)&&last.weight===p.weight;
      for(const j of xyz){
        const q=last.position[j]-p.position[j];
        ok=ok&&last.position[j]>=0&&last.position[j]<1;
        error=Math.max(error,Math.abs(q-Math.round(q)));
      }
    }
    exact('A '+arm+': IDs, weights, v, periodic box and OFF',ok&&log.candidates===0&&log.draws===0);
    check('A '+arm+': analytic endpoint [m]','positionAbs',error);
    const initialBins=signedHistogram(start,false), finalBins=signedHistogram(gas,false);
    const actualLocal=signedHistogram(gas,true), referenceLocal=signedHistogram(ref,true);
    exact('A '+arm+': signed vx bins, global and advected local',
      same(initialBins,finalBins)&&same(actualLocal,referenceLocal));
    records['A.'+arm]={...log,initialBins,finalBins,actualLocal,referenceLocal};
  }

  // B0: conservation, scattering, and frozen small-cell enumeration.
  const u:Vec3=[2,-1,3], v:Vec3=[-1,3,3], speed=dist(u,v), sample=8192;
  const rs=createRng(stream(3)), cos:number[]=[];
  let maxPairErr=0;
  function pairError(x:Vec3,y:Vec3) {
    const dp=dist(map3(j=>u[j]+v[j]),map3(j=>x[j]+y[j]))/speed;
    const e=(p:Vec3)=>p[0]**2+p[1]**2+p[2]**2;
    return Math.max(dp,rel(e(x)+e(y),e(u)+e(v)),rel(dist(x,y),speed));
  }
  for(let i=0;i<sample;i++){
    const [x,y]=scatterElastic(u,v,rs);
    maxPairErr=Math.max(maxPairErr,pairError(x,y));
    cos.push(xyz.reduce<number>((c,j)=>c+(x[j]-y[j])*(u[j]-v[j]),0)/speed**2);
  }
  cos.sort((x,y)=>x-y);
  const iso=cos.reduce((q,z,i)=>Math.max(q,(i+1)/sample-(z+1)/2,(z+1)/2-i/sample),0);
  check('B0: scatter momentum, energy, g','conservationRel',maxPairErr);
  check('B0: uniform cos of relative angle','isotropyAbs',iso);
  const small=state([u,v,[0,0,0] as Vec3,[0,0,0] as Vec3].map((velocity,i)=>
    ({id:String(i),position:[.5,.5,.5] as Vec3,velocity,weight:n0/4})));
  const pr=createRng(stream(4)),pairRng=createRng(stream(5));
  const pair=state(small.particles.slice(0,2));
  let singleAcceptedErr:number|null=null;
  for(let i=0;i<sample;i++){
    const result=collideHardSpheres(pair,box,one,d0,h,pairRng);
    if(result.majorantRetries!==0||!ledger(result.counts)) throw Error('invalid single-pair trial');
    if(result.counts.accepted===1){
      const [x,y]=result.state.particles;
      singleAcceptedErr=pairError(x!.velocity,y!.velocity);break;
    }
  }
  check('B0: single accepted DSMC pair','conservationRel',singleAcceptedErr,
    singleAcceptedErr===null?'no single accepted event':undefined);
  let sumG=0;
  for(const [i,p] of small.particles.entries()){
    for(const q of small.particles.slice(i+1)) sumG+=dist(p.velocity,q.velocity);
  }
  const frozenRef=n0/4*Math.PI*d0*d0*sumG; // V=1 m³
  const repeats=32768, duration=.5;
  let frozenAccepted=0, frozenCandidates=0, frozenRejected=0;
  for(let i=0;i<repeats;i++){
    const c=probeHardSphereCandidates(small,box,one,d0,duration,pr);
    if(!ledger(c)) throw Error('probe counts');
    frozenAccepted+=c.accepted; frozenCandidates+=c.candidates; frozenRejected+=c.rejected;
  }
  const frozen=frozenAccepted/(repeats*duration);
  check('B0: frozen accepted pairs/s vs all i<j','frozenRateRel',rel(frozen,frozenRef));
  records.B0={sample,iso,maxPairErr,singleAcceptedErr,frozen,frozenRef,repeats,duration,
    frozenAccepted,frozenRejected,frozenCandidates,scatterSeed:rs.seed,probeSeed:pr.seed,pairSeed:pairRng.seed};

  // B1: initial conserved values determine reference for ALL endpoint snapshots.
  const B=initial(2048,stream(1));
  for(const arm of ['single','beams'] as const){
    const start=B[arm],ref=moments(start),startEnergy=energy(start);
    const off=run(start,224,null,stream(6)), on=run(start,224,d0,stream(arm==='single'?7:8));
    const cold=compareMaxwell(off.gas,ref),hot=compareMaxwell(on.gas,ref);
    const tag='B1 '+arm;
    records['B1.'+arm]={N:start.particles.length,ref,off:off.log,on:on.log,cold,hot};
    exact(tag+': count, validity, OFF velocities',ledger(on.log)&&on.log.retries===0&&
      off.gas.particles.every((p,i)=>same(p.velocity,start.particles[i]!.velocity)));
    check(tag+': conserved totals','conservationRel',
      Math.max(rel(energy(on.gas),startEnergy),dist(hot.cur.mean,ref.mean)/ref.sigma));
    const eligible=on.log.accepted>0 && on.log.retries===0;
    const reason=eligible ? undefined : 'no accepted pair or invalid majorant';
    if(arm==='single'){
      check(tag+': initial equilibrium CDF','equilibriumAbs',Math.max(...cold.gap,cold.speedGap));
      check(tag+': final equilibrium CDF','equilibriumAbs',
        eligible?Math.max(...hot.gap,hot.speedGap):null,reason);
      check(tag+': final variances','varianceRel',eligible?hot.varianceErr:null,reason);
      check(tag+': final fourth / sigma^4','kurtosisAbs',eligible?hot.fourthErr:null,reason);
    } else {
      check(tag+': vx CDF distance OFF minus ON','relaxationMin',
        eligible?cold.gap[0]-hot.gap[0]:null,reason);
      records.beamsFourthGapReduction=eligible ?
        (Math.abs(cold.cur.fourth[0]/ref.sigma**4-3)-Math.abs(hot.cur.fourth[0]/ref.sigma**4-3)) : null;
    }
  }

  // B2: one periodic homogeneous cell, fixed N. One physical factor per comparison.
  // n varied through w (not by changing the number of computational particles).
  const specs=[
    {label:'base',density:1,diam:1,thermal:1},
    {label:'n',density:2,diam:1,thermal:1},
    {label:'d',density:1,diam:1.5,thermal:1},
    {label:'T',density:1,diam:1,thermal:4},
  ];
  const u0=moments(B.single).mean;
  const rows=specs.map(({label,density,diam,thermal},i)=>{
    const g=state(B.single.particles.map(p=>({...p,weight:p.weight*density,
      velocity:thermal===1 ? p.velocity : map3(j=>u0[j]+(p.velocity[j]-u0[j])*Math.sqrt(thermal))})));
    const N=g.particles.length, n=n0*density, d=d0*diam;
    const {log}=run(g,96,d,stream(9+i));
    const pathRef=1/(Math.SQRT2*n*Math.PI*d*d);
    const rateRef=Math.sqrt(8*BOLTZMANN*thermal/(Math.PI*mass))/pathRef;
    // Finite iid Maxwell distinct-pair estimate in ONE cell, using input T.
    // Diagnostic only: neither a correction for the particular sample's
    // measured initialT nor an exact finite-run expectation conditional on it.
    const finiteRate=rateRef*(N-1)/N;
    const rate=2*log.accepted/log.sampleSeconds;
    const path=log.accepted===0 ? null : log.travelled/(2*log.accepted);
    exact('B2 '+label+': ledger and majorant',ledger(log)&&log.retries===0);
    check('B2 '+label+': participation rate vs continuum','rateRel',rel(rate,rateRef));
    check('B2 '+label+': COM free path vs continuum','pathRel',
      path===null ? null : rel(path,pathRef),path===null?'no accepted pair':undefined);
    return {label,N,n,d,thermal,initialT:moments(g).temperature,rateRef,finiteRate,
      rate,rateOverFinite:rate/finiteRate,pathRef,path,...log};
  });
  records.B2=rows;
  const base=rows[0]!;
  for(const row of rows.slice(1)) {
    const spec=specs.find(q=>q.label===row.label)!;
    const factor=spec.density*spec.diam**2;
    const known=base.rate>0 && row.rate>0, reason=known?undefined:'zero accepted count';
    check('B2 '+row.label+': rate ratio','scalingRel',
      known?rel(row.rate/base.rate,factor*Math.sqrt(spec.thermal)):null,reason,
      known?row.rate>base.rate:undefined);
    check('B2 '+row.label+': path ratio','scalingRel',
      known?rel(row.path!/base.path!,1/factor):null,reason);

  }
  return {seed,rngVersion:createRng(seed).version,checks,records};
}

export function assertKineticGasTests(tolerances:GasTolerances,seed=257){
  if(!tolerances || keys.some(k=>tolerances[k]===undefined)) throw Error('All tolerances required');
  const report=runKineticGasTests(tolerances,seed);
  const nonpass=report.checks.filter(c=>c.status!=='pass');
  if(nonpass.length) throw Error(JSON.stringify(nonpass));
  return report;
}
