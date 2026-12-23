/**
 * Oriented bounding boxes (OBB) for rigid bodies (Phase 20
 * stage 1) — pure functions, no solver state.
 *
 * Scope (Sugi decision 2026-11-24): stage 1 shape collision
 * goes as far as OBBs. Convex hulls are NOT built here; the
 * shape is abstracted behind this module's small surface
 * (build → place → SAT test / support point) so a hull shape
 * can be added later behind the same calls.
 *
 * What this module provides:
 * - buildObbFromPoints: fit an OBB to a point set by principal
 *   component analysis (covariance eigenvectors), the standard
 *   fit for the fracture cells' local offsets.
 * - buildObbForCell / buildObbsForCells: the same fit for one
 *   body of a FractureCellData table (points = the body's
 *   localOffsets, i.e. offsets from the body's centroid in the
 *   bake frame).
 * - placeObb: put a local OBB into the world with a rigid
 *   body's position + quaternion (rigidBodies.ts convention:
 *   quaternions are [x, y, z, w], rotation uses the same
 *   quatRotate formula as lib/rigidBodies.ts).
 * - obbSatContact: 15-axis separating-axis test between two
 *   world OBBs.
 * - obbSupportPoint / obbFloorSupportOffset: support queries.
 *
 * Determinism: no Math.random, no wall clock. The Jacobi
 * eigensolver runs a fixed pivot order with fixed tie-breaking,
 * eigenvector signs are canonicalised (below), and axes are
 * ordered by descending eigenvalue with stable tie-breaking —
 * the same input points always produce the same OBB, bit for
 * bit.
 *
 * Sign / handedness conventions:
 * - Each principal axis is flipped so its largest-|component|
 *   entry is positive (first such entry wins ties).
 * - Axis 2 is then REPLACED by cross(axis0, axis1), so the
 *   frame is always right-handed and orthonormal.
 *
 * Degenerate inputs (documented behaviour, never NaN):
 * - 0 points: buildObbFromPoints returns null;
 *   buildObbForCell returns null for an empty body.
 * - 1 point / all points identical: covariance is zero, the
 *   axes fall back to the identity frame.
 * - Collinear or planar sets: the missing directions still get
 *   a Jacobi axis, and every half extent is clamped below by
 *   OBB_MIN_HALF_EXTENT so the box never collapses to zero
 *   thickness (a zero-thickness box would make the SAT test
 *   and support queries ill-defined).
 */

import type { FractureCellData } from './voronoiFracture';

export type Vec3 = [number, number, number];

/** Smallest half extent on any axis (see header: degenerates). */
export const OBB_MIN_HALF_EXTENT = 0.001;

/** An OBB in some frame: centre, orthonormal axes, half extents. */
export interface RigidObb {
  /** Box centre in the frame the points were given in. */
  center: Vec3;
  /** Orthonormal principal axes (right-handed), by descending variance. */
  axes: [Vec3, Vec3, Vec3];
  /** Half extent along each axis, >= OBB_MIN_HALF_EXTENT. */
  halfExtents: Vec3;
}

/** Result of the SAT test between two world OBBs. */
export interface ObbContact {
  hit: boolean;
  /**
   * Separation normal, oriented from A toward B (the direction
   * B must move to separate). Unit length when hit is true;
   * [0, 0, 0] when separated.
   */
  normal: Vec3;
  /** Penetration depth along `normal` (>= 0 when hit). */
  depth: number;
  /**
   * Approximate contact point: midpoint between A's support
   * point along +normal and B's support point along -normal.
   * [0, 0, 0] when separated.
   */
  point: Vec3;
}

const SEPARATED: ObbContact = { hit: false, normal: [0, 0, 0], depth: 0, point: [0, 0, 0] };

// ── Box inertia (Round 84 gap 6, stage 1) ─────────────────────

/**
 * Diagonal inertia tensor of a solid box with the OBB's half
 * extents, in the OBB's own axis frame: for half extents
 * (a, b, c) the full sizes are (2a, 2b, 2c) and
 * I_x = m/12 · ((2b)² + (2c)²) = m/3 · (b² + c²), cyclically.
 */
export function obbBoxInertia(obb: RigidObb, mass: number): Vec3 {
  const a = obb.halfExtents[0], b = obb.halfExtents[1], c = obb.halfExtents[2];
  return [
    (mass / 3) * (b * b + c * c),
    (mass / 3) * (a * a + c * c),
    (mass / 3) * (a * a + b * b),
  ];
}

/**
 * Angular velocity change Δω = R · I⁻¹ · Rᵀ · τ for a world
 * torque τ, where R is the body's rotation (quat) and I⁻¹ the
 * per-axis inverse inertia in the OBB axis frame. The chain:
 * world → body-local (conjugate rotation) → OBB axis components
 * (dots with the local axes) → scale → recompose → world.
 */
export function obbInertiaResponse(
  obb: RigidObb,
  quat: [number, number, number, number],
  invInertiaAxis: Vec3,
  torque: Vec3,
): Vec3 {
  const conj: [number, number, number, number] = [-quat[0], -quat[1], -quat[2], quat[3]];
  const local = obbQuatRotate(conj, torque);
  const c0 = dot(local, obb.axes[0]) * invInertiaAxis[0];
  const c1 = dot(local, obb.axes[1]) * invInertiaAxis[1];
  const c2 = dot(local, obb.axes[2]) * invInertiaAxis[2];
  const scaled: Vec3 = [
    c0 * obb.axes[0][0] + c1 * obb.axes[1][0] + c2 * obb.axes[2][0],
    c0 * obb.axes[0][1] + c1 * obb.axes[1][1] + c2 * obb.axes[2][1],
    c0 * obb.axes[0][2] + c1 * obb.axes[1][2] + c2 * obb.axes[2][2],
  ];
  return obbQuatRotate(quat, scaled);
}

/**
 * The effective-mass quadratic form (r × n)ᵀ · I⁻¹ · (r × n)
 * for a world lever cross normal `rn`, with the same frame
 * chain as obbInertiaResponse (the scalar needs no recompose:
 * the form is invariant under the final rotation).
 */
