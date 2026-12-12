/**
 * gpgpuStateCacheV21Playback.ts — Phase 2C streaming playback
 * for bake v2.1, wired into the product through the
 * dedicated playback path: the store at the bottom of this
 * file holds the bake for the panel, and
 * lib/gpgpuStateCachePlayback.ts delegates its frame
 * resolution here while a v2.1 bake is held.
 *
 * The player reads a bake through the chunk container
 * (bakeV21Chunks.ts) behind the BakeV21ChunkSource boundary,
 * decodes frames on demand, and keeps a small LRU of decoded
 * frames with one-frame prefetch. Sampling follows the
 * manifest's own declarations, exactly as decided in Phase
 * 2A:
 *
 *   - interpolation "linear" (id_preserved only): positions,
 *     velocities and scalars are lerped, orientations are
 *     slerped per particle index;
 *   - interpolation "nearest" (mandatory for morton_sorted):
 *     the nearest frame is returned as-is, because frame-to-
 *     frame index correspondence does not exist.
 *
 * Decoded frames are count-wide with the v2 parked-tail
 * convention, so a thinned (validCount) bake streams with
 * its tail parked at every sampled time.
 *
 * codecVersion 2 (delta segments): a frame decodes against
 * the integer chain of its predecessors, so the player
 * keeps one chain state. A cold request walks the chain
 * forward from the nearest KEY frame at or before it (or
 * from the live chain when that is closer), advancing
 * intermediate frames through the integer step only; the
 * requested frame itself gets the full float decode. The
 * walk is bounded by the KEY interval (60 frames).
 *
 * Time handling: sampleAt(t) maps t (seconds) to a
 * fractional frame position t * fps. wrap "clamp" (default)
 * pins to the first/last frame; wrap "loop" wraps around
 * the frame range (and interpolates across the seam).
 *
 * Activity (4D unit 2): when the manifest declares activity
 * (the bake v2.1 activity chunk, unit 1) and the caller
 * supplies the parsed spec, frame resolution applies the
 * time activity mask INSIDE the validCount prefix: an
 * element outside its intervals at the resolved position is
 * presented with the v2 parked representation — the exact
 * shape decodeBakeV21Frame restores the parked tail with
 * (position sentinel, zero velocity / scalars, identity
 * orientation) — so index correspondence never moves and
 * nothing is deleted or reordered. The mask is a pure
 * function of (spec, raw frame, position): interpolation
 * runs on the RAW endpoint frames first and the set is
 * evaluated once, at the sample position p = t * fps
 * (half-open [t0, t1) membership, transition width 0), so a
 * boundary never drags an interpolated position toward the
 * sentinel. A bake with no declaration resolves exactly as
 * before, object for object.
 *
 * Activity opt-out (4D unit 3): the placement sheet puts
 * the apply choice with the caller. The stream options
 * carry applyActivity (default true — the unit 2 form
 * above); a caller that explicitly passes false still
 * supplies the spec and still gets every declaration /
 * spec validation above, but frame resolution skips the
 * mask, so the bake presents its raw decoded frames. The
 * opt-out is a caller decision passed in the open, never
 * an omission of the data.
 */

import type { BakeV21Manifest, BakeV21DecodedFrame, BakeV21DeltaChain, BakeV21ActivitySpec } from './gpgpuStateCacheV21';
import {
  BAKE_V21_CODEC_VERSION_DELTA,
  createBakeV21DeltaChain,
  decodeBakeV21Frame,
  decodeBakeV21FrameDelta,
  decodeBakeV21FrameDeltaIntegers,
  isBakeV21DeltaKeyFrame,
} from './gpgpuStateCacheV21';
import type { BakeV21Chunk, BakeV21ChunkSource } from './bakeV21Chunks';
import { readBakeV21Chunk, bakeV21ActivityIsActive } from './bakeV21Chunks';
import { hermiteBasis, hermiteBasisDeriv } from './hermiteSampler';
import type { StateCachePlaybackFrameData } from './gpgpuStateCachePlayback';
import { buildGpgpuInitialDataFromStateFrame } from './gpgpuInitialData';

