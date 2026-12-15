// GS-16 recovery, third stage
// (FIX-GS16-RECOVERY-U3-OFFPAGE): the flush-port slot.
//
// The autosave hook owns the one synchronous flush that
// can settle a pending edit save (debounce window and
// in-flight async run alike), and the third-stage layer
// must call it right before its automatic reload fires.
// The two sides cannot import each other: the hook's
// module graph is bundled by tests with a stubbed React
// that the recovery layer's own graph (React external
// store + the recovery machine) does not fit, and the
// layer must not depend on the hook. This slot is the
// meeting point — deliberately free of any import: the
// hook registers its flush here, the layer subscribes
// once and forwards registrations to its controller.

export type RecoveryFlushFn = () => void;

let currentFlush: RecoveryFlushFn | null = null;
const flushListeners = new Set<(fn: RecoveryFlushFn | null) => void>();

function emitFlush(): void {
  for (const listener of Array.from(flushListeners)) {
    try {
      listener(currentFlush);
    } catch {
      // A listener must never break the registration.
    }
  }
}

// Register the autosave's synchronous flush. Returns the
// unregister function. One owner at a time: a new
// registration replaces the previous one (hook remount).
export function registerRecoveryFlushPort(fn: RecoveryFlushFn): () => void {
  currentFlush = fn;
  emitFlush();
  return () => {
    if (currentFlush === fn) {
      currentFlush = null;
      emitFlush();
    }
  };
}

// Observe the slot: the listener runs immediately with
// the current value and again on every change.
export function subscribeRecoveryFlushPort(
  listener: (fn: RecoveryFlushFn | null) => void,
): () => void {
  flushListeners.add(listener);
  try {
    listener(currentFlush);
  } catch {
    // Same rule as emitFlush.
  }
  return () => {
    flushListeners.delete(listener);
  };
}
