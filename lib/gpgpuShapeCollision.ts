/**
 * Shape collision (86-line plan phase 3, unit U3-5;
 * TP §5-20): particles that carry a shape (sphere / capsule)
 * collide with each other — contact geometry plus a Jacobi
 * response (normal impulse with restitution, Coulomb-capped
 * friction, split position projection).
 *
 * What this house owns:
 *
 *  - The shape grammar. Shapes are declared as a JSON list
 *    in the single config key `gpgpuShapeCollisionData`
 *    (the gpgpuPyroShapes discipline): each entry is
 *    `{shape:'sphere'|'capsule', radius, halfLength,
 *    axis:[x,y,z], share}`. The grammar is SEPARATE from
 *    the Particle Life species identity: a particle's
 *    species still comes from the shared texel hash
 *    (plSpecies / attrHash, channels 3.71 / 17.17), while
 *    its shape is drawn from a DEDICATED hash channel
 *    (dmHash11(index * 5.13 + 91.7)) over cumulative share
 *    bands. Outside every band the particle is a point.
 *  - Candidate / pair identification stays the U2-2 §9
 *    contract: candidates are (position, species) pairs
 *    and a pair is identified by the ordered species pair
 *    (self * 6 + other, GROUP_FORCE_STRIDE) whenever the
 *    group-force tables are consumed. This house adds the
 *    geometry source underneath that contract; it does not
 *    change the tables or the species identity.
 *  - The geometry contract: sphere-sphere, sphere-capsule
 *    and capsule-capsule closest point pairs (a sphere is a
 *    degenerate segment). A contact reports the A->B
 *    normal, the signed distance, the penetration depth and
 *    ONE representative point per pair (the midpoint of the
 *    closest point pair).
 *  - Orientation: particles carry no angular state, so a
 *    shape's orientation is fixed at birth. The shape
 *    definition's local axis is authoritative; a
 *    per-particle fixed rotation is derived deterministically
 *    from the birth hash (extra channels 7.77 / 31.3 and
 *    9.31 / 57.57) identically on CPU and in GLSL.
 *
 * Scope notes (recorded in the unit's implementation
 * record):
 *
 *  - Point-vs-shape is NOT included (design D4=(b)): a
 *    shape particle does not collide with a point particle;
 *    points keep the legacy point path.
 *  - No contact events and no lifetime / kill connection
 *    (design D5): shape contacts are not merged into the
 *    position pass's contact bool.
 *  - No continuous collision detection (design D7): the
 *    completeness claim covers discrete step-start states
 *    only.
 *  - No OBB in this first stage (design D3).
 *
 * Candidate enumeration (design D9): the Grains cell sort
 * is shared — the grid is resolved with the support raised
 * to the shapes' maximum extent, every cell overlapping a
 * shape's AABB is walked, pairs are deduplicated by
 * (min, max) texel index, and NO fixed per-particle cap is
 * applied. Processed / duplicate / overflow counts are
 * reported separately. Where the sort cannot stand, the
 * frame resolution refuses explicitly (see
 * resolveShapeCollisionFrame) instead of silently falling
 * back to a sampled loop.
 *
 * WebGPU (design D1=(b)): this unit ships the GLSL side
 * only, and lib/webgpuComputeFoundation.ts declares the
 * 'shape-collision' feature as requested-but-unsupported,
 * so a config that enables shape collision routes to
 * WebGL. No WGSL twin is written here.
 */

import { dmHash11 } from './gpgpuRandom';
import {
  grainsCellCoords,
  grainsCellGrid,
  grainsCellKey,
  type GrainsCellGrid,
} from './gpgpuGrains';

export type { GrainsCellGrid };

/** Entry cap of the shape list (the pyro shapes precedent). */
export const SHAPE_COLLISION_MAX_SHAPES = 8;

/** Dedicated shape-draw hash channel (F4): species uses
 *  3.71 / 17.17 (attrHash); the shape draw uses its own. */
export const SHAPE_COLLISION_HASH_MULT = 5.13;
export const SHAPE_COLLISION_HASH_ADD = 91.7;

