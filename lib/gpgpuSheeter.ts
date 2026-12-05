// Sheeter (surface force family, 2026-12-04): a dedicated
// surface force that counteracts surface-tension contraction
// and promotes thin liquid sheets — the behaviour RealFlow's
// Sheeter daemon exists for, expressed in the product's force
// grammar as a general force-order chunk ('sheeter') with its
// own neighbour scan, like the generic 'surface-tension'
// chunk. TS twin of the GLSL chunk
// (VEL_FRAG_FORCE_SHEETER in
// components/gpgpuShaderSimulationVelocityMainForces.ts);
// same discrete form, so the two can be held comparable.
//
// The law, per particle i:
//   rho_i  — the kernel sum of the shared SPH kernel
//            w = max(0, 1 - q^2) over the scan radius (the
//            range key), exactly the product's density
//            definition.
//   w_i    — the surface weight: the density deficit against
//            the rest density, remapped by the threshold key:
//            deficit = clamp(1 - rho_i / rho0, 0, 1),
//            w_i = clamp((deficit - t) / (1 - t), 0, 1).
//            The same deficit form as the SPH surface
//            selectivity (lib/gpgpuLifecycle.ts).
//   n_i    — the outward normal: the colour-field gradient
//            gradC (the Akinci accumulators' form) points
//            toward the bulk, so n_i = -gradC / |gradC|.
//   normal component  — w_i * n_i (a unit push, weighted).
//   tangent component — the kernel-weighted separation sum
//            S = sum_j w_ij (x_i - x_j), projected onto the
//            tangent plane: S - n_i (n_i . S). Surface
//            neighbours spread apart within the sheet.
//            (The design's both-surface weight w_i * w_j is
//            NOT in this form: a single-pass scan cannot know
//            the neighbour's own density. The self weight w_i
//            gates the whole force instead; recorded in the
//            implementation record.)
//   F = strength * (NORMAL_GAIN * (w_i * n_i) + TANGENT_GAIN
//       * w_i * tangent) , capped at SHEETER_FORCE_CAP —
//       the Akinci cap discipline. The shader applies the
//       sum at strength * dt, like the other gentle forces.
// The twin returns the components separately so tests and
// measurements can see them apart.

export interface SheeterVec3 { x: number; y: number; z: number }

export const SHEETER_NORMAL_GAIN = 1.0;
export const SHEETER_TANGENT_GAIN = 1.0;
export const SHEETER_FORCE_CAP = 3.0;
/** Rest-density lattice spacing, as a fraction of the range —
 *  the PBF density derivation's ratio (lib/gpgpuPbfDensity.ts). */
export const SHEETER_REST_SPACING_RATIO = 0.55;

export function clampSheeterStrength(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, v);
}

export function clampSheeterThreshold(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(0.999, Math.max(0, v));
}

export function clampSheeterRange(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 40;
  return v;
}

/**
 * The interior rest density of the Sheeter kernel sum for a
 * scan range h: the (1 - q^2) kernel summed over a regular
 * lattice of spacing 0.55 h (self excluded), the same
 * derivation shape as pbfRestDensityForH.
 */
export function sheeterRestDensityForRange(h: number): number {
  const range = Math.max(0.001, h);
  const d = SHEETER_REST_SPACING_RATIO * range;
  const R = Math.ceil(range / d);
  let rho = 0;
  for (let ix = -R; ix <= R; ix++) {
    for (let iy = -R; iy <= R; iy++) {
      for (let iz = -R; iz <= R; iz++) {
        if (ix === 0 && iy === 0 && iz === 0) continue;
        const r = Math.sqrt(ix * ix + iy * iy + iz * iz) * d;
        if (r >= range || r <= 0.001) continue;
        const q = r / range;
        rho += Math.max(0, 1 - q * q);
      }
    }
  }
  return rho;
}

/** The surface weight from a density, per the header. */
export function sheeterSurfaceWeight(density: number, restDensity: number, threshold: number): number {
  const rho0 = Math.max(0.0001, restDensity);
  const deficit = Math.min(1, Math.max(0, 1 - density / rho0));
  const t = clampSheeterThreshold(threshold);
  return Math.min(1, Math.max(0, (deficit - t) / (1 - t)));
}

export interface SheeterForceResult {
  /** w_i * n_i (before strength). */
  normal: SheeterVec3;
  /** w_i * the tangent-projected separation sum (before strength). */
  tangent: SheeterVec3;
  /** The capped sum (before strength): NORMAL_GAIN * normal + TANGENT_GAIN * tangent, capped. */
  sum: SheeterVec3;
  /** The surface weight w_i. */
  weight: number;
  /** The kernel density rho_i the weight came from. */
  density: number;
}

