// 追258 · Detached tests. No I/O on import; no product pass bands.
// Lengths in m, angles in rad. Numbers below choose diagnostic fixtures,
// not acceptable errors. Unset tolerances leave numerical checks unrated.
import {
  fresnel, solveInterfaceGrid, planeWave, superpose, normalFlux, observeField, Z0,
} from './waveOptics.ts';
import type { Complex, Field, Polarization } from './waveOptics.ts';

const metrics = [
  'powerAbs', 'coefficientAbs', 'balanceAbs', 'fluxRel', 'residualAbs',
  'nullReflectionAbs', 'angleAbs', 'brewsterPAbs', 'brewsterSAbs',
  'brewsterAngleAbs', 'spacingRel', 'inversionAbs', 'fringeAbs',
  'fieldAbs', 'sampleAbs', 'phaseAbs',
] as const;
type Metric = typeof metrics[number];
export type OpticsTolerances = Record<Metric, number>;
export type OpticsCheck = {
  name: string;
  metric: Metric | 'invariant';
  error: number | null;
  tolerance: number | null;
  status: 'unrated' | 'unknown' | 'pass' | 'fail';
  reason?: string;
};
const lambda = 633e-9;
const both = ['s','p'] as const;
const pi = Math.PI;
const phasor = (phase: number): Complex => ({re: Math.cos(phase), im: Math.sin(phase)});
const distance = (u: Complex, v: Complex) => Math.hypot(u.re-v.re, u.im-v.im);
const phaseDiff = (u: Complex, v: Complex) =>
  Math.atan2(u.im*v.re-u.re*v.im, u.re*v.re+u.im*v.im);
const maxAbs = (...x: number[]) => Math.max(...x.map(v=>Math.abs(v)));
function fieldDifference(f: Field, ref: Field) {
  return Math.max(...([0,1,2] as const).flatMap(j=>[
    distance(f.E[j],ref.E[j]), Z0*distance(f.H[j],ref.H[j]),
  ]));
}
function modPhase(x: number) {return Math.abs(Math.atan2(Math.sin(x),Math.cos(x)));}

// Angle from measured phase increments on a homogeneous side, not the requested angle.
// The probe baseline is one pitch; fixtures exclude aliasing and evanescence.
type GridResult = ReturnType<typeof solveInterfaceGrid>;
function angleFromField(g: GridResult, j: number, pol: Polarization) {
  const read=(ix:number,iz:number)=>{
    const f=g.sample(ix,iz);
    return pol==='s' ? f.E[1] : f.H[1];
  };
  const o=read(0,j), x=read(1,j), z=read(0,j+1);
  if([o,x,z].some(v=>v.re===0&&v.im===0)) return null;
  const gx=phaseDiff(x,o)/(g.x(1)-g.x(0)), gz=phaseDiff(z,o)/(g.z(j+1)-g.z(j));
  return gz>0 ? Math.atan2(gx,gz) : null;
}

// Rising midpoint crossings, with linear sub-sample interpolation.
// No expected period, number of fringes, or Fourier bin is supplied.
function crossings(profile: readonly number[], dx: number) {
  const out:number[]=[];
  for(let i=1;i<profile.length;i++){
    const l=profile[i-1]!, r=profile[i]!;
    if(l<1&&r>=1) out.push(dx*(i-1+(1-l)/(r-l)));
  }
  return out;
}
function period(xs:readonly number[]){
  return xs.length<2 ? null : (xs[xs.length-1]!-xs[0]!)/(xs.length-1);
}

