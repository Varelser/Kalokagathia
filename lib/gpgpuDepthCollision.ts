/**
 * Scene depth collider (UE5 #12, unit ue5-12-depth-collision).
 *
 * The single resolution point for the depth collider: the
 * scene depth capture (components/SceneDepthCapture.tsx,
 * lib/sceneDepth.ts) becomes a collision source alongside the
 * analytic SDF / mesh SDF colliders. The position pass owns
 * the exact push-out, the velocity pass owns the response —
 * the same split as the mesh SDF collider.
 *
 * The unit's fixed design (record:
 * expanded-ruler/record-ue5-12-depth-collision-implementation-20261220.md):
 *
 *   - Four keys, all default-off / legacy-equal. The enable
 *     key joins the SceneDepthCapture mount set in AppScene
 *     (one OR term), so at the default off the capture never
 *     mounts for this feature and nothing changes.
 *   - Frame pairing: the capture publishes the depth texture
 *     and the camera snapshot (view-projection, its inverse,
 *     camera position) as a pair from the same frame
 *     (lib/sceneDepth.ts). In the standard AppScene
 *     composition the capture subscribes before the sim, so
 *     consumers read the current frame's pair; if the capture
 *     mounts later than the sim (a runtime mount after a
 *     condition change), the pair the sim reads is the
 *     previous frame's — the two halves are never mixed
 *     across frames, so the reconstruction stays consistent.
 *     While a deterministic job is active the snapshot is
 *     held null (the lib/prevCameraMatrix.ts discipline) and
 *     the collider never fires.
 *   - Shader form: builder variant options in both sim
 *     passes (the Phase 19 splicing discipline — the stock
 *     shader strings stay byte-identical while the key is
 *     off). The variant spends one sampler2D per pass, only
 *     while the key stands.
 *   - No contact bookkeeping: collisionContact /
 *     collisionTrack are not fed (the mesh SDF precedent —
 *     SPAWN-COLLIDE's source identification covers the
 *     sphere shell and the analytic SDF only).
 *   - WebGPU: NOT wired. The WGSL compute twin
 *     (lib/webgpuCompute.ts) has no scene-depth source at
 *     all — there is nothing to twin against — so the depth
 *     collider is unavailable on the WebGPU path. Recorded
 *     as this unit's explicit refusal / leftover, the same
 *     shape as xp3-wind-mass's WGSL remainder.
 *
 * The collision law (mirrored by the GLSL chunks in the two
 * sim passes; the CPU twins below are the testable form):
 * project the particle into the depth camera; outside the
 * frustum, behind the camera, or over a far-depth texel
 * (depth 1.0 = no geometry) there is no collision. The
 * surface point is reconstructed from the texel depth
 * through the inverse view-projection; the normal comes
 * from the neighbouring texels' reconstructed points,
 * oriented toward the camera (a far neighbour degrades the
 * normal to the view direction). Penetration is the signed
 * distance along the normal, pen = dot(particle - surface,
 * normal): the position pass pushes a particle with pen < 0
 * out to the surface plus the margin; the velocity pass
 * answers while pen < DEPTH_COLLISION_RESPONSE_BAND with
 * the mesh SDF response shape (tangential damped by
 * friction, normal component reflected with bounce).
 */
import type { ParticleConfig } from '../types';

/** Velocity response band (world units along the surface
 *  normal): the velocity pass answers while the particle is
 *  behind the surface or within this distance in front of
 *  it. Mirrored as a literal in the velocity shader chunk. */
export const DEPTH_COLLISION_RESPONSE_BAND = 0.5;

export interface ResolvedDepthCollision {
  /** Master key: the collider stands (shader variants are
   *  built) only while this is true. */
  enabled: boolean;
  /** Restitution of the velocity response, [0, 1]. */
  bounce: number;
  /** Tangential damping of the velocity response, [0, 1]. */
  friction: number;
  /** Distance kept from the surface after the push-out,
   *  [0, 0.5]. */
  margin: number;
}

type DepthCollisionConfig = Pick<
  ParticleConfig,
  'gpgpuDepthCollisionEnabled' | 'gpgpuDepthCollisionBounce' | 'gpgpuDepthCollisionFriction' | 'gpgpuDepthCollisionMargin'
>;

function clampDepthCollision(value: number | undefined, fallback: number, min: number, max: number): number {
  const v = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, v));
}

export function resolveDepthCollision(config: DepthCollisionConfig): ResolvedDepthCollision {
  return {
    enabled: !!config.gpgpuDepthCollisionEnabled,
    bounce: clampDepthCollision(config.gpgpuDepthCollisionBounce, 0.4, 0, 1),
    friction: clampDepthCollision(config.gpgpuDepthCollisionFriction, 0.1, 0, 1),
    margin: clampDepthCollision(config.gpgpuDepthCollisionMargin, 0.05, 0, 0.5),
  };
}

/** The depth-collision shader variants stand only while the
 *  master key is on. Runtime liveness (capture mounted,
 *  snapshot published, no deterministic job) is resolved per
 *  frame by the passes into uDepthCollisionLive. */
export function depthCollisionActive(config: Pick<ParticleConfig, 'gpgpuDepthCollisionEnabled'>): boolean {
  return !!config.gpgpuDepthCollisionEnabled;
}

// ---------------------------------------------------------------------------
// CPU twins of the shader law (plain arrays; matrices are
// column-major 16-tuples in THREE.Matrix4.elements layout).

export type DepthVec3 = readonly [number, number, number];
export type DepthMat4 = readonly number[];

/** Unproject (uv, depth01) through the inverse
 *  view-projection. Mirrors kaloDepthWorldFromDepth in the
 *  shader chunks (and kaloTemporalWorldFromDepth before it). */
