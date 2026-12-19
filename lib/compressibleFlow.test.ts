/** Isolated, deterministic verification for 追274; no implicit product decision. */
export interface FlowCheck {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}

function flowCheck(
  metric: string, observed: number | null, expected: number | null,
  tolerances: Readonly<Record<string, number>>, reason: string | null = null,
): FlowCheck {
  const tolerance = Object.prototype.hasOwnProperty.call(tolerances, metric)
    ? tolerances[metric] ?? null : null;
  if (tolerance !== null && (!Number.isFinite(tolerance) || tolerance < 0)) {
    throw new RangeError('Invalid absolute tolerance: ' + metric);
  }
  if (expected !== null && !Number.isFinite(expected)) throw new RangeError('Invalid reference: ' + metric);
  if (observed === null || !Number.isFinite(observed)) {
    return { metric, observed: null, expected, error: null, tolerance, pass: null,
      reason: reason ?? 'observation-unavailable' };
  }
  if (expected === null) {
    return { metric, observed, expected, error: null, tolerance, pass: null, reason: reason ?? 'descriptive-only' };
  }
  const error = Math.abs(observed - expected);
  if (!Number.isFinite(error)) {
    return { metric, observed, expected, error: null, tolerance, pass: null,
      reason: reason ?? 'difference-not-finite' };
  }
  return { metric, observed, expected, error, tolerance,
    pass: tolerance === null ? null : error <= tolerance, reason };
}
/** Independent infinite-line Sod oracle. No production flux, conversion or step calls.
 *  Left fan / contact / right shock only, not a general Riemann solver.
 *  Euler equations and wave curves: https://www.clawpack.org/riemann_book/html/Euler.html
 */
type SodTrace = Readonly<{ rho: number; u: number; p: number }>;

