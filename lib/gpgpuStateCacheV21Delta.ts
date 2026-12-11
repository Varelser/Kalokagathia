/**
 * Bake v2.1 delta layer — candidate 34 (bandwidth diet)
 * residual prototype: frame-to-frame DELTA + variable-length
 * encoding for the `id_preserved` channels of Bake v2.1
 * (lib/gpgpuStateCacheV21.ts).
 *
 * Premise record: kalokagathia-perf-kit/
 * PERF_PROPOSALS_30-37_PREMISE_CHECK.md, candidate 34 section.
 * The premise check established:
 * - Bake v2.1 already quantizes with a bounded error budget
 *   (position aabb-u16x3, velocity f16x3), but stores every
 *   frame as absolute quantized values — there is NO
 *   frame-to-frame delta encoding.
 * - Delta encoding is only meaningful under
 *   `ordering: 'id_preserved'`, where stored index i is
 *   particle id i in every frame. Under 'morton_sorted' the
 *   cross-frame index correspondence is destroyed, so this
 *   layer REFUSES morton_sorted input by construction: it
 *   operates on per-frame integer sequences that the caller
 *   must have produced under id_preserved, and its API takes
 *   no ordering parameter at all.
 * - Applying delta+quantization holding to state that feeds
 *   judgement (live simulation positions / velocities) stays
 *   EXCLUDED, exactly as the premise check requires: this
 *   layer lives on the BAKE WRITE SIDE only. It consumes the
 *   already-quantized integer sequences of a finished bake
 *   frame and produces a compact byte stream; it never feeds
 *   back into simulation, playback or judgement.
 *
 * Losslessness argument: the delta is taken over the
 * QUANTIZED INTEGERS themselves (u16 position codes and the
 * u16 bit patterns of f16 velocities). Integer subtraction
 * is exact and invertible, and the variable-length code
 * (zigzag + unsigned LEB128) is a bijection on the delta
 * range, so decoding restores the quantized sequences
 * BIT-EXACTLY. This layer adds ZERO error on top of the
 * v2.1 quantization error budget (gate 2); it is a pure
 * storage/bandwidth transform of the stored bytes.
 *
 * Keyframe discipline (mandatory, from the premise check):
 * cross-frame correspondence can break even under
 * id_preserved — validCount thinning changes, particle count
 * changes, or a caller-known break (respawn-heavy edits,
 * re-bake of a segment, ...). Any frame whose correspondence
 * with the previous frame is not guaranteed MUST be stored
 * as a KEY frame (absolute quantized values). The encoder
 * enforces this structurally:
 * - frame 0 is always a KEY frame;
 * - a frame whose `stored` differs from the previous frame
 *   is always a KEY frame;
 * - a frame flagged `breakCorrespondence` by the caller is
 *   always a KEY frame;
 * - a frame whose delta payload would be >= its absolute
 *   payload falls back to KEY, so a delta frame is never
 *   larger than the absolute frame it replaces.
 * The decoder independently refuses a DELTA frame that has
 * no previous frame or whose `stored` differs from the
 * previous frame, so a mislabelled stream is rejected, never
 * silently mis-decoded.
 *
 * Stream layout (little-endian, self-describing):
 *   header: magic 'V21D' (4 B), version u16 (= 1),
 *           channelMask u8 (bit 0: position channel,
 *           bit 1: velocity channel), reserved u8 (= 0),
 *           frameCount u32
 *   per frame: type u8 (0 = KEY, 1 = DELTA),
 *           stored u32, payloadLength u32, payload
 *   KEY payload:   position words (stored*3 x u16), then
 *                  velocity words (stored*3 x u16) when the
 *                  velocity channel is present.
 *   DELTA payload: zigzag-varint stream over the position
 *                  words, then the velocity words; each
 *                  varint decodes to cur - prev of one word.
 *
 * History: this module started as a PROTOTYPE for
 * measurement (round-trip exactness and capacity ratio),
 * not wired into assembleBakeV21. The formal integration
 * (commander decision 2026-12-09, plan A as amended) added
 * the segment primitives at the bottom of this file: bake
 * v2.1 with encoding.codecVersion 2 stores the position and
 * velocity channel blocks of each frame as delta SEGMENTS
 * produced here, inside the existing frame layout. The
 * stream API above stays as the standalone measurement
 * form of the same codec core.
 */

export const BAKE_V21_DELTA_VERSION = 1 as const;

