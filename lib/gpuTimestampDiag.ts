/**
 * WebGPU timestamp-query consumption (stage-2 audit C2).
 *
 * The capability registry has declared `timestamp-query` and the
 * device request has merged it in since Foundation Ki-17, but
 * nothing consumed it: no pass carried timestampWrites, so no
 * per-step GPU time could be measured. This module is the
 * consumer — a two-slot query set bracketing the main compute
 * step (velocity pass beginning → position pass end), resolved
 * after submit and read back asynchronously.
 *
 * Diagnostic only, by construction:
 * - The timer is created only when the device actually has the
 *   `timestamp-query` feature; on any other device every entry
 *   point here is a no-op and the step runs exactly as before.
 * - Even with a timer present, a step is timed only while the
 *   diag surface is armed. Arming happens exclusively from the
 *   ?diag=1 bench probe (components/AppScene.tsx), the same
 *   gate as window.__kaloBench. Unarmed steps pass `undefined`
 *   as the pass descriptor, byte-identical to the pre-C2 calls.
 * - Results land in this module's own collector and are read
 *   through window.__kaloBench.gpuTiming() (diag surface only).
 *   Nothing here feeds a gate, a verdict, or product behaviour.
 *
 * GPU timestamps are quantised by the platform (see the note in
 * lib/verificationSuite.ts); treat the numbers as relative
 * magnitudes for triage, not as exact durations.
 */

export interface GpuTimestampDiagStats {
  n: number;
  avgMs: number;
  p99Ms: number;
  maxMs: number;
}

export interface GpuTimestampDiagState {
  /** A timer exists (device had the timestamp-query feature). */
  supported: boolean;
  /** The diag surface is armed; steps are being timed. */
  armed: boolean;
  /** Steps timed so far in this collector. */
  samples: number;
  /** Duration stats over the timed steps (null until one lands). */
  step: GpuTimestampDiagStats | null;
  /** Steps whose readback failed or was dropped (busy staging). */
  dropped: number;
}

let armed = false;

let lastTimerCreated = false;

/** Arm step timing (diag hook only — the ?diag=1 bench probe). */
export function armGpuTimestampDiag(): void {
  armed = true;
}

/** Disarm step timing (diag hook cleanup). */
export function disarmGpuTimestampDiag(): void {
  armed = false;
}

export function gpuTimestampDiagArmed(): boolean {
  return armed;
}

const SAMPLE_CAPACITY = 1 << 12;

class GpuTimestampCollector {
  private values = new Float64Array(SAMPLE_CAPACITY);

  private n = 0;

  dropped = 0;

  push(ms: number): void {
    if (this.n < SAMPLE_CAPACITY) this.values[this.n++] = ms;
  }

  reset(): void {
    this.n = 0;
    this.dropped = 0;
  }

  stats(): GpuTimestampDiagStats | null {
    if (!this.n) return null;
    const s = Array.from(this.values.subarray(0, this.n)).sort((a, b) => a - b);
    let sum = 0;
    for (const v of s) sum += v;
    return {
      n: this.n,
      avgMs: +((sum / this.n)).toFixed(3),
      p99Ms: +s[Math.min(this.n - 1, Math.floor(this.n * 0.99))].toFixed(3),
      maxMs: +s[this.n - 1].toFixed(3),
    };
  }

  get count(): number {
    return this.n;
  }
}

const collector = new GpuTimestampCollector();

/**
 * Per-device step timer. Owns one query set (2 slots), one
 * resolve buffer and one staging buffer. A step is timed by
 * handing `beginWrites()` to the first measured pass and
 * `endWrites()` to the last one, then calling `resolveInto`
 * on the same encoder before submit and `poll()` after it.
 * If either write was not issued (a pass was skipped), the
 * step is not resolved — a half-bracketed pair would read a
 * stale slot.
 */
export class GpuStepTimer {
  private querySet: GPUQuerySet;

  private resolveBuf: GPUBuffer;

  private stagingBuf: GPUBuffer;

  private beginIssued = false;

  private endIssued = false;

  private readbackPending = false;

  constructor(device: GPUDevice) {
    this.querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
    this.resolveBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    this.stagingBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }

  /** timestampWrites for the first measured pass of a step. */
  beginWrites(): GPUComputePassTimestampWrites {
    this.beginIssued = true;
    return { querySet: this.querySet, beginningOfPassWriteIndex: 0 };
  }

  /** timestampWrites for the last measured pass of a step. */
  endWrites(): GPUComputePassTimestampWrites {
    this.endIssued = true;
    return { querySet: this.querySet, endOfPassWriteIndex: 1 };
  }

  /** Encode the resolve + staging copy. Call before submit. */
  resolveInto(encoder: GPUCommandEncoder): boolean {
    const ready = this.beginIssued && this.endIssued && !this.readbackPending;
    this.beginIssued = false;
    this.endIssued = false;
    if (!ready) {
      if (this.readbackPending) collector.dropped += 1;
      return false;
    }
    encoder.resolveQuerySet(this.querySet, 0, 2, this.resolveBuf, 0);
    encoder.copyBufferToBuffer(this.resolveBuf, 0, this.stagingBuf, 0, 16);
    this.readbackPending = true;
    return true;
  }

  /** Async readback; fire-and-forget after submit. */
  poll(): void {
    if (!this.readbackPending) return;
    const staging = this.stagingBuf;
    staging.mapAsync(GPUMapMode.READ).then(() => {
      try {
        const times = new BigUint64Array(staging.getMappedRange().slice(0));
        const deltaNs = times[1] - times[0];
        // A negative or absurd delta means the pair was not
        // written this step (quantised / recycled slots); drop
        // it instead of recording a phantom duration.
        if (deltaNs >= 0n && deltaNs < 1_000_000_000n) {
          collector.push(Number(deltaNs) / 1e6);
        } else {
          collector.dropped += 1;
        }
      } catch {
        collector.dropped += 1;
      } finally {
        try { staging.unmap(); } catch { /* already unmapped */ }
        this.readbackPending = false;
      }
    }).catch(() => {
      this.readbackPending = false;
    });
  }
}

/** Create a step timer when the device carries the feature. */
export function createGpuStepTimer(device: GPUDevice): GpuStepTimer | null {
  try {
    if (!device.features || !device.features.has('timestamp-query')) return null;
    return new GpuStepTimer(device);
  } catch {
    return null;
  }
}

export function getGpuTimestampDiagState(): GpuTimestampDiagState {
  return {
    supported: lastTimerCreated,
    armed,
    samples: collector.count,
    step: collector.stats(),
    dropped: collector.dropped,
  };
}

export function resetGpuTimestampDiag(): void {
  collector.reset();
}

/** Note by initWebGPUCompute so the diag state can report support. */
export function noteGpuStepTimerCreated(created: boolean): void {
  lastTimerCreated = created;
}
