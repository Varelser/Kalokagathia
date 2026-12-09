// lib/gpgpuReadbackPlan.ts
// HOTSPOT-02: use-based sizing for the per-frame particle
// position readback (components/gpgpuDiagnostics.ts's
// readbackParticlePositions, called from sceneGpgpuSystem's
// main useFrame).
//
// Background: the continuous readback used to fetch the whole
// position texture every frame (texSize^2 RGBA floats =
// 1 MiB at texSize 256, 4 MiB at 512) through the synchronous
// gl.readRenderTargetPixels, although the only consumers of
// the shared buffer read a small, statically known subset:
//   - SmoothTube (components/sceneGpgpuSmoothTube.tsx) reads
//     the FIRST N particles only, N = clamp(config count,
//     4..256) — its snapshot loop is `for i < min(N,
//     floor(pos.length / 4))` over pos[i * 4 .. i * 4 + 2].
//   - Metaball (components/sceneMetaballSystem.tsx) reads
//     indices 0, stride, 2*stride, ... < texSize^2 with
//     limit = min(N, max(16, config limit)) and
//     stride = max(1, floor(N / limit)).
// This module turns those two consumption shapes into a
// readback plan. It is pure (no imports) so it can be unit
// tested without a renderer.
//
// Plan shapes:
//   - 'none':   no consumer needs the buffer this frame.
//               Zero readback calls, zero bytes.
//   - 'prefix': only the SmoothTube prefix is needed. The
//               first P particles occupy the first
//               rows = ceil(P / texSize) FULL-WIDTH rows of
//               the texture (row-major layout), so a single
//               readRenderTargetPixels call over the
//               rectangle (0, 0, texSize, rows) lands every
//               covered particle at exactly the same buffer
//               offset it had in the full readback — the
//               packed row width equals the texture width,
//               so no repacking is needed and the values at
//               every index the consumer reads are identical
//               to the full readback's, byte for byte.
//   - 'full':   the Metaball strided sample set spans the
//               whole texture height for every realistic
//               parameter combination (the sampled indices are
//               uniformly spread, so they touch essentially
//               every row whenever limit >= texSize, which
//               holds for the default limit 1024 at texSize
//               256/512), so no single-call rectangle — and
//               no row subset — is smaller than the full
//               texture. HOTSPOT-02 kept the full readback
//               verbatim; a genuinely smaller Metaball readback
//               needs a GPU-side stride-compaction pass, which
//               is what the 'compact' plan below adds
//               (HS02-METABALL).
//   - 'compact': (HS02-METABALL) the Metaball sample set —
//               plus the SmoothTube prefix when both consumers
//               are mounted — is packed by a GPU compaction
//               pass (components/gpgpuReadbackCompactPass.ts)
//               into a small target, read back with the same
//               single call per frame, and scattered back into
//               the shared buffer at the ORIGINAL indices. The
//               consumers therefore read bit-identical values
//               at every index they touch, from unmodified
//               consumer code. When packing would save less
//               than 2x (packed texels >= half the texture),
//               the plan falls back to 'full' — the extra pass
//               would buy nothing.
//
// Counter discipline (GS-03, lib/gpgpuReadbackCounter.ts):
// every plan performs AT MOST ONE readRenderTargetPixels
// call per frame — exactly as many as the legacy full
// readback performed when it ran — so the diag counter,
// which notes kind 'webgl' once per call through the
// renderer's wrapped method, counts this readback exactly
// as before: 1 per frame it runs, 0 when it does not. The
// counter has no byte dimension (CpuReadbackCounts carries
// only per-kind call counts), and this module does not
// change what is counted or the unit it is counted in.

/** Bytes per texel of the position texture: RGBA float32. */
export const READBACK_BYTES_PER_TEXEL = 16;

/** Mirror of the SmoothTube component's particle-count clamp
 *  (sceneGpgpuSmoothTube.tsx: `Math.max(4, Math.min(256,
 *  config.gpgpuSmoothTubeCount))`), widened by one texel when
 *  the configured count is fractional: the component's loop
 *  `for (i = 0; i < cap; i++)` still visits index
 *  ceil(count) - 1 in that case, so the plan must cover it. */
export function smoothTubeParticleNeed(rawCount: number): number {
  const clamped = Math.max(4, Math.min(256, rawCount));
  return Math.ceil(clamped);
}

/** Mirror of the Metaball component's sampling arithmetic
 *  (sceneMetaballSystem.tsx): total texels, the effective
 *  particle limit, the stride, and how many indices the
 *  `for (i = 0; i < N; i += stride)` loop visits. */