/** Birth-orientation hash channels (deterministic basis). */
export const SHAPE_COLLISION_BASIS_MULT_A = 7.77;
export const SHAPE_COLLISION_BASIS_ADD_A = 31.3;
export const SHAPE_COLLISION_BASIS_MULT_B = 9.31;
export const SHAPE_COLLISION_BASIS_ADD_B = 57.57;

export type ShapeCollisionKind = 'sphere' | 'capsule';

/** Kind codes in the packed uniform form. */
export const SHAPE_COLLISION_KIND_CODES: Readonly<Record<ShapeCollisionKind, number>> = {
  sphere: 0,
  capsule: 1,
};

export interface ShapeCollisionDef {
  shape: ShapeCollisionKind;
  /** Sphere radius / capsule tube radius (world units, > 0). */
  radius: number;
  /** Capsule half length along the local axis (0 for spheres). */
  halfLength: number;
  /** Local axis (normalised; +Y when degenerate). */
  axis: [number, number, number];
  /** Band weight (positive finite; invalid resolves to 1). */
  share: number;
  /** Cumulative band [bandStart, bandEnd) over [0, 1). */
  bandStart: number;
  bandEnd: number;
}

export interface ShapeCollisionParse {
  shapes: ShapeCollisionDef[];
  /** One entry per dropped item, with the reason. Nothing
   *  is dropped silently. */
  errors: string[];
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function normaliseAxis(raw: unknown): [number, number, number] {
  if (Array.isArray(raw) && raw.length === 3 && raw.every(isFiniteNumber)) {
    const [x, y, z] = raw as [number, number, number];
    const len = Math.sqrt(x * x + y * y + z * z);
    if (len > 1e-9) return [x / len, y / len, z / len];
  }
  return [0, 1, 0];
}

/**
 * Parse the shape definition JSON list. Invalid items are
 * dropped WITH a reason in `errors` (the pyro discipline,
 * except that pyro drops silently and this grammar must
 * not). Shares are normalised into cumulative bands over
 * [0, 1); a share that is not a positive finite number
 * counts as 1.
 */
export function parseShapeCollisionData(raw: string | null | undefined): ShapeCollisionParse {
  const errors: string[] = [];
  if (!raw) return { shapes: [], errors };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    errors.push(`invalid JSON: ${(e as Error).message}`);
    return { shapes: [], errors };
  }
  if (!Array.isArray(parsed)) {
    errors.push('top level is not a list');
    return { shapes: [], errors };
  }
  const shapes: ShapeCollisionDef[] = [];
  parsed.forEach((item, i) => {
    if (i >= SHAPE_COLLISION_MAX_SHAPES) {
      errors.push(`item ${i}: dropped — exceeds the ${SHAPE_COLLISION_MAX_SHAPES}-entry cap`);
      return;
    }
    if (!item || typeof item !== 'object') {
      errors.push(`item ${i}: dropped — not an object`);
      return;
    }
    const o = item as Record<string, unknown>;
    if (o.shape !== 'sphere' && o.shape !== 'capsule') {
      errors.push(`item ${i}: dropped — shape must be 'sphere' or 'capsule'`);
      return;
    }
    if (!isFiniteNumber(o.radius) || o.radius <= 0) {
      errors.push(`item ${i}: dropped — radius must be a positive finite number`);
      return;
    }
    let halfLength = 0;
    if (o.halfLength !== undefined) {
      if (!isFiniteNumber(o.halfLength) || o.halfLength < 0) {
        errors.push(`item ${i}: dropped — halfLength must be a finite number >= 0`);
        return;
      }
      halfLength = o.halfLength;
    }
    const share = isFiniteNumber(o.share) && o.share > 0 ? o.share : 1;
    shapes.push({
      shape: o.shape,
      radius: o.radius,
      halfLength: o.shape === 'capsule' ? halfLength : 0,
      axis: normaliseAxis(o.axis),
      share,
      bandStart: 0,
      bandEnd: 0,
    });
  });
  const total = shapes.reduce((s, d) => s + d.share, 0);
  let acc = 0;
  for (const d of shapes) {
    d.bandStart = total > 0 ? acc / total : 0;
    acc += d.share;
    d.bandEnd = total > 0 ? acc / total : 0;
  }
  return { shapes, errors };
}

