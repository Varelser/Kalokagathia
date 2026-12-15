/**
 * gpgpuStrandFrames.ts — E03-S2b: Bishop (parallel-transport)
 * frames for strand centerlines, and material frames from twist.
 *
 * For one strand's particle positions, computes a rotation-
 * minimizing frame per particle: the tangent from the centerline,
 * and a normal transported along the curve so that consecutive
 * frames differ only by the rotation that aligns the tangents
 * (no spurious twist about the tangent — the Bishop property).
 * The material frame is the Bishop frame rotated about the
 * tangent by the particle's twist angle phi (lib/
 * gpgpuStrandTwist.ts), which is the frame the ribbon rendering
 * orients by.
 *
 * Pure and deterministic: the initial normal is chosen by a fixed
 * rule (the world axis least aligned with the first tangent),
 * transport uses the tangent-alignment rotation (Rodrigues), with
 * a projection fallback for near-parallel / near-opposite steps.
 *
 * HOTSPOT-14: `computeBishopFramesInto` writes into a caller-held
 * scratch (see `createStrandFramesScratch`) so per-frame callers
 * do not allocate three Float32Arrays plus per-particle tuples on
 * every call. The arithmetic — operations, order, and constants —
 * is exactly the original `computeBishopFrames` arithmetic, so
 * results are bit-identical; `computeBishopFrames` itself keeps
 * its original allocating behaviour and signature.
 */

export interface StrandFrames {
  /** Per-particle unit tangents, xyz. */
  tangents: Float32Array;
  /** Per-particle Bishop normals, xyz. */
  normals: Float32Array;
  /** Per-particle binormals (tangent x normal), xyz. */
  binormals: Float32Array;
}

/**
 * Allocate a reusable StrandFrames scratch for up to `count`
 * particles. Pair with `computeBishopFramesInto`.
 */
export function createStrandFramesScratch(count: number): StrandFrames {
  return {
    tangents: new Float32Array(count * 3),
    normals: new Float32Array(count * 3),
    binormals: new Float32Array(count * 3),
  };
}

/**
 * Compute Bishop frames for one strand, writing into `out`
 * (which must hold at least `count * 3` elements per array).
 * `points` holds xyz triples; `offset` is the first particle's
 * component index; `count` is the particle count (>= 2).
 * Performs no allocation. Bit-identical to `computeBishopFrames`.
 */
/**
 * Orthonormalize v against the unit tangent t (E03S2B-2): the
 * projection v - (v.t)t, normalized. When the projection is
 * degenerate (v parallel to t, or non-finite), the old code
 * fell back through normalize3 to the fixed axis [0, 1, 0] —
 * which is itself parallel to a [0, 1, 0] tangent, so the
 * stored normal equalled the tangent and the binormal
 * t x n collapsed to zero (the ribbon width vanished). The
 * fallback now takes the world axis least aligned with t and
 * orthonormalizes that instead; its projection length is at
 * least sqrt(1 - 1/3), so the result is always a genuine unit
 * normal perpendicular to t.
 */
function orthonormalAgainst(
  vx: number, vy: number, vz: number,
  tx: number, ty: number, tz: number,
): [number, number, number] {
  const d = vx * tx + vy * ty + vz * tz;
  let ox = vx - d * tx;
  let oy = vy - d * ty;
  let oz = vz - d * tz;
  let len = Math.hypot(ox, oy, oz);
  if (!(len > 1e-9)) {
    const ax = Math.abs(tx);
    const ay = Math.abs(ty);
    const az = Math.abs(tz);
    let bx = 1; let by = 0; let bz = 0; let best = ax;
    if (ay < best) { bx = 0; by = 1; bz = 0; best = ay; }
    if (az < best) { bx = 0; by = 0; bz = 1; best = az; }
    const dd = bx * tx + by * ty + bz * tz;
    ox = bx - dd * tx;
    oy = by - dd * ty;
    oz = bz - dd * tz;
    len = Math.hypot(ox, oy, oz);
  }
  return [ox / len, oy / len, oz / len];
}


