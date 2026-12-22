// U3-1 (rigid ⇄ free two-way), D-9 / U-4 / U-5: the notice store
// for the reaction key's explicit refusal. The resolution itself is
// lib/rigidParticleReaction: resolveRigidFreeReaction, evaluated by
// the scene every frame against the frame's route; this store only
// mirrors the refusal so the panel can show it next to the toggle —
// the panel does not know the resolved engine (the config carries
// only the preference keys), so the runtime publishes it (U-5).
// null = nothing to report (key off, or the reaction stands).
import { useSyncExternalStore } from 'react';
import type { RigidFreeReactionRefusal } from './rigidParticleReaction';

let refused: RigidFreeReactionRefusal | null = null;
const listeners = new Set<() => void>();

export function setRigidFreeReactionRefusal(next: RigidFreeReactionRefusal | null): void {
  if (refused === next) return;
  refused = next;
  listeners.forEach((fn) => fn());
}

export function getRigidFreeReactionRefusal(): RigidFreeReactionRefusal | null {
  return refused;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useRigidFreeReactionRefusal(): RigidFreeReactionRefusal | null {
  return useSyncExternalStore(subscribe, getRigidFreeReactionRefusal, getRigidFreeReactionRefusal);
}
