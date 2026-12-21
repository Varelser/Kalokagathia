import { findSpzCompressionBlobs, parseGlb, readSplats, SH_DEGREE_0_BASIS } from './gaussianSplattingExport';
import {
  buildSplatColumnsFromChannels,
  type SplatColumns,
} from './gpgpuSplatColumns';
import type { DataTable } from './dataTable';
import { decodeSpzPacked, decodeSpzStreams, type SpzDecodedChannels } from './gaussianSplatSpz';
import { decompressSpzV4Container, readSpzV4Container, spzV4Capability } from './gaussianSplatSpzV4';
import {
  decodeSogPixels,
  parseSogMeta,
  unzipSogBundle,
  type SogImagePixels,
} from './gaussianSplatSog';

/**
 * Gaussian splat file ingest (GS-15 premise work) — the
 * Layer 3 input side for the splat columns form, sibling of
 * lib/gpgpuSplatColumns.ts (which by its own scope statement
 * reads no file formats). Four formats land in the same
 * splat-columns store the table path feeds:
 *
 *   - Classical 3DGS PLY (ascii 1.0 or binary_little_endian
 *     1.0): the only reader in the tree carrying the 3DGS
 *     conversion rules — scale_* are LOG scales (exp),
 *     opacity is a LOGIT (sigmoid), f_dc_* are SH degree-0
 *     coefficients (colour = coef * SH_DEGREE_0_BASIS + 0.5),
 *     and rot_* are stored w-first (rot_0 is the scalar
 *     part, the Inria reference layout) while the payload
 *     quaternion is (x, y, z, w).
 *   - KHR_gaussian_splatting GLB: the reader
 *     (lib/gaussianSplattingExport.ts parseGlb / readSplats)
 *     covers the ratified attribute surface — quantized
 *     accessors, every splat primitive in the file, SH
 *     degrees 1-3 (degree 1 kept, 2/3 validated and
 *     dropped). The GLB form is linear-scale /
 *     normalised-opacity already, so no exp / sigmoid
 *     applies there. A primitive carrying the draft
 *     SPZ-compression child extension is decoded from its
 *     blob through the SPZ path below (raw streams on the
 *     synchronous path, gzip streams on the async one).
 *   - SPZ (Niantic), gzip form (versions 1–3): the packed
 *     decoder (lib/gaussianSplatSpz.ts) produces PLY-domain
 *     channels (RUB→RDF frame conversion applied there),
 *     so this path applies the same conversions as the PLY
 *     path — exp on the log scales, colour from the
 *     degree-0 coefficients; the opacity needs no sigmoid
 *     because the packed byte already sits in the sigmoid
 *     domain (opacity = byte / 255 exactly). The gzip step
 *     is asynchronous (DecompressionStream), so this path
 *     and the async dispatch below return promises.
 *   - SOG (PlayCanvas), version 3, bundled form (a ZIP
 *     of meta.json plus lossless WebP property images):
 *     the decoder (lib/gaussianSplatSog.ts) produces
 *     PLY-domain channels — the format stores gaussians
 *     in the PLY frame, so no coordinate conversion
 *     applies — and this path applies the PLY path's
 *     conversions (colour from the degree-0
 *     coefficients; the scales arrive already linear
 *     from the codebook, the opacity already
 *     normalised). WebP pixel decoding is asynchronous
 *     and platform-provided (see decodeSogImageDefault),
 *     so this path also returns a promise. The
 *     unbundled form (a meta.json plus its images as
 *     separate files) shares the same decode through
 *     parseGaussianSplatSogSet.
 *
 * Both paths also derive the per-splat single-coefficient
 * SH (shY) the GS-15 monochrome path consumes:
 *
 *   shY = 0.2126 * f_dc_0 + 0.7152 * f_dc_1 + 0.0722 * f_dc_2
 *
 * (the Rec.709-weighted sum of the degree-0 coefficients —
 * i.e. (Y - 0.5) / SH_DEGREE_0_BASIS where Y is the Rec.709
 * luminance of the reconstructed DC colour, so the draw
 * variant recovers Y = shY * SH_DEGREE_0_BASIS + 0.5 and
 * the colour / monochrome luminance agreement is zero by
 * construction). shY rides the colour payload's fourth
 * component (see SplatColumns.hasShY) — no extra texture.
 *
 * Retention: the payloads are the only per-splat arrays the
 * built set keeps. The retained source table's rows are a
 * LAZY VIEW over the payloads (the GS-14 BIN ingest's
 * pattern in lib/attrPointCloudBin.ts): a row materialises
 * from the payload texel on access, so no row arrays and no
 * second copy of the channels are held. The table carries
 * the CONVERTED values under the columns module's own names
 * (x / y / z, scaleX.., quatX.., opacity, colorR.., shY —
 * plus sh1_0..8 when the file carried degree-1
 * coefficients, and shrest_0.. when it carried bands
 * 2/3), so the splat edit path reads it exactly
 * like a table-built set's table and an edit rebuild
 * carries the SH channels instead of dropping them.
 *
 * Limits and failure behaviour (the GS-14 discipline): the
 * splat count is capped at SPLAT_INGEST_MAX_SPLATS and an
 * over-cap file is REJECTED whole (null) — never silently
 * truncated. A missing required property, a non-finite
 * value in any required channel, an empty vertex element,
 * and a structurally broken file are likewise rejected
 * whole. SPLAT_COLUMNS_MAX_ROWS (8,192) does NOT apply
 * here: it caps the DataTable path, whose retention is row
 * arrays; this path's retention is the payloads only (64
 * bytes per splat), so its cap is set by the payload /
 * sort-grid scale instead (see the constant below).
 */

/** Ingest cap: the flagship texture capacity (1024 × 1024,
 *  the GS-14 BIN precedent's ATTR_BIN_MAX_POINTS). At the
 *  cap the four payloads hold 1,048,576 × 64 B = 64 MiB,
 *  the payload side is 1024 and the pow2 sort side is 1024.
 *  Standard 3DGS datasets (roughly 100k–1M splats) fit;
 *  anything larger is rejected whole rather than cut. */
export const SPLAT_INGEST_MAX_SPLATS = 1_048_576;

/** Column names of the retained source table (the columns
 *  module's conventions, plus the shY column). */
export const GAUSSIAN_SPLAT_TABLE_COLUMNS: readonly string[] = [
  'x', 'y', 'z',
  'scaleX', 'scaleY', 'scaleZ',
  'quatX', 'quatY', 'quatZ', 'quatW',
  'opacity',
  'colorR', 'colorG', 'colorB',
  'shY',
];

/** Degree-1 SH coefficient columns, appended to the
 *  retained table's columns when the source carried
 *  coefficients (FIX-S3-SHEDIT: without them an edit
 *  rebuild had no way to carry sh1 and dropped it
 *  silently). Names are the sh1 channel indices in the
 *  payload's f_rest order. */
export const GAUSSIAN_SPLAT_TABLE_SH1_COLUMNS: readonly string[] = [
  'sh1_0', 'sh1_1', 'sh1_2', 'sh1_3', 'sh1_4',
  'sh1_5', 'sh1_6', 'sh1_7', 'sh1_8',
];

