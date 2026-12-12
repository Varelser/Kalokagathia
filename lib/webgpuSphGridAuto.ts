/**
 * Adaptive SPH grid — automatic engagement (C-group C6,
 * unit CGROUP-C6-SPH-GRID-AUTO). Pure CPU-side resolution:
 * no GPU dependency (the grid is identified by its plan
 * key), so the decision logic is unit-testable in
 * isolation. Mirrors the shape of lib/gpgpuSortReuse.ts
 * (C1) and lib/gpgpuMetaballSkip.ts (C5).
 *
 * Background: the stage-1 adaptive grid
 * (lib/webgpuSphGrid.ts) replaces the velocity pass's
 * strided sample supply with a true neighbour supply, but
 * only under the manual opt-in key
 * gpgpuSphAdaptiveEnabled. The grid build drops
 * registrations past a cell's capacity (counted in the
 * stats block), and the force path does NOT judge those
 * drops: an overflowed cell contributes only its first
 * `cap` slots. The grid supply is therefore equivalent to
 * the full neighbour set only in scenes where the last
 * build dropped nothing (drop = 0) — the calibration
 * (SPH_GRID_DENSITY_SCALE x SPH_GRID_DENSITY_TRIM, fixed
 * by the column-32 ladder) matches the density
 * expectation, and at drop = 0 the 27-cell scan covers
 * every neighbour. Bit identity against the sampled form
 * is NOT claimed (the summation set and order differ);
 * bit identity IS claimed against the manual-ON form,
 * which runs the same supply and the same shader.
 *
 * This module is the premise monitor for the automatic
 * mode (key gpgpuSphAdaptiveAutoEnabled, default off).
 * Three phases per scene:
 *   probing  — the grid is built as a probe, but the
 *              supply stays the stock sampled form (the
 *              safe side) until a consumed stats readback
 *              confirms drop = 0;
 *   promoted — the supply is the grid; monitoring
 *              continues on every build;
 *   latched  — a readback observed drop > 0: the supply
 *              is fixed to the stock form and the probe
 *              builds stop, for the rest of the scene.
 * A scene boundary (plan key change) re-enters probing.
 * The drop observation is asynchronous (fire-and-forget
 * readback), so the value judged here is always at
 * least one step old — the same accepted lag shape as
 * the liquid adaptive control (C2). The stats cache is
 * overwrite-style (the newest consumed readback wins),
 * so the monitor judges the newest evidence; an
 * observation belongs to the scene only while the
 * standing grid's own plan key matches the scene's.
 * While the grid is being built but readbacks stop
 * advancing, the premise is unknown: a promoted scene
 * falls back to the stock supply and re-probes (the
 * freshness guard).
 *
 * The manual key bypasses this module entirely (the
 * wiring keeps the stock stage-1 block for it), and with
 * both keys off the wiring never calls here — behaviour
 * is bit-identical to the pre-unit product.
 */

/** Consecutive steps without a stats readback landing
 * (while the scene's grid stands) before a promoted
 * scene's premise is treated as unknown and the supply
 * falls back to the stock form. Readbacks are queued on
 * every build step (while none is pending), so a stall
 * of this many steps is far outside the normal
 * one-to-two-step lag. */
export const SPH_GRID_AUTO_STALE_LIMIT = 3;

export type SphGridAutoPhase = 'probing' | 'promoted' | 'latched';

export interface SphGridAutoState {
  /** Current phase of the monitor. */
  phase: SphGridAutoPhase;
  /** Plan key of the scene the state belongs to (null
   * before the first decision). A different key on the
   * next decision is a scene boundary. */
  planKey: string | null;
  /** Whether the freshness bookkeeping has anchored to
   * the scene's grid (the first decision that sees the
   * scene's own grid standing). Before the anchor, the
   * readback counter belongs to another scene's grid
   * and is not comparable. */
  anchored: boolean;
  /** statsCache.readbacks of the scene's grid as of the
   * last judged observation. */
  judgedReadbacks: number;
  /** Consecutive decisions with the scene's grid
   * standing but no readback progress (the freshness
   * guard's input). */
  staleSteps: number;
  /** Supply switches within the current scene
   * (promotion, latch from promoted, staleness
   * fallback). A drop latch out of probing never
   * switched the supply and does not count. */
  switches: number;
  /** Probe builds encoded under the automatic mode. */
  builds: number;
  /** Steps whose velocity pass used the grid supply
   * under the automatic mode. */
  gridSupplySteps: number;
}

export function createSphGridAutoState(): SphGridAutoState {
  return {
    phase: 'probing',
    planKey: null,
    anchored: false,
    judgedReadbacks: 0,
    staleSteps: 0,
    switches: 0,
    builds: 0,
    gridSupplySteps: 0,
  };
}