/** The shape draw for one texel index (dedicated channel;
 *  -1 = no shape, the particle is a point). */
export function shapeCollisionIndexForTexel(
  index: number,
  shapes: readonly ShapeCollisionDef[],
): number {
  if (shapes.length === 0) return -1;
  const h = dmHash11(index * SHAPE_COLLISION_HASH_MULT + SHAPE_COLLISION_HASH_ADD);
  for (let i = 0; i < shapes.length; i++) {
    if (h >= shapes[i].bandStart && h < shapes[i].bandEnd) return i;
  }
  return -1;
}

export interface ShapeCollisionBasis {
  /** Orthonormal basis columns (images of local X / Y / Z). */
  bx: [number, number, number];
  by: [number, number, number];
  bz: [number, number, number];
}

/**
 * The deterministic birth orientation of one texel: an
 * orthonormal basis built from two extra hash channels.
 * The GLSL twin (scBasis in the velocity / position shape
 * segments) is this body formula-for-formula.
 */
export function shapeCollisionBasis(index: number): ShapeCollisionBasis {
  const h1 = dmHash11(index * SHAPE_COLLISION_BASIS_MULT_A + SHAPE_COLLISION_BASIS_ADD_A);
  const h2 = dmHash11(index * SHAPE_COLLISION_BASIS_MULT_B + SHAPE_COLLISION_BASIS_ADD_B);
  const theta = h1 * Math.PI * 2;
  const z = h2 * 2 - 1;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  const a: [number, number, number] = [r * Math.cos(theta), r * Math.sin(theta), z];
  const helper: [number, number, number] = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  // b = normalise(cross(a, helper)); c = cross(b, a).
  let bx = a[1] * helper[2] - a[2] * helper[1];
  let by = a[2] * helper[0] - a[0] * helper[2];
  let bz = a[0] * helper[1] - a[1] * helper[0];
  const bl = Math.sqrt(bx * bx + by * by + bz * bz) || 1;
  bx /= bl; by /= bl; bz /= bl;
  const b: [number, number, number] = [bx, by, bz];
  const c: [number, number, number] = [
    b[1] * a[2] - b[2] * a[1],
    b[2] * a[0] - b[0] * a[2],
    b[0] * a[1] - b[1] * a[0],
  ];
  return { bx: a, by: b, bz: c };
}

/** World axis of a shape on one texel: the definition's
 *  local axis read through the birth basis. */
export function shapeCollisionWorldAxis(
  index: number,
  def: ShapeCollisionDef,
): [number, number, number] {
  const { bx, by, bz } = shapeCollisionBasis(index);
  const [lx, ly, lz] = def.axis;
  return [
    bx[0] * lx + by[0] * ly + bz[0] * lz,
    bx[1] * lx + by[1] * ly + bz[1] * lz,
    bx[2] * lx + by[2] * ly + bz[2] * lz,
  ];
}

/** Support radius of one shape: the largest distance from
 *  its centre to any point of the shape. */
export function shapeCollisionSupport(def: ShapeCollisionDef): number {
  return def.radius + (def.shape === 'capsule' ? def.halfLength : 0);
}

/** The shapes' maximum extent — the grid support the cell
 *  sort is raised to, and the per-step total-correction cap
 *  (the DEM pair-cap precedent). */
export function shapeCollisionMaxExtent(shapes: readonly ShapeCollisionDef[]): number {
  let m = 0;
  for (const d of shapes) m = Math.max(m, shapeCollisionSupport(d));
  return m;
}

/** Support radius of a resolved instance. */
export function shapeInstanceSupport(inst: ShapeInstance): number {
  return inst.radius + (inst.kind === 'capsule' ? inst.halfLength : 0);
}

