// Splat distance LOD (plan (3) unit S4): spatial chunks with
// a moment-matched coarse level per chunk, per-chunk level
// selection by camera distance, and a display set rebuilt
// from the retained source set whenever a chunk's level
// flips. Everything here is pure data work — the supply and
// draw paths consume the display set exactly like any other
// SplatColumns, and the source set is never modified (all
// points stay retained on the source side; the display set
// is a view-sized copy).
//
// The coarse representative is ONE splat per chunk built by
// moment matching, not decimation: its centre is the
// opacity-weighted mean of the members, its covariance is
// the weighted mean of the members' covariances plus the
// spread of their centres (so the parent covers the
// children's extent), its colour / shY / SH coefficients
// (degree 1 and bands 2/3 alike — the evaluation is
// linear in the coefficients) are the weighted means
// (the mixed colour is inherited), and its opacity is
// the members' combined coverage 1 - prod(1 - a_i).

import * as React from 'react';
import {
  buildSplatColumnsFromChannels,
  type SplatColumns,
  type SplatColumnsChannels,
} from './gpgpuSplatColumns';
import { shRestCoefficientsPerSplat } from './gpgpuSplatSh';

/** Target members per chunk (the grid resolution derives
 *  from the set size and this target). */
export const SPLAT_LOD_CHUNK_TARGET = 256;

/** Distance threshold factor: a chunk goes coarse when the
 *  camera distance exceeds radius * this * the user's
 *  distance multiplier. */
export const SPLAT_LOD_DISTANCE_FACTOR = 12;

export interface SplatLodChunk {
  /** Spatial centre of the chunk (bounds centre of the
   *  member centres). */
  center: [number, number, number];
  /** Covering radius: farthest member centre plus that
   *  member's largest scale. */
  radius: number;
  /** Range of members in the LOD working order. */
  fineStart: number;
  fineCount: number;
  /** Index of the chunk's coarse representative in the
   *  coarse channel set. */
  coarseIndex: number;
}

export interface SplatLodSet {
  chunks: SplatLodChunk[];
  /** Working order: order[i] is the source splat index of
   *  the i-th member in chunk-major order. */
  order: Uint32Array;
  /** One representative per chunk, channel form. */
  coarse: {
    positions: Float32Array;
    scales: Float32Array;
    rotations: Float32Array;
    opacities: Float32Array;
    colors: Float32Array | null;
    shY: Float32Array | null;
    sh1: Float32Array | null;
    shRest: Float32Array | null;
  };
  sourceCount: number;
}

/** Extract per-splat channels back out of a built column
 *  set's payloads (the inverse of the payload fill, for the
 *  channels the LOD build reads). */
