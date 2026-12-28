/**
 * General point cloud ingest (U7-3 S1, #508 — the 本体).
 *
 * One entry point — ingestPointCloudFile — that reads XYZ
 * text, LAS (1.2–1.4, every standard point format), LAZ (the
 * same range, expanded by lib/lazDecode.ts) and PLY (ascii /
 * binary, colour / intensity / normals) into the common
 * contract shapes of lib/pointCloudContract.ts.
 *
 * This is the GENERAL ingest口, deliberately separate from
 * lib/pointCache.ts (whose manifest reader serves the
 * 連番再生 / sequence-playback path only) and from
 * lib/gaussianSplatIngest.ts (the S3 GS path). A PLY that
 * carries Gaussian-splat properties is classified
 * 'gaussian-splat' and handed back for the S3 path — it is
 * never silently ingested as a general cloud, and a general
 * cloud never grows splat properties here (S1-5).
 *
 * Scale limits (brief §2: measured first, registered in the
 * brief supplement before use): inputs beyond the limits
 * are rejected with the reason reported under the S1-4
 * 'unsupported' distinction.
 */

import {
  mintPointCloudAssetId,
  nextPointCloudRevision,
  pointCloudAxisMap,
  pointCloudUnitToMetres,
  type PointCloudAssetIdentity,
  type PointCloudAttribute,
  type PointCloudCoordinateDeclaration,
  type PointCloudIssue,
  type PointCloudProvenance,
} from './pointCloudContract';
import {
  decompressLaz,
  readRawLasPoints,
  standardLasItems,
  LazDecodeError,
  type LasExtraAttributeSpec,
  type LasItemDesc,
  type LasPointColumns,
  type LaszipDescription,
  type LazPointLayout,
} from './lazDecode';
import { DATA_TABLE_MAX_ROWS, type DataTable } from './dataTable';

/** Registered scale limits (brief-u73-s1-20261225 supplement,
 *  measured on the implementation machine — see the unit's
 *  implementation record for the measurements). */
export const POINT_CLOUD_MAX_POINTS = 4_000_000;
export const POINT_CLOUD_MAX_FILE_BYTES = 512 * 1024 * 1024;

export type PointCloudSourceFormat = 'xyz' | 'las' | 'laz' | 'ply';

export interface IngestedPointCloud {
  identity: PointCloudAssetIdentity;
  provenance: PointCloudProvenance;
  sourceFormat: PointCloudSourceFormat;
  pointCount: number;
  /** Positions in the product convention (right-handed,
   *  Y-up, metres), row-major pointCount * 3. */
  positions: Float64Array;
  attributes: PointCloudAttribute[];
  /** The input-side coordinate declaration, preserved as
   *  declared even though the points were converted. */
  declaredCoordinates: PointCloudCoordinateDeclaration;
  issues: PointCloudIssue[];
}

export interface PointCloudIngestInput {
  fileName: string;
  /** Acquisition source — mandatory (contract item 3). */
  source: string;
  bytes: Uint8Array;
  /** Caller's coordinate declaration, merged over the
   *  format-derived default. */
  declaredCoordinates?: Partial<PointCloudCoordinateDeclaration>;
  /** Ingest instant (defaults to now). */
  ingestedAt?: Date;
  /** Asset-id sequence (defaults to the module counter). */
  sequence?: number;
  /** Previous revision of a known asset, when re-ingesting. */
  previousRevision?: number;
  /** Whether the content changed vs the previous revision. */
  contentChanged?: boolean;
}

export type PointCloudIngestResult =
  | { status: 'ingested'; cloud: IngestedPointCloud }
  | { status: 'gaussian-splat'; provenance: PointCloudProvenance; issues: PointCloudIssue[] }
  | { status: 'rejected'; error: string; issues: PointCloudIssue[] };

function rejected(error: string, issues: PointCloudIssue[]): PointCloudIngestResult {
  return { status: 'rejected', error, issues };
}

// ---------------------------------------------------------------------------
// Shared column -> cloud mapping
// ---------------------------------------------------------------------------

interface RawCloudData {
  pointCount: number;
  /** Source-convention positions (before conversion). */
  positions: Float64Array;
  attributes: PointCloudAttribute[];
  declaredCoordinates: PointCloudCoordinateDeclaration;
  issues: PointCloudIssue[];
}

function countMissing(values: Float64Array, components: number): number {
  let missing = 0;
  for (let i = 0; i < values.length; i += components) {
    let bad = false;
    for (let c = 0; c < components; c++) {
      if (Number.isNaN(values[i + c])) bad = true;
    }
    if (bad) missing++;
  }
  return missing;
}

