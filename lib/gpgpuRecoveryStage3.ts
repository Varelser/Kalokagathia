// Page-outside evacuation and reload
// (FIX-GS16-RECOVERY-U3-OFFPAGE): the third stage of the
// GS-16 recovery ladder.
//
// The second stage (lib/gpgpuCanvasRecovery.ts) rebuilds
// the scene inside the page. When even that is determined
// failed (addendum 5 No.2), only a fresh page can stand
// the scene up again. This layer is the third stage:
//
//   U3a — evacuation. The edit contents already evacuate
//   on every change through the project autosave
//   (lib/useProjectTransfer.ts → saveProjectData →
//   loadProjectData at startup; addendum 5 No.8 / No.9:
//   ride the existing store, do not build a second one).
//   What this layer adds on top:
//     - a flush port: the autosave registers its
//       synchronous flush here, and the layer calls it
//       before the automatic reload fires, so a save
//       still inside the autosave's debounce / async run
//       cannot be discarded by the reload.
//     - the viewpoint's standing snapshot. The live
//       viewpoint (camera position / target / fov / zoom)
//       is held only by the camera and OrbitControls
//       (U0a inventory) and is re-initialised by a
//       remount or a reload, so the scene registers a
//       viewpoint port and the layer keeps the latest
//       value in the page-outside record: noted on
//       controls changes, persisted debounced (addendum
//       6, hole C), flushed when the page hides. Notes
//       are taken only while no episode is open — during
//       an episode the remounted scene's fresh camera
//       must not overwrite the loss-time viewpoint.
//     - the handover record itself (below).
//
//   U3b — reload and handover. When the second stage's
//   failure is determined, the layer writes one record
//   to the page-outside store (sessionStorage: the
//   record's scope is this tab's reload), carrying the
//   reload counter (already incremented — addendum 5
//   No.11: increment before the reload, clear on a
//   completed recovery), the frozen sim time (addendum
//   6, hole B: the episode-start read the second stage
//   holds), the latest viewpoint snapshot and the
//   failure kind. The write is verified by reading it
//   back; only then does the layer flush the edits and
//   reload the page — once per episode (addendum 6,
//   hole A: the stage-2 attempts total at most two per
//   episode, one before and one after the reload). If
//   the record cannot be held (storage unavailable or
//   the read-back does not match), an automatic reload
//   could loop forever, so the layer does not reload:
//   it hands the episode to the user's manual restart
//   instead. The same handover happens when a failure
//   is determined on the post-reload page (the counter
//   is already spent).
//
//   On the post-reload page the record is read once at
//   startup and the recovery machine adopts the
//   continuation (adoptReloadContinuation): the fresh
//   mount is the episode's second stage-2 attempt, the
//   frozen value is written back through the new
//   generation's own port, and the handover viewpoint
//   is applied through the viewpoint port once the
//   scene's controls exist. A completed recovery clears
//   the record and the counter (addendum 5 No.11). A
//   manual reload from the handover keeps the record,
//   so the user's own restart re-enters the same
//   continuation — but nothing reloads automatically
//   ever again for that episode.
//
// The edit contents themselves are never duplicated
// into this record (the project store holds them; the
// record stays small), and no particle dynamic state is
// evacuated (that is the LE level's territory, #255).
// No new product config keys: the storage key below is
// an implementation detail, not a registry key
// (addendum 5 No.9), and is named in the unit record.
//
// The controller is pure and injectable (storage /
// reload / machine / clock / timers) for the dedicated
// test; the singleton below wires it to the recovery
// machine and sessionStorage.
//
// Node-safe: no window / document access at module
// scope (verify scripts import the module graph under
// node).

import { useSyncExternalStore } from 'react';
import { subscribeRecoveryFlushPort } from './gpgpuRecoveryFlushPort';
import {
  adoptCanvasRecoveryReloadContinuation,
  getCanvasRecoverySnapshot,
  subscribeCanvasRecovery,
  type CanvasRecoveryFailure,
  type CanvasRecoverySnapshot,
} from './gpgpuCanvasRecovery';

/** Page-outside store key for the third stage's record
 * (sessionStorage; implementation detail, not a product
 * config key — addendum 5 No.9). */
export const RECOVERY_STAGE3_STORAGE_KEY =
  'monosphere-gs16-recovery-stage3-v1';

export const RECOVERY_STAGE3_RECORD_VERSION = 1;

