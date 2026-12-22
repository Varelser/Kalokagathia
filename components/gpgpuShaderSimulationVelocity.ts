// ── Velocity sim fragment (+ N-body) ──
//
// Phase AV (behaviour-zero maintenance): the fragment body was split
// into five verbatim chunk modules (preamble / helpers / main forces /
// main SPH+Grains / main tail), the same shell pattern as the Forces
// split in v1.39.1. This module only concatenates the chunks in the
// original order and re-exports the public surface, so
// SIM_VEL_FRAG is byte-identical to the pre-split string (pinned by
// phaseav_test.mjs: length 70447, sha256
// 49b31f9d7c004017b8f4d68cba8c6f5af258401dfcc98b0e9cb1a9ea2ff14889).
import {
  applyCtrlDeclarations,
  buildCtrlUniformDeclarations,
  extractCustomForceControls,
} from '../lib/gpgpuCustomForceControls';
import { VEL_FRAG_PREAMBLE, buildVelocityPreamble } from './gpgpuShaderSimulationVelocityPreamble';
import { VEL_FRAG_HELPERS, buildVelocityHelpers } from './gpgpuShaderSimulationVelocityHelpers';
import { VEL_FRAG_MAIN_FORCES, buildMainForcesFragment } from './gpgpuShaderSimulationVelocityMainForces';
import {
  isDefaultGpgpuForceOrder,
  orderUsesCustomForceChunk,
  orderUsesFieldKindChunks,
} from '../lib/gpgpuForceOrder';
import { VEL_FRAG_MAIN_SPH_GRAINS, buildVelocitySphGrains } from './gpgpuShaderSimulationVelocityMainSphGrains';
import { VEL_FRAG_MAIN_TAIL, buildVelocityTail } from './gpgpuShaderSimulationVelocityMainTail';

export const SIM_VEL_FRAG =
  VEL_FRAG_PREAMBLE +
  VEL_FRAG_HELPERS +
  VEL_FRAG_MAIN_FORCES +
  VEL_FRAG_MAIN_SPH_GRAINS +
  VEL_FRAG_MAIN_TAIL;

