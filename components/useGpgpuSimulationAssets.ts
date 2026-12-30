import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { BLIT_FRAG, FLIP_CLEAR_FRAG, FLIP_COMPOSITE_FRAG, FLIP_JACOBI_FRAG, FLIP_SPLAT_FRAG, FLIP_SPLAT_VERT, FLIP_SUBTRACT_FRAG, FLIP_VORTICITY_CURL_FRAG, FLIP_VORTICITY_FORCE_FRAG, FLUID_ADVECT_FRAG, GRAINS_CELL_KEY_FRAG, GRAINS_PILE_DELTA_FRAG, GRAINS_PILE_LAMBDA_FRAG, GRAINS_VELOCITY_UPDATE_FRAG, PBF_DENSITY_DELTA_FRAG, PBF_DENSITY_LAMBDA_FRAG, SIM_VERT, SORT_BITONIC_FRAG, SORT_DEPTH_FRAG, buildPositionFragment, buildVelocityFragment } from "./gpgpuShaders";
import type { VelocityFragmentVariantOptions } from "./gpgpuShaderSimulationVelocity";
import { resolveVelocityUnitDowngrade, type VelocityDowngradeClass } from "./gpgpuShaderSimulationVelocityPreamble";
import { setVelocityUnitDowngrade } from "../lib/velocityUnitDowngrade";
import { grainsNeighborhoodMode, grainsPileActive, grainsProjectionActive, resolveGrainsXsphStrength } from "../lib/gpgpuGrains";
import { oceanActive } from "../lib/gpgpuOcean";
import { isMeshSdfMultiRequested, isMeshSdfRequested } from "../lib/meshSdfCollider";
import { isSdfExpressionRequested } from "../lib/sdfExpressionCollider";
import { hasEffectiveRulesWithSets } from "../lib/gpgpuRuleSets";
import { hasEffectiveLiveRulesWithLifecycle } from "../lib/gpgpuLifecycleRules";
import { emitterRespawnShapeActive, emitterTransformActive, emitterVelocityDirectedActive } from "../lib/gpgpuEmitter";
import { emitterListActive, emitterRefSourceStands } from "../lib/gpgpuEmitterList";
import { emissionCloudActive, emissionMaskVariantActive, emissionPathActive, emissionPathAssetActive } from "../lib/gpgpuEmissionSource";
import { steeringPathAssetActive, steeringCrowdPathAssetActive } from "../lib/gpgpuPathAssets";
import { pathFollowActive } from "../lib/gpgpuPathFollow";
import { spawnAllocVariantActive, spawnEventDemandVariantActive, spawnRuleGateKeyOn } from "../lib/gpgpuSpawnAllocator";
import { spawnKinActive } from "../lib/gpgpuSpawnKin";
import { crowdBehaviorSupplyStands } from "../lib/gpgpuCrowdBehavior";
import { ageJitterVariantActive, genericSurfaceTensionActive } from "../lib/gpgpuLifecycle";
import { sheeterActive } from "../lib/gpgpuSheeter";
import { densityRepelActive } from "../lib/gpgpuDensityRepel";
import { fieldInstancesActive, fieldInstancesExtended } from "../lib/gpgpuFieldInstances";
import { distributionActive } from "../lib/gpgpuDistribution";
import { deformColumnActive, deformVariantActive, DEFORM_UNIFORM_VEC4S } from "../lib/gpgpuDeformStack";
import { localTimeVariantActive, LOCAL_TIME_UNIFORM_VEC4S } from "../lib/gpgpuLocalTime";
import { predationActive, predationBirthActive } from "../lib/gpgpuPredation";
// Grammar 2.0 stage 2 (slice B6): the live-rule segments also stand while
// predation generates its rules — the generated list counts exactly like
// an effective user list for variant purposes. Unit #501 (the killfix)
// widened the test to the lifecycle-merged list: the REP evaluates the
// merged list, so the segments now stand for a lifecycle-only document
// exactly as they do for a user list.
const liveRulesPresent = (c: ParticleConfig): boolean => hasEffectiveLiveRulesWithLifecycle(c) || predationActive(c);
const liveSpawnPresent = (c: ParticleConfig): boolean => hasEffectiveLiveRulesWithLifecycle(c) || predationBirthActive(c);
import { shaderSeedActive } from "../lib/gpgpuRandom";
import { mergedSupplyActive, liveRepFragmentStands } from "../lib/gpgpuMergedSupply";
import { ruleVelEffectsActive } from "../lib/gpgpuRuleVelEffects";
import { relDragActive, targetSpeedActive } from "../lib/gpgpuSpeedDragSpin";
import { windMassActive } from "../lib/gpgpuWindMass";
import { depthCollisionActive } from "../lib/gpgpuDepthCollision";
import { groupForceActive } from "../lib/gpgpuGroupForce";
import { sdfStickKeyOn } from "../lib/gpgpuStick";
import { shapeCollisionActive } from "../lib/gpgpuShapeCollision";
import { meanderStandaloneActive } from "../lib/gpgpuMeander";
import { ageFreeVariantOn } from "../lib/gpgpuAgeFreeCurves";
import { flip3dActive, flip3dHalfExtent } from "../lib/flip3d";
import { nbodyPhysicsActive } from "../lib/gpgpuNBodyPhysics";
import { grainsFullScanDowngradeApplies, resolveGrainsCellSortActive, setFlip3dGrainsDowngrade } from "../lib/flip3dAtlasDowngrade";
import { getMaxTextureImageUnits } from "../lib/gpuDiagnostics";
import { resolveCrowd, resolveSteeringSeek } from "../lib/steering";
import { resolveCrowdOrca } from '../lib/gpgpuCrowdOrcaDrive';
import { SIM_VELLUM_PROJ_FRAG, SIM_VELLUM_STATE_FRAG, SIM_VELLUM_VEL_FRAG, SIM_VELLUM_VOLUME_APPLY_FRAG, SIM_VELLUM_VOLUME_PROJ_FRAG, SIM_VELLUM_VOLUME_REDUCE_FRAG, SIM_VELLUM_XPBD_CLEAR_FRAG, SIM_VELLUM_XPBD_LAMBDA_FRAG, SIM_VELLUM_XPBD_PROJ_FRAG, SIM_VELLUM_XPBD_VEL_FRAG } from "./gpgpuShaderSimulationVellum";
import { SIM_VELLUM_MESH_APPLY_FRAG, SIM_VELLUM_MESH_COLLIDE_FRAG, SIM_VELLUM_MESH_LAMBDA_FRAG, SIM_VELLUM_MESH_SPLAT_FRAG, SIM_VELLUM_MESH_SPLAT_VERT, SIM_VELLUM_MESH_STATE_FRAG, SIM_VELLUM_MESH_VEL_FRAG } from "./gpgpuShaderVellumMesh";
import { SIM_VELLUM_TET_APPLY_FRAG, SIM_VELLUM_TET_LAMBDA_FRAG, SIM_VELLUM_TET_RELAX_FRAG } from "./gpgpuShaderVellumTet";
import { SIM_XPBD_GOALS_APPLY_FRAG, SIM_XPBD_GOALS_LAMBDA_FRAG } from "./gpgpuShaderXpbdGoals";
import { AUX_BIRTH_TAG_FRAG, buildAuxChainPosFrag, buildAuxChainVelFrag, buildAuxInheritFrag, buildAuxLineageFrag, buildAuxPosFrag, buildAuxRepSeedFrag, buildAuxVelFrag } from "./gpgpuShaderAux";
import type { AuxTrailAbStage } from "./gpgpuShaderAux";
import { noteAuxTrailAbApplied, registerAuxTrailAbApplier } from "../lib/auxTrailAbDiag";
import { auxSdfSplashActive } from "../lib/auxChain";
import { auxFromFilterLevel1Active, auxFullPlacementChainActive, auxFullPlacementLevel1Active } from "../lib/auxFullPlacement";
import { auxInheritVelScaleActive } from "../lib/auxInherit";
import { auxEmitChainActive, auxEmitLevel1Active } from "../lib/auxEmit";
import { auxRuleSpawnLevel1Active } from "../lib/auxRuleSpawn";
import { trailAuxActive } from "../lib/trailAux";
import { WW_POS_FRAG, WW_VEL_FRAG } from "./gpgpuShaderWhitewater";
import { WW3_POS_FRAG, WW3_VEL_FRAG } from "./gpgpuShaderWhitewater3d";
import { WWM_POS_FRAG, WWM_VEL_FRAG, WWS_POS_FRAG, WWS_VEL_FRAG } from "./gpgpuShaderWhitewaterSeparation";
import { WWB_POS_FRAG, WWB_VEL_FRAG, WWR_POS_FRAG, WWR_VEL_FRAG } from "./gpgpuShaderWhitewaterGroups";
import {
  FLIP3D_ATLAS_COPY_FRAG,
  FLIP3D_COMPOSITE_FRAG,
  FLIP3D_CURVATURE_FRAG,
  FLIP3D_GUIDE_FRAG,
  FLIP3D_JACOBI_FRAG,
  FLIP3D_PHI_ADVECT_FRAG,
  FLIP3D_PHI_FRAG,
  FLIP3D_SPLAT_FRAG,
  FLIP3D_AFFINE_FRAG,
  FLIP3D_SPLAT_VERT,
  FLIP3D_SUBTRACT_FRAG,
  FLIP3D_TENSION_FRAG,
  FLIP3D_VISCOSITY_FRAG,
} from "./gpgpuShaderSimulationFlip3d";
import {
  PYRO_GRID_ADVECT_SCALAR_FRAG,
  PYRO_GRID_ADVECT_VEL_FRAG,
  PYRO_GRID_CURL_FRAG,
  PYRO_GRID_DIVERGENCE_FRAG,
  PYRO_GRID_FORCES_VEL_FRAG,
  PYRO_GRID_JACOBI_FRAG,
  PYRO_GRID_SCALAR_UPDATE_FRAG,
  PYRO_GRID_SHAPE_VEL_FRAG,
  PYRO_GRID_UPREZ_FRAG,
  PYRO_GRID_SPECIES_UPDATE_FRAG,
  PYRO_GRID_SUBTRACT_FRAG,
  PYRO_GRID_VORTICITY_FORCE_FRAG,
} from "./gpgpuShaderPyroGrid";
import {
  FLIP3D_RESEED_ACC_COUNT_VERT,
  FLIP3D_RESEED_CAP_FINAL_FRAG,
  FLIP3D_RESEED_CAP_INIT_FRAG,
  FLIP3D_RESEED_CLAIM_FRAG,
  FLIP3D_RESEED_COUNT_VERT,
  FLIP3D_RESEED_DEFICIT_FRAG,
  FLIP3D_RESEED_ELECT_RESOLVE_FRAG,
  FLIP3D_RESEED_ELECT_VERT,
  FLIP3D_RESEED_FILL_FRAG,
  FLIP3D_RESEED_FILL_MARK_FRAG,
  FLIP3D_RESEED_FILL_VERT,
  FLIP3D_RESEED_GUARD_DIFF_FRAG,
  FLIP3D_RESEED_PRESELECT_FRAG,
  FLIP3D_RESEED_REDUCE_FRAG,
  FLIP3D_RESEED_SPLAT_FRAG,
  FLIP3D_RESEED_STATE_INIT_FRAG,
  FLIP3D_RESEED_TAU_COUNT_VERT,
  FLIP3D_RESEED_TAU_FINAL_FRAG,
  FLIP3D_RESEED_TAU_INIT_FRAG,
  FLIP3D_RESEED_TAU_MID_FRAG,
  FLIP3D_RESEED_TAU_UPDATE_FRAG,
  FLIP3D_RESEED_WRITE_POS_FRAG,
  FLIP3D_RESEED_WRITE_VEL_FRAG,
} from "./gpgpuShaderSimulationFlip3dReseed";
import { useThree } from "@react-three/fiber";
import { buildCustomForceHarness, compileCheckShader, extractCustomForceControls, resolveCustomForceSnippet, setCustomForceStatus, syncCtrlUniforms, validateCustomForceCode } from "../lib/gpgpuCustomForce";
import { scheduleGlslCompileCheck } from "../lib/glslInjection";
import { resolveGlslSharedSnippetDefs } from "../lib/glslSharedSnippets";
import type { UseGpgpuAssetsArgs } from "./gpgpuAssetShared";
import { rigidFreeCaptureVariantActive } from "../lib/rigidParticleReaction";
import type { ParticleConfig } from "../types";

// Material factories (Phase W2): the per-replica simulation
// stacks need their own velocity/position materials with exactly
// the same shader + uniform structure as the shared pair; the
// runtime creates them through these factories (the shared pair
// below is built the same way). Note the factories always start
// from the base SIM_VEL_FRAG — a user custom force swapped into
// the shared material at runtime is not mirrored into stacks
// (documented Phase W2 limitation).
// Phase 19 gate fix: the velocity shader's string variant is
// resolved from the same conditions that drive the Phase 19
// uniforms — the Grains neighbourhood key (mode 1 = the complete
// scan) and FLIP 3D activity (the config side of the condition
// applyFlip3dCoupleUniforms uses to raise uFlip3dCouple). With
// both off the built string is byte-identical to v2.00.
function velocityVariantOptionsBase(config: ParticleConfig, texSize?: number): VelocityFragmentVariantOptions {
  return {
    // 案D downgrade, generalised by E3 (Grains Stage B): a
    // <=16-texture-unit GPU cannot carry the Grains complete
    // scan (17 units with or without the FLIP 3D coupling —
    // the resident preamble already fills all 16), so the
    // neighbourhood resolves to subsample and the full-scan
    // variant is not built. The rule itself lives in
    // lib/flip3dAtlasDowngrade.ts; the unit count is probed
    // once via lib/gpuDiagnostics.ts.
    grainsFullScan: grainsNeighborhoodMode(config) === 1
      && !grainsFullScanDowngradeApplies(config, getMaxTextureImageUnits()),
    flip3dCouple: flip3dActive(config),
    // FIX-R2-GS-FLOORVEL (review 2, GS-3): the velocity
    // pass's domain floor stop, gated exactly like the
    // position pass's B2 clause (domainFloor there) — the
    // variant stands only while FLIP 3D is alive.
    domainFloor: flip3dActive(config),
    // Golden Showcase GS-01 (candidate E): the audio-swirl
    // chunk + uniform exist in the built string only while
    // the swirl gain key is above zero (same discipline).
    audioSwirl: (config.gpgpuAudioSwirl ?? 0) > 0,
    // GS-07 premise work: the optical-flow chunk + uniforms
    // exist in the built string only while the flow force key
    // is on (same discipline).
    flowForce: !!config.gpgpuFlowForceEnabled,
    // Phase 20 stage 2: the steering chunk + uniforms exist in
    // the built string only while the steer-seek keys are on.
    steeringSeek: resolveSteeringSeek(config).active,
    // Round 84 gap 2: the crowd chunk variant + uniforms exist
    // in the built string only while the crowd key is on.
    crowd: resolveCrowd(config).enabled,
    // E04-S1b: the ORCA supply variant stands only while
    // the connection resolves active.
    orcaSupply: resolveCrowdOrca(config).active,
    // Phase 24: the Akinci surface-tension chunks exist in the
    // built string only while the Akinci strength key is above
    // zero (and SPH itself is on — the chunks live inside the
    // SPH block either way, this keeps the string stock for
    // non-SPH configs that carry a stale strength value).
    sphAkinci: !!config.gpgpuSphEnabled && (config.gpgpuSphSurfaceTensionAkinci || 0) > 0,
    // Phase 27 (9-6 stage 1): the attractor unit-2 chunk +
    // uniforms exist in the built string only while the
    // unit-2 enable key is on.
    attractor2: !!config.gpgpuAttractor2Enabled,
    // Phase 29 (9-6 stage 2): units 3 and 4, same discipline.
    attractor3: !!config.gpgpuAttractor3Enabled,
    attractor4: !!config.gpgpuAttractor4Enabled,
    // Grains Stage C: the XSPH segment + uniforms exist in the
    // built string only while the pile plan is active with a
    // positive XSPH strength.
    grainsPileXsph: grainsPileActive(config) && resolveGrainsXsphStrength(config) > 0,
    // G10 stage 1: the particle-rule mask segment exists in
    // the built string only while an effective rule list
    // exists (the Phase 19 splicing discipline).
    particleRules: hasEffectiveRulesWithSets(config.gpgpuParticleRules ?? '', config.gpgpuRuleSets ?? ''),
    // Coupling stage 2: the free-particle segments exist in
    // the built string only while the free-particles key is
    // on (same discipline).
    rigidFree: !!config.gpgpuRigidFreeEnabled,
    // U3-1 (rigid ⇄ free two-way), new part 1: the capture
    // output exists in the built string only while the free
    // key AND the reaction key are on (same discipline; the
    // reaction key off / unset keeps the rigidFree string
    // byte-identical).
    rigidFreeCapture: rigidFreeCaptureVariantActive(config),
    // Golden Showcase GS-06 (plan A, item 2; judgment 2): the
    // parked-hold segment exists in the built string only
    // while the parked-hold key is on (same discipline). The
    // key is a scene-construction key, independent of the
    // reseeding enable key — the configuration whose surplus
    // texels are parked on the sentinel position keeps them
    // parked whether or not reseeding runs.
    parkedHold: !!config.gpgpuFlipParkedHoldEnabled,
    // Golden Showcase GS-19 (product-path introduction):
    // the N-Body physics variant (preamble carrier set +
    // the physics force chunk + the position drift)
    // exists in the built strings only while the mode
    // resolves on — N-Body enabled, the physics key on,
    // and the pool within the fixed cap (same discipline;
    // above the cap the mode is refused visibly in the
    // panel, never silently folded back).
    nbodyPhysics: nbodyPhysicsActive(config, texSize ?? Number.POSITIVE_INFINITY),
    // Grammar 2.0 stage 1 (slice 1A): the live-rule segment +
    // uniform set exist in the built string only while an
    // effective LIVE rule list exists (same discipline).
    particleRulesLive: liveRulesPresent(config),
    // B-REM-4 (plan 4', 2026-12-04): the live sampler
    // give-back — the live variant stands but the rule
    // evaluation pass does not (the scene's own fragment
    // test, replicated in liveRepFragmentStands), so the
    // velocity fragment's live mask read never runs.
    liveSamplerReturned: liveRulesPresent(config) && !liveRepFragmentStands(config),
    // Action vocabulary expansion (GPU consumption stage):
    // the rule velocity-effects carrier set + tail block
    // exist in the built string only while the
    // velocity-effects pass stands (lib/gpgpuRuleVelEffects
    // — the R4 downgrade against the flow variant included;
    // same discipline).
    ruleVelEffects: ruleVelEffectsActive(config),
    // Grammar 2.0 stage 2 (slice E2): the spawn allocator's
    // gate line + uniform set exist in the built string only
    // while the absolute rate key is set or the envelope is
    // enabled (same discipline).
    spawnAlloc: spawnAllocVariantActive(config),
    // Layer 1 WP4 (phase C): the spawn event demand's
    // uniform set + gate-line term exist in the built string
    // only while an authored spawn event with a positive
    // demand stands (same discipline).
    spawnEventDemand: spawnEventDemandVariantActive(config, texSize ?? 0),
    // Grammar 2.0 stage 2 (slice E2): the emitter-velocity
    // function + activation segment exist in the built string
    // only while the emitter velocity mode is 'directed'.
    emitterVelocity: emitterVelocityDirectedActive(config),
    // Layer 1 WP4 (phase D3): the emitter list's function +
    // list form of the activation segment exist in the built
    // string only while an authored emitter list stands
    // (same discipline). While it stands, the list form
    // replaces the single-emitter form in the builders.
    emitterList: emitterListActive(config),
    // Grammar 2.0 stage 2 (slice B1): the field-instances
    // chunk + column-data uniform set exist in the built
    // string only while at least one field instance
    // resolves (same discipline).
    fieldInstances: fieldInstancesActive(config),
    // Layer 1 WP5 (phase D): the extended field grammar
    // (extension uniform set + kaloFieldForceExt + the
    // extended chunk form) exists in the built string only
    // while the extended grammar stands (same discipline).
    fieldExt: fieldInstancesExtended(config),
    // Layer 1 WP5 (phase D): the generic surface-tension
    // chunk exists in the built string only while the
    // generic placement stands — Akinci strength above zero
    // with the SPH solver off (the CPU-side mutual
    // exclusion with the SPH form above).
    surfaceTension: genericSurfaceTensionActive(config),
    // Surface force family: the 'sheeter' chunk exists in
    // the built string only while the Sheeter strength key
    // is above zero (same discipline).
    sheeter: sheeterActive(config),
    // XP §2-08: the 'density-repel' chunk exists in the
    // built string only while the operator's enable key
    // stands (same discipline).
    densityRepel: densityRepelActive(config),
    // Grammar 2.0 stage 2 (slice B2): the path-asset variant
    // of the steer-seek chunk + its uniform set over the
    // shared column texture exist in the built string only
    // while steering follows an extended path asset (same
    // discipline).
    pathAssets: steeringPathAssetActive(config),
    // PATH-FOLLOW: the main pool's own follow force chunk +
    // uniform set exist in the built string only while the
    // follow force or the attachment hold can act (same
    // discipline; lib/gpgpuPathFollow.ts).
    pathFollow: pathFollowActive(config),
    // Same-system spawn (SPAWN stage 2): the birth-velocity
    // supply set + handover segment exist in the built
    // string only while the mechanism stands (same
    // discipline; lib/gpgpuSpawnKin.ts).
    spawnKin: spawnKinActive(config),
    // CROWD-BEHAVIOR stage 2: the behaviour variant +
    // uniforms exist in the built string only while the
    // supply stands (lib/gpgpuCrowdBehavior.ts).
    crowdBehavior: crowdBehaviorSupplyStands(config),
    // Ocean live supply (OCEAN stage 2): the buoyancy /
    // flow tail block + its texture set exist in the built
    // string only while the ocean stands (same discipline;
    // lib/gpgpuOcean.ts).
    ocean: oceanActive(config),
    // B-REM-2 (defect B remainder, 2026-12-02): the mesh
    // SDF sampler stands only while a collider is
    // requested (enable key AND OBJ source); every other
    // scene returns the unit (see the preamble option
    // note). Config-level resolution only — a pending
    // bake keeps the sampler standing, exactly like the
    // per-frame uniform resolution treats it.
    // G3-2 (review 2): the multi atlas packs into the
    // same sampler slot, so a multi-only configuration
    // (Body 1 empty, Bodies 2-4 set) also keeps it
    // standing; the single-body predicate alone returned
    // it and multi collision silently never engaged.
    meshSdfSamplerReturned: !(isMeshSdfRequested(config) || isMeshSdfMultiRequested(config)) && !isSdfExpressionRequested(config),
    // B-REM fluid pair (defect B remainder, 2026-12-03):
    // the fluid samplers stand only while a reader can
    // stand — uFluidTex while the fluid field is
    // requested, uFlipBaseTex while the fluid field or
    // the FLIP 3D coupling (whose merged atlas rides the
    // base slot) is requested. Config-level resolution
    // only (see the preamble predicates).
    fluidSamplerReturned: !config.gpgpuFluidEnabled,
    flipBaseSamplerReturned: !config.gpgpuFluidEnabled && !flip3dActive(config),
    // B-REM-7 rigid pair (defect B remainder, 2026-12-04):
    // the rigid samplers stand only while a reader can
    // stand — the cell sampler while the rigid solver is
    // requested, the body sampler while the solver or
    // the free-particles key is requested. Config-level
    // resolution only (see the preamble predicates).
    rigidCellSamplerReturned: !config.gpgpuRigidEnabled,
    rigidBodySamplerReturned: !config.gpgpuRigidEnabled && !config.gpgpuRigidFreeEnabled,
    // B-REM-6 pyro pair (defect B remainder, 2026-12-04):
    // the pyro grid atlas samplers stand only while the
    // coupling is requested (enabled and blend above 0).
    // Config-level resolution only (see the preamble
    // predicate).
    pyroGridSamplerReturned: !(config.gpgpuPyroGridEnabled && config.gpgpuPyroGridBlend > 0),
    // Grammar 2.0 stage 2 (B2 crowd follow-up): the
    // crowd-asset variant of the steer-seek chunk, gated by
    // its own disjoint predicate (crowd in charge + the
    // asset extended).
    crowdPathAssets: steeringCrowdPathAssetActive(config),
    // Grammar 2.0 stage 2 (slice B3): the 'rel-drag' chunk +
    // its uniform set exist in the built string only while
    // the relative-drag rate key is above zero (same
    // discipline).
    relDrag: relDragActive(config),
    // XP §3 (unit xp3-wind-mass): the mass/size-linked
    // forms of the 'wind' / 'wind-volume' chunks + their
    // uniform exist in the built string only while a mass
    // slot is set (same discipline).
    windMass: windMassActive(config),
    // UE5 #12 (unit ue5-12-depth-collision): the scene
    // depth collider forms stand only while the depth
    // collider key is on (lib/gpgpuDepthCollision.ts).
    depthCollision: depthCollisionActive(config),
    // Unit U2-2: the group force house's uniform set +
    // 'group-force' chunk exist in the built string only
    // while the house resolves active (enable key on + at
    // least one declared pair reaches the tables; same
    // discipline).
    groupForce: groupForceActive(config),
    // U1-7 (unit u1-7-stick): the stick forms (preamble
    // uniform set + the tail's hold override) stand only
    // while the stick key is on (lib/gpgpuStick.ts).
    stick: sdfStickKeyOn(config),
    // Unit U3-5: the shape collision uniform set + geometry
    // functions + the tail's response segment exist in the
    // built string only while the plan resolves active
    // (enable key on + at least one valid shape; same
    // discipline).
    shapeCollision: shapeCollisionActive(config),
    // Grammar 2.0 stage 2 (slice B3): the tail's target-speed
    // block + its uniform set exist in the built string only
    // while the target speed key is above zero (same
    // discipline).
    targetSpeed: targetSpeedActive(config),
    // Grammar 2.0 stage 2 (slice B4): the age free curves'
    // uniform sets + free evaluations exist in the built
    // string only while the target's Enabled and FreeEnabled
    // are both on (same discipline).
    ageFreeVelocity: ageFreeVariantOn(config, 'velocity'),
    ageFreeForce: ageFreeVariantOn(config, 'force'),
    // Grammar 2.0 stage 2 (slice B7): the standalone
    // 'meander' chunk + the Particle Life chunk's
    // no-meander form exist in the built string only while
    // the standalone enable stands (same discipline).
    meanderStandalone: meanderStandaloneActive(config),
    // Grammar 2.0 stage 2 (texture-unit follow-up): the
    // merged supply forms exist in the built string only
    // while the merged supply stands (same discipline;
    // resolved by lib/gpgpuMergedSupply.ts, needs texSize).
    mergedSupply: texSize !== undefined && mergedSupplyActive(config, texSize),
    // Layer 1 WP9 (phase D): the local-time entry table +
    // factor function + tail scaling exist in the built
    // string only while gpgpuLocalTimeGroups resolves to
    // effective entries (same discipline).
    localTime: localTimeVariantActive(config),
  };
}