/** Debounce window for the viewpoint's standing
 * snapshot (addendum 6, hole C: viewpoint writes are
 * thinned; the acceptance reads the loss-time viewpoint
 * as recovered within this window). */
export const RECOVERY_STAGE3_VIEWPOINT_DEBOUNCE_MS = 1000;

/** The live viewpoint the scene's port reads from the
 * camera / controls (U0a inventory: the real values live
 * only there). fov is null for a camera without one
 * (orthographic); zoom is null when the camera has no
 * zoom value. */
export interface RecoveryViewpoint {
  position: [number, number, number];
  target: [number, number, number];
  fov: number | null;
  zoom: number | null;
}

/** The scene's own viewpoint port (the same shape as the
 * sim clock owner's port, U2c): the scene registers
 * closures over its camera and controls. apply returns
 * whether the controls existed and the value was set —
 * the layer retries a pending handover viewpoint until
 * an apply lands. */
export interface RecoveryViewpointPort {
  read(): RecoveryViewpoint | null;
  apply(viewpoint: RecoveryViewpoint): boolean;
}

export interface RecoveryStage3Record {
  version: number;
  /** Automatic reloads already spent for this episode
   * (addendum 5 No.11: incremented before the reload,
   * cleared on a completed recovery). */
  reloadsUsed: number;
  /** The frozen sim time carried across the reload
   * (addendum 6, hole B); null when the second stage
   * held none. */
  frozenSimTimeSec: number | null;
  /** The latest viewpoint snapshot (hole C). */
  viewpoint: RecoveryViewpoint | null;
  /** The determined failure kind that produced this
   * record; null on a standing (viewpoint-only) record. */
  failureKind: string | null;
  episode: number;
  savedAtMs: number;
}

export interface RecoveryStage3Storage {
  read(): string | null;
  write(value: string): void;
  remove(): void;
}

export type RecoveryStage3Mode =
  /** No third-stage state: no handover is pending and
   * no continuation is running. */
  | 'idle'
  /** This page is the post-reload continuation of an
   * episode whose second stage already failed once. */
  | 'continuation'
  /** The automatic reload is spent (or could not be
   * armed safely); the episode is handed to the user's
   * manual restart. */
  | 'manual';

export interface RecoveryStage3Snapshot {
  mode: RecoveryStage3Mode;
  /** The failure that put the layer into 'manual', when
   * it was determined on this page. */
  failure: CanvasRecoveryFailure | null;
}

interface RecoveryStage3Machine {
  getSnapshot(): CanvasRecoverySnapshot;
  subscribe(fn: () => void): () => void;
  adoptReloadContinuation(frozenSimTimeSec: number | null): boolean;
}

export interface RecoveryStage3Deps {
  /** The page-outside store; null when no storage is
   * available (the layer then never reloads on its own
   * and hands every failure to the manual restart). */
  storage: RecoveryStage3Storage | null;
  /** Reload the page. */
  reload: () => void;
  machine: RecoveryStage3Machine;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  viewpointDebounceMs?: number;
}

