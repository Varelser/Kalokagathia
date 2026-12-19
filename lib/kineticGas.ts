// 追257 | 追250の独立試作。3D3V・単一分子種、SI。表示・時計・保存の依存なし。
export type Vec3 = readonly [number, number, number];
export type Grid = readonly [number, number, number];
export interface Particle {
  readonly id: string;
  readonly position: Vec3; // m
  readonly velocity: Vec3; // m/s
  readonly weight: number; // represented molecule count
}
export interface GasState {
  readonly particles: readonly Particle[];
  readonly generation: number; // all particles belong to this snapshot
  readonly time: number; // s
}

export const BOLTZMANN = 1.380649e-23; // J/K, exact SI definition
export interface Rng {
  readonly version: string;
  readonly seed: number;
  next(): number; // uniform uint32 / 2^32, [0, 1)
}
export interface SeededRng extends Rng { readonly draws: number }
export const RNG_VERSION = "xoshiro128**-1.1/fmix32-weyl-v1";

// Local stream, no global seed. The version covers seed expansion and word mapping.
// Transition: Blackman & Vigna, https://prng.di.unimi.it/xoshiro128starstar.c
export function createRng(seed: number): SeededRng {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new RangeError("seed must be uint32");
  let cursor = seed;
  const word = () => {
    cursor = (cursor + 0x9e3779b9) >>> 0;
    let z = Math.imul(cursor ^ (cursor >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return z ^ (z >>> 16);
  };
  // A bijective mixer on distinct words cannot yield an all-zero state.
  let a = word(), b = word(), c = word(), d = word(), count = 0;
  return {
    seed, version: RNG_VERSION,
    get draws() { return count; },
    next() {
      if (count === Number.MAX_SAFE_INTEGER) throw new RangeError("draw counter exhausted");
      const p = Math.imul(b, 5);
      const u = Math.imul((p << 7) | (p >>> 25), 9) >>> 0;
      const t = b << 9;
      c ^= a; d ^= b; b ^= c; a ^= d; c ^= t;
      d = (d << 11) | (d >>> 21);
      count++;
      return u / 4294967296;
    }
  };
}

function requireVec(v: Vec3, name: string): void {
  if (v.length !== 3 || !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2]))
    throw new RangeError(name + " requires three finite components");
}
function checkBox(box: Vec3): void {
  requireVec(box, "box");
  if (box.some(x => x <= 0)) throw new RangeError("box lengths must be positive");
}
export function validateState(state: GasState): void {
  if (!Number.isSafeInteger(state.generation) || state.generation < 0 || !Number.isFinite(state.time))
    throw new RangeError("invalid generation or time");
  const ids = new Set<string>();
  for (const p of state.particles) {
    if (typeof p.id !== "string" || !p.id.length || ids.has(p.id))
      throw new RangeError("expected unique non-empty string IDs");
    ids.add(p.id);
    if (!(p.weight > 0 && Number.isFinite(p.weight))) throw new RangeError("invalid weight");
    requireVec(p.position, "position"); requireVec(p.velocity, "velocity");
  }
}
export function validateGrid(box: Vec3, grid: Grid): void {
  checkBox(box);
  requireVec(grid, "grid");
  if (grid.some(n => !Number.isSafeInteger(n) || n <= 0) || grid[0]*grid[1]*grid[2] > 0xffffffff)
    throw new RangeError("invalid dense grid dimensions");
}
export function cellVolume(box: Vec3, grid: Grid): number {
  validateGrid(box, grid);
  const volume = (box[0]/grid[0])*(box[1]/grid[1])*(box[2]/grid[2]);
  if (!(volume > 0 && Number.isFinite(volume))) throw new RangeError("cell volume out of range");
  return volume;
}

function periodic(x: number, L: number): number {
  if (!Number.isFinite(x)) throw new RangeError("coordinate overflow");
  const r = x % L;
  if (r === 0) return 0;
  if (r > 0) return r;
  const y = r + L;
  // A tiny negative displacement may round to L. Keep it in the last cell.
  return y < L ? y : L - Math.max(Number.MIN_VALUE, L * (Number.EPSILON / 2));
}
function indexOfCell(x: Vec3, box: Vec3, grid: Grid): number {
  const axis = (i: 0|1|2) => {
    const L = box[i], n = grid[i], y = periodic(x[i], L);
    let j = Math.min(n - 1, Math.floor((y/L) * n));
    // Compare with the represented boundaries of the right-open cells.
    // The scaled quotient alone can place an exact boundary one cell low.
    const edge = (k: number) => {
      const product = L*k;
      return Number.isFinite(product) ? product/n : L*(k/n);
    };
    if (j > 0 && y < edge(j)) j--;
    else if (j + 1 < n && y >= edge(j + 1)) j++;
    return j;
  };
  return axis(0) + grid[0] * (axis(1) + grid[1] * axis(2));
}
export function cellIndex(position: Vec3, box: Vec3, grid: Grid): number {
  validateGrid(box, grid);
  requireVec(position, "position");
  return indexOfCell(position, box, grid);
}

