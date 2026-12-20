import React from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { ParticleConfig } from '../types';
import { isCameraDeterminismLocked } from '../lib/cameraDeterminism';
import {
  DynResController as DynResCore,
  dynResSignature,
  loadDynResSettled,
  publishDynResSessionDpr,
  saveDynResSettled,
} from '../lib/dynres';
import { getAdaptiveDprRange } from './AppSceneCameraRig';

// Phase CX: measured dynamic resolution for the live view. Mounted
// only in the main scene (AppScene's dynResEnabled prop, set by
// AppRootLayout); embed / compare scenes keep the static DPR range
// exactly as before. The controller never runs while paused (an idle
// scene is not load), while the tab is hidden, or while a
// deterministic render job holds the camera determinism lock.
//
// Flicker fix (2026-12-20): the core locks the session DPR at the
// first determination (Plan A — later adaptations are persisted as
// learning for the next launch only), and every applied value is
// published to the session DPR store so AppScene's Canvas dpr prop
// carries it (Plan B — no more prop/controller fight). See
// lib/dynres.ts's module header.
export const DynResController: React.FC<{ config: ParticleConfig; isPlaying: boolean }> = ({ config, isPlaying }) => {
  const setDpr = useThree((s) => s.setDpr);
  const initialDpr = useThree((s) => s.viewport.dpr);
  const signature = dynResSignature(config);
  const range = getAdaptiveDprRange(config);
  const coreRef = React.useRef<DynResCore | null>(null);
  // Last learned value persisted for the current signature (Plan A:
  // after the session lock, adaptation results are written back
  // for the next launch without moving the canvas).
  const learnedRef = React.useRef<number | null>(null);
  if (coreRef.current === null) {
    const settled = loadDynResSettled()[signature];
    const core = new DynResCore(range, settled ?? initialDpr);
    // A restored settled value IS this session's determined DPR
    // (Plan A): the mount effect applies it once, and from here
    // the loop only learns.
    if (settled !== undefined) core.lockSession();
    coreRef.current = core;
    learnedRef.current = core.learnedDpr;
  }
  const stateRef = React.useRef({ signature, rangeKey: range.join('/') });
  const playingRef = React.useRef(isPlaying);
  playingRef.current = isPlaying;
  // The core owns the live DPR once it has applied a restored
  // settled value or issued a decision. Before that, an external
  // DPR (R3F resolving the dpr prop during boot) is adopted via
  // syncApplied instead of being fought.
  const authoritativeRef = React.useRef(false);

  // Mount: apply the remembered settled DPR for the opening signature
  // (the core was constructed with it; the canvas still starts at the
  // R3F default until this runs).
  React.useEffect(() => {
    const settled = loadDynResSettled()[stateRef.current.signature];
    if (settled !== undefined) {
      authoritativeRef.current = true;
      setDpr(coreRef.current!.applied);
      // Plan B: from now on the Canvas dpr prop carries this
      // value, so prop re-applications can no longer stomp it.
      publishDynResSessionDpr(coreRef.current!.applied);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Signature (or range) change: retarget from the remembered settled
  // value for the new signature. Plan A narrows when that value is
  // APPLIED: only as the session's first determination (an unlocked
  // core) — switching to a heavy preset then starts at its last
  // settled DPR instead of re-running the adaptation transient at
  // full resolution. Once the session DPR is determined, a switch
  // no longer moves the canvas; the settled value only reseeds
  // learning for the new signature, and the applied value follows
  // solely when the new range excludes it (the range clamp).
  React.useEffect(() => {
    const core = coreRef.current!;
    const rangeKey = range.join('/');
    if (stateRef.current.signature !== signature || stateRef.current.rangeKey !== rangeKey) {
      stateRef.current = { signature, rangeKey };
      const settled = loadDynResSettled()[signature];
      const appliedBefore = core.applied;
      core.retarget(range, settled ?? null);
      learnedRef.current = core.learnedDpr;
      if (!core.sessionLocked && settled !== undefined) {
        // First determination via a restored settled value.
        authoritativeRef.current = true;
        core.lockSession();
        setDpr(core.applied);
        publishDynResSessionDpr(core.applied);
      } else if (core.sessionLocked && core.applied !== appliedBefore) {
        // The new range clamped the session DPR: apply the clamp
        // (the only in-session move Plan A permits).
        setDpr(core.applied);
        publishDynResSessionDpr(core.applied);
      }
    }
  }, [signature, range, setDpr]);

  useFrame((state, delta) => {
    if (!playingRef.current) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (isCameraDeterminismLocked()) return;
    const core = coreRef.current!;
    // R3F re-applies the dpr prop on config-driven re-renders,
    // which can stomp the controller's DPR without the core
    // knowing (found at the Phase CX real-GPU gate: a restored
    // settled DPR was raised back to the range maximum ~1.5s
    // after mount and never re-applied, because the core already
    // believed it was at its floor). Once the core is
    // authoritative, re-assert its value on divergence; before
    // that, adopt the external value as the starting point.
    const actual = state.viewport.dpr;
    if (Math.abs(actual - core.applied) > 0.01) {
      if (authoritativeRef.current) {
        setDpr(core.applied);
        return;
      }
      core.syncApplied(actual);
    }
    const next = core.feed(delta * 1000);
    if (next !== null) {
      // The loop's first applied decision: it determines the
      // session DPR (the core locks itself) and is published so
      // the dpr prop carries it from here on (Plan B).
      authoritativeRef.current = true;
      setDpr(next);
      publishDynResSessionDpr(next);
      saveDynResSettled(stateRef.current.signature, next);
      learnedRef.current = next;
    } else if (core.sessionLocked && core.learnedDpr !== learnedRef.current) {
      // Plan A learning: later adaptations no longer move the
      // canvas; persist them under the current signature as the
      // next launch's starting point.
      learnedRef.current = core.learnedDpr;
      saveDynResSettled(stateRef.current.signature, core.learnedDpr);
    }
  });
  return null;
};
