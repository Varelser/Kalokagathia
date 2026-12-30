/**
 * Painted values on a receiving surface (U7-7 B, common part).
 *
 * A canvas holds three values per atlas texel (lib/
 * surfacePaintMesh.ts): colour (sRGB bytes), coverage (how much
 * paint is there) and wetness. Rows 3 and 4 both write through
 * one entrance, `writeSurfacePaint(surface, position, radius,
 * amount, colour)`; what differs between them is only where the
 * position comes from.
 *
 * A write covers the part of the surface that is within `radius`
 * of the position AND connected to the touched triangle inside
 * that radius, so paint crosses chart borders without a seam and
 * does not appear on the far side of a thin wall. Nothing evolves
 * after a write: no spreading, no drying.
 */

import { inflateSync, deflateSync } from 'three/examples/jsm/libs/fflate.module.js';
import type { ParticleConfig } from '../types';
import { objMeshRepeatTransforms, objMeshWorldScale } from './objMesh';
import { parsePaintHexColor } from './terrainDynamicPaint';
import {
  SURFACE_LAYOUT_VERSION,
  SURFACE_PAINT_RESOLUTIONS,
  createSurfaceHit,
  nearestOnSurface,
  type SurfaceAtlas,
  type SurfaceMesh,
} from './surfacePaintMesh';

/** Side of one save / change-tracking tile, in texels. */
const TILE = 64;
const TILE_BYTES = TILE * TILE * 5;

export interface SurfaceCanvas {
  resolution: number;
  /** R, G, B (sRGB), coverage. */
  color: Uint8Array;
  wetness: Uint8Array;
  /** Encoded tiles; null = changed since the last encode,
   *  undefined = never written. */
  tiles: (Uint8Array | null | undefined)[];
  /** Rows changed since the last texture upload. */
  dirtyMin: number;
  dirtyMax: number;
  /** Writes so far. Saved with the result: it also moves the
   *  rounding threshold (see `threshold`). */
  revision: number;
}

export function createSurfaceCanvas(resolution: number): SurfaceCanvas {
  const side = resolution / TILE;
  return {
    resolution,
    color: new Uint8Array(resolution * resolution * 4),
    wetness: new Uint8Array(resolution * resolution),
    tiles: new Array(side * side).fill(undefined),
    dirtyMin: resolution,
    dirtyMax: -1,
    revision: 0,
  };
}

export function isSurfaceCanvasEmpty(canvas: SurfaceCanvas): boolean {
  return canvas.tiles.every((t) => t === undefined);
}

/** Placement of one display copy: world = R_y(rotation) * local *
 *  scale + offset (every scale in the chain is uniform). */
export interface SurfacePlacement {
  x: number;
  y: number;
  z: number;
  cos: number;
  sin: number;
  scale: number;
}

/** The transform components/ObjMesh.tsx gives copy `index`, or
 *  null when that copy does not exist. */
export function surfacePlacement(config: ParticleConfig, index: number): SurfacePlacement | null {
  const copy = objMeshRepeatTransforms(
    config.gpgpuObjMeshRepeat,
    config.gpgpuObjMeshRepeatMode,
    config.gpgpuObjMeshRepeatRotation,
    config.gpgpuObjMeshRepeatScaleStep,
  )[index];
  if (!copy) return null;
  const world = objMeshWorldScale(config.gpgpuMorphScale, config.gpgpuBounceRadius, config.gpgpuObjMeshScale);
  const scale = world * copy.scale;
  if (!(scale > 0)) return null;
  const group = (config.gpgpuObjMeshRotY * Math.PI) / 180;
  const c = Math.cos(group);
  const s = Math.sin(group);
  const ox = copy.offset[0] * world;
  const oz = copy.offset[2] * world;
  const total = group + (copy.rotYDeg * Math.PI) / 180;
  return {
    x: config.gpgpuObjMeshPosX + c * ox + s * oz,
    y: config.gpgpuObjMeshPosY + copy.offset[1] * world,
    z: config.gpgpuObjMeshPosZ - s * ox + c * oz,
    cos: Math.cos(total),
    sin: Math.sin(total),
    scale,
  };
}

export type Vec3 = [number, number, number];