export function obbInertiaFactor(
  obb: RigidObb,
  quat: [number, number, number, number],
  invInertiaAxis: Vec3,
  rn: Vec3,
): number {
  const conj: [number, number, number, number] = [-quat[0], -quat[1], -quat[2], quat[3]];
  const local = obbQuatRotate(conj, rn);
  const c0 = dot(local, obb.axes[0]);
  const c1 = dot(local, obb.axes[1]);
  const c2 = dot(local, obb.axes[2]);
  return c0 * c0 * invInertiaAxis[0] + c1 * c1 * invInertiaAxis[1] + c2 * c2 * invInertiaAxis[2];
}

// ── Vector / quaternion helpers (rigidBodies.ts style) ──────

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]);
  if (n < 1e-12) return [0, 0, 0];
  return [v[0] / n, v[1] / n, v[2] / n];
}

/** Rotate vector v by quaternion q ([x,y,z,w]) — the same
 *  formula as lib/rigidBodies.ts quatRotate. */
export function obbQuatRotate(
  q: [number, number, number, number],
  v: Vec3,
): Vec3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ];
}

// ── Deterministic Jacobi eigensolver (symmetric 3×3) ────────

/**
 * Eigen-decomposition of a symmetric 3×3 matrix by cyclic
 * Jacobi rotations. Pivot selection scans the three
 * off-diagonal entries in a fixed order and takes the first
 * strict maximum, sweeps repeat until the off-diagonal mass is
 * below 1e-12 or 64 sweeps elapsed — both bounds fixed, so the
 * result is a pure function of the input.
 * Returns eigenvalues with their eigenvectors as COLUMNS of
 * `vectors` (vectors[i] is the eigenvector for values[i]),
 * unsorted.
 */
function jacobiEigen(m: [Vec3, Vec3, Vec3]): { values: Vec3; vectors: [Vec3, Vec3, Vec3] } {
  const a: number[][] = [
    [m[0][0], m[0][1], m[0][2]],
    [m[1][0], m[1][1], m[1][2]],
    [m[2][0], m[2][1], m[2][2]],
  ];
  // v accumulates the rotations; columns are the eigenvectors.
  const v: number[][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const pivots: Array<[number, number]> = [[0, 1], [0, 2], [1, 2]];
  for (let sweep = 0; sweep < 64; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-12) break;
    for (const [p, q] of pivots) {
      const apq = a[p][q];
      if (Math.abs(apq) < 1e-15) continue;
      // Standard Jacobi rotation (Numerical Recipes): t solves
      // t^2 + 2*tau*t - 1 = 0 with tau = (aqq-app)/(2*apq); this
      // (c, s) zeroes a[p][q] under A <- J^T A J, V <- V J.
      const app = a[p][p];
      const aqq = a[q][q];
      const tau = (aqq - app) / (2 * apq);
      const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        if (k === p || k === q) continue;
        const akp = a[k][p];
        const akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[p][k] = a[k][p];
        a[k][q] = s * akp + c * akq;
        a[q][k] = a[k][q];
      }
      a[p][p] = app - t * apq;
      a[q][q] = aqq + t * apq;
      a[p][q] = 0;
      a[q][p] = 0;
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p];
        const vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  return {
    values: [a[0][0], a[1][1], a[2][2]],
    vectors: [
      [v[0][0], v[1][0], v[2][0]],
      [v[0][1], v[1][1], v[2][1]],
      [v[0][2], v[1][2], v[2][2]],
    ],
  };
}

/** Canonicalise an axis sign: largest-|component| entry > 0. */
function canonicalSign(axis: Vec3): Vec3 {
  let idx = 0;
  if (Math.abs(axis[1]) > Math.abs(axis[idx])) idx = 1;
  if (Math.abs(axis[2]) > Math.abs(axis[idx])) idx = 2;
  return axis[idx] < 0 ? [-axis[0], -axis[1], -axis[2]] : axis;
}

// ── Construction ─────────────────────────────────────────────

/**
 * Fit an OBB to an xyz-packed point set (3 floats per point,
 * the FractureCellData.localOffsets layout).
 *
 * Method: covariance of the points about their mean, principal
 * axes from the Jacobi eigensolver (descending eigenvalue,
 * stable on ties), then the box is re-centred on the midpoint
 * of the projected min/max so it tightly encloses every point
 * along each axis. Returns null for an empty set.
 */
export function buildObbFromPoints(
  points: ArrayLike<number>,
  count: number,
): RigidObb | null {
  const n = Math.max(0, Math.floor(count));
  if (n === 0 || points.length < n * 3) return null;

  // Mean (float64 accumulation, point order — deterministic).
  let mx = 0; let my = 0; let mz = 0;
  for (let i = 0; i < n; i++) {
    mx += points[i * 3]; my += points[i * 3 + 1]; mz += points[i * 3 + 2];
  }
  mx /= n; my /= n; mz /= n;

  // Covariance (upper triangle; scale is irrelevant to axes).
  let cxx = 0; let cxy = 0; let cxz = 0;
  let cyy = 0; let cyz = 0; let czz = 0;
  for (let i = 0; i < n; i++) {
    const dx = points[i * 3] - mx;
    const dy = points[i * 3 + 1] - my;
    const dz = points[i * 3 + 2] - mz;
    cxx += dx * dx; cxy += dx * dy; cxz += dx * dz;
    cyy += dy * dy; cyz += dy * dz; czz += dz * dz;
  }

  let axes: [Vec3, Vec3, Vec3];
  const trace = cxx + cyy + czz;
  if (trace < 1e-15) {
    // Single point / all points identical: identity frame.
    axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  } else {
    const { values, vectors } = jacobiEigen([
      [cxx, cxy, cxz],
      [cxy, cyy, cyz],
      [cxz, cyz, czz],
    ]);
    // Descending eigenvalue order; ties keep the lower
    // original index first (stable, deterministic).
    const order = [0, 1, 2].sort((i, j) => (values[j] - values[i]) || (i - j));
    const a0 = canonicalSign(normalize(vectors[order[0]]));
    const a1raw = canonicalSign(normalize(vectors[order[1]]));
    // Re-orthogonalise a1 against a0 (Jacobi output is already
    // orthonormal up to rounding; this only removes drift).
    const d = dot(a1raw, a0);
    const a1 = normalize([
      a1raw[0] - d * a0[0],
      a1raw[1] - d * a0[1],
      a1raw[2] - d * a0[2],
    ]);
    // Right-handed frame: axis 2 = axis0 × axis1 (see header).
    const a2 = cross(a0, a1);
    axes = [a0, a1, a2];
  }

  // Project onto the axes and take min/max per axis.
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const p: Vec3 = [
      points[i * 3] - mx,
      points[i * 3 + 1] - my,
      points[i * 3 + 2] - mz,
    ];
    for (let k = 0; k < 3; k++) {
      const s = dot(p, axes[k]);
      if (s < min[k]) min[k] = s;
      if (s > max[k]) max[k] = s;
    }
  }
  const halfExtents: Vec3 = [
    Math.max(OBB_MIN_HALF_EXTENT, (max[0] - min[0]) / 2),
    Math.max(OBB_MIN_HALF_EXTENT, (max[1] - min[1]) / 2),
    Math.max(OBB_MIN_HALF_EXTENT, (max[2] - min[2]) / 2),
  ];
  const mid: Vec3 = [
    (max[0] + min[0]) / 2,
    (max[1] + min[1]) / 2,
    (max[2] + min[2]) / 2,
  ];
  const center: Vec3 = [
    mx + axes[0][0] * mid[0] + axes[1][0] * mid[1] + axes[2][0] * mid[2],
    my + axes[0][1] * mid[0] + axes[1][1] * mid[1] + axes[2][1] * mid[2],
    mz + axes[0][2] * mid[0] + axes[1][2] * mid[1] + axes[2][2] * mid[2],
  ];
  return { center, axes, halfExtents };
}