/**
 * B-REM-1 (defect B remainder, 2026-12-06): the variant
 * resolution every velocity material is built from — the
 * base resolution above, with the priority downgrade
 * applied (resolveVelocityUnitDowngrade in the preamble
 * module): while the GPU reports at most the 16-unit floor
 * and the give-back ladder still leaves the fragment over
 * the floor, the standing additions drop in the decided
 * priority order until it fits. On any other GPU the base
 * resolution passes through unchanged.
 */
export function velocityVariantOptions(config: ParticleConfig, texSize?: number): VelocityFragmentVariantOptions {
  const { options } = resolveVelocityUnitDowngrade(
    velocityVariantOptionsBase(config, texSize),
    getMaxTextureImageUnits(),
  );
  return options as VelocityFragmentVariantOptions;
}

/** The classes the B-REM-1 downgrade drops for this
 *  config (empty while nothing is dropped). Feeds the
 *  notice store; recomputed on config changes only. */
export function velocityDowngradeClasses(config: ParticleConfig, texSize?: number): VelocityDowngradeClass[] {
  return resolveVelocityUnitDowngrade(
    velocityVariantOptionsBase(config, texSize),
    getMaxTextureImageUnits(),
  ).dropped;
}

export function createVelSimMaterial(texSize: number, config: ParticleConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:         { value: null },
      uVelTex:         { value: null },
      // Same-system spawn (SPAWN stage 2): read only by the
      // spawn-kin variant of the velocity fragment; the
      // passes fill them per frame from the drive's supply.
      uSpawnKinBirthVelTex: { value: null },
      uSpawnKinBirthEnabled: { value: false },
      // CROWD-BEHAVIOR stage 2: read only by the crowd
      // behaviour variant of the velocity fragment; the
      // passes fill it from the runtime's multiplier bake.
      uCrowdBehaviorTex: { value: null },
      // E04-S1b: read only by the ORCA variant of the
      // velocity fragment; the passes fill them per frame
      // from the drive's supply.
      uOrcaSupplyTex: { value: null },
      uOrcaSupplyEnabled: { value: false },
      uDelta:          { value: 0.016 },
      uTime:           { value: 0 },
      uGravity:        { value: config.gpgpuGravity },
      uTurbulence:     { value: config.gpgpuTurbulence },
      uBounceRadius:   { value: config.gpgpuBounceRadius },
      uBounce:         { value: config.gpgpuBounce },
      uAudioBlast:     { value: 0 },
      uAudioSwirl:     { value: 0 },
      uNBodyEnabled:   { value: false },
      uNBodyStrength:  { value: 1.0 },
      uNBodySoftening: { value: 2.0 },
      uNBodyRepulsion: { value: 5.0 },
      uNBodySamples:   { value: 16 },
      // GS-19 physics mode (N-Body): read only by the
      // physics variant of the velocity fragment; inert
      // otherwise. The passes fill them per frame while
      // the acceleration pass stands (the runtime gate
      // stays false in replica stacks, whose materials
      // share this factory).
      uNBodyAccelTex:   { value: null },
      uNBodyAccelCurSide: { value: 0 },
      uNBodyPhysicsActive: { value: false },
      uNBodyPhysicsFirstStep: { value: true },
      uTexSizeF:       { value: texSize },
      uCurlEnabled:       { value: false },
      uCurlStrength:      { value: 1.0 },
      uCurlScale:         { value: 0.008 },
      uCurlSymmetry:      { value: 0 },
      uCurlMode:          { value: 0 },
      uCurlOctaves:       { value: 1 },
      uBoidsEnabled:      { value: false },
      uBoidsSeparation:   { value: 1.0 },
      uBoidsAlignment:    { value: 0.5 },
      uBoidsCohesion:     { value: 0.3 },
      uBoidsRadius:       { value: 30.0 },
      uAttractorEnabled:  { value: false },
      uAttractorType:     { value: 0 },
      uAttractorStrength: { value: 1.0 },
      uAttractorScale:    { value: 8.0 },
      uAttractorSpaceMode: { value: 0 },
      // Phase 27: declared in the shader only in the
      // attractor2 variant string; the entries are inert
      // otherwise.
      uAttractor2Enabled:  { value: false },
      uAttractor2Type:     { value: 0 },
      uAttractor2Strength: { value: 1.0 },
      uAttractor2Scale:    { value: 8.0 },
      uAttractor2SpaceMode: { value: 0 },
      // Phase 29: units 3 and 4, declared in the shader only
      // in their variant strings; inert otherwise.
      uAttractor3Enabled:  { value: false },
      uAttractor3Type:     { value: 0 },
      uAttractor3Strength: { value: 1.0 },
      uAttractor3Scale:    { value: 8.0 },
      uAttractor3SpaceMode: { value: 0 },
      uAttractor4Enabled:  { value: false },
      uAttractor4Type:     { value: 0 },
      uAttractor4Strength: { value: 1.0 },
      uAttractor4Scale:    { value: 8.0 },
      uAttractor4SpaceMode: { value: 0 },
      uLevyEnabled:       { value: false },
      uLevyStrength:      { value: 2.0 },
      uLevyRate:          { value: 6.0 },
      uKuramotoEnabled:   { value: false },
      uKuramotoCoupling:  { value: 2.0 },
      uKuramotoSpread:    { value: 1.0 },
      uKuramotoRadius:    { value: 60.0 },
      uParticleLifeEnabled:  { value: false },
      uParticleLifeStrength: { value: 1.0 },
      uParticleLifeRadius:   { value: 60.0 },
      uParticleLifeFriction: { value: 0.85 },
      uParticleLifeSpecies:  { value: 4 },
      uParticleLifeMatrix:   { value: new Float32Array(36) },
      uParticleLifePursue:   { value: 0 },
      uParticleLifeEvade:    { value: 0 },
      uParticleLifeVisionRange: { value: 120 },
      uParticleLifeVisionAngle: { value: 360 },
      uParticleLifeMaxSpeed: { value: 0 },
      uParticleLifeMeanderAmount: { value: 0 },
      uParticleLifeMeanderScale:  { value: 1 },
      uParticleLifeAvoid:         { value: 0 },
      uSteerAvoid:                { value: 0 },
      uSteerAvoidRange:           { value: 0 },
      // Crowd steering (Phase 20 stage 2): declared in the
      // shader only in the Phase 20 variant; the passes fill
      // these from resolveSteeringSeek per frame.
      uSteerSeekEnabled:          { value: false },
      uSteerSeekMode:             { value: 0 },
      uSteerSeekStrength:         { value: 1 },
      uSteerSeekMaxSpeed:         { value: 1 },
      uSteerSeekMaxForce:         { value: 0 },
      uSteerSeekTarget:           { value: new THREE.Vector3() },
      uSteerSeekTarget1:          { value: new THREE.Vector3() },
      uSteerSeekSlowingRadius:    { value: 50 },
      uSteerSeekStateSlot:        { value: 0 },
      uSteerSeekStateThreshold:   { value: 0.5 },
      uSteerSeekPath:             { value: new Float32Array(24) },
      uSteerSeekPathCount:        { value: 0 },
      uSteerSeekPathLookAhead:    { value: 20 },
      uSteerSeekPathRadius:       { value: 0 },
      // Crowd state machine (Round 84 gap 2): declared in the
      // shader only in the crowd variant; the passes fill these
      // from resolveCrowd per frame.
      uCrowdAvoidRange:           { value: 0 },
      uCrowdAvoidHysteresis:      { value: 0.2 },
      uCrowdAvoidStrength:        { value: 1 },
      uCrowdIdleSpeed:            { value: 0.05 },
      uCrowdIdleSpeedOut:         { value: 0.1 },
      uCrowdIdleRadius:           { value: 0 },
      uCrowdIdleDamping:          { value: 0.9 },
      uCrowdLaneCount:            { value: 1 },
      uCrowdLaneWidth:            { value: 20 },
      uCrowdLaneOffset:           { value: 0 },
      uCrowdLaneLateralGain:      { value: 1 },
      uCrowdLaneLookAheadScale:   { value: 1 },
      uCrowdMultiObstacleEnabled: { value: false },
      // Lifecycle grammar (Phase AB): gate off / legacy drag at
      // the defaults; the passes fill them from config per frame.
      uSpawnRate:   { value: 1.0 },
      uSpawnBurst:  { value: 1.0 },
      uSpawnTime:   { value: 0 },
      // Spawn allocator (stage 2, E2): read only by the
      // allocator variant of the velocity fragment; the
      // emitter-velocity uniforms likewise. The passes fill
      // them from config per frame.
      uSpawnRateEff:   { value: 1.0 },
      uSpawnClockTime: { value: 0 },
      uSpawnClockPrev: { value: 0 },
      // Spawn event demand (Layer 1 WP4, phase C): read
      // only by the event-demand variant of the velocity
      // fragment; the passes fill them from the authored
      // event's cumulative demand per frame.
      uSpawnEventDueFrac:     { value: 0 },
      uSpawnEventDuePrevFrac: { value: 0 },
      uEmitterVelDir:    { value: new THREE.Vector3(0, 1, 0) },
      uEmitterVelSpeed:  { value: 2 },
      uEmitterVelSpread: { value: 0.5 },
      uSpawnPulseInterval: { value: 0 },
      uSpawnPulseDuty:     { value: 0.3 },
      // Phase AX: cycles 0 / probability 1 = legacy pulse;
      // order mode 0 = legacy hash; event disabled.
      uSpawnPulseCycles:      { value: 0 },
      uSpawnPulseProbability: { value: 1 },
      uSpawnOrderTex:  { value: null },
      uSpawnOrderMode: { value: 0 },
      // Texture-unit fix (Grammar 2.0 stage 1): the live
      // variant derives the spawn gate value from the
      // initial-position texture divided by this normaliser
      // instead of sampling uSpawnOrderTex (see
      // gpgpuShaderSimulationVelocityPreamble.ts). Declared
      // in the shader only in the live variant string; the
      // entry is inert otherwise.
      uSpawnOrderMaxDist: { value: 0 },
      uSpawnEventEnabled: { value: false },
      uSpawnEventTime:    { value: 0 },
      uSpawnEventCount:   { value: 0 },
      uSpawnEventSpeed:   { value: 0 },
      uSpawnEventSpread:  { value: 0 },
      uDragRate:    { value: 1.1 },
      uMaxSpeed:    { value: 0 },
      uVortexEnabled:    { value: false },
      uVortexStrength:   { value: 1.0 },
      uVortexTilt:       { value: 0.0 },
      uWindEnabled:      { value: false },
      uWindStrength:     { value: 1.0 },
      uWindX:            { value: 1.0 },
      uWindY:            { value: 0.0 },
      uWindZ:            { value: 0.0 },
      uWindGust:         { value: 0.3 },
      // Wind volume (Phase AL): disabled is the legacy path.
      uWindVolumeEnabled:  { value: false },
      uWindVolumePos:      { value: new THREE.Vector3(0, 0, 0) },
      uWindVolumeRadius:   { value: 60.0 },
      uWindVolumeStrength: { value: 1.0 },
      // Field instances (Grammar 2.0 stage 2, B1): declared
      // in the shader only in the field-instances variant
      // string; the entries are inert otherwise. The passes
      // fill them from getFieldColumnSupply per frame.
      uColTex:               { value: null },
      uColWidth:             { value: 256 },
      uColHeight:            { value: 2 },
      uColFieldsBase:        { value: 0 },
      uColLayersBase:        { value: 0 },
      uFieldInstanceCount:   { value: 0 },
      uFieldLayerAttrEnabled: { value: false },
      // Field extension (Layer 1 WP5, phase D): declared in
      // the shader only in the fieldExt variant string; the
      // entries are inert otherwise. The passes fill them
      // from getColumnSupply per frame.
      uColFieldExtBase:      { value: 0 },
      uColLayerExtBase:      { value: 0 },
      uFieldExtAttrEnabled:  { value: false },
      // Path assets (Grammar 2.0 stage 2, B2): declared in
      // the shader only in the path-assets variant string;
      // the entries are inert otherwise. The passes fill
      // them from getColumnSupply per frame.
      uColPathsBase:         { value: 0 },
      uColPathHeadersBase:   { value: 0 },
      uPathAssetCount:       { value: 0 },
      uPathAssetSlot:        { value: -1 },
      // Emitter list (Layer 1 WP4, phase D3): declared in
      // the shader only in the emitter-list variant string;
      // the entries are inert otherwise. The passes fill
      // them from getColumnSupply per frame.
      uEmittersBase:         { value: 0 },
      uEmitterCount:         { value: 0 },
      // Relative drag / target speed (Grammar 2.0 stage 2,
      // B3): declared in the shader only in their variant
      // strings; the entries are inert otherwise. The passes
      // fill them from lib/gpgpuSpeedDragSpin per frame.
      uRelDragWindVel:       { value: new THREE.Vector3(0, 0, 0) },
      uRelDragRate:          { value: 0 },
      uRelDragSlot:          { value: -1 },
      // Wind mass/size link (XP §3, unit xp3-wind-mass):
      // declared in the shader only in its variant string;
      // the entry is inert otherwise. The passes fill it
      // from lib/gpgpuWindMass per frame.
      uWindMassSlot:         { value: -1 },
      // Group force house (unit U2-2): declared in the
      // shader only in the groupForce variant string; the
      // entries are inert otherwise. The passes fill them
      // from lib/gpgpuGroupForce per frame.
      uGroupForceEnabled:         { value: 0 },
      uGroupForceStrength:        { value: 1 },
      uGroupForceRadius:          { value: 60 },
      uGroupForceCollideStrength: { value: 1 },
      uGroupForceMatrix:          { value: new Float32Array(36) },
      uGroupForceCollide:         { value: new Float32Array(36) },
      // Shape collision (unit U3-5): declared in the shader
      // only in the shapeCollision variant string; the
      // entries are inert otherwise. The passes fill them
      // from lib/gpgpuShapeCollision per frame.
      uShapeCollisionEnabled:     { value: 0 },
      uShapeCollisionRestitution: { value: 0.2 },
      uShapeCollisionFriction:    { value: 0.4 },
      uShapeCollisionCount:       { value: 0 },
      uShapeCollisionShapes:      { value: new Float32Array(32) },
      uShapeCollisionAxes:        { value: new Float32Array(32) },
      uTargetSpeed:          { value: 0 },
      uTargetSpeedBlend:     { value: 1 },
      uTargetSpeedSlot:      { value: -1 },
      // Local time (Layer 1 WP9, phase D): declared in the
      // shader only in the local-time variant string; the
      // entries are inert otherwise. The passes fill them
      // from lib/gpgpuLocalTime per frame.
      uLocalTimeEntries:     { value: Array.from({ length: LOCAL_TIME_UNIFORM_VEC4S }, () => new THREE.Vector4()) },
      uLocalTimeCount:       { value: 0 },
      // Terrain slope flow (Phase AE): disabled + no texture is
      // the exact legacy path.
      uSlopeForceEnabled:  { value: false },
      uSlopeForceStrength: { value: 1.0 },
      uSlopeTex:           { value: null },
      uSlopeExtent:        { value: 1.0 },
      // Optical flow force (GS-07 premise work): disabled + no
      // texture is the exact legacy path.
      uFlowForceEnabled:  { value: false },
      uFlowForceStrength: { value: 1.0 },
      uPathFollowEnabled:        { value: false },
      uPathFollowStrength:       { value: 1.0 },
      uPathFollowSpeed:          { value: 2.0 },
      uPathFollowIndex:          { value: 0 },
      uPathFollowLookAhead:      { value: 0.5 },
      uPathFollowAttachEnabled:  { value: false },
      uPathFollowAttachStrength: { value: 1.0 },
      uPathFollowAttachRadius:  { value: 0.0 },
      uPathFollowAttachRelease: { value: 0.0 },
      uPathFollowAttachArcSlot:  { value: -1 },
      uPathFollowAttachPathSlot: { value: -1 },
      uFlowTex:           { value: null },
      uFlowExtent:        { value: 1.0 },
      // Ocean live supply (OCEAN stage 2): filled per
      // frame by the passes from the supply registry.
      uOceanTex:          { value: null },
      uOceanExtent:       { value: 20.0 },
      uOceanBuoyancy:     { value: 2.0 },
      // Terrain collider (Phase AI): disabled + no texture is
      // the exact legacy path.
      uTerrainColliderEnabled: { value: false },
      uTerrainColliderTex:     { value: null },
      uTerrainExtent:          { value: 1.0 },
      uTerrainHeightWorld:     { value: 0.0 },
      uTerrainGradScale:       { value: 0.0 },
      uTerrainTexSize:         { value: 129.0 },
      uTerrainBounce:          { value: 0.5 },
      uTerrainFriction:        { value: 0.25 },
      // Named attributes + group gate (Phase AK): no texture and
      // every switch off is the exact legacy path.
      uAttrTex:           { value: null },
      uAttrEnabled:       { value: false },
      uAttrForceEnabled:  { value: false },
      uAttrForceSlot:     { value: -1 },
      uAttrForceAmount:   { value: 1.0 },
      uGroupEnabled:      { value: false },
      uGroupSlot:         { value: 0 },
      uGroupMode:         { value: 1 },
      uGroupLow:          { value: 0.25 },
      uGroupHigh:         { value: 0.75 },
      uGroupTarget:       { value: 0 },
      uGroupInvert:       { value: false },
      // Live particle rules (Grammar 2.0 1A): the REP output
      // texture + its resolved enable, set per frame in
      // runSimulationPasses.
      uRuleLiveTex:       { value: null },
      uRuleLiveEnabled:   { value: false },
      // Merged supply (stage 2 texture-unit follow-up):
      // declared in the shader only in the merged variant
      // string; inert otherwise. The passes fill them from
      // the merged plan per frame.
      uMergedTex:         { value: null },
      uMergedTexHeight:   { value: 1 },
      // Rule velocity effects (action vocabulary expansion,
      // GPU consumption stage): the effects pass's carrier
      // texture + its resolved enable, set per frame in
      // runSimulationPasses. Declared in the shader only in
      // the ruleVelEffects variant string; inert otherwise.
      uRuleVelFxTex:      { value: null },
      uRuleVelFxEnabled:  { value: false },
      uWellEnabled:      { value: false },
      uWellStrength:     { value: 1.0 },
      uWellSoftening:    { value: 10.0 },
      uWellOrbit:        { value: 0.5 },
      uWellCount:        { value: 1 },
      uWellSpread:       { value: 70.0 },
      uElasticEnabled:   { value: false },
      uElasticStrength:  { value: 0.5 },
      uMagneticEnabled:  { value: false },
      uMagneticStrength: { value: 1.0 },
      uMagneticBX:       { value: 0.0 },
      uMagneticBY:       { value: 1.0 },
      uMagneticBZ:       { value: 0.0 },
      uSphEnabled:      { value: false },
      uSphPressure:     { value: 3.0 },
      uSphViscosity:    { value: 0.5 },
      uSphRadius:       { value: 40.0 },
      uSphRestDensity:  { value: 2.0 },
      uSphSurfaceTension: { value: 0 },
      uSphSurfaceSelectivity: { value: 0 },
      // Phase 24: declared in the shader only in the sphAkinci
      // variant string; the entry itself is inert otherwise.
      uSphSurfaceTensionAkinci: { value: 0 },
      // Surface force family: declared in the shader only in
      // the sheeter variant string; inert otherwise.
      uDensityRepelStrength: { value: 1 },
      uDensityRepelRadius: { value: 40 },
      uDensityRepelStride: { value: 1 },
      uDensityRepelSamples: { value: 1 },
      uDensityRepelSampleScale: { value: 1 },
      uDensityRepelRestDensity: { value: 2 },
      uSheeterStrength: { value: 0 },
      uSheeterSurfaceThreshold: { value: 0.15 },
      uSheeterRange: { value: 40.0 },
      uSheeterRestDensity: { value: 0 },
      // Grains (Phase AQ): disabled is the exact legacy path.
      uGrainsEnabled:     { value: false },
      uGrainsSize:        { value: 8.0 },
      uGrainsStiffness:   { value: 2.0 },
      uGrainsFriction:    { value: 0.6 },
      uGrainsCohesion:    { value: 0 },
      uGrainsRestitution: { value: 0 },
      uGrainsRestDamping: { value: 0.5 },
      // Neighbourhood scan (Phase 19): 0 = legacy subsample.
      uGrainsNeighborhood: { value: 0 },
      // Cell sort (Phase 19 fix2): written by the passes only
      // on frames where the sort ran; the legacy shader string
      // declares none of these, so the entries stay inert there.
      uGrainsSortTex:     { value: null },
      uGrainsCellSort:    { value: false },
      // XSPH (Stage C): written by the passes while the pile
      // plan is active; the stock shader string declares
      // neither, so the entries stay inert there.
      uGrainsXsphStrength: { value: 0 },
      uGrainsSupport:      { value: 16 },
      uGrainsCellOrigin:  { value: 0 },
      uGrainsCellSize:    { value: 1 },
      uGrainsCellDims:    { value: new THREE.Vector3(1, 1, 1) },
      // Vellum (Phase AR): disabled is the exact legacy path.
      uVellumEnabled:     { value: false },
      uVellumMode:        { value: 0 },
      uVellumPressure:    { value: 0 },
      uVellumDamping:     { value: 0 },
      // Rigid bodies (Phase AU): disabled is the exact legacy path.
      uRigidEnabled:      { value: false },
      uRigidCellTex:      { value: null },
      uRigidBodyTex:      { value: null },
      // Coupling stage 2: free-particle mix (off = verbatim).
      uRigidFreeEnabled:  { value: false },
      uRigidFreeFraction: { value: 0 },
      uRigidBodyCount:    { value: 0 },
      uRigidFreeBounce:   { value: 0 },
      // Pyro (Phase AS): disabled is the exact legacy path.
      uPyroEnabled:       { value: false },
      uPyroTemperature:   { value: 1.0 },
      uPyroBuoyancy:      { value: 1.2 },
      uPyroCooling:       { value: 1.0 },
      uPyroDisturbance:   { value: 1.0 },
      uPyroDisturbanceHeat: { value: 1.0 },
      uVFieldEnabled:   { value: false },
      uVFieldType:      { value: 2 },
      uVFieldStrength:  { value: 1.0 },
      uVFieldScale:     { value: 0.005 },
      uSpringEnabled:   { value: false },
      uSpringStrength:  { value: 1.0 },
      uInitPosTex:      { value: null },
      uMorphEnabled:    { value: false },
      uMorphTex:        { value: null },
      uMorphNormalTex:  { value: null },
      uMorphObjNormalSpeed: { value: 0.0 },
      uMorphKickStart:  { value: 0.0 },
      uAgeEnabled:      { value: false },
      uAgeMax:          { value: 6.0 },
      // Signal & time grammar (Phase AC): curl evolution speed +
      // sim age curves. Defaults are the exact legacy neutrals.
      uCurlSpeed:       { value: 1.0 },
      uAgeCurveVelocityEnabled: { value: false },
      uAgeCurveVelocity: { value: [1, 1, 1, 1, 1] },
      uAgeCurveForceEnabled: { value: false },
      uAgeCurveForce: { value: [1, 1, 1, 1, 1] },
      // Age free curves (Grammar 2.0 stage 2, B4): declared
      // in the shader only in the age-free variant strings;
      // the entries hold the padded identity asset otherwise.
      uAgeCurveVelocityFreeT: { value: [0, 1, 1, 1, 1, 1, 1, 1] },
      uAgeCurveVelocityFreeV: { value: [1, 1, 1, 1, 1, 1, 1, 1] },
      uAgeCurveForceFreeT: { value: [0, 1, 1, 1, 1, 1, 1, 1] },
      uAgeCurveForceFreeV: { value: [1, 1, 1, 1, 1, 1, 1, 1] },
      uMorphStrength:   { value: 3.0 },
      uMorphOrbitSpeed: { value: 0.3 },
      uMorphReplicaPhaseGain: { value: 0.0 },
      // Replica independent simulation (Phase W2): per-stack
      // field seed / clock offsets and the global-layout remap.
      // All zero for the shared pair, where they are exact
      // neutrals; the stack runner sets them per stack.
      uReplicaSeedOffset:   { value: new THREE.Vector3(0, 0, 0) },
      uReplicaTimeOffset:   { value: 0.0 },
      uStackMode:           { value: 0.0 },
      uStackGlobalStart:    { value: 0.0 },
      uStackGlobalTexSizeF: { value: 0.0 },
      uSpeed:           { value: 1.0 },
      uSdfEnabled:      { value: false },
      uSdfShape:        { value: 0 },
      uSdfX:            { value: 0.0 },
      uSdfY:            { value: 0.0 },
      uSdfZ:            { value: 0.0 },
      uSdfSize:         { value: 80.0 },
      uSdfBounce:       { value: 0.5 },
      // Mesh SDF collider (Phase BY): disabled + no texture is
      // the exact legacy path.
      uMeshSdfEnabled:    { value: false },
      uMeshSdfTex:        { value: null },
      uMeshSdfOrigin:     { value: new THREE.Vector3(0, 0, 0) },
      uMeshSdfDomainWorld: { value: 1.0 },
      uMeshSdfScale:      { value: 0.0 },
      uMeshSdfVoxelWorld: { value: 0.0 },
      uMeshSdfBounce:     { value: 0.5 },
      uMeshSdfFriction:   { value: 0.25 },
      // Multi-body mesh SDF: disabled + count 0 is the exact
      // legacy path (the atlas reuses uMeshSdfTex above).
      uMeshSdfMultiEnabled: { value: false },
      uMeshSdfBodyCount:    { value: 0 },
      uMeshSdfBodyOrigin:   { value: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)] },
      uMeshSdfBodyDomain:   { value: [1.0, 1.0, 1.0, 1.0] },
      uMeshSdfBodyScale:    { value: [0.0, 0.0, 0.0, 0.0] },
      uMeshSdfBodyVoxel:    { value: [0.0, 0.0, 0.0, 0.0] },
      uMeshSdfBodyCell:     { value: [new THREE.Vector2(0, 0), new THREE.Vector2(0, 0), new THREE.Vector2(0, 0), new THREE.Vector2(0, 0)] },
      uMeshSdfBodyBounce:   { value: [0.5, 0.5, 0.5, 0.5] },
      uMeshSdfBodyFriction: { value: [0.25, 0.25, 0.25, 0.25] },
      // Scene depth collider (UE5 #12): declared in the
      // shader only in its variant string; the entries are
      // inert otherwise. The passes fill them from
      // lib/sceneDepth.ts per frame.
      uDepthTex:               { value: null },
      uDepthViewProjection:    { value: new THREE.Matrix4() },
      uDepthInvViewProjection: { value: new THREE.Matrix4() },
      uDepthCameraPosition:    { value: new THREE.Vector3(0, 0, 0) },
      uDepthTexSize:           { value: new THREE.Vector2(1, 1) },
      uDepthCollisionLive:     { value: false },
      uDepthCollisionBounce:   { value: 0.4 },
      uDepthCollisionFriction: { value: 0.1 },
      uDepthCollisionMargin:   { value: 0.05 },
      // SDF stick (U1-7): declared in the shader only in
      // its variant string; the entries are inert
      // otherwise. The passes fill them per frame.
      uStickTex:               { value: null },
      uStickEnabled:           { value: false },
      uFloorEnabled:    { value: false },
      uFloorY:          { value: -110.0 },
      uFloorBounce:     { value: 0.62 },
      uMouseEnabled:    { value: false },
      uMousePos:        { value: new THREE.Vector3(0, 0, 0) },
      uMouseStrength:   { value: 2.0 },
      uMouseRadius:     { value: 150.0 },
      uMouseMode:       { value: 0 },
      uMousePaintRate:  { value: 0.6 },
      // Multi-touch (Phase AO): count 0 = the multi block never
      // runs; positions are only written while the key is on.
      uMousePosMulti:   { value: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)] },
      uMouseCount:      { value: 0 },
      uFluidEnabled:    { value: false },
      uFluidTex:        { value: null },
      uFluidInfluence:  { value: 0.8 },
      uFluidScale:      { value: 1.5 },
      // FLIP layer (Phase AT): set only by the FLIP field
      // pipeline in runFluidAdvectionPass; defaults keep the
      // G2P block inert and the legacy sample verbatim.
      uFlipEnabled:     { value: false },
      uFlipBaseTex:     { value: null },
      uFlipBlend:       { value: 0.95 },
      uFlipTransfer:    { value: 1.0 },
      // Pyro grid coupling (Phase CB): set only by
      // applyPyroGridCoupleUniforms on the main velocity
      // material; the defaults keep the G2P block inert (and
      // replica stacks, which never get them set, stay inert
      // like the FLIP layer above).
      uPyroGridCouple:  { value: false },
      uPyroGridVelTex:  { value: null },
      uPyroGridBaseTex: { value: null },
      uPyroGridBlend:   { value: 0 },
      uPyroGridTransfer: { value: 1.0 },
      uPyroGridVelScale: { value: 0 },
      uGridN:           { value: 1 },
      uAtlasSize:       { value: new THREE.Vector2(1, 1) },
      uAtlasTiles:      { value: new THREE.Vector2(1, 1) },
      uManualTrilinear: { value: false },
      uPyroGridBounds:  { value: new THREE.Vector4(0, 0, 0, 150) },
      // FLIP 3D coupling (Phase 19 stage 2): set only by
      // applyFlip3dCoupleUniforms; the defaults keep the G2P
      // block inert (own atlas uniforms — the 3D grid may run
      // at a different resolution than the Pyro grid).
      uFlip3dCouple:  { value: false },
      // Atlas merge (案B): uFlip3dVelTex / uFlip3dBaseTex are
      // no longer declared in the shader — both fields are
      // read from the merged atlas through uFlipBaseTex. The
      // entries stay (inert) so existing uniform objects keep
      // their shape; applyFlip3dCoupleUniforms no longer
      // assigns them.
      uFlip3dVelTex:  { value: null },
      uFlip3dBaseTex: { value: null },
      uFlip3dBaseTileOffset: { value: 0 },
      uFlip3dBlend:   { value: 0.95 },
      uFlip3dTransfer: { value: 1.0 },
      uFlip3dVelScale: { value: 0 },
      uFlip3dBounds:  { value: new THREE.Vector4(0, 0, 0, 150) },
      // Domain floor stop (FIX-R2-GS-FLOORVEL): read only
      // by the domain-floor variant of the velocity
      // fragment; inert otherwise. The passes fill it per
      // frame from -flip3dHalfExtent(config), exactly like
      // the position material's B2 uniform.
      uDomainFloorY: { value: -flip3dHalfExtent(config) },
      uFlip3dGridN:   { value: 1 },
      uFlip3dAtlasSize: { value: new THREE.Vector2(1, 1) },
      uFlip3dAtlasTiles: { value: new THREE.Vector2(1, 1) },
      uFlip3dManualTrilinear: { value: false },
    },
    vertexShader: SIM_VERT, fragmentShader: buildVelocityFragment('', undefined, velocityVariantOptions(config, texSize)),
  });
}

