// WebGL same-context resume judgment (U4-1c product-side
// disposition, #530): the app layer's decision about what a
// same-context restore resumes FROM.
//
// The first stage of the GS-16 recovery ladder already
// restores the lost context in place (the lost / restored
// handlers and the restore-request scheduler in
// components/useGpgpuRuntime.ts + lib/webglContextRecovery.ts),
// and on a restore the runtime's seed effect rebuilds every
// render target from the bake. What nothing decided was
// what the scene resumes from on that path. The records
// that survive a loss on the CPU side — the last restored
// checkpoint (lib/gpgpuCheckpointBridge.ts) and the last
// applied initial state (lib/gpgpuInitialState.ts) — were
// re-applied only by the deterministic capture job and
// under the remount path's C08 discipline, so a same-context
// restore silently restarted from the seed even when a
// resumable record stood, and a user whose scene lost its
// place was never told: the banner simply cleared.
//
// This module is that judgment, in the placement the AS-3
// view fixes (canvas layer detects, renderer layer
// rebuilds, app layer holds the state and decides the
// resume). The runtime runs it once per restore episode,
// after the recovery re-seed has rebuilt the targets, with
// the two existing re-application entry points as ports:
//
//   1. the last restored checkpoint — the fullest record
//      (particles + solver state + the sim clock);
//   2. the last applied initial state;
//   3. neither record stands → the scene restarts from
//      the seed, and the judgment says so.
//
// A port returning null means "no record stands" and the
// judgment falls through to the next port. A port returning
// { ok: false } is a refusal: the judgment stops there with
// outcome 'resume-failed' and the refusal's reason — it
// never falls through to a lesser record after a refusal,
// and it never calls the seed restart a resume. The pool
// state evolved past the resume point is carried by no
// outcome; the judgment names it in notResumed, so neither
// the record nor the user notice ever presents unsaved
// state as saved (the live config and the preset libraries
// live outside the canvas and survive every outcome — they
// are the 'live-config' entry in preserved).
//
// The judgment is published to the small external store
// below (the lib/gpuDeviceHealth.ts idiom) so the layout
// can show the notice for the two outcomes that lose the
// scene's place — 'restarted-from-seed' and 'resume-failed'.
// Successful resumes publish too (the record exists for the
// next reader) but raise no notice: the health banner
// clearing is their signal, exactly as before this unit.
//
// The module owns no GPU objects and no config keys.
// Node-safe: no window / document access at module scope
// (verify scripts import the module graph under node).

import { useSyncExternalStore } from 'react';

/** What a same-context restore resumed from — or that it
 * could not resume. */
export type ContextResumeOutcome =
  | 'resumed-from-checkpoint'
  | 'resumed-from-initial-state'
  | 'restarted-from-seed'
  | 'resume-failed';

/** CPU-side state the loss never touched. 'live-config' is
 * the live config + preset libraries (they live outside the
 * canvas); the record entries stand only when that record
 * was the resume point. */
export type ContextResumePreserved =
  | 'live-config'
  | 'checkpoint-record'
  | 'initial-state-record';

/** What the resume did not carry. 'evolved-pool-state' is
 * the pool's evolution past the resume point — lost under
 * every outcome, because no record is taken at the loss
 * itself. A record entry stands when that record was the
 * chosen resume point and its re-application was refused. */
export type ContextResumeNotResumed =
  | 'evolved-pool-state'
  | 'checkpoint-record'
  | 'initial-state-record';

/** The shape the two re-application entry points already
 * return (a discriminated result whose failure side carries
 * the refusal's reason). */
export interface ContextResumeApplyResult {
  ok: boolean;
  error?: string;
}

export interface ContextResumeJudgment {
  outcome: ContextResumeOutcome;
  preserved: readonly ContextResumePreserved[];
  notResumed: readonly ContextResumeNotResumed[];
  /** The refusal's reason, for outcome 'resume-failed'. */
  reason?: string;
  /** When the judgment ran (the caller's clock). */
  atMs: number;
}

