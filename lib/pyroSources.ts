/**
 * Pyro grid source list (WP23 smoke rows: Houdini §6 smoke /
 * Blender smoke & flame / Maya Aero — the shared implementation).
 *
 * Until now the grid solver emitted from a single fixed source
 * (centre of the floor, radius and height from solver constants;
 * only the amounts were key-driven). This module is the authored
 * source list: up to PYRO_SOURCE_LIST_MAX sources, each with a
 * position, a radius, a density rate, an emit temperature and a
 * fuel factor, stored as one JSON config key (gpgpuPyroSources,
 * the gpgpuEmitters discipline).
 *
 * Positions are normalised domain coordinates [0, 1]^3 and radii
 * are fractions of the grid size, so a list means the same scene
 * at every resolution tier. The passes runner converts to cell
 * coordinates when it fills the shader uniforms.
 *
 * Identity rule: an empty or invalid list is INACTIVE, and the
 * runner then supplies exactly the legacy single source (floor
 * centre, pyroGridSourceRadius, the config-driven amounts), so
 * existing presets behave bit-identically.
 */
import { PYRO_GRID_EMIT_DENSITY, PYRO_GRID_SOURCE_Y } from './pyroGrid';
import type { MeshSdfGrid } from './meshSdfCollider';

export const PYRO_SOURCE_LIST_MAX = 8;

/**
 * Shared collider reference (V7 案3: authoring & representation sharing).
 * - 'none' (or omitted): authored sphere in normalised domain coordinates.
 * - 'sdf-analytic': references the analytic SDF collider (gpgpuSdfX/Y/Z,
 *   gpgpuSdfSize), converted from world space to normalised domain coordinates
 *   on the supply side.
 * - 'sdf-mesh': references the baked mesh SDF collider distance grid
 *   (gpgpuMorphObjSource via lib/meshSdfCollider.ts).
 * - 'sdf-expr': references the baked SDF expression collider distance grid
 *   (gpgpuSdfExprSource via lib/sdfExpressionCollider.ts).
 */
export type PyroSourceColliderRef = 'none' | 'sdf-analytic' | 'sdf-mesh' | 'sdf-expr';

export const PYRO_SOURCE_COLLIDER_REFS: readonly PyroSourceColliderRef[] = [
  'none',
  'sdf-analytic',
  'sdf-mesh',
  'sdf-expr',
];

export interface PyroSourceDef {
  /** Normalised domain position [0, 1]^3 (x, y up, z). */
  x: number;
  y: number;
  z: number;
  /** Radius as a fraction of the grid size (0.01..0.5). */
  radius: number;
  /** Density emission rate (cells/s scale, as PYRO_GRID_EMIT_DENSITY). */
  densityRate: number;
  /** Temperature the source relaxes cells toward. */
  emitTemp: number;
  /** Per-source multiplier on the config fuel emission (0..2). */
  fuelFactor: number;
  /** Optional shared collider reference (omitted when 'none'). */
  colliderRef?: PyroSourceColliderRef;
}

export const PYRO_SOURCE_DEFAULT: PyroSourceDef = {
  x: 0.5,
  y: PYRO_GRID_SOURCE_Y / 32,
  z: 0.5,
  radius: 0.08,
  densityRate: PYRO_GRID_EMIT_DENSITY,
  emitTemp: 1,
  fuelFactor: 1,
};

const clamp = (v: number, lo: number, hi: number, fallback: number): number =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

function sanitizeColliderRef(raw: unknown): PyroSourceColliderRef | undefined {
  if (raw === 'sdf-analytic' || raw === 'sdf-mesh' || raw === 'sdf-expr') return raw;
  return undefined;
}

export function pyroSourceColliderRef(def: Pick<PyroSourceDef, 'colliderRef'>): PyroSourceColliderRef {
  return sanitizeColliderRef(def.colliderRef) ?? 'none';
}

