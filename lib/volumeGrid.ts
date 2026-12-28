import type { DensityField } from './stateCacheSkinning';
import {
  validateVolumeField,
  volumeSampleOffset,
  type VolumeField,
  type VolumeFieldConversion,
  type VolumeFieldKind,
  type VolumeFieldResult,
  type VolumeValuePosition,
} from './volumeField';

/**
 * Product-owned logical volume grid (U4-7b: voxel smoke / fire
 * V12 and RealFlow §4 Hybrido Mesh share it). It wraps the
 * container shared with U4-7a (lib/volumeField.ts, design:
 * SHARED-DESIGN-U47.md) and adds what that type leaves to this
 * unit; the shared columns keep their meaning.
 *
 * WHAT "OWNED" MEANS (J-7 item 4): the product holds, as its own
 * data, the values, the coordinates and units, the background
 * value, the active region, the time and generation, and the
 * source. It is a LOGICAL grid: the values are dense blocks and
 * no OpenVDB sparse tree is built or implied.
 *
 * WHAT THIS MODULE IS NOT: it knows nothing about files. The
 * exchange format (grid-package-v1) lives in
 * lib/volumeGridExchange.ts, and what that format cannot carry is
 * reported there — the grid is never cut down to fit it.
 *
 * COORDINATES: every channel shares one index frame; sample
 * (x, y, z) sits at world
 *   indexOriginWorld + spacing * (indexMin + (x, y, z)).
 * The frame is stored as given, so it survives an exchange bit
 * for bit; each VolumeField's domainMin is derived from it once,
 * at construction.
 */

export type VolumeChannelName = 'density' | 'temperature' | 'fuel' | 'velocity' | 'sdf';
export type Vec3 = [number, number, number];

/** V12's required channels. sdf is legal, but not a V12 one. */
export const V12_REQUIRED_CHANNELS: readonly VolumeChannelName[] = [
  'density', 'temperature', 'fuel', 'velocity',
];

/** Scalars hold one VolumeField, velocity one per component. */
const CHANNEL_SHAPE: Readonly<Record<VolumeChannelName, { kind: VolumeFieldKind; arity: number }>> = {
  density: { kind: 'density', arity: 1 },
  temperature: { kind: 'density', arity: 1 },
  fuel: { kind: 'density', arity: 1 },
  velocity: { kind: 'density', arity: 3 },
  sdf: { kind: 'distance', arity: 1 },
};

/** Inclusive index bounds, in the same index frame as indexMin. */
export interface VolumeIndexBounds {
  min: Vec3;
  max: Vec3;
}

export interface VolumeChannel {
  name: VolumeChannelName;
  /** What one unit of the stored number means. */
  unit: string;
  components: VolumeField[];
  /** Bounds of the samples that differ from the background;
   *  null when every sample equals it. */
  activeRegion: VolumeIndexBounds | null;
}

export interface VolumeGridTime {
  frameIndex: number;
  /** Null when the source does not know its time. */
  timeSeconds: number | null;
  /** Counts the source's states; null when unknown. */
  generation: number | null;
}

export interface VolumeGridSource {
  /** e.g. 'phlox-grid', 'state-cache-density', 'grid-package-v1' */
  system: string;
  detail: string;
}

export interface VolumeGridFrame {
  dims: Vec3;
  indexMin: Vec3;
  /** Isotropic, as the shared container requires. */
  spacing: number;
  indexOriginWorld: Vec3;
  coordinateUnit: string;
  time: VolumeGridTime;
  source: VolumeGridSource;
}

export interface VolumeGrid extends VolumeGridFrame {
  channels: Partial<Record<VolumeChannelName, VolumeChannel>>;
}

export type VolumeResult<T> = VolumeFieldResult<T>;

export interface VolumeChannelInput {
  name: VolumeChannelName;
  unit: string;
  valuePosition: VolumeValuePosition;
  /** One number per component; 0 when the source has none. */
  background?: number[];
  components: Float32Array[];
}

