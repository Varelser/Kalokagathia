// Phase 19 stage 4 — Pyro volume raymarch system.
//
// Mounts ONLY while gpgpuPyroVolumeRender is 'raymarch' and
// the Pyro grid solver is enabled (pyroVolumeActive). With
// the default 'fog' it returns null and allocates nothing —
// the structural half of this stage's bit-identity guarantee;
// the fog layers keep rendering the field exactly as before.
//
// The draw is one box mesh over the grid domain (centre =
// origin, half-extent = the particle bounce radius, the same
// bounds the fog path publishes in uPyroGridBounds). The
// fragment shader marches the solver's scalar atlas, which
// arrives through the same PyroGridFogFeed the fog layers
// consume — published by sceneGpgpuSystem into the shared
// pyroFeedRef, so no solver change was needed. This system is
// a sibling of the GPGPU system (the grid belongs to no
// layer), mounted from AppSceneLayerContent next to it.

import React from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { PYRO_GRID_LAYOUTS, pyroGridAtlasSize, type PyroGridFogFeed } from '../lib/pyroGrid';
import {
  clampPyroVolumeDensity,
  clampPyroVolumeShadowSteps,
  PYRO_VOLUME_MULTI_SCATTER_COEF,
  pyroVolumeActive,
  resolvePyroVolumeSteps,
} from '../lib/pyroVolumeMath';
import { resolveEffectiveTierSync } from '../lib/gpuTier';
import { normalizeLightDir } from '../lib/gpgpuLight';
import { getSceneDepthSource, useSceneDepthSource } from '../lib/sceneDepth';
import { getDeterministicRotationFrame } from '../lib/sceneRotationDeterminism';
import { blueNoiseTexture } from '../lib/blueNoise';
import { resetSharedFrameIndex, resolveSharedFrameIndex } from '../lib/frameIndex';
import { buildPyroVolumeFrag, PYRO_VOLUME_VERT } from './gpgpuShaderPyroVolume';
import { resolveColorMaster } from '../lib/appStateConfigNormalization';
import { pyroVolumeGradReaches } from '../lib/gpgpuColorRamp';
import { createGradientLutTextureResolved, fillGradientLutDataResolved, gradientStopsLutKey } from '../lib/kinetixGradients';

type Props = {
  config: ParticleConfig;
  pyroFeedRef?: React.MutableRefObject<PyroGridFogFeed>;
};

/** Fixed equivalent of the fog layers' uPyroTempAmount for
 *  this layer-less global system: temperature adds
 *  uColor * min(temp, 3) * amount, the fog mapping verbatim. */
const PYRO_VOLUME_TEMP_AMOUNT = 0.5;

