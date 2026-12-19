/**
 * 追274 — ideal-gas 1D Euler shock capture. No UI, persistent state or dependencies.
 * Triple is ordered (mass, momentum, total energy). At a face these are
 * fluxes per area, in the conversion functions they are densities per volume.
 */
export interface Primitive {
  readonly rho: number;
  readonly u: number;
  readonly p: number;
}
export type Triple = readonly [number, number, number];

function fluxCheckPrimitive(q: Primitive, gamma: number): void {
  if (!(Number.isFinite(gamma) && gamma > 1 &&
        Number.isFinite(q.u) && Number.isFinite(q.rho) && q.rho > 0 &&
        Number.isFinite(q.p) && q.p > 0))
    throw new RangeError('Ideal gas requires finite u, gamma > 1, rho > 0 and p > 0');
}

export function primitiveToConserved(q: Primitive, gamma: number): Triple {
  fluxCheckPrimitive(q, gamma);
  const momentum = q.rho * q.u, kinetic = 0.5 * momentum * q.u;
  const energy = q.p / (gamma - 1) + kinetic;
  if (!(Number.isFinite(energy) && energy > kinetic && Number.isFinite(momentum)))
    throw new RangeError('Nonrepresentable energy or momentum');
  return [q.rho, momentum, energy];
}

export function conservedToPrimitive(U: Triple, gamma: number): Primitive {
  const u = U[1] / U[0];
  const p = (gamma - 1) * (U[2] - 0.5 * U[1] * u);
  const q = { rho: U[0], u, p };
  fluxCheckPrimitive(q, gamma);
  return q;
}

function fluxInLab(q: Primitive, U: Triple): Triple {
  return [U[1], U[1] * q.u + q.p, (U[2] + q.p) * q.u];
}

/**
 * HLLC: for a material face use the contact-frame flux F* - S_M U*.
 * For a fixed face select the upwind state at x/t=0. The material face
 * follows the fluid, not a shock. Inadmissible fans fail explicitly;
 * no density/energy floors or hidden replacement with a different scheme.
 */
export function hllcFace(
  left: Primitive, right: Primitive, gamma: number, move: boolean,
): { flux: Triple; speed: number; signal: number } {
  if (typeof move !== 'boolean') throw new TypeError('move must be boolean');
  const UL = primitiveToConserved(left, gamma), UR = primitiveToConserved(right, gamma);
  const cL = Math.sqrt(gamma * (left.p / left.rho));
  const cR = Math.sqrt(gamma * (right.p / right.rho));
  if (!(cL > 0 && cR > 0 && Number.isFinite(cL) && Number.isFinite(cR)))
    throw new RangeError('Nonrepresentable sound speed');

  // Bound both acoustic cones; extend the shock-side estimate using PVRS.
  // This approximate pressure is used only for estimating outer wave speeds.
  const pv = 0.5 * (left.p + right.p)
    + 0.125 * (left.u - right.u) * (left.rho + right.rho) * (cL + cR);
  if (!Number.isFinite(pv)) throw new RangeError('Nonrepresentable wave estimate');
  const factor = (gamma + 1) / (2 * gamma);
  const qL = pv > left.p ? Math.sqrt(1 + factor * (pv / left.p - 1)) : 1;
  const qR = pv > right.p ? Math.sqrt(1 + factor * (pv / right.p - 1)) : 1;
  const sl = Math.min(left.u - cL * qL, right.u - cR);
  const sr = Math.max(right.u + cR * qR, left.u + cL);
  if (!(sl < sr && Number.isFinite(sl) && Number.isFinite(sr)))
    throw new RangeError('Invalid HLLC outer waves');
  function finish(flux: Triple, speed: number) {
    const signal = Math.max(Math.abs(sl - speed), Math.abs(sr - speed));
    if (!(signal > 0 && Number.isFinite(signal) && flux.every(Number.isFinite)))
      throw new RangeError('Nonrepresentable face flux or signal');
    return { flux, speed, signal };
  }
  if (!move && sl >= 0) return finish(fluxInLab(left, UL), 0);
  if (!move && sr <= 0) return finish(fluxInLab(right, UR), 0);

  // If u,p match, do not generate a pressure or velocity jump from rounding.
  if (left.u === right.u && left.p === right.p) {
    if (move) return finish([0, left.p, left.p * left.u], left.u);
    return finish(left.u >= 0 ? fluxInLab(left, UL) : fluxInLab(right, UR), 0);
  }
  const a = left.rho * (left.u - sl), b = right.rho * (sr - right.u);
  if (!(a > 0 && b > 0 && Number.isFinite(a + b)))
    throw new RangeError('Degenerate HLLC impedance');
  const sm = (a * left.u + b * right.u + (left.p - right.p)) / (a + b);
  // Common pressure from both Rankine–Hugoniot relations, in symmetric form.
  const ps = (b / (a + b)) * left.p + (a / (a + b)) * right.p
    + (a / (a + b)) * b * (left.u - right.u);
  if (!(sl < sm && sm < sr && ps > 0 && Number.isFinite(ps)))
    throw new RangeError('Invalid HLLC contact; strong rarefaction/vacuum out of scope');
  function star(q: Primitive, U: Triple, wave: number): Triple {
    const rho = q.rho * ((wave - q.u) / (wave - sm));
    const energy = ((wave - q.u) * U[2] - q.p * q.u + ps * sm) / (wave - sm);
    const state: Triple = [rho, rho * sm, energy];
    conservedToPrimitive(state, gamma); // reject nonphysical intermediate states
    return state;
  }
  const leftStar = star(left, UL, sl), rightStar = star(right, UR, sr);
  if (move) return finish([0, ps, ps * sm], sm);
  const Ustar = sm >= 0 ? leftStar : rightStar;
  return finish([Ustar[1], Ustar[1] * sm + ps, (Ustar[2] + ps) * sm], 0);
}

