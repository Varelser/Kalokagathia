// Bubble deformation order (unit #447 BUBBLE-DEFORMATION-ORDER):
// can a bubble carry the HISTORY of the deformation it received
// underwater — including the ORDER of that deformation — across
// the classification transition into foam, so the order stays
// readable in the foam's brush stroke?
//
// The registered design (showcase-stage1/registration-447-
// bubble-deformation-order-20261219.md): a bubble is born with
// the symmetric matrix Q = I. Each step, the local velocity
// gradient L forms F = I + dt * L and Q <- F * Q * F^T. At the
// transition to the surface the matrix is projected onto the
// tangent plane and kept; afterwards it is carried with the
// surface's rotation. For drawing, the in-plane matrix is
// normalised to a constant determinant (so integrated
// brightness is equated across strokes and only the axis
// carries the signal). An isotropic Q has no axis to read.
//
// The analytic core is verified (registration §1): for the
// test shears X = [[1,1],[0,1]] and Y = [[1,0],[1,1]],
// X-then-Y gives Q = [[2,3],[3,5]] and Y-then-X gives
// Q = [[5,3],[3,2]] — same eigenvalues (trace 7, determinant
// 1), principal axes split to opposite sides of the diagonal.
// The dedicated test pins exactly this in the layer-B scene.
//
// Scope of this unit (isolated implementation, no wiring):
// - The input physical state is read-only. Q lives in this
//   module's own state region, apart from any solver array.
//   Nothing in the shipped solver, bake or renderer consumes
//   this module yet, which is what "optional, default off"
//   means here: with no consumer wired, the existing paths
//   are untouched byte-for-byte.
// - No registry key is registered by this unit.
//
// Plumbing status, measured against the shipped code at
// implementation time (registration §3 names these as the
// first checks of the implementation stage):
// - Gradient at a secondary particle's position: the APIC
//   affine path in lib/flip3d.ts computes exactly this
//   quantity for LIQUID particles (flip3dG2PTransfer under
//   scheme 'apic' returns the per-particle affine matrix,
//   the velocity gradient at the particle, exact for affine
//   fields), and the shipped FLIP3D shader keeps the affine
//   rows. But the kernel (flip3dApicAffine) and the stencil
//   are module-private, and the only secondary population,
//   whitewater foam, samples cell velocity / curl /
//   divergence at cells — no shipped path delivers a gradient
//   tensor at a secondary particle's position. This module
//   therefore carries the fetch itself
//   (bubbleDeformationGradientAt, the same B * D^-1
//   arithmetic over the same trilinear stencil and grid
//   layout as lib/flip3d.ts), so the layer-B verification
//   runs on the same arithmetic a wiring would use.
// - ID inheritance across the classification transition:
//   the product has no bubble / spray / foam classification
//   at all today (lib/whitewater.ts: one foam population, no
//   foam-vs-spray separation; foam slots are born from a
//   (slot, tick) hash probe of the field, not from a parent
//   particle). There is no transition in the shipped code
//   for an identity to be inherited across. In this module
//   the particle index IS the identity, and the projection
//   step is the inheritance point; which bubble's Q a future
//   foam slot receives is a wiring-stage decision, left open
//   on purpose (see the implementation record).
// - Surface basis continuity: shipped normals are computed
//   per spawn from the phi gradient (whitewater3dNormal);
//   no basis is carried anywhere. This module takes the
//   basis as an input at the transition and also provides a
//   deterministic basis rule (a function of the normal
//   alone, bubbleDeformationTangentBasis). Temporal
//   continuity of the basis (parallel transport between
//   frames) is likewise a wiring-stage concern.
//
// Singular deformations (registration §2-4): a history whose
// Q turns non-finite, degenerate (a zero eigenvalue — the
// Gram form F * Q * F^T reaches it only through a singular
// F), or ill-conditioned past BUBBLE_DEFORMATION_CONDITION_CAP
// is marked tainted with a reason code and excluded from the
// order evidence; the cause is recorded on the state, never
// silently absorbed.

