/**
 * SOG (Spatially Ordered Gaussians, PlayCanvas) decoding —
 * the reader for the version 3 form, sibling of
 * lib/gaussianSplatIngest.ts (which owns the file-level
 * parse and the landing into splat columns; this module
 * decodes the format's pixel payloads and the bundled
 * archive, and lands nothing by itself).
 *
 * The encoding rules follow the published specification
 * (PlayCanvas developer manual, "The SOG Format", version
 * 3), read from the original when this reader was written:
 *
 *   - A dataset is meta.json plus a set of lossless WebP
 *     images; every property image shares one layout, one
 *     pixel per gaussian in row-major order, and pixels
 *     past meta.count are ignored.
 *   - Positions are 16-bit per axis across the means_l /
 *     means_u pair, dequantized inside a symmetric-log
 *     domain: n = lerp(mins, maxs, q / 65535) per axis and
 *     the position is sign(n) * (exp(|n|) - 1).
 *   - Scales are codebook indices: the codebook holds
 *     log-domain values, the linear scale is exp(value).
 *   - Rotations are a 24-bit exponential map: each byte
 *     maps to (b - 128) / 127, giving a point p in the
 *     unit ball; the quaternion (w, x, y, z) is
 *     (cos(theta), p * sin(theta) / |p|) with
 *     theta = (pi / 2) * |p|.
 *   - sh0's RGB are codebook indices into the DC
 *     coefficients; its A byte is the opacity as
 *     (byte / 204)^2 (values above 1 up to 1.5625 are
 *     representable; the column build clamps to [0, 1],
 *     which is the spec's required posture for a renderer
 *     that does not support over-unity opacity).
 *   - Higher-order SH ride a palette: shN_labels holds a
 *     24-bit palette index per gaussian, shN_centroids
 *     holds 64 entries per row with one pixel per
 *     coefficient, each channel a codebook index into the
 *     shared shN codebook. The degree-1 band is carried
 *     out as sh1 and bands 2/3 as shRest (both in PLY
 *     f_rest order; stage 2, U2-7), mirroring the PLY
 *     reader; a 4-band palette's band 4 is validated and
 *     dropped, as before.
 *   - The frame is the PLY frame (the spec stores
 *     gaussians exactly as trained), so no coordinate
 *     conversion applies here — unlike SPZ.
 *   - Blind data (meta.blind) is application-defined and
 *     is not interpreted; its files are not required.
 *
 * Rejection posture (the ingest discipline): a version
 * other than 3 (version 2 differs in the rotation,
 * opacity and palette encodings), a malformed meta, a
 * missing or size-mismatched image, a codebook that is
 * not 256 finite numbers, a palette label past the
 * palette size, or a non-finite decoded value all return
 * null whole. The bundled form is a ZIP of the same file
 * set; the minimal ZIP reader below accepts stored and
 * deflate entries only, with bounded expansion.
 */

export interface SogImagePixels {
  width: number;
  height: number;
  /** RGBA, row-major, width * height * 4 bytes. */
  data: Uint8ClampedArray;
}

export interface SogDecodedChannels {
  count: number;
  /** 3 per splat. */
  positions: Float32Array;
  /** 3 per splat, linear scale. */
  scales: Float32Array;
  /** 4 per splat, quaternion (x, y, z, w). */
  rotations: Float32Array;
  /** 1 per splat, opacity (may exceed 1; the build clamps). */
  opacities: Float32Array;
  /** 3 per splat, SH degree-0 coefficients (PLY f_dc domain). */
  colorCoefs: Float32Array;
  /** 9 per splat (PLY f_rest order) when a palette with at
   *  least one band is present; otherwise null. */
  sh1: Float32Array | null;
  /** Bands 2/3 coefficients (PLY f_rest order past the
   *  degree-1 band: 15 per splat at 2 bands, 36 at 3 or
   *  4 bands — band 4 is dropped) when a palette with at
   *  least two bands is present; otherwise null. */
  shRest: Float32Array | null;
}

interface SogMeta {
  count: number;
  meansMins: [number, number, number];
  meansMaxs: [number, number, number];
  meansFiles: [string, string];
  scalesCodebook: number[];
  scalesFile: string;
  quatsFile: string;
  sh0Codebook: number[];
  sh0File: string;
  shN: {
    count: number;
    bands: number;
    codebook: number[];
    centroidsFile: string;
    labelsFile: string;
  } | null;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function asVec3(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(isFiniteNumber)) return null;
  return [v[0], v[1], v[2]];
}

function asCodebook(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length !== 256 || !v.every(isFiniteNumber)) return null;
  return v as number[];
}

function asFiles(v: unknown, n: number): string[] | null {
  if (!Array.isArray(v) || v.length !== n) return null;
  if (!v.every((f) => typeof f === 'string' && f.length > 0)) return null;
  return v as string[];
}

