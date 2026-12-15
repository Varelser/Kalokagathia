/**
 * Phase B unit C: Radiance RGBE (.hdr) decoding and HDRI
 * environment preparation for the PBR path tracer.
 *
 * Self-written on purpose (no decoder dependency), mirroring
 * the EXPORT4 unit's minimal EXR writer: the reader covers
 * the RGBE variant only (the XYZE variant is rejected), in
 * both the flat form and the per-scanline RLE form.
 *
 * The mip chain built here is a plain box filter. It is NOT
 * a GGX prefilter (PMREM): rough reflections blur
 * isotropically. That stage split is recorded in the unit C
 * placement sheet; a GGX prefilter pass is a follow-up
 * candidate.
 */

export interface DecodedHdrImage {
  width: number;
  height: number;
  /** Linear RGB, row-major, top scanline first (the file's
   *  own order); 3 floats per pixel. */
  data: Float32Array;
}

export interface EnvMipLevel {
  width: number;
  height: number;
  /** RGBA half floats (the alpha channel is 1.0). */
  data: Uint16Array;
}

export interface EnvMipChain {
  width: number;
  height: number;
  levels: EnvMipLevel[];
}

/** Widest environment the renderer accepts; wider inputs are
 *  box-downscaled while the chain is built (a texture-memory
 *  guard recorded in the placement sheet, not a render
 *  quality setting). */
export const PBR_ENV_MAX_WIDTH = 4096;

/** Decode a Radiance RGBE (.hdr) image. Throws on anything
 *  outside the supported subset (XYZE files, unsupported
 *  orientations, truncated data). */
export function decodeRadianceHdr(bytes: Uint8Array): DecodedHdrImage {
  let pos = 0;
  const decoder = new TextDecoder('ascii');
  const readLine = (): string => {
    const start = pos;
    while (pos < bytes.length && bytes[pos] !== 0x0a) pos++;
    const line = decoder.decode(bytes.subarray(start, pos));
    pos++; // consume the newline
    return line;
  };
  const magic = readLine();
  if (!magic.startsWith('#?')) throw new Error('hdr: missing #? magic line');
  let format = '';
  for (;;) {
    if (pos >= bytes.length) throw new Error('hdr: truncated header');
    const line = readLine();
    if (line === '') break;
    if (line.startsWith('FORMAT=')) format = line.slice('FORMAT='.length).trim();
  }
  if (format !== '32-bit_rle_rgbe') {
    throw new Error(`hdr: unsupported FORMAT "${format}" (RGBE only)`);
  }
  const resLine = readLine().trim();
  const m = /^-Y (\d+) \+X (\d+)$/.exec(resLine);
  if (!m) throw new Error(`hdr: unsupported resolution line "${resLine}"`);
  const height = parseInt(m[1], 10);
  const width = parseInt(m[2], 10);
  if (width < 1 || height < 1) throw new Error('hdr: empty image');
  const data = new Float32Array(width * height * 3);
  const scan = new Uint8Array(width * 4);
  const flat = width < 8 || width >= 32768;
  for (let y = 0; y < height; y++) {
    if (flat) {
      const need = width * 4;
      if (pos + need > bytes.length) throw new Error('hdr: truncated pixel data');
      scan.set(bytes.subarray(pos, pos + need));
      pos += need;
    } else {
      if (pos + 4 > bytes.length) throw new Error('hdr: truncated scanline');
      if (bytes[pos] !== 2 || bytes[pos + 1] !== 2 || (bytes[pos + 2] & 0x80) !== 0) {
        throw new Error('hdr: bad RLE scanline marker');
      }
      const w = (bytes[pos + 2] << 8) | bytes[pos + 3];
      if (w !== width) throw new Error('hdr: RLE scanline width mismatch');
      pos += 4;
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        while (x < width) {
          if (pos >= bytes.length) throw new Error('hdr: truncated RLE data');
          const count = bytes[pos++];
          if (count > 128) {
            const run = count - 128;
            if (pos >= bytes.length) throw new Error('hdr: truncated RLE run');
            const v = bytes[pos++];
            for (let i = 0; i < run; i++) scan[x++ * 4 + ch] = v;
          } else {
            if (pos + count > bytes.length) throw new Error('hdr: truncated RLE literal');
            for (let i = 0; i < count; i++) scan[x++ * 4 + ch] = bytes[pos++];
          }
        }
      }
    }
    for (let x = 0; x < width; x++) {
      const o = x * 4;
      const e = scan[o + 3];
      const di = (y * width + x) * 3;
      if (e === 0) {
        data[di] = 0;
        data[di + 1] = 0;
        data[di + 2] = 0;
      } else {
        // Radiance reconstruction: (mantissa + 0.5) * 2^(e - 136).
        const f = Math.pow(2, e - (128 + 8));
        data[di] = (scan[o] + 0.5) * f;
        data[di + 1] = (scan[o + 1] + 0.5) * f;
        data[di + 2] = (scan[o + 2] + 0.5) * f;
      }
    }
  }
  return { width, height, data };
}

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