/** Bands 2/3 SH coefficient columns (stage 2, U2-7),
 *  appended after the sh1 columns when the source carried
 *  bands 2/3: the shRest channel's indices in f_rest
 *  order (channel-major past the degree-1 band). A
 *  degree-2 set carries the first 15, a degree-3 set all
 *  36. */
export const GAUSSIAN_SPLAT_TABLE_SHREST_COLUMNS: readonly string[] = [
  'shrest_0', 'shrest_1', 'shrest_2', 'shrest_3', 'shrest_4',
  'shrest_5', 'shrest_6', 'shrest_7', 'shrest_8', 'shrest_9',
  'shrest_10', 'shrest_11', 'shrest_12', 'shrest_13', 'shrest_14',
  'shrest_15', 'shrest_16', 'shrest_17', 'shrest_18', 'shrest_19',
  'shrest_20', 'shrest_21', 'shrest_22', 'shrest_23', 'shrest_24',
  'shrest_25', 'shrest_26', 'shrest_27', 'shrest_28', 'shrest_29',
  'shrest_30', 'shrest_31', 'shrest_32', 'shrest_33', 'shrest_34',
  'shrest_35',
];

const REC709 = [0.2126, 0.7152, 0.0722] as const;

function sigmoid(v: number): number {
  return 1 / (1 + Math.exp(-v));
}

/* ---------------- retained table (lazy rows) ---------------- */

function rowIndex(prop: string | symbol, count: number): number {
  if (typeof prop !== 'string') return -1;
  const i = Number(prop);
  return Number.isInteger(i) && i >= 0 && i < count && String(i) === prop ? i : -1;
}

/**
 * The retained source table for an ingested set: real
 * columns / mins / maxs, rows a lazy view over the built
 * payloads (texel i = splat i). `holder.built` is set by
 * the caller immediately after the build returns; rows are
 * only ever read through the built set (the splat edit
 * path), by which time the holder is filled. mins / maxs
 * are filled in place from the payloads at the same moment
 * (fillTableStats).
 */
function makeIngestedTable(count: number, holder: { built: SplatColumns | null }, hasSh1 = false, shRestPerSplat = 0): DataTable {
  const columns = [
    ...GAUSSIAN_SPLAT_TABLE_COLUMNS,
    ...(hasSh1 ? GAUSSIAN_SPLAT_TABLE_SH1_COLUMNS : []),
    ...GAUSSIAN_SPLAT_TABLE_SHREST_COLUMNS.slice(0, shRestPerSplat),
  ];
  const backing: (number[] | undefined)[] = Array.from({ length: count });
  const rows = new Proxy(backing, {
    get(target, prop, receiver) {
      const i = rowIndex(prop, count);
      if (i >= 0) {
        const b = holder.built;
        if (!b) return new Array(columns.length).fill(null);
        const c = b.centerData;
        const p = b.paramData;
        const r = b.rotData;
        const col = b.colorData;
        const row: (number | null)[] = [
          c[i * 4], c[i * 4 + 1], c[i * 4 + 2],
          p[i * 4], p[i * 4 + 1], p[i * 4 + 2],
          r[i * 4], r[i * 4 + 1], r[i * 4 + 2], r[i * 4 + 3],
          p[i * 4 + 3],
          col[i * 4], col[i * 4 + 1], col[i * 4 + 2],
          col[i * 4 + 3],
        ];
        if (hasSh1) {
          // Undo the payload's texel transpose: coefficient
          // j (f_rest order) sits at texel (j % 3), component
          // floor(j / 3) of the splat's 3 sh1 texels.
          const sh1 = b.sh1Data;
          for (let j = 0; j < 9; j++) {
            row.push(sh1 ? sh1[(i * 3 + (j % 3)) * 4 + Math.floor(j / 3)] : null);
          }
        }
        if (shRestPerSplat > 0) {
          // Undo the shRest payload's block transpose:
          // rest index m = c * restPerChannel + t sits at
          // block texel t (three texels per block row),
          // component c (see lib/gpgpuSplatColumns.ts).
          const rest = b.shRestData;
          const restPerChannel = shRestPerSplat / 3;
          const rowsPerSplat = Math.ceil(restPerChannel / 3);
          const texSize = b.texSize;
          for (let m = 0; m < shRestPerSplat; m++) {
            const c = Math.floor(m / restPerChannel);
            const t = m % restPerChannel;
            const x = (i % texSize) * 3 + (t % 3);
            const y = Math.floor(i / texSize) * rowsPerSplat + Math.floor(t / 3);
            row.push(rest ? rest[(y * texSize * 3 + x) * 4 + c] : null);
          }
        }
        return row;
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      if (rowIndex(prop, count) >= 0) return true;
      return Reflect.has(target, prop);
    },
  }) as unknown as (number | null)[][];
  return {
    columns,
    rows,
    mins: new Array(columns.length).fill(0),
    maxs: new Array(columns.length).fill(0),
  };
}

/** Fill the retained table's mins / maxs from the payloads. */
function fillTableStats(table: DataTable, built: SplatColumns): void {
  const count = built.count;
  const mins = table.mins;
  const maxs = table.maxs;
  mins.fill(Infinity);
  maxs.fill(-Infinity);
  const visit = (j: number, v: number) => {
    if (v < mins[j]) mins[j] = v;
    if (v > maxs[j]) maxs[j] = v;
  };
  for (let i = 0; i < count; i++) {
    visit(0, built.centerData[i * 4]);
    visit(1, built.centerData[i * 4 + 1]);
    visit(2, built.centerData[i * 4 + 2]);
    visit(3, built.paramData[i * 4]);
    visit(4, built.paramData[i * 4 + 1]);
    visit(5, built.paramData[i * 4 + 2]);
    visit(6, built.rotData[i * 4]);
    visit(7, built.rotData[i * 4 + 1]);
    visit(8, built.rotData[i * 4 + 2]);
    visit(9, built.rotData[i * 4 + 3]);
    visit(10, built.paramData[i * 4 + 3]);
    visit(11, built.colorData[i * 4]);
    visit(12, built.colorData[i * 4 + 1]);
    visit(13, built.colorData[i * 4 + 2]);
    visit(14, built.colorData[i * 4 + 3]);
  }
  for (let j = 0; j < mins.length; j++) {
    if (!Number.isFinite(mins[j])) mins[j] = 0;
    if (!Number.isFinite(maxs[j])) maxs[j] = 0;
  }
}

export interface IngestChannels {
  positions: Float32Array;
  scales: Float32Array;
  rotations: Float32Array;
  opacities: Float32Array;
  colors: Float32Array;
  shY: Float32Array;
  /** Degree-1 SH coefficients (9 per splat, PLY f_rest
   *  order); null when the source carries none (colour
   *  bundle S5, stage 1 — PLY only, GLB passes null). */
  sh1: Float32Array | null;
  /** Bands 2/3 SH coefficients (PLY f_rest order past
   *  the degree-1 band: 15 per splat at degree 2, 36 at
   *  degree 3); null when the source carries none
   *  (stage 2, U2-7). */
  shRest: Float32Array | null;
}

/** Assemble the column set from converted channels. */
function buildFromChannels(channels: IngestChannels, version: number): SplatColumns | null {
  // FIX-S3-INGEST: the raw-side finiteness checks run on
  // the pre-conversion values (Float64 PLY rows, stored
  // GLB arrays), but the conversions themselves can
  // produce non-finite Float32 values from finite inputs:
  // exp() of a log-scale, a Float64 magnitude beyond the
  // Float32 range, the Rec.709 sum at the range edge.
  // Those used to flow into the column build, where an
  // infinite quaternion became NaN rotation data.
  // Re-validate every converted channel here, at the one
  // point both parse paths pass through, with the same
  // rejection posture as the raw checks (null).
  for (const arr of [
    channels.positions, channels.scales, channels.rotations,
    channels.opacities, channels.colors, channels.shY,
    ...(channels.sh1 ? [channels.sh1] : []),
    ...(channels.shRest ? [channels.shRest] : []),
  ]) {
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) return null;
    }
  }
  const count = channels.opacities.length;
  const holder: { built: SplatColumns | null } = { built: null };
  const table = makeIngestedTable(
    count, holder, channels.sh1 != null,
    channels.shRest ? channels.shRest.length / count : 0,
  );
  const built = buildSplatColumnsFromChannels({ ...channels, table }, version);
  if (!built) return null;
  holder.built = built;
  fillTableStats(table, built);
  return built;
}