/** Q components per particle: symmetric 3x3 as
 *  [xx, xy, xz, yy, yz, zz]. */
export const BUBBLE_DEFORMATION_Q_STRIDE = 6;
/** Tangent-plane Q components per particle: [uu, uv, vv]. */
export const BUBBLE_DEFORMATION_TAN_STRIDE = 3;

export const BUBBLE_PHASE_EMPTY = 0;
export const BUBBLE_PHASE_BUBBLE = 1;
export const BUBBLE_PHASE_FOAM = 2;

export const BUBBLE_TAINT_NONE = 0;
export const BUBBLE_TAINT_NONFINITE = 1;
export const BUBBLE_TAINT_DEGENERATE = 2;
export const BUBBLE_TAINT_CONDITION = 3;

/** Condition-number cap for the order evidence: a Q whose
 *  eigenvalue ratio exceeds this is excluded as singular
 *  (registration §2-4). Far above anything the layer-B scene
 *  produces (ratio 1 there); it only catches histories that
 *  have collapsed onto a line or a point. */
export const BUBBLE_DEFORMATION_CONDITION_CAP = 1e12;

export interface BubbleDeformationState {
  count: number;
  /** Symmetric 3x3 Q per particle, BUBBLE_DEFORMATION_Q_STRIDE
   *  per particle. The module's own region: solver arrays are
   *  never written. */
  q: Float64Array;
  /** BUBBLE_PHASE_* per particle. */
  phase: Uint8Array;
  /** 1 once the history is excluded from the order evidence. */
  tainted: Uint8Array;
  /** BUBBLE_TAINT_* per particle (NONE while untainted). */
  taintReason: Uint8Array;
  /** Projected tangent-plane Q per particle,
   *  BUBBLE_DEFORMATION_TAN_STRIDE per particle. Valid once
   *  the particle is in the FOAM phase. Stored raw (not
   *  normalised); normalisation happens in the read. */
  tanQ: Float64Array;
}

export function createBubbleDeformationState(count: number): BubbleDeformationState {
  const n = Math.max(0, Math.floor(count));
  return {
    count: n,
    q: new Float64Array(n * BUBBLE_DEFORMATION_Q_STRIDE),
    phase: new Uint8Array(n),
    tainted: new Uint8Array(n),
    taintReason: new Uint8Array(n),
    tanQ: new Float64Array(n * BUBBLE_DEFORMATION_TAN_STRIDE),
  };
}

const inRange = (state: BubbleDeformationState, index: number): boolean =>
  Number.isInteger(index) && index >= 0 && index < state.count;

/** Birth of a bubble: Q = I, phase BUBBLE, no taint, no
 *  tangent-plane reading yet. Returns false for an
 *  out-of-range index. */
export function bubbleDeformationSpawn(state: BubbleDeformationState, index: number): boolean {
  if (!inRange(state, index)) return false;
  const o = index * BUBBLE_DEFORMATION_Q_STRIDE;
  state.q[o] = 1; state.q[o + 1] = 0; state.q[o + 2] = 0;
  state.q[o + 3] = 1; state.q[o + 4] = 0; state.q[o + 5] = 1;
  const t = index * BUBBLE_DEFORMATION_TAN_STRIDE;
  state.tanQ[t] = 0; state.tanQ[t + 1] = 0; state.tanQ[t + 2] = 0;
  state.phase[index] = BUBBLE_PHASE_BUBBLE;
  state.tainted[index] = 0;
  state.taintReason[index] = BUBBLE_TAINT_NONE;
  return true;
}

/** Retire a slot back to EMPTY (its history is dropped). */
export function bubbleDeformationClear(state: BubbleDeformationState, index: number): void {
  if (!inRange(state, index)) return;
  state.phase[index] = BUBBLE_PHASE_EMPTY;
  state.tainted[index] = 0;
  state.taintReason[index] = BUBBLE_TAINT_NONE;
}

/** Eigenvalues of a symmetric 3x3 (components
 *  [xx, xy, xz, yy, yz, zz]), descending, by Jacobi
 *  rotations. Deterministic: fixed sweep count and pair
 *  order. */
