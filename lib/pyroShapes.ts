/**
 * Pyro grid shaping grammar (U2-5: V6 grid-side turbulence
 * shaping — the authoring form the V6 row and Houdini §6
 * Disturbance were missing: until now the grid solver could be
 * shaped only by the global vorticity-confinement epsilon and
 * the scalar source list).
 *
 * A shaping primitive is a region of the grid — sphere, box,
 * curve (a capsule chain) or texture (a sphere footprint whose
 * weight is modulated by a procedural value-noise texture) —
 * with a smooth falloff weight, that acts on BOTH fields:
 *
 * - scalars: a signed density rate and fuel rate (positive
 *   injects, negative removes) and a temperature relaxation
 *   toward an authored target (a target below the field cools
 *   it — removal by relaxation);
 * - velocity: a relaxation toward an authored target velocity
 *   (the directional drive; a zero target damps the flow —
 *   removal) plus a solid-body swirl around an authored axis
 *   through the shape's centre (the turbulence term).
 *
 * The list is stored as one JSON config key (gpgpuPyroShapes,
 * the gpgpuPyroSources discipline): up to PYRO_SHAPE_LIST_MAX
 * primitives. Positions are normalised domain coordinates
 * [0, 1]^3 and radii / extents are fractions of the grid size,
 * so a list means the same scene at every resolution tier.
 *
 * Identity rule: an empty or invalid list is INACTIVE, and the
 * solver step is then bit-identical to the form without
 * shaping (the scalar update's shaping loop runs zero times
 * and the velocity shaping pass does not exist in the step).
 *
 * The arithmetic below is the lib twin of the GLSL in
 * components/gpgpuShaderPyroGrid.ts (PYRO_GRID_SHAPING_GLSL):
 * the weight law, the noise texture and the per-shape field
 * updates are defined once here and mirrored there; the
 * test-suite pins the pair.
 */
import { pyroGridSmoothstep } from './pyroGrid';

export const PYRO_SHAPE_LIST_MAX = 8;

/** Extra curve points beyond the start point (centre). */
export const PYRO_SHAPE_CURVE_EXTRA_POINTS_MAX = 3;

export type PyroShapeKind = 'sphere' | 'box' | 'curve' | 'texture';

export const PYRO_SHAPE_KINDS: readonly PyroShapeKind[] = [
  'sphere',
  'box',
  'curve',
  'texture',
];

/** Kind codes in the packed uniform form (uShapeParams.x). */
export const PYRO_SHAPE_KIND_CODES: Readonly<Record<PyroShapeKind, number>> = {
  sphere: 0,
  box: 1,
  curve: 2,
  texture: 3,
};

export interface PyroShapeDef {
  /** Primitive kind. */
  shape: PyroShapeKind;
  /** Centre (sphere / box / texture) or curve start point, normalised [0, 1]^3. */
  x: number;
  y: number;
  z: number;
  /** Sphere / texture radius, curve tube radius (fraction of grid size, 0.01..0.5). */
  radius: number;
  /** Box half extents (fractions of grid size, 0.01..0.5). */
  hx: number;
  hy: number;
  hz: number;
  /** Curve points after the start point (normalised [0, 1]^3, up to 3). */
  points: [number, number, number][];
  /** Soft-edge width of the weight (fraction of the domain, 0..0.25). */
  falloff: number;
  /** Density rate at weight 1 (field units/s; negative removes). */
  densityRate: number;
  /** Temperature relaxation rate toward tempTarget at weight 1 (1/s). */
  tempRate: number;
  /** Temperature the shape relaxes cells toward. */
  tempTarget: number;
  /** Fuel rate at weight 1 (field units/s; negative removes, floored at 0). */
  fuelRate: number;
  /** Velocity drive target (cells/second). */
  velX: number;
  velY: number;
  velZ: number;
  /** Relaxation rate toward the drive + swirl target velocity at weight 1 (1/s). */
  velRate: number;
  /** Swirl angular rate around the axis through the centre (1/s). */
  swirl: number;
  /** Swirl axis (normalised on sanitize; default +Y). */
  axisX: number;
  axisY: number;
  axisZ: number;
  /** Texture kind: noise cycles across the domain (1..32). */
  noiseFreq: number;
  /** Texture kind: integer noise seed (0..255). */
  noiseSeed: number;
}