export function sodReference(gamma = 1.4) {
  if (!Number.isFinite(gamma) || gamma <= 1) throw new RangeError('Sod: gamma must exceed one');
  const left = Object.freeze({ rho: 1, u: 0, p: 1 });
  const right = Object.freeze({ rho: 0.125, u: 0, p: 0.1 });
  const gm = gamma - 1, gp = gamma + 1, a = gm / gp, beta = 2 / gp;
  const cL = Math.sqrt(gamma * left.p / left.rho);
  // At p*, the left isentropic and right shock curves give the same velocity.
  const uFan = (p: number) => -2 * cL / gm * Math.expm1((gm / (2 * gamma)) * Math.log(p / left.p));
  const speed = (p: number) => Math.sqrt((gp * p + gm * right.p) / (2 * right.rho));
  const uShock = (p: number) => (p - right.p) / (right.rho * speed(p));
  let lo: number = right.p, hi: number = left.p;
  // Bisection to adjacent representable pressures. Not an acceptance threshold.
  for (;;) {
    const m = lo + (hi - lo) / 2;
    if (m === lo || m === hi) break;
    if (uFan(m) > uShock(m)) lo = m;
    else hi = m;
  }
  const pStar = (lo + hi) / 2, uStar = uShock(pStar);
  const leftStar = Object.freeze({ rho: left.rho * (pStar / left.p) ** (1 / gamma), u: uStar, p: pStar });
  const ratio = pStar / right.p;
  const rightStar = Object.freeze({ rho: right.rho * (ratio + a) / (1 + a * ratio), u: uStar, p: pStar });
  const headSpeed = -cL, tailSpeed = uStar - Math.sqrt(gamma * pStar / leftStar.rho);
  const contactSpeed = uStar, shockSpeed = speed(pStar);
  if (!(right.p < pStar && pStar < left.p && headSpeed < tailSpeed && tailSpeed < contactSpeed &&
        contactSpeed < shockSpeed && Number.isFinite(shockSpeed)))
    throw new RangeError('Sod: wave speeds not resolved');

  function fan(xi: number): SodTrace {
    const u = beta * (xi + cL);
    const logRatio = Math.log1p(-gm * u / (2 * cL));
    return { rho: left.rho * Math.exp((2 / gm) * logRatio), u,
      p: left.p * Math.exp((2 * gamma / gm) * logRatio) };
  }
  function check(x: number, t: number, x0: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(x0) || !(Number.isFinite(t) && t >= 0))
      throw new RangeError('Sod: invalid coordinate or time');
  }

  /** Pointwise traces are right-continuous at jumps. */
  function sample(x: number, t: number, x0: number): SodTrace {
    check(x, t, x0);
    if (t === 0) return x < x0 ? left : right;
    if (x < x0 + headSpeed * t) return left;
    if (x < x0 + tailSpeed * t) return fan((x - x0) / t);
    if (x < x0 + contactSpeed * t) return leftStar;
    return x < x0 + shockSpeed * t ? rightStar : right;
  }

  /** Primitive of the mean conserved state, NOT a mean of primitive values.
   * Split at all waves. Inside the fan, self-similarity gives (xi U - F)' = U.
   * Evaluate this antiderivative by divided differences so that tiny cells do
   * not require subtraction of two nearly equal total energies.
   */
  function cellAverage(xa: number, xb: number, t: number, x0: number): SodTrace {
    check(xa, t, x0);
    const width = xb - xa;
    if (!(width > 0 && Number.isFinite(width) && Number.isFinite(xb)))
      throw new RangeError('Sod: invalid cell interval');
    const cut = (s: number) => Math.max(xa, Math.min(xb, x0 + s * t));
    const head = cut(headSpeed), tail = cut(tailSpeed), contact = cut(contactSpeed), shock = cut(shockSpeed);
    let rho = 0, mom = 0, energy = 0;
    function plateau(dx: number, q: SodTrace): void {
      const w = dx / width;
      rho += w * q.rho;
      mom += w * q.rho * q.u;
      energy += w * (q.p / gm + 0.5 * q.rho * q.u * q.u);
    }
    plateau(head - xa, left);
    plateau(contact - tail, leftStar);
    plateau(shock - contact, rightStar);
    plateau(xb - shock, right);
    if (tail > head) {
      const span = (tail - head) / t;
      const l = fan((head - x0) / t), r = fan((tail - x0) / t);
      const c = cL - 0.5 * gm * l.u;
      const logC = Math.log1p(-a * span / c);
      // d(...) is the secant slope in xi; u' = beta, c' = -a.
      const dr = l.rho * Math.expm1((2 / gm) * logC) / span;
      const dp = l.p * Math.expm1((2 * gamma / gm) * logC) / span;
      const dm = l.u * dr + r.rho * beta;
      const dE = dp / gm + 0.5 * (l.u * dm + r.rho * r.u * beta);
      const w = (tail - head) / width;
      // F = u U + (0,p,pu), so Umean = a Uright - c_left dU - (0,dp,d(pu)).
      rho += w * (a * r.rho - c * dr);
      mom += w * (a * r.rho * r.u - c * dm - dp);
      energy += w * (a * (r.p / gm + 0.5 * r.rho * r.u ** 2) - c * dE - l.u * dp - r.p * beta);
    }
    const u = mom / rho, p = gm * (energy - 0.5 * mom * u);
    if (!(rho > 0 && p > 0 && Number.isFinite(rho) && Number.isFinite(u) && Number.isFinite(p)))
      throw new RangeError('Sod: cell mean outside resolved range');
    return { rho, u, p };
  }
  return { left, right, leftStar, rightStar, pStar, uStar, headSpeed, tailSpeed,
    contactSpeed, shockSpeed, sample, cellAverage };
}

import * as sodPic from './compressibleFlow.ts';

type SodKey = 'rho' | 'u' | 'p' | 'theta';
function sodScalar(q: sodPic.Primitive, key: SodKey): number {
  return key === 'theta' ? q.p / q.rho : q[key]; // R_specific T; not absolute kelvins
}

