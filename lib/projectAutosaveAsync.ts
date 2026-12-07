// Async autosave support (GS-07 write-cost defect, stage 6):
// the synchronous autosave flush used to run the full project
// rebuild (normalizeConfig over every library preset plus the
// manifest) and a ~34MB JSON.stringify in one main-thread task,
// blocking for ~1.1s on the frame machine and repeating every
// max-wait cycle while edits continued during playback.
//
// This module holds the framework-free pieces of the fix:
// - a chunk budget + yield primitive so long computations run
//   in short slices with the main thread yielded between them
//   (stage 7: the budget also bounds any single
//   yield-continuation segment with a real timer pause, so a
//   run can no longer starve the timer task queue — see
//   createChunkBudget; stage 8: the budgets are split by
//   path, the pausing budget serving the save path only and
//   a yield-only budget serving computations that also run
//   on the load path — see createYieldOnlyChunkBudget),
// - a chunked JSON serializer that produces byte-identical
//   output to JSON.stringify for plain JSON-shaped data,
// - a single-flight scheduler that coalesces save requests,
//   always saves the latest input, discards a result that a
//   newer request or a synchronous flush has superseded, and
//   never lets two saves write out of order.
//
// The chunked builders live next to their synchronous twins
// (buildProjectDataAsync in projectStateStorage.ts,
// buildProjectManifestAsync in projectStateManifestBuild.ts)
// and are pinned to identical output by
// scripts/autosave-async.test.mjs.

export type ChunkBudget = {
  /** Yield to the main thread if the current slice has run
   *  longer than the budget; call between work units. */
  maybeYield: () => Promise<void>;
};

// Stage 7 (GS-07 write-cost defect, column 63): stage 6
// removed the single long task, but a run made only of
// scheduler.yield() continuations still starved the timer
// task queue for the run's whole length (~0.6s in the
// rehearsal measurements): the browser resumes yield
// continuations at the highest priority and never selects
// timer tasks while a continuation is pending, so the 24fps
// media sampler's setInterval did not fire at all during a
// run and its flow-completion intervals grew a run-length
// hole on every max-wait cycle. The budget therefore bounds
// any single yield-continuation segment: once the segment
// reaches the cap, the next yield is a real timer pause,
// during which no continuation is pending and the browser
// must service the timer queue — a timer that came due
// during the segment (the sampler's interval) has the
// earliest deadline and fires. The worst-case timer
// delivery gap becomes segment cap + pause (~50ms with the
// defaults), far below the 300ms the column-63 premise
// window allows. The save itself is unchanged: same
// triggers, same latest-state coalescing, byte-identical
// output; a run just takes the pauses as extra wall time.
// Stage 8 narrows where this pausing budget applies: it
// serves the save path only (see createYieldOnlyChunkBudget).
export const AUTOSAVE_SEGMENT_CAP_MS = 40;
export const AUTOSAVE_TIMER_PAUSE_MS = 10;

export function createChunkBudget(
  budgetMs = 8,
  segmentCapMs = AUTOSAVE_SEGMENT_CAP_MS,
  timerPauseMs = AUTOSAVE_TIMER_PAUSE_MS,
): ChunkBudget {
  let sliceStart = performance.now();
  let segmentStart = sliceStart;
  return {
    async maybeYield() {
      const now = performance.now();
      if (now - sliceStart >= budgetMs) {
        if (now - segmentStart >= segmentCapMs) {
          await pauseViaTimerQueue(timerPauseMs);
          segmentStart = performance.now();
        } else {
          await yieldToMainThread();
        }
        sliceStart = performance.now();
      }
    },
  };
}

