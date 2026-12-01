import React from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { getMountedSceneGeneration } from '../lib/sceneGeneration';
import { isDeterministicJobActive } from '../lib/sceneRotationDeterminism';
import { getSharedFrameIndex } from '../lib/frameIndex';
import {
  installPrevCameraDiagSurface,
  notePrevCameraFrame,
  resetPrevCameraMatrix,
  uninstallPrevCameraDiagSurface,
} from '../lib/prevCameraMatrix';

// Previous-frame camera matrix retention (Wave C, foundation
// item 9 premise 2): once per rendered frame, copies the camera
// matrices the frame is about to be drawn with into the shared
// store in lib/prevCameraMatrix.ts, where they become the next
// frame's "previous frame" snapshot for future temporal
// consumers (item-9 SVGF, the TAA period). No consumer exists
// yet; the retention renders nothing, writes nothing to the
// renderer and leaves the default render byte-identical — its
// whole per-frame cost is a few Matrix4 copies.
//
// Mount discipline differs from the gated captures on purpose:
// those mount only while their consumer stage is on, but this
// foundation has no consumer to gate on, and a previous-frame
// chain is only worth anything if it is unbroken when a
// consumer arrives. It therefore mounts unconditionally (next
// to the CameraImpulseRig whose output it records) and keeps
// the store null whenever no valid previous frame exists, so
// "no history" is always representable and consumers treat
// null as the legacy path, exactly as with lib/sceneDepth.ts.
//
// Hook position (verified against the installed
// @react-three/fiber 9.8.2 loop): subscribers run in ascending
// priority order, ties in subscription order, and the render
// happens after all of them — either the EffectComposer's
// takeover render (priority 1) or R3F's own render, which runs
// only while NO subscriber holds a positive priority
// ("If this subscription was given a priority, it takes
// rendering into its own hands"). A positive-priority hook is
// therefore unusable here: it would suppress R3F's own render
// whenever the composer is absent (transparent-background
// mode, and the first frames before PostFx mounts). This
// component instead runs at the default priority, mounted
// immediately after CameraImpulseRig so every camera writer of
// the frame has already run — drei OrbitControls updates at
// priority -1, the rig at the default priority in mount order
// before this component — and composes the VP itself from the
// camera state (projectionMatrix x inverse(matrixWorld), the
// same product the renderer forms). The store's two-step
// promotion (a sample becomes "previous" on the NEXT frame)
// is what makes a pre-render hook exact: the snapshot a
// consumer reads during frame N's render is frame N-1's
// captured state, never frame N's own.
//
// Deterministic jobs: advance() drives the same subscriber
// loop, so this hook DOES run while a job steps the scene —
// the store is therefore held explicitly invalid for the whole
// job (lib/sceneRotationDeterminism's job flag), matching the
// product rule that temporal history never enters an export,
// and the job's scene remount (generation bump) breaks the
// chain again on the first live frame after the job.
//
// Under ?diag=1 the component also installs the read-only
// window.__kaloPrevCam evidence surface (the __kaloBench gate
// pattern); inert otherwise.

export const PrevCameraMatrixCapture: React.FC = () => {
  const viewRef = React.useRef<THREE.Matrix4 | null>(null);
  const vpRef = React.useRef<THREE.Matrix4 | null>(null);
  const sizeRef = React.useRef<THREE.Vector2 | null>(null);

  const diagActive = React.useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('diag') === '1';
    } catch {
      return false;
    }
  }, []);
  React.useEffect(() => {
    if (!diagActive) return undefined;
    installPrevCameraDiagSurface();
    return () => {
      uninstallPrevCameraDiagSurface();
    };
  }, [diagActive]);

  useFrame(({ camera, gl }) => {
    if (!viewRef.current) viewRef.current = new THREE.Matrix4();
    if (!vpRef.current) vpRef.current = new THREE.Matrix4();
    if (!sizeRef.current) sizeRef.current = new THREE.Vector2();
    const view = viewRef.current;
    const vp = vpRef.current;
    // The default camera has no parent, so matrixWorld is its
    // world transform; updateMatrixWorld refreshes it from the
    // position / quaternion the frame's writers left behind
    // (the renderer would do the same during the render).
    camera.updateMatrixWorld();
    view.copy(camera.matrixWorld).invert();
    vp.multiplyMatrices(camera.projectionMatrix, view);
    const size = gl.getDrawingBufferSize(sizeRef.current);
    notePrevCameraFrame(
      {
        camera,
        generation: getMountedSceneGeneration(),
        deterministicActive: isDeterministicJobActive(),
      },
      {
        viewProjection: vp.elements,
        view: view.elements,
        projection: camera.projectionMatrix.elements,
        position: [camera.position.x, camera.position.y, camera.position.z],
        frameIndex: getSharedFrameIndex(),
        width: size.x,
        height: size.y,
      },
    );
  });

  React.useEffect(
    () => () => {
      resetPrevCameraMatrix();
    },
    [],
  );

  return null;
};
