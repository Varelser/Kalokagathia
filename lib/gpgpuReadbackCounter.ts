// CPU readback counter (Golden Showcase GS-03 stage 1,
// preregistration premise (2)) — diag-side instrumentation
// that counts every CPU readback of GPU-resident state while
// it is enabled, so a gate runner can prove "CPU readbacks
// during the evaluation window = 0" (SPEC §GS-03 layer-1
// gate; GS-03 S1 preregistration §4 item (iv)).
//
// How the counting reaches every readback:
// - WebGL route: the ?diag=1 hook in sceneGpgpuSystem wraps
//   the renderer's readRenderTargetPixels for the hook's
//   lifetime — every simulation / diagnostic readback in the
//   app goes through that one method — and notes kind
//   'webgl' per call.
// - WebGPU route: the readback helpers in lib/webgpuCompute.ts
//   (positions / velocities / diag snapshot / DEM stats) note
//   their own kinds at the point a mapAsync is actually
//   issued; an early-return fallback performs no readback and
//   is not counted.
//
// Isolation contract: the counter is inert unless the diag
// hook enables it — setCpuReadbackCounterEnabled(true) is
// called only inside the ?diag=1 effect, and the wrap above
// is installed and restored inside the same effect. While
// disabled, noteCpuReadback is a single boolean check, and
// nothing outside the diag surface reads the counts, so a
// normal (non-diag) run neither observes nor is affected by
// this module. No product key is involved: nothing here is
// registered in the key registry or the config shape.

export interface CpuReadbackCounts {
  /** Whether counting is currently enabled (diag hook live). */
  enabled: boolean;
  /** Total CPU readbacks noted since the last reset. */
  total: number;
  /** Per-kind breakdown ('webgl', 'webgpu-positions', ...). */
  byKind: Record<string, number>;
}

let counterEnabled = false;
let totalCount = 0;
let kindCounts: Record<string, number> = {};

/** Enable or disable counting. Called by the ?diag=1 hook
 *  only: enabled at registration, disabled at cleanup. */
export function setCpuReadbackCounterEnabled(enabled: boolean): void {
  counterEnabled = enabled;
}

/** Note one CPU readback of the given kind. A no-op while
 *  the counter is disabled (every non-diag run). */
export function noteCpuReadback(kind: string): void {
  if (!counterEnabled) return;
  totalCount += 1;
  kindCounts[kind] = (kindCounts[kind] ?? 0) + 1;
}

/** Zero the counts (the enabled flag is left as-is). The
 *  gate runner calls this at the start of an evaluation
 *  window, through the diag hook's resetReadbackCounts. */
export function resetCpuReadbackCounts(): void {
  totalCount = 0;
  kindCounts = {};
}

/** Snapshot of the counts. The returned object is a copy —
 *  mutating it does not affect the counter. */
export function getCpuReadbackCounts(): CpuReadbackCounts {
  return {
    enabled: counterEnabled,
    total: totalCount,
    byKind: { ...kindCounts },
  };
}
