/**
 * Bake v2.1 compressed format — standalone Phase 2A/2B unit.
 *
 * Design source: kalokagathia-pro/expanded-ruler/
 * gemini-upgrade-design-4areas-full.md, area 2 (esp. 2.3.3
 * compression spec and the preregistered gate 2 in 2.5).
 * Record: kalokagathia-pro/BAKE_V21_PHASE2AB_RECORD.md.
 *
 * Position in the family: v2.1 is NOT a new format family. It
 * is the v2 manifest (statecache-manifest-v2, version 2) plus
 * an OPTIONAL `encoding` block and `formatVersion: "2.1"`.
 * - A manifest WITHOUT `encoding` is a plain v2 file and must
 *   be read by the v2 reader (lib/gpgpuStateCacheV2.ts),
 *   bit-exact, exactly as before. This module refuses to
 *   decode it as v2.1 and says so (parseBakeV21Manifest
 *   returns kind 'v2-legacy').
 * - A manifest WITH `encoding` stores COMPRESSED frame bytes.
 *   Its frameHashes are FNV-1a over the compressed stored
 *   bytes (the hash domain is the stored frame, the same
 *   discipline v2 uses for validCount thinning). Decoding is
 *   LOSSY by design; the accuracy budget is gate 2 of the
 *   design (see BAKE_V21_GATE2 below), never bit-exactness.
 *
 * codecVersion 2 (candidate 34 formal integration, plan A
 * as amended; commander decision 2026-12-09): within the
 * SAME formatVersion "2.1" envelope, encoding.codecVersion
 * 2 stores the position and velocity channel blocks of
 * each frame as frame-to-frame delta SEGMENTS
 * (lib/gpgpuStateCacheV21Delta.ts) instead of absolute u16
 * words. The delta is taken over the quantized integers
 * themselves, so it adds ZERO error on top of the codec
 * version 1 quantization: a version 2 frame decodes to
 * exactly the floats its version 1 twin decodes to. The
 * specification lives in the codecVersion VALUE on purpose:
 * a version 1 reader refuses version 2 manifests by name
 * ("unknown codecVersion"), never silently misreads them.
 * Version 2 frames are variable-length and self-delimiting
 * per segment; `bytesPerParticle` keeps its version 1
 * meaning (the absolute-layout bytes per particle of the
 * channel composition) and is NOT the stored frame size.
 * Delta coding requires cross-frame index correspondence,
 * so version 2 is restricted to ordering 'id_preserved'
 * and position 'aabb-u16x3'. KEY discipline: frame 0 and
 * every BAKE_V21_DELTA_KEY_INTERVAL_FRAMES-th frame carry
 * a KEY position segment, so a cold random access decodes
 * at most one interval of integer chain.
 *
 * validCount thinning (v2 A-5) composes unchanged: every
 * channel stores only the leading `validCount ?? count`
 * particles, and decode restores count-wide arrays with the
 * v2 parked-tail convention (positions (0,-99999,0),
 * velocities / scalar columns zero, orientations identity).
 * The tail is convention, not recovered data — same wording
 * as v2.
 *
 * Time activity (4D unit 1, 2026-12-10): a bake MAY carry
 * per-element activity intervals — the frames in which each
 * stored element is alive — as an opt-in extra chunk
 * (lib/bakeV21Chunks.ts, chunk kind 1) declared in the
 * manifest's `activity` field. The form is an interval
 * list: each stored element owns zero or more half-open
 * frame intervals [t0, t1), so slot reuse (parked -> born
 * -> dead -> reborn, lib/gpgpuSpawnAllocator.ts) is
 * represented exactly. Intervals index the STORED elements
 * (the validCount prefix) in stored order, so the grant
 * requires ordering 'id_preserved'; morton_sorted destroys
 * the cross-frame index correspondence the intervals speak
 * about and is refused. A bake WITHOUT the declaration has
 * no activity info and every element is treated as always
 * active — the pre-4D behaviour, unchanged. The transition
 * width is 0 (hard cut): activity is pure set membership,
 * there is no fade carrier in the supply chain. Applying
 * the mask at playback is a separate unit; this module
 * only assembles / declares / derives the data.
 *
 * Channel budget (per stored particle per frame):
 *   position    aabb-u16x3          6 B
 *   orientation smallest-three-u48  6 B  (DEFAULT; u32 = 4 B
 *                                        size-priority option,
 *                                        absent if no channel)
 *   velocity    f16x3               6 B  (absent if omitted)
 *   scalar      u16-normalized or f16, 2 B each
 * Full profile (orientation + velocity + 1 scalar) = 20 B
 * with the default u48 orientation (18 B with u32), vs 44 B
 * in v2. Frame payload layout is channel-block order
 * (all positions, then all orientations, then all
 * velocities, then scalar columns in declaration order) —
 * the same block order as v2, so channel-selective reads
 * stay trivial. Bytes are little-endian, unpadded inside a
 * frame; a frame's byte length is bytesPerParticle * stored,
 * which is even; chunk-level 4-byte alignment is a Phase 2C
 * (OPFS chunk) concern and is padded BETWEEN frames there,
 * never inside a frame.
 *
 * Ordering (design 2.3.3 constraint, mandatory in manifest):
 *   ordering: 'id_preserved' | 'morton_sorted'
 * - id_preserved: stored index i is particle id i in every
 *   frame. Retimer per-index interpolation (linear position /
 *   velocity, slerp orientation, as in v2 sampleStateCacheV2)
 *   remains valid.
 * - morton_sorted: EACH FRAME is independently reordered by
 *   the 30-bit Morton code of its quantized positions.
 *   Cross-frame index correspondence is destroyed, so
 *   per-index Retimer interpolation is INVALID. Manifests
 *   with ordering 'morton_sorted' MUST declare
 *   interpolation 'nearest'; this module refuses the
 *   combination morton_sorted + linear at assemble and at
 *   parse time. Trails and any id-keyed attribute semantics
 *   are likewise invalid under morton_sorted.
 *
 * Reserved profiles (declared in the design, NOT implemented;
 * a manifest naming one is refused, never silently
 * reinterpreted): position 'f32x3', velocity 'vmax-i16x3'.
 * The design's pos_24bit slot was implemented later as
 * position 'aabb-u21x3-packed' (21 bit x 3 + valid flag,
 * 8 B per particle; valid-flag convention 案A, decided
 * 2026-11-29 — see the codec section below).
 *
 * MEASURED FINDING + DECISION (Phase 2B; commander decision
 * 2026-11-28, chat 2c38f08f): the design's orientation
 * accuracy claim (~0.0007 rad max, gate line 0.001 rad) does
 * NOT hold for the 32-bit smallest-three profile under the
 * rotation-angle definition 2*acos(|dot|): measured over
 * 100k uniform random quaternions, max 0.002539 rad / mean
 * 0.001446 rad. The claim conflated the quaternion
 * half-angle with the rotation angle (a correction note has
 * been added to the design document itself).
 *
 * DECISION (案1): the gate line is NOT moved. The 48-bit
 * smallest-three profile (2-bit index + 3 x 15-bit
 * components; measured max 0.0000825 rad) is the DEFAULT for
 * oriented bakes. The 32-bit profile remains available as an
 * optional SIZE-PRIORITY profile only: it does not meet the
 * gate 2 line, and every manifest written with it states
 * that in its encoding block (measuredMaxAngleErrorRad +
 * meetsGate2Line: false) so it can never be mistaken for
 * the gate-compliant default.
 */

import {
  bakeV21DeltaSegmentByteLength,
  bakeV21DeltaSegmentIsKey,
  decodeBakeV21DeltaSegment,
  encodeBakeV21DeltaSegment,
} from './gpgpuStateCacheV21Delta';

export const BAKE_FORMAT_VERSION_V21 = '2.1' as const;
export const BAKE_V21_CODEC_VERSION = 1 as const;
/** codecVersion 2: position / velocity blocks stored as
 *  frame-to-frame delta segments (see the header note).
 *  Written only when assembleBakeV21 is asked for
 *  frameCoding 'delta'; readers of this module handle both
 *  versions, version 1 readers refuse version 2 by name. */
export const BAKE_V21_CODEC_VERSION_DELTA = 2 as const;
/** KEY interval (frames) for codecVersion 2 delta chains:
 *  frame 0 and every interval-th frame are KEY, aligned
 *  with the chunk length of the file form (60). */
export const BAKE_V21_DELTA_KEY_INTERVAL_FRAMES = 60 as const;
/** Measured max rotation-angle error, 100k uniform random
 *  quaternions, Phase 2B (scripts/gate2-result.json). */
export const BAKE_V21_QUAT_U32_MEASURED_MAX_ANGLE_ERROR_RAD = 0.0025385890984914285;
export const BAKE_V21_QUAT_U48_MEASURED_MAX_ANGLE_ERROR_RAD = 0.00008246141582827246;

/** Preregistered accuracy lines, design 2.5 gate 2. The
 *  position line is read as the max ABSOLUTE COMPONENT error
 *  (L-infinity over axes), which is the quantity per-axis
 *  AABB quantization bounds: per axis, rounding to nearest
 *  gives |err| <= 0.5 * extent_axis / 65535 <=
 *  0.5 * max_extent / 65535. The Euclidean norm is reported
 *  in verification as a reference value only. */
export const BAKE_V21_GATE2 = {
  positionMaxComponentErrorFactor: 0.501,
  orientationMaxAngleErrorRad: 0.001,
  /** Applies on the f16 normal domain |v| >= 2^-14 (the
   *  smallest f16 normal). Below that, f16 is subnormal and
   *  relative error is not bounded by the format; such
   *  velocities decode with absolute error <= 2^-25. */
  velocityMaxRelativeError: 1e-3,
  velocityRelativeErrorDomainMin: 2 ** -14,
} as const;

export type BakeV21Ordering = 'id_preserved' | 'morton_sorted';
export type BakeV21ScalarKind = 'u16-normalized' | 'f16';