export interface ShapeInstance {
  kind: ShapeCollisionKind;
  radius: number;
  halfLength: number;
  /** World axis (unit). */
  axis: [number, number, number];
  center: [number, number, number];
}

/** The shape instance of one texel at one position, or
 *  null when the texel carries no shape (a point). */
export function shapeInstanceFor(
  index: number,
  center: readonly [number, number, number] | { x: number; y: number; z: number },
  shapes: readonly ShapeCollisionDef[],
): ShapeInstance | null {
  const si = shapeCollisionIndexForTexel(index, shapes);
  if (si < 0) return null;
  const def = shapes[si];
  const c: [number, number, number] = 'x' in center
    ? [center.x, center.y, center.z]
    : [center[0], center[1], center[2]];
  return {
    kind: def.shape,
    radius: def.radius,
    halfLength: def.halfLength,
    axis: shapeCollisionWorldAxis(index, def),
    center: c,
  };
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** Closest points between segments P(s) = p1 + s*(q1-p1)
 *  and Q(t) = p2 + t*(q2-p2), s,t in [0,1] (the standard
 *  clamped formulation; degenerate segments are points). */
export function closestPointsSegmentSegment(
  p1: readonly [number, number, number], q1: readonly [number, number, number],
  p2: readonly [number, number, number], q2: readonly [number, number, number],
): { c1: [number, number, number]; c2: [number, number, number] } {
  const d1: [number, number, number] = [q1[0] - p1[0], q1[1] - p1[1], q1[2] - p1[2]];
  const d2: [number, number, number] = [q2[0] - p2[0], q2[1] - p2[1], q2[2] - p2[2]];
  const r: [number, number, number] = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
  const a = d1[0] * d1[0] + d1[1] * d1[1] + d1[2] * d1[2];
  const e = d2[0] * d2[0] + d2[1] * d2[1] + d2[2] * d2[2];
  const f = d2[0] * r[0] + d2[1] * r[1] + d2[2] * r[2];
  let s: number;
  let t: number;
  if (a <= 1e-12 && e <= 1e-12) {
    s = 0; t = 0;
  } else if (a <= 1e-12) {
    s = 0; t = clamp01(f / e);
  } else {
    const c = d1[0] * r[0] + d1[1] * r[1] + d1[2] * r[2];
    if (e <= 1e-12) {
      t = 0; s = clamp01(-c / a);
    } else {
      const b = d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2];
      const denom = a * e - b * b;
      s = denom > 1e-12 ? clamp01((b * f - c * e) / denom) : 0;
      t = e > 1e-12 ? (b * s + f) / e : 0;
      if (t < 0) { t = 0; s = clamp01(-c / a); }
      else if (t > 1) { t = 1; s = clamp01((b - c) / a); }
    }
  }
  return {
    c1: [p1[0] + d1[0] * s, p1[1] + d1[1] * s, p1[2] + d1[2] * s],
    c2: [p2[0] + d2[0] * t, p2[1] + d2[1] * t, p2[2] + d2[2] * t],
  };
}

function segmentOf(inst: ShapeInstance): { p: [number, number, number]; q: [number, number, number] } {
  if (inst.kind === 'sphere' || inst.halfLength <= 0) {
    return { p: inst.center, q: inst.center };
  }
  const [ax, ay, az] = inst.axis;
  const h = inst.halfLength;
  return {
    p: [inst.center[0] - ax * h, inst.center[1] - ay * h, inst.center[2] - az * h],
    q: [inst.center[0] + ax * h, inst.center[1] + ay * h, inst.center[2] + az * h],
  };
}

export interface ShapeContact {
  contact: boolean;
  /** Unit normal, A -> B. */
  normal: [number, number, number];
  /** Signed distance between the surfaces (< 0 = overlap). */
  distance: number;
  /** Penetration depth (>= 0; 0 when separated). */
  penetration: number;
  /** The pair's one representative point: the midpoint of
   *  the closest point pair. */
  point: [number, number, number];
}

