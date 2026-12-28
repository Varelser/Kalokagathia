// U4-1m: the quantity-B state record and the FLIP 3D residency
// readout.
//
// Quantity B (J-1 / Q8) is the logical cell count Nx*Ny*Nz of
// the main liquid's 3D FLIP grid that actually STEPPED. Its
// evidence is four values kept apart:
//
//   requested — the config value (0 = automatic),
//   resolved  — what the resolution decision returned,
//   allocated — the resolution the live grid was BUILT at
//               (written where it is built and torn down, never
//               copied from the decision),
//   stepped   — the resolution of the grid that completed a step
//               (0 until this grid has stepped; allocation alone
//               is not a step).
//
// Each value is the size of one grid: a plain number N for a
// cube (N per axis), the triple [Nx, Ny, Nz] when the axes
// differ. The triple is never folded into one number, so an
// anisotropic grid cannot read as "N per axis"; its product is
// reported beside it (steppedCells). The product's own grids are
// all cubes today.
//
// The record is kept per route: while the WebGPU route steps,
// the WebGL targets can stay allocated beside it (the G4
// measurement), so one shared record would let the idle route's
// values stand in for the stepping route's.
//
// Pure observation: nothing in the solver, the resolution
// decision or the budget guard reads this module. It is module
// state with the registry's own single-scene premise (the
// flip3d:* / wgpu:flipGrid ids carry no instance suffix).

import type { Flip3dExtendedBlockedReason, Flip3dResolutionReason } from './flip3d';
import type { GpuStateAccountingSnapshot, GpuStateEntry } from './gpuStateAccounting';

export type Flip3dGridRoute = 'webgl' | 'webgpu';

/** [Nx, Ny, Nz] in cells. */
export type Flip3dGridAxes = readonly [number, number, number];

/** A grid's size: N for a cube, the three axes otherwise. */
export type Flip3dGridSize = number | Flip3dGridAxes;

/** One spelling per grid: three equal axes become the plain
 *  number, anything else a frozen copy of the triple. */
export function normalizeFlip3dGridSize(size: Flip3dGridSize): Flip3dGridSize {
  if (typeof size === 'number') return size;
  const [nx, ny, nz] = size;
  return nx === ny && ny === nz ? nx : Object.freeze([nx, ny, nz] as const);
}

/** The three axes of a grid, cube or not. */
export function flip3dGridAxes(size: Flip3dGridSize): Flip3dGridAxes {
  return typeof size === 'number' ? [size, size, size] : size;
}

function sameGridSize(a: Flip3dGridSize, b: Flip3dGridSize): boolean {
  const bAxes = flip3dGridAxes(b);
  return flip3dGridAxes(a).every((n, axis) => n === bAxes[axis]);
}

export interface Flip3dQuantityBRecord {
  route: Flip3dGridRoute;
  requested: Flip3dGridSize;
  resolved: Flip3dGridSize;
  allocated: Flip3dGridSize;
  stepped: Flip3dGridSize;
  /** Steps completed by the live grid (0 again after a rebuild).
   *  Two readings give the steps inside an interval. */
  framesStepped: number;
  /** The decision's own fallback reason ('' = none). */
  reason: Flip3dResolutionReason;
  /** Why the extended path stayed closed ('' = it did not). */
  extendedBlockedReason: Flip3dExtendedBlockedReason;
}

const emptyRecord = (route: Flip3dGridRoute): Flip3dQuantityBRecord => ({
  route,
  requested: 0,
  resolved: 0,
  allocated: 0,
  stepped: 0,
  framesStepped: 0,
  reason: '',
  extendedBlockedReason: '',
});

const records: Record<Flip3dGridRoute, Flip3dQuantityBRecord> = {
  webgl: emptyRecord('webgl'),
  webgpu: emptyRecord('webgpu'),
};

/** Record the decision's outcome at the call site that decided,
 *  and hand the same wiring back so the call can stay inline. */
