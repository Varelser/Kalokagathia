import React from 'react';
import {
  getSplatColumns,
  setSplatColumns,
  subscribeSplatColumns,
  type SplatColumns,
} from './gpgpuSplatColumns';
import type {
  PointCloudAssetIdentity,
  PointCloudProvenance,
} from './pointCloudContract';

// ── Splat edit session (U7-3 S8) ──────────────────────────
// The wiring between the edit grammar (lib/gpgpuSplat
// Edit.ts — pure functions that write nothing) and the
// loaded scene (the shared splat-columns store). A session
// owns three things the grammar deliberately does not:
//  - commit （確定）: a grammar result is written back
//    through setSplatColumns, so the draw side — which
//    consumes the store through useSplatColumns — shows
//    the edited set. An edit that never reaches the store
//    is not an edit of the scene.
//  - restore （復元）: the pre-edit sets are kept as a
//    history stack. Undo walks it back one commit at a
//    time; restore-base returns to the set the session
//    began from in one step. Rows a crop removed live in
//    the history's earlier set, so a crop is restorable
//    exactly like any other edit (the S8 brief §3 rule).
//  - the document identity of the set under edit: when a
//    saved edit document is loaded, its asset identity and
//    provenance (the S1 common contract) ride the session,
//    so a later save continues the same asset's revision
//    instead of minting a stranger.
//
// The store can also change outside the session (a new
// file load, a clear). The session tracks the store object
// it last wrote or began from; when the store holds a
// different object, the session re-bases on it (history
// cleared, document identity cleared) rather than
// restoring a set the user has since replaced.

/** How many committed states the history keeps. Older
 *  states fall off the bottom; the base snapshot is kept
 *  separately and is not counted against the limit. */
export const SPLAT_EDIT_HISTORY_LIMIT = 50;

export interface SplatEditSessionState {
  active: boolean;
  /** The store's current set (the scene under edit). */
  current: SplatColumns | null;
  canUndo: boolean;
  canRedo: boolean;
  undoDepth: number;
  redoDepth: number;
  /** True when the current set differs (as a set — see
   *  sameSplatSet) from the set the session began from. */
  edited: boolean;
  /** The saved-document identity riding the session, when
   *  the set under edit came from (or was saved as) an edit
   *  document. */
  documentAsset: PointCloudAssetIdentity | null;
  documentProvenance: PointCloudProvenance | null;
}

let active = false;
let baseSnapshot: SplatColumns | null = null;
let expectedCurrent: SplatColumns | null = null;
let undoStack: (SplatColumns | null)[] = [];
let redoStack: (SplatColumns | null)[] = [];
let documentAsset: PointCloudAssetIdentity | null = null;
let documentProvenance: PointCloudProvenance | null = null;

const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

export function subscribeSplatEditSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Bring the session's bookkeeping in line with the store.
 * When the store's object is not the one the session last
 * wrote or began from, the set was replaced outside the
 * session: the session re-bases (the new set becomes the
 * base, history and document identity are cleared). While
 * no session is active this only tracks the store object.
 */
function syncWithStore(): void {
  const current = getSplatColumns();
  if (current === expectedCurrent) return;
  expectedCurrent = current;
  if (active) {
    baseSnapshot = current;
    undoStack = [];
    redoStack = [];
    documentAsset = null;
    documentProvenance = null;
  }
}

/**
 * Whether two store values are the same SET. The store
 * wraps every write ({ ...columns, version }), so object
 * identity does not survive a round trip through it; the
 * payload and table references do (the wrap is a shallow
 * spread), and they are what make two values the same set.
 */
export function sameSplatSet(a: SplatColumns | null, b: SplatColumns | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.count === b.count
    && a.table === b.table
    && a.centerData === b.centerData
    && a.paramData === b.paramData
    && a.rotData === b.rotData
    && a.colorData === b.colorData;
}

/** The session's state, read against the live store. */
export function splatEditSessionState(): SplatEditSessionState {
  syncWithStore();
  const current = getSplatColumns();
  return {
    active,
    current,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    undoDepth: undoStack.length,
    redoDepth: redoStack.length,
    edited: active && !sameSplatSet(current, baseSnapshot),
    documentAsset,
    documentProvenance,
  };
}

let cachedState: SplatEditSessionState | null = null;
let cachedStoreRef: SplatColumns | null = null;
let cachedActive = false;
let cachedUndoDepth = -1;
let cachedRedoDepth = -1;
let cachedAsset: PointCloudAssetIdentity | null = null;
let cachedProvenance: PointCloudProvenance | null = null;
let cachedEdited = false;

