/**
 * WebGPU timestamp-query consumption (stage-2 audit C2, extended
 * by unit GPUTIMER-01-WGPU).
 *
 * The capability registry has declared `timestamp-query` and the
 * device request has merged it in since Foundation Ki-17, but
 * nothing consumed it: no pass carried timestampWrites, so no
 * per-step GPU time could be measured. The original C2 module was
 * the consumer — a two-slot query set bracketing the main compute
 * step (velocity pass beginning → position pass end), resolved
 * after submit and read back asynchronously.
 *
 * GPUTIMER-01 extends that single bracket into per-section
 * timing: this module stays the sole owner of the step's
 * timestamp writes (a compute pass can carry only one
 * timestampWrites pair, so a second owner is structurally
 * impossible) and now runs a 16-slot query set covering the
 * eight step sections G1..G8 (fluid / FLIP / replica / FX /
 * velocity / position / DEM / MPM). The legacy bracket is NOT
 * given its own slots: it is derived from the section slots
 * (position end − velocity begin, the exact write points the
 * two-slot version used), so existing consumers of
 * `__kaloBench.gpuTiming()` keep receiving the same quantity.
 * The step envelope (last issued section's end − first issued
 * section's begin) is derived the same way and kept alongside,
 * so the gap between the section sum and a measured bracket
 * stays observable.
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
 * - Results land in this module's own collectors and are read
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

/** The eight timed sections of one WebGPU compute step, in
 *  pipeline order. Slot assignment is fixed (begin = 2*i,
 *  end = 2*i+1) and never allocated dynamically, so a stale
 *  slot's owner is always known. */
export type GpuTimestampSectionId =
  | 'fluid'
  | 'flip'
  | 'replica'
  | 'fx'
  | 'velocity'
  | 'position'
  | 'dem'
  | 'mpm';

export interface GpuTimestampSectionDef {
  id: GpuTimestampSectionId;
  /** Snapshot label (see lib/perfKit/perf-kit.ts pass timing). */
  label: string;
  beginSlot: number;
  endSlot: number;
}

export const GPU_TIMESTAMP_SECTIONS: readonly GpuTimestampSectionDef[] = [
  { id: 'fluid', label: 'webgpu.fluid', beginSlot: 0, endSlot: 1 },
  { id: 'flip', label: 'webgpu.flip', beginSlot: 2, endSlot: 3 },
  { id: 'replica', label: 'webgpu.replica', beginSlot: 4, endSlot: 5 },
  { id: 'fx', label: 'webgpu.fx', beginSlot: 6, endSlot: 7 },
  { id: 'velocity', label: 'webgpu.velocity', beginSlot: 8, endSlot: 9 },
  { id: 'position', label: 'webgpu.position', beginSlot: 10, endSlot: 11 },
  { id: 'dem', label: 'webgpu.dem', beginSlot: 12, endSlot: 13 },
  { id: 'mpm', label: 'webgpu.mpm', beginSlot: 14, endSlot: 15 },
];

const SECTION_COUNT = GPU_TIMESTAMP_SECTIONS.length;

const SLOT_COUNT = SECTION_COUNT * 2;

/** Total timestamp bytes resolved per step (16 u64 slots). */
const RESOLVE_BYTES = SLOT_COUNT * 8;

export interface GpuTimestampSectionStats {
  n: number;
  avgMs: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  /** Incrementally updated exponential moving average (alpha
   *  fixed by this module, GPU_TIMESTAMP_EMA_ALPHA). */
  emaMs: number;
  /** Readbacks that failed or were dropped for this section.
   *  A section that simply did not run in a step is absent,
   *  NOT dropped — the two stay distinguishable here. */
  dropped: number;
  /** Resolved-step counter value of the last landed sample
   *  (0 = never landed). */
  updatedFrame: number;
}

/** One landed per-section sample, in landing order. The control
 *  layer's raw-sample feed (design connection point 1) reads
 *  these through lib/perfKit/perf-kit.ts. */
export interface GpuTimestampLanding {
  /** Resolved-step counter of the step this sample came from. */
  frame: number;
  section: GpuTimestampSectionId;
  label: string;
  ms: number;
}