/** Collisionless branch: no RNG and no collision operator. Input is read-only. */
export function freeFlight(state: GasState, box: Vec3, dt: number): GasState {
  validateState(state); checkBox(box);
  const time = state.time + dt, generation = state.generation + 1;
  if (!(dt > 0 && Number.isFinite(time) && time > state.time && Number.isSafeInteger(generation)))
    throw new RangeError("flight must advance representable time and generation");
  const particles = state.particles.map((p): Particle => {
    const axis = (i: 0|1|2) => periodic(p.position[i] + p.velocity[i]*dt, box[i]);
    return { ...p, position: [axis(0), axis(1), axis(2)] };
  });
  return { particles, generation, time };
}

export interface CellDiagnostic {
  readonly index: number; // x fastest
  readonly generation: number;
  readonly time: number;
  readonly status: "empty" | "singleton" | "sampled";
  readonly sampleCount: number;
  readonly weightSum: number;
  readonly numberDensity: number; // 1/m³
  readonly massDensity: number; // kg/m³
  readonly meanVelocity: Vec3 | null;
  readonly pressureTensor: readonly [Vec3, Vec3, Vec3]; // Pa; kinetic, no flow contribution
  readonly temperature: number | null; // K; population second moment, not an equilibrium claim
}

/** Observation grid only. A singleton has a zero empirical variance, not evidence of zero thermal noise. */
export function diagnoseCells(state: GasState, box: Vec3, grid: Grid, mass: number): CellDiagnostic[] {
  validateState(state);
  if (!(mass > 0 && Number.isFinite(mass))) throw new RangeError("invalid molecule mass");
  const V = cellVolume(box, grid);
  const cells = Array.from({ length: grid[0]*grid[1]*grid[2] }, () => ({
    count: 0, W: 0, anchor: [0,0,0] as Vec3, ux: 0, uy: 0, uz: 0,
    xx: 0, yy: 0, zz: 0, xy: 0, xz: 0, yz: 0
  }));
  // Average in the first sample’s frame. Even when the absolute mean would
  // round to an endpoint, a large bulk drift should not become heat.
  for (const p of state.particles) {
    const a = cells[indexOfCell(p.position, box, grid)]!;
    if (!a.count) a.anchor = p.velocity;
    a.count++; a.W += p.weight;
    const f = p.weight/a.W, [vx,vy,vz] = p.velocity;
    a.ux += f*(vx-a.anchor[0]-a.ux);
    a.uy += f*(vy-a.anchor[1]-a.uy);
    a.uz += f*(vz-a.anchor[2]-a.uz);
  }
  for (const p of state.particles) {
    const a = cells[indexOfCell(p.position, box, grid)]!;
    const x = p.velocity[0]-a.anchor[0]-a.ux, y = p.velocity[1]-a.anchor[1]-a.uy;
    const z = p.velocity[2]-a.anchor[2]-a.uz, w = p.weight;
    a.xx += w*x*x; a.yy += w*y*y; a.zz += w*z*z;
    a.xy += w*x*y; a.xz += w*x*z; a.yz += w*y*z;
  }
  return cells.map((a, index): CellDiagnostic => {
    const n = a.W / V, rho = mass*n, factor = mass/V;
    const u: Vec3 = [a.anchor[0]+a.ux,a.anchor[1]+a.uy,a.anchor[2]+a.uz];
    const xx = factor*a.xx, yy = factor*a.yy, zz = factor*a.zz;
    const xy = factor*a.xy, xz = factor*a.xz, yz = factor*a.yz;
    const T = a.count ? (xx+yy+zz)/(3*n*BOLTZMANN) : null;
    if (![a.W,n,rho,...u,xx,yy,zz,xy,xz,yz].every(Number.isFinite) || (T !== null && !Number.isFinite(T))
        || (a.count && !(n > 0 && rho > 0)))
      throw new RangeError("cell moment out of range");
    return {
      index, generation: state.generation, time: state.time,
      status: !a.count ? "empty" : a.count === 1 ? "singleton" : "sampled",
      sampleCount: a.count, weightSum: a.W, numberDensity: n, massDensity: rho,
      meanVelocity: a.count ? u : null,
      pressureTensor: [[xx,xy,xz],[xy,yy,yz],[xz,yz,zz]], temperature: T
    };
  });
}