export interface BakeV21StreamPlayerOptions {
  /** Decoded-frame LRU capacity. Default 8. */
  cacheSize?: number;
  /** Prefetch the frame after the furthest sampled one. Default true. */
  prefetch?: boolean;
  /**
   * Parsed activity spec for a bake whose manifest declares
   * activity (4D units 1-2). Required when the manifest
   * declares it — the player refuses a declared bake it
   * cannot mask rather than silently playing it unmasked —
   * and refused when the manifest does not declare it (the
   * declaration is the authority). The spec's counts must
   * match the declaration.
   */
  activity?: BakeV21ActivitySpec;
  /**
   * Apply the activity mask at frame resolution (4D
   * unit 3). Default true. Passing false is the caller's
   * explicit decision to present the bake's raw frames:
   * the activity spec is still required, still validated
   * against the declaration, and still refused when
   * missing or mismatched — only the masking step is
   * skipped.
   */
  applyActivity?: boolean;
}

export interface BakeV21StreamStats {
  chunkReads: number;
  framesDecoded: number;
  cacheHits: number;
}

export interface BakeV21StreamPlayer {
  readonly stats: BakeV21StreamStats;
  getFrame(frameIndex: number): Promise<BakeV21DecodedFrame>;
  sampleAt(timeSec: number, wrap?: 'clamp' | 'loop'): Promise<BakeV21DecodedFrame>;
  /** Drop all cached chunks and frames (e.g. bake swapped). */
  clearCache(): void;
}

/* Quaternion slerp for one particle (xyzw), shortest path. */
function slerpQuat(
  a: Float32Array, ai: number, b: Float32Array, bi: number, t: number,
  out: Float32Array, oi: number,
): void {
  let bx = b[bi]; let by = b[bi + 1]; let bz = b[bi + 2]; let bw = b[bi + 3];
  let dot = a[ai] * bx + a[ai + 1] * by + a[ai + 2] * bz + a[ai + 3] * bw;
  if (dot < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; dot = -dot; }
  if (dot > 0.9995) {
    // Near-parallel: lerp + normalize is numerically fine.
    let x = a[ai] + (bx - a[ai]) * t;
    let y = a[ai + 1] + (by - a[ai + 1]) * t;
    let z = a[ai + 2] + (bz - a[ai + 2]) * t;
    let w = a[ai + 3] + (bw - a[ai + 3]) * t;
    const inv = 1 / Math.max(1e-12, Math.hypot(x, y, z, w));
    out[oi] = x * inv; out[oi + 1] = y * inv; out[oi + 2] = z * inv; out[oi + 3] = w * inv;
    return;
  }
  const theta = Math.acos(Math.min(1, dot));
  const sinTheta = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinTheta;
  const wb = Math.sin(t * theta) / sinTheta;
  out[oi] = a[ai] * wa + bx * wb;
  out[oi + 1] = a[ai + 1] * wa + by * wb;
  out[oi + 2] = a[ai + 2] * wa + bz * wb;
  out[oi + 3] = a[ai + 3] * wa + bw * wb;
}

function lerpArray(a: Float32Array, b: Float32Array, t: number): Float32Array {
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * t;
  return out;
}

