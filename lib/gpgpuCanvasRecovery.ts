// Canvas-remount recovery (FIX-GS16-RECOVERY-U2-REBUILD):
// the second stage of the GS-16 recovery ladder.
//
// The first stage (lib/webglContextRecovery.ts, #216) asks
// the browser to restore the lost context in place. A
// browser may refuse for the whole episode — then nothing
// in the product could bring the scene back, because every
// rebuild path stood on the lost context. This module is
// the recovery layer for the second stage: on a trigger
// it retires the lost scene generation and asks the
// layout to remount the main Canvas (S1, the Canvas-remount
// form selected for U2: the only rebuild form in the
// product under which the gl object identity changes —
// #258 §2/§7), so a fresh Canvas / WebGLRenderer / context
// rebuilds every resource from the seed path at production
// quality. One attempt per loss episode. The trigger is
// the health banner's manual action, or the layer's own
// deadline (U1, #263: 30 s from the detection, held by
// this layer itself — fixation addendum 2 §1).
//
// What the layer owns:
//   - the scene generation counter. Components capture the
//     generation once at mount and tag every note with it,
//     so a late signal from the retired tree (a delayed
//     restored, a re-run seed, a late error) can never act
//     on the new generation (C12; placements 1-5).
//   - the C08 observation: the new generation's seed effect
//     has run and its live hooks + initial-state applier
//     are registered. Re-application entry points
//     (reapplyLastAppliedInitialState /
//     reapplyLastRestoredCheckpoint) are refused with the
//     reason until C08 lands, so nothing writes into the
//     retired generation's targets (placements 1-2).
//   - the C10 / C11 observation: completed frames published
//     by the new generation's scene after C08 — the first
//     is the display standing back up (C10); C11 is the
//     simulation continuing, backed by the state evidence
//     (fingerprint / position statistics, addendum 1 §1)
//     the scene reads at the completed frame: a later
//     frame whose evidence has advanced past the C10
//     frame's. A stopped scene re-displayed with an
//     unchanged fingerprint never reaches C11 — a frame
//     count alone is not the backing the design asks for.
//     Post-loss all-zero reads and captureState are never
//     evidence (#259 V0: an all-zero read is the readback
//     buffer's retained contents, not the pool's state).
//   - the failure determination (addendum 5 No.2, four
//     forms): the rebuild path's own error, C08 not
//     arriving inside the observation window, C10 / C11
//     not arriving inside the window after C08, or the new
//     generation losing its own context before C11. A
//     determined failure hands a record to the third
//     stage (U3, #264) and the layer does not retry on
//     its own; the episode itself stays open for budget
//     purposes until the recovery completes or the manual
//     restart takes over (addendum 5 No.11), so a further
//     loss while failed recounts nothing.
//   - the frozen sim time (U2c, #262): at the start of an
//     episode (the loss detection) the layer reads the sim
//     clock's value from its owner through the owner's own
//     port the scene registers — never the checkpoint
//     bridge's hook, whose restore path is refused in
//     scenes the bridge cannot save (addendum 5 No.4) —
//     holds it across the remount, and writes it back
//     through the new generation's own port the moment
//     that port registers, so the new generation resumes
//     from the frozen value instead of restarting at
//     zero. The bridge clock (frame / substep counts)
//     restarts with the mount as it always does; only the
//     sim time is carried.
//   - the creation retry (#445, FIX-REMOUNT-CONTEXT-
//     CREATION): the remount's fresh context can be
//     refused at creation — the rebuilt tree dies before
//     any C08 part can run, so without a retry the
//     success path is abandoned at its first link and
//     the episode falls to the third stage on a scene
//     that may well have rebuilt seconds later (#444's
//     identification: one creation attempt 74 ms after
//     the old context's loss, then no further attempt).
//     A creation failure reported for the rebuilding
//     generation is answered inside the same C08
//     observation window, on the fixed ladder
//     CANVAS_RECOVERY_CREATION_RETRY_DELAYS_MS: each
//     retry bumps the snapshot's mountAttempt, which the
//     layout folds into the scene subtree's key, so the
//     mount — and with it the creation — is attempted
//     again for the same generation. The window's own
//     timer is never re-armed and a retry whose turn
//     would come at or after the window's deadline is
//     never scheduled, so when every attempt is refused
//     the failure determination lands at the window's
//     original deadline exactly as before the retry
//     existed. The refusal's browser-internal reason
//     (the old context's release still pending, or the
//     GPU process side) could not be separated by
//     #444's materials; the ladder's span serves both —
//     a release completes shortly after the old tree is
//     gone, a process-side refusal can take seconds to
//     clear — so the fix does not depend on the
//     separation.
//
// The creation-refusal signature (#470 body,
// FIX-470-REFUSAL-SIGNATURE): the first stage's
// journal captures (two capture rounds on the real
// GPU; cumulative 8 episodes, 32 creation attempts,
// 64 refusal entries) showed every refusal carrying
// one decisive signature — the browser's fixed
// statusMessage for a page-side blocked creation,
// the refused canvas at its just-created default size
// (300x150), the note being the remount's own
// create-error — and no attempt inside the window
// ever succeeding (D2's determination: within one
// document's lifecycle a creation refusal does not
// recover; the block is a state the page / renderer
// side holds). A refusal note carrying the signature
// is therefore determined at the refusal itself, as
// failure form (e): the ladder is not spent, the
// record hands the episode to the third stage, and
// the designed main route to a creation that passes
// is the handover into the successor document. The
// determination is by the signature (an event), never
// by an elapsed time (D3): the ladder and the window
// stay as the structural cap for refusals that do
// not carry the signature, and neither the window's
// deadline nor the third stage's own form or timing
// changes. The three paths stay separate (fixation
// point 3): only a creation refusal is determined
// this way — a rebuild error and a re-loss keep
// their own forms.
//
// The verification form (fixation point 4) is
// composed of this layer's journal and the third
// stage's handover record: the journal records the
// new generation's creation (creation-succeeded),
// C10's standing (frames-standing, with the frame
// evidence), the recovery's completion at C11
// (episode-closed as recovered) and the frozen
// value's write-back (frozen-write-back) as
// independent entries, and an adopted continuation's
// journal opens by naming the handover it continues
// (episode-opened, carrying the frozen value the
// record held); the handover record carries the
// determination's side (the failure kind, the frozen
// value, the viewpoint, the reload count). Creation
// and retention are thus recorded as separate
// outcomes: a generation can stand while its carried
// state fails to land, and the record shows which.
//
// What the layer does NOT own: the live config and the
// preset libraries (they live outside the Canvas and
// survive the remount — the new generation's seed/applier
// consume them as they are), lastApplied / lastRestored
// (never re-applied and never discarded here), the camera's
// live pose (re-initialised by the remount; only the
// config's normative view values carry over), and the sim
// clock's storage (the owner's timeRef is the only keeper
// of the live value; this layer holds only the frozen
// copy for the length of an episode — U2c, #262).
//
// The state machine is pure and injectable (clock / timers)
// for the dedicated test; the module singleton below wires
// it to the health store (a successful recovery clears the
// WebGL-lost banner) and exposes the snapshot as an
// external store for the layout.
//
// Node-safe: no window / document access at module scope
// (verify scripts import the module graph under node).

import { useSyncExternalStore } from 'react';
import { reportWebglContextRestored } from './gpuDeviceHealth';

