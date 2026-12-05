/**
 * Freestyle edges (render family): the classic three-class
 * line set of a mesh — silhouette, crease and border —
 * extracted as a pure function and sampled into the point
 * cloud the morph target consumes. This is the freestyle
 * rendering idea (the line-drawing style known from
 * Blender's Freestyle) expressed in this product's own
 * medium: the lines become particles through the existing
 * bake, so they inherit every downstream stage unchanged.
 *
 * The extraction itself is a closed-form classification
 * of the mesh's undirected edges:
 *
 *   border     — an edge touched by exactly one face, or
 *                a non-manifold seam (three or more faces)
 *   crease     — the dihedral angle between the two
 *                adjacent face normals meets the threshold
 *   silhouette — the two adjacent faces disagree on
 *                facing the reference viewpoint (one
 *                front, one back)
 *
 * The classes are flags, not a partition: a crease can
 * also be a silhouette. The silhouette is fixed at bake
 * time against a standard viewpoint in normalised space
 * — it does not follow the camera (the same determinism
 * discipline as every other bake in this product).
 *
 * The point cloud follows the OBJ morph's discipline:
 * the mesh is normalised by its bounding-box centre and
 * bounding-sphere radius (radius 1), and the included
 * edges are sampled deterministically by arc length —
 * no RNG, so the same source and options always bake the
 * same cloud.
 */
import type { ParticleConfig } from '../types/config';
import { OBJ_MORPH_SAMPLE_COUNT, parseObjGeometry } from './objMorph';

/** Standard viewpoint in normalised space: the silhouette
 *  is judged against this direction at bake time. */
export const FREESTYLE_REFERENCE_VIEWPOINT: readonly [number, number, number] = [2.4, 1.5, 2.4];

/** Points in a freestyle cloud (the OBJ morph's count). */
export const FREESTYLE_SAMPLE_COUNT = OBJ_MORPH_SAMPLE_COUNT;

export interface FreestyleEdgeOptions {
  /** Dihedral threshold for a crease, degrees, [0, 180]. */
  creaseAngleDeg: number;
  silhouette: boolean;
  crease: boolean;
  border: boolean;
  /** Silhouette viewpoint (normalised space). */
  viewpoint?: readonly [number, number, number];
}

export interface FreestyleEdge {
  /** Endpoint vertex indices into the source positions. */
  a: number;
  b: number;
  border: boolean;
  crease: boolean;
  silhouette: boolean;
}

const DEFAULT_FREESTYLE_EDGE_OPTIONS: FreestyleEdgeOptions = {
  creaseAngleDeg: 35,
  silhouette: true,
  crease: true,
  border: true,
};

export function resolveFreestyleEdgeOptions(
  options?: Partial<FreestyleEdgeOptions> | null,
): FreestyleEdgeOptions {
  const angle = Number(options?.creaseAngleDeg);
  return {
    creaseAngleDeg: Number.isFinite(angle) ? Math.min(180, Math.max(0, angle)) : DEFAULT_FREESTYLE_EDGE_OPTIONS.creaseAngleDeg,
    silhouette: options?.silhouette !== false,
    crease: options?.crease !== false,
    border: options?.border !== false,
    viewpoint: options?.viewpoint,
  };
}

type Vec3 = [number, number, number];

