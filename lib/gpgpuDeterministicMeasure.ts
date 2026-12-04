// Deterministic measurement runner (Golden Showcase GS-04,
// isolated tree): the deterministic render job machinery
// (lib/deterministicRender.ts + components/
// DeterministicRenderManager.tsx) driven as a MEASUREMENT
// job — the stepped PNG sequence is discarded part by part
// (the state-cache capture's precedent, lib/
// gpgpuStateCacheCapture.ts), and at caller-chosen step
// numbers the job's onSimFrame hook pulls one frame-provider
// snapshot of the just-stepped state. What the measurement
// gets back is therefore the pos/vel readback of an exact
// step on the reset clock, not "whatever frame happened to
// finish by wall-clock T" — the two defects the GS-04 gate
// measurement ran into (design §2.1 / §2.2).
//
// Envelope (design §3.2): the job itself supplies the rest —
// the manager freezes the frameloop, remounts the scene (so
// the config in force is the settled one, applied without a
// morph in flight, and every system restarts from its
// initial state), resets the clock to 0, locks timeScale /
// camera determinism / position feedback / rotation feed,
// and advances by exactly dt = 1/fps per step. The frame
// provider is resolved PER SAMPLE inside onSimFrame, never
// captured up front: the job's remount registers a new
// provider, and a provider captured at job start would keep
// reading the pre-remount system's targets (the stage 5
// gate M1 finding recorded in lib/gpgpuStateCacheCapture.ts).
//
// Step numbering: steps count every advance on the reset
// clock, warmup included. Captured frame index i (0-based)
// is step warmupSteps + i + 1, at sim time step / fps —
// the manager's own convention (captured frame i shows
// (warmup + i + 1) * dt). Sample steps are a measurement
// condition and live here / in the caller, never in config
// (design §3.3); fps comes from the caller, which reads the
// gpgpuDeterministicFps config key (the ?diag=1 hook does).
//
// Guarantee scope (design §3.2): same build, same GPU /
// driver, same browser — pos/vel readbacks at the same step
// are byte-identical across independent runs. Nothing here
// widens that envelope.
import {
  renderDeterministicSequence,
  resolveWarmupFrames,
  MAX_DETERMINISTIC_FRAMES,
  type DeterministicRenderJob,
  type DeterministicRenderProgress,
  type DeterministicSequencePart,
} from './deterministicRender';
import { getStateCacheFrameProvider } from './gpgpuStateCacheCapture';

export interface DeterministicMeasureSample {
  /** Absolute step on the reset clock (warmup included). */
  step: number;
  /** Sim time of the step: step / fps, as reported by the job. */
  timeSeconds: number;
  texSize: number;
  /** count x 4 readback (xyz + age in w) — the provider's copy. */
  positions: Float32Array;
  /** count x 4 readback (xyz + phase in w) — the provider's copy. */
  velocities: Float32Array;
}

export interface DeterministicMeasureResult {
  fps: number;
  /** Warmup steps actually stepped (after defaulting). */
  warmupSteps: number;
  /** One sample per requested step, ascending by step. */
  samples: DeterministicMeasureSample[];
}

export interface DeterministicMeasureRequest {
  /** Fixed-step rate; dt = 1/fps (the gpgpuDeterministicFps key's value). */
  fps: number;
  /**
   * Steps advanced without sampling before step counting
   * reaches the sample steps. Omitted = the job machinery's
   * default (DEFAULT_WARMUP_FRAMES); pass an explicit count
   * (the GS-04 re-measurement uses 600).
   */
  warmupSteps?: number;
  /**
   * Absolute step numbers to read back, ascending or not
   * (sorted here). Each must be > warmupSteps and the last
   * must be <= MAX_DETERMINISTIC_FRAMES.
   */
  sampleSteps: number[];
}

/**
 * Run one deterministic measurement: step the scene under
 * the job envelope and read back the requested steps.
 * Throws (with the reason) on an invalid request, a missing
 * readback channel, or a sample step the job never reached —
 * a measurement that silently missed a step is worse than
 * no measurement.
 */
