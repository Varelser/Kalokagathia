import { useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { buildGpgpuInitialData } from '../lib/gpgpuInitialData';
import { t } from '../lib/i18n';
import { getHeldStateCache, getLastAppliedInitialState, reapplyLastAppliedInitialState, registerStateCacheInitialStateApplier } from '../lib/gpgpuInitialState';
import { getCheckpointLiveHooks, reapplyLastRestoredCheckpoint } from '../lib/gpgpuCheckpointBridge';
import { orientChannelActive, resolveOrient } from '../lib/gpgpuOrient';
import { resolveSpriteFrameDrive, spriteFrameChannelActive } from '../lib/spriteSheet';
import { requestPendingOrientSeed, type GpgpuOrientPass } from './gpgpuOrientPass';
import {
  detectWebgpuEnvironmentSupported,
  resolveGpgpuExecutionFoundation,
  resolveWebgpuInitGate,
} from '../lib/gpgpuExecutionFoundation';
import { resolvePingPongTargets } from './gpgpuExecutionRouting';
import { clampEmitterVelSpeed, clampEmitterVelSpread, emitterTransformActive, emitterVelocityDirectedActive, resolveEmitterBaseDirection, resolveEmitterTransform } from '../lib/gpgpuEmitter';
import { emitterAssignmentValues, emitterListActive, parseEmitterList, resolveEmitterList } from '../lib/gpgpuEmitterList';
import { buildEmitterSourceClouds, combineEmitterSourceClouds } from '../lib/gpgpuEmitterSource';
import { crowdPopulateActive, planCrowdPopulate } from '../lib/gpgpuCrowdFlow';
import { resolveSecondaryEmission, secondaryEmissionActive } from '../lib/gpgpuSecondaryEmission';
import { resolvePathAsset, steerPathAssetSlotAttrStands } from '../lib/gpgpuPathAssets';
import { resolveEmitLightPos } from '../lib/gpgpuLightUnits';
import { fieldGroupGateActive, fieldLayerSlotAttrActive } from '../lib/gpgpuFieldInstances';
import { localTimeVariantActive } from '../lib/gpgpuLocalTime';
import { buildCrowdBehaviorMultipliers, crowdBehaviorSupplyStands } from '../lib/gpgpuCrowdBehavior';
import { buildGroupDisplayData, groupDisplaySupplyStands } from '../lib/gpgpuGroupDisplay';
import { b3SlotAttrActive } from '../lib/gpgpuSpeedDragSpin';
import { ruleVelEffectsActive } from '../lib/gpgpuRuleVelEffects';
import { resolvePathFollow } from '../lib/gpgpuPathFollow';
import { distributionActive, resolveDistributionOps } from '../lib/gpgpuDistribution';
import { moduleStageEnabled, resolveModuleStack, type ModuleStackId } from '../lib/gpgpuModuleStack';
import { deformVariantActive, resolveConfigDeformOps } from '../lib/gpgpuDeformStack';
import { buildSpawnDistanceValues, spawnDistanceMaxValue } from '../lib/gpgpuLifecycle';
import { buildVellumBakeData, buildVellumVolumeGradientData, vellumStatePoolActive, vellumVolumeActive, vellumXpbdPoolActive, type VellumComponent } from '../lib/gpgpuVellum';
import { buildVellumMeshGpuSupply } from '../lib/vellumMeshGpuSupply';
import { buildVellumTetGpuSupply } from '../lib/vellumTetGpuSupply';
import { resolveProfileFamilies } from '../lib/solverFamilyRegistry';
import { buildGpgpuMorphTargetDataWithNormals } from '../lib/gpgpuMorphTargets';
import { setBakedSpeciesData } from '../lib/speciesAllocation';
import { buildFreestylePointsOption } from '../lib/freestyleEdges';
import { fractureOptionFromConfig } from '../lib/voronoiFracture';
import {
  applyLiveFractureComposite,
  createLiveFractureTriggerGate,
  extractLiveFractureTriggerSet,
  resolveLiveFractureBake,
  type LiveFractureTriggerGate,
} from '../lib/gpgpuLiveFracture';
import { publishFragmentBake, resolveFragmentRestoreGate, type FragmentRestoreStatus } from '../lib/fragmentCollection';
import { buildBodyClusterColorLut, RIGID_CLUSTER_COLOR_COUNT } from '../lib/rigidClusterColors';
import {
  createRigidSolver,
  resolveRigid,
  rigidFractureOptionFromConfig,
  writeRigidBodyTexture,
  RIGID_BODY_TEX_WIDTH,
  RIGID_BODY_TEX_HEIGHT,
  type RigidSolverState,
} from '../lib/rigidBodies';
import type { MorphMediaMap } from '../lib/gpgpuMorphTargets';
import { extractTextLumaMap } from './controlPanelPartsSourceMediaUtils';
import { getNoiseFieldLuma, noiseFieldCacheKey, noiseFieldSettingsFromConfig } from '../lib/mapSourceSupply';
import { textLayoutOptionsFromTextMap } from '../lib/textColumnLayout';
import { sampleSvgPointCloud } from '../lib/svgMorph';
import { parseSvgPathGeometry } from '../lib/pathGeometry';
import { sampleObjPointCloudWithNormals } from '../lib/objMorph';
import { sampleSdfExpressionFill } from '../lib/gpgpuSdfExpression';
import { getSceneGeneration, noteGpgpuBackendSettled } from '../lib/sceneGeneration';
import {
  getGpuDeviceHealthState,
  reportWebglContextLost,
  reportWebglContextRestored,
  subscribeGpuDeviceHealth,
} from '../lib/gpuDeviceHealth';
import { createWebglRestoreScheduler } from '../lib/webglContextRecovery';
import { WEBGL_RESTORE_DEADLINE_MS } from '../lib/webglContextRecovery';
import { judgeSameContextResume, publishContextResumeJudgment } from '../lib/webglContextResume';
import {
  getCanvasRecoveryGeneration,
  noteCanvasRecoveryApplier,
  noteCanvasRecoveryContextLost,
  noteCanvasRecoveryContextRestored,
  noteCanvasRecoverySeed,
} from '../lib/gpgpuCanvasRecovery';
import { useDebouncedValue, TERRAIN_EROSION_DEBOUNCE_MS } from '../lib/useDebouncedValue';
import {
  initWebGPUCompute,
  destroyWebGPUCompute,
  updateWebGPUMorphData,
  updateWebGPUAttrData,
  updateWebGPUDemKindData,
  updateWebGPUMorphNormalData,
  seedWebGPUComputeState,
} from '../lib/webgpuCompute';
import type { WebGPUComputeState } from '../lib/webgpuCompute';
import { FLUID_SIZE } from './gpgpuShaders';
import { AUX_TEX_SIZE } from './gpgpuShaderAux';
import { WW_TEX_SIZE } from './gpgpuShaderWhitewater';
import { auxEffectiveDepth } from '../lib/auxChain';
import { auxInheritAttrBakeStands, auxInheritSlotsEnabled, auxLineageEnabled } from '../lib/auxInherit';
import { resolveAuxRulesLineage } from '../lib/appStateConfigNormalization';
import {
  replicaBlockRange,
  replicaStackSide,
  resolveReplicaIndependentActive,
} from '../lib/replicaIndependent';
import { createPosSimMaterial, createVelSimMaterial } from './useGpgpuSimulationAssets';
import { getAttrPointCloud, useAttrPointCloud } from '../lib/attrPointCloud';
import {
  PYRO_GRID_LAYOUTS,
  pyroGridAtlasSize,
  pyroGridMergedLayout,
  pyroGridSpeciesInitialValue,
  resolvePyroGridResolution,
} from '../lib/pyroGrid';
import { pyroUprezTargetResolution } from '../lib/pyroUprez';
import {
  ensurePyroGridSupport,
  getPyroGridSupport,
  subscribePyroGridSupport,
  type PyroGridSupport,
} from '../lib/pyroGridSupport';
import { resolveEffectiveTierSync } from '../lib/gpuTier';
import {
  registerGpuState,
  renderTargetBytes,
  textureBytes,
  unregisterGpuState,
} from '../lib/gpuStateAccounting';
import {
  disposePyroGridTargets,
  type PyroGridTargets,
} from './gpgpuPyroGridPasses';
import { flip3dActive, resolveFlip3dResolutionWiring, setFlip3dDecisionRecord } from '../lib/flip3d';
import {
  disposeFlip3dTargets,
  type Flip3dTargets,
} from './gpgpuFlip3dPasses';
import { createFlip3dReseedState } from './gpgpuFlip3dReseedPasses';
import { noteFlip3dGridAllocated, recordFlip3dGridDecision } from '../lib/flip3dQuantityB';
import {
  buildAttributeData,
  buildAttributeDataExt,
  attrExprsKey as attrExprsKeyOf,
  normalizeAttrNames,
  normalizeAttrNames2,
  normalizeAttrSources,
  resolveAttrColorSlots,
  resolveAttrConsumers,
  resolveAttrExtConsumers,
  attrExprsReferenceDensity,
} from '../lib/gpgpuAttributes';
import {
  applyAttrDefinitionsToBake,
  attrDefinitionSlotSpans,
  parseAttrDefinitions,
} from '../lib/gpgpuAttrDefs';
import { DEM_KIND_MATERIAL_ID, evaluateGpgpuGroup, parseGpgpuGroups, resolveDemKindMembership, resolveGroupGate } from '../lib/gpgpuGroups';
import { stringifyConfigSignature } from '../lib/gpgpuConfigSignature';
import {
  applyParticleRulesToBake,
  particleRulesHaveAction,
  particleRulesReferenceExtSlots,
  resolveParticleRules,
} from '../lib/gpgpuParticleRules';
import { resolveParticleRulesWithSets } from '../lib/gpgpuRuleSets';
import { liveRuleEvalStands } from '../lib/gpgpuParticleRulesLive';
import { parsePipelineGraph } from '../lib/pipelineGraph';
import { collectPipelineAggregateBindings } from '../lib/pipelineAggregateSupply';
import { predationRepStands } from '../lib/gpgpuPredation';
import { lifecycleRepStands } from '../lib/gpgpuLifecycleRules';
import {
  buildBitmapEmissionCloud,
  buildEmissionMaskPredicate,
  buildPlacementEmissionCloud,
  buildStackEmissionCloud,
  resolveBitmapEmission,
  resolveEmissionPath,
  resolveEmissionSourceKind,
  resolveMorphTextFont,
} from '../lib/gpgpuEmissionSource';
import { liquidSolverActive } from '../lib/gpgpuLiquid';
import { resolveGrainsCellSortActive } from '../lib/flip3dAtlasDowngrade';
import { grainsPileActive } from '../lib/gpgpuGrains';
import { pbfDensityEnabled } from '../lib/gpgpuPbfDensity';
import { getMaxTextureImageUnits, getMaxTextureSize } from '../lib/gpuDiagnostics';
import { clearLastAttrBakeExt, getLastAttrBake, getLastAttrBakeExt, setLastAttrBake, setLastAttrBakeExt } from '../lib/gpgpuGroupBridge';

import { buildContourGeometryOption, buildTextOnPathOption } from '../lib/gpgpuMorphOptions';

// The GPGPU tex-size caps (MAX_GPGPU_TEX_SIZE / GPGPU_TEX_SIZE_CAPS /
// getMaxGpgpuTexSize) live in lib/gpuTier.ts since the 2026-11-14 perf
// stage-2 split; re-exported here for existing importers.
export { MAX_GPGPU_TEX_SIZE, GPGPU_TEX_SIZE_CAPS, getMaxGpgpuTexSize, getTexSize } from '../lib/gpuTier';

// The morph option builders (buildTextOnPathOption /
// buildContourGeometryOption) live in lib/gpgpuMorphOptions.ts since
// the BUNDLE-03 scene-gpgpu cut; re-exported here for existing
// importers.
export { buildContourGeometryOption, buildTextOnPathOption } from '../lib/gpgpuMorphOptions';

function makeRT(size: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.FloatType,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

// FLIP layer (Phase AT): grid data targets are sampled at texel
// centres only (taps / composite), so nearest filtering keeps
// every read exact.
function makeGridRT(size: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.FloatType,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

function makeFluidRT(size: number): THREE.WebGLRenderTarget {
  const rt = new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.FloatType,
    depthBuffer: false,
    stencilBuffer: false,
  });
  rt.texture.wrapS = THREE.RepeatWrapping;
  rt.texture.wrapT = THREE.RepeatWrapping;
  return rt;
}

// Pyro grid (Phase CA): atlas targets are rectangular (the 3D
// grid packed into tiles) and clamp to the edge — Repeat would
// bleed neighbouring z slices across tile borders. Field targets
// (velocity / scalar) filter linearly when the device can filter
// float textures; pressure / divergence are single-channel R32F
// and always nearest (exact texel fetches only).
function makePyroFieldRT(width: number, height: number, linear: boolean): THREE.WebGLRenderTarget {
  const filter = linear ? THREE.LinearFilter : THREE.NearestFilter;
  return new THREE.WebGLRenderTarget(width, height, {
    minFilter: filter,
    magFilter: filter,
    format: THREE.RGBAFormat,
    type: THREE.FloatType,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

function makePyroScalarRT(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RedFormat,
    type: THREE.FloatType,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

// Allocates and zero-initialises one Pyro grid target set (the
// aux-pool DataTexture copy path). Zero state matters: the first
// Jacobi solve starts from the cleared pressure targets and the
// fields must read as empty, not as uninitialised GPU memory.
// Exception (U2-3): the species targets start at the ambient
// oxidizer fill, not at zero (see below).
function createPyroGridTargets(
  gl: THREE.WebGLRenderer,
  resolution: number,
  floatLinear: boolean,
): PyroGridTargets | null {
  const layout = PYRO_GRID_LAYOUTS[resolution];
  const size = pyroGridAtlasSize(resolution);
  if (!layout || !size) return null;
  const targets: PyroGridTargets = {
    velA: makePyroFieldRT(size.width, size.height, floatLinear),
    velB: makePyroFieldRT(size.width, size.height, floatLinear),
    scalarA: makePyroFieldRT(size.width, size.height, floatLinear),
    scalarB: makePyroFieldRT(size.width, size.height, floatLinear),
    presA: makePyroScalarRT(size.width, size.height),
    presB: makePyroScalarRT(size.width, size.height),
    div: makePyroScalarRT(size.width, size.height),
    curl: makePyroFieldRT(size.width, size.height, floatLinear),
    speciesA: makePyroFieldRT(size.width, size.height, floatLinear),
    speciesB: makePyroFieldRT(size.width, size.height, floatLinear),
    uprezScalar: null,
    uprezResolution: 0,
    uprezMeanTexture: null,
    uprezMeanSeed: Number.NaN,
    baseVelTexture: null,
    resolution,
    atlasWidth: size.width,
    atlasHeight: size.height,
    tilesX: layout.cols,
    tilesY: layout.rows,
    floatLinear,
    velPingIsA: true,
    framesStepped: 0,
  };
  const zeroData = new Float32Array(size.width * size.height * 4);
  const zeroTex = new THREE.DataTexture(zeroData, size.width, size.height, THREE.RGBAFormat, THREE.FloatType);
  zeroTex.needsUpdate = true;
  const copyScene = new THREE.Scene();
  const copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyGeo = new THREE.PlaneGeometry(2, 2);
  const copyMat = new THREE.MeshBasicMaterial({ map: zeroTex });
  copyMat.blending = THREE.NoBlending;
  const copyMesh = new THREE.Mesh(copyGeo, copyMat);
  copyScene.add(copyMesh);
  for (const rt of [targets.velA, targets.velB, targets.scalarA, targets.scalarB, targets.presA, targets.presB, targets.div, targets.curl]) {
    gl.setRenderTarget(rt);
    gl.render(copyScene, copyCam);
  }
  // Uprez (U7-4 V9): the fine scalar target, one step up the
  // configuration ladder, zero-initialised like the other field
  // targets. At 96 there is no step up and the set carries no
  // fine target — the uprez stage is inert there.
  const uprezRes = pyroUprezTargetResolution(resolution);
  if (uprezRes !== null) {
    const uprezSize = pyroGridAtlasSize(uprezRes);
    if (uprezSize) {
      targets.uprezScalar = makePyroFieldRT(uprezSize.width, uprezSize.height, floatLinear);
      targets.uprezResolution = uprezRes;
      gl.setRenderTarget(targets.uprezScalar);
      gl.render(copyScene, copyCam);
    }
  }
  // Species targets (U2-3): NOT zero-initialised — the oxidizer
  // starts at the ambient level everywhere (the lib model's
  // initial state), the product at 0. Same DataTexture copy
  // path, with the species fill.
  const speciesInit = pyroGridSpeciesInitialValue();
  const speciesData = new Float32Array(size.width * size.height * 4);
  for (let i = 0; i < size.width * size.height; i++) {
    speciesData[i * 4] = speciesInit.oxidizer;
    speciesData[i * 4 + 1] = speciesInit.product;
  }
  const speciesTex = new THREE.DataTexture(speciesData, size.width, size.height, THREE.RGBAFormat, THREE.FloatType);
  speciesTex.needsUpdate = true;
  copyMat.map = speciesTex;
  copyMat.needsUpdate = true;
  for (const rt of [targets.speciesA, targets.speciesB]) {
    gl.setRenderTarget(rt);
    gl.render(copyScene, copyCam);
  }
  gl.setRenderTarget(null);
  zeroTex.dispose();
  speciesTex.dispose();
  copyMat.dispose();
  copyGeo.dispose();
  // CAND43-PREMISE-ACCOUNTING (M1): declare the set's state bytes.
  // Keyed by role, so a recreated set replaces its own entries;
  // the effect that disposes the set unregisters them again.
  registerGpuState('pyro:velA', 'field', renderTargetBytes(targets.velA));
  registerGpuState('pyro:velB', 'field', renderTargetBytes(targets.velB));
  registerGpuState('pyro:scalarA', 'field', renderTargetBytes(targets.scalarA));
  registerGpuState('pyro:scalarB', 'field', renderTargetBytes(targets.scalarB));
  registerGpuState('pyro:presA', 'grid', renderTargetBytes(targets.presA));
  registerGpuState('pyro:presB', 'grid', renderTargetBytes(targets.presB));
  registerGpuState('pyro:div', 'grid', renderTargetBytes(targets.div));
  registerGpuState('pyro:curl', 'field', renderTargetBytes(targets.curl));
  registerGpuState('pyro:speciesA', 'field', renderTargetBytes(targets.speciesA));
  registerGpuState('pyro:speciesB', 'field', renderTargetBytes(targets.speciesB));
  if (targets.uprezScalar) {
    registerGpuState('pyro:uprezScalar', 'field', renderTargetBytes(targets.uprezScalar));
  }
  return targets;
}

// FLIP 3D (Phase 19 stage 2): allocates and zero-initialises
// one FLIP3D target set (the pyro atlas discipline: velocity /
// phi / scratch fields filter linearly when the device can,
// pressure / transfer are exact-fetch nearest). Zero state
// matters: the first Jacobi solve starts from the cleared
// pressure targets and the fields must read as empty.
function createFlip3dTargets(
  gl: THREE.WebGLRenderer,
  resolution: number,
  floatLinear: boolean,
  particleTexW: number,
): Flip3dTargets | null {
  const layout = PYRO_GRID_LAYOUTS[resolution];
  const size = pyroGridAtlasSize(resolution);
  const merged = pyroGridMergedLayout(resolution);
  if (!layout || !size || !merged) return null;
  const targets: Flip3dTargets = {
    velA: makePyroFieldRT(size.width, size.height, floatLinear),
    velB: makePyroFieldRT(size.width, size.height, floatLinear),
    presA: makePyroFieldRT(size.width, size.height, false),
    presB: makePyroFieldRT(size.width, size.height, false),
    transfer: makePyroFieldRT(size.width, size.height, false),
    phiA: makePyroFieldRT(size.width, size.height, floatLinear),
    phiB: makePyroFieldRT(size.width, size.height, floatLinear),
    scratch: makePyroFieldRT(size.width, size.height, floatLinear),
    curv: makePyroFieldRT(size.width, size.height, false),
    atlasVelBase: makePyroFieldRT(merged.mergedWidth, merged.mergedHeight, floatLinear),
    affineA: makePyroFieldRT(particleTexW * 3, particleTexW, false),
    affineB: makePyroFieldRT(particleTexW * 3, particleTexW, false),
    affinePingIsA: true,
    particleTexW,
    mergedTilesX: merged.cols,
    mergedTilesY: merged.mergedRows,
    mergedAtlasWidth: merged.mergedWidth,
    mergedAtlasHeight: merged.mergedHeight,
    baseTileOffset: merged.baseOffset,
    baseVelTexture: null,
    phiTexture: null,
    resolution,
    atlasWidth: size.width,
    atlasHeight: size.height,
    tilesX: layout.cols,
    tilesY: layout.rows,
    floatLinear,
    velPingIsA: true,
    phiPingIsA: true,
    framesStepped: 0,
    reseed: null,
    reseedState: createFlip3dReseedState(),
  };
  const zeroData = new Float32Array(size.width * size.height * 4);
  const zeroTex = new THREE.DataTexture(zeroData, size.width, size.height, THREE.RGBAFormat, THREE.FloatType);
  zeroTex.needsUpdate = true;
  const copyScene = new THREE.Scene();
  const copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyGeo = new THREE.PlaneGeometry(2, 2);
  const copyMat = new THREE.MeshBasicMaterial({ map: zeroTex });
  copyMat.blending = THREE.NoBlending;
  const copyMesh = new THREE.Mesh(copyGeo, copyMat);
  copyScene.add(copyMesh);
  for (const rt of [targets.velA, targets.velB, targets.presA, targets.presB, targets.transfer, targets.phiA, targets.phiB, targets.scratch, targets.curv, targets.atlasVelBase, targets.affineA, targets.affineB]) {
    gl.setRenderTarget(rt);
    gl.render(copyScene, copyCam);
  }
  gl.setRenderTarget(null);
  zeroTex.dispose();
  copyMat.dispose();
  copyGeo.dispose();
  // CAND43-PREMISE-ACCOUNTING (M1): declare the set's state bytes
  // (same keyed discipline as the pyro set above).
  registerGpuState('flip3d:velA', 'field', renderTargetBytes(targets.velA));
  registerGpuState('flip3d:velB', 'field', renderTargetBytes(targets.velB));
  registerGpuState('flip3d:presA', 'grid', renderTargetBytes(targets.presA));
  registerGpuState('flip3d:presB', 'grid', renderTargetBytes(targets.presB));
  registerGpuState('flip3d:transfer', 'grid', renderTargetBytes(targets.transfer));
  registerGpuState('flip3d:phiA', 'field', renderTargetBytes(targets.phiA));
  registerGpuState('flip3d:phiB', 'field', renderTargetBytes(targets.phiB));
  registerGpuState('flip3d:scratch', 'field', renderTargetBytes(targets.scratch));
  registerGpuState('flip3d:curv', 'field', renderTargetBytes(targets.curv));
  registerGpuState('flip3d:atlasVelBase', 'field', renderTargetBytes(targets.atlasVelBase));
  registerGpuState('flip3d:affineA', 'solver-state', renderTargetBytes(targets.affineA));
  registerGpuState('flip3d:affineB', 'solver-state', renderTargetBytes(targets.affineB));
  noteFlip3dGridAllocated('webgl', targets.resolution);
  return targets;
}

// CAND43-PREMISE-ACCOUNTING (M1): the pyro / flip3d effects
// unregister their sets' entries where they dispose them.
function unregisterPyroGridAccounting(): void {
  unregisterGpuState('pyro:velA');
  unregisterGpuState('pyro:velB');
  unregisterGpuState('pyro:scalarA');
  unregisterGpuState('pyro:scalarB');
  unregisterGpuState('pyro:presA');
  unregisterGpuState('pyro:presB');
  unregisterGpuState('pyro:div');
  unregisterGpuState('pyro:curl');
  unregisterGpuState('pyro:speciesA');
  unregisterGpuState('pyro:speciesB');
  unregisterGpuState('pyro:uprezScalar');
}

function unregisterFlip3dAccounting(): void {
  unregisterGpuState('flip3d:velA');
  unregisterGpuState('flip3d:velB');
  unregisterGpuState('flip3d:presA');
  unregisterGpuState('flip3d:presB');
  unregisterGpuState('flip3d:transfer');
  unregisterGpuState('flip3d:phiA');
  unregisterGpuState('flip3d:phiB');
  unregisterGpuState('flip3d:scratch');
  unregisterGpuState('flip3d:curv');
  unregisterGpuState('flip3d:atlasVelBase');
  unregisterGpuState('flip3d:affineA');
  unregisterGpuState('flip3d:affineB');
  noteFlip3dGridAllocated('webgl', 0);
}

export type AuxPoolTargets = {
  posA: THREE.WebGLRenderTarget;
  posB: THREE.WebGLRenderTarget;
  velA: THREE.WebGLRenderTarget;
  velB: THREE.WebGLRenderTarget;
};

/**
 * One initialized aux-chain pool (Phase W1): a 128x128 ping-pong
 * pair seeded with the inactive state (age 10 >= life 0), using the
 * same DataTexture copy path as the level-1 pool in the main effect.
 * Chain pools are allocated ONLY while the configured depth reaches
 * them (see the depth effect in useGpgpuRuntime), so depth 1 costs
 * no extra targets at all.
 */
function createInitializedAuxPool(gl: THREE.WebGLRenderer): AuxPoolTargets {
  const posA = makeRT(AUX_TEX_SIZE);
  const posB = makeRT(AUX_TEX_SIZE);
  const velA = makeRT(AUX_TEX_SIZE);
  const velB = makeRT(AUX_TEX_SIZE);
  const count = AUX_TEX_SIZE * AUX_TEX_SIZE;
  const posData = new Float32Array(count * 4);
  const velData = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    posData[i * 4 + 3] = 10; // age: past any life → inactive
    velData[i * 4 + 3] = 0; // life: 0 → inactive
  }
  const posTex = new THREE.DataTexture(posData, AUX_TEX_SIZE, AUX_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
  const velTex = new THREE.DataTexture(velData, AUX_TEX_SIZE, AUX_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
  posTex.needsUpdate = true;
  velTex.needsUpdate = true;
  const copyScene = new THREE.Scene();
  const copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyGeo = new THREE.PlaneGeometry(2, 2);
  const copyMat = new THREE.MeshBasicMaterial({ map: posTex });
  copyMat.blending = THREE.NoBlending;
  const copyMesh = new THREE.Mesh(copyGeo, copyMat);
  copyScene.add(copyMesh);
  gl.setRenderTarget(posA);
  gl.render(copyScene, copyCam);
  gl.setRenderTarget(posB);
  gl.render(copyScene, copyCam);
  copyMat.map = velTex;
  copyMat.needsUpdate = true;
  gl.setRenderTarget(velA);
  gl.render(copyScene, copyCam);
  gl.setRenderTarget(velB);
  gl.render(copyScene, copyCam);
  gl.setRenderTarget(null);
  posTex.dispose();
  velTex.dispose();
  copyMat.dispose();
  copyGeo.dispose();
  return { posA, posB, velA, velB };
}

function disposeAuxPool(pool: AuxPoolTargets | null, accountPrefix?: string): void {
  if (!pool) return;
  pool.posA.dispose();
  pool.posB.dispose();
  pool.velA.dispose();
  pool.velB.dispose();
  // CAND43-PREMISE-ACCOUNTING (M1): pools created through
  // createInitializedAuxPool unregister under the same prefix.
  // Replica-stack pools pass no prefix — their entries are
  // unregistered by disposeReplicaStacks instead.
  if (accountPrefix) {
    unregisterGpuState(`${accountPrefix}:posA`);
    unregisterGpuState(`${accountPrefix}:posB`);
    unregisterGpuState(`${accountPrefix}:velA`);
    unregisterGpuState(`${accountPrefix}:velB`);
  }
}

/**
 * One aux inheritance target (Grammar 2.0 stage 1, slice 1D-1):
 * a single 128x128 RGBA float target, zero-initialised through
 * the same DataTexture copy path as the pools. Unlike the pools
 * it is NOT ping-ponged — the inheritance write pass updates it
 * sparsely (discard on non-spawning texels), so a slot's record
 * persists from its spawn until its next spawn. All-zero is the
 * "never spawned" record (slots 0, species 0).
 */
function createAuxInheritTarget(gl: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const target = makeRT(AUX_TEX_SIZE);
  const count = AUX_TEX_SIZE * AUX_TEX_SIZE;
  const zeroTex = new THREE.DataTexture(
    new Float32Array(count * 4), AUX_TEX_SIZE, AUX_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType,
  );
  zeroTex.needsUpdate = true;
  const copyScene = new THREE.Scene();
  const copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyGeo = new THREE.PlaneGeometry(2, 2);
  const copyMat = new THREE.MeshBasicMaterial({ map: zeroTex });
  copyMat.blending = THREE.NoBlending;
  const copyMesh = new THREE.Mesh(copyGeo, copyMat);
  copyScene.add(copyMesh);
  gl.setRenderTarget(target);
  gl.render(copyScene, copyCam);
  gl.setRenderTarget(null);
  zeroTex.dispose();
  copyMat.dispose();
  copyGeo.dispose();
  return target;
}

/**
 * One replica simulation stack (Phase W2, method (a)): the
 * state-separated sim for a single morph-replica block — its own
 * ping-pong targets and Verlet previous-position target, seeded
 * from the shared initial data, plus its own velocity/position
 * materials (factory-built with the shared shaders).
 */
export type ReplicaStack = {
  index: number;
  start: number;
  size: number;
  side: number;
  targets: AuxPoolTargets;
  prevPos: THREE.WebGLRenderTarget;
  pingIsA: boolean;
  velMat: THREE.ShaderMaterial;
  posMat: THREE.ShaderMaterial;
};

function createReplicaStacks(
  gl: THREE.WebGLRenderer,
  texSize: number,
  config: ParticleConfig,
  initPosData: Float32Array,
  initVelData: Float32Array,
): ReplicaStack[] {
  const count = Math.max(1, Math.min(8, Math.round(config.gpgpuMorphReplicaCount)));
  const total = texSize * texSize;
  const copyScene = new THREE.Scene();
  const copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyGeo = new THREE.PlaneGeometry(2, 2);
  const copyMat = new THREE.MeshBasicMaterial({ map: null });
  copyMat.blending = THREE.NoBlending;
  const copyMesh = new THREE.Mesh(copyGeo, copyMat);
  copyScene.add(copyMesh);
  const stacks: ReplicaStack[] = [];
  for (let r = 0; r < count; r++) {
    const { start, size } = replicaBlockRange(total, count, r);
    const side = replicaStackSide(size);
    const targets: AuxPoolTargets = {
      posA: makeRT(side),
      posB: makeRT(side),
      velA: makeRT(side),
      velB: makeRT(side),
    };
    const prevPos = makeRT(side);
    // CAND43-PREMISE-ACCOUNTING (M1): declare the stack's state
    // bytes under its replica index (disposeReplicaStacks
    // unregisters them under the same ids).
    registerGpuState(`replica${r}:posA`, 'position', renderTargetBytes(targets.posA));
    registerGpuState(`replica${r}:posB`, 'position', renderTargetBytes(targets.posB));
    registerGpuState(`replica${r}:velA`, 'velocity', renderTargetBytes(targets.velA));
    registerGpuState(`replica${r}:velB`, 'velocity', renderTargetBytes(targets.velB));
    registerGpuState(`replica${r}:prevPos`, 'position', renderTargetBytes(prevPos));
    // Seed from the shared initial arrays: stack-local texel j is
    // global texel start + j. Padding texels (j >= size) stay
    // zeroed — inert, never merged or drawn.
    const texelCount = side * side;
    const stackPos = new Float32Array(texelCount * 4);
    const stackVel = new Float32Array(texelCount * 4);
    for (let j = 0; j < size; j++) {
      const g = (start + j) * 4;
      const l = j * 4;
      stackPos[l] = initPosData[g];
      stackPos[l + 1] = initPosData[g + 1];
      stackPos[l + 2] = initPosData[g + 2];
      stackPos[l + 3] = initPosData[g + 3];
      stackVel[l] = initVelData[g];
      stackVel[l + 1] = initVelData[g + 1];
      stackVel[l + 2] = initVelData[g + 2];
      stackVel[l + 3] = initVelData[g + 3];
    }
    const posTex = new THREE.DataTexture(stackPos, side, side, THREE.RGBAFormat, THREE.FloatType);
    const velTex = new THREE.DataTexture(stackVel, side, side, THREE.RGBAFormat, THREE.FloatType);
    posTex.needsUpdate = true;
    velTex.needsUpdate = true;
    copyMat.map = posTex;
    copyMat.needsUpdate = true;
    gl.setRenderTarget(targets.posA);
    gl.render(copyScene, copyCam);
    gl.setRenderTarget(prevPos);
    gl.render(copyScene, copyCam);
    copyMat.map = velTex;
    copyMat.needsUpdate = true;
    gl.setRenderTarget(targets.velA);
    gl.render(copyScene, copyCam);
    posTex.dispose();
    velTex.dispose();
    stacks.push({
      index: r,
      start,
      size,
      side,
      targets,
      prevPos,
      pingIsA: true,
      velMat: createVelSimMaterial(side, config),
      posMat: createPosSimMaterial(side, config),
    });
  }
  gl.setRenderTarget(null);
  copyMat.dispose();
  copyGeo.dispose();
  return stacks;
}

function disposeReplicaStacks(stacks: ReplicaStack[] | null): void {
  if (!stacks) return;
  for (const stack of stacks) {
    disposeAuxPool(stack.targets);
    stack.prevPos.dispose();
    stack.velMat.dispose();
    stack.posMat.dispose();
    // CAND43-PREMISE-ACCOUNTING (M1): drop the stack's entries.
    unregisterGpuState(`replica${stack.index}:posA`);
    unregisterGpuState(`replica${stack.index}:posB`);
    unregisterGpuState(`replica${stack.index}:velA`);
    unregisterGpuState(`replica${stack.index}:velB`);
    unregisterGpuState(`replica${stack.index}:prevPos`);
  }
}

export type GpgpuRuntimeRefs = {
  rtRef: MutableRefObject<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>;
  pingIsA: MutableRefObject<boolean>;
  prevPosRTRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  initPosTexRef: MutableRefObject<THREE.DataTexture | null>;
  // Spawn order (Phase AX): static texture of the pool's
  // max-normalised initial distances (R channel), built with the
  // initial data; the passes only read it in a distance mode.
  spawnOrderTexRef: MutableRefObject<THREE.DataTexture | null>;
  // Texture-unit fix (Grammar 2.0 stage 1): the order bake's
  // normaliser, for the live variants' derived gate value.
  spawnOrderMaxRef: MutableRefObject<number>;
  morphTexRef: MutableRefObject<THREE.DataTexture | null>;
  morphNormalTexRef: MutableRefObject<THREE.DataTexture | null>;
  // Emission cloud (stage 2, E3): the emission source's cloud
  // texture (morph cloud reused as a source, or the bitmap
  // cloud), published by the morph / bitmap bake effects and
  // read by the position pass's cloud variant.
  emitCloudTexRef: MutableRefObject<THREE.DataTexture | null>;
  // EMIT-REF stage 2: the per-element reference clouds
  // combined into one pool-sized texture, published by the
  // bake and read by the position pass's list / cloud
  // placements (null while no element carries a cloud).
  emitRefCloudTexRef: MutableRefObject<THREE.DataTexture | null>;
  // CROWD-BEHAVIOR stage 2: the per-particle behaviour
  // multipliers (state strengths x individual variation),
  // baked over the attribute data and read by the velocity
  // pass's behaviour block (null while the supply is down).
  crowdBehaviorTexRef: MutableRefObject<THREE.DataTexture | null>;
  // Group display rules (family 7 remainder): the baked
  // per-particle display resolution (colour override +
  // visibility) over the attribute data, read by the points
  // draw (null while no group authors a display rule).
  groupDisplayTexRef: MutableRefObject<THREE.DataTexture | null>;
  attrTexRef: MutableRefObject<THREE.DataTexture | null>;
  attrTex2Ref: MutableRefObject<THREE.DataTexture | null>;
  fluidRTARef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  fluidRTBRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  fluidPingIsA: MutableRefObject<boolean>;
  flipTransferRTRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  flipPressureRTRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  sortRTARef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  sortRTBRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  grainsSortRTARef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  grainsSortRTBRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  grainsLambdaRTRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  grainsPileBaseRTRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  auxRtRef: MutableRefObject<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>;
  auxPingIsA: MutableRefObject<boolean>;
  // Birth-assignment tag (U3-6b, D2/D7): the main-pool-sized
  // ping-pong pair carrying each texel's birth element as data
  // (R channel = the emitterAssignmentValues rank). Seeded at
  // the bake and on state-frame restore, rewritten per frame
  // by runAuxBirthTagUpdate, and read by the level-1 `from`
  // filter through mainBirthTagTex.
  birthTagRtRef: MutableRefObject<{
    tagA: THREE.WebGLRenderTarget;
    tagB: THREE.WebGLRenderTarget;
  } | null>;
  birthTagPingIsA: MutableRefObject<boolean>;
  // Whitewater (Phase BC): the foam pool's ping-pong pair
  // (fixed 64x64), allocated with the other pools and initialised
  // to the same inactive state; the passes only run while the
  // whitewater key (and the fluid field + FLIP layer) is on.
  wwRtRef: MutableRefObject<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>;
  wwPingIsA: MutableRefObject<boolean>;
  // Whitewater separation (#465): the splash and mist pools'
  // ping-pong pairs (fixed 64x64, same seeding as the foam
  // pool). Allocated with the other pools; their passes run
  // only while the separation key is on in 3D mode.
  wwSplashRtRef: MutableRefObject<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>;
  wwSplashPingIsA: MutableRefObject<boolean>;
  wwMistRtRef: MutableRefObject<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>;
  wwMistPingIsA: MutableRefObject<boolean>;
  // Whitewater groups (U4-5): the bubble and spray pools'
  // ping-pong pairs (fixed 64x64, same seeding as the foam and
  // #465 pools). Allocated with the other pools; their passes
  // run only while the groups key is on in 3D mode.
  wwBubbleRtRef: MutableRefObject<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>;
  wwBubblePingIsA: MutableRefObject<boolean>;
  wwSprayRtRef: MutableRefObject<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>;
  wwSprayPingIsA: MutableRefObject<boolean>;
  aux2RtRef: MutableRefObject<AuxPoolTargets | null>;
  aux2PingIsA: MutableRefObject<boolean>;
  aux3RtRef: MutableRefObject<AuxPoolTargets | null>;
  aux3PingIsA: MutableRefObject<boolean>;
  // Spawn inheritance targets (slice 1D-1): one per chain
  // level, present only while gpgpuAuxInheritSlots is on.
  auxInheritRtRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  aux2InheritRtRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  aux3InheritRtRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  // Lineage targets (GS-03 gap 1, stage A): one per chain
  // level, present only while gpgpuAuxLineageEnabled is on.
  auxLineageRtRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  aux2LineageRtRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  aux3LineageRtRef: MutableRefObject<THREE.WebGLRenderTarget | null>;
  replicaStacksRef: MutableRefObject<ReplicaStack[] | null>;
  // Vellum (Phase AR): the static rest-pose texture (the grid
  // bake itself) and the tear link-survival ping-pong pair
  // (allocated only while the tear key is on).
  vellumRestTexRef: MutableRefObject<THREE.DataTexture | null>;
  vellumStateRtRef: MutableRefObject<{ a: THREE.WebGLRenderTarget; b: THREE.WebGLRenderTarget } | null>;
  vellumStatePingIsA: MutableRefObject<boolean>;
  // Vellum XPBD (Phase 19 stage 3): λ pair, the volume
  // reduction chain + 1×1 volume-λ target, the baked volume
  // gradient texture (+ its rest volume / denominator), and
  // the component-label texture with its latest CPU labelling.
  // All exist only in xpbd mode; legacy allocates none.
  vellumXpbdRtRef: MutableRefObject<{
    lambda0: THREE.WebGLRenderTarget;
    lambda1: THREE.WebGLRenderTarget;
    volumeChain: THREE.WebGLRenderTarget[];
    lambdaVol: THREE.WebGLRenderTarget;
  } | null>;
  vellumGradTexRef: MutableRefObject<THREE.DataTexture | null>;
  vellumVolumeInfoRef: MutableRefObject<{ restVolume: number; denom: number } | null>;
  vellumComponentTexRef: MutableRefObject<THREE.DataTexture | null>;
  vellumComponentsRef: MutableRefObject<VellumComponent[] | null>;
  // Rigid bodies (Phase AU): the per-particle cell texture
  // (xyz = local offset in the body, w = body index), the
  // solver's body-state supply texture (64×4) with its CPU
  // backing array, and the CPU solver state itself. All three
  // exist only while the solver is enabled AND a morph bake
  // produced a fracture cell table to bind.
  rigidCellTexRef: MutableRefObject<THREE.DataTexture | null>;
  // Cluster colour LUT (Phase 20 stage 1): 64×1 RGBA float,
  // row = body index, colour = the body's static bake-time
  // cluster colour. Exists only while the cluster colour key
  // is on AND a bake produced a cell table to derive it from.
  rigidClusterLutTexRef: MutableRefObject<THREE.DataTexture | null>;
  rigidBodyTexRef: MutableRefObject<THREE.DataTexture | null>;
  rigidBodyDataRef: MutableRefObject<Float32Array | null>;
  rigidSolverRef: MutableRefObject<RigidSolverState | null>;
  /** Field force coupling scratch (Round 84 gap 3): the
   *  per-body external acceleration buffer, filled once per
   *  frame by sceneGpgpuSystem while the Force key is on. */
  rigidForceAccelRef: MutableRefObject<Float32Array | null>;
  /** Stage 1b torque scratch: per-body angular acceleration. */
  rigidForceAngAccelRef: MutableRefObject<Float32Array | null>;
  // Pyro grid (Phase CA): the atlas target set for the grid
  // solver, allocated only while the grid key is on AND the
  // diagnostics gate confirmed float render targets; null at all
  // other times (the passes no-op on null).
  pyroGridRef: MutableRefObject<PyroGridTargets | null>;
  // FLIP 3D (Phase 19 stage 2): the atlas target set for the 3D
  // FLIP solver, allocated only while the FLIP mode is '3d'
  // (and the FLIP layer + fluid field are on) AND float render
  // targets are confirmed; null at all other times, so the 2D
  // default allocates nothing (the passes no-op on null).
  flip3dRef: MutableRefObject<Flip3dTargets | null>;
  webgpuStateRef: MutableRefObject<WebGPUComputeState | null>;
  webgpuPosTexRef: MutableRefObject<THREE.DataTexture | null>;
  webgpuPingIsARef: MutableRefObject<boolean>;
  // Live fracture consumption (Grammar 2.0 stage 1, fracture
  // follow-up): the scene feeds each REP readback's mask
  // channel (RGBA-packed, mask in .r) with the evaluation
  // frame number; an activation re-bakes the morph target
  // with the triggered particles fractured. Returns true when
  // the presentation activated (a re-bake was requested).
  noteLiveFractureMask: (maskChannel: ArrayLike<number>, frame: number) => boolean;
  // Reset the live fracture history (the scene calls this
  // when the REP is rebuilt or disposed: a new live rule list
  // starts a new history). Re-bakes only when particles were
  // actually fractured.
  resetLiveFracture: () => void;
};

type UseGpgpuRuntimeArgs = {
  gl: THREE.WebGLRenderer;
  texSize: number;
  config: ParticleConfig;
  /**
   * The scene's Orient pass, when it stands (bake A-2
   * premise fix): the initial-state applier seeds restored
   * posture through this getter. Optional — without it (or
   * while the pass does not stand yet) a posture-carrying
   * apply registers a pending seed the pass consumes on its
   * first run instead (components/gpgpuOrientPass.ts).
   */
  getOrientPass?: () => GpgpuOrientPass | null;
  /**
   * Mirrors the scene's prop of the same name (FIX-GS16-
   * RECOVERY-U2-REBUILD): only the main scene's runtime
   * speaks to the canvas-remount recovery layer — preview
   * scenes pass false, exactly as they already decline the
   * state-cache frame provider, so their seed / applier /
   * context events can never pose as the main generation's.
   */
  stateCacheFrameProviderEnabled?: boolean;
};

/**
 * The morph bake, shared by the WebGL texture effect below and the
 * WebGPU state (Phase R: the WGSL velocity pass reads the same baked
 * cloud from a storage buffer). Pure function of the config's morph
 * fields + texSize; null when morph is disabled. The media-dependent
 * inputs are assembled exactly as the texture effect always has:
 * text reuses the layer TextMap renderer, image reuses the loaded
 * layer-2 media luma map, svg/obj re-sample their source texts.
 */
/**
 * Raster mask option for the morph bake (Phase X): the numeric
 * luma map captured at import time, or null while the mask is off
 * / has no usable map — null keeps the bake bit-identical.
 */
export function morphMaskOption(config: ParticleConfig) {
  if (config.gpgpuMaskMode === 'off') return null;
  if (!config.gpgpuMaskMap || config.gpgpuMaskMap.length === 0) return null;
  if (!(config.gpgpuMaskMapWidth > 0) || !(config.gpgpuMaskMapHeight > 0)) return null;
  return {
    map: {
      map: config.gpgpuMaskMap,
      width: config.gpgpuMaskMapWidth,
      height: config.gpgpuMaskMapHeight,
    },
    mode: config.gpgpuMaskMode,
    threshold: config.gpgpuMaskThreshold,
    invert: config.gpgpuMaskInvert,
  };
}

export function buildMorphBakeData(
  config: ParticleConfig,
  texSize: number,
): { data: Float32Array; normalData: Float32Array } | null {
  if (!config.gpgpuMorphEnabled) return null;
  let mediaMap: MorphMediaMap | null = null;
  if (config.gpgpuMorphTarget === 'text') {
    const map = extractTextLumaMap(
      config.layer2TextMapText,
      128,
      128,
      resolveMorphTextFont(config),
      config.layer2TextMapWeight,
      config.layer2TextMapSize,
      config.layer2TextMapPadding,
      config.layer2TextMapInvert,
      textLayoutOptionsFromTextMap(config),
    );
    mediaMap = { map, width: 128, height: 128 };
  } else if (config.gpgpuMorphTarget === 'image' && config.gpgpuMorphNoiseMapEnabled) {
    // Phase 15 (TD §1): the noise field's static slice supplies the
    // bake, rasterised by the same Phase BJ supply path the layer
    // maps use (z = 0, time 0 — the bake is static by nature; the
    // field's evolution stays with the live field on the render
    // side). The field settings come from the gpgpuNoiseMap* keys.
    mediaMap = { map: getNoiseFieldLuma(config, 128), width: 128, height: 128 };
  } else if (
    config.gpgpuMorphTarget === 'image'
    && config.layer2MediaLumaMap && config.layer2MediaLumaMap.length > 0
    && config.layer2MediaMapWidth > 0 && config.layer2MediaMapHeight > 0
  ) {
    mediaMap = {
      map: config.layer2MediaLumaMap,
      width: config.layer2MediaMapWidth,
      height: config.layer2MediaMapHeight,
    };
  }
  const svgPoints = config.gpgpuMorphTarget === 'svg'
    ? sampleSvgPointCloud(config.gpgpuMorphSvgSource)
    : null;
  // Path geometry (Phase S): parsed only when a path mode is on —
  // with mode 'off' the bake never consults it, and skipping the
  // parse keeps the legacy bake path exactly as fast as before.
  const pathGeometry = config.gpgpuMorphTarget === 'svg' && config.gpgpuMorphPathMode !== 'off'
    ? parseSvgPathGeometry(config.gpgpuMorphSvgSource)
    : null;
  // Text on path (Phase AF2): shared builder — see
  // buildTextOnPathOption in lib/gpgpuMorphOptions.
  const textOnPath = buildTextOnPathOption({
    target: config.gpgpuMorphTarget,
    enabled: config.gpgpuMorphTextOnPathEnabled,
    pathMode: config.gpgpuMorphPathMode,
    text: config.layer2TextMapText,
    fontFamily: resolveMorphTextFont(config),
    weight: config.layer2TextMapWeight,
    size: config.layer2TextMapSize,
    padding: config.layer2TextMapPadding,
    invert: config.layer2TextMapInvert,
    delay: config.gpgpuMorphTextOnPathDelay,
    glyphSize: config.gpgpuMorphTextOnPathSize,
    glyphScale: config.gpgpuMorphTextOnPathGlyphScale,
    glyphRotate: config.gpgpuMorphTextOnPathGlyphRotate,
    glyphFade: config.gpgpuMorphTextOnPathGlyphFade,
    // Vertical text on path (Phase 17): the plan reuses the
    // TextMap vertical settings (column length + token grammar).
    vertical: config.gpgpuMorphTextOnPathVertical,
    columnLength: config.layer2TextMapColumnLength,
    adjustments: {
      kinsoku: config.layer2TextMapKinsoku,
      tatechuyoko: config.layer2TextMapTateChuYoko,
      ruby: config.layer2TextMapRuby,
    },
  });
  // Contour target (Phase AM): shared builder — see
  // buildContourGeometryOption in lib/gpgpuMorphOptions.
  const contourGeometry = buildContourGeometryOption(config);
  // Freestyle target (render family): shared builder in
  // lib/freestyleEdges.ts — non-null only for that target.
  const freestylePoints = buildFreestylePointsOption(config);
  // Phase AA3: in 'stamp' path mode with the 'obj' stamp shape, the
  // OBJ cloud is also sampled on the svg target (as a stamp pattern).
  // SDF expression fill (Forma phase 1): while the fill key is
  // on and the expression parses, the sample slot is fed from
  // the expression's volume instead of the OBJ text. Off (or an
  // unusable expression) keeps the legacy sampling exactly.
  const sdfExprFillSample = config.gpgpuSdfExprFillEnabled
    ? sampleSdfExpressionFill(config.gpgpuSdfExprSource)
    : null;
  const objSample = sdfExprFillSample ?? (config.gpgpuMorphTarget === 'obj'
    || (config.gpgpuMorphTarget === 'svg' && config.gpgpuMorphPathMode === 'stamp' && config.gpgpuMorphStampShape === 'obj')
    ? sampleObjPointCloudWithNormals(config.gpgpuMorphObjSource, config.gpgpuMorphObjSampleMode)
    : null);
  const baked = buildGpgpuMorphTargetDataWithNormals({
    texSize,
    target: config.gpgpuMorphTarget,
    worldScale: config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48,
    jitter: config.gpgpuMorphJitter,
    seed: config.gpgpuSeed,
    mediaMap,
    svgPoints,
    pathGeometry,
    path: {
      mode: config.gpgpuMorphPathMode,
      writeOnStart: config.gpgpuMorphPathWriteOnStart,
      writeOnEnd: config.gpgpuMorphPathWriteOnEnd,
      taper: config.gpgpuMorphPathTaper,
      taperShape: config.gpgpuMorphPathTaperShape,
      subpathMode: config.gpgpuMorphPathSubpathMode,
      stampSpacing: config.gpgpuMorphStampSpacing,
      stampSize: config.gpgpuMorphStampSize,
      stampShape: config.gpgpuMorphStampShape,
      stampAlign: config.gpgpuMorphStampAlign,
      // Path offset (Phase AM): 0 = the authored geometry itself.
      offset: config.gpgpuMorphPathOffset,
    },
    textOnPath,
    contourGeometry,
    // Polygon target + path jitter (Phase AW).
    polygonSides: config.gpgpuMorphPolygonSides,
    pathJitter: config.layer1LineJitterPaths ? config.layer1LineJitter : 0,
    // Voronoi fracture (Phase AG): shared option builder so the
    // WebGPU bake and the WebGL / CPU routings can never drift.
    fracture: fractureOptionFromConfig(config),
    form: {
      disperseAmount: config.gpgpuMorphDisperseAmount,
      disperseDirection: config.gpgpuMorphDisperseDirection,
      twistAmount: config.gpgpuMorphTwistAmount,
      twistAxis: config.gpgpuMorphTwistAxis,
      fractalAmount: config.gpgpuMorphFractalAmount,
      fractalFrequency: config.gpgpuMorphFractalFrequency,
      fractalEvolution: config.gpgpuMorphFractalEvolution,
    },
    objPoints: objSample ? objSample.points : null,
    objNormals: objSample ? objSample.normals : null,
    freestylePoints,
    replica: {
      count: config.gpgpuMorphReplicaCount,
      spacing: config.gpgpuMorphReplicaSpacing,
      axis: config.gpgpuMorphReplicaAxis,
      rotationDeg: config.gpgpuMorphReplicaRotation,
      scaleStep: config.gpgpuMorphReplicaScaleStep,
      phaseStepDeg: config.gpgpuMorphReplicaPhaseStep,
    },
    terrain: {
      amplitude: config.gpgpuMorphTerrainAmplitude,
      frequency: config.gpgpuMorphTerrainFrequency,
      octaves: config.gpgpuMorphTerrainOctaves,
      seed: config.gpgpuMorphTerrainSeed,
      // Terrain recipes (Phase AI): 'fbm' is the legacy field.
      kind: config.gpgpuMorphTerrainKind,
      terraceSteps: config.gpgpuMorphTerrainTerraceSteps,
      // Terrain erosion (Phase AP): plane mode only — stripped
      // in tunnel mode (the collider / slope-force precedent).
      erosion: config.gpgpuTerrainMeshTunnel ? undefined : {
        water: config.gpgpuMorphTerrainErosionWater,
        droplets: config.gpgpuMorphTerrainErosionDroplets,
        deposit: config.gpgpuMorphTerrainErosionDeposit,
        thermal: config.gpgpuMorphTerrainErosionThermal,
        talus: config.gpgpuMorphTerrainErosionTalus,
        thermalPasses: config.gpgpuMorphTerrainErosionThermalPasses,
        seed: config.gpgpuMorphTerrainErosionSeed,
        // Erosion mask (Phase 20 stage 3). The hand-drawn
        // grid (Round 83 gap 1) is carried here so the painted
        // mask reaches the morph bake like the derived maps.
        mask: {
          mode: config.gpgpuMorphTerrainErosionMaskMode,
          strength: config.gpgpuMorphTerrainErosionMaskStrength,
          invert: config.gpgpuMorphTerrainErosionMaskInvert,
          low: config.gpgpuMorphTerrainErosionMaskLow,
          high: config.gpgpuMorphTerrainErosionMaskHigh,
          drawnGrid: config.gpgpuMorphTerrainErosionMaskDrawnGrid,
        },
      },
    },
    // Terrain scatter grammar (Phase AI): a top-level bake
    // option (only read by the terrain target), gated by its
    // enabled key exactly like the mask option; all-default
    // values resolve to the identity inside the bake.
    scatter: config.gpgpuMorphScatterEnabled ? {
      density: config.gpgpuMorphScatterDensity,
      heightMin: config.gpgpuMorphScatterHeightMin,
      heightMax: config.gpgpuMorphScatterHeightMax,
      slopeMax: config.gpgpuMorphScatterSlopeMax,
      alignNormal: config.gpgpuMorphScatterAlignNormal,
      species: config.gpgpuMorphScatterSpecies,
      scaleRandom: config.gpgpuMorphScatterScaleRandom,
      rotRandom: config.gpgpuMorphScatterRotRandom,
      bend: config.gpgpuMorphScatterBend,
      pcgGraphEnabled: config.gpgpuPcgGraphEnabled,
      pcgGraphData: config.gpgpuPcgGraphData,
    } : null,
    mask: morphMaskOption(config),
    // Attribute point cloud (Phase AK): the data target's
    // placement cloud, read from the shared store at bake time
    // (null = no cloud registered → shell fallback in the bake).
    dataPoints: config.gpgpuMorphTarget === 'data'
      ? getAttrPointCloud()?.unitPositions ?? null
      : null,
  });
  // Species channel (Phase 16 stage 5): publish the bake's
  // per-texel species zones on the shared slot the mesh assets
  // read for the foliage split (lib/speciesAllocation.ts).
  setBakedSpeciesData(
    baked.speciesData,
    texSize,
    config.gpgpuMorphScatterEnabled
      ? Math.max(1, Math.min(4, Math.floor(config.gpgpuMorphScatterSpecies) || 1))
      : 1,
  );
  return baked;
}

export function useGpgpuRuntime({ gl, texSize, config, getOrientPass, stateCacheFrameProviderEnabled }: UseGpgpuRuntimeArgs): GpgpuRuntimeRefs {
  // Canvas-remount recovery (FIX-GS16-RECOVERY-U2-REBUILD):
  // the main scene's runtime captures the recovery layer's
  // scene generation once, at first render, and tags every
  // note with the captured value — after a remount the new
  // runtime captures the new generation, and this tree's
  // late signals keep the retired tag, so they can never
  // act on the new generation (C12). Preview runtimes
  // (stateCacheFrameProviderEnabled === false) never note.
  const canvasRecoveryMain = stateCacheFrameProviderEnabled !== false;
  const canvasRecoveryGenRef = useRef<number | null>(null);
  if (canvasRecoveryGenRef.current === null) {
    canvasRecoveryGenRef.current = getCanvasRecoveryGeneration();
  }
  const canvasRecoveryGen = canvasRecoveryGenRef.current;
  const rtRef = useRef<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>(null);
  const pingIsA = useRef(true);
  const prevPosRTRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const initPosTexRef = useRef<THREE.DataTexture | null>(null);
  const spawnOrderTexRef = useRef<THREE.DataTexture | null>(null);
  // Texture-unit fix (Grammar 2.0 stage 1): the spawn-order
  // bake's normaliser, kept alongside the texture for the
  // live shader variants, which derive the gate value from
  // the initial-position texture instead of sampling the
  // order texture (see lib/gpgpuLifecycle.ts
  // spawnDistanceMaxValue).
  const spawnOrderMaxRef = useRef(0);
  const morphTexRef = useRef<THREE.DataTexture | null>(null);
  const morphNormalTexRef = useRef<THREE.DataTexture | null>(null);
  const emitCloudTexRef = useRef<THREE.DataTexture | null>(null);
  const crowdBehaviorTexRef = useRef<THREE.DataTexture | null>(null);
  const groupDisplayTexRef = useRef<THREE.DataTexture | null>(null);
  const emitRefCloudTexRef = useRef<THREE.DataTexture | null>(null);
  // Live fracture consumption (Grammar 2.0 stage 1, fracture
  // follow-up): the trigger gate the scene's REP readback
  // feeds, and the bake version an activation bumps. The
  // version is a dep of the morph bake effect below, so an
  // activation re-bakes the morph target with the triggered
  // particles composited in (see the bake effect). While no
  // live fracture rule exists the gate is never fed, the
  // version stays 0 and the bake is bit-identical to before.
  const liveFractureGateRef = useRef<LiveFractureTriggerGate | null>(null);
  if (liveFractureGateRef.current === null) {
    liveFractureGateRef.current = createLiveFractureTriggerGate();
  }
  const [liveFractureVersion, setLiveFractureVersion] = useState(0);
  const noteLiveFractureMask = (maskChannel: ArrayLike<number>, frame: number): boolean => {
    const gate = liveFractureGateRef.current;
    if (!gate) return false;
    const triggerSet = extractLiveFractureTriggerSet(maskChannel, texSize * texSize);
    if (gate.consider(triggerSet, frame) === null) return false;
    setLiveFractureVersion((v) => v + 1);
    return true;
  };
  const resetLiveFracture = (): void => {
    const gate = liveFractureGateRef.current;
    if (!gate || gate.fractured.size === 0) return;
    gate.reset();
    setLiveFractureVersion((v) => v + 1);
  };
  const attrTexRef = useRef<THREE.DataTexture | null>(null);
  // Phase 28 (9-5): the latest attribute bake copy (the exact
  // array bound as the WebGL texture) awaiting / mirroring the
  // WebGPU attribute texture. The bake effect stores it here;
  // the WebGPU init completion uploads from it, which covers
  // the state landing after the bake ran.
  const wgAttrDataRef = useRef<Float32Array | null>(null);
  // WC-KI1 wiring: the resolved DEM-kind mask (1 = DEM-owned)
  // awaiting / mirroring the WebGPU kind carriers, with the
  // same store-and-upload-on-init discipline as the attribute
  // bake above. Null while no group carries the designation.
  const wgDemKindRef = useRef<Uint32Array | null>(null);
  // Ext attribute texture (Phase 18 stage 1): slots 4..7, built
  // only while an enabled pass reads an ext slot name.
  const attrTex2Ref = useRef<THREE.DataTexture | null>(null);
  // Attribute point cloud (Phase AK): subscribing here puts the
  // cloud's version into the morph bake's dependency set (the
  // 'data' target) and into the attribute texture's signature.
  const attrCloud = useAttrPointCloud();
  const fluidRTARef = useRef<THREE.WebGLRenderTarget | null>(null);
  const fluidRTBRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const fluidPingIsA = useRef(true);
  const flipTransferRTRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const flipPressureRTRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const sortRTARef = useRef<THREE.WebGLRenderTarget | null>(null);
  const sortRTBRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const grainsSortRTARef = useRef<THREE.WebGLRenderTarget | null>(null);
  const grainsSortRTBRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const grainsLambdaRTRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const grainsPileBaseRTRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const auxRtRef = useRef<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>(null);
  const auxPingIsA = useRef(true);
  const birthTagRtRef = useRef<{
    tagA: THREE.WebGLRenderTarget;
    tagB: THREE.WebGLRenderTarget;
  } | null>(null);
  const birthTagPingIsA = useRef(true);
  const wwRtRef = useRef<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>(null);
  const wwPingIsA = useRef(true);
  const wwSplashRtRef = useRef<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>(null);
  const wwSplashPingIsA = useRef(true);
  const wwMistRtRef = useRef<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>(null);
  const wwMistPingIsA = useRef(true);
  const wwBubbleRtRef = useRef<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>(null);
  const wwBubblePingIsA = useRef(true);
  const wwSprayRtRef = useRef<{
    posA: THREE.WebGLRenderTarget;
    posB: THREE.WebGLRenderTarget;
    velA: THREE.WebGLRenderTarget;
    velB: THREE.WebGLRenderTarget;
  } | null>(null);
  const wwSprayPingIsA = useRef(true);
  const aux2RtRef = useRef<AuxPoolTargets | null>(null);
  const aux2PingIsA = useRef(true);
  const pyroGridRef = useRef<PyroGridTargets | null>(null);
  const flip3dRef = useRef<Flip3dTargets | null>(null);
  const aux3RtRef = useRef<AuxPoolTargets | null>(null);
  const aux3PingIsA = useRef(true);
  const auxInheritRtRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const aux2InheritRtRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const aux3InheritRtRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const auxLineageRtRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const aux2LineageRtRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const aux3LineageRtRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const replicaStacksRef = useRef<ReplicaStack[] | null>(null);
  const vellumRestTexRef = useRef<THREE.DataTexture | null>(null);
  const vellumStateRtRef = useRef<{ a: THREE.WebGLRenderTarget; b: THREE.WebGLRenderTarget } | null>(null);
  const vellumStatePingIsA = useRef(true);
  const vellumXpbdRtRef = useRef<{
    lambda0: THREE.WebGLRenderTarget;
    lambda1: THREE.WebGLRenderTarget;
    volumeChain: THREE.WebGLRenderTarget[];
    lambdaVol: THREE.WebGLRenderTarget;
  } | null>(null);
  const vellumGradTexRef = useRef<THREE.DataTexture | null>(null);
  const vellumVolumeInfoRef = useRef<{ restVolume: number; denom: number } | null>(null);
  const vellumComponentTexRef = useRef<THREE.DataTexture | null>(null);
  const vellumComponentsRef = useRef<VellumComponent[] | null>(null);
  const rigidCellTexRef = useRef<THREE.DataTexture | null>(null);
  const rigidClusterLutTexRef = useRef<THREE.DataTexture | null>(null);
  const rigidBodyTexRef = useRef<THREE.DataTexture | null>(null);
  const rigidBodyDataRef = useRef<Float32Array | null>(null);
  const rigidSolverRef = useRef<RigidSolverState | null>(null);
  const rigidForceAccelRef = useRef<Float32Array | null>(null);
  const rigidForceAngAccelRef = useRef<Float32Array | null>(null);
  // Latest shared initial arrays (Phase W2): the main effect
  // rebuilds them on every reseed; the replica-stack effect seeds
  // the stacks from them, including when only the independent
  // toggle changed and the main effect did not rerun.
  const initDataRef = useRef<{ posData: Float32Array; velData: Float32Array } | null>(null);
  const webgpuStateRef = useRef<WebGPUComputeState | null>(null);
  // Generation of the latest WebGPU init started by the
  // seed effect. An init that finishes after a newer seed
  // (or after cleanup) is stale: its state is destroyed and
  // it must not overwrite the current state (audit 2-1).
  const webgpuInitGenRef = useRef(0);
  // WEBGPU-LAZY-INIT: an init of the current generation is in
  // flight. The seed effect and the intent effect below share
  // startWebgpuInit; this flag (set synchronously at start,
  // cleared when the current generation's init lands or fails)
  // keeps the two from starting a second init for the same
  // seed.
  const webgpuInitInFlightRef = useRef(false);
  const webgpuPosTexRef = useRef<THREE.DataTexture | null>(null);
  // GPU device-loss recovery (audit fix 2): bumping this
  // nonce re-runs the seed effect, which destroys the dead
  // state and re-initialises. Automatic recovery is capped
  // (see the health subscription below) so a permanently
  // dead GPU cannot reseed in a loop.
  const [gpuRecoveryNonce, setGpuRecoveryNonce] = useState(0);
  const gpuRecoveryAttemptsRef = useRef<number[]>([]);
  // Same-context resume judgment (U4-1c product-side
  // disposition, #530): armed by the WebGL restored handler
  // below, consumed exactly once by the recovery re-seed
  // that restore triggers. See runPendingSameContextResume.
  const pendingSameContextResumeRef = useRef(false);
  const runPendingSameContextResume = (): void => {
    if (!pendingSameContextResumeRef.current) return;
    pendingSameContextResumeRef.current = false;
    publishContextResumeJudgment(judgeSameContextResume({
      applyCheckpoint: () => reapplyLastRestoredCheckpoint(),
      applyInitialState: () => (getLastAppliedInitialState() ? reapplyLastAppliedInitialState() : null),
    }));
  };
  const webgpuPingIsARef = useRef(true);

  // Light position deps for the reseed effects below (Phase T):
  // masked to 0 unless the 'light' emitter is in use, so dragging
  // the light never reseeds other shapes' clouds. Extracted here
  // so the dependency arrays hold plain values.
  // Light units (stage 2, E4): the position is the emit unit's
  // (lib/gpgpuLightUnits.ts) — at the default unit 1 this is the
  // legacy light position verbatim.
  const emitLightPos = resolveEmitLightPos(config);
  const lightPosDepX = config.gpgpuEmitShape === 'light' ? emitLightPos.x : 0;
  const lightPosDepY = config.gpgpuEmitShape === 'light' ? emitLightPos.y : 0;
  const lightPosDepZ = config.gpgpuEmitShape === 'light' ? emitLightPos.z : 0;
  // G3-5: a weightFromLight element's assignment weight
  // reads its light unit's intensity (resolveEmitterList),
  // so the bake's assignment channel must re-bake when an
  // intensity changes — masked off while no element
  // weights itself by light, like the position deps.
  const lightIntensityDep = parseEmitterList(config.gpgpuEmitters ?? '').some((e) => e.weightFromLight)
    ? [config.gpgpuLightIntensity, config.gpgpuLight2Intensity, config.gpgpuLight3Intensity, config.gpgpuLight4Intensity].join('|')
    : '';
  // Emission sources (stage 2, E3): while a source or the
  // emission mask is live, the bake reads emission inputs
  // from across the config (the morph cloud's whole input
  // set, the media map, the steering path, the mask grid),
  // so the reseed dependency rides a config signature — the
  // attrSignature discipline. While everything is off the
  // signature is '' and the field dep list alone rules, so
  // the legacy reseed behaviour is untouched.
  const emitSignature = (resolveEmissionSourceKind(config) !== 'shape' || config.gpgpuEmitMaskEnabled)
    ? stringifyConfigSignature(config)
    : '';

  // WEBGPU-LAZY-INIT: the one WebGPU init starter, shared by
  // the seed effect (fresh bake) and the intent effect below
  // (mid-session backend switch). The completion discipline
  // is the audit 2-1 one, unchanged: a stale completion
  // destroys its own state; the current one settles the
  // backend wait, installs the state, and hands it the
  // attribute / DEM-kind bakes that may have run while the
  // init was in flight.
  const startWebgpuInit = (
    wgPos: Float32Array,
    wgVel: Float32Array,
    morphData: Float32Array | null,
    morphNormalData: Float32Array | null,
    // Called once, when this init's completion lands for
    // the current generation (success or the failure
    // settle) — never for a superseded init. The seed
    // effect passes its Canvas-recovery seed note here so
    // the note stands only after initialization completes
    // (addendum 1 §1, C08's arrival point).
    onSettled?: () => void,
  ): void => {
    const initGen = ++webgpuInitGenRef.current;
    webgpuInitInFlightRef.current = true;
    initWebGPUCompute(texSize, wgPos, wgVel, morphData, morphNormalData).then((state) => {
      if (initGen === webgpuInitGenRef.current) webgpuInitInFlightRef.current = false;
      if (initGen !== webgpuInitGenRef.current) {
        // A newer seed superseded this init while it was in
        // flight: drop the late state instead of overwriting
        // the current one (and leaking the newer one).
        if (state) destroyWebGPUCompute(state);
        return;
      }
      noteGpgpuBackendSettled(getSceneGeneration());
      onSettled?.();
      webgpuStateRef.current = state;
      // Phase 28 (9-5): hand the new state the current attribute
      // bake, if one exists — the bake effect may have run while
      // this init was in flight.
      if (state && wgAttrDataRef.current) {
        updateWebGPUAttrData(state, wgAttrDataRef.current);
      }
      // WC-KI1 wiring: hand the new state the resolved
      // DEM-kind mask, if one stands (the bake effect may
      // have run while this init was in flight).
      if (state && wgDemKindRef.current) {
        updateWebGPUDemKindData(state, wgDemKindRef.current);
      }
      webgpuPingIsARef.current = true;
      if (state) {
        const dt = new THREE.DataTexture(
          new Float32Array(texSize * texSize * 4),
          texSize,
          texSize,
          THREE.RGBAFormat,
          THREE.FloatType,
        );
        dt.needsUpdate = true;
        webgpuPosTexRef.current = dt;
      }
    }).catch((err: unknown) => {
      if (initGen !== webgpuInitGenRef.current) return;
      webgpuInitInFlightRef.current = false;
      // Init failed after the device was created: settle the
      // backend wait and stay on the WebGL path (the state
      // ref is already null) instead of an unhandled
      // rejection leaving the WebGPU path silently dead
      // until the next reseed (audit 2-1).
      console.error('[gpgpu] WebGPU compute init failed; continuing on the WebGL path.', err);
      noteGpgpuBackendSettled(getSceneGeneration());
      onSettled?.();
    });
  };

  useEffect(() => {
    if (rtRef.current) {
      rtRef.current.posA.dispose();
      rtRef.current.posB.dispose();
      rtRef.current.velA.dispose();
      rtRef.current.velB.dispose();
    }
    prevPosRTRef.current?.dispose();
    initPosTexRef.current?.dispose();
    vellumRestTexRef.current?.dispose();
    vellumRestTexRef.current = null;

    const posA = makeRT(texSize);
    const posB = makeRT(texSize);
    const velA = makeRT(texSize);
    const velB = makeRT(texSize);
    const prevPos = makeRT(texSize);
    rtRef.current = { posA, posB, velA, velB };
    prevPosRTRef.current = prevPos;
    pingIsA.current = true;

    // Vellum (Phase AR): while the constraint solver is enabled
    // the pool seeds from the structured grid bake instead of the
    // emit-shape scatter — texel adjacency has to BE the cloth
    // topology from frame 0. The bake doubles as the static rest
    // texture the projection / state passes read. Disabled, the
    // legacy initial data runs verbatim and no rest texture is
    // built (the passes never see one).
    const vellumOn = !!config.gpgpuVellumEnabled;
    // Emission sources (stage 2, E3): the bake-side emission
    // inputs, built synchronously like the morph bake (pure
    // functions of the config). The morph cloud reuses the
    // shared bake builder with morph forced on — the same
    // pure function the morph effect publishes from, so the
    // bake cloud and the respawn cloud cannot drift apart.
    // The bitmap cloud frames with the morph media framing.
    const emitKind = resolveEmissionSourceKind(config);
    const emitBitmap = emitKind === 'bitmap' ? resolveBitmapEmission(config) : null;
    const emitStack = emitKind === 'stack' ? buildStackEmissionCloud(config, texSize * texSize) : null;
    const emitPlacement = emitKind === 'placement' ? buildPlacementEmissionCloud(config, texSize * texSize) : null;
    const emitCloudData = emitKind === 'morph'
      ? buildMorphBakeData({ ...config, gpgpuMorphEnabled: true }, texSize)?.data ?? null
      : emitBitmap
        ? buildBitmapEmissionCloud({
          map: config.layer2MediaLumaMap,
          width: config.layer2MediaMapWidth,
          height: config.layer2MediaMapHeight,
          threshold: emitBitmap.threshold,
          depth: emitBitmap.depth,
          invert: emitBitmap.invert,
          count: texSize * texSize,
          seed: config.gpgpuSeed,
          worldScale: config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48,
        })
        : emitStack
          ? emitStack.cloud
          : emitPlacement
            ? emitPlacement.cloud
            : null;
    const emitPathData = resolveEmissionPath(config);
    const emitMaskPredicate = buildEmissionMaskPredicate(config);
    // Module stack (unit MODULE-STACK): while a stack is
    // authored it is the composition — a stage whose module
    // is unlisted or disabled resolves off at this assembly,
    // whatever its own keys say. No stack = every stage on.
    const moduleStack = resolveModuleStack(config.gpgpuModuleStack ?? '');
    const stageOn = (id: ModuleStackId) => moduleStageEnabled(moduleStack, id);
    // Emitter source references (EMIT-REF): the resolved
    // list is built once here and shared by the bake's
    // emitterList input and the per-element source clouds
    // (sampled once at this bake step from the referenced
    // assets; unresolvable references fall back to the
    // element's shape and are listed in the builder's
    // issues). Null while no element is authored.
    const emitListResolution = emitterListActive(config) ? resolveEmitterList(config) : null;
    const emitSourceClouds = emitListResolution
      ? buildEmitterSourceClouds(config, emitListResolution, {
          objText: config.gpgpuMorphObjSource,
          curveData: config.gpgpuCurveAssets,
          shapeGraphData: config.gpgpuShapeGraphAssets,
          trailCache: getHeldStateCache()?.cache ?? null,
          lumaMap: {
            data: config.layer2MediaLumaMap,
            width: config.layer2MediaMapWidth,
            height: config.layer2MediaMapHeight,
          },
        }, {
          count: texSize * texSize,
          seed: config.gpgpuSeed,
          bounceRadius: config.gpgpuBounceRadius,
          bitmap: resolveBitmapEmission(config),
          bitmapWorldScale: config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48,
        }).clouds
      : null;
    // CLOTH-GPU: while the mesh topology supply stands, the
    // bake IS the mesh (vertex order, dormant texels pinned
    // at vertex 0) and doubles as the rest texture below,
    // exactly like the grid bake. The supply is a pure
    // function of (config, texSize) — the scene builds the
    // same supply for its pass textures, so the two cannot
    // drift apart.
    // UNIFICATION stage 2: while a solver profile stands,
    // a table family the profile does not bundle does not
    // bake either — the bake falls back to the grid form,
    // matching the scene's execution gate. The gate applies
    // to the mesh supply and the tet supply alike.
    const profileFamilies = resolveProfileFamilies(config.gpgpuSolverProfile);
    const vellumMeshSupply = vellumOn && (!profileFamilies || profileFamilies.has('vellum-mesh'))
      ? buildVellumMeshGpuSupply(config, texSize)
      : null;
    // CONSTITUTIVE stage 2: while the tet supply stands the
    // bake IS the tet grid block (the explicit tet toggle
    // takes precedence over the mesh supply — the two
    // topologies cannot share one bake).
    const vellumTetSupply = vellumOn && (!profileFamilies || profileFamilies.has('vellum-tet'))
      ? buildVellumTetGpuSupply(config, texSize)
      : null;
    const { posData, velData } = vellumOn
      ? vellumTetSupply
        ? { posData: vellumTetSupply.posData, velData: vellumTetSupply.velData }
        : vellumMeshSupply
        ? { posData: vellumMeshSupply.posData, velData: vellumMeshSupply.velData }
        : buildVellumBakeData(texSize, config.gpgpuVellumMode, config.gpgpuBounceRadius, config.gpgpuSeed, config.gpgpuAgeMax, config.gpgpuVellumStripRows ?? 4)
      : buildGpgpuInitialData(
        texSize,
        config.gpgpuBounceRadius,
        config.gpgpuEmitShape,
        config.gpgpuSeed,
        config.gpgpuAgeMax,
        // Replica age phase (Phase M): only while the morph replica
        // grammar is actually in play; otherwise null = legacy data.
        config.gpgpuMorphEnabled && config.gpgpuMorphReplicaCount > 1 && config.gpgpuMorphReplicaAgeStep > 0
          ? { count: config.gpgpuMorphReplicaCount, step: config.gpgpuMorphReplicaAgeStep }
          : null,
        // Light emitter (Phase T): the light position is an emitter
        // input only for the 'light' shape; every other shape ignores
        // it, so their seeded arrays stay byte-identical.
        // Emitter transform (stage 2, E0): the same transform the
        // respawn applies, resolved from the emitter keys; while
        // identity (and not the light shape) the options stay null
        // and the seeded arrays are the legacy ones byte for byte.
        config.gpgpuEmitShape === 'light' || emitterTransformActive(config) || emitterVelocityDirectedActive(config)
          || (stageOn('source') && (emitCloudData !== null || emitPathData !== null || emitMaskPredicate !== null))
          || (stageOn('distribution') && distributionActive(config))
          || (stageOn('deform') && deformVariantActive(config)) || (stageOn('emitter-list') && emitterListActive(config)) || (stageOn('crowd') && crowdPopulateActive(config)) || secondaryEmissionActive(config)
          ? {
              lightPos: emitLightPos,
              transform: stageOn('transform') && emitterTransformActive(config) ? resolveEmitterTransform(config) : null,
              // Directed initial velocity (stage 2, E2): the
              // bake consumes the same base direction the
              // velocity pass is handed, so the frame-0
              // velocities and the activation-frame velocities
              // are one law.
              initialVelocity: emitterVelocityDirectedActive(config)
                ? {
                    dir: resolveEmitterBaseDirection(config),
                    speed: clampEmitterVelSpeed(config.gpgpuEmitterVelSpeed ?? 2),
                    spread: clampEmitterVelSpread(config.gpgpuEmitterVelSpread ?? 0.5),
                  }
                : null,
              // Emission sources (stage 2, E3): the resolved
              // cloud / path / mask gate for this seed. All
              // null while their features are off.
              cloud: stageOn('source') ? emitCloudData : null,
              path: stageOn('source') ? emitPathData : null,
              maskAccept: stageOn('source') ? emitMaskPredicate : null,
              // Distribution layer (stage 2, B5): the resolved
              // operators over the shape law (null while off).
              distribution: stageOn('distribution') && distributionActive(config) ? resolveDistributionOps(config) : null,
              // Deform stack (Layer 1 WP8, phases A + D): the
              // resolved operators over the final placed
              // point (null while the key is empty).
              deform: stageOn('deform') && deformVariantActive(config) ? resolveConfigDeformOps(config) : null,
              // Emitter list (Layer 1 WP4): the resolved list
              // the respawn variant already consumes, so the
              // frame-0 placement follows the same list law
              // (null while no element is authored — the legacy
              // single-emitter bake, bit-identical).
              emitterList: stageOn('emitter-list') && emitListResolution ? emitListResolution.emitters : null,
              // Emitter source references (EMIT-REF): the
              // per-element sample clouds aligned with the
              // list above (null entries place by shape).
              emitterSources: stageOn('emitter-list') ? emitSourceClouds : null,
              // Crowd populate (CROWD-FLOW stage 2): the
              // plan over the resolved path asset, seeded
              // with the bake's seed — the pool's first
              // spawns take their initial position and
              // velocity from it (null while the unit is
              // off or the definition is empty).
              crowdSpawns: stageOn('crowd') && crowdPopulateActive(config)
                ? planCrowdPopulate(config, resolvePathAsset(config).paths, config.gpgpuSeed)
                : null,
              // Secondary emission (unit SECONDARY-EMISSION):
              // the resolved grammar the bake's post-pass
              // consumes (null while the document is empty).
              secondary: secondaryEmissionActive(config)
                ? resolveSecondaryEmission(config)
                : null,
            }
          : null,
      );
    if (vellumOn) {
      const restTex = new THREE.DataTexture(posData.slice(), texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      restTex.needsUpdate = true;
      vellumRestTexRef.current = restTex;
    }
    initDataRef.current = { posData, velData };
    const initTex = new THREE.DataTexture(posData.slice(), texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    initTex.needsUpdate = true;
    initPosTexRef.current = initTex;
    // Spawn order (Phase AX): bake the distance-order texture
    // from the same initial positions (near-first values in R;
    // the far-first mode inverts in the shader). Built always —
    // it is one O(N) pass — but only sampled in a distance mode.
    // Birth-assignment tag (U3-6b, D2/D7): the seed texture
    // built inside the order block below (kept in this scope
    // so the copy path after the block can seed both tag
    // targets from it).
    let birthTagTex: THREE.DataTexture | null = null;
    spawnOrderTexRef.current?.dispose();
    {
      const distValues = buildSpawnDistanceValues(posData, false);
      spawnOrderMaxRef.current = spawnDistanceMaxValue(posData);
      const orderData = new Float32Array(texSize * texSize * 4);
      // Item 5(b) fix: the G channel carries the twin's
      // per-index emitter assignment (emitterAssignmentValues
      // in lib/gpgpuEmitterList.ts; -1 while no list stands),
      // so the GPU passes read the assignment as data
      // instead of re-evaluating the float32 hash.
      const assignValues = emitterAssignmentValues(
        emitListResolution ? emitListResolution.emitters : null,
        distValues.length,
        texSize,
      );
      for (let i = 0; i < distValues.length; i++) {
        orderData[i * 4] = distValues[i];
        orderData[i * 4 + 1] = assignValues[i];
      }
      const orderTex = new THREE.DataTexture(orderData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      orderTex.needsUpdate = true;
      spawnOrderTexRef.current = orderTex;
      // Birth tag seed (U3-6b): R = the assignment values
      // above (the order texture's G channel), other channels
      // 0. The ping-pong targets stand at the main pool's
      // size; the copy path below seeds both of them.
      const birthTagData = new Float32Array(texSize * texSize * 4);
      for (let i = 0; i < assignValues.length; i++) {
        birthTagData[i * 4] = assignValues[i];
      }
      birthTagTex = new THREE.DataTexture(birthTagData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      birthTagTex.needsUpdate = true;
      if (birthTagRtRef.current) {
        birthTagRtRef.current.tagA.dispose();
        birthTagRtRef.current.tagB.dispose();
      }
      birthTagRtRef.current = { tagA: makeRT(texSize), tagB: makeRT(texSize) };
      birthTagPingIsA.current = true;
    }
    // EMIT-REF stage 2: publish the per-element reference
    // clouds combined into one pool-sized texture for the
    // respawn (the bake's per-particle resolution as data).
    // Rebuilt with every bake like the order texture above;
    // null while no element carries a cloud.
    emitRefCloudTexRef.current?.dispose();
    emitRefCloudTexRef.current = null;
    if (emitSourceClouds && emitListResolution) {
      const combinedRefCloud = combineEmitterSourceClouds(emitListResolution, emitSourceClouds, texSize);
      if (combinedRefCloud) {
        const refCloudTex = new THREE.DataTexture(combinedRefCloud, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
        refCloudTex.needsUpdate = true;
        emitRefCloudTexRef.current = refCloudTex;
      }
    }

    const copyScene = new THREE.Scene();
    const copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const copyGeo = new THREE.PlaneGeometry(2, 2);
    const posTex = new THREE.DataTexture(posData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    const velTex = new THREE.DataTexture(velData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    posTex.needsUpdate = true;
    velTex.needsUpdate = true;
    const copyMat = new THREE.MeshBasicMaterial({ map: posTex });
    // Data copy must be an exact passthrough (2026-11-16, age-scatter
    // follow-up): with normal alpha blending the .w channel (particle
    // age, scattered in [0, ageMax)) is used as the blend factor, which
    // clamps/distorts it and re-synchronised the pool's ages. The old
    // constant age of 1 made blending an accidental identity, hiding
    // this. NoBlending copies all four channels verbatim.
    copyMat.blending = THREE.NoBlending;
    const copyMesh = new THREE.Mesh(copyGeo, copyMat);
    copyScene.add(copyMesh);
    gl.setRenderTarget(posA);
    gl.render(copyScene, copyCam);
    gl.setRenderTarget(prevPos);
    gl.render(copyScene, copyCam);
    copyMat.map = velTex;
    copyMat.needsUpdate = true;
    gl.setRenderTarget(velA);
    gl.render(copyScene, copyCam);
    gl.setRenderTarget(null);
    // Birth tag seed (U3-6b): both ping-pong targets take
    // the same seed through the same copy path, so the first
    // per-frame tag update reads a fully seeded previous tag
    // whichever side the ping-pong starts on.
    if (birthTagTex && birthTagRtRef.current) {
      copyMat.map = birthTagTex;
      copyMat.needsUpdate = true;
      gl.setRenderTarget(birthTagRtRef.current.tagA);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(birthTagRtRef.current.tagB);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(null);
    }
    posTex.dispose();
    velTex.dispose();
    birthTagTex?.dispose();
    copyMat.dispose();
    copyGeo.dispose();

    sortRTARef.current?.dispose();
    sortRTBRef.current?.dispose();
    sortRTARef.current = makeRT(texSize);
    sortRTBRef.current = makeRT(texSize);

    // Aux event pool (B3): fixed 128x128 ping-pong pair, initialised
    // to the inactive state (age 10 >= life 0) with the same
    // DataTexture copy path as the main pool. The passes only run
    // while gpgpuAuxMode is not 'none', so an unused pool costs just
    // the four small targets.
    if (auxRtRef.current) {
      auxRtRef.current.posA.dispose();
      auxRtRef.current.posB.dispose();
      auxRtRef.current.velA.dispose();
      auxRtRef.current.velB.dispose();
    }
    const auxPosA = makeRT(AUX_TEX_SIZE);
    const auxPosB = makeRT(AUX_TEX_SIZE);
    const auxVelA = makeRT(AUX_TEX_SIZE);
    const auxVelB = makeRT(AUX_TEX_SIZE);
    auxRtRef.current = { posA: auxPosA, posB: auxPosB, velA: auxVelA, velB: auxVelB };
    auxPingIsA.current = true;
    {
      const auxCount = AUX_TEX_SIZE * AUX_TEX_SIZE;
      const auxPosData = new Float32Array(auxCount * 4);
      const auxVelData = new Float32Array(auxCount * 4);
      for (let i = 0; i < auxCount; i++) {
        auxPosData[i * 4 + 3] = 10; // age: starts past any life → inactive
        auxVelData[i * 4 + 3] = 0; // life: 0 → inactive
      }
      const auxPosTex = new THREE.DataTexture(auxPosData, AUX_TEX_SIZE, AUX_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
      const auxVelTex = new THREE.DataTexture(auxVelData, AUX_TEX_SIZE, AUX_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
      auxPosTex.needsUpdate = true;
      auxVelTex.needsUpdate = true;
      const auxCopyMat = new THREE.MeshBasicMaterial({ map: auxPosTex });
      // FIX13 (stage-4 gate fix round 8): NoBlending, like
      // every other initialisation copy in this file. With
      // the default blending the material counts as OPAQUE
      // and three.js forces the output alpha to 1.0, which
      // rewrote the (age 10, life 0) inactive sentinel into
      // (age 1, life 1) across the whole pool — the [1, 1]
      // texels and the saturated life-assignment diag counts
      // measured in gate phases 5-8 (see
      // STAGE4_FIX13_RCP_MOD_RECORD). NoBlending copies all
      // four channels verbatim.
      auxCopyMat.blending = THREE.NoBlending;
      const auxCopyMesh = new THREE.Mesh(copyGeo, auxCopyMat);
      copyScene.add(auxCopyMesh);
      gl.setRenderTarget(auxPosA);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(auxPosB);
      gl.render(copyScene, copyCam);
      auxCopyMat.map = auxVelTex;
      auxCopyMat.needsUpdate = true;
      gl.setRenderTarget(auxVelA);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(auxVelB);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(null);
      copyScene.remove(auxCopyMesh);
      auxCopyMat.dispose();
      auxPosTex.dispose();
      auxVelTex.dispose();
    }

    // Whitewater pool (Phase BC): fixed 64x64 ping-pong pair,
    // initialised to the inactive state (age 10 >= life 0) with
    // the same DataTexture copy path as the aux pool. The passes
    // only run while the whitewater key is on, so an unused pool
    // costs just the four small targets.
    if (wwRtRef.current) {
      wwRtRef.current.posA.dispose();
      wwRtRef.current.posB.dispose();
      wwRtRef.current.velA.dispose();
      wwRtRef.current.velB.dispose();
    }
    const wwPosA = makeRT(WW_TEX_SIZE);
    const wwPosB = makeRT(WW_TEX_SIZE);
    const wwVelA = makeRT(WW_TEX_SIZE);
    const wwVelB = makeRT(WW_TEX_SIZE);
    wwRtRef.current = { posA: wwPosA, posB: wwPosB, velA: wwVelA, velB: wwVelB };
    wwPingIsA.current = true;
    {
      const wwCount = WW_TEX_SIZE * WW_TEX_SIZE;
      const wwPosData = new Float32Array(wwCount * 4);
      const wwVelData = new Float32Array(wwCount * 4);
      for (let i = 0; i < wwCount; i++) {
        wwPosData[i * 4 + 3] = 10; // age: starts past any life → inactive
        wwVelData[i * 4 + 3] = 0; // life: 0 → inactive
      }
      const wwPosTex = new THREE.DataTexture(wwPosData, WW_TEX_SIZE, WW_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
      const wwVelTex = new THREE.DataTexture(wwVelData, WW_TEX_SIZE, WW_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
      wwPosTex.needsUpdate = true;
      wwVelTex.needsUpdate = true;
      const wwCopyMat = new THREE.MeshBasicMaterial({ map: wwPosTex });
      // FIX13: NoBlending for the same reason as auxCopyMat
      // above — this pool's (age 10, life 0) sentinel went
      // through the same OPAQUE alpha rewrite.
      wwCopyMat.blending = THREE.NoBlending;
      const wwCopyMesh = new THREE.Mesh(copyGeo, wwCopyMat);
      copyScene.add(wwCopyMesh);
      gl.setRenderTarget(wwPosA);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(wwPosB);
      gl.render(copyScene, copyCam);
      wwCopyMat.map = wwVelTex;
      wwCopyMat.needsUpdate = true;
      gl.setRenderTarget(wwVelA);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(wwVelB);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(null);
      copyScene.remove(wwCopyMesh);
      wwCopyMat.dispose();
      wwPosTex.dispose();
      wwVelTex.dispose();
    }

    // Whitewater separation pools (#465): the splash and mist
    // pools — the same fixed 64x64 ping-pong shape and the
    // same inactive seeding as the foam pool above, factored
    // into a helper so the two pools cannot drift apart. Their
    // passes run only while the separation key is on in 3D
    // mode, so unused pools cost just the small targets.
    const makeSeededWwPool = () => {
      const posA = makeRT(WW_TEX_SIZE);
      const posB = makeRT(WW_TEX_SIZE);
      const velA = makeRT(WW_TEX_SIZE);
      const velB = makeRT(WW_TEX_SIZE);
      const count = WW_TEX_SIZE * WW_TEX_SIZE;
      const posData = new Float32Array(count * 4);
      const velData = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        posData[i * 4 + 3] = 10; // age: starts past any life → inactive
        velData[i * 4 + 3] = 0; // life: 0 → inactive
      }
      const posTex = new THREE.DataTexture(posData, WW_TEX_SIZE, WW_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
      const velTex = new THREE.DataTexture(velData, WW_TEX_SIZE, WW_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
      posTex.needsUpdate = true;
      velTex.needsUpdate = true;
      const copyMat = new THREE.MeshBasicMaterial({ map: posTex });
      // NoBlending for the same FIX13 reason as the foam pool.
      copyMat.blending = THREE.NoBlending;
      const copyMesh = new THREE.Mesh(copyGeo, copyMat);
      copyScene.add(copyMesh);
      gl.setRenderTarget(posA);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(posB);
      gl.render(copyScene, copyCam);
      copyMat.map = velTex;
      copyMat.needsUpdate = true;
      gl.setRenderTarget(velA);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(velB);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(null);
      copyScene.remove(copyMesh);
      copyMat.dispose();
      posTex.dispose();
      velTex.dispose();
      return { posA, posB, velA, velB };
    };
    if (wwSplashRtRef.current) {
      wwSplashRtRef.current.posA.dispose();
      wwSplashRtRef.current.posB.dispose();
      wwSplashRtRef.current.velA.dispose();
      wwSplashRtRef.current.velB.dispose();
    }
    wwSplashRtRef.current = makeSeededWwPool();
    wwSplashPingIsA.current = true;
    if (wwMistRtRef.current) {
      wwMistRtRef.current.posA.dispose();
      wwMistRtRef.current.posB.dispose();
      wwMistRtRef.current.velA.dispose();
      wwMistRtRef.current.velB.dispose();
    }
    wwMistRtRef.current = makeSeededWwPool();
    wwMistPingIsA.current = true;
    // Whitewater groups pools (U4-5): the bubble and spray
    // pools — the same helper, the same seeding. Their passes
    // run only while the groups key is on in 3D mode.
    if (wwBubbleRtRef.current) {
      wwBubbleRtRef.current.posA.dispose();
      wwBubbleRtRef.current.posB.dispose();
      wwBubbleRtRef.current.velA.dispose();
      wwBubbleRtRef.current.velB.dispose();
    }
    wwBubbleRtRef.current = makeSeededWwPool();
    wwBubblePingIsA.current = true;
    if (wwSprayRtRef.current) {
      wwSprayRtRef.current.posA.dispose();
      wwSprayRtRef.current.posB.dispose();
      wwSprayRtRef.current.velA.dispose();
      wwSprayRtRef.current.velB.dispose();
    }
    wwSprayRtRef.current = makeSeededWwPool();
    wwSprayPingIsA.current = true;

    fluidRTARef.current?.dispose();
    fluidRTBRef.current?.dispose();
    fluidRTARef.current = makeFluidRT(FLUID_SIZE);
    fluidRTBRef.current = makeFluidRT(FLUID_SIZE);
    fluidPingIsA.current = true;
    flipTransferRTRef.current?.dispose();
    flipPressureRTRef.current?.dispose();
    flipTransferRTRef.current = makeGridRT(FLUID_SIZE);
    flipPressureRTRef.current = makeGridRT(FLUID_SIZE);

    // CAND43-PREMISE-ACCOUNTING (M1): declare this effect's state
    // allocations. Keyed by role — this effect disposes and
    // recreates the same roles on every texSize / config change,
    // and re-registration replaces the previous entries while
    // this effect lives. The cleanup below unregisters every
    // role all the same: replacement alone would leave the
    // entries standing as ghosts once the effect unmounts for
    // good (FIX-SEED-CLEANUP-UNREGISTER).
    registerGpuState('main:posA', 'position', renderTargetBytes(posA));
    registerGpuState('main:posB', 'position', renderTargetBytes(posB));
    registerGpuState('main:velA', 'velocity', renderTargetBytes(velA));
    registerGpuState('main:velB', 'velocity', renderTargetBytes(velB));
    registerGpuState('main:prevPos', 'position', renderTargetBytes(prevPos));
    // Standing particle-sized assets (U4-3a2). The restore path
    // swaps the initial-position texture for one of the same
    // size, so its entry stays true without a re-registration.
    if (birthTagRtRef.current) {
      registerGpuState('birthTag:a', 'solver-state', renderTargetBytes(birthTagRtRef.current.tagA));
      registerGpuState('birthTag:b', 'solver-state', renderTargetBytes(birthTagRtRef.current.tagB));
    }
    if (initPosTexRef.current) registerGpuState('seed:initPos', 'static-input', textureBytes(initPosTexRef.current));
    if (spawnOrderTexRef.current) registerGpuState('seed:spawnOrder', 'static-input', textureBytes(spawnOrderTexRef.current));
    if (sortRTARef.current) registerGpuState('sort:a', 'sort', renderTargetBytes(sortRTARef.current));
    if (sortRTBRef.current) registerGpuState('sort:b', 'sort', renderTargetBytes(sortRTBRef.current));
    registerGpuState('aux:posA', 'position', renderTargetBytes(auxPosA));
    registerGpuState('aux:posB', 'position', renderTargetBytes(auxPosB));
    registerGpuState('aux:velA', 'velocity', renderTargetBytes(auxVelA));
    registerGpuState('aux:velB', 'velocity', renderTargetBytes(auxVelB));
    registerGpuState('ww:posA', 'position', renderTargetBytes(wwPosA));
    registerGpuState('ww:posB', 'position', renderTargetBytes(wwPosB));
    registerGpuState('ww:velA', 'velocity', renderTargetBytes(wwVelA));
    registerGpuState('ww:velB', 'velocity', renderTargetBytes(wwVelB));
    if (wwSplashRtRef.current) {
      registerGpuState('wws:posA', 'position', renderTargetBytes(wwSplashRtRef.current.posA));
      registerGpuState('wws:posB', 'position', renderTargetBytes(wwSplashRtRef.current.posB));
      registerGpuState('wws:velA', 'velocity', renderTargetBytes(wwSplashRtRef.current.velA));
      registerGpuState('wws:velB', 'velocity', renderTargetBytes(wwSplashRtRef.current.velB));
    }
    if (wwMistRtRef.current) {
      registerGpuState('wwm:posA', 'position', renderTargetBytes(wwMistRtRef.current.posA));
      registerGpuState('wwm:posB', 'position', renderTargetBytes(wwMistRtRef.current.posB));
      registerGpuState('wwm:velA', 'velocity', renderTargetBytes(wwMistRtRef.current.velA));
      registerGpuState('wwm:velB', 'velocity', renderTargetBytes(wwMistRtRef.current.velB));
    }
    if (wwBubbleRtRef.current) {
      registerGpuState('wwb:posA', 'position', renderTargetBytes(wwBubbleRtRef.current.posA));
      registerGpuState('wwb:posB', 'position', renderTargetBytes(wwBubbleRtRef.current.posB));
      registerGpuState('wwb:velA', 'velocity', renderTargetBytes(wwBubbleRtRef.current.velA));
      registerGpuState('wwb:velB', 'velocity', renderTargetBytes(wwBubbleRtRef.current.velB));
    }
    if (wwSprayRtRef.current) {
      registerGpuState('wwr:posA', 'position', renderTargetBytes(wwSprayRtRef.current.posA));
      registerGpuState('wwr:posB', 'position', renderTargetBytes(wwSprayRtRef.current.posB));
      registerGpuState('wwr:velA', 'velocity', renderTargetBytes(wwSprayRtRef.current.velA));
      registerGpuState('wwr:velB', 'velocity', renderTargetBytes(wwSprayRtRef.current.velB));
    }
    if (fluidRTARef.current) registerGpuState('fluid:a', 'field', renderTargetBytes(fluidRTARef.current));
    if (fluidRTBRef.current) registerGpuState('fluid:b', 'field', renderTargetBytes(fluidRTBRef.current));
    if (flipTransferRTRef.current) registerGpuState('flip:transfer', 'grid', renderTargetBytes(flipTransferRTRef.current));
    if (flipPressureRTRef.current) registerGpuState('flip:pressure', 'grid', renderTargetBytes(flipPressureRTRef.current));

    const fluidInitData = new Float32Array(FLUID_SIZE * FLUID_SIZE * 4);
    for (let fi = 0; fi < FLUID_SIZE * FLUID_SIZE; fi++) {
      const fu = (fi % FLUID_SIZE) / FLUID_SIZE - 0.5;
      const fv = Math.floor(fi / FLUID_SIZE) / FLUID_SIZE - 0.5;
      const fr = Math.sqrt(fu * fu + fv * fv) + 0.001;
      fluidInitData[fi * 4 + 0] = -fv / (fr * fr + 0.1) * 0.08;
      fluidInitData[fi * 4 + 1] = fu / (fr * fr + 0.1) * 0.08;
      fluidInitData[fi * 4 + 2] = 0;
      fluidInitData[fi * 4 + 3] = 1;
    }
    const fluidInitTex = new THREE.DataTexture(fluidInitData, FLUID_SIZE, FLUID_SIZE, THREE.RGBAFormat, THREE.FloatType);
    fluidInitTex.needsUpdate = true;
    const fluidCopyMat = new THREE.MeshBasicMaterial({ map: fluidInitTex });
    // FIX13: NoBlending like the other initialisation
    // copies. The fluid init data's w lane is uniformly 1,
    // so the OPAQUE alpha rewrite changed nothing here;
    // this makes the copy verbatim by construction.
    fluidCopyMat.blending = THREE.NoBlending;
    const fluidCopyMesh = new THREE.Mesh(copyGeo, fluidCopyMat);
    copyScene.add(fluidCopyMesh);
    gl.setRenderTarget(fluidRTARef.current);
    gl.render(copyScene, copyCam);
    gl.setRenderTarget(fluidRTBRef.current);
    gl.render(copyScene, copyCam);
    gl.setRenderTarget(null);
    copyScene.remove(fluidCopyMesh);
    fluidCopyMat.dispose();
    fluidInitTex.dispose();

    if (webgpuStateRef.current) {
      destroyWebGPUCompute(webgpuStateRef.current);
      webgpuStateRef.current = null;
    }
    webgpuPosTexRef.current?.dispose();
    webgpuPosTexRef.current = null;

    // WEBGPU-LAZY-INIT: initialization is gated on stage 1
    // alone (the config's selection intent + API presence;
    // see resolveWebgpuInitGate in lib/gpgpuExecutionFoundation.ts).
    // A seed that does not select the WebGPU path creates no
    // device, compiles no pipelines and uploads no pool
    // buffers — but it must still settle the backend wait, or
    // the deterministic renderer waits forever. A seed that
    // does select it initializes exactly as before.
    // Canvas-remount recovery (FIX-GS16-RECOVERY-U2-REBUILD):
    // the seed effect's run is one of C08's three parts, and
    // the seed mark stands only after initialization
    // completes (addendum 1 §1: C08 is taken at capacity /
    // format / link / initialization completion, not at the
    // allocation request). On the WebGPU path the init is
    // async, so the note is deferred to that init's
    // completion (the startWebgpuInit callback below); on
    // the WebGL path the seed body is the initialization
    // and it has fully run by the tail note further down.
    let seedNoteDeferred = false;
    if (resolveWebgpuInitGate(config, detectWebgpuEnvironmentSupported()).shouldInitialize) {
      const wgPos = posData.slice() as Float32Array;
      const wgVel = velData.slice() as Float32Array;
      // Phase R: the WebGPU velocity pass gets the same baked morph
      // cloud as the WebGL texture path (null when morph is disabled).
      const wgMorph = buildMorphBakeData(config, texSize);
      // Phase X3: the companion normal cloud travels with the target
      // cloud so the WGSL velocity pass can run the OBJ normal kick.
      seedNoteDeferred = true;
      startWebgpuInit(wgPos, wgVel, wgMorph ? wgMorph.data : null, wgMorph ? wgMorph.normalData : null, () => {
        if (canvasRecoveryMain) noteCanvasRecoverySeed(canvasRecoveryGen);
        // Same-context resume judgment (#530): on the
        // WebGPU-deferred seed the targets stand only at
        // this completion — the same point the seed note
        // uses — so the judgment runs here, not at the
        // body's tail.
        runPendingSameContextResume();
      });
    } else {
      noteGpgpuBackendSettled(getSceneGeneration());
    }

    // The recovery layer only counts the note while the
    // captured generation is the one being rebuilt.
    if (!seedNoteDeferred && canvasRecoveryMain) noteCanvasRecoverySeed(canvasRecoveryGen);

    // Same-context resume judgment (#530): the re-seed has
    // rebuilt the targets from the bake; if this run is the
    // recovery re-seed a same-context restore armed, the
    // judgment decides what the scene resumes from and
    // publishes it (lib/webglContextResume.ts). The
    // WebGPU-deferred seed runs it from its init completion
    // above instead — its targets do not stand until then.
    if (!seedNoteDeferred) runPendingSameContextResume();

    return () => {
      // Any init still in flight is now stale; its late
      // completion destroys its own state (audit 2-1). The
      // in-flight flag comes down here too: the stale
      // completion lowers it only on a generation match, so
      // when the next seed run is gate-closed (WebGL) and
      // starts no new init, nobody else would lower it —
      // and the intent effect would stay blocked after a
      // later live switch to WebGPU (WEBGPU-LAZY-INIT
      // pre-landing fix). A newer init started after this
      // cleanup raises the flag again for its own flight.
      webgpuInitGenRef.current++;
      webgpuInitInFlightRef.current = false;
      rtRef.current?.posA.dispose();
      rtRef.current?.posB.dispose();
      rtRef.current?.velA.dispose();
      rtRef.current?.velB.dispose();
      rtRef.current = null;
      // FIX-SEED-CLEANUP-UNREGISTER: drop this seed's M1
      // accounting entries alongside the targets they name.
      // This cleanup also runs before a re-seed: roles that
      // are registered again then replace their entries, and
      // six of the nineteen roles are registered only while
      // their targets exist — unregistering an id that was
      // never registered is a no-op in the registry, so
      // dropping every role here is safe either way; on the
      // final unmount it keeps the registry from holding
      // ghost entries for state that no longer exists.
      unregisterGpuState('main:posA');
      unregisterGpuState('main:posB');
      unregisterGpuState('main:velA');
      unregisterGpuState('main:velB');
      prevPosRTRef.current?.dispose();
      prevPosRTRef.current = null;
      unregisterGpuState('main:prevPos');
      initPosTexRef.current?.dispose();
      initPosTexRef.current = null;
      spawnOrderTexRef.current?.dispose();
      spawnOrderTexRef.current = null;
      unregisterGpuState('seed:initPos');
      unregisterGpuState('seed:spawnOrder');
      spawnOrderMaxRef.current = 0;
      // S2-4: the emit-ref cloud texture is disposed on
      // bake rebuilds but was missing from this cleanup,
      // so it leaked whenever the effect tore down.
      emitRefCloudTexRef.current?.dispose();
      emitRefCloudTexRef.current = null;
      vellumRestTexRef.current?.dispose();
      vellumRestTexRef.current = null;
      sortRTARef.current?.dispose();
      sortRTARef.current = null;
      sortRTBRef.current?.dispose();
      sortRTBRef.current = null;
      unregisterGpuState('sort:a');
      unregisterGpuState('sort:b');
      auxRtRef.current?.posA.dispose();
      auxRtRef.current?.posB.dispose();
      auxRtRef.current?.velA.dispose();
      auxRtRef.current?.velB.dispose();
      auxRtRef.current = null;
      birthTagRtRef.current?.tagA.dispose();
      birthTagRtRef.current?.tagB.dispose();
      birthTagRtRef.current = null;
      unregisterGpuState('birthTag:a');
      unregisterGpuState('birthTag:b');
      unregisterGpuState('aux:posA');
      unregisterGpuState('aux:posB');
      unregisterGpuState('aux:velA');
      unregisterGpuState('aux:velB');
      wwRtRef.current?.posA.dispose();
      wwRtRef.current?.posB.dispose();
      wwRtRef.current?.velA.dispose();
      wwRtRef.current?.velB.dispose();
      wwRtRef.current = null;
      unregisterGpuState('ww:posA');
      unregisterGpuState('ww:posB');
      unregisterGpuState('ww:velA');
      unregisterGpuState('ww:velB');
      wwSplashRtRef.current?.posA.dispose();
      wwSplashRtRef.current?.posB.dispose();
      wwSplashRtRef.current?.velA.dispose();
      wwSplashRtRef.current?.velB.dispose();
      wwSplashRtRef.current = null;
      unregisterGpuState('wws:posA');
      unregisterGpuState('wws:posB');
      unregisterGpuState('wws:velA');
      unregisterGpuState('wws:velB');
      wwMistRtRef.current?.posA.dispose();
      wwMistRtRef.current?.posB.dispose();
      wwMistRtRef.current?.velA.dispose();
      wwMistRtRef.current?.velB.dispose();
      wwMistRtRef.current = null;
      unregisterGpuState('wwm:posA');
      unregisterGpuState('wwm:posB');
      unregisterGpuState('wwm:velA');
      unregisterGpuState('wwm:velB');
      wwBubbleRtRef.current?.posA.dispose();
      wwBubbleRtRef.current?.posB.dispose();
      wwBubbleRtRef.current?.velA.dispose();
      wwBubbleRtRef.current?.velB.dispose();
      wwBubbleRtRef.current = null;
      unregisterGpuState('wwb:posA');
      unregisterGpuState('wwb:posB');
      unregisterGpuState('wwb:velA');
      unregisterGpuState('wwb:velB');
      wwSprayRtRef.current?.posA.dispose();
      wwSprayRtRef.current?.posB.dispose();
      wwSprayRtRef.current?.velA.dispose();
      wwSprayRtRef.current?.velB.dispose();
      wwSprayRtRef.current = null;
      unregisterGpuState('wwr:posA');
      unregisterGpuState('wwr:posB');
      unregisterGpuState('wwr:velA');
      unregisterGpuState('wwr:velB');
      fluidRTARef.current?.dispose();
      fluidRTARef.current = null;
      fluidRTBRef.current?.dispose();
      fluidRTBRef.current = null;
      unregisterGpuState('fluid:a');
      unregisterGpuState('fluid:b');
      flipTransferRTRef.current?.dispose();
      flipTransferRTRef.current = null;
      flipPressureRTRef.current?.dispose();
      flipPressureRTRef.current = null;
      unregisterGpuState('flip:transfer');
      unregisterGpuState('flip:pressure');
      if (webgpuStateRef.current) {
        destroyWebGPUCompute(webgpuStateRef.current);
        webgpuStateRef.current = null;
      }
      webgpuPosTexRef.current?.dispose();
      webgpuPosTexRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Field-level deps are intentional: the body passes the whole config to the bake function, but the re-seed conditions are limited to the listed bake inputs (depending on the whole config would re-seed the pool on every settings change)
  }, [texSize, gl, config.gpgpuEmitShape, config.gpgpuBounceRadius, config.gpgpuSeed, config.gpgpuAgeMax, config.gpgpuMorphEnabled, config.gpgpuMorphReplicaCount, config.gpgpuMorphReplicaAgeStep,
    // Vellum (Phase AR): toggling the solver or its shape reseeds
    // the pool from the grid bake (the "reset = re-bake" rule).
    config.gpgpuVellumEnabled, config.gpgpuVellumMode,
    // Emitter transform (stage 2, E0): the bake reads the
    // transform keys, so changing them reseeds the pool into
    // the new emitter frame.
    config.gpgpuEmitterPosX, config.gpgpuEmitterPosY, config.gpgpuEmitterPosZ,
    config.gpgpuEmitterRotX, config.gpgpuEmitterRotY, config.gpgpuEmitterRotZ,
    config.gpgpuEmitterScale,
    // Directed initial velocity (stage 2, E2): the bake reads
    // the velocity keys, so changing them reseeds the pool
    // with the new initial velocities (positions unchanged —
    // the bake consumes the same draws in both modes).
    config.gpgpuEmitterVelMode, config.gpgpuEmitterVelDirX, config.gpgpuEmitterVelDirY, config.gpgpuEmitterVelDirZ,
    config.gpgpuEmitterVelSpeed, config.gpgpuEmitterVelSpread,
    // Emission sources (stage 2, E3): the config signature
    // ('' while every E3 feature is off).
    emitSignature,
    // Distribution layer (stage 2, B5): the bake reads the
    // operator list, so changing it reseeds the pool with the
    // transformed distribution.
    config.gpgpuEmitDistribution,
    // Emitter list (Layer 1 WP4): the bake reads the authored
    // list, so changing it reseeds the pool with the list law.
    config.gpgpuEmitters,
    lightPosDepX, lightPosDepY, lightPosDepZ, lightIntensityDep,
    // GPU device-loss recovery (audit fix 2).
    gpuRecoveryNonce]);

  // WEBGPU-LAZY-INIT: the mid-session intent trigger. The
  // seed effect's dependency list deliberately excludes the
  // backend-selection keys (depending on them would reseed
  // the whole pool), so a live switch of the execution
  // preference / WebGPU toggle from WebGL to WebGPU would
  // otherwise never initialize — before the lazy gate it did
  // not need to, because the state already stood from the
  // mount-time unconditional init. When the gate opens while
  // no state stands and no init is in flight, initialize from
  // the pool's current initial arrays (the latest seed's,
  // held in initDataRef) plus a fresh morph bake of the
  // current config — the same inputs the mount-time init
  // consumed, with the attribute / DEM-kind bakes handed over
  // on completion exactly as in the seed path. Switching back
  // to WebGL deliberately does nothing: the state keeps
  // standing (routing resolves WebGL), as it did before.
  const webgpuIntentShouldInit = resolveWebgpuInitGate(
    config,
    detectWebgpuEnvironmentSupported(),
  ).shouldInitialize;
  useEffect(() => {
    if (!webgpuIntentShouldInit) return;
    if (webgpuStateRef.current || webgpuInitInFlightRef.current) return;
    const initData = initDataRef.current;
    if (!initData) return;
    const wgMorph = buildMorphBakeData(config, texSize);
    startWebgpuInit(
      initData.posData.slice() as Float32Array,
      initData.velData.slice() as Float32Array,
      wgMorph ? wgMorph.data : null,
      wgMorph ? wgMorph.normalData : null,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Intent-level dep is intentional: the trigger is the gate opening, not the individual config fields (the body reads the current config / texSize at fire time).
  }, [webgpuIntentShouldInit]);

  // GPU device-loss recovery (audit fix 2): when the health
  // store reports that the current WebGPU device was lost,
  // rebuild through the seed effect. At most 3 automatic
  // recoveries inside a minute; beyond that the notice in
  // the layout stays up and the user reloads.
  useEffect(() => {
    let lastEpoch = getGpuDeviceHealthState().epoch;
    return subscribeGpuDeviceHealth(() => {
      const health = getGpuDeviceHealthState();
      if (health.epoch === lastEpoch) return;
      lastEpoch = health.epoch;
      if (!health.webgpuLost || health.webgpuLost.epoch !== health.epoch) return;
      const now = Date.now();
      const attempts = gpuRecoveryAttemptsRef.current.filter((t) => now - t < 60000);
      if (attempts.length >= 3) return;
      attempts.push(now);
      gpuRecoveryAttemptsRef.current = attempts;
      setGpuRecoveryNonce((n) => n + 1);
    });
  }, []);

  // WebGL context loss (audit fix 2): preventDefault is what
  // allows the context to be restored at all; on restore the
  // seed rebuilds the render targets.
  //
  // Restore requests (FIX-GS16-CONTEXT-RECOVERY): audit fix 2
  // waited for the browser to restore on its own, and a
  // browser may never do that for a prevented loss — GS-16's
  // cold-start loss sat unrestored for the whole observation
  // window and the scene froze for good. The scheduler in
  // lib/webglContextRecovery.ts now asks for the restoration
  // through the WEBGL_lose_context extension, with backoff
  // and an episode budget. When the restore lands, the
  // restored handler below closes the episode and bumps the
  // recovery nonce, so the seed effect disposes and rebuilds
  // every render target and re-seeds the pool; three.js
  // re-creates its programs on first use after the restore
  // (the path GS-17 already survived on, once Chrome chose
  // to restore it).
  useEffect(() => {
    const canvas = gl.domElement;
    // The extension object is captured while the context is
    // alive: once the context is lost, getExtension is not
    // guaranteed to hand it out again, and restoreContext()
    // must be called on the object captured here.
    const loseContextExt = gl
      .getContext()
      .getExtension('WEBGL_lose_context');
    const restoreScheduler = createWebglRestoreScheduler({
      requestRestore: () => {
        // Generation discipline (FIX-GS16-RECOVERY-U2-REBUILD,
        // C12): once the recovery layer has retired this
        // generation, stop asking the browser to restore the
        // old context — the remount replaces it.
        if (canvasRecoveryMain && canvasRecoveryGen !== getCanvasRecoveryGeneration()) return;
        loseContextExt?.restoreContext();
      },
      // The fixation's deadline (FIX-GS16-RECOVERY-U1-DEADLINE;
      // addendum 2 §1): the ladder is cut off at 30 s from
      // the detection. onGiveUp stays unconnected — the
      // second stage's start is the recovery layer's own
      // deadline (armed by the note in onLost below), never
      // this scheduler's give-up.
      deadlineMs: WEBGL_RESTORE_DEADLINE_MS,
    });
    const onLost = (event: Event) => {
      event.preventDefault();
      reportWebglContextLost();
      if (canvasRecoveryMain) noteCanvasRecoveryContextLost(canvasRecoveryGen);
      restoreScheduler.contextLost();
    };
    const onRestored = () => {
      restoreScheduler.contextRestored();
      // Generation discipline (C12): a restored that belongs
      // to a retired generation must not act on the new one —
      // no banner change, no recovery nonce (a nonce bump
      // would re-run this tree's seed against the new
      // generation's pool).
      if (canvasRecoveryMain && noteCanvasRecoveryContextRestored(canvasRecoveryGen) === 'stale') return;
      reportWebglContextRestored();
      // Same-context resume judgment (#530): arm the
      // judgment for the recovery re-seed the nonce bump
      // below triggers. A stale generation returned above
      // never reaches this — its restore is not this tree's
      // to resume.
      pendingSameContextResumeRef.current = true;
      setGpuRecoveryNonce((n) => n + 1);
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    return () => {
      restoreScheduler.dispose();
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
    };
  }, [gl]);

  // Initial State (Grammar 2.0 stage 3, slice S1): the live
  // applier for lib/gpgpuInitialState.ts. It writes a restored
  // frame into the pool through the bake's own DataTexture
  // copy path — the current ping-pong inputs (posIn / velIn)
  // and the previous-position target, exactly the targets the
  // reseed above seeds — and adopts the restored arrays as
  // the runtime's initial arrays (initDataRef) plus the
  // initial-position texture, so consumers that read "the
  // pool's initial state" see the restored state until the
  // next re-bake. Refusals state their reason: a texSize
  // mismatch is never resampled. The WebGPU route does NOT
  // write these WebGL targets — its compute state is seeded
  // from the bake inside its own init (below), so writing
  // here would silently do nothing; instead the branch
  // below seeds the live WebGPU state through the same
  // writes the bake's init seeds with (seedWebGPUComputeState
  // in lib/webgpuCompute.ts) and adopts the same initial
  // arrays / initial-position texture. What the WebGPU
  // route cannot place it still refuses with the reason:
  // posture and the liquid q live in WebGL passes with no
  // WebGPU counterpart, and while no WebGPU state stands
  // yet there is nothing to seed into.
  // The config object is a dep so the closure's foundation
  // resolution never goes stale; re-registering is cheap
  // and changes no sim state.
  //
  // Posture (bake A-2 premise fix): when the restored frame
  // carries posture (initialData.orientData, from a v2
  // cache), the applier also seeds the Orient pass — through
  // the scene's getter while the pass stands, or as a
  // pending seed (consumed on the pass's first run after
  // construction) while it does not, which is the capture
  // job's remount case. Every posture refusal is checked
  // BEFORE any target is written, so a refused apply leaves
  // the sim untouched, and posture is never dropped
  // silently: no Orient channel, no apply.
  //
  // Liquid q (BK-RF-FIX): when the restored frame carries
  // the DFSPH solver's parked q (initialData.liquidQData,
  // from a v1 cache's liquid q channel), the applier also
  // parks it in the liquid pass's stateB — through the
  // checkpoint bridge's live hooks (the pass is the scene
  // system's, and injectLiquidQ is its one restore port),
  // standing the pass early via ensureLiquidPass when the
  // apply lands before its first solver frame (the capture
  // job's remount case). The same refusal discipline as
  // posture: every check runs BEFORE any target is written,
  // and q is never dropped silently: no place for the q,
  // no apply.
  useEffect(() => {
    // FIX-GS16-RECOVERY-PREVIEW-REGISTRATION: the applier
    // registration is gated on the same main-scene
    // identification as the recovery notes below — a
    // display-only preview scene
    // (stateCacheFrameProviderEnabled === false) never
    // registers, so its mount cannot take the single slot
    // over from the main scene (nor null it on unmount).
    if (stateCacheFrameProviderEnabled === false) return undefined;
    const unregisterStateCacheApplier = registerStateCacheInitialStateApplier(({ texSize: dataTexSize, initialData }) => {
    if (dataTexSize !== texSize) {
      return {
        ok: false,
        error: t('runtime.gpgpu.cacheSizeMismatch', { cacheTexSize: dataTexSize, poolTexSize: texSize }),
      };
    }
    const { orientData } = initialData;
    let orientPass: GpgpuOrientPass | null = null;
    if (orientData !== undefined) {
      if (orientData.length !== texSize * texSize * 4) {
        return {
          ok: false,
          error: t('runtime.gpgpu.orientLengthMismatch', { length: orientData.length }),
        };
      }
      if (!orientChannelActive(config)) {
        return {
          ok: false,
          error: t('runtime.gpgpu.orientChannelDisabled'),
        };
      }
      orientPass = getOrientPass?.() ?? null;
      if (orientPass && orientPass.texSize !== dataTexSize) {
        return {
          ok: false,
          error: t('runtime.gpgpu.orientSizeMismatch', { channelTexSize: orientPass.texSize, poolTexSize: texSize }),
        };
      }
    }
    const foundation = resolveGpgpuExecutionFoundation(config, {
      webgpuAvailable: webgpuStateRef.current !== null,
    });
    if (foundation.requestedBackend === 'webgpu-compute') {
      // WebGPU route (GS-18 product-path premise fix): the
      // WebGL targets below are not this backend's state, so
      // the apply goes to the live WebGPU compute state
      // instead, through the same writes its own init seeds
      // from the bake (seedWebGPUComputeState). The refusal
      // discipline is unchanged for everything this route
      // cannot place: posture and the liquid q live in WebGL
      // passes (the Orient pass / the DFSPH liquid pass)
      // with no WebGPU counterpart, so an apply carrying
      // either is refused rather than dropping the lane
      // silently; and while no WebGPU state stands yet (its
      // init is async), there is nothing to seed into, so
      // the apply is refused with the reason instead of
      // being adopted into a state the bake is about to
      // overwrite from the config seed.
      if (orientData !== undefined) {
        return {
          ok: false,
          error: 'このフレームには姿勢が含まれていますが、WebGPU 経路には姿勢の受け口（Orient パス）が無いため、姿勢を復元できません。姿勢を黙って落とすことはしません。WebGL 経路に切り替えてお試しください。',
        };
      }
      if (initialData.liquidQData !== undefined) {
        return {
          ok: false,
          error: 'このフレームには液体ソルバの駐機状態（q）が含まれていますが、WebGPU 経路には q の受け口（液体パス）が無いため、q を復元できません。q を黙って落とすことはしません。WebGL 経路に切り替えてお試しください。',
        };
      }
      const wgState = webgpuStateRef.current;
      if (!wgState) {
        return {
          ok: false,
          error: 'WebGPU 経路の状態がまだ初期化されていないため、初期状態を適用できません。初期化が終わってから再度お試しください。',
        };
      }
      const { posData, velData } = initialData;
      if (!seedWebGPUComputeState(wgState, webgpuPingIsARef.current, posData, velData)) {
        return {
          ok: false,
          error: '初期状態の長さが WebGPU 経路のプールと一致しないため、適用できません。',
        };
      }
      // Adopt the restored arrays as the runtime's initial
      // arrays plus the initial-position texture, exactly
      // like the WebGL route below, so consumers that read
      // "the pool's initial state" see the restored state
      // until the next re-bake.
      initDataRef.current = { posData, velData };
      const wgInitTex = new THREE.DataTexture(posData.slice(), texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      wgInitTex.needsUpdate = true;
      initPosTexRef.current?.dispose();
      initPosTexRef.current = wgInitTex;
      return { ok: true };
    }
    // Liquid q (BK-RF-FIX): when the restored frame carries
    // the solver's parked q (initialData.liquidQData, from a
    // v1 cache's liquid q channel), the applier hands it to
    // the liquid pass through the checkpoint bridge's live
    // hooks — the pass lives in the scene system, not in
    // this runtime, and the bridge's injectLiquidQ is the
    // one existing port into stateB. Every refusal is
    // checked BEFORE any target is written, exactly like
    // the posture lane above: no live hooks, or a scene
    // whose liquid solver cannot stand, refuses the apply
    // instead of dropping the q silently. ensureLiquidPass
    // stands the pass early (the capture job's remount case:
    // the re-apply lands before the fresh scene's first
    // solver frame), building exactly what that frame would
    // build.
    const { liquidQData } = initialData;
    let liquidHooks: ReturnType<typeof getCheckpointLiveHooks> = null;
    if (liquidQData !== undefined) {
      if (liquidQData.length !== texSize * texSize * 2) {
        return {
          ok: false,
          error: t('runtime.gpgpu.liquidQLengthMismatch', { length: liquidQData.length }),
        };
      }
      liquidHooks = getCheckpointLiveHooks();
      if (!liquidHooks) {
        return {
          ok: false,
          error: t('runtime.gpgpu.liquidHooksMissing'),
        };
      }
      // The bridge restore's own discipline: ask for the
      // early stand (optional hook), then refuse only when
      // no pass stands afterwards.
      liquidHooks.ensureLiquidPass?.();
      if (!liquidHooks.hasLiquidPass()) {
        return {
          ok: false,
          error: t('runtime.gpgpu.liquidSolverDisabled'),
        };
      }
    }
    const rt = rtRef.current;
    const prevPos = prevPosRTRef.current;
    if (!rt || !prevPos) {
      return { ok: false, error: t('runtime.gpgpu.poolNotInitialized') };
    }
    const { posData, velData } = initialData;
    initDataRef.current = { posData, velData };
    const initTex = new THREE.DataTexture(posData.slice(), texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    initTex.needsUpdate = true;
    initPosTexRef.current?.dispose();
    initPosTexRef.current = initTex;
    const { posIn, velIn } = resolvePingPongTargets(rt, pingIsA.current);
    const copyScene = new THREE.Scene();
    const copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const copyGeo = new THREE.PlaneGeometry(2, 2);
    const posTex = new THREE.DataTexture(posData.slice(), texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    const velTex = new THREE.DataTexture(velData.slice(), texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    posTex.needsUpdate = true;
    velTex.needsUpdate = true;
    const copyMat = new THREE.MeshBasicMaterial({ map: posTex });
    // Same exact-passthrough discipline as the bake's copy:
    // NoBlending, so the w lane (age) is copied verbatim.
    copyMat.blending = THREE.NoBlending;
    const copyMesh = new THREE.Mesh(copyGeo, copyMat);
    copyScene.add(copyMesh);
    gl.setRenderTarget(posIn);
    gl.render(copyScene, copyCam);
    gl.setRenderTarget(prevPos);
    gl.render(copyScene, copyCam);
    copyMat.map = velTex;
    copyMat.needsUpdate = true;
    gl.setRenderTarget(velIn);
    gl.render(copyScene, copyCam);
    gl.setRenderTarget(null);
    // Birth tag re-seed (U3-6b, D7): the restored frame's
    // birth assignments are recomputed from the restored
    // config's emitter list — the same assignment law the
    // bake seeds from (emitterAssignmentValues over the
    // resolved list) — and both tag targets take the seed
    // through the same copy path, so the tag incarnation the
    // Aux passes read matches the restored pool.
    if (birthTagRtRef.current) {
      const restoredAssign = emitterAssignmentValues(
        emitterListActive(config) ? resolveEmitterList(config).emitters : null,
        texSize * texSize,
        texSize,
      );
      const birthTagData = new Float32Array(texSize * texSize * 4);
      for (let i = 0; i < restoredAssign.length; i++) {
        birthTagData[i * 4] = restoredAssign[i];
      }
      const restoredTagTex = new THREE.DataTexture(birthTagData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      restoredTagTex.needsUpdate = true;
      copyMat.map = restoredTagTex;
      copyMat.needsUpdate = true;
      gl.setRenderTarget(birthTagRtRef.current.tagA);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(birthTagRtRef.current.tagB);
      gl.render(copyScene, copyCam);
      gl.setRenderTarget(null);
      restoredTagTex.dispose();
      birthTagPingIsA.current = true;
    }
    posTex.dispose();
    velTex.dispose();
    copyMat.dispose();
    copyGeo.dispose();
    // Posture seeding (validated above, before any write):
    // into the standing pass directly, or as a pending seed
    // while the pass does not stand yet — the deterministic
    // job's remount re-applies before the fresh scene's first
    // frame constructs the pass, and the pass consumes the
    // pending seed on that first run.
    if (orientData !== undefined) {
      if (orientPass) {
        if (!orientPass.seedFromData(gl, orientData)) {
          return {
            ok: false,
            error: t('runtime.gpgpu.orientRestoreFailed'),
          };
        }
      } else {
        requestPendingOrientSeed(orientData, dataTexSize);
      }
    }
    // Liquid q injection (validated above, before any
    // write): unpack the interleaved lane into the bridge
    // hook's pair shape and park it in stateB through the
    // pass's restore port, so the solver's first step after
    // the resume continues from the saved q instead of
    // re-solving from q = 0.
    if (liquidQData !== undefined && liquidHooks) {
      const count = texSize * texSize;
      const qDen = new Float32Array(count);
      const qDiv = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        qDen[i] = liquidQData[i * 2];
        qDiv[i] = liquidQData[i * 2 + 1];
      }
      if (!liquidHooks.injectLiquidQ(qDen, qDiv)) {
        return {
          ok: false,
          error: t('runtime.gpgpu.liquidQInjectFailed'),
        };
      }
    }
    return { ok: true };
    });
    // Canvas-remount recovery (FIX-GS16-RECOVERY-U2-REBUILD):
    // the applier's registration is one of C08's three parts.
    // The note sits right after the registration, so it can
    // only be counted once this generation's applier is the
    // live one.
    if (canvasRecoveryMain) noteCanvasRecoveryApplier(canvasRecoveryGen);
    return unregisterStateCacheApplier;
  }, [gl, texSize, config, getOrientPass, stateCacheFrameProviderEnabled]);

  // Aux chain pools (Phase W1): allocated only while the configured
  // chain depth reaches them — depth 1 (the default) allocates
  // nothing, depth 2 adds one pool, depth 3 two. Kept out of the
  // main runtime effect so raising the depth never reseeds the main
  // pool; a fresh chain pool simply starts fully inactive.
  // U3-6a: the spawn plan's level count on the spawn path; the
  // legacy clampAuxDepth(gpgpuAuxDepth) (allocated by depth, whatever
  // the modes) otherwise — lib/auxChain.ts auxEffectiveDepth.
  const auxDepth = auxEffectiveDepth(config);
  useEffect(() => {
    disposeAuxPool(aux2RtRef.current, 'aux2');
    disposeAuxPool(aux3RtRef.current, 'aux3');
    aux2RtRef.current = auxDepth >= 2 ? createInitializedAuxPool(gl) : null;
    aux3RtRef.current = auxDepth >= 3 ? createInitializedAuxPool(gl) : null;
    // CAND43-PREMISE-ACCOUNTING (M1): declare the chain pools'
    // state bytes (disposeAuxPool unregisters under the prefix).
    if (aux2RtRef.current) {
      registerGpuState('aux2:posA', 'position', renderTargetBytes(aux2RtRef.current.posA));
      registerGpuState('aux2:posB', 'position', renderTargetBytes(aux2RtRef.current.posB));
      registerGpuState('aux2:velA', 'velocity', renderTargetBytes(aux2RtRef.current.velA));
      registerGpuState('aux2:velB', 'velocity', renderTargetBytes(aux2RtRef.current.velB));
    }
    if (aux3RtRef.current) {
      registerGpuState('aux3:posA', 'position', renderTargetBytes(aux3RtRef.current.posA));
      registerGpuState('aux3:posB', 'position', renderTargetBytes(aux3RtRef.current.posB));
      registerGpuState('aux3:velA', 'velocity', renderTargetBytes(aux3RtRef.current.velA));
      registerGpuState('aux3:velB', 'velocity', renderTargetBytes(aux3RtRef.current.velB));
    }
    aux2PingIsA.current = true;
    aux3PingIsA.current = true;
    return () => {
      disposeAuxPool(aux2RtRef.current, 'aux2');
      aux2RtRef.current = null;
      disposeAuxPool(aux3RtRef.current, 'aux3');
      aux3RtRef.current = null;
    };
  }, [gl, auxDepth]);

  // Spawn inheritance targets (Grammar 2.0 stage 1, slice
  // 1D-1): one 128x128 target per chain level, allocated only
  // while the inheritance slots key is on (and, for levels >=
  // 2, while the chain depth reaches them) — with the key off
  // no target exists and no pass runs, so memory and pass count
  // are exactly the legacy ones. Kept in dedicated effects in
  // the chain-pool pattern so toggling never reseeds a pool; a
  // fresh target simply starts all-zero ("never spawned").
  const auxInheritOn = auxInheritSlotsEnabled(config);
  useEffect(() => {
    auxInheritRtRef.current?.dispose();
    unregisterGpuState('inherit:1');
    auxInheritRtRef.current = auxInheritOn ? createAuxInheritTarget(gl) : null;
    if (auxInheritRtRef.current) registerGpuState('inherit:1', 'solver-state', renderTargetBytes(auxInheritRtRef.current));
    return () => {
      auxInheritRtRef.current?.dispose();
      unregisterGpuState('inherit:1');
      auxInheritRtRef.current = null;
    };
  }, [gl, auxInheritOn]);
  useEffect(() => {
    aux2InheritRtRef.current?.dispose();
    unregisterGpuState('inherit:2');
    aux3InheritRtRef.current?.dispose();
    unregisterGpuState('inherit:3');
    aux2InheritRtRef.current = auxInheritOn && auxDepth >= 2 ? createAuxInheritTarget(gl) : null;
    if (aux2InheritRtRef.current) registerGpuState('inherit:2', 'solver-state', renderTargetBytes(aux2InheritRtRef.current));
    aux3InheritRtRef.current = auxInheritOn && auxDepth >= 3 ? createAuxInheritTarget(gl) : null;
    if (aux3InheritRtRef.current) registerGpuState('inherit:3', 'solver-state', renderTargetBytes(aux3InheritRtRef.current));
    return () => {
      aux2InheritRtRef.current?.dispose();
      unregisterGpuState('inherit:2');
      aux2InheritRtRef.current = null;
      aux3InheritRtRef.current?.dispose();
      unregisterGpuState('inherit:3');
      aux3InheritRtRef.current = null;
    };
  }, [gl, auxDepth, auxInheritOn]);

  // Lineage targets (GS-03 gap 1, stage A): the same
  // allocation pattern as the inheritance targets above —
  // one 128x128 target per chain level, present only while
  // the lineage key is on (and, for levels >= 2, while the
  // chain depth reaches them). The target factory is shared
  // with inheritance: a single non-ping-pong float target,
  // zero-initialised ("never spawned"). With the key off no
  // target exists and no pass runs.
  // GS-03 unit 2 (stage B): the Aux-side REP seeds from
  // the lineage snapshot, so the lineage allocation follows
  // the resolved config — with the Aux rules key on, the
  // lineage targets exist even if the raw lineage key is
  // off (resolveAuxRulesLineage; the draw-assets colour
  // resolution is the same consumption-point pattern).
  const auxLineageOn = auxLineageEnabled(resolveAuxRulesLineage(config));
  useEffect(() => {
    auxLineageRtRef.current?.dispose();
    unregisterGpuState('lineage:1');
    auxLineageRtRef.current = auxLineageOn ? createAuxInheritTarget(gl) : null;
    if (auxLineageRtRef.current) registerGpuState('lineage:1', 'solver-state', renderTargetBytes(auxLineageRtRef.current));
    return () => {
      auxLineageRtRef.current?.dispose();
      unregisterGpuState('lineage:1');
      auxLineageRtRef.current = null;
    };
  }, [gl, auxLineageOn]);
  useEffect(() => {
    aux2LineageRtRef.current?.dispose();
    unregisterGpuState('lineage:2');
    aux3LineageRtRef.current?.dispose();
    unregisterGpuState('lineage:3');
    aux2LineageRtRef.current = auxLineageOn && auxDepth >= 2 ? createAuxInheritTarget(gl) : null;
    if (aux2LineageRtRef.current) registerGpuState('lineage:2', 'solver-state', renderTargetBytes(aux2LineageRtRef.current));
    aux3LineageRtRef.current = auxLineageOn && auxDepth >= 3 ? createAuxInheritTarget(gl) : null;
    if (aux3LineageRtRef.current) registerGpuState('lineage:3', 'solver-state', renderTargetBytes(aux3LineageRtRef.current));
    return () => {
      aux2LineageRtRef.current?.dispose();
      unregisterGpuState('lineage:2');
      aux2LineageRtRef.current = null;
      aux3LineageRtRef.current?.dispose();
      unregisterGpuState('lineage:3');
      aux3LineageRtRef.current = null;
    };
  }, [gl, auxDepth, auxLineageOn]);

  // Pyro grid (Phase CA): the target set exists only while the
  // grid key is on AND the diagnostics gate has confirmed float
  // render targets — a dedicated effect in the aux-pool pattern,
  // so toggling the key never reseeds the main pool, and while
  // diagnostics are still unknown (or float targets unsupported)
  // nothing is allocated and the solver passes no-op. Resolution
  // follows the GPU tier unless the manual override applies.
  const [pyroSupport, setPyroSupport] = useState<PyroGridSupport>(() => getPyroGridSupport());
  useEffect(() => {
    if (!config.gpgpuPyroGridEnabled) return;
    ensurePyroGridSupport();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Sync with an external diagnostics store: the current value must be taken in before subscribing (the initial value is read from the same store)
    setPyroSupport(getPyroGridSupport());
    return subscribePyroGridSupport(() => setPyroSupport(getPyroGridSupport()));
  }, [config.gpgpuPyroGridEnabled]);
  const pyroResolution = config.gpgpuPyroGridEnabled
    && pyroSupport.status === 'ready'
    && pyroSupport.colorBufferFloat
    ? resolvePyroGridResolution(resolveEffectiveTierSync(), config.gpgpuPyroGridResolution)
    : 0;
  useEffect(() => {
    disposePyroGridTargets(pyroGridRef.current);
    unregisterPyroGridAccounting();
    pyroGridRef.current = null;
    if (!pyroResolution) return;
    pyroGridRef.current = createPyroGridTargets(gl, pyroResolution, pyroSupport.floatLinearFiltering);
    return () => {
      disposePyroGridTargets(pyroGridRef.current);
      unregisterPyroGridAccounting();
      pyroGridRef.current = null;
    };
  }, [gl, pyroResolution, pyroSupport.floatLinearFiltering]);

  // FLIP 3D (Phase 19 stage 2): the target set exists only
  // while the FLIP mode is '3d' (with the FLIP layer and the
  // fluid field on) AND float render targets are confirmed —
  // the same support store the Pyro grid uses (it is a generic
  // float-target probe). At the default mode '2d' nothing is
  // allocated and no 3D pass can run: that is the structural
  // half of the bit-identity guarantee.
  const flip3dOn = flip3dActive(config);
  useEffect(() => {
    if (!flip3dOn) return;
    ensurePyroGridSupport();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Sync with an external diagnostics store: the current value must be taken in before subscribing (the initial value is read from the same store)
    setPyroSupport(getPyroGridSupport());
    return subscribePyroGridSupport(() => setPyroSupport(getPyroGridSupport()));
  }, [flip3dOn]);
  // U4-3a: the allocation path decides through the wiring
  // helper (the decision function + the budget guard + the
  // device limit of this route). The decision reproduces the
  // previous gate shape exactly for every legacy input: 0 while
  // the mode is off, the support probe is not ready, or float
  // targets are unconfirmed; the shared tier rule otherwise.
  const flip3dWiring = resolveFlip3dResolutionWiring({
    config,
    tier: resolveEffectiveTierSync(),
    route: 'webgl',
    support: { ready: pyroSupport.status === 'ready', colorBufferFloat: pyroSupport.colorBufferFloat },
    maxTexture2D: getMaxTextureSize(),
    particleTexSize: texSize,
    extendedEnabled: Boolean(config.gpgpuFlip3dExtendedResolutionEnabled),
  });
  const flip3dResolution = flip3dWiring.decision.resolved;
  const flip3dDecisionKey = [
    flip3dWiring.decision.requested,
    flip3dWiring.decision.resolved,
    flip3dWiring.decision.route,
    flip3dWiring.decision.reason,
    flip3dWiring.extendedBlockedReason,
    flip3dWiring.estimate.totalBytes,
  ].join('|');
  useEffect(() => {
    setFlip3dDecisionRecord(flip3dWiring, flip3dResolution);
    recordFlip3dGridDecision(flip3dWiring);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the record follows the decision's value identity (flip3dDecisionKey), not the wiring object's identity
  }, [flip3dDecisionKey]);
  useEffect(() => {
    disposeFlip3dTargets(flip3dRef.current);
    unregisterFlip3dAccounting();
    flip3dRef.current = null;
    if (!flip3dResolution) return;
    flip3dRef.current = createFlip3dTargets(gl, flip3dResolution, pyroSupport.floatLinearFiltering, texSize);
    return () => {
      disposeFlip3dTargets(flip3dRef.current);
      unregisterFlip3dAccounting();
      flip3dRef.current = null;
    };
  }, [gl, flip3dResolution, pyroSupport.floatLinearFiltering]);

  // Grains cell sort (Phase 19 fix2): the ping-pong pair the
  // spatial cell index is built into exists only while the
  // complete neighbourhood runs through the sort (Grains on
  // AND neighbourhood mode 1) — at mode 0 nothing is allocated
  // and no sort pass can run: the structural half of the
  // identity guarantee, the same discipline as the FLIP 3D
  // targets above. The passes rebuild the index from the
  // frame-start positions every frame while the pair exists.
  // Grains pile solver (Stage C): while the pile plan is active
  // the sort pool also exists — the pile passes consume the
  // index with their own materials (few samplers each), so the
  // velocity shader's texture-unit downgrade does not gate
  // them; the grid is then built with cell size = support
  // radius h (see grainsCellGrid's support argument).
  const grainsPileOn = grainsPileActive(config);
  // PBF density constraint (#463 / D233): the density pass
  // consumes the same cell sort and the shared lambda
  // target, so its enable key is an allocation condition
  // for both — with the pile off, PBF alone must still
  // stand them up (previously neither was allocated for
  // PBF, and the pass was skipped silently).
  const pbfDensityOn = pbfDensityEnabled(config);
  // Liquid solver (stage 6, L1-2): the DFSPH neighbour
  // search has no scan fallback, so while the solver is
  // enabled the sort pool must stand even when neither the
  // Grains neighbourhood nor the pile plan asks for it —
  // otherwise the runner's liquid block receives no sort
  // targets and skips the solve. With the solver off this
  // condition is the pre-stage-6 one verbatim.
  const liquidOn = liquidSolverActive(config);
  const grainsCellOn = resolveGrainsCellSortActive(config, getMaxTextureImageUnits()) || grainsPileOn || liquidOn || pbfDensityOn;
  useEffect(() => {
    grainsSortRTARef.current?.dispose();
    grainsSortRTARef.current = null;
    grainsSortRTBRef.current?.dispose();
    grainsSortRTBRef.current = null;
    unregisterGpuState('grains:sortA');
    unregisterGpuState('grains:sortB');
    if (!grainsCellOn) return;
    grainsSortRTARef.current = makeRT(texSize);
    grainsSortRTBRef.current = makeRT(texSize);
    // CAND43-PREMISE-ACCOUNTING (M1): the cell-sort ping-pong pair.
    registerGpuState('grains:sortA', 'sort', renderTargetBytes(grainsSortRTARef.current));
    registerGpuState('grains:sortB', 'sort', renderTargetBytes(grainsSortRTBRef.current));
    return () => {
      grainsSortRTARef.current?.dispose();
      grainsSortRTARef.current = null;
      grainsSortRTBRef.current?.dispose();
      grainsSortRTBRef.current = null;
      unregisterGpuState('grains:sortA');
      unregisterGpuState('grains:sortB');
    };
  }, [gl, texSize, grainsCellOn]);

  // Grains pile targets (Stage C): the lambda target of the
  // density solve and the pile-start position snapshot the
  // friction term prices vel_now against. The snapshot is
  // the pile's alone, but the lambda target is shared with
  // the PBF density pass, so it stands while either plan
  // is active (#463 / D233); the snapshot still stands
  // only while the pile plan is active. Same
  // dedicated-effect discipline as the sort pool above.
  const grainsLambdaOn = grainsPileOn || pbfDensityOn;
  useEffect(() => {
    grainsLambdaRTRef.current?.dispose();
    grainsLambdaRTRef.current = null;
    grainsPileBaseRTRef.current?.dispose();
    grainsPileBaseRTRef.current = null;
    unregisterGpuState('grains:lambda');
    unregisterGpuState('grains:pileBase');
    if (!grainsLambdaOn) return;
    grainsLambdaRTRef.current = makeRT(texSize);
    // CAND43-PREMISE-ACCOUNTING (M1): the pile solve's lambda
    // target and pile-start snapshot.
    registerGpuState('grains:lambda', 'solver-state', renderTargetBytes(grainsLambdaRTRef.current));
    if (grainsPileOn) {
      grainsPileBaseRTRef.current = makeRT(texSize);
      registerGpuState('grains:pileBase', 'solver-state', renderTargetBytes(grainsPileBaseRTRef.current));
    }
    return () => {
      grainsLambdaRTRef.current?.dispose();
      grainsLambdaRTRef.current = null;
      grainsPileBaseRTRef.current?.dispose();
      grainsPileBaseRTRef.current = null;
      unregisterGpuState('grains:lambda');
      unregisterGpuState('grains:pileBase');
    };
  }, [gl, texSize, grainsPileOn, grainsLambdaOn]);

  // Vellum tear state pool (Phase AR): a texSize ping-pong pair
  // holding link survival (.r = right link, .g = up link) and,
  // since Phase BB, glue survival (.b) — allocated only while a
  // severing rule is live (tear, or glue with a break
  // threshold) — in a dedicated effect like the aux chain
  // pools, so toggling a rule never reseeds the main pool. Both
  // targets start fully alive (1,1,1,1); the state pass only
  // ever clears bits, and a re-bake (any bake input changing)
  // reallocates and resets.
  const tearOn = vellumStatePoolActive(config);
  useEffect(() => {
    if (vellumStateRtRef.current) {
      vellumStateRtRef.current.a.dispose();
      vellumStateRtRef.current.b.dispose();
      vellumStateRtRef.current = null;
    }
    vellumStatePingIsA.current = true;
    unregisterGpuState('vellum:stateA');
    unregisterGpuState('vellum:stateB');
    if (!tearOn) return;
    const a = makeRT(texSize);
    const b = makeRT(texSize);
    vellumStateRtRef.current = { a, b };
    // CAND43-PREMISE-ACCOUNTING (M1): the tear/glue survival pool.
    registerGpuState('vellum:stateA', 'solver-state', renderTargetBytes(a));
    registerGpuState('vellum:stateB', 'solver-state', renderTargetBytes(b));
    const alive = new Float32Array(texSize * texSize * 4).fill(1);
    const aliveTex = new THREE.DataTexture(alive, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    aliveTex.needsUpdate = true;
    const copyScene = new THREE.Scene();
    const copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const copyMat = new THREE.MeshBasicMaterial({ map: aliveTex });
    copyMat.blending = THREE.NoBlending;
    const copyMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), copyMat);
    copyScene.add(copyMesh);
    gl.setRenderTarget(a);
    gl.render(copyScene, copyCam);
    gl.setRenderTarget(b);
    gl.render(copyScene, copyCam);
    gl.setRenderTarget(null);
    aliveTex.dispose();
    copyMat.dispose();
    copyMesh.geometry.dispose();
    return () => {
      vellumStateRtRef.current?.a.dispose();
      vellumStateRtRef.current?.b.dispose();
      vellumStateRtRef.current = null;
      unregisterGpuState('vellum:stateA');
      unregisterGpuState('vellum:stateB');
    };
  }, [gl, texSize, tearOn, config.gpgpuVellumMode, config.gpgpuBounceRadius, config.gpgpuSeed, config.gpgpuCount]);

  // Vellum XPBD pool (Phase 19 stage 3): λ pair + volume
  // reduction chain (texSize/2 … 1) + the 1×1 volume-λ target
  // + the component-label texture, allocated only while the
  // solver runs in xpbd mode — in a dedicated effect like the
  // tear pool, so flipping the mode never reseeds the main
  // pool. The component texture starts at label 0 everywhere;
  // the scene loop refreshes it from throttled state readbacks
  // (labelVellumComponents) while a tear rule is live.
  const xpbdOn = vellumXpbdPoolActive(config);
  useEffect(() => {
    if (vellumXpbdRtRef.current) {
      vellumXpbdRtRef.current.lambda0.dispose();
      vellumXpbdRtRef.current.lambda1.dispose();
      for (const rt of vellumXpbdRtRef.current.volumeChain) rt.dispose();
      vellumXpbdRtRef.current.lambdaVol.dispose();
      vellumXpbdRtRef.current = null;
    }
    vellumComponentTexRef.current?.dispose();
    vellumComponentTexRef.current = null;
    vellumComponentsRef.current = null;
    unregisterGpuState('vellum:lambda0');
    unregisterGpuState('vellum:lambda1');
    unregisterGpuState('vellum:lambdaVol');
    unregisterGpuState('vellum:volumeChain');
    unregisterGpuState('vellum:componentTex');
    if (!xpbdOn) return;
    const chain: THREE.WebGLRenderTarget[] = [];
    for (let size = Math.max(1, texSize >> 1); ; size >>= 1) {
      chain.push(makeRT(size));
      if (size <= 1) break;
    }
    vellumXpbdRtRef.current = {
      lambda0: makeRT(texSize),
      lambda1: makeRT(texSize),
      volumeChain: chain,
      lambdaVol: makeRT(1),
    };
    // CAND43-PREMISE-ACCOUNTING (M1): the XPBD lambda pair, the
    // volume reduction chain (registered as one summed entry) and
    // the 1x1 volume lambda.
    registerGpuState('vellum:lambda0', 'solver-state', renderTargetBytes(vellumXpbdRtRef.current.lambda0));
    registerGpuState('vellum:lambda1', 'solver-state', renderTargetBytes(vellumXpbdRtRef.current.lambda1));
    registerGpuState('vellum:lambdaVol', 'solver-state', renderTargetBytes(vellumXpbdRtRef.current.lambdaVol));
    registerGpuState(
      'vellum:volumeChain',
      'solver-state',
      chain.reduce((sum, rt) => sum + renderTargetBytes(rt), 0),
    );
    const compData = new Float32Array(texSize * texSize * 4);
    const compTex = new THREE.DataTexture(compData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    compTex.needsUpdate = true;
    vellumComponentTexRef.current = compTex;
    registerGpuState('vellum:componentTex', 'solver-state', texSize * texSize * 16);
    return () => {
      if (vellumXpbdRtRef.current) {
        vellumXpbdRtRef.current.lambda0.dispose();
        vellumXpbdRtRef.current.lambda1.dispose();
        for (const rt of vellumXpbdRtRef.current.volumeChain) rt.dispose();
        vellumXpbdRtRef.current.lambdaVol.dispose();
        vellumXpbdRtRef.current = null;
      }
      vellumComponentTexRef.current?.dispose();
      vellumComponentTexRef.current = null;
      vellumComponentsRef.current = null;
      unregisterGpuState('vellum:lambda0');
      unregisterGpuState('vellum:lambda1');
      unregisterGpuState('vellum:lambdaVol');
      unregisterGpuState('vellum:volumeChain');
      unregisterGpuState('vellum:componentTex');
    };
  }, [gl, texSize, xpbdOn]);

  // Vellum volume gradient texture (Phase 19 stage 3): the
  // rest-shape gradient weights ∇C_i and the denominator,
  // baked from the same deterministic bake the rest texture
  // uses (identical inputs → identical positions). Exists only
  // while the volume constraint can engage (xpbd + shell +
  // volume key); solverMode is NOT a bake input anywhere else.
  const volumeOn = vellumVolumeActive(config);
  useEffect(() => {
    vellumGradTexRef.current?.dispose();
    vellumGradTexRef.current = null;
    vellumVolumeInfoRef.current = null;
    if (!volumeOn) return;
    const { posData } = buildVellumBakeData(texSize, config.gpgpuVellumMode, config.gpgpuBounceRadius, config.gpgpuSeed, config.gpgpuAgeMax, config.gpgpuVellumStripRows ?? 4);
    const grad = buildVellumVolumeGradientData(posData, texSize);
    const gradTex = new THREE.DataTexture(grad.gradData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    gradTex.needsUpdate = true;
    vellumGradTexRef.current = gradTex;
    vellumVolumeInfoRef.current = { restVolume: grad.restVolume, denom: grad.denom };
    return () => {
      vellumGradTexRef.current?.dispose();
      vellumGradTexRef.current = null;
      vellumVolumeInfoRef.current = null;
    };
  }, [gl, texSize, volumeOn, config.gpgpuVellumMode, config.gpgpuBounceRadius, config.gpgpuSeed, config.gpgpuAgeMax]);

  // Replica simulation stacks (Phase W2): allocated only while
  // the independent sim is active (key on + morph on + count > 1),
  // in a dedicated effect — exactly like the aux chain pools — so
  // toggling the key never reseeds the main pool. The stacks seed
  // from the latest shared initial arrays; when a main-pool
  // reseed input changes, this effect reruns after the main
  // effect (declaration order) and reseeds the stacks from the
  // fresh arrays. While the stacks run, the main pool's targets
  // hold the merged layout the consumers read, so toggling the
  // key off resumes the shared sim from the merged state.
  // Vellum (Phase AR) suppresses the replica stacks outright,
  // and FLIP (Phase AT) does the same (its P2G splat reads the
  // shared pool's frame-start textures):
  // the stacks are a morph-grammar construct and the constraint
  // grid must own the whole pool layout (the passes additionally
  // resolve morph attraction off while the solver is active).
  const replicaStacksActive = resolveReplicaIndependentActive(config) && !config.gpgpuVellumEnabled && !config.gpgpuFlipEnabled && !config.gpgpuRigidEnabled;
  const replicaStackCount = replicaStacksActive
    ? Math.max(1, Math.min(8, Math.round(config.gpgpuMorphReplicaCount)))
    : 0;
  useEffect(() => {
    disposeReplicaStacks(replicaStacksRef.current);
    replicaStacksRef.current = null;
    if (!replicaStacksActive || !initDataRef.current) return;
    replicaStacksRef.current = createReplicaStacks(
      gl,
      texSize,
      config,
      initDataRef.current.posData,
      initDataRef.current.velData,
    );
    return () => {
      disposeReplicaStacks(replicaStacksRef.current);
      replicaStacksRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    gl,
    texSize,
    replicaStacksActive,
    replicaStackCount,
    config.gpgpuEmitShape,
    config.gpgpuBounceRadius,
    config.gpgpuSeed,
    config.gpgpuAgeMax,
    config.gpgpuMorphReplicaAgeStep,
    // Emitter transform (stage 2, E0): the stacks seed from the
    // baked arrays, which the transform keys reshape.
    config.gpgpuEmitterPosX,
    config.gpgpuEmitterPosY,
    config.gpgpuEmitterPosZ,
    config.gpgpuEmitterRotX,
    config.gpgpuEmitterRotY,
    config.gpgpuEmitterRotZ,
    config.gpgpuEmitterScale,
    lightPosDepX,
    lightPosDepY,
    lightPosDepZ,
  ]);

  // Morph target texture (Kinetix integration B1a): the per-particle
  // target cloud is baked on the CPU (deterministic, seeded) and rebuilt
  // only when its inputs change. text reuses the layer TextMap renderer
  // (extractTextLumaMap with layer 2's text settings); image reuses the
  // media luma map the user loaded for layer 2. When morph is disabled
  // no texture exists and the velocity shader skips the force entirely,
  // leaving the stock behaviour bit-identical.
  const morphEnabled = config.gpgpuMorphEnabled;
  // Emission source (stage 2, E3): while the source is
  // 'morph', the bake below ALSO feeds the respawn cloud, so
  // the effect runs for the cloud alone when morph is off.
  const emitSourceKind = resolveEmissionSourceKind(config);
  // Rigid bodies (Phase AU): the solver's build rides the morph
  // bake, so its switches are bake inputs here.
  const rigidEnabled = config.gpgpuRigidEnabled;
  const rigidGlueEnabled = config.gpgpuRigidGlueEnabled;
  const rigidStartSleeping = config.gpgpuRigidStartSleeping;
  // Phase 20 stage 1: joints and OBB shapes are build-time
  // solver state too, so their keys are bake inputs as well.
  const rigidJointEnabled = config.gpgpuRigidJointEnabled;
  const rigidJointCompliance = config.gpgpuRigidJointCompliance;
  const rigidJointBreakThreshold = config.gpgpuRigidJointBreakThreshold;
  const rigidJointAnchorEnabled = config.gpgpuRigidJointAnchorEnabled;
  const rigidJointAngleLimitDeg = config.gpgpuRigidJointAngleLimitDeg;
  const rigidJointAuthored = config.gpgpuRigidJointAuthored;
  const rigidConvexEnabled = config.gpgpuRigidConvexEnabled;
  // Fragment restore + cluster colouring (Phase 20 stage 1):
  // both ride the bake (the restore assignment drives it; the
  // cluster LUT derives from its cell table), so their keys and
  // the saved collection text are bake inputs too.
  const rigidClusterColorEnabled = config.gpgpuRigidClusterColorEnabled;
  const fragmentRestoreEnabled = config.gpgpuFragmentCollectionRestoreEnabled;
  const fragmentCollectionJson = config.gpgpuFragmentCollectionJson;
  const morphFractureEnabled = config.gpgpuMorphFractureEnabled;
  const morphFractureCells = config.gpgpuMorphFractureCells;
  const morphFractureSeed = config.gpgpuMorphFractureSeed;
  const morphFractureGap = config.gpgpuMorphFractureGap;
  const morphTarget = config.gpgpuMorphTarget;
  const morphScale = config.gpgpuMorphScale;
  const morphJitter = config.gpgpuMorphJitter;
  const morphSeed = config.gpgpuSeed;
  const morphBounceRadius = config.gpgpuBounceRadius;
  const morphText = config.layer2TextMapText;
  // Morph text font (stage 2, E3): the dedicated key wins;
  // '' falls back to the TextMap family (the legacy source).
  const morphTextFont = resolveMorphTextFont(config);
  const morphTextWeight = config.layer2TextMapWeight;
  const morphTextSize = config.layer2TextMapSize;
  const morphTextPadding = config.layer2TextMapPadding;
  const morphTextInvert = config.layer2TextMapInvert;
  // Vertical text layout (Phase BG): bake inputs of the 'text'
  // morph target, captured like the other TextMap settings.
  const morphTextVertical = config.layer2TextMapVertical;
  const morphTextColumnLength = config.layer2TextMapColumnLength;
  const morphTextColumnGap = config.layer2TextMapColumnGap;
  const morphTextLetterSpacing = config.layer2TextMapLetterSpacing;
  // Vertical text finishing (Phase BK): bake inputs like the BG
  // fields above — toggling either re-bakes the 'text' target.
  const morphTextKinsoku = config.layer2TextMapKinsoku;
  const morphTextYakumono = config.layer2TextMapYakumono;
  // Vertical text finishing (Phase BP): bake inputs like the BK
  // fields above — toggling either re-bakes the 'text' target.
  const morphTextTateChuYoko = config.layer2TextMapTateChuYoko;
  const morphTextRuby = config.layer2TextMapRuby;
  // Text pages (Phase 17): bake inputs like the BP fields above —
  // changing the page re-bakes the 'text' target.
  const morphTextPageEnabled = config.layer2TextMapPageEnabled;
  const morphTextColumnBalance = config.layer2TextMapColumnBalance;
  const morphTextPageIndex = config.layer2TextMapPageIndex;
  const morphNoiseMapEnabled = config.gpgpuMorphNoiseMapEnabled;
  // The bake reads the noise field's static slice while the
  // supply is on, so the field settings join the rebake deps
  // through their cache key (Phase 15 gate fix: this effect had
  // no noise branch at all — the shared builder had it, this
  // primary WebGL effect did not, and the gate's OFF/ON captures
  // came back pixel-identical).
  const morphNoiseSignature = morphNoiseMapEnabled
    ? noiseFieldCacheKey(noiseFieldSettingsFromConfig(config))
    : '';
  const morphMediaMap = config.layer2MediaLumaMap;
  const morphMediaWidth = config.layer2MediaMapWidth;
  const morphMediaHeight = config.layer2MediaMapHeight;
  const morphSvgSource = config.gpgpuMorphSvgSource;
  const morphObjSource = config.gpgpuMorphObjSource;
  const morphObjSampleMode = config.gpgpuMorphObjSampleMode;
  const morphSdfExprFillEnabled = config.gpgpuSdfExprFillEnabled;
  const morphSdfExprSource = config.gpgpuSdfExprSource;
  const morphReplicaCount = config.gpgpuMorphReplicaCount;
  const morphReplicaSpacing = config.gpgpuMorphReplicaSpacing;
  const morphReplicaAxis = config.gpgpuMorphReplicaAxis;
  const morphReplicaRotation = config.gpgpuMorphReplicaRotation;
  const morphReplicaScaleStep = config.gpgpuMorphReplicaScaleStep;
  const morphReplicaPhaseStep = config.gpgpuMorphReplicaPhaseStep;
  const morphTerrainAmplitude = config.gpgpuMorphTerrainAmplitude;
  const morphTerrainFrequency = config.gpgpuMorphTerrainFrequency;
  const morphTerrainOctaves = config.gpgpuMorphTerrainOctaves;
  const morphTerrainSeed = config.gpgpuMorphTerrainSeed;
  // Terrain recipes + scatter grammar (Phase AI).
  const morphTerrainKind = config.gpgpuMorphTerrainKind;
  const morphTerrainTerraceSteps = config.gpgpuMorphTerrainTerraceSteps;
  // Terrain erosion (Phase AP) + its plane-mode gate.
  const morphTerrainErosionWater = config.gpgpuMorphTerrainErosionWater;
  const morphTerrainErosionDroplets = config.gpgpuMorphTerrainErosionDroplets;
  const morphTerrainErosionDeposit = config.gpgpuMorphTerrainErosionDeposit;
  const morphTerrainErosionThermal = config.gpgpuMorphTerrainErosionThermal;
  const morphTerrainErosionTalus = config.gpgpuMorphTerrainErosionTalus;
  const morphTerrainErosionThermalPasses = config.gpgpuMorphTerrainErosionThermalPasses;
  const morphTerrainErosionSeed = config.gpgpuMorphTerrainErosionSeed;
  // Erosion mask (Phase 20 stage 3).
  const morphTerrainErosionMaskMode = config.gpgpuMorphTerrainErosionMaskMode;
  const morphTerrainErosionMaskStrength = config.gpgpuMorphTerrainErosionMaskStrength;
  const morphTerrainErosionMaskInvert = config.gpgpuMorphTerrainErosionMaskInvert;
  const morphTerrainErosionMaskLow = config.gpgpuMorphTerrainErosionMaskLow;
  const morphTerrainErosionMaskHigh = config.gpgpuMorphTerrainErosionMaskHigh;
  const morphTerrainErosionMaskDrawnGrid = config.gpgpuMorphTerrainErosionMaskDrawnGrid;
  // Debounce (Phase 20 stage 3): the morph rebake runs the
  // erosion sim synchronously, so ONLY the erosion parameters
  // (mask included) settle for a quiet period before a slider
  // drag rebakes. Every other bake input stays immediate, and
  // the settled values below are what the bake effect reads
  // and depends on.
  const morphTerrainErosionSettled = useDebouncedValue(
    {
      water: morphTerrainErosionWater,
      droplets: morphTerrainErosionDroplets,
      deposit: morphTerrainErosionDeposit,
      thermal: morphTerrainErosionThermal,
      talus: morphTerrainErosionTalus,
      thermalPasses: morphTerrainErosionThermalPasses,
      seed: morphTerrainErosionSeed,
      mask: {
        mode: morphTerrainErosionMaskMode,
        strength: morphTerrainErosionMaskStrength,
        invert: morphTerrainErosionMaskInvert,
        low: morphTerrainErosionMaskLow,
        high: morphTerrainErosionMaskHigh,
        drawnGrid: morphTerrainErosionMaskDrawnGrid,
      },
    },
    TERRAIN_EROSION_DEBOUNCE_MS,
    (e) => JSON.stringify(e),
  );
  const morphTerrainTunnel = config.gpgpuTerrainMeshTunnel;
  const morphScatterEnabled = config.gpgpuMorphScatterEnabled;
  const morphScatterDensity = config.gpgpuMorphScatterDensity;
  const morphScatterHeightMin = config.gpgpuMorphScatterHeightMin;
  const morphScatterHeightMax = config.gpgpuMorphScatterHeightMax;
  const morphScatterSlopeMax = config.gpgpuMorphScatterSlopeMax;
  const morphScatterAlignNormal = config.gpgpuMorphScatterAlignNormal;
  const morphScatterSpecies = config.gpgpuMorphScatterSpecies;
  // Scatter finishing (Phase AX).
  const morphScatterScaleRandom = config.gpgpuMorphScatterScaleRandom;
  const morphScatterRotRandom = config.gpgpuMorphScatterRotRandom;
  const morphScatterBend = config.gpgpuMorphScatterBend;
  // PCG rule graph (Phase 18 stage 3): bake inputs like the above.
  const morphPcgGraphEnabled = config.gpgpuPcgGraphEnabled;
  const morphPcgGraphData = config.gpgpuPcgGraphData;
  const morphPathMode = config.gpgpuMorphPathMode;
  const morphTextOnPathEnabled = config.gpgpuMorphTextOnPathEnabled;
  const morphTextOnPathDelay = config.gpgpuMorphTextOnPathDelay;
  const morphTextOnPathSize = config.gpgpuMorphTextOnPathSize;
  // Vertical text on path (Phase 17): a bake input like the
  // switches above — toggling it re-bakes the path text.
  const morphTextOnPathVertical = config.gpgpuMorphTextOnPathVertical;
  const morphPathWriteOnStart = config.gpgpuMorphPathWriteOnStart;
  const morphPathWriteOnEnd = config.gpgpuMorphPathWriteOnEnd;
  const morphPathTaper = config.gpgpuMorphPathTaper;
  const morphPathTaperShape = config.gpgpuMorphPathTaperShape;
  const morphPathSubpathMode = config.gpgpuMorphPathSubpathMode;
  const morphStampSpacing = config.gpgpuMorphStampSpacing;
  const morphStampSize = config.gpgpuMorphStampSize;
  const morphStampShape = config.gpgpuMorphStampShape;
  const morphStampAlign = config.gpgpuMorphStampAlign;
  // Path offset / glyph deform / contour (Phase AM).
  const morphPathOffset = config.gpgpuMorphPathOffset;
  const morphGlyphScale = config.gpgpuMorphTextOnPathGlyphScale;
  const morphGlyphRotate = config.gpgpuMorphTextOnPathGlyphRotate;
  const morphGlyphFade = config.gpgpuMorphTextOnPathGlyphFade;
  const morphContourSource = config.gpgpuMorphContourSource;
  const morphContourThreshold = config.gpgpuMorphContourThreshold;
  // Polygon sides / path jitter (Phase AW).
  const morphPolygonSides = config.gpgpuMorphPolygonSides;
  const morphPathJitter = config.layer1LineJitterPaths ? config.layer1LineJitter : 0;
  // Freestyle keys (render family): the extraction inputs
  // of the freestyle target, captured like the polygon
  // sides so a change re-runs this bake.
  const morphFreestyleCreaseAngle = config.gpgpuFreestyleCreaseAngle;
  const morphFreestyleSilhouette = config.gpgpuFreestyleSilhouette;
  const morphFreestyleCrease = config.gpgpuFreestyleCrease;
  const morphFreestyleBorder = config.gpgpuFreestyleBorder;
  const morphDisperseAmount = config.gpgpuMorphDisperseAmount;
  const morphDisperseDirection = config.gpgpuMorphDisperseDirection;
  const morphTwistAmount = config.gpgpuMorphTwistAmount;
  const morphTwistAxis = config.gpgpuMorphTwistAxis;
  const morphFractalAmount = config.gpgpuMorphFractalAmount;
  const morphFractalFrequency = config.gpgpuMorphFractalFrequency;
  const morphFractalEvolution = config.gpgpuMorphFractalEvolution;
  const morphMaskMode = config.gpgpuMaskMode;
  const morphMaskMap = config.gpgpuMaskMap;
  const morphMaskWidth = config.gpgpuMaskMapWidth;
  const morphMaskHeight = config.gpgpuMaskMapHeight;
  const morphMaskThreshold = config.gpgpuMaskThreshold;
  const morphMaskInvert = config.gpgpuMaskInvert;
  const attrCloudVersion = attrCloud?.version ?? 0;
  useEffect(() => {
    morphTexRef.current?.dispose();
    morphTexRef.current = null;
    morphNormalTexRef.current?.dispose();
    morphNormalTexRef.current = null;
    const wantEmitCloud = emitSourceKind === 'morph';
    if (!morphEnabled && !wantEmitCloud) return;
    let mediaMap: MorphMediaMap | null = null;
    if (morphTarget === 'text') {
      const map = extractTextLumaMap(
        morphText,
        128,
        128,
        morphTextFont,
        morphTextWeight,
        morphTextSize,
        morphTextPadding,
        morphTextInvert,
        {
          vertical: morphTextVertical,
          columnLength: morphTextColumnLength,
          columnGap: morphTextColumnGap,
          letterSpacing: morphTextLetterSpacing,
          kinsoku: morphTextKinsoku,
          yakumono: morphTextYakumono,
          tatechuyoko: morphTextTateChuYoko,
          ruby: morphTextRuby,
          pageEnabled: morphTextPageEnabled,
          columnBalance: morphTextColumnBalance,
          pageIndex: morphTextPageIndex,
        },
      );
      mediaMap = { map, width: 128, height: 128 };
    } else if (morphTarget === 'image' && morphNoiseMapEnabled) {
      // Phase 15 (TD §1): mirror of buildMorphBakeData — the
      // noise field's static slice supplies the bake, taking
      // precedence over a registered media map when enabled.
      mediaMap = { map: getNoiseFieldLuma(config, 128), width: 128, height: 128 };
    } else if (morphTarget === 'image' && morphMediaMap.length > 0 && morphMediaWidth > 0 && morphMediaHeight > 0) {
      mediaMap = { map: morphMediaMap, width: morphMediaWidth, height: morphMediaHeight };
    }
    // svg (Pro-2): re-sample the imported SVG source text into its
    // outline point cloud; null (no usable geometry) falls back to the
    // shell inside the bake, exactly like a missing media map.
    const svgPoints = morphTarget === 'svg' ? sampleSvgPointCloud(morphSvgSource) : null;
    // Path geometry (Phase S): parsed only when a path mode is on;
    // mode 'off' never reaches the path branch inside the bake.
    const pathGeometry = morphTarget === 'svg' && morphPathMode !== 'off'
      ? parseSvgPathGeometry(morphSvgSource)
      : null;
    // Text on path (Phase AF2): same shared builder the WebGPU
    // bake builder uses, from this effect's captured values.
    const textOnPath = buildTextOnPathOption({
      target: morphTarget,
      enabled: morphTextOnPathEnabled,
      pathMode: morphPathMode,
      text: morphText,
      fontFamily: morphTextFont,
      weight: morphTextWeight,
      size: morphTextSize,
      padding: morphTextPadding,
      invert: morphTextInvert,
      delay: morphTextOnPathDelay,
      glyphSize: morphTextOnPathSize,
      glyphScale: morphGlyphScale,
      glyphRotate: morphGlyphRotate,
      glyphFade: morphGlyphFade,
      // Vertical text on path (Phase 17): same shared builder
      // inputs as the WebGPU path above.
      vertical: morphTextOnPathVertical,
      columnLength: morphTextColumnLength,
      adjustments: {
        kinsoku: morphTextKinsoku,
        tatechuyoko: morphTextTateChuYoko,
        ruby: morphTextRuby,
      },
    });
    // Contour target (Phase AM): the shared builder reads the
    // live config; the captured contour source / threshold are
    // in this effect's dependency list, so a change re-runs the
    // bake exactly like the other option builders.
    const contourGeometry = buildContourGeometryOption(config);
    // Freestyle target (render family): shared builder in
    // lib/freestyleEdges.ts — non-null only for that target.
    const freestylePoints = buildFreestylePointsOption(config);
    // obj (Phase J, modes + normals in Phase O): re-sample the
    // imported OBJ source text in the selected mode; null (no usable
    // geometry) falls back to the shell inside the bake, exactly like
    // a missing media map. The 'surface' mode's points are
    // bit-identical to the Phase J sampler; the parallel normal cloud
    // feeds the companion normal texture below.
    // SDF expression fill (Forma phase 1): same rule as the
    // shared builder above — the expression feeds this slot
    // while its fill key is on and it parses.
    const sdfExprFillSample = morphSdfExprFillEnabled
      ? sampleSdfExpressionFill(morphSdfExprSource)
      : null;
    const objSample = sdfExprFillSample ?? (morphTarget === 'obj'
      || (morphTarget === 'svg' && morphPathMode === 'stamp' && morphStampShape === 'obj')
      ? sampleObjPointCloudWithNormals(morphObjSource, morphObjSampleMode) : null);
    const objPoints = objSample ? objSample.points : null;
    const objNormals = objSample ? objSample.normals : null;
    // Fragment restore (Phase 20 stage 1): the triple gate —
    // restore key on (this block), rigid solver on (rigidEnabled
    // gates the resolution), exact signature match (owned by
    // resolveFragmentRestore against the signature THIS bake
    // will publish). A rejection is kept as an explicit status
    // and published with the bake so the panel can show why;
    // the bake itself then runs the legacy sites division.
    const bakeSignature = (() => {
      const rf = rigidFractureOptionFromConfig(config);
      return {
        sourceTarget: morphTarget,
        particleCount: texSize * texSize,
        cells: rf.cells,
        fractureSeed: rf.seed,
        gap: rf.gap,
      };
    })();
    const fragmentRestoreGate = resolveFragmentRestoreGate({
      restoreEnabled: fragmentRestoreEnabled,
      rigidEnabled,
      savedJson: fragmentCollectionJson,
      signature: bakeSignature,
    });
    const fragmentRestoreAssignment = fragmentRestoreGate.assignment;
    const { data, normalData, fractureCells, speciesData, fragmentRestoreApplied } = buildGpgpuMorphTargetDataWithNormals({
      texSize,
      target: morphTarget,
      worldScale: morphScale * morphBounceRadius * 0.48,
      jitter: morphJitter,
      seed: morphSeed,
      mediaMap,
      svgPoints,
      pathGeometry,
      path: {
        mode: morphPathMode,
        writeOnStart: morphPathWriteOnStart,
        writeOnEnd: morphPathWriteOnEnd,
        taper: morphPathTaper,
        taperShape: morphPathTaperShape,
        subpathMode: morphPathSubpathMode,
        stampSpacing: morphStampSpacing,
        stampSize: morphStampSize,
        stampShape: morphStampShape,
        stampAlign: morphStampAlign,
        // Path offset (Phase AM): 0 = the authored geometry.
        offset: morphPathOffset,
      },
      textOnPath,
      contourGeometry,
      // Polygon target + path jitter (Phase AW).
      polygonSides: morphPolygonSides,
      pathJitter: morphPathJitter,
      // Voronoi fracture (Phase AG): same shared option builder
      // as the WebGPU bake (buildMorphBakeData above).
      fracture: fractureOptionFromConfig(config),
      // Rigid bodies (Phase AU): while the solver is enabled the
      // bake also yields the fracture cell table the CPU solver
      // binds to (division from the fracture keys; gap follows
      // the fracture's own enable, so the offsets match the
      // produced cloud). Null while disabled — no cell data is
      // computed and the bake is untouched.
      rigidFracture: rigidEnabled ? rigidFractureOptionFromConfig(config) : null,
      // Fragment restore (Phase 20 stage 1): the resolved saved
      // assignment, or null (legacy sites division, bit-identical).
      fragmentRestore: fragmentRestoreAssignment ? { assignment: fragmentRestoreAssignment } : null,
      form: {
        disperseAmount: morphDisperseAmount,
        disperseDirection: morphDisperseDirection,
        twistAmount: morphTwistAmount,
        twistAxis: morphTwistAxis,
        fractalAmount: morphFractalAmount,
        fractalFrequency: morphFractalFrequency,
        fractalEvolution: morphFractalEvolution,
      },
      objPoints,
      objNormals,
      freestylePoints,
      // Replica grammar (Phase K): count 1 reproduces the legacy
      // bake exactly; higher counts split the same point budget into
      // offset copies (see lib/gpgpuMorphTargets.ts).
      replica: {
        count: morphReplicaCount,
        spacing: morphReplicaSpacing,
        axis: morphReplicaAxis,
        rotationDeg: morphReplicaRotation,
        scaleStep: morphReplicaScaleStep,
        phaseStepDeg: morphReplicaPhaseStep,
      },
      // Terrain (Phase L): only read by the bake when the target is
      // 'terrain'; the field is a pure function of these + the seed.
      terrain: {
        amplitude: morphTerrainAmplitude,
        frequency: morphTerrainFrequency,
        octaves: morphTerrainOctaves,
        seed: morphTerrainSeed,
        // Terrain recipes (Phase AI): 'fbm' is the legacy field.
        kind: morphTerrainKind,
        terraceSteps: morphTerrainTerraceSteps,
        // Terrain erosion (Phase AP): stripped in tunnel mode.
        // Phase 20 stage 3: the debounced (settled) values.
        erosion: morphTerrainTunnel ? undefined : morphTerrainErosionSettled,
      },
      // Terrain scatter grammar (Phase AI): top-level bake
      // option, same assembly as the shared builder above.
      scatter: morphScatterEnabled ? {
        density: morphScatterDensity,
        heightMin: morphScatterHeightMin,
        heightMax: morphScatterHeightMax,
        slopeMax: morphScatterSlopeMax,
        alignNormal: morphScatterAlignNormal,
        species: morphScatterSpecies,
        scaleRandom: morphScatterScaleRandom,
        rotRandom: morphScatterRotRandom,
        bend: morphScatterBend,
        pcgGraphEnabled: morphPcgGraphEnabled,
        pcgGraphData: morphPcgGraphData,
      } : null,
      // Raster mask (Phase X): same option the shared bake builder
      // assembles, from the effect's own captured values.
      mask: morphMaskMode !== 'off' && morphMaskMap.length > 0 && morphMaskWidth > 0 && morphMaskHeight > 0
        ? {
          map: { map: morphMaskMap, width: morphMaskWidth, height: morphMaskHeight },
          mode: morphMaskMode,
          threshold: morphMaskThreshold,
          invert: morphMaskInvert,
        }
        : null,
      // Attribute point cloud (Phase AK): same store read the
      // shared builder performs; the cloud version is in this
      // effect's deps so registering a cloud re-bakes the target.
      dataPoints: morphTarget === 'data'
        ? getAttrPointCloud()?.unitPositions ?? null
        : null,
    });
    if (!morphEnabled) {
      // Emission-cloud-only bake (stage 2, E3): morph is off,
      // so nothing else is published — no species, no WebGPU
      // sync, no rigid build. The cloud texture alone is the
      // deliverable; its cleanup mirrors the morph texture's
      // identity-checked discipline.
      const cloudTex = new THREE.DataTexture(data, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      cloudTex.needsUpdate = true;
      emitCloudTexRef.current = cloudTex;
      return () => {
        cloudTex.dispose();
        if (emitCloudTexRef.current === cloudTex) emitCloudTexRef.current = null;
      };
    }
    // Live fracture (Grammar 2.0 stage 1, fracture
    // consumption): OR composition with the static option the
    // bake above received — while the static fracture is
    // enabled the bake has already fractured the whole cloud
    // and the live path adds nothing; while it is off, the
    // fractured union (the gate's live set and the baked
    // rules' set) is composited in with the
    // fracture keys' cells / seed / gap (the bake's own
    // transform, restricted to the triggered particles).
    // Suppressed while the rigid solver is enabled: the
    // solver owns its division (its cell table is computed
    // inside the bake from the pre-transform cloud), the same
    // suppression discipline as the live kill's. With an
    // empty union (no live fracture rule, or none fired yet)
    // this block changes nothing.
    const liveFracturedSet = liveFractureGateRef.current?.fractured;
    // Baked fracture rules (unit RULE-FRACTURE): the baked
    // grammar's fracture action, evaluated over the pristine
    // attribute bake the attribute effect published (frame-0
    // state — the baked grammar's own inputs). Its matched
    // set joins the union below; with no fracture rule, or
    // no published bake of this size yet, it contributes
    // nothing and the composition is the live one alone.
    let bakedFracturedSet: ReadonlySet<number> | null = null;
    if (particleRulesHaveAction(config.gpgpuParticleRules ?? '', 'fracture')) {
      const lastBake = getLastAttrBake();
      if (lastBake && lastBake.texSize === texSize && initDataRef.current) {
        const sink = new Set<number>();
        applyParticleRulesToBake({
          rules: resolveParticleRules(config.gpgpuParticleRules ?? ''),
          groupDefs: parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
          attrData: lastBake.data,
          extData: getLastAttrBakeExt()?.data ?? null,
          count: texSize * texSize,
          names: config.gpgpuAttrNames,
          names2: config.gpgpuAttrNames2,
          posData: initDataRef.current.posData,
          velData: initDataRef.current.velData,
          ageMax: config.gpgpuAgeMax,
          bounceRadius: config.gpgpuBounceRadius,
          colorSlots: null,
          fractureSet: sink,
        });
        bakedFracturedSet = sink;
      }
    }
    const fracturedUnion = (liveFracturedSet && liveFracturedSet.size > 0)
      || (bakedFracturedSet && bakedFracturedSet.size > 0)
      ? new Set([...(liveFracturedSet ?? []), ...(bakedFracturedSet ?? [])])
      : null;
    if (!rigidEnabled && fracturedUnion) {
      const liveFracture = resolveLiveFractureBake(config, fracturedUnion);
      if (liveFracture.source === 'live' && liveFracture.options) {
        applyLiveFractureComposite(data, texSize * texSize, fracturedUnion, liveFracture.options);
      }
    }
    // Fragment collection (Phase 17 stage 4): publish this bake's
    // cell table so the panel can save the current division as a
    // named asset. Write-only metadata — nothing in the bake, the
    // solver or the renderer reads it back, so an unsaved /
    // unused collection leaves every routing untouched.
    if (fractureCells) {
      // Fragment restore (Phase 20 stage 1): while the restore
      // key was on for this bake, publish the outcome with the
      // bake — applied only when the builder confirms the
      // assignment actually drove the division; a resolution
      // that passed but could not be applied is reported as a
      // rejection, never silently.
      let restoreStatus: FragmentRestoreStatus | undefined;
      if (fragmentRestoreGate.status) {
        if (fragmentRestoreApplied) {
          restoreStatus = { state: 'applied' };
        } else if (fragmentRestoreGate.status.state === 'rejected') {
          restoreStatus = fragmentRestoreGate.status;
        } else {
          // The gate passed the assignment but the builder
          // could not drive the division with it — reported,
          // never silent.
          restoreStatus = {
            state: 'rejected',
            reason: 'assignment-undecodable',
            detail: 'saved assignment could not be applied to this bake',
          };
        }
      }
      publishFragmentBake({
        cellData: fractureCells,
        signature: bakeSignature,
        restore: restoreStatus,
      });
    }
    // Species channel (Phase 16 stage 5): same publish as the
    // shared builder — the foliage split reads this bake.
    setBakedSpeciesData(
      speciesData,
      texSize,
      morphScatterEnabled
        ? Math.max(1, Math.min(4, Math.floor(morphScatterSpecies) || 1))
        : 1,
    );
    const tex = new THREE.DataTexture(data, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    morphTexRef.current = tex;
    // Emission cloud (stage 2, E3): the same baked cloud is
    // published as the respawn's emission source — a separate
    // DataTexture over the same data (the morph texture's
    // lifetime is the morph system's; the cloud's is the
    // emitter's, and each is disposed independently).
    let emitCloudTex: THREE.DataTexture | null = null;
    if (wantEmitCloud) {
      emitCloudTex = new THREE.DataTexture(data, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      emitCloudTex.needsUpdate = true;
      emitCloudTexRef.current = emitCloudTex;
    }
    // Phase R: keep the WebGPU morph buffer in sync with the bake.
    // (If the WebGPU state does not exist yet, its init path bakes
    // the same data itself via buildMorphBakeData.)
    if (webgpuStateRef.current) {
      updateWebGPUMorphData(webgpuStateRef.current, data);
      // Phase X3: the companion normals are rebuilt by the same
      // bake, so they are pushed to the WGSL pass alongside.
      updateWebGPUMorphNormalData(webgpuStateRef.current, normalData);
    }
    // Companion normal texture (Phase O): same texel layout as the
    // morph target texture; xyz is a unit direction (not scaled).
    const normalTex = new THREE.DataTexture(normalData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    normalTex.needsUpdate = true;
    morphNormalTexRef.current = normalTex;
    // Rigid bodies (Phase AU): build the solver + supply
    // textures from the bake's cell table. Rebuilt with every
    // bake (the "reset = re-bake" rule the Vellum grid follows),
    // so the solver's initial placement is always the current
    // cloud. Absent cell data (solver off) leaves all refs null.
    let rigidCellTex: THREE.DataTexture | null = null;
    let rigidBodyTex: THREE.DataTexture | null = null;
    let rigidClusterLutTex: THREE.DataTexture | null = null;
    if (rigidEnabled && fractureCells) {
      const cellData = new Float32Array(texSize * texSize * 4);
      for (let i = 0; i < texSize * texSize; i++) {
        cellData[i * 4] = fractureCells.localOffsets[i * 3];
        cellData[i * 4 + 1] = fractureCells.localOffsets[i * 3 + 1];
        cellData[i * 4 + 2] = fractureCells.localOffsets[i * 3 + 2];
        cellData[i * 4 + 3] = fractureCells.assignment[i];
      }
      rigidCellTex = new THREE.DataTexture(cellData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      rigidCellTex.needsUpdate = true;
      rigidCellTexRef.current = rigidCellTex;
      const resolved = resolveRigid(config);
      rigidSolverRef.current = createRigidSolver(fractureCells, {
        glueEnabled: resolved.glueEnabled,
        startSleeping: resolved.startSleeping,
        // XPBD joints + OBB shapes (Phase 20 stage 1): both are
        // build-time state, resolved through the same
        // resolveRigid call as the legacy keys. Off builds
        // neither (legacy state shape).
        jointEnabled: resolved.jointEnabled,
        jointCompliance: resolved.jointCompliance,
        jointBreakThreshold: resolved.jointBreakThreshold,
        // Anchored joints (UE5 #35 G-C): build-time state from
        // the same resolveRigid call. Off builds centre joints
        // verbatim.
        jointAnchors: resolved.jointAnchors,
        jointAngleLimitRad: resolved.jointAngleLimitRad,
    jointAuthored: resolved.jointAuthored,
        convexEnabled: resolved.convexEnabled,
        // U3-2 (U-05 / U-10 / U-12): the enumerated shape kind
        // and the table's provenance ride the same resolve.
        // The restore route is a REGENERATION source and is
        // labelled apart from the generation routes.
        convexShape: resolved.convexMode === 'hull' ? 'hull' : 'obb',
        generationSource: fragmentRestoreApplied ? 'fragment-restore' : 'voronoi-sites',
      });
      const bodyData = new Float32Array(RIGID_BODY_TEX_WIDTH * RIGID_BODY_TEX_HEIGHT * 4);
      writeRigidBodyTexture(rigidSolverRef.current, bodyData);
      rigidBodyDataRef.current = bodyData;
      rigidBodyTex = new THREE.DataTexture(bodyData, RIGID_BODY_TEX_WIDTH, RIGID_BODY_TEX_HEIGHT, THREE.RGBAFormat, THREE.FloatType);
      rigidBodyTex.needsUpdate = true;
      rigidBodyTexRef.current = rigidBodyTex;
      // Cluster colour LUT (Phase 20 stage 1): built only while
      // the colour key is on — the per-body cluster colours of
      // THIS bake's cell table (static, bake-time clusters).
      if (rigidClusterColorEnabled) {
        const lutData = buildBodyClusterColorLut(fractureCells);
        rigidClusterLutTex = new THREE.DataTexture(lutData, RIGID_CLUSTER_COLOR_COUNT, 1, THREE.RGBAFormat, THREE.FloatType);
        rigidClusterLutTex.needsUpdate = true;
        rigidClusterLutTexRef.current = rigidClusterLutTex;
      }
    }
    return () => {
      tex.dispose();
      if (morphTexRef.current === tex) morphTexRef.current = null;
      normalTex.dispose();
      if (morphNormalTexRef.current === normalTex) morphNormalTexRef.current = null;
      if (emitCloudTex) {
        emitCloudTex.dispose();
        if (emitCloudTexRef.current === emitCloudTex) emitCloudTexRef.current = null;
      }
      if (rigidCellTex) {
        rigidCellTex.dispose();
        if (rigidCellTexRef.current === rigidCellTex) rigidCellTexRef.current = null;
      }
      if (rigidBodyTex) {
        rigidBodyTex.dispose();
        if (rigidBodyTexRef.current === rigidBodyTex) rigidBodyTexRef.current = null;
        rigidBodyDataRef.current = null;
        rigidSolverRef.current = null;
      }
      if (rigidClusterLutTex) {
        rigidClusterLutTex.dispose();
        if (rigidClusterLutTexRef.current === rigidClusterLutTex) rigidClusterLutTexRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Field-level deps are intentional: the body passes the whole config to each builder, but the re-bake conditions are limited to the fields extracted above (depending on the whole config would re-bake on every settings change)
  }, [
    texSize,
    morphEnabled,
    emitSourceKind,
    morphTarget,
    morphScale,
    morphJitter,
    morphSeed,
    morphBounceRadius,
    config.gpgpuParticleRules,
    morphText,
    morphTextFont,
    morphTextWeight,
    morphTextSize,
    morphTextPadding,
    morphTextInvert,
    morphTextVertical,
    morphTextColumnLength,
    morphTextColumnGap,
    morphTextLetterSpacing,
    morphTextKinsoku,
    morphTextYakumono,
    morphTextTateChuYoko,
    morphTextRuby,
    morphTextPageEnabled,
    morphTextColumnBalance,
    morphTextPageIndex,
    morphMediaMap,
    morphMediaWidth,
    morphMediaHeight,
    morphNoiseMapEnabled,
    morphNoiseSignature,
    morphSvgSource,
    morphObjSource,
    morphObjSampleMode,
    morphSdfExprFillEnabled,
    morphSdfExprSource,
    morphReplicaCount,
    morphReplicaSpacing,
    morphReplicaAxis,
    morphReplicaRotation,
    morphReplicaScaleStep,
    morphReplicaPhaseStep,
    morphTerrainAmplitude,
    morphTerrainFrequency,
    morphTerrainOctaves,
    morphTerrainSeed,
    morphTerrainKind,
    morphTerrainTerraceSteps,
    morphTerrainErosionSettled,
    morphTerrainTunnel,
    morphScatterEnabled,
    morphScatterDensity,
    morphScatterHeightMin,
    morphScatterHeightMax,
    morphScatterSlopeMax,
    morphScatterAlignNormal,
    morphScatterSpecies,
    morphScatterScaleRandom,
    morphScatterRotRandom,
    morphScatterBend,
    morphPcgGraphEnabled,
    morphPcgGraphData,
    morphPathMode,
    morphTextOnPathEnabled,
    morphTextOnPathDelay,
    morphTextOnPathSize,
    morphTextOnPathVertical,
    morphPathWriteOnStart,
    morphPathWriteOnEnd,
    morphPathTaper,
    morphPathTaperShape,
    morphPathSubpathMode,
    morphStampSpacing,
    morphStampSize,
    morphStampShape,
    morphStampAlign,
    morphPathOffset,
    morphGlyphScale,
    morphGlyphRotate,
    morphGlyphFade,
    morphContourSource,
    morphContourThreshold,
    morphPolygonSides,
    morphPathJitter,
    morphFreestyleCreaseAngle,
    morphFreestyleSilhouette,
    morphFreestyleCrease,
    morphFreestyleBorder,
    morphDisperseAmount,
    morphDisperseDirection,
    morphTwistAmount,
    morphTwistAxis,
    morphFractalAmount,
    morphFractalFrequency,
    morphFractalEvolution,
    morphMaskMode,
    morphMaskMap,
    morphMaskWidth,
    morphMaskHeight,
    morphMaskThreshold,
    morphMaskInvert,
    // Rigid bodies (Phase AU): solver switches + the fracture
    // division keys are bake inputs while the solver is enabled.
    rigidEnabled,
    rigidGlueEnabled,
    rigidStartSleeping,
    rigidJointEnabled,
    rigidJointCompliance,
    rigidJointBreakThreshold,
    rigidJointAnchorEnabled,
    rigidJointAngleLimitDeg,
    rigidJointAuthored,
    rigidConvexEnabled,
    rigidClusterColorEnabled,
    fragmentRestoreEnabled,
    fragmentCollectionJson,
    morphFractureEnabled,
    morphFractureCells,
    morphFractureSeed,
    morphFractureGap,
    // Live fracture consumption: an activation (or a reset
    // that clears one) re-bakes with the gate's union.
    liveFractureVersion,
    attrCloudVersion,
  ]);

  // Bitmap emission cloud (stage 2, E3): while the emission
  // source is 'bitmap', the cloud is built from the layer-2
  // media luma map by the ported CPU sampler law
  // (lib/gpgpuEmissionSource.ts) and published as a texture
  // for the respawn's cloud variant. A dedicated effect in
  // the morph effect's pattern (identity-checked cleanup),
  // keyed by exactly the cloud's inputs; while the source is
  // anything else it publishes nothing.
  const emitBitmapThreshold = config.gpgpuEmitBitmapThreshold;
  const emitBitmapDepth = config.gpgpuEmitBitmapDepth;
  const emitBitmapInvert = config.gpgpuEmitBitmapInvert;
  useEffect(() => {
    if (emitSourceKind !== 'bitmap') return;
    const bitmap = resolveBitmapEmission(config);
    const data = buildBitmapEmissionCloud({
      map: config.layer2MediaLumaMap,
      width: config.layer2MediaMapWidth,
      height: config.layer2MediaMapHeight,
      threshold: bitmap.threshold,
      depth: bitmap.depth,
      invert: bitmap.invert,
      count: texSize * texSize,
      seed: config.gpgpuSeed,
      worldScale: config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48,
    });
    const tex = new THREE.DataTexture(data, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    emitCloudTexRef.current = tex;
    return () => {
      tex.dispose();
      if (emitCloudTexRef.current === tex) emitCloudTexRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Field-level deps are intentional: limited to the cloud inputs only (same discipline as the morph effect)
  }, [
    texSize,
    emitSourceKind,
    config.gpgpuSeed,
    config.gpgpuBounceRadius,
    config.gpgpuMorphScale,
    config.layer2MediaLumaMap,
    config.layer2MediaMapWidth,
    config.layer2MediaMapHeight,
    emitBitmapThreshold,
    emitBitmapDepth,
    emitBitmapInvert,
  ]);

  // Shape stack emission (SHAPE-STACK-WIRE): while the source
  // is 'stack', the respawn cloud is the stack's resolved
  // point set, published with the bitmap effect's discipline
  // (identity-checked cleanup, keyed by exactly the cloud's
  // inputs). The bake-side cloud above comes from the same
  // builder, so the two cannot drift apart. An unresolvable
  // stack (unparseable description, or a text source before
  // its session font is loaded) publishes nothing and the
  // reason is logged, never silently dropped.
  const emitStackRaw = config.gpgpuShapeStack;
  const emitStackGraphAssets = config.gpgpuShapeGraphAssets;
  const emitStackCurveAssets = config.gpgpuCurveAssets;
  useEffect(() => {
    if (emitSourceKind !== 'stack') return;
    const { cloud, reason } = buildStackEmissionCloud(config, texSize * texSize);
    if (!cloud) {
      console.warn(`[shape-stack] respawn cloud not published: ${reason ?? 'unresolvable stack'}`);
      return;
    }
    const tex = new THREE.DataTexture(cloud, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    emitCloudTexRef.current = tex;
    return () => {
      tex.dispose();
      if (emitCloudTexRef.current === tex) emitCloudTexRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- フィールド単位の依存が意図的: 雲の入力だけに限る（ビットマップ effect と同じ規律）
  }, [
    texSize,
    emitSourceKind,
    config.gpgpuSeed,
    config.gpgpuBounceRadius,
    config.gpgpuMorphScale,
    emitStackRaw,
    emitStackGraphAssets,
    emitStackCurveAssets,
  ]);

  // Placement emission (PLACEMENT-WIRE): while the source is
  // 'placement', the respawn cloud is the placement grammar's
  // resolved point set, published with the bitmap effect's
  // discipline. The bake-side cloud above comes from the
  // same builder, so the two cannot drift apart. An
  // unresolvable placement publishes nothing and the reason
  // is logged, never silently dropped.
  const emitPlacementRaw = config.gpgpuPlacement;
  useEffect(() => {
    if (emitSourceKind !== 'placement') return;
    const { cloud, reason } = buildPlacementEmissionCloud(config, texSize * texSize);
    if (!cloud) {
      console.warn(`[placement] respawn cloud not published: ${reason ?? 'unresolvable placement'}`);
      return;
    }
    const tex = new THREE.DataTexture(cloud, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    emitCloudTexRef.current = tex;
    return () => {
      tex.dispose();
      if (emitCloudTexRef.current === tex) emitCloudTexRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- フィールド単位の依存が意図的: 雲の入力だけに限る（ビットマップ effect と同じ規律）
  }, [
    texSize,
    emitSourceKind,
    config.gpgpuSeed,
    emitPlacementRaw,
  ]);

  // Named point attributes (Phase AK): the attribute texture is
  // baked ONLY while at least one consumer (draw size / brightness,
  // velocity force drive, group gate) is active — otherwise the
  // ref stays null, the passes resolve every attribute uniform
  // off, and the legacy path runs verbatim at zero cost. The bake
  // is a pure function of the seeded initial data, the morph bake
  // (for the 'target' source, rebuilt through the shared builder)
  // and the registered point cloud (for 'data'), keyed by a
  // signature of exactly those inputs. Declared after the main
  // and morph effects so a reseed's fresh initial arrays are in
  // initDataRef before this runs (declaration order).
  const attrConsumers = resolveAttrConsumers(config);
  const attrNamesKey = normalizeAttrNames(config.gpgpuAttrNames).join(',');
  const attrSourcesKey = normalizeAttrSources(config.gpgpuAttrSources).join(',');
  // Bake-time arithmetic (Phase BI): the expressions are bake
  // inputs exactly like the names / sources, so they join the
  // rebake signature (JSON-encoded — expressions may contain
  // any separator character).
  const attrExprsKey = attrExprsKeyOf(config.gpgpuAttrExprs);
  // Density (Phase 22 stage 1): the SPH scale keys are bake
  // inputs only while an expression reads den, so legacy
  // signatures stay untouched otherwise.
  const attrDenKey = attrExprsReferenceDensity(
    config.gpgpuAttrExprs, config.gpgpuAttrNames, config.gpgpuAttrNames2,
  ) ? `${config.gpgpuSphRadius}/${config.gpgpuSphRestDensity}` : '';
  // Particle rules (G10 stage 1): an effective rule list is an
  // attribute consumer of its own — the bake must stand even
  // when no other consumer is on. Resolved here (component
  // layer) rather than inside resolveAttrConsumers, to keep
  // lib/gpgpuAttributes free of the import cycle.
  const particleRules = resolveParticleRulesWithSets(config.gpgpuParticleRules ?? '', config.gpgpuRuleSets ?? '');
  // Live particle rules (Grammar 2.0 stage 1): the REP is an
  // attribute consumer of its own, by the same reasoning as
  // the baked list above — it reads the final attribute
  // texture (the scene's simAttrTex), so the bake must stand
  // whenever the REP stands. Resolved through the shared
  // predicate with the scene's own build options, so the
  // standing condition is the fragment test itself. Without
  // it a live-rules-only config leaves attrTexRef null, the
  // scene suppresses the REP run on the null texture, and
  // live rules silently never evaluate (real-GPU gate
  // finding, C group).
  // G3-9 (review 2): the aggregate options, resolved
  // exactly as the scene resolves them for its own
  // fragment build — without them a rule list that only
  // references aggregate variables compiles to null here
  // and the bake (and with it the REP and set-attr) never
  // stands.
  const liveAggregateGraph = parsePipelineGraph(config.gpgpuPipelineGraph);
  const liveAggregateBindings = liveAggregateGraph
    ? collectPipelineAggregateBindings(liveAggregateGraph, normalizeAttrNames(config.gpgpuAttrNames)).bindings
    : [];
  const liveRepStands = liveRuleEvalStands(config.gpgpuParticleRulesLive ?? '', {
    names: config.gpgpuAttrNames,
    names2: config.gpgpuAttrNames2,
    groupDefs: parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
    densityAvailable: true,
    groupSplit: config.gpgpuRuleGroupSplitEnabled === true,
    aggregateBindings: liveAggregateBindings,
    aggregatesAvailable: liveAggregateBindings.length > 0,
  }) || predationRepStands(config, {
    names: config.gpgpuAttrNames,
    names2: config.gpgpuAttrNames2,
    groupDefs: parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
    densityAvailable: true,
    groupSplit: config.gpgpuRuleGroupSplitEnabled === true,
  }) || lifecycleRepStands(config, {
    names: config.gpgpuAttrNames,
    names2: config.gpgpuAttrNames2,
    groupDefs: parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
    densityAvailable: true,
    groupSplit: config.gpgpuRuleGroupSplitEnabled === true,
  });
  // Spawn inheritance (Grammar 2.0 stage 1, slice 1D-1): the
  // level-1 inheritance write is an attribute consumer of its
  // own, by the same reasoning as the rule lists above — it
  // reads the parent's slots out of the final attribute
  // texture (the scene's simAttrTex), and the passes suppress
  // the write while that texture is null. Resolved through
  // the shared predicate in lib/auxInherit (colour mix active
  // AND an aux mode selected — the exact conditions under
  // which the write can run and its product is read), so the
  // standing condition cannot drift from the consumption
  // side. Without it an inheritance-colour-only config leaves
  // attrTexRef null, the inheritance texture stays zero, and
  // children mix toward black instead of the parent's slots
  // (real-GPU gate finding, C4). The bake's data does not
  // depend on the inheritance keys, so — like liveRepStands —
  // only the standing switch changes, never the signature's
  // contents.
  const inheritAttrStands = auxInheritAttrBakeStands(config);
  // Field layers (Grammar 2.0 stage 2, B1): a layer naming an
  // attribute slot is an attribute consumer of its own — the
  // velocity pass reads the slot per particle to modulate the
  // layer weight, so the bake must stand while such a layer
  // has members. Resolved here (component layer) through the
  // shared predicate, like the rule lists above; the bake's
  // data does not depend on the field keys, so only the
  // standing switch changes.
  const fieldLayerAttrStands = fieldLayerSlotAttrActive(config);
  // Speed / drag / spin slot modulation (Grammar 2.0 stage 2,
  // B3): a B3 feature naming an attribute slot is an attribute
  // consumer of its own — the velocity tail / 'rel-drag' chunk
  // / spin pass read the slot per particle, so the bake must
  // stand while one is active with a slot. Same discipline as
  // the field layers above: only the standing switch changes.
  const b3AttrStands = b3SlotAttrActive(config);
  // Rule velocity effects (RULE-ACTION-GPU): the fx stage in
  // the scene runs against the final attribute texture (its
  // variable bindings read attribute slots), and the scene
  // suppresses the stage while that texture is null — so the
  // fx pass is an attribute consumer of its own, by the same
  // reasoning as the rule lists above. Resolved through the
  // scene's own predicate (fragments exist AND the R4
  // downgrade does not apply), so the standing condition
  // cannot drift from the consumption side. Without it an
  // fx-only config leaves attrTexRef null and the effects
  // silently never apply (column-11 item 1 finding, defect A).
  // The bake's data does not depend on the fx keys, so only
  // the standing switch changes.
  const ruleVelFxAttrStands = ruleVelEffectsActive(config);
  // Path follow attachment hold (PATH-FOLLOW, defect D
  // 2026-12-01): the hold reads the two reserved attribute
  // slots (arc / path) per particle in the velocity pass, so
  // it is an attribute consumer of its own — without this
  // term an attach-only configuration never stands the bake
  // and the hold silently cannot act (its enable in the
  // passes also requires the texture). The predicate is the
  // resolver's own attach resolution, the same value the
  // passes hand to the shader. Only the standing switch
  // changes; the bake's data does not depend on the hold's
  // keys.
  const pathFollowAttachAttrStands = resolvePathFollow(config).attach.active;
  // Orientation slot modulation (attr-consumer enumeration
  // crosscheck 2026-12-01, gap G): the orient pass reads
  // the final attribute texture for its slot modulation
  // (uAttrEnabled = !!attrTex && slot >= 0 in
  // GpgpuOrientPass), so it is an attribute consumer of
  // its own — without this term an orient + slot-only
  // configuration never stands the bake and the
  // modulation silently stays at coefficient 1 while the
  // orient channel itself works. The predicate mirrors
  // the consumption side: the channel stands and the
  // resolved slot is non-negative. Only the standing
  // switch changes; the bake's data does not depend on
  // the orient keys.
  const orientAttrStands = orientChannelActive(config) && resolveOrient(config).slot >= 0;
  // Sprite frame attr channel (attr-consumer enumeration
  // crosscheck 2026-12-01, gap H): in channel mode with
  // the 'attr' channel, the points vertex shader reads
  // the frame value from an attribute slot of the final
  // attribute texture — so the drive is an attribute
  // consumer of its own. Without this term a
  // sprite-frame-only configuration never stands the
  // bake and every particle silently stays on frame 0.
  // The predicate mirrors the consumption side (channel
  // variant stands, channel resolves to 'attr', slot
  // non-negative); the draw-side enable in
  // gpgpuVisualUpdates carries the same term, because
  // this consumer is gated at both doors. Only the
  // standing switch changes; the bake's data does not
  // depend on the sprite frame keys.
  const spriteFrameAttrStands = spriteFrameChannelActive(config)
    && resolveSpriteFrameDrive(config).channel === 'attr'
    && resolveSpriteFrameDrive(config).slot >= 0;
  // Field group gates (attr-consumer enumeration
  // crosscheck 2026-12-01, gap I): a field instance or
  // layer whose group gate resolves to a real gate makes
  // the velocity pass read the final attribute texture
  // (its uAttrEnabled already carries fieldGroupGateActive)
  // — so the gate is an attribute consumer of its own.
  // Without this term a gate-only configuration never
  // stands the bake and the gate silently cannot act.
  // The predicate is the field module's own resolution,
  // the same value the passes consult. The layer-slot
  // term above is a different condition (a layer naming
  // a slot) and does not cover this one. Only the
  // standing switch changes; the bake's data does not
  // depend on the field keys.
  const fieldGroupGateAttrStands = fieldGroupGateActive(config);
  // Local time table (attr-consumer enumeration
  // crosscheck 2026-12-01, gap J): while the table has
  // an effective entry, the velocity and position
  // passes read the final attribute texture to decide
  // each particle's group membership, and both passes
  // zero their table count while the texture is null —
  // so the table is an attribute consumer of its own.
  // Without this term a table-only configuration never
  // stands the bake and the whole table silently does
  // nothing. The predicate is the local-time module's
  // own variant resolution, the same value that stands
  // the shader variants. Only the standing switch
  // changes; the bake's data does not depend on the
  // local-time keys.
  const localTimeAttrStands = localTimeVariantActive(config);
  // CROWD-BEHAVIOR stage 2: the behaviour supply is baked
  // over the attribute data (group membership reads it), so
  // the bake stands while the supply stands.
  const crowdBehaviorAttrStands = crowdBehaviorSupplyStands(config);
  // Group display rules (family 7 remainder): the display
  // resolution is baked over the attribute data (group
  // membership reads it), so the bake stands while any
  // group carries an effective display rule.
  const groupDisplayAttrStands = groupDisplaySupplyStands(config);
  // WC-KI1 wiring: the DEM-kind designation (a group whose
  // materialId is the DEM kind name) is resolved over the
  // attribute bake like the crowd / display supplies, so the
  // bake stands while the designation stands.
  const demKindAttrStands = parseGpgpuGroups(config.gpgpuGroupsData ?? '')
    .some((d) => d.materialId === DEM_KIND_MATERIAL_ID);
  // G3-14: the path-asset steering slot is an attribute
  // consumer of its own (the asset chunks read it through
  // attrData) — without this term the bake never runs in
  // a path-only configuration and the slot reads 0.
  const steerPathAssetAttrStands = steerPathAssetSlotAttrStands(config);
  // U7-2 stage 1: authored attribute definitions evaluate
  // over the bake (applyAttrDefinitionsToBake is a bake
  // stage, like the slot-expression stage inside
  // buildAttributeData), so the bake stands while any
  // definition is authored — and only then, so legacy
  // signatures stay untouched otherwise. The compatibility
  // read (legacy names as name-only definitions) does NOT
  // stand the bake: it is the historical behaviour, not an
  // authored definition list.
  const attrDefinitionsParsed = parseAttrDefinitions(config.gpgpuAttrDefinitions ?? '');
  const attrDefsStands = attrDefinitionsParsed.length > 0;
  const attrDefsSpanExt = attrDefsStands
    && attrDefinitionSlotSpans(attrDefinitionsParsed)
      .some((s) => s !== null && s.start + s.width > 4);
  const attrSignature = (attrConsumers.anyActive || particleRules.length > 0 || liveRepStands || inheritAttrStands || fieldLayerAttrStands || b3AttrStands || ruleVelFxAttrStands || pathFollowAttachAttrStands || orientAttrStands || spriteFrameAttrStands || fieldGroupGateAttrStands || localTimeAttrStands || crowdBehaviorAttrStands || groupDisplayAttrStands || demKindAttrStands || attrDefsStands || steerPathAssetAttrStands)
    ? [
      texSize,
      config.gpgpuSeed,
      config.gpgpuBounceRadius,
      config.gpgpuAgeMax,
      config.gpgpuEmitShape,
      config.gpgpuParticleLifeSpecies,
      attrNamesKey,
      attrSourcesKey,
      attrExprsKey,
      attrDenKey,
      // Colour drive (Phase CL): the bake writes the colour
      // slots RAW while the drive is active, so the drive's
      // resolution is itself a bake input.
      attrConsumers.colorActive ? 'attrColor' : '',
      attrCloud?.version ?? 0,
      // The initial cloud depends on the light position only for
      // the 'light' emit shape (the main effect's masking rule).
      config.gpgpuEmitShape === 'light' ? emitLightPos.x : 0,
      config.gpgpuEmitShape === 'light' ? emitLightPos.y : 0,
      config.gpgpuEmitShape === 'light' ? emitLightPos.z : 0,
      // 'target' source inputs: the morph bake's own signature
      // (the shared builder is a pure function of the config).
      attrSourcesKey.includes('target') ? stringifyConfigSignature(config) : '',
      // Named groups (Phase CV): a baked group's membership is
      // written into this bake, so the referenced definition is
      // a bake input — but only while a ref is set, so legacy
      // signatures (and bakes) stay untouched otherwise.
      config.gpgpuGroupRef ? JSON.stringify([config.gpgpuGroupRef, config.gpgpuGroupsData]) : '',
      // Particle rules (G10): the rule list and the group
      // definitions its targets may reference are bake inputs —
      // only while a rule list is set, so legacy signatures
      // stay untouched otherwise. When a condition reads an
      // ext slot, the ext bake's own inputs join too (that
      // bake is then built inside the effect, U4).
      particleRules.length > 0 ? JSON.stringify([config.gpgpuParticleRules, config.gpgpuGroupsData]) : '',
      particleRules.length > 0 && particleRulesReferenceExtSlots(particleRules, config.gpgpuAttrNames, config.gpgpuAttrNames2)
        ? JSON.stringify([config.gpgpuAttrNames2, config.gpgpuAttrSources2, config.gpgpuAttrExprs2])
        : '',
      // U7-2 stage 1: the definition list is a bake input —
      // only while definitions are authored, so legacy
      // signatures stay untouched otherwise. When a
      // definition occupies an ext slot, the ext bake is
      // built inside the effect (the U4 shape), so the ext
      // bake's own inputs join too.
      attrDefsStands ? (config.gpgpuAttrDefinitions ?? '') : '',
      attrDefsSpanExt
        ? JSON.stringify([config.gpgpuAttrNames2, config.gpgpuAttrSources2, config.gpgpuAttrExprs2])
        : '',
      // CROWD-BEHAVIOR stage 2: the behaviour definition,
      // the variation and the group definitions are inputs
      // of the multiplier bake — only while the supply
      // stands, so legacy signatures stay untouched.
      crowdBehaviorAttrStands ? JSON.stringify([config.gpgpuCrowdStates ?? '', config.gpgpuCrowdVariation ?? 0, config.gpgpuGroupsData ?? '']) : '',
      // Group display rules: the group definitions are an
      // input of the display bake — only while the supply
      // stands, so legacy signatures stay untouched.
      groupDisplayAttrStands ? JSON.stringify([config.gpgpuGroupsData ?? '']) : '',
      // WC-KI1 wiring: the group definitions are an input of
      // the DEM-kind resolution over this bake — only while
      // the designation stands, so legacy signatures stay
      // untouched otherwise.
      demKindAttrStands ? JSON.stringify([config.gpgpuGroupsData ?? '']) : '',
    ].join('|')
    : '';
  useEffect(() => {
    attrTexRef.current?.dispose();
    attrTexRef.current = null;
    crowdBehaviorTexRef.current?.dispose();
    crowdBehaviorTexRef.current = null;
    groupDisplayTexRef.current?.dispose();
    groupDisplayTexRef.current = null;
    if (!attrSignature || !initDataRef.current) {
      // Phase 28 (9-5): no bake — the WGSL mirror must read
      // zeros again (the WebGL passes see a null texture and
      // attrData = 0). Zero the live texture and drop the
      // stored copy so a later init does not resurrect it.
      wgAttrDataRef.current = null;
      // WC-KI1 wiring: no bake — the kind resolution has no
      // input either, so the designation drops with it.
      wgDemKindRef.current = null;
      if (webgpuStateRef.current) {
        updateWebGPUAttrData(
          webgpuStateRef.current,
          new Float32Array(webgpuStateRef.current.texSize * webgpuStateRef.current.texSize * 4),
        );
        updateWebGPUDemKindData(webgpuStateRef.current, null);
      }
      return;
    }
    const sources = normalizeAttrSources(config.gpgpuAttrSources);
    const needsTarget = sources.includes('target');
    const bake = needsTarget ? buildMorphBakeData(config, texSize) : null;
    let data = buildAttributeData({
      texSize,
      posData: initDataRef.current.posData,
      // Phase 18 stage 1: the seeded velocities feed the
      // bake-time value of the sim variable vel.
      velData: initDataRef.current.velData,
      ageMax: config.gpgpuAgeMax,
      bounceRadius: config.gpgpuBounceRadius,
      sphRadius: config.gpgpuSphRadius,
      sphRestDensity: config.gpgpuSphRestDensity,
      speciesCount: config.gpgpuParticleLifeSpecies,
      morphData: bake ? bake.data : null,
      morphWorldScale: config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48,
      cloud: getAttrPointCloud(),
      names: normalizeAttrNames(config.gpgpuAttrNames),
      sources: normalizeAttrSources(config.gpgpuAttrSources),
      exprs: config.gpgpuAttrExprs,
      colorRawSlots: attrConsumers.colorActive
        ? resolveAttrColorSlots(normalizeAttrNames(config.gpgpuAttrNames))
        : null,
    });
    // U7-2 stage 1: the ext bake builder, hoisted out of
    // the particle-rules branch below (the U4 block,
    // unchanged) — the definition application needs the
    // ext bake too when a definition occupies an ext slot.
    // It reads the pristine first bake (`data` before the
    // definition application), exactly as the rules branch
    // always built it.
    const initDataForExt = initDataRef.current;
    const buildExtBake = (): Float32Array => {
      const sources2 = normalizeAttrSources(config.gpgpuAttrSources2);
      const bake2 = (needsTarget || sources2.includes('target'))
        ? (bake ?? buildMorphBakeData(config, texSize))
        : null;
      return buildAttributeDataExt({
        texSize,
        posData: initDataForExt.posData,
        velData: initDataForExt.velData,
        ageMax: config.gpgpuAgeMax,
        bounceRadius: config.gpgpuBounceRadius,
        sphRadius: config.gpgpuSphRadius,
        sphRestDensity: config.gpgpuSphRestDensity,
        speciesCount: config.gpgpuParticleLifeSpecies,
        morphData: bake2 ? bake2.data : null,
        morphWorldScale: config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48,
        cloud: getAttrPointCloud(),
        firstBake: data,
        names: normalizeAttrNames(config.gpgpuAttrNames),
        names2: normalizeAttrNames2(config.gpgpuAttrNames2),
        sources2,
        exprs2: config.gpgpuAttrExprs2,
      });
    };
    // U7-2 stage 1: apply the authored definitions over
    // the bake. Definitions are a generation stage (like
    // the slot-expression stage inside buildAttributeData),
    // so the application lands BEFORE every consumer of
    // the bake — the published freeze copy, the rules, the
    // group gate, the crowd / display / DEM supplies and
    // the texture all read the definition-applied values.
    let defExtData: Float32Array | null = null;
    if (attrDefsStands) {
      if (
        attrDefsSpanExt
        || particleRulesReferenceExtSlots(particleRules, config.gpgpuAttrNames, config.gpgpuAttrNames2)
      ) {
        defExtData = buildExtBake();
      }
      const colorRaw = attrConsumers.colorActive
        ? resolveAttrColorSlots(normalizeAttrNames(config.gpgpuAttrNames))
        : null;
      const appliedDefs = applyAttrDefinitionsToBake({
        defs: attrDefinitionsParsed,
        firstData: data,
        extData: defExtData,
        count: texSize * texSize,
        texSize,
        posData: initDataRef.current.posData,
        velData: initDataRef.current.velData,
        ageMax: config.gpgpuAgeMax,
        bounceRadius: config.gpgpuBounceRadius,
        sphRadius: config.gpgpuSphRadius,
        sphRestDensity: config.gpgpuSphRestDensity,
        rawSlots: colorRaw ? new Set(colorRaw) : null,
      });
      data = appliedDefs.first;
      if (defExtData && appliedDefs.ext) defExtData = appliedDefs.ext;
    }
    // Phase CV: publish the pristine bake for the panel's freeze
    // action, then — when the gate resolves to a baked group
    // (snapshot/composite) — write its exact 0/1 membership into
    // the baked slot channel of a COPY used for the texture. The
    // velocity shader links every texture unit the platform
    // guarantees, so the membership rides the attribute texture
    // itself; the gate reads it as "above 0.5" (see
    // resolveGroupGate in lib/gpgpuGroups.ts).
    setLastAttrBake(data, texSize);
    let texData = data;
    const groupGate = resolveGroupGate(
      parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
      config.gpgpuGroupRef ?? '',
    );
    if (particleRules.length > 0) {
      // Particle rules (G10 stage 1): while any rule is
      // effective the rule engine owns slot 3 (design 3.5), so
      // the baked-group write below is skipped and the passes
      // suppress the baked gate resolution. The rules evaluate
      // against the pristine bake; the mask + colour result
      // lands on a copy, exactly like the group write.
      let extData: Float32Array | null = defExtData;
      if (!extData && particleRulesReferenceExtSlots(particleRules, config.gpgpuAttrNames, config.gpgpuAttrNames2)) {
        // U4: a condition reading slots 4..7 needs the ext
        // bake before evaluation. It is built here, from the
        // pristine first bake, with the ext effect's own
        // inputs (that effect later builds the same array for
        // its texture; the builder is a pure function). U7-2
        // stage 1: when the definition application already
        // built it above (defExtData), that array is reused —
        // it was built from the same pristine bake before the
        // definitions were applied.
        extData = buildExtBake();
      }
      const applied = applyParticleRulesToBake({
        rules: particleRules,
        groupDefs: parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
        attrData: data,
        extData,
        count: texSize * texSize,
        names: config.gpgpuAttrNames,
        names2: config.gpgpuAttrNames2,
        posData: initDataRef.current.posData,
        velData: initDataRef.current.velData,
        ageMax: config.gpgpuAgeMax,
        bounceRadius: config.gpgpuBounceRadius,
        colorSlots: attrConsumers.colorActive
          ? resolveAttrColorSlots(normalizeAttrNames(config.gpgpuAttrNames))
          : null,
      });
      if (applied) texData = applied;
    } else if (groupGate.kind === 'baked') {
      const membership = evaluateGpgpuGroup(
        parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
        config.gpgpuGroupRef,
        data,
        texSize * texSize,
      );
      if (membership) {
        texData = new Float32Array(data);
        for (let i = 0; i < membership.length; i += 1) {
          texData[i * 4 + groupGate.slot] = membership[i];
        }
      }
    }
    const tex = new THREE.DataTexture(texData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    attrTexRef.current = tex;
    // CROWD-BEHAVIOR stage 2: the behaviour multipliers
    // over this bake (group membership reads the stage-1
    // attribute data, the shared evaluator's input).
    const crowdMultipliers = buildCrowdBehaviorMultipliers(config, data, texSize * texSize);
    if (crowdMultipliers) {
      const crowdTex = new THREE.DataTexture(crowdMultipliers, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      crowdTex.needsUpdate = true;
      crowdBehaviorTexRef.current = crowdTex;
    }
    // Group display rules (family 7 remainder): the display
    // resolution over this bake (group membership reads the
    // stage-1 attribute data, the shared evaluator's input).
    const groupDisplayData = buildGroupDisplayData(config, data, texSize * texSize);
    if (groupDisplayData) {
      const displayTex = new THREE.DataTexture(groupDisplayData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
      displayTex.needsUpdate = true;
      groupDisplayTexRef.current = displayTex;
    }
    // Phase 28 (9-5): mirror the same array into the WebGPU
    // attribute texture (the WGSL steering state mode reads
    // it). If the state has not landed yet, the init
    // completion uploads from wgAttrDataRef instead.
    wgAttrDataRef.current = texData;
    if (webgpuStateRef.current) {
      updateWebGPUAttrData(webgpuStateRef.current, texData);
    }
    // WC-KI1 wiring: resolve the DEM-kind mask over the raw
    // bake (the same input the crowd / display resolutions
    // read) and mirror it into the WebGPU kind carriers. No
    // designation — or a designated group that cannot be
    // evaluated — publishes null, and the DEM<->FLIP coupling
    // then never engages. If the state has not landed yet,
    // the init completion uploads from wgDemKindRef instead.
    const demKind = resolveDemKindMembership(
      parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
      data,
      texSize * texSize,
    );
    wgDemKindRef.current = demKind ? Uint32Array.from(demKind) : null;
    if (webgpuStateRef.current) {
      updateWebGPUDemKindData(webgpuStateRef.current, wgDemKindRef.current);
    }
    return () => {
      tex.dispose();
      if (attrTexRef.current === tex) attrTexRef.current = null;
      if (crowdBehaviorTexRef.current) {
        crowdBehaviorTexRef.current.dispose();
        crowdBehaviorTexRef.current = null;
      }
      if (groupDisplayTexRef.current) {
        groupDisplayTexRef.current.dispose();
        groupDisplayTexRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attrSignature]);

  // Ext attribute bake (Phase 18 stage 1): slots 4..7 in a
  // second texture, built ONLY while resolveAttrExtConsumers
  // finds a reader (an enabled pass whose expressions name an
  // ext slot). The ext expressions may read slots 0..3 by
  // name, so the pristine stage-1 bake is an input and joins
  // the signature through its own inputs. While no reader
  // exists the ref stays null and the passes bind nothing.
  const attrExtActive = resolveAttrExtConsumers(config);
  const attrNames2Key = normalizeAttrNames2(config.gpgpuAttrNames2).join(',');
  const attrSources2Key = normalizeAttrSources(config.gpgpuAttrSources2).join(',');
  const attrExprs2Key = attrExprsKeyOf(config.gpgpuAttrExprs2);
  const attrExtDenKey = (attrDenKey || attrExprsReferenceDensity(
    config.gpgpuAttrExprs2, config.gpgpuAttrNames, config.gpgpuAttrNames2,
  )) ? `${config.gpgpuSphRadius}/${config.gpgpuSphRestDensity}` : '';
  const attrExtSignature = attrExtActive
    ? [
      texSize,
      config.gpgpuSeed,
      config.gpgpuBounceRadius,
      config.gpgpuAgeMax,
      config.gpgpuEmitShape,
      config.gpgpuParticleLifeSpecies,
      attrNamesKey,
      attrSourcesKey,
      attrExprsKey,
      attrNames2Key,
      attrSources2Key,
      attrExprs2Key,
      // U7-2 stage 1: the definition list is an input of
      // the ext bake (the definition application runs over
      // it, and a definition can stand this bake by
      // occupying an ext slot) — only while definitions
      // are authored, so legacy signatures stay untouched
      // otherwise.
      attrDefsStands ? (config.gpgpuAttrDefinitions ?? '') : '',
      attrExtDenKey,
      attrConsumers.colorActive ? 'attrColor' : '',
      attrCloud?.version ?? 0,
      config.gpgpuEmitShape === 'light' ? emitLightPos.x : 0,
      config.gpgpuEmitShape === 'light' ? emitLightPos.y : 0,
      config.gpgpuEmitShape === 'light' ? emitLightPos.z : 0,
      (attrSourcesKey.includes('target') || attrSources2Key.includes('target')) ? stringifyConfigSignature(config) : '',
    ].join('|')
    : '';
  useEffect(() => {
    attrTex2Ref.current?.dispose();
    attrTex2Ref.current = null;
    if (!attrExtSignature || !initDataRef.current) {
      clearLastAttrBakeExt();
      return;
    }
    const sources = normalizeAttrSources(config.gpgpuAttrSources);
    const sources2 = normalizeAttrSources(config.gpgpuAttrSources2);
    const needsTarget = sources.includes('target') || sources2.includes('target');
    const bake = needsTarget ? buildMorphBakeData(config, texSize) : null;
    const firstBake = buildAttributeData({
      texSize,
      posData: initDataRef.current.posData,
      velData: initDataRef.current.velData,
      ageMax: config.gpgpuAgeMax,
      bounceRadius: config.gpgpuBounceRadius,
      sphRadius: config.gpgpuSphRadius,
      sphRestDensity: config.gpgpuSphRestDensity,
      speciesCount: config.gpgpuParticleLifeSpecies,
      morphData: bake ? bake.data : null,
      morphWorldScale: config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48,
      cloud: getAttrPointCloud(),
      names: normalizeAttrNames(config.gpgpuAttrNames),
      sources,
      exprs: config.gpgpuAttrExprs,
      colorRawSlots: attrConsumers.colorActive
        ? resolveAttrColorSlots(normalizeAttrNames(config.gpgpuAttrNames))
        : null,
    });
    const data = buildAttributeDataExt({
      texSize,
      posData: initDataRef.current.posData,
      velData: initDataRef.current.velData,
      ageMax: config.gpgpuAgeMax,
      bounceRadius: config.gpgpuBounceRadius,
      sphRadius: config.gpgpuSphRadius,
      sphRestDensity: config.gpgpuSphRestDensity,
      speciesCount: config.gpgpuParticleLifeSpecies,
      morphData: bake ? bake.data : null,
      morphWorldScale: config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48,
      cloud: getAttrPointCloud(),
      firstBake,
      names: normalizeAttrNames(config.gpgpuAttrNames),
      names2: normalizeAttrNames2(config.gpgpuAttrNames2),
      sources2,
      exprs2: config.gpgpuAttrExprs2,
    });
    // U7-2 stage 1: the definition application runs over
    // this effect's pair too, so the published ext texture
    // carries the definitions' computed values. (The first
    // texture's effect applies the same function to its own
    // pair; both pairs are pure functions of the config, so
    // the two applications agree.)
    let extOut = data;
    if (attrDefsStands) {
      const colorRaw = attrConsumers.colorActive
        ? resolveAttrColorSlots(normalizeAttrNames(config.gpgpuAttrNames))
        : null;
      const appliedDefs = applyAttrDefinitionsToBake({
        defs: attrDefinitionsParsed,
        firstData: firstBake,
        extData: data,
        count: texSize * texSize,
        texSize,
        posData: initDataRef.current.posData,
        velData: initDataRef.current.velData,
        ageMax: config.gpgpuAgeMax,
        bounceRadius: config.gpgpuBounceRadius,
        sphRadius: config.gpgpuSphRadius,
        sphRestDensity: config.gpgpuSphRestDensity,
        rawSlots: colorRaw ? new Set(colorRaw) : null,
      });
      if (appliedDefs.ext) extOut = appliedDefs.ext;
    }
    // Foundation Ki-3 (Wave B): publish the ext bake to the
    // same bridge as the base bake, so the attribute viewer
    // can show slots 4..7 alongside 0..3.
    setLastAttrBakeExt(extOut, normalizeAttrNames2(config.gpgpuAttrNames2));
    const tex = new THREE.DataTexture(extOut, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    attrTex2Ref.current = tex;
    return () => {
      tex.dispose();
      if (attrTex2Ref.current === tex) attrTex2Ref.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attrExtSignature]);

  return {
    rtRef,
    pingIsA,
    prevPosRTRef,
    initPosTexRef,
    spawnOrderTexRef,
    spawnOrderMaxRef,
    morphTexRef,
    morphNormalTexRef,
    emitCloudTexRef,
    emitRefCloudTexRef,
    crowdBehaviorTexRef,
    groupDisplayTexRef,
    attrTexRef,
    attrTex2Ref,
    fluidRTARef,
    fluidRTBRef,
    fluidPingIsA,
    flipTransferRTRef,
    flipPressureRTRef,
    sortRTARef,
    sortRTBRef,
    grainsSortRTARef,
    grainsSortRTBRef,
    grainsLambdaRTRef,
    grainsPileBaseRTRef,
    auxRtRef,
    auxPingIsA,
    birthTagRtRef,
    birthTagPingIsA,
    wwRtRef,
    wwPingIsA,
    wwSplashRtRef,
    wwSplashPingIsA,
    wwMistRtRef,
    wwMistPingIsA,
    wwBubbleRtRef,
    wwBubblePingIsA,
    wwSprayRtRef,
    wwSprayPingIsA,
    aux2RtRef,
    aux2PingIsA,
    aux3RtRef,
    aux3PingIsA,
    auxInheritRtRef,
    aux2InheritRtRef,
    aux3InheritRtRef,
    auxLineageRtRef,
    aux2LineageRtRef,
    aux3LineageRtRef,
    replicaStacksRef,
    vellumRestTexRef,
    vellumStateRtRef,
    vellumStatePingIsA,
    vellumXpbdRtRef,
    vellumGradTexRef,
    vellumVolumeInfoRef,
    vellumComponentTexRef,
    vellumComponentsRef,
    rigidCellTexRef,
    rigidClusterLutTexRef,
    rigidBodyTexRef,
    rigidBodyDataRef,
    rigidSolverRef,
    rigidForceAccelRef,
    rigidForceAngAccelRef,
    pyroGridRef,
    flip3dRef,
    webgpuStateRef,
    webgpuPosTexRef,
    webgpuPingIsARef,
    noteLiveFractureMask,
    resetLiveFracture,
  };
}