/** Unit cross-section. Values in contents are integrals, not point densities. */
export interface FlowConfig {
  readonly gamma: number;
  readonly cfl: number;
  readonly boundary: 'open' | 'periodic';
  readonly mesh: 'fixed' | 'lagrangian';
}

export interface FlowState {
  readonly config: FlowConfig;
  /** Ordered, unwrapped coordinates. Treat this typed array as read-only. */
  readonly faces: Float64Array;
  /** One owner per element: [mass, momentum, total energy]. */
  readonly contents: readonly Triple[];
  readonly time: number;
  /** Reference period retained across steps, rather than accumulated from widths. */
  readonly domainLength: number;
}

export interface FlowStep {
  readonly state: FlowState;
  readonly dt: number;
  /** Oriented to +x, per unit time. The signed net inflow is left minus right. */
  readonly leftFlux: Triple;
  readonly rightFlux: Triple;
}

export interface FlowElement extends Primitive {
  /** Persistent element label; not a tracer of matter across mass-exchanging faces. */
  readonly id: number;
  readonly x: number;
  readonly volume: number;
  readonly mass: number;
  readonly momentum: number;
  readonly energy: number;
  readonly internalEnergy: number; // specific
}

/** Host's 1% routing convention only. This function never changes a live solver. */
export function classifyPressureBranch(deltaP: number, p0: number): 'acoustic' | 'compressible' {
  if (!Number.isFinite(deltaP) || !Number.isFinite(p0) || !(p0 > 0))
    throw new RangeError('Expected finite pressure change and finite positive equilibrium pressure');
  return Math.abs(deltaP) <= p0 / 100 ? 'acoustic' : 'compressible';
}

function checkFlowConfig(c: FlowConfig): void {
  if (!(Number.isFinite(c.gamma) && c.gamma > 1 && Number.isFinite(c.cfl) && c.cfl > 0 && c.cfl <= 1) ||
      (c.boundary !== 'open' && c.boundary !== 'periodic') ||
      (c.mesh !== 'fixed' && c.mesh !== 'lagrangian'))
    throw new RangeError('Invalid gamma, CFL number, boundary or mesh');
}

function flowWidth(f: Float64Array, i: number): number {
  const dx = f[i + 1]! - f[i]!;
  if (!(dx > 0 && Number.isFinite(dx)))
    throw new RangeError('Invalid or crossed faces at element ' + i);
  return dx;
}

function flowPrimitive(q: Triple, width: number, gamma: number): Primitive {
  return conservedToPrimitive([q[0] / width, q[1] / width, q[2] / width], gamma);
}

export function createFlow(
  config: FlowConfig, faces: ArrayLike<number>, primitives: readonly Primitive[],
): FlowState {
  checkFlowConfig(config);
  const n = primitives.length;
  if (n < 1 || faces.length !== n + 1)
    throw new RangeError('Need n+1 faces for n>=1 initial states');
  const f = Float64Array.from(faces);
  const domainLength = f[n]! - f[0]!;
  if (!(domainLength > 0 && Number.isFinite(domainLength)))
    throw new RangeError('Invalid domain length');
  const contents: Triple[] = [];
  for (let i = 0; i < n; i++) {
    const dx = flowWidth(f, i);
    const u = primitiveToConserved(primitives[i]!, config.gamma);
    const q: Triple = [dx * u[0], dx * u[1], dx * u[2]];
    flowPrimitive(q, dx, config.gamma); // catch loss of positive internal energy on conversion
    contents.push(q);
  }
  return { config: Object.freeze({ ...config }), faces: f, domainLength, contents, time: 0 };
}

export function readCell(s: FlowState, i: number): Primitive {
  if (!Number.isInteger(i) || i < 0 || i >= s.contents.length)
    throw new RangeError('Element index outside mesh');
  return flowPrimitive(s.contents[i]!, flowWidth(s.faces, i), s.config.gamma);
}