function finishCloud(
  input: PointCloudIngestInput,
  provenance: PointCloudProvenance,
  sourceFormat: PointCloudSourceFormat,
  raw: RawCloudData,
): IngestedPointCloud {
  const decl = raw.declaredCoordinates;
  const map = pointCloudAxisMap(decl);
  const unitScale = pointCloudUnitToMetres(decl.unit);
  const issues = [...raw.issues];
  if (unitScale === null) {
    issues.push({
      kind: 'supplemented',
      message: `coordinate unit '${decl.unit}' is not convertible; values are kept as-is and treated as metres`,
    });
  }
  const scale = unitScale ?? 1;
  const src = raw.positions;
  const out = new Float64Array(src.length);
  for (let i = 0; i < raw.pointCount; i++) {
    const px = src[i * 3];
    const py = src[i * 3 + 1];
    const pz = src[i * 3 + 2];
    const triple = [px, py, pz];
    out[i * 3] = map[1] * triple[map[0]] * scale;
    out[i * 3 + 1] = map[3] * triple[map[2]] * scale;
    out[i * 3 + 2] = map[5] * triple[map[4]] * scale;
  }
  const identity: PointCloudAssetIdentity = {
    assetId: mintPointCloudAssetId(input.ingestedAt ?? new Date(), input.sequence),
    revision: nextPointCloudRevision(input.previousRevision, input.contentChanged ?? true),
  };
  return {
    identity,
    provenance,
    sourceFormat,
    pointCount: raw.pointCount,
    positions: out,
    attributes: raw.attributes,
    declaredCoordinates: decl,
    issues,
  };
}

// ---------------------------------------------------------------------------
// XYZ text
// ---------------------------------------------------------------------------

function parseXyz(text: string, issues: PointCloudIssue[]): RawCloudData | null {
  // Two passes over the content lines: the first pass only
  // detects the header and the column count, the second
  // splits each line again and fills the value arrays.
  // Keeping per-cell string arrays for millions of rows
  // would multiply the memory several times over, so only
  // the line strings themselves are retained.
  const lines = text.split(/\r?\n/);
  let header: string[] | null = null;
  const dataLines: string[] = [];
  let colCount = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    if (header === null && dataLines.length === 0) {
      // first content line: a header when any cell is not a number
      const cells = trimmed.split(/[\s,;\t]+/).filter((c) => c.length > 0);
      if (cells.some((c) => !Number.isFinite(Number(c)))) {
        header = cells.map((c) => c.toLowerCase());
        continue;
      }
    }
    dataLines.push(trimmed);
    // count the columns of this line without retaining cells
    let cells = 1;
    let inSep = true;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      const sep = ch === ' ' || ch === '\t' || ch === ',' || ch === ';';
      if (sep) inSep = true;
      else if (inSep) { cells++; inSep = false; }
    }
    if (cells - 1 > colCount) colCount = cells - 1;
  }
  if (dataLines.length === 0) return null;
  if (colCount < 3) return null;
  const findCol = (name: string) => (header ? header.indexOf(name) : -1);
  let xCol = findCol('x');
  let yCol = findCol('y');
  let zCol = findCol('z');
  if (xCol < 0 || yCol < 0 || zCol < 0 || xCol === yCol || yCol === zCol || xCol === zCol) {
    xCol = 0;
    yCol = 1;
    zCol = 2;
  }
  const attrCols: { name: string; col: number }[] = [];
  for (let c = 0; c < colCount; c++) {
    if (c === xCol || c === yCol || c === zCol) continue;
    attrCols.push({ name: header?.[c] ?? `col${c + 1}`, col: c });
  }
  const positions: number[] = [];
  const attrValues = attrCols.map(() => [] as number[]);
  let invalidRows = 0;
  const attrMissing = attrCols.map(() => 0);
  for (const line of dataLines) {
    const cells = line.split(/[\s,;\t]+/).filter((c) => c.length > 0);
    const px = Number(cells[xCol]);
    const py = Number(cells[yCol]);
    const pz = Number(cells[zCol]);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
      invalidRows++;
      continue;
    }
    positions.push(px, py, pz);
    attrCols.forEach((ac, ai) => {
      const v = Number(cells[ac.col]);
      if (cells[ac.col] === undefined || cells[ac.col] === '' || !Number.isFinite(v)) {
        attrValues[ai].push(NaN);
        attrMissing[ai]++;
      } else {
        attrValues[ai].push(v);
      }
    });
  }
  if (invalidRows > 0) {
    issues.push({
      kind: 'invalid',
      message: `${invalidRows} XYZ row(s) had no usable numeric position and were skipped`,
      count: invalidRows,
    });
  }
  const pointCount = positions.length / 3;
  if (pointCount === 0) return null;
  const attributes: PointCloudAttribute[] = attrCols.map((ac, ai) => {
    const values = new Float64Array(attrValues[ai]);
    return {
      name: ac.name,
      kind: 'unknown' as const,
      components: 1 as const,
      values,
      missingCount: attrMissing[ai],
    };
  });
  for (const attr of attributes) {
    if (attr.missingCount > 0) {
      issues.push({
        kind: 'missing',
        attribute: attr.name,
        message: `attribute '${attr.name}' has no value for ${attr.missingCount} point(s); held as the no-value mark, not 0`,
        count: attr.missingCount,
      });
    }
  }
  return {
    pointCount,
    positions: new Float64Array(positions),
    attributes,
    declaredCoordinates: {
      upAxis: 'y',
      handedness: 'right',
      unit: 'unspecified',
      note: 'XYZ text carries no coordinate declaration; the product-side default was assumed (caller may override)',
    },
    issues,
  };
}