export interface RecoveryStage3Controller {
  /** A viewpoint change was noted (controls change):
   * schedule a debounced persist of the port's current
   * value. Taken only while no episode is open. */
  noteViewpoint(): void;
  /** Persist the viewpoint now (page hide / controls
   * interaction end). */
  flushViewpoint(): void;
  /** Register the scene's viewpoint port. A pending
   * handover viewpoint is applied through it as soon as
   * an apply lands. Returns the unregister function. */
  registerViewpointPort(port: RecoveryViewpointPort): () => void;
  /** Register the edit store's synchronous flush (the
   * autosave's flush). Called once, right before the
   * automatic reload fires. Returns the unregister
   * function. */
  registerFlushPort(fn: () => void): () => void;
  /** The user's manual restart from the handover: a
   * plain reload. The record is kept, so the restart
   * re-enters the continuation; nothing reloads
   * automatically for the episode afterwards. */
  requestManualReload(): void;
  getSnapshot(): RecoveryStage3Snapshot;
  subscribe(fn: () => void): () => void;
  dispose(): void;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isViewpoint(v: unknown): v is RecoveryViewpoint {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  const triple = (x: unknown): boolean =>
    Array.isArray(x) && x.length === 3 && x.every(isFiniteNumber);
  return (
    triple(o.position) &&
    triple(o.target) &&
    (o.fov === null || isFiniteNumber(o.fov)) &&
    (o.zoom === null || isFiniteNumber(o.zoom))
  );
}

function parseRecord(raw: string | null): RecoveryStage3Record | null {
  if (raw === null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return null;
    const o = v as Record<string, unknown>;
    if (o.version !== RECOVERY_STAGE3_RECORD_VERSION) return null;
    if (!isFiniteNumber(o.reloadsUsed) || o.reloadsUsed < 0) return null;
    if (o.frozenSimTimeSec !== null && !isFiniteNumber(o.frozenSimTimeSec)) {
      return null;
    }
    if (o.viewpoint !== null && !isViewpoint(o.viewpoint)) return null;
    if (o.failureKind !== null && typeof o.failureKind !== 'string') {
      return null;
    }
    if (!isFiniteNumber(o.episode) || !isFiniteNumber(o.savedAtMs)) {
      return null;
    }
    return o as unknown as RecoveryStage3Record;
  } catch {
    return null;
  }
}

export function createRecoveryStage3Controller(
  deps: RecoveryStage3Deps,
): RecoveryStage3Controller {
  const now = deps.now ?? (() => Date.now());
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>));
  const debounceMs =
    deps.viewpointDebounceMs ?? RECOVERY_STAGE3_VIEWPOINT_DEBOUNCE_MS;

  let disposed = false;
  let mode: RecoveryStage3Mode = 'idle';
  let failure: CanvasRecoveryFailure | null = null;
  let reloadsUsed = 0;
  let viewpointPort: RecoveryViewpointPort | null = null;
  let flushPort: (() => void) | null = null;
  /** The handover viewpoint awaiting an apply that
   * lands (the scene's controls may not exist yet at
   * registration time). */
  let pendingViewpoint: RecoveryViewpoint | null = null;
  /** The latest viewpoint persisted to the record
   * during normal operation — the loss-time viewpoint
   * the handover carries. */
  let standingViewpoint: RecoveryViewpoint | null = null;
  let debounceTimer: unknown = null;
  let lastPhase = deps.machine.getSnapshot().phase;
  /** The failure (episode:generation:kind) this page
   * has already handled, so a snapshot re-emission does
   * not decide twice. */
  let handledFailureKey: string | null = null;

  const listeners = new Set<() => void>();
  let snapshot: RecoveryStage3Snapshot = { mode, failure };
  const emit = (): void => {
    snapshot = { mode, failure };
    listeners.forEach((fn) => fn());
  };

  const readRecord = (): RecoveryStage3Record | null => {
    if (deps.storage === null) return null;
    try {
      return parseRecord(deps.storage.read());
    } catch {
      return null;
    }
  };

  const writeRecord = (rec: RecoveryStage3Record): void => {
    if (deps.storage === null) return;
    try {
      deps.storage.write(JSON.stringify(rec));
    } catch {
      // The read-back verification at the failure
      // decision is what guards the reload; a failed
      // standing write just leaves the previous record.
    }
  };

  const removeRecord = (): void => {
    if (deps.storage === null) return;
    try {
      deps.storage.remove();
    } catch {
      // Best effort: a stale record is re-validated at
      // the next startup and cannot cause a reload on
      // its own (only a failure decision reloads).
    }
  };

  // --- startup: read the record once ----------------
  // A record with a determined failure is a handover
  // from the page that reloaded: adopt the continuation
  // in the machine (its fresh mount is the episode's
  // second stage-2 attempt) and hold the viewpoint for
  // the scene's port. A standing record (no failure)
  // only contributes its viewpoint snapshot and counter.
  // A record that does not parse or is of another
  // version is removed, never applied.
  {
    let raw: string | null = null;
    try {
      raw = deps.storage !== null ? deps.storage.read() : null;
    } catch {
      raw = null;
    }
    const initial = parseRecord(raw);
    if (raw !== null && initial === null) removeRecord();
    if (initial !== null) {
      reloadsUsed = initial.reloadsUsed;
      standingViewpoint = initial.viewpoint;
      if (initial.failureKind !== null) {
        pendingViewpoint = initial.viewpoint;
        if (deps.machine.adoptReloadContinuation(initial.frozenSimTimeSec)) {
          mode = 'continuation';
        } else {
          // The machine was not idle (not reachable at a
          // genuine startup, where this module initialises
          // before any scene mounts): do not force it —
          // hand the episode to the manual restart.
          mode = 'manual';
        }
        snapshot = { mode, failure };
      }
    }
  }

  const tryApplyViewpoint = (): void => {
    if (pendingViewpoint === null || viewpointPort === null) return;
    let landed = false;
    try {
      landed = viewpointPort.apply(pendingViewpoint);
    } catch {
      landed = false;
    }
    if (landed) pendingViewpoint = null;
  };

  const handleFailure = (snap: CanvasRecoverySnapshot): void => {
    failure = snap.failure;
    if (reloadsUsed >= 1 || deps.storage === null) {
      // The counter is spent (this page is itself the
      // post-reload continuation), or there is nowhere
      // to hold the counter: no automatic reload.
      mode = 'manual';
      emit();
      return;
    }
    // U3a's last act for this episode: the record
    // carries the frozen value the machine holds and
    // the standing viewpoint snapshot (a fresh port
    // read here would see the remounted generation's
    // re-initialised camera, not the loss-time one).
    const rec: RecoveryStage3Record = {
      version: RECOVERY_STAGE3_RECORD_VERSION,
      reloadsUsed: reloadsUsed + 1,
      frozenSimTimeSec: snap.frozenSimTimeSec,
      viewpoint: standingViewpoint,
      failureKind: snap.failure !== null ? snap.failure.kind : null,
      episode: snap.episode,
      savedAtMs: now(),
    };
    writeRecord(rec);
    const verified = readRecord();
    if (
      verified === null ||
      verified.reloadsUsed !== rec.reloadsUsed ||
      verified.failureKind !== rec.failureKind ||
      verified.frozenSimTimeSec !== rec.frozenSimTimeSec
    ) {
      // The store could not hold the record (or held it
      // differently): without a counter that provably
      // survives the reload, an automatic reload could
      // loop forever. Hand over instead.
      mode = 'manual';
      emit();
      return;
    }
    reloadsUsed = rec.reloadsUsed;
    // Flush the edit contents synchronously through the
    // registered port (the autosave's own flush), so
    // the reload cannot discard a save still inside the
    // autosave's debounce window or async run.
    if (flushPort !== null) {
      try {
        flushPort();
      } catch {
        // Best effort: the record is already verified;
        // the reload proceeds either way.
      }
    }
    deps.reload();
  };

  const unsubscribeMachine = deps.machine.subscribe(() => {
    if (disposed) return;
    const snap = deps.machine.getSnapshot();
    const prevPhase = lastPhase;
    lastPhase = snap.phase;
    if (snap.phase === 'failed' && snap.failure !== null) {
      const key = `${snap.failure.episode}:${snap.failure.generation}:${snap.failure.kind}`;
      if (key !== handledFailureKey) {
        handledFailureKey = key;
        handleFailure(snap);
      }
    }
    if (snap.phase === 'idle' && prevPhase !== 'idle') {
      // A recovery completed (any stage): the counter
      // is cleared with the record (addendum 5 No.11).
      removeRecord();
      reloadsUsed = 0;
      pendingViewpoint = null;
      standingViewpoint = null;
      handledFailureKey = null;
      if (mode !== 'idle' || failure !== null) {
        mode = 'idle';
        failure = null;
        emit();
      }
    }
    if (snap.c08Reached) tryApplyViewpoint();
  });

  const cancelDebounce = (): void => {
    if (debounceTimer !== null) {
      clearTimer(debounceTimer);
      debounceTimer = null;
    }
  };

  const persistViewpoint = (): void => {
    if (viewpointPort === null) return;
    let v: RecoveryViewpoint | null = null;
    try {
      v = viewpointPort.read();
    } catch {
      v = null;
    }
    if (v === null) return;
    standingViewpoint = v;
    const existing = readRecord();
    writeRecord({
      version: RECOVERY_STAGE3_RECORD_VERSION,
      reloadsUsed: existing !== null ? existing.reloadsUsed : reloadsUsed,
      frozenSimTimeSec:
        existing !== null ? existing.frozenSimTimeSec : null,
      viewpoint: v,
      failureKind: existing !== null ? existing.failureKind : null,
      episode: existing !== null ? existing.episode : 0,
      savedAtMs: now(),
    });
  };

  return {
    noteViewpoint(): void {
      if (disposed) return;
      // Notes are a normal-operation artifact: while an
      // episode is open the remounted scene's fresh
      // camera must not overwrite the loss-time
      // viewpoint the handover will carry.
      if (deps.machine.getSnapshot().phase !== 'idle') return;
      cancelDebounce();
      debounceTimer = setTimer(() => {
        debounceTimer = null;
        if (disposed) return;
        if (deps.machine.getSnapshot().phase !== 'idle') return;
        persistViewpoint();
      }, debounceMs);
    },
    flushViewpoint(): void {
      if (disposed) return;
      cancelDebounce();
      if (deps.machine.getSnapshot().phase !== 'idle') return;
      persistViewpoint();
    },
    registerViewpointPort(port: RecoveryViewpointPort): () => void {
      if (disposed) return () => {};
      viewpointPort = port;
      tryApplyViewpoint();
      return () => {
        if (viewpointPort === port) viewpointPort = null;
      };
    },
    registerFlushPort(fn: () => void): () => void {
      if (disposed) return () => {};
      flushPort = fn;
      return () => {
        if (flushPort === fn) flushPort = null;
      };
    },
    requestManualReload(): void {
      if (disposed) return;
      deps.reload();
    },
    getSnapshot(): RecoveryStage3Snapshot {
      return snapshot;
    },
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    dispose(): void {
      disposed = true;
      cancelDebounce();
      unsubscribeMachine();
    },
  };
}

