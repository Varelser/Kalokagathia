// ── Fracture interface materialization (#450) ──────────────────
// The bake-time Voronoi division (lib/voronoiFracture.ts) assigns
// every point to a body, but the boundary between two bodies —
// the bisector plane of the two Voronoi sites — used to stay
// implicit: no face, no face id, no in-plane coordinates, no side
// flag and no fracture event id ever reached a reader (probe
// probe-h2-20261219, stage 3). This module materializes those
// interfaces from the same inputs the bake's cell-data builder
// consumes, as a pure derived artifact:
//
// - A body pair is ADJACENT when at least one point has the two
//   bodies' sites as its two nearest sites (only then does the
//   pair's bisector region actually meet the cloud). Adjacent
//   pairs become faces, numbered in ascending (bodyA, bodyB)
//   order, bodyA < bodyB.
// - A face carries the bisector plane of the two sites (origin =
//   site midpoint, normal = normalized site difference oriented
//   from bodyA to bodyB), a deterministic in-plane frame (the
//   axis rule is documented at the construction site), a witness
//   count and a reading count.
// - Every point reads its PRIMARY face — the incident face of
//   its own body whose plane it stands closest to — as (faceId,
//   side, in-plane u/v, signed distance). Side is -1 on the
//   bodyA side of the face, +1 on the bodyB side, 0 exactly on
//   the plane. A point whose body has no face reads faceId -1.
//   The two fragments of one face therefore read as the same
//   (u, v) point set seen from opposite sides — the pair form
//   the interface light (#451) consumes.
// - The fracture event id derives from the bake signature (the
//   FragmentCollectionSignature the division belongs to), so the
//   artifact rides the existing signature mechanism: under an
//   exact signature match, the assignment-driven builder below
//   reproduces the sites-path artifact byte for byte, exactly
//   like the FractureCellData twins. The stored collection form
//   is unchanged; the interface data is recomputed on restore,
//   the same status derived data has there.
//
// Boundary: the fracture transform itself (body assignment,
// gap, extrusion) is never touched and no solver result can
// change. Every reading is taken in the PRE-transform cloud the
// bake received — the space buildFractureCellData is called in —
// so the gap does not enter the geometry at all; it appears
// solely inside the event id's signature text, as one of the
// bake conditions. Nothing in the bake, the solver or the
// renderer reads this module yet, so, like
// lib/fragmentCollection.ts, the module is inert until a reader
// adopts it. Pure and deterministic: same positions + cells +
// seed (and the same assignment, for the twin) always produce
// byte-identical output.

import {
  assignFractureCells,
  buildFractureSites,
  clampFractureGap,
  type VoronoiFractureOptions,
} from './voronoiFracture';
import type { FragmentCollectionSignature } from './fragmentCollection';

export interface FractureInterfaceData {
  /** Fracture event id ('fx-' + 8 hex), shared by every face. */
  eventId: string;
  /** Bodies in the division (= FractureCellData.bodyCount). */
  bodyCount: number;
  /** Materialized faces (adjacent body pairs). */
  faceCount: number;
  /**
   * Adjacent pairs whose two sites coincide exactly: no
   * bisector plane exists for them, so no face was
   * materialized. Counted, never given a fabricated normal.
   */
  skippedDegenerateFaces: number;
  /** Per face: the two body indices, bodyA < bodyB. 2 per face. */
  faceBodies: Int32Array;
  /** Per face: bisector plane origin (site midpoint), xyz. */
  faceOrigins: Float32Array;
  /** Per face: unit normal, oriented bodyA -> bodyB, xyz. */
  faceNormals: Float32Array;
  /** Per face: in-plane axis U (unit, orthogonal to normal). */
  faceAxisU: Float32Array;
  /** Per face: in-plane axis V (= normal x U). */
  faceAxisV: Float32Array;
  /** Per face: points whose two nearest sites are this pair. */
  faceWitnessCounts: Int32Array;
  /** Per face: points whose primary reading is this face. */
  faceReadingCounts: Int32Array;
  /** Per point: primary face id, or -1 when its body has none. */
  pointFace: Int32Array;
  /**
   * Per point: -1 on the bodyA side of its primary face, +1 on
   * the bodyB side, 0 exactly on the plane (or no face).
   */
  pointSide: Int8Array;
  /**
   * Per point: in-plane coordinates (u, v) of the projection
   * onto the primary face; 0 when the point has no face.
   * 2 per point.
   */
  pointFaceCoords: Float32Array;
  /**
   * Per point: signed distance to the primary face's plane
   * (sign follows the face normal); NaN when no face.
   */
  pointFaceDistance: Float32Array;
}

