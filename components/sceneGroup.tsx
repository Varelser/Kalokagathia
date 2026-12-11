import React, { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { getDeterministicRotationFrame } from '../lib/sceneRotationDeterminism';
import {
  advanceSceneAutoRotation,
  createSceneAutoRotationResetCursor,
  type SceneAutoRotationResetCursor,
} from '../lib/sceneAutoRotationReset';
import type { ParticleConfig } from '../types';

export const SceneGroup: React.FC<{ config: ParticleConfig; isPlaying: boolean; children: React.ReactNode }> = ({ config, isPlaying, children }) => {
  const groupRef = useRef<THREE.Group>(null);
  const autoRot = useRef({ x: 0, y: 0 });
  const resetCursor = useRef<SceneAutoRotationResetCursor | null>(null);

  useFrame(() => {
    // The accumulation itself lives in lib/sceneAutoRotationReset
    // (advanceSceneAutoRotation): deterministic frames derive the
    // value from the job's step index, live frames accumulate
    // while playing, and a recipe / link application restarts the
    // accumulation from zero through the reset channel.
    const cursor = resetCursor.current ?? (resetCursor.current = createSceneAutoRotationResetCursor());
    advanceSceneAutoRotation(autoRot.current, cursor, {
      rotationSpeedX: config.rotationSpeedX,
      rotationSpeedY: config.rotationSpeedY,
      isPlaying,
      detFrame: getDeterministicRotationFrame(),
    });
    if (groupRef.current) {
      groupRef.current.rotation.x = config.manualRotationX + autoRot.current.x;
      groupRef.current.rotation.y = config.manualRotationY + autoRot.current.y;
      groupRef.current.rotation.z = config.manualRotationZ;
    }
  });

  return <group ref={groupRef}>{children}</group>;
};
