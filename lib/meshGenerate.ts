// Mesh generation (Forma stage 2, milestone M2-1): own generation
// of the basic solids, extrusions and revolves, independent of any
// external geometry library.
//
// Design: forma-integration/phase2-m21-impl-design-20261208.md
//
// The generator covers the same operand range as the existing CSG
// authoring (lib/csgCore.ts): the five primitives and the extrusion
// of lib/csgPrimitive.ts / lib/csgExtrude.ts, with the same spec
// objects and the same parameter meanings, plus the one operand
// the existing range lacks — a general revolve. The existing path
// builds those operands through manifold-3d in a worker; this
// module builds the same solids in plain TS, so a simple shape's
// mesh can be produced in-product without the worker, a formula,
// or a GLB round-trip.
//
// Conventions (measured against the library construction):
//   - Z is the axis of cylinders, cones, extrusions and revolves.
//   - A revolve profile is [radius, z], rotated about the Z axis.
//   - Every solid is centred the way the library centres it, and
//     wound outward (positive signed volume under lib/meshVerify).
//
// Output is { positions: Float32Array, indices: Uint32Array } —
// the CsgMeshData shape — so a generated mesh drops straight into
// the existing consumption routes: the CSG 'mesh' operand, the
// morph source (via buildIndexedObjText), and the mesh-SDF bake
// input (via OBJ). Malformed input throws instead of silently
// producing a broken solid, the same fail-loud discipline as the
// verification equipment (lib/meshVerify.ts).

import type {
  CsgExtrudeSpec,
  CsgMeshData,
  CsgPrimitiveSpec,
} from './csgCore';
import {
  resolveExtrudePolygons,
  validateExtrudePolygons,
} from './csgExtrude';

/** A revolve (lathe) spec — the operand the existing CSG range
 *  lacks. The profile is a closed loop of [radius, z] points,
 *  rotated about the Z axis; the loop is closed implicitly (the
 *  last point connects back to the first), so an open polyline
 *  whose two ends lie on the axis (radius 0) also describes a
 *  closed solid — the closing edge runs along the axis and sweeps
 *  no surface. Radius-0 points collapse to a single axis vertex,
 *  so poles never produce degenerate triangles. */
export interface MeshRevolveSpec {
  profile: readonly (readonly [number, number])[];
  /** Segments around the axis. */
  segments: number;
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

  /** Quad in perimeter order (a -> b -> c -> d). */
  addQuad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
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
    throw new TypeError(`meshGenerate: ${name} must be finite, got ${value}`);
  }
}

// --- Surfaces of revolution about Z ------------------------------------------

/** One spine point of a surface of revolution: [radius, z]. */
type SpinePoint = readonly [number, number];

/**
 * Revolve a spine (a polyline of [radius, z] points) about the Z
 * axis. Consecutive spine points sweep quad strips; a radius-0
 * point is a pole and sweeps triangle fans instead, so no
 * degenerate triangles are ever emitted. With `loop`, the last
 * point also connects back to the first (a closed cross-section,
 * e.g. a torus tube). The spine must be ordered so the solid lies
 * to the left in the (radius, z) plane — counter-clockwise when
 * radius is read as +x and z as +y — which is the order every
 * caller here produces; that order makes the winding outward.
 */
function revolveSpine(
  builder: MeshBuilder,
  spine: readonly SpinePoint[],
  segments: number,
  loop: boolean,
): void {
  const rings: number[][] = spine.map(([r, z]) => {
    if (r === 0) {
      return [builder.addVertex(0, 0, z)];
    }
    const ring: number[] = [];
    for (let j = 0; j < segments; j += 1) {
      const a = (j / segments) * Math.PI * 2;
      ring.push(builder.addVertex(r * Math.cos(a), r * Math.sin(a), z));
    }
    return ring;
  });
  const pairCount = loop ? spine.length : spine.length - 1;
  for (let i = 0; i < pairCount; i += 1) {
    const ringA = rings[i];
    const ringB = rings[(i + 1) % spine.length];
    if (ringA.length === 1 && ringB.length === 1) continue; // axis edge
    for (let j = 0; j < segments; j += 1) {
      const j2 = (j + 1) % segments;
      if (ringA.length === 1) {
        // Pole -> ring: (pole, B[j2], B[j]) faces downward/outward
        // for a bottom pole and is the loop-closing fan for a loop.
        builder.addTri(ringA[0], ringB[j2], ringB[j]);
      } else if (ringB.length === 1) {
        builder.addTri(ringA[j], ringA[j2], ringB[0]);
      } else {
        builder.addQuad(ringA[j], ringA[j2], ringB[j2], ringB[j]);
      }
    }
  }
}

function clampSegments(segments: number): number {
  return Math.max(4, Math.floor(segments) || 32);
}

// --- Primitives ----------------------------------------------------------------

