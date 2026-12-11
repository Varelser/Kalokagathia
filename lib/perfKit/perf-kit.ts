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
// are the GPUTIMER-02 plan's set: in this unit they appear as
// supported-but-unwired entries (n = 0) so consumers can code
// against the full label set from the start. The two paths are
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

/** WebGL2 labels planned for unit GPUTIMER-02-WEBGL2. Present
 *  in the snapshot from GPUTIMER-01 on, with n = 0 until that
 *  unit wires them. */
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

/** Landed per-section samples, oldest first. */
export function readPassTimingLandings(): PassTimingLandingSample[] {
  return getGpuTimestampLandings().map((l) => ({
    frameIndex: l.frame,
    label: l.label,
    actualGpuMs: l.ms,
  }));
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
  for (const label of PASS_TIMING_WEBGL2_LABELS) {
    entries.set(label, emptyEntry(label, 'webgl2'));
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