/** Observation window for C08 and for C10 / C11 after C08,
 * pre-registered by U2 from #259 V0's measurement: the
 * longest observed ordinary initialisation was 1.21 s
 * (7 runs, median 1,168 ms, range 1,017–1,207 ms), and the
 * window is fixed at roughly five times that. U2 does not
 * measure initialisation itself; V1a (#266) may re-fix the
 * value. */
export const CANVAS_RECOVERY_OBSERVATION_WINDOW_MS = 6000;

/** Delays (ms, each measured from the creation failure it
 * answers) of the remount creation retries (#445): after
 * a rebuild's creation is refused, at most this many
 * re-mounts are asked for, each strictly inside the C08
 * observation window — a retry whose turn would come at
 * or after the window's deadline is never scheduled, and
 * the window's failure determination stays the decider.
 * With a failure reported at once (the measured refusal
 * came 74 ms after the old context's loss, #444) the
 * retries fire at roughly 0.5 / 1.7 / 4.1 s into the
 * 6 s window: the ladder spans the window because the
 * refusal's two candidate causes clear on different
 * scales — the old context's release completes shortly
 * after its tree is gone, a GPU-process-side refusal can
 * take seconds. The initial creation is not counted
 * here: one rebuild makes at most 1 + this many creation
 * attempts, never an unbounded loop. */
export const CANVAS_RECOVERY_CREATION_RETRY_DELAYS_MS: readonly number[] = [
  400, 1_200, 2_400,
];

/** The creation-refusal signature (#470 body,
 * FIX-470-REFUSAL-SIGNATURE): the three marks a
 * refusal note must carry together for the layer to
 * determine the refusal at once, without spending
 * the ladder. Measured by the first stage's journal
 * captures (cumulative 8 episodes / 32 attempts /
 * 64 refusal entries, every entry identical): the
 * browser's fixed statusMessage for a page-side
 * blocked creation, and the refused canvas at its
 * just-created default size. The third mark — the
 * note being the remount's own create-error — is
 * structural: a note reaches the determination only
 * through this handler, inside the C08 wait, for the
 * rebuilding generation. A note missing any mark
 * (another message, another size, no size reported)
 * is not determined by signature and keeps the
 * ladder's answer. The wording is the capturing
 * browser's own; if a browser's wording differs, its
 * refusals simply never carry the signature and the
 * ladder decides, exactly as before this unit. */
export const CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_MESSAGE =
  'Web page caused context loss and was blocked';
export const CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_CANVAS_WIDTH = 300;
export const CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_CANVAS_HEIGHT = 150;

/** The recovery deadline (ms from the loss detection) the
 * fixation design fixes as authoritative
 * (FIX-GS16-RECOVERY-U1-DEADLINE; fixation addendum 2
 * §1): the recovery layer holds the deadline itself —
 * armed at the loss detection, released by a first-stage
 * restore — and at the deadline the second stage starts
 * on the same procedure as the manual trigger. The first
 * stage's restore ladder is cut off at the same value
 * (WEBGL_RESTORE_DEADLINE_MS in
 * lib/webglContextRecovery.ts; the U1 dedicated test pins
 * the two equal). A deadline expiry is a transition, not
 * a failure determination (addendum 5 No.2 keeps the two
 * records distinct). */
export const CANVAS_RECOVERY_DEADLINE_MS = 30_000;

/** The post-continuation stability watch's span
 * (#336): the count of completed frames after an
 * adopted continuation's recovery close that the
 * watch stands for, and the cap after which it
 * stands down even if the count was never reached.
 * The window each frame re-arms is the observation
 * window above — the layer's own bound for evidence
 * that is due. */
export const CANVAS_RECOVERY_CONTINUATION_WATCH_FRAMES = 90;
export const CANVAS_RECOVERY_CONTINUATION_WATCH_CAP_MS = 60000;

export type CanvasRecoveryPhase =
  | 'idle'
  /** A loss episode is open and the second stage has not
   * been attempted yet. */
  | 'lost'
  /** The attempt is spent; waiting for the new generation's
   * C08 (seed run + hooks / applier registered). */
  | 'rebuilding-c08'
  /** C08 landed; waiting for C10 / C11 (completed frames). */
  | 'rebuilding-frames'
  /** Failure determined (addendum 5 No.2); the record is
   * for the third stage. The episode is NOT closed for
   * budget purposes (addendum 5 No.11): it stays open
   * until the recovery completes or the manual restart
   * takes over, so a further loss recounts no budget. */
  | 'failed';

export type CanvasRecoveryFailureKind =
  /** (a) The rebuild path itself errored. */
  | 'rebuild-error'
  /** (b) C08 did not arrive inside the window. */
  | 'c08-timeout'
  /** (c) C10 / C11 did not arrive inside the window after C08. */
  | 'frames-timeout'
  /** (d) The new generation lost its context before C11. */
  | 'relost'
  /** (e) The creation refusal carried the #470
   * signature: determined at the refusal itself,
   * without spending the ladder
   * (FIX-470-REFUSAL-SIGNATURE). */
  | 'creation-refused';

export interface CanvasRecoveryFailure {
  kind: CanvasRecoveryFailureKind;
  /** The generation the failed attempt built. */
  generation: number;
  episode: number;
  message?: string;
}

export interface CanvasRecoverySnapshot {
  phase: CanvasRecoveryPhase;
  /** Current scene generation. The layout keys the main
   * scene by this value, so a bump remounts the Canvas. */
  generation: number;
  /** Mount attempt of the current generation's scene
   * subtree (#445): 0 for a rebuild's first mount,
   * bumped by each creation retry. The layout folds it
   * into the scene subtree's key, so a bump remounts the
   * subtree — resetting the scene error boundary that
   * caught the refusal — for a fresh creation attempt of
   * the same generation. Stays 0 for a generation whose
   * creation was never refused. */
  mountAttempt: number;
  /** Loss-episode counter (1-based once the first loss
   * opens). A loss after a *recovered* episode opens a
   * new episode with a fresh attempt; a loss while the
   * previous episode stands failed does not (addendum 5
   * No.11 — the budget is never recounted). */
  episode: number;
  /** The manual trigger can fire now: an episode is open
   * and its one attempt is unspent. */
  canRequestRebuild: boolean;
  /** A rebuild attempt is in flight (C08 or frames wait). */
  rebuilding: boolean;
  c08Reached: boolean;
  c10Reached: boolean;
  failure: CanvasRecoveryFailure | null;
  /** The frozen sim time (seconds) read from the owner at
   * the start of the open episode (U2c, #262); null when
   * no episode is open or no port was registered to read
   * from. Kept after a failure determination — the third
   * stage's evacuation carries it across a reload
   * (addendum 6, hole B) — and cleared when the episode
   * closes as recovered. */
  frozenSimTimeSec: number | null;
}

/** State evidence the scene reads at a completed frame
 * and passes with the frame note (addendum 1 §1: C11 is
 * backed by a state fingerprint / position statistics,
 * never by a single non-zero read). The scene-side values
 * are the simulation clock and the count of substeps that
 * actually ran — both advance only while the simulation
 * itself advances, so a stopped scene re-displayed frame
 * after frame presents the same evidence and cannot
 * complete C11. */
export interface CanvasRecoveryFrameEvidence {
  /** Simulation time (seconds) at the completed frame. */
  simTimeSec: number;
  /** Cumulative simulation substeps that actually ran up
   * to this frame (the checkpoint clock's count). */
  totalSubsteps: number;
}

