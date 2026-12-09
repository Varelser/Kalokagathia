/**
 * Mesh tearing + fracture surface (cloth stage 2).
 *
 * The grid XPBD solver tears through a per-texel link
 * state texture (structural links die when their strain
 * passes the threshold, and stay dead). This module is
 * the mesh-topology counterpart for the supply built by
 * lib/vellumMeshGpuSupply.ts:
 *
 * - updateMeshLinkStates is the CPU twin of the GPU link
 *   state pass: one alive flag per link (structural links
 *   only — bend links never tear, as on the grid), sticky
 *   death, strain = current length / rest length against
 *   the SAME threshold key the grid uses
 *   (gpgpuVellumTear).
 * - extractCutChains walks the cut structural links as a
 *   graph over vertices and returns ordered chains
 *   (open walks through degree-2 vertices, closed loops
 *   for cycles) — the spine of the fracture surface.
 * - buildFractureSurface turns the chains into a ribbon
 *   geometry: each chain vertex emits two vertices offset
 *   along the mesh's vertex normal by ±width/2 (the torn
 *   edge's face), consecutive vertices form quads. The
 *   builder is pure and deterministic; the scene rebuilds
 *   it from readback positions on the component-labelling
 *   cadence while the fracture key stands.
 */

import type { VellumMeshLink } from './vellumMeshTopology';

export const FRACTURE_SURFACE_DEFAULT_WIDTH = 0.02;

/**
 * One state step over the link table. positions are xyz
 * triples in vertex order. prevAlive / the result are one
 * flag per link (1 = alive, 0 = dead). Bend links and
 * links with a non-positive rest length keep their
 * previous flag (they never tear). A structural link dies
 * when its strain exceeds `tear` (tear <= 0 disables
 * tearing: every flag stays as it was).
 */
export function updateMeshLinkStates(
  links: readonly VellumMeshLink[],
  positions: Float32Array,
  prevAlive: ArrayLike<number>,
  tear: number,
): Float32Array {
  const out = new Float32Array(links.length);
  for (let li = 0; li < links.length; li += 1) {
    const link = links[li];
    const prev = prevAlive[li] ?? 1;
    if (link.bend === 1 || link.rest <= 0 || tear <= 0 || prev <= 0) {
      out[li] = prev;
      continue;
    }
    const ax = positions[link.a * 3] ?? 0;
    const ay = positions[link.a * 3 + 1] ?? 0;
    const az = positions[link.a * 3 + 2] ?? 0;
    const bx = positions[link.b * 3] ?? 0;
    const by = positions[link.b * 3 + 1] ?? 0;
    const bz = positions[link.b * 3 + 2] ?? 0;
    const dist = Math.hypot(bx - ax, by - ay, bz - az);
    out[li] = dist / link.rest > tear ? 0 : prev;
  }
  return out;
}

/** Indices of the cut (dead) structural links. */
export function cutLinkIndices(
  links: readonly VellumMeshLink[],
  alive: ArrayLike<number>,
): number[] {
  const out: number[] = [];
  for (let li = 0; li < links.length; li += 1) {
    if (links[li].bend === 0 && (alive[li] ?? 1) <= 0) out.push(li);
  }
  return out;
}

export interface CutChain {
  /** Ordered vertex indices along the tear. */
  vertices: number[];
  /** True when the chain closes on itself (a loop). */
  closed: boolean;
}

/**
 * Extract the chains of cut links: the cut structural
 * links form a graph over vertices; chains are maximal
 * walks that pass through degree-2 vertices and end at
 * vertices of degree != 2 (or close into loops). The
 * result is deterministic (vertices and neighbours are
 * visited in index order).
 */
