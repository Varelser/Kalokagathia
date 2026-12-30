/**
 * The receiving surfaces of the main scene (U7-7 B, common part):
 * which copies carry paint, the selected copy, strokes in flight,
 * and the block saved with the project.
 *
 * Module state, like the other per-scene stores: the painted
 * values are megabytes of texels written from inside the frame
 * loop and must not travel through React state or the config. Only
 * the main scene reads or writes it; preview scenes never do.
 *
 * A saved result carries the hash of its mesh and the version of
 * the chart rule. While they do not match the displayed mesh the
 * result is not applied; it is kept (and saved again) until the
 * mesh returns or the user discards it, and the panel says so.
 */

import type { ParticleConfig } from '../types';
import {
  SURFACE_BRUSH_MAX_POINTS,
  SURFACE_BRUSH_STEP,
  SurfaceBrushStroke,
  parseStrokes,
  serializeStrokes,
  strokePointCount,
  surfaceBrushSettings,
  type StrokeDocument,
  type StrokePoint,
} from './surfaceBrush';
import {
  createSurfaceCanvas,
  decodeSurfaceCanvas,
  encodeSurfaceCanvas,
  isSurfaceCanvasEmpty,
  surfacePlacement,
  surfaceRecordRefusal,
  type PaintSurface,
  type SurfaceCanvas,
  type SurfacePaintRecord,
  type SurfacePaintRefusal,
} from './surfacePaint';
import {
  buildSurfaceAtlas,
  buildSurfaceMesh,
  surfacePaintResolution,
  type SurfaceAtlas,
  type SurfaceMesh,
} from './surfacePaintMesh';

// ---------------------------------------------------------------------------
// Mesh and charts (memoised: pure functions of the source)

let meshSource: string | null = null;
let meshValue: SurfaceMesh | null = null;
const atlases = new Map<string, SurfaceAtlas | null>();

export function getSurfaceMesh(source: string): SurfaceMesh | null {
  if (source !== meshSource) {
    meshSource = source;
    meshValue = buildSurfaceMesh(source);
    atlases.clear();
  }
  return meshValue;
}

function getSurfaceAtlas(mesh: SurfaceMesh, resolution: number): SurfaceAtlas | null {
  const key = `${mesh.hash}|${resolution}`;
  let atlas = atlases.get(key);
  if (atlas === undefined) {
    atlas = buildSurfaceAtlas(mesh, resolution);
    atlases.set(key, atlas);
  }
  return atlas;
}

// ---------------------------------------------------------------------------
// Slots: one per painted copy

interface Slot {
  meshHash: string;
  copy: number;
  canvas: SurfaceCanvas | null;
  /** The saved form while it is not (or cannot be) applied. */
  record: SurfacePaintRecord | null;
  broken: boolean;
}

let slots: Slot[] = [];
let version = 0;
const viewListeners = new Set<() => void>();
const saveListeners = new Set<() => void>();
const strokeListeners = new Set<(text: string) => void>();

/** Which surfaces exist changed (not: a texel changed). */
function bumpView(): void {
  version += 1;
  viewListeners.forEach((f) => f());
}

export function getSurfacePaintVersion(): number {
  return version;
}

export function subscribeSurfacePaintView(listener: () => void): () => void {
  viewListeners.add(listener);
  return () => {
    viewListeners.delete(listener);
  };
}

/** Called when there is something new to save. */
export function subscribeSurfacePaintSave(listener: () => void): () => void {
  saveListeners.add(listener);
  return () => {
    saveListeners.delete(listener);
  };
}

/** Called with the new value of gpgpuSurfaceBrushStroke when a
 *  drawn stroke is complete. */
export function subscribeSurfaceStroke(listener: (text: string) => void): () => void {
  strokeListeners.add(listener);
  return () => {
    strokeListeners.delete(listener);
  };
}

export function noteSurfacePaintWritten(): void {
  if (!take) saveListeners.forEach((f) => f());
}

function dropUnusedCanvases(hash: string): void {
  // Canvases of a mesh that is no longer shown go back to their
  // saved form; an empty one is dropped.
  slots = slots.filter((slot) => {
    if (slot.meshHash === hash || !slot.canvas) return true;
    slot.record = encodeSurfaceCanvas(slot.canvas, slot.meshHash, slot.copy);
    slot.canvas = null;
    return slot.record !== null;
  });
}

