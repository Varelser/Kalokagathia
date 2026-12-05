import { generateParticleData } from './particleData';
import type { AuxMode, ParticleData } from './particleData';
import type { ParticleConfig } from '../types';
import ParticleDataWorker from '../workers/particleDataWorker?worker';

let sharedWorkerInstance: Worker | null = null;
let sharedWorkerRequestId = 0;

// Worker failure handling (audit 2-5): a request whose
// Worker errors or never answers must still resolve — with
// the synchronous generation, the same fallback the
// postMessage catch below already uses — instead of leaving
// the layer silently empty forever.
const WORKER_REQUEST_TIMEOUT_MS = 30000;

interface PendingRequest {
  resolve: (data: ParticleData | null) => void;
  config: ParticleConfig;
  layerIndex: 1 | 2 | 3 | 4;
  isAux: boolean;
  auxMode: AuxMode;
  timer: ReturnType<typeof setTimeout>;
}

const sharedWorkerCallbacks = new Map<number, PendingRequest>();

function settleWithFallback(id: number): void {
  const pending = sharedWorkerCallbacks.get(id);
  if (!pending) return;
  sharedWorkerCallbacks.delete(id);
  clearTimeout(pending.timer);
  try {
    pending.resolve(generateParticleData(pending.config, pending.layerIndex, pending.isAux, pending.auxMode));
  } catch {
    pending.resolve(null);
  }
}

function getSharedWorker(): Worker {
  if (!sharedWorkerInstance) {
    sharedWorkerInstance = new ParticleDataWorker();
    sharedWorkerInstance.onmessage = (e: MessageEvent<{ id: number; data: ParticleData | null }>) => {
      const pending = sharedWorkerCallbacks.get(e.data.id);
      if (pending) {
        sharedWorkerCallbacks.delete(e.data.id);
        clearTimeout(pending.timer);
        pending.resolve(e.data.data);
      }
    };
    sharedWorkerInstance.onerror = () => {
      // The worker is wedged: settle every pending request
      // from the synchronous path and drop the instance so
      // the next request builds a fresh worker.
      for (const id of Array.from(sharedWorkerCallbacks.keys())) {
        settleWithFallback(id);
      }
      sharedWorkerInstance = null;
    };
  }
  return sharedWorkerInstance;
}

export function generateParticleDataAsync(
  config: ParticleConfig,
  layerIndex: 1 | 2 | 3 | 4,
  isAux: boolean,
  auxMode: AuxMode,
): Promise<ParticleData | null> {
  return new Promise((resolve) => {
    const id = ++sharedWorkerRequestId;
    const timer = setTimeout(() => settleWithFallback(id), WORKER_REQUEST_TIMEOUT_MS);
    sharedWorkerCallbacks.set(id, { resolve, config, layerIndex, isAux, auxMode, timer });
    try {
      getSharedWorker().postMessage({ id, config, layerIndex, isAux, auxMode });
    } catch {
      settleWithFallback(id);
    }
  });
}