function buildCube(builder: MeshBuilder, s: number): void {
  const h = s / 2;
  const v = [
    builder.addVertex(-h, -h, -h),
    builder.addVertex(h, -h, -h),
    builder.addVertex(h, h, -h),
    builder.addVertex(-h, h, -h),
    builder.addVertex(-h, -h, h),
    builder.addVertex(h, -h, h),
    builder.addVertex(h, h, h),
    builder.addVertex(-h, h, h),
  ];
  const faces: [number, number, number][] = [
    [0, 2, 1], [0, 3, 2], // bottom (-z)
    [4, 5, 6], [4, 6, 7], // top (+z)
    [0, 1, 5], [0, 5, 4], // front (-y)
    [3, 7, 6], [3, 6, 2], // back (+y)
    [0, 4, 7], [0, 7, 3], // left (-x)
    [1, 2, 6], [1, 6, 5], // right (+x)
  ];
  for (const [a, b, c] of faces) builder.addTri(v[a], v[b], v[c]);
}

/** Generate the mesh of one existing CSG primitive spec, with the
 *  library construction's parameter meanings (lib/csgPrimitive.ts):
 *  cube edge / sphere diameter / cylinder height with radius
 *  size/2 / cone as the size/4 -> size/2 frustum / torus with main
 *  radius size/2 and tube 0.15 * size over a 16-gon section. */
export function generatePrimitiveMesh(spec: CsgPrimitiveSpec): CsgMeshData {
  requireFinite('size', spec.size);
  const s = Math.max(0.01, spec.size);
  const seg = clampSegments(spec.segments);
  const builder = new MeshBuilder();
  switch (spec.kind) {
    case 'cube':
      buildCube(builder, s);
      break;
    case 'sphere': {
      const r = s / 2;
      const steps = Math.max(2, Math.round(seg / 2));
      const spine: SpinePoint[] = [];
      for (let i = 0; i <= steps; i += 1) {
        const phi = (i / steps) * Math.PI;
        // sin(pi) is not exactly 0 in floating point; pin the
        // poles so they collapse to single axis vertices.
        const radius = i === 0 || i === steps ? 0 : r * Math.sin(phi);
        spine.push([radius, -r * Math.cos(phi)]);
      }
      revolveSpine(builder, spine, seg, false);
      break;
    }
    case 'cylinder':
    case 'cone': {
      const h = s / 2;
      const rLow = spec.kind === 'cylinder' ? s / 2 : s / 4;
      const rHigh = s / 2;
      revolveSpine(
        builder,
        [
          [0, -h],
          [rLow, -h],
          [rHigh, h],
          [0, h],
        ],
        seg,
        false,
      );
      break;
    }
    case 'torus': {
      const R = s / 2;
      const tube = s * 0.15;
      const spine: SpinePoint[] = [];
      const n = 16;
      for (let i = 0; i < n; i += 1) {
        const a = (i / n) * Math.PI * 2;
        spine.push([R + tube * Math.cos(a), tube * Math.sin(a)]);
      }
      revolveSpine(builder, spine, seg, true);
      break;
    }
    default:
      throw new TypeError(
        `meshGenerate: unknown primitive kind ${String(spec.kind)}`,
      );
  }
  return applyOffset(builder.build(), spec.offset);
}

// --- Revolve (the missing operand) ----------------------------------------------

export function generateRevolveMesh(spec: MeshRevolveSpec): CsgMeshData {
  const { profile } = spec;
  if (profile.length < 3) {
    throw new TypeError(
      `meshGenerate: revolve profile needs at least 3 points, got ${profile.length}`,
    );
  }
  for (let i = 0; i < profile.length; i += 1) {
    const [r, z] = profile[i];
    if (!Number.isFinite(r) || !Number.isFinite(z)) {
      throw new TypeError(
        `meshGenerate: revolve profile point ${i} is not finite`,
      );
    }
    if (r < 0) {
      throw new TypeError(
        `meshGenerate: revolve profile point ${i} has negative radius ${r}`,
      );
    }
    const [nr, nz] = profile[(i + 1) % profile.length];
    // A zero-length edge is malformed, except the closing edge
    // between two axis points, which sweeps no surface anyway.
    if (r === nr && z === nz) {
      throw new TypeError(
        `meshGenerate: revolve profile has a zero-length edge at point ${i}`,
      );
    }
  }
  const seg = clampSegments(spec.segments);
  const builder = new MeshBuilder();
  revolveSpine(builder, profile, seg, true);
  return applyOffset(builder.build(), spec.offset);
}

// --- Extrusion --------------------------------------------------------------------

