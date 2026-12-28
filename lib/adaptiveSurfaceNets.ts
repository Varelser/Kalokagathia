/**
 * Adaptive naive surface nets (U4-7a / FLIP F8).
 *
 * Extends the uniform extractor (extractIsosurface in
 * lib/stateCacheSkinning.ts) with surface cells of varying
 * size. The cell sizes are decided FROM THE FIELD, before any
 * vertex or face exists; no uniform mesh is built and then
 * decimated.
 *
 *  1. Cells are grouped bottom-up into aligned 2^k blocks. A
 *     block becomes one cell only when all eight children are
 *     whole cells and the field passes the tests below.
 *  2. Each cell the surface passes through gets one vertex,
 *     the mean of the lattice-edge crossings inside it. For a
 *     size-1 cell this is the uniform vertex, bit for bit.
 *  3. Faces come from the MINIMAL sign-changing cell edges: an
 *     edge no smaller neighbour subdivides joins the vertices
 *     of the cells around it (four, or three where one larger
 *     cell covers two quadrants). Both sides of a size change
 *     use the same edges, so no crack can open there and no
 *     stitching pass is needed.
 *
 * MERGE TESTS, on the crossings inside the block:
 *  - shape: distance of every crossing from the mean plane,
 *    and angle of every field normal from the mean normal;
 *  - density: relative spread of the gradient magnitude;
 *  - topology: the coarse corner signs must describe the same
 *    single sheet as the fine signs (the sign test of Ju et
 *    al. 2002, "Dual Contouring of Hermite Data").
 *
 * Winding follows the sign of the crossed edge (outward =
 * decreasing field), so adjacent faces always agree. Output is
 * positions and faces; normals are attached on the mesh side
 * by computeMeshNormals. Like the uniform extractor, a surface
 * that reaches the lattice boundary is clipped there; the FLIP
 * conversion adds a ghost layer so that it never does.
 */
import type { DensityField, SkinningMesh } from './stateCacheSkinning';

export interface AdaptiveSurfaceOptions {
  /** Largest cell size, in lattice cells: 1, 2, 4, 8 or 16.
   *  1 reproduces the uniform mesh. */
  maxCellSize: number;
  /** Largest crossing-to-mean-plane distance, lattice cells. */
  maxPlaneDeviation: number;
  /** Largest angle between a crossing's normal and the mean. */
  maxNormalAngleDeg: number;
  /** Largest (max - min) / mean of the gradient magnitude. */
  maxGradientVariation: number;
}

export interface AdaptiveSurfaceResult {
  mesh: SkinningMesh;
  /** Lattice cells spanned by the cell behind each vertex. */
  vertexCellSize: Uint8Array;
}

/** The one setting the U4-7a test judges on every reference
 *  scene (scripts/u47a-flip-f8-adaptive.test.mjs). */
export const ADAPTIVE_SURFACE_DEFAULTS: Readonly<AdaptiveSurfaceOptions> = {
  maxCellSize: 8,
  maxPlaneDeviation: 0.02,
  maxNormalAngleDeg: 5,
  maxGradientVariation: 0.1,
};

export const ADAPTIVE_SURFACE_CELL_SIZES: readonly number[] = [1, 2, 4, 8, 16];

const CORNERS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
  [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
];
/** Same order as the uniform extractor: the size-1 vertex sum
 *  must accumulate identically. */
const EDGES: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

/** For each corner-sign mask: do the inside corners and the
 *  outside corners each form one edge-connected group? */
const SINGLE_SHEET: readonly boolean[] = Array.from({ length: 256 }, (_, mask) => {
  const connected = (members: number): boolean => {
    if (members === 0) return false;
    let reached = members & -members;
    for (let step = 0; step < 8; step++) {
      for (const [a, b] of EDGES) {
        const pair = (1 << a) | (1 << b);
        if ((members & pair) === pair && (reached & pair) !== 0) reached |= pair;
      }
    }
    return reached === members;
  };
  return connected(mask) && connected(~mask & 0xff);
});

/** Block states while grouping. */
const EMPTY = 0;
const SURFACE = 1;
/** Subdivided, or a size-1 cell that must not be merged. */
const FIXED = 2;