// ---------------------------------------------------------------------------
// LAS / LAZ
// ---------------------------------------------------------------------------

interface LasHeaderInfo {
  versionMajor: number;
  versionMinor: number;
  headerSize: number;
  offsetToPointData: number;
  numVlrs: number;
  pointFormat: number;
  compressed: boolean;
  recordLength: number;
  pointCount: number;
  scale: [number, number, number];
  offset: [number, number, number];
}

function parseLasHeader(bytes: Uint8Array): LasHeaderInfo | { error: string } {
  if (bytes.length < 227) return { error: 'file is too small for a LAS header' };
  if (bytes[0] !== 0x4c || bytes[1] !== 0x41 || bytes[2] !== 0x53 || bytes[3] !== 0x46) {
    return { error: 'missing LASF signature' };
  }
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const versionMajor = bytes[24];
  const versionMinor = bytes[25];
  if (versionMajor !== 1 || versionMinor < 2 || versionMinor > 4) {
    return { error: `LAS version ${versionMajor}.${versionMinor} is outside the supported 1.2–1.4 range` };
  }
  const headerSize = v.getUint16(94, true);
  const offsetToPointData = v.getUint32(96, true);
  const numVlrs = v.getUint32(100, true);
  const formatByte = bytes[104];
  const pointFormat = formatByte & 0x3f;
  const compressed = (formatByte & 0x80) !== 0;
  const recordLength = v.getUint16(105, true);
  let pointCount = v.getUint32(107, true);
  if (versionMinor === 4) {
    if (bytes.length < 375) return { error: 'file is too small for a LAS 1.4 header' };
    const extended = v.getBigUint64(247, true);
    if (extended > 0n) {
      if (extended > BigInt(Number.MAX_SAFE_INTEGER)) return { error: 'LAS point count is too large' };
      pointCount = Number(extended);
    }
  }
  if (pointFormat > 10) return { error: `LAS point format ${pointFormat} is outside the standard range 0–10` };
  return {
    versionMajor,
    versionMinor,
    headerSize,
    offsetToPointData,
    numVlrs,
    pointFormat,
    compressed,
    recordLength,
    pointCount,
    scale: [v.getFloat64(131, true), v.getFloat64(139, true), v.getFloat64(147, true)],
    offset: [v.getFloat64(155, true), v.getFloat64(163, true), v.getFloat64(171, true)],
  };
}

const EXTRA_TYPE_SIZE = [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8];

