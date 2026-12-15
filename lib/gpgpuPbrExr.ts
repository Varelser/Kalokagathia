/**
 * Minimal OpenEXR writer (export wiring unit 4).
 *
 * The PT export's EXR form needs exactly one shape:
 * uncompressed scanline files, half-float channels, no
 * dependencies. This module writes that shape and reads
 * it back (the reader exists so tests and verification
 * tooling can prove the round trip; it only promises to
 * read what the writer produces).
 *
 * Layout follows the OpenEXR file format: magic, version,
 * header attributes (channels sorted by name, compression
 * "none", data/display windows, increasing line order),
 * a chunk offset table, then one chunk per scanline whose
 * payload is channel-major in alphabetical channel order.
 *
 * New config keys: none (the format key lives in the
 * config; this module is a pure codec).
 */

export interface ExrChannelData {
  name: string;
  /** One value per pixel, row-major, top row first. */
  data: Float32Array;
  /** EXR pixel type (unit J): 'half' (1, the default and
   *  the only type before unit J) or 'float' (2). */
  pixelType?: 'half' | 'float';
}

export interface ExrImage {
  width: number;
  height: number;
  channels: ExrChannelData[];
  /** Extra string header attributes (unit J: the
   *  cryptomatte attribute set). On encode they are
   *  written in name order among the built-ins; decode
   *  returns every string attribute it finds. */
  attributes?: Record<string, string>;
}

/** IEEE 754 float32 -> half bits (round to nearest even). */
export function floatToHalfBits(value: number): number {
  if (Number.isNaN(value)) return 0x7e00;
  const sign = value < 0 || Object.is(value, -0) ? 0x8000 : 0;
  const av = Math.abs(value);
  if (!Number.isFinite(av)) return sign | 0x7c00;
  if (av === 0) return sign;
  // Extract the float32 exponent / mantissa via a view.
  const buf = new DataView(new ArrayBuffer(4));
  buf.setFloat32(0, av);
  const bits = buf.getUint32(0);
  const exp = ((bits >> 23) & 0xff) - 112; // rebiased for half
  const mant = bits & 0x7fffff;
  if (exp <= 0) {
    // Denormal half (or zero): shift the mantissa down.
    if (exp < -10) return sign;
    const m = mant | 0x800000;
    const shift = 14 - exp;
    let half = m >> shift;
    const rest = m & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    if (rest > halfway || (rest === halfway && (half & 1) === 1)) half += 1;
    return sign | half;
  }
  if (exp >= 31) return sign | 0x7c00; // overflow -> inf
  let half = (exp << 10) | (mant >> 13);
  const rest = mant & 0x1fff;
  if (rest > 0x1000 || (rest === 0x1000 && (half & 1) === 1)) {
    half += 1;
    if (half === 0x7c00) return sign | 0x7c00;
  }
  return sign | half;
}

/** Half bits -> float32. */
export function halfBitsToFloat(h: number): number {
  const sign = (h & 0x8000) !== 0 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * (mant / 1024) * Math.pow(2, -14);
  if (exp === 31) return mant === 0 ? sign * Infinity : NaN;
  return sign * (1 + mant / 1024) * Math.pow(2, exp - 15);
}

function pushString(bytes: number[], s: string): void {
  for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i) & 0xff);
}
function pushU32(bytes: number[], v: number): void {
  bytes.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
}
function pushF32(bytes: number[], v: number): void {
  const buf = new DataView(new ArrayBuffer(4));
  buf.setFloat32(0, v);
  pushU32(bytes, buf.getUint32(0));
}
function attribute(bytes: number[], name: string, type: string, value: number[]): void {
  pushString(bytes, name); bytes.push(0);
  pushString(bytes, type); bytes.push(0);
  pushU32(bytes, value.length);
  for (const b of value) bytes.push(b);
}