export function splatChannelsFromColumns(columns: SplatColumns): SplatColumnsChannels {
  const n = columns.count;
  const positions = new Float32Array(n * 3);
  const scales = new Float32Array(n * 3);
  const rotations = new Float32Array(n * 4);
  const opacities = new Float32Array(n);
  const colors = columns.hasColor ? new Float32Array(n * 3) : null;
  const shY = columns.hasShY ? new Float32Array(n) : null;
  const sh1 = columns.hasSh1 && columns.sh1Data ? new Float32Array(n * 9) : null;
  const restPerChannel = shRestCoefficientsPerSplat(columns.shDegree) / 3;
  const shRest = restPerChannel > 0 && columns.shRestData
    ? new Float32Array(n * restPerChannel * 3)
    : null;
  for (let i = 0; i < n; i++) {
    positions[i * 3] = columns.centerData[i * 4];
    positions[i * 3 + 1] = columns.centerData[i * 4 + 1];
    positions[i * 3 + 2] = columns.centerData[i * 4 + 2];
    scales[i * 3] = columns.paramData[i * 4];
    scales[i * 3 + 1] = columns.paramData[i * 4 + 1];
    scales[i * 3 + 2] = columns.paramData[i * 4 + 2];
    opacities[i] = columns.paramData[i * 4 + 3];
    rotations[i * 4] = columns.rotData[i * 4];
    rotations[i * 4 + 1] = columns.rotData[i * 4 + 1];
    rotations[i * 4 + 2] = columns.rotData[i * 4 + 2];
    rotations[i * 4 + 3] = columns.rotData[i * 4 + 3];
    if (colors) {
      colors[i * 3] = columns.colorData[i * 4];
      colors[i * 3 + 1] = columns.colorData[i * 4 + 1];
      colors[i * 3 + 2] = columns.colorData[i * 4 + 2];
    }
    if (shY) shY[i] = columns.colorData[i * 4 + 3];
    if (sh1 && columns.sh1Data) {
      // sh1Data texel (i*3+k) holds coefficient k's RGB, the
      // transpose of the f_rest order (channel-major).
      for (let k = 0; k < 3; k++) {
        const texel = (i * 3 + k) * 4;
        sh1[i * 9 + k] = columns.sh1Data[texel];
        sh1[i * 9 + 3 + k] = columns.sh1Data[texel + 1];
        sh1[i * 9 + 6 + k] = columns.sh1Data[texel + 2];
      }
    }
    if (shRest && columns.shRestData) {
      // The inverse of the payload's block transpose:
      // block texel t (three per block row) holds
      // coefficient t + 3's RGB.
      const rowsPerSplat = Math.ceil(restPerChannel / 3);
      const texSize = columns.texSize;
      for (let t = 0; t < restPerChannel; t++) {
        const x = (i % texSize) * 3 + (t % 3);
        const y = Math.floor(i / texSize) * rowsPerSplat + Math.floor(t / 3);
        const texel = (y * texSize * 3 + x) * 4;
        shRest[i * restPerChannel * 3 + t] = columns.shRestData[texel];
        shRest[i * restPerChannel * 3 + restPerChannel + t] = columns.shRestData[texel + 1];
        shRest[i * restPerChannel * 3 + restPerChannel * 2 + t] = columns.shRestData[texel + 2];
      }
    }
  }
  return { positions, scales, rotations, opacities, colors, shY, sh1, shRest, table: columns.table };
}

/** Covariance matrix (row-major 3x3) of one splat from its
 *  scale and quaternion: R * diag(s^2) * R^T. */
function splatCovariance(scale: [number, number, number], q: [number, number, number, number], out: Float64Array): void {
  const [x, y, z, w] = q;
  const r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - z * w), r02 = 2 * (x * z + y * w);
  const r10 = 2 * (x * y + z * w), r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - x * w);
  const r20 = 2 * (x * z - y * w), r21 = 2 * (y * z + x * w), r22 = 1 - 2 * (x * x + y * y);
  const d0 = scale[0] * scale[0], d1 = scale[1] * scale[1], d2 = scale[2] * scale[2];
  // C = R * diag(d) * R^T, symmetric.
  out[0] = r00 * r00 * d0 + r01 * r01 * d1 + r02 * r02 * d2;
  out[1] = r00 * r10 * d0 + r01 * r11 * d1 + r02 * r12 * d2;
  out[2] = r00 * r20 * d0 + r01 * r21 * d1 + r02 * r22 * d2;
  out[4] = r10 * r10 * d0 + r11 * r11 * d1 + r12 * r12 * d2;
  out[5] = r10 * r20 * d0 + r11 * r21 * d1 + r12 * r22 * d2;
  out[8] = r20 * r20 * d0 + r21 * r21 * d1 + r22 * r22 * d2;
  out[3] = out[1]; out[6] = out[2]; out[7] = out[5];
}

/** Eigendecomposition of a symmetric 3x3 by cyclic Jacobi
 *  sweeps (fixed order, fixed sweep cap: deterministic).
 *  Returns eigenvalues (descending) and the eigenvector
 *  matrix (columns, right-handed) as a quaternion. */
