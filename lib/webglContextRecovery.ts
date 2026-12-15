// WebGL context-loss recovery (FIX-GS16-CONTEXT-RECOVERY):
// the missing half of the audit-fix-2 handler.
//
// Since audit fix 2, components/useGpgpuRuntime.ts has
// preventDefaulted webglcontextlost (which is what *allows*
// a lost context to be restored at all) and rebuilt the
// whole pool through the seed effect when
// webglcontextrestored arrives. What nothing did was *ask*
// for the restoration. A browser is free to never restore a
// prevented loss on its own — after GS-16's cold-start loss
// (GS16_FACTOR_IDENTIFICATION_RECORD_20261211) the main
// context sat unrestored for the full 22 s observation
// window, so the scene froze permanently even though the
// rebuild path stood ready. The restore request exists:
// WEBGL_lose_context.restoreContext().
//
// This module is the pure request policy + scheduler the
// runtime drives. On a loss it asks for the restore after a
// short delay, retries with backoff while the loss persists,
// and stops asking when the per-episode schedule runs out.
// A scheduler created with the restore deadline
// (FIX-GS16-RECOVERY-U1-DEADLINE) is additionally cut off
// at the deadline: the deadline is authoritative over the
// ladder's tail (fixation addendum 2 §1).
// Loss episodes are also budgeted — at most
// WEBGL_RESTORE_EPISODE_LIMIT episode starts inside
// WEBGL_RESTORE_EPISODE_WINDOW_MS, the same 3-per-minute
// budget the WebGPU automatic recovery in the runtime uses —
// so a stack that kills the context on every cold start is
// not put into a request loop; the health banner stays up
// (the store keeps webglLost set) and the user reloads.
//
// The scheduler owns no GPU objects and no config keys; the
// runtime supplies the actual restoreContext() call. Timer
// and clock functions are injectable for the twin test.
//
// Node-safe: no window / document access at module scope
// (verify scripts import the module graph under node).

/** Delay before each restore request within one loss
 * episode: the first ask comes quickly (a transient
 * command-buffer failure usually clears at once), later
 * asks spread out over a long tail — measured restore
 * compliance after a cold-start loss ranged from ~1 s to
 * ~20 s, and a restore that lands after the last ask is
 * still picked up by the runtime's restored handler, so
 * the tail costs nothing but coverage. One episode makes
 * at most WEBGL_RESTORE_DELAYS_MS.length requests. */
export const WEBGL_RESTORE_DELAYS_MS: readonly number[] = [
  300, 1_000, 2_500, 5_000, 10_000, 20_000, 40_000,
];

/** The restore deadline (ms from the loss detection) the
 * fixation design fixes as authoritative
 * (FIX-GS16-RECOVERY-U1-DEADLINE; fixation addendum 2
 * §1): when a scheduler is created with this deadline,
 * the request ladder is cut off at it — inside the
 * deadline the ladder fires at 0.3 / 1.3 / 3.8 / 8.8 /
 * 18.8 s — and at the deadline the episode gives up
 * (onGiveUp), so the recovery layer's own deadline,
 * armed at the same detection, can start the second
 * stage. The deadline is authoritative over the ladder:
 * the ladder's later rungs exist for schedulers created
 * without one. */
export const WEBGL_RESTORE_DEADLINE_MS = 30_000;

/** Automatic-recovery episode budget, mirroring the WebGPU
 * path's "at most 3 automatic recoveries inside a minute"
 * rule in components/useGpgpuRuntime.ts. */
export const WEBGL_RESTORE_EPISODE_LIMIT = 3;
export const WEBGL_RESTORE_EPISODE_WINDOW_MS = 60_000;

export interface WebglRestoreSchedulerDeps {
  /** Ask the browser to restore the lost context
   * (WEBGL_lose_context.restoreContext()). Called only
   * while a loss episode is open. */
  requestRestore: () => void;
  /** Called once when automatic requests stop without a
   * restore: the episode's schedule ran out, or the
   * episode budget inside the window is spent. */
  onGiveUp?: () => void;
  /** The restore deadline (ms from the loss detection;
   * U1, #263). When set, the ladder never schedules a
   * request that would fire past the deadline; instead
   * the episode gives up (onGiveUp) exactly at the
   * deadline. When unset, the ladder runs its full
   * course — the shape the scheduler's earlier unit
   * tests drive. */
  deadlineMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface WebglRestoreScheduler {
  /** Open a loss episode and start asking for the restore.
   * A second call while an episode is open is a no-op. */
  contextLost(): void;
  /** Close the episode: cancel any pending request and
   * reset the per-episode schedule. */
  contextRestored(): void;
  /** Cancel everything; later calls are no-ops. */
  dispose(): void;
}

export function createWebglRestoreScheduler(
  deps: WebglRestoreSchedulerDeps,
): WebglRestoreScheduler {
  const now = deps.now ?? (() => Date.now());
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>));

  let disposed = false;
  let inEpisode = false;
  let attempt = 0;
  let timer: unknown = null;
  let episodeStarts: number[] = [];
  /** The open episode's detection time (the deadline's
   * origin; U1). */
  let episodeStartedAtMs: number | null = null;

  const cancelPending = (): void => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const scheduleNext = (): void => {
    if (attempt >= WEBGL_RESTORE_DELAYS_MS.length) {
      inEpisode = false;
      episodeStartedAtMs = null;
      deps.onGiveUp?.();
      return;
    }
    const delay = WEBGL_RESTORE_DELAYS_MS[attempt];
    if (deps.deadlineMs !== undefined && episodeStartedAtMs !== null) {
      const elapsed = now() - episodeStartedAtMs;
      if (elapsed + delay > deps.deadlineMs) {
        // The deadline is authoritative (addendum 2 §1):
        // the ladder is cut off here — no request is
        // scheduled past the deadline, and the episode
        // gives up exactly at it. The recovery layer's
        // own deadline, armed at the same detection,
        // starts the second stage from there; nothing in
        // this scheduler starts that stage (addendum 2
        // §1: the transition's trigger is not delegated
        // to onGiveUp).
        timer = setTimer(() => {
          timer = null;
          if (disposed || !inEpisode) return;
          inEpisode = false;
          episodeStartedAtMs = null;
          deps.onGiveUp?.();
        }, Math.max(0, deps.deadlineMs - elapsed));
        return;
      }
    }
    timer = setTimer(() => {
      timer = null;
      if (disposed || !inEpisode) return;
      attempt += 1;
      deps.requestRestore();
      scheduleNext();
    }, delay);
  };

  return {
    contextLost(): void {
      if (disposed || inEpisode) return;
      const t = now();
      episodeStarts = episodeStarts.filter(
        (s) => t - s < WEBGL_RESTORE_EPISODE_WINDOW_MS,
      );
      if (episodeStarts.length >= WEBGL_RESTORE_EPISODE_LIMIT) {
        deps.onGiveUp?.();
        return;
      }
      episodeStarts.push(t);
      inEpisode = true;
      attempt = 0;
      episodeStartedAtMs = t;
      scheduleNext();
    },
    contextRestored(): void {
      if (disposed) return;
      cancelPending();
      inEpisode = false;
      attempt = 0;
      episodeStartedAtMs = null;
    },
    dispose(): void {
      disposed = true;
      cancelPending();
      inEpisode = false;
      episodeStartedAtMs = null;
    },
  };
}