/** The sim clock owner's own read / write port
 * (FIX-GS16-RECOVERY-U2C-CONSISTENCY; addendum 5 No.4,
 * addendum 6): the scene registers closures over its own
 * timeRef — the same closures its checkpoint live hooks
 * expose, registered here directly so the recovery layer
 * never depends on the checkpoint bridge (whose restore
 * path is refused in scenes the bridge cannot save). */
export interface CanvasRecoverySimTimePort {
  read(): number;
  write(value: number): void;
}

export interface CanvasRecoveryMachineDeps {
  /** Ask the layout to remount the main Canvas for the new
   * generation (the singleton drives this through the
   * snapshot: the generation bump is the request). */
  onRemountRequest?: (generation: number) => void;
  /** A creation retry re-asks the layout for the mount
   * (#445): the generation is unchanged; the attempt
   * distinguishes the new mount from the refused one.
   * (The singleton drives this through the snapshot's
   * mountAttempt, like onRemountRequest.) */
  onRemountRetry?: (generation: number, mountAttempt: number) => void;
  /** The episode closed as recovered: either the first
   * stage restored the current generation while the episode
   * was open, or the rebuild reached C11. */
  onRecovered?: (generation: number) => void;
  /** Failure was determined; the record is the third
   * stage's input. */
  onFailed?: (failure: CanvasRecoveryFailure) => void;
  /** The first stage's deadline (ms from the loss
   * detection; U1, #263). When set, the layer arms its
   * own deadline timer as the episode opens: if the
   * first stage has not closed the episode by then, the
   * second stage starts on the same procedure as the
   * manual trigger. When unset, no deadline runs — the
   * manual-only shape the machine's earlier unit tests
   * drive. */
  deadlineMs?: number;
  /** Whether the page is currently visible (the
   * post-continuation stability watch, #336): a
   * hidden page stops completing frames by the
   * browser's own rule, so at an expiry the watch
   * stands down instead of declaring a stall. When
   * unset, the page is treated as visible. */
  isVisible?: () => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** Detail the layout can attach to a creation-failure
 * note (#470 stage 1, FIX-470-CREATION-JOURNAL): the
 * refused canvas element's own size, when the event's
 * target carries one. Diagnostic only. */
export interface CanvasRecoveryCreationNoteDetail {
  canvasWidth?: number;
  canvasHeight?: number;
}

/** One entry of the creation journal (#470 stage 1,
 * FIX-470-CREATION-JOURNAL): the recovery layer's own
 * diagnostic record of an episode's creation attempts,
 * kept so a refusal's circumstances can be separated
 * after the fact — when the episode opened, when the
 * rebuild started, when each refusal arrived and what
 * the layer did with the note, when the layout
 * committed the replacement subtree, when creation
 * succeeded, and how the episode ended. The refusal's
 * statusMessage is kept verbatim: it is the only
 * browser-authored evidence the refusal carries. (The
 * browser's internal release bookkeeping is not
 * observable from product code; the journal separates
 * what the layer and the layout did, and when, so a
 * capture of an episode can be read against the
 * environment's own records.)
 * Diagnostic only: the journal is append-only side
 * data. Writing an entry never arms or clears a timer,
 * never moves a phase, and never changes a retry's
 * delay or count; it is not part of the snapshot (whose
 * shape is the layout's contract) — readers use
 * getCreationJournal(). Entries belong to the current
 * episode: a fresh episode starts a fresh journal, and
 * a closed episode's journal stays readable until the
 * next episode opens. The list is capped (the notes an
 * episode produces are bounded by its mounts, so the
 * cap only guards a pathological event source; entries
 * past the cap are dropped). */
export type CanvasRecoveryCreationJournalKind =
  | 'episode-opened'
  | 'rebuild-started'
  | 'creation-refused'
  | 'creation-retry-fired'
  | 'subtree-replaced'
  | 'creation-succeeded'
  | 'frames-standing'
  | 'frozen-write-back'
  | 'failure-determined'
  | 'episode-closed';

export interface CanvasRecoveryCreationJournalEntry {
  kind: CanvasRecoveryCreationJournalKind;
  /** The machine clock's reading when the entry was written. */
  atMs: number;
  episode: number;
  generation: number;
  /** The mount attempt the entry concerns, where one applies. */
  mountAttempt?: number;
  /** ms from the episode's opening (the loss detection). */
  sinceEpisodeOpenMs?: number;
  /** ms from the current rebuild's start. */
  sinceRebuildStartMs?: number;
  /** A refusal's statusMessage, verbatim (creation-refused only). */
  message?: string;
  /** What the layer did with a refusal note
   * (creation-refused only): the refusal carried the
   * #470 signature and was determined at once, a retry
   * was scheduled on the ladder, the note was a
   * duplicate while a retry was already pending, the
   * ladder was spent, or the retry's turn would have
   * come at/after the window's deadline. */
  refusalDisposition?:
    | 'signature-determined'
    | 'retry-scheduled'
    | 'duplicate-pending'
    | 'ladder-spent'
    | 'past-window-deadline';
  /** The scheduled retry's delay (retry-scheduled only). */
  retryDelayMs?: number;
  /** The refused canvas element's size (creation-refused, when reported). */
  canvasWidth?: number;
  canvasHeight?: number;
  /** The determined failure's kind (failure-determined only). */
  failureKind?: CanvasRecoveryFailureKind;
  /** Refusals recorded in this episode up to this entry
   * (failure-determined only). */
  refusalCount?: number;
  /** How the episode closed (episode-closed only). */
  closeReason?: 'restored' | 'recovered';
  /** The frame evidence read at the C10 frame
   * (frames-standing only): the baseline C11 must
   * advance past. */
  frameEvidence?: CanvasRecoveryFrameEvidence;
  /** The frozen sim time this entry concerns
   * (frozen-write-back: the value written back into
   * the new generation; episode-opened of an adopted
   * continuation: the value the handover record
   * carried). */
  frozenSimTimeSec?: number;
  /** The episode was opened by adopting the third
   * stage's reload continuation (episode-opened
   * only). */
  adoptedContinuation?: boolean;
}

export interface CanvasRecoveryMachine {
  /** The main scene's context was lost. A loss of the
   * current generation while a rebuild waits for C11 is
   * failure form (d); a loss tagged with a retired
   * generation is ignored. */
  contextLost(generation: number): void;
  /** The main scene's context was restored. Returns
   * 'stale' when the event belongs to a retired generation
   * — the caller must not let it act on the new generation
   * (no nonce bump, no banner change). */
  contextRestored(generation: number): 'current' | 'stale';
  /** The manual trigger. Fires only while an episode is
   * open and its attempt is unspent; returns whether it
   * fired. */
  requestRebuild(): boolean;
  /** Adopt a reload continuation (U3, #264): the page
   * was reloaded by the third stage after a failure
   * determination, and this fresh page's mount is the
   * episode's second stage-2 attempt (addendum 6, hole
   * A — at most two attempts per episode). Valid only
   * from 'idle', before any loss on this page: the
   * machine enters the C08 wait for generation 0 (the
   * reload was the remount, so no generation bump) with
   * the frozen value the evacuation carried across the
   * reload held for the write-back at the new
   * generation's port registration. Returns whether the
   * continuation was adopted. */
  adoptReloadContinuation(frozenSimTimeSec: number | null): boolean;
  /** C08 part: the tagged generation's seed effect ran. */
  noteSeed(generation: number): void;
  /** C08 part: the tagged generation's checkpoint live
   * hooks were registered. */
  noteLiveHooks(generation: number): void;
  /** C08 part: the tagged generation's initial-state
   * applier was registered. */
  noteApplier(generation: number): void;
  /** One completed frame published by the tagged
   * generation's scene, with the state evidence read at
   * that frame. Counts only after C08: the first frame
   * is C10; the recovery completes (C11) at a later frame
   * whose evidence has advanced past the C10 frame's
   * evidence (addendum 1 §1). A frame without evidence,
   * or with evidence identical to the C10 frame's, shows
   * no continuation and does not complete the recovery. */
  noteFrame(generation: number, evidence?: CanvasRecoveryFrameEvidence): void;
  /** The rebuild path itself errored (failure form (a)). */
  noteError(generation: number, message: string): void;
  /** The rebuilding generation's context creation was
   * refused (#445): the fresh Canvas died before any C08
   * part could run. While the C08 observation window
   * stands, the machine answers on the creation-retry
   * ladder (each retry bumps mountAttempt, re-asking the
   * layout for the mount); the window itself is never
   * extended, and a retry whose turn would come at or
   * after the window's deadline is never scheduled.
   * A note carrying the #470 signature (the fixed
   * statusMessage and the just-created default canvas
   * size, together) is answered before the ladder: the
   * refusal is determined at once as 'creation-refused'
   * and the episode hands over to the third stage
   * (FIX-470-REFUSAL-SIGNATURE). Notes for a retired
   * generation and notes outside the C08 wait are
   * ignored. */
  noteContextCreationFailed(generation: number, message?: string, detail?: CanvasRecoveryCreationNoteDetail): void;
  /** #470 stage 1: the layout reports that the scene
   * subtree's key changed — the previous subtree
   * unmounted in the same commit. Journaled only; no
   * behaviour hangs on it. */
  noteSceneSubtreeReplaced(generation: number, mountAttempt: number): void;
  /** #470 stage 1: the creation journal of the current
   * (or most recently closed) episode. */
  getCreationJournal(): readonly CanvasRecoveryCreationJournalEntry[];
  /** Register the sim clock owner's own port for a
   * generation (U2c, #262). When the port of the
   * generation a rebuild built registers while a frozen
   * value is still unapplied, the value is written back
   * through it at once — before that generation's frames
   * advance the clock — and marked applied. A
   * same-generation registration (a capture remount,
   * which never bumps the generation) never receives the
   * value. Returns the unregister function. */
  registerSimTimePort(
    generation: number,
    port: CanvasRecoverySimTimePort,
  ): () => void;
  /** Re-application gate (placements 1-2): while a rebuild
   * waits for the new generation's C08, re-application is
   * refused with this reason; otherwise null. */
  reapplyBlockReason(): string | null;
  getSnapshot(): CanvasRecoverySnapshot;
  /** Snapshot-change subscription (external store). */
  subscribe(fn: () => void): () => void;
  dispose(): void;
}

export function createCanvasRecoveryMachine(
  deps: CanvasRecoveryMachineDeps,
): CanvasRecoveryMachine {
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>));
  const now = deps.now ?? (() => Date.now());

