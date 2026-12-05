/**
 * Spawn-kin collision attribution (SPAWN-COLLIDE stage 1).
 *
 * The collision trigger: a death the drive observed is
 * attributed to a collision when the dead particle's last
 * live state (the drive's previous-cycle snapshot) was in
 * contact with a boundary / obstacle AND its approach speed
 * at that contact was at or above the internal impact
 * threshold. Grazing contacts (approach speed below the
 * threshold) never count — a resting contact would otherwise
 * fire the trigger every cycle and empty its meaning.
 *
 * Scope of stage 1 (the placement sheet's decision): the
 * boundary sphere and the analytic SDF collider (sphere /
 * box / torus / capsule; the gyroid field is excluded — its
 * normal needs the field gradient, a later extension), and
 * particle-particle collisions are out (solver contacts are
 * not wired to the lifecycle). The GLSL side of the same
 * judgement lives in the position pass (uSpawnCollideKill):
 * it respawns on the same threshold so a collision death
 * actually happens for the drive to observe; both sides use
 * SPAWN_COLLIDE_IMPACT_MIN and the same contact tests.
 *
 * Attribution is a re-evaluation from the snapshot, not a
 * read of the position pass's internal contact flag (the
 * pass has no second output to stamp it into). Edge cases
 * can disagree with the pass's own contact bookkeeping
 * (contact that begins only after integration); the trigger
 * then simply does not fire for that death, which the death
 * trigger (SPAWN-S3) still covers when it stands.
 */

/** Impact threshold (velocity units per second of approach
 *  speed). An internal constant by the sheet's decision —
 *  not a config key. */
export const SPAWN_COLLIDE_IMPACT_MIN = 1.2;

/** Contact band: a snapshot position within this distance
 *  of a surface counts as in contact (the snapshot is up to
 *  one drive cadence older than the death). */
export const SPAWN_COLLIDE_CONTACT_BAND = 0.05;

export interface SpawnCollideColliderSlice {
  /** The boundary sphere radius (gpgpuBounceRadius). The
   *  position pass clamps at radius * 1.05. */
  bounceRadius: number;
  sdfEnabled: boolean;
  sdfShape: 'sphere' | 'box' | 'torus' | 'capsule' | 'gyroid';
  sdfCenter: readonly [number, number, number];
  sdfSize: number;
}

type Vec3 = readonly [number, number, number];

function sdfDistanceAndNormal(
  shape: SpawnCollideColliderSlice['sdfShape'],
  p: Vec3,
  c: Vec3,
  size: number,
): { d: number; n: [number, number, number] } | null {
  const dx = p[0] - c[0];
  const dy = p[1] - c[1];
  const dz = p[2] - c[2];
  if (shape === 'sphere') {
    const len = Math.hypot(dx, dy, dz) || 1e-4;
    return { d: len - size, n: [dx / len, dy / len, dz / len] };
  }
  if (shape === 'box') {
    const qx = Math.abs(dx) - size;
    const qy = Math.abs(dy) - size;
    const qz = Math.abs(dz) - size;
    const ox = Math.max(qx, 0);
    const oy = Math.max(qy, 0);
    const oz = Math.max(qz, 0);
    const outside = Math.hypot(ox, oy, oz);
    const d = outside + Math.min(Math.max(qx, Math.max(qy, qz)), 0);
    let n: [number, number, number];
    if (outside > 0) {
      n = [ox * Math.sign(dx), oy * Math.sign(dy), oz * Math.sign(dz)];
      const nl = Math.hypot(n[0], n[1], n[2]) || 1e-4;
      n = [n[0] / nl, n[1] / nl, n[2] / nl];
    } else if (qx > qy && qx > qz) n = [Math.sign(dx), 0, 0];
    else if (qy > qz) n = [0, Math.sign(dy), 0];
    else n = [0, 0, Math.sign(dz)];
    return { d, n };
  }
  if (shape === 'torus') {
    const ringR = size;
    const tubeR = size * 0.35;
    const lxz = Math.hypot(dx, dz) || 1e-3;
    const ringD = lxz - ringR;
    const d = Math.hypot(ringD, dy) - tubeR;
    let n: [number, number, number] = [
      (dx / lxz) * ringD,
      dy,
      (dz / lxz) * ringD,
    ];
    const nl = Math.hypot(n[0], n[1], n[2]) || 1e-4;
    n = [n[0] / nl, n[1] / nl, n[2] / nl];
    return { d, n };
  }
  if (shape === 'capsule') {
    const yc = Math.max(-size, Math.min(size, dy));
    const px = dx;
    const py = dy - yc;
    const pz = dz;
    const len = Math.hypot(px, py, pz) || 1e-4;
    return { d: len - size * 0.4, n: [px / len, py / len, pz / len] };
  }
  return null; // gyroid: excluded in stage 1
}

/**
 * The impact (approach speed) of a particle at a snapshot
 * state, or 0 when it is not in qualifying contact. The
 * boundary sphere's surface is at bounceRadius * 1.05 (the
 * clamp the position pass applies); its outward normal is
 * the position direction, so the approach speed is the
 * outward radial speed. For the SDF collider the approach
 * speed is the velocity against the surface normal.
 */
export function spawnCollideImpactAt(
  pos: Vec3,
  vel: Vec3,
  colliders: SpawnCollideColliderSlice,
): number {
  let impact = 0;
  const radius = colliders.bounceRadius * 1.05;
  const dist = Math.hypot(pos[0], pos[1], pos[2]);
  if (radius > 0 && dist >= radius - SPAWN_COLLIDE_CONTACT_BAND && dist > 1e-6) {
    const outward = (vel[0] * pos[0] + vel[1] * pos[1] + vel[2] * pos[2]) / dist;
    if (outward > impact) impact = outward;
  }
  if (colliders.sdfEnabled && colliders.sdfSize > 0) {
    const hit = sdfDistanceAndNormal(colliders.sdfShape, pos, colliders.sdfCenter, colliders.sdfSize);
    if (hit && hit.d <= SPAWN_COLLIDE_CONTACT_BAND) {
      const approach = -(vel[0] * hit.n[0] + vel[1] * hit.n[1] + vel[2] * hit.n[2]);
      if (approach > impact) impact = approach;
    }
  }
  return impact;
}

/** Whether a snapshot state counts as a collision death:
 *  in contact with an impact at or above the threshold. */
export function spawnCollideQualifies(
  pos: Vec3,
  vel: Vec3,
  colliders: SpawnCollideColliderSlice,
): boolean {
  return spawnCollideImpactAt(pos, vel, colliders) >= SPAWN_COLLIDE_IMPACT_MIN;
}
