import { parseGaussianSplatPly, SPLAT_INGEST_MAX_SPLATS } from './gaussianSplatIngest';
import type { SplatColumns } from './gpgpuSplatColumns';
import {
  mintPointCloudAssetId,
  nextPointCloudRevision,
  type PointCloudAssetIdentity,
  type PointCloudAttribute,
  type PointCloudAttributeKind,
  type PointCloudCoordinateDeclaration,
  type PointCloudIssue,
  type PointCloudProvenance,
} from './pointCloudContract';
import {
  rejectSplatTraining,
  sha256Hex,
  verifySplatTrainingBundle,
  type SplatTrainingBundle,
  type SplatTrainingRejection,
} from './splatTrainingBundle';
import type { SplatTrainingRun, SplatTrainingTrainer } from './splatTrainingRun';

/**
 * Splat training result import (U7-3 S7). Turns the result
 * PLY of a COMPLETED run into an asset under the common
 * contract, read by the existing S3 reader
 * (parseGaussianSplatPly). Nothing else becomes an asset: a
 * run that is still going, failed or was interrupted is
 * refused, and so is a file that is not the run's own result.
 *
 * Whether the asset opens is all this checks. It makes no
 * statement about training quality.
 */

/** The result's extra provenance, on top of the contract's
 *  file name / source / ingest time. */
export interface SplatTrainingProvenance {
  settingsHash: string;
  inputAssets: PointCloudAssetIdentity[];
  process: { name: string; version: string; trainer: SplatTrainingTrainer };
  /** When the training ran. */
  startedAt: string;
  completedAt: string;
  bundleHash: string;
  runId: string;
  externalRunId: string;
  resultSha256: string;
  /** What was sent out for this training, and to whom. */
  sent: SplatTrainingRun['sent'];
  /** The camera values' declaration before conversion. */
  originalCameras: SplatTrainingBundle['cameras']['original'];
}

export interface SplatTrainingAsset {
  identity: PointCloudAssetIdentity;
  provenance: PointCloudProvenance & { training: SplatTrainingProvenance };
  coordinate: PointCloudCoordinateDeclaration;
  /** The splats, as the S3 reader built them. */
  columns: SplatColumns;
  /** Kinds of the attributes held in `columns`. */
  columnKinds: { name: string; kind: PointCloudAttributeKind }[];
  /** Attributes of the file that `columns` has no place for,
   *  kept by value. */
  attributes: PointCloudAttribute[];
  issues: PointCloudIssue[];
}

interface PlyVertexLayout {
  ascii: boolean;
  bodyStart: number;
  count: number;
  /** Elements ahead of the vertex element. */
  before: { count: number; types: string[] }[];
  properties: { name: string; type: string }[];
}

function readPlyVertexLayout(bytes: Uint8Array): PlyVertexLayout | null {
  const decoder = new TextDecoder();
  const elements: { name: string; count: number; properties: { name: string; type: string }[] }[] = [];
  let ascii = false;
  let at = 0;
  const limit = Math.min(bytes.length, 65536);
  while (at < limit) {
    const newline = bytes.indexOf(0x0a, at);
    if (newline < 0) return null;
    const parts = decoder.decode(bytes.subarray(at, newline)).trim().split(/\s+/);
    at = newline + 1;
    if (parts[0] === 'format') ascii = parts[1] === 'ascii';
    else if (parts[0] === 'element') elements.push({ name: parts[1], count: Number(parts[2]), properties: [] });
    else if (parts[0] === 'property') elements.at(-1)?.properties.push({ name: parts.at(-1)!, type: parts[1] });
    else if (parts[0] === 'end_header') {
      const v = elements.findIndex((e) => e.name === 'vertex');
      if (v < 0) return null;
      return {
        ascii,
        bodyStart: at,
        count: elements[v].count,
        before: elements.slice(0, v)
          .map((e) => ({ count: e.count, types: e.properties.map((p) => p.type) })),
        properties: elements[v].properties,
      };
    }
  }
  return null;
}