export function sanitizePyroSource(raw: unknown): PyroSourceDef {
  const o = (raw && typeof raw === 'object') ? (raw as Record<string, unknown>) as Partial<PyroSourceDef> : {};
  const colliderRef = sanitizeColliderRef(o.colliderRef);
  const out: PyroSourceDef = {
    x: clamp(o.x as number, 0, 1, PYRO_SOURCE_DEFAULT.x),
    y: clamp(o.y as number, 0, 1, PYRO_SOURCE_DEFAULT.y),
    z: clamp(o.z as number, 0, 1, PYRO_SOURCE_DEFAULT.z),
    radius: clamp(o.radius as number, 0.01, 0.5, PYRO_SOURCE_DEFAULT.radius),
    densityRate: clamp(o.densityRate as number, 0, 1000, PYRO_SOURCE_DEFAULT.densityRate),
    emitTemp: clamp(o.emitTemp as number, 0, 4, PYRO_SOURCE_DEFAULT.emitTemp),
    fuelFactor: clamp(o.fuelFactor as number, 0, 2, PYRO_SOURCE_DEFAULT.fuelFactor),
  };
  if (colliderRef) out.colliderRef = colliderRef;
  return out;
}

/** Parse the config string. Anything invalid resolves to []. */
export function parsePyroSources(raw: string | null | undefined): PyroSourceDef[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, PYRO_SOURCE_LIST_MAX).map(sanitizePyroSource);
}

export function pyroSourcesActive(raw: string | null | undefined): boolean {
  return parsePyroSources(raw).length > 0;
}

/** Canonical serialization: '' for an empty list. */
export function serializePyroSources(list: readonly PyroSourceDef[]): string {
  if (!list || list.length === 0) return '';
  const clean = list.slice(0, PYRO_SOURCE_LIST_MAX).map(sanitizePyroSource);
  return JSON.stringify(clean);
}

/** Cell-space centre of a source at grid size n. */
export function pyroSourceCenterCells(def: PyroSourceDef, n: number): [number, number, number] {
  return [def.x * (n - 1), def.y * (n - 1), def.z * (n - 1)];
}

/** Cell-space radius of a source at grid size n. */
export function pyroSourceRadiusCells(def: PyroSourceDef, n: number): number {
  return def.radius * n;
}

// ---------------------------------------------------------------------------
// V7 案3: Shared collider authoring & baked distance-grid representation
//
// Coordinates remain normalised domain [0, 1]^3 in the Pyro source system;
// world <-> normalised <-> cell conversions live strictly on the supply side.

/** Convert a world-space position inside [-halfExtent, +halfExtent]^3 to
 *  normalised Pyro domain coordinates [0, 1]^3 (supply-side conversion). */
export function pyroNormalizedOfWorld(
  world: readonly [number, number, number],
  halfExtent: number,
): [number, number, number] {
  if (!(halfExtent > 0) || !Number.isFinite(halfExtent)) {
    return [0.5, 0.5, 0.5];
  }
  const span = 2 * halfExtent;
  return [
    clamp((world[0] + halfExtent) / span, 0, 1, 0.5),
    clamp((world[1] + halfExtent) / span, 0, 1, 0.5),
    clamp((world[2] + halfExtent) / span, 0, 1, 0.5),
  ];
}

/** Convert a world-space radius to a normalised Pyro domain radius fraction
 *  (0.01..0.5, supply-side conversion). */
export function pyroNormalizedRadiusOfWorld(worldRadius: number, halfExtent: number): number {
  if (!(halfExtent > 0) || !Number.isFinite(halfExtent)) {
    return PYRO_SOURCE_DEFAULT.radius;
  }
  return clamp(worldRadius / (2 * halfExtent), 0.01, 0.5, PYRO_SOURCE_DEFAULT.radius);
}

/** Exact inverse of pyroGridCellOfWorld: cell coordinate in [0, n - 1]^3
 *  to world-space position inside the Pyro grid cube [-halfExtent, +halfExtent]^3. */
export function pyroWorldOfCell(
  cell: readonly [number, number, number],
  halfExtent: number,
  n: number,
): [number, number, number] {
  if (!(n > 0) || !Number.isFinite(n) || !Number.isFinite(halfExtent)) {
    return [0, 0, 0];
  }
  const span = 2 * halfExtent;
  return [
    ((cell[0] + 0.5) / n - 0.5) * span,
    ((cell[1] + 0.5) / n - 0.5) * span,
    ((cell[2] + 0.5) / n - 0.5) * span,
  ];
}

export interface PyroAnalyticColliderParams {
  gpgpuBounceRadius: number;
  gpgpuSdfX: number;
  gpgpuSdfY: number;
  gpgpuSdfZ: number;
  gpgpuSdfSize: number;
}

