import type { MutableRefObject, RefObject } from 'react';
import * as THREE from 'three';
import type { GpgpuFrameRouting } from './gpgpuExecutionRouting';
import {
  resolveParticleReadbackPlan,
  scatterCompactReadback,
  type ParticleReadbackNeed,
} from '../lib/gpgpuReadbackPlan';
import { GpgpuReadbackCompactPass } from './gpgpuReadbackCompactPass';

/** HS02-METABALL: out-channel for the exact refreshed index
 *  set of a 'compact' readback. `indices` is set to the plan's
 *  covered index set under 'compact' and to null for every
 *  other plan (and for the legacy / force paths), where the
 *  refreshed slots are the leading range described by the
 *  return value — the pre-compact contract. Callers that
 *  post-process the refreshed slots (the ring -z shift) must
 *  iterate `indices` when it is non-null: under 'compact' the
 *  refreshed slots are the prefix + the strided sample set,
 *  not a leading range. */
export type ParticleReadbackCoverage = {
  indices: Uint32Array | null;
};

type CompactPassSlot = {
  texSize: number;
  pass: GpgpuReadbackCompactPass;
  scratch: Float32Array;
  scratchBucketTexels: number;
};

/** The compaction pass is retained per renderer (never built
 *  or disposed per frame), following the diagnostic-side
 *  retention pattern: it is rebuilt when texSize changes and
 *  can be released explicitly with
 *  disposeGpgpuReadbackCompactPass (e.g. on runtime teardown).
 *  The packed-readback scratch buffer is retained alongside
 *  and regrown only when the capacity bucket grows. */
const compactPassSlots = new WeakMap<THREE.WebGLRenderer, CompactPassSlot>();

function acquireCompactPassSlot(
  gl: THREE.WebGLRenderer,
  texSize: number,
): CompactPassSlot {
  let slot = compactPassSlots.get(gl);
  if (slot && slot.texSize !== texSize) {
    slot.pass.dispose();
    slot = undefined;
  }
  if (!slot) {
    slot = {
      texSize,
      pass: new GpgpuReadbackCompactPass(),
      scratch: new Float32Array(0),
      scratchBucketTexels: 0,
    };
    compactPassSlots.set(gl, slot);
  }
  return slot;
}

export function disposeGpgpuReadbackCompactPass(gl: THREE.WebGLRenderer): void {
  const slot = compactPassSlots.get(gl);
  if (slot) {
    slot.pass.dispose();
    compactPassSlots.delete(gl);
  }
}

export type GpgpuFrameDiagnosticSnapshot = {
  backend: string;
  requestedBackend: string;
  path: string;
  reason: string;
  capabilityFlags: string[];
  notes: string[];
  features: string[];
  unsupportedFeatures: string[];
  readbackMode: GpgpuFrameRouting['readbackMode'];
};

export function createGpgpuFrameDiagnosticSnapshot(
  routing: GpgpuFrameRouting,
): GpgpuFrameDiagnosticSnapshot {
  return {
    backend: routing.execution.resolvedEngine,
    requestedBackend: routing.execution.requestedEngine,
    path: routing.execution.path,
    reason: routing.execution.reason,
    capabilityFlags: routing.execution.capabilityFlags,
    notes: routing.execution.notes,
    features: routing.foundation.features,
    unsupportedFeatures: routing.foundation.unsupportedFeatures,
    readbackMode: routing.readbackMode,
  };
}

