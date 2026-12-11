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
 *
 * Advance gain (C1 wiring, PERF30 recalibration): the bound's
 * time axis must be measured in the units the position pass
 * actually integrates. While the DFSPH solve stands, the
 * position advance totals vel * dt (the wiring resolves
 * uSpeed to 1/60), so the gain is 1. While the solve does
 * not stand, the main position pass advances
 * pos += vel * dt * speed * 60 with vel in world-per-frame
 * units, so the same cap permits 60 * speed times more
 * displacement per second and the gain is 60 * speed. The
 * caller passes each frame's gain (SortReuseInput.advanceGain)
 * and the state accumulates dt * gain, so a sort that ages
 * across a mode switch carries each frame's own gain — the
 * mode-conditional recalibration of record
 * (PERF30_RECALIBRATION_20261209). The gain defaults to 1,
 * the solver convention the stage-1 evidence was measured
 * against.
 *
 * FX correction (C1B, PERF30_C1_SECTION13_CHECK_20261209):
 * the rule velocity-effects block writes |vel| AFTER the
 * clamps this cap premise rests on (scale -> cap -> align
 * -> rand, ahead of only the target-speed block, which
 * closes reuse outright). While that pass stands, the cap
 * on the velocity the position pass integrates is
 * C' = min(C x S, fxCap) for the matched rules' aggregate
 * scale S and cap fxCap. The static bound of that
 * aggregate over the live rule list (the product of the
 * amplifying vel-scale factors; the smallest vel-cap max)
 * restores the premise in the recalibration's own shape,
 * and the caller hands it in as SortReuseInput.speedCap
 * via resolveSortReuseSpeedCap. It cannot travel through
 * maxSpeed: effectiveSpeedCap clamps its input to the
 * hard 350 ceiling — the velocity pass's own pre-effects
 * clamp — while the effects block sits behind that clamp,
 * so C' legitimately exceeds 350 (C = 350, S = 8 gives
 * 2800) and routing it through maxSpeed would silently
 * re-clamp the correction away exactly where it matters.
 *
 * Reuse-rate accounting (C3, PERF30-C3-REUSE-RATE): the
 * decision above says what SHOULD happen on a frame; the
 * stats section at the bottom of this module counts what
 * DID happen — how many live decisions reused, how many
 * built, and how often a standing sort was discarded
 * outside a decision — so the reuse rate the default-on
 * ruling rests on can be read back from a running scene
 * (through the perfKit pass-timing snapshot) instead of
 * only from offline replicas. The accounting never feeds
 * the decision: it is a few integer adds per decided
 * frame, always on, and the exposure is diag-gated.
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
  /** Bound-time accumulated since the build: each reused
   *  frame adds dt x that frame's advance gain, so
   *  effectiveSpeedCap * ageSec is the accumulated
   *  displacement bound in world units. With the gain at
   *  its default of 1 this is plain simulated seconds. */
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
  /** This frame's position-advance gain: how many bound
   *  seconds one real second of dt buys. 1 while the DFSPH
   *  solve stands (advance = vel * dt); 60 * gpgpuSpeed
   *  while it does not (advance = vel * dt * speed * 60).
   *  Defaults to 1. A non-finite gain closes reuse (the
   *  bound is undefined, so every frame builds); a negative
   *  gain is read by magnitude. */
  advanceGain?: number;
  /** An already-effective speed cap for this frame, in the
   *  same world-per-frame units effectiveSpeedCap returns,
   *  used verbatim in place of effectiveSpeedCap(maxSpeed)
   *  when provided. It exists separately from maxSpeed
   *  because effectiveSpeedCap clamps its input to the
   *  hard 350 ceiling, while the rule velocity-effects
   *  block writes after that clamp, so the cap it restores
   *  (resolveSortReuseSpeedCap) can exceed 350 and would
   *  be silently re-clamped away if routed through
   *  maxSpeed. Undefined keeps the stock resolution; NaN
   *  falls back to it; a negative value reads as 0. */
  speedCap?: number;
}

/** The static bound of the rule velocity-effects
 *  aggregate over a rule list, as the live rule module
 *  resolves it (liveRuleVelFxSpeedBound): the product of
 *  the amplifying vel-scale factors bounds the matched
 *  aggregate scale S, and capFloor is the smallest max
 *  among only the vel-cap rules PROVEN to bind every
 *  particle (unconditional target and condition — the
 *  strict reading, PERF30-C1C-FXSTRICT), +Infinity when
 *  there are none. A vel-cap that binds only some
 *  particles is never credited here: a particle it
 *  misses keeps the un-capped aggregate, so crediting
 *  it would let the composed cap understate that
 *  particle's true cap. Declared here structurally so
 *  this module stays free of the rule engine. */