export function recordFlip3dGridDecision<T extends {
  decision: {
    requested: Flip3dGridSize;
    resolved: Flip3dGridSize;
    route: Flip3dGridRoute;
    reason: Flip3dResolutionReason;
  };
  extendedBlockedReason: Flip3dExtendedBlockedReason;
}>(wiring: T): T {
  const rec = records[wiring.decision.route];
  rec.requested = normalizeFlip3dGridSize(wiring.decision.requested);
  rec.resolved = normalizeFlip3dGridSize(wiring.decision.resolved);
  rec.reason = wiring.decision.reason;
  rec.extendedBlockedReason = wiring.extendedBlockedReason;
  return wiring;
}

/** The live grid was built at `resolution` (0 = torn down). A
 *  new grid has not stepped, so the stepped side restarts. */
export function noteFlip3dGridAllocated(route: Flip3dGridRoute, resolution: Flip3dGridSize): void {
  const rec = records[route];
  rec.allocated = normalizeFlip3dGridSize(resolution);
  rec.stepped = 0;
  rec.framesStepped = 0;
}

/** One step completed on the grid of this resolution. */
export function noteFlip3dGridStepped(
  route: Flip3dGridRoute,
  resolution: Flip3dGridSize,
  framesStepped: number,
): void {
  const rec = records[route];
  rec.stepped = normalizeFlip3dGridSize(resolution);
  rec.framesStepped = framesStepped;
}

export function getFlip3dQuantityB(route: Flip3dGridRoute): Flip3dQuantityBRecord {
  return { ...records[route] };
}

/** Logical cells Nx * Ny * Nz (N^3 for a cube); 0 unless every
 *  axis is positive. */
export function flip3dLogicalCells(resolution: Flip3dGridSize): number {
  const [nx, ny, nz] = flip3dGridAxes(resolution);
  return nx > 0 && ny > 0 && nz > 0 ? nx * ny * nz : 0;
}

/** J-1's reading: the four values are equal (axis by axis, so an
 *  equal product alone is not equality), the grid stepped, and no
 *  fallback reason is recorded. A request of 0 (automatic) is
 *  compared by its effective value: the tier default the decision
 *  resolved stands in as the specified value, and
 *  'auto-tier-default' is that request's normal outcome rather
 *  than a fallback. The record itself keeps requested = 0. */
export function flip3dQuantityBCounted(rec: Flip3dQuantityBRecord): boolean {
  const automatic = rec.requested === 0 && rec.reason === 'auto-tier-default';
  const specified = automatic ? rec.resolved : rec.requested;
  return flip3dLogicalCells(rec.stepped) > 0
    && sameGridSize(specified, rec.resolved)
    && sameGridSize(rec.resolved, rec.allocated)
    && sameGridSize(rec.allocated, rec.stepped)
    && (automatic || rec.reason === '')
    && rec.extendedBlockedReason === '';
}

/** The scene's quantity B: ONE grid and its logical cells. */
export interface Flip3dSceneQuantityB {
  /** The counted grid's size (its axes when they differ);
   *  0 = no grid reached. */
  grid: Flip3dGridSize;
  /** The product Nx * Ny * Nz of that grid. */
  cells: number;
}

/** Whether a route's grid stepped between two readings of it: its
 *  counter grew, or restarted on a grid built in between. (A
 *  same-size rebuild that lands on exactly the old count cannot
 *  be told from no step and is not counted.) */
function steppedBetween(before: Flip3dQuantityBRecord, after: Flip3dQuantityBRecord): boolean {
  if (after.framesStepped <= 0) return false;
  return after.framesStepped !== before.framesStepped
    || !sameGridSize(before.allocated, after.allocated);
}

/** Quantity B of one scene, from the readings taken over an
 *  observation interval (oldest first, both routes in one list).
 *
 *  Each route's first reading only opens its interval; a later
 *  one takes part when the route's grid stepped since the reading
 *  before it. A grid left over from before the interval (the idle
 *  route, or the last 3D grid after a switch to 2D) keeps its old
 *  four values, so without this it would still look counted. A
 *  list with a single reading per route therefore gives 0.
 *
 *  The grids that reach (flip3dQuantityBCounted) are never added
 *  up: the same grid seen again, on either route, is the same
 *  one, and of grids that differ in size the one with the most
 *  cells is the scene's (the earlier one on a tie). */
