/**
 * lib/perfKit/perf-kit.ts — extended perf measurement kit (unit PERFKIT-01).
 *
 * Dependency-free performance measurement for Kalokagathia. MEASUREMENT
 * ONLY: this module never changes resolution, particle counts, or any
 * rendering quality setting.
 *
 * Relationship to the product's existing bench (verified 2026-12-07 in the
 * canonical tree, lib/benchPack.ts):
 *  - window.__kaloBench already exists (Bench: avg / p99 / max, reset(),
 *    samples(), installed only under ?diag=1 from the BenchProbe in
 *    components/AppScene.tsx). When it is present this kit PREFERS it for
 *    reset/report (see attachKaloBench, typed against the real
 *    KaloBenchSurface in lib/benchPack.ts) and only adds what it lacks:
 *    p50 / p95, the gate protocol, and a HUD.
 *  - WebGPU timestamp-query consumption and LoAF observation are NOT in
 *    the canonical tree, but they are NOT unimplemented either: units
 *    STAGE2-C2 (lib/gpuTimestampDiag.ts + webgpuCompute wiring,
 *    __kaloBench.gpuTiming()) and STAGE2-C3 (lib/loafDiag.ts + benchPack
 *    wiring, __kaloBench.loafReport()) are already submitted and waiting
 *    in the integration queue, unintegrated. The GPU-timer and LoAF
 *    helpers below therefore OVERLAP C2/C3 in part; which unit is
 *    canonical (or how they merge) is the integrator's decision — see
 *    the PERFKIT-01 manifest's merge notes. What this kit adds that
 *    C2/C3 do not have: the gate protocol, p50/p95 stats with invalid-
 *    sample guarding, longtask observation, the WebGL2 timer, and the
 *    HUD.
 *
 * Robustness rules (audit fixes, 2026-12-07): invalid samples (NaN /
 * Infinity / negative) never poison the statistics — they are filtered and
 * counted. GPU helpers never throw into the host app and always release the
 * GPU objects they create. gateMeasure never silently weakens its protocol:
 * if any window is missing or failed, the verdict is null and the result is
 * marked incomplete.
 */

import type { BenchStats, KaloBenchSurface } from '../benchPack';
import {
  GPU_TIMESTAMP_SECTIONS,
  getGpuTimestampDiagState,
  getGpuTimestampLandings,
} from '../gpuTimestampDiag.ts';
import {
  SORT_REUSE_STATS_WINDOW,
  getSortReuseStats,
  sortReuseRate,
  sortReuseWindowRate,
} from '../gpgpuSortReuse.ts';

// ---------------------------------------------------------------------------
// Statistics (pure, unit-tested)
// ---------------------------------------------------------------------------