  let disposed = false;
  let phase: CanvasRecoveryPhase = 'idle';
  let generation = 0;
  let episode = 0;
  let marks = { seed: false, liveHooks: false, applier: false };
  /** State evidence of the C10 frame; C11 is a later
   * frame whose evidence advanced past this one. */
  let c10Evidence: CanvasRecoveryFrameEvidence | null = null;
  let c10Reached = false;
  let failure: CanvasRecoveryFailure | null = null;
  let timer: unknown = null;
  /** Creation retry (#445): the current rebuild's mount
   * attempt and spent retries, the pending retry's timer,
   * and the C08 window's deadline on the machine's clock
   * (recorded where a rebuild's window is armed; a retry
   * is scheduled only strictly before it). */
  let mountAttempt = 0;
  let creationRetriesUsed = 0;
  let creationRetryTimer: unknown = null;
  let c08WindowDeadlineAtMs: number | null = null;
  /** Creation journal (#470 stage 1,
   * FIX-470-CREATION-JOURNAL): diagnostic side data —
   * see the entry type's doc. The two readings feed the
   * entries' relative stamps and nothing else; no
   * behaviour reads the journal. */
  let journal: CanvasRecoveryCreationJournalEntry[] = [];
  let journalOpenedAtMs: number | null = null;
  let journalRebuildAtMs: number | null = null;
  let journalRefusals = 0;
  const JOURNAL_CAP = 512;
  const journalPush = (
    entry: CanvasRecoveryCreationJournalEntry,
  ): void => {
    if (journal.length >= JOURNAL_CAP) return;
    journal.push(entry);
  };
  const journalStamp = (): {
    atMs: number;
    sinceEpisodeOpenMs?: number;
    sinceRebuildStartMs?: number;
  } => {
    const t = now();
    return {
      atMs: t,
      ...(journalOpenedAtMs !== null
        ? { sinceEpisodeOpenMs: t - journalOpenedAtMs }
        : {}),
      ...(journalRebuildAtMs !== null
        ? { sinceRebuildStartMs: t - journalRebuildAtMs }
        : {}),
    };
  };
  const journalOpenEpisode = (provenance?: {
    adoptedContinuation?: boolean;
    frozenSimTimeSec?: number;
  }): void => {
    journal = [];
    journalRefusals = 0;
    journalRebuildAtMs = null;
    journalOpenedAtMs = now();
    journalPush({
      kind: 'episode-opened',
      ...journalStamp(),
      episode,
      generation,
      ...(provenance?.adoptedContinuation
        ? { adoptedContinuation: true }
        : {}),
      ...(provenance?.frozenSimTimeSec !== undefined
        ? { frozenSimTimeSec: provenance.frozenSimTimeSec }
        : {}),
    });
  };
  const journalNoteRebuildStart = (): void => {
    journalRebuildAtMs = now();
    journalPush({
      kind: 'rebuild-started',
      ...journalStamp(),
      episode,
      generation,
      mountAttempt,
    });
  };
  /** The verification form's retention entry (#470
   * body): the frozen value was written back through
   * the new generation's own port. Journaled only
   * where a write actually happens; the write itself
   * is U2c's behaviour, unchanged. */
  const journalNoteFrozenWriteBack = (value: number): void => {
    journalPush({
      kind: 'frozen-write-back',
      ...journalStamp(),
      episode,
      generation,
      mountAttempt,
      frozenSimTimeSec: value,
    });
  };
  /** The sim clock owner's registered port (U2c) and the
   * frozen value read through it at the episode's start. */
  let simTimePort: {
    generation: number;
    port: CanvasRecoverySimTimePort;
  } | null = null;
  let frozenSimTimeSec: number | null = null;
  let frozenFromGeneration = -1;
  /** The port instance the frozen value was written back
   * through; a re-registration (a fresh port instance for
   * the same rebuilding generation, whose clock restarted
   * with its mount) receives the value again. */
  let frozenAppliedPort: CanvasRecoverySimTimePort | null = null;

  /** Post-continuation stability watch (#336): set
   * when this page adopted a reload continuation;
   * armed when that episode closes as recovered. */
  let continuationAdopted = false;
  let watchArmed = false;
  let watchSpent = false;
  let watchFrames = 0;
  let watchTimer: unknown = null;
  let watchCapTimer: unknown = null;
  /** The watch's clock reading at its arming and at
   * each frame it counted (second gate, #302
   * follow-up): the silence between two counted
   * frames is itself the evidence the watch exists
   * for. A timer cannot run while the main thread is
   * blocked — and the block is what causes the
   * silence — so the evidence is also evaluated
   * where it lands: at the counted frame that ends
   * the silence, and at the cap. */
  let watchLastFrameAtMs: number | null = null;