/**
 * Fit the OBB of one fracture body: its points are the
 * localOffsets of every point whose assignment is `bodyIndex`
 * (offsets from the body's centroid, bake frame). Returns null
 * when the body holds no points.
 */
export function buildObbForCell(
  cells: FractureCellData,
  bodyIndex: number,
): RigidObb | null {
  const n = cells.assignment.length;
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    if (cells.assignment[i] !== bodyIndex) continue;
    pts.push(
      cells.localOffsets[i * 3],
      cells.localOffsets[i * 3 + 1],
      cells.localOffsets[i * 3 + 2],
    );
  }
  if (pts.length === 0) return null;
  return buildObbFromPoints(pts, pts.length / 3);
}

/** Fit every body's OBB (null entries for empty bodies). */
export function buildObbsForCells(cells: FractureCellData): Array<RigidObb | null> {
  const out: Array<RigidObb | null> = [];
  for (let b = 0; b < cells.bodyCount; b++) out.push(buildObbForCell(cells, b));
  return out;
}

// ── Placement ────────────────────────────────────────────────

/**
 * Place a local OBB into the world: centre and axes rotated by
 * the body's quaternion and translated by its position (the
 * rigidBodies.ts body state). Half extents carry over.
 */
export function placeObb(
  obb: RigidObb,
  pos: Vec3,
  quat: [number, number, number, number],
): RigidObb {
  const rc = obbQuatRotate(quat, obb.center);
  return {
    center: [pos[0] + rc[0], pos[1] + rc[1], pos[2] + rc[2]],
    axes: [
      obbQuatRotate(quat, obb.axes[0]),
      obbQuatRotate(quat, obb.axes[1]),
      obbQuatRotate(quat, obb.axes[2]),
    ],
    halfExtents: [...obb.halfExtents] as Vec3,
  };
}

// ── Support queries ──────────────────────────────────────────

/**
 * The OBB's support point in direction `dir` (the point of the
 * box farthest along dir; dir need not be unit). Sign ties
 * (dir perpendicular to an axis) resolve to the + side, so the
 * result is deterministic.
 */
export function obbSupportPoint(obb: RigidObb, dir: Vec3): Vec3 {
  const out: Vec3 = [...obb.center] as Vec3;
  for (let k = 0; k < 3; k++) {
    const s = dot(dir, obb.axes[k]) >= 0 ? obb.halfExtents[k] : -obb.halfExtents[k];
    out[0] += obb.axes[k][0] * s;
    out[1] += obb.axes[k][1] * s;
    out[2] += obb.axes[k][2] * s;
  }
  return out;
}

/**
 * Signed offset of the box's lowest support point from its
 * centre along the floor normal: dot(support(-normal) -
 * centre, normal), always <= 0 for a unit normal. The floor
 * penetration of a placed body is -(this offset) measured
 * against the centre's height above the floor — the OBB
 * replacement for the sphere's `- radius` in the floor test.
 */
export function obbFloorSupportOffset(obb: RigidObb, floorNormal: Vec3): number {
  const p = obbSupportPoint(obb, [-floorNormal[0], -floorNormal[1], -floorNormal[2]]);
  return (
    (p[0] - obb.center[0]) * floorNormal[0]
    + (p[1] - obb.center[1]) * floorNormal[1]
    + (p[2] - obb.center[2]) * floorNormal[2]
  );
}

// ── SAT collision test ───────────────────────────────────────

/** Projection radius of an OBB onto a unit axis. */
function projectionRadius(obb: RigidObb, axis: Vec3): number {
  return (
    obb.halfExtents[0] * Math.abs(dot(axis, obb.axes[0]))
    + obb.halfExtents[1] * Math.abs(dot(axis, obb.axes[1]))
    + obb.halfExtents[2] * Math.abs(dot(axis, obb.axes[2]))
  );
}

/**
 * Separating-axis test between two world OBBs over the 15
 * candidate axes (3 + 3 face normals, 9 edge cross products;
 * near-parallel cross axes are skipped). On a hit, returns the
 * minimum-penetration axis as `normal`, oriented from A to B,
 * the penetration `depth`, and the support-midpoint `point`.
 * On separation returns { hit: false, ... } (see SEPARATED).
 */
