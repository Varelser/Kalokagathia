// Shared frame index (Wave C, foundation item 9 premise 1).
//
// One monotonically advancing frame counter for temporal
// sampling phases. The Pyro raymarch jitter is the first
// consumer (its per-frame blue-noise rotation reads this
// index); the item-9 SVGF temporal accumulation and any later
// temporal accumulation (TAA) read the same index so every
// temporal phase in a frame agrees.
//
// Supply rule (decided with the premise work): while a
// deterministic capture job is active, the render manager
// publishes the job's step index and consumers adopt it
// verbatim — the index is then a pure function of the job, so
// captures are reproducible regardless of how many live frames
// ran before. Outside a job the single advancing owner is the
// SharedFrameIndexDriver component (components/
// SharedFrameIndexDriver.tsx, FIX-RESTIR-FRAME-INDEX), which
// resolves the index once per rendered frame ahead of every
// consumer; consumers only read. (Before that unit the two pyro
// components advanced the index as a feeding side effect: +2
// per frame with both mounted, and frozen at 0 without pyro.)
// The count starts at 0 on mount / explicit reset.

let sharedFrameIndex = 0;

export function getSharedFrameIndex(): number {
  return sharedFrameIndex;
}

export function setSharedFrameIndex(next: number): void {
  sharedFrameIndex = Number.isFinite(next) ? Math.max(0, Math.floor(next)) : 0;
}

export function advanceSharedFrameIndex(): number {
  sharedFrameIndex += 1;
  return sharedFrameIndex;
}

export function resetSharedFrameIndex(): void {
  sharedFrameIndex = 0;
}

// The per-frame resolution consumers call: a published
// deterministic frame wins (and re-anchors the store so live
// rendering continues from the job's last step); otherwise the
// store advances by one.
export function resolveSharedFrameIndex(deterministicFrame: number | null): number {
  if (deterministicFrame !== null) {
    setSharedFrameIndex(deterministicFrame);
    return sharedFrameIndex;
  }
  return advanceSharedFrameIndex();
}