export function createPosSimMaterial(texSize: number, config: ParticleConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:        { value: null },
      uVelTex:        { value: null },
      uDelta:         { value: 0.016 },
      uSpeed:         { value: config.gpgpuSpeed },
      uBounceRadius:  { value: config.gpgpuBounceRadius },
      // Boundary clamp override (GS-06 plan 1, option B):
      // read only by the boundary-clamp variant of the
      // position fragment; inert otherwise. The passes fill
      // it from gpgpuBoundaryClampRadius per frame.
      uBoundaryClampRadius: { value: config.gpgpuBoundaryClampRadius },
      // Domain floor (GS-06 separation fix, B2): read only
      // by the domain-floor variant of the position
      // fragment; inert otherwise. The passes fill it per
      // frame from -flip3dHalfExtent(config).
      uDomainFloorY: { value: -flip3dHalfExtent(config) },
      // GS-19 physics mode (N-Body): read only by the
      // physics variant of the position fragment; inert
      // otherwise. The passes fill them per frame while
      // the acceleration pass stands.
      uNBodyAccelTex: { value: null },
      uNBodyAccelCurSide: { value: 0 },
      uNBodyStrength: { value: config.gpgpuNBodyStrength },
      uNBodyPhysicsActive: { value: false },
      uAgeEnabled:    { value: false },
      uAgeMax:        { value: 8.0 },
      // Lifetime jitter (Layer 1 WP4, phase C): read only
      // by the age-jitter variant of the position fragment;
      // the passes fill it from gpgpuAgeMaxJitter per frame.
      uAgeMaxJitter:  { value: 0 },
      uAgeReplicaStep: { value: 0 },
      uAgeReplicaCount: { value: 1 },
      uReplicaAgeBase: { value: 0 },
      uTexSizeF:      { value: texSize },
      // Vellum (Phase AR): gates the pointer-paint teleport only.
      uVellumEnabled: { value: false },
      // Grains projection (Phase 19): disabled is the exact
      // legacy position pass.
      uGrainsProjEnabled: { value: false },
      uGrainsSize:        { value: 8.0 },
      uGrainsProjection:  { value: 1 },
      uGrainsNeighborhood: { value: 0 },
      uGrainsSamples:     { value: 16 },
      // Cell sort (Phase 19 fix2): as on the velocity material.
      uGrainsSortTex:     { value: null },
      uGrainsCellSort:    { value: false },
      uGrainsCellOrigin:  { value: 0 },
      uGrainsCellSize:    { value: 1 },
      uGrainsCellDims:    { value: new THREE.Vector3(1, 1, 1) },
      // Shape collision projection (unit U3-5): declared in
      // the shader only in the shapeProjection variant
      // string; the entries are inert otherwise. The passes
      // fill them from lib/gpgpuShapeCollision per frame.
      uShapeProjEnabled:   { value: 0 },
      uShapeProjProjection: { value: 1 },
      uShapeProjMaxExtent: { value: 0 },
      uShapeProjCount:     { value: 0 },
      uShapeProjShapes:    { value: new Float32Array(32) },
      uShapeProjAxes:      { value: new Float32Array(32) },
      // Rigid bodies (Phase AU): disabled is the exact legacy path.
      uRigidEnabled:  { value: false },
      uRigidCellTex:  { value: null },
      uRigidBodyTex:  { value: null },
      // Coupling stage 2: free-particle mix (off = verbatim).
      uRigidFreeEnabled:  { value: false },
      uRigidFreeFraction: { value: 0 },
      uRigidBodyCount:    { value: 0 },
      uVerletEnabled: { value: false },
      uPrevPosTex:    { value: null },
      uSdfEnabled:    { value: false },
      uSdfShape:      { value: 0 },
      uSdfX:          { value: 0.0 },
      uSdfY:          { value: 0.0 },
      uSdfZ:          { value: 0.0 },
      uSdfSize:       { value: 80.0 },
      uSdfBounce:     { value: 0.5 },
      // Mesh SDF collider (Phase BY): disabled + no texture is
      // the exact legacy path.
      uMeshSdfEnabled:    { value: false },
      uMeshSdfTex:        { value: null },
      uMeshSdfOrigin:     { value: new THREE.Vector3(0, 0, 0) },
      uMeshSdfDomainWorld: { value: 1.0 },
      uMeshSdfScale:      { value: 0.0 },
      uMeshSdfVoxelWorld: { value: 0.0 },
      // Multi-body mesh SDF: disabled + count 0 is the exact
      // legacy path (the atlas reuses uMeshSdfTex above).
      uMeshSdfMultiEnabled: { value: false },
      uMeshSdfBodyCount:    { value: 0 },
      uMeshSdfBodyOrigin:   { value: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)] },
      uMeshSdfBodyDomain:   { value: [1.0, 1.0, 1.0, 1.0] },
      uMeshSdfBodyScale:    { value: [0.0, 0.0, 0.0, 0.0] },
      uMeshSdfBodyVoxel:    { value: [0.0, 0.0, 0.0, 0.0] },
      uMeshSdfBodyCell:     { value: [new THREE.Vector2(0, 0), new THREE.Vector2(0, 0), new THREE.Vector2(0, 0), new THREE.Vector2(0, 0)] },
      // Scene depth collider (UE5 #12): declared in the
      // shader only in its variant string; the entries are
      // inert otherwise. The passes fill them from
      // lib/sceneDepth.ts per frame.
      uDepthTex:               { value: null },
      uDepthViewProjection:    { value: new THREE.Matrix4() },
      uDepthInvViewProjection: { value: new THREE.Matrix4() },
      uDepthCameraPosition:    { value: new THREE.Vector3(0, 0, 0) },
      uDepthTexSize:           { value: new THREE.Vector2(1, 1) },
      uDepthCollisionLive:     { value: false },
      uDepthCollisionBounce:   { value: 0.4 },
      uDepthCollisionFriction: { value: 0.1 },
      uDepthCollisionMargin:   { value: 0.05 },
      // SDF stick (U1-7): declared in the shader only in
      // its variant string; the entries are inert
      // otherwise. The passes fill them per frame.
      uStickTex:               { value: null },
      uStickEnabled:           { value: false },
      // Floor bounce + pointer paint (B3)
      uTime:          { value: 0 },
      uFloorEnabled:  { value: false },
      uFloorY:        { value: -110.0 },
      // Terrain collider (Phase AI): disabled + no texture is
      // the exact legacy path.
      uTerrainColliderEnabled: { value: false },
      uTerrainColliderTex:     { value: null },
      uTerrainExtent:          { value: 1.0 },
      uTerrainHeightWorld:     { value: 0.0 },
      uTerrainGradScale:       { value: 0.0 },
      uTerrainTexSize:         { value: 129.0 },
      uMouseEnabled:  { value: false },
      uMousePos:      { value: new THREE.Vector3(0, 0, 0) },
      uMouseRadius:   { value: 150.0 },
      uMouseMode:     { value: 0 },
      uMousePaintRate:{ value: 0.6 },
      // Multi-touch (Phase AO): same contract as the velocity pass.
      uMousePosMulti: { value: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)] },
      uMouseCount:    { value: 0 },
      // Light emitter respawn (Phase T): off unless the emit shape
      // is 'light'; the position then mirrors the light keys.
      uEmitLight:     { value: false },
      uEmitLightPos:  { value: new THREE.Vector3(0, 0, 0) },
      // Emitter respawn shape / transform (stage 2, E1/E0):
      // read only by the emitter variants of the position
      // fragment; resolved per frame in runSimulationPasses.
      uRespawnShape:  { value: 0 },
      uEmitterPos:    { value: new THREE.Vector3(0, 0, 0) },
      uEmitterRotScale: { value: new THREE.Matrix3() },
      // Emission sources (stage 2, E3): read only by the
      // emission variants of the position fragment; resolved
      // per frame in runSimulationPasses.
      uEmitCloudTex:  { value: null },
      // EMIT-REF stage 2: read only by the reference-cloud
      // form of the list / cloud placements; the passes fill
      // it from the runtime's combined cloud texture.
      uEmitRefCloudTex: { value: null },
      uEmitPath:      { value: Array.from({ length: 8 }, () => new THREE.Vector3()) },
      uEmitPathCum:   { value: [0, 0, 0, 0, 0, 0, 0, 0] },
      uEmitPathCount: { value: 0 },
      // Path-asset emission (stage 2, B2): read only by the
      // asset variant of the position fragment; the passes
      // fill them from getColumnSupply per frame.
      uEmitColTex:      { value: null },
      uEmitColWidth:    { value: 256 },
      uEmitColHeight:   { value: 2 },
      uEmitPathBase:    { value: 0 },
      uEmitPathTexCount: { value: 0 },
      // Emitter list (Layer 1 WP4, phase D2): read only by
      // the emitterList variant of the position fragment;
      // the passes fill them from getColumnSupply per frame.
      uEmittersBase:    { value: 0 },
      uEmitterCount:    { value: 0 },
      uEmitMaskEnabled: { value: false },
      // Distribution layer + shader seed (stage 2, B5): read
      // only by the B5 variants of the position fragment;
      // resolved per frame in runSimulationPasses.
      uDistOps:       { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
      uDistOpCount:   { value: 0 },
      // Local time (Layer 1 WP9, phase D): read only by the
      // local-time variant of the position fragment; the
      // passes fill them from lib/gpgpuLocalTime per frame.
      uLocalTimeEntries: { value: Array.from({ length: LOCAL_TIME_UNIFORM_VEC4S }, () => new THREE.Vector4()) },
      uLocalTimeCount:   { value: 0 },
      // Deform stack (Layer 1 WP8, phase D): read only by
      // the deform variant of the position fragment; the
      // passes fill them from lib/gpgpuDeformStack per frame.
      uDeformOps:       { value: Array.from({ length: DEFORM_UNIFORM_VEC4S }, () => new THREE.Vector4()) },
      uDeformOpCount:   { value: 0 },
      // Deform FFD column (Layer 1 WP8, phase D): read only
      // by the deform FFD sub-variant; the passes fill them
      // from the column supply per frame.
      uDeformColTex:    { value: null },
      uDeformColWidth:  { value: 256 },
      uDeformColHeight: { value: 2 },
      uDeformFfdBase:   { value: 0 },
      uShaderSeedPhase: { value: 0 },
      // Lifecycle grammar (Phase AB): spawn gate + kill conditions.
      uSpawnRate:   { value: 1.0 },
      uSpawnBurst:  { value: 1.0 },
      uSpawnTime:   { value: 0 },
      // Spawn allocator (stage 2, E2): read only by the
      // allocator / rule-gate variants of the position
      // fragment; the passes fill them per frame.
      uSpawnRateEff:   { value: 1.0 },
      uSpawnClockTime: { value: 0 },
      uSpawnClockPrev: { value: 0 },
      // Spawn event demand (Layer 1 WP4, phase C): read
      // only by the event-demand variant of the position
      // fragment; the passes fill them from the authored
      // event's cumulative demand per frame.
      uSpawnEventDueFrac:     { value: 0 },
      uSpawnEventDuePrevFrac: { value: 0 },
      uSpawnRuleGateEnabled: { value: false },
      // Same-system spawn (SPAWN stage 2): read only by the
      // spawn-kin variant of the position fragment; the
      // passes fill them per frame from the drive's supply.
      uSpawnKinBirthTex: { value: null },
      uSpawnKinBirthEnabled: { value: false },
      uSpawnPulseInterval: { value: 0 },
      uSpawnPulseDuty:     { value: 0.3 },
      // Phase AX: cycles 0 / probability 1 = legacy pulse;
      // order mode 0 = legacy hash; event disabled.
      uSpawnPulseCycles:      { value: 0 },
      uSpawnPulseProbability: { value: 1 },
      uSpawnOrderTex:  { value: null },
      uSpawnOrderMode: { value: 0 },
      // Texture-unit fix (Grammar 2.0 stage 1): the live
      // variant declares uInitPosTex + this normaliser in
      // place of uSpawnOrderTex and derives the spawn gate
      // value identically to the velocity pass (see
      // gpgpuShaderSimulationPosition.ts). Both entries are
      // inert outside the live variant string.
      uInitPosTex:        { value: null },
      uSpawnOrderMaxDist: { value: 0 },
      uSpawnEventEnabled: { value: false },
      uSpawnEventTime:    { value: 0 },
      uSpawnEventCount:   { value: 0 },
      // Emission curve (Phase AJ): off + identity arrays is the
      // exact legacy respawn path.
      uEmissionCurveEnabled: { value: false },
      uEmissionCurvePeriod:  { value: 8 },
      uEmissionCurveT:       { value: [0, 1, 1, 1, 1, 1, 1, 1] },
      uEmissionCurveV:       { value: [1, 1, 1, 1, 1, 1, 1, 1] },
      uKillBoundary: { value: false },
      uKillMask:     { value: false },
      uCollisionLifeLoss: { value: 0 },
      uCollisionKill: { value: false },
      uKillMaskTex:  { value: null },
      uKillMaskThreshold: { value: 0.5 },
      uKillMaskInvert: { value: false },
      // Group kill (Phase DG): attribute bake + gate uniforms,
      // resolved per frame in runSimulationPasses.
      uGroupKillEnabled: { value: false },
      // Particle rule kill (G10 stage 1), resolved per frame
      // in runSimulationPasses alongside the group kill.
      uParticleRuleKillEnabled: { value: false },
      // Live particle rule kill (Grammar 2.0 1A), resolved per
      // frame in runSimulationPasses alongside the baked kill.
      uParticleRuleLiveKillEnabled: { value: false },
      // Live true-kill (Grammar 2.0 1C), resolved per frame
      // in runSimulationPasses alongside the live kill.
      uParticleRuleLiveTrueKillEnabled: { value: false },
      // Live pin hold (RULE-SWITCH-GPU), resolved per frame
      // in runSimulationPasses alongside the live kill.
      uParticleRuleLivePinnedEnabled: { value: false },
      uRuleLiveTex:  { value: null },
      // Split reservation kill gate (unit #501): the
      // confirmation texture the scene supplies on REP
      // evaluation frames while a reserved split level
      // stands, and its enable; inert (null / false) while
      // no split level is bound, which keeps the true-kill
      // segment on its exact legacy path.
      uSplitKillTex: { value: null },
      uSplitKillGateEnabled: { value: false },
      // Merged supply (stage 2 texture-unit follow-up): the
      // live reads' y scale, declared only in the merged
      // position variant; inert otherwise.
      uLiveTexYScale: { value: 1 },
      uAttrTex:      { value: null },
      uGroupSlot:    { value: 0 },
      uGroupMode:    { value: 1 },
      uGroupLow:     { value: 0.25 },
      uGroupHigh:    { value: 0.75 },
      uGroupInvert:  { value: false },
    },
    vertexShader: SIM_VERT, fragmentShader: buildPositionFragment({ grainsProjection: grainsProjectionActive(config), grainsCellSort: resolveGrainsCellSortActive(config, getMaxTextureImageUnits()), particleRules: hasEffectiveRulesWithSets(config.gpgpuParticleRules ?? '', config.gpgpuRuleSets ?? ''), particleRulesLive: liveRulesPresent(config), particleRulesLiveMerged: mergedSupplyActive(config, texSize), emitterShape: emitterRespawnShapeActive(config), emitterTransform: emitterTransformActive(config), spawnAlloc: spawnAllocVariantActive(config), spawnEventDemand: spawnEventDemandVariantActive(config, texSize), ageJitter: ageJitterVariantActive(config), spawnRuleGate: spawnRuleGateKeyOn(config) && liveSpawnPresent(config), spawnKin: spawnKinActive(config), pathAssets: steeringPathAssetActive(config), crowdPathAssets: steeringCrowdPathAssetActive(config), flowForce: !!config.gpgpuFlowForceEnabled, ruleVelEffects: ruleVelEffectsActive(config), pathFollow: pathFollowActive(config), crowdBehavior: crowdBehaviorSupplyStands(config), ocean: oceanActive(config), emitterCloud: emissionCloudActive(config), emitterPath: emissionPathActive(config) && !emissionPathAssetActive(config), emitterPathAsset: emissionPathAssetActive(config), emitterList: emitterListActive(config), emitterRefCloud: emitterRefSourceStands(config), emitterMask: emissionMaskVariantActive(config), fieldInstances: fieldInstancesActive(config), emitDistribution: distributionActive(config), emitDeform: deformVariantActive(config), emitDeformFfd: deformColumnActive(config), localTime: localTimeVariantActive(config), shaderSeed: shaderSeedActive(config), rigidFree: !!config.gpgpuRigidFreeEnabled, rigidFreeIntHash: rigidFreeCaptureVariantActive(config), parkedHold: !!config.gpgpuFlipParkedHoldEnabled, boundaryClamp: (config.gpgpuBoundaryClampRadius ?? 0) > 0, domainFloor: flip3dActive(config), nbodyPhysics: nbodyPhysicsActive(config, texSize), depthCollision: depthCollisionActive(config), stick: sdfStickKeyOn(config), shapeProjection: shapeCollisionActive(config) }),
  });
}