export function obbSatContact(a: RigidObb, b: RigidObb): ObbContact {
  const d: Vec3 = [
    b.center[0] - a.center[0],
    b.center[1] - a.center[1],
    b.center[2] - a.center[2],
  ];
  const candidates: Vec3[] = [
    a.axes[0], a.axes[1], a.axes[2],
    b.axes[0], b.axes[1], b.axes[2],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const c = cross(a.axes[i], b.axes[j]);
      if (Math.hypot(c[0], c[1], c[2]) > 1e-6) candidates.push(normalize(c));
    }
  }
  let bestDepth = Infinity;
  let bestNormal: Vec3 = [1, 0, 0];
  for (const rawAxis of candidates) {
    const axis = normalize(rawAxis);
    const dist = dot(d, axis);
    const overlap = projectionRadius(a, axis) + projectionRadius(b, axis) - Math.abs(dist);
    if (overlap < 0) return { ...SEPARATED, normal: [0, 0, 0], point: [0, 0, 0] };
    if (overlap < bestDepth) {
      bestDepth = overlap;
      // Orient A -> B: flip when B lies on the - side.
      bestNormal = dist < 0 ? [-axis[0], -axis[1], -axis[2]] : axis;
    }
  }
  const pa = obbSupportPoint(a, bestNormal);
  const pb = obbSupportPoint(b, [-bestNormal[0], -bestNormal[1], -bestNormal[2]]);
  return {
    hit: true,
    normal: bestNormal,
    depth: bestDepth,
    point: [
      (pa[0] + pb[0]) / 2,
      (pa[1] + pb[1]) / 2,
      (pa[2] + pb[2]) / 2,
    ],
  };
}

/**
 * Sphere vs OBB contact (UE5 #35 G-D stage D2 — static boxes).
 * The result follows the ObbContact convention with A = the box
 * and B = the sphere: `normal` is the direction the SPHERE must
 * move to separate, `depth` the distance it must move, `point`
 * the closest point on the box surface (or, when the centre is
 * inside the box, the surface point along the push direction).
 * Deterministic: the inside case resolves ties toward the
 * lowest axis index, and a centre exactly on a face plane takes
 * the + side of that axis.
 */
export function sphereObbContact(center: Vec3, radius: number, obb: RigidObb): ObbContact {
  const d: Vec3 = [
    center[0] - obb.center[0],
    center[1] - obb.center[1],
    center[2] - obb.center[2],
  ];
  const local: Vec3 = [dot(d, obb.axes[0]), dot(d, obb.axes[1]), dot(d, obb.axes[2])];
  const clamped: Vec3 = [
    Math.max(-obb.halfExtents[0], Math.min(obb.halfExtents[0], local[0])),
    Math.max(-obb.halfExtents[1], Math.min(obb.halfExtents[1], local[1])),
    Math.max(-obb.halfExtents[2], Math.min(obb.halfExtents[2], local[2])),
  ];
  const dl: Vec3 = [local[0] - clamped[0], local[1] - clamped[1], local[2] - clamped[2]];
  if (dl[0] !== 0 || dl[1] !== 0 || dl[2] !== 0) {
    // Centre outside the box: the closest surface point is the
    // clamped point; separation is measured along the delta.
    const delta: Vec3 = [
      obb.axes[0][0] * dl[0] + obb.axes[1][0] * dl[1] + obb.axes[2][0] * dl[2],
      obb.axes[0][1] * dl[0] + obb.axes[1][1] * dl[1] + obb.axes[2][1] * dl[2],
      obb.axes[0][2] * dl[0] + obb.axes[1][2] * dl[1] + obb.axes[2][2] * dl[2],
    ];
    const dist = Math.hypot(delta[0], delta[1], delta[2]);
    if (dist >= radius || dist === 0) return { ...SEPARATED, normal: [0, 0, 0], point: [0, 0, 0] };
    const point: Vec3 = [
      obb.center[0] + obb.axes[0][0] * clamped[0] + obb.axes[1][0] * clamped[1] + obb.axes[2][0] * clamped[2],
      obb.center[1] + obb.axes[0][1] * clamped[0] + obb.axes[1][1] * clamped[1] + obb.axes[2][1] * clamped[2],
      obb.center[2] + obb.axes[0][2] * clamped[0] + obb.axes[1][2] * clamped[1] + obb.axes[2][2] * clamped[2],
    ];
    return {
      hit: true,
      normal: [delta[0] / dist, delta[1] / dist, delta[2] / dist],
      depth: radius - dist,
      point,
    };
  }
  // Centre inside the box: push out along the axis with the
  // least remaining distance to its face.
  let axis = 0;
  let least = Infinity;
  for (let i = 0; i < 3; i++) {
    const rem = obb.halfExtents[i] - Math.abs(local[i]);
    if (rem < least) { least = rem; axis = i; }
  }
  const sign = local[axis] < 0 ? -1 : 1;
  const a = obb.axes[axis];
  const normal: Vec3 = [a[0] * sign, a[1] * sign, a[2] * sign];
  return {
    hit: true,
    normal,
    depth: radius + least,
    point: [
      center[0] + normal[0] * least,
      center[1] + normal[1] * least,
      center[2] + normal[2] * least,
    ],
  };
}

// ── Convex hull shapes (U3-2, determination U-04 案 A-1) ─────
//
// The hull is the second arm of the shape union behind the
// same window functions (build / place / support / SAT / floor
// offset). The OBB arm above is untouched: `RigidObb` values
// never carry a `kind` field, and the hull arm is recognised
// by `kind: 'hull'` on the hull side only, so every existing
// OBB consumer keeps its exact behaviour. The solver reads
// shapes through the `shape*` dispatchers below; a body whose
// hull cannot be built (degenerate cloud, construction
// failure) gets null and the solver falls back to the sphere
// path exactly as before (U-08 — the 追531 whole-rejection
// hypothesis is NOT adopted on the hull side).
//
// Construction is a deterministic incremental beneath-beyond
// hull over the DISTINCT source points (first-occurrence
// order): a non-degenerate tetrahedron seed chosen by
// farthest-point rules with first-maximum tie-breaks, then the
// remaining points in input order; a point expands the hull
// only when it lies strictly outside some face. No randomness,
// no wall clock — identical input → identical hull, bit for
// bit. Every finished hull is verified (every source point
// inside or on every face plane); any failure returns null
// instead of a wrong hull.
//
// Vertex cap (U-08, pre-registered in the implementation
// record before any measurement): when the exact hull has
// more than RIGID_HULL_VERTEX_CAP vertices, an inner
// approximation is built instead — greedy farthest-point
// sampling of the exact vertex set (追570's definition) down
// to the cap, rebuilt as a hull, with the covering radius
// recorded as `supportLossBound` ε: for every unit direction
// u, 0 ≤ h_exact(u) − h_approx(u) ≤ ε. The approximation's
// vertices are exact-hull vertices, so the approximated hull
// lies INSIDE the exact hull: contacts can only be lost,
// never invented, and the loss is bounded by ε and recorded
// per body.