export interface BakeV21FrameTableEntry {
  /** Per-frame quantization bounds (stored particles only). */
  aabbMin: [number, number, number];
  aabbMax: [number, number, number];
  /** Per scalar channel [min, max] for u16-normalized
   *  channels, in attribute declaration order. Empty when
   *  no u16-normalized scalar is declared. */
  scalarRanges: [number, number][];
}

export interface BakeV21Encoding {
  codecVersion: typeof BAKE_V21_CODEC_VERSION | typeof BAKE_V21_CODEC_VERSION_DELTA;
  endian: 'little';
  ordering: BakeV21Ordering;
  position:
    | { kind: 'aabb-u16x3'; bits: 16 }
    | { kind: 'aabb-u21x3-packed'; bits: 21 };
  orientation:
    | {
        kind: 'smallest-three-u32'; componentBits: 10;
        /** Size-priority profile: measured max angle error.
         *  This profile does NOT meet the gate 2 line. */
        measuredMaxAngleErrorRad: typeof BAKE_V21_QUAT_U32_MEASURED_MAX_ANGLE_ERROR_RAD;
        meetsGate2Line: false;
      }
    | {
        kind: 'smallest-three-u48'; componentBits: 15;
        measuredMaxAngleErrorRad: typeof BAKE_V21_QUAT_U48_MEASURED_MAX_ANGLE_ERROR_RAD;
        meetsGate2Line: true;
      }
    | null;
  velocity: { kind: 'f16x3' } | null;
  scalars: { name: string; kind: BakeV21ScalarKind }[];
  bytesPerParticle: number;
  frameTable: BakeV21FrameTableEntry[];
  /** Opt-in event KEY declaration (#283, U1): the frames
   *  the caller declared as event KEYs, in ascending frame
   *  order. Present only on codecVersion 2 bakes assembled
   *  with an explicit event plan (an empty array is a
   *  confirmed empty plan). Absent = no plan was given.
   *  Decoders do not depend on this declaration: segments
   *  carry their own KEY marks. */
  eventKeys?: BakeV21EventKeyDeclaration[];
}

/** Manifest declaration of the optional activity chunk
 *  (4D unit 1). `elementCount` is the stored element count
 *  the interval lists index (validCount ?? count);
 *  `intervalCount` is the total number of intervals over
 *  all elements. The chunk reader cross-checks both against
 *  the chunk's own payload counts, so a declaration that
 *  disagrees with the chunk is refused, never reinterpreted. */
export interface BakeV21ActivityDeclaration {
  kind: 'interval-list';
  elementCount: number;
  intervalCount: number;
}

/** Normalized activity data: per stored element, its
 *  half-open frame intervals [t0, t1), sorted by t0 and
 *  merged (no overlaps, no touching neighbours). This is
 *  the shape assembleBakeV21 returns when activity is
 *  granted and the shape the activity chunk reader returns. */
export interface BakeV21ActivitySpec {
  intervals: [number, number][][];
  intervalCount: number;
}

/** Reason for an event KEY (#283, U1). v1 defines exactly
 *  one: the frame at which a correspondence break — a
 *  change that invalidates the stored index <-> particle
 *  identity correspondence, or the meaning of earlier
 *  references — first takes effect becomes a decode
 *  restart point (a KEY frame). Event KEYs are a matter
 *  of capacity and random-access granularity, never of
 *  correctness: the delta coding is a lossless value
 *  difference either way. */
export type BakeV21EventKeyReason = 'correspondence-break';

/** One declared event KEY: a frame index in the bake and
 *  its reason. The plan is normalized by assembleBakeV21
 *  (ascending frame order, duplicates folded). */
export interface BakeV21EventKeyDeclaration {
  frame: number;
  reason: BakeV21EventKeyReason;
}

export interface BakeV21Manifest {
  format: 'statecache-manifest-v2';
  version: 2;
  formatVersion: typeof BAKE_FORMAT_VERSION_V21;
  fps: number;
  count: number;
  validCount?: number;
  texSize: number;
  frameCount: number;
  startFrame: number;
  loop: boolean;
  interpolation: 'linear' | 'nearest' | 'hermite';
  coordinates: { up: string; unit: string };
  attributes: { name: string; components: 1; source: string }[];
  orientation: { encoding: 'smallest-three-u32' | 'smallest-three-u48' } | null;
  provenance: {
    settingsHash: string;
    seed: number;
    generator: string;
    generatorVersion: string;
  };
  encoding: BakeV21Encoding;
  /** FNV-1a over each frame's compressed stored bytes. */
  frameHashes: string[];
  /** Opt-in time-activity declaration (4D unit 1). Absent
   *  = no activity info (every element always active). The
   *  interval data itself lives in the activity chunk
   *  (lib/bakeV21Chunks.ts), never in the manifest. */
  activity?: BakeV21ActivityDeclaration;
}

export interface BakeV21FrameInput {
  /** count x 3 */
  positions: Float32Array;
  /** count x 3 */
  velocities: Float32Array;
  /** Per declared attribute, count x 1. */
  attributes?: Record<string, Float32Array>;
  /** count x 4 (x, y, z, w), normalized. */
  orientations?: Float32Array;
}

export interface BakeV21Decoded {
  manifest: BakeV21Manifest;
  positions: Float32Array[];
  velocities: Float32Array[];
  attrFrames: Float32Array[][];
  orientations: Float32Array[] | null;
}

export type BakeV21Result =
  | { ok: true; manifest: BakeV21Manifest; binary: ArrayBuffer; activity?: BakeV21ActivitySpec }
  | { ok: false; error: string };

export type BakeV21DecodeResult =
  | { ok: true; decoded: BakeV21Decoded }
  | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/* ---------------- hashing (same FNV-1a as v1/v2) -------- */

export function fnv1aBytes(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return ('0000000' + (h >>> 0).toString(16)).slice(-8);
}

/* ---------------- float16 -------------------------------- */

const f32View = new DataView(new ArrayBuffer(4));

/** float32 -> IEEE 754 binary16 bits. Round-to-nearest-even.
 *  Overflow saturates to Inf (same as GPU f16 conversion);
 *  NaN stays NaN. */
export function float32ToFloat16Bits(value: number): number {
  f32View.setFloat32(0, value);
  const x = f32View.getUint32(0);
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 112; // rebiased for half
  const frac = x & 0x7fffff;
  if (((x >>> 23) & 0xff) === 0xff) {
    // Inf / NaN
    return sign | 0x7c00 | (frac !== 0 ? 0x0200 : 0);
  }
  if (exp >= 31) return sign | 0x7c00; // overflow -> Inf
  if (exp <= 0) {
    // Subnormal half or zero.
    if (exp < -10) return sign; // underflow to zero
    const m = frac | 0x800000;
    const shift = 14 - exp;
    let half = m >> shift;
    const rem = m & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    if (rem > halfway || (rem === halfway && (half & 1) === 1)) half += 1;
    return sign | half;
  }
  let half = (exp << 10) | (frac >> 13);
  const rem = frac & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && (half & 1) === 1)) half += 1;
  return sign | half;
}

/** IEEE 754 binary16 bits -> float32 (exact). */
export function float16BitsToFloat32(bits: number): number {
  const sign = (bits & 0x8000) !== 0 ? -1 : 1;
  const exp = (bits >>> 10) & 0x1f;
  const frac = bits & 0x3ff;
  if (exp === 0) return sign * frac * 2 ** -24; // subnormal / zero
  if (exp === 31) return frac === 0 ? sign * Infinity : NaN;
  return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}

/* ---------------- position: AABB u16 x3 ------------------- */

export interface EncodedPositions {
  aabbMin: [number, number, number];
  aabbMax: [number, number, number];
  data: Uint16Array; // stored x 3
}

export function encodePositionsAabbU16(
  positions: Float32Array,
  stored: number,
): EncodedPositions {
  const aabbMin: [number, number, number] = [Infinity, Infinity, Infinity];
  const aabbMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < stored; i++) {
    for (let a = 0; a < 3; a++) {
      const v = positions[i * 3 + a];
      if (v < aabbMin[a]) aabbMin[a] = v;
      if (v > aabbMax[a]) aabbMax[a] = v;
    }
  }
  const data = new Uint16Array(stored * 3);
  for (let i = 0; i < stored; i++) {
    for (let a = 0; a < 3; a++) {
      const extent = aabbMax[a] - aabbMin[a];
      const t = extent > 0 ? (positions[i * 3 + a] - aabbMin[a]) / extent : 0;
      data[i * 3 + a] = Math.round(Math.min(1, Math.max(0, t)) * 65535);
    }
  }
  return { aabbMin, aabbMax, data };
}

export function decodePositionsAabbU16(
  enc: EncodedPositions,
  stored: number,
): Float32Array {
  const out = new Float32Array(stored * 3);
  for (let i = 0; i < stored; i++) {
    for (let a = 0; a < 3; a++) {
      const extent = enc.aabbMax[a] - enc.aabbMin[a];
      out[i * 3 + a] = enc.aabbMin[a] + (enc.data[i * 3 + a] / 65535) * extent;
    }
  }
  return out;
}

/* -------- pos_u21_packed (21 bit x 3 + valid flag) --------
 * The concrete form of the reserved pos_24bit slot: 8 B per
 * particle as vec2<u32>. Bit layout (detail spec section
 * 2.1): w0 = x(21) | y_low(11) << 21; w1 = y_high(10) |
 * z(21) << 10 | valid << 31.
 *
 * Valid-flag convention (DECISION 2026-11-29, 案A): the
 * flag is a copy of the validCount prefix — every stored
 * particle carries flag 1, because the stored region IS the
 * prefix. A stored particle with flag 0 contradicts the
 * manifest's validCount semantics and the frame is refused
 * as corrupt at decode time. The flag never carries subset
 * semantics in this format version. */

export const BAKE_V21_U21_LEVELS = 2097151; // 2^21 - 1