export function runWaveOpticsTests(tolerances: Partial<OpticsTolerances> = {}){
  for(const [k,v] of Object.entries(tolerances)){
    if(!metrics.includes(k as Metric)||!Number.isFinite(v)||v<0)
      throw new RangeError('Bad tolerance: '+k);
  }
  const checks:OpticsCheck[]=[], records:Record<string,unknown>={};
  const check=(name:string,metric:Metric,error:number|null,reason?:string)=>{
    const tolerance=tolerances[metric]??null;
    if(error!==null&&(!Number.isFinite(error)||error<0)) throw Error(name+': invalid error');
    checks.push({name,metric,error,tolerance,
      status:error===null?'unknown':tolerance===null?'unrated':error<=tolerance?'pass':'fail',
      ...(error===null?{reason:reason??'unavailable measurement'}:{})});
  };
  const invariant=(name:string,ok:boolean)=>{
    checks.push({name,metric:'invariant',error:ok?0:1,tolerance:0,status:ok?'pass':'fail'});
  };
  // One physical span, two independent sampling pitches. No display settings are changed.
  const mesh=(q:number)=>({nx:q,nzLeft:q,nzRight:q,dx:lambda/q,dz:lambda/q});
  const incident={re:0.6,im:0.8}; // known nonzero source phase, |E_t|=1
  const oneGrid=(pol:Polarization, angle:number,n2:number,q:number)=>{
    const c={n1:1,n2,wavelength:lambda,angle,polarization:pol};
    return solveInterfaceGrid({...c,...mesh(q),incident});
  };
  const runInterface=(pol:Polarization, angle:number,n2:number,q:number)=>{
    const name='A '+pol+' n2='+n2+' angle='+angle+' q='+q;
    const c={n1:1,n2,wavelength:lambda,angle,polarization:pol};
    const a=fresnel(c), g=oneGrid(pol,angle,n2,q);
    const {incidentFlux:Pin,reflectedFlux:Pr,transmittedFlux:Pt}=g;
    invariant(name+' port directions',Pin>0&&Pr<=0&&Pt>0);
    if(!(Pin>0)) throw Error('Invalid incident power');
    check(name+' R, T vs Fresnel','powerAbs',maxAbs(g.R-a.R,g.T-a.T));
    check(name+' tangential electric r, t at z=0','coefficientAbs',
      Math.max(distance(g.r,a.r),distance(g.t,a.t)));
    check(name+' R+T','balanceAbs',maxAbs(g.R+g.T-1,a.R+a.T-1));
    check(name+' stencil residual','residualAbs',Math.abs(g.residual));
    check(name+' separate port ratios','fluxRel',maxAbs(g.R+Pr/Pin,g.T-Pt/Pin));
    check(name+' no incoming power from right','fluxRel',Math.abs(g.incomingRightFlux/Pin));
    check(name+' source recovered at interface','fieldAbs',distance(g.incidentAtInterface,incident));
    const j=q+Math.floor(q/3);
    const angleOut=angleFromField(g,j,pol);
    const snell=Math.asin(c.n1*Math.sin(angle)/n2);
    check(name+' transmitted phase slope','angleAbs',
      angleOut===null?null:Math.abs(angleOut-snell),'zero field or no forward wave');
    const left=g.sample(1,Math.floor(q/2)), right=g.sample(1,j);
    const scaleIn=pol==='s'?Math.cos(angle)/(2*Z0):1/(2*Z0*Math.cos(angle));
    check(name+' absolute flux and two field probes','fluxRel',maxAbs(
      Pin/scaleIn-1, (normalFlux(left)-(Pin+Pr))/scaleIn, (normalFlux(right)-Pt)/scaleIn));
    if(n2===1){
      check(name+' matched media R floor','nullReflectionAbs',maxAbs(g.R,a.R));
      const ref=planeWave({n:1,wavelength:lambda,angle,polarization:pol,amplitude:incident},
        g.x(1),g.z(j));
      check(name+' uniform E, Z0H (V/m)','fieldAbs',fieldDifference(right,ref));
    }
    const {r,t,R,T,residual}=g;
    records[name]={config:c,grid:mesh(q),incident,reference:a,
      measured:{r,t,R,T,Pin,Pr,Pt,residual,angleOut,incomingRightFlux:g.incomingRightFlux},snell};
    return {a,g};
  };
  for(const q of [48,96]){
    const normal=both.map(pol=>runInterface(pol,0,1.5,q));
    check('A normal Rs=Rp q='+q,'powerAbs',maxAbs(
      normal[0]!.g.R-normal[1]!.g.R, normal[0]!.a.R-normal[1]!.a.R));
    for(const pol of both) {
      runInterface(pol,0.63,1,q);
      runInterface(pol,0.41,1.5,q);
      runInterface(pol,1.08,1.5,q);
    }
  }

  // B. Independent refractive-index ratios and angular scan; compare against zero
  // by absolute power only. No phase division or phase assignment at r_p=0.
  for(const n2 of [1.5,1.28]){
    for(const q of [48,96]){
      const theta=Math.atan(n2), delta=0.08;
      const tag='B n2='+n2+' q='+q;
      const p=oneGrid('p',theta,n2,q), s=oneGrid('s',theta,n2,q);
      const floor=oneGrid('p',theta,1,q);
      const cos2=(1-n2*n2)/(1+n2*n2), expectedRs=cos2*cos2;
      const lo=oneGrid('p',theta-delta,n2,q), hi=oneGrid('p',theta+delta,n2,q);
      check(tag+' p extinction','brewsterPAbs',Math.abs(p.R));
      check(tag+' p transmission','powerAbs',Math.abs(1-p.T));
      check(tag+' s nonzero and predicted','brewsterSAbs',Math.abs(s.R-expectedRs));
      check(tag+' matched medium R','nullReflectionAbs',Math.abs(floor.R));
      invariant(tag+' s remains above p, p returns on both sides',
        s.R>p.R&&s.R>0&&lo.R>p.R&&hi.R>p.R);
      invariant(tag+' Re(rp) changes sign',lo.r.re<0&&hi.r.re>0);
      const actual=angleFromField(floor,Math.floor(q/2),'p');
      check(tag+' incident phase slope','angleAbs',actual===null?null:Math.abs(actual-theta));
      // Locate p minimum using measured powers, not an analytic zero or input center.
      let l=theta-delta,r=theta+delta;
      for(let i=0;i<32;i++){
        const a=(2*l+r)/3,b=(l+2*r)/3;
        if(oneGrid('p',a,n2,q).R<oneGrid('p',b,n2,q).R) r=b; else l=a;
      }
      const minAngle=(l+r)/2;
      check(tag+' minimum offset [rad]','brewsterAngleAbs',Math.abs(minAngle-theta));
      records[tag]={theta,actual,Rp:p.R,Tp:p.T,Rs:s.R,expectedRs,floor:floor.R,delta,
        rBefore:lo.r,rAfter:hi.r,minAngle,bracket:[l,r],minR:oneGrid('p',minAngle,n2,q).R};
    }
  }

  // C. Solve ±kx separately with the same coordinates and phase origin.
  // Never sum intensities in place of the coherent vector sum.
  const n=1.35, theta=0.43, pitch=lambda/(n*71), nx=632, nzLeft=37, nzRight=43;
  const j=nzLeft+6, z=(j-nzLeft+.5)*pitch;
  const expectedSpacing=lambda/(2*n*Math.sin(theta));
  const expectedSingle=n*Math.cos(theta)/(2*Z0);
  for(const route of ['grid','plane'] as const){
    const source=(angle:number,phase:number)=>{
      const amplitude=phasor(phase), polarization='s' as const;
      if(route==='grid'){
        const g=solveInterfaceGrid({n1:n,n2:n,wavelength:lambda,polarization,angle,
          nx,nzLeft,nzRight,dx:pitch,dz:pitch,incident:amplitude});
        return (ix:number)=>g.sample(ix,j);
      }
      return (ix:number)=>planeWave({n,wavelength:lambda,polarization,angle,amplitude},ix*pitch,z);
    };
    const tag='C '+route;
    const plus=source(theta,0), minus=source(-theta,0);
    const shifted=source(theta,pi), quad=source(theta,pi/2);
    const commonP=source(theta,0.71), commonM=source(-theta,0.71);
    const dark:number[]=[], light:number[]=[];
    let shape=0,flat=0,complement=0,common=0,lowest=Infinity,highest=-Infinity;
    for(let i=0;i<nx;i++){
      const p=plus(i), m=minus(i), ip=normalFlux(p), im=normalFlux(m);
      const sum=ip+im;
      if(!(ip>0&&im>0)) throw Error('Invalid single-wave monitor');
      const read=(a:Field,b:Field)=>normalFlux(superpose([a,b]))/sum;
      const v0=read(p,m), vp=read(shifted(i),m), vq=read(quad(i),m);
      const kx=2*pi*n*Math.sin(theta)/lambda, phase=2*kx*pitch*i;
      shape=Math.max(shape,maxAbs(v0-1-Math.cos(phase),
        vp-1+Math.cos(phase),vq-1+Math.sin(phase)));
      flat=Math.max(flat,maxAbs(ip/expectedSingle-1,im/expectedSingle-1));
      complement=Math.max(complement,Math.abs(v0+vp-2));
      common=Math.max(common,Math.abs(read(commonP(i),commonM(i))-v0));
      lowest=Math.min(lowest,v0); highest=Math.max(highest,v0);
      light.push(v0); dark.push(vp);
    }
    const up=crossings(light,pitch), anti=crossings(dark,pitch);
    const p0=period(up), pPi=period(anti);
    const reason='fewer than two rising midpoint crossings per profile';
    const offset=p0===null||pPi===null?null:(up[0]!-anti[0]!)/p0;
    const visibility=highest+lowest>0?(highest-lowest)/(highest+lowest):null;
    check(tag+' single-wave flat and correctly scaled','fluxRel',flat);
    check(tag+' phase profiles 0, pi/2, pi','fringeAbs',shape);
    check(tag+' pi complements the original','fringeAbs',complement);
    check(tag+' common phase invariant','fringeAbs',common);
    check(tag+' measured visibility','fringeAbs',visibility===null?null:Math.abs(visibility-1));
    check(tag+' period from crossings','spacingRel',
      p0===null||pPi===null?null:maxAbs(p0/expectedSpacing-1,pPi/expectedSpacing-1),reason);
    check(tag+' half-period translation','inversionAbs',
      offset===null?null:Math.abs((offset-Math.floor(offset))-0.5),reason);
    records[tag]={n,theta,wavelength:lambda,pitch,nx,z,expectedSingle,expectedSpacing,
      period0:p0,periodPi:pPi,offsetInPeriods:offset,up,anti,visibility,lowest,highest};
  }

  // D. Component-wise phase has a floor. Circular handedness uses exp(-iωt).
  const field=(pol:Polarization,amplitude:Complex)=>
    planeWave({n:1,wavelength:lambda,angle:0,polarization:pol,amplitude},0,0);
  const x=field('p',{re:1,im:0});
  const floor=1e-8; // probe input only, not an acceptance tolerance
  const small=observeField(field('s',{re:floor/2,im:0}),floor);
  const zero=observeField(superpose([x,field('p',{re:-1,im:0})]),floor);
  invariant('D no assigned phase below floor',
    small.E[1].phase===null&&zero.E.every(v=>v.phase===null)&&zero.polarization===null);
  const linear=observeField(x,floor).polarization;
  invariant('D linear wave: major axis, no handedness',
    !!linear?.majorAxis&&linear.rotation===null);
  check('D linear x, up to axis sign','sampleAbs',linear?.majorAxis?
    maxAbs(Math.abs(linear.majorAxis[0])-1,linear.majorAxis[1],linear.majorAxis[2],
      linear.major-1,linear.minor):null);
  for(const sign of [-1,1]){
    const f=superpose([x,field('s',{re:0,im:sign})]);
    const obs=observeField(f,floor), ell=obs.polarization, phase=obs.E[1].phase;
    const tag='D circular sign='+sign;
    invariant(tag+' no preferred major axis',ell?.majorAxis===null);
    check(tag+' phase','phaseAbs',phase===null?null:modPhase(phase-sign*pi/2));
    check(tag+' ellipse and orientation','sampleAbs',!ell?.rotation?null:
      maxAbs(ell.major-1,ell.minor-1,ell.rotation[2]-sign,
        ell.rotation[0],ell.rotation[1],obs.E[1].amplitude-1));
    check(tag+' normal power','fluxRel',Math.abs(normalFlux(f)*Z0-1));
    records[tag]={floor,phase,ell};
  }
  return {checks,records};
}

/** Full comparison only with caller-defined bands. No implicit acceptance. */
export function assertWaveOpticsTests(tolerances:OpticsTolerances){
  for(const key of metrics) if(tolerances?.[key]===undefined)
    throw new RangeError('Missing tolerance: '+key);
  const report=runWaveOpticsTests(tolerances);
  const bad=report.checks.filter(c=>c.status!=='pass');
  if(bad.length) throw new Error(JSON.stringify(bad));
  return report;
}