function symmetric3Eigenvalues(
  xx: number, xy: number, xz: number, yy: number, yz: number, zz: number,
): [number, number, number] {
  const m = new Float64Array([
    xx, xy, xz,
    xy, yy, yz,
    xz, yz, zz,
  ]);
  const pairs: ReadonlyArray<readonly [number, number]> = [[0, 1], [0, 2], [1, 2]];
  for (let sweep = 0; sweep < 12; sweep++) {
    const off = Math.hypot(m[1], m[2], m[5]);
    if (!(off > 0)) break;
    for (const [p, q] of pairs) {
      const apq = m[p * 3 + q];
      if (apq === 0) continue;
      const app = m[p * 3 + p];
      const aqq = m[q * 3 + q];
      const tau = (aqq - app) / (2 * apq);
      const t = Math.sign(tau) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const mkp = m[k * 3 + p];
        const mkq = m[k * 3 + q];
        m[k * 3 + p] = c * mkp - s * mkq;
        m[k * 3 + q] = s * mkp + c * mkq;
      }
      for (let k = 0; k < 3; k++) {
        const mpk = m[p * 3 + k];
        const mqk = m[q * 3 + k];
        m[p * 3 + k] = c * mpk - s * mqk;
        m[q * 3 + k] = s * mpk + c * mqk;
      }
    }
  }
  const d = [m[0], m[4], m[8]];
  d.sort((a, b) => b - a);
  return [d[0], d[1], d[2]];
}

/** Mark a particle's history as excluded from the order
 *  evidence, with the cause on the state (registration §2-4). */
function markTainted(state: BubbleDeformationState, index: number, reason: number): void {
  state.tainted[index] = 1;
  state.taintReason[index] = reason;
}

/** One underwater step: F = I + dt * L, Q <- F * Q * F^T.
 *  `grad` is the local velocity gradient L, 9 components,
 *  row-major; it is read, never written. Only BUBBLE-phase
 *  particles integrate. Returns false when the step was not
 *  applied (wrong phase, bad index, or a non-finite input —
 *  in the last case the particle is tainted NONFINITE and Q
 *  is left as it was, so the recorded history stays the last
 *  finite one). A step whose result collapses (zero or
 *  negative eigenvalue, or an eigenvalue ratio past the cap)
 *  IS applied and the particle is tainted with the cause:
 *  the collapse is a fact about the history. */
export function bubbleDeformationStep(
  state: BubbleDeformationState,
  index: number,
  grad: ArrayLike<number>,
  dt: number,
): boolean {
  if (!inRange(state, index) || state.phase[index] !== BUBBLE_PHASE_BUBBLE) return false;
  if (!Number.isFinite(dt) || grad.length < 9) return false;
  for (let k = 0; k < 9; k++) {
    if (!Number.isFinite(grad[k])) {
      markTainted(state, index, BUBBLE_TAINT_NONFINITE);
      return false;
    }
  }
  const f = new Float64Array(9);
  for (let k = 0; k < 9; k++) f[k] = dt * grad[k];
  f[0] += 1; f[4] += 1; f[8] += 1;
  const o = index * BUBBLE_DEFORMATION_Q_STRIDE;
  const q = [
    [state.q[o], state.q[o + 1], state.q[o + 2]],
    [state.q[o + 1], state.q[o + 3], state.q[o + 4]],
    [state.q[o + 2], state.q[o + 4], state.q[o + 5]],
  ];
  // A = F * Q, then Q' = A * F^T.
  const a = new Float64Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      a[r * 3 + c] = f[r * 3] * q[0][c] + f[r * 3 + 1] * q[1][c] + f[r * 3 + 2] * q[2][c];
    }
  }
  const out = new Float64Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * f[c * 3] + a[r * 3 + 1] * f[c * 3 + 1] + a[r * 3 + 2] * f[c * 3 + 2];
    }
  }
  // Symmetrise explicitly: F * Q * F^T is symmetric up to
  // rounding, and the stored form is the symmetric matrix.
  const xx = out[0];
  const xy = (out[1] + out[3]) / 2;
  const xz = (out[2] + out[6]) / 2;
  const yy = out[4];
  const yz = (out[5] + out[7]) / 2;
  const zz = out[8];
  state.q[o] = xx; state.q[o + 1] = xy; state.q[o + 2] = xz;
  state.q[o + 3] = yy; state.q[o + 4] = yz; state.q[o + 5] = zz;
  if (![xx, xy, xz, yy, yz, zz].every(Number.isFinite)) {
    markTainted(state, index, BUBBLE_TAINT_NONFINITE);
    return true;
  }
  const [lMax, , lMin] = symmetric3Eigenvalues(xx, xy, xz, yy, yz, zz);
  if (!(lMax > 0) || lMin <= 0) {
    markTainted(state, index, BUBBLE_TAINT_DEGENERATE);
  } else if (lMax / lMin > BUBBLE_DEFORMATION_CONDITION_CAP) {
    markTainted(state, index, BUBBLE_TAINT_CONDITION);
  }
  return true;
}

