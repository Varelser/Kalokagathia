/**
 * bakeV21Chunks.ts — Phase 2C chunk container for bake v2.1.
 *
 * Implements the chunk binary structure of the detail spec
 * (§2.1, "チャンクバイナリ構造"): 64-byte header, a
 * FrameDirectory of 64-byte entries, and frame payloads in
 * which every channel block starts on a 16-byte boundary
 * (zero padded). Integrity is layered:
 *
 *   - manifest frameHashes (FNV-1a over the LOGICAL frame
 *     bytes) stay the bake-level authority, unchanged from
 *     Phase 2A/2B;
 *   - CRC32 fields (header / payload / per-frame) are the
 *     container-level corruption detection added here.
 *
 * Assignments inside the spec's reserved areas (recorded in
 * the Phase 2C record):
 *   - header 0x1A: positionLayout (0 = AoS interleaved, the
 *     Phase 2B layout; 1 = SoA, reserved for the 2C/2D
 *     performance comparison), 0x1B: velocityLayout (same).
 *     These two bytes are the spec's reserved[2] at 0x1A.
 *   - header 0x24: orientationProfile (0 = none, 1 =
 *     smallest-three-u32, 2 = smallest-three-u48). The spec
 *     header had no slot for the orientation profile; this
 *     uses the reserved block at 0x24..0x3F as proposed in
 *     the Phase 2B follow-ups.
 *   - header 0x18 posProfile keeps the spec enum family
 *     value 1 ("u16"); the AoS/SoA distinction lives in
 *     positionLayout above so the enum is never misread.
 *   - header 0x25: chunk kind (4D unit 1). 0 = frame chunk
 *     (every pre-4D chunk carries 0 there), 1 = activity
 *     chunk: a single bake-global chunk whose payload is
 *     the per-element activity interval lists the
 *     manifest's `activity` declaration names. The frame
 *     reader refuses a non-zero kind byte, so an activity
 *     chunk can never be misread as frames.
 *
 * The chunk layer never reinterprets frame bytes: a frame's
 * logical bytes are split into channel blocks purely by the
 * sizes the manifest encoding declares, padded for the
 * container, and reassembled byte-identically on read.
 *
 * codecVersion 2 (delta segments): frame lengths vary, so
 * the position / velocity block sizes are read from the
 * segments' own self-describing headers instead of the
 * fixed channel sizes, and each directory entry records
 * its own frame's padded length (the entry always carried
 * a per-frame length field). Reassembly returns the frame's
 * STORED bytes — for version 1 those are the logical bytes
 * as before; for version 2 they are the delta-segment
 * bytes the chain decoder consumes. The container still
 * never looks inside a segment beyond its header.
 */

import type { BakeV21ActivitySpec, BakeV21Manifest } from './gpgpuStateCacheV21';
import {
  BAKE_V21_CODEC_VERSION_DELTA,
  bakeV21OrientationBytes,
} from './gpgpuStateCacheV21';
import { bakeV21DeltaSegmentByteLength } from './gpgpuStateCacheV21Delta';

