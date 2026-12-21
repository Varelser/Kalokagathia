/**
 * SDF stick (unit U1-7, XP section 2-11 / tyFlow section 5-24).
 *
 * The single resolution point for the stick (adhesion) feature
 * on the ANALYTIC SDF collider: a particle that reaches the
 * analytic SDF surface while moving toward it (or resting on
 * it) is captured, held at the capture anchor for the authored
 * hold time under whatever forces act on it, and then released
 * back into normal motion. J-6 section 3-6 fixes this shape —
 * stick is NOT DLA stickiness and NOT strong friction: the
 * capture is contact-triggered, the hold lasts the authored
 * duration, and the release returns the particle to the normal
 * motion law (verified as separate steps by the unit's tests).
 *
 * The unit's fixed design (record:
 * expanded-ruler/record-u1-7-stick-implementation-20261221.md,
 * commander determination Q1 = (alpha) C form):
 *
 *   - Twin implementation: the same state machine runs on the
 *     WebGL route (components/gpgpuStickPass.ts + the two sim
 *     shader variants) and on the WebGPU route (the WGSL stick
 *     kernel + the velocity / position kernel gates in
 *     lib/webgpuCompute.ts). The CPU twins below are the
 *     testable form both shader implementations mirror.
 *   - State: one texel per particle in a dedicated state
 *     texture (ping-pong) — xyz = anchor position, w =
 *     remaining hold seconds (w > 0 = held, w = 0 = free).
 *     Neither route has a spare channel to ride on (velocity
 *     w is the Kuramoto phase, position w is age), so the
 *     state gets its own pass, in the GpgpuContactPass shape.
 *   - Capture: at the state step, a free particle with
 *     sd <= captureDistance (the solid interior included) and
 *     normal velocity vn = dot(vel, n) <= 0 is captured; the
 *     anchor is the surface projection pos - n * sd and the
 *     remaining hold starts at holdSeconds. A held particle is
 *     never re-captured (its anchor stands).
 *   - Hold: the state step decrements the remaining hold by
 *     the step delta. While held, the velocity pass zeroes
 *     the particle's velocity at its tail and the position
 *     pass pins the position to the anchor as its last word.
 *   - Release: on the step the countdown reaches zero the
 *     position pin no longer applies; the velocity zeroing
 *     follows the state the velocity pass read (the previous
 *     step's), so the first fully free velocity is the step
 *     after — a fixed one-step lag, identical on both routes
 *     because both run velocity -> state -> position.
 *   - Hold break: a held particle whose frame-start position
 *     is farther than STICK_BREAK_EPSILON from its anchor
 *     (respawn, teleport, an external move) loses the hold at
 *     the state step. The position pin additionally skips a
 *     particle that respawned on the pin's own step, so a
 *     rebirth is never overridden by a stale anchor; the
 *     state step's distance test then clears the hold on the
 *     next step.
 *   - Scope: the ANALYTIC SDF only. The lattice colliders
 *     (mesh SDF / SDF expression), the terrain collider and
 *     the scene depth collider never capture — the capture
 *     test evaluates the analytic SDF only, structurally.
 *     RANGE NOTE (commander Q1): WebGPU consumption of the
 *     lattice colliders themselves is a separate platform
 *     unit; lattice configs keep routing to WebGL through the
 *     existing feature declarations, where stick still applies
 *     to the analytic SDF twin as authored.
 *   - Suppression: while a solver resolution the state pass
 *     cannot mirror stands (Verlet / Vellum / Rigid / the
 *     liquid solve / Grains projection — the contact pass's
 *     suppression family), the pass is suppressed and readers
 *     see the zero state (no holds). Replica stacks are not
 *     handed the pass at all (the contact pass precedent).
 *   - Default off: with the master key off nothing is built,
 *     no pass runs, and both routes keep their current
 *     behaviour byte-for-byte (WebGL: the stock shader
 *     strings; WebGPU: the uniform gate never fires).
 */
import type { ParticleConfig } from '../types';

/** Default hold duration (seconds) — the authored value the
 *  key ships with. */
export const SDF_STICK_DEFAULT_HOLD_SECONDS = 2.0;
/** Default capture distance (world units from the analytic
 *  surface; the solid interior always counts as contact). */
export const SDF_STICK_DEFAULT_CAPTURE_DISTANCE = 0.5;
/** A held particle farther than this (world units) from its
 *  anchor at the state step has been moved by something else
 *  (respawn / teleport) and loses the hold. The position pin
 *  writes the anchor bit-exactly, so a standing hold sits at
 *  distance ~0; this only absorbs float noise. Mirrored as a
 *  literal in the shader state steps. */
export const STICK_BREAK_EPSILON = 0.001;

export type SdfStickConfig = Pick<
  ParticleConfig,
  'gpgpuSdfEnabled' | 'gpgpuSdfStickEnabled' | 'gpgpuSdfStickHoldSeconds' | 'gpgpuSdfStickCaptureDistance'
