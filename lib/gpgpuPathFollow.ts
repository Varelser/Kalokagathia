/**
 * Path follow for the main pool (PATH-FOLLOW): the path
 * asset's follow walk applied as a built-in force of the
 * main simulation — independent of the steering / crowd
 * specification (the sheet's decision: the follow force
 * holds its OWN selection and its OWN per-path speed, it
 * does not share the steering slot).
 *
 * Three parts:
 * - Selection + speed: `gpgpuPathFollowPathIndex` picks one
 *   path of the shared asset (lib/gpgpuPathAssets.ts
 *   resolvePathAsset); `gpgpuPathFollowSpeeds` carries one
 *   speed (velocity units) per path index — a missing or
 *   invalid entry resolves to PATH_FOLLOW_DEFAULT_SPEED.
 *   The look-ahead arc is a law, not a key: speed x
 *   PATH_FOLLOW_LOOKAHEAD_SECONDS.
 * - The force: the seek form without a force clamp —
 *   desired = direction to the follow target x speed, and
 *   vel += (desired - vel) x strength x delta x 60. The
 *   target is pathAssetFollowTarget (the asset walk: open
 *   paths delegate to steering's pathFollowTarget, closed
 *   paths wrap). The GLSL form lives in the velocity
 *   shader's 'path-follow' chunk (kaloPathFollowPoint in
 *   the helpers); the twins below mirror it.
 * - Attachment hold (the sheet's decision: the state lives
 *   in attribute slots): a particle is attached while its
 *   path slot (the attribute named PATH_FOLLOW_ATTACH_PATH_NAME)
 *   carries path index + 1 (0 = unattached); its arc slot
 *   (PATH_FOLLOW_ATTACH_ARC_NAME) carries the arc position
 *   on that path. The hold is a spring toward the point at
 *   that arc. Only slots 0..3 are readable by the velocity
 *   pass (its single attrData fetch), so a reserved name
 *   landing in the second name set leaves the hold inert —
 *   resolved here, never silently half-applied.
 *
 * Everything resolves inert unless the enable keys are on
 * AND a path asset stands, so existing configurations are
 * untouched.
 */
import type { ParticleConfig } from '../types';
import {
  resolvePathAsset,
  pathAssetFollowTarget,
  type PathAssetPath,
} from './gpgpuPathAssets';
import {
  resolveAttrNameSlot,
  ATTR_SLOT_COUNT,
} from './gpgpuAttributes';
import type { Vec3Like } from './steering';

/** The look-ahead law: a quarter second of travel at the
 *  path's resolved speed. */
export const PATH_FOLLOW_LOOKAHEAD_SECONDS = 0.25;

/** Reserved attribute names carrying the attachment state. */
export const PATH_FOLLOW_ATTACH_ARC_NAME = 'pathAttachArc';
export const PATH_FOLLOW_ATTACH_PATH_NAME = 'pathAttachPath';

export type PathFollowConfigSlice = Pick<ParticleConfig,
  | 'gpgpuPathFollowEnabled' | 'gpgpuPathFollowStrength'
  | 'gpgpuPathFollowPathIndex' | 'gpgpuPathFollowSpeeds'
  | 'gpgpuPathFollowAttachEnabled' | 'gpgpuPathFollowAttachStrength'
  | 'gpgpuPathFollowAttachRadius' | 'gpgpuPathFollowAttachRelease'
  | 'gpgpuAttrNames' | 'gpgpuAttrNames2'
  | 'gpgpuSteerSeekPath' | 'gpgpuSteerSeekPaths' | 'gpgpuSteerSeekPathSvg'
  | 'gpgpuSteerSeekPathSvgScale' | 'gpgpuSteerSeekPathSlot' | 'gpgpuCurveAssets'>;

const clampNum = (v: number, lo: number, hi: number, fallback: number): number =>
  (Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback);

/** The speed a path resolves to while its entry in the
 *  per-path list is missing or invalid (velocity units). */
export const PATH_FOLLOW_DEFAULT_SPEED = 2;

/** Normalise the per-path speed list: finite positive
 *  numbers are kept, anything else becomes -1 (the
 *  resolve-to-default marker), capped at the asset's path
 *  ceiling. */
export function parsePathFollowSpeeds(input: unknown): number[] {
  if (!Array.isArray(input)) return [];
  const out: number[] = [];
  for (const raw of input.slice(0, 8)) {
    out.push(typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : -1);
  }
  return out;
}

/** The resolved speed for one path index. */
export function pathFollowSpeedAt(speeds: readonly number[], pathIndex: number): number {
  const v = speeds[pathIndex];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : PATH_FOLLOW_DEFAULT_SPEED;
}

