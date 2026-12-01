/**
 * Arbitrary-mesh cloth topology (cloth unit stage 1: 布化).
 *
 * Until this module, the Vellum cloth's topology WAS the
 * texel grid: a sheet is a plane lattice, a shell a lat/long
 * sphere, and the XPBD projection reads grid adjacency
 * (lib/xpbdConstraints.ts). This module is the pure
 * conversion the placement sheet fixes as the unit's core:
 * a mesh (positions + triangle indices — an imported mesh or
 * a generated shape asset) becomes a CONNECTION TABLE:
 *
 *   - structural links: the mesh's unique edges, with rest
 *     lengths from the rest positions;
 *   - bend links: for every interior edge (shared by two
 *     triangles), the pair of opposite vertices;
 *   - pins: resolved from a per-vertex mask (the existing
 *     attribute/mask discipline: mask >= threshold = pinned).
 *
 * The topology is static, so the table is built when the
 * shape is fixed (bake time), never per frame.
 *
 * Caps: a mesh beyond the vertex or link cap is NOT
 * truncated — the build reports it out of scope
 * (`ok: false` with the reason), the product's
 * reported-not-faked discipline. The GPU projection's
 * link-texture form of this table is the supply stage that
 * follows; the CPU mirror below (stepXpbdMeshMirror) solves
 * over the table with the same XPBD Δλ math as the grid
 * mirror, so the table's correctness is testable today.
 */
import {
  xpbdAlphaTilde,
  xpbdDeltaLambda,
  XPBD_JACOBI_RELAXATION,
} from './xpbdConstraints';

export const VELLUM_MESH_MAX_VERTICES = 65536;
export const VELLUM_MESH_MAX_LINKS = 524288;

export interface VellumMeshLink {
  a: number;
  b: number;
  rest: number;
  /** 0 = structural, 1 = bend. */
  bend: 0 | 1;
}

export type VellumMeshTopologyResult =
  | {
      ok: true;
      vertexCount: number;
      links: VellumMeshLink[];
      structuralCount: number;
      bendCount: number;
      /** Per-vertex inverse mass: 0 pinned, 1 free. */
      invMass: Float32Array;
    }
  | {
      ok: false;
      reason: 'vertex-cap' | 'link-cap' | 'degenerate-mesh';
      vertexCount: number;
      linkCount: number;
    };

/**
 * Build the connection table for a mesh. `positions` is xyz
 * per vertex; `indices` is triangle corners (a multiple of
 * 3). `pinMask` (optional, one value per vertex) pins the
 * vertices whose mask is >= `pinThreshold` (default 0.5).
 */
export function buildVellumMeshTopology(args: {
  positions: Float32Array;
  indices: ArrayLike<number>;
  pinMask?: ArrayLike<number> | null;
  pinThreshold?: number;
}): VellumMeshTopologyResult {
  const vertexCount = Math.floor(args.positions.length / 3);
  if (vertexCount === 0 || args.indices.length < 3) {
    return { ok: false, reason: 'degenerate-mesh', vertexCount, linkCount: 0 };
  }
  if (vertexCount > VELLUM_MESH_MAX_VERTICES) {
    return { ok: false, reason: 'vertex-cap', vertexCount, linkCount: 0 };
  }
  const pos = args.positions;
  const restLen = (a: number, b: number) => Math.hypot(
    pos[b * 3] - pos[a * 3],
    pos[b * 3 + 1] - pos[a * 3 + 1],
    pos[b * 3 + 2] - pos[a * 3 + 2],
  );
  // Unique edges, and for each edge the opposite vertices of
  // the triangles that use it (for bend links).
  const edgeKey = (a: number, b: number) => (a < b ? a * vertexCount + b : b * vertexCount + a);
  const edges = new Map<number, { a: number; b: number; opposite: number[] }>();
  const triCount = Math.floor(args.indices.length / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = args.indices[t * 3];
    const i1 = args.indices[t * 3 + 1];
    const i2 = args.indices[t * 3 + 2];
    if (i0 === i1 || i1 === i2 || i2 === i0) continue;
    if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) continue;
    const corners: Array<[number, number, number]> = [
      [i0, i1, i2],
      [i1, i2, i0],
      [i2, i0, i1],
    ];
    for (const [a, b, opposite] of corners) {
      const key = edgeKey(a, b);
      const existing = edges.get(key);
      if (existing) existing.opposite.push(opposite);
      else edges.set(key, { a: Math.min(a, b), b: Math.max(a, b), opposite: [opposite] });
    }
  }
  const links: VellumMeshLink[] = [];
  for (const edge of edges.values()) {
    links.push({ a: edge.a, b: edge.b, rest: restLen(edge.a, edge.b), bend: 0 });
  }
  const structuralCount = links.length;
  // Bend links: an interior edge (exactly two triangles)
  // joins its two opposite vertices. Boundary edges and
  // non-manifold edges (3+) get no bend link.
  const bendSeen = new Set<number>();
  for (const edge of edges.values()) {
    if (edge.opposite.length !== 2) continue;
    const [p, q] = edge.opposite;
    if (p === q) continue;
    const key = edgeKey(p, q);
    if (bendSeen.has(key)) continue;
    bendSeen.add(key);
    links.push({ a: Math.min(p, q), b: Math.max(p, q), rest: restLen(p, q), bend: 1 });
  }
  const bendCount = links.length - structuralCount;
  if (links.length > VELLUM_MESH_MAX_LINKS) {
    return { ok: false, reason: 'link-cap', vertexCount, linkCount: links.length };
  }
  // Deterministic order: structural first (by a, then b),
  // then bend (by a, then b) — the grid mirror's ownership
  // order analogue.
  links.sort((x, y) => (x.bend - y.bend) || (x.a - y.a) || (x.b - y.b));
  const threshold = args.pinThreshold ?? 0.5;
  const invMass = new Float32Array(vertexCount).fill(1);
  if (args.pinMask) {
    for (let v = 0; v < vertexCount; v++) {
      if ((args.pinMask[v] ?? 0) >= threshold) invMass[v] = 0;
    }
  }
  return { ok: true, vertexCount, links, structuralCount, bendCount, invMass };
}