/**
 * The geometry contract for one pair. Degenerate centres
 * (the closest points coincide) take A's axis as the
 * normal, or +Y when that is zero too.
 */
export function shapeContact(a: ShapeInstance, b: ShapeInstance): ShapeContact {
  const sa = segmentOf(a);
  const sb = segmentOf(b);
  const { c1, c2 } = closestPointsSegmentSegment(sa.p, sa.q, sb.p, sb.q);
  const dx = c2[0] - c1[0];
  const dy = c2[1] - c1[1];
  const dz = c2[2] - c1[2];
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  let normal: [number, number, number];
  if (len > 1e-9) {
    normal = [dx / len, dy / len, dz / len];
  } else if (Math.abs(a.axis[0]) + Math.abs(a.axis[1]) + Math.abs(a.axis[2]) > 1e-9) {
    const al = Math.sqrt(a.axis[0] ** 2 + a.axis[1] ** 2 + a.axis[2] ** 2);
    normal = [a.axis[0] / al, a.axis[1] / al, a.axis[2] / al];
  } else {
    normal = [0, 1, 0];
  }
  const distance = len - (a.radius + b.radius);
  return {
    contact: distance < 0,
    normal,
    distance,
    penetration: Math.max(0, -distance),
    point: [(c1[0] + c2[0]) / 2, (c1[1] + c2[1]) / 2, (c1[2] + c2[2]) / 2],
  };
}

/* ------------------------------------------------------------------ */
/* Candidate enumeration (CPU twin of the GLSL cell walk).             */
/* ------------------------------------------------------------------ */

export interface ShapeCollisionStats {
  /** Candidate examinations (before deduplication). */
  processed: number;
  /** Examinations that re-found an already-listed pair. */
  duplicates: number;
  /** Shaped particles whose AABB reached outside the grid
   *  box (their cell range was clamped). */
  overflow: number;
}

export interface ShapeCollisionPair {
  a: number;
  b: number;
}

/**
 * Enumerate the unique shaped pairs through the cell grid
 * (the grainsNeighborsViaCellSearch structure: descending
 * sort + binary search per cell). Every cell overlapping a
 * shape's AABB — dilated by the shapes' maximum extent, so
 * every centre that could touch the shape is inside — is
 * walked; there is no per-particle cap.
 * The grid is expected from grainsCellGrid(bounceRadius,
 * grainDiameter, maxExtent) so cellSize >= maxExtent and an
 * AABB spans at most 3 cells per axis.
 */