/** Convert one float32 to a float16 bit pattern (round to
 *  nearest even, subnormals included). */
export function float32ToFloat16(value: number): number {
  f32Scratch[0] = value;
  const x = u32Scratch[0];
  const sign = (x >>> 16) & 0x8000;
  const expField = (x >>> 23) & 0xff;
  const frac = x & 0x7fffff;
  if (expField === 0xff) return sign | 0x7c00 | (frac !== 0 ? 0x0200 : 0);
  const exp = expField - 112; // rebias 127 -> 15
  if (exp >= 31) return sign | 0x7c00;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const mant = frac | 0x800000;
    const shift = 14 - exp;
    const rem = mant & ((1 << shift) - 1);
    const half = mant >> shift;
    const halfway = 1 << (shift - 1);
    if (rem > halfway || (rem === halfway && (half & 1) === 1)) return sign | (half + 1);
    return sign | half;
  }
  const rem = frac & 0x1fff;
  let half = (exp << 10) | (frac >> 13);
  if (rem > 0x1000 || (rem === 0x1000 && (half & 1) === 1)) half += 1;
  return sign | half;
}

/** Box-halve an RGB float image (wraps in x — the equirect
 *  seam — and clamps in y). */
function boxHalve(src: Float32Array, w: number, h: number, nw: number, nh: number): Float32Array {
  const out = new Float32Array(nw * nh * 3);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.min(h - 1, y * 2);
    const y1 = Math.min(h - 1, y * 2 + 1);
    for (let x = 0; x < nw; x++) {
      const x0 = (x * 2) % w;
      const x1 = (x * 2 + 1) % w;
      const o = (y * nw + x) * 3;
      const i00 = (y0 * w + x0) * 3;
      const i10 = (y0 * w + x1) * 3;
      const i01 = (y1 * w + x0) * 3;
      const i11 = (y1 * w + x1) * 3;
      for (let c = 0; c < 3; c++) {
        out[o + c] = (src[i00 + c] + src[i10 + c] + src[i01 + c] + src[i11 + c]) * 0.25;
      }
    }
  }
  return out;
}

function toHalfRgba(src: Float32Array, w: number, h: number): Uint16Array {
  const out = new Uint16Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    out[i * 4] = float32ToFloat16(src[i * 3]);
    out[i * 4 + 1] = float32ToFloat16(src[i * 3 + 1]);
    out[i * 4 + 2] = float32ToFloat16(src[i * 3 + 2]);
    out[i * 4 + 3] = 0x3c00; // alpha 1.0
  }
  return out;
}

/** Build the environment mip chain: inputs wider than
 *  PBR_ENV_MAX_WIDTH are box-downscaled first, then the
 *  chain halves (box filter) down to 1x1. Levels are RGBA
 *  half floats, ready for writeTexture. */
export function buildEnvMipChain(width: number, height: number, data: Float32Array): EnvMipChain {
  let w = Math.max(1, Math.floor(width));
  let h = Math.max(1, Math.floor(height));
  if (data.length < w * h * 3) throw new Error('env: pixel data shorter than width*height*3');
  let src = data;
  while (w > PBR_ENV_MAX_WIDTH) {
    const nw = Math.max(1, w >> 1);
    const nh = Math.max(1, h >> 1);
    src = boxHalve(src, w, h, nw, nh);
    w = nw;
    h = nh;
  }
  const levels: EnvMipLevel[] = [];
  let cw = w;
  let ch = h;
  let cur = src;
  for (;;) {
    levels.push({ width: cw, height: ch, data: toHalfRgba(cur, cw, ch) });
    if (cw === 1 && ch === 1) break;
    const nw = Math.max(1, cw >> 1);
    const nh = Math.max(1, ch >> 1);
    cur = boxHalve(cur, cw, ch, nw, nh);
    cw = nw;
    ch = nh;
  }
  return { width: w, height: h, levels };
}