function slotCanvas(slot: Slot, hash: string): SurfaceCanvas | null {
  if (slot.canvas) return slot.meshHash === hash ? slot.canvas : null;
  if (!slot.record || slot.broken || surfaceRecordRefusal(slot.record, hash)) return null;
  slot.canvas = decodeSurfaceCanvas(slot.record);
  if (!slot.canvas) {
    slot.broken = true;
    return null;
  }
  slot.record = null;
  return slot.canvas;
}

export interface DisplayedPaint {
  copy: number;
  mesh: SurfaceMesh;
  atlas: SurfaceAtlas;
  canvas: SurfaceCanvas;
}

/** Everything to show on the mesh with this source. */
export function getDisplayedSurfacePaint(source: string): DisplayedPaint[] {
  const mesh = getSurfaceMesh(source);
  if (!mesh) return [];
  dropUnusedCanvases(mesh.hash);
  const out: DisplayedPaint[] = [];
  for (const slot of slots) {
    const canvas = slotCanvas(slot, mesh.hash);
    const atlas = canvas && getSurfaceAtlas(mesh, canvas.resolution);
    if (canvas && atlas) out.push({ copy: slot.copy, mesh, atlas, canvas });
  }
  return out;
}

export type SurfaceUnavailable =
  | 'off' | 'no-mesh' | 'mesh-hidden' | 'mesh-deformed' | 'no-copy' | 'too-many-triangles';

/** Why the selected copy cannot be painted now, or null. */
export function surfaceUnavailable(config: ParticleConfig): SurfaceUnavailable | null {
  if (!config.gpgpuSurfacePaintEnabled) return 'off';
  if (!config.gpgpuObjMeshEnabled) return 'mesh-hidden';
  if (config.gpgpuObjMeshDeformMode !== 'off') return 'mesh-deformed';
  const mesh = getSurfaceMesh(config.gpgpuMorphObjSource);
  if (!mesh) return 'no-mesh';
  if (!surfacePlacement(config, selectedCopy(config))) return 'no-copy';
  const resolution = selectedSlot(config, mesh)?.canvas?.resolution
    ?? surfacePaintResolution(config.gpgpuSurfacePaintResolution);
  return getSurfaceAtlas(mesh, resolution) ? null : 'too-many-triangles';
}

/** The selected copy's painted slot. The resolution setting takes
 *  effect on an empty surface; existing paint keeps its own (the
 *  charts differ per resolution, so it cannot be carried over). */
function selectedSlot(config: ParticleConfig, mesh: SurfaceMesh): Slot | null {
  const copy = selectedCopy(config);
  const slot = slots.find((s) => s.copy === copy && !unapplied(s, mesh.hash));
  if (!slot) return null;
  const canvas = slotCanvas(slot, mesh.hash);
  if (!canvas) return null;
  if (canvas.resolution !== surfacePaintResolution(config.gpgpuSurfacePaintResolution) && isSurfaceCanvasEmpty(canvas)) {
    slots = slots.filter((s) => s !== slot);
    return null;
  }
  return slot;
}

