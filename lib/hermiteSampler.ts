/**
 * hermiteSampler.ts — Ki-4 M-2 isolated implementation.
 *
 * Cubic Hermite sub-frame sampler for the Monosphere /
 * Kalokagathia bake state cache, built WITHOUT touching the
 * product tree. It mirrors the shape of the product sampler
 * (`lib/gpgpuStateCacheV2.ts`: `sampleLinear` + `quatSlerp` +
 * `sampleStateCacheV2AtFrame`) and of the isolated bake-v2.1
 * player (`project-bake-v21/lib/gpgpuStateCacheV21Playback.ts`:
 * `sampleAt`), so the product integration is a drop-in swap of
 * the per-channel sampling step (see README.md).
 *
 * Design (foundation-closing/lane4-cache.md, Ki-4 M-2):
 *   - Positions: cubic Hermite interpolation. The tangents are
 *     the velocities ALREADY STORED in the cache (v2 and v2.1
 *     both carry a velocity channel; v2.1 stores it as f16x3).
 *     No format change is needed — the current linear sampler
 *     simply never uses velocity when sampling positions.
 *   - Orientations: the existing slerp is kept unchanged
 *     (squad is explicitly out of the M-2 minimal scope).
 *   - Velocities (output channel): the analytic time-derivative
 *     of the same Hermite curve, so position and velocity stay
 *     consistent. When Hermite is not in effect, velocities are
 *     sampled exactly as the product does today (linear).
 *   - Scalar attributes: linear, as today (no derivative
 *     channel exists for them).
 *
 * The ordering asymmetry (specification, not an accident):
 *   - ordering 'id_preserved': stored index i is particle id i
 *     in every frame, so frame-to-frame correspondence exists
 *     and Hermite (like linear) is meaningful.
 *   - ordering 'morton_sorted': every frame is independently
 *     reordered by Morton code, so index i in frame k is NOT
 *     the same particle as index i in frame k+1. Interpolation
 *     across frames is invalid; the product codec already
 *     REJECTS morton_sorted + linear at assemble time and at
 *     manifest parse time (gpgpuStateCacheV21.ts). This sampler
 *     therefore FORCES 'nearest' for morton_sorted, whatever
 *     mode was requested — a defensive sampler-side mirror of
 *     the codec-side rejection.
 *   - Hermite additionally requires the velocity channel. An
 *     id_preserved cache without velocities cannot fabricate
 *     tangents, so it falls back to 'linear' (reported in the
 *     result, never silent).
 */

export type BakeOrdering = 'id_preserved' | 'morton_sorted';
export type RequestedInterpolation = 'hermite' | 'linear' | 'nearest';
export type EffectiveInterpolation = 'hermite' | 'linear' | 'nearest';

/** Frame-array cache shape, structurally identical to the
 *  product's StateCacheDataV2 (positions / velocities are one
 *  Float32Array per frame, count x 3; orientations count x 4;
 *  attrFrames[channel][frame] is count x 1). Declared locally
 *  so this module has zero imports from the product tree. */
export interface HermiteCacheLike {
  fps: number;
  count: number;
  ordering: BakeOrdering;
  /** The interpolation the caller / manifest asks for. */
  interpolation: RequestedInterpolation;
  positions: Float32Array[];
  /** null = the cache declares no velocity channel. */
  velocities: Float32Array[] | null;
  orientations: Float32Array[] | null;
  attrFrames?: Float32Array[][];
}

export interface HermiteSample {
  positions: Float32Array;
  velocities: Float32Array;
  orientations: Float32Array;
  hasOrientation: boolean;
  attrFrames: Float32Array[];
  /** The mode actually used after the ordering / velocity
   *  rules above. Compare with the request to detect fallback. */
  effectiveInterpolation: EffectiveInterpolation;
  /** Why the effective mode differs from the request, when it
   *  does. null when the request was honoured. */
  fallbackReason: string | null;
}

/**
 * Resolve the effective interpolation mode.
 * Rules, in order:
 *   1. morton_sorted  -> 'nearest' (always; see header).
 *   2. requested 'nearest' -> 'nearest'.
 *   3. requested 'hermite' without a velocity channel -> 'linear'.
 *   4. otherwise the request is honoured.
 */