export const PYRO_SHAPE_DEFAULT: PyroShapeDef = {
  shape: 'sphere',
  x: 0.5,
  y: 0.5,
  z: 0.5,
  radius: 0.125,
  hx: 0.125,
  hy: 0.125,
  hz: 0.125,
  points: [],
  falloff: 0.05,
  densityRate: 0,
  tempRate: 0,
  tempTarget: 0,
  fuelRate: 0,
  velX: 0,
  velY: 0,
  velZ: 0,
  velRate: 0,
  swirl: 0,
  axisX: 0,
  axisY: 1,
  axisZ: 0,
  noiseFreq: 4,
  noiseSeed: 0,
};

const clamp = (v: number, lo: number, hi: number, fallback: number): number =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

function sanitizeShapeKind(raw: unknown): PyroShapeKind {
  return raw === 'box' || raw === 'curve' || raw === 'texture' ? raw : 'sphere';
}

function sanitizePoints(raw: unknown): [number, number, number][] {
  if (!Array.isArray(raw)) return [];
  const out: [number, number, number][] = [];
  for (const p of raw.slice(0, PYRO_SHAPE_CURVE_EXTRA_POINTS_MAX)) {
    if (Array.isArray(p)) {
      out.push([
        clamp(p[0] as number, 0, 1, 0.5),
        clamp(p[1] as number, 0, 1, 0.5),
        clamp(p[2] as number, 0, 1, 0.5),
      ]);
    }
  }
  return out;
}

function sanitizeAxis(
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-6) || !Number.isFinite(len)) return [0, 1, 0];
  return [x / len, y / len, z / len];
}

export function sanitizePyroShape(raw: unknown): PyroShapeDef {
  const o = (raw && typeof raw === 'object')
    ? (raw as Record<string, unknown>) as Partial<PyroShapeDef>
    : {};
  const [axisX, axisY, axisZ] = sanitizeAxis(
    typeof o.axisX === 'number' && Number.isFinite(o.axisX) ? o.axisX : 0,
    typeof o.axisY === 'number' && Number.isFinite(o.axisY) ? o.axisY : 1,
    typeof o.axisZ === 'number' && Number.isFinite(o.axisZ) ? o.axisZ : 0,
  );
  return {
    shape: sanitizeShapeKind(o.shape),
    x: clamp(o.x as number, 0, 1, PYRO_SHAPE_DEFAULT.x),
    y: clamp(o.y as number, 0, 1, PYRO_SHAPE_DEFAULT.y),
    z: clamp(o.z as number, 0, 1, PYRO_SHAPE_DEFAULT.z),
    radius: clamp(o.radius as number, 0.01, 0.5, PYRO_SHAPE_DEFAULT.radius),
    hx: clamp(o.hx as number, 0.01, 0.5, PYRO_SHAPE_DEFAULT.hx),
    hy: clamp(o.hy as number, 0.01, 0.5, PYRO_SHAPE_DEFAULT.hy),
    hz: clamp(o.hz as number, 0.01, 0.5, PYRO_SHAPE_DEFAULT.hz),
    points: sanitizePoints(o.points),
    falloff: clamp(o.falloff as number, 0, 0.25, PYRO_SHAPE_DEFAULT.falloff),
    densityRate: clamp(o.densityRate as number, -1000, 1000, 0),
    tempRate: clamp(o.tempRate as number, 0, 16, 0),
    tempTarget: clamp(o.tempTarget as number, 0, 4, 0),
    fuelRate: clamp(o.fuelRate as number, -200, 200, 0),
    velX: clamp(o.velX as number, -256, 256, 0),
    velY: clamp(o.velY as number, -256, 256, 0),
    velZ: clamp(o.velZ as number, -256, 256, 0),
    velRate: clamp(o.velRate as number, 0, 16, 0),
    swirl: clamp(o.swirl as number, -16, 16, 0),
    axisX,
    axisY,
    axisZ,
    noiseFreq: clamp(o.noiseFreq as number, 1, 32, PYRO_SHAPE_DEFAULT.noiseFreq),
    noiseSeed: Math.floor(clamp(o.noiseSeed as number, 0, 255, 0)),
  };
}

/** Parse the config string. Anything invalid resolves to []. */
export function parsePyroShapes(raw: string | null | undefined): PyroShapeDef[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, PYRO_SHAPE_LIST_MAX).map(sanitizePyroShape);
}

