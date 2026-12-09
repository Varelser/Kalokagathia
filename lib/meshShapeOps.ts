// Mesh shape operations (Forma stage 2, milestone M2-3): own
// generation of the cross-section operations — sweeps, lofts
// and constructive through-holes — independent of any external
// geometry library.
//
// Design: forma-integration/phase2-m23-impl-design-20261208.md
//
// The operations sit beside the M2-1 generator (lib/meshGenerate
// .ts): profiles are resolved by the same code path as the
// existing extrusion (lib/csgExtrude.ts), so a profile spec means
// the same outline here as there, and the output is the same
// { positions, indices } shape (CsgMeshData), ready for the
// M2-2 connection (lib/meshGenerateConnect.ts) and the existing
// consumption routes.
//
// Relations to the existing look-alikes (design section 2):
//   - The shape-authoring loft operand (lib/gpgpuShapeAuthoring
//     .ts buildLoftMesh) is an authored-entity form: it resamples
//     every outline to a shared point count and caps with
//     centroid fans. This module's loft is the generation-side
//     part: exact vertex correspondence (a count mismatch
//     throws), ear-clipped caps (concave profiles included) and
//     a per-section centre offset.
//   - Hole drilling here is constructive, not a boolean: the
//     through-hole is carried by the profile of a holed
//     extrusion. Drilling an arbitrary host stays with the
//     existing CSG difference route (and M2-6 later).
//
// Conventions:
//   - Z is the extrusion / loft axis, as in the M2-1 generator.
//   - Every solid is wound outward (positive signed volume
//     under lib/meshVerify).
//   - Malformed input throws instead of silently producing a
//     broken solid, the same fail-loud discipline as the
//     verification equipment (lib/meshVerify.ts).

import type {
  CsgExtrudeProfileKind,
  CsgMeshData,
} from './csgCore';
import {
  resolveExtrudePolygons,
  validateExtrudePolygons,
  type ExtrudePolygon,
} from './csgExtrude';

/** The profile fields shared by every operation in this
 *  module. Their meaning is exactly the extrusion's
 *  (lib/csgCore.ts CsgExtrudeSpec): the profile kind, the
 *  square edge / circle diameter / polygon circumdiameter, the
 *  circle segments / polygon sides, and the free-form polygons
 *  for the 'custom' kind. */
export interface MeshProfileFields {
  profile: CsgExtrudeProfileKind;
  size: number;
  segments: number;
  customPolygons?: readonly (readonly (readonly [number, number])[])[];
}

/** A sweep: one profile carried along a 3D polyline path. The
 *  profile sits in the plane perpendicular to the path tangent
 *  at every path point (station), transported without added
 *  twist (parallel-transport frames). An open path is capped
 *  at both ends; a closed path is joined seamlessly (the frame
 *  mismatch after one loop is distributed over the stations)
 *  and has no caps. */
export interface MeshSweepSpec extends MeshProfileFields {
  /** Path points (stations), in travel order. */
  path: readonly (readonly [number, number, number])[];
  /** Join the last station back to the first. Needs >= 3
   *  points. Default false. */
  closedPath?: boolean;
  /** World offset applied after construction. */
  offset: readonly [number, number, number];
}

/** One loft section: a profile placed at height z, with its
 *  own centre offset in the section plane, rotation about the
 *  loft axis and uniform scale (must be positive). Sections
 *  are authored in strictly ascending z. */
export interface MeshLoftSection extends MeshProfileFields {
  center: readonly [number, number];
  z: number;
  rotationDegrees: number;
  scale: number;
}

/** A loft: sections connected in order by quad strips, capped
 *  at both ends. Correspondence between sections is exact —
 *  every section must resolve to the same polygon structure
 *  (same polygon count, same vertex count per polygon). */
export interface MeshLoftSpec {
  sections: readonly MeshLoftSection[];
  /** World offset applied after construction. */
  offset: readonly [number, number, number];
}

/** One circular through-hole of a holed extrusion, in profile
 *  coordinates. The hole runs the full height (through). */
export interface MeshHoleSpec {
  center: readonly [number, number];
  radius: number;
  /** Polygon segments of the hole's circle (clamped like the
   *  circle profile: 8..256). */
  segments: number;
}

/** A holed extrusion ("hole drilling"): an extrusion profile
 *  with circular through-holes, built constructively — no
 *  boolean is involved. The caps are triangulated as polygons
 *  with holes, so the solid's genus equals its hole count.
 *  Twist / scaleTop are not part of this operation (the caps
 *  stay planar); the profile fields and height mean exactly
 *  what they mean for the plain extrusion. */