export function enumerateShapeCollisionPairs(
  positions: readonly { x: number; y: number; z: number }[],
  shapes: readonly ShapeCollisionDef[],
  grid: GrainsCellGrid,
): { pairs: ShapeCollisionPair[]; stats: ShapeCollisionStats } {
  const stats: ShapeCollisionStats = { processed: 0, duplicates: 0, overflow: 0 };
  const pairs: ShapeCollisionPair[] = [];
  if (shapes.length === 0 || positions.length === 0) return { pairs, stats };
  const instances = positions.map((p, i) => shapeInstanceFor(i, p, shapes));
  const entries = positions.map((pos, j) => {
    const [cx, cy, cz] = grainsCellCoords(grid, pos);
    return { j, key: grainsCellKey(grid, cx, cy, cz) };
  });
  entries.sort((x, y) => y.key - x.key);
  const keys = entries.map((e) => e.key);
  const n = entries.length;
  const lowerBound = (k: number): number => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (keys[mid] > k) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const seen = new Set<number>();
  const gridMax: [number, number, number] = [
    grid.origin + grid.cellSize * grid.dimX,
    grid.origin + grid.cellSize * grid.dimY,
    grid.origin + grid.cellSize * grid.dimZ,
  ];
  // A pair can be in contact only while the centre distance
  // is below extA + extB, so the walked box is the shape's
  // own AABB dilated by the shapes' maximum extent — every
  // centre that could touch this shape lies inside it.
  const maxExt = shapeCollisionMaxExtent(shapes);
  for (let i = 0; i < positions.length; i++) {
    const inst = instances[i];
    if (!inst) continue;
    const ext = shapeInstanceSupport(inst) + maxExt;
    const lo: [number, number, number] = [inst.center[0] - ext, inst.center[1] - ext, inst.center[2] - ext];
    const hi: [number, number, number] = [inst.center[0] + ext, inst.center[1] + ext, inst.center[2] + ext];
    if (
      lo[0] < grid.origin || lo[1] < grid.origin || lo[2] < grid.origin
      || hi[0] > gridMax[0] || hi[1] > gridMax[1] || hi[2] > gridMax[2]
    ) stats.overflow += 1;
    const [clx, cly, clz] = grainsCellCoords(grid, { x: lo[0], y: lo[1], z: lo[2] });
    const [chx, chy, chz] = grainsCellCoords(grid, { x: hi[0], y: hi[1], z: hi[2] });
    for (let cx = clx; cx <= chx; cx++) {
      for (let cy = cly; cy <= chy; cy++) {
        for (let cz = clz; cz <= chz; cz++) {
          const key = grainsCellKey(grid, cx, cy, cz);
          for (let s = lowerBound(key); s < n && keys[s] === key; s++) {
            const j = entries[s].j;
            if (j === i || !instances[j]) continue;
            stats.processed += 1;
            const pk = i < j ? i * n + j : j * n + i;
            if (seen.has(pk)) {
              stats.duplicates += 1;
              continue;
            }
            seen.add(pk);
            pairs.push(i < j ? { a: i, b: j } : { a: j, b: i });
          }
        }
      }
    }
  }
  pairs.sort((p, q) => p.a - q.a || p.b - q.b);
  return { pairs, stats };
}

/** The brute-force pair set (every shaped pair), the
 *  ground truth the cell enumeration is checked against. */