/* ---------------- singleton + wiring ---------------- */

function browserSessionStorage(): RecoveryStage3Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const s = window.sessionStorage;
    // Probe: sessionStorage can exist yet throw on use
    // (blocked cookies / private modes).
    s.setItem(`${RECOVERY_STAGE3_STORAGE_KEY}:probe`, '1');
    s.removeItem(`${RECOVERY_STAGE3_STORAGE_KEY}:probe`);
    return {
      read: () => {
        try {
          return s.getItem(RECOVERY_STAGE3_STORAGE_KEY);
        } catch {
          return null;
        }
      },
      write: (value: string) => {
        s.setItem(RECOVERY_STAGE3_STORAGE_KEY, value);
      },
      remove: () => {
        try {
          s.removeItem(RECOVERY_STAGE3_STORAGE_KEY);
        } catch {
          // Nothing more can be done; see removeRecord.
        }
      },
    };
  } catch {
    return null;
  }
}

const recoveryStage3 = createRecoveryStage3Controller({
  storage: browserSessionStorage(),
  reload: () => {
    if (typeof window !== 'undefined') window.location.reload();
  },
  machine: {
    getSnapshot: getCanvasRecoverySnapshot,
    subscribe: subscribeCanvasRecovery,
    adoptReloadContinuation: adoptCanvasRecoveryReloadContinuation,
  },
});

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  // Hole C's final write: when the page hides or
  // closes, attempt one last viewpoint persist.
  window.addEventListener('pagehide', () => {
    recoveryStage3.flushViewpoint();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      recoveryStage3.flushViewpoint();
    }
  });
}

