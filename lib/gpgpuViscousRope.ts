// E05-S2 — viscous thread buckling twin (Cruickshank & Munson).
// Design: expanded-ruler/e05-s2-buckling-design-20261202.md
//
// An axisymmetric Newtonian viscous thread falls from a nozzle
// (radius a0) onto a plate and either spreads in stagnation flow
// or buckles (folding / coiling). The thread is a chain of material
// beads of fixed volume; radius follows volume conservation as the
// thread stretches and thins. Forces: gravity, extensional viscous
// tension (Trouton ratio 3), and a viscous bending resistance on
// each bead triple. Surface tension is zero (gamma = 0): the
// registered critical values are those of the surface-tension-free
// theory (Re_crit = 1.2; H/(2a0) = 4.810 folding, 7.663 coiling).
//
// Extrusion is prescribed: a fixed source bead at the nozzle holds
// the exit velocity v0 = Q / (pi a0^2); new beads are emitted on a
// length accumulator (v0 * t), so the volume rate is exactly Q.
// (A free youngest bead is dragged by the thread and over-extrudes
// — rehearsal finding, recorded in the implementation record.)
//
// Contact is a dragged state, not a freeze: a bead that reaches
// the surface enters contact, keeps its chain forces, and is
// slowed by plate friction (time constant TAU_C). The incoming
// thread can then push contact beads sideways — the motion that
// becomes the coil — while compression accumulates over the bend
// region instead of being relieved by instant removal. Freezing
// or deleting beads at first touch removes that feedback and no
// condition buckles (rehearsal finding). A bead's deposit position
// is recorded at first contact; contact beads are removed from
// the oldest end past a cap, and they form the surface later beads
// land on. A deterministic seed perturbation (lateral offset
// eps = 1e-3 a0, golden-angle phase per emitted bead) breaks the
// exact axial symmetry; buckling is the growth of that seed,
// stagnation flow its decay.
//
// Units: a0 = 1, nu = 1, g = 1. Q = pi * Re, v0 = Re.
// Deterministic: fixed dt, fixed order, no randomness.

export interface RopeParams {
  re: number;        // Reynolds number Q / (pi nu a0)
  height: number;    // nozzle height H (plate at y = 0)
  dt: number;        // fixed step
  maxDeposits: number;
  maxTime: number;
}

export const ROPE_DEFAULTS: RopeParams = {
  re: 0.3,
  height: 20,
  dt: 0.002,
  maxDeposits: 350,
  maxTime: 4000,
};

const A0 = 1;
const NU = 1;
const GRAV = 1;
const DELTA = 0.5;                       // bead spacing at the nozzle
const BEAD_VOLUME = Math.PI * A0 * A0 * DELTA;
const BEAD_MASS = BEAD_VOLUME;           // density 1
const SEED_EPS = 1e-3;                   // lateral seed at emission
const GOLDEN_ANGLE = 2.399963229728653;  // rad
const BEND_COEF_MAX = 60;                // bead-scale saturation
const TAU_C = 0.05;                      // plate-friction time constant (isotropic)
const CONTACT_CAP = 150;                 // contact beads kept in the chain

export interface RopeState {
  params: RopeParams;
  // Beads, youngest first. Index 0 is the fixed source bead at the
  // nozzle (prescribed position and velocity, never integrated).
  // Contact beads form the high-index tail.
  px: number[]; py: number[]; pz: number[];
  vx: number[]; vy: number[]; vz: number[];
  contact: boolean[];
  contactSince: number[];   // time of contact entry (-1 while falling)
  emitted: number;          // length accumulator for emission
  spawnCount: number;
  depositsX: number[];
  depositsZ: number[];
  time: number;
  steps: number;
  minRadius: number;
  allFinite: boolean;
}

export function createRope(params: Partial<RopeParams> = {}): RopeState {
  const p = { ...ROPE_DEFAULTS, ...params };
  // Entry validation (E05S2-3): runRope's loop advances only
  // through s.time += dt, so a non-positive or non-finite dt
  // would spin forever without depositing. Fail fast instead.
  if (!Number.isFinite(p.dt) || p.dt <= 0) {
    throw new Error(`createRope: dt must be positive and finite, got ${p.dt}`);
  }
  return {
    params: p,
    px: [0], py: [p.height], pz: [0],
    vx: [0], vy: [-p.re], vz: [0],
    contact: [false],
    contactSince: [-1],
    emitted: 0, spawnCount: 0,
    depositsX: [], depositsZ: [],
    time: 0, steps: 0, minRadius: Infinity, allFinite: true,
  };
}

