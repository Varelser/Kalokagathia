/**
 * Cross-frame cell-sort reuse — automatic control (design A,
 * stage 1). Pure CPU-side resolution: no GL work, no THREE
 * dependency (the sorted texture is an opaque token), so the
 * decision logic is unit-testable in isolation.
 *
 * Background (measured, replica records
 * design-a-staleness-record / design-a-xframe-record):
 * the frame cell sort is built from frame-start positions and
 * every consumer judges candidates by their CURRENT position,
 * so only the cell membership ages. The missed-pair fraction
 * stays tiny while the accumulated displacement since the
 * build is a small fraction of the cell width:
 *   ratio ~1.5% (within one frame)  -> missed <= 3.3e-6
 *   ratio ~6.5% (4 frames)          -> missed <= 9.4e-5
 *
 * Stage 1 control uses the THEORETICAL displacement bound —
 * effective speed cap x elapsed time since the build — which
 * needs no readback and is safe by construction. The product
 * velocity pass clamps speed to gpgpuMaxSpeed when > 0 and to
 * a hard ceiling of 350 otherwise, so the effective cap is
 * always finite. With the hard ceiling alone the bound crosses
 * the threshold within a frame and the sort is rebuilt every
 * frame (stock behaviour); reuse engages in scenes that set a
 * max speed, which is where the measured evidence applies.
 * Stage 2 (measured max speed instead of the bound) is a
 * separate decision — it needs a GPU reduction whose cost must
 * be gated against the rebuild cost it saves.
 */

/** Rebuild threshold: accumulated bound / cell width. The
 *  default sits at 2x the within-frame operating point and
 *  under half the measured 4-frame point — the safe side. */
export const SORT_REUSE_TAU = 0.03;

/** Hard cap on consecutive reuse frames, whatever the bound
 *  says: bounds drift (respawns, teleports, external writes),
 *  so no sort stands longer than this. */
export const SORT_REUSE_MAX_FRAMES = 8;

/** The velocity pass's hard speed ceiling (see the velocity
 *  tail shader: "the hard 350 ceiling and gpgpuMaxSpeed"). */
export const SORT_REUSE_HARD_SPEED_CEILING = 350;

export interface SortReuseState {
  /** The texture the last build returned (opaque token). */
  tex: unknown;
  /** Grid signature the sort was built with. */
  gridSig: string;
  /** Pool size (texSize) the sort was built for. */
  texSize: number;
  /** Identity of the position target the sort was built from
   *  (a new target means a new scene/pool: rebuild). */
  posToken: unknown;
  /** Simulated seconds accumulated since the build. */
  ageSec: number;
  /** Frames accumulated since the build. */
  frames: number;
  /** Whether the stored sort is known to stand in the pool. */
  valid: boolean;
}

export function createSortReuseState(): SortReuseState {
  return { tex: null, gridSig: '', texSize: 0, posToken: null, ageSec: 0, frames: 0, valid: false };
}

export interface SortReuseInput {
  /** The gpgpuLiquidSortReuseXFrame key. */
  enabled: boolean;
  gridSig: string;
  texSize: number;
  posToken: unknown;
  /** This frame's dt in seconds (<= 0 forces a build). */
  dt: number;
  /** gpgpuMaxSpeed (0 = unlimited -> hard ceiling applies). */
  maxSpeed: number;
  /** The sort grid's cell size. */
  cellSize: number;
}

export function effectiveSpeedCap(maxSpeed: number): number {
  return maxSpeed > 0
    ? Math.min(maxSpeed, SORT_REUSE_HARD_SPEED_CEILING)
    : SORT_REUSE_HARD_SPEED_CEILING;
}

/** The accumulated theoretical displacement bound as a
 *  fraction of the cell width, for a sort of the given age. */
export function sortReuseRatio(ageSec: number, maxSpeed: number, cellSize: number): number {
  if (!(cellSize > 0)) return Infinity;
  return (effectiveSpeedCap(maxSpeed) * ageSec) / cellSize;
}

/**
 * Decide whether this frame may reuse the stored sort.
 * Returns 'reuse' only while every guard holds; the caller
 * MUST call `noteSortBuilt` after an actual build and
 * `noteSortReused` after an actual reuse, and
 * `invalidateSortReuse` whenever the pool's content stops
 * being the stored sort for any other reason.
 */
export function decideSortReuse(state: SortReuseState, input: SortReuseInput): 'build' | 'reuse' {
  if (!input.enabled) return 'build';
  if (!state.valid || state.tex === null) return 'build';
  if (state.gridSig !== input.gridSig) return 'build';
  if (state.texSize !== input.texSize) return 'build';
  if (state.posToken !== input.posToken) return 'build';
  if (!(input.dt > 0)) return 'build';
  if (state.frames >= SORT_REUSE_MAX_FRAMES) return 'build';
  const ratio = sortReuseRatio(state.ageSec + input.dt, input.maxSpeed, input.cellSize);
  return ratio < SORT_REUSE_TAU ? 'reuse' : 'build';
}

export function noteSortBuilt(
  state: SortReuseState,
  tex: unknown,
  gridSig: string,
  texSize: number,
  posToken: unknown,
): void {
  state.tex = tex;
  state.gridSig = gridSig;
  state.texSize = texSize;
  state.posToken = posToken;
  state.ageSec = 0;
  state.frames = 0;
  state.valid = tex !== null && tex !== undefined;
}

export function noteSortReused(state: SortReuseState, dt: number): void {
  state.ageSec += dt;
  state.frames += 1;
}

export function invalidateSortReuse(state: SortReuseState): void {
  state.valid = false;
  state.tex = null;
  state.ageSec = 0;
  state.frames = 0;
}
