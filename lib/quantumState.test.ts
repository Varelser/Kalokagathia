/** #299 analytic fixtures. No UI, external test library or automatic execution.
 * Numeric comparisons use only caller-supplied absolute tolerances. An absent
 * tolerance leaves the comparison unrated; an absent observation is never zero.
 * Values below set test inputs/sampling, not product defaults or decision lines.
 */
import * as q from './quantumState.ts';

const metrics = ['energy','density','probability','centroid','variance','wave',
  'norm','transmission','residual','frequency','uncertainty','spectrum'] as const;
export type QuantumMetric = typeof metrics[number];
export interface QuantumCheck {
  name: string; metric: QuantumMetric | 'structure';
  actual: number | boolean | null; expected: number | boolean;
  error: number | null; tolerance: number | null;
  status: 'unavailable' | 'unrated' | 'pass' | 'fail'; reason: string | null;
}
export interface QuantumTestOptions {
  tolerances?: Partial<Record<QuantumMetric,number>>;
  window?: {freeLeftMax:number; maxU:number; maxGuard:number; maxA:number;
    maxResidual:number; holdTime:number; maxSampleGap:number; boundaryArrivalTime?:number};
}
export function runQuantumStateTests(options: QuantumTestOptions = {}) {
  const limits = options.tolerances ?? {};
  for (const [k,v] of Object.entries(limits))
    if (!metrics.includes(k as QuantumMetric) || !Number.isFinite(v) || v < 0)
      throw new RangeError('Unknown metric or invalid absolute tolerance: '+k);
  const checks:QuantumCheck[] = [], diagnostics:Record<string,unknown> = {};
  function measure(name:string, metric:QuantumMetric, actual:number|null, expected:number,
                   reason='Missing or nonfinite observation') {
    if (!Number.isFinite(expected)) throw new RangeError('Nonfinite reference: '+name);
    const value = actual !== null && Number.isFinite(actual) ? actual : null;
    const error = value === null ? null : Math.abs(value-expected);
    const tolerance = limits[metric] ?? null;
    checks.push({name,metric,actual:value,expected,error,tolerance,
      status:error === null ? 'unavailable' : tolerance === null ? 'unrated' :
        error <= tolerance ? 'pass' : 'fail', reason:error === null ? reason : null});
  }
  function invariant(name:string, actual:boolean) {
    checks.push({name,metric:'structure',actual,expected:true,error:null,tolerance:null,
      status:actual?'pass':'fail',reason:null});
  }

  // 1–2. L is the physical width. The radix-2 grid covers the odd extension of length 2L.
  {
    const L=4, g=q.createGrid({length:2*L}), dx=g.length/g.size, mid=g.size/4;
    invariant('well.defaultGrid',g.size===1024);
    const well:q.Potential={kind:'well'}, levels=[1,2].map(n=>q.prepareWellEigenstate(g,n));
    const En=(n:number)=>n*n*Math.PI**2/(2*L*L);
    const quarter=Math.PI/(2*(En(2)-En(1))), dt=quarter/32;
    // For n=1,2 the phase accumulated in this interval is strictly below π.
    const evolved=levels.map((w,i)=>{
      const n=i+1, y=q.advanceReal(g,w,well,dt,32);
      let re=0, im=0, drift=0, shape=0;
      const a=q.bornProbabilities(g,w,'well'), b=q.bornProbabilities(g,y,'well');
      for(let j=0;j<g.size;j++){
        re+=w.re[j]!*y.re[j]!+w.im[j]!*y.im[j]!;
        im+=w.re[j]!*y.im[j]!-w.im[j]!*y.re[j]!;
        const ref=j<g.size/2 ? 2/L*Math.sin(n*Math.PI*j*dx/L)**2 : 0;
        shape=Math.max(shape,Math.abs(a[j]!/dx-ref));
        drift=Math.max(drift,Math.abs(b[j]!-a[j]!)/dx);
      }
      const id='well.n'+n+'.';
      measure(id+'energy','energy',re===0 && im===0 ? null : -Math.atan2(im,re)/quarter,
              En(n),'No phase: initial/final overlap vanished');
      measure(id+'shapeLinf','density',shape,0);
      measure(id+'densityDriftLinf','density',drift,0);
      measure(id+'norm','norm',q.norm2(g,y),1);
      return y;
    });
    // Symmetric quadrature: half the midpoint cell lies on each side. This is
    // a continuous integral estimate, not a change to the discrete Born sampler.
    function left(w:q.Wave) {
      const p=q.bornProbabilities(g,w,'well');
      let x=p[mid]!/2;
      for(let j=0;j<mid;j++) x+=p[j]!;
      return x;
    }
    const mixed=(left(evolved[0]!)+left(evolved[1]!))/2;
    measure('well.incoherentLeft','probability',mixed,0.5);
    const initialDensities:Float64Array[]=[];
    for(const sign of [1,-1]){
      const w=q.prepareSuperposition(g,[
        {wave:levels[0]!,coefficient:{re:1,im:0}},
        {wave:levels[1]!,coefficient:{re:0,im:sign}}
      ]);
      initialDensities.push(q.bornProbabilities(g,w,'well'));
      const id=sign>0?'well.plusI.':'well.minusI.';
      // Compare the full complex initial vector to the odd-extension reference.
      const sqError=w.re.reduce((s,r,j)=>{
        const angle=Math.PI*j*dx/L;
        return s+(r-Math.sin(angle)/Math.sqrt(2*L))**2
                +(w.im[j]!-sign*Math.sin(2*angle)/Math.sqrt(2*L))**2;
      },0);
      measure(id+'initialWaveL2','wave',Math.sqrt(dx*sqError),0);
      measure(id+'initialNorm','norm',q.norm2(g,w),1);
      measure(id+'initialLeft','probability',left(w),0.5);
      const y=q.advanceReal(g,w,well,dt,32);
      measure(id+'quarterLeft','probability',left(y),0.5+sign*4/(3*Math.PI));
      measure(id+'norm','norm',q.norm2(g,y),1);
    }
    measure('well.initialDensityDifferenceLinf','density',initialDensities[0]!.reduce(
      (m,v,j)=>Math.max(m,Math.abs(v-initialDensities[1]![j]!)/dx),0),0);
    diagnostics.well={L,grid:g,dx,dt,quarter,midpointCellWeight:0.5,mixed};
  }

  // 3. Track multiple phases and two cycles, not just a stroboscopic return.
  {
    const g=q.createGrid({length:24,origin:-12}), dx=g.length/g.size;
    const ho:q.Potential={kind:'oscillator',omega:1,center:0};
    const shift=1.5, period=2*Math.PI, dt=period/512, stride=16;
    const x=(j:number)=>(g.origin??0)+j*dx;
    function read(w:q.Wave) {
      const p=q.bornProbabilities(g,w);
      const mean=p.reduce((m,a,j)=>m+a*x(j),0);
      const variance=p.reduce((v,a,j)=>v+a*(x(j)-mean)**2,0);
      return {p,mean,variance};
    }
    let ground=q.prepareOscillatorEigenstate(g,0), moving=q.prepareOscillatorEigenstate(g,0,{center:shift});
    const initial=read(ground);
    const down:number[]=[], track:{t:number;mean:number}[]=[];
    let maxDrift=0, maxVar=0, maxNorm=0, maxShiftError=0, maxGroundMean=0;
    measure('ho.initialDensityLinf','density',initial.p.reduce((m,a,j)=>
      Math.max(m,Math.abs(a/dx-Math.exp(-(x(j)**2))/Math.sqrt(Math.PI))),0),0);
    for(let step=0;step<=2*512;step+=stride) {
      if(step){
        ground=q.advanceReal(g,ground,ho,dt,stride);
        moving=q.advanceReal(g,moving,ho,dt,stride);
      }
      const t=step*dt, base=read(ground), mean=read(moving).mean;
      maxNorm=Math.max(maxNorm,Math.abs(q.norm2(g,ground)-1),Math.abs(q.norm2(g,moving)-1));
      maxDrift=base.p.reduce((m,a,j)=>Math.max(m,Math.abs(a-initial.p[j]!)/dx),maxDrift);
      maxVar=Math.max(maxVar,Math.abs(base.variance-0.5));
      maxGroundMean=Math.max(maxGroundMean,Math.abs(base.mean));
      maxShiftError=Math.max(maxShiftError,Math.abs(mean-shift*Math.cos(t)));
      const prev=track[track.length-1];
      if(prev && prev.mean>0 && mean<=0)
        down.push(prev.t+(t-prev.t)*prev.mean/(prev.mean-mean));
      track.push({t,mean});
      if(step%256===0) measure('ho.turn.'+step,'centroid',mean,shift*Math.cos(t));
    }
    measure('ho.maxNormError','norm',maxNorm,0);
    measure('ho.groundDensityDriftLinf','density',maxDrift,0);
    measure('ho.groundMeanError','centroid',maxGroundMean,0);
    measure('ho.groundInitialVariance','variance',initial.variance,0.5);
    measure('ho.groundMaxVarianceError','variance',maxVar,0);
    measure('ho.coherentMaxCentroidError','centroid',maxShiftError,0);
    const observedPeriod=down.length===2 ? down[1]!-down[0]! : null;
    invariant('ho.twoDownwardCrossings',down.length===2);
    measure('ho.angularFrequency','frequency',observedPeriod===null?null:2*Math.PI/observedPeriod,
            1,'Expected two downward crossings for the period estimate');
    diagnostics.oscillator={grid:g,dt,stride,shift,track,down,observedPeriod,expectedPeriod:period};

    // Imaginary time is preparation only. A displaced oscillator ground state
    // retains its width while its center shrinks by exp(-τ) after normalization.
    const input=q.gaussianPacket(g,{center:shift,sigma:Math.SQRT1_2});
    const plan=q.prepareImaginary(g,input,ho,1/128,128), moments=read(plan.wave);
    invariant('prep.tauOnly',plan.kind==='imaginary-preparation' && plan.elapsedTau===1);
    measure('prep.norm','norm',q.norm2(g,plan.wave),1);
    measure('prep.center','centroid',moments.mean,shift*Math.exp(-1));
    measure('prep.variance','variance',moments.variance,0.5);
  }

  // 4. Compare actual time evolution with an independent direct DFT and
  // continuum transfer of (psi,psi'). All weights refer to the original norm.
  {
    const g=q.createGrid({length:128,origin:-64}), cuts={left:-2,right:2,guardWidth:8};
    const height=3, width=1.5, dt=1/64, steps=32, stop=20;
    const barrier:q.Potential={kind:'barrier',center:0,height,width};
    const packet={center:-16,sigma:3,k:2}, w=q.gaussianPacket(g,packet);
    const spectrum=q.momentumAverageTransmission(g,w,E=>q.rectangularTransmission(E,height,width));
    let weight=0, below=0, above=0, mass=0;
    for(let j=0;j<g.size;j++) mass+=w.re[j]!**2+w.im[j]!**2;
    for(let b=1;b<g.size/2;b++) {
      let re=0, im=0;
      for(let j=0;j<g.size;j++) {
        const angle=2*Math.PI*b*j/g.size, c=Math.cos(angle), s=Math.sin(angle);
        re+=w.re[j]!*c+w.im[j]!*s; im+=w.im[j]!*c-w.re[j]!*s;
      }
      const k=2*Math.PI*b/g.length, E=k*k/2, z=2*(E-height), r=Math.sqrt(Math.abs(z));
      const a=z<0?Math.cosh(r*width):Math.cos(r*width);
      const h=r===0?width:(z<0?Math.sinh(r*width):Math.sin(r*width))/r;
      const p=(re*re+im*im)/(g.size*mass), contribution=p*4/((2*a)**2+(-z*h/k-k*h)**2);
      weight+=p;
      if(E<height) below+=contribution; else above+=contribution;
    }
    const oracle=below+above;
    measure('barrier.DFT.forward','spectrum',spectrum.forwardMass,weight);
    measure('barrier.DFT.average','spectrum',spectrum.total,oracle);
    const rows:q.ScatteringRead[]=[], freeRows:q.ScatteringRead[]=[];
    let state=q.createBarrierState(g,w), free=q.createBarrierState(g,w);
    for(let i=0;i<=stop/(steps*dt);i++) {
      if(i>0) {
        state=q.advanceBarrier(g,state,barrier,dt,steps);
        free=q.advanceBarrier(g,free,{kind:'free'},dt,steps);
      }
      rows.push(q.readBarrier(g,state,cuts)); freeRows.push(q.readBarrier(g,free,cuts));
    }
    measure('barrier.maxBalanceError','residual',Math.max(...rows.map(r=>Math.abs(r.R+r.T+r.U+r.A-1))),0);
    measure('barrier.periodicLoss','probability',Math.max(...rows.map(r=>r.A)),0);
    // The initial U is tiny too. First require passage in the matched free arm.
    // A guard crossing is irreversible. An absent window never selects the last row.
    const window=options.window;
    let clearTime:number|null=null, gate:q.ScatteringWindow|null=null, selected:q.ScatteringRead|null=null;
    let reason:string|null='observation_window_not_supplied';
    if(window) {
      const {freeLeftMax,...settings}=window;
      if(![freeLeftMax,settings.maxU,settings.maxGuard,settings.maxA,settings.maxResidual,
           settings.holdTime,settings.maxSampleGap,settings.boundaryArrivalTime??0].every(
             v=>Number.isFinite(v) && v>=0) || freeLeftMax>=1 || settings.maxSampleGap===0)
        throw new RangeError('invalid observation conditions');
      reason='free_not_cleared';
      let prev=0;
      for(const r of freeRows) {
        if(r.time-prev>settings.maxSampleGap){reason='free_sampling_gap'; break;}
        if(r.leftGuard>settings.maxGuard || r.rightGuard>settings.maxGuard ||
           (settings.boundaryArrivalTime!==undefined && r.time>=settings.boundaryArrivalTime)){
          reason='free_boundary_cutoff'; break;
        }
        if(r.A>settings.maxA || Math.abs(r.residual)>settings.maxResidual){reason='free_ledger'; break;}
        if(r.time>0 && r.R+r.U<=freeLeftMax){clearTime=r.time; break;}
        prev=r.time;
      }
      if(clearTime!==null) {
        gate=q.selectReadWindow(rows,{...settings,notBefore:clearTime});
        const end=gate.endTime;
        selected=gate.status==='ready'?rows.find(r=>r.time===end)??null:null;
        reason=selected?null:gate.reason??'unavailable';
      }
    }
    measure('barrier.separated.T','transmission',selected?.T??null,oracle,reason??'unavailable');

    // Test explicit losses independently of the closed periodic arm. At L²/π
    // every free Fourier mode returns exactly. This is not a CAP quality test.
    const box=q.createGrid({length:8,origin:-4,size:16}), t=box.length**2/Math.PI;
    const cap={left:new Float64Array(16),right:new Float64Array(16)};
    cap.left.fill(1/t,0,2); cap.right.fill(2/t,14);
    const raw=q.createBarrierState(box,{re:new Float64Array(16).fill(2),im:new Float64Array(16)});
    const damp=q.advanceBarrier(box,raw,{kind:'free'},t,1,cap);
    const capRow=q.readBarrier(box,damp,{left:-1,right:1,guardWidth:1});
    measure('cap.left','probability',capRow.Aleft,(1-Math.exp(-2))/8);
    measure('cap.right','probability',capRow.Aright,(1-Math.exp(-4))/8);
    measure('cap.R','probability',capRow.R,(4+2*Math.exp(-2))/16);
    measure('cap.T','probability',capRow.T,(4+2*Math.exp(-4))/16);
    measure('cap.U','probability',capRow.U,0.25);
    measure('cap.balance','residual',capRow.R+capRow.T+capRow.U+capRow.A,1);
    invariant('cap.notComplement',capRow.T<1-capRow.R);
    diagnostics.barrier={grid:g,packet,barrier,cuts,dt,steps,stop,window:window??null,
      spectrum,oracle:{weight,below,atOrAbove:above,total:oracle},rows,freeRows,
      clearTime,gate,selected,reason,capRow};
  }

  // 5. A coherent state has a closed wave reference, up to ONE global phase.
  // Change G, dt and S separately at fixed physical time. The sampling series
  // uses the identical numerical field and nested prefixes, not independent runs.
  {
    const time=Math.PI/2, x0=3.2, k0=0.375, length=512, origin=-length/2;
    const center=x0*Math.cos(time)+k0*Math.sin(time), momentum=k0*Math.cos(time)-x0*Math.sin(time);
    const seed=0x299264, stream=q.createBornRng(seed);
    function field(label:string,size:number,steps:number) {
      const g=q.createGrid({length,origin,size}), dx=length/size, dt=time/steps;
      const init=q.gaussianPacket(g,{center:x0,k:k0,sigma:Math.SQRT1_2});
      const w=q.advanceReal(g,init,{kind:'oscillator'},dt,steps);
      const ref={re:new Float64Array(size),im:new Float64Array(size)};
      let re=0, im=0, l1=0, left=0, total=0;
      for(let j=0;j<size;j++) {
        const x=origin+j*dx, amp=Math.PI**(-0.25)*Math.exp(-0.5*(x-center)**2);
        const r=amp*Math.cos(momentum*x), i=amp*Math.sin(momentum*x);
        ref.re[j]=r; ref.im[j]=i;
        const a=w.re[j]!, b=w.im[j]!, rho=a*a+b*b;
        re+=r*a+i*b; im+=r*b-i*a;
        l1+=Math.abs(rho-amp*amp)*dx;
        if(x<0) left+=rho*dx;
        total+=rho*dx;
      }
      const mod=Math.hypot(re,im);
      let sq=0;
      if(mod>0) for(let j=0;j<size;j++) {
        const a=w.re[j]!, b=w.im[j]!;
        const dr=(a*re+b*im)/mod-ref.re[j]!, di=(b*re-a*im)/mod-ref.im[j]!;
        sq+=dx*(dr*dr+di*di);
      }
      const alignedL2=mod>0?Math.sqrt(sq):null, halfL1=l1/2, pGrid=left/total;
      measure(label+'.alignedL2','wave',alignedL2,0,'vanishing_overlap');
      measure(label+'.densityHalfL1','density',halfL1,0);
      measure(label+'.norm','norm',total,1);
      return {g,w,errors:{size,dx,dt,steps,time,halfL1,alignedL2,pGrid}};
    }
    const base=field('errors.base',1024,64), fine=field('errors.grid',2048,64),
          shorter=field('errors.step',1024,128);
    const {g,w,errors:{pGrid,dx}}=base, initialRe=w.re.slice(), initialIm=w.im.slice();
    const samples=[1024,4096,16384].map(count=>{
      const draw=q.sampleBorn(g,w,count,stream);
      const hits=draw.positions.reduce((n,x)=>n+Number(x<0),0);
      const observed=hits/count, standardError=Math.sqrt(pGrid*(1-pGrid)/count);
      measure('born.'+count+'.left','probability',observed,pGrid);
      invariant('born.'+count+'.positions',draw.indices.length===count && draw.positions.length===count &&
        draw.indices.every((j,i)=>j<g.size && draw.positions[i]===origin+j*dx));
      return {count,hits,observed,pGrid,signedSamplingError:observed-pGrid,standardError};
    });
    const first=q.sampleBorn(g,w,1024,stream), tail=q.sampleBorn(g,w,3072,{...first.rng});
    const full=q.sampleBorn(g,w,4096,stream);
    invariant('born.continue',stream.counter===0 && first.rng.counter===1024 && tail.rng.counter===4096 &&
      full.indices.every((j,i)=>j===(i<1024?first.indices[i]:tail.indices[i-1024])));
    invariant('born.immutable',initialRe.every((r,j)=>r===w.re[j] && initialIm[j]===w.im[j]));
    diagnostics.errors={initial:{x0,k0,origin,length},reference:{center,momentum,time},
      field:{varyGrid:[base.errors,fine.errors],varyDt:[base.errors,shorter.errors]},
      sampling:{field:'base',region:'x < 0',stream,samples}};
  }
  return {checks,diagnostics};
}
