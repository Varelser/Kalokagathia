/**
 * gpgpuStateCacheV21Playback.ts — Phase 2C streaming playback
 * for bake v2.1 (standalone unit; product wiring is out of
 * scope).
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
 * Time handling: sampleAt(t) maps t (seconds) to a
 * fractional frame position t * fps. wrap "clamp" (default)
 * pins to the first/last frame; wrap "loop" wraps around
 * the frame range (and interpolates across the seam).
 */

import type { BakeV21Manifest, BakeV21DecodedFrame } from './gpgpuStateCacheV21';
import { decodeBakeV21Frame } from './gpgpuStateCacheV21';
import type { BakeV21Chunk, BakeV21ChunkSource } from './bakeV21Chunks';
import { readBakeV21Chunk } from './bakeV21Chunks';

export interface BakeV21StreamPlayerOptions {
  /** Decoded-frame LRU capacity. Default 8. */
  cacheSize?: number;
  /** Prefetch the frame after the furthest sampled one. Default true. */
  prefetch?: boolean;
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

  const chunkCache = new Map<number, BakeV21Chunk>();
  const chunkInflight = new Map<number, Promise<BakeV21Chunk>>();
  const frameCache = new Map<number, BakeV21DecodedFrame>();
  const frameInflight = new Map<number, Promise<BakeV21DecodedFrame>>();
  let framesPerChunk: number | null = null;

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

  async function getFrame(frameIndex: number): Promise<BakeV21DecodedFrame> {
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
    // as an unhandled rejection or fail a sample.
    void getFrame(nextFrame).catch(() => undefined);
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
      const frame = await getFrame(nearest);
      maybePrefetch(nearest + 1);
      return frame;
    }
    const f0 = Math.floor(pos);
    const frac = pos - f0;
    if (frac === 0) {
      const frame = await getFrame(f0);
      maybePrefetch(f0 + 1);
      return frame;
    }
    const f1 = wrap === 'loop' ? (f0 + 1) % frameCount : Math.min(frameCount - 1, f0 + 1);
    const [a, b] = await Promise.all([getFrame(f0), getFrame(f1)]);
    maybePrefetch(f1 + 1);
    if (f1 === f0) return a;
    const count = manifest.count;
    const orientations = a.orientations && b.orientations
      ? (() => {
          const out = new Float32Array(count * 4);
          for (let i = 0; i < count; i++) slerpQuat(a.orientations!, i * 4, b.orientations!, i * 4, frac, out, i * 4);
          return out;
        })()
      : null;
    return {
      positions: lerpArray(a.positions, b.positions, frac),
      velocities: lerpArray(a.velocities, b.velocities, frac),
      attrFrames: a.attrFrames.map((col, c) => lerpArray(col, b.attrFrames[c], frac)),
      orientations,
    };
  }

  return {
    stats,
    getFrame,
    sampleAt,
    clearCache(): void {
      chunkCache.clear();
      frameCache.clear();
      framesPerChunk = null;
    },
  };
}