/** A read-only view of an owner. Do not sum these views in addition to contents. */
export function readElement(s: FlowState, i: number): FlowElement {
  const q = readCell(s, i);
  const [mass, momentum, energy] = s.contents[i]!;
  const volume = flowWidth(s.faces, i);
  return { ...q, id: i, x: s.faces[i]! + volume / 2, volume,
    mass, momentum, energy, internalEnergy: q.p / q.rho / (s.config.gamma - 1) };
}

/** A non-owning point sample. Internal faces belong to the cell on their right. */
export function observeFlow(s: FlowState, x: number): Primitive | null {
  if (!Number.isFinite(x)) throw new RangeError('Non-finite probe coordinate');
  const n = s.contents.length, start = s.faces[0]!, end = s.faces[n]!;
  if (s.config.boundary === 'periodic') {
    if (x === end) x = start;
    else if (x < start || x >= end) {
      const r = (x - start) % s.domainLength;
      if (!Number.isFinite(r)) throw new RangeError('Periodic probe overflow');
      x = start + (r < 0 ? r + s.domainLength : r);
      if (x >= end) x = start;
    }
  } else if (x < start || x > end) return null;
  let lo = 0, hi = n;
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    if (s.faces[mid]! <= x) lo = mid; else hi = mid;
  }
  return readCell(s, lo);
}

/** Compensated sum over the owners only. */
export function sumFlow(s: FlowState): Triple {
  function sum(k: number): number {
    let a = 0, b = 0;
    for (const v of s.contents) {
      const x = v[k]!, t = a + x;
      b += Math.abs(a) >= Math.abs(x) ? (a - t) + x : (x - t) + a;
      a = t;
    }
    if (!Number.isFinite(a + b)) throw new RangeError('Non-finite integrated total');
    return a + b;
  }
  return [sum(0), sum(1), sum(2)];
}

/**
 * Explicit first-order Godunov update. Interior Lagrangian faces use the
 * HLLC contact speed: no mass flux, only pressure force and pressure work.
 * Open end faces are stationary transmissive cuts, so end elements can exchange
 * mass. A moving mesh may crowd a fixed end: stop rather than merge elements,
 * remap or silently make a nonpositive state positive. No shock tracking.
 */
export function stepFlow(s: FlowState, maxDt: number): FlowStep {
  const c = s.config, n = s.contents.length;
  checkFlowConfig(c);
  if (!(Number.isFinite(maxDt) && maxDt > 0 && Number.isFinite(s.time) && s.time >= 0 &&
      Number.isFinite(s.domainLength) && s.domainLength > 0 &&
      n >= 1 && s.faces.length === n + 1))
    throw new RangeError('Invalid flow state or maximum time step');
  const q = Array.from({ length: n }, (_, i) => readCell(s, i));
  const periodic = c.boundary === 'periodic', move = c.mesh === 'lagrangian';
  const facesFlux: ReturnType<typeof hllcFace>[] = [];
  // Each face is solved once. The endpoints on a periodic mesh are the same face.
  facesFlux.push(hllcFace(periodic ? q[n - 1]! : q[0]!, q[0]!, c.gamma, periodic && move));
  for (let j = 1; j < n; j++)
    facesFlux.push(hllcFace(q[j - 1]!, q[j]!, c.gamma, move));
  facesFlux.push(periodic ? facesFlux[0]! : hllcFace(q[n - 1]!, q[n - 1]!, c.gamma, false));

  let dt = maxDt;
  for (let i = 0; i < n; i++) {
    const left = facesFlux[i]!, right = facesFlux[i + 1]!;
    const width = flowWidth(s.faces, i);
    // Separate wave travel relative to the two faces from geometric closure.
    const closing = Math.max(0, left.speed - right.speed);
    const rate = left.signal + right.signal + closing;
    if (!(rate > 0 && Number.isFinite(rate))) throw new RangeError('Invalid signal speed');
    dt = Math.min(dt, c.cfl * width / rate);
  }
  const time = s.time + dt;
  if (!(dt > 0 && time > s.time && Number.isFinite(time)))
    throw new RangeError('Time step cannot advance the clock');
  const faces = new Float64Array(n + 1);
  for (let j = 0; j <= n; j++) faces[j] = s.faces[j]! + dt * facesFlux[j]!.speed;
  if (periodic && move) faces[n] = faces[0]! + s.domainLength;
  const contents: Triple[] = [];
  for (let i = 0; i < n; i++) {
    const width = flowWidth(faces, i);
    const before = s.contents[i]!, l = facesFlux[i]!.flux, r = facesFlux[i + 1]!.flux;
    const after: Triple = [
      before[0] + dt * (l[0] - r[0]),
      before[1] + dt * (l[1] - r[1]),
      before[2] + dt * (l[2] - r[2]),
    ];
    flowPrimitive(after, width, c.gamma); // reject invalid states, no pressure/density floor
    contents.push(after);
  }
  return { state: { config: c, faces, domainLength: s.domainLength, contents, time }, dt,
    leftFlux: facesFlux[0]!.flux, rightFlux: facesFlux[n]!.flux };
}
