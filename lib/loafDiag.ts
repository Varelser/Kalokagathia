/**
 * Long Animation Frames (LoAF) observation (stage-2 audit C3).
 *
 * The bench collector (lib/benchPack.ts) has always recorded
 * frame times from requestAnimationFrame, but a long frame's
 * *cause* — which script ran long — was unattributable: the
 * codebase had zero PerformanceObserver / LoAF usage. This
 * module observes `long-animation-frame` entries while the
 * diag surface is installed and keeps a bounded summary:
 * entry count, total / worst duration, total blocking time,
 * and the worst entry's first script attribution (source,
 * function, kind) as reported by the platform.
 *
 * Diagnostic only, by construction:
 * - The observer is started exclusively from
 *   installBenchSurface(), which itself is installed only
 *   under ?diag=1 (components/AppScene.tsx bench probe), and
 *   stopped from uninstallBenchSurface(). Product sessions
 *   never construct the observer.
 * - Where the entry type is unsupported (older browsers,
 *   Safari at the time of writing), start() returns false and
 *   every other entry point stays inert — the report says
 *   `supported: false` instead of failing.
 * - Nothing here feeds a gate or product behaviour; it is an
 *   evidence surface for triage, read through
 *   window.__kaloBench.loafReport().
 */

export interface LoafScriptAttribution {
  source: string;
  functionName: string;
  invokerType: string;
  durationMs: number;
}

export interface LoafDiagReport {
  supported: boolean;
  observing: boolean;
  entries: number;
  totalDurationMs: number;
  totalBlockingMs: number;
  worstDurationMs: number;
  worstStartTime: number | null;
  worstScripts: LoafScriptAttribution[];
}

interface LoafEntryLike {
  duration: number;
  blockingDuration?: number;
  startTime: number;
  scripts?: Array<{
    sourceURL?: string;
    functionName?: string;
    invokerType?: string;
    duration?: number;
  }>;
}

const MAX_TRACKED_WORST_SCRIPTS = 3;

let observer: PerformanceObserver | null = null;
let supported = false;
let entries = 0;
let totalDurationMs = 0;
let totalBlockingMs = 0;
let worstDurationMs = 0;
let worstStartTime: number | null = null;
let worstScripts: LoafScriptAttribution[] = [];

function noteEntry(entry: LoafEntryLike): void {
  entries += 1;
  totalDurationMs += entry.duration;
  totalBlockingMs += entry.blockingDuration ?? 0;
  if (entry.duration > worstDurationMs) {
    worstDurationMs = entry.duration;
    worstStartTime = entry.startTime;
    worstScripts = (entry.scripts ?? []).slice(0, MAX_TRACKED_WORST_SCRIPTS).map((s) => ({
      source: s.sourceURL ?? '',
      functionName: s.functionName ?? '',
      invokerType: s.invokerType ?? '',
      durationMs: s.duration ?? 0,
    }));
  }
}

/**
 * Start observing LoAF entries. Returns false (and stays
 * inert) where the platform has no `long-animation-frame`
 * entry type. Idempotent while observing.
 */
export function startLoafObservation(): boolean {
  if (observer) return true;
  if (typeof PerformanceObserver === 'undefined') return false;
  try {
    const list = (PerformanceObserver as unknown as {
      supportedEntryTypes?: string[];
    }).supportedEntryTypes;
    if (Array.isArray(list) && !list.includes('long-animation-frame')) {
      supported = false;
      return false;
    }
    observer = new PerformanceObserver((obsList) => {
      for (const e of obsList.getEntries()) noteEntry(e as unknown as LoafEntryLike);
    });
    observer.observe({ type: 'long-animation-frame', buffered: true });
    supported = true;
    return true;
  } catch {
    observer = null;
    supported = false;
    return false;
  }
}

/** Stop observing and disconnect (diag surface cleanup). */
export function stopLoafObservation(): void {
  if (observer) {
    try { observer.disconnect(); } catch { /* already gone */ }
    observer = null;
  }
}

export function resetLoafDiag(): void {
  entries = 0;
  totalDurationMs = 0;
  totalBlockingMs = 0;
  worstDurationMs = 0;
  worstStartTime = null;
  worstScripts = [];
}

export function getLoafDiagReport(): LoafDiagReport {
  return {
    supported,
    observing: observer !== null,
    entries,
    totalDurationMs: +totalDurationMs.toFixed(3),
    totalBlockingMs: +totalBlockingMs.toFixed(3),
    worstDurationMs: +worstDurationMs.toFixed(3),
    worstStartTime,
    worstScripts: worstScripts.map((s) => ({ ...s })),
  };
}