// Phase 19 gate fix: string-level shader variants. On the target
// GPU, ANY code-text change in this fragment breaks bit-identity
// with v2.00 — even code gated off by a false uniform (measured,
// see PHASE19_GATE_DIAGNOSIS). The Phase 19 additions (the Grains
// complete neighbourhood scan, the FLIP 3D coupling) therefore
// exist only in variant strings selected by these options; with
// no options set, every chunk above is byte-identical to v2.00
// and SIM_VEL_FRAG is the v2.00 string. SIM_VEL_FRAG_PHASE19 is
// the full Phase 19 string (both variants on), byte-identical to
// the Phase 19 SIM_VEL_FRAG. Both are pinned by
// scripts/phase18-shader-hash.mjs.
export interface VelocityFragmentVariantOptions {
  grainsFullScan?: boolean;
  flip3dCouple?: boolean;
  // Golden Showcase GS-01 (candidate E): audio swirl
  // (preamble uniform + the 'audio-swirl' force chunk),
  // spliced in in the Phase 19 manner — only while the
  // gpgpuAudioSwirl key is above zero.
  audioSwirl?: boolean;
  // GS-07 premise work: optical flow (preamble uniform set +
  // the 'flow' force chunk), spliced in in the same manner —
  // only while the gpgpuFlowForceEnabled key is on.
  flowForce?: boolean;
  // PATH-FOLLOW: the main pool's path-follow force
  // (preamble uniform set + the 'path-follow' force chunk
  // over the shared column texture), spliced in in the same
  // manner — only while the follow force or the attachment
  // hold can act (lib/gpgpuPathFollow.ts).
  pathFollow?: boolean;
  // Same-system spawn (SPAWN stage 2): the birth-velocity
  // supply (preamble uniform set + the birth handover
  // segment in the main forces head), spliced in in the
  // same manner — only while the mechanism stands
  // (lib/gpgpuSpawnKin.ts: spawnKinActive).
  spawnKin?: boolean;
  // CROWD-BEHAVIOR stage 2: the behaviour multiplier
  // supply stands (lib/gpgpuCrowdBehavior.ts:
  // crowdBehaviorSupplyStands).
  crowdBehavior?: boolean;
  // Ocean live supply (OCEAN stage 2).
  ocean?: boolean;
  // E04-S1b: crowd ORCA supply (preamble uniform set + the
  // tail's correction block), spliced in in the same
  // manner — only while the connection resolves active
  // (lib/gpgpuCrowdOrcaDrive.ts: resolveCrowdOrca).
  orcaSupply?: boolean;
  // Phase 20 stage 2: crowd steering ('steer-seek' chunk +
  // its preamble uniform set), spliced in in the Phase 19
  // manner — only while the steer-seek keys are on.
  steeringSeek?: boolean;
  // Phase 24: Akinci surface tension (preamble uniform +
  // SPH-head chunks), spliced in in the same manner — only
  // while the Akinci strength key is above zero.
  sphAkinci?: boolean;
  // Phase 27 (9-6 stage 1): strange attractor unit 2
  // (preamble uniform set + the 'attractor-2' force chunk),
  // spliced in in the same manner — only while the unit-2
  // enable key is on.
  attractor2?: boolean;
  // Phase 29 (9-6 stage 2): attractor units 3 and 4, spliced
  // in identically while their enable keys are on.
  attractor3?: boolean;
  attractor4?: boolean;
  // Grains Stage C: XSPH velocity smoothing (preamble uniform
  // set + the segment after the Grains block), spliced in in
  // the same manner — only while the pile plan is active with
  // a positive XSPH strength.
  grainsPileXsph?: boolean;
  // Round 84 gap 2: crowd state machine (preamble uniform set
  // + the crowd variant of the 'steer-seek' chunk), spliced
  // in in the same manner — only while the crowd key is on.
  crowd?: boolean;
  // G10 stage 1: particle rules (main-forces mask segment),
  // spliced in in the same manner — only while an effective
  // rule list exists.
  particleRules?: boolean;
  // Coupling stage 2: rigid free particles (preamble uniform
  // set + the main-forces rigid-branch guard + the tail
  // reflection segment), spliced in in the same manner — only
  // while the free-particles key is on.
  rigidFree?: boolean;
  // U3-1 (rigid ⇄ free two-way), new part 1: the capture form
  // of the free-particle reflection (second output carrying
  // the loop-entry velocity v0 and the reach mark). Meaningful
  // only together with rigidFree (the variant gate above is
  // stood by rigidFree); resolved in velocityVariantOptions as
  // rigidFree && the reaction key on. Absent / false keeps
  // every built string byte-identical.
  rigidFreeCapture?: boolean;
  // Golden Showcase GS-06 (plan A, item 2): parked hold
  // (main-forces hold segment keyed on the parked sentinel
  // position), spliced in in the same manner — only while
  // the FLIP reseeding key is on.
  parkedHold?: boolean;
  // FIX-R2-GS-FLOORVEL (review 2, GS-3): domain floor stop
  // (preamble uniform declaration + the tail's stop
  // segment), spliced in in the same manner — only while
  // FLIP 3D is alive (the position pass's B2 clause is
  // gated identically).
  domainFloor?: boolean;
  // Golden Showcase GS-19 (product-path introduction):
  // the N-Body physics mode (preamble carrier set + the
  // main-forces physics chunk), spliced in in the same
  // manner — only while the mode resolves on
  // (lib/gpgpuNBodyPhysics: nbodyPhysicsActive).
  nbodyPhysics?: boolean;
  // Grammar 2.0 stage 1 (slice 1A): live particle rules
  // (preamble uniform set + the main-forces live segment),
  // spliced in in the same manner — only while an effective
  // LIVE rule list exists.
  particleRulesLive?: boolean;
  // B-REM-4 (plan 4', 2026-12-04): the live sampler
  // give-back — forwarded to buildVelocityPreamble and
  // buildMainForcesFragment (see the preamble predicate
  // for the design). Resolved in velocityVariantOptions
  // through liveRepFragmentStands.
  liveSamplerReturned?: boolean;
  // Action vocabulary expansion (GPU consumption stage):
  // rule velocity effects (preamble carrier uniform set +
  // the tail's effects block + the derived form of the
  // slope chunk), spliced in in the same manner — only
  // while the velocity-effects pass stands
  // (lib/gpgpuRuleVelEffects.ts; implies particleRulesLive).
  ruleVelEffects?: boolean;
  // Grammar 2.0 stage 2 (texture-unit follow-up): the merged
  // supply (preamble merged chunk + helpers merged fetch +
  // main-forces merged live segment), spliced in in the same
  // manner — only while the merged supply stands (implies
  // particleRulesLive and a column consumer).
  mergedSupply?: boolean;
  // Grammar 2.0 stage 2 (slice E2): the spawn allocator
  // (preamble uniform set + the main-forces gate line),
  // spliced in in the same manner — only while the absolute
  // rate key is set or the spawn envelope is enabled.
  spawnAlloc?: boolean;
  // Layer 1 WP4 (phase C): the spawn event demand
  // (preamble uniform set + the main-forces gate line's
  // due-fraction term), spliced in in the same manner —
  // only while an authored spawn event with a positive
  // demand stands.
  spawnEventDemand?: boolean;
  // Grammar 2.0 stage 2 (slice E2): the emitter's directed
  // initial velocity (preamble uniform set + the helpers
  // function + the main-forces activation segment), spliced
  // in in the same manner — only while the emitter velocity
  // mode is 'directed'.
  emitterVelocity?: boolean;
  // Layer 1 WP4 (phase D3): the emitter list's directed
  // initial velocity (preamble column + list uniform sets +
  // the helpers list function + the list form of the
  // activation segment), spliced in in the same manner —
  // only while an authored emitter list stands. While it
  // stands, the list form replaces the single-emitter form
  // above (the D2 replacement discipline).
  emitterList?: boolean;
  // Grammar 2.0 stage 2 (slice B1): field instances (preamble
  // column-data uniform set + the helpers force function +
  // the 'field-instances' force chunk), spliced in in the
  // same manner — only while at least one field instance
  // resolves.
  fieldInstances?: boolean;
  // Layer 1 WP5 (phase D): the extended field grammar
  // (preamble extension uniform set + the helpers' extended
  // force function + the extended form of the
  // 'field-instances' chunk), spliced in in the same manner
  // — only while the extended grammar stands
  // (lib/gpgpuFieldInstances.ts: fieldInstancesExtended).
  // Implies fieldInstances.
  fieldExt?: boolean;
  // Layer 1 WP5 (phase D): the generic surface-tension
  // chunk (the Akinci preamble uniform set, shared with the
  // SPH form + the 'surface-tension' force chunk on its own
  // neighbour scan), spliced in in the same manner — only
  // while the generic placement stands
  // (lib/gpgpuLifecycle.ts: genericSurfaceTensionActive).
  surfaceTension?: boolean;
  // Surface force family: the 'sheeter' chunk + its
  // preamble uniform set, spliced in in the same manner —
  // only while the Sheeter strength key is above zero.
  sheeter?: boolean;
  // XP §2-08: the 'density-repel' chunk + its uniform
  // set (lib/gpgpuDensityRepel.ts).
  densityRepel?: boolean;
  // Grammar 2.0 stage 2 (slice B2): path assets (preamble
  // path uniform set over the same column texture + the
  // asset variant of the 'steer-seek' chunk), spliced in in
  // the same manner — only while steering follows an
  // extended path asset.
  pathAssets?: boolean;
  crowdPathAssets?: boolean;
  // Grammar 2.0 stage 2 (slice B3): relative-velocity drag
  // (preamble uniform set + the 'rel-drag' force chunk),
  // spliced in in the same manner — only while the drag
  // rate key is above zero.
  relDrag?: boolean;
  // XP §3 (unit xp3-wind-mass): wind mass/size link
  // (preamble uniform set + the mass-linked variant forms
  // of the 'wind' / 'wind-volume' chunks), spliced in in
  // the same manner — only while a mass slot is set.
  windMass?: boolean;
  // UE5 #12 (unit ue5-12-depth-collision): the scene depth
  // collider forms (preamble uniform set + helpers surface
  // function + the tail's response block), spliced in in
  // the same manner — only while the depth collider key
  // is on.
  depthCollision?: boolean;
  // Unit U2-2: group force house (preamble uniform set +
  // the 'group-force' force chunk), spliced in in the
  // same manner — only while the house resolves active
  // (lib/gpgpuGroupForce.ts: groupForceActive).
  groupForce?: boolean;
  // U1-7 (unit u1-7-stick): the stick forms (preamble
  // uniform set + the tail's hold override), spliced in in
  // the same manner — only while the stick key is on.
  stick?: boolean;
  // Unit U3-5: shape collision (preamble uniform set +
  // geometry functions + the tail's response segment after
  // the rigid reflection), spliced in in the same manner —
  // only while the plan resolves active
  // (lib/gpgpuShapeCollision.ts: shapeCollisionActive).
  shapeCollision?: boolean;
  // Grammar 2.0 stage 2 (slice B3): target speed (preamble
  // uniform set + the tail's final magnitude block),
  // spliced in in the same manner — only while the target
  // speed key is above zero.
  targetSpeed?: boolean;
  // Grammar 2.0 stage 2 (slice B4): age free curves for the
  // velocity / force targets (preamble uniform sets + the
  // tail's free evaluations replacing the 5-point ones),
  // spliced in in the same manner — only while the target's
  // Enabled and FreeEnabled are both on.
  ageFreeVelocity?: boolean;
  ageFreeForce?: boolean;
  // Grammar 2.0 stage 2 (slice B7): standalone Meander (the
  // 'meander' force chunk + the Particle Life chunk's
  // no-meander form), spliced in in the same manner — only
  // while the standalone enable stands (enable key on +
  // amount above zero, lib/gpgpuMeander.ts). No preamble
  // additions: the term reuses the Particle Life meander
  // uniforms the stock preamble already declares.
  meanderStandalone?: boolean;
  // Stage 6 (L0): liquid solver (preamble control-uniform
  // set + the SPH head's declaration-only liquid section),
  // spliced in in the same manner — only while the liquid
  // solver key is on. The preamble set spends no sampler,
  // so the fragment's texture-unit count is unchanged.
  liquidSolver?: boolean;
  // Layer 1 WP9 (phase D): local time (preamble entry-table
  // uniform set + the helpers factor function + the tail's
  // capture-boundary scaling), spliced in in the same
  // manner — only while gpgpuLocalTimeGroups resolves to
  // effective entries (lib/gpgpuLocalTime.ts:
  // localTimeVariantActive). The preamble set spends no
  // sampler, so the texture-unit count is unchanged.
  localTime?: boolean;
  // B-REM-2 (defect B remainder, 2026-12-02): the mesh SDF
  // sampler give-back — forwarded to buildVelocityPreamble
  // and buildVelocityHelpers (see the preamble option note
  // for the full design). Resolved in
  // velocityVariantOptions as !isMeshSdfRequested(config).
  meshSdfSamplerReturned?: boolean;
  // B-REM fluid pair (defect B remainder, 2026-12-03): the
  // fluid sampler give-backs — forwarded to
  // buildVelocityPreamble and buildVelocityTail (see the
  // preamble predicates for the full design). Resolved in
  // velocityVariantOptions as !config.gpgpuFluidEnabled
  // (the base sampler additionally requires
  // !flip3dActive(config)).
  fluidSamplerReturned?: boolean;
  flipBaseSamplerReturned?: boolean;
  // B-REM-6 pyro pair (defect B remainder, 2026-12-04):
  // the pyro grid sampler give-back — forwarded to
  // buildVelocityPreamble and buildVelocityTail (see the
  // preamble predicate for the full design). Resolved in
  // velocityVariantOptions as !(gpgpuPyroGridEnabled &&
  // gpgpuPyroGridBlend > 0).
  pyroGridSamplerReturned?: boolean;
  // B-REM-7 rigid pair (defect B remainder, 2026-12-04):
  // the rigid sampler give-backs — forwarded to
  // buildVelocityPreamble and buildMainForcesFragment
  // (see the preamble predicates for the full design).
  // Resolved in velocityVariantOptions as
  // !gpgpuRigidEnabled (the body sampler additionally
  // requires !gpgpuRigidFreeEnabled).
  rigidCellSamplerReturned?: boolean;
  rigidBodySamplerReturned?: boolean;
}

