import {
  rejectSplatTraining,
  sha256Hex,
  splatTrainingHandoverFiles,
  verifySplatTrainingBundle,
  type SplatTrainingBundle,
  type SplatTrainingFileRecord,
  type SplatTrainingHandoverFile,
  type SplatTrainingImage,
  type SplatTrainingRejection,
} from './splatTrainingBundle';

/**
 * Splat training launch contract (U7-3 S7): starting the
 * external process, detecting its end, and what is kept when
 * it does not end well.
 *
 * - Complete means BOTH the completion signal and the result
 *   file. Either one alone is still waiting.
 * - A failure comes back with its reason. No answer within
 *   the wait limit is an interruption.
 * - The run record is not an asset. Intermediate states live
 *   only here and carry no asset id or revision; only a
 *   completed run can be imported (lib/splatTrainingIngest.ts).
 * - A retry uses the same bundle (same hashes). It resumes
 *   only when the process supports that, and otherwise starts
 *   over. Dropping an intermediate state leaves a record.
 *
 * The run record is plain JSON, so a wait can outlive the
 * page: store it from onUpdate, read it back with
 * parseSplatTrainingRun, and continue with watchSplatTraining.
 */

export const SPLAT_TRAINING_RUN_KIND = 'kalo-splat-training-run';
export const SPLAT_TRAINING_RUN_VERSION = 1;

/** Longest wait: the 12-hour session cap of the selected
 *  external process (Kaggle Kernels). A run past it cannot
 *  still be working. */
export const SPLAT_TRAINING_MAX_WAIT_MS = 12 * 60 * 60 * 1000;

export interface SplatTrainingTrainer {
  name: string;
  version: string;
}

/** Who did the training. `version` is null until the process
 *  accepts the launch (a Kaggle kernel version is assigned by
 *  the push). */
export interface SplatTrainingProcessIdentity {
  name: string;
  version: string | null;
  trainer: SplatTrainingTrainer;
}

export interface SplatTrainingIntermediate {
  label: string;
  /** Where the process keeps it (a path or reference). */
  location: string;
  savedAt: string;
}

export type SplatTrainingRunStatus = 'running' | 'completed' | 'failed' | 'interrupted';

export interface SplatTrainingRun {
  kind: typeof SPLAT_TRAINING_RUN_KIND;
  version: number;
  runId: string;
  bundleHash: string;
  settingsHash: string;
  process: SplatTrainingProcessIdentity;
  /** The process's own id for this run; null until accepted. */
  externalRunId: string | null;
  /** Exactly what was handed over, and to whom. */
  sent: { destination: string; files: SplatTrainingFileRecord[] };
  startedAt: string;
  waitLimitMs: number;
  status: SplatTrainingRunStatus;
  endedAt: string | null;
  /** Why the run failed or was interrupted. */
  reason: string | null;
  /** The result file, once completed. */
  result: SplatTrainingFileRecord | null;
  intermediates: SplatTrainingIntermediate[];
  discarded: { intermediate: SplatTrainingIntermediate; reason: string; discardedAt: string }[];
  retry: { ofRunId: string; mode: 'resume' | 'restart'; resumedFrom: string | null } | null;
}

export interface SplatTrainingObservation {
  signal: 'running' | 'complete' | 'failed' | 'none';
  /** Why it failed, or why there was no answer. */
  reason?: string;
  result?: SplatTrainingFileRecord | null;
}

/** Apply one observation. A run that has ended stays ended. */
export function observeSplatTrainingRun(
  run: SplatTrainingRun,
  observation: SplatTrainingObservation,
  now: Date,
): SplatTrainingRun {
  if (run.status !== 'running') return run;
  const { signal, result } = observation;
  const reason = observation.reason?.trim();
  const end = (status: SplatTrainingRunStatus, why: string | null): SplatTrainingRun =>
    ({ ...run, status, reason: why, endedAt: now.toISOString() });

  if (signal === 'failed') {
    return end('failed', reason || 'the external process failed without giving a reason');
  }
  if (signal === 'complete' && result) return { ...end('completed', null), result };
  if (now.getTime() - Date.parse(run.startedAt) >= run.waitLimitMs) {
    const state = signal === 'complete' ? 'it signalled completion but no result file appeared'
      : result ? 'a result file appeared but completion was never signalled'
        : signal === 'running' ? 'it was still running'
          : 'it did not answer';
    return end('interrupted',
      `the wait limit of ${run.waitLimitMs} ms passed: ${state}${reason ? ` (${reason})` : ''}`);
  }
  return run;
}

/** Keep an intermediate state in the run record. Earlier ones
 *  are kept too: replacing one would be a silent discard. */