const sub = (a: readonly [number, number, number], b: readonly [number, number, number]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

/**
 * Classify the undirected edges of an indexed mesh.
 * positions are flat xyz triples, indices flat triangle
 * triples. Degenerate faces (zero area) contribute no
 * adjacency. The result is in first-seen edge order and
 * carries every edge that has at least one class flag —
 * an edge with no class is omitted.
 */
export function extractFreestyleEdges(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  options?: Partial<FreestyleEdgeOptions> | null,
): FreestyleEdge[] {
  const opts = resolveFreestyleEdgeOptions(options);
  const viewpoint = opts.viewpoint ?? FREESTYLE_REFERENCE_VIEWPOINT;
  const vertexCount = Math.floor(positions.length / 3);
  const vertex = (i: number): Vec3 => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];

  // Per-face normals (unnormalised; only direction and
  // relative sign are used).
  const faceCount = Math.floor(indices.length / 3);
  const faceNormals: (Vec3 | null)[] = Array.from({ length: faceCount }, () => null);
  for (let f = 0; f < faceCount; f++) {
    const a = vertex(indices[f * 3]);
    const b = vertex(indices[f * 3 + 1]);
    const c = vertex(indices[f * 3 + 2]);
    const n = cross(sub(b, a), sub(c, a));
    faceNormals[f] = length(n) > 0 ? n : null;
  }

  // Undirected edge -> adjacent face list.
  const edgeFaces = new Map<string, { a: number; b: number; faces: number[] }>();
  const addEdge = (a: number, b: number, f: number) => {
    if (a === b || a >= vertexCount || b >= vertexCount) return;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `${lo}_${hi}`;
    let rec = edgeFaces.get(key);
    if (!rec) {
      rec = { a: lo, b: hi, faces: [] };
      edgeFaces.set(key, rec);
    }
    rec.faces.push(f);
  };
  for (let f = 0; f < faceCount; f++) {
    if (!faceNormals[f]) continue;
    addEdge(indices[f * 3], indices[f * 3 + 1], f);
    addEdge(indices[f * 3 + 1], indices[f * 3 + 2], f);
    addEdge(indices[f * 3 + 2], indices[f * 3], f);
  }

  const thresholdRad = (opts.creaseAngleDeg * Math.PI) / 180;
  const edges: FreestyleEdge[] = [];
  for (const rec of edgeFaces.values()) {
    let border = false;
    let crease = false;
    let silhouette = false;
    if (rec.faces.length !== 2) {
      // One adjacent face = the mesh boundary; three or
      // more = a non-manifold seam. Both are border class.
      border = true;
    } else {
      const n1 = faceNormals[rec.faces[0]] as Vec3;
      const n2 = faceNormals[rec.faces[1]] as Vec3;
      const cos = dot(n1, n2) / (length(n1) * length(n2));
      const angle = Math.acos(Math.min(1, Math.max(-1, cos)));
      crease = angle >= thresholdRad;
      const pa = vertex(rec.a);
      const pb = vertex(rec.b);
      const mid: Vec3 = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2];
      const toView = sub(viewpoint, mid);
      silhouette = dot(n1, toView) * dot(n2, toView) < 0;
    }
    if (border || crease || silhouette) {
      edges.push({ a: rec.a, b: rec.b, border, crease, silhouette });
    }
  }
  return edges;
}

/**
 * The morph point cloud for a freestyle target: parse the
 * OBJ source, normalise it (bounding-box centre,
 * bounding-sphere radius 1 — the OBJ morph's form),
 * extract the edges of the included classes and sample
 * them deterministically by arc length. Null when the
 * source carries no usable geometry, no class is enabled,
 * or no edge of an included class exists.
 */