// Vellum projection material (Phase AR): one Jacobi iteration of
// the distance-constraint solve. Shared-path only — the replica
// stacks never receive it (the solver is resolved off while
// stacks are active, mirroring the morph suppression).
export function createVellumProjMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:          { value: null },
      uVellumRestTex:   { value: null },
      uVellumStateTex:  { value: null },
      uVellumTearEnabled: { value: false },
      uVellumMode:      { value: 0 },
      uVellumStiffness: { value: 0.8 },
      uVellumBend:      { value: 0.3 },
      uVellumPin:       { value: 1 },
      uVellumStripRows: { value: 0 },
      uVellumGlue:      { value: 0 },
      uVellumGlueStateEnabled: { value: false },
      uVellumTearGap:   { value: 0 },
      uTexSizeF:        { value: texSize },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_PROJ_FRAG,
  });
}

// Vellum tear-state material (Phase AR): updates the link
// survival texture from the frame-start positions.
export function createVellumStateMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:          { value: null },
      uVellumRestTex:   { value: null },
      uVellumStateTex:  { value: null },
      uVellumTear:      { value: 0 },
      uVellumMode:      { value: 0 },
      uVellumPin:       { value: 1 },
      uVellumStripRows: { value: 0 },
      uVellumGlueBreak: { value: 0 },
      uTexSizeF:        { value: texSize },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_STATE_FRAG,
  });
}

// Vellum stitch material (Phase BB): the velocity-coupling
// sweep over the structural links. Shared-path only, like the
// other Vellum materials.
export function createVellumVelMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uVelTex:          { value: null },
      uVellumStateTex:  { value: null },
      uVellumTearEnabled: { value: false },
      uVellumMode:      { value: 0 },
      uVellumStitch:    { value: 0 },
      uVellumPin:       { value: 1 },
      uVellumStripRows: { value: 0 },
      uTexSizeF:        { value: texSize },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_VEL_FRAG,
  });
}

// Vellum XPBD materials (Phase 19 stage 3): created always
// (cheap ShaderMaterial shells) but only ever RUN while
// solverMode = 'xpbd' and the xpbd pool exists — legacy mode
// never renders with them.
export function createVellumXpbdClearMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uClearValue: { value: new THREE.Vector4(0, 0, 0, 0) } },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_XPBD_CLEAR_FRAG,
  });
}
export function createVellumXpbdLambdaMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uVellumRestTex: { value: null },
      uVellumStateTex: { value: null }, uLambdaTex: { value: null },
      uVellumTearEnabled: { value: false }, uVellumGlueStateEnabled: { value: false },
      uVellumMode: { value: 0 }, uVellumPin: { value: 1 }, uVellumStripRows: { value: 0 }, uLambdaSet: { value: 0 },
      uAlphaTilde: { value: 0 }, uAlphaTildeBend: { value: 0 },
      uVellumGlue: { value: 0 }, uTexSizeF: { value: texSize },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_XPBD_LAMBDA_FRAG,
  });
}
export function createVellumXpbdProjMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uVellumRestTex: { value: null },
      uVellumStateTex: { value: null }, uLambda0Tex: { value: null }, uLambda1Tex: { value: null },
      uVellumTearEnabled: { value: false }, uVellumGlueStateEnabled: { value: false },
      uVellumMode: { value: 0 }, uVellumPin: { value: 1 }, uVellumStripRows: { value: 0 },
      uVellumGlue: { value: 0 }, uVellumTearGap: { value: 0 },
      uXpbdRelaxation: { value: 0.25 }, uTexSizeF: { value: texSize },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_XPBD_PROJ_FRAG,
  });
}
export function createVellumVolumeReduceMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSrcTex: { value: null }, uPosTex: { value: null },
      uLevel0: { value: true }, uSrcSizeF: { value: texSize },
      uTexSizeF: { value: texSize }, uVellumMode: { value: 1 }, uVellumPin: { value: 1 }, uVellumStripRows: { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_VOLUME_REDUCE_FRAG,
  });
}
export function createVellumVolumeProjMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uVolumeTex: { value: null }, uRestVolume: { value: 0 },
      uTargetRatio: { value: 1 }, uAlphaTildeVol: { value: 0 }, uVolumeDenom: { value: 1 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_VOLUME_PROJ_FRAG,
  });
}
export function createVellumVolumeApplyMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uLambdaVolTex: { value: null }, uVellumGradTex: { value: null },
      uVellumMode: { value: 1 }, uVellumPin: { value: 1 }, uVellumStripRows: { value: 0 }, uTexSizeF: { value: texSize },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_VOLUME_APPLY_FRAG,
  });
}
// Vellum mesh-topology materials (CLOTH-GPU): the
// connection-table form of the XPBD solve. Created always
// like the grid XPBD shells; they RUN only while the mesh
// supply stands (lib/vellumMeshGpuSupply.ts).
export function createVellumMeshLambdaMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uLinkTex: { value: null }, uStateTex: { value: null }, uInvMassTex: { value: null },
      uLinkSizeF: { value: new THREE.Vector2(1, 1) }, uTexSizeF: { value: texSize },
      uAlphaTilde: { value: 0 }, uAlphaTildeBend: { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_MESH_LAMBDA_FRAG,
  });
}
export function createVellumMeshApplyMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uVellumRestTex: { value: null },
      uLinkTex: { value: null }, uLambdaTex: { value: null }, uStateTex: { value: null },
      uAdjTex: { value: null }, uInvMassTex: { value: null },
      uLinkSizeF: { value: new THREE.Vector2(1, 1) }, uTexSizeF: { value: texSize },
      uAdjWidthF: { value: texSize }, uMaxDegree: { value: 0 },
      uXpbdRelaxation: { value: 0.25 }, uVellumTearGap: { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_MESH_APPLY_FRAG,
  });
}
// Vellum tet volume (CONSTITUTIVE stage 2): the payload
// splice's three materials (lib/vellumTetGpuSupply.ts).
export function createVellumTetLambdaMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uTetTex: { value: null }, uTargetTex: { value: null }, uInvMassTex: { value: null },
      uTetSizeF: { value: new THREE.Vector2(1, 1) }, uTexSizeF: { value: texSize },
      uAlphaTilde: { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_TET_LAMBDA_FRAG,
  });
}
export function createVellumTetApplyMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uTetTex: { value: null },
      uLambdaTex: { value: null }, uAdjTex: { value: null }, uInvMassTex: { value: null },
      uTetSizeF: { value: new THREE.Vector2(1, 1) }, uTexSizeF: { value: texSize },
      uAdjWidthF: { value: texSize }, uMaxDegree: { value: 0 },
      uXpbdRelaxation: { value: 0.25 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_TET_APPLY_FRAG,
  });
}
export function createVellumTetRelaxMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uTetTex: { value: null },
      uTargetPrevTex: { value: null }, uRestTex: { value: null },
      uTexSizeF: { value: texSize },
      uRelaxK: { value: 0 }, uTargetInit: { value: 1 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_TET_RELAX_FRAG,
  });
}
// XPBD goals (UNIFICATION stage 2): the goal pair's
// materials (lib/xpbdGoalsGpuSupply.ts).
export function createXpbdGoalsLambdaMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uGoalTex: { value: null }, uParamTex: { value: null },
      uAnchorTex: { value: null }, uInvMassTex: { value: null },
      uTexSizeF: { value: texSize }, uDtSub: { value: 1 / 60 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_XPBD_GOALS_LAMBDA_FRAG,
  });
}
export function createXpbdGoalsApplyMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uGoalTex: { value: null }, uParamTex: { value: null },
      uAnchorTex: { value: null }, uLambdaTex: { value: null },
      uAdjTex: { value: null }, uInvMassTex: { value: null },
      uGoalSizeF: { value: new THREE.Vector2(1, 1) }, uTexSizeF: { value: texSize },
      uAdjWidthF: { value: texSize }, uMaxGoalDegree: { value: 0 },
      uXpbdRelaxation: { value: 0.25 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_XPBD_GOALS_APPLY_FRAG,
  });
}
export function createVellumMeshSplatMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uTexSizeF: { value: texSize },
      uCellSize: { value: 0.05 },
    },
    vertexShader: SIM_VELLUM_MESH_SPLAT_VERT, fragmentShader: SIM_VELLUM_MESH_SPLAT_FRAG,
    depthTest: false, depthWrite: false, transparent: false,
  });
}
export function createVellumMeshCollideMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uHashTex: { value: null },
      uLinkTex: { value: null }, uAdjTex: { value: null }, uInvMassTex: { value: null },
      uLinkSizeF: { value: new THREE.Vector2(1, 1) }, uTexSizeF: { value: texSize },
      uAdjWidthF: { value: texSize }, uMaxDegree: { value: 0 },
      uVertexCountF: { value: 0 }, uThickness: { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_MESH_COLLIDE_FRAG,
  });
}
export function createVellumMeshStateMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uLinkTex: { value: null }, uStateTex: { value: null },
      uTexSizeF: { value: texSize },
      uVellumTear: { value: 0 }, uStateInit: { value: 1 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_MESH_STATE_FRAG,
  });
}
export function createVellumMeshVelMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uPrevPosTex: { value: null }, uVelTex: { value: null },
      uInvMassTex: { value: null },
      uDt: { value: 1 / 60 }, uSpeed: { value: 1 }, uVellumDamping: { value: 0.05 },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_MESH_VEL_FRAG,
  });
}
export function createVellumXpbdVelMaterial(texSize: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPosTex: { value: null }, uPrevPosTex: { value: null }, uVelTex: { value: null },
      uDt: { value: 1 / 60 }, uSpeed: { value: 1 }, uVellumDamping: { value: 0.05 },
      uVellumMode: { value: 0 }, uVellumPin: { value: 1 }, uVellumStripRows: { value: 0 }, uTexSizeF: { value: texSize },
    },
    vertexShader: SIM_VERT, fragmentShader: SIM_VELLUM_XPBD_VEL_FRAG,
  });
}