/**
 * The ingested-columns build, exported for the streamed
 * SOG reader (lib/gaussianSplatStream.ts), whose chunk
 * channels arrive in the same converted form and land
 * through the same table and finiteness discipline.
 */
export function buildIngestedSplatColumns(channels: IngestChannels, version: number): SplatColumns | null {
  return buildFromChannels(channels, version);
}

/* ---------------- PLY ---------------- */

type PlyScalarType = 'char' | 'uchar' | 'short' | 'ushort' | 'int' | 'uint' | 'float' | 'double';

const PLY_TYPE_SIZES: Record<string, number> = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4, double: 8, float64: 8,
};

interface PlyProperty {
  name: string;
  type: string;
  isList: boolean;
}

interface PlyElement {
  name: string;
  count: number;
  properties: PlyProperty[];
}

const PLY_REQUIRED_PROPS = [
  'x', 'y', 'z',
  'f_dc_0', 'f_dc_1', 'f_dc_2',
  'opacity',
  'scale_0', 'scale_1', 'scale_2',
  'rot_0', 'rot_1', 'rot_2', 'rot_3',
] as const;

/** Locate the end of the ASCII header (the byte just past
 *  the end_header line's newline), or -1. */
function plyHeaderEnd(bytes: Uint8Array): number {
  const marker = 'end_header';
  const limit = Math.min(bytes.length, 65536);
  // FIX-S3-ASCII: the marker must BE a header line (its
  // trimmed content), not a substring anywhere in the
  // first 64 KiB — a comment mentioning end_header used
  // to terminate the header early and misplace the body.
  let lineStart = 0;
  while (lineStart < limit) {
    let lineEnd = lineStart;
    while (lineEnd < bytes.length && bytes[lineEnd] !== 0x0a) lineEnd++;
    let s = lineStart;
    let e = lineEnd;
    while (s < e && (bytes[s] === 0x20 || bytes[s] === 0x09 || bytes[s] === 0x0d)) s++;
    while (e > s && (bytes[e - 1] === 0x20 || bytes[e - 1] === 0x09 || bytes[e - 1] === 0x0d)) e--;
    if (e - s === marker.length) {
      let ok = true;
      for (let j = 0; j < marker.length; j++) {
        if (bytes[s + j] !== marker.charCodeAt(j)) { ok = false; break; }
      }
      if (ok) return Math.min(lineEnd + 1, bytes.length);
    }
    if (lineEnd >= bytes.length) break;
    lineStart = lineEnd + 1;
  }
  return -1;
}

/**
 * FIX-S3-ASCII: a streaming token source over the ASCII
 * body. The previous reader decoded the whole body into
 * one string and split it into an array of every token
 * (count x properties strings held at once — a memory
 * blow-up on large ASCII files). This reader decodes in
 * 1 MiB chunks and yields one token at a time; the only
 * retained text is the current chunk plus the token
 * being assembled. Returns null at end of input.
 */
function makeAsciiTokenReader(bytes: Uint8Array, start: number): () => string | null {
  const decoder = new TextDecoder();
  const CHUNK = 1 << 20;
  const isSpace = (code: number) =>
    code === 0x20 || code === 0x09 || code === 0x0a
    || code === 0x0d || code === 0x0b || code === 0x0c;
  let offset = start;
  let text = '';
  let pos = 0;
  let flushed = false;
  return () => {
    const parts: string[] = [];
    let begin = -1;
    for (;;) {
      while (pos < text.length) {
        if (isSpace(text.charCodeAt(pos))) {
          if (begin >= 0) {
            parts.push(text.slice(begin, pos));
            pos++;
            return parts.join('');
          }
          pos++;
        } else {
          if (begin < 0) begin = pos;
          pos++;
        }
      }
      if (begin >= 0) {
        parts.push(text.slice(begin));
        begin = 0;
      }
      if (flushed) return parts.length > 0 ? parts.join('') : null;
      text = '';
      pos = 0;
      if (offset < bytes.length) {
        const end = Math.min(bytes.length, offset + CHUNK);
        text = decoder.decode(bytes.subarray(offset, end), { stream: true });
        offset = end;
      } else {
        text = decoder.decode();
        flushed = true;
      }
    }
  };
}

function readPlyScalar(view: DataView, offset: number, type: string): number {
  switch (type) {
    case 'char': case 'int8': return view.getInt8(offset);
    case 'uchar': case 'uint8': return view.getUint8(offset);
    case 'short': case 'int16': return view.getInt16(offset, true);
    case 'ushort': case 'uint16': return view.getUint16(offset, true);
    case 'int': case 'int32': return view.getInt32(offset, true);
    case 'uint': case 'uint32': return view.getUint32(offset, true);
    case 'float': case 'float32': return view.getFloat32(offset, true);
    case 'double': case 'float64': return view.getFloat64(offset, true);
    default: return NaN;
  }
}

/**
 * Parse a classical 3DGS PLY buffer (ascii 1.0 or
 * binary_little_endian 1.0) into a splat column set with
 * the conversion rules applied, or null when the file is
 * not an acceptable 3DGS PLY (see the header note for the
 * rejection discipline).
 */