function covarianceToScaleQuat(cov: Float64Array): { scale: [number, number, number]; quat: [number, number, number, number] } {
  const a = new Float64Array(cov);
  const v = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  for (let sweep = 0; sweep < 24; sweep++) {
    const off = Math.abs(a[1]) + Math.abs(a[2]) + Math.abs(a[5]);
    if (off < 1e-14) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      const apq = a[p * 3 + q];
      if (Math.abs(apq) < 1e-300) continue;
      const app = a[p * 3 + p], aqq = a[q * 3 + q];
      // Standard Jacobi angle (Numerical Recipes form).
      const tau = (aqq - app) / (2 * apq);
      const t = Math.sign(tau) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k * 3 + p], akq = a[k * 3 + q];
        a[k * 3 + p] = c * akp - s * akq;
        a[k * 3 + q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p * 3 + k], aqk = a[q * 3 + k];
        a[p * 3 + k] = c * apk - s * aqk;
        a[q * 3 + k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k * 3 + p], vkq = v[k * 3 + q];
        v[k * 3 + p] = c * vkp - s * vkq;
        v[k * 3 + q] = s * vkp + c * vkq;
      }
    }
  }
  // Sort eigenpairs by eigenvalue, descending.
  const idx = [0, 1, 2].sort((m, n) => a[n * 3 + n] - a[m * 3 + m]);
  const scale: [number, number, number] = [0, 0, 0];
  const cols: number[][] = [[], [], []];
  for (let j = 0; j < 3; j++) {
    const src = idx[j];
    scale[j] = Math.sqrt(Math.max(a[src * 3 + src], 0));
    cols[j] = [v[src], v[3 + src], v[6 + src]];
  }
  // Right-handed basis: flip the last column if the
  // determinant went negative.
  const det = cols[0][0] * (cols[1][1] * cols[2][2] - cols[1][2] * cols[2][1])
    - cols[1][0] * (cols[0][1] * cols[2][2] - cols[0][2] * cols[2][1])
    + cols[2][0] * (cols[0][1] * cols[1][2] - cols[0][2] * cols[1][1]);
  if (det < 0) { cols[2] = cols[2].map((x) => -x); }
  // Rotation matrix (columns are the eigenvectors) to a
  // quaternion, largest-component branch (stable).
  const m00 = cols[0][0], m10 = cols[0][1], m20 = cols[0][2];
  const m01 = cols[1][0], m11 = cols[1][1], m21 = cols[1][2];
  const m02 = cols[2][0], m12 = cols[2][1], m22 = cols[2][2];
  const trace = m00 + m11 + m22;
  let qx: number, qy: number, qz: number, qw: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    qw = 0.25 * s; qx = (m21 - m12) / s; qy = (m02 - m20) / s; qz = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    qw = (m21 - m12) / s; qx = 0.25 * s; qy = (m01 + m10) / s; qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    qw = (m02 - m20) / s; qx = (m01 + m10) / s; qy = 0.25 * s; qz = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    qw = (m10 - m01) / s; qx = (m02 + m20) / s; qy = (m12 + m21) / s; qz = 0.25 * s;
  }
  const qlen = Math.hypot(qx, qy, qz, qw);
  if (!(qlen > 1e-12)) return { scale, quat: [0, 0, 0, 1] };
  qx /= qlen; qy /= qlen; qz /= qlen; qw /= qlen;
  if (qw < 0) { qx = -qx; qy = -qy; qz = -qz; qw = -qw; }
  return { scale, quat: [qx, qy, qz, qw] };
}

/**
 * Build the LOD set for a column set: chunk partition
 * (balanced kd-tree median splits, deterministic), the
 * working order, and one moment-matched representative
 * per chunk. Returns null for an empty set.
 */
