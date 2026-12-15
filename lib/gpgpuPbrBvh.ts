// lib/gpgpuPbrBvh.ts
// (24) geometry foundation, product port: a two-level BVH over
// triangle meshes (BLAS) instanced by a TLAS, plus curve
// (capsule segment) primitives as BLAS leaf type 3. The data
// layout is the prototype's texture-resident packing, unchanged:
//   node  = 3 texels: (min.xyz, a) (max.xyz, b) (typ, 0, 0, 0)
//           typ 0 internal (a/b = child node indices),
//           typ 1 triangle leaf (a = first slot, b = count),
//           typ 2 instance leaf in the TLAS (a/b over instances),
//           typ 3 curve leaf (a/b over curve segments).
//   tri   = 3 texels: (v0.xyz, 0) (v1.xyz, 0) (v2.xyz, 0)
//   inst  = 2 texels: (pos.xyz, scale) (cos(rotY), sin(rotY), 0, 0)
//   curve = 2 texels: (p0.xyz, radius) (p1.xyz, strandId)
// Traversal lives in the PT renderer's WGSL (gpgpuPbrRender.ts);
// this module is the CPU builder/packer plus a CPU reference
// traversal used by the unit tests and the verification harness.

export type BvhVec3 = [number, number, number];

export interface BvhItem {
  min: BvhVec3;
  max: BvhVec3;
  cent: BvhVec3;
}

export interface BvhNode {
  mn: BvhVec3;
  mx: BvhVec3;
  a: number;
  b: number;
  typ: number;
}

export interface BvhBuild {
  nodes: BvhNode[];
  /** Item indices in leaf order; packed payloads follow this. */
  order: number[];
}

export const BVH_TEX_W = 4096;
export const BVH_NODES_TEXELS = BVH_TEX_W * 64;
export const BVH_TRIS_TEXELS = BVH_TEX_W * 64;
export const BVH_TOP_TEXELS = BVH_TEX_W * 16;
export const BVH_INST_TEXELS = BVH_TEX_W * 4;
export const BVH_CURVES_TEXELS = BVH_TEX_W * 16;
export const BVH_LEAF_MAX = 4;

/** Median-split builder (the prototype's form, unchanged). */
export function buildBVH(items: BvhItem[], leafMax: number, leafTyp: number): BvhBuild {
  const nodes: BvhNode[] = [];
  const order: number[] = [];
  const idx = items.map((_, i) => i);
  function build(list: number[]): number {
    const my = nodes.length;
    nodes.push(null as unknown as BvhNode);
    const mn: BvhVec3 = [1e30, 1e30, 1e30];
    const mx: BvhVec3 = [-1e30, -1e30, -1e30];
    list.forEach(i => {
      for (let a = 0; a < 3; a++) {
        mn[a] = Math.min(mn[a], items[i].min[a]);
        mx[a] = Math.max(mx[a], items[i].max[a]);
      }
    });
    if (list.length <= leafMax) {
      const start = order.length;
      list.forEach(i => order.push(i));
      nodes[my] = { mn, mx, a: start, b: list.length, typ: leafTyp };
      return my;
    }
    const cmn: BvhVec3 = [1e30, 1e30, 1e30];
    const cmx: BvhVec3 = [-1e30, -1e30, -1e30];
    list.forEach(i => {
      for (let a = 0; a < 3; a++) {
        cmn[a] = Math.min(cmn[a], items[i].cent[a]);
        cmx[a] = Math.max(cmx[a], items[i].cent[a]);
      }
    });
    let axis = 0;
    for (let a = 1; a < 3; a++) if (cmx[a] - cmn[a] > cmx[axis] - cmn[axis]) axis = a;
    const sorted = [...list].sort((p, q) => items[p].cent[axis] - items[q].cent[axis]);
    const mid = sorted.length >> 1;
    const left = build(sorted.slice(0, mid));
    const right = build(sorted.slice(mid));
    nodes[my] = { mn, mx, a: left, b: right, typ: 0 };
    return my;
  }
  if (idx.length > 0) build(idx);
  return { nodes, order };
}

export function packNodes(nodes: BvhNode[], texels: number): Float32Array {
  const data = new Float32Array(texels * 4);
  nodes.forEach((n, i) => {
    data.set([n.mn[0], n.mn[1], n.mn[2], n.a], i * 12);
    data.set([n.mx[0], n.mx[1], n.mx[2], n.b], i * 12 + 4);
    data.set([n.typ, 0, 0, 0], i * 12 + 8);
  });
  return data;
}