/**
 * FNV-1a (32-bit) over text, 8 hex digits — the same hash the
 * product already uses for content identity (cf. fnv1aHex in
 * lib/bridgeProtocol.ts). Kept local so this module depends
 * only on the fracture path it extends.
 */
function fnv1aHex(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * The fracture event id of a division, derived from the bake
 * signature the division belongs to: the same bake conditions
 * always name the same event, and a division restored under an
 * exact signature match carries the same id. The 'fx1' tag
 * versions the derivation.
 */
export function deriveFractureEventId(signature: FragmentCollectionSignature): string {
  const text = `fx1|${signature.sourceTarget}|${signature.particleCount}|${signature.cells}|${signature.fractureSeed}|${signature.gap}`;
  return `fx-${fnv1aHex(text)}`;
}

/** Mirrors the private helper of the same name in lib/voronoiFracture.ts. */
function unpackFractureXyz(data: Float32Array, count: number): Float32Array {
  const xyz = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    xyz[i * 3] = data[i * 4] ?? 0;
    xyz[i * 3 + 1] = data[i * 4 + 1] ?? 0;
    xyz[i * 3 + 2] = data[i * 4 + 2] ?? 0;
  }
  return xyz;
}

/** Mirrors the private helper of the same name in lib/voronoiFracture.ts. */
function isValidAssignment(assignment: ArrayLike<number>, count: number): boolean {
  if (!assignment || assignment.length !== count) return false;
  for (let i = 0; i < count; i++) {
    const v = assignment[i] ?? -1;
    if (!Number.isInteger(v) || v < 0) return false;
  }
  return true;
}

