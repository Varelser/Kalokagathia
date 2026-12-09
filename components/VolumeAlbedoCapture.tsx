import React from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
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
import { resolveSharedFrameIndex } from '../lib/frameIndex';
import { buildPyroVolumeFrag, PYRO_VOLUME_VERT } from './gpgpuShaderPyroVolume';
import { resolveColorMaster } from '../lib/appStateConfigNormalization';
import { pyroVolumeGradReaches } from '../lib/gpgpuColorRamp';
import { createGradientLutTextureResolved, fillGradientLutDataResolved, gradientStopsLutKey } from '../lib/kinetixGradients';
import {
  clampParallaxFactor,
  getParallaxDefaultCameraPosition,
  getParallaxGroupOffset,
  resolveParallaxFactors,
} from '../lib/parallax';
import { setSvgfAlbedoSource } from '../lib/svgfAlbedo';

// Volume albedo capture (WC-KI9P2 SVGF2 — the SVGF stage's
// second stage): the mirror render that separates the
// volume's albedo the minimal form deferred
// (foundation-impl/ki9-svgf/PREMISE_CHECK.md premise #14 —
// the march integrates the colour with the lighting, the
// separation is the second stage's work).
//
// Mounted from AppSceneLayerContent next to PyroVolumeSystem
// under the volume's own conditions plus the SVGF key; at
// either default nothing is allocated and the store stays
// null. The frame body is PyroVolumeSystem's own feeding,
// verbatim in substance — the same atlas feed, the same
// depth clamp condition, the same frame-index jitter — run
// on a private material built with the albedo variant of
// buildPyroVolumeFrag, which integrates the medium's base
// colour with the march's own weights into albedoAcc and
// outputs the volume's albedo image. Because every input
// matches, the albedo image is the colour march's exact
// per-pixel companion: same rays, same steps, same jitter.
//
// The mirror box lives in a private scene (the OIT /
// velocity captures' form). Its world transform reproduces
// the volume mesh's: the mesh is a unit box scaled by the
// bounce radius inside the GPGPU ParallaxGroup, whose only
// transform is the per-frame translation
// lib/parallax.ts computes — recomputed here from the same
// pure functions and the same inputs, so the albedo image
// aligns with the volume in the frame pixel for pixel.
//
// Blending is custom: rgb takes the scene blend's factors
// (SrcAlpha / OneMinusSrcAlpha over a cleared black), so
// the stored rgb is Av · (alpha · uOpacity); the alpha
// channel takes One / Zero, so the stored a IS alpha ·
// uOpacity — the volume's own blend factor in the finished
// frame, which is exactly the coverage the demodulated
// guide mixes by (lib/svgfAlbedo.ts).
//
// The stage consumes the source as a guide only (the S1
// design memo records why the signal path is not
// demodulated at this stage's position).

type Props = {
  config: ParticleConfig;
  pyroFeedRef?: React.MutableRefObject<PyroGridFogFeed>;
};

/** PyroVolumeSystem's fixed temperature amount, mirrored:
 *  the albedo variant never reads it (the temperature term
 *  is emission, not albedo), but the uniform dictionary is
 *  the system's own shape. */
const PYRO_VOLUME_TEMP_AMOUNT = 0.5;

const ALBEDO_CLEAR = new THREE.Color(0, 0, 0);

function makeAlbedoTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
    type: THREE.HalfFloatType,
  });
}