export interface GpuTimestampDiagState {
  /** A timer exists (device had the timestamp-query feature). */
  supported: boolean;
  /** The diag surface is armed; steps are being timed. */
  armed: boolean;
  /** Steps timed so far in this collector (legacy bracket). */
  samples: number;
  /** Duration stats over the timed steps (null until one lands).
   *  Derived: position end − velocity begin. */
  step: GpuTimestampDiagStats | null;
  /** Steps whose readback failed or was dropped (busy staging). */
  dropped: number;
  /** Per-section stats; a section appears once it has landed a
   *  sample or dropped one. */
  sections: Partial<Record<GpuTimestampSectionId, GpuTimestampSectionStats>>;
  /** Step envelope stats (last issued section's end − first
   *  issued section's begin); null until one lands. */
  envelope: GpuTimestampDiagStats | null;
  /** Resolved-step counter (monotonic; survives reset). */
  frame: number;
}

let armed = false;

let lastTimerCreated = false;

/** Resolved-step counter: incremented once per step whose
 *  resolve was actually encoded. Landing samples carry it as
 *  their frame number, so consumers can judge freshness. */
let resolvedFrame = 0;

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

/** EMA coefficient for the per-section collectors. Fixed here,
 *  on the instrumentation side, so every consumer reads the
 *  same smoothing; it is a display/calibration statistic, not
 *  a control parameter. */
export const GPU_TIMESTAMP_EMA_ALPHA = 0.2;

class GpuTimestampSectionCollector {
  private values = new Float64Array(SAMPLE_CAPACITY);

  private n = 0;

  private ema = 0;

  dropped = 0;

  updatedFrame = 0;

  push(ms: number, frame: number): void {
    this.ema = this.n === 0 ? ms : this.ema + GPU_TIMESTAMP_EMA_ALPHA * (ms - this.ema);
    this.updatedFrame = frame;
    if (this.n < SAMPLE_CAPACITY) this.values[this.n++] = ms;
  }

  reset(): void {
    this.n = 0;
    this.ema = 0;
    this.dropped = 0;
    this.updatedFrame = 0;
  }

  stats(): GpuTimestampSectionStats {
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

  get count(): number {
    return this.n;
  }
}

const collector = new GpuTimestampCollector();

const envelopeCollector = new GpuTimestampCollector();

const sectionCollectors = GPU_TIMESTAMP_SECTIONS.map(() => new GpuTimestampSectionCollector());

const LANDING_CAPACITY = 1 << 11;

const landings: GpuTimestampLanding[] = [];

function pushLanding(landing: GpuTimestampLanding): void {
  landings.push(landing);
  if (landings.length > LANDING_CAPACITY) landings.splice(0, landings.length - LANDING_CAPACITY);
}

/** Landed per-section samples, oldest first. */
export function getGpuTimestampLandings(): readonly GpuTimestampLanding[] {
  return landings.slice();
}

interface StagingSlot {
  buffer: GPUBuffer;
  /** A resolve has been encoded into this slot and its map has
   *  not completed yet. */
  pending: boolean;
  /** A mapAsync for this slot is currently in flight. */
  polling: boolean;
  /** Bitmask (over section indices) of the sections that were
   *  fully issued for the step this slot carries. */
  mask: number;
  /** Resolved-step counter value of that step. */
  frame: number;
}

const STAGING_RING = 3;

/**
 * Per-device step timer. Owns one query set (16 slots), one
 * resolve buffer and a ring of staging buffers. A section is
 * timed by handing `sectionWrites` (single-pass sections) or
 * the `sectionBeginWrites` / `sectionEndWrites` pair (sections
 * spanning several passes: the writes go on the first and last
 * pass only) to the passes of one step, then calling
 * `resolveInto` on the same encoder before submit and `poll()`
 * after it. A section whose passes never ran in a step is
 * simply absent from that step — its slots keep stale values,
 * which the issued-mask recorded at resolve time excludes.
 * If one side of a section was issued without the other (a
 * wiring bug), the section is counted as dropped rather than
 * read from a half-written pair.
 */
export class GpuStepTimer {
  private querySet: GPUQuerySet;

  private resolveBuf: GPUBuffer;

  private staging: StagingSlot[];

  private nextStaging = 0;

  private beginIssued = new Array<boolean>(SECTION_COUNT).fill(false);

  private endIssued = new Array<boolean>(SECTION_COUNT).fill(false);

