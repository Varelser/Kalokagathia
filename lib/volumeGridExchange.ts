import {
  GRID_PACKAGE_FORMAT,
  GRID_PACKAGE_KNOWN_GRIDS,
  gridPackageFrameValues,
  parseGridPackageManifest,
  pyroSeedFromGridPackage,
  type GridPackageGridInfo,
  type GridPackageManifest,
  type PyroSeed,
  type PyroSeedOptions,
} from './stateCacheGridPackage';
import { stateCacheExportAllowed } from './gpgpuStateCache';
import {
  createVolumeGrid,
  missingV12Channels,
  type VolumeChannel,
  type VolumeChannelInput,
  type VolumeChannelName,
  type VolumeGrid,
  type VolumeResult,
} from './volumeGrid';
import type { VolumeValuePosition } from './volumeField';

/**
 * Exchange layer of the owned volume grid (U4-7b): VolumeGrid <->
 * grid-package-v1. The format, its meaning and its readers
 * (lib/stateCacheGridPackage.ts) are unchanged; this module adds
 * the missing direction and the reporting around both.
 *
 * ROUTE (J-7): the product stops at files. Turning a package into
 * .vdb, and a .vdb into a package, is the external helper's work;
 * the product neither ships, launches nor depends on it, and has
 * no .vdb writer.
 *
 * NOTHING IS LOST QUIETLY: v1 cannot carry the background value,
 * the active region, the time and generation, the units, the
 * value position or the source. The export returns the list of what it
 * left behind, with the values, and the ZIP carries the same list
 * as export-report.json NEXT TO the manifest (never inside it, so
 * the v1 manifest stays v1). The import lists every manifest key,
 * grid and file it did not consume and every value it had to
 * assume.
 */

export const VOLUME_EXPORT_REPORT_FILE = 'export-report.json';
export const VOLUME_PACKAGE_ZIP_NAME = 'monosphere-volume-grid.zip';

export const VELOCITY_UNIT_CELLS = 'cells/s';
export const VELOCITY_UNIT_WORLD = 'world/s';

const AXES = ['x', 'y', 'z'] as const;

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/* ---------------- which reader receives which field ---------------- */

export interface VolumeFieldReception {
  /** The reader that receives the field unchanged. */
  exactReader: 'gridPackageFrameValues';
  /** Readers that may also take the field, and what they do to it. */
  otherReaders: { reader: string; effect: string }[];
}

const PYRO_RESAMPLE = '立方体のマス中心へ三線形補間（箱の外は 0）';

export const VOLUME_FIELD_RECEPTION: Readonly<Record<VolumeChannelName, VolumeFieldReception>> = {
  density: {
    exactReader: 'gridPackageFrameValues',
    otherReaders: [
      { reader: 'densityFieldFromGridPackage', effect: '値は不変。立方体・等間隔・軸対称でなければ明示拒否' },
      { reader: 'pyroSeedFromGridPackage', effect: `${PYRO_RESAMPLE}、densityScale 倍` },
    ],
  },
  temperature: {
    exactReader: 'gridPackageFrameValues',
    otherReaders: [
      { reader: 'pyroSeedFromGridPackage', effect: `${PYRO_RESAMPLE}、temperatureScale で割り、範囲外を丸める` },
    ],
  },
  fuel: {
    exactReader: 'gridPackageFrameValues',
    otherReaders: [
      { reader: 'pyroSeedFromGridPackage', effect: `${PYRO_RESAMPLE}、fuelScale 倍` },
    ],
  },
  velocity: {
    exactReader: 'gridPackageFrameValues',
    otherReaders: [
      { reader: 'pyroSeedFromGridPackage', effect: `${PYRO_RESAMPLE}、world/s をマス幅で割って cells/s にする` },
    ],
  },
  sdf: { exactReader: 'gridPackageFrameValues', otherReaders: [] },
};

/* ---------------- export ---------------- */

export interface VolumeNotCarried {
  item:
    | 'background' | 'activeRegion' | 'unit' | 'valuePosition'
    | 'time' | 'generation' | 'source' | 'coordinateUnit'
    | 'sparseTopology' | 'nonDiagonalTransform' | 'gridMetadata';
  /** Null when the item belongs to the whole grid. */
  field: VolumeChannelName | null;
  /** 'dropped': the grid holds it and v1 leaves it behind.
   *  'not-held': v1 has no place for it, and this grid has none
   *  to lose. */
  status: 'dropped' | 'not-held';
  value: unknown;
  note: string;
}