const FRAME_KEY = 0;
const FRAME_DELTA = 1;
const MASK_POSITION = 1;
const MASK_VELOCITY = 2;

/** One frame of quantized integer sequences, id_preserved. */
export interface BakeV21DeltaFrameInput {
  /** Particles stored in this frame (validCount ?? count). */
  stored: number;
  /** stored*3 quantized position codes (aabb-u16x3). */
  positions: Uint16Array;
  /** stored*3 f16 bit patterns, or null when the bake has
   *  no velocity channel. Must be consistent across frames. */
  velocities: Uint16Array | null;
  /** Caller-known correspondence break: forces a KEY frame
   *  even when `stored` matches the previous frame. */
  breakCorrespondence?: boolean;
}

export interface BakeV21DeltaDecodedFrame {
  stored: number;
  keyframe: boolean;
  positions: Uint16Array;
  velocities: Uint16Array | null;
}

export type BakeV21DeltaEncodeResult =
  | {
      ok: true;
      bytes: Uint8Array;
      keyframes: number;
      deltaFrames: number;
      /** Bytes the same channel sequences would occupy as
       *  absolute u16 words (the v2.1 stored form). */
      absoluteBytes: number;
    }
  | { ok: false; error: string };

export type BakeV21DeltaDecodeResult =
  | { ok: true; frames: BakeV21DeltaDecodedFrame[] }
  | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/* ---------------- zigzag + unsigned LEB128 ---------------- */

/** Signed delta in [-65535, 65535] -> unsigned zigzag. */
function zigzagEncode(delta: number): number {
  return delta >= 0 ? delta * 2 : -delta * 2 - 1;
}

function zigzagDecode(zigzag: number): number {
  return zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2;
}

function writeVarint(out: number[], value: number): void {
  let v = value;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
}

/* ---------------- encoder --------------------------------- */

function encodeKeyPayload(frame: BakeV21DeltaFrameInput): Uint8Array {
  const words = frame.stored * 3;
  const hasVel = frame.velocities !== null;
  const bytes = new Uint8Array(words * 2 * (hasVel ? 2 : 1));
  const view = new DataView(bytes.buffer);
  let o = 0;
  for (let i = 0; i < words; i++) { view.setUint16(o, frame.positions[i], true); o += 2; }
  if (hasVel) {
    const vel = frame.velocities as Uint16Array;
    for (let i = 0; i < words; i++) { view.setUint16(o, vel[i], true); o += 2; }
  }
  return bytes;
}

function encodeDeltaPayload(
  frame: BakeV21DeltaFrameInput,
  prev: BakeV21DeltaFrameInput,
): number[] {
  const words = frame.stored * 3;
  const out: number[] = [];
  for (let i = 0; i < words; i++) {
    writeVarint(out, zigzagEncode(frame.positions[i] - prev.positions[i]));
  }
  if (frame.velocities !== null && prev.velocities !== null) {
    const vel = frame.velocities;
    const prevVel = prev.velocities;
    for (let i = 0; i < words; i++) {
      writeVarint(out, zigzagEncode(vel[i] - prevVel[i]));
    }
  }
  return out;
}

