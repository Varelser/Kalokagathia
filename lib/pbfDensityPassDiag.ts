// PBF density pass diagnostic state (the ?diag=1 hook's
// capturePbfDensityPassStats in components/sceneGpgpuSystem
// reads this).
//
// #463 (D233): the PBF density block in
// components/gpgpuSimulationPasses used to be skipped
// silently when its guard failed — most notably when the
// shared lambda target had not been allocated because the
// grains pile was off, so a PBF-only configuration showed
// the density constraint as on while nothing ran. The
// runner now records every frame in which the plan is
// active: whether the pass rendered, and when it did not,
// which guard prerequisites were missing
// (lib/gpgpuPbfDensity.ts, missingPbfDensityPrerequisites).
// Recording is a counter increment and, on blocked frames,
// a small array replace — the lib/auxPassDiag.ts
// discipline — so it costs nothing measurable while
// nobody reads it, and the state never feeds back into
// simulation or rendering.

export interface PbfDensityPassDiagState {
  /** Frames where the plan was active at the PBF block. */
  activeFrames: number;
  /** Frames where the pass actually rendered. */
  runFrames: number;
  /** Frames where the plan was active but the guard failed. */
  blockedFrames: number;
  /**
   * Guard prerequisites missing on the most recent blocked
   * frame (the guard's arg names, in guard order). Empty
   * until the first blocked frame; kept after later runs
   * so the last known blocker stays readable.
   */
  lastMissing: string[];
}

const state: PbfDensityPassDiagState = {
  activeFrames: 0,
  runFrames: 0,
  blockedFrames: 0,
  lastMissing: [],
};

/** Record one frame where the PBF pass rendered. */
export function notePbfDensityPassRun(): void {
  state.activeFrames += 1;
  state.runFrames += 1;
}

/**
 * Record one frame where an active plan was blocked by
 * the guard; `missing` names what the guard wanted.
 */
export function notePbfDensityPassBlocked(missing: readonly string[]): void {
  state.activeFrames += 1;
  state.blockedFrames += 1;
  state.lastMissing = [...missing];
}

/** The current diagnostic state (a copy). */
export function getPbfDensityPassDiagState(): PbfDensityPassDiagState {
  return { ...state, lastMissing: [...state.lastMissing] };
}

/** Clear the state (tests only). */
export function resetPbfDensityPassDiag(): void {
  state.activeFrames = 0;
  state.runFrames = 0;
  state.blockedFrames = 0;
  state.lastMissing = [];
}
