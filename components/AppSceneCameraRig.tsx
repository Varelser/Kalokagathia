import React from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { ParticleConfig } from '../types';
import { getConfigPerformanceScore } from '../lib/performanceHints';
import { isCameraDeterminismLocked } from '../lib/cameraDeterminism';
import { getBurstDriveEnergy } from './sceneBurstDrive';
import { orthoZoomForDistance } from '../lib/hudState';
import { audioSceneOutputSum } from '../lib/audioSceneGraph';
import { applySceneEnvIntensityToMaterials, createPmremEnvironmentFromEquirect, resolveIblEnvironment, shouldApplySceneEnvironment } from '../lib/iblEnvironment';
import type { SceneAudioRef } from './AppSceneTypes';

function getQualityDprRange(quality: ParticleConfig['renderQuality']) {
  if (quality === 'draft') return [1, 1.25] as [number, number];
  if (quality === 'cinematic') return [1, 2] as [number, number];
  return [1, 1.5] as [number, number];
}

export function getAdaptiveDprRange(config: ParticleConfig) {
  const [minDpr, maxDpr] = getQualityDprRange(config.renderQuality);
  const score = getConfigPerformanceScore(config);
  if (score >= 10) return [1, Math.min(1.1, maxDpr)] as [number, number];
  if (score >= 7) return [1, Math.min(1.25, maxDpr)] as [number, number];
  if (score >= 5) return [minDpr, Math.min(1.35, maxDpr)] as [number, number];
  return [minDpr, maxDpr] as [number, number];
}

export function shouldUseAntialias(config: ParticleConfig) {
  return config.renderQuality !== 'draft' && getConfigPerformanceScore(config) < 7.5;
}

function getDefaultCameraPosition(config: ParticleConfig) {
  if (config.viewMode === 'orthographic') {
    return new THREE.Vector3(0, 0, 500);
  }
  return new THREE.Vector3(0, 0, config.cameraDistance + 200);
}

/**
 * REVIEW2-ZOOM-FIX: the rig offset as it exists in the camera
 * NOW. Between the write-back that applied the offset and the
 * adoption that subtracts it, OrbitControls may have rotated
 * the camera around the target (the damping tail), which
 * rotates the offset with it; subtracting the offset as written
 * would leave a residual of (rotation - identity) x offset in
 * the base every frame. Rotating the recorded offset by the
 * swing the camera direction made around the target in the
 * meantime makes the subtraction exact for a pure rotation,
 * and a no-op for dollies / pans (direction unchanged).
 */
function rotateRigOffset(
  offset: THREE.Vector3,
  fromPosition: THREE.Vector3,
  toPosition: THREE.Vector3,
  target: THREE.Vector3,
): THREE.Vector3 {
  const fromDir = fromPosition.clone().sub(target);
  const toDir = toPosition.clone().sub(target);
  if (fromDir.lengthSq() < 1e-8 || toDir.lengthSq() < 1e-8) {
    return offset.clone();
  }
  const swing = new THREE.Quaternion().setFromUnitVectors(fromDir.normalize(), toDir.normalize());
  return offset.clone().applyQuaternion(swing);
}

export const SceneBackgroundSync: React.FC<{
  backgroundColor: ParticleConfig['backgroundColor'];
  /** Stream mode (Phase 8): keep the framebuffer transparent — no
   *  scene background, clear alpha 0 — so a compositor (OBS) can lay
   *  the canvas over other sources. */
  transparentBackground?: boolean;
  /** Stream chroma variants: solid background colour in place of the
   *  config tone. */
  backgroundOverrideColor?: string;
  /** Horizon background (Phase I): while a gradient / image
   *  background is active, components/HorizonBackground.tsx owns
   *  scene.background; this sync then only keeps the renderer's
   *  clear colour on the legacy colour (the fallback seen before
   *  the background texture is ready, and the letterbox base). */
  horizonActive?: boolean;
}> = ({ backgroundColor, transparentBackground = false, backgroundOverrideColor, horizonActive = false }) => {
  const { gl, scene } = useThree();

  React.useEffect(() => {
    if (transparentBackground) {
      gl.setClearColor(0x000000, 0);
      scene.background = null;
      return;
    }
    const color = new THREE.Color(backgroundOverrideColor ?? backgroundColor);
    gl.setClearColor(color, 1);
    if (!horizonActive) {
      scene.background = color;
    }
  }, [backgroundColor, backgroundOverrideColor, gl, horizonActive, scene, transparentBackground]);

  return null;
};