export function createBakeV21StreamPlayer(
  manifest: BakeV21Manifest,
  source: BakeV21ChunkSource,
  options: BakeV21StreamPlayerOptions = {},
): BakeV21StreamPlayer {
  const cacheSize = Math.max(2, options.cacheSize ?? 8);
  const prefetchEnabled = options.prefetch ?? true;
  const stats: BakeV21StreamStats = { chunkReads: 0, framesDecoded: 0, cacheHits: 0 };

  // Activity (4D unit 2): the manifest declaration is the
  // authority. A declared bake REQUIRES the parsed spec
  // (supplied by whoever read the activity chunk); a spec
  // without a declaration, or counts that disagree with the
  // declaration, are caller errors and throw here, before
  // any frame is resolved — the same discipline the chunk
  // writer applies to a declaration/spec mismatch.
  const activityDecl = manifest.activity ?? null;
  const activity = options.activity ?? null;
  // Activity opt-out (4D unit 3): the caller's explicit
  // choice, defaulting to the unit 2 form (mask applied).
  // The validations below run regardless of this choice —
  // opting out never relaxes the declaration discipline.
  const applyActivity = options.applyActivity ?? true;
  if (activityDecl && !activity) {
    throw new Error('マニフェストが activity を宣言していますが、区間データが渡されていません。宣言された活性を落として再生することはしません。');
  }
  if (!activityDecl && activity) {
    throw new Error('activity の区間データが渡されましたが、マニフェストに activity 宣言がありません。');
  }
  if (activityDecl && activity) {
    let counted = 0;
    for (const list of activity.intervals) counted += list.length;
    if (activity.intervals.length !== activityDecl.elementCount
      || activity.intervalCount !== activityDecl.intervalCount
      || counted !== activity.intervalCount) {
      throw new Error('activity 宣言と区間データの件数が一致しません。');
    }
  }
  /** Elements the mask may touch: the stored (validCount) prefix. */
  const storedCount = manifest.validCount ?? manifest.count;

  const chunkCache = new Map<number, BakeV21Chunk>();
  const chunkInflight = new Map<number, Promise<BakeV21Chunk>>();
  const frameCache = new Map<number, BakeV21DecodedFrame>();
  const frameInflight = new Map<number, Promise<BakeV21DecodedFrame>>();
  let framesPerChunk: number | null = null;
  const isDelta = manifest.encoding.codecVersion === BAKE_V21_CODEC_VERSION_DELTA;
  // codecVersion 2 chain state: the integer words of frame
  // `deltaChainFrame`, i.e. the state the NEXT frame's
  // delta segments decode against. -1 = no live chain.
  let deltaChain: BakeV21DeltaChain = createBakeV21DeltaChain();
  let deltaChainFrame = -1;

  async function loadChunk(chunkIndex: number): Promise<BakeV21Chunk> {
    const cached = chunkCache.get(chunkIndex);
    if (cached) return cached;
    const inflight = chunkInflight.get(chunkIndex);
    if (inflight) return inflight;
    const promise = (async (): Promise<BakeV21Chunk> => {
      stats.chunkReads++;
      const bytes = await source.readChunk(chunkIndex);
      const read = readBakeV21Chunk(bytes);
      if (!read.ok) throw new Error(read.error);
      if (read.chunk.chunkIndex !== chunkIndex) {
        throw new Error(`チャンク ${chunkIndex} を要求しましたが、返ってきたのは ${read.chunk.chunkIndex} でした。`);
      }
      chunkCache.set(chunkIndex, read.chunk);
      if (framesPerChunk === null) framesPerChunk = read.chunk.frameCount;
      return read.chunk;
    })();
    chunkInflight.set(chunkIndex, promise);
    try { return await promise; } finally { chunkInflight.delete(chunkIndex); }
  }

  function chunkIndexFor(frameIndex: number): number {
    if (framesPerChunk !== null) return Math.floor(frameIndex / framesPerChunk);
    // Not learned yet: only chunk 0 can be located (it starts
    // at frame 0 by construction); loading it teaches the
    // chunk size. Callers always go through getFrame, which
    // loads chunk 0 first in that case.
    return 0;
  }

  async function storedBytesOf(frameIndex: number): Promise<Uint8Array> {
    if (framesPerChunk === null && frameIndex !== 0) await loadChunk(0);
    const chunk = await loadChunk(chunkIndexFor(frameIndex));
    const local = frameIndex - chunk.startFrame;
    if (local < 0 || local >= chunk.frameCount) {
      throw new Error(`フレーム ${frameIndex} がチャンク ${chunk.chunkIndex} の範囲外です。`);
    }
    return chunk.frameLogicalBytes(local, manifest);
  }

  async function decodeDeltaFrame(idx: number): Promise<BakeV21DecodedFrame> {
    const stored = await storedBytesOf(idx);
    if (isBakeV21DeltaKeyFrame(stored)) {
      const chain = createBakeV21DeltaChain();
      const decoded = decodeBakeV21FrameDelta(manifest, idx, stored, chain);
      if (!decoded.ok) throw new Error(decoded.error);
      deltaChain = chain;
      deltaChainFrame = idx;
      return decoded.frame;
    }
    let chain: BakeV21DeltaChain;
    let startFrame: number;
    if (deltaChainFrame >= 0 && deltaChainFrame < idx) {
      chain = deltaChain;
      startFrame = deltaChainFrame;
    } else {
      // Cold jump: find the nearest KEY frame before idx
      // and seed the chain with its integer step.
      let seeded = false;
      chain = createBakeV21DeltaChain();
      startFrame = -1;
      for (let f = idx - 1; f >= 0; f--) {
        const s = await storedBytesOf(f);
        if (!isBakeV21DeltaKeyFrame(s)) continue;
        const adv = decodeBakeV21FrameDeltaIntegers(manifest, f, s, chain);
        if (!adv.ok) throw new Error(adv.error);
        startFrame = f;
        seeded = true;
        break;
      }
      if (!seeded) {
        throw new Error(`フレーム ${idx} までのデルタ連鎖の起点（KEY フレーム）が見つかりません。`);
      }
    }
    for (let f = startFrame + 1; f < idx; f++) {
      const s = await storedBytesOf(f);
      const adv = decodeBakeV21FrameDeltaIntegers(manifest, f, s, chain);
      if (!adv.ok) throw new Error(adv.error);
    }
    const decoded = decodeBakeV21FrameDelta(manifest, idx, stored, chain);
    if (!decoded.ok) throw new Error(decoded.error);
    deltaChain = chain;
    deltaChainFrame = idx;
    return decoded.frame;
  }

  async function decodeFrame(frameIndex: number): Promise<BakeV21DecodedFrame> {
    const idx = Math.min(manifest.frameCount - 1, Math.max(0, Math.floor(frameIndex)));
    const hit = frameCache.get(idx);
    if (hit) {
      stats.cacheHits++;
      // Refresh LRU position.
      frameCache.delete(idx);
      frameCache.set(idx, hit);
      return hit;
    }
    const inflight = frameInflight.get(idx);
    if (inflight) return inflight;
    const promise = (async (): Promise<BakeV21DecodedFrame> => {
      if (isDelta) {
        const frame = await decodeDeltaFrame(idx);
        stats.framesDecoded++;
        frameCache.set(idx, frame);
        while (frameCache.size > cacheSize) {
          const oldest = frameCache.keys().next().value as number;
          frameCache.delete(oldest);
        }
        return frame;
      }
      if (framesPerChunk === null && idx !== 0) await loadChunk(0);
      const chunk = await loadChunk(chunkIndexFor(idx));
      const local = idx - chunk.startFrame;
      if (local < 0 || local >= chunk.frameCount) {
        throw new Error(`フレーム ${idx} がチャンク ${chunk.chunkIndex} の範囲外です。`);
      }
      const logical = chunk.frameLogicalBytes(local, manifest);
      const decoded = decodeBakeV21Frame(manifest, idx, logical);
      if (!decoded.ok) throw new Error(decoded.error);
      stats.framesDecoded++;
      frameCache.set(idx, decoded.frame);
      while (frameCache.size > cacheSize) {
        const oldest = frameCache.keys().next().value as number;
        frameCache.delete(oldest);
      }
      return decoded.frame;
    })();
    frameInflight.set(idx, promise);
    try { return await promise; } finally { frameInflight.delete(idx); }
  }

  function maybePrefetch(nextFrame: number): void {
    if (!prefetchEnabled) return;
    if (nextFrame < 0 || nextFrame >= manifest.frameCount) return;
    if (frameCache.has(nextFrame) || frameInflight.has(nextFrame)) return;
    // Fire-and-forget; a prefetch failure must never surface
    // as an unhandled rejection or fail a sample. Prefetch
    // warms the RAW decode cache; the mask is applied per
    // resolution, never to the cached frame.
    void decodeFrame(nextFrame).catch(() => undefined);
  }

  /**
   * Apply the activity mask to a decoded frame at frame
   * position `pos` (4D unit 2). Without activity this is the
   * identity — the raw frame object itself, so an undeclared
   * bake streams exactly as before. It is likewise the
   * identity when the caller explicitly opted out of the
   * mask (applyActivity false, 4D unit 3): the spec was
   * validated at construction, only the masking is skipped.
   * With activity, the
   * result is a copy in which every element of the stored
   * (validCount) prefix outside its intervals at `pos`
   * carries the v2 parked representation — the exact shape
   * decodeBakeV21Frame restores the parked tail with:
   * position (0, -99999, 0), zero velocity and scalars,
   * identity orientation (0, 0, 0, 1). The parked tail is
   * never touched and the cached raw frame is never mutated,
   * so the same raw frame can be re-masked at any position.
   */
  function applyActivityMask(frame: BakeV21DecodedFrame, pos: number): BakeV21DecodedFrame {
    if (!activity || !applyActivity) return frame;
    const positions = new Float32Array(frame.positions);
    const velocities = new Float32Array(frame.velocities);
    const attrFrames = frame.attrFrames.map((col) => new Float32Array(col));
    const orientations = frame.orientations ? new Float32Array(frame.orientations) : null;
    for (let e = 0; e < storedCount; e++) {
      if (bakeV21ActivityIsActive(activity, e, pos)) continue;
      positions[e * 3] = 0; positions[e * 3 + 1] = -99999; positions[e * 3 + 2] = 0;
      velocities[e * 3] = 0; velocities[e * 3 + 1] = 0; velocities[e * 3 + 2] = 0;
      for (const col of attrFrames) col[e] = 0;
      if (orientations) {
        orientations[e * 4] = 0; orientations[e * 4 + 1] = 0;
        orientations[e * 4 + 2] = 0; orientations[e * 4 + 3] = 1;
      }
    }
    return { positions, velocities, attrFrames, orientations };
  }

  async function getFrame(frameIndex: number): Promise<BakeV21DecodedFrame> {
    const idx = Math.min(manifest.frameCount - 1, Math.max(0, Math.floor(frameIndex)));
    return applyActivityMask(await decodeFrame(idx), idx);
  }

  async function sampleAt(timeSec: number, wrap: 'clamp' | 'loop' = 'clamp'): Promise<BakeV21DecodedFrame> {
    const frameCount = manifest.frameCount;
    let pos = timeSec * manifest.fps;
    if (wrap === 'loop') {
      pos = ((pos % frameCount) + frameCount) % frameCount;
    } else {
      pos = Math.min(frameCount - 1, Math.max(0, pos));
    }
    if (manifest.interpolation === 'nearest' || frameCount === 1) {
      const nearest = wrap === 'loop'
        ? Math.round(pos) % frameCount
        : Math.min(frameCount - 1, Math.round(pos));
      const raw = await decodeFrame(nearest);
      maybePrefetch(nearest + 1);
      // The mask is a function of the sample position, not
      // of the frame the data came from (4D unit 2): even on
      // the nearest path the set is evaluated at pos itself.
      return applyActivityMask(raw, pos);
    }
    const f0 = Math.floor(pos);
    const frac = pos - f0;
    if (frac === 0) {
      const raw = await decodeFrame(f0);
      maybePrefetch(f0 + 1);
      return applyActivityMask(raw, pos);
    }
    const f1 = wrap === 'loop' ? (f0 + 1) % frameCount : Math.min(frameCount - 1, f0 + 1);
    const [a, b] = await Promise.all([decodeFrame(f0), decodeFrame(f1)]);
    maybePrefetch(f1 + 1);
    if (f1 === f0) return applyActivityMask(a, pos);
    const count = manifest.count;
    const orientations = a.orientations && b.orientations
      ? (() => {
          const out = new Float32Array(count * 4);
          for (let i = 0; i < count; i++) slerpQuat(a.orientations!, i * 4, b.orientations!, i * 4, frac, out, i * 4);
          return out;
        })()
      : null;
    if (manifest.interpolation === 'hermite') {
      // Hermite segment (foundation Ki-4 M-2 wiring): the two
      // endpoint frames' velocities are the tangents, scaled
      // by the frame interval h = 1/fps; the velocity output
      // is the segment derivative. Scalar attributes have no
      // derivative channel and stay linear; orientation stays
      // slerp — the same split as lib/hermiteSampler.ts.
      const h = 1 / manifest.fps;
      const { h00, h10, h01, h11 } = hermiteBasis(frac);
      const { d00, d10, d01, d11 } = hermiteBasisDeriv(frac);
      const positions = new Float32Array(a.positions.length);
      const velocities = new Float32Array(a.velocities.length);
      for (let i = 0; i < positions.length; i++) {
        positions[i] = h00 * a.positions[i] + h10 * (a.velocities[i] * h)
          + h01 * b.positions[i] + h11 * (b.velocities[i] * h);
        velocities[i] = (d00 * a.positions[i] + d10 * (a.velocities[i] * h)
          + d01 * b.positions[i] + d11 * (b.velocities[i] * h)) / h;
      }
      return applyActivityMask({
        positions,
        velocities,
        attrFrames: a.attrFrames.map((col, c) => lerpArray(col, b.attrFrames[c], frac)),
        orientations,
      }, pos);
    }
    return applyActivityMask({
      positions: lerpArray(a.positions, b.positions, frac),
      velocities: lerpArray(a.velocities, b.velocities, frac),
      attrFrames: a.attrFrames.map((col, c) => lerpArray(col, b.attrFrames[c], frac)),
      orientations,
    }, pos);
  }

  return {
    stats,
    getFrame,
    sampleAt,
    clearCache(): void {
      chunkCache.clear();
      frameCache.clear();
      framesPerChunk = null;
      deltaChain = createBakeV21DeltaChain();
      deltaChainFrame = -1;
    },
  };
}

