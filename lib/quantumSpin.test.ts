/** Deterministic analytic fixtures, not product settings or acceptance criteria.
 * No Monte Carlo: all measurements use the simulated fields, not display points.
 * Run runQuantumSpinTests() to inspect raw errors. Supply absolute tolerances
 * in the units of the metrics below for a local rehearsal. Never skip missing data.
 */
import {
  advanceSpin, gaussianPacket, planeWave, productSpinor, readPolarization,
  runGradientPulse, spinAxisProbabilities, spinBranchMoments, spinNorm2, stepSpin,
  type SpinGrid, type Spinor, type SpinVector, type Wave
} from './quantumSpin.ts';

const metrics = [
  "wave", "norm", "density", "probability", "polarization", "frequency",
  "energy", "centroid", "momentum", "variance", "order"
] as const;
export type SpinMetric = typeof metrics[number];
export interface SpinTestOptions { tolerances?: Partial<Record<SpinMetric, number>> }
export interface SpinCheck {
  name: string; metric: SpinMetric | "structure";
  actual: number | boolean | null; expected: number | boolean;
  error: number | null; tolerance: number | null;
  status: "unrated" | "pass" | "fail" | "unavailable"; reason: string | null;
}
export interface SpinTestReport { checks: SpinCheck[]; diagnostics: Record<string, unknown> }

const pi = Math.PI;
type Pair = readonly [number, number];
function empty(n: number): Wave { return {re: new Float64Array(n), im: new Float64Array(n)}; }
function times(w: Wave, a: number, b = 0): Wave {
  return {
    re: w.re.map((x, i) => a*x - b*w.im[i]!),
    im: w.im.map((y, i) => a*y + b*w.re[i]!)
  };
}
function waveError(a: Wave, b: Wave): number {
  let m = 0;
  for (let j=0; j<a.re.length; j++)
    m = Math.max(m, Math.hypot(a.re[j]!-b.re[j]!, a.im[j]!-b.im[j]!));
  return m;
}
function angleChange([r,i]: Pair, [s,j]: Pair): number {
  return Math.atan2(r*j-i*s, r*s+i*j);
}

// Independent complex scalar X/2-K-X/2 reference. No production FFT, spin
// exponential, normalization or global phase fitting is used on this path.
function dft(w: Wave, inverse: boolean): Wave {
  const n = w.re.length, out = empty(n), scale = inverse ? 1/n : 1;
  for (let j=0; j<n; j++) {
    let r=0, i=0;
    for (let l=0; l<n; l++) {
      const ph=(inverse ? 1 : -1)*2*pi*l*j/n, c=Math.cos(ph), s=Math.sin(ph);
      r += c*w.re[l]!-s*w.im[l]!;
      i += s*w.re[l]!+c*w.im[l]!;
    }
    out.re[j]=r*scale; out.im[j]=i*scale;
  }
  return out;
}
function scalarReference(g: SpinGrid, w: Wave, V: Float64Array, hbar: number, m: number,
                         dt: number, steps: number): Wave {
  const phase = (v: Wave, phi: (j:number)=>number): Wave => {
    const out = empty(g.size);
    for (let j=0;j<g.size;j++) {
      const p=phi(j), c=Math.cos(p), s=Math.sin(p);
      out.re[j]=c*v.re[j]!-s*v.im[j]!; out.im[j]=s*v.re[j]!+c*v.im[j]!;
    }
    return out;
  };
  const halfV = (j:number) => -V[j]!*dt/(2*hbar);
  const kinetic = (j:number) => -dt*hbar*(2*pi*(j<g.size/2 ? j : j-g.size)/g.length)**2/(2*m);
  let out = w;
  for (let s=0;s<steps;s++)
    out = phase(dft(phase(dft(phase(out,halfV),false),kinetic),true),halfV);
  return out;
}

// Project simulated spinor onto e^(ikx)/sqrt(L), independently of production FFT.
function planeProjection(g:SpinGrid, w:Wave, k:number): Pair {
  let re=0, im=0;
  for(let j=0;j<g.size;j++){
    const p=k*((g.origin??0)+j*g.length/g.size), c=Math.cos(p), s=Math.sin(p);
    re+=c*w.re[j]!+s*w.im[j]!; im+=c*w.im[j]!-s*w.re[j]!;
  }
  return [re*Math.sqrt(g.length)/g.size, im*Math.sqrt(g.length)/g.size];
}
function eigenSignal(g: SpinGrid, s: Spinor, k:number, nx:number, ny:number) {
  const [u,v]=planeProjection(g,s.up,k), [w,z]=planeProjection(g,s.down,k);
  const a=nx*w+ny*z, b=nx*z-ny*w; // (nx - i ny) times down
  const plus=((u+a)**2+(v+b)**2)/2, minus=((u-a)**2+(v-b)**2)/2;
  const relative:Pair=[(u*u+v*v-a*a-b*b)/2,u*b-v*a]; // conj(c_minus) c_plus
  return {plus,minus,relative};
}