/** Standard, undisturbed open-tube Sod test. The numerical solver never sees the oracle. */
export function runSod(tolerances: Readonly<Record<string, number>> = {}): FlowCheck[] {
  const rows: FlowCheck[] = [];
  const n = 256, x0 = 0.5, gamma = 1.4, first = 0.15, end = 0.2;
  const ref = sodReference(gamma);
  const { left, right, leftStar, rightStar } = ref;
  const keys = ['rho', 'u', 'p', 'theta'] as const;
  for (const mesh of ['fixed', 'lagrangian'] as const) {
    const record = (name: string, v: number | null, refValue: number | null, why?: string) => {
      rows.push(flowCheck('sod.' + mesh + '.' + name, v, refValue, tolerances,
        v == null || refValue == null ? why ?? 'missing-or-ambiguous-crossing' : null));
    };
    const faces = Float64Array.from({length:n+1}, (_, j) => j/n);
    const initial = Array.from({length:n}, (_, j) => j < n/2 ? left : right);
    let state = sodPic.createFlow({gamma, cfl:0.75, boundary:'open', mesh}, faces, initial);
    function advanceTo(t: number) {
      while (state.time < t) {
        const next = sodPic.stepFlow(state, t - state.time).state;
        if (!(next.time > state.time)) throw new Error('Sod clock did not advance');
        state = next;
      }
    }
    // Independent signed jumps. Windows and levels are defined before seeing the run.
    // Count crossings, do not select the one nearest a known front.
    function inspect(full: boolean) {
      const t = state.time, x = (s: number) => x0 + s*t;
      const h = x(ref.headSpeed), b = x(ref.tailSpeed), c = x(ref.contactSpeed), d = x(ref.shockSpeed);
      if (!(0 < h && h < b && b < c && c < d && d < 1)) throw new Error('Invalid Sod windows');
      const xl = state.faces;
      const centers = Array.from({length:n}, (_, j) => (xl[j]! + xl[j+1]!) / 2);
      const num = centers.map((_, j) => sodPic.readCell(state,j));
      const exact = centers.map((_, j) => ref.cellAverage(xl[j]!,xl[j+1]!,t,x0));
      if (full) {
        for (const k of keys) {
          let l1 = 0, linf = 0;
          for (let j = 0; j < n; j++) {
            const e = Math.abs(sodScalar(num[j]!, k) - sodScalar(exact[j]!, k));
            l1 += e * (xl[j+1]! - xl[j]!);
            linf = Math.max(linf, e);
          }
          record(k+'.L1', l1, 0);
          record(k+'.Linf', linf, 0);
        }
      }
      function level(q: readonly sodPic.Primitive[], k: SodKey, lo: number, hi: number,
                     target: number, direction: number): number | null {
        let crossing: number | null = null, last = -1, yLast = 0;
        for (let j = 0; j < n; j++) {
          if (centers[j]! < lo || centers[j]! > hi) continue;
          const y = direction * (sodScalar(q[j]!,k) - target);
          if (y === 0) continue;
          if (last < 0 && y > 0) return null;
          if (last >= 0 && (y < 0) !== (yLast < 0)) {
            if (crossing != null || y < 0 || j - last > 2) return null;
            crossing = j - last === 2 ? centers[j-1]! :
              centers[last]! + (centers[j]! - centers[last]!) * (-yLast / (y - yLast));
          }
          last = j; yLast = y;
        }
        return crossing;
      }
      // Mark shock in p, u and rho; contact in rho and thermal proxy (p and u are continuous).
      const midpoint = (c+d)/2;
      function jump(name: string, k: SodKey, q0: sodPic.Primitive, q1: sodPic.Primitive,
                    lo: number, hi: number, refX: number) {
        const a0 = sodScalar(q0,k), change = sodScalar(q1,k) - a0;
        const read = (q: readonly sodPic.Primitive[], f: number) =>
          level(q,k,lo,hi,a0+change*f,Math.sign(change));
        const width = (q: readonly sodPic.Primitive[]) => {
          const x10 = read(q,0.1), x90 = read(q,0.9);
          return x10 == null || x90 == null || x90 <= x10 ? null : x90 - x10;
        };
        const location = read(num,0.5);
        if (full) {
          record(name+'.'+k+'.x50', location, refX);
          // Compare the same meter on the same physical cells. A discontinuity may
          // already have a finite apparent width after cell averaging and interpolation.
          record(name+'.'+k+'.width10to90', width(num), width(exact),
            'missing-or-ambiguous-width-in-simulation-or-projected-reference');
        }
        return location;
      }
      const shock = (k: SodKey) => jump('shock', k, rightStar, right, midpoint, (1+d)/2, d);
      const contact = (k: SodKey) => jump('contact', k, leftStar, rightStar, (b+c)/2, midpoint, c);
      const front = shock('p'), surface = contact('rho');
      if (full) { shock('rho'); shock('u'); contact('theta'); }

      // In the left fan u is linear in similarity coordinate; p follows an
      // isentrope. Recover both edges from interior levels, not a slope cutoff.
      function fan(key: 'u' | 'p') {
        const aL = Math.sqrt(gamma*left.p/left.rho);
        function read(f: number) {
          const velocity = left.u + f*(leftStar.u-left.u);
          const pressure = left.p * (1-(gamma-1)*(velocity-left.u)/(2*aL)) ** (2*gamma/(gamma-1));
          return level(num,key,h/2,(b+c)/2,key === 'p' ? pressure : velocity,key === 'p' ? -1 : 1);
        }
        const a = read(0.1), z = read(0.9);
        const span = a != null && z != null && z > a ? (z-a)/0.8 : null;
        const head = a == null || span == null ? null : a - span*0.1;
        const tail = z == null || span == null ? null : z + span*0.1;
        if (full) {
          record('fan.'+key+'.head', head, h);
          record('fan.'+key+'.tail', tail, b);
          record('fan.'+key+'.physicalSpan', span, b-h);
        }
        return {head,tail};
      }
      const edges = fan('u');
      if (full) fan('p');
      return {shock:front, contact:surface, ...edges, time:t, num, xl, h,b,c,d};
    }
    advanceTo(first);
    const early = inspect(false);
    advanceTo(end);
    const late = inspect(true);
    const velocity = (k: 'shock' | 'contact' | 'head' | 'tail', expected: number) => {
      const a = early[k], b = late[k];
      const v = a == null || b == null ? null : (b-a)/(late.time-early.time);
      record(k+'.speed',v,expected);
      return v;
    };
    const shockSpeed = velocity('shock',ref.shockSpeed);
    velocity('contact',ref.contactSpeed);
    velocity('head',ref.headSpeed);
    velocity('tail',ref.tailSpeed);

    // Central third of each plateau; integrate overlap lengths on the evolving mesh.
    function plateau(lo: number, hi: number): sodPic.Primitive {
      const a = lo + (hi-lo)/3, z = hi - (hi-lo)/3;
      let rho = 0, u = 0, p = 0, length = 0;
      for (let j = 0; j < n; j++) {
        const dx = Math.max(0, Math.min(z,late.xl[j+1]!) - Math.max(a,late.xl[j]!));
        const q = late.num[j]!;
        rho += dx*q.rho; u += dx*q.u; p += dx*q.p; length += dx;
      }
      if (!(length > 0)) throw new Error('Empty plateau');
      return {rho:rho/length,u:u/length,p:p/length};
    }
    const L = plateau(0,late.h), Ls = plateau(late.b,late.c);
    const Rs = plateau(late.c,late.d), R = plateau(late.d,1);
    for (const k of keys) {
      const diff = (l:sodPic.Primitive, r:sodPic.Primitive) => sodScalar(r,k) - sodScalar(l,k);
      record('fan.'+k+'.jump', diff(L,Ls), diff(left,leftStar));
      record('contact.'+k+'.jump', diff(Ls,Rs), diff(leftStar,rightStar));
      record('shock.'+k+'.jump', diff(Rs,R), diff(rightStar,right));
    }
    // Local RH residual [F] - s[U] from measured plateau jumps and independent
    // two-time shock speed, not from the analytic speed or the HLLC wave estimate.
    if (shockSpeed == null) {
      for (const k of ['mass','momentum','energy']) record('shock.RH.'+k,null,0,'missing-shock-speed');
    } else {
      const flux = (q: sodPic.Primitive, speed: number) => {
        const E = q.p/(gamma-1) + 0.5*q.rho*q.u*q.u;
        return {mass:q.rho*(q.u-speed),momentum:q.rho*q.u*(q.u-speed)+q.p,
          energy:E*(q.u-speed)+q.p*q.u};
      };
      const l = flux(Rs,shockSpeed), r = flux(R,shockSpeed);
      for (const k of ['mass','momentum','energy'] as const)
        record('shock.RH.'+k,r[k]-l[k],0);
    }
  }
  return rows;
}