export interface ContextResumePorts {
  /** Re-apply the last restored checkpoint. Returns null
   * when no checkpoint record stands. */
  applyCheckpoint: () => ContextResumeApplyResult | null;
  /** Re-apply the last applied initial state. Returns null
   * when no initial-state record stands. */
  applyInitialState: () => ContextResumeApplyResult | null;
  now?: () => number;
}

/** Run the resume judgment once, driving the ports in
 * order. See the module header for the fall-through /
 * refusal rules. */
export function judgeSameContextResume(
  ports: ContextResumePorts,
): ContextResumeJudgment {
  const atMs = (ports.now ?? (() => Date.now()))();
  const preserved: ContextResumePreserved[] = ['live-config'];

  const checkpoint = ports.applyCheckpoint();
  if (checkpoint !== null) {
    if (checkpoint.ok) {
      preserved.push('checkpoint-record');
      return {
        outcome: 'resumed-from-checkpoint',
        preserved,
        notResumed: ['evolved-pool-state'],
        atMs,
      };
    }
    return {
      outcome: 'resume-failed',
      preserved,
      notResumed: ['checkpoint-record', 'evolved-pool-state'],
      reason: checkpoint.error,
      atMs,
    };
  }

  const initialState = ports.applyInitialState();
  if (initialState !== null) {
    if (initialState.ok) {
      preserved.push('initial-state-record');
      return {
        outcome: 'resumed-from-initial-state',
        preserved,
        notResumed: ['evolved-pool-state'],
        atMs,
      };
    }
    return {
      outcome: 'resume-failed',
      preserved,
      notResumed: ['initial-state-record', 'evolved-pool-state'],
      reason: initialState.error,
      atMs,
    };
  }

  return {
    outcome: 'restarted-from-seed',
    preserved,
    notResumed: ['evolved-pool-state'],
    atMs,
  };
}

/* ---------------- the published judgment ---------------- */

export interface ContextResumeNoticeState {
  /** The latest judgment, or null before the first restore. */
  judgment: ContextResumeJudgment | null;
  /** Monotonic counter; every published judgment bumps it. */
  epoch: number;
  /** The notice has been dismissed up to this epoch. */
  dismissedEpoch: number;
}

let noticeState: ContextResumeNoticeState = {
  judgment: null,
  epoch: 0,
  dismissedEpoch: 0,
};

const noticeListeners = new Set<() => void>();

function emitNotice(next: ContextResumeNoticeState): void {
  noticeState = next;
  noticeListeners.forEach((fn) => fn());
}

export function publishContextResumeJudgment(
  judgment: ContextResumeJudgment,
): void {
  emitNotice({
    judgment,
    epoch: noticeState.epoch + 1,
    dismissedEpoch: noticeState.dismissedEpoch,
  });
}

export function getContextResumeNoticeState(): ContextResumeNoticeState {
  return noticeState;
}

export function subscribeContextResumeNotice(fn: () => void): () => void {
  noticeListeners.add(fn);
  return () => {
    noticeListeners.delete(fn);
  };
}

export function useContextResumeNotice(): ContextResumeNoticeState {
  return useSyncExternalStore(
    subscribeContextResumeNotice,
    getContextResumeNoticeState,
    getContextResumeNoticeState,
  );
}

export function dismissContextResumeNotice(): void {
  if (noticeState.dismissedEpoch === noticeState.epoch) return;
  emitNotice({ ...noticeState, dismissedEpoch: noticeState.epoch });
}

/** Whether the resume notice should be on screen: only the
 * two outcomes that lose the scene's place raise it, and
 * only until dismissed. A successful resume is signalled by
 * the health banner clearing, as before. */
export function contextResumeNoticeVisible(
  s: ContextResumeNoticeState,
): boolean {
  if (!s.judgment) return false;
  if (s.epoch <= s.dismissedEpoch) return false;
  return (
    s.judgment.outcome === 'restarted-from-seed' ||
    s.judgment.outcome === 'resume-failed'
  );
}