export interface FrameStats {
  n: number;
  /** Samples rejected as invalid (NaN / Infinity / negative / non-number). */
  invalid: number;
  avg: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** 1000 / avg — an average-rate FPS, NOT a percentile FPS.
   *  null when avg is 0 (rate undefined) instead of Infinity. */
  fpsFromAvg: number | null;
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** A frame sample is usable only if it is a finite, non-negative number. */
export function isValidFrameSample(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

/** Percentile of an ascending-sorted array, nearest-rank (same rank rule as
 *  the product Bench: index = min(n-1, floor(n*q))). q is clamped to [0, 1];
 *  a non-finite q is a programming error and throws RangeError. An empty
 *  array yields null (there is no rank to pick) — changed from NaN by the
 *  2026-12-07 commander decision, so "no value" cannot poison callers'
 *  arithmetic unnoticed. */
export function percentileOfSorted(sortedAsc: readonly number[], q: number): number | null {
  if (sortedAsc.length === 0) return null;
  if (!Number.isFinite(q)) throw new RangeError(`percentile q must be finite, got ${q}`);
  const clamped = Math.min(1, Math.max(0, q));
  const idx = Math.min(sortedAsc.length - 1, Math.floor(sortedAsc.length * clamped));
  return sortedAsc[idx];
}

export function computeStats(samples: readonly number[] | null | undefined): FrameStats | null {
  if (!samples || samples.length === 0) return null;
  const valid: number[] = [];
  let invalid = 0;
  for (const v of samples) {
    if (isValidFrameSample(v)) valid.push(v);
    else invalid++;
  }
  if (valid.length === 0) return null;
  const s = valid.sort((a, b) => a - b);
  let sum = 0;
  for (const v of s) sum += v;
  const avg = sum / s.length;
  // s is non-empty here (valid.length > 0 checked above), so
  // percentileOfSorted cannot return null; the fallback is unreachable
  // and only keeps the FrameStats fields honestly typed as number.
  const pct = (q: number): number => percentileOfSorted(s, q) ?? s[s.length - 1];
  return {
    n: s.length,
    invalid,
    avg: round3(avg),
    p50: round3(pct(0.5)),
    p95: round3(pct(0.95)),
    p99: round3(pct(0.99)),
    max: round3(s[s.length - 1]),
    fpsFromAvg: avg > 0 ? round3(1000 / avg) : null,
  };
}

// ---------------------------------------------------------------------------
// Frame recorder
// ---------------------------------------------------------------------------

export const DEFAULT_RECORDER_CAPACITY = 1 << 16;

function sanitizeCapacity(capacity: number): number {
  return Number.isFinite(capacity) && capacity >= 1
    ? Math.floor(capacity)
    : DEFAULT_RECORDER_CAPACITY;
}

export class FrameRecorder {
  private buf: Float64Array;
  private nf = 0;
  private dropped = 0;
  private invalid = 0;
  private rafId: number | null = null;
  private lastT = 0;

  /** A non-finite or < 1 capacity falls back to the default instead of
   *  throwing, so a bad option can never break the host app. */
  constructor(capacity: number = DEFAULT_RECORDER_CAPACITY) {
    this.buf = new Float64Array(sanitizeCapacity(capacity));
  }

  /** Invalid samples (NaN / Infinity / negative) are rejected and counted
   *  in invalidCount; valid samples past capacity are counted in
   *  droppedCount. Neither is silently lost from view. */
  record(frameMs: number): void {
    if (!isValidFrameSample(frameMs)) {
      this.invalid++;
      return;
    }
    if (this.nf < this.buf.length) this.buf[this.nf++] = frameMs;
    else this.dropped++;
  }

  reset(): void {
    this.nf = 0;
    this.dropped = 0;
    this.invalid = 0;
  }

  get count(): number {
    return this.nf;
  }

  /** Valid samples discarded because the buffer was full. */
  get droppedCount(): number {
    return this.dropped;
  }

  /** Samples rejected as invalid (NaN / Infinity / negative). */
  get invalidCount(): number {
    return this.invalid;
  }

  get capacity(): number {
    return this.buf.length;
  }

  samples(): number[] {
    return Array.from(this.buf.subarray(0, this.nf));
  }

  stats(): FrameStats | null {
    return computeStats(this.samples());
  }

  /** Start a requestAnimationFrame delta loop. Returns false if rAF is
   *  unavailable (e.g. Node) so callers can feed record() themselves. */
  start(): boolean {
    if (typeof requestAnimationFrame === 'undefined') return false;
    if (this.rafId !== null) return true;
    this.lastT = performance.now();
    const tick = (t: number): void => {
      this.record(t - this.lastT);
      this.lastT = t;
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
    return true;
  }

  stop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }
}

// ---------------------------------------------------------------------------
// Gate measurement protocol
// Canonical rule (STEP0_FPS_P99_TRIAGE): wait >= 9 s after load so setup
// spikes are excluded, reset, measure two 20 s windows, judge by the WORSE
// window's p99. Durations are parameters so tests / demos can shorten them,
// but the defaults are the canonical ones and must not be lowered for gates.
//
// The protocol is all-or-nothing: if any window comes back null, throws, or
// the run is aborted, verdictP99 is null and complete is false — a partial
// run never produces a judgement value.
// ---------------------------------------------------------------------------

export interface GateResult {
  windows: Array<FrameStats | null>;
  /** The judgement value: the worse (larger) window p99. Only set when the
   *  run is complete; null for incomplete / aborted / data-less runs. */
  verdictP99: number | null;
  settleMs: number;
  windowMs: number;
  /** True only when every window produced stats and nothing failed. */
  complete: boolean;
  /** True when the run was cancelled via the AbortSignal. */
  aborted: boolean;
  /** Human-readable reasons for incompleteness (empty when complete). */
  errors: string[];
}

export interface GateOptions {
  settleMs?: number;
  windowMs?: number;
  windowCount?: number;
  /** Injectable for tests. Default: setTimeout (abort-aware). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable for tests. Default: run a FrameRecorder rAF loop. */
  collectWindow?: (windowMs: number) => Promise<FrameStats | null>;
  /** Feed frames from the host app instead of an own rAF loop: when given,
   *  the default collectWindow resets this recorder, waits windowMs, and
   *  reads its stats (the host pushes frames via recorder.record()). */
  recorder?: FrameRecorder;
  /** Cancel the run: gateMeasure resolves with aborted:true, complete:false
   *  and verdictP99:null instead of a partial judgement. */
  signal?: AbortSignal;
}

const abortError = (): Error => {
  const e = new Error('gateMeasure aborted');
  e.name = 'AbortError';
  return e;
};

const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** Durations / counts are sanitized, never trusted raw: a non-finite or
 *  negative duration falls back to the canonical default, and windowCount
 *  is floored to an integer >= 1 (windowCount 0 would otherwise make an
 *  empty run report complete with a -Infinity verdict). Valid values —
 *  including the canonical defaults — pass through unchanged. */
function sanitizeDurationMs(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) && v >= 0 ? v : fallback;
}

function sanitizeWindowCount(v: number | undefined): number {
  return v !== undefined && Number.isFinite(v) && v >= 1 ? Math.floor(v) : 2;
}

export async function gateMeasure(opts: GateOptions = {}): Promise<GateResult> {
  const settleMs = sanitizeDurationMs(opts.settleMs, 9000);
  const windowMs = sanitizeDurationMs(opts.windowMs, 20000);
  const windowCount = sanitizeWindowCount(opts.windowCount);
  const sleep = opts.sleep ?? defaultSleep;
  const signal = opts.signal;
  const errors: string[] = [];
  let aborted = false;

  const collectWindow =
    opts.collectWindow ??
    (async (ms: number): Promise<FrameStats | null> => {
      const rec = opts.recorder ?? new FrameRecorder();
      const ownLoop = !opts.recorder;
      rec.reset();
      if (ownLoop) rec.start();
      try {
        await sleep(ms, signal);
      } finally {
        if (ownLoop) rec.stop();
      }
      return rec.stats();
    });

  const windows: Array<FrameStats | null> = [];
  const finish = (): GateResult => {
    const complete =
      !aborted &&
      errors.length === 0 &&
      windows.length === windowCount &&
      windows.every((w) => w !== null);
    return {
      windows,
      verdictP99: complete
        ? Math.max(...windows.map((w) => (w as FrameStats).p99))
        : null,
      settleMs,
      windowMs,
      complete,
      aborted,
      errors,
    };
  };

  try {
    await sleep(settleMs, signal);
  } catch (e) {
    if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
      aborted = true;
    } else {
      errors.push(`settle failed: ${errorMessage(e)}`);
    }
    return finish();
  }

  for (let i = 0; i < windowCount; i++) {
    if (signal?.aborted) {
      aborted = true;
      break;
    }
    try {
      windows.push(await collectWindow(windowMs));
    } catch (e) {
      if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
        aborted = true;
        break;
      }
      errors.push(`window ${i + 1} failed: ${errorMessage(e)}`);
      windows.push(null);
    }
  }
  // An abort that landed during the final window (or in the gap after
  // it) must still be honoured: a collectWindow that ignores the signal
  // can otherwise return a full set of windows and the run would report
  // a verdict for a measurement the caller cancelled (round-3 fix).
  if (signal?.aborted) aborted = true;
  if (windows.length < windowCount && !aborted) {
    errors.push(`only ${windows.length} of ${windowCount} windows collected`);
  }
  const result = finish();
  if (!result.complete && !aborted && errors.length === 0) {
    result.errors.push('one or more windows produced no data');
  }
  return result;
}

// ---------------------------------------------------------------------------
// LoAF / longtask observation (silently disabled where unsupported).
// Overlap note: STAGE2-C3's lib/loafDiag.ts (submitted, unintegrated)
// observes LoAF only, as a bounded summary with worst-entry script
// attribution, wired into __kaloBench.loafReport(). This observer is
// the kit-side counterpart: it keeps raw entries (ring buffer), adds
// longtask, and reports a three-state support status. Merge decision
// is the integrator's (see PERFKIT-01 manifest).
//
// Support reporting is honest about uncertainty: `supported` only means the
// observer ACCEPTED the entry type ('provisional'). A type is 'confirmed'
// (status / confirmed) only once a real entry of that kind has arrived. In
// environments like Node, PerformanceObserver accepts types it will never
// deliver — those stay 'provisional', never 'confirmed'.
// ---------------------------------------------------------------------------

export type LongFrameSupportStatus = 'unsupported' | 'provisional' | 'confirmed';

export interface LongFrameEntry {
  kind: 'loaf' | 'longtask';
  startTime: number;
  duration: number;
  blockingDuration?: number;
}

