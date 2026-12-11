import React from 'react';
import { useFrame } from '@react-three/fiber';
import { resolveSharedFrameIndex } from '../lib/frameIndex';
import {
  getDeterministicRotationFrame,
  isDeterministicJobActive,
} from '../lib/sceneRotationDeterminism';

// Shared frame index driver (FIX-RESTIR-FRAME-INDEX, queue #113).
//
// The single advancing owner of the shared frame index
// (lib/frameIndex.ts). Before this unit the index was advanced by
// the two pyro volume components as a side effect of feeding their
// jitter uniform: with both mounted (raymarch + SVGF) the index
// advanced +2 per frame and consumers read different values inside
// one frame (the previous-camera retention reads before them, the
// SVGF / TAA passes after them), and in any non-pyro configuration
// nobody advanced it at all, so the index stayed at 0 and the
// ReSTIR / SVGF / TAA temporal streams saw the same frame index
// forever (their history-continuity checks were permanently
// defeated).
//
// The driver is mounted in AppScene ahead of every consumer (the
// AppScene mount-order convention the previous-camera retention
// already relies on), so within a rendered frame all consumers
// read the one value resolved here. Consumers only read
// (getSharedFrameIndex); nobody else advances.
//
// Supply rules are unchanged: while a deterministic job is active
// the published step index is adopted verbatim, and a stray live
// frame during job setup (job active, no step published yet) is
// skipped, mirroring the main sim loop's guard in
// sceneGpgpuSystem — the index advances once per legitimate frame
// at the frame boundary, never per consumer call.
export const SharedFrameIndexDriver: React.FC = () => {
  useFrame(() => {
    if (isDeterministicJobActive() && getDeterministicRotationFrame() === null) return;
    resolveSharedFrameIndex(getDeterministicRotationFrame());
  });
  return null;
};
