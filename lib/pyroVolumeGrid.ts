import { PYRO_GRID_LAYOUTS, pyroGridAtlasSize } from './pyroGrid';
import { createVolumeGrid, type VolumeGrid, type VolumeResult } from './volumeGrid';
import { VELOCITY_UNIT_CELLS } from './volumeGridExchange';

/**
 * Phlox (Pyro grid solver) -> owned volume grid (U4-7b, V12).
 *
 * The solver keeps its 3D fields as 2D atlases (one z slice per
 * tile). This module unpacks read-back atlases into dense blocks
 * and names their coordinates; the GPU read itself is
 * components/pyroVolumeCapture.ts, so everything here is testable
 * without a GPU.
 *
 * COORDINATES: cell-centre convention over the cube
 * [-halfExtent, +halfExtent]^3 (lib/pyroGrid.ts), so sample 0
 * sits half a cell inside the domain face.
 *
 * VALUES are held verbatim in the solver's own units: density and
 * fuel in solver amounts, temperature normalised to
 * [0, PYRO_GRID_TEMP_MAX], velocity in cells/second.
 *
 * REQUEST CHANNEL: the panel asks, the simulation loop answers
 * once on its next frame — the same one-shot shape as the point
 * cloud capture. Nothing is read back unless asked.
 */

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** Pull one channel (0..3) of an RGBA atlas into an N^3 block. */
export function unpackPyroAtlasChannel(
  rgba: Float32Array,
  n: number,
  channel: 0 | 1 | 2 | 3,
): Float32Array {
  const { cols } = PYRO_GRID_LAYOUTS[n];
  const width = cols * n;
  const out = new Float32Array(n * n * n);
  let i = 0;
  for (let z = 0; z < n; z++) {
    const originX = (z % cols) * n;
    const originY = Math.floor(z / cols) * n;
    for (let y = 0; y < n; y++) {
      let texel = originX + width * (originY + y);
      for (let x = 0; x < n; x++, i++, texel++) out[i] = rgba[texel * 4 + channel];
    }
  }
  return out;
}

export interface PyroAtlasReadback {
  resolution: number;
  /** r = density, g = temperature, b = fuel. */
  scalar: Float32Array;
  /** rgb = velocity, cells/second. */
  velocity: Float32Array;
  halfExtent: number;
  /** Completed solver steps. */
  step: number;
  timeSeconds: number;
}

export function volumeGridFromPyroAtlases(read: PyroAtlasReadback): VolumeResult<VolumeGrid> {
  const n = read.resolution;
  const size = pyroGridAtlasSize(n);
  if (!size) return fail(`Phlox 解像度 ${n} のアトラス配置がありません。`);
  const length = size.width * size.height * 4;
  if (read.scalar.length !== length || read.velocity.length !== length) {
    return fail(`Phlox アトラスの要素数が想定と違います（想定 ${length}）。`);
  }
  if (!(read.halfExtent > 0)) return fail(`halfExtent（${read.halfExtent}）が正ではありません。`);
  const cell = (2 * read.halfExtent) / n;
  const origin = -read.halfExtent + 0.5 * cell;
  const valuePosition = 'cell-center' as const;
  return createVolumeGrid({
    dims: [n, n, n],
    indexMin: [0, 0, 0],
    spacing: cell,
    indexOriginWorld: [origin, origin, origin],
    coordinateUnit: 'world',
    time: { frameIndex: read.step, timeSeconds: read.timeSeconds, generation: read.step },
    source: { system: 'phlox-grid', detail: `${n}³ WebGL grid solver` },
    channels: [
      { name: 'density', unit: 'solver density', valuePosition, components: [unpackPyroAtlasChannel(read.scalar, n, 0)] },
      { name: 'temperature', unit: 'normalised temperature', valuePosition, components: [unpackPyroAtlasChannel(read.scalar, n, 1)] },
      { name: 'fuel', unit: 'solver fuel', valuePosition, components: [unpackPyroAtlasChannel(read.scalar, n, 2)] },
      {
        name: 'velocity', unit: VELOCITY_UNIT_CELLS, valuePosition,
        components: [0, 1, 2].map((c) => unpackPyroAtlasChannel(read.velocity, n, c as 0 | 1 | 2)),
      },
    ],
  });
}

/* ---------------- one-shot request channel ---------------- */

type Settle = (result: VolumeResult<VolumeGrid>) => void;

let pending: Settle[] = [];

/** Ask the running simulation for its current volume. Resolves
 *  with an error when no frame answers within the timeout. */
export function requestPyroVolume(timeoutMs = 3000): Promise<VolumeResult<VolumeGrid>> {
  return new Promise((resolve) => {
    const settle: Settle = (result) => {
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      pending = pending.filter((p) => p !== settle);
      resolve(fail('シミュレーションのフレームが進んでいないため、体積格子を取り出せませんでした。'));
    }, timeoutMs);
    pending.push(settle);
  });
}

/** Called by the simulation loop every frame; `capture` runs only
 *  when somebody asked. */
export function servePyroVolumeRequests(capture: () => VolumeResult<VolumeGrid>): void {
  if (pending.length === 0) return;
  const waiting = pending;
  pending = [];
  let result: VolumeResult<VolumeGrid>;
  try {
    result = capture();
  } catch (error) {
    result = fail(`体積格子の取り出しに失敗しました（${error instanceof Error ? error.message : String(error)}）。`);
  }
  for (const settle of waiting) settle(result);
}