export function recordSplatTrainingIntermediate(
  run: SplatTrainingRun,
  intermediate: SplatTrainingIntermediate,
): SplatTrainingRun {
  const known = [...run.intermediates, ...run.discarded.map((d) => d.intermediate)]
    .some((i) => i.label === intermediate.label);
  return known ? run : { ...run, intermediates: [...run.intermediates, { ...intermediate }] };
}

/** Drop an intermediate state of an ended run, leaving a
 *  record of what was dropped and why. */
export function discardSplatTrainingIntermediate(
  run: SplatTrainingRun,
  label: string,
  reason: string,
  now: Date,
): { status: 'discarded'; run: SplatTrainingRun } | SplatTrainingRejection {
  if (run.status === 'running') return rejectSplatTraining('the run has not ended');
  if (!reason.trim()) return rejectSplatTraining('a discard needs a reason');
  const intermediate = run.intermediates.find((i) => i.label === label);
  if (!intermediate) return rejectSplatTraining(`no intermediate state '${label}'`);
  return {
    status: 'discarded',
    run: {
      ...run,
      intermediates: run.intermediates.filter((i) => i !== intermediate),
      discarded: [
        ...run.discarded,
        { intermediate, reason: reason.trim(), discardedAt: now.toISOString() },
      ],
    },
  };
}

/** How a failed or interrupted run may be tried again. */
export async function planSplatTrainingRetry(
  run: SplatTrainingRun,
  bundle: SplatTrainingBundle,
  process: Pick<SplatTrainingProcess, 'name' | 'trainer' | 'supportsResume'>,
): Promise<
  | { status: 'resume'; from: SplatTrainingIntermediate }
  | { status: 'restart' }
  | SplatTrainingRejection
> {
  if (run.status !== 'failed' && run.status !== 'interrupted') {
    return rejectSplatTraining(`a ${run.status} run is not retried`);
  }
  if (!await verifySplatTrainingBundle(bundle)
    || bundle.bundleHash !== run.bundleHash
    || bundle.settingsHash !== run.settingsHash) {
    return rejectSplatTraining('a retry needs the same input bundle and the same training settings');
  }
  const from = run.intermediates.at(-1);
  // Another trainer (or another version) cannot be trusted to
  // read this one's intermediate state.
  const sameProcess = process.name === run.process.name
    && process.trainer.name === run.process.trainer.name
    && process.trainer.version === run.process.trainer.version;
  return process.supportsResume && sameProcess && from
    ? { status: 'resume', from }
    : { status: 'restart' };
}

// ── driving a process ───────────────────────────────────

/** What an external process has to offer. */
export interface SplatTrainingProcess {
  name: string;
  trainer: SplatTrainingTrainer;
  supportsResume: boolean;
  submit(
    files: SplatTrainingHandoverFile[],
    resumeFrom: SplatTrainingIntermediate | null,
  ): Promise<{ externalRunId: string; version: string }>;
  poll(externalRunId: string): Promise<{
    signal: 'running' | 'complete' | 'failed';
    reason?: string;
    intermediates?: SplatTrainingIntermediate[];
  }>;
  /** The result PLY, or null while there is none. */
  fetchResult(externalRunId: string): Promise<{ fileName: string; bytes: Uint8Array } | null>;
  cancel?(externalRunId: string): Promise<void>;
}

export interface SplatTrainingWatchOptions {
  pollIntervalMs?: number;
  /** Called with every new state of the run record. */
  onUpdate?: (run: SplatTrainingRun) => void;
  /** Aborting interrupts the run. */
  abort?: AbortSignal;
}

export interface SplatTrainingLaunchOptions extends SplatTrainingWatchOptions {
  /** May shorten the wait, never extend it. */
  waitLimitMs?: number;
  /** The ended run this launch tries again. */
  retryOf?: SplatTrainingRun;
}

export interface SplatTrainingOutcome {
  status: 'ended';
  run: SplatTrainingRun;
  /** Present exactly when run.status is 'completed'. */
  result: { fileName: string; bytes: Uint8Array } | null;
}

/** Completion was signalled, so the process has answered: the
 *  download gets this long even when the wait limit is near. */
const RESULT_FETCH_MIN_MS = 5 * 60 * 1000;

class NoAnswerError extends Error {}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Settle with `work`, or reject after `ms` or on abort: a
 *  call that never returns must not hold the wait open. */
function within<T>(work: Promise<T>, ms: number, abort?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (why: Error) => { cleanup(); reject(why); };
    const onAbort = () => stop(new Error('cancelled by the caller'));
    const timer = setTimeout(() => stop(new NoAnswerError('no answer')), Math.max(0, ms));
    const cleanup = () => { clearTimeout(timer); abort?.removeEventListener('abort', onAbort); };
    work.then((v) => { cleanup(); resolve(v); }, (e) => { cleanup(); reject(e); });
    if (abort?.aborted) onAbort();
    else abort?.addEventListener('abort', onAbort);
  });
}