export interface MeshHoledExtrudeSpec extends MeshProfileFields {
  height: number;
  holes: readonly MeshHoleSpec[];
  /** World offset applied after construction. */
  offset: readonly [number, number, number];
}

// --- Small builder -----------------------------------------------------------

class MeshBuilder {
  positions: number[] = [];
  indices: number[] = [];

  addVertex(x: number, y: number, z: number): number {
    this.positions.push(x, y, z);
    return this.positions.length / 3 - 1;
  }

  addTri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  build(): CsgMeshData {
    return {
      positions: new Float32Array(this.positions),
      indices: new Uint32Array(this.indices),
    };
  }
}

function applyOffset(
  mesh: CsgMeshData,
  offset: readonly [number, number, number],
): CsgMeshData {
  const [ox, oy, oz] = offset;
  if (ox === 0 && oy === 0 && oz === 0) return mesh;
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    positions[i] = mesh.positions[i] + ox;
    positions[i + 1] = mesh.positions[i + 1] + oy;
    positions[i + 2] = mesh.positions[i + 2] + oz;
  }
  return { positions, indices: mesh.indices };
}

function requireFinite(name: string, value: number): void {
  if (!Number.isFinite(value)) {
    throw new TypeError(`meshShapeOps: ${name} must be finite, got ${value}`);
  }
}

// --- 2D helpers ----------------------------------------------------------------

type Point2 = readonly [number, number];

