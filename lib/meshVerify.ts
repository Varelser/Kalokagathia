// Mesh verification (Forma stage 2, milestone M2-0): self-verification
// equipment for generated meshes, independent of any generation system.
//
// Checks (design: forma-integration/phase2-m20-impl-design-20261207.md):
//   - vertex welding (quantised by a tolerance) and the welded counts
//   - manifoldness: per-edge face sharing (boundary edges shared by one
//     face, non-manifold edges shared by three or more)
//   - orientation consistency: directed edges used twice in one direction
//   - connected components, per-component Euler characteristic, and the
//     genus of components that are closed and consistently oriented
//   - signed volume, surface area, and bounding-box dimensions
//   - degenerate faces (collapsed by welding or zero-area) and duplicate
//     faces; degenerate faces are reported and excluded from every
//     aggregate, because their edges and volume terms are meaningless
//
// The input contract is plain arrays (positions, optional indices), so
// any producer that can be flattened to vertices + triangles — the CSG
// operands, OBJ data, GLB extractions — can be verified without this
// module depending on the producer. Malformed input (non-finite
// coordinates, out-of-range indices) throws instead of being silently
// merged, because verification equipment must fail loudly on garbage.

export interface MeshVerifyInput {
  /** Vertex positions, xyz per vertex. */
  positions: ArrayLike<number>;
  /** Triangle indices into `positions`. Null/absent = triangle soup. */
  indices?: ArrayLike<number> | null;
}

export interface MeshVerifyOptions {
  /**
   * Welding tolerance: coordinates are quantised to multiples of this
   * value and vertices sharing a quantum are welded. Default 1e-5.
   * A value <= 0 disables quantisation (exact coordinate equality).
   */
  weldTolerance?: number;
}

export interface MeshVerifyComponent {
  faceCount: number;
  vertexCount: number;
  edgeCount: number;
  eulerCharacteristic: number;
  /** (2 - chi) / 2 when closed and consistently oriented, else null. */
  genus: number | null;
  closed: boolean;
  edgeManifold: boolean;
  consistentlyOriented: boolean;
  signedVolume: number;
}

export interface MeshVerifyReport {
  /** Vertices in the input, before welding. */
  inputVertexCount: number;
  /** Triangles in the input, before degenerate exclusion. */
  inputFaceCount: number;
  /** Vertices after welding. */
  vertexCount: number;
  /** Non-degenerate triangles that took part in the analysis. */
  faceCount: number;
  /** Distinct undirected edges over the analysed faces. */
  edgeCount: number;
  componentCount: number;
  components: MeshVerifyComponent[];
  /** Sum of the per-component Euler characteristics. */
  eulerCharacteristic: number;
  signedVolume: number;
  /** |signedVolume|. */
  volume: number;
  surfaceArea: number;
  bounds: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  } | null;
  /** Edges shared by exactly one analysed face. */
  boundaryEdgeCount: number;
  /** Edges shared by three or more analysed faces. */
  nonManifoldEdgeCount: number;
  /** Directed edges used two or more times in the same direction. */
  orientationConflictCount: number;
  degenerateFaceCount: number;
  duplicateFaceCount: number;
  /** No boundary edges. */
  closed: boolean;
  /** No non-manifold edges. */
  edgeManifold: boolean;
  consistentlyOriented: boolean;
  /** closed && edgeManifold. */
  watertight: boolean;
}

const DEFAULT_WELD_TOLERANCE = 1e-5;