export function computeBishopFramesInto(
  points: ArrayLike<number>,
  offset: number,
  count: number,
  out: StrandFrames,
): StrandFrames {
  // Boundary (E03S2B-3), expressed for the Into form: the
  // contract is count >= 2. The count is sanitized so that
  // count <= 0 yields empty frames (the caller's valid
  // region is empty, so nothing is written) and count === 1
  // yields the canonical single frame explicitly (tangent =
  // the normalize3 fallback axis, normal = x orthonormalized
  // against it, binormal = t x n) instead of by incidental
  // fallthrough. For count >= 2 the arithmetic below is
  // unchanged (n === count).
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (n === 0) return out;
  if (n === 1) {
    out.tangents[0] = 0;
    out.tangents[1] = 1;
    out.tangents[2] = 0;
    out.normals[0] = 1;
    out.normals[1] = 0;
    out.normals[2] = 0;
    out.binormals[0] = 0;
    out.binormals[1] = 0;
    out.binormals[2] = -1;
    return out;
  }
  const tangents = out.tangents;
  const normals = out.normals;
  const binormals = out.binormals;
  const px = (i: number) => points[offset + i * 3];
  const py = (i: number) => points[offset + i * 3 + 1];
  const pz = (i: number) => points[offset + i * 3 + 2];

  // Tangents: central differences, one-sided at the ends.
  // (normalize3 inlined: same hypot, same threshold, same divides.)
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const dx = px(b) - px(a);
    const dy = py(b) - py(a);
    const dz = pz(b) - pz(a);
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 1e-12)) {
      tangents[i * 3] = 0;
      tangents[i * 3 + 1] = 1;
      tangents[i * 3 + 2] = 0;
    } else {
      tangents[i * 3] = dx / len;
      tangents[i * 3 + 1] = dy / len;
      tangents[i * 3 + 2] = dz / len;
    }
  }

  // Initial normal: the world axis least aligned with t0,
  // orthonormalized against t0 (fixed rule -> deterministic).
  // Tie handling (E03S2B-1): at the default vertical pose t0 =
  // (0,-1,0) the X and Z axes tie exactly at |a.t0| = 0, and a
  // strict-< argmin flips its winner under arbitrarily small
  // perturbations of t0, jumping the initial normal by 90 degrees.
  // Axes within AXIS_TIE_EPS of the minimum count as tied and the
  // fixed priority order (x, then y, then z — the same order the
  // trail geometry's leastAlignedAxis documents) decides among
  // them, so the choice is stable under perturbations below eps.
  // The conditioning cost is nil: a tied axis is within eps of
  // least-aligned, far below the 1/sqrt(3) worst case.
  const AXIS_TIE_EPS = 1e-3;
  const t0: [number, number, number] = [tangents[0], tangents[1], tangents[2]];
  const axes: Array<[number, number, number]> = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const dots = axes.map((a) => Math.abs(a[0] * t0[0] + a[1] * t0[1] + a[2] * t0[2]));
  const minDot = Math.min(...dots);
  let axis = axes[0];
  for (let i = 0; i < axes.length; i++) {
    if (dots[i] <= minDot + AXIS_TIE_EPS) { axis = axes[i]; break; }
  }
  const [n0x, n0y, n0z] = orthonormalAgainst(axis[0], axis[1], axis[2], t0[0], t0[1], t0[2]);
  normals[0] = n0x;
  normals[1] = n0y;
  normals[2] = n0z;

  // Parallel transport: rotate the previous normal by the
  // rotation taking t(i-1) to t(i); re-orthonormalize.
  for (let i = 1; i < n; i++) {
    const ax = tangents[(i - 1) * 3];
    const ay = tangents[(i - 1) * 3 + 1];
    const az = tangents[(i - 1) * 3 + 2];
    const bx = tangents[i * 3];
    const by = tangents[i * 3 + 1];
    const bz = tangents[i * 3 + 2];
    let nx = normals[(i - 1) * 3];
    let ny = normals[(i - 1) * 3 + 1];
    let nz = normals[(i - 1) * 3 + 2];
    // Rotation axis a x b and cos of the angle.
    let rx = ay * bz - az * by;
    let ry = az * bx - ax * bz;
    let rz = ax * by - ay * bx;
    const cos = ax * bx + ay * by + az * bz;
    const sinLen = Math.hypot(rx, ry, rz);
    if (sinLen > 1e-9 && cos > -0.9999) {
      rx /= sinLen; ry /= sinLen; rz /= sinLen;
      const sin = sinLen;
      // Rodrigues: v' = v cos + (r x v) sin + r (r . v) (1 - cos)
      const cx = ry * nz - rz * ny;
      const cy = rz * nx - rx * nz;
      const cz = rx * ny - ry * nx;
      const rd = rx * nx + ry * ny + rz * nz;
      nx = nx * cos + cx * sin + rx * rd * (1 - cos);
      ny = ny * cos + cy * sin + ry * rd * (1 - cos);
      nz = nz * cos + cz * sin + rz * rd * (1 - cos);
    }
    // Re-orthonormalize against the current tangent (also the
    // fallback path for degenerate steps).
    const [ox, oy, oz] = orthonormalAgainst(nx, ny, nz, bx, by, bz);
    normals[i * 3] = ox;
    normals[i * 3 + 1] = oy;
    normals[i * 3 + 2] = oz;
  }

  // Binormals: b = t x n.
  for (let i = 0; i < n; i++) {
    const tx = tangents[i * 3];
    const ty = tangents[i * 3 + 1];
    const tz = tangents[i * 3 + 2];
    const nx = normals[i * 3];
    const ny = normals[i * 3 + 1];
    const nz = normals[i * 3 + 2];
    binormals[i * 3] = ty * nz - tz * ny;
    binormals[i * 3 + 1] = tz * nx - tx * nz;
    binormals[i * 3 + 2] = tx * ny - ty * nx;
  }
  return out;
}