export function flip3dSceneQuantityB(readings: readonly Flip3dQuantityBRecord[]): Flip3dSceneQuantityB {
  const previous: Partial<Record<Flip3dGridRoute, Flip3dQuantityBRecord>> = {};
  let scene: Flip3dSceneQuantityB = { grid: 0, cells: 0 };
  for (const rec of readings) {
    const before = previous[rec.route];
    previous[rec.route] = rec;
    if (!before || !steppedBetween(before, rec) || !flip3dQuantityBCounted(rec)) continue;
    const cells = flip3dLogicalCells(rec.stepped);
    if (cells > scene.cells) scene = { grid: normalizeFlip3dGridSize(rec.stepped), cells };
  }
  return scene;
}

export interface Flip3dRouteResidency {
  entries: number;
  bytes: number;
}

export interface Flip3dResidency {
  /** Every flip3d:* entry (grid faces, affine pair, reseed). */
  webgl: Flip3dRouteResidency & {
    gridBytes: number;
    affineBytes: number;
    reseedBytes: number;
  };
  /** wgpu:flipGrid. */
  webgpu: Flip3dRouteResidency;
  /** Both routes hold a FLIP 3D grid at the same time. */
  dual: boolean;
}

/** The reseed helper's ids: this prefix + the target's role, one
 *  entry per render target (flip3d:reseed:count, ...). */
export const FLIP3D_RESEED_ACCOUNTING_PREFIX = 'flip3d:reseed:';

/** Split the registry's FLIP 3D entries by route. */
export function flip3dResidency(entries: readonly GpuStateEntry[]): Flip3dResidency {
  const webgl = { entries: 0, bytes: 0, gridBytes: 0, affineBytes: 0, reseedBytes: 0 };
  const webgpu = { entries: 0, bytes: 0 };
  for (const entry of entries) {
    if (entry.id === 'wgpu:flipGrid') {
      webgpu.entries += 1;
      webgpu.bytes += entry.bytes;
    } else if (entry.id.startsWith('flip3d:')) {
      webgl.entries += 1;
      webgl.bytes += entry.bytes;
      if (entry.id.startsWith(FLIP3D_RESEED_ACCOUNTING_PREFIX)) webgl.reseedBytes += entry.bytes;
      else if (entry.id.startsWith('flip3d:affine')) webgl.affineBytes += entry.bytes;
      else webgl.gridBytes += entry.bytes;
    }
  }
  return { webgl, webgpu, dual: webgl.gridBytes > 0 && webgpu.bytes > 0 };
}

export interface Flip3dStateReport {
  quantityB: Record<Flip3dGridRoute, Flip3dQuantityBRecord & {
    /** The product; `stepped` beside it carries the axes. */
    steppedCells: number;
    counted: boolean;
  }>;
  residency: Flip3dResidency;
  /** The registry totals the G4 frame recorded, from the same
   *  reading, so both sides can be compared directly. */
  accounting: Pick<
    GpuStateAccountingSnapshot,
    'entries' | 'totalBytes' | 'evolvingBytes' | 'byCategory'
  >;
}

export function buildFlip3dStateReport(
  entries: readonly GpuStateEntry[],
  snapshot: GpuStateAccountingSnapshot,
): Flip3dStateReport {
  const side = (route: Flip3dGridRoute) => {
    const rec = getFlip3dQuantityB(route);
    return {
      ...rec,
      steppedCells: flip3dLogicalCells(rec.stepped),
      counted: flip3dQuantityBCounted(rec),
    };
  };
  return {
    quantityB: { webgl: side('webgl'), webgpu: side('webgpu') },
    residency: flip3dResidency(entries),
    accounting: {
      entries: snapshot.entries,
      totalBytes: snapshot.totalBytes,
      evolvingBytes: snapshot.evolvingBytes,
      byCategory: snapshot.byCategory,
    },
  };
}