export function verifyMeshGeometry(
  input: MeshVerifyInput,
  options: MeshVerifyOptions = {},
): MeshVerifyReport {
  const { positions } = input;
  if (positions.length % 3 !== 0) {
    throw new TypeError(
      `meshVerify: positions length ${positions.length} is not a multiple of 3`,
    );
  }
  const inputVertexCount = positions.length / 3;
  for (let i = 0; i < positions.length; i += 1) {
    if (!Number.isFinite(positions[i])) {
      throw new TypeError(`meshVerify: non-finite position at index ${i}`);
    }
  }

  // Raw faces (indices into the input vertices).
  const rawFaces: number[] = [];
  if (input.indices != null) {
    if (input.indices.length % 3 !== 0) {
      throw new TypeError(
        `meshVerify: indices length ${input.indices.length} is not a multiple of 3`,
      );
    }
    for (let i = 0; i < input.indices.length; i += 1) {
      const idx = input.indices[i];
      if (!Number.isInteger(idx) || idx < 0 || idx >= inputVertexCount) {
        throw new TypeError(`meshVerify: index ${idx} out of range at ${i}`);
      }
      rawFaces.push(idx);
    }
  } else {
    if (inputVertexCount % 3 !== 0) {
      throw new TypeError(
        'meshVerify: triangle soup needs a vertex count that is a multiple of 3',
      );
    }
    for (let i = 0; i < inputVertexCount; i += 1) rawFaces.push(i);
  }
  const inputFaceCount = rawFaces.length / 3;

  // Welding: quantise coordinates, first occurrence is the representative.
  const tolerance = options.weldTolerance ?? DEFAULT_WELD_TOLERANCE;
  const weldKey = (x: number, y: number, z: number): string => {
    if (tolerance > 0) {
      return `${Math.round(x / tolerance)},${Math.round(y / tolerance)},${Math.round(z / tolerance)}`;
    }
    return `${x},${y},${z}`;
  };
  const weldMap = new Map<string, number>();
  const remap = new Int32Array(inputVertexCount);
  const weldedPositions: number[] = [];
  for (let v = 0; v < inputVertexCount; v += 1) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    const key = weldKey(x, y, z);
    let welded = weldMap.get(key);
    if (welded === undefined) {
      welded = weldedPositions.length / 3;
      weldMap.set(key, welded);
      weldedPositions.push(x, y, z);
    }
    remap[v] = welded;
  }
  const vertexCount = weldedPositions.length / 3;
  const wp = (v: number): [number, number, number] => [
    weldedPositions[v * 3],
    weldedPositions[v * 3 + 1],
    weldedPositions[v * 3 + 2],
  ];

  // Faces over welded vertices, split into analysed and degenerate.
  const faces: [number, number, number][] = [];
  let degenerateFaceCount = 0;
  for (let f = 0; f < inputFaceCount; f += 1) {
    const a = remap[rawFaces[f * 3]];
    const b = remap[rawFaces[f * 3 + 1]];
    const c = remap[rawFaces[f * 3 + 2]];
    if (a === b || b === c || c === a) {
      degenerateFaceCount += 1;
      continue;
    }
    const [ax, ay, az] = wp(a);
    const [bx, by, bz] = wp(b);
    const [cx, cy, cz] = wp(c);
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (nx === 0 && ny === 0 && nz === 0) {
      degenerateFaceCount += 1;
      continue;
    }
    faces.push([a, b, c]);
  }
  const faceCount = faces.length;

  // Duplicate faces (same welded vertex set, any winding).
  const faceKeys = new Set<string>();
  let duplicateFaceCount = 0;
  for (const [a, b, c] of faces) {
    const key = [a, b, c].sort((m, n) => m - n).join(',');
    if (faceKeys.has(key)) duplicateFaceCount += 1;
    else faceKeys.add(key);
  }

  // Connected components: union-find over faces sharing a welded vertex.
  const parent = new Int32Array(faceCount);
  for (let i = 0; i < faceCount; i += 1) parent[i] = i;
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    let cur = i;
    while (parent[cur] !== root) {
      const next = parent[cur];
      parent[cur] = root;
      cur = next;
    }
    return root;
  };
  const firstFaceAtVertex = new Map<number, number>();
  faces.forEach(([a, b, c], f) => {
    for (const v of [a, b, c]) {
      const first = firstFaceAtVertex.get(v);
      if (first === undefined) {
        firstFaceAtVertex.set(v, f);
      } else {
        const rf = find(first);
        const rc = find(f);
        if (rf !== rc) parent[rf] = rc;
      }
    }
  });
  const facesByComponent = new Map<number, number[]>();
  faces.forEach((_, f) => {
    const root = find(f);
    const list = facesByComponent.get(root);
    if (list) list.push(f);
    else facesByComponent.set(root, [f]);
  });

  // Per-component topology and geometry, then totals.
  const components: MeshVerifyComponent[] = [];
  let edgeCount = 0;
  let eulerCharacteristic = 0;
  let boundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let orientationConflictCount = 0;
  let signedVolume = 0;
  let surfaceArea = 0;

  for (const faceIds of facesByComponent.values()) {
    const undirected = new Map<string, number>();
    const directed = new Map<string, number>();
    const vertexSet = new Set<number>();
    let compVolume = 0;
    for (const f of faceIds) {
      const [a, b, c] = faces[f];
      vertexSet.add(a);
      vertexSet.add(b);
      vertexSet.add(c);
      for (const [m, n] of [
        [a, b],
        [b, c],
        [c, a],
      ] as [number, number][]) {
        const ukey = m < n ? `${m}_${n}` : `${n}_${m}`;
        undirected.set(ukey, (undirected.get(ukey) ?? 0) + 1);
        const dkey = `${m}>${n}`;
        directed.set(dkey, (directed.get(dkey) ?? 0) + 1);
      }
      const [ax, ay, az] = wp(a);
      const [bx, by, bz] = wp(b);
      const [cx, cy, cz] = wp(c);
      compVolume +=
        (ax * (by * cz - bz * cy) -
          ay * (bx * cz - bz * cx) +
          az * (bx * cy - by * cx)) /
        6;
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      surfaceArea += 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    }
    let compBoundary = 0;
    let compNonManifold = 0;
    for (const count of undirected.values()) {
      if (count === 1) compBoundary += 1;
      else if (count > 2) compNonManifold += 1;
    }
    let compConflicts = 0;
    for (const count of directed.values()) {
      if (count >= 2) compConflicts += 1;
    }
    const compEdges = undirected.size;
    const compEuler = vertexSet.size - compEdges + faceIds.length;
    const compClosed = compBoundary === 0;
    const compEdgeManifold = compNonManifold === 0;
    const compOriented = compConflicts === 0;
    let genus: number | null = null;
    if (compClosed && compOriented) {
      const g = (2 - compEuler) / 2;
      if (Number.isInteger(g) && g >= 0) genus = g;
    }
    components.push({
      faceCount: faceIds.length,
      vertexCount: vertexSet.size,
      edgeCount: compEdges,
      eulerCharacteristic: compEuler,
      genus,
      closed: compClosed,
      edgeManifold: compEdgeManifold,
      consistentlyOriented: compOriented,
      signedVolume: compVolume,
    });
    edgeCount += compEdges;
    eulerCharacteristic += compEuler;
    boundaryEdgeCount += compBoundary;
    nonManifoldEdgeCount += compNonManifold;
    orientationConflictCount += compConflicts;
    signedVolume += compVolume;
  }
  components.sort((m, n) => n.faceCount - m.faceCount);

  // Bounds over the welded vertices.
  let bounds: MeshVerifyReport['bounds'] = null;
  if (vertexCount > 0) {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < vertexCount; v += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = weldedPositions[v * 3 + axis];
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
    }
    bounds = {
      min,
      max,
      size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    };
  }

  const closed = boundaryEdgeCount === 0 && faceCount > 0;
  const edgeManifold = nonManifoldEdgeCount === 0;
  const consistentlyOriented = orientationConflictCount === 0;

  return {
    inputVertexCount,
    inputFaceCount,
    vertexCount,
    faceCount,
    edgeCount,
    componentCount: components.length,
    components,
    eulerCharacteristic,
    signedVolume,
    volume: Math.abs(signedVolume),
    surfaceArea,
    bounds,
    boundaryEdgeCount,
    nonManifoldEdgeCount,
    orientationConflictCount,
    degenerateFaceCount,
    duplicateFaceCount,
    closed,
    edgeManifold,
    consistentlyOriented,
    watertight: closed && edgeManifold,
  };
}
