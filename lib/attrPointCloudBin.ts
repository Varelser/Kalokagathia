import { buildUnitPositions, type AttrPointCloud } from './attrPointCloud';
import type { DataTable } from './dataTable';

/**
 * BIN ingest for large static attribute point clouds (GS-14
 * premise work; placement sheet candidate C — a dedicated path
 * that never goes through lib/dataTable.ts).
 *
 * Why a separate path: the shared table parser caps rows at
 * DATA_TABLE_MAX_ROWS (8,192) and silently truncates beyond it,
 * and holding a million-row table as row arrays costs an
 * estimated 100–200 MB. The fixed GS-14 dataset (1,000,000
 * points) cannot enter through that path at all. This path reads
 * the registered binary form directly into the same cloud object
 * the table path builds, so every downstream consumer (morph
 * 'data' target, attribute 'data' source) works unchanged.
 *
 * Format (fixed by the GS-14 registration): float32
 * little-endian, interleaved (x, y, z, intensity), 16 bytes per
 * point, no header. The columns are therefore always
 * ['x', 'y', 'z', 'intensity'].
 *
 * Retention: positions (12 MB at 1M points) + normalized
 * (16 MB) + unitPositions (12 MB) + the raw intensity column
 * (4 MB) — Float32Arrays only. The caller's ArrayBuffer is read
 * once into an owned copy, so the caller can release its buffer
 * as soon as this returns; nothing in the cloud references it.
 *
 * The cloud's table carries real columns / mins / maxs, but its
 * `rows` is a LAZY VIEW (a Proxy over a sparse array) that
 * materialises one row array per access from positions + the
 * raw intensity column. Materialising a million row arrays up
 * front is exactly the retention this path exists to avoid; the
 * actual consumers of table.rows only ever touch single rows
 * (sampleAttrColumnRaw) or a bounded head slice (the store's
 * first-2,048-rows persistence in lib/attrPointCloud.ts).
 *
 * Limits and failure behaviour: the point count is capped at
 * ATTR_BIN_MAX_POINTS and an over-cap file is REJECTED whole
 * (this returns null) — never silently truncated, which is the
 * failure mode this path replaces. A byte length that is not a
 * multiple of 16, an empty file, and any file containing a
 * non-finite value are likewise rejected whole.
 */

export const ATTR_BIN_BYTES_PER_POINT = 16;
/** GS-14 stage-2 registration cap (10,000,000 points): the
 *  largest cloud this dedicated path accepts. The renderer's
 *  grid capacity is a separate limit and is unchanged. */
export const ATTR_BIN_MAX_POINTS = 10_000_000;
export const ATTR_BIN_COLUMNS: readonly string[] = ['x', 'y', 'z', 'intensity'];

const FLOATS_PER_POINT = 4;
const COLS = 4;

function platformIsLittleEndian(): boolean {
  const probe = new Uint32Array([0x01020304]);
  return new Uint8Array(probe.buffer)[0] === 0x04;
}

function readInterleaved(buffer: ArrayBuffer, count: number): Float32Array {
  if (platformIsLittleEndian()) {
    // Copy out of the caller's buffer (slice), so the buffer
    // itself is releasable once the cloud is built.
    return new Float32Array(buffer).slice();
  }
  const view = new DataView(buffer);
  const out = new Float32Array(count * FLOATS_PER_POINT);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

function rowIndex(prop: string | symbol, count: number): number {
  if (typeof prop !== 'string') return -1;
  const i = Number(prop);
  return Number.isInteger(i) && i >= 0 && i < count && String(i) === prop ? i : -1;
}

function lazyRows(count: number, positions: Float32Array, intensity: Float32Array): (number | null)[][] {
  const backing: (number[] | undefined)[] = Array.from({ length: count });
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      const i = rowIndex(prop, count);
      if (i >= 0) {
        return [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], intensity[i]];
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      if (rowIndex(prop, count) >= 0) return true;
      return Reflect.has(target, prop);
    },
  });
  return proxy as unknown as (number | null)[][];
}

/** Parse a BIN buffer (see the format note above) into an
 *  attribute point cloud, or null when the file is not an
 *  acceptable BIN point set. */
export function parseAttrPointCloudBin(buffer: ArrayBuffer, version = 0): AttrPointCloud | null {
  if (!buffer || buffer.byteLength === 0) return null;
  if (buffer.byteLength % ATTR_BIN_BYTES_PER_POINT !== 0) return null;
  const count = buffer.byteLength / ATTR_BIN_BYTES_PER_POINT;
  if (count > ATTR_BIN_MAX_POINTS) return null;

  const data = readInterleaved(buffer, count);

  const positions = new Float32Array(count * 3);
  const intensity = new Float32Array(count);
  const mins = [Infinity, Infinity, Infinity, Infinity];
  const maxs = [-Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const x = data[i * FLOATS_PER_POINT];
    const y = data[i * FLOATS_PER_POINT + 1];
    const z = data[i * FLOATS_PER_POINT + 2];
    const w = data[i * FLOATS_PER_POINT + 3];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
      return null;
    }
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    intensity[i] = w;
    if (x < mins[0]) mins[0] = x;
    if (x > maxs[0]) maxs[0] = x;
    if (y < mins[1]) mins[1] = y;
    if (y > maxs[1]) maxs[1] = y;
    if (z < mins[2]) mins[2] = z;
    if (z > maxs[2]) maxs[2] = z;
    if (w < mins[3]) mins[3] = w;
    if (w > maxs[3]) maxs[3] = w;
  }

  // Normalised per column by the column range — the same rule
  // as the table path (buildCloud in lib/attrPointCloud.ts):
  // (v - min) / span clamped to [0, 1], a constant column
  // normalises to 0.5.
  const normalized = new Float32Array(count * COLS);
  for (let j = 0; j < COLS; j++) {
    const min = mins[j];
    const span = maxs[j] - min;
    for (let i = 0; i < count; i++) {
      const v = j < 3 ? positions[i * 3 + j] : intensity[i];
      normalized[i * COLS + j] = span > 0 ? Math.min(1, Math.max(0, (v - min) / span)) : 0.5;
    }
  }

  const unitPositions = buildUnitPositions(positions);

  const table: DataTable = {
    columns: [...ATTR_BIN_COLUMNS],
    rows: lazyRows(count, positions, intensity),
    mins,
    maxs,
  };
  return { table, xCol: 0, yCol: 1, zCol: 2, positions, normalized, unitPositions, version };
}