export const SIM_VEL_FRAG_PHASE19 =
  buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true }) +
  VEL_FRAG_HELPERS +
  VEL_FRAG_MAIN_FORCES +
  buildVelocitySphGrains({ grainsFullScan: true }) +
  buildVelocityTail({ flip3dCouple: true });

// Phase 20 stage 2: the full Phase 20 string — every Phase 19
// variant plus the steering additions (preamble uniform set and
// the 'steer-seek' force chunk at its default order position,
// last). The Phase 19 and default strings above are unchanged.
export const SIM_VEL_FRAG_PHASE20 =
  buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true }) +
  VEL_FRAG_HELPERS +
  buildMainForcesFragment(undefined, { steeringSeek: true }) +
  buildVelocitySphGrains({ grainsFullScan: true }) +
  buildVelocityTail({ flip3dCouple: true });

// Phase 24: the full Phase 24 string — every Phase 20 variant
// plus the Akinci surface-tension additions (preamble uniform
// and the SPH-head chunks). The default, Phase 19 and Phase 20
// strings above are unchanged.
export const SIM_VEL_FRAG_PHASE24 =
  buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true, sphAkinci: true }) +
  VEL_FRAG_HELPERS +
  buildMainForcesFragment(undefined, { steeringSeek: true }) +
  buildVelocitySphGrains({ grainsFullScan: true, sphAkinci: true }) +
  buildVelocityTail({ flip3dCouple: true });