/**
 * The Sheeter force sum for one particle (before the
 * strength multiplier — strength only gates the zero case,
 * like the Akinci twin). `neighbours` are the positions
 * inside the scan range (the caller filters; entries at the
 * particle's own position are skipped by the range test).
 */
export function sheeterForce(
  selfPos: SheeterVec3,
  neighbours: ReadonlyArray<{ pos: SheeterVec3 }>,
  range: number,
  strength: number,
  threshold: number,
  restDensity: number,
): SheeterForceResult {
  const zero: SheeterVec3 = { x: 0, y: 0, z: 0 };
  const out: SheeterForceResult = { normal: { ...zero }, tangent: { ...zero }, sum: { ...zero }, weight: 0, density: 0 };
  const h = clampSheeterRange(range);
  const h2 = h * h;
  let rho = 0;
  let gradX = 0;
  let gradY = 0;
  let gradZ = 0;
  let sepX = 0;
  let sepY = 0;
  let sepZ = 0;
  for (const other of neighbours) {
    const dx = selfPos.x - other.pos.x;
    const dy = selfPos.y - other.pos.y;
    const dz = selfPos.z - other.pos.z;
    const r2 = dx * dx + dy * dy + dz * dz;
    if (r2 >= h2 || r2 <= 0.001) continue;
    const rl = Math.sqrt(r2);
    const q = rl / h;
    const w = Math.max(0, 1 - q * q);
    rho += w;
    gradX += (-2.0 * dx) / h2;
    gradY += (-2.0 * dy) / h2;
    gradZ += (-2.0 * dz) / h2;
    sepX += dx * w;
    sepY += dy * w;
    sepZ += dz * w;
  }
  out.density = rho;
  const weight = sheeterSurfaceWeight(rho, restDensity, threshold);
  out.weight = weight;
  if (clampSheeterStrength(strength) <= 0 || weight <= 0) return out;
  const gradLen = Math.sqrt(gradX * gradX + gradY * gradY + gradZ * gradZ);
  let nx = 0;
  let ny = 0;
  let nz = 0;
  if (gradLen > 0.000001) {
    nx = -gradX / gradLen;
    ny = -gradY / gradLen;
    nz = -gradZ / gradLen;
  }
  out.normal = { x: weight * nx, y: weight * ny, z: weight * nz };
  const dotNS = nx * sepX + ny * sepY + nz * sepZ;
  out.tangent = {
    x: weight * (sepX - nx * dotNS),
    y: weight * (sepY - ny * dotNS),
    z: weight * (sepZ - nz * dotNS),
  };
  const sum = {
    x: SHEETER_NORMAL_GAIN * out.normal.x + SHEETER_TANGENT_GAIN * out.tangent.x,
    y: SHEETER_NORMAL_GAIN * out.normal.y + SHEETER_TANGENT_GAIN * out.tangent.y,
    z: SHEETER_NORMAL_GAIN * out.normal.z + SHEETER_TANGENT_GAIN * out.tangent.z,
  };
  const sumLen = Math.sqrt(sum.x * sum.x + sum.y * sum.y + sum.z * sum.z);
  if (sumLen > SHEETER_FORCE_CAP) {
    const s = SHEETER_FORCE_CAP / sumLen;
    sum.x *= s;
    sum.y *= s;
    sum.z *= s;
  }
  out.sum = sum;
  return out;
}

/** The resolved Sheeter plan the runtime consumes. */
export interface SheeterPlan {
  strength: number;
  threshold: number;
  range: number;
  restDensity: number;
}

export function resolveSheeterPlan(
  config: { gpgpuSheeterStrength?: number; gpgpuSheeterSurfaceThreshold?: number; gpgpuSheeterRange?: number },
): SheeterPlan {
  const range = clampSheeterRange(config.gpgpuSheeterRange ?? 40);
  return {
    strength: clampSheeterStrength(config.gpgpuSheeterStrength ?? 0),
    threshold: clampSheeterThreshold(config.gpgpuSheeterSurfaceThreshold ?? 0.15),
    range,
    restDensity: sheeterRestDensityForRange(range),
  };
}

/** The chunk stands exactly while the strength is above zero. */
export function sheeterActive(
  config: { gpgpuSheeterStrength?: number },
): boolean {
  return clampSheeterStrength(config.gpgpuSheeterStrength ?? 0) > 0;
}