export function surfaceToLocal(p: SurfacePlacement, x: number, y: number, z: number, out: Vec3): Vec3 {
  const dx = x - p.x;
  const dz = z - p.z;
  out[0] = (p.cos * dx - p.sin * dz) / p.scale;
  out[1] = (y - p.y) / p.scale;
  out[2] = (p.sin * dx + p.cos * dz) / p.scale;
  return out;
}

export function surfaceToWorld(p: SurfacePlacement, x: number, y: number, z: number, out: Vec3): Vec3 {
  out[0] = (p.cos * x + p.sin * z) * p.scale + p.x;
  out[1] = y * p.scale + p.y;
  out[2] = (-p.sin * x + p.cos * z) * p.scale + p.z;
  return out;
}

/** One selected receiving surface: a mesh, its charts, where the
 *  copy stands and the values written so far. */
export interface PaintSurface {
  mesh: SurfaceMesh;
  atlas: SurfaceAtlas;
  placement: SurfacePlacement;
  canvas: SurfaceCanvas;
  /** Wetness deposited per unit of paint, 0..1. */
  wetness: number;
}

export type PaintColor = readonly [number, number, number];

export function surfacePaintColor(hex: string): PaintColor {
  const [r, g, b] = parsePaintHexColor(hex);
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

/** Rounding threshold in [0, 1), different for every texel and
 *  stepped by the golden ratio with every write: small amounts add
 *  up at the right rate instead of stalling below one 8-bit step,
 *  and the same writes give the same bytes. */
function threshold(index: number, revision: number): number {
  let h = Math.imul(index + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (((h ^ (h >>> 16)) + Math.imul(revision, 0x9e3779b9)) >>> 0) / 4294967296;
}

const hit = createSurfaceHit();
const local: Vec3 = [0, 0, 0];
let visited = new Uint32Array(0);
let visitStamp = 0;

/**
 * The one entrance both brushes write through. `position` and
 * `radius` are in world units, as displayed; `amount` is 0..1.
 * Returns the number of texels written (0 = out of reach).
 */
export function writeSurfacePaint(
  surface: PaintSurface,
  position: Readonly<Vec3>,
  radius: number,
  amount: number,
  color: PaintColor,
): number {
  const { mesh, placement } = surface;
  if (!(radius > 0) || !(amount > 0)) return 0;
  if (!Number.isFinite(position[0] + position[1] + position[2] + radius)) return 0;
  surfaceToLocal(placement, position[0], position[1], position[2], local);
  const r = radius / placement.scale;
  if (!nearestOnSurface(mesh, local[0], local[1], local[2], r, hit)) return 0;

  if (visited.length < mesh.triangleCount) {
    visited = new Uint32Array(mesh.triangleCount);
    visitStamp = 0;
  }
  visitStamp = (visitStamp + 1) >>> 0;
  if (visitStamp === 0) {
    visited.fill(0);
    visitStamp = 1;
  }
  let written = 0;
  const queue = [hit.triangle];
  visited[hit.triangle] = visitStamp;
  while (queue.length > 0) {
    const t = queue.pop() as number;
    const texels = writeChart(surface, t, local, r, Math.min(1, amount), color);
    if (texels < 0) continue;
    written += texels;
    for (let c = 0; c < 3; c += 1) {
      const v = mesh.corner[t * 3 + c];
      for (let i = mesh.vertexStart[v]; i < mesh.vertexStart[v + 1]; i += 1) {
        const next = mesh.vertexTriangles[i];
        if (visited[next] !== visitStamp) {
          visited[next] = visitStamp;
          queue.push(next);
        }
      }
    }
  }
  surface.canvas.revision += 1;
  return written;
}

/** Writes one triangle's chart. -1 = the triangle is out of reach. */
function writeChart(
  surface: PaintSurface,
  t: number,
  p: Readonly<Vec3>,
  r: number,
  amount: number,
  color: PaintColor,
): number {
  const { mesh, atlas, canvas } = surface;
  const { positions: P, indices: I } = mesh;
  const a = I[t * 3] * 3;
  const b = I[t * 3 + 1] * 3;
  const c = I[t * 3 + 2] * 3;
  const ux = P[b] - P[a]; const uy = P[b + 1] - P[a + 1]; const uz = P[b + 2] - P[a + 2];
  const vx = P[c] - P[a]; const vy = P[c + 1] - P[a + 1]; const vz = P[c + 2] - P[a + 2];
  const wx = p[0] - P[a]; const wy = p[1] - P[a + 1]; const wz = p[2] - P[a + 2];
  const uu = ux * ux + uy * uy + uz * uz;
  const uv = ux * vx + uy * vy + uz * vz;
  const vv = vx * vx + vy * vy + vz * vz;
  const wu = wx * ux + wy * uy + wz * uz;
  const wv = wx * vx + wy * vy + wz * vz;
  const det = uu * vv - uv * uv;
  if (!(det > 1e-20)) return zeroAreaReach(P, a, b, c, p, r) ? 0 : -1;
  // Foot of the position on the triangle's plane, in barycentrics.
  const beta = (vv * wu - uv * wv) / det;
  const gamma = (uu * wv - uv * wu) / det;
  const fx = ux * beta + vx * gamma;
  const fy = uy * beta + vy * gamma;
  const fz = uz * beta + vz * gamma;
  const h2 = (wx - fx) * (wx - fx) + (wy - fy) * (wy - fy) + (wz - fz) * (wz - fz);
  const r2 = r * r;
  if (h2 >= r2) return -1;

  // The chart is the triangle at one common scale, so distances in
  // the plane are chart distances divided by that scale.
  const A = atlas.coords;
  const o = t * 6;
  const ax = A[o]; const ay = A[o + 1];
  const bx = A[o + 2]; const by = A[o + 3];
  const cx = A[o + 4]; const cy = A[o + 5];
  const footX = ax + (bx - ax) * beta + (cx - ax) * gamma;
  const footY = ay + (by - ay) * beta + (cy - ay) * gamma;
  const s = atlas.scale;
  const near = nearestInChart(ax, ay, bx, by, cx, cy, footX, footY);
  if (h2 + near / (s * s) >= r2) return -1;

  const reach = Math.sqrt(r2 - h2) * s + 2;
  const x0 = Math.max(atlas.rects[t * 4], Math.floor(footX - reach));
  const y0 = Math.max(atlas.rects[t * 4 + 1], Math.floor(footY - reach));
  const x1 = Math.min(atlas.rects[t * 4] + atlas.rects[t * 4 + 2] - 1, Math.ceil(footX + reach));
  const y1 = Math.min(atlas.rects[t * 4 + 1] + atlas.rects[t * 4 + 3] - 1, Math.ceil(footY + reach));
  const size = canvas.resolution;
  const side = size / TILE;
  let written = 0;
  for (let y = y0; y <= y1; y += 1) {
    let rowWritten = false;
    for (let x = x0; x <= x1; x += 1) {
      // Texels outside the triangle stand for its nearest point.
      nearestInChart(ax, ay, bx, by, cx, cy, x + 0.5, y + 0.5);
      const ddx = (chartX - footX) / s;
      const ddy = (chartY - footY) / s;
      const d2 = h2 + ddx * ddx + ddy * ddy;
      if (d2 >= r2) continue;
      const fall = 1 - d2 / r2;
      const k = amount * fall * fall;
      const i = y * size + x;
      if (!deposit(canvas, i, k, k * surface.wetness, color)) continue;
      written += 1;
      rowWritten = true;
      canvas.tiles[Math.floor(y / TILE) * side + Math.floor(x / TILE)] = null;
    }
    if (rowWritten) {
      if (y < canvas.dirtyMin) canvas.dirtyMin = y;
      if (y > canvas.dirtyMax) canvas.dirtyMax = y;
    }
  }
  return written;
}

function deposit(canvas: SurfaceCanvas, i: number, k: number, wet: number, color: PaintColor): boolean {
  const C = canvas.color;
  const before = C[i * 4 + 3];
  const step = canvas.revision;
  const grow = Math.floor((255 - before) * k + threshold(i * 5, step));
  const after = Math.min(255, before + grow);
  let changed = after !== before;
  if (after > 0) {
    // Share of the new paint in what is there now.
    const share = before === 0 ? 1 : Math.min(1, (255 * k) / after);
    for (let c = 0; c < 3; c += 1) {
      const from = C[i * 4 + c];
      const to = before === 0 ? color[c] : from + Math.floor((color[c] - from) * share + threshold(i * 5 + c + 1, step));
      if (to !== from) {
        C[i * 4 + c] = to;
        changed = true;
      }
    }
    C[i * 4 + 3] = after;
  }
  if (wet > 0 && after > 0) {
    const w = canvas.wetness[i];
    const next = Math.min(255, w + Math.floor((255 - w) * wet + threshold(i * 5 + 4, step)));
    if (next !== w) {
      canvas.wetness[i] = next;
      changed = true;
    }
  }
  return changed;
}

let chartX = 0;
let chartY = 0;

/** Nearest point of a chart triangle to (x, y), into chartX/Y.
 *  Returns the squared distance. */
function nearestInChart(
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
  x: number, y: number,
): number {
  const e0 = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  const e1 = (cx - bx) * (y - by) - (cy - by) * (x - bx);
  const e2 = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
  if ((e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0)) {
    chartX = x;
    chartY = y;
    return 0;
  }
  let best = Infinity;
  const edge = (px: number, py: number, qx: number, qy: number) => {
    const dx = qx - px;
    const dy = qy - py;
    const l = dx * dx + dy * dy;
    const f = l > 0 ? Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / l)) : 0;
    const nx = px + dx * f;
    const ny = py + dy * f;
    const d = (x - nx) * (x - nx) + (y - ny) * (y - ny);
    if (d < best) {
      best = d;
      chartX = nx;
      chartY = ny;
    }
  };
  edge(ax, ay, bx, by);
  edge(bx, by, cx, cy);
  edge(cx, cy, ax, ay);
  return best;
}