export function buildSplatLod(columns: SplatColumns): SplatLodSet | null {
  const n = columns.count;
  if (n <= 0) return null;
  const ch = splatChannelsFromColumns(columns);

  // Partition: recursive median splits on the longest axis
  // (a balanced kd-tree). Median splits keep chunks near
  // the target size AND spatially tight — a uniform grid
  // over the whole bounds cannot separate distant clusters
  // without an impractical resolution. Deterministic: the
  // sort key is (coordinate, source index) and the split
  // point is the exact median.
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  const runs: Array<{ start: number; count: number }> = [];
  const split = (start: number, count: number, depth: number): void => {
    if (count <= SPLAT_LOD_CHUNK_TARGET || depth >= 16) {
      runs.push({ start, count });
      return;
    }
    let lo = [Infinity, Infinity, Infinity];
    let hi = [-Infinity, -Infinity, -Infinity];
    for (let j = 0; j < count; j++) {
      const i = order[start + j];
      for (let a = 0; a < 3; a++) {
        const v = ch.positions[i * 3 + a];
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
      }
    }
    let axis = 0;
    for (let a = 1; a < 3; a++) if (hi[a] - lo[a] > hi[axis] - lo[axis]) axis = a;
    if (!(hi[axis] - lo[axis] > 0)) {
      runs.push({ start, count });
      return;
    }
    const slice = Array.from(order.subarray(start, start + count));
    slice.sort((a, b) => (ch.positions[a * 3 + axis] - ch.positions[b * 3 + axis]) || (a - b));
    order.set(slice, start);
    const half = Math.floor(count / 2);
    split(start, half, depth + 1);
    split(start + half, count - half, depth + 1);
  };
  split(0, n, 0);

  const chunkCount = runs.length;
  const coarse = {
    positions: new Float32Array(chunkCount * 3),
    scales: new Float32Array(chunkCount * 3),
    rotations: new Float32Array(chunkCount * 4),
    opacities: new Float32Array(chunkCount),
    colors: ch.colors ? new Float32Array(chunkCount * 3) : null,
    shY: ch.shY ? new Float32Array(chunkCount) : null,
    sh1: ch.sh1 ? new Float32Array(chunkCount * 9) : null,
    shRest: ch.shRest ? new Float32Array(chunkCount * (ch.shRest.length / n)) : null,
  };
  const chunks: SplatLodChunk[] = [];
  const cov = new Float64Array(9);
  const acc = new Float64Array(9);

  runs.forEach((run, ci) => {
    // Weighted moments over the members.
    let wSum = 0;
    let mx = 0, my = 0, mz = 0;
    let coverage = 1; // prod(1 - a_i)
    for (let j = 0; j < run.count; j++) {
      const i = order[run.start + j];
      const w = ch.opacities[i];
      wSum += w;
      mx += w * ch.positions[i * 3];
      my += w * ch.positions[i * 3 + 1];
      mz += w * ch.positions[i * 3 + 2];
      coverage *= 1 - ch.opacities[i];
    }
    const uniform = !(wSum > 0);
    const wOf = (i: number) => (uniform ? 1 : ch.opacities[i]);
    const wTotal = uniform ? run.count : wSum;
    if (uniform) {
      mx = 0; my = 0; mz = 0;
      for (let j = 0; j < run.count; j++) {
        const i = order[run.start + j];
        mx += ch.positions[i * 3]; my += ch.positions[i * 3 + 1]; mz += ch.positions[i * 3 + 2];
      }
    }
    mx /= wTotal; my /= wTotal; mz /= wTotal;
    acc.fill(0);
    let cr = 0, cg = 0, cb = 0, shy = 0;
    const sh1Acc = new Float64Array(9);
    const shRestAcc = ch.shRest ? new Float64Array(ch.shRest.length / n) : null;
    for (let j = 0; j < run.count; j++) {
      const i = order[run.start + j];
      const w = wOf(i) / wTotal;
      splatCovariance(
        [ch.scales[i * 3], ch.scales[i * 3 + 1], ch.scales[i * 3 + 2]],
        [ch.rotations![i * 4], ch.rotations![i * 4 + 1], ch.rotations![i * 4 + 2], ch.rotations![i * 4 + 3]],
        cov,
      );
      const dx = ch.positions[i * 3] - mx, dy = ch.positions[i * 3 + 1] - my, dz = ch.positions[i * 3 + 2] - mz;
      acc[0] += w * (cov[0] + dx * dx); acc[1] += w * (cov[1] + dx * dy); acc[2] += w * (cov[2] + dx * dz);
      acc[4] += w * (cov[4] + dy * dy); acc[5] += w * (cov[5] + dy * dz); acc[8] += w * (cov[8] + dz * dz);
      if (ch.colors) { cr += w * ch.colors[i * 3]; cg += w * ch.colors[i * 3 + 1]; cb += w * ch.colors[i * 3 + 2]; }
      if (ch.shY) shy += w * ch.shY[i];
      if (ch.sh1) for (let k = 0; k < 9; k++) sh1Acc[k] += w * ch.sh1[i * 9 + k];
      if (ch.shRest && shRestAcc) {
        for (let k = 0; k < shRestAcc.length; k++) shRestAcc[k] += w * ch.shRest[i * shRestAcc.length + k];
      }
    }
    acc[3] = acc[1]; acc[6] = acc[2]; acc[7] = acc[5];
    const { scale, quat } = covarianceToScaleQuat(acc);
    coarse.positions[ci * 3] = mx; coarse.positions[ci * 3 + 1] = my; coarse.positions[ci * 3 + 2] = mz;
    coarse.scales[ci * 3] = scale[0]; coarse.scales[ci * 3 + 1] = scale[1]; coarse.scales[ci * 3 + 2] = scale[2];
    coarse.rotations[ci * 4] = quat[0]; coarse.rotations[ci * 4 + 1] = quat[1];
    coarse.rotations[ci * 4 + 2] = quat[2]; coarse.rotations[ci * 4 + 3] = quat[3];
    coarse.opacities[ci] = uniform ? 0 : 1 - coverage;
    if (coarse.colors) { coarse.colors[ci * 3] = cr; coarse.colors[ci * 3 + 1] = cg; coarse.colors[ci * 3 + 2] = cb; }
    if (coarse.shY) coarse.shY[ci] = shy;
    if (coarse.sh1) for (let k = 0; k < 9; k++) coarse.sh1[ci * 9 + k] = sh1Acc[k];
    if (coarse.shRest && shRestAcc) {
      for (let k = 0; k < shRestAcc.length; k++) coarse.shRest[ci * shRestAcc.length + k] = shRestAcc[k];
    }

    // Chunk spatial record: bounds centre of the members
    // and the covering radius.
    let cx = 0, cy = 0, cz = 0;
    for (let j = 0; j < run.count; j++) {
      const i = order[run.start + j];
      cx += ch.positions[i * 3]; cy += ch.positions[i * 3 + 1]; cz += ch.positions[i * 3 + 2];
    }
    cx /= run.count; cy /= run.count; cz /= run.count;
    let radius = 0;
    for (let j = 0; j < run.count; j++) {
      const i = order[run.start + j];
      const d = Math.hypot(ch.positions[i * 3] - cx, ch.positions[i * 3 + 1] - cy, ch.positions[i * 3 + 2] - cz)
        + Math.max(ch.scales[i * 3], ch.scales[i * 3 + 1], ch.scales[i * 3 + 2]);
      if (d > radius) radius = d;
    }
    chunks.push({
      center: [cx, cy, cz],
      radius,
      fineStart: run.start,
      fineCount: run.count,
      coarseIndex: ci,
    });
  });

  return { chunks, order, coarse, sourceCount: n };
}