function buildInterfaceFromDivision(
  xyz: Float32Array,
  n: number,
  sites: Float32Array,
  bodyOfCell: Int32Array,
  compactAssignment: Int32Array,
  bodyCount: number,
  eventId: string,
): FractureInterfaceData {
  const k = Math.floor(sites.length / 3);
  // Witness pass: a body pair is adjacent when some point has
  // the pair's sites as its two nearest sites. The scan mirrors
  // assignFractureCells (index order, strict <), so the best
  // cell found here is the point's assigned cell; the second
  // best is the nearest cell beyond it. A second-nearest cell
  // can be an empty cell (a site shadowed by a coincident
  // earlier site); such pairs name no body and are skipped.
  const witness = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const px = xyz[i * 3];
    const py = xyz[i * 3 + 1];
    const pz = xyz[i * 3 + 2];
    let best = -1;
    let bestD = Infinity;
    let second = -1;
    let secondD = Infinity;
    for (let c = 0; c < k; c++) {
      const dx = px - sites[c * 3];
      const dy = py - sites[c * 3 + 1];
      const dz = pz - sites[c * 3 + 2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) {
        second = best;
        secondD = bestD;
        best = c;
        bestD = d;
      } else if (d < secondD) {
        second = c;
        secondD = d;
      }
    }
    if (best < 0 || second < 0) continue;
    const ba = bodyOfCell[best];
    const bb = bodyOfCell[second];
    if (ba < 0 || bb < 0 || ba === bb) continue;
    const a = Math.min(ba, bb);
    const b = Math.max(ba, bb);
    const key = a * bodyCount + b;
    witness.set(key, (witness.get(key) ?? 0) + 1);
  }
  // Face ids follow the ascending (bodyA, bodyB) order of the
  // pair key, independent of the order witnesses were seen in.
  const keys = [...witness.keys()].sort((x, y) => x - y);
  const cellOfBody = new Int32Array(bodyCount).fill(-1);
  for (let c = 0; c < k; c++) {
    const b = bodyOfCell[c];
    if (b >= 0) cellOfBody[b] = c;
  }
  interface FaceSeed {
    a: number;
    b: number;
    witnesses: number;
    degenerate: boolean;
    ox: number;
    oy: number;
    oz: number;
    nx: number;
    ny: number;
    nz: number;
    ux: number;
    uy: number;
    uz: number;
    vx: number;
    vy: number;
    vz: number;
  }
  const seeds: FaceSeed[] = [];
  let skippedDegenerateFaces = 0;
  for (const key of keys) {
    const a = Math.floor(key / bodyCount);
    const b = key - a * bodyCount;
    const ca = cellOfBody[a];
    const cb = cellOfBody[b];
    const ax = sites[ca * 3];
    const ay = sites[ca * 3 + 1];
    const az = sites[ca * 3 + 2];
    const bx = sites[cb * 3];
    const by = sites[cb * 3 + 1];
    const bz = sites[cb * 3 + 2];
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const witnesses = witness.get(key) ?? 0;
    if (!(len > 0) || !Number.isFinite(len)) {
      skippedDegenerateFaces += 1;
      seeds.push({
        a, b, witnesses, degenerate: true,
        ox: 0, oy: 0, oz: 0, nx: 0, ny: 0, nz: 0,
        ux: 0, uy: 0, uz: 0, vx: 0, vy: 0, vz: 0,
      });
      continue;
    }
    const nx = dx / len;
    const ny = dy / len;
    const nz = dz / len;
    // In-plane frame: U is the coordinate axis least aligned
    // with the normal (smallest |component|, lowest axis index
    // on ties), orthogonalized against the normal; V = N x U.
    // The rule is a function of the normal alone, so any
    // recompute derives the identical frame.
    const anx = Math.abs(nx);
    const any = Math.abs(ny);
    const anz = Math.abs(nz);
    let ex = 1;
    let ey = 0;
    let ez = 0;
    if (any <= anx && any <= anz) {
      ex = 0; ey = 1; ez = 0;
    } else if (anz <= anx && anz <= any) {
      ex = 0; ey = 0; ez = 1;
    }
    const edn = ex * nx + ey * ny + ez * nz;
    let ux = ex - edn * nx;
    let uy = ey - edn * ny;
    let uz = ez - edn * nz;
    const ulen = Math.sqrt(ux * ux + uy * uy + uz * uz);
    ux /= ulen;
    uy /= ulen;
    uz /= ulen;
    seeds.push({
      a, b, witnesses, degenerate: false,
      ox: (ax + bx) / 2, oy: (ay + by) / 2, oz: (az + bz) / 2,
      nx, ny, nz, ux, uy, uz,
      vx: ny * uz - nz * uy, vy: nz * ux - nx * uz, vz: nx * uy - ny * ux,
    });
  }
  const faceCount = seeds.length;
  const faceBodies = new Int32Array(faceCount * 2);
  const faceOrigins = new Float32Array(faceCount * 3);
  const faceNormals = new Float32Array(faceCount * 3);
  const faceAxisU = new Float32Array(faceCount * 3);
  const faceAxisV = new Float32Array(faceCount * 3);
  const faceWitnessCounts = new Int32Array(faceCount);
  const faceReadingCounts = new Int32Array(faceCount);
  const facesOfBody: number[][] = Array.from({ length: bodyCount }, () => []);
  seeds.forEach((s, fi) => {
    faceBodies[fi * 2] = s.a;
    faceBodies[fi * 2 + 1] = s.b;
    faceOrigins[fi * 3] = s.ox;
    faceOrigins[fi * 3 + 1] = s.oy;
    faceOrigins[fi * 3 + 2] = s.oz;
    faceNormals[fi * 3] = s.nx;
    faceNormals[fi * 3 + 1] = s.ny;
    faceNormals[fi * 3 + 2] = s.nz;
    faceAxisU[fi * 3] = s.ux;
    faceAxisU[fi * 3 + 1] = s.uy;
    faceAxisU[fi * 3 + 2] = s.uz;
    faceAxisV[fi * 3] = s.vx;
    faceAxisV[fi * 3 + 1] = s.vy;
    faceAxisV[fi * 3 + 2] = s.vz;
    faceWitnessCounts[fi] = s.witnesses;
    if (!s.degenerate) {
      // Degenerate pairs keep a face row (their id and witness
      // count stay addressable) but no point may read them:
      // there is no plane to read.
      facesOfBody[s.a].push(fi);
      facesOfBody[s.b].push(fi);
    }
  });
  // Reading pass. Each body's incident faces are visited in
  // ascending faceId order (the seeds were built in that
  // order), and the primary face updates only on a strictly
  // smaller |signed distance|, so ties resolve to the lowest
  // faceId. All arithmetic is done in float64 over the stored
  // float32 inputs, then stored back as float32.
  const pointFace = new Int32Array(n).fill(-1);
  const pointSide = new Int8Array(n);
  const pointFaceCoords = new Float32Array(n * 2);
  const pointFaceDistance = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const incident = facesOfBody[compactAssignment[i]];
    if (!incident || incident.length === 0) continue;
    const px = xyz[i * 3];
    const py = xyz[i * 3 + 1];
    const pz = xyz[i * 3 + 2];
    let bestFi = -1;
    let bestAbs = Infinity;
    let bestSd = 0;
    let bestU = 0;
    let bestV = 0;
    for (const fi of incident) {
      const rx = px - faceOrigins[fi * 3];
      const ry = py - faceOrigins[fi * 3 + 1];
      const rz = pz - faceOrigins[fi * 3 + 2];
      const sd = rx * faceNormals[fi * 3] + ry * faceNormals[fi * 3 + 1] + rz * faceNormals[fi * 3 + 2];
      const abs = Math.abs(sd);
      if (abs < bestAbs) {
        bestAbs = abs;
        bestFi = fi;
        bestSd = sd;
        bestU = rx * faceAxisU[fi * 3] + ry * faceAxisU[fi * 3 + 1] + rz * faceAxisU[fi * 3 + 2];
        bestV = rx * faceAxisV[fi * 3] + ry * faceAxisV[fi * 3 + 1] + rz * faceAxisV[fi * 3 + 2];
      }
    }
    if (bestFi < 0) continue;
    pointFace[i] = bestFi;
    pointSide[i] = bestSd < 0 ? -1 : bestSd > 0 ? 1 : 0;
    pointFaceCoords[i * 2] = bestU;
    pointFaceCoords[i * 2 + 1] = bestV;
    pointFaceDistance[i] = bestSd;
    faceReadingCounts[bestFi] += 1;
  }
  return {
    eventId,
    bodyCount,
    faceCount,
    skippedDegenerateFaces,
    faceBodies,
    faceOrigins,
    faceNormals,
    faceAxisU,
    faceAxisV,
    faceWitnessCounts,
    faceReadingCounts,
    pointFace,
    pointSide,
    pointFaceCoords,
    pointFaceDistance,
  };
}