export async function runDeterministicMeasurement(
  request: DeterministicMeasureRequest,
  onProgress?: DeterministicRenderProgress,
): Promise<DeterministicMeasureResult> {
  const fps = request.fps;
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`deterministic measurement: fps must be a positive finite number (got ${request.fps})`);
  }
  const warmupSteps = resolveWarmupFrames({ fps, frames: 1, warmupFrames: request.warmupSteps });
  const sampleSteps = [...new Set(request.sampleSteps)].sort((a, b) => a - b);
  if (sampleSteps.length === 0) {
    throw new Error('deterministic measurement: at least one sample step is required');
  }
  for (const step of sampleSteps) {
    if (!Number.isInteger(step) || step <= warmupSteps) {
      throw new Error(
        `deterministic measurement: sample step ${step} must be an integer above the warmup (${warmupSteps})`,
      );
    }
  }
  const lastStep = sampleSteps[sampleSteps.length - 1];
  if (lastStep > MAX_DETERMINISTIC_FRAMES) {
    throw new Error(
      `deterministic measurement: last sample step ${lastStep} exceeds the job cap of ${MAX_DETERMINISTIC_FRAMES} steps`,
    );
  }
  if (!getStateCacheFrameProvider()) {
    throw new Error(
      'deterministic measurement: the GPGPU readback channel is not connected (the frame provider is not registered)',
    );
  }
  const wanted = new Set(sampleSteps);
  const samples: DeterministicMeasureSample[] = [];
  const job: DeterministicRenderJob = {
    fps,
    frames: lastStep - warmupSteps,
    warmupFrames: warmupSteps,
    onSimFrame: async ({ index, timeSeconds }) => {
      const step = warmupSteps + index + 1;
      if (!wanted.has(step)) return;
      // Per-frame resolution, not a capture from job start:
      // the job remounted the scene, and the current provider
      // is the remounted system's (see the header note).
      const provider = getStateCacheFrameProvider();
      if (!provider) {
        throw new Error(`deterministic measurement: readback channel disconnected at step ${step}`);
      }
      // ETC-DIAG: the provider may answer asynchronously
      // (on the WebGPU route it awaits the step's diagnostic
      // snapshot pair), so the sample is awaited like the
      // capture job's per-frame snapshot is.
      const snapshot = await provider();
      if (!snapshot) {
        throw new Error(`deterministic measurement: readback channel did not respond at step ${step}`);
      }
      if ('error' in snapshot) {
        throw new Error(`deterministic measurement: readback failed at step ${step} (${snapshot.error})`);
      }
      samples.push({
        step,
        timeSeconds,
        texSize: snapshot.texSize,
        positions: snapshot.positions,
        velocities: snapshot.velocities,
      });
    },
  };
  // The PNG parts the stepped render produces are not the
  // product here; onPart discards each as it lands so a long
  // measurement stays at one part of memory (the state-cache
  // capture's discipline, verbatim).
  await renderDeterministicSequence(job, onProgress ?? (() => {}), () => {});
  if (samples.length !== sampleSteps.length) {
    const got = new Set(samples.map((s) => s.step));
    const missing = sampleSteps.filter((s) => !got.has(s));
    throw new Error(`deterministic measurement: sample steps not reached: ${missing.join(', ')}`);
  }
  samples.sort((a, b) => a.step - b.step);
  return { fps, warmupSteps, samples };
}