export const SceneEnvironmentSync: React.FC<{ config: ParticleConfig }> = ({ config }) => {
  const { gl, scene } = useThree();
  const handleRef = React.useRef<ReturnType<typeof createPmremEnvironmentFromEquirect>>(null);
  const sourceRef = React.useRef<unknown>(null);
  const intensity = config.gpgpuSceneEnvIntensity ?? 0;

  React.useEffect(() => {
    // Intensity 0 (default): never wire scene.environment — the
    // v1.97.0 state. Any previously created PMREM target is freed.
    if (!shouldApplySceneEnvironment(intensity)) {
      handleRef.current?.dispose();
      handleRef.current = null;
      sourceRef.current = null;
      if (scene.environment) scene.environment = null;
      return;
    }
    const env = resolveIblEnvironment(config);
    if (!env.texture) return;
    if (sourceRef.current !== env.texture || !handleRef.current) {
      handleRef.current?.dispose();
      handleRef.current = createPmremEnvironmentFromEquirect(gl, env.texture);
      sourceRef.current = env.texture;
    }
    if (handleRef.current) {
      scene.environment = handleRef.current.texture;
      applySceneEnvIntensityToMaterials(scene, intensity);
    }
  }, [config, gl, intensity, scene]);

  // Materials mount after the effect above; re-apply the intensity
  // periodically while active so late-mounted Standard materials
  // pick it up. Inert (early return) at intensity 0.
  const frameRef = React.useRef(0);
  useFrame(() => {
    if (!shouldApplySceneEnvironment(intensity)) return;
    frameRef.current += 1;
    if (frameRef.current % 30 === 0) applySceneEnvIntensityToMaterials(scene, intensity);
  });

  React.useEffect(() => () => {
    handleRef.current?.dispose();
    handleRef.current = null;
  }, []);

  return null;
};