/**
 * Per-chunk level selection: 0 = fine, 1 = coarse. A chunk
 * goes coarse when the camera distance to its centre
 * exceeds radius * SPLAT_LOD_DISTANCE_FACTOR * factor.
 */
export function selectSplatLodLevels(
  lod: SplatLodSet,
  camera: [number, number, number],
  factor: number,
): Uint8Array {
  const levels = new Uint8Array(lod.chunks.length);
  const mul = SPLAT_LOD_DISTANCE_FACTOR * (factor > 0 ? factor : 1);
  for (let i = 0; i < lod.chunks.length; i++) {
    const c = lod.chunks[i];
    const d = Math.hypot(camera[0] - c.center[0], camera[1] - c.center[1], camera[2] - c.center[2]);
    levels[i] = d > c.radius * mul ? 1 : 0;
  }
  return levels;
}

/** Signature of a level assignment (for flip detection). */
export function splatLodLevelsSignature(levels: Uint8Array): string {
  let sig = '';
  for (let i = 0; i < levels.length; i++) sig += levels[i] ? '1' : '0';
  return sig;
}

/**
 * Build the display set for a level assignment: each chunk
 * contributes its members (fine) or its representative
 * (coarse), concatenated in chunk order, as a regular
 * SplatColumns built by the shared channel builder (same
 * payload rules as any other set). The source set is only
 * read, never modified.
 */