/**
 * Sites-path builder: materializes the interfaces of the
 * division buildFractureCellData would produce for the same
 * inputs. Returns null for an empty cloud or a cloud with no
 * body, mirroring the cell-data builder's contract. When the
 * bake signature is given, the event id derives from it;
 * otherwise it derives from the division parameters themselves.
 */
export function buildFractureInterfaceData(
  data: Float32Array,
  count: number,
  options: VoronoiFractureOptions,
  signature?: FragmentCollectionSignature,
): FractureInterfaceData | null {
  const n = Math.max(0, Math.floor(count));
  if (n === 0 || data.length < n * 4) return null;
  const xyz = unpackFractureXyz(data, n);
  const sites = buildFractureSites(xyz, n, options.cells, options.seed);
  const k = Math.floor(sites.length / 3);
  if (k === 0) return null;
  const { assignment, cellCounts } = assignFractureCells(xyz, n, sites);
  const bodyOfCell = new Int32Array(k).fill(-1);
  let bodyCount = 0;
  for (let c = 0; c < k; c++) {
    if (cellCounts[c] > 0) {
      bodyOfCell[c] = bodyCount;
      bodyCount += 1;
    }
  }
  if (bodyCount === 0) return null;
  const compactAssignment = new Int32Array(n);
  for (let i = 0; i < n; i++) compactAssignment[i] = bodyOfCell[assignment[i]];
  const eventId = signature
    ? deriveFractureEventId(signature)
    : `fx-${fnv1aHex(`fx1|division|${n}|${options.cells}|${options.seed}|${clampFractureGap(options.gap)}`)}`;
  return buildInterfaceFromDivision(xyz, n, sites, bodyOfCell, compactAssignment, bodyCount, eventId);
}