export interface SortReuseFxBound {
  scaleBound: number;
  capFloor: number;
}

/** The effective speed cap for a frame whose velocity
 *  the rule velocity-effects block may have written:
 *  C' = min(C x scaleBound, capFloor) with
 *  C = effectiveSpeedCap(maxSpeed). Because scaleBound
 *  bounds every particle's aggregate scale and capFloor
 *  bounds every particle's aggregate cap (the strict
 *  reading — see SortReuseFxBound), C' is a proven
 *  upper bound for EVERY particle's post-effects speed,
 *  not a scene-wide average. With no bound (or an
 *  identity bound — no amplifying vel-scale rule and no
 *  provably-uniform vel-cap rule) this is exactly
 *  effectiveSpeedCap, so a rule-free scene decides
 *  exactly as stock. */
export function resolveSortReuseSpeedCap(
  maxSpeed: number,
  fxBound?: SortReuseFxBound | null,
): number {
  const cap = effectiveSpeedCap(maxSpeed);
  if (!fxBound) return cap;
  return Math.min(cap * fxBound.scaleBound, fxBound.capFloor);
}

/** Resolve a frame's advance gain to the value the bound
 *  arithmetic uses: undefined -> 1 (the solver convention),
 *  non-finite -> Infinity (reuse can never stand), negative
 *  -> its magnitude (the bound cares about distance, not
 *  direction). */
export function resolveSortReuseAdvanceGain(gain: number | undefined): number {
  if (gain === undefined) return 1;
  if (!Number.isFinite(gain)) return Infinity;
  return Math.abs(gain);
}

export function effectiveSpeedCap(maxSpeed: number): number {
  return maxSpeed > 0
    ? Math.min(maxSpeed, SORT_REUSE_HARD_SPEED_CEILING)
    : SORT_REUSE_HARD_SPEED_CEILING;
}

/** The accumulated theoretical displacement bound as a
 *  fraction of the cell width, for a sort of the given age. */
export function sortReuseRatio(ageSec: number, maxSpeed: number, cellSize: number): number {
  return sortReuseRatioForCap(ageSec, effectiveSpeedCap(maxSpeed), cellSize);
}

function sortReuseRatioForCap(ageSec: number, cap: number, cellSize: number): number {
  if (!(cellSize > 0)) return Infinity;
  return (cap * ageSec) / cellSize;
}

/** The cap the decision's bound arithmetic uses: the
 *  caller's already-effective speedCap when one is
 *  provided (see SortReuseInput.speedCap), otherwise the
 *  stock effectiveSpeedCap(maxSpeed). */