export function buildSplatLodDisplay(
  columns: SplatColumns,
  lod: SplatLodSet,
  levels: Uint8Array,
): SplatColumns | null {
  const src = splatChannelsFromColumns(columns);
  let total = 0;
  for (let i = 0; i < lod.chunks.length; i++) {
    total += levels[i] ? 1 : lod.chunks[i].fineCount;
  }
  if (total <= 0) return null;
  const positions = new Float32Array(total * 3);
  const scales = new Float32Array(total * 3);
  const rotations = new Float32Array(total * 4);
  const opacities = new Float32Array(total);
  const colors = src.colors ? new Float32Array(total * 3) : null;
  const shY = src.shY ? new Float32Array(total) : null;
  const sh1 = src.sh1 ? new Float32Array(total * 9) : null;
  const shRestPer = src.shRest ? src.shRest.length / columns.count : 0;
  const shRest = src.shRest ? new Float32Array(total * shRestPer) : null;
  let dst = 0;
  const put = (
    pos: ArrayLike<number>, scl: ArrayLike<number>, rot: ArrayLike<number>, opa: number,
    col: ArrayLike<number> | null, sy: number | null, s1: ArrayLike<number> | null,
    sRest: ArrayLike<number> | null,
  ) => {
    positions[dst * 3] = pos[0]; positions[dst * 3 + 1] = pos[1]; positions[dst * 3 + 2] = pos[2];
    scales[dst * 3] = scl[0]; scales[dst * 3 + 1] = scl[1]; scales[dst * 3 + 2] = scl[2];
    rotations[dst * 4] = rot[0]; rotations[dst * 4 + 1] = rot[1]; rotations[dst * 4 + 2] = rot[2]; rotations[dst * 4 + 3] = rot[3];
    opacities[dst] = opa;
    if (colors && col) { colors[dst * 3] = col[0]; colors[dst * 3 + 1] = col[1]; colors[dst * 3 + 2] = col[2]; }
    if (shY && sy !== null) shY[dst] = sy;
    if (sh1 && s1) for (let k = 0; k < 9; k++) sh1[dst * 9 + k] = s1[k];
    if (shRest && sRest) for (let k = 0; k < shRestPer; k++) shRest[dst * shRestPer + k] = sRest[k];
    dst++;
  };
  for (let i = 0; i < lod.chunks.length; i++) {
    const chunk = lod.chunks[i];
    if (levels[i]) {
      const ci = chunk.coarseIndex;
      put(
        lod.coarse.positions.subarray(ci * 3, ci * 3 + 3),
        lod.coarse.scales.subarray(ci * 3, ci * 3 + 3),
        lod.coarse.rotations.subarray(ci * 4, ci * 4 + 4),
        lod.coarse.opacities[ci],
        lod.coarse.colors ? lod.coarse.colors.subarray(ci * 3, ci * 3 + 3) : null,
        lod.coarse.shY ? lod.coarse.shY[ci] : null,
        lod.coarse.sh1 ? lod.coarse.sh1.subarray(ci * 9, ci * 9 + 9) : null,
        lod.coarse.shRest ? lod.coarse.shRest.subarray(ci * shRestPer, ci * shRestPer + shRestPer) : null,
      );
    } else {
      for (let j = 0; j < chunk.fineCount; j++) {
        const s = lod.order[chunk.fineStart + j];
        put(
          src.positions.subarray(s * 3, s * 3 + 3),
          src.scales.subarray(s * 3, s * 3 + 3),
          src.rotations!.subarray(s * 4, s * 4 + 4),
          src.opacities[s],
          src.colors ? src.colors.subarray(s * 3, s * 3 + 3) : null,
          src.shY ? src.shY[s] : null,
          src.sh1 ? src.sh1.subarray(s * 9, s * 9 + 9) : null,
          src.shRest ? src.shRest.subarray(s * shRestPer, s * shRestPer + shRestPer) : null,
        );
      }
    }
  }
  return buildSplatColumnsFromChannels({
    positions, scales, rotations, opacities, colors, shY, sh1, shRest, table: columns.table,
  }, columns.version);
}