/** Resolve an 'sdf-analytic' Pyro source into normalised domain coordinates
 *  from the analytic SDF collider's world-space definition. Falls back to
 *  def's own coordinates when halfExtent is invalid. */
export function resolveAnalyticSdfPyroSource(
  def: PyroSourceDef,
  params: PyroAnalyticColliderParams,
): PyroSourceDef {
  const halfExtent = params.gpgpuBounceRadius;
  if (!(halfExtent > 0) || !Number.isFinite(halfExtent)) {
    return { ...def };
  }
  const [x, y, z] = pyroNormalizedOfWorld(
    [params.gpgpuSdfX, params.gpgpuSdfY, params.gpgpuSdfZ],
    halfExtent,
  );
  const radius = pyroNormalizedRadiusOfWorld(params.gpgpuSdfSize, halfExtent);
  return {
    ...def,
    x,
    y,
    z,
    radius,
  };
}

export interface PyroSdfSphereSample {
  x: number;
  y: number;
  z: number;
  radius: number;
}

interface SdfGridCacheEntry {
  halfExtent: number;
  worldScale: number;
  maxSpheres: number;
  spheres: PyroSdfSphereSample[];
}

const sdfGridSphereCache = new WeakMap<MeshSdfGrid, SdfGridCacheEntry>();

/**
 * Extract up to `maxSpheres` inscribed emission spheres in normalised Pyro
 * domain coordinates [0, 1]^3 directly from a baked signed-distance grid
 * (`MeshSdfGrid`, shared by Mesh SDF and SDF expression colliders).
 *
 * Inside the collider the signed distance is negative, and `-d` is the exact
 * inscribed-sphere radius at that voxel. A deterministic greedy pass picks
 * the deepest uncovered interior voxels and converts them from mesh-SDF
 * normalised space -> world space -> Pyro normalised domain [0, 1]^3.
 * Results are cached per `MeshSdfGrid` instance for O(1) per-frame supply.
 */
export function extractPyroSpheresFromSdfGrid(
  grid: MeshSdfGrid,
  halfExtent: number,
  worldScale: number,
  maxSpheres: number,
): PyroSdfSphereSample[] {
  const cap = Math.min(PYRO_SOURCE_LIST_MAX, Math.max(0, Math.floor(maxSpheres)));
  if (
    cap <= 0
    || !(halfExtent > 0) || !Number.isFinite(halfExtent)
    || !(worldScale > 0) || !Number.isFinite(worldScale)
    || !(grid.resolution > 0) || !(grid.sideNorm > 0) || !(grid.voxelNorm > 0)
  ) {
    return [];
  }
  const cached = sdfGridSphereCache.get(grid);
  if (
    cached
    && cached.halfExtent === halfExtent
    && cached.worldScale === worldScale
    && cached.maxSpheres === cap
  ) {
    return cached.spheres;
  }

  const n = grid.resolution;
  const h = grid.voxelNorm;
  const origin = -grid.sideNorm / 2;
  const stride = Math.max(1, Math.floor(n / 32));
  const data = grid.grid;

  const candidates: { px: number; py: number; pz: number; r: number }[] = [];
  for (let iz = 0; iz < n; iz += stride) {
    const pz = origin + (iz + 0.5) * h;
    for (let iy = 0; iy < n; iy += stride) {
      const py = origin + (iy + 0.5) * h;
      const row = n * (iy + n * iz);
      for (let ix = 0; ix < n; ix += stride) {
        const d = data[ix + row];
        if (d < 0 && Number.isFinite(d)) {
          candidates.push({
            px: origin + (ix + 0.5) * h,
            py,
            pz,
            r: -d,
          });
        }
      }
    }
  }

  const picked: { px: number; py: number; pz: number; r: number }[] = [];
  let firstRadius = 0;
  for (let k = 0; k < cap; k += 1) {
    let bestIdx = -1;
    let bestR = 0;
    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i];
      if (c.r <= bestR) continue;
      let covered = false;
      for (let j = 0; j < picked.length; j += 1) {
        const p = picked[j];
        const dx = c.px - p.px;
        const dy = c.py - p.py;
        const dz = c.pz - p.pz;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < p.r * 0.85 || dist + c.r <= p.r + 2 * h * stride) {
          covered = true;
          break;
        }
      }
      if (!covered) {
        bestR = c.r;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    if (k === 0) {
      firstRadius = bestR;
    } else if (bestR < firstRadius * 0.15) {
      break;
    }
    picked.push(candidates[bestIdx]);
  }

  const spheres: PyroSdfSphereSample[] = picked.map((p) => {
    const [x, y, z] = pyroNormalizedOfWorld(
      [p.px * worldScale, p.py * worldScale, p.pz * worldScale],
      halfExtent,
    );
    const radius = pyroNormalizedRadiusOfWorld(p.r * worldScale, halfExtent);
    return { x, y, z, radius };
  });

  sdfGridSphereCache.set(grid, { halfExtent, worldScale, maxSpheres: cap, spheres });
  return spheres;
}