export function encodeBakeV21DeltaFrames(
  frames: BakeV21DeltaFrameInput[],
): BakeV21DeltaEncodeResult {
  if (frames.length === 0) return fail('フレームがありません。');
  const hasVelocity = frames[0].velocities !== null;
  for (let f = 0; f < frames.length; f++) {
    const frame = frames[f];
    if (!Number.isInteger(frame.stored) || frame.stored < 1) {
      return fail(`フレーム ${f} の stored が不正です（${String(frame.stored)}）。`);
    }
    if (frame.positions.length !== frame.stored * 3) {
      return fail(`フレーム ${f} の位置チャンネルの長さが stored と一致しません。`);
    }
    if ((frame.velocities !== null) !== hasVelocity) {
      return fail(`フレーム ${f} の速度チャンネルの有無がフレーム 0 と一致しません。チャンネル構成は列を通して固定です。`);
    }
    if (frame.velocities !== null && frame.velocities.length !== frame.stored * 3) {
      return fail(`フレーム ${f} の速度チャンネルの長さが stored と一致しません。`);
    }
  }

  const mask = MASK_POSITION | (hasVelocity ? MASK_VELOCITY : 0);
  const chunks: Uint8Array[] = [];
  const header = new Uint8Array(14);
  const hv = new DataView(header.buffer);
  header[0] = 0x56; // 'V'
  header[1] = 0x32; // '2'
  header[2] = 0x31; // '1'
  header[3] = 0x44; // 'D'
  hv.setUint16(4, BAKE_V21_DELTA_VERSION, true);
  header[6] = mask;
  header[7] = 0;
  hv.setUint32(8, frames.length, true);
  // bytes 12..13 are reserved-zero padding of the fixed
  // header (kept explicit so the layout stays stable).
  chunks.push(header);

  let keyframes = 0;
  let deltaFrames = 0;
  let absoluteBytes = 0;
  let prev: BakeV21DeltaFrameInput | null = null;

  for (let f = 0; f < frames.length; f++) {
    const frame = frames[f];
    absoluteBytes += frame.stored * 3 * 2 * (hasVelocity ? 2 : 1);
    const keyPayload = encodeKeyPayload(frame);
    let type = FRAME_KEY;
    let payload: Uint8Array = keyPayload;
    const correspondenceBroken =
      prev === null
      || frame.breakCorrespondence === true
      || frame.stored !== prev.stored;
    if (!correspondenceBroken && prev !== null) {
      const delta = encodeDeltaPayload(frame, prev);
      if (delta.length < keyPayload.byteLength) {
        type = FRAME_DELTA;
        payload = Uint8Array.from(delta);
      }
    }
    if (type === FRAME_KEY) keyframes += 1; else deltaFrames += 1;
    const frameHeader = new Uint8Array(9);
    const fv = new DataView(frameHeader.buffer);
    frameHeader[0] = type;
    fv.setUint32(1, frame.stored, true);
    fv.setUint32(5, payload.byteLength, true);
    chunks.push(frameHeader, payload);
    prev = frame;
  }

  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { bytes.set(c, o); o += c.byteLength; }
  return { ok: true, bytes, keyframes, deltaFrames, absoluteBytes };
}

/* ---------------- decoder --------------------------------- */

export function decodeBakeV21DeltaFrames(
  bytes: Uint8Array,
): BakeV21DeltaDecodeResult {
  if (bytes.byteLength < 14) return fail('デルタ列が短すぎます（ヘッダがありません）。');
  if (bytes[0] !== 0x56 || bytes[1] !== 0x32 || bytes[2] !== 0x31 || bytes[3] !== 0x44) {
    return fail('デルタ列のマジックが一致しません（"V21D" ではありません）。');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== BAKE_V21_DELTA_VERSION) {
    return fail(`未知のデルタ列バージョンです（${version}）。補完せず拒否します。`);
  }
  const mask = bytes[6];
  if ((mask & MASK_POSITION) === 0) return fail('デルタ列に位置チャンネルがありません。');
  const hasVelocity = (mask & MASK_VELOCITY) !== 0;
  const frameCount = view.getUint32(8, true);

  let o = 14;
  const frames: BakeV21DeltaDecodedFrame[] = [];
  let prev: BakeV21DeltaDecodedFrame | null = null;

  const readVarint = (): number | null => {
    let value = 0;
    let shift = 0;
    for (let n = 0; n < 5; n++) {
      if (o >= bytes.byteLength) return null;
      const b = bytes[o++];
      value += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) return value;
      shift += 7;
    }
    return null; // overlong varint: corrupt
  };

  for (let f = 0; f < frameCount; f++) {
    if (o + 9 > bytes.byteLength) return fail(`フレーム ${f} のヘッダでデルタ列が尽きました。`);
    const type = bytes[o];
    const stored = view.getUint32(o + 1, true);
    const payloadLength = view.getUint32(o + 5, true);
    o += 9;
    if (type !== FRAME_KEY && type !== FRAME_DELTA) {
      return fail(`フレーム ${f} の種別が不正です（${type}）。`);
    }
    if (stored < 1) return fail(`フレーム ${f} の stored が不正です（${stored}）。`);
    const words = stored * 3;
    const positions = new Uint16Array(words);
    const velocities = hasVelocity ? new Uint16Array(words) : null;

    if (type === FRAME_KEY) {
      const expect = words * 2 * (hasVelocity ? 2 : 1);
      if (payloadLength !== expect) {
        return fail(`フレーム ${f}（KEY）のペイロード長が一致しません（${payloadLength}、期待 ${expect}）。`);
      }
      if (o + payloadLength > bytes.byteLength) return fail(`フレーム ${f}（KEY）のペイロードでデルタ列が尽きました。`);
      for (let i = 0; i < words; i++) { positions[i] = view.getUint16(o, true); o += 2; }
      if (velocities !== null) {
        for (let i = 0; i < words; i++) { velocities[i] = view.getUint16(o, true); o += 2; }
      }
    } else {
      if (prev === null) {
        return fail(`フレーム ${f} が DELTA ですが前のフレームがありません。対応付けが取れないデルタ列は拒否します。`);
      }
      if (prev.stored !== stored) {
        return fail(`フレーム ${f} が DELTA ですが stored が前のフレームと異なります（${stored} 対 ${prev.stored}）。対応付けが崩れたフレームは KEY でなければ受理しません。`);
      }
      const payloadEnd = o + payloadLength;
      if (payloadEnd > bytes.byteLength) return fail(`フレーム ${f}（DELTA）のペイロードでデルタ列が尽きました。`);
      const prevPos = prev.positions;
      for (let i = 0; i < words; i++) {
        const zz = readVarint();
        if (zz === null) return fail(`フレーム ${f}（DELTA）の位置デルタが読めません。`);
        const v = prevPos[i] + zigzagDecode(zz);
        if (v < 0 || v > 65535) return fail(`フレーム ${f}（DELTA）の位置デルタが u16 の範囲を超えました。デルタ列が壊れています。`);
        positions[i] = v;
      }
      if (velocities !== null && prev.velocities !== null) {
        const prevVel = prev.velocities;
        for (let i = 0; i < words; i++) {
          const zz = readVarint();
          if (zz === null) return fail(`フレーム ${f}（DELTA）の速度デルタが読めません。`);
          const v = prevVel[i] + zigzagDecode(zz);
          if (v < 0 || v > 65535) return fail(`フレーム ${f}（DELTA）の速度デルタが u16 の範囲を超えました。デルタ列が壊れています。`);
          velocities[i] = v;
        }
      }
      if (o !== payloadEnd) {
        return fail(`フレーム ${f}（DELTA）のペイロード長が実読み取りと一致しません。`);
      }
    }

    const decoded: BakeV21DeltaDecodedFrame = {
      stored, keyframe: type === FRAME_KEY, positions, velocities,
    };
    frames.push(decoded);
    prev = decoded;
  }
  if (o !== bytes.byteLength) {
    return fail('デルタ列の末尾に余分なバイトがあります。');
  }
  return { ok: true, frames };
}

