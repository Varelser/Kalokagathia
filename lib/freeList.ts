/**
 * freeList.ts — Ki-2 GPU free list / alive list semantics (CPU twin, isolated).
 *
 * Built WITHOUT touching the product tree. It pins down, in executable
 * form, the semantics that the WGSL free list proposed for Ki-2
 * (foundation-closing/lane2-coupling-pipeline.md, Ki-2 §2) must
 * satisfy, before any shader is written:
 *
 *   - The allocation ORDER is the product spawn allocator's fixed
 *     reuse order (lib/gpgpuSpawnAllocator.ts, planSpawnAllocation):
 *     parked (free) slots first, ascending gate value, ties by
 *     index. This twin's free list is a priority heap keyed by
 *     exactly (gateValue, index), so spawn() pops the same slot
 *     planSpawnAllocation would list first.
 *   - Exhaustion follows the allocator's "steal the oldest" rule,
 *     but ONLY through the explicit spawnOrStealOldest(): plain
 *     spawn() returns null on a full pool, because on the GPU a
 *     silent steal would be a policy decision taken inside a
 *     shader; the twin makes the caller ask for it.
 *   - Handles are GENERATIONAL: a handle is { index, generation }.
 *     Freeing a slot bumps its generation, so a handle captured
 *     before the free can never validate again — not even after
 *     the slot is reallocated to a new particle. despawn() of a
 *     stale handle is a rejected no-op (returns false), never a
 *     double free of the new occupant.
 *   - The alive list is kept compact at all times (swap-remove on
 *     despawn). compact() re-orders it into the canonical scan
 *     order (ascending slot index) — the order a GPU stream
 *     compaction (prefix scan over the alive flags) produces —
 *     and never changes the alive SET.
 *   - Indirect dispatch arguments are derived, never stored:
 *     dispatch = [ceil(aliveCount / workgroupSize), 1, 1], with
 *     aliveCount = 0 giving 0 workgroups (a WebGPU no-op).
 *
 * Ki-10 connection: ParticleSleepManager.collectAwakeIndices()
 * yields a compact awake index list; syncAliveSet() below is the
 * adapter that makes this pool's alive set equal to such a list
 * (awake particles hold slots, sleeping / dead ones do not), and
 * aliveCount then feeds indirectDispatchArgs() — the chain the
 * Ki-10 README anticipates ("awake 数がそのままディスパッチ数の
 * 根拠になる").
 *
 * Determinism: no Math.random, no wall clock. Identical operation
 * sequences on identical configurations produce identical handle
 * sequences and identical compacted alive lists.
 *
 * Storage mirrors WGSL buffers: generations in a Uint32Array,
 * alive flags in a Uint8Array, the alive list in an Int32Array
 * with a position index — the same shapes a storage-buffer
 * implementation would carry (see README for what changes and
 * what does not when this becomes WGSL).
 */

export interface SlotHandle {
  /** Pool slot index, 0 .. capacity-1. */
  index: number;
  /** Generation of the slot at allocation time. */
  generation: number;
}

export interface FreeListConfig {
  /** Gate value per slot (spawn allocator's gateValue). Defaults
   *  to the index itself (gate order = index order). */
  gateValues?: ArrayLike<number>;
  /** Workgroup size for indirect dispatch args. Default 64,
   *  matching the product passes' ceil(N / 64). */
  workgroupSize?: number;
}

const DEFAULT_WORKGROUP_SIZE = 64;

export class GpuFreeList {
  readonly capacity: number;
  readonly workgroupSize: number;
  /** Gate value per slot (allocation priority key, part 1). */
  readonly gateValues: Float64Array;
  /** Current generation per slot; bumped on every free. */
  readonly generations: Uint32Array;
  /** 1 = alive (allocated), 0 = free (parked). */
  readonly alive: Uint8Array;
  /** Birth sequence per slot (monotonic spawn counter at
   *  allocation). The oldest alive slot has the smallest value;
   *  used only by spawnOrStealOldest. */
  readonly birthSeq: Float64Array;

  private aliveListBuf: Int32Array;
  private posInAlive: Int32Array;
  private aliveLen: number;
  private seqCounter: number;
  /** Free-slot priority heap of slot indices, keyed by
   *  (gateValue asc, index asc). heapPos gives O(log n) removal
   *  of an arbitrary slot (needed by allocateSpecific). */
  private heap: Int32Array;
  private heapPos: Int32Array;
  private heapLen: number;

  /** Cumulative counters (diagnostics / tests). */
  totalSpawns: number;
  totalDespawns: number;
  totalSteals: number;
  totalStaleRejections: number;

