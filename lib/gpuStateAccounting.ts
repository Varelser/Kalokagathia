/**
 * GPU state accounting (CAND43-PREMISE-ACCOUNTING: candidate 43,
 * premise step 1 — M1 state totals + M2 input-arrival delay).
 *
 * Candidate 43 (speculative simulation: precompute the next
 * frame's physics from predicted input, adopt or roll back when
 * the confirmed input lands) stands or falls on three measured
 * premises. Two of them need numbers the product did not have:
 *
 *   M1 — the total byte size of the physics state (the rollback
 *        evacuation cost is priced from this), with a per-category
 *        breakdown.
 *   M2 — the delay between an input event's arrival and the frame
 *        that consumes it (the latency speculation could hide).
 *
 * This module is the registry M1/M2 report from. It is a
 * DECLARATION registry, not a scan: an allocation site that holds
 * physics state registers (id, category, bytes) when the state is
 * created, and unregisters when it is disposed. Registration is
 * keyed by a stable role id, so recreating a target set (texSize
 * change, solver toggle) REPLACES the previous entry instead of
 * double-counting it. A missing registration therefore reads as
 * an undercount, never an overcount — the unit's verification
 * cross-checks the registered set against a static inventory of
 * every allocation site so the gap is known, not silent.
 *
 * Categories split the state by role. `static-input` holds
 * immutable uploads (morph targets, initial data): they occupy
 * memory but never change during a step, so a rollback does not
 * evacuate them per frame. The snapshot reports both the grand
 * total and the evolving total (everything except static-input),
 * which is the number the evacuation estimate prices from.
 *
 * Cost discipline: registration is a Map set and a byte add —
 * it runs unconditionally, armed or not. The arrival SAMPLING
 * (M2) and the snapshot readout are the diag-gated parts: the
 * sampler arms/disarms with the ?diag=1 bench surface (the
 * gpuTimestampDiag pattern, armed from the AppScene bench
 * probe), and the readout rides that same surface
 * (lib/benchPack.ts `stateAccounting()`). Nothing here feeds
 * back into simulation or rendering: with the diag surface
 * absent the module is a silent registry and a no-op sampler.
 *
 * Instance suffixes (FIX-SPEC-SHADOW-MOUNT-ACCOUNTING): a
 * pass class that can exist in several instances at once
 * (two mounted scenes) would register the same role ids
 * from every instance, and the replace-on-register /
 * delete-by-id semantics above would let the instances
 * clobber each other's entries. Such a pass claims one
 * suffix per instance from claimGpuStateInstanceSuffix()
 * and appends it to every id it registers, so each
 * instance's entries stay its own. The claim counter is
 * monotonic for the module's lifetime and is NOT rewound
 * by resetGpuStateAccounting(): a live pass keeps its
 * claimed suffix, so re-issuing a number after a reset
 * would resurrect the collisions.
 */

export type GpuStateCategory =
  /** Position ping-pong targets / buffers. */
  | 'position'
  /** Velocity ping-pong targets / buffers. */
  | 'velocity'
  /** Sort and cell-index buffers. */
  | 'sort'
  /** Solver grid state (SPH / DEM / MPM / FLIP cells, scalar grid fields). */
  | 'grid'
  /** Evolving field textures (fluid / pyro fields). */
  | 'field'
  /** Attribute textures that feed physics (dyn / feedback / density). */
  | 'attribute'
  /** Other evolving solver-internal state (lambda, lineage, sleep, ...). */
  | 'solver-state'
  /** Immutable uploads: occupied memory, never evacuated per frame. */
  | 'static-input';

export interface GpuStateEntry {
  id: string;
  category: GpuStateCategory;
  bytes: number;
}