/** Parse and validate a SOG meta.json text, or null. */
export function parseSogMeta(text: string): SogMeta | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const m = raw as Record<string, unknown>;
  if (m.version !== 3) return null;
  if (!Number.isInteger(m.count) || (m.count as number) < 1) return null;
  const means = m.means as Record<string, unknown> | undefined;
  const scales = m.scales as Record<string, unknown> | undefined;
  const quats = m.quats as Record<string, unknown> | undefined;
  const sh0 = m.sh0 as Record<string, unknown> | undefined;
  if (!means || !scales || !quats || !sh0) return null;
  const mins = asVec3(means.mins);
  const maxs = asVec3(means.maxs);
  const meansFiles = asFiles(means.files, 2);
  const scalesCodebook = asCodebook(scales.codebook);
  const scalesFiles = asFiles(scales.files, 1);
  const quatsFiles = asFiles(quats.files, 1);
  const sh0Codebook = asCodebook(sh0.codebook);
  const sh0Files = asFiles(sh0.files, 1);
  if (!mins || !maxs || !meansFiles || !scalesCodebook || !scalesFiles || !quatsFiles || !sh0Codebook || !sh0Files) return null;
  let shN: SogMeta['shN'] = null;
  if (m.shN !== undefined && m.shN !== null) {
    const s = m.shN as Record<string, unknown>;
    const codebook = asCodebook(s.codebook);
    const files = asFiles(s.files, 2);
    if (!Number.isInteger(s.count) || (s.count as number) < 1 || (s.count as number) > 0x1000000) return null;
    if (!Number.isInteger(s.bands) || (s.bands as number) < 1 || (s.bands as number) > 4) return null;
    if (!codebook || !files) return null;
    shN = { count: s.count as number, bands: s.bands as number, codebook, centroidsFile: files[0], labelsFile: files[1] };
  }
  return {
    count: m.count as number,
    meansMins: mins,
    meansMaxs: maxs,
    meansFiles: [meansFiles[0], meansFiles[1]],
    scalesCodebook,
    scalesFile: scalesFiles[0],
    quatsFile: quatsFiles[0],
    sh0Codebook,
    sh0File: sh0Files[0],
    shN,
  };
}

const SH_COEFFS_PER_BAND_SET = [3, 8, 15, 24] as const;

/**
 * Decode a validated meta plus its property images (by
 * file name) into PLY-domain channels, or null when the
 * image set does not satisfy the meta.
 */
