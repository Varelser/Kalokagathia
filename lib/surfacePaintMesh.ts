/**
 * Receiving surface for the particle brushes (U7-7 B, common
 * part): the display mesh of the OBJ import turned into a
 * paintable surface.
 *
 * Three things live here, all pure functions of the mesh:
 *
 * 1. The triangle atlas. The import keeps no UVs, and authored
 *    UVs may overlap (one write would then show in two places),
 *    so every triangle gets a chart of its own. A chart is the
 *    triangle laid flat at one common scale (texels per unit
 *    length), so the texel area a triangle receives is
 *    proportional to its surface area. Each chart is surrounded
 *    by a one-texel margin; margin texels carry the value of the
 *    nearest point of their own triangle, so a bilinear lookup
 *    never reads a neighbouring chart.
 * 2. Proximity: the nearest point on the TRIANGLES (not a signed
 *    distance field), so open meshes are receiving surfaces too.
 *    This is separate from the closed-mesh collider of
 *    lib/meshSdfCollider.ts, which it neither reads nor changes.
 * 3. The first contact of a moving particle with the surface and
 *    the ray hit used to place strokes.
 *
 * Coordinates are the display mesh's normalised local space
 * (lib/objMesh.ts); lib/surfacePaint.ts owns the copy placement.
 */

import { buildObjMeshGeometryData } from './objMesh';

/** Version of the chart assignment rule. Bump it whenever the
 *  same mesh and resolution would map a texel to another place:
 *  saved results carry it and are refused on a mismatch. */
export const SURFACE_LAYOUT_VERSION = 1;

/** Margin around every chart, in texels. */
export const SURFACE_CHART_MARGIN = 1;

export const SURFACE_PAINT_RESOLUTIONS: readonly number[] = [1024, 2048, 4096];
export const SURFACE_PAINT_DEFAULT_RESOLUTION = 2048;

export function surfacePaintResolution(value: unknown): number {
  const n = Math.round(Number(value));
  return SURFACE_PAINT_RESOLUTIONS.includes(n) ? n : SURFACE_PAINT_DEFAULT_RESOLUTION;
}

const BVH_LEAF = 4;

export interface SurfaceMesh {
  /** Hash of the normalised positions and the triangle list. */
  hash: string;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  triangleCount: number;
  bvh: SurfaceBvh;
  /** Welded vertex id per index entry (exact coordinates). */
  corner: Uint32Array;
  /** Triangles around each welded vertex, CSR. */
  vertexStart: Uint32Array;
  vertexTriangles: Uint32Array;
}

export interface SurfaceBvh {
  /** min xyz, max xyz per node. */
  bounds: Float64Array;
  /** Left child, or -1 for a leaf (right child = left's sibling). */
  left: Int32Array;
  right: Int32Array;
  start: Uint32Array;
  count: Uint32Array;
  order: Uint32Array;
}

export interface SurfaceAtlas {
  version: number;
  resolution: number;
  /** Texels per unit length, common to all charts. */
  scale: number;
  /** x, y, w, h per triangle (margin included). */
  rects: Uint16Array;
  /** Chart coordinates of the three corners, in texels. */
  coords: Float32Array;
  /** Texels inside the triangles / all texels. */
  fill: number;
}