export interface DelayStats {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

export interface GpuStateAccountingSnapshot {
  /** The diag surface is armed; arrival samples are being taken. */
  armed: boolean;
  /** Sum over every registered entry. */
  totalBytes: number;
  /** totalBytes minus the static-input category. */
  evolvingBytes: number;
  /** Per-category byte totals (only categories with entries). */
  byCategory: Partial<Record<GpuStateCategory, number>>;
  /** Number of registered entries. */
  entries: number;
  /** Arrival -> consumption delay samples (ms), null until one lands. */
  pointerDelay: DelayStats | null;
  /** performance.now() of the last registry change (freshness). */
  updatedAtMs: number | null;
}

const registry = new Map<string, { category: GpuStateCategory; bytes: number }>();

let lastChangeMs: number | null = null;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function touch(): void {
  lastChangeMs = nowMs();
}

// --- Instance suffix claims -----------------------------------

let instanceSuffixCounter = 0;

/**
 * Claim the per-instance suffix a multi-instance pass
 * appends to every registration id it owns (see the module
 * header). Each call returns a fresh `#<n>`; numbers are
 * never re-issued, even across resetGpuStateAccounting().
 */
export function claimGpuStateInstanceSuffix(): string {
  instanceSuffixCounter += 1;
  return `#${instanceSuffixCounter}`;
}

/**
 * Register (or replace) one state allocation. `bytes` is the
 * allocation's byte size — for a render target use
 * renderTargetBytes(), for a WebGPU buffer its `size`.
 */
export function registerGpuState(id: string, category: GpuStateCategory, bytes: number): void {
  if (!id || !(bytes > 0)) return;
  registry.set(id, { category, bytes: Math.floor(bytes) });
  touch();
}

/** Remove one entry (disposal of the allocation it named). */
export function unregisterGpuState(id: string): void {
  if (registry.delete(id)) touch();
}

/** The registered entries, in registration order (tests / inventory). */
export function listGpuStateEntries(): GpuStateEntry[] {
  return Array.from(registry, ([id, e]) => ({ id, category: e.category, bytes: e.bytes }));
}

// --- Byte-size helpers -------------------------------------------------

// THREE format channel counts, with the enum values of the
// three build this product pins (measured in its node_modules:
// RGBAFormat 1023, RGBFormat 1022, RGFormat 1030, RedFormat
// 1028). Unknown formats fall back to 4 channels — the
// over-estimate side for the formats this product allocates.
function formatChannels(format: number): number {
  switch (format) {
    case 1022: return 3; // RGBFormat
    case 1030: return 2; // RGFormat
    case 1028: return 1; // RedFormat
    default: return 4; // RGBAFormat (1023) and anything else
  }
}

// THREE type byte sizes, same pinned build (UnsignedByteType
// 1009, ByteType 1010, ShortType 1011, UnsignedShortType 1012,
// IntType 1013, UnsignedIntType 1014, FloatType 1015,
// HalfFloatType 1016). Unknown types fall back to 4 bytes.
function typeByteSize(type: number): number {
  switch (type) {
    case 1009: return 1; // UnsignedByteType
    case 1010: return 1; // ByteType
    case 1016: return 2; // HalfFloatType
    case 1011: return 2; // ShortType
    case 1012: return 2; // UnsignedShortType
    default: return 4; // FloatType (1015), IntType, UnsignedIntType
  }
}

/** Bytes per texel for a THREE format/type pair. */
export function texelByteSize(format: number, type: number): number {
  return formatChannels(format) * typeByteSize(type);
}

/** Structural view of a render target (avoids a three import here). */
export interface RenderTargetLike {
  width: number;
  height: number;
  texture: { format: number; type: number };
}

/**
 * Byte size of a render target's colour attachment. Every target
 * registered through this helper is allocated with
 * depthBuffer:false / stencilBuffer:false in this product, so no
 * depth bytes are added; a target WITH a depth buffer would need
 * its depth bytes counted by the caller.
 */
export function renderTargetBytes(rt: RenderTargetLike): number {
  return rt.width * rt.height * texelByteSize(rt.texture.format, rt.texture.type);
}

/** Structural view of a data texture. */
export interface TextureLike {
  format: number;
  type: number;
  image: { width: number; height: number };
}

/** Byte size of a texture's pixel data. */
export function textureBytes(tex: TextureLike): number {
  const w = tex.image?.width ?? 0;
  const h = tex.image?.height ?? 0;
  return w * h * texelByteSize(tex.format, tex.type);
}

/** Structural view of a buffer geometry's vertex attributes. */
export interface GeometryLike {
  attributes: Record<string, { array: { byteLength: number } }>;
  index?: { array: { byteLength: number } } | null;
}

/** Byte size of a geometry's vertex attributes plus its index. */
export function geometryBytes(geo: GeometryLike): number {
  let bytes = geo.index?.array.byteLength ?? 0;
  for (const attribute of Object.values(geo.attributes)) bytes += attribute.array.byteLength;
  return bytes;
}

// --- M2: input arrival -> consumption delay ----------------------------

let arrivalArmed = false;

/** Arrival timestamps not yet consumed by a frame (event time origin). */
const pendingArrivals: number[] = [];

const DELAY_CAPACITY = 1 << 12;

const delayRing = new Float64Array(DELAY_CAPACITY);

let delayHead = 0;

/** Samples ever taken; percentiles cover the last DELAY_CAPACITY. */
let delayTotal = 0;

/** Arm arrival sampling (diag hook only — the ?diag=1 bench probe). */
export function armGpuStateAccounting(): void {
  arrivalArmed = true;
}

/** Disarm arrival sampling (diag hook cleanup). */
export function disarmGpuStateAccounting(): void {
  arrivalArmed = false;
  pendingArrivals.length = 0;
}

export function gpuStateAccountingArmed(): boolean {
  return arrivalArmed;
}

/**
 * Record one input event's arrival (its PointerEvent.timeStamp,
 * which shares the performance.now() time origin). Called from
 * the scene's pointer listeners; a no-op unless armed, so
 * production sessions pay one boolean check per event.
 */
export function recordPointerArrival(timeStampMs: number): void {
  if (!arrivalArmed) return;
  if (typeof timeStampMs === 'number' && Number.isFinite(timeStampMs)) {
    pendingArrivals.push(timeStampMs);
  }
}

/**
 * Consume every pending arrival at a frame that actually reads
 * the input: each pending arrival becomes one delay sample
 * (frame time - arrival time, clamped at 0). Called once per
 * simulated frame from the scene's frame loop. Arrivals that
 * land while playback is paused are consumed by the first frame
 * after resume — their delay honestly includes the pause, which
 * is why the readout reports p95/max alongside p50.
 */
export function consumePointerArrivals(frameNowMs: number): void {
  if (!arrivalArmed || pendingArrivals.length === 0) return;
  for (const t of pendingArrivals) {
    const d = frameNowMs - t;
    delayRing[delayHead] = d > 0 ? d : 0;
    delayHead = (delayHead + 1) % DELAY_CAPACITY;
    delayTotal += 1;
  }
  pendingArrivals.length = 0;
}

function delayStats(): DelayStats | null {
  if (delayTotal === 0) return null;
  const n = Math.min(delayTotal, DELAY_CAPACITY);
  const s = Array.from(delayRing.subarray(0, n)).sort((a, b) => a - b);
  return {
    n: delayTotal,
    p50: +s[Math.min(n - 1, Math.floor(n * 0.5))].toFixed(3),
    p95: +s[Math.min(n - 1, Math.floor(n * 0.95))].toFixed(3),
    max: +s[n - 1].toFixed(3),
  };
}

// --- Snapshot ----------------------------------------------------------

export function getGpuStateAccountingSnapshot(): GpuStateAccountingSnapshot {
  let totalBytes = 0;
  let staticBytes = 0;
  const byCategory: Partial<Record<GpuStateCategory, number>> = {};
  for (const e of registry.values()) {
    totalBytes += e.bytes;
    byCategory[e.category] = (byCategory[e.category] ?? 0) + e.bytes;
    if (e.category === 'static-input') staticBytes += e.bytes;
  }
  return {
    armed: arrivalArmed,
    totalBytes,
    evolvingBytes: totalBytes - staticBytes,
    byCategory,
    entries: registry.size,
    pointerDelay: delayStats(),
    updatedAtMs: lastChangeMs,
  };
}

/**
 * Clear the registry and the samples (tests only). The
 * instance suffix counter is deliberately NOT rewound (see
 * claimGpuStateInstanceSuffix).
 */
export function resetGpuStateAccounting(): void {
  registry.clear();
  pendingArrivals.length = 0;
  delayHead = 0;
  delayTotal = 0;
  lastChangeMs = null;
}
