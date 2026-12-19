// 追261 · isolated deterministic tests. No Born draws, renderer or product I/O.
// Fixtures set experimental conditions, not acceptance thresholds. ħ=m=1.
import {
  advanceScattering, barrierPotential, createScatteringState, doubleBarrierTransmission,
  gaussianPacket, momentumAverageTransmission, readScattering, rectangularTransmission,
  resonancePeak, selectReadWindow, stationaryGridScattering, stepScattering,
} from "./quantumScattering.ts";
import type { ScatteringGrid, ScatteringWave, ScatteringRead } from "./quantumScattering.ts";

export type ScatteringMetric = "stationary" | "transmission" | "spectrum" | "probability"
  | "residual" | "energy" | "width" | "potential" | "wave";
export interface ScatteringTestOptions {
  tolerances?: Partial<Record<ScatteringMetric, number>>;
  /** Optional observation gate; no implicit clearance or error threshold. */
  window?: {
    freeLeftMax:number; maxU:number; maxGuard:number; maxA:number;
    maxResidual:number; holdTime:number; maxSampleGap:number;
  };
}
export interface ScatteringCheck {
  name:string; metric:ScatteringMetric|"structure"; actual:number|boolean|null;
  expected:number|boolean; error:number|null; tolerance:number|null;
  status:"pass"|"fail"|"unrated"|"unavailable"; reason:string|null;
}

const pi = Math.PI;
const metrics: ScatteringMetric[] = [
  "stationary","transmission","spectrum","probability","residual","energy","width","potential","wave",
];

// Independent continuum oracle: transport (ψ,ψ') through each slab. Modest
// fixture widths avoid cancellation/overflow in these unscaled real matrices.
type Mat = [number,number,number,number];
function product([a,b,c,d]:Mat,[e,f,g,h]:Mat):Mat {
  return [a*e+b*g,a*f+b*h,c*e+d*g,c*f+d*h];
}
function layer(E:number,V:number,w:number):Mat {
  const z = 2*(E-V), q = Math.sqrt(Math.abs(z));
  const c = z < 0 ? Math.cosh(q*w) : Math.cos(q*w);
  const s = q === 0 ? w : (z < 0 ? Math.sinh(q*w) : Math.sin(q*w))/q;
  return [c,s,-z*s,c];
}
function continuum(E:number,V:number,w:number,gap?:number) {
  const k = Math.sqrt(2*E), m = layer(E,V,w);
  const [a,b,c,d] = gap === undefined ? m : product(m,product(layer(E,0,gap),m));
  return 4/((a+d)**2+(c/k-k*b)**2);
}

// Positive spectrum only, denominator = entire input via Parseval. This
// direct DFT uses neither the implementation's FFT nor its transfer formula.
function directAverage(g:ScatteringGrid,w:ScatteringWave,height:number,width:number) {
  let sum = 0, weight = 0, below = 0, over = 0;
  for (let j=0;j<g.size;j++) sum += w.re[j]!**2+w.im[j]!**2;
  for (let bin=1;bin<g.size/2;bin++) {
    let re=0, im=0;
    for (let j=0;j<g.size;j++) {
      const angle = 2*pi*bin*j/g.size, c=Math.cos(angle), s=Math.sin(angle);
      re += w.re[j]!*c+w.im[j]!*s;
      im += w.im[j]!*c-w.re[j]!*s;
    }
    const E = 0.5*(2*pi*bin/g.length)**2;
    const p = (re*re+im*im)/(g.size*sum);
    weight += p;
    const contribution = p*continuum(E,height,width);
    if (E<height) below+=contribution; else over+=contribution;
  }
  return {weight,below,atOrAbove:over,total:below+over};
}