/** 64-bit content hash (two 32-bit lanes) over little words. */
function hashWords(parts: readonly Uint32Array[]): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const words of parts) {
    for (let i = 0; i < words.length; i += 1) {
      h1 = Math.imul(h1 ^ words[i], 2654435761);
      h1 = (h1 << 13) | (h1 >>> 19);
      h2 = Math.imul(h2 ^ words[i], 1597334677);
      h2 = (h2 << 15) | (h2 >>> 17);
    }
    h1 ^= words.length;
    h2 ^= words.length;
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

export function buildSurfaceMesh(objText: string): SurfaceMesh | null {
  if (!objText || !objText.trim()) return null;
  const data = buildObjMeshGeometryData(objText);
  if (!data || data.triangleCount === 0) return null;
  return buildSurfaceMeshFromArrays(data.positions, data.normals, data.indices);
}

export function buildSurfaceMeshFromArrays(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
): SurfaceMesh {
  const triangleCount = indices.length / 3;
  const hash = `${triangleCount}:${hashWords([
    new Uint32Array(positions.buffer, positions.byteOffset, positions.length),
    indices,
  ])}`;

  // Weld by exact coordinates: OBJ exports often repeat a vertex
  // per face, and paint has to cross those edges.
  const ids = new Map<string, number>();
  const weld = new Uint32Array(positions.length / 3);
  for (let v = 0; v < weld.length; v += 1) {
    const key = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size;
      ids.set(key, id);
    }
    weld[v] = id;
  }
  const corner = new Uint32Array(indices.length);
  const vertexStart = new Uint32Array(ids.size + 1);
  for (let i = 0; i < indices.length; i += 1) {
    corner[i] = weld[indices[i]];
    vertexStart[corner[i] + 1] += 1;
  }
  for (let v = 0; v < ids.size; v += 1) vertexStart[v + 1] += vertexStart[v];
  const cursor = vertexStart.slice();
  const vertexTriangles = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i += 1) {
    vertexTriangles[cursor[corner[i]]] = Math.floor(i / 3);
    cursor[corner[i]] += 1;
  }

  return {
    hash,
    positions,
    normals,
    indices,
    triangleCount,
    bvh: buildBvh(positions, indices),
    corner,
    vertexStart,
    vertexTriangles,
  };
}

function buildBvh(positions: Float32Array, indices: Uint32Array): SurfaceBvh {
  const count = indices.length / 3;
  const order = new Uint32Array(count);
  const centroid = new Float64Array(count * 3);
  for (let t = 0; t < count; t += 1) {
    order[t] = t;
    for (let k = 0; k < 3; k += 1) {
      centroid[t * 3 + k] = positions[indices[t * 3] * 3 + k]
        + positions[indices[t * 3 + 1] * 3 + k] + positions[indices[t * 3 + 2] * 3 + k];
    }
  }
  const bounds: number[] = [];
  const left: number[] = [];
  const right: number[] = [];
  const start: number[] = [];
  const counts: number[] = [];
  const build = (from: number, n: number): number => {
    const node = left.length;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = from; i < from + n; i += 1) {
      for (let c = 0; c < 3; c += 1) {
        const v = indices[order[i] * 3 + c] * 3;
        for (let k = 0; k < 3; k += 1) {
          const p = positions[v + k];
          if (p < lo[k]) lo[k] = p;
          if (p > hi[k]) hi[k] = p;
        }
      }
    }
    bounds.push(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]);
    left.push(-1);
    right.push(-1);
    start.push(from);
    counts.push(n);
    if (n <= BVH_LEAF) return node;
    const ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
    const part = order.slice(from, from + n)
      .sort((a, b) => (centroid[a * 3 + axis] - centroid[b * 3 + axis]) || (a - b));
    order.set(part, from);
    const half = n >> 1;
    left[node] = build(from, half);
    right[node] = build(from + half, n - half);
    return node;
  };
  if (count > 0) build(0, count);
  return {
    bounds: Float64Array.from(bounds),
    left: Int32Array.from(left),
    right: Int32Array.from(right),
    start: Uint32Array.from(start),
    count: Uint32Array.from(counts),
    order,
  };
}

// ---------------------------------------------------------------------------
// Proximity

export interface SurfaceHit {
  triangle: number;
  /** Distance (nearest) or ray parameter (raycast). */
  distance: number;
  x: number;
  y: number;
  z: number;
  /** firstSurfaceContact: length walked before the contact. */
  along: number;
}

export function createSurfaceHit(): SurfaceHit {
  return { triangle: -1, distance: Infinity, x: 0, y: 0, z: 0, along: 0 };
}

const closest = new Float64Array(3);

/** Closest point of one triangle to p, into `closest`. Returns the
 *  squared distance (Ericson, Real-Time Collision Detection 5.1.5). */