/* ---------------- product playback store (bake wiring) ---------------- */

/**
 * The v2.1 side of the dedicated playback path (the posture
 * display path in lib/gpgpuStateCachePlayback.ts). The v2
 * store holds a fully decoded cache in memory; a v2.1 bake
 * is streamed, so this store holds the manifest + stream
 * player and a PREPARED frame: preparing a frame is async
 * (chunk read + decode), resolving the frame to present is
 * sync and returns the prepared object (identity-stable,
 * the same contract the scene side keys texture uploads
 * on). The refusal discipline mirrors the v2 frame builder
 * exactly: no age column, no orientation channel, or a
 * length mismatch refuses with the reason — nothing is
 * fabricated to make a frame presentable.
 */
export interface BakeV21PlaybackStore {
  manifest: BakeV21Manifest;
  player: BakeV21StreamPlayer;
  /** The chunk source the player reads through, kept so
   *  the store can rebuild the player when a caller-side
   *  choice changes (4D unit 3). */
  source: BakeV21ChunkSource;
  /** Display name of where the bake came from. */
  sourceName: string;
  /** The activity spec the player masks with (4D unit 2),
   *  or null for a bake that declares none. */
  activity: BakeV21ActivitySpec | null;
  /** Whether the player applies the activity mask (4D
   *  unit 3). True unless the caller explicitly opted
   *  out at hold time or through the flip below. */
  applyActivity: boolean;
  frameIndex: number;
  active: boolean;
  prepared: StateCachePlaybackFrameData | null;
}

