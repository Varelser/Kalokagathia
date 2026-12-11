/**
 * SPZ version 4 (NGSP) container reading — the plaintext-
 * header, per-attribute Zstd-stream form of .spz that the
 * current reference tools (nianticlabs/spz, splat-transform,
 * SuperSplat) write by default. Sibling of
 * lib/gaussianSplatSpz.ts (the gzip-form versions 1–3 byte
 * reader) and lib/gaussianSplatIngest.ts (the file-level
 * parse). This module owns three things and nothing else:
 *
 *   - the Zstd codec: the 'zstddec' decoder (WASM, decode
 *     only) is confined here — no other module imports the
 *     package — and it is loaded lazily, only when a
 *     version 4 file actually arrives;
 *   - the capability judgment: whether this browser can run
 *     the codec at all (the dynamic import succeeds and the
 *     WASM build initialises), decided once, here, so a
 *     browser without it can be told so instead of failing
 *     silently (see classifySplatSpzFailure in the ingest);
 *   - the container read: the 32-byte plaintext header, the
 *     table of contents, and the slicing of the per-
 *     attribute streams, validated the way the reference
 *     reader (nianticlabs/spz, load-spz.cc, read from the
 *     original source) validates them. Decompression is a
 *     separate step (decompressSpzV4Container) so the
 *     container shape can be judged — and tested — without
 *     the codec.
 *
 * The format rules, from the reference:
 *   - Header (32 bytes, little-endian): magic 'NGSP',
 *     version, numPoints, shDegree, fractionalBits, flags,
 *     numStreams, tocByteOffset, 12 reserved bytes. The
 *     plaintext path accepts exactly version 4 (the
 *     reference's MIN_ZSTD_SPZ_HEADER_VERSION ..
 *     LATEST_SPZ_HEADER_VERSION = 4 .. 4).
 *   - Layout: header, then an extension zone when flags
 *     bit 0x2 is set (variable-length records between the
 *     header and the TOC), then the TOC at tocByteOffset
 *     (numStreams × [compressedSize u64, uncompressedSize
 *     u64]), then the compressed streams back to back,
 *     exactly filling the rest of the file.
 *   - Streams follow the attribute order — positions,
 *     alphas, colors, scales, rotations, spherical
 *     harmonics — skipping zero-size attributes, so the
 *     stream count is 5 at SH degree 0 and 6 otherwise.
 *     Uncompressed sizes are fixed by the header: positions
 *     9 bytes/point (24-bit fixed point), alphas 1, colors
 *     3, scales 3, rotations 4 (smallest-three, the only
 *     rotation form at version 4), SH (dim for the degree)
 *     × 3.
 *   - Extensions are NOT read: the reference's own build
 *     without extension support warns that skipped
 *     extensions may affect how data was packed or will be
 *     unpacked, and its extension set includes records that
 *     change interpretation (a packed coordinate system,
 *     quantized planes). A file announcing extensions
 *     (flags & 0x2) is therefore rejected whole, the same
 *     posture the versions 1–3 reader takes.
 *
 * Rejection posture (the ingest discipline): anything
 * structurally off returns null whole, never a partial
 * read — and the size discipline runs BEFORE
 * decompression: the point count is checked against the
 * caller's cap from the plaintext header, every stream's
 * declared uncompressed size must equal the size the
 * header implies for that attribute, and a stream whose
 * Zstd frame declares a different content size (or asks
 * for a dictionary) is rejected before the codec sees it.
 * The codec decodes into a buffer of exactly the declared
 * size, so a lying frame cannot expand past it; a frame
 * without a declared content size is still bounded by
 * that buffer and by the exact-length check after decode.
 */
import type { ZSTDDecoder } from 'zstddec';

/** The validated pieces of a version 4 container. */
export interface SpzV4Container {
  numPoints: number;
  shDegree: number;
  fractionalBits: number;
  flags: number;
  /** Compressed stream slices, in attribute order. */
  streams: Uint8Array[];
  /** The validated uncompressed size of each stream. */
  uncompressedSizes: number[];
}

// Coefficients per point for each SH degree (the
// reference's dimForDegree; the same table the versions
// 1–3 reader carries).
function spzV4ShDim(shDegree: number): number {
  switch (shDegree) {
    case 0: return 0;
    case 1: return 3;
    case 2: return 8;
    case 3: return 15;
    case 4: return 24;
    default: return -1;
  }
}