/**
 * Compute Bishop frames for one strand.
 * `points` holds xyz triples; `offset` is the first particle's
 * component index; `count` is the particle count (>= 2).
 */
export function computeBishopFrames(
  points: ArrayLike<number>,
  offset: number,
  count: number,
): StrandFrames {
  // Boundary (E03S2B-3): sanitize before allocating, so a
  // negative or non-finite count cannot throw in the
  // Float32Array constructor (see computeBishopFramesInto).
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  const scratch: StrandFrames = {
    tangents: new Float32Array(n * 3),
    normals: new Float32Array(n * 3),
    binormals: new Float32Array(n * 3),
  };
  return computeBishopFramesInto(points, offset, n, scratch);
}

/**
 * The material normal at particle i: the Bishop normal rotated
 * about the tangent by the twist angle phi (radians).
 * Returns [x, y, z]. When `out` is given it is written into and
 * returned instead of allocating a new tuple (HOTSPOT-14).
 */
export function materialNormal(
  frames: StrandFrames,
  i: number,
  phi: number,
  out?: [number, number, number],
): [number, number, number] {
  const nx = frames.normals[i * 3];
  const ny = frames.normals[i * 3 + 1];
  const nz = frames.normals[i * 3 + 2];
  if (phi === 0) {
    if (out) { out[0] = nx; out[1] = ny; out[2] = nz; return out; }
    return [nx, ny, nz];
  }
  const bx = frames.binormals[i * 3];
  const by = frames.binormals[i * 3 + 1];
  const bz = frames.binormals[i * 3 + 2];
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  const rx = nx * c + bx * s;
  const ry = ny * c + by * s;
  const rz = nz * c + bz * s;
  if (out) { out[0] = rx; out[1] = ry; out[2] = rz; return out; }
  return [rx, ry, rz];
}