// ── Aux variant delivery (stage-4 gate fix round 2, B2) ──
// The six Aux materials live in state (not useMemo) because
// the variant swap effect below REPLACES them when the
// variant key flips: a fresh ShaderMaterial built around the
// SAME uniforms object (shared by reference — the passes'
// per-frame fills land unchanged) and the same vertex shader,
// with the replaced material disposed. The pre-fix swap
// rewrote fragmentShader on the shared instances; that was
// the one delivery path never runtime-verified since stage-4
// S6, and the G4-5 gate showed the trail variant never
// reaching the running program (zero spawns over all slots
// and emit ticks while the spawn logic itself is proven
// correct). A fresh material cannot inherit a stale compiled
// program, so replacement closes the whole class. The stock
// shader strings are untouched: at the defaults the initial
// materials build exactly the pre-fix strings (pinned by
// stage4-trail-aux-s6).
export interface ActiveAuxMaterials {
  vel: THREE.ShaderMaterial;
  pos: THREE.ShaderMaterial;
  inherit: THREE.ShaderMaterial;
  chainVel: THREE.ShaderMaterial;
  chainPos: THREE.ShaderMaterial;
  chainInherit: THREE.ShaderMaterial;
}
let activeAuxMaterials: ActiveAuxMaterials | null = null;
// Read by the ?diag=1 hook's captureAuxVariantInfo (the
// getActiveOrientPass pattern): which fragment strings the
// live Aux materials actually carry.
export function getActiveAuxMaterials(): ActiveAuxMaterials | null {
  return activeAuxMaterials;
}
function rebuildAuxMaterial(old: THREE.ShaderMaterial, fragmentShader: string): THREE.ShaderMaterial {
  const next = new THREE.ShaderMaterial({
    uniforms: old.uniforms,
    vertexShader: old.vertexShader,
    fragmentShader,
  });
  old.dispose();
  return next;
}