function signedArea2D(poly: readonly Point2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

function cross2D(a: Point2, b: Point2, c: Point2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/** Ear-clipping triangulation of a simple CCW polygon. Returns
 *  index triples into the polygon. Collinear vertices are
 *  clipped without emitting a (degenerate) triangle. (The same
 *  construction as the M2-1 generator's cap triangulation.) */
function triangulatePolygon(
  poly: readonly Point2[],
): [number, number, number][] {
  const n = poly.length;
  const idx: number[] = poly.map((_, i) => i);
  const tris: [number, number, number][] = [];
  const pointInTri = (p: number, a: number, b: number, c: number): boolean => {
    const d1 = cross2D(poly[a], poly[b], poly[p]);
    const d2 = cross2D(poly[b], poly[c], poly[p]);
    const d3 = cross2D(poly[c], poly[a], poly[p]);
    const neg = d1 < -1e-15 || d2 < -1e-15 || d3 < -1e-15;
    const pos = d1 > 1e-15 || d2 > 1e-15 || d3 > 1e-15;
    return !(neg && pos);
  };
  let guard = 0;
  while (idx.length > 3) {
    guard += 1;
    if (guard > n * n + 16) {
      throw new Error('meshShapeOps: polygon triangulation did not converge');
    }
    let clipped = false;
    for (let i = 0; i < idx.length; i += 1) {
      const prev = idx[(i + idx.length - 1) % idx.length];
      const cur = idx[i];
      const next = idx[(i + 1) % idx.length];
      const area2 = cross2D(poly[prev], poly[cur], poly[next]);
      if (area2 < -1e-15) continue; // reflex vertex: not an ear
      if (area2 <= 1e-15) {
        // Collinear: drop the vertex, emit nothing.
        idx.splice(i, 1);
        clipped = true;
        break;
      }
      let ear = true;
      for (const other of idx) {
        if (other === prev || other === cur || other === next) continue;
        if (pointInTri(other, prev, cur, next)) {
          ear = false;
          break;
        }
      }
      if (!ear) continue;
      tris.push([prev, cur, next]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      throw new Error('meshShapeOps: polygon triangulation found no ear');
    }
  }
  tris.push([idx[0], idx[1], idx[2]]);
  return tris;
}

/** Resolve a profile spec to validated CCW polygons, exactly
 *  the extrusion's resolution: input the shared pre-check
 *  rejects is rejected here with the same reason. */
function resolveProfilePolygons(
  fields: MeshProfileFields,
  what: string,
): Point2[][] {
  requireFinite(`${what} size`, fields.size);
  const polygons = resolveExtrudePolygons({
    profile: fields.profile,
    size: fields.size,
    segments: fields.segments,
    height: 1,
    divisions: 0,
    twistDegrees: 0,
    scaleTop: 1,
    customPolygons: fields.customPolygons,
    offset: [0, 0, 0],
  });
  const check = validateExtrudePolygons(polygons as ExtrudePolygon[]);
  if (!check.ok) {
    throw new Error(`meshShapeOps: ${check.reason}`);
  }
  if (polygons.length === 0) {
    throw new Error(`meshShapeOps: ${what} profile resolves to no polygons`);
  }
  return polygons.map((poly) =>
    signedArea2D(poly) < 0 ? [...poly].reverse() : [...poly],
  );
}

/** Side walls between two rings of the same loop, in the
 *  extrusion's diagonal choice. `bot` is the earlier ring
 *  (lower z / earlier station), `top` the later one; the loop
 *  order decides which side the faces point to (CCW loop =
 *  outward, CW loop = inward). */
function addWallStrip(
  builder: MeshBuilder,
  bot: readonly number[],
  top: readonly number[],
): void {
  const n = bot.length;
  for (let i = 0; i < n; i += 1) {
    const i2 = (i + 1) % n;
    builder.addTri(bot[i], bot[i2], top[i]);
    builder.addTri(bot[i2], top[i2], top[i]);
  }
}

/** End caps from a shared triangulation: `first` is the ring
 *  at the start (bottom / first station — reversed winding),
 *  `last` the ring at the end (as-is). */
function addCaps(
  builder: MeshBuilder,
  tris: readonly [number, number, number][],
  first: readonly number[],
  last: readonly number[],
): void {
  for (const [a, b, c] of tris) {
    builder.addTri(last[a], last[b], last[c]);
    builder.addTri(first[a], first[c], first[b]);
  }
}

// --- Sweep ---------------------------------------------------------------------

type Vec3 = readonly [number, number, number];

function sub3(a: Vec3, b: Vec3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function norm3(v: Vec3): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / len, v[1] / len, v[2] / len];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/** A right-handed frame at a path station: the profile's x
 *  runs along `normal`, its y along `binormal`, and
 *  normal x binormal = tangent. */
interface SweepFrame {
  normal: [number, number, number];
  binormal: [number, number, number];
}

/** The frame whose normal is the coordinate axis least aligned
 *  with the tangent, orthogonalised. Deterministic. */
function seedFrame(tangent: Vec3): SweepFrame {
  const axes: Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  let axis = axes[0];
  let best = Math.abs(dot3(tangent, axis));
  for (let i = 1; i < 3; i += 1) {
    const d = Math.abs(dot3(tangent, axes[i]));
    if (d < best) {
      best = d;
      axis = axes[i];
    }
  }
  const d = dot3(tangent, axis);
  const normal = norm3([
    axis[0] - tangent[0] * d,
    axis[1] - tangent[1] * d,
    axis[2] - tangent[2] * d,
  ]);
  return { normal, binormal: cross3(tangent, normal) };
}

/** Carry a frame's normal onto a new tangent by projection
 *  (parallel transport over one step). Falls back to a seeded
 *  frame when the projection degenerates. */
function transportNormal(normal: Vec3, tangent: Vec3): [number, number, number] {
  const d = dot3(normal, tangent);
  const raw: [number, number, number] = [
    normal[0] - tangent[0] * d,
    normal[1] - tangent[1] * d,
    normal[2] - tangent[2] * d,
  ];
  if (Math.hypot(raw[0], raw[1], raw[2]) < 1e-9) {
    return seedFrame(tangent).normal;
  }
  return norm3(raw);
}

export function generateSweepMesh(spec: MeshSweepSpec): CsgMeshData {
  const polygons = resolveProfilePolygons(spec, 'sweep');
  const { path } = spec;
  const closed = spec.closedPath === true;
  if (closed && path.length < 3) {
    throw new TypeError(
      `meshShapeOps: a closed sweep path needs at least 3 points, got ${path.length}`,
    );
  }
  if (!closed && path.length < 2) {
    throw new TypeError(
      `meshShapeOps: a sweep path needs at least 2 points, got ${path.length}`,
    );
  }
  const n = path.length;
  for (let i = 0; i < n; i += 1) {
    const p = path[i];
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw new TypeError(`meshShapeOps: sweep path point ${i} is not finite`);
    }
    const q = path[(i + 1) % n];
    if (!closed && i === n - 1) break;
    if (p[0] === q[0] && p[1] === q[1] && p[2] === q[2]) {
      throw new TypeError(
        `meshShapeOps: sweep path has a zero-length segment at point ${i}`,
      );
    }
  }
  // Tangents: segment directions, averaged at interior stations.
  const segDir = (i: number): [number, number, number] =>
    norm3(sub3(path[(i + 1) % n], path[i]));
  const tangents: [number, number, number][] = [];
  for (let i = 0; i < n; i += 1) {
    if (!closed && i === 0) {
      tangents.push(segDir(0));
    } else if (!closed && i === n - 1) {
      tangents.push(segDir(n - 2));
    } else {
      const a = segDir((i - 1 + n) % n);
      const b = segDir(i);
      const sum: [number, number, number] = [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
      if (Math.hypot(sum[0], sum[1], sum[2]) < 1e-9) {
        throw new TypeError(
          `meshShapeOps: sweep path reverses direction at point ${i}`,
        );
      }
      tangents.push(norm3(sum));
    }
  }
  // Frames by parallel transport from a seeded first frame.
  const frames: SweepFrame[] = [seedFrame(tangents[0])];
  for (let i = 1; i < n; i += 1) {
    const normal = transportNormal(frames[i - 1].normal, tangents[i]);
    frames.push({ normal, binormal: cross3(tangents[i], normal) });
  }
  if (closed) {
    // Distribute the closure mismatch evenly: transport the
    // last frame's normal back onto the first tangent and
    // measure the signed angle to the first frame's normal.
    const endNormal = transportNormal(frames[n - 1].normal, tangents[0]);
    const start = frames[0].normal;
    const mismatch = Math.atan2(
      dot3(cross3(endNormal, start), tangents[0]),
      dot3(endNormal, start),
    );
    for (let i = 1; i < n; i += 1) {
      const phi = (-mismatch * i) / n;
      const cos = Math.cos(phi);
      const sin = Math.sin(phi);
      const [nx, ny, nz] = frames[i].normal;
      const [bx, by, bz] = frames[i].binormal;
      frames[i] = {
        normal: [
          nx * cos + bx * sin,
          ny * cos + by * sin,
          nz * cos + bz * sin,
        ],
        binormal: [
          bx * cos - nx * sin,
          by * cos - ny * sin,
          bz * cos - nz * sin,
        ],
      };
    }
  }
  const builder = new MeshBuilder();
  for (const poly of polygons) {
    const rings: number[][] = [];
    for (let i = 0; i < n; i += 1) {
      const c = path[i];
      const { normal, binormal } = frames[i];
      const ring: number[] = [];
      for (const [px, py] of poly) {
        ring.push(
          builder.addVertex(
            c[0] + px * normal[0] + py * binormal[0],
            c[1] + px * normal[1] + py * binormal[1],
            c[2] + px * normal[2] + py * binormal[2],
          ),
        );
      }
      rings.push(ring);
    }
    const stripCount = closed ? n : n - 1;
    for (let i = 0; i < stripCount; i += 1) {
      addWallStrip(builder, rings[i], rings[(i + 1) % n]);
    }
    if (!closed) {
      addCaps(builder, triangulatePolygon(poly), rings[0], rings[n - 1]);
    }
  }
  return applyOffset(builder.build(), spec.offset);
}

// --- Loft ------------------------------------------------------------------------

export function generateLoftMesh(spec: MeshLoftSpec): CsgMeshData {
  const { sections } = spec;
  if (sections.length < 2) {
    throw new TypeError(
      `meshShapeOps: a loft needs at least 2 sections, got ${sections.length}`,
    );
  }
  const resolved: Point2[][][] = [];
  let signature: string | null = null;
  for (let s = 0; s < sections.length; s += 1) {
    const section = sections[s];
    requireFinite(`loft section ${s} z`, section.z);
    requireFinite(`loft section ${s} rotationDegrees`, section.rotationDegrees);
    requireFinite(`loft section ${s} scale`, section.scale);
    if (!Number.isFinite(section.center[0]) || !Number.isFinite(section.center[1])) {
      throw new TypeError(`meshShapeOps: loft section ${s} centre is not finite`);
    }
    if (section.scale <= 0) {
      throw new TypeError(
        `meshShapeOps: loft section ${s} scale must be positive, got ${section.scale}`,
      );
    }
    if (s > 0 && !(section.z > sections[s - 1].z)) {
      throw new TypeError(
        `meshShapeOps: loft sections must be in strictly ascending z (section ${s})`,
      );
    }
    const polygons = resolveProfilePolygons(section, `loft section ${s}`);
    const sig = polygons.map((p) => p.length).join(',');
    if (signature === null) {
      signature = sig;
    } else if (sig !== signature) {
      throw new TypeError(
        `meshShapeOps: loft section ${s} resolves to a different polygon structure (${sig} vs ${signature}); exact correspondence needs matching sections`,
      );
    }
    resolved.push(polygons);
  }
  const builder = new MeshBuilder();
  const polyCount = resolved[0].length;
  for (let p = 0; p < polyCount; p += 1) {
    const rings: number[][] = [];
    for (let s = 0; s < sections.length; s += 1) {
      const section = sections[s];
      const rot = (section.rotationDegrees * Math.PI) / 180;
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      const ring: number[] = [];
      for (const [px, py] of resolved[s][p]) {
        const x = px * section.scale;
        const y = py * section.scale;
        ring.push(
          builder.addVertex(
            x * cos - y * sin + section.center[0],
            x * sin + y * cos + section.center[1],
            section.z,
          ),
        );
      }
      rings.push(ring);
    }
    for (let s = 0; s < sections.length - 1; s += 1) {
      addWallStrip(builder, rings[s], rings[s + 1]);
    }
    addCaps(
      builder,
      triangulatePolygon(resolved[0][p]),
      rings[0],
      rings[sections.length - 1],
    );
  }
  return applyOffset(builder.build(), spec.offset);
}

// --- Holed extrusion ---------------------------------------------------------------

function pointInPolygon2D(p: Point2, poly: readonly Point2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (
      yi > p[1] !== yj > p[1] &&
      p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function distancePointToSegment2D(p: Point2, a: Point2, b: Point2): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  const t =
    len2 === 0
      ? 0
      : Math.min(1, Math.max(0, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2));
  const dx = p[0] - (a[0] + abx * t);
  const dy = p[1] - (a[1] + aby * t);
  return Math.hypot(dx, dy);
}

function distancePointToPolygon2D(p: Point2, poly: readonly Point2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i += 1) {
    const d = distancePointToSegment2D(p, poly[i], poly[(i + 1) % poly.length]);
    if (d < best) best = d;
  }
  return best;
}

/** Do segments p1p2 and p3p4 cross or touch anywhere other
 *  than at a shared endpoint? (The bridge construction may
 *  legitimately meet other edges at its own endpoints only.) */
function segmentBlocked(
  p1: Point2,
  p2: Point2,
  p3: Point2,
  p4: Point2,
): boolean {
  const o1 = cross2D(p1, p2, p3);
  const o2 = cross2D(p1, p2, p4);
  const o3 = cross2D(p3, p4, p1);
  const o4 = cross2D(p3, p4, p2);
  if (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  ) {
    return true; // proper crossing
  }
  // Collinear / touching cases: a point of one segment lying
  // on the other segment blocks, except at the shared
  // endpoints themselves (handled by the caller skipping
  // incident edges; points equal to p1 / p2 are the bridge's
  // own ends).
  const onSegment = (a: Point2, b: Point2, p: Point2): boolean =>
    cross2D(a, b, p) === 0 &&
    p[0] >= Math.min(a[0], b[0]) &&
    p[0] <= Math.max(a[0], b[0]) &&
    p[1] >= Math.min(a[1], b[1]) &&
    p[1] <= Math.max(a[1], b[1]);
  const same = (a: Point2, b: Point2): boolean => a[0] === b[0] && a[1] === b[1];
  if (onSegment(p1, p2, p3) && !same(p3, p1) && !same(p3, p2)) return true;
  if (onSegment(p1, p2, p4) && !same(p4, p1) && !same(p4, p2)) return true;
  if (onSegment(p3, p4, p1) && !same(p1, p3) && !same(p1, p4)) return true;
  if (onSegment(p3, p4, p2) && !same(p2, p3) && !same(p2, p4)) return true;
  return false;
}

/**
 * Triangulate a CCW polygon with CW hole loops. Each hole
 * is bridged into the growing loop, then the merged (weakly
 * simple) loop is ear-clipped.
 *
 * Bridges start at the hole's leftmost point and aim left:
 * a ray in the -x direction finds the closest boundary edge
 * of the current loop, and the bridge goes to that edge's
 * endpoint with the larger x (the construction mapbox/earcut
 * uses; it keeps bridges short and local, so holes chain to
 * their neighbours instead of fanning to one far corner,
 * which is what makes naive nearest-vertex bridges pinch
 * the merged loop at a single vertex and starve the ear
 * clipping). The chosen segment is verified against every
 * loop and every earlier bridge; if it is blocked, reflex
 * vertices inside the (hole point, ray hit, endpoint)
 * triangle are tried in ray-alignment order, and if none
 * works the bridge falls back to the nearest visible vertex
 * of the current loop. Points are addressed by id into
 * `points`; loops are id lists.
 */
function triangulateWithHoles(
  points: readonly Point2[],
  outerLoop: readonly number[],
  holeLoops: readonly (readonly number[])[],
): [number, number, number][] {
  const allLoops: (readonly number[])[] = [outerLoop, ...holeLoops];
  const bridges: [Point2, Point2][] = [];
  const seq: number[] = [...outerLoop];

  const segmentVisible = (a: Point2, b: Point2, skipIdA: number, skipIdB: number): boolean => {
    for (const loop of allLoops) {
      for (let e = 0; e < loop.length; e += 1) {
        const e1 = loop[e];
        const e2 = loop[(e + 1) % loop.length];
        if (e1 === skipIdA || e2 === skipIdA || e1 === skipIdB || e2 === skipIdB) continue;
        if (segmentBlocked(a, b, points[e1], points[e2])) return false;
      }
    }
    for (const [b1, b2] of bridges) {
      if (segmentBlocked(a, b, b1, b2)) return false;
    }
    return true;
  };

  // Holes are bridged leftmost-first.
  const orderedHoles = holeLoops
    .map((hole) => {
      let mPos = 0;
      for (let i = 1; i < hole.length; i += 1) {
        if (points[hole[i]][0] < points[hole[mPos]][0]) mPos = i;
      }
      return { hole, mPos, hx: points[hole[mPos]][0] };
    })
    .sort((p, q) => p.hx - q.hx);

  for (const { hole, mPos } of orderedHoles) {
    const m = hole[mPos];
    const h = points[m];
    const holeCw: number[] = [];
    for (let k = 0; k < hole.length; k += 1) {
      holeCw.push(hole[(mPos + k) % hole.length]);
    }
    // Ray in the -x direction from h: the closest edge of the
    // current merged loop that the ray crosses.
    let hitPos = -1;
    let hitX = -Infinity;
    for (let pos = 0; pos < seq.length; pos += 1) {
      const a = points[seq[pos]];
      const b = points[seq[(pos + 1) % seq.length]];
      if ((a[1] > h[1]) === (b[1] > h[1])) continue;
      const x = a[0] + ((h[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
      if (x < h[0] && x > hitX) {
        hitX = x;
        hitPos = pos;
      }
    }
    let targetPos = -1;
    if (hitPos >= 0) {
      const aId = seq[hitPos];
      const bId = seq[(hitPos + 1) % seq.length];
      // The hit edge's endpoint with the larger x (on a tie
      // the edge's start), at its own sequence position.
      const firstIsTarget = points[aId][0] >= points[bId][0];
      const candPos = firstIsTarget ? hitPos : (hitPos + 1) % seq.length;
      const cand = seq[candPos];
      if (segmentVisible(h, points[cand], m, cand)) {
        targetPos = candPos;
      } else {
        // Blocked: try reflex vertices of the current loop
        // inside the (hole point, ray hit, endpoint)
        // triangle, most aligned with the ray first.
        const hit: Point2 = [hitX, h[1]];
        const c = points[cand];
        const inTri = (p: Point2): boolean => {
          const d1 = cross2D(h, hit, p);
          const d2 = cross2D(hit, c, p);
          const d3 = cross2D(c, h, p);
          return (
            (d1 > 1e-12 && d2 > 1e-12 && d3 > 1e-12) ||
            (d1 < -1e-12 && d2 < -1e-12 && d3 < -1e-12)
          );
        };
        const reflexCands: { pos: number; slope: number }[] = [];
        for (let pos = 0; pos < seq.length; pos += 1) {
          const v = seq[pos];
          if (v === cand) continue;
          const prev = seq[(pos + seq.length - 1) % seq.length];
          const next = seq[(pos + 1) % seq.length];
          if (cross2D(points[prev], points[v], points[next]) >= -1e-12) continue;
          if (!inTri(points[v])) continue;
          reflexCands.push({
            pos,
            slope: Math.abs((points[v][1] - h[1]) / (points[v][0] - h[0])),
          });
        }
        reflexCands.sort((p, q) => p.slope - q.slope);
        for (const rc of reflexCands) {
          if (segmentVisible(h, points[seq[rc.pos]], m, seq[rc.pos])) {
            targetPos = rc.pos;
            break;
          }
        }
      }
    }
    if (targetPos < 0) {
      // Fallback: nearest visible vertex of the current loop.
      let bestDist = Infinity;
      for (let pos = 0; pos < seq.length; pos += 1) {
        const v = seq[pos];
        if (v === m) continue;
        if (!segmentVisible(h, points[v], m, v)) continue;
        const d = Math.hypot(points[v][0] - h[0], points[v][1] - h[1]);
        if (d < bestDist) {
          bestDist = d;
          targetPos = pos;
        }
      }
    }
    if (targetPos < 0) {
      throw new Error('meshShapeOps: no visible bridge vertex for a hole');
    }
    const v = seq[targetPos];
    bridges.push([h, points[v]]);
    seq.splice(targetPos + 1, 0, m, ...holeCw.slice(1), m, v);
  }

  // Ear clipping over the merged sequence. Positions in the
  // sequence are distinct even when a vertex id repeats (the
  // bridge ends), so containment is judged per sequence
  // position. An ear must pass two tests: no other sequence
  // vertex strictly inside its triangle, and its diagonal
  // (prev, next) internal to the walk (segmentInternal).
  const tris: [number, number, number][] = [];
  const work: number[] = [...seq];
  const strictlyInTri = (p: Point2, a: number, b: number, c: number): boolean => {
    const d1 = cross2D(points[a], points[b], p);
    const d2 = cross2D(points[b], points[c], p);
    const d3 = cross2D(points[c], points[a], p);
    return d1 > 1e-12 && d2 > 1e-12 && d3 > 1e-12;
  };
  const samePt = (p: Point2, q: Point2): boolean => p[0] === q[0] && p[1] === q[1];
  const onSeg = (a: Point2, b: Point2, p: Point2): boolean =>
    cross2D(a, b, p) === 0 &&
    p[0] >= Math.min(a[0], b[0]) &&
    p[0] <= Math.max(a[0], b[0]) &&
    p[1] >= Math.min(a[1], b[1]) &&
    p[1] <= Math.max(a[1], b[1]);
  // True when the segment between walk positions i and j
  // stays inside the walk's region: it may not cross or
  // touch any walk edge (bridge slits included) except at
  // its own endpoints. Vertex containment alone misses a
  // diagonal slipping across a slit whose endpoints both lie
  // outside the triangle in question. An edge coinciding
  // with the segment itself (the second copy of a bridge
  // slit) does not block it.
  const segmentInternal = (w: number[], i: number, j: number): boolean => {
    const a = points[w[i]];
    const b = points[w[j]];
    const n = w.length;
    for (let e = 0; e < n; e += 1) {
      const c = points[w[e]];
      const d = points[w[(e + 1) % n]];
      if (
        (samePt(c, a) && samePt(d, b)) ||
        (samePt(c, b) && samePt(d, a))
      ) {
        continue; // coincident copy of the segment itself
      }
      const o1 = cross2D(a, b, c);
      const o2 = cross2D(a, b, d);
      const o3 = cross2D(c, d, a);
      const o4 = cross2D(c, d, b);
      if (
        ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
        ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
      ) {
        return false; // proper crossing
      }
      if (onSeg(a, b, c) && !samePt(c, a) && !samePt(c, b)) return false;
      if (onSeg(a, b, d) && !samePt(d, a) && !samePt(d, b)) return false;
      if (onSeg(c, d, a) && !samePt(a, c) && !samePt(a, d)) return false;
      if (onSeg(c, d, b) && !samePt(b, c) && !samePt(b, d)) return false;
    }
    return true;
  };
  let guard = 0;
  const guardMax = seq.length * seq.length * 4 + 1024;
  while (work.length > 3) {
    guard += 1;
    if (guard > guardMax) {
      throw new Error('meshShapeOps: holed triangulation did not converge');
    }
    let clipped = false;
    for (let i = 0; i < work.length; i += 1) {
      const iPrev = (i + work.length - 1) % work.length;
      const iNext = (i + 1) % work.length;
      const prev = work[iPrev];
      const cur = work[i];
      const next = work[iNext];
      const area2 = cross2D(points[prev], points[cur], points[next]);
      if (area2 <= 1e-12) continue; // reflex or collinear: not an ear
      let ear = true;
      for (let j = 0; j < work.length; j += 1) {
        if (j === i || j === iPrev || j === iNext) continue;
        if (strictlyInTri(points[work[j]], prev, cur, next)) {
          ear = false;
          break;
        }
      }
      if (ear && !segmentInternal(work, iPrev, iNext)) ear = false;
      if (!ear) continue;
      tris.push([prev, cur, next]);
      work.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      throw new Error('meshShapeOps: holed triangulation found no ear');
    }
  }
  // The last three vertices are the final face — unless they
  // are collinear (a vertex lying exactly on the closing
  // edge), in which case the region is already fully covered
  // and emitting the degenerate face would only leave a
  // T-junction behind.
  const finalArea = cross2D(points[work[0]], points[work[1]], points[work[2]]);
  if (finalArea > 1e-12) {
    tris.push([work[0], work[1], work[2]]);
  } else if (finalArea < -1e-12) {
    throw new Error('meshShapeOps: holed triangulation ended inverted');
  }
  return tris;
}

export function generateHoledExtrudeMesh(
  spec: MeshHoledExtrudeSpec,
): CsgMeshData {
  requireFinite('height', spec.height);
  const outers = resolveProfilePolygons(spec, 'holed extrude');
  if (spec.holes.length === 0) {
    throw new TypeError(
      'meshShapeOps: a holed extrusion needs at least one hole (use generateExtrudeMesh for a plain extrusion)',
    );
  }
  const height = Math.min(100, Math.max(0.01, spec.height));
  const zBot = -height / 2;
  const zTop = height / 2;

  // Hole loops (CCW point lists) and their container checks.
  interface PlacedHole {
    points: Point2[];
    outerIndex: number;
  }
  const placed: PlacedHole[] = [];
  for (let h = 0; h < spec.holes.length; h += 1) {
    const hole = spec.holes[h];
    requireFinite(`hole ${h} radius`, hole.radius);
    if (!Number.isFinite(hole.center[0]) || !Number.isFinite(hole.center[1])) {
      throw new TypeError(`meshShapeOps: hole ${h} centre is not finite`);
    }
    if (hole.radius <= 0) {
      throw new TypeError(
        `meshShapeOps: hole ${h} radius must be positive, got ${hole.radius}`,
      );
    }
    const seg = Math.min(256, Math.max(8, Math.floor(hole.segments) || 32));
    const points: Point2[] = [];
    for (let i = 0; i < seg; i += 1) {
      const a = (i / seg) * Math.PI * 2;
      points.push([
        hole.center[0] + hole.radius * Math.cos(a),
        hole.center[1] + hole.radius * Math.sin(a),
      ]);
    }
    // The hole's disc must lie strictly inside exactly one
    // outer polygon and clear every other outer polygon.
    let container = -1;
    for (let o = 0; o < outers.length; o += 1) {
      const inside = pointInPolygon2D(hole.center, outers[o]);
      const clearance = distancePointToPolygon2D(hole.center, outers[o]);
      if (inside) {
        if (container >= 0) {
          throw new TypeError(
            `meshShapeOps: hole ${h} centre lies inside more than one profile polygon`,
          );
        }
        if (clearance <= hole.radius) {
          throw new TypeError(
            `meshShapeOps: hole ${h} crosses the boundary of its profile polygon`,
          );
        }
        container = o;
      } else if (clearance <= hole.radius) {
        throw new TypeError(
          `meshShapeOps: hole ${h} crosses a profile polygon it is not inside`,
        );
      }
    }
    if (container < 0) {
      throw new TypeError(
        `meshShapeOps: hole ${h} centre is not inside any profile polygon`,
      );
    }
    placed.push({ points, outerIndex: container });
  }
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      const a = spec.holes[i];
      const b = spec.holes[j];
      const d = Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]);
      if (d <= a.radius + b.radius) {
        throw new TypeError(
          `meshShapeOps: holes ${i} and ${j} overlap or touch`,
        );
      }
    }
  }

  const builder = new MeshBuilder();
  for (let o = 0; o < outers.length; o += 1) {
    const outer = outers[o];
    const holesHere = placed.filter((p) => p.outerIndex === o);
    // Combined points: the outer loop first, then this outer's
    // hole loops. Ids address the combined list.
    const points: Point2[] = [...outer];
    const outerLoop: number[] = outer.map((_, i) => i);
    const holeLoops: number[][] = [];
    for (const hole of holesHere) {
      const start = points.length;
      for (const p of hole.points) points.push(p);
      // Hole boundaries traverse clockwise in the region's
      // boundary walk.
      const loop: number[] = [start];
      for (let i = hole.points.length - 1; i >= 1; i -= 1) loop.push(start + i);
      holeLoops.push(loop);
    }
    const botRing: number[] = [];
    const topRing: number[] = [];
    for (const [x, y] of points) {
      botRing.push(builder.addVertex(x, y, zBot));
      topRing.push(builder.addVertex(x, y, zTop));
    }
    // Outer wall (CCW loop = outward).
    addWallStrip(
      builder,
      outerLoop.map((id) => botRing[id]),
      outerLoop.map((id) => topRing[id]),
    );
    // Hole walls (CW loop = into the void).
    for (const loop of holeLoops) {
      addWallStrip(
        builder,
        loop.map((id) => botRing[id]),
        loop.map((id) => topRing[id]),
      );
    }
    // Caps: the holed triangulation, shared by both ends.
    // (An outer polygon without holes takes the plain simple-
    // polygon triangulation; its indices are the outer ids.)
    const tris =
      holeLoops.length === 0
        ? triangulatePolygon(outer)
        : triangulateWithHoles(points, outerLoop, holeLoops);
    addCaps(builder, tris, botRing, topRing);
  }
  return applyOffset(builder.build(), spec.offset);
}