// ── Equal-weight hard spheres, direct simulation Monte Carlo (NTC) ──
export interface CollisionCounts {
  readonly candidates: number;
  readonly rejected: number;
  /** Accepted unordered pairs, NOT particle participations. */
  readonly accepted: number;
}
export interface CollisionResult {
  readonly state: GasState;
  readonly counts: CollisionCounts;
  /** Nonzero: discard the affected measurement, investigate and rerun. */
  readonly majorantRetries: number;
}

const COLLISION_BASE = 0x100000000;

function collisionDraw(rng: Rng): number {
  const x = rng.next();
  if (!(x >= 0 && x < 1)) throw new RangeError("RNG must return a draw in [0,1)");
  return x;
}

// Uniform integer even when n does not divide the RNG's 32-bit range.
function collisionIndex(n: number, rng: Rng): number {
  const stop = Math.floor(COLLISION_BASE / n) * n;
  // An injected, stuck stream must not loop forever. Never accept a
  // biased fallback index; the rejection probability per draw is < 1/2.
  for (let k = 0; k < 128; k++) {
    const word = Math.floor(collisionDraw(rng) * COLLISION_BASE);
    if (word < stop) return word % n;
  }
  throw new RangeError("RNG stuck in collision index rejection");
}

// Compare successive base-2^32 digits on ties: no minimum 1/2^32
// probability for a rare collision (or a very short step).
function collisionCoin(p: number, rng: Rng): boolean {
  if (!(p >= 0 && p <= 1)) throw new RangeError("invalid collision probability");
  while (p > 0 && p < 1) {
    const scaled = p * COLLISION_BASE;
    const digit = Math.floor(scaled);
    const word = Math.floor(collisionDraw(rng) * COLLISION_BASE);
    if (word !== digit) return word < digit;
    p = scaled - digit;
  }
  return p === 1;
}

function collisionRelative(a: Vec3, b: Vec3): number {
  const g = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  if (!Number.isFinite(g)) throw new RangeError("nonfinite relative speed");
  return g;
}

/** Equal-mass elastic pair. Uniform cosine and azimuth, not uniform polar angle. */
export function scatterElastic(a: Vec3, b: Vec3, rng: Rng): [Vec3, Vec3] {
  const g = collisionRelative(a, b);
  if (g === 0) return [a, b];
  const z = 2 * collisionDraw(rng) - 1;
  const phi = 2 * Math.PI * collisionDraw(rng);
  const r = 0.5 * g * Math.sqrt((1 - z) * (1 + z));
  const dx = r * Math.cos(phi), dy = r * Math.sin(phi), dz = 0.5 * g * z;
  const x = 0.5 * a[0] + 0.5 * b[0], y = 0.5 * a[1] + 0.5 * b[1], w = 0.5 * a[2] + 0.5 * b[2];
  const left: Vec3 = [x + dx, y + dy, w + dz];
  const right: Vec3 = [x - dx, y - dy, w - dz];
  if (!left.every(Number.isFinite) || !right.every(Number.isFinite))
    throw new RangeError("nonfinite postcollision velocity");
  return [left, right];
}

// In a cell with no transfers during collision, for ANY fixed u (here a
// running mean), g_ij² <= 2 Σ |v_i-u|². The sum is conserved for equal
// masses. The initial largest pair speed alone need not remain a bound.
function collisionBound(velocities: readonly Vec3[]): number {
  let x = 0, y = 0, z = 0, n = 0;
  for (const v of velocities) {
    ++n;
    x += (v[0] - x) / n;
    y += (v[1] - y) / n;
    z += (v[2] - z) / n;
  }
  let norm = 0;
  for (const v of velocities) norm = Math.hypot(norm, v[0] - x, v[1] - y, v[2] - z);
  const bound = Math.SQRT2 * norm * (1 + Math.sqrt(Number.EPSILON));
  if (!Number.isFinite(bound)) throw new RangeError("nonfinite collision majorant");
  return bound;
}