export function pyroShapesActive(raw: string | null | undefined): boolean {
  return parsePyroShapes(raw).length > 0;
}

/** Canonical serialization: '' for an empty list. */
export function serializePyroShapes(list: readonly PyroShapeDef[]): string {
  if (!list || list.length === 0) return '';
  const clean = list.slice(0, PYRO_SHAPE_LIST_MAX).map(sanitizePyroShape);
  return JSON.stringify(clean);
}

// ---------------------------------------------------------------------------
// Geometry and weight (cell space; the GLSL twin is
// PYRO_GRID_SHAPING_GLSL in components/gpgpuShaderPyroGrid.ts).
// Cell coordinates follow the solver convention: cell i's centre
// sits at coordinate i, the valid range is [0, n - 1] per axis.
// ---------------------------------------------------------------------------

/** Cell-space centre (curve start point) of a shape at grid size n. */
export function pyroShapeCenterCells(
  def: PyroShapeDef,
  n: number,
): [number, number, number] {
  return [def.x * (n - 1), def.y * (n - 1), def.z * (n - 1)];
}

/** Cell-space radius of a shape at grid size n. */
export function pyroShapeRadiusCells(def: PyroShapeDef, n: number): number {
  return def.radius * n;
}

/** All curve points in cell space: start (centre) + authored extras. */
export function pyroShapeCurvePointsCells(
  def: PyroShapeDef,
  n: number,
): [number, number, number][] {
  const pts: [number, number, number][] = [pyroShapeCenterCells(def, n)];
  for (const p of def.points) {
    pts.push([p[0] * (n - 1), p[1] * (n - 1), p[2] * (n - 1)]);
  }
  return pts;
}

function segmentDistance(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  const pax = px - ax, pay = py - ay, paz = pz - az;
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const denom = bax * bax + bay * bay + baz * baz;
  const h = denom > 1e-6
    ? Math.min(1, Math.max(0, (pax * bax + pay * bay + paz * baz) / denom))
    : 0;
  const dx = pax - bax * h, dy = pay - bay * h, dz = paz - baz * h;
  return Math.hypot(dx, dy, dz);
}

/**
 * Signed distance from a cell to the shape's surface, in cells
 * (negative inside). The texture kind uses the sphere footprint;
 * its weight is then modulated by the noise texture.
 */
export function pyroShapeSignedDistance(
  def: PyroShapeDef,
  cell: readonly [number, number, number],
  n: number,
): number {
  const [cx, cy, cz] = pyroShapeCenterCells(def, n);
  const r = pyroShapeRadiusCells(def, n);
  if (def.shape === 'box') {
    const qx = Math.abs(cell[0] - cx) - def.hx * n;
    const qy = Math.abs(cell[1] - cy) - def.hy * n;
    const qz = Math.abs(cell[2] - cz) - def.hz * n;
    const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
    return Math.hypot(ox, oy, oz) + Math.min(Math.max(qx, Math.max(qy, qz)), 0);
  }
  if (def.shape === 'curve') {
    const pts = pyroShapeCurvePointsCells(def, n);
    let d = Infinity;
    for (let i = 0; i + 1 < pts.length; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      d = Math.min(d, segmentDistance(cell[0], cell[1], cell[2], a[0], a[1], a[2], b[0], b[1], b[2]));
    }
    if (pts.length === 1) {
      d = Math.hypot(cell[0] - cx, cell[1] - cy, cell[2] - cz);
    }
    return d - r;
  }
  // sphere / texture footprint
  return Math.hypot(cell[0] - cx, cell[1] - cy, cell[2] - cz) - r;
}

/**
 * The texture kind's procedural value noise, in [0, 1]. The
 * lattice hash uses only integer-valued arithmetic far inside
 * float32's exact range, so the GLSL twin reproduces the same
 * lattice values; interpolation is the smoothstep trilinear of
 * the eight corners. Deterministic in (cell, frequency, seed).
 */
