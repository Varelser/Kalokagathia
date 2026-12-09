import React from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { isDeterministicJobActive } from '../lib/sceneRotationDeterminism';
import { noteTaaJitterPhase, resetTaaJitterPhase, taaJitterOffsetPx } from '../lib/taa';

// Sub-pixel jitter for the TAA stage (next-term plan 2, TAA
// track — AREA3 brief candidate A): once per rendered frame,
// offsets the scene camera's projection by the frame's Halton
// (2, 3) sample, within ±0.5 px, so the TAA stage's temporal
// accumulation (components/taaPass.ts) resolves the static
// image the way SSAA would. The offset is applied to the
// projection matrix only — post stages that shift the finished
// image cannot anti-alias; the jitter has to be in the scene
// draw itself.
//
// Mount and hook discipline (the PrevCameraMatrixCapture form,
// verified against the installed @react-three/fiber loop):
// the component mounts only while the TAA key stands
// (components/AppScene.tsx), immediately after
// CameraImpulseRig and immediately BEFORE
// PrevCameraMatrixCapture, and runs at the default priority.
// At that point every camera writer of the frame has run
// (OrbitControls at priority -1, the rig earlier in mount
// order), the render (the EffectComposer's priority-1 takeover
// or R3F's own) has not happened yet, and the previous-camera
// snapshot taken right after this hook therefore carries the
// JITTERED view-projection — the history's reprojection target
// is the previous frame as it was actually drawn. The TAA pass
// likewise derives the current frame's inverse view-projection
// from the still-jittered camera at composite time.
//
// Restoration: the applied offset is removed at the start of
// this hook's next invocation via updateProjectionMatrix()
// (which also makes a resize in between harmless), and on
// unmount. Between frames the camera therefore carries the
// jittered projection; readers that run before this hook in
// mount order (the HUD probe, the depth / velocity captures)
// see the clean camera, and the captures' sub-pixel asymmetry
// against the jittered colour frame is absorbed by the
// accumulation's depth-rejection tolerance and neighbourhood
// clamp (T1 design memo §2).
//
// Deterministic jobs: advance() drives the same subscriber
// loop, so this hook DOES run while a job steps the scene —
// it therefore never applies during a job (temporal history
// never enters an export, the product rule the previous-
// camera store also follows), and the phase store publishes
// null so a measurement never mistakes a job frame for a
// jittered live frame.
//
// The applied phase is published to lib/taa.ts's store so a
// measurement can state the jitter condition (the flicker
// regression lock requires the phase in the conditions).

export const TaaJitterCapture: React.FC = () => {
  const appliedRef = React.useRef(false);
  const counterRef = React.useRef(0);
  const sizeRef = React.useRef<THREE.Vector2 | null>(null);
  const liveCamera = useThree((state) => state.camera);

  useFrame(({ camera, gl }) => {
    if (appliedRef.current) {
      camera.updateProjectionMatrix();
      appliedRef.current = false;
    }
    if (isDeterministicJobActive()) {
      noteTaaJitterPhase(null);
      return;
    }
    counterRef.current += 1;
    const index = counterRef.current;
    const offset = taaJitterOffsetPx(index);
    if (!sizeRef.current) sizeRef.current = new THREE.Vector2();
    const size = gl.getDrawingBufferSize(sizeRef.current);
    const elements = camera.projectionMatrix.elements;
    elements[8] += (2 * offset.x) / Math.max(1, size.x);
    elements[9] += (2 * offset.y) / Math.max(1, size.y);
    appliedRef.current = true;
    noteTaaJitterPhase({ index, offsetX: offset.x, offsetY: offset.y });
  });

  React.useEffect(
    () => () => {
      // Unmount (the key turned off): leave the camera exactly
      // as it was found, so "off" stays bit-identical.
      if (appliedRef.current) {
        liveCamera.updateProjectionMatrix();
        appliedRef.current = false;
      }
      resetTaaJitterPhase();
    },
    [liveCamera],
  );

  return null;
};
