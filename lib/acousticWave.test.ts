// 追272 / 追266. No auto-run, product settings, random input or built-in numerical pass limits.
import * as q from './acousticWave.ts';

const acousticMetrics = [
  'time', 'impedance', 'reflection', 'amplitude', 'energy', 'pressure', 'velocity',
] as const;
export type AcousticMetric = typeof acousticMetrics[number];
export type AcousticCheck =
  | { name: string; metric: 'invariant'; actual: boolean; expected: true; pass: boolean }
  | { name: string; metric: AcousticMetric; actual: number | null; expected: number;
      absoluteError: number | null; tolerance: number | null; pass: boolean | null;
      reason: string | null };

/** All tolerances are absolute, in the corresponding observation's units.
 * Numerical pass=null means unscored, not success. See reason for unavailable readings.
 * Exact invariants describe API/branch contracts and are not numerical thresholds. */
export function runAcousticWaveTests(
  options: { tolerances?: Partial<Record<AcousticMetric, number>> } = {},
) {
  const tolerances = { ...options.tolerances };
  for (const [key, t] of Object.entries(tolerances)) {
    if (!acousticMetrics.includes(key as AcousticMetric) ||
        typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
      throw new RangeError('Invalid acoustic tolerance: ' + key);
    }
  }
  const checks: AcousticCheck[] = [];
  const diagnostics: Record<string, unknown> = {};
  function invariant(name: string, actual: boolean): void {
    checks.push({ name, metric: 'invariant', actual, expected: true, pass: actual });
  }
  function measure(name: string, metric: AcousticMetric, actual: number | null,
                   expected: number, reason?: string): void {
    if (!Number.isFinite(expected)) throw new RangeError('Invalid reference: ' + name);
    const tolerance = tolerances[metric] ?? null;
    const value = actual !== null && Number.isFinite(actual) ? actual : null;
    const absoluteError = value === null ? null : Math.abs(value - expected);
    checks.push({ name, metric, actual: value, expected, absoluteError, tolerance,
      pass: absoluteError === null || tolerance === null ? null : absoluteError <= tolerance,
      reason: value !== null ? null : reason ?? (actual === null ? 'unavailable' : 'non-finite') });
  }

  {
    // The boundary is a routing contract, not an adjustable accuracy target.
    for (const sign of [1, -1]) {
      const label = sign > 0 ? 'rise' : 'drop';
      invariant(label + ': below 1%', q.selectAcousticBranch(100, sign * (1 - Number.EPSILON)) === 'acoustic');
      invariant(label + ': exactly 1%', q.selectAcousticBranch(100, sign) === 'acoustic');
      invariant(label + ': above 1%', q.selectAcousticBranch(100, sign * (1 + Number.EPSILON)) === 'compressible');
    }
    invariant('relative, not a fixed number of Pa', q.selectAcousticBranch(200, 2) === 'acoustic' &&
      q.selectAcousticBranch(50, 1) === 'compressible');

    // A compact smooth pulse in a homogeneous plane guide. All data in SI.
    // The search spans the complete direct record, not a peak forced at Δx/c.
    const length = 16, cells = 512, dx = length / cells, dt = 1 / 16384;
    const halfWidth = 1, distances = [2, 5] as const;
    const bump = (s: number) => Math.abs(s) < halfWidth
      ? Math.cos(Math.PI * s / (2 * halfWidth)) ** 6 : 0;
    function peak(samples: number[]) {
      let i = 0;
      for (let j = 1; j < samples.length; j++) {
        if (Math.abs(samples[j]!) > Math.abs(samples[i]!)) i = j;
      }
      if (i === 0 || i === samples.length - 1) return null;
      const a = Math.abs(samples[i-1]!), b = Math.abs(samples[i]!), c = Math.abs(samples[i+1]!);
      const curvature = a - 2*b + c;
      if (!(b > 0 && curvature < 0)) return null;
      const offset = (a - c) / (2 * curvature);
      return { time: (i + offset) * dt, index: i, offset,
        value: Math.sign(samples[i]!) * (b + (c - a) * offset / 4) };
    }
    function travel(method: 'collocated' | 'staggered', label: string, density: number,
                    soundSpeed: number, direction: 1 | -1, pressureOnly = false) {
      const tag = method + '/' + label;
      const config = { cells, length, dt, density, soundSpeed, left: 'rigid', right: 'rigid' } as const;
      const x0 = direction === 1 ? 4 : length - 4, Z = density * soundSpeed;
      const p = Float64Array.from({length: cells}, (_, j) => bump((j+0.5)*dx - x0));
      // Exact travelling-wave initial data at t=-dt/2. Separate control:
      // u(0)=0 via a reversed half kick, then the initial pressure splits into two waves.
      const u = Float64Array.from({length: cells + 1}, (_, f) => pressureOnly
        ? (f === 0 || f === cells ? 0 : dt * (p[f]! - p[f-1]!) / (2 * dx * density))
        : direction * bump(f * dx - x0 + direction * soundSpeed * dt / 2) / Z);
      let state = method === 'collocated'
        ? q.createCollocatedAcoustic(config, p, p.map(v => pressureOnly ? 0 : direction * v / Z))
        : q.createAcoustic(config, p, u);
      const positions = distances.map(d => x0 + direction * d);
      const traces = positions.map(() => ({ p: [] as number[], u: [] as number[] }));
      // Last direct support ends at c·t=6 m. Even the split pulse reflected
      // from the near wall would not reach the first probe until c·t=9 m.
      const endStep = Math.floor(6.5 / (soundSpeed * dt));
      for (let n = 0; n <= endStep; n++) {
        const current = state;
        const probes = 'velocityHalf' in current
          ? q.readAcousticBatch(current, positions)
          : positions.map(x => q.readCollocatedAcoustic(current, x));
        probes.forEach((r, j) => {
          traces[j]!.p.push(r.pressure);
          traces[j]!.u.push(r.velocity);
        });
        if (n < endStep) state = 'velocityHalf' in state
          ? q.advanceAcoustic(state) : q.advanceCollocatedAcoustic(state);
      }
      const readings = traces.map((trace, j) => {
        const pressurePeak = peak(trace.p), velocityPeak = peak(trace.u);
        const probe = tag + '/x=' + positions[j];
        const amplitude = pressureOnly ? 0.5 : 1;
        measure(probe + '/arrival', 'time', pressurePeak?.time ?? null, distances[j]! / soundSpeed,
          'no nonzero interior pressure peak');
        measure(probe + '/pressurePeak', 'pressure', pressurePeak?.value ?? null, amplitude,
          'pressure peak unavailable');
        measure(probe + '/velocityPeak', 'velocity', velocityPeak?.value ?? null, direction * amplitude / Z,
          'velocity peak unavailable');
        // No p/Z reconstruction: u is observed independently of p.
        const ratio = pressurePeak && velocityPeak && velocityPeak.value !== 0
          ? pressurePeak.value / velocityPeak.value : null;
        measure(probe + '/signedPeakRatio', 'impedance', ratio, direction * Z,
          'missing pressure peak or zero/unavailable velocity peak');
        let pu = 0, uu = 0;
        for (let i = 0; i < trace.p.length; i++) {
          pu += trace.p[i]! * trace.u[i]!;
          uu += trace.u[i]! ** 2;
        }
        measure(probe + '/signedSlope', 'impedance', uu > 0 ? pu / uu : null, direction * Z,
          'zero velocity signal');
        return { x: positions[j], pressurePeak, velocityPeak, pu, uu };
      });
      const t1 = readings[0]!.pressurePeak, t2 = readings[1]!.pressurePeak;
      measure(tag + '/probeDelay', 'time', t1 && t2 ? t2.time - t1.time : null,
        (distances[1] - distances[0]) / soundSpeed, 'both direct arrivals are required');
      return { tag, config, direction, pressureOnly, x0, halfWidth, endStep, readings };
    }
    diagnostics.travel = (['collocated', 'staggered'] as const).flatMap(m => [
      travel(m, 'right', 1.25, 256, 1), travel(m, 'left', 1.25, 256, -1),
      travel(m, 'densityOnly', 2.5, 256, 1), travel(m, 'speedOnly', 1.25, 384, 1),
      travel(m, 'initiallyAtRest', 1.25, 256, 1, true),
    ]);
  }
  {
    // Fixed right-going pulse. Source and probe locations are physical coordinates.
    // The long guide continues through L to 2L. Its probe at 2L−x travels the SAME
    // path length as the first reflected wave: no fitted lag or analytic sign in R.
    const L = 4, dx = 1 / 64, c = 2, rho = 1.25, dt = dx / (2 * c);
    const source = 1.75, near = 2.25, x = 3, mirror = 2 * L - x;
    const radius = 0.375, halfWindow = 0.25, sigma = 0.6;
    const tick = (where: number) => Math.round((where - source) / (c * dt));
    const iNear = tick(near), iIn = tick(x), iWall = tick(L), iEcho = tick(mirror);
    const w = Math.round(halfWindow / dt), end = iEcho + w;
    invariant('echo: disjoint direct/return windows; no opposite-wall return',
      (iEcho - iIn) * dt > 2 * halfWindow && halfWindow >= radius / c &&
      end * dt < Math.min(source + x - radius, 4 * L - source - mirror - radius) / c);
    const pulse = (r: number) => Math.abs(r) < radius
      ? 0.001 * Math.cos(Math.PI * r / (2 * radius)) ** 4 : 0;
    function run(length: number, right: q.AcousticBoundary, damping: number) {
      const cells = length / dx;
      const p = Float64Array.from({length: cells}, (_, j) => pulse((j + 0.5) * dx - source));
      // u is at −dt/2. Undo half a step of matched loss to make initial profiles comparable.
      const u = Float64Array.from({length: cells + 1}, (_, j) =>
        pulse(j * dx - source + c * dt / 2) * Math.exp(damping * dt / 2) / (rho * c));
      let s = q.createAcoustic({cells, length, dt, soundSpeed: c, density: rho,
        damping, left: 'rigid', right}, p, u);
      const trace = [];
      for (let i = 0; i <= end; i++) {
        const [first, probe, wall, beyond] = q.readAcousticBatch(s,
          length > L ? [near, x, L, mirror] : [near, x, L]);
        trace.push({first: first!, probe: probe!, wall: wall!, beyond,
                    energy: q.acousticEnergy(s).discrete});
        if (i < end) s = q.advanceAcoustic(s);
      }
      return trace;
    }
    const control = run(2 * L, 'rigid', 0), hard = run(L, 'rigid', 0);
    const open = run(L, 'release', 0), damped = run(L, 'rigid', sigma);
    type Trace = typeof control;
    const ratio = (a: number, b: number) => b !== 0 && Number.isFinite(a / b) ? a / b : null;
    // Signed least-squares coefficient on the entire preselected echo window.
    // The incident-wave reference for pressure uses pressure ONLY (not p±Zu).
    function echo(t: Trace, field: 'pressure' | 'velocity', subtractDirect: boolean) {
      let dot = 0, norm = 0;
      for (let i = iEcho - w; i <= end; i++) {
        const ref = control[i]!.beyond![field];
        const obs = t[i]!.probe[field] - (subtractDirect ? control[i]!.probe[field] : 0);
        dot += ref * obs;
        norm += ref * ref;
      }
      return ratio(dot, norm);
    }
    measure('echo: extended guide, no returning pulse', 'reflection',
      echo(control, 'pressure', false), 0, 'no mirror reference');
    const pWall = control[iWall]!.wall.pressure;
    for (const [name, t, sign] of [['rigid', hard, 1], ['release', open, -1]] as const) {
      measure(name + ': signed pressure reflection', 'reflection',
        echo(t, 'pressure', true), sign, 'no mirror pressure');
      measure(name + ': signed velocity reflection', 'reflection',
        echo(t, 'velocity', true), -sign, 'no mirror velocity');
      measure(name + ': wall / incident pressure', 'amplitude',
        ratio(t[iWall]!.wall.pressure, pWall), 1 + sign, 'no incident pressure');
      const pre = Math.max(...t.slice(iIn - w, iIn + w + 1).map((r, i) =>
        Math.abs(r.probe.pressure - control[iIn - w + i]!.probe.pressure)));
      measure(name + ': direct wave vs long guide [Pa]', 'pressure', pre, 0);
    }
    measure('rigid: wall velocity [m/s]', 'velocity', hard[iWall]!.wall.velocity, 0);
    measure('release: wall pressure [Pa]', 'pressure', open[iWall]!.wall.pressure, 0);

    // Same arrival phases in lossless / lossy runs. Isolate attenuation from
    // numerical dispersion, while retaining the uncorrected ratios separately.
    const gain = (t: Trace) => ratio(t[iIn]!.probe.pressure, t[iNear]!.first.pressure);
    const raw = gain(damped), base = gain(hard), alpha = sigma / c;
    measure('lossless: far / near', 'amplitude', base, 1, 'no near pulse');
    measure('loss: far / near, uncorrected', 'amplitude', raw,
      Math.exp(-alpha * (x - near)), 'no near pulse');
    measure('loss: far / near relative to lossless propagation', 'amplitude',
      raw === null || base === null ? null : ratio(raw, base),
      Math.exp(-alpha * (x - near)), 'undefined reference gain');
    for (const [name, t, rate] of [['rigid', hard, 0], ['release', open, 0],
                                  ['damped', damped, sigma]] as const) {
      const initial = t[0]!.energy;
      const residual = initial > 0 ? Math.max(...t.map((r, i) =>
        Math.abs(r.energy / initial - Math.exp(-2 * rate * i * dt)))) : null;
      measure(name + ': max |E(n)/E(0) − exp(−2σt)|', 'energy', residual, 0,
        'nonpositive initial discrete energy');
    }
    diagnostics.echoAndLoss = {L, dx, dt, c, rho, source, radius, near, x, mirror,
      halfWindow, incidentTime: iIn * dt, echoTime: iEcho * dt,
      sigmaPerSecond: sigma, alphaPerMetre: alpha, raw, base,
      incidentPressurePa: control[iIn]!.probe.pressure,
      mirrorPressurePa: control[iEcho]!.beyond!.pressure};
  }

  // Same-cell, same-clock solver (追266). An exact one-cell shift fixture
  // checks the independent characteristic stencil without assuming it for
  // the staggered scheme's smooth-pulse tests.
  {
    const c=2,density=3,length=40,cells=80,dx=length/cells,dt=dx/c;
    const p=new Float64Array(cells), source=20, receiver=30, count=receiver-source, Z=density*c;
    p[source]=1;
    const cfg={cells,length,dt,density,soundSpeed:c,left:'rigid',right:'rigid'} as const;
    const init=q.createCollocatedAcoustic(cfg,p,p.map(v=>v/Z));
    const at=q.advanceCollocatedAcoustic(init,count);
    const observation=q.readCollocatedAcoustic(at,(receiver+0.5)*dx);
    measure('collocated.travel.receiver','pressure',observation.pressure,1);
    measure('collocated.travel.impedance','impedance',
      observation.velocity===0?null:observation.pressure/observation.velocity,Z);
    const damping=.17;
    const atten=q.advanceCollocatedAcoustic(q.createCollocatedAcoustic({...cfg,damping},p,p.map(v=>v/Z)),count);
    measure('collocated.damping.amplitude','amplitude',
      at.pressure[receiver]===0?null:atten.pressure[receiver]!/at.pressure[receiver]!,
      Math.exp(-damping*count*dt));
    for(const boundary of ['rigid','release'] as const){
      const nearWall=60, rightward=p.map((_,j)=>j===nearWall?1:0);
      const start=q.createCollocatedAcoustic({...cfg,right:boundary},rightward,rightward.map(v=>v/Z));
      const roundSteps=2*(cells-1-nearWall)+1;
      const back=q.advanceCollocatedAcoustic(start,roundSteps);
      const sense=q.readCollocatedAcoustic(back,(nearWall+.5)*dx);
      const hit=q.advanceCollocatedAcoustic(start,cells-1-nearWall);
      const edge=q.readCollocatedAcoustic(hit,length);
      measure('collocated.'+boundary+'.R','reflection',sense.pressure,boundary==='rigid'?1:-1);
      measure('collocated.'+boundary+'.end',boundary==='rigid'?'velocity':'pressure',
        boundary==='rigid'?edge.velocity:edge.pressure,0);
      measure('collocated.'+boundary+'.endComplement',boundary==='rigid'?'pressure':'velocity',
        boundary==='rigid'?edge.pressure:edge.velocity,boundary==='rigid'?1:1/Z);
    }
    invariant('collocated.inputUntouched',init.time===0&&init.pressure[source]===1&&p[receiver]===0);
    diagnostics.collocated={cfg,source,receiver,observation,damping};
  }
  return {checks, diagnostics};
}
