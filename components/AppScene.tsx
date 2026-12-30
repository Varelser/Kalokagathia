import React from 'react';
import { Canvas, extend, useFrame } from '@react-three/fiber';
import { OrbitControls, OrthographicCamera, PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { ScreenOverlay, ScreenshotManager } from './scenePrimitives';
import { DeterministicRenderManager } from './DeterministicRenderManager';
import { noteSceneGenerationMounted, useSceneGeneration } from '../lib/sceneGeneration';
import { useSafeMode } from '../lib/safeMode';
import { getDynResSessionDpr, subscribeDynResSessionDpr } from '../lib/dynres';
import { installBenchSurface, pushBenchFrame, uninstallBenchSurface } from '../lib/benchPack';
import { armGpuTimestampDiag, disarmGpuTimestampDiag } from '../lib/gpuTimestampDiag';
import { armGpuStateAccounting, disarmGpuStateAccounting } from '../lib/gpuStateAccounting';
import { orthoZoomForDistance } from '../lib/hudState';
import {
  flushRecoveryViewpoint,
  noteRecoveryViewpoint,
  registerRecoveryViewpointPort,
  type RecoveryViewpoint,
} from '../lib/gpgpuRecoveryStage3';

/**
 * Bench probe (Phase 15, Abyssal C): under ?diag=1 only, feeds
 * frame times to the shared bench collector and installs the
 * window.__kaloBench evidence surface. Inert otherwise.
 */
const BenchProbe: React.FC = () => {
  const active = React.useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('diag') === '1';
    } catch {
      return false;
    }
  }, []);
  React.useEffect(() => {
    if (!active) return undefined;
    installBenchSurface();
    // Stage-2 audit C2: arm WebGPU timestamp-query step timing
    // for exactly the lifetime of this diag surface. Inert on
    // devices without the feature (the timer is null there).
    armGpuTimestampDiag();
    // CAND43-PREMISE-ACCOUNTING: arm the input-arrival sampler
    // for exactly the lifetime of this diag surface. The state
    // registry itself is always live; only sampling is gated.
    armGpuStateAccounting();
    // REVIEW2-S5-CLEANUP (E-6): remove the surface again when
    // the probe unmounts — it must not outlive the scene.
    return () => {
      disarmGpuTimestampDiag();
      disarmGpuStateAccounting();
      uninstallBenchSurface();
    };
  }, [active]);

  // PERFKIT-01: extended perf kit (gate protocol, LoAF / longtask
  // observation, GPU timer helpers) for diag sessions only. Loaded
  // via dynamic import so it never enters the initial chunk, and
  // non-diag sessions never fetch or run it. The kit reads the bench
  // through its __kaloBench adapter and installs its own surface as
  // window.__kaloPerfKit — separate from __kaloBench, which STAGE2-C2
  // (gpuTiming) and STAGE2-C3 (loafReport) extend; see the PERFKIT-01
  // manifest's merge notes.
  React.useEffect(() => {
    if (!active) return undefined;
    let cleanup: (() => void) | null = null;
    let disposed = false;
    void import('../lib/perfKit/perf-kit')
      .then((kit) => {
        if (disposed) return;
        const longFrames = kit.observeLongFrames();
        // GPUTIMER-02: arm WebGL2 per-span timing for exactly the
        // lifetime of this diag surface (the WebGPU sibling is
        // armed in the effect above). Inert where the timer-query
        // extension is unavailable, and the span call sites issue
        // no GL calls at all while unarmed.
        kit.armWebGL2SpanDiag();
        const w = window as unknown as { __kaloPerfKit?: unknown };
        w.__kaloPerfKit = {
          bench: kit.attachKaloBench(),
          longFrames,
          gateMeasure: kit.gateMeasure,
        };
        cleanup = () => {
          kit.disarmWebGL2SpanDiag();
          longFrames.disconnect();
          delete w.__kaloPerfKit;
        };
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      if (cleanup) cleanup();
    };
  }, [active]);
  useFrame((_, delta) => {
    if (active) pushBenchFrame(delta * 1000);
  });
  return null;
};
import { CameraImpulseRig, getAdaptiveDprRange, SceneBackgroundSync, SceneEnvironmentSync, shouldUseAntialias } from './AppSceneCameraRig';
import { HorizonBackground } from './HorizonBackground';
import { TerrainMesh } from './TerrainMesh';
import { ObjMesh } from './ObjMesh';
import { isHorizonActive, isHorizonSuppressed } from '../lib/horizonBackground';
import { AppSceneLayerContent } from './AppSceneLayerContent';
import { EMPTY_PYRO_GRID_FOG_FEED, type PyroGridFogFeed } from '../lib/pyroGrid';
import { AppScenePostFx } from './AppScenePostFx';
import { SceneDepthCapture } from './SceneDepthCapture';
import { PrevCameraMatrixCapture } from './PrevCameraMatrixCapture';
import { SharedFrameIndexDriver } from './SharedFrameIndexDriver';
import { TaaJitterCapture } from './TaaJitterCapture';
import { OitAccumulationCapture } from './OitAccumulationCapture';
import { LightShadowCapture } from './LightShadowCapture';
import { ParticleVelocityCapture } from './ParticleVelocityCapture';
import { SplatNormalCapture } from './SplatNormalCapture';
import { DofTrackCapture } from './DofTrackCapture';
import { motionBlurOn } from '../lib/motionBlur';
import { svgfOn } from '../lib/svgf';
import { taaOn } from '../lib/taa';
import { dofTrackOn } from '../lib/dofTracking';
import { DynResController } from './DynResController';
import { HudCameraProbe } from './AppSceneHudProbe';
import { useAppSceneTemporalConfig } from './useAppSceneTemporalConfig';
import type { AppSceneProps } from './AppSceneTypes';
import type { ParticleConfig } from '../types';

