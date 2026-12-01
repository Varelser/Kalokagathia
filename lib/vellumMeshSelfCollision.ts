/**
 * Mesh self-collision (cloth stage 3): node-node
 * repulsion inside the mesh XPBD solve.
 *
 * The mechanism is a fixed-size spatial hash over the
 * vertices, rebuilt every substep:
 *
 * - Each vertex splats its index into one hash cell
 *   (one candidate per cell — bounded and lossy by
 *   design; the cell size equals the thickness, so any
 *   pair closer than the thickness sits in the same or
 *   a neighbouring cell).
 * - Each vertex then gathers the candidates from its
 *   27 neighbouring cells and pushes itself away from
 *   every candidate closer than the thickness, sharing
 *   the push by inverse mass. Pairs joined by a link
 *   (either direction) are excluded — linked neighbours
 *   are supposed to be close. Corrections accumulate
 *   from the substep snapshot and apply once (Jacobi),
 *   the mesh solve's discipline.
 *
 * The hash is integer-valued float arithmetic (exact in
 * both float32 and float64 for the ranges involved), so
 * the GPU splat/gather and this CPU twin agree on the
 * cell of every vertex. The twin is the specification;
 * the GPU candidate set can differ only through splat
 * write races inside one cell (any of the cell's
 * vertices is a valid candidate).
 *
 * One candidate per cell makes a step asymmetric: when
 * two vertices share a cell, only the one the table
 * kept is visible, so only the other side moves (by
 * its own share) that step. Separation still converges
 * over the substep iteration — once the pair straddles
 * two cells both sides see each other and the shares
 * apply symmetrically. This is the bounded design's
 * documented behaviour, not an error path.
 *
 * Cap: the constraint applies only while the vertex
 * count is within SELF_COLLISION_MAX_VERTICES; above
 * the cap the solve runs without self-collision (the
 * parameter description says so — the quality is never
 * silently reduced to make it fit).
 */

import type { VellumMeshLink } from './vellumMeshTopology';

/** Hash table entries (the table texture is 256×256). */
export const SELF_COLLISION_TABLE_SIZE = 65536;
export const SELF_COLLISION_TABLE_WIDTH = 256;
/** Vertex cap for the self-collision constraint. */
export const SELF_COLLISION_MAX_VERTICES = 16384;

/**
 * The cell hash, identical in TS and GLSL: polynomial
 * mix with a modulus at each step (all intermediate
 * values are integer-valued and below 2^24, so the
 * arithmetic is exact). Cell coordinates may be
 * negative; the GLSL mod() and this helper both return
 * a value in [0, tableSize).
 */
export function selfCollisionCellHash(cx: number, cy: number, cz: number): number {
  const t = SELF_COLLISION_TABLE_SIZE;
  const mod = (x: number) => ((x % t) + t) % t;
  let h = mod(cx * 73 + cy * 149);
  h = mod(h + cz * 211);
  return h;
}

export function selfCollisionCellOf(
  x: number, y: number, z: number, cellSize: number,
): [number, number, number] {
  return [
    Math.floor(x / cellSize),
    Math.floor(y / cellSize),
    Math.floor(z / cellSize),
  ];
}

/**
 * Build the hash table: one candidate per cell, the
 * LAST vertex in order wins (the GPU race resolves to
 * some writer; the twin fixes this order). Entries are
 * vertexIndex + 1; 0 = empty.
 */
export function buildSelfCollisionHash(
  positions: Float32Array,
  vertexCount: number,
  cellSize: number,
): Int32Array {
  const table = new Int32Array(SELF_COLLISION_TABLE_SIZE);
  for (let v = 0; v < vertexCount; v += 1) {
    const [cx, cy, cz] = selfCollisionCellOf(
      positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2], cellSize,
    );
    table[selfCollisionCellHash(cx, cy, cz)] = v + 1;
  }
  return table;
}

/** Per-vertex link-neighbour sets (both directions). */
export function buildLinkNeighbourSets(
  links: readonly VellumMeshLink[],
  vertexCount: number,
): Set<number>[] {
  const sets: Set<number>[] = Array.from({ length: vertexCount }, () => new Set<number>());
  for (const link of links) {
    sets[link.a].add(link.b);
    sets[link.b].add(link.a);
  }
  return sets;
}

/**
 * One Jacobi resolution step. positions are xyz triples
 * (the substep snapshot); invMass is per-vertex (0 =
 * pinned). Returns a NEW positions array with the
 * corrections applied; the input is not mutated. A
 * vertex with w = 0 never moves but still pushes its
 * candidates. Candidates at exactly zero distance are
 * skipped (no defined push direction).
 */
export function resolveSelfCollisions(
  positions: Float32Array,
  invMass: Float32Array,
  neighbourSets: readonly Set<number>[],
  vertexCount: number,
  thickness: number,
): Float32Array {
  const out = new Float32Array(positions);
  if (thickness <= 0 || vertexCount > SELF_COLLISION_MAX_VERTICES) return out;
  const table = buildSelfCollisionHash(positions, vertexCount, thickness);
  const corr = new Float32Array(vertexCount * 3);
  for (let v = 0; v < vertexCount; v += 1) {
    const w = invMass[v] ?? 0;
    if (w <= 0) continue;
    const px = positions[v * 3];
    const py = positions[v * 3 + 1];
    const pz = positions[v * 3 + 2];
    const [cx, cy, cz] = selfCollisionCellOf(px, py, pz, thickness);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const cand = table[selfCollisionCellHash(cx + dx, cy + dy, cz + dz)] - 1;
          if (cand < 0 || cand === v) continue;
          if (neighbourSets[v]?.has(cand)) continue;
          const qx = positions[cand * 3];
          const qy = positions[cand * 3 + 1];
          const qz = positions[cand * 3 + 2];
          const ddx = px - qx;
          const ddy = py - qy;
          const ddz = pz - qz;
          const dist = Math.hypot(ddx, ddy, ddz);
          if (dist < 1e-9 || dist >= thickness) continue;
          const wc = invMass[cand] ?? 0;
          const wSum = w + wc;
          if (wSum <= 0) continue;
          const push = (thickness - dist) * (w / wSum);
          corr[v * 3] += (ddx / dist) * push;
          corr[v * 3 + 1] += (ddy / dist) * push;
          corr[v * 3 + 2] += (ddz / dist) * push;
        }
      }
    }
  }
  for (let i = 0; i < vertexCount * 3; i += 1) out[i] += corr[i];
  return out;
}