/**
 * The uncompressed size of every stream a header with
 * these parameters implies, in attribute order — or null
 * when the degree is outside the format. Stream i of a
 * container must declare exactly size i (the reference
 * requires the same equality).
 */
export function expectedSpzV4StreamSizes(numPoints: number, shDegree: number): number[] | null {
  const shDim = spzV4ShDim(shDegree);
  if (shDim < 0 || numPoints <= 0) return null;
  const sizes = [numPoints * 9, numPoints, numPoints * 3, numPoints * 3, numPoints * 4];
  if (shDim > 0) sizes.push(numPoints * shDim * 3);
  return sizes;
}

/**
 * Read and validate the version 4 container: header, TOC
 * and stream slicing, with no decompression. `maxPoints`
 * is the caller's point cap (the ingest's
 * SPLAT_INGEST_MAX_SPLATS), applied to the plaintext
 * header's count before anything is expanded. Returns
 * null for anything that is not a well-formed,
 * extension-free version 4 file within the cap.
 */
export function readSpzV4Container(bytes: Uint8Array, maxPoints: number): SpzV4Container | null {
  if (!bytes || bytes.length < 32) return null;
  if (bytes[0] !== 0x4e || bytes[1] !== 0x47 || bytes[2] !== 0x53 || bytes[3] !== 0x50) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== 4) return null;
  const numPoints = view.getUint32(8, true);
  const shDegree = bytes[12];
  const fractionalBits = bytes[13];
  const flags = bytes[14];
  const numStreams = bytes[15];
  const tocByteOffset = view.getUint32(16, true);
  if (numPoints === 0 || numPoints > maxPoints) return null;
  if ((flags & 0x2) !== 0) return null;
  const expected = expectedSpzV4StreamSizes(numPoints, shDegree);
  if (!expected || numStreams !== expected.length) return null;
  if (tocByteOffset < 32) return null;
  const tocEnd = tocByteOffset + numStreams * 16;
  if (tocEnd > bytes.length) return null;
  const streams: Uint8Array[] = [];
  const uncompressedSizes: number[] = [];
  let offset = tocEnd;
  for (let i = 0; i < numStreams; i++) {
    const entry = tocByteOffset + i * 16;
    const compressedSize = view.getBigUint64(entry, true);
    const uncompressedSize = view.getBigUint64(entry + 8, true);
    if (uncompressedSize !== BigInt(expected[i])) return null;
    if (compressedSize === 0n || compressedSize > BigInt(bytes.length - offset)) return null;
    const size = Number(compressedSize);
    streams.push(bytes.subarray(offset, offset + size));
    uncompressedSizes.push(expected[i]);
    offset += size;
  }
  if (offset !== bytes.length) return null;
  return { numPoints, shDegree, fractionalBits, flags, streams, uncompressedSizes };
}

const ZSTD_FRAME_MAGIC = 0xfd2fb528;
const ZSTD_SKIPPABLE_MAGIC_MIN = 0x184d2a50;
const ZSTD_SKIPPABLE_MAGIC_MAX = 0x184d2a5f;

interface ZstdFrameInfo {
  /** Total byte length of the frame, header through checksum. */
  frameLength: number;
  /** The frame header's declared content size, when present. */
  contentSize: number | null;
}

/**
 * Walk one regular Zstd frame (RFC 8878 §3.1.1.1) without
 * decoding it: its total length, and the content size its
 * header declares. Returns null when the bytes at `start`
 * are not one well-formed regular frame, or when the
 * frame names a dictionary (a nonzero dictionary ID) —
 * this reader holds no dictionary, so such a stream is
 * unreadable by construction and is rejected here rather
 * than inside the codec.
 */