import * as budgetPic from './compressibleFlow.ts';

/** No numerical acceptance defaults. Pressure routing below is a discrete API contract. */
export function runBudgets(tolerances: Readonly<Record<string, number>> = {}): FlowCheck[] {
  const rows: FlowCheck[] = [];
  const components = ['mass', 'momentum', 'energy'] as const;
  const record = (key: string, value: number, target: number | null) => {
    rows.push(flowCheck('budget.' + key, value, target, tolerances));
  };
  for (const sign of [-1, 1]) {
    for (const delta of [0, 0.5, 1, 1 + Number.EPSILON, 2]) {
      const result = budgetPic.classifyPressureBranch(sign * delta, 100);
      if (result !== (delta <= 1 ? 'acoustic' : 'compressible'))
        throw new Error('Incorrect pressure branch for signed delta ' + sign * delta);
    }
  }

  function checkSod(config: budgetPic.FlowConfig): void {
    const n = 128, end = 0.2;
    const periodic = config.boundary === 'periodic';
    const name = config.mesh + '.' + config.boundary + '.sod.';
    const initial = budgetPic.createFlow(config,
      Float64Array.from({ length: n + 1 }, (_, i) => i / n),
      Array.from({ length: n }, (_, i) => i < n / 2
        ? { rho: 1, u: 0, p: 1 } : { rho: 0.125, u: 0, p: 0.1 }));
    let s = initial, peakMassChange = 0;
    const before = budgetPic.sumFlow(s);
    const left = [0, 0, 0], right = [0, 0, 0];
    const peak = [0, 0, 0], seam = [0, 0, 0];
    const edgePeak = { left: { rho: 0, u: 0, p: 0 }, right: { rho: 0, u: 0, p: 0 } };
    while (s.time < end) {
      const step = budgetPic.stepFlow(s, end - s.time);
      if (!(step.dt > 0 && step.state.time > s.time))
        throw new Error('Stationary clock in ' + name);
      s = step.state;
      const current = budgetPic.sumFlow(s);
      if (!periodic) {
        // Numerical diffusion can perturb endpoints before a continuum front
        // arrives. This is distinct from loss of conservation in the scheme.
        for (const side of ['left', 'right'] as const) {
          const cell = budgetPic.readCell(s, side === 'left' ? 0 : n - 1);
          const ref = side === 'left' ? { rho: 1, u: 0, p: 1 } : { rho: 0.125, u: 0, p: 0.1 };
          for (const key of ['rho', 'u', 'p'] as const)
            edgePeak[side][key] = Math.max(edgePeak[side][key], Math.abs(cell[key] - ref[key]));
        }
      }
      for (const j of [0, 1, 2] as const) {
        // Boundary fluxes are both oriented toward +x. Integrate what the
        // scheme actually used with each accepted physical time step.
        left[j] = left[j]! + step.dt * step.leftFlux[j];
        right[j] = right[j]! + step.dt * step.rightFlux[j];
        seam[j] = Math.max(seam[j]!, Math.abs(step.leftFlux[j] - step.rightFlux[j]));
        const balance = (current[j] - before[j]) - (left[j]! - right[j]!);
        peak[j] = Math.max(peak[j]!, Math.abs(balance));
      }
      if (config.mesh === 'lagrangian') {
        // Fixed open ends can exchange mass; do not impose material closure there.
        for (let i = periodic ? 0 : 1; i < (periodic ? n : n - 1); i++)
          peakMassChange = Math.max(peakMassChange,
            Math.abs(s.contents[i]![0] - initial.contents[i]![0]));
      }
    }
    const after = budgetPic.sumFlow(s);
    record(name + 'time', s.time, end);
    if (!periodic) {
      for (const side of ['left', 'right'] as const)
        for (const key of ['rho', 'u', 'p'] as const)
          record(name + side + '.edgeMaxChange.' + key, edgePeak[side][key], 0);
    }
    if (config.mesh === 'lagrangian') record(name + 'materialMassMaxChange', peakMassChange, 0);
    for (const j of [0, 1, 2] as const) {
      const prefix = name + components[j] + '.';
      const delta = after[j] - before[j];
      // Continuum reference only: x_head=.5−1.1832 t and x_shock≈.5+1.7522 t
      // remain inside the domain. Therefore both open boundary velocities
      // vanish but their pressure forces do not. Periodic Sod has an extra
      // Riemann problem at the seam and no external source of momentum.
      record(prefix + 'leftIntegral', left[j]!, periodic ? null : (j === 1 ? end : 0));
      record(prefix + 'rightIntegral', right[j]!, periodic ? null : (j === 1 ? 0.1 * end : 0));
      record(prefix + 'domainChange', delta, !periodic && j === 1 ? (1 - 0.1) * end : 0);
      record(prefix + 'balanceResidual', delta - (left[j]! - right[j]!), 0);
      record(prefix + 'peakAbsResidual', peak[j]!, 0);
      if (periodic) record(prefix + 'seamFluxMismatch', seam[j]!, 0);
    }
  }

  // Translating contact: nonzero velocity, constant u,p, density jump.
  // Integrate the exact translated density on each actual cell; no HLLC call
  // in the oracle. Nonuniform cells also expose integral-vs-density mixups.
  function checkContact(config: budgetPic.FlowConfig, u: number): void {
    const f = [0, 0.125, 0.375, 0.5, 0.75, 0.875, 1], n = f.length - 1;
    const moving = config.mesh === 'lagrangian', periodic = config.boundary === 'periodic';
    const p = 0.75, hi = 2, lo = 1;
    const name = config.mesh + '.' + config.boundary + '.contact.' + (u > 0 ? 'right.' : 'left.');
    const a = budgetPic.createFlow(config, f,
      f.slice(0, n).map(x => ({ rho: x < 0.5 ? hi : lo, p, u })));
    const { state: b, dt, leftFlux, rightFlux } = budgetPic.stepFlow(a, 1 / 64);
    const z = u * dt;
    const energy = (rho: number) => p / (config.gamma - 1) + 0.5 * rho * u * u;
    function flux(rho: number): budgetPic.Triple {
      return moving && periodic ? [0, p, p * u] :
        [rho * u, rho * u * u + p, (energy(rho) + p) * u];
    }
    const seamRho = u > 0 ? lo : hi;
    const l = flux(periodic ? seamRho : hi), r = flux(periodic ? seamRho : lo);
    const localError = [0, 0, 0];
    let faceError = 0, pError = 0, uError = 0;
    for (let i = 0; i <= n; i++) {
      const move = moving && (periodic || (i !== 0 && i !== n));
      faceError = Math.max(faceError, Math.abs(b.faces[i]! - (f[i]! + (move ? z : 0))));
      if (i === n) break;
      const x = b.faces[i]!, y = b.faces[i + 1]!, width = y - x;
      // Length covered by material initially at rho=hi, allowing seam wrap.
      let high = 0;
      if (periodic) {
        for (const off of [-1, 0, 1])
          high += Math.max(0, Math.min(y, off + z + 0.5) - Math.max(x, off + z));
      } else high = Math.max(0, Math.min(y, z + 0.5) - x);
      const m = hi * high + lo * (width - high);
      const exact: budgetPic.Triple = [m, m * u, p * width / (config.gamma - 1) + 0.5 * m * u * u];
      const owner = budgetPic.readElement(b, i);
      const actual: budgetPic.Triple = [owner.mass, owner.momentum, owner.energy];
      for (const j of [0, 1, 2] as const)
        localError[j] = Math.max(localError[j]!, Math.abs(actual[j] - exact[j]));
      const probe = budgetPic.observeFlow(b, (x + y) / 2);
      if (!probe || 'mass' in probe || 'momentum' in probe || 'energy' in probe)
        throw new Error('Missing or double-owning observation in ' + name);
      pError = Math.max(pError, Math.abs(probe.p - p));
      uError = Math.max(uError, Math.abs(probe.u - u));
    }
    for (const j of [0, 1, 2] as const) {
      const prefix = name + components[j] + '.';
      record(prefix + 'leftFlux', leftFlux[j], l[j]);
      record(prefix + 'rightFlux', rightFlux[j], r[j]);
      record(prefix + 'cellIntegralMaxError', localError[j]!, 0);
    }
    record(name + 'faceMaxError', faceError, 0);
    record(name + 'pressureMaxChange', pError, 0);
    record(name + 'velocityMaxChange', uError, 0);
  }

  for (const mesh of ['lagrangian', 'fixed'] as const)
    for (const boundary of ['open', 'periodic'] as const) {
      const config = { gamma: 1.4, cfl: 0.8, mesh, boundary };
      checkSod(config);
      checkContact(config, 0.375);
      checkContact(config, -0.375);
    }
  return rows;
}

/** Compare only explicitly tol-rated metrics; returns records, not an overall grade. */
export function runFlowChecks(tolerances: Readonly<Record<string, number>> = {}): FlowCheck[] {
  return [...runBudgets(tolerances), ...runSod(tolerances)];
}
