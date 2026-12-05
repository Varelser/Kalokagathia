// GPU device health (audit fix 2): the product's receivers
// for GPU failure events that used to fail silently —
// GPUDevice.lost, GPUDevice.onuncapturederror, and the WebGL
// context lost / restored events.
//
// lib/webgpuCompute.ts and components/useGpgpuRuntime.ts
// report events here; this module is the small external
// store (the lib/safeMode.ts idiom) that the runtime's
// recovery path and the AppRootLayout banner read. It owns
// no config keys: it is a health surface, not a setting.
//
// Node-safe: no window / document access at module scope
// (verify scripts import the module graph under node).

import { useSyncExternalStore } from 'react';

export interface GpuDeviceHealthState {
  /** The current WebGPU device was lost (not by our own destroy). */
  webgpuLost: { message: string; epoch: number } | null;
  /** The WebGL context is currently lost. */
  webglLost: boolean;
  /** Most recent uncaptured GPU error, if any. */
  lastUncapturedError: { message: string; epoch: number } | null;
  /** Monotonic event counter; every new event bumps it. */
  epoch: number;
  /** The banner has been dismissed up to this epoch. */
  dismissedEpoch: number;
}

let state: GpuDeviceHealthState = {
  webgpuLost: null,
  webglLost: false,
  lastUncapturedError: null,
  epoch: 0,
  dismissedEpoch: 0,
};

const listeners = new Set<() => void>();

function emit(next: GpuDeviceHealthState): void {
  state = next;
  listeners.forEach((fn) => fn());
}

export function subscribeGpuDeviceHealth(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getGpuDeviceHealthState(): GpuDeviceHealthState {
  return state;
}

export function useGpuDeviceHealth(): GpuDeviceHealthState {
  return useSyncExternalStore(subscribeGpuDeviceHealth, getGpuDeviceHealthState, getGpuDeviceHealthState);
}

export function reportWebgpuDeviceLost(message: string): void {
  const epoch = state.epoch + 1;
  emit({ ...state, epoch, webgpuLost: { message, epoch } });
}

export function reportWebgpuUncapturedError(message: string): void {
  const epoch = state.epoch + 1;
  emit({ ...state, epoch, lastUncapturedError: { message, epoch } });
}

export function reportWebglContextLost(): void {
  if (state.webglLost) return;
  emit({ ...state, epoch: state.epoch + 1, webglLost: true });
}

export function reportWebglContextRestored(): void {
  if (!state.webglLost) return;
  emit({ ...state, webglLost: false });
}

export function dismissGpuDeviceNotice(): void {
  if (state.dismissedEpoch === state.epoch) return;
  emit({ ...state, dismissedEpoch: state.epoch });
}

/** Whether the health banner should be on screen. An active
 * WebGL context loss always shows; one-off events show until
 * dismissed. */
export function gpuDeviceNoticeVisible(s: GpuDeviceHealthState): boolean {
  if (s.webglLost) return true;
  if (s.webgpuLost && s.webgpuLost.epoch > s.dismissedEpoch) return true;
  if (s.lastUncapturedError && s.lastUncapturedError.epoch > s.dismissedEpoch) return true;
  return false;
}