export function parseGaussianSplatPly(buffer: ArrayBuffer, version = 0): SplatColumns | null {
  if (!buffer || buffer.byteLength === 0) return null;
  const bytes = new Uint8Array(buffer);
  const headerEnd = plyHeaderEnd(bytes);
  if (headerEnd < 0) return null;
  let headerText = '';
  for (let i = 0; i < headerEnd; i++) headerText += String.fromCharCode(bytes[i]);
  const lines = headerText.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines[0] !== 'ply') return null;
  const formatLine = lines.find((l) => l.startsWith('format '));
  const isAscii = formatLine === 'format ascii 1.0';
  const isBinaryLe = formatLine === 'format binary_little_endian 1.0';
  if (!isAscii && !isBinaryLe) return null;

  const elements: PlyElement[] = [];
  let current: PlyElement | null = null;
  for (const line of lines.slice(1)) {
    if (line.startsWith('element ')) {
      const parts = line.split(/\s+/);
      const count = Number(parts[2]);
      if (!parts[1] || !Number.isInteger(count) || count < 0) return null;
      current = { name: parts[1], count, properties: [] };
      elements.push(current);
    } else if (line.startsWith('property ')) {
      if (!current) return null;
      const parts = line.split(/\s+/);
      if (parts[1] === 'list') {
        if (!PLY_TYPE_SIZES[parts[2]] || !PLY_TYPE_SIZES[parts[3]] || !parts[4]) return null;
        current.properties.push({ name: parts[4], type: parts[3], isList: true });
      } else {
        if (!PLY_TYPE_SIZES[parts[1]] || !parts[2]) return null;
        current.properties.push({ name: parts[2], type: parts[1] as PlyScalarType, isList: false });
      }
    }
  }
  const vertexIndex = elements.findIndex((e) => e.name === 'vertex');
  if (vertexIndex < 0) return null;
  const vertex = elements[vertexIndex];
  if (vertex.count <= 0 || vertex.count > SPLAT_INGEST_MAX_SPLATS) return null;
  if (vertex.properties.some((p) => p.isList)) return null;
  const propIndex = new Map(vertex.properties.map((p, i) => [p.name, i]));
  for (const name of PLY_REQUIRED_PROPS) {
    if (!propIndex.has(name)) return null;
  }
  // Elements before the vertex element are skipped by size
  // (binary) or by token count (ascii); a list property in
  // any of them makes their extent unknowable here.
  for (let e = 0; e < vertexIndex; e++) {
    if (elements[e].properties.some((p) => p.isList)) return null;
  }

  const count = vertex.count;
  const numProps = vertex.properties.length;
  const raw = new Float64Array(count * PLY_REQUIRED_PROPS.length);
  const requiredIdx = PLY_REQUIRED_PROPS.map((name) => propIndex.get(name) as number);
  // SH coefficients past DC (colour bundle S5: stage 1
  // read the degree-1 band; stage 2, U2-7, keeps bands
  // 2/3 as well): read only when the file's f_rest set is
  // complete for a known degree. The PLY layout is
  // channel-major over ALL of a channel's coefficients:
  // degree 1 stores 3 per channel (f_rest_0..8 in R,G,B
  // order), degree 2 stores 8 per channel (24 total),
  // degree 3 stores 15 per channel (45 total) — so a
  // higher-degree file's G/B degree-1 coefficients sit at
  // the channel stride, NOT at f_rest_3..8 (FIX-S3-SHREAD:
  // reading 0..8 verbatim mixed R's higher coefficients
  // into G/B). The full set is read in channel-major
  // order and split below: the first three coefficients
  // of each channel form sh1, the rest form shRest. A
  // file with a partial or unknown-degree set, or any
  // non-finite value in the set, is treated as DC-only
  // rather than rejected (f_rest is optional data — the
  // required set above already passed).
  let restCount = 0;
  while (propIndex.get(`f_rest_${restCount}`) !== undefined) restCount++;
  const restPerChannel = restCount === 9 ? 3 : restCount === 24 ? 8 : restCount === 45 ? 15 : 0;
  const restIdx: number[] = [];
  if (restPerChannel > 0) {
    for (let c = 0; c < 3; c++) {
      for (let k = 0; k < restPerChannel; k++) {
        restIdx.push(propIndex.get(`f_rest_${c * restPerChannel + k}`) as number);
      }
    }
  }
  const restTotal = restPerChannel * 3;
  const rawRest = restTotal > 0 ? new Float64Array(count * restTotal) : null;

  if (isBinaryLe) {
    const rowSize = (el: PlyElement) => el.properties.reduce((sum, p) => sum + PLY_TYPE_SIZES[p.type], 0);
    let offset = headerEnd;
    for (let e = 0; e < vertexIndex; e++) offset += rowSize(elements[e]) * elements[e].count;
    const vertexRowSize = rowSize(vertex);
    if (offset + vertexRowSize * count > bytes.length) return null;
    const propOffsets: number[] = [];
    {
      let acc = 0;
      for (const p of vertex.properties) {
        propOffsets.push(acc);
        acc += PLY_TYPE_SIZES[p.type];
      }
    }
    const allFloat32 = vertex.properties.every((p) => PLY_TYPE_SIZES[p.type] === 4 && (p.type === 'float' || p.type === 'float32'));
    const platformLe = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;
    if (allFloat32 && platformLe && offset % 4 === 0) {
      const floats = new Float32Array(buffer, offset, vertexRowSize * count / 4);
      for (let i = 0; i < count; i++) {
        for (let r = 0; r < PLY_REQUIRED_PROPS.length; r++) {
          raw[i * PLY_REQUIRED_PROPS.length + r] = floats[i * numProps + requiredIdx[r]];
        }
        if (rawRest) {
          for (let k = 0; k < restTotal; k++) rawRest[i * restTotal + k] = floats[i * numProps + restIdx[k]];
        }
      }
    } else {
      const view = new DataView(buffer);
      for (let i = 0; i < count; i++) {
        const rowStart = offset + i * vertexRowSize;
        for (let r = 0; r < PLY_REQUIRED_PROPS.length; r++) {
          const p = vertex.properties[requiredIdx[r]];
          raw[i * PLY_REQUIRED_PROPS.length + r] = readPlyScalar(view, rowStart + propOffsets[requiredIdx[r]], p.type);
        }
        if (rawRest) {
          for (let k = 0; k < restTotal; k++) {
            const p = vertex.properties[restIdx[k]];
            rawRest[i * restTotal + k] = readPlyScalar(view, rowStart + propOffsets[restIdx[k]], p.type);
          }
        }
      }
    }
  } else {
    const nextToken = makeAsciiTokenReader(bytes, headerEnd);
    // EOF is tracked apart from the value NaN
    // (REVIEW2B-S3-6): a token that is absent — the
    // declared body is not there — is not the same as
    // a token that is present but non-finite. A
    // present-but-non-finite f_rest value still drops
    // the set to DC-only (the SHREAD design decision,
    // unchanged); a missing token means the file is
    // truncated, and a structurally broken file is
    // rejected whole (the module's documented stance,
    // and what the binary path's length check already
    // does), wherever in the body the tokens run out.
    let hitEof = false;
    const take = (): number => {
      const token = nextToken();
      if (token === null) {
        hitEof = true;
        return NaN;
      }
      return Number(token);
    };
    // Consume any elements before the vertex element.
    for (let e = 0; e < vertexIndex; e++) {
      const el = elements[e];
      for (let row = 0; row < el.count; row++) {
        for (const p of el.properties) {
          if (p.isList) {
            const n = take();
            if (!Number.isInteger(n) || n < 0) return null;
            for (let k = 0; k < n; k++) take();
          } else {
            take();
          }
        }
      }
    }
    if (hitEof) return null;
    for (let i = 0; i < count; i++) {
      const rowValues = new Float64Array(numProps);
      for (let j = 0; j < numProps; j++) rowValues[j] = take();
      if (hitEof) return null;
      for (let r = 0; r < PLY_REQUIRED_PROPS.length; r++) {
        raw[i * PLY_REQUIRED_PROPS.length + r] = rowValues[requiredIdx[r]];
      }
      if (rawRest) {
        for (let k = 0; k < restTotal; k++) rawRest[i * restTotal + k] = rowValues[restIdx[k]];
      }
    }
  }

  for (let i = 0; i < raw.length; i++) {
    if (!Number.isFinite(raw[i])) return null;
  }

  const R = PLY_REQUIRED_PROPS.length;
  const positions = new Float32Array(count * 3);
  const scales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);
  const opacities = new Float32Array(count);
  const colors = new Float32Array(count * 3);
  const shY = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const base = i * R;
    positions[i * 3] = raw[base];
    positions[i * 3 + 1] = raw[base + 1];
    positions[i * 3 + 2] = raw[base + 2];
    const fdc0 = raw[base + 3];
    const fdc1 = raw[base + 4];
    const fdc2 = raw[base + 5];
    colors[i * 3] = fdc0 * SH_DEGREE_0_BASIS + 0.5;
    colors[i * 3 + 1] = fdc1 * SH_DEGREE_0_BASIS + 0.5;
    colors[i * 3 + 2] = fdc2 * SH_DEGREE_0_BASIS + 0.5;
    shY[i] = REC709[0] * fdc0 + REC709[1] * fdc1 + REC709[2] * fdc2;
    opacities[i] = sigmoid(raw[base + 6]);
    scales[i * 3] = Math.exp(raw[base + 7]);
    scales[i * 3 + 1] = Math.exp(raw[base + 8]);
    scales[i * 3 + 2] = Math.exp(raw[base + 9]);
    // PLY rot_* are w-first: rot_0 = w, rot_1..3 = x, y, z.
    rotations[i * 4] = raw[base + 11];
    rotations[i * 4 + 1] = raw[base + 12];
    rotations[i * 4 + 2] = raw[base + 13];
    rotations[i * 4 + 3] = raw[base + 10];
  }

  // SH coefficients: any non-finite value in the set
  // drops the whole set to DC-only (never a partial
  // read). The split is by channel stride: sh1 takes
  // each channel's first three coefficients, shRest the
  // remaining (restPerChannel - 3) per channel.
  let sh1: Float32Array | null = null;
  let shRest: Float32Array | null = null;
  if (rawRest) {
    let finite = true;
    for (let i = 0; i < rawRest.length; i++) {
      if (!Number.isFinite(rawRest[i])) { finite = false; break; }
    }
    if (finite) {
      sh1 = new Float32Array(count * 9);
      const restPer = restPerChannel - 3;
      if (restPer > 0) shRest = new Float32Array(count * restPer * 3);
      for (let i = 0; i < count; i++) {
        for (let c = 0; c < 3; c++) {
          for (let k = 0; k < 3; k++) {
            sh1[i * 9 + c * 3 + k] = rawRest[i * restTotal + c * restPerChannel + k];
          }
          if (shRest) {
            for (let k = 0; k < restPer; k++) {
              shRest[i * restPer * 3 + c * restPer + k] = rawRest[i * restTotal + c * restPerChannel + 3 + k];
            }
          }
        }
      }
    }
  }
  return buildFromChannels({ positions, scales, rotations, opacities, colors, shY, sh1, shRest }, version);
}

