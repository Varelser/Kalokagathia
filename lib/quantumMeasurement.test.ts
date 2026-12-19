// 追262 — isolated deterministic reference pairs. Call runQuantumMeasurementTests().
// Fixture sizes and seeds are for replay, not product defaults or acceptance lines.
import {
  createRandomStreams, sampleBornDisplay, sampleBranch, projectRegion, projectMode,
  projectPoint, positionBranches, positionProbabilities, ensembleDensity,
  ensembleModeProbability, normalizeWave, planeWave, runZeno, twoOutcomePOVM,
  weakPostselection, runWeakTrials,
} from "./quantumMeasurement.ts";
import type { Wave, MeasurementGrid, Branch } from "./quantumMeasurement.ts";

export type MeasurementMetric = "probability" | "frequency" | "wave" | "density"
  | "mean" | "calibrated" | "uncertainty";
export interface MeasurementTestOptions {
  tolerances?: Partial<Record<MeasurementMetric,number>>;
  trials?: number;
}
export interface MeasurementCheck {
  name: string; metric: MeasurementMetric | "structure";
  actual: number | boolean | null; expected: number | boolean;
  error: number | null; tolerance: number | null;
  status: "pass" | "fail" | "unrated" | "unavailable"; reason: string | null;
}
const metrics: MeasurementMetric[] = [
  "probability", "frequency", "wave", "density", "mean", "calibrated", "uncertainty",
];
const seeds = {
  region:0x6f68d171, mode:0x0a063a23, display:0x3cc2d3ff, zeno:0x2d339af7,
  weak:0x05aa507e, noPost:0x81c6a619, repeat:0x32da193a,
} as const;
const tau = 2*Math.PI;
function needed(branch:Branch): Wave {
  if (branch.wave===null) throw new Error("expected a nonzero branch");
  return branch.wave;
}
function maxError(a:ArrayLike<number>,b:ArrayLike<number>) {
  if(a.length!==b.length) throw new Error("diagnostic size mismatch");
  let e=0;
  for(let j=0;j<a.length;j++)e=Math.max(e,Math.abs(a[j]!-b[j]!));
  return e;
}
function fieldError(a:Wave,b:Wave) {
  return Math.max(maxError(a.re,b.re),maxError(a.im,b.im));
}
function superposition(g:MeasurementGrid,u:Wave,v:Wave,c:number,d:number,phase=0):Wave {
  const re=new Float64Array(g.size), im=new Float64Array(g.size);
  for(let j=0;j<g.size;j++) {
    re[j]=c*u.re[j]!+d*(Math.cos(phase)*v.re[j]!-Math.sin(phase)*v.im[j]!);
    im[j]=c*u.im[j]!+d*(Math.sin(phase)*v.re[j]!+Math.cos(phase)*v.im[j]!);
  }
  return normalizeWave(g,{re,im});
}

// Reference free propagator on EVERY grid mode. Direct spectral kernel, not the
// analytic Zeno probability. This tests a genuine complex update before each
// projection without assuming any unprovided API or implementation of #299.
function directFree(g:MeasurementGrid,interval:number) {
  const n=g.size, r=new Float64Array(n), s=new Float64Array(n);
  for(let j=0;j<n;j++)for(let k=0;k<n;k++){
    const mode=k<n/2?k:k-n;
    const arg=tau*mode*j/n-interval*(tau*mode/g.length)**2/2;
    r[j]=r[j]!+Math.cos(arg)/n;
    s[j]=s[j]!+Math.sin(arg)/n;
  }
  return (w:Wave,dt:number):Wave=>{
    if(dt!==interval)throw new Error("unexpected evolution interval");
    const re=new Float64Array(n),im=new Float64Array(n);
    for(let j=0;j<n;j++)for(let k=0;k<n;k++){
      const l=(j+n-k)%n;
      re[j]=re[j]!+r[l]!*w.re[k]!-s[l]!*w.im[k]!;
      im[j]=im[j]!+s[l]!*w.re[k]!+r[l]!*w.im[k]!;
    }
    return {re,im};
  };
}