export function resolveSamplerMode(
  ordering: BakeOrdering,
  requested: RequestedInterpolation,
  hasVelocityChannel: boolean,
): { mode: EffectiveInterpolation; fallbackReason: string | null } {
  if (ordering === 'morton_sorted') {
    return {
      mode: 'nearest',
      fallbackReason: requested === 'nearest'
        ? null
        : 'ordering "morton_sorted" has no frame-to-frame particle correspondence; interpolation is invalid, nearest is mandatory (mirrors the codec-side rejection in gpgpuStateCacheV21.ts).',
    };
  }
  if (requested === 'hermite' && !hasVelocityChannel) {
    return {
      mode: 'linear',
      fallbackReason: 'interpolation "hermite" needs the stored velocity channel as tangents; this cache declares none, so positions fall back to linear.',
    };
  }
  return { mode: requested, fallbackReason: null };
}

/** Cubic Hermite basis functions at t in [0, 1]. */
export function hermiteBasis(t: number): { h00: number; h10: number; h01: number; h11: number } {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    h00: 2 * t3 - 3 * t2 + 1,
    h10: t3 - 2 * t2 + t,
    h01: -2 * t3 + 3 * t2,
    h11: t3 - t2,
  };
}

/** Derivatives of the Hermite basis with respect to t. */
export function hermiteBasisDeriv(t: number): { d00: number; d10: number; d01: number; d11: number } {
  const t2 = t * t;
  return {
    d00: 6 * t2 - 6 * t,
    d10: 3 * t2 - 4 * t + 1,
    d01: -6 * t2 + 6 * t,
    d11: 3 * t2 - 2 * t,
  };
}

/**
 * Spherical linear interpolation between unit quaternions
 * (x, y, z, w). Same algorithm as the product's quatSlerp in
 * gpgpuStateCacheV2.ts (short arc; near-parallel falls back to
 * normalized lerp) — copied so this module stays import-free.
 */
export function quatSlerp(
  a: readonly number[], b: readonly number[], t: number,
): [number, number, number, number] {
  let bx = b[0]; let by = b[1]; let bz = b[2]; let bw = b[3];
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) { dot = -dot; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (dot > 0.9995) {
    const x = a[0] + (bx - a[0]) * t; const y = a[1] + (by - a[1]) * t;
    const z = a[2] + (bz - a[2]) * t; const w = a[3] + (bw - a[3]) * t;
    const n = Math.hypot(x, y, z, w) || 1;
    return [x / n, y / n, z / n, w / n];
  }
  const theta = Math.acos(Math.min(1, dot));
  const sinTheta = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinTheta;
  const wb = Math.sin(t * theta) / sinTheta;
  return [
    a[0] * wa + bx * wb, a[1] * wa + by * wb,
    a[2] * wa + bz * wb, a[3] * wa + bw * wb,
  ];
}

function sampleLinearFrames(
  frames: Float32Array[], frameFloat: number, interpolation: 'linear' | 'nearest',
  out: Float32Array,
): void {
  // Identical semantics to the product's sampleLinear.
  const last = frames.length - 1;
  if (interpolation === 'nearest' || last === 0) {
    out.set(frames[Math.min(last, Math.max(0, Math.round(frameFloat)))]);
    return;
  }
  const lo = Math.min(last, Math.floor(frameFloat));
  const hi = Math.min(last, lo + 1);
  const t = Math.min(1, Math.max(0, frameFloat - lo));
  const a = frames[lo]; const b = frames[hi];
  for (let i = 0; i < out.length; i++) out[i] = a[i] + (b[i] - a[i]) * t;
}

/**
 * Sample the cache at a fractional frame position.
 *
 * Hermite position for one component:
 *   p(t) = h00*p0 + h10*(v0*h) + h01*p1 + h11*(v1*h)
 * where h = 1/fps is the frame interval in seconds (stored
 * velocities are per-second, tangents must be scaled by h),
 * and the output velocity is dp/dt_seconds = (dp/dt_param)/h.
 *
 * frameFloat handling matches the product sampler (clamp to
 * [0, last]); loop wrapping of time belongs to the caller's
 * time -> frameFloat mapping, exactly as in the product
 * (stateCacheFrameFloatV2).
 */