function parseLasVlrs(
  bytes: Uint8Array,
  header: LasHeaderInfo,
  standardRecordSize: number,
): { laszip: LaszipDescription | null; extraAttributes: LasExtraAttributeSpec[] } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = header.headerSize;
  let laszip: LaszipDescription | null = null;
  const extraAttributes: LasExtraAttributeSpec[] = [];
  for (let i = 0; i < header.numVlrs; i++) {
    if (pos + 54 > bytes.length) break;
    const userId = String.fromCharCode(...bytes.subarray(pos + 2, pos + 18)).replace(/\0.*$/, '');
    const recordId = v.getUint16(pos + 18, true);
    const length = v.getUint16(pos + 20, true);
    const dataStart = pos + 54;
    if (userId === 'laszip encoded' && recordId === 22204) {
      const numItems = v.getUint16(dataStart + 32, true);
      const items: LaszipDescription['items'] = [];
      let q = dataStart + 34;
      for (let j = 0; j < numItems; j++) {
        items.push({
          type: v.getUint16(q, true),
          size: v.getUint16(q + 2, true),
          version: v.getUint16(q + 4, true),
        });
        q += 6;
      }
      laszip = {
        compressor: v.getUint16(dataStart, true),
        coder: v.getUint16(dataStart + 2, true),
        versionMajor: bytes[dataStart + 4],
        versionMinor: bytes[dataStart + 5],
        versionRevision: v.getUint16(dataStart + 6, true),
        chunkSize: v.getUint32(dataStart + 12, true),
        items,
      };
    } else if (userId === 'LASF_Spec' && recordId === 4) {
      const count = Math.floor(length / 192);
      for (let j = 0; j < count; j++) {
        const q = dataStart + j * 192;
        const dataType = bytes[q + 2];
        const name = String.fromCharCode(...bytes.subarray(q + 4, q + 36)).replace(/\0.*$/, '');
        const components = dataType >= 1 && dataType <= 30 ? Math.floor((dataType - 1) / 10) + 1 : 0;
        const baseType = dataType >= 1 && dataType <= 30 ? ((dataType - 1) % 10) + 1 : 0;
        const compSize = baseType >= 1 ? EXTRA_TYPE_SIZE[baseType] : 0;
        const readTriple = (at: number, isFloat: boolean): [number, number, number] => {
          const out: [number, number, number] = [0, 0, 0];
          for (let c = 0; c < 3; c++) {
            if (isFloat) out[c] = v.getFloat64(at + c * 8, true);
            else if (baseType === 9) out[c] = v.getFloat32(at + c * 8, true);
            else out[c] = Number(v.getBigInt64(at + c * 8, true));
          }
          return out;
        };
        extraAttributes.push({
          name: name || `extra${j}`,
          dataType,
          byteSize: components * compSize,
          components,
          scale: readTriple(q + 112, true),
          offset: readTriple(q + 136, true),
          noData: readTriple(q + 40, false),
        });
      }
    }
    pos = dataStart + length;
  }
  // Resolve byte sizes for undocumented (type 0) attributes:
  // they take whatever the record leaves after the standard
  // part and the described attributes.
  const described = extraAttributes.reduce((s, a) => s + a.byteSize, 0);
  const leftover = header.recordLength - standardRecordSize - described;
  const undocumented = extraAttributes.filter((a) => a.dataType === 0);
  if (undocumented.length > 0 && leftover > 0) {
    if (undocumented.length === 1) {
      undocumented[0].byteSize = leftover;
      undocumented[0].components = leftover;
    } else {
      undocumented[0].byteSize = leftover;
      undocumented[0].components = leftover;
    }
  }
  return { laszip, extraAttributes };
}

function lasColumnsToRaw(cols: LasPointColumns, issues: PointCloudIssue[]): RawCloudData {
  const n = cols.count;
  const positions = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    positions[i * 3] = cols.x[i];
    positions[i * 3 + 1] = cols.y[i];
    positions[i * 3 + 2] = cols.z[i];
  }
  const attributes: PointCloudAttribute[] = [];
  const push = (
    name: string,
    kind: PointCloudAttribute['kind'],
    components: 1 | 3,
    values: Float64Array | undefined,
  ) => {
    if (!values) return;
    attributes.push({ name, kind, components, values, missingCount: countMissing(values, components) });
  };
  push('intensity', 'intensity', 1, cols.intensity);
  push('color', 'color', 3, cols.color);
  push('gpsTime', 'number', 1, cols.gpsTime);
  push('classification', 'number', 1, cols.classification);
  push('returnNumber', 'number', 1, cols.returnNumber);
  push('numberOfReturns', 'number', 1, cols.numberOfReturns);
  push('scanDirectionFlag', 'number', 1, cols.scanDirectionFlag);
  push('edgeOfFlightLine', 'number', 1, cols.edgeOfFlightLine);
  push('scanAngle', 'number', 1, cols.scanAngle);
  push('userData', 'number', 1, cols.userData);
  push('pointSourceId', 'number', 1, cols.pointSourceId);
  push('nir', 'number', 1, cols.nir);
  if (cols.wavepacket) {
    push('wavepacketIndex', 'number', 1, cols.wavepacket.index);
    push('wavepacketOffset', 'number', 1, cols.wavepacket.offset);
    push('wavepacketPacketSize', 'number', 1, cols.wavepacket.packetSize);
    push('wavepacketReturnPoint', 'number', 1, cols.wavepacket.returnPoint);
    push('wavepacketX', 'number', 1, cols.wavepacket.x);
    push('wavepacketY', 'number', 1, cols.wavepacket.y);
    push('wavepacketZ', 'number', 1, cols.wavepacket.z);
  }
  for (const extra of cols.extraAttributes) {
    attributes.push({
      name: extra.name,
      kind: 'unknown',
      components: (extra.components === 3 ? 3 : 1) as 1 | 3,
      values: extra.values,
      missingCount: countMissing(extra.values, extra.components),
    });
  }
  for (const attr of attributes) {
    if (attr.missingCount > 0) {
      issues.push({
        kind: 'missing',
        attribute: attr.name,
        message: `attribute '${attr.name}' has no value for ${attr.missingCount} point(s) (LAS nodata); held as the no-value mark, not 0`,
        count: attr.missingCount,
      });
    }
  }
  return {
    pointCount: n,
    positions,
    attributes,
    declaredCoordinates: {
      upAxis: 'z',
      handedness: 'right',
      unit: 'unspecified',
      note: 'LAS convention: Z-up, right-handed. LAS carries no unit field; the declaration records the convention, not a measured unit',
    },
    issues,
  };
}