// ─────────────────────────────────────────────────────────
// Golden Showcase GS-15 (readback redesign, isolated
// tree): the frame-capture sibling of the measurement
// runner above. Where runDeterministicMeasurement keeps
// the pos/vel readback of an exact step and discards the
// stepped PNGs, this runner keeps exactly one stepped
// PNG — the presented frame itself. Gate 1's observable
// is defined as the product's presented output (design
// note §1), so the read point is the final presentation
// buffer the job copies in-task right after the stepped
// draw, never an intermediate target. Design:
// kalokagathia-pro/showcase-stage1/
// plan-gs15-readback-redesign.md §2-1 / §2-3 / §7.
//
// The job is §2-1's fixed shape: one captured frame at an
// explicit pixel size (the manager pins DPR to 1 and
// resizes the renderer to it, so width x height IS the
// drawing buffer), background 'opaque' (the presented
// output as delivered; transparent / unmult are not the
// observable), warmup defaulted by the job machinery.
// Width / height / warmup are the caller's measurement
// conditions, never config keys (the GS-04 precedent in
// the runner above); fps comes from the caller, which
// reads the gpgpuDeterministicFps config key (the
// ?diag=1 hook does).
//
// Mechanism note: renderDeterministicSequence packs the
// stepped frames into ZIP parts through its own onFrame
// (the measurement runner's onPart discard rides the
// same seam), so the one frame this runner keeps arrives
// as the single part's single PNG entry; the wrapper
// unwraps it and returns the PNG bytes themselves, with
// the size and warmup the part's manifest records as
// actually captured / stepped.
export interface DeterministicFrameCaptureRequest {
  /** Fixed-step rate; dt = 1/fps (the gpgpuDeterministicFps key's value). */
  fps: number;
  /** Drawing-buffer width in pixels (a positive integer). */
  width: number;
  /** Drawing-buffer height in pixels (a positive integer). */
  height: number;
  /**
   * Frames stepped (but not captured) after the clock
   * reset, before the captured frame. Omitted = the job
   * machinery's default (DEFAULT_WARMUP_FRAMES).
   */
  warmupFrames?: number;
}

export interface DeterministicFrameCaptureResult {
  fps: number;
  /** Width actually captured, as the job's manifest records it. */
  width: number;
  /** Height actually captured, as the job's manifest records it. */
  height: number;
  /** Warmup frames actually stepped (after defaulting). */
  warmupFrames: number;
  /** The one captured frame's PNG bytes. */
  png: Uint8Array;
}

/**
 * Run one deterministic frame capture: step the scene
 * under the job envelope and return the one presented
 * frame as PNG bytes. Throws (with the reason) on an
 * invalid request or a job that did not deliver exactly
 * one frame — a capture that silently returned another
 * size's frame, or none, is worse than no capture.
 */
export async function runDeterministicFrameCapture(
  request: DeterministicFrameCaptureRequest,
  onProgress?: DeterministicRenderProgress,
): Promise<DeterministicFrameCaptureResult> {
  const fps = request.fps;
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`deterministic frame capture: fps must be a positive finite number (got ${request.fps})`);
  }
  if (!Number.isInteger(request.width) || request.width <= 0) {
    throw new Error(`deterministic frame capture: width must be a positive integer (got ${request.width})`);
  }
  if (!Number.isInteger(request.height) || request.height <= 0) {
    throw new Error(`deterministic frame capture: height must be a positive integer (got ${request.height})`);
  }
  const job: DeterministicRenderJob = {
    fps,
    frames: 1,
    width: request.width,
    height: request.height,
    warmupFrames: request.warmupFrames,
    backgroundMode: 'opaque',
  };
  const parts: DeterministicSequencePart[] = [];
  await renderDeterministicSequence(job, onProgress ?? (() => {}), async (part) => {
    parts.push(part);
  });
  const part = parts.length === 1 ? parts[0] : undefined;
  if (!part || part.frames !== 1) {
    throw new Error(
      `deterministic frame capture: expected exactly one part of one frame (got ${parts.length} part(s))`,
    );
  }
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(await part.blob.arrayBuffer());
  const pngNames = Object.keys(zip.files).filter((name) => name.endsWith('.png'));
  const pngEntry = pngNames.length === 1 ? zip.file(pngNames[0]) : null;
  if (!pngEntry) {
    throw new Error(
      `deterministic frame capture: expected exactly one PNG in the job part (got ${pngNames.length})`,
    );
  }
  const png = await pngEntry.async('uint8array');
  return {
    fps: part.manifest.fps,
    width: part.manifest.width,
    height: part.manifest.height,
    warmupFrames: part.manifest.warmupFrames,
    png,
  };
}
