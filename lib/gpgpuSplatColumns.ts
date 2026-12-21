import React from 'react';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { parseDataTable, type DataTable } from './dataTable';
import { ATTR_COLOR_COLUMN_NAMES } from './attrPointCloud';
import { colorMasterEnabled } from './appStateConfigNormalization';
import { shRestBlockRows } from './gpgpuSplatSh';

// ── Splat column data (Layer 1 WP7 Phase C3) ───────────────
// The second input form of the Gaussian splat draw: an
// independent column set (one row = one splat) converted into
// the primitive's texture payloads, next to the pool form
// (Phase C1/C2: centre = the pool position texture, parameter
// bake from lib/gpgpuSplatSupply.ts). This module is the
// render-side conversion only — "the columns have arrived at
// lib" is where it starts; file formats (PLY etc.) are the
// Layer 3 input side and are NOT read here.
//
// Column conventions (names matched case-insensitively, the
// attrPointCloud rule; a missing / non-numeric cell holds the
// previous valid value in the column, or the channel's
// initial value when nothing valid precedes it):
//   x / y / z            centre (z optional, 0 when absent;
//                        unnamed tables fall back to the
//                        first columns in order, the
//                        attrPointCloud convention)
//   scaleX/Y/Z           per-axis scale (else the uniform
//                        `scale` column, else 1)
//   quatX/Y/Z/W          rotation quaternion (normalised at
//                        build; absent = identity)
//   opacity              alpha in [0, 1] (absent = 1)
//   colorR / colorG / colorB
//                        the DC colour, RAW values — colour
//                        columns are exempt from range
//                        normalisation (the Phase CL rule:
//                        the values ARE the colour). Absent
//                        channel = 1, so an unauthored colour
//                        leaves the tint unchanged.
//
// Payload layout: the splat count N is independent of the
// pool's texSize; the four payloads are square textures of
// side ceil(√N), row-major, texel i = splat i, texels past N
// zero-filled (param opacity 0 / identity rotation, so a pad
// texel can never paint). The payloads reuse the pool form's
// layouts exactly (lib/gpgpuSplat.ts): centre (xyz, 1),
// param (scale xyz, opacity), rotation (quat xyzw), plus the
// DC colour payload (rgb, 1) read by uSplatColorTex.
//
// Sorting: the depth sort (runDepthSortPass) is reused by
// swapping the centre texture, but its bitonic network only
// totally orders a power-of-two grid (measured: non-pow2
// sides mis-order almost surely), while the payload side
// ceil(√N) is pow2 only by luck. The columns sort therefore
// runs on its own grid of side P = the smallest power of two
// ≥ the payload side, through a dedicated depth material
// (SPLAT_COLUMNS_SORT_DEPTH_FRAG in
// components/gpgpuShaderSimulationSort.ts): slot k of the
// sort grid maps to payload texel k, the depth entry writes
// the PAYLOAD uv (so the splat vertex consumes the sort
// texture in exactly the pool form), and every slot at or
// past the splat count writes SPLAT_COLUMNS_PAD_VIEW_Z so
// padding sorts to the tail and the first `count` slots are
// precisely the real splats, far to near.
//
// The store mirrors lib/attrPointCloud.ts (module-level,
// versioned, subscribed) except persistence: the payloads are
// derived render data (up to 8,192 × 14 floats), and the
// source text's persistence belongs to the Layer 3 import
// side that will own it. The store is in-memory only, like
// the transient attr-cloud swap.

/** Row cap, aligned with ATTR_CLOUD_MAX_ROWS. */
export const SPLAT_COLUMNS_MAX_ROWS = 8192;

/** viewZ written for every sort slot at or past the splat
 *  count: below any real depth, so padding sorts to the tail
 *  of the far-to-near order and is never consumed (instances
 *  read only the first `count` slots). The GLSL twin is the
 *  literal in SPLAT_COLUMNS_SORT_DEPTH_FRAG. */