>;

export interface ResolvedSdfStick {
  /** The feature stands: the master key is on AND the
   *  analytic SDF collider it attaches to is on. */
  active: boolean;
  /** Hold duration in seconds, clamped to [0.05, 120]. */
  holdSeconds: number;
  /** Capture distance in world units, clamped to [0, 10]. */
  captureDistance: number;
}

function clampStick(value: number, fallback: number, lo: number, hi: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(hi, Math.max(lo, value))
    : fallback;
}

export function resolveSdfStick(config: SdfStickConfig): ResolvedSdfStick {
  return {
    active: !!config.gpgpuSdfStickEnabled && !!config.gpgpuSdfEnabled,
    holdSeconds: clampStick(config.gpgpuSdfStickHoldSeconds, SDF_STICK_DEFAULT_HOLD_SECONDS, 0.05, 120),
    captureDistance: clampStick(config.gpgpuSdfStickCaptureDistance, SDF_STICK_DEFAULT_CAPTURE_DISTANCE, 0, 10),
  };
}

/** Whether the stick shader variants / WGSL gates stand at
 *  all (the master key only — the runtime liveness against
 *  the analytic SDF key is resolved per frame by the passes
 *  through resolveSdfStick). */
export function sdfStickKeyOn(config: Pick<ParticleConfig, 'gpgpuSdfStickEnabled'>): boolean {
  return !!config.gpgpuSdfStickEnabled;
}

// ---------------------------------------------------------------------------
// CPU twins of the shader law. The analytic SDF query mirrors
// the velocity / position shaders' block branch for branch
// (shape ids: 0 sphere, 1 box, 2 torus, 3 capsule, 4 gyroid —
// the SDF_SHAPE_IDS numbering).

export type StickVec3 = readonly [number, number, number];

export interface AnalyticSdfSpec {
  /** Shape id (SDF_SHAPE_IDS numbering). */
  shape: number;
  x: number;
  y: number;
  z: number;
  size: number;
}

export interface AnalyticSdfQuery {
  sd: number;
  nx: number;
  ny: number;
  nz: number;
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  return l > 0 ? [x / l, y / l, z / l] : [0, 0, 0];
}

function gyroidField(px: number, py: number, pz: number, spec: AnalyticSdfSpec): number {
  const k = Math.PI / Math.max(spec.size, 1.0);
  const qx = (px - spec.x) * k;
  const qy = (py - spec.y) * k;
  const qz = (pz - spec.z) * k;
  return Math.sin(qx) * Math.cos(qy) + Math.sin(qy) * Math.cos(qz) + Math.sin(qz) * Math.cos(qx);
}

function gyroidNormal(px: number, py: number, pz: number, spec: AnalyticSdfSpec): [number, number, number] {
  const k = Math.PI / Math.max(spec.size, 1.0);
  const qx = (px - spec.x) * k;
  const qy = (py - spec.y) * k;
  const qz = (pz - spec.z) * k;
  return normalize3(
    Math.cos(qx) * Math.cos(qy) - Math.sin(qz) * Math.sin(qx) + 0.0001,
    Math.cos(qy) * Math.cos(qz) - Math.sin(qx) * Math.sin(qy) + 0.0001,
    Math.cos(qz) * Math.sin(qx) - Math.sin(qy) * Math.sin(qz) + 0.0001,
  );
}

/** The analytic SDF query, branch-identical to the shaders'
 *  SDF block (including the +0.0001 normal nudges). */