/** A zero-area triangle has no paintable texels but still links
 *  its neighbours, so the walk may pass through it. */
function zeroAreaReach(
  P: Float32Array, a: number, b: number, c: number, p: Readonly<Vec3>, r: number,
): boolean {
  for (const v of [a, b, c]) {
    const dx = P[v] - p[0];
    const dy = P[v + 1] - p[1];
    const dz = P[v + 2] - p[2];
    if (dx * dx + dy * dy + dz * dz < r * r) return true;
  }
  return false;
}

/** Values at a surface point (nearest texel of the chart). */
export function readSurfacePaint(
  canvas: SurfaceCanvas,
  atlas: SurfaceAtlas,
  triangle: number,
  u: number,
  v: number,
): { r: number; g: number; b: number; coverage: number; wetness: number } {
  const o = triangle * 6;
  const A = atlas.coords;
  const x = Math.floor(A[o] * (1 - u - v) + A[o + 2] * u + A[o + 4] * v);
  const y = Math.floor(A[o + 1] * (1 - u - v) + A[o + 3] * u + A[o + 5] * v);
  const i = y * canvas.resolution + x;
  return {
    r: canvas.color[i * 4],
    g: canvas.color[i * 4 + 1],
    b: canvas.color[i * 4 + 2],
    coverage: canvas.color[i * 4 + 3],
    wetness: canvas.wetness[i],
  };
}