export function depthSurfacePoint(uv: readonly [number, number], depth01: number, invViewProjection: DepthMat4): DepthVec3 {
  const cx = uv[0] * 2 - 1;
  const cy = uv[1] * 2 - 1;
  const cz = depth01 * 2 - 1;
  const m = invViewProjection;
  const x = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
  const y = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
  const z = m[2] * cx + m[6] * cy + m[10] * cz + m[14];
  const w = m[3] * cx + m[7] * cy + m[11] * cz + m[15];
  const invW = Math.abs(w) > 1e-8 ? 1 / w : 0;
  return [x * invW, y * invW, z * invW];
}

/** Project a world point through the view-projection;
 *  returns [ndcX, ndcY, ndcZ, w]. */
export function depthProjectPoint(point: DepthVec3, viewProjection: DepthMat4): [number, number, number, number] {
  const m = viewProjection;
  const [px, py, pz] = point;
  const x = m[0] * px + m[4] * py + m[8] * pz + m[12];
  const y = m[1] * px + m[5] * py + m[9] * pz + m[13];
  const z = m[2] * px + m[6] * py + m[10] * pz + m[14];
  const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
  return [x, y, z, w];
}

export interface DepthCollisionQuery {
  /** Reconstructed surface point at the particle's texel. */
  surface: DepthVec3;
  /** Surface normal, oriented toward the camera. */
  normal: DepthVec3;
  /** Signed distance of the particle along the normal:
   *  negative = behind the surface. */
  penetration: number;
}

function sub3(a: DepthVec3, b: DepthVec3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot3(a: DepthVec3, b: DepthVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross3(a: DepthVec3, b: DepthVec3): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize3(a: DepthVec3): [number, number, number] {
  const len = Math.hypot(a[0], a[1], a[2]);
  if (!(len > 1e-12)) return [0, 1, 0];
  return [a[0] / len, a[1] / len, a[2] / len];
}

/**
 * The shared query both passes run: returns null when the
 * particle has no depth surface to collide with (behind the
 * camera, outside the frustum, or over a far texel).
 * `sampleDepth(u, v)` reads the depth texture in [0, 1];
 * values >= 1 are the far plane (no geometry).
 */
export function depthCollisionQuery(
  point: DepthVec3,
  sampleDepth: (u: number, v: number) => number,
  texSize: readonly [number, number],
  viewProjection: DepthMat4,
  invViewProjection: DepthMat4,
  cameraPosition: DepthVec3,
): DepthCollisionQuery | null {
  const [nx, ny, nz, w] = depthProjectPoint(point, viewProjection);
  if (!(w > 0)) return null;
  const u = (nx / w) * 0.5 + 0.5;
  const v = (ny / w) * 0.5 + 0.5;
  const ndcZ = nz / w;
  if (u < 0 || u > 1 || v < 0 || v > 1 || ndcZ > 1) return null;
  const center = sampleDepth(u, v);
  if (!(center < 1)) return null;
  const surface = depthSurfacePoint([u, v], center, invViewProjection);
  const texelX = 1 / Math.max(texSize[0], 1);
  const texelY = 1 / Math.max(texSize[1], 1);
  const ux = Math.min(u + texelX, 1);
  const vy = Math.min(v + texelY, 1);
  const depthX = sampleDepth(ux, v);
  const depthY = sampleDepth(u, vy);
  let normal: [number, number, number] | null = null;
  if (depthX < 1 && depthY < 1) {
    const sx = depthSurfacePoint([ux, v], depthX, invViewProjection);
    const sy = depthSurfacePoint([u, vy], depthY, invViewProjection);
    const cross = cross3(sub3(sx, surface), sub3(sy, surface));
    if (Math.hypot(cross[0], cross[1], cross[2]) > 1e-12) {
      normal = normalize3(cross);
    }
  }
  if (!normal) {
    const view = sub3(cameraPosition, surface);
    normal = Math.hypot(view[0], view[1], view[2]) > 1e-12 ? normalize3(view) : [0, 1, 0];
  }
  if (dot3(normal, sub3(cameraPosition, surface)) < 0) {
    normal = [-normal[0], -normal[1], -normal[2]];
  }
  return { surface, normal, penetration: dot3(sub3(point, surface), normal) };
}

/** CPU twin of the position pass's push-out: a particle
 *  behind the surface (penetration < 0) moves to the
 *  surface plus the margin along the normal; any other
 *  particle is returned unchanged. */
export function depthCollisionPushOut(point: DepthVec3, query: DepthCollisionQuery, margin: number): DepthVec3 {
  if (!(query.penetration < 0)) return point;
  const n = query.normal;
  const lift = -query.penetration + margin;
  return [point[0] + n[0] * lift, point[1] + n[1] * lift, point[2] + n[2] * lift];
}

/** CPU twin of the velocity pass's response: inside the
 *  response band and moving into the surface, the
 *  tangential component is damped by friction and the
 *  normal component reflected with bounce (the mesh SDF
 *  response shape). Anything else is returned unchanged. */
export function depthCollisionReflectVelocity(
  velocity: DepthVec3,
  query: DepthCollisionQuery,
  bounce: number,
  friction: number,
): DepthVec3 {
  if (!(query.penetration < DEPTH_COLLISION_RESPONSE_BAND)) return velocity;
  const n = query.normal;
  const vn = dot3(velocity, n);
  if (!(vn < 0)) return velocity;
  const vN: DepthVec3 = [n[0] * vn, n[1] * vn, n[2] * vn];
  const vT = sub3(velocity, vN);
  const keep = 1 - friction;
  return [vT[0] * keep - vN[0] * bounce, vT[1] * keep - vN[1] * bounce, vT[2] * keep - vN[2] * bounce];
}