export function runQuantumSpinTests(options:SpinTestOptions={}): SpinTestReport {
  const t = options.tolerances ?? {};
  for (const [key,val] of Object.entries(t))
    if (!metrics.includes(key as SpinMetric) || !(Number.isFinite(val) && val >= 0))
      throw new RangeError("Expected a known metric and finite nonnegative tolerance: "+key);
  const checks:SpinCheck[]=[], diagnostics:Record<string,unknown>={};
  function eq(name:string, metric:SpinMetric, actual:number|null|undefined, expected:number,
              reason="missing or nonfinite observation") {
    const tol=t[metric]??null;
    const value=actual!=null && Number.isFinite(actual) ? actual : null;
    const error=value===null ? null : Math.abs(value-expected);
    checks.push({name,metric,actual:value,expected,error,tolerance:tol,
      status:error===null?"unavailable":tol===null?"unrated":error<=tol?"pass":"fail",
      reason:error===null?reason:null});
  }
  function structural(name:string, actual:boolean) {
    checks.push({name,metric:"structure",actual,expected:true,error:null,tolerance:null,
      status:actual?"pass":"fail",reason:null});
  }
  function vector(id:string, actual:SpinVector, expected:SpinVector) {
    for (const j of [0,1,2] as const) eq(id+"."+"xyz"[j],"polarization",actual[j],expected[j]);
  }
  {
    const g={size:32,length:16,origin:-8}, hbar=1.3, mass=1.7, dt=0.07, n=5;
    const V=Float64Array.from({length:g.size},(_,j)=>0.6+0.45*Math.cos(2*pi*j/g.size));
    const psi=gaussianPacket(g,{center:-1.2,sigma:0.91,k:-0.7});
    const theta=1.1, phi=-0.73;
    const s=productSpinor(g,psi,theta,phi);
    const ref=scalarReference(g,psi,V,hbar,mass,dt,n);
    const evolved=advanceSpin(g,s,dt,n,{hbar,mass,potential:V,omega:[0,0,0],rashba:0,dresselhaus:0});
    eq("scalar.up","wave",waveError(evolved.up,times(ref,Math.cos(theta/2))),0);
    eq("scalar.down","wave",waveError(evolved.down,
      times(ref,Math.sin(theta/2)*Math.cos(phi),Math.sin(theta/2)*Math.sin(phi))),0);
    const p=readPolarization(g,evolved);
    eq("scalar.norm","norm",spinNorm2(g,evolved),1);
    eq("scalar.density","density",p.density.reduce((err,y,j)=>
      Math.max(err,Math.abs(y-ref.re[j]!**2-ref.im[j]!**2)),0),0);
    vector("scalar.S",p.mean,[Math.sin(theta)*Math.cos(phi),Math.sin(theta)*Math.sin(phi),Math.cos(theta)]);
    eq("scalar.purity","probability",p.purity,1);
    const a=times(planeWave(g,1),Math.SQRT1_2), b=times(planeWave(g,-1),Math.SQRT1_2);
    const texture=readPolarization(g,{up:a,down:b});
    vector("texture.mean",texture.mean,[0,0,0]);
    eq("texture.purity","probability",texture.purity,0.5);
    eq("texture.local","polarization",texture.local.reduce((worst,point,j)=>{
      if (point===null) return NaN;
      const angle=-4*pi*(g.origin/g.length+j/g.size);
      return Math.max(worst,Math.hypot(point[0]-Math.cos(angle),point[1]-Math.sin(angle),point[2]));
    },0),0);
    for (const sign of [-1,1]) {
      const state={up:a,down:times(a,0,sign)};
      vector("coherence."+sign,readPolarization(g,state).mean,[0,sign,0]);
      const y=spinAxisProbabilities(g,state,[0,1,0]);
      eq("coherence."+sign+".plusY","probability",y.plus.reduce((x,p)=>x+p,0),(1+sign)/2);
      eq("coherence."+sign+".minusY","probability",y.minus.reduce((x,p)=>x+p,0),(1-sign)/2);
      const hidden=readPolarization(g,state,2/g.length);
      structural("coherence."+sign+".masked",hidden.local.every(p=>p===null));
      eq("coherence."+sign+".maskedMass","probability",hidden.undefinedProbability,1);
      vector("coherence."+sign+".maskedMean",hidden.mean,[0,sign,0]);
    }
    const node=empty(g.size); node.re[0]=1;
    const dark=readPolarization(g,{up:node,down:empty(g.size)});
    structural("node.undefined",dark.local[1]===null && dark.local[0]!=null);
    eq("node.maskedMass","probability",dark.undefinedProbability,0);
  }
  {
    const g={size:64,length:10,origin:-5}, w=planeWave(g,2), n=48, dt=0.125;
    for(const omega of [-1.4,0,1.4]){
      let s=productSpinor(g,w,pi/2), prev:Pair=[1,0], phase=0, worst=0;
      for(let j=1;j<=n;j++){
        s=stepSpin(g,s,dt,{hbar:1.8,omega:[0,0,omega]});
        const [sx,sy,sz]=readPolarization(g,s).mean, cur:Pair=[sx,sy], a=omega*j*dt;
        phase+=angleChange(prev,cur); prev=cur;
        worst=Math.max(worst,Math.hypot(sx-Math.cos(a),sy-Math.sin(a)),Math.abs(sz));
      }
      eq("larmor.z."+omega+".trajectory","polarization",worst,0);
      eq("larmor.z."+omega+".signedRate","frequency",phase/(n*dt),omega);
      eq("larmor.z."+omega+".norm","norm",spinNorm2(g,s),1);
    }
    for(const a of [pi/2,pi]){
      const s=advanceSpin(g,productSpinor(g,w,0),dt,n,{omega:[a/(n*dt),0,0]});
      vector("larmor.x."+a,readPolarization(g,s).mean,[0,-Math.sin(a),Math.cos(a)]);
      eq("larmor.x."+a+".down","probability",spinBranchMoments(g,s).down.probability,Math.sin(a/2)**2);
    }
  }
  {
    // Effective longitudinal gradient in spin space, transverse coordinate x.
    // Test both the acceleration stage and the subsequent free drift, before wrap.
    const g={size:512,length:96,origin:-48}, hbar=1.25, mass=1.5, guardWidth=6;
    const center=-2, sigma=1.25, k=0.45, theta=1.1, tp=2, td=3;
    const w=gaussianPacket(g,{center,sigma,k}), start=productSpinor(g,w,theta,0.4);
    const params={hbar,mass,pulseTime:tp,driftTime:td,pulseSteps:32,driftSteps:16};
    diagnostics.gradientFixture={g,...params,center,sigma,k,theta,guardWidth};
    for (const slope of [-1.6,0,1.6]) {
      const run=runGradientPulse(g,start,{...params,slope});
      const tag="gradient."+slope;
      for(const [stage,state,drift] of [["pulse",run.afterPulse,0],["final",run.final,td]] as const) {
        const time=tp+drift, b=spinBranchMoments(g,state,{hbar,guardWidth}), id=tag+"."+stage;
        eq(id+".norm","norm",spinNorm2(g,state),1);
        eq(id+".separation","centroid",b.separation,hbar*Math.abs(slope)*tp*(tp/2+drift)/mass);
        for (const [name,sign] of [["up",1],["down",-1]] as const) {
          const F=-sign*hbar*slope/2, branch=b[name], label=id+"."+name;
          const weight=(1+sign*Math.cos(theta))/2;
          eq(label+".mass","probability",branch.mass,weight);
          eq(label+".weight","probability",branch.probability,weight);
          eq(label+".momentum","momentum",branch.momentum,hbar*k+F*tp);
          eq(label+".center","centroid",branch.centroid,center+(hbar*k*time+F*tp*(tp/2+drift))/mass);
          eq(label+".variance","variance",branch.variance,sigma**2+(hbar*time/(2*mass*sigma))**2);
        }
      }
      // Record the largest branch-conditional seam and Nyquist masses at every
      // completed step, not just the last one. No silent moment substitution.
      let edge=0, nyq=0, probe=start;
      for (let i=0;i<=params.pulseSteps+params.driftSteps;i++){
        if (i>0) probe=i<=params.pulseSteps
          ? stepSpin(g,probe,tp/params.pulseSteps,{hbar,mass,gradientZ:{slope}})
          : stepSpin(g,probe,td/params.driftSteps,{hbar,mass});
        const b=spinBranchMoments(g,probe,{hbar,guardWidth});
        for (const branch of [b.up,b.down]){
          edge=Math.max(edge,branch.guardProbability??NaN);
          nyq=Math.max(nyq,branch.nyquistProbability??NaN);
        }
      }
      eq(tag+".edgePeak","probability",edge,0); eq(tag+".nyquistPeak","probability",nyq,0);
      eq(tag+".probeAgreement","wave",Math.max(waveError(probe.up,run.final.up),
        waveError(probe.down,run.final.down)),0);
    }
    for (const pole of [0,pi]){
      const run=runGradientPulse(g,productSpinor(g,w,pole),{...params,slope:1.6});
      const b=spinBranchMoments(g,run.final,{hbar,guardWidth}), dark=pole===0?b.down:b.up;
      structural("eigen."+pole+".absent",dark.mass===0 && dark.centroid===null &&
        dark.variance===null && dark.momentum===null && b.separation===null);
    }
  }
  {
    // For k along +x the effective spin energy is k (beta,-alpha,0).
    // Gap is read from accumulated relative phases, not a dispersion helper.
    const g={size:64,length:4*pi,origin:-2}, hbar=1.3, mass=1.7, dt=0.125, n=72;
    const spectra:unknown[]=[];
    for (const [a,b] of [[0.6,0],[0,0.45],[0.6,0.45],[0.5,0.5],[0,0]] as const) {
      for (const mode of [-4,0,4]) {
        const H={hbar,mass,rashba:a,dresselhaus:b}, k=2*pi*mode/g.length;
        const gap=2*Math.abs(k)*Math.hypot(a,b), freq=gap/hbar;
        // For the degenerate case choose a fixed x analysis basis. The relative
        // phase must be constant for any such basis with both projections present.
        const nx=gap===0 ? 1 : 2*b*k/gap, ny=gap===0 ? 0 : -2*a*k/gap;
        const start=productSpinor(g,planeWave(g,mode),0), id="soc."+a+"."+b+"."+mode;
        let state=start, prev=eigenSignal(g,start,k,nx,ny);
        let phase=0, valid=freq*dt<pi, worst=0, drift=0;
        for(let j=1;j<=n;j++) {
          state=stepSpin(g,state,dt,H);
          const cur=eigenSignal(g,state,k,nx,ny);
          valid=valid && prev.minus>0 && prev.plus>0 && cur.plus>0 && cur.minus>0;
          phase+=angleChange(prev.relative,cur.relative); prev=cur;
          drift=Math.max(drift,Math.abs(cur.plus-0.5),Math.abs(cur.minus-0.5));
          const [x,y,z]=readPolarization(g,state).mean, turn=j*dt*freq;
          worst=Math.max(worst,Math.abs(x-ny*Math.sin(turn)),
            Math.abs(y+nx*Math.sin(turn)),Math.abs(z-Math.cos(turn)));
        }
        const measured=valid ? -hbar*phase/(n*dt) : null;
        eq(id+".gap","energy",measured,gap,"missing projection or aliased relative phase");
        eq(id+".channels","probability",drift,0);
        eq(id+".trajectory","polarization",worst,0);
        spectra.push({mode,k,rashba:a,dresselhaus:b,measured,expected:gap});
        // Centered initial slopes expose sign or axis errors hidden by |gap|.
        const h=1e-5, plus=readPolarization(g,stepSpin(g,start,h,H)).mean;
        const minus=readPolarization(g,stepSpin(g,start,-h,H)).mean;
        eq(id+".initialX","frequency",(plus[0]-minus[0])/(2*h),-2*a*k/hbar);
        eq(id+".initialY","frequency",(plus[1]-minus[1])/(2*h),-2*b*k/hbar);
      }
    }
    diagnostics.soc={g,hbar,mass,dt,n,spectra};
    // Noncommuting X and K blocks: compare to a simultaneous, uniform-field
    // rotation at fixed physical time. Measure the observed splitting order.
    const k=2, omega=1.3, a=0.6, b=0.45, time=1.2;
    const start=productSpinor(g,planeWave(g,4),0);
    const x=b*k,y=-a*k,z=hbar*omega/2,r=Math.hypot(x,y,z),angle=2*r*time/hbar;
    const c=Math.cos(angle), s=Math.sin(angle);
    const ref=[y/r*s+x*z/(r*r)*(1-c),-x/r*s+y*z/(r*r)*(1-c),c+z*z/(r*r)*(1-c)] as const;
    const errors=[8,16,32].map(nsteps=>{
      const u=advanceSpin(g,start,time/nsteps,nsteps,{hbar,mass,omega:[0,0,omega],rashba:a,dresselhaus:b});
      const S=readPolarization(g,u).mean;
      return Math.hypot(S[0]-ref[0],S[1]-ref[1],S[2]-ref[2]);
    });
    diagnostics.noncommuting={steps:[8,16,32],time,reference:ref,errors};
    for(let j=1;j<errors.length;j++) {
      const e0=errors[j-1]!, e1=errors[j]!;
      eq("mixed.order."+j,"order",e0>0&&e1>0?Math.log2(e0/e1):null,2,"zero error: order not identifiable");
    }
  }
  return {checks,diagnostics};
}