/** Contact surface height at (x, z) for a bead of radius r:
 *  the plate (0) or the top of a contact bead within reach. */
function contactHeight(s: RopeState, radius: number[], x: number, z: number, r: number, self: number): number {
  let h = 0;
  for (let j = 1; j < s.px.length; j++) {
    if (!s.contact[j] || j === self) continue;
    const rr = r + radius[j];
    const dx = s.px[j] - x;
    if (dx > rr || dx < -rr) continue;
    const dz = s.pz[j] - z;
    if (dz > rr || dz < -rr) continue;
    const d2 = dx * dx + dz * dz;
    if (d2 < rr * rr) {
      const top = s.py[j] + Math.sqrt(rr * rr - d2);
      if (top > h) h = top;
    }
  }
  return h;
}

/** Self-collision among near-surface beads (non-adjacent pairs).
 *  Contact beads are anchored by plate friction, so a falling bead
 *  takes the full correction against one; two free beads split it. */
function resolveSelfCollision(s: RopeState, radius: number[]): void {
  const CELL = 2;
  const near: number[] = [];
  for (let i = 1; i < s.px.length; i++) if (s.py[i] < 8) near.push(i);
  if (near.length < 2) return;
  for (let pass = 0; pass < 2; pass++) {
    const grid = new Map<string, number[]>();
    for (const i of near) {
      const key = `${Math.floor(s.px[i] / CELL)},${Math.floor(s.pz[i] / CELL)}`;
      const arr = grid.get(key);
      if (arr) arr.push(i); else grid.set(key, [i]);
    }
    for (const i of near) {
      const cx = Math.floor(s.px[i] / CELL);
      const cz = Math.floor(s.pz[i] / CELL);
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gz = cz - 1; gz <= cz + 1; gz++) {
          const arr = grid.get(`${gx},${gz}`);
          if (!arr) continue;
          for (const j of arr) {
            if (j <= i || Math.abs(j - i) <= 1) continue;
            const dx = s.px[j] - s.px[i];
            const dy = s.py[j] - s.py[i];
            const dz = s.pz[j] - s.pz[i];
            const rr = radius[i] + radius[j];
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= rr * rr || d2 === 0) continue;
            const d = Math.sqrt(d2);
            const push = (rr - d) / d;
            const ci = s.contact[i], cj = s.contact[j];
            const wi = ci && !cj ? 0 : ci && cj ? 0.5 : 1;
            const wj = cj && !ci ? 0 : ci && cj ? 0.5 : 1;
            // When both are free, split evenly.
            const fi = ci || cj ? wi : 0.5;
            const fj = ci || cj ? wj : 0.5;
            s.px[i] -= dx * push * fi; s.py[i] -= dy * push * fi; s.pz[i] -= dz * push * fi;
            s.px[j] += dx * push * fj; s.py[j] += dy * push * fj; s.pz[j] += dz * push * fj;
          }
        }
      }
    }
  }
}