export interface LongFrameObserver {
  /** Observer accepted the type — provisional until real data arrives. */
  supported: { loaf: boolean; longtask: boolean };
  /** Per-type status: 'unsupported' | 'provisional' | 'confirmed'. */
  status: { loaf: LongFrameSupportStatus; longtask: LongFrameSupportStatus };
  entries: LongFrameEntry[];
  /** Entries discarded because the ring buffer was full. */
  droppedCount: () => number;
  maxEntries: number;
  disconnect: () => void;
  summary: () => { loaf: number; longtask: number; worstLoafMs: number | null };
}

export interface LongFrameOptions {
  /** Ring-buffer cap for retained entries (default 10000). Oldest entries
   *  are dropped past the cap and counted via droppedCount(). */
  maxEntries?: number;
}

export const DEFAULT_MAX_LONG_ENTRIES = 10000;

export function observeLongFrames(
  onEntry?: (e: LongFrameEntry) => void,
  opts: LongFrameOptions = {},
): LongFrameObserver {
  const maxEntries =
    Number.isFinite(opts.maxEntries) && (opts.maxEntries as number) >= 1
      ? Math.floor(opts.maxEntries as number)
      : DEFAULT_MAX_LONG_ENTRIES;
  const entries: LongFrameEntry[] = [];
  const supported = { loaf: false, longtask: false };
  const status: LongFrameObserver['status'] = { loaf: 'unsupported', longtask: 'unsupported' };
  const observers: PerformanceObserver[] = [];
  let dropped = 0;

  const push = (entry: LongFrameEntry): void => {
    status[entry.kind] = 'confirmed';
    entries.push(entry);
    if (entries.length > maxEntries) {
      const excess = entries.length - maxEntries;
      entries.splice(0, excess);
      dropped += excess;
    }
    try {
      onEntry?.(entry);
    } catch {
      /* a throwing consumer callback must not break observation */
    }
  };

  const tryObserve = (type: string, kind: LongFrameEntry['kind']): boolean => {
    try {
      const po = new PerformanceObserver((list) => {
        for (const raw of list.getEntries()) {
          const e = raw as PerformanceEntry & { blockingDuration?: number };
          push({
            kind,
            startTime: e.startTime,
            duration: e.duration,
            blockingDuration: e.blockingDuration,
          });
        }
      });
      po.observe({ type, buffered: true } as PerformanceObserverInit);
      observers.push(po);
      return true;
    } catch {
      return false; // unsupported entry type — stay silent by design
    }
  };

  if (typeof PerformanceObserver !== 'undefined') {
    if (tryObserve('long-animation-frame', 'loaf')) {
      supported.loaf = true;
      // Do not clobber 'confirmed': an observer may deliver synchronously
      // from inside observe(), before this assignment would run.
      if (status.loaf === 'unsupported') status.loaf = 'provisional';
    }
    if (tryObserve('longtask', 'longtask')) {
      supported.longtask = true;
      if (status.longtask === 'unsupported') status.longtask = 'provisional';
    }
  }

  return {
    supported,
    status,
    entries,
    droppedCount: () => dropped,
    maxEntries,
    disconnect: () => observers.forEach((o) => o.disconnect()),
    summary: () => {
      let loaf = 0;
      let longtask = 0;
      let worstLoafMs: number | null = null;
      for (const e of entries) {
        if (e.kind === 'loaf') {
          loaf++;
          worstLoafMs = worstLoafMs === null ? e.duration : Math.max(worstLoafMs, e.duration);
        } else {
          longtask++;
        }
      }
      return { loaf, longtask, worstLoafMs };
    },
  };
}

// ---------------------------------------------------------------------------
// GPU timing helpers — capability-detect first, return null when unusable,
// never throw into the host app, and always release created GPU objects.
// ---------------------------------------------------------------------------

/** WebGL2 EXT_disjoint_timer_query_webgl2 single-query timer. */
export interface WebGL2Timer {
  supported: boolean;
  /** Begin a GPU time span. Calling begin() again first releases the
   *  previous query, so queries never accumulate. */
  begin: () => void;
  /** End the current span. A no-op when no span is active (never emits a
   *  stray endQuery that would raise a GL error). */
  end: () => void;
  /** Resolves to elapsed ms, or null while pending / if disjoint /
   *  unsupported. Every completed or disjoint poll deletes its query. */
  poll: () => number | null;
}

export function createWebGL2Timer(gl: WebGL2RenderingContext | null): WebGL2Timer {
  const unsupported: WebGL2Timer = {
    supported: false,
    begin: () => undefined,
    end: () => undefined,
    poll: () => null,
  };
  if (!gl) return unsupported;
  try {
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
      TIME_ELAPSED_EXT: number;
      GPU_DISJOINT_EXT: number;
    } | null;
    if (!ext) return unsupported;
    let query: WebGLQuery | null = null;
    let active = false;
    let pending = false;

    const releaseQuery = (): void => {
      if (query) {
        try {
          gl.deleteQuery(query);
        } catch {
          /* a dead context must not throw into the host */
        }
        query = null;
      }
      active = false;
      pending = false;
    };

    return {
      supported: true,
      begin: () => {
        // Double begin: close out and release the previous query first.
        if (active) {
          try {
            gl.endQuery(ext.TIME_ELAPSED_EXT);
          } catch {
            /* ignore — releasing below either way */
          }
        }
        releaseQuery();
        try {
          query = gl.createQuery();
          if (query) {
            gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
            active = true;
          }
        } catch {
          releaseQuery();
        }
      },
      end: () => {
        if (!active) return; // end() before begin(): do nothing, no GL error
        try {
          gl.endQuery(ext.TIME_ELAPSED_EXT);
        } catch {
          /* ignore */
        }
        active = false;
        pending = query !== null;
      },
      poll: () => {
        if (!query || !pending) return null;
        try {
          const available = gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) as boolean;
          if (!available) return null; // still pending — query kept for next poll
          const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
          if (disjoint) {
            releaseQuery(); // value unreliable — report nothing, but DO release
            return null;
          }
          const ns = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
          releaseQuery();
          // A non-finite result (broken driver / torn-down context
          // returning undefined) is a failed measurement, not a number:
          // never hand the caller a NaN elapsed time (round-3 fix).
          return Number.isFinite(ns) ? ns / 1e6 : null;
        } catch {
          releaseQuery();
          return null;
        }
      },
    };
  } catch {
    return unsupported;
  }
}

/** Minimal structural types so this file needs no @webgpu/types dependency. */
interface WebGPUDeviceLike {
  features: { has: (f: string) => boolean };
  createQuerySet: (d: unknown) => { destroy?: () => void } | unknown;
  createBuffer: (d: unknown) => {
    mapAsync: (mode: number) => Promise<void>;
    getMappedRange: () => ArrayBuffer;
    unmap: () => void;
    destroy: () => void;
  };
  /** Optional WebGPU error-scope API (present on real GPUDevices). Used to
   *  surface validation errors that would otherwise fail silently and make
   *  a broken measurement look like a real 0 ms result. */
  pushErrorScope?: (filter: 'validation') => void;
  popErrorScope?: () => Promise<{ message: string } | null>;
}