  const listeners = new Set<() => void>();
  let snapshot: CanvasRecoverySnapshot = buildSnapshot();

  function buildSnapshot(): CanvasRecoverySnapshot {
    return {
      phase,
      generation,
      mountAttempt,
      episode,
      canRequestRebuild: phase === 'lost',
      rebuilding: phase === 'rebuilding-c08' || phase === 'rebuilding-frames',
      c08Reached: marks.seed && marks.liveHooks && marks.applier,
      c10Reached,
      failure,
      frozenSimTimeSec,
    };
  }

  function emit(): void {
    snapshot = buildSnapshot();
    listeners.forEach((fn) => fn());
  }

  const cancelTimer = (): void => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  /** Creation retry (#445): drop a pending retry. Called
   * on every exit from the C08 wait (failure determined,
   * C08 reached, dispose) so a spent rebuild's retry can
   * never fire into a later state. */
  const cancelCreationRetry = (): void => {
    if (creationRetryTimer !== null) {
      clearTimer(creationRetryTimer);
      creationRetryTimer = null;
    }
  };

  /** Creation retry (#445): a fresh rebuild's ladder —
   * no retries spent, first mount, and the C08 window's
   * deadline recorded from the machine's clock. Called
   * at each rebuild start, beside the window's arming. */
  const resetCreationRetry = (): void => {
    cancelCreationRetry();
    creationRetriesUsed = 0;
    mountAttempt = 0;
    c08WindowDeadlineAtMs = now() + CANVAS_RECOVERY_OBSERVATION_WINDOW_MS;
    journalNoteRebuildStart();
  };

  /** The first stage's deadline timer (U1), kept apart
   * from the observation-window timer: the deadline runs
   * while the phase is 'lost', the window while a rebuild
   * waits for its evidence. */
  let deadlineTimer: unknown = null;
  const cancelDeadline = (): void => {
    if (deadlineTimer !== null) {
      clearTimer(deadlineTimer);
      deadlineTimer = null;
    }
  };
  const armDeadline = (): void => {
    cancelDeadline();
    if (deps.deadlineMs === undefined) return;
    deadlineTimer = setTimer(() => {
      deadlineTimer = null;
      if (disposed) return;
      // The deadline is the layer's own (addendum 2 §1):
      // at the deadline, with the episode still open and
      // the first stage uncompleted, the second stage
      // starts on the manual trigger's procedure. An
      // expiry is a transition, not a failure (addendum 5
      // No.2).
      if (phase === 'lost') beginRebuild();
    }, deps.deadlineMs);
  };

  const fail = (kind: CanvasRecoveryFailureKind, message?: string): void => {
    cancelTimer();
    cancelDeadline();
    cancelCreationRetry();
    phase = 'failed';
    journalPush({
      kind: 'failure-determined',
      ...journalStamp(),
      episode,
      generation,
      mountAttempt,
      failureKind: kind,
      refusalCount: journalRefusals,
    });
    failure = { kind, generation, episode, message };
    emit();
    deps.onFailed?.(failure);
  };

  const startWindow = (onTimeout: () => void): void => {
    cancelTimer();
    timer = setTimer(() => {
      timer = null;
      if (disposed) return;
      onTimeout();
    }, CANVAS_RECOVERY_OBSERVATION_WINDOW_MS);
  };

  const mark = (key: 'seed' | 'liveHooks' | 'applier', gen: number): void => {
    if (disposed) return;
    if (gen !== generation) return;
    if (phase !== 'rebuilding-c08') return;
    if (marks[key]) return;
    marks = { ...marks, [key]: true };
    if (marks.seed && marks.liveHooks && marks.applier) {
      // C08 reached: the creation demonstrably succeeded,
      // so a still-pending creation retry is moot (#445).
      cancelCreationRetry();
      phase = 'rebuilding-frames';
      journalPush({
        kind: 'creation-succeeded',
        ...journalStamp(),
        episode,
        generation,
        mountAttempt,
      });
      c10Evidence = null;
      startWindow(() => {
        if (phase === 'rebuilding-frames') fail('frames-timeout');
      });
    }
    emit();
  };

  /** The second stage's start procedure, shared by the
   * manual trigger and the deadline (U1): the attempt is
   * spent, the generation is retired first, and the
   * remount is requested for the new generation. Fires
   * only while an episode is open in 'lost'. */
  const beginRebuild = (): boolean => {
    if (disposed) return false;
    if (phase !== 'lost') return false;
    cancelDeadline();
    generation += 1;
    marks = { seed: false, liveHooks: false, applier: false };
    c10Evidence = null;
    c10Reached = false;
    phase = 'rebuilding-c08';
    resetCreationRetry();
    startWindow(() => {
      if (phase === 'rebuilding-c08') fail('c08-timeout');
    });
    emit();
    deps.onRemountRequest?.(generation);
    return true;
  };

  /* -------- post-continuation stability watch (#336) -------- */

  const cancelWatchTimers = (): void => {
    if (watchTimer !== null) {
      clearTimer(watchTimer);
      watchTimer = null;
    }
    if (watchCapTimer !== null) {
      clearTimer(watchCapTimer);
      watchCapTimer = null;
    }
  };

  const disarmWatch = (): void => {
    watchArmed = false;
    watchSpent = true;
    watchLastFrameAtMs = null;
    cancelWatchTimers();
  };

  /** The watch's stall evaluation, shared by every
   * path that can reach it: the window's expiry, a
   * counted frame that ends a full window of silence,
   * and the cap's expiry when such a silence is
   * already in evidence. The outcome depends on the
   * evidence alone, never on which path ran first. */
  const evaluateWatchStall = (): void => {
    if (phase !== 'idle') {
      disarmWatch();
      return;
    }
    if (deps.isVisible && !deps.isVisible()) {
      // A hidden page's frames are stopped by the
      // browser, not by a stalled recovery.
      disarmWatch();
      return;
    }
    // The recovered continuation stopped completing
    // frames while the page stands visible and the
    // phase reads idle: the recovery is stalled, not
    // recovered. The frozen value is read through
    // the port exactly as at a loss detection, a new
    // episode opens, and the second stage starts at
    // once on the manual trigger's procedure — no
    // loss was delivered, so the first stage has
    // nothing to restore.
    disarmWatch();
    frozenSimTimeSec =
      simTimePort !== null && simTimePort.generation === generation
        ? simTimePort.port.read()
        : null;
    frozenFromGeneration = generation;
    frozenAppliedPort = null;
    episode += 1;
    journalOpenEpisode();
    generation += 1;
    marks = { seed: false, liveHooks: false, applier: false };
    c10Evidence = null;
    c10Reached = false;
    phase = 'rebuilding-c08';
    resetCreationRetry();
    startWindow(() => {
      if (phase === 'rebuilding-c08') fail('c08-timeout');
    });
    emit();
    deps.onRemountRequest?.(generation);
  };

  const onWatchWindowExpired = (): void => {
    watchTimer = null;
    if (disposed || !watchArmed) return;
    evaluateWatchStall();
  };

  const armWatchWindow = (): void => {
    if (watchTimer !== null) clearTimer(watchTimer);
    watchTimer = setTimer(
      onWatchWindowExpired,
      CANVAS_RECOVERY_OBSERVATION_WINDOW_MS,
    );
  };