export function extractCutChains(
  links: readonly VellumMeshLink[],
  alive: ArrayLike<number>,
): CutChain[] {
  const adjacency = new Map<number, number[]>();
  const addEdge = (v: number, to: number) => {
    const list = adjacency.get(v);
    if (list) list.push(to);
    else adjacency.set(v, [to]);
  };
  for (const li of cutLinkIndices(links, alive)) {
    addEdge(links[li].a, links[li].b);
    addEdge(links[li].b, links[li].a);
  }
  for (const list of adjacency.values()) list.sort((x, y) => x - y);
  const used = new Set<string>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const chains: CutChain[] = [];

  const walkFrom = (start: number): CutChain => {
    const vertices = [start];
    let prev = -1;
    let cur = start;
    for (;;) {
      const neighbours = adjacency.get(cur) ?? [];
      let next = -1;
      for (const n of neighbours) {
        if (n === prev) continue;
        if (used.has(edgeKey(cur, n))) continue;
        next = n;
        break;
      }
      if (next === -1) return { vertices, closed: false };
      used.add(edgeKey(cur, next));
      if (next === start) return { vertices, closed: true };
      vertices.push(next);
      prev = cur;
      cur = next;
      if ((adjacency.get(cur) ?? []).length !== 2) return { vertices, closed: false };
    }
  };

  // Open chains start at endpoints (degree != 2).
  const starts = [...adjacency.keys()]
    .filter((v) => (adjacency.get(v) ?? []).length !== 2)
    .sort((a, b) => a - b);
  for (const start of starts) {
    for (;;) {
      const neighbours = adjacency.get(start) ?? [];
      const hasUnused = neighbours.some((n) => !used.has(edgeKey(start, n)));
      if (!hasUnused) break;
      chains.push(walkFrom(start));
    }
  }
  // Whatever remains is closed loops.
  const rest = [...adjacency.keys()].sort((a, b) => a - b);
  for (const start of rest) {
    const neighbours = adjacency.get(start) ?? [];
    if (neighbours.some((n) => !used.has(edgeKey(start, n)))) {
      chains.push(walkFrom(start));
    }
  }
  return chains;
}

/** Area-weighted vertex normals from the face indices. */
export function meshVertexNormals(
  vertexCount: number,
  indices: ArrayLike<number>,
  positions: Float32Array,
): Float32Array {
  const normals = new Float32Array(vertexCount * 3);
  writeMeshVertexNormals(normals, vertexCount, indices, positions);
  return normals;
}

function writeMeshVertexNormals(
  normals: Float32Array,
  vertexCount: number,
  indices: ArrayLike<number>,
  positions: Float32Array,
): void {
  normals.fill(0, 0, vertexCount * 3);
  for (let f = 0; f + 2 < indices.length; f += 3) {
    const a = indices[f];
    const b = indices[f + 1];
    const c = indices[f + 2];
    const ax = positions[a * 3] ?? 0;
    const ay = positions[a * 3 + 1] ?? 0;
    const az = positions[a * 3 + 2] ?? 0;
    const e1x = (positions[b * 3] ?? 0) - ax;
    const e1y = (positions[b * 3 + 1] ?? 0) - ay;
    const e1z = (positions[b * 3 + 2] ?? 0) - az;
    const e2x = (positions[c * 3] ?? 0) - ax;
    const e2y = (positions[c * 3 + 1] ?? 0) - ay;
    const e2z = (positions[c * 3 + 2] ?? 0) - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    for (const v of [a, b, c]) {
      normals[v * 3] += nx;
      normals[v * 3 + 1] += ny;
      normals[v * 3 + 2] += nz;
    }
  }
  for (let v = 0; v < vertexCount; v += 1) {
    const len = Math.hypot(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]);
    if (len > 1e-12) {
      normals[v * 3] /= len;
      normals[v * 3 + 1] /= len;
      normals[v * 3 + 2] /= len;
    } else {
      normals[v * 3 + 2] = 1;
    }
  }
}

export interface FractureSurface {
  positions: Float32Array;
  indices: Uint32Array;
  chains: CutChain[];
}

/**
 * Build the fracture surface along the cut chains: each
 * chain vertex emits a pair of vertices offset along the
 * vertex normal by ±width/2, and consecutive pairs form
 * quads (two triangles). Closed chains wrap. A chain of
 * one vertex emits no quad. The width is in world units.
 */
/**
 * Caller-owned reusable buffers for buildFractureSurfaceInto
 * (HOTSPOT-19). The arrays only ever grow (capacity doubling);
 * a steady-state rebuild allocates none of them.
 */
export interface FractureSurfaceScratch {
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
}

export function createFractureSurfaceScratch(): FractureSurfaceScratch {
  return {
    positions: new Float32Array(0),
    indices: new Uint32Array(0),
    normals: new Float32Array(0),
  };
}