/* ---------------- CRC32 (IEEE, table-driven) ---------------- */

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32Bytes(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/* ---------------- layout constants ---------------- */

export const BAKE_V21_CHUNK_MAGIC = 'MSBK';
export const BAKE_V21_CHUNK_HEADER_BYTES = 64;
export const BAKE_V21_CHUNK_DIR_ENTRY_BYTES = 64;
export const BAKE_V21_CHUNK_ALIGNMENT = 16;

/** Header byte 0x25: chunk kind. 0 = frame chunk (the only
 *  kind before 4D), 1 = activity chunk (4D unit 1). */
const BAKE_V21_CHUNK_KIND_FRAME = 0;
const BAKE_V21_CHUNK_KIND_ACTIVITY = 1;
const CHUNK_KIND_OFFSET = 0x25;
/** chunkIndex value of the activity chunk: it is not part
 *  of the frame-chunk sequence. */
const BAKE_V21_ACTIVITY_CHUNK_INDEX = 0xffffffff;
/** File name of the activity chunk in a bake file set. */
export const BAKE_V21_ACTIVITY_FILE_NAME = 'activity.bin';

const align16 = (n: number): number => Math.ceil(n / BAKE_V21_CHUNK_ALIGNMENT) * BAKE_V21_CHUNK_ALIGNMENT;

/** The orientation kind a manifest declares, resolved from a
 *  single source (MED-01): the top-level `manifest.orientation`
 *  and `encoding.orientation` are two spellings of the same
 *  fact written by the encoder; if they disagree the manifest
 *  is corrupt or foreign, and any layout derived from it would
 *  silently mis-split the frame bytes — so refuse. Returns
 *  null when the bake carries no orientation block. */
export function bakeV21ChunkOrientationKind(
  manifest: BakeV21Manifest,
): 'smallest-three-u32' | 'smallest-three-u48' | null {
  const top = manifest.orientation ? manifest.orientation.encoding : null;
  const enc = manifest.encoding.orientation ? manifest.encoding.orientation.kind : null;
  if (top !== enc) {
    throw new Error(
      `マニフェストの orientation 宣言が一致しません (manifest.orientation=${String(top)} / encoding.orientation=${String(enc)})。`,
    );
  }
  return top;
}

/** Channel block sizes (bytes) of one frame, in write order:
 *  position, orientation, velocity, scalars. */
export function bakeV21FrameBlockSizes(manifest: BakeV21Manifest): number[] {
  const enc = manifest.encoding;
  const stored = manifest.validCount ?? manifest.count;
  const sizes = [stored * 6];
  const oriKind = bakeV21ChunkOrientationKind(manifest);
  if (oriKind) {
    sizes.push(stored * bakeV21OrientationBytes(oriKind));
  }
  if (enc.velocity) sizes.push(stored * 6);
  for (let c = 0; c < enc.scalars.length; c++) sizes.push(stored * 2);
  return sizes;
}

/**
 * Channel block sizes (bytes) of one frame's STORED form,
 * in write order, read from the frame's own bytes at
 * `offset` in a packed (unpadded) stream. For codecVersion
 * 1 the stored form is the logical form and this is
 * bakeV21FrameBlockSizes; for codecVersion 2 the position
 * and velocity block sizes come from the delta segments'
 * headers. Returns null when a segment header is
 * malformed.
 */
export function bakeV21FrameStoredBlockSizes(
  manifest: BakeV21Manifest, bytes: Uint8Array, offset: number,
): number[] | null {
  const enc = manifest.encoding;
  if (enc.codecVersion !== BAKE_V21_CODEC_VERSION_DELTA) {
    return bakeV21FrameBlockSizes(manifest);
  }
  const stored = manifest.validCount ?? manifest.count;
  const sizes: number[] = [];
  let o = offset;
  const posLen = bakeV21DeltaSegmentByteLength(bytes, o);
  if (posLen < 0) return null;
  sizes.push(posLen);
  o += posLen;
  const oriKind = bakeV21ChunkOrientationKind(manifest);
  if (oriKind) {
    const oriLen = stored * bakeV21OrientationBytes(oriKind);
    sizes.push(oriLen);
    o += oriLen;
  }
  if (enc.velocity) {
    const velLen = bakeV21DeltaSegmentByteLength(bytes, o);
    if (velLen < 0) return null;
    sizes.push(velLen);
    o += velLen;
  }
  for (let c = 0; c < enc.scalars.length; c++) sizes.push(stored * 2);
  return sizes;
}

function channelMask(manifest: BakeV21Manifest): number {
  let mask = 0x1; // position
  if (bakeV21ChunkOrientationKind(manifest)) mask |= 0x2;
  if (manifest.encoding.velocity) mask |= 0x4;
  for (let c = 0; c < manifest.encoding.scalars.length; c++) mask |= (0x8 << c);
  return mask >>> 0;
}

function orientationProfileCode(manifest: BakeV21Manifest): number {
  const ori = bakeV21ChunkOrientationKind(manifest);
  if (!ori) return 0;
  return ori === 'smallest-three-u48' ? 2 : 1;
}

/* ---------------- writer ---------------- */

/**
 * Split a whole-bake v2.1 binary into chunk files of
 * `framesPerChunk` frames each (the last chunk may hold
 * fewer). Returns one Uint8Array per chunk.
 */
export function writeBakeV21Chunks(
  manifest: BakeV21Manifest, binary: ArrayBuffer, framesPerChunk: number,
): Uint8Array[] {
  if (!Number.isInteger(framesPerChunk) || framesPerChunk < 1) {
    throw new Error('framesPerChunk は 1 以上の整数が必要です。');
  }
  const enc = manifest.encoding;
  const stored = manifest.validCount ?? manifest.count;
  const frameBytes = enc.bytesPerParticle * stored;
  const src = new Uint8Array(binary);
  if (enc.codecVersion !== BAKE_V21_CODEC_VERSION_DELTA
    && src.byteLength !== frameBytes * manifest.frameCount) {
    throw new Error('バイナリのバイト長がマニフェストと一致しません。');
  }
  // Writer integrity (MED-3): the block split must account
  // for every logical byte — a manifest whose declared
  // bytesPerParticle disagrees with its own block layout
  // would otherwise split frames at wrong offsets and
  // clamp silently through subarray. The frame table is
  // dereferenced per frame below, so its length is
  // validated up front instead of failing mid-write.
  // The block-total check is limited to the non-delta
  // path: for codecVersion 2, bytesPerParticle keeps its
  // version-1 meaning while the stored form is the delta
  // segment sequence, so the logical block total is not
  // required to equal the frame byte length there (the
  // delta path is covered instead by the reader matching
  // frameLogicalBytes against the stored bytes).
  const logicalBlockSizes = bakeV21FrameBlockSizes(manifest);
  const blockTotal = logicalBlockSizes.reduce((a, b) => a + b, 0);
  if (enc.codecVersion !== BAKE_V21_CODEC_VERSION_DELTA && blockTotal !== frameBytes) {
    throw new Error(
      `マニフェストのブロック構成の合計 (${blockTotal}B) がフレームのバイト長 (${frameBytes}B) と一致しません。`,
    );
  }
  if (!Array.isArray(enc.frameTable) || enc.frameTable.length < manifest.frameCount) {
    throw new Error('マニフェストの frameTable の長さが frameCount より短いです。');
  }
  // Slice the packed stream into per-frame stored bytes
  // with per-frame block sizes. Version 1 frames are
  // fixed-length; version 2 frames are sliced by their
  // segment headers, and the walk must consume the stream
  // exactly.
  const frameBlocks: { bytes: Uint8Array; blockSizes: number[]; paddedBytes: number }[] = [];
  {
    let walk = 0;
    for (let f = 0; f < manifest.frameCount; f++) {
      const sizes = bakeV21FrameStoredBlockSizes(manifest, src, walk);
      if (sizes === null) {
        throw new Error(`フレーム ${f} のブロック構成が決められません（デルタセグメントが壊れています）。`);
      }
      const frameLength = sizes.reduce((a, b) => a + b, 0);
      if (walk + frameLength > src.byteLength) {
        throw new Error('バイナリのバイト長がマニフェストと一致しません。');
      }
      frameBlocks.push({
        bytes: src.subarray(walk, walk + frameLength),
        blockSizes: sizes,
        paddedBytes: sizes.reduce((a, b) => a + align16(b), 0),
      });
      walk += frameLength;
    }
    if (walk !== src.byteLength) {
      throw new Error('バイナリのバイト長がマニフェストと一致しません。');
    }
  }
  const chunks: Uint8Array[] = [];

  for (let start = 0; start < manifest.frameCount; start += framesPerChunk) {
    const k = Math.min(framesPerChunk, manifest.frameCount - start);
    const chunkIndex = chunks.length;
    const dirBytes = BAKE_V21_CHUNK_DIR_ENTRY_BYTES * k;
    const payloadStart = BAKE_V21_CHUNK_HEADER_BYTES + dirBytes;
    let chunkPayloadBytes = 0;
    for (let j = 0; j < k; j++) chunkPayloadBytes += frameBlocks[start + j].paddedBytes;
    const out = new Uint8Array(payloadStart + chunkPayloadBytes);
    const view = new DataView(out.buffer);
    let payloadOff = payloadStart;

    // Frame payloads + directory entries.
    for (let j = 0; j < k; j++) {
      const f = start + j;
      const logical = frameBlocks[f].bytes;
      const blockSizes = frameBlocks[f].blockSizes;
      const paddedFrameBytes = frameBlocks[f].paddedBytes;
      const frameStart = payloadOff;
      let srcOff = 0;
      for (const size of blockSizes) {
        out.set(logical.subarray(srcOff, srcOff + size), payloadOff);
        payloadOff += align16(size);
        srcOff += size;
      }
      const dOff = BAKE_V21_CHUNK_HEADER_BYTES + j * BAKE_V21_CHUNK_DIR_ENTRY_BYTES;
      const table = enc.frameTable[f];
      view.setUint32(dOff + 0x00, f, true);
      view.setUint32(dOff + 0x04, stored, true);
      view.setBigUint64(dOff + 0x08, BigInt(frameStart), true);
      view.setUint32(dOff + 0x10, paddedFrameBytes, true);
      view.setFloat32(dOff + 0x14, manifest.fps > 0 ? f / manifest.fps : 0, true);
      for (let a = 0; a < 3; a++) {
        view.setFloat32(dOff + 0x18 + a * 4, table.aabbMin[a], true);
        view.setFloat32(dOff + 0x24 + a * 4, table.aabbMax[a], true);
      }
      // scalarRanges only carries entries for u16-normalized
      // scalars; an f16 scalar (or none) leaves it empty.
      const range0 = table.scalarRanges?.[0] ?? [0, 0];
      view.setFloat32(dOff + 0x30, range0[0], true);
      view.setFloat32(dOff + 0x34, range0[1], true);
      view.setUint32(dOff + 0x38, crc32Bytes(out.subarray(frameStart, frameStart + paddedFrameBytes)), true);
      view.setUint32(dOff + 0x3c, 0, true);
    }

    // Header (CRC fields last, computed with both zeroed).
    out.set([0x4d, 0x53, 0x42, 0x4b], 0); // "MSBK"
    view.setUint16(0x04, 2, true);
    view.setUint16(0x06, 1, true);
    view.setUint32(0x08, chunkIndex, true);
    view.setUint32(0x0c, start, true);
    view.setUint32(0x10, k, true);
    view.setUint32(0x14, channelMask(manifest), true);
    view.setUint8(0x18, 1); // posProfile: u16 family (spec enum)
    view.setUint8(0x19, enc.ordering === 'morton_sorted' ? 1 : 0);
    view.setUint8(0x1a, 0); // positionLayout: AoS (Phase 2B)
    view.setUint8(0x1b, 0); // velocityLayout: AoS
    view.setUint8(0x24, orientationProfileCode(manifest));
    // Header CRC is defined over the header with BOTH CRC
    // fields zero (the reader zeroes them the same way), so
    // it must be computed before the payload CRC is stored.
    const headerCrc = crc32Bytes(out.subarray(0, BAKE_V21_CHUNK_HEADER_BYTES));
    view.setUint32(0x20, crc32Bytes(out.subarray(BAKE_V21_CHUNK_HEADER_BYTES)), true);
    view.setUint32(0x1c, headerCrc, true);
    chunks.push(out);
  }
  return chunks;
}

/* ---------------- reader ---------------- */

export interface BakeV21ChunkDirectoryEntry {
  frameIndex: number;
  validCount: number;
  frameByteOffset: number;
  frameByteLength: number;
  simTimeSec: number;
  aabbMin: [number, number, number];
  aabbMax: [number, number, number];
  scalar0MinMax: [number, number];
  frameCrc32: number;
  flags: number;
}

export interface BakeV21Chunk {
  chunkIndex: number;
  startFrame: number;
  frameCount: number;
  channelMask: number;
  ordering: 'id_preserved' | 'morton_sorted';
  orientationProfile: 'none' | 'smallest-three-u32' | 'smallest-three-u48';
  directory: BakeV21ChunkDirectoryEntry[];
  /** Reassemble one frame's logical bytes (padding stripped,
   *  per-frame CRC verified). Throws on corruption. */
  frameLogicalBytes(localIndex: number, manifest: BakeV21Manifest): Uint8Array;
}

export type BakeV21ChunkReadResult =
  | { ok: true; chunk: BakeV21Chunk }
  | { ok: false; error: string };

export function readBakeV21Chunk(bytes: Uint8Array): BakeV21ChunkReadResult {
  const fail = (error: string): BakeV21ChunkReadResult => ({ ok: false, error });
  if (bytes.byteLength < BAKE_V21_CHUNK_HEADER_BYTES) return fail('チャンクがヘッダより短いです。');
  if (bytes[0] !== 0x4d || bytes[1] !== 0x53 || bytes[2] !== 0x42 || bytes[3] !== 0x4b) {
    return fail('チャンクの magic が "MSBK" ではありません。');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0x04, true) !== 2 || view.getUint16(0x06, true) !== 1) {
    return fail('チャンクの formatMajor/minor が 2.1 ではありません。');
  }
  if (bytes[CHUNK_KIND_OFFSET] !== BAKE_V21_CHUNK_KIND_FRAME) {
    return fail('チャンク種別がフレームチャンクではありません（活性チャンクは readBakeV21ActivityChunk で読んでください）。');
  }
  // Header CRC is computed with both CRC fields zeroed, the
  // same way the writer produced it.
  const headerCopy = new Uint8Array(bytes.subarray(0, BAKE_V21_CHUNK_HEADER_BYTES));
  const storedHeaderCrc = view.getUint32(0x1c, true);
  const storedPayloadCrc = view.getUint32(0x20, true);
  new DataView(headerCopy.buffer).setUint32(0x1c, 0, true);
  new DataView(headerCopy.buffer).setUint32(0x20, 0, true);
  if (crc32Bytes(headerCopy) !== storedHeaderCrc) return fail('チャンクヘッダの CRC32 が一致しません。');
  if (crc32Bytes(bytes.subarray(BAKE_V21_CHUNK_HEADER_BYTES)) !== storedPayloadCrc) {
    return fail('チャンクペイロードの CRC32 が一致しません。');
  }
  const frameCountInChunk = view.getUint32(0x10, true);
  const directory: BakeV21ChunkDirectoryEntry[] = [];
  for (let j = 0; j < frameCountInChunk; j++) {
    const dOff = BAKE_V21_CHUNK_HEADER_BYTES + j * BAKE_V21_CHUNK_DIR_ENTRY_BYTES;
    if (dOff + BAKE_V21_CHUNK_DIR_ENTRY_BYTES > bytes.byteLength) {
      return fail('FrameDirectory がチャンク長を超えています。');
    }
    directory.push({
      frameIndex: view.getUint32(dOff + 0x00, true),
      validCount: view.getUint32(dOff + 0x04, true),
      frameByteOffset: Number(view.getBigUint64(dOff + 0x08, true)),
      frameByteLength: view.getUint32(dOff + 0x10, true),
      simTimeSec: view.getFloat32(dOff + 0x14, true),
      aabbMin: [view.getFloat32(dOff + 0x18, true), view.getFloat32(dOff + 0x1c, true), view.getFloat32(dOff + 0x20, true)],
      aabbMax: [view.getFloat32(dOff + 0x24, true), view.getFloat32(dOff + 0x28, true), view.getFloat32(dOff + 0x2c, true)],
      scalar0MinMax: [view.getFloat32(dOff + 0x30, true), view.getFloat32(dOff + 0x34, true)],
      frameCrc32: view.getUint32(dOff + 0x38, true),
      flags: view.getUint32(dOff + 0x3c, true),
    });
  }
  const oriCode = view.getUint8(0x24);
  const chunk: BakeV21Chunk = {
    chunkIndex: view.getUint32(0x08, true),
    startFrame: view.getUint32(0x0c, true),
    frameCount: frameCountInChunk,
    channelMask: view.getUint32(0x14, true),
    ordering: view.getUint8(0x19) === 1 ? 'morton_sorted' : 'id_preserved',
    orientationProfile: oriCode === 2 ? 'smallest-three-u48' : oriCode === 1 ? 'smallest-three-u32' : 'none',
    directory,
    frameLogicalBytes(localIndex: number, manifest: BakeV21Manifest): Uint8Array {
      const entry = directory[localIndex];
      if (!entry) throw new Error(`チャンク内にフレーム ${localIndex} がありません。`);
      if (entry.frameByteOffset % BAKE_V21_CHUNK_ALIGNMENT !== 0
        || entry.frameByteLength % BAKE_V21_CHUNK_ALIGNMENT !== 0) {
        throw new Error('フレームのオフセット／長さが 16B アラインではありません。');
      }
      const region = bytes.subarray(entry.frameByteOffset, entry.frameByteOffset + entry.frameByteLength);
      if (region.byteLength !== entry.frameByteLength) throw new Error('フレーム領域がチャンク長を超えています。');
      if (crc32Bytes(region) !== entry.frameCrc32) {
        throw new Error(`フレーム ${entry.frameIndex} の CRC32 が一致しません。`);
      }
      // Manifest integrity (MED-01): the block layout comes
      // from the caller's manifest, the bytes from this chunk.
      // If the two disagree (wrong or corrupted manifest), the
      // reassembly below would truncate via subarray and
      // zero-fill via set, returning corrupt data as valid.
      // Refuse instead: the stored particle count and the
      // padded block total must match the directory entry.
      const stored = manifest.validCount ?? manifest.count;
      if (entry.validCount !== stored) {
        throw new Error(
          `フレーム ${entry.frameIndex} の粒子数がマニフェストと一致しません (chunk=${entry.validCount} / manifest=${stored})。`,
        );
      }
      // Block sizes: version 1 takes them from the
      // manifest; version 2 reads the position / velocity
      // sizes from the delta segments' headers at their
      // padded block starts inside this frame's region.
      const isDelta = manifest.encoding.codecVersion === BAKE_V21_CODEC_VERSION_DELTA;
      const fixedSizes = bakeV21FrameBlockSizes(manifest);
      const blockSizes: number[] = [];
      {
        let probe = 0;
        for (let b = 0; b < fixedSizes.length; b++) {
          const isSegmentBlock = isDelta && (b === 0 || (manifest.encoding.velocity && b === fixedSizes.length - 1 - manifest.encoding.scalars.length));
          if (isSegmentBlock) {
            const segLen = bakeV21DeltaSegmentByteLength(region, probe);
            if (segLen < 0) {
              throw new Error(`フレーム ${entry.frameIndex} のデルタセグメントが壊れています。`);
            }
            blockSizes.push(segLen);
            probe += align16(segLen);
          } else {
            blockSizes.push(fixedSizes[b]);
            probe += align16(fixedSizes[b]);
          }
        }
      }
      const paddedTotal = blockSizes.reduce((a, b) => a + align16(b), 0);
      if (paddedTotal !== entry.frameByteLength) {
        throw new Error(
          `フレーム ${entry.frameIndex} のブロック構成がマニフェストと一致しません (chunk=${entry.frameByteLength}B / manifest=${paddedTotal}B)。`,
        );
      }
      // Header cross-check (MED-2): the padded total
      // cannot distinguish every layout — an orientation
      // profile change (u32 vs u48 at small counts) or a
      // channel swap can pad to the same total, and the
      // CRCs cover the frame region itself, not the
      // manifest's reading of it. The header's channel
      // mask and orientation profile must also agree with
      // the caller's manifest.
      const expectedMask = channelMask(manifest);
      if (expectedMask !== chunk.channelMask) {
        throw new Error(
          `フレーム ${entry.frameIndex} のチャンネル構成がマニフェストと一致しません (chunk mask=${chunk.channelMask} / manifest mask=${expectedMask})。`,
        );
      }
      const expectedProfile = bakeV21ChunkOrientationKind(manifest) ?? 'none';
      if (expectedProfile !== chunk.orientationProfile) {
        throw new Error(
          `フレーム ${entry.frameIndex} の orientation プロファイルがマニフェストと一致しません (chunk=${chunk.orientationProfile} / manifest=${expectedProfile})。`,
        );
      }
      const logical = new Uint8Array(blockSizes.reduce((a, b) => a + b, 0));
      let readOff = 0;
      let writeOff = 0;
      for (const size of blockSizes) {
        logical.set(region.subarray(readOff, readOff + size), writeOff);
        readOff += align16(size);
        writeOff += size;
      }
      return logical;
    },
  };
  return { ok: true, chunk };
}