export const PyroVolumeSystem: React.FC<Props> = React.memo(({ config, pyroFeedRef }) => {
  const active = pyroVolumeActive(config);
  const steps = resolvePyroVolumeSteps(resolveEffectiveTierSync(), config.gpgpuPyroVolumeSteps);
  const density = clampPyroVolumeDensity(config.gpgpuPyroVolumeDensity);
  const shadowSteps = clampPyroVolumeShadowSteps(config.gpgpuPyroVolumeShadowSteps);
  const halfExtent = config.gpgpuBounceRadius;
  const lightDir = normalizeLightDir(config.gpgpuLightDirX, config.gpgpuLightDirY, config.gpgpuLightDirZ);

  // Colour ramp expansion: the gradient reaches the volume
  // with the driver fixed to temperature, resolved from the
  // colour-master-resolved config (master off = the stock
  // fragment, byte-identical).
  const gradTemp = pyroVolumeGradReaches(resolveColorMaster(config));

  const material = React.useMemo(() => {
    if (!active) return null;
    return new THREE.ShaderMaterial({
      vertexShader: PYRO_VOLUME_VERT,
      fragmentShader: buildPyroVolumeFrag({ gradTemp }),
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      uniforms: {
        uPyroAtlas: { value: null },
        uGridN: { value: 1 },
        uAtlasSize: { value: new THREE.Vector2(1, 1) },
        uAtlasTiles: { value: new THREE.Vector2(1, 1) },
        uManualTrilinear: { value: false },
        uPyroGridBounds: { value: new THREE.Vector4(0, 0, 0, halfExtent) },
        uPyroVolumeDensity: { value: density },
        uPyroVolumeSteps: { value: steps },
        uPyroVolumeShadowSteps: { value: shadowSteps },
        // Foundation item 7 (Wave C stage 2): phase +
        // multi-scatter entries; the values flow per frame
        // in useFrame below, the coefficient is the shared
        // provisional constant from the CPU twin.
        uPyroVolumePhaseG: { value: config.gpgpuPyroVolumePhaseG },
        uPyroVolumeMultiScatter: { value: config.gpgpuPyroVolumeMultiScatter },
        uPyroVolumeMultiScatterCoef: { value: PYRO_VOLUME_MULTI_SCATTER_COEF },
        uPyroVolumeLightDir: { value: new THREE.Vector3(lightDir[0], lightDir[1], lightDir[2]) },
        uPyroTempAmount: { value: PYRO_VOLUME_TEMP_AMOUNT },
        uColor: { value: new THREE.Color('#e8e8e8') },
        uOpacity: { value: 1 },
        uSceneDepth: { value: null },
        uDepthReady: { value: 0 },
        uCamNear: { value: 0.1 },
        uCamFar: { value: 10000 },
        uCamForward: { value: new THREE.Vector3(0, 0, -1) },
        uResolution: { value: new THREE.Vector2(1, 1) },
        // Shared blue-noise rank field (lib/blueNoise.ts) for
        // the temporal march jitter; the texture is a cached
        // singleton shared with the output grade pass, so it
        // is not disposed with this material.
        uBlueNoise: { value: blueNoiseTexture() },
        uPyroFrame: { value: 0 },
        // Colour ramp expansion: the shared gradient LUT
        // (this material's own bake of the shared stops),
        // read only by the gradTemp variant; rebaked per
        // frame in useFrame on the points draw's key
        // discipline. Null while the variant is off (the
        // stock fragment declares no such uniform).
        uGradLut: {
          value: gradTemp
            ? createGradientLutTextureResolved(config.gpgpuGradStart, config.gpgpuGradMid, config.gpgpuGradEnd, config.gpgpuGradQuarter, config.gpgpuGradThreeQuarter, config.gpgpuGradQuarterPos, config.gpgpuGradThreeQuarterPos, config.gpgpuGradStopPositions, config.gpgpuGradStopColors)
            : null,
        },
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, steps, density, shadowSteps, halfExtent, gradTemp]);

  React.useEffect(() => () => { material?.dispose(); }, [material]);

  // Temporal jitter frame supply (Wave C, foundation item 9
  // premise 1): the shared frame index restarts at 0 whenever
  // this system (re)mounts — deterministic captures remount
  // the whole scene per job, so a capture always starts from
  // the same count — and each rendered frame resolves it
  // against the render manager's published deterministic step
  // when a capture job is active.
  React.useEffect(() => { if (active) resetSharedFrameIndex(); }, [active]);

  const geometry = React.useMemo(() => (active ? new THREE.BoxGeometry(2, 2, 2) : null), [active]);
  // HOTSPOT-25: held scratch for getDrawingBufferSize (was a new
  // THREE.Vector2 per frame while a depth source is live). Both
  // components are written unconditionally by the call.
  const dbSizeScratchRef = React.useRef(new THREE.Vector2());
  React.useEffect(() => () => { geometry?.dispose(); }, [geometry]);

  const depthSource = useSceneDepthSource();
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);

  useFrame(() => {
    if (!material) return;
    const u = material.uniforms;
    u.uPyroFrame.value = resolveSharedFrameIndex(getDeterministicRotationFrame());
    // Foundation item 7 (Wave C stage 2): the phase and
    // multi-scatter values flow every frame like the frame
    // index. At the keys' defaults (0) both shader terms are
    // exact identities, so the legacy picture is unchanged;
    // the coefficient stays the twin's shared provisional
    // constant (stage 3 calibrates it, K7-4).
    u.uPyroVolumePhaseG.value = config.gpgpuPyroVolumePhaseG;
    u.uPyroVolumeMultiScatter.value = config.gpgpuPyroVolumeMultiScatter;
    u.uPyroVolumeMultiScatterCoef.value = PYRO_VOLUME_MULTI_SCATTER_COEF;
    // Colour ramp expansion: rebake the volume's LUT when
    // the stops change (the points draw's key discipline).
    const pyroLut = u.uGradLut?.value as THREE.DataTexture | null;
    if (pyroLut) {
      const lutKey = `${config.gpgpuGradStart}|${config.gpgpuGradQuarter}|${config.gpgpuGradMid}|${config.gpgpuGradThreeQuarter}|${config.gpgpuGradEnd}|${config.gpgpuGradQuarterPos}|${config.gpgpuGradThreeQuarterPos}|${gradientStopsLutKey(config.gpgpuGradStopPositions, config.gpgpuGradStopColors)}`;
      if (material.userData.pyroGradLutKey !== lutKey) {
        material.userData.pyroGradLutKey = lutKey;
        fillGradientLutDataResolved(pyroLut.image.data as Uint8Array, config.gpgpuGradStart, config.gpgpuGradMid, config.gpgpuGradEnd, config.gpgpuGradQuarter, config.gpgpuGradThreeQuarter, config.gpgpuGradQuarterPos, config.gpgpuGradThreeQuarterPos, config.gpgpuGradStopPositions, config.gpgpuGradStopColors);
        pyroLut.needsUpdate = true;
      }
    }
    const feed = pyroFeedRef?.current;
    const layout = feed?.texture ? PYRO_GRID_LAYOUTS[feed.resolution] : undefined;
    const size = feed?.texture ? pyroGridAtlasSize(feed.resolution) : null;
    if (feed?.texture && layout && size) {
      u.uPyroAtlas.value = feed.texture;
      u.uGridN.value = feed.resolution;
      (u.uAtlasSize.value as THREE.Vector2).set(size.width, size.height);
      (u.uAtlasTiles.value as THREE.Vector2).set(layout.cols, layout.rows);
      u.uManualTrilinear.value = !feed.floatLinear;
    } else {
      u.uPyroAtlas.value = null;
    }
    // Scene-depth clamp: only while the Phase 16 depth base
    // has a live source AND depth occlusion is enabled in the
    // config; otherwise uDepthReady stays 0 and the march is
    // unclamped, exactly as authored.
    const source = config.gpgpuDepthOcclusion > 0 ? (depthSource ?? getSceneDepthSource()) : null;
    if (source) {
      u.uSceneDepth.value = source.texture;
      u.uDepthReady.value = 1;
      u.uCamNear.value = source.near;
      u.uCamFar.value = source.far;
      const fwd = new THREE.Vector3();
      camera.getWorldDirection(fwd);
      (u.uCamForward.value as THREE.Vector3).copy(fwd);
      const dbSize = gl.getDrawingBufferSize(dbSizeScratchRef.current);
      (u.uResolution.value as THREE.Vector2).set(Math.max(1, dbSize.x), Math.max(1, dbSize.y));
    } else {
      u.uSceneDepth.value = null;
      u.uDepthReady.value = 0;
    }
  });

  if (!active || !material || !geometry) return null;
  // No live feed yet (grid has not stepped): draw nothing
  // rather than a box sampled from an empty atlas. The mesh
  // stays mounted; the fragment discards on alpha 0 because
  // uPyroAtlas is null-bound only until the first feed — guard
  // here by hiding until the ref carries a texture.
  return (
    <mesh
      geometry={geometry}
      material={material}
      scale={[halfExtent, halfExtent, halfExtent]}
      frustumCulled={false}
      renderOrder={5}
    />
  );
});
PyroVolumeSystem.displayName = 'PyroVolumeSystem';