/** A viewpoint change was noted (the scene's controls
 * fired a change): the standing snapshot is persisted
 * debounced. */
export function noteRecoveryViewpoint(): void {
  recoveryStage3.noteViewpoint();
}

/** Persist the viewpoint now (the controls' interaction
 * ended). */
export function flushRecoveryViewpoint(): void {
  recoveryStage3.flushViewpoint();
}

/** Register the scene's viewpoint port (closures over
 * its camera and controls). Returns the unregister
 * function. */
export function registerRecoveryViewpointPort(
  port: RecoveryViewpointPort,
): () => void {
  return recoveryStage3.registerViewpointPort(port);
}

// The autosave's flush arrives through the import-free
// slot module (lib/gpgpuRecoveryFlushPort.ts): the hook
// registers there, the singleton forwards the slot's
// current value into its controller.
let flushBridgeUnregister: (() => void) | null = null;
subscribeRecoveryFlushPort((fn) => {
  if (flushBridgeUnregister !== null) {
    flushBridgeUnregister();
    flushBridgeUnregister = null;
  }
  if (fn !== null) {
    flushBridgeUnregister = recoveryStage3.registerFlushPort(fn);
  }
});

/** The user's manual restart from the third stage's
 * handover (the health banner's action). */
export function requestRecoveryManualReload(): void {
  recoveryStage3.requestManualReload();
}

export function useRecoveryStage3(): RecoveryStage3Snapshot {
  return useSyncExternalStore(
    recoveryStage3.subscribe,
    recoveryStage3.getSnapshot,
    recoveryStage3.getSnapshot,
  );
}