export interface VolumeConversion {
  field: VolumeChannelName;
  note: string;
}

export interface VolumeExportReport {
  format: string;
  frameIndex: number;
  dims: number[];
  exported: { field: VolumeChannelName; files: string[]; unitInPackage: string }[];
  conversions: VolumeConversion[];
  notCarried: VolumeNotCarried[];
  missingV12Fields: VolumeChannelName[];
}

export interface VolumeGridPackage {
  manifest: GridPackageManifest;
  /** package-relative .f32 name -> bytes */
  files: Record<string, Uint8Array>;
  report: VolumeExportReport;
}

function listNotCarried(grid: VolumeGrid, channels: VolumeChannel[]): VolumeNotCarried[] {
  const list: VolumeNotCarried[] = [];
  const drop = (
    item: VolumeNotCarried['item'], field: VolumeChannelName | null, value: unknown, note: string,
  ) => list.push({ item, field, status: 'dropped', value, note });
  for (const f of channels) {
    const background = f.components.map((c) => c.background);
    drop('background', f.name, background,
      background.some((b) => b !== 0)
        ? '背景値の欄が無い。箱の外は読み手側で 0 とみなされ、元の背景値と異なる'
        : '背景値の欄が無い（この場の背景値は 0）');
    drop('activeRegion', f.name, f.activeRegion, '有効領域の欄が無い。箱の全マスが同列の値として渡る');
    drop('unit', f.name, f.unit, '単位の欄が無い');
    drop('valuePosition', f.name, f.components[0].valuePosition, '値位置（節点／マス中心）の欄が無い。標本の世界座標そのものは保たれる');
  }
  drop('time', null, grid.time.timeSeconds, '時刻の欄が無い（フレーム番号だけが渡る）');
  drop('generation', null, grid.time.generation, '世代の欄が無い');
  drop('source', null, grid.source, '生成元の欄が無い');
  drop('coordinateUnit', null, grid.coordinateUnit, '座標単位の欄が無い');
  const absent = (item: VolumeNotCarried['item'], note: string) =>
    list.push({ item, field: null, status: 'not-held', value: null, note });
  absent('sparseTopology', 'v1 では運べない。保持側も密な論理格子で、疎構造を持たない');
  absent('nonDiagonalTransform', 'v1 では運べない。保持側の座標は等方の間隔と原点だけで、回転・せん断を持たない');
  absent('gridMetadata', 'v1 では運べない。保持側に任意メタデータの欄は無い');
  return list;
}