/* ---------------- activity chunk (4D unit 1) ---------------- */

/**
 * Serialize the bake's activity intervals (the normalized
 * spec assembleBakeV21 returned) as one MSBK-family chunk.
 * The manifest must declare the activity with matching
 * counts — the declaration and the chunk are two spellings
 * of the same fact, and a mismatch is a programming error,
 * so this throws (same discipline as writeBakeV21Chunks).
 *
 * Payload (after the 64-byte header, no frame directory):
 *   u32 elementCount, u32 intervalCount,
 *   (elementCount + 1) u32 offsets into the interval array,
 *   intervalCount x (u32 startFrame, u32 endFrame).
 * Intervals are half-open [t0, t1) in bake-local frame
 * indices. The header follows the frame-chunk layout with
 * chunkIndex = 0xFFFFFFFF (not part of the frame sequence),
 * startFrame = 0, frameCount = the bake's frameCount,
 * channelMask = 0, and the ordering byte carried from the
 * manifest so a header alone still names its ordering.
 */
export function writeBakeV21ActivityChunk(
  manifest: BakeV21Manifest, activity: BakeV21ActivitySpec,
): Uint8Array {
  const decl = manifest.activity;
  if (!decl) throw new Error('マニフェストに activity 宣言がありません。');
  const elementCount = activity.intervals.length;
  if (decl.elementCount !== elementCount || decl.intervalCount !== activity.intervalCount) {
    throw new Error('activity 宣言と区間データの件数が一致しません。');
  }
  let counted = 0;
  for (const list of activity.intervals) counted += list.length;
  if (counted !== activity.intervalCount) {
    throw new Error('activity の intervalCount が区間リストの実数と一致しません。');
  }
  const payloadBytes = 8 + 4 * (elementCount + 1) + 8 * activity.intervalCount;
  const out = new Uint8Array(BAKE_V21_CHUNK_HEADER_BYTES + payloadBytes);
  const view = new DataView(out.buffer);
  let p = BAKE_V21_CHUNK_HEADER_BYTES;
  view.setUint32(p, elementCount, true); p += 4;
  view.setUint32(p, activity.intervalCount, true); p += 4;
  let offset = 0;
  for (let e = 0; e < elementCount; e++) {
    view.setUint32(p, offset, true); p += 4;
    offset += activity.intervals[e].length;
  }
  view.setUint32(p, offset, true); p += 4;
  for (const list of activity.intervals) {
    for (const [t0, t1] of list) {
      view.setUint32(p, t0, true);
      view.setUint32(p + 4, t1, true);
      p += 8;
    }
  }
  // Header (CRC discipline identical to frame chunks: the
  // header CRC is computed with both CRC fields zero, then
  // the payload CRC is stored, then the header CRC).
  out.set([0x4d, 0x53, 0x42, 0x4b], 0); // "MSBK"
  view.setUint16(0x04, 2, true);
  view.setUint16(0x06, 1, true);
  view.setUint32(0x08, BAKE_V21_ACTIVITY_CHUNK_INDEX, true);
  view.setUint32(0x0c, 0, true);
  view.setUint32(0x10, manifest.frameCount, true);
  view.setUint32(0x14, 0, true); // channelMask: no frame channels
  view.setUint8(0x18, 1); // posProfile: u16 family (spec enum)
  view.setUint8(0x19, manifest.encoding.ordering === 'morton_sorted' ? 1 : 0);
  view.setUint8(CHUNK_KIND_OFFSET, BAKE_V21_CHUNK_KIND_ACTIVITY);
  const headerCrc = crc32Bytes(out.subarray(0, BAKE_V21_CHUNK_HEADER_BYTES));
  view.setUint32(0x20, crc32Bytes(out.subarray(BAKE_V21_CHUNK_HEADER_BYTES)), true);
  view.setUint32(0x1c, headerCrc, true);
  return out;
}