export function buildFreestylePointCloud(
  objText: string,
  options?: Partial<FreestyleEdgeOptions> | null,
  sampleCount: number = FREESTYLE_SAMPLE_COUNT,
): Float32Array | null {
  const opts = resolveFreestyleEdgeOptions(options);
  if (!opts.silhouette && !opts.crease && !opts.border) return null;
  const geometry = parseObjGeometry(objText);
  if (!geometry) return null;
  const { vertices, triangles, vertexCount } = geometry;

  // Normalisation: bounding-box centre, bounding-sphere
  // radius 1 (the OBJ morph's form — not the centroid).
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  for (let i = 0; i < vertexCount; i++) {
    const x = vertices[i * 3]; const y = vertices[i * 3 + 1]; const z = vertices[i * 3 + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  let radius = 0;
  for (let i = 0; i < vertexCount; i++) {
    const dx = vertices[i * 3] - cx;
    const dy = vertices[i * 3 + 1] - cy;
    const dz = vertices[i * 3 + 2] - cz;
    const d = Math.hypot(dx, dy, dz);
    if (d > radius) radius = d;
  }
  if (!(radius > 0)) return null;
  const normalised = new Float32Array(vertices.length);
  for (let i = 0; i < vertexCount; i++) {
    normalised[i * 3] = (vertices[i * 3] - cx) / radius;
    normalised[i * 3 + 1] = (vertices[i * 3 + 1] - cy) / radius;
    normalised[i * 3 + 2] = (vertices[i * 3 + 2] - cz) / radius;
  }

  const edges = extractFreestyleEdges(normalised, triangles, opts)
    .filter((e) => (e.border && opts.border) || (e.crease && opts.crease) || (e.silhouette && opts.silhouette));
  if (edges.length === 0) return null;

  const segments = edges.map((e) => {
    const ax = normalised[e.a * 3]; const ay = normalised[e.a * 3 + 1]; const az = normalised[e.a * 3 + 2];
    const bx = normalised[e.b * 3]; const by = normalised[e.b * 3 + 1]; const bz = normalised[e.b * 3 + 2];
    return { ax, ay, az, bx, by, bz, len: Math.hypot(bx - ax, by - ay, bz - az) };
  }).filter((s) => s.len > 0);
  const totalLength = segments.reduce((sum, s) => sum + s.len, 0);
  if (!(totalLength > 0)) return null;

  const count = Math.max(1, Math.floor(sampleCount));
  const points = new Float32Array(count * 3);
  // Deterministic arc-length sampling: sample s takes the
  // position at arc length (s + 0.5) * total / count,
  // walking the segments in extraction order. No RNG.
  let segIndex = 0;
  let segStart = 0;
  for (let s = 0; s < count; s++) {
    const target = ((s + 0.5) * totalLength) / count;
    while (segIndex < segments.length - 1 && segStart + segments[segIndex].len < target) {
      segStart += segments[segIndex].len;
      segIndex += 1;
    }
    const seg = segments[segIndex];
    const t = Math.min(1, Math.max(0, (target - segStart) / seg.len));
    points[s * 3] = seg.ax + (seg.bx - seg.ax) * t;
    points[s * 3 + 1] = seg.ay + (seg.by - seg.ay) * t;
    points[s * 3 + 2] = seg.az + (seg.bz - seg.az) * t;
  }
  return points;
}

/** The extraction options the config's four freestyle
 *  keys describe. */
export function freestyleOptionsFromConfig(
  config: Pick<ParticleConfig,
    | 'gpgpuFreestyleCreaseAngle' | 'gpgpuFreestyleSilhouette'
    | 'gpgpuFreestyleCrease' | 'gpgpuFreestyleBorder'>,
): FreestyleEdgeOptions {
  return resolveFreestyleEdgeOptions({
    creaseAngleDeg: config.gpgpuFreestyleCreaseAngle,
    silhouette: config.gpgpuFreestyleSilhouette,
    crease: config.gpgpuFreestyleCrease,
    border: config.gpgpuFreestyleBorder,
  });
}

/** The bake-side option: the freestyle point cloud for
 *  the current config, assembled only when the morph
 *  target IS freestyle (every other target gets null, so
 *  their bakes stay untouched). The mesh source is shared
 *  with the OBJ target (gpgpuMorphObjSource). */
export function buildFreestylePointsOption(
  config: Pick<ParticleConfig,
    | 'gpgpuMorphTarget' | 'gpgpuMorphObjSource'
    | 'gpgpuFreestyleCreaseAngle' | 'gpgpuFreestyleSilhouette'
    | 'gpgpuFreestyleCrease' | 'gpgpuFreestyleBorder'>,
): Float32Array | null {
  if (config.gpgpuMorphTarget !== 'freestyle') return null;
  return buildFreestylePointCloud(config.gpgpuMorphObjSource, freestyleOptionsFromConfig(config));
}
