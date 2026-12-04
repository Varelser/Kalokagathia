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
 */

export interface StrandFrames {
  /** Per-particle unit tangents, xyz. */
  tangents: Float32Array;
  /** Per-particle Bishop normals, xyz. */
  normals: Float32Array;
  /** Per-particle binormals (tangent x normal), xyz. */
  binormals: Float32Array;
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-12)) return [0, 1, 0];
  return [x / len, y / len, z / len];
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
  const tangents = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const binormals = new Float32Array(count * 3);
  const px = (i: number) => points[offset + i * 3];
  const py = (i: number) => points[offset + i * 3 + 1];
  const pz = (i: number) => points[offset + i * 3 + 2];

  // Tangents: central differences, one-sided at the ends.
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(count - 1, i + 1);
    const [tx, ty, tz] = normalize3(px(b) - px(a), py(b) - py(a), pz(b) - pz(a));
    tangents[i * 3] = tx;
    tangents[i * 3 + 1] = ty;
    tangents[i * 3 + 2] = tz;
  }

  // Initial normal: the world axis least aligned with t0,
  // orthonormalized against t0 (fixed rule -> deterministic).
  const t0: [number, number, number] = [tangents[0], tangents[1], tangents[2]];
  const axes: Array<[number, number, number]> = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  let axis = axes[0];
  let best = Infinity;
  for (const a of axes) {
    const d = Math.abs(a[0] * t0[0] + a[1] * t0[1] + a[2] * t0[2]);
    if (d < best) { best = d; axis = a; }
  }
  const d0 = axis[0] * t0[0] + axis[1] * t0[1] + axis[2] * t0[2];
  const [n0x, n0y, n0z] = normalize3(
    axis[0] - d0 * t0[0], axis[1] - d0 * t0[1], axis[2] - d0 * t0[2],
  );
  normals[0] = n0x;
  normals[1] = n0y;
  normals[2] = n0z;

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
    const [ox, oy, oz] = normalize3(nx - d * bx, ny - d * by, nz - d * bz);
    normals[i * 3] = ox;
    normals[i * 3 + 1] = oy;
    normals[i * 3 + 2] = oz;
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
  return { tangents, normals, binormals };
}

/**
 * The material normal at particle i: the Bishop normal rotated
 * about the tangent by the twist angle phi (radians).
 * Returns [x, y, z].
 */
export function materialNormal(
  frames: StrandFrames,
  i: number,
  phi: number,
): [number, number, number] {
  const nx = frames.normals[i * 3];
  const ny = frames.normals[i * 3 + 1];
  const nz = frames.normals[i * 3 + 2];
  if (phi === 0) return [nx, ny, nz];
  const bx = frames.binormals[i * 3];
  const by = frames.binormals[i * 3 + 1];
  const bz = frames.binormals[i * 3 + 2];
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return [nx * c + bx * s, ny * c + by * s, nz * c + bz * s];
}