export type BakeV21ActivityReadResult =
  | { ok: true; activity: BakeV21ActivitySpec }
  | { ok: false; error: string };

/**
 * Read an activity chunk against the manifest that
 * declares it. Every count is cross-checked (declaration
 * vs chunk payload vs payload structure) and every
 * interval is validated (inside the bake, sorted and
 * non-overlapping per element — the canonical form the
 * writer produces); any disagreement refuses the chunk,
 * never reinterprets it.
 */
export function readBakeV21ActivityChunk(
  bytes: Uint8Array, manifest: BakeV21Manifest,
): BakeV21ActivityReadResult {
  const fail = (error: string): BakeV21ActivityReadResult => ({ ok: false, error });
  const decl = manifest.activity;
  if (!decl) return fail('マニフェストに activity 宣言がありません。');
  if (bytes.byteLength < BAKE_V21_CHUNK_HEADER_BYTES + 8) return fail('活性チャンクが短すぎます。');
  if (bytes[0] !== 0x4d || bytes[1] !== 0x53 || bytes[2] !== 0x42 || bytes[3] !== 0x4b) {
    return fail('活性チャンクの magic が "MSBK" ではありません。');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0x04, true) !== 2 || view.getUint16(0x06, true) !== 1) {
    return fail('活性チャンクの formatMajor/minor が 2.1 ではありません。');
  }
  if (bytes[CHUNK_KIND_OFFSET] !== BAKE_V21_CHUNK_KIND_ACTIVITY) {
    return fail('チャンク種別が活性チャンクではありません。');
  }
  const headerCopy = new Uint8Array(bytes.subarray(0, BAKE_V21_CHUNK_HEADER_BYTES));
  const storedHeaderCrc = view.getUint32(0x1c, true);
  const storedPayloadCrc = view.getUint32(0x20, true);
  new DataView(headerCopy.buffer).setUint32(0x1c, 0, true);
  new DataView(headerCopy.buffer).setUint32(0x20, 0, true);
  if (crc32Bytes(headerCopy) !== storedHeaderCrc) return fail('活性チャンクヘッダの CRC32 が一致しません。');
  if (crc32Bytes(bytes.subarray(BAKE_V21_CHUNK_HEADER_BYTES)) !== storedPayloadCrc) {
    return fail('活性チャンクペイロードの CRC32 が一致しません。');
  }
  if (view.getUint32(0x10, true) !== manifest.frameCount) {
    return fail('活性チャンクのフレーム数がマニフェストと一致しません。');
  }
  let p = BAKE_V21_CHUNK_HEADER_BYTES;
  const elementCount = view.getUint32(p, true); p += 4;
  const intervalCount = view.getUint32(p, true); p += 4;
  if (elementCount !== decl.elementCount || intervalCount !== decl.intervalCount) {
    return fail('活性チャンクの件数がマニフェストの宣言と一致しません。');
  }
  const expectBytes = BAKE_V21_CHUNK_HEADER_BYTES + 8 + 4 * (elementCount + 1) + 8 * intervalCount;
  if (bytes.byteLength !== expectBytes) {
    return fail('活性チャンクのバイト長が件数から算出される長さと一致しません。');
  }
  const offsets: number[] = [];
  for (let e = 0; e <= elementCount; e++) { offsets.push(view.getUint32(p, true)); p += 4; }
  if (offsets[0] !== 0 || offsets[elementCount] !== intervalCount) {
    return fail('活性チャンクのオフセット表が区間総数と一致しません。');
  }
  for (let e = 1; e <= elementCount; e++) {
    if (offsets[e] < offsets[e - 1]) return fail('活性チャンクのオフセット表が単調ではありません。');
  }
  const intervals: [number, number][][] = [];
  for (let e = 0; e < elementCount; e++) {
    const list: [number, number][] = [];
    let prevEnd = 0;
    for (let k = offsets[e]; k < offsets[e + 1]; k++) {
      const t0 = view.getUint32(p, true);
      const t1 = view.getUint32(p + 4, true);
      p += 8;
      if (t0 >= t1 || t1 > manifest.frameCount || (list.length > 0 && t0 < prevEnd)) {
        return fail(`要素 ${e} の活性区間 [${t0}, ${t1}) が不正です（ソート済み・重なりなし・ベイク範囲内が必要です）。`);
      }
      list.push([t0, t1]);
      prevEnd = t1;
    }
    intervals.push(list);
  }
  return { ok: true, activity: { intervals, intervalCount } };
}