export function selectedCopy(config: ParticleConfig): number {
  const n = Math.round(config.gpgpuSurfacePaintCopy ?? 0);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

/** The selected copy as a receiving surface; null while it is
 *  unavailable (surfaceUnavailable says why). */
export function resolvePaintSurface(config: ParticleConfig): PaintSurface | null {
  if (surfaceUnavailable(config)) return null;
  const mesh = getSurfaceMesh(config.gpgpuMorphObjSource);
  const copy = selectedCopy(config);
  const placement = surfacePlacement(config, copy);
  if (!mesh || !placement) return null;
  let canvas = selectedSlot(config, mesh)?.canvas;
  if (!canvas) {
    canvas = createSurfaceCanvas(surfacePaintResolution(config.gpgpuSurfacePaintResolution));
    slots.push({ meshHash: mesh.hash, copy, canvas, record: null, broken: false });
    bumpView();
  }
  const atlas = getSurfaceAtlas(mesh, canvas.resolution);
  if (!atlas) return null;
  const wetness = config.gpgpuSurfacePaintWetness;
  return {
    mesh,
    atlas,
    placement,
    canvas,
    wetness: Number.isFinite(wetness) ? Math.min(1, Math.max(0, wetness)) : 0,
  };
}

/** Erases the selected copy's paint. */
export function clearSurfacePaint(config: ParticleConfig): void {
  const mesh = getSurfaceMesh(config.gpgpuMorphObjSource);
  if (!mesh) return;
  strokesInFlight = [];
  replayQueue = [];
  slots = slots.filter((s) => !(s.meshHash === mesh.hash && s.copy === selectedCopy(config) && !unapplied(s, mesh.hash)));
  bumpView();
  noteSurfacePaintWritten();
}

function unapplied(slot: Slot, hash: string): SurfacePaintRefusal | null {
  if (slot.broken) return 'broken-data';
  if (slot.canvas) return slot.meshHash === hash ? null : 'mesh-changed';
  return slot.record ? surfaceRecordRefusal(slot.record, hash) : null;
}

/** Saved results that are NOT on the displayed mesh, by reason. */
export function unappliedSurfacePaint(source: string): Partial<Record<SurfacePaintRefusal, number>> {
  const hash = getSurfaceMesh(source)?.hash ?? '';
  const out: Partial<Record<SurfacePaintRefusal, number>> = {};
  for (const slot of slots) {
    if (slot.canvas && isSurfaceCanvasEmpty(slot.canvas)) continue;
    const reason = unapplied(slot, hash);
    if (reason) out[reason] = (out[reason] ?? 0) + 1;
  }
  return out;
}

export function discardUnappliedSurfacePaint(source: string): void {
  const hash = getSurfaceMesh(source)?.hash ?? '';
  slots = slots.filter((slot) => !unapplied(slot, hash));
  bumpView();
  noteSurfacePaintWritten();
}

// ---------------------------------------------------------------------------
// Project block

export interface SurfacePaintProjectBlock {
  version: 1;
  surfaces: SurfacePaintRecord[];
}

/** undefined when nothing is painted: the saved shape of a project
 *  without surface paint is unchanged. */
export function buildSurfacePaintProjectBlock(): SurfacePaintProjectBlock | undefined {
  if (take) return take.block;
  const surfaces: SurfacePaintRecord[] = [];
  for (const slot of slots) {
    const record = slot.canvas ? encodeSurfaceCanvas(slot.canvas, slot.meshHash, slot.copy) : slot.record;
    if (record) surfaces.push(record);
  }
  return surfaces.length > 0 ? { version: 1, surfaces } : undefined;
}

export function parseSurfacePaintProjectBlock(value: unknown): SurfacePaintProjectBlock | undefined {
  const raw = value as { version?: unknown; surfaces?: unknown } | null | undefined;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.surfaces)) return undefined;
  const surfaces = raw.surfaces.filter((r): r is SurfacePaintRecord => !!r && typeof r === 'object'
    && typeof r.meshHash === 'string' && Number.isInteger(r.layoutVersion) && Number.isInteger(r.copy)
    && r.copy >= 0 && Number.isInteger(r.resolution) && Number.isInteger(r.writes)
    && typeof r.checksum === 'string' && typeof r.data === 'string');
  return surfaces.length > 0 ? { version: 1, surfaces } : undefined;
}

/** Replaces all surface paint with a loaded project's. */
export function applySurfacePaintProjectBlock(block: SurfacePaintProjectBlock | undefined): void {
  strokesInFlight = [];
  replayQueue = [];
  slots = (block?.surfaces ?? []).map((record) => ({
    meshHash: record.meshHash, copy: record.copy, canvas: null, record, broken: false,
  }));
  bumpView();
}

// ---------------------------------------------------------------------------
// Strokes in flight

let strokesInFlight: SurfaceBrushStroke[] = [];
let replayQueue: SurfaceBrushStroke[] = [];
let drawing: SurfaceBrushStroke | null = null;
let brushClock = 0;

export function getBrushStrokesInFlight(): readonly SurfaceBrushStroke[] {
  return strokesInFlight;
}

export type StrokeRefusal = 'other-surface' | 'full' | 'unreadable';

/** Whether the saved strokes can take / replay on this surface. */
export function strokeDocumentState(config: ParticleConfig): { doc: StrokeDocument | null; refusal: StrokeRefusal | null } {
  const text = config.gpgpuSurfaceBrushStroke;
  if (!text) return { doc: null, refusal: null };
  const doc = parseStrokes(text);
  if (!doc) return { doc: null, refusal: 'unreadable' };
  const mesh = getSurfaceMesh(config.gpgpuMorphObjSource);
  if (!mesh || mesh.hash !== doc.mesh || doc.copy !== selectedCopy(config)) return { doc, refusal: 'other-surface' };
  return { doc, refusal: strokePointCount(doc) >= SURFACE_BRUSH_MAX_POINTS ? 'full' : null };
}