  constructor(capacity: number, config?: FreeListConfig) {
    if (!Number.isInteger(capacity) || capacity < 0) {
      throw new Error(`invalid capacity: ${capacity}`);
    }
    this.capacity = capacity;
    const wg = config?.workgroupSize ?? DEFAULT_WORKGROUP_SIZE;
    if (!Number.isInteger(wg) || wg <= 0) throw new Error(`invalid workgroupSize: ${wg}`);
    this.workgroupSize = wg;
    this.gateValues = new Float64Array(capacity);
    for (let i = 0; i < capacity; i++) {
      const g = config?.gateValues && i < config.gateValues.length ? config.gateValues[i] : i;
      this.gateValues[i] = Number.isFinite(g) ? g : i;
    }
    this.generations = new Uint32Array(capacity);
    this.alive = new Uint8Array(capacity);
    this.birthSeq = new Float64Array(capacity).fill(-1);
    this.aliveListBuf = new Int32Array(capacity);
    this.posInAlive = new Int32Array(capacity).fill(-1);
    this.aliveLen = 0;
    this.seqCounter = 0;
    this.heap = new Int32Array(capacity);
    this.heapPos = new Int32Array(capacity);
    this.heapLen = capacity;
    for (let i = 0; i < capacity; i++) {
      this.heap[i] = i;
      this.heapPos[i] = i;
    }
    // Heapify under the (gateValue, index) order.
    for (let i = (capacity >> 1) - 1; i >= 0; i--) this.siftDown(i);
    this.totalSpawns = 0;
    this.totalDespawns = 0;
    this.totalSteals = 0;
    this.totalStaleRejections = 0;
  }

  // ── Queries ─────────────────────────────────────────────────

  get aliveCount(): number {
    return this.aliveLen;
  }

  get freeCount(): number {
    return this.heapLen;
  }

  /** A handle is valid iff it names an in-range slot that is
   *  currently alive AND still at the handle's generation. */
  isValid(handle: SlotHandle | null | undefined): boolean {
    if (!handle) return false;
    const { index, generation } = handle;
    if (!Number.isInteger(index) || index < 0 || index >= this.capacity) return false;
    if (!Number.isInteger(generation) || generation < 0) return false;
    return this.alive[index] === 1 && this.generations[index] === generation;
  }

  isAliveIndex(index: number): boolean {
    return Number.isInteger(index) && index >= 0 && index < this.capacity && this.alive[index] === 1;
  }

  /** The current handle for an alive slot (e.g. after a steal or
   *  a sync), or null when the slot is free / out of range. */
  handleForIndex(index: number): SlotHandle | null {
    if (!this.isAliveIndex(index)) return null;
    return { index, generation: this.generations[index] };
  }

  /** The compact alive list (internal buffer; only the first
   *  aliveCount entries are valid). Order is allocation order
   *  with swap-remove holes filled, until compact() imposes the
   *  canonical ascending-index scan order. */
  collectAliveIndices(): Int32Array {
    return this.aliveListBuf;
  }