export interface VolumeGridInput extends VolumeGridFrame {
  channels: VolumeChannelInput[];
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

function activeRegionOf(
  components: readonly VolumeField[], dims: Vec3, indexMin: Vec3,
): VolumeIndexBounds | null {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const bg = components.map((c) => Math.fround(c.background));
  let i = 0;
  for (let z = 0; z < dims[2]; z++) {
    for (let y = 0; y < dims[1]; y++) {
      for (let x = 0; x < dims[0]; x++, i++) {
        if (!components.some((c, k) => c.values[i] !== bg[k])) continue;
        if (x < min[0]) min[0] = x;
        if (y < min[1]) min[1] = y;
        if (z < min[2]) min[2] = z;
        if (x > max[0]) max[0] = x;
        if (y > max[1]) max[1] = y;
        if (z > max[2]) max[2] = z;
      }
    }
  }
  if (max[0] < 0) return null;
  return {
    min: [min[0] + indexMin[0], min[1] + indexMin[1], min[2] + indexMin[2]],
    max: [max[0] + indexMin[0], max[1] + indexMin[1], max[2] + indexMin[2]],
  };
}

/**
 * Build an owned grid. The values are COPIED, so the grid stays
 * what it was when the source moves on. Shapes that do not match
 * and non-finite values are refused, never repaired.
 */
export function createVolumeGrid(input: VolumeGridInput): VolumeResult<VolumeGrid> {
  const { dims, indexMin, spacing, indexOriginWorld } = input;
  if (indexMin.length !== 3 || !indexMin.every(Number.isInteger)) {
    return fail(`体積格子の indexMin が整数ではありません（${indexMin.join(', ')}）。`);
  }
  if (!Number.isInteger(input.time.frameIndex)) {
    return fail(`体積格子のフレーム番号が整数ではありません（${input.time.frameIndex}）。`);
  }
  if (input.channels.length === 0) return fail('体積格子に場がありません。');
  const channels: VolumeGrid['channels'] = {};
  for (const c of input.channels) {
    if (channels[c.name]) return fail(`場「${c.name}」が重複しています。`);
    const { kind, arity } = CHANNEL_SHAPE[c.name];
    const background = c.background ?? new Array<number>(arity).fill(0);
    if (c.components.length !== arity || background.length !== arity) {
      return fail(`場「${c.name}」の成分数が想定と違います（値 ${c.components.length}、背景値 ${background.length}、想定 ${arity}）。`);
    }
    const offset = volumeSampleOffset({ valuePosition: c.valuePosition, spacing });
    const domainMin: Vec3 = [
      indexOriginWorld[0] + spacing * indexMin[0] - offset,
      indexOriginWorld[1] + spacing * indexMin[1] - offset,
      indexOriginWorld[2] + spacing * indexMin[2] - offset,
    ];
    const components: VolumeField[] = [];
    for (let k = 0; k < arity; k++) {
      const checked = validateVolumeField({
        kind, valuePosition: c.valuePosition, dims: [...dims], spacing, domainMin,
        background: background[k], values: c.components[k].slice(),
      });
      if (!checked.ok) return fail(`場「${c.name}」: ${checked.error}`);
      components.push(checked.value);
    }
    channels[c.name] = {
      name: c.name,
      unit: c.unit,
      components,
      activeRegion: activeRegionOf(components, dims, indexMin),
    };
  }
  return {
    ok: true,
    value: {
      dims: [...dims],
      indexMin: [...indexMin],
      spacing,
      indexOriginWorld: [...indexOriginWorld],
      coordinateUnit: input.coordinateUnit,
      time: { ...input.time },
      source: { ...input.source },
      channels,
    },
  };
}

export function missingV12Channels(grid: VolumeGrid): VolumeChannelName[] {
  return V12_REQUIRED_CHANNELS.filter((name) => !grid.channels[name]);
}

/* ---------------- mesh use (Hybrido Mesh) ---------------- */

/** Own a density field the product already builds from its
 *  state-cache particles, as a one-field node grid. */
export function volumeGridFromDensityField(
  field: DensityField,
  time: VolumeGridTime,
  source: VolumeGridSource,
): VolumeResult<VolumeGrid> {
  const n = field.resolution;
  return createVolumeGrid({
    dims: [n, n, n],
    indexMin: [0, 0, 0],
    spacing: field.spacing,
    indexOriginWorld: [-field.extent, -field.extent, -field.extent],
    coordinateUnit: 'world',
    time,
    source,
    channels: [{
      name: 'density', unit: 'field (kernel sum / rest density)', valuePosition: 'node',
      components: [field.values],
    }],
  });
}

export interface VolumeDensityView {
  field: DensityField;
  conversion: VolumeFieldConversion;
}

/**
 * Hand a held density channel to the mesh side, in the shape
 * extractIsosurface takes. This is the shared design's lossless
 * re-reading: values and sample positions stay, only the domain's
 * description changes, and the half-cell is stated in the
 * conversion. What DensityField cannot express (non-cubic,
 * off-centre) is refused, matching densityFieldFromGridPackage.
 */
export function densityFieldFromVolumeGrid(
  grid: VolumeGrid,
  name: VolumeChannelName = 'density',
): VolumeResult<VolumeDensityView> {
  const channel = grid.channels[name];
  if (!channel) return fail(`体積格子に場「${name}」がありません。`);
  const [field] = channel.components;
  if (channel.components.length !== 1 || field.kind !== 'density') {
    return fail(`場「${name}」はスカラーの密度ではないため、等値面の密度入力にはできません。`);
  }
  const [dx, dy, dz] = grid.dims;
  if (dx !== dy || dy !== dz) {
    return fail(`格子の寸法が立方体ではありません（${dx}×${dy}×${dz}）。`);
  }
  const extents = [0, 1, 2].map((k) => -(grid.indexOriginWorld[k] + grid.spacing * grid.indexMin[k]));
  if (extents[0] !== extents[1] || extents[1] !== extents[2] || !(extents[0] > 0)) {
    return fail(`格子の原点が軸対称ではありません（extent 換算 ${extents.join(', ')}）。`);
  }
  return {
    ok: true,
    value: {
      field: {
        resolution: dx,
        extent: extents[0],
        spacing: grid.spacing,
        values: field.values,
        usedParticles: 0,
        skippedParticles: 0,
      },
      conversion: {
        from: { kind: field.kind, valuePosition: field.valuePosition },
        to: { kind: 'density', valuePosition: 'node' },
        originShift: volumeSampleOffset(field),
        resampled: false,
        ghostLayers: 0,
        valueMap: 'identity',
      },
    },
  };
}

/* ---------------- the held grid ---------------- */

let held: VolumeGrid | null = null;
const listeners = new Set<() => void>();

/** The grid the product currently holds (session memory only). */
export function getHeldVolumeGrid(): VolumeGrid | null {
  return held;
}

export function setHeldVolumeGrid(grid: VolumeGrid | null): void {
  held = grid;
  for (const listener of Array.from(listeners)) listener();
}

export function subscribeHeldVolumeGrid(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
