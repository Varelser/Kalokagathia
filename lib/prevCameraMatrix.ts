// Previous-frame camera matrix retention (Wave C, foundation
// item 9 premise 2).
//
// What lives here: a tiny shared store holding the camera
// matrices of the most recently rendered frame — the view-
// projection product, the view and projection matrices it was
// composed from, and the camera position — published by
// components/PrevCameraMatrixCapture.tsx and read by future
// temporal consumers (the item-9 SVGF accumulation and the TAA
// period both need "the VP the previous frame was actually
// drawn with" for reprojection). It follows the established
// lib/sceneDepth.ts store precedent: a publisher writes, readers
// read, and null means "no valid previous frame — behave
// exactly as before this foundation existed".
//
// There is deliberately NO consumer in the product yet. The
// retention changes no rendering: the publisher only copies
// matrices after the frame's camera writers have run, and
// nothing reads the store. The matrices are stored as plain
// element arrays (column-major, the THREE.Matrix4.elements
// layout) so this module stays free of a three.js runtime
// dependency; a consumer wraps a snapshot field with
// `new THREE.Matrix4().fromArray(snapshot.viewProjection)`
// (fromArray copies) when it needs a Matrix4.
//
// Validity rules (the capture component feeds one sample per
// rendered frame through notePrevCameraFrame):
//  - The first frame after mount publishes nothing: there is
//    no previous frame.
//  - A sample is promoted to "previous" only when it was
//    captured on the immediately preceding rendered frame AND
//    the context is unchanged: same camera object (a viewMode
//    switch replaces the camera), same scene generation (a
//    deterministic job remounts the scene), and the same
//    projection elements — with one exception: elements [8]
//    and [9] are the TAA jitter slots (see
//    JITTER_PROJECTION_ELEMENTS below) and are excluded from
//    the comparison, because the jitter hook rewrites them on
//    every frame while the TAA stage is on. The snapshot
//    itself keeps the jittered elements verbatim: the
//    previous VP a consumer reprojects with is the frame as
//    it was actually drawn. Every projection-affecting change
//    outside those two slots — resize / aspect, fov,
//    perspective <-> orthographic — rewrites at least one
//    compared element, so the comparison still covers them;
//    a DPR-only change leaves the projection (and therefore
//    the VP) untouched, so the previous frame correctly stays
//    valid across it.
//  - While a deterministic capture job is active the store is
//    held at null and nothing is retained: exports never see
//    history (the product's standing rule for temporal state),
//    and the first live frame after a job cannot inherit the
//    job's last step as its "previous" frame.
//  - A sample carrying a non-finite element is rejected
//    outright (never promoted, never published).
//
// The snapshot also carries the camera position so a consumer
// can apply its own discontinuity rule (the TAA brief drops
// history on a discontinuous camera move) — judging a pure
// translation jump is the consumer's call, not the store's.
// The frameIndex stamp is the shared frame index
// (lib/frameIndex.ts) of the captured frame, so consumers can
// relate the snapshot to the same generation every other
// temporal phase reads; the store keeps no counter of its own.

import React from 'react';

export interface PrevCameraContext {
  /** Identity of the camera the sample was captured from. A
   *  different object (viewMode switch, camera remount) breaks
   *  the chain. */
  camera: object;
  /** Scene generation (lib/sceneGeneration) at capture time. */
  generation: number;
  /** True while a deterministic capture job owns the loop. */
  deterministicActive: boolean;
}

export interface PrevCameraSample {
  /** Column-major 4x4 elements (THREE.Matrix4.elements). */
  viewProjection: ArrayLike<number>;
  view: ArrayLike<number>;
  projection: ArrayLike<number>;
  /** World-space camera position of the captured frame. */
  position: readonly [number, number, number];
  /** Shared frame index of the captured frame. */
  frameIndex: number;
  /** Drawing-buffer size the captured frame was rendered at. */
  width: number;
  height: number;
}

export interface PrevCameraSnapshot {
  viewProjection: Float64Array;
  view: Float64Array;
  projection: Float64Array;
  position: [number, number, number];
  frameIndex: number;
  width: number;
  height: number;
}

function copySample(sample: PrevCameraSample): PrevCameraSnapshot | null {
  if (sample.viewProjection.length < 16 || sample.view.length < 16 || sample.projection.length < 16) {
    return null;
  }
  const viewProjection = new Float64Array(16);
  const view = new Float64Array(16);
  const projection = new Float64Array(16);
  for (let i = 0; i < 16; i += 1) {
    viewProjection[i] = sample.viewProjection[i];
    view[i] = sample.view[i];
    projection[i] = sample.projection[i];
  }
  const position: [number, number, number] = [sample.position[0], sample.position[1], sample.position[2]];
  for (let i = 0; i < 16; i += 1) {
    if (!Number.isFinite(viewProjection[i]) || !Number.isFinite(view[i]) || !Number.isFinite(projection[i])) {
      return null;
    }
  }
  if (!Number.isFinite(position[0]) || !Number.isFinite(position[1]) || !Number.isFinite(position[2])) {
    return null;
  }
  return {
    viewProjection,
    view,
    projection,
    position,
    frameIndex: sample.frameIndex,
    width: sample.width,
    height: sample.height,
  };
}