export function runQuantumMeasurementTests(
  {tolerances={},trials=4096}:MeasurementTestOptions={},
) {
  if(!Number.isSafeInteger(trials)||trials<1)throw new RangeError("trials must be a positive integer");
  for(const [key,value] of Object.entries(tolerances)){
    if(!metrics.includes(key as MeasurementMetric)||!Number.isFinite(value)||value<0)
      throw new RangeError("invalid absolute tolerance: "+key);
  }
  const checks:MeasurementCheck[]=[];
  function compare(name:string,metric:MeasurementMetric,actual:number|null,expected:number,
                   reason="missing observation") {
    if(!Number.isFinite(expected)||(actual!==null&&!Number.isFinite(actual)))
      throw new RangeError("non-finite result: "+name);
    const error=actual===null?null:Math.abs(actual-expected);
    const tolerance=tolerances[metric]??null;
    checks.push({name,metric,actual,expected,error,tolerance,
      status:error===null?"unavailable":tolerance===null?"unrated":error<=tolerance?"pass":"fail",
      reason:error===null?reason:tolerance===null?"tolerance not supplied":null});
  }
  function invariant(name:string,actual:boolean){
    checks.push({name,metric:"structure",actual,expected:true,error:null,tolerance:null,
      status:actual?"pass":"fail",reason:null});
  }

  const g={size:16,length:4,origin:0}, n=g.size, dx=g.length/n;
  const u=planeWave(g,0),v=planeWave(g,1);
  const initial=superposition(g,u,v,1,1);
  const half={start:0,end:g.length/2};
  const asymmetric={re:new Float64Array(n),im:new Float64Array(n)};
  // Amplitudes 1 and 2i, not normalized: probabilities 1/5 and 4/5.
  asymmetric.re.fill(1,0,n/2);
  asymmetric.im.fill(2,n/2);
  const pRegion=projectRegion(g,asymmetric,half);
  compare("region.left","probability",pRegion[0].p,1/5);
  compare("region.right","probability",pRegion[1].p,4/5);
  compare("region.keepImaginary","wave",needed(pRegion[1]).im[n-1]!,1/Math.sqrt(g.length/2));
  compare("region.pointAtCut","probability",projectPoint(g,asymmetric,n/2)[0].p,8/(5*n));
  compare("region.binWeight","probability",positionProbabilities(g,asymmetric)[0]!,2/(5*n));
  const missing=projectRegion(g,needed(pRegion[0]),half)[1];
  invariant("region.zeroHasNoState",missing.p===0&&missing.wave===null);
  const vacant=Array.from(positionBranches(g,needed(pRegion[0]))).slice(n/2);
  invariant("position.zeroHasNoState",vacant.length===n/2&&vacant.every(b=>b.p===0&&b.wave===null));
  invariant("mode.exactComplementEmpty",projectMode(g,u,u)[1].wave===null);

  const phase=Math.PI/3, phi=-Math.PI/4;
  const evolveQuarter=directFree(g,Math.PI/(tau/g.length)**2);
  const moved=evolveQuarter(superposition(g,u,v,1,1,phase),Math.PI/(tau/g.length)**2);
  const target=superposition(g,u,v,1,1,phi);
  const pMode=projectMode(g,moved,target);
  const modeReference=(1+Math.cos(phase-Math.PI/2-phi))/2;
  compare("phase.probability","probability",pMode[0].p,modeReference);
  for (const branch of pMode) {
    const repeated=projectMode(g,needed(branch),target);
    compare("repeat.mode."+branch.outcome,"probability",repeated[branch.outcome===1?0:1].p,1);
  }
  function frequency(label:string,pair:readonly Branch<number>[],seed:number) {
    let streams=createRandomStreams(seed), yes=0;
    for(let shot=0;shot<trials;shot++){
      // Re-prepare the initial distribution; do not feed back last shot's output.
      const r=sampleBranch(pair,streams);
      streams=r.streams;
      if(r.branch.outcome===1)yes++;
    }
    const p=pair[0]!.p;
    compare(label+".frequency","frequency",yes/trials,p);
    return {seed,trials,yes,p,frequency:yes/trials,standardError:Math.sqrt(p*(1-p)/trials)};
  }
  const born=[frequency("asymmetric",pRegion,seeds.region),frequency("mode",pMode,seeds.mode)];
  let repeatedStreams=createRandomStreams(seeds.repeat), mismatches=0;
  for(let j=0;j<trials;j++){
    const first=sampleBranch(pRegion,repeatedStreams);
    const second=sampleBranch(projectRegion(g,needed(first.branch),half),first.streams);
    if(first.branch.outcome!==second.branch.outcome)mismatches++;
    repeatedStreams=second.streams;
  }
  invariant("repeat.physicalSameOutcome",mismatches===0);

  // Read-only display, coarse Lüders and all-sites measurement have the same
  // left/right frequencies but different subsequent uniform-mode statistics.
  const saved={re:u.re.slice(),im:u.im.slice()};
  const streams0=createRandomStreams(seeds.display);
  const shown=sampleBornDisplay(g,u,trials,streams0);
  let leftHits=0;
  for(const j of shown.indices)if(j<n/2)leftHits++;
  compare("display.leftFrequency","frequency",leftHits/trials,0.5);
  invariant("display.noFieldWrite",fieldError(u,saved)===0);
  const before=sampleBranch(pRegion,createRandomStreams(seeds.display));
  const after=sampleBranch(pRegion,shown.streams);
  const later=sampleBornDisplay(g,u,trials,before.streams);
  invariant("measurement.noDisplayConsumption",maxError(later.indices,shown.indices)===0);
  invariant("display.noPhysicalConsumption",before.branch.outcome===after.branch.outcome &&
    JSON.stringify(later.streams)===JSON.stringify(after.streams));
  const coarse=projectRegion(g,u,half),fine=Array.from(positionBranches(g,u));
  compare("display.reproject","probability",projectMode(g,u,saved)[0].p,1);
  compare("coarse.reproject","probability",ensembleModeProbability(g,coarse,saved),0.5);
  compare("fine.reproject","probability",ensembleModeProbability(g,fine,saved),1/n);
  compare("coarse.left","probability",coarse[0].p,0.5);
  compare("fine.left","probability",fine.filter(b=>b.outcome<n/2).reduce((s,b)=>s+b.p,0),0.5);
  compare("coarse.noLostWeightRedistribution","probability",ensembleModeProbability(g,[coarse[0]],saved),0.25);
  const dephased=ensembleDensity(g,projectMode(g,initial,u));
  compare("unread.noInterference","density",maxError(dephased,new Float64Array(n).fill(1/g.length)),0);

  // N includes the terminal test. Continued histories and first failure have
  // different denominators: after the first miss, survival cannot be regained.
  const T=Math.PI/((tau/g.length)**2/2);
  const zeno=[1,2,4,8,16].map(count=>{
    const dt=T/count, steps=Array<number>(count).fill(dt), free=directFree(g,dt);
    const run=runZeno(g,initial,initial,steps,free);
    const p=count===1?0:Math.cos(Math.PI/(2*count))**2;
    const expected=count===1?0:count===2?0.25:p**count;
    compare("zeno."+count+".survival","probability",run.survival,expected);
    const failure=Array.from({length:count},(_,j)=>p**j*(1-p));
    compare("zeno."+count+".firstFailure","probability",maxError(run.firstFailure,failure),0);
    compare("zeno."+count+".conditional","probability",maxError(run.conditional,steps.map(()=>p)),0);
    compare("zeno."+count+".closure","probability",run.firstFailure.reduce((s,x)=>s+x,run.survival),1);
    return {count,T,expected,survival:run.survival,firstFailure:run.firstFailure};
  });
  const dt=T/2, free=directFree(g,dt);
  const midpoint=free(initial,dt);
  const continued=projectMode(g,midpoint,initial).map(b=>({
    ...b,wave:b.wave===null?null:free(b.wave,dt),
  }));
  compare("zeno.continuedEndpoint","probability",ensembleModeProbability(g,continued,initial),0.5);
  sampleBornDisplay(g,midpoint,trials,createRandomStreams(seeds.display));
  compare("zeno.displayOnlyEndpoint","probability",projectMode(g,free(midpoint,dt),initial)[0].p,0);
  let zs=createRandomStreams(seeds.zeno),survivors=0;
  for(let j=0;j<trials;j++){
    const shot=runZeno(g,initial,initial,[dt,dt],free,zs).sampled;
    if(!shot)throw new Error("expected Zeno sample");
    if(shot.survived)survivors++;
    zs=shot.streams;
  }
  compare("zeno.frequency","frequency",survivors/trials,0.25);

  // Equal effects, different instruments: conditional position fringes change
  // sign, whereas plus and minus populations are equal across instruments.
  for(const eta of [0,0.25,0.8,1]) {
    const M=twoOutcomePOVM(g,initial,u,eta,"M"), K=twoOutcomePOVM(g,initial,u,eta,"K");
    const biased=twoOutcomePOVM(g,superposition(g,u,v,2,1),u,eta,"M");
    for(const index of [0,1] as const){
      const r=index===0?1:-1;
      const prefix="povm."+eta+"."+r;
      compare(prefix+".sameP","probability",M[index].p,K[index].p);
      compare(prefix+".balanced","probability",M[index].p,0.5);
      compare(prefix+".biased","probability",biased[index].p,(1+r*eta*3/5)/2);
      for(const [instrument,pair] of [["M",M],["K",K]] as const){
        const out=needed(pair[index]);
        const actual=Float64Array.from(out.re,(x,j)=>x*x+out.im[j]!**2);
        const expected=Float64Array.from(out.re,(_,j)=>
          (1+(instrument==="M"?1:-1)*Math.sqrt(1-eta*eta)*Math.cos(tau*j/n))/g.length);
        compare(prefix+"."+instrument+".fringe","density",maxError(actual,expected),0);
        compare(prefix+"."+instrument+".u","probability",projectMode(g,out,u)[0].p,(1+r*eta)/2);
        compare(prefix+"."+instrument+".norm","probability",actual.reduce((s,p)=>s+p*dx,0),1);
      }
    }
  }
  const exactEmpty=twoOutcomePOVM(g,u,u,1,"M")[1];
  invariant("povm.exactZeroNoState",exactEmpty.p===0&&exactEmpty.wave===null);

  const post=superposition(g,u,v,2,-1), alt=superposition(g,u,v,2,1);
  compare("weak.noMeterSuccess","probability",projectMode(g,initial,post)[0].p,1/10);
  const weak=[1,0.5,0.125,1/1024,0].map(eta=>{
    const main=weakPostselection(g,initial,u,post,eta);
    const opposite=weakPostselection(g,initial,u,alt,eta);
    const c=Math.sqrt(1-eta*eta);
    for (const [label,obs,denom] of [["main",main,5-4*c],["opposite",opposite,5+4*c]] as const) {
      const prefix="weak."+label+"."+eta;
      compare(prefix+".success","probability",obs.postProbability,denom/10);
      compare(prefix+".mean","mean",obs.conditionalMean,3*eta/denom);
      compare(prefix+".all","mean",obs.unconditionalMean,0);
      if(eta===0)invariant(prefix+".noDivision",obs.calibratedMean===null);
      else compare(prefix+".calibrated","calibrated",obs.calibratedMean,3/denom);
    }
    return {eta,main,opposite};
  });
  const positive=weak.filter(row=>row.eta>0);
  invariant("weak.tendsToThree",positive.every((row,j)=>j===0||
    Math.abs(row.main.calibratedMean!-3)<Math.abs(positive[j-1]!.main.calibratedMean!-3)));
  const weakEta=0.5;
  const sample=runWeakTrials(g,initial,u,post,weakEta,trials,createRandomStreams(seeds.weak));
  invariant("weak.correctDenominators",sample.plus+sample.minus===trials &&
    sample.postPlus+sample.postMinus===sample.postselected && sample.postselected+sample.rejected===trials);
  const denom=5-4*Math.sqrt(1-weakEta**2);
  compare("weak.sampleSuccess","frequency",sample.postselected/trials,denom/10);
  compare("weak.sampleOverall","frequency",sample.plus/trials,0.5);
  compare("weak.sampleCalibrated","calibrated",sample.calibratedMean,3/denom,"no successful postselection");
  const accepted=sample.postselected;
  if(accepted>=2){
    const m=(sample.postPlus-sample.postMinus)/accepted;
    compare("weak.sampleSE","uncertainty",sample.standardError,
      Math.sqrt(Math.max(0,1-m*m)/(accepted-1))/weakEta);
  }else invariant("weak.SEUnavailable",sample.standardError===null);
  const impossible=runWeakTrials(g,u,u,needed(projectPoint(g,u,0)[1]),0,trials,createRandomStreams(seeds.noPost));
  invariant("weak.zeroEtaUncalibrated",impossible.calibratedMean===null);
  const onlyFirst=needed(projectPoint(g,u,0)[0]), onlyLast=needed(projectPoint(g,u,n-1)[0]);
  const noPost=runWeakTrials(g,onlyFirst,onlyFirst,onlyLast,0.5,trials,createRandomStreams(seeds.noPost));
  invariant("weak.noSuccess",noPost.postselected===0&&noPost.conditionalMean===null&&
    noPost.calibratedMean===null&&noPost.standardError===null);
  return {checks,diagnostics:{seeds:{...seeds},trials,grid:g,born,display:{count:trials,leftHits},
    zeno,zenoSample:{survivors,trials,standardError:Math.sqrt(0.25*0.75/trials)},weak,
    weakSample:sample,weakNoSuccess:noPost}};
}