/** Starts a stroke; false when the saved strokes cannot take it. */
export function beginSurfaceStroke(config: ParticleConfig): boolean {
  if (take || !resolvePaintSurface(config)) return false;
  const { doc, refusal } = strokeDocumentState(config);
  if (refusal) return false;
  drawing = new SurfaceBrushStroke(doc?.strokes.length ?? 0, surfaceBrushSettings(config));
  strokesInFlight.push(drawing);
  return true;
}

export function addSurfaceStrokePoint(make: (step: number) => StrokePoint): void {
  if (drawing && drawing.points.length < SURFACE_BRUSH_MAX_POINTS) drawing.add(make(drawing.step));
}

export function endSurfaceStroke(config: ParticleConfig): void {
  const stroke = drawing;
  drawing = null;
  if (!stroke) return;
  stroke.close();
  const mesh = getSurfaceMesh(config.gpgpuMorphObjSource);
  const { doc, refusal } = strokeDocumentState(config);
  if (!mesh || refusal || stroke.points.length === 0) return;
  const room = SURFACE_BRUSH_MAX_POINTS - (doc ? strokePointCount(doc) : 0);
  const next: StrokeDocument = {
    v: 1,
    mesh: mesh.hash,
    copy: selectedCopy(config),
    strokes: [...(doc?.strokes ?? []), stroke.points.slice(0, room)],
  };
  const text = serializeStrokes(next);
  strokeListeners.forEach((f) => f(text));
}

/** Emits the saved strokes again with the current settings, one
 *  after another. */
export function replaySurfaceStrokes(config: ParticleConfig): boolean {
  if (take || !resolvePaintSurface(config)) return false;
  const { doc, refusal } = strokeDocumentState(config);
  if (!doc || (refusal && refusal !== 'full')) return false;
  const settings = surfaceBrushSettings(config);
  replayQueue = doc.strokes.map((points, i) => new SurfaceBrushStroke(i, settings, points));
  return true;
}

function stepBrush(surface: PaintSurface): void {
  if (replayQueue.length > 0 && strokesInFlight.length === 0) {
    strokesInFlight.push(replayQueue.shift() as SurfaceBrushStroke);
  }
  for (const stroke of strokesInFlight) stroke.advance(surface);
  strokesInFlight = strokesInFlight.filter((s) => !s.finished);
}

/** Advances the brush particles by the frame's elapsed time in
 *  fixed steps. */
export function advanceSurfaceBrush(config: ParticleConfig, delta: number): void {
  if (take || (strokesInFlight.length === 0 && replayQueue.length === 0)) {
    brushClock = 0;
    return;
  }
  const surface = resolvePaintSurface(config);
  if (!surface) return;
  const before = surface.canvas.revision;
  brushClock += Math.min(0.1, Math.max(0, delta));
  while (brushClock >= SURFACE_BRUSH_STEP) {
    brushClock -= SURFACE_BRUSH_STEP;
    stepBrush(surface);
  }
  if (surface.canvas.revision !== before) noteSurfacePaintWritten();
}

/** The brush was switched off, or the surface went away. */
export function cancelSurfaceStrokes(): void {
  drawing = null;
  strokesInFlight = [];
  replayQueue = [];
}

// ---------------------------------------------------------------------------
// Deterministic renders

interface Take {
  block: SurfacePaintProjectBlock | undefined;
}

let take: Take | null = null;

/**
 * A deterministic render starts from the paint as it is now and
 * restores it afterwards. Particles may paint during the take (and
 * it shows in the frames), so without this a second render of the
 * same project would start from a different surface.
 */
export function beginSurfacePaintTake(): () => void {
  if (take) return () => {};
  cancelSurfaceStrokes();
  const revisions = new Map(slots.map((s) => [s, s.canvas?.revision ?? -1]));
  const started: Take = { block: buildSurfacePaintProjectBlock() };
  take = started;
  return () => {
    if (take !== started) return;
    take = null;
    const same = slots.length === revisions.size
      && slots.every((s) => revisions.get(s) === (s.canvas?.revision ?? -1));
    if (!same) applySurfacePaintProjectBlock(started.block);
  };
}