const remainingMs = (run: SplatTrainingRun) =>
  Date.parse(run.startedAt) + run.waitLimitMs - Date.now();

const interrupt = (run: SplatTrainingRun, reason: string): SplatTrainingRun =>
  ({ ...run, status: 'interrupted', reason, endedAt: new Date().toISOString() });

/** Hand the bundle over, start the process, wait for its end. */
export async function launchSplatTraining(
  process: SplatTrainingProcess,
  bundle: SplatTrainingBundle,
  images: SplatTrainingImage[],
  options: SplatTrainingLaunchOptions = {},
): Promise<SplatTrainingOutcome | SplatTrainingRejection> {
  if (![process.name, process.trainer.name, process.trainer.version].every((s) => s.trim())) {
    return rejectSplatTraining('the external process and its trainer must be identified by name and version');
  }
  const waitLimitMs = options.waitLimitMs ?? SPLAT_TRAINING_MAX_WAIT_MS;
  if (!(waitLimitMs > 0 && waitLimitMs <= SPLAT_TRAINING_MAX_WAIT_MS)) {
    return rejectSplatTraining(`the wait limit must be between 0 and ${SPLAT_TRAINING_MAX_WAIT_MS} ms`);
  }
  const plan = options.retryOf ? await planSplatTrainingRetry(options.retryOf, bundle, process) : null;
  if (plan?.status === 'rejected') return plan;
  const resumeFrom = plan?.status === 'resume' ? plan.from : null;
  const handover = await splatTrainingHandoverFiles(bundle, images);
  if (handover.status === 'rejected') return handover;
  if (options.abort?.aborted) return rejectSplatTraining('cancelled before anything was sent');

  let run: SplatTrainingRun = {
    kind: SPLAT_TRAINING_RUN_KIND,
    version: SPLAT_TRAINING_RUN_VERSION,
    runId: crypto.randomUUID(),
    bundleHash: bundle.bundleHash,
    settingsHash: bundle.settingsHash,
    process: { name: process.name, version: null, trainer: { ...process.trainer } },
    externalRunId: null,
    sent: {
      destination: process.name,
      files: handover.files.map(({ path, byteLength, sha256 }) => ({ path, byteLength, sha256 })),
    },
    startedAt: new Date().toISOString(),
    waitLimitMs,
    status: 'running',
    endedAt: null,
    reason: null,
    result: null,
    // A resumed run still holds the state it started from, so
    // a second failure can resume from it again.
    intermediates: resumeFrom ? [{ ...resumeFrom }] : [],
    discarded: [],
    retry: options.retryOf && plan
      ? { ofRunId: options.retryOf.runId, mode: plan.status, resumedFrom: resumeFrom?.label ?? null }
      : null,
  };
  // Recorded before sending: files may have left the product
  // even when submit() then fails.
  options.onUpdate?.(run);
  try {
    const accepted = await within(process.submit(handover.files, resumeFrom), remainingMs(run), options.abort);
    if (!accepted.externalRunId.trim() || !accepted.version.trim()) {
      throw new Error('the external process gave no run id or version');
    }
    run = {
      ...run,
      externalRunId: accepted.externalRunId,
      process: { ...run.process, version: accepted.version },
    };
  } catch (e) {
    // Without a run id the process cannot be stopped from here,
    // yet it may have accepted the files: say so.
    const unknown = 'the external process may have started';
    run = options.abort?.aborted
      ? interrupt(run, `cancelled by the caller before the launch was answered; ${unknown}`)
      : e instanceof NoAnswerError
        ? interrupt(run, `the wait limit of ${run.waitLimitMs} ms passed: the launch got no answer; ${unknown}`)
        : observeSplatTrainingRun(run, { signal: 'failed', reason: `launch: ${messageOf(e)}` }, new Date());
    options.onUpdate?.(run);
    return { status: 'ended', run, result: null };
  }
  options.onUpdate?.(run);
  return watchSplatTraining(process, run, options);
}

/** Wait for a launched run to end. Also continues a run
 *  record that was stored and read back. */