type ScalarReader = [size: number, read: (view: DataView, at: number) => number];
const INT8: ScalarReader = [1, (v, at) => v.getInt8(at)];
const UINT8: ScalarReader = [1, (v, at) => v.getUint8(at)];
const INT16: ScalarReader = [2, (v, at) => v.getInt16(at, true)];
const UINT16: ScalarReader = [2, (v, at) => v.getUint16(at, true)];
const INT32: ScalarReader = [4, (v, at) => v.getInt32(at, true)];
const UINT32: ScalarReader = [4, (v, at) => v.getUint32(at, true)];
const FLOAT32: ScalarReader = [4, (v, at) => v.getFloat32(at, true)];
const FLOAT64: ScalarReader = [8, (v, at) => v.getFloat64(at, true)];
const PLY_SCALARS: Readonly<Record<string, ScalarReader>> = {
  char: INT8, int8: INT8, uchar: UINT8, uint8: UINT8,
  short: INT16, int16: INT16, ushort: UINT16, uint16: UINT16,
  int: INT32, int32: INT32, uint: UINT32, uint32: UINT32,
  float: FLOAT32, float32: FLOAT32, double: FLOAT64, float64: FLOAT64,
};

/** Values of the named vertex properties. Only called on a
 *  file the S3 reader accepted, so the layout is sound (no
 *  list property up to the vertex element, body complete). */
