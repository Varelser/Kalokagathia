import { useEffect, useState } from 'react';
import type { PresetLibraryData, PresetRecord, PresetSequenceItem } from '../types';

/**
 * Lazy access to the starter preset library (lib/starterLibrary).
 *
 * The starter/operator preset data is by far the largest data module in the
 * app (~427KB chunk). It used to be statically imported by the app-state
 * layer, which forced every visitor — including public-mode visitors who
 * never see it — to download and parse it before first paint. It is now
 * loaded through a dynamic import on first private-mode mount instead.
 *
 * Identity checks below take the loaded library as a parameter and use the
 * exact same expressions the previous static checks used against
 * STARTER_PRESET_LIBRARY, so their results are unchanged once the chunk has
 * arrived; callers defer the decision while it is still in flight.
 */

let cachedStarterLibrary: PresetLibraryData | null = null;
let starterLibraryPromise: Promise<PresetLibraryData> | null = null;

export function getCachedStarterPresetLibrary(): PresetLibraryData | null {
  return cachedStarterLibrary;
}

export function loadStarterPresetLibrary(): Promise<PresetLibraryData> {
  if (cachedStarterLibrary) {
    return Promise.resolve(cachedStarterLibrary);
  }
  if (!starterLibraryPromise) {
    starterLibraryPromise = import('./starterLibrary')
      .then((mod) => {
        cachedStarterLibrary = mod.STARTER_PRESET_LIBRARY;
        return cachedStarterLibrary;
      })
      .catch((error) => {
        starterLibraryPromise = null;
        throw error;
      });
  }
  return starterLibraryPromise;
}

/**
 * R1 L-6: pure core of the idle-scheduled load, so the failure path can be
 * pinned without a renderer. Resolves loaded / failed through callbacks;
 * never throws.
 */
export function runStarterLoad(
  load: () => Promise<PresetLibraryData>,
  handlers: { isCancelled: () => boolean; onLoaded: (library: PresetLibraryData) => void; onError: (error: unknown) => void },
): void {
  if (handlers.isCancelled()) return;
  let pending: Promise<PresetLibraryData>;
  try {
    pending = load();
  } catch (error) {
    handlers.onError(error);
    return;
  }
  pending
    .then((loaded) => {
      if (!handlers.isCancelled()) handlers.onLoaded(loaded);
    })
    .catch((error) => {
      console.warn('Failed to load starter preset library:', error);
      if (!handlers.isCancelled()) handlers.onError(error);
    });
}

/**
 * Returns the starter library once loaded, or null while it is in flight,
 * plus the load error (R1 L-6: the failure used to be console-only, so
 * private mode silently stayed on the placeholder config).
 * Loading only starts when `enabled` is true (private library mode); public
 * mode never downloads the starter chunk.
 */
export function useStarterPresetLibraryState(enabled: boolean): { library: PresetLibraryData | null; error: unknown } {
  const [library, setLibrary] = useState<PresetLibraryData | null>(() => cachedStarterLibrary);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    const start = () => {
      runStarterLoad(loadStarterPresetLibrary, {
        isCancelled: () => cancelled,
        onLoaded: (loaded) => { setError(null); setLibrary(loaded); },
        onError: (failure) => setError(failure ?? new Error('starter library load failed')),
      });
    };
    // Perf stage 4: the starter chunk (~205KB of data) used to start
    // downloading and parsing in the same task burst as the initial
    // mount. The fill-in design already tolerates the library arriving
    // after first paint, so schedule the load for the first idle window
    // (hard cap 800ms) instead. Callers that need the library sooner
    // (share links) call loadStarterPresetLibrary() directly.
    const win = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(start, { timeout: 800 });
      return () => {
        cancelled = true;
        win.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(start, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled]);

  return { library, error };
}

/** Library only — the original signature, used by hooks that ignore the error. */
export function useStarterPresetLibrary(enabled: boolean): PresetLibraryData | null {
  return useStarterPresetLibraryState(enabled).library;
}

/** Exact copy of the previous static check in usePresetLibrary, parameterized by the loaded library. */
export function isStarterPresetLibrary(presets: PresetRecord[], library: PresetLibraryData): boolean {
  return presets.length === library.presets.length
    && presets.every((preset, index) => preset.id === library.presets[index]?.id);
}

/**
 * Full-content equality for one sequence item. Identity checks must
 * compare content, not ids alone: an item whose hold time or label
 * was edited is no longer the starter item, even though its id is
 * unchanged.
 */
export function presetSequenceItemsEqual(a: PresetSequenceItem, b: PresetSequenceItem): boolean {
  return a.id === b.id
    && a.presetId === b.presetId
    && a.label === b.label
    && a.holdSeconds === b.holdSeconds
    && a.transitionSeconds === b.transitionSeconds
    && a.transitionEasing === b.transitionEasing
    && a.screenSequenceDriveMode === b.screenSequenceDriveMode
    && a.screenSequenceDriveStrengthMode === b.screenSequenceDriveStrengthMode
    && a.screenSequenceDriveStrengthOverride === b.screenSequenceDriveStrengthOverride
    && a.screenSequenceDriveMultiplier === b.screenSequenceDriveMultiplier
    && JSON.stringify(a.keyframeConfig ?? null) === JSON.stringify(b.keyframeConfig ?? null);
}

/**
 * True only while the sequence is the starter sequence in full —
 * same items, same content. (This previously compared ids only,
 * which treated duration/label edits as "unedited": the persist
 * path skipped them as still-starter, and the hydration fill-in
 * could overwrite them with the persisted copy.)
 */
export function isStarterPresetSequence(presetSequence: PresetSequenceItem[], library: PresetLibraryData): boolean {
  return presetSequence.length === library.presetSequence.length
    && presetSequence.every((item, index) => {
      const reference = library.presetSequence[index];
      return reference !== undefined && presetSequenceItemsEqual(item, reference);
    });
}