export interface PathFollowAttachResolution {
  /** The hold can act: enabled, both reserved slots resolve
   *  to velocity-readable slots (0..3). The attribute
   *  texture's presence is a runtime condition the passes
   *  AND in on top of this. */
  active: boolean;
  strength: number;
  arcSlot: number;
  pathSlot: number;
  /** Capture distance (unit PATH-STEERING): an unattached
   *  particle within this distance of the selected path is
   *  held toward its closest path point. 0 = no automatic
   *  capture (the legacy behaviour). */
  captureRadius: number;
  /** Release distance (unit PATH-STEERING): an attached
   *  particle farther than this from its attached point is
   *  not held. 0 = no release (the legacy behaviour). */
  releaseDistance: number;
}

export interface PathFollowResolution {
  /** The follow force can act (enabled AND a path asset
   *  stands). */
  active: boolean;
  strength: number;
  /** The selected path, clamped into the asset's range. */
  pathIndex: number;
  /** The selected path (null while no asset stands). */
  path: PathAssetPath | null;
  /** The resolved speed for the selected path (the
   *  steering seek's speed key is NOT shared — this is the
   *  follow force's own per-path speed). */
  speed: number;
  /** speed x PATH_FOLLOW_LOOKAHEAD_SECONDS. */
  lookAhead: number;
  attach: PathFollowAttachResolution;
}

export function resolvePathFollow(config: PathFollowConfigSlice): PathFollowResolution {
  const asset = resolvePathAsset(config);
  const speeds = parsePathFollowSpeeds(config.gpgpuPathFollowSpeeds);
  const pathIndex = asset.paths.length > 0
    ? Math.round(clampNum(config.gpgpuPathFollowPathIndex ?? 0, 0, asset.paths.length - 1, 0))
    : 0;
  const speed = pathFollowSpeedAt(speeds, pathIndex);
  const arcSlot = resolveAttrNameSlot(PATH_FOLLOW_ATTACH_ARC_NAME, config.gpgpuAttrNames ?? [], config.gpgpuAttrNames2 ?? []);
  const pathSlot = resolveAttrNameSlot(PATH_FOLLOW_ATTACH_PATH_NAME, config.gpgpuAttrNames ?? [], config.gpgpuAttrNames2 ?? []);
  const attach: PathFollowAttachResolution = {
    active: !!config.gpgpuPathFollowAttachEnabled
      && asset.active
      && arcSlot >= 0 && arcSlot < ATTR_SLOT_COUNT
      && pathSlot >= 0 && pathSlot < ATTR_SLOT_COUNT,
    strength: clampNum(config.gpgpuPathFollowAttachStrength ?? 1, 0, 1e6, 1),
    arcSlot,
    pathSlot,
    captureRadius: clampNum(config.gpgpuPathFollowAttachRadius ?? 0, 0, 1e6, 0),
    releaseDistance: clampNum(config.gpgpuPathFollowAttachRelease ?? 0, 0, 1e6, 0),
  };
  return {
    active: !!config.gpgpuPathFollowEnabled && asset.active,
    strength: clampNum(config.gpgpuPathFollowStrength ?? 1, 0, 1e6, 1),
    pathIndex,
    path: asset.paths[pathIndex] ?? null,
    speed,
    lookAhead: speed * PATH_FOLLOW_LOOKAHEAD_SECONDS,
    attach,
  };
}

/** The shader variant predicate: the 'path-follow' chunk +
 *  its uniform set exist in the built string only while the
 *  follow force or the attachment hold can act. */
export function pathFollowActive(config: PathFollowConfigSlice): boolean {
  const r = resolvePathFollow(config);
  return r.active || r.attach.active;
}

/**
 * The CPU twin of the 'path-follow' chunk's follow block:
 * one velocity step of the follow force. Mirrors the GLSL
 * law exactly (seek form, no force clamp, x delta x 60).
 */
export function pathFollowForceTwin(
  pos: Vec3Like,
  vel: Vec3Like,
  path: PathAssetPath,
  speed: number,
  lookAhead: number,
  strength: number,
  delta: number,
): Vec3Like {
  const target = pathAssetFollowTarget(path, pos, Math.max(0, lookAhead));
  const tx = target.x - pos.x;
  const ty = target.y - pos.y;
  const tz = target.z - pos.z;
  const dist = Math.hypot(tx, ty, tz);
  const dx = dist > 0 ? (tx / dist) * speed : 0;
  const dy = dist > 0 ? (ty / dist) * speed : 0;
  const dz = dist > 0 ? (tz / dist) * speed : 0;
  const k = strength * delta * 60;
  return {
    x: vel.x + (dx - vel.x) * k,
    y: vel.y + (dy - vel.y) * k,
    z: vel.z + (dz - vel.z) * k,
  };
}

