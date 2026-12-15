// angelo-splat-mesh — Gaussian splats -> triangle mesh within a
// triangle budget (isolated clean-room implementation).
//
// Idea source only: the *concept* "turn splats into a mesh" (a
// collision mesh within a triangle budget, or a coloured mesh),
// re-implemented from scratch for Kalokagathia. No code from
// Angelo / Blender is copied or adapted; the algorithm below
// (per-splat ellipsoid shells with importance-ordered detail
// upgrades under a hard triangle budget) is an original design.
//
// This .ts file is the form intended for product integration;
// splatMesh.mjs is its runnable JavaScript twin (same logic,
// same output layout) that the tests execute under plain node.
// Keep the two in sync: any layout change lands in both.
//
// Input shape mirrors the product's existing SplatSet
// (lib/gaussianSplattingExport.ts): flat Float32Arrays of
// positions (3n), scales (3n, linear, non-negative), rotations
// (4n quaternion xyzw, optional = identity), opacities (1n),
// colors (3n, optional).
//
// Output shape mirrors the product's CsgMeshData
// (lib/csgCore.ts): { positions, indices } plus optional
// normals / colors, so a future integration drops into the
// existing consumption routes (CSG 'mesh' operand, mesh-SDF
// bake input via OBJ, morph source).

/** Detail levels: template triangle counts, ascending. */
export const SPLAT_MESH_LEVEL_TRIS: readonly number[] = [8, 20, 80];
/** Cheapest possible per-splat cost (octahedron shell). */
export const SPLAT_MESH_MIN_TRIS = SPLAT_MESH_LEVEL_TRIS[0];
/** Default ellipsoid radius, in splat sigmas. */
export const SPLAT_MESH_DEFAULT_RADIUS_SIGMA = 2;

export type SplatMeshMode = 'collision' | 'color';

export interface SplatMeshInput {
  /** 3 per splat. Required. */
  positions: Float32Array;
  /** 3 per splat, linear scale, non-negative. Required. */
  scales: Float32Array;
  /** 1 per splat, normalised opacity in [0, 1]. Required. */
  opacities: Float32Array;
  /** 4 per splat, quaternion (x, y, z, w). Optional: identity. */
  rotations?: Float32Array | null;
  /** 3 per splat, diffuse RGB. Optional: white. */
  colors?: Float32Array | null;
}

export interface SplatMeshOptions {
  mode?: SplatMeshMode;
  /** Hard cap on emitted triangles. Non-negative integer. */
  triangleBudget: number;
  /** Splats with opacity below this are filtered out. Default 0. */
  minOpacity?: number;
  /** Ellipsoid radius in splat sigmas. Default 2. */
  radiusSigma?: number;
}

export interface SplatMeshStats {
  mode: SplatMeshMode;
  triangleBudget: number;
  inputCount: number;
  candidateCount: number;
  keptCount: number;
  droppedForBudget: number;
  filteredByOpacity: number;
  skippedDegenerate: number;
  triangleCount: number;
  vertexCount: number;
  levelCounts: { level0: number; level1: number; level2: number };
}

export interface SplatMeshData {
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
  /** 4 per vertex (RGBA). Non-null only in 'color' mode. */
  colors: Float32Array | null;
  stats: SplatMeshStats;
}

interface Template {
  verts: Float32Array;
  faces: Uint32Array;
}

// --- Unit-sphere templates -------------------------------------------------
// Level 0: octahedron (6 verts, 8 faces). Level 1: icosahedron
// (12 verts, 20 faces). Level 2: icosahedron subdivided once
// (42 verts, 80 faces). All faces are wound outward (checked
// against the face centroid at build time, flipped if needed).

function outward(verts: Float32Array, a: number, b: number, c: number): [number, number, number] {
  const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2];
  const bx = verts[b * 3], by = verts[b * 3 + 1], bz = verts[b * 3 + 2];
  const cx = verts[c * 3], cy = verts[c * 3 + 1], cz = verts[c * 3 + 2];
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3;
  return nx * mx + ny * my + nz * mz >= 0 ? [a, b, c] : [a, c, b];
}

