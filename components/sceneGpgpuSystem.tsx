import React, { useEffect, useMemo, useRef } from 'react';
import type { FC, MutableRefObject, RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import type { PointCloudCaptureState } from '../lib/pointCloudExport';
import { registerStateCacheFrameProvider } from '../lib/gpgpuStateCacheCapture';
import { t } from '../lib/i18n';
import {
  checkpointEnvFingerprint,
  checkpointRecipeHash,
  getCheckpointClock,
  noteCheckpointFrame,
  registerCheckpointLiveHooks,
  resetCheckpointClock,
  restoreLiveCheckpoint,
  saveLiveCheckpoint,
} from '../lib/gpgpuCheckpointBridge';
import { runDeterministicMeasurement, runDeterministicFrameCapture } from '../lib/gpgpuDeterministicMeasure';
import {
  getCanvasRecoveryGeneration,
  noteCanvasRecoveryFrame,
  noteCanvasRecoveryLiveHooks,
  registerCanvasRecoverySimTimePort,
} from '../lib/gpgpuCanvasRecovery';
import { resolveTrailAuxLifeSeconds, trailAuxActive } from '../lib/trailAux';
import { auxRulesEnabled } from '../lib/auxRep';
import { extractLineageRecords, summarizeAuxRepTexels, summarizeLineageTexels } from '../lib/auxLineageStats';
import { LodSystem } from '../lib/lodSystem';
import { ATTRACTOR_RING_Z_SHIFT } from '../lib/attractorSpace';
import { scaleFrameDelta } from '../lib/playbackTime';
import { useGpgpuAssets } from './useGpgpuAssets';
import { useGpgpuRuntime } from './useGpgpuRuntime';
import { getTexSize } from '../lib/gpuTier';
import { resolveLayeredPbrMaterialParts } from '../lib/gpgpuMaterialLayers';
import { buildLayerMaterialTexturesFromSnapshot } from '../lib/gpgpuMaterialLayerTexture';
import { emissionMaskVariantActive } from '../lib/gpgpuEmissionSource';
import { GpgpuRenderOutputs } from './gpgpuRenderOutputs';
import { GpgpuFieldGlyphs } from './sceneGpgpuFieldGlyphs';
import { OceanSurfaceMesh } from './sceneOceanSurface';
import { GpgpuMorphFibers } from './sceneGpgpuMorphFibers';
import { GpgpuStrands } from './sceneGpgpuStrands';
import {
  createGpgpuFrameDiagnosticSnapshot,
  readbackParticlePositions,
  readbackParticleVelocities,
  type GpgpuFrameDiagnosticSnapshot,
  type ParticleReadbackCoverage,
} from './gpgpuDiagnostics';
import {
  DiagnosticAovRenderer,
  captureDiagnosticState,
  type DiagnosticFrameContext,
} from './gpgpuDiagnosticAov';
import { captureWebGPUDiagSnapshotOnDemand, getWebGPUSphGridStats, getWebGPUSphJudgeStats, readbackWebGPUDiagSnapshotPair, refreshWebGPUDiagSnapshot, writeWebGPUParticlePlacement } from '../lib/webgpuCompute';
import {
  PBR_EXPORT_POSITIONS_EVENT,
  PBR_EXPORT_POSITIONS_REQUEST_EVENT,
} from '../lib/gpgpuPbrExportEvents';
import { describeWebGPUDiagSnapshot, resolveDiagReadback, type WebGPUDiagSnapshotMeta } from '../lib/webgpuDiagSnapshot';
import { HashGridSampler } from './gpgpuHashGridDiagnostic';
import {
  getMotionBlurPassDiagState,
  getMotionCaptureDiagState,
  getMotionVelocitySource,
  motionVelocityStatsFromReadback,
  setMotionSimFrameSource,
} from '../lib/motionBlur';
import { SurfacePaintParticleFeed, surfacePaintFeedActive } from './surfacePaintParticleFeed';
import { readbackWebGPUPositions } from '../lib/webgpuCompute';
import {
  getCpuReadbackCounts,
  installCpuReadbackWrap,
  resetCpuReadbackCounts,
  setCpuReadbackCounterEnabled,
} from '../lib/gpgpuReadbackCounter';
import {
  consumePointerArrivals,
  geometryBytes,
  listGpuStateEntries,
  recordPointerArrival,
  registerGpuState,
  renderTargetBytes,
  unregisterGpuState,
} from '../lib/gpuStateAccounting';
import {
  collateSpeculation,
  getSpecPremiseMonitor,
  predictNextSpecRecord,
  resetSpeculationState,
  specReadSetFromFragment,
  specStepSpeculatable,
  specTimeForPrediction,
  type SpecInputRecord,
  type SpecReadSet,
} from '../lib/gpgpuSpeculation';
import {
  emitterIndexForIndex,
  resolveEmitterList,
} from '../lib/gpgpuEmitterList';
import { armAuxPassLandingProbe, getAuxPassDiagState } from '../lib/auxPassDiag';
import { getPbfDensityPassDiagState } from '../lib/pbfDensityPassDiag';
import { beginWebGL2Span, beginWebGL2SpanFrame, buildPassTimingSnapshot, endWebGL2Span } from '../lib/perfKit/perf-kit';
import { getAuxTrailAbDiagState, requestAuxTrailAbStage } from '../lib/auxTrailAbDiag';
import {
  armAuxTickProbe,
  getAuxTickProbeState,
  type AuxTickProbeSide,
} from '../lib/auxTickProbeDiag';
import { AUX_TEX_SIZE, AUX_TRAIL_AB_STAGES } from './gpgpuShaderAux';
import type { AuxTrailAbStage } from './gpgpuShaderAux';
import {
  resolveGpgpuAudioBlast,
  resolveGpgpuAudioSwirl,
  resolveGpgpuFrameRouting,
  resolvePingPongTargets,
} from './gpgpuExecutionRouting';
import {
  applyLodPolicy,
  applySplatLodPolicy,
  applyStreamedSplatPolicy,
  createSortRepairDriver,
  pushTrailFrame,
  runDepthSortPass,
  runDepthSortPassProgressive,
  syncVisualUniforms,
  type SortRepairDriver,
} from './gpgpuVisualUpdates';
import { resolveParamCurves } from '../lib/gpgpuParamCurves';
import {
  applyPyroGridCoupleUniforms,
  blitPreviousPositionPass,
  runAuxChainSimulationPasses,
  runAuxSimulationPasses,
  runAuxBirthTagUpdate,
  runFluidAdvectionPass,
  runReplicaStackPasses,
  runWhitewaterSimulationPasses,
  runWhitewaterSeparationPasses,
  runWhitewaterGroupsPasses,
  runSimulationPasses,
  getWebGPUFxBridgeTexture,
  updateMouseWorldPosition,
  SDF_SHAPE_IDS,
} from './gpgpuSimulationPasses';
import { flushMediaFlowField } from './controlPanelPartsSourceMediaFlow';
import { getFlowFieldDiag } from '../lib/mapSourceSupply';
import { REPLICA_MERGE_FRAG } from './gpgpuShaderReplica';
import { pyroGridCurrentScalarTexture, pyroGridUprezScalarTexture, runPyroGridPasses } from './gpgpuPyroGridPasses';
import { capturePyroVolume } from './pyroVolumeCapture';
import { servePyroVolumeRequests } from '../lib/pyroVolumeGrid';
import { resolvePyroSourcesForSupply } from '../lib/pyroSources';
import { getMeshSdfCollider, meshSdfWorldScale } from '../lib/meshSdfCollider';
import { getSdfExpressionCollider } from '../lib/sdfExpressionCollider';
import { applyFlip3dCoupleUniforms, runFlip3dPasses } from './gpgpuFlip3dPasses';
import { runFlip3dReseedPasses } from './gpgpuFlip3dReseedPasses';
import { EMPTY_PYRO_GRID_FOG_FEED, type PyroGridFogFeed } from '../lib/pyroGrid';
import { servePyroFlipbookRequests } from '../lib/pyroFlipbook';
import { clampPyroVolumeDensity, clampPyroVolumeShadowSteps } from '../lib/pyroVolumeMath';
import { normalizeLightDir } from '../lib/gpgpuLight';
import { labelVellumComponents } from '../lib/gpgpuVellum';
import { buildVellumMeshGpuSupply, vellumMeshSupplySignature } from '../lib/vellumMeshGpuSupply';
import { buildVellumTetGpuSupply, vellumTetSupplySignature } from '../lib/vellumTetGpuSupply';
import { buildXpbdGoalsGpuSupply, xpbdBindGenerationIdentity, xpbdGoalsSupplySignature, type XpbdBindGenerationInput } from '../lib/xpbdGoalsGpuSupply';
import { parseBindConstraints } from '../lib/gpgpuBindConstraints';
import { resolveProfileFamilies } from '../lib/solverFamilyRegistry';
import { buildFractureSurfaceInto, createFractureSurfaceScratch, type FractureSurfaceScratch } from '../lib/vellumMeshTearing';
import { SELF_COLLISION_MAX_VERTICES, SELF_COLLISION_TABLE_WIDTH } from '../lib/vellumMeshSelfCollision';
import type { VellumMeshLink } from '../lib/vellumMeshTopology';
import { GpgpuAttrDynPass } from './gpgpuAttrDynPass';
import { GpgpuAttrDensityPass } from './gpgpuAttrDensityPass';
import { GpgpuRuleEvalPass } from './gpgpuRuleEvalPass';
import { GpgpuRuleVelEffectsPass } from './gpgpuRuleVelEffectsPass';
import { GpgpuContactPass } from './gpgpuContactPass';
import { GpgpuStickPass } from './gpgpuStickPass';
import { sdfStickKeyOn } from '../lib/gpgpuStick';
import { GpgpuPredationHoldPass } from './gpgpuPredationHoldPass';
import {
  buildAuxRuleEvalFragment,
  buildAuxRuleEvalMemberFragment,
  buildRuleAttrWriteFragment,
  buildRuleEvalFragment,
  buildRuleEvalMemberFragment,
  classifyLiveRules,
  liveRulesHaveAction,
} from '../lib/gpgpuParticleRulesLive';
import { classifyLiveRuleSetHold, liveAggregateVariableNames, liveRuleHoldShouldRun } from '../lib/gpgpuParticleRulesLive';
import { buildAttrMappingFragment, parseAttrMappings } from '../lib/gpgpuAttrMappings';
import { attrMappingsReadTime } from '../lib/gpgpuAttrMappings';
import { predationBirthActive, predationTrueKillActive, resolvePredation } from '../lib/gpgpuPredation';
import { RespawnSignal, clearLiveTargets } from './gpgpuRespawn';
import { hasEffectiveLiveRulesWithLifecycle, resolveLiveRulesWithLifecycle } from '../lib/gpgpuLifecycleRules';
import { resolveMergedSupplyPlan } from '../lib/gpgpuMergedSupply';
import { buildRuleVelEffectsFragments, ruleVelEffectsActive } from '../lib/gpgpuRuleVelEffects';
import { resolveRepTwoPhase } from '../lib/pipelineCross';
import { parsePipelineGraph } from '../lib/pipelineGraph';
import {
  aggregateReadbackInterval,
  collectPipelineAggregateBindings,
  computeAggregateSupply,
} from '../lib/pipelineAggregateSupply';
import { getColumnSupply } from '../lib/gpgpuPathAssets';
import {
  PARTICLE_DENSITY_SCALE,
  PARTICLE_DENSITY_SPLAT_GAIN,
  resolveParticleDensityLayers,
  setParticleDensitySource,
} from '../lib/particleDensity';
import { volumeDensityOn } from '../lib/lightVolume';
import { buildAttrDynFragment } from '../lib/expressionGlsl';
import { GpgpuAttrFeedbackPass } from './gpgpuAttrFeedbackPass';
import { GpgpuSpinPass } from './gpgpuSpinPass';
import { resolveSpin, spinChannelActive } from '../lib/gpgpuSpeedDragSpin';
import { GpgpuOrientPass, computeVelocityAlignStats, getActiveOrientPass } from './gpgpuOrientPass';
import { GpgpuLiquidPass, getActiveLiquidPass } from './gpgpuLiquidPass';
import { GpgpuNBodyPhysicsPass } from './gpgpuNBodyPhysicsPass';
import { GpgpuRigidReactionPass, rigidReactionProfileMark, rigidReactionProfiler } from './gpgpuRigidReactionPass';
import { REACTION_MAX_MERGED_SOURCES, commitReactionTake, createReactionLedger, expireReactionLedger, pushReactionRecord, reactionLedgerStats, resolveRigidFreeReaction, takeReactionImpulse, type ReactionExpireReason, type ReactionLedger, type RigidFreeReactionState } from '../lib/rigidParticleReaction';
import { setRigidFreeReactionRefusal } from '../lib/rigidFreeReactionStatus';
import { couplingCalibrationScale } from '../lib/coupling';
import { liquidSolverActive, planLiquidSubsteps, resolveLiquid } from '../lib/gpgpuLiquid';
import { nbodyPhysicsActive } from '../lib/gpgpuNBodyPhysics';
import {
  analyzeConservationDrift,
  computeConservationTotals,
  type ConservationParams,
  type ConservationSample,
} from '../lib/conservationDiagnostics';
import { adaptiveStepParamsFromTolerance, decideAdaptiveStep } from '../lib/adaptiveStepControl';
import { getActiveAuxMaterials } from './useGpgpuSimulationAssets';
import { orientChannelActive, resolveOrient } from '../lib/gpgpuOrient';
import {
  disposeStateCachePlaybackTextures,
  resolveActiveStateCachePlaybackFrame,
  syncStateCachePlaybackTextures,
  type StateCachePlaybackFrameData,
  type StateCachePlaybackTextureSet,
} from '../lib/gpgpuStateCachePlayback';
import { buildAttrFeedbackFragment } from '../lib/expressionGlslFeedback';
import {
  compilePipelineSimZones,
  evaluateSimZoneBackendSupport,
} from '../lib/pipelineSimZone';
import { buildAttrChainFragment } from '../lib/expressionGlslChain';
import {
  attrExprsKey,
  attrPassShouldRun,
  classifyAttrExprDeps,
  normalizeAttrNames,
  normalizeAttrNames2,
  resolveAttrDynInterval,
} from '../lib/gpgpuAttributes';
import { evaluateGpgpuGroup, parseGpgpuGroups, resolveGroupGate } from '../lib/gpgpuGroups';
import { SIM_VERT } from './gpgpuShaders';
import { auxEffectiveDepth, auxLevel1, auxLevelMode, resolveAuxLevelColor, resolveAuxLevelPlan, AUX_LEVEL_TEXTURE_SIZE } from '../lib/auxChain';
import { buildSplitKillConfirmation, type SplitLevelBinding } from '../lib/auxSplitSpawn';
import { advanceSpawnEnvelopeClock, resolveSpawnEnvelope } from '../lib/gpgpuSpawnAllocator';
import { spawnKinActive } from '../lib/gpgpuSpawnKin';
import { grainsProjectionActive } from '../lib/gpgpuGrains';
import { hasEffectiveRulesWithSets, particleRulesHaveActionWithSets } from '../lib/gpgpuRuleSets';
import { resolveAttrConsumers } from '../lib/gpgpuAttributes';
import { getLastAppliedInitialState } from '../lib/gpgpuInitialState';
import type { MetaballHoldFeed } from '../lib/gpgpuMetaballSkip';
import {
  buildOceanSpectrum, createOceanDerivativeScratch, createOceanSupplyScratch, oceanActive, oceanHeightFieldAt, oceanSupplyDue, oceanSupplySignature,
  packOceanGuideTextureData, packOceanTextureData, resolveOceanParams, OCEAN_SUPPLY_CADENCE,
  type OceanDerivativeScratch, type OceanSpectrum, type OceanSupplyScratch,
} from '../lib/gpgpuOcean';
import {
  createOceanModifierScratch, oceanModifierFieldAt, oceanModifierSignature, packOceanModifierTextureData,
  resolveOceanModifierParams, type OceanModifierScratch,
} from '../lib/gpgpuOceanModifier';
import { clearOceanSupply, getOceanGuideTexture, registerOceanGuideSupply, registerOceanSupply } from '../lib/gpgpuOceanSupply';
import { createSpawnKinDriveState, runSpawnKinDriveCycle, SPAWN_KIN_DRIVE_CADENCE, type SpawnKinDriveState } from '../lib/gpgpuSpawnKinDrive';
import { resolveCrowdOrca, runCrowdOrcaDriveCycle } from '../lib/gpgpuCrowdOrcaDrive';
import { drainRigidContactEvents, fillRigidCurlAccel, fillRigidCurlAngAccel, resolveRigid, rigidCurlParamsFromConfig, stepRigidBodies, writeRigidBodyTexture, RIGID_BODY_MAX } from '../lib/rigidBodies';
import { fireEventRulesLive, getEventRuleActionPerformer } from '../lib/eventRules';
import { getTerrainHeightfield } from '../lib/terrainHeightfield';
import { resolveMapSourceTexture } from '../lib/terrainDerivedMaps';
import { getLightShadowSource } from '../lib/lightShadowMap';
import { getDeterministicRotationFrame, isDeterministicJobActive } from '../lib/sceneRotationDeterminism';
import {
  MAX_MULTI_POINTERS,
  createPointerTrackMap,
  movePointer,
  pointerList,
  primaryPointer,
  releasePointer,
  trackPointer,
  type PointerTrackMap,
} from '../lib/multiPointer';

type GpgpuSystemProps = {
  audioRef: MutableRefObject<{ bass: number; treble: number; pulse: number }>;
  config: ParticleConfig;
  isPlaying: boolean;
  posReadbackRef?: RefObject<Float32Array | null>;
  pointCloudCaptureRef?: RefObject<PointCloudCaptureState | null>;
  // Phase CB: the Pyro grid fog feed this system publishes to
  // (read by the volume-fog layers).
  pyroFeedRef?: MutableRefObject<PyroGridFogFeed>;
  // CGROUP-C5-METABALL-HOLD-CAP: the metaball hold feed this
  // system publishes once per stepped frame (see
  // lib/gpgpuMetaballSkip.ts). Optional — without it nothing
  // is published and the metaball system keeps its legacy
  // behaviour.
  metaballHoldRef?: MutableRefObject<MetaballHoldFeed | null>;
  // FIX-B2-FRAMEPROVIDER: whether this system claims the
  // module-global state-cache frame provider
  // (lib/gpgpuStateCacheCapture.ts keeps exactly one). Default
  // true — the main scene's system is the registrant.
  // Display-only preview scenes pass false (threaded from
  // AppScene's stateCacheFrameProviderEnabled prop): a preview
  // mount used to overwrite the main scene's registration and
  // its unmount cleanup then nulled it, so the state-cache
  // capture job (and the deterministic measurement, which reads
  // the same provider) lost its provider for the rest of the
  // session.
  stateCacheFrameProviderEnabled?: boolean;
};

// Shine density splat (Phase 22 stage 2): the main layer's
// points drawn additively into the quarter-resolution density
// target. The vertex mirrors the draw pass's BASE point-size
// formula (uSize with the same distance attenuation; per-point
// size multipliers — species / age curves / maps — are not
// replicated: the field is an attenuation approximation, and
// the additive splat is order-independent, so the draw's sort
// texture is irrelevant here). Raw sim positions are used (a
// ring-offset scene reads the un-offset cloud — recorded
// approximation of this stage).

// True shadow map (Phase 30 stage 3): sync one aux draw
// material from the shared light-shadow store — the same
// guarded writes and not-ready contract as the points / geom
// blocks in gpgpuVisualUpdates (no source -> ready 0 ->
// kaloShadowFactor returns exactly 1.0).
function syncAuxShadowMapUniforms(mat: THREE.ShaderMaterial, config: ParticleConfig): void {
  if (!mat.uniforms.uShadowMapTex) return;
  const smapSource = getLightShadowSource();
  if (smapSource) {
    mat.uniforms.uShadowMapTex.value = smapSource.texture;
    if (mat.uniforms.uLightViewProj) {
      (mat.uniforms.uLightViewProj.value as THREE.Matrix4).copy(smapSource.viewProj);
    }
    if (mat.uniforms.uShadowMapReady) mat.uniforms.uShadowMapReady.value = 1;
  } else {
    if (mat.uniforms.uShadowMapReady) mat.uniforms.uShadowMapReady.value = 0;
  }
  if (mat.uniforms.uShadowMapBias) mat.uniforms.uShadowMapBias.value = config.gpgpuShadowMapBias;
  if (mat.uniforms.uShadowMapSoftness) mat.uniforms.uShadowMapSoftness.value = config.gpgpuShadowMapSoftness;
  if (mat.uniforms.uShadowMapStrength) mat.uniforms.uShadowMapStrength.value = Math.min(1, Math.max(0, config.gpgpuShadowMapStrength));
}

const SHINE_DENSITY_SPLAT_VERT = /* glsl */ `
attribute vec2 aTexCoord;
uniform sampler2D uPosTex;
uniform float uSize;
uniform float uScale;
void main() {
  vec4 posData = texture2D(uPosTex, aTexCoord);
  vec4 mvPos = modelViewMatrix * vec4(posData.xyz, 1.0);
  float dist = -mvPos.z;
  float ps = max(0.5, uSize * (dist > 0.5 ? min(4.0, 500.0 / dist) : 1.0));
  gl_PointSize = max(1.0, ps * uScale);
  gl_Position = projectionMatrix * mvPos;
}
`;
const SHINE_DENSITY_SPLAT_FRAG = /* glsl */ `
precision highp float;
uniform float uGain;
void main() {
  vec2 pc = gl_PointCoord - 0.5;
  float d2 = dot(pc, pc);
  if (d2 > 0.25) discard;
  float w = smoothstep(0.25, 0.0, d2);
  gl_FragColor = vec4(vec3(uGain * w), 1.0);
}
`;

type SpawnEpochSnapshot = {
  burst: unknown; rate: unknown; pulseInterval: unknown; pulseDuty: unknown;
  pulseCycles: unknown; pulseProbability: unknown; orderMode: unknown;
  eventEnabled: unknown; eventTime: unknown; count: unknown; seed: unknown;
  rateAbsolute: unknown; envelopeEnabled: unknown; envelopeStart: unknown;
  envelopeStop: unknown; curve: number[];
};

/** HOTSPOT-25 helper: value equality matching the old template-string
 *  comparison - NaN equals NaN ("NaN" === "NaN"), -0 equals +0. */
function spawnFieldEq(a: unknown, b: unknown): boolean {
  return a === b || (a !== a && b !== b);
}

// CGROUP-C5-METABALL-HOLD-CAP: dt = 0 neutrality certification
// for the main pool's position pass — the mode gate's supply
// half. At dt = 0 the certified core (base integration, whose
// terms all scale with dt; the spawn gate, whose parked state
// is a function of the frozen spawn clock; the boundary /
// floor / terrain clamps, which are idempotent projections;
// the N-body position variant, whose terms scale with dt²)
// is the identity on positions, so a frozen sim clock means a
// frozen readback buffer. The paths rejected below can move
// a position at dt = 0 or through a live external input, so
// while any of them is active the feed's epoch advances every
// frame and the metaball hold never engages. The checks mirror
// the position pass's own resolutions in
// components/gpgpuSimulationPasses.ts; where the runner also
// requires a texture's presence, omitting that requirement
// here is conservative (a missing texture only turns the
// segment off).
function metaballHoldPathCertified(c: ParticleConfig): boolean {
  if (grainsProjectionActive(c)) return false;
  if (c.gpgpuRigidEnabled) return false;
  if (c.gpgpuVerletEnabled) return false;
  if (c.gpgpuSdfEnabled) return false;
  if (c.gpgpuMeshSdfEnabled || c.gpgpuMeshSdfMultiEnabled) return false;
  if (c.gpgpuVellumEnabled) return false;
  if (c.gpgpuMouseEnabled && c.gpgpuMouseMode === 'paint') return false;
  if (c.gpgpuKillMask) return false;
  if (spawnKinActive(c)) return false;
  const rulesActive = hasEffectiveRulesWithSets(c.gpgpuParticleRules ?? '', c.gpgpuRuleSets ?? '');
  // Group kill: the gate predicate exists and the kill
  // consumer is engaged (the runner's resolution, minus the
  // attr texture's presence).
  const groupGate = resolveGroupGate(parseGpgpuGroups(c.gpgpuGroupsData ?? ''), c.gpgpuGroupRef ?? '');
  const groupKillPossible = resolveAttrConsumers(c).groupKillActive
    && (groupGate.kind === 'predicate' || (groupGate.kind === 'baked' && !rulesActive));
  if (groupKillPossible) return false;
  // Baked rule kill: the baked mask rewrites a matched
  // particle's position outright.
  if (rulesActive && particleRulesHaveActionWithSets(c.gpgpuParticleRules ?? '', 'kill', c.gpgpuRuleSets ?? '')) return false;
  // Live rule segments in the position pass (REP-mediated
  // kill / true-kill / pin write-back / spawn-gate births)
  // and the predation REP actions.
  const live = c.gpgpuParticleRulesLive ?? '';
  if (liveRulesHaveAction(live, 'kill')) return false;
  if (liveRulesHaveAction(live, 'true-kill')) return false;
  if (liveRulesHaveAction(live, 'switch')) return false;
  if (c.gpgpuSpawnRuleGateEnabled && liveRulesHaveAction(live, 'spawn')) return false;
  if (predationTrueKillActive(c)) return false;
  if (predationBirthActive(c)) return false;
  return true;
}

/**
 * Split reservation kill gate (unit #501): the chain head's
 * reserved-split binding as the kill gate consumes it — the
 * junction binding, the tick capacity and a key identifying
 * the binding a held confirmation texture was built for.
 * The capacity is the level pool's slot count (the pool is
 * a fixed AUX_LEVEL_TEXTURE_SIZE square, and the split
 * level is its only commitment source in the current
 * runtime shape — the junction's caller input by design).
 * Null while no reserved split level stands.
 */
function resolveSplitKillBinding(
  c: ParticleConfig,
): { key: string; binding: SplitLevelBinding; capacity: number } | null {
  const source = resolveAuxLevelPlan(c).sources[0];
  if (!source || source.level !== 1
    || source.splitRuleId === undefined || source.splitCount === undefined) return null;
  return {
    key: `splitkill|${source.splitRuleId}|${source.splitCount}`,
    binding: { ruleId: source.splitRuleId, count: source.splitCount },
    capacity: AUX_LEVEL_TEXTURE_SIZE * AUX_LEVEL_TEXTURE_SIZE,
  };
}

export const GpgpuSystem: FC<GpgpuSystemProps> = React.memo(({ audioRef, config, isPlaying, posReadbackRef, pointCloudCaptureRef, pyroFeedRef, metaballHoldRef, stateCacheFrameProviderEnabled = true }) => {
  const { gl, camera, scene } = useThree();
  // Canvas-remount recovery (FIX-GS16-RECOVERY-U2-REBUILD):
  // the main scene captures the recovery layer's generation
  // once at mount and tags its live-hooks / frame notes with
  // it, mirroring the runtime's capture. Preview scenes
  // (stateCacheFrameProviderEnabled === false) never note,
  // the same discipline as the frame provider above.
  const canvasRecoveryMain = stateCacheFrameProviderEnabled !== false;
  const canvasRecoveryGenRef = useRef<number | null>(null);
  if (canvasRecoveryGenRef.current === null) {
    canvasRecoveryGenRef.current = getCanvasRecoveryGeneration();
  }
  const canvasRecoveryGen = canvasRecoveryGenRef.current;
  // Phase DH (DA3 path B): the latest frame's simulation targets,
  // published for the ?diag=1 diagnostic hook below. Inert unless
  // the hook is registered (URL parameter), and the ref itself is
  // three assignments per frame.
  const diagFrameRef = useRef<DiagnosticFrameContext | null>(null);
  // U3-1 (rigid ⇄ free two-way), design §4-3 / §4-4 / #7: the
  // reaction pass (new parts 1–3, built only while the reaction
  // resolves active on this route; lifecycle mirrors the N-Body
  // pass), the consumption ledger (one per scene; records are
  // keyed by the solver identity, so a rebuilt or released
  // solver expires its records at the next take), the frame's
  // resolved state (read by the diag hook) and the diag-only
  // trace / profile buffers (inert unless the ?diag=1 hook arms
  // them).
  const rigidReactionPassRef = useRef<GpgpuRigidReactionPass | null>(null);
  const rigidReactionLedgerRef = useRef<ReactionLedger | null>(null);
  // U-3 wiring (2026-12-21 judgment): the decided cap 3,600 is
  // handed to the scene's ledger (it was created without options,
  // i.e. uncapped).
  if (rigidReactionLedgerRef.current === null) rigidReactionLedgerRef.current = createReactionLedger({ maxMergedSources: REACTION_MAX_MERGED_SOURCES });
  const rigidReactionStateRef = useRef<RigidFreeReactionState>({ active: false, refused: null });
  const rigidReactionDiagRef = useRef<{
    traceFramesLeft: number;
    trace: Record<string, unknown>[];
    profileFramesLeft: number;
    profileMode: 'fenced' | 'plain';
    profile: Record<string, unknown>[];
    readbackCallMs: number[];
    frame: number;
  }>({ traceFramesLeft: 0, trace: [], profileFramesLeft: 0, profileMode: 'plain', profile: [], readbackCallMs: [], frame: 0 });
  // Layer 1 WP12 phase C: the liquid solver's resolved
  // scalars for the ?diag=1 hook's adaptive report, published
  // alongside the frame context below (plain assignments,
  // same discipline; null while the liquid pass does not
  // stand). The plan fields are the FIXED derivation
  // (planLiquidSubsteps) — the derivation the phase-C
  // diagnostic judgment is stated against; while the CFL
  // estimation stands, the executed count can be lower.
  const diagLiquidRef = useRef<{
    restDensity: number;
    errorTolerance: number;
    frameDt: number;
    substepCount: number;
    subDt: number;
    capped: boolean;
    cflEnabled: boolean;
  } | null>(null);
  // Golden Showcase GS-04 (isolated tree): the deterministic
  // mode keys of the CURRENT config, mirrored for the ?diag=1
  // hook below — the hook is registered once at mount, so it
  // cannot read the latest render's config prop directly.
  // Kept current by the effect beside the hook's own effect;
  // the initial value is the keys' defaults (mode off).
  const diagDeterministicRef = useRef({ mode: false, fps: 60 });
  // Golden Showcase GS-04 (isolated tree): mirror the
  // deterministic mode keys into the ref the diag hook reads.
  useEffect(() => {
    diagDeterministicRef.current = {
      mode: config.gpgpuDeterministicMode === true,
      fps: typeof config.gpgpuDeterministicFps === 'number'
        && Number.isFinite(config.gpgpuDeterministicFps)
        && config.gpgpuDeterministicFps > 0
        ? config.gpgpuDeterministicFps
        : 60,
    };
  }, [config.gpgpuDeterministicMode, config.gpgpuDeterministicFps]);
  // RealFlow option 4 (checkpoint bridge): the bridge's live
  // hooks are registered once at mount (below), so — the
  // diagDeterministicRef pattern — they read the latest
  // config and the active attribute-pass names through these
  // mirrors instead of a stale mount-time closure.
  const checkpointConfigRef = useRef(config);
  useEffect(() => {
    checkpointConfigRef.current = config;
  }, [config]);
  // PBR export wiring (unit 1): answer positions requests
  // from the capture path with the latest diag snapshot,
  // kicking an on-demand capture first. Registered once at
  // mount (the diag-hook discipline); the frame context is
  // read through diagFrameRef. The WebGL route answers null
  // (the capture path then keeps its raster snapshot).
  useEffect(() => {
    const onRequest = () => {
      const answer = (positions: Float32Array | null, velocities: Float32Array | null = null) => {
        window.dispatchEvent(new CustomEvent(PBR_EXPORT_POSITIONS_EVENT, {
          detail: { positions, velocities },
        }));
      };
      const ctx = diagFrameRef.current;
      const wg = ctx?.route === 'webgpu' ? ctx.webgpuState : null;
      if (!wg || ctx?.webgpuPingIsA === undefined) {
        answer(null);
        return;
      }
      void captureWebGPUDiagSnapshotOnDemand(wg, ctx.webgpuPingIsA)
        .then((snap) => answer(snap ? snap.positions : null, snap ? (snap.velocities ?? null) : null))
        .catch(() => answer(null));
    };
    window.addEventListener(PBR_EXPORT_POSITIONS_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(PBR_EXPORT_POSITIONS_REQUEST_EVENT, onRequest);
  }, []);
  const resetCheckpointLiveState = useRef<(time: number) => void>(() => {});
  const checkpointAttrNamesRef = useRef<string[]>([]);
  const diagPosBufRef = useRef<Float32Array | null>(null);
  const diagVelBufRef = useRef<Float32Array | null>(null);
  const diagOrientBufRef = useRef<Float32Array | null>(null);
  // BK-RF-FIX: scratch for the state-cache provider's liquid
  // stateB readback (the parked q pair), same reuse
  // discipline as the buffers above.
  const diagStateBBufRef = useRef<Float32Array | null>(null);
  const diagFluidBufRef = useRef<Float32Array | null>(null);
  // Layer 1 WP3 S0b: attribute readback buffer for the diag
  // hook's captureAttributesRaw (same reuse discipline as the
  // position / velocity buffers above).
  const diagAttrBufRef = useRef<Float32Array | null>(null);
  // Phase DL: the fluid pass's resolved final-field target for
  // this frame (see runFluidAdvectionPass). Whitewater and the
  // diagnostic hook read the field through this ref, never from
  // the ping state.
  const fluidFinalTargetRef = useRef<THREE.WebGLRenderTarget | null>(null);
  // Progressive depth-sort repair (PERF31): the driver for
  // the pool form's sort pass, created lazily on the first
  // sorted frame. It carries the previous frame's result
  // identity and the check machinery; while its conditions
  // are not met it delegates to the stock full sort, so the
  // produced order is unchanged (see lib/gpgpuSortRepair.ts).
  const sortRepairDriverRef = useRef<SortRepairDriver | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('diag') !== '1') return;
    // Golden Showcase GS-03 S1 (preregistration premise (2)):
    // the CPU readback counter (lib/gpgpuReadbackCounter.ts).
    // Enabled only for this hook's lifetime and fed by
    // wrapping the renderer's readRenderTargetPixels — the
    // single method every WebGL readback in the app goes
    // through — so the count covers the simulation's own
    // readbacks and this hook's alike; the WebGPU route's
    // readback helpers note themselves. The wrap is
    // installed through installCpuReadbackWrap, whose
    // installed flag keeps a second hook mounting over the
    // same renderer from wrapping the wrap (which would
    // count every readback twice). The wrap is restored
    // and the counter disabled in the cleanup below, and a
    // non-diag run never reaches any of this.
    setCpuReadbackCounterEnabled(true);
    resetCpuReadbackCounts();
    const restoreReadbackWrap = installCpuReadbackWrap(gl);
    let aov: DiagnosticAovRenderer | null = null;
    let aovTexSize = 0;
    // Gate measurement support (2026-11-27 re-gate): last fresh
    // WebGPU position readback, kept so the readback helper's
    // fallback (which returns the passed-in buffer) can be told
    // apart from a fresh result by reference.
    let webgpuLast: Float32Array | null = null;
    let hashGrid: HashGridSampler | null = null;
    // Layer 1 WP12 phase C: conservation sample series for
    // captureConservation's drift report, kept inside the hook
    // closure like grainsPrev below — later calls report drift
    // against the earlier samples without the caller shipping
    // snapshots back in. Cleared by resetConservationSamples.
    let conservationSamples: ConservationSample[] = [];
    // Grains spike (Phase 31 prep): previous captureGrainsMetrics
    // snapshot, kept inside the hook closure so a second call can
    // report the neighbour-set delta (metric A6) without shipping
    // raw pair lists to the caller. Null until the first call.
    // RealFlow option 4: bytes of the last checkpoint saved
    // through this hook, held for restoreCheckpointLast /
    // getCheckpointBytesBase64.
    let heldCheckpointBytes: Uint8Array | null = null;
    let grainsPrev: {
      count: number;
      pairCount: number;
      pairKeys: Set<number>;
      pairKeysTruncated: boolean;
      ages: Float32Array;
    } | null = null;
    // ETC-DIAG: the route-aware per-particle readback the
    // hook's raw instruments share. On the WebGL route this is
    // the historical readback pair into the diag buffers,
    // unchanged. On the WebGPU route the WebGL targets hold
    // frozen pre-route snapshots (they are never advanced by
    // the simulation), so the latest completed WebGPU
    // diagnostic snapshot is served instead — kicking its
    // refresh first, the captureState discipline — and while
    // none exists the resolution is not-ready and callers
    // report it rather than returning frozen data. The
    // decision itself is lib/webgpuDiagSnapshot's
    // resolveDiagReadback, pinned by unit tests.
    const readDiagFramePair = (ctx: DiagnosticFrameContext) => {
      const wg = ctx.route === 'webgpu' ? ctx.webgpuState : null;
      if (wg) refreshWebGPUDiagSnapshot(wg);
      // Freshness floor (DEM S62 follow-up): when the
      // served snapshot is missing or stale, kick an
      // on-demand capture so polling consumers converge
      // to a current pair even in heavy scenes where the
      // staged / mirror routes starve.
      if (wg && ctx.webgpuPingIsA !== undefined) {
        const meta = describeWebGPUDiagSnapshot(wg.diagSnapshot, wg.diagFrameCounter, performance.now());
        if (meta.stale) void captureWebGPUDiagSnapshotOnDemand(wg, ctx.webgpuPingIsA);
      }
      const resolved = resolveDiagReadback(
        ctx.route ?? 'webgl',
        wg ? wg.diagSnapshot : null,
        wg ? wg.diagFrameCounter : 0,
        performance.now(),
      );
      if (resolved.kind === 'webgpu-snapshot') {
        return {
          ok: true as const,
          pos: resolved.snapshot.positions,
          vel: resolved.snapshot.velocities,
          meta: resolved.meta as WebGPUDiagSnapshotMeta | null,
        };
      }
      if (resolved.kind === 'webgpu-not-ready') {
        return { ok: false as const, pos: null, vel: null, meta: resolved.meta as WebGPUDiagSnapshotMeta | null };
      }
      const count = ctx.texSize * ctx.texSize;
      if (!diagPosBufRef.current || diagPosBufRef.current.length !== count * 4) {
        diagPosBufRef.current = new Float32Array(count * 4);
      }
      if (!diagVelBufRef.current || diagVelBufRef.current.length !== count * 4) {
        diagVelBufRef.current = new Float32Array(count * 4);
      }
      gl.readRenderTargetPixels(ctx.posOut, 0, 0, ctx.texSize, ctx.texSize, diagPosBufRef.current);
      readbackParticleVelocities({
        gl,
        velOut: ctx.velOut,
        texSize: ctx.texSize,
        velReadbackRef: diagVelBufRef,
      });
      const pos = diagPosBufRef.current;
      const vel = diagVelBufRef.current;
      if (!pos || !vel) return { ok: false as const, pos: null, vel: null, meta: null };
      return { ok: true as const, pos, vel, meta: null };
    };
    const hook = {
      captureState: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        // Stage 0 S7 (plan A1): on the WebGPU route the WebGL
        // targets below are never advanced by the simulation,
        // so reading them returns frozen pre-route snapshots
        // (alternating A/B). Serve the latest completed WebGPU
        // diagnostic snapshot instead, with freshness metadata;
        // while none exists, report not-ready rather than
        // returning the frozen targets. The call also kicks the
        // next snapshot refresh, so repeated calls converge to
        // fresh data. The WebGL path below is unchanged.
        if (ctx.route === 'webgpu') {
          const wg = ctx.webgpuState;
          if (!wg) return { error: 'diag-snapshot-not-ready', route: 'webgpu' as const, available: false, stale: true, frame: null, capturedAtMs: null, latestFrame: 0 };
          refreshWebGPUDiagSnapshot(wg);
          const meta = describeWebGPUDiagSnapshot(wg.diagSnapshot, wg.diagFrameCounter, performance.now());
          // DEM-2 (REVIEW2): the same on-demand freshness
          // kick readDiagFramePair already has. This consumer
          // previously only polled the refresh routes, so in
          // heavy scenes where refresh starves it kept
          // reporting not-ready; while the snapshot is stale
          // and the ping side is known, kick an on-demand
          // capture so repeated calls converge. The kick is
          // fire-and-forget — what this call returns (the
          // existing snapshot or not-ready) is unchanged.
          if (meta.stale && ctx.webgpuPingIsA !== undefined) {
            void captureWebGPUDiagSnapshotOnDemand(wg, ctx.webgpuPingIsA);
          }
          const snap = wg.diagSnapshot;
          if (!snap) return { error: 'diag-snapshot-not-ready', ...meta };
          const state = captureDiagnosticState(snap.positions, snap.velocities, ctx.texSize, ctx.ageMax);
          const stats: Record<string, unknown> = {};
          for (const [id, r] of Object.entries(state.passes)) stats[id] = r.stats;
          return { texSize: state.texSize, stateHash: state.stateHash, stats, ...meta };
        }
        const count = ctx.texSize * ctx.texSize;
        if (!diagPosBufRef.current || diagPosBufRef.current.length !== count * 4) {
          diagPosBufRef.current = new Float32Array(count * 4);
        }
        if (!diagVelBufRef.current || diagVelBufRef.current.length !== count * 4) {
          diagVelBufRef.current = new Float32Array(count * 4);
        }
        gl.readRenderTargetPixels(ctx.posOut, 0, 0, ctx.texSize, ctx.texSize, diagPosBufRef.current);
        readbackParticleVelocities({
          gl,
          velOut: ctx.velOut,
          texSize: ctx.texSize,
          velReadbackRef: diagVelBufRef,
        });
        const pos = diagPosBufRef.current;
        const vel = diagVelBufRef.current;
        if (!pos || !vel) return { error: 'readback-failed' };
        const state = captureDiagnosticState(pos, vel, ctx.texSize, ctx.ageMax);
        const stats: Record<string, unknown> = {};
        for (const [id, r] of Object.entries(state.passes)) stats[id] = r.stats;
        return { texSize: state.texSize, stateHash: state.stateHash, stats };
      },
      // Gate measurement support (2026-11-27): per-particle aggregates
      // that captureState's pass stats cannot express — tangentiality
      // and angular momentum about a caller-supplied axis (A4 re-gate),
      // and the parked-particle fraction counted directly from the
      // position buffer (D2 re-gate). Diag-only: registered solely
      // under ?diag=1 like the rest of this hook, never called by the
      // app itself, and read-only over the same readback buffers.
      captureParticleAggregates: (axis?: [number, number, number]) => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const count = ctx.texSize * ctx.texSize;
        // ETC-DIAG: route-aware source (readDiagFramePair) —
        // on the WebGPU route the aggregates are computed over
        // the diagnostic snapshot, never the frozen targets.
        const frame = readDiagFramePair(ctx);
        if (!frame.ok) {
          return frame.meta
            ? { error: 'diag-snapshot-not-ready', ...frame.meta }
            : { error: 'readback-failed' };
        }
        const pos = frame.pos;
        const vel = frame.vel;
        const radii = new Float32Array(count);
        let sumR = 0;
        let sumV = 0;
        let maxR = 0;
        let parked = 0;
        for (let i = 0; i < count; i++) {
          const px = pos[i * 4]; const py = pos[i * 4 + 1]; const pz = pos[i * 4 + 2];
          const r = Math.hypot(px, py, pz);
          radii[i] = r;
          sumR += r;
          if (r > maxR) maxR = r;
          if (r > 1000) parked++;
          sumV += Math.hypot(vel[i * 4], vel[i * 4 + 1], vel[i * 4 + 2]);
        }
        const sorted = Float32Array.from(radii).sort();
        const pick = (q: number) => sorted[Math.min(count - 1, Math.floor(q * count))];
        const out: Record<string, unknown> = {
          count,
          meanAbsPos: sumR / count,
          posP50: pick(0.5),
          posP99: pick(0.99),
          posMax: maxR,
          meanAbsVel: sumV / count,
          parkedFraction: parked / count,
        };
        if (axis) {
          let ax = axis[0]; let ay = axis[1]; let az = axis[2];
          const al = Math.hypot(ax, ay, az) || 1;
          ax /= al; ay /= al; az /= al;
          let tanSum = 0;
          let tanN = 0;
          let angSum = 0;
          let angPos = 0;
          let angN = 0;
          for (let i = 0; i < count; i++) {
            const px = pos[i * 4]; const py = pos[i * 4 + 1]; const pz = pos[i * 4 + 2];
            const vx = vel[i * 4]; const vy = vel[i * 4 + 1]; const vz = vel[i * 4 + 2];
            const r = radii[i];
            const v = Math.hypot(vx, vy, vz);
            if (r > 1e-6 && v > 1e-6) {
              tanSum += Math.abs((vx * px + vy * py + vz * pz) / (v * r));
              tanN++;
              const lx = py * vz - pz * vy;
              const ly = pz * vx - px * vz;
              const lz = px * vy - py * vx;
              const la = lx * ax + ly * ay + lz * az;
              angSum += la;
              if (la > 0) angPos++;
              angN++;
            }
          }
          out.axis = [ax, ay, az];
          out.tangentiality = tanN ? tanSum / tanN : null;
          out.angMomMean = angN ? angSum / angN : null;
          out.angMomSignRate = angN ? angPos / angN : null;
          out.angMomCount = angN;
        }
        if (frame.meta) Object.assign(out, frame.meta);
        return out;
      },
      // Layer 1 WP12 phase C (gate measurement support):
      // conservation diagnostics over the same readback pair
      // captureParticleAggregates uses — the whole-pool
      // conserved quantities of lib/conservationDiagnostics.ts
      // (kinetic / potential / total energy, momentum,
      // angular momentum) reduced on the CPU from one frame's
      // positions + velocities, plus the drift of those
      // quantities across this hook's sample series (one
      // sample appended per call; resetConservationSamples
      // clears it). Frame-boundary granularity only: the
      // readback is the published frame's outputs, never a
      // mid-frame state. Params default to the grammar's
      // defaults (unit mass, no gravity ⇒ the potential is
      // identically zero); a caller studying a gravity scene
      // passes the field explicitly. Diag-only and read-only
      // like the rest of this hook; nothing here runs unless
      // the hook is invoked.
      captureConservation: (params?: ConservationParams) => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        // ETC-DIAG: route-aware source (readDiagFramePair) —
        // on the WebGPU route the totals are computed over the
        // diagnostic snapshot, never the frozen targets.
        const frame = readDiagFramePair(ctx);
        if (!frame.ok) {
          return frame.meta
            ? { error: 'diag-snapshot-not-ready', ...frame.meta }
            : { error: 'readback-failed' };
        }
        const pos = frame.pos;
        const vel = frame.vel;
        const snapshot = computeConservationTotals({ positions: pos, velocities: vel }, params ?? {});
        conservationSamples.push({ time: ctx.simTime, snapshot });
        return {
          texSize: ctx.texSize,
          simTime: ctx.simTime,
          snapshot,
          sampleCount: conservationSamples.length,
          drift: conservationSamples.length > 1 ? analyzeConservationDrift(conservationSamples) : null,
          ...(frame.meta ? frame.meta : {}),
        };
      },
      resetConservationSamples: () => {
        conservationSamples = [];
        return { ok: true };
      },
      // Layer 1 WP12 phase C (gate measurement support): the
      // adaptive step control's diagnostic consumption — the
      // first consumer of the gpgpuLiquidErrorTolerance key.
      // Measures the liquid state's mean density error (the
      // pass's diag reduction over stateB's density channel),
      // resolves the tolerance into controller params
      // (adaptiveStepParamsFromTolerance) and returns
      // decideAdaptiveStep's judgment of the published fixed
      // plan's substep dt as a REPORT ONLY: nothing here feeds
      // back into the runner's plan, the CFL path, or any
      // uniform — the executed derivation is untouched (the
      // applied form is phase C's full shape, gated on its
      // own opt-in decision). While the CFL estimation
      // stands, the executed substep count can be lower than
      // the judged fixed plan's; the report carries the plan
      // it judged so the two are never confused.
      captureLiquidAdaptiveReport: () => {
        const pass = getActiveLiquidPass();
        if (!pass) return { error: 'liquid-off' };
        const liquidDiag = diagLiquidRef.current;
        if (!liquidDiag) return { error: 'no-frame-yet' };
        if (!pass.stateStarted) return { error: 'liquid-not-started' };
        if (!(liquidDiag.subDt > 0)) return { error: 'no-positive-step' };
        const meanDensityError = pass.measureMeanDensityError(gl, liquidDiag.restDensity);
        if (!Number.isFinite(meanDensityError)) return { error: 'density-readback-failed' };
        const params = adaptiveStepParamsFromTolerance(liquidDiag.errorTolerance);
        const decision = decideAdaptiveStep({
          errorEstimate: meanDensityError,
          dt: liquidDiag.subDt,
          params,
        });
        return {
          applied: false,
          restDensity: liquidDiag.restDensity,
          errorTolerance: liquidDiag.errorTolerance,
          meanDensityError,
          frameDt: liquidDiag.frameDt,
          plan: {
            substepCount: liquidDiag.substepCount,
            subDt: liquidDiag.subDt,
            capped: liquidDiag.capped,
            cflEnabled: liquidDiag.cflEnabled,
          },
          decision,
        };
      },
      // Gate measurement support (2026-11-27 re-gate): raw
      // per-particle position/velocity readback over the same
      // buffers captureState uses. For measurements the pass
      // stats cannot express (1-frame Δv, exact park fraction).
      // Read-only, diag-only like the rest of this hook.
      // ETC-DIAG: the source is route-aware (readDiagFramePair)
      // — on the WebGPU route the snapshot's arrays are served
      // with their freshness metadata, and while no snapshot
      // exists this reports 'diag-snapshot-not-ready' instead
      // of the frozen WebGL targets it used to return.
      captureParticlesRaw: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const frame = readDiagFramePair(ctx);
        if (!frame.ok) {
          return frame.meta
            ? { error: 'diag-snapshot-not-ready', ...frame.meta }
            : { error: 'readback-failed' };
        }
        const base = { texSize: ctx.texSize, pos: Array.from(frame.pos), vel: Array.from(frame.vel) };
        return frame.meta ? { ...base, ...frame.meta } : base;
      },
      // GS-07 latency countermeasures (C8, 2026-12-06): the
      // published flow field's diagnostic snapshot
      // (publication sequence + mean vectors, full frame
      // and an optional texel ROI) — the attribution
      // instrument for a step that did not respond:
      // whether a fresh field was published, and what it
      // said, is read here instead of inferred from the
      // particles. Read-only, diag-only like the rest of
      // this hook.
      captureFlowField: (roi?: { x0: number; y0: number; x1: number; y1: number }) => getFlowFieldDiag(roi),
      // Golden Showcase GS-04 (isolated tree, 2026-11-29):
      // deterministic measurement. Runs the deterministic
      // job envelope (lib/gpgpuDeterministicMeasure.ts) at
      // the gpgpuDeterministicFps key's rate and returns the
      // pos/vel readback of each requested step — the
      // captureParticlesRaw shape, but of an exact step on
      // the reset clock instead of the last completed live
      // frame. Gated on the gpgpuDeterministicMode key: with
      // the mode off this refuses, so a measurement can never
      // silently run under realtime conditions and be
      // recorded as a deterministic one. Step counts are the
      // caller's measurement condition (design §3.3); fps
      // and the mode come from the config keys, mirrored in
      // diagDeterministicRef. The route recorded is the live
      // frame's at call time (the job's remount settles on
      // the same route; the review sheet also records it
      // from captureState after the run). Async: resolves
      // when the job finishes and the scene is live again —
      // note the remount replaces this hook registration, so
      // callers re-read window.__kaloDiag for later calls.
      runDeterministicCapture: async (args?: { warmupSteps?: number; sampleSteps?: number[] }) => {
        const det = diagDeterministicRef.current;
        if (!det.mode) return { error: 'deterministic-mode-off' };
        if (!args || !Array.isArray(args.sampleSteps) || args.sampleSteps.length === 0) {
          return { error: 'sample-steps-required' };
        }
        const route = diagFrameRef.current?.route ?? null;
        try {
          const result = await runDeterministicMeasurement({
            fps: det.fps,
            warmupSteps: args.warmupSteps,
            sampleSteps: args.sampleSteps,
          });
          return {
            mode: true as const,
            fps: result.fps,
            warmupSteps: result.warmupSteps,
            route,
            samples: result.samples.map((s) => ({
              step: s.step,
              timeSeconds: s.timeSeconds,
              texSize: s.texSize,
              pos: Array.from(s.positions),
              vel: Array.from(s.velocities),
            })),
          };
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) };
        }
      },
      // Golden Showcase GS-15 (readback redesign, isolated
      // tree): deterministic frame capture. Runs the same
      // job envelope as runDeterministicCapture (lib/
      // gpgpuDeterministicMeasure.ts) for exactly one frame
      // at the caller's pixel size and returns the
      // presented frame itself as a PNG — the readback the
      // GS-15 gate 1 calibration re-take measures (its
      // observable is the presented output, read from the
      // final presentation buffer in-task, never an
      // intermediate target). Gated on the
      // gpgpuDeterministicMode key exactly like the
      // capture above: with the mode off this refuses, so
      // a frame can never be silently taken under realtime
      // conditions and recorded as a deterministic one.
      // Width / height / warmup are the caller's
      // measurement conditions (design §2-3); fps and the
      // mode come from the config keys, mirrored in
      // diagDeterministicRef. Async: resolves when the job
      // finishes and the scene is live again — note the
      // remount replaces this hook registration, so
      // callers re-read window.__kaloDiag for later calls.
      runDeterministicRender: async (args?: { width?: number; height?: number; warmupFrames?: number }) => {
        const det = diagDeterministicRef.current;
        if (!det.mode) return { error: 'deterministic-mode-off' };
        const width = args?.width;
        const height = args?.height;
        if (
          typeof width !== 'number' || typeof height !== 'number'
          || !Number.isInteger(width) || !Number.isInteger(height)
          || width <= 0 || height <= 0
        ) {
          return { error: 'size-required' };
        }
        try {
          const result = await runDeterministicFrameCapture({
            fps: det.fps,
            width,
            height,
            warmupFrames: args?.warmupFrames,
          });
          // The checkpoint bridge's base64 hand-off,
          // verbatim (chunked String.fromCharCode + btoa).
          let binary = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < result.png.length; i += chunkSize) {
            binary += String.fromCharCode(...result.png.subarray(i, i + chunkSize));
          }
          return {
            width: result.width,
            height: result.height,
            warmupFrames: result.warmupFrames,
            fps: result.fps,
            pngBase64: btoa(binary),
          };
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) };
        }
      },
      // Layer 1 WP3 S0b (gate measurement support): attribute
      // readback — the missing half that left the layer-1
      // confirm gate's items 2 (WP2 mappings / set-attr) and 10
      // (WP3 #9, dynamic attribute expressions) unmeasurable.
      // captureAttributesInfo is the light premise check (which
      // stages stood this frame, which stage the consumers
      // read); captureAttributesRaw returns one stage's full
      // per-particle RGBA values (slots 0..3 for the GPU stages
      // and the bake, 4..7 for 'extBake') so a gate can compare
      // them against the CPU twin (lib/gpgpuAttributes.ts /
      // lib/expressionGlsl.ts evaluate the same expressions).
      // Stage names: 'bake' | 'extBake' | 'dyn' | 'feedback' |
      // 'chain' | 'mapping' | 'ruleWrite' | 'final' (default;
      // the stage ctx.attrFinalStage names). Read-only and
      // diag-only like the rest of this hook: the GPU stages are
      // read through readRenderTargetPixels over the targets
      // the frame published, the bakes through the DataTexture
      // arrays the runtime built — nothing here renders,
      // writes, or changes what the consumers read.
      captureAttributesInfo: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        return {
          texSize: ctx.texSize,
          finalStage: ctx.attrFinalStage,
          stages: {
            bake: ctx.attrBakeData !== null,
            extBake: ctx.attrExtBakeData !== null,
            dyn: ctx.attrDynTarget !== null,
            feedback: ctx.attrFeedbackTarget !== null,
            chain: ctx.attrChainTarget !== null,
            mapping: ctx.attrMappingTarget !== null,
            ruleWrite: ctx.attrRuleWriteTarget !== null,
          },
        };
      },
      captureAttributesRaw: (stage?: string) => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const wanted = typeof stage === 'string' && stage ? stage : 'final';
        const resolved = wanted === 'final' ? ctx.attrFinalStage : wanted;
        if (resolved === 'bake' || resolved === 'extBake') {
          const data = resolved === 'bake' ? ctx.attrBakeData : ctx.attrExtBakeData;
          if (!data) return { error: 'no-attr-stage', stage: resolved };
          return { texSize: ctx.texSize, stage: resolved, values: Array.from(data) };
        }
        const target =
          resolved === 'dyn' ? ctx.attrDynTarget
          : resolved === 'feedback' ? ctx.attrFeedbackTarget
          : resolved === 'chain' ? ctx.attrChainTarget
          : resolved === 'mapping' ? ctx.attrMappingTarget
          : resolved === 'ruleWrite' ? ctx.attrRuleWriteTarget
          : null;
        if (!target) return { error: 'no-attr-stage', stage: resolved };
        const count = ctx.texSize * ctx.texSize;
        if (!diagAttrBufRef.current || diagAttrBufRef.current.length !== count * 4) {
          diagAttrBufRef.current = new Float32Array(count * 4);
        }
        gl.readRenderTargetPixels(target, 0, 0, ctx.texSize, ctx.texSize, diagAttrBufRef.current);
        const values = diagAttrBufRef.current;
        if (!values) return { error: 'readback-failed' };
        return { texSize: ctx.texSize, stage: resolved, values: Array.from(values) };
      },
      // Golden Showcase GS-03 S1 (preregistration premise
      // (2)): the CPU readback counter's runner surface. The
      // GS-03 layer-1 gate's item (iv) — zero CPU readbacks
      // during the evaluation window — is proven by resetting
      // the counter at the window's start and reading it at
      // the end; any readback anywhere in the app (the
      // simulation's own included) in between raises the
      // count. Aggregation reads stay outside the window by
      // the preregistration's own rule (§3), and they count
      // too when called, so a script that breaks the rule is
      // visible in the count rather than silently exempt.
      // Read-only apart from the reset, diag-only like the
      // rest of this hook.
      getReadbackCounts: () => getCpuReadbackCounts(),
      resetReadbackCounts: () => {
        resetCpuReadbackCounts();
        return getCpuReadbackCounts();
      },
      // Adaptive SPH stage 1 (foundation Ki-10 remainder):
      // the SPH grid's stats surface — the calibration
      // ladder's L4 (ADAPTIVE_SPH_GPU_LADDER_PREP.md) reads
      // the grid build's overflow drop count here to prove
      // the high-density scene actually overflowed cells.
      // Read-only and diag-only like the rest of this
      // hook: the values are the last consumed GPU stats
      // readback on the live WebGPU state (refreshed by
      // the step on adaptive frames); nothing here
      // renders, writes, or changes what the consumers
      // read. `active` is false until an adaptive frame
      // has built a grid; `statsReadbacks` counts completed
      // readbacks so a caller can wait for a fresh value.
      getSphGridStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.webgpuState) return { error: 'no-webgpu-state' };
        return getWebGPUSphGridStats(ctx.webgpuState);
      },
      // Adaptive SPH stage 2: the split / merge judge's
      // counters surface — the stage-4 calibration
      // ladder reads the candidate counts (and the
      // uncertain count, the overflow declaration) here.
      // Read-only and diag-only like the grid stats
      // above: the values are the last consumed GPU
      // counters readback on the live WebGPU state
      // (refreshed by the step on adaptive frames).
      // `active` is false until an adaptive frame has
      // created the state; `countersReadbacks` counts
      // completed readbacks so a caller can wait for a
      // fresh value.
      getSphJudgeStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.webgpuState) return { error: 'no-webgpu-state' };
        return getWebGPUSphJudgeStats(ctx.webgpuState);
      },
      // DEM angle re-measure premise work (registration
      // DEM_PLAN10_ANGLE_REMEASURE section 3, placement
      // sheet approved 2026-12-01): the diagnostic
      // placement write port. Writes positions and
      // velocities (product units, world per frame) for
      // a slot range into the current ping's input
      // buffers, and zeroes the DEM angular velocity xyz
      // for the range (generation counter in w preserved,
      // verified on the device). Diag-only: nothing in
      // the production path calls this, and the P1 pour
      // driver reaches it only through this hook. The
      // written particles meet the lifecycle's teleport
      // rule on the next step (history clear + orientation
      // re-init), confirmed by premise check 6-1.
      writeParticlePlacement: (
        start: number,
        positions: ArrayLike<number>,
        velocities: ArrayLike<number>,
      ) => {
        const ctx = diagFrameRef.current;
        if (!ctx) return Promise.resolve({ ok: false as const, error: 'no-frame-yet' });
        if (!ctx.webgpuState) return Promise.resolve({ ok: false as const, error: 'no-webgpu-state' });
        if (ctx.webgpuPingIsA === undefined) return Promise.resolve({ ok: false as const, error: 'no-webgpu-ping' });
        return writeWebGPUParticlePlacement(ctx.webgpuState, ctx.webgpuPingIsA, start, positions, velocities);
      },
      // Item 5(b) observable rebuild (2026-12-01): the slot →
      // emitter assignment the product itself computes, read
      // back for the gate measurement whose attribution moved
      // from birth position to assignment (expanded-ruler/
      // ITEM5B_OBSERVABLE_REBUILD.md §2). The assignment is a
      // pure function of the live config and texSize — the
      // same resolveEmitterList resolution the bake consumes
      // (useGpgpuRuntime) and the column pack encodes
      // (lib/gpgpuPathAssets.ts), walked per slot with the
      // product's own emitterIndexForIndex. Read-only and
      // diag-only like the rest of this hook: nothing here
      // renders, writes, or changes what the consumers read,
      // and the measurement script independently recomputes
      // the rule from the authored config and refuses to
      // measure unless the two agree on every slot.
      captureEmitterAssignments: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const cfg = checkpointConfigRef.current;
        const resolution = resolveEmitterList(cfg);
        const texSize = ctx.texSize;
        const count = texSize * texSize;
        const assignments: number[] = [];
        for (let i = 0; i < count; i += 1) {
          assignments.push(emitterIndexForIndex(resolution.emitters, i, texSize));
        }
        const poolCounts = resolution.emitters.map(() => 0);
        for (const a of assignments) poolCounts[a] += 1;
        return {
          texSize,
          count,
          listAuthored: resolution.listAuthored,
          emitters: resolution.emitters.map((e) => ({
            weight: e.weight,
            share: e.share,
            cumWeightEnd: e.cumWeightEnd,
          })),
          poolCounts,
          assignments,
        };
      },
      // Gate measurement support (stage-4 gate fix round 2):
      // the motion-blur velocity field, read back from the
      // target the capture published through the shared store,
      // plus the capture's own diag counters — together they
      // separate "capture never published" (published=false /
      // skip reasons) from "published but empty" (coverage 0)
      // from "field present" (the stage's binding is then the
      // only remaining suspect). Read-only, diag-only.
      captureMotionVelocityStats: () => {
        const capture = getMotionCaptureDiagState();
        const src = getMotionVelocitySource();
        if (!src) return { published: false, capture };
        if (!src.target) return { published: true, capture, error: 'no-target-published' };
        const width = src.target.width;
        const height = src.target.height;
        // The velocity target is HalfFloatType; three returns
        // the half bits verbatim, decoded by the stats helper.
        const buf = new Uint16Array(width * height * 4);
        gl.readRenderTargetPixels(src.target, 0, 0, width, height, buf);
        const stats = motionVelocityStatsFromReadback(buf);
        return { published: true, capture, width, height, ...stats };
      },
      // Gate measurement support (stage-4 gate fix round 3):
      // the motion-blur PASS side of the same separation —
      // what the most recent render actually bound (the ready
      // flag it set and the bound texture's dimensions),
      // recorded by the pass itself as it reads the shared
      // store in render(). With captureMotionVelocityStats
      // this closes the loop without pixel inference:
      // published + pass renders with lastVelocityReady true
      // means the stage really gathers. Read-only, diag-only.
      captureMotionBlurPassStats: () => getMotionBlurPassDiagState(),
      // Gate measurement support: the contact pass's latest
      // record, aggregated (.r = hits accumulated, .g = hit of
      // the latest step). For the hit lighting rate and the
      // hits distribution, which REP condBits only expose
      // per-rule.
      captureContactStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.contactTarget) return { error: 'no-contact-pass', suppressed: ctx.contactSuppressed };
        const size = ctx.contactTarget.width;
        const count = size * size;
        const buf = new Float32Array(count * 4);
        gl.readRenderTargetPixels(ctx.contactTarget, 0, 0, size, size, buf);
        let hit = 0;
        let ge1 = 0;
        let ge3 = 0;
        let sum = 0;
        for (let i = 0; i < count; i++) {
          const hits = buf[i * 4];
          if (buf[i * 4 + 1] > 0.5) hit++;
          if (hits >= 0.5) ge1++;
          if (hits >= 2.5) ge3++;
          sum += hits;
        }
        return {
          texSize: size,
          count,
          hitRate: hit / count,
          hitsGe1Rate: ge1 / count,
          hitsGe3Rate: ge3 / count,
          hitsMean: sum / count,
          suppressed: ctx.contactSuppressed,
        };
      },
      // Gate measurement support (2026-11-27 re-gate 2): the
      // Aux level-1 inheritance texture read back directly —
      // the same RT the Aux draw material samples — aggregated
      // over the active child texels (Aux position not in the
      // park form (0, -9999, 0)). For the C4-1 reach premise:
      // whether the inherited colour values actually arrive in
      // the texture the draw consumes, separated from what the
      // screenshot ratios can show. Read-only, diag-only.
      captureInheritStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.auxInheritTarget) return { error: 'no-inherit-target' };
        if (!ctx.auxPosLatest) return { error: 'no-aux' };
        const size = ctx.auxInheritTarget.width;
        if (ctx.auxPosLatest.width !== size) return { error: 'size-mismatch' };
        const count = size * size;
        const rgb = new Float32Array(count * 4);
        const pos = new Float32Array(count * 4);
        gl.readRenderTargetPixels(ctx.auxInheritTarget, 0, 0, size, size, rgb);
        gl.readRenderTargetPixels(ctx.auxPosLatest, 0, 0, size, size, pos);
        let active = 0;
        let nzActive = 0;
        let nearActive = 0;
        let nzAll = 0;
        let nearAll = 0;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        for (let i = 0; i < count; i++) {
          const r = rgb[i * 4];
          const g = rgb[i * 4 + 1];
          const b = rgb[i * 4 + 2];
          const nz = r !== 0 || g !== 0 || b !== 0;
          const near = r >= 0.8 && g <= 0.2 && b <= 0.2;
          if (nz) nzAll++;
          if (near) nearAll++;
          if (pos[i * 4 + 1] > -9000) {
            active++;
            sr += r;
            sg += g;
            sb += b;
            if (nz) nzActive++;
            if (near) nearActive++;
          }
        }
        return {
          texSize: size,
          count,
          activeCount: active,
          nonzeroActiveRate: active ? nzActive / active : 0,
          nearParentActiveRate: active ? nearActive / active : 0,
          nonzeroAllRate: nzAll / count,
          nearParentAllRate: nearAll / count,
          meanRgbActive: active ? [sr / active, sg / active, sb / active] : [0, 0, 0],
        };
      },
      // Gate measurement support (2026-11-27 stage-2 confirm):
      // the level-2 (chain) counterpart of captureInheritStats —
      // the Aux2 inheritance texture read back directly (the
      // same RT the Aux2 draw material samples), aggregated over
      // the active grandchild texels (Aux2 position not in the
      // park form). Same yardstick as level 1: nonzero rate and
      // near-parent-slot rate over active texels. Read-only,
      // diag-only.
      captureInherit2Stats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.aux2InheritTarget) return { error: 'no-inherit2-target' };
        if (!ctx.aux2PosLatest) return { error: 'no-aux2' };
        const size = ctx.aux2InheritTarget.width;
        if (ctx.aux2PosLatest.width !== size) return { error: 'size-mismatch' };
        const count = size * size;
        const rgb = new Float32Array(count * 4);
        const pos = new Float32Array(count * 4);
        gl.readRenderTargetPixels(ctx.aux2InheritTarget, 0, 0, size, size, rgb);
        gl.readRenderTargetPixels(ctx.aux2PosLatest, 0, 0, size, size, pos);
        let active = 0;
        let nzActive = 0;
        let nearActive = 0;
        let nzAll = 0;
        let nearAll = 0;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        for (let i = 0; i < count; i++) {
          const r = rgb[i * 4];
          const g = rgb[i * 4 + 1];
          const b = rgb[i * 4 + 2];
          const nz = r !== 0 || g !== 0 || b !== 0;
          const near = r >= 0.8 && g <= 0.2 && b <= 0.2;
          if (nz) nzAll++;
          if (near) nearAll++;
          if (pos[i * 4 + 1] > -9000) {
            active++;
            sr += r;
            sg += g;
            sb += b;
            if (nz) nzActive++;
            if (near) nearActive++;
          }
        }
        return {
          texSize: size,
          count,
          activeCount: active,
          nonzeroActiveRate: active ? nzActive / active : 0,
          nearParentActiveRate: active ? nearActive / active : 0,
          nonzeroAllRate: nzAll / count,
          nearParentAllRate: nearAll / count,
          meanRgbActive: active ? [sr / active, sg / active, sb / active] : [0, 0, 0],
        };
      },
      // GS-03 consumer side (A5): the lineage textures (unit
      // 1) and the Aux REP targets (unit 2) read back directly
      // — the same RTs the Aux draw materials sample and the
      // rule-eval passes write — aggregated over the active
      // texels of each chain level by the pure summarizers in
      // lib/auxLineageStats.ts. Per level: the lineage summary
      // (recorded rate, cohort populations, generation and
      // birth-snapshot stats) and, while the level's Aux REP
      // stands, the REP state distribution. A level whose
      // lineage target does not exist reports
      // { error: 'no-lineage-target' } in its slot instead of
      // failing the whole capture. Read-only, diag-only.
      captureLineageStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const readLevel = (
          lineageTarget: THREE.WebGLRenderTarget | null,
          repTarget: THREE.WebGLRenderTarget | null,
          posTarget: THREE.WebGLRenderTarget | null,
        ) => {
          if (!lineageTarget) return { error: 'no-lineage-target' };
          if (!posTarget) return { error: 'no-aux-pos' };
          const size = lineageTarget.width;
          if (posTarget.width !== size) return { error: 'size-mismatch' };
          const count = size * size;
          const lineage = new Float32Array(count * 4);
          const pos = new Float32Array(count * 4);
          gl.readRenderTargetPixels(lineageTarget, 0, 0, size, size, lineage);
          gl.readRenderTargetPixels(posTarget, 0, 0, size, size, pos);
          const summary = summarizeLineageTexels(lineage, pos, size);
          let rep: ReturnType<typeof summarizeAuxRepTexels> | { error: string } = { error: 'no-rep-target' };
          if (repTarget) {
            if (repTarget.width !== size) {
              rep = { error: 'size-mismatch' };
            } else {
              const repBuf = new Float32Array(count * 4);
              gl.readRenderTargetPixels(repTarget, 0, 0, size, size, repBuf);
              rep = summarizeAuxRepTexels(repBuf, pos, size);
            }
          }
          return { ...summary, rep };
        };
        return {
          level1: readLevel(ctx.auxLineageTarget, ctx.auxRepTarget, ctx.auxPosLatest),
          level2: readLevel(ctx.aux2LineageTarget, ctx.aux2RepTarget, ctx.aux2PosLatest),
          level3: readLevel(ctx.aux3LineageTarget, ctx.aux3RepTarget, ctx.aux3PosLatest),
        };
      },
      // GS-03 (v) raw lineage port: the same lineage
      // targets read back texel by texel — one record per
      // recorded texel (parent index, birth snapshot,
      // cohort key, generation), extracted by the pure
      // extractLineageRecords in lib/auxLineageStats.ts —
      // so a measurement can check the per-child parent
      // correspondence directly instead of through the
      // summary constraints captureLineageStats returns.
      // Same error slots as captureLineageStats.
      // Read-only, diag-only.
      captureLineageRaw: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const readLevel = (
          lineageTarget: THREE.WebGLRenderTarget | null,
          posTarget: THREE.WebGLRenderTarget | null,
        ) => {
          if (!lineageTarget) return { error: 'no-lineage-target' };
          if (!posTarget) return { error: 'no-aux-pos' };
          const size = lineageTarget.width;
          if (posTarget.width !== size) return { error: 'size-mismatch' };
          const count = size * size;
          const lineage = new Float32Array(count * 4);
          const pos = new Float32Array(count * 4);
          gl.readRenderTargetPixels(lineageTarget, 0, 0, size, size, lineage);
          gl.readRenderTargetPixels(posTarget, 0, 0, size, size, pos);
          return extractLineageRecords(lineage, pos, size);
        };
        return {
          level1: readLevel(ctx.auxLineageTarget, ctx.auxPosLatest),
          level2: readLevel(ctx.aux2LineageTarget, ctx.aux2PosLatest),
          level3: readLevel(ctx.aux3LineageTarget, ctx.aux3PosLatest),
        };
      },
      // Gate measurement support (2026-11-27 stage-2 B-group):
      // the spin channel's state texture read back directly —
      // circular mean angle and circular variance of .x over
      // all texels, plus the mean angular velocity (.y). The
      // B3 gate compares two captures to measure the mean
      // angle advance. Read-only, diag-only.
      captureSpinStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.spinTarget) return { error: 'no-spin-target' };
        const size = ctx.spinTarget.width;
        const count = size * size;
        const buf = new Float32Array(count * 4);
        gl.readRenderTargetPixels(ctx.spinTarget, 0, 0, size, size, buf);
        let sc = 0;
        let ss = 0;
        let sumOmega = 0;
        let sumAngleRaw = 0;
        for (let i = 0; i < count; i++) {
          const a = buf[i * 4];
          sc += Math.cos(a);
          ss += Math.sin(a);
          sumOmega += buf[i * 4 + 1];
          sumAngleRaw += a;
        }
        const meanCos = count ? sc / count : 0;
        const meanSin = count ? ss / count : 0;
        const resultant = Math.sqrt(meanCos * meanCos + meanSin * meanSin);
        return {
          texSize: size,
          count,
          meanAngle: Math.atan2(meanSin, meanCos),
          // Stage-4 gate fix round 2: the arithmetic mean of
          // the accumulated angle (.x) itself, alongside the
          // circular mean above — differencing two captures of
          // this field measures the mean angle advance without
          // wrap ambiguity while the accumulation is coherent.
          meanAngleRaw: count ? sumAngleRaw / count : 0,
          circularVariance: 1 - resultant,
          meanOmega: count ? sumOmega / count : 0,
        };
      },
      // Gate measurement support (stage 4, G4-1 (a)): the
      // orient channel's posture texture read back directly —
      // the mean per-texel rotation angle (2·acos(|w|)) and
      // the mean quaternion over all texels. The G4-1 gate
      // compares the mean angle against the analytic value
      // (angular velocity × elapsed time). Read-only,
      // diag-only.
      captureOrientStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.orientTarget) return { error: 'no-orient-target' };
        const size = ctx.orientTarget.width;
        const count = size * size;
        const buf = new Float32Array(count * 4);
        gl.readRenderTargetPixels(ctx.orientTarget, 0, 0, size, size, buf);
        const summarize = (b: Float32Array) => {
          let sumAngle = 0;
          let sx = 0;
          let sy = 0;
          let sz = 0;
          let sw = 0;
          for (let i = 0; i < count; i++) {
            const w = b[i * 4 + 3];
            sumAngle += 2 * Math.acos(Math.min(1, Math.abs(w)));
            sx += b[i * 4];
            sy += b[i * 4 + 1];
            sz += b[i * 4 + 2];
            sw += w;
          }
          return {
            meanAngle: count ? sumAngle / count : 0,
            meanQuat: count ? [sx / count, sy / count, sz / count, sw / count] : [0, 0, 0, 0],
          };
        };
        const cur = summarize(buf);
        // Stage-4 gate fix round 2 (G4-1 (a) triage): the
        // same summary for BOTH ping-pong sides plus the
        // pass's hasState / elapsed echo, via the pass's
        // diag-only introspection. One side at identity
        // points at the feedback path; both sides at identity
        // at reset / increment. sides is null when the frame's
        // orient target does not belong to the active pass.
        let sides: { readIndex: number; perSide: { meanAngle: number; meanQuat: number[] }[] } | null = null;
        let hasState: boolean | null = null;
        let elapsed: number | null = null;
        const pass = getActiveOrientPass();
        if (pass && pass.currentTarget === ctx.orientTarget) {
          const perSide = pass.targets.map((rt) => {
            if (rt === ctx.orientTarget) return cur;
            const b = new Float32Array(count * 4);
            gl.readRenderTargetPixels(rt, 0, 0, size, size, b);
            return summarize(b);
          });
          sides = { readIndex: pass.readIndex, perSide };
          hasState = pass.stateStarted;
          elapsed = pass.elapsedSeconds;
        }
        return {
          texSize: size,
          count,
          meanAngle: cur.meanAngle,
          meanQuat: cur.meanQuat,
          sides,
          hasState,
          elapsed,
        };
      },
      // Gate measurement support (stage-4 gate fix round 2,
      // G4-1 (b)): the drawn long axis rebuilt per texel from
      // the velocity / spin / orient readbacks, composed
      // exactly as the geometry vertex composes it
      // (lookRot(vel̂) · rotY(spin) · quatMat(quat) · ẑ), and
      // its angle against the velocity direction. Readbacks
      // reuse the same gl.readRenderTargetPixels route as
      // captureSpinStats / captureOrientStats; the pure
      // per-texel math lives in computeVelocityAlignStats
      // (components/gpgpuOrientPass.ts). Read-only, diag-only.
      captureVelocityAlignStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const size = ctx.texSize;
        const count = size * size;
        const vel = new Float32Array(count * 4);
        gl.readRenderTargetPixels(ctx.velOut, 0, 0, size, size, vel);
        let spin: Float32Array | null = null;
        if (ctx.spinTarget && ctx.spinTarget.width === size) {
          spin = new Float32Array(count * 4);
          gl.readRenderTargetPixels(ctx.spinTarget, 0, 0, size, size, spin);
        }
        let orient: Float32Array | null = null;
        if (ctx.orientTarget && ctx.orientTarget.width === size) {
          orient = new Float32Array(count * 4);
          gl.readRenderTargetPixels(ctx.orientTarget, 0, 0, size, size, orient);
        }
        return computeVelocityAlignStats(vel, spin, orient, size);
      },
      // Gate measurement support (2026-11-27 re-gate 2): stats
      // over the WebGPU mirror position DataTexture — the
      // texture the draw samples on the WebGPU route, fed by
      // the app's own per-frame readback mirror (an independent
      // call chain from this hook's readback). Used as the
      // same-page live-distribution reference for the C5
      // readback validity conditions. Read-only, diag-only.
      captureWebGPUMirrorStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const tex = ctx.webgpuPosTexture as unknown as { image?: { data?: ArrayLike<number> } } | null;
        const data = tex && tex.image ? tex.image.data : null;
        if (!data || !data.length) return { error: 'no-mirror-data' };
        const count = Math.floor(data.length / 4);
        let sumY = 0;
        let sumR = 0;
        let zeros = 0;
        for (let i = 0; i < count; i++) {
          const x = data[i * 4];
          const y = data[i * 4 + 1];
          const z = data[i * 4 + 2];
          sumY += y;
          sumR += Math.hypot(x, y, z);
          if (x === 0 && y === 0 && z === 0) zeros++;
        }
        return {
          count,
          meanY: sumY / count,
          meanAbsPos: sumR / count,
          zeroFraction: zeros / count,
        };
      },
      // Gate measurement support: Aux level-1 velocity readback
      // over the active slots. A slot is active under the Aux
      // draw vertex's own definition (gpgpuShaderAux.ts:
      // life > 0.001 && age < life, with life = vel.w and
      // age = pos.w) — the earlier park-form test
      // (pos.y > -9000) counted the never-written initial
      // texels (0,0,0, age 0 / life 0) as active, so a pool
      // that had emitted nothing reported activeCount = count
      // (stage-4 gate fix round 2). The mean velocity is over
      // active texels only, and activeRate (active / count)
      // is reported for the depletion judgement.
      captureAuxStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.auxPosLatest || !ctx.auxVelLatest) return { error: 'no-aux' };
        const size = ctx.auxPosLatest.width;
        const count = size * size;
        const pos = new Float32Array(count * 4);
        const vel = new Float32Array(count * 4);
        gl.readRenderTargetPixels(ctx.auxPosLatest, 0, 0, size, size, pos);
        gl.readRenderTargetPixels(ctx.auxVelLatest, 0, 0, size, size, vel);
        let active = 0;
        let sumV = 0;
        for (let i = 0; i < count; i++) {
          const life = vel[i * 4 + 3];
          const age = pos[i * 4 + 3];
          if (life > 0.001 && age < life) {
            active++;
            sumV += Math.hypot(vel[i * 4], vel[i * 4 + 1], vel[i * 4 + 2]);
          }
        }
        return {
          texSize: size,
          count,
          activeCount: active,
          activeRate: count ? active / count : 0,
          meanAbsVelActive: active ? sumV / active : 0,
        };
      },
      // Gate measurement support (stage-4 gate fix round 2,
      // B2): which fragment strings the LIVE Aux materials
      // actually carry — in particular whether the trail
      // variant's mode-6 branch reached the materials the
      // passes run. The G4-5 failure mode (zero spawns with
      // correct strings, wiring and gate config) localised to
      // the variant delivery, so this reads the delivery
      // result directly. Read-only, diag-only; the materials
      // are published by useGpgpuSimulationAssets and replaced
      // on a variant flip, so this reads the current
      // instances, never a first-render snapshot. The chain
      // materials never carry the trail branch by design.
      captureAuxVariantInfo: () => {
        const mats = getActiveAuxMaterials();
        if (!mats) return { error: 'no-aux-materials' };
        // Stage-4 gate fix round 3: the LIVE uniform values on
        // each material, on top of the fragment-string probe.
        // Phase 2 of the fix round proved the trail branch
        // reaches all three level-1 materials yet zero spawns
        // occur, so the remaining fault sits past delivery —
        // in the runtime inputs the branch actually reads, or
        // in whether the passes run at all. The pass runners
        // rewrite these uniforms on the shared uniforms object
        // every frame they execute, so the values read here
        // are the ones the last executed frame consumed (uTime
        // in particular stays at its initial 0 on any material
        // whose fill never ran — the inherit fill runs only
        // while inheritance is supplied, the chain fills only
        // while a chain level is active). Only uniforms the
        // material actually carries are reported.
        const readUniforms = (m: THREE.ShaderMaterial) => {
          const names = [
            'uAuxMode',
            'uTrailEmitRate',
            'uTrailEmitInterval',
            'uAgeEnabled',
            'uAgeMax',
            'uAuxLife',
            'uAuxCount',
            'uTime',
            'uDelta',
          ];
          const out: Record<string, number | boolean | null> = {};
          for (const n of names) {
            const u = m.uniforms[n];
            if (!u) continue;
            const v = u.value;
            out[n] = typeof v === 'number' || typeof v === 'boolean' ? v : null;
          }
          return out;
        };
        const probe = (m: THREE.ShaderMaterial) => ({
          trailBranch: m.fragmentShader.includes('uAuxMode == 6'),
          trailUniformText: m.fragmentShader.includes('uTrailEmitInterval'),
          fragmentLength: m.fragmentShader.length,
          uniforms: readUniforms(m),
        });
        // Pool-side execution evidence, complementary to
        // captureAuxStats (which reports the active window
        // only): the velocity pass writes a slot's life
        // (vel.w) at spawn and the value persists after the
        // slot dies (the inactive branch rewrites vel.w with
        // the same life), so lifeAssignedCount > 0 proves the
        // spawn branch fired at least once even when every
        // spawned slot has already aged out. freshSpawnCount
        // counts slots the position pass placed on the latest
        // frame (age written as exactly 0 with a life
        // assigned); maxAgeWithLife is the largest age among
        // life-assigned slots (0 when none), showing whether
        // aging progressed after a spawn.
        let pool: {
          texSize: number;
          count: number;
          lifeAssignedCount: number;
          freshSpawnCount: number;
          maxAgeWithLife: number;
        } | { error: string } = { error: 'no-frame-yet' };
        const fctx = diagFrameRef.current;
        if (fctx && fctx.auxPosLatest && fctx.auxVelLatest) {
          const size = fctx.auxPosLatest.width;
          const count = size * size;
          const pos = new Float32Array(count * 4);
          const vel = new Float32Array(count * 4);
          gl.readRenderTargetPixels(fctx.auxPosLatest, 0, 0, size, size, pos);
          gl.readRenderTargetPixels(fctx.auxVelLatest, 0, 0, size, size, vel);
          let lifeAssigned = 0;
          let freshSpawn = 0;
          let maxAge = 0;
          for (let i = 0; i < count; i++) {
            const life = vel[i * 4 + 3];
            if (life > 0.001) {
              lifeAssigned++;
              const age = pos[i * 4 + 3];
              if (age === 0) freshSpawn++;
              if (age > maxAge) maxAge = age;
            }
          }
          pool = {
            texSize: size,
            count,
            lifeAssignedCount: lifeAssigned,
            freshSpawnCount: freshSpawn,
            maxAgeWithLife: maxAge,
          };
        } else if (fctx) {
          pool = { error: 'no-aux' };
        }
        return {
          vel: probe(mats.vel),
          pos: probe(mats.pos),
          inherit: probe(mats.inherit),
          chainVel: probe(mats.chainVel),
          chainPos: probe(mats.chainPos),
          chainInherit: probe(mats.chainInherit),
          pool,
        };
      },
      // Gate measurement support (stage-4 gate fix round 4,
      // G4-5 triage): the raw Aux pool distribution, BOTH
      // ping-pong sides, and the draw binding's texture
      // identity, in one read. The fix-round probes showed a
      // pool state (every slot life-assigned, no slot active,
      // maxAge bit-frozen while uTime advances, and an age
      // larger than the elapsed sim time at precheck) that the
      // shader logic — verified line by line and by a verbatim
      // CPU simulation — cannot produce whether it runs or
      // stalls, so the fault sits below the source layer: in
      // the compiled program's behaviour, or in the identity
      // between the physical textures the passes write, the
      // draw samples, and this hook reads back. This probe
      // separates the two:
      // - latest.pairs / latest.histograms: the pool's initial
      //   fill is the sentinel age = 10 / life = 0 on every
      //   texel, so an untouched pool reads as one spike;
      //   written-once-then-frozen shows life assigned with
      //   ages clustered at / above their life; a live pool
      //   shows a spread with age < life present.
      // - latest vs other stats: the two sides of a running
      //   ping-pong differ by one frame of aging. Identical
      //   stats on both sides, or one side still at the
      //   sentinel, points at the pair resolution / readback
      //   identity rather than at the passes.
      // - identity: drawMatchesLatest* false means the draw
      //   samples a different texture object than the one
      //   published (and read back here) as latest; the uuids
      //   let the harness compare the binding across calls.
      // Read-only, diag-only; the stats reuse the same
      // definitions as captureAuxStats / captureAuxVariantInfo
      // (active = life > 0.001 && age < life, age = pos.w,
      // life = vel.w). pairs entries are [age, life] for the
      // first 256 texels of the latest side; histogram bins
      // are [edges[i], edges[i+1]) with the last bin catching
      // everything >= the last edge (the age sentinel 10
      // included).
      captureAuxPoolProbe: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.auxPosLatest || !ctx.auxVelLatest) return { error: 'no-aux' };
        const PAIR_SAMPLES = 256;
        const HIST_EDGES = [0, 0.05, 0.1, 0.2, 0.35, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 5, 10];
        const summarize = (
          posRt: THREE.WebGLRenderTarget,
          velRt: THREE.WebGLRenderTarget,
          withPairs: boolean,
        ) => {
          const size = posRt.width;
          const count = size * size;
          const pos = new Float32Array(count * 4);
          const vel = new Float32Array(count * 4);
          gl.readRenderTargetPixels(posRt, 0, 0, size, size, pos);
          gl.readRenderTargetPixels(velRt, 0, 0, size, size, vel);
          let active = 0;
          let lifeAssigned = 0;
          let freshSpawn = 0;
          let maxAge = 0;
          let sumV = 0;
          const ageHist = new Array<number>(HIST_EDGES.length).fill(0);
          const lifeHist = new Array<number>(HIST_EDGES.length).fill(0);
          const binOf = (v: number) => {
            let b = 0;
            while (b < HIST_EDGES.length - 1 && v >= HIST_EDGES[b + 1]) b++;
            return b;
          };
          const pairs: [number, number][] = [];
          for (let i = 0; i < count; i++) {
            const age = pos[i * 4 + 3];
            const life = vel[i * 4 + 3];
            ageHist[binOf(age)]++;
            lifeHist[binOf(life)]++;
            if (life > 0.001) {
              lifeAssigned++;
              if (age === 0) freshSpawn++;
              if (age > maxAge) maxAge = age;
              if (age < life) {
                active++;
                sumV += Math.hypot(vel[i * 4], vel[i * 4 + 1], vel[i * 4 + 2]);
              }
            }
            if (withPairs && i < PAIR_SAMPLES) pairs.push([age, life]);
          }
          return {
            texSize: size,
            count,
            activeCount: active,
            activeRate: count ? active / count : 0,
            lifeAssignedCount: lifeAssigned,
            freshSpawnCount: freshSpawn,
            maxAgeWithLife: maxAge,
            meanAbsVelActive: active ? sumV / active : 0,
            histograms: { edges: HIST_EDGES, ageCounts: ageHist, lifeCounts: lifeHist },
            ...(withPairs ? { pairs } : {}),
          };
        };
        const latest = summarize(ctx.auxPosLatest, ctx.auxVelLatest, true);
        const other =
          ctx.auxPosOther && ctx.auxVelOther ? summarize(ctx.auxPosOther, ctx.auxVelOther, false) : null;
        return {
          texSize: latest.texSize,
          count: latest.count,
          latest,
          other,
          identity: {
            latestPosTextureUuid: ctx.auxPosLatest.texture.uuid,
            latestVelTextureUuid: ctx.auxVelLatest.texture.uuid,
            otherPosTextureUuid: ctx.auxPosOther ? ctx.auxPosOther.texture.uuid : null,
            otherVelTextureUuid: ctx.auxVelOther ? ctx.auxVelOther.texture.uuid : null,
            drawPosTextureUuid: ctx.auxDrawPosTextureUuid,
            drawVelTextureUuid: ctx.auxDrawVelTextureUuid,
            drawMatchesLatestPos: ctx.auxDrawPosMatchesLatest,
            drawMatchesLatestVel: ctx.auxDrawVelMatchesLatest,
            latestAndOtherAreSameTarget: ctx.auxPosOther ? ctx.auxPosLatest === ctx.auxPosOther : null,
          },
        };
      },
      // Gate measurement support (stage-4 gate fix round 5,
      // G4-5 triage): the fresh-spawn evidence of the latest
      // Aux side, split by the slot's emit phase. The trail
      // event test fires a slot only when
      // mod(tick - mod(auxIdx, interval), interval) ~ 0, so
      // a pool whose spawns cluster in a few phases — or one
      // with no fresh spawn in ANY phase while the tick
      // walks every residue — separates "the tick source
      // starves the phases" from "the compiled program does
      // not run the event test as written". auxIdx is the
      // readback buffer index (the shaders compute it as
      // floor(vUv.y * size) * size + floor(vUv.x * size),
      // the same order readRenderTargetPixels returns).
      // A fresh spawn is a texel the position pass placed
      // this frame: age == 0 with a life assigned — the same
      // definition as the pool aggregates in
      // captureAuxStats / captureAuxPoolProbe. simTime /
      // simTick ride along (the published clock) so one call
      // pins the phase evidence to the tick that produced
      // it. Read-only, diag-only.
      captureAuxSpawnPhaseStats: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.auxPosLatest || !ctx.auxVelLatest) return { error: 'no-aux' };
        const size = ctx.auxPosLatest.width;
        const count = size * size;
        const pos = new Float32Array(count * 4);
        const vel = new Float32Array(count * 4);
        gl.readRenderTargetPixels(ctx.auxPosLatest, 0, 0, size, size, pos);
        gl.readRenderTargetPixels(ctx.auxVelLatest, 0, 0, size, size, vel);
        const PHASES = 6;
        const freshSpawnByPhase = new Array<number>(PHASES).fill(0);
        const lifeAssignedByPhase = new Array<number>(PHASES).fill(0);
        let freshSpawn = 0;
        let lifeAssigned = 0;
        for (let i = 0; i < count; i++) {
          const life = vel[i * 4 + 3];
          if (life > 0.001) {
            lifeAssigned++;
            const phase = i % PHASES;
            lifeAssignedByPhase[phase]++;
            if (pos[i * 4 + 3] === 0) {
              freshSpawn++;
              freshSpawnByPhase[phase]++;
            }
          }
        }
        return {
          texSize: size,
          count,
          simTime: ctx.simTime,
          simTick: ctx.simTick,
          freshSpawnCount: freshSpawn,
          lifeAssignedCount: lifeAssigned,
          freshSpawnByPhase,
          lifeAssignedByPhase,
        };
      },
      // Gate measurement support (stage-4 gate fix round 5,
      // G4-5 triage): the Aux PASS side of the separation —
      // the level-1 passes' render counters, the output
      // targets they most recently rendered into, and a
      // landing sample: the first texels of both output
      // targets, read back by the runner IMMEDIATELY after
      // a frame's renders when the one-shot probe is armed
      // (lib/auxPassDiag.ts). Calling this arms the probe
      // whenever none is in flight; the returned
      // landingSample is the most recent landed one (kept
      // until a newer lands), and its velRenders /
      // posRenders say which frame's renders it followed.
      // Read-only, diag-only.
      captureAuxPassLandingStats: () => {
        const before = getAuxPassDiagState();
        if (!before.landingArmed) armAuxPassLandingProbe();
        const state = getAuxPassDiagState();
        const ctx = diagFrameRef.current;
        return {
          ...state,
          simTime: ctx ? ctx.simTime : null,
          simTick: ctx ? ctx.simTick : null,
        };
      },
      // #463 (D233): the PBF density pass's run / blocked
      // counters and, for the most recent blocked frame,
      // the guard prerequisites that were missing
      // (lib/pbfDensityPassDiag.ts). The pass used to be
      // skipped silently when the shared lambda target
      // was not allocated; this is where the reason now
      // surfaces. Read-only, diag-only.
      capturePbfDensityPassStats: () => getPbfDensityPassDiagState(),
      // Gate measurement support (stage-4 gate fix round 7,
      // G4-5 triage, diagnosis M stage 1): the GPU-side
      // uniform values of the LIVE level-1 Aux materials,
      // read from the compiled programs themselves
      // (gl.getUniform on the native program the renderer
      // last bound for each material), paired with the JS
      // map values captureAuxVariantInfo reports. The phase
      // probes proved the JS side of the supply (the map
      // values advance with simTime), but a JS map value is
      // not evidence of what reached the program: three.js
      // uploads uniforms per render from the map, and a
      // stale / re-pointed uniforms object would leave the
      // map reading correctly while the program runs on
      // other values. `differs` names the uniforms whose GPU
      // value is not exactly Math.fround(js) — the GPU
      // stores float32, so a faithful upload reads back
      // exactly the float32 rounding of the map value, and
      // anything else is a real divergence, not rounding
      // noise. A material whose program the renderer has not
      // bound yet reports gpu: null with gpuNote
      // 'no-program-yet'; a uniform the compiler optimised
      // out of that variant reads null on the GPU side.
      // Caveat: materials whose program cache keys coincide
      // share one native program, whose uniforms hold the
      // LAST upload among them — the level-1 vel/pos
      // fragments differ, so their programs are distinct.
      // Read-only, diag-only.
      captureAuxProgramUniforms: () => {
        const mats = getActiveAuxMaterials();
        if (!mats) return { error: 'no-aux-materials' };
        const NAMES = ['uTime', 'uDelta', 'uTrailEmitInterval', 'uTrailEmitRate', 'uAuxMode'] as const;
        const glCtx = gl.getContext() as WebGLRenderingContext;
        const readSide = (m: THREE.ShaderMaterial) => {
          const js: Record<string, number | null> = {};
          for (const n of NAMES) {
            const u = m.uniforms[n];
            const v = u ? u.value : null;
            js[n] = typeof v === 'number' ? v : null;
          }
          let gpu: Record<string, number | null> | null = null;
          let gpuNote: string | null = null;
          const props = (
            gl as unknown as {
              properties?: {
                get: (mm: unknown) => { currentProgram?: { program?: WebGLProgram } } | undefined;
              };
            }
          ).properties;
          const mp = props ? props.get(m) : undefined;
          const native = mp && mp.currentProgram ? mp.currentProgram.program : undefined;
          if (!native) {
            gpuNote = 'no-program-yet';
          } else {
            gpu = {};
            for (const n of NAMES) {
              const loc = glCtx.getUniformLocation(native, n);
              if (!loc) {
                gpu[n] = null;
                continue;
              }
              const v: unknown = glCtx.getUniform(native, loc);
              gpu[n] = typeof v === 'number' ? v : null;
            }
          }
          const differs: string[] = [];
          if (gpu) {
            for (const n of NAMES) {
              const j = js[n];
              const g = gpu[n];
              if (j === null || g === null) continue;
              if (g !== Math.fround(j)) differs.push(n);
            }
          }
          return { js, gpu, gpuNote, differs };
        };
        const ctx = diagFrameRef.current;
        return {
          vel: readSide(mats.vel),
          pos: readSide(mats.pos),
          simTime: ctx ? ctx.simTime : null,
          simTick: ctx ? ctx.simTick : null,
        };
      },
      // Gate measurement support (stage-4 gate fix round 7,
      // G4-5 triage, diagnosis M stage 2): the tick
      // declaration probe (lib/auxTickProbeDiag.ts). Calling
      // with a side ('vel' | 'pos') arms the one-shot probe
      // for THAT side only — the phase-7 A/B replaced both
      // materials at once, so a one-sided tick failure is
      // still unseparated from a both-sides one; this probe
      // separates them. On the next frame the Aux runner
      // renders a material built from that side's own
      // fragment string (only the main() output replaced by
      // the declaration [tick, trailPhase, trailTick,
      // uTrailEmitInterval]) sharing the side's uniforms
      // OBJECT, into a dedicated target, and stores the
      // first texels here. Calling without a side just reads
      // the state. Arming is refused (armError) while
      // another probe is in flight, when the side's material
      // is absent, or when its fragment carries no trail
      // interval uniform (the tick expressions are not
      // declared in that variant, so the probe program could
      // not compile). Read-only, diag-only; the probe never
      // writes into the pool.
      captureAuxTickProbeStats: (side?: string) => {
        if (side !== undefined && side !== 'vel' && side !== 'pos') {
          return { error: 'unknown-side', side, sides: ['vel', 'pos'] };
        }
        const before = getAuxTickProbeState();
        let armError: string | null = null;
        if ((side === 'vel' || side === 'pos') && !before.armedSide) {
          const mats = getActiveAuxMaterials();
          const m = side === 'vel' ? mats?.vel : mats?.pos;
          if (!m) armError = 'no-aux-materials';
          else if (!m.fragmentShader.includes('uTrailEmitInterval')) armError = 'no-trail-variant';
          else armAuxTickProbe(side as AuxTickProbeSide);
        }
        const state = getAuxTickProbeState();
        const ctx = diagFrameRef.current;
        return {
          ...state,
          armError,
          simTime: ctx ? ctx.simTime : null,
          simTick: ctx ? ctx.simTick : null,
        };
      },
      // Gate measurement support (stage-4 gate fix round 6,
      // G4-5 triage): the trail A/B switch. setAuxTrailAbStage
      // requests one of AUX_TRAIL_AB_STAGES ('A' = the stock
      // trail branch; B1..B6 = hypothesis-isolating
      // minimisations, see components/gpgpuShaderAux.ts);
      // the request travels through lib/auxTrailAbDiag to
      // useGpgpuSimulationAssets, which rebuilds the level-1
      // Aux materials (vel / pos / inherit) around the same
      // shared uniforms. The rebuild is a React state update,
      // so it lands on a following render — poll
      // captureAuxTrailAbInfo until its per-material applied
      // stage matches the request before measuring.
      // captureAuxTrailAbInfo reports the requested/applied
      // bookkeeping AND the stage read back independently
      // from each live material's fragment string (a B branch
      // carries an `aux-trail-ab-stage: Bx` marker; a
      // trail-carrying string without a marker is 'A'; a
      // string without the trail branch is null). Diag-only:
      // nothing outside this hook ever requests a stage.
      setAuxTrailAbStage: (stage: string) => {
        if (!(AUX_TRAIL_AB_STAGES as readonly string[]).includes(stage)) {
          return { ok: false, error: 'unknown-stage', stage, stages: [...AUX_TRAIL_AB_STAGES] };
        }
        const registered = requestAuxTrailAbStage(stage as AuxTrailAbStage);
        return { ok: registered, stage, applierRegistered: registered };
      },
      captureAuxTrailAbInfo: () => {
        const state = getAuxTrailAbDiagState();
        const mats = getActiveAuxMaterials();
        const detect = (m: THREE.ShaderMaterial | undefined) => {
          if (!m) return null;
          const frag = m.fragmentShader;
          if (!frag.includes('uAuxMode == 6')) return null;
          const hit = /aux-trail-ab-stage: (B[1-6])/.exec(frag);
          return hit ? hit[1] : 'A';
        };
        const ctx = diagFrameRef.current;
        return {
          ...state,
          materials: mats
            ? {
                vel: detect(mats.vel),
                pos: detect(mats.pos),
                inherit: detect(mats.inherit),
                chainVel: detect(mats.chainVel),
                chainPos: detect(mats.chainPos),
              }
            : null,
          simTime: ctx ? ctx.simTime : null,
          simTick: ctx ? ctx.simTick : null,
        };
      },
      // Gate measurement support: WebGPU-route position
      // statistics from the compute readback (captureState is
      // WebGL-side and only a reference value on this route).
      // Retries until a fresh (non-fallback) buffer arrives.
      captureWebGPUPositionStats: async () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.webgpuState) return { error: 'no-webgpu-state' };
        const st = ctx.webgpuState;
        let fresh: Float32Array | null = null;
        for (let attempt = 0; attempt < 10 && !fresh; attempt++) {
          const before = webgpuLast;
          const data = await readbackWebGPUPositions(st, before ?? undefined);
          if (data !== before && data.length) {
            webgpuLast = data;
            fresh = data;
          } else {
            await new Promise((r) => setTimeout(r, 60));
          }
        }
        if (!fresh) return { error: 'readback-timeout' };
        const count = st.texSize * st.texSize;
        let sumY = 0;
        let sumR = 0;
        let zeros = 0;
        for (let i = 0; i < count; i++) {
          const x = fresh[i * 4];
          const y = fresh[i * 4 + 1];
          const z = fresh[i * 4 + 2];
          sumY += y;
          sumR += Math.hypot(x, y, z);
          if (x === 0 && y === 0 && z === 0) zeros++;
        }
        return {
          texSize: st.texSize,
          count,
          meanY: sumY / count,
          meanAbsPos: sumR / count,
          zeroFraction: zeros / count,
        };
      },
      captureAov: (passId: string, width = 480, height = 300, speedMax = 0, pointSize = 2) => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!aov || aovTexSize !== ctx.texSize) {
          aov?.dispose();
          aov = new DiagnosticAovRenderer(ctx.texSize);
          aovTexSize = ctx.texSize;
        }
        let sm = speedMax;
        if (!(sm > 0)) {
          const s = hook.captureState();
          if ('error' in s) return s;
          sm = Math.max(0.0001, (s.stats.speed as { max: number }).max);
        }
        const img = aov.capture(gl, camera, ctx, passId, { width, height, speedMax: sm, pointSize });
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let lit = 0;
        const n = width * height;
        for (let i = 0; i < n; i++) {
          const r = img.pixels[i * 4];
          const g = img.pixels[i * 4 + 1];
          const b = img.pixels[i * 4 + 2];
          sr += r;
          sg += g;
          sb += b;
          if (r + g + b > 0) lit++;
        }
        return {
          passId,
          width,
          height,
          speedMaxUsed: sm,
          meanRgb: [sr / n, sg / n, sb / n].map((v) => Math.round(v * 100) / 100),
          litFraction: Math.round((lit / n) * 10000) / 10000,
        };
      },
      captureHashGrid: (gridSize: number) => {
        if (!hashGrid) hashGrid = new HashGridSampler();
        return hashGrid.sample(gl, gridSize);
      },
      captureHashGridBytes: (gridSize: number) => {
        if (!hashGrid) hashGrid = new HashGridSampler();
        return hashGrid.sampleBytes(gl, gridSize);
      },
      // Phase DL: one synchronous readback of the resolved
      // final fluid field (64×64, RGBA = (vx, vy, 0, 1)). The
      // buffer is reused between calls — callers must copy the
      // field synchronously before doing anything else.
      captureFluidField: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        if (!ctx.fluidFinal) return { error: 'no-fluid-field' };
        const size = 64;
        if (!diagFluidBufRef.current || diagFluidBufRef.current.length !== size * size * 4) {
          diagFluidBufRef.current = new Float32Array(size * size * 4);
        }
        gl.readRenderTargetPixels(ctx.fluidFinal, 0, 0, size, size, diagFluidBufRef.current);
        return { size, field: diagFluidBufRef.current, target: ctx.fluidFinalName };
      },
      // Phase 15 (Houdini §7): SPH droplet probe for the surface
      // tension measurements. Aggregates over one synchronous
      // position/velocity readback: centroid, covariance aspect
      // ratio (sqrt of the eigenvalue ratio), mean speed squared,
      // and mean speeds split by kernel-density neighbourhood —
      // surface = density below 0.6 x the median, interior =
      // above 0.95 x the median — with the shader's own kernel
      // weight (max(0, 1 - q^2)) accumulated over a uniform grid.
      // Callers pass the config's SPH radius. Used after a
      // deterministic export, the targets hold a step-exact state.
      captureSphProbe: (radius: number) => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const count = ctx.texSize * ctx.texSize;
        // ETC-DIAG: route-aware source (readDiagFramePair) —
        // on the WebGPU route the probe reads the diagnostic
        // snapshot, never the frozen targets.
        const frame = readDiagFramePair(ctx);
        if (!frame.ok) {
          return frame.meta
            ? { error: 'diag-snapshot-not-ready', ...frame.meta }
            : { error: 'readback-failed' };
        }
        const pos = frame.pos;
        const vel = frame.vel;
        const h = Math.max(0.001, radius);
        const h2 = h * h;
        let cx = 0; let cy = 0; let cz = 0;
        for (let i = 0; i < count; i++) {
          cx += pos[i * 4]; cy += pos[i * 4 + 1]; cz += pos[i * 4 + 2];
        }
        cx /= count; cy /= count; cz /= count;
        let cxx = 0; let cyy = 0; let czz = 0; let cxy = 0; let cxz = 0; let cyz = 0;
        let speed2Sum = 0;
        const speeds = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          const dx = pos[i * 4] - cx; const dy = pos[i * 4 + 1] - cy; const dz = pos[i * 4 + 2] - cz;
          cxx += dx * dx; cyy += dy * dy; czz += dz * dz;
          cxy += dx * dy; cxz += dx * dz; cyz += dy * dz;
          const s2 = vel[i * 4] * vel[i * 4] + vel[i * 4 + 1] * vel[i * 4 + 1] + vel[i * 4 + 2] * vel[i * 4 + 2];
          speeds[i] = Math.sqrt(s2);
          speed2Sum += s2;
        }
        cxx /= count; cyy /= count; czz /= count; cxy /= count; cxz /= count; cyz /= count;
        // Eigenvalues of the symmetric covariance via cyclic
        // Jacobi rotations (fixed 12 sweeps — a diagnostic, not
        // a solver).
        const m = [[cxx, cxy, cxz], [cxy, cyy, cyz], [cxz, cyz, czz]];
        for (let sweep = 0; sweep < 12; sweep++) {
          const off = Math.abs(m[0][1]) + Math.abs(m[0][2]) + Math.abs(m[1][2]);
          if (off < 1e-12) break;
          for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
            const apq = m[p][q];
            if (Math.abs(apq) < 1e-15) continue;
            const theta = 0.5 * Math.atan2(2 * apq, m[p][p] - m[q][q]);
            const c = Math.cos(theta); const s = Math.sin(theta);
            for (let k = 0; k < 3; k++) {
              const mkp = m[k][p]; const mkq = m[k][q];
              m[k][p] = c * mkp - s * mkq;
              m[k][q] = s * mkp + c * mkq;
            }
            for (let k = 0; k < 3; k++) {
              const mpk = m[p][k]; const mqk = m[q][k];
              m[p][k] = c * mpk - s * mqk;
              m[q][k] = s * mpk + c * mqk;
            }
          }
        }
        const eig = [m[0][0], m[1][1], m[2][2]].sort((a, b) => a - b);
        const aspect = eig[2] > 0 && eig[0] > 0 ? Math.sqrt(eig[2] / eig[0]) : 1;
        // Kernel densities over a uniform grid (cell = radius).
        const grid = new Map<string, number[]>();
        const cellOf = (v: number) => Math.floor(v / h);
        for (let i = 0; i < count; i++) {
          const key = `${cellOf(pos[i * 4])},${cellOf(pos[i * 4 + 1])},${cellOf(pos[i * 4 + 2])}`;
          const bucket = grid.get(key);
          if (bucket) bucket.push(i);
          else grid.set(key, [i]);
        }
        const densities = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          const px = pos[i * 4]; const py = pos[i * 4 + 1]; const pz = pos[i * 4 + 2];
          const gx = cellOf(px); const gy = cellOf(py); const gz = cellOf(pz);
          let d = 0;
          for (let ax = gx - 1; ax <= gx + 1; ax++) {
            for (let ay = gy - 1; ay <= gy + 1; ay++) {
              for (let az = gz - 1; az <= gz + 1; az++) {
                const bucket = grid.get(`${ax},${ay},${az}`);
                if (!bucket) continue;
                for (const j of bucket) {
                  if (j === i) continue;
                  const dx = px - pos[j * 4]; const dy = py - pos[j * 4 + 1]; const dz = pz - pos[j * 4 + 2];
                  const r2 = dx * dx + dy * dy + dz * dz;
                  if (r2 < h2 && r2 > 0.001) {
                    const q = Math.sqrt(r2) / h;
                    d += Math.max(0, 1 - q * q);
                  }
                }
              }
            }
          }
          densities[i] = d;
        }
        const sorted = Array.from(densities).sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
        let sCount = 0; let sSpeed = 0; let iCount = 0; let iSpeed = 0;
        for (let i = 0; i < count; i++) {
          if (densities[i] < median * 0.6) { sCount++; sSpeed += speeds[i]; }
          else if (densities[i] > median * 0.95) { iCount++; iSpeed += speeds[i]; }
        }
        const round = (v: number) => Math.round(v * 10000) / 10000;
        return {
          texSize: ctx.texSize,
          count,
          centroid: [round(cx), round(cy), round(cz)],
          aspect: round(aspect),
          meanSpeed2: round(speed2Sum / count),
          medianDensity: round(median),
          surface: { count: sCount, meanSpeed: round(sCount > 0 ? sSpeed / sCount : 0) },
          interior: { count: iCount, meanSpeed: round(iCount > 0 ? iSpeed / iCount : 0) },
          ...(frame.meta ? frame.meta : {}),
        };
      },
      // Grains spike (Phase 31 prep): aggregate metrics for the
      // angle-of-repose investigation (GRAINS_SPIKE_PREP §2).
      // One synchronous position readback; the neighbour set is
      // the TS twin's ground truth (grainsNeighborsBruteForceUv):
      // contact window dist^2 < gd^2 and dist^2 > 0.0001, minus
      // the shader's own self-exclusion (candidates inside the
      // 3x3 texel block around the seeker are skipped). This is
      // the ACTUAL overlap field, not the solver's mode-0
      // subsample perception — record it as such. Neighbours are
      // found with ONE bulk pass over a uniform cell grid (cell =
      // gd, 27-cell search), never by calling the twin per
      // particle. Returns aggregates only: A7 overlap mean/max,
      // a y-distribution summary for floor-reach judgement, an
      // age summary, and a hashed neighbour-set summary. A second
      // call also returns deltaSincePrev — the A6 change count
      // against the previous call, with pairs touching a
      // respawned texel (age went backwards) excluded from both
      // sides, per the prep record. Stored pair keys are capped
      // (PAIR_KEY_LIMIT below) so an ultra-dense pile cannot
      // overflow the JS Set limit; when the cap is hit the
      // aggregates are still exact but deltaSincePrev is null
      // and the result carries pairKeysTruncated: true. Callers pass the config's
      // gpgpuGrainsSize as gd and, when known, gpgpuFloorY.
      captureGrainsMetrics: (gd: number, floorY?: number) => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const t = ctx.texSize;
        const count = t * t;
        // ETC-DIAG: route-aware positions source. On the
        // WebGPU route the WebGL posOut target holds a frozen
        // pre-route snapshot, so the diagnostic snapshot's
        // positions are measured instead (refresh kicked, the
        // captureState discipline); while none exists this
        // reports not-ready instead of measuring frozen data.
        let pos: Float32Array | null;
        let webgpuMeta: WebGPUDiagSnapshotMeta | null = null;
        if (ctx.route === 'webgpu') {
          const wg = ctx.webgpuState;
          if (wg) refreshWebGPUDiagSnapshot(wg);
          // DEM-2 (REVIEW2): the same on-demand freshness
          // kick as readDiagFramePair / captureState, right
          // after the refresh — while the snapshot is stale
          // and the ping side is known. Fire-and-forget; the
          // resolution below (and what this call returns) is
          // unchanged.
          if (wg && ctx.webgpuPingIsA !== undefined) {
            const meta = describeWebGPUDiagSnapshot(wg.diagSnapshot, wg.diagFrameCounter, performance.now());
            if (meta.stale) void captureWebGPUDiagSnapshotOnDemand(wg, ctx.webgpuPingIsA);
          }
          const resolved = resolveDiagReadback(
            ctx.route ?? 'webgl',
            wg ? wg.diagSnapshot : null,
            wg ? wg.diagFrameCounter : 0,
            performance.now(),
          );
          if (resolved.kind === 'webgpu-not-ready') {
            return { error: 'diag-snapshot-not-ready', ...resolved.meta };
          }
          if (resolved.kind !== 'webgpu-snapshot') return { error: 'readback-failed' };
          pos = resolved.snapshot.positions;
          webgpuMeta = resolved.meta;
        } else {
          if (!diagPosBufRef.current || diagPosBufRef.current.length !== count * 4) {
            diagPosBufRef.current = new Float32Array(count * 4);
          }
          gl.readRenderTargetPixels(ctx.posOut, 0, 0, t, t, diagPosBufRef.current);
          pos = diagPosBufRef.current;
        }
        if (!pos) return { error: 'readback-failed' };
        const d = Math.max(0.001, Number.isFinite(gd) ? gd : 0);
        const gd2 = d * d;
        const round = (v: number) => Math.round(v * 10000) / 10000;
        // y and age summaries (position texture RGBA = xyz, age).
        let yMin = Infinity; let yMax = -Infinity; let ySum = 0;
        let ageMin = Infinity; let ageMax = -Infinity; let ageSum = 0;
        const ys = new Float32Array(count);
        const ages = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          const y = pos[i * 4 + 1];
          const a = pos[i * 4 + 3];
          ys[i] = y; ages[i] = a;
          if (y < yMin) yMin = y;
          if (y > yMax) yMax = y;
          ySum += y;
          if (a < ageMin) ageMin = a;
          if (a > ageMax) ageMax = a;
          ageSum += a;
        }
        const sortedY = Array.from(ys).sort((a, b) => a - b);
        const pct = (p: number) => sortedY[Math.min(count - 1, Math.floor(p * count))] ?? 0;
        let bottomLayer = 0;
        let floorHalf = 0;
        let floorOne = 0;
        const hasFloor = typeof floorY === 'number' && Number.isFinite(floorY);
        for (let i = 0; i < count; i++) {
          if (ys[i] <= yMin + d) bottomLayer++;
          if (hasFloor) {
            if (ys[i] <= (floorY as number) + d * 0.5) floorHalf++;
            if (ys[i] <= (floorY as number) + d) floorOne++;
          }
        }
        // Uniform cell grid, cell size = gd (so any contact lies
        // in the seeker's cell or one of the 26 adjacent cells).
        const cellOf = (v: number) => Math.floor(v / d);
        const grid = new Map<string, number[]>();
        for (let i = 0; i < count; i++) {
          const key = `${cellOf(pos[i * 4])},${cellOf(pos[i * 4 + 1])},${cellOf(pos[i * 4 + 2])}`;
          const bucket = grid.get(key);
          if (bucket) bucket.push(i);
          else grid.set(key, [i]);
        }
        // Pair scan: each unordered pair once (j > i), folded in
        // canonical (i, then j ascending) order into two 32-bit
        // hashes so callers can compare neighbour sets across
        // calls without receiving the raw pair list.
        let pairCount = 0;
        let overlapSum = 0;
        let overlapMax = 0;
        const inContact = new Uint8Array(count);
        // Pair keys are kept only so the NEXT call can compute
        // the A6 delta. JS Sets hard-fail past ~16.7M entries
        // (RangeError: Set maximum size exceeded), which an
        // ultra-dense pile (projection 0 + full-scan neighbours)
        // can exceed. Cap the stored keys well below that: once
        // the cap is hit, later keys are simply not stored and
        // the delta is reported as not computable. The pair
        // aggregates above/below never touch this Set and are
        // computed in full regardless of the cap.
        const PAIR_KEY_LIMIT = 2000000;
        const pairKeys = new Set<number>();
        let pairKeysTruncated = false;
        let h1 = 0x811c9dc5;
        let h2 = 0x9e3779b9;
        const mix1 = (h: number, v: number) => {
          h ^= v & 0xff; h = Math.imul(h, 0x01000193);
          h ^= (v >>> 8) & 0xff; h = Math.imul(h, 0x01000193);
          h ^= (v >>> 16) & 0xff; h = Math.imul(h, 0x01000193);
          h ^= (v >>> 24) & 0xff; h = Math.imul(h, 0x01000193);
          return h >>> 0;
        };
        const candidates: number[] = [];
        for (let i = 0; i < count; i++) {
          const px = pos[i * 4]; const py = pos[i * 4 + 1]; const pz = pos[i * 4 + 2];
          const ix = i % t; const iy = Math.floor(i / t);
          const gx = cellOf(px); const gy = cellOf(py); const gz = cellOf(pz);
          candidates.length = 0;
          for (let ax = gx - 1; ax <= gx + 1; ax++) {
            for (let ay = gy - 1; ay <= gy + 1; ay++) {
              for (let az = gz - 1; az <= gz + 1; az++) {
                const bucket = grid.get(`${ax},${ay},${az}`);
                if (!bucket) continue;
                for (const j of bucket) {
                  if (j <= i) continue;
                  const jx = j % t; const jy = Math.floor(j / t);
                  const du = jx - ix; const dv = jy - iy;
                  if (du * du + dv * dv < 2.25) continue;
                  const dx = px - pos[j * 4]; const dy = py - pos[j * 4 + 1]; const dz = pz - pos[j * 4 + 2];
                  const d2 = dx * dx + dy * dy + dz * dz;
                  if (d2 < gd2 && d2 > 0.0001) candidates.push(j);
                }
              }
            }
          }
          if (candidates.length === 0) continue;
          candidates.sort((a, b) => a - b);
          inContact[i] = 1;
          for (const j of candidates) {
            const dx = px - pos[j * 4]; const dy = py - pos[j * 4 + 1]; const dz = pz - pos[j * 4 + 2];
            const overlap = d - Math.sqrt(dx * dx + dy * dy + dz * dz);
            pairCount++;
            overlapSum += overlap;
            if (overlap > overlapMax) overlapMax = overlap;
            inContact[j] = 1;
            if (pairKeys.size < PAIR_KEY_LIMIT) pairKeys.add(i * count + j);
            else pairKeysTruncated = true;
            h1 = mix1(h1, i); h1 = mix1(h1, j);
            h2 = (Math.imul(h2 ^ i, 33) ^ j) >>> 0;
          }
        }
        let contactParticles = 0;
        for (let i = 0; i < count; i++) if (inContact[i]) contactParticles++;
        // A6 delta against the previous call (see header comment).
        // Not computable when either side's key set was truncated
        // by the cap above: deltaSincePrev then stays null and the
        // result carries pairKeysTruncated: true instead.
        let deltaSincePrev: Record<string, unknown> | null = null;
        if (grainsPrev && grainsPrev.count === count && !grainsPrev.pairKeysTruncated && !pairKeysTruncated) {
          const respawned = new Uint8Array(count);
          let respawnedCount = 0;
          for (let i = 0; i < count; i++) {
            if (ages[i] < grainsPrev.ages[i] - 0.0001) { respawned[i] = 1; respawnedCount++; }
          }
          const touchesRespawned = (k: number) => {
            const i = Math.floor(k / count);
            return respawned[i] === 1 || respawned[k - i * count] === 1;
          };
          let prevKept = 0; let common = 0;
          for (const k of grainsPrev.pairKeys) {
            if (touchesRespawned(k)) continue;
            prevKept++;
            if (pairKeys.has(k)) common++;
          }
          let curKept = 0;
          for (const k of pairKeys) {
            if (touchesRespawned(k)) continue;
            curKept++;
          }
          const changed = (prevKept - common) + (curKept - common);
          deltaSincePrev = {
            prevPairCount: grainsPrev.pairCount,
            prevKeptPairCount: prevKept,
            curKeptPairCount: curKept,
            commonPairCount: common,
            changedPairCount: changed,
            a6: prevKept > 0 ? round(changed / prevKept) : 0,
            respawnedCount,
          };
        }
        grainsPrev = { count, pairCount, pairKeys, pairKeysTruncated, ages };
        return {
          texSize: t,
          count,
          gd: d,
          pairCount,
          meanOverlap: round(pairCount > 0 ? overlapSum / pairCount : 0),
          maxOverlap: round(overlapMax),
          contactParticleCount: contactParticles,
          isolatedParticleCount: count - contactParticles,
          pairHash: [(h1 >>> 0).toString(16).padStart(8, '0'), (h2 >>> 0).toString(16).padStart(8, '0')],
          y: {
            min: round(yMin), max: round(yMax), mean: round(ySum / count),
            p10: round(pct(0.1)), p25: round(pct(0.25)), p50: round(pct(0.5)),
            p75: round(pct(0.75)), p90: round(pct(0.9)),
            bottomLayerCount: bottomLayer,
          },
          floor: hasFloor
            ? { floorY, withinHalfDiameter: floorHalf, withinOneDiameter: floorOne }
            : null,
          age: { min: round(ageMin), max: round(ageMax), mean: round(ageSum / count) },
          pairKeysTruncated,
          deltaSincePrev,
          ...(webgpuMeta ? webgpuMeta : {}),
        };
      },
      // RealFlow option 4: checkpoint save / restore, driven
      // from this hook by the bake side's restart
      // re-measurement. Calls land between frames (the
      // caller's own invocation point), which is the frame
      // boundary the bridge requires: save reads the last
      // completed frame, restore lands before the next step.
      saveCheckpoint: () => {
        const saved = saveLiveCheckpoint();
        if (!saved.ok) return { ok: false as const, error: saved.error };
        heldCheckpointBytes = saved.bytes;
        return { ok: true as const, summary: saved.summary };
      },
      getCheckpointBytesBase64: () => {
        if (!heldCheckpointBytes) return null;
        let binary = '';
        const chunkSize = 0x8000;
        for (let i = 0; i < heldCheckpointBytes.length; i += chunkSize) {
          binary += String.fromCharCode(...heldCheckpointBytes.subarray(i, i + chunkSize));
        }
        return btoa(binary);
      },
      restoreCheckpoint: (base64: string) => {
        let bytes: Uint8Array;
        try {
          const binary = atob(base64);
          bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        } catch {
          return { ok: false as const, error: t('runtime.gpgpu.base64DecodeFailed') };
        }
        const restored = restoreLiveCheckpoint(bytes, 'diag-checkpoint');
        if (!restored.ok) return { ok: false as const, error: restored.error };
        return { ok: true as const, summary: restored.summary };
      },
      restoreCheckpointLast: () => {
        if (!heldCheckpointBytes) {
          return { ok: false as const, error: t('runtime.gpgpu.noHeldCheckpoint') };
        }
        const restored = restoreLiveCheckpoint(heldCheckpointBytes, 'diag-checkpoint');
        if (!restored.ok) return { ok: false as const, error: restored.error };
        return { ok: true as const, summary: restored.summary };
      },
      checkpointInfo: () => ({
        clock: getCheckpointClock(),
        hasHeldBytes: heldCheckpointBytes !== null,
      }),
      // U3-1 (rigid ⇄ free two-way): read-only state of the
      // reaction — the frame's resolution, the ledger counts
      // (generated = consumed + expired + pending), the pass's
      // aggregate / readback counters and the unprofiled
      // readback-call times (the sync wait, U-2).
      rigidReaction: () => {
        const ledger = rigidReactionLedgerRef.current;
        const pass = rigidReactionPassRef.current;
        const d = rigidReactionDiagRef.current;
        return {
          state: { ...rigidReactionStateRef.current },
          frame: d.frame,
          ledger: ledger ? reactionLedgerStats(ledger) : null,
          // U-3 wiring: the cap the scene's ledger was created with.
          ledgerCap: ledger ? (ledger.options.maxMergedSources ?? null) : null,
          pass: pass ? { texSize: pass.texSize, aggregates: pass.aggregates, readbacks: pass.readbacks } : null,
          readbackCallMs: d.readbackCallMs.slice(),
          traceFramesLeft: d.traceFramesLeft,
          profileFramesLeft: d.profileFramesLeft,
        };
      },
      // Arm the per-frame trace for the next `frames` records
      // (each record carries the frame's capture inputs; each
      // step entry carries the pre/post velocities and a shadow
      // step without the impulse). Heavy — small pools only.
      armRigidReactionTrace: (frames: number) => {
        const d = rigidReactionDiagRef.current;
        d.trace = [];
        d.traceFramesLeft = Math.max(0, Math.min(120, Math.floor(frames)));
        return d.traceFramesLeft;
      },
      takeRigidReactionTrace: () => {
        const d = rigidReactionDiagRef.current;
        const out = d.trace;
        d.trace = [];
        return out;
      },
      // U-2: 'fenced' = a GL finish around each stage (capture,
      // copy, gather, reduce, readback) — the breakdown; 'plain'
      // = a finish around the whole sim core only — the OFF / ON
      // comparison of the same input.
      armRigidReactionProfile: (frames: number, mode: 'fenced' | 'plain') => {
        const d = rigidReactionDiagRef.current;
        d.profile = [];
        d.profileMode = mode === 'fenced' ? 'fenced' : 'plain';
        d.profileFramesLeft = Math.max(0, Math.min(600, Math.floor(frames)));
        return d.profileFramesLeft;
      },
      takeRigidReactionProfile: () => {
        const d = rigidReactionDiagRef.current;
        const out = d.profile;
        d.profile = [];
        return out;
      },
      clearRigidReactionReadbackTimes: () => {
        rigidReactionDiagRef.current.readbackCallMs = [];
      },
    };
    (window as unknown as { __kaloDiag?: typeof hook }).__kaloDiag = hook;
    return () => {
      delete (window as unknown as { __kaloDiag?: typeof hook }).__kaloDiag;
      // GS-03 S1 readback counter: restore the renderer's
      // original readRenderTargetPixels (through the wrap
      // install's restore) and disable counting.
      restoreReadbackWrap();
      setCpuReadbackCounterEnabled(false);
      aov?.dispose();
      hashGrid?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Stage 3 S0 wiring: the state-cache capture's frame provider.
  // Read-only and read-on-demand — it snapshots the CURRENT
  // frame through the exact readback pair the ?diag=1 hook's
  // captureParticlesRaw uses (positions via
  // readRenderTargetPixels on the published frame context,
  // velocities via readbackParticleVelocities), copying both
  // buffers because the diag buffers are reused by the next
  // call. Registered by the main scene (unlike the diag hook
  // it needs no ?diag=1 gate): the only caller is the
  // deterministic capture job, which is itself an explicit
  // user action. FIX-B2-FRAMEPROVIDER: display-only preview
  // scenes pass stateCacheFrameProviderEnabled={false} and
  // never register — the module keeps exactly one provider,
  // so a preview mount used to overwrite the main scene's
  // registration and its unmount cleanup then nulled it for
  // the rest of the session.
  // ETC-DIAG: the provider is route-aware. On the WebGPU
  // route the WebGL-shaped targets below are never advanced
  // by the simulation (frozen pre-route snapshots), so the
  // provider instead awaits the WebGPU diagnostic snapshot
  // pair staged by the latest step
  // (readbackWebGPUDiagSnapshotPair) and serves copies of it;
  // when no pair completes it returns an error and the job
  // refuses, rather than capturing frozen data under a live
  // step's label. The posture / liquid-q channels are
  // WebGL-pass channels and are not served on the WebGPU
  // route (the passes that own their targets do not stand
  // there), so a WebGPU-route take keeps the channel-less
  // shape for every frame.
  // Bake v2 wiring: while the Orient channel stands, the
  // snapshot also carries the posture — read from the frame
  // context's published orient target (the pass's current
  // read side, the same target captureOrientStats reads),
  // copied the same way. No new accumulation is created:
  // the pass's own ping-pong state is the source, read
  // verbatim. While the channel is off the target is null
  // and the snapshot keeps its exact legacy shape.
  // BK-RF-FIX: while the liquid pass stands, the snapshot
  // also carries the solver's parked q — read from stateB's
  // current read side (the same target and lanes the
  // checkpoint bridge's readLiquidQ reads), packed as
  // count x 2 (q_den, q_div interleaved). While no liquid
  // pass stands there is no solver state to carry and the
  // snapshot keeps its exact legacy shape.
  useEffect(() => {
    if (!stateCacheFrameProviderEnabled) return undefined;
    return registerStateCacheFrameProvider(async () => {
      const ctx = diagFrameRef.current;
      if (!ctx) return { error: 'no-frame-yet' };
      // ETC-DIAG: WebGPU route — serve the compute state's
      // own readback pair (see the block comment above).
      if (ctx.route === 'webgpu') {
        const wg = ctx.webgpuState;
        if (!wg) return { error: 'no-webgpu-state' };
        // #479 (determination D-4): while the liquid solver
        // stands on this route, a served snapshot could not
        // carry the liquidQ channel (the WGSL liquid state
        // has no q readback in this stage) — refuse the
        // capture outright rather than silently dropping q.
        if (ctx.liquidActive) return { error: 'liquid-q-not-served-on-webgpu-route' };
        const pair = await readbackWebGPUDiagSnapshotPair(wg, 20000, ctx.webgpuPingIsA);
        if (!pair) return { error: 'webgpu-diag-readback-unavailable' };
        return {
          texSize: ctx.texSize,
          positions: pair.positions.slice(),
          velocities: pair.velocities.slice(),
        };
      }
      const count = ctx.texSize * ctx.texSize;
      if (!diagPosBufRef.current || diagPosBufRef.current.length !== count * 4) {
        diagPosBufRef.current = new Float32Array(count * 4);
      }
      if (!diagVelBufRef.current || diagVelBufRef.current.length !== count * 4) {
        diagVelBufRef.current = new Float32Array(count * 4);
      }
      gl.readRenderTargetPixels(ctx.posOut, 0, 0, ctx.texSize, ctx.texSize, diagPosBufRef.current);
      readbackParticleVelocities({
        gl,
        velOut: ctx.velOut,
        texSize: ctx.texSize,
        velReadbackRef: diagVelBufRef,
      });
      const pos = diagPosBufRef.current;
      const vel = diagVelBufRef.current;
      if (!pos || !vel) return { error: 'readback-failed' };
      let liquidQ: Float32Array | undefined;
      const liquidPass = liquidPassRef.current;
      if (liquidPass && liquidPass.stateBTarget.width === ctx.texSize) {
        if (!diagStateBBufRef.current || diagStateBBufRef.current.length !== count * 4) {
          diagStateBBufRef.current = new Float32Array(count * 4);
        }
        gl.readRenderTargetPixels(
          liquidPass.stateBTarget, 0, 0, ctx.texSize, ctx.texSize, diagStateBBufRef.current,
        );
        const stateB = diagStateBBufRef.current;
        liquidQ = new Float32Array(count * 2);
        for (let i = 0; i < count; i++) {
          liquidQ[i * 2] = stateB[i * 4 + 1];
          liquidQ[i * 2 + 1] = stateB[i * 4 + 2];
        }
      }
      const orientTarget = ctx.orientTarget;
      if (orientTarget && orientTarget.width === ctx.texSize) {
        if (!diagOrientBufRef.current || diagOrientBufRef.current.length !== count * 4) {
          diagOrientBufRef.current = new Float32Array(count * 4);
        }
        gl.readRenderTargetPixels(orientTarget, 0, 0, ctx.texSize, ctx.texSize, diagOrientBufRef.current);
        const orient = diagOrientBufRef.current;
        if (orient) {
          return {
            texSize: ctx.texSize,
            positions: pos.slice(),
            velocities: vel.slice(),
            orientations: orient.slice(),
            ...(liquidQ ? { liquidQ } : {}),
          };
        }
      }
      return {
        texSize: ctx.texSize,
        positions: pos.slice(),
        velocities: vel.slice(),
        ...(liquidQ ? { liquidQ } : {}),
      };
    });
  }, [gl, stateCacheFrameProviderEnabled]);
  const mouseNDC = useRef(new THREE.Vector2(0, 0));
  // Multi-pointer tracking (Phase AO): insertion-ordered set of
  // live pointers. The FIRST entry drives mouseNDC / mouseWorld
  // (the legacy single-pointer path verbatim); the full set only
  // reaches the shaders while gpgpuMouseMultiTouch is on.
  const pointerMapRef = useRef<PointerTrackMap>(createPointerTrackMap());
  const mouseWorldMultiRef = useRef<THREE.Vector3[]>(
    Array.from({ length: MAX_MULTI_POINTERS }, () => new THREE.Vector3()),
  );
  const mouseWorldRef = useRef(new THREE.Vector3(0, 0, 0));
  const tempMouseVec = useRef(new THREE.Vector3());
  const tempMouseDir = useRef(new THREE.Vector3());
  const timeRef = useRef(0);
  // OBJ normal kick (Phase O): the sim time at which the current
  // morph bake / normal-speed value was (re)placed. The velocity
  // shader's kick envelope runs from this instant, so re-baking the
  // morph (preset apply, OBJ edit, mode change) or changing the
  // speed key re-emits the particles along their normals.
  const morphKickStartRef = useRef(0);
  const morphKickTexRef = useRef<THREE.DataTexture | null>(null);
  const morphKickSpeedRef = useRef(0);
  const morphKickInitRef = useRef(false);
  // Spawn epoch (Phase AB): the sim time at which the current
  // spawn-gate settings (burst / rate / pool size / seed) took
  // effect. The gate's clock is time since this instant, so
  // editing the burst or re-seeding the pool restarts the release
  // instead of consulting the app's absolute clock. The FIRST
  // placement after a (re)mount keeps the epoch at 0 — the sim
  // clock restarts at mount too, and deterministic renders
  // remount the scene, so exports stay reproducible.
  const spawnEpochStartRef = useRef(0);
  // HOTSPOT-25: the epoch gate's inputs as a value snapshot, compared
  // field by field instead of building a template string + curve
  // join(',') every frame. eqv treats NaN as equal to NaN, matching
  // the old string form ("NaN" === "NaN"); -0/+0 compare equal both
  // ways ("0" === "0" and -0 === 0). The curve is compared
  // element-wise against a stored copy, so an in-place mutation of
  // the config's curve array is still detected.
  const spawnEpochSnapshotRef = useRef<SpawnEpochSnapshot | null>(null);
  const spawnEpochInitRef = useRef(false);
  // Spawn envelope clock (stage 2, E2): the accumulated
  // envelope-weighted release clock (lib/gpgpuSpawnAllocator.ts);
  // reset on the same key change that restarts the epoch.
  const spawnEnvClockRef = useRef(0);
  const routingSnapshotRef = useRef<GpgpuFrameDiagnosticSnapshot | null>(null);

  // RealFlow option 4: the checkpoint bridge's live hooks
  // (lib/gpgpuCheckpointBridge.ts). Registered alongside the
  // state-cache frame provider and in the same readback
  // discipline: extraction reads the published frame context
  // (the last completed frame) through the exact pair the
  // ?diag=1 hook uses; the liquid q is read from stateB's
  // current read side and written back through the pass's
  // restore port; the clock is this scene's timeRef. The
  // bridge's frame clock restarts with each mount, like the
  // sim clock itself.
  // FIX-GS16-RECOVERY-PREVIEW-REGISTRATION: the registration
  // is gated on the same main-scene identification as the
  // frame provider above — a display-only preview scene
  // (stateCacheFrameProviderEnabled === false) never
  // registers, so its mount cannot take the single slot
  // over from the main scene (nor null it on unmount), and
  // it never resets the bridge clock either: the clock
  // belongs to the registered scene's hooks.
  useEffect(() => {
    if (!stateCacheFrameProviderEnabled) return undefined;
    resetCheckpointClock();
    const velReadbackRef: { current: Float32Array | null } = { current: null };
    let posBuf: Float32Array | null = null;
    let orientBuf: Float32Array | null = null;
    let stateBBuf: Float32Array | null = null;
    const unregisterCheckpointLiveHooks = registerCheckpointLiveHooks({
      captureFrame: () => {
        const ctx = diagFrameRef.current;
        if (!ctx) return { error: 'no-frame-yet' };
        const count = ctx.texSize * ctx.texSize;
        if (!posBuf || posBuf.length !== count * 4) posBuf = new Float32Array(count * 4);
        gl.readRenderTargetPixels(ctx.posOut, 0, 0, ctx.texSize, ctx.texSize, posBuf);
        readbackParticleVelocities({
          gl,
          velOut: ctx.velOut,
          texSize: ctx.texSize,
          velReadbackRef,
        });
        const vel = velReadbackRef.current;
        if (!vel) return { error: 'readback-failed' };
        const orientTarget = ctx.orientTarget;
        if (orientTarget && orientTarget.width === ctx.texSize) {
          if (!orientBuf || orientBuf.length !== count * 4) orientBuf = new Float32Array(count * 4);
          gl.readRenderTargetPixels(orientTarget, 0, 0, ctx.texSize, ctx.texSize, orientBuf);
          return {
            texSize: ctx.texSize,
            positions: posBuf.slice(),
            velocities: vel.slice(),
            orientations: orientBuf.slice(),
          };
        }
        return { texSize: ctx.texSize, positions: posBuf.slice(), velocities: vel.slice() };
      },
      readLiquidQ: () => {
        const pass = liquidPassRef.current;
        if (!pass) return null;
        const target = pass.stateBTarget;
        const count = target.width * target.width;
        if (!stateBBuf || stateBBuf.length !== count * 4) stateBBuf = new Float32Array(count * 4);
        gl.readRenderTargetPixels(target, 0, 0, target.width, target.width, stateBBuf);
        const qDen = new Float32Array(count);
        const qDiv = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          qDen[i] = stateBBuf[i * 4 + 1];
          qDiv[i] = stateBBuf[i * 4 + 2];
        }
        return { qDen, qDiv };
      },
      hasLiquidPass: () => liquidPassRef.current !== null,
      injectLiquidQ: (qDen, qDiv) => {
        const pass = liquidPassRef.current;
        if (!pass) return false;
        const count = qDen.length;
        const packed = new Float32Array(count * 4);
        for (let i = 0; i < count; i++) {
          packed[i * 4] = qDen[i];
          packed[i * 4 + 1] = qDiv[i];
        }
        const passTexSize = pass.stateBTarget.width;
        const qTex = new THREE.DataTexture(packed, passTexSize, passTexSize, THREE.RGBAFormat, THREE.FloatType);
        qTex.needsUpdate = true;
        try {
          pass.restoreSolverState(gl, qTex);
        } finally {
          qTex.dispose();
        }
        return true;
      },
      ensureLiquidPass: () => {
        if (liquidPassRef.current) return true;
        const cfg = checkpointConfigRef.current;
        if (!liquidSolverActive(cfg)) return false;
        // The same construction the frame path performs on
        // the first solver frame (same signature bookkeeping),
        // done early at a frame boundary so a checkpoint
        // restore can park its q before that frame's run().
        const passTexSize = getTexSize(cfg.gpgpuCount);
        liquidSignatureRef.current = `liquid-state-v2|${passTexSize}`;
        liquidPassRef.current = new GpgpuLiquidPass(passTexSize);
        liquidTextureRef.current = null;
        return true;
      },
      // The pool width is derived from the mirrored config
      // through the runtime's own derivation (this effect is
      // registered before the component's texSize memo is
      // declared, and the mirror never goes stale).
      getTexSize: () => getTexSize(checkpointConfigRef.current.gpgpuCount),
      getSimTimeSec: () => timeRef.current,
      setSimTimeSec: (value) => {
        timeRef.current = value;
        resetCheckpointLiveState.current(value);
        // U3-1 (U-7): the bridge calls this only on a successful
        // restore (a refused / rolled-back restore returns before
        // it), including a same-time restore — so the reaction
        // records of the pre-restore run expire here.
        if (rigidReactionLedgerRef.current) expireReactionLedger(rigidReactionLedgerRef.current, 'checkpoint-restore');
      },
      getSaveContext: () => {
        const cfg = checkpointConfigRef.current;
        const unextractableAttributes = [...checkpointAttrNamesRef.current];
        // U3-6a: auxEffectiveDepth = spawn plan level count on the
        // spawn path, legacy clampAuxDepth(gpgpuAuxDepth) otherwise.
        if (auxEffectiveDepth(cfg) >= 2) {
          unextractableAttributes.push(t('runtime.gpgpu.attrAuxPool'));
        }
        return {
          route: diagFrameRef.current?.route ?? 'webgl',
          liveRules: hasEffectiveLiveRulesWithLifecycle(cfg),
          seed: cfg.gpgpuSeed,
          ageMax: cfg.gpgpuAgeMax,
          sphRadius: cfg.gpgpuSphRadius,
          cflEnabled: !!cfg.gpgpuLiquidCflEnabled,
          adaptiveEnabled: !!cfg.gpgpuLiquidAdaptiveEnabled,
          spawnEpochRestarted: spawnEpochStartRef.current !== 0,
          spawnEnvelopeEnabled: resolveSpawnEnvelope(cfg).enabled,
          unextractableAttributes,
          recipeHash: checkpointRecipeHash(cfg),
          envFingerprint: checkpointEnvFingerprint(getTexSize(cfg.gpgpuCount)),
        };
      },
    });
    // Canvas-remount recovery (FIX-GS16-RECOVERY-U2-REBUILD):
    // the live-hooks registration is one of C08's three
    // parts; the note sits right after it lands.
    if (canvasRecoveryMain) noteCanvasRecoveryLiveHooks(canvasRecoveryGen);
    // Frozen sim time (FIX-GS16-RECOVERY-U2C-CONSISTENCY):
    // the recovery layer reads and restores this scene's
    // sim clock through the owner's own port — the same
    // closures over timeRef the live hooks above expose,
    // registered with the recovery layer directly so the
    // freeze never depends on the checkpoint bridge
    // (addendum 5 No.4). A rebuilt generation's port
    // registration is where the layer writes the frozen
    // value back, before this generation's frames advance
    // the clock.
    const unregisterSimTimePort = canvasRecoveryMain
      ? registerCanvasRecoverySimTimePort(canvasRecoveryGen, {
          read: () => timeRef.current,
          write: (value) => {
            timeRef.current = value;
            // U3-1: a clock write-back is a time reset for the
            // reaction records (counted under 'time-reset').
            if (rigidReactionLedgerRef.current) expireReactionLedger(rigidReactionLedgerRef.current, 'time-reset');
          },
        })
      : null;
    return () => {
      unregisterSimTimePort?.();
      unregisterCheckpointLiveHooks();
    };
  }, [gl, stateCacheFrameProviderEnabled]);

  useEffect(() => {
    const canvas = gl.domElement;
    const map = pointerMapRef.current;
    const toNdc = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
        y: -((e.clientY - rect.top) / rect.height) * 2 + 1,
      };
    };
    const syncPrimary = () => {
      const primary = primaryPointer(map);
      if (primary) {
        mouseNDC.current.x = primary.x;
        mouseNDC.current.y = primary.y;
      }
    };
    const onDown = (e: PointerEvent) => {
      const ndc = toNdc(e);
      trackPointer(map, e.pointerId, ndc.x, ndc.y);
      // CAND43-PREMISE-ACCOUNTING (M2): stamp the arrival so the
      // frame loop can measure arrival -> consumption delay.
      // No-op unless the diag sampler is armed.
      recordPointerArrival(e.timeStamp);
      syncPrimary();
    };
    const onMove = (e: PointerEvent) => {
      const ndc = toNdc(e);
      // The mouse is tracked on move alone (hover), exactly like
      // the legacy mousemove listener; touch / pen moves only
      // update pointers that are already down.
      if (e.pointerType === 'mouse') trackPointer(map, e.pointerId, ndc.x, ndc.y);
      else movePointer(map, e.pointerId, ndc.x, ndc.y);
      recordPointerArrival(e.timeStamp);
      syncPrimary();
    };
    const onUp = (e: PointerEvent) => {
      // The mouse entry persists after button-up (hover continues
      // to drive it); touch / pen entries end with the contact.
      // OrbitControls keeps its own handling — pointers are only
      // observed here, never captured or prevented, so two-finger
      // camera gestures and multi-touch interference coexist.
      if (e.pointerType !== 'mouse') releasePointer(map, e.pointerId);
      recordPointerArrival(e.timeStamp);
      syncPrimary();
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    return () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
    };
  }, [gl.domElement]);

  useEffect(() => {
    if (typeof window === 'undefined' || !import.meta.env.DEV) return;
    const target = window as Window & {
      __KALO_GPGPU_DEBUG__?: {
        getRouting: () => GpgpuFrameDiagnosticSnapshot | null;
      };
    };
    target.__KALO_GPGPU_DEBUG__ = {
      getRouting: () => routingSnapshotRef.current,
    };
    return () => {
      delete target.__KALO_GPGPU_DEBUG__;
    };
  }, []);

  // Surface paint (U7-7 B, row 3): the contact tracker, and an
  // empty object that carries the particles' world transform.
  const surfacePaintFeedRef = useRef<SurfacePaintParticleFeed | null>(null);
  const surfacePaintAnchorRef = useRef<THREE.Group | null>(null);

  const lodSystem = useMemo(() => new LodSystem(), []);
  // Replica merge material (Phase W2): relocates each stack's
  // block into the shared layout targets; NoBlending + discard
  // outside the block make it a pure relocation.
  const replicaMergeMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uStackTex: { value: null },
      uGlobalTexSizeF: { value: 0 },
      uStackTexSizeF: { value: 0 },
      uBlockStart: { value: 0 },
      uBlockSize: { value: 0 },
    },
    vertexShader: SIM_VERT,
    fragmentShader: REPLICA_MERGE_FRAG,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  }), []);
  const texSize = useMemo(() => getTexSize(config.gpgpuCount), [config.gpgpuCount]);
  const simScene = useMemo(() => new THREE.Scene(), []);
  const simCamera = useMemo(() => new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), []);
  const simGeo = useMemo(() => new THREE.PlaneGeometry(2, 2), []);

  const assets = useGpgpuAssets({ config, texSize, simScene, simGeo });
  const {
    simMeshRef,
    velSimMat,
    posSimMat,
    vellumProjMat,
    vellumStateMat,
    vellumVelMat,
    vellumXpbdClearMat,
    vellumXpbdLambdaMat,
    vellumXpbdProjMat,
    vellumVolumeReduceMat,
    vellumVolumeProjMat,
    vellumVolumeApplyMat,
    vellumXpbdVelMat,
    vellumMeshLambdaMat,
    vellumMeshApplyMat,
    vellumTetLambdaMat,
    vellumTetApplyMat,
    vellumTetRelaxMat,
    xpbdGoalsLambdaMat,
    xpbdGoalsApplyMat,
    vellumMeshVelMat,
    vellumMeshStateMat,
    vellumMeshSplatMat,
    vellumMeshCollideMat,
    auxVelMat,
    auxPosMat,
    auxChainVelMat,
    auxChainPosMat,
    auxInheritMat,
    auxChainInheritMat,
    auxLineageMat,
    auxChainLineageMat,
    auxRepSeedMat,
    auxChainRepSeedMat,
    auxBirthTagMat,
    wwVelMat,
    wwPosMat,
    wwDrawMat,
    wwsDrawMat,
    wwmDrawMat,
    wwbDrawMat,
    wwrDrawMat,
    aux2DrawMat,
    aux3DrawMat,
    blitMat,
    sortDepthMat,
    bitonicMat,
    grainsCellKeyMat,
    grainsPileLambdaMat,
    grainsPileDeltaMat,
    pbfDensityLambdaMat,
    pbfDensityDeltaMat,
    grainsVelocityUpdateMat,
    fluidAdvectMat,
    flipSplatMat,
    flipCompositeMat,
    flipJacobiMat,
    flipSubtractMat,
    flipClearMat,
    flipVorticityCurlMat,
    flipVorticityForceMat,
    pyroAdvectVelMat,
    pyroAdvectScalarMat,
    pyroForcesVelMat,
    pyroScalarUpdateMat,
    pyroAdvectSpeciesMat,
    pyroSpeciesUpdateMat,
    pyroShapeVelMat,
    pyroUprezMat,
    pyroDivergenceMat,
    pyroJacobiMat,
    pyroSubtractMat,
    pyroCurlMat,
    pyroVorticityForceMat,
    pyroClearMat,
    flip3dSplatMat,
    flip3dCompositeMat,
    flip3dPhiMat,
    flip3dPhiAdvectMat,
    flip3dViscosityMat,
    flip3dCurvatureMat,
    flip3dTensionMat,
    flip3dJacobiMat,
    flip3dGuideMat,
    flip3dSubtractMat,
    flip3dCurlMat,
    flip3dVorticityForceMat,
    flip3dClearMat,
    flip3dAtlasCopyMat,
    flip3dAffineMat,
    flip3dReseedFillMat,
    flip3dReseedCountMat,
    flip3dReseedDeficitMat,
    flip3dReseedTauInitMat,
    flip3dReseedTauMidMat,
    flip3dReseedTauUpdateMat,
    flip3dReseedTauFinalMat,
    flip3dReseedTauCountMat,
    flip3dReseedStateInitMat,
    flip3dReseedPreselectMat,
    flip3dReseedFillSplatMat,
    flip3dReseedFillMarkMat,
    flip3dReseedClaimMat,
    flip3dReseedElectMat,
    flip3dReseedElectResolveMat,
    flip3dReseedAccCountMat,
    flip3dReseedCapInitMat,
    flip3dReseedCapFinalMat,
    flip3dReseedWritePosMat,
    flip3dReseedWriteVelMat,
    flip3dReseedGuardDiffMat,
    flip3dReseedReduceMat,
    flip3dReseedCopyMat,
    ww3VelMat,
    ww3PosMat,
    wwsVelMat,
    wwsPosMat,
    wwmVelMat,
    wwmPosMat,
    wwbVelMat,
    wwbPosMat,
    wwrVelMat,
    wwrPosMat,
    drawGeo,
    streakletGeo,
    pointCloudAtlasAssets,
    streakGeo,
    auxDrawGeo,
    auxDrawMat,
    trailRTs,
    trailHead,
  } = assets;

  // Phase BV: attribute feedback. The feedback fragment is
  // null unless the key is on AND at least one compilable slot
  // expression references p — with a null fragment the feedback
  // pass is never built (the structural identity guarantee,
  // same discipline as BO below). When the feedback fragment
  // exists it takes over the stage-2 re-evaluation and the BO
  // fragment is suppressed, so the two passes never both run.
  // Phase CV: while a baked group (snapshot/composite) gates the
  // forces, its membership lives in the static bake's spare slot
  // channel — the BO/BV re-evaluation passes would overwrite that
  // channel with expression results, so they stand down and every
  // consumer keeps the bake verbatim (predicate groups are
  // unaffected: the shader evaluates them from the live texture).
  const groupGateBaked = resolveGroupGate(
    parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
    config.gpgpuGroupRef ?? '',
  ).kind === 'baked';
  const simZoneGraph = parsePipelineGraph(config.gpgpuPipelineGraph);
  const simZonePlan = compilePipelineSimZones(simZoneGraph, {
    attrNames: config.gpgpuAttrNames,
    attrNames2: config.gpgpuAttrNames2,
    attrExprs: config.gpgpuAttrExprs,
  });
  const attrFeedbackFragment = !groupGateBaked && config.gpgpuAttrFeedbackEnabled
    ? buildAttrFeedbackFragment(config.gpgpuAttrExprs, config.gpgpuAttrNames, config.gpgpuAttrNames2)
    : null;
  const attrFeedbackSignature = attrFeedbackFragment
    ? `fb|${attrExprsKey(config.gpgpuAttrExprs)}|${normalizeAttrNames(config.gpgpuAttrNames).join(',')}|${normalizeAttrNames2(config.gpgpuAttrNames2).join(',')}|${resolveAttrDynInterval(config.gpgpuAttrDynInterval)}|${texSize}`
    : '';
  const simZoneFeedbackExprs = config.gpgpuAttrFeedbackEnabled
    ? simZonePlan.mergedExprs
    : simZonePlan.simZoneOnlyExprs;
  const simZoneAttrFeedbackFragment = !groupGateBaked && simZonePlan.hasFeedback
    ? buildAttrFeedbackFragment(simZoneFeedbackExprs, simZonePlan.names, config.gpgpuAttrNames2)
    : null;
  const simZoneAttrFeedbackSignature = simZoneAttrFeedbackFragment
    ? `fb-sz|${attrExprsKey(simZoneFeedbackExprs)}|${simZonePlan.names.join(',')}|${normalizeAttrNames2(config.gpgpuAttrNames2).join(',')}|${resolveAttrDynInterval(config.gpgpuAttrDynInterval)}|${texSize}`
    : '';
  const attrFeedbackPassRef = useRef<GpgpuAttrFeedbackPass | null>(null);
  const attrFeedbackSignatureRef = useRef('');
  const attrFeedbackTextureRef = useRef<THREE.Texture | null>(null);
  const attrFeedbackFrameRef = useRef(0);
  // CAND43-SPEC-CORE: the one pending speculation per stage-1
  // kind. A pending entry names the pass instance it was run
  // on (a rebuilt pass invalidates it), the predicted input
  // record, and the fragment's read set. Collation happens at
  // the stage's evaluation point in the next frame; anything
  // else (stage gone, pass rebuilt, cadence skip) discards it.
  const specPendingFeedbackRef = useRef<{
    pass: GpgpuAttrFeedbackPass;
    record: SpecInputRecord;
    readSet: SpecReadSet;
  } | null>(null);
  const specPendingDynRef = useRef<{
    pass: GpgpuAttrDynPass;
    record: SpecInputRecord;
    readSet: SpecReadSet;
  } | null>(null);
  // Previous frame's projected record (dt excluded) for the
  // monitor's input-quiet feed.
  const specPrevRecordRef = useRef<SpecInputRecord | null>(null);
  // Spin channel (Grammar 2.0 stage 2, B3): the dedicated
  // ping-pong state pass and its published texture.
  const spinPassRef = useRef<GpgpuSpinPass | null>(null);
  const spinSignatureRef = useRef('');
  const spinTextureRef = useRef<THREE.Texture | null>(null);
  // Orientation channel (Limit plan stage 4, S2): the
  // dedicated quaternion ping-pong state pass and its
  // published texture.
  const orientPassRef = useRef<GpgpuOrientPass | null>(null);
  const orientSignatureRef = useRef('');
  const orientTextureRef = useRef<THREE.Texture | null>(null);
  // State-cache dedicated playback path (bake gate A-4
  // premise fix): while the playback store
  // (lib/gpgpuStateCachePlayback.ts) presents a held v2
  // cache frame, the draw is fed these two DataTextures —
  // built from the cache frame's positions + posture —
  // instead of the live sim's outputs. The frame data
  // object the textures were built from is kept alongside
  // so uploads happen only when the presented frame
  // actually changes.
  // HOTSPOT-08: the texture pair is one held set, kept
  // while the presented frame's texSize holds — a frame
  // advance replaces only the texel contents.
  const cachePlaybackTexturesRef = useRef<StateCachePlaybackTextureSet | null>(null);
  // Layer materials (mask unit 3): the evaluated-material
  // texture pair for the points draw, rebuilt off the diag
  // snapshot when the layer document or pool size changes.
  const layerMatTexRef = useRef<{ a: THREE.DataTexture; b: THREE.DataTexture; sig: string; texSize: number } | null>(null);
  const layerMatBuildPendingRef = useRef(false);
  const cachePlaybackFrameRef = useRef<StateCachePlaybackFrameData | null>(null);
  // CGROUP-C5-METABALL-HOLD-CAP: the hold feed's supply-side
  // state — the published object itself plus the identity
  // trackers behind the epoch guards (pool targets identity,
  // last-applied initial-state identity).
  const metaballHoldFeedRef = useRef<MetaballHoldFeed>({ advancedAbsSec: 0, contentEpoch: 0 });
  const metaballHoldPoolRef = useRef<unknown>(null);
  const metaballHoldAppliedRef = useRef<unknown>(null);
  // Liquid solver state (Limit plan stage 6, L0-4): the
  // DFSPH state pass (liquidStateA/B) and its published
  // liquidStateA texture. L0 stands the pass and initialises
  // its state only — no consumer reads the texture yet.
  const liquidPassRef = useRef<GpgpuLiquidPass | null>(null);
  const liquidSignatureRef = useRef('');
  const liquidTextureRef = useRef<THREE.Texture | null>(null);
  // GS-19 physics mode (N-Body): the acceleration pass,
  // standing only while the mode resolves on (WebGL route
  // only — the mode is inert on the WebGPU route, a known
  // limitation recorded with the design's judgment 5).
  // Lifecycle mirrors the liquid pass: rebuilt on a
  // signature change (texSize), disposed otherwise, so
  // toggling the mode off frees the carrier.
  const nbodyPhysicsPassRef = useRef<GpgpuNBodyPhysicsPass | null>(null);
  const nbodyPhysicsSignatureRef = useRef('');
  // CLOTH-GPU: the mesh topology supply for the XPBD table
  // solve — DataTextures (link / adjacency / inverse mass)
  // and the per-link λ target, rebuilt only when the supply
  // signature changes. The supply itself is the same pure
  // function the runtime bake uses, so the bake and the
  // passes always describe the same mesh.
  const vellumMeshSig = vellumMeshSupplySignature(config, texSize);
  const vellumMeshRef = useRef<{
    sig: string;
    lambdaRT: THREE.WebGLRenderTarget;
    linkTex: THREE.DataTexture;
    adjTex: THREE.DataTexture;
    invMassTex: THREE.DataTexture;
    linkWidth: number;
    linkHeight: number;
    adjWidth: number;
    maxDegree: number;
    // Tear (cloth stage 2): the link state ping-pong and
    // the topology the fracture surface builder reads.
    stateA: THREE.WebGLRenderTarget;
    stateB: THREE.WebGLRenderTarget;
    statePing: { isA: boolean; needsInit: boolean };
    links: readonly VellumMeshLink[];
    indices: Uint32Array;
    vertexCount: number;
    // Self-collision (cloth stage 3): the hash target and
    // the splat points (one per vertex).
    hashRT: THREE.WebGLRenderTarget;
    points: THREE.Points;
  } | null>(null);
  if (vellumMeshRef.current?.sig !== vellumMeshSig) {
    const old = vellumMeshRef.current;
    if (old) {
      old.lambdaRT.dispose();
      old.linkTex.dispose();
      old.adjTex.dispose();
      old.invMassTex.dispose();
      old.stateA.dispose();
      old.stateB.dispose();
      old.hashRT.dispose();
      old.points.geometry.dispose();
      vellumMeshRef.current = null;
      // CAND43-PREMISE-ACCOUNTING (M1): drop the supply's entries.
      unregisterGpuState('vellumMesh:lambda');
      unregisterGpuState('vellumMesh:stateA');
      unregisterGpuState('vellumMesh:stateB');
      unregisterGpuState('vellumMesh:hash');
    }
    if (vellumMeshSig !== '') {
      const supply = buildVellumMeshGpuSupply(config, texSize);
      if (supply) {
        const linkTex = new THREE.DataTexture(supply.linkData, supply.linkTexWidth, supply.linkTexHeight, THREE.RGBAFormat, THREE.FloatType);
        linkTex.needsUpdate = true;
        const adjTex = new THREE.DataTexture(supply.adjData, supply.adjTexWidth, supply.adjTexHeight, THREE.RGBAFormat, THREE.FloatType);
        adjTex.needsUpdate = true;
        const invMassTex = new THREE.DataTexture(supply.invMassData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
        invMassTex.needsUpdate = true;
        const rtOpts = {
          minFilter: THREE.NearestFilter,
          magFilter: THREE.NearestFilter,
          format: THREE.RGBAFormat,
          type: THREE.FloatType,
          depthBuffer: false,
          stencilBuffer: false,
        } as const;
        const lambdaRT = new THREE.WebGLRenderTarget(supply.linkTexWidth, supply.linkTexHeight, rtOpts);
        const stateA = new THREE.WebGLRenderTarget(supply.linkTexWidth, supply.linkTexHeight, rtOpts);
        const stateB = new THREE.WebGLRenderTarget(supply.linkTexWidth, supply.linkTexHeight, rtOpts);
        const hashRT = new THREE.WebGLRenderTarget(SELF_COLLISION_TABLE_WIDTH, SELF_COLLISION_TABLE_WIDTH, rtOpts);
        const pointsGeometry = new THREE.BufferGeometry();
        {
          const pos = new Float32Array(supply.vertexCount * 3);
          const idx = new Float32Array(supply.vertexCount);
          for (let v = 0; v < supply.vertexCount; v += 1) {
            pos[v * 3] = v % texSize;
            pos[v * 3 + 1] = Math.floor(v / texSize);
            idx[v] = v;
          }
          pointsGeometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
          pointsGeometry.setAttribute('aVertexIndex', new THREE.BufferAttribute(idx, 1));
        }
        const points = new THREE.Points(pointsGeometry, vellumMeshSplatMat);
        points.frustumCulled = false;
        vellumMeshRef.current = {
          sig: vellumMeshSig,
          lambdaRT,
          linkTex,
          adjTex,
          invMassTex,
          linkWidth: supply.linkTexWidth,
          linkHeight: supply.linkTexHeight,
          adjWidth: supply.adjTexWidth,
          maxDegree: supply.maxDegree,
          stateA,
          stateB,
          statePing: { isA: true, needsInit: true },
          links: supply.links,
          indices: supply.indices,
          vertexCount: supply.vertexCount,
          hashRT,
          points,
        };
        // CAND43-PREMISE-ACCOUNTING (M1): the mesh supply's
        // evolving targets (lambda, the state ping-pong, the
        // self-collision hash table).
        registerGpuState('vellumMesh:lambda', 'solver-state', renderTargetBytes(lambdaRT));
        registerGpuState('vellumMesh:stateA', 'solver-state', renderTargetBytes(stateA));
        registerGpuState('vellumMesh:stateB', 'solver-state', renderTargetBytes(stateB));
        registerGpuState('vellumMesh:hash', 'grid', renderTargetBytes(hashRT));
      }
    }
  }
  // UNIFICATION stage 2: the profile bundle gate. While a
  // profile stands, the table families run only when the
  // profile contains them (their toggles arm, the profile
  // executes). Null = the legacy per-family execution.
  const profileFamilies = resolveProfileFamilies(config.gpgpuSolverProfile);
  const familyAllowed = (id: string): boolean => !profileFamilies || profileFamilies.has(id);
  // XPBD goals supply (UNIFICATION stage 2): the same pure
  // function on both sides; the inverse masses prefer the
  // tet, then the mesh supply's texture so dormant texels
  // stay dormant (merge note: tet -> mesh -> own).
  // RULE-BIND-WIRE: the bind generation input is
  // maintained below (after the runtime exists) and held
  // here; its identity joins the supply signature so a
  // re-bake or a group edit regenerates the supply.
  const xpbdBindInputRef = useRef<{ identity: string; input: XpbdBindGenerationInput } | null>(null);
  const xpbdGoalsSig = xpbdGoalsSupplySignature(config, texSize, xpbdBindInputRef.current?.identity || undefined);
  const xpbdGoalsRef = useRef<{
    sig: string;
    lambdaRT: THREE.WebGLRenderTarget;
    goalTex: THREE.DataTexture;
    paramTex: THREE.DataTexture;
    anchorTex: THREE.DataTexture;
    adjTex: THREE.DataTexture;
    invMassTex: THREE.DataTexture;
    goalWidth: number;
    goalHeight: number;
    adjWidth: number;
    maxGoalDegree: number;
  } | null>(null);
  if (xpbdGoalsRef.current?.sig !== xpbdGoalsSig) {
    const old = xpbdGoalsRef.current;
    if (old) {
      old.lambdaRT.dispose();
      old.goalTex.dispose();
      old.paramTex.dispose();
      old.anchorTex.dispose();
      old.adjTex.dispose();
      old.invMassTex.dispose();
      xpbdGoalsRef.current = null;
      unregisterGpuState('xpbdGoals:lambda');
    }
    if (xpbdGoalsSig !== '') {
      const supply = buildXpbdGoalsGpuSupply(config, texSize, xpbdBindInputRef.current?.input);
      if (supply) {
        const rtOpts = {
          minFilter: THREE.NearestFilter,
          magFilter: THREE.NearestFilter,
          format: THREE.RGBAFormat,
          type: THREE.FloatType,
          depthBuffer: false,
          stencilBuffer: false,
        } as const;
        const mkTex = (data: Float32Array, w: number, h: number) => {
          const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
          t.needsUpdate = true;
          return t;
        };
        xpbdGoalsRef.current = {
          sig: xpbdGoalsSig,
          lambdaRT: new THREE.WebGLRenderTarget(supply.goalTexWidth, supply.goalTexHeight, rtOpts),
          goalTex: mkTex(supply.goalData, supply.goalTexWidth, supply.goalTexHeight),
          paramTex: mkTex(supply.paramData, supply.goalTexWidth, supply.goalTexHeight),
          anchorTex: mkTex(supply.anchorData, supply.goalTexWidth, supply.goalTexHeight),
          adjTex: mkTex(supply.adjData, supply.adjTexWidth, supply.adjTexHeight),
          invMassTex: mkTex(supply.invMassData, texSize, texSize),
          goalWidth: supply.goalTexWidth,
          goalHeight: supply.goalTexHeight,
          adjWidth: supply.adjTexWidth,
          maxGoalDegree: supply.maxGoalDegree,
        };
        // CAND43-PREMISE-ACCOUNTING (M1): the goals supply's one
        // evolving target (the rest are static supply textures).
        registerGpuState(
          'xpbdGoals:lambda',
          'solver-state',
          renderTargetBytes(xpbdGoalsRef.current.lambdaRT),
        );
      }
    }
  }
  // CONSTITUTIVE stage 2: the tet volume supply — the same
  // pure function the runtime bake uses, plus the per-tet λ
  // target and the viscoelastic target ping-pong.
  const vellumTetSig = vellumTetSupplySignature(config, texSize);
  const vellumTetRef = useRef<{
    sig: string;
    lambdaRT: THREE.WebGLRenderTarget;
    tetTex: THREE.DataTexture;
    adjTex: THREE.DataTexture;
    invMassTex: THREE.DataTexture;
    restTex: THREE.DataTexture;
    targetA: THREE.WebGLRenderTarget;
    targetB: THREE.WebGLRenderTarget;
    targetPing: { isA: boolean; needsInit: boolean };
    tetWidth: number;
    tetHeight: number;
    adjWidth: number;
    maxDegree: number;
  } | null>(null);
  if (vellumTetRef.current?.sig !== vellumTetSig) {
    const old = vellumTetRef.current;
    if (old) {
      old.lambdaRT.dispose();
      old.tetTex.dispose();
      old.adjTex.dispose();
      old.invMassTex.dispose();
      old.restTex.dispose();
      old.targetA.dispose();
      old.targetB.dispose();
      vellumTetRef.current = null;
      // CAND43-PREMISE-ACCOUNTING (M1): drop the supply's entries.
      unregisterGpuState('vellumTet:lambda');
      unregisterGpuState('vellumTet:targetA');
      unregisterGpuState('vellumTet:targetB');
    }
    if (vellumTetSig !== '') {
      const supply = buildVellumTetGpuSupply(config, texSize);
      if (supply) {
        const rtOpts = {
          minFilter: THREE.NearestFilter,
          magFilter: THREE.NearestFilter,
          format: THREE.RGBAFormat,
          type: THREE.FloatType,
          depthBuffer: false,
          stencilBuffer: false,
        } as const;
        const mkTex = (data: Float32Array, w: number, h: number) => {
          const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
          t.needsUpdate = true;
          return t;
        };
        vellumTetRef.current = {
          sig: vellumTetSig,
          lambdaRT: new THREE.WebGLRenderTarget(supply.tetTexWidth, supply.tetTexHeight, rtOpts),
          tetTex: mkTex(supply.tetData, supply.tetTexWidth, supply.tetTexHeight),
          adjTex: mkTex(supply.adjData, supply.adjTexWidth, supply.adjTexHeight),
          invMassTex: mkTex(supply.invMassData, texSize, texSize),
          restTex: mkTex(supply.restData, supply.tetTexWidth, supply.tetTexHeight),
          targetA: new THREE.WebGLRenderTarget(supply.tetTexWidth, supply.tetTexHeight, rtOpts),
          targetB: new THREE.WebGLRenderTarget(supply.tetTexWidth, supply.tetTexHeight, rtOpts),
          targetPing: { isA: true, needsInit: true },
          tetWidth: supply.tetTexWidth,
          tetHeight: supply.tetTexHeight,
          adjWidth: supply.adjTexWidth,
          maxDegree: supply.maxDegree,
        };
        // CAND43-PREMISE-ACCOUNTING (M1): the tet supply's
        // evolving targets (lambda + the viscoelastic ping-pong).
        registerGpuState(
          'vellumTet:lambda',
          'solver-state',
          renderTargetBytes(vellumTetRef.current.lambdaRT),
        );
        registerGpuState(
          'vellumTet:targetA',
          'solver-state',
          renderTargetBytes(vellumTetRef.current.targetA),
        );
        registerGpuState(
          'vellumTet:targetB',
          'solver-state',
          renderTargetBytes(vellumTetRef.current.targetB),
        );
      }
    }
  }
  const vellumTetPassSupply = vellumTetRef.current && familyAllowed('vellum-tet')
    ? {
        lambdaMat: vellumTetLambdaMat,
        applyMat: vellumTetApplyMat,
        relaxMat: vellumTetRelaxMat,
        lambdaRT: vellumTetRef.current.lambdaRT,
        tetTex: vellumTetRef.current.tetTex,
        adjTex: vellumTetRef.current.adjTex,
        invMassTex: vellumTetRef.current.invMassTex,
        restTex: vellumTetRef.current.restTex,
        targetA: vellumTetRef.current.targetA,
        targetB: vellumTetRef.current.targetB,
        targetPing: vellumTetRef.current.targetPing,
        tetWidth: vellumTetRef.current.tetWidth,
        tetHeight: vellumTetRef.current.tetHeight,
        adjWidth: vellumTetRef.current.adjWidth,
        maxDegree: vellumTetRef.current.maxDegree,
        compliance: Math.max(0, config.gpgpuVellumTetCompliance ?? 0),
        relaxSeconds: Math.max(0, config.gpgpuVellumTetRelaxSeconds ?? 0),
      }
    : null;
  const vellumMeshPassSupply = vellumMeshRef.current && familyAllowed('vellum-mesh')
    ? {
        lambdaMat: vellumMeshLambdaMat,
        applyMat: vellumMeshApplyMat,
        velMat: vellumMeshVelMat,
        lambdaRT: vellumMeshRef.current.lambdaRT,
        linkTex: vellumMeshRef.current.linkTex,
        adjTex: vellumMeshRef.current.adjTex,
        invMassTex: vellumMeshRef.current.invMassTex,
        linkWidth: vellumMeshRef.current.linkWidth,
        linkHeight: vellumMeshRef.current.linkHeight,
        adjWidth: vellumMeshRef.current.adjWidth,
        maxDegree: vellumMeshRef.current.maxDegree,
        stateMat: vellumMeshStateMat,
        stateA: vellumMeshRef.current.stateA,
        stateB: vellumMeshRef.current.stateB,
        statePing: vellumMeshRef.current.statePing,
        splatMat: vellumMeshSplatMat,
        collideMat: vellumMeshCollideMat,
        hashRT: vellumMeshRef.current.hashRT,
        points: vellumMeshRef.current.points,
        vertexCount: vellumMeshRef.current.vertexCount,
        selfThickness: config.gpgpuVellumSelfCollide
          && (config.gpgpuVellumSelfThickness || 0) > 0
          && vellumMeshRef.current.vertexCount <= SELF_COLLISION_MAX_VERTICES
          ? config.gpgpuVellumSelfThickness
          : 0,
      }
    : null;
  const xpbdGoalsPassSupply = xpbdGoalsRef.current && familyAllowed('xpbd-goals')
    ? {
        lambdaMat: xpbdGoalsLambdaMat,
        applyMat: xpbdGoalsApplyMat,
        lambdaRT: xpbdGoalsRef.current.lambdaRT,
        goalTex: xpbdGoalsRef.current.goalTex,
        paramTex: xpbdGoalsRef.current.paramTex,
        anchorTex: xpbdGoalsRef.current.anchorTex,
        adjTex: xpbdGoalsRef.current.adjTex,
        invMassTex: vellumTetPassSupply?.invMassTex ?? vellumMeshPassSupply?.invMassTex ?? xpbdGoalsRef.current.invMassTex,
        goalWidth: xpbdGoalsRef.current.goalWidth,
        goalHeight: xpbdGoalsRef.current.goalHeight,
        adjWidth: xpbdGoalsRef.current.adjWidth,
        maxGoalDegree: xpbdGoalsRef.current.maxGoalDegree,
      }
    : null;

  // Fracture surface (cloth stage 2): the draw-side mesh
  // rebuilt from readback on the labelling cadence while
  // the fracture key stands, plus its bookkeeping.
  const fractureMeshRef = useRef<THREE.Mesh | null>(null);
  const fractureFrameRef = useRef(0);
  const fractureStateBufRef = useRef<Float32Array | null>(null);
  const fracturePosBufRef = useRef<Float32Array | null>(null);
  // HOTSPOT-19: cadence scratch held across rebuilds — the
  // packed alive/positions arrays and the fracture-surface
  // builder's output buffers are reused (grow-only), and the
  // geometry attributes below are updated in place.
  const fractureAliveBufRef = useRef<Float32Array | null>(null);
  const fracturePackBufRef = useRef<Float32Array | null>(null);
  const fractureScratchRef = useRef<FractureSurfaceScratch | null>(null);

  // Vellum XPBD components (Phase 19 stage 3): throttled
  // readback bookkeeping for labelVellumComponents.
  const vellumComponentFrameRef = useRef(0);
  const vellumComponentStateBufRef = useRef<Float32Array | null>(null);
  const vellumComponentPosBufRef = useRef<Float32Array | null>(null);

  // Phase BO: dynamic attribute re-evaluation (stage 2). The
  // generated fragment is null unless the key is on AND at least
  // one slot expression compiles to GLSL — with a null fragment
  // the pass is never built and every consumer keeps the bake
  // texture verbatim (the structural identity guarantee). The
  // signature covers everything the pass depends on, so the
  // useFrame below rebuilds it only when one of them changes.
  const attrDynFragment = !groupGateBaked && !attrFeedbackFragment && config.gpgpuAttrDynEnabled
    ? buildAttrDynFragment(config.gpgpuAttrExprs, config.gpgpuAttrNames, config.gpgpuAttrNames2)
    : null;
  const attrDynInterval = resolveAttrDynInterval(config.gpgpuAttrDynInterval);
  // CGROUP-C3-ATTRDYN-STATIC-HOLD: a stage-1 set whose
  // expressions read only static inputs (no t / sim / den /
  // p — classifyAttrExprDeps) is a pure function of the bake
  // textures, so the useFrame gate below may hold its output
  // until an input changes instead of re-evaluating it on
  // the cadence. The classification is a pure function of
  // the expressions and names already covered by the
  // signature; the marker is appended for explicitness.
  const attrDynStatic = attrDynFragment
    ? classifyAttrExprDeps(config.gpgpuAttrExprs, config.gpgpuAttrNames, config.gpgpuAttrNames2).isStatic
    : false;
  const attrDynSignature = attrDynFragment
    ? `${attrExprsKey(config.gpgpuAttrExprs)}|${normalizeAttrNames(config.gpgpuAttrNames).join(',')}|${normalizeAttrNames2(config.gpgpuAttrNames2).join(',')}|${attrDynInterval}|${texSize}|${attrDynStatic ? 'static' : 'dyn'}`
    : '';
  // The stage-1 output's staticness as the downstream
  // stages' composition sees it: the feedback pass is a
  // recurrence and is never static; with no stage-1 pass
  // standing, the downstream input is the bake itself.
  const attrStage1Static = attrFeedbackFragment
    ? false
    : attrDynFragment
      ? attrDynStatic
      : true;
  const attrDynPassRef = useRef<GpgpuAttrDynPass | null>(null);
  const attrDynSignatureRef = useRef('');
  const attrDynTextureRef = useRef<THREE.Texture | null>(null);
  const attrDynFrameRef = useRef(0);
  // CGROUP-C3-ATTRDYN-STATIC-HOLD gate state: the input
  // textures the dyn pass last consumed (a rebake mints a
  // fresh DataTexture, so identity is the bake generation),
  // and one run sequence per stage — bumped when that stage
  // evaluates, so a downstream static stage can tell its
  // input was rewritten even though the upstream output
  // texture keeps its identity across evaluations. Each
  // stage reads only its own upstream's sequence, never its
  // own, so a stage's evaluations cannot masquerade as an
  // upstream change.
  const attrDynHoldRef = useRef<{ bake: THREE.Texture | null; src2: THREE.Texture | null }>({ bake: null, src2: null });
  const attrStage1SeqRef = useRef(0);
  const attrChainSeqRef = useRef(0);

  // Phase 18 stage 1: the attribute chain stage. A second
  // expression stage whose input is the stage-1 output (the
  // feedback / dyn texture when present, else the bake) — see
  // lib/expressionGlslChain.ts. Null fragment (disabled, all
  // expressions empty, or a baked group gate standing the
  // re-evaluation passes down) means the pass is never built
  // and consumers read the stage-1 texture verbatim. It shares
  // the dyn interval cadence and reuses the dyn pass class
  // (stateless single-target, like BO).
  const attrChainFragment = !groupGateBaked && config.gpgpuAttrChainEnabled
    ? buildAttrChainFragment(config.gpgpuAttrChainExprs, config.gpgpuAttrNames, config.gpgpuAttrNames2)
    : null;
  // CGROUP-C3-ATTRDYN-STATIC-HOLD: the chain stage composes
  // — its own set must classify static AND its input (the
  // stage-1 output, or the bake) must be static, because a
  // static function of a moving input still moves.
  const attrChainStatic = attrChainFragment
    ? classifyAttrExprDeps(config.gpgpuAttrChainExprs, config.gpgpuAttrNames, config.gpgpuAttrNames2).isStatic && attrStage1Static
    : false;
  const attrChainSignature = attrChainFragment
    ? `chain|${attrExprsKey(config.gpgpuAttrChainExprs)}|${normalizeAttrNames(config.gpgpuAttrNames).join(',')}|${normalizeAttrNames2(config.gpgpuAttrNames2).join(',')}|${attrDynInterval}|${texSize}|${attrChainStatic ? 'static' : 'dyn'}`
    : '';
  // The chain stage's output staticness as the mapping
  // stage sees it: with no chain pass standing, the mapping
  // input is the stage-1 output (or the bake) itself.
  const attrChainOutputStatic = attrChainFragment ? attrChainStatic : attrStage1Static;
  const attrChainPassRef = useRef<GpgpuAttrDynPass | null>(null);
  const attrChainSignatureRef = useRef('');
  const attrChainTextureRef = useRef<THREE.Texture | null>(null);
  const attrChainFrameRef = useRef(0);
  const attrChainHoldRef = useRef<{ seq: number; input: THREE.Texture | null; src2: THREE.Texture | null }>({ seq: -1, input: null, src2: null });

  // Layer 1 WP2 phase B3: the attribute mapping stage. A
  // third expression stage whose input is the chain output —
  // it applies the channel-to-channel mapping table
  // (gpgpuAttrMappings, lib/gpgpuAttrMappings.ts) as data,
  // instead of burying the relationships inside per-slot
  // expressions. Null fragment (empty table, every entry
  // rejected or unrepresentable, or a baked group gate
  // standing the re-evaluation passes down) means the pass
  // is never built and consumers read the chain texture
  // verbatim. It shares the dyn interval cadence and reuses
  // the dyn pass class, like the chain stage.
  const attrMappingFragment = !groupGateBaked
    ? buildAttrMappingFragment(
      parseAttrMappings(config.gpgpuAttrMappings ?? ''),
      config.gpgpuAttrNames,
      config.gpgpuAttrNames2,
    )
    : null;
  // CGROUP-C3-ATTRDYN-STATIC-HOLD: a mapping expression
  // binds only x (the input channel's value — a static
  // input) and t, so the stage is static exactly when no
  // resolved entry reads t (attrMappingsReadTime) and its
  // input — the chain output, else stage-1, else the bake —
  // is static.
  const attrMappingStatic = attrMappingFragment
    ? !attrMappingsReadTime(
      parseAttrMappings(config.gpgpuAttrMappings ?? ''),
      config.gpgpuAttrNames,
      config.gpgpuAttrNames2,
    ) && attrChainOutputStatic
    : false;
  const attrMappingSignature = attrMappingFragment
    ? `map|${config.gpgpuAttrMappings ?? ''}|${normalizeAttrNames(config.gpgpuAttrNames).join(',')}|${normalizeAttrNames2(config.gpgpuAttrNames2).join(',')}|${attrDynInterval}|${texSize}|${attrMappingStatic ? 'static' : 'dyn'}`
    : '';
  // RealFlow option 4: mirror the attribute passes that
  // actually stand this render (fragment non-null) for the
  // checkpoint bridge's save context — the bridge refuses a
  // save while any of them is active, because their
  // per-particle state is not extracted into the checkpoint.
  useEffect(() => {
    const names: string[] = [];
    if (attrFeedbackFragment) names.push(t('runtime.gpgpu.attrFeedback'));
    if (attrDynFragment) names.push(t('runtime.gpgpu.attrDynamic'));
    if (attrChainFragment) names.push(t('runtime.gpgpu.attrChain'));
    if (attrMappingFragment) names.push(t('runtime.gpgpu.attrMapping'));
    checkpointAttrNamesRef.current = names;
  });
  const attrMappingPassRef = useRef<GpgpuAttrDynPass | null>(null);
  const attrMappingSignatureRef = useRef('');
  const attrMappingTextureRef = useRef<THREE.Texture | null>(null);
  const attrMappingFrameRef = useRef(0);
  const attrMappingHoldRef = useRef<{ seq: number; input: THREE.Texture | null; src2: THREE.Texture | null }>({ seq: -1, input: null, src2: null });

  // Phase 22 stage 1: the density supply. A generated fragment
  // contains the sampling local `simDen` exactly when one of
  // its expressions reads the reserved name `den` — that string
  // is the detection (the builders emit it under conditional
  // emission only). While no fragment reads den, the supply
  // pass never exists.
  // Grammar 2.0 stage 1 (slice 1A): the live rule evaluation
  // pass (REP). The generated fragment is null unless at least
  // one live rule classifies live with a consumed action —
  // with a null fragment the pass never exists, no consumer
  // shader gains the live segment's effect, and behaviour is
  // bit-identical to v2.22.0. A live condition reading `den`
  // classifies live only while the density supply runs, which
  // the REP itself can demand (it joins attrUsesDen below).
  const ruleLiveGroupDefs = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
  // Stage 2 slice B6: while predation stands, the generated
  // predation rules ride after the user's own live rules
  // (lib/gpgpuPredation.ts mergePredationRules) — the REP
  // fragment, and only it, is built from the merged list;
  // with predation off the merged list is the user's list
  // itself and the fragment is byte-identical to pre-B6.
  const ruleLiveRules = resolveLiveRulesWithLifecycle(config);
  // WP28 stage 3: the group-aggregate supply. Bindings are
  // collected from the stored pipeline graph; while any
  // exist, the supply runs (values are computed in the REP
  // block below from the pristine bake + throttled position
  // readback) and rules reading agg_<nodeId> variables
  // classify live.
  const aggregateGraph = parsePipelineGraph(config.gpgpuPipelineGraph);
  const aggregateBindings = aggregateGraph
    ? collectPipelineAggregateBindings(aggregateGraph, normalizeAttrNames(config.gpgpuAttrNames)).bindings
    : [];
  const aggregateBindingsSignature = aggregateBindings
    .map((b) => `${b.nodeId}:${b.kind}:${b.groupId}:${b.slot}`)
    .join(',');
  // U7-7 P-3: the separated state / group storage (opt-in,
  // per work, default off). While it stands every fragment
  // built from the live list below takes its separated form
  // and the REP owns the membership pair beside its own.
  const ruleGroupSplit = config.gpgpuRuleGroupSplitEnabled === true;
  const ruleLiveOptions = {
    names: simZonePlan.hasFeedback ? simZonePlan.names : config.gpgpuAttrNames,
    names2: config.gpgpuAttrNames2,
    groupDefs: ruleLiveGroupDefs,
    densityAvailable: true,
    aggregateBindings,
    aggregatesAvailable: aggregateBindings.length > 0,
    groupSplit: ruleGroupSplit,
  };
  const ruleLiveFragment = buildRuleEvalFragment(
    ruleLiveRules,
    ruleLiveOptions,
  );
  const ruleLiveMemberFragment = buildRuleEvalMemberFragment(ruleLiveRules, ruleLiveOptions);
  const ruleLiveInterval = resolveAttrDynInterval(config.gpgpuRuleEvalInterval);
  // Same-evaluation designation (stage 5 slice S5 follow-up,
  // branch E): while a designated rule is live in the effective
  // list, the WebGL REP runs TWICE per evaluation — the
  // second run reads the first run's output through the
  // ping-pong, so a set-group / set-state transition is
  // visible to the other rules within the same evaluation,
  // exactly the CPU twin's evaluatePipelineCrossStep. The
  // designation lives in the stored graph's node params and
  // surfaces through the compiler; the row-list form cannot
  // carry it, so without a graph this is always false and
  // the evaluation below is the single run it always was.
  // The resolution is the pure lib/pipelineCross.ts
  // resolveRepTwoPhase over the same classification the
  // twin uses. The WebGPU route is not wired here (the REP
  // block below is WebGL-only already); on that route the
  // designation stays a note, never a disable.
  const ruleLiveTwoPhase = ruleLiveFragment
    ? resolveRepTwoPhase(config.gpgpuPipelineGraph, ruleLiveRules, {
      names: config.gpgpuAttrNames,
      names2: config.gpgpuAttrNames2,
      groupDefs: ruleLiveGroupDefs,
      densityAvailable: true,
      groupSplit: ruleGroupSplit,
    }).twoPhase
    : false;
  // CGROUP-C4-RULE-HOLD-STATIC: the dependency classification
  // of the live evaluation set (classifyLiveRuleSetHold in
  // lib/gpgpuParticleRulesLive.ts). While the set is
  // hold-safe — no live condition or set-attr value reads a
  // dynamic input, attribute reads land only on slots the
  // attribute stages classify static, no state reader
  // coexists with a state writer, and the same-evaluation
  // designation above does not stand — re-evaluating it
  // while the signature and the bake generation stand
  // reproduces the identical output, so the frame gates
  // below hold the first evaluation until an input changes
  // instead of re-evaluating on the cadence. The slot flags
  // are the CGROUP-C3 composition: the final attribute
  // stage's staticness, uniform across slots because a
  // stage redraws the whole texture (with no stage standing
  // the REP reads the bake itself, and a standing feedback
  // stage is never static). The classification is a pure
  // function of the rule list, the names, the groups, the
  // aggregate bindings, the two-phase designation and that
  // staticness, so its result joins the REP and fx
  // signatures below as a marker: a flip rebuilds the passes
  // and re-evaluates. The user interval
  // (gpgpuRuleEvalInterval) keeps its meaning exactly — it
  // stays the floor for every set, hold-safe or not.
  const ruleLiveAttrFinalStatic = attrMappingFragment
    ? attrMappingStatic
    : attrChainFragment
      ? attrChainStatic
      : attrStage1Static;
  const ruleLiveHoldSafe = classifyLiveRuleSetHold(
    classifyLiveRules(ruleLiveRules, {
      names: config.gpgpuAttrNames,
      names2: config.gpgpuAttrNames2,
      groupDefs: ruleLiveGroupDefs,
      densityAvailable: true,
      aggregateBindings,
      aggregatesAvailable: aggregateBindings.length > 0,
      groupSplit: ruleGroupSplit,
    }),
    {
      names: config.gpgpuAttrNames,
      names2: config.gpgpuAttrNames2,
      aggregateBindings,
      dynamicAggregateNames: aggregateBindings
        .filter((binding) => binding.kind === 'centroid')
        .flatMap((binding) => liveAggregateVariableNames([binding])),
      attrSlotStatic: [
        ruleLiveAttrFinalStatic,
        ruleLiveAttrFinalStatic,
        ruleLiveAttrFinalStatic,
        ruleLiveAttrFinalStatic,
      ],
      twoPhase: ruleLiveTwoPhase,
    },
  ).holdSafe;
  // Merged supply (stage 2 texture-unit follow-up): while
  // the plan stands, the REP's targets grow the column strip
  // and every live consumer reads through the one merged
  // texture (lib/gpgpuMergedSupply.ts). The strip height
  // rides the REP signature so a plan change rebuilds the
  // pass; the blit below re-runs whenever the pass or the
  // column supply object changes.
  const mergedPlan = ruleLiveFragment
    ? resolveMergedSupplyPlan(config, texSize)
    : null;
  // FIX-RULELIVE-SIGNATURE-LIFECYCLE: ruleLiveRules is the
  // lifecycle-merged list, so the lifecycle document is an
  // ingredient of every signature keyed on fragments built
  // from that list (this one, auxrep and raw below). A
  // lifecycle-only edit (a daemon threshold, a stage rule)
  // changes the fragment while no other ingredient moves;
  // without the ingredient the passes keep evaluating the
  // pre-edit fragment. Placement follows mergedSignature's
  // convention: right after the predation ingredients.
  const ruleLiveSignature = ruleLiveFragment
    ? `rep|${config.gpgpuParticleRulesLive ?? ''}|${config.gpgpuPredationEnabled ? 1 : 0}|${config.gpgpuPredationOutcome}|${config.gpgpuPredationBirth ? 1 : 0}|${config.gpgpuPredationStrike}|${config.gpgpuPredationStrikeFrames}|${config.gpgpuPredationGraceSeconds}|${config.gpgpuLifecycle ?? ''}|${config.gpgpuGroupsData ?? ''}|${normalizeAttrNames(config.gpgpuAttrNames).join(',')}|${normalizeAttrNames2(config.gpgpuAttrNames2).join(',')}|${ruleLiveInterval}|${texSize}|merged${mergedPlan?.stripRows ?? 0}${ruleLiveTwoPhase ? '|x2' : ''}|agg:${aggregateBindingsSignature}` + (ruleLiveHoldSafe ? '|hold' : '') + (ruleGroupSplit ? '|split' : '')
    : '';
  const respawnRef = useRef<RespawnSignal | null>(null);
  const ruleEvalPassRef = useRef<GpgpuRuleEvalPass | null>(null);
  const ruleEvalSignatureRef = useRef('');
  const ruleEvalTextureRef = useRef<THREE.Texture | null>(null);
  const ruleEvalFrameRef = useRef(0);
  // CGROUP-C4-RULE-HOLD-STATIC gate state: the input stamp
  // each rule gate last evaluated against — the bake and
  // ext-bake texture identities (a rebake mints a fresh
  // DataTexture, so identity IS the bake generation) and the
  // final attribute stage's signature (a stage's output
  // texture keeps its identity across re-evaluations, so
  // the signature stands in for the stage configuration the
  // held evaluation consumed). One stamp per gate: the REP
  // gate (the attribute-write stage rides it, inside the
  // same block) and the fx gate run on independent
  // lifecycles, so each detects an input change against its
  // own last evaluation.
  const ruleHoldStampRef = useRef<{ bake: THREE.Texture | null; ext: THREE.Texture | null; stageSig: string } | null>(null);
  const ruleFxHoldStampRef = useRef<{ bake: THREE.Texture | null; ext: THREE.Texture | null; stageSig: string } | null>(null);
  // Same-system spawn (SPAWN stage 2): the frame drive's
  // state (planner + age baseline + readback scratch + the
  // birth supply textures) and the supply standing for the
  // next step. The state is rebuilt whenever the pool is
  // re-baked (the initial-position texture's identity
  // changes) or the size changes, so a stale age baseline
  // can never free a living slot.
  const spawnKinDriveRef = useRef<{
    texSize: number;
    initPosTex: THREE.Texture | null;
    state: SpawnKinDriveState;
    posData: Float32Array;
    velData: Float32Array;
    posTex: THREE.DataTexture;
    velTex: THREE.DataTexture;
    repBuf: Float32Array;
    posBuf: Float32Array;
    velBuf: Float32Array;
    frame: number;
  } | null>(null);
  const crowdOrcaDriveRef = useRef<{
    texSize: number;
    supplyData: Float32Array;
    supplyTex: THREE.DataTexture;
    posBuf: Float32Array;
    velBuf: Float32Array;
  } | null>(null);
  const crowdOrcaSupplyRef = useRef<{ tex: THREE.DataTexture } | null>(null);
  const spawnKinSupplyRef = useRef<{
    posTex: THREE.DataTexture;
    velTex: THREE.DataTexture;
    posData: Float32Array;
    velData: Float32Array;
  } | null>(null);
  // Ocean live supply (OCEAN stage 2): the held spectrum
  // (rebuilt on a parameter-signature change), the
  // regeneration cadence counter, and the time the held
  // field was supplied at (PERF37: while the time stands
  // still the field cannot change, so a cadence frame at
  // the same time skips the regeneration).
  const oceanSupplyRef = useRef<{
    signature: string;
    spectrum: OceanSpectrum | null;
    scratch: OceanSupplyScratch | null;
    modScratch: OceanModifierScratch | null;
    // U4-6 unit 1: the guide supply's derivative
    // scratch (water velocity / guide pack).
    guideScratch: OceanDerivativeScratch | null;
    frame: number;
    suppliedTime: number | null;
  } | null>(null);
  // WP28 stage 3: the aggregate supply's held values (one
  // Vector4 per binding slot, 16 slots), its bake signature
  // and the readback scratch buffers.
  const aggregateSupplyRef = useRef<{
    signature: string;
    vectors: THREE.Vector4[];
    evalCount: number;
    posRgba: Float32Array | null;
    positions: Float32Array | null;
  }>({
    signature: '',
    vectors: Array.from({ length: 16 }, () => new THREE.Vector4()),
    evalCount: 0,
    posRgba: null,
    positions: null,
  });
  const mergedBlitRef = useRef<{ pass: GpgpuRuleEvalPass; supply: object } | null>(null);

  // Aux-side REP (GS-03 gap 1, stage B): the SAME merged
  // rule list evaluated a second time against the Aux pools
  // (buildAuxRuleEvalFragment — only set-state / set-group
  // act on Aux, and only over the supplies an Aux particle
  // has; see the enumeration in lib/gpgpuParticleRulesLive.ts).
  // The fragment stands only while the stage-B key is on;
  // null (key off, or no Aux-effective live rule) means no
  // pass, no seed write, and the frame is the legacy one.
  // The signature mirrors the REP's own inputs (rule text,
  // predation parameters, groups, attribute names, the eval
  // interval) — the Aux texture size is fixed at 128, so no
  // texSize term. One pass per chain level; the lifecycle is
  // below with the REP's, the evaluations run inside the Aux
  // block after each level's passes.
  const auxRepOptions = {
    names: config.gpgpuAttrNames,
    names2: config.gpgpuAttrNames2,
    groupDefs: ruleLiveGroupDefs,
    groupSplit: ruleGroupSplit,
  };
  const auxRepFragment = auxRulesEnabled(config)
    ? buildAuxRuleEvalFragment(ruleLiveRules, auxRepOptions)
    : null;
  const auxRepMemberFragment = auxRepFragment
    ? buildAuxRuleEvalMemberFragment(ruleLiveRules, auxRepOptions)
    : null;
  // FIX-RULELIVE-SIGNATURE-LIFECYCLE: the Aux fragment is
  // built from the same lifecycle-merged list (its set-state
  // / set-group subset), so the lifecycle document rides
  // this signature too (see ruleLiveSignature above).
  const auxRepSignature = auxRepFragment
    ? `auxrep|${config.gpgpuParticleRulesLive ?? ''}|${config.gpgpuPredationEnabled ? 1 : 0}|${config.gpgpuPredationOutcome}|${config.gpgpuPredationBirth ? 1 : 0}|${config.gpgpuPredationStrike}|${config.gpgpuPredationStrikeFrames}|${config.gpgpuPredationGraceSeconds}|${config.gpgpuLifecycle ?? ''}|${config.gpgpuGroupsData ?? ''}|${normalizeAttrNames(config.gpgpuAttrNames).join(',')}|${normalizeAttrNames2(config.gpgpuAttrNames2).join(',')}|${ruleLiveInterval}${ruleGroupSplit ? '|split' : ''}`
    : '';
  const auxRepPassRef = useRef<GpgpuRuleEvalPass | null>(null);
  const aux2RepPassRef = useRef<GpgpuRuleEvalPass | null>(null);
  const aux3RepPassRef = useRef<GpgpuRuleEvalPass | null>(null);
  const auxRepSignatureRef = useRef('');
  const auxRepFrameRef = useRef(0);
  // The slot supply while a level has no inheritance
  // texture: a 1x1 zero record — the no-inheritance reading
  // (every slot 0), exactly the unit-1 base-value semantics.
  const auxRepZeroTexRef = useRef<THREE.DataTexture | null>(null);
  const auxRepZeroTexture = (): THREE.Texture => {
    if (!auxRepZeroTexRef.current) {
      const tex = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
      tex.needsUpdate = true;
      auxRepZeroTexRef.current = tex;
    }
    return auxRepZeroTexRef.current;
  };

  // Layer 1 WP2 phase B3: the rule attribute-write stage.
  // While at least one live rule carries a set-attr action,
  // a dedicated pass re-evaluates those rules' targets and
  // conditions against the final attribute texture right
  // after the REP and writes the attribute values they
  // dictate (buildRuleAttrWriteFragment — built from the
  // same merged rule list as the REP fragment). Null
  // fragment (no live set-attr rule) means the pass never
  // exists and the consumers keep the stage-chain texture
  // verbatim. The signature is INDEPENDENT of
  // ruleLiveSignature and covers only what the write
  // fragment depends on — the effective rule list's inputs
  // (rule text, predation parameters, groups data), the
  // attribute names and texSize — so a REP-only change
  // (the eval interval, the merged plan) never rebuilds it.
  const ruleAttrWriteFragment = buildRuleAttrWriteFragment(
    ruleLiveRules,
    {
      names: config.gpgpuAttrNames,
      names2: config.gpgpuAttrNames2,
      groupDefs: ruleLiveGroupDefs,
      densityAvailable: true,
      // WP28-S3-S2: the aggregate supply reaches the
      // attribute-write pass on the same terms as the REP
      // (and, since defect F, the fx pass).
      aggregateBindings,
      aggregatesAvailable: aggregateBindings.length > 0,
      groupSplit: ruleGroupSplit,
    },
  );
  // FIX-RULELIVE-SIGNATURE-LIFECYCLE: the attribute-write
  // fragment is built from the same lifecycle-merged list
  // (its set-attr subset), so the lifecycle document rides
  // this signature too (see ruleLiveSignature above).
  const ruleAttrWriteSignature = ruleAttrWriteFragment
    ? `raw|${config.gpgpuParticleRulesLive ?? ''}|${config.gpgpuPredationEnabled ? 1 : 0}|${config.gpgpuPredationOutcome}|${config.gpgpuPredationBirth ? 1 : 0}|${config.gpgpuPredationStrike}|${config.gpgpuPredationStrikeFrames}|${config.gpgpuPredationGraceSeconds}|${config.gpgpuLifecycle ?? ''}|${config.gpgpuGroupsData ?? ''}|${normalizeAttrNames(config.gpgpuAttrNames).join(',')}|${normalizeAttrNames2(config.gpgpuAttrNames2).join(',')}|${texSize}|agg:${aggregateBindingsSignature}` + (ruleGroupSplit ? '|split' : '')
    : '';
  const ruleAttrWritePassRef = useRef<GpgpuAttrDynPass | null>(null);
  const ruleAttrWriteSignatureRef = useRef('');
  const ruleAttrWriteTextureRef = useRef<THREE.Texture | null>(null);

  // Rule velocity-effects stage (action vocabulary
  // expansion, GPU consumption stage): while at least one
  // live rule carries a velocity-effects action (vel-scale
  // / vel-cap / vel-align / pose), a dedicated pass
  // re-derives those rules' targets and conditions and
  // composes the twin's effects aggregate onto one carrier
  // texture for the velocity pass's tail block
  // (lib/gpgpuRuleVelEffects.ts is the single resolution
  // point — the R4 downgrade against the flow variant
  // included). Null fragments (no live fx rule) mean the
  // pass never exists and the velocity material is supplied
  // a null texture with its enable off. The signature is
  // INDEPENDENT of ruleLiveSignature and covers only what
  // the fx fragments depend on, so a REP-only change never
  // rebuilds it. Note the stage is NOT gated on the REP
  // fragment: an fx-only rule list builds no REP fragment
  // (the fx actions are not REP-consumed), yet the effects
  // pass still stands — its `state` conditions then read
  // the empty binding, as the pass's contract records.
  const ruleVelFxFragments = buildRuleVelEffectsFragments(config);
  const ruleVelFxStands = ruleVelEffectsActive(config);
  // FIX-FX-LIFECYCLE-MERGE: the fx fragments are built
  // from the lifecycle-merged list (lib/gpgpuRuleVelEffects.ts
  // resolves resolveLiveRulesWithLifecycle), so the
  // lifecycle document rides this signature too (see
  // ruleLiveSignature above).
  const ruleVelFxSignature = ruleVelFxFragments && ruleVelFxStands
    ? `fxv|${config.gpgpuParticleRulesLive ?? ''}|${config.gpgpuPredationEnabled ? 1 : 0}|${config.gpgpuPredationOutcome}|${config.gpgpuPredationBirth ? 1 : 0}|${config.gpgpuPredationStrike}|${config.gpgpuPredationStrikeFrames}|${config.gpgpuPredationGraceSeconds}|${config.gpgpuLifecycle ?? ''}|${config.gpgpuGroupsData ?? ''}|${normalizeAttrNames(config.gpgpuAttrNames).join(',')}|${normalizeAttrNames2(config.gpgpuAttrNames2).join(',')}|${texSize}|agg:${aggregateBindingsSignature}` + (ruleLiveHoldSafe ? '|hold' : '') + (ruleGroupSplit ? '|split' : '')
    : '';
  const ruleVelFxPassRef = useRef<GpgpuRuleVelEffectsPass | null>(null);
  const ruleVelFxSignatureRef = useRef('');
  const ruleVelFxTextureRef = useRef<THREE.Texture | null>(null);
  const ruleVelFxFrameRef = useRef(0);

  // Contact supply (Grammar 2.0 stage 1, the slice-1B
  // follow-up): the contact pass stands only while the REP
  // fragment actually samples the contact record — the
  // fragment contains the `simHit` local exactly when a live
  // condition reads hit / hits (the same string detection
  // the density supply uses for `simDen`). Its lifecycle is
  // tied to the REP's below; runSimulationPasses drives it
  // (run / suppress) between the velocity and position
  // renders, and the REP binds its latest texture.
  const ruleLiveUsesContact = !!ruleLiveFragment && ruleLiveFragment.includes('simHit');
  // Live fracture consumption (Grammar 2.0 stage 1, fracture
  // follow-up): while a live-classified fracture rule exists,
  // each REP evaluation's aggregate mask is read back and fed
  // to the runtime's fracture gate (lib/gpgpuLiveFracture.ts);
  // an activation re-bakes the morph target with the
  // triggered particles fractured. Without a fracture rule
  // there is no readback and no cost.
  // FIX-RULELIVE-SIGNATURE-LIFECYCLE: the classification
  // runs over ruleLiveRules — the same lifecycle-merged
  // list the REP fragment is built from. It previously ran
  // over the pre-merge user list, so a fracture rule that
  // exists only as a lifecycle stage never started the
  // readback even though the REP set its fracture bit.
  const ruleLiveHasFracture = !!ruleLiveFragment && classifyLiveRules(
    ruleLiveRules,
    {
      names: config.gpgpuAttrNames,
      names2: config.gpgpuAttrNames2,
      groupDefs: ruleLiveGroupDefs,
      densityAvailable: true,
      groupSplit: ruleGroupSplit,
    },
  ).some((c) => c.route === 'live' && c.rule.action.type === 'fracture');
  const ruleFractureReadbackRef = useRef<Float32Array | null>(null);
  // Split reservation kill gate (unit #501): the REP
  // readback buffer, the held confirmation texture and the
  // key of the binding it was built for (see the refresh in
  // the REP evaluation block below).
  const splitKillReadbackRef = useRef<Float32Array | null>(null);
  const splitKillTexRef = useRef<THREE.DataTexture | null>(null);
  const splitKillKeyRef = useRef('');
  const contactSignature = ruleLiveUsesContact ? `contact|${texSize}` : '';
  const contactPassRef = useRef<GpgpuContactPass | null>(null);
  const stickPassRef = useRef<GpgpuStickPass | null>(null);
  const stickSignatureRef = useRef('');
  const contactSignatureRef = useRef('');
  // Predation hold supply (stage 2 B6 follow-up): the
  // fragment contains the `simPredHold` local exactly when a
  // live condition reads predhold. The hold pass's lifecycle
  // is tied to the REP's like the contact pass's, but the
  // wiring drives it itself, on evaluation frames immediately
  // before the REP, so the REP binds the record of the very
  // step it evaluates (no frame of lag).
  const ruleLiveUsesPredHold = !!ruleLiveFragment && ruleLiveFragment.includes('simPredHold');
  const predHoldSignature = ruleLiveUsesPredHold ? `predhold|${texSize}` : '';
  const predHoldPassRef = useRef<GpgpuPredationHoldPass | null>(null);
  const predHoldSignatureRef = useRef('');
  // Activation timestamp for the `predage` supply: the sim
  // time at which the resolved predation rule set last
  // changed (activation, or a predation parameter change —
  // a change re-arms the grace window).
  const predationResolved = resolvePredation(config);
  const predationSignature = predationResolved.enabled
    ? `pred|${predationResolved.outcome}|${predationResolved.birth ? 1 : 0}|${predationResolved.strike}|${predationResolved.strikeFrames}|${predationResolved.graceSeconds}|${predationResolved.speciesCount}|${predationResolved.range}`
    : '';
  const predationSignatureRef = useRef('');
  const predationActivationRef = useRef(0);

  // The mapping fragment is absent here on purpose: its
  // expressions resolve only `x` / `t`, so it can never emit
  // the simDen local. The rule-write fragment can (a set-attr
  // condition or value reading `den`), so it joins the list.
  const attrUsesDen = [attrDynFragment, attrChainFragment, attrFeedbackFragment, simZoneAttrFeedbackFragment, ruleLiveFragment, ruleAttrWriteFragment, ruleVelFxFragments?.fragmentA, ruleVelFxFragments?.fragmentB, ruleVelFxFragments?.fragmentC]
    .some((f) => typeof f === 'string' && f.includes('simDen'));
  const attrDensityPassRef = useRef<GpgpuAttrDensityPass | null>(null);
  const attrDensityTextureRef = useRef<THREE.Texture | null>(null);
  const attrDensityFrameRef = useRef(0);

  // Phase 22 stage 2: Shine density splat state (RT + material
  // + a private scene holding one Points over the shared draw
  // geometry). Allocated lazily, only while a density consumer
  // is active (postShineDensity positive, or the LightVolume
  // density strength — Layer 1 WP7 Phase D); the store is
  // nulled when it turns off.
  const shineDensityRtRef = useRef<THREE.WebGLRenderTarget | null>(null);
  // HOTSPOT-25: held scratch for getDrawingBufferSize (was a new
  // THREE.Vector2 every frame). getDrawingBufferSize writes both
  // components unconditionally, so no stale value can survive.
  const drawSizeScratchRef = useRef(new THREE.Vector2());
  const shineDensityMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const shineDensitySceneRef = useRef<THREE.Scene | null>(null);
  const shineDensityPointsRef = useRef<THREE.Points | null>(null);

  useEffect(() => () => {
    respawnRef.current?.dispose();
    respawnRef.current = null;
    attrDynPassRef.current?.dispose();
    attrDynPassRef.current = null;
    attrFeedbackPassRef.current?.dispose();
    attrFeedbackPassRef.current = null;
    // Speculation monitor hygiene: the monitor is a module
    // singleton, so without this its latch, counters and
    // windows would outlive the mount (the module's own
    // docs assume a fresh mount starts clean).
    resetSpeculationState();
    spinPassRef.current?.dispose();
    spinPassRef.current = null;
    spinTextureRef.current = null;
    orientPassRef.current?.dispose();
    orientPassRef.current = null;
    orientTextureRef.current = null;
    disposeStateCachePlaybackTextures(cachePlaybackTexturesRef.current);
    cachePlaybackTexturesRef.current = null;
    cachePlaybackFrameRef.current = null;
    liquidPassRef.current?.dispose();
    liquidPassRef.current = null;
    liquidTextureRef.current = null;
    attrChainPassRef.current?.dispose();
    attrChainPassRef.current = null;
    attrMappingPassRef.current?.dispose();
    attrMappingPassRef.current = null;
    ruleAttrWritePassRef.current?.dispose();
    ruleAttrWritePassRef.current = null;
    attrDensityPassRef.current?.dispose();
    attrDensityPassRef.current = null;
    ruleEvalPassRef.current?.dispose();
    ruleEvalPassRef.current = null;
    ruleVelFxPassRef.current?.dispose();
    ruleVelFxPassRef.current = null;
    contactPassRef.current?.dispose();
    contactPassRef.current = null;
    stickPassRef.current?.dispose();
    stickPassRef.current = null;
    stickSignatureRef.current = '';
    // U3-1: the reaction pass and the published refusal go with
    // the scene (a remounted scene starts a fresh ledger).
    rigidReactionPassRef.current?.dispose();
    rigidReactionPassRef.current = null;
    setRigidFreeReactionRefusal(null);
    predHoldPassRef.current?.dispose();
    predHoldPassRef.current = null;
    setParticleDensitySource(null);
    shineDensityRtRef.current?.dispose();
    shineDensityRtRef.current = null;
    shineDensityMatRef.current?.dispose();
    shineDensityMatRef.current = null;
  }, []);

  const runtime = useGpgpuRuntime({
    gl,
    texSize,
    config,
    // Initial-state posture seeding (bake A-2 premise fix):
    // the runtime's applier reaches the Orient pass through
    // this getter (the ref itself is declared above).
    getOrientPass: () => orientPassRef.current,
    // Canvas-remount recovery (FIX-GS16-RECOVERY-U2-REBUILD):
    // the runtime notes seed / applier / context events to
    // the recovery layer only for the main scene.
    stateCacheFrameProviderEnabled,
  });
  const {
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
  } = runtime;

  // The bridge is registered once. Resolve the current runtime and targets
  // only after a successful particle + solver restore, including re-apply.
  resetCheckpointLiveState.current = (time) => {
    for (const ref of [
      ruleEvalPassRef, auxRepPassRef, aux2RepPassRef, aux3RepPassRef,
      ruleVelFxPassRef, ruleAttrWritePassRef, contactPassRef, predHoldPassRef,
      attrDynPassRef, attrFeedbackPassRef, attrMappingPassRef, attrChainPassRef,
      attrDensityPassRef, respawnRef, stickPassRef,
    ]) {
      ref.current?.dispose();
      ref.current = null;
    }
    for (const ref of [
      ruleEvalSignatureRef, auxRepSignatureRef, ruleVelFxSignatureRef, ruleAttrWriteSignatureRef,
      contactSignatureRef, predHoldSignatureRef, predationSignatureRef, stickSignatureRef,
      attrDynSignatureRef, attrFeedbackSignatureRef, attrMappingSignatureRef, attrChainSignatureRef,
      splitKillKeyRef,
    ]) ref.current = '';
    for (const ref of [
      ruleEvalFrameRef, auxRepFrameRef, ruleVelFxFrameRef, attrDensityFrameRef,
      attrDynFrameRef, attrFeedbackFrameRef, attrMappingFrameRef, attrChainFrameRef,
      attrStage1SeqRef, attrChainSeqRef,
    ]) ref.current = 0;
    for (const ref of [
      ruleEvalTextureRef, ruleVelFxTextureRef, ruleAttrWriteTextureRef, attrDensityTextureRef,
      attrDynTextureRef, attrFeedbackTextureRef, attrMappingTextureRef, attrChainTextureRef,
      ruleHoldStampRef, ruleFxHoldStampRef, mergedBlitRef,
      specPendingFeedbackRef, specPendingDynRef, specPrevRecordRef,
      ruleFractureReadbackRef, splitKillReadbackRef, spawnKinSupplyRef,
    ]) ref.current = null;
    resetSpeculationState();
    attrDynHoldRef.current = { bake: null, src2: null };
    attrChainHoldRef.current = { seq: -1, input: null, src2: null };
    attrMappingHoldRef.current = { seq: -1, input: null, src2: null };
    predationActivationRef.current = time;
    // A saved run has no restarted spawn epoch or envelope accumulator.
    // The next gate uses the restored clock and a fresh config snapshot.
    spawnEpochStartRef.current = 0;
    spawnEpochInitRef.current = false;
    spawnEpochSnapshotRef.current = null;
    spawnEnvClockRef.current = 0;
    const aggregate = aggregateSupplyRef.current;
    aggregate.signature = '';
    aggregate.evalCount = 0;
    aggregate.positions = aggregate.posRgba = null;
    aggregate.vectors.forEach(v => v.set(0, 0, 0, 1));
    spawnKinDriveRef.current?.posTex.dispose();
    spawnKinDriveRef.current?.velTex.dispose();
    spawnKinDriveRef.current = null;
    splitKillTexRef.current?.dispose();
    splitKillTexRef.current = null;
    runtime.resetLiveFracture();
    clearLiveTargets(gl, [
      auxLineageRtRef.current, aux2LineageRtRef.current, aux3LineageRtRef.current,
      auxInheritRtRef.current, aux2InheritRtRef.current, aux3InheritRtRef.current,
    ]);
  };

  // RULE-BIND-WIRE: maintain the bind generation input —
  // the initial positions plus the pristine bake's group
  // membership (the aggregate supply's route). Recomputed
  // only when the textures or the group text change; the
  // supply block above picks it up through the signature
  // on a following render.
  {
    const bindDefsNow = parseBindConstraints(config.gpgpuBindConstraints).defs;
    const initTexNow = initPosTexRef.current;
    const bakeTexNow = attrTexRef.current;
    if (bindDefsNow.length > 0 && initTexNow && bakeTexNow) {
      const identity = xpbdBindGenerationIdentity(initTexNow.uuid, bakeTexNow.uuid, config.gpgpuGroupsData ?? '');
      if (xpbdBindInputRef.current?.identity !== identity) {
        const bakeData = bakeTexNow.image.data as Float32Array;
        const groupDefs = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
        const membersByGroup = new Map<string, readonly number[]>();
        const seenGroups = new Set<string>();
        for (const def of bindDefsNow) {
          if (seenGroups.has(def.groupId)) continue;
          seenGroups.add(def.groupId);
          const membership = evaluateGpgpuGroup(groupDefs, def.groupId, bakeData, texSize * texSize);
          if (!membership) continue;
          const members: number[] = [];
          for (let i = 0; i < membership.length; i += 1) {
            if (membership[i]) members.push(i);
          }
          membersByGroup.set(def.groupId, members);
        }
        xpbdBindInputRef.current = {
          identity,
          input: {
            positions: initTexNow.image.data as Float32Array,
            membersByGroup,
          },
        };
      }
    } else if (xpbdBindInputRef.current) {
      xpbdBindInputRef.current = null;
    }
  }

  // FLIP (Phase AT): the P2G splat points — one vertex per
  // particle texel; the position attribute carries the texel uv
  // the splat vertex shader fetches position / velocity with.
  const flipPoints = useMemo(() => {
    const count = texSize * texSize;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = ((i % texSize) + 0.5) / texSize;
      positions[i * 3 + 1] = (Math.floor(i / texSize) + 0.5) / texSize;
      positions[i * 3 + 2] = 0;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const points = new THREE.Points(geo, flipSplatMat);
    points.frustumCulled = false;
    return points;
  }, [texSize, flipSplatMat]);

  // FLIP 3D (Phase 19 stage 2): the same texel-vertex points
  // carrying the 3D splat material (the runner adds them to the
  // sim scene for the 8 trilinear deposit draws).
  const flip3dPoints = useMemo(() => {
    const count = texSize * texSize;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = ((i % texSize) + 0.5) / texSize;
      positions[i * 3 + 1] = (Math.floor(i / texSize) + 0.5) / texSize;
      positions[i * 3 + 2] = 0;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const points = new THREE.Points(geo, flip3dSplatMat);
    points.frustumCulled = false;
    return points;
  }, [texSize, flip3dSplatMat]);
  useEffect(() => {
    registerGpuState('flip3d:splatPoints', 'static-input', geometryBytes(flip3dPoints.geometry));
    return () => unregisterGpuState('flip3d:splatPoints');
  }, [flip3dPoints]);

  useFrame(({ gl: glCtx, camera }, delta) => {
    // U4-1c context recovery (#530): while the canvas'
    // context is lost the sim does not step and no pass
    // runs against the dead context — the sim clock, the
    // readbacks and the frame notes all hold still until
    // the restored handler rebuilds (the recovery layer
    // reads the stall itself from the missing frame
    // notes). The check is the context's own report, so
    // the live path pays one call and changes nothing
    // while the context stands.
    if (glCtx.getContext().isContextLost()) return;
    // GPUTIMER-02: frame head for the WebGL2 span timer — binds
    // the timer to this canvas' context and collects the spans
    // that landed since the last frame. A no-op (no GL calls at
    // all) while the diag span timing is unarmed.
    beginWebGL2SpanFrame(glCtx.getContext() as WebGL2RenderingContext);
    if (!isPlaying || !rtRef.current || !simMeshRef.current) return;

    // Phase X1: while a deterministic job is active the manager feeds
    // a step index before every legitimate advance; a null feed means
    // this call is a stray live frame of the freshly remounted system
    // during job setup, whose (clamped) step would shift the whole
    // export by one step. Skip it - the job's own advances follow.
    if (isDeterministicJobActive() && getDeterministicRotationFrame() === null) return;

    // CAND43-PREMISE-ACCOUNTING (M2): this frame consumes the
    // pointer state the listeners accumulated; stamp every
    // pending arrival with its arrival -> consumption delay.
    // No-op unless the diag sampler is armed.
    consumePointerArrivals(performance.now());

    // CAND43-SPEC-CORE: frame-start stamp for the premise
    // monitor's busy estimate (read at the frame tail). Taken
    // only while the opt-in key is on.
    const specFrameStartMs = config.gpgpuSpeculativeSimEnabled ? performance.now() : 0;

    // Global time scale (B3): scales the sim step (and the accumulated
    // sim clock) in realtime playback; the deterministic renderer locks
    // the scale to 1, so exports keep their fixed-timestep envelope.
    // The scaled step is clamped to the same ±0.05s the raw step used,
    // so a large positive scale cannot destabilise the integrators.
    const rawDt = Math.min(delta, 0.05);
    const dt = Math.max(-0.05, Math.min(0.05, scaleFrameDelta(rawDt, config)));
    timeRef.current += dt;
    // TIME-CONSUMPTION (the stage after F1 PARAM-KEYFRAME):
    // the physics-side consumption of the parameter keyframe
    // tracks. The draw sync (syncVisualUniforms below)
    // already resolves the tracked parameters for the
    // visual reads; this is the same resolution taken once
    // per frame at the frame's sim time, and the
    // loop-internal physics consumers below — the
    // simulation pass bundles, the rigid step, the field
    // supplies and their bindings — read simConfig instead
    // of the authored config. With no tracks authored,
    // resolveParamCurves returns the SAME config object, so
    // untracked scenes stay bit-identical. Change detection
    // (spawn epoch, morph kick, pass signatures), enable
    // gates and the draw-side reads keep the authored
    // config.
    const simConfig = resolveParamCurves(config, timeRef.current).config;
    if (config.autoLod) lodSystem.update(dt);

    const pingPongTargets = resolvePingPongTargets(rtRef.current, pingIsA.current);
    const { isA, posIn, velIn } = pingPongTargets;
    // posOut/velOut are `let` for the GS-06 reseeding
    // write-back: on a firing frame the reseated state lands
    // in the posIn/velIn targets, which then ARE the frame-end
    // state (and the frame-end ping-pong flip is skipped).
    let posOut = pingPongTargets.posOut;
    let velOut = pingPongTargets.velOut;
    let flipReseeded = false;
    const blast = resolveGpgpuAudioBlast(simConfig, audioRef.current);
    // Golden Showcase GS-01, candidate E (isolated tree):
    // the tangential carrier of the same blast — exactly 0
    // while the opt-in gain key gpgpuAudioSwirl is 0.
    const swirl = resolveGpgpuAudioSwirl(simConfig, blast);

    updateMouseWorldPosition({
      mouseNDC: mouseNDC.current,
      camera,
      mouseWorld: mouseWorldRef.current,
      tempVec: tempMouseVec.current,
      tempDir: tempMouseDir.current,
    });

    // Multi-touch (Phase AO): world positions for every tracked
    // pointer, computed with the same unproject law as the
    // primary. Only resolved while the key is on — off, the
    // passes receive no set and uMouseCount stays 0.
    const trackedPointers = config.gpgpuMouseMultiTouch ? pointerList(pointerMapRef.current) : [];
    if (config.gpgpuMouseMultiTouch) {
      const worlds = mouseWorldMultiRef.current;
      for (let i = 0; i < trackedPointers.length && i < worlds.length; i++) {
        tempMouseVec.current.set(trackedPointers[i].x, trackedPointers[i].y, 0.5).unproject(camera);
        tempMouseDir.current.copy(tempMouseVec.current).sub(camera.position).normalize();
        worlds[i].copy(camera.position).addScaledVector(tempMouseDir.current, camera.position.length());
      }
    }
    const mouseWorldMulti = config.gpgpuMouseMultiTouch ? mouseWorldMultiRef.current : undefined;
    const mouseMultiCount = trackedPointers.length;

    blitPreviousPositionPass({
      config,
      prevPosRT: prevPosRTRef.current,
      blitMat,
      simMesh: simMeshRef.current,
      gl: glCtx,
      simScene,
      simCamera,
      posTexture: posIn.texture,
    });

    // Fluid field (Phase 25): on the WebGPU route the field is
    // advected by FLUID_WGSL inside stepWebGPUCompute instead, so
    // the WebGL FBO pass must not also run. Routing is formally
    // resolved later in this frame; this provisional resolution
    // uses the same inputs (replica stacks mask WebGPU out) and
    // therefore agrees with it.
    const replicaStacksEarly = replicaStacksRef.current;
    const stacksActiveEarly = !!replicaStacksEarly && replicaStacksEarly.length > 0;
    const fluidFrameUseWebGPU = resolveGpgpuFrameRouting({
      config,
      webgpuState: stacksActiveEarly ? null : webgpuStateRef.current,
      webgpuPosTexture: stacksActiveEarly ? null : webgpuPosTexRef.current,
      fallbackPosTexture: posOut.texture,
      posReadbackRef,
    }).useWebGPU;
    if (!fluidFrameUseWebGPU) {
      beginWebGL2Span('webgl2.fluid-flip');
      runFluidAdvectionPass({
      config: simConfig,
      fluidRTA: fluidRTARef.current,
      fluidRTB: fluidRTBRef.current,
      fluidPingIsA,
      fluidAdvectMat,
      velSimMat,
      simMesh: simMeshRef.current,
      gl: glCtx,
      simScene,
      simCamera,
      dt,
      time: timeRef.current,
      flipTransferRT: flipTransferRTRef.current,
      flipPressureRT: flipPressureRTRef.current,
      flipSplatMat,
      flipCompositeMat,
      flipJacobiMat,
      flipSubtractMat,
      flipClearMat,
      flipPoints,
      flipPosTex: posIn.texture,
      flipVelTex: velIn.texture,
      flipVorticityCurlMat,
      flipVorticityForceMat,
      fluidFinalTargetRef,
    });
      endWebGL2Span();
    }

    // OBJ normal kick placement detection (Phase O): a new morph
    // normal texture (re-bake) or a changed normal-speed key marks
    // a (re)placement — the kick envelope restarts from this frame.
    // The FIRST placement after a (re)mount keeps kickStart = 0:
    // the sim clock restarts at mount too, and deterministic
    // renders remount the scene, so frame-timing jitter in this
    // detection can never leak into an export.
    if (
      morphNormalTexRef.current !== morphKickTexRef.current ||
      config.gpgpuMorphObjNormalSpeed !== morphKickSpeedRef.current
    ) {
      morphKickTexRef.current = morphNormalTexRef.current;
      morphKickSpeedRef.current = config.gpgpuMorphObjNormalSpeed;
      if (morphKickInitRef.current) morphKickStartRef.current = timeRef.current;
      morphKickInitRef.current = true;
    }

    // Spawn epoch (Phase AB): restart the release clock whenever
    // the gate's inputs change (same placement discipline as the
    // morph kick above).
    const spawnCurve = config.gpgpuSpawnEnvelopeCurve ?? [];
    const spawnSnap = spawnEpochSnapshotRef.current;
    let spawnEpochChanged = spawnSnap === null || spawnSnap.curve.length !== spawnCurve.length
      || !spawnFieldEq(config.gpgpuSpawnBurst, spawnSnap.burst)
      || !spawnFieldEq(config.gpgpuSpawnRate, spawnSnap.rate)
      || !spawnFieldEq(config.gpgpuSpawnPulseInterval, spawnSnap.pulseInterval)
      || !spawnFieldEq(config.gpgpuSpawnPulseDuty, spawnSnap.pulseDuty)
      || !spawnFieldEq(config.gpgpuSpawnPulseCycles, spawnSnap.pulseCycles)
      || !spawnFieldEq(config.gpgpuSpawnPulseProbability, spawnSnap.pulseProbability)
      || !spawnFieldEq(config.gpgpuSpawnOrderMode, spawnSnap.orderMode)
      || !spawnFieldEq(config.gpgpuSpawnEventEnabled, spawnSnap.eventEnabled)
      || !spawnFieldEq(config.gpgpuSpawnEventTime, spawnSnap.eventTime)
      || !spawnFieldEq(config.gpgpuCount, spawnSnap.count)
      || !spawnFieldEq(config.gpgpuSeed, spawnSnap.seed)
      || !spawnFieldEq(config.gpgpuSpawnRateAbsolute, spawnSnap.rateAbsolute)
      || !spawnFieldEq(config.gpgpuSpawnEnvelopeEnabled, spawnSnap.envelopeEnabled)
      || !spawnFieldEq(config.gpgpuSpawnEnvelopeStart, spawnSnap.envelopeStart)
      || !spawnFieldEq(config.gpgpuSpawnEnvelopeStop, spawnSnap.envelopeStop);
    if (!spawnEpochChanged && spawnSnap) {
      for (let i = 0; i < spawnCurve.length; i++) {
        if (!spawnFieldEq(spawnCurve[i], spawnSnap.curve[i])) { spawnEpochChanged = true; break; }
      }
    }
    if (spawnEpochChanged) {
      spawnEpochSnapshotRef.current = {
        burst: config.gpgpuSpawnBurst, rate: config.gpgpuSpawnRate,
        pulseInterval: config.gpgpuSpawnPulseInterval, pulseDuty: config.gpgpuSpawnPulseDuty,
        pulseCycles: config.gpgpuSpawnPulseCycles, pulseProbability: config.gpgpuSpawnPulseProbability,
        orderMode: config.gpgpuSpawnOrderMode, eventEnabled: config.gpgpuSpawnEventEnabled,
        eventTime: config.gpgpuSpawnEventTime, count: config.gpgpuCount, seed: config.gpgpuSeed,
        rateAbsolute: config.gpgpuSpawnRateAbsolute, envelopeEnabled: config.gpgpuSpawnEnvelopeEnabled,
        envelopeStart: config.gpgpuSpawnEnvelopeStart, envelopeStop: config.gpgpuSpawnEnvelopeStop,
        curve: spawnCurve.slice(),
      };
      if (spawnEpochInitRef.current) spawnEpochStartRef.current = timeRef.current;
      spawnEpochInitRef.current = true;
      spawnEnvClockRef.current = 0;
    }
    const spawnTime = timeRef.current - spawnEpochStartRef.current;
    // Spawn envelope clock (stage 2, E2): while the envelope
    // is enabled, the release clock the allocator variant's
    // thresholds run on advances at the envelope's value
    // (advanceSpawnEnvelopeClock — the accumulated integral,
    // like the pulse grammar's live time). Disabled, the
    // clock values passed to the passes are the plain spawn
    // time and its previous frame, exactly as before.
    const spawnEnvelope = resolveSpawnEnvelope(config);
    let spawnClockTime = spawnTime;
    let spawnClockPrev = spawnTime - rawDt;
    if (spawnEnvelope.enabled) {
      const before = spawnEnvClockRef.current;
      spawnEnvClockRef.current = advanceSpawnEnvelopeClock(before, spawnTime, rawDt, spawnEnvelope);
      spawnClockTime = spawnEnvClockRef.current;
      spawnClockPrev = before;
    }
    // Mask kill (Phase AB): the Phase X mask image texture, the
    // same one the draw clip samples; null unless ready. Phase AE:
    // a terrain-derived sentinel source resolves to the live
    // derived bake through the same single resolution point.
    // Emission mask (stage 2, E3): the same texture also feeds
    // the emission gate, so it resolves while either consumer
    // is on (the passes gate each consumer on its own key).
    const killMaskState = (config.gpgpuKillMask || emissionMaskVariantActive(config)) && config.gpgpuMaskSource
      ? resolveMapSourceTexture(config.gpgpuMaskSource, config)
      : null;
    const killMaskTex = killMaskState && killMaskState.ready ? killMaskState.texture : null;

    // Replica independent sim (Phase W2): while the stacks are
    // allocated, the simulation runs on the WebGL stack path —
    // the routing is resolved with the WebGPU backend masked out
    // so every downstream consumer (aux, sort, trails, readback,
    // draw) sees the merged WebGL layout exactly as in the
    // shared path.
    const replicaStacks = replicaStacksRef.current;
    const stacksActive = !!replicaStacks && replicaStacks.length > 0;
    const routing = resolveGpgpuFrameRouting({
      config,
      webgpuState: stacksActive ? null : webgpuStateRef.current,
      webgpuPosTexture: stacksActive ? null : webgpuPosTexRef.current,
      fallbackPosTexture: posOut.texture,
      posReadbackRef,
    });
    routingSnapshotRef.current = createGpgpuFrameDiagnosticSnapshot(routing);

    // U3-1 (rigid ⇄ free two-way), D-6 / D-9 / U-4: resolve the
    // reaction against THIS frame's route. Not active → no
    // capture, no aggregate, no readback, externalImpulse absent
    // (the legacy path verbatim); pending records expire with the
    // reason (a refused route / a key off / the solver released),
    // counted, never dropped silently. The refusal is published
    // for the panel (U-5). Active → the pass stands for this pool
    // width (rebuilt on a texSize change, like the N-Body pass).
    {
      const reactionLedger = rigidReactionLedgerRef.current as ReactionLedger;
      const reactionKeys = resolveRigid(simConfig);
      const reactionSolverBound = !!rigidSolverRef.current && !!rigidBodyTexRef.current
        && !!rigidCellTexRef.current && !!rigidBodyDataRef.current;
      const reactionState = resolveRigidFreeReaction(reactionKeys, {
        useWebGPU: routing.useWebGPU,
        stacksActive,
        solverBound: reactionSolverBound,
      });
      rigidReactionStateRef.current = reactionState;
      setRigidFreeReactionRefusal(reactionState.refused);
      if (!reactionState.active) {
        if (reactionLedger.pending.length > 0) {
          const keysOn = reactionKeys.active && reactionKeys.freeEnabled && reactionKeys.freeReaction;
          const reason: ReactionExpireReason = reactionState.refused ?? (keysOn ? 'solver' : 'key-off');
          expireReactionLedger(reactionLedger, reason);
        }
        if (rigidReactionPassRef.current) {
          rigidReactionPassRef.current.dispose();
          rigidReactionPassRef.current = null;
        }
      } else if (!rigidReactionPassRef.current || rigidReactionPassRef.current.texSize !== texSize) {
        rigidReactionPassRef.current?.dispose();
        rigidReactionPassRef.current = new GpgpuRigidReactionPass(texSize);
      }
      const reactionDiag = rigidReactionDiagRef.current;
      reactionDiag.frame += 1;
      rigidReactionProfiler.enabled = reactionDiag.profileFramesLeft > 0 && reactionDiag.profileMode === 'fenced';
      rigidReactionProfiler.last = {};
    }

    // Phase BO: run the stage-2 attribute pass here — after the
    // deterministic guard, before every consumer. On frame
    // counter multiples of the interval the expressions are
    // re-evaluated against the bake with t = the sim clock;
    // between runs the held output is reused. With no fragment
    // (disabled, or nothing compilable) the pass is disposed
    // and the consumers below receive the bake texture verbatim.
    // Phase BV: while the feedback fragment exists, the
    // feedback pass runs INSTEAD (the BO fragment is suppressed
    // above, so its branch below only disposes the dyn pass).
    // The cadence is shared with BO: on frame counter multiples
    // of the interval the state advances by one evaluation —
    // the state is a function of the evaluation count, not of
    // the frame count (brief J3). A bake texture change resets
    // the state inside the pass (p restarts from the bake).
    // Phase 18 stage 1: the extra bindings every attribute
    // pass may sample — the ext bake texture and the sim state
    // for the vel / age / rad variables. The sim textures are
    // the ping-pong READ side, i.e. the state as of the end of
    // the previous frame (the passes run before this frame's
    // sim passes); on the first frame they hold the seeded
    // initial data, which is exactly the bake-time fallback.
    // On the WebGPU route these WebGL targets are not advanced
    // by the sim, so the variables keep reading the initial
    // state there — the capability registry declares the
    // sim-side gap (attr-sim-vars) instead of hiding it.
    // Phase 22 stage 1: render the density supply on the
    // shared interval cadence, from the same position snapshot
    // the sim variables read, BEFORE the attribute passes run.
    if (attrUsesDen) {
      if (!attrDensityPassRef.current) {
        attrDensityPassRef.current = new GpgpuAttrDensityPass(texSize);
        attrDensityTextureRef.current = null;
        attrDensityFrameRef.current = 0;
      }
      if (attrDensityFrameRef.current % attrDynInterval === 0) {
        attrDensityTextureRef.current = attrDensityPassRef.current.run(
          glCtx, posIn.texture, simConfig.gpgpuSphRadius, simConfig.gpgpuSphRestDensity,
        );
      }
      attrDensityFrameRef.current += 1;
    } else if (attrDensityPassRef.current) {
      attrDensityPassRef.current.dispose();
      attrDensityPassRef.current = null;
      attrDensityTextureRef.current = null;
      attrDensityFrameRef.current = 0;
    }
    const attrPassExtra = {
      src2Tex: attrTex2Ref.current,
      posTex: posIn.texture,
      velTex: velIn.texture,
      ageDenom: Math.max(simConfig.gpgpuAgeMax, 0.001),
      radiusDenom: Math.max(simConfig.gpgpuBounceRadius, 0.001),
      denTex: attrDensityTextureRef.current,
    };
    let attrDynTexture: THREE.Texture | null = null;
    // Simulation Zone (batch3 u8): evaluate backend support
    // against the resolved execution engine so WGSL never
    // applies sim-zone feedback (even partially) and WebGL
    // runs it through the existing Phase BV feedback pass.
    const simZoneSupport = evaluateSimZoneBackendSupport(
      simZoneGraph,
      routing.execution.resolvedEngine,
    );
    const activeAttrFeedbackFragment = (simZoneSupport.applySimZones && simZoneAttrFeedbackFragment)
      ? simZoneAttrFeedbackFragment
      : attrFeedbackFragment;
    const activeAttrFeedbackSignature = (simZoneSupport.applySimZones && simZoneAttrFeedbackFragment)
      ? simZoneAttrFeedbackSignature
      : attrFeedbackSignature;
    const simZoneOnlyFeedback = !attrFeedbackFragment
      && simZoneSupport.applySimZones
      && Boolean(simZoneAttrFeedbackFragment);
    if (activeAttrFeedbackFragment) {
      if (attrFeedbackSignatureRef.current !== activeAttrFeedbackSignature || !attrFeedbackPassRef.current) {
        attrFeedbackSignatureRef.current = activeAttrFeedbackSignature;
        attrFeedbackPassRef.current?.dispose();
        attrFeedbackPassRef.current = new GpgpuAttrFeedbackPass(texSize, activeAttrFeedbackFragment);
        attrFeedbackTextureRef.current = null;
        attrFeedbackFrameRef.current = 0;
      }
      const attrFeedbackPass = attrFeedbackPassRef.current;
      const bakeAttrTex = attrTexRef.current;
      if (attrFeedbackPass && bakeAttrTex) {
        if (attrFeedbackFrameRef.current % attrDynInterval === 0) {
          // CAND43-SPEC-CORE: collate the pending speculation
          // against this evaluation's actual inputs (on the
          // fragment's projection). A hit promotes the shadow
          // pair and skips the run; a miss falls through to
          // the normal run below. Inert while the key is off
          // (no pending is ever issued then).
          let specPromoted = false;
          const specPending = specPendingFeedbackRef.current;
          if (specPending) {
            specPendingFeedbackRef.current = null;
            if (specPending.pass === attrFeedbackPass) {
              const actual: SpecInputRecord = {
                dt,
                t: timeRef.current,
                bake: bakeAttrTex,
                src2: attrPassExtra.src2Tex ?? null,
                posTex: attrPassExtra.posTex ?? null,
                velTex: attrPassExtra.velTex ?? null,
                ageDenom: attrPassExtra.ageDenom ?? 0,
                radiusDenom: attrPassExtra.radiusDenom ?? 0,
              };
              const collation = collateSpeculation(specPending.record, actual, specPending.readSet);
              const monitor = getSpecPremiseMonitor();
              monitor.observeOutcome(collation.hit, performance.now());
              if (collation.hit) {
                attrFeedbackTextureRef.current = attrFeedbackPass.promoteSpeculative();
                monitor.notePromotion();
                specPromoted = true;
              } else {
                attrFeedbackPass.discardSpeculative();
              }
            } else {
              getSpecPremiseMonitor().observeDiscard();
            }
          }
          if (!specPromoted) {
            attrFeedbackTextureRef.current = attrFeedbackPass.run(glCtx, bakeAttrTex, timeRef.current, attrPassExtra);
          }
          // The feedback stage is never static-held, but its
          // evaluations still rewrite the stage-1 output the
          // downstream stages read — count them in the
          // stage-1 run sequence like the dyn stage's.
          attrStage1SeqRef.current += 1;
        }
        attrDynTexture = attrFeedbackTextureRef.current;
      }
      attrFeedbackFrameRef.current += 1;
    } else if (attrFeedbackPassRef.current) {
      attrFeedbackPassRef.current.dispose();
      attrFeedbackPassRef.current = null;
      attrFeedbackTextureRef.current = null;
      attrFeedbackSignatureRef.current = '';
      attrFeedbackFrameRef.current = 0;
    }
    if (attrDynFragment && !activeAttrFeedbackFragment) {
      if (attrDynSignatureRef.current !== attrDynSignature || !attrDynPassRef.current) {
        attrDynSignatureRef.current = attrDynSignature;
        attrDynPassRef.current?.dispose();
        attrDynPassRef.current = new GpgpuAttrDynPass(texSize, attrDynFragment);
        attrDynPassRef.current.registerAccounting('dyn');
        attrDynTextureRef.current = null;
        attrDynFrameRef.current = 0;
      }
      const attrDynPass = attrDynPassRef.current;
      const bakeAttrTex = attrTexRef.current;
      if (attrDynPass && bakeAttrTex) {
        // CGROUP-C3-ATTRDYN-STATIC-HOLD: a static set runs
        // only on its first frame or when a bake texture it
        // consumes was re-minted (identity = bake
        // generation); a dynamic set keeps the cadence.
        const dynInputChanged = attrDynHoldRef.current.bake !== bakeAttrTex
          || attrDynHoldRef.current.src2 !== attrPassExtra.src2Tex;
        if (attrPassShouldRun({
          frame: attrDynFrameRef.current,
          interval: attrDynInterval,
          staticHold: attrDynStatic,
          hasOutput: attrDynTextureRef.current !== null,
          inputChanged: dynInputChanged,
        })) {
          // CAND43-SPEC-CORE: collation, as in the feedback
          // branch. A hit promotes the shadow target and
          // updates the hold bookkeeping exactly as a run
          // would; a miss falls through to the normal run.
          let specPromoted = false;
          const specPending = specPendingDynRef.current;
          if (specPending) {
            specPendingDynRef.current = null;
            if (specPending.pass === attrDynPass) {
              const actual: SpecInputRecord = {
                dt,
                t: timeRef.current,
                bake: bakeAttrTex,
                src2: attrPassExtra.src2Tex ?? null,
                posTex: attrPassExtra.posTex ?? null,
                velTex: attrPassExtra.velTex ?? null,
                ageDenom: attrPassExtra.ageDenom ?? 0,
                radiusDenom: attrPassExtra.radiusDenom ?? 0,
              };
              const collation = collateSpeculation(specPending.record, actual, specPending.readSet);
              const monitor = getSpecPremiseMonitor();
              monitor.observeOutcome(collation.hit, performance.now());
              if (collation.hit) {
                attrDynTextureRef.current = attrDynPass.promoteSpeculative();
                monitor.notePromotion();
                specPromoted = true;
              } else {
                attrDynPass.discardSpeculative();
              }
            } else {
              getSpecPremiseMonitor().observeDiscard();
            }
          }
          if (!specPromoted) {
            attrDynTextureRef.current = attrDynPass.run(glCtx, bakeAttrTex, timeRef.current, attrPassExtra);
          }
          attrDynHoldRef.current = { bake: bakeAttrTex, src2: attrPassExtra.src2Tex };
          attrStage1SeqRef.current += 1;
        } else if (specPendingDynRef.current) {
          // The step is held this frame, so the pending
          // speculation's target frame has passed.
          specPendingDynRef.current.pass.discardSpeculative();
          specPendingDynRef.current = null;
          getSpecPremiseMonitor().observeDiscard();
        }
        attrDynTexture = attrDynTextureRef.current;
      }
      attrDynFrameRef.current += 1;
    } else if (attrDynPassRef.current) {
      attrDynPassRef.current.dispose();
      attrDynPassRef.current = null;
      attrDynTextureRef.current = null;
      attrDynSignatureRef.current = '';
      attrDynFrameRef.current = 0;
    }
    // Phase 18 stage 1: the chain stage runs after the stage-1
    // passes, on the same interval cadence, with the stage-1
    // output (feedback / dyn texture when present, else the
    // bake) as its input. Its output is the texture every
    // consumer below reads. With no chain fragment the pass is
    // disposed and the stage-1 texture flows verbatim.
    let attrChainTexture: THREE.Texture | null = null;
    if (attrChainFragment) {
      if (attrChainSignatureRef.current !== attrChainSignature || !attrChainPassRef.current) {
        attrChainSignatureRef.current = attrChainSignature;
        attrChainPassRef.current?.dispose();
        attrChainPassRef.current = new GpgpuAttrDynPass(texSize, attrChainFragment);
        attrChainPassRef.current.registerAccounting('chain');
        attrChainTextureRef.current = null;
        attrChainFrameRef.current = 0;
      }
      const attrChainPass = attrChainPassRef.current;
      const stage1AttrTex = attrDynTexture ?? attrTexRef.current;
      if (attrChainPass && stage1AttrTex) {
        // CGROUP-C3-ATTRDYN-STATIC-HOLD: the input-changed
        // fold for a downstream stage — the input texture's
        // identity (covers a stage-1 rebuild and, while no
        // stage-1 pass stands, the bake itself), the ext
        // bake's identity, and the stage-1 run sequence (the
        // stage-1 stage re-evaluated since this stage last
        // ran; its output texture keeps its identity).
        const chainInputChanged = attrChainHoldRef.current.seq !== attrStage1SeqRef.current
          || attrChainHoldRef.current.input !== stage1AttrTex
          || attrChainHoldRef.current.src2 !== attrPassExtra.src2Tex;
        if (attrPassShouldRun({
          frame: attrChainFrameRef.current,
          interval: attrDynInterval,
          staticHold: attrChainStatic,
          hasOutput: attrChainTextureRef.current !== null,
          inputChanged: chainInputChanged,
        })) {
          attrChainTextureRef.current = attrChainPass.run(glCtx, stage1AttrTex, timeRef.current, attrPassExtra);
          attrChainHoldRef.current = { seq: attrStage1SeqRef.current, input: stage1AttrTex, src2: attrPassExtra.src2Tex };
          attrChainSeqRef.current += 1;
        }
        attrChainTexture = attrChainTextureRef.current;
      }
      attrChainFrameRef.current += 1;
    } else if (attrChainPassRef.current) {
      attrChainPassRef.current.dispose();
      attrChainPassRef.current = null;
      attrChainTextureRef.current = null;
      attrChainSignatureRef.current = '';
      attrChainFrameRef.current = 0;
    }
    // Layer 1 WP2 phase B3: the mapping stage runs after the
    // chain stage, on the same interval cadence, with the
    // chain output (else the stage-1 texture, else the bake)
    // as its input. Its output completes the attribute stage
    // chain every consumer below reads. With no mapping
    // fragment the pass is disposed and the chain texture
    // flows verbatim.
    let attrMappingTexture: THREE.Texture | null = null;
    if (attrMappingFragment) {
      if (attrMappingSignatureRef.current !== attrMappingSignature || !attrMappingPassRef.current) {
        attrMappingSignatureRef.current = attrMappingSignature;
        attrMappingPassRef.current?.dispose();
        attrMappingPassRef.current = new GpgpuAttrDynPass(texSize, attrMappingFragment);
        attrMappingPassRef.current.registerAccounting('mapping');
        attrMappingTextureRef.current = null;
        attrMappingFrameRef.current = 0;
      }
      const attrMappingPass = attrMappingPassRef.current;
      const chainAttrTex = attrChainTexture ?? attrDynTexture ?? attrTexRef.current;
      if (attrMappingPass && chainAttrTex) {
        // CGROUP-C3-ATTRDYN-STATIC-HOLD: same input-changed
        // fold as the chain stage (identity + run sequence);
        // the upstream sequence is the chain stage's while
        // the chain pass stands, else the stage-1 sequence —
        // a chain pass appearing or disappearing changes this
        // stage's input texture identity, which forces the
        // re-record either way.
        const mappingUpstreamSeq = attrChainFragment ? attrChainSeqRef.current : attrStage1SeqRef.current;
        const mappingInputChanged = attrMappingHoldRef.current.seq !== mappingUpstreamSeq
          || attrMappingHoldRef.current.input !== chainAttrTex
          || attrMappingHoldRef.current.src2 !== attrPassExtra.src2Tex;
        if (attrPassShouldRun({
          frame: attrMappingFrameRef.current,
          interval: attrDynInterval,
          staticHold: attrMappingStatic,
          hasOutput: attrMappingTextureRef.current !== null,
          inputChanged: mappingInputChanged,
        })) {
          attrMappingTextureRef.current = attrMappingPass.run(glCtx, chainAttrTex, timeRef.current, attrPassExtra);
          attrMappingHoldRef.current = { seq: mappingUpstreamSeq, input: chainAttrTex, src2: attrPassExtra.src2Tex };
        }
        attrMappingTexture = attrMappingTextureRef.current;
      }
      attrMappingFrameRef.current += 1;
    } else if (attrMappingPassRef.current) {
      attrMappingPassRef.current.dispose();
      attrMappingPassRef.current = null;
      attrMappingTextureRef.current = null;
      attrMappingSignatureRef.current = '';
      attrMappingFrameRef.current = 0;
    }
    const attrFinalTexture = attrMappingTexture ?? attrChainTexture ?? attrDynTexture;
    // Sim-side consumers (the force drive / the group gate) read
    // the re-evaluated texture on the WebGL route only; on the
    // WebGPU route they keep the bake (declared gap, Phase BO
    // brief; Phase BV inherits it for the feedback texture and
    // declares it in the capability registry). The draw readout
    // (syncVisualUniforms below) always reads the re-evaluated
    // texture.
    const simAttrTex = !routing.useWebGPU && attrFinalTexture ? attrFinalTexture : attrTexRef.current;
    // CGROUP-C4-RULE-HOLD-STATIC: the input stamp the rule
    // gates fold into their hold decision (the refs at the
    // REP lifecycle). The final attribute stage's signature
    // is the last standing stage's — mapping, else chain,
    // else stage 1 (feedback or dyn; both empty strings
    // while no stage stands, when the bake identity alone
    // carries the generation).
    const ruleHoldStamp = {
      bake: attrTexRef.current as THREE.Texture | null,
      ext: attrTex2Ref.current as THREE.Texture | null,
      stageSig: attrMappingSignature || attrChainSignature || attrFeedbackSignature || attrDynSignature,
    };
    const ruleHoldChanged = (
      prev: { bake: THREE.Texture | null; ext: THREE.Texture | null; stageSig: string } | null,
    ): boolean => !prev
      || prev.bake !== ruleHoldStamp.bake
      || prev.ext !== ruleHoldStamp.ext
      || prev.stageSig !== ruleHoldStamp.stageSig;

    // Liquid solver state (Limit plan stage 6, L0-4): the
    // DFSPH state pass stands only while the solver is
    // enabled, on the WebGL route only (the capability
    // registry routes liquid configs there — 'liquid-solver'
    // is declared unsupported for WGSL). L0 initialises the
    // state from the current positions each frame and
    // publishes liquidStateA; the solver steps and consumers
    // arrive with L1/L2. State format v2 (L2 paper-form
    // port): run() seeds the full state only on the first
    // call after a rebuild and afterwards re-seeds only the
    // working positions, so the parked p/ρ² fields (the
    // warm start) survive across frames. Lifecycle mirrors
    // the orient pass above: rebuilt on a signature change
    // (texSize plus the state-format version), disposed
    // otherwise, so toggling the solver off frees every
    // liquid target.
    if (liquidSolverActive(config) && !routing.useWebGPU) {
      if (liquidSignatureRef.current !== `liquid-state-v2|${texSize}` || !liquidPassRef.current) {
        liquidSignatureRef.current = `liquid-state-v2|${texSize}`;
        liquidPassRef.current?.dispose();
        liquidPassRef.current = new GpgpuLiquidPass(texSize);
        liquidTextureRef.current = null;
      }
      // GS-17: keep the pass's apply-stage clamp at the
      // resolved effective value (λ=1 ⇒ the stock constant).
      liquidPassRef.current.setMaxSpeed(resolveLiquid(simConfig).maxSpeed);
      liquidTextureRef.current = liquidPassRef.current.run(glCtx, {
        posTex: posIn.texture,
        restDensity: simConfig.gpgpuSphRestDensity ?? 2.0,
      });
    } else if (liquidPassRef.current) {
      liquidPassRef.current.dispose();
      liquidPassRef.current = null;
      liquidTextureRef.current = null;
      liquidSignatureRef.current = '';
    }

    // GS-19 physics mode (N-Body): the acceleration pass
    // stands only while the mode resolves on, on the WebGL
    // route only (the WebGPU route keeps the legacy
    // sampled form — the mode is inert there, a known
    // limitation). Lifecycle mirrors the liquid pass
    // above: rebuilt on a signature change (texSize),
    // disposed otherwise.
    if (nbodyPhysicsActive(config, texSize) && !routing.useWebGPU) {
      if (nbodyPhysicsSignatureRef.current !== `nbody-physics-v1|${texSize}` || !nbodyPhysicsPassRef.current) {
        nbodyPhysicsSignatureRef.current = `nbody-physics-v1|${texSize}`;
        nbodyPhysicsPassRef.current?.dispose();
        nbodyPhysicsPassRef.current = new GpgpuNBodyPhysicsPass(texSize);
      }
    } else if (nbodyPhysicsPassRef.current) {
      nbodyPhysicsPassRef.current.dispose();
      nbodyPhysicsPassRef.current = null;
      nbodyPhysicsSignatureRef.current = '';
    }

    // Grammar 2.0 stage 1 (slice 1A): the REP runs after the
    // attribute stages (its slot variables read the final
    // attribute texture) and before the sim passes (its output
    // is what the velocity / position consumers read), on the
    // gpgpuRuleEvalInterval cadence, WebGL route only (the
    // capability registry routes live-rule configs there).
    // Between evaluations the last output texture is held.
    let ruleLiveTexture: THREE.Texture | null = null;
    // G3-10 (review 2): the aggregate supply refresh,
    // shared by the REP block below and the fx block
    // further down. It used to live inside the REP block
    // alone, so an fx-only rule list (no REP fragment)
    // consumed the held vectors' initial zeros forever.
    let aggregateSupplyRefreshed = false;
    const refreshAggregateSupply = (): void => {
      if (aggregateBindings.length === 0) return;
      const bakeData = attrTexRef.current
        ? (attrTexRef.current.image.data as Float32Array)
        : null;
      if (!bakeData) return;
          const st = aggregateSupplyRef.current;
          const count = texSize * texSize;
          const sig = `${attrTexRef.current?.uuid ?? ''}|${config.gpgpuGroupsData ?? ''}|${aggregateBindingsSignature}`;
          const needsCentroid = aggregateBindings.some((b) => b.kind === 'centroid');
          const interval = aggregateReadbackInterval(count);
          let positions: Float32Array | null = null;
          if (needsCentroid && (st.signature !== sig || st.evalCount % interval === 0)) {
            if (!st.posRgba || st.posRgba.length !== count * 4) {
              st.posRgba = new Float32Array(count * 4);
              st.positions = new Float32Array(count * 3);
            }
            glCtx.readRenderTargetPixels(posIn, 0, 0, texSize, texSize, st.posRgba);
            for (let i = 0; i < count; i += 1) {
              st.positions![i * 3] = st.posRgba[i * 4];
              st.positions![i * 3 + 1] = st.posRgba[i * 4 + 1];
              st.positions![i * 3 + 2] = st.posRgba[i * 4 + 2];
            }
            positions = st.positions;
          }
          if (st.signature !== sig || positions !== null) {
            const supply = computeAggregateSupply(aggregateBindings, {
              groupDefs: ruleLiveGroupDefs,
              attrData: bakeData,
              count,
              positions,
            });
            for (let i = 0; i < st.vectors.length; i += 1) {
              st.vectors[i].set(
                supply[i * 4] ?? 0,
                supply[i * 4 + 1] ?? 0,
                supply[i * 4 + 2] ?? 0,
                supply[i * 4 + 3] ?? 0,
              );
            }
            st.signature = sig;
          }
          st.evalCount += 1;
      aggregateSupplyRefreshed = true;
    };
    let consumedRespawn = false;
    if (ruleLiveFragment && !routing.useWebGPU) {
      // Rule attribute-write stage lifecycle, tied to the
      // REP's (Layer 1 WP2 phase B3): built only while a live
      // set-attr rule stands, rebuilt on its own signature,
      // disposed otherwise. Its held texture resets with a
      // rebuild, exactly like the REP's.
      if (ruleAttrWriteFragment) {
        if (ruleAttrWriteSignatureRef.current !== ruleAttrWriteSignature || !ruleAttrWritePassRef.current) {
          ruleAttrWriteSignatureRef.current = ruleAttrWriteSignature;
          ruleAttrWritePassRef.current?.dispose();
          ruleAttrWritePassRef.current = new GpgpuAttrDynPass(texSize, ruleAttrWriteFragment);
          ruleAttrWritePassRef.current.registerAccounting('ruleWrite');
          ruleAttrWriteTextureRef.current = null;
        }
      } else if (ruleAttrWritePassRef.current) {
        ruleAttrWritePassRef.current.dispose();
        ruleAttrWritePassRef.current = null;
        ruleAttrWriteTextureRef.current = null;
        ruleAttrWriteSignatureRef.current = '';
      }
      // Contact supply lifecycle, tied to the REP's: the
      // pass is built only while the fragment reads hit /
      // hits, and reset whenever the REP itself is rebuilt
      // (a fresh REP state pairs with a fresh contact
      // record). The runner drives it later in this frame;
      // the REP below binds its latest texture.
      if (ruleLiveUsesContact) {
        if (contactSignatureRef.current !== contactSignature || !contactPassRef.current) {
          contactSignatureRef.current = contactSignature;
          contactPassRef.current?.dispose();
          contactPassRef.current = new GpgpuContactPass(texSize);
          contactPassRef.current.reset(glCtx);
        }
      } else if (contactPassRef.current) {
        contactPassRef.current.dispose();
        contactPassRef.current = null;
        contactSignatureRef.current = '';
      }
      // Stick supply lifecycle (U1-7): the pass is built
      // only while the stick key is on (its signature is
      // the texture size), and reset whenever it is
      // rebuilt. The runner drives it later in this frame;
      // the sim materials bind its latest texture.
      if (sdfStickKeyOn(config)) {
        if (stickSignatureRef.current !== String(texSize) || !stickPassRef.current) {
          stickSignatureRef.current = String(texSize);
          stickPassRef.current?.dispose();
          stickPassRef.current = new GpgpuStickPass(texSize);
          stickPassRef.current.reset(glCtx);
        }
      } else if (stickPassRef.current) {
        stickPassRef.current.dispose();
        stickPassRef.current = null;
        stickSignatureRef.current = '';
      }
      // Hold supply lifecycle, tied to the REP's like the
      // contact pass's: built only while the fragment reads
      // predhold, reset whenever the REP itself is rebuilt.
      if (ruleLiveUsesPredHold) {
        if (predHoldSignatureRef.current !== predHoldSignature || !predHoldPassRef.current) {
          predHoldSignatureRef.current = predHoldSignature;
          predHoldPassRef.current?.dispose();
          predHoldPassRef.current = new GpgpuPredationHoldPass(texSize);
          predHoldPassRef.current.reset(glCtx);
        }
      } else if (predHoldPassRef.current) {
        predHoldPassRef.current.dispose();
        predHoldPassRef.current = null;
        predHoldSignatureRef.current = '';
      }
      // Predation activation tracking for the `predage`
      // supply: a changed resolved predation set (activation
      // or a parameter change) re-arms the grace window at
      // the current sim time.
      if (predationSignatureRef.current !== predationSignature) {
        predationSignatureRef.current = predationSignature;
        if (predationSignature !== '') {
          predationActivationRef.current = timeRef.current;
        }
      }
      if (ruleEvalSignatureRef.current !== ruleLiveSignature || !ruleEvalPassRef.current) {
        respawnRef.current?.dispose();
        respawnRef.current = ruleLiveFragment.includes('uRespawnTex') ? new RespawnSignal(glCtx, texSize) : null;
        ruleEvalSignatureRef.current = ruleLiveSignature;
        ruleEvalPassRef.current?.dispose();
        ruleEvalPassRef.current = new GpgpuRuleEvalPass(texSize, ruleLiveFragment, mergedPlan?.stripRows ?? 0, ruleLiveMemberFragment);
        ruleEvalTextureRef.current = null;
        ruleEvalFrameRef.current = 0;
        mergedBlitRef.current = null;
        contactPassRef.current?.reset(glCtx);
        predHoldPassRef.current?.reset(glCtx);
        // A rebuilt REP means a new live rule list: the
        // fracture gate starts a new history with it.
        runtime.resetLiveFracture();
      }
      // Merged supply: keep the column strip of both REP
      // targets current — blit on pass rebuild and whenever
      // the column supply object changes (its cache keys on
      // the column config strings).
      if (mergedPlan && ruleEvalPassRef.current) {
        const supply = getColumnSupply(config);
        if (supply && (mergedBlitRef.current?.pass !== ruleEvalPassRef.current || mergedBlitRef.current?.supply !== supply)) {
          ruleEvalPassRef.current.blitColumn(glCtx, supply.texture, supply.width, supply.height);
          mergedBlitRef.current = { pass: ruleEvalPassRef.current, supply };
        }
      }
      const ruleEvalPass = ruleEvalPassRef.current;
      if (ruleEvalPass && simAttrTex) {
        if (liveRuleHoldShouldRun({
          frame: ruleEvalFrameRef.current,
          interval: ruleLiveInterval,
          holdSafe: ruleLiveHoldSafe,
          hasOutput: ruleEvalTextureRef.current !== null,
          inputChanged: ruleHoldChanged(ruleHoldStampRef.current),
        })) {
          // Hold supply: accumulate this evaluation's step
          // first, so the REP reads the hold count including
          // the current evaluation's strike test. The supply
          // follows the resolved predation parameters (their
          // defaults while predation itself is off — a user
          // rule may still read predhold).
          if (predHoldPassRef.current) {
            predHoldPassRef.current.run(glCtx, {
              posTex: posIn.texture,
              species: predationResolved.speciesCount,
              range: predationResolved.range,
              strike: predationResolved.strike,
              graceUntil: predationActivationRef.current + predationResolved.graceSeconds,
              time: timeRef.current,
            });
          }
          const ruleEvalBindings = {
            attrTex: simAttrTex,
            extTex: attrTex2Ref.current,
            posTex: posIn.texture,
            velTex: velIn.texture,
            ageDenom: Math.max(simConfig.gpgpuAgeMax, 0.001),
            radiusDenom: Math.max(simConfig.gpgpuBounceRadius, 0.001),
            denTex: attrDensityTextureRef.current,
            // Contact supply: the contact pass's latest
            // record (or its zero texture while suppressed),
            // read only when a live condition uses hit/hits.
            respawnTex: respawnRef.current?.output.texture ?? null,
            hitTex: contactPassRef.current?.texture ?? null,
            // Hold supply: the hold pass's latest record
            // (read only when a live condition uses predhold).
            holdTex: predHoldPassRef.current?.texture ?? null,
            // Slice 1B: the analytic SDF bundle the velocity
            // pass owns, supplied to the REP as well (read
            // only when a live condition uses `sdf`).
            sdf: {
              enabled: simConfig.gpgpuSdfEnabled,
              shape: SDF_SHAPE_IDS[simConfig.gpgpuSdfShape] ?? 0,
              x: simConfig.gpgpuSdfX,
              y: simConfig.gpgpuSdfY,
              z: simConfig.gpgpuSdfZ,
              size: simConfig.gpgpuSdfSize,
            },
            // Slice B6: the neighbourhood supply's species
            // count + encounter range (read only when the
            // fragment declares them).
            predation: {
              species: resolvePredation(config).speciesCount,
              range: resolvePredation(config).range,
              activationTime: predationActivationRef.current,
            },
            time: timeRef.current,
          };
          // WP28 stage 3: the aggregate supply values for
          // this evaluation. Scalar aggregates recompute
          // when the bake / groups / bindings change (they
          // are functions of the pristine bake only); the
          // centroid components refresh on the readback
          // cadence for the pool size. While no binding
          // exists nothing here runs and the REP bindings
          // are exactly what they were before this stage.
          if (aggregateBindings.length > 0) {
            refreshAggregateSupply();
            if (aggregateSupplyRefreshed) {
              (ruleEvalBindings as { aggData?: readonly THREE.Vector4[] }).aggData = aggregateSupplyRef.current.vectors;
            }
          }
          ruleEvalTextureRef.current = ruleEvalPass.run(glCtx, ruleEvalBindings);
          consumedRespawn = true;
          if (ruleLiveTwoPhase) {
            ruleEvalBindings.respawnTex = null;
            // Phase 2 of the same evaluation (same-evaluation
            // designation, branch E): the ping-pong has swapped,
            // so this run reads phase 1's output as its
            // previous state and writes the other target. Two
            // runs return the ping-pong parity to where it
            // stood before the evaluation, the held texture
            // and currentTarget are phase 2's, and the
            // fracture readback below therefore reads the
            // final target. The bindings are the step's own,
            // with the pulse consumed and phase 1's carry,
            // exactly as in the CPU twin. The hold pass above
            // is NOT run again — it accumulates once per
            // evaluation regardless of phases.
            ruleEvalTextureRef.current = ruleEvalPass.run(glCtx, ruleEvalBindings);
          }
          // Live fracture consumption: read the aggregate
          // mask back from the target the REP just wrote and
          // present it to the runtime's fracture gate. Runs
          // only on evaluation frames and only while a live
          // fracture rule exists; the gate enforces the
          // cooldown / same-set limits, and an activation
          // re-bakes the morph target (useGpgpuRuntime).
          if (ruleLiveHasFracture) {
            const repTarget = ruleEvalPass.currentTarget;
            if (repTarget) {
              if (!ruleFractureReadbackRef.current
                || ruleFractureReadbackRef.current.length !== texSize * texSize * 4) {
                ruleFractureReadbackRef.current = new Float32Array(texSize * texSize * 4);
              }
              glCtx.readRenderTargetPixels(
                repTarget, 0, 0, texSize, texSize, ruleFractureReadbackRef.current,
              );
              runtime.noteLiveFractureMask(
                ruleFractureReadbackRef.current, ruleEvalFrameRef.current,
              );
            }
          }
          // Split reservation kill gate (unit #501): while a
          // reserved split level is bound to the chain head,
          // decide this evaluation's reservations on the CPU
          // from the target the REP just wrote (the fracture
          // readback's shape, on the same evaluation frames)
          // and hold the confirmation texture for the
          // position pass below; between evaluations the
          // held texture stands, exactly like
          // ruleEvalTextureRef. The passes call site re-checks
          // the binding key, so a texture built for a binding
          // that no longer stands is never handed over.
          const splitKillBinding = resolveSplitKillBinding(simConfig);
          if (splitKillBinding) {
            const repTarget = ruleEvalPass.currentTarget;
            if (repTarget) {
              if (!splitKillReadbackRef.current
                || splitKillReadbackRef.current.length !== texSize * texSize * 4) {
                splitKillReadbackRef.current = new Float32Array(texSize * texSize * 4);
              }
              glCtx.readRenderTargetPixels(
                repTarget, 0, 0, texSize, texSize, splitKillReadbackRef.current,
              );
              const confirmation = buildSplitKillConfirmation(
                splitKillBinding.binding,
                splitKillReadbackRef.current,
                texSize * texSize,
                splitKillBinding.capacity,
              );
              const texData = new Float32Array(texSize * texSize * 4);
              for (let i = 0; i < texSize * texSize; i++) texData[i * 4] = confirmation[i];
              if (!splitKillTexRef.current
                || splitKillTexRef.current.image.width !== texSize) {
                splitKillTexRef.current?.dispose();
                splitKillTexRef.current = new THREE.DataTexture(
                  texData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType,
                );
                splitKillTexRef.current.minFilter = THREE.NearestFilter;
                splitKillTexRef.current.magFilter = THREE.NearestFilter;
              } else {
                (splitKillTexRef.current.image.data as Float32Array).set(texData);
              }
              splitKillTexRef.current.needsUpdate = true;
              splitKillKeyRef.current = splitKillBinding.key;
            }
          }
          // Rule attribute-write stage (Layer 1 WP2 phase
          // B3): on the REP's own evaluation frames,
          // immediately after the REP (and its second phase),
          // re-evaluate the set-attr rules against the final
          // attribute texture — simAttrTex, the REP's own
          // input — and hold the written texture for the
          // consumers below. Between evaluations the held
          // texture stands, exactly like ruleEvalTextureRef.
          if (ruleAttrWritePassRef.current) {
            ruleAttrWriteTextureRef.current = ruleAttrWritePassRef.current.run(
              glCtx, simAttrTex, timeRef.current,
              {
                ...attrPassExtra,
                // WP28-S3-S2: the same held supply vectors
                // the REP evaluation above computed in this
                // same evaluation block (null while no
                // binding exists, when the write fragment
                // declares no uAggData either).
                aggData: aggregateBindings.length > 0 ? aggregateSupplyRef.current.vectors : null,
              },
            );
          }
          ruleHoldStampRef.current = ruleHoldStamp;
        }
        ruleLiveTexture = ruleEvalTextureRef.current;
      }
      ruleEvalFrameRef.current += 1;
    } else if (ruleEvalPassRef.current) {
      ruleEvalPassRef.current.dispose();
      ruleEvalPassRef.current = null;
      ruleEvalTextureRef.current = null;
      ruleEvalSignatureRef.current = '';
      ruleEvalFrameRef.current = 0;
      ruleHoldStampRef.current = null;
      contactPassRef.current?.dispose();
      contactPassRef.current = null;
      contactSignatureRef.current = '';
      stickPassRef.current?.dispose();
      stickPassRef.current = null;
      stickSignatureRef.current = '';
      predHoldPassRef.current?.dispose();
      predHoldPassRef.current = null;
      predHoldSignatureRef.current = '';
      respawnRef.current?.dispose();
      respawnRef.current = null;
      predationSignatureRef.current = '';
      // The write stage's lifecycle is tied to the REP's:
      // it ends with the live rules too.
      ruleAttrWritePassRef.current?.dispose();
      ruleAttrWritePassRef.current = null;
      ruleAttrWriteTextureRef.current = null;
      ruleAttrWriteSignatureRef.current = '';
      // The live rules are gone: the fracture history ends
      // with them (re-bakes the morph target unfractured if
      // an activation had fractured part of it).
      runtime.resetLiveFracture();
    }

    // Rule velocity-effects stage (action vocabulary
    // expansion, GPU consumption stage): on the REP's
    // evaluation cadence, immediately after the REP block
    // above (and therefore after the attribute-write stage,
    // which runs inside it), compose the fx aggregate onto
    // the carrier for the sim passes below. Between
    // evaluations the held carrier stands, exactly like the
    // REP's output. The lifecycle is the stage's own — an
    // fx-only rule list builds no REP fragment, yet the
    // effects pass still stands — and gated on the single
    // resolution in lib/gpgpuRuleVelEffects.ts (the R4
    // downgrade included). The fx conditions' `state` reads
    // take the REP's held output (ruleEvalTextureRef —
    // null while no REP stands, the pass's recorded
    // contract for that case).
    let ruleVelFxTexture: THREE.Texture | null = null;
    if (ruleVelFxFragments && ruleVelFxStands && !routing.useWebGPU) {
      if (ruleVelFxSignatureRef.current !== ruleVelFxSignature || !ruleVelFxPassRef.current) {
        ruleVelFxSignatureRef.current = ruleVelFxSignature;
        ruleVelFxPassRef.current?.dispose();
        ruleVelFxPassRef.current = new GpgpuRuleVelEffectsPass(texSize, ruleVelFxFragments.fragmentA, ruleVelFxFragments.fragmentB, ruleVelFxFragments.fragmentC);
        ruleVelFxTextureRef.current = null;
        ruleVelFxFrameRef.current = 0;
      }
      const ruleVelFxPass = ruleVelFxPassRef.current;
      if (ruleVelFxPass && simAttrTex) {
        if (liveRuleHoldShouldRun({
          frame: ruleVelFxFrameRef.current,
          interval: ruleLiveInterval,
          holdSafe: ruleLiveHoldSafe,
          hasOutput: ruleVelFxTextureRef.current !== null,
          inputChanged: ruleHoldChanged(ruleFxHoldStampRef.current),
        })) {
          if (!aggregateSupplyRefreshed && aggregateBindings.length > 0) refreshAggregateSupply();
          ruleVelFxTextureRef.current = ruleVelFxPass.run(glCtx, {
            attrTex: simAttrTex,
            extTex: attrTex2Ref.current,
            posTex: posIn.texture,
            velTex: velIn.texture,
            ageDenom: Math.max(simConfig.gpgpuAgeMax, 0.001),
            radiusDenom: Math.max(simConfig.gpgpuBounceRadius, 0.001),
            denTex: attrDensityTextureRef.current,
            // WP28 stage 3 aggregate supply (defect F,
            // 2026-12-01): the same held vectors the REP
            // evaluation above computes — an fx condition
            // reading an aggregate variable reads them here.
            aggData: aggregateBindings.length > 0 ? aggregateSupplyRef.current.vectors : null,
            respawnTex: respawnRef.current?.output.texture ?? null,
            hitTex: contactPassRef.current?.texture ?? null,
            holdTex: predHoldPassRef.current?.texture ?? null,
            sdf: {
              enabled: simConfig.gpgpuSdfEnabled,
              shape: SDF_SHAPE_IDS[simConfig.gpgpuSdfShape] ?? 0,
              x: simConfig.gpgpuSdfX,
              y: simConfig.gpgpuSdfY,
              z: simConfig.gpgpuSdfZ,
              size: simConfig.gpgpuSdfSize,
            },
            predation: {
              species: predationResolved.speciesCount,
              range: predationResolved.range,
              activationTime: predationActivationRef.current,
            },
            time: timeRef.current,
          }, ruleEvalTextureRef.current, ruleEvalPassRef.current?.memberTexture ?? null);
          ruleFxHoldStampRef.current = ruleHoldStamp;
        }
        ruleVelFxTexture = ruleVelFxTextureRef.current;
      }
      ruleVelFxFrameRef.current += 1;
    } else if (ruleVelFxPassRef.current) {
      ruleVelFxPassRef.current.dispose();
      ruleVelFxPassRef.current = null;
      ruleVelFxTextureRef.current = null;
      ruleVelFxSignatureRef.current = '';
      ruleVelFxFrameRef.current = 0;
      ruleFxHoldStampRef.current = null;
    }

    // Aux-side REP (GS-03 gap 1, stage B) lifecycle: one
    // pass per chain level (128x128 — the Aux texture size),
    // standing only while the stage-B fragment stands on the
    // WebGL route. A fresh pass is reset explicitly at
    // build: the seed writes land in its read target between
    // evaluations, and the pass's lazy first-run reset would
    // erase a seed that arrived before the first evaluation
    // (the contact pass's build-time reset is the same
    // discipline). All three levels share the one fragment
    // and signature; a level whose pool never runs simply
    // never evaluates. The evaluations run inside the Aux
    // block below, after each level's passes — their
    // posOut / velOut are the evaluation's supplies, and the
    // seed writes of the same frame are already in the read
    // target, so a newborn's seeded state is the state its
    // first evaluation reads.
    if (consumedRespawn && respawnRef.current) clearLiveTargets(glCtx, [respawnRef.current.output]);
    if (auxRepFragment && !routing.useWebGPU) {
      if (auxRepSignatureRef.current !== auxRepSignature || !auxRepPassRef.current) {
        auxRepSignatureRef.current = auxRepSignature;
        for (const ref of [auxRepPassRef, aux2RepPassRef, aux3RepPassRef]) {
          ref.current?.dispose();
          ref.current = new GpgpuRuleEvalPass(AUX_TEX_SIZE, auxRepFragment, 0, auxRepMemberFragment);
          ref.current.reset(glCtx);
        }
        auxRepFrameRef.current = 0;
      }
    } else if (auxRepPassRef.current || aux2RepPassRef.current || aux3RepPassRef.current) {
      for (const ref of [auxRepPassRef, aux2RepPassRef, aux3RepPassRef]) {
        ref.current?.dispose();
        ref.current = null;
      }
      auxRepSignatureRef.current = '';
      auxRepFrameRef.current = 0;
    }
    // One Aux REP evaluation step for one level, on the
    // REP's cadence (the shared auxRepFrameRef counter,
    // advanced once per Aux-block frame below): the level's
    // inheritance texture is the slot supply (the zero
    // record while inheritance is off), the level's fresh
    // sim outputs are the sim supplies, the SDF bundle is
    // the velocity pass's own, exactly as the main REP
    // receives it.
    const runAuxRepEvaluation = (
      pass: GpgpuRuleEvalPass | null,
      attrTex: THREE.Texture,
      posTex: THREE.Texture,
      velTex: THREE.Texture,
      ageDenom: number,
    ): void => {
      if (!pass || auxRepFrameRef.current % ruleLiveInterval !== 0) return;
      pass.run(glCtx, {
        attrTex,
        posTex,
        velTex,
        ageDenom: Math.max(ageDenom, 0.001),
        radiusDenom: Math.max(simConfig.gpgpuBounceRadius, 0.001),
        sdf: {
          enabled: simConfig.gpgpuSdfEnabled,
          shape: SDF_SHAPE_IDS[simConfig.gpgpuSdfShape] ?? 0,
          x: simConfig.gpgpuSdfX,
          y: simConfig.gpgpuSdfY,
          z: simConfig.gpgpuSdfZ,
          size: simConfig.gpgpuSdfSize,
        },
        time: timeRef.current,
      });
    };

    // Layer 1 WP2 phase B3: the consumer attribute
    // textures. simAttrTex above stays the REP's own input
    // (the final pre-write attribute texture, which the
    // replica stacks also keep reading); the spin / orient
    // channels, the sim passes and the draw readout
    // below read through these instead — the rule-write
    // stage's held output while it stands, else exactly
    // what they read before this stage existed (the draw
    // readout's pre-B3 value is attrFinalTexture ?? bake,
    // which consumerAttrTex's simAttrTex base only equals
    // on the WebGL route, so the two are kept distinct).
    const consumerAttrTex = ruleAttrWriteTextureRef.current ?? simAttrTex;
    const drawAttrBase = simZoneOnlyFeedback ? attrTexRef.current : (attrFinalTexture ?? attrTexRef.current);
    const drawAttrTex = ruleAttrWriteTextureRef.current ?? drawAttrBase;

    // Placement (G3-11): the spin and orientation stages
    // run after the rule attribute-write stage above, so
    // a set-attr write reaches them in the same frame as
    // every other consumer — they previously read the
    // pre-write texture and lagged one frame behind.
    // Spin channel (Grammar 2.0 stage 2, B3): the accumulated
    // angle / angular-velocity state advances once per frame
    // while the channel is enabled, on the WebGL route only
    // (the capability registry routes spin configs there).
    // It reads the position texture's age (the respawn reset)
    // and the consumer attribute texture (the slot modulation),
    // and publishes its state texture for the draw consumers
    // in syncVisualUniforms below. The lifecycle mirrors the
    // attribute feedback pass above: built only while the
    // channel stands, rebuilt on a signature change, disposed
    // otherwise.
    if (spinChannelActive(config) && !routing.useWebGPU) {
      if (spinSignatureRef.current !== `${texSize}` || !spinPassRef.current) {
        spinSignatureRef.current = `${texSize}`;
        spinPassRef.current?.dispose();
        spinPassRef.current = new GpgpuSpinPass(texSize);
        spinTextureRef.current = null;
      }
      spinTextureRef.current = spinPassRef.current.run(glCtx, {
        posTex: posIn.texture,
        attrTex: consumerAttrTex,
        ageEnabled: !!config.gpgpuAgeEnabled,
        dt,
        spin: resolveSpin(config),
      });
    } else if (spinPassRef.current) {
      spinPassRef.current.dispose();
      spinPassRef.current = null;
      spinTextureRef.current = null;
      spinSignatureRef.current = '';
    }

    // Orientation channel (Limit plan stage 4, S2): the
    // accumulated quaternion posture advances once per frame
    // while the channel is enabled, on the WebGL route only
    // (the capability registry routes orient configs there).
    // It reads the position texture's age (the respawn reset
    // and the damping clock), the velocity texture (velocity
    // mode's axis) and the consumer attribute texture (the slot
    // modulation), and publishes its state texture for the
    // geometry draw in syncVisualUniforms below. Lifecycle
    // mirrors the spin pass above.
    if (orientChannelActive(config) && !routing.useWebGPU) {
      if (orientSignatureRef.current !== `${texSize}` || !orientPassRef.current) {
        orientSignatureRef.current = `${texSize}`;
        orientPassRef.current?.dispose();
        orientPassRef.current = new GpgpuOrientPass(texSize);
        orientTextureRef.current = null;
      }
      orientTextureRef.current = orientPassRef.current.run(glCtx, {
        posTex: posIn.texture,
        velTex: velOut.texture,
        attrTex: consumerAttrTex,
        ageEnabled: !!config.gpgpuAgeEnabled,
        dt,
        orient: resolveOrient(config),
      });
    } else if (orientPassRef.current) {
      orientPassRef.current.dispose();
      orientPassRef.current = null;
      orientTextureRef.current = null;
      orientSignatureRef.current = '';
    }

    if (stacksActive) {
      // Replica stacks never drive the contact pass (their
      // runner passes none): suppress it so hit / hits read
      // 0 while stacks own the pool, like the live kill's
      // stack suppression.
      contactPassRef.current?.suppress();
      // Replica stacks never drive the stick pass either:
      // suppress it so no holds read while stacks own the
      // pool (the contact pass's discipline above).
      stickPassRef.current?.suppress();
      beginWebGL2Span('webgl2.aux');
      runReplicaStackPasses({
        config: simConfig,
        dt,
        time: timeRef.current,
        blast,
        swirl,
        mouseWorld: mouseWorldRef.current,
        simMesh: simMeshRef.current,
        gl: glCtx,
        simScene,
        simCamera,
        stacks: replicaStacks,
        respawn: respawnRef.current,
        mergedPosOut: posOut,
        mergedVelOut: velOut,
        mergeMat: replicaMergeMat,
        blitMat,
        initPosTex: initPosTexRef.current,
        attrTex: simAttrTex,
        morphTex: morphTexRef.current,
        morphNormalTex: morphNormalTexRef.current,
        morphKickStart: morphKickStartRef.current,
        fluidVelMat: velSimMat,
        globalTexSize: texSize,
        mouseWorldMulti,
        mouseMultiCount,
      });
      endWebGL2Span();
    } else {
      // Rigid bodies (Phase AU): step the CPU solver HERE,
      // inside this useFrame and before the GPU passes, with the
      // same processed dt they consume (clamped, time-scale
      // locked) — the placement PHASE_AU_DETERMINISM.md proved
      // delivers the deterministic render's fixed dt series to a
      // CPU solver unchanged. The stepped state is packed into
      // the supply texture the position / velocity passes read.
      const rigidSolver = rigidSolverRef.current;
      if (rigidSolver && rigidBodyTexRef.current && rigidBodyDataRef.current) {
        const rigid = resolveRigid(simConfig);
        // Field force coupling (Round 84 gap 3, stage 1): while
        // the Force key is on and the source is 'curl', sample
        // the curl twin at each body's centre ONCE for this
        // frame (solver clock — a pure function of position and
        // stepped time) and hand the accelerations to the step.
        // Off / other sources pass null and the solver runs the
        // legacy path verbatim.
        let externalAccel: Float32Array | null = null;
        let externalAngAccel: Float32Array | null = null;
        if (rigid.forceEnabled && rigid.forceSource === 'curl') {
          if (!rigidForceAccelRef.current) rigidForceAccelRef.current = new Float32Array(RIGID_BODY_MAX * 3);
          externalAccel = fillRigidCurlAccel(
            rigidSolver,
            rigidCurlParamsFromConfig(simConfig, rigidSolver.time),
            simConfig.gpgpuCurlStrength,
            rigid.forceScale,
            rigidForceAccelRef.current,
          );
          // Stage 1b torque: the same field sampled at each
          // body's surface pole, as angular acceleration. Only
          // filled while the Torque key is on; null otherwise
          // (stage 1 verbatim).
          if (rigid.forceTorque) {
            if (!rigidForceAngAccelRef.current) rigidForceAngAccelRef.current = new Float32Array(RIGID_BODY_MAX * 3);
            externalAngAccel = fillRigidCurlAngAccel(
              rigidSolver,
              rigidCurlParamsFromConfig(simConfig, rigidSolver.time),
              simConfig.gpgpuCurlStrength,
              rigid.forceScale,
              rigidForceAngAccelRef.current,
            );
          }
        }
        // U3-1 (rigid ⇄ free two-way), D-3 / §4-4: while the
        // reaction stands, the pending records of THIS solver
        // generation (and body count) are summed into the step's
        // externalImpulse; the step applies them in its first
        // substep only, and the records are consumed only when
        // the step ran ≥ 1 substep (0 substeps → they stay
        // pending). Not active → no take: the options carry no
        // externalImpulse at all (the legacy path verbatim).
        const reactionLedger = rigidReactionLedgerRef.current as ReactionLedger;
        const reactionTake = rigidReactionStateRef.current.active
          ? takeReactionImpulse(reactionLedger, rigidSolver, rigidSolver.bodies.length)
          : null;
        const rigidStepDt = dt * Math.max(0, simConfig.gpgpuSpeed);
        const rigidStepOptions: Parameters<typeof stepRigidBodies>[2] = {
          // Particle gravity: vel.y -= gravity · dt · 9.8 in the
          // velocity pass, and positions integrate vel · dt · 60,
          // so the world-space acceleration is gravity · 9.8 · 60.
          gravityY: -simConfig.gpgpuGravity * 9.8 * 60,
          floorEnabled: simConfig.gpgpuFloorEnabled,
          floorY: simConfig.gpgpuFloorY,
          // Terrain floor (Phase BA): the published erosion
          // heightfield, resolved only while the Floor Terrain
          // key is on; null (key off, or no baked field) keeps
          // the flat plane at floorY verbatim.
          heightfield: rigid.floorTerrain ? getTerrainHeightfield(simConfig) : null,
          floorMultiSample: rigid.floorMultiSample,
          // Static boxes (UE5 #35 G-D stage D2): supplied only
          // while the parsed list is non-empty, so an empty key
          // keeps the step options (and the trajectories)
          // verbatim.
          staticBoxes: rigid.staticBoxes.length > 0 ? rigid.staticBoxes : undefined,
          bounceRadius: simConfig.gpgpuBounceRadius,
          restitution: rigid.restitution,
          friction: rigid.friction,
          glueEnabled: rigid.glueEnabled,
          glueStrength: rigid.glueStrength,
          // Stress breaking + OBB shapes (Phase 20 stage 1):
          // step-time switches, resolved through the same
          // resolveRigid call. Off/absent keeps the legacy
          // break conditions and sphere paths verbatim; the
          // joints themselves are build-time state (built in
          // useGpgpuRuntime from the same resolution).
          stressBreakEnabled: rigid.stressBreakEnabled,
          stressPropagation: rigid.stressPropagation,
          convexEnabled: rigid.convexEnabled,
          convexInertiaEnabled: rigid.convexInertia,
          externalAccel,
          externalAngAccel,
          // Stage 1b wake-by-force: inert at the default 0.
          externalWakeThreshold: rigid.forceWakeThreshold,
        };
        // Diag only (?diag=1 trace armed): the pre-step state and
        // a shadow copy of the solver, stepped below with the same
        // options minus the impulse, so the trace can attribute
        // the velocity change to the impulse alone.
        const reactionDiag = rigidReactionDiagRef.current;
        const traceStep = reactionDiag.traceFramesLeft > 0 && !!reactionTake;
        let shadowSolver: typeof rigidSolver | null = null;
        let replaySolver: typeof rigidSolver | null = null;
        let velBefore: number[] | null = null;
        let sleepingBefore: number[] | null = null;
        if (traceStep) {
          velBefore = rigidSolver.bodies.flatMap((bd) => [bd.vel[0], bd.vel[1], bd.vel[2]]);
          sleepingBefore = rigidSolver.bodies.map((bd) => (bd.sleeping ? 1 : 0));
          try {
            shadowSolver = structuredClone(rigidSolver);
            replaySolver = structuredClone(rigidSolver);
          } catch {
            shadowSolver = null;
            replaySolver = null;
          }
        }
        // U3-1 T8 (c2) instrument: on a traced step only, collect the
        // union of the contacts touching at the end of EVERY substep
        // (real and shadow). Untraced steps pass the options exactly
        // as before.
        const contactUnionReal: Set<number> | null = traceStep ? new Set() : null;
        const contactUnionShadow: Set<number> | null = traceStep && shadowSolver ? new Set() : null;
        // U3-1 T8 (c2) 案1': on a traced step only, also record the
        // bodies the containment sphere clamps in any substep (real
        // and shadow) — that response adds no contact key.
        const bounceReal: Set<number> | null = traceStep ? new Set() : null;
        const bounceShadow: Set<number> | null = traceStep && shadowSolver ? new Set() : null;
        const withDiagContactUnion = <T extends object>(o: T, u: Set<number> | null, bnc: Set<number> | null = null): T => (u ? { ...o, diagContactUnion: u, diagBounce: bnc } : o);
        const rigidStepsRun = stepRigidBodies(
          rigidSolver,
          rigidStepDt,
          withDiagContactUnion(
            reactionTake && reactionTake.impulse ? { ...rigidStepOptions, externalImpulse: reactionTake.impulse } : rigidStepOptions,
            contactUnionReal,
            bounceReal,
          ),
        );
        if (reactionTake) commitReactionTake(reactionLedger, reactionTake, rigidStepsRun);
        if (traceStep && reactionTake) {
          let velShadow: number[] | null = null;
          if (shadowSolver) {
            stepRigidBodies(shadowSolver, rigidStepDt, withDiagContactUnion(rigidStepOptions, contactUnionShadow, bounceShadow));
            velShadow = shadowSolver.bodies.flatMap((bd) => [bd.vel[0], bd.vel[1], bd.vel[2]]);
          }
          // Replay: the impulse restated by hand (J = −S, woken
          // when non-zero, vel += scale·J / mass) on a clone BEFORE
          // an impulse-free step — bit-identical to the real step
          // iff the product applied it exactly once ahead of the
          // first substep (meaningful only when ≥ 1 substep ran).
          let replayDiffBodies: number | null = null;
          if (replaySolver && reactionTake.impulse) {
            const imp = reactionTake.impulse;
            const replayScale = couplingCalibrationScale('rigid-particle-contact');
            for (let bi = 0; bi < replaySolver.bodies.length && bi * 3 + 2 < imp.length; bi++) {
              const jx = -imp[bi * 3];
              const jy = -imp[bi * 3 + 1];
              const jz = -imp[bi * 3 + 2];
              if (jx === 0 && jy === 0 && jz === 0) continue;
              const bd = replaySolver.bodies[bi];
              if (bd.sleeping) {
                bd.sleeping = false;
                bd.sleepTimer = 0;
              }
              bd.vel[0] += (replayScale * jx) / bd.mass;
              bd.vel[1] += (replayScale * jy) / bd.mass;
              bd.vel[2] += (replayScale * jz) / bd.mass;
            }
            stepRigidBodies(replaySolver, rigidStepDt, rigidStepOptions);
            replayDiffBodies = 0;
            for (let bi = 0; bi < rigidSolver.bodies.length; bi++) {
              const a = rigidSolver.bodies[bi];
              const r = replaySolver.bodies[bi];
              const same = [0, 1, 2].every((c) => Object.is(a.pos[c], r.pos[c]) && Object.is(a.vel[c], r.vel[c]) && Object.is(a.angVel[c], r.angVel[c]))
                && [0, 1, 2, 3].every((c) => Object.is(a.quat[c], r.quat[c]))
                && a.sleeping === r.sleeping;
              if (!same) replayDiffBodies += 1;
            }
          }
          reactionDiag.trace.push({
            kind: 'step',
            frame: reactionDiag.frame,
            stepsRun: rigidStepsRun,
            bodyCount: rigidSolver.bodies.length,
            takeSources: reactionTake.boxes.reduce((n, bx) => n + bx.sourceCount, 0),
            takeSeqs: reactionTake.boxes.map((bx) => [bx.seqFirst, bx.seqLast]),
            impulse: reactionTake.impulse ? Array.from(reactionTake.impulse) : null,
            mass: rigidSolver.bodies.map((bd) => bd.mass),
            velBefore,
            velAfter: rigidSolver.bodies.flatMap((bd) => [bd.vel[0], bd.vel[1], bd.vel[2]]),
            velShadow,
            angVelAfter: rigidSolver.bodies.flatMap((bd) => [bd.angVel[0], bd.angVel[1], bd.angVel[2]]),
            angVelShadow: shadowSolver ? shadowSolver.bodies.flatMap((bd) => [bd.angVel[0], bd.angVel[1], bd.angVel[2]]) : null,
            sleepingBefore,
            sleepingAfter: rigidSolver.bodies.map((bd) => (bd.sleeping ? 1 : 0)),
            replayDiffBodies,
            contactsAfter: Array.from(rigidSolver.contactKeys),
            contactsShadow: shadowSolver ? Array.from(shadowSolver.contactKeys) : null,
            // Union over every substep of this step (see above); keys
            // a·contactStride+b, environment b = contactStride − 1.
            contactsUnion: contactUnionReal ? Array.from(contactUnionReal) : null,
            contactsUnionShadow: contactUnionShadow ? Array.from(contactUnionShadow) : null,
            contactStride: RIGID_BODY_MAX + 1,
            // 案1': containment-sphere clamps over every substep —
            // key i = position put back on the sphere, key
            // bounceStride + i = outward normal velocity removed.
            bounceReal: bounceReal ? Array.from(bounceReal) : null,
            bounceShadow: bounceShadow ? Array.from(bounceShadow) : null,
            bounceStride: RIGID_BODY_MAX,
            bounceRadius: rigidStepOptions.bounceRadius,
            radius: rigidSolver.bodies.map((bd) => bd.radius),
            posAfter: rigidSolver.bodies.flatMap((bd) => [bd.pos[0], bd.pos[1], bd.pos[2]]),
            posShadow: shadowSolver ? shadowSolver.bodies.flatMap((bd) => [bd.pos[0], bd.pos[1], bd.pos[2]]) : null,
            ledger: reactionLedgerStats(reactionLedger),
          });
        }
        // HOTSPOT-21: upload only on change frames. The pack
        // bit-compares against the backing array's previous
        // contents, so a fully sleeping / static frame (contents
        // byte-identical to what the GPU already holds) skips
        // the 16KB re-upload, and the first frame whose bits
        // differ — e.g. a wake frame — uploads immediately.
        if (writeRigidBodyTexture(rigidSolver, rigidBodyDataRef.current)) {
          rigidBodyTexRef.current.needsUpdate = true;
        }
        // Phase 21 stage 3: new rigid contacts fire rigid-contact
        // event rules through the live performer. Draining always
        // happens (the pending list is capped regardless); firing
        // is capped per frame and skipped entirely with no
        // performer registered, so rule-free scenes pay only the
        // drain. vel carries the impact Δv for conditions.
        const contactEvents = drainRigidContactEvents(rigidSolver);
        if (contactEvents.length > 0 && getEventRuleActionPerformer()) {
          const fireCap = Math.min(contactEvents.length, 4);
          for (let e = 0; e < fireCap; e++) {
            const ev = contactEvents[e];
            fireEventRulesLive({ type: 'rigid-contact' }, { vel: ev.impact, x: ev.impact });
          }
        }
      }
      // Vellum (Phase AR): the tear state's ping-pong for this
      // frame (the pool exists only while a severing rule is
      // live — tear, or Phase BB's glue break).
      const vellumState = vellumStateRtRef.current;
      const vellumStateIn = vellumState ? (vellumStatePingIsA.current ? vellumState.a : vellumState.b) : null;
      const vellumStateOut = vellumState ? (vellumStatePingIsA.current ? vellumState.b : vellumState.a) : null;
      // Pyro grid coupling (Phase CB): fill the velocity
      // material's pyro uniforms from the grid's latest
      // completed step, right before the passes consume the
      // material (the grid steps later in this frame, so the
      // coupling reads the previous frame's field — the
      // standard one-frame lag of a staggered coupling).
      applyPyroGridCoupleUniforms({
        config: simConfig,
        velSimMat,
        targets: pyroGridRef.current,
        useWebGPU: routing.useWebGPU,
      });
      // FLIP 3D coupling (Phase 19 stage 2): same staggered
      // discipline — fill the velocity material's FLIP3D
      // uniforms from the 3D solver's latest completed step,
      // right after the Pyro fill (the design's ordering:
      // field -> pyro -> flip3d).
      applyFlip3dCoupleUniforms({
        config: simConfig,
        velSimMat,
        targets: flip3dRef.current,
        useWebGPU: routing.useWebGPU,
      });
      // Same-system spawn (SPAWN stage 2): hand this step
      // the birth supply the frame drive packed after the
      // previous step (null on steps without one).
      const spawnKinSupply = spawnKinSupplyRef.current;
      // Ocean live supply (OCEAN stage 2): regenerate the
      // field on the supply cadence and register it for
      // the velocity pass and the surface mesh (the field
      // is generated once and shared by both). PERF37: the
      // field is a pure function of (spectrum, time), so a
      // cadence frame whose time equals the last supplied
      // time would regenerate byte-identical data — the
      // regeneration is skipped and the registered field
      // stays in place.
      if (oceanActive(config)) {
        const oceanParams = resolveOceanParams(simConfig);
        const oceanModParams = resolveOceanModifierParams(simConfig);
        const oceanSig = oceanSupplySignature(oceanParams) + '|' + oceanModifierSignature(oceanModParams);
        let oceanSupply = oceanSupplyRef.current;
        if (!oceanSupply || oceanSupply.signature !== oceanSig) {
          oceanSupply = {
            signature: oceanSig,
            spectrum: buildOceanSpectrum(oceanParams),
            scratch: createOceanSupplyScratch(oceanParams.size),
            modScratch: createOceanModifierScratch(oceanParams.size),
            guideScratch: createOceanDerivativeScratch(oceanParams.size),
            frame: 0,
            suppliedTime: null,
          };
          oceanSupplyRef.current = oceanSupply;
        }
        if (oceanSupply.spectrum && oceanSupply.frame % OCEAN_SUPPLY_CADENCE === 0
          && oceanSupplyDue(oceanSupply.suppliedTime, timeRef.current)) {
          const oceanScratch = oceanSupply.scratch ?? undefined;
          if (oceanModParams.enabled) {
            // U4-6 unit 2 ((B) modifier stage): the
            // modifier's field set replaces the plain
            // supply — the packed texture carries the
            // displaced surface's heights and the
            // registry carries the displacement for the
            // display mesh, so both consumers read the
            // same displaced sea.
            const modScratch = oceanSupply.modScratch ?? undefined;
            const modField = oceanModifierFieldAt(oceanSupply.spectrum, timeRef.current, oceanModParams, modScratch);
            const packed = packOceanModifierTextureData(oceanSupply.spectrum, modField, modScratch);
            registerOceanSupply(packed.data, modField.heights, packed.size, {
              dispX: modField.dispX, dispZ: modField.dispZ, chop: oceanModParams.chop,
            });
          } else {
            const oceanField = oceanHeightFieldAt(oceanSupply.spectrum, timeRef.current, oceanScratch);
            const packed = packOceanTextureData(oceanSupply.spectrum, oceanField, oceanScratch);
            registerOceanSupply(packed.data, oceanField, packed.size);
          }
          // U4-6 unit 1 (F12 guide field): the guide
          // supply rides the same regeneration — the
          // guide reads the SOURCE's water velocity
          // (never the modifier's displaced form), so
          // it is packed from the spectrum directly in
          // both branches above.
          const guidePacked = packOceanGuideTextureData(
            oceanSupply.spectrum, timeRef.current, oceanSupply.guideScratch ?? undefined,
          );
          registerOceanGuideSupply(guidePacked.data, guidePacked.size);
          oceanSupply.suppliedTime = timeRef.current;
        }
        oceanSupply.frame += 1;
      } else if (oceanSupplyRef.current) {
        oceanSupplyRef.current = null;
        clearOceanSupply();
      }
      // Optical flow (GS-07 latency countermeasures, C5):
      // estimate and publish the newest retained media pair
      // HERE — after this frame's other supply work and
      // immediately before the passes resolve the field —
      // so the velocity pass binds the freshest field
      // available this frame, not one published at an
      // arbitrary phase of an earlier frame. The ocean
      // supply above is the placement precedent; no pending
      // pair (or demand off) makes this a no-op.
      flushMediaFlowField(config);
      // U3-1 U-2 (diag only, 'plain' profile armed): fence the
      // sim core (1 × 1 synchronous readbacks — gl.finish() did
      // not wait on Chrome / SwiftShader) so its wall time is
      // comparable between the reaction OFF and ON runs of the
      // same input.
      const reactionDiagCore = rigidReactionDiagRef.current;
      const reactionPlainProfile = reactionDiagCore.profileFramesLeft > 0 && reactionDiagCore.profileMode === 'plain';
      const reactionCoreT0 = reactionPlainProfile ? rigidReactionProfileMark(glCtx) : 0;
      beginWebGL2Span('webgl2.sim-core');
      // Split reservation kill gate (unit #501): hand the
      // held confirmation texture over only while the
      // binding it was built for still stands.
      const splitKillBindingNow = resolveSplitKillBinding(simConfig);
      const splitKillTex = splitKillBindingNow && splitKillKeyRef.current === splitKillBindingNow.key
        ? splitKillTexRef.current
        : null;
      runSimulationPasses({
        useWebGPU: routing.useWebGPU,
        config: simConfig,
        texSize,
        dt,
        time: timeRef.current,
        blast,
        swirl,
        mouseWorld: mouseWorldRef.current,
        simMesh: simMeshRef.current,
        gl: glCtx,
        simScene,
        simCamera,
        posIn,
        posOut,
        velIn,
        velOut,
        velSimMat,
        respawn: respawnRef.current,
        posSimMat,
        initPosTex: initPosTexRef.current,
        attrTex: consumerAttrTex,
        ruleLiveTex: ruleLiveTexture,
        splitKillTex,
        spawnKinBirthPosTex: spawnKinSupply?.posTex ?? null,
        spawnKinBirthVelTex: spawnKinSupply?.velTex ?? null,
        orcaSupplyTex: crowdOrcaSupplyRef.current?.tex ?? null,
        ruleVelFxTex: ruleVelFxTexture,
        contactPass: contactPassRef.current,
        stickPass: stickPassRef.current,
        morphTex: morphTexRef.current,
        emitCloudTex: emitCloudTexRef.current,
        emitRefCloudTex: emitRefCloudTexRef.current,
        crowdBehaviorTex: crowdBehaviorTexRef.current,
        morphNormalTex: morphNormalTexRef.current,
        morphKickStart: morphKickStartRef.current,
        prevPosTex: prevPosRTRef.current?.texture ?? null,
        spawnTime,
        spawnClockTime,
        spawnClockPrev,
        killMaskTex,
        spawnOrderTex: spawnOrderTexRef.current,
        spawnOrderMaxDist: spawnOrderMaxRef.current,
        mouseWorldMulti,
        mouseMultiCount,
        vellumRestTex: vellumRestTexRef.current,
        vellumProjMat,
        vellumStateMat,
        vellumVelMat,
        vellumXpbdClearMat,
        vellumXpbdLambdaMat,
        vellumXpbdProjMat,
        vellumVolumeReduceMat,
        vellumVolumeProjMat,
        vellumVolumeApplyMat,
        vellumXpbdVelMat,
        vellumLambda0RT: vellumXpbdRtRef.current?.lambda0 ?? null,
        vellumLambda1RT: vellumXpbdRtRef.current?.lambda1 ?? null,
        vellumVolumeChain: vellumXpbdRtRef.current?.volumeChain ?? null,
        vellumLambdaVolRT: vellumXpbdRtRef.current?.lambdaVol ?? null,
        vellumGradTex: vellumGradTexRef.current,
        vellumVolumeInfo: vellumVolumeInfoRef.current,
        vellumMeshSupply: vellumMeshPassSupply,
        vellumTetSupply: vellumTetPassSupply,
        xpbdGoalsSupply: xpbdGoalsPassSupply,
        vellumStateIn,
        vellumStateOut,
        vellumSpareRT: prevPosRTRef.current,
        // Liquid solver (stage 6, L1-2): the state pass
        // stood by the L0 wiring above, plus the same
        // Verlet previous-position target as the write-back
        // spare. Since L3 the runner's solve borrows it
        // directly after the velocity render, before the
        // position pass — so while Verlet stands (the
        // position pass still has to read the previous
        // positions from it) the runner resolves the solve
        // off and only this seeding stands. The pass is
        // null while the solver is off or on the WebGPU
        // route, and absent extras skip the solve entirely.
        liquidPass: liquidPassRef.current,
        liquidSpareRT: prevPosRTRef.current,
        // GS-19 physics mode (N-Body): the acceleration
        // pass (null while the mode is off or on the
        // WebGPU route — the runner then keeps the legacy
        // sampled form).
        nbodyPhysicsPass: nbodyPhysicsPassRef.current,
        blitMat,
        grainsCellKeyMat,
        grainsBitonicMat: bitonicMat,
        grainsSortRTA: grainsSortRTARef.current,
        grainsSortRTB: grainsSortRTBRef.current,
        grainsPileLambdaMat,
        grainsPileDeltaMat,
        pbfDensityLambdaMat,
        pbfDensityDeltaMat,
        grainsVelocityUpdateMat,
        grainsLambdaRT: grainsLambdaRTRef.current,
        grainsPileBaseRT: grainsPileBaseRTRef.current,
        grainsPileSpareRT: prevPosRTRef.current,
        rigidCellTex: rigidCellTexRef.current,
        rigidBodyTex: rigidBodyTexRef.current,
        rigidBodyCount: rigidSolverRef.current ? rigidSolverRef.current.bodies.length : 0,
        // U3-1: the reaction pass only while the reaction stands.
        rigidReactionPass: rigidReactionStateRef.current.active ? rigidReactionPassRef.current : null,
        webgpuState: webgpuStateRef.current,
        webgpuPosTex: webgpuPosTexRef.current,
        webgpuPingIsARef,
      });
      endWebGL2Span();
      // U3-1 (rigid ⇄ free two-way), new part 3 + D-3: the B × 1
      // aggregate the passes rendered this frame is read back
      // synchronously (≤ 4 KB) and recorded in the ledger as ONE
      // record of this frame's contact update, against the solver
      // generation it was computed for. It is consumed by the
      // next rigid step that runs ≥ 1 substep (the accepted
      // one-frame lag).
      {
        const reactionPass = rigidReactionPassRef.current;
        const reactionSolver = rigidSolverRef.current;
        const reactionDiag = rigidReactionDiagRef.current;
        if (reactionPass && reactionPass.hasPending && reactionSolver) {
          const rb = reactionPass.readback(glCtx);
          if (rb) {
            const reactionLedger = rigidReactionLedgerRef.current as ReactionLedger;
            const seq = pushReactionRecord(reactionLedger, {
              solver: reactionSolver,
              bodyCount: rb.bodyCount,
              sum: rb.sum,
              count: rb.count,
            });
            if (!rigidReactionProfiler.enabled) {
              reactionDiag.readbackCallMs.push(reactionPass.lastReadbackCallMs);
              if (reactionDiag.readbackCallMs.length > 600) reactionDiag.readbackCallMs.shift();
            }
            // Diag only (?diag=1 trace armed): the same frame's
            // inputs of the aggregate — output 1 of the capture
            // target, the frame-start positions, the body table
            // row 0 and the restitution — so the hook's caller can
            // recompute the expected sums from the capture itself.
            if (reactionDiag.traceFramesLeft > 0) {
              const T = reactionPass.texSize;
              const capture = new Float32Array(T * T * 4);
              reactionPass.readCaptureOutput(glCtx, 1, capture);
              const velOut0 = new Float32Array(T * T * 4);
              reactionPass.readCaptureOutput(glCtx, 0, velOut0);
              const posInData = new Float32Array(T * T * 4);
              glCtx.readRenderTargetPixels(posIn, 0, 0, T, T, posInData);
              const velOutData = new Float32Array(T * T * 4);
              glCtx.readRenderTargetPixels(velOut, 0, 0, T, T, velOutData);
              const bodyRow = rigidBodyDataRef.current
                ? Array.from(rigidBodyDataRef.current.subarray(0, rb.bodyCount * 4))
                : null;
              reactionDiag.trace.push({
                kind: 'record',
                frame: reactionDiag.frame,
                seq,
                texSize: T,
                bodyCount: rb.bodyCount,
                bounce: resolveRigid(simConfig).restitution,
                sum: Array.from(rb.sum),
                count: Array.from(rb.count),
                capture: Array.from(capture),
                posIn: Array.from(posInData),
                // Output 0 of the capture target and velOut after
                // the whole runner (later passes may rewrite velOut,
                // so the pair is informational, not an identity).
                captureOut0: Array.from(velOut0),
                velOutAfterRunner: Array.from(velOutData),
                bodyRow,
                ledger: reactionLedgerStats(reactionLedger),
              });
              reactionDiag.traceFramesLeft -= 1;
            }
          }
        }
        if (reactionDiag.profileFramesLeft > 0) {
          // the sim core's last target (velOut / posOut chain) is
          // the bound one here; the fence drains the core.
          const coreMs = reactionPlainProfile ? rigidReactionProfileMark(glCtx) - reactionCoreT0 : null;
          reactionDiag.profile.push({
            frame: reactionDiag.frame,
            mode: reactionDiag.profileMode,
            active: rigidReactionStateRef.current.active,
            coreMs,
            ...rigidReactionProfiler.last,
          });
          reactionDiag.profileFramesLeft -= 1;
          if (reactionDiag.profileFramesLeft === 0) rigidReactionProfiler.enabled = false;
        }
      }
      // Same-system spawn (SPAWN stage 2): the step above
      // consumed any standing supply — clear it so a birth
      // can never apply twice. Then run the frame drive on
      // its cadence: read the REP output and the fresh
      // pos/vel targets back, plan this cycle's births
      // (lib/gpgpuSpawnKinDrive.ts) and pack the supply the
      // NEXT step consumes. The drive stands only on the
      // WebGL route with a REP present; while it does not
      // stand, its state is dropped so a later re-enable
      // starts from a fresh age baseline.
      if (spawnKinSupply) {
        // HOTSPOT-18: the consumed supply is dropped by
        // nulling the ref only — no zero-fill and no
        // re-upload. While no supply stands, the passes
        // receive null for both birth textures, which
        // resolves uSpawnKinBirthEnabled to false in both
        // shaders, so the stale GPU contents are never
        // sampled (the only two sampling sites, in the
        // position and velocity passes, sit behind that
        // flag). When the next supply stands, the drive
        // packing below overwrites every texel of posData
        // / velData via .set(...) of the full birth arrays
        // before needsUpdate uploads them, so no stale
        // texel can leak into a later supply either.
        spawnKinSupplyRef.current = null;
      }
      if (!routing.useWebGPU && spawnKinActive(config) && ruleEvalPassRef.current) {
        const repReadTarget = ruleEvalPassRef.current.readTarget;
        let sk = spawnKinDriveRef.current;
        if (!sk || sk.texSize !== texSize || sk.initPosTex !== initPosTexRef.current) {
          if (sk) {
            // S2-4: a replaced drive takes its textures
            // with it — they were dropped undisposed, one
            // pair per texSize / init change. A standing
            // supply borrows these textures, so unpoint it
            // first (the supply owns nothing itself).
            if (spawnKinSupplyRef.current?.posTex === sk.posTex) spawnKinSupplyRef.current = null;
            sk.posTex.dispose();
            sk.velTex.dispose();
          }
          const capacity = texSize * texSize;
          const posData = new Float32Array(capacity * 4);
          const velData = new Float32Array(capacity * 4);
          const posTex = new THREE.DataTexture(posData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
          posTex.minFilter = THREE.NearestFilter;
          posTex.magFilter = THREE.NearestFilter;
          posTex.needsUpdate = true;
          const velTex = new THREE.DataTexture(velData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
          velTex.minFilter = THREE.NearestFilter;
          velTex.magFilter = THREE.NearestFilter;
          velTex.needsUpdate = true;
          const alive: number[] = [];
          for (let i = 0; i < capacity; i++) alive.push(i);
          sk = {
            texSize,
            initPosTex: initPosTexRef.current,
            state: createSpawnKinDriveState(capacity, alive),
            posData,
            velData,
            posTex,
            velTex,
            repBuf: new Float32Array(capacity * 4),
            posBuf: new Float32Array(capacity * 4),
            velBuf: new Float32Array(capacity * 4),
            frame: 0,
          };
          spawnKinDriveRef.current = sk;
        }
        sk.frame += 1;
        if (sk.frame % SPAWN_KIN_DRIVE_CADENCE === 0) {
          glCtx.readRenderTargetPixels(repReadTarget, 0, 0, texSize, texSize, sk.repBuf);
          glCtx.readRenderTargetPixels(posOut, 0, 0, texSize, texSize, sk.posBuf);
          glCtx.readRenderTargetPixels(velOut, 0, 0, texSize, texSize, sk.velBuf);
          const driveResult = runSpawnKinDriveCycle(sk.state, simConfig, { rep: sk.repBuf, pos: sk.posBuf, vel: sk.velBuf });
          if (driveResult && driveResult.plan.births.length > 0) {
            sk.posData.set(driveResult.birthPosData);
            sk.velData.set(driveResult.birthVelData);
            sk.posTex.needsUpdate = true;
            sk.velTex.needsUpdate = true;
            spawnKinSupplyRef.current = { posTex: sk.posTex, velTex: sk.velTex, posData: sk.posData, velData: sk.velData };
          }
        }
      } else if (spawnKinDriveRef.current) {
        // S2-4: dispose the drive's textures as it stands
        // down (the supply nulled alongside borrows them
        // and owns nothing).
        spawnKinDriveRef.current.posTex.dispose();
        spawnKinDriveRef.current.velTex.dispose();
        spawnKinDriveRef.current = null;
        spawnKinSupplyRef.current = null;
      }
      // Crowd ORCA (E04-S1b): the same post-step drive
      // shape as the spawn drive above — read the fresh
      // pos/vel targets back, run the CPU channel
      // (lib/gpgpuCrowdOrcaDrive.ts) and pack the
      // correction supply the NEXT step's velocity pass
      // consumes. The drive stands only on the WebGL route
      // while the connection resolves active; while it does
      // not stand, its state is dropped.
      if (!routing.useWebGPU && resolveCrowdOrca(config).active) {
        let co = crowdOrcaDriveRef.current;
        if (!co || co.texSize !== texSize) {
          const capacity = texSize * texSize;
          const supplyData = new Float32Array(capacity * 4);
          const supplyTex = new THREE.DataTexture(supplyData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
          supplyTex.minFilter = THREE.NearestFilter;
          supplyTex.magFilter = THREE.NearestFilter;
          supplyTex.needsUpdate = true;
          co = {
            texSize,
            supplyData,
            supplyTex,
            posBuf: new Float32Array(capacity * 4),
            velBuf: new Float32Array(capacity * 4),
          };
          crowdOrcaDriveRef.current = co;
        }
        glCtx.readRenderTargetPixels(posOut, 0, 0, texSize, texSize, co.posBuf);
        glCtx.readRenderTargetPixels(velOut, 0, 0, texSize, texSize, co.velBuf);
        const orcaResult = runCrowdOrcaDriveCycle(config, co.posBuf, co.velBuf, texSize, dt, co.supplyData);
        if (orcaResult && orcaResult.corrected > 0) {
          co.supplyTex.needsUpdate = true;
          crowdOrcaSupplyRef.current = { tex: co.supplyTex };
        } else {
          crowdOrcaSupplyRef.current = null;
        }
      } else if (crowdOrcaDriveRef.current) {
        crowdOrcaDriveRef.current = null;
        crowdOrcaSupplyRef.current = null;
      }
      // The state pass inside wrote stateOut; make it next
      // frame's input (only when it actually ran — the tear
      // rule, or Phase BB's glue-break rule).
      if (vellumState && config.gpgpuVellumEnabled
        && ((config.gpgpuVellumTear || 0) > 0
          || ((config.gpgpuVellumGlue || 0) > 0 && (config.gpgpuVellumGlueBreak || 0) > 0))) {
        vellumStatePingIsA.current = !vellumStatePingIsA.current;
      }
      // Component labelling (Phase 19 stage 3, design 3-4-3):
      // in xpbd mode with a live tear rule, read the state +
      // position targets back at most once per 30 frames, BFS
      // the live links on the CPU (labelVellumComponents) and
      // publish the labels into the component texture + the
      // components ref ({id, texelCount, centroid, mass} —
      // Phase 20's rigid-candidate shape). The readback cost
      // is real and is a gate measurement item; the throttle
      // drops first if it proves heavy.
      if (vellumStateOut && vellumComponentTexRef.current
        && config.gpgpuVellumEnabled && config.gpgpuVellumSolverMode === 'xpbd'
        && (config.gpgpuVellumTear || 0) > 0) {
        vellumComponentFrameRef.current += 1;
        if (vellumComponentFrameRef.current % 30 === 1) {
          const count = texSize * texSize;
          if (!vellumComponentStateBufRef.current || vellumComponentStateBufRef.current.length !== count * 4) {
            vellumComponentStateBufRef.current = new Float32Array(count * 4);
          }
          if (!vellumComponentPosBufRef.current || vellumComponentPosBufRef.current.length !== count * 4) {
            vellumComponentPosBufRef.current = new Float32Array(count * 4);
          }
          glCtx.readRenderTargetPixels(vellumStateOut, 0, 0, texSize, texSize, vellumComponentStateBufRef.current);
          glCtx.readRenderTargetPixels(posOut, 0, 0, texSize, texSize, vellumComponentPosBufRef.current);
          const labelled = labelVellumComponents(
            vellumComponentStateBufRef.current,
            texSize,
            config.gpgpuVellumMode === 'shell' ? 1 : config.gpgpuVellumMode === 'strip' ? 2 : 0,
            vellumComponentPosBufRef.current,
            4,
            config.gpgpuVellumMode === 'strip' ? (config.gpgpuVellumStripRows ?? 4) : 0,
          );
          vellumComponentsRef.current = labelled.components;
          const compTex = vellumComponentTexRef.current;
          const data = compTex.image.data as Float32Array;
          const norm = Math.max(1, labelled.count);
          for (let i = 0; i < count; i++) {
            data[i * 4] = labelled.labels[i] / norm;
            data[i * 4 + 1] = labelled.count;
            data[i * 4 + 2] = 0;
            data[i * 4 + 3] = 1;
          }
          compTex.needsUpdate = true;
        }
      }
      // Fracture surface (cloth stage 2): while the key
      // stands over a live mesh supply with tearing on,
      // read the link state + positions back on the same
      // 30-frame cadence and rebuild the ribbon geometry
      // along the cut chains (lib/vellumMeshTearing.ts).
      // The mesh is a plain scene child owned by this
      // block; it is removed and disposed as soon as the
      // condition stops holding.
      const fractureLive = config.gpgpuVellumFractureSurface
        && !!vellumMeshRef.current
        && config.gpgpuVellumEnabled && config.gpgpuVellumSolverMode === 'xpbd'
        && (config.gpgpuVellumTear || 0) > 0;
      if (fractureLive && vellumMeshRef.current) {
        fractureFrameRef.current += 1;
        if (fractureFrameRef.current % 30 === 1) {
          const bundle = vellumMeshRef.current;
          const linkCount = bundle.links.length;
          const stateRT = bundle.statePing.isA ? bundle.stateA : bundle.stateB;
          if (!fractureStateBufRef.current || fractureStateBufRef.current.length !== bundle.linkWidth * bundle.linkHeight * 4) {
            fractureStateBufRef.current = new Float32Array(bundle.linkWidth * bundle.linkHeight * 4);
          }
          if (!fracturePosBufRef.current || fracturePosBufRef.current.length !== texSize * texSize * 4) {
            fracturePosBufRef.current = new Float32Array(texSize * texSize * 4);
          }
          glCtx.readRenderTargetPixels(stateRT, 0, 0, bundle.linkWidth, bundle.linkHeight, fractureStateBufRef.current);
          glCtx.readRenderTargetPixels(posOut, 0, 0, texSize, texSize, fracturePosBufRef.current);
          if (!fractureAliveBufRef.current || fractureAliveBufRef.current.length < linkCount) {
            fractureAliveBufRef.current = new Float32Array(linkCount);
          }
          const alive = fractureAliveBufRef.current;
          for (let li = 0; li < linkCount; li += 1) {
            alive[li] = fractureStateBufRef.current[li * 4];
          }
          if (!fracturePackBufRef.current || fracturePackBufRef.current.length < bundle.vertexCount * 3) {
            fracturePackBufRef.current = new Float32Array(bundle.vertexCount * 3);
          }
          const positions = fracturePackBufRef.current;
          for (let v = 0; v < bundle.vertexCount; v += 1) {
            positions[v * 3] = fracturePosBufRef.current[v * 4];
            positions[v * 3 + 1] = fracturePosBufRef.current[v * 4 + 1];
            positions[v * 3 + 2] = fracturePosBufRef.current[v * 4 + 2];
          }
          if (!fractureScratchRef.current) {
            fractureScratchRef.current = createFractureSurfaceScratch();
          }
          const surface = buildFractureSurfaceInto(
            fractureScratchRef.current,
            bundle.links, bundle.indices, positions, alive, bundle.vertexCount,
          );
          if (!fractureMeshRef.current) {
            const mesh = new THREE.Mesh(
              new THREE.BufferGeometry(),
              new THREE.MeshBasicMaterial({ color: 0xe8e8e8, side: THREE.DoubleSide }),
            );
            mesh.frustumCulled = false;
            fractureMeshRef.current = mesh;
            scene.add(mesh);
          }
          const mesh = fractureMeshRef.current;
          const geometry = mesh.geometry as THREE.BufferGeometry;
          // HOTSPOT-19: reuse the existing attributes in place
          // while their arrays are big enough (write + needsUpdate
          // + draw range for the live prefix). Only when the
          // surface outgrows an array is a new attribute created,
          // and the replaced attribute is disposed explicitly so
          // its GPU buffer is released instead of leaking.
          const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
          if (posAttr && posAttr.array.length >= surface.positionCount) {
            (posAttr.array as Float32Array).set(surface.positions);
            posAttr.needsUpdate = true;
          } else {
            const nextPos = new THREE.BufferAttribute(surface.positions.slice(), 3);
            geometry.setAttribute('position', nextPos);
            if (posAttr) posAttr.dispose();
          }
          const idxAttr = geometry.getIndex();
          if (idxAttr && idxAttr.array.length >= surface.indexCount) {
            (idxAttr.array as Uint32Array).set(surface.indices);
            idxAttr.needsUpdate = true;
          } else {
            const nextIdx = new THREE.BufferAttribute(surface.indices.slice(), 1);
            geometry.setIndex(nextIdx);
            if (idxAttr) idxAttr.dispose();
          }
          geometry.setDrawRange(0, surface.indexCount);
          mesh.visible = surface.indexCount > 0;
        }
      } else if (fractureMeshRef.current) {
        scene.remove(fractureMeshRef.current);
        fractureMeshRef.current.geometry.dispose();
        (fractureMeshRef.current.material as THREE.Material).dispose();
        fractureMeshRef.current = null;
        fractureFrameRef.current = 0;
      }
    }

    // Pyro grid (Phase CA, WebGL path only — the WebGPU compute
    // backend has no grid solver; round-2 spec: while WebGPU is
    // active the grid is ineffective). Phase CB couples it both
    // ways out: the particle coupling reads the previous step
    // (filled before runSimulationPasses above), and the fog
    // feed below publishes this step's scalar field. It steps
    // here, after routing is resolved, with the frame's dt.
    if (!routing.useWebGPU && config.gpgpuPyroGridEnabled && pyroGridRef.current && simMeshRef.current) {
      beginWebGL2Span('webgl2.pyro');
      // V7 案3 (supply-side shared collider resolution): resolves any
      // colliderRef entries in gpgpuPyroSources against the analytic SDF
      // definition or shared baked distance grids (Mesh SDF / SDF expr) into
      // normalised domain coordinates, leaving the solver untouched.
      const resolvedPyroSources = resolvePyroSourcesForSupply(simConfig.gpgpuPyroSources, {
        gpgpuBounceRadius: simConfig.gpgpuBounceRadius,
        gpgpuSdfX: simConfig.gpgpuSdfX,
        gpgpuSdfY: simConfig.gpgpuSdfY,
        gpgpuSdfZ: simConfig.gpgpuSdfZ,
        gpgpuSdfSize: simConfig.gpgpuSdfSize,
        worldScale: meshSdfWorldScale(simConfig),
        getMeshSdfGrid: () => {
          if (!(simConfig.gpgpuMorphObjSource || '').trim()) return null;
          const data = getMeshSdfCollider(
            simConfig.gpgpuMeshSdfEnabled ? simConfig : { ...simConfig, gpgpuMeshSdfEnabled: true },
          );
          return data ? data.grid : null;
        },
        getSdfExprGrid: () => {
          if (!(simConfig.gpgpuSdfExprSource || '').trim()) return null;
          const data = getSdfExpressionCollider(
            simConfig.gpgpuSdfExprEnabled ? simConfig : { ...simConfig, gpgpuSdfExprEnabled: true },
          );
          return data ? data.grid : null;
        },
      });
      const pyroPassConfig = resolvedPyroSources === simConfig.gpgpuPyroSources
        ? simConfig
        : { ...simConfig, gpgpuPyroSources: resolvedPyroSources };
      runPyroGridPasses({
        config: pyroPassConfig,
        targets: pyroGridRef.current,
        materials: {
          pyroAdvectVelMat,
          pyroAdvectScalarMat,
          pyroForcesVelMat,
          pyroScalarUpdateMat,
          pyroAdvectSpeciesMat,
          pyroSpeciesUpdateMat,
          pyroShapeVelMat,
          pyroUprezMat,
          pyroDivergenceMat,
          pyroJacobiMat,
          pyroSubtractMat,
          pyroCurlMat,
          pyroVorticityForceMat,
          pyroClearMat,
        },
        simMesh: simMeshRef.current,
        gl: glCtx,
        simScene,
        simCamera,
        dt,
      });
      endWebGL2Span();
    }

    // FLIP 3D (Phase 19 stage 2, WebGL path; Phase 26 gave the
    // WebGPU backend its own WGSL solver, stepped inside
    // stepWebGPUCompute — each route steps only its own): steps
    // here, after the Pyro grid, reading the frame-start
    // particle textures (the same state the 2D FLIP layer's
    // P2G reads). The runner no-ops unless the mode is '3d'
    // and targets exist.
    if (!routing.useWebGPU && flip3dRef.current && simMeshRef.current) {
      beginWebGL2Span('webgl2.fluid-flip');
      runFlip3dPasses({
        config: simConfig,
        targets: flip3dRef.current,
        materials: {
          flip3dSplatMat,
          flip3dCompositeMat,
          flip3dPhiMat,
          flip3dPhiAdvectMat,
          flip3dViscosityMat,
          flip3dCurvatureMat,
          flip3dTensionMat,
          flip3dJacobiMat,
          flip3dGuideMat,
          flip3dSubtractMat,
          flip3dCurlMat,
          flip3dVorticityForceMat,
          flip3dClearMat,
          flip3dAtlasCopyMat,
          flip3dAffineMat,
        },
        simMesh: simMeshRef.current,
        gl: glCtx,
        simScene,
        simCamera,
        dt,
        splatPoints: flip3dPoints,
        posTex: posIn.texture,
        velTex: velIn.texture,
        // Ocean guide (U4-6 unit 1): the registered
        // guide supply, or null while the ocean does
        // not stand — the runner's guide stage then
        // does not exist.
        oceanGuide: (() => {
          const tex = getOceanGuideTexture(simConfig);
          return tex ? { texture: tex, extent: resolveOceanParams(simConfig).extent } : null;
        })(),
      });
      endWebGL2Span();
    }

    // FLIP 3D Reseeding (GS-06, live WebGL form): runs at the
    // tail of the step that just completed, inside the same
    // WebGL-route guard. The runner draws nothing while the
    // key is off, while no step completed, on non-opportunity
    // steps and on guard-suppressed opportunities — the
    // default-off path is structurally untouched. On a firing
    // frame the reseated state is written into this frame's
    // posIn/velIn targets; the locals are re-pointed at them
    // so the rest of the frame (diag publication included)
    // sees the reseated state, and the frame-end flip below
    // is skipped so the next frame reads it as its input.
    if (!routing.useWebGPU && flip3dRef.current && simMeshRef.current) {
      const reseedResult = runFlip3dReseedPasses({
        config: simConfig,
        targets: flip3dRef.current,
        materials: {
          flip3dReseedFillMat,
          flip3dReseedCountMat,
          flip3dReseedDeficitMat,
          flip3dReseedTauInitMat,
          flip3dReseedTauMidMat,
          flip3dReseedTauUpdateMat,
          flip3dReseedTauFinalMat,
          flip3dReseedTauCountMat,
          flip3dReseedStateInitMat,
          flip3dReseedPreselectMat,
          flip3dReseedFillSplatMat,
          flip3dReseedFillMarkMat,
          flip3dReseedClaimMat,
          flip3dReseedElectMat,
          flip3dReseedElectResolveMat,
          flip3dReseedAccCountMat,
          flip3dReseedCapInitMat,
          flip3dReseedCapFinalMat,
          flip3dReseedWritePosMat,
          flip3dReseedWriteVelMat,
          flip3dReseedGuardDiffMat,
          flip3dReseedReduceMat,
          flip3dReseedCopyMat,
        },
        simMesh: simMeshRef.current,
        gl: glCtx,
        simScene,
        simCamera,
        splatPoints: flip3dPoints,
        posIn,
        posOut,
        velIn,
        velOut,
        texSize,
      });
      if (reseedResult.fired) {
        posOut = posIn;
        velOut = velIn;
        flipReseeded = true;
      }
    }

    // Fog feed (Phase CB): publish the scalar field the fog
    // layers sample. Cleared whenever the grid did not step
    // this frame (disabled, WebGPU session, or no targets), so
    // a stale field can never linger into a grid-off frame.
    if (pyroFeedRef) {
      const feedTargets = pyroGridRef.current;
      if (!routing.useWebGPU && config.gpgpuPyroGridEnabled && feedTargets && feedTargets.framesStepped > 0) {
        // Uprez (U7-4 V9): while the uprez key is on and the
        // set carries the fine target, the feed publishes the
        // fine field — fog and raymarch both read the feed, so
        // the detail shows on both paths (V9-7). Off, or at a
        // resolution with no step up, the feed publishes the
        // solved coarse field exactly as shipped (G-1).
        const uprezTexture = config.gpgpuPyroUprezEnabled
          ? pyroGridUprezScalarTexture(feedTargets)
          : null;
        const uprezResolution = uprezTexture ? feedTargets.uprezResolution : 0;
        pyroFeedRef.current = {
          texture: uprezTexture ?? pyroGridCurrentScalarTexture(feedTargets),
          resolution: uprezResolution > 0 ? uprezResolution : feedTargets.resolution,
          floatLinear: feedTargets.floatLinear,
        };
      } else if (pyroFeedRef.current.texture) {
        pyroFeedRef.current = EMPTY_PYRO_GRID_FOG_FEED;
      }
    }

    // Owned volume grid (U4-7b): answer a pending request with
    // this step's fields. No request, no readback.
    servePyroVolumeRequests(() => capturePyroVolume(
      glCtx,
      !routing.useWebGPU && config.gpgpuPyroGridEnabled ? pyroGridRef.current : null,
      { halfExtent: simConfig.gpgpuBounceRadius, timeSeconds: timeRef.current },
    ));

    // Flipbook export (U7-4 V11): while a flipbook session is
    // collecting, take one frame per stepsPerFrame steps from
    // the same readback, shaded with the volume system's own
    // resolved settings. No session, no readback — the call
    // returns at once and nothing else changes.
    servePyroFlipbookRequests(() => capturePyroVolume(
      glCtx,
      !routing.useWebGPU && config.gpgpuPyroGridEnabled ? pyroGridRef.current : null,
      { halfExtent: simConfig.gpgpuBounceRadius, timeSeconds: timeRef.current },
    ), dt, () => ({
      densityScale: clampPyroVolumeDensity(config.gpgpuPyroVolumeDensity),
      phaseG: config.gpgpuPyroVolumePhaseG,
      multiScatter: config.gpgpuPyroVolumeMultiScatter,
      shadowSteps: clampPyroVolumeShadowSteps(config.gpgpuPyroVolumeShadowSteps),
      lightDir: normalizeLightDir(config.gpgpuLightDirX, config.gpgpuLightDirY, config.gpgpuLightDirZ),
    }));

    // Whitewater (Phase BC, WebGL path only — the WebGPU compute
    // backend has no foam pool, and its draw material simply never
    // activates). Reads the field texture the fluid pass produced
    // this frame (the projected FLIP field) and the foam pool's
    // own ping-pong pair; foam never writes back into the field.
    if (!routing.useWebGPU && config.gpgpuWhitewaterEnabled && config.gpgpuFluidEnabled && config.gpgpuFlipEnabled && wwRtRef.current && simMeshRef.current) {
      // Phase DL: read the field through the fluid pass's
      // resolved final-field target — with vorticity
      // confinement on, the projected field lands outside the
      // ping target the legacy resolution below would pick.
      const fluidTex = fluidFinalTargetRef.current?.texture
        ?? (fluidPingIsA.current ? fluidRTARef.current : fluidRTBRef.current)?.texture ?? null;
      if (fluidTex) {
        const wwTargets = resolvePingPongTargets(wwRtRef.current, wwPingIsA.current);
        beginWebGL2Span('webgl2.aux');
        runWhitewaterSimulationPasses({
          config: simConfig,
          dt,
          time: timeRef.current,
          simMesh: simMeshRef.current,
          gl: glCtx,
          simScene,
          simCamera,
          fluidTex,
          wwPosIn: wwTargets.posIn,
          wwPosOut: wwTargets.posOut,
          wwVelIn: wwTargets.velIn,
          wwVelOut: wwTargets.velOut,
          wwVelMat,
          wwPosMat,
          ww3VelMat,
          ww3PosMat,
          flip3dTargets: flip3dRef.current,
        });
        endWebGL2Span();
        wwPingIsA.current = !wwPingIsA.current;
        wwDrawMat.uniforms.uWwPosTex.value = wwTargets.posOut.texture;
        wwDrawMat.uniforms.uWwVelTex.value = wwTargets.velOut.texture;
        wwDrawMat.uniforms.uOpacity.value = config.gpgpuOpacity;
        wwDrawMat.uniforms.uWwSize.value = config.gpgpuWhitewaterSize;
        wwDrawMat.blending = config.gpgpuBlendMode === 'normal' ? THREE.NormalBlending : THREE.AdditiveBlending;
      }
    }

    // Whitewater separation (#465, WebGL path only, 3D mode
    // only): the splash and mist pools step against the same
    // FLIP3D grid / phi the foam 3D branch just read. Gated on
    // the separation key; each population's own enable key
    // decides whether its bundle is passed at all. With the
    // separation off, nothing here runs and the foam system
    // above is the whole whitewater story, as before.
    if (!routing.useWebGPU && config.gpgpuWhitewaterEnabled && config.gpgpuWhitewaterSeparationEnabled && config.gpgpuFluidEnabled && config.gpgpuFlipEnabled && config.gpgpuFlipMode === '3d' && flip3dRef.current && flip3dRef.current.framesStepped > 0 && flip3dRef.current.phiTexture && simMeshRef.current) {
      const splashTargets = config.gpgpuWhitewaterSplashEnabled && wwSplashRtRef.current
        ? resolvePingPongTargets(wwSplashRtRef.current, wwSplashPingIsA.current)
        : null;
      const mistTargets = config.gpgpuWhitewaterMistEnabled && wwMistRtRef.current
        ? resolvePingPongTargets(wwMistRtRef.current, wwMistPingIsA.current)
        : null;
      if (splashTargets || mistTargets) {
        beginWebGL2Span('webgl2.aux');
        runWhitewaterSeparationPasses({
          config: simConfig,
          dt,
          time: timeRef.current,
          simMesh: simMeshRef.current,
          gl: glCtx,
          simScene,
          simCamera,
          flip3dTargets: flip3dRef.current,
          splash: splashTargets ? {
            posIn: splashTargets.posIn,
            posOut: splashTargets.posOut,
            velIn: splashTargets.velIn,
            velOut: splashTargets.velOut,
            velMat: wwsVelMat,
            posMat: wwsPosMat,
          } : null,
          mist: mistTargets ? {
            posIn: mistTargets.posIn,
            posOut: mistTargets.posOut,
            velIn: mistTargets.velIn,
            velOut: mistTargets.velOut,
            velMat: wwmVelMat,
            posMat: wwmPosMat,
          } : null,
        });
        endWebGL2Span();
        if (splashTargets) {
          wwSplashPingIsA.current = !wwSplashPingIsA.current;
          wwsDrawMat.uniforms.uWwPosTex.value = splashTargets.posOut.texture;
          wwsDrawMat.uniforms.uWwVelTex.value = splashTargets.velOut.texture;
          wwsDrawMat.uniforms.uOpacity.value = config.gpgpuOpacity;
          wwsDrawMat.uniforms.uWwSize.value = config.gpgpuWhitewaterSplashSize;
          wwsDrawMat.blending = config.gpgpuBlendMode === 'normal' ? THREE.NormalBlending : THREE.AdditiveBlending;
        }
        if (mistTargets) {
          wwMistPingIsA.current = !wwMistPingIsA.current;
          wwmDrawMat.uniforms.uWwPosTex.value = mistTargets.posOut.texture;
          wwmDrawMat.uniforms.uWwVelTex.value = mistTargets.velOut.texture;
          // Mist is faint by design: 60% of the scene opacity.
          wwmDrawMat.uniforms.uOpacity.value = config.gpgpuOpacity * 0.6;
          wwmDrawMat.uniforms.uWwSize.value = config.gpgpuWhitewaterMistSize;
          wwmDrawMat.blending = config.gpgpuBlendMode === 'normal' ? THREE.NormalBlending : THREE.AdditiveBlending;
        }
      }
    }

    // Whitewater groups (unit U4-5): the bubble and spray
    // pools that complete the three-group separation (Foam /
    // Bubble / Spray). Same gate shape as the #465 separation
    // block above, with the groups master key in place of the
    // separation one; each group's Enabled key decides whether
    // its bundle is passed at all. With the groups key off,
    // nothing here runs and foam plus the #465 separation are
    // the whole whitewater story, as before.
    if (!routing.useWebGPU && config.gpgpuWhitewaterEnabled && config.gpgpuWhitewaterGroupsEnabled && config.gpgpuFluidEnabled && config.gpgpuFlipEnabled && config.gpgpuFlipMode === '3d' && flip3dRef.current && flip3dRef.current.framesStepped > 0 && flip3dRef.current.phiTexture && simMeshRef.current) {
      const bubbleTargets = config.gpgpuWhitewaterBubbleEnabled && wwBubbleRtRef.current
        ? resolvePingPongTargets(wwBubbleRtRef.current, wwBubblePingIsA.current)
        : null;
      const sprayTargets = config.gpgpuWhitewaterSprayEnabled && wwSprayRtRef.current
        ? resolvePingPongTargets(wwSprayRtRef.current, wwSprayPingIsA.current)
        : null;
      if (bubbleTargets || sprayTargets) {
        beginWebGL2Span('webgl2.aux');
        runWhitewaterGroupsPasses({
          config: simConfig,
          dt,
          time: timeRef.current,
          simMesh: simMeshRef.current,
          gl: glCtx,
          simScene,
          simCamera,
          flip3dTargets: flip3dRef.current,
          bubble: bubbleTargets ? {
            posIn: bubbleTargets.posIn,
            posOut: bubbleTargets.posOut,
            velIn: bubbleTargets.velIn,
            velOut: bubbleTargets.velOut,
            velMat: wwbVelMat,
            posMat: wwbPosMat,
          } : null,
          spray: sprayTargets ? {
            posIn: sprayTargets.posIn,
            posOut: sprayTargets.posOut,
            velIn: sprayTargets.velIn,
            velOut: sprayTargets.velOut,
            velMat: wwrVelMat,
            posMat: wwrPosMat,
          } : null,
        });
        endWebGL2Span();
        if (bubbleTargets) {
          wwBubblePingIsA.current = !wwBubblePingIsA.current;
          wwbDrawMat.uniforms.uWwPosTex.value = bubbleTargets.posOut.texture;
          wwbDrawMat.uniforms.uWwVelTex.value = bubbleTargets.velOut.texture;
          // Bubbles read through the liquid: 85% of the scene opacity.
          wwbDrawMat.uniforms.uOpacity.value = config.gpgpuOpacity * 0.85;
          wwbDrawMat.uniforms.uWwSize.value = config.gpgpuWhitewaterBubbleSize;
          wwbDrawMat.blending = config.gpgpuBlendMode === 'normal' ? THREE.NormalBlending : THREE.AdditiveBlending;
        }
        if (sprayTargets) {
          wwSprayPingIsA.current = !wwSprayPingIsA.current;
          wwrDrawMat.uniforms.uWwPosTex.value = sprayTargets.posOut.texture;
          wwrDrawMat.uniforms.uWwVelTex.value = sprayTargets.velOut.texture;
          wwrDrawMat.uniforms.uOpacity.value = config.gpgpuOpacity;
          wwrDrawMat.uniforms.uWwSize.value = config.gpgpuWhitewaterSpraySize;
          wwrDrawMat.blending = config.gpgpuBlendMode === 'normal' ? THREE.NormalBlending : THREE.AdditiveBlending;
        }
      }
    }

    // Aux event emission (B3, WebGL path only — the WebGPU compute
    // backend has no aux pool, and its draw material simply never
    // activates). Reads the main pool's frame-start textures so death
    // and bounce events are located where they happened this frame.
    // Trail mechanism (stage 4, S6): the block also runs
    // while the Aux-type trail drives the pool at
    // gpgpuAuxMode 'none' (trailAuxActive), and the draw
    // material sync below follows the same condition.
    if (!routing.useWebGPU && (auxLevelMode(config, 1) !== 'none' || trailAuxActive(config)) && auxRtRef.current && simMeshRef.current) {
      const auxTargets = resolvePingPongTargets(auxRtRef.current, auxPingIsA.current);
      beginWebGL2Span('webgl2.aux');
      // Birth-assignment tag (U3-6b, D7): rewrite the tag
      // from the frame-start main position texture (posIn —
      // the same texture the Aux passes read below) BEFORE
      // the Aux passes run, flip the tag ping-pong here, and
      // hand the Aux passes the updated incarnation (the
      // write side's texture) as mainBirthTagTex.
      let mainBirthTagTex: THREE.Texture | null = null;
      if (birthTagRtRef.current && spawnOrderTexRef.current) {
        const tagIn = birthTagPingIsA.current ? birthTagRtRef.current.tagA : birthTagRtRef.current.tagB;
        const tagOut = birthTagPingIsA.current ? birthTagRtRef.current.tagB : birthTagRtRef.current.tagA;
        runAuxBirthTagUpdate({
          gl: glCtx,
          simMesh: simMeshRef.current,
          simScene,
          simCamera,
          auxBirthTagMat,
          tagOut,
          prevBirthTagTex: tagIn.texture,
          mainPosTex: posIn.texture,
          spawnOrderTex: spawnOrderTexRef.current,
          dt,
          ageEnabled: simConfig.gpgpuAgeEnabled,
        });
        birthTagPingIsA.current = !birthTagPingIsA.current;
        mainBirthTagTex = tagOut.texture;
      }
      runAuxSimulationPasses({
        config: simConfig,
        texSize,
        dt,
        time: timeRef.current,
        simMesh: simMeshRef.current,
        gl: glCtx,
        simScene,
        simCamera,
        mainPosTex: posIn.texture,
        mainVelTex: velIn.texture,
        mainBirthTagTex,
        auxPosIn: auxTargets.posIn,
        auxPosOut: auxTargets.posOut,
        auxVelIn: auxTargets.velIn,
        auxVelOut: auxTargets.velOut,
        auxVelMat,
        auxPosMat,
        // Grammar connection (1D-3): the REP's latest output
        // of this frame (held between interval evaluations),
        // sampled by the ruleSpawn variant's event test. Null
        // while no live rule has run — no pulse, no spawns.
        mainRuleTex: ruleLiveTexture,
        // Spawn inheritance (1D-1): the target exists only
        // while the slots key is on; the attribute texture is
        // the same current one the sim itself consumes.
        inherit: auxInheritRtRef.current
          ? { target: auxInheritRtRef.current, mat: auxInheritMat, mainAttrTex: simAttrTex }
          : null,
        // Lineage (GS-03 gap 1, stage A): the target exists
        // only while the lineage key is on; the REP texture
        // is the same latest output the ruleSpawn variant
        // samples.
        lineage: auxLineageRtRef.current
          ? { target: auxLineageRtRef.current, mat: auxLineageMat, mainRepTex: ruleLiveTexture }
          : null,
        // Aux REP seed (GS-03 gap 1, stage B): writes this
        // frame's birth snapshots into the level's Aux REP
        // read target, right after the lineage write.
        repSeed: auxRepPassRef.current
          ? {
            memberMat: auxRepPassRef.current.memberSeedMaterial(auxRepSeedMat),
            target: auxRepPassRef.current.readTarget, mat: auxRepSeedMat,
            mainRepTex: ruleLiveTexture,
            // U7-7 P-3: the child enters the parent's group.
            member: auxRepPassRef.current.memberReadTarget
              ? { target: auxRepPassRef.current.memberReadTarget, mainMemberTex: ruleEvalPassRef.current?.memberTexture ?? null }
              : null,
          }
          : null,
      });
      endWebGL2Span();
      auxPingIsA.current = !auxPingIsA.current;
      // Aux-side REP evaluation (GS-03 unit 2, stage B):
      // this level's second instance steps on the REP
      // cadence, over the level's fresh outputs; the age
      // normaliser is the level's life (the trail-resolved
      // life while the trail drives the pool, exactly the
      // velocity pass's uAuxLife).
      runAuxRepEvaluation(
        auxRepPassRef.current,
        auxInheritRtRef.current?.texture ?? auxRepZeroTexture(),
        auxTargets.posOut.texture,
        auxTargets.velOut.texture,
        trailAuxActive(simConfig) ? resolveTrailAuxLifeSeconds(simConfig) : auxLevel1(simConfig).life,
      );
      auxDrawMat.uniforms.uAuxPosTex.value = auxTargets.posOut.texture;
      auxDrawMat.uniforms.uAuxVelTex.value = auxTargets.velOut.texture;
      if (auxDrawMat.uniforms.uAuxInheritTex && auxInheritRtRef.current) {
        auxDrawMat.uniforms.uAuxInheritTex.value = auxInheritRtRef.current.texture;
      }
      if (auxDrawMat.uniforms.uAuxInheritColor) {
        auxDrawMat.uniforms.uAuxInheritColor.value = config.gpgpuAuxInheritColor;
      }
      // Lineage cohort colour (GS-03 consumer side, A5):
      // point the draw at this level's lineage target and
      // sync the cohort mix (guarded writes, same contract
      // as the inheritance pair above).
      if (auxDrawMat.uniforms.uAuxLineageTex && auxLineageRtRef.current) {
        auxDrawMat.uniforms.uAuxLineageTex.value = auxLineageRtRef.current.texture;
      }
      if (auxDrawMat.uniforms.uAuxLineageColor) {
        auxDrawMat.uniforms.uAuxLineageColor.value = config.gpgpuAuxLineageColor;
      }
      if (auxDrawMat.uniforms.uAuxInheritSlotMix) {
        auxDrawMat.uniforms.uAuxInheritSlotMix.value.set(
          config.gpgpuAuxInheritSlot0Mix, config.gpgpuAuxInheritSlot1Mix, config.gpgpuAuxInheritSlot2Mix);
      }
      // Child colour (Phase Q): an explicit child colour wins; the
      // empty default inherits the parent (main pool) colour exactly
      // as before.
      // U3-6a: level-1 colour / size from the plan's level 1; with no
      // plan level 1 (trail-driven at mode 'none') auxLevel1 yields the
      // legacy gpgpuAuxColor / gpgpuAuxSize, exactly as before.
      const auxLevel1View = auxLevel1(config);
      auxDrawMat.uniforms.uColor.value.setStyle(auxLevel1View.color ? auxLevel1View.color : config.gpgpuColor);
      auxDrawMat.uniforms.uOpacity.value = config.gpgpuOpacity;
      auxDrawMat.uniforms.uAuxSize.value = auxLevel1View.size;
      auxDrawMat.blending = config.gpgpuBlendMode === 'normal' ? THREE.NormalBlending : THREE.AdditiveBlending;
      syncAuxShadowMapUniforms(auxDrawMat, config);
      auxDrawGeo.setDrawRange(0, Math.max(0, Math.min(16384, Math.round(config.gpgpuAuxCount))));

      // Aux chain (Phase W1): levels 2 and 3 run the same two-pass
      // machinery against the previous level's frame-start textures
      // (auxTargets / aux2Targets inputs), so every level locates
      // its events where they happened this frame. Level params and
      // gating come from lib/auxChain.ts; a level whose pool is not
      // allocated (depth lowered mid-session) is simply skipped.
      const chainLevels = resolveAuxLevelPlan(simConfig).levels;
      const chainSrcCount = Math.max(0, Math.min(16384, Math.round(config.gpgpuAuxCount)));
      const level2 = chainLevels.find((l) => l.level === 2);
      if (level2 && aux2RtRef.current && simMeshRef.current) {
        const aux2Targets = resolvePingPongTargets(aux2RtRef.current, aux2PingIsA.current);
        beginWebGL2Span('webgl2.aux');
        runAuxChainSimulationPasses({
          config: simConfig,
          dt,
          time: timeRef.current,
          simMesh: simMeshRef.current,
          gl: glCtx,
          simScene,
          simCamera,
          level: level2,
          srcPosTex: auxTargets.posIn.texture,
          srcVelTex: auxTargets.velIn.texture,
          srcCount: chainSrcCount,
          auxPosIn: aux2Targets.posIn,
          auxPosOut: aux2Targets.posOut,
          auxVelIn: aux2Targets.velIn,
          auxVelOut: aux2Targets.velOut,
          auxChainVelMat,
          auxChainPosMat,
          // Spawn inheritance (1D-1): copies level 1's
          // inheritance texels into this level's target.
          inherit: aux2InheritRtRef.current && auxInheritRtRef.current
            ? { target: aux2InheritRtRef.current, mat: auxChainInheritMat, srcInheritTex: auxInheritRtRef.current.texture }
            : null,
          // Lineage (GS-03 gap 1, stage A): propagates
          // level 1's lineage texels into this level's target.
          lineage: aux2LineageRtRef.current && auxLineageRtRef.current
            ? { target: aux2LineageRtRef.current, mat: auxChainLineageMat, srcLineageTex: auxLineageRtRef.current.texture }
            : null,
          // Aux REP seed (GS-03 gap 1, stage B): the seed
          // state propagates from level 1's lineage texture,
          // exactly as this level's lineage write reads it.
          repSeed: aux2RepPassRef.current && auxLineageRtRef.current
            ? {
              memberMat: aux2RepPassRef.current.memberSeedMaterial(auxChainRepSeedMat),
              target: aux2RepPassRef.current.readTarget, mat: auxChainRepSeedMat,
              srcLineageTex: auxLineageRtRef.current.texture,
              member: aux2RepPassRef.current.memberReadTarget
                ? { target: aux2RepPassRef.current.memberReadTarget, srcMemberTex: auxRepPassRef.current?.memberTexture ?? null }
                : null,
            }
            : null,
        });
        endWebGL2Span();
        aux2PingIsA.current = !aux2PingIsA.current;
        // Aux-side REP evaluation (GS-03 unit 2, stage B).
        runAuxRepEvaluation(
          aux2RepPassRef.current,
          aux2InheritRtRef.current?.texture ?? auxRepZeroTexture(),
          aux2Targets.posOut.texture,
          aux2Targets.velOut.texture,
          level2.life,
        );
        aux2DrawMat.uniforms.uAuxPosTex.value = aux2Targets.posOut.texture;
        aux2DrawMat.uniforms.uAuxVelTex.value = aux2Targets.velOut.texture;
        if (aux2DrawMat.uniforms.uAuxInheritTex && aux2InheritRtRef.current) {
          aux2DrawMat.uniforms.uAuxInheritTex.value = aux2InheritRtRef.current.texture;
        }
        if (aux2DrawMat.uniforms.uAuxInheritColor) {
          aux2DrawMat.uniforms.uAuxInheritColor.value = config.gpgpuAuxInheritColor;
        }
        if (aux2DrawMat.uniforms.uAuxLineageTex && aux2LineageRtRef.current) {
          aux2DrawMat.uniforms.uAuxLineageTex.value = aux2LineageRtRef.current.texture;
        }
        if (aux2DrawMat.uniforms.uAuxLineageColor) {
          aux2DrawMat.uniforms.uAuxLineageColor.value = config.gpgpuAuxLineageColor;
        }
        if (aux2DrawMat.uniforms.uAuxInheritSlotMix) {
          aux2DrawMat.uniforms.uAuxInheritSlotMix.value.set(
            config.gpgpuAuxInheritSlot0Mix, config.gpgpuAuxInheritSlot1Mix, config.gpgpuAuxInheritSlot2Mix);
        }
        aux2DrawMat.uniforms.uColor.value.setStyle(resolveAuxLevelColor(config, 2));
        aux2DrawMat.uniforms.uOpacity.value = config.gpgpuOpacity;
        aux2DrawMat.uniforms.uAuxSize.value = level2.size;
        syncAuxShadowMapUniforms(aux2DrawMat, config);
        aux2DrawMat.blending = auxDrawMat.blending;

        const level3 = chainLevels.find((l) => l.level === 3);
        if (level3 && aux3RtRef.current && simMeshRef.current) {
          const aux3Targets = resolvePingPongTargets(aux3RtRef.current, aux3PingIsA.current);
          beginWebGL2Span('webgl2.aux');
          runAuxChainSimulationPasses({
            config: simConfig,
            dt,
            time: timeRef.current,
            simMesh: simMeshRef.current,
            gl: glCtx,
            simScene,
            simCamera,
            level: level3,
            srcPosTex: aux2Targets.posIn.texture,
            srcVelTex: aux2Targets.velIn.texture,
            srcCount: chainSrcCount,
            auxPosIn: aux3Targets.posIn,
            auxPosOut: aux3Targets.posOut,
            auxVelIn: aux3Targets.velIn,
            auxVelOut: aux3Targets.velOut,
            auxChainVelMat,
            auxChainPosMat,
            // Spawn inheritance (1D-1): copies level 2's
            // inheritance texels into this level's target.
            inherit: aux3InheritRtRef.current && aux2InheritRtRef.current
              ? { target: aux3InheritRtRef.current, mat: auxChainInheritMat, srcInheritTex: aux2InheritRtRef.current.texture }
              : null,
            // Lineage (GS-03 gap 1, stage A): propagates
            // level 2's lineage texels into this level's target.
            lineage: aux3LineageRtRef.current && aux2LineageRtRef.current
              ? { target: aux3LineageRtRef.current, mat: auxChainLineageMat, srcLineageTex: aux2LineageRtRef.current.texture }
              : null,
            // Aux REP seed (GS-03 gap 1, stage B): the seed
            // state propagates from level 2's lineage texture.
            repSeed: aux3RepPassRef.current && aux2LineageRtRef.current
              ? {
                memberMat: aux3RepPassRef.current.memberSeedMaterial(auxChainRepSeedMat),
                target: aux3RepPassRef.current.readTarget, mat: auxChainRepSeedMat,
                srcLineageTex: aux2LineageRtRef.current.texture,
                member: aux3RepPassRef.current.memberReadTarget
                  ? { target: aux3RepPassRef.current.memberReadTarget, srcMemberTex: aux2RepPassRef.current?.memberTexture ?? null }
                  : null,
              }
              : null,
          });
          endWebGL2Span();
          aux3PingIsA.current = !aux3PingIsA.current;
          // Aux-side REP evaluation (GS-03 unit 2, stage B).
          runAuxRepEvaluation(
            aux3RepPassRef.current,
            aux3InheritRtRef.current?.texture ?? auxRepZeroTexture(),
            aux3Targets.posOut.texture,
            aux3Targets.velOut.texture,
            level3.life,
          );
          aux3DrawMat.uniforms.uAuxPosTex.value = aux3Targets.posOut.texture;
          aux3DrawMat.uniforms.uAuxVelTex.value = aux3Targets.velOut.texture;
          if (aux3DrawMat.uniforms.uAuxInheritTex && aux3InheritRtRef.current) {
            aux3DrawMat.uniforms.uAuxInheritTex.value = aux3InheritRtRef.current.texture;
          }
          if (aux3DrawMat.uniforms.uAuxInheritColor) {
            aux3DrawMat.uniforms.uAuxInheritColor.value = config.gpgpuAuxInheritColor;
          }
          if (aux3DrawMat.uniforms.uAuxLineageTex && aux3LineageRtRef.current) {
            aux3DrawMat.uniforms.uAuxLineageTex.value = aux3LineageRtRef.current.texture;
          }
          if (aux3DrawMat.uniforms.uAuxLineageColor) {
            aux3DrawMat.uniforms.uAuxLineageColor.value = config.gpgpuAuxLineageColor;
          }
          if (aux3DrawMat.uniforms.uAuxInheritSlotMix) {
            aux3DrawMat.uniforms.uAuxInheritSlotMix.value.set(
              config.gpgpuAuxInheritSlot0Mix, config.gpgpuAuxInheritSlot1Mix, config.gpgpuAuxInheritSlot2Mix);
          }
          aux3DrawMat.uniforms.uColor.value.setStyle(resolveAuxLevelColor(config, 3));
          aux3DrawMat.uniforms.uOpacity.value = config.gpgpuOpacity;
          aux3DrawMat.uniforms.uAuxSize.value = level3.size;
          syncAuxShadowMapUniforms(aux3DrawMat, config);
          aux3DrawMat.blending = auxDrawMat.blending;
        }
      }
      // Aux-side REP cadence (GS-03 unit 2, stage B): one
      // count per frame the Aux pool ran — the evaluations
      // above share the REP's interval over this counter.
      auxRepFrameRef.current += 1;
    }

    // Progressive repair (PERF31): the pool form's sort runs
    // through the repair driver, which reuses the previous
    // frame's order when its camera / exact-check conditions
    // hold and delegates to the stock full sort otherwise.
    // The columns form's own call below keeps the stock pass.
    if (!sortRepairDriverRef.current) sortRepairDriverRef.current = createSortRepairDriver();
    beginWebGL2Span('webgl2.sort');
    const finalSortTex = runDepthSortPassProgressive({
      config,
      gl: glCtx,
      camera,
      simScene,
      simCamera,
      simMesh: simMeshRef.current,
      posTexture: posOut.texture,
      texSize,
      sortRTA: sortRTARef.current,
      sortRTB: sortRTBRef.current,
      sortDepthMat,
      bitonicMat,
      // Splat draw (Layer 1 WP7 Phase C2): splats consume the
      // sort texture unconditionally, so the pass is forced
      // while the splat key is on (the key defaults off, so
      // the legacy condition's value is unchanged otherwise).
      forceSort: config.gpgpuSplatEnabled,
    }, sortRepairDriverRef.current);
    endWebGL2Span();

    // Splat columns sort (Layer 1 WP7 Phase C3): while the
    // splat input form is the independent column data, the
    // depth sort runs once more over the columns centre
    // texture — the same pass, with the columns sort grid /
    // targets / depth material from the draw assets (see
    // lib/gpgpuSplatColumns.ts for why the grid is its own).
    // Null in every other configuration, and the supply then
    // keeps the pool bindings exactly.
    let splatColumnsSortTex: ReturnType<typeof runDepthSortPass> = null;
    if (
      assets.splatColumnsForm === 'columns'
      && assets.splatColumnsTextures && assets.splatColumnsSortRTs && assets.splatColumnsSortDepthMat
    ) {
      beginWebGL2Span('webgl2.sort');
      splatColumnsSortTex = runDepthSortPass({
        config,
        gl: glCtx,
        camera,
        simScene,
        simCamera,
        simMesh: simMeshRef.current,
        posTexture: assets.splatColumnsTextures.centerTex,
        texSize: assets.splatColumnsSortTexSize,
        sortRTA: assets.splatColumnsSortRTs.a,
        sortRTB: assets.splatColumnsSortRTs.b,
        sortDepthMat: assets.splatColumnsSortDepthMat,
        bitonicMat,
        forceSort: true,
      });
      endWebGL2Span();
    }

    pushTrailFrame({
      config,
      gl: glCtx,
      simScene,
      simCamera,
      simMesh: simMeshRef.current,
      blitMat,
      trailRTs,
      trailHead,
      posTexture: posOut.texture,
    });

    glCtx.setRenderTarget(null);

    // HOTSPOT-02: size the readback by its mounted consumers
    // (lib/gpgpuReadbackPlan). SmoothTube alone needs only the
    // leading rows; Metaball keeps the full readback; with
    // neither consumer the call is skipped entirely. The
    // returned count bounds the ring shift below to the slots
    // this frame actually refreshed.
    // HS02-METABALL: under the 'compact' plan the refreshed
    // slots are the SmoothTube prefix plus the Metaball sample
    // set — not a leading range — so the exact covered set is
    // received through `readbackCoverage` and the ring shift
    // below iterates it instead of the leading range.
    const readbackCoverage: ParticleReadbackCoverage = { indices: null };
    const readbackCoveredParticles = readbackParticlePositions({
      routing,
      gl: glCtx,
      posOut,
      texSize,
      posReadbackRef,
      need: {
        smoothTubeCount: config.gpgpuSmoothTubeEnabled ? config.gpgpuSmoothTubeCount : undefined,
        metaballParticleLimit: config.gpgpuMetaballEnabled ? config.gpgpuMetaballParticleLimit : undefined,
      },
      coverage: readbackCoverage,
    });

    // Ring (attractor space mode): the readback feeds only the
    // CPU draw paths (SmoothTube, metaballs), so it gets the
    // same draw-side -z offset as the shader paths. The readback
    // above fully rewrites the buffer from the GPU whenever it
    // runs, so this never accumulates; the PLY capture below
    // uses its own buffer and keeps the true positions.
    // HOTSPOT-02: under a partial (prefix) readback only the
    // covered leading slots were rewritten this frame, so the
    // shift is bounded to them — shifting the stale tail would
    // accumulate there, and no consumer reads it in that mode.
    // Under the full readback the bound is the whole buffer,
    // exactly as before.
    if (
      config.gpgpuAttractorEnabled &&
      config.gpgpuAttractorSpaceMode === 'ring' &&
      routing.readbackMode === 'webgl-readback' &&
      posReadbackRef?.current
    ) {
      const buf = posReadbackRef.current;
      if (readbackCoverage.indices) {
        // HS02-METABALL: 'compact' refreshed exactly this set
        // (prefix + strided samples); shift those slots once
        // each and no others, so stale slots never accumulate
        // the shift — the same invariant HOTSPOT-02's leading-
        // range bound maintains for the other plans.
        const covered = readbackCoverage.indices;
        for (let n = 0; n < covered.length; n++) buf[covered[n] * 4 + 2] -= ATTRACTOR_RING_Z_SHIFT;
      } else {
        const coveredLength = Math.min(buf.length, readbackCoveredParticles * 4);
        for (let i = 2; i < coveredLength; i += 4) buf[i] -= ATTRACTOR_RING_Z_SHIFT;
      }
    }

    // CGROUP-C5-METABALL-HOLD-CAP: publish the metaball hold
    // feed for this stepped frame, now that the readback
    // buffer holds the frame's final content. Σ|dt| grows by
    // the frame's step; the content epoch advances on any
    // discrete position-content change the displacement bound
    // cannot see — pool re-initialisation / reseed (the
    // runtime targets' identity), an initial-state
    // application (the last-applied record's identity), the
    // FLIP3D reseed, a spawn-generation restart — and on
    // every frame a position path whose dt = 0 neutrality is
    // not certified is active (metaballHoldPathCertified).
    if (metaballHoldRef) {
      const feed = metaballHoldFeedRef.current;
      feed.advancedAbsSec += Math.abs(dt);
      let epochAdvanced = false;
      if (metaballHoldPoolRef.current !== rtRef.current) {
        metaballHoldPoolRef.current = rtRef.current;
        epochAdvanced = true;
      }
      const appliedState = getLastAppliedInitialState();
      if (metaballHoldAppliedRef.current !== appliedState) {
        metaballHoldAppliedRef.current = appliedState;
        epochAdvanced = true;
      }
      if (flipReseeded || spawnEpochChanged) epochAdvanced = true;
      if (!metaballHoldPathCertified(config) || !metaballHoldPathCertified(simConfig)) {
        epochAdvanced = true;
      }
      if (epochAdvanced) feed.contentEpoch += 1;
      metaballHoldRef.current = feed;
    }

    // One-shot point-cloud capture for the PLY export (roadmap Phase 9).
    const capture = pointCloudCaptureRef?.current;
    if (capture?.requested) {
      readbackParticlePositions({
        routing,
        gl: glCtx,
        posOut,
        texSize,
        posReadbackRef: capture.buffer,
        force: true,
      });
      if (capture.buffer.current) {
        capture.texSize = texSize;
        capture.capturedAt = performance.now();
      }
      capture.requested = false;
    }

    // Surface paint (U7-7 B, row 3): hand this frame's positions
    // to the selected receiving surface. Main scene only, and
    // nothing is read back while the keys are off.
    if (stateCacheFrameProviderEnabled && surfacePaintFeedActive(config) && !routing.useWebGPU) {
      surfacePaintFeedRef.current ??= new SurfacePaintParticleFeed();
      surfacePaintFeedRef.current.run({
        config,
        gl: glCtx,
        target: posOut,
        texSize,
        anchor: surfacePaintAnchorRef.current,
        offsetZ: config.gpgpuAttractorEnabled && config.gpgpuAttractorSpaceMode === 'ring' ? -ATTRACTOR_RING_Z_SHIFT : 0,
        dt,
        restarted: flipReseeded || spawnEpochChanged,
      });
    } else {
      surfacePaintFeedRef.current = null;
    }

    // Stage-4 gate fix round 2: publish the same output targets
    // for the motion-blur velocity capture (lib/motionBlur.ts's
    // sim frame store). The capture reads the sim's own targets
    // — the diagnostic AOV's proven route — instead of the draw
    // material's uniforms. Plain assignments; inert while the
    // capture is unmounted (MB off).
    setMotionSimFrameSource({ posTexture: posOut.texture, velTexture: velOut.texture });

    // Phase DH (DA3 path B): publish this frame's targets for the
    // ?diag=1 diagnostic hook. Plain assignments; the hook reads
    // them only when explicitly invoked.
    // Stage-4 gate fix round 4 (G4-5 triage): resolve the Aux
    // ping-pong pair once for the fields below, and read the Aux
    // draw material's currently bound textures, so the published
    // frame also carries both pool sides plus the draw binding's
    // identity against the latest targets (captureAuxPoolProbe).
    // The draw binding is rewritten inside the Aux block above
    // on every frame the pool runs; while the block does not
    // run, this reads whatever was bound last — exactly what
    // the draw would sample.
    const auxDiagTargets = auxRtRef.current
      ? resolvePingPongTargets(auxRtRef.current, auxPingIsA.current)
      : null;
    const auxDrawPosTex = (auxDrawMat.uniforms.uAuxPosTex.value ?? null) as THREE.Texture | null;
    const auxDrawVelTex = (auxDrawMat.uniforms.uAuxVelTex.value ?? null) as THREE.Texture | null;
    // Layer 1 WP12 phase C: publish the liquid solver's
    // resolved scalars for the diag hook's adaptive report
    // (plain assignments, the same discipline as the frame
    // context below; null while the pass does not stand).
    // The rest density mirrors the runner's own resolution
    // (the value liquidPass.run was seeded with).
    if (liquidPassRef.current) {
      const liquidResolved = resolveLiquid(simConfig);
      const liquidPlan = planLiquidSubsteps(dt, liquidResolved);
      diagLiquidRef.current = {
        restDensity: simConfig.gpgpuSphRestDensity ?? 2.0,
        errorTolerance: liquidResolved.errorTolerance,
        frameDt: dt,
        substepCount: liquidPlan.count,
        subDt: liquidPlan.subDt,
        capped: liquidPlan.capped,
        cflEnabled: liquidResolved.cflEnabled,
      };
    } else {
      diagLiquidRef.current = null;
    }
    diagFrameRef.current = {
      posOut,
      velOut,
      texSize,
      ageMax: simConfig.gpgpuAgeMax,
      extent: simConfig.gpgpuBounceRadius,
      // Stage 0 S7 (plan A1): publish the route so the ?diag=1
      // hook's captureState can avoid the frozen WebGL targets
      // on the WebGPU route.
      route: routing.useWebGPU ? 'webgpu' : 'webgl',
      webgpuState: routing.useWebGPU ? webgpuStateRef.current : null,
      webgpuPingIsA: routing.useWebGPU ? webgpuPingIsARef.current : undefined,
      // #479 (D-4): publish whether the liquid solver stands
      // in this frame's config, so the state-cache frame
      // provider can refuse WebGPU-route captures it could
      // not serve whole (see the provider's webgpu branch).
      liquidActive: liquidSolverActive(simConfig),
      ruleLiveTarget: ruleEvalPassRef.current?.currentTarget ?? null,
      contactTarget: contactPassRef.current?.currentTarget ?? null,
      contactSuppressed: contactPassRef.current?.isSuppressed ?? false,
      auxPosLatest: auxDiagTargets ? auxDiagTargets.posIn : null,
      auxVelLatest: auxDiagTargets ? auxDiagTargets.velIn : null,
      auxPosOther: auxDiagTargets ? auxDiagTargets.posOut : null,
      auxVelOther: auxDiagTargets ? auxDiagTargets.velOut : null,
      auxDrawPosTextureUuid: auxDrawPosTex ? auxDrawPosTex.uuid : null,
      auxDrawVelTextureUuid: auxDrawVelTex ? auxDrawVelTex.uuid : null,
      auxDrawPosMatchesLatest:
        auxDrawPosTex && auxDiagTargets ? auxDrawPosTex === auxDiagTargets.posIn.texture : null,
      auxDrawVelMatchesLatest:
        auxDrawVelTex && auxDiagTargets ? auxDrawVelTex === auxDiagTargets.velIn.texture : null,
      // Stage-4 gate fix round 5 (G4-5 triage): the sim
      // clock and the Aux shaders' tick derived from it
      // (floor(time * 60) — the passes filled uTime from
      // this same timeRef value earlier in this frame).
      simTime: timeRef.current,
      simTick: Math.floor(timeRef.current * 60),
      auxInheritTarget: auxInheritRtRef.current ?? null,
      aux2PosLatest: aux2RtRef.current
        ? resolvePingPongTargets(aux2RtRef.current, aux2PingIsA.current).posIn
        : null,
      aux2InheritTarget: aux2InheritRtRef.current ?? null,
      // GS-03 consumer side (A5): the lineage targets (the
      // same RTs the Aux draw materials sample) and the Aux
      // REP passes' current targets, for the diag hook's
      // captureLineageStats. Plain reads of refs the frame
      // already resolved — the publish changes nothing the
      // consumers above read.
      auxLineageTarget: auxLineageRtRef.current ?? null,
      aux2LineageTarget: aux2LineageRtRef.current ?? null,
      aux3LineageTarget: aux3LineageRtRef.current ?? null,
      auxRepTarget: auxRepPassRef.current?.currentTarget ?? null,
      aux2RepTarget: aux2RepPassRef.current?.currentTarget ?? null,
      aux3RepTarget: aux3RepPassRef.current?.currentTarget ?? null,
      aux3PosLatest: aux3RtRef.current
        ? resolvePingPongTargets(aux3RtRef.current, aux3PingIsA.current).posIn
        : null,
      spinTarget: spinPassRef.current?.currentTarget ?? null,
      orientTarget: orientPassRef.current?.currentTarget ?? null,
      webgpuPosTexture: webgpuPosTexRef.current ?? null,
      // Layer 1 WP3 S0b: the attribute stage chain's readback
      // sources (see DiagnosticFrameContext). Plain reads of
      // the passes' output targets and the bake DataTextures'
      // arrays — the consumers above already resolved what
      // they read (drawAttrTex / consumerAttrTex are computed
      // before this publish and are untouched by it), and
      // attrFinalStage repeats that same precedence over the
      // stage outputs: rule-write (its held texture), else
      // mapping, else chain, else the stage-1 texture (dyn
      // when the dyn pass produced it, else feedback), else
      // the bake. A stage whose pass is disposed or whose held
      // texture is null publishes null.
      attrBakeData: attrTexRef.current
        ? (attrTexRef.current.image.data as Float32Array)
        : null,
      attrExtBakeData: attrTex2Ref.current
        ? (attrTex2Ref.current.image.data as Float32Array)
        : null,
      attrDynTarget:
        attrDynPassRef.current && attrDynTextureRef.current
          ? attrDynPassRef.current.outputTarget
          : null,
      attrFeedbackTarget:
        attrFeedbackPassRef.current && attrFeedbackTextureRef.current
          ? attrFeedbackPassRef.current.outputTarget
          : null,
      attrChainTarget:
        attrChainPassRef.current && attrChainTexture
          ? attrChainPassRef.current.outputTarget
          : null,
      attrMappingTarget:
        attrMappingPassRef.current && attrMappingTexture
          ? attrMappingPassRef.current.outputTarget
          : null,
      attrRuleWriteTarget:
        ruleAttrWritePassRef.current && ruleAttrWriteTextureRef.current
          ? ruleAttrWritePassRef.current.outputTarget
          : null,
      attrFinalStage:
        ruleAttrWriteTextureRef.current ? 'ruleWrite'
        : attrMappingTexture ? 'mapping'
        : attrChainTexture ? 'chain'
        : attrDynTexture && attrDynPassRef.current ? 'dyn'
        : attrDynTexture ? 'feedback'
        : 'bake',
      fluidFinal: fluidFinalTargetRef.current,
      fluidFinalName:
        fluidFinalTargetRef.current === fluidRTARef.current
          ? 'fluidRTA'
          : fluidFinalTargetRef.current === fluidRTBRef.current
            ? 'fluidRTB'
            : null,
    };

    // RealFlow option 4: the checkpoint bridge counts
    // completed frames (and keeps the frame's dt) for the
    // checkpoint meta section — noted here, at the step's
    // tail, where the completed frame is published.
    noteCheckpointFrame(dt);

    // Canvas-remount recovery (FIX-GS16-RECOVERY-U2-REBUILD):
    // a completed frame is the only C10 / C11 evidence the
    // recovery layer accepts (never a readback — #259 V0).
    // The note is an O(1) phase check inside the layer and
    // a no-op unless this generation is being rebuilt. The
    // evidence passed with it is the state fingerprint /
    // position statistics readable here at the frame tail
    // (addendum 1 §1): the sim clock and the checkpoint
    // clock's count of substeps that actually ran — C11
    // requires them to advance past the C10 frame's.
    if (canvasRecoveryMain) {
      noteCanvasRecoveryFrame(canvasRecoveryGen, {
        simTimeSec: timeRef.current,
        totalSubsteps: getCheckpointClock().totalSubsteps,
      });
    }

    // GS-06: on a reseeding firing frame the frame-end state
    // already sits in the input targets, so the orientation
    // is kept instead of flipped.
    pingIsA.current = flipReseeded ? isA : !isA;

    const activeCount = applyLodPolicy({
      config,
      lodSystem,
      texSize,
      velSimMat,
      drawGeo,
      streakGeo,
      streakletGeo: pointCloudAtlasAssets ? null : streakletGeo,
    });

    // Splat distance LOD (plan (3) unit S4): publish the
    // per-chunk level set when a chunk flipped for this
    // camera; a no-op while the LOD key is off.
    applySplatLodPolicy({ config, camera });

    // Streamed SOG (plan (3) unit S5): follow the camera
    // for the active streamed session's level selection
    // and chunk fetching; a no-op without a session.
    applyStreamedSplatPolicy({ config, camera });

    // State-cache dedicated playback path (bake gate A-4
    // premise fix): while the playback store presents a
    // held v2 cache frame whose texSize matches this pool,
    // the draw presents THAT frame — positions and posture
    // from DataTextures built out of the cache frame —
    // instead of the live sim's outputs. The live passes
    // above (including the Orient pass) keep running
    // untouched underneath; only the two textures handed
    // to syncVisualUniforms are swapped, so stopping the
    // presentation returns the draw to the live state
    // exactly as it evolved. A texSize mismatch never
    // engages (the panel's start refuses it too; this is
    // the draw-side half of the same discipline).
    const playbackFrame = resolveActiveStateCachePlaybackFrame();
    let drawPosTexture: THREE.Texture = routing.outputPosTexture;
    let drawOrientTexture: THREE.Texture | null = orientTextureRef.current;
    if (playbackFrame && playbackFrame.texSize === texSize) {
      if (cachePlaybackFrameRef.current !== playbackFrame) {
        cachePlaybackFrameRef.current = playbackFrame;
        // HOTSPOT-08: hold the texture pair while the
        // texSize holds — sync replaces only the texel
        // contents (+ needsUpdate); a texSize change
        // rebuilds the pair exactly as before.
        cachePlaybackTexturesRef.current = syncStateCachePlaybackTextures(
          cachePlaybackTexturesRef.current, playbackFrame,
        ).set;
      }
      if (cachePlaybackTexturesRef.current) {
        drawPosTexture = cachePlaybackTexturesRef.current.posTexture;
        drawOrientTexture = cachePlaybackTexturesRef.current.orientTexture;
      }
    }

    // Layer materials (mask unit 3): keep the evaluated-
    // material textures current. Builds are async (the
    // export bridge answers from the diag snapshot) and
    // happen only on a document / pool change; the held
    // pair keeps serving the draw meanwhile. Positions
    // can lag the live sim by the snapshot's age.
    {
      const lmParts = resolveLayeredPbrMaterialParts(config);
      const lmSig = lmParts.layers.length ? JSON.stringify(lmParts.layers) : '';
      const lmHeld = layerMatTexRef.current;
      if (!lmSig) {
        if (lmHeld) { lmHeld.a.dispose(); lmHeld.b.dispose(); layerMatTexRef.current = null; }
      } else if ((!lmHeld || lmHeld.sig !== lmSig || lmHeld.texSize !== texSize) && !layerMatBuildPendingRef.current) {
        layerMatBuildPendingRef.current = true;
        void buildLayerMaterialTexturesFromSnapshot(config, lmParts.base, lmParts.layers, texSize).then((packed) => {
          layerMatBuildPendingRef.current = false;
          const prev = layerMatTexRef.current;
          if (prev) { prev.a.dispose(); prev.b.dispose(); layerMatTexRef.current = null; }
          if (!packed) return;
          const mkTex = (arr: Float32Array) => {
            const tex = new THREE.DataTexture(arr, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
            tex.minFilter = THREE.NearestFilter;
            tex.magFilter = THREE.NearestFilter;
            tex.needsUpdate = true;
            return tex;
          };
          layerMatTexRef.current = { a: mkTex(packed.a), b: mkTex(packed.b), sig: lmSig, texSize };
        });
      }
    }

    syncVisualUniforms({
      config: resolveParamCurves(config, timeRef.current).config,
      activeCount,
      assets,
      posTexture: drawPosTexture,
      velTexture: velOut.texture,
      finalSortTex,
      // Splat columns (Phase C3): this frame's sort over the
      // column data's centres, or null on the pool form.
      splatColumnsSortTex,
      attrTexture: drawAttrTex,
      layerMatTextures: layerMatTexRef.current ? { a: layerMatTexRef.current.a, b: layerMatTexRef.current.b } : null,
      groupDisplayTexture: groupDisplayTexRef.current,
      vellumStateTexture: vellumStateRtRef.current
        ? (vellumStatePingIsA.current ? vellumStateRtRef.current.a.texture : vellumStateRtRef.current.b.texture)
        : null,
      rigidCellTexture: rigidCellTexRef.current,
      rigidClusterLutTexture: rigidClusterLutTexRef.current,
      // Grammar 2.0 1C: the REP output feeds the points
      // draw's live display override (null while no REP ran).
      ruleLiveTexture: ruleLiveTexture,
      // Rule pose (RULE-POSE): the fx carrier of this frame
      // for the points draw's pose consumption (null while
      // the fx pass does not stand). On the WebGPU route
      // the carrier reaches the draw through the pose
      // bridge's readback texture instead
      // (VEL-EFFECTS-POSE-BRIDGE).
      ruleVelFxTexture: ruleVelFxTexture ?? (routing.useWebGPU && webgpuStateRef.current
        ? getWebGPUFxBridgeTexture(webgpuStateRef.current)
        : null),
      // Spin channel (B3): the spin pass's latest state
      // texture (null while the channel is off).
      spinTexture: spinTextureRef.current,
      // Orientation channel (S2): the orient pass's latest
      // posture texture (null while the channel is off) —
      // or, while the state-cache playback path above
      // presents a cache frame, that frame's posture
      // texture instead.
      orientTexture: drawOrientTexture,
      texSize,
      time: timeRef.current,
      viewportSizePx: { x: gl.domElement.width, y: gl.domElement.height },
    });

    // Shine density splat (Phase 22 stage 2): while a density
    // consumer is active (postShineDensity positive, or the
    // LightVolume's density strength — Layer 1 WP7 Phase D),
    // splat the authored source layers into the
    // quarter-resolution density target and publish it for the
    // consumers. Runs after syncVisualUniforms so the position
    // textures and sizes it reads are this frame's. When no
    // consumer is active the splat never runs and the store is
    // null — every consumer's fragment is its legacy string
    // then.
    if (config.postShineDensity > 0 || volumeDensityOn(config)) {
      const drawSize = glCtx.getDrawingBufferSize(drawSizeScratchRef.current);
      const dw = Math.max(1, Math.floor(drawSize.x * PARTICLE_DENSITY_SCALE));
      const dh = Math.max(1, Math.floor(drawSize.y * PARTICLE_DENSITY_SCALE));
      let rt = shineDensityRtRef.current;
      if (!rt) {
        rt = new THREE.WebGLRenderTarget(dw, dh, {
          type: THREE.FloatType,
          format: THREE.RGBAFormat,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          depthBuffer: false,
          stencilBuffer: false,
        });
        shineDensityRtRef.current = rt;
      } else if (rt.width !== dw || rt.height !== dh) {
        rt.setSize(dw, dh);
      }
      let mat = shineDensityMatRef.current;
      if (!mat) {
        mat = new THREE.ShaderMaterial({
          uniforms: {
            uPosTex: { value: null as THREE.Texture | null },
            uSize: { value: 2 },
            uScale: { value: PARTICLE_DENSITY_SCALE },
            uGain: { value: PARTICLE_DENSITY_SPLAT_GAIN },
          },
          vertexShader: SHINE_DENSITY_SPLAT_VERT,
          fragmentShader: SHINE_DENSITY_SPLAT_FRAG,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthTest: false,
          depthWrite: false,
        });
        shineDensityMatRef.current = mat;
      }
      if (!shineDensitySceneRef.current) {
        shineDensitySceneRef.current = new THREE.Scene();
        const points = new THREE.Points(drawGeo, mat);
        points.frustumCulled = false;
        shineDensityPointsRef.current = points;
        shineDensitySceneRef.current.add(points);
      }
      // Source layers (Layer 1 WP7 Phase D): the authored
      // selection (postShineDensityLayers) resolved to
      // canonical order; each layer contributes its own draw
      // geometry plus the position texture its draw material
      // is bound to this frame — the very texture the layer's
      // own draw samples. A layer whose pool is not running
      // (no texture bound) contributes nothing and is skipped.
      // The default 'main' selection yields exactly the
      // Phase 22 single-layer splat.
      const layers = resolveParticleDensityLayers(config);
      const drawMatAny = assets.drawMat as unknown as { uniforms?: Record<string, { value: unknown }> } | null;
      const liveSize = drawMatAny?.uniforms?.uSize?.value;
      const auxUniformsOf = (m: THREE.ShaderMaterial) =>
        (m as unknown as { uniforms?: Record<string, { value: unknown }> }).uniforms;
      const sources: { geometry: THREE.BufferGeometry; texture: THREE.Texture; size: number }[] = [];
      for (const layer of layers) {
        if (layer === 'main') {
          sources.push({
            geometry: drawGeo,
            texture: routing.outputPosTexture,
            size: typeof liveSize === 'number' ? liveSize : 2,
          });
        } else {
          const auxMat = layer === 'aux' ? auxDrawMat : layer === 'aux2' ? aux2DrawMat : aux3DrawMat;
          const auxUniforms = auxUniformsOf(auxMat);
          const auxTex = (auxUniforms?.uAuxPosTex?.value ?? null) as THREE.Texture | null;
          if (!auxTex) continue;
          const auxSize = auxUniforms?.uAuxSize?.value;
          sources.push({
            geometry: auxDrawGeo,
            texture: auxTex,
            size: typeof auxSize === 'number' ? auxSize : 2,
          });
        }
      }
      const points = shineDensityPointsRef.current;
      if (points && sources.length > 0) {
        points.material = mat;
        const prevTarget = glCtx.getRenderTarget();
        const prevClearColor = new THREE.Color();
        glCtx.getClearColor(prevClearColor);
        const prevClearAlpha = glCtx.getClearAlpha();
        const prevAutoClear = glCtx.autoClear;
        glCtx.setClearColor(0x000000, 0);
        glCtx.setRenderTarget(rt);
        // One explicit clear for the whole accumulation: the
        // per-layer renders must not clear again (autoClear
        // off), or only the last layer would survive in the
        // field. Restored before returning the renderer.
        glCtx.autoClear = false;
        glCtx.clear(true, true, true);
        for (const source of sources) {
          points.geometry = source.geometry;
          mat.uniforms.uPosTex.value = source.texture;
          mat.uniforms.uSize.value = source.size;
          glCtx.render(shineDensitySceneRef.current, camera);
        }
        glCtx.autoClear = prevAutoClear;
        glCtx.setRenderTarget(prevTarget);
        glCtx.setClearColor(prevClearColor, prevClearAlpha);
        setParticleDensitySource({ texture: rt.texture });
      } else {
        setParticleDensitySource(null);
      }
    } else {
      setParticleDensitySource(null);
    }

    // CAND43-SPEC-CORE: speculative issuance, at the frame
    // tail, after every confirmed step of this frame has been
    // issued. The next frame's stage-1 step is evaluated into
    // the standing pass's shadow target under the predicted
    // record (hold prediction; t reconstituted as
    // confirmedTime + predictedDt, form (a)). The pending
    // entry is collated at the stage's evaluation point in
    // the next frame (see the feedback / dyn branches above).
    // Everything here is inert while the opt-in key is off.
    //
    // Known exception (FIX-SPEC-PENDING-VALIDITY, #238): the
    // collation side deliberately does NOT re-check the
    // opt-in key. A pending entry issued on the last ON frame
    // is still collated — and on a hit promoted — at the next
    // frame's evaluation point even if the key was switched
    // off in between. The exception is bounded to that single
    // frame by the wiring itself: a pending entry is consumed
    // (nulled) at the first evaluation point after issuance,
    // discarded on any pass/bake identity change or when the
    // step does not run, and since #238 the collation also
    // requires bit equality of the consumed t, so the
    // promotion happens only for the exact inputs the
    // confirmed step would have received anyway.
    if (config.gpgpuSpeculativeSimEnabled && !routing.useWebGPU && !flipReseeded && !isDeterministicJobActive()) {
      const monitor = getSpecPremiseMonitor();
      const nowMs = performance.now();
      // Premise feed: idle = frame interval - busy, where
      // busy is the larger of the pass-timing GPU sum (when
      // the diag timing is armed) and this callback's CPU
      // duration (the conservative direction for idle).
      let busyMs = specFrameStartMs > 0 ? nowMs - specFrameStartMs : 0;
      const timingSnap = buildPassTimingSnapshot();
      if (timingSnap.armed && timingSnap.supported) {
        let gpuBusy = 0;
        let any = false;
        timingSnap.entries.forEach((entry) => {
          if (entry.path === 'webgl2' && entry.n > 0) { gpuBusy += entry.avgMs; any = true; }
        });
        if (any) busyMs = Math.max(busyMs, gpuBusy);
      }
      // This frame's actual stage-1 record (the prediction
      // base). posOut / velOut hold the frame-end state the
      // next frame reads (the ping-pong flip above already
      // accounted for; a reseeding frame is excluded by the
      // flipReseeded gate).
      const frameRecord: SpecInputRecord = {
        dt,
        t: timeRef.current,
        bake: attrTexRef.current,
        src2: attrTex2Ref.current ?? null,
        posTex: posOut.texture,
        velTex: velOut.texture,
        ageDenom: Math.max(simConfig.gpgpuAgeMax, 0.001),
        radiusDenom: Math.max(simConfig.gpgpuBounceRadius, 0.001),
      };
      const prevRecord = specPrevRecordRef.current;
      // Input-quiet change definition (FIX-SPEC-QUIET-DETECT,
      // F8): the posTex / velTex identities are NOT counted
      // as a change here. They are the ping-pong targets and
      // swap every frame while the sim steps, so counting
      // them would reset the quiet counter on effectively
      // every frame and the input-quiet suspension could
      // never engage. The record itself still carries both
      // fields unchanged for prediction and collation; only
      // the change definition feeding the quiet counter
      // excludes them.
      const recordChanged = !prevRecord
        || prevRecord.bake !== frameRecord.bake
        || prevRecord.src2 !== frameRecord.src2
        || prevRecord.ageDenom !== frameRecord.ageDenom
        || prevRecord.radiusDenom !== frameRecord.radiusDenom;
      specPrevRecordRef.current = frameRecord;
      monitor.observeFrame(delta * 1000 - busyMs, recordChanged);
      // Shadow VRAM currently held (accounting entries the
      // passes registered for their shadow targets).
      let shadowBytes = 0;
      for (const entry of listGpuStateEntries()) {
        if (entry.id.startsWith('spec:') || entry.id.startsWith('attr:feedbackSpec')) shadowBytes += entry.bytes;
      }
      const busyEstimate = monitor.snapshot(nowMs).lastSpecBusyMs ?? busyMs;
      // FIX-SPEC-SHADOW-BUDGET: the issuance-target pass
      // allocates its shadow lazily on its first speculative
      // run, so those bytes are not in the accounting yet;
      // the gate judges the post-allocation total (a
      // configuration over the cap does not speculate from
      // the start). The target is the pass the outer branch
      // below selects (feedback when its branch stands,
      // otherwise dyn).
      let prospectiveShadowBytes = 0;
      if (activeAttrFeedbackFragment && attrFeedbackPassRef.current && attrTexRef.current) {
        prospectiveShadowBytes = attrFeedbackPassRef.current.prospectiveShadowBytes();
      } else if (attrDynFragment && !attrDynStatic && attrDynPassRef.current && attrTexRef.current) {
        prospectiveShadowBytes = attrDynPassRef.current.prospectiveShadowBytes();
      }
      const gate = monitor.canSpeculate(nowMs, shadowBytes, busyEstimate, prospectiveShadowBytes);
      if (gate.ok) {
        const predicted = predictNextSpecRecord(frameRecord);
        const specExtra = {
          src2Tex: predicted.src2 as THREE.Texture | null,
          posTex: predicted.posTex as THREE.Texture,
          velTex: predicted.velTex as THREE.Texture,
          ageDenom: predicted.ageDenom,
          radiusDenom: predicted.radiusDenom,
          denTex: null,
        };
        const specTime = specTimeForPrediction(timeRef.current, predicted.dt);
        try {
          if (activeAttrFeedbackFragment && attrFeedbackPassRef.current && attrTexRef.current) {
            // The feedback frame counter was already
            // advanced for the next frame; speculate only
            // when that frame evaluates the stage.
            if (attrFeedbackFrameRef.current % attrDynInterval === 0) {
              const readSet = specReadSetFromFragment(activeAttrFeedbackFragment);
              if (specStepSpeculatable(readSet)) {
                const t0 = performance.now();
                attrFeedbackPassRef.current.runSpeculative(glCtx, attrTexRef.current, specTime, specExtra);
                monitor.noteSpecBusy(performance.now() - t0);
                if (specPendingFeedbackRef.current) monitor.observeDiscard();
                specPendingFeedbackRef.current = { pass: attrFeedbackPassRef.current, record: predicted, readSet };
              }
            }
          } else if (attrDynFragment && !attrDynStatic && attrDynPassRef.current && attrTexRef.current) {
            if (attrDynFrameRef.current % attrDynInterval === 0) {
              const readSet = specReadSetFromFragment(attrDynFragment);
              if (specStepSpeculatable(readSet)) {
                const t0 = performance.now();
                attrDynPassRef.current.runSpeculative(glCtx, attrTexRef.current, specTime, specExtra);
                monitor.noteSpecBusy(performance.now() - t0);
                if (specPendingDynRef.current) monitor.observeDiscard();
                specPendingDynRef.current = { pass: attrDynPassRef.current, record: predicted, readSet };
              }
            }
          }
        } catch {
          // An anomaly around a speculative run stops the
          // mechanism for this mount (the premise monitor's
          // one-way latch); the confirmed path is untouched.
          monitor.latchOff('speculative-run-exception');
          specPendingFeedbackRef.current = null;
          specPendingDynRef.current = null;
        }
      }
    }

  });

  // Flow-field glyph overlay (Phase AF2): mounted inside the
  // system so it shares the simulation clock (timeRef) exactly;
  // display-only, default off.
  return (
    <>
      <GpgpuRenderOutputs config={config} assets={assets} />
      {surfacePaintFeedActive(config) && <group ref={surfacePaintAnchorRef} />}
      {config.gpgpuFieldGlyphEnabled && (
        <GpgpuFieldGlyphs config={config} timeRef={timeRef} />
      )}
      {config.gpgpuMorphFiberEnabled && (
        <GpgpuMorphFibers config={config} />
      )}
      {config.gpgpuStrandEnabled && (
        <GpgpuStrands config={config} isPlaying={isPlaying} />
      )}
      {config.gpgpuOceanEnabled && (
        <OceanSurfaceMesh config={config} />
      )}
    </>
  );
});

GpgpuSystem.displayName = 'GpgpuSystem';