  constructor(device: GPUDevice) {
    this.querySet = device.createQuerySet({ type: 'timestamp', count: SLOT_COUNT });
    this.resolveBuf = device.createBuffer({
      size: RESOLVE_BYTES,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    this.staging = [];
    for (let i = 0; i < STAGING_RING; i++) {
      this.staging.push({
        buffer: device.createBuffer({
          size: RESOLVE_BYTES,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        }),
        pending: false,
        polling: false,
        mask: 0,
        frame: 0,
      });
    }
  }

  private sectionIndex(section: GpuTimestampSectionId): number {
    return GPU_TIMESTAMP_SECTIONS.findIndex((s) => s.id === section);
  }

  /** timestampWrites carrying both edges of a single-pass
   *  section. */
  sectionWrites(section: GpuTimestampSectionId): GPUComputePassTimestampWrites {
    const i = this.sectionIndex(section);
    const def = GPU_TIMESTAMP_SECTIONS[i];
    this.beginIssued[i] = true;
    this.endIssued[i] = true;
    return {
      querySet: this.querySet,
      beginningOfPassWriteIndex: def.beginSlot,
      endOfPassWriteIndex: def.endSlot,
    };
  }

  /** timestampWrites for the first pass of a multi-pass
   *  section. */
  sectionBeginWrites(section: GpuTimestampSectionId): GPUComputePassTimestampWrites {
    const i = this.sectionIndex(section);
    this.beginIssued[i] = true;
    return { querySet: this.querySet, beginningOfPassWriteIndex: GPU_TIMESTAMP_SECTIONS[i].beginSlot };
  }

  /** timestampWrites for the last pass of a multi-pass
   *  section. */
  sectionEndWrites(section: GpuTimestampSectionId): GPUComputePassTimestampWrites {
    const i = this.sectionIndex(section);
    this.endIssued[i] = true;
    return { querySet: this.querySet, endOfPassWriteIndex: GPU_TIMESTAMP_SECTIONS[i].endSlot };
  }

  /** timestampWrites for the first measured pass of a step.
   *  Kept for the pre-GPUTIMER-01 call shape: the velocity
   *  section's begin slot is the legacy bracket's begin. */
  beginWrites(): GPUComputePassTimestampWrites {
    return this.sectionBeginWrites('velocity');
  }

  /** timestampWrites for the last measured pass of a step.
   *  Kept for the pre-GPUTIMER-01 call shape: the position
   *  section's end slot is the legacy bracket's end. */
  endWrites(): GPUComputePassTimestampWrites {
    return this.sectionEndWrites('position');
  }

  /** Encode the resolve + staging copy. Call before submit.
   *  Returns true when a resolve was encoded. */
  resolveInto(encoder: GPUCommandEncoder): boolean {
    let mask = 0;
    for (let i = 0; i < SECTION_COUNT; i++) {
      if (this.beginIssued[i] && this.endIssued[i]) {
        mask |= (1 << i);
      } else if (this.beginIssued[i] !== this.endIssued[i]) {
        // Half-issued: never read a half-written pair. Counted
        // as dropped so the wiring bug stays visible.
        sectionCollectors[i].dropped += 1;
      }
      this.beginIssued[i] = false;
      this.endIssued[i] = false;
    }
    if (!mask) return false;
    let slot: StagingSlot | null = null;
    for (let k = 0; k < STAGING_RING; k++) {
      const cand = this.staging[(this.nextStaging + k) % STAGING_RING];
      if (!cand.pending) { slot = cand; break; }
    }
    if (!slot) {
      // The whole ring is still mapping: this step's timing is
      // dropped, counted globally and per issued section.
      collector.dropped += 1;
      for (let i = 0; i < SECTION_COUNT; i++) {
        if (mask & (1 << i)) sectionCollectors[i].dropped += 1;
      }
      return false;
    }
    this.nextStaging = (this.staging.indexOf(slot) + 1) % STAGING_RING;
    encoder.resolveQuerySet(this.querySet, 0, SLOT_COUNT, this.resolveBuf, 0);
    encoder.copyBufferToBuffer(this.resolveBuf, 0, slot.buffer, 0, RESOLVE_BYTES);
    slot.pending = true;
    slot.mask = mask;
    slot.frame = ++resolvedFrame;
    return true;
  }

  /** Async readback; fire-and-forget after submit. Starts a
   *  map for every staging slot whose resolve has landed and
   *  is not already being read. */
  poll(): void {
    for (const slot of this.staging) {
      if (!slot.pending || slot.polling) continue;
      slot.polling = true;
      const staging = slot.buffer;
      staging.mapAsync(GPUMapMode.READ).then(() => {
        try {
          const times = new BigUint64Array(staging.getMappedRange().slice(0));
          if (times.length >= SLOT_COUNT) {
            this.consume(slot, times);
          } else {
            this.dropStep(slot);
          }
        } catch {
          this.dropStep(slot);
        } finally {
          try { staging.unmap(); } catch { /* already unmapped */ }
          slot.pending = false;
          slot.polling = false;
        }
      }).catch(() => {
        slot.pending = false;
        slot.polling = false;
      });
    }
  }

  private dropStep(slot: StagingSlot): void {
    collector.dropped += 1;
    for (let i = 0; i < SECTION_COUNT; i++) {
      if (slot.mask & (1 << i)) sectionCollectors[i].dropped += 1;
    }
  }

  private consume(slot: StagingSlot, times: BigUint64Array): void {
    const deltaMs = (beginSlot: number, endSlot: number): number | null => {
      const d = times[endSlot] - times[beginSlot];
      // A negative or absurd delta means the pair was not
      // written this step (quantised / recycled slots); drop
      // it instead of recording a phantom duration.
      if (d < 0n || d >= 1_000_000_000n) return null;
      return Number(d) / 1e6;
    };
    let first = -1;
    let last = -1;
    for (let i = 0; i < SECTION_COUNT; i++) {
      if (!(slot.mask & (1 << i))) continue;
      if (first < 0) first = i;
      last = i;
      const def = GPU_TIMESTAMP_SECTIONS[i];
      const ms = deltaMs(def.beginSlot, def.endSlot);
      if (ms === null) {
        sectionCollectors[i].dropped += 1;
      } else {
        sectionCollectors[i].push(ms, slot.frame);
        pushLanding({ frame: slot.frame, section: def.id, label: def.label, ms });
      }
    }
    // Legacy bracket, derived from the section slots: the
    // position section's end minus the velocity section's
    // begin — the same two write points the two-slot timer
    // used, so the value is continuous with pre-GPUTIMER-01
    // measurements (within platform quantisation).
    const vel = this.sectionIndex('velocity');
    const pos = this.sectionIndex('position');
    if ((slot.mask & (1 << vel)) && (slot.mask & (1 << pos))) {
      const ms = deltaMs(
        GPU_TIMESTAMP_SECTIONS[vel].beginSlot,
        GPU_TIMESTAMP_SECTIONS[pos].endSlot,
      );
      if (ms === null) collector.dropped += 1;
      else collector.push(ms);
    }
    // Envelope: first issued section's begin to last issued
    // section's end. The difference between this and the sum
    // of the sections is the inter-section gap (copies and
    // clears between passes), kept observable on purpose.
    if (first >= 0 && last > first) {
      const ms = deltaMs(
        GPU_TIMESTAMP_SECTIONS[first].beginSlot,
        GPU_TIMESTAMP_SECTIONS[last].endSlot,
      );
      if (ms !== null) envelopeCollector.push(ms);
    } else if (first >= 0 && last === first) {
      const def = GPU_TIMESTAMP_SECTIONS[first];
      const ms = deltaMs(def.beginSlot, def.endSlot);
      if (ms !== null) envelopeCollector.push(ms);
    }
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
  const sections: Partial<Record<GpuTimestampSectionId, GpuTimestampSectionStats>> = {};
  for (let i = 0; i < SECTION_COUNT; i++) {
    const c = sectionCollectors[i];
    if (c.count > 0 || c.dropped > 0) sections[GPU_TIMESTAMP_SECTIONS[i].id] = c.stats();
  }
  return {
    supported: lastTimerCreated,
    armed,
    samples: collector.count,
    step: collector.stats(),
    dropped: collector.dropped,
    sections,
    envelope: envelopeCollector.stats(),
    frame: resolvedFrame,
  };
}

export function resetGpuTimestampDiag(): void {
  collector.reset();
  envelopeCollector.reset();
  for (const c of sectionCollectors) c.reset();
  landings.length = 0;
}

/** Note by initWebGPUCompute so the diag state can report support. */
export function noteGpuStepTimerCreated(created: boolean): void {
  lastTimerCreated = created;
}