// Perf stage 5: startup milestones from inside the render loop. The first
// rendered frame releases index.html's static poster (crossfade), and a
// few frames later the parent mounts PostFx — the first paint skips the
// EffectComposer cost entirely, and its compile hitch lands while the
// poster is still fading out.
const StartupFrameSignals: React.FC<{ onFxReady: () => void }> = ({ onFxReady }) => {
  const framesRef = React.useRef(0);
  const firstSentRef = React.useRef(false);
  const fxSentRef = React.useRef(false);
  useFrame(() => {
    framesRef.current += 1;
    if (!firstSentRef.current) {
      firstSentRef.current = true;
      window.dispatchEvent(new Event('kalokagathia:first-frame'));
    }
    if (!fxSentRef.current && framesRef.current >= 8) {
      fxSentRef.current = true;
      onFxReady();
    }
  });
  return null;
};

extend({
  InstancedMesh: THREE.InstancedMesh,
  ShaderMaterial: THREE.ShaderMaterial,
  Group: THREE.Group,
  LineSegments: THREE.LineSegments,
  PlaneGeometry: THREE.PlaneGeometry,
  BufferGeometry: THREE.BufferGeometry,
});

export const AppScene: React.FC<AppSceneProps> = React.memo(({
  audioRef,
  config,
  interLayerContactAmount,
  isPlaying,
  isSequencePlaying,
  rendererRef,
  saveTrigger,
  sequenceStepProgress,
  pointCloudCaptureRef,
  transparentBackground = false,
  backgroundOverrideColor,
  dynResEnabled = false,
  deterministicRenderEnabled = true,
  stateCacheFrameProviderEnabled = true,
}) => {
  const controlsRef = React.useRef<OrbitControlsImpl | null>(null);
  const isInteractingRef = React.useRef(false);
  const metaballPosRef = React.useRef<Float32Array | null>(null);
  // Phase CB: Pyro grid fog feed — written by the GPGPU system,
  // read by the volume-fog layers (both live below in
  // AppSceneLayerContent).
  const pyroFeedRef = React.useRef<PyroGridFogFeed>(EMPTY_PYRO_GRID_FOG_FEED);

  const effectiveConfig = useAppSceneTemporalConfig(config, isPlaying, audioRef, isSequencePlaying);
  // REVIEW2-ZOOM-FIX (finding 2): the PerspectiveCamera position
  // prop must be constant while the view mode stays the same.
  // drei re-applies a changed position prop to the live camera,
  // so feeding it `cameraDistance + 200` teleported the camera
  // back to the front axis on every rail/slider zoom change (the
  // rig then adopted that position — see AppSceneCameraRig).
  // The mount position is captured once per view-mode entry;
  // distance changes after that are the rig's job (it rescales
  // the base position around the target, keeping the user's
  // viewpoint direction).
  const cameraMountPositionRef = React.useRef<{ viewMode: ParticleConfig['viewMode']; position: [number, number, number] } | null>(null);
  if (cameraMountPositionRef.current === null || cameraMountPositionRef.current.viewMode !== effectiveConfig.viewMode) {
    cameraMountPositionRef.current = {
      viewMode: effectiveConfig.viewMode,
      position: [0, 0, effectiveConfig.cameraDistance + 200],
    };
  }
  const cameraMountPosition = cameraMountPositionRef.current.position;
  const sceneGeneration = useSceneGeneration();
  React.useEffect(() => {
    noteSceneGenerationMounted(sceneGeneration);
  }, [sceneGeneration]);
  // Third-stage viewpoint port (FIX-GS16-RECOVERY-U3-OFFPAGE):
  // the live viewpoint's real values live only in the camera
  // and the controls (U0a inventory), so the main scene
  // registers closures over them with the recovery layer —
  // read for the standing snapshot the layer keeps
  // page-outside, apply for the handover viewpoint a reload
  // carried back. The camera rig adopts camera moves it did
  // not cause into its base state, so an applied viewpoint
  // becomes the scene's viewpoint as-is. Display-only
  // preview scenes (stateCacheFrameProviderEnabled ===
  // false) never register, mirroring the sim-time port.
  React.useEffect(() => {
    if (stateCacheFrameProviderEnabled === false) return undefined;
    const unregisterViewpointPort = registerRecoveryViewpointPort({
      read: (): RecoveryViewpoint | null => {
        const controls = controlsRef.current;
        if (!controls) return null;
        const cam = controls.object as THREE.PerspectiveCamera;
        return {
          position: [cam.position.x, cam.position.y, cam.position.z],
          target: [controls.target.x, controls.target.y, controls.target.z],
          fov: typeof cam.fov === 'number' ? cam.fov : null,
          zoom: typeof cam.zoom === 'number' ? cam.zoom : null,
        };
      },
      apply: (v: RecoveryViewpoint): boolean => {
        const controls = controlsRef.current;
        if (!controls) return false;
        const cam = controls.object as THREE.PerspectiveCamera;
        cam.position.set(v.position[0], v.position[1], v.position[2]);
        controls.target.set(v.target[0], v.target[1], v.target[2]);
        if (v.fov !== null && typeof cam.fov === 'number') cam.fov = v.fov;
        if (v.zoom !== null && typeof cam.zoom === 'number') cam.zoom = v.zoom;
        cam.updateProjectionMatrix();
        controls.update();
        return true;
      },
    });
    // The note / flush triggers ride the controls' own
    // events ('change' while a gesture moves the camera,
    // 'end' when it settles) rather than the JSX props:
    // the props carry the interaction-state wiring and
    // stay byte-identical to their prior form.
    const controls = controlsRef.current;
    const onViewpointChange = (): void => { noteRecoveryViewpoint(); };
    const onViewpointEnd = (): void => { flushRecoveryViewpoint(); };
    if (controls) {
      controls.addEventListener('change', onViewpointChange);
      controls.addEventListener('end', onViewpointEnd);
    }
    return () => {
      if (controls) {
        controls.removeEventListener('change', onViewpointChange);
        controls.removeEventListener('end', onViewpointEnd);
      }
      unregisterViewpointPort();
    };
  }, [stateCacheFrameProviderEnabled]);
  const safeMode = useSafeMode();
  const adaptiveDpr = React.useMemo(() => {
    const range = getAdaptiveDprRange(effectiveConfig);
    // Safe mode (Phase 15): the ladder's pixel cap scales the
    // range maximum down; level 0 leaves the range untouched.
    if (safeMode.step.pixCap >= 1) return range;
    return [range[0], Math.max(0.5, range[1] * safeMode.step.pixCap)] as [number, number];
  }, [effectiveConfig, safeMode.step.pixCap]);
  // Flicker fix, Plan B (lib/dynres.ts): once the DynRes
  // controller has determined the session DPR it publishes it, and
  // the Canvas dpr prop below carries that exact value — an R3F
  // prop re-application on config-driven re-renders then sets the
  // value already applied instead of stomping it back to the
  // range maximum (the 1.5 <-> settled oscillation). Before the
  // first publication, and in scenes without the controller, the
  // prop is the adaptive range exactly as before.
  const sessionDpr = React.useSyncExternalStore(subscribeDynResSessionDpr, getDynResSessionDpr, () => null);
  const antialias = React.useMemo(() => shouldUseAntialias(effectiveConfig), [effectiveConfig]);
  // Perf stage 5: PostFx mounts only after the first frames have rendered
  // without it (see StartupFrameSignals).
  const [fxReady, setFxReady] = React.useState(false);
  const handleFxReady = React.useCallback(() => {
    setFxReady(true);
    window.dispatchEvent(new Event('kalokagathia:fx-ready'));
  }, []);

  // Stream chroma variants key against this colour everywhere the
  // config tone would normally show (background, clear, fog tint);
  // undefined in every other mode, where the config tone rules.
  // Kinetix Color (B2): a non-empty backgroundHex overrides the tone
  // for the rendered surface only; tone logic elsewhere (contrast
  // normalisation, blend selection) still follows backgroundColor.
  const sceneBackgroundColor = backgroundOverrideColor ?? (effectiveConfig.backgroundHex || effectiveConfig.backgroundColor);
  // Horizon background (Phase I): gradient / image backgrounds own
  // scene.background (as a texture) while active. Stream surfaces
  // suppress Horizon entirely — the transparent variant must stay a
  // clean matte and the solid variants key against their override
  // colour. With the default 'solid' mode this is always false and
  // the background wiring below is the legacy path exactly.
  const horizonActive = !isHorizonSuppressed(transparentBackground, backgroundOverrideColor) && isHorizonActive(effectiveConfig);

  return (
    <Canvas
      gl={{ preserveDrawingBuffer: true, antialias, alpha: transparentBackground, powerPreference: 'high-performance' }}
      dpr={(dynResEnabled ? sessionDpr : null) ?? adaptiveDpr}
      onCreated={({ gl }) => {
        if (transparentBackground) {
          gl.setClearColor(0x000000, 0);
        } else {
          gl.setClearColor(new THREE.Color(sceneBackgroundColor));
        }
        rendererRef.current = gl;
      }}
    >
      <BenchProbe />
      {/* UI shell stage 4: read-only camera observation for the
          auto-dismiss HUD's zoom channel. Never writes the camera
          or the controls (see AppSceneHudProbe). */}
      <HudCameraProbe controlsRef={controlsRef} />
      <SceneEnvironmentSync config={effectiveConfig} />
      {/* Scene depth base (Phase 16 stage 1): mounted only while
          the depth occlusion strength is positive; at the default
          0 nothing is captured and the render is unchanged.
          Layer 1 WP7 Phase B: the LightVolume depth-intersection
          strength mounts it too (same capture, same store); with
          both strengths at their default 0 the mount set is
          unchanged. Wave C item 6 stage 1 (K6-7): the OIT key
          mounts it too, so the accumulation variant fragments
          of stage 2 always find a depth source while OIT
          stands; at the default off the mount set is unchanged.
          Wave C item 9 body (WC-KI9P2 remainder): the SVGF
          temporal denoise key mounts it too — the stage reads
          the depth for reprojection and its à-trous guide; at
          the default off the mount set is unchanged.
          Next-term plan 2 (TAA track): the TAA key mounts it
          too — the stage reads the depth for reprojection and
          its disocclusion rejection; at the default off the
          mount set is unchanged. UE5 #12: the depth collider
          key mounts it too — the capture publishes the camera
          snapshot the collider reconstructs its surfaces
          with; at the default off the mount set is
          unchanged. */}
      {(effectiveConfig.gpgpuDepthOcclusion > 0 || effectiveConfig.gpgpuLightVolumeDepthIntersect > 0 || effectiveConfig.gpgpuOitEnabled || svgfOn(effectiveConfig) || taaOn(effectiveConfig) || effectiveConfig.gpgpuDepthCollisionEnabled) && <SceneDepthCapture />}
      {/* Weighted Blended OIT accumulation base (Wave C, item 6
          stage 1): mounted only while the OIT key stands; at the
          default off nothing is allocated, the composite store
          stays null and the render is unchanged. Stage 1
          allocates and publishes the two float targets only —
          the accumulation draws and composite are stage 2. */}
      {effectiveConfig.gpgpuOitEnabled && <OitAccumulationCapture />}
      {/* True shadow map (Phase 22 stage 4): mounted only while
          the shadow map strength is positive; at the default 0
          nothing is captured and the render is unchanged. */}
      {effectiveConfig.gpgpuShadowMapStrength > 0 && <LightShadowCapture config={effectiveConfig} />}
      {/* Motion-blur velocity source (stage 4, S5): mounted
          only while the resolved MB settings are on; at the
          defaults nothing is captured and the stage (which
          is likewise absent) has no source. Wave C item 9
          body: the SVGF stage mounts it too — its temporal
          accumulation adds the particle velocity to the
          camera reprojection where the field has coverage;
          at the defaults the mount set is unchanged.
          Next-term plan 2 (TAA track): the TAA stage mounts it
          too, for the same velocity-added reprojection; at
          the defaults the mount set is unchanged. */}
      {(motionBlurOn(effectiveConfig) || svgfOn(effectiveConfig) || taaOn(effectiveConfig)) && <ParticleVelocityCapture config={effectiveConfig} />}
      {/* Splat normal source (WC-KI9P2 SVGF2): the SVGF
          second stage's normal guide — mounted only while
          the SVGF key stands; at the default off nothing is
          captured and the stage runs without the guide. */}
      {svgfOn(effectiveConfig) && <SplatNormalCapture />}
      {/* DOF particle tracking supply (stage 4, S5): mounted
          only while DOF + tracking are both on; at the
          defaults the DOF stage keeps the config focus. */}
      {dofTrackOn(effectiveConfig) && <DofTrackCapture config={effectiveConfig} />}
      <SceneBackgroundSync
        backgroundColor={effectiveConfig.backgroundColor}
        transparentBackground={transparentBackground}
        backgroundOverrideColor={backgroundOverrideColor ?? (effectiveConfig.backgroundHex || undefined)}
        horizonActive={horizonActive}
      />
      {!transparentBackground && !horizonActive && <color attach="background" args={[sceneBackgroundColor]} />}
      <HorizonBackground
        config={effectiveConfig}
        legacyColor={sceneBackgroundColor}
        transparentBackground={transparentBackground}
        backgroundOverrideColor={backgroundOverrideColor}
      />
      {effectiveConfig.depthFogEnabled && (
        // REVIEW2-S5-E3: fog distances follow effectiveConfig like
        // every other scene value here — the raw config never sees
        // temporal / modulation / sequence-track overrides, so a
        // driven fog distance silently never reached the scene.
        <fog attach="fog" args={[sceneBackgroundColor, effectiveConfig.depthFogNear, effectiveConfig.depthFogFar]} />
      )}
      {/* FIX-S5-CAM: no value-dependent keys on the cameras
          or the controls. cameraDistance / perspective used
          to be part of the keys, so every slider change
          destroyed and recreated the camera and the
          OrbitControls — losing the interaction state and
          stranding isInteractingRef when a gesture was in
          flight (onEnd never fires on an unmounted
          control). drei applies changed props (position,
          fov, zoom) to the live camera, so the values still
          take effect without a remount.
          REVIEW2-ZOOM-FIX (finding 2): the PerspectiveCamera
          position is the one exception — it is mount-constant
          per view mode (cameraMountPosition above), because
          re-applying it on a distance change teleported the
          viewpoint to the front axis. Distance changes reach
          the camera through the rig's base rescale instead.
          The fov / ortho zoom props stay value-driven: they
          are the config path for those quantities. */}
      {effectiveConfig.viewMode === 'orthographic' ? (
        <OrthographicCamera
          makeDefault
          position={[0, 0, 500]}
          zoom={orthoZoomForDistance(effectiveConfig.cameraDistance)}
          far={5000}
          near={0.1}
        />
      ) : (
        <PerspectiveCamera
          makeDefault
          position={cameraMountPosition}
          fov={effectiveConfig.perspective / 20}
          far={10000}
          near={0.1}
        />
      )}
      <CameraImpulseRig
        key={`rig-${sceneGeneration}`}
        audioRef={audioRef}
        config={effectiveConfig}
        controlsRef={controlsRef}
        isInteractingRef={isInteractingRef}
        isPlaying={isPlaying}
      />
      {/* Shared frame index driver (FIX-RESTIR-FRAME-INDEX):
          mounted ahead of every consumer of the shared frame
          index (the TAA jitter capture, the previous-camera
          retention, the pyro volume systems and the SVGF / TAA
          passes), so the index advances exactly once per frame
          before anyone reads it. Only the main scene drives it;
          preview scenes (deterministicRenderEnabled={false})
          never advance the shared index. */}
      {deterministicRenderEnabled && <SharedFrameIndexDriver />}
      {/* TAA sub-pixel jitter (next-term plan 2, TAA track):
          mounted only while the TAA key stands, immediately
          after the rig and immediately BEFORE the previous-
          camera retention below, so the retained snapshot
          carries the jittered view-projection the frame is
          actually drawn with (see components/
          TaaJitterCapture.tsx). At the default off nothing is
          mounted and the render is unchanged. */}
      {taaOn(effectiveConfig) && <TaaJitterCapture />}
      {/* Previous-frame camera matrix retention (Wave C,
          foundation item 9 premise 2): mounted unconditionally
          and immediately after the rig, whose output it records
          — see components/PrevCameraMatrixCapture.tsx for the
          hook-position and validity rules. Retention only: it
          renders nothing and the render is unchanged. */}
      <PrevCameraMatrixCapture />
      <ScreenshotManager config={effectiveConfig} saveTrigger={saveTrigger} />
      {/* FIX-B2-PREVIEWREG: only the main scene registers the
          deterministic render handler; preview scenes pass
          deterministicRenderEnabled={false} and never claim it. */}
      {deterministicRenderEnabled && <DeterministicRenderManager />}
      {dynResEnabled && <DynResController config={effectiveConfig} isPlaying={isPlaying} />}
      <StartupFrameSignals onFxReady={handleFxReady} />
      <OrbitControls
        ref={controlsRef}
        enabled={effectiveConfig.cameraControlMode !== 'auto'}
        enablePan={effectiveConfig.cameraControlMode !== 'auto'}
        enableZoom={effectiveConfig.cameraControlMode !== 'auto'}
        enableRotate={effectiveConfig.cameraControlMode !== 'auto'}
        // Dolly range (REVIEW2-ZOOM-FIX, finding 4): derived from
        // the canonical config range for cameraDistance
        // (10..5000 in lib/appStateConfigNormalization). The
        // perspective radius is distance + 200, hence 210..5200 —
        // the old minDistance of 10 let the wheel dolly far inside
        // the rail's own floor. The ortho zoom range is the same
        // range expressed as 1500 / distance (150..0.3); without
        // minZoom/maxZoom the controls accepted any zoom the
        // config path would never produce.
        minDistance={210}
        maxDistance={5200}
        minZoom={0.3}
        maxZoom={150}
        onStart={() => { isInteractingRef.current = true; }}
        onEnd={() => { isInteractingRef.current = false; }}
      />
      {/* Terrain Mesh (Phase P): mounts only when enabled in the
          config; with the default off it returns null and the scene
          is exactly the legacy one. Keyed by scene generation
          (Phase V) so a deterministic render job remounts it and
          the tunnel cruise phase restarts from 0 with the job. */}
      <TerrainMesh key={`terrain-${sceneGeneration}`} config={effectiveConfig} isPlaying={isPlaying} />
      {/* OBJ Mesh (Phase V): the polygon face of the imported OBJ;
          mounts only when enabled with a usable source. */}
      <ObjMesh config={effectiveConfig} surfacePaint={stateCacheFrameProviderEnabled} />
      <AppSceneLayerContent
        key={`layers-${sceneGeneration}`}
        audioRef={audioRef}
        config={effectiveConfig}
        interLayerContactAmount={interLayerContactAmount}
        isPlaying={isPlaying}
        metaballPosRef={metaballPosRef}
        pointCloudCaptureRef={pointCloudCaptureRef}
        pyroFeedRef={pyroFeedRef}
        stateCacheFrameProviderEnabled={stateCacheFrameProviderEnabled}
      />
      <ScreenOverlay
        audioRef={audioRef}
        config={effectiveConfig}
        isPlaying={isPlaying}
        contactAmount={interLayerContactAmount}
        isSequencePlaying={isSequencePlaying}
        sequenceStepProgress={sequenceStepProgress}
      />
      {/* Stream transparent variant: PostFx never mounts — the custom
          passes force alpha to 1.0, which would destroy the matte
          (lib/streamMode.ts). Solid stream variants keep it. */}
      {fxReady && !transparentBackground && <AppScenePostFx config={effectiveConfig} />}
    </Canvas>
  );
});
AppScene.displayName = 'AppScene';