function closestOnTriangle(mesh: SurfaceMesh, t: number, px: number, py: number, pz: number): number {
  const { positions: P, indices: I } = mesh;
  const a = I[t * 3] * 3;
  const b = I[t * 3 + 1] * 3;
  const c = I[t * 3 + 2] * 3;
  const ax = P[a]; const ay = P[a + 1]; const az = P[a + 2];
  const abx = P[b] - ax; const aby = P[b + 1] - ay; const abz = P[b + 2] - az;
  const acx = P[c] - ax; const acy = P[c + 1] - ay; const acz = P[c + 2] - az;
  const apx = px - ax; const apy = py - ay; const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let v = 0;
  let w = 0;
  if (d1 > 0 || d2 > 0) {
    const bpx = px - P[b]; const bpy = py - P[b + 1]; const bpz = pz - P[b + 2];
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = px - P[c]; const cpy = py - P[c + 1]; const cpz = pz - P[c + 2];
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2;
    const vb = d5 * d2 - d1 * d6;
    const va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) {
      v = 1;
    } else if (d6 >= 0 && d5 <= d6) {
      w = 1;
    } else if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      v = d1 - d3 > 0 ? d1 / (d1 - d3) : 0;
    } else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      w = d2 - d6 > 0 ? d2 / (d2 - d6) : 0;
    } else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const sum = (d4 - d3) + (d5 - d6);
      w = sum > 0 ? (d4 - d3) / sum : 0;
      v = 1 - w;
    } else {
      const sum = va + vb + vc;
      if (sum !== 0) {
        v = vb / sum;
        w = vc / sum;
      }
    }
  }
  const qx = ax + abx * v + acx * w;
  const qy = ay + aby * v + acy * w;
  const qz = az + abz * v + acz * w;
  closest[0] = qx;
  closest[1] = qy;
  closest[2] = qz;
  return (px - qx) * (px - qx) + (py - qy) * (py - qy) + (pz - qz) * (pz - qz);
}

const stack = new Int32Array(128);

function boxDistanceSq(B: Float64Array, n: number, x: number, y: number, z: number): number {
  const o = n * 6;
  const dx = x < B[o] ? B[o] - x : x > B[o + 3] ? x - B[o + 3] : 0;
  const dy = y < B[o + 1] ? B[o + 1] - y : y > B[o + 4] ? y - B[o + 4] : 0;
  const dz = z < B[o + 2] ? B[o + 2] - z : z > B[o + 5] ? z - B[o + 5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

/** Nearest surface point within `maxDistance`. False = none. */
export function nearestOnSurface(
  mesh: SurfaceMesh,
  x: number,
  y: number,
  z: number,
  maxDistance: number,
  out: SurfaceHit,
): boolean {
  const { bounds, left, right, start, count, order } = mesh.bvh;
  out.triangle = -1;
  if (left.length === 0 || !(maxDistance >= 0)) return false;
  let best = maxDistance * maxDistance;
  let depth = 0;
  if (boxDistanceSq(bounds, 0, x, y, z) > best) return false;
  stack[depth++] = 0;
  while (depth > 0) {
    const node = stack[--depth];
    if (boxDistanceSq(bounds, node, x, y, z) > best) continue;
    if (left[node] < 0) {
      for (let i = start[node]; i < start[node] + count[node]; i += 1) {
        const d = closestOnTriangle(mesh, order[i], x, y, z);
        if (d < best || (d === best && (out.triangle < 0 || order[i] < out.triangle))) {
          best = d;
          out.triangle = order[i];
          out.x = closest[0];
          out.y = closest[1];
          out.z = closest[2];
        }
      }
      continue;
    }
    const dl = boxDistanceSq(bounds, left[node], x, y, z);
    const dr = boxDistanceSq(bounds, right[node], x, y, z);
    // Nearer child last, so it is visited first.
    if (dl <= dr) {
      if (dr <= best) stack[depth++] = right[node];
      if (dl <= best) stack[depth++] = left[node];
    } else {
      if (dl <= best) stack[depth++] = left[node];
      if (dr <= best) stack[depth++] = right[node];
    }
  }
  if (out.triangle < 0) return false;
  out.distance = Math.sqrt(best);
  return true;
}

/**
 * First point along the segment a -> b whose distance to the
 * surface is at most `contact`. The walk advances by the free
 * distance measured at each point, so a fast particle cannot
 * tunnel through a thin or open mesh between two frames. Only a
 * graze shallower than about 1% of `contact` can be stepped over
 * (the walk's minimum step is a quarter of `contact`).
 */
export function firstSurfaceContact(
  mesh: SurfaceMesh,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  contact: number,
  out: SurfaceHit,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (!Number.isFinite(length) || !(contact > 0)) return false;
  let s = 0;
  for (;;) {
    const f = length > 0 ? s / length : 0;
    const x = ax + dx * f;
    const y = ay + dy * f;
    const z = az + dz * f;
    if (!nearestOnSurface(mesh, x, y, z, length - s + contact, out)) return false;
    if (out.distance <= contact) {
      out.along = s;
      return true;
    }
    if (s >= length) return false;
    s = Math.min(length, s + Math.max(out.distance - contact, contact * 0.25));
  }
}

/** Nearest two-sided ray hit; `distance` is in units of |d|. */
export function raycastSurface(
  mesh: SurfaceMesh,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  out: SurfaceHit,
): boolean {
  const { bounds: B, left, right, start, count, order } = mesh.bvh;
  const { positions: P, indices: I } = mesh;
  out.triangle = -1;
  if (left.length === 0) return false;
  const o = [ox, oy, oz];
  const inv = [1 / dx, 1 / dy, 1 / dz];
  let best = Infinity;
  let depth = 0;
  stack[depth++] = 0;
  while (depth > 0) {
    const node = stack[--depth];
    let near = 0;
    let far = best;
    for (let k = 0; k < 3; k += 1) {
      const t1 = (B[node * 6 + k] - o[k]) * inv[k];
      const t2 = (B[node * 6 + 3 + k] - o[k]) * inv[k];
      // NaN (origin on a slab of a parallel ray) leaves the range.
      if (Math.min(t1, t2) > near) near = Math.min(t1, t2);
      if (Math.max(t1, t2) < far) far = Math.max(t1, t2);
    }
    if (near > far * (1 + 1e-12) + 1e-12) continue;
    if (left[node] >= 0) {
      stack[depth++] = right[node];
      stack[depth++] = left[node];
      continue;
    }
    for (let i = start[node]; i < start[node] + count[node]; i += 1) {
      const tri = order[i];
      const a = I[tri * 3] * 3;
      const b = I[tri * 3 + 1] * 3;
      const c = I[tri * 3 + 2] * 3;
      const e1x = P[b] - P[a]; const e1y = P[b + 1] - P[a + 1]; const e1z = P[b + 2] - P[a + 2];
      const e2x = P[c] - P[a]; const e2y = P[c + 1] - P[a + 1]; const e2z = P[c + 2] - P[a + 2];
      const hx = dy * e2z - dz * e2y;
      const hy = dz * e2x - dx * e2z;
      const hz = dx * e2y - dy * e2x;
      const det = e1x * hx + e1y * hy + e1z * hz;
      if (det === 0) continue;
      const sx = ox - P[a]; const sy = oy - P[a + 1]; const sz = oz - P[a + 2];
      const u = (sx * hx + sy * hy + sz * hz) / det;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      const qx = sy * e1z - sz * e1y;
      const qy = sz * e1x - sx * e1z;
      const qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) / det;
      if (v < -1e-9 || u + v > 1 + 1e-9) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) / det;
      if (t < 0 || t > best || (t === best && tri > out.triangle)) continue;
      best = t;
      out.triangle = tri;
      out.distance = t;
      out.x = ox + dx * t;
      out.y = oy + dy * t;
      out.z = oz + dz * t;
    }
  }
  return out.triangle >= 0;
}