export function metaballSampling(texSize: number, rawLimit: number): {
  total: number;
  limit: number;
  stride: number;
  sampledCount: number;
} {
  const total = texSize * texSize;
  const limit = Math.min(total, Math.max(16, rawLimit));
  const stride = Math.max(1, Math.floor(total / limit));
  const sampledCount = Math.floor((total - 1) / stride) + 1;
  return { total, limit, stride, sampledCount };
}

export type ParticleReadbackNeed = {
  /** Configured SmoothTube particle count, present only
   *  while the SmoothTube consumer is enabled (mounted). */
  smoothTubeCount?: number;
  /** Configured Metaball particle limit, present only while
   *  the Metaball consumer is enabled (mounted). */
  metaballParticleLimit?: number;
};

/** Fixed width (texels) of the compact packing target
 *  (HS02-METABALL design: the packed target is always 256
 *  texels wide; its height follows the capacity bucket). */
export const COMPACT_OUT_WIDTH = 256;

/** Layout of a 'compact' plan: how the consumed texels are
 *  packed, in which order, and how big the packing target is.
 *  The packed order is: the SmoothTube prefix first (packed
 *  slot j = source index j for j < prefixCount), then the
 *  Metaball samples in consumer loop order (packed slot
 *  prefixCount + k = source index k * stride). */
export type ParticleReadbackCompactLayout = {
  /** Leading particles packed verbatim (0 without SmoothTube). */
  prefixCount: number;
  /** Metaball sampling stride (mirror of metaballSampling). */
  stride: number;
  /** Metaball samples packed after the prefix. */
  sampledCount: number;
  /** prefixCount + sampledCount: slots the scatterback writes. */
  packedCount: number;
  /** Capacity of the packing target in texels: the smallest
   *  power of two >= packedCount, floored at 256 and capped
   *  at the texture's texel count. The target is reallocated
   *  only when this bucket changes. */
  bucketTexels: number;
  /** Packing target width (always COMPACT_OUT_WIDTH). */
  outWidth: number;
  /** Packing target height: bucketTexels / outWidth. */
  outHeight: number;
  /** Rows actually read back: ceil(packedCount / outWidth).
   *  The tail of the last row is read but never scattered. */
  readRows: number;
};

/** Capacity bucket for a compact plan (see the layout type). */
export function compactBucketTexels(packedCount: number, totalTexels: number): number {
  let bucket = COMPACT_OUT_WIDTH;
  while (bucket < packedCount) bucket *= 2;
  return Math.min(bucket, totalTexels);
}

let coveredIndicesCache: {
  key: string;
  indices: Uint32Array;
} | null = null;

/** The exact set of shared-buffer indices a compact plan
 *  refreshes: the prefix range followed by the strided sample
 *  indices, ascending and de-duplicated (sample 0 is also
 *  prefix particle 0 whenever a prefix exists). Callers that
 *  post-process the refreshed slots (the ring -z shift in
 *  sceneGpgpuSystem) must iterate THIS set under 'compact':
 *  the refreshed slots are not a leading range there.
 *  Memoised on the layout parameters — the same layout recurs
 *  every frame, so this allocates only when parameters move. */
export function compactCoveredIndices(
  prefixCount: number,
  stride: number,
  sampledCount: number,
): Uint32Array {
  const key = `${prefixCount}|${stride}|${sampledCount}`;
  if (coveredIndicesCache && coveredIndicesCache.key === key) {
    return coveredIndicesCache.indices;
  }
  const indices: number[] = [];
  for (let i = 0; i < prefixCount; i++) indices.push(i);
  for (let k = 0; k < sampledCount; k++) {
    const src = k * stride;
    if (src >= prefixCount) indices.push(src);
  }
  const result = new Uint32Array(indices);
  coveredIndicesCache = { key, indices: result };
  return result;
}

/** CPU half of the compact plan: write the packed readback
 *  (packed slot order per ParticleReadbackCompactLayout) back
 *  into the shared buffer at the original indices. Only the
 *  consumed indices are written; every other slot keeps its
 *  previous value, exactly as under the 'prefix' plan. */
export function scatterCompactReadback(
  packed: Float32Array,
  layout: ParticleReadbackCompactLayout,
  target: Float32Array,
): void {
  const { prefixCount, stride, packedCount } = layout;
  for (let j = 0; j < prefixCount; j++) {
    const o = j * 4;
    target[o] = packed[o];
    target[o + 1] = packed[o + 1];
    target[o + 2] = packed[o + 2];
    target[o + 3] = packed[o + 3];
  }
  for (let k = 0, j = prefixCount; j < packedCount; j++, k++) {
    const d = k * stride * 4;
    const s = j * 4;
    target[d] = packed[s];
    target[d + 1] = packed[s + 1];
    target[d + 2] = packed[s + 2];
    target[d + 3] = packed[s + 3];
  }
}

