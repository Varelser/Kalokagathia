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
//   note their own kinds at the point a mapAsync is actually
//   issued; an early-return fallback performs no readback and
//   is not counted. The counted kinds are: 'webgpu-positions',
//   'webgpu-velocities', 'webgpu-fx-carrier',
//   'webgpu-dem-stats', 'webgpu-mpm-stats',
//   'webgpu-sph-grid-stats', 'webgpu-sph-judge-counters',
//   'webgpu-diag-snapshot', 'webgpu-diag-snapshot-ondemand',
//   'webgpu-placement-readback', 'webgpu-clump-quats' and
//   'webgpu-liquid-measure' (GS-03R incorporation, unit #427:
//   the on-demand snapshot, the placement readback and the
//   clump quaternion readback were the last uninstrumented
//   mapAsync paths in that file; the liquid measure kind
//   arrived later, with unit #479's DFSPH measurement
//   readback, noted at its consume point in the same file.
//   This enumeration is kept in step with the issuance
//   points — unit #515).
//   Readbacks issued by separate diagnostic instruments
//   outside the simulation readback surface — the GPU
//   timestamp diag (lib/gpuTimestampDiag.ts), the PBR
//   renderer's own readback (lib/gpgpuPbrRender.ts) and the
//   perf kit (lib/perfKit/perf-kit.ts) — are outside this
//   counter's scope: they are not simulation-state readbacks
//   and each carries its own accounting.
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

/** Renderers whose readRenderTargetPixels is already
 *  wrapped by installCpuReadbackWrap. This set is the
 *  installed flag behind the remount guard: a second
 *  install on the same renderer — a second diag hook
 *  mounting over the first one's wrap before its cleanup
 *  ran — must not wrap the wrapper, or every readback
 *  would be noted twice and the second install's cleanup
 *  would restore the wrapper instead of the true
 *  original. */
const wrappedRenderers = new WeakSet<object>();

/** Wrap a renderer's readRenderTargetPixels so each call
 *  notes kind 'webgl' and delegates to the original
 *  method (the WebGL counting route; see the header).
 *  Returns the restore function for the installing
 *  hook's cleanup: it puts the original method back and
 *  releases the guard. When the renderer is already
 *  wrapped, this returns a no-op restore and leaves the
 *  existing wrap — and its owner's restore — untouched. */
export function installCpuReadbackWrap(
  renderer: { readRenderTargetPixels: (...args: never[]) => unknown },
): () => void {
  if (wrappedRenderers.has(renderer)) {
    return () => {};
  }
  const original = renderer.readRenderTargetPixels;
  const wrapped = (...args: never[]): unknown => {
    noteCpuReadback('webgl');
    return original.apply(renderer, args);
  };
  renderer.readRenderTargetPixels = wrapped;
  wrappedRenderers.add(renderer);
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    wrappedRenderers.delete(renderer);
    if (renderer.readRenderTargetPixels === wrapped) {
      renderer.readRenderTargetPixels = original;
    }
  };
}