export function validateAdaptiveSurfaceOptions(
  options: AdaptiveSurfaceOptions,
): { ok: true } | { ok: false; error: string } {
  if (!ADAPTIVE_SURFACE_CELL_SIZES.includes(options.maxCellSize)) {
    return { ok: false, error: `最大セル寸法（${String(options.maxCellSize)}）が ${ADAPTIVE_SURFACE_CELL_SIZES.join('／')} のいずれでもありません。` };
  }
  for (const [label, value] of [
    ['平面からのずれの上限', options.maxPlaneDeviation],
    ['法線の角度の上限', options.maxNormalAngleDeg],
    ['勾配の変化の上限', options.maxGradientVariation],
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      return { ok: false, error: `${label}（${String(value)}）が 0 以上の有限値ではありません。` };
    }
  }
  return { ok: true };
}

/**
 * Extract the isosurface with field-adaptive cell sizes. Pure:
 * the same input always gives the same mesh. Throws RangeError
 * on options that validateAdaptiveSurfaceOptions refuses.
 */
export function extractAdaptiveIsosurface(
  field: DensityField,
  isoLevel: number,
  options: AdaptiveSurfaceOptions = ADAPTIVE_SURFACE_DEFAULTS,
): AdaptiveSurfaceResult {
  const valid = validateAdaptiveSurfaceOptions(options);
  if (!valid.ok) throw new RangeError(valid.error);

  const { resolution: res, values, spacing, extent } = field;
  const cells = res - 1;
  const node = (x: number, y: number, z: number) => x + res * (y + res * z);
  const cell = (x: number, y: number, z: number) => x + cells * (y + cells * z);
  const insideAt = (i: number) => values[i] >= isoLevel;
  const NODE_STEP = [1, res, res * res] as const;

  const cornerMask = (x: number, y: number, z: number, size: number): number => {
    let mask = 0;
    for (let c = 0; c < 8; c++) {
      if (insideAt(node(x + CORNERS[c][0] * size, y + CORNERS[c][1] * size, z + CORNERS[c][2] * size))) mask |= 1 << c;
    }
    return mask;
  };

  /* ---------------- 1. cell sizes from the field ---------------- */

  // Size of the cell covering each lattice cell. Cells are
  // aligned to their size, so the size alone locates them.
  const sizeAt = new Uint8Array(cells * cells * cells).fill(1);
  let childState = new Uint8Array(cells * cells * cells);
  let childCount = cells;
  for (let z = 0; z < cells; z++) {
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const mask = cornerMask(x, y, z, 1);
        if (mask === 0 || mask === 0xff) continue;
        childState[cell(x, y, z)] = SINGLE_SHEET[mask] ? SURFACE : FIXED;
      }
    }
  }
  const surfaceState = childState;

  /** Field difference quotient at a node along one axis. */
  const slope = (i: number, coord: number, axis: number): number => {
    const lo = coord > 0 ? 1 : 0;
    const hi = coord < res - 1 ? 1 : 0;
    return (values[i + hi * NODE_STEP[axis]] - values[i - lo * NODE_STEP[axis]]) / (lo + hi);
  };
  const minCosine = Math.cos((Math.min(180, options.maxNormalAngleDeg) * Math.PI) / 180);

  /** Visit every crossing on the lattice edges of a closed
   *  block: position (lattice units) and its edge. */
  const forEachCrossing = (
    x0: number, y0: number, z0: number, size: number,
    visit: (p: [number, number, number], at: [number, number, number], axis: number, t: number) => void,
  ) => {
    for (let z = z0; z <= z0 + size; z++) {
      for (let y = y0; y <= y0 + size; y++) {
        for (let x = x0; x <= x0 + size; x++) {
          const i = node(x, y, z);
          const at: [number, number, number] = [x, y, z];
          const limit = [x0 + size, y0 + size, z0 + size];
          for (let axis = 0; axis < 3; axis++) {
            if (at[axis] >= limit[axis]) continue;
            const j = i + NODE_STEP[axis];
            if (insideAt(i) === insideAt(j)) continue;
            const t = (isoLevel - values[i]) / (values[j] - values[i]);
            const p: [number, number, number] = [x, y, z];
            p[axis] += t;
            visit(p, at, axis, t);
          }
        }
      }
    }
  };

  /** Would one cell of this size carry the same sheet? Every
   *  edge, face and body midpoint must take a sign already
   *  present among the corners of its edge, face or body. */
  const topologyKept = (x0: number, y0: number, z0: number, size: number): boolean => {
    if (!SINGLE_SHEET[cornerMask(x0, y0, z0, size)]) return false;
    const h = size / 2;
    for (let k = 0; k <= 2; k++) {
      for (let j = 0; j <= 2; j++) {
        for (let i = 0; i <= 2; i++) {
          if (i !== 1 && j !== 1 && k !== 1) continue;
          const sign = insideAt(node(x0 + i * h, y0 + j * h, z0 + k * h));
          let found = false;
          for (const ck of k === 1 ? [0, 2] : [k]) {
            for (const cj of j === 1 ? [0, 2] : [j]) {
              for (const ci of i === 1 ? [0, 2] : [i]) {
                if (insideAt(node(x0 + ci * h, y0 + cj * h, z0 + ck * h)) === sign) found = true;
              }
            }
          }
          if (!found) return false;
        }
      }
    }
    return true;
  };

  const fieldIsSimple = (x0: number, y0: number, z0: number, size: number): boolean => {
    const points: number[] = [];
    const normals: number[] = [];
    let mx = 0, my = 0, mz = 0, ax = 0, ay = 0, az = 0;
    let gMin = Infinity, gMax = 0, gSum = 0;
    let degenerate = false;
    forEachCrossing(x0, y0, z0, size, (p, at, axis, t) => {
      const i = node(at[0], at[1], at[2]);
      const j = i + NODE_STEP[axis];
      const g = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        const near = slope(i, at[a], a);
        const far = slope(j, at[a] + (a === axis ? 1 : 0), a);
        g[a] = near + (far - near) * t;
      }
      const length = Math.hypot(g[0], g[1], g[2]);
      if (!(length > 0)) { degenerate = true; return; }
      points.push(p[0], p[1], p[2]);
      normals.push(g[0] / length, g[1] / length, g[2] / length);
      mx += p[0]; my += p[1]; mz += p[2];
      ax += g[0] / length; ay += g[1] / length; az += g[2] / length;
      gMin = Math.min(gMin, length); gMax = Math.max(gMax, length); gSum += length;
    });
    const count = points.length / 3;
    const axisLength = Math.hypot(ax, ay, az);
    if (degenerate || count === 0 || !(axisLength > 0)) return false;
    if (gMax - gMin > options.maxGradientVariation * (gSum / count)) return false;
    mx /= count; my /= count; mz /= count;
    ax /= axisLength; ay /= axisLength; az /= axisLength;
    for (let c = 0; c < count * 3; c += 3) {
      if (normals[c] * ax + normals[c + 1] * ay + normals[c + 2] * az < minCosine) return false;
      const off = (points[c] - mx) * ax + (points[c + 1] - my) * ay + (points[c + 2] - mz) * az;
      if (Math.abs(off) > options.maxPlaneDeviation) return false;
    }
    return true;
  };

  for (let size = 2; size <= options.maxCellSize; size *= 2) {
    // Only whole blocks inside the lattice are candidates.
    const count = Math.floor(cells / size);
    const state = new Uint8Array(count * count * count);
    for (let bz = 0; bz < count; bz++) {
      for (let by = 0; by < count; by++) {
        for (let bx = 0; bx < count; bx++) {
          let result = EMPTY;
          for (const [cx, cy, cz] of CORNERS) {
            const child = childState[2 * bx + cx + childCount * (2 * by + cy + childCount * (2 * bz + cz))];
            result = Math.max(result, child);
          }
          if (result === SURFACE) {
            const x0 = bx * size, y0 = by * size, z0 = bz * size;
            if (topologyKept(x0, y0, z0, size) && fieldIsSimple(x0, y0, z0, size)) {
              for (let z = z0; z < z0 + size; z++) {
                for (let y = y0; y < y0 + size; y++) {
                  sizeAt.fill(size, cell(x0, y, z), cell(x0, y, z) + size);
                }
              }
            } else {
              result = FIXED;
            }
          }
          state[bx + count * (by + count * bz)] = result;
        }
      }
    }
    childState = state;
    childCount = count;
  }

  /* ---------------- 2. one vertex per surface cell ---------------- */

  const cellVertex = new Int32Array(cells * cells * cells).fill(-1);
  const vertexList: number[] = [];
  const vertexSizes: number[] = [];
  /** Lower corner of each vertex's cell, for the face pass. */
  const origins: number[] = [];
  const addVertex = (x: number, y: number, z: number, size: number, sum: readonly number[], n: number) => {
    cellVertex[cell(x, y, z)] = vertexSizes.length;
    vertexSizes.push(size);
    origins.push(x, y, z);
    vertexList.push(
      -extent + (sum[0] / n) * spacing,
      -extent + (sum[1] / n) * spacing,
      -extent + (sum[2] / n) * spacing,
    );
  };
  for (let z = 0; z < cells; z++) {
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const size = sizeAt[cell(x, y, z)];
        if (x % size !== 0 || y % size !== 0 || z % size !== 0) continue;
        const sum = [0, 0, 0];
        let n = 0;
        if (size === 1) {
          if (surfaceState[cell(x, y, z)] === EMPTY) continue;
          for (const [a, b] of EDGES) {
            const [ca, cb] = [CORNERS[a], CORNERS[b]];
            const va = values[node(x + ca[0], y + ca[1], z + ca[2])];
            const vb = values[node(x + cb[0], y + cb[1], z + cb[2])];
            if (va >= isoLevel === vb >= isoLevel) continue;
            const t = (isoLevel - va) / (vb - va);
            sum[0] += x + ca[0] + (cb[0] - ca[0]) * t;
            sum[1] += y + ca[1] + (cb[1] - ca[1]) * t;
            sum[2] += z + ca[2] + (cb[2] - ca[2]) * t;
            n++;
          }
        } else {
          forEachCrossing(x, y, z, size, (p) => {
            sum[0] += p[0]; sum[1] += p[1]; sum[2] += p[2];
            n++;
          });
        }
        addVertex(x, y, z, size, sum, n);
      }
    }
  }

  /* ---------------- 3. faces from minimal edges ---------------- */

  const faceList: number[] = [];
  /** Vertex of the cell covering a lattice cell; -1 outside. */
  const vertexCovering = (c: readonly number[]): number => {
    if (c.some((v) => v < 0 || v >= cells)) return -1;
    const s = sizeAt[cell(c[0], c[1], c[2])];
    return cellVertex[cell(c[0] - (c[0] % s), c[1] - (c[1] % s), c[2] - (c[2] % s))];
  };
  // The quadrants around an edge along `axis`, counter-
  // clockwise seen from the edge's positive end, as offsets
  // along the two following axes.
  const QUADRANTS = [[-1, -1], [0, -1], [0, 0], [-1, 0]] as const;
  // The quad diagonal joins the 1st and 3rd quadrant, as in
  // the uniform extractor, whichever way the face winds.
  for (let v = 0; v < vertexSizes.length; v++) {
    const size = vertexSizes[v];
    for (let axis = 0; axis < 3; axis++) {
      const u = (axis + 1) % 3;
      const w = (axis + 2) % 3;
      for (let e = 0; e < 4; e++) {
        const start = [origins[v * 3], origins[v * 3 + 1], origins[v * 3 + 2]];
        start[u] += (e & 1) * size;
        start[w] += (e >> 1) * size;
        const from = node(start[0], start[1], start[2]);
        const startInside = insideAt(from);
        if (startInside === insideAt(from + size * NODE_STEP[axis])) continue;
        const around = QUADRANTS.map(([du, dw]) => {
          const c = [start[0], start[1], start[2]];
          c[u] += du;
          c[w] += dw;
          return vertexCovering(c);
        });
        // -1: clipped at the lattice boundary, or an empty
        // cell of a smaller neighbour (see the next test).
        if (around.some((a) => a < 0)) continue;
        // A smaller neighbour subdivides this edge: its own
        // edges carry the surface. Among equals the first
        // listed cell emits, so each edge is emitted once.
        if (around.some((a) => vertexSizes[a] < size)) continue;
        if (around.find((a) => vertexSizes[a] === size) !== v) continue;
        const loop = around.filter((a, i) => a !== around[(i + 3) % 4]);
        if (loop.length < 3) continue;
        for (let i = 1; i + 1 < loop.length; i++) {
          if (startInside) faceList.push(loop[0], loop[i], loop[i + 1]);
          else faceList.push(loop[0], loop[i + 1], loop[i]);
        }
      }
    }
  }

  return {
    mesh: { vertices: new Float32Array(vertexList), faces: new Uint32Array(faceList) },
    vertexCellSize: Uint8Array.from(vertexSizes),
  };
}

/** Unit vertex normals, area-weighted over the adjacent faces.
 *  A vertex without any non-degenerate face gets (0, 0, 0). */
export function computeMeshNormals(mesh: SkinningMesh): Float32Array {
  const { vertices: v, faces } = mesh;
  const normals = new Float32Array(v.length);
  for (let f = 0; f < faces.length; f += 3) {
    const [a, b, c] = [faces[f] * 3, faces[f + 1] * 3, faces[f + 2] * 3];
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    for (const i of [a, b, c]) for (let k = 0; k < 3; k++) normals[i + k] += n[k];
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (length > 0) for (let k = 0; k < 3; k++) normals[i + k] /= length;
  }
  return normals;
}