function collisionSweep(state: GasState, box: Vec3, grid: Grid, diameter: number,
                        dt: number, rng: Rng, maxCandidates: number, frozen: boolean): CollisionResult {
  validateState(state);
  validateGrid(box, grid);
  if (!(Number.isFinite(dt) && dt > 0 && Number.isFinite(diameter) && diameter > 0))
    throw new RangeError("positive finite collision interval and diameter required");
  if (!Number.isSafeInteger(maxCandidates) || maxCandidates < 0)
    throw new RangeError("invalid candidate budget");
  if (!frozen && !Number.isSafeInteger(state.generation + 1))
    throw new RangeError("generation overflow");
  const sigma = Math.PI * diameter * diameter, volume = cellVolume(box, grid);
  if (!(sigma > 0 && Number.isFinite(sigma) && volume > 0 && Number.isFinite(volume)))
    throw new RangeError("unrepresentable cross section or cell volume");

  // Map traversal is in first-encounter order; preserve input ID order for replay.
  const cells = new Map<number, number[]>();
  const particles = state.particles.slice();
  const weight = particles[0]?.weight;
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]!;
    if (p.weight !== weight) throw new RangeError("hard spheres require equal weights");
    const key = cellIndex(p.position, box, grid);
    const ids = cells.get(key);
    if (ids) ids.push(i); else cells.set(key, [i]);
  }

  let candidates = 0, accepted = 0, majorantRetries = 0, remaining = maxCandidates;
  for (const ids of cells.values()) {
    const n = ids.length;
    if (n < 2) continue;
    const initial = ids.map(i => particles[i]!.velocity);
    let bound = collisionBound(initial);
    if (bound === 0) continue;
    for (let attempt = 0; ; attempt++) {
      // E[candidates] = choose(n,2) * weight * (sigma * bound) * dt / V.
      const expected = (n * (n - 1) / 2) * weight! * (sigma * bound) * dt / volume;
      if (!(expected > 0 && expected <= Number.MAX_SAFE_INTEGER))
        throw new RangeError("candidate count out of numeric range");
      const whole = Math.floor(expected);
      const trials = whole + Number(collisionCoin(expected - whole, rng));
      if (trials > remaining) throw new RangeError("candidate budget exceeded; no partial state");
      remaining -= trials;
      const v = initial.slice();
      let hits = 0, exceeded = 0;
      for (let t = 0; t < trials; t++) {
        const i = collisionIndex(n, rng);
        const j0 = collisionIndex(n - 1, rng);
        const j = j0 >= i ? j0 + 1 : j0;
        const a = v[i]!, b = v[j]!;
        const g = collisionRelative(a, b);
        if (g > bound) { exceeded = g; break; }
        if (!collisionCoin(g / bound, rng)) continue;
        hits++;
        if (!frozen) [v[i], v[j]] = scatterElastic(a, b, rng);
      }
      if (exceeded > 0) {
        // Roll back the entire cell, including its counts. Never clip a
        // probability to one. Fresh draws; any retry invalidates inference.
        if (attempt !== 0) throw new RangeError("repeated collision majorant violation");
        bound = 2 * exceeded;
        majorantRetries++;
        continue;
      }
      candidates += trials;
      accepted += hits;
      if (!frozen && hits) ids.forEach((idx, j) => {
        particles[idx] = { ...particles[idx]!, velocity: v[j]! };
      });
      break;
    }
  }
  return {
    state: frozen ? state : { ...state, particles, generation: state.generation + 1 },
    counts: { candidates, accepted, rejected: candidates - accepted },
    majorantRetries,
  };
}

/** Call after freeFlight. Only generation advances; dt is that flight's duration.
 * Consumes the supplied RNG. On error no state is published; rewind RNG as well. */
export function collideHardSpheres(state: GasState, box: Vec3, grid: Grid, diameter: number,
                                   dt: number, rng: Rng, maxCandidates = Number.MAX_SAFE_INTEGER): CollisionResult {
  return collisionSweep(state, box, grid, diameter, dt, rng, maxCandidates, false);
}

/** B0 only: keep velocities frozen; compare accepted / dt against
 * weight * sigma / cellVolume times the sum of unordered within-cell speeds.
 * Give the probe a separate RNG stream. No flight, scatter or state change. */
export function probeHardSphereCandidates(state: GasState, box: Vec3, grid: Grid, diameter: number,
                                          dt: number, rng: Rng, maxCandidates = Number.MAX_SAFE_INTEGER): CollisionCounts {
  const result = collisionSweep(state, box, grid, diameter, dt, rng, maxCandidates, true);
  if (result.majorantRetries) throw new RangeError("frozen probe majorant violation");
  return result.counts;
}
