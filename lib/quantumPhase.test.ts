// 追260 • independent, deterministic field tests. No renderer, RNG or product state.
// Run runQuantumPhaseTests() for raw results. Only caller-provided numerical
// tolerances can turn quantitative observations into pass/fail. Never use these
// fixtures as product settings. All lengths/times use the #299 units ħ = m = 1.
import {
  abPhase, applyABPhase, applyPhase, density, fringePeak, gaussianPacket,
  interferenceSignal, machZehnder, planeWave, propagateFree,
  relativePhaseAt, superpose,
} from "./quantumPhase.ts";
import type { PhaseGrid, Wave } from "./quantumPhase.ts";

export type PhaseMetric =
  | "wave" | "norm" | "density" | "contrast" | "phaseRad"
  | "probability" | "spacing" | "ratio";
export interface PhaseTestOptions {
  tolerances?: Partial<Record<PhaseMetric, number>>;
  /** Floor of detected cosine amplitude, not a claim of physical significance. */
  minAmplitude?: number;
}
export interface PhaseCheck {
  name: string;
  metric: PhaseMetric | "structure";
  actual: number | boolean | null;
  expected: number | boolean;
  error: number | null;
  tolerance: number | null;
  status: "pass" | "fail" | "unrated" | "unavailable";
  reason: string | null;
}

const pi = Math.PI, tau = 2 * pi;
const wrap = (p: number) => Math.atan2(Math.sin(p), Math.cos(p));
function maxAbs(a: Float64Array, b: Float64Array): number {
  if (a.length !== b.length) throw new RangeError("incompatible diagnostic arrays");
  let d = 0;
  for (let j = 0; j < a.length; j++) d = Math.max(d, Math.abs(a[j]! - b[j]!));
  return d;
}
function fieldDifference(a: Wave, b: Wave): number {
  return Math.max(maxAbs(a.re, b.re), maxAbs(a.im, b.im));
}
function rawIntegral(g: PhaseGrid, w: Wave): number {
  let sum = 0;
  for (let j = 0; j < g.size; j++) sum += w.re[j]! ** 2 + w.im[j]! ** 2;
  return sum * (g.length / g.size);
}
const noPeak = "no resolved peak above supplied floor";
const metrics: PhaseMetric[] = ["wave","norm","density","contrast","phaseRad","probability","spacing","ratio"];