// ── Attachment state ───────────────────────────────────

/** Encode an attachment into the two slot values. */
export function encodePathAttachState(arc: number, pathIndex: number): { arcValue: number; pathValue: number } {
  return {
    arcValue: Number.isFinite(arc) ? arc : 0,
    pathValue: Math.max(0, Math.round(pathIndex)) + 1,
  };
}

/** The unattached encoding (path slot value 0). */
export const PATH_ATTACH_DETACHED = { arcValue: 0, pathValue: 0 };

/** Decode the two slot values; null while unattached.
 *  The index recovery mirrors the GLSL form int(v + 0.5) - 1
 *  (truncation, not rounding — the two differ exactly at
 *  the .5 boundaries the encoded integers sit on). */
export function decodePathAttachState(
  arcValue: number,
  pathValue: number,
): { arc: number; pathIndex: number } | null {
  if (!(pathValue >= 0.5)) return null;
  return {
    arc: Number.isFinite(arcValue) ? arcValue : 0,
    pathIndex: Math.max(0, Math.floor(pathValue + 0.5) - 1),
  };
}

/**
 * The point at an arc position on an asset path — the twin
 * of the GLSL kaloPathPointAtArc: open paths clamp to the
 * ends, closed paths wrap.
 */
export function pathAttachPoint(path: PathAssetPath, arc: number): Vec3Like {
  const points = path.points;
  if (points.length === 0) return { x: 0, y: 0, z: 0 };
  if (points.length === 1) return { ...points[0] };
  const segCount = path.closed ? points.length : points.length - 1;
  let total = 0;
  const segLens: number[] = [];
  for (let i = 0; i < segCount; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    segLens.push(len);
    total += len;
  }
  let target = arc;
  if (path.closed && total > 0) {
    target = ((arc % total) + total) % total;
  } else {
    target = Math.max(0, Math.min(total, arc));
  }
  let walked = 0;
  for (let i = 0; i < segCount; i++) {
    const segLen = segLens[i];
    if (target <= walked + segLen || i === segCount - 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const t = segLen > 0 ? Math.max(0, Math.min(1, (target - walked) / segLen)) : 0;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
    }
    walked += segLen;
  }
  return { ...points[0] };
}

/**
 * The CPU twin of the chunk's attachment block: one
 * velocity step of the spring hold toward the attached
 * point. An unattached state (or an out-of-range path)
 * leaves the velocity untouched.
 */
export function pathAttachForceTwin(
  pos: Vec3Like,
  vel: Vec3Like,
  arcValue: number,
  pathValue: number,
  paths: readonly PathAssetPath[],
  strength: number,
  delta: number,
  releaseDistance = 0,
): Vec3Like {
  const state = decodePathAttachState(arcValue, pathValue);
  if (!state) return { ...vel };
  const path = paths[Math.min(state.pathIndex, paths.length - 1)];
  if (!path) return { ...vel };
  const point = pathAttachPoint(path, state.arc);
  // Release (unit PATH-STEERING): beyond the release
  // distance the hold does not act. 0 keeps the hold
  // unconditional (the legacy law).
  if (releaseDistance > 0) {
    const dist = Math.hypot(point.x - pos.x, point.y - pos.y, point.z - pos.z);
    if (dist > releaseDistance) return { ...vel };
  }
  const k = strength * delta * 60;
  return {
    x: vel.x + (point.x - pos.x) * k,
    y: vel.y + (point.y - pos.y) * k,
    z: vel.z + (point.z - pos.z) * k,
  };
}

/**
 * The capture twin (unit PATH-STEERING): one velocity
 * step for an UNATTACHED particle near the selected path.
 * Inside the capture radius the same spring holds it
 * toward its closest path point (the follow walk at
 * look-ahead 0); outside, or with radius 0, the velocity
 * is untouched. The GLSL form lives in the chunk's
 * attachment block (the else-branch over the same
 * uniforms).
 */
export function pathAttachCaptureTwin(
  pos: Vec3Like,
  vel: Vec3Like,
  path: PathAssetPath,
  captureRadius: number,
  strength: number,
  delta: number,
): Vec3Like {
  if (!(captureRadius > 0)) return { ...vel };
  const point = pathAssetFollowTarget(path, pos, 0);
  const dx = point.x - pos.x;
  const dy = point.y - pos.y;
  const dz = point.z - pos.z;
  if (Math.hypot(dx, dy, dz) > captureRadius) return { ...vel };
  const k = strength * delta * 60;
  return {
    x: vel.x + dx * k,
    y: vel.y + dy * k,
    z: vel.z + dz * k,
  };
}