/* ---------------- GLB (KHR_gaussian_splatting) ---------------- */

/** True when the bytes start with the SPZ stream magic. */
function isSpzStream(bytes: Uint8Array): boolean {
  return bytes.length >= 4
    && bytes[0] === 0x4e && bytes[1] === 0x47 && bytes[2] === 0x53 && bytes[3] === 0x50;
}

/**
 * Parse a KHR_gaussian_splatting GLB buffer through the
 * existing reader into a splat column set, or null when
 * the reader rejects the file or the set is unacceptable
 * (over cap / non-finite). The GLB form needs no conversion
 * rules (linear scale, normalised opacity, SH degree-0
 * coefficients read directly); shY is the Rec.709-weighted
 * sum of the degree-0 coefficients, as in the PLY path,
 * and the SH coefficients pass through (degree 1 as
 * sh1, bands 2/3 as shRest). When the file's
 * primitives carry the SPZ-compression child extension,
 * each blob is decoded through the SPZ path instead; the
 * synchronous path accepts raw SPZ streams only — a
 * gzip-wrapped blob needs parseGaussianSplatGlbAsync.
 */
export function parseGaussianSplatGlb(buffer: ArrayBuffer, version = 0): SplatColumns | null {
  if (!buffer || buffer.byteLength === 0) return null;
  let json: ReturnType<typeof parseGlb>['json'];
  let bin: Uint8Array;
  try {
    ({ json, bin } = parseGlb(new Uint8Array(buffer)));
  } catch {
    return null;
  }
  let blobs: Uint8Array[] | null;
  try {
    blobs = findSpzCompressionBlobs(json, bin);
  } catch {
    return null;
  }
  if (blobs) {
    const parts: IngestChannels[] = [];
    for (const blob of blobs) {
      if (!isSpzStream(blob)) return null;
      const channels = spzChannelsFromPacked(blob);
      if (!channels) return null;
      parts.push(channels);
    }
    const joined = concatSplatChannels(parts);
    return joined ? buildFromChannels(joined, version) : null;
  }
  let read: ReturnType<typeof readSplats>;
  try {
    read = readSplats(json, bin);
  } catch {
    return null;
  }
  const count = read.count;
  if (count <= 0 || count > SPLAT_INGEST_MAX_SPLATS) return null;
  for (const arr of [read.positions, read.scales, read.opacities, read.shDegree0, read.rotations]) {
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) return null;
    }
  }
  const shY = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    shY[i] = REC709[0] * read.shDegree0[i * 3]
      + REC709[1] * read.shDegree0[i * 3 + 1]
      + REC709[2] * read.shDegree0[i * 3 + 2];
  }
  if (read.sh1) {
    for (let i = 0; i < read.sh1.length; i++) {
      if (!Number.isFinite(read.sh1[i])) return null;
    }
  }
  if (read.shRest) {
    for (let i = 0; i < read.shRest.length; i++) {
      if (!Number.isFinite(read.shRest[i])) return null;
    }
  }
  return buildFromChannels({
    positions: read.positions,
    scales: read.scales,
    rotations: read.rotations,
    opacities: read.opacities,
    colors: read.colors,
    shY,
    sh1: read.sh1,
    shRest: read.shRest,
  }, version);
}

