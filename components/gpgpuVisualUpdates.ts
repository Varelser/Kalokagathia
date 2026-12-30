import { isPointFamilyGeomMode, normalizeStreakletSize, texturedPlateActive } from '../lib/gpgpuParticleType';
import type { MutableRefObject } from 'react';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import type { LodSystem } from '../lib/lodSystem';
import type { GpgpuAssetBundle } from './useGpgpuAssets';
import { MAX_TRAIL, SIM_VERT, TUBE_SIDES } from './gpgpuShaders';
import { SORT_CHECK_FRAG, SORT_REDUCE_FRAG, SORT_REKEY_FRAG, SORT_REPAIR_STEP_FRAG, SORT_VERDICT_FRAG } from './gpgpuShaderSimulationSort';
import {
  bitonicLogN,
  createSortRepairState,
  decideSortRepairMode,
  invalidateSortRepairState,
  noteSortRepairOutcome,
  planFullBitonicSteps,
  planInversionCheckSizes,
  planRepairPasses,
  snapshotCamera,
  type SortRepairState,
} from '../lib/gpgpuSortRepair';
import { ATTRACTOR_RING_Z_SHIFT } from '../lib/attractorSpace';
import { tubeLayerAlphaB1 as tubeLayerAlpha, trailDrawCount } from '../lib/trailAlpha';
import { fillGradientLutDataResolved, gradientStopsLutKey } from '../lib/kinetixGradients';
import { splatAgeColorReachesSplats, splatGradReachesSplats, spriteImageColorReaches } from '../lib/gpgpuColorRamp';
import { getGradImageTexture } from '../lib/gradImageTexture';
import { resolveMapSourceTexture } from '../lib/terrainDerivedMaps';
import { resolveMapSource } from '../lib/layerMask';
import { getSpriteImageTexture } from '../lib/spriteImageTexture';
import { normalizeSpriteFrameChannel, normalizeSpriteFrameFps, normalizeSpriteFrameRange, normalizeSpriteFrameSlot, normalizeSpriteSheetDimension, resolveSpriteFrameDrive, spriteFrameChannelActive, spriteFrameChannelIndex, spriteFrameModeIndex, normalizeSpriteShadeStrength, normalizeSpriteShadeLightComponent } from '../lib/spriteSheet';
import { normalizeAgeCurvePoints } from '../lib/ageCurve';
import { ageCurveTargetSuppressed, resolveAgeFreeCurve } from '../lib/gpgpuAgeFreeCurves';
import { normalizeLightDir } from '../lib/gpgpuLight';
import { resolveLayeredPbrMaterial } from '../lib/gpgpuMaterialLayers';
import { pbrGeometryActive, pbrPointsActive } from '../lib/gpgpuPbrMaterial';
import { bakeShadowOcclusionMap, bakeTunnelShadowOcclusionMap, buildShadowScene, FOG_VOLUME_MULTI_SCATTER_COEF } from '../lib/shadowOcclusion';
import { getLightShadowSource } from '../lib/lightShadowMap';
import { normalizeAttrNames, normalizeAttrSlot, resolveAttrColorSlots, resolveAttrConsumers } from '../lib/gpgpuAttributes';
import { liveRulesHaveAction } from '../lib/gpgpuParticleRulesLive';
import { resolveMergedSupplyPlan } from '../lib/gpgpuMergedSupply';
import { parseGpgpuGroups, resolveGroupGate } from '../lib/gpgpuGroups';
import { buildGroupMaterialData, groupMaterialSignature, groupMaterialVariantOn } from '../lib/gpgpuGroupMaterialResolve';
import { resolveIblEnvironment } from '../lib/iblEnvironment';
import { getOpacityMapTexture, opacityMapActive, resolveGeomOpacityScalar } from '../lib/opacityMap';
import { allocateSpeciesCounts } from '../lib/speciesAllocation';
import { horizonEquirectYawRadians } from '../lib/horizonBackground';
import { clampNoiseMapAmount, clampNoiseMapEvolve, clampNoiseMapOctaves, clampNoiseMapScale, noiseMapKindIndex, normalizeNoiseMapKind } from '../lib/noiseFieldMap';
import { resolveColorMaster } from '../lib/appStateConfigNormalization';
import { getSplatColumns, splatColumnsColorActive } from '../lib/gpgpuSplatColumns';
import {
  destroyStreamedSplatSession,
  streamedSplatSessionActive,
  updateStreamedSplatSessionCamera,
} from '../lib/gaussianSplatStream';
import { createSplatLodDriverState, stepSplatLodDriver, type SplatLodDriverState } from '../lib/gpgpuSplatLod';
import { getOitCompositeSource } from '../lib/oitComposite';
import { attrAtlasBandCount, queueAttrAtlasBandUpload } from '../lib/attrPointCloudAtlas';

// Occlusion-map shadow (Phase Z): the bake is a pure function of
// the shadow-relevant config, so it is cached by that config's
// fingerprint and rebuilt only when the fingerprint changes. The
// DataTexture is shared by the point draw; the terrain mesh and
// the light volume bake the same scene on their own side.
let shadowCacheKey = '';
let shadowCacheTex: THREE.DataTexture | null = null;
let shadowCacheTunnelTex: THREE.DataTexture | null = null;
let shadowCacheExtent = 1;
let shadowCacheHeightScale = 1;
function makeShadowDataTexture(data: Uint8Array, res: number, wrapS: THREE.Wrapping): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, res, res, THREE.RGBAFormat);
  tex.needsUpdate = true;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = wrapS;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}
function getShadowOcclusionTexture(config: ParticleConfig): THREE.DataTexture | null {
  if (!config.gpgpuShadowEnabled || !(config.gpgpuShadowStrength > 0)) return null;
  const key = JSON.stringify([
    config.gpgpuMorphTerrainAmplitude, config.gpgpuMorphTerrainFrequency,
    config.gpgpuMorphTerrainOctaves, config.gpgpuMorphTerrainSeed, config.gpgpuSeed,
    config.gpgpuMorphScale, config.gpgpuBounceRadius, config.gpgpuTerrainMeshScale,
    config.gpgpuLightPosX, config.gpgpuLightPosY, config.gpgpuLightPosZ,
    // Light units 2-4 (stage 2, E4): enabled extra units join
    // the bake's light list, so their enable + position are
    // bake inputs exactly like unit 1's position above.
    config.gpgpuLight2Enabled, config.gpgpuLight2PosX, config.gpgpuLight2PosY, config.gpgpuLight2PosZ,
    config.gpgpuLight3Enabled, config.gpgpuLight3PosX, config.gpgpuLight3PosY, config.gpgpuLight3PosZ,
    config.gpgpuLight4Enabled, config.gpgpuLight4PosX, config.gpgpuLight4PosY, config.gpgpuLight4PosZ,
    config.gpgpuShadowSourceTerrain, config.gpgpuShadowSourceObj, config.gpgpuShadowSoftness,
    config.gpgpuObjMeshEnabled, config.gpgpuObjMeshScale, config.gpgpuObjMeshRepeat,
    config.gpgpuObjMeshPosX, config.gpgpuObjMeshPosY, config.gpgpuObjMeshPosZ,
    config.gpgpuMorphObjSource,
    // Terrain erosion (Phase AP): the occluder follows the
    // carved field, so the erosion params are part of the key.
    config.gpgpuMorphTerrainErosionWater, config.gpgpuMorphTerrainErosionDroplets,
    config.gpgpuMorphTerrainErosionDeposit, config.gpgpuMorphTerrainErosionThermal,
    config.gpgpuMorphTerrainErosionTalus, config.gpgpuMorphTerrainErosionThermalPasses,
    config.gpgpuMorphTerrainErosionSeed, config.gpgpuTerrainMeshTunnel,
    // Erosion mask (Phase 20 stage 3): the occluder follows the
    // masked field, so the mask params are part of the key.
    config.gpgpuMorphTerrainErosionMaskMode, config.gpgpuMorphTerrainErosionMaskStrength,
    config.gpgpuMorphTerrainErosionMaskInvert, config.gpgpuMorphTerrainErosionMaskLow,
    config.gpgpuMorphTerrainErosionMaskHigh,
  ]);
  if (key !== shadowCacheKey) {
    const scene = buildShadowScene(config);
    const bake = bakeShadowOcclusionMap(scene, 64);
    shadowCacheTex?.dispose();
    shadowCacheTex = makeShadowDataTexture(bake.data, bake.resolution, THREE.ClampToEdgeWrapping);
    shadowCacheExtent = bake.extent;
    shadowCacheHeightScale = bake.heightScale;
    // Tunnel occlusion bake (Round 83/84 gap 7): built under
    // the same cache key (the key already carries the tunnel
    // flag) and only in tunnel mode; its U axis wraps (the
    // circumference is periodic).
    shadowCacheTunnelTex?.dispose();
    if (config.gpgpuTerrainMeshTunnel) {
      const tunnelBake = bakeTunnelShadowOcclusionMap(scene, 64);
      shadowCacheTunnelTex = makeShadowDataTexture(tunnelBake.data, tunnelBake.resolution, THREE.RepeatWrapping);
    } else {
      shadowCacheTunnelTex = null;
    }
    shadowCacheKey = key;
  }
  return shadowCacheTex;
}

/** Tunnel bake texture for the point receiver, or null when
 *  the shadow is off or the terrain is not a tunnel. Shares the
 *  plane bake's cache (see getShadowOcclusionTexture). */
function getShadowTunnelOcclusionTexture(config: ParticleConfig): THREE.DataTexture | null {
  if (!config.gpgpuTerrainMeshTunnel) return null;
  getShadowOcclusionTexture(config); // ensure the shared cache is current
  return shadowCacheTunnelTex;
}

const GRAD_DRIVER_IDS: Record<ParticleConfig['gpgpuGradDriver'], number> = {
  life: 0,
  velocity: 1,
  spatial: 2,
  prism: 3,
  image: 4,
  blackbody: 5,
  height: 6,
  // Noise field (Phase AY): the ramp input is the field value
  // at the particle's own position (lib/noiseFieldMap.ts).
  noise: 7,
};

export function runDepthSortPass(args: {
  config: ParticleConfig;
  gl: THREE.WebGLRenderer;
  camera: THREE.Camera;
  simScene: THREE.Scene;
  simCamera: THREE.Camera;
  simMesh: THREE.Mesh;
  posTexture: THREE.Texture;
  texSize: number;
  sortRTA: THREE.WebGLRenderTarget | null;
  sortRTB: THREE.WebGLRenderTarget | null;
  sortDepthMat: THREE.ShaderMaterial;
  bitonicMat: THREE.ShaderMaterial;
  // Splat draw (Layer 1 WP7 Phase C2): the splat primitive
  // consumes the sort texture unconditionally, so while it is
  // enabled the pass runs even with the sort key off. The
  // caller passes the splat predicate; absent / false keeps
  // the legacy condition's value exactly.
  forceSort?: boolean;
}): THREE.Texture | null {
  const {
    config,
    gl,
    camera,
    simScene,
    simCamera,
    simMesh,
    posTexture,
    texSize,
    sortRTA,
    sortRTB,
    sortDepthMat,
    bitonicMat,
    forceSort,
  } = args;

  if ((!config.gpgpuSortEnabled && !forceSort) || !sortRTA || !sortRTB) return null;

  // Weighted Blended OIT (Wave C, item 6, stage 2 — K6-5 /
  // K6-8): while the accumulation source stands, the pool
  // form's two draws are replaced by the order-independent
  // accumulation, whose variant shaders read identity UVs —
  // the K6-5 ledger found no remaining consumer of the pool
  // sort texture, so the pool pass stops. The columns form's
  // independent pass (its own call, further down the frame)
  // keeps running: its centre texture is a DataTexture,
  // while the pool's position texture is a render-target
  // texture, and only the pool call is stopped. (The liquid
  // pass's same-named uniform is the Grains cell sort, a
  // different texture and purpose — untouched.)
  if (config.gpgpuOitEnabled && getOitCompositeSource() !== null && !(posTexture as THREE.DataTexture).isDataTexture) return null;

  sortDepthMat.uniforms.uPosTex.value = posTexture;
  sortDepthMat.uniforms.uViewMatrix.value.copy(camera.matrixWorldInverse);
  simMesh.material = sortDepthMat;
  gl.setRenderTarget(sortRTA);
  gl.render(simScene, simCamera);

  const logN = Math.log2(texSize * texSize);
  let spingA = true;
  bitonicMat.uniforms.uTexSizeF.value = texSize;
  for (let stage = 0; stage < logN; stage++) {
    for (let step = stage; step >= 0; step--) {
      const sIn = spingA ? sortRTA : sortRTB;
      const sOut = spingA ? sortRTB : sortRTA;
      bitonicMat.uniforms.uSortIn.value = sIn.texture;
      bitonicMat.uniforms.uStep.value = step;
      bitonicMat.uniforms.uStage.value = stage;
      simMesh.material = bitonicMat;
      gl.setRenderTarget(sOut);
      gl.render(simScene, simCamera);
      spingA = !spingA;
    }
  }

  return (spingA ? sortRTB : sortRTA).texture;
}

// ── Progressive depth-sort repair (PERF31) ──
// A drop-in replacement for the pool form's runDepthSortPass
// call: same arguments, same guards, same return contract.
// The decision logic (stage plans, camera gate, latch) is
// the pure module lib/gpgpuSortRepair.ts; this driver owns
// the GPU machinery (rekey / check / reduction materials and
// targets) and the frame state. Whenever the repair path is
// not taken — first frame, camera gate, latch cooldown, a
// sort-target pair recreated since the stored result was
// produced (pair provenance, FIX-PERF31-SORT-EQUIV), or a
// failed exact check — the frame's output comes from the
// stock full network, so the produced order is always the
// full sort's order (see the lib module's header for the
// guarantee argument). The splat columns call keeps using
// runDepthSortPass directly: its input is an independent
// DataTexture with no frame-to-frame order to reuse.