export function analyticSdfQuery(spec: AnalyticSdfSpec, px: number, py: number, pz: number): AnalyticSdfQuery {
  const cx = spec.x;
  const cy = spec.y;
  const cz = spec.z;
  const size = spec.size;
  if (spec.shape === 0) {
    const dx = px - cx;
    const dy = py - cy;
    const dz = pz - cz;
    const [nx, ny, nz] = normalize3(dx + 0.0001, dy + 0.0001, dz + 0.0001);
    return { sd: Math.hypot(dx, dy, dz) - size, nx, ny, nz };
  }
  if (spec.shape === 1) {
    const qx = Math.abs(px - cx) - size;
    const qy = Math.abs(py - cy) - size;
    const qz = Math.abs(pz - cz) - size;
    const ox = Math.max(qx, 0);
    const oy = Math.max(qy, 0);
    const oz = Math.max(qz, 0);
    const sd = Math.hypot(ox, oy, oz) + Math.min(Math.max(qx, Math.max(qy, qz)), 0);
    const dx = px - cx;
    const dy = py - cy;
    const dz = pz - cz;
    const ddx = Math.abs(dx) - size;
    const ddy = Math.abs(dy) - size;
    const ddz = Math.abs(dz) - size;
    let n: [number, number, number];
    if (Math.max(ddx, Math.max(ddy, ddz)) > 0) {
      n = normalize3(
        Math.max(ddx, 0) * Math.sign(dx),
        Math.max(ddy, 0) * Math.sign(dy),
        Math.max(ddz, 0) * Math.sign(dz),
      );
    } else if (ddx > ddy && ddx > ddz) {
      n = [Math.sign(dx), 0, 0];
    } else if (ddy > ddz) {
      n = [0, Math.sign(dy), 0];
    } else {
      n = [0, 0, Math.sign(dz)];
    }
    return { sd, nx: n[0], ny: n[1], nz: n[2] };
  }
  if (spec.shape === 2) {
    const lx = px - cx;
    const ly = py - cy;
    const lz = pz - cz;
    const r2 = size * 0.35;
    const ringD = Math.hypot(lx, lz) - size;
    const sd = Math.hypot(ringD, ly) - r2;
    const lxz = Math.hypot(lx, lz) + 0.001;
    const [nx, ny, nz] = normalize3((lx / lxz) * ringD, ly, (lz / lxz) * ringD);
    return { sd, nx, ny, nz };
  }
  if (spec.shape === 4) {
    const sd = gyroidField(px, py, pz, spec) * size * 0.227;
    const [nx, ny, nz] = gyroidNormal(px, py, pz, spec);
    return { sd, nx, ny, nz };
  }
  // Capsule (shape 3 and any other id, as in the shaders).
  const yc = Math.min(size, Math.max(-size, py - cy));
  const dx = px - cx;
  const dy = py - cy - yc;
  const dz = pz - cz;
  const [nx, ny, nz] = normalize3(dx + 0.0001, dy + 0.0001, dz + 0.0001);
  return { sd: Math.hypot(dx, dy, dz) - size * 0.4, nx, ny, nz };
}

// ---------------------------------------------------------------------------
// The stick state machine. State layout: Float32Array of
// count * 4 — xyz anchor, w remaining hold seconds.

export function createStickState(count: number): Float32Array {
  return new Float32Array(count * 4);
}

/**
 * One state step, mirroring the shader state pass exactly:
 * reads the frame-start positions and the fresh velocities
 * (xyz triples in plain arrays), writes the next state.
 * `plan` is the resolved stick plan (an inactive plan clears
 * every hold — the shaders never run in that case; the twin
 * keeps the same result for direct callers).
 */
export function stepStickState(
  state: Float32Array,
  positions: ArrayLike<number>,
  velocities: ArrayLike<number>,
  delta: number,
  plan: ResolvedSdfStick,
  sdf: AnalyticSdfSpec,
): void {
  const count = state.length / 4;
  for (let i = 0; i < count; i++) {
    const si = i * 4;
    const pi = i * 3;
    const px = positions[pi];
    const py = positions[pi + 1];
    const pz = positions[pi + 2];
    let remaining = state[si + 3];
    let held = remaining > 0;
    if (held) {
      const dx = px - state[si];
      const dy = py - state[si + 1];
      const dz = pz - state[si + 2];
      if (Math.hypot(dx, dy, dz) > STICK_BREAK_EPSILON) held = false;
    }
    if (held) {
      remaining -= delta;
      if (remaining <= 0) {
        state[si] = 0;
        state[si + 1] = 0;
        state[si + 2] = 0;
        state[si + 3] = 0;
      } else {
        state[si + 3] = remaining;
      }
      continue;
    }
    // Free: the capture test (analytic SDF only).
    state[si] = 0;
    state[si + 1] = 0;
    state[si + 2] = 0;
    state[si + 3] = 0;
    if (!plan.active) continue;
    const q = analyticSdfQuery(sdf, px, py, pz);
    if (q.sd > plan.captureDistance) continue;
    const vn = velocities[pi] * q.nx + velocities[pi + 1] * q.ny + velocities[pi + 2] * q.nz;
    if (vn > 0) continue;
    state[si] = px - q.nx * q.sd;
    state[si + 1] = py - q.ny * q.sd;
    state[si + 2] = pz - q.nz * q.sd;
    state[si + 3] = plan.holdSeconds;
  }
}

/** The velocity pass's consumption twin: a held particle's
 *  velocity is zeroed at the velocity tail. */
export function stickVelocityOverride(state: ArrayLike<number>, index: number, vx: number, vy: number, vz: number): [number, number, number] {
  return state[index * 4 + 3] > 0 ? [0, 0, 0] : [vx, vy, vz];
}

/** The position pass's consumption twin: a held particle's
 *  position is pinned to the anchor as the position pass's
 *  last word — except on the step the particle respawned,
 *  where the rebirth stands. */
export function stickPositionPin(
  state: ArrayLike<number>,
  index: number,
  px: number,
  py: number,
  pz: number,
  respawned: boolean,
): [number, number, number] {
  const si = index * 4;
  return state[si + 3] > 0 && !respawned
    ? [state[si], state[si + 1], state[si + 2]]
    : [px, py, pz];
}