/* ---------------- display store + frame driver ----------------
 * The display set lives in its own slot next to the source
 * store (lib/gpgpuSplatColumns.ts): the source set is the
 * retained full set and is never overwritten by LOD. The
 * draw-assets hook resolves source-vs-display; the frame
 * driver below is the only writer. */

export interface SplatLodDisplayEntry {
  /** The source set the display was built from (identity). */
  source: SplatColumns;
  display: SplatColumns;
}

let currentLodDisplay: SplatLodDisplayEntry | null = null;
const lodDisplayListeners = new Set<() => void>();

export function getSplatLodDisplay(): SplatLodDisplayEntry | null {
  return currentLodDisplay;
}

export function setSplatLodDisplay(entry: SplatLodDisplayEntry | null): void {
  if (currentLodDisplay === entry) return;
  currentLodDisplay = entry;
  lodDisplayListeners.forEach((listener) => listener());
}

export function subscribeSplatLodDisplay(listener: () => void): () => void {
  lodDisplayListeners.add(listener);
  return () => {
    lodDisplayListeners.delete(listener);
  };
}

export function useSplatLodDisplay(): SplatLodDisplayEntry | null {
  return React.useSyncExternalStore(subscribeSplatLodDisplay, getSplatLodDisplay, getSplatLodDisplay);
}

/**
 * The columns the draw should consume: the LOD display set
 * while the LOD key is on and the display was built from
 * exactly this source set; the source set itself otherwise
 * (including every pre-LOD configuration, unchanged).
 */
export function resolveSplatDisplayColumns(
  config: { gpgpuSplatLodEnabled?: boolean },
  source: SplatColumns | null,
  entry: SplatLodDisplayEntry | null,
): SplatColumns | null {
  if (config.gpgpuSplatLodEnabled === true && source && entry && entry.source === source) {
    return entry.display;
  }
  return source;
}

export interface SplatLodDriverState {
  source: SplatColumns | null;
  lod: SplatLodSet | null;
  signature: string;
}

export function createSplatLodDriverState(): SplatLodDriverState {
  return { source: null, lod: null, signature: '' };
}

/**
 * One frame of the LOD driver: while the key is off (or no
 * source set is stored) the display slot is cleared and the
 * state resets. While on, the LOD set is (re)built when the
 * source set changes, levels are selected from the camera
 * position, and the display set is rebuilt only when some
 * chunk's level flips (the signature changes).
 */
export function stepSplatLodDriver(
  state: SplatLodDriverState,
  config: { gpgpuSplatLodEnabled?: boolean; gpgpuSplatLodDistance?: number },
  source: SplatColumns | null,
  camera: [number, number, number],
): void {
  if (config.gpgpuSplatLodEnabled !== true || !source) {
    if (currentLodDisplay) setSplatLodDisplay(null);
    state.source = null;
    state.lod = null;
    state.signature = '';
    return;
  }
  if (state.source !== source) {
    state.lod = buildSplatLod(source);
    state.source = source;
    state.signature = '';
  }
  if (!state.lod) return;
  const levels = selectSplatLodLevels(state.lod, camera, config.gpgpuSplatLodDistance ?? 1);
  const signature = splatLodLevelsSignature(levels);
  if (signature !== state.signature) {
    state.signature = signature;
    const display = buildSplatLodDisplay(source, state.lod, levels);
    setSplatLodDisplay(display ? { source, display } : null);
  }
}