export interface PyroSourceSupplyContext extends PyroAnalyticColliderParams {
  worldScale: number;
  getMeshSdfGrid?: () => MeshSdfGrid | null;
  getSdfExprGrid?: () => MeshSdfGrid | null;
}

/**
 * Supply-side resolution of `gpgpuPyroSources` (V7 案3).
 *
 * - Empty string or list with no `colliderRef`: returns the input string
 *   unchanged (zero allocations, bit-identical to legacy path).
 * - Entries with `colliderRef: 'sdf-analytic'` convert world-space analytic
 *   SDF parameters to normalised Pyro domain coordinates [0, 1]^3.
 * - Entries with `colliderRef: 'sdf-mesh'` or `'sdf-expr'` sample the shared
 *   baked `MeshSdfGrid` into normalised Pyro domain spheres (up to the
 *   remaining slots within `PYRO_SOURCE_LIST_MAX`), leaving the solver and
 *   shaders completely untouched.
 */
export function resolvePyroSourcesForSupply(
  raw: string | null | undefined,
  ctx: PyroSourceSupplyContext,
): string {
  if (!raw) return raw ?? '';
  const defs = parsePyroSources(raw);
  if (defs.length === 0) return raw;
  const hasColliderRef = defs.some((d) => pyroSourceColliderRef(d) !== 'none');
  if (!hasColliderRef) return raw;

  const fixedCount = defs.filter((d) => {
    const r = pyroSourceColliderRef(d);
    return r === 'none' || r === 'sdf-analytic';
  }).length;
  const sdfRefCount = defs.length - fixedCount;
  let remainingSdfSlots = Math.max(0, PYRO_SOURCE_LIST_MAX - fixedCount);
  let remainingSdfRefs = sdfRefCount;

  const out: PyroSourceDef[] = [];
  for (const def of defs) {
    if (out.length >= PYRO_SOURCE_LIST_MAX) break;
    const ref = pyroSourceColliderRef(def);
    if (ref === 'none') {
      out.push(def);
    } else if (ref === 'sdf-analytic') {
      const resolved = resolveAnalyticSdfPyroSource(def, ctx);
      delete resolved.colliderRef;
      out.push(resolved);
    } else {
      const budget = remainingSdfRefs > 0
        ? Math.max(1, Math.floor(remainingSdfSlots / remainingSdfRefs))
        : 0;
      remainingSdfRefs -= 1;
      const grid = ref === 'sdf-mesh'
        ? (ctx.getMeshSdfGrid ? ctx.getMeshSdfGrid() : null)
        : (ctx.getSdfExprGrid ? ctx.getSdfExprGrid() : null);
      if (grid && budget > 0) {
        const extracted = extractPyroSpheresFromSdfGrid(
          grid,
          ctx.gpgpuBounceRadius,
          ctx.worldScale,
          Math.min(budget, PYRO_SOURCE_LIST_MAX - out.length),
        );
        for (const s of extracted) {
          if (out.length >= PYRO_SOURCE_LIST_MAX) break;
          out.push(sanitizePyroSource({
            x: s.x,
            y: s.y,
            z: s.z,
            radius: s.radius,
            densityRate: def.densityRate,
            emitTemp: def.emitTemp,
            fuelFactor: def.fuelFactor,
          }));
        }
        remainingSdfSlots = Math.max(0, remainingSdfSlots - extracted.length);
      }
    }
  }

  return serializePyroSources(out);
}