  const armWatch = (): void => {
    if (watchSpent || watchArmed) return;
    watchArmed = true;
    watchFrames = 0;
    watchLastFrameAtMs = now();
    armWatchWindow();
    watchCapTimer = setTimer(() => {
      watchCapTimer = null;
      if (disposed || !watchArmed) return;
      // The cap ends the watch's span. If a full
      // observation window of silence is already in
      // evidence at the cap, the stall is declared on
      // that evidence rather than stood down unseen:
      // after a long block, which of the watch's
      // timers runs first is a scheduling accident,
      // not a property of the recovery.
      if (
        watchLastFrameAtMs !== null &&
        now() - watchLastFrameAtMs >=
          CANVAS_RECOVERY_OBSERVATION_WINDOW_MS
      ) {
        evaluateWatchStall();
        return;
      }
      disarmWatch();
    }, CANVAS_RECOVERY_CONTINUATION_WATCH_CAP_MS);
  };

  return {
    contextLost(gen: number): void {
      if (disposed) return;
      if (gen !== generation) return;
      if (phase === 'rebuilding-c08' || phase === 'rebuilding-frames') {
        // The new generation lost its own context before
        // C11: failure form (d). The attempt is spent.
        fail('relost');
        return;
      }
      if (phase === 'lost') return;
      if (phase === 'failed') {
        // Addendum 5 No.11: a failure determination is
        // neither a completed recovery nor the handover
        // to the manual restart — the episode stays open
        // until one of those, so a re-loss while failed
        // opens no new episode and recounts no attempt
        // budget. (The record already handed to the third
        // stage stands; the exit from failed is the
        // reload / the third stage, not a fresh budget.)
        return;
      }
      // idle: a fresh loss opens a new episode with a
      // fresh attempt budget. A loss after a *recovered*
      // episode lands here, because the recovery returned
      // the phase to idle.
      episode += 1;
      journalOpenEpisode();
      phase = 'lost';
      // U2c: the frozen value is the owner's value read at
      // the start of the episode (addendum 6), through the
      // port registered for this generation. Without a
      // port the layer holds nothing and the remount
      // restarts the clock as it did before U2c.
      frozenSimTimeSec =
        simTimePort !== null && simTimePort.generation === gen
          ? simTimePort.port.read()
          : null;
      frozenFromGeneration = gen;
      frozenAppliedPort = null;
      // U1: the layer's own deadline starts at the
      // detection (addendum 2 §1).
      armDeadline();
      emit();
    },
    contextRestored(gen: number): 'current' | 'stale' {
      if (disposed) return 'stale';
      if (gen !== generation) return 'stale';
      if (phase === 'lost') {
        // The first stage restored the current generation:
        // the episode closes as recovered without spending
        // the second stage's attempt. The clock was never
        // reset, so the frozen value is simply discarded,
        // and the deadline is released (addendum 2 §1).
        phase = 'idle';
        frozenSimTimeSec = null;
        frozenAppliedPort = null;
        cancelDeadline();
        journalPush({
          kind: 'episode-closed',
          ...journalStamp(),
          episode,
          generation,
          closeReason: 'restored',
        });
        emit();
        deps.onRecovered?.(gen);
      }
      // While rebuilding, a restored for the current
      // generation is expected (the fresh context's own
      // lifecycle) and changes nothing here: C08 / C10 /
      // C11 are the recovery's evidence, not this event.
      return 'current';
    },
    requestRebuild(): boolean {
      return beginRebuild();
    },
    adoptReloadContinuation(frozen: number | null): boolean {
      if (disposed) return false;
      if (phase !== 'idle') return false;
      // The reload itself was the remount (U3, #264):
      // generation 0 of this fresh page is the rebuilt
      // generation, so the C08 wait starts without a
      // generation bump and the scene's notes for
      // generation 0 are the evidence. The frozen value
      // is held as if read at this episode's start from
      // a generation before this page
      // (frozenFromGeneration = -1), so the existing
      // write-back in registerSimTimePort delivers it to
      // generation 0's port. A loss before C11 is
      // failure form (d), a silent mount is form (b) —
      // both already handled by the phases entered here.
      episode += 1;
      frozenSimTimeSec = frozen;
      // #470 body: the continuation's journal opens by
      // naming the handover it continues and the
      // frozen value the record carried, so the
      // successor document's own journal composes with
      // the third stage's record into the verification
      // form.
      journalOpenEpisode({
        adoptedContinuation: true,
        ...(frozen !== null ? { frozenSimTimeSec: frozen } : {}),
      });
      marks = { seed: false, liveHooks: false, applier: false };
      c10Evidence = null;
      c10Reached = false;
      failure = null;
      frozenFromGeneration = -1;
      frozenAppliedPort = null;
      continuationAdopted = true;
      phase = 'rebuilding-c08';
      resetCreationRetry();
      startWindow(() => {
        if (phase === 'rebuilding-c08') fail('c08-timeout');
      });
      emit();
      // A port may already be registered for generation
      // 0 (this module's startup adoption is not ordered
      // against the scene's mount effect): write the
      // frozen value back through it now.
      if (
        frozenSimTimeSec !== null &&
        simTimePort !== null &&
        simTimePort.generation === generation &&
        simTimePort.port !== frozenAppliedPort
      ) {
        simTimePort.port.write(frozenSimTimeSec);
        frozenAppliedPort = simTimePort.port;
        journalNoteFrozenWriteBack(frozenSimTimeSec);
      }
      return true;
    },
    noteSeed(gen: number): void {
      mark('seed', gen);
    },
    noteLiveHooks(gen: number): void {
      mark('liveHooks', gen);
    },
    noteApplier(gen: number): void {
      mark('applier', gen);
    },
    noteFrame(gen: number, evidence?: CanvasRecoveryFrameEvidence): void {
      if (disposed) return;
      if (gen !== generation) return;
      // Post-continuation stability watch (#336): a
      // completed frame while the watch stands is the
      // evidence the recovery is alive — it re-arms
      // the window, and the frame that reaches the
      // watch's count ends the watch as satisfied.
      if (watchArmed && phase === 'idle') {
        // Second gate (#302 follow-up): a counted frame
        // that ends a full observation window of silence
        // is evaluated on that silence directly. The
        // window's timer cannot run while the main
        // thread is blocked — and the block is what
        // caused the silence — so after a long block
        // the declaration otherwise depends on the
        // overdue timers' scheduling order when the
        // thread frees. (In the #302 confirmation frame
        // the declaration followed the completing frame
        // by tens of ms for exactly this reason.)
        if (
          watchLastFrameAtMs !== null &&
          now() - watchLastFrameAtMs >=
            CANVAS_RECOVERY_OBSERVATION_WINDOW_MS
        ) {
          evaluateWatchStall();
        } else {
          watchLastFrameAtMs = now();
          watchFrames += 1;
          if (watchFrames >= CANVAS_RECOVERY_CONTINUATION_WATCH_FRAMES) {
            disarmWatch();
          } else {
            armWatchWindow();
          }
        }
      }
      if (phase !== 'rebuilding-frames') return;
      if (!c10Reached) {
        // First completed frame after C08: the display
        // stands back up (C10). Its evidence is the
        // baseline C11 must advance past.
        c10Reached = true;
        c10Evidence = evidence ?? null;
        // #470 body: the verification form records
        // C10's standing as its own journal entry, so
        // the drawing's return is readable separately
        // from the creation before it and the C11
        // completion after it.
        journalPush({
          kind: 'frames-standing',
          ...journalStamp(),
          episode,
          generation,
          mountAttempt,
          ...(evidence ? { frameEvidence: { ...evidence } } : {}),
        });
        emit();
        return;
      }
      // C11 (addendum 1 §1): the simulation continuing,
      // backed by the state evidence advancing between
      // frames — the sim clock or the count of substeps
      // that actually ran moved past the C10 frame's
      // values. A frame with no evidence, or with the
      // C10 frame's evidence unchanged (a stopped scene
      // re-displayed), shows no continuation: the wait
      // continues and the window's failure form (c)
      // decides if advancement never comes.
      const advanced =
        evidence != null &&
        c10Evidence != null &&
        (evidence.simTimeSec > c10Evidence.simTimeSec ||
          evidence.totalSubsteps > c10Evidence.totalSubsteps);
      if (!advanced) return;
      // C10 + C11 observed: the episode closes as
      // recovered (addendum 6, hole E: recovery completes
      // when the stage's path stands the scene up and
      // C10 + C11 are observed). The frozen value has been
      // written back and the clock runs from it; the
      // layer's copy is released.
      cancelTimer();
      phase = 'idle';
      frozenSimTimeSec = null;
      frozenAppliedPort = null;
      journalPush({
        kind: 'episode-closed',
        ...journalStamp(),
        episode,
        generation,
        closeReason: 'recovered',
      });
      emit();
      deps.onRecovered?.(gen);
      // Post-continuation stability watch (#336):
      // an adopted continuation's close is watched
      // for the start-up span that follows it.
      if (continuationAdopted) armWatch();
    },
    noteError(gen: number, message: string): void {
      if (disposed) return;
      if (gen !== generation) return;
      if (phase !== 'rebuilding-c08' && phase !== 'rebuilding-frames') return;
      fail('rebuild-error', message);
    },
    noteContextCreationFailed(gen: number, message?: string, detail?: CanvasRecoveryCreationNoteDetail): void {
      if (disposed) return;
      if (gen !== generation) return;
      if (phase !== 'rebuilding-c08') return;
      // #470 stage 1 (FIX-470-CREATION-JOURNAL): every
      // refusal note that reaches the layer's guards is
      // journaled with the browser's statusMessage
      // verbatim and the disposition the layer takes,
      // before the disposition runs. The journal write
      // is side data only — the guards, the ladder, the
      // deadline comparison and the timer below are the
      // #445 behaviour, unchanged.
      const refusedBase = {
        kind: 'creation-refused' as const,
        ...journalStamp(),
        episode,
        generation,
        mountAttempt,
        ...(message !== undefined ? { message } : {}),
        ...(detail?.canvasWidth !== undefined
          ? { canvasWidth: detail.canvasWidth }
          : {}),
        ...(detail?.canvasHeight !== undefined
          ? { canvasHeight: detail.canvasHeight }
          : {}),
      };
      // #470 body (FIX-470-REFUSAL-SIGNATURE): a
      // refusal carrying the signature is determined
      // at once, before any ladder bookkeeping — the
      // pending retry (if an earlier, unsigned refusal
      // scheduled one) is cancelled by the
      // determination itself, and no rung is spent on
      // a refusal the measurements show never clears
      // inside this document. The determination is by
      // the signature, an event; no elapsed time is
      // consulted (D3).
      if (
        message === CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_MESSAGE &&
        detail?.canvasWidth ===
          CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_CANVAS_WIDTH &&
        detail?.canvasHeight ===
          CANVAS_RECOVERY_CREATION_REFUSAL_SIGNATURE_CANVAS_HEIGHT
      ) {
        journalRefusals += 1;
        journalPush({
          ...refusedBase,
          refusalDisposition: 'signature-determined',
        });
        fail('creation-refused', message);
        return;
      }
      // One pending retry at a time: a second refusal
      // note for the same mount (the boundary and the
      // console can both report one refusal) does not
      // stack another rung.
      if (creationRetryTimer !== null) {
        journalRefusals += 1;
        journalPush({ ...refusedBase, refusalDisposition: 'duplicate-pending' });
        return;
      }
      if (
        creationRetriesUsed >=
        CANVAS_RECOVERY_CREATION_RETRY_DELAYS_MS.length
      ) {
        // The ladder is spent. Nothing is scheduled and
        // nothing is extended: the window's own timer
        // determines the failure at its original
        // deadline, exactly as a rebuild without the
        // retry.
        journalRefusals += 1;
        journalPush({ ...refusedBase, refusalDisposition: 'ladder-spent' });
        return;
      }
      const delay =
        CANVAS_RECOVERY_CREATION_RETRY_DELAYS_MS[creationRetriesUsed];
      if (
        c08WindowDeadlineAtMs !== null &&
        now() + delay >= c08WindowDeadlineAtMs
      ) {
        // The retry's turn would come at or after the
        // window's deadline: never scheduled, for the
        // same reason as the spent ladder above.
        journalRefusals += 1;
        journalPush({ ...refusedBase, refusalDisposition: 'past-window-deadline' });
        return;
      }
      journalRefusals += 1;
      journalPush({ ...refusedBase, refusalDisposition: 'retry-scheduled', retryDelayMs: delay });
      creationRetryTimer = setTimer(() => {
        creationRetryTimer = null;
        if (disposed) return;
        if (phase !== 'rebuilding-c08') return;
        creationRetriesUsed += 1;
        mountAttempt += 1;
        journalPush({
          kind: 'creation-retry-fired',
          ...journalStamp(),
          episode,
          generation,
          mountAttempt,
        });
        emit();
        deps.onRemountRetry?.(generation, mountAttempt);
      }, delay);
    },
    noteSceneSubtreeReplaced(gen: number, attempt: number): void {
      if (disposed) return;
      if (gen !== generation) return;
      if (phase !== 'rebuilding-c08' && phase !== 'rebuilding-frames') return;
      journalPush({
        kind: 'subtree-replaced',
        ...journalStamp(),
        episode,
        generation,
        mountAttempt: attempt,
      });
    },
    getCreationJournal(): readonly CanvasRecoveryCreationJournalEntry[] {
      return journal.slice();
    },
    registerSimTimePort(
      gen: number,
      port: CanvasRecoverySimTimePort,
    ): () => void {
      if (disposed) return () => {};
      simTimePort = { generation: gen, port };
      // U2c write-back: the generation a rebuild built has
      // registered its owner's port while the frozen value
      // is still unapplied — write it back now, before the
      // new generation's frames advance the clock from
      // zero. Only the rebuild's own generation receives
      // it (gen > the generation the value was read from);
      // a same-generation registration never does.
      if (
        frozenSimTimeSec !== null &&
        port !== frozenAppliedPort &&
        gen === generation &&
        gen > frozenFromGeneration &&
        (phase === 'rebuilding-c08' || phase === 'rebuilding-frames')
      ) {
        port.write(frozenSimTimeSec);
        frozenAppliedPort = port;
        journalNoteFrozenWriteBack(frozenSimTimeSec);
      }
      return () => {
        if (
          simTimePort !== null &&
          simTimePort.generation === gen &&
          simTimePort.port === port
        ) {
          simTimePort = null;
        }
      };
    },
    reapplyBlockReason(): string | null {
      if (phase !== 'rebuilding-c08') return null;
      return 'コンテキスト喪失からの作り直しが進行中で、新しいシーンの初期化（C08）がまだ完了していないため、再適用できません。作り直しの完了後に改めてお試しください。';
    },
    getSnapshot(): CanvasRecoverySnapshot {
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
      cancelTimer();
      cancelDeadline();
      cancelCreationRetry();
      cancelWatchTimers();
    },
  };
}