export const VolumeAlbedoCapture: React.FC<Props> = React.memo(({ config, pyroFeedRef }) => {
  const active = pyroVolumeActive(config);
  const steps = resolvePyroVolumeSteps(resolveEffectiveTierSync(), config.gpgpuPyroVolumeSteps);
  const density = clampPyroVolumeDensity(config.gpgpuPyroVolumeDensity);
  const shadowSteps = clampPyroVolumeShadowSteps(config.gpgpuPyroVolumeShadowSteps);
  const halfExtent = config.gpgpuBounceRadius;
  const lightDir = normalizeLightDir(config.gpgpuLightDirX, config.gpgpuLightDirY, config.gpgpuLightDirZ);
  const gradTemp = pyroVolumeGradReaches(resolveColorMaster(config));

  const material = React.useMemo(() => {
    if (!active) return null;
    return new THREE.ShaderMaterial({
      vertexShader: PYRO_VOLUME_VERT,
      fragmentShader: buildPyroVolumeFrag({ gradTemp, albedo: true }),
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.ZeroFactor,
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
        uBlueNoise: { value: blueNoiseTexture() },
        uPyroFrame: { value: 0 },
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

  const geometry = React.useMemo(() => (active ? new THREE.BoxGeometry(2, 2, 2) : null), [active]);
  React.useEffect(() => () => { geometry?.dispose(); }, [geometry]);

  const depthSource = useSceneDepthSource();
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);

  const targetRef = React.useRef<THREE.WebGLRenderTarget | null>(null);
  const sceneRef = React.useRef<THREE.Scene | null>(null);
  const meshRef = React.useRef<THREE.Mesh | null>(null);
  const clearColorRef = React.useRef<THREE.Color | null>(null);

  useFrame(() => {
    if (!material || !geometry) {
      setSvgfAlbedoSource(null);
      return;
    }
    const u = material.uniforms;
    // The feeding mirrors PyroVolumeSystem's useFrame, term
    // for term, so the albedo march samples exactly what
    // the colour march samples this frame.
    u.uPyroFrame.value = resolveSharedFrameIndex(getDeterministicRotationFrame());
    u.uPyroVolumePhaseG.value = config.gpgpuPyroVolumePhaseG;
    u.uPyroVolumeMultiScatter.value = config.gpgpuPyroVolumeMultiScatter;
    u.uPyroVolumeMultiScatterCoef.value = PYRO_VOLUME_MULTI_SCATTER_COEF;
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
      // No live feed: the volume draws nothing this frame,
      // so there is no albedo to publish.
      setSvgfAlbedoSource(null);
      return;
    }
    const source = config.gpgpuDepthOcclusion > 0 ? (depthSource ?? getSceneDepthSource()) : null;
    if (source) {
      u.uSceneDepth.value = source.texture;
      u.uDepthReady.value = 1;
      u.uCamNear.value = source.near;
      u.uCamFar.value = source.far;
      const fwd = new THREE.Vector3();
      camera.getWorldDirection(fwd);
      (u.uCamForward.value as THREE.Vector3).copy(fwd);
      const dbSize = gl.getDrawingBufferSize(new THREE.Vector2());
      (u.uResolution.value as THREE.Vector2).set(Math.max(1, dbSize.x), Math.max(1, dbSize.y));
    } else {
      u.uSceneDepth.value = null;
      u.uDepthReady.value = 0;
    }

    const dbSize = gl.getDrawingBufferSize(new THREE.Vector2());
    if (dbSize.x <= 0 || dbSize.y <= 0) {
      setSvgfAlbedoSource(null);
      return;
    }
    let target = targetRef.current;
    if (!target) {
      target = makeAlbedoTarget(dbSize.x, dbSize.y);
      targetRef.current = target;
    } else if (target.width !== dbSize.x || target.height !== dbSize.y) {
      target.setSize(dbSize.x, dbSize.y);
    }
    if (!sceneRef.current) sceneRef.current = new THREE.Scene();
    const scene = sceneRef.current;
    if (!meshRef.current) {
      const obj = new THREE.Mesh(geometry, material);
      obj.frustumCulled = false;
      scene.add(obj);
      meshRef.current = obj;
    }
    const mesh = meshRef.current;
    mesh.geometry = geometry;
    mesh.material = material;
    mesh.scale.set(halfExtent, halfExtent, halfExtent);
    // The volume mesh's world transform: the GPGPU
    // ParallaxGroup's per-frame translation, recomputed
    // from lib/parallax.ts' pure functions (factor 0 — the
    // default — is exactly the identity, as there).
    const factor = clampParallaxFactor(resolveParallaxFactors(config).gpgpu);
    if (factor === 0) {
      mesh.position.set(0, 0, 0);
    } else {
      const base = getParallaxDefaultCameraPosition(config.viewMode, config.cameraDistance);
      const offset = getParallaxGroupOffset(
        [camera.position.x, camera.position.y, camera.position.z],
        base,
        factor,
      );
      mesh.position.set(offset[0], offset[1], offset[2]);
    }
    if (!clearColorRef.current) clearColorRef.current = new THREE.Color(0, 0, 0);

    const prevTarget = gl.getRenderTarget();
    const prevClearColor = gl.getClearColor(clearColorRef.current);
    const prevClearAlpha = gl.getClearAlpha();
    gl.setRenderTarget(target);
    gl.setClearColor(ALBEDO_CLEAR, 0);
    gl.clear(true, false, false);
    gl.render(scene, camera);
    gl.setRenderTarget(prevTarget);
    gl.setClearColor(prevClearColor, prevClearAlpha);

    setSvgfAlbedoSource({ texture: target.texture });
  });

  React.useEffect(() => () => {
    setSvgfAlbedoSource(null);
    targetRef.current?.dispose();
    targetRef.current = null;
    sceneRef.current = null;
    meshRef.current = null;
  }, []);

  if (!active || !material || !geometry) return null;
  return null;
});
VolumeAlbedoCapture.displayName = 'VolumeAlbedoCapture';