/**
 * The asynchronous GLB path: identical to
 * parseGaussianSplatGlb, except that SPZ-compression
 * blobs wrapped in gzip (the .spz file form) are also
 * accepted — gunzip is asynchronous, so the synchronous
 * entry above returns null for them.
 */
export async function parseGaussianSplatGlbAsync(buffer: ArrayBuffer, version = 0): Promise<SplatColumns | null> {
  const sync = parseGaussianSplatGlb(buffer, version);
  if (sync) return sync;
  if (!buffer || buffer.byteLength === 0) return null;
  let json: ReturnType<typeof parseGlb>['json'];
  let bin: Uint8Array;
  try {
    ({ json, bin } = parseGlb(new Uint8Array(buffer)));
  } catch {
    return null;
  }
  let blobs: Uint8Array[] | null;
  try {
    blobs = findSpzCompressionBlobs(json, bin);
  } catch {
    return null;
  }
  if (!blobs) return null;
  const parts: IngestChannels[] = [];
  for (const blob of blobs) {
    let raw: Uint8Array | null = blob;
    if (!isSpzStream(blob)) {
      try {
        raw = await gunzipCapped(blob, SPZ_GUNZIP_CAP);
      } catch {
        return null;
      }
      if (!raw) return null;
    }
    const channels = spzChannelsFromPacked(raw);
    if (!channels) return null;
    parts.push(channels);
  }
  const joined = concatSplatChannels(parts);
  return joined ? buildFromChannels(joined, version) : null;
}

/* ---------------- SPZ (gzip form, versions 1–3) ---------------- */

/** Decompressed-size cap for the SPZ gunzip step: the
 *  largest payload the point cap could ever accept (the
 *  widest per-point stride is 92 bytes, at SH degree 4),
 *  plus slack. Anything past it necessarily exceeds the
 *  point cap or is malformed, so the read aborts there
 *  instead of expanding a deflate bomb whole (the
 *  shareLink inflate discipline). */
const SPZ_GUNZIP_CAP = 16 + SPLAT_INGEST_MAX_SPLATS * 92 + (1 << 20);

async function gunzipCapped(bytes: Uint8Array, cap: number): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  const transform = new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>;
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
 * Parse an SPZ file into a splat column set, or null when
 * the file is not an acceptable SPZ or the set is
 * unacceptable (over cap / non-finite — the shared
 * buildFromChannels validation decides). Two forms:
 *
 *   - the version 4 container (plaintext NGSP header,
 *     per-attribute Zstd streams), recognised by the NGSP
 *     magic and read through lib/gaussianSplatSpzV4.ts
 *     (container + codec) and decodeSpzStreams. Anything
 *     else declaring NGSP — a later version, an
 *     extension-bearing or malformed container, a stream
 *     the codec cannot expand in this browser — reads
 *     null here; classifySplatSpzFailure names the
 *     failure for the panel where it can;
 *   - the gzip form (versions 1–3), recognised by the
 *     gzip magic, expanded under the byte cap and read
 *     through decodeSpzPacked.
 */
export async function parseGaussianSplatSpz(buffer: ArrayBuffer, version = 0): Promise<SplatColumns | null> {
  if (!buffer || buffer.byteLength < 2) return null;
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0x4e && bytes[1] === 0x47 && bytes[2] === 0x53 && bytes[3] === 0x50) {
    const container = readSpzV4Container(bytes, SPLAT_INGEST_MAX_SPLATS);
    if (!container) return null;
    const streams = await decompressSpzV4Container(container);
    if (!streams) return null;
    const decoded = decodeSpzStreams(streams, container.numPoints, container.shDegree, container.fractionalBits);
    if (!decoded) return null;
    const channels = spzChannelsFromDecoded(decoded);
    if (!channels) return null;
    return buildFromChannels(channels, version);
  }
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return null;
  let raw: Uint8Array | null;
  try {
    raw = await gunzipCapped(bytes, SPZ_GUNZIP_CAP);
  } catch {
    return null;
  }
  if (!raw) return null;
  const channels = spzChannelsFromPacked(raw);
  if (!channels) return null;
  return buildFromChannels(channels, version);
}

/**
 * Why an .spz file failed to read, in the cases that can
 * be identified positively from the header bytes alone: the
 * SPZ version the file declares, when it lies above the
 * supported 1–3, and — for a version 4 file — whether this
 * browser can run the version 4 reader at all. A version-4
 * file is a well-formed SPZ of a newer form, not a corrupt
 * file, so it must not wear the generic read-failed message
 * (the Streamed SOG reason-code shape in
 * lib/gaussianSplatStream.ts: a positively identified
 * failure is surfaced distinctly, everything else keeps the
 * generic message). Returns
 * { reason: 'unsupported-version', version } for:
 *
 *   - the plaintext header form declaring a version above
 *     4: the file opens with the 'NGSP' magic instead of
 *     the gzip magic, and the version field sits at offset
 *     4, the position both header forms share;
 *   - the gzip form whose decompressed header declares a
 *     version above 3 (expanded with the reader's own
 *     capped gunzip step) — a version 4 header inside the
 *     gzip form is not the version 4 container (which is
 *     the plaintext layout), so it stays unsupported
 *     whatever the browser can run.
 *
 * Returns { reason: 'browser-unsupported', version: 4 }
 * for the plaintext version 4 form when the browser cannot
 * run the version 4 codec (spzV4Capability in
 * lib/gaussianSplatSpzV4.ts) — the file is readable in
 * principle, just not here. Where the codec does run, a
 * version 4 failure lies elsewhere and classifies null.
 *
 * Null for every other input — a truncated header (the
 * version field unreadable), a broken gzip, a non-SPZ file,
 * and a plaintext header declaring a supported version
 * (whose failure lies elsewhere) — so an unidentifiable
 * failure never wears a wrong reason.
 */
export async function classifySplatSpzFailure(
  buffer: ArrayBuffer,
): Promise<{ reason: 'unsupported-version' | 'browser-unsupported'; version: number } | null> {
  if (!buffer || buffer.byteLength < 2) return null;
  const bytes = new Uint8Array(buffer);
  const declaredVersion = (head: Uint8Array): number | null => {
    if (head.length < 8) return null;
    if (head[0] !== 0x4e || head[1] !== 0x47 || head[2] !== 0x53 || head[3] !== 0x50) return null;
    return new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(4, true);
  };
  const plaintext = declaredVersion(bytes);
  if (plaintext !== null) {
    if (plaintext > 4) return { reason: 'unsupported-version', version: plaintext };
    if (plaintext === 4) {
      return (await spzV4Capability()) ? null : { reason: 'browser-unsupported', version: 4 };
    }
    return null;
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    let raw: Uint8Array | null;
    try {
      raw = await gunzipCapped(bytes, SPZ_GUNZIP_CAP);
    } catch {
      return null;
    }
    if (!raw) return null;
    const version = declaredVersion(raw);
    return version !== null && version > 3 ? { reason: 'unsupported-version', version } : null;
  }
  return null;
}

/**
 * Decode one raw SPZ stream (already gunzipped) into
 * ingest channels, or null when the stream is
 * unacceptable. Shared by the .spz file path and the GLB
 * SPZ-compression child path.
 */