/** Write one held grid as a one-frame grid-package-v1. */
export function encodeGridPackage(grid: VolumeGrid): VolumeResult<VolumeGridPackage> {
  const channels = Object.values(grid.channels);
  if (channels.length === 0) return fail('体積格子に場がありません。');
  const frameTag = `f${String(grid.time.frameIndex).padStart(4, '0')}`;
  const grids: GridPackageGridInfo[] = [];
  const frameFiles: Record<string, string> = {};
  const files: Record<string, Uint8Array> = {};
  const exported: VolumeExportReport['exported'] = [];
  const conversions: VolumeConversion[] = [];

  for (const f of channels) {
    const written: string[] = [];
    const put = (gridName: string, values: Float32Array) => {
      const fileName = `${frameTag}_${gridName}.f32`;
      frameFiles[gridName] = fileName;
      files[fileName] = new Uint8Array(values.slice().buffer);
      written.push(fileName);
    };
    let unitInPackage = f.unit;
    if (f.components.length === 3) {
      if (f.unit !== VELOCITY_UNIT_CELLS && f.unit !== VELOCITY_UNIT_WORLD) {
        return fail(`速度の単位「${f.unit}」を package の単位（${VELOCITY_UNIT_WORLD}）へ換算できません。`);
      }
      unitInPackage = VELOCITY_UNIT_WORLD;
      const names = AXES.map((a) => `${f.name}_${a}`);
      f.components.forEach(({ values }, k) => {
        put(names[k], f.unit === VELOCITY_UNIT_CELLS
          ? values.map((v) => v * grid.spacing)
          : values);
      });
      if (f.unit === VELOCITY_UNIT_CELLS) {
        conversions.push({
          field: f.name,
          note: `${VELOCITY_UNIT_CELLS} → ${VELOCITY_UNIT_WORLD}: 標本間隔 ${grid.spacing} を掛け、float32 へ丸めた`,
        });
      }
      const info: GridPackageGridInfo & { components: string[] } = {
        name: f.name, gridClass: 'unknown', valueType: 'vec3s', components: names,
      };
      grids.push(info);
    } else {
      put(f.name, f.components[0].values);
      grids.push({
        name: f.name,
        gridClass: f.components[0].kind === 'distance' ? 'level set' : 'fog volume',
        valueType: 'float',
      });
    }
    exported.push({ field: f.name, files: written, unitInPackage });
  }

  return {
    ok: true,
    value: {
      manifest: {
        format: GRID_PACKAGE_FORMAT,
        box: { indexMin: [...grid.indexMin], dims: [...grid.dims] },
        transform: {
          voxelSize: [grid.spacing, grid.spacing, grid.spacing],
          indexOriginWorld: [...grid.indexOriginWorld],
        },
        grids,
        unmappedGrids: [],
        frames: [{ index: grid.time.frameIndex, files: frameFiles }],
      },
      files,
      report: {
        format: GRID_PACKAGE_FORMAT,
        frameIndex: grid.time.frameIndex,
        dims: [...grid.dims],
        exported,
        conversions,
        notCarried: listNotCarried(grid, channels),
        missingV12Fields: missingV12Channels(grid),
      },
    },
  };
}

/* ---------------- import ---------------- */

export interface VolumeImportReport {
  frameIndex: number;
  otherFrames: number[];
  received: { field: VolumeChannelName; gridName: string; reader: string }[];
  /** Manifest keys outside v1, as JSON paths. */
  unknownKeys: string[];
  /** Grids or files that were present and not received. */
  notReceived: { name: string; reason: string }[];
  /** Values v1 does not state and the import filled in. */
  assumed: { item: string; value: unknown }[];
  missingV12Fields: VolumeChannelName[];
}

const V1_KEYS = {
  root: ['format', 'box', 'transform', 'grids', 'unmappedGrids', 'frames'],
  box: ['indexMin', 'dims'],
  transform: ['voxelSize', 'indexOriginWorld'],
  grid: ['name', 'gridClass', 'valueType', 'components', 'deferred'],
  frame: ['index', 'sourceFile', 'files'],
} as const;

/** Every manifest key that v1 does not define, as JSON paths. */
export function unknownGridPackageKeys(input: unknown): string[] {
  const out: string[] = [];
  const scan = (value: unknown, known: readonly string[], path: string) => {
    if (typeof value !== 'object' || value === null) return;
    for (const key of Object.keys(value)) {
      if (!known.includes(key)) out.push(path ? `${path}.${key}` : key);
    }
  };
  if (typeof input !== 'object' || input === null) return out;
  const m = input as Record<string, unknown>;
  scan(m, V1_KEYS.root, '');
  scan(m.box, V1_KEYS.box, 'box');
  scan(m.transform, V1_KEYS.transform, 'transform');
  if (Array.isArray(m.grids)) m.grids.forEach((g, i) => scan(g, V1_KEYS.grid, `grids[${i}]`));
  if (Array.isArray(m.frames)) m.frames.forEach((f, i) => scan(f, V1_KEYS.frame, `frames[${i}]`));
  return out;
}

export interface VolumeImportOptions {
  /** Defaults to the first frame of the package. */
  frameIndex?: number;
  /** v1 does not say what a sample stands for, so the caller
   *  must; there is no default. */
  valuePosition: VolumeValuePosition;
}

/** Aliases in the order the Pyro reader prefers them. */
const FIELD_ALIASES: readonly { field: VolumeChannelName; names: string[]; vector: boolean }[] = [
  { field: 'density', names: ['density'], vector: false },
  { field: 'temperature', names: ['temperature'], vector: false },
  { field: 'fuel', names: ['flame', 'fuel'], vector: false },
  { field: 'velocity', names: ['vel', 'velocity'], vector: true },
  { field: 'sdf', names: ['sdf'], vector: false },
];