export interface SphGridAutoInput {
  /** Resolved manual key (gpgpuSphAdaptiveEnabled). */
  manualOn: boolean;
  /** Resolved automatic key
   * (gpgpuSphAdaptiveAutoEnabled). */
  autoOn: boolean;
  /** sphGridPlanKey of the plan this step would build. */
  planKey: string;
  /** Plan key of the grid currently standing in the
   * compute state (null while no grid stands). An
   * observation is judged only while this equals
   * `planKey` — a grid from a previous scene reports on
   * that scene, not this one. */
  gridPlanKey: string | null;
  /** Overflow drops of the standing grid's last
   * consumed stats readback, or null while it has
   * consumed none. */
  lastDrops: number | null;
  /** statsCache.readbacks of the standing grid (0 while
   * no grid stands). */
  readbacks: number;
}

export interface SphGridAutoDecision {
  /** Encode the grid build (and the judge, which
   * follows the build) this step. */
  build: boolean;
  /** Run the velocity pass's grid variant this step. */
  gridSupply: boolean;
  /** True when the monitor is bypassed (manual key on,
   * or automatic key off): the decision then simply
   * mirrors the manual resolution and the state has
   * been reset for the next engagement. */
  bypass: boolean;
}

function resetScene(state: SphGridAutoState): void {
  state.phase = 'probing';
  state.anchored = false;
  state.judgedReadbacks = 0;
  state.staleSteps = 0;
  state.switches = 0;
}

/**
 * Decide one step. Mutates only the monitor state (the
 * phase machine and the freshness bookkeeping); the
 * build / supply counters are recorded separately via
 * noteSphGridAutoStep once the wiring knows what was
 * actually encoded (an ensure failure builds nothing).
 */
export function decideSphGridAuto(
  state: SphGridAutoState,
  input: SphGridAutoInput,
): SphGridAutoDecision {
  // Bypass: the manual key owns the gate (the wiring
  // runs the stock stage-1 block), and with the
  // automatic key off the monitor must leave no trace.
  // Either way the state resets so a later engagement
  // starts from a fresh probing scene.
  if (input.manualOn || !input.autoOn) {
    resetScene(state);
    state.planKey = null;
    return { build: input.manualOn, gridSupply: input.manualOn, bypass: true };
  }

  // Scene boundary: a different plan key is a new scene
  // (the plan follows sphRadius / bounceRadius /
  // particleCount — the discrete premise changes).
  if (state.planKey !== input.planKey) {
    resetScene(state);
    state.planKey = input.planKey;
  }

  // The standing grid reports on this scene only while
  // its own plan key matches. Before the scene's grid
  // stands there is nothing to judge and nothing to
  // wait for, so the freshness counter rests.
  const gridIsScenes = input.gridPlanKey !== null && input.gridPlanKey === input.planKey;
  let fresh = false;
  if (gridIsScenes) {
    if (!state.anchored) {
      // First contact with the scene's grid: its
      // counter becomes comparable now. A readback that
      // already landed is this scene's evidence (the
      // probe builds were this monitor's own), so it is
      // judged, not discarded.
      state.anchored = true;
      state.judgedReadbacks = input.readbacks;
      state.staleSteps = 0;
      fresh = input.readbacks > 0;
    } else if (input.readbacks > state.judgedReadbacks) {
      fresh = true;
      state.judgedReadbacks = input.readbacks;
      state.staleSteps = 0;
    } else {
      state.staleSteps += 1;
    }
  }

  // Phase transitions on a fresh observation. A latched
  // scene never re-promotes inside the scene.
  if (fresh && input.lastDrops !== null && state.phase !== 'latched') {
    if (input.lastDrops > 0) {
      if (state.phase === 'promoted') state.switches += 1;
      state.phase = 'latched';
    } else if (state.phase === 'probing') {
      state.phase = 'promoted';
      state.switches += 1;
    }
  }

  // Freshness guard: the scene's grid stands and builds
  // continue but no readback lands — the premise is
  // unknown, so a promoted scene falls back to the
  // stock supply and re-probes. (A probing scene already
  // supplies the stock form, and a latched scene builds
  // nothing, so neither is affected.)
  if (state.phase === 'promoted' && state.staleSteps >= SPH_GRID_AUTO_STALE_LIMIT) {
    state.phase = 'probing';
    state.switches += 1;
    state.staleSteps = 0;
  }

  return {
    build: state.phase !== 'latched',
    gridSupply: state.phase === 'promoted',
    bypass: false,
  };
}

/** Record what a step actually did, once the wiring
 * knows the outcome (an ensure failure builds nothing;
 * a failed variant creation supplies the stock form).
 * Called once per automatic-mode step. */
export function noteSphGridAutoStep(
  state: SphGridAutoState,
  built: boolean,
  gridSupplied: boolean,
): void {
  if (built) state.builds += 1;
  if (gridSupplied) state.gridSupplySteps += 1;
}
