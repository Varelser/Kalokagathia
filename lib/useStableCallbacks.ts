import { useLayoutEffect, useMemo, useRef } from 'react';

/**
 * R1 M-7: stable identities for a fixed set of handler closures.
 *
 * App builds several handlers inline (onApplyConfig, onApplyConfigSilent,
 * onSaveBredPreset, onSyncApplyPresets, onSyncNotice). Each render made
 * new functions, and ControlPanel's take-playback effect lists
 * onApplyConfig / onApplyConfigSilent as dependencies
 * (components/controlPanelPlayTabRender.tsx): every tick's config write
 * re-rendered App, which tore down and re-armed the playback interval.
 *
 * Pass the object of freshly built handlers every render; the returned
 * object has the same keys, functions that keep their identity for the
 * component's lifetime, and each call runs the LATEST handler. The key
 * set must not change between renders.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useStableCallbacks<T extends Record<string, (...args: any[]) => any>>(latest: T): T {
  const latestRef = useRef(latest);
  // Layout effect: runs before any passive effect or event that could
  // call a stable wrapper, and avoids writing the ref during render.
  useLayoutEffect(() => {
    latestRef.current = latest;
  });
  return useMemo(() => {
    const stable: Record<string, unknown> = {};
    for (const key of Object.keys(latest)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      stable[key] = (...args: any[]) => latestRef.current[key]!(...args);
    }
    return stable as T;
    // The key set is fixed by contract; wrappers read through the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
