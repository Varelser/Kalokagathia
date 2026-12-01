/**
 * Path sweep generator (path bundle, sweep generator).
 *
 * Sweeps the tube section grammar (lib/tubeSectionProfile
 * .ts — the history tube's section) along a curve asset's
 * path and produces a SHAPE ASSET: a welded mesh in the
 * mesh-asset exchange form (OBJ text), so the result is
 * handled exactly like any other shape asset (display,
 * CSG, bake / export targets). Generation is a confirmed
 * operation (bake-like), never a per-frame follow.
 *
 * The section grammar is shared with the history tube:
 * a circular section whose width (N component) and
 * height (B component) scale along the path by the same
 * free-curve profiles (the Smooth Tube width / height
 * profile keys) — a ribbon is the same grammar with the
 * height profile driven toward zero. Ring frames are
 * parallel-transported along the path (no twist pops on
 * curving paths); open ends are uncapped, like the tube.
 */

import { buildTubeSection, clampTubeSectionSides } from './tubeSectionProfile';
import { tubeRibbonScaleAt } from './smoothTubeProfile';
import { normalizeFreeCurvePoints, type FreeCurvePoint } from './freeCurve';
import { curveAssetPaths } from './gpgpuCurveAssets';

type CurveAssetPath = ReturnType<typeof curveAssetPaths>[number];
import { serializeMeshToObjText } from './csgMeshImport';
import type { CsgMeshParse } from './csgMeshOperand';

export interface SweepOptions {
  /** Base radius in world units. */
  radius: number;
  /** Section sides (clamped to the section grammar's range). */
  sides: number;
  /** Width profile over the path parameter (free curve). */
  widthProfile?: readonly FreeCurvePoint[] | null;
  /** Height profile over the path parameter (free curve). */
  heightProfile?: readonly FreeCurvePoint[] | null;
  /** Closed path: the last ring joins back to the first. */
  closed?: boolean;
}

export function clampSweepRadius(v: number): number {
  if (!Number.isFinite(v)) return 0.05;
  return Math.max(0.001, Math.min(2, v));
}

interface Vec3 { x: number; y: number; z: number }

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a.x, a.y, a.z);
  return l > 1e-12 ? { x: a.x / l, y: a.y / l, z: a.z / l } : { x: 0, y: 0, z: 0 };
};

/**
 * Sweep one path (world-space samples, at least 2
 * distinct points). Returns the welded mesh, or null
 * when the path has no extent.
 */
export function buildSweepMesh(
  samples: readonly Vec3[],
  options: SweepOptions,
): CsgMeshParse | null {
  const pts = samples.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
  if (pts.length < 2) return null;
  let extent = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = sub(pts[i], pts[i - 1]);
    extent += Math.hypot(d.x, d.y, d.z);
  }
  if (!(extent > 1e-9)) return null;

  const sides = clampTubeSectionSides(options.sides);
  const section = buildTubeSection('circle', sides, 1);
  const radius = clampSweepRadius(options.radius);
  const closed = options.closed === true;
  const ringCount = pts.length;

  // Tangents (central differences; one-sided at the
  // ends, wrapped when closed).
  const tangents: Vec3[] = [];
  for (let i = 0; i < ringCount; i++) {
    const prev = pts[closed ? (i - 1 + ringCount) % ringCount : Math.max(0, i - 1)];
    const next = pts[closed ? (i + 1) % ringCount : Math.min(ringCount - 1, i + 1)];
    const t = norm(sub(next, prev));
    tangents.push(t.x === 0 && t.y === 0 && t.z === 0 ? (tangents[i - 1] ?? { x: 0, y: 0, z: 1 }) : t);
  }

  // Parallel-transported frames: start from an arbitrary
  // perpendicular, then project the previous normal onto
  // each new tangent plane.
  const normals: Vec3[] = [];
  const binormals: Vec3[] = [];
  {
    const t0 = tangents[0];
    const seed = Math.abs(t0.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    let n = norm(sub(seed, { x: t0.x * dot(seed, t0), y: t0.y * dot(seed, t0), z: t0.z * dot(seed, t0) }));
    if (n.x === 0 && n.y === 0 && n.z === 0) n = { x: 1, y: 0, z: 0 };
    for (let i = 0; i < ringCount; i++) {
      const t = tangents[i];
      if (i > 0) {
        const projected = sub(n, { x: t.x * dot(n, t), y: t.y * dot(n, t), z: t.z * dot(n, t) });
        const pn = norm(projected);
        if (pn.x !== 0 || pn.y !== 0 || pn.z !== 0) n = pn;
      }
      normals.push(n);
      binormals.push(norm(cross(t, n)));
    }
  }

  const positions = new Float32Array(ringCount * sides * 3);
  for (let i = 0; i < ringCount; i++) {
    const t = ringCount <= 1 ? 1 : closed ? i / ringCount : i / (ringCount - 1);
    const widthScale = tubeRibbonScaleAt(options.widthProfile, t);
    const heightScale = tubeRibbonScaleAt(options.heightProfile, t);
    const c = pts[i];
    const n = normals[i];
    const b = binormals[i];
    for (let s = 0; s < sides; s++) {
      const sv = section[s];
      const cos = sv.nx * sv.scale * radius * widthScale;
      const sin = sv.ny * sv.scale * radius * heightScale;
      const vi = (i * sides + s) * 3;
      positions[vi] = c.x + n.x * cos + b.x * sin;
      positions[vi + 1] = c.y + n.y * cos + b.y * sin;
      positions[vi + 2] = c.z + n.z * cos + b.z * sin;
    }
  }

  const quadCount = (closed ? ringCount : ringCount - 1) * sides;
  const indices = new Uint32Array(quadCount * 6);
  let w = 0;
  const ringPairs = closed ? ringCount : ringCount - 1;
  for (let i = 0; i < ringPairs; i++) {
    const i2 = (i + 1) % ringCount;
    for (let s = 0; s < sides; s++) {
      const s2 = (s + 1) % sides;
      const a = i * sides + s;
      const bIdx = i * sides + s2;
      const cIdx = i2 * sides + s;
      const d = i2 * sides + s2;
      indices[w++] = a; indices[w++] = cIdx; indices[w++] = bIdx;
      indices[w++] = bIdx; indices[w++] = cIdx; indices[w++] = d;
    }
  }

  return {
    positions,
    indices,
    vertexCount: ringCount * sides,
    triangleCount: quadCount * 2,
  };
}