/* ---------------- singleton + external store ---------------- */

const canvasRecoveryMachine = createCanvasRecoveryMachine({
  // The stability watch's visibility probe (#336):
  // a hidden page's stopped frames are the browser's
  // own doing, never a stalled recovery.
  isVisible: () =>
    typeof document === 'undefined' || document.visibilityState !== 'hidden',
  // U1 (#263): the singleton runs with the fixation's
  // deadline, so an episode the first stage cannot close
  // starts the second stage automatically at 30 s.
  deadlineMs: CANVAS_RECOVERY_DEADLINE_MS,
  onRecovered: () => {
    // A recovered episode clears the WebGL-lost banner:
    // the context the banner reported on is back (first
    // stage) or replaced (second stage).
    reportWebglContextRestored();
  },
});

/** The current scene generation. Components capture this
 * once at mount and tag every recovery note with the
 * captured value; reading it live at note time would let a
 * retired tree speak for the new generation. */
export function getCanvasRecoveryGeneration(): number {
  return canvasRecoveryMachine.getSnapshot().generation;
}

/** Register the sim clock owner's own port for a scene
 * generation (U2c, #262): the scene passes closures over
 * its own timeRef, so the layer can read the frozen value
 * at a loss and write it back into the rebuilt
 * generation. Returns the unregister function. */