// ---------------------------------------------------------------------------
// Saving: the result itself, tile by tile

export interface SurfacePaintRecord {
  meshHash: string;
  layoutVersion: number;
  /** Display copy the paint belongs to. */
  copy: number;
  resolution: number;
  /** Writes so far (`SurfaceCanvas.revision`). */
  writes: number;
  /** Hash of the unpacked values. */
  checksum: string;
  /** Deflated tiles, base64. */
  data: string;
}

function packTile(canvas: SurfaceCanvas, tile: number, raw: Uint8Array): boolean {
  const size = canvas.resolution;
  const side = size / TILE;
  const x0 = (tile % side) * TILE;
  const y0 = Math.floor(tile / side) * TILE;
  const n = TILE * TILE;
  let any = 0;
  for (let y = 0; y < TILE; y += 1) {
    for (let x = 0; x < TILE; x += 1) {
      const i = (y0 + y) * size + x0 + x;
      const j = y * TILE + x;
      raw[j] = canvas.color[i * 4];
      raw[n + j] = canvas.color[i * 4 + 1];
      raw[n * 2 + j] = canvas.color[i * 4 + 2];
      raw[n * 3 + j] = canvas.color[i * 4 + 3];
      raw[n * 4 + j] = canvas.wetness[i];
      any |= raw[n * 3 + j];
    }
  }
  return any !== 0;
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

function checksumOf(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) h = Math.imul(h ^ bytes[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Encodes a canvas; null when nothing is painted. Only tiles
 *  written since the previous call are compressed again. */
export function encodeSurfaceCanvas(canvas: SurfaceCanvas, meshHash: string, copy: number): SurfacePaintRecord | null {
  const parts: { tile: number; bytes: Uint8Array }[] = [];
  let total = 0;
  const raw = new Uint8Array(TILE_BYTES);
  for (let tile = 0; tile < canvas.tiles.length; tile += 1) {
    if (canvas.tiles[tile] === undefined) continue;
    if (canvas.tiles[tile] === null) {
      canvas.tiles[tile] = packTile(canvas, tile, raw) ? deflateSync(raw, { level: 6 }) : undefined;
    }
    const bytes = canvas.tiles[tile];
    if (!bytes) continue;
    parts.push({ tile, bytes });
    total += bytes.length + 8;
  }
  if (parts.length === 0) return null;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let o = 0;
  for (const { tile, bytes } of parts) {
    view.setUint32(o, tile, true);
    view.setUint32(o + 4, bytes.length, true);
    out.set(bytes, o + 8);
    o += bytes.length + 8;
  }
  return {
    meshHash,
    layoutVersion: SURFACE_LAYOUT_VERSION,
    copy,
    resolution: canvas.resolution,
    writes: canvas.revision,
    checksum: checksumOf(out),
    data: toBase64(out),
  };
}

/** Why a saved result is not on the surface. */
export type SurfacePaintRefusal = 'mesh-changed' | 'layout-changed' | 'broken-data';

export function surfaceRecordRefusal(record: SurfacePaintRecord, meshHash: string): SurfacePaintRefusal | null {
  if (record.layoutVersion !== SURFACE_LAYOUT_VERSION) return 'layout-changed';
  if (record.meshHash !== meshHash) return 'mesh-changed';
  return null;
}

/** Decodes a record. Null when the data is damaged. */
export function decodeSurfaceCanvas(record: SurfacePaintRecord): SurfaceCanvas | null {
  if (!SURFACE_PAINT_RESOLUTIONS.includes(record.resolution)) return null;
  try {
    const text = atob(record.data);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
    if (checksumOf(bytes) !== record.checksum) return null;
    const canvas = createSurfaceCanvas(record.resolution);
    const size = canvas.resolution;
    const side = size / TILE;
    const view = new DataView(bytes.buffer);
    const n = TILE * TILE;
    let o = 0;
    while (o < bytes.length) {
      const tile = view.getUint32(o, true);
      const length = view.getUint32(o + 4, true);
      if (tile >= canvas.tiles.length || o + 8 + length > bytes.length) return null;
      const packed = bytes.slice(o + 8, o + 8 + length);
      const raw = inflateSync(packed, { out: new Uint8Array(TILE_BYTES) });
      if (raw.length !== TILE_BYTES) return null;
      const x0 = (tile % side) * TILE;
      const y0 = Math.floor(tile / side) * TILE;
      for (let j = 0; j < n; j += 1) {
        const i = (y0 + Math.floor(j / TILE)) * size + x0 + (j % TILE);
        canvas.color[i * 4] = raw[j];
        canvas.color[i * 4 + 1] = raw[n + j];
        canvas.color[i * 4 + 2] = raw[n * 2 + j];
        canvas.color[i * 4 + 3] = raw[n * 3 + j];
        canvas.wetness[i] = raw[n * 4 + j];
      }
      canvas.tiles[tile] = packed;
      o += 8 + length;
    }
    canvas.dirtyMin = 0;
    canvas.dirtyMax = size - 1;
    canvas.revision = record.writes;
    return canvas;
  } catch {
    return null;
  }
}