/**
 * Read one package frame back into an owned grid. Every field is
 * received by gridPackageFrameValues, i.e. value for value; the
 * readers that interpolate or rescale are separate uses.
 */
export function volumeGridFromGridPackage(
  manifestInput: unknown,
  files: Readonly<Record<string, ArrayBuffer | Uint8Array>>,
  options: VolumeImportOptions,
): VolumeResult<{ grid: VolumeGrid; report: VolumeImportReport }> {
  const parsed = parseGridPackageManifest(manifestInput);
  if (!parsed.ok) return parsed;
  const manifest = parsed.value;
  const frameIndex = options.frameIndex ?? manifest.frames[0].index;
  const frame = manifest.frames.find((f) => f.index === frameIndex);
  if (!frame) return fail(`フレーム ${frameIndex} がグリッドパッケージにありません。`);

  const { valuePosition } = options;
  const [sx, sy, sz] = manifest.transform.voxelSize;
  if (sx !== sy || sy !== sz) {
    return fail(`ボクセル間隔が軸ごとに異なります（${sx}, ${sy}, ${sz}）。体積格子は等方の間隔だけを保持します。`);
  }
  const inputs: VolumeChannelInput[] = [];
  const received: VolumeImportReport['received'] = [];
  const notReceived: VolumeImportReport['notReceived'] = [];
  const consumed = new Set<string>();

  for (const { field, names, vector } of FIELD_ALIASES) {
    for (const name of names) {
      const keys = vector ? AXES.map((a) => `${name}_${a}`) : [name];
      const present = keys.filter((k) => k in frame.files);
      if (present.length === 0) continue;
      present.forEach((k) => consumed.add(k));
      if (inputs.some((i) => i.name === field)) {
        notReceived.push({ name, reason: `同じ場「${field}」を別名の格子から受け取り済み` });
        continue;
      }
      if (present.length < keys.length) {
        notReceived.push({ name, reason: `成分が揃っていない（${present.join(', ')} のみ）` });
        continue;
      }
      const components: Float32Array[] = [];
      for (const key of keys) {
        const bytes = files[frame.files[key]];
        if (!bytes) return fail(`グリッド「${key}」のファイル ${frame.files[key]} がありません。`);
        const values = gridPackageFrameValues(manifest, frameIndex, key, bytes);
        if (!values.ok) return values;
        components.push(values.value);
      }
      inputs.push({
        name: field, valuePosition, components,
        unit: vector ? VELOCITY_UNIT_WORLD : 'package value',
      });
      received.push({ field, gridName: name, reader: VOLUME_FIELD_RECEPTION[field].exactReader });
    }
  }

  const report = (name: string, reason: string) => {
    if (!notReceived.some((n) => n.name === name)) notReceived.push({ name, reason });
  };
  for (const name of manifest.unmappedGrids) report(name, 'ヘルパが対応づけ対象外とした格子');
  for (const g of manifest.grids) {
    if (g.deferred) report(g.name, `ヘルパが未輸出とした格子: ${g.deferred}`);
    else if (!(g.name in GRID_PACKAGE_KNOWN_GRIDS)) report(g.name, 'v1 の既知の格子名ではない');
    else if (!received.some((r) => r.gridName === g.name)) report(g.name, 'このフレームに格子のファイルが無い');
  }
  for (const key of Object.keys(frame.files)) {
    if (!consumed.has(key)) report(key, 'v1 の既知の格子名ではない');
  }

  const built = createVolumeGrid({
    dims: manifest.box.dims,
    indexMin: manifest.box.indexMin,
    spacing: sx,
    indexOriginWorld: manifest.transform.indexOriginWorld,
    coordinateUnit: 'world',
    time: { frameIndex, timeSeconds: null, generation: null },
    source: { system: GRID_PACKAGE_FORMAT, detail: frame.sourceFile ?? '' },
    channels: inputs,
  });
  if (!built.ok) return built;
  return {
    ok: true,
    value: {
      grid: built.value,
      report: {
        frameIndex,
        otherFrames: manifest.frames.map((f) => f.index).filter((i) => i !== frameIndex),
        received,
        unknownKeys: unknownGridPackageKeys(manifestInput),
        notReceived,
        assumed: [
          { item: 'background', value: 0 },
          { item: 'valuePosition', value: valuePosition },
          { item: 'coordinateUnit', value: 'world' },
          { item: 'velocityUnit', value: VELOCITY_UNIT_WORLD },
          { item: 'timeSeconds', value: null },
          { item: 'generation', value: null },
        ],
        missingV12Fields: missingV12Channels(built.value),
      },
    },
  };
}

