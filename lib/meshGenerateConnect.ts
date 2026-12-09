/**
 * Generated-mesh connection (Forma stage 2, milestone M2-2): the
 * fixed entry that takes a generated mesh (lib/meshGenerate.ts,
 * CsgMeshData) into the product's existing SDF consumption paths —
 * the grid bake (lib/meshSdfCollider.ts) for collision and a
 * volume fill in the stage-1 fill contract (ObjSampleResult) —
 * without an OBJ text round-trip.
 *
 * Entry contract, aligned with the stage-1 bake entry
 * (lib/sdfExpressionCollider.ts): a bake session of the mesh
 * bake's own shape (step / progress / result / failure), the
 * mesh bake's resolution set and failure vocabulary, and the
 * grid's normalisation (bounding-sphere centre at the origin,
 * radius 1) inherited unchanged from the existing bake — this
 * module owns no grid maths of its own.
 *
 * Verification built in (plan §4.5-3 / §4.7): the bake entry
 * first puts the mesh through the M2-0 verification equipment
 * (lib/meshVerify.ts). A mesh that is not watertight, or whose
 * orientation is inconsistent, is refused at this boundary with
 * the existing failure vocabulary instead of being baked into a
 * grid whose inside sign would be unreliable. Malformed input
 * (non-finite coordinates, out-of-range indices) throws from
 * the verification equipment, loudly, by design.
 *
 * The fill samples the baked grid: points are drawn in the
 * normalised bounding sphere and accepted while the grid's
 * signed distance is <= 0 (the plan §1.3 swap of the inside
 * test from ray parity to the field's sign), with the grid
 * gradient as the normal — the stage-1 fill's shape, with the
 * grid standing in for the analytic field.
 */

import type { CsgMeshData } from './csgCore';
import {
  MESH_SDF_DEFAULT_RESOLUTION,
  createMeshSdfBake,
  queryMeshSdf,
  type MeshSdfBakeFailure,
  type MeshSdfBakeSession,
  type MeshSdfGrid,
} from './meshSdfCollider';
import { verifyMeshGeometry } from './meshVerify';
import {
  OBJ_MORPH_SAMPLE_COUNT,
  type ObjGeometry,
  type ObjSampleResult,
} from './objMorph';
import { createSeededRng } from './seededRng';

/** Fixed sampler seed: the fill depends on the mesh only. */
export const GENERATED_MESH_SAMPLE_SEED = 0x6e22;

// ---------------------------------------------------------------------------
// Conversion: CsgMeshData -> the bake's ObjGeometry input

/**
 * Direct conversion of a generated mesh into the mesh bake's
 * geometry input — no OBJ text serialisation in between. Vertex
 * normals follow the OBJ parser's convention (the area-weighted
 * average of adjacent face normals, unit length, zero where the
 * neighbourhood is degenerate).
 */
export function csgMeshDataToObjGeometry(mesh: CsgMeshData): ObjGeometry {
  const vertices = new Float32Array(mesh.positions);
  const triangles = new Uint32Array(mesh.indices);
  const vertexCount = vertices.length / 3;
  const triangleCount = triangles.length / 3;

  const accum = new Float64Array(vertexCount * 3);
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t] * 3;
    const b = triangles[t + 1] * 3;
    const c = triangles[t + 2] * 3;
    const abx = vertices[b] - vertices[a];
    const aby = vertices[b + 1] - vertices[a + 1];
    const abz = vertices[b + 2] - vertices[a + 2];
    const acx = vertices[c] - vertices[a];
    const acy = vertices[c + 1] - vertices[a + 1];
    const acz = vertices[c + 2] - vertices[a + 2];
    // The unnormalised cross product IS the area weight.
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    for (let corner = 0; corner < 3; corner += 1) {
      const o = triangles[t + corner] * 3;
      accum[o] += nx;
      accum[o + 1] += ny;
      accum[o + 2] += nz;
    }
  }
  const vertexNormals = new Float32Array(vertexCount * 3);
  for (let v = 0; v < vertexCount; v += 1) {
    const o = v * 3;
    const nx = accum[o];
    const ny = accum[o + 1];
    const nz = accum[o + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-9) {
      vertexNormals[o] = nx / len;
      vertexNormals[o + 1] = ny / len;
      vertexNormals[o + 2] = nz / len;
    }
  }

  return {
    vertices,
    triangles,
    vertexNormals,
    vertexCount,
    faceCount: triangleCount,
    triangleCount,
  };
}

// ---------------------------------------------------------------------------
// Bake entry (the stage-1 session shape, the mesh bake's contract)

function refusedSession(
  failure: MeshSdfBakeFailure,
  triangleCount: number,
): MeshSdfBakeSession {
  return {
    progress: 1,
    result: null,
    failure,
    triangleCount,
    step: () => true,
  };
}

/**
 * Prepare a bake of a generated mesh at the given resolution.
 * The M2-0 verification runs first (see the header): an empty
 * mesh is refused as 'no-geometry', a mesh that is not
 * watertight or not consistently oriented as 'not-closed' —
 * the mesh bake's own vocabulary. A mesh that passes is handed
 * to the existing bake unchanged, and its session is returned
 * as-is.
 */