function zstdFrameInfo(bytes: Uint8Array, start: number): ZstdFrameInfo | null {
  if (start + 6 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(start, true) !== ZSTD_FRAME_MAGIC) return null;
  let p = start + 4;
  const descriptor = bytes[p];
  p += 1;
  const fcsFlag = descriptor >> 6;
  const singleSegment = (descriptor & 0x20) !== 0;
  const hasChecksum = (descriptor & 0x04) !== 0;
  const dictFlag = descriptor & 0x03;
  if (!singleSegment) {
    p += 1; // window descriptor
    if (p > bytes.length) return null;
  }
  const dictIdBytes = [0, 1, 2, 4][dictFlag];
  if (dictIdBytes > 0) {
    if (p + dictIdBytes > bytes.length) return null;
    let dictId = 0;
    for (let i = 0; i < dictIdBytes; i++) dictId += bytes[p + i] * 2 ** (8 * i);
    if (dictId !== 0) return null;
    p += dictIdBytes;
  }
  const fcsBytes = fcsFlag === 0 ? (singleSegment ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8;
  let contentSize: number | null = null;
  if (fcsBytes > 0) {
    if (p + fcsBytes > bytes.length) return null;
    let value = 0n;
    for (let i = fcsBytes - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[p + i]);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    contentSize = Number(value) + (fcsFlag === 1 ? 256 : 0);
    p += fcsBytes;
  }
  for (;;) {
    if (p + 3 > bytes.length) return null;
    const header = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16);
    const isLast = (header & 1) !== 0;
    const blockType = (header >> 1) & 0x3;
    const blockSize = header >> 3;
    if (blockType === 3) return null; // reserved
    p += 3 + (blockType === 1 ? 1 : blockSize); // an RLE block carries one byte
    if (p > bytes.length) return null;
    if (isLast) break;
  }
  if (hasChecksum) {
    p += 4;
    if (p > bytes.length) return null;
  }
  return { frameLength: p - start, contentSize };
}

/**
 * The offset just past a run of skippable frames starting
 * at `start`, or null when anything else is there. A
 * stream slice may carry trailing skippable frames (the
 * reference container puts its extension records in them);
 * the whole-slice decompressors skip them, and so does
 * this reader — they are walked here only so the frame
 * boundary is pinned before the codec runs.
 */
function zstdSkippableFramesEnd(bytes: Uint8Array, start: number): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = start;
  while (p < bytes.length) {
    if (p + 8 > bytes.length) return null;
    const magic = view.getUint32(p, true);
    if (magic < ZSTD_SKIPPABLE_MAGIC_MIN || magic > ZSTD_SKIPPABLE_MAGIC_MAX) return null;
    p += 8 + view.getUint32(p + 4, true);
    if (p > bytes.length) return null;
  }
  return p;
}

let codecPromise: Promise<ZSTDDecoder | null> | null = null;

/**
 * Load the Zstd codec once (dynamic import + WASM init),
 * caching the outcome either way. Null means this browser
 * cannot run it — the module could not be fetched, the
 * environment has no WebAssembly, or initialisation
 * failed — which is exactly the capability question
 * spzV4Capability answers.
 */
function loadSpzV4Codec(): Promise<ZSTDDecoder | null> {
  if (!codecPromise) {
    codecPromise = (async () => {
      try {
        const mod = await import('zstddec');
        const decoder = new mod.ZSTDDecoder();
        await decoder.init();
        return decoder;
      } catch {
        return null;
      }
    })();
  }
  return codecPromise;
}

/**
 * Whether SPZ version 4 can be read in this browser: the
 * single capability judgment for the version 4 path. The
 * ingest's failure classification consults it so a version
 * 4 file on an incapable browser is reported as a browser
 * limitation, not as an unsupported or corrupt file.
 */
export async function spzV4Capability(): Promise<boolean> {
  return (await loadSpzV4Codec()) !== null;
}

/**
 * Decompress every stream of a validated container, in
 * attribute order. Each stream must be exactly one
 * regular Zstd frame (plus any trailing skippable
 * frames): the frame is walked first, a declared content
 * size must equal the container's validated size for the
 * stream, and the codec then decodes into a buffer of
 * exactly that size whose filled length is checked.
 * Returns null on any mismatch, on a codec failure, or
 * when the codec is unavailable in this browser.
 */
export async function decompressSpzV4Container(container: SpzV4Container): Promise<Uint8Array[] | null> {
  const decoder = await loadSpzV4Codec();
  if (!decoder) return null;
  const out: Uint8Array[] = [];
  for (let i = 0; i < container.streams.length; i++) {
    const stream = container.streams[i];
    const expectedSize = container.uncompressedSizes[i];
    const info = zstdFrameInfo(stream, 0);
    if (!info) return null;
    if (info.contentSize !== null && info.contentSize !== expectedSize) return null;
    if (zstdSkippableFramesEnd(stream, info.frameLength) !== stream.length) return null;
    let decoded: Uint8Array;
    try {
      decoded = decoder.decode(stream.subarray(0, info.frameLength), expectedSize);
    } catch {
      return null;
    }
    if (!decoded || decoded.length !== expectedSize) return null;
    out.push(decoded);
  }
  return out;
}