// Phase 27: the full Phase 27 string — every Phase 24 variant
// plus the attractor unit-2 additions (preamble uniform set
// and the 'attractor-2' force chunk right after 'attractor').
// The default, Phase 19, Phase 20 and Phase 24 strings above
// are unchanged.
export const SIM_VEL_FRAG_PHASE27 =
  buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true, sphAkinci: true, attractor2: true }) +
  VEL_FRAG_HELPERS +
  buildMainForcesFragment(undefined, { steeringSeek: true, attractor2: true }) +
  buildVelocitySphGrains({ grainsFullScan: true, sphAkinci: true }) +
  buildVelocityTail({ flip3dCouple: true });

// Phase 29: the full Phase 29 string — every Phase 27 variant
// plus the attractor unit-3 / unit-4 additions (preamble
// uniform sets and the replicated force chunks right after
// 'attractor-2'). The strings above are unchanged.
export const SIM_VEL_FRAG_PHASE29 =
  buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true, sphAkinci: true, attractor2: true, attractor3: true, attractor4: true }) +
  VEL_FRAG_HELPERS +
  buildMainForcesFragment(undefined, { steeringSeek: true, attractor2: true, attractor3: true, attractor4: true }) +
  buildVelocitySphGrains({ grainsFullScan: true, sphAkinci: true }) +
  buildVelocityTail({ flip3dCouple: true });