export function enumerateShapeCollisionPairsBruteForce(
  positions: readonly { x: number; y: number; z: number }[],
  shapes: readonly ShapeCollisionDef[],
): ShapeCollisionPair[] {
  const instances = positions.map((p, i) => shapeInstanceFor(i, p, shapes));
  const out: ShapeCollisionPair[] = [];
  for (let i = 0; i < positions.length; i++) {
    if (!instances[i]) continue;
    for (let j = i + 1; j < positions.length; j++) {
      if (!instances[j]) continue;
      out.push({ a: i, b: j });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Response (CPU twin): one Jacobi step.                               */
/* ------------------------------------------------------------------ */

export interface ShapeCollisionStepOptions {
  restitution: number;
  friction: number;
  projection: number;
  maxExtent: number;
  /** When given, pairs come from the cell enumeration;
   *  otherwise from the brute-force set. Contacts are
   *  filtered by the geometry contract either way. */
  grid?: GrainsCellGrid;
}

export interface ShapeCollisionStepResult {
  /** Per-particle velocity deltas (same length as input). */
  velocityDeltas: [number, number, number][];
  /** Per-particle position corrections (total capped at
   *  maxExtent per particle). */
  positionCorrections: [number, number, number][];
  /** Pairs that were in contact this step. */
  contacts: { a: number; b: number; contact: ShapeContact }[];
  stats: ShapeCollisionStats;
}

/**
 * One step of the response over the step-start state
 * (Jacobi): every pair reads the start positions /
 * velocities, impulses and corrections accumulate per
 * particle and are applied once by the caller. The normal
 * impulse applies only while the pair approaches; friction
 * is Coulomb-capped at mu x the normal impulse; the
 * position correction is half the penetration per member x
 * the projection factor, and each particle's TOTAL
 * correction is capped at maxExtent.
 */
export function shapeCollisionStep(
  positions: readonly { x: number; y: number; z: number }[],
  velocities: readonly { x: number; y: number; z: number }[],
  shapes: readonly ShapeCollisionDef[],
  options: ShapeCollisionStepOptions,
): ShapeCollisionStepResult {
  const n = positions.length;
  const velocityDeltas: [number, number, number][] = Array.from({ length: n }, () => [0, 0, 0]);
  const positionCorrections: [number, number, number][] = Array.from({ length: n }, () => [0, 0, 0]);
  const contacts: ShapeCollisionStepResult['contacts'] = [];
  let stats: ShapeCollisionStats = { processed: 0, duplicates: 0, overflow: 0 };
  let pairs: ShapeCollisionPair[];
  if (options.grid) {
    const enumerated = enumerateShapeCollisionPairs(positions, shapes, options.grid);
    pairs = enumerated.pairs;
    stats = enumerated.stats;
  } else {
    pairs = enumerateShapeCollisionPairsBruteForce(positions, shapes);
    stats = { processed: pairs.length, duplicates: 0, overflow: 0 };
  }
  const e = Math.max(0, Math.min(1, options.restitution));
  const mu = Math.max(0, options.friction);
  const proj = Math.max(0, Math.min(1, options.projection));
  for (const { a, b } of pairs) {
    const ia = shapeInstanceFor(a, positions[a], shapes);
    const ib = shapeInstanceFor(b, positions[b], shapes);
    if (!ia || !ib) continue;
    const contact = shapeContact(ia, ib);
    if (!contact.contact) continue;
    contacts.push({ a, b, contact });
    const [nx, ny, nz] = contact.normal;
    const va = velocities[a];
    const vb = velocities[b];
    const rvx = vb.x - va.x;
    const rvy = vb.y - va.y;
    const rvz = vb.z - va.z;
    const vn = rvx * nx + rvy * ny + rvz * nz;
    if (vn < 0) {
      const delta = -(1 + e) * vn / 2;
      velocityDeltas[a][0] -= nx * delta;
      velocityDeltas[a][1] -= ny * delta;
      velocityDeltas[a][2] -= nz * delta;
      velocityDeltas[b][0] += nx * delta;
      velocityDeltas[b][1] += ny * delta;
      velocityDeltas[b][2] += nz * delta;
      // Friction: tangential relative velocity, Coulomb cap.
      const tx = rvx - vn * nx;
      const ty = rvy - vn * ny;
      const tz = rvz - vn * nz;
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (tl > 1e-9) {
        const f = Math.min(tl / 2, mu * delta) / tl;
        velocityDeltas[a][0] += tx * f;
        velocityDeltas[a][1] += ty * f;
        velocityDeltas[a][2] += tz * f;
        velocityDeltas[b][0] -= tx * f;
        velocityDeltas[b][1] -= ty * f;
        velocityDeltas[b][2] -= tz * f;
      }
    }
    const push = contact.penetration * 0.5 * proj;
    positionCorrections[a][0] -= nx * push;
    positionCorrections[a][1] -= ny * push;
    positionCorrections[a][2] -= nz * push;
    positionCorrections[b][0] += nx * push;
    positionCorrections[b][1] += ny * push;
    positionCorrections[b][2] += nz * push;
  }
  const cap = Math.max(0, options.maxExtent);
  if (cap > 0) {
    for (let i = 0; i < n; i++) {
      const c = positionCorrections[i];
      const len = Math.sqrt(c[0] * c[0] + c[1] * c[1] + c[2] * c[2]);
      if (len > cap) {
        const s = cap / len;
        c[0] *= s; c[1] *= s; c[2] *= s;
      }
    }
  }
  return { velocityDeltas, positionCorrections, contacts, stats };
}

/* ------------------------------------------------------------------ */
/* Plan resolution.                                                    */
/* ------------------------------------------------------------------ */

/** The config shape this house reads (structural subset
 *  of ParticleConfig). */
export interface ShapeCollisionConfigShape {
  gpgpuShapeCollisionEnabled?: boolean;
  gpgpuShapeCollisionData?: string;
  gpgpuShapeCollisionRestitution?: number;
  gpgpuShapeCollisionFriction?: number;
  gpgpuShapeCollisionProjection?: number;
}

export interface ShapeCollisionPlan {
  active: boolean;
  shapes: ShapeCollisionDef[];
  errors: string[];
  maxExtent: number;
  restitution: number;
  friction: number;
  projection: number;
}

const finiteOr = (v: number | undefined, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const clampRange = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));

/** Resolve the plan from config: scalars at their defaults
 *  (0.2 / 0.4 / 1) with clamps, shapes from the data key. */
export function resolveShapeCollisionPlan(config: ShapeCollisionConfigShape): ShapeCollisionPlan {
  const { shapes, errors } = parseShapeCollisionData(config.gpgpuShapeCollisionData ?? '');
  return {
    active: config.gpgpuShapeCollisionEnabled === true && shapes.length > 0,
    shapes,
    errors,
    maxExtent: shapeCollisionMaxExtent(shapes),
    restitution: clampRange(finiteOr(config.gpgpuShapeCollisionRestitution, 0.2), 0, 1),
    friction: clampRange(finiteOr(config.gpgpuShapeCollisionFriction, 0.4), 0, 1),
    projection: clampRange(finiteOr(config.gpgpuShapeCollisionProjection, 1), 0, 1),
  };
}

/** The activity predicate the shader variants gate on:
 *  the enable key stands AND at least one shape resolves
 *  (the groupForceActive shape). */
export function shapeCollisionActive(config: ShapeCollisionConfigShape): boolean {
  if (config.gpgpuShapeCollisionEnabled !== true) return false;
  return parseShapeCollisionData(config.gpgpuShapeCollisionData ?? '').shapes.length > 0;
}

export interface ShapeCollisionFrame {
  active: boolean;
  /** Why the frame is inactive (null while active). The
   *  no-sort case is an explicit refusal (design D9): the
   *  response never silently degrades to a sampled loop. */
  reason: string | null;
  plan: ShapeCollisionPlan;
}

/** Frame resolution: the plan stands only while the cell
 *  sort actually ran this frame. */
export function resolveShapeCollisionFrame(
  config: ShapeCollisionConfigShape,
  cellSortAvailable: boolean,
): ShapeCollisionFrame {
  const plan = resolveShapeCollisionPlan(config);
  if (!plan.active) {
    return {
      active: false,
      reason: config.gpgpuShapeCollisionEnabled === true
        ? 'shape collision enabled but no valid shape definition resolved'
        : 'shape collision disabled',
      plan,
    };
  }
  if (!cellSortAvailable) {
    return {
      active: false,
      reason: 'cell sort unavailable: shape collision refuses to degrade to a sampled loop',
      plan,
    };
  }
  return { active: true, reason: null, plan };
}

/** The grid the shared sort is resolved on for a plan:
 *  grainsCellGrid with the support raised to maxExtent. */
export function shapeCollisionGrid(
  bounceRadius: number,
  grainDiameter: number,
  plan: ShapeCollisionPlan,
): GrainsCellGrid {
  return grainsCellGrid(bounceRadius, grainDiameter, plan.maxExtent > 0 ? plan.maxExtent : undefined);
}

/**
 * Flatten the shape table into the uniform arrays:
 * params[i] = (kindCode, radius, halfLength, bandEnd),
 * axes[i] = (localAxis.xyz, 0). Unused slots are zero.
 */
export function flattenShapeCollisionTables(shapes: readonly ShapeCollisionDef[]): {
  params: Float32Array;
  axes: Float32Array;
} {
  const params = new Float32Array(SHAPE_COLLISION_MAX_SHAPES * 4);
  const axes = new Float32Array(SHAPE_COLLISION_MAX_SHAPES * 4);
  shapes.slice(0, SHAPE_COLLISION_MAX_SHAPES).forEach((d, i) => {
    params[i * 4] = SHAPE_COLLISION_KIND_CODES[d.shape];
    params[i * 4 + 1] = d.radius;
    params[i * 4 + 2] = d.halfLength;
    params[i * 4 + 3] = d.bandEnd;
    axes[i * 4] = d.axis[0];
    axes[i * 4 + 1] = d.axis[1];
    axes[i * 4 + 2] = d.axis[2];
    axes[i * 4 + 3] = 0;
  });
  return { params, axes };
}