function parseLasFamily(
  input: PointCloudIngestInput,
  issues: PointCloudIssue[],
): { raw: RawCloudData; format: 'las' | 'laz' } | { error: string } {
  const header = parseLasHeader(input.bytes);
  if ('error' in header) return { error: header.error };
  if (header.pointCount > POINT_CLOUD_MAX_POINTS) {
    issues.push({
      kind: 'unsupported',
      message: `point count ${header.pointCount} exceeds the registered limit of ${POINT_CLOUD_MAX_POINTS} points`,
      count: header.pointCount,
    });
    return { error: `point count ${header.pointCount} exceeds the registered limit` };
  }
  let items: LasItemDesc[];
  try {
    items = standardLasItems(header.pointFormat, header.recordLength);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  const byteItem = items.find((it) => it.type === 0);
  const standardFixedSize = header.recordLength - (byteItem ? byteItem.size : 0);
  const { laszip, extraAttributes } = parseLasVlrs(input.bytes, header, standardFixedSize);
  const layout: LazPointLayout = {
    pointFormat: header.pointFormat,
    recordLength: header.recordLength,
    pointCount: header.pointCount,
    scale: header.scale,
    offset: header.offset,
    extraAttributes,
  };
  try {
    if (header.compressed) {
      if (!laszip) return { error: 'file is marked compressed but carries no LASzip VLR' };
      const cols = decompressLaz(input.bytes, header.offsetToPointData, laszip, layout);
      return { raw: lasColumnsToRaw(cols, issues), format: 'laz' };
    }
    const cols = readRawLasPoints(input.bytes, header.offsetToPointData, items, layout);
    return { raw: lasColumnsToRaw(cols, issues), format: 'las' };
  } catch (e) {
    if (e instanceof LazDecodeError) {
      issues.push({ kind: 'unsupported', message: e.message });
      return { error: e.message };
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// PLY
// ---------------------------------------------------------------------------

const PLY_TYPE_SIZE: Record<string, number> = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4, double: 8, float64: 8,
};

function readPlyScalar(view: DataView, offset: number, type: string, littleEndian: boolean): number {
  switch (type) {
    case 'char': case 'int8': return view.getInt8(offset);
    case 'uchar': case 'uint8': return view.getUint8(offset);
    case 'short': case 'int16': return view.getInt16(offset, littleEndian);
    case 'ushort': case 'uint16': return view.getUint16(offset, littleEndian);
    case 'int': case 'int32': return view.getInt32(offset, littleEndian);
    case 'uint': case 'uint32': return view.getUint32(offset, littleEndian);
    case 'float': case 'float32': return view.getFloat32(offset, littleEndian);
    case 'double': case 'float64': return view.getFloat64(offset, littleEndian);
    default: return NaN;
  }
}

interface PlyProperty {
  name: string;
  type: string;
  isList: boolean;
  countType?: string;
  itemType?: string;
}
interface PlyElement {
  name: string;
  count: number;
  properties: PlyProperty[];
}

const GS_PROPERTY_PATTERN = /^(f_dc_\d+|f_rest_\d+|scale_\d+|rot_\d+)$/;

function parsePly(
  bytes: Uint8Array,
  issues: PointCloudIssue[],
): { raw: RawCloudData } | { gs: true } | { error: string } {
  // header: ASCII lines up to end_header
  const limit = Math.min(bytes.length, 1 << 20);
  let headerEnd = -1;
  let lineStart = 0;
  const headerLines: string[] = [];
  const decoder = new TextDecoder();
  while (lineStart < limit) {
    let lineEnd = lineStart;
    while (lineEnd < bytes.length && bytes[lineEnd] !== 0x0a) lineEnd++;
    const line = decoder.decode(bytes.subarray(lineStart, Math.min(lineEnd, bytes.length))).replace(/\r$/, '');
    headerLines.push(line);
    if (line.trim() === 'end_header') {
      headerEnd = Math.min(lineEnd + 1, bytes.length);
      break;
    }
    lineStart = lineEnd + 1;
  }
  if (headerEnd < 0) return { error: 'PLY header has no end_header line' };
  let format: 'ascii' | 'binary_little_endian' | 'binary_big_endian' | null = null;
  const elements: PlyElement[] = [];
  let current: PlyElement | null = null;
  for (const line of headerLines) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'format') {
      if (parts[1] === 'ascii') format = 'ascii';
      else if (parts[1] === 'binary_little_endian') format = 'binary_little_endian';
      else if (parts[1] === 'binary_big_endian') format = 'binary_big_endian';
    } else if (parts[0] === 'element') {
      current = { name: parts[1], count: Number(parts[2]), properties: [] };
      elements.push(current);
    } else if (parts[0] === 'property' && current) {
      if (parts[1] === 'list') {
        current.properties.push({ name: parts[4], type: 'list', isList: true, countType: parts[2], itemType: parts[3] });
      } else {
        current.properties.push({ name: parts[2], type: parts[1], isList: false });
      }
    }
  }
  if (!format) return { error: 'PLY header has no supported format line' };
  const vertex = elements.find((e) => e.name === 'vertex');
  if (!vertex) return { error: 'PLY has no vertex element' };
  if (vertex.count > POINT_CLOUD_MAX_POINTS) {
    issues.push({
      kind: 'unsupported',
      message: `vertex count ${vertex.count} exceeds the registered limit of ${POINT_CLOUD_MAX_POINTS} points`,
      count: vertex.count,
    });
    return { error: `vertex count ${vertex.count} exceeds the registered limit` };
  }
  const propNames = new Set(vertex.properties.map((p) => p.name));
  if (vertex.properties.some((p) => GS_PROPERTY_PATTERN.test(p.name))) {
    return { gs: true };
  }
  for (const required of ['x', 'y', 'z']) {
    if (!propNames.has(required)) return { error: `PLY vertex element lacks the '${required}' property` };
  }
  if (vertex.properties.some((p) => p.isList)) {
    issues.push({
      kind: 'unsupported',
      message: 'the vertex element carries a list property; its values are skipped, not retained',
    });
  }

  const n = vertex.count;
  const scalarProps = vertex.properties.filter((p) => !p.isList);
  const columns = new Map<string, Float64Array>();
  for (const p of scalarProps) columns.set(p.name, new Float64Array(n).fill(NaN));

  if (format === 'ascii') {
    const body = decoder.decode(bytes.subarray(headerEnd));
    const tokens = body.split(/\s+/).filter((t) => t.length > 0);
    let ti = 0;
    const next = () => (ti < tokens.length ? tokens[ti++] : null);
    for (const element of elements) {
      for (let r = 0; r < element.count; r++) {
        for (const p of element.properties) {
          if (p.isList) {
            const countTok = next();
            const count = countTok === null ? 0 : Number(countTok);
            for (let k = 0; k < count; k++) next();
          } else {
            const tok = next();
            if (element === vertex && tok !== null) {
              columns.get(p.name)![r] = Number(tok);
            }
          }
        }
      }
    }
  } else {
    const littleEndian = format === 'binary_little_endian';
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = headerEnd;
    for (const element of elements) {
      for (let r = 0; r < element.count; r++) {
        for (const p of element.properties) {
          if (p.isList) {
            const count = readPlyScalar(view, offset, p.countType!, littleEndian);
            offset += PLY_TYPE_SIZE[p.countType!];
            offset += count * PLY_TYPE_SIZE[p.itemType!];
          } else {
            if (element === vertex) {
              columns.get(p.name)![r] = readPlyScalar(view, offset, p.type, littleEndian);
            }
            offset += PLY_TYPE_SIZE[p.type];
          }
        }
      }
    }
  }

  const xs = columns.get('x')!;
  const ys = columns.get('y')!;
  const zs = columns.get('z')!;
  const keep: number[] = [];
  let invalidPoints = 0;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(xs[i]) && Number.isFinite(ys[i]) && Number.isFinite(zs[i])) keep.push(i);
    else invalidPoints++;
  }
  if (invalidPoints > 0) {
    issues.push({
      kind: 'invalid',
      message: `${invalidPoints} PLY point(s) had a non-finite position and were skipped`,
      count: invalidPoints,
    });
  }
  if (keep.length === 0) return { error: 'PLY contains no point with a finite position' };
  const positions = new Float64Array(keep.length * 3);
  keep.forEach((srcIdx, i) => {
    positions[i * 3] = xs[srcIdx];
    positions[i * 3 + 1] = ys[srcIdx];
    positions[i * 3 + 2] = zs[srcIdx];
  });
  const pick = (names: string[]): Float64Array | null => {
    for (const name of names) {
      const col = columns.get(name);
      if (col) {
        const out = new Float64Array(keep.length);
        keep.forEach((srcIdx, i) => { out[i] = col[srcIdx]; });
        return out;
      }
    }
    return null;
  };
  const attributes: PointCloudAttribute[] = [];
  const used = new Set(['x', 'y', 'z']);
  const red = pick(['red', 'r']);
  const green = pick(['green', 'g']);
  const blue = pick(['blue', 'b']);
  if (red && green && blue) {
    const values = new Float64Array(keep.length * 3);
    keep.forEach((_, i) => {
      values[i * 3] = red[i];
      values[i * 3 + 1] = green[i];
      values[i * 3 + 2] = blue[i];
    });
    attributes.push({ name: 'color', kind: 'color', components: 3, values, missingCount: countMissing(values, 3) });
    used.add('red'); used.add('green'); used.add('blue');
    used.add('r'); used.add('g'); used.add('b');
  }
  const nx = pick(['nx']);
  const ny = pick(['ny']);
  const nz = pick(['nz']);
  if (nx && ny && nz) {
    const values = new Float64Array(keep.length * 3);
    keep.forEach((_, i) => {
      values[i * 3] = nx[i];
      values[i * 3 + 1] = ny[i];
      values[i * 3 + 2] = nz[i];
    });
    attributes.push({ name: 'normal', kind: 'normal', components: 3, values, missingCount: countMissing(values, 3) });
    used.add('nx'); used.add('ny'); used.add('nz');
  }
  const intensity = pick(['intensity']);
  if (intensity) {
    attributes.push({ name: 'intensity', kind: 'intensity', components: 1, values: intensity, missingCount: countMissing(intensity, 1) });
    used.add('intensity');
  }
  for (const p of scalarProps) {
    if (used.has(p.name)) continue;
    const values = pick([p.name])!;
    attributes.push({ name: p.name, kind: 'unknown', components: 1, values, missingCount: countMissing(values, 1) });
  }
  for (const attr of attributes) {
    if (attr.missingCount > 0) {
      issues.push({
        kind: 'missing',
        attribute: attr.name,
        message: `attribute '${attr.name}' has no value for ${attr.missingCount} point(s); held as the no-value mark, not 0`,
        count: attr.missingCount,
      });
    }
  }
  return {
    raw: {
      pointCount: keep.length,
      positions,
      attributes,
      declaredCoordinates: {
        upAxis: 'y',
        handedness: 'right',
        unit: 'unspecified',
        note: 'PLY carries no coordinate declaration; the product-side default was assumed (caller may override)',
      },
      issues,
    },
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Ingest one point cloud file (XYZ / LAS / LAZ / PLY) into
 * the common contract. Provenance is mandatory: an empty
 * file name or source is rejected, because an asset without
 * provenance is never created (contract item 3).
 */
export function ingestPointCloudFile(input: PointCloudIngestInput): PointCloudIngestResult {
  const issues: PointCloudIssue[] = [];
  const fileName = input.fileName?.trim() ?? '';
  const source = input.source?.trim() ?? '';
  if (!fileName || !source) {
    return rejected('provenance is mandatory: fileName and source are both required', issues);
  }
  const provenance: PointCloudProvenance = {
    fileName,
    source,
    ingestedAt: (input.ingestedAt ?? new Date()).toISOString(),
  };
  if (input.bytes.length > POINT_CLOUD_MAX_FILE_BYTES) {
    issues.push({
      kind: 'unsupported',
      message: `file size ${input.bytes.length} exceeds the registered limit of ${POINT_CLOUD_MAX_FILE_BYTES} bytes`,
      count: input.bytes.length,
    });
    return rejected(`file size ${input.bytes.length} exceeds the registered limit`, issues);
  }
  const bytes = input.bytes;
  const isLas = bytes.length >= 4 && bytes[0] === 0x4c && bytes[1] === 0x41 && bytes[2] === 0x53 && bytes[3] === 0x46;
  const isPly = bytes.length >= 3 && bytes[0] === 0x70 && bytes[1] === 0x6c && bytes[2] === 0x79;
  const lower = fileName.toLowerCase();
  try {
    if (isLas || lower.endsWith('.las') || lower.endsWith('.laz')) {
      const parsed = parseLasFamily(input, issues);
      if ('error' in parsed) return rejected(parsed.error, issues);
      const raw = applyDeclarationOverride(input, parsed.raw);
      const cloud = finishCloud(input, provenance, parsed.format, raw);
      return { status: 'ingested', cloud };
    }
    if (isPly || lower.endsWith('.ply')) {
      const parsed = parsePly(bytes, issues);
      if ('error' in parsed) return rejected(parsed.error, issues);
      if ('gs' in parsed) {
        issues.push({
          kind: 'unsupported',
          message: 'this PLY carries Gaussian-splat properties; it belongs to the S3 path (lib/gaussianSplatIngest.ts), not the general ingest',
        });
        return { status: 'gaussian-splat', provenance, issues };
      }
      const raw = applyDeclarationOverride(input, parsed.raw);
      const cloud = finishCloud(input, provenance, 'ply', raw);
      return { status: 'ingested', cloud };
    }
    // XYZ text (also the fallback for unknown extensions)
    const text = new TextDecoder().decode(bytes);
    const raw0 = parseXyz(text, issues);
    if (!raw0) return rejected('no usable XYZ rows found', issues);
    if (raw0.pointCount > POINT_CLOUD_MAX_POINTS) {
      issues.push({
        kind: 'unsupported',
        message: `point count ${raw0.pointCount} exceeds the registered limit of ${POINT_CLOUD_MAX_POINTS} points`,
        count: raw0.pointCount,
      });
      return rejected(`point count ${raw0.pointCount} exceeds the registered limit`, issues);
    }
    const raw = applyDeclarationOverride(input, raw0);
    const cloud = finishCloud(input, provenance, 'xyz', raw);
    return { status: 'ingested', cloud };
  } catch (e) {
    if (e instanceof LazDecodeError) {
      issues.push({ kind: 'unsupported', message: e.message });
      return rejected(e.message, issues);
    }
    throw e;
  }
}

function applyDeclarationOverride(
  input: PointCloudIngestInput,
  raw: RawCloudData,
): RawCloudData {
  if (!input.declaredCoordinates) return raw;
  return {
    ...raw,
    declaredCoordinates: { ...raw.declaredCoordinates, ...input.declaredCoordinates },
  };
}

/**
 * Bridge to the existing attribute foundation: build a
 * DataTable (x / y / z + one column per attribute component)
 * from an ingested cloud, in the product convention. Rows
 * are capped at the table's own limit; `truncated` says
 * whether the cap cut anything. NaN becomes null — the
 * table's missing representation — so the no-value mark
 * survives the bridge.
 */
export function ingestedPointCloudToDataTable(
  cloud: IngestedPointCloud,
  maxRows = DATA_TABLE_MAX_ROWS,
): { table: DataTable; truncated: boolean } {
  const rowsTotal = cloud.pointCount;
  const rowsUsed = Math.min(rowsTotal, maxRows);
  const columns: string[] = ['x', 'y', 'z'];
  const componentOf: { attr: PointCloudAttribute; component: number }[] = [];
  for (const attr of cloud.attributes) {
    if (attr.components === 3) {
      const names = attr.kind === 'color'
        ? ['colorR', 'colorG', 'colorB']
        : attr.kind === 'normal'
          ? ['nx', 'ny', 'nz']
          : [`${attr.name}0`, `${attr.name}1`, `${attr.name}2`];
      names.forEach((name, c) => {
        columns.push(name);
        componentOf.push({ attr, component: c });
      });
    } else {
      columns.push(attr.name);
      componentOf.push({ attr, component: 0 });
    }
  }
  const rows: (number | null)[][] = [];
  const mins = columns.map(() => Infinity);
  const maxs = columns.map(() => -Infinity);
  for (let i = 0; i < rowsUsed; i++) {
    const row: (number | null)[] = [
      cloud.positions[i * 3],
      cloud.positions[i * 3 + 1],
      cloud.positions[i * 3 + 2],
    ];
    for (const { attr, component } of componentOf) {
      const v = attr.values[i * attr.components + component];
      row.push(Number.isFinite(v) ? v : null);
    }
    row.forEach((value, j) => {
      if (value === null) return;
      if (value < mins[j]) mins[j] = value;
      if (value > maxs[j]) maxs[j] = value;
    });
    rows.push(row);
  }
  return {
    table: {
      columns,
      rows,
      mins: mins.map((v) => (Number.isFinite(v) ? v : 0)),
      maxs: maxs.map((v) => (Number.isFinite(v) ? v : 0)),
    },
    truncated: rowsUsed < rowsTotal,
  };
}