// Stage 6 (L0): the full Stage 6 string — every Phase 29
// variant plus the liquid solver additions (preamble
// control-uniform set and the SPH head's declaration-only
// liquid section). The strings above are unchanged.
export const SIM_VEL_FRAG_STAGE6 =
  buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true, sphAkinci: true, attractor2: true, attractor3: true, attractor4: true, liquidSolver: true }) +
  VEL_FRAG_HELPERS +
  buildMainForcesFragment(undefined, { steeringSeek: true, attractor2: true, attractor3: true, attractor4: true }) +
  buildVelocitySphGrains({ grainsFullScan: true, sphAkinci: true, liquidSolver: true }) +
  buildVelocityTail({ flip3dCouple: true });

// Builds the effective velocity fragment shader with a user's custom GLSL
// force snippet injected at the placeholder above — after every built-in
// force has been accumulated into `vel`, before the speed clamp, damping
// and boundary bounce. The snippet runs in a block scope and may read
// `pos`, `vel`, `uTime` and `uDelta` (see lib/gpgpuCustomForce.ts for the
// validation and compile-check contract). An empty snippet yields the
// stock shader unchanged.
// KCB1: when the snippet declares ctrl() controls (see
// lib/gpgpuCustomForceControls.ts), the calls are rewritten to
// uCtrl_<id> uniform references and the uniform declarations are
// injected right after the preamble's precision line. A snippet
// without declarations takes the historical path only, so the
// output stays byte-identical to the pre-KCB1 builder.
export function buildVelocityFragment(customCode: string, forceOrder?: string, options?: VelocityFragmentVariantOptions): string {
  const snippet = customCode.trim();
  const fieldKindSplit = !!options?.fieldInstances && orderUsesFieldKindChunks(forceOrder);
  const customForceChunk = snippet.length > 0 && orderUsesCustomForceChunk(forceOrder);
  const effectiveOptions = (fieldKindSplit || customForceChunk)
    ? {
      ...options,
      ...(fieldKindSplit ? { fieldKindSplit: true } : {}),
      ...(customForceChunk ? { customForce: true } : {}),
    }
    : options;
  // Phase 18 stage 2: a non-default force order rebuilds the
  // main-forces chunk in that order. The default order ('' /
  // unset) takes the historical path only, so the output stays
  // byte-identical to SIM_VEL_FRAG. The custom-force placeholder
  // lives in the main tail chunk, so ordering never competes
  // with the snippet injection below (unless the caller opts
  // into 'custom-force' in forceOrder, XP §4-17 plan A).
  // Phase 19 gate fix: a Phase 19 variant option rebuilds the
  // affected chunks in their variant form. With no variant on,
  // the historical paths above are untouched.
  const hasVariant = !!effectiveOptions?.grainsFullScan || !!effectiveOptions?.flip3dCouple || !!effectiveOptions?.audioSwirl || !!effectiveOptions?.steeringSeek || !!effectiveOptions?.sphAkinci || !!effectiveOptions?.attractor2 || !!effectiveOptions?.attractor3 || !!effectiveOptions?.attractor4 || !!effectiveOptions?.grainsPileXsph || !!effectiveOptions?.crowd || !!effectiveOptions?.particleRules || !!effectiveOptions?.particleRulesLive || !!effectiveOptions?.spawnAlloc || !!effectiveOptions?.spawnEventDemand || !!effectiveOptions?.emitterVelocity || !!effectiveOptions?.emitterList || !!effectiveOptions?.fieldInstances || !!effectiveOptions?.fieldExt || !!effectiveOptions?.surfaceTension || !!effectiveOptions?.sheeter || !!effectiveOptions?.densityRepel || !!effectiveOptions?.pathAssets || !!effectiveOptions?.crowdPathAssets || !!effectiveOptions?.relDrag || !!effectiveOptions?.windMass || !!effectiveOptions?.depthCollision || !!effectiveOptions?.groupForce || !!effectiveOptions?.stick || !!effectiveOptions?.shapeCollision || !!effectiveOptions?.targetSpeed || !!effectiveOptions?.ageFreeVelocity || !!effectiveOptions?.ageFreeForce || !!effectiveOptions?.meanderStandalone || !!effectiveOptions?.liquidSolver || !!effectiveOptions?.localTime || !!effectiveOptions?.rigidFree || !!effectiveOptions?.parkedHold || !!effectiveOptions?.domainFloor || !!effectiveOptions?.flowForce || !!effectiveOptions?.ruleVelEffects || !!effectiveOptions?.pathFollow || !!effectiveOptions?.spawnKin || !!effectiveOptions?.crowdBehavior || !!effectiveOptions?.ocean || !!effectiveOptions?.orcaSupply || !!effectiveOptions?.meshSdfSamplerReturned || !!effectiveOptions?.fluidSamplerReturned || !!effectiveOptions?.flipBaseSamplerReturned || !!effectiveOptions?.pyroGridSamplerReturned || !!effectiveOptions?.liveSamplerReturned || !!effectiveOptions?.mergedSupply || !!effectiveOptions?.nbodyPhysics || !!effectiveOptions?.rigidCellSamplerReturned || !!effectiveOptions?.rigidBodySamplerReturned || fieldKindSplit || customForceChunk;
  const base = !hasVariant && (!forceOrder || isDefaultGpgpuForceOrder(forceOrder))
    ? SIM_VEL_FRAG
    : buildVelocityPreamble(effectiveOptions) + buildVelocityHelpers(effectiveOptions) + buildMainForcesFragment(forceOrder, effectiveOptions)
      + buildVelocitySphGrains(effectiveOptions) + buildVelocityTail(effectiveOptions);
  if (!snippet) return base;
  const extraction = extractCustomForceControls(snippet);
  const decls = extraction.ok ? extraction.decls : [];
  const body = applyCtrlDeclarations(snippet, decls);
  const placeholder = customForceChunk ? '    // __CUSTOM_FORCE_CHUNK__' : '    // __CUSTOM_FORCE__';
  // External-force general form (Grammar 2.0 stage 1): in
  // the live-rules variant the snippet is a force-gate
  // target (REP mask bit 12, gate local grpCustom declared
  // by the main-forces live segment). A snippet mutates vel
  // arbitrarily, so the gate cannot multiply an application
  // term the way the built-in chunks do — instead the
  // velocity is snapshotted before the block and the
  // snippet's net effect is blended by the permit:
  // grpCustom 1 keeps the snippet's result exactly, 0
  // restores the pre-snippet velocity exactly. Outside the
  // live variant the historical injection is byte-identical.
  const injected = options?.particleRulesLive
    ? base.replace(
      placeholder,
      `    { // custom force (user GLSL), live-gated by grpCustom (REP bit 12)\n      vec3 velPreCustomForce = vel;\n${body}\n      vel = mix(velPreCustomForce, vel, grpCustom);\n    }`,
    )
    : base.replace(
      placeholder,
      `    { // custom force (user GLSL)\n${body}\n    }`,
    );
  if (decls.length === 0) return injected;
  return injected.replace(
    '  precision highp float;\n',
    `  precision highp float;\n${buildCtrlUniformDeclarations(decls)}`,
  );
}