/* ---------------- frame segments (codecVersion 2) --------
 *
 * Formal integration (plan A as amended): a codecVersion 2
 * frame stores its position block and its velocity block as
 * SEGMENTS in place of the absolute u16 words. A segment is
 * self-delimiting:
 *   header: type u8 (0 = KEY, 1 = DELTA),
 *           payloadLength u32 (little-endian)
 *   payload: KEY   = wordCount x u16 LE absolute words
 *            DELTA = zigzag + unsigned LEB128 stream over
 *                    wordCount words (cur - prev per word)
 * The word count is NOT stored: it is the channel's word
 * count for the frame (stored * 3), which the container
 * already knows. KEY discipline is the prototype's, applied
 * per segment: frame 0 of a bake and every interval head
 * are forced KEY by the caller (forceKey), a segment whose
 * delta payload would not be smaller than its KEY payload
 * falls back to KEY, and the decoder refuses a DELTA with
 * no previous words. Chain state is the caller's: segments
 * are decoded strictly in frame order from a KEY.
 */

export const BAKE_V21_DELTA_SEGMENT_HEADER_BYTES = 5 as const;

export type BakeV21DeltaSegmentDecodeResult =
  | { ok: true; words: Uint16Array; keyframe: boolean; byteLength: number }
  | { ok: false; error: string };

/**
 * Encode one channel's words for one frame as a segment.
 * `prevWords` is the previous frame's words for the same
 * channel, or null at a chain head. The returned segment is
 * a KEY segment whenever prevWords is null, forceKey is
 * set, or the delta payload would not be smaller.
 */