/** Pre-registered vertex cap for hull shapes (U3-2). */
export const RIGID_HULL_VERTEX_CAP = 32;

export interface RigidHullFace {
  /** Vertex indices (into `vertices`), wound counter-clockwise
   *  seen from outside. Faces are triangles. */
  verts: [number, number, number];
  /** Outward unit normal, local frame. */
  normal: Vec3;
  /** Plane offset: normal · x = offset for x on the face. */
  offset: number;
}

export interface RigidHull {
  kind: 'hull';
  /** Local centre: the source cloud's centroid (U-14 — the
   *  cell point cloud's centroid is the origin of record). */
  center: Vec3;
  /** Local-frame vertices, relative to `center`. */
  vertices: Vec3[];
  faces: RigidHullFace[];
  /** Unique undirected edges, [i, j] with i < j, in
   *  first-occurrence order. */
  edges: Array<[number, number]>;
  /** Radius of the bounding sphere around `center` covering
   *  every vertex (rotation invariant). */
  boundingRadius: number;
  /** The cap in force when this hull was built. */
  vertexCap: number;
  /** True when this is the capped inner approximation. */
  approximate: boolean;
  /** Support-loss bound ε (0 for exact hulls). */
  supportLossBound: number;
  /** Distinct source points the hull was built from. */
  sourcePointCount: number;
  /** The same cloud's OBB fit, kept for the inertia frame
   *  (U-06: hull inertia reuses the OBB box inertia). */
  inertiaObb: RigidObb;
}

/** The shape union behind the window (案 A-1). */
export type RigidShape = RigidObb | RigidHull;

export function isRigidHull(shape: RigidShape): shape is RigidHull {
  return (shape as RigidHull).kind === 'hull';
}

/** The OBB that supplies a shape's inertia frame (U-06): the
 *  shape itself for OBBs, the stored same-cloud fit for
 *  hulls. */
export function shapeInertiaFrame(shape: RigidShape): RigidObb {
  return isRigidHull(shape) ? shape.inertiaObb : shape;
}

/** Bounding-sphere radius of a shape around its centre. */
export function shapeBoundingRadius(shape: RigidShape): number {
  if (isRigidHull(shape)) return shape.boundingRadius;
  return Math.hypot(shape.halfExtents[0], shape.halfExtents[1], shape.halfExtents[2]);
}

type HullTri = [number, number, number];