function signedArea2D(poly: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

/** Ear-clipping triangulation of a simple CCW polygon. Returns
 *  index triples into the polygon. Collinear vertices are clipped
 *  without emitting a (degenerate) triangle. */
function triangulatePolygon(
  poly: readonly (readonly [number, number])[],
): [number, number, number][] {
  const n = poly.length;
  const idx: number[] = poly.map((_, i) => i);
  const tris: [number, number, number][] = [];
  const cross = (a: number, b: number, c: number): number => {
    const [ax, ay] = poly[a];
    const [bx, by] = poly[b];
    const [cx, cy] = poly[c];
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  };
  const pointInTri = (
    p: number,
    a: number,
    b: number,
    c: number,
  ): boolean => {
    const d1 = cross(a, b, p);
    const d2 = cross(b, c, p);
    const d3 = cross(c, a, p);
    const neg = d1 < -1e-15 || d2 < -1e-15 || d3 < -1e-15;
    const pos = d1 > 1e-15 || d2 > 1e-15 || d3 > 1e-15;
    return !(neg && pos);
  };
  let guard = 0;
  while (idx.length > 3) {
    guard += 1;
    if (guard > n * n + 16) {
      throw new Error('meshGenerate: polygon triangulation did not converge');
    }
    let clipped = false;
    for (let i = 0; i < idx.length; i += 1) {
      const prev = idx[(i + idx.length - 1) % idx.length];
      const cur = idx[i];
      const next = idx[(i + 1) % idx.length];
      const area2 = cross(prev, cur, next);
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
      throw new Error('meshGenerate: polygon triangulation found no ear');
    }
  }
  tris.push([idx[0], idx[1], idx[2]]);
  return tris;
}

/** Generate the mesh of one existing CSG extrusion spec, with the
 *  library construction's parameter meanings (lib/csgExtrude.ts):
 *  the deterministic profile (or the custom polygons), extruded
 *  along Z over `height`, centred on z, with `twistDegrees` and
 *  the uniform `scaleTop` interpolated over `divisions` steps.
 *  Input the shared pre-check rejects is rejected here with the
 *  same reason, before any geometry is built. */
export function generateExtrudeMesh(spec: CsgExtrudeSpec): CsgMeshData {
  requireFinite('height', spec.height);
  requireFinite('twistDegrees', spec.twistDegrees);
  requireFinite('scaleTop', spec.scaleTop);
  const polygons = resolveExtrudePolygons(spec);
  const check = validateExtrudePolygons(polygons);
  if (!check.ok) {
    throw new Error(`meshGenerate: ${check.reason}`);
  }
  // Clamps mirror buildExtrudeFromPolygons.
  const height = Math.min(100, Math.max(0.01, spec.height));
  const divisions = Math.min(64, Math.max(0, Math.floor(spec.divisions) || 0));
  const twist = Math.min(3600, Math.max(-3600, spec.twistDegrees || 0));
  const scaleTop = Math.min(4, Math.max(0, spec.scaleTop));
  // The library interpolates over divisions + 1 steps (measured:
  // an extrude with divisions = 1 has one intermediate ring).
  const steps = divisions + 1;
  const twistRad = (twist * Math.PI) / 180;

  const builder = new MeshBuilder();
  for (const rawPoly of polygons) {
    // Normalise winding to CCW (the builder in csgExtrude does
    // the same); the profile generators already emit CCW.
    const poly =
      signedArea2D(rawPoly) < 0 ? [...rawPoly].reverse() : rawPoly;
    const rings: number[][] = [];
    for (let k = 0; k <= steps; k += 1) {
      const t = k / steps;
      const z = -height / 2 + t * height;
      const scale = 1 + (scaleTop - 1) * t;
      const angle = twistRad * t;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const ring: number[] = [];
      for (const [px, py] of poly) {
        const x = px * scale;
        const y = py * scale;
        ring.push(builder.addVertex(x * cos - y * sin, x * sin + y * cos, z));
      }
      rings.push(ring);
    }
    // Side walls. A twisted step's quad is not planar, so the
    // diagonal decides the volume; the diagonal used here
    // (bot[i2] -> top[i]) is the one whose volume matches the
    // library construction's measured twist volumes.
    for (let k = 0; k < steps; k += 1) {
      const bot = rings[k];
      const top = rings[k + 1];
      for (let i = 0; i < poly.length; i += 1) {
        const i2 = (i + 1) % poly.length;
        builder.addTri(bot[i], bot[i2], top[i]);
        builder.addTri(bot[i2], top[i2], top[i]);
      }
    }
    // Caps: the top takes the CCW triangulation as-is (+Z), the
    // bottom takes it reversed (-Z).
    const tris = triangulatePolygon(poly);
    const topRing = rings[steps];
    const botRing = rings[0];
    for (const [a, b, c] of tris) {
      builder.addTri(topRing[a], topRing[b], topRing[c]);
      builder.addTri(botRing[a], botRing[c], botRing[b]);
    }
  }
  return applyOffset(builder.build(), spec.offset);
}