export type BakeV21PlaybackResult =
  | { ok: true; frameIndex: number; texSize: number }
  | { ok: false; error: string };

const failV21 = (error: string): BakeV21PlaybackResult => ({ ok: false, error });

let v21Store: BakeV21PlaybackStore | null = null;

/**
 * Point the v2.1 playback store at a bake (the panel calls
 * this whenever it loads one, from files or from OPFS). Any
 * active presentation stops and the frame position resets
 * to 0 — the v2 store's discipline, mirrored.
 */
export function setBakeV21PlaybackCache(
  manifest: BakeV21Manifest,
  source: BakeV21ChunkSource,
  sourceName = '',
  activity?: BakeV21ActivitySpec,
  options?: { applyActivity?: boolean },
): BakeV21StreamPlayer {
  const applyActivity = options?.applyActivity ?? true;
  const player = createBakeV21StreamPlayer(manifest, source, {
    ...(activity ? { activity } : {}),
    applyActivity,
  });
  v21Store = {
    manifest, player, source, sourceName, activity: activity ?? null,
    applyActivity,
    frameIndex: 0, active: false, prepared: null,
  };
  return player;
}

/**
 * Flip the activity-mask choice for the held bake (4D
 * unit 3): the player is rebuilt from the store's own
 * manifest / source / spec with the new choice, and the
 * store's re-pointing discipline applies — any active
 * presentation stops and the frame position resets to 0.
 * Returns false when no bake is held. For a bake that
 * declares no activity there is nothing to mask, so the
 * choice is recorded but changes no frame.
 */