export function sampleHermiteAtFrame(cache: HermiteCacheLike, frameFloat: number): HermiteSample {
  const { count, fps } = cache;
  const frameCount = cache.positions.length;
  const last = frameCount - 1;
  const hasVelocity = !!cache.velocities && cache.velocities.length === frameCount;
  const { mode, fallbackReason } = resolveSamplerMode(cache.ordering, cache.interpolation, hasVelocity);

  const positions = new Float32Array(count * 3);
  const velocities = new Float32Array(count * 3);
  const attrFrames: Float32Array[] = (cache.attrFrames ?? []).map(
    (channel) => new Float32Array(channel[0]?.length ?? count),
  );

  if (mode !== 'hermite' || last === 0) {
    const linMode = mode === 'nearest' ? 'nearest' : 'linear';
    sampleLinearFrames(cache.positions, frameFloat, linMode, positions);
    if (hasVelocity) sampleLinearFrames(cache.velocities!, frameFloat, linMode, velocities);
    (cache.attrFrames ?? []).forEach((channel, c) => {
      sampleLinearFrames(channel, frameFloat, linMode, attrFrames[c]);
    });
  } else {
    const lo = Math.min(last, Math.max(0, Math.floor(frameFloat)));
    const hi = Math.min(last, lo + 1);
    const t = Math.min(1, Math.max(0, frameFloat - lo));
    const h = 1 / fps;
    const { h00, h10, h01, h11 } = hermiteBasis(t);
    const { d00, d10, d01, d11 } = hermiteBasisDeriv(t);
    const p0 = cache.positions[lo]; const p1 = cache.positions[hi];
    const v0 = cache.velocities![lo]; const v1 = cache.velocities![hi];
    for (let i = 0; i < positions.length; i++) {
      positions[i] = h00 * p0[i] + h10 * (v0[i] * h) + h01 * p1[i] + h11 * (v1[i] * h);
      velocities[i] = (d00 * p0[i] + d10 * (v0[i] * h) + d01 * p1[i] + d11 * (v1[i] * h)) / h;
    }
    // Scalar attributes have no derivative channel: linear, as today.
    (cache.attrFrames ?? []).forEach((channel, c) => {
      sampleLinearFrames(channel, frameFloat, 'linear', attrFrames[c]);
    });
  }

  // Orientation: slerp, unchanged from the product sampler.
  const orientations = new Float32Array(count * 4);
  if (!cache.orientations) {
    for (let i = 0; i < count; i++) orientations[i * 4 + 3] = 1;
    return {
      positions, velocities, orientations, hasOrientation: false,
      attrFrames, effectiveInterpolation: mode, fallbackReason,
    };
  }
  const oLast = cache.orientations.length - 1;
  if (mode === 'nearest' || oLast === 0) {
    orientations.set(cache.orientations[Math.min(oLast, Math.max(0, Math.round(frameFloat)))]);
    return {
      positions, velocities, orientations, hasOrientation: true,
      attrFrames, effectiveInterpolation: mode, fallbackReason,
    };
  }
  const lo = Math.min(oLast, Math.floor(frameFloat));
  const hi = Math.min(oLast, lo + 1);
  const t = Math.min(1, Math.max(0, frameFloat - lo));
  const qa = cache.orientations[lo]; const qb = cache.orientations[hi];
  for (let i = 0; i < count; i++) {
    const q = quatSlerp(
      [qa[i * 4], qa[i * 4 + 1], qa[i * 4 + 2], qa[i * 4 + 3]],
      [qb[i * 4], qb[i * 4 + 1], qb[i * 4 + 2], qb[i * 4 + 3]],
      t,
    );
    orientations.set(q, i * 4);
  }
  return {
    positions, velocities, orientations, hasOrientation: true,
    attrFrames, effectiveInterpolation: mode, fallbackReason,
  };
}

/** Seconds -> fractional frame, same mapping as the product's
 *  stateCacheFrameFloatV2 (clamp, or wrap when loop). */
export function frameFloatAt(cache: HermiteCacheLike, timeSeconds: number, loop: boolean): number {
  const frameCount = cache.positions.length;
  if (frameCount <= 1) return 0;
  const raw = Math.max(0, timeSeconds) * cache.fps;
  if (loop) {
    const wrapped = raw % frameCount;
    return wrapped < 0 ? wrapped + frameCount : wrapped;
  }
  return Math.min(raw, frameCount - 1);
}

/** Sample at a clock time (drop-in counterpart of the
 *  product's sampleStateCacheV2). */
export function sampleHermite(cache: HermiteCacheLike, timeSeconds: number, loop: boolean): HermiteSample {
  return sampleHermiteAtFrame(cache, frameFloatAt(cache, timeSeconds, loop));
}