function resolveSortReuseInputCap(input: SortReuseInput): number {
  if (typeof input.speedCap === 'number' && !Number.isNaN(input.speedCap)) {
    return Math.max(0, input.speedCap);
  }
  return effectiveSpeedCap(input.maxSpeed);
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
  const ratio = sortReuseRatioForCap(
    state.ageSec + input.dt * resolveSortReuseAdvanceGain(input.advanceGain),
    resolveSortReuseInputCap(input),
    input.cellSize,
  );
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

export function noteSortReused(state: SortReuseState, dt: number, advanceGain = 1): void {
  state.ageSec += dt * resolveSortReuseAdvanceGain(advanceGain);
  state.frames += 1;
}

export function invalidateSortReuse(state: SortReuseState): void {
  state.valid = false;
  state.tex = null;
  state.ageSec = 0;
  state.frames = 0;
}

// ---------------------------------------------------------------------------
// Reuse-rate accounting (C3, unit PERF30-C3-REUSE-RATE)
//
// A "decision" here is one decideSortReuse call whose
// outcome was live — the reuse key's full premise held
// (enabled), so the frame genuinely chose between reusing
// the standing sort and building a new one. Frames that
// build because the key is off (or a premise-breaker
// closed reuse) are NOT decisions: counting them would
// pin the rate at 0 in exactly the scenes where reuse is
// not in play, and say nothing about the scenes where it
// is. An invalidation — a standing sort discarded outside
// a decision (the pool was rewritten, the sort stopped
// being wanted) — is counted separately and never enters
// the rate's denominator: the pool being rewritten from
// outside is not a decision failing.
//
// The stats are deliberately separate from SortReuseState:
// the state is the decision's working memory (it resets
// on every build), the stats are the cumulative record
// (they never reset while the pool lives). The wiring
// records at the decision's note site — the only place
// build / reuse / invalidate outcomes are all known —
// and publishes the most recently active pool's stats
// for the perfKit snapshot readout. Recording is a few
// integer adds; nothing here reads back into the
// decision, so the accounting cannot change a verdict.
// ---------------------------------------------------------------------------

/** Decisions held by the recent-window rate. Fixed at
 *  implementation time (draft §1.3): long enough to cover
 *  ~10 s of decided frames at 60 fps, short enough that a
 *  scene change shows up in the window promptly. */
export const SORT_REUSE_STATS_WINDOW = 600;

export interface SortReuseStats {
  /** Live decisions that built a new sort. */
  builds: number;
  /** Live decisions that reused the standing sort. */
  reuses: number;
  /** Standing sorts discarded outside a decision. Never
   *  part of the rate's denominator. */
  invalidations: number;
  /** Live decisions recorded: builds + reuses. This is
   *  the accounting's own clock — every recorded event is
   *  stamped against it (see updatedDecision). */
  decisions: number;
  /** Decision-clock value at the most recent recorded
   *  event (build, reuse, or invalidation): the freshness
   *  stamp the readout carries. An invalidation between
   *  decisions stamps the decision count as of that
   *  moment, so a reader can tell "no decision since"
   *  apart from "nothing ever recorded" (0). */
  updatedDecision: number;
  /** Ring of the most recent window outcomes
   *  (1 = reuse, 0 = build), oldest at windowHead once
   *  the ring is full. Bookkeeping for the window rate;
   *  exposed in the module's flat-state style. */
  windowOutcomes: Uint8Array;
  /** Next write position in windowOutcomes. */
  windowHead: number;
  /** Outcomes currently held (<= SORT_REUSE_STATS_WINDOW). */
  windowCount: number;
  /** Reuses among the held outcomes. */
  windowReuses: number;
}

export function createSortReuseStats(): SortReuseStats {
  return {
    builds: 0,
    reuses: 0,
    invalidations: 0,
    decisions: 0,
    updatedDecision: 0,
    windowOutcomes: new Uint8Array(SORT_REUSE_STATS_WINDOW),
    windowHead: 0,
    windowCount: 0,
    windowReuses: 0,
  };
}

function pushSortReuseWindow(stats: SortReuseStats, reuse: boolean): void {
  if (stats.windowCount >= SORT_REUSE_STATS_WINDOW) {
    // The ring is full: windowHead is the oldest outcome.
    if (stats.windowOutcomes[stats.windowHead] === 1) stats.windowReuses -= 1;
  } else {
    stats.windowCount += 1;
  }
  stats.windowOutcomes[stats.windowHead] = reuse ? 1 : 0;
  if (reuse) stats.windowReuses += 1;
  stats.windowHead = (stats.windowHead + 1) % SORT_REUSE_STATS_WINDOW;
}

/** Record a live decision that built. Callers record a
 *  build only for a decision that was live (see the
 *  section header): a stock build under a closed premise
 *  is not a decision outcome. */
export function recordSortReuseBuild(stats: SortReuseStats): void {
  stats.builds += 1;
  stats.decisions += 1;
  pushSortReuseWindow(stats, false);
  stats.updatedDecision = stats.decisions;
}

/** Record a live decision that reused the standing sort.
 *  A 'reuse' verdict is only reachable while the premise
 *  held, so no liveness gate is needed on this side. */
export function recordSortReuseReuse(stats: SortReuseStats): void {
  stats.reuses += 1;
  stats.decisions += 1;
  pushSortReuseWindow(stats, true);
  stats.updatedDecision = stats.decisions;
}

/** Record a standing sort discarded outside a decision.
 *  The caller gates this on the discarded sort actually
 *  standing (state.valid): repeated discards of an
 *  already-invalid state are not events. */
export function recordSortReuseInvalidation(stats: SortReuseStats): void {
  stats.invalidations += 1;
  stats.updatedDecision = stats.decisions;
}

/** The cumulative reuse rate, reuses / decisions, or
 *  null while no live decision has been recorded. */
export function sortReuseRate(stats: SortReuseStats): number | null {
  return stats.decisions > 0 ? stats.reuses / stats.decisions : null;
}

/** The reuse rate over the most recent window of
 *  decisions, or null while the window is empty. */
export function sortReuseWindowRate(stats: SortReuseStats): number | null {
  return stats.windowCount > 0 ? stats.windowReuses / stats.windowCount : null;
}

// The bridge the snapshot readout reads through: the
// wiring publishes the stats of the pool that most
// recently recorded an event, and lib/perfKit/perf-kit.ts
// shapes them into the pass-timing snapshot while the
// diag surface is armed. A module-level slot mirrors how
// lib/gpuTimestampDiag.ts holds its diag state for the
// same snapshot; with several pools the readout follows
// the active one, which is the scene on screen.
let publishedSortReuseStats: SortReuseStats | null = null;

export function publishSortReuseStats(stats: SortReuseStats | null): void {
  publishedSortReuseStats = stats;
}

export function getSortReuseStats(): SortReuseStats | null {
  return publishedSortReuseStats;
}
