/**
 * SPZ (Niantic) packed-gaussian decoding — the byte-level
 * reader for the gzip form of .spz (versions 1–3), sibling
 * of lib/gaussianSplatIngest.ts (which owns the file-level
 * parse and the landing into splat columns; this module
 * reads no other format and lands nothing by itself). The
 * version 4 stream form has its entrance here too
 * (decodeSpzStreams, at the end): its per-attribute
 * payloads are the packed blocks below under version 3
 * semantics, so both forms share this one quantisation
 * implementation; the version 4 container and its codec
 * live in lib/gaussianSplatSpzV4.ts.
 *
 * The encoding rules mirror the reference implementation
 * (nianticlabs/spz, src/cc/load-spz.cc and splat-types.h /
 * splat-utils.h), read from the original sources when this
 * reader was written:
 *
 *   - The whole file is one gzip stream. Decompressed, it
 *     opens with the 16-byte legacy header: magic 'NGSP',
 *     version (1–3 here), numPoints, shDegree,
 *     fractionalBits, flags, reserved.
 *   - Streams follow in a fixed order — positions, alphas,
 *     colors, scales, rotations, spherical harmonics — each
 *     attribute-major over all points.
 *   - Positions are 24-bit fixed point (× 2^-fractionalBits)
 *     in versions 2–3, and float16 in version 1 (the
 *     reference derives both from the version field on the
 *     legacy path).
 *   - Scales are stored as round((logScale + 10) × 16), so
 *     the decoded value below is the LOG scale, in the PLY
 *     scale_* domain.
 *   - Alphas are the sigmoid-domain opacity × 255, so the
 *     opacity in [0, 1] is byte / 255 exactly (the reference
 *     round-trips through invSigmoid into the PLY logit
 *     domain; sigmoid(invSigmoid(b / 255)) = b / 255, with
 *     b = 0 → 0 and b = 255 → 1).
 *   - Colors are the SH degree-0 coefficients mapped by
 *     (coef × 0.15 + 0.5) × 255, decoded back with
 *     (byte / 255 − 0.5) / 0.15 (the reference's colorScale).
 *   - Rotations: version 2 stores the quaternion's first
 *     three components as (q / 127.5 − 1) bytes with w
 *     reconstructed non-negative; version 3 stores the
 *     smallest-three packing (2 bits of largest index, then
 *     three 10-bit sign+magnitude fields scaled by 1/√2).
 *   - SH coefficients are (byte − 128) / 128, laid out
 *     coefficient-major with the three channels interleaved
 *     per coefficient.
 *
 * Coordinate frame: SPZ stores RUB (Right-Up-Back); the
 * product's PLY path — the frame this reader must agree
 * with — stores RDF (Right-Down-Front). The reference's
 * RUB→RDF conversion is a 180° rotation about X expressed
 * as sign flips: positions (x, −y, −z), quaternion xyz
 * multiplied by (1, −1, −1), and per-band SH sign tables
 * (splat-types.h coordinateConverter). The flips are
 * applied here, at decode time, so the channels below are
 * already in the PLY frame. The degree-1 band is carried
 * out as sh1 and bands 2/3 as shRest (both in PLY f_rest
 * order; stage 2, U2-7), mirroring the PLY reader; a
 * degree-4 file's band 4 is size-validated and dropped,
 * as before.
 *
 * Rejection posture (the ingest discipline): anything
 * structurally off — bad magic, an unsupported version, a
 * zero or absurd point count, a stream shorter than the
 * header implies, an SH degree above 4, or the extensions
 * flag (whose records can alter packing in ways this
 * reader does not model; the reference itself warns its
 * unpack may be incorrect then) — returns null whole,
 * never a partial decode.
 */

export interface SpzDecodedChannels {
  count: number;
  /** 3 per splat, PLY frame. */
  positions: Float32Array;
  /** 3 per splat, LOG scale (PLY scale_* domain). */
  logScales: Float32Array;
  /** 4 per splat, quaternion (x, y, z, w), PLY frame. */
  rotations: Float32Array;
  /** 1 per splat, the raw alpha byte (opacity = byte / 255). */
  alphaBytes: Uint8Array;
  /** 3 per splat, SH degree-0 coefficients (PLY f_dc domain). */
  colorCoefs: Float32Array;
  /** 9 per splat (PLY f_rest order, PLY frame) when the
   *  file's SH degree is 1 or more; otherwise null. */
  sh1: Float32Array | null;
  /** Bands 2/3 coefficients (PLY f_rest order past the
   *  degree-1 band: 15 per splat at degree 2, 36 at
   *  degree 3 — a degree-4 file contributes its bands
   *  2/3 and drops band 4) when the file's SH degree is
   *  2 or more; otherwise null. */
  shRest: Float32Array | null;
}

const SPZ_COLOR_SCALE = 0.15;
const SQRT1_2 = 0.70710678118654752440;