export function pyroShapeTextureNoise(
  cell: readonly [number, number, number],
  n: number,
  frequency: number,
  seed: number,
): number {
  const span = Math.max(n - 1, 1);
  const qx = (cell[0] / span) * frequency;
  const qy = (cell[1] / span) * frequency;
  const qz = (cell[2] / span) * frequency;
  const bx = Math.floor(qx), by = Math.floor(qy), bz = Math.floor(qz);
  const fx = qx - bx, fy = qy - by, fz = qz - bz;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const sz = fz * fz * (3 - 2 * fz);
  const hash = (ix: number, iy: number, iz: number): number => {
    const h = (ix * 157 + iy * 311 + iz * 379 + seed * 743) % 1024;
    return (h < 0 ? h + 1024 : h) / 1024;
  };
  const v000 = hash(bx, by, bz);
  const v100 = hash(bx + 1, by, bz);
  const v010 = hash(bx, by + 1, bz);
  const v110 = hash(bx + 1, by + 1, bz);
  const v001 = hash(bx, by, bz + 1);
  const v101 = hash(bx + 1, by, bz + 1);
  const v011 = hash(bx, by + 1, bz + 1);
  const v111 = hash(bx + 1, by + 1, bz + 1);
  const x00 = v000 + (v100 - v000) * sx;
  const x10 = v010 + (v110 - v010) * sx;
  const x01 = v001 + (v101 - v001) * sx;
  const x11 = v011 + (v111 - v011) * sx;
  const y0 = x00 + (x10 - x00) * sy;
  const y1 = x01 + (x11 - x01) * sy;
  return y0 + (y1 - y0) * sz;
}

/**
 * The shape's weight at a cell, in [0, 1]: 1 deep inside the
 * region, 0 at falloff-width outside the surface, smoothstep
 * across the band. The texture kind multiplies by its noise.
 */
export function pyroShapeWeight(
  def: PyroShapeDef,
  cell: readonly [number, number, number],
  n: number,
): number {
  const f = Math.max(def.falloff * n, 0.001);
  const d = pyroShapeSignedDistance(def, cell, n);
  let w = 1 - pyroGridSmoothstep(-f, f, d);
  if (def.shape === 'texture') {
    w *= pyroShapeTextureNoise(cell, n, def.noiseFreq, def.noiseSeed);
  }
  return w;
}

// ---------------------------------------------------------------------------
// Per-shape field updates (the arithmetic twins of the GLSL
// shaping blocks). Both take the precomputed weight so callers
// (and the test-suite) can drive them per cell.
// ---------------------------------------------------------------------------

export interface PyroShapeScalar {
  density: number;
  temperature: number;
  fuel: number;
}

/**
 * Scalar update of one shape at one cell: signed density and
 * fuel rates (fuel floored at 0) and the temperature relaxation
 * toward the authored target. Density may go negative here —
 * the pass clamps density / temperature at 0 afterwards,
 * exactly like the shipped scalar update.
 */
export function pyroShapeApplyScalar(
  s: PyroShapeScalar,
  def: PyroShapeDef,
  weight: number,
  dt: number,
): PyroShapeScalar {
  if (!(weight > 0) || !(dt > 0)) return { ...s };
  return {
    density: s.density + def.densityRate * weight * dt,
    temperature: s.temperature
      + (def.tempTarget - s.temperature) * Math.min(1, weight * def.tempRate * dt),
    fuel: Math.max(0, s.fuel + def.fuelRate * weight * dt),
  };
}

/**
 * The velocity target of one shape at one cell (cells/second):
 * the authored drive plus the solid-body swirl term
 * swirl * (axis x (cell - centre)).
 */
export function pyroShapeVelocityTarget(
  def: PyroShapeDef,
  cell: readonly [number, number, number],
  n: number,
): [number, number, number] {
  const [cx, cy, cz] = pyroShapeCenterCells(def, n);
  const rx = cell[0] - cx, ry = cell[1] - cy, rz = cell[2] - cz;
  const sx = def.axisY * rz - def.axisZ * ry;
  const sy = def.axisZ * rx - def.axisX * rz;
  const sz = def.axisX * ry - def.axisY * rx;
  return [
    def.velX + def.swirl * sx,
    def.velY + def.swirl * sy,
    def.velZ + def.swirl * sz,
  ];
}

/**
 * Velocity update of one shape at one cell: relax toward the
 * drive + swirl target at the authored rate, scaled by the
 * weight. Walls and the speed clamp are the pass's business
 * (the same treatment as the other velocity writers).
 */