export function readbackParticlePositions(args: {
  routing: GpgpuFrameRouting;
  gl: THREE.WebGLRenderer;
  posOut: THREE.WebGLRenderTarget;
  texSize: number;
  posReadbackRef?: RefObject<Float32Array | null>;
  /** Serve a one-shot capture (point-cloud export) even when the
   *  continuous readback mode is off. WebGPU frames are exempt: their
   *  positions do not pass through this WebGL target. */
  force?: boolean;
  /** HOTSPOT-02: which mounted consumers need the buffer this
   *  frame, and how much of it they read (lib/gpgpuReadbackPlan).
   *  When present (and not `force`), the readback is sized by
   *  the plan: no consumer -> no call at all; SmoothTube only ->
   *  one call over the leading full-width rows covering its
   *  particle prefix, landing at the same buffer offsets as the
   *  full readback; Metaball -> the legacy full readback (its
   *  strided sample set spans the whole texture). When absent,
   *  the legacy full readback runs exactly as before. Every
   *  path performs at most one readRenderTargetPixels call, so
   *  the GS-03 CPU readback counter (which notes one 'webgl'
   *  count per call through the wrapped renderer method) counts
   *  this readback exactly as before. Returns the number of
   *  particles whose buffer slots were refreshed (the leading
   *  range for 'prefix' / 'full'; the covered set's size for
   *  'compact' — see the `coverage` out-channel). */
  need?: ParticleReadbackNeed;
  /** HS02-METABALL: optional out-channel receiving the exact
   *  refreshed index set under the 'compact' plan (see
   *  ParticleReadbackCoverage). Untouched when the readback
   *  does not run. */
  coverage?: ParticleReadbackCoverage;
}): number {
  const { routing, gl, posOut, texSize, posReadbackRef, force, need, coverage } = args;
  if (!posReadbackRef) return 0;
  if (routing.readbackMode !== 'webgl-readback' && !(force && routing.readbackMode !== 'webgpu-skip')) return 0;

  const count = texSize * texSize;
  if (!posReadbackRef.current || posReadbackRef.current.length !== count * 4) {
    (posReadbackRef as MutableRefObject<Float32Array | null>).current = new Float32Array(count * 4);
  }
  if (need && !force) {
    const plan = resolveParticleReadbackPlan(texSize, need);
    if (coverage) coverage.indices = plan.coveredIndices;
    if (plan.kind === 'none') return 0;
    if (plan.kind === 'compact' && plan.compact) {
      // HS02-METABALL: pack the consumed texels on the GPU,
      // read back only the packed rows (still exactly one
      // readRenderTargetPixels call), then scatter the values
      // back to their original indices. The values at every
      // consumed index are bit-identical to the full readback.
      const layout = plan.compact;
      const slot = acquireCompactPassSlot(gl, texSize);
      if (slot.scratchBucketTexels !== layout.bucketTexels) {
        slot.scratch = new Float32Array(layout.bucketTexels * 4);
        slot.scratchBucketTexels = layout.bucketTexels;
      }
      const packedTarget = slot.pass.render(gl, posOut.texture, texSize, layout);
      gl.readRenderTargetPixels(packedTarget, plan.x, plan.y, plan.width, plan.height, slot.scratch);
      scatterCompactReadback(slot.scratch, layout, posReadbackRef.current!);
      return plan.coveredParticles;
    }
    gl.readRenderTargetPixels(posOut, plan.x, plan.y, plan.width, plan.height, posReadbackRef.current!);
    return plan.coveredParticles;
  }
  if (coverage) coverage.indices = null;
  gl.readRenderTargetPixels(posOut, 0, 0, texSize, texSize, posReadbackRef.current!);
  return count;
}

/** Velocity counterpart of readbackParticlePositions (Phase DH,
 *  DA3 path B): fills a caller-owned Float32Array with the velocity
 *  render target's RGBA = (vx, vy, vz, phase) layout — the buffer
 *  shape lib/diagnosticPasses.ts's encoder accepts. Unlike the
 *  position readback this has no routing gate of its own: the only
 *  caller is the ?diag=1 diagnostic hook, which is itself opt-in. */
export function readbackParticleVelocities(args: {
  gl: THREE.WebGLRenderer;
  velOut: THREE.WebGLRenderTarget;
  texSize: number;
  velReadbackRef: RefObject<Float32Array | null>;
}): void {
  const { gl, velOut, texSize, velReadbackRef } = args;
  const count = texSize * texSize;
  if (!velReadbackRef.current || velReadbackRef.current.length !== count * 4) {
    (velReadbackRef as MutableRefObject<Float32Array | null>).current = new Float32Array(count * 4);
  }
  gl.readRenderTargetPixels(velOut, 0, 0, texSize, texSize, velReadbackRef.current!);
}