/**
 * Assignment-path twin, for a saved division being restored.
 * The signature supplies the division parameters (cells + seed)
 * the sites are recomputed from; the given assignment must be
 * exactly the sites-derived division of this cloud — a
 * hand-edited or foreign assignment has no Voronoi sites to
 * hang faces on and yields null, as do the malformed and
 * non-compacted assignments the cell-data twin rejects. When
 * the assignment is the sites-derived one, the result is
 * byte-identical to the sites path's.
 */
export function buildFractureInterfaceDataFromAssignment(
  data: Float32Array,
  count: number,
  assignment: ArrayLike<number>,
  signature: FragmentCollectionSignature,
): FractureInterfaceData | null {
  const n = Math.max(0, Math.floor(count));
  if (n === 0 || data.length < n * 4) return null;
  if (!isValidAssignment(assignment, n)) return null;
  let bodyCount = 0;
  for (let i = 0; i < n; i++) {
    const v = assignment[i] ?? 0;
    if (v + 1 > bodyCount) bodyCount = v + 1;
  }
  if (bodyCount === 0) return null;
  // The rigid body budget (RIGID_BODY_MAX in lib/rigidBodies.ts,
  // kept literal here for the same module-cycle reason as the
  // twin gates): an assignment spanning more bodies than the
  // body texture holds is not a usable division — the solver
  // would truncate to 256 bodies while the cell texture kept
  // the higher indices, whose GLSL body-texture reference
  // (index + 0.5) / 256.0 exceeds 1.0 (#467).
  // parseFragmentCollection and the cell-data twin
  // (buildFractureCellDataFromAssignment) already refuse such
  // a payload; this is the same gate at this builder itself,
  // placed ahead of the sites derivation it protects (#471).
  if (bodyCount > 256) return null;
  const given = Int32Array.from(assignment as ArrayLike<number>);
  const seen = new Int32Array(bodyCount);
  for (let i = 0; i < n; i++) seen[given[i]] += 1;
  for (let b = 0; b < bodyCount; b++) {
    if (seen[b] === 0) return null;
  }
  const xyz = unpackFractureXyz(data, n);
  const sites = buildFractureSites(xyz, n, signature.cells, signature.fractureSeed);
  const k = Math.floor(sites.length / 3);
  if (k === 0) return null;
  const { assignment: derived, cellCounts } = assignFractureCells(xyz, n, sites);
  const bodyOfCell = new Int32Array(k).fill(-1);
  let derivedBodies = 0;
  for (let c = 0; c < k; c++) {
    if (cellCounts[c] > 0) {
      bodyOfCell[c] = derivedBodies;
      derivedBodies += 1;
    }
  }
  if (derivedBodies !== bodyCount) return null;
  for (let i = 0; i < n; i++) {
    if (bodyOfCell[derived[i]] !== given[i]) return null;
  }
  return buildInterfaceFromDivision(
    xyz, n, sites, bodyOfCell, given, bodyCount, deriveFractureEventId(signature),
  );
}