function triNormal(verts: Vec3[], t: HullTri): Vec3 | null {
  const a = verts[t[0]];
  const b = verts[t[1]];
  const c = verts[t[2]];
  const n = cross(
    [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
  );
  const len = Math.hypot(n[0], n[1], n[2]);
  if (!(len > 1e-15)) return null;
  return [n[0] / len, n[1] / len, n[2] / len];
}

interface HullCore {
  vertices: Vec3[];
  faces: RigidHullFace[];
  edges: Array<[number, number]>;
}

/**
 * The deterministic beneath-beyond core: build the exact hull
 * of `points` (distinct, local frame). Returns null for
 * degenerate clouds (fewer than 4 non-coplanar points) and on
 * any construction / verification failure.
 */
function buildHullCore(points: Vec3[]): HullCore | null {
  if (points.length < 4) return null;
  const dist2 = (a: Vec3, b: Vec3): number => {
    const dx = a[0] - b[0];
    const dy = a[1] - b[1];
    const dz = a[2] - b[2];
    return dx * dx + dy * dy + dz * dz;
  };
  // Seed: p0 = first point; p1 = farthest from p0; p2 =
  // farthest from the line p0p1; p3 = farthest from the plane
  // p0p1p2. First maximum wins every tie (deterministic).
  const i0 = 0;
  let i1 = -1;
  let best = 0;
  for (let i = 1; i < points.length; i++) {
    const d = dist2(points[i], points[i0]);
    if (d > best) { best = d; i1 = i; }
  }
  if (i1 < 0 || best <= 0) return null;
  let i2 = -1;
  best = 0;
  for (let i = 0; i < points.length; i++) {
    if (i === i0 || i === i1) continue;
    const cr = cross(
      [points[i1][0] - points[i0][0], points[i1][1] - points[i0][1], points[i1][2] - points[i0][2]],
      [points[i][0] - points[i0][0], points[i][1] - points[i0][1], points[i][2] - points[i0][2]],
    );
    const m = cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2];
    if (m > best) { best = m; i2 = i; }
  }
  if (i2 < 0 || best <= 1e-24) return null;
  const planeN = triNormal(points, [i0, i1, i2]);
  if (!planeN) return null;
  let i3 = -1;
  best = 0;
  for (let i = 0; i < points.length; i++) {
    if (i === i0 || i === i1 || i === i2) continue;
    const d = Math.abs(
      planeN[0] * (points[i][0] - points[i0][0])
      + planeN[1] * (points[i][1] - points[i0][1])
      + planeN[2] * (points[i][2] - points[i0][2]),
    );
    if (d > best) { best = d; i3 = i; }
  }
  if (i3 < 0 || best <= 1e-12) return null;

  const seedIdx = [i0, i1, i2, i3];
  const verts: Vec3[] = seedIdx.map((i) => [...points[i]] as Vec3);
  const centroid: Vec3 = [
    (verts[0][0] + verts[1][0] + verts[2][0] + verts[3][0]) / 4,
    (verts[0][1] + verts[1][1] + verts[2][1] + verts[3][1]) / 4,
    (verts[0][2] + verts[1][2] + verts[2][2] + verts[3][2]) / 4,
  ];
  const orient = (t: HullTri): HullTri | null => {
    const n = triNormal(verts, t);
    if (!n) return null;
    const a = verts[t[0]];
    const inward = n[0] * (centroid[0] - a[0]) + n[1] * (centroid[1] - a[1]) + n[2] * (centroid[2] - a[2]);
    return inward > 0 ? [t[0], t[2], t[1]] : t;
  };
  let faces: HullTri[] = [];
  for (const t of [[0, 1, 2], [0, 3, 1], [1, 3, 2], [2, 3, 0]] as HullTri[]) {
    const o = orient(t);
    if (!o) return null;
    faces.push(o);
  }
  const seedSet = new Set(seedIdx);

  for (let pi = 0; pi < points.length; pi++) {
    if (seedSet.has(pi)) continue;
    const p = points[pi];
    const visible: boolean[] = [];
    let anyVisible = false;
    for (const f of faces) {
      const n = triNormal(verts, f);
      if (!n) return null;
      const a = verts[f[0]];
      const vis = n[0] * p[0] + n[1] * p[1] + n[2] * p[2]
        > n[0] * a[0] + n[1] * a[1] + n[2] * a[2] + 1e-12;
      visible.push(vis);
      if (vis) anyVisible = true;
    }
    if (!anyVisible) continue;
    // Horizon: undirected edges used by exactly one visible
    // face, with that face's directed traversal recorded.
    const edgeUse = new Map<string, { count: number; from: number; to: number }>();
    faces.forEach((f, fi) => {
      if (!visible[fi]) return;
      const directed: Array<[number, number]> = [[f[0], f[1]], [f[1], f[2]], [f[2], f[0]]];
      for (const [u, v] of directed) {
        const key = u < v ? `${u}_${v}` : `${v}_${u}`;
        const rec = edgeUse.get(key);
        if (rec) rec.count += 1;
        else edgeUse.set(key, { count: 1, from: u, to: v });
      }
    });
    const pIdx = verts.length;
    verts.push([...p] as Vec3);
    const next: HullTri[] = [];
    faces.forEach((f, fi) => { if (!visible[fi]) next.push(f); });
    for (const rec of edgeUse.values()) {
      if (rec.count !== 1) continue;
      // The new face keeps the visible face's traversal
      // direction on the horizon edge — equivalently it
      // traverses the edge opposite to the KEPT neighbour
      // face, which is what a consistently wound closed mesh
      // requires (verified on the cube case in the U3-2
      // dedicated tests).
      next.push([pIdx, rec.from, rec.to]);
    }
    faces = next;
  }

  // Final normals / offsets, with an orientation repair
  // against the vertex centroid (the winding rules above
  // already produce outward faces; this makes the invariant
  // independent of them).
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const v of verts) { cx += v[0]; cy += v[1]; cz += v[2]; }
  const vc: Vec3 = [cx / verts.length, cy / verts.length, cz / verts.length];
  const finalFaces: RigidHullFace[] = [];
  for (const t of faces) {
    let tri = t;
    let n = triNormal(verts, tri);
    if (!n) return null;
    const a = verts[tri[0]];
    if (n[0] * (a[0] - vc[0]) + n[1] * (a[1] - vc[1]) + n[2] * (a[2] - vc[2]) < 0) {
      tri = [t[0], t[2], t[1]];
      n = triNormal(verts, tri);
      if (!n) return null;
    }
    const av = verts[tri[0]];
    finalFaces.push({
      verts: tri,
      normal: n,
      offset: n[0] * av[0] + n[1] * av[1] + n[2] * av[2],
    });
  }
  // Verification: every source point inside or on every face.
  for (const f of finalFaces) {
    for (const p of points) {
      if (f.normal[0] * p[0] + f.normal[1] * p[1] + f.normal[2] * p[2] > f.offset + 1e-9) {
        return null;
      }
    }
  }
  // Compact to referenced vertices (first-occurrence order).
  const remap = new Map<number, number>();
  const outVerts: Vec3[] = [];
  for (const f of finalFaces) {
    for (const vi of f.verts) {
      if (!remap.has(vi)) {
        remap.set(vi, outVerts.length);
        outVerts.push(verts[vi]);
      }
    }
  }
  const outFaces: RigidHullFace[] = finalFaces.map((f) => ({
    verts: [
      remap.get(f.verts[0]) as number,
      remap.get(f.verts[1]) as number,
      remap.get(f.verts[2]) as number,
    ],
    normal: f.normal,
    offset: f.offset,
  }));
  const edgeSeen = new Set<string>();
  const edges: Array<[number, number]> = [];
  for (const f of outFaces) {
    const pairs: Array<[number, number]> = [
      [f.verts[0], f.verts[1]],
      [f.verts[1], f.verts[2]],
      [f.verts[2], f.verts[0]],
    ];
    for (const [u, v] of pairs) {
      const key = u < v ? `${u}_${v}` : `${v}_${u}`;
      if (edgeSeen.has(key)) continue;
      edgeSeen.add(key);
      edges.push(u < v ? [u, v] : [v, u]);
    }
  }
  return { vertices: outVerts, faces: outFaces, edges };
}

/**
 * Greedy farthest-point sampling of a vertex set (追570):
 * start from the vertex farthest from the centroid, then
 * repeatedly take the vertex whose distance to the chosen
 * set is largest (first maximum wins ties). Returns the
 * chosen indices in selection order and the covering radius
 * r = max_v min_q ‖v − q‖ over the whole set.
 */
function farthestPointSubset(
  verts: Vec3[],
  cap: number,
): { chosen: number[]; radius: number } {
  const n = verts.length;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const v of verts) { cx += v[0]; cy += v[1]; cz += v[2]; }
  const c: Vec3 = [cx / n, cy / n, cz / n];
  const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  let first = 0;
  let best = -1;
  for (let i = 0; i < n; i++) {
    const d = dist(verts[i], c);
    if (d > best) { best = d; first = i; }
  }
  const chosen: number[] = [first];
  const chosenSet = new Set(chosen);
  const minDist = new Float64Array(n).fill(Infinity);
  for (let i = 0; i < n; i++) minDist[i] = dist(verts[i], verts[first]);
  while (chosen.length < Math.min(cap, n)) {
    let pick = -1;
    let pickDist = 0;
    for (let i = 0; i < n; i++) {
      if (chosenSet.has(i)) continue;
      if (minDist[i] > pickDist) { pickDist = minDist[i]; pick = i; }
    }
    if (pick < 0 || pickDist <= 0) break;
    chosen.push(pick);
    chosenSet.add(pick);
    for (let i = 0; i < n; i++) {
      const d = dist(verts[i], verts[pick]);
      if (d < minDist[i]) minDist[i] = d;
    }
  }
  let radius = 0;
  for (let i = 0; i < n; i++) if (minDist[i] > radius) radius = minDist[i];
  return { chosen, radius };
}