export function webgpuTimestampSupported(device: WebGPUDeviceLike | null): boolean {
  try {
    return !!device && device.features.has('timestamp-query');
  } catch {
    return false;
  }
}

/**
 * WebGPU timestamp helper. Usage:
 *   const timer = createWebGPUTimer(device);
 *   if (timer) {
 *     encoder.beginRenderPass(timer.passDescriptor({ ...yourDescriptor }));
 *     ... later: const ms = await timer.resolve(encoder, queue);
 *     timer.dispose(); // releases querySet + buffers when done
 *   }
 * Returns null when the device lacks 'timestamp-query'. Resolution buffer
 * flow follows the spec: resolveQuerySet -> copy to readable buffer -> map.
 */
export interface WebGPUTimer {
  querySet: unknown;
  passDescriptor: <T extends Record<string, unknown>>(base: T) => T;
  resolve: (
    encoder: {
      resolveQuerySet: (qs: unknown, first: number, count: number, dest: unknown, offset: number) => void;
      copyBufferToBuffer: (src: unknown, srcOff: number, dst: unknown, dstOff: number, size: number) => void;
    },
  ) => Promise<number | null>;
  /** Reason the most recent resolve() returned null — a WebGPU validation
   *  error captured via an error scope, an out-of-order timestamp delta, or
   *  a map failure — or null when the last resolve() produced a value (or
   *  nothing has run yet). */
  lastError: () => string | null;
  /** Destroy the querySet and both buffers. Idempotent; resolve() after
   *  dispose() returns null. */
  dispose: () => void;
}