/** The velocity gradient at an arbitrary position, from the
 *  grid velocity field — the APIC affine form C = B * D^-1
 *  with B = sum_i w_i v_i (x_i - x_p)^T and
 *  D = sum_i w_i (x_i - x_p)(x_i - x_p)^T over the trilinear
 *  stencil, the same arithmetic and grid layout as
 *  lib/flip3d.ts (cell index (z * n + y) * n + x, velocities
 *  interleaved xyz, positions in grid coordinates where cell
 *  centres sit at integer coordinates). For an affine grid
 *  field this reproduces its gradient exactly. A (near-)
 *  singular D yields the zero matrix (no sub-cell structure
 *  is observable there — the flip3d choice); a position whose
 *  stencil has no in-domain node yields null. The field is
 *  read, never written. This is the fetch a wiring uses to
 *  hand a secondary particle the liquid's gradient at the
 *  secondary particle's own position. */
export function bubbleDeformationGradientAt(
  gridVel: Float32Array,
  n: number,
  gx: number,
  gy: number,
  gz: number,
): Float64Array | null {
  const bx = Math.floor(gx);
  const by = Math.floor(gy);
  const bz = Math.floor(gz);
  const fx = gx - bx;
  const fy = gy - by;
  const fz = gz - bz;
  const B = new Float64Array(9);
  const D = new Float64Array(9);
  let nodes = 0;
  for (let oz = 0; oz <= 1; oz++) {
    for (let oy = 0; oy <= 1; oy++) {
      for (let ox = 0; ox <= 1; ox++) {
        const cx = bx + ox;
        const cy = by + oy;
        const cz = bz + oz;
        if (cx < 0 || cy < 0 || cz < 0 || cx >= n || cy >= n || cz >= n) continue;
        const w = (ox ? fx : 1 - fx) * (oy ? fy : 1 - fy) * (oz ? fz : 1 - fz);
        if (w <= 0) continue;
        nodes += 1;
        const cell = (cz * n + cy) * n + cx;
        const vx = gridVel[cell * 3];
        const vy = gridVel[cell * 3 + 1];
        const vz = gridVel[cell * 3 + 2];
        const d = [cx - gx, cy - gy, cz - gz];
        const v = [vx, vy, vz];
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 3; c++) {
            B[r * 3 + c] += w * v[r] * d[c];
            D[r * 3 + c] += w * d[r] * d[c];
          }
        }
      }
    }
  }
  if (nodes === 0) return null;
  const out = new Float64Array(9);
  const [a, b, c] = [D[0], D[1], D[2]];
  const [d, e, f] = [D[3], D[4], D[5]];
  const [g, h, i] = [D[6], D[7], D[8]];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return out;
  const inv = [
    (e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
  for (let r = 0; r < 3; r++) {
    for (let col = 0; col < 3; col++) {
      out[r * 3 + col] = B[r * 3] * inv[col]
        + B[r * 3 + 1] * inv[3 + col]
        + B[r * 3 + 2] * inv[6 + col];
    }
  }
  return out;
}

/** A deterministic tangent basis for a surface normal: the
 *  coordinate axis with the smallest absolute component of
 *  the (normalised) normal, orthogonalised against it, is U;
 *  V = normal x U, so U x V = normal. A function of the
 *  normal alone — the same normal always yields the same
 *  basis (the face-frame rule of lib/fractureInterface.ts).
 *  Returns null for a zero or non-finite normal. */
export function bubbleDeformationTangentBasis(
  normal: ArrayLike<number>,
): { u: Float64Array; v: Float64Array } | null {
  if (normal.length < 3) return null;
  const nx = normal[0];
  const ny = normal[1];
  const nz = normal[2];
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || !(len > 0)) return null;
  const n = [nx / len, ny / len, nz / len];
  let axis = 0;
  if (Math.abs(n[1]) < Math.abs(n[axis])) axis = 1;
  if (Math.abs(n[2]) < Math.abs(n[axis])) axis = 2;
  const a = [0, 0, 0];
  a[axis] = 1;
  const dot = a[0] * n[0] + a[1] * n[1] + a[2] * n[2];
  const ux = a[0] - dot * n[0];
  const uy = a[1] - dot * n[1];
  const uz = a[2] - dot * n[2];
  const ulen = Math.hypot(ux, uy, uz);
  if (!(ulen > 0)) return null;
  const u = [ux / ulen, uy / ulen, uz / ulen];
  const v = [
    n[1] * u[2] - n[2] * u[1],
    n[2] * u[0] - n[0] * u[2],
    n[0] * u[1] - n[1] * u[0],
  ];
  return { u: Float64Array.from(u), v: Float64Array.from(v) };
}