export interface SortRepairDriver {
  state: SortRepairState;
  rekeyMat: THREE.ShaderMaterial;
  repairMat: THREE.ShaderMaterial;
  checkMat: THREE.ShaderMaterial;
  reduceMat: THREE.ShaderMaterial;
  verdictMat: THREE.ShaderMaterial;
  /** Flag + reduction targets for the current texSize,
   *  keyed by side length; rebuilt when texSize changes. */
  checkRTs: Map<number, THREE.WebGLRenderTarget>;
  checkTexSize: number;
  verdictRT: THREE.WebGLRenderTarget;
  verdictBuf: Uint8Array;
}

function makeSortRepairRT(size: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.FloatType,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

export function createSortRepairDriver(): SortRepairDriver {
  return {
    state: createSortRepairState(),
    rekeyMat: new THREE.ShaderMaterial({
      uniforms: {
        uPrevSortTex: { value: null },
        uPosTex: { value: null },
        uViewMatrix: { value: new THREE.Matrix4() },
      },
      vertexShader: SIM_VERT, fragmentShader: SORT_REKEY_FRAG,
    }),
    repairMat: new THREE.ShaderMaterial({
      uniforms: {
        uSortIn: { value: null },
        uTexSizeF: { value: 64.0 },
        uShift: { value: 0.0 },
      },
      vertexShader: SIM_VERT, fragmentShader: SORT_REPAIR_STEP_FRAG,
    }),
    checkMat: new THREE.ShaderMaterial({
      uniforms: {
        uSortTex: { value: null },
        uTexSizeF: { value: 64.0 },
      },
      vertexShader: SIM_VERT, fragmentShader: SORT_CHECK_FRAG,
    }),
    reduceMat: new THREE.ShaderMaterial({
      uniforms: {
        uInTex: { value: null },
        uInSizeF: { value: 64.0 },
      },
      vertexShader: SIM_VERT, fragmentShader: SORT_REDUCE_FRAG,
    }),
    verdictMat: new THREE.ShaderMaterial({
      uniforms: { uInTex: { value: null } },
      vertexShader: SIM_VERT, fragmentShader: SORT_VERDICT_FRAG,
    }),
    checkRTs: new Map(),
    checkTexSize: 0,
    verdictRT: new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
    }),
    verdictBuf: new Uint8Array(4),
  };
}

function ensureSortRepairCheckRTs(driver: SortRepairDriver, texSize: number): void {
  if (driver.checkTexSize === texSize) return;
  for (const rt of driver.checkRTs.values()) rt.dispose();
  driver.checkRTs.clear();
  driver.checkRTs.set(texSize, makeSortRepairRT(texSize));
  for (const size of planInversionCheckSizes(texSize)) {
    driver.checkRTs.set(size, makeSortRepairRT(size));
  }
  driver.checkTexSize = texSize;
}

export function runDepthSortPassProgressive(
  args: Parameters<typeof runDepthSortPass>[0],
  driver: SortRepairDriver,
): THREE.Texture | null {
  const {
    config, gl, camera, simScene, simCamera, simMesh,
    posTexture, texSize, sortRTA, sortRTB, bitonicMat, forceSort,
  } = args;
  const { state } = driver;

  // The stock guards, unchanged: while either fires, the
  // stock function returns null and any stored order is
  // meaningless for the next frame.
  if ((!config.gpgpuSortEnabled && !forceSort) || !sortRTA || !sortRTB) {
    invalidateSortRepairState(state);
    return null;
  }
  if (config.gpgpuOitEnabled && getOitCompositeSource() !== null && !(posTexture as THREE.DataTexture).isDataTexture) {
    invalidateSortRepairState(state);
    return null;
  }

  const camSnap = snapshotCamera(camera.position, camera.quaternion);
  const mode = decideSortRepairMode(state, texSize, camSnap, sortRTA, sortRTB);

  if (mode === 'full') {
    const tex = runDepthSortPass(args);
    if (tex) {
      noteSortRepairOutcome(state, 'full', tex === sortRTB.texture, texSize, camSnap, sortRTA, sortRTB);
    } else {
      invalidateSortRepairState(state);
    }
    return tex;
  }

  // Repair path: rekey the previous order against the
  // current positions / camera, run the tail stages, then
  // prove the order with the exact inversion check.
  const logN = bitonicLogN(texSize);
  const prevRT = state.resultInB ? sortRTB : sortRTA;
  let holder = state.resultInB ? sortRTA : sortRTB;
  const other = () => (holder === sortRTA ? sortRTB : sortRTA);

  driver.rekeyMat.uniforms.uPrevSortTex.value = prevRT.texture;
  driver.rekeyMat.uniforms.uPosTex.value = posTexture;
  driver.rekeyMat.uniforms.uViewMatrix.value.copy(camera.matrixWorldInverse);
  simMesh.material = driver.rekeyMat;
  gl.setRenderTarget(holder);
  gl.render(simScene, simCamera);

  bitonicMat.uniforms.uTexSizeF.value = texSize;
  const runSteps = (steps: { stage: number; step: number }[]) => {
    for (const { stage, step } of steps) {
      const sOut = other();
      bitonicMat.uniforms.uSortIn.value = holder.texture;
      bitonicMat.uniforms.uStep.value = step;
      bitonicMat.uniforms.uStage.value = stage;
      simMesh.material = bitonicMat;
      gl.setRenderTarget(sOut);
      gl.render(simScene, simCamera);
      holder = sOut;
    }
  };
  // Repair: odd-even transposition rounds (uniform
  // direction; see SORT_REPAIR_STEP_FRAG). The bitonic
  // material is used only for the fallback below.
  driver.repairMat.uniforms.uTexSizeF.value = texSize;
  for (const pass of planRepairPasses(texSize)) {
    const sOut = other();
    driver.repairMat.uniforms.uSortIn.value = holder.texture;
    driver.repairMat.uniforms.uShift.value = pass.shifted ? 1 : 0;
    simMesh.material = driver.repairMat;
    gl.setRenderTarget(sOut);
    gl.render(simScene, simCamera);
    holder = sOut;
  }

  // Exact check: flag texture at full size, 2x2 sum
  // reduction down to 1x1, byte verdict readback.
  ensureSortRepairCheckRTs(driver, texSize);
  const flagRT = driver.checkRTs.get(texSize)!;
  driver.checkMat.uniforms.uSortTex.value = holder.texture;
  driver.checkMat.uniforms.uTexSizeF.value = texSize;
  simMesh.material = driver.checkMat;
  gl.setRenderTarget(flagRT);
  gl.render(simScene, simCamera);
  let reduced = flagRT;
  for (const size of planInversionCheckSizes(texSize)) {
    const outRT = driver.checkRTs.get(size)!;
    driver.reduceMat.uniforms.uInTex.value = reduced.texture;
    driver.reduceMat.uniforms.uInSizeF.value = reduced.width;
    simMesh.material = driver.reduceMat;
    gl.setRenderTarget(outRT);
    gl.render(simScene, simCamera);
    reduced = outRT;
  }
  driver.verdictMat.uniforms.uInTex.value = reduced.texture;
  simMesh.material = driver.verdictMat;
  gl.setRenderTarget(driver.verdictRT);
  gl.render(simScene, simCamera);
  gl.readRenderTargetPixels(driver.verdictRT, 0, 0, 1, 1, driver.verdictBuf);
  const inversionsRemain = driver.verdictBuf[0] > 127;

  if (inversionsRemain) {
    // Fallback: the full network sorts any input, so
    // running it on the repaired state still produces
    // exactly the full sort's output for this frame.
    runSteps(planFullBitonicSteps(logN));
    noteSortRepairOutcome(state, 'fallback', holder === sortRTB, texSize, camSnap, sortRTA, sortRTB);
  } else {
    noteSortRepairOutcome(state, 'repaired', holder === sortRTB, texSize, camSnap, sortRTA, sortRTB);
  }
  return holder.texture;
}

export function pushTrailFrame(args: {
  config: ParticleConfig;
  gl: THREE.WebGLRenderer;
  simScene: THREE.Scene;
  simCamera: THREE.Camera;
  simMesh: THREE.Mesh;
  blitMat: THREE.ShaderMaterial;
  trailRTs: THREE.WebGLRenderTarget[];
  trailHead: MutableRefObject<number>;
  posTexture: THREE.Texture;
}): void {
  const { config, gl, simScene, simCamera, simMesh, blitMat, trailRTs, trailHead, posTexture } = args;
  if (!config.gpgpuTrailEnabled && !config.gpgpuRibbonEnabled && !config.gpgpuTubeEnabled) return;
  // Trail mechanism (stage 4, S6): an empty ring means the
  // Aux-type trail is selected — no history is recorded (the
  // ring targets were never built). In 'history' mode the
  // ring always has MAX_TRAIL entries, so this guard never
  // fires there.
  if (trailRTs.length === 0) return;

  blitMat.uniforms.uTex.value = posTexture;
  simMesh.material = blitMat;
  gl.setRenderTarget(trailRTs[trailHead.current]);
  gl.render(simScene, simCamera);
  trailHead.current = (trailHead.current + 1) % MAX_TRAIL;
}

export function applyLodPolicy(args: {
  config: ParticleConfig;
  lodSystem: LodSystem;
  texSize: number;
  velSimMat: THREE.ShaderMaterial;
  drawGeo: THREE.BufferGeometry;
  streakGeo: THREE.BufferGeometry;
  /** Streaklet draw geometry over the grid (null for every
   *  other particle type, and over the atlas supply, whose
   *  count is the cloud's own). */
  streakletGeo?: THREE.InstancedBufferGeometry | null;
}): number {
  const { config, lodSystem, texSize, velSimMat, drawGeo, streakGeo } = args;
  const lodCount = config.autoLod ? lodSystem.getEffectiveCount(config.gpgpuCount) : config.gpgpuCount;
  const activeCount = Math.min(lodCount, texSize * texSize);

  if (config.autoLod && lodSystem.shouldSkipExpensive()) {
    velSimMat.uniforms.uNBodyEnabled.value = false;
    velSimMat.uniforms.uSphEnabled.value = false;
    velSimMat.uniforms.uBoidsEnabled.value = false;
  }

  drawGeo.setDrawRange(0, activeCount);
  streakGeo.setDrawRange(0, activeCount * 2);
  // Particles are instances here, so the count caps instances.
  if (args.streakletGeo) args.streakletGeo.instanceCount = activeCount;
  return activeCount;
}

const splatLodDriverState: SplatLodDriverState = createSplatLodDriverState();

/**
 * Splat distance LOD (plan (3) unit S4): the frame driver
 * for the columns LOD. Publishes the display set to its
 * store slot when a chunk's level flips for the current
 * camera; the draw assets resolve and consume it. A
 * no-op while the LOD key is off (the slot stays clear).
 */
export function applySplatLodPolicy(args: {
  config: ParticleConfig;
  camera: THREE.Camera;
}): void {
  const p = args.camera.position;
  stepSplatLodDriver(splatLodDriverState, args.config, getSplatColumns(), [p.x, p.y, p.z]);
}

/**
 * Streamed SOG (plan (3) unit S5): the frame driver for
 * the active streamed session — it follows the camera for
 * level selection and chunk fetching, republishing the
 * display set as finer chunks arrive. With the stream key
 * off, an active session is ended (its last published set
 * stays as a static column set).
 */
export function applyStreamedSplatPolicy(args: {
  config: ParticleConfig;
  camera: THREE.Camera;
}): void {
  if (args.config.gpgpuSplatStreamEnabled !== true) {
    if (streamedSplatSessionActive()) destroyStreamedSplatSession();
    return;
  }
  const p = args.camera.position;
  updateStreamedSplatSessionCamera([p.x, p.y, p.z]);
}

// Group materials (PM-G): the per-particle resolved
// channel textures, rebuilt only when the payloads, the
// pool size or the attribute texture change. The cache
// is per material; a rebuild disposes the old textures.
const gmSupplyCache = new WeakMap<THREE.ShaderMaterial, {
  sig: string;
  texSize: number;
  attr: THREE.Texture;
  textures: THREE.DataTexture[];
}>();