export interface EncodedPositionsU21 {
  aabbMin: [number, number, number];
  aabbMax: [number, number, number];
  /** stored x 2 u32 words (vec2<u32> per particle). */
  words: Uint32Array;
}

export function encodePositionsU21(
  positions: Float32Array, stored: number, valid?: Uint8Array,
): EncodedPositionsU21 {
  const base = encodePositionsAabbU16(positions, stored); // reuse AABB computation
  const { aabbMin, aabbMax } = base;
  const words = new Uint32Array(stored * 2);
  for (let i = 0; i < stored; i++) {
    const q = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      const extent = aabbMax[a] - aabbMin[a];
      const t = extent > 0 ? (positions[i * 3 + a] - aabbMin[a]) / extent : 0;
      q[a] = Math.round(Math.min(1, Math.max(0, t)) * BAKE_V21_U21_LEVELS);
    }
    const flag = valid ? (valid[i] ? 1 : 0) : 1;
    words[i * 2] = (q[0] | ((q[1] & 0x7ff) << 21)) >>> 0;
    words[i * 2 + 1] = (((q[1] >> 11) & 0x3ff) | (q[2] << 10) | (flag << 31)) >>> 0;
  }
  return { aabbMin, aabbMax, words };
}

export function decodePositionsU21(
  enc: EncodedPositionsU21, stored: number,
): { positions: Float32Array; valid: Uint8Array } {
  const positions = new Float32Array(stored * 3);
  const valid = new Uint8Array(stored);
  for (let i = 0; i < stored; i++) {
    const w0 = enc.words[i * 2];
    const w1 = enc.words[i * 2 + 1];
    const qx = w0 & 0x1fffff;
    const qy = ((w0 >>> 21) & 0x7ff) | ((w1 & 0x3ff) << 11);
    const qz = (w1 >>> 10) & 0x1fffff;
    const q = [qx, qy, qz];
    for (let a = 0; a < 3; a++) {
      const extent = enc.aabbMax[a] - enc.aabbMin[a];
      positions[i * 3 + a] = enc.aabbMin[a] + (q[a] / BAKE_V21_U21_LEVELS) * extent;
    }
    valid[i] = (w1 >>> 31) & 1;
  }
  return { positions, valid };
}

/* ---------------- orientation: Smallest-Three u32 -------- */

const SQRT1_2 = Math.SQRT1_2; // 0.7071067811865476

function packSmallestThreeComponent(c: number, bits = 10): number {
  const levels = (1 << bits) - 1;
  const t = (c + SQRT1_2) / (2 * SQRT1_2);
  return Math.round(Math.min(1, Math.max(0, t)) * levels);
}
function unpackSmallestThreeComponent(u: number, bits = 10): number {
  const levels = (1 << bits) - 1;
  return (u / levels) * 2 * SQRT1_2 - SQRT1_2;
}

function reconstructQuat(
  maxIndex: number,
  others: [number, number, number],
): [number, number, number, number] {
  const q: [number, number, number, number] = [0, 0, 0, 0];
  let sum = 0;
  let k = 0;
  for (let i = 0; i < 4; i++) {
    if (i === maxIndex) continue;
    q[i] = others[k++];
    sum += q[i] * q[i];
  }
  q[maxIndex] = Math.sqrt(Math.max(0, 1 - sum));
  return q;
}

/**
 * Encode a normalized quaternion (x, y, z, w) into u32.
 *
 * Bit layout follows the detail spec (commander ruling
 * 2026-11-29): the largest-component index sits at the TOP
 * bits, and the three stored components run a, b, c from
 * high to low:
 *   bits [30..31] = index of the largest-|component| (made
 *                   positive by negating the whole quaternion
 *                   when needed)
 *   bits [20..29] = a, bits [10..19] = b, bits [0..9] = c,
 *                   each mapped from [-sqrt(1/2), +sqrt(1/2)]
 *                   to [0, 1023].
 * The 48-bit profile applies the same principle at 15 bits
 * per component: spare bit [47] = 0, index at bits [45..46],
 * a at [30..44], b at [15..29], c at [0..14].
 *
 * The encoder searches the 3^3 neighbourhood of the rounded
 * codes and keeps the candidate with the largest dot product
 * against the source. This is a plain encoder-side
 * optimisation (the bit format is unchanged) and brings the
 * worst-case angle error well under the naive-rounding bound
 * (sqrt(3) * step/2), which by itself could exceed the
 * 0.001 rad gate line.
 */
function encodeSmallestThreeBits(
  bits: number,
  x0: number, y0: number, z0: number, w0: number,
): number {
  const maxCode = (1 << bits) - 1;
  let q: [number, number, number, number] = [x0, y0, z0, w0];
  let maxIndex = 0;
  for (let i = 1; i < 4; i++) if (Math.abs(q[i]) > Math.abs(q[maxIndex])) maxIndex = i;
  if (q[maxIndex] < 0) q = [-q[0], -q[1], -q[2], -q[3]];
  const others: number[] = [];
  for (let i = 0; i < 4; i++) if (i !== maxIndex) others.push(q[i]);
  const base = others.map((c) => packSmallestThreeComponent(c, bits));
  let best: [number, number, number] = [base[0], base[1], base[2]];
  let bestDot = -Infinity;
  for (let da = -1; da <= 1; da++) {
    for (let db = -1; db <= 1; db++) {
      for (let dc = -1; dc <= 1; dc++) {
        const cand: [number, number, number] = [
          Math.min(maxCode, Math.max(0, base[0] + da)),
          Math.min(maxCode, Math.max(0, base[1] + db)),
          Math.min(maxCode, Math.max(0, base[2] + dc)),
        ];
        const rec = reconstructQuat(maxIndex, [
          unpackSmallestThreeComponent(cand[0], bits),
          unpackSmallestThreeComponent(cand[1], bits),
          unpackSmallestThreeComponent(cand[2], bits),
        ]);
        const dot = rec[0] * q[0] + rec[1] * q[1] + rec[2] * q[2] + rec[3] * q[3];
        if (dot > bestDot) { bestDot = dot; best = cand; }
      }
    }
  }
  // Layout (detail-spec principle): index at the top
  // (bits [3*bits .. 3*bits+1]), then a, b, c descending:
  // a at [2*bits], b at [bits], c at [0]. For bits=15 the
  // value uses 47 bits, which a JS number holds exactly
  // (< 2^53); serialisation writes it as three little-endian
  // u16 words with the top spare bit zero.
  return maxIndex * 2 ** (3 * bits) + best[0] * 2 ** (2 * bits) + best[1] * 2 ** bits + best[2];
}

export function encodeQuatSmallestThree(
  x0: number, y0: number, z0: number, w0: number,
): number {
  return encodeSmallestThreeBits(10, x0, y0, z0, w0);
}

/** 48-bit high-precision profile (the default): spare bit
 *  [47] = 0, index at bits [45..46], then 3 x 15-bit
 *  components a [30..44], b [15..29], c [0..14] — the
 *  detail-spec layout principle applied at 15 bits. */
export function encodeQuatSmallestThree48(
  x0: number, y0: number, z0: number, w0: number,
): number {
  return encodeSmallestThreeBits(15, x0, y0, z0, w0);
}

function decodeSmallestThreeBits(
  bits: number, packed: number,
): [number, number, number, number] {
  const maxCode = (1 << bits) - 1;
  const maxIndex = Math.floor(packed / 2 ** (3 * bits)) % 4;
  const c0 = Math.floor(packed / 2 ** (2 * bits)) % (maxCode + 1);
  const c1 = Math.floor(packed / 2 ** bits) % (maxCode + 1);
  const c2 = packed % (maxCode + 1);
  return reconstructQuat(maxIndex, [
    unpackSmallestThreeComponent(c0, bits),
    unpackSmallestThreeComponent(c1, bits),
    unpackSmallestThreeComponent(c2, bits),
  ]);
}

export function decodeQuatSmallestThree(
  packed: number,
): [number, number, number, number] {
  return decodeSmallestThreeBits(10, packed);
}

export function decodeQuatSmallestThree48(
  packed: number,
): [number, number, number, number] {
  return decodeSmallestThreeBits(15, packed);
}

/** Angle between two unit quaternions, 2*acos(|dot|), rad. */
export function quatAngleBetween(
  a: readonly number[], b: readonly number[],
): number {
  const dot = Math.min(1, Math.abs(
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3],
  ));
  return 2 * Math.acos(dot);
}

/* ---------------- Morton ordering ------------------------- */

/** 30-bit Morton code from the top 10 bits of each quantized
 *  axis (design 2.3.3). */
export function morton30FromQuantized(qx: number, qy: number, qz: number): number {
  const spread = (v: number): number => {
    let x = v & 0x3ff;
    x = (x | (x << 16)) & 0x030000ff;
    x = (x | (x << 8)) & 0x0300f00f;
    x = (x | (x << 4)) & 0x030c30c3;
    x = (x | (x << 2)) & 0x09249249;
    return x;
  };
  return (spread(qx >> 6) | (spread(qy >> 6) << 1) | (spread(qz >> 6) << 2)) >>> 0;
}

/** Permutation that sorts stored particles by Morton code of
 *  their quantized positions (stable for equal codes). */
export function mortonSortPermutation(encPos: EncodedPositions, stored: number): Uint32Array {
  const codes = new Uint32Array(stored);
  for (let i = 0; i < stored; i++) {
    codes[i] = morton30FromQuantized(
      encPos.data[i * 3], encPos.data[i * 3 + 1], encPos.data[i * 3 + 2],
    );
  }
  const perm = new Uint32Array(stored);
  for (let i = 0; i < stored; i++) perm[i] = i;
  perm.sort((a, b) => (codes[a] - codes[b]) || (a - b));
  return perm;
}

/* ---------------- assemble / parse / decode --------------- */

export type BakeV21OrientationProfile = 'smallest-three-u32' | 'smallest-three-u48';

export function bakeV21OrientationBytes(profile: BakeV21OrientationProfile | null | undefined): number {
  if (profile === 'smallest-three-u32') return 4;
  if (profile === 'smallest-three-u48') return 6;
  return 0;
}