export function pyroShapeApplyVelocity(
  vel: readonly [number, number, number],
  def: PyroShapeDef,
  cell: readonly [number, number, number],
  n: number,
  weight: number,
  dt: number,
): [number, number, number] {
  if (!(weight > 0) || !(dt > 0)) return [vel[0], vel[1], vel[2]];
  const t = pyroShapeVelocityTarget(def, cell, n);
  const k = Math.min(1, weight * def.velRate * dt);
  return [
    vel[0] + (t[0] - vel[0]) * k,
    vel[1] + (t[1] - vel[1]) * k,
    vel[2] + (t[2] - vel[2]) * k,
  ];
}

// ---------------------------------------------------------------------------
// Uniform packing (supply side): the pass runner fills the
// shaping uniforms of both shaping consumers (scalar update and
// velocity shaping) from this single packing, so the two passes
// can never disagree about a shape.
// ---------------------------------------------------------------------------

export interface PyroShapePacked {
  count: number;
  /** [centreCells.xyz, radiusCells] — curve: start point + tube radius. */
  center: [number, number, number, number][];
  /** box: half extents (cells); curve: point 1; else zeros. */
  geom: [number, number, number, number][];
  /** curve: point 2 (repeats the last point when unauthored); else zeros. */
  curve: [number, number, number, number][];
  /** curve: point 3 (repeats the last point when unauthored); else zeros. */
  curve2: [number, number, number, number][];
  /** [kindCode, falloffCells, velRate, swirl] */
  params: [number, number, number, number][];
  /** [densityRate, tempRate, tempTarget, fuelRate] */
  rates: [number, number, number, number][];
  /** [velX, velY, velZ, noiseFreq] */
  vel: [number, number, number, number][];
  /** [axisX, axisY, axisZ, noiseSeed] */
  axis: [number, number, number, number][];
}

const ZERO4: [number, number, number, number] = [0, 0, 0, 0];

export function packPyroShapes(
  defs: readonly PyroShapeDef[],
  n: number,
): PyroShapePacked {
  const list = defs.slice(0, PYRO_SHAPE_LIST_MAX);
  const packed: PyroShapePacked = {
    count: list.length,
    center: [],
    geom: [],
    curve: [],
    curve2: [],
    params: [],
    rates: [],
    vel: [],
    axis: [],
  };
  for (let i = 0; i < PYRO_SHAPE_LIST_MAX; i += 1) {
    const def = list[i];
    if (!def) {
      packed.center.push([...ZERO4]);
      packed.geom.push([...ZERO4]);
      packed.curve.push([...ZERO4]);
      packed.curve2.push([...ZERO4]);
      packed.params.push([...ZERO4]);
      packed.rates.push([...ZERO4]);
      packed.vel.push([...ZERO4]);
      packed.axis.push([...ZERO4]);
      continue;
    }
    const [cx, cy, cz] = pyroShapeCenterCells(def, n);
    packed.center.push([cx, cy, cz, pyroShapeRadiusCells(def, n)]);
    if (def.shape === 'box') {
      packed.geom.push([def.hx * n, def.hy * n, def.hz * n, 0]);
      packed.curve.push([...ZERO4]);
      packed.curve2.push([...ZERO4]);
    } else if (def.shape === 'curve') {
      const pts = pyroShapeCurvePointsCells(def, n);
      const p1 = pts[Math.min(1, pts.length - 1)];
      const p2 = pts[Math.min(2, pts.length - 1)];
      const p3 = pts[Math.min(3, pts.length - 1)];
      packed.geom.push([p1[0], p1[1], p1[2], 0]);
      packed.curve.push([p2[0], p2[1], p2[2], 0]);
      packed.curve2.push([p3[0], p3[1], p3[2], 0]);
    } else {
      packed.geom.push([...ZERO4]);
      packed.curve.push([...ZERO4]);
      packed.curve2.push([...ZERO4]);
    }
    packed.params.push([
      PYRO_SHAPE_KIND_CODES[def.shape],
      Math.max(def.falloff * n, 0.001),
      def.velRate,
      def.swirl,
    ]);
    packed.rates.push([def.densityRate, def.tempRate, def.tempTarget, def.fuelRate]);
    packed.vel.push([def.velX, def.velY, def.velZ, def.noiseFreq]);
    packed.axis.push([def.axisX, def.axisY, def.axisZ, def.noiseSeed]);
  }
  return packed;
}