export function runQuantumScatteringTests(
  {tolerances={},window}:ScatteringTestOptions={},
) {
  for (const [key,value] of Object.entries(tolerances)) {
    if (!metrics.includes(key as ScatteringMetric) || !Number.isFinite(value) || value<0)
      throw new RangeError("invalid absolute tolerance: "+key);
  }
  if (window) {
    const {freeLeftMax,maxU,maxGuard,maxA,maxResidual,holdTime,maxSampleGap}=window;
    if (![freeLeftMax,maxU,maxGuard,maxA,maxResidual,holdTime,maxSampleGap].every(
      value=>Number.isFinite(value) && value>=0) || freeLeftMax>=1 || maxSampleGap===0)
      throw new RangeError("invalid observation conditions");
  }
  const checks:ScatteringCheck[] = [];
  function measure(name:string,metric:ScatteringMetric,actual:number|null,expected:number,reason="unresolved") {
    if(!Number.isFinite(expected) || (actual!==null && !Number.isFinite(actual)))
      throw new RangeError("non-finite test datum: "+name);
    const error = actual===null ? null : Math.abs(actual-expected), tolerance=tolerances[metric]??null;
    checks.push({name,metric,actual,expected,error,tolerance,
      status:error===null?"unavailable":tolerance===null?"unrated":error<=tolerance?"pass":"fail",
      reason:error===null?reason:tolerance===null?"tolerance not supplied":null});
  }
  function invariant(name:string,actual:boolean) {
    checks.push({name,metric:"structure",actual,expected:true,error:null,tolerance:null,
      status:actual?"pass":"fail",reason:null});
  }

  // Single stationary barrier: thin/thick, below/at/above and limiting cases.
  for (const height of [1,3]) for (const width of [0.75,1.5]) {
    for (const E of [height/2,height,1.5*height,height+0.5*(pi/width)**2]) {
      measure("square."+[height,width,E].join("."),"stationary",
        rectangularTransmission(E,height,width),continuum(E,height,width));
    }
    measure("square.threshold."+height+"."+width,"stationary",
      rectangularTransmission(height,height,width),1/(1+height*width*width/2));
    measure("square.halfHeight."+height+"."+width,"stationary",
      rectangularTransmission(height/2,height,width),1/Math.cosh(width*Math.sqrt(height))**2);
  }
  measure("square.zeroEnergy","stationary",rectangularTransmission(0,1,1),0);
  measure("square.free","stationary",rectangularTransmission(1,0,1),1);

  const grid={origin:-64,length:128,size:1024};
  const cuts={left:-2,right:2,guardWidth:8};
  const height=3, width=1.5, dt=1/64, steps=32;
  const rect=barrierPotential(grid,{kind:"rectangular",center:0,width,height});
  const zero=new Float64Array(grid.size), dx=grid.length/grid.size;
  const smooth=barrierPotential(grid,{kind:"gaussian",center:0,height,sigma:1});
  measure("gaussian.peak","potential",smooth[grid.size/2]!,height);
  measure("gaussian.width","potential",smooth[grid.size/2+1/dx]!,height*Math.exp(-0.5));
  measure("square.area","potential",rect.reduce((a,b)=>a+b,0)*dx,height*width);
  invariant("square.halfOpen",rect[grid.size/2-width/(2*dx)]===height && rect[grid.size/2+width/(2*dx)]===0);

  // Distinct spectral weights reveal wrong sign, velocity weighting or
  // conditioning all mass on the forward bins. Amplitudes 1:2:3:4:5.
  const small={size:16,length:2*pi}, mix={re:new Float64Array(16),im:new Float64Array(16)};
  for(let j=0;j<small.size;j++) for(const [m,c] of [[0,1],[1,2],[2,3],[-1,4],[-8,5]] as const){
    const phase=2*pi*m*j/small.size;
    mix.re[j]=mix.re[j]!+c*Math.cos(phase); mix.im[j]=mix.im[j]!+c*Math.sin(phase);
  }
  const spectrum=momentumAverageTransmission(small,mix,E=>E/(1+E));
  const weighted=4/3+9*2/3;
  measure("signed.total","spectrum",spectrum.total,weighted/55);
  measure("signed.forwardConditional","spectrum",spectrum.conditionalForward,weighted/13);
  measure("signed.forward","spectrum",spectrum.forwardMass,13/55);
  measure("signed.backward","spectrum",spectrum.backwardMass,16/55);
  measure("signed.zero","spectrum",spectrum.zeroMass,1/55);
  measure("signed.nyquist","spectrum",spectrum.nyquistMass,25/55);

  // Matched free arm: an initially tiny U is not evidence of separation.
  // Sample every 1/2 time unit, up to a preselected time; retain all rows.
  function packet(label:string,k:number,sigma:number,stop:number) {
    const w=gaussianPacket(grid,{center:-16,sigma,k});
    const spectrum=momentumAverageTransmission(grid,w,E=>rectangularTransmission(E,height,width));
    const oracle=directAverage(grid,w,height,width);
    measure(label+".DFT.average","spectrum",spectrum.total,oracle.total);
    measure(label+".DFT.forward","spectrum",spectrum.forwardMass,oracle.weight);
    let state=createScatteringState(grid,w), free=createScatteringState(grid,w);
    const rows:ScatteringRead[]=[], freeRows:ScatteringRead[]=[];
    for(let n=0;n<=stop/(dt*steps);n++) {
      if (n>0) {
        state=advanceScattering(grid,state,rect,dt,steps);
        // Free spectral evolution is exact for each discrete Fourier mode.
        free=stepScattering(grid,free,zero,dt*steps);
      }
      rows.push(readScattering(grid,state,cuts));
      freeRows.push(readScattering(grid,free,cuts));
    }
    const end=rows[rows.length-1]!;
    const centre=rectangularTransmission(k*k/2,height,width);
    measure(label+".maxClosureError","residual",
      Math.max(...rows.map(r=>Math.abs(r.R+r.T+r.U+r.A-1))),0);
    measure(label+".zeroAbsorption","probability",end.A,0);
    // Raw snapshot is diagnostic only. Without the explicit read policy,
    // never rate a formal transmission or equate a pre-impact R to reflection.
    const rawDelta=end.T-oracle.total;
    let gated:ReturnType<typeof selectReadWindow>|null=null;
    let selected:ScatteringRead|null=null;
    let reason:string|null="observation window not supplied";
    let clearTime:number|null=null;
    if(window) {
      const {freeLeftMax,...settings}=window;
      reason="free packet has not cleared the interaction region";
      // Do not reopen a contaminated control even if its guard later empties.
      let previous=0;
      for (const r of freeRows) {
        if(r.time-previous>settings.maxSampleGap){reason="free sampling gap";break;}
        if(r.leftGuard>settings.maxGuard || r.rightGuard>settings.maxGuard){reason="free boundary cutoff";break;}
        if(r.A>settings.maxA || Math.abs(r.residual)>settings.maxResidual){reason="free probability ledger";break;}
        if(r.time>0 && r.R+r.U<=freeLeftMax){clearTime=r.time;break;}
        previous=r.time;
      }
      if (clearTime!==null) {
        gated=selectReadWindow(rows,{...settings,notBefore:clearTime});
        const endTime=gated.endTime;
        selected=gated.status==="ready" ? rows.find(r=>r.time===endTime)??null : null;
        reason=selected?null:gated.reason??"read gate unavailable";
      }
      measure(label+".separated.T","transmission",selected?.T??null,oracle.total,reason??"unavailable");
    }
    return {label,k,sigma,incidentEnergy:k*k/2,planeWaveT:centre,initialSpectrum:spectrum,
      oracle,rawDelta,rows,freeRows,clearTime,gated,selected,reason};
  }
  const packets=[packet("below",2,3,20),packet("broaderMomentum",2,2,20),packet("above",3,3,14)];

  // CAP oracle. Periodic free evolution at L²/π is exactly the identity
  // for every discrete mode. Attenuation exp(-W dt) over both halves
  // therefore removes 1-exp(-2 W dt) of the initial local probability.
  // The input norm deliberately differs from one. This is a ledger test,
  // not evidence that this absorber is reflectionless in a physical run.
  const capGrid={origin:-4,size:16,length:8}, capTime=capGrid.length**2/pi;
  const absorber={left:new Float64Array(16),right:new Float64Array(16)};
  absorber.left.fill(1/capTime,0,2); absorber.right.fill(2/capTime,14);
  const initial=createScatteringState(capGrid,{re:new Float64Array(16).fill(2),im:new Float64Array(16)});
  const cap=stepScattering(capGrid,initial,new Float64Array(16),capTime,absorber);
  const capRow=readScattering(capGrid,cap,{left:-1,right:1,guardWidth:1});
  measure("CAP.left","probability",capRow.Aleft,(1-Math.exp(-2))/8);
  measure("CAP.right","probability",capRow.Aright,(1-Math.exp(-4))/8);
  measure("CAP.leftMass","probability",capRow.R,(4+2*Math.exp(-2))/16);
  measure("CAP.rightMass","probability",capRow.T,(4+2*Math.exp(-4))/16);
  measure("CAP.unresolved","probability",capRow.U,0.25);
  measure("CAP.closure","residual",capRow.R+capRow.T+capRow.U+capRow.A,1);
  measure("CAP.field","wave",cap.wave.re[0]!,2*Math.exp(-1));
  invariant("CAP.inputUnchanged",initial.time===0 && initial.absorbedLeft===0 && initial.wave.re[0]===2);
  invariant("CAP.notOneMinusR",capRow.T<1-capRow.R);

  // Synthetic gate cases with exact masses: early, separated, contaminated.
  const config={notBefore:2,maxU:0,maxGuard:0,maxResidual:0,maxA:0,holdTime:1,maxSampleGap:1};
  const timeline=[0,1,2,3,4].map(time=>({time,R:time<2?1:0.5,T:time<2?0:0.5,U:0,A:0,
    Aleft:0,Aright:0,closure:1,residual:0,leftGuard:0,rightGuard:0}));
  const ready=selectReadWindow(timeline,config);
  invariant("gate.notAtZero",selectReadWindow(timeline.slice(0,2),config).status==="unavailable");
  invariant("gate.hold",ready.status==="ready" && ready.startTime===2 && ready.endTime===3);
  invariant("gate.boundarySticky",selectReadWindow(timeline.map(r=>r.time===1?
    {...r,leftGuard:0.25}:r),config).status==="unavailable");
  invariant("gate.exclusiveDeadline",selectReadWindow(timeline,{...config,boundaryArrivalTime:3}).status==="unavailable");

  // Double slab: at V=2E*, k=κ and gap*k=π/2, M_barrier M_gap
  // M_barrier = M_gap. The perfect-transmission root is known in advance.
  // Peak widths come from independent bisection, not sampled maxima supplied
  // to the solver. Stationary open leads are distinct from packet propagation.
  const eStar=pi*pi/8, vStar=2*eStar;
  const sg={origin:-4,size:1024,length:8};
  const pair=barrierPotential(sg,{kind:"double",center:0,width:1,gap:1,height:vStar});
  const energies=Array.from({length:401},(_,j)=>eStar*(1+(j-200)/800));
  const spectrumT=energies.map(E=>doubleBarrierTransmission(E,vStar,1,1));
  const gridScan=energies.map(E=>stationaryGridScattering(sg,pair,E));
  const peak=resonancePeak(energies,spectrumT);
  const gridPeak=resonancePeak(energies,gridScan.map(r=>r.T));
  const exact=(E:number)=>continuum(E,vStar,1,1);
  function halfHeight(outer:number) {
    let inner=eStar;
    if(exact(outer)>=0.5) throw new RangeError("unbracketed analytic control");
    for(let n=0;n<60;n++){
      const mid=(outer+inner)/2;
      if(exact(mid)<0.5) outer=mid; else inner=mid;
    }
    return (outer+inner)/2;
  }
  const exactWidth=halfHeight(energies[energies.length-1]!)-halfHeight(energies[0]!);
  measure("resonance.transferCurve","stationary",Math.max(...energies.map((E,j)=>Math.abs(spectrumT[j]!-exact(E)))),0);
  for(const [label,result] of [["analytic",peak],["grid",gridPeak]] as const){
    measure(label+".peak.energy","energy",result?.energy??null,eStar);
    measure(label+".peak.T",label==="grid"?"transmission":"stationary",result?.transmission??null,1);
    measure(label+".peak.fwhm","width",result?.halfMaximumWidth??null,exactWidth,"missing peak or half-height crossing");
  }
  measure("grid.peak.R","transmission",gridPeak?gridScan[gridPeak.index]!.R:null,0);
  measure("grid.maxClosureError","residual",Math.max(...gridScan.map(r=>Math.abs(r.R+r.T-1))),0);
  invariant("resonance.noEdgePeak",resonancePeak([1,2,3],[0,0.5,1])===null);
  invariant("resonance.noClippedWidth",resonancePeak([1,2,3],[0.8,1,0.8])?.halfMaximumWidth===null);
  return {checks,diagnostics:{grid,dt,steps,cuts,height,width,packets,capRow,
    resonance:{grid:sg,energies,spectrumT,gridScan,peak,gridPeak,exactWidth,eStar,vStar}}};
}
