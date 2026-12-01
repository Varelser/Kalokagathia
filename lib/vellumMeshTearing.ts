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
  return normals;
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
export function buildFractureSurface(
  links: readonly VellumMeshLink[],
  faceIndices: ArrayLike<number>,
  positions: Float32Array,
  alive: ArrayLike<number>,
  vertexCount: number,
  width: number = FRACTURE_SURFACE_DEFAULT_WIDTH,
): FractureSurface {
  const chains = extractCutChains(links, alive);
  const normals = meshVertexNormals(vertexCount, faceIndices, positions);
  const half = width / 2;
  const outPositions: number[] = [];
  const outIndices: number[] = [];
  for (const chain of chains) {
    const base = outPositions.length / 3;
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
      outPositions.push(px + nx * half, py + ny * half, pz + nz * half);
      outPositions.push(px - nx * half, py - ny * half, pz - nz * half);
    }
    const quads = chain.closed ? n : n - 1;
    for (let i = 0; i < quads; i += 1) {
      const i0 = base + i * 2;
      const i1 = base + ((i + 1) % n) * 2;
      outIndices.push(i0, i1, i0 + 1, i1, i1 + 1, i0 + 1);
    }
  }
  return {
    positions: new Float32Array(outPositions),
    indices: new Uint32Array(outIndices),
    chains,
  };
}