function getSessionSnapshot(): SplatEditSessionState {
  const state = splatEditSessionState();
  if (
    cachedState
    && cachedStoreRef === state.current
    && cachedActive === state.active
    && cachedUndoDepth === state.undoDepth
    && cachedRedoDepth === state.redoDepth
    && cachedAsset === state.documentAsset
    && cachedProvenance === state.documentProvenance
    && cachedEdited === state.edited
  ) {
    return cachedState;
  }
  cachedState = state;
  cachedStoreRef = state.current;
  cachedActive = state.active;
  cachedUndoDepth = state.undoDepth;
  cachedRedoDepth = state.redoDepth;
  cachedAsset = state.documentAsset;
  cachedProvenance = state.documentProvenance;
  cachedEdited = state.edited;
  return state;
}

/** React view of the session state (the store's own hook
 *  pattern: useSyncExternalStore over both the session
 *  listeners and the columns store's changes). */
export function useSplatEditSession(): SplatEditSessionState {
  const subscribe = React.useCallback((listener: () => void) => {
    const offSession = subscribeSplatEditSession(listener);
    // Bridge the columns store's own notifications too, so
    // an outside load or clear also refreshes the panel.
    const offStore = subscribeSplatColumns(listener);
    return () => {
      offSession();
      offStore();
    };
  }, []);
  return React.useSyncExternalStore(subscribe, getSessionSnapshot, getSessionSnapshot);
}

/**
 * Begin a session on the store's current set: that set
 * becomes the base snapshot and the history starts empty.
 * Beginning again re-bases on whatever the store holds
 * now. Returns the base set (possibly null).
 */
export function beginSplatEditSession(): SplatColumns | null {
  const current = getSplatColumns();
  active = true;
  baseSnapshot = current;
  expectedCurrent = current;
  undoStack = [];
  redoStack = [];
  documentAsset = null;
  documentProvenance = null;
  notify();
  return current;
}

/** End the session. The store keeps its current set — the
 *  committed edits stay in the scene; only the history
 *  and the base snapshot are let go. */
export function endSplatEditSession(): void {
  active = false;
  baseSnapshot = null;
  undoStack = [];
  redoStack = [];
  documentAsset = null;
  documentProvenance = null;
  expectedCurrent = getSplatColumns();
  notify();
}

/** Write a set into the store as a session write (the
 *  expected-current tracking follows the store's wrapped
 *  object, not the object handed in). */
function writeStore(next: SplatColumns | null): void {
  setSplatColumns(next);
  expectedCurrent = getSplatColumns();
}

function pushUndo(state: SplatColumns | null): void {
  undoStack.push(state);
  if (undoStack.length > SPLAT_EDIT_HISTORY_LIMIT) {
    undoStack.splice(0, undoStack.length - SPLAT_EDIT_HISTORY_LIMIT);
  }
}

/**
 * Commit a grammar result （確定）: the result becomes the
 * scene. The pre-edit set goes onto the undo stack, so
 * the commit — including a crop that removed rows, and
 * including a result of null (the empty set: every row
 * deleted or cropped away) — is restorable. Returns false
 * without touching anything when there is no active
 * session, or when the result IS the current set (the
 * grammar's identity no-op: nothing was edited, so there
 * is nothing to commit).
 */
export function applySplatEdit(result: SplatColumns | null): boolean {
  syncWithStore();
  if (!active) return false;
  const current = getSplatColumns();
  if (sameSplatSet(result, current)) return false;
  pushUndo(current);
  redoStack = [];
  writeStore(result);
  notify();
  return true;
}

/** Undo one commit （復元）: the scene returns to the set
 *  before the most recent commit. */
export function undoSplatEdit(): boolean {
  syncWithStore();
  if (!active || undoStack.length === 0) return false;
  const current = getSplatColumns();
  const previous = undoStack.pop() as SplatColumns | null;
  redoStack.push(current);
  writeStore(previous);
  notify();
  return true;
}

/** Redo one undone commit. */
export function redoSplatEdit(): boolean {
  syncWithStore();
  if (!active || redoStack.length === 0) return false;
  const current = getSplatColumns();
  const next = redoStack.pop() as SplatColumns | null;
  pushUndo(current);
  writeStore(next);
  notify();
  return true;
}

/**
 * Restore the base set in one step （読み込み時点へ復元）:
 * the scene returns to the set the session began from —
 * every commit since, crops included, is undone at once.
 * The restore itself is a commit-shaped step: the set it
 * replaces goes onto the undo stack, so a mistaken
 * restore is itself undoable.
 */
export function restoreSplatEditBase(): boolean {
  syncWithStore();
  if (!active) return false;
  const current = getSplatColumns();
  if (sameSplatSet(current, baseSnapshot)) return false;
  pushUndo(current);
  redoStack = [];
  writeStore(baseSnapshot);
  notify();
  return true;
}

/**
 * Attach a saved document's identity to the session (the
 * panel calls this after loading a document into the
 * store): later saves continue this asset's revision and
 * keep its provenance. Pass null to detach.
 */
export function setSplatEditSessionDocument(
  asset: PointCloudAssetIdentity | null,
  provenance: PointCloudProvenance | null,
): void {
  documentAsset = asset;
  documentProvenance = provenance;
  notify();
}