export function useGpgpuSimulationAssets({ config, texSize, simScene, simGeo }: UseGpgpuAssetsArgs) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const velSimMat = useMemo(() => createVelSimMaterial(texSize, config), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const posSimMat = useMemo(() => createPosSimMaterial(texSize, config), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumProjMat = useMemo(() => createVellumProjMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumStateMat = useMemo(() => createVellumStateMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumVelMat = useMemo(() => createVellumVelMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumXpbdClearMat = useMemo(() => createVellumXpbdClearMaterial(), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumXpbdLambdaMat = useMemo(() => createVellumXpbdLambdaMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumXpbdProjMat = useMemo(() => createVellumXpbdProjMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumVolumeReduceMat = useMemo(() => createVellumVolumeReduceMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumVolumeProjMat = useMemo(() => createVellumVolumeProjMaterial(), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumVolumeApplyMat = useMemo(() => createVellumVolumeApplyMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumXpbdVelMat = useMemo(() => createVellumXpbdVelMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumMeshLambdaMat = useMemo(() => createVellumMeshLambdaMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumMeshApplyMat = useMemo(() => createVellumMeshApplyMaterial(texSize), []);
  const vellumMeshVelMat = useMemo(() => createVellumMeshVelMaterial(), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumMeshStateMat = useMemo(() => createVellumMeshStateMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumMeshSplatMat = useMemo(() => createVellumMeshSplatMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumMeshCollideMat = useMemo(() => createVellumMeshCollideMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumTetLambdaMat = useMemo(() => createVellumTetLambdaMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumTetApplyMat = useMemo(() => createVellumTetApplyMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vellumTetRelaxMat = useMemo(() => createVellumTetRelaxMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const xpbdGoalsLambdaMat = useMemo(() => createXpbdGoalsLambdaMaterial(texSize), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const xpbdGoalsApplyMat = useMemo(() => createXpbdGoalsApplyMaterial(texSize), []);

  // Aux event emission materials (B3): the shared event uniforms are
  // declared in gpgpuShaderAux's AUX_EVENT_GLSL chunk; the passes in
  // gpgpuSimulationPasses.runAuxSimulationPasses fill them per frame.
  const [auxVelMat, setAuxVelMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      // Grammar connection (1D-3): declared in the shader
      // only in the ruleSpawn variant; the passes fill it
      // per frame with the REP's latest output.
      uMainRuleTex:  { value: null },
      uMainTexSizeF: { value: texSize },
      // U3-6b: declared in the shader only in the
      // fullPlacement / fromFilter variants; the passes
      // fill them per frame (guarded fills).
      uMainBirthTagTex:  { value: null },
      uAuxFromBirth:     { value: -1 },
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      uAuxLife:      { value: 0.75 },
      uAuxGravityScale: { value: 1.0 },
      uAuxDrag:      { value: 0 },
      uAuxCurl:      { value: 0 },
      // Spawn inheritance (1D-1): declared in the shader only
      // in the inherit-scale variant; the passes fill it per
      // frame from gpgpuAuxInheritVelScale.
      uAuxInheritVelScale: { value: 1.0 },
      // Child emitter (1D-2): declared in the shader only in
      // the emit variant; the passes fill them per frame.
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      // Trail mechanism (stage 4, S6): declared in the shader
      // only in the trail variant; the passes fill them per
      // frame from gpgpuTrailEmitInterval / gpgpuTrailEmitRate.
      uTrailEmitInterval: { value: 2 },
      uTrailEmitRate:     { value: 1.0 },
      uAgeEnabled:   { value: false },
      uAgeMax:       { value: 8.0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uFloorBounce:  { value: 0.62 },
      uBounceRadius: { value: 150.0 },
      uBounce:       { value: 0.65 },
      uGravity:      { value: 0.2 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
      // Phase 20 stage 4: declared in the shader only in the
      // SDF-splash variant; the passes fill these per frame.
      uSdfEnabled:   { value: false },
      uSdfShape:     { value: 0 },
      uSdfX:         { value: 0 },
      uSdfY:         { value: 0 },
      uSdfZ:         { value: 0 },
      uSdfSize:      { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxVelFrag({ sdfSplash: auxSdfSplashActive(config), inheritVelScale: auxInheritVelScaleActive(config), emit: auxEmitLevel1Active(config), ruleSpawn: auxRuleSpawnLevel1Active(config), trail: trailAuxActive(config), fullPlacement: auxFullPlacementLevel1Active(config), fromFilter: auxFromFilterLevel1Active(config) }),
  }));

  const [auxPosMat, setAuxPosMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uAuxVelOutTex: { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      // Grammar connection (1D-3): see auxVelMat above.
      uMainRuleTex:  { value: null },
      uMainTexSizeF: { value: texSize },
      // U3-6b: declared in the shader only in the
      // fullPlacement / fromFilter variants; the passes
      // fill them per frame (guarded fills).
      uMainBirthTagTex:  { value: null },
      uAuxFromBirth:     { value: -1 },
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      // Child emitter (1D-2): see auxVelMat above.
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      // Trail mechanism (stage 4, S6): declared in the shader
      // only in the trail variant; the passes fill them per
      // frame from gpgpuTrailEmitInterval / gpgpuTrailEmitRate.
      uTrailEmitInterval: { value: 2 },
      uTrailEmitRate:     { value: 1.0 },
      uAgeEnabled:   { value: false },
      uAgeMax:       { value: 8.0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uBounceRadius: { value: 150.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
      // Phase 20 stage 4: see auxVelMat above.
      uSdfEnabled:   { value: false },
      uSdfShape:     { value: 0 },
      uSdfX:         { value: 0 },
      uSdfY:         { value: 0 },
      uSdfZ:         { value: 0 },
      uSdfSize:      { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxPosFrag({ sdfSplash: auxSdfSplashActive(config), emit: auxEmitLevel1Active(config), ruleSpawn: auxRuleSpawnLevel1Active(config), trail: trailAuxActive(config), fullPlacement: auxFullPlacementLevel1Active(config), fromFilter: auxFromFilterLevel1Active(config) }),
  }));

  // Aux chain materials (Phase W1): one shared pair for levels 2
  // and 3 — the passes run sequentially per level with that level's
  // uniforms and salt, so a single material pair serves both. The
  // event uniforms are declared in AUX_CHAIN_EVENT_GLSL.
  const [auxChainVelMat, setAuxChainVelMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      uMainTexSizeF: { value: 128 },
      // U3-6b: declared in the shader only in the chain
      // fullPlacement variant; the passes fill them per
      // frame (guarded fills).
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uSrcCount:     { value: 4096 },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      uAuxLife:      { value: 0.75 },
      uAuxGravityScale: { value: 1.0 },
      uAuxDrag:      { value: 0 },
      uAuxCurl:      { value: 0 },
      // Spawn inheritance (1D-1): see auxVelMat above.
      uAuxInheritVelScale: { value: 1.0 },
      // Child emitter (1D-2): see auxVelMat above.
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      uChainSalt:    { value: 0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uFloorBounce:  { value: 0.62 },
      uBounceRadius: { value: 150.0 },
      uBounce:       { value: 0.65 },
      uGravity:      { value: 0.2 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxChainVelFrag({ inheritVelScale: auxInheritVelScaleActive(config), emit: auxEmitChainActive(config), fullPlacement: auxFullPlacementChainActive(config) }),
  }));

  const [auxChainPosMat, setAuxChainPosMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uAuxVelOutTex: { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      uMainTexSizeF: { value: 128 },
      // U3-6b: declared in the shader only in the chain
      // fullPlacement variant; the passes fill them per
      // frame (guarded fills).
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uSrcCount:     { value: 4096 },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      // Child emitter (1D-2): see auxVelMat above.
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      uChainSalt:    { value: 0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uBounceRadius: { value: 150.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxChainPosFrag({ emit: auxEmitChainActive(config), fullPlacement: auxFullPlacementChainActive(config) }),
  }));

  // Spawn inheritance write materials (Grammar 2.0 stage 1,
  // slice 1D-1): the sparse-write pass that mirrors the velocity
  // pass's spawn decision into the per-level inheritance
  // texture. The level-1 material re-evaluates the level-1 event
  // chunk (with the SDF-splash variant in step with the pair);
  // the chain material re-evaluates the chain event chunk and
  // copies the upper level's inheritance texel. The passes in
  // gpgpuSimulationPasses fill the uniforms per frame; the
  // materials render only while inheritance is on.
  const [auxInheritMat, setAuxInheritMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      // Grammar connection (1D-3): see auxVelMat above —
      // the inheritance write re-evaluates the ruleSpawn
      // decision, so it binds the REP texture too.
      uMainRuleTex:  { value: null },
      uMainTexSizeF: { value: texSize },
      // U3-6b: declared in the shader only in the
      // fullPlacement / fromFilter variants; the passes
      // fill them per frame (guarded fills).
      uMainBirthTagTex:  { value: null },
      uAuxFromBirth:     { value: -1 },
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      // Child emitter (1D-2): see auxVelMat above.
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      // Trail mechanism (stage 4, S6): declared in the shader
      // only in the trail variant; the passes fill them per
      // frame from gpgpuTrailEmitInterval / gpgpuTrailEmitRate.
      uTrailEmitInterval: { value: 2 },
      uTrailEmitRate:     { value: 1.0 },
      uAgeEnabled:   { value: false },
      uAgeMax:       { value: 8.0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uBounceRadius: { value: 150.0 },
      uMainAttrTex:  { value: null },
      uSpeciesCount: { value: 4 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
      // Phase 20 stage 4: declared only in the SDF-splash
      // variant of the event chunk.
      uSdfEnabled:   { value: false },
      uSdfShape:     { value: 0 },
      uSdfX:         { value: 0 },
      uSdfY:         { value: 0 },
      uSdfZ:         { value: 0 },
      uSdfSize:      { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxInheritFrag({ sdfSplash: auxSdfSplashActive(config), emit: auxEmitLevel1Active(config), ruleSpawn: auxRuleSpawnLevel1Active(config), trail: trailAuxActive(config), fullPlacement: auxFullPlacementLevel1Active(config), fromFilter: auxFromFilterLevel1Active(config) }),
  }));

  const [auxChainInheritMat, setAuxChainInheritMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      uMainTexSizeF: { value: 128 },
      // U3-6b: declared in the shader only in the chain
      // fullPlacement variant; the passes fill them per
      // frame (guarded fills).
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uSrcCount:     { value: 4096 },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      // Child emitter (1D-2): see auxVelMat above.
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      uChainSalt:    { value: 0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uBounceRadius: { value: 150.0 },
      uSrcInheritTex: { value: null },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxInheritFrag({ chain: true, emit: auxEmitChainActive(config), fullPlacement: auxFullPlacementChainActive(config) }),
  }));

  // Lineage write materials (GS-03 gap 1, stage A): the
  // sparse-write pass that mirrors the velocity pass's spawn
  // decision into the per-level lineage texture (parentId /
  // birth REP .g / cohort key / generation). Assembled like
  // the inheritance pair above — the level-1 material
  // re-evaluates the level-1 event chunk and reads the
  // parent's REP through uMainRepTex; the chain material
  // re-evaluates the chain chunk and propagates the upper
  // level's lineage texel. The passes in
  // gpgpuSimulationPasses fill the uniforms per frame; the
  // materials render only while the lineage key stands a
  // target.
  const [auxLineageMat, setAuxLineageMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      // The event chunk declares uMainRuleTex only in its
      // ruleSpawn variant; the lineage write binds the same
      // REP texture there too (its re-evaluation may carry
      // the ruleSpawn branch).
      uMainRuleTex:  { value: null },
      uMainRepTex:   { value: null },
      uMainTexSizeF: { value: texSize },
      // U3-6b: declared in the shader only in the
      // fullPlacement / fromFilter variants; the passes
      // fill them per frame (guarded fills).
      uMainBirthTagTex:  { value: null },
      uAuxFromBirth:     { value: -1 },
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      uTrailEmitInterval: { value: 2 },
      uTrailEmitRate:     { value: 1.0 },
      uAgeEnabled:   { value: false },
      uAgeMax:       { value: 8.0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uBounceRadius: { value: 150.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
      uSdfEnabled:   { value: false },
      uSdfShape:     { value: 0 },
      uSdfX:         { value: 0 },
      uSdfY:         { value: 0 },
      uSdfZ:         { value: 0 },
      uSdfSize:      { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxLineageFrag({ sdfSplash: auxSdfSplashActive(config), emit: auxEmitLevel1Active(config), ruleSpawn: auxRuleSpawnLevel1Active(config), trail: trailAuxActive(config), fullPlacement: auxFullPlacementLevel1Active(config), fromFilter: auxFromFilterLevel1Active(config) }),
  }));

  const [auxChainLineageMat, setAuxChainLineageMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      uMainTexSizeF: { value: 128 },
      // U3-6b: declared in the shader only in the chain
      // fullPlacement variant; the passes fill them per
      // frame (guarded fills).
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uSrcCount:     { value: 4096 },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      uChainSalt:    { value: 0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uBounceRadius: { value: 150.0 },
      uSrcLineageTex: { value: null },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxLineageFrag({ chain: true, emit: auxEmitChainActive(config), fullPlacement: auxFullPlacementChainActive(config) }),
  }));

  // Aux REP seed materials (GS-03 gap 1, stage B): the
  // lineage pair's siblings — the same event re-evaluation,
  // writing the fixed initial REP texel (mask 24351, .g =
  // the birth snapshot) into the level's Aux REP read target
  // on the spawn frame. Uniform sets mirror the lineage
  // pair's exactly (same heads, same event chunks); the
  // passes fill them alongside the lineage fill. The
  // materials render only while the Aux rules key stands an
  // Aux REP pass for the level.
  const [auxRepSeedMat, setAuxRepSeedMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      uMainRuleTex:  { value: null },
      uMainRepTex:   { value: null },
      uMainTexSizeF: { value: texSize },
      // U3-6b: declared in the shader only in the
      // fullPlacement / fromFilter variants; the passes
      // fill them per frame (guarded fills).
      uMainBirthTagTex:  { value: null },
      uAuxFromBirth:     { value: -1 },
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      uTrailEmitInterval: { value: 2 },
      uTrailEmitRate:     { value: 1.0 },
      uAgeEnabled:   { value: false },
      uAgeMax:       { value: 8.0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uBounceRadius: { value: 150.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
      uSdfEnabled:   { value: false },
      uSdfShape:     { value: 0 },
      uSdfX:         { value: 0 },
      uSdfY:         { value: 0 },
      uSdfZ:         { value: 0 },
      uSdfSize:      { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxRepSeedFrag({ sdfSplash: auxSdfSplashActive(config), emit: auxEmitLevel1Active(config), ruleSpawn: auxRuleSpawnLevel1Active(config), trail: trailAuxActive(config), fullPlacement: auxFullPlacementLevel1Active(config), fromFilter: auxFromFilterLevel1Active(config) }),
  }));

  const [auxChainRepSeedMat, setAuxChainRepSeedMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex:    { value: null },
      uAuxVelTex:    { value: null },
      uMainPosTex:   { value: null },
      uMainVelTex:   { value: null },
      uMainTexSizeF: { value: 128 },
      // U3-6b: declared in the shader only in the chain
      // fullPlacement variant; the passes fill them per
      // frame (guarded fills).
      uAuxPlaceShape:    { value: 0 },
      uAuxPlacePos:      { value: new THREE.Vector3() },
      uAuxPlaceRotScale: { value: new THREE.Matrix3() },
      uAuxPlaceRadius:   { value: 150.0 },
      uAuxPlaceLightPos: { value: new THREE.Vector3() },
      uSrcCount:     { value: 4096 },
      uAuxCount:     { value: 4096 },
      uAuxMode:      { value: 0 },
      uAuxIntensity: { value: 1.0 },
      uAuxSpeed:     { value: 26.0 },
      uAuxEmitRate:   { value: 30 },
      uAuxEmitShape:  { value: 0 },
      uAuxEmitSpread: { value: 0.5 },
      uChainSalt:    { value: 0 },
      uFloorEnabled: { value: false },
      uFloorY:       { value: -110.0 },
      uBounceRadius: { value: 150.0 },
      uSrcLineageTex: { value: null },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: buildAuxRepSeedFrag({ chain: true, emit: auxEmitChainActive(config), fullPlacement: auxFullPlacementChainActive(config) }),
  }));

  // Birth-assignment tag material (U3-6b): the ping-pong
  // update pass's material — a fixed fragment (no variants),
  // built from AUX_BIRTH_TAG_FRAG with the same SIM_VERT
  // vertex shader as the other sim materials; the passes
  // (runAuxBirthTagUpdate) fill its five uniforms per frame.
  const [auxBirthTagMat] = useState(() => new THREE.ShaderMaterial({
    uniforms: {
      uMainPosTex:      { value: null },
      uSpawnOrderTex:   { value: null },
      uPrevBirthTagTex: { value: null },
      uDelta:           { value: 0.016 },
      uAgeEnabled:      { value: false },
    },
    vertexShader: SIM_VERT, fragmentShader: AUX_BIRTH_TAG_FRAG,
  }));

  // Stage-4 gate fix round 2 (B2): publish the current Aux
  // materials for the ?diag=1 hook's variant readout. The
  // variant swap below replaces the materials, so the
  // registry follows the state values, not the first-render
  // instances; the cleanup clears only its own registration.
  useEffect(() => {
    activeAuxMaterials = {
      vel: auxVelMat,
      pos: auxPosMat,
      inherit: auxInheritMat,
      chainVel: auxChainVelMat,
      chainPos: auxChainPosMat,
      chainInherit: auxChainInheritMat,
    };
    return () => {
      if (activeAuxMaterials?.vel === auxVelMat) activeAuxMaterials = null;
    };
  }, [auxVelMat, auxPosMat, auxChainVelMat, auxChainPosMat, auxInheritMat, auxChainInheritMat]);

  const blitMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: { uTex: { value: null } },
    vertexShader: SIM_VERT, fragmentShader: BLIT_FRAG,
  }), []);

  const sortDepthMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:     { value: null },
      uViewMatrix: { value: new THREE.Matrix4() },
    },
    vertexShader: SIM_VERT, fragmentShader: SORT_DEPTH_FRAG,
  }), []);

  const bitonicMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uSortIn:   { value: null },
      uTexSizeF: { value: 64.0 },
      uStep:     { value: 0.0 },
      uStage:    { value: 0.0 },
    },
    vertexShader: SIM_VERT, fragmentShader: SORT_BITONIC_FRAG,
  }), []);

  // Grains cell sort (Phase 19 fix2): the cell-key pass feeding
  // the shared bitonic material above. The passes drive it only
  // while the runtime's sort pool exists (Grains on + complete
  // neighbourhood); the grid uniforms are rewritten per frame.
  const grainsCellKeyMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:          { value: null },
      uGrainsCellOrigin: { value: 0 },
      uGrainsCellSize:   { value: 1 },
      uGrainsCellDims:   { value: new THREE.Vector3(1, 1, 1) },
    },
    vertexShader: SIM_VERT, fragmentShader: GRAINS_CELL_KEY_FRAG,
  }), []);

  // Grains pile solver (Stage C): the lambda + delta materials
  // of the density-constraint iterations. The passes drive them
  // only while the runtime's pile targets exist (pile plan
  // active); the uniforms are rewritten per frame / iteration.
  const grainsPileLambdaMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:          { value: null },
      uTexSizeF:        { value: texSize },
      uGrainsSize:      { value: 8 },
      uGrainsSupport:   { value: 16 },
      uGrainsRho0:      { value: 0.003 },
      uGrainsSortTex:   { value: null },
      uGrainsCellSort:  { value: false },
      uGrainsCellOrigin: { value: 0 },
      uGrainsCellSize:   { value: 1 },
      uGrainsCellDims:   { value: new THREE.Vector3(1, 1, 1) },
    },
    vertexShader: SIM_VERT, fragmentShader: GRAINS_PILE_LAMBDA_FRAG,
  }), []);
  const grainsPileDeltaMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:          { value: null },
      uLambdaTex:       { value: null },
      uBasePosTex:      { value: null },
      uVelTex:          { value: null },
      uTexSizeF:        { value: texSize },
      uGrainsSize:      { value: 8 },
      uGrainsSupport:   { value: 16 },
      uGrainsRho0:      { value: 0.003 },
      uGrainsStiffness: { value: 0.25 },
      uGrainsFriction:  { value: 0.6 },
      uBounceRadius:    { value: 300 },
      uFloorEnabled:    { value: false },
      uFloorY:          { value: -110 },
      uGrainsSortTex:   { value: null },
      uGrainsCellSort:  { value: false },
      uGrainsCellOrigin: { value: 0 },
      uGrainsCellSize:   { value: 1 },
      uGrainsCellDims:   { value: new THREE.Vector3(1, 1, 1) },
    },
    vertexShader: SIM_VERT, fragmentShader: GRAINS_PILE_DELTA_FRAG,
  }), []);

  // PBF density constraint (SOLVER-PBF-DENSITY step 3):
  // lambda + delta materials, the grains pile pass shape
  // with the XPBD core's discipline (lib/gpgpuPbfDensity.ts
  // is the twin and the single resolution point). The
  // lambda target and the ping-pong spare are the pile
  // solver's, used sequentially after its block.
  const pbfDensityLambdaMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:          { value: null },
      uTexSizeF:        { value: texSize },
      uPbfH:            { value: 1 },
      uPbfRho0:         { value: 1 },
      uPbfAlphaTilde:   { value: 0 },
      uGrainsSortTex:   { value: null },
      uGrainsCellSort:  { value: false },
      uGrainsCellOrigin: { value: 0 },
      uGrainsCellSize:   { value: 1 },
      uGrainsCellDims:   { value: new THREE.Vector3(1, 1, 1) },
    },
    vertexShader: SIM_VERT, fragmentShader: PBF_DENSITY_LAMBDA_FRAG,
  }), []);
  const pbfDensityDeltaMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:          { value: null },
      uLambdaTex:       { value: null },
      uTexSizeF:        { value: texSize },
      uPbfH:            { value: 1 },
      uPbfRho0:         { value: 1 },
      uPbfRelaxation:   { value: 0.5 },
      uGrainsSortTex:   { value: null },
      uGrainsCellSort:  { value: false },
      uGrainsCellOrigin: { value: 0 },
      uGrainsCellSize:   { value: 1 },
      uGrainsCellDims:   { value: new THREE.Vector3(1, 1, 1) },
    },
    vertexShader: SIM_VERT, fragmentShader: PBF_DENSITY_DELTA_FRAG,
  }), []);

  // Grains velocity update (Stage C follow-up): the PBF-style
  // velocity reconstruction that runs once after the pile
  // iterations while the plan's velocity update is active. The
  // uniforms are rewritten per frame; the pass renders into the
  // shared spare target and is blitted back over velOut.
  const grainsVelocityUpdateMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:     { value: null },
      uPosInTex:   { value: null },
      uVelTex:     { value: null },
      uDt:         { value: 0.016 },
      uSpeed:      { value: 1 },
      uBlend:      { value: 1 },
      uGrainsSize: { value: 8 },
      uDensityTex: { value: null },
      uRho0:       { value: 0.003 },
      uDenseDamp:  { value: 0.8 },
      uDenseLo:    { value: 0.8 },
      uDenseHi:    { value: 1.1 },
    },
    vertexShader: SIM_VERT, fragmentShader: GRAINS_VELOCITY_UPDATE_FRAG,
  }), []);

  const fluidAdvectMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uFluidIn:       { value: null },
      uDelta:         { value: 0.016 },
      uFluidDiffuse:  { value: 0.02 },
      uFluidDecay:    { value: 0.01 },
      uFluidStrength: { value: 1.0 },
      uTime:          { value: 0.0 },
      uFluidExtForce: { value: false },
    },
    vertexShader: SIM_VERT, fragmentShader: FLUID_ADVECT_FRAG,
  }), []);

  // FLIP layer (Phase AT): P2G splat (custom ONE/ONE blending
  // so deposits accumulate in the float transfer target),
  // composite, pressure Jacobi, gradient subtraction and the
  // zero-clear used for the transfer / pressure targets.
  const flipSplatMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:       { value: null },
      uVelTex:       { value: null },
      uBounceRadius: { value: 150.0 },
      uFluidScale:   { value: 1.5 },
      uCellOffset:   { value: new THREE.Vector2(0, 0) },
    },
    vertexShader: FLIP_SPLAT_VERT, fragmentShader: FLIP_SPLAT_FRAG,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    depthTest: false,
    depthWrite: false,
    transparent: false,
   
  }), []);

  const flipCompositeMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uAdvTex:      { value: null },
      uTransferTex: { value: null },
      uAvgWeight:   { value: 1.0 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP_COMPOSITE_FRAG,
  }), []);

  const flipJacobiMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uVelTex: { value: null },
      uPresIn: { value: null },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP_JACOBI_FRAG,
  }), []);

  const flipSubtractMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uVelTex:  { value: null },
      uPresTex: { value: null },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP_SUBTRACT_FRAG,
  }), []);

  const flipClearMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {},
    vertexShader: SIM_VERT, fragmentShader: FLIP_CLEAR_FRAG,
  }), []);

  // Vorticity confinement (Phase DL): curl of the composite
  // field, then the Fedkiw confinement force. Only run while
  // the DL keys are on (see runFluidAdvectionPass); constructed
  // unconditionally with the other FLIP materials.
  const flipVorticityCurlMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uVelTex: { value: null },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP_VORTICITY_CURL_FRAG,
  }), []);

  const flipVorticityForceMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uVelTex:  { value: null },
      uCurlTex: { value: null },
      uDelta:   { value: 0.016 },
      uEpsilon: { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP_VORTICITY_FORCE_FRAG,
  }), []);

  // Pyro grid materials (Phase CA): the atlas solver's seven
  // passes plus a clear (the FLIP clear shader reused — pressure
  // targets restart from zero every step, the FLIP rule). The
  // shared atlas uniforms are declared in PYRO_GRID_COMMON; the
  // pass runner (gpgpuPyroGridPasses) fills every uniform per
  // step, so the defaults here are placeholders only.
  const pyroCommonUniforms = () => ({
    uGridN: { value: 1 },
    uAtlasSize: { value: new THREE.Vector2(1, 1) },
    uAtlasTiles: { value: new THREE.Vector2(1, 1) },
    uManualTrilinear: { value: false },
  });
  // Shaping grammar (U2-5): the shaping uniform set shared by
  // the two shaping consumers (scalar update, velocity shaping).
  // The pass runner fills the arrays every step from the
  // authored list; count 0 keeps the loops inert.
  const pyroShapeUniforms = () => ({
    uShapeCenter: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShapeGeom: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShapeCurve: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShapeCurve2: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShapeParams: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShapeRates: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShapeVel: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShapeAxis: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShapeCount: { value: 0 },
  });
  const pyroAdvectVelMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn: { value: null },
      uDelta: { value: 0.016 },
      uMaxSpeed: { value: 128 },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_ADVECT_VEL_FRAG,
  }), []);
  const pyroAdvectScalarMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uScalarIn: { value: null },
      uVelIn: { value: null },
      uDelta: { value: 0.016 },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_ADVECT_SCALAR_FRAG,
  }), []);
  const pyroForcesVelMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn: { value: null },
      uScalarIn: { value: null },
      uDelta: { value: 0.016 },
      uBuoyancy: { value: 1.2 },
      uBuoyAccel: { value: 250 },
      uDensityWeight: { value: 0 },
      uMaxSpeed: { value: 128 },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_FORCES_VEL_FRAG,
  }), []);
  const pyroScalarUpdateMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uScalarIn: { value: null },
      uDelta: { value: 0.016 },
      uDiffuse: { value: 0.05 },
      uTempDiffuse: { value: 0.05 },
      uCooling: { value: 1 },
      uTempCoolRate: { value: 0.22 },
      uRadiativeCooling: { value: 0 },
      uRadiativeCoolRate: { value: 0.22 },
      uDensityDecayRate: { value: 0.03 },
      uEmitTempRate: { value: 8 },
      uSources: {
        value: Array.from({ length: 8 }, () => new THREE.Vector4(15.5, 2, 15.5, 2.67)),
      },
      uSourceRates: {
        value: Array.from({ length: 8 }, () => new THREE.Vector3(80, 1, 1)),
      },
      uSourceCount: { value: 1 },
      uFuelRate: { value: 0 },
      uFuelEmit: { value: 60 },
      uFuelReactionK: { value: 2.5 },
      uFuelHeat: { value: 3 },
      uIgniteLo: { value: 0.15 },
      uIgniteHi: { value: 0.35 },
      uTempMax: { value: 4 },
      // Species wiring (U2-3): the runner binds the advected
      // species field and the flag every step; at flag 0 the
      // combustion block is the shipped arithmetic.
      uSpeciesIn: { value: null },
      uSpeciesEnabled: { value: 0 },
      uCombustionStoich: { value: 1 },
      // Shaping grammar (U2-5): filled by the runner every step.
      ...pyroShapeUniforms(),
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_SCALAR_UPDATE_FRAG,
  }), []);
  // Species wiring (U2-3): the advect shader's second instance
  // for the species field (same semi-Lagrangian pass, its own
  // uniforms) and the species-update material (diffusion +
  // burn application — oxidizer consumption, product
  // generation, replenishment).
  const pyroAdvectSpeciesMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uScalarIn: { value: null },
      uVelIn: { value: null },
      uDelta: { value: 0.016 },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_ADVECT_SCALAR_FRAG,
  }), []);
  const pyroSpeciesUpdateMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uSpeciesIn: { value: null },
      uScalarIn: { value: null },
      uDelta: { value: 0.016 },
      uDiffuse: { value: 0.05 },
      uCombustionStoich: { value: 1 },
      uProductYield: { value: 2 },
      uOxidizerAmbient: { value: 1 },
      uOxidizerReplenish: { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_SPECIES_UPDATE_FRAG,
  }), []);
  // Shaping grammar (U2-5): the velocity shaping pass (the
  // authored primitives' drive + swirl on the velocity field).
  const pyroShapeVelMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn: { value: null },
      uDelta: { value: 0.016 },
      uMaxSpeed: { value: 128 },
      ...pyroShapeUniforms(),
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_SHAPE_VEL_FRAG,
  }), []);
  // Uprez (U7-4 V9): the post-solve detail stage (transfer +
  // procedural detail onto the fine atlas). The common uniforms
  // describe the FINE atlas here; the coarse set describes the
  // solved field's atlas. The pass runner fills both per step.
  const pyroUprezMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uScalarIn: { value: null },
      uDetailMeanIn: { value: null },
      uStrength: { value: 0.5 },
      uSeed: { value: 0 },
      uCoarseN: { value: 1 },
      uCoarseAtlasSize: { value: new THREE.Vector2(1, 1) },
      uCoarseAtlasTiles: { value: new THREE.Vector2(1, 1) },
      uCoarseManualTrilinear: { value: false },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_UPREZ_FRAG,
  }), []);
  const pyroDivergenceMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn: { value: null },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_DIVERGENCE_FRAG,
  }), []);
  const pyroJacobiMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uPresIn: { value: null },
      uDivTex: { value: null },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_JACOBI_FRAG,
  }), []);
  const pyroSubtractMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn: { value: null },
      uPresTex: { value: null },
      uMaxSpeed: { value: 128 },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_SUBTRACT_FRAG,
  }), []);
  const pyroCurlMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn: { value: null },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_CURL_FRAG,
  }), []);
  const pyroVorticityForceMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn: { value: null },
      uCurlIn: { value: null },
      uDelta: { value: 0.016 },
      uEpsilon: { value: 0 },
      uMaxSpeed: { value: 128 },
    },
    vertexShader: SIM_VERT, fragmentShader: PYRO_GRID_VORTICITY_FORCE_FRAG,
  }), []);
  const pyroClearMat = flipClearMat;

  // FLIP 3D materials (Phase 19 stage 2): the atlas solver's
  // passes. The shared atlas uniforms are declared in
  // PYRO_GRID_COMMON (the flip3d shaders compose it); the pass
  // runner (gpgpuFlip3dPasses) fills every uniform per step, so
  // the defaults here are placeholders only. The vorticity pair
  // reuses the Pyro grid's curl / force shaders on the atlas,
  // and the clear reuses the FLIP clear.
  const flip3dSplatMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uPosTex:       { value: null },
      uVelTex:       { value: null },
      uBounceRadius: { value: 150.0 },
      uFluidScale:   { value: 1.5 },
      uCellOffset:   { value: new THREE.Vector3(0, 0, 0) },
      uAffineTex:    { value: null },
      uApic:         { value: 0 },
      uParticleTexW: { value: 1 },
      uVelToGrid:    { value: 1.0 },
    },
    vertexShader: FLIP3D_SPLAT_VERT, fragmentShader: FLIP3D_SPLAT_FRAG,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    depthTest: false,
    depthWrite: false,
    transparent: false,
  }), []);
  const flip3dCompositeMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uTransferTex: { value: null },
      uAvgWeight:   { value: 1.0 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_COMPOSITE_FRAG,
  }), []);
  const flip3dPhiMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uTransferTex: { value: null },
      uAvgWeight:   { value: 1.0 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_PHI_FRAG,
  }), []);
  const flip3dPhiAdvectMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uPhiIn:       { value: null },
      uVelTex:      { value: null },
      uTransferTex: { value: null },
      uAvgWeight:   { value: 1.0 },
      uDelta:       { value: 0.016 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_PHI_ADVECT_FRAG,
  }), []);
  const flip3dViscosityMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelStar: { value: null },
      uVelIter: { value: null },
      uPhiTex:  { value: null },
      uAlpha:   { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_VISCOSITY_FRAG,
  }), []);
  const flip3dCurvatureMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uPhiTex: { value: null },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_CURVATURE_FRAG,
  }), []);
  const flip3dTensionMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn:   { value: null },
      uPhiTex:  { value: null },
      uCurvTex: { value: null },
      uSigma:   { value: 0 },
      uDelta:   { value: 0.016 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_TENSION_FRAG,
  }), []);
  const flip3dJacobiMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelTex: { value: null },
      uPresIn: { value: null },
      uPhiTex: { value: null },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_JACOBI_FRAG,
  }), []);
  // Ocean guide (U4-6 unit 1): blends the live grid
  // velocity toward the ocean source's water velocity
  // under the pre-registered edge band. Drawn by
  // runFlip3dPasses only while an ocean guide supply
  // is handed in; otherwise the material never draws.
  const flip3dGuideMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn:       { value: null },
      uPhiTex:      { value: null },
      uGuideTex:    { value: null },
      uOceanExtent: { value: 20 },
      uHalfExtent:  { value: 1 },
      uCellWorld:   { value: 1 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_GUIDE_FRAG,
  }), []);
  const flip3dSubtractMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...pyroCommonUniforms(),
      uVelIn:   { value: null },
      uPresTex: { value: null },
      uPhiTex:  { value: null },
      // FLIP-BOUNDARY: 0 = free-slip (the enforcement block
      // does not run); the runner sets the resolved spec.
      uBoundaryMode: { value: 0 },
      uSlipFriction: { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_SUBTRACT_FRAG,
  }), []);
  const flip3dCurlMat = pyroCurlMat;
  const flip3dVorticityForceMat = pyroVorticityForceMat;
  const flip3dClearMat = flipClearMat;
  // Atlas merge copy (FLIP WebGL 案B, S1): half-writing
  // pass-through copy into the merged Vel+Base atlas. Drawn by
  // runFlip3dPasses at the end of every step; nothing reads the
  // merged atlas yet (S3 binds it on the velocity side).
  const flip3dAffineMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:         { value: null },
      uAffineIn:       { value: null },
      uGridTex:        { value: null },
      uGridN:          { value: 32 },
      uAtlasSize:      { value: new THREE.Vector2(1, 1) },
      uAtlasTiles:     { value: new THREE.Vector2(1, 1) },
      uBounceRadius:   { value: 150.0 },
      uFluidScale:     { value: 1.5 },
      uParticleTexSize: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_AFFINE_FRAG,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    transparent: false,
  }), []);
  const flip3dAtlasCopyMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uSrcTex: { value: null },
      uHalf:   { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: FLIP3D_ATLAS_COPY_FRAG,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    transparent: false,
  }), []);

  // FLIP 3D Reseeding materials (GS-06): the pass set of
  // gpgpuFlip3dReseedPasses. Compiled lazily by three on first
  // draw, which only happens while reseeding is enabled in 3D
  // mode — with the keys off these materials never reach the
  // GPU. Points draws follow the FLIP splat discipline
  // (additive for counts, MIN for the elections).
  const reseedFullscreen = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => new THREE.ShaderMaterial({
    uniforms,
    vertexShader: SIM_VERT, fragmentShader,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    transparent: false,
  });
  const reseedPointsUniforms = () => ({
    ...pyroCommonUniforms(),
    uPosTex: { value: null as THREE.Texture | null },
    uBounceRadius: { value: 1.6 },
    uFluidScale: { value: 1 },
    uTexSize: { value: 256 },
    uEvent: { value: 0 },
  });
  const flip3dReseedFillMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_FILL_FRAG, {
    uValue: { value: new THREE.Vector4(0, 0, 0, 0) },
  }), []);
  const flip3dReseedCountMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: reseedPointsUniforms(),
    vertexShader: FLIP3D_RESEED_COUNT_VERT, fragmentShader: FLIP3D_RESEED_SPLAT_FRAG,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    depthTest: false, depthWrite: false, transparent: false,
  }), []);
  const flip3dReseedDeficitMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_DEFICIT_FRAG, {
    ...pyroCommonUniforms(),
    uCountTex: { value: null },
    uTarget: { value: 8 },
  }), []);
  const flip3dReseedTauInitMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_TAU_INIT_FRAG, {}), []);
  const flip3dReseedTauMidMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_TAU_MID_FRAG, {
    uTauStateTex: { value: null },
  }), []);
  const flip3dReseedTauUpdateMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_TAU_UPDATE_FRAG, {
    uTauStateTex: { value: null },
    uTauMidTex: { value: null },
    uTauCountTex: { value: null },
    uDeficitTex: { value: null },
    uKMode: { value: 0 },
    uK: { value: 0 },
  }), []);
  const flip3dReseedTauFinalMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_TAU_FINAL_FRAG, {
    uTauStateTex: { value: null },
    uTauCountTex: { value: null },
    uDeficitTex: { value: null },
    uKMode: { value: 0 },
    uK: { value: 0 },
  }), []);
  const flip3dReseedTauCountMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...reseedPointsUniforms(),
      uTauMidTex: { value: null },
      uStateTex: { value: null },
      uCapMode: { value: 0 },
    },
    vertexShader: FLIP3D_RESEED_TAU_COUNT_VERT, fragmentShader: FLIP3D_RESEED_SPLAT_FRAG,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    depthTest: false, depthWrite: false, transparent: false,
  }), []);
  const flip3dReseedStateInitMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_STATE_INIT_FRAG, {}), []);
  const flip3dReseedPreselectMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_PRESELECT_FRAG, {
    ...pyroCommonUniforms(),
    uStateTex: { value: null },
    uPosTex: { value: null },
    uTauTex: { value: null },
    uBounceRadius: { value: 1.6 },
    uFluidScale: { value: 1 },
    uTexSize: { value: 256 },
    uEvent: { value: 0 },
  }), []);
  const flip3dReseedFillSplatMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...reseedPointsUniforms(),
      uStateTex: { value: null },
      uTauTex: { value: null },
      uMode: { value: 0 },
    },
    vertexShader: FLIP3D_RESEED_FILL_VERT, fragmentShader: FLIP3D_RESEED_SPLAT_FRAG,
    blending: THREE.CustomBlending, blendEquation: THREE.MinEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    depthTest: false, depthWrite: false, transparent: false,
  }), []);
  const flip3dReseedFillMarkMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_FILL_MARK_FRAG, {
    ...pyroCommonUniforms(),
    uStateTex: { value: null },
    uPosTex: { value: null },
    uTauTex: { value: null },
    uFillTex: { value: null },
    uBounceRadius: { value: 1.6 },
    uFluidScale: { value: 1 },
    uTexSize: { value: 256 },
    uEvent: { value: 0 },
    uMode: { value: 0 },
  }), []);
  const flip3dReseedClaimMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_CLAIM_FRAG, {
    ...pyroCommonUniforms(),
    uStateTex: { value: null },
    uPosTex: { value: null },
    uDeficitTex: { value: null },
    uBounceRadius: { value: 1.6 },
    uFluidScale: { value: 1 },
    uTexSize: { value: 256 },
    uEvent: { value: 0 },
  }), []);
  const flip3dReseedElectMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...reseedPointsUniforms(),
      uStateTex: { value: null },
      uClaimHiTex: { value: null },
      uClaimLoTex: { value: null },
      uStage: { value: 0 },
    },
    vertexShader: FLIP3D_RESEED_ELECT_VERT, fragmentShader: FLIP3D_RESEED_SPLAT_FRAG,
    blending: THREE.CustomBlending, blendEquation: THREE.MinEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    depthTest: false, depthWrite: false, transparent: false,
  }), []);
  const flip3dReseedElectResolveMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_ELECT_RESOLVE_FRAG, {
    ...pyroCommonUniforms(),
    uStateTex: { value: null },
    uClaimHiTex: { value: null },
    uClaimLoTex: { value: null },
    uClaimPTex: { value: null },
    uDeficitTex: { value: null },
    uTexSize: { value: 256 },
    uEvent: { value: 0 },
    uRound: { value: 0 },
  }), []);
  const flip3dReseedAccCountMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...reseedPointsUniforms(),
      uStateTex: { value: null },
    },
    vertexShader: FLIP3D_RESEED_ACC_COUNT_VERT, fragmentShader: FLIP3D_RESEED_SPLAT_FRAG,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    depthTest: false, depthWrite: false, transparent: false,
  }), []);
  const flip3dReseedCapInitMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_CAP_INIT_FRAG, {
    uStateTex: { value: null },
    uTauTex: { value: null },
    uTexSize: { value: 256 },
    uEvent: { value: 0 },
  }), []);
  const flip3dReseedCapFinalMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_CAP_FINAL_FRAG, {
    uStateTex: { value: null },
    uTexSize: { value: 256 },
    uEvent: { value: 0 },
  }), []);
  const flip3dReseedWritePosMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_WRITE_POS_FRAG, {
    ...pyroCommonUniforms(),
    uStateTex: { value: null },
    uPosTex: { value: null },
    uBounceRadius: { value: 1.6 },
    uFluidScale: { value: 1 },
    uTexSize: { value: 256 },
    uEvent: { value: 0 },
  }), []);
  const flip3dReseedWriteVelMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_WRITE_VEL_FRAG, {
    ...pyroCommonUniforms(),
    uStateTex: { value: null },
    uVelTex: { value: null },
    uAtlasTex: { value: null },
    uVelScale: { value: 1 },
    uTexSize: { value: 256 },
    uEvent: { value: 0 },
  }), []);
  const flip3dReseedGuardDiffMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_GUARD_DIFF_FRAG, {
    ...pyroCommonUniforms(),
    uVelTex: { value: null },
    uPrevVelTex: { value: null },
    uTransferTex: { value: null },
    uHasPrev: { value: 0 },
  }), []);
  const flip3dReseedReduceMat = useMemo(() => reseedFullscreen(FLIP3D_RESEED_REDUCE_FRAG, {
    uSrcTex: { value: null },
    uSrcSize: { value: new THREE.Vector2(1, 1) },
    uOutSize: { value: new THREE.Vector2(1, 1) },
    uBlock: { value: 4 },
  }), []);
  const flip3dReseedCopyMat = useMemo(() => reseedFullscreen(BLIT_FRAG, {
    uTex: { value: null },
  }), []);

  // Whitewater materials (Phase BC): the foam pool's two passes.
  // The shared field uniforms are declared in
  // gpgpuShaderWhitewater's WW_SPAWN_GLSL chunk; the passes in
  // gpgpuSimulationPasses.runWhitewaterSimulationPasses fill them
  // per frame.
  const wwVelMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uWwPosTex:       { value: null },
      uWwVelTex:       { value: null },
      uFluidTex:       { value: null },
      uBounceRadius:   { value: 150.0 },
      uFluidScale:     { value: 1.5 },
      uFluidInfluence: { value: 0.8 },
      uWwThreshold:    { value: 0.3 },
      uWwAmount:       { value: 1.0 },
      uWwLife:         { value: 0.7 },
      uDelta:          { value: 0.016 },
      uTime:           { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WW_VEL_FRAG,
   
  }), []);

  const wwPosMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uWwPosTex:       { value: null },
      uWwVelTex:       { value: null },
      uWwVelOutTex:    { value: null },
      uFluidTex:       { value: null },
      uBounceRadius:   { value: 150.0 },
      uFluidScale:     { value: 1.5 },
      uFluidInfluence: { value: 0.8 },
      uWwThreshold:    { value: 0.3 },
      uWwAmount:       { value: 1.0 },
      uDelta:          { value: 0.016 },
      uTime:           { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WW_POS_FRAG,

  }), []);

  // Whitewater 3D materials (Phase 19 stage 2): the foam pool's
  // two passes while the FLIP mode is '3d'. The shared spawn
  // uniforms are declared in gpgpuShaderWhitewater3d's
  // WW3_SPAWN_GLSL chunk; runWhitewaterSimulationPasses fills
  // them per frame in its 3D branch.
  const ww3CommonUniforms = () => ({
    uWw3VelTex:       { value: null },
    uWw3PhiTex:       { value: null },
    uWw3GridN:        { value: 1 },
    uWw3AtlasSize:    { value: new THREE.Vector2(1, 1) },
    uWw3AtlasTiles:   { value: new THREE.Vector2(1, 1) },
    uWw3ManualTrilinear: { value: false },
    uBounceRadius:    { value: 150.0 },
    uFluidScale:      { value: 1.5 },
    uWwThreshold:     { value: 0.3 },
    uWwAmount:        { value: 1.0 },
    uWw3VelScale:     { value: 0 },
  });
  const ww3VelMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex: { value: null },
      uWwVelTex: { value: null },
      uWwLife:   { value: 0.7 },
      uDelta:    { value: 0.016 },
      uTime:     { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WW3_VEL_FRAG,
  }), []);
  const ww3PosMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex:    { value: null },
      uWwVelTex:    { value: null },
      uWwVelOutTex: { value: null },
      uDelta:       { value: 0.016 },
      uTime:        { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WW3_POS_FRAG,
  }), []);

  // Whitewater separation materials (#465): the splash and
  // mist pools' two passes each. The shared grid uniforms are
  // the ww3 set (the separation shader's common chunk declares
  // the same names); runWhitewaterSeparationPasses fills them
  // per frame, and only while the separation key is on and the
  // FLIP mode is '3d' — otherwise these materials never render.
  const wwsVelMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex:     { value: null },
      uWwVelTex:     { value: null },
      uWwsThreshold: { value: 1.2 },
      uWwsAmount:    { value: 1.0 },
      uWwsLife:      { value: 1.1 },
      uGravity:      { value: 1.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WWS_VEL_FRAG,
  }), []);
  const wwsPosMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex:     { value: null },
      uWwVelTex:     { value: null },
      uWwVelOutTex:  { value: null },
      uWwsThreshold: { value: 1.2 },
      uWwsAmount:    { value: 1.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WWS_POS_FRAG,
  }), []);
  const wwmVelMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex:     { value: null },
      uWwVelTex:     { value: null },
      uWwmThreshold: { value: 2.2 },
      uWwmAmount:    { value: 1.0 },
      uWwmLife:      { value: 4.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WWM_VEL_FRAG,
  }), []);
  const wwmPosMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex:     { value: null },
      uWwVelTex:     { value: null },
      uWwVelOutTex:  { value: null },
      uWwmThreshold: { value: 2.2 },
      uWwmAmount:    { value: 1.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WWM_POS_FRAG,
  }), []);
  // Whitewater groups (U4-5): bubble and spray pass materials —
  // the same pass-material form as the #465 pools, with their
  // own uniform names (uWwb* / uWwr*). The spray velocity
  // material takes the scene gravity; the bubble one does not
  // (buoyancy is its story, not weight).
  const wwbVelMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex:     { value: null },
      uWwVelTex:     { value: null },
      uWwbThreshold: { value: 0.9 },
      uWwbAmount:    { value: 1.0 },
      uWwbLife:      { value: 1.6 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WWB_VEL_FRAG,
  }), []);
  const wwbPosMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex:     { value: null },
      uWwVelTex:     { value: null },
      uWwVelOutTex:  { value: null },
      uWwbThreshold: { value: 0.9 },
      uWwbAmount:    { value: 1.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WWB_POS_FRAG,
  }), []);
  const wwrVelMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex:     { value: null },
      uWwVelTex:     { value: null },
      uWwrThreshold: { value: 1.6 },
      uWwrAmount:    { value: 1.0 },
      uWwrLife:      { value: 0.9 },
      uGravity:      { value: 1.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WWR_VEL_FRAG,
  }), []);
  const wwrPosMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      ...ww3CommonUniforms(),
      uWwPosTex:     { value: null },
      uWwVelTex:     { value: null },
      uWwVelOutTex:  { value: null },
      uWwrThreshold: { value: 1.6 },
      uWwrAmount:    { value: 1.0 },
      uDelta:        { value: 0.016 },
      uTime:         { value: 0 },
    },
    vertexShader: SIM_VERT, fragmentShader: WWR_POS_FRAG,
  }), []);

  const simMeshRef = useRef<THREE.Mesh | null>(null);
  useEffect(() => {
    const mesh = new THREE.Mesh(simGeo, velSimMat);
    simScene.add(mesh);
    simMeshRef.current = mesh;
    return () => { simScene.remove(mesh); simMeshRef.current = null; };
  }, [simGeo, velSimMat, simScene]);

  // Custom GLSL force: validate + compile-check the assembled shader
  // against the live GL context, and only then swap it into the velocity
  // material. On any failure the previously working shader stays active
  // and the panel shows the error via the custom-force status store.
  const gl = useThree((state) => state.gl);
  // Downgrade notice (design §4.3, generalised by E3): the
  // downgrade resolved in velocityVariantOptions is never
  // silent — mirror its state into the notice store the root
  // layout renders.
  useEffect(() => {
    setFlip3dGrainsDowngrade(grainsFullScanDowngradeApplies(config, getMaxTextureImageUnits()));
    // B-REM-1: the priority downgrade is never silent
    // either — mirror its dropped classes into its notice
    // store (lib/velocityUnitDowngrade.ts).
    setVelocityUnitDowngrade(velocityDowngradeClasses(config));
  }, [config]);
  // Phase 19 gate fix: the applied-key ref also tracks the Phase
  // 19 string variant, and it starts at the creation key (the
  // factories above already built the material from the initial
  // config's variant), so a variant-only change swaps the shader
  // through this same path and the mount behaviour is unchanged.
  const variantKeyOf = (opts: VelocityFragmentVariantOptions) =>
    `${opts.grainsFullScan ? 1 : 0}${opts.flip3dCouple ? 1 : 0}${opts.steeringSeek ? 1 : 0}${opts.sphAkinci ? 1 : 0}${opts.attractor2 ? 1 : 0}${opts.attractor3 ? 1 : 0}${opts.attractor4 ? 1 : 0}${opts.grainsPileXsph ? 1 : 0}${opts.crowd ? 1 : 0}${opts.particleRules ? 1 : 0}${opts.particleRulesLive ? 1 : 0}${opts.spawnAlloc ? 1 : 0}${opts.spawnEventDemand ? 1 : 0}${opts.emitterVelocity ? 1 : 0}${opts.fieldInstances ? 1 : 0}${opts.pathAssets ? 1 : 0}${opts.crowdPathAssets ? 1 : 0}${opts.relDrag ? 1 : 0}${opts.targetSpeed ? 1 : 0}${opts.ageFreeVelocity ? 1 : 0}${opts.ageFreeForce ? 1 : 0}${opts.meanderStandalone ? 1 : 0}${opts.mergedSupply ? 1 : 0}${opts.emitterList ? 1 : 0}${opts.fieldExt ? 1 : 0}${opts.surfaceTension ? 1 : 0}${opts.localTime ? 1 : 0}${opts.rigidFree ? 1 : 0}${opts.audioSwirl ? 1 : 0}${opts.parkedHold ? 1 : 0}${opts.flowForce ? 1 : 0}${opts.ruleVelEffects ? 1 : 0}${opts.pathFollow ? 1 : 0}${opts.meshSdfSamplerReturned ? 1 : 0}${opts.sheeter ? 1 : 0}${opts.densityRepel ? 1 : 0}${opts.spawnKin ? 1 : 0}${opts.crowdBehavior ? 1 : 0}${opts.ocean ? 1 : 0}${opts.fluidSamplerReturned ? 1 : 0}${opts.flipBaseSamplerReturned ? 1 : 0}${opts.pyroGridSamplerReturned ? 1 : 0}${opts.liveSamplerReturned ? 1 : 0}${opts.nbodyPhysics ? 1 : 0}${opts.rigidCellSamplerReturned ? 1 : 0}${opts.rigidBodySamplerReturned ? 1 : 0}${opts.groupForce ? 1 : 0}${opts.stick ? 1 : 0}${opts.shapeCollision ? 1 : 0}`;
  // U3-1: the capture variant rides the applied key as a suffix
  // present only while it is on — the 46-flag variantKeyOf string
  // (pinned by r2-variantkey) and every applied key with the
  // capture off stay byte-identical.
  const captureKeyOf = (opts: VelocityFragmentVariantOptions) => (opts.rigidFreeCapture ? '\nrigidFreeCapture' : '');
  const appliedForceCodeRef = useRef<string | null>(
    `\n\n${variantKeyOf(velocityVariantOptions(config, texSize))}${captureKeyOf(velocityVariantOptions(config, texSize))}`,
  );
  useEffect(() => {
    const enabled = config.gpgpuCustomForceEnabled;
    const rawCode = enabled ? config.gpgpuCustomForceCode : '';
    // Layer 1 WP11 phase C: the shared snippet definitions
    // (config key glslSharedSnippets) resolve here, before this
    // point's own processing — ctrl() extraction included, per
    // the phase A decision. With no authored definitions and
    // no `// @use` directives the resolution returns the
    // identical string, so existing shaders stay byte-identical.
    // A failed resolution reports through the status store and
    // keeps the previously working shader, like a failed
    // validation.
    const resolution = resolveCustomForceSnippet(rawCode, resolveGlslSharedSnippetDefs(config.glslSharedSnippets));
    if (!resolution.ok) {
      setCustomForceStatus({ state: 'error', message: resolution.error ?? 'invalid code' });
      return;
    }
    const code = resolution.code as string;
    // Phase 18 stage 2: the force order key rides the same swap
    // path. The applied-key ref tracks code + order together.
    const order = config.gpgpuForceOrder ?? '';
    // Phase 19 gate fix: the string variant rides the same path.
    const variantOpts = velocityVariantOptions(config, texSize);
    const appliedKey = `${code}\n${order}\n${variantKeyOf(variantOpts)}${captureKeyOf(variantOpts)}`;
    if (!code.trim()) {
      if (appliedForceCodeRef.current !== appliedKey) {
        // No custom snippet: the base is the stock shader for the
        // current order + variant (the default order with no
        // variant on is SIM_VEL_FRAG itself).
        velSimMat.fragmentShader = buildVelocityFragment('', order, variantOpts);
        velSimMat.needsUpdate = true;
        appliedForceCodeRef.current = appliedKey;
      }
      setCustomForceStatus({ state: 'inactive' });
      return;
    }
    // KCB1: keep ctrl() uniform values in sync even when only values changed
    // (no shader rebuild). Runs before the applied-code early return.
    syncCtrlUniforms(velSimMat.uniforms as Record<string, { value: unknown }>, extractCustomForceControls(code).decls, config.gpgpuCustomForceCtrlValues);
    if (appliedForceCodeRef.current === appliedKey) return;
    const validation = validateCustomForceCode(code);
    if (!validation.ok) {
      setCustomForceStatus({ state: 'error', message: validation.error ?? 'invalid code' });
      return;
    }
    const built = buildVelocityFragment(code, order, variantOpts);
    // HOTSPOT-23: the compile check (and the swap it gates) is
    // debounced — while the user keeps typing, nothing compiles;
    // one check runs against the final code once editing pauses.
    // The cancel is this effect's cleanup, so a newer edit drops
    // the pending check and a stale result is never applied.
    return scheduleGlslCompileCheck(() => {
      const check = compileCheckShader(gl.getContext() as WebGL2RenderingContext, SIM_VERT, buildCustomForceHarness(code));
      if (!check.ok) {
        setCustomForceStatus({ state: 'error', message: check.error ?? 'compile failed' });
        return;
      }
      velSimMat.fragmentShader = built;
      velSimMat.needsUpdate = true;
      appliedForceCodeRef.current = appliedKey;
      setCustomForceStatus({ state: 'active' });
    });
  // U3-1: the capture variant (rigidFreeCapture) resolves from
  // the free key and the reaction key, so both re-run this effect
  // (the free key was absent before, so a lone free-key toggle kept
  // the stale velocity string — the G3-4 mismatch class). Inserted
  // mid-array so the tail layer1-wp5 pins stays verbatim.
  }, [config.gpgpuCustomForceEnabled, config.gpgpuCustomForceCode, config.gpgpuCustomForceCtrlValues, config.gpgpuForceOrder, config.gpgpuRigidFreeEnabled, config.gpgpuRigidFreeReaction, config.gpgpuGrainsNeighborhood, config.gpgpuGrainsPileEnabled, config.gpgpuGrainsXsphStrength, config.gpgpuFlipMode, config.gpgpuFlipEnabled, config.gpgpuFluidEnabled, config.gpgpuAttractor2Enabled, config.gpgpuAttractor3Enabled, config.gpgpuAttractor4Enabled, config.gpgpuAudioSwirl, config.gpgpuLifecycle, config.gpgpuParticleRules, config.gpgpuRuleSets, config.gpgpuParticleRulesLive, config.gpgpuSpawnRateAbsolute, config.gpgpuSpawnEnvelopeEnabled, config.gpgpuSpawnEventEnabled, config.gpgpuSpawnEventTime, config.gpgpuSpawnEventCount, config.gpgpuEmitterVelMode, config.gpgpuEmitters, config.gpgpuFieldInstances, config.gpgpuFieldLayers, config.gpgpuSteerSeekEnabled, config.gpgpuSteerSeekMode, config.gpgpuCrowdEnabled, config.gpgpuSteerSeekPaths, config.gpgpuSteerSeekPathSvg, config.gpgpuTargetSpeed, config.gpgpuRelDragRate, config.gpgpuWindMassSlot, config.gpgpuDepthCollisionEnabled, config.gpgpuAgeCurveVelocityEnabled, config.gpgpuAgeCurveVelocityFreeEnabled, config.gpgpuAgeCurveForceEnabled, config.gpgpuAgeCurveForceFreeEnabled, config.gpgpuMeanderEnabled, config.gpgpuParticleLifeMeanderAmount, config.gpgpuPredationEnabled, config.gpgpuPredationOutcome, config.gpgpuPredationBirth, config.gpgpuPredationStrike, config.gpgpuPredationStrikeFrames, config.gpgpuPredationGraceSeconds, config.gpgpuGroupsData, config.gpgpuCrowdStates, config.gpgpuGroupRelations, config.gpgpuGroupForceEnabled, config.gpgpuGroupForceStrength, config.gpgpuGroupForceRadius, config.gpgpuGroupForceCollideStrength, config.gpgpuShapeCollisionEnabled, config.gpgpuShapeCollisionData, config.gpgpuShapeCollisionRestitution, config.gpgpuShapeCollisionFriction, config.gpgpuShapeCollisionProjection, config.gpgpuGroupRef, config.gpgpuLocalTimeGroups, config.gpgpuPipelineGraph, config.gpgpuSphEnabled, config.gpgpuSphSurfaceTensionAkinci, config.gpgpuSphSurfaceTensionAkinciMode, config.gpgpuSheeterStrength, config.gpgpuSheeterSurfaceThreshold, config.gpgpuSheeterRange, config.gpgpuFlipParkedHoldEnabled, config.gpgpuNBodyEnabled, config.gpgpuNBodyPhysicsMode, config.gpgpuFlowForceEnabled, config.gpgpuPathFollowEnabled, config.gpgpuPathFollowAttachEnabled, config.gpgpuCurveAssets, config.gpgpuAttrNames, config.gpgpuAttrNames2, config.glslSharedSnippets, config.gpgpuSpawnKinEnabled, config.gpgpuSpawnKinMaxTotal, config.gpgpuCrowdVariation, config.gpgpuOceanEnabled, config.gpgpuMeshSdfEnabled, config.gpgpuMorphObjSource, config.gpgpuMeshSdfMultiEnabled, config.gpgpuMeshSdfBody2ObjSource, config.gpgpuMeshSdfBody3ObjSource, config.gpgpuMeshSdfBody4ObjSource, gl, velSimMat]);

  // Phase 19 gate fix: the position material's string variant
  // follows the Grains projection activity (the same condition
  // that resolves uGrainsProjEnabled in the passes). The factory
  // built the initial variant from the initial config; this
  // effect swaps it when the condition flips.
  // Phase 19 fix2: the variant key gains the cell-sort activity
  // (Grains on + complete neighbourhood) — while it holds, the
  // projection segment searches the sorted cell index instead
  // of walking the whole texture.
  // FIX-G3-POS-EFFECT-DEPS: the deps below also cover every
  // key the variant's predicates read beyond the key's own
  // terms — the shared spawn-order predicate's seven
  // co-standing inputs (flow force, ocean, path follow and
  // its attach, the steering asset pair, crowd behaviour,
  // rule velocity effects with their fragments signature)
  // and gpgpuRuleSets (read by hasEffectiveRulesWithSets).
  // A lone toggle of any of them must re-run this effect,
  // or the position string keeps the stale variant while
  // the velocity pass rebuilds (the G3-4 mismatch class).
  const posVariantKey = (c: ParticleConfig) => `${grainsProjectionActive(c)}:${resolveGrainsCellSortActive(c, getMaxTextureImageUnits())}:${hasEffectiveRulesWithSets(c.gpgpuParticleRules ?? '', c.gpgpuRuleSets ?? '')}:${liveRulesPresent(c)}:${mergedSupplyActive(c, texSize)}:${emitterRespawnShapeActive(c)}:${emitterTransformActive(c)}:${spawnAllocVariantActive(c)}:${spawnEventDemandVariantActive(c, texSize)}:${ageJitterVariantActive(c)}:${spawnRuleGateKeyOn(c) && liveSpawnPresent(c)}:${spawnKinActive(c)}:${emissionCloudActive(c)}:${emissionPathActive(c)}:${emissionPathAssetActive(c)}:${emissionMaskVariantActive(c)}:${fieldInstancesActive(c)}:${distributionActive(c)}:${deformVariantActive(c)}:${deformColumnActive(c)}:${localTimeVariantActive(c)}:${shaderSeedActive(c)}:${emitterListActive(c)}:${emitterRefSourceStands(c)}:${steeringPathAssetActive(c)}:${steeringCrowdPathAssetActive(c)}:${!!c.gpgpuFlowForceEnabled}:${ruleVelEffectsActive(c)}:${pathFollowActive(c)}:${crowdBehaviorSupplyStands(c)}:${oceanActive(c)}:${!!c.gpgpuRigidFreeEnabled}:${!!c.gpgpuFlipParkedHoldEnabled}:${(c.gpgpuBoundaryClampRadius ?? 0) > 0}:${flip3dActive(c)}:${nbodyPhysicsActive(c, texSize)}:${depthCollisionActive(c)}:${sdfStickKeyOn(c)}${rigidFreeCaptureVariantActive(c) ? ':rigidFreeIntHash' : ''}`;
  const posProjectionRef = useRef(posVariantKey(config));
  useEffect(() => {
    const key = posVariantKey(config);
    if (posProjectionRef.current === key) return;
    posProjectionRef.current = key;
    posSimMat.fragmentShader = buildPositionFragment({
      grainsProjection: grainsProjectionActive(config),
      grainsCellSort: resolveGrainsCellSortActive(config, getMaxTextureImageUnits()),
      particleRules: hasEffectiveRulesWithSets(config.gpgpuParticleRules ?? '', config.gpgpuRuleSets ?? ''),
      rigidFree: !!config.gpgpuRigidFreeEnabled,
      // U3-1 β1: the integer free gate, only while the reaction
      // ledger is on (the velocity capture variant's predicate).
      rigidFreeIntHash: rigidFreeCaptureVariantActive(config),
      particleRulesLive: liveRulesPresent(config),
      particleRulesLiveMerged: mergedSupplyActive(config, texSize),
      emitterShape: emitterRespawnShapeActive(config),
      emitterTransform: emitterTransformActive(config),
      spawnAlloc: spawnAllocVariantActive(config),
      spawnEventDemand: spawnEventDemandVariantActive(config, texSize),
      ageJitter: ageJitterVariantActive(config),
      spawnRuleGate: spawnRuleGateKeyOn(config) && liveSpawnPresent(config),
      spawnKin: spawnKinActive(config),
      pathAssets: steeringPathAssetActive(config),
      crowdPathAssets: steeringCrowdPathAssetActive(config),
      flowForce: !!config.gpgpuFlowForceEnabled,
      ruleVelEffects: ruleVelEffectsActive(config),
      pathFollow: pathFollowActive(config),
      crowdBehavior: crowdBehaviorSupplyStands(config),
      ocean: oceanActive(config),
      emitterCloud: emissionCloudActive(config),
      emitterPath: emissionPathActive(config) && !emissionPathAssetActive(config),
      emitterPathAsset: emissionPathAssetActive(config),
      emitterList: emitterListActive(config),
      emitterRefCloud: emitterRefSourceStands(config),
      emitterMask: emissionMaskVariantActive(config),
      fieldInstances: fieldInstancesActive(config),
      emitDistribution: distributionActive(config),
      emitDeform: deformVariantActive(config),
      emitDeformFfd: deformColumnActive(config),
      localTime: localTimeVariantActive(config),
      shaderSeed: shaderSeedActive(config),
      parkedHold: !!config.gpgpuFlipParkedHoldEnabled,
      boundaryClamp: (config.gpgpuBoundaryClampRadius ?? 0) > 0,
      domainFloor: flip3dActive(config),
      nbodyPhysics: nbodyPhysicsActive(config, texSize),
      depthCollision: depthCollisionActive(config),
      stick: sdfStickKeyOn(config),
      shapeProjection: shapeCollisionActive(config),
    });
    posSimMat.needsUpdate = true;
  }, [config.gpgpuGrainsEnabled, config.gpgpuGrainsProjection, config.gpgpuGrainsNeighborhood, config.gpgpuParticleRules, config.gpgpuParticleRulesLive, config.gpgpuLifecycle, config.gpgpuRigidFreeEnabled, config.gpgpuRigidFreeReaction, config.gpgpuRespawnShape, config.gpgpuEmitterPosX, config.gpgpuEmitterPosY, config.gpgpuEmitterPosZ, config.gpgpuEmitterRotX, config.gpgpuEmitterRotY, config.gpgpuEmitterRotZ, config.gpgpuEmitterScale, config.gpgpuSpawnRateAbsolute, config.gpgpuSpawnEnvelopeEnabled, config.gpgpuSpawnEventEnabled, config.gpgpuSpawnEventTime, config.gpgpuSpawnEventCount, config.gpgpuAgeMaxJitter, config.gpgpuSpawnRuleGateEnabled, config.gpgpuSpawnKinEnabled, config.gpgpuSpawnKinMaxTotal, config.gpgpuPredationEnabled, config.gpgpuPredationBirth, config.gpgpuEmitSource, config.gpgpuEmitMaskEnabled, config.gpgpuMaskSource, config.gpgpuSteerSeekPath, config.gpgpuSteerSeekPaths, config.gpgpuSteerSeekPathSvg, config.gpgpuFieldInstances, config.gpgpuFieldLayers, config.gpgpuPredationOutcome, config.gpgpuPredationStrike, config.gpgpuGroupsData, config.gpgpuGroupRef, config.gpgpuLocalTimeGroups, config.gpgpuEmitDistribution, config.gpgpuEmitDeform, config.gpgpuShaderSeed, config.gpgpuFlowForceEnabled, config.gpgpuOceanEnabled, config.gpgpuDepthCollisionEnabled, config.gpgpuSdfStickEnabled, config.gpgpuPathFollowEnabled, config.gpgpuPathFollowAttachEnabled, config.gpgpuCrowdEnabled, config.gpgpuCrowdVariation, config.gpgpuCrowdStates, config.gpgpuSteerSeekEnabled, config.gpgpuSteerSeekMode, config.gpgpuCurveAssets, config.gpgpuAttrNames, config.gpgpuAttrNames2, config.gpgpuPipelineGraph, config.gpgpuPredationStrikeFrames, config.gpgpuPredationGraceSeconds, config.gpgpuRuleSets, config.gpgpuEmitters, config.gpgpuFlipParkedHoldEnabled, config.gpgpuBoundaryClampRadius, config.gpgpuFlipMode, config.gpgpuFlipEnabled, config.gpgpuFluidEnabled, config.gpgpuNBodyEnabled, config.gpgpuNBodyPhysicsMode, posSimMat]);

  // Phase 20 stage 4 (UE5 #22): the Aux pair's string variant
  // follows the SDF-splash activity (SDF collider on + bounceSplash
  // mode), the same condition the passes use to fill the SDF
  // uniforms. The factories built the initial variant from the
  // initial config; this effect swaps it when the condition flips.
  // Trail A/B minimisation (stage-4 gate fix round 6,
  // STAGE4_FIX11_AUX_AB_RECORD): DIAG ONLY. The ?diag=1
  // hook requests a stage through lib/auxTrailAbDiag; the
  // registered applier lands it in this state, and the
  // variant effect below rebuilds the level-1 trio with it
  // (the chain pair never carries the trail branch, so it
  // never rebuilds for a stage change). No product code
  // path requests a stage: the state stays 'A', the guard
  // below sees no change, and the materials keep the stock
  // strings byte-for-byte.
  const [auxTrailAbStage, setAuxTrailAbStage] = useState<AuxTrailAbStage>('A');
  useEffect(() => registerAuxTrailAbApplier((stage) => setAuxTrailAbStage(stage)), []);
  const auxVariantRef = useRef({
    sdfSplash: auxSdfSplashActive(config),
    inheritVelScale: auxInheritVelScaleActive(config),
    emit: auxEmitLevel1Active(config),
    chainEmit: auxEmitChainActive(config),
    ruleSpawn: auxRuleSpawnLevel1Active(config),
    // Trail mechanism (stage 4, S6): a LEVEL-1 dimension
    // like ruleSpawn — the chain pair never rebuilds for it.
    trail: trailAuxActive(config),
    // Trail A/B stage (fix round 6): a LEVEL-1 dimension
    // like trail; 'A' is the stock branch.
    trailAb: 'A' as AuxTrailAbStage,
    // U3-6b: the fullPlacement / fromFilter variant
    // dimensions (level 1 and chain predicates), so a
    // config change that flips either rebuilds the
    // materials in step with the other dimensions.
    fullPlacement: auxFullPlacementLevel1Active(config),
    chainFullPlacement: auxFullPlacementChainActive(config),
    fromFilter: auxFromFilterLevel1Active(config),
  });
  useEffect(() => {
    const sdfSplash = auxSdfSplashActive(config);
    const inheritVelScale = auxInheritVelScaleActive(config);
    // Child emitter (1D-2): the emit variant follows the
    // level's mode — level 1 reads gpgpuAuxMode, the chain
    // pair reads the shared gpgpuAux2Mode. U3-6a: while a spawn
    // element exists the modes come from the spawn level plan
    // (lib/auxChain.ts), hence gpgpuEmitters in the deps below.
    const emit = auxEmitLevel1Active(config);
    const chainEmit = auxEmitChainActive(config);
    // Grammar connection (1D-3): the ruleSpawn variant is a
    // LEVEL-1 dimension only (the REP exists only for the
    // main pool) — the chain pair never rebuilds for it.
    const ruleSpawn = auxRuleSpawnLevel1Active(config);
    // Trail mechanism (stage 4, S6): the trail variant is a
    // LEVEL-1 dimension like ruleSpawn.
    const trail = trailAuxActive(config);
    // Trail A/B stage (fix round 6): a LEVEL-1 dimension
    // like trail. Driven only by the ?diag=1 hook; in
    // product use it stays 'A' and this effect's behaviour
    // is unchanged.
    const trailAb = auxTrailAbStage;
    // U3-6b: the fullPlacement / fromFilter dimensions.
    const fullPlacement = auxFullPlacementLevel1Active(config);
    const chainFullPlacement = auxFullPlacementChainActive(config);
    const fromFilter = auxFromFilterLevel1Active(config);
    if (auxVariantRef.current.sdfSplash === sdfSplash
      && auxVariantRef.current.inheritVelScale === inheritVelScale
      && auxVariantRef.current.emit === emit
      && auxVariantRef.current.chainEmit === chainEmit
      && auxVariantRef.current.ruleSpawn === ruleSpawn
      && auxVariantRef.current.trail === trail
      && auxVariantRef.current.trailAb === trailAb
      && auxVariantRef.current.fullPlacement === fullPlacement
      && auxVariantRef.current.chainFullPlacement === chainFullPlacement
      && auxVariantRef.current.fromFilter === fromFilter) return;
    const trailAbChanged = auxVariantRef.current.trailAb !== trailAb;
    auxVariantRef.current = { sdfSplash, inheritVelScale, emit, chainEmit, ruleSpawn, trail, trailAb, fullPlacement, chainFullPlacement, fromFilter };
    // Stage-4 gate fix round 2 (B2): the swap REPLACES the
    // six materials (fresh ShaderMaterial around the shared
    // uniforms object, replaced instance disposed) instead of
    // rewriting fragmentShader on the shared instances — see
    // the delivery note above rebuildAuxMaterial. The ref
    // guard above still gates this on an actual variant-key
    // change, so the setters below run only on a flip; the
    // re-render they cause re-enters this effect with the key
    // already applied and returns at the guard.
    setAuxVelMat(rebuildAuxMaterial(auxVelMat, buildAuxVelFrag({ sdfSplash, inheritVelScale, emit, ruleSpawn, trail, trailAb, fullPlacement, fromFilter })));
    setAuxPosMat(rebuildAuxMaterial(auxPosMat, buildAuxPosFrag({ sdfSplash, emit, ruleSpawn, trail, trailAb, fullPlacement, fromFilter })));
    setAuxChainVelMat(rebuildAuxMaterial(auxChainVelMat, buildAuxChainVelFrag({ inheritVelScale, emit: chainEmit, fullPlacement: chainFullPlacement })));
    setAuxChainPosMat(rebuildAuxMaterial(auxChainPosMat, buildAuxChainPosFrag({ emit: chainEmit, fullPlacement: chainFullPlacement })));
    setAuxInheritMat(rebuildAuxMaterial(auxInheritMat, buildAuxInheritFrag({ sdfSplash, emit, ruleSpawn, trail, trailAb, fullPlacement, fromFilter })));
    setAuxChainInheritMat(rebuildAuxMaterial(auxChainInheritMat, buildAuxInheritFrag({ chain: true, emit: chainEmit, fullPlacement: chainFullPlacement })));
    // Lineage write (GS-03 gap 1, stage A): the lineage pair
    // re-evaluates the same event chunks, so it rebuilds in
    // step with the inheritance pair.
    setAuxLineageMat(rebuildAuxMaterial(auxLineageMat, buildAuxLineageFrag({ sdfSplash, emit, ruleSpawn, trail, trailAb, fullPlacement, fromFilter })));
    setAuxChainLineageMat(rebuildAuxMaterial(auxChainLineageMat, buildAuxLineageFrag({ chain: true, emit: chainEmit, fullPlacement: chainFullPlacement })));
    // Aux REP seed write (GS-03 unit 2, stage B): the seed
    // pair re-evaluates the same event chunks as the lineage
    // pair, so it rebuilds in step with them.
    setAuxRepSeedMat(rebuildAuxMaterial(auxRepSeedMat, buildAuxRepSeedFrag({ sdfSplash, emit, ruleSpawn, trail, trailAb, fullPlacement, fromFilter })));
    setAuxChainRepSeedMat(rebuildAuxMaterial(auxChainRepSeedMat, buildAuxRepSeedFrag({ chain: true, emit: chainEmit, fullPlacement: chainFullPlacement })));
    // Report the A/B stage this rebuild carried, so the
    // diag hook can separate "requested" from "applied"
    // (only on an actual stage change — config-driven
    // rebuilds preserve the stage silently).
    if (trailAbChanged) noteAuxTrailAbApplied(trailAb);
  }, [config.gpgpuSdfEnabled, config.gpgpuAuxMode, config.gpgpuAux2Mode, config.gpgpuEmitters, config.gpgpuAuxInheritSlots, config.gpgpuAuxInheritVelScale, config.gpgpuTrailEnabled, config.gpgpuTrailMode, auxTrailAbStage, auxVelMat, auxPosMat, auxChainVelMat, auxChainPosMat, auxInheritMat, auxChainInheritMat, auxLineageMat, auxChainLineageMat, auxRepSeedMat, auxChainRepSeedMat]);

  return {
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
  };
}