function syncGroupMaterialUniforms(
  mat: THREE.ShaderMaterial,
  config: ParticleConfig,
  attrTexture: THREE.Texture | null,
  texSize: number | undefined,
): void {
  if (!mat.uniforms.uGmEnabled) return;
  if (!groupMaterialVariantOn(config) || !attrTexture || !texSize) {
    mat.uniforms.uGmEnabled.value = false;
    return;
  }
  const data = (attrTexture as THREE.DataTexture).image?.data as Float32Array | undefined;
  if (!data) {
    mat.uniforms.uGmEnabled.value = false;
    return;
  }
  const sig = groupMaterialSignature(config);
  const cached = gmSupplyCache.get(mat);
  if (cached && cached.sig === sig && cached.texSize === texSize && cached.attr === attrTexture) return;
  if (cached) for (const t of cached.textures) t.dispose();
  const built = buildGroupMaterialData(config, data, texSize * texSize, texSize);
  const mk = (arr: Float32Array): THREE.DataTexture => {
    const t = new THREE.DataTexture(arr, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = THREE.NearestFilter;
    t.magFilter = THREE.NearestFilter;
    t.needsUpdate = true;
    return t;
  };
  const textures = [mk(built.values0), mk(built.values1), mk(built.values2), mk(built.mask)];
  gmSupplyCache.set(mat, { sig, texSize, attr: attrTexture, textures });
  if (mat.uniforms.uGmTex0) mat.uniforms.uGmTex0.value = textures[0];
  if (mat.uniforms.uGmTex1) mat.uniforms.uGmTex1.value = textures[1];
  if (mat.uniforms.uGmTex2) mat.uniforms.uGmTex2.value = textures[2];
  if (mat.uniforms.uGmMaskTex) mat.uniforms.uGmMaskTex.value = textures[3];
  mat.uniforms.uGmEnabled.value = built.any;
}

export function syncVisualUniforms(args: {
  config: ParticleConfig;
  activeCount: number;
  assets: GpgpuAssetBundle;
  posTexture: THREE.Texture;
  velTexture: THREE.Texture;
  finalSortTex: THREE.Texture | null;
  // Named attributes (Phase AK): the attribute texture, or null
  // while no consumer is active — null resolves the draw drives
  // off and keeps the legacy draw bit-identical.
  attrTexture?: THREE.Texture | null;
  // Layer materials (mask unit 3): the evaluated
  // per-particle material textures, or null — null resolves
  // the draw enable off and keeps the flat material exact.
  layerMatTextures?: { a: THREE.Texture; b: THREE.Texture } | null;
  groupDisplayTexture?: THREE.Texture | null;
  // Vellum crack visualisation (Phase 19 stage 3): the tear
  // state texture (this frame's output), or null — null keeps
  // the crack flag off and the draw bit-identical.
  vellumStateTexture?: THREE.Texture | null;
  // Rigid cluster colouring (Phase 20 stage 1): the rigid cell
  // texture (per-particle body index in .w) and the per-body
  // cluster colour LUT of the current bake, or null — null
  // keeps the cluster supply off and the draw bit-identical.
  rigidCellTexture?: THREE.Texture | null;
  rigidClusterLutTexture?: THREE.Texture | null;
  // Live display action (Grammar 2.0 stage 1, slice 1C): the
  // REP output texture of this frame, or null — null keeps
  // the display supply off and the draw bit-identical.
  ruleLiveTexture?: THREE.Texture | null;
  // Rule pose (RULE-POSE): the velocity-effects pass's
  // carrier texture of this frame, or null — null keeps
  // the pose supply off and the points draw on its stock
  // size / rotation.
  ruleVelFxTexture?: THREE.Texture | null;
  // Spin channel (Grammar 2.0 stage 2, B3): the spin pass's
  // latest state texture, or null while the channel is off —
  // null keeps both draw consumers on their analytic forms.
  spinTexture?: THREE.Texture | null;
  // Orientation channel (Limit plan stage 4, S2): the orient
  // pass's latest posture texture, or null while the channel
  // is off — null keeps the geometry draw on its stock string.
  orientTexture?: THREE.Texture | null;
  // Splat columns sort (Layer 1 WP7 Phase C3): this frame's
  // depth-sort texture over the splat column data's centre
  // texture, or null while the input form is the pool — null
  // keeps the splat supply on the pool sort texture.
  splatColumnsSortTex?: THREE.Texture | null;
  texSize?: number;
  time?: number;
  // Density compensation (Phase DN): drawing-buffer size in
  // physical pixels (gl.domElement.width/height at the call
  // site), read fresh every frame so resize / DPR changes and
  // the deterministic renderer's export resize are followed.
  viewportSizePx?: { x: number; y: number };
}): void {
  const { activeCount, assets, posTexture, velTexture, finalSortTex, texSize, time } = args;
  // Colour master gate (Layer 1 WP7, Phase A follow-up): this
  // per-frame sync reads the raw colour-feature keys, so the
  // config is resolved once at the entry — with the master off,
  // every colour uniform below syncs its off value even when a
  // live panel edit left an individual feature key on. The
  // resolution is idempotent (it returns its input unchanged
  // when the master is on or every feature is already off) and
  // touches only the colour-feature keys, so the texture
  // hand-off and every non-colour read are unaffected.
  const config = resolveColorMaster(args.config);
  const {
    drawMat,
    trailRTs,
    trailMats,
    trailHead,
    ribbonMats,
    ribbonGeo,
    tubeMats,
    tubeGeo,
    streakMat,
    geomMat,
    instGeo,
    speciesGeos,
    speciesTotals,
    volumetricGeo,
    volumetricMat,
    splatMat,
    splatColumns,
    splatColumnsForm,
    splatColumnsTextures,
  } = assets;

  // Ring (attractor space mode): every visual material that
  // samples the population's positions gets the same draw-side
  // -z offset, so the legacy band is drawn centred as a ring.
  // 0 in every other mode, which keeps those paths identical.
  const ringOffsetZ = config.gpgpuAttractorEnabled && config.gpgpuAttractorSpaceMode === 'ring'
    ? ATTRACTOR_RING_Z_SHIFT
    : 0;
  if (drawMat.uniforms.uRingOffsetZ) drawMat.uniforms.uRingOffsetZ.value = ringOffsetZ;
  if (streakMat.uniforms.uRingOffsetZ) streakMat.uniforms.uRingOffsetZ.value = ringOffsetZ;
  if (geomMat.uniforms.uRingOffsetZ) geomMat.uniforms.uRingOffsetZ.value = ringOffsetZ;
  if (volumetricMat.uniforms.uRingOffsetZ) volumetricMat.uniforms.uRingOffsetZ.value = ringOffsetZ;
  for (const m of trailMats) if (m.uniforms.uRingOffsetZ) m.uniforms.uRingOffsetZ.value = ringOffsetZ;
  for (const m of ribbonMats) if (m.uniforms.uRingOffsetZ) m.uniforms.uRingOffsetZ.value = ringOffsetZ;
  for (const m of tubeMats) if (m.uniforms.uRingOffsetZ) m.uniforms.uRingOffsetZ.value = ringOffsetZ;

  drawMat.uniforms.uPosTex.value = posTexture;
  drawMat.uniforms.uVelTex.value = velTexture;
  // Named attributes (Phase AK): the draw drives engage only
  // when the attribute texture exists (the runtime builds it
  // only while a consumer is active).
  {
    const attrConsumers = resolveAttrConsumers(config);
    const attrTexture = args.attrTexture ?? null;
    if (drawMat.uniforms.uAttrTex) drawMat.uniforms.uAttrTex.value = attrTexture;
    // Sprite frame attr channel (gap H, 2026-12-01
    // crosscheck): the vertex shader's attr frame branch
    // reads the texture only while this same enable is up,
    // so the drive is a draw-side consumer of its own —
    // without this term the branch stays dark even when
    // another consumer stood the bake. The predicate is
    // the same one the bake's standing condition uses.
    const spriteFrameAttrStands = spriteFrameChannelActive(config)
      && resolveSpriteFrameDrive(config).channel === 'attr'
      && resolveSpriteFrameDrive(config).slot >= 0;
    if (drawMat.uniforms.uAttrEnabled) drawMat.uniforms.uAttrEnabled.value = !!attrTexture && (attrConsumers.sizeActive || attrConsumers.brightActive || attrConsumers.colorActive || spriteFrameAttrStands);
    if (drawMat.uniforms.uAttrSizeSlot) drawMat.uniforms.uAttrSizeSlot.value = normalizeAttrSlot(config.gpgpuAttrSizeSlot);
    if (drawMat.uniforms.uAttrSizeAmount) drawMat.uniforms.uAttrSizeAmount.value = Math.max(0, Math.min(1, config.gpgpuAttrSizeAmount ?? 1));
    if (drawMat.uniforms.uAttrBrightSlot) drawMat.uniforms.uAttrBrightSlot.value = normalizeAttrSlot(config.gpgpuAttrBrightSlot);
    if (drawMat.uniforms.uAttrBrightAmount) drawMat.uniforms.uAttrBrightAmount.value = Math.max(0, Math.min(1, config.gpgpuAttrBrightAmount ?? 1));
    // Colour drive (Phase CL): slots resolved from the names —
    // the single source of truth — and only while the drive
    // resolved active; otherwise the uniforms stay off / -1 and
    // vAttrColor remains exactly vec3(1.0).
    const colorSlots = attrConsumers.colorActive
      ? resolveAttrColorSlots(normalizeAttrNames(config.gpgpuAttrNames))
      : null;
    if (drawMat.uniforms.uAttrColorEnabled) drawMat.uniforms.uAttrColorEnabled.value = !!attrTexture && !!colorSlots;
    if (drawMat.uniforms.uAttrColorSlotR) drawMat.uniforms.uAttrColorSlotR.value = colorSlots ? colorSlots[0] : -1;
    if (drawMat.uniforms.uAttrColorSlotG) drawMat.uniforms.uAttrColorSlotG.value = colorSlots ? colorSlots[1] : -1;
    if (drawMat.uniforms.uAttrColorSlotB) drawMat.uniforms.uAttrColorSlotB.value = colorSlots ? colorSlots[2] : -1;
    // Group colour gating (Phase DG): the gate predicate is
    // derived exactly as for the velocity force gate (predicate
    // group supplies its predicate, baked group reads slot 3
    // above 0.5); a dangling reference resolves to no predicate
    // and the gating stays off.
    const groupGate = resolveGroupGate(parseGpgpuGroups(config.gpgpuGroupsData ?? ''), config.gpgpuGroupRef ?? '');
    const gatePredicate = groupGate.kind === 'predicate'
      ? groupGate.predicate
      : groupGate.kind === 'baked'
        ? { slot: groupGate.slot, mode: 'above' as const, low: 0.5, high: 1, invert: false }
        : null;
    if (drawMat.uniforms.uGroupColorEnabled) drawMat.uniforms.uGroupColorEnabled.value = !!attrTexture && attrConsumers.groupColorActive && gatePredicate !== null;
    syncGroupMaterialUniforms(drawMat, config, attrTexture, texSize);
    if (gatePredicate) {
      if (drawMat.uniforms.uGroupSlot) drawMat.uniforms.uGroupSlot.value = gatePredicate.slot;
      if (drawMat.uniforms.uGroupMode) drawMat.uniforms.uGroupMode.value = { below: 0, above: 1, band: 2 }[gatePredicate.mode] ?? 1;
      if (drawMat.uniforms.uGroupLow) drawMat.uniforms.uGroupLow.value = gatePredicate.low;
      if (drawMat.uniforms.uGroupHigh) drawMat.uniforms.uGroupHigh.value = gatePredicate.high;
      if (drawMat.uniforms.uGroupInvert) drawMat.uniforms.uGroupInvert.value = gatePredicate.invert;
    }
    // Group display rules (family 7 remainder): the baked
    // resolution texture stands while a group authors a
    // display rule; the variant chunk reads it only while
    // this is on.
    if (drawMat.uniforms.uGroupDisplayEnabled) drawMat.uniforms.uGroupDisplayEnabled.value = !!args.groupDisplayTexture;
    if (drawMat.uniforms.uGroupDisplayTex) drawMat.uniforms.uGroupDisplayTex.value = args.groupDisplayTexture ?? null;
  }
  // Point-cloud atlas supply (GS-14 stage 2, unit 3 =
  // R-A): while the atlas assets stand, the draw's atlas
  // uniforms point at the cloud's textures and the ready
  // drive goes up (the scene mounts the atlas geometry
  // on the same condition); the staged upload advances
  // one band per frame here — band 0 is queued on the
  // first frame the supply stands, ahead of the
  // textures' first bind in that frame's render. While
  // no supply stands the drive stays down and the
  // variant's fetches keep the stock grid reads.
  {
    const pca = assets.pointCloudAtlasAssets ?? null;
    if (drawMat.uniforms.uAtlasPosTex) drawMat.uniforms.uAtlasPosTex.value = pca ? pca.textures.positionTex : null;
    if (drawMat.uniforms.uAtlasAttrTex) drawMat.uniforms.uAtlasAttrTex.value = pca ? pca.textures.attributeTex : null;
    if (drawMat.uniforms.uAtlasReady) drawMat.uniforms.uAtlasReady.value = !!pca;
    if (drawMat.uniforms.uAtlasDims && pca) {
      (drawMat.uniforms.uAtlasDims.value as THREE.Vector2).set(pca.atlas.width, pca.atlas.height);
    }
    // World placement of the unit-space atlas payload:
    // the same worldScale definition the morph bake
    // uses (the useGpgpuRuntime formula), driven every
    // frame so config changes track without a rebuild.
    if (drawMat.uniforms.uAtlasWorldScale) drawMat.uniforms.uAtlasWorldScale.value = config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48;
    if (pca && pca.nextBand < attrAtlasBandCount(pca.atlas)) {
      queueAttrAtlasBandUpload(pca.textures.positionTex, pca.atlas, pca.nextBand);
      queueAttrAtlasBandUpload(pca.textures.attributeTex, pca.atlas, pca.nextBand);
      pca.nextBand += 1;
    }
  }
  drawMat.uniforms.uColor.value.setStyle(config.gpgpuColor);
  drawMat.uniforms.uSize.value = config.gpgpuSize;
  if (drawMat.uniforms.uKuramotoEnabled) drawMat.uniforms.uKuramotoEnabled.value = config.gpgpuKuramotoEnabled;
  if (drawMat.uniforms.uKuramotoInfluence) drawMat.uniforms.uKuramotoInfluence.value = config.gpgpuKuramotoInfluence;
  if (drawMat.uniforms.uParticleLifeEnabled) drawMat.uniforms.uParticleLifeEnabled.value = config.gpgpuParticleLifeEnabled;
  if (drawMat.uniforms.uParticleLifeSpecies) drawMat.uniforms.uParticleLifeSpecies.value = Math.max(2, Math.min(6, Math.round(config.gpgpuParticleLifeSpecies)));
  if (texSize !== undefined && drawMat.uniforms.uTexSizeF) drawMat.uniforms.uTexSizeF.value = texSize;
  drawMat.uniforms.uOpacity.value = config.gpgpuOpacity;
  // Density compensation (Phase DN): points draw. Count is the
  // LOD-applied activeCount; viewport falls back to (1,1) only
  // while no call site supplied it (compensation stays off in
  // practice because the config toggle is what enables it and
  // the live call site always supplies the real size).
  if (drawMat.uniforms.uStreakletSize) drawMat.uniforms.uStreakletSize.value = normalizeStreakletSize(config.gpgpuStreakletSize);
  if (drawMat.uniforms.uDensityCompEnabled) drawMat.uniforms.uDensityCompEnabled.value = config.gpgpuDensityCompEnabled;
  if (drawMat.uniforms.uDensityTarget) drawMat.uniforms.uDensityTarget.value = config.gpgpuDensityCompTarget;
  if (drawMat.uniforms.uDensityCount) drawMat.uniforms.uDensityCount.value = activeCount;
  if (drawMat.uniforms.uViewportSizePx && args.viewportSizePx) {
    (drawMat.uniforms.uViewportSizePx.value as THREE.Vector2).set(args.viewportSizePx.x, args.viewportSizePx.y);
  }
  drawMat.uniforms.uVelColorEnabled.value = config.gpgpuVelColorEnabled;
  drawMat.uniforms.uVelColorHueMin.value = config.gpgpuVelColorHueMin;
  drawMat.uniforms.uVelColorHueMax.value = config.gpgpuVelColorHueMax;
  drawMat.uniforms.uVelColorSaturation.value = config.gpgpuVelColorSaturation;
  drawMat.uniforms.uAgeEnabled.value = config.gpgpuAgeEnabled;
  drawMat.uniforms.uAgeMax.value = config.gpgpuAgeMax;
  drawMat.uniforms.uAgeFadeIn.value = config.gpgpuAgeFadeIn;
  drawMat.uniforms.uAgeFadeOut.value = config.gpgpuAgeFadeOut;
  drawMat.uniforms.uAgeColorEnabled.value = config.gpgpuAgeColorEnabled;
  drawMat.uniforms.uAgeColorYoung.value.setStyle(config.gpgpuAgeColorYoung);
  drawMat.uniforms.uAgeColorOld.value.setStyle(config.gpgpuAgeColorOld);
  // Kinetix Color gradient (B2): sync the driver uniforms and rebake
  // the 256px LUT only when the three stops actually change (the key
  // is cached on the material so per-frame sync stays allocation-free).
  if (drawMat.uniforms.uGradEnabled) {
    drawMat.uniforms.uGradEnabled.value = config.gpgpuGradEnabled;
    drawMat.uniforms.uGradDriver.value = GRAD_DRIVER_IDS[config.gpgpuGradDriver] ?? 0;
    drawMat.uniforms.uGradSpatialScale.value = config.gpgpuGradSpatialScale;
    drawMat.uniforms.uGradTime.value = time ?? 0;
    const lut = drawMat.uniforms.uGradLut.value as THREE.DataTexture | null;
    if (lut) {
      const lutKey = `${config.gpgpuGradStart}|${config.gpgpuGradQuarter}|${config.gpgpuGradMid}|${config.gpgpuGradThreeQuarter}|${config.gpgpuGradEnd}|${config.gpgpuGradQuarterPos}|${config.gpgpuGradThreeQuarterPos}|${gradientStopsLutKey(config.gpgpuGradStopPositions, config.gpgpuGradStopColors)}`;
      if (drawMat.userData.gradLutKey !== lutKey) {
        drawMat.userData.gradLutKey = lutKey;
        fillGradientLutDataResolved(lut.image.data as Uint8Array, config.gpgpuGradStart, config.gpgpuGradMid, config.gpgpuGradEnd, config.gpgpuGradQuarter, config.gpgpuGradThreeQuarter, config.gpgpuGradQuarterPos, config.gpgpuGradThreeQuarterPos, config.gpgpuGradStopPositions, config.gpgpuGradStopColors);
        lut.needsUpdate = true;
      }
    }
    // Node colour graph (stage 1): the ramp node's LUT is
    // the same stops in its own texture, rebaked under the
    // same key discipline.
    const nodeLut = drawMat.uniforms.uNodeColorLut?.value as THREE.DataTexture | null;
    if (nodeLut) {
      const nodeLutKey = `${config.gpgpuGradStart}|${config.gpgpuGradQuarter}|${config.gpgpuGradMid}|${config.gpgpuGradThreeQuarter}|${config.gpgpuGradEnd}|${config.gpgpuGradQuarterPos}|${config.gpgpuGradThreeQuarterPos}|${gradientStopsLutKey(config.gpgpuGradStopPositions, config.gpgpuGradStopColors)}`;
      if (drawMat.userData.nodeColorLutKey !== nodeLutKey) {
        drawMat.userData.nodeColorLutKey = nodeLutKey;
        fillGradientLutDataResolved(nodeLut.image.data as Uint8Array, config.gpgpuGradStart, config.gpgpuGradMid, config.gpgpuGradEnd, config.gpgpuGradQuarter, config.gpgpuGradThreeQuarter, config.gpgpuGradQuarterPos, config.gpgpuGradThreeQuarterPos, config.gpgpuGradStopPositions, config.gpgpuGradStopColors);
        nodeLut.needsUpdate = true;
      }
    }
    // Image driver (Phase A): hand the decoded user image to the
    // shader. The lookup is cached by source string, so per-frame
    // sync stays cheap; while the texture is not ready the shader
    // keeps the life LUT (the UI states this fallback explicitly).
    if (drawMat.uniforms.uGradImageTex) {
      // Phase X: a dedicated colour map, when set, replaces the
      // common image as the image driver's input (and as the map
      // texture the Phase U size/opacity paths fall back to is
      // unaffected — those resolve their own sources below, and
      // their dedicated textures take priority in the shader).
      // With no colour source set this is the exact legacy lookup.
      const imageState = config.gpgpuMapColorSource
        ? resolveMapSourceTexture(resolveMapSource(config.gpgpuMapColorSource, config.gpgpuGradImageSource), config)
        : getGradImageTexture(config.gpgpuGradImageSource);
      drawMat.uniforms.uGradImageTex.value = imageState.texture;
      if (drawMat.uniforms.uGradImageReady) drawMat.uniforms.uGradImageReady.value = imageState.ready;
      if (drawMat.uniforms.uGradImageScale) {
        drawMat.uniforms.uGradImageScale.value = 1 / (2 * Math.max(config.gpgpuBounceRadius, 1));
      }
    }
  }
  drawMat.uniforms.uAgeSizeEnabled.value = config.gpgpuAgeSizeEnabled;
  drawMat.uniforms.uAgeSizeStart.value = config.gpgpuAgeSizeStart;
  drawMat.uniforms.uAgeSizeEnd.value = config.gpgpuAgeSizeEnd;
  if (drawMat.uniforms.uAgeSizeCurve) drawMat.uniforms.uAgeSizeCurve.value = config.gpgpuAgeSizeCurve === 'bell' ? 1 : 0;
  // Age curves + Layer Maps + sprite image (Phase U). The point
  // lists are sanitised on the way in (exactly five finite, clamped
  // values) so a malformed preset can never push NaN into the
  // shader; the sprite lookup is cached by source string, like the
  // gradient image above. The map amounts reuse the gradient image
  // uniforms synced in the gradient block (texture / ready / scale
  // are refreshed every frame regardless of the colour driver).
  if (drawMat.uniforms.uAgeCurveSizeEnabled) {
    drawMat.uniforms.uAgeCurveSizeEnabled.value = config.gpgpuAgeCurveSizeEnabled;
    drawMat.uniforms.uAgeCurveSize.value = normalizeAgeCurvePoints(config.gpgpuAgeCurveSizePoints);
  }
  if (drawMat.uniforms.uAgeCurveOpacityEnabled) {
    drawMat.uniforms.uAgeCurveOpacityEnabled.value = config.gpgpuAgeCurveOpacityEnabled;
    drawMat.uniforms.uAgeCurveOpacity.value = normalizeAgeCurvePoints(config.gpgpuAgeCurveOpacityPoints);
  }
  // Age free curves (Grammar 2.0 stage 2, B4): the padded knot
  // arrays for the variant strings. The draw side never
  // suppressed a flat curve (×1 is exact), so the Enabled
  // uniforms above keep their plain meaning; the variant
  // decides which evaluation the block runs.
  if (drawMat.uniforms.uAgeCurveSizeFreeT) {
    const sizeFree = resolveAgeFreeCurve(config, 'size');
    drawMat.uniforms.uAgeCurveSizeFreeT.value = sizeFree.flatT;
    drawMat.uniforms.uAgeCurveSizeFreeV.value = sizeFree.flatV;
  }
  if (drawMat.uniforms.uAgeCurveOpacityFreeT) {
    const opacityFree = resolveAgeFreeCurve(config, 'opacity');
    drawMat.uniforms.uAgeCurveOpacityFreeT.value = opacityFree.flatT;
    drawMat.uniforms.uAgeCurveOpacityFreeV.value = opacityFree.flatV;
  }
  if (drawMat.uniforms.uMapSizeAmount) drawMat.uniforms.uMapSizeAmount.value = config.gpgpuMapSizeAmount;
  if (drawMat.uniforms.uMapOpacityAmount) drawMat.uniforms.uMapOpacityAmount.value = config.gpgpuMapOpacityAmount;
  // Per-property maps / displacement / raster mask (Phase X): a
  // dedicated source, when set, is handed to the shader as that
  // property's own texture (the shader gives it priority over the
  // common image); displacement resolves dedicated-then-common;
  // the mask texture feeds the fragment clip. Unset sources leave
  // ready = false, which is exactly the Phase U fallback path.
  if (drawMat.uniforms.uMapSizeTex) {
    const state = config.gpgpuMapSizeSource ? resolveMapSourceTexture(config.gpgpuMapSizeSource, config) : null;
    drawMat.uniforms.uMapSizeTex.value = state ? state.texture : null;
    if (drawMat.uniforms.uMapSizeReady) drawMat.uniforms.uMapSizeReady.value = state ? state.ready : false;
  }
  if (drawMat.uniforms.uMapOpacityTex) {
    const state = config.gpgpuMapOpacitySource ? resolveMapSourceTexture(config.gpgpuMapOpacitySource, config) : null;
    drawMat.uniforms.uMapOpacityTex.value = state ? state.texture : null;
    if (drawMat.uniforms.uMapOpacityReady) drawMat.uniforms.uMapOpacityReady.value = state ? state.ready : false;
  }
  if (drawMat.uniforms.uMapDisplaceTex) {
    const displaceSource = resolveMapSource(config.gpgpuMapDisplaceSource, config.gpgpuGradImageSource);
    const state = !displaceSource
      ? null
      : config.gpgpuMapDisplaceSource
        ? resolveMapSourceTexture(displaceSource, config)
        : getGradImageTexture(displaceSource);
    drawMat.uniforms.uMapDisplaceTex.value = state ? state.texture : null;
    if (drawMat.uniforms.uMapDisplaceReady) drawMat.uniforms.uMapDisplaceReady.value = state ? state.ready : false;
    if (drawMat.uniforms.uMapDisplaceAmount) drawMat.uniforms.uMapDisplaceAmount.value = config.gpgpuMapDisplaceAmount;
    if (drawMat.uniforms.uMapDisplaceRadius) drawMat.uniforms.uMapDisplaceRadius.value = Math.max(config.gpgpuBounceRadius, 1);
  }
  // Noise field map (Phase AY): the field parameters are shared
  // by the vertex (size / displacement) and the fragment (the
  // 'noise' gradient driver); the field clock is the same time
  // as uGradTime, so evolution follows the deterministic render
  // clock. Values resolve through the lib/noiseFieldMap.ts
  // clamps the unit tests pin.
  if (drawMat.uniforms.uNoiseMapScale) drawMat.uniforms.uNoiseMapScale.value = clampNoiseMapScale(config.gpgpuNoiseMapScale);
  if (drawMat.uniforms.uNoiseMapEvolve) drawMat.uniforms.uNoiseMapEvolve.value = clampNoiseMapEvolve(config.gpgpuNoiseMapEvolve);
  if (drawMat.uniforms.uNoiseMapTime) drawMat.uniforms.uNoiseMapTime.value = time ?? 0;
  if (drawMat.uniforms.uNoiseMapSizeAmount) drawMat.uniforms.uNoiseMapSizeAmount.value = clampNoiseMapAmount(config.gpgpuNoiseMapSizeAmount);
  if (drawMat.uniforms.uNoiseMapDisplaceAmount) drawMat.uniforms.uNoiseMapDisplaceAmount.value = clampNoiseMapAmount(config.gpgpuNoiseMapDisplaceAmount);
  if (drawMat.uniforms.uNoiseMapKind) drawMat.uniforms.uNoiseMapKind.value = noiseMapKindIndex(normalizeNoiseMapKind(config.gpgpuNoiseMapKind));
  if (drawMat.uniforms.uNoiseMapOctaves) drawMat.uniforms.uNoiseMapOctaves.value = clampNoiseMapOctaves(config.gpgpuNoiseMapOctaves);
  if (drawMat.uniforms.uMaskTex) {
    const state = config.gpgpuMaskSource ? resolveMapSourceTexture(config.gpgpuMaskSource, config) : null;
    drawMat.uniforms.uMaskTex.value = state ? state.texture : null;
    if (drawMat.uniforms.uMaskReady) drawMat.uniforms.uMaskReady.value = state ? state.ready : false;
    if (drawMat.uniforms.uMaskMode) drawMat.uniforms.uMaskMode.value = config.gpgpuMaskMode === 'clip' ? 1 : config.gpgpuMaskMode === 'shape' ? 2 : 0;
    if (drawMat.uniforms.uMaskThreshold) drawMat.uniforms.uMaskThreshold.value = config.gpgpuMaskThreshold;
    if (drawMat.uniforms.uMaskInvert) drawMat.uniforms.uMaskInvert.value = config.gpgpuMaskInvert;
  }
  if (drawMat.uniforms.uSpriteImageTex) {
    const spriteState = getSpriteImageTexture(config.gpgpuSpriteImage);
    drawMat.uniforms.uSpriteImageTex.value = spriteState.texture;
    if (drawMat.uniforms.uSpriteImageReady) drawMat.uniforms.uSpriteImageReady.value = spriteState.ready;
    // Sprite image colour (#486, C-7): the colour bake is
    // bound and flagged ready only while the colour
    // reaches (the colour master on — spriteImageColor
    // Reaches in lib/gpgpuColorRamp.ts; this config is the
    // master-resolved one and the master key survives
    // resolution). With the master off the ready flag stays
    // false and the sprite keeps the monochrome bake.
    if (drawMat.uniforms.uSpriteImageColorTex) drawMat.uniforms.uSpriteImageColorTex.value = spriteState.colorTexture;
    if (drawMat.uniforms.uSpriteImageColorReady) drawMat.uniforms.uSpriteImageColorReady.value = spriteImageColorReaches(config) && spriteState.colorReady;
    // Sprite sheet (Phase AD): sanitized through the same pure
    // normalizers the unit tests pin (lib/spriteSheet.ts).
    if (drawMat.uniforms.uSpriteSheetCols) drawMat.uniforms.uSpriteSheetCols.value = normalizeSpriteSheetDimension(config.gpgpuSpriteSheetCols);
    if (drawMat.uniforms.uSpriteSheetRows) drawMat.uniforms.uSpriteSheetRows.value = normalizeSpriteSheetDimension(config.gpgpuSpriteSheetRows);
    if (drawMat.uniforms.uSpriteSheetMode) drawMat.uniforms.uSpriteSheetMode.value = spriteFrameModeIndex(config.gpgpuSpriteFrameMode);
    if (drawMat.uniforms.uSpriteSheetFps) drawMat.uniforms.uSpriteSheetFps.value = normalizeSpriteFrameFps(config.gpgpuSpriteFrameFps);
    if (drawMat.uniforms.uSpriteSheetLoop) drawMat.uniforms.uSpriteSheetLoop.value = config.gpgpuSpriteLoop;
    // Sprite shading (unit sprite-smoke-shading, candidate A):
    // the variant's uniforms follow the keys every frame; the
    // tex size tracks the decoded sprite texture so the
    // gradient step is one texel at any sheet resolution.
    if (drawMat.uniforms.uSpriteShadeStrength) drawMat.uniforms.uSpriteShadeStrength.value = normalizeSpriteShadeStrength(config.gpgpuSpriteShadeStrength);
    if (drawMat.uniforms.uSpriteShadeLightDir) drawMat.uniforms.uSpriteShadeLightDir.value.set(normalizeSpriteShadeLightComponent(config.gpgpuSpriteShadeLightX, 0.5), normalizeSpriteShadeLightComponent(config.gpgpuSpriteShadeLightY, 0.7));
    if (drawMat.uniforms.uSpriteShadeTexSize && spriteState.texture) {
      const spriteImage = spriteState.texture.image as { width?: number; height?: number } | undefined;
      if (spriteImage?.width && spriteImage?.height) drawMat.uniforms.uSpriteShadeTexSize.value.set(spriteImage.width, spriteImage.height);
    }
    // Sprite frame channel (Limit plan stage 4, S3): the
    // channel drive uniforms exist in the shader only in the
    // channel variant string; the guarded writes keep the
    // stock materials untouched.
    if (drawMat.uniforms.uSpriteFrameChannel) drawMat.uniforms.uSpriteFrameChannel.value = spriteFrameChannelIndex(normalizeSpriteFrameChannel(config.gpgpuSpriteFrameChannel));
    if (drawMat.uniforms.uSpriteFrameSlot) drawMat.uniforms.uSpriteFrameSlot.value = normalizeSpriteFrameSlot(config.gpgpuSpriteFrameSlot);
    if (drawMat.uniforms.uSpriteFrameRange) drawMat.uniforms.uSpriteFrameRange.value = normalizeSpriteFrameRange(config.gpgpuSpriteFrameRange);
    // Sprite rotation (Phase AX): degrees → radians at this site;
    // the angle law itself is lib/spriteRotation.ts.
    if (drawMat.uniforms.uSpriteRotInitial) drawMat.uniforms.uSpriteRotInitial.value = (config.gpgpuSpriteRotInitial ?? 0) * Math.PI / 180;
    if (drawMat.uniforms.uSpriteRotSpeed) drawMat.uniforms.uSpriteRotSpeed.value = (config.gpgpuSpriteRotSpeed ?? 0) * Math.PI / 180;
    if (drawMat.uniforms.uSpriteRotDamping) drawMat.uniforms.uSpriteRotDamping.value = Math.max(0, Math.min(10, config.gpgpuSpriteRotDamping ?? 0));
    if (drawMat.uniforms.uSpriteRotRandom) drawMat.uniforms.uSpriteRotRandom.value = Math.max(0, Math.min(1, config.gpgpuSpriteRotRandom ?? 0));
  }
  // 3D light (Phase T): position / intensity / radius are plain
  // values; the cone direction is normalised on the way in (a zero
  // vector falls back to straight down, matching lib/gpgpuLight.ts).
  if (drawMat.uniforms.uLightEnabled) {
    drawMat.uniforms.uLightEnabled.value = config.gpgpuLightEnabled;
    (drawMat.uniforms.uLightPos.value as THREE.Vector3).set(config.gpgpuLightPosX, config.gpgpuLightPosY, config.gpgpuLightPosZ);
    drawMat.uniforms.uLightIntensity.value = config.gpgpuLightIntensity;
    drawMat.uniforms.uLightRadius.value = config.gpgpuLightRadius;
    drawMat.uniforms.uLightConeEnabled.value = config.gpgpuLightConeEnabled;
    drawMat.uniforms.uLightConeAngleDeg.value = config.gpgpuLightConeAngleDeg;
    const dir = normalizeLightDir(config.gpgpuLightDirX, config.gpgpuLightDirY, config.gpgpuLightDirZ);
    (drawMat.uniforms.uLightConeDir.value as THREE.Vector3).set(dir[0], dir[1], dir[2]);
  }
  // Light units 2-4 (stage 2, E4): the entries exist on the
  // material from creation; the light-units variant declares
  // them, the stock shader declares none — hence the guarded
  // writes, like the Phase Z tunnel block below.
  for (const n of [2, 3, 4] as const) {
    const p = `gpgpuLight${n}` as 'gpgpuLight2' | 'gpgpuLight3' | 'gpgpuLight4';
    const rec = config as unknown as Record<string, unknown>;
    if (drawMat.uniforms[`uLight${n}Enabled`]) drawMat.uniforms[`uLight${n}Enabled`].value = rec[`${p}Enabled`] === true;
    if (drawMat.uniforms[`uLight${n}Pos`]) (drawMat.uniforms[`uLight${n}Pos`].value as THREE.Vector3).set(
      (rec[`${p}PosX`] as number) ?? 0, (rec[`${p}PosY`] as number) ?? 0, (rec[`${p}PosZ`] as number) ?? 0);
    if (drawMat.uniforms[`uLight${n}Intensity`]) drawMat.uniforms[`uLight${n}Intensity`].value = (rec[`${p}Intensity`] as number) ?? 1;
    if (drawMat.uniforms[`uLight${n}Radius`]) drawMat.uniforms[`uLight${n}Radius`].value = (rec[`${p}Radius`] as number) ?? 3;
  }
  // PBR material (PBR-1): the entries exist on the material
  // from creation; only the pbr variant's shader declares
  // them — hence the guarded writes. The direct light reuses
  // the Phase T light keys; while that light is disabled the
  // PBR direct term is zero (the environment term remains).
  if (pbrPointsActive(config) && drawMat.uniforms.uPbrBaseColor) {
    const pbr = resolveLayeredPbrMaterial(config);
    (drawMat.uniforms.uPbrBaseColor.value as THREE.Vector3).set(pbr.baseColor[0], pbr.baseColor[1], pbr.baseColor[2]);
    if (drawMat.uniforms.uPbrMetallic) drawMat.uniforms.uPbrMetallic.value = pbr.metallic;
    if (drawMat.uniforms.uPbrRoughness) drawMat.uniforms.uPbrRoughness.value = pbr.roughness;
    if (drawMat.uniforms.uPbrSpecularLevel) drawMat.uniforms.uPbrSpecularLevel.value = pbr.specularLevel;
    if (drawMat.uniforms.uPbrClearcoat) drawMat.uniforms.uPbrClearcoat.value = pbr.clearcoat;
    if (drawMat.uniforms.uPbrClearcoatRoughness) drawMat.uniforms.uPbrClearcoatRoughness.value = pbr.clearcoatRoughness;
    if (drawMat.uniforms.uPbrSubsurface) drawMat.uniforms.uPbrSubsurface.value = pbr.subsurface;
    if (drawMat.uniforms.uPbrSheen) drawMat.uniforms.uPbrSheen.value = pbr.sheen;
    if (drawMat.uniforms.uPbrSheenRoughness) drawMat.uniforms.uPbrSheenRoughness.value = pbr.sheenRoughness;
    if (drawMat.uniforms.uPbrAnisotropy) drawMat.uniforms.uPbrAnisotropy.value = pbr.anisotropy;
    if (drawMat.uniforms.uPbrAnisotropyRotation) drawMat.uniforms.uPbrAnisotropyRotation.value = pbr.anisotropyRotation;
    if (drawMat.uniforms.uPbrIridescence) drawMat.uniforms.uPbrIridescence.value = pbr.iridescence;
    if (drawMat.uniforms.uPbrIridescenceIor) drawMat.uniforms.uPbrIridescenceIor.value = pbr.iridescenceIor;
    if (drawMat.uniforms.uPbrIridescenceThickness) drawMat.uniforms.uPbrIridescenceThickness.value = pbr.iridescenceThickness;
    if (drawMat.uniforms.uPbrEnvIntensity) drawMat.uniforms.uPbrEnvIntensity.value = pbr.envIntensity;
    if (drawMat.uniforms.uPbrLightPos) (drawMat.uniforms.uPbrLightPos.value as THREE.Vector3).set(config.gpgpuLightPosX, config.gpgpuLightPosY, config.gpgpuLightPosZ);
    if (drawMat.uniforms.uPbrLightIntensity) drawMat.uniforms.uPbrLightIntensity.value = config.gpgpuLightEnabled ? config.gpgpuLightIntensity : 0;
    if (drawMat.uniforms.uPbrLightRadius) drawMat.uniforms.uPbrLightRadius.value = config.gpgpuLightRadius;
  }
  // Layer materials (mask unit 3): guarded writes, like
  // the PBR block above — the entries exist from creation.
  if (drawMat.uniforms.uLayerMatTexA) drawMat.uniforms.uLayerMatTexA.value = args.layerMatTextures?.a ?? null;
  if (drawMat.uniforms.uLayerMatTexB) drawMat.uniforms.uLayerMatTexB.value = args.layerMatTextures?.b ?? null;
  if (drawMat.uniforms.uLayerMatEnabled) drawMat.uniforms.uLayerMatEnabled.value = !!args.layerMatTextures;
  // Occlusion-map shadow (Phase Z): the baked grid for the point
  // receiver. Inactive (no texture) yields exactly 1.0 in the
  // vertex shader, so the legacy draw stays bit-identical.
  if (drawMat.uniforms.uShadowEnabled) {
    const shadowTex = getShadowOcclusionTexture(config);
    drawMat.uniforms.uShadowEnabled.value = shadowTex !== null;
    drawMat.uniforms.uShadowStrength.value = config.gpgpuShadowStrength;
    drawMat.uniforms.uShadowMap.value = shadowTex;
    if (drawMat.uniforms.uShadowReady) drawMat.uniforms.uShadowReady.value = shadowTex !== null;
    if (drawMat.uniforms.uShadowExtent) drawMat.uniforms.uShadowExtent.value = shadowCacheExtent;
    if (drawMat.uniforms.uShadowHeightScale) drawMat.uniforms.uShadowHeightScale.value = shadowCacheHeightScale;
    // Tunnel occlusion bake (Round 83/84 gap 7): the entries
    // exist on the material from creation; the tunnel variant
    // declares them, the stock shader declares none.
    if (drawMat.uniforms.uShadowTunnelMap) {
      const tunnelTex = getShadowTunnelOcclusionTexture(config);
      drawMat.uniforms.uShadowTunnelMap.value = tunnelTex;
      if (drawMat.uniforms.uShadowTunnelReady) drawMat.uniforms.uShadowTunnelReady.value = tunnelTex !== null;
    }
  }
  // True shadow map (Phase 23, wiring stage 2): the GPGPU
  // points receive from the same shared store the terrain
  // mesh reads (components/LightShadowCapture.tsx publishes
  // it only while the strength is positive). No source yet
  // (first frames, or strength back at 0) resolves ready 0,
  // and kaloShadowFactor then returns exactly 1.0 — the same
  // not-ready contract as the terrain receiver. The uniform
  // entries always exist on the draw material (the stock
  // shader simply declares none of them); every write is
  // guarded like the Phase Z block above.
  if (drawMat.uniforms.uShadowMapTex) {
    const smapSource = getLightShadowSource();
    if (smapSource) {
      drawMat.uniforms.uShadowMapTex.value = smapSource.texture;
      if (drawMat.uniforms.uLightViewProj) {
        (drawMat.uniforms.uLightViewProj.value as THREE.Matrix4).copy(smapSource.viewProj);
      }
      if (drawMat.uniforms.uShadowMapReady) drawMat.uniforms.uShadowMapReady.value = 1;
    } else {
      if (drawMat.uniforms.uShadowMapReady) drawMat.uniforms.uShadowMapReady.value = 0;
    }
    if (drawMat.uniforms.uShadowMapBias) drawMat.uniforms.uShadowMapBias.value = config.gpgpuShadowMapBias;
    if (drawMat.uniforms.uShadowMapSoftness) drawMat.uniforms.uShadowMapSoftness.value = config.gpgpuShadowMapSoftness;
    if (drawMat.uniforms.uShadowMapStrength) drawMat.uniforms.uShadowMapStrength.value = Math.min(1, Math.max(0, config.gpgpuShadowMapStrength));
  }
  // Vellum crack visualisation (Phase 19 stage 3): linked to
  // the tear gap — the crack flag exists only while the gap
  // separates a torn seam (design: no separate key).
  if (drawMat.uniforms.uVellumCrackEnabled) {
    const crackOn = !!args.vellumStateTexture && config.gpgpuVellumEnabled
      && (config.gpgpuVellumTearGap ?? 0) > 0 && (config.gpgpuVellumTear ?? 0) > 0;
    drawMat.uniforms.uVellumCrackEnabled.value = crackOn;
    if (drawMat.uniforms.uVellumStateTex) drawMat.uniforms.uVellumStateTex.value = args.vellumStateTexture ?? null;
    if (drawMat.uniforms.uVellumMode) drawMat.uniforms.uVellumMode.value = config.gpgpuVellumMode === 'shell' ? 1 : 0;
  }
  // Rigid cluster colouring (Phase 20 stage 1): points draw
  // only (the geometry draw is out of scope). Engages only
  // while the colour key + rigid solver are on AND both supply
  // textures exist for the current bake.
  if (drawMat.uniforms.uClusterColorEnabled) {
    const clusterOn = !!args.rigidCellTexture && !!args.rigidClusterLutTexture
      && !!config.gpgpuRigidClusterColorEnabled && !!config.gpgpuRigidEnabled;
    drawMat.uniforms.uClusterColorEnabled.value = clusterOn;
    if (drawMat.uniforms.uClusterCellTex) drawMat.uniforms.uClusterCellTex.value = args.rigidCellTexture ?? null;
    if (drawMat.uniforms.uClusterColorLutTex) drawMat.uniforms.uClusterColorLutTex.value = args.rigidClusterLutTexture ?? null;
  }
  // Live display action (Grammar 2.0 1C): points draw only.
  // Engages only while the REP texture exists for this frame
  // AND the live rule list carries a display action (the
  // variant predicate's per-frame half).
  if (drawMat.uniforms.uRuleLiveDisplayEnabled) {
    const displayOn = !!args.ruleLiveTexture
      && liveRulesHaveAction(config.gpgpuParticleRulesLive ?? '', 'display');
    drawMat.uniforms.uRuleLiveDisplayEnabled.value = displayOn;
    if (drawMat.uniforms.uRuleLiveTex) drawMat.uniforms.uRuleLiveTex.value = args.ruleLiveTexture ?? null;
    // Merged supply (stage 2 texture-unit follow-up): the
    // display read's y scale while the bound REP texture is
    // the taller merged target (1.0 = the plain square).
    if (drawMat.uniforms.uLiveTexYScale) drawMat.uniforms.uLiveTexYScale.value = texSize ? (resolveMergedSupplyPlan(config, texSize)?.yScale ?? 1) : 1;
  }
  // Rule pose (RULE-POSE): points draw only. Binds the fx
  // carrier while the pass produced one this frame; the
  // sentinel pose values (size -1, align 0) keep pose-less
  // particles on the stock size / rotation.
  if (drawMat.uniforms.uRulePoseEnabled) {
    drawMat.uniforms.uRulePoseEnabled.value = !!args.ruleVelFxTexture;
    if (drawMat.uniforms.uRuleVelFxTex) drawMat.uniforms.uRuleVelFxTex.value = args.ruleVelFxTexture ?? null;
  }
  // Spin channel (Grammar 2.0 stage 2, B3): both rotation
  // consumers (points sprite rotation, geometry
  // self-rotation) read the same state texture. The uniforms
  // exist only in the spin variant strings; the guarded
  // writes keep the stock materials untouched.
  // Layer 1 WP8 (phase D): the splat draw joins the
  // consumers — its spin variant reads the same texture.
  if (drawMat.uniforms.uSpinTex) drawMat.uniforms.uSpinTex.value = args.spinTexture ?? null;
  if (geomMat.uniforms.uSpinTex) geomMat.uniforms.uSpinTex.value = args.spinTexture ?? null;
  if (splatMat.uniforms.uSpinTex) splatMat.uniforms.uSpinTex.value = args.spinTexture ?? null;
  // Orientation channel (stage 4, S2): the geometry draw is
  // the only consumer. The uniform exists only in the orient
  // variant string; the guarded write keeps the stock
  // material untouched.
  if (geomMat.uniforms.uOrientTex) geomMat.uniforms.uOrientTex.value = args.orientTexture ?? null;
  // Gaussian splat draw (Layer 1 WP7 Phase C2): the per-frame
  // supply for the splat material — centre = this frame's draw
  // position texture (the same playback-aware texture the
  // points draw receives), sort = this frame's depth-sort
  // texture (the sort pass is force-run while splats are on,
  // see runDepthSortPass). The whole block is gated on the
  // splat key: while it is off nothing is written, and the
  // material is not mounted anyway (plan.splats). Phase C3
  // branches the bindings for the columns input form.
  if (config.gpgpuSplatEnabled && splatMat) {
    // Splat column data (Phase C3): while the input form is
    // the independent column set, the centre / parameter /
    // rotation bindings swap to the columns payload textures
    // and the sort binding to this frame's columns sort; the
    // tint and multipliers still apply. The pool form (every
    // other configuration) takes the writes below unchanged.
    const splatColumnsActive = splatColumnsForm === 'columns' && !!splatColumnsTextures;
    if (splatMat.uniforms.uCenterTex) splatMat.uniforms.uCenterTex.value = splatColumnsActive ? splatColumnsTextures.centerTex : posTexture;
    if (splatMat.uniforms.uSortTex) splatMat.uniforms.uSortTex.value = splatColumnsActive ? (args.splatColumnsSortTex ?? null) : finalSortTex;
    if (splatMat.uniforms.uSortEnabled) splatMat.uniforms.uSortEnabled.value = splatColumnsActive ? args.splatColumnsSortTex != null : finalSortTex !== null;
    if (splatMat.uniforms.uColor) splatMat.uniforms.uColor.value.setStyle(config.gpgpuSplatColor);
    if (splatMat.uniforms.uScaleMul) splatMat.uniforms.uScaleMul.value = config.gpgpuSplatScale;
    if (splatMat.uniforms.uOpacityMul) splatMat.uniforms.uOpacityMul.value = config.gpgpuSplatOpacity;
    if (splatColumnsActive) {
      if (splatMat.uniforms.uSplatParamTex) splatMat.uniforms.uSplatParamTex.value = splatColumnsTextures.paramTex;
      if (splatMat.uniforms.uSplatRotTex) splatMat.uniforms.uSplatRotTex.value = splatColumnsTextures.rotTex;
      if (splatMat.uniforms.uSplatColorTex) splatMat.uniforms.uSplatColorTex.value = splatColumnsTextures.colorTex;
      if (splatMat.uniforms.uSplatSh1Tex) splatMat.uniforms.uSplatSh1Tex.value = splatColumnsTextures.sh1Tex;
      if (splatMat.uniforms.uSplatSh1TexSize) splatMat.uniforms.uSplatSh1TexSize.value = splatColumnsTextures.colorTex.image.width;
      if (splatMat.uniforms.uSplatShRestTex) splatMat.uniforms.uSplatShRestTex.value = splatColumnsTextures.shRestTex;
      if (splatMat.uniforms.uSplatShRestTexSize) splatMat.uniforms.uSplatShRestTexSize.value = splatColumnsTextures.colorTex.image.width;
      // The DC colour is a colour feature: the predicate
      // reads the colour master (this config is the resolved
      // one; the master key survives resolution), so master
      // off keeps the single tint — Phase A's rule.
      if (splatMat.uniforms.uSplatColorEnabled) splatMat.uniforms.uSplatColorEnabled.value = splatColumnsColorActive(config, splatColumns);
      // Attribute colour drive (U7-5 stage 1, #486 — the
      // N-4 reach gap): the columns form now takes the same
      // resolution as the pool form. The splat vertex reads
      // uAttrTex at the instance's particle uv, so on column
      // instances the attribute texture is read as a FIELD
      // over the column set's texel space (the columns carry
      // no per-instance attribute identity of their own);
      // with the drive resolved inactive — the colour
      // master off included — the write below keeps it off
      // and the columns splat keeps its tint / DC colour.
      const splatColumnsAttrTex = args.attrTexture ?? null;
      const splatColumnsColorSlots = resolveAttrConsumers(config).colorActive
        ? resolveAttrColorSlots(normalizeAttrNames(config.gpgpuAttrNames))
        : null;
      if (splatMat.uniforms.uAttrTex) splatMat.uniforms.uAttrTex.value = splatColumnsAttrTex;
      if (splatMat.uniforms.uAttrColorEnabled) splatMat.uniforms.uAttrColorEnabled.value = !!splatColumnsAttrTex && !!splatColumnsColorSlots;
      if (splatMat.uniforms.uAttrColorSlotR) splatMat.uniforms.uAttrColorSlotR.value = splatColumnsColorSlots ? splatColumnsColorSlots[0] : -1;
      if (splatMat.uniforms.uAttrColorSlotG) splatMat.uniforms.uAttrColorSlotG.value = splatColumnsColorSlots ? splatColumnsColorSlots[1] : -1;
      if (splatMat.uniforms.uAttrColorSlotB) splatMat.uniforms.uAttrColorSlotB.value = splatColumnsColorSlots ? splatColumnsColorSlots[2] : -1;
    } else {
      if (splatMat.uniforms.uSplatColorEnabled) splatMat.uniforms.uSplatColorEnabled.value = false;
      // Restore the baked parameter texture after a columns
      // stretch (the rotation binding restores itself below;
      // the value written here is the one the material was
      // created with, so the pool path is unchanged).
      if (splatMat.uniforms.uSplatParamTex) {
        splatMat.uniforms.uSplatParamTex.value = (splatMat.userData.splatBakedParamTex as THREE.Texture | undefined)
          ?? splatMat.uniforms.uSplatParamTex.value;
      }
      // Attribute colour drive (Phase CL, shared with the
      // points draw): slots resolved from the names, only while
      // the drive resolved active. `config` here is the
      // colour-master-resolved one, so with the master off the
      // drive resolves inactive and the splat keeps its single
      // tint — WP7 Phase A's rule, inherited for free.
      const splatAttrTex = args.attrTexture ?? null;
      const splatColorSlots = resolveAttrConsumers(config).colorActive
        ? resolveAttrColorSlots(normalizeAttrNames(config.gpgpuAttrNames))
        : null;
      if (splatMat.uniforms.uAttrTex) splatMat.uniforms.uAttrTex.value = splatAttrTex;
      if (splatMat.uniforms.uAttrColorEnabled) splatMat.uniforms.uAttrColorEnabled.value = !!splatAttrTex && !!splatColorSlots;
      if (splatMat.uniforms.uAttrColorSlotR) splatMat.uniforms.uAttrColorSlotR.value = splatColorSlots ? splatColorSlots[0] : -1;
      if (splatMat.uniforms.uAttrColorSlotG) splatMat.uniforms.uAttrColorSlotG.value = splatColorSlots ? splatColorSlots[1] : -1;
      if (splatMat.uniforms.uAttrColorSlotB) splatMat.uniforms.uAttrColorSlotB.value = splatColorSlots ? splatColorSlots[2] : -1;
      // Orientation channel reuse (Phase C2): while the orient
      // pass supplies a posture texture it replaces the baked
      // rotation texture outright — a bind swap only, the
      // layout is the same per-texel quaternion. Without it the
      // baked texture recorded on the material is restored.
      if (splatMat.uniforms.uSplatRotTex) {
        splatMat.uniforms.uSplatRotTex.value = args.orientTexture
          ?? (splatMat.userData.splatBakedRotTex as THREE.Texture | undefined)
          ?? splatMat.uniforms.uSplatRotTex.value;
      }
    }
    // Colour ramp expansion (gradient LUT + age colour on
    // the splat path): supplied for BOTH input forms; the
    // reachability resolution (lib/gpgpuColorRamp.ts) decides
    // what engages — position / prism / noise drivers reach
    // both forms, the life / velocity / blackbody drivers
    // and the age colour reach only the pool form (the
    // columns centre texture has no age or velocity supply,
    // and nothing is substituted for it). The LUT rebake
    // follows the points draw's key discipline, against
    // this material's own LUT texture.
    if (splatMat.uniforms.uGradEnabled) {
      splatMat.uniforms.uGradEnabled.value = splatGradReachesSplats(config, splatColumnsActive);
      if (splatMat.uniforms.uGradDriver) splatMat.uniforms.uGradDriver.value = GRAD_DRIVER_IDS[config.gpgpuGradDriver] ?? 0;
      if (splatMat.uniforms.uGradSpatialScale) splatMat.uniforms.uGradSpatialScale.value = config.gpgpuGradSpatialScale;
      const splatLut = splatMat.uniforms.uGradLut?.value as THREE.DataTexture | null;
      if (splatLut) {
        const lutKey = `${config.gpgpuGradStart}|${config.gpgpuGradQuarter}|${config.gpgpuGradMid}|${config.gpgpuGradThreeQuarter}|${config.gpgpuGradEnd}|${config.gpgpuGradQuarterPos}|${config.gpgpuGradThreeQuarterPos}|${gradientStopsLutKey(config.gpgpuGradStopPositions, config.gpgpuGradStopColors)}`;
        if (splatMat.userData.splatGradLutKey !== lutKey) {
          splatMat.userData.splatGradLutKey = lutKey;
          fillGradientLutDataResolved(splatLut.image.data as Uint8Array, config.gpgpuGradStart, config.gpgpuGradMid, config.gpgpuGradEnd, config.gpgpuGradQuarter, config.gpgpuGradThreeQuarter, config.gpgpuGradQuarterPos, config.gpgpuGradThreeQuarterPos, config.gpgpuGradStopPositions, config.gpgpuGradStopColors);
          splatLut.needsUpdate = true;
        }
      }
      if (splatMat.uniforms.uGradImageTex) {
        const imageState = config.gpgpuMapColorSource
          ? resolveMapSourceTexture(resolveMapSource(config.gpgpuMapColorSource, config.gpgpuGradImageSource), config)
          : getGradImageTexture(config.gpgpuGradImageSource);
        splatMat.uniforms.uGradImageTex.value = imageState.texture;
        if (splatMat.uniforms.uGradImageReady) splatMat.uniforms.uGradImageReady.value = imageState.ready;
        if (splatMat.uniforms.uGradImageScale) {
          splatMat.uniforms.uGradImageScale.value = 1 / (2 * Math.max(config.gpgpuBounceRadius, 1));
        }
      }
      // U7-5 stage 1 (#486) supplies, mirroring the points
      // draw's own writes: the simulation velocity texture
      // (velocity / blackbody — the reachability above
      // keeps uGradEnabled off for them in the columns
      // form, whose instances have no velocity), the
      // gradient clock (prism) and the noise-field set
      // (noise), resolved through the same clamps the
      // points draw uses.
      if (splatMat.uniforms.uVelTex) splatMat.uniforms.uVelTex.value = velTexture;
      if (splatMat.uniforms.uGradTime) splatMat.uniforms.uGradTime.value = time;
      if (splatMat.uniforms.uNoiseMapScale) splatMat.uniforms.uNoiseMapScale.value = clampNoiseMapScale(config.gpgpuNoiseMapScale);
      if (splatMat.uniforms.uNoiseMapEvolve) splatMat.uniforms.uNoiseMapEvolve.value = clampNoiseMapEvolve(config.gpgpuNoiseMapEvolve);
      if (splatMat.uniforms.uNoiseMapTime) splatMat.uniforms.uNoiseMapTime.value = time;
      if (splatMat.uniforms.uNoiseMapKind) splatMat.uniforms.uNoiseMapKind.value = noiseMapKindIndex(normalizeNoiseMapKind(config.gpgpuNoiseMapKind));
      if (splatMat.uniforms.uNoiseMapOctaves) splatMat.uniforms.uNoiseMapOctaves.value = clampNoiseMapOctaves(config.gpgpuNoiseMapOctaves);
    }
    if (splatMat.uniforms.uAgeColorEnabled) {
      splatMat.uniforms.uAgeColorEnabled.value = splatAgeColorReachesSplats(config, splatColumnsActive);
      if (splatMat.uniforms.uAgeColorYoung) splatMat.uniforms.uAgeColorYoung.value.setStyle(config.gpgpuAgeColorYoung);
      if (splatMat.uniforms.uAgeColorOld) splatMat.uniforms.uAgeColorOld.value.setStyle(config.gpgpuAgeColorOld);
      if (splatMat.uniforms.uAgeEnabled) splatMat.uniforms.uAgeEnabled.value = config.gpgpuAgeEnabled;
      if (splatMat.uniforms.uAgeMax) splatMat.uniforms.uAgeMax.value = config.gpgpuAgeMax;
    }
  }
  if (geomMat.uniforms.uVellumCrackEnabled) {
    const crackOn = !!args.vellumStateTexture && config.gpgpuVellumEnabled
      && (config.gpgpuVellumTearGap ?? 0) > 0 && (config.gpgpuVellumTear ?? 0) > 0;
    geomMat.uniforms.uVellumCrackEnabled.value = crackOn;
    if (geomMat.uniforms.uVellumStateTex) geomMat.uniforms.uVellumStateTex.value = args.vellumStateTexture ?? null;
    if (geomMat.uniforms.uVellumMode) geomMat.uniforms.uVellumMode.value = config.gpgpuVellumMode === 'shell' ? 1 : 0;
  }
  // True shadow map (Phase 24, wiring stage 3): the GEOM
  // instances receive from the same shared store as the
  // points receiver above, with the same guarded writes and
  // the same not-ready contract (no source → ready 0 →
  // kaloShadowFactor returns exactly 1.0). The uniform
  // entries always exist on the geom material (the stock
  // shader simply declares none of them).
  if (geomMat.uniforms.uShadowMapTex) {
    const smapSource = getLightShadowSource();
    if (smapSource) {
      geomMat.uniforms.uShadowMapTex.value = smapSource.texture;
      if (geomMat.uniforms.uLightViewProj) {
        (geomMat.uniforms.uLightViewProj.value as THREE.Matrix4).copy(smapSource.viewProj);
      }
      if (geomMat.uniforms.uShadowMapReady) geomMat.uniforms.uShadowMapReady.value = 1;
    } else {
      if (geomMat.uniforms.uShadowMapReady) geomMat.uniforms.uShadowMapReady.value = 0;
    }
    if (geomMat.uniforms.uShadowMapBias) geomMat.uniforms.uShadowMapBias.value = config.gpgpuShadowMapBias;
    if (geomMat.uniforms.uShadowMapSoftness) geomMat.uniforms.uShadowMapSoftness.value = config.gpgpuShadowMapSoftness;
    if (geomMat.uniforms.uShadowMapStrength) geomMat.uniforms.uShadowMapStrength.value = Math.min(1, Math.max(0, config.gpgpuShadowMapStrength));
  }
  // True shadow map (Phase 30 stage 3): the VOLUMETRIC sprites
  // receive from the same shared store, same guarded writes,
  // same not-ready contract.
  if (volumetricMat.uniforms.uShadowMapTex) {
    const smapSource = getLightShadowSource();
    if (smapSource) {
      volumetricMat.uniforms.uShadowMapTex.value = smapSource.texture;
      if (volumetricMat.uniforms.uLightViewProj) {
        (volumetricMat.uniforms.uLightViewProj.value as THREE.Matrix4).copy(smapSource.viewProj);
      }
      if (volumetricMat.uniforms.uShadowMapReady) volumetricMat.uniforms.uShadowMapReady.value = 1;
    } else {
      if (volumetricMat.uniforms.uShadowMapReady) volumetricMat.uniforms.uShadowMapReady.value = 0;
    }
    if (volumetricMat.uniforms.uShadowMapBias) volumetricMat.uniforms.uShadowMapBias.value = config.gpgpuShadowMapBias;
    if (volumetricMat.uniforms.uShadowMapSoftness) volumetricMat.uniforms.uShadowMapSoftness.value = config.gpgpuShadowMapSoftness;
    if (volumetricMat.uniforms.uShadowMapStrength) volumetricMat.uniforms.uShadowMapStrength.value = Math.min(1, Math.max(0, config.gpgpuShadowMapStrength));
  }
  if (drawMat.uniforms.uPointShape) drawMat.uniforms.uPointShape.value = { soft: 0, sphere: 1, ring: 2, star: 3, hexagon: 4, diamond: 5, flare: 6, cloud: 7, bokeh: 8, crosshair: 9, iris: 10, lightning: 11 }[config.gpgpuPointShape] ?? 0;
  drawMat.uniforms.uSortEnabled.value = config.gpgpuSortEnabled && finalSortTex !== null;
  drawMat.uniforms.uSortTex.value = finalSortTex;
  // Sort-based transparency needs Normal blending; otherwise the
  // Kinetix Color blend key rules ('additive' = legacy default).
  drawMat.blending = config.gpgpuSortEnabled || config.gpgpuBlendMode === 'normal'
    ? THREE.NormalBlending
    : THREE.AdditiveBlending;

  if (config.gpgpuStreakEnabled) {
    streakMat.uniforms.uPosTex.value = posTexture;
    streakMat.uniforms.uVelTex.value = velTexture;
    streakMat.uniforms.uColor.value.setStyle(config.gpgpuColor);
    streakMat.uniforms.uOpacity.value = config.gpgpuStreakOpacity;
    streakMat.uniforms.uStreakLength.value = config.gpgpuStreakLength;
    streakMat.uniforms.uAgeEnabled.value = config.gpgpuAgeEnabled;
    streakMat.uniforms.uAgeMax.value = config.gpgpuAgeMax;
    streakMat.uniforms.uAgeFadeIn.value = config.gpgpuAgeFadeIn;
    streakMat.uniforms.uAgeFadeOut.value = config.gpgpuAgeFadeOut;
  }

  // Trail mechanism (stage 4, S6): the three history sections
  // below read the ring; an empty ring (Aux trail mode) skips
  // them all — the materials keep their last uniforms and the
  // routing plans mount none of the history draws.
  if (config.gpgpuTrailEnabled && trailRTs.length > 0) {
    const trailLength = Math.min(MAX_TRAIL, Math.max(2, config.gpgpuTrailLength));
    for (let i = 0; i < MAX_TRAIL; i++) {
      const rtIdx = ((trailHead.current - 1 - i) + MAX_TRAIL * 2) % MAX_TRAIL;
      const alpha = i < trailLength ? Math.pow(config.gpgpuTrailFade, i + 1) * config.gpgpuOpacity : 0;
      trailMats[i].uniforms.uPosTex.value = trailRTs[rtIdx].texture;
      trailMats[i].uniforms.uVelTex.value = velTexture;
      trailMats[i].uniforms.uColor.value.setStyle(config.gpgpuColor);
      trailMats[i].uniforms.uSize.value = config.gpgpuSize;
      trailMats[i].uniforms.uAlpha.value = alpha;
      trailMats[i].uniforms.uVelocityScale.value = config.gpgpuTrailVelocityScale;
      if (trailMats[i].uniforms.uKuramotoEnabled) trailMats[i].uniforms.uKuramotoEnabled.value = config.gpgpuKuramotoEnabled;
      if (trailMats[i].uniforms.uKuramotoInfluence) trailMats[i].uniforms.uKuramotoInfluence.value = config.gpgpuKuramotoInfluence;
    }
  }

  if (config.gpgpuRibbonEnabled && trailRTs.length > 0) {
    // Phase DP: cap the ribbon index range at the thinned active
    // prefix (6 indices per particle, laid out sequentially). The
    // geometry is built for texSize^2 particles and was drawn in
    // full; the draw fraction thins the additive overlap further.
    if (ribbonGeo) ribbonGeo.setDrawRange(0, trailDrawCount(activeCount, config.gpgpuTubeDrawFraction) * 6);
    const trailLength = Math.min(MAX_TRAIL - 1, Math.max(2, config.gpgpuTrailLength));
    for (let i = 0; i < MAX_TRAIL - 1; i++) {
      const rtIdxB = ((trailHead.current - 1 - i) + MAX_TRAIL * 2) % MAX_TRAIL;
      const rtIdxA = ((trailHead.current - 2 - i) + MAX_TRAIL * 2) % MAX_TRAIL;
      const alpha = i < trailLength - 1 ? Math.pow(config.gpgpuTrailFade, i + 1) * config.gpgpuRibbonOpacity : 0;
      ribbonMats[i].uniforms.uPosTexA.value = trailRTs[rtIdxA].texture;
      ribbonMats[i].uniforms.uPosTexB.value = trailRTs[rtIdxB].texture;
      if (ribbonMats[i].uniforms.uVelTex) ribbonMats[i].uniforms.uVelTex.value = velTexture;
      if (ribbonMats[i].uniforms.uKuramotoEnabled) ribbonMats[i].uniforms.uKuramotoEnabled.value = config.gpgpuKuramotoEnabled;
      if (ribbonMats[i].uniforms.uKuramotoInfluence) ribbonMats[i].uniforms.uKuramotoInfluence.value = config.gpgpuKuramotoInfluence;
      ribbonMats[i].uniforms.uColor.value.setStyle(config.gpgpuColor);
      ribbonMats[i].uniforms.uWidth.value = config.gpgpuRibbonWidth;
      ribbonMats[i].uniforms.uAlpha.value = alpha;
      ribbonMats[i].uniforms.uTaper.value = config.gpgpuRibbonTaper;
      ribbonMats[i].uniforms.uMaxSegLen.value = config.gpgpuRibbonMaxSegLen;
    }
  }

  if (config.gpgpuTubeEnabled && trailRTs.length > 0) {
    // Phase DP: cap the tube index range at the thinned active
    // prefix (TUBE_SIDES * 6 = 48 indices per particle, laid out
    // sequentially in useGpgpuTrailAssets). At texSize 256 the
    // uncapped geometry drew 65,536 tubes for 20,000 active
    // particles (3.28x the intended density), a direct contributor
    // to the additive white-out alongside the unnormalised alphas.
    if (tubeGeo) tubeGeo.setDrawRange(0, trailDrawCount(activeCount, config.gpgpuTubeDrawFraction) * TUBE_SIDES * 6);
    const trailLength = Math.min(MAX_TRAIL - 1, Math.max(2, config.gpgpuTrailLength));
    for (let i = 0; i < MAX_TRAIL - 1; i++) {
      const rtIdxB = ((trailHead.current - 1 - i) + MAX_TRAIL * 2) % MAX_TRAIL;
      const rtIdxA = ((trailHead.current - 2 - i) + MAX_TRAIL * 2) % MAX_TRAIL;
      // Phase DP: layer alphas follow rule b1 (lib/trailAlpha) —
      // the legacy fade profile divided by the visible layer
      // count, so the additive stack sums to ≈0.214 for
      // coverage-050 (legacy ≈1.28; rule b2's exact-normalised
      // 0.6 still saturated at the real-GPU gate, b1 + draw
      // thinning is the shipped combination).
      const alpha = tubeLayerAlpha(config.gpgpuTrailFade, i, trailLength - 1, config.gpgpuTubeOpacity);
      tubeMats[i].uniforms.uPosTexA.value = trailRTs[rtIdxA].texture;
      tubeMats[i].uniforms.uPosTexB.value = trailRTs[rtIdxB].texture;
      if (tubeMats[i].uniforms.uVelTex) tubeMats[i].uniforms.uVelTex.value = velTexture;
      if (tubeMats[i].uniforms.uKuramotoEnabled) tubeMats[i].uniforms.uKuramotoEnabled.value = config.gpgpuKuramotoEnabled;
      if (tubeMats[i].uniforms.uKuramotoInfluence) tubeMats[i].uniforms.uKuramotoInfluence.value = config.gpgpuKuramotoInfluence;
      tubeMats[i].uniforms.uColor.value.setStyle(config.gpgpuColor);
      tubeMats[i].uniforms.uTubeRadius.value = config.gpgpuTubeRadius;
      tubeMats[i].uniforms.uAlpha.value = alpha;
      tubeMats[i].uniforms.uMaxSegLen.value = config.gpgpuRibbonMaxSegLen;
    }
  }

  if (!isPointFamilyGeomMode(config.gpgpuGeomMode)) {
    // Phase DH: cap the instanced solids at the active particle
    // count, like the points drawRange and the volumetric path
    // already do. Without this, texSize rounding (37,781 →
    // 256² = 65,536) silently renders more additive instances
    // than gpgpuCount asks for — the coverage-050 white-out's
    // mechanism-side cause. The simulation still runs on all
    // texels; only the draw is capped.
    if (instGeo) instGeo.instanceCount = activeCount;
    // Foliage split (Phase 16 stage 5): the cap is distributed
    // proportionally across the species subsets (largest-remainder,
    // lib/speciesAllocation.ts) so the species ratio survives the
    // cap; Σ counts = min(activeCount, pool). Inactive split =
    // this block never runs and the legacy line above is all.
    if (speciesGeos && speciesTotals) {
      const counts = allocateSpeciesCounts(speciesTotals, activeCount);
      speciesGeos.forEach((geo, i) => {
        geo.instanceCount = counts[i] ?? 0;
      });
    }
    geomMat.uniforms.uPosTex.value = posTexture;
    geomMat.uniforms.uVelTex.value = velTexture;
    geomMat.uniforms.uColor.value.setStyle(config.gpgpuColor);
    // Opacity channel (WP27): the geometry system's own
    // scalar multiplies the shared particle opacity.
    geomMat.uniforms.uOpacity.value = resolveGeomOpacityScalar(config);
    syncGroupMaterialUniforms(geomMat, config, args.attrTexture ?? null, args.texSize);
    if (geomMat.uniforms.uGmSceneOpacity) geomMat.uniforms.uGmSceneOpacity.value = config.gpgpuOpacity ?? 1;
    if (geomMat.uniforms.uGmSceneGeomOpacity) geomMat.uniforms.uGmSceneGeomOpacity.value = config.gpgpuGeomOpacity ?? 1;
    // Density compensation (Phase DN): solids draw, same
    // uniforms and formula as the points draw.
    if (geomMat.uniforms.uDensityCompEnabled) geomMat.uniforms.uDensityCompEnabled.value = config.gpgpuDensityCompEnabled;
    if (geomMat.uniforms.uDensityTarget) geomMat.uniforms.uDensityTarget.value = config.gpgpuDensityCompTarget;
    if (geomMat.uniforms.uDensityCount) geomMat.uniforms.uDensityCount.value = activeCount;
    if (geomMat.uniforms.uViewportSizePx && args.viewportSizePx) {
      (geomMat.uniforms.uViewportSizePx.value as THREE.Vector2).set(args.viewportSizePx.x, args.viewportSizePx.y);
    }
    geomMat.uniforms.uGeomScale.value = config.gpgpuBounceRadius * 0.02 * config.gpgpuGeomScale;
    geomMat.uniforms.uVelocityAlign.value = config.gpgpuGeomVelocityAlign ? 1 : 0;
    if (geomMat.uniforms.uTime) geomMat.uniforms.uTime.value = time ?? 0;
    if (geomMat.uniforms.uSpinSpeed) geomMat.uniforms.uSpinSpeed.value = config.gpgpuGeomSpinSpeed;
    if (geomMat.uniforms.uSpinRandom) geomMat.uniforms.uSpinRandom.value = Math.max(0, Math.min(1, config.gpgpuGeomSpinRandom ?? 0));
    // Rotation over Lifetime (Phase AC): an all-ones curve is
    // suppressed here too, so a flat curve keeps the legacy spin.
    if (geomMat.uniforms.uAgeEnabled) geomMat.uniforms.uAgeEnabled.value = config.gpgpuAgeEnabled;
    if (geomMat.uniforms.uAgeMax) geomMat.uniforms.uAgeMax.value = config.gpgpuAgeMax;
    // Age free curve (Grammar 2.0 stage 2, B4): the suppression
    // follows the free curve's identity while free mode is on.
    if (geomMat.uniforms.uAgeCurveRotationEnabled) {
      geomMat.uniforms.uAgeCurveRotationEnabled.value = !ageCurveTargetSuppressed(config, 'rotation');
    }
    if (geomMat.uniforms.uAgeCurveRotation) {
      geomMat.uniforms.uAgeCurveRotation.value = [...normalizeAgeCurvePoints(config.gpgpuAgeCurveRotationPoints)];
    }
    if (geomMat.uniforms.uAgeCurveRotationFreeT) {
      const rotationFree = resolveAgeFreeCurve(config, 'rotation');
      geomMat.uniforms.uAgeCurveRotationFreeT.value = rotationFree.flatT;
      geomMat.uniforms.uAgeCurveRotationFreeV.value = rotationFree.flatV;
    }
    if (geomMat.uniforms.uMeshStretch) geomMat.uniforms.uMeshStretch.value = config.gpgpuGeomStretch;
    if (geomMat.uniforms.uEnvReflect) geomMat.uniforms.uEnvReflect.value = config.gpgpuGeomEnvReflect;
    // Opacity map (WP27): bound only while a source is set
    // (the fragment's map variant stands exactly then).
    if (geomMat.uniforms.uOpacityMap) {
      geomMat.uniforms.uOpacityMap.value = opacityMapActive(config)
        ? getOpacityMapTexture(config.gpgpuOpacityMapSource).texture
        : null;
    }
    // Textured polygon (U7-7 M stage 2): the points draw's image
    // supply, by the same colour rule (the colour bake only
    // while the colour master is on).
    if (geomMat.uniforms.uPlateTex && texturedPlateActive(config)) {
      const plateState = getSpriteImageTexture(config.gpgpuSpriteImage);
      geomMat.uniforms.uPlateTex.value = plateState.texture;
      geomMat.uniforms.uPlateReady.value = plateState.ready;
      geomMat.uniforms.uPlateColorTex.value = plateState.colorTexture;
      geomMat.uniforms.uPlateColorReady.value = spriteImageColorReaches(config) && plateState.colorReady;
    }
    if (geomMat.uniforms.uMetalness) geomMat.uniforms.uMetalness.value = Math.max(0, Math.min(1, config.gpgpuGeomMetalness ?? 0));
    if (geomMat.uniforms.uRoughness) geomMat.uniforms.uRoughness.value = Math.max(0, Math.min(1, config.gpgpuGeomRoughness ?? 1));
    // PBR material (PBR-1): same guarded fill as the points
    // draw — the entries exist from creation, only the pbr
    // variant's shader declares them.
    if (pbrGeometryActive(config) && geomMat.uniforms.uPbrBaseColor) {
      const pbr = resolveLayeredPbrMaterial(config);
      (geomMat.uniforms.uPbrBaseColor.value as THREE.Vector3).set(pbr.baseColor[0], pbr.baseColor[1], pbr.baseColor[2]);
      if (geomMat.uniforms.uPbrMetallic) geomMat.uniforms.uPbrMetallic.value = pbr.metallic;
      if (geomMat.uniforms.uPbrRoughness) geomMat.uniforms.uPbrRoughness.value = pbr.roughness;
      if (geomMat.uniforms.uPbrSpecularLevel) geomMat.uniforms.uPbrSpecularLevel.value = pbr.specularLevel;
      if (geomMat.uniforms.uPbrClearcoat) geomMat.uniforms.uPbrClearcoat.value = pbr.clearcoat;
      if (geomMat.uniforms.uPbrClearcoatRoughness) geomMat.uniforms.uPbrClearcoatRoughness.value = pbr.clearcoatRoughness;
      if (geomMat.uniforms.uPbrSubsurface) geomMat.uniforms.uPbrSubsurface.value = pbr.subsurface;
      if (geomMat.uniforms.uPbrSheen) geomMat.uniforms.uPbrSheen.value = pbr.sheen;
      if (geomMat.uniforms.uPbrSheenRoughness) geomMat.uniforms.uPbrSheenRoughness.value = pbr.sheenRoughness;
      if (geomMat.uniforms.uPbrAnisotropy) geomMat.uniforms.uPbrAnisotropy.value = pbr.anisotropy;
      if (geomMat.uniforms.uPbrAnisotropyRotation) geomMat.uniforms.uPbrAnisotropyRotation.value = pbr.anisotropyRotation;
      if (geomMat.uniforms.uPbrIridescence) geomMat.uniforms.uPbrIridescence.value = pbr.iridescence;
      if (geomMat.uniforms.uPbrIridescenceIor) geomMat.uniforms.uPbrIridescenceIor.value = pbr.iridescenceIor;
      if (geomMat.uniforms.uPbrIridescenceThickness) geomMat.uniforms.uPbrIridescenceThickness.value = pbr.iridescenceThickness;
      if (geomMat.uniforms.uPbrEnvIntensity) geomMat.uniforms.uPbrEnvIntensity.value = pbr.envIntensity;
      if (geomMat.uniforms.uPbrLightPos) (geomMat.uniforms.uPbrLightPos.value as THREE.Vector3).set(config.gpgpuLightPosX, config.gpgpuLightPosY, config.gpgpuLightPosZ);
      if (geomMat.uniforms.uPbrLightIntensity) geomMat.uniforms.uPbrLightIntensity.value = config.gpgpuLightEnabled ? config.gpgpuLightIntensity : 0;
      if (geomMat.uniforms.uPbrLightRadius) geomMat.uniforms.uPbrLightRadius.value = config.gpgpuLightRadius;
    }
    // Image-based lighting (Phase AL): intensity 0 keeps the map
    // unbound and the fragment branch closed (legacy verbatim).
    if (geomMat.uniforms.uIblIntensity) {
      const iblIntensity = Math.max(0, Math.min(2, config.gpgpuGeomIblIntensity ?? 0));
      geomMat.uniforms.uIblIntensity.value = iblIntensity;
      if (geomMat.uniforms.uIblMap) {
        geomMat.uniforms.uIblMap.value = iblIntensity > 0.001
          ? resolveIblEnvironment(config).texture
          : null;
      }
      if (geomMat.uniforms.uIblYaw) {
        geomMat.uniforms.uIblYaw.value = horizonEquirectYawRadians(config.backgroundEquirectYaw);
      }
    }
  }

  if (config.gpgpuVolumetricEnabled) {
    volumetricGeo.instanceCount = activeCount;
    volumetricMat.uniforms.uPosTex.value = posTexture;
    volumetricMat.uniforms.uColor.value.setStyle(config.gpgpuVolumetricColor);
    volumetricMat.uniforms.uRadius.value = config.gpgpuVolumetricRadius;
    volumetricMat.uniforms.uDensity.value = config.gpgpuVolumetricDensity;
    volumetricMat.uniforms.uOpacity.value = config.gpgpuVolumetricOpacity;
    volumetricMat.uniforms.uSteps.value = config.gpgpuVolumetricSteps;
    // Fog self-shadow (Phase Z): strength 0 skips the secondary
    // march in the shader (legacy bit-identical).
    if (volumetricMat.uniforms.uFogSelfShadow) volumetricMat.uniforms.uFogSelfShadow.value = config.gpgpuFogSelfShadow;
    if (volumetricMat.uniforms.uFogShadowSteps) volumetricMat.uniforms.uFogShadowSteps.value = config.gpgpuFogShadowSteps;
    if (volumetricMat.uniforms.uLightPos) {
      (volumetricMat.uniforms.uLightPos.value as THREE.Vector3).set(config.gpgpuLightPosX, config.gpgpuLightPosY, config.gpgpuLightPosZ);
    }
    // Fog phase + multi-scatter (Wave C, foundation item 7
    // stage 2): guarded writes in the Phase Z pattern. At the
    // keys' defaults (0) both shader terms are exact
    // identities (legacy bit-identical); the coefficient
    // stays the twin's shared provisional constant (stage 3
    // calibrates the fog side independently, K7-4).
    if (volumetricMat.uniforms.uFogPhaseG) volumetricMat.uniforms.uFogPhaseG.value = config.gpgpuFogPhaseG;
    if (volumetricMat.uniforms.uFogMultiScatter) volumetricMat.uniforms.uFogMultiScatter.value = config.gpgpuFogMultiScatter;
    if (volumetricMat.uniforms.uFogMultiScatterCoef) volumetricMat.uniforms.uFogMultiScatterCoef.value = FOG_VOLUME_MULTI_SCATTER_COEF;
  }
}