/** The classification transition: project Q onto the tangent
 *  plane spanned by (axisU, axisV) — Qt = [u^T Q u, u^T Q v;
 *  v^T Q u, v^T Q v] — and keep it as the foam's reading.
 *  This is the inheritance point: the foam particle's index
 *  is the bubble's index, and its Q is the bubble's Q, read
 *  in the plane. The basis vectors are normalised and
 *  re-orthogonalised (Gram–Schmidt) inside, so the stored
 *  reading does not depend on the caller's scaling of them;
 *  the normal is accepted for the caller's bookkeeping and
 *  is not re-derived here. Only BUBBLE-phase particles
 *  transition. A projected matrix that is non-finite or has
 *  no positive determinant taints the history with the
 *  cause; the transition itself still happens. Returns false
 *  (no state change) for a bad index, wrong phase, or a
 *  degenerate basis. */
export function bubbleDeformationProject(
  state: BubbleDeformationState,
  index: number,
  normal: ArrayLike<number>,
  axisU: ArrayLike<number>,
  axisV: ArrayLike<number>,
): boolean {
  if (!inRange(state, index) || state.phase[index] !== BUBBLE_PHASE_BUBBLE) return false;
  if (normal.length < 3 || axisU.length < 3 || axisV.length < 3) return false;
  const raw = [normal[0], normal[1], normal[2], axisU[0], axisU[1], axisU[2], axisV[0], axisV[1], axisV[2]];
  if (!raw.every(Number.isFinite)) return false;
  let ux = axisU[0];
  let uy = axisU[1];
  let uz = axisU[2];
  const ulen = Math.hypot(ux, uy, uz);
  if (!(ulen > 0)) return false;
  ux /= ulen; uy /= ulen; uz /= ulen;
  const dot = axisV[0] * ux + axisV[1] * uy + axisV[2] * uz;
  let vx = axisV[0] - dot * ux;
  let vy = axisV[1] - dot * uy;
  let vz = axisV[2] - dot * uz;
  const vlen = Math.hypot(vx, vy, vz);
  if (!(vlen > 0)) return false;
  vx /= vlen; vy /= vlen; vz /= vlen;
  const o = index * BUBBLE_DEFORMATION_Q_STRIDE;
  const q = [
    [state.q[o], state.q[o + 1], state.q[o + 2]],
    [state.q[o + 1], state.q[o + 3], state.q[o + 4]],
    [state.q[o + 2], state.q[o + 4], state.q[o + 5]],
  ];
  const quad = (a: number[], b: number[]): number => {
    const qa0 = q[0][0] * a[0] + q[0][1] * a[1] + q[0][2] * a[2];
    const qa1 = q[1][0] * a[0] + q[1][1] * a[1] + q[1][2] * a[2];
    const qa2 = q[2][0] * a[0] + q[2][1] * a[1] + q[2][2] * a[2];
    return qa0 * b[0] + qa1 * b[1] + qa2 * b[2];
  };
  const u = [ux, uy, uz];
  const v = [vx, vy, vz];
  const uu = quad(u, u);
  const uv = quad(u, v);
  const vv = quad(v, v);
  const t = index * BUBBLE_DEFORMATION_TAN_STRIDE;
  state.tanQ[t] = uu;
  state.tanQ[t + 1] = uv;
  state.tanQ[t + 2] = vv;
  state.phase[index] = BUBBLE_PHASE_FOAM;
  if (![uu, uv, vv].every(Number.isFinite)) {
    markTainted(state, index, BUBBLE_TAINT_NONFINITE);
  } else if (!(uu * vv - uv * uv > 0)) {
    markTainted(state, index, BUBBLE_TAINT_DEGENERATE);
  }
  return true;
}