/**
 * Build the hull shape of a point cloud (flat xyz array,
 * `count` points), under the vertex cap. Returns null for
 * degenerate clouds and on construction failure — the caller
 * keeps the sphere fallback.
 */
export function buildHullFromPoints(
  points: ArrayLike<number>,
  count: number,
  cap: number = RIGID_HULL_VERTEX_CAP,
): RigidHull | null {
  const n = Math.max(0, Math.floor(count));
  if (n === 0 || points.length < n * 3) return null;
  // Cloud centroid (float64 accumulation, point order — the
  // same convention as buildObbFromPoints; U-14: the centroid
  // is the hull's local origin).
  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let i = 0; i < n; i++) {
    mx += points[i * 3]; my += points[i * 3 + 1]; mz += points[i * 3 + 2];
  }
  mx /= n; my /= n; mz /= n;
  // Distinct points, first-occurrence order (exact equality —
  // bake duplicates are exact copies).
  const distinct: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const p: Vec3 = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
    let dup = false;
    for (const q of distinct) {
      if (q[0] === p[0] && q[1] === p[1] && q[2] === p[2]) { dup = true; break; }
    }
    if (!dup) distinct.push(p);
  }
  if (distinct.length < 4) return null;
  const local: Vec3[] = distinct.map((p) => [p[0] - mx, p[1] - my, p[2] - mz] as Vec3);
  const exact = buildHullCore(local);
  if (!exact) return null;
  const inertiaObb = buildObbFromPoints(points, count);
  if (!inertiaObb) return null;
  let core = exact;
  let approximate = false;
  let supportLossBound = 0;
  if (exact.vertices.length > cap) {
    const { chosen, radius } = farthestPointSubset(exact.vertices, cap);
    const subset = chosen.map((i) => exact.vertices[i]);
    const rebuilt = buildHullCore(subset);
    if (!rebuilt) return null;
    core = rebuilt;
    approximate = true;
    supportLossBound = radius;
  }
  let boundingRadius = 0;
  for (const v of core.vertices) {
    const r = Math.hypot(v[0], v[1], v[2]);
    if (r > boundingRadius) boundingRadius = r;
  }
  return {
    kind: 'hull',
    center: [mx, my, mz],
    vertices: core.vertices,
    faces: core.faces,
    edges: core.edges,
    boundingRadius,
    vertexCap: cap,
    approximate,
    supportLossBound,
    sourcePointCount: distinct.length,
    inertiaObb,
  };
}

/** Build one body's hull (its localOffsets, bake frame). */
export function buildHullForCell(
  cells: FractureCellData,
  bodyIndex: number,
  cap: number = RIGID_HULL_VERTEX_CAP,
): RigidHull | null {
  const n = cells.assignment.length;
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    if (cells.assignment[i] !== bodyIndex) continue;
    pts.push(
      cells.localOffsets[i * 3],
      cells.localOffsets[i * 3 + 1],
      cells.localOffsets[i * 3 + 2],
    );
  }
  if (pts.length === 0) return null;
  return buildHullFromPoints(pts, pts.length / 3, cap);
}

/** Build every body's hull (null entries for empty /
 *  degenerate bodies). */
export function buildHullsForCells(
  cells: FractureCellData,
  cap: number = RIGID_HULL_VERTEX_CAP,
): Array<RigidHull | null> {
  const out: Array<RigidHull | null> = [];
  for (let b = 0; b < cells.bodyCount; b++) out.push(buildHullForCell(cells, b, cap));
  return out;
}

/** Build every body's shape in the requested mode (U-05's
 *  enumeration arm): 'obb' is the Phase 20 builder verbatim;
 *  'hull' builds hulls (null = sphere fallback per body). */
export function buildShapesForCells(
  cells: FractureCellData,
  mode: 'obb' | 'hull',
): Array<RigidShape | null> {
  return mode === 'hull' ? buildHullsForCells(cells) : buildObbsForCells(cells);
}

// ── Placed shapes ────────────────────────────────────────────

export interface PlacedHull {
  center: Vec3;
  vertices: Vec3[];
  faces: RigidHullFace[];
  edges: Array<[number, number]>;
  boundingRadius: number;
}

export type PlacedShape = RigidObb | PlacedHull;

export function isPlacedHull(shape: PlacedShape): shape is PlacedHull {
  return (shape as PlacedHull).vertices !== undefined;
}

/** Place a local hull into the world (centre + vertices
 *  rotated by the body quaternion, translated by its
 *  position; face normals rotate with it). */
export function placeHull(
  hull: RigidHull,
  position: Vec3,
  quat: [number, number, number, number],
): PlacedHull {
  const rc = obbQuatRotate(quat, hull.center);
  const center: Vec3 = [position[0] + rc[0], position[1] + rc[1], position[2] + rc[2]];
  const vertices: Vec3[] = hull.vertices.map((v) => {
    const r = obbQuatRotate(quat, v);
    return [center[0] + r[0], center[1] + r[1], center[2] + r[2]] as Vec3;
  });
  const faces: RigidHullFace[] = hull.faces.map((f) => {
    const normal = obbQuatRotate(quat, f.normal);
    const a = vertices[f.verts[0]];
    return { verts: f.verts, normal, offset: normal[0] * a[0] + normal[1] * a[1] + normal[2] * a[2] };
  });
  return { center, vertices, faces, edges: hull.edges, boundingRadius: hull.boundingRadius };
}

/** Place either arm of the union. */
export function placeShape(
  shape: RigidShape,
  position: Vec3,
  quat: [number, number, number, number],
): PlacedShape {
  return isRigidHull(shape) ? placeHull(shape, position, quat) : placeObb(shape, position, quat);
}

/** Farthest vertex of a placed hull along `dir` (world). */
export function hullSupportPoint(placed: PlacedHull, dir: Vec3): Vec3 {
  let best = placed.vertices[0];
  let bestD = best[0] * dir[0] + best[1] * dir[1] + best[2] * dir[2];
  for (let i = 1; i < placed.vertices.length; i++) {
    const v = placed.vertices[i];
    const d = v[0] * dir[0] + v[1] * dir[1] + v[2] * dir[2];
    if (d > bestD) { bestD = d; best = v; }
  }
  return best;
}