export interface PackedBlas {
  nodesData: Float32Array;
  trisData: Float32Array;
  nodeCount: number;
  triCount: number;
  rootMin: BvhVec3;
  rootMax: BvhVec3;
  /** Leaf order: order[slot] = source triangle index. */
  order: number[];
}

/** BLAS over triangles: tris are [v0, v1, v2] vertex triples. */
export function buildBlasFromTriangles(tris: BvhVec3[][]): PackedBlas {
  const items: BvhItem[] = tris.map(tr => {
    const mn = [0, 1, 2].map(a => Math.min(tr[0][a], tr[1][a], tr[2][a])) as BvhVec3;
    const mx = [0, 1, 2].map(a => Math.max(tr[0][a], tr[1][a], tr[2][a])) as BvhVec3;
    const cent = [0, 1, 2].map(a => (tr[0][a] + tr[1][a] + tr[2][a]) / 3) as BvhVec3;
    return { min: mn, max: mx, cent };
  });
  const blas = buildBVH(items, BVH_LEAF_MAX, 1);
  const trisData = new Float32Array(BVH_TRIS_TEXELS * 4);
  blas.order.forEach((ti, slot) => {
    const tr = tris[ti];
    trisData.set([...tr[0], 0], slot * 12);
    trisData.set([...tr[1], 0], slot * 12 + 4);
    trisData.set([...tr[2], 0], slot * 12 + 8);
  });
  const root = blas.nodes[0];
  return {
    nodesData: packNodes(blas.nodes, BVH_NODES_TEXELS),
    trisData,
    nodeCount: blas.nodes.length,
    triCount: tris.length,
    rootMin: root ? root.mn : [0, 0, 0],
    rootMax: root ? root.mx : [0, 0, 0],
    order: blas.order,
  };
}

export interface BvhInstance {
  pos: BvhVec3;
  /** Rotation around Y, radians. */
  rotY: number;
  scale: number;
  /** Phase B unit K: index into the install's material
   *  records, or undefined for the scene material. Packed
   *  into the instance texel's free .z slot (-1 = none). */
  mat?: number;
}

export interface PackedTlas {
  topData: Float32Array;
  instData: Float32Array;
  nodeCount: number;
  instCount: number;
}

/** TLAS over instances of one BLAS (its root AABB is transformed
 *  by each instance's scale / rotY / translation). */
export function buildTlas(instances: BvhInstance[], rootMin: BvhVec3, rootMax: BvhVec3): PackedTlas {
  const items: BvhItem[] = instances.map(inst => {
    const cs = Math.cos(inst.rotY), sn = Math.sin(inst.rotY);
    const mn: BvhVec3 = [1e30, 1e30, 1e30];
    const mx: BvhVec3 = [-1e30, -1e30, -1e30];
    for (const sx of [rootMin[0], rootMax[0]]) for (const sy of [rootMin[1], rootMax[1]]) for (const sz of [rootMin[2], rootMax[2]]) {
      const lx = sx * inst.scale, ly = sy * inst.scale, lz = sz * inst.scale;
      const w: BvhVec3 = [cs * lx + sn * lz + inst.pos[0], ly + inst.pos[1], -sn * lx + cs * lz + inst.pos[2]];
      for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], w[a]); mx[a] = Math.max(mx[a], w[a]); }
    }
    return { min: mn, max: mx, cent: inst.pos };
  });
  const tlas = buildBVH(items, BVH_LEAF_MAX, 2);
  const instData = new Float32Array(BVH_INST_TEXELS * 4);
  tlas.order.forEach((ii, slot) => {
    const inst = instances[ii];
    instData.set([inst.pos[0], inst.pos[1], inst.pos[2], inst.scale], slot * 8);
    instData.set([Math.cos(inst.rotY), Math.sin(inst.rotY), inst.mat ?? -1, 0], slot * 8 + 4);
  });
  return {
    topData: packNodes(tlas.nodes, BVH_TOP_TEXELS),
    instData,
    nodeCount: tlas.nodes.length,
    instCount: instances.length,
  };
}

export interface CurveSegment {
  p0: BvhVec3;
  p1: BvhVec3;
  radius: number;
  strandId: number;
}

export interface PackedCurveBlas {
  nodesData: Float32Array;
  curvesData: Float32Array;
  nodeCount: number;
  segCount: number;
  /** Leaf order: order[slot] = source segment index. */
  order: number[];
}

/** A BLAS whose leaves are curve segments (typ 3). Segment AABBs
 *  are the endpoint bounds fattened by the radius. */