export interface SweepBuildResult {
  objText: string;
  curveCount: number;
  vertexCount: number;
  triangleCount: number;
}

/**
 * Generate the sweep for every curve in the curve-asset
 * document and merge them into one OBJ text (the mesh
 * asset exchange form). Path points are scaled by
 * `scale` (the path-space convention: samples × the
 * cloud radius). Returns null when no curve sweeps.
 */
export function buildSweepObjFromCurveAssets(
  data: string | null | undefined,
  scale: number,
  options: SweepOptions & {
    widthProfileFlat?: readonly number[] | null;
    heightProfileFlat?: readonly number[] | null;
  },
): SweepBuildResult | null {
  const paths: CurveAssetPath[] = curveAssetPaths(data);
  if (paths.length === 0) return null;
  const widthProfile = options.widthProfileFlat
    ? normalizeFreeCurvePoints(options.widthProfileFlat)
    : options.widthProfile ?? null;
  const heightProfile = options.heightProfileFlat
    ? normalizeFreeCurvePoints(options.heightProfileFlat)
    : options.heightProfile ?? null;
  const meshes: CsgMeshParse[] = [];
  for (const path of paths) {
    const world = path.points.map((p) => ({ x: p.x * scale, y: p.y * scale, z: p.z * scale }));
    const mesh = buildSweepMesh(world, {
      radius: options.radius,
      sides: options.sides,
      widthProfile,
      heightProfile,
      closed: path.closed,
    });
    if (mesh) meshes.push(mesh);
  }
  if (meshes.length === 0) return null;
  let vertexTotal = 0;
  let triangleTotal = 0;
  for (const m of meshes) { vertexTotal += m.vertexCount; triangleTotal += m.triangleCount; }
  const positions = new Float32Array(vertexTotal * 3);
  const indices = new Uint32Array(triangleTotal * 3);
  let vOff = 0;
  let iOff = 0;
  for (const m of meshes) {
    positions.set(m.positions, vOff * 3);
    for (let i = 0; i < m.indices.length; i++) indices[iOff + i] = m.indices[i] + vOff;
    vOff += m.vertexCount;
    iOff += m.indices.length;
  }
  const merged: CsgMeshParse = {
    positions, indices, vertexCount: vertexTotal, triangleCount: triangleTotal,
  };
  return {
    objText: serializeMeshToObjText(merged),
    curveCount: meshes.length,
    vertexCount: vertexTotal,
    triangleCount: triangleTotal,
  };
}