export function runQuantumPhaseTests(
  { tolerances = {}, minAmplitude = 0 }: PhaseTestOptions = {},
) {
  if (!Number.isFinite(minAmplitude) || minAmplitude < 0) throw new RangeError("invalid amplitude floor");
  for (const [key,value] of Object.entries(tolerances)) {
    if (!metrics.includes(key as PhaseMetric) || !Number.isFinite(value) || value < 0)
      throw new RangeError("invalid absolute tolerance: " + key);
  }
  const checks: PhaseCheck[] = [];
  function observe(name: string, metric: PhaseMetric, actual: number | null, expected: number, reason = noPeak) {
    if (!Number.isFinite(expected) || (actual !== null && !Number.isFinite(actual)))
      throw new RangeError("non-finite diagnostic: " + name);
    const delta = actual === null ? null : actual - expected;
    const error = delta === null ? null : Math.abs(metric === "phaseRad" ? wrap(delta) : delta);
    const tolerance = tolerances[metric] ?? null;
    checks.push({
      name, metric, actual, expected, error, tolerance,
      status: error === null ? "unavailable" : tolerance === null ? "unrated" : error <= tolerance ? "pass" : "fail",
      reason: error === null ? reason : tolerance === null ? "tolerance not supplied" : null,
    });
  }
  function invariant(name: string, actual: boolean | null, reason = noPeak) {
    checks.push({ name, metric:"structure", actual, expected:true, tolerance:null,
      error:null, status: actual === null ? "unavailable" : actual ? "pass" : "fail",
      reason: actual === null ? reason : null });
  }

  // A. Off-centre grid to expose origin errors; nondegenerate energies test propagation.
  const g = { size:1024, length:16, origin:-1.25 };
  const all = { minBin:1, maxBin:g.size / 2 - 1, minAmplitude };
  const a = planeWave(g,-1), b = planeWave(g,2), zero = planeWave(g,0);
  const beatTime = g.length ** 2 / (12 * pi); // ΔE t = π/2
  const probe = propagateFree(g, superpose(g,a,b,0), beatTime);
  const tone = fringePeak(g,density(g,probe),all);
  observe("modes.spacing","spacing",tone?.spacing ?? null,g.length/3);
  observe("modes.signedPhase","phaseRad",tone?.phase ?? null,-pi/2);
  observe("modes.cosineAmplitude","density",tone?.amplitude ?? null,1/g.length);
  observe("modes.mass","norm",rawIntegral(g,probe),1);
  invariant("single.uniform.noNonDC",fringePeak(g,density(g,zero),all) === null);
  const mask = applyPhase(g,zero,pi/2,{start:g.origin,end:g.origin+g.length/2});
  observe("region.beforeEnd","phaseRad",relativePhaseAt(g,zero,mask,g.size/2-1,0),pi/2,"undefined relative phase");
  observe("region.atEnd","phaseRad",relativePhaseAt(g,zero,mask,g.size/2,0),0,"undefined relative phase");
  observe("region.preserveDensity","density",maxAbs(density(g,zero),density(g,mask)),0);
  invariant("region.inputNotModified",fieldDifference(zero,planeWave(g,0)) === 0);
  let cancellationRejected = false;
  try { superpose(g,zero,zero,pi); } catch (error) { cancellationRejected = error instanceof RangeError; }
  invariant("preparation.cancelledIsNotAState",cancellationRejected);
  const overlapping = gaussianPacket(g,{center:5,sigma:1});
  const nearby = gaussianPacket(g,{center:6,sigma:1});
  const mixed = superpose(g,overlapping,nearby,pi/3);
  observe("overlap.normalized","norm",rawIntegral(g,mixed),1);
  const global = superpose(g,applyPhase(g,overlapping,pi/4),applyPhase(g,nearby,pi/4),pi/3);
  observe("overlap.commonPhase","density",maxAbs(density(g,mixed),density(g,global)),0);

  // B. A centred common carrier shifts the packet envelope by k0*t; it does
  // not change the fringe spacing at fixed time. At fixed L_eff=k0*t, the
  // far-field limit Λ ≈ λ L_eff / d is DIRECT in λ, inverse in k0 and d.
  // This tests a 1D free-flight proxy, not a 2D screen or arrival-time flux.
  // K = d*t/(t²+4σ⁴) for the line Gaussian with center A=+d/2, B=−d/2.
  // Fixtures place K on FFT bins; the search itself is over ALL positive
  // non-Nyquist bins. No predicted frequency is provided to the instrument.
  const box = {size:4096, length:1024, origin:-512};
  const sigma = 1, time = 48, carrier = pi, flight = carrier*time;
  const scale = time + 4*sigma**4/time;
  const d = (tau*64/box.length) * scale;
  // Solve t2 + 4σ⁴/t2 = 2 (t1 + 4σ⁴/t1) on the far-field branch.
  const time2 = scale + Math.sqrt(scale**2-4*sigma**4);
  const band = {minBin:1, maxBin:box.size/2-1, minAmplitude};
  function packets(label: string, separation: number, k0: number, t: number, phi: number) {
    const waveA = gaussianPacket(box,{center:separation/2,sigma,k:k0});
    const waveB = gaussianPacket(box,{center:-separation/2,sigma,k:k0});
    const A = propagateFree(box,waveA,t), B = propagateFree(box,waveB,t);
    const both = propagateFree(box,superpose(box,waveA,waveB,phi),t);
    const rho = density(box,both), rhoA = density(box,A), rhoB = density(box,B);
    // Recover the COMMON pre-normalization scale via the actual prepared arms,
    // independent of the implementation of superpose and of interferenceSignal.
    const c = Math.cos(phi), s = Math.sin(phi);
    let scale2 = 0;
    for (let j=0;j<box.size;j++) {
      const re = waveA.re[j]! + c*waveB.re[j]! - s*waveB.im[j]!;
      const im = waveA.im[j]! + s*waveB.re[j]! + c*waveB.im[j]!;
      scale2 += re*re + im*im;
    }
    scale2 *= box.length/box.size;
    const residual = rho.map((r,j) => scale2*r-rhoA[j]!-rhoB[j]!);
    const peak = fringePeak(box,residual,band);
    const K = separation*t/(t*t+4*sigma**4), expectedSpacing = tau/K;
    const sd = Math.hypot(sigma,t/(2*sigma));
    const fringeContrast = Math.exp(-(separation**2)/(8*sd**2));
    observe(label+".mass","norm",rawIntegral(box,both),1);
    observe(label+".crossFromDensity","density",maxAbs(residual,interferenceSignal(box,A,B,phi)),0);
    observe(label+".spacing","spacing",peak?.spacing ?? null,expectedSpacing);
    observe(label+".phase","phaseRad",peak?.phase ?? null,wrap(phi-K*k0*t));
    // Absolute single-arm Gaussian has low-frequency content, not a fringe.
    // Check the Fourier amplitude at the prepared two-arm harmonic against
    // its exact smooth-envelope coefficient without invoking a detection cut.
    const h = Math.round(box.length/expectedSpacing);
    let singleRe = 0, singleIm = 0;
    for (let j=0;j<box.size;j++) {
      const angle = tau*h*j/box.size;
      singleRe += rhoA[j]!*Math.cos(angle);
      singleIm -= rhoA[j]!*Math.sin(angle);
    }
    const singleAmplitude = 2*Math.hypot(singleRe,singleIm)/box.size;
    observe(label+".oneArm.envelope","density",singleAmplitude,
      2/box.length*Math.exp(-0.5*(sd*tau*h/box.length)**2));
    const one = propagateFree(box,applyPhase(box,waveA,phi),t);
    observe(label+".oneArm.phaseIndependent","density",maxAbs(rhoA,density(box,one)),0);
    // Here the two lobes are well resolved; also retain the tiny mirror term.
    const mirror = Math.exp(-2*(sd*K)**2);
    // For the signed cross term, cosine amplitude = 2 contrast / box.length.
    const expectedContrast = fringeContrast*Math.hypot((1+mirror)*c,(1-mirror)*s);
    observe(label+".contrast","contrast",peak === null ? null : peak.amplitude*box.length/2,expectedContrast);
    return {label,separation,k0,lambda:tau/k0,t,Leff:k0*t,phi,sigma,sd,
      expectedSpacing,farFieldSpacing:tau*t/separation,peak,
      oneArmAmplitude:singleAmplitude,oneArmBin:h, scale2};
  }
  const base = packets("packets.base",d,carrier,time,0);
  const wider = packets("packets.doubleD",2*d,carrier,time,0);
  const longer = packets("packets.longerLambda.fixedDistance",d,flight/time2,time2,0);
  const sameTime = packets("packets.longerLambda.fixedTime",d,flight/time2,time,0);
  const flipped = packets("packets.pi",d,carrier,time,pi);
  const quarter = packets("packets.piOver2",d,carrier,time,pi/2);
  function ratio(r: typeof base): number | null {
    return r.peak && base.peak ? r.peak.spacing/base.peak.spacing : null;
  }
  observe("spacing.inverseD","ratio",ratio(wider),0.5);
  const lambdaRatio = longer.lambda/base.lambda;
  const correction = (1+4*sigma**4/time2**2)/(1+4*sigma**4/time**2);
  observe("spacing.fixedDistance.lambdaRatioWithFiniteWidth","ratio",ratio(longer),lambdaRatio*correction);
  observe("spacing.fixedTime.carrierIndependent","ratio",ratio(sameTime),1);
  invariant("spacing.largerD.smallerSpacing",wider.peak && base.peak ? wider.peak.spacing < base.peak.spacing : null);
  invariant("spacing.longerLambda.largerSpacingAtFixedDistance",
    longer.peak && base.peak ? longer.lambda > base.lambda && longer.peak.spacing > base.peak.spacing : null);
  for (const row of [flipped,quarter]) {
    const p = row.peak, q = base.peak;
    invariant(row.label+".sameHarmonic",p && q ? p.bin === q.bin : null);
    observe(row.label+".shift","phaseRad",p && q && p.bin===q.bin ? wrap(p.phase-q.phase) : null,
      row.phi,"missing or mismatched harmonic");
  }

  // C. Raw complex output fields, independent integrals and their sum.
  for (const phi of [0,pi/3,pi/2,pi,-pi/3,tau]) {
    const result = machZehnder(g,probe,probe,phi);
    const prefix = "MZI.phi="+phi;
    observe(prefix+".P1","probability",result.population1,(1+Math.cos(phi))/2);
    observe(prefix+".P2","probability",result.population2,Math.sin(phi/2)**2);
    observe(prefix+".P1.integral","probability",rawIntegral(g,result.port1),result.population1);
    observe(prefix+".P2.integral","probability",rawIntegral(g,result.port2),result.population2);
    observe(prefix+".closure","norm",result.total,1);
    const applied = machZehnder(g,probe,applyPhase(g,probe,phi),0);
    observe(prefix+".sameArmOperation","wave",fieldDifference(applied.port1,result.port1),0);
    if (phi === 0) invariant("MZI.darkPhaseUndefined",relativePhaseAt(g,result.port1,result.port2,0,0) === null);
  }
  const orthogonal = machZehnder(g,a,b,0);
  observe("MZI.orthogonal.P1","probability",orthogonal.population1,0.5);
  observe("MZI.orthogonal.P2","probability",orthogonal.population2,0.5);
  const local = fringePeak(g,density(g,orthogonal.port1),all);
  observe("MZI.orthogonal.localAmplitude","density",local?.amplitude ?? null,1/(2*g.length));

  // D. Alternative AB models. Do not imprint a phase AND evolve it again.
  const baseline = fringePeak(g,density(g,superpose(g,a,b,0)),all);
  for (const flux of [0,pi/2,-pi/2,pi,5*pi/2]) {
    const spec = {charge:-2,flux,hbar:2};
    observe("AB.unwrapped."+flux,"ratio",abPhase(spec.charge,flux,spec.hbar),-flux);
    const arm = applyABPhase(g,b,spec);
    const p = fringePeak(g,density(g,superpose(g,a,arm,0)),all);
    observe("AB.armShift."+flux,"phaseRad",p && baseline && p.bin === baseline.bin
      ? p.phase-baseline.phase : null,-flux,"missing or mismatched harmonic");
  }
  const ring = {size:1024,length:tau,origin:-pi/4};
  function pair(n: number) { return superpose(ring,planeWave(ring,n),planeWave(ring,n+1),0); }
  const initial = pair(0), shifted = pair(1);
  for (const alpha of [0,pi/2,-pi/2,pi]) {
    const evolved = propagateFree(ring,initial,tau,{alpha});
    const p = fringePeak(ring,density(ring,evolved),all);
    observe("AB.ringPhase."+alpha,"phaseRad",p?.phase ?? null,alpha-pi);
    // Non-special flight time prevents an accidental pass at the ring revival.
    const first = propagateFree(ring,initial,tau/3,{alpha});
    const gauge = propagateFree(ring,shifted,tau/3,{alpha:alpha+tau});
    observe("AB.gaugeRelabel."+alpha,"density",maxAbs(density(ring,first),density(ring,gauge)),0);
    observe("AB.reversal."+alpha,"wave",fieldDifference(propagateFree(ring,first,-tau/3,{alpha}),initial),0);
  }
  return {checks,diagnostics:{
    minAmplitude,grid:box,frequencyResolution:1/box.length,lambdaRatio,correction,
    packets:[base,wider,longer,sameTime,flipped,quarter],
  }};
}