export function buildCurveBlas(segments: CurveSegment[]): PackedCurveBlas {
  const items: BvhItem[] = segments.map(s => {
    const mn = [0, 1, 2].map(a => Math.min(s.p0[a], s.p1[a]) - s.radius) as BvhVec3;
    const mx = [0, 1, 2].map(a => Math.max(s.p0[a], s.p1[a]) + s.radius) as BvhVec3;
    const cent = [0, 1, 2].map(a => (s.p0[a] + s.p1[a]) / 2) as BvhVec3;
    return { min: mn, max: mx, cent };
  });
  const blas = buildBVH(items, BVH_LEAF_MAX, 3);
  const curvesData = new Float32Array(BVH_CURVES_TEXELS * 4);
  blas.order.forEach((si, slot) => {
    const s = segments[si];
    curvesData.set([...s.p0, s.radius], slot * 8);
    curvesData.set([...s.p1, s.strandId], slot * 8 + 4);
  });
  return {
    nodesData: packNodes(blas.nodes, BVH_NODES_TEXELS),
    curvesData,
    nodeCount: blas.nodes.length,
    segCount: segments.length,
    order: blas.order,
  };
}

// ---------- CPU reference traversal (tests / verification) ----

export interface CpuHit {
  t: number;
  prim: number;
  curve: boolean;
  strand: number;
}

function aabbHitCpu(mn: BvhVec3, mx: BvhVec3, ro: BvhVec3, ird: BvhVec3, tMax: number): boolean {
  let tmin = 0, tmax = tMax;
  for (let a = 0; a < 3; a++) {
    const t0 = (mn[a] - ro[a]) * ird[a];
    const t1 = (mx[a] - ro[a]) * ird[a];
    tmin = Math.max(tmin, Math.min(t0, t1));
    tmax = Math.min(tmax, Math.max(t0, t1));
    if (tmax < tmin) return false;
  }
  return true;
}

function triHitCpu(ro: BvhVec3, rd: BvhVec3, v0: BvhVec3, v1: BvhVec3, v2: BvhVec3, tMax: number): number {
  const e1 = v1.map((v, a) => v - v0[a]) as BvhVec3;
  const e2 = v2.map((v, a) => v - v0[a]) as BvhVec3;
  const pv: BvhVec3 = [rd[1] * e2[2] - rd[2] * e2[1], rd[2] * e2[0] - rd[0] * e2[2], rd[0] * e2[1] - rd[1] * e2[0]];
  const det = e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2];
  if (Math.abs(det) < 1e-9) return -1;
  const inv = 1 / det;
  const tv = ro.map((v, a) => v - v0[a]) as BvhVec3;
  const uu = (tv[0] * pv[0] + tv[1] * pv[1] + tv[2] * pv[2]) * inv;
  if (uu < -1e-6 || uu > 1 + 1e-6) return -1;
  const qv: BvhVec3 = [tv[1] * e1[2] - tv[2] * e1[1], tv[2] * e1[0] - tv[0] * e1[2], tv[0] * e1[1] - tv[1] * e1[0]];
  const vv = (rd[0] * qv[0] + rd[1] * qv[1] + rd[2] * qv[2]) * inv;
  if (vv < -1e-6 || uu + vv > 1 + 1e-6) return -1;
  const t = (e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) * inv;
  return t > 0.003 && t < tMax ? t : -1;
}

export function curveHitCpu(ro: BvhVec3, rd: BvhVec3, p0: BvhVec3, p1: BvhVec3, r: number, tMax: number): number {
  const d = p1.map((v, a) => v - p0[a]) as BvhVec3;
  const L = Math.hypot(...d);
  const dh = d.map(v => v / Math.max(L, 1e-6)) as BvhVec3;
  const m = ro.map((v, a) => v - p0[a]) as BvhVec3;
  const rdD = rd[0] * dh[0] + rd[1] * dh[1] + rd[2] * dh[2];
  const mD = m[0] * dh[0] + m[1] * dh[1] + m[2] * dh[2];
  let best = -1;
  const a = (rd[0] * rd[0] + rd[1] * rd[1] + rd[2] * rd[2]) - rdD * rdD;
  const bq = (rd[0] * m[0] + rd[1] * m[1] + rd[2] * m[2]) - rdD * mD;
  const cq = (m[0] * m[0] + m[1] * m[1] + m[2] * m[2]) - mD * mD - r * r;
  if (a > 1e-9) {
    const disc = bq * bq - a * cq;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      for (const sgn of [-1, 1]) {
        const t = (-bq + sgn * sq) / a;
        if (t > 0.003 && t < tMax) {
          const s = mD + t * rdD;
          if (s >= 0 && s <= L && (best < 0 || t < best)) best = t;
        }
      }
    }
  }
  for (const cc of [p0, p1]) {
    const oc = ro.map((v, a) => v - cc[a]) as BvhVec3;
    const aq = rd[0] * rd[0] + rd[1] * rd[1] + rd[2] * rd[2];
    const b2 = oc[0] * rd[0] + oc[1] * rd[1] + oc[2] * rd[2];
    const c2 = oc[0] * oc[0] + oc[1] * oc[1] + oc[2] * oc[2] - r * r;
    const disc = b2 * b2 - aq * c2;
    if (disc >= 0) {
      const t = (-b2 - Math.sqrt(disc)) / aq;
      if (t > 0.003 && t < tMax && (best < 0 || t < best)) best = t;
    }
  }
  return best;
}