export function stepRope(s: RopeState): void {
  const { re, height, dt } = s.params;
  const v0 = re; // v0 = Q / (pi a0^2) = Re in these units

  // ── emission on the length accumulator. The while form
  // (E05S2-3) drains every whole DELTA: the old if spawned at
  // most one bead per step, so for v0 * dt >= 2 * DELTA the
  // surplus stayed in the accumulator forever and the emitted
  // flux lagged the inflow permanently.
  s.emitted += v0 * dt;
  while (s.emitted >= DELTA) {
    s.emitted -= DELTA;
    const phase = s.spawnCount * GOLDEN_ANGLE;
    const ox = SEED_EPS * Math.cos(phase);
    const oz = SEED_EPS * Math.sin(phase);
    s.px.splice(1, 0, ox); s.py.splice(1, 0, height - DELTA); s.pz.splice(1, 0, oz);
    s.vx.splice(1, 0, 0); s.vy.splice(1, 0, -v0); s.vz.splice(1, 0, 0);
    s.contact.splice(1, 0, false);
    s.contactSince.splice(1, 0, -1);
    s.spawnCount++;
  }
  const m = s.px.length;

  // ── segment geometry and bead radii (volume conservation).
  const segLen = new Array(Math.max(0, m - 1)).fill(0);
  for (let i = 0; i < m - 1; i++) {
    segLen[i] = Math.hypot(s.px[i + 1] - s.px[i], s.py[i + 1] - s.py[i], s.pz[i + 1] - s.pz[i]) || 1e-9;
  }
  const radius = new Array(m).fill(A0);
  for (let i = 1; i < m; i++) {
    const local = i === m - 1 ? segLen[m - 2] ?? DELTA : 0.5 * (segLen[i - 1] + segLen[i]);
    radius[i] = A0 * Math.sqrt(DELTA / Math.max(local, 1e-9));
    if (!s.contact[i] && radius[i] < s.minRadius) s.minRadius = radius[i];
  }

  const ax = new Array(m).fill(0);
  const ay = new Array(m).fill(-GRAV);
  const az = new Array(m).fill(0);
  ay[0] = 0;

  // ── extensional viscous tension per segment.
  for (let i = 0; i < m - 1; i++) {
    const dx = (s.px[i + 1] - s.px[i]) / segLen[i];
    const dy = (s.py[i + 1] - s.py[i]) / segLen[i];
    const dz = (s.pz[i + 1] - s.pz[i]) / segLen[i];
    const relVel = (s.vx[i + 1] - s.vx[i]) * dx + (s.vy[i + 1] - s.vy[i]) * dy + (s.vz[i + 1] - s.vz[i]) * dz;
    const strainRate = relVel / segLen[i];
    const aSeg = 0.5 * (radius[i] + radius[i + 1]);
    const tension = 3 * NU * Math.PI * aSeg * aSeg * strainRate; // force
    const fx = (tension / BEAD_MASS) * dx;
    const fy = (tension / BEAD_MASS) * dy;
    const fz = (tension / BEAD_MASS) * dz;
    ax[i] += fx; ay[i] += fy; az[i] += fz;
    ax[i + 1] -= fx; ay[i + 1] -= fy; az[i + 1] -= fz;
  }

  // ── viscous bending resistance per interior bead.
  for (let i = 1; i < m - 1; i++) {
    let tx = 0, ty = 0, tz = 0;
    for (const j of [i - 1, i]) {
      tx += (s.px[j + 1] - s.px[j]) / segLen[j];
      ty += (s.py[j + 1] - s.py[j]) / segLen[j];
      tz += (s.pz[j + 1] - s.pz[j]) / segLen[j];
    }
    const tn = Math.hypot(tx, ty, tz) || 1;
    tx /= tn; ty /= tn; tz /= tn;
    let ux = s.vx[i - 1] - 2 * s.vx[i] + s.vx[i + 1];
    let uy = s.vy[i - 1] - 2 * s.vy[i] + s.vy[i + 1];
    let uz = s.vz[i - 1] - 2 * s.vz[i] + s.vz[i + 1];
    const along = ux * tx + uy * ty + uz * tz;
    ux -= along * tx; uy -= along * ty; uz -= along * tz;
    const local = 0.5 * (segLen[i - 1] + segLen[i]);
    // The raw coefficient grows as a^4 / l^4 and diverges in the
    // extreme-compression corner below the bead's own scale; the
    // discrete element saturates there (part of the model form).
    const coefRaw = ((3 * Math.PI / 4) * NU * Math.pow(radius[i], 4)) / Math.pow(local, 4) / BEAD_MASS;
    const coef = Math.min(coefRaw, BEND_COEF_MAX);
    ax[i] += coef * ux; ay[i] += coef * uy; az[i] += coef * uz;
  }

  // ── plate friction for contact beads.
  for (let i = 1; i < m; i++) {
    if (!s.contact[i]) continue;
    ax[i] -= s.vx[i] / TAU_C;
    ay[i] -= s.vy[i] / TAU_C;
    az[i] -= s.vz[i] / TAU_C;
  }

  // ── integrate (semi-implicit Euler). Source fixed.
  for (let i = 1; i < m; i++) {
    s.vx[i] += ax[i] * dt; s.vy[i] += ay[i] * dt; s.vz[i] += az[i] * dt;
    s.px[i] += s.vx[i] * dt; s.py[i] += s.vy[i] * dt; s.pz[i] += s.vz[i] * dt;
    if (!Number.isFinite(s.px[i] + s.py[i] + s.pz[i])) s.allFinite = false;
  }

  // ── contact entry for falling beads reaching the surface.
  for (let i = 1; i < m; i++) {
    if (s.contact[i]) continue;
    if (s.py[i] > radius[i] + 5) continue; // far above any surface
    const ch = contactHeight(s, radius, s.px[i], s.pz[i], radius[i], i);
    if (s.py[i] <= ch + radius[i]) {
      s.py[i] = ch + radius[i];
      if (s.vy[i] < 0) s.vy[i] = 0;
      s.contact[i] = true;
      s.contactSince[i] = s.time;
      s.depositsX.push(s.px[i]);
      s.depositsZ.push(s.pz[i]);
    }
  }
  // ── contact beads rest on the plate itself.
  for (let i = 1; i < m; i++) {
    if (!s.contact[i]) continue;
    if (s.py[i] < radius[i]) {
      s.py[i] = radius[i];
      if (s.vy[i] < 0) s.vy[i] = 0;
    }
  }
  // ── self-collision (DEM) among near-surface beads: chain
  // neighbours overlap by construction (material elements), so
  // only non-adjacent pairs repel. This is what spreads the
  // landed heap sideways instead of letting it tower, and what
  // deflects the falling thread at the surface.
  resolveSelfCollision(s, radius);
  // ── cap the contact block from the far (oldest) end.
  let contactCount = 0;
  for (let i = 1; i < s.px.length; i++) if (s.contact[i]) contactCount++;
  while (contactCount > CONTACT_CAP && s.contact[s.contact.length - 1]) {
    s.px.pop(); s.py.pop(); s.pz.pop();
    s.vx.pop(); s.vy.pop(); s.vz.pop();
    s.contact.pop(); s.contactSince.pop();
    contactCount--;
  }

  s.time += dt;
  s.steps++;
}