export function registerCanvasRecoverySimTimePort(
  generation: number,
  port: CanvasRecoverySimTimePort,
): () => void {
  return canvasRecoveryMachine.registerSimTimePort(generation, port);
}

export function noteCanvasRecoveryContextLost(generation: number): void {
  canvasRecoveryMachine.contextLost(generation);
}

/** Returns 'stale' for a retired generation's restored —
 * the caller must not bump the recovery nonce or clear the
 * banner for it (C12). */
export function noteCanvasRecoveryContextRestored(
  generation: number,
): 'current' | 'stale' {
  return canvasRecoveryMachine.contextRestored(generation);
}

/** The manual second-stage trigger (the health banner's
 * rebuild action). One attempt per loss episode. */
export function requestCanvasRebuild(): boolean {
  return canvasRecoveryMachine.requestRebuild();
}

/** Adopt a reload continuation in the singleton (U3,
 * #264): called by the third stage at startup when its
 * page-outside record carries a determined failure from
 * the page that reloaded. */
export function adoptCanvasRecoveryReloadContinuation(
  frozenSimTimeSec: number | null,
): boolean {
  return canvasRecoveryMachine.adoptReloadContinuation(frozenSimTimeSec);
}

export function noteCanvasRecoverySeed(generation: number): void {
  canvasRecoveryMachine.noteSeed(generation);
}

export function noteCanvasRecoveryLiveHooks(generation: number): void {
  canvasRecoveryMachine.noteLiveHooks(generation);
}

export function noteCanvasRecoveryApplier(generation: number): void {
  canvasRecoveryMachine.noteApplier(generation);
}

/** Hot path (called at every completed frame's tail):
 * an O(1) phase check inside the machine; a no-op unless
 * the current generation is waiting for C10 / C11. The
 * evidence is the state fingerprint / position statistics
 * the scene reads at the completed frame (addendum 1
 * §1); C11 requires it to advance past the C10 frame's. */
export function noteCanvasRecoveryFrame(
  generation: number,
  evidence?: CanvasRecoveryFrameEvidence,
): void {
  canvasRecoveryMachine.noteFrame(generation, evidence);
}

export function noteCanvasRecoveryError(generation: number, message: string): void {
  canvasRecoveryMachine.noteError(generation, message);
}

/** The rebuilding generation's context creation was
 * refused (#445): the singleton answers inside the C08
 * window on the creation-retry ladder, except a note
 * carrying the #470 signature, which is determined at
 * once (FIX-470-REFUSAL-SIGNATURE). Called by the
 * layout, which listens for the scene canvas's
 * webglcontextcreationerror event — the refusal's own
 * signal, and the only one that reaches product code
 * (the renderer constructor's throw is caught by the
 * scene error boundary above the dead subtree). */
export function noteCanvasRecoveryContextCreationFailed(
  generation: number,
  message?: string,
  detail?: CanvasRecoveryCreationNoteDetail,
): void {
  canvasRecoveryMachine.noteContextCreationFailed(generation, message, detail);
}

/** #470 stage 1: the layout reports that the scene
 * subtree's key changed (the previous subtree unmounted
 * in the same commit). Journaled only. */
export function noteCanvasRecoverySceneSubtreeReplaced(
  generation: number,
  mountAttempt: number,
): void {
  canvasRecoveryMachine.noteSceneSubtreeReplaced(generation, mountAttempt);
}

/** #470 stage 1: the creation journal of the current (or
 * most recently closed) episode. See the entry type's
 * doc in this module. */
export function getCanvasRecoveryCreationJournal(): readonly CanvasRecoveryCreationJournalEntry[] {
  return canvasRecoveryMachine.getCreationJournal();
}

/** #470 supplement (FIX-470-CREATION-JOURNAL-DIAG-EXPOSURE):
 * the creation journal's read-only window surface for the
 * ?diag=1 diagnostic family — window.__kaloCreationJournal,
 * a single reader installed and removed through these two
 * functions, following the lib/benchPack.ts discipline for
 * __kaloBench (the lib owns install/uninstall; the ?diag=1
 * gate itself is applied by the caller, the layout effect
 * in components/AppRootLayout.tsx). The surface exists so
 * the real-GPU confirmation kit can read an episode's
 * journal even while the scene subtree — the __kaloDiag
 * hook's home — is unmounted after a refused creation.
 * Each call returns a fresh snapshot (a new array of entry
 * copies): reading can never mutate the machine's journal,
 * and the surface offers no write path into the machine.
 * Install is idempotent; uninstall removes only the
 * window surface and leaves the journal itself as is. */
export function installCreationJournalSurface(): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as {
    __kaloCreationJournal?: () => readonly CanvasRecoveryCreationJournalEntry[];
  };
  if (w.__kaloCreationJournal) return;
  w.__kaloCreationJournal = () =>
    canvasRecoveryMachine.getCreationJournal().map((entry) => ({ ...entry }));
}

export function uninstallCreationJournalSurface(): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as {
    __kaloCreationJournal?: () => readonly CanvasRecoveryCreationJournalEntry[];
  };
  delete w.__kaloCreationJournal;
}

/** Re-application gate for lib/gpgpuInitialState.ts and
 * lib/gpgpuCheckpointBridge.ts: the refusal reason while a
 * rebuild waits for C08, otherwise null. */
export function canvasRecoveryReapplyBlockReason(): string | null {
  return canvasRecoveryMachine.reapplyBlockReason();
}

export function subscribeCanvasRecovery(fn: () => void): () => void {
  return canvasRecoveryMachine.subscribe(fn);
}

export function getCanvasRecoverySnapshot(): CanvasRecoverySnapshot {
  return canvasRecoveryMachine.getSnapshot();
}

export function useCanvasRecovery(): CanvasRecoverySnapshot {
  return useSyncExternalStore(
    subscribeCanvasRecovery,
    getCanvasRecoverySnapshot,
    getCanvasRecoverySnapshot,
  );
}