function spzChannelsFromPacked(raw: Uint8Array): IngestChannels | null {
  const decoded = decodeSpzPacked(raw);
  if (!decoded) return null;
  return spzChannelsFromDecoded(decoded);
}

/**
 * Convert decoded SPZ channels into ingest channels with
 * the PLY-path conversions applied (exp on the log
 * scales, colour from the degree-0 coefficients,
 * opacity = byte / 255), or null when the set is over
 * the point cap. Shared by the packed (versions 1–3) and
 * stream (version 4) decoders, which produce the same
 * channel shape.
 */
function spzChannelsFromDecoded(decoded: SpzDecodedChannels): IngestChannels | null {
  const count = decoded.count;
  if (count > SPLAT_INGEST_MAX_SPLATS) return null;
  const scales = new Float32Array(count * 3);
  const opacities = new Float32Array(count);
  const colors = new Float32Array(count * 3);
  const shY = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const fdc0 = decoded.colorCoefs[i * 3];
    const fdc1 = decoded.colorCoefs[i * 3 + 1];
    const fdc2 = decoded.colorCoefs[i * 3 + 2];
    colors[i * 3] = fdc0 * SH_DEGREE_0_BASIS + 0.5;
    colors[i * 3 + 1] = fdc1 * SH_DEGREE_0_BASIS + 0.5;
    colors[i * 3 + 2] = fdc2 * SH_DEGREE_0_BASIS + 0.5;
    shY[i] = REC709[0] * fdc0 + REC709[1] * fdc1 + REC709[2] * fdc2;
    opacities[i] = decoded.alphaBytes[i] / 255;
    scales[i * 3] = Math.exp(decoded.logScales[i * 3]);
    scales[i * 3 + 1] = Math.exp(decoded.logScales[i * 3 + 1]);
    scales[i * 3 + 2] = Math.exp(decoded.logScales[i * 3 + 2]);
  }
  return {
    positions: decoded.positions,
    scales,
    rotations: decoded.rotations,
    opacities,
    colors,
    shY,
    sh1: decoded.sh1,
    shRest: decoded.shRest,
  };
}

/**
 * Concatenate per-primitive channel sets into one set
 * (the GLB paths read every splat primitive in a file).
 * The point cap applies to the total; SH degree 1 must
 * be carried by every part or by none. Bands 2/3 follow
 * the same rule, and every part must carry the same
 * per-splat rest length (one degree per set).
 */
function concatSplatChannels(parts: IngestChannels[]): IngestChannels | null {
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  const total = parts.reduce((n, p) => n + p.positions.length / 3, 0);
  if (total <= 0 || total > SPLAT_INGEST_MAX_SPLATS) return null;
  const join = (pick: (p: IngestChannels) => Float32Array): Float32Array => {
    const out = new Float32Array(parts.reduce((n, p) => n + pick(p).length, 0));
    let offset = 0;
    for (const p of parts) {
      out.set(pick(p), offset);
      offset += pick(p).length;
    }
    return out;
  };
  // SH degree 1 is all-or-nothing across the parts, the
  // same rule the attribute reader applies across
  // primitives.
  const sh1Flags = parts.map((p) => p.sh1 !== null);
  if (sh1Flags.some((f) => f) && !sh1Flags.every((f) => f)) return null;
  const restFlags = parts.map((p) => p.shRest !== null);
  if (restFlags.some((f) => f) && !restFlags.every((f) => f)) return null;
  let shRest: Float32Array | null = null;
  if (restFlags[0]) {
    const perSplat = (p: IngestChannels) => (p.shRest as Float32Array).length / (p.positions.length / 3);
    const per = perSplat(parts[0]);
    for (const p of parts) {
      if (perSplat(p) !== per) return null;
    }
    shRest = join((p) => p.shRest as Float32Array);
  }
  return {
    positions: join((p) => p.positions),
    scales: join((p) => p.scales),
    rotations: join((p) => p.rotations),
    opacities: join((p) => p.opacities),
    colors: join((p) => p.colors),
    shY: join((p) => p.shY),
    sh1: sh1Flags[0] ? join((p) => p.sh1 as Float32Array) : null,
    shRest,
  };
}


/* ---------------- SOG (PlayCanvas) ---------------- */

/** The role of a SOG image in the decode: 'index' images
 *  carry codebook / palette indices in their RGB channels
 *  (the sh0 image, the shN centroids and labels images),
 *  so their bytes must survive the decode exactly;
 *  'value' images carry continuous encodings whose real
 *  pixels are opaque. */
export type SogImageRole = 'index' | 'value';

/** A WebP image decoder for the SOG reader: bytes in,
 *  straight (unpremultiplied) RGBA pixels out, or null.
 *  Injectable so tests can supply decoded pixels; the
 *  default is the platform decoder below. The optional
 *  role says whether the image is an index image;
 *  decoders that ignore it keep the pre-role behavior. */
export type SogImageDecoder = (bytes: Uint8Array, role?: SogImageRole) => Promise<SogImagePixels | null>;

interface WebCodecsFrame {
  displayWidth: number;
  displayHeight: number;
  copyTo: (dst: Uint8Array, opts: { format: string }) => Promise<unknown>;
  close?: () => void;
}
interface WebCodecsDecoder {
  decode: () => Promise<{ image: WebCodecsFrame }>;
  close?: () => void;
}

/**
 * WebCodecs image decode. Measured behavior (Chrome's
 * ImageDecoder): copyTo with format 'RGBA' returns
 * premultiplied round-trip values for pixels whose alpha
 * is below 255, so indices carried in RGB do not survive
 * this route; the default decoder below sends index
 * images to the WebGL readback instead. For value images
 * (real pixels opaque) the round trip is the identity.
 */
async function decodeSogImageWebCodecs(bytes: Uint8Array): Promise<SogImagePixels | null> {
  const Ctor = (globalThis as { ImageDecoder?: unknown }).ImageDecoder;
  if (typeof Ctor !== 'function') return null;
  let decoder: WebCodecsDecoder | null = null;
  try {
    decoder = new (Ctor as new (init: { data: Uint8Array; type: string }) => WebCodecsDecoder)(
      { data: bytes, type: 'image/webp' },
    );
    const { image } = await decoder.decode();
    try {
      const width = image.displayWidth;
      const height = image.displayHeight;
      if (!(width > 0) || !(height > 0)) return null;
      const buf = new Uint8Array(width * height * 4);
      await image.copyTo(buf, { format: 'RGBA' });
      return { width, height, data: new Uint8ClampedArray(buf.buffer, 0, buf.byteLength) };
    } finally {
      image.close?.();
    }
  } catch {
    return null;
  } finally {
    try { decoder?.close?.(); } catch { /* already closed */ }
  }
}

/**
 * WebGL readback fallback: the bitmap is uploaded with
 * premultiplication off (the WebGL default) and read back
 * verbatim, so the pixel values stay exact.
 */