export interface RopeRunResult {
  deposits: number;
  depositRadiusRms: number;   // over the observed deposits (after discard)
  buckled: boolean;
  minRadius: number;
  allFinite: boolean;
  time: number;
  hash: string;
}

const DISCARD_DEPOSITS = 100;

export function ropeDepositHash(s: RopeState): string {
  let h = 0x811c9dc5;
  const mix = (v: number) => {
    const x = Math.round(v * 1e9);
    h ^= (x & 0xffff) >>> 0; h = Math.imul(h, 0x01000193) >>> 0;
    h ^= ((x >> 16) & 0xffff) >>> 0; h = Math.imul(h, 0x01000193) >>> 0;
  };
  for (let i = 0; i < s.depositsX.length; i++) { mix(s.depositsX[i]); mix(s.depositsZ[i]); }
  return ('0000000' + h.toString(16)).slice(-8);
}

export function runRope(params: Partial<RopeParams> = {}): RopeRunResult {
  const s = createRope(params);
  while (s.depositsX.length < s.params.maxDeposits && s.time < s.params.maxTime && s.allFinite) {
    stepRope(s);
  }
  const observed = s.depositsX.slice(DISCARD_DEPOSITS);
  let rms = 0;
  for (let i = 0; i < observed.length; i++) {
    const r2 = observed[i] * observed[i] + s.depositsZ[DISCARD_DEPOSITS + i] ** 2;
    rms += r2;
  }
  rms = observed.length > 0 ? Math.sqrt(rms / observed.length) : 0;
  return {
    deposits: s.depositsX.length,
    depositRadiusRms: rms,
    buckled: rms > 0.5 * A0,
    minRadius: s.minRadius,
    allFinite: s.allFinite,
    time: s.time,
    hash: ropeDepositHash(s),
  };
}