export type BakeV21PositionProfile = 'aabb-u16x3' | 'aabb-u21x3-packed';

export function bakeV21PositionBytes(profile: BakeV21PositionProfile | undefined): number {
  return profile === 'aabb-u21x3-packed' ? 8 : 6;
}

export function bakeV21BytesPerParticle(args: {
  orientationBytes: number;
  includeVelocity: boolean;
  scalarCount: number;
  positionBytes?: number;
}): number {
  return (args.positionBytes ?? 6) + args.orientationBytes
    + (args.includeVelocity ? 6 : 0) + 2 * args.scalarCount;
}

/**
 * Validate and normalize caller-supplied activity
 * intervals for a bake of `frameCount` frames: one list per
 * stored element, each interval integer [t0, t1) with
 * 0 <= t0 < t1 <= frameCount. Normalization sorts by t0
 * and merges overlapping or touching intervals, so the
 * stored form is canonical (the chunk reader relies on
 * per-element lists being sorted and disjoint). Anything
 * malformed is refused with its reason — never repaired
 * silently beyond the sort/merge canonicalization.
 */
export function normalizeBakeV21ActivityIntervals(
  raw: readonly (readonly (readonly [number, number])[])[],
  frameCount: number,
): { ok: true; activity: BakeV21ActivitySpec } | { ok: false; error: string } {
  const intervals: [number, number][][] = [];
  let intervalCount = 0;
  for (let e = 0; e < raw.length; e++) {
    const list = raw[e];
    if (!Array.isArray(list)) {
      return { ok: false, error: `活性区間: 要素 ${e} の区間リストが配列ではありません。` };
    }
    const cleaned: [number, number][] = [];
    for (const iv of list) {
      const t0 = iv?.[0];
      const t1 = iv?.[1];
      if (!Number.isInteger(t0) || !Number.isInteger(t1)
        || (t0 as number) < 0 || (t1 as number) > frameCount || (t0 as number) >= (t1 as number)) {
        return { ok: false, error: `活性区間: 要素 ${e} の区間 [${String(t0)}, ${String(t1)}) が不正です（0 <= t0 < t1 <= ${frameCount} の整数が必要です）。` };
      }
      cleaned.push([t0 as number, t1 as number]);
    }
    cleaned.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    const merged: [number, number][] = [];
    for (const [t0, t1] of cleaned) {
      const last = merged[merged.length - 1];
      if (last && t0 <= last[1]) {
        if (t1 > last[1]) last[1] = t1;
      } else {
        merged.push([t0, t1]);
      }
    }
    intervals.push(merged);
    intervalCount += merged.length;
  }
  return { ok: true, activity: { intervals, intervalCount } };
}

/**
 * Derive activity intervals from assembled-frame inputs by
 * the sim's own parked predicate: an element is active in
 * frame f iff its position is not the parked sentinel
 * (0, -99999, 0) — the exact vec3 the position passes write
 * for parked particles (lib/webgpuCompute.ts). The age
 * channel cannot witness aliveness (a parked particle's
 * age is FROZEN — the kill/pin segments write it back
 * unchanged), so the position is the authority; age-column
 * discontinuities (a birth resets age) only corroborate
 * the boundaries this returns. Maximal runs of active
 * frames become the element's intervals. Only the stored
 * prefix (first `stored` elements) is read; frames are the
 * count-wide assemble inputs (positions xyz per element).
 */
export function deriveBakeV21ActivityIntervals(
  frames: BakeV21FrameInput[], stored: number,
): BakeV21ActivitySpec {
  const intervals: [number, number][][] = [];
  for (let e = 0; e < stored; e++) intervals.push([]);
  for (let f = 0; f < frames.length; f++) {
    const pos = frames[f].positions;
    for (let e = 0; e < stored; e++) {
      const parked = pos[e * 3] === PARKED[0]
        && pos[e * 3 + 1] === PARKED[1]
        && pos[e * 3 + 2] === PARKED[2];
      if (parked) continue;
      const list = intervals[e];
      const last = list[list.length - 1];
      if (last && last[1] === f) last[1] = f + 1;
      else list.push([f, f + 1]);
    }
  }
  let intervalCount = 0;
  for (const list of intervals) intervalCount += list.length;
  return { intervals, intervalCount };
}