/** SH coefficients per channel for a degree (reference dimForDegree). */
function dimForDegree(degree: number): number {
  switch (degree) {
    case 0: return 0;
    case 1: return 3;
    case 2: return 8;
    case 3: return 15;
    case 4: return 24;
    default: return -1;
  }
}

/** IEEE 754 half-precision → float (version 1 positions). */
function halfToFloat(h: number): number {
  const sign = (h & 0x8000) !== 0 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return sign * frac * Math.pow(2, -24);
  if (exp === 0x1f) return frac === 0 ? sign * Infinity : NaN;
  return sign * (1 + frac / 1024) * Math.pow(2, exp - 15);
}

/**
 * Decode the DECOMPRESSED legacy SPZ payload (the caller
 * owns the gzip step) into PLY-domain channels, or null
 * when the payload is not an acceptable version 1–3 SPZ.
 */
export function decodeSpzPacked(bytes: Uint8Array): SpzDecodedChannels | null {
  if (!bytes || bytes.length < 16) return null;
  if (bytes[0] !== 0x4e || bytes[1] !== 0x47 || bytes[2] !== 0x53 || bytes[3] !== 0x50) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  const numPoints = view.getUint32(8, true);
  const shDegree = bytes[12];
  const fractionalBits = bytes[13];
  const flags = bytes[14];
  if (version < 1 || version > 3) return null;
  if (numPoints === 0 || numPoints > 0x7fffffff) return null;
  const shDim = dimForDegree(shDegree);
  if (shDim < 0) return null;
  // Extension records can change how attributes are packed;
  // without modelling them a decode could be silently wrong.
  if ((flags & 0x2) !== 0) return null;

  const usesFloat16 = version === 1;
  const positionStride = usesFloat16 ? 6 : 9;
  const rotationStride = version >= 3 ? 4 : 3;
  const expected = 16 + numPoints * (positionStride + 1 + 3 + 3 + rotationStride + shDim * 3);
  if (bytes.length < expected) return null;

  const count = numPoints;
  const positions = new Float32Array(count * 3);
  const logScales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);
  const alphaBytes = new Uint8Array(count);
  const colorCoefs = new Float32Array(count * 3);
  const sh1 = shDim >= 3 ? new Float32Array(count * 9) : null;
  const shRestPerChannel = shDim > 3 ? Math.min(shDim, 15) - 3 : 0;
  const shRest = shRestPerChannel > 0 ? new Float32Array(count * shRestPerChannel * 3) : null;

  let off = 16;

  // Positions (RUB → RDF: negate y and z).
  if (usesFloat16) {
    for (let i = 0; i < count * 3; i++) {
      positions[i] = halfToFloat(view.getUint16(off + i * 2, true));
    }
  } else {
    const scale = 1 / (1 << fractionalBits);
    for (let i = 0; i < count * 3; i++) {
      const raw = bytes[off + i * 3] | (bytes[off + i * 3 + 1] << 8) | (bytes[off + i * 3 + 2] << 16);
      positions[i] = ((raw << 8) >> 8) * scale;
    }
  }
  off += count * positionStride;
  for (let i = 0; i < count; i++) {
    positions[i * 3 + 1] = -positions[i * 3 + 1];
    positions[i * 3 + 2] = -positions[i * 3 + 2];
  }

  // Alphas.
  alphaBytes.set(bytes.subarray(off, off + count));
  off += count;

  // Colors (SH degree-0 coefficients).
  for (let i = 0; i < count * 3; i++) {
    colorCoefs[i] = (bytes[off + i] / 255 - 0.5) / SPZ_COLOR_SCALE;
  }
  off += count * 3;

  // Scales (log domain).
  for (let i = 0; i < count * 3; i++) {
    logScales[i] = bytes[off + i] / 16 - 10;
  }
  off += count * 3;

  // Rotations. The RUB→RDF flip multiplies the xyz
  // components by (1, −1, −1); it is norm-preserving, so w
  // reconstruction is unaffected by applying it after.
  if (version >= 3) {
    for (let i = 0; i < count; i++) {
      const o = off + i * 4;
      let comp = (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
      const iLargest = comp >>> 30;
      let sumSquares = 0;
      const q = [0, 0, 0, 0];
      for (let k = 3; k >= 0; k--) {
        if (k === iLargest) continue;
        const mag = comp & 511;
        const negbit = (comp >>> 9) & 1;
        comp >>>= 10;
        let v = SQRT1_2 * (mag / 511);
        if (negbit === 1) v = -v;
        q[k] = v;
        sumSquares += v * v;
      }
      q[iLargest] = Math.sqrt(1 - sumSquares);
      rotations[i * 4] = q[0];
      rotations[i * 4 + 1] = -q[1];
      rotations[i * 4 + 2] = -q[2];
      rotations[i * 4 + 3] = q[3];
    }
  } else {
    for (let i = 0; i < count; i++) {
      const o = off + i * 3;
      const x = bytes[o] / 127.5 - 1;
      const y = bytes[o + 1] / 127.5 - 1;
      const z = bytes[o + 2] / 127.5 - 1;
      const w = Math.sqrt(Math.max(0, 1 - (x * x + y * y + z * z)));
      rotations[i * 4] = x;
      rotations[i * 4 + 1] = -y;
      rotations[i * 4 + 2] = -z;
      rotations[i * 4 + 3] = w;
    }
  }
  off += count * rotationStride;

  // Spherical harmonics (PLY f_rest order: channel-major),
  // with the RUB→RDF per-band sign tables applied. Each
  // table entry is the (y, z) parity of the band's basis
  // polynomial under the 180° X rotation — the product of
  // the parities of its y and z factors: band 1 is
  // (−1, −1, +1) as before; band 2 is (−1, +1, +1, −1, +1)
  // and band 3 is (−1, +1, −1, −1, +1, −1, +1) by the
  // same rule.
  if (sh1) {
    const FLIP1 = [-1, -1, 1] as const;
    for (let i = 0; i < count; i++) {
      const base = off + i * shDim * 3;
      for (let j = 0; j < 3; j++) {
        const f = FLIP1[j];
        sh1[i * 9 + j] = (bytes[base + j * 3] - 128) / 128 * f;
        sh1[i * 9 + 3 + j] = (bytes[base + j * 3 + 1] - 128) / 128 * f;
        sh1[i * 9 + 6 + j] = (bytes[base + j * 3 + 2] - 128) / 128 * f;
      }
    }
  }
  if (shRest) {
    const FLIP2 = [-1, 1, 1, -1, 1] as const;
    const FLIP3 = [-1, 1, -1, -1, 1, -1, 1] as const;
    for (let i = 0; i < count; i++) {
      const base = off + i * shDim * 3;
      for (let j = 3; j < 3 + shRestPerChannel; j++) {
        const f = j < 8 ? FLIP2[j - 3] : FLIP3[j - 8];
        const dst = i * shRestPerChannel * 3 + (j - 3);
        shRest[dst] = (bytes[base + j * 3] - 128) / 128 * f;
        shRest[dst + shRestPerChannel] = (bytes[base + j * 3 + 1] - 128) / 128 * f;
        shRest[dst + shRestPerChannel * 2] = (bytes[base + j * 3 + 2] - 128) / 128 * f;
      }
    }
  }

  return { count, positions, logScales, rotations, alphaBytes, colorCoefs, sh1, shRest };
}