async function decodeSogImageWebGl(bytes: Uint8Array): Promise<SogImagePixels | null> {
  if (typeof createImageBitmap === 'undefined' || typeof document === 'undefined') return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(
      new Blob([bytes as BlobPart], { type: 'image/webp' }),
      { premultiplyAlpha: 'none', colorSpaceConversion: 'none' },
    );
  } catch {
    return null;
  }
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    if (!(width > 0) || !(height > 0)) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const gl = canvas.getContext('webgl', { premultipliedAlpha: false }) as WebGLRenderingContext | null;
    if (!gl) return null;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    const out = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    // No row flip: the upload above runs with
    // UNPACK_FLIP_Y_WEBGL off, so texture row 0 holds the
    // image's top row, and readPixels on a framebuffer
    // backed by that texture returns rows starting from
    // texture row 0 (verified against the reference WebP
    // decode: the readback matches the source image row
    // for row). The buffer is already in image row order.
    return { width, height, data: new Uint8ClampedArray(out.buffer, 0, out.byteLength) };
  } catch {
    return null;
  } finally {
    bitmap.close?.();
  }
}

/**
 * The platform WebP decoder for SOG images. Index images
 * go to the WebGL readback first (its pixel values are
 * exact; see decodeSogImageWebCodecs for why WebCodecs
 * cannot carry indices); value images and role-less
 * calls go to WebCodecs first. Each route falls back to
 * the other, and the result is null when the platform
 * offers neither.
 */
export async function decodeSogImageDefault(bytes: Uint8Array, role?: SogImageRole): Promise<SogImagePixels | null> {
  if (role === 'index') {
    return (await decodeSogImageWebGl(bytes)) ?? (await decodeSogImageWebCodecs(bytes));
  }
  return (await decodeSogImageWebCodecs(bytes)) ?? (await decodeSogImageWebGl(bytes));
}

/**
 * Parse an unbundled SOG set — a meta.json text plus a
 * file reader for its images — into a splat column set,
 * or null. This is the shared decode for the bundled form
 * below and the entry the streamed form (lod-meta.json)
 * will build on; the file reader keeps the source (an
 * archive, a folder pick, a fetch) outside the decode.
 */
export async function parseGaussianSplatSogSet(
  metaText: string,
  readFile: (name: string) => Promise<Uint8Array | null>,
  version = 0,
  decodeImage: SogImageDecoder = decodeSogImageDefault,
): Promise<SplatColumns | null> {
  const meta = parseSogMeta(metaText);
  if (!meta) return null;
  if (meta.count > SPLAT_INGEST_MAX_SPLATS) return null;
  const names = [
    meta.meansFiles[0], meta.meansFiles[1], meta.scalesFile,
    meta.quatsFile, meta.sh0File,
    ...(meta.shN ? [meta.shN.centroidsFile, meta.shN.labelsFile] : []),
  ];
  // Decoder roles: the sh0 image and the shN codebook /
  // palette images carry indices in their RGB channels;
  // the rest carry continuous values. Index wins on a
  // name collision.
  const roles = new Map<string, SogImageRole>();
  for (const name of [meta.meansFiles[0], meta.meansFiles[1], meta.scalesFile, meta.quatsFile]) {
    roles.set(name, 'value');
  }
  roles.set(meta.sh0File, 'index');
  if (meta.shN) {
    roles.set(meta.shN.centroidsFile, 'index');
    roles.set(meta.shN.labelsFile, 'index');
  }
  const images = new Map<string, SogImagePixels>();
  for (const name of new Set(names)) {
    const bytes = await readFile(name);
    if (!bytes) return null;
    const pixels = await decodeImage(bytes, roles.get(name));
    if (!pixels) return null;
    images.set(name, pixels);
  }
  const decoded = decodeSogPixels(meta, images);
  if (!decoded) return null;
  const count = decoded.count;
  const colors = new Float32Array(count * 3);
  const shY = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const fdc0 = decoded.colorCoefs[i * 3];
    const fdc1 = decoded.colorCoefs[i * 3 + 1];
    const fdc2 = decoded.colorCoefs[i * 3 + 2];
    colors[i * 3] = fdc0 * SH_DEGREE_0_BASIS + 0.5;
    colors[i * 3 + 1] = fdc1 * SH_DEGREE_0_BASIS + 0.5;
    colors[i * 3 + 2] = fdc2 * SH_DEGREE_0_BASIS + 0.5;
    shY[i] = REC709[0] * fdc0 + REC709[1] * fdc1 + REC709[2] * fdc2;
  }
  return buildFromChannels({
    positions: decoded.positions,
    scales: decoded.scales,
    rotations: decoded.rotations,
    opacities: decoded.opacities,
    colors,
    shY,
    sh1: decoded.sh1,
    shRest: decoded.shRest,
  }, version);
}

/**
 * Parse a bundled SOG file (.sog: a ZIP of the file set)
 * into a splat column set, or null.
 */
export async function parseGaussianSplatSogBundle(
  buffer: ArrayBuffer,
  version = 0,
  decodeImage: SogImageDecoder = decodeSogImageDefault,
): Promise<SplatColumns | null> {
  if (!buffer || buffer.byteLength < 22) return null;
  const files = await unzipSogBundle(new Uint8Array(buffer));
  if (!files) return null;
  const metaBytes = files.get('meta.json');
  if (!metaBytes) return null;
  let metaText: string;
  try {
    metaText = new TextDecoder().decode(metaBytes);
  } catch {
    return null;
  }
  return parseGaussianSplatSogSet(
    metaText,
    async (name) => files.get(name) ?? null,
    version,
    decodeImage,
  );
}

/* ---------------- dispatch ---------------- */

/**
 * Extension dispatch for the Data Source file input (the
 * GS-14 BIN dispatch's shape): .ply goes to the 3DGS PLY
 * reader, .glb to the KHR reader; anything else is null.
 * The SPZ reader is asynchronous (gzip), so it dispatches
 * through parseGaussianSplatFileAsync below instead.
 */
export function parseGaussianSplatFile(
  buffer: ArrayBuffer,
  fileName: string,
  version = 0,
): SplatColumns | null {
  if (/\.ply$/i.test(fileName)) return parseGaussianSplatPly(buffer, version);
  if (/\.glb$/i.test(fileName)) return parseGaussianSplatGlb(buffer, version);
  return null;
}

/**
 * The full dispatch, including the asynchronous paths:
 * .spz goes to the SPZ reader, .sog to the bundled SOG
 * reader, .glb to the asynchronous GLB path (which adds
 * gzip-wrapped SPZ-compression blobs to the synchronous
 * GLB read); every other name resolves through the
 * synchronous dispatch.
 */
export async function parseGaussianSplatFileAsync(
  buffer: ArrayBuffer,
  fileName: string,
  version = 0,
): Promise<SplatColumns | null> {
  if (/\.spz$/i.test(fileName)) return parseGaussianSplatSpz(buffer, version);
  if (/\.sog$/i.test(fileName)) return parseGaussianSplatSogBundle(buffer, version);
  if (/\.glb$/i.test(fileName)) return parseGaussianSplatGlbAsync(buffer, version);
  return parseGaussianSplatFile(buffer, fileName, version);
}