export function decodeSogPixels(
  meta: SogMeta,
  images: ReadonlyMap<string, SogImagePixels>,
): SogDecodedChannels | null {
  const count = meta.count;
  const meansL = images.get(meta.meansFiles[0]);
  const meansU = images.get(meta.meansFiles[1]);
  const scalesImg = images.get(meta.scalesFile);
  const quatsImg = images.get(meta.quatsFile);
  const sh0Img = images.get(meta.sh0File);
  if (!meansL || !meansU || !scalesImg || !quatsImg || !sh0Img) return null;
  const width = meansL.width;
  const height = meansL.height;
  for (const img of [meansU, scalesImg, quatsImg, sh0Img]) {
    if (img.width !== width || img.height !== height) return null;
    if (img.data.length !== width * height * 4) return null;
  }
  if (meansL.data.length !== width * height * 4) return null;
  if (width * height < count) return null;

  let labelsImg: SogImagePixels | undefined;
  let centroidsImg: SogImagePixels | undefined;
  let coeffsPerChannel = 0;
  if (meta.shN) {
    labelsImg = images.get(meta.shN.labelsFile);
    centroidsImg = images.get(meta.shN.centroidsFile);
    if (!labelsImg || !centroidsImg) return null;
    if (labelsImg.width !== width || labelsImg.height !== height) return null;
    coeffsPerChannel = SH_COEFFS_PER_BAND_SET[meta.shN.bands - 1];
    if (centroidsImg.width !== 64 * coeffsPerChannel) return null;
    if (centroidsImg.height < Math.ceil(meta.shN.count / 64)) return null;
    if (centroidsImg.data.length !== centroidsImg.width * centroidsImg.height * 4) return null;
  }

  const positions = new Float32Array(count * 3);
  const scales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);
  const opacities = new Float32Array(count);
  const colorCoefs = new Float32Array(count * 3);
  const sh1 = meta.shN ? new Float32Array(count * 9) : null;
  const shRestPerChannel = coeffsPerChannel > 3 ? Math.min(coeffsPerChannel, 15) - 3 : 0;
  const shRest = shRestPerChannel > 0 ? new Float32Array(count * shRestPerChannel * 3) : null;

  const mins = meta.meansMins;
  const maxs = meta.meansMaxs;
  for (let i = 0; i < count; i++) {
    const px = i * 4;
    for (let k = 0; k < 3; k++) {
      const q = (meansU.data[px + k] << 8) | meansL.data[px + k];
      const n = mins[k] + (maxs[k] - mins[k]) * (q / 65535);
      positions[i * 3 + k] = Math.sign(n) * (Math.exp(Math.abs(n)) - 1);
      scales[i * 3 + k] = Math.exp(meta.scalesCodebook[scalesImg.data[px + k]]);
      colorCoefs[i * 3 + k] = meta.sh0Codebook[sh0Img.data[px + k]];
    }
    opacities[i] = (sh0Img.data[px + 3] / 204) ** 2;

    const ex = (quatsImg.data[px] - 128) / 127;
    const ey = (quatsImg.data[px + 1] - 128) / 127;
    const ez = (quatsImg.data[px + 2] - 128) / 127;
    const r = Math.hypot(ex, ey, ez);
    const theta = (Math.PI / 2) * r;
    const k = r > 0 ? Math.sin(theta) / r : 0;
    rotations[i * 4] = ex * k;
    rotations[i * 4 + 1] = ey * k;
    rotations[i * 4 + 2] = ez * k;
    rotations[i * 4 + 3] = Math.cos(theta);

    if (sh1 && meta.shN && labelsImg && centroidsImg) {
      const label = labelsImg.data[px] | (labelsImg.data[px + 1] << 8) | (labelsImg.data[px + 2] << 16);
      if (label >= meta.shN.count) return null;
      const rowY = Math.floor(label / 64);
      const baseU = (label % 64) * coeffsPerChannel;
      for (let j = 0; j < 3; j++) {
        const cpx = (rowY * centroidsImg.width + baseU + j) * 4;
        sh1[i * 9 + j] = meta.shN.codebook[centroidsImg.data[cpx]];
        sh1[i * 9 + 3 + j] = meta.shN.codebook[centroidsImg.data[cpx + 1]];
        sh1[i * 9 + 6 + j] = meta.shN.codebook[centroidsImg.data[cpx + 2]];
      }
      if (shRest) {
        for (let j = 3; j < 3 + shRestPerChannel; j++) {
          const cpx = (rowY * centroidsImg.width + baseU + j) * 4;
          const dst = i * shRestPerChannel * 3 + (j - 3);
          shRest[dst] = meta.shN.codebook[centroidsImg.data[cpx]];
          shRest[dst + shRestPerChannel] = meta.shN.codebook[centroidsImg.data[cpx + 1]];
          shRest[dst + shRestPerChannel * 2] = meta.shN.codebook[centroidsImg.data[cpx + 2]];
        }
      }
    }
  }
  return { count, positions, scales, rotations, opacities, colorCoefs, sh1, shRest };
}

/* ---------------- bundled form (ZIP) ---------------- */

const ZIP_ENTRY_CAP = 64 * 1024 * 1024;
const ZIP_TOTAL_CAP = 128 * 1024 * 1024;

async function inflateRawCapped(bytes: Uint8Array, cap: number): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  const transform = new DecompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>;
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(transform).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Unpack a bundled SOG (a ZIP of the file set) into a
 * name → bytes map, or null when the archive is not an
 * acceptable single-disk, unencrypted ZIP with stored or
 * deflate entries. Entries with path separators are
 * rejected (the bundled form keeps its files at the
 * archive root); directory entries are skipped.
 */
export async function unzipSogBundle(bytes: Uint8Array): Promise<Map<string, Uint8Array> | null> {
  if (!bytes || bytes.length < 22) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: scan the tail for its signature.
  let eocd = -1;
  const scanFloor = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= scanFloor; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) return null;
  const entryCount = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (entryCount === 0 || cdOffset >= bytes.length) return null;

  const out = new Map<string, Uint8Array>();
  let total = 0;
  let p = cdOffset;
  const decoder = new TextDecoder();
  for (let e = 0; e < entryCount; e++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) return null;
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const uncompressedSize = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const diskStart = view.getUint16(p + 34, true);
    const localOffset = view.getUint32(p + 42, true);
    if (diskStart !== 0 || (flags & 0x1) !== 0) return null;
    if (method !== 0 && method !== 8) return null;
    if (uncompressedSize > ZIP_ENTRY_CAP) return null;
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (name.length === 0 || name.includes('/') || name.includes('\\') || name === '.' || name === '..') return null;
    if (out.has(name)) return null;
    // Local header: data follows its own name/extra fields.
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) return null;
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compressedSize > bytes.length) return null;
    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    let data: Uint8Array | null;
    if (method === 0) {
      data = new Uint8Array(raw);
    } else {
      try {
        data = await inflateRawCapped(raw, ZIP_ENTRY_CAP);
      } catch {
        return null;
      }
    }
    if (!data || data.length !== uncompressedSize) return null;
    total += data.length;
    if (total > ZIP_TOTAL_CAP) return null;
    out.set(name, data);
  }
  return out;
}
