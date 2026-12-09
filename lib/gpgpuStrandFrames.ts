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
export function computeBishopFramesInto(
  points: ArrayLike<number>,
  offset: number,
  count: number,
  out: StrandFrames,
): StrandFrames {
  const tangents = out.tangents;
  const normals = out.normals;
  const binormals = out.binormals;
  const px = (i: number) => points[offset + i * 3];
  const py = (i: number) => points[offset + i * 3 + 1];
  const pz = (i: number) => points[offset + i * 3 + 2];

  // Tangents: central differences, one-sided at the ends.
  // (normalize3 inlined: same hypot, same threshold, same divides.)
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(count - 1, i + 1);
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
  const t0x = tangents[0];
  const t0y = tangents[1];
  const t0z = tangents[2];
  let axisX = 1;
  let axisY = 0;
  let axisZ = 0;
  let best = Infinity;
  for (let a = 0; a < 3; a++) {
    const ax = a === 0 ? 1 : 0;
    const ay = a === 1 ? 1 : 0;
    const az = a === 2 ? 1 : 0;
    const d = Math.abs(ax * t0x + ay * t0y + az * t0z);
    if (d < best) { best = d; axisX = ax; axisY = ay; axisZ = az; }
  }
  const d0 = axisX * t0x + axisY * t0y + axisZ * t0z;
  {
    const vx = axisX - d0 * t0x;
    const vy = axisY - d0 * t0y;
    const vz = axisZ - d0 * t0z;
    const len = Math.hypot(vx, vy, vz);
    if (!(len > 1e-12)) {
      normals[0] = 0;
      normals[1] = 1;
      normals[2] = 0;
    } else {
      normals[0] = vx / len;
      normals[1] = vy / len;
      normals[2] = vz / len;
    }
  }

  // Parallel transport: rotate the previous normal by the
  // rotation taking t(i-1) to t(i); re-orthonormalize.
  for (let i = 1; i < count; i++) {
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
    const d = nx * bx + ny * by + nz * bz;
    const vx = nx - d * bx;
    const vy = ny - d * by;
    const vz = nz - d * bz;
    const len = Math.hypot(vx, vy, vz);
    if (!(len > 1e-12)) {
      normals[i * 3] = 0;
      normals[i * 3 + 1] = 1;
      normals[i * 3 + 2] = 0;
    } else {
      normals[i * 3] = vx / len;
      normals[i * 3 + 1] = vy / len;
      normals[i * 3 + 2] = vz / len;
    }
  }

  // Binormals: b = t x n.
  for (let i = 0; i < count; i++) {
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
  const scratch: StrandFrames = {
    tangents: new Float32Array(count * 3),
    normals: new Float32Array(count * 3),
    binormals: new Float32Array(count * 3),
  };
  return computeBishopFramesInto(points, offset, count, scratch);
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