export async function watchSplatTraining(
  process: SplatTrainingProcess,
  started: SplatTrainingRun,
  options: SplatTrainingWatchOptions = {},
): Promise<SplatTrainingOutcome | SplatTrainingRejection> {
  const externalRunId = started.externalRunId;
  if (started.status !== 'running' || externalRunId === null) {
    return rejectSplatTraining('only a launched, still running run can be watched');
  }
  if (process.name !== started.process.name) {
    return rejectSplatTraining(`the run belongs to '${started.process.name}', not '${process.name}'`);
  }
  const { abort, onUpdate, pollIntervalMs = 30_000 } = options;
  let run = started;
  let result: SplatTrainingOutcome['result'] = null;
  const update = (next: SplatTrainingRun) => {
    if (next === run) return;
    run = next;
    onUpdate?.(run);
  };
  // A stored run may be read back after the limit, when the
  // process has long finished: always ask at least once.
  const budget = () => Math.max(remainingMs(run), Math.min(pollIntervalMs, 30_000));

  while (run.status === 'running') {
    const observation: SplatTrainingObservation = { signal: 'none' };
    try {
      const answer = await within(process.poll(externalRunId), budget(), abort);
      observation.signal = answer.signal;
      observation.reason = answer.reason;
      for (const state of answer.intermediates ?? []) update(recordSplatTrainingIntermediate(run, state));
      if (answer.signal === 'complete') {
        const file = await within(
          process.fetchResult(externalRunId), Math.max(remainingMs(run), RESULT_FETCH_MIN_MS), abort,
        );
        if (file && file.bytes.length > 0) {
          result = file;
          observation.result = {
            path: file.fileName, byteLength: file.bytes.length, sha256: await sha256Hex(file.bytes),
          };
        }
      }
    } catch (e) {
      // One bad answer is not a failure of the training; the
      // wait limit decides.
      observation.reason = messageOf(e);
    }
    update(abort?.aborted ? interrupt(run, 'cancelled by the caller')
      : observeSplatTrainingRun(run, observation, new Date()));
    if (run.status === 'running') {
      const pause = Math.max(0, Math.min(pollIntervalMs, remainingMs(run)));
      await within(new Promise((resolve) => { setTimeout(resolve, pause); }), pause + 1000, abort)
        .catch(() => { /* aborted: the next pass records it */ });
    }
  }

  if (run.status === 'interrupted' && process.cancel) {
    // The process may still be using GPU time.
    try {
      await within(process.cancel(externalRunId), 30_000);
    } catch (e) {
      update({ ...run, reason: `${run.reason}; stopping the external process failed: ${messageOf(e)}` });
    }
  }
  return { status: 'ended', run, result: run.status === 'completed' ? result : null };
}

// ── reading a stored record back ────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isTime = (v: unknown) => isText(v) && Number.isFinite(Date.parse(v));
const isFile = (v: unknown) => isRecord(v) && isText(v.path)
  && Number.isInteger(v.byteLength) && isText(v.sha256);
const isIntermediate = (v: unknown) => isRecord(v)
  && isText(v.label) && isText(v.location) && isTime(v.savedAt);

/** Read a stored run record. A record that fails any check is
 *  refused whole (null), never repaired. */
export function parseSplatTrainingRun(text: string): SplatTrainingRun | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(v) || v.kind !== SPLAT_TRAINING_RUN_KIND || v.version !== SPLAT_TRAINING_RUN_VERSION) return null;
  if (![v.runId, v.bundleHash, v.settingsHash].every(isText) || !isTime(v.startedAt)) return null;
  if (typeof v.waitLimitMs !== 'number'
    || !(v.waitLimitMs > 0 && v.waitLimitMs <= SPLAT_TRAINING_MAX_WAIT_MS)) return null;
  const process = v.process;
  if (!isRecord(process) || !isText(process.name) || !isRecord(process.trainer)
    || !isText(process.trainer.name) || !isText(process.trainer.version)) return null;
  // Accepted launches have both an id and a version; others neither.
  const accepted = isText(v.externalRunId) && isText(process.version);
  if (!accepted && !(v.externalRunId === null && process.version === null)) return null;
  if (!isRecord(v.sent) || !isText(v.sent.destination)
    || !Array.isArray(v.sent.files) || !v.sent.files.every(isFile)) return null;
  if (!Array.isArray(v.intermediates) || !v.intermediates.every(isIntermediate)) return null;
  if (!Array.isArray(v.discarded) || !v.discarded.every((d) => isRecord(d)
    && isIntermediate(d.intermediate) && isText(d.reason) && isTime(d.discardedAt))) return null;
  if (v.retry !== null && !(isRecord(v.retry) && isText(v.retry.ofRunId)
    && (v.retry.mode === 'restart' ? v.retry.resumedFrom === null
      : v.retry.mode === 'resume' && isText(v.retry.resumedFrom)))) return null;
  const consistent = v.status === 'running' ? v.endedAt === null && v.reason === null && v.result === null
    : v.status === 'completed' ? accepted && isTime(v.endedAt) && v.reason === null && isFile(v.result)
      : (v.status === 'failed' || v.status === 'interrupted')
        && isTime(v.endedAt) && isText(v.reason) && v.result === null;
  return consistent ? v as unknown as SplatTrainingRun : null;
}