/**
 * Decode the version 4 stream form: the per-attribute
 * Zstd-decompressed streams of an NGSP container (sliced
 * and expanded by lib/gaussianSplatSpzV4.ts, which owns
 * the container and the codec) into the same channels.
 * The stream payloads are byte-identical to the packed
 * blocks of the legacy form at version 3 semantics —
 * 24-bit fixed-point positions, smallest-three rotations,
 * the same per-attribute quantisation — because the
 * reference defines them so (its stream unpack fills the
 * same packed attribute buffers). This entrance therefore
 * validates the stream sizes and re-presents them to
 * decodeSpzPacked under a synthesised version 3 header,
 * keeping ONE quantisation implementation for both forms
 * rather than a second copy that could drift. Stream
 * order is the attribute order (positions, alphas,
 * colors, scales, rotations, spherical harmonics), with
 * the SH stream present only at degree 1 or more.
 */
export function decodeSpzStreams(
  streams: Uint8Array[],
  numPoints: number,
  shDegree: number,
  fractionalBits: number,
): SpzDecodedChannels | null {
  const shDim = dimForDegree(shDegree);
  if (shDim < 0 || numPoints <= 0 || numPoints > 0x7fffffff) return null;
  const blockSizes = [numPoints * 9, numPoints, numPoints * 3, numPoints * 3, numPoints * 4];
  if (shDim > 0) blockSizes.push(numPoints * shDim * 3);
  if (!streams || streams.length !== blockSizes.length) return null;
  let total = 16;
  for (let i = 0; i < blockSizes.length; i++) {
    if (!streams[i] || streams[i].length !== blockSizes[i]) return null;
    total += blockSizes[i];
  }
  const packed = new Uint8Array(total);
  packed[0] = 0x4e;
  packed[1] = 0x47;
  packed[2] = 0x53;
  packed[3] = 0x50;
  const view = new DataView(packed.buffer);
  view.setUint32(4, 3, true);
  view.setUint32(8, numPoints, true);
  packed[12] = shDegree;
  packed[13] = fractionalBits;
  let offset = 16;
  for (const stream of streams) {
    packed.set(stream, offset);
    offset += stream.length;
  }
  return decodeSpzPacked(packed);
}
