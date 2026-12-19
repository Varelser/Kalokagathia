/** 追276 isolated verification report. No implicit numerical acceptance limits. */
export interface MagCheck {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function magCheck(
  metric: string, observed: number | null, expected: number | null,
  tolerances: Readonly<Record<string, number>>, reason: string | null = null,
): MagCheck {
  const tolerance = Object.prototype.hasOwnProperty.call(tolerances, metric)
    ? tolerances[metric] ?? null : null;
  if (tolerance !== null && (!Number.isFinite(tolerance) || tolerance < 0))
    throw new RangeError('Invalid absolute tolerance: ' + metric);
  if (expected !== null && !Number.isFinite(expected)) throw new RangeError('Invalid reference: ' + metric);
  if (observed === null || !Number.isFinite(observed))
    return {metric,observed:null,expected,error:null,tolerance,pass:null,reason:reason??'observation-unavailable'};
  if (expected === null)
    return {metric,observed,expected,error:null,tolerance,pass:null,reason:reason??'descriptive-only'};
  const error = Math.abs(observed - expected);
  if (!Number.isFinite(error))
    return {metric,observed,expected,error:null,tolerance,pass:null,reason:reason??'difference-not-finite'};
  return {metric,observed,expected,error,tolerance,pass:tolerance===null?null:error<=tolerance,reason};
}

import * as physMag from './micromagnetics.ts';

/** Deterministic component fixtures, not the #4 reversal protocol.
 * No default tolerances. Frequencies are signed angular frequencies (rad/s).
 * Component errors are in m or Hd/Ms unless A_per_m or J is explicit. */
export function runMagPhysics(tolerances: Readonly<Record<string,number>> = {}): MagCheck[] {
  const rows: MagCheck[] = [];
  const record = (key:string, value:number, reference:number|null) =>
    rows.push(magCheck(key, value, reference, tolerances));
  const cell: physMag.MagMesh = {size:[1,1,1],step:[2e-9,2e-9,2e-9]};
  const zero: physMag.Vec3 = [0,0,0];
  const ms = 8e5, exchange = 1.3e-11, gammaGilbert = 2.21e5;
  const material = {ms,exchange,gammaGilbert};

  // m(0)=+x. In constant H along z, azimuth = w*t; m_z=tanh(alpha*w*t).
  // Unwrap each *signed* increment, not just the argument of the endpoint.
  for (const alpha of [0,0.02]) for (const sign of [1,-1]) {
    const model = physMag.createMicroModel({...material,mesh:cell,alpha,demag:'none'});
    const h: physMag.Vec3 = [0,0,sign*4e4];
    const w = gammaGilbert*h[2]/(1+alpha*alpha);
    const duration = 4*Math.PI/Math.abs(w);
    for (const steps of [160,320]) {
      const id = 'spin.a'+alpha+'.H'+sign+'.n'+steps+'.';
      const dt = duration/steps;
      let m = physMag.uniformMagnetization(cell,[1,0,0]);
      let angle=0, raw=0, norm=0, mx=0, my=0, mz=0, transverse=0;
      let energy=model.diagnose(m,h).energy, rise=0;
      for (let i=1;i<=steps;i++) {
        const x=m[0]!, y=m[1]!;
        const next=model.step(m,h,dt);
        m=next.m;
        angle+=Math.atan2(x*m[1]!-y*m[0]!,x*m[0]!+y*m[1]!);
        const phase=w*(i*dt), r=1/Math.cosh(alpha*phase);
        mx=Math.max(mx,Math.abs(m[0]!-r*Math.cos(phase)));
        my=Math.max(my,Math.abs(m[1]!-r*Math.sin(phase)));
        mz=Math.max(mz,Math.abs(m[2]!-Math.tanh(alpha*phase)));
        transverse=Math.max(transverse,Math.abs(Math.hypot(m[0]!,m[1]!)-r));
        raw=Math.max(raw,next.maxRawNormError);
        norm=Math.max(norm,Math.abs(Math.hypot(m[0]!,m[1]!,m[2]!)-1));
        const e=model.diagnose(m,h).energy;
        rise=Math.max(rise,e-energy); energy=e;
      }
      record(id+'dt_s',dt,null);
      record(id+'omega_rad_s',angle/duration,w);
      record(id+'sign',Math.sign(angle),sign);
      record(id+'maxErrorX',mx,0); record(id+'maxErrorY',my,0);
      record(id+'maxErrorZ_tanh',mz,0); record(id+'maxErrorXY_sech',transverse,0);
      record(id+'maxNormErrorBefore',raw,0); record(id+'maxNormErrorAfter',norm,0);
      record(id+'maxEnergyRise_J',rise,0);
    }
  }

  // This identity is for the *volume average*, not the field in each cell.
  // A second subdivision breaks the rotational symmetry of the cell shape.
  const cubes: physMag.MagMesh[] = [
    {size:[3,3,3],step:[2e-9,2e-9,2e-9]}, {size:[3,2,1],step:[2e-9,3e-9,6e-9]}
  ];
  const orientations: physMag.Vec3[] = [[1,0,0],[0,1,0],[0,0,1],[1/3,2/3,-2/3]];
  for (const mesh of cubes) for (const demag of ['direct','fft'] as const) {
    const model=physMag.createMicroModel({...material,mesh,alpha:0.02,demag});
    orientations.forEach((u,j)=>{
      const h=model.effectiveField(physMag.uniformMagnetization(mesh,u),zero);
      for (const a of [0,1,2] as const) {
        let sum=0;
        for (let k:number=a;k<h.length;k+=3) sum+=h[k]!;
        record('cube.'+mesh.size.join('x')+'.'+demag+'.u'+j+'.'+'xyz'[a]+'_A_per_m',
               sum/model.cells,-ms*u[a]/3);
      }
    });
  }

  // Single elongated cell vs. total symmetry of a cube; N for H_d = -N M.
  const bar:physMag.MagMesh={size:[1,1,1],step:[8e-9,2e-9,2e-9]};
  const [xx,yy,zz,xy,xz,yz]=physMag.demagTensor(bar,0,0,0);
  record('bar.trace',xx+yy+zz,1); record('bar.transverse',yy,zz);
  record('bar.axialSmaller',Math.sign(yy-xx),1);
  record('bar.maxOffDiagonal',Math.max(Math.abs(xy),Math.abs(xz),Math.abs(yz)),0);
  // Split source and receiver in x. Sum source fields; average receivers.
  // Offsets straddle the near/far and the two quadrature regimes, so a
  // shared tensor error need not vanish as in a direct-vs-FFT comparison.
  const wide:physMag.MagMesh={size:[1,1,1],step:[4e-9,2e-9,2e-9]};
  for (const x of [4,16]) {
    const coarse=physMag.demagTensor(wide,x,2,1);
    const a=physMag.demagTensor(cell,2*x-1,2,1), b=physMag.demagTensor(cell,2*x,2,1);
    const c=physMag.demagTensor(cell,2*x+1,2,1);
    record('tensor.subdivisionMax.'+x,
      Math.max(...coarse.map((v,i)=>Math.abs(v-(a[i]!+2*b[i]!+c[i]!)/2))),0);
  }
  const mesh:physMag.MagMesh={size:[5,3,2],step:[2e-9,3e-9,1e-9]};
  const direct=physMag.createDemag(mesh,'direct'), fft=physMag.createDemag(mesh,'fft');
  const input=physMag.uniformMagnetization(mesh,[1,0,0]);
  for (let i=0;i<input.length;i+=3) input.set(orientations[(i/3)%orientations.length]!,i);
  // Impulse at the corner is a linear-operator probe, NOT an LLG state.
  const corner=new Float64Array(input.length);
  corner[0]=1;
  for (const [name,m] of [['pattern',input],['corner',corner]] as const) {
    const a=direct(m), b=fft(m);
    let max=0;
    for (let i=0;i<a.length;i++) max=Math.max(max,Math.abs(a[i]!-b[i]!));
    record('open.'+name+'.fftMinusDirectMax',max,0);
    if (name==='corner') {
      record('open.farEdgeX',b[12]!,-physMag.demagTensor(mesh,4,0,0)[0]);
      record('open.xyFieldSign',Math.sign(b[3*(1+mesh.size[0])+1]!),1);
    }
  }

  // Two exchange-coupled free-end cells at right angles, no applied field.
  const pair:physMag.MagMesh={size:[2,1,1],step:cell.step};
  const model=physMag.createMicroModel({...material,mesh:pair,alpha:0.02,demag:'none'});
  let m:Float64Array=new Float64Array([1,0,0,0,1,0]);
  const C=2*exchange/(physMag.MU0*ms*pair.step[0]**2);
  const h=model.effectiveField(m,zero);
  record('exchange.freeEndMax_A_per_m',Math.max(...[-C,C,0,C,-C,0].map((v,i)=>Math.abs(h[i]!-v))),0);
  record('exchange.wallAngle_rad',physMag.wallAngles(pair,m)[0]!,Math.PI/2);
  const start=model.diagnose(m,zero).energy;
  record('exchange.initialEnergy_J',start,2*exchange*pair.step[1]*pair.step[2]/pair.step[0]);
  let previous=start, rise=0;
  for (let i=0;i<100;i++) {
    m=model.step(m,zero,0.01/(gammaGilbert*C)).m;
    const e=model.diagnose(m,zero).energy;
    rise=Math.max(rise,e-previous); previous=e;
  }
  record('exchange.noField.maxEnergyRise_J',rise,0);
  record('exchange.noField.energyChangeSign',Math.sign(previous-start),-1);
  return rows;
}

import * as Std4 from './micromagnetics.ts';

/** Structural fixture only: intentionally short ramp; not an equilibrium S or #4 result. */
export function runStandard4Smoke(tolerances:Readonly<Record<string,number>>={}):MagCheck[] {
  const model=Std4.createMicroModel(Std4.standard4Config([8,2,1],'direct'));
  const p={saturatingH:1e6,holdS:1e-15,rampS:2e-15,settleS:2e-15,maxDtS:1e-15,alphaPrep:0.5};
  const initial=Std4.prepareStandard4(model,p);
  const saved=initial.m.slice(),times=[0,1e-15,2.5e-15],out:MagCheck[]=[];
  for(const arm of [1,2] as const) {
    const run=Std4.runStandard4(model,initial,arm,times,1e-15);
    const expectedMT=arm===1 ? [-24.6,4.3,0] : [-35.5,-6.3,0];
    const emit=(k:string,v:number,e:number|null)=>{
      out.push(magCheck('std4.smoke.'+arm+'.'+k,v,e,tolerances));
    };
    for(let j=0;j<3;j++){
      emit('fieldMT.'+j,run.field[j]!*Std4.MU0*1e3,expectedMT[j]!);
      emit('initial.'+j,run.samples[0]!.mean[j]!,initial.zeroField.mean[j]!);
      emit('timeS.'+j,run.samples[j]!.timeS,times[j]!);
    }
    emit('steps',run.steps,3);
    emit('finalNormError',run.samples[2]!.maxNormError,0);
    emit('prepTorqueAm',initial.zeroField.maxTorque,null);
    emit('prepEnergyJ',initial.zeroField.energy,null);
    if (run.finalM===initial.m || saved.some((x,i)=>x!==initial.m[i]))
      throw new Error('shared or mutated S input');
  }
  return out;
}

/**
 * Caller supplies both raw Donahue-Porter ODTs and the same frozen S candidate.
 * sampleIndices defaults to all times. [0] compares only preparation; no dynamics.
 * Distinct grids/preparation routes remain labelled; no self-generated reference.
 */
export function runStandard4Pair(model:Std4.MicroModel,initial:Std4.Standard4Initial,
  odt1:string,odt2:string,maxDtS:number,tolerances:Readonly<Record<string,number>>={},
  sampleIndices?:readonly number[]) {
  const refs=[Std4.readStandard4Odt(1,odt1),Std4.readStandard4Odt(2,odt2)];
  const saved=initial.m.slice();
  return refs.map(ref=>{
    const indices=sampleIndices??ref.samples.map((_,i)=>i);
    const times=indices.map(i=>{
      if (!Number.isSafeInteger(i) || i<0 || i>=ref.samples.length)
        throw new RangeError('ODT sample index');
      return ref.samples[i]!.timeS;
    });
    const run=Std4.runStandard4(model,initial,ref.arm,times,maxDtS);
    if(saved.some((x,i)=>x!==initial.m[i])) throw new Error('initial state altered');
    const comparison=Std4.compareStandard4(run,ref);
    const checks=['mx','my','mz'].map((name,d)=>{
      const max=comparison.rows.reduce((v,row)=>Math.max(v,Math.abs(row.difference[d]!)),0);
      return magCheck('std4.'+ref.arm+'.maxAbs.'+name,max,0,tolerances);
    });
    return {run,comparison,checks};
  });
}

/** Local physics and benchmark plumbing checks, not an official-size #4 judgment. */
export function runMicromagneticChecks(tolerances: Readonly<Record<string, number>> = {}): MagCheck[] {
  return [...runMagPhysics(tolerances),...runStandard4Smoke(tolerances)];
}