export const CameraImpulseRig: React.FC<{
  audioRef: SceneAudioRef;
  config: ParticleConfig;
  controlsRef: React.MutableRefObject<OrbitControlsImpl | null>;
  isInteractingRef: React.MutableRefObject<boolean>;
  isPlaying: boolean;
}> = ({ audioRef, config, controlsRef, isInteractingRef, isPlaying }) => {
  const { camera } = useThree();
  const basePositionRef = React.useRef(getDefaultCameraPosition(config));
  const baseTargetRef = React.useRef(new THREE.Vector3(0, 0, 0));
  const baseFovRef = React.useRef('fov' in camera ? camera.fov : 50);
  const baseZoomRef = React.useRef('zoom' in camera ? camera.zoom : 1);
  const baseModeRef = React.useRef(config.viewMode);
  const baseDistanceRef = React.useRef(config.cameraDistance);
  const initializedRef = React.useRef(false);
  // End-of-frame camera state as left by this rig. OrbitControls runs a
  // mouse-wheel dolly's start and end inside a single event task, so
  // isInteractingRef is already false again when the next frame runs and
  // the dolly was never adopted into the base refs — the impulse
  // write-back below then silently restored the pre-zoom distance every
  // frame (drag rotation survived only because it spans many frames).
  // Comparing the live camera against what the rig last applied detects
  // any move the rig did not make itself (wheel / pinch dolly, ortho
  // zoom, manual-mode moves) so it can be adopted as the new base.
  const lastAppliedPositionRef = React.useRef(new THREE.Vector3());
  const lastAppliedZoomRef = React.useRef(1);
  const hasLastAppliedRef = React.useRef(false);
  // REVIEW2-ZOOM-FIX (main finding): the offset this rig itself
  // applied in its most recent write-back (position delta, fov
  // delta, ortho zoom delta). OrbitControls damping keeps moving
  // the camera for ~1-2s after a drag ends, so the adoption below
  // fired on every one of those frames — and it adopted the
  // camera position INCLUDING the offset the rig had written the
  // frame before, then wrote the offset on top again. The
  // offset's radial component therefore accumulated frame by
  // frame and the orbit radius walked (measured: 77 consecutive
  // adoption frames, base radius 270.4 -> 993.6). Adoption now
  // subtracts exactly the rig's own last-applied offset before
  // taking the camera state as the new base, so only moves the
  // rig did not make are adopted. Damping, the impulse/drift
  // look and wheel/pinch adoption are unchanged.
  const lastRigOffsetRef = React.useRef(new THREE.Vector3());
  const lastRigFovOffsetRef = React.useRef(0);
  const lastRigZoomOffsetRef = React.useRef(0);

  useFrame(({ clock }) => {
    if (config.cameraControlMode === 'manual') {
      return;
    }
    if (isCameraDeterminismLocked()) {
      // Deterministic export in progress (Phase G): pin the camera to the
      // config's canonical framing — the position / target a fresh load
      // shows — and apply no impulse, drift or fov terms. The rig's normal
      // time source (clock.getElapsedTime()) is wall-clock driven, so
      // without this pin identical exports rendered from different camera
      // distances run to run. The base refs are re-synced to the canonical
      // values so the first live frame after the job does not snap.
      const canonical = getDefaultCameraPosition(config);
      basePositionRef.current.copy(canonical);
      baseTargetRef.current.set(0, 0, 0);
      baseModeRef.current = config.viewMode;
      baseDistanceRef.current = config.cameraDistance;
      initializedRef.current = true;
      camera.position.copy(canonical);
      if (controlsRef.current) {
        controlsRef.current.target.set(0, 0, 0);
        controlsRef.current.update();
      } else {
        camera.lookAt(0, 0, 0);
      }
      if ('fov' in camera && config.viewMode !== 'orthographic') {
        const canonicalFov = config.perspective / 20;
        if (Math.abs(camera.fov - canonicalFov) > 1e-6) {
          camera.fov = canonicalFov;
          camera.updateProjectionMatrix();
        }
        baseFovRef.current = canonicalFov;
      } else if ('zoom' in camera && config.viewMode === 'orthographic') {
        const canonicalZoom = orthoZoomForDistance(config.cameraDistance);
        if (Math.abs(camera.zoom - canonicalZoom) > 1e-6) {
          camera.zoom = canonicalZoom;
          camera.updateProjectionMatrix();
        }
        baseZoomRef.current = canonicalZoom;
      }
      // The canonical pin above leaves no rig offset in the
      // camera; clear the recorded offsets so the first live
      // adoption after the job does not subtract a stale one.
      lastRigOffsetRef.current.set(0, 0, 0);
      lastRigFovOffsetRef.current = 0;
      lastRigZoomOffsetRef.current = 0;
      lastAppliedPositionRef.current.copy(camera.position);
      if ('zoom' in camera) lastAppliedZoomRef.current = camera.zoom;
      hasLastAppliedRef.current = true;
      return;
    }
    const t = clock.getElapsedTime();
    const controls = controlsRef.current;
    const impulse = config.cameraImpulseStrength;
    const cameraAudioInput = config.audioEnabled
      ? audioSceneOutputSum(config, audioRef.current, 'camera') * config.audioCameraScale
      : 0;
    const burstEnergy = getBurstDriveEnergy(config, t, isPlaying, config.audioEnabled ? audioSceneOutputSum(config, audioRef.current, 'burst') * config.audioBurstScale : 0);
    // Adopt any camera move the rig did not make itself (see
    // lastAppliedPositionRef above): wheel and pinch zoom, ortho zoom
    // and manual-mode moves all land in the one base position / base
    // distance the rig respects, instead of being overwritten by the
    // impulse write-back below.
    const externallyMoved =
      hasLastAppliedRef.current &&
      !isInteractingRef.current &&
      (camera.position.distanceToSquared(lastAppliedPositionRef.current) > 1e-4 ||
        ('zoom' in camera && Math.abs(camera.zoom - lastAppliedZoomRef.current) > 1e-6));
    const modeChanged = baseModeRef.current !== config.viewMode;
    const distanceChanged = Math.abs(baseDistanceRef.current - config.cameraDistance) > 0.001;
    const needsSync =
      !initializedRef.current ||
      isInteractingRef.current ||
      externallyMoved ||
      modeChanged ||
      distanceChanged;
    if (needsSync) {
      const wasInitialized = initializedRef.current;
      initializedRef.current = true;
      if (config.cameraControlMode === 'auto') {
        basePositionRef.current.copy(getDefaultCameraPosition(config));
        if ('fov' in camera) baseFovRef.current = camera.fov - lastRigFovOffsetRef.current;
        if ('zoom' in camera) baseZoomRef.current = camera.zoom - lastRigZoomOffsetRef.current;
      } else if (distanceChanged && wasInitialized && !modeChanged && !isInteractingRef.current) {
        // REVIEW2-ZOOM-FIX (finding 2): a pure cameraDistance
        // change (rail buttons, the distance slider, a preset)
        // must move the camera along its current view direction,
        // not adopt wherever the camera happens to be. Until now
        // this sync adopted camera.position wholesale — and
        // because drei re-applied the PerspectiveCamera position
        // prop on the same change, the adopted position was the
        // front-axis default and the user's viewpoint snapped
        // to the front. Rescale the base position around the
        // base target to the new canonical radius instead; the
        // direction (the user's viewpoint) is preserved.
        if (config.viewMode === 'orthographic') {
          basePositionRef.current.copy(camera.position).sub(rotateRigOffset(
            lastRigOffsetRef.current,
            lastAppliedPositionRef.current,
            camera.position,
            controls?.target ?? baseTargetRef.current,
          ));
          baseZoomRef.current = orthoZoomForDistance(config.cameraDistance);
        } else {
          const direction = basePositionRef.current.clone().sub(baseTargetRef.current);
          if (direction.length() > 1e-6) {
            direction.normalize();
            basePositionRef.current
              .copy(baseTargetRef.current)
              .addScaledVector(direction, config.cameraDistance + 200);
          } else {
            basePositionRef.current.copy(getDefaultCameraPosition(config));
          }
          if ('zoom' in camera) baseZoomRef.current = camera.zoom - lastRigZoomOffsetRef.current;
        }
        if ('fov' in camera) baseFovRef.current = camera.fov - lastRigFovOffsetRef.current;
      } else {
        // General adoption: take the camera state minus the
        // offset this rig applied itself (see lastRigOffsetRef
        // above), so damping-tail frames adopt the controls'
        // move only and the orbit radius no longer walks.
        basePositionRef.current.copy(camera.position).sub(rotateRigOffset(
          lastRigOffsetRef.current,
          lastAppliedPositionRef.current,
          camera.position,
          controls?.target ?? baseTargetRef.current,
        ));
        if ('fov' in camera) baseFovRef.current = camera.fov - lastRigFovOffsetRef.current;
        if ('zoom' in camera) baseZoomRef.current = camera.zoom - lastRigZoomOffsetRef.current;
      }
      baseTargetRef.current.copy(controls?.target ?? new THREE.Vector3(0, 0, 0));
      baseModeRef.current = config.viewMode;
      baseDistanceRef.current = config.cameraDistance;
      // The recorded offsets are now consumed into the base;
      // the write-back below records fresh ones.
      lastRigOffsetRef.current.set(0, 0, 0);
      lastRigFovOffsetRef.current = 0;
      lastRigZoomOffsetRef.current = 0;
    }
    if ((impulse <= 0 && config.cameraBurstBoost <= 0) || isInteractingRef.current) {
      lastAppliedPositionRef.current.copy(camera.position);
      if ('zoom' in camera) lastAppliedZoomRef.current = camera.zoom;
      hasLastAppliedRef.current = true;
      return;
    }
    const audioBoost = cameraAudioInput;
    const rawStrength = impulse * (1 + audioBoost * 0.65) + burstEnergy * config.cameraBurstBoost * 0.55;
    const strength = THREE.MathUtils.clamp(rawStrength, 0, 2);
    const speed = Math.max(0.05, config.cameraImpulseSpeed) * (isPlaying ? 1 : 0.25);
    const drift = config.cameraImpulseDrift;
    camera.position.copy(basePositionRef.current);
    camera.position.x += Math.sin(t * speed) * strength * 28;
    camera.position.y += Math.cos(t * speed * 0.83) * strength * 18;
    // FIX-R3-CAMERA-DRIFT (integrated in the base while this unit
    // was in flight; preserved by REVIEW2-ZOOM-FIX): the z term is
    // gated by the impulse strength, multiplied into the existing
    // drift term (strength * drift * 60). It previously used the
    // drift key alone, so the camera wandered ±12 units in z even
    // at impulse strength 0 (the shipped default) — the perpetual
    // slow zoom breathing behind the sphere particle flicker. At
    // strength 0 the camera is now fully still; the drift key
    // keeps its original role as the front-back amount, so at
    // strength 1 and the default drift 0.2 the z amplitude stays
    // on the conventional ±12 scale.
    camera.position.z += Math.sin(t * speed * 0.47) * strength * drift * 60;
    // REVIEW2-ZOOM-FIX: record exactly what this write-back
    // applied (position minus the base it was written on) so the
    // next adoption can subtract it again.
    lastRigOffsetRef.current.set(
      camera.position.x - basePositionRef.current.x,
      camera.position.y - basePositionRef.current.y,
      camera.position.z - basePositionRef.current.z,
    );
    if (controls) {
      controls.target.copy(baseTargetRef.current);
      controls.update();
    } else {
      camera.lookAt(baseTargetRef.current);
    }
    if ('fov' in camera && config.viewMode !== 'orthographic') {
      camera.fov = baseFovRef.current + Math.sin(t * speed * 0.6) * strength * 0.8;
      camera.updateProjectionMatrix();
      lastRigFovOffsetRef.current = camera.fov - baseFovRef.current;
      lastRigZoomOffsetRef.current = 0;
    } else if ('zoom' in camera && config.viewMode === 'orthographic') {
      // The floor only guards against a non-positive zoom while
      // the drift term oscillates; the canonical range itself
      // (0.3..150) arrives via baseZoomRef / orthoZoomForDistance.
      // The pre-fix floor of 1 froze the real framing past
      // distance 1500 (REVIEW2-ZOOM-FIX, finding 4).
      // FIX-R3-CAMERA-DRIFT gates this oscillation by the impulse
      // strength (strength * drift * 0.6), as in the base; the
      // floor is 0.05 instead of the base's 1 so the zoom can
      // follow baseZoom below 1 across the full distance range
      // (REVIEW2-ZOOM-FIX finding 4 — at distance 5000 the
      // canonical zoom is 0.3 and a floor of 1 pinned it there).
      camera.zoom = Math.max(0.05, baseZoomRef.current + Math.sin(t * speed * 0.6) * strength * drift * 0.6);
      camera.updateProjectionMatrix();
      lastRigZoomOffsetRef.current = camera.zoom - baseZoomRef.current;
      lastRigFovOffsetRef.current = 0;
    }
    lastAppliedPositionRef.current.copy(camera.position);
    if ('zoom' in camera) lastAppliedZoomRef.current = camera.zoom;
    hasLastAppliedRef.current = true;
  });

  return null;
};