export function assembleBakeV21(args: {
  fps: number;
  texSize: number;
  frames: BakeV21FrameInput[];
  attributeDecls?: { name: string; components: 1; source: string }[];
  scalarKinds?: Record<string, BakeV21ScalarKind>;
  orientationProfile?: BakeV21OrientationProfile;
  positionProfile?: BakeV21PositionProfile;
  includeVelocity?: boolean;
  ordering?: BakeV21Ordering;
  provenance: BakeV21Manifest['provenance'];
  validCount?: number;
  startFrame?: number;
  loop?: boolean;
  interpolation?: 'linear' | 'nearest' | 'hermite';
  /** Frame storage coding. 'absolute' (default) writes
   *  codecVersion 1, exactly as before. 'delta' writes
   *  codecVersion 2: the assembled absolute frames are
   *  transformed, channel block by channel block, into
   *  delta segments over the quantized integers (zero
   *  added error; see the header note). Requires ordering
   *  'id_preserved' and position 'aabb-u16x3'. */
  frameCoding?: 'absolute' | 'delta';
  /** KEY interval for frameCoding 'delta' (default
   *  BAKE_V21_DELTA_KEY_INTERVAL_FRAMES). */
  deltaKeyInterval?: number;
  /** Event KEY plan (#283, U1): frames declared as event
   *  KEYs by the layer that made the change (see
   *  BakeV21EventKeyReason). Accepted only with
   *  frameCoding 'delta'; naming it with 'absolute' (or
   *  omitting frameCoding) is refused, never silently
   *  dropped. An empty array is a confirmed empty plan,
   *  distinct from omitting the plan. Event KEYs join the
   *  periodic KEYs as a union and do NOT restart the
   *  periodic schedule. Absent = exactly the pre-#283
   *  bake. */
  eventKeyFrames?: readonly BakeV21EventKeyDeclaration[];
  /** Opt-in activity intervals (4D unit 1): one interval
   *  list per STORED element, in stored order. Granted only
   *  for ordering 'id_preserved' (see the module header).
   *  Absent = no activity info, exactly the pre-4D bake. */
  activityIntervals?: readonly (readonly (readonly [number, number])[])[];
}): BakeV21Result {
  const attributeDecls = args.attributeDecls ?? [];
  const ordering = args.ordering ?? 'id_preserved';
  const includeVelocity = args.includeVelocity ?? true;
  const interpolation = args.interpolation ?? 'linear';
  if (ordering === 'morton_sorted' && interpolation !== 'nearest') {
    return fail('ordering "morton_sorted" ではフレーム間の粒子対応が壊れるため、interpolation は "nearest" が必須です。"linear"／"hermite" との組み合わせは受理しません。');
  }
  if (interpolation === 'hermite' && includeVelocity === false) {
    return fail('interpolation "hermite" は速度チャンネルを接線に使うため、速度なし（includeVelocity: false）では受理しません。');
  }
  const frameCoding = args.frameCoding ?? 'absolute';
  const deltaKeyInterval = args.deltaKeyInterval ?? BAKE_V21_DELTA_KEY_INTERVAL_FRAMES;
  if (frameCoding === 'delta') {
    if (ordering !== 'id_preserved') {
      return fail('frameCoding "delta" はフレーム間の粒子対応が前提のため、ordering "id_preserved" でのみ受理します。"morton_sorted" では対応が壊れるため差分符号化はしません。');
    }
    if ((args.positionProfile ?? 'aabb-u16x3') !== 'aabb-u16x3') {
      return fail('frameCoding "delta" は位置プロファイル "aabb-u16x3" でのみ受理します（u21 パック形式は差分対象外です）。');
    }
    if (!Number.isInteger(deltaKeyInterval) || deltaKeyInterval < 1) {
      return fail(`deltaKeyInterval は 1 以上の整数が必要です（${String(args.deltaKeyInterval)}）。`);
    }
  }
  // Event KEY plan (#283, U1): validated and normalized
  // here, applied as a union with the periodic KEYs in
  // the codecVersion 2 transform below. The encoder never
  // infers events from the frame values; the plan comes
  // from the layer that made the change.
  let eventKeys: BakeV21EventKeyDeclaration[] | undefined;
  if (args.eventKeyFrames !== undefined) {
    if (frameCoding !== 'delta') {
      return fail('eventKeyFrames は frameCoding "delta" でのみ受理します。版1では事象 KEY を書かないため、同時指定は黙って捨てず拒否します。');
    }
    if (!Array.isArray(args.eventKeyFrames)) {
      return fail('eventKeyFrames は { frame, reason } の配列が必要です。');
    }
    const byFrame = new Map<number, BakeV21EventKeyReason>();
    for (const entry of args.eventKeyFrames) {
      const frame = (entry as { frame?: unknown } | null)?.frame;
      const reason = (entry as { reason?: unknown } | null)?.reason;
      if (!Number.isInteger(frame) || (frame as number) < 0
        || (frame as number) >= args.frames.length) {
        return fail(`eventKeyFrames の frame は 0..${args.frames.length - 1} の整数が必要です（${String(frame)}）。`);
      }
      if (reason !== 'correspondence-break') {
        return fail(`eventKeyFrames の reason は "correspondence-break" のみ受理します（${String(reason)}）。`);
      }
      const prevReason = byFrame.get(frame as number);
      if (prevReason !== undefined && prevReason !== reason) {
        return fail(`eventKeyFrames の frame ${String(frame)} に異なる reason が重なっています。`);
      }
      byFrame.set(frame as number, reason as BakeV21EventKeyReason);
    }
    eventKeys = [...byFrame.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([frame, reason]) => ({ frame, reason }));
  }
  const eventKeySet = new Set((eventKeys ?? []).map((e) => e.frame));
  if (!Number.isFinite(args.fps) || args.fps <= 0) return fail('fps は 0 より大きい数値が必要です。');
  if (!Number.isInteger(args.texSize) || args.texSize <= 0) return fail('texSize は 1 以上の整数が必要です。');
  const count = args.texSize * args.texSize;
  let stored = count;
  if (args.validCount !== undefined) {
    if (!Number.isInteger(args.validCount) || args.validCount < 1 || args.validCount > count) {
      return fail(`validCount は 1..${count} の整数が必要です（${String(args.validCount)}）。`);
    }
    stored = args.validCount;
  }
  if (args.frames.length === 0) return fail('フレームがありません。');
  let activity: BakeV21ActivitySpec | undefined;
  if (args.activityIntervals !== undefined) {
    if (ordering === 'morton_sorted') {
      return fail('活性情報は ordering "morton_sorted" のベイクには付けられません（フレーム間の index 対応が壊れるため、区間が要素について語れません）。');
    }
    if (args.activityIntervals.length !== stored) {
      return fail(`活性区間の要素数 (${args.activityIntervals.length}) が格納要素数 (${stored}) と一致しません。`);
    }
    const normalized = normalizeBakeV21ActivityIntervals(args.activityIntervals, args.frames.length);
    if (!normalized.ok) return normalized;
    activity = normalized.activity;
  }
  const hasOrientation = args.frames[0].orientations !== undefined;
  const scalars = attributeDecls.map((d) => ({
    name: d.name,
    kind: (args.scalarKinds?.[d.name] ?? 'f16') as BakeV21ScalarKind,
  }));
  // Default is u48 (commander decision 2026-11-28, 案1): the
  // gate 2 line stays where it was registered, and u48 is
  // the profile that meets it. u32 is opt-in size-priority.
  const orientationProfile: BakeV21OrientationProfile = args.orientationProfile ?? 'smallest-three-u48';
  const orientationBytes = hasOrientation ? bakeV21OrientationBytes(orientationProfile) : 0;
  const positionProfile: BakeV21PositionProfile = args.positionProfile ?? 'aabb-u16x3';
  const positionBytes = bakeV21PositionBytes(positionProfile);
  const bytesPerParticle = bakeV21BytesPerParticle({
    orientationBytes, includeVelocity, scalarCount: scalars.length, positionBytes,
  });
  const frameTable: BakeV21FrameTableEntry[] = [];
  const frameHashes: string[] = [];
  const bytes = new Uint8Array(bytesPerParticle * stored * args.frames.length);
  const view = new DataView(bytes.buffer);

  for (let f = 0; f < args.frames.length; f++) {
    const frame = args.frames[f];
    if (frame.positions.length !== count * 3 || frame.velocities.length !== count * 3) {
      return fail(`フレーム ${f} の位置／速度バッファ長が粒子数と一致しません。`);
    }
    if ((frame.orientations !== undefined) !== hasOrientation) {
      return fail(`フレーム ${f} の姿勢チャンネルの有無がフレーム 0 と一致しません。一部フレームだけの姿勢は補完しません。`);
    }
    if (frame.orientations && frame.orientations.length !== count * 4) {
      return fail(`フレーム ${f} の姿勢バッファ長が粒子数と一致しません。`);
    }
    for (const d of attributeDecls) {
      const col = frame.attributes?.[d.name];
      if (!col || col.length !== count) {
        return fail(`フレーム ${f} の属性 "${d.name}" が無いか長さが一致しません。宣言された属性は補完しません。`);
      }
    }
    // Quantize positions first (Morton codes derive from them).
    const encPos = encodePositionsAabbU16(frame.positions, stored);
    const perm = ordering === 'morton_sorted'
      ? mortonSortPermutation(encPos, stored)
      : null;
    const order = (i: number): number => (perm ? perm[i] : i);

    let o = f * bytesPerParticle * stored;
    // Position block.
    if (positionProfile === 'aabb-u21x3-packed') {
      // 案A: stored particles are the validCount prefix, so
      // every stored flag is 1 (encodePositionsU21 default).
      const encU21 = encodePositionsU21(frame.positions, stored);
      for (let s = 0; s < stored; s++) {
        const i = order(s);
        view.setUint32(o, encU21.words[i * 2], true);
        view.setUint32(o + 4, encU21.words[i * 2 + 1], true);
        o += 8;
      }
    } else {
      for (let s = 0; s < stored; s++) {
        const i = order(s);
        for (let a = 0; a < 3; a++) {
          view.setUint16(o, encPos.data[i * 3 + a], true); o += 2;
        }
      }
    }
    // Orientation block.
    if (hasOrientation) {
      for (let s = 0; s < stored; s++) {
        const i = order(s);
        const q = frame.orientations!;
        if (orientationProfile === 'smallest-three-u32') {
          view.setUint32(o, encodeQuatSmallestThree(
            q[i * 4], q[i * 4 + 1], q[i * 4 + 2], q[i * 4 + 3],
          ), true); o += 4;
        } else {
          const packed = encodeQuatSmallestThree48(
            q[i * 4], q[i * 4 + 1], q[i * 4 + 2], q[i * 4 + 3],
          );
          view.setUint16(o, packed % 65536, true);
          view.setUint16(o + 2, Math.floor(packed / 65536) % 65536, true);
          view.setUint16(o + 4, Math.floor(packed / 2 ** 32) % 65536, true);
          o += 6;
        }
      }
    }
    // Velocity block.
    if (includeVelocity) {
      for (let s = 0; s < stored; s++) {
        const i = order(s);
        for (let a = 0; a < 3; a++) {
          view.setUint16(o, float32ToFloat16Bits(frame.velocities[i * 3 + a]), true); o += 2;
        }
      }
    }
    // Scalar blocks, with per-frame ranges for u16 channels.
    const scalarRanges: [number, number][] = [];
    for (let c = 0; c < scalars.length; c++) {
      const col = frame.attributes![scalars[c].name];
      if (scalars[c].kind === 'u16-normalized') {
        let mn = Infinity; let mx = -Infinity;
        for (let s = 0; s < stored; s++) {
          const v = col[order(s)];
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
        scalarRanges.push([mn, mx]);
        for (let s = 0; s < stored; s++) {
          const v = col[order(s)];
          const t = mx > mn ? (v - mn) / (mx - mn) : 0;
          view.setUint16(o, Math.round(Math.min(1, Math.max(0, t)) * 65535), true); o += 2;
        }
      } else {
        for (let s = 0; s < stored; s++) {
          view.setUint16(o, float32ToFloat16Bits(col[order(s)]), true); o += 2;
        }
      }
    }
    frameTable.push({ aabbMin: encPos.aabbMin, aabbMax: encPos.aabbMax, scalarRanges });
    frameHashes.push(fnv1aBytes(bytes.subarray(
      f * bytesPerParticle * stored, (f + 1) * bytesPerParticle * stored,
    )));
  }

  const manifest: BakeV21Manifest = {
    format: 'statecache-manifest-v2',
    version: 2,
    formatVersion: BAKE_FORMAT_VERSION_V21,
    fps: args.fps,
    count,
    ...(stored < count ? { validCount: stored } : {}),
    texSize: args.texSize,
    frameCount: args.frames.length,
    startFrame: args.startFrame ?? 0,
    loop: args.loop ?? true,
    interpolation,
    coordinates: { up: 'y', unit: 'm' },
    attributes: attributeDecls.map((d) => ({ ...d })),
    orientation: hasOrientation ? { encoding: orientationProfile } : null,
    provenance: { ...args.provenance },
    encoding: {
      codecVersion: BAKE_V21_CODEC_VERSION,
      endian: 'little',
      ordering,
      position: positionProfile === 'aabb-u21x3-packed'
        ? { kind: 'aabb-u21x3-packed', bits: 21 }
        : { kind: 'aabb-u16x3', bits: 16 },
      orientation: hasOrientation
        ? (orientationProfile === 'smallest-three-u32'
          ? {
              kind: 'smallest-three-u32', componentBits: 10,
              measuredMaxAngleErrorRad: BAKE_V21_QUAT_U32_MEASURED_MAX_ANGLE_ERROR_RAD,
              meetsGate2Line: false,
            }
          : {
              kind: 'smallest-three-u48', componentBits: 15,
              measuredMaxAngleErrorRad: BAKE_V21_QUAT_U48_MEASURED_MAX_ANGLE_ERROR_RAD,
              meetsGate2Line: true,
            })
        : null,
      velocity: includeVelocity ? { kind: 'f16x3' } : null,
      scalars,
      bytesPerParticle,
      frameTable,
    },
    frameHashes,
    ...(activity ? {
      activity: {
        kind: 'interval-list' as const,
        elementCount: stored,
        intervalCount: activity.intervalCount,
      },
    } : {}),
  };
  if (frameCoding !== 'delta') {
    return {
      ok: true, manifest, binary: bytes.buffer as ArrayBuffer,
      ...(activity ? { activity } : {}),
    };
  }
  // codecVersion 2 transform: the frames above are the
  // absolute (version 1) stored form. Replace each frame's
  // position block and velocity block with delta segments
  // over the quantized integers; orientation and scalar
  // blocks are copied byte-for-byte. Frame hashes are
  // recomputed over the version 2 stored bytes (the hash
  // domain is the stored frame, as in version 1).
  const frameBytesAbs = bytesPerParticle * stored;
  const wordsPerChannel = stored * 3;
  const oriBlockBytes = orientationBytes * stored;
  const velBlockOffset = stored * 6 + oriBlockBytes;
  const tailStart = velBlockOffset + (includeVelocity ? stored * 6 : 0);
  const framesV2: Uint8Array[] = [];
  let prevPosWords: Uint16Array | null = null;
  let prevVelWords: Uint16Array | null = null;
  for (let f = 0; f < args.frames.length; f++) {
    const frameAbs = bytes.subarray(f * frameBytesAbs, (f + 1) * frameBytesAbs);
    const absView = new DataView(frameAbs.buffer, frameAbs.byteOffset, frameAbs.byteLength);
    const posWords = new Uint16Array(wordsPerChannel);
    for (let i = 0; i < wordsPerChannel; i++) posWords[i] = absView.getUint16(i * 2, true);
    // Periodic KEYs and declared event KEYs form a union;
    // an event KEY does not restart the periodic schedule.
    const forceKey = f % deltaKeyInterval === 0 || eventKeySet.has(f);
    const posSeg = encodeBakeV21DeltaSegment(prevPosWords, posWords, forceKey);
    prevPosWords = posWords;
    const frameParts: Uint8Array[] = [posSeg];
    if (oriBlockBytes > 0) {
      frameParts.push(frameAbs.subarray(stored * 6, stored * 6 + oriBlockBytes));
    }
    if (includeVelocity) {
      const velWords = new Uint16Array(wordsPerChannel);
      for (let i = 0; i < wordsPerChannel; i++) {
        velWords[i] = absView.getUint16(velBlockOffset + i * 2, true);
      }
      const velSeg = encodeBakeV21DeltaSegment(prevVelWords, velWords, forceKey);
      prevVelWords = velWords;
      frameParts.push(velSeg);
    }
    if (tailStart < frameBytesAbs) frameParts.push(frameAbs.subarray(tailStart));
    let frameLength = 0;
    for (const p of frameParts) frameLength += p.byteLength;
    const frameV2 = new Uint8Array(frameLength);
    let fo = 0;
    for (const p of frameParts) { frameV2.set(p, fo); fo += p.byteLength; }
    framesV2.push(frameV2);
    manifest.frameHashes[f] = fnv1aBytes(frameV2);
  }
  let totalV2 = 0;
  for (const fv of framesV2) totalV2 += fv.byteLength;
  const bytesV2 = new Uint8Array(totalV2);
  let writeOff = 0;
  for (const fv of framesV2) { bytesV2.set(fv, writeOff); writeOff += fv.byteLength; }
  manifest.encoding.codecVersion = BAKE_V21_CODEC_VERSION_DELTA;
  if (eventKeys !== undefined) {
    manifest.encoding.eventKeys = eventKeys.map((e) => ({ ...e }));
  }
  return {
    ok: true, manifest, binary: bytesV2.buffer as ArrayBuffer,
    ...(activity ? { activity } : {}),
  };
}

/**
 * Parse a manifest that MIGHT be v2.1. Three outcomes:
 * - { kind: 'v21', manifest }: encoding block present and
 *   valid; decode with decodeBakeV21.
 * - { kind: 'v2-legacy' }: no encoding block — a plain v2 (or
 *   v1) file. The caller MUST hand it to the v2 reader; this
 *   is the Phase 2A backward-compatibility contract.
 * - { kind: 'error', error }: malformed or an unsupported
 *   (reserved) profile. Refused, never reinterpreted.
 */
export function parseBakeV21Manifest(text: string):
  | { kind: 'v21'; manifest: BakeV21Manifest }
  | { kind: 'v2-legacy' }
  | { kind: 'error'; error: string } {
  let raw: unknown;
  try { raw = JSON.parse(text) as unknown; } catch {
    return { kind: 'error', error: 'マニフェストを JSON として読めませんでした。' };
  }
  if (!raw || typeof raw !== 'object') {
    return { kind: 'error', error: 'マニフェストが JSON オブジェクトではありません。' };
  }
  const m = raw as Record<string, unknown>;
  if (m.encoding === undefined || m.encoding === null) return { kind: 'v2-legacy' };
  if (m.format !== 'statecache-manifest-v2' || m.version !== 2) {
    return { kind: 'error', error: 'v2.1 は statecache-manifest-v2 / version 2 の拡張です。基底形式が一致しません。' };
  }
  if (m.formatVersion !== BAKE_FORMAT_VERSION_V21) {
    return { kind: 'error', error: `encoding がある場合 formatVersion は "${BAKE_FORMAT_VERSION_V21}" が必要です（"${String(m.formatVersion)}"）。` };
  }
  const enc = m.encoding as Record<string, unknown>;
  if (enc.codecVersion !== BAKE_V21_CODEC_VERSION
    && enc.codecVersion !== BAKE_V21_CODEC_VERSION_DELTA) {
    return { kind: 'error', error: `未知の codecVersion です（${String(enc.codecVersion)}）。補完せず拒否します。` };
  }
  if (enc.codecVersion === BAKE_V21_CODEC_VERSION_DELTA) {
    // codecVersion 2 (delta segments) is defined only over
    // the correspondence-preserving, u16 position form.
    // Anything else naming version 2 is refused by name,
    // never reinterpreted as version 1.
    if (enc.ordering !== 'id_preserved') {
      return { kind: 'error', error: 'codecVersion 2（差分セグメント）は ordering "id_preserved" でのみ定義されます。フレーム間対応の無い ordering との組み合わせは受理しません。' };
    }
    const posKind = (enc.position as Record<string, unknown> | undefined)?.kind;
    if (posKind !== 'aabb-u16x3') {
      return { kind: 'error', error: `codecVersion 2（差分セグメント）は position.kind "aabb-u16x3" でのみ定義されます（"${String(posKind)}"）。読み替えず拒否します。` };
    }
  }
  if (enc.endian !== 'little') {
    return { kind: 'error', error: 'encoding.endian は "little" のみ対応します。' };
  }
  const ordering = enc.ordering;
  if (ordering !== 'id_preserved' && ordering !== 'morton_sorted') {
    return { kind: 'error', error: 'encoding.ordering の明記が必須です（"id_preserved" | "morton_sorted"）。' };
  }
  const interpolation = m.interpolation === undefined ? 'linear' : m.interpolation;
  if (interpolation !== 'linear' && interpolation !== 'nearest' && interpolation !== 'hermite') {
    return { kind: 'error', error: `interpolation "${String(interpolation)}" は未対応です（"linear" | "nearest" | "hermite"）。` };
  }
  if (ordering === 'morton_sorted' && interpolation !== 'nearest') {
    return { kind: 'error', error: 'ordering "morton_sorted" と interpolation "linear"／"hermite" の組み合わせは受理しません（フレーム間対応が無いため）。' };
  }
  const pos = enc.position as Record<string, unknown> | undefined;
  if (!pos || (pos.kind !== 'aabb-u16x3' && pos.kind !== 'aabb-u21x3-packed')) {
    return { kind: 'error', error: `position.kind "${String(pos?.kind)}" は未実装の予約プロファイルです。読み替えず拒否します。` };
  }
  if (pos.kind === 'aabb-u21x3-packed' && pos.bits !== 21) {
    return { kind: 'error', error: 'position.kind "aabb-u21x3-packed" では bits は 21 が必須です。' };
  }
  if (pos.kind === 'aabb-u16x3' && pos.bits !== 16) {
    return { kind: 'error', error: 'position.kind "aabb-u16x3" では bits は 16 が必須です。' };
  }
  const ori = enc.orientation as Record<string, unknown> | null | undefined;
  if (ori !== null && ori !== undefined
    && ori.kind !== 'smallest-three-u32' && ori.kind !== 'smallest-three-u48') {
    return { kind: 'error', error: `orientation.kind "${String(ori.kind)}" は未実装の予約プロファイルです。拒否します。` };
  }
  // Anti-mislabeling guard: a u32 manifest must not claim to
  // meet the gate 2 line, and the measured error must be the
  // recorded one. A manifest that overstates its accuracy is
  // refused, not reinterpreted.
  if (ori && ori.kind === 'smallest-three-u32') {
    if (ori.meetsGate2Line !== false
      || ori.measuredMaxAngleErrorRad !== BAKE_V21_QUAT_U32_MEASURED_MAX_ANGLE_ERROR_RAD) {
      return { kind: 'error', error: 'u32 姿勢プロファイルのマニフェストには、実測最大誤差（0.002539 rad）と meetsGate2Line: false の明記が必須です。精度を過大に表示するマニフェストは受理しません。' };
    }
  }
  if (ori && ori.kind === 'smallest-three-u48') {
    if (ori.meetsGate2Line !== true
      || ori.measuredMaxAngleErrorRad !== BAKE_V21_QUAT_U48_MEASURED_MAX_ANGLE_ERROR_RAD) {
      return { kind: 'error', error: 'u48 姿勢プロファイルのマニフェストの精度表示が実測記録と一致しません。受理しません。' };
    }
  }
  const vel = enc.velocity as Record<string, unknown> | null | undefined;
  if (vel !== null && vel !== undefined && vel.kind !== 'f16x3') {
    return { kind: 'error', error: `velocity.kind "${String(vel.kind)}" は未実装の予約プロファイルです。拒否します。` };
  }
  if (interpolation === 'hermite' && (vel === null || vel === undefined)) {
    return { kind: 'error', error: 'interpolation "hermite" は速度チャンネルを接線に使うため、速度チャンネルの無いマニフェストは受理しません。' };
  }
  // Optional activity declaration (4D unit 1): when present
  // it must be exactly the one implemented form, and its
  // element count must name the stored prefix — a
  // declaration that disagrees with the bake it rides on is
  // refused, never reinterpreted. Absent = no activity info.
  if (m.activity !== undefined) {
    const act = m.activity as Record<string, unknown> | null;
    const storedCount = typeof m.validCount === 'number' ? m.validCount : m.count;
    if (!act || typeof act !== 'object' || act.kind !== 'interval-list'
      || act.elementCount !== storedCount
      || !Number.isInteger(act.intervalCount) || (act.intervalCount as number) < 0) {
      return { kind: 'error', error: 'activity 宣言が不正です（kind "interval-list"、elementCount は格納要素数と一致、intervalCount は 0 以上の整数が必要です）。' };
    }
  }
  // Optional event KEY declaration (#283, U1): when
  // present it must be exactly the implemented form — an
  // array of { frame, reason: 'correspondence-break' } in
  // strictly ascending frame order inside the bake — and
  // it is defined only over codecVersion 2. A declaration
  // that disagrees is refused, never reinterpreted.
  // Absent = no event plan was recorded. Decoders do not
  // depend on this declaration.
  if (enc.eventKeys !== undefined) {
    if (enc.codecVersion !== BAKE_V21_CODEC_VERSION_DELTA) {
      return { kind: 'error', error: 'eventKeys 宣言は codecVersion 2（差分セグメント）でのみ定義されます。' };
    }
    if (!Array.isArray(enc.eventKeys)) {
      return { kind: 'error', error: 'eventKeys 宣言が不正です（{ frame, reason } の配列が必要です）。' };
    }
    let prevEventFrame = -1;
    for (const entry of enc.eventKeys as unknown[]) {
      const e = entry as Record<string, unknown> | null;
      if (!e || typeof e !== 'object'
        || !Number.isInteger(e.frame) || (e.frame as number) < 0
        || (e.frame as number) >= (m.frameCount as number)
        || e.reason !== 'correspondence-break'
        || (e.frame as number) <= prevEventFrame) {
        return { kind: 'error', error: 'eventKeys 宣言が不正です（frame はフレーム範囲内の昇順の整数、reason は "correspondence-break" が必要です）。' };
      }
      prevEventFrame = e.frame as number;
    }
  }
  const manifest = raw as unknown as BakeV21Manifest;
  const expectBpp = bakeV21BytesPerParticle({
    orientationBytes: bakeV21OrientationBytes(
      ori ? (ori.kind as BakeV21OrientationProfile) : null,
    ),
    includeVelocity: !!enc.velocity,
    scalarCount: Array.isArray(enc.scalars) ? enc.scalars.length : 0,
    positionBytes: bakeV21PositionBytes(pos.kind as BakeV21PositionProfile),
  });
  if (enc.bytesPerParticle !== expectBpp) {
    return { kind: 'error', error: `encoding.bytesPerParticle (${String(enc.bytesPerParticle)}) がチャンネル構成からの算出値 (${expectBpp}) と一致しません。` };
  }
  if (!Array.isArray(enc.frameTable) || enc.frameTable.length !== manifest.frameCount) {
    return { kind: 'error', error: 'encoding.frameTable が frameCount と一致しません。フレームごとの AABB が無い圧縮フレームは復元できません。' };
  }
  return { kind: 'v21', manifest };
}

const PARKED: [number, number, number] = [0, -99999, 0];

/** One decoded frame, count-wide (parked tail restored). */
export interface BakeV21DecodedFrame {
  positions: Float32Array;
  velocities: Float32Array;
  /** Per scalar channel, count-wide. */
  attrFrames: Float32Array[];
  orientations: Float32Array | null;
}

export type BakeV21FrameDecodeResult =
  | { ok: true; frame: BakeV21DecodedFrame }
  | { ok: false; error: string };

/**
 * Decode ONE frame from its logical compressed bytes
 * (bytesPerParticle * stored bytes, no container padding).
 * The streaming player (Phase 2C) uses this per frame; the
 * whole-bake decoder below is a loop over it. The frame hash
 * is verified against the manifest, same as the whole-bake
 * path.
 */
export function decodeBakeV21Frame(
  manifest: BakeV21Manifest, frameIndex: number, frameBytesRaw: Uint8Array,
): BakeV21FrameDecodeResult {
  if (manifest.encoding.codecVersion === BAKE_V21_CODEC_VERSION_DELTA) {
    return { ok: false, error: 'codecVersion 2 のフレームは固定長ではないため、この経路では復号できません。連鎖復号（decodeBakeV21FrameDelta／decodeBakeV21／ストリーミング再生）を使ってください。' };
  }
  const enc = manifest.encoding;
  const stored = manifest.validCount ?? manifest.count;
  const frameBytes = enc.bytesPerParticle * stored;
  if (frameBytesRaw.byteLength !== frameBytes) {
    return { ok: false, error: `フレーム ${frameIndex} のバイト長が一致しません（${frameBytesRaw.byteLength}、期待 ${frameBytes}）。` };
  }
  if (fnv1aBytes(frameBytesRaw) !== manifest.frameHashes[frameIndex]) {
    return { ok: false, error: `フレーム ${frameIndex} のハッシュが一致しません（圧縮バイト列が壊れているか、マニフェストと対応していません）。` };
  }
  const view = new DataView(frameBytesRaw.buffer, frameBytesRaw.byteOffset, frameBytesRaw.byteLength);
  const table = enc.frameTable[frameIndex];
  let o = 0;
    let posStored: Float32Array;
    if (enc.position.kind === 'aabb-u21x3-packed') {
      const words = new Uint32Array(stored * 2);
      for (let s = 0; s < stored; s++) {
        words[s * 2] = view.getUint32(o, true);
        words[s * 2 + 1] = view.getUint32(o + 4, true);
        o += 8;
      }
      const dec = decodePositionsU21(
        { aabbMin: table.aabbMin, aabbMax: table.aabbMax, words }, stored,
      );
      // 案A validation: flags are a copy of the validCount
      // prefix, so every stored flag must be 1. A 0 flag
      // contradicts the manifest and the frame is refused
      // as corrupt — never reinterpreted as a subset.
      for (let s = 0; s < stored; s++) {
        if (dec.valid[s] !== 1) {
          return { ok: false, error: `フレーム ${frameIndex} の u21 valid フラグが接頭辞パターンと一致しません（格納粒子 ${s} のフラグが 0）。案A の規約により破損として拒否します。` };
        }
      }
      posStored = dec.positions;
    } else {
      posStored = new Float32Array(stored * 3);
      for (let s = 0; s < stored; s++) {
        for (let a = 0; a < 3; a++) {
          const q = view.getUint16(o, true); o += 2;
          const extent = table.aabbMax[a] - table.aabbMin[a];
          posStored[s * 3 + a] = table.aabbMin[a] + (q / 65535) * extent;
        }
      }
    }
    let oriStored: Float32Array | null = null;
    if (manifest.orientation) {
      oriStored = new Float32Array(stored * 4);
      const is48 = manifest.orientation.encoding === 'smallest-three-u48';
      for (let s = 0; s < stored; s++) {
        let q: [number, number, number, number];
        if (is48) {
          const packed = view.getUint16(o, true)
            + view.getUint16(o + 2, true) * 65536
            + view.getUint16(o + 4, true) * 2 ** 32;
          q = decodeQuatSmallestThree48(packed); o += 6;
        } else {
          q = decodeQuatSmallestThree(view.getUint32(o, true)); o += 4;
        }
        oriStored.set(q, s * 4);
      }
    }
    const velStored = new Float32Array(stored * 3);
    if (enc.velocity) {
      for (let s = 0; s < stored; s++) {
        for (let a = 0; a < 3; a++) {
          velStored[s * 3 + a] = float16BitsToFloat32(view.getUint16(o, true)); o += 2;
        }
      }
    }
    const colsStored: Float32Array[] = [];
    for (let c = 0; c < enc.scalars.length; c++) {
      const col = new Float32Array(stored);
      const range = table.scalarRanges[c];
      for (let s = 0; s < stored; s++) {
        const rawBits = view.getUint16(o, true); o += 2;
        col[s] = enc.scalars[c].kind === 'u16-normalized'
          ? range[0] + (rawBits / 65535) * (range[1] - range[0])
          : float16BitsToFloat32(rawBits);
      }
      colsStored.push(col);
    }
    return { ok: true, frame: buildDecodedFrame(manifest, posStored, oriStored, velStored, colsStored) };
}

/** Restore stored-wide channel arrays to count-wide with
 *  the v2 parked-tail convention (shared by the version 1
 *  frame decoder and the version 2 delta decoder; the
 *  convention itself is v2's, unchanged). */
function buildDecodedFrame(
  manifest: BakeV21Manifest,
  posStored: Float32Array,
  oriStored: Float32Array | null,
  velStored: Float32Array,
  colsStored: Float32Array[],
): BakeV21DecodedFrame {
  const stored = manifest.validCount ?? manifest.count;
  const { count } = manifest;
  const expand = (
    src: Float32Array, per: number,
    fill?: (out: Float32Array, i: number) => void,
  ): Float32Array => {
    if (stored === count) return src;
    const out = new Float32Array(count * per);
    out.set(src);
    if (fill) for (let i = stored; i < count; i++) fill(out, i);
    return out;
  };
  return {
    positions: expand(posStored, 3, (out, i) => {
      out[i * 3] = PARKED[0]; out[i * 3 + 1] = PARKED[1]; out[i * 3 + 2] = PARKED[2];
    }),
    velocities: expand(velStored, 3),
    attrFrames: colsStored.map((col) => expand(col, 1)),
    orientations: oriStored
      ? expand(oriStored, 4, (out, i) => { out[i * 4 + 3] = 1; })
      : null,
  };
}

/* ---------------- codecVersion 2 (delta) decode ---------
 *
 * A version 2 frame is decoded against a CHAIN: the
 * integer state (position / velocity words) of the
 * previous frame. Frames must be fed in order from a KEY
 * frame; the chain refuses a DELTA segment with no
 * previous state rather than guessing. The float
 * conversion after the integer step is the version 1
 * conversion itself (the delta is over the quantized
 * integers, so the decoded floats are bit-identical to
 * the version 1 decode of the same bake).
 */

export interface BakeV21DeltaChain {
  positions: Uint16Array | null;
  velocities: Uint16Array | null;
}

export function createBakeV21DeltaChain(): BakeV21DeltaChain {
  return { positions: null, velocities: null };
}

/** True when the stored bytes of a version 2 frame start
 *  with a KEY position segment (a chain restart point). */
export function isBakeV21DeltaKeyFrame(storedBytes: Uint8Array): boolean {
  return bakeV21DeltaSegmentIsKey(storedBytes, 0);
}

/**
 * Total stored byte length of the version 2 frame that
 * starts at `offset` in a concatenated frame stream, or
 * -1 when the bytes there are malformed. Lets whole-bake
 * and container walks slice frames without decoding them.
 */
export function bakeV21StoredFrameByteLength(
  manifest: BakeV21Manifest, bytes: Uint8Array, offset: number,
): number {
  const stored = manifest.validCount ?? manifest.count;
  let o = offset;
  const posLen = bakeV21DeltaSegmentByteLength(bytes, o);
  if (posLen < 0) return -1;
  o += posLen;
  if (manifest.orientation) {
    o += bakeV21OrientationBytes(manifest.orientation.encoding) * stored;
  }
  if (manifest.encoding.velocity) {
    const velLen = bakeV21DeltaSegmentByteLength(bytes, o);
    if (velLen < 0) return -1;
    o += velLen;
  }
  o += manifest.encoding.scalars.length * stored * 2;
  if (o > bytes.byteLength) return -1;
  return o - offset;
}

export type BakeV21DeltaIntegersResult =
  | {
      ok: true;
      keyframe: boolean;
      posWords: Uint16Array;
      velWords: Uint16Array | null;
      oriBytes: Uint8Array;
      scalarBytes: Uint8Array;
    }
  | { ok: false; error: string };

/**
 * The integer step of a version 2 frame decode: verify
 * the frame hash, decode the position / velocity segments
 * against `chain` (advanced in place on success only),
 * and split out the absolute orientation / scalar blocks.
 * Streaming walks use this to advance a chain over
 * intermediate frames without paying the float decode.
 */
export function decodeBakeV21FrameDeltaIntegers(
  manifest: BakeV21Manifest,
  frameIndex: number,
  storedBytes: Uint8Array,
  chain: BakeV21DeltaChain,
): BakeV21DeltaIntegersResult {
  const enc = manifest.encoding;
  if (enc.codecVersion !== BAKE_V21_CODEC_VERSION_DELTA) {
    return { ok: false, error: 'codecVersion 2 でないマニフェストにデルタ復号は適用できません。' };
  }
  if (fnv1aBytes(storedBytes) !== manifest.frameHashes[frameIndex]) {
    return { ok: false, error: `フレーム ${frameIndex} のハッシュが一致しません（格納バイト列が壊れているか、マニフェストと対応していません）。` };
  }
  const stored = manifest.validCount ?? manifest.count;
  const words = stored * 3;
  let o = 0;
  const pos = decodeBakeV21DeltaSegment(storedBytes, o, words, chain.positions);
  if (!pos.ok) return pos;
  o += pos.byteLength;
  const oriLength = (manifest.orientation
    ? bakeV21OrientationBytes(manifest.orientation.encoding) : 0) * stored;
  const oriBytes = storedBytes.subarray(o, o + oriLength);
  if (oriBytes.byteLength !== oriLength) {
    return { ok: false, error: `フレーム ${frameIndex} の姿勢ブロックが不足しています。` };
  }
  o += oriLength;
  let velWords: Uint16Array | null = null;
  if (enc.velocity) {
    const vel = decodeBakeV21DeltaSegment(storedBytes, o, words, chain.velocities);
    if (!vel.ok) return vel;
    velWords = vel.words;
    o += vel.byteLength;
  }
  const scalarLength = enc.scalars.length * stored * 2;
  const scalarBytes = storedBytes.subarray(o, o + scalarLength);
  if (scalarBytes.byteLength !== scalarLength) {
    return { ok: false, error: `フレーム ${frameIndex} のスカラーブロックが不足しています。` };
  }
  o += scalarLength;
  if (o !== storedBytes.byteLength) {
    return { ok: false, error: `フレーム ${frameIndex} の格納バイト長がブロック構成と一致しません（${storedBytes.byteLength}、消費 ${o}）。` };
  }
  chain.positions = pos.words;
  if (velWords !== null) chain.velocities = velWords;
  return {
    ok: true, keyframe: pos.keyframe, posWords: pos.words, velWords, oriBytes, scalarBytes,
  };
}

export type BakeV21DeltaFrameDecodeResult =
  | { ok: true; frame: BakeV21DecodedFrame; keyframe: boolean }
  | { ok: false; error: string };

/**
 * Decode ONE version 2 frame from its stored bytes,
 * advancing `chain`. The chain must be at the previous
 * frame (or fresh at a KEY frame); anything else is
 * refused by the segment decoder, never repaired.
 */
export function decodeBakeV21FrameDelta(
  manifest: BakeV21Manifest,
  frameIndex: number,
  storedBytes: Uint8Array,
  chain: BakeV21DeltaChain,
): BakeV21DeltaFrameDecodeResult {
  const enc = manifest.encoding;
  const stored = manifest.validCount ?? manifest.count;
  const ints = decodeBakeV21FrameDeltaIntegers(manifest, frameIndex, storedBytes, chain);
  if (!ints.ok) return ints;
  const table = enc.frameTable[frameIndex];
  const posStored = decodePositionsAabbU16(
    { aabbMin: table.aabbMin, aabbMax: table.aabbMax, data: ints.posWords }, stored,
  );
  let oriStored: Float32Array | null = null;
  if (manifest.orientation) {
    oriStored = new Float32Array(stored * 4);
    const view = new DataView(ints.oriBytes.buffer, ints.oriBytes.byteOffset, ints.oriBytes.byteLength);
    const is48 = manifest.orientation.encoding === 'smallest-three-u48';
    let oo = 0;
    for (let s = 0; s < stored; s++) {
      let q: [number, number, number, number];
      if (is48) {
        const packed = view.getUint16(oo, true)
          + view.getUint16(oo + 2, true) * 65536
          + view.getUint16(oo + 4, true) * 2 ** 32;
        q = decodeQuatSmallestThree48(packed); oo += 6;
      } else {
        q = decodeQuatSmallestThree(view.getUint32(oo, true)); oo += 4;
      }
      oriStored.set(q, s * 4);
    }
  }
  const velStored = new Float32Array(stored * 3);
  if (ints.velWords) {
    for (let i = 0; i < stored * 3; i++) {
      velStored[i] = float16BitsToFloat32(ints.velWords[i]);
    }
  }
  const colsStored: Float32Array[] = [];
  {
    const view = new DataView(ints.scalarBytes.buffer, ints.scalarBytes.byteOffset, ints.scalarBytes.byteLength);
    let so = 0;
    for (let c = 0; c < enc.scalars.length; c++) {
      const col = new Float32Array(stored);
      const range = table.scalarRanges[c];
      for (let s = 0; s < stored; s++) {
        const rawBits = view.getUint16(so, true); so += 2;
        col[s] = enc.scalars[c].kind === 'u16-normalized'
          ? range[0] + (rawBits / 65535) * (range[1] - range[0])
          : float16BitsToFloat32(rawBits);
      }
      colsStored.push(col);
    }
  }
  return {
    ok: true,
    frame: buildDecodedFrame(manifest, posStored, oriStored, velStored, colsStored),
    keyframe: ints.keyframe,
  };
}

export function decodeBakeV21(manifest: BakeV21Manifest, buffer: ArrayBuffer): BakeV21DecodeResult {
  const enc = manifest.encoding;
  const stored = manifest.validCount ?? manifest.count;
  const { frameCount } = manifest;
  if (enc.codecVersion === BAKE_V21_CODEC_VERSION_DELTA) {
    // Version 2 frames are variable-length: walk the
    // stream with one delta chain, slicing each frame by
    // its self-describing segment lengths.
    const allBytes = new Uint8Array(buffer);
    const chain = createBakeV21DeltaChain();
    const dPositions: Float32Array[] = [];
    const dVelocities: Float32Array[] = [];
    const dAttrFrames: Float32Array[][] = manifest.attributes.map(() => []);
    const dOrientations: Float32Array[] | null = manifest.orientation ? [] : null;
    let offset = 0;
    for (let f = 0; f < frameCount; f++) {
      const len = bakeV21StoredFrameByteLength(manifest, allBytes, offset);
      if (len < 0) {
        return fail(`フレーム ${f} の格納バイト長が決められません（デルタセグメントが壊れています）。`);
      }
      const one = decodeBakeV21FrameDelta(
        manifest, f, allBytes.subarray(offset, offset + len), chain,
      );
      if (!one.ok) return fail(one.error);
      dPositions.push(one.frame.positions);
      dVelocities.push(one.frame.velocities);
      for (let c = 0; c < dAttrFrames.length; c++) dAttrFrames[c].push(one.frame.attrFrames[c]);
      if (dOrientations && one.frame.orientations) dOrientations.push(one.frame.orientations);
      offset += len;
    }
    if (offset !== allBytes.byteLength) {
      return fail(`バイナリのバイト長が一致しません（${allBytes.byteLength}、消費 ${offset}）。`);
    }
    return {
      ok: true,
      decoded: {
        manifest, positions: dPositions, velocities: dVelocities,
        attrFrames: dAttrFrames, orientations: dOrientations,
      },
    };
  }
  const frameBytes = enc.bytesPerParticle * stored;
  if (buffer.byteLength !== frameBytes * frameCount) {
    return fail(`バイナリのバイト長が一致しません（${buffer.byteLength}、期待 ${frameBytes * frameCount}）。`);
  }
  const bytes = new Uint8Array(buffer);
  const positions: Float32Array[] = [];
  const velocities: Float32Array[] = [];
  const attrFrames: Float32Array[][] = manifest.attributes.map(() => []);
  const orientations: Float32Array[] | null = manifest.orientation ? [] : null;
  for (let f = 0; f < frameCount; f++) {
    const one = decodeBakeV21Frame(manifest, f, bytes.subarray(f * frameBytes, (f + 1) * frameBytes));
    if (!one.ok) return fail(one.error);
    positions.push(one.frame.positions);
    velocities.push(one.frame.velocities);
    for (let c = 0; c < attrFrames.length; c++) attrFrames[c].push(one.frame.attrFrames[c]);
    if (orientations && one.frame.orientations) orientations.push(one.frame.orientations);
  }
  return { ok: true, decoded: { manifest, positions, velocities, attrFrames, orientations } };
}