export const SPLAT_COLUMNS_PAD_VIEW_Z = -1e18;

export interface SplatColumns {
  /** The source table, retained in full (every column). */
  table: DataTable;
  /** Number of splats (rows kept, ≤ SPLAT_COLUMNS_MAX_ROWS). */
  count: number;
  /** Side of the square payload textures: ceil(√count). */
  texSize: number;
  /** Centre payload, RGBA per texel: (x, y, z, 1) — the
   *  uCenterTex layout. */
  centerData: Float32Array;
  /** Parameter payload: (scale.x, scale.y, scale.z, opacity)
   *  — the uSplatParamTex layout. */
  paramData: Float32Array;
  /** Rotation payload: quaternion (x, y, z, w) — the
   *  uSplatRotTex layout. */
  rotData: Float32Array;
  /** DC colour payload: (r, g, b, a), RAW authored values —
   *  the uSplatColorTex layout. The fourth component is the
   *  constant 1 for table-built sets; for file-ingested sets
   *  (lib/gaussianSplatIngest.ts) it carries the per-splat
   *  single-coefficient SH (shY, see hasShY) — the colour
   *  shader reads .rgb only, so the carrier costs no extra
   *  texture. */
  colorData: Float32Array;
  /** True when at least one colour column was present. */
  hasColor: boolean;
  /** True when colorData's fourth component carries a real
   *  per-splat shY (file ingest only; table-built sets never
   *  carry one). Gates the SH monochrome draw variant
   *  (splatColumnsShYActive). */
  hasShY: boolean;
  /** Degree-1 SH payload (colour bundle S5, stage 1):
   *  three RGBA texels per splat in a (texSize * 3) ×
   *  texSize grid — texel k holds coefficient k for
   *  (R, G, B, 0), the transpose of the PLY f_rest order.
   *  Null for sets without degree-1 coefficients
   *  (table-built sets, DC-only files, GLB). */
  sh1Data: Float32Array | null;
  /** True when sh1Data carries real coefficients (file
   *  ingest only). Gates the SH colour draw variant
   *  (splatSh1Active). */
  hasSh1: boolean;
  /** Bands 2/3 SH payload (stage 2, U2-7): a
   *  (texSize * 3) x (texSize * rows) grid with
   *  rows = ceil(restPerChannel / 3) — texel t of a
   *  splat's block (three texels per block row, the block
   *  stacked `rows` high at the splat's grid cell) holds
   *  coefficient j = t + 3 for (R, G, B, 0): the sh1Data
   *  transpose over the shRest channel. Null when the
   *  set carries no bands 2/3. */
  shRestData: Float32Array | null;
  /** The highest SH degree the set carries (0-3): 0 =
   *  DC only, 1 = degree-1 coefficients, 2/3 = bands
   *  2/3 in shRestData. */
  shDegree: number;
  /** Bumped on every store write; texture / geometry
   *  signatures key off the object identity + this version. */
  version: number;
}

/** Side of the square payload grid for `count` splats. */
export function splatColumnsTexSize(count: number): number {
  return count > 0 ? Math.ceil(Math.sqrt(count)) : 0;
}

/** Side of the columns sort grid: the smallest power of two
 *  ≥ the payload side, so the shared bitonic network totally
 *  orders the grid (see the header note). */
export function splatColumnsSortTexSize(columns: SplatColumns): number {
  let p = 1;
  while (p < columns.texSize) p *= 2;
  return p;
}