/** Carry the foam reading with the surface's rotation: the
 *  in-plane matrix is conjugated by the rotation,
 *  Qt <- R * Qt * R^T. Only FOAM-phase particles carry.
 *  Returns false otherwise (or for a non-finite angle). */
export function bubbleDeformationCarry(
  state: BubbleDeformationState,
  index: number,
  angleRad: number,
): boolean {
  if (!inRange(state, index) || state.phase[index] !== BUBBLE_PHASE_FOAM) return false;
  if (!Number.isFinite(angleRad)) return false;
  const t = index * BUBBLE_DEFORMATION_TAN_STRIDE;
  const uu = state.tanQ[t];
  const uv = state.tanQ[t + 1];
  const vv = state.tanQ[t + 2];
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  state.tanQ[t] = c * c * uu - 2 * c * s * uv + s * s * vv;
  state.tanQ[t + 1] = c * s * (uu - vv) + (c * c - s * s) * uv;
  state.tanQ[t + 2] = s * s * uu + 2 * c * s * uv + c * c * vv;
  return true;
}

/** The principal-axis reading of a symmetric 2x2 second
 *  moment [uu, uv, vv]: eigenvalues (descending), the axis
 *  angle in (-pi/2, pi/2] measured from the +u axis, and the
 *  isotropic verdict. An isotropic matrix (eigenvalue gap at
 *  rounding scale relative to the matrix) has no axis to
 *  read: angle and vector come back null (registration §2-1,
 *  "when isotropic, do not read the axis"). */
export function bubbleDeformationAxisFromSecondMoment(
  uu: number,
  uv: number,
  vv: number,
): {
  lambdaMax: number;
  lambdaMin: number;
  isotropic: boolean;
  angle: number | null;
  vector: [number, number] | null;
} {
  const avg = (uu + vv) / 2;
  const r = Math.hypot((uu - vv) / 2, uv);
  const lambdaMax = avg + r;
  const lambdaMin = avg - r;
  const scale = Math.abs(uu) + Math.abs(vv);
  const isotropic = !(r > 1e-12 * scale);
  if (isotropic) {
    return { lambdaMax, lambdaMin, isotropic: true, angle: null, vector: null };
  }
  const angle = 0.5 * Math.atan2(2 * uv, uu - vv);
  return {
    lambdaMax,
    lambdaMin,
    isotropic: false,
    angle,
    vector: [Math.cos(angle), Math.sin(angle)],
  };
}