function octahedron(): Template {
  const verts = new Float32Array([
    1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1,
  ]);
  const raw: [number, number, number][] = [
    [0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4],
    [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5],
  ];
  const faces: number[] = [];
  for (const [a, b, c] of raw) faces.push(...outward(verts, a, b, c));
  return { verts, faces: new Uint32Array(faces) };
}

function icosahedron(): Template {
  const t = (1 + Math.sqrt(5)) / 2;
  const rawVerts: [number, number, number][] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  const verts = new Float32Array(rawVerts.length * 3);
  for (let i = 0; i < rawVerts.length; i++) {
    const [x, y, z] = rawVerts[i];
    const l = Math.hypot(x, y, z);
    verts[i * 3] = x / l; verts[i * 3 + 1] = y / l; verts[i * 3 + 2] = z / l;
  }
  const rawFaces: [number, number, number][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const faces: number[] = [];
  for (const [a, b, c] of rawFaces) faces.push(...outward(verts, a, b, c));
  return { verts, faces: new Uint32Array(faces) };
}

function subdivide(template: Template): Template {
  const verts: number[] = Array.from(template.verts);
  const cache = new Map<number, number>();
  const midpoint = (a: number, b: number): number => {
    const key = a < b ? a * 65536 + b : b * 65536 + a;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2];
    const bx = verts[b * 3], by = verts[b * 3 + 1], bz = verts[b * 3 + 2];
    let mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
    const l = Math.hypot(mx, my, mz) || 1;
    mx /= l; my /= l; mz /= l;
    const idx = verts.length / 3;
    verts.push(mx, my, mz);
    cache.set(key, idx);
    return idx;
  };
  const faces: number[] = [];
  const src = template.faces;
  for (let f = 0; f < src.length; f += 3) {
    const a = src[f], b = src[f + 1], c = src[f + 2];
    const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
    faces.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  return { verts: new Float32Array(verts), faces: new Uint32Array(faces) };
}

let TEMPLATES: Template[] | null = null;
function templates(): Template[] {
  if (TEMPLATES) return TEMPLATES;
  const ico = icosahedron();
  TEMPLATES = [octahedron(), ico, subdivide(ico)];
  return TEMPLATES;
}

// --- Quaternion helpers (xyzw, same convention as the product) --------------

function quatToMat3(qx: number, qy: number, qz: number, qw: number): number[] {
  // Total function: never returns NaN. Non-finite components or a
  // zero quaternion fall back to identity (the same convention as
  // a missing rotation). Components are pre-scaled by their max
  // magnitude before normalising, so huge-but-finite quaternions
  // (e.g. scaled by 1e308) keep their rotation instead of
  // overflowing hypot() to Infinity and collapsing to NaN.
  if (!Number.isFinite(qx) || !Number.isFinite(qy)
    || !Number.isFinite(qz) || !Number.isFinite(qw)) {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  const m = Math.max(Math.abs(qx), Math.abs(qy), Math.abs(qz), Math.abs(qw));
  if (!(m > 0)) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const px = qx / m, py = qy / m, pz = qz / m, pw = qw / m;
  const n = Math.hypot(px, py, pz, pw);
  const x = px / n, y = py / n, z = pz / n, w = pw / n;
  // Row-major rotation matrix.
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

function clamp01(v: number): number {
  // Non-finite input is sanitised, never propagated: NaN -> 0,
  // +Infinity -> 1, -Infinity -> 0.
  if (!Number.isFinite(v)) return v > 0 ? 1 : 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// --- Main entry ---------------------------------------------------------------

/**
 * Build a triangle mesh from Gaussian splats under a hard
 * triangle budget.
 *
 * Returns { positions, indices, normals, colors|null, stats }.
 * `colors` is non-null only in 'color' mode (4 per vertex, RGBA).
 * Throws on malformed input (fail-loud, like lib/meshGenerate.ts).
 */
export function buildSplatMesh(splats: SplatMeshInput, options: SplatMeshOptions): SplatMeshData {
  if (!splats || typeof splats !== 'object') {
    throw new Error('buildSplatMesh: splats object is required');
  }
  const { positions, scales, opacities } = splats;
  const rotations = splats.rotations ?? null;
  const colorsIn = splats.colors ?? null;
  if (!positions || !scales || !opacities) {
    throw new Error('buildSplatMesh: positions, scales and opacities are required');
  }
  if (positions.length % 3 !== 0 || scales.length !== positions.length) {
    throw new Error('buildSplatMesh: positions/scales length mismatch');
  }
  const count = positions.length / 3;
  if (opacities.length !== count) {
    throw new Error('buildSplatMesh: opacities length mismatch');
  }
  if (rotations && rotations.length !== count * 4) {
    throw new Error('buildSplatMesh: rotations length mismatch');
  }
  if (colorsIn && colorsIn.length !== positions.length) {
    throw new Error('buildSplatMesh: colors length mismatch');
  }
  const opts = options ?? ({} as SplatMeshOptions);
  const mode: SplatMeshMode = opts.mode ?? 'collision';
  if (mode !== 'collision' && mode !== 'color') {
    throw new Error(`buildSplatMesh: unknown mode '${mode as string}'`);
  }
  const budget = opts.triangleBudget;
  if (!Number.isInteger(budget) || budget < 0) {
    throw new Error('buildSplatMesh: triangleBudget must be a non-negative integer');
  }
  const minOpacity = opts.minOpacity ?? 0;
  if (!(minOpacity >= 0 && minOpacity <= 1)) {
    throw new Error('buildSplatMesh: minOpacity must be in [0, 1]');
  }
  const radiusSigma = opts.radiusSigma ?? SPLAT_MESH_DEFAULT_RADIUS_SIGMA;
  if (!(radiusSigma > 0) || !Number.isFinite(radiusSigma)) {
    throw new Error('buildSplatMesh: radiusSigma must be a positive finite number');
  }

  // Candidate selection: drop degenerate / non-finite splats and
  // splats under the opacity floor. Importance = opacity * volume
  // (volume proportional to sx*sy*sz) decides both which splats
  // survive a tight budget and which get detail upgrades first.
  const candidates: { index: number; importance: number }[] = [];
  let filteredByOpacity = 0;
  let skippedDegenerate = 0;
  for (let i = 0; i < count; i++) {
    const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
    const sx = scales[i * 3], sy = scales[i * 3 + 1], sz = scales[i * 3 + 2];
    const op = opacities[i];
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)
      || !Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)
      || !Number.isFinite(op) || sx <= 0 || sy <= 0 || sz <= 0) {
      skippedDegenerate++;
      continue;
    }
    if (op < minOpacity) {
      filteredByOpacity++;
      continue;
    }
    candidates.push({ index: i, importance: Math.max(op, 0) * sx * sy * sz });
  }
  // Importance descending; original index ascending as a stable
  // tiebreak so the output is fully deterministic.
  candidates.sort((a, b) => (b.importance - a.importance) || (a.index - b.index));

  // Budget allocation: every kept splat starts at level 0
  // (8 tris). Splats that do not fit at level 0 are dropped
  // (lowest importance first, by construction of the order).
  const maxKept = Math.floor(budget / SPLAT_MESH_MIN_TRIS);
  const kept = candidates.slice(0, maxKept);
  const droppedForBudget = candidates.length - kept.length;
  let used = kept.length * SPLAT_MESH_MIN_TRIS;
  const levels = new Uint8Array(kept.length); // all level 0
  // Upgrade passes, importance order: first L0->L1 for as many
  // as the leftover allows, then L1->L2 likewise.
  for (let target = 1; target <= 2; target++) {
    const cost = SPLAT_MESH_LEVEL_TRIS[target] - SPLAT_MESH_LEVEL_TRIS[target - 1];
    for (let k = 0; k < kept.length; k++) {
      if (levels[k] !== target - 1) continue;
      if (used + cost > budget) break;
      levels[k] = target;
      used += cost;
    }
  }

  // Geometry emission.
  const tmpl = templates();
  let totalVerts = 0;
  for (let k = 0; k < kept.length; k++) totalVerts += tmpl[levels[k]].verts.length / 3;
  const outPos = new Float32Array(totalVerts * 3);
  const outNor = new Float32Array(totalVerts * 3);
  const outCol = mode === 'color' ? new Float32Array(totalVerts * 4) : null;
  const outIdx = new Uint32Array(used * 3);
  const levelCounts = [0, 0, 0];
  let vOff = 0;
  let iOff = 0;
  for (let k = 0; k < kept.length; k++) {
    const i = kept[k].index;
    const level = levels[k];
    levelCounts[level]++;
    const t = tmpl[level];
    const cx = positions[i * 3], cy = positions[i * 3 + 1], cz = positions[i * 3 + 2];
    const sx = scales[i * 3], sy = scales[i * 3 + 1], sz = scales[i * 3 + 2];
    let r: number[];
    if (rotations) {
      r = quatToMat3(rotations[i * 4], rotations[i * 4 + 1], rotations[i * 4 + 2], rotations[i * 4 + 3]);
    } else {
      r = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    }
    let cr = 1, cg = 1, cb = 1;
    if (colorsIn) {
      cr = clamp01(colorsIn[i * 3]); cg = clamp01(colorsIn[i * 3 + 1]); cb = clamp01(colorsIn[i * 3 + 2]);
    }
    const alpha = clamp01(opacities[i]);
    const nv = t.verts.length / 3;
    for (let v = 0; v < nv; v++) {
      const dx = t.verts[v * 3], dy = t.verts[v * 3 + 1], dz = t.verts[v * 3 + 2];
      // Local ellipsoid point: S * (radiusSigma * d), then rotate.
      const lx = sx * radiusSigma * dx, ly = sy * radiusSigma * dy, lz = sz * radiusSigma * dz;
      outPos[(vOff + v) * 3] = cx + r[0] * lx + r[1] * ly + r[2] * lz;
      outPos[(vOff + v) * 3 + 1] = cy + r[3] * lx + r[4] * ly + r[5] * lz;
      outPos[(vOff + v) * 3 + 2] = cz + r[6] * lx + r[7] * ly + r[8] * lz;
      // Ellipsoid normal direction: R * S^-1 * d, normalised.
      const gx = dx / sx, gy = dy / sy, gz = dz / sz;
      let nx = r[0] * gx + r[1] * gy + r[2] * gz;
      let ny = r[3] * gx + r[4] * gy + r[5] * gz;
      let nz = r[6] * gx + r[7] * gy + r[8] * gz;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      outNor[(vOff + v) * 3] = nx;
      outNor[(vOff + v) * 3 + 1] = ny;
      outNor[(vOff + v) * 3 + 2] = nz;
      if (outCol) {
        outCol[(vOff + v) * 4] = cr;
        outCol[(vOff + v) * 4 + 1] = cg;
        outCol[(vOff + v) * 4 + 2] = cb;
        outCol[(vOff + v) * 4 + 3] = alpha;
      }
    }
    for (let f = 0; f < t.faces.length; f++) outIdx[iOff + f] = t.faces[f] + vOff;
    vOff += nv;
    iOff += t.faces.length;
  }

  return {
    positions: outPos,
    indices: outIdx,
    normals: outNor,
    colors: outCol,
    stats: {
      mode,
      triangleBudget: budget,
      inputCount: count,
      candidateCount: candidates.length,
      keptCount: kept.length,
      droppedForBudget,
      filteredByOpacity,
      skippedDegenerate,
      triangleCount: used,
      vertexCount: totalVerts,
      levelCounts: { level0: levelCounts[0], level1: levelCounts[1], level2: levelCounts[2] },
    },
  };
}