export interface FractureSurfaceInto {
  /** View into scratch.positions; valid until the next Into call on the same scratch. */
  positions: Float32Array;
  /** View into scratch.indices; valid until the next Into call on the same scratch. */
  indices: Uint32Array;
  positionCount: number;
  indexCount: number;
  chains: CutChain[];
}

function grownCapacity(current: number, needed: number): number {
  let cap = Math.max(16, current);
  while (cap < needed) cap *= 2;
  return cap;
}

/**
 * Reusable-buffer form of buildFractureSurface: identical
 * arithmetic in identical order, written into the scratch
 * arrays instead of freshly pushed JS arrays. The returned
 * positions / indices are views over the scratch storage,
 * so the caller must copy or upload them before the next
 * call with the same scratch.
 */
export function buildFractureSurfaceInto(
  scratch: FractureSurfaceScratch,
  links: readonly VellumMeshLink[],
  faceIndices: ArrayLike<number>,
  positions: Float32Array,
  alive: ArrayLike<number>,
  vertexCount: number,
  width: number = FRACTURE_SURFACE_DEFAULT_WIDTH,
): FractureSurfaceInto {
  const chains = extractCutChains(links, alive);
  let positionCount = 0;
  let indexCount = 0;
  for (const chain of chains) {
    const n = chain.vertices.length;
    positionCount += n * 2 * 3;
    indexCount += (chain.closed ? n : Math.max(0, n - 1)) * 6;
  }
  if (scratch.positions.length < positionCount) {
    scratch.positions = new Float32Array(grownCapacity(scratch.positions.length, positionCount));
  }
  if (scratch.indices.length < indexCount) {
    scratch.indices = new Uint32Array(grownCapacity(scratch.indices.length, indexCount));
  }
  if (scratch.normals.length < vertexCount * 3) {
    scratch.normals = new Float32Array(grownCapacity(scratch.normals.length, vertexCount * 3));
  }
  writeMeshVertexNormals(scratch.normals, vertexCount, faceIndices, positions);
  const normals = scratch.normals;
  const outPositions = scratch.positions;
  const outIndices = scratch.indices;
  const half = width / 2;
  let p = 0;
  let q = 0;
  for (const chain of chains) {
    const base = p / 3;
    const n = chain.vertices.length;
    const emitCount = chain.closed ? n : n;
    for (let i = 0; i < emitCount; i += 1) {
      const v = chain.vertices[i];
      const px = positions[v * 3] ?? 0;
      const py = positions[v * 3 + 1] ?? 0;
      const pz = positions[v * 3 + 2] ?? 0;
      const nx = normals[v * 3];
      const ny = normals[v * 3 + 1];
      const nz = normals[v * 3 + 2];
      outPositions[p] = px + nx * half; outPositions[p + 1] = py + ny * half; outPositions[p + 2] = pz + nz * half; p += 3;
      outPositions[p] = px - nx * half; outPositions[p + 1] = py - ny * half; outPositions[p + 2] = pz - nz * half; p += 3;
    }
    const quads = chain.closed ? n : n - 1;
    for (let i = 0; i < quads; i += 1) {
      const i0 = base + i * 2;
      const i1 = base + ((i + 1) % n) * 2;
      outIndices[q] = i0; outIndices[q + 1] = i1; outIndices[q + 2] = i0 + 1;
      outIndices[q + 3] = i1; outIndices[q + 4] = i1 + 1; outIndices[q + 5] = i0 + 1;
      q += 6;
    }
  }
  return {
    positions: outPositions.subarray(0, positionCount),
    indices: outIndices.subarray(0, indexCount),
    positionCount,
    indexCount,
    chains,
  };
}

export function buildFractureSurface(
  links: readonly VellumMeshLink[],
  faceIndices: ArrayLike<number>,
  positions: Float32Array,
  alive: ArrayLike<number>,
  vertexCount: number,
  width: number = FRACTURE_SURFACE_DEFAULT_WIDTH,
): FractureSurface {
  // Owned-result form kept for existing callers/tests: the
  // values come from the same Into core, then are copied
  // into exact-length arrays (that copy is the ownership
  // transfer, not per-cadence churn — the scene uses the
  // Into form directly).
  const scratch = createFractureSurfaceScratch();
  const into = buildFractureSurfaceInto(scratch, links, faceIndices, positions, alive, vertexCount, width);
  return {
    positions: into.positions.slice(),
    indices: into.indices.slice(),
    chains: into.chains,
  };
}