/** Support point of either arm (same convention as
 *  obbSupportPoint). */
export function shapeSupportPoint(shape: PlacedShape, dir: Vec3): Vec3 {
  return isPlacedHull(shape) ? hullSupportPoint(shape, dir) : obbSupportPoint(shape, dir);
}

/** Floor support offset of either arm (same convention as
 *  obbFloorSupportOffset: (support − centre) · floorNormal). */
export function shapeFloorSupportOffset(shape: PlacedShape, floorNormal: Vec3): number {
  if (!isPlacedHull(shape)) return obbFloorSupportOffset(shape, floorNormal);
  const p = hullSupportPoint(shape, [-floorNormal[0], -floorNormal[1], -floorNormal[2]]);
  return (
    (p[0] - shape.center[0]) * floorNormal[0]
    + (p[1] - shape.center[1]) * floorNormal[1]
    + (p[2] - shape.center[2]) * floorNormal[2]
  );
}

// ── Generic polytope SAT (hull arm) ──────────────────────────

interface PolytopeView {
  verts: Vec3[];
  faceNormals: Vec3[];
  edgeDirs: Vec3[];
  center: Vec3;
}

function obbPolytopeView(o: RigidObb): PolytopeView {
  const verts: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    const sx = (i & 1) === 0 ? -1 : 1;
    const sy = (i & 2) === 0 ? -1 : 1;
    const sz = (i & 4) === 0 ? -1 : 1;
    verts.push([
      o.center[0] + o.axes[0][0] * sx * o.halfExtents[0] + o.axes[1][0] * sy * o.halfExtents[1] + o.axes[2][0] * sz * o.halfExtents[2],
      o.center[1] + o.axes[0][1] * sx * o.halfExtents[0] + o.axes[1][1] * sy * o.halfExtents[1] + o.axes[2][1] * sz * o.halfExtents[2],
      o.center[2] + o.axes[0][2] * sx * o.halfExtents[0] + o.axes[1][2] * sy * o.halfExtents[1] + o.axes[2][2] * sz * o.halfExtents[2],
    ]);
  }
  return { verts, faceNormals: [...o.axes], edgeDirs: [...o.axes], center: o.center };
}

function hullPolytopeView(h: PlacedHull): PolytopeView {
  return {
    verts: h.vertices,
    faceNormals: h.faces.map((f) => f.normal),
    edgeDirs: h.edges.map(([i, j]) => {
      const a = h.vertices[i];
      const b = h.vertices[j];
      return [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as Vec3;
    }),
    center: h.center,
  };
}

function supportOfVerts(verts: Vec3[], dir: Vec3): Vec3 {
  let best = verts[0];
  let bestD = best[0] * dir[0] + best[1] * dir[1] + best[2] * dir[2];
  for (let i = 1; i < verts.length; i++) {
    const v = verts[i];
    const d = v[0] * dir[0] + v[1] * dir[1] + v[2] * dir[2];
    if (d > bestD) { bestD = d; best = v; }
  }
  return best;
}

/**
 * SAT between two convex polytopes given as vertex sets +
 * face normals + edge directions: candidate axes are the face
 * normals of both and every edge×edge cross product
 * (directions deduplicated). The contact point is the
 * midpoint of the two support points along the least-overlap
 * axis — the obbSatContact convention.
 */
function satPolytopeViews(a: PolytopeView, b: PolytopeView): ObbContact {
  const axes: Vec3[] = [];
  const addAxis = (raw: Vec3): void => {
    const len = Math.hypot(raw[0], raw[1], raw[2]);
    if (!(len > 1e-12)) return;
    const u: Vec3 = [raw[0] / len, raw[1] / len, raw[2] / len];
    for (const e of axes) {
      if (Math.abs(e[0] * u[0] + e[1] * u[1] + e[2] * u[2]) > 1 - 1e-9) return;
    }
    axes.push(u);
  };
  for (const n of a.faceNormals) addAxis(n);
  for (const n of b.faceNormals) addAxis(n);
  for (const ea of a.edgeDirs) {
    for (const eb of b.edgeDirs) addAxis(cross(ea, eb));
  }
  const dc: Vec3 = [b.center[0] - a.center[0], b.center[1] - a.center[1], b.center[2] - a.center[2]];
  let bestOverlap = Infinity;
  let bestNormal: Vec3 = [0, 0, 0];
  for (const axis of axes) {
    let minA = Infinity;
    let maxA = -Infinity;
    let minB = Infinity;
    let maxB = -Infinity;
    for (const v of a.verts) {
      const d = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
      if (d < minA) minA = d;
      if (d > maxA) maxA = d;
    }
    for (const v of b.verts) {
      const d = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
      if (d < minB) minB = d;
      if (d > maxB) maxB = d;
    }
    const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
    if (overlap < 0) return { ...SEPARATED };
    if (overlap < bestOverlap) {
      bestOverlap = overlap;
      const s = axis[0] * dc[0] + axis[1] * dc[1] + axis[2] * dc[2] < 0 ? -1 : 1;
      bestNormal = [axis[0] * s, axis[1] * s, axis[2] * s];
    }
  }
  const pa = supportOfVerts(a.verts, bestNormal);
  const pb = supportOfVerts(b.verts, [-bestNormal[0], -bestNormal[1], -bestNormal[2]]);
  return {
    hit: true,
    normal: bestNormal,
    depth: bestOverlap,
    point: [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2],
  };
}

/**
 * SAT contact between either arm of the union. OBB×OBB
 * delegates to obbSatContact verbatim (bit-identical legacy
 * path); any pair involving a hull takes the generic
 * polytope SAT.
 */
export function shapeSatContact(a: PlacedShape, b: PlacedShape): ObbContact {
  if (!isPlacedHull(a) && !isPlacedHull(b)) return obbSatContact(a, b);
  return satPolytopeViews(
    isPlacedHull(a) ? hullPolytopeView(a) : obbPolytopeView(a),
    isPlacedHull(b) ? hullPolytopeView(b) : obbPolytopeView(b),
  );
}