/** Projection elements the TAA jitter hook owns: components/
 *  TaaJitterCapture.tsx adds the frame's Halton(2, 3) offset
 *  into elements [8] / [9] of the camera's projection before
 *  components/PrevCameraMatrixCapture.tsx samples it, so the
 *  retained snapshot carries the jittered projection (the
 *  reprojection target is the previous frame as drawn) — and
 *  nothing else in the product writes those two slots. The
 *  chain comparison therefore skips exactly these elements:
 *  they change on every consecutive frame while the TAA stage
 *  is on, and requiring their equality made promotion
 *  unreachable (every frame reset; the NP2-TAA-T4 defect).
 *  All other elements are still compared exactly. */
const JITTER_PROJECTION_ELEMENTS: ReadonlySet<number> = new Set([8, 9]);

function sameProjection(a: Float64Array, b: ArrayLike<number>): boolean {
  if (b.length < 16) return false;
  for (let i = 0; i < 16; i += 1) {
    if (JITTER_PROJECTION_ELEMENTS.has(i)) continue;
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface PendingSample {
  snapshot: PrevCameraSnapshot;
  context: PrevCameraContext;
}

let pending: PendingSample | null = null;
let published: PrevCameraSnapshot | null = null;
const listeners = new Set<() => void>();

function setPublished(next: PrevCameraSnapshot | null): void {
  if (published === next) return;
  published = next;
  for (const listener of listeners) listener();
}

/**
 * Feed one rendered frame's camera sample. Returns (and
 * publishes) the snapshot that is the valid "previous frame"
 * for the frame that follows the one just fed — i.e. the
 * pending sample from the preceding call, when the chain is
 * unbroken — or null when there is no valid previous frame.
 * The capture component calls this once per rendered frame,
 * after that frame's camera writers have run; consumers read
 * the published snapshot during the next frame's render.
 */
export function notePrevCameraFrame(context: PrevCameraContext, sample: PrevCameraSample): PrevCameraSnapshot | null {
  if (context.deterministicActive) {
    pending = null;
    setPublished(null);
    return null;
  }
  const snapshot = copySample(sample);
  let promoted: PrevCameraSnapshot | null = null;
  if (
    pending !== null &&
    snapshot !== null &&
    pending.context.camera === context.camera &&
    pending.context.generation === context.generation &&
    sameProjection(pending.snapshot.projection, sample.projection)
  ) {
    promoted = pending.snapshot;
  }
  pending = snapshot !== null ? { snapshot, context } : null;
  setPublished(promoted);
  return promoted;
}

export function getPrevCameraMatrix(): PrevCameraSnapshot | null {
  return published;
}

/** Drop everything (unmount, explicit discontinuity). The next
 *  two frames rebuild the chain: one to capture, one to promote. */
export function resetPrevCameraMatrix(): void {
  pending = null;
  setPublished(null);
}

function subscribePrevCameraMatrix(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePrevCameraMatrix(): PrevCameraSnapshot | null {
  return React.useSyncExternalStore(subscribePrevCameraMatrix, getPrevCameraMatrix, getPrevCameraMatrix);
}

// ---------------------------------------------------------------------------
// Diagnostic surface (?diag=1): the same gate as __kaloBench /
// __kaloDiag. Inert unless installed by the capture component
// under ?diag=1. Exposes plain-array copies so a measurement
// script can verify the retained matrices against the live
// camera without reaching into module state.

export interface PrevCameraDiagView {
  viewProjection: number[];
  view: number[];
  projection: number[];
  position: [number, number, number];
  frameIndex: number;
  width: number;
  height: number;
}

export function readPrevCameraDiag(): PrevCameraDiagView | null {
  const snapshot = published;
  if (!snapshot) return null;
  return {
    viewProjection: Array.from(snapshot.viewProjection),
    view: Array.from(snapshot.view),
    projection: Array.from(snapshot.projection),
    position: [snapshot.position[0], snapshot.position[1], snapshot.position[2]],
    frameIndex: snapshot.frameIndex,
    width: snapshot.width,
    height: snapshot.height,
  };
}

export function installPrevCameraDiagSurface(): void {
  const w = window as unknown as { __kaloPrevCam?: unknown };
  if (w.__kaloPrevCam) return;
  w.__kaloPrevCam = { getPrevCameraMatrix: readPrevCameraDiag };
}

export function uninstallPrevCameraDiagSurface(): void {
  const w = window as unknown as { __kaloPrevCam?: unknown };
  if (w.__kaloPrevCam) delete w.__kaloPrevCam;
}