export function encodeBakeV21DeltaSegment(
  prevWords: Uint16Array | null,
  curWords: Uint16Array,
  forceKey: boolean,
): Uint8Array {
  let type = FRAME_KEY;
  let payload: Uint8Array | null = null;
  if (!forceKey && prevWords !== null) {
    if (prevWords.length !== curWords.length) {
      throw new Error('デルタセグメントの符号化で前フレームとのワード数が一致しません。');
    }
    const delta: number[] = [];
    for (let i = 0; i < curWords.length; i++) {
      writeVarint(delta, zigzagEncode(curWords[i] - prevWords[i]));
    }
    if (delta.length < curWords.length * 2) {
      type = FRAME_DELTA;
      payload = Uint8Array.from(delta);
    }
  }
  if (payload === null) {
    payload = new Uint8Array(curWords.length * 2);
    const view = new DataView(payload.buffer);
    for (let i = 0; i < curWords.length; i++) view.setUint16(i * 2, curWords[i], true);
  }
  const out = new Uint8Array(BAKE_V21_DELTA_SEGMENT_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  out[0] = type;
  view.setUint32(1, payload.byteLength, true);
  out.set(payload, BAKE_V21_DELTA_SEGMENT_HEADER_BYTES);
  return out;
}

/**
 * Total byte length of the segment starting at `offset`
 * (header + payload), or -1 when the header does not fit
 * or is malformed. Lets containers walk frames without
 * decoding them.
 */
export function bakeV21DeltaSegmentByteLength(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + BAKE_V21_DELTA_SEGMENT_HEADER_BYTES > bytes.byteLength) return -1;
  const type = bytes[offset];
  if (type !== FRAME_KEY && type !== FRAME_DELTA) return -1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const payloadLength = view.getUint32(offset + 1, true);
  if (offset + BAKE_V21_DELTA_SEGMENT_HEADER_BYTES + payloadLength > bytes.byteLength) return -1;
  return BAKE_V21_DELTA_SEGMENT_HEADER_BYTES + payloadLength;
}

/** True when the segment starting at `offset` is a KEY
 *  segment (a chain restart point). */
export function bakeV21DeltaSegmentIsKey(bytes: Uint8Array, offset: number): boolean {
  return offset >= 0
    && offset < bytes.byteLength
    && bytes[offset] === FRAME_KEY
    && bakeV21DeltaSegmentByteLength(bytes, offset) > 0;
}

/**
 * Decode the segment starting at `offset`, which must hold
 * exactly `wordCount` words. `prevWords` is the previous
 * frame's words for the channel (required for DELTA,
 * ignored for KEY). The segment's payload must be consumed
 * exactly; anything else is refused as corrupt.
 */
export function decodeBakeV21DeltaSegment(
  bytes: Uint8Array,
  offset: number,
  wordCount: number,
  prevWords: Uint16Array | null,
): BakeV21DeltaSegmentDecodeResult {
  const total = bakeV21DeltaSegmentByteLength(bytes, offset);
  if (total < 0) return fail('デルタセグメントのヘッダが不正です（長さが合いません）。');
  const type = bytes[offset];
  const payloadLength = total - BAKE_V21_DELTA_SEGMENT_HEADER_BYTES;
  const payloadStart = offset + BAKE_V21_DELTA_SEGMENT_HEADER_BYTES;
  const words = new Uint16Array(wordCount);
  if (type === FRAME_KEY) {
    if (payloadLength !== wordCount * 2) {
      return fail(`KEY セグメントのペイロード長が一致しません（${payloadLength}、期待 ${wordCount * 2}）。`);
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < wordCount; i++) words[i] = view.getUint16(payloadStart + i * 2, true);
    return { ok: true, words, keyframe: true, byteLength: total };
  }
  if (prevWords === null) {
    return fail('DELTA セグメントですが前のフレームのワードがありません。対応付けが取れないデルタは拒否します。');
  }
  if (prevWords.length !== wordCount) {
    return fail('DELTA セグメントのワード数が前のフレームと一致しません。');
  }
  let o = payloadStart;
  const payloadEnd = payloadStart + payloadLength;
  const readVarint = (): number | null => {
    let value = 0;
    let shift = 0;
    for (let n = 0; n < 5; n++) {
      if (o >= payloadEnd) return null;
      const b = bytes[o++];
      value += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) return value;
      shift += 7;
    }
    return null; // overlong varint: corrupt
  };
  for (let i = 0; i < wordCount; i++) {
    const zz = readVarint();
    if (zz === null) return fail('DELTA セグメントのデルタが読めません。');
    const v = prevWords[i] + zigzagDecode(zz);
    if (v < 0 || v > 65535) return fail('DELTA セグメントのデルタが u16 の範囲を超えました。セグメントが壊れています。');
    words[i] = v;
  }
  if (o !== payloadEnd) {
    return fail('DELTA セグメントのペイロード長が実読み取りと一致しません。');
  }
  return { ok: true, words, keyframe: false, byteLength: total };
}