/** Reference raycast over a built BLAS (triangles or curves),
 *  reading the same node/order structures the WGSL walks. */
export function raycastBlasCpu(
  build: BvhBuild,
  payload: (slot: number) => { kind: 'tri'; v: BvhVec3[] } | { kind: 'curve'; s: CurveSegment },
  ro: BvhVec3,
  rd: BvhVec3,
): CpuHit | null {
  const ird = rd.map(v => 1 / v) as BvhVec3;
  let best: CpuHit | null = null;
  let bestT = 1e30;
  const stack = [0];
  while (stack.length > 0) {
    const ni = stack.pop() as number;
    const nd = build.nodes[ni];
    if (!nd || !aabbHitCpu(nd.mn, nd.mx, ro, ird, bestT)) continue;
    if (nd.typ === 1 || nd.typ === 3) {
      for (let k = 0; k < nd.b; k++) {
        const slot = nd.a + k;
        const p = payload(slot);
        const t = p.kind === 'tri'
          ? triHitCpu(ro, rd, p.v[0], p.v[1], p.v[2], bestT)
          : curveHitCpu(ro, rd, p.s.p0, p.s.p1, p.s.radius, bestT);
        if (t > 0) {
          bestT = t;
          best = { t, prim: slot, curve: p.kind === 'curve', strand: p.kind === 'curve' ? p.s.strandId : -1 };
        }
      }
    } else {
      stack.push(nd.a, nd.b);
    }
  }
  return best;
}

/** Read nodes back from the packed layout (tests / tooling):
 *  validates that the packed bytes carry the built tree. */
export function unpackNodes(data: Float32Array, count: number): BvhNode[] {
  const nodes: BvhNode[] = [];
  for (let i = 0; i < count; i++) {
    nodes.push({
      mn: [data[i * 12], data[i * 12 + 1], data[i * 12 + 2]],
      mx: [data[i * 12 + 4], data[i * 12 + 5], data[i * 12 + 6]],
      a: Math.round(data[i * 12 + 3]),
      b: Math.round(data[i * 12 + 7]),
      typ: Math.round(data[i * 12 + 8]),
    });
  }
  return nodes;
}

/** Icosphere triangle soup (unit tests / replica verification). */
export function icosphereTris(radius: number, subdiv: number, center: BvhVec3 = [0, 0, 0]): BvhVec3[][] {
  const t = (1 + Math.sqrt(5)) / 2;
  const verts: BvhVec3[] = ([[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]] as BvhVec3[])
    .map(v => { const l = Math.hypot(...v); return [v[0] / l * radius + center[0], v[1] / l * radius + center[1], v[2] / l * radius + center[2]] as BvhVec3; });
  let faces: number[][] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < subdiv; s++) {
    const cache = new Map<string, number>();
    const mid = (a: number, b: number): number => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      const got = cache.get(key);
      if (got !== undefined) return got;
      const va = verts[a], vb = verts[b];
      const m: BvhVec3 = [(va[0] + vb[0]) / 2, (va[1] + vb[1]) / 2, (va[2] + vb[2]) / 2];
      const rel: BvhVec3 = [m[0] - center[0], m[1] - center[1], m[2] - center[2]];
      const l = Math.hypot(...rel);
      verts.push([rel[0] / l * radius + center[0], rel[1] / l * radius + center[1], rel[2] / l * radius + center[2]]);
      cache.set(key, verts.length - 1);
      return verts.length - 1;
    };
    const nf: number[][] = [];
    for (const [a, b, c] of faces) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = nf;
  }
  return faces.map(f => [verts[f[0]], verts[f[1]], verts[f[2]]]);
}