/** Unit face normal of a triangle (0,0,0 when degenerate). */
export function surfaceFaceNormal(mesh: SurfaceMesh, t: number): [number, number, number] {
  const { positions: P, indices: I } = mesh;
  const a = I[t * 3] * 3;
  const b = I[t * 3 + 1] * 3;
  const c = I[t * 3 + 2] * 3;
  const ux = P[b] - P[a]; const uy = P[b + 1] - P[a + 1]; const uz = P[b + 2] - P[a + 2];
  const vx = P[c] - P[a]; const vy = P[c + 1] - P[a + 1]; const vz = P[c + 2] - P[a + 2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz);
  return l > 0 ? [nx / l, ny / l, nz / l] : [0, 0, 0];
}

// ---------------------------------------------------------------------------
// Atlas

/**
 * Charts for every triangle at the largest common scale that
 * fits. Returns null when the triangles cannot all receive a
 * chart at this resolution (the caller reports it; charts are
 * never dropped or shared).
 */
export function buildSurfaceAtlas(mesh: SurfaceMesh, resolution: number): SurfaceAtlas | null {
  const n = mesh.triangleCount;
  const { positions: P, indices: I } = mesh;
  // Flat shape per triangle: the longest edge along x, the third
  // corner at (px, height). `first` is the corner that starts it.
  const base = new Float64Array(n);
  const height = new Float64Array(n);
  const px = new Float64Array(n);
  const first = new Uint8Array(n);
  let area = 0;
  for (let t = 0; t < n; t += 1) {
    const len = [0, 0, 0];
    for (let k = 0; k < 3; k += 1) {
      const a = I[t * 3 + k] * 3;
      const b = I[t * 3 + ((k + 1) % 3)] * 3;
      // sqrt, not hypot: sqrt is exactly rounded in every
      // engine, so the same mesh packs to the same charts.
      const ex = P[b] - P[a];
      const ey = P[b + 1] - P[a + 1];
      const ez = P[b + 2] - P[a + 2];
      len[k] = Math.sqrt(ex * ex + ey * ey + ez * ez);
    }
    const k = len[0] >= len[1] && len[0] >= len[2] ? 0 : len[1] >= len[2] ? 1 : 2;
    first[t] = k;
    base[t] = len[k];
    if (len[k] > 0) {
      const side = len[(k + 2) % 3];
      const next = len[(k + 1) % 3];
      px[t] = Math.min(len[k], Math.max(0, (len[k] * len[k] + side * side - next * next) / (2 * len[k])));
      height[t] = Math.sqrt(Math.max(0, side * side - px[t] * px[t]));
    }
    area += base[t] * height[t] / 2;
  }
  const order = Array.from({ length: n }, (_, t) => t)
    .sort((a, b) => (height[b] - height[a]) || (base[b] - base[a]) || (a - b));
  const rects = new Uint16Array(n * 4);
  const pad = SURFACE_CHART_MARGIN * 2;
  const pack = (scale: number): boolean => {
    let x = 0;
    let y = 0;
    let shelf = 0;
    for (const t of order) {
      const w = Math.max(1, Math.ceil(base[t] * scale)) + pad;
      const h = Math.max(1, Math.ceil(height[t] * scale)) + pad;
      if (w > resolution) return false;
      if (x + w > resolution) {
        x = 0;
        y += shelf;
        shelf = 0;
      }
      if (h > shelf) shelf = h;
      if (y + shelf > resolution) return false;
      rects[t * 4] = x;
      rects[t * 4 + 1] = y;
      rects[t * 4 + 2] = w;
      rects[t * 4 + 3] = h;
      x += w;
    }
    return true;
  };
  let lo = 0;
  let hi = area > 0 ? resolution / Math.sqrt(area) : 1;
  if (!pack(lo)) return null;
  for (let i = 0; i < 32; i += 1) {
    const mid = (lo + hi) / 2;
    if (pack(mid)) lo = mid;
    else hi = mid;
  }
  pack(lo);

  const coords = new Float32Array(n * 6);
  for (let t = 0; t < n; t += 1) {
    const ox = rects[t * 4] + SURFACE_CHART_MARGIN;
    const oy = rects[t * 4 + 1] + SURFACE_CHART_MARGIN;
    const k = first[t];
    const put = (c: number, x: number, y: number) => {
      coords[t * 6 + c * 2] = ox + x * lo;
      coords[t * 6 + c * 2 + 1] = oy + y * lo;
    };
    put(k, 0, 0);
    put((k + 1) % 3, base[t], 0);
    put((k + 2) % 3, px[t], height[t]);
  }
  return {
    version: SURFACE_LAYOUT_VERSION,
    resolution,
    scale: lo,
    rects,
    coords,
    fill: (area * lo * lo) / (resolution * resolution),
  };
}

/** Non-indexed render geometry: the display mesh with one atlas
 *  coordinate (0..1) per corner. */
export function buildSurfaceRenderArrays(mesh: SurfaceMesh, atlas: SurfaceAtlas): {
  positions: Float32Array;
  normals: Float32Array;
  atlasUv: Float32Array;
} {
  const n = mesh.indices.length;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const atlasUv = new Float32Array(n * 2);
  for (let i = 0; i < n; i += 1) {
    const v = mesh.indices[i] * 3;
    for (let k = 0; k < 3; k += 1) {
      positions[i * 3 + k] = mesh.positions[v + k];
      normals[i * 3 + k] = mesh.normals[v + k];
    }
    atlasUv[i * 2] = atlas.coords[i * 2] / atlas.resolution;
    atlasUv[i * 2 + 1] = atlas.coords[i * 2 + 1] / atlas.resolution;
  }
  return { positions, normals, atlasUv };
}