/** Encode an image as an uncompressed scanline EXR. */
export function encodeExr(image: ExrImage): Uint8Array {
  const { width, height } = image;
  const channels = [...image.channels].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const ch of channels) {
    if (ch.data.length !== width * height) {
      throw new Error(`EXR channel ${ch.name}: expected ${width * height} values, got ${ch.data.length}`);
    }
  }
  const bytes: number[] = [];
  pushU32(bytes, 20000630); // magic
  pushU32(bytes, 2); // version
  // channels attribute
  const chlist: number[] = [];
  for (const ch of channels) {
    pushString(chlist, ch.name); chlist.push(0);
    pushU32(chlist, ch.pixelType === 'float' ? 2 : 1); // pixel type: half 1 / float 2 (unit J)
    chlist.push(0, 0, 0, 0); // pLinear + reserved
    pushU32(chlist, 1); // x sampling
    pushU32(chlist, 1); // y sampling
  }
  chlist.push(0);
  attribute(bytes, 'channels', 'chlist', chlist);
  // The compression and lineOrder attributes carry their
  // own enum types with single-byte values (0 = none /
  // increasing y) — not strings. (Verified against the
  // reference reader in ImageMagick/OpenEXR 3.5.4.)
  attribute(bytes, 'compression', 'compression', [0]);
  // Unit J: caller-supplied string attributes, written in
  // name order. The built-in attributes are already in
  // name order and the cryptomatte names sort between
  // 'compression' and 'dataWindow', so extras go here.
  const extras = Object.entries(image.attributes ?? {})
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [name, value] of extras) {
    const sb: number[] = [];
    pushString(sb, value);
    attribute(bytes, name, 'string', sb);
  }
  const win: number[] = [];
  pushU32(win, 0); pushU32(win, 0); pushU32(win, width - 1); pushU32(win, height - 1);
  attribute(bytes, 'dataWindow', 'box2i', win);
  attribute(bytes, 'displayWindow', 'box2i', win);
  attribute(bytes, 'lineOrder', 'lineOrder', [0]);
  const par: number[] = []; pushF32(par, 1);
  attribute(bytes, 'pixelAspectRatio', 'float', par);
  const swc: number[] = []; pushF32(swc, 0); pushF32(swc, 0);
  attribute(bytes, 'screenWindowCenter', 'v2f', swc);
  const sww: number[] = []; pushF32(sww, 1);
  attribute(bytes, 'screenWindowWidth', 'float', sww);
  bytes.push(0); // end of header
  // Pre-encode the scanline payloads.
  const chunks: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    const payload: number[] = [];
    for (const ch of channels) {
      for (let x = 0; x < width; x++) {
        if (ch.pixelType === 'float') {
          pushF32(payload, ch.data[y * width + x]);
        } else {
          const h = floatToHalfBits(ch.data[y * width + x]);
          payload.push(h & 0xff, (h >> 8) & 0xff);
        }
      }
    }
    const chunk: number[] = [];
    pushU32(chunk, y);
    pushU32(chunk, payload.length);
    for (const b of payload) chunk.push(b);
    chunks.push(new Uint8Array(chunk));
  }
  let offset = bytes.length + height * 8;
  const offsets: number[] = [];
  for (const c of chunks) { offsets.push(offset); offset += c.length; }
  // Offsets are uint64; values here always fit in 53 bits.
  const head = new Uint8Array(bytes);
  const off = new DataView(new ArrayBuffer(height * 8));
  offsets.forEach((o, i) => { off.setUint32(i * 8, o >>> 0, true); off.setUint32(i * 8 + 4, Math.floor(o / 4294967296), true); });
  const total = head.length + height * 8 + chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  out.set(head, 0);
  out.set(new Uint8Array(off.buffer), head.length);
  let at = head.length + height * 8;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/**
 * Read back a file produced by encodeExr (verification
 * only: uncompressed, half, scanline, increasing y).
 */
export function decodeExr(bytes: Uint8Array): ExrImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 20000630) throw new Error('not an EXR file');
  let pos = 8;
  const readString = (): string => {
    let s = '';
    while (bytes[pos] !== 0) { s += String.fromCharCode(bytes[pos]); pos++; }
    pos++;
    return s;
  };
  let width = 0; let height = 0;
  const channelNames: string[] = [];
  const channelTypes: number[] = [];
  const attributes: Record<string, string> = {};
  for (;;) {
    if (bytes[pos] === 0) { pos++; break; }
    const name = readString();
    const type = readString();
    const size = view.getUint32(pos, true); pos += 4;
    if (name === 'channels') {
      const end = pos + size;
      let p = pos;
      for (;;) {
        let n = '';
        while (bytes[p] !== 0) { n += String.fromCharCode(bytes[p]); p++; }
        p++;
        if (n === '') break;
        channelNames.push(n);
        channelTypes.push(view.getUint32(p, true));
        p += 4 + 4 + 8; // pixel type, pLinear+reserved, sampling x/y
      }
      pos = end;
    } else if (type === 'string') {
      let s = '';
      for (let i = 0; i < size; i++) s += String.fromCharCode(bytes[pos + i]);
      attributes[name] = s;
      pos += size;
    } else if (name === 'dataWindow') {
      width = view.getInt32(pos + 8, true) + 1;
      height = view.getInt32(pos + 12, true) + 1;
      pos += size;
    } else {
      pos += size;
    }
    void type;
  }
  const channels: ExrChannelData[] = channelNames.map((name, i) => {
    const ch: ExrChannelData = { name, data: new Float32Array(width * height) };
    if (channelTypes[i] === 2) ch.pixelType = 'float';
    return ch;
  });
  const tableAt = pos;
  for (let y = 0; y < height; y++) {
    const chunkAt = Number(view.getBigUint64(tableAt + y * 8, true));
    let p = chunkAt + 8;
    for (const ch of channels) {
      for (let x = 0; x < width; x++) {
        if (ch.pixelType === 'float') {
          ch.data[y * width + x] = view.getFloat32(p, true);
          p += 4;
        } else {
          ch.data[y * width + x] = halfBitsToFloat(view.getUint16(p, true));
          p += 2;
        }
      }
    }
  }
  return { width, height, channels, attributes };
}
