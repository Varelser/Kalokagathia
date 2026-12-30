/**
 * Moving particles painting a receiving surface (U7-7 B, row 3).
 *
 * Reads the particle positions of each stepped frame and writes
 * where a particle touches the surface: on arrival, and again each
 * time it has moved a quarter of the paint radius along the
 * surface. A particle at rest therefore does not keep adding
 * paint, and the result does not depend on how long it rests.
 */

import type { ParticleConfig } from '../types';
import { createSurfaceHit, firstSurfaceContact, nearestOnSurface } from './surfacePaintMesh';
import {
  surfaceToLocal,
  surfaceToWorld,
  writeSurfacePaint,
  type PaintColor,
  type PaintSurface,
  type Vec3,
} from './surfacePaint';

export interface ParticlePaintSettings {
  radius: number;
  amount: number;
  color: PaintColor;
  contact: number;
  /** Follow the path between frames. Off = test the frame
   *  positions only (see particlePathIsContinuous). */
  sweep: boolean;
}

/**
 * Whether two consecutive positions of a pool slot are joined by a
 * real path. A respawn moves a slot without a path. While the age
 * runs, a respawn is recognised by the age going backwards; with
 * the age off nothing in the pool marks it, so the path is
 * followed only when no respawn source is on. Pointer repainting
 * moves particles without touching the age at all.
 */
export function particlePathIsContinuous(config: ParticleConfig): boolean {
  if (config.gpgpuMouseEnabled && config.gpgpuMouseMode === 'paint') return false;
  if (config.gpgpuAgeEnabled) return true;
  return !(config.gpgpuKillBoundary || config.gpgpuKillMask || config.gpgpuCollisionKill
    || config.gpgpuGroupKillEnabled || config.gpgpuSpawnEventEnabled || config.gpgpuSpawnKinEnabled
    || config.gpgpuPredationEnabled || config.gpgpuParticleRules || config.gpgpuParticleRulesLive
    || config.gpgpuRuleSets);
}

/** The draw shader can push particles off their simulated position
 *  (image / noise displacement). Contacts would then differ from
 *  what is displayed, so row 3 pauses, as it does while the mesh
 *  itself is deformed. */
export function particleDisplayIsDisplaced(config: ParticleConfig): boolean {
  return (config.gpgpuMapDisplaceAmount || 0) !== 0 || (config.gpgpuNoiseMapDisplaceAmount || 0) !== 0;
}

/** Below this height a slot is parked (the pool's -99999). */
const PARKED_Y = -90000;

const hit = createSurfaceHit();
const a: Vec3 = [0, 0, 0];
const b: Vec3 = [0, 0, 0];
const world: Vec3 = [0, 0, 0];

export class ParticlePaintTracker {
  /** Last world position and age per slot; NaN = none. */
  private previous = new Float32Array(0);

  /** Last painted point per slot, surface-local; NaN = not
   *  touching. */
  private painted = new Float32Array(0);

  reset(): void {
    this.previous.fill(Number.NaN);
    this.painted.fill(Number.NaN);
  }

  /**
   * One stepped frame. `positions` is the pool's RGBA readback
   * (xyz, age), `matrix` the column-major world matrix the
   * particles are drawn with. Returns the number of writes.
   */
  update(
    surface: PaintSurface,
    positions: Float32Array,
    matrix: ArrayLike<number>,
    settings: ParticlePaintSettings,
  ): number {
    if (this.previous.length !== positions.length) {
      this.previous = new Float32Array(positions.length).fill(Number.NaN);
      this.painted = new Float32Array((positions.length / 4) * 3).fill(Number.NaN);
    }
    const { placement, mesh } = surface;
    const P = this.previous;
    const D = this.painted;
    const M = matrix;
    const contact = settings.contact / placement.scale;
    const spacing = (settings.radius * 0.25) / placement.scale;
    let writes = 0;
    if (!(contact > 0) || !(spacing > 0)) return 0;
    for (let o = 0, d = 0; o < positions.length; o += 4, d += 3) {
      const px = positions[o];
      const py = positions[o + 1];
      const pz = positions[o + 2];
      const age = positions[o + 3];
      if (!(py > PARKED_Y) || !Number.isFinite(px + py + pz)) {
        P[o] = Number.NaN;
        D[d] = Number.NaN;
        continue;
      }
      const x = M[0] * px + M[4] * py + M[8] * pz + M[12];
      const y = M[1] * px + M[5] * py + M[9] * pz + M[13];
      const z = M[2] * px + M[6] * py + M[10] * pz + M[14];
      const joined = settings.sweep && !Number.isNaN(P[o]) && age >= P[o + 3];
      if (!joined && settings.sweep) D[d] = Number.NaN;
      surfaceToLocal(placement, x, y, z, b);
      if (joined) surfaceToLocal(placement, P[o], P[o + 1], P[o + 2], a);
      else {
        a[0] = b[0];
        a[1] = b[1];
        a[2] = b[2];
      }
      P[o] = x;
      P[o + 1] = y;
      P[o + 2] = z;
      P[o + 3] = age;

      let length = Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 + (b[2] - a[2]) ** 2);
      let touched = false;
      while (firstSurfaceContact(mesh, a[0], a[1], a[2], b[0], b[1], b[2], contact, hit)) {
        touched = true;
        const moved = (hit.x - D[d]) ** 2 + (hit.y - D[d + 1]) ** 2 + (hit.z - D[d + 2]) ** 2;
        // A hair under the spacing: the path advances by exactly that
        // much, and rounding must not skip every other write.
        if (!(moved < spacing * spacing * 0.99)) {
          D[d] = hit.x;
          D[d + 1] = hit.y;
          D[d + 2] = hit.z;
          surfaceToWorld(placement, hit.x, hit.y, hit.z, world);
          writeSurfacePaint(surface, world, settings.radius, settings.amount, settings.color);
          writes += 1;
        }
        // Continue along the rest of this frame's path.
        const next = hit.along + spacing;
        if (next >= length) break;
        length -= next;
        const f = next / (length + next);
        a[0] += (b[0] - a[0]) * f;
        a[1] += (b[1] - a[1]) * f;
        a[2] += (b[2] - a[2]) * f;
      }
      if (!touched || !nearestOnSurface(mesh, b[0], b[1], b[2], contact, hit)) D[d] = Number.NaN;
    }
    return writes;
  }
}