function readPlyProperties(
  bytes: Uint8Array,
  layout: PlyVertexLayout,
  names: string[],
): Map<string, Float64Array> {
  const out = new Map(names.map((name) => [name, new Float64Array(layout.count)]));
  const stride = layout.properties.length;
  if (layout.ascii) {
    const skip = layout.before.reduce((sum, e) => sum + e.count * e.types.length, 0);
    let token = -skip;
    for (const match of new TextDecoder().decode(bytes.subarray(layout.bodyStart)).matchAll(/\S+/g)) {
      if (token >= layout.count * stride) break;
      if (token >= 0) {
        const column = out.get(layout.properties[token % stride].name);
        if (column) column[Math.floor(token / stride)] = Number(match[0]);
      }
      token += 1;
    }
    return out;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sizeOf = (types: string[]) => types.reduce((sum, type) => sum + PLY_SCALARS[type][0], 0);
  const start = layout.bodyStart
    + layout.before.reduce((sum, e) => sum + e.count * sizeOf(e.types), 0);
  const rowSize = sizeOf(layout.properties.map((p) => p.type));
  let offset = 0;
  for (const { name, type } of layout.properties) {
    const [size, read] = PLY_SCALARS[type];
    const column = out.get(name);
    if (column) {
      for (let i = 0; i < layout.count; i++) column[i] = read(view, start + i * rowSize + offset);
    }
    offset += size;
  }
  return out;
}

/** Contract item 5/6 for the properties the S3 reader does
 *  not keep: hold them by value and say what they are. */
function collectExtraAttributes(
  bytes: Uint8Array,
  layout: PlyVertexLayout,
  columns: SplatColumns,
): { attributes: PointCloudAttribute[]; issues: PointCloudIssue[] } {
  const issues: PointCloudIssue[] = [];
  const rest = layout.properties.filter((p) => /^f_rest_\d+$/.test(p.name)).map((p) => p.name);
  const restKept = rest.length > 0 && columns.shDegree > 0;
  if (rest.length > 0 && !restKept) {
    issues.push({
      kind: 'unsupported',
      attribute: 'f_rest',
      message: `the reader could not use the ${rest.length} f_rest coefficients (incomplete set or non-finite value); the splats are DC-only`,
    });
  }
  const required = /^(x|y|z|opacity|f_dc_[0-2]|scale_[0-2]|rot_[0-3])$/;
  const extra = layout.properties.map((p) => p.name)
    .filter((name) => !required.test(name) && !(restKept && rest.includes(name)));
  if (extra.length === 0) return { attributes: [], issues };

  const values = readPlyProperties(bytes, layout, extra);
  const attributes: PointCloudAttribute[] = [];
  const add = (name: string, kind: PointCloudAttributeKind, parts: string[]) => {
    const sources = parts.map((p) => values.get(p)!);
    const merged = new Float64Array(layout.count * parts.length);
    let missing = 0;
    let invalid = 0;
    for (let i = 0; i < layout.count; i++) {
      const row = sources.map((s) => s[i]);
      if (row.some((v) => v === Infinity || v === -Infinity)) invalid += 1;
      if (!row.every(Number.isFinite)) missing += 1;
      row.forEach((v, c) => { merged[i * parts.length + c] = Number.isFinite(v) ? v : NaN; });
    }
    attributes.push({
      name, kind, components: parts.length === 3 ? 3 : 1, values: merged, missingCount: missing,
    });
    if (invalid > 0) {
      issues.push({ kind: 'invalid', attribute: name, count: invalid, message: `'${name}' is infinite for ${invalid} splat(s); held as no value` });
    }
    if (missing > invalid) {
      issues.push({ kind: 'missing', attribute: name, count: missing - invalid, message: `'${name}' has no value for ${missing - invalid} splat(s)` });
    }
  };
  const normal = ['nx', 'ny', 'nz'];
  const hasNormal = normal.every((n) => extra.includes(n));
  if (hasNormal) add('normal', 'normal', normal);
  for (const name of extra) {
    if (hasNormal && normal.includes(name)) continue;
    add(name, rest.includes(name) ? 'number' : 'unknown', [name]);
  }
  return { attributes, issues };
}

function columnKindsOf(columns: SplatColumns): SplatTrainingAsset['columnKinds'] {
  const kinds: SplatTrainingAsset['columnKinds'] = [
    { name: 'color', kind: 'color' },
    { name: 'opacity', kind: 'number' },
    { name: 'scale', kind: 'number' },
    { name: 'rotation', kind: 'number' },
  ];
  if (columns.shDegree > 0) kinds.push({ name: 'sphericalHarmonics', kind: 'number' });
  return kinds;
}

export interface SplatTrainingImportInput {
  run: SplatTrainingRun;
  bundle: SplatTrainingBundle;
  result: { fileName: string; bytes: Uint8Array };
  /** Import moment (defaults to now). */
  now?: Date;
  /** Asset-id sequence (defaults to the contract's counter). */
  sequence?: number;
}

export async function importSplatTrainingResult(input: SplatTrainingImportInput): Promise<
  { status: 'imported'; asset: SplatTrainingAsset } | SplatTrainingRejection
> {
  const { run, bundle, result } = input;
  const { externalRunId, endedAt } = run;
  const { version } = run.process;
  if (run.status !== 'completed' || !run.result || !endedAt) {
    return rejectSplatTraining(`only a completed run can be imported; this one is ${run.status}`);
  }
  if (!externalRunId || !version) {
    return rejectSplatTraining('the run does not identify the external process; no asset is made without provenance');
  }
  if (!await verifySplatTrainingBundle(bundle)
    || bundle.bundleHash !== run.bundleHash || bundle.settingsHash !== run.settingsHash) {
    return rejectSplatTraining('the bundle is not the one this run was launched with');
  }
  const resultSha256 = await sha256Hex(result.bytes);
  if (resultSha256 !== run.result.sha256 || result.fileName !== run.result.path) {
    return rejectSplatTraining('the file is not the result this run completed with');
  }

  const layout = readPlyVertexLayout(result.bytes);
  if (layout && layout.count > SPLAT_INGEST_MAX_SPLATS) {
    const message = `the result holds ${layout.count} splats; the reader takes up to ${SPLAT_INGEST_MAX_SPLATS}`;
    return rejectSplatTraining(message, [{ kind: 'unsupported', message, count: layout.count }]);
  }
  const columns = parseGaussianSplatPly(new Uint8Array(result.bytes).buffer);
  if (!layout || !columns) {
    const message = 'the result file is not a 3DGS PLY the splat reader can open';
    return rejectSplatTraining(message, [{ kind: 'invalid', message }]);
  }
  const { attributes, issues } = collectExtraAttributes(result.bytes, layout, columns);

  const now = input.now ?? new Date();
  return {
    status: 'imported',
    asset: {
      identity: {
        assetId: mintPointCloudAssetId(now, input.sequence),
        revision: nextPointCloudRevision(undefined, true),
      },
      provenance: {
        fileName: result.fileName,
        source: `${run.process.name} ${version} (${externalRunId})`,
        ingestedAt: now.toISOString(),
        training: {
          settingsHash: run.settingsHash,
          inputAssets: bundle.inputAssets.map((asset) => ({ ...asset.identity })),
          process: { name: run.process.name, version, trainer: { ...run.process.trainer } },
          startedAt: run.startedAt,
          completedAt: endedAt,
          bundleHash: run.bundleHash,
          runId: run.runId,
          externalRunId,
          resultSha256,
          sent: { destination: run.sent.destination, files: run.sent.files.map((f) => ({ ...f })) },
          originalCameras: {
            sourceFormat: bundle.cameras.original.sourceFormat,
            coordinate: { ...bundle.cameras.original.coordinate },
          },
        },
      },
      coordinate: { ...bundle.cameras.coordinate },
      columns,
      columnKinds: columnKindsOf(columns),
      attributes,
      issues,
    },
  };
}