export type ParticleReadbackPlan = {
  kind: 'none' | 'prefix' | 'full' | 'compact';
  /** Rectangle of the single readback call. For 'none' /
   *  'prefix' / 'full' it addresses the position target
   *  (full-width rows starting at y = 0); for 'compact' it
   *  addresses the packing target (the rows actually read).
   *  Zero-sized for 'none'. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** readRenderTargetPixels calls per frame: 0 or 1. */
  callsPerFrame: number;
  /** Bytes transferred by the call: width * height * 16. */
  bytesPerCall: number;
  /** Particles whose buffer slots hold this frame's values
   *  after the call. For 'none' / 'prefix' / 'full' these are
   *  the leading coveredParticles indices; for 'compact' the
   *  refreshed set is coveredIndices (prefix + samples), and
   *  this count is its size. */
  coveredParticles: number;
  /** Why this plan shape was chosen (for diagnostics/tests). */
  reason: string;
  /** Packing layout; non-null only for kind 'compact'. */
  compact: ParticleReadbackCompactLayout | null;
  /** Exact refreshed index set; non-null only for 'compact'
   *  (see compactCoveredIndices). Null means "the leading
   *  coveredParticles indices", the pre-compact contract. */
  coveredIndices: Uint32Array | null;
};

export function resolveParticleReadbackPlan(
  texSize: number,
  need: ParticleReadbackNeed,
): ParticleReadbackPlan {
  const total = texSize * texSize;
  const hasTube = typeof need.smoothTubeCount === 'number';
  const hasMetaball = typeof need.metaballParticleLimit === 'number';

  if (!hasTube && !hasMetaball) {
    return {
      kind: 'none',
      x: 0, y: 0, width: 0, height: 0,
      callsPerFrame: 0,
      bytesPerCall: 0,
      coveredParticles: 0,
      reason: 'no-consumer-mounted',
      compact: null,
      coveredIndices: null,
    };
  }

  if (hasMetaball) {
    // HS02-METABALL: pack the consumed texels (SmoothTube
    // prefix + Metaball samples) on the GPU and read back only
    // the packed target — unless packing would save less than
    // 2x, in which case the legacy full readback stays.
    const sampling = metaballSampling(texSize, need.metaballParticleLimit!);
    const prefixCount = hasTube ? smoothTubeParticleNeed(need.smoothTubeCount!) : 0;
    const packedCount = prefixCount + sampling.sampledCount;
    if (packedCount * READBACK_BYTES_PER_TEXEL >= (total * READBACK_BYTES_PER_TEXEL) / 2) {
      return {
        kind: 'full',
        x: 0, y: 0, width: texSize, height: texSize,
        callsPerFrame: 1,
        bytesPerCall: total * READBACK_BYTES_PER_TEXEL,
        coveredParticles: total,
        reason: 'metaball-compact-degenerate-half-or-more',
        compact: null,
        coveredIndices: null,
      };
    }
    const bucketTexels = compactBucketTexels(packedCount, total);
    const outWidth = COMPACT_OUT_WIDTH;
    const readRows = Math.ceil(packedCount / outWidth);
    const coveredIndices = compactCoveredIndices(prefixCount, sampling.stride, sampling.sampledCount);
    return {
      kind: 'compact',
      x: 0, y: 0, width: outWidth, height: readRows,
      callsPerFrame: 1,
      bytesPerCall: outWidth * readRows * READBACK_BYTES_PER_TEXEL,
      coveredParticles: coveredIndices.length,
      reason: 'metaball-compact-scatterback',
      compact: {
        prefixCount,
        stride: sampling.stride,
        sampledCount: sampling.sampledCount,
        packedCount,
        bucketTexels,
        outWidth,
        outHeight: bucketTexels / outWidth,
        readRows,
      },
      coveredIndices,
    };
  }

  const prefix = smoothTubeParticleNeed(need.smoothTubeCount!);
  const rows = Math.min(texSize, Math.ceil(prefix / texSize));
  return {
    kind: 'prefix',
    x: 0, y: 0, width: texSize, height: rows,
    callsPerFrame: 1,
    bytesPerCall: rows * texSize * READBACK_BYTES_PER_TEXEL,
    coveredParticles: Math.min(total, rows * texSize),
    reason: 'smooth-tube-leading-prefix',
    compact: null,
    coveredIndices: null,
  };
}

/** Legacy behaviour, for before/after accounting: one full
 *  readback per frame whenever the readback mode was on. */
export function legacyReadbackAccounting(texSize: number): {
  callsPerFrame: number;
  bytesPerCall: number;
} {
  const total = texSize * texSize;
  return { callsPerFrame: 1, bytesPerCall: total * READBACK_BYTES_PER_TEXEL };
}