function pauseViaTimerQueue(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function yieldToMainThread(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler && typeof scheduler.yield === 'function') {
    return scheduler.yield();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

// Stage 8 (GS-07 write-cost defect, column-63 bisection):
// the stage-7 pauses were designed for the save run, but
// the budget was shared — buildProjectDataAsync created one
// pausing budget and handed it to buildProjectManifestAsync,
// so the pauses also landed inside the manifest build. The
// manifest build is not save-only work: the same builder
// runs on the load path, and the bisection isolated the
// premise window's cadence change to exactly this sharing
// (state 13 vs state 12: the intervals turned uniformly
// ~2.5x longer once the pauses reached the manifest build,
// the opposite sign and a different magnitude from the
// pauses' intended effect of bounding the save run's own
// sampler holes). The split: the pausing budget stays where
// the pauses are the point — the save path's own loops (the
// preset normalization in buildProjectDataAsync and the
// chunked serializer, whose runs are what shares the main
// thread with the media sampler) — and the manifest build
// is handed this yield-only budget instead. It still yields
// in short slices, so the build never forms one long task,
// but it never inserts a real timer pause, so it cannot
// impose the save run's cadence on the load path. The two
// budgets are separate objects with separate clocks, and
// neither changes any output: the builders' results are
// pinned to deep equality with the synchronous builders by
// scripts/autosave-async.test.mjs.
export function createYieldOnlyChunkBudget(budgetMs = 8): ChunkBudget {
  let sliceStart = performance.now();
  return {
    async maybeYield() {
      const now = performance.now();
      if (now - sliceStart >= budgetMs) {
        await yieldToMainThread();
        sliceStart = performance.now();
      }
    },
  };
}

/**
 * Chunked JSON.stringify: produces exactly the string
 * JSON.stringify(value) produces for plain JSON-shaped data
 * (objects, arrays, strings, numbers, booleans, null), while
 * yielding between subtrees so no single task runs long.
 * Mirrors the platform semantics: undefined / function /
 * symbol values are omitted from objects and become null in
 * arrays, NaN / Infinity become null, toJSON is honored, and
 * circular structures and BigInt values throw a TypeError.
 */
export async function stringifyJsonChunked(value: unknown, budget: ChunkBudget = createChunkBudget()): Promise<string> {
  const parts: string[] = [];
  let current = '';
  const flushCurrent = () => {
    if (current.length > 0) {
      parts.push(current);
      current = '';
    }
  };
  const append = (text: string) => {
    current += text;
    if (current.length >= 1_000_000) flushCurrent();
  };
  const ancestors = new Set<object>();

  const writeValue = async (val: unknown): Promise<void> => {
    if (val === null) {
      append('null');
      return;
    }
    switch (typeof val) {
      case 'string':
      case 'number':
      case 'boolean':
        append(JSON.stringify(val));
        return;
      case 'bigint':
        throw new TypeError('Do not know how to serialize a BigInt');
      case 'undefined':
      case 'function':
      case 'symbol':
        append('null');
        return;
      case 'object':
        break;
      default:
        append('null');
        return;
    }
    const obj = val as Record<string, unknown>;
    if (typeof (obj as { toJSON?: unknown }).toJSON === 'function') {
      await writeValue((obj as { toJSON: () => unknown }).toJSON());
      return;
    }
    if (ancestors.has(obj)) {
      throw new TypeError('Converting circular structure to JSON');
    }
    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        append('[');
        for (let i = 0; i < obj.length; i++) {
          if (i > 0) append(',');
          await budget.maybeYield();
          const item: unknown = obj[i];
          if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
            append('null');
          } else {
            await writeValue(item);
          }
        }
        append(']');
      } else {
        append('{');
        let first = true;
        for (const key of Object.keys(obj)) {
          const item: unknown = obj[key];
          if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
            continue;
          }
          if (!first) append(',');
          first = false;
          append(JSON.stringify(key));
          append(':');
          await budget.maybeYield();
          await writeValue(item);
        }
        append('}');
      }
    } finally {
      ancestors.delete(obj);
    }
  };

  await writeValue(value);
  flushCurrent();
  return parts.join('');
}

export type AutosaveSchedulerDeps<TInput, TData> = {
  build: (input: TInput) => Promise<TData>;
  serialize: (data: TData) => Promise<string>;
  save: (data: TData, serialized: string) => void;
  /** Consulted at write time (e.g. false in public mode). */
  isEnabled: () => boolean;
  onError?: (error: unknown) => void;
};

/**
 * Single-flight autosave scheduler. request() records the
 * latest input and starts a run if none is in flight. A run
 * builds and serializes its input in chunks; if a newer
 * request arrived meanwhile, the stale result is discarded
 * and the loop continues with the latest input, so writes
 * always land in request order and the tail of an edit burst
 * is never lost. invalidate() marks that a synchronous flush
 * has already written the latest state, so an in-flight
 * result must not overwrite it.
 */
export class AutosaveScheduler<TInput, TData> {
  private deps: AutosaveSchedulerDeps<TInput, TData>;
  private pendingInput: TInput | null = null;
  private hasPending = false;
  private generation = 0;
  private epoch = 0;
  private running = false;

  constructor(deps: AutosaveSchedulerDeps<TInput, TData>) {
    this.deps = deps;
  }

  request(input: TInput): void {
    this.pendingInput = input;
    this.hasPending = true;
    this.generation += 1;
    if (!this.running) {
      void this.run();
    }
  }

  invalidate(): void {
    this.epoch += 1;
  }

  /** A synchronous flush is taking over: drop any queued
   *  input and make any in-flight result unwritable, so the
   *  synchronous write of the latest state is never followed
   *  by an older async write. */
  supersede(): void {
    this.epoch += 1;
    this.pendingInput = null;
    this.hasPending = false;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get hasPendingInput(): boolean {
    return this.hasPending;
  }

  private async run(): Promise<void> {
    this.running = true;
    try {
      while (this.hasPending) {
        const input = this.pendingInput as TInput;
        this.pendingInput = null;
        this.hasPending = false;
        const generationAtStart = this.generation;
        const epochAtStart = this.epoch;
        try {
          const data = await this.deps.build(input);
          const serialized = await this.deps.serialize(data);
          if (generationAtStart !== this.generation) continue;
          if (epochAtStart !== this.epoch) continue;
          if (!this.deps.isEnabled()) continue;
          this.deps.save(data, serialized);
        } catch (error) {
          if (this.deps.onError) {
            this.deps.onError(error);
          } else {
            console.warn('Async autosave failed; the next flush retries with the latest state:', error);
          }
        }
      }
    } finally {
      this.running = false;
    }
  }
}