export function createGeneratedMeshSdfBake(
  mesh: CsgMeshData,
  resolution: number,
): MeshSdfBakeSession {
  const report = verifyMeshGeometry(mesh);
  if (report.faceCount === 0) {
    return refusedSession('no-geometry', report.inputFaceCount);
  }
  if (!report.watertight || !report.consistentlyOriented) {
    return refusedSession('not-closed', report.inputFaceCount);
  }
  return createMeshSdfBake(csgMeshDataToObjGeometry(mesh), resolution);
}

/** Synchronous convenience (tests, tooling): run a generated
 *  mesh's bake to completion. Returns null on refusal. */
export function bakeGeneratedMeshSdfGrid(
  mesh: CsgMeshData,
  resolution: number,
): MeshSdfGrid | null {
  const session = createGeneratedMeshSdfBake(mesh, resolution);
  while (!session.step()) { /* slabs */ }
  return session.result;
}

// ---------------------------------------------------------------------------
// Volume fill from the baked grid (the stage-1 fill contract)

/** Unit gradient of the grid field at a normalised point
 *  (central differences, one voxel step). Where the field is
 *  locally flat to the differences (the centre of a sphere is
 *  the classic case) the radial direction stands in, and at
 *  the exact centre the +Y axis — a documented fallback for a
 *  measure-zero point, never a silent zero normal. */
function gridGradient(
  grid: MeshSdfGrid,
  px: number,
  py: number,
  pz: number,
): [number, number, number] {
  const e = grid.voxelNorm;
  const gx = queryMeshSdf(grid, px + e, py, pz) - queryMeshSdf(grid, px - e, py, pz);
  const gy = queryMeshSdf(grid, px, py + e, pz) - queryMeshSdf(grid, px, py - e, pz);
  const gz = queryMeshSdf(grid, px, py, pz + e) - queryMeshSdf(grid, px, py, pz - e);
  const len = Math.hypot(gx, gy, gz);
  if (len > 1e-9 && Number.isFinite(len)) return [gx / len, gy / len, gz / len];
  const rl = Math.hypot(px, py, pz);
  if (rl > 1e-9) return [px / rl, py / rl, pz / rl];
  return [0, 1, 0];
}

/**
 * Sample the solid volume of a generated mesh. Points come back
 * in the same normalised domain as lib/objMorph.ts (bounding-
 * sphere centre at the origin, radius 1 — the bake's own
 * normalisation, so the fill and the collider describe the same
 * solid in the same frame) and normals are the grid gradient,
 * so the existing morph funnel consumes the result unchanged.
 * Returns null when the mesh is refused by the bake entry
 * (open / inconsistently oriented / empty). Thin solids exhaust
 * the attempt budget (count * 64) and the remainder is topped
 * up with near-surface projection points (p - d * grad),
 * flagged via `toppedUp` — the stage-1 fill's convention.
 */
export function sampleGeneratedMeshVolume(
  mesh: CsgMeshData,
  sampleCount: number = OBJ_MORPH_SAMPLE_COUNT,
  resolution: number = MESH_SDF_DEFAULT_RESOLUTION,
): ObjSampleResult | null {
  const grid = bakeGeneratedMeshSdfGrid(mesh, resolution);
  if (!grid) return null;
  const rng = createSeededRng(GENERATED_MESH_SAMPLE_SEED);
  const points = new Float32Array(sampleCount * 3);
  const normals = new Float32Array(sampleCount * 3);
  const writeSample = (i: number, px: number, py: number, pz: number): void => {
    points[i * 3] = px;
    points[i * 3 + 1] = py;
    points[i * 3 + 2] = pz;
    const n = gridGradient(grid, px, py, pz);
    normals[i * 3] = n[0];
    normals[i * 3 + 1] = n[1];
    normals[i * 3 + 2] = n[2];
  };
  const drawInSphere = (): [number, number, number] => {
    for (;;) {
      const px = rng() * 2 - 1;
      const py = rng() * 2 - 1;
      const pz = rng() * 2 - 1;
      if (px * px + py * py + pz * pz <= 1) return [px, py, pz];
    }
  };
  const maxAttempts = sampleCount * 64;
  let placed = 0;
  let attempts = 0;
  while (placed < sampleCount && attempts < maxAttempts) {
    attempts += 1;
    const [px, py, pz] = drawInSphere();
    if (queryMeshSdf(grid, px, py, pz) <= 0) {
      writeSample(placed, px, py, pz);
      placed += 1;
    }
  }
  let toppedUp = false;
  while (placed < sampleCount) {
    toppedUp = true;
    const [px, py, pz] = drawInSphere();
    const d = queryMeshSdf(grid, px, py, pz);
    const n = gridGradient(grid, px, py, pz);
    writeSample(placed, px - d * n[0], py - d * n[1], pz - d * n[2]);
    placed += 1;
  }
  return {
    points,
    normals,
    requestedMode: 'volume',
    effectiveMode: 'volume',
    fellBack: false,
    toppedUp,
    closed: true,
  };
}