export interface BubbleDeformationRead {
  phase: number;
  tainted: boolean;
  taintReason: number;
  /** The underwater Q, symmetric 3x3 as
   *  [xx, xy, xz, yy, yz, zz] (a copy). */
  q: [number, number, number, number, number, number];
  /** Q's eigenvalues, descending; null when Q holds a
   *  non-finite value. */
  qEigenvalues: [number, number, number] | null;
  qDeterminant: number;
  /** The projected tangent-plane Q [uu, uv, vv] (a copy);
   *  null until the transition has happened. */
  tanQ: [number, number, number] | null;
  /** tanQ normalised to determinant 1 — the drawing form,
   *  whose determinant IS the integrated brightness the
   *  registration equates across strokes. Null when tanQ is
   *  absent, non-finite, or has no positive determinant. */
  normalized: [number, number, number] | null;
  /** det(tanQ); null when tanQ is absent. */
  determinant: number | null;
  /** Principal axis of the normalised second moment, angle
   *  in (-pi/2, pi/2] from the +u axis; null when isotropic
   *  or when no valid reading exists. A tainted history
   *  still reports its numbers here — the taint flag, not
   *  the read, is what excludes it from the evidence. */
  axisAngle: number | null;
  axisVector: [number, number] | null;
  /** Eigenvalues of tanQ, descending; null with tanQ. */
  eigenvalues: [number, number] | null;
  isotropic: boolean;
  /** det(normalized): exactly 1 whenever a normalised
   *  reading exists — the equated integrated brightness. */
  integratedBrightness: number | null;
}

/** The full reading of one particle: Q before the
 *  transition, the projected second moment after it, and the
 *  axis the order is read from. */
export function bubbleDeformationRead(
  state: BubbleDeformationState,
  index: number,
): BubbleDeformationRead {
  const o = index * BUBBLE_DEFORMATION_Q_STRIDE;
  const q: [number, number, number, number, number, number] = [
    state.q[o], state.q[o + 1], state.q[o + 2],
    state.q[o + 3], state.q[o + 4], state.q[o + 5],
  ];
  const qFinite = q.every(Number.isFinite);
  const qEigenvalues = qFinite
    ? symmetric3Eigenvalues(q[0], q[1], q[2], q[3], q[4], q[5])
    : null;
  const qDeterminant = qEigenvalues
    ? qEigenvalues[0] * qEigenvalues[1] * qEigenvalues[2]
    : NaN;
  const base: BubbleDeformationRead = {
    phase: state.phase[index],
    tainted: state.tainted[index] === 1,
    taintReason: state.taintReason[index],
    q,
    qEigenvalues,
    qDeterminant,
    tanQ: null,
    normalized: null,
    determinant: null,
    axisAngle: null,
    axisVector: null,
    eigenvalues: null,
    isotropic: true,
    integratedBrightness: null,
  };
  if (state.phase[index] !== BUBBLE_PHASE_FOAM) return base;
  const t = index * BUBBLE_DEFORMATION_TAN_STRIDE;
  const tanQ: [number, number, number] = [state.tanQ[t], state.tanQ[t + 1], state.tanQ[t + 2]];
  base.tanQ = tanQ;
  const det = tanQ[0] * tanQ[2] - tanQ[1] * tanQ[1];
  base.determinant = det;
  const axis = bubbleDeformationAxisFromSecondMoment(tanQ[0], tanQ[1], tanQ[2]);
  base.eigenvalues = [axis.lambdaMax, axis.lambdaMin];
  base.isotropic = axis.isotropic;
  if (tanQ.every(Number.isFinite) && det > 0) {
    const s = Math.sqrt(det);
    const normalized: [number, number, number] = [tanQ[0] / s, tanQ[1] / s, tanQ[2] / s];
    base.normalized = normalized;
    base.integratedBrightness = 1;
    const nAxis = bubbleDeformationAxisFromSecondMoment(normalized[0], normalized[1], normalized[2]);
    base.axisAngle = nAxis.angle;
    base.axisVector = nAxis.vector;
    base.isotropic = nAxis.isotropic;
  }
  return base;
}