export function setBakeV21PlaybackApplyActivity(apply: boolean): boolean {
  if (!v21Store) return false;
  const { manifest, source, sourceName, activity } = v21Store;
  const player = createBakeV21StreamPlayer(manifest, source, {
    ...(activity ? { activity } : {}),
    applyActivity: apply,
  });
  v21Store = {
    manifest, player, source, sourceName, activity,
    applyActivity: apply,
    frameIndex: 0, active: false, prepared: null,
  };
  return true;
}

export function clearBakeV21PlaybackCache(): void {
  v21Store = null;
}

export function getBakeV21Playback(): BakeV21PlaybackStore | null {
  return v21Store;
}

/**
 * Decode the named frame through the stream player and
 * build the presentation frame data. The built frame is
 * kept as the store's prepared frame; resolving is sync
 * and only ever returns the prepared frame for the frame
 * position it was built for.
 */
export async function prepareBakeV21PlaybackFrame(
  frameIndex: number,
): Promise<BakeV21PlaybackResult> {
  if (!v21Store) {
    return failV21('専用再生路に使えるベイク（v2.1）が保持されていません。先に v2.1 形式のベイクを保持してください。');
  }
  const { manifest, player } = v21Store;
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= manifest.frameCount) {
    return failV21(`フレーム ${frameIndex} はベイクの範囲外です（0〜${manifest.frameCount - 1}）。`);
  }
  v21Store.frameIndex = frameIndex;
  const ageIndex = manifest.attributes.findIndex(
    (a) => a.name.trim().toLowerCase() === 'age',
  );
  if (ageIndex < 0) {
    return failV21('このベイクには年齢（age）属性が無いため、専用再生路では再生できません。年齢は位置テクスチャの w レーンであり、形式側では age 属性列としてのみ保持されます（無い状態を勝手に作ることはしません）。');
  }
  if (!manifest.orientation) {
    return failV21('このベイクには姿勢チャンネルが無いため、専用再生路では再生できません（位置だけの再生は Point Cache 変換経由で行ってください。姿勢を黙って落として再生することはしません）。');
  }
  let decoded: BakeV21DecodedFrame;
  try {
    decoded = await player.getFrame(frameIndex);
  } catch (error) {
    return failV21(`フレーム ${frameIndex} の読み込みに失敗しました: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!decoded.orientations) {
    return failV21('マニフェストは姿勢チャンネルを宣言していますが、姿勢データがありません。姿勢なしで再生することはしません。');
  }
  const initialData = buildGpgpuInitialDataFromStateFrame({
    count: manifest.count,
    positions: decoded.positions,
    velocities: decoded.velocities,
    ages: decoded.attrFrames[ageIndex],
    orientations: decoded.orientations,
  });
  if (!initialData || !initialData.orientData) {
    return failV21(`フレーム ${frameIndex} のバッファ長が粒子数と一致しません。`);
  }
  v21Store.prepared = {
    texSize: manifest.texSize,
    count: manifest.count,
    frameIndex,
    positionData: initialData.posData,
    orientationData: initialData.orientData,
  };
  return { ok: true, frameIndex, texSize: manifest.texSize };
}

/**
 * Start presenting the store's frame: prepares it first
 * (the async step the v2 store does not need), validates
 * the target pool's texSize when given, and only then
 * activates — a refusal leaves the presentation stopped.
 */
export async function startBakeV21Playback(args?: {
  frameIndex?: number;
  targetTexSize?: number;
}): Promise<BakeV21PlaybackResult> {
  if (!v21Store) {
    return failV21('専用再生路に使えるベイク（v2.1）が保持されていません。先に v2.1 形式のベイクを保持してください。');
  }
  const { manifest } = v21Store;
  if (args?.targetTexSize !== undefined && args.targetTexSize !== manifest.texSize) {
    return failV21(
      `ベイクの粒子数（texSize ${manifest.texSize}＝${manifest.count.toLocaleString()} 点）が現在のプール（texSize ${args.targetTexSize}）と一致しないため、専用再生路では再生できません。粒子数のリサンプルはしません。`,
    );
  }
  const prepared = await prepareBakeV21PlaybackFrame(args?.frameIndex ?? v21Store.frameIndex);
  if (!prepared.ok) return prepared;
  v21Store.active = true;
  return prepared;
}

/** Stop presenting; the draw returns to the live sim. */
export function stopBakeV21Playback(): void {
  if (v21Store) v21Store.active = false;
}

/**
 * The frame the draw should present right now from the
 * v2.1 store, or null while stopped / unprepared / the
 * position moved past the prepared frame.
 */
export function resolveBakeV21PlaybackFrame(): StateCachePlaybackFrameData | null {
  if (!v21Store || !v21Store.active) return null;
  if (!v21Store.prepared || v21Store.prepared.frameIndex !== v21Store.frameIndex) return null;
  return v21Store.prepared;
}