export function createWebGPUTimer(device: WebGPUDeviceLike | null): WebGPUTimer | null {
  if (!webgpuTimestampSupported(device) || !device) return null;
  const dev = device; // narrowed non-null; captured by the closures below
  try {
    const querySet = dev.createQuerySet({ type: 'timestamp', count: 2 }) as {
      destroy?: () => void;
    };
    // GPUBufferUsage values (WebGPU spec): MAP_READ=0x0001, COPY_SRC=0x0004,
    // COPY_DST=0x0008, QUERY_RESOLVE=0x0200. The resolve target MUST carry
    // QUERY_RESOLVE: with COPY_DST (0x0008) instead, resolveQuerySet fails
    // validation asynchronously, the timestamps stay 0, and the failure used
    // to surface as a bogus 0 ms measurement (mini rehearsal B1, 2026-12-07).
    const resolveBuffer = dev.createBuffer({
      size: 16,
      usage: 0x0200 /* QUERY_RESOLVE */ | 0x0004 /* COPY_SRC */,
    });
    const readBuffer = dev.createBuffer({
      size: 16,
      usage: 0x0001 /* MAP_READ */ | 0x0008 /* COPY_DST */,
    });
    // Validation errors are reported asynchronously; without an error scope
    // they are invisible. When the device offers error scopes, resolve()
    // runs inside one and a captured error becomes null + lastError()
    // instead of a plausible-looking number.
    const scope =
      typeof dev.pushErrorScope === 'function' && typeof dev.popErrorScope === 'function'
        ? { push: () => dev.pushErrorScope!('validation'), pop: () => dev.popErrorScope!() }
        : null;
    let disposed = false;
    let lastErrorMsg: string | null = null;
    return {
      querySet,
      passDescriptor: (base) => ({
        ...base,
        timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
      }),
      resolve: async (encoder) => {
        if (disposed) return null;
        let pushed = false;
        if (scope) {
          try {
            scope.push();
            pushed = true;
          } catch {
            pushed = false; // scope unavailable mid-flight: proceed unscoped
          }
        }
        const popScope = async (): Promise<string | null> => {
          if (!pushed || !scope) return null;
          pushed = false;
          try {
            const err = await scope.pop();
            return err ? err.message || 'WebGPU validation error' : null;
          } catch {
            return null; // a broken scope must not invalidate a measurement
          }
        };
        try {
          encoder.resolveQuerySet(querySet, 0, 2, resolveBuffer, 0);
          encoder.copyBufferToBuffer(resolveBuffer, 0, readBuffer, 0, 16);
          // Contract: the caller submits the encoder's command buffer
          // synchronously right after calling resolve() and before
          // awaiting the returned promise (see README). The map must be
          // requested only AFTER that submit — a buffer with a pending
          // map may not be used in a submit (validation error: "used in
          // submit while mapped"). So yield one microtask to let the
          // caller's submit land before requesting the map. A caller who
          // submits later than that gets an honest null + lastError()
          // via the error scope, never a bogus value (mini rehearsal
          // B2, 2026-12-07; masked until then by B1).
          await Promise.resolve();
          await readBuffer.mapAsync(0x0001 /* MAP_READ */);
          let value: number | null = null;
          let failure: string | null = null;
          try {
            const times = new BigUint64Array(readBuffer.getMappedRange());
            const deltaNs = times[1] - times[0];
            // Out-of-order / wrapped timestamps would give a negative
            // elapsed time — that is a broken measurement, not data.
            if (deltaNs < 0n) failure = 'out-of-order timestamps (negative delta)';
            else value = Number(deltaNs) / 1e6;
          } finally {
            // unmap must run even when getMappedRange throws.
            try {
              readBuffer.unmap();
            } catch {
              /* ignore */
            }
          }
          const scopeError = await popScope();
          if (scopeError !== null) {
            lastErrorMsg = scopeError;
            return null;
          }
          if (failure !== null) {
            lastErrorMsg = failure;
            return null;
          }
          lastErrorMsg = null;
          return value;
        } catch (e) {
          await popScope(); // keep the device's scope stack balanced
          lastErrorMsg = e instanceof Error ? e.message : String(e);
          return null;
        }
      },
      lastError: () => lastErrorMsg,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        for (const obj of [querySet, resolveBuffer, readBuffer]) {
          try {
            (obj as { destroy?: () => void })?.destroy?.();
          } catch {
            /* ignore */
          }
        }
      },
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// WebGL2 multi-span timer (unit GPUTIMER-02-WEBGL2)
//
// The single-query timer above cannot serve a frame with several
// measured sections: EXT_disjoint_timer_query_webgl2 allows only
// ONE active TIME_ELAPSED query at a time, so sections are FLAT —
// a section must end before the next begins, and nesting is a
// contract violation (counted, never silently absorbed). This
// manager keeps up to RING_CAPACITY queries in flight, collects
// them at the next frame head (poll), and pushes landed values
// into per-label collectors with the SAME statistics shape as
// C2's WebGPU section collectors (lib/gpuTimestampDiag.ts), so
// both paths feed one snapshot (see buildPassTimingSnapshot).
//
// Where a driver legitimately runs INSIDE another section's
// driver (the grains cell-sort build inside runSimulationPasses),
// the caller segments the outer section explicitly with
// suspendSpan()/resumeSpan(): the outer label lands as several
// segment samples for that frame, and the per-frame total is the
// sum of the same-frame landings. That is the flat-query
// constraint speaking, not a hidden approximation — the raw
// landings keep every segment visible.
//
// Robustness rules mirror the helpers above: never throw into
// the host app, release every query object, count disjoint /
// invalid / ring-saturated losses as `dropped` on the label's
// collector instead of poisoning the statistics.
// ---------------------------------------------------------------------------

/** Statistics for one WebGL2 span label — same fields and rank
 *  rule as C2's GpuTimestampSectionStats. */
export interface WebGL2SpanStats {
  n: number;
  avgMs: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  emaMs: number;
  dropped: number;
  /** Frame counter value of the last landed sample (0 = never). */
  updatedFrame: number;
}

/** One landed WebGL2 span sample, in landing order. */
export interface WebGL2SpanLanding {
  /** Frame counter of the frame the span was begun in. */
  frame: number;
  label: string;
  ms: number;
}

/** EMA coefficient for the span collectors — the same value C2
 *  fixes for its section collectors (GPU_TIMESTAMP_EMA_ALPHA),
 *  so both paths smooth identically. Display/calibration
 *  statistic, not a control parameter. */
export const WEBGL2_SPAN_EMA_ALPHA = 0.2;

/** Maximum queries in flight. One frame of the wired label set
 *  needs well under 20; 64 leaves room for several unpolled
 *  frames before saturation starts dropping (and counting). */
export const WEBGL2_SPAN_RING_CAPACITY = 64;

const WEBGL2_SPAN_SAMPLE_CAPACITY = 1 << 12;
const WEBGL2_SPAN_LANDING_CAPACITY = 1 << 11;

class WebGL2SpanCollector {
  private values = new Float64Array(WEBGL2_SPAN_SAMPLE_CAPACITY);
  private n = 0;
  private ema = 0;
  dropped = 0;
  updatedFrame = 0;

  push(ms: number, frame: number): void {
    this.ema = this.n === 0 ? ms : this.ema + WEBGL2_SPAN_EMA_ALPHA * (ms - this.ema);
    this.updatedFrame = frame;
    if (this.n < WEBGL2_SPAN_SAMPLE_CAPACITY) this.values[this.n++] = ms;
  }

  stats(): WebGL2SpanStats {
    const s = Array.from(this.values.subarray(0, this.n)).sort((a, b) => a - b);
    let sum = 0;
    for (const v of s) sum += v;
    return {
      n: this.n,
      avgMs: this.n ? +((sum / this.n)).toFixed(3) : 0,
      p95Ms: this.n ? +s[Math.min(this.n - 1, Math.floor(this.n * 0.95))].toFixed(3) : 0,
      p99Ms: this.n ? +s[Math.min(this.n - 1, Math.floor(this.n * 0.99))].toFixed(3) : 0,
      maxMs: this.n ? +s[this.n - 1].toFixed(3) : 0,
      emaMs: +(this.ema).toFixed(3),
      dropped: this.dropped,
      updatedFrame: this.updatedFrame,
    };
  }
}

interface WebGL2SpanPending {
  query: WebGLQuery;
  label: string;
  frame: number;
}

export interface WebGL2SpanTimer {
  supported: boolean;
  /** Open a span. Returns false — without touching GL — when a
   *  span is already open (flatness contract) or the ring is
   *  saturated (counted as dropped on the label). */
  beginSpan: (label: string) => boolean;
  /** Close the open span. Returns false when none is open. */
  endSpan: () => boolean;
  /** End the open span (if any) and return its label, so a
   *  nested driver can be measured flat; resumeSpan reopens
   *  it as a new segment. Null when no span is open. */
  suspendSpan: () => string | null;
  /** Reopen a label returned by suspendSpan (no-op for null). */
  resumeSpan: (label: string | null) => void;
  /** Collect the queries whose results have arrived, in
   *  submission order (harvested a frame group at a time —
   *  see poll). `frame` becomes the frame counter new
   *  spans are stamped with. */
  poll: (frame: number) => void;
  /** Per-label statistics for every label seen so far. */
  sectionStats: () => Map<string, WebGL2SpanStats>;
  /** Landed samples, oldest first. */
  landings: () => WebGL2SpanLanding[];
  /** begin/end calls rejected by the flatness contract. */
  contractViolations: () => number;
  /** Release all outstanding queries. Idempotent. */
  dispose: () => void;
}

export function createWebGL2SpanTimer(gl: WebGL2RenderingContext | null): WebGL2SpanTimer {
  const unsupported: WebGL2SpanTimer = {
    supported: false,
    beginSpan: () => false,
    endSpan: () => false,
    suspendSpan: () => null,
    resumeSpan: () => undefined,
    poll: () => undefined,
    sectionStats: () => new Map(),
    landings: () => [],
    contractViolations: () => 0,
    dispose: () => undefined,
  };
  if (!gl) return unsupported;
  const ext = ((): { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null => {
    try {
      return gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
        TIME_ELAPSED_EXT: number;
        GPU_DISJOINT_EXT: number;
      } | null;
    } catch {
      return null;
    }
  })();
  if (!ext) return unsupported;
  const timeElapsed = ext.TIME_ELAPSED_EXT;
  const gpuDisjoint = ext.GPU_DISJOINT_EXT;

  const collectors = new Map<string, WebGL2SpanCollector>();
  const landed: WebGL2SpanLanding[] = [];
  let pending: WebGL2SpanPending[] = [];
  // Cost reduction (2026-12-11, premise re-check for #102):
  // harvested query objects are recycled through this free list
  // instead of being deleted and re-created per span. A query
  // enters the list only from the harvest path, where its result
  // is known to be available, so re-beginning it is always
  // legal; dispose() deletes every pooled object, so the
  // release-every-query rule still holds (at dispose time).
  const freeQueries: WebGLQuery[] = [];
  let open: { query: WebGLQuery; label: string; frame: number } | null = null;
  let currentFrame = 0;
  let violations = 0;
  let disposed = false;

  const collectorFor = (label: string): WebGL2SpanCollector => {
    let c = collectors.get(label);
    if (!c) {
      c = new WebGL2SpanCollector();
      collectors.set(label, c);
    }
    return c;
  };

  const deleteQuery = (q: WebGLQuery): void => {
    try {
      gl.deleteQuery(q);
    } catch {
      /* a dead context must not throw into the host */
    }
  };

  const obtainQuery = (): WebGLQuery | null => {
    const pooled = freeQueries.pop();
    if (pooled) return pooled;
    try {
      return gl.createQuery();
    } catch {
      return null;
    }
  };

  const beginSpan = (label: string): boolean => {
    if (disposed) return false;
    if (open) {
      violations++;
      return false;
    }
    if (pending.length >= WEBGL2_SPAN_RING_CAPACITY) {
      collectorFor(label).dropped++;
      return false;
    }
    const query = obtainQuery();
    if (!query) {
      collectorFor(label).dropped++;
      return false;
    }
    try {
      gl.beginQuery(timeElapsed, query);
    } catch {
      // A query whose begin failed is in an unknown state;
      // delete it rather than recycling it.
      deleteQuery(query);
      collectorFor(label).dropped++;
      return false;
    }
    open = { query, label, frame: currentFrame };
    return true;
  };

  const endSpan = (): boolean => {
    if (disposed || !open) {
      if (!disposed) violations++;
      return false;
    }
    const closing = open;
    open = null;
    try {
      gl.endQuery(timeElapsed);
    } catch {
      collectorFor(closing.label).dropped++;
      deleteQuery(closing.query);
      return false;
    }
    pending.push(closing);
    return true;
  };

  return {
    supported: true,
    beginSpan,
    endSpan,
    suspendSpan: () => {
      if (!open) return null;
      const label = open.label;
      return endSpan() ? label : null;
    },
    resumeSpan: (label) => {
      if (label !== null) beginSpan(label);
    },
    poll: (frame) => {
      currentFrame = frame;
      if (disposed || pending.length === 0) return;
      // Cost reduction (2026-12-11): queries complete in
      // submission order, and pending is grouped by the frame
      // the spans were begun in (frame stamps are
      // non-decreasing along the array). Availability is
      // therefore checked once per frame group — on the
      // group's LAST query — instead of once per query: when
      // the tail is available, every query in the group is
      // available too, so each result can be read without a
      // blocking wait. A group whose tail is not yet available
      // is carried over whole (its samples land one harvest
      // later at most; the samples and their frame stamps are
      // unchanged). The disjoint flag is read lazily — only
      // when this poll will actually harvest a group — and
      // once per poll, then applied to every sample the poll
      // harvests, exactly as before.
      let consumed = 0;
      let disjoint: boolean | null = null;
      while (consumed < pending.length) {
        const groupFrame = pending[consumed].frame;
        let tail = consumed;
        while (tail + 1 < pending.length && pending[tail + 1].frame === groupFrame) tail++;
        let available = false;
        try {
          available = gl.getQueryParameter(pending[tail].query, gl.QUERY_RESULT_AVAILABLE) as boolean;
        } catch {
          available = false;
        }
        if (!available) break;
        if (disjoint === null) {
          try {
            disjoint = gl.getParameter(gpuDisjoint) as boolean;
          } catch {
            disjoint = false;
          }
        }
        for (let i = consumed; i <= tail; i++) {
          const entry = pending[i];
          const collector = collectorFor(entry.label);
          if (disjoint) {
            collector.dropped++;
            freeQueries.push(entry.query);
            continue;
          }
          let ns: number;
          try {
            ns = gl.getQueryParameter(entry.query, gl.QUERY_RESULT) as number;
          } catch {
            collector.dropped++;
            freeQueries.push(entry.query);
            continue;
          }
          freeQueries.push(entry.query);
          const ms = typeof ns === 'number' ? ns / 1e6 : NaN;
          if (!isValidFrameSample(ms)) {
            collector.dropped++;
            continue;
          }
          collector.push(ms, entry.frame);
          landed.push({ frame: entry.frame, label: entry.label, ms });
          if (landed.length > WEBGL2_SPAN_LANDING_CAPACITY) {
            landed.splice(0, landed.length - WEBGL2_SPAN_LANDING_CAPACITY);
          }
        }
        consumed = tail + 1;
      }
      if (consumed > 0) pending.splice(0, consumed);
    },
    sectionStats: () => {
      const out = new Map<string, WebGL2SpanStats>();
      for (const [label, c] of collectors) out.set(label, c.stats());
      return out;
    },
    landings: () => landed.slice(),
    contractViolations: () => violations,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (open) {
        try {
          gl.endQuery(timeElapsed);
        } catch {
          /* ignore — releasing either way */
        }
        deleteQuery(open.query);
        open = null;
      }
      for (const entry of pending) deleteQuery(entry.query);
      pending = [];
      for (const q of freeQueries) deleteQuery(q);
      freeQueries.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------
// WebGL2 span wiring — module-level. The arm is gated: the
// ?diag=1 bench probe that arms C2 REQUESTS the arm, but the arm
// only takes effect while this unit's own dedicated gate is open
// (query parameter `?gt02=1`, default off — see
// webGL2SpanGateOpen below). The gate is a separate surface from
// ?diag=1 on purpose: the fixed-cost triage (2026-12-11) showed
// every issued span boundary splits the draw stream and costs
// ~0.09 ms on the premise scene, so on any surface where the
// gate is closed — production sessions and ?diag=1 gate /
// premise measurements alike — no boundary is ever issued and
// the instrumentation overhead is zero BY CONSTRUCTION (premise
// re-registration, PREMISE_REREGISTRATION.md). Unarmed, every
// entry point below is a no-op that issues NO GL calls at all
// (the frame-head hook returns before even looking at the
// context), so an unarmed session's command stream is unchanged.
// The timer binds to the first context the frame head sees; a
// different context (canvas remount) disposes and rebinds.
// ---------------------------------------------------------------------------

let webgl2SpanArmed = false;
let webgl2SpanTimer: WebGL2SpanTimer | null = null;
let webgl2SpanGl: WebGL2RenderingContext | null = null;
let webgl2SpanFrame = 0;

/** Query parameter of the dedicated WebGL2 span gate. Separate
 *  from ?diag=1 (the PERFKIT surface): ?diag=1 loads the kit and
 *  requests the arm, but span boundaries are issued only when
 *  this gate is also open. Default (parameter absent or not
 *  exactly '1') is closed. */
export const WEBGL2_SPAN_GATE_PARAM = 'gt02';

/** True while the dedicated span gate is open. Reads the page's
 *  query string; in non-browser contexts (unit tests, SSR) there
 *  is no location and the gate is closed. Tests may stub
 *  `globalThis.location` to open it. */
export function webGL2SpanGateOpen(): boolean {
  try {
    const search = (globalThis as { location?: { search?: unknown } }).location?.search;
    if (typeof search !== 'string' || search.length === 0) return false;
    return new URLSearchParams(search).get(WEBGL2_SPAN_GATE_PARAM) === '1';
  } catch {
    return false;
  }
}

/** Request arming of WebGL2 span timing (called by the ?diag=1
 *  bench probe). The arm takes effect only while the dedicated
 *  gate is open; with the gate closed the request is refused and
 *  the wiring stays disarmed, so no span boundary can be issued.
 *  Returns whether the arm is in effect after the call. */
export function armWebGL2SpanDiag(): boolean {
  if (!webGL2SpanGateOpen()) return false;
  webgl2SpanArmed = true;
  return true;
}

/** Disarm and release the span timer (diag hook cleanup). */
export function disarmWebGL2SpanDiag(): void {
  webgl2SpanArmed = false;
  if (webgl2SpanTimer) {
    webgl2SpanTimer.dispose();
    webgl2SpanTimer = null;
    webgl2SpanGl = null;
  }
}

export function webGL2SpanDiagArmed(): boolean {
  return webgl2SpanArmed;
}

/** Frame-head hook: bind (or rebind) the timer to this frame's
 *  context and collect the queries that landed since the last
 *  frame. Call once per frame before any span is opened. */
export function beginWebGL2SpanFrame(gl: WebGL2RenderingContext | null): void {
  if (!webgl2SpanArmed || !gl) return;
  if (webgl2SpanTimer && webgl2SpanGl !== gl) {
    webgl2SpanTimer.dispose();
    webgl2SpanTimer = null;
    webgl2SpanGl = null;
  }
  if (!webgl2SpanTimer) {
    webgl2SpanTimer = createWebGL2SpanTimer(gl);
    webgl2SpanGl = gl;
  }
  webgl2SpanFrame++;
  webgl2SpanTimer.poll(webgl2SpanFrame);
}

/** Open a span on the bound timer. No-op while unarmed. */
export function beginWebGL2Span(label: string): void {
  if (webgl2SpanTimer) webgl2SpanTimer.beginSpan(label);
}

/** Close the open span. No-op while unarmed. */
export function endWebGL2Span(): void {
  if (webgl2SpanTimer) webgl2SpanTimer.endSpan();
}

/** End the open span and return its label (nested-driver
 *  segmentation); null while unarmed or when no span is open. */
export function suspendWebGL2Span(): string | null {
  return webgl2SpanTimer ? webgl2SpanTimer.suspendSpan() : null;
}

/** Reopen a label returned by suspendWebGL2Span. */
export function resumeWebGL2Span(label: string | null): void {
  if (label !== null && webgl2SpanTimer) webgl2SpanTimer.resumeSpan(label);
}

/** Run `fn` inside a span (for call sites that are expressions,
 *  where a begin/end pair cannot be placed). */
export function withWebGL2Span<T>(label: string, fn: () => T): T {
  beginWebGL2Span(label);
  try {
    return fn();
  } finally {
    endWebGL2Span();
  }
}

/** The bound span timer's state, or null while unbound. */
export function getWebGL2SpanState(): {
  supported: boolean;
  sections: Map<string, WebGL2SpanStats>;
  landings: WebGL2SpanLanding[];
} | null {
  if (!webgl2SpanTimer) return null;
  return {
    supported: webgl2SpanTimer.supported,
    sections: webgl2SpanTimer.sectionStats(),
    landings: webgl2SpanTimer.landings(),
  };
}

// ---------------------------------------------------------------------------
// __kaloBench adapter — prefer the product's existing bench when present.
// ---------------------------------------------------------------------------

/** The subset of the product's real KaloBenchSurface (lib/benchPack.ts)
 *  that the adapter delegates to. Typed against the real definition so a
 *  surface change in benchPack.ts surfaces here at compile time. */
export type KaloBenchSurfaceLike = Pick<KaloBenchSurface, 'report' | 'reset' | 'samples'>;

export interface KaloBenchAdapter {
  /** True when window.__kaloBench was found and is being delegated to. */
  delegated: boolean;
  reset: () => void;
  /** Product bench stats (BenchStats: n / avg / p99 / max — the product
   *  bench has no p50/p95; use FrameRecorder stats for those). */
  stats: () => BenchStats | null;
  samples: () => number;
}

export function attachKaloBench(
  host: { __kaloBench?: KaloBenchSurfaceLike } | null | undefined =
    (typeof globalThis !== 'undefined' ? (globalThis as { __kaloBench?: KaloBenchSurfaceLike }) : {}),
  fallback?: FrameRecorder,
): KaloBenchAdapter {
  const bench = host?.__kaloBench;
  // A partial / malformed surface (missing methods) must not delegate:
  // its stats() would throw TypeError into the host. Fall back instead.
  if (
    bench &&
    typeof bench.report === 'function' &&
    typeof bench.reset === 'function' &&
    typeof bench.samples === 'function'
  ) {
    return {
      delegated: true,
      reset: () => bench.reset(),
      stats: () => bench.report().frame,
      samples: () => bench.samples(),
    };
  }
  const rec = fallback ?? new FrameRecorder();
  return {
    delegated: false,
    reset: () => rec.reset(),
    stats: () => {
      const s = rec.stats();
      return s ? { n: s.n, avg: s.avg, p99: s.p99, max: s.max } : null;
    },
    samples: () => rec.count,
  };
}

// ---------------------------------------------------------------------------
// Pass timing snapshot (unit GPUTIMER-01-WGPU)
//
// The shape the control layer (candidates 41 / 42 / 44) and the
// diag HUD read per-pass GPU times through. The WebGPU sections
// are owned by C2 (lib/gpuTimestampDiag.ts) — a compute pass can
// carry only one timestampWrites pair, so this kit does NOT run
// a second WebGPU timer on product passes; it only shapes C2's
// per-section state into the snapshot below. The WebGL2 labels
// are the GPUTIMER-02 set, wired by that unit to the multi-span
// timer above; a label with no landed sample yet still appears
// as an entry with n = 0, so consumers can code against the
// full label set from the start. The two paths are
// never summed together: WebGPU section times are a separate
// accounting from WebGL2 frame times (the WebGPU result reaches
// the screen through the one-step-behind WebGL2 mirror).
//
// Values are statistics over the samples landed SO FAR, never a
// single frame's raw value: platform timestamp quantisation
// (~0.1 ms floor) and the 1..few-frame readback delay make raw
// per-frame values unusable for judgement. Freshness is the
// consumer's call — `updatedFrame` vs the snapshot's `frame`
// says how old an entry is, `n` says how much it rests on.
//
// The snapshot also carries one non-timing entry: the
// cell-sort reuse rate (PERF30-C3-REUSE-RATE, see
// SortReuseSnapshotEntry). It is a count, not a GPU time,
// and is never summed with the timing entries; it rides
// here because this snapshot is the diag readout surface.
// ---------------------------------------------------------------------------

export interface PassTimingEntry {
  label: string;
  path: 'webgpu' | 'webgl2';
  emaMs: number;
  avgMs: number;
  p95Ms: number;
  n: number;
  dropped: number;
  /** Resolved-step counter of the last landed sample (0 = never). */
  updatedFrame: number;
  /** Platform timestamp quantisation floor, as a spec value. */
  quantFloorMs: number;
}

/** Reuse-rate entry for the WebGL2 cell-sort reuse
 *  (unit PERF30-C3-REUSE-RATE), shaped from the stats the
 *  wiring publishes (lib/gpgpuSortReuse.ts). Not a GPU
 *  time: it is the operational record of how often the
 *  cross-frame sort reuse actually stood — the quantity
 *  the reuse key's default-on ruling rests on — carried
 *  on this snapshot because this is the diag readout the
 *  control layer and the HUD already consume. Present
 *  only while the diag surface is armed and a sort pool
 *  has published stats; the aggregation itself is always
 *  on, arming gates only the exposure. */
export interface SortReuseSnapshotEntry {
  label: 'webgl2.sort-reuse';
  path: 'webgl2';
  /** Live decisions that built a new sort. */
  builds: number;
  /** Live decisions that reused the standing sort. */
  reuses: number;
  /** Standing sorts discarded outside a decision; never
   *  part of the rate's denominator. */
  invalidations: number;
  /** Live decisions recorded (builds + reuses). */
  decisions: number;
  /** reuses / decisions over every recorded decision;
   *  null while no live decision has been recorded. */
  reuseRate: number | null;
  /** Reuse rate over the most recent window of
   *  decisions; null while the window is empty. */
  windowRate: number | null;
  /** Decisions the window rate covers at most. */
  windowSize: number;
  /** The stats' own decision clock at the last recorded
   *  event — the freshness stamp, in the same role as
   *  PassTimingEntry.updatedFrame but on the reuse
   *  accounting's clock (the two clocks are not shared,
   *  so compare it against a previous snapshot's value,
   *  not against `frame`). */
  updatedFrame: number;
}

export interface PassTimingSnapshot {
  /** Resolved-step counter at build time. */
  frame: number;
  armed: boolean;
  supported: boolean;
  entries: ReadonlyMap<string, PassTimingEntry>;
  /** Sort-reuse rate entry (PERF30-C3-REUSE-RATE); null
   *  while unarmed or before any pool has published. */
  sortReuse: SortReuseSnapshotEntry | null;
}

/** Quantisation floor of platform GPU timestamps, stated as a
 *  spec value (lib/verificationSuite.ts C12 note: ~100 µs). */
export const PASS_TIMING_QUANT_FLOOR_MS = 0.1;

/** WebGL2 labels of unit GPUTIMER-02-WEBGL2. Present in the
 *  snapshot from GPUTIMER-01 on; wired to the multi-span timer
 *  by GPUTIMER-02 (n = 0 until a label's first sample lands). */
export const PASS_TIMING_WEBGL2_LABELS: readonly string[] = [
  'webgl2.sim-core',
  'webgl2.cellbuild',
  'webgl2.fluid-flip',
  'webgl2.pyro',
  'webgl2.aux',
  'webgl2.sort',
  'webgl2.postfx',
];

/** One landed raw sample, in the shape the control layer's
 *  ingest consumes (design connection point 1). The adapter on
 *  the control-layer side adds what the instrumentation cannot
 *  know (e.g. which refinement tier was executed); the
 *  instrumentation guarantees only when / which section / how
 *  many ms. */
export interface PassTimingLandingSample {
  frameIndex: number;
  label: string;
  actualGpuMs: number;
}

/** Landed per-section samples, oldest first. WebGPU (C2)
 *  landings first, then WebGL2 span landings — each list is
 *  internally oldest-first, and the label prefix keeps the two
 *  paths' accounting separate. */
export function readPassTimingLandings(): PassTimingLandingSample[] {
  const out = getGpuTimestampLandings().map((l) => ({
    frameIndex: l.frame,
    label: l.label,
    actualGpuMs: l.ms,
  }));
  const span = getWebGL2SpanState();
  if (span) {
    for (const l of span.landings) {
      out.push({ frameIndex: l.frame, label: l.label, actualGpuMs: l.ms });
    }
  }
  return out;
}

function emptyEntry(label: string, path: 'webgpu' | 'webgl2'): PassTimingEntry {
  return {
    label,
    path,
    emaMs: 0,
    avgMs: 0,
    p95Ms: 0,
    n: 0,
    dropped: 0,
    updatedFrame: 0,
    quantFloorMs: PASS_TIMING_QUANT_FLOOR_MS,
  };
}

/** Build the pass timing snapshot from C2's current state.
 *  Synchronous and cheap: it reads collector statistics, it
 *  never touches the GPU. */
export function buildPassTimingSnapshot(): PassTimingSnapshot {
  const state = getGpuTimestampDiagState();
  const entries = new Map<string, PassTimingEntry>();
  for (const def of GPU_TIMESTAMP_SECTIONS) {
    const s = state.sections[def.id];
    entries.set(def.label, s
      ? {
          label: def.label,
          path: 'webgpu',
          emaMs: s.emaMs,
          avgMs: s.avgMs,
          p95Ms: s.p95Ms,
          n: s.n,
          dropped: s.dropped,
          updatedFrame: s.updatedFrame,
          quantFloorMs: PASS_TIMING_QUANT_FLOOR_MS,
        }
      : emptyEntry(def.label, 'webgpu'));
  }
  const span = getWebGL2SpanState();
  for (const label of PASS_TIMING_WEBGL2_LABELS) {
    const s = span?.sections.get(label);
    entries.set(label, s
      ? {
          label,
          path: 'webgl2',
          emaMs: s.emaMs,
          avgMs: s.avgMs,
          p95Ms: s.p95Ms,
          n: s.n,
          dropped: s.dropped,
          updatedFrame: s.updatedFrame,
          quantFloorMs: PASS_TIMING_QUANT_FLOOR_MS,
        }
      : emptyEntry(label, 'webgl2'));
  }
  // The sort-reuse entry rides the same arm as the rest
  // of the snapshot: the wiring aggregates always, but
  // the counts are exposed only while the diag surface
  // is armed (and only once a pool has published).
  const sortStats = state.armed ? getSortReuseStats() : null;
  const sortReuse: SortReuseSnapshotEntry | null = sortStats
    ? {
        label: 'webgl2.sort-reuse',
        path: 'webgl2',
        builds: sortStats.builds,
        reuses: sortStats.reuses,
        invalidations: sortStats.invalidations,
        decisions: sortStats.decisions,
        reuseRate: sortReuseRate(sortStats),
        windowRate: sortReuseWindowRate(sortStats),
        windowSize: SORT_REUSE_STATS_WINDOW,
        updatedFrame: sortStats.updatedDecision,
      }
    : null;
  return { frame: state.frame, armed: state.armed, supported: state.supported, entries, sortReuse };
}