  /** Sorted copy of the alive set — the comparison currency for
   *  tests and snapshots. */
  aliveSetSorted(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.capacity; i++) if (this.alive[i] === 1) out.push(i);
    return out;
  }

  // ── Spawn / despawn ─────────────────────────────────────────

  /**
   * Allocate one slot in the fixed reuse order (free slots by
   * ascending gate value, ties by index — planSpawnAllocation's
   * parked tier). Returns null when the pool is full; stealing
   * is never implicit.
   */
  spawn(): SlotHandle | null {
    if (this.heapLen === 0) return null;
    const index = this.heapPop();
    return this.occupy(index);
  }

  /**
   * Allocate up to `demand` slots, in the fixed reuse order.
   * Demand is clamped to the free supply (the allocator's
   * truncation rule); the returned handles are in allocation
   * order and are all distinct and alive.
   */
  spawnBatch(demand: number): SlotHandle[] {
    const want = Math.max(0, Math.min(this.heapLen, Math.floor(Number.isFinite(demand) ? demand : 0)));
    const out: SlotHandle[] = [];
    for (let k = 0; k < want; k++) {
      const h = this.spawn();
      if (h) out.push(h);
    }
    return out;
  }

  /**
   * Allocate, stealing the OLDEST alive slot when the pool is
   * full (planSpawnAllocation's exhaustion tier: live slots by
   * descending age = ascending birth sequence, ties by index).
   * The victim's old handle is invalidated by the generation
   * bump before the slot is re-occupied. Returns null only for
   * a zero-capacity pool.
   */
  spawnOrStealOldest(): SlotHandle | null {
    const direct = this.spawn();
    if (direct) return direct;
    if (this.aliveLen === 0) return null;
    let victim = -1;
    let victimSeq = Infinity;
    for (let i = 0; i < this.capacity; i++) {
      if (this.alive[i] !== 1) continue;
      const s = this.birthSeq[i];
      if (s < victimSeq || (s === victimSeq && (victim === -1 || i < victim))) {
        victim = i;
        victimSeq = s;
      }
    }
    if (victim === -1) return null;
    this.release(victim, /* pushToFree */ false);
    this.totalSteals++;
    return this.occupy(victim);
  }

  /**
   * Free the slot named by a generational handle. A stale
   * handle (generation mismatch, already free, out of range) is
   * REJECTED: returns false and changes nothing — in particular
   * it never frees the slot's current occupant.
   */
  despawn(handle: SlotHandle | null | undefined): boolean {
    if (!this.isValid(handle)) {
      this.totalStaleRejections++;
      return false;
    }
    this.release(handle!.index, /* pushToFree */ true);
    this.totalDespawns++;
    return true;
  }

  // ── Compaction ──────────────────────────────────────────────

  /**
   * Stream compaction, CPU form: rewrite the alive list in the
   * canonical scan order (ascending slot index — the order a
   * prefix-scan compaction over the alive flags emits). The
   * alive set, generations and handles are untouched, so every
   * live handle stays valid across a compaction. Idempotent.
   * Returns the alive count.
   */
  compact(): number {
    let w = 0;
    for (let i = 0; i < this.capacity; i++) {
      if (this.alive[i] === 1) {
        this.aliveListBuf[w] = i;
        this.posInAlive[i] = w;
        w++;
      }
    }
    // Defensive consistency: the scan count must equal the
    // maintained count. A mismatch would mean a bug in
    // occupy/release, and tests assert this never fires.
    if (w !== this.aliveLen) {
      throw new Error(`compaction count mismatch: scan=${w} maintained=${this.aliveLen}`);
    }
    return w;
  }

  // ── Indirect dispatch ───────────────────────────────────────

  /**
   * Indirect dispatch arguments for a pass that processes the
   * alive list with this list's workgroup size:
   * [ceil(aliveCount / workgroupSize), 1, 1]. An empty alive
   * list yields 0 workgroups in x (a WebGPU no-op dispatch),
   * which is exactly the "do no work for a dead pool" case the
   * CPU passes currently cannot express with ceil(N / 64) over
   * the fixed pool size.
   */
  indirectDispatchArgs(workgroupSize?: number): [number, number, number] {
    const wg = workgroupSize ?? this.workgroupSize;
    if (!Number.isInteger(wg) || wg <= 0) throw new Error(`invalid workgroupSize: ${wg}`);
    return [Math.ceil(this.aliveLen / wg), 1, 1];
  }

  /** The args as the u32x3 buffer dispatchWorkgroupsIndirect
   *  reads. A fresh array per call (the twin's stand-in for a
   *  mapped buffer write). */
  indirectDispatchBuffer(workgroupSize?: number): Uint32Array {
    return new Uint32Array(this.indirectDispatchArgs(workgroupSize));
  }

  // ── Ki-10 adapter ───────────────────────────────────────────

  /**
   * Make the alive set equal to the supplied index list (e.g. a
   * ParticleSleepManager awake list: the first `count` entries
   * of collectAwakeIndices()). Slots alive but absent are freed
   * (generation bumped); slots in the list but free are occupied
   * in the list's order, receiving fresh handles. Duplicate or
   * out-of-range entries are ignored. Returns what changed.
   */
  syncAliveSet(
    indices: ArrayLike<number>,
    count?: number,
  ): { spawned: SlotHandle[]; despawned: number[] } {
    const n = count === undefined ? indices.length : Math.min(count, indices.length);
    const wanted = new Set<number>();
    for (let k = 0; k < n; k++) {
      const i = indices[k];
      if (Number.isInteger(i) && i >= 0 && i < this.capacity) wanted.add(i);
    }
    const despawned: number[] = [];
    for (let i = 0; i < this.capacity; i++) {
      if (this.alive[i] === 1 && !wanted.has(i)) {
        this.release(i, /* pushToFree */ true);
        this.totalDespawns++;
        despawned.push(i);
      }
    }
    const spawned: SlotHandle[] = [];
    for (let k = 0; k < n; k++) {
      const i = indices[k];
      if (!Number.isInteger(i) || i < 0 || i >= this.capacity) continue;
      if (this.alive[i] === 1) continue;
      this.heapRemove(i);
      spawned.push(this.occupy(i));
    }
    return { spawned, despawned };
  }

  // ── Snapshot (determinism checks / bake) ────────────────────

  snapshot(): { generations: Uint32Array; alive: Uint8Array } {
    return { generations: new Uint32Array(this.generations), alive: new Uint8Array(this.alive) };
  }

  // ── Internals ───────────────────────────────────────────────

  /** Mark a free slot alive and issue its handle. The slot must
   *  already be out of the free heap. */
  private occupy(index: number): SlotHandle {
    this.alive[index] = 1;
    this.birthSeq[index] = this.seqCounter++;
    this.posInAlive[index] = this.aliveLen;
    this.aliveListBuf[this.aliveLen] = index;
    this.aliveLen++;
    this.totalSpawns++;
    return { index, generation: this.generations[index] };
  }

  /** Mark an alive slot free and bump its generation (this bump
   *  is what retires every outstanding handle for the slot). */
  private release(index: number, pushToFree: boolean): void {
    this.alive[index] = 0;
    this.generations[index] = (this.generations[index] + 1) >>> 0;
    this.birthSeq[index] = -1;
    const pos = this.posInAlive[index];
    if (pos >= 0) {
      const last = this.aliveListBuf[this.aliveLen - 1];
      this.aliveListBuf[pos] = last;
      this.posInAlive[last] = pos;
      this.posInAlive[index] = -1;
      this.aliveLen--;
    }
    if (pushToFree) this.heapPush(index);
  }

  private heapLess(a: number, b: number): boolean {
    const ga = this.gateValues[a];
    const gb = this.gateValues[b];
    if (ga !== gb) return ga < gb;
    return a < b;
  }

  private heapSwap(i: number, j: number): void {
    const a = this.heap[i];
    const b = this.heap[j];
    this.heap[i] = b;
    this.heap[j] = a;
    this.heapPos[a] = j;
    this.heapPos[b] = i;
  }

  private siftUp(i: number): void {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.heapLess(this.heap[i], this.heap[parent])) break;
      this.heapSwap(i, parent);
      i = parent;
    }
  }

  private siftDown(i: number): void {
    for (;;) {
      const left = 2 * i + 1;
      const right = left + 1;
      let smallest = i;
      if (left < this.heapLen && this.heapLess(this.heap[left], this.heap[smallest])) smallest = left;
      if (right < this.heapLen && this.heapLess(this.heap[right], this.heap[smallest])) smallest = right;
      if (smallest === i) break;
      this.heapSwap(i, smallest);
      i = smallest;
    }
  }

  private heapPush(index: number): void {
    const pos = this.heapLen++;
    this.heap[pos] = index;
    this.heapPos[index] = pos;
    this.siftUp(pos);
  }

  private heapPop(): number {
    const top = this.heap[0];
    this.heapRemoveAt(0);
    return top;
  }

  private heapRemove(index: number): void {
    const pos = this.heapPos[index];
    if (pos < 0 || pos >= this.heapLen || this.heap[pos] !== index) {
      throw new Error(`free heap does not contain slot ${index}`);
    }
    this.heapRemoveAt(pos);
  }

  private heapRemoveAt(pos: number): void {
    const removed = this.heap[pos];
    this.heapLen--;
    const last = this.heap[this.heapLen];
    this.heapPos[removed] = -1;
    if (pos !== this.heapLen) {
      this.heap[pos] = last;
      this.heapPos[last] = pos;
      // The moved element may need to go either way.
      if (pos > 0 && this.heapLess(this.heap[pos], this.heap[(pos - 1) >> 1])) this.siftUp(pos);
      else this.siftDown(pos);
    }
  }
}

/**
 * The plan-order reference: the parked tier of the product's
 * planSpawnAllocation, restated for tests — free slots sorted
 * by (gateValue asc, index asc). spawnBatch's allocation order
 * must equal the first `demand` entries of this list.
 */
export function parkedTierOrder(gateValues: ArrayLike<number>): number[] {
  const idx: number[] = [];
  for (let i = 0; i < gateValues.length; i++) idx.push(i);
  idx.sort((a, b) => (gateValues[a] - gateValues[b]) || (a - b));
  return idx;
}

/** Deterministic PRNG for tests (mulberry32). Exported so test
 *  files and future twins share the exact stream. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