// ---------------------------------------------------------------------------
// CPU mirror over an arbitrary link table (the grid mirror's
// algorithm, lib/xpbdConstraints.ts stepXpbdClothMirror,
// carried over verbatim in structure: predict, Δλ from the
// snapshot, Jacobi apply, pin fix, velocity reconstruction).
// ---------------------------------------------------------------------------

export interface XpbdMeshMirror {
  pos: Float32Array;
  prev: Float32Array;
  vel: Float32Array;
  rest: Float32Array;
  invMass: Float32Array;
  links: readonly VellumMeshLink[];
}

export function createXpbdMeshMirror(
  rest: Float32Array,
  links: readonly VellumMeshLink[],
  invMass: Float32Array,
): XpbdMeshMirror {
  return {
    pos: new Float32Array(rest),
    prev: new Float32Array(rest),
    vel: new Float32Array(rest.length),
    rest: new Float32Array(rest),
    invMass: new Float32Array(invMass),
    links,
  };
}

/** One frame; returns the largest absolute link strain. */
export function stepXpbdMeshMirror(
  m: XpbdMeshMirror,
  opts: {
    dt: number;
    substeps: number;
    gravity: number;
    compliance: number;
    bendCompliance: number;
    damping?: number;
    relaxation?: number;
  },
): number {
  const sub = Math.max(1, Math.round(opts.substeps));
  const dtS = opts.dt / sub;
  const links = m.links;
  const lambda = new Float64Array(links.length);
  const corr = new Float64Array(m.pos.length);
  const aTilde = xpbdAlphaTilde(opts.compliance, dtS);
  const aTildeBend = xpbdAlphaTilde(opts.bendCompliance, dtS);
  for (let s = 0; s < sub; s++) {
    lambda.fill(0);
    for (let i = 0; i < m.pos.length; i += 3) {
      const w = m.invMass[i / 3];
      m.prev[i] = m.pos[i];
      m.prev[i + 1] = m.pos[i + 1];
      m.prev[i + 2] = m.pos[i + 2];
      if (w > 0) {
        m.vel[i + 1] += opts.gravity * dtS;
        m.pos[i] += m.vel[i] * dtS;
        m.pos[i + 1] += m.vel[i + 1] * dtS;
        m.pos[i + 2] += m.vel[i + 2] * dtS;
      }
    }
    const dl = new Float64Array(links.length);
    for (let li = 0; li < links.length; li++) {
      const { a, b, rest, bend } = links[li];
      const dx = m.pos[b * 3] - m.pos[a * 3];
      const dy = m.pos[b * 3 + 1] - m.pos[a * 3 + 1];
      const dz = m.pos[b * 3 + 2] - m.pos[a * 3 + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-9 || rest < 1e-9) continue;
      const at = bend ? aTildeBend : aTilde;
      dl[li] = xpbdDeltaLambda(d - rest, lambda[li], at, m.invMass[a] + m.invMass[b]);
    }
    corr.fill(0);
    for (let li = 0; li < links.length; li++) {
      const { a, b, rest } = links[li];
      if (dl[li] === 0) continue;
      const dx = m.pos[b * 3] - m.pos[a * 3];
      const dy = m.pos[b * 3 + 1] - m.pos[a * 3 + 1];
      const dz = m.pos[b * 3 + 2] - m.pos[a * 3 + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-9 || rest < 1e-9) continue;
      const ux = dx / d;
      const uy = dy / d;
      const uz = dz / d;
      corr[a * 3] -= dl[li] * m.invMass[a] * ux;
      corr[a * 3 + 1] -= dl[li] * m.invMass[a] * uy;
      corr[a * 3 + 2] -= dl[li] * m.invMass[a] * uz;
      corr[b * 3] += dl[li] * m.invMass[b] * ux;
      corr[b * 3 + 1] += dl[li] * m.invMass[b] * uy;
      corr[b * 3 + 2] += dl[li] * m.invMass[b] * uz;
    }
    const relax = opts.relaxation ?? XPBD_JACOBI_RELAXATION;
    for (let i = 0; i < m.pos.length; i++) m.pos[i] += corr[i] * relax;
    for (let t = 0; t < m.invMass.length; t++) {
      if (m.invMass[t] === 0) {
        m.pos[t * 3] = m.rest[t * 3];
        m.pos[t * 3 + 1] = m.rest[t * 3 + 1];
        m.pos[t * 3 + 2] = m.rest[t * 3 + 2];
      }
    }
    const damp = 1 - Math.max(0, Math.min(0.5, opts.damping ?? 0));
    for (let i = 0; i < m.pos.length; i++) {
      m.vel[i] = ((m.pos[i] - m.prev[i]) / dtS) * damp;
    }
  }
  let maxStrain = 0;
  for (const { a, b, rest } of links) {
    if (rest < 1e-9) continue;
    const d = Math.hypot(
      m.pos[b * 3] - m.pos[a * 3],
      m.pos[b * 3 + 1] - m.pos[a * 3 + 1],
      m.pos[b * 3 + 2] - m.pos[a * 3 + 2],
    );
    maxStrain = Math.max(maxStrain, Math.abs(d - rest) / rest);
  }
  return maxStrain;
}