/**
 * Pure membership test on read activity data: element
 * `elementIndex` is active at frame position `framePos`
 * (a real number, seconds * fps) iff some interval has
 * t0 <= framePos < t1. The transition width is 0 (hard
 * cut): membership is binary, there is no fade band.
 */
export function bakeV21ActivityIsActive(
  activity: BakeV21ActivitySpec, elementIndex: number, framePos: number,
): boolean {
  const list = activity.intervals[elementIndex];
  if (!list) return false;
  for (const [t0, t1] of list) {
    if (framePos < t0) return false;
    if (framePos < t1) return true;
  }
  return false;
}

/* ---------------- chunk source (2D-swappable boundary) ------- */

/**
 * The streaming player reads chunks through this interface
 * only. Phase 2C verifies against the in-memory source; the
 * OPFS source (Phase 2D) implements the same interface.
 */
export interface BakeV21ChunkSource {
  readonly chunkCount: number;
  readChunk(chunkIndex: number): Promise<Uint8Array>;
}

export function memoryChunkSource(chunks: Uint8Array[]): BakeV21ChunkSource & { reads: number[] } {
  const reads: number[] = chunks.map(() => 0);
  return {
    chunkCount: chunks.length,
    reads,
    async readChunk(chunkIndex: number): Promise<Uint8Array> {
      const data = chunks[chunkIndex];
      if (!data) throw new Error(`チャンク ${chunkIndex} がソースにありません。`);
      reads[chunkIndex]++;
      return data;
    },
  };
}