/* ---------------- the converting reader, with its record ---------------- */

/** pyroSeedFromGridPackage plus the record of what it did. */
export function pyroSeedWithConversionRecord(
  manifest: GridPackageManifest,
  frameIndex: number,
  files: Readonly<Record<string, ArrayBuffer | Uint8Array>>,
  options: PyroSeedOptions,
): VolumeResult<{ seed: PyroSeed; conversions: VolumeConversion[] }> {
  const built = pyroSeedFromGridPackage(manifest, frameIndex, files, options);
  if (!built.ok) return built;
  const seed = built.value;
  const resample = `${manifest.box.dims.join('×')} → ${seed.resolution}³、${PYRO_RESAMPLE}`;
  const conversions: VolumeConversion[] = [
    { field: 'density', note: `${resample}、${options.densityScale ?? 1} 倍` },
  ];
  const absent = seed.report.gridsAbsent;
  if (!absent.includes('temperature')) {
    conversions.push({
      field: 'temperature',
      note: `${resample}、${options.temperatureScale} で割る。上限で丸めたマス ${seed.report.clampedTemperatureCells}`,
    });
  }
  if (!absent.includes('fuel')) {
    conversions.push({ field: 'fuel', note: `${resample}、${options.fuelScale ?? 1} 倍` });
  }
  if (seed.velocity) {
    conversions.push({
      field: 'velocity',
      note: `${resample}、${VELOCITY_UNIT_WORLD} → ${VELOCITY_UNIT_CELLS}: マス幅 ${(2 * seed.halfExtent) / seed.resolution} で割る`,
    });
  }
  return { ok: true, value: { seed, conversions } };
}

/* ---------------- files ---------------- */

/** Panel entry point of the export: edition gate, then one ZIP. */
export async function buildVolumeGridPackageZip(
  grid: VolumeGrid,
  edition?: string,
): Promise<VolumeResult<{ fileName: string; buffer: ArrayBuffer; report: VolumeExportReport }>> {
  if (!stateCacheExportAllowed(edition)) {
    return fail('公開版では体積格子の書き出しはできません（完全版の機能です）。');
  }
  const encoded = encodeGridPackage(grid);
  if (!encoded.ok) return encoded;
  const { manifest, files, report } = encoded.value;
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file(VOLUME_EXPORT_REPORT_FILE, JSON.stringify(report, null, 2));
  for (const [name, bytes] of Object.entries(files)) zip.file(name, bytes);
  const buffer = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  return { ok: true, value: { fileName: VOLUME_PACKAGE_ZIP_NAME, buffer, report } };
}

/** Read a zipped grid package (manifest.json at the root). */
export async function readVolumeGridPackageZip(
  buffer: ArrayBuffer,
  options: VolumeImportOptions,
): Promise<VolumeResult<{ grid: VolumeGrid; report: VolumeImportReport }>> {
  const { default: JSZip } = await import('jszip');
  const files: Record<string, Uint8Array> = {};
  let manifest: unknown;
  try {
    const zip = await JSZip.loadAsync(buffer);
    const entry = zip.file('manifest.json');
    if (!entry) return fail('ZIP の直下に manifest.json がありません。');
    manifest = JSON.parse(await entry.async('string')) as unknown;
    for (const item of Object.values(zip.files)) {
      if (item.name.endsWith('.f32')) files[item.name] = await item.async('uint8array');
    }
  } catch (error) {
    return fail(`グリッドパッケージの ZIP を読めません（${error instanceof Error ? error.message : String(error)}）。`);
  }
  return volumeGridFromGridPackage(manifest, files, options);
}