function fillColumn(table: DataTable, col: number, rows: number, initial: number): Float32Array {
  const out = new Float32Array(rows);
  let last = initial;
  for (let i = 0; i < rows; i++) {
    const value = col >= 0 ? table.rows[i]?.[col] : undefined;
    if (typeof value === 'number' && Number.isFinite(value)) last = value;
    out[i] = last;
  }
  return out;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/**
 * Build the splat column set from a parsed table. Returns
 * null when the table carries no usable position columns or
 * no real (x, y) point (the attrPointCloud validity rule).
 */
export function buildSplatColumns(table: DataTable, version = 0, rowCap = SPLAT_COLUMNS_MAX_ROWS): SplatColumns | null {
  const rows = Math.min(table.rows.length, rowCap);
  const cols = table.columns.length;
  if (rows === 0 || cols < 2) return null;
  const find = (name: string) => table.columns.findIndex((c) => c.trim().toLowerCase() === name);
  let xCol = find('x');
  let yCol = find('y');
  let zCol = find('z');
  if (xCol < 0 || yCol < 0 || xCol === yCol) {
    xCol = 0;
    yCol = 1;
    zCol = cols > 2 ? 2 : -1;
  }
  let hasPoint = false;
  for (let i = 0; i < rows; i++) {
    const x = table.rows[i][xCol];
    const y = table.rows[i][yCol];
    if (typeof x === 'number' && typeof y === 'number') {
      hasPoint = true;
      break;
    }
  }
  if (!hasPoint) return null;

  const xs = fillColumn(table, xCol, rows, 0);
  const ys = fillColumn(table, yCol, rows, 0);
  const zs = fillColumn(table, zCol, rows, 0);

  const scaleXCol = find('scalex');
  const scaleYCol = find('scaley');
  const scaleZCol = find('scalez');
  const scaleUniCol = find('scale');
  const scaleUni = fillColumn(table, scaleUniCol, rows, 1);
  const scaleXs = scaleXCol >= 0 ? fillColumn(table, scaleXCol, rows, 1) : scaleUni;
  const scaleYs = scaleYCol >= 0 ? fillColumn(table, scaleYCol, rows, 1) : scaleUni;
  const scaleZs = scaleZCol >= 0 ? fillColumn(table, scaleZCol, rows, 1) : scaleUni;

  const quatXs = fillColumn(table, find('quatx'), rows, 0);
  const quatYs = fillColumn(table, find('quaty'), rows, 0);
  const quatZs = fillColumn(table, find('quatz'), rows, 0);
  const quatWs = fillColumn(table, find('quatw'), rows, 1);

  const opacities = fillColumn(table, find('opacity'), rows, 1);

  const colorCols = ATTR_COLOR_COLUMN_NAMES.map((name) => find(name));
  const hasColor = colorCols.some((c) => c >= 0);
  const colorRs = fillColumn(table, colorCols[0], rows, 1);
  const colorGs = fillColumn(table, colorCols[1], rows, 1);
  const colorBs = fillColumn(table, colorCols[2], rows, 1);

  // FIX-S3-SHEDIT: the SH channels ride the table when it
  // carries them — an ingested set's retained table has an
  // shY column (and sh1_0..8 columns when the file carried
  // degree-1 coefficients), so an edit rebuild through
  // this builder used to drop both silently (shY: null,
  // hasShY / hasSh1 hard-coded false). Read them when the
  // full column set is present; absent columns keep the
  // previous behaviour exactly.
  const shYCol = find('shy');
  const shYValues = shYCol >= 0 ? fillColumn(table, shYCol, rows, 1) : null;
  const sh1Cols = Array.from({ length: 9 }, (_, k) => find(`sh1_${k}`));
  let sh1Values: Float32Array | null = null;
  if (sh1Cols.every((c) => c >= 0)) {
    sh1Values = new Float32Array(rows * 9);
    for (let k = 0; k < 9; k++) {
      const colValues = fillColumn(table, sh1Cols[k], rows, 0);
      for (let i = 0; i < rows; i++) sh1Values[i * 9 + k] = colValues[i];
    }
  }
  // Bands 2/3 ride the table the same way (stage 2,
  // U2-7): the full shrest column set for one degree —
  // all 36 (degree 3) or the first 15 (degree 2); a
  // partial set is ignored, mirroring the sh1 rule.
  let shRestValues: Float32Array | null = null;
  for (const total of [36, 15] as const) {
    const restCols = Array.from({ length: total }, (_, m) => find(`shrest_${m}`));
    if (restCols.every((c) => c >= 0)) {
      shRestValues = new Float32Array(rows * total);
      for (let m = 0; m < total; m++) {
        const colValues = fillColumn(table, restCols[m], rows, 0);
        for (let i = 0; i < rows; i++) shRestValues[i * total + m] = colValues[i];
      }
      break;
    }
  }

  const payloads = fillSplatPayloads(rows, {
    xs: channelOf(xs), ys: channelOf(ys), zs: channelOf(zs),
    scaleXs: channelOf(scaleXs), scaleYs: channelOf(scaleYs), scaleZs: channelOf(scaleZs),
    quatXs: channelOf(quatXs), quatYs: channelOf(quatYs), quatZs: channelOf(quatZs), quatWs: channelOf(quatWs),
    opacities: channelOf(opacities),
    colorRs: channelOf(colorRs), colorGs: channelOf(colorGs), colorBs: channelOf(colorBs),
    shY: shYValues ? channelOf(shYValues) : null,
  }, sh1Values, shRestValues);

  return {
    table,
    count: rows,
    ...payloads,
    hasColor,
    hasShY: shYValues !== null,
    hasSh1: sh1Values !== null,
    shDegree: shRestValues ? (shRestValues.length / rows === 36 ? 3 : 2) : sh1Values ? 1 : 0,
    version,
  };
}

/** One channel of the payload fill, read as
 *  data[i * stride + offset] for splat i — a per-channel
 *  array is (stride 1, offset 0), one component of an
 *  interleaved array is (stride = components, offset =
 *  component), and a constant is a length-1 array at
 *  stride 0. `shY` is null for table-built sets — the colour
 *  payload's fourth component then holds the constant 1; a
 *  real shY channel is carried verbatim. */
interface SplatPayloadChannel {
  data: ArrayLike<number>;
  stride: number;
  offset: number;
}

interface SplatPayloadChannels {
  xs: SplatPayloadChannel;
  ys: SplatPayloadChannel;
  zs: SplatPayloadChannel;
  scaleXs: SplatPayloadChannel;
  scaleYs: SplatPayloadChannel;
  scaleZs: SplatPayloadChannel;
  quatXs: SplatPayloadChannel;
  quatYs: SplatPayloadChannel;
  quatZs: SplatPayloadChannel;
  quatWs: SplatPayloadChannel;
  opacities: SplatPayloadChannel;
  colorRs: SplatPayloadChannel;
  colorGs: SplatPayloadChannel;
  colorBs: SplatPayloadChannel;
  shY: SplatPayloadChannel | null;
}

const channelOf = (data: ArrayLike<number>): SplatPayloadChannel => ({ data, stride: 1, offset: 0 });
const channelAt = (data: ArrayLike<number>, stride: number, offset: number): SplatPayloadChannel => ({ data, stride, offset });
const CONSTANT_ZERO: SplatPayloadChannel = { data: [0], stride: 0, offset: 0 };
const CONSTANT_ONE: SplatPayloadChannel = { data: [1], stride: 0, offset: 0 };
const readChannel = (ch: SplatPayloadChannel, i: number): number => ch.data[i * ch.stride + ch.offset];

/**
 * The shared payload fill: square textures of side
 * ceil(√rows), texel i = splat i, texels past `rows`
 * zero-filled (param opacity 0 / identity rotation, so a pad
 * texel can never paint). Scales are floored at 0, opacity
 * clamped to [0, 1], quaternions normalised (identity when
 * degenerate) — the table builder's rules, applied identically
 * to every input form.
 */
function fillSplatPayloads(rows: number, ch: SplatPayloadChannels, sh1?: Float32Array | null, shRest?: Float32Array | null) {
  const texSize = splatColumnsTexSize(rows);
  const texels = texSize * texSize;
  const centerData = new Float32Array(texels * 4);
  const paramData = new Float32Array(texels * 4);
  const rotData = new Float32Array(texels * 4);
  const colorData = new Float32Array(texels * 4);
  // Degree-1 SH payload: 3 texels per splat (see the
  // SplatColumns.sh1Data layout). Pad texels stay zero,
  // which evaluates to the DC colour — harmless even if
  // a pad texel were ever sampled.
  const sh1Data = sh1 ? new Float32Array(texels * 12) : null;
  // Bands 2/3 payload (stage 2, U2-7): the shRest channel
  // transposed into blocks of three texels per row at the
  // splat's grid cell (see the SplatColumns.shRestData
  // layout). Pad texels and unused block texels stay zero.
  const restPerChannel = shRest ? shRest.length / rows / 3 : 0;
  const restRows = restPerChannel > 0 ? Math.ceil(restPerChannel / 3) : 0;
  const shRestData = shRest ? new Float32Array(texSize * 3 * texSize * restRows * 4) : null;
  for (let i = 0; i < texels; i++) {
    if (i >= rows) {
      // Padding texel: invisible (opacity 0), identity
      // rotation, centre at the origin.
      centerData[i * 4 + 3] = 1;
      rotData[i * 4 + 3] = 1;
      continue;
    }
    centerData[i * 4] = readChannel(ch.xs, i);
    centerData[i * 4 + 1] = readChannel(ch.ys, i);
    centerData[i * 4 + 2] = readChannel(ch.zs, i);
    centerData[i * 4 + 3] = 1;
    paramData[i * 4] = Math.max(readChannel(ch.scaleXs, i), 0);
    paramData[i * 4 + 1] = Math.max(readChannel(ch.scaleYs, i), 0);
    paramData[i * 4 + 2] = Math.max(readChannel(ch.scaleZs, i), 0);
    paramData[i * 4 + 3] = clamp(readChannel(ch.opacities, i), 0, 1);
    let qx = readChannel(ch.quatXs, i);
    let qy = readChannel(ch.quatYs, i);
    let qz = readChannel(ch.quatZs, i);
    let qw = readChannel(ch.quatWs, i);
    const qLen = Math.hypot(qx, qy, qz, qw);
    // FIX-S3-INGEST: a non-finite component makes qLen
    // infinite, and Inf/Inf would write NaN into rotData;
    // fall through to the identity branch instead (the
    // NaN case already landed there via the comparison).
    if (Number.isFinite(qLen) && qLen > 1e-12) {
      qx /= qLen;
      qy /= qLen;
      qz /= qLen;
      qw /= qLen;
    } else {
      qx = 0;
      qy = 0;
      qz = 0;
      qw = 1;
    }
    rotData[i * 4] = qx;
    rotData[i * 4 + 1] = qy;
    rotData[i * 4 + 2] = qz;
    rotData[i * 4 + 3] = qw;
    // RAW colour values, never normalised (Phase CL rule).
    colorData[i * 4] = readChannel(ch.colorRs, i);
    colorData[i * 4 + 1] = readChannel(ch.colorGs, i);
    colorData[i * 4 + 2] = readChannel(ch.colorBs, i);
    colorData[i * 4 + 3] = ch.shY ? readChannel(ch.shY, i) : 1;
    if (sh1Data) {
      for (let k = 0; k < 3; k++) {
        const texel = (i * 3 + k) * 4;
        sh1Data[texel] = sh1![i * 9 + k];
        sh1Data[texel + 1] = sh1![i * 9 + 3 + k];
        sh1Data[texel + 2] = sh1![i * 9 + 6 + k];
        sh1Data[texel + 3] = 0;
      }
    }
    if (shRestData && shRest) {
      const blockX = (i % texSize) * 3;
      const blockY = Math.floor(i / texSize) * restRows;
      for (let t = 0; t < restPerChannel; t++) {
        const texel = ((blockY + Math.floor(t / 3)) * texSize * 3 + blockX + (t % 3)) * 4;
        shRestData[texel] = shRest[i * restPerChannel * 3 + t];
        shRestData[texel + 1] = shRest[i * restPerChannel * 3 + restPerChannel + t];
        shRestData[texel + 2] = shRest[i * restPerChannel * 3 + restPerChannel * 2 + t];
        shRestData[texel + 3] = 0;
      }
    }
  }
  return { texSize, centerData, paramData, rotData, colorData, sh1Data, shRestData };
}

/** Typed-array channels for the sibling builder below. */
export interface SplatColumnsChannels {
  /** 3 per splat. */
  positions: Float32Array;
  /** 3 per splat, linear scale. */
  scales: Float32Array;
  /** 4 per splat, quaternion (x, y, z, w); absent = identity. */
  rotations?: Float32Array | null;
  /** 1 per splat, opacity in [0, 1] (clamped at build). */
  opacities: Float32Array;
  /** 3 per splat, RAW DC colour; absent = 1 per channel. */
  colors?: Float32Array | null;
  /** 1 per splat: the single-coefficient SH (shY), carried
   *  in the colour payload's fourth component. */
  shY?: Float32Array | null;
  /** 9 per splat: the degree-1 SH coefficients in PLY
   *  f_rest order (colour bundle S5, stage 1). */
  sh1?: Float32Array | null;
  /** Bands 2/3 coefficients in PLY f_rest order past the
   *  degree-1 band: 15 per splat at degree 2, 36 at
   *  degree 3 (stage 2, U2-7). */
  shRest?: Float32Array | null;
  /** The retained source table (may be a lazy row view —
   *  the splat edit path consumes it row by row). */
  table: DataTable;
}

/**
 * Sibling builder for typed-array input forms (the file
 * ingest path, lib/gaussianSplatIngest.ts): the same payload
 * fill as the table builder, without the DataTable row-array
 * retention or the SPLAT_COLUMNS_MAX_ROWS cap — the caller
 * enforces its own path's cap and rejects over-cap input
 * whole; this builder never truncates. Returns null on a
 * channel length mismatch or an empty set.
 */
export function buildSplatColumnsFromChannels(
  input: SplatColumnsChannels,
  version = 0,
): SplatColumns | null {
  const count = input.opacities.length;
  if (count <= 0) return null;
  if (input.positions.length !== count * 3 || input.scales.length !== count * 3) return null;
  if (input.rotations != null && input.rotations.length !== count * 4) return null;
  if (input.colors != null && input.colors.length !== count * 3) return null;
  if (input.shY != null && input.shY.length !== count) return null;
  if (input.sh1 != null && input.sh1.length !== count * 9) return null;
  if (input.shRest != null && input.shRest.length !== count * 15 && input.shRest.length !== count * 36) return null;

  const rotations = input.rotations ?? null;
  const colors = input.colors ?? null;

  const payloads = fillSplatPayloads(count, {
    xs: channelAt(input.positions, 3, 0),
    ys: channelAt(input.positions, 3, 1),
    zs: channelAt(input.positions, 3, 2),
    scaleXs: channelAt(input.scales, 3, 0),
    scaleYs: channelAt(input.scales, 3, 1),
    scaleZs: channelAt(input.scales, 3, 2),
    quatXs: rotations ? channelAt(rotations, 4, 0) : CONSTANT_ZERO,
    quatYs: rotations ? channelAt(rotations, 4, 1) : CONSTANT_ZERO,
    quatZs: rotations ? channelAt(rotations, 4, 2) : CONSTANT_ZERO,
    quatWs: rotations ? channelAt(rotations, 4, 3) : CONSTANT_ONE,
    opacities: channelOf(input.opacities),
    colorRs: colors ? channelAt(colors, 3, 0) : CONSTANT_ONE,
    colorGs: colors ? channelAt(colors, 3, 1) : CONSTANT_ONE,
    colorBs: colors ? channelAt(colors, 3, 2) : CONSTANT_ONE,
    shY: input.shY ? channelOf(input.shY) : null,
  }, input.sh1 ?? null, input.shRest ?? null);

  return {
    table: input.table,
    count,
    ...payloads,
    hasColor: colors != null,
    hasShY: input.shY != null,
    hasSh1: input.sh1 != null,
    shDegree: input.shRest ? (input.shRest.length === count * 36 ? 3 : 2) : input.sh1 ? 1 : 0,
    version,
  };
}

/** Parse CSV / TSV / JSON text into a splat column set. */
export function parseSplatColumns(text: string, version = 0): SplatColumns | null {
  const table = parseDataTable(text);
  if (!table) return null;
  return buildSplatColumns(table, version);
}

export interface SplatColumnsTextures {
  centerTex: THREE.DataTexture;
  paramTex: THREE.DataTexture;
  rotTex: THREE.DataTexture;
  colorTex: THREE.DataTexture;
  /** Degree-1 SH payload texture, (texSize * 3) × texSize;
   *  null when the set carries no degree-1 coefficients. */
  sh1Tex: THREE.DataTexture | null;
  /** Bands 2/3 SH payload texture, (texSize * 3) ×
   *  (texSize * block rows); null when the set carries
   *  no bands 2/3. */
  shRestTex: THREE.DataTexture | null;
}

function makePayloadTexture(data: Float32Array, texSize: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

function makeWidePayloadTexture(data: Float32Array, texSize: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, texSize * 3, texSize, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

function makeShRestTexture(data: Float32Array, texSize: number, blockRows: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, texSize * 3, texSize * blockRows, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

/** The payload DataTextures for a column set. */
export function createSplatColumnsTextures(columns: SplatColumns): SplatColumnsTextures {
  return {
    centerTex: makePayloadTexture(columns.centerData, columns.texSize),
    paramTex: makePayloadTexture(columns.paramData, columns.texSize),
    rotTex: makePayloadTexture(columns.rotData, columns.texSize),
    colorTex: makePayloadTexture(columns.colorData, columns.texSize),
    sh1Tex: columns.sh1Data ? makeWidePayloadTexture(columns.sh1Data, columns.texSize) : null,
    shRestTex: columns.shRestData
      ? makeShRestTexture(columns.shRestData, columns.texSize, shRestBlockRows(columns.shDegree))
      : null,
  };
}

/**
 * The instance aTexCoord array for the columns form: slot
 * i's uv over the SORT grid (side P — the vertex reads the
 * sort texture at the slot, exactly the pool form's
 * consumption, with the sort entry carrying the payload uv).
 */
export function buildSplatInstanceTexCoords(columns: SplatColumns): Float32Array {
  const sortSize = splatColumnsSortTexSize(columns);
  const coords = new Float32Array(columns.count * 2);
  for (let i = 0; i < columns.count; i++) {
    coords[i * 2] = ((i % sortSize) + 0.5) / sortSize;
    coords[i * 2 + 1] = (Math.floor(i / sortSize) + 0.5) / sortSize;
  }
  return coords;
}

export interface SplatColumnsSortEntry {
  /** Payload uv the entry carries (what the splat vertex
   *  reads as particleUv). */
  uv: [number, number];
  viewZ: number;
}

/**
 * CPU twin of SPLAT_COLUMNS_SORT_DEPTH_FRAG: the depth entry
 * for sort slot `slotIndex` (row-major over the sort grid).
 * `viewElements` is the view matrix in THREE column-major
 * element order. Slots at or past the splat count return the
 * pad depth (the fragment writes it without sampling).
 */
export function splatColumnsSortEntry(
  columns: SplatColumns,
  slotIndex: number,
  viewElements: readonly number[],
): SplatColumnsSortEntry {
  if (slotIndex >= columns.count) {
    return { uv: [0, 0], viewZ: SPLAT_COLUMNS_PAD_VIEW_Z };
  }
  const t = columns.texSize;
  const uv: [number, number] = [
    ((slotIndex % t) + 0.5) / t,
    (Math.floor(slotIndex / t) + 0.5) / t,
  ];
  const cx = columns.centerData[slotIndex * 4];
  const cy = columns.centerData[slotIndex * 4 + 1];
  const cz = columns.centerData[slotIndex * 4 + 2];
  const viewZ = viewElements[2] * cx + viewElements[6] * cy + viewElements[10] * cz + viewElements[14];
  return { uv, viewZ: -viewZ };
}

/** Which input form the splat draw consumes. */
export type SplatInputForm = 'pool' | 'columns';

/**
 * The input selection: the columns form holds while the
 * splat draw is enabled and a non-empty column set is in the
 * store; every other configuration is the pool form (the
 * C1/C2 behaviour, byte-identical).
 */
export function resolveSplatInputForm(
  config: Pick<ParticleConfig, 'gpgpuSplatEnabled'>,
  columns: SplatColumns | null,
): SplatInputForm {
  return config.gpgpuSplatEnabled && columns && columns.count > 0 ? 'columns' : 'pool';
}

/**
 * Whether the columns DC colour drives the splat colour.
 * The DC colour is a colour FEATURE (WP7 Phase A's rule):
 * it applies only while the colour master is on; with the
 * master off the splat keeps its single tint. The config may
 * be raw or colour-master-resolved — the resolution never
 * rewrites the master key itself, so the predicate reads the
 * same either way (the C2 supply's convention).
 */
export function splatColumnsColorActive(
  config: ParticleConfig,
  columns: SplatColumns | null,
): boolean {
  return resolveSplatInputForm(config, columns) === 'columns'
    && !!columns?.hasColor
    && colorMasterEnabled(config);
}

/**
 * Whether the SH monochrome variant of the Fast Path
 * applies (GS-15 premise work): the columns form holds, the
 * payload carries a per-splat shY (file ingest only), and
 * the colour master is OFF — the exact complement of
 * splatColumnsColorActive over the master axis. This is the
 * payload half of the eligibility branch whose config half
 * is splatFastPathEligible (lib/appStateConfigNormalization
 * .ts); the predicate lives here, next to its colour
 * sibling, because the payload is this module's object (the
 * normalisation layer cannot import the store without a
 * cycle). The draw assets compose the two halves when
 * selecting the splat vertex variant.
 */
export function splatColumnsShYActive(
  config: ParticleConfig,
  columns: SplatColumns | null,
): boolean {
  return resolveSplatInputForm(config, columns) === 'columns'
    && !!columns?.hasShY
    && !colorMasterEnabled(config);
}

/**
 * Whether the degree-1 SH colour variant applies (colour
 * bundle S5, stage 1): the columns form holds, the payload
 * carries degree-1 coefficients (file ingest only), the
 * enable key is on, and the colour master is on — the SH
 * colour is a colour feature, so master-off resolution
 * has already forced the key off; the explicit master
 * check mirrors the colour sibling above. Stage 2 (U2-7)
 * rides this same predicate: when the set also carries
 * bands 2/3 (columns.shDegree >= 2) the variant evaluates
 * them too; the key and the gating are stage 1's,
 * unchanged.
 */
export function splatSh1Active(
  config: ParticleConfig,
  columns: SplatColumns | null,
): boolean {
  return resolveSplatInputForm(config, columns) === 'columns'
    && !!columns?.hasSh1
    && config.gpgpuSplatSh1Enabled === true
    && colorMasterEnabled(config);
}

/* ---------------- shared store (editor <-> engine) ---------------- */

let currentColumns: SplatColumns | null = null;
let columnsVersion = 0;
const listeners = new Set<() => void>();

export function getSplatColumns(): SplatColumns | null {
  return currentColumns;
}

export function setSplatColumns(columns: SplatColumns | null): void {
  columnsVersion += 1;
  currentColumns = columns ? { ...columns, version: columnsVersion } : null;
  listeners.forEach((listener) => listener());
}

export function subscribeSplatColumns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSplatColumns(): SplatColumns | null {
  return React.useSyncExternalStore(subscribeSplatColumns, getSplatColumns, getSplatColumns);
}
