// lib/webgpuCompute.ts
// WebGPU Compute Pipeline for GPGPU particle simulation.
// Replaces the fragment-shader ping-pong FBO with native GPU compute shaders (WGSL).
// Results are read back to CPU and uploaded to THREE.DataTexture each frame.
//
// Phase X3: the WGSL passes now carry the full WebGL force set —
// the OBJ normal kick (Phase O, inside the morph block), audio
// blast, N-body, curl (symmetry / octaves / modes), boids,
// Kuramoto, Particle Life, attractors, Lévy flight, vortex, wind,
// gravity wells, elastic, magnetic, SPH, vector fields, spring
// (initial-position buffer), SDF collider (velocity reflection +
// position push-out), floor bounce, mouse force (incl. paint),
// and the Verlet integrator (previous-position buffer). Every
// block is a verbatim port of the WebGL fragment force law and is
// skipped entirely while its feature is disabled, so the legacy
// step (gravity / turbulence / morph / bounce) is untouched for
// configs that use none of them. Phase 15 added the age
// lifecycle (advance + wrap respawn in the position pass, the
// kick's respawn-frame trigger in the velocity pass). Phase 25
// added the fluid field (FLUID_WGSL + the legacy coupling) and
// Phase 26 the FLIP 3D solver (FLIP3D_*_WGSL + the FLIP3D
// coupling block). Still WebGL-only (declared unsupported by
// the capability registry, which routes those configs to
// WebGL): the 2D FLIP layer, the Aux event pools (WebGL FBO
// passes), and user GLSL custom forces (WGSL cannot compile
// GLSL).

import { PYRO_GRID_LAYOUTS, pyroGridAtlasSize } from './pyroGrid';
import {
  createGpuStepTimer,
  gpuTimestampDiagArmed,
  noteGpuStepTimerCreated,
  type GpuStepTimer,
  type GpuTimestampSectionId,
} from './gpuTimestampDiag';
import {
  FLIP3D_VISCOSITY_ITERATIONS,
  flip3dPassCount,
  flip3dDecisionStatusFields,
  setFlip3dRuntimeStatus,
} from './flip3d';
import { noteFlip3dGridAllocated, noteFlip3dGridStepped } from './flip3dQuantityB';
import {
  GRAINS_DEM_CELL_CAPACITY,
  GRAINS_DEM_DT,
  grainsDemAccumulate,
  grainsDemQualityStep,
  type GrainsDemSubSphere,
} from './gpgpuGrains';
import { assembleWebGPUDiagPair, type WebGPUDiagMirrorHalf, type WebGPUDiagSnapshot } from './webgpuDiagSnapshot';
import { LIVE_RULE_MASK_FULL_PERMIT } from './gpgpuParticleRulesLive';
import { noteCpuReadback } from './gpgpuReadbackCounter';
import { registerGpuState, unregisterGpuState } from './gpuStateAccounting';
import { createCapabilityRegistry, type CapabilityRegistry } from './capabilityRegistry';
import { reportWebgpuDeviceLost, reportWebgpuUncapturedError } from './gpuDeviceHealth';
import {
  createEntryPointBindGroupLayout,
  createWebgpuFreeList,
  destroyWebgpuFreeList,
  encodeFreeListInit,
  type FreeListBindingDecl,
  type WebgpuFreeListState,
} from './webgpuFreeList';
import {
  buildSphGridVelWgsl,
  consumeSphGridStatsReadback,
  createWebgpuSphGrid,
  destroyWebgpuSphGrid,
  encodeSphGridBuild,
  resolveSphGrid,
  sphGridPlanKey,
  type WebgpuSphGridState,
} from './webgpuSphGrid';
import {
  consumeWebGPULiquidMeasureReadback,
  createWebGPULiquidState,
  destroyWebGPULiquidState,
  encodeWebGPULiquidStep,
  liquidGridPlanKey,
  liquidWgpuSolveStands,
  resolveLiquidGridPlan,
  type WebGPULiquidParams,
  type WebGPULiquidState,
} from './webgpuLiquidDfsph';
import {
  createSphGridReuseState,
  decideSphGridReuse,
  invalidateSphGridReuse,
  noteSphGridBuilt,
  noteSphGridReused,
  type SphGridReuseState,
} from './webgpuSphGridReuse';
import {
  consumeSphJudgeCountersReadback,
  createWebgpuSphState,
  destroyWebgpuSphState,
  encodeSphJudge,
  encodeSphStateInit,
  type WebgpuSphStateState,
} from './webgpuSphState';
import {
  createSphGridAutoState,
  decideSphGridAuto,
  noteSphGridAutoStep,
  type SphGridAutoDecision,
  type SphGridAutoState,
} from './webgpuSphGridAuto';
import {
  createWebgpuSleeping,
  destroyWebgpuSleeping,
  encodeSleepingInit,
  encodeSleepingStep,
  type WebgpuSleepingState,
} from './webgpuSleeping';
import {
  createWebgpuSleepingConsumer,
  destroyWebgpuSleepingConsumer,
  encodeSleepingAliveRebuild,
  encodeSleepingAttrPublish,
  type WebgpuSleepingConsumerState,
} from './webgpuSleepingConsumer';
import {
  canonicalDescriptorKey,
  getOrCreateComputePipeline,
} from './webgpuPipelineCache';

const VEL_WGSL = /* wgsl */ `
struct Uniforms {
  texSize : u32,
  delta   : f32,
  time    : f32,
  gravity : f32,
  turbulence : f32,
  bounceRadius : f32,
  bounce : f32,
  speed  : f32,
  morphEnabled : f32,
  morphStrength : f32,
  morphOrbitSpeed : f32,
  morphReplicaPhaseGain : f32,
  morphObjNormalSpeed : f32,
  morphKickStart : f32,
  audioBlast : f32,
  nBodyEnabled : f32,
  nBodyStrength : f32,
  nBodySoftening : f32,
  nBodyRepulsion : f32,
  nBodySamples : i32,
  curlEnabled : f32,
  curlStrength : f32,
  curlScale : f32,
  curlSymmetry : i32,
  curlMode : i32,
  curlOctaves : i32,
  boidsEnabled : f32,
  boidsSeparation : f32,
  boidsAlignment : f32,
  boidsCohesion : f32,
  boidsRadius : f32,
  attractorEnabled : f32,
  attractorType : i32,
  attractorStrength : f32,
  attractorScale : f32,
  levyEnabled : f32,
  levyStrength : f32,
  levyRate : f32,
  kuramotoEnabled : f32,
  kuramotoCoupling : f32,
  kuramotoSpread : f32,
  kuramotoRadius : f32,
  particleLifeEnabled : f32,
  particleLifeStrength : f32,
  particleLifeRadius : f32,
  particleLifeFriction : f32,
  particleLifeSpecies : i32,
  vortexEnabled : f32,
  vortexStrength : f32,
  vortexTilt : f32,
  windEnabled : f32,
  windStrength : f32,
  windX : f32,
  windY : f32,
  windZ : f32,
  windGust : f32,
  wellEnabled : f32,
  wellStrength : f32,
  wellSoftening : f32,
  wellOrbit : f32,
  wellCount : i32,
  wellSpread : f32,
  elasticEnabled : f32,
  elasticStrength : f32,
  magneticEnabled : f32,
  magneticStrength : f32,
  magneticBX : f32,
  magneticBY : f32,
  magneticBZ : f32,
  sphEnabled : f32,
  sphPressure : f32,
  sphViscosity : f32,
  sphRadius : f32,
  sphRestDensity : f32,
  vFieldEnabled : f32,
  vFieldType : i32,
  vFieldStrength : f32,
  vFieldScale : f32,
  springEnabled : f32,
  springStrength : f32,
  sdfEnabled : f32,
  sdfShape : i32,
  sdfX : f32,
  sdfY : f32,
  sdfZ : f32,
  sdfSize : f32,
  sdfBounce : f32,
  floorEnabled : f32,
  floorY : f32,
  floorBounce : f32,
  mouseEnabled : f32,
  mousePosX : f32,
  mousePosY : f32,
  mousePosZ : f32,
  mouseStrength : f32,
  mouseRadius : f32,
  mouseMode : i32,
  mousePaintRate : f32,
  // Age lifecycle flag (Phase 15, UE5 #18): buffer index 98 —
  // only the morph kick's respawn-frame trigger reads it here;
  // the lifecycle itself runs in the position pass.
  ageEnabled : f32,
  // Crowd steering (Phase 20 stage 2): buffer indices 99-113,
  // the path array at 116 (vec3f arrays are 16-byte aligned).
  // The WGSL twin of lib/steering.ts — seek / arrive / path.
  // Mode 3 (state) joined in Phase 28 (9-5): the slot value is
  // read from the attribute texture at binding 13, and the
  // slot / threshold ride at indices 152-153 (struct tail).
  steerEnabled : f32,
  steerMode : i32,
  steerStrength : f32,
  steerMaxSpeed : f32,
  steerMaxForce : f32,
  steerTargetX : f32,
  steerTargetY : f32,
  steerTargetZ : f32,
  steerTarget1X : f32,
  steerTarget1Y : f32,
  steerTarget1Z : f32,
  steerSlowingRadius : f32,
  steerPathCount : i32,
  steerPathLookAhead : f32,
  steerPathRadius : f32,
  steerPad0 : f32,
  steerPad1 : f32,
  steerPath : array<vec3f, 8>,
  // Strange attractor unit 2 (Phase 27, 9-6 stage 1): buffer
  // indices 148-151, appended after the steering path array
  // so every earlier field offset is unchanged. The WGSL
  // twin carries no space mode (unit 1 has none here either;
  // space modes are WebGL-side depiction).
  attractor2Enabled : f32,
  attractor2Type : i32,
  attractor2Strength : f32,
  attractor2Scale : f32,
  // Steering state mode (Phase 28, 9-5): buffer indices
  // 152-153, appended at the very end so every earlier field
  // offset is unchanged.
  steerStateSlot : i32,
  steerStateThreshold : f32,
  // Two pads close the struct at 624 bytes: WGSL rounds a
  // uniform struct's size up to its largest member alignment
  // (16, from the vec3f path array), so 616 would under-size
  // the bound buffer and invalidate the pipeline — the
  // Phase 28 gate's first round proved exactly that.
  steerStatePad0 : f32,
  steerStatePad1 : f32,
  // Phase 29 (9-6 stage 2): attractor units 3 and 4. Appended
  // at the struct tail like every Phase 25-28 addition so all
  // earlier field offsets stay put. 8 fields = 32 bytes, the
  // total stays 16-byte aligned (656 bytes).
  attractor3Enabled : f32,
  attractor3Type : i32,
  attractor3Strength : f32,
  attractor3Scale : f32,
  attractor4Enabled : f32,
  attractor4Type : i32,
  attractor4Strength : f32,
  attractor4Scale : f32,
  // Obstacle avoidance + crowd (Round 84 gap 2): buffer
  // indices 164-183, appended at the struct tail like every
  // earlier addition so all previous offsets stay put. The
  // avoid pair twins the GLSL Phase 15 chunk; the life pair
  // twins the Phase AB block; the crowd set twins the crowd
  // variant of the GLSL steer chunk. 20 fields = 80 bytes,
  // the total stays 16-byte aligned (736 bytes).
  steerAvoid : f32,
  steerAvoidRange : f32,
  lifeAvoid : f32,
  lifeVisionRange : f32,
  crowdEnabled : f32,
  crowdAvoidRange : f32,
  crowdAvoidHysteresis : f32,
  crowdAvoidStrength : f32,
  crowdIdleSpeed : f32,
  crowdIdleSpeedOut : f32,
  crowdIdleRadius : f32,
  crowdIdleDamping : f32,
  crowdLaneCount : i32,
  crowdLaneWidth : f32,
  crowdLaneOffset : f32,
  crowdLaneLateralGain : f32,
  crowdLaneLookAheadScale : f32,
  crowdPad0 : f32,
  crowdPad1 : f32,
  crowdPad2 : f32,
  // Particle rules (G10 stage 3): buffer index 184, appended
  // at the tail like every earlier addition (185-187 are the
  // alignment pads, left 0). The total grows to 752 bytes.
  particleRulesEnabled : f32,
  // Live particle rules (Grammar 2.0 stage 1, WGSL slice):
  // index 185 — the first G10 pad slot, put to work; the
  // buffer stays 752 bytes. While set, the velocity pass
  // ANDs the REP aggregate (binding 14) into the baked
  // permits and reads the extension gates (bits 8-11).
  liveRulesEnabled : f32,
  // Audio swirl (Golden Showcase GS-01, candidate E): index
  // 186 — the second G10 pad slot, put to work exactly like
  // index 185 above; the buffer stays 768 bytes. The
  // tangential carrier of the composed audio blast
  // (u.audioBlast's sibling): swirl = blast x the opt-in
  // gain key gpgpuAudioSwirl, resolved by the pass layer.
  audioSwirl : f32,
  particleRulesPad2 : f32,
  // Meander (Grammar 2.0 stage 2, B7 follow-up): buffer
  // indices 188-191, appended at the tail like every earlier
  // addition so all previous offsets stay put. The amount /
  // scale pair twins the GLSL uParticleLifeMeanderAmount /
  // ...Scale uniforms; the standalone flag tells the WGSL
  // pass which home the wander term applies from (inside
  // the Particle Life block, or the standalone block after
  // it — exactly once either way, mirroring the GLSL chunk
  // selection). 4 fields = 16 bytes, the total grows to
  // 768 bytes and stays 16-byte aligned.
  meanderAmount : f32,
  meanderScale : f32,
  meanderStandaloneEnabled : f32,
  meanderPad0 : f32,
  // Rule velocity effects (VEL-EFFECTS-WGSL): buffer
  // index 192, appended at the tail like every earlier
  // addition (193-195 are the alignment pads, left 0).
  // While set, the velocity pass applies the fx carrier
  // (binding 18) in the twin's fixed order at the tail.
  // The total grows to 784 bytes.
  ruleVelFxEnabled : f32,
  ruleVelFxPad0 : f32,
  ruleVelFxPad1 : f32,
  ruleVelFxPad2 : f32,
  // Density repulsion (XP §2-08): the operator's enable
  // and resolved plan, indices 196-202 appended at the
  // tail like every earlier addition (203 is the
  // alignment pad, left 0). The total grows to 816
  // bytes. While the enable is set, the velocity pass
  // applies the twin block below (the density
  // definition's sample set over posIn).
  densityRepelEnabled : f32,
  densityRepelStrength : f32,
  densityRepelRadius : f32,
  densityRepelStride : f32,
  densityRepelSamples : f32,
  densityRepelSampleScale : f32,
  densityRepelRestDensity : f32,
  densityRepelPad0 : f32,
  // SDF stick (U1-7): index 204, appended at the tail like
  // every earlier addition (205-207 are the alignment pads,
  // left 0). The total grows to 832 bytes. While the enable
  // is set, the velocity pass zeroes a held particle's
  // velocity at its tail (the stick state texture at
  // binding 20, written by the stick step below).
  stickEnabled : f32,
  stickPad0 : f32,
  stickPad1 : f32,
  stickPad2 : f32,
};

@group(0) @binding(0) var<uniform> u : Uniforms;
@group(0) @binding(1) var<storage, read>       posIn  : array<vec4f>;
@group(0) @binding(2) var<storage, read>       velIn  : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> velOut : array<vec4f>;
@group(0) @binding(4) var<storage, read>       morphIn : array<vec4f>;
@group(0) @binding(5) var<storage, read>       morphNormalIn : array<vec4f>;
@group(0) @binding(6) var<storage, read>       initPosIn : array<vec4f>;
@group(0) @binding(7) var<storage, read>       particleLifeIn : array<f32, 36>;
// Fluid field (Phase 25): the resident 64x64 grid (ping-pong
// storage buffers written by FLUID_WGSL) sampled by the coupling
// block in main. The grid lives in buffers, not GPU textures, so
// the WebGL field's LinearFilter + RepeatWrapping sampling is
// reproduced by hand (fluidSample below) on every device —
// float textures are neither filterable nor writable everywhere.
// fu mirrors the FLUID_WGSL uniform block layout.
struct FluidUniforms {
  delta        : f32,
  diffuse      : f32,
  decay        : f32,
  strength     : f32,
  time         : f32,
  extForce     : f32,
  influence    : f32,
  scale        : f32,
  enabled      : f32,
};
@group(0) @binding(8) var<storage, read>       fluidIn : array<vec4f>;
@group(0) @binding(9) var<uniform>             fu : FluidUniforms;

// FLIP 3D coupling (Phase 26): the previous solver step's
// projected grid velocity and pre-projection base, published
// into dedicated textures at the end of each stepped frame
// (the WebGL coupling reads the same pair one step behind).
// The WebGL pass's flip3dSample is reproduced as a manual
// trilinear over the atlas texel coordinates (tile = z slice,
// ClampToEdge per cell) with textureLoad fetches.
struct Flip3dUniforms {
  couple     : f32,
  blend      : f32,
  transfer   : f32,
  velScale   : f32,
  halfExtent : f32,
  gridN      : f32,
  atlasW     : f32,
  tilesX     : f32,
};
// The couple pair rides in sampled textures, NOT storage
// buffers: the velocity stage already binds 8 storage buffers
// (the default maxStorageBuffersPerShaderStage) and two more
// would invalidate the pipeline on spec-limit devices — the
// Phase 26 gate's first round proved exactly that. textureLoad
// needs no sampler and no filtering, so the manual trilinear
// below is unchanged; the step publishes the pair with
// copyBufferToTexture after the velocity pass.
@group(0) @binding(10) var flipVelTex : texture_2d<f32>;
@group(0) @binding(11) var flipBaseTex : texture_2d<f32>;
@group(0) @binding(12) var<uniform>            f3u : Flip3dUniforms;

// Named-attribute bake (Phase 28, 9-5): the same RGBA float
// data the WebGL passes read as uAttrTex, mirrored into a
// WebGPU texture by updateWebGPUAttrData. A texture, not a
// storage buffer, for the same reason as the FLIP couple
// above: the velocity stage's 8 storage buffers are all bound.
// Only the steering state mode loads it in this pass (the
// force-drive / group consumers still route to WebGL under
// their own capability declarations).
@group(0) @binding(13) var attrTex : texture_2d<f32>;

// Live rule aggregate (Grammar 2.0 stage 1, WGSL slice): the
// WGSL REP's latest output (.r mask / .g state / .b condition
// bits / .a display), published by the step with
// copyBufferToTexture before this pass runs. A texture, not a
// storage buffer, for the same reason as the FLIP couple pair
// above: this stage's 8 storage buffers are all bound. While
// no REP exists a 1x1 placeholder is bound and
// u.liveRulesEnabled is 0, so the texture is never loaded.
@group(0) @binding(14) var liveTex : texture_2d<f32>;
// Rule velocity effects (VEL-EFFECTS-WGSL): the fx
// carrier the step publishes (texSize x 3*texSize; part A
// in the bottom third, B in the middle, C in the top —
// the GLSL carrier's layout). Read only while
// u.ruleVelFxEnabled is set, so the dummy texture bound
// otherwise is never loaded.
@group(0) @binding(18) var fxTex : texture_2d<f32>;
// WC-KI1 wiring: the particle-kind mask texture (.r = 1 for
// DEM-owned particles; see updateWebGPUDemKindData). A texture
// for the same reason as the couple pair above: this stage's 8
// storage buffers are all bound. Loaded only while the couple
// flag carries the DEM-skip value (2), so a state without kind
// data never reads it (the all-zero texture would read
// all-liquid anyway).
@group(0) @binding(19) var demKindTex : texture_2d<f32>;
// SDF stick (U1-7): the stick state texture (anchor +
// remaining hold). A 1x1 placeholder is bound while no stick
// state stands (the enable is then 0 and it is never loaded).
@group(0) @binding(20) var stickTex : texture_2d<f32>;
// The rand step's direction: the WGSL twin of the WebGL
// velocity preamble's kaloRuleRandDirection (the hash
// components mapped to [-1, 1), normalised, with the same
// (0, 1, 0) fallback) — u32 arithmetic throughout, so the
// twin's values are reproduced exactly.
fn kaloRuleRandHashWgsl(index: u32, stream: u32, component: u32) -> f32 {
  var h = index ^ stream ^ (component * 0x9E3779B1u);
  h = (h ^ (h >> 15u)) * 0x85EBCA6Bu;
  h ^= h >> 13u;
  h *= 0xC2B2AE35u;
  h ^= h >> 16u;
  return f32(h) * (1.0 / 4294967296.0);
}
fn kaloRuleRandDirectionWgsl(index: u32, stream: u32) -> vec3f {
  let d = vec3f(
    kaloRuleRandHashWgsl(index, stream, 0u) * 2.0 - 1.0,
    kaloRuleRandHashWgsl(index, stream, 1u) * 2.0 - 1.0,
    kaloRuleRandHashWgsl(index, stream, 2u) * 2.0 - 1.0);
  let l = length(d);
  if (!(l > 1e-6)) { return vec3f(0.0, 1.0, 0.0); }
  return d / l;
}

fn flipTexelXY(cellRaw: vec3f, gridN: f32, tilesX: f32) -> vec2i {
  let c = clamp(cellRaw, vec3f(0.0), vec3f(gridN - 1.0));
  let z = u32(c.z);
  let tileX = z % u32(tilesX);
  let tileY = z / u32(tilesX);
  let tx = tileX * u32(gridN) + u32(c.x);
  let ty = tileY * u32(gridN) + u32(c.y);
  return vec2i(i32(tx), i32(ty));
}
fn flipFetchVel(cell: vec3f) -> vec4f {
  return textureLoad(flipVelTex, flipTexelXY(cell, f3u.gridN, f3u.tilesX), 0);
}
fn flipFetchBase(cell: vec3f) -> vec4f {
  return textureLoad(flipBaseTex, flipTexelXY(cell, f3u.gridN, f3u.tilesX), 0);
}
fn flipTri(c000: vec4f, c100: vec4f, c010: vec4f, c110: vec4f,
           c001: vec4f, c101: vec4f, c011: vec4f, c111: vec4f, f: vec3f) -> vec4f {
  return mix(mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y),
             mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y), f.z);
}
fn flipSampleVel(p: vec3f) -> vec4f {
  let pc = clamp(p, vec3f(0.0), vec3f(f3u.gridN - 1.0));
  let b = floor(pc);
  let f = pc - b;
  return flipTri(
    flipFetchVel(b), flipFetchVel(b + vec3f(1.0, 0.0, 0.0)),
    flipFetchVel(b + vec3f(0.0, 1.0, 0.0)), flipFetchVel(b + vec3f(1.0, 1.0, 0.0)),
    flipFetchVel(b + vec3f(0.0, 0.0, 1.0)), flipFetchVel(b + vec3f(1.0, 0.0, 1.0)),
    flipFetchVel(b + vec3f(0.0, 1.0, 1.0)), flipFetchVel(b + vec3f(1.0, 1.0, 1.0)), f);
}
fn flipSampleBase(p: vec3f) -> vec4f {
  let pc = clamp(p, vec3f(0.0), vec3f(f3u.gridN - 1.0));
  let b = floor(pc);
  let f = pc - b;
  return flipTri(
    flipFetchBase(b), flipFetchBase(b + vec3f(1.0, 0.0, 0.0)),
    flipFetchBase(b + vec3f(0.0, 1.0, 0.0)), flipFetchBase(b + vec3f(1.0, 1.0, 0.0)),
    flipFetchBase(b + vec3f(0.0, 0.0, 1.0)), flipFetchBase(b + vec3f(1.0, 0.0, 1.0)),
    flipFetchBase(b + vec3f(0.0, 1.0, 1.0)), flipFetchBase(b + vec3f(1.0, 1.0, 1.0)), f);
}

fn fluidWrap64(i: i32) -> i32 { return ((i % 64) + 64) % 64; }
fn fluidTexel(x: i32, y: i32) -> vec2f {
  return fluidIn[u32(fluidWrap64(y) * 64 + fluidWrap64(x))].xy;
}
// Bilinear sample with RepeatWrapping — the twin of the WebGL
// velocity pass's texture2D(uFluidTex, uv) on a LinearFilter RT.
fn fluidSample(uv: vec2f) -> vec2f {
  let p = uv * 64.0 - 0.5;
  let base = floor(p);
  let fr = p - base;
  let x0 = i32(base.x);
  let y0 = i32(base.y);
  let c00 = fluidTexel(x0, y0);
  let c10 = fluidTexel(x0 + 1, y0);
  let c01 = fluidTexel(x0, y0 + 1);
  let c11 = fluidTexel(x0 + 1, y0 + 1);
  return mix(mix(c00, c10, fr.x), mix(c01, c11, fr.x), fr.y);
}

fn dmHash11(n: f32) -> f32 {
  var p3 = fract(vec3f(n) * vec3f(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + vec3f(33.33));
  return fract((p3.x + p3.y) * p3.z);
}

fn hash3(p: vec3f) -> vec3f {
  var q = vec3f(dot(p, vec3f(127.1, 311.7, 74.7)),
                dot(p, vec3f(269.5, 183.3, 246.1)),
                dot(p, vec3f(113.5, 271.9, 124.6)));
  return vec3f(dmHash11(q.x), dmHash11(q.y), dmHash11(q.z)) * 2.0 - 1.0;
}
fn vnoise(p: vec3f) -> f32 {
  let i = floor(p); let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(dot(hash3(i),f),
                     dot(hash3(i+vec3f(1,0,0)),f-vec3f(1,0,0)),u.x),
                 mix(dot(hash3(i+vec3f(0,1,0)),f-vec3f(0,1,0)),
                     dot(hash3(i+vec3f(1,1,0)),f-vec3f(1,1,0)),u.x),u.y),
             mix(mix(dot(hash3(i+vec3f(0,0,1)),f-vec3f(0,0,1)),
                     dot(hash3(i+vec3f(1,0,1)),f-vec3f(1,0,1)),u.x),
                 mix(dot(hash3(i+vec3f(0,1,1)),f-vec3f(0,1,1)),
                     dot(hash3(i+vec3f(1,1,1)),f-vec3f(1,1,1)),u.x),u.y),u.z);
}

// GLSL mod() is floor-based; WGSL % is trunc-based. Ported code
// that can see negative inputs goes through gmod.
fn gmod(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }

// Divergence-free curl noise (12 noise evals) — verbatim port of
// the WebGL velocity shader's curlNoise.
fn curlNoise(p: vec3f) -> vec3f {
  let e = 0.1;
  let p1 = p + vec3f(31.416, 0.0, 0.0);
  let p2 = p + vec3f(0.0, 43.982, 0.0);
  let dFz_dy = vnoise(p2 + vec3f(0,e,0)) - vnoise(p2 - vec3f(0,e,0));
  let dFy_dz = vnoise(p1 + vec3f(0,0,e)) - vnoise(p1 - vec3f(0,0,e));
  let dFx_dz = vnoise(p  + vec3f(0,0,e)) - vnoise(p  - vec3f(0,0,e));
  let dFz_dx = vnoise(p2 + vec3f(e,0,0)) - vnoise(p2 - vec3f(e,0,0));
  let dFy_dx = vnoise(p1 + vec3f(e,0,0)) - vnoise(p1 - vec3f(e,0,0));
  let dFx_dy = vnoise(p  + vec3f(0,e,0)) - vnoise(p  - vec3f(0,e,0));
  return vec3f(dFz_dy - dFy_dz, dFx_dz - dFz_dx, dFy_dx - dFx_dy) / (2.0 * e);
}

fn symmetricCurl(p: vec3f, tOff: vec3f, symmetry: i32) -> vec3f {
  if (symmetry == 1) { // mirrorX
    let sx = select(1.0, -1.0, p.x < 0.0);
    let c = curlNoise(vec3f(abs(p.x), p.y, p.z) + tOff);
    return vec3f(c.x * sx, c.y, c.z);
  }
  if (symmetry == 4) { // octahedral
    let s = vec3f(select(1.0, -1.0, p.x < 0.0), select(1.0, -1.0, p.y < 0.0), select(1.0, -1.0, p.z < 0.0));
    let c = curlNoise(abs(p) + tOff);
    return c * s;
  }
  // radial4 / radial6
  let k = select(6.0, 4.0, symmetry == 2);
  let sector = 6.28318530718 / k;
  let r = length(p.xz);
  let theta = atan2(p.z, p.x);
  let normTheta = gmod(theta, sector);
  let folded = select(normTheta, sector - normTheta, normTheta > sector * 0.5);
  let fp = vec3f(r * cos(folded), p.y, r * sin(folded));
  let c = curlNoise(fp + tOff);
  let rot = theta - folded;
  let rc = cos(rot);
  let rs = sin(rot);
  return vec3f(c.x * rc - c.z * rs, c.y, c.x * rs + c.z * rc);
}

fn curlSampleAt(p: vec3f, tOff: vec3f, symmetry: i32) -> vec3f {
  return select(curlNoise(p + tOff), symmetricCurl(p, tOff, symmetry), symmetry != 0);
}

fn curlField(p: vec3f, tOff: vec3f) -> vec3f {
  var c = curlSampleAt(p, tOff, u.curlSymmetry);
  if (u.curlOctaves >= 2) { c += 0.45 * curlSampleAt(p * 2.13, tOff + vec3f(17.1, -9.4, 5.7), u.curlSymmetry); }
  if (u.curlOctaves >= 3) { c += 0.22 * curlSampleAt(p * 4.27, tOff + vec3f(-11.3, 21.8, -14.2), u.curlSymmetry); }
  if (u.curlMode == 1) { // ridged
    c = sign(c) * (vec3f(1.25) - exp(-abs(c) * 0.9)) * 2.1;
  } else if (u.curlMode == 2) { // vortex
    c += vec3f(-p.z, 0.0, p.x) * 0.49;
  }
  return c;
}

// Gyroid SDF (B3) — identical formulation to the WebGL shaders.
fn gyroidField(p: vec3f, sc: vec3f, size: f32) -> f32 {
  let q = (p - sc) * (3.14159265 / max(size, 1.0));
  return sin(q.x) * cos(q.y) + sin(q.y) * cos(q.z) + sin(q.z) * cos(q.x);
}
// SDF collider queries for the avoidance twins (Round 84
// gap 2): formula-identical to the GLSL abSdfDistance /
// abSdfNormal in the WebGL velocity helpers — per-shape
// distance, normal by central differences (eps 0.5) with a
// +Y fallback for a degenerate gradient. Scope note (spec
// M8): like the GLSL originals these cover the single SDF
// primitive (sphere / box / torus / capsule / gyroid) only;
// the mesh SDF is a separate query and is NOT part of the
// avoidance terms on either route.
fn kaloSdfDistance(p: vec3f) -> f32 {
  let sc = vec3f(u.sdfX, u.sdfY, u.sdfZ);
  let d = p - sc;
  if (u.sdfShape == 0) {
    return length(d) - u.sdfSize;
  } else if (u.sdfShape == 1) {
    let q = abs(d) - vec3f(u.sdfSize);
    return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
  } else if (u.sdfShape == 2) {
    let ringD = length(d.xz) - u.sdfSize;
    return length(vec2f(ringD, d.y)) - u.sdfSize * 0.35;
  } else if (u.sdfShape == 4) {
    return gyroidField(p, sc, u.sdfSize) * u.sdfSize * 0.227;
  }
  let yc = clamp(d.y, -u.sdfSize, u.sdfSize);
  return length(vec3f(d.x, d.y - yc, d.z)) - u.sdfSize * 0.4;
}
fn kaloSdfNormal(p: vec3f) -> vec3f {
  let e = 0.5;
  let g = vec3f(
    kaloSdfDistance(p + vec3f(e, 0.0, 0.0)) - kaloSdfDistance(p - vec3f(e, 0.0, 0.0)),
    kaloSdfDistance(p + vec3f(0.0, e, 0.0)) - kaloSdfDistance(p - vec3f(0.0, e, 0.0)),
    kaloSdfDistance(p + vec3f(0.0, 0.0, e)) - kaloSdfDistance(p - vec3f(0.0, 0.0, e)));
  let gl = length(g);
  if (gl > 0.0001) { return g / gl; }
  return vec3f(0.0, 1.0, 0.0);
}

fn gyroidNormal(p: vec3f, sc: vec3f, size: f32) -> vec3f {
  let q = (p - sc) * (3.14159265 / max(size, 1.0));
  let g = vec3f(
    cos(q.x) * cos(q.y) - sin(q.z) * sin(q.x),
    cos(q.y) * cos(q.z) - sin(q.x) * sin(q.y),
    cos(q.z) * sin(q.x) - sin(q.y) * sin(q.z)
  );
  return normalize(g + vec3f(0.0001));
}

// Pointer paint gate (B3): identical hash to the position pass
// copy below and to the WebGL shaders, so both passes agree on
// which particles are painted in a frame.
fn paintHash(uv: vec2f, tick: f32) -> f32 {
  return dmHash11(dot(uv * 913.7 + vec2f(tick * 17.31, tick * 7.77), vec2f(127.1, 311.7)));
}

// Particle Life species: fixed per particle from the texel index.
fn plHash(n: f32) -> f32 {
  return dmHash11(n * 3.71 + 17.17);
}
fn plSpecies(idx: u32, speciesCount: i32) -> i32 {
  let h = plHash(f32(idx) + 17.17);
  return i32(min(floor(h * f32(speciesCount)), f32(speciesCount - 1)));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  let texSizeU = u.texSize;
  if (idx >= texSizeU * texSizeU) { return; }
  let texSizeF = f32(texSizeU);
  let vUv = (vec2f(f32(idx % texSizeU), f32(idx / texSizeU)) + 0.5) / texSizeF;
  var pos = posIn[idx].xyz;
  var vel = velIn[idx].xyz;
  var phaseState = velIn[idx].w;

  // Particle rules (G10 stage 3): the baked permit mask in the
  // attribute texture's slot 3 (.a) — the same data the WebGL
  // velocity pass reads. Permits default to 1 (no rule effect);
  // with rules enabled, each of the five gated forces below
  // multiplies its contribution by its permit bit, mirroring
  // the GLSL grp* multipliers. The mask is an exact small
  // integer in a float texel, so +0.5 then u32() recovers it
  // (the DEM generation counter at the tail of this file reads
  // a packed integer back the same way).
  var rulePermitGravity = 1.0;
  var rulePermitTurbulence = 1.0;
  var rulePermitCurl = 1.0;
  var rulePermitWind = 1.0;
  var rulePermitMorph = 1.0;
  if (u.particleRulesEnabled > 0.5) {
    let ruleMask = u32(textureLoad(attrTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0).a + 0.5);
    rulePermitGravity = select(0.0, 1.0, (ruleMask & 1u) != 0u);
    rulePermitTurbulence = select(0.0, 1.0, (ruleMask & 2u) != 0u);
    rulePermitCurl = select(0.0, 1.0, (ruleMask & 4u) != 0u);
    rulePermitWind = select(0.0, 1.0, (ruleMask & 8u) != 0u);
    rulePermitMorph = select(0.0, 1.0, (ruleMask & 16u) != 0u);
  }

  // Live particle rules (Grammar 2.0 stage 1, WGSL slice):
  // the REP aggregate's .r, composed with the baked permits
  // by AND — the twin of the WebGL velocity pass's live
  // segment (grp* *= live bit), so a live rule can only
  // restrict further. The extension gates (bits 8-11: drag /
  // vortex / attractor / well) are locals of their own, like
  // the GLSL segment's grpDrag / grpVortex / grpAttractor /
  // grpWell: they start at 1 and only the live mask gates
  // them (the baked grammar has no extension bits).
  var livePermitDrag = 1.0;
  var livePermitVortex = 1.0;
  var livePermitAttractor = 1.0;
  var livePermitWell = 1.0;
  var livePermitMeander = 1.0;
  if (u.liveRulesEnabled > 0.5) {
    let liveMask = u32(textureLoad(liveTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0).r + 0.5);
    rulePermitGravity = select(0.0, rulePermitGravity, (liveMask & 1u) != 0u);
    rulePermitTurbulence = select(0.0, rulePermitTurbulence, (liveMask & 2u) != 0u);
    rulePermitCurl = select(0.0, rulePermitCurl, (liveMask & 4u) != 0u);
    rulePermitWind = select(0.0, rulePermitWind, (liveMask & 8u) != 0u);
    rulePermitMorph = select(0.0, rulePermitMorph, (liveMask & 16u) != 0u);
    livePermitDrag = select(0.0, 1.0, (liveMask & 256u) != 0u);
    livePermitVortex = select(0.0, 1.0, (liveMask & 512u) != 0u);
    livePermitAttractor = select(0.0, 1.0, (liveMask & 1024u) != 0u);
    livePermitWell = select(0.0, 1.0, (liveMask & 2048u) != 0u);
    // Meander gate (Grammar 2.0 stage 2, B7): mask bit 14,
    // the twin of the GLSL segment's grpMeander.
    livePermitMeander = select(0.0, 1.0, (liveMask & 16384u) != 0u);
  }

  vel.y -= u.gravity * u.delta * 9.8 * rulePermitGravity;

  if (u.turbulence > 0.001) {
    let t = u.time * 0.25;
    let np = pos * 0.007;
    vel += vec3f(vnoise(np+vec3f(t,0,0)),
                 vnoise(np+vec3f(0,t+13.7,0)),
                 vnoise(np+vec3f(0,0,t+27.4))) * u.turbulence * 18.0 * u.delta * rulePermitTurbulence;
  }

  // Audio blast (radial impulse from the audio analysis value).
  if (u.audioBlast > 0.001) {
    let dir = select(vec3f(0,1,0), normalize(pos), length(pos) > 0.001);
    vel += dir * u.audioBlast * 14.0 * u.delta;
  }

  // Audio swirl (Golden Showcase GS-01, candidate E): the
  // tangential twin of the blast above — the same composed
  // signal applied in the azimuthal direction about +y.
  // The sphere reflection below rewrites only the normal
  // component, so this drive survives on the containment
  // shell where the radial one is absorbed. Near the origin
  // and near the axis the tangent is undefined and the term
  // contributes nothing (the tl gate).
  if (u.audioSwirl > 0.001) {
    let tang = cross(vec3f(0.0, 1.0, 0.0), pos);
    let tl = length(tang);
    if (tl > 0.001) {
      vel += (tang / tl) * u.audioSwirl * 14.0 * u.delta;
    }
  }

  // N-Body gravity/repulsion over the same strided sample set as
  // the WebGL pass (u32(si) truncation == the texel the GLSL
  // texture fetch lands on).
  if (u.nBodyEnabled > 0.5) {
    var acc = vec3f(0.0);
    let stride = texSizeF / f32(u.nBodySamples);
    for (var i = 0; i < 64; i++) {
      if (i >= u.nBodySamples) { break; }
      let si = f32(i) * stride;
      let oPos = posIn[u32(si)].xyz;
      let diff = oPos - pos;
      let r2 = dot(diff, diff) + u.nBodySoftening * u.nBodySoftening;
      let r  = sqrt(r2);
      if (r > 0.001) {
        let dir2 = diff / r;
        if (r > u.nBodyRepulsion) {
          acc += dir2 / r2;
        } else {
          acc -= dir2 / r2 * 0.5;
        }
      }
    }
    vel += acc * u.nBodyStrength * u.delta * 500.0;
  }

  // Curl noise: mode 'curl' with 1 octave keeps the exact legacy
  // sampling expression; symmetry / octave / flavour variants
  // route through curlField, exactly as in the WebGL shader.
  if (u.curlEnabled > 0.5) {
    var curl: vec3f;
    if (u.curlMode == 0 && u.curlOctaves <= 1) {
      if (u.curlSymmetry == 0) {
        curl = curlNoise(pos * u.curlScale + vec3f(u.time * 0.15));
      } else {
        curl = symmetricCurl(pos * u.curlScale, vec3f(u.time * 0.15), u.curlSymmetry);
      }
    } else {
      curl = curlField(pos * u.curlScale, vec3f(u.time * 0.15));
    }
    vel += curl * u.curlStrength * 20.0 * u.delta * rulePermitCurl;
  }

  // Boids over the strided sample set.
  if (u.boidsEnabled > 0.5) {
    var sepForce = vec3f(0.0);
    var aliForce = vec3f(0.0);
    var cohPos   = vec3f(0.0);
    var cohCount = 0;
    let stride = texSizeF / f32(u.nBodySamples);
    for (var i = 0; i < 64; i++) {
      if (i >= u.nBodySamples) { break; }
      let si = f32(i) * stride;
      let sIdx = u32(si);
      let sUv = (vec2f(f32(sIdx % texSizeU), f32(sIdx / texSizeU)) + 0.5) / texSizeF;
      if (length(sUv - vUv) < 1.5 / texSizeF) { continue; }
      let oPos = posIn[sIdx].xyz;
      let oVel = velIn[sIdx].xyz;
      let d = distance(pos, oPos);
      if (d < u.boidsRadius * 0.3 && d > 0.001) { sepForce -= normalize(oPos - pos) / max(d, 0.5); }
      if (d < u.boidsRadius) { aliForce += oVel; cohPos += oPos; cohCount++; }
    }
    if (cohCount > 0) {
      let inv = 1.0 / f32(cohCount);
      vel += normalize(sepForce + vec3f(0.0001)) * u.boidsSeparation * u.delta * 150.0;
      vel += normalize(aliForce * inv - vel + vec3f(0.0001)) * u.boidsAlignment * u.delta * 60.0;
      vel += normalize(cohPos * inv - pos + vec3f(0.0001)) * u.boidsCohesion * u.delta * 60.0;
    }
  }

  // Density repulsion (XP §2-08): the WGSL twin of the
  // GLSL 'density-repel' chunk, operation for operation
  // (TS twin: densityRepelVector in lib/gpgpuDensity.ts).
  // The estimate is the density definition's sample set
  // over the whole pool with the SPH kernel; the push is
  // the kernel-weighted away-direction, scaled by the
  // particle's own normalised density.
  if (u.densityRepelEnabled > 0.5) {
    let drH = max(u.densityRepelRadius, 0.001);
    let drH2 = drH * drH;
    var drDensity = 0.0;
    var drAcc = vec3f(0.0);
    for (var k = 0; k < 256; k++) {
      if (f32(k) >= u.densityRepelSamples) { break; }
      let sj = floor(f32(k) * u.densityRepelStride);
      let sIdx = u32(sj);
      let sUv = (vec2f(f32(sIdx % texSizeU), f32(sIdx / texSizeU)) + 0.5) / texSizeF;
      if (length(sUv - vUv) < 1.5 / texSizeF) { continue; }
      let oPos = posIn[sIdx].xyz;
      let r = pos - oPos;
      let r2 = dot(r, r);
      if (r2 < drH2 && r2 > drH2 * 0.001) {
        let d = sqrt(r2);
        let q = d / drH;
        let w = max(0.0, 1.0 - q * q);
        drDensity += w;
        drAcc += w * (r / d);
      }
    }
    drDensity *= u.densityRepelSampleScale;
    let drDen = clamp(drDensity / max(u.densityRepelRestDensity, 0.0001), 0.0, 1.0);
    let drLen = length(drAcc);
    if (drDen > 0.0 && drLen > 0.0) {
      vel += (drAcc / drLen) * drDen * u.densityRepelStrength * u.delta * 60.0;
    }
  }

  // General steering avoidance (Round 84 gap 2, M1): the
  // WGSL twin of the GLSL Phase 15 chunk, formula for formula
  // (range 0 falls back to 1.5 * the SDF size; quadratic
  // proximity weight; * delta * 45). While the crowd state
  // machine is on, the standalone term stands down — the
  // machine owns avoidance in its AVOID state, exactly as
  // the GLSL crowd variant omits the 'steer-avoid' chunk.
  if (u.steerAvoid > 0.0 && u.sdfEnabled > 0.5 && u.crowdEnabled < 0.5) {
    let sRange = select(max(u.sdfSize * 1.5, 1.0), u.steerAvoidRange, u.steerAvoidRange > 0.0);
    let sSd = kaloSdfDistance(pos);
    if (sSd < sRange) {
      let sw = clamp(1.0 - sSd / sRange, 0.0, 1.0);
      vel += kaloSdfNormal(pos) * (u.steerAvoid * sw * sw) * u.delta * 45.0;
    }
  }

  // Crowd steering (Phase 20 stage 2): the WGSL twin of
  // lib/steering.ts, formula for formula with the GLSL chunk
  // (desired = normalize(target - pos) * maxSpeed, arrive ramps
  // inside the slowing radius, steer = desired - vel clamped
  // to maxForce when > 0; application * strength * delta * 60).
  // Mode 3 (state) reads the attribute slot from the mirrored
  // bake at binding 13 (Phase 28, 9-5), exactly as the GLSL
  // chunk reads the head's attrData fetch: state 0 seeks the
  // target, state 1 arrives at the second target. With no
  // bake the texture is all zeros, which reads as state 0 —
  // the same result the WebGL pass gets from attrData = 0
  // while uAttrEnabled is off (a threshold of 0 flips both
  // routes to state 1 identically).
  if (u.steerEnabled > 0.5) {
    var sTarget = vec3f(u.steerTargetX, u.steerTargetY, u.steerTargetZ);
    var sMode = u.steerMode;
    if (sMode == 3) {
      let attrData = textureLoad(attrTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0);
      var slotValue = attrData.r;
      if (u.steerStateSlot == 1) { slotValue = attrData.g; }
      else if (u.steerStateSlot == 2) { slotValue = attrData.b; }
      else if (u.steerStateSlot >= 3) { slotValue = attrData.a; }
      let isState1 = slotValue >= u.steerStateThreshold;
      sTarget = select(vec3f(u.steerTargetX, u.steerTargetY, u.steerTargetZ), vec3f(u.steerTarget1X, u.steerTarget1Y, u.steerTarget1Z), isState1);
      sMode = select(0, 1, isState1);
    }
    var sApply = true;
    var cLatForce = vec3f(0.0);
    if (sMode == 2) {
      // Lane grammar (Round 84 gap 2): the lane comes from
      // the state slot's baked value, as in the GLSL crowd
      // chunk; the lane look-ahead scales before the walk.
      var cLane = 0;
      var cLaneCenter = 0.0;
      var cLookAhead = u.steerPathLookAhead;
      if (u.crowdEnabled > 0.5) {
        let attrData = textureLoad(attrTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0);
        var laneSlot = attrData.r;
        if (u.steerStateSlot == 1) { laneSlot = attrData.g; }
        else if (u.steerStateSlot == 2) { laneSlot = attrData.b; }
        else if (u.steerStateSlot >= 3) { laneSlot = attrData.a; }
        cLane = i32(min(floor(clamp(laneSlot, 0.0, 1.0) * f32(u.crowdLaneCount)), f32(u.crowdLaneCount) - 1.0));
        cLaneCenter = u.crowdLaneOffset + (f32(cLane) - f32(u.crowdLaneCount - 1) / 2.0) * (u.crowdLaneWidth * 2.0);
        cLookAhead = u.steerPathLookAhead * (1.0 + 0.25 * f32(cLane)) * u.crowdLaneLookAheadScale;
      }
      if (u.steerPathCount <= 0) {
        sApply = false;
      } else if (u.steerPathCount == 1) {
        sTarget = u.steerPath[0];
      } else {
        var bestDistSq = 1e30;
        var bestArc = 0.0;
        var arcBefore = 0.0;
        var bestProj = pos;
        var bestTangent = vec3f(1.0, 0.0, 0.0);
        for (var i = 0; i < 7; i++) {
          if (i >= u.steerPathCount - 1) { break; }
          let pa = u.steerPath[i];
          let pb = u.steerPath[i + 1];
          let ab = pb - pa;
          let segLen = length(ab);
          let lenSq = dot(ab, ab);
          var pt = 0.0;
          if (lenSq > 0.0) { pt = clamp(dot(pos - pa, ab) / lenSq, 0.0, 1.0); }
          let pq = pa + ab * pt;
          let pdq = pos - pq;
          let distSq = dot(pdq, pdq);
          if (distSq < bestDistSq) { bestDistSq = distSq; bestArc = arcBefore + segLen * pt; bestProj = pq; bestTangent = ab; }
          arcBefore += segLen;
        }
        let targetArc = clamp(bestArc + max(cLookAhead, 0.0), 0.0, arcBefore);
        var walkArc = 0.0;
        for (var j = 0; j < 7; j++) {
          if (j >= u.steerPathCount - 1) { break; }
          let pa = u.steerPath[j];
          let pb = u.steerPath[j + 1];
          let segLen = length(pb - pa);
          if (targetArc <= walkArc + segLen || j == u.steerPathCount - 2) {
            var wt = 0.0;
            if (segLen > 0.0) { wt = clamp((targetArc - walkArc) / segLen, 0.0, 1.0); }
            sTarget = pa + (pb - pa) * wt;
            break;
          }
          walkArc += segLen;
        }
        if (u.crowdEnabled > 0.5) {
          // Lateral (crowdLateralDir + the corridor law),
          // formula for formula with the GLSL crowd chunk.
          var cLat = vec3f(bestTangent.z, 0.0, -bestTangent.x);
          var cLatLen = length(cLat);
          if (cLatLen < 1e-4) {
            cLat = vec3f(-bestTangent.y, bestTangent.x, 0.0);
            cLatLen = length(cLat);
            if (cLatLen < 1e-4) { cLat = vec3f(1.0, 0.0, 0.0); cLatLen = 1.0; }
          }
          cLat /= cLatLen;
          sTarget += cLat * cLaneCenter;
          let cLatDev = dot(pos - bestProj, cLat) - cLaneCenter;
          if (abs(cLatDev) > u.crowdLaneWidth) {
            cLatForce = cLat * (-cLatDev * u.crowdLaneLateralGain);
          }
        }
        if (u.steerPathRadius > 0.0 && sqrt(bestDistSq) <= u.steerPathRadius) { sApply = false; }
      }
    }
    // The state machine (Round 84 gap 2, crowdStateFor,
    // formula for formula with the GLSL crowd chunk). While
    // the crowd is off, cState stays at MOVE and the
    // application below is the Phase 20 one verbatim.
    var cState = 1;
    var cSd = 0.0;
    var cNormal = vec3f(0.0, 1.0, 0.0);
    var cRin = 1.0;
    if (u.crowdEnabled > 0.5) {
      var cVn = 0.0;
      if (u.sdfEnabled > 0.5) {
        cSd = kaloSdfDistance(pos);
        cNormal = kaloSdfNormal(pos);
        cVn = dot(vel, cNormal);
      }
      cRin = select(max(u.sdfSize * 1.5, 1.0), u.crowdAvoidRange, u.crowdAvoidRange > 0.0);
      let cRout = cRin * (1.0 + u.crowdAvoidHysteresis);
      let cSpd = length(vel);
      let cIdleR = select(u.steerSlowingRadius, u.crowdIdleRadius, u.crowdIdleRadius > 0.0);
      let cToT = sTarget - pos;
      let cDist = length(cToT);
      var cToward = 0.0;
      if (cDist > 0.0) { cToward = dot(vel, cToT / cDist); }
      if (u.sdfEnabled > 0.5 && (cSd < cRin || (cSd < cRout && cVn > 0.0))) {
        cState = 2;
      } else if (cDist < cIdleR && (cSpd < u.crowdIdleSpeed || (cSpd < u.crowdIdleSpeedOut && cToward <= 0.0))) {
        cState = 0;
      }
    }
    if (u.crowdEnabled > 0.5 && cState == 2) {
      // AVOID: the avoid law only; the seek gain is 0.
      let cSw = clamp(1.0 - cSd / cRin, 0.0, 1.0);
      vel += cNormal * (u.crowdAvoidStrength * cSw * cSw) * u.delta * 45.0;
    } else if (u.crowdEnabled > 0.5 && cState == 0) {
      // IDLE: no propulsion; damp toward rest.
      vel *= pow(clamp(u.crowdIdleDamping, 0.0, 1.0), u.delta * 60.0);
    } else if (sApply) {
      let toTarget = sTarget - pos;
      let sDist = length(toTarget);
      var effSpeed = u.steerMaxSpeed;
      if (sMode == 1 && u.steerSlowingRadius > 0.0 && sDist < u.steerSlowingRadius) {
        effSpeed = u.steerMaxSpeed * sDist / u.steerSlowingRadius;
      }
      var desired = vec3f(0.0);
      if (sDist > 0.0) { desired = (toTarget / sDist) * effSpeed; }
      var steerForce = desired - vel + cLatForce;
      if (u.steerMaxForce > 0.0) {
        let fLen = length(steerForce);
        if (fLen > u.steerMaxForce) { steerForce *= u.steerMaxForce / fLen; }
      }
      vel += steerForce * u.steerStrength * u.delta * 60.0;
    }
  }

  // Kuramoto phase synchronization: the phase lives in vel.w.
  if (u.kuramotoEnabled > 0.5) {
    let omega = (hash3(vec3f(vUv * 271.0, 3.7)).x - 0.5) * u.kuramotoSpread * 2.0;
    var sumSin = 0.0;
    let kStride = texSizeF / 64.0;
    for (var i = 0; i < 64; i++) {
      let si = f32(i) * kStride;
      let sIdx = u32(si);
      let sUv = (vec2f(f32(sIdx % texSizeU), f32(sIdx / texSizeU)) + 0.5) / texSizeF;
      if (length(sUv - vUv) < 1.5 / texSizeF) { continue; }
      let oPos = posIn[sIdx].xyz;
      let wgt = clamp(1.5 - distance(pos, oPos) / max(u.kuramotoRadius, 1.0), 0.0, 1.0);
      sumSin += wgt * sin(velIn[sIdx].w - phaseState);
    }
    let dPhase = omega + u.kuramotoCoupling * (sumSin / 64.0) * 3.0;
    phaseState = gmod(phaseState + dPhase * u.delta, 6.2831853);
  }

  // Particle Life: species-matrix forces over 64 stochastic
  // neighbours; friction is applied inside this block, exactly as
  // in the WebGL shader.
  if (u.particleLifeEnabled > 0.5) {
    let selfSpecies = plSpecies(idx, u.particleLifeSpecies);
    var plForce = vec3f(0.0);
    let plStride = texSizeF / 64.0;
    let plRadius = max(u.particleLifeRadius, 1.0);
    let plBeta = 0.3;
    for (var i = 0; i < 64; i++) {
      let si = f32(i) * plStride;
      let sIdx = u32(si);
      let sUv = (vec2f(f32(sIdx % texSizeU), f32(sIdx / texSizeU)) + 0.5) / texSizeF;
      if (length(sUv - vUv) < 1.5 / texSizeF) { continue; }
      let oPos = posIn[sIdx].xyz;
      let diff = oPos - pos;
      let d = length(diff);
      if (d < plRadius && d > 0.001) {
        let dir = diff / d;
        let r = d / plRadius;
        if (r < plBeta) {
          plForce += dir * (r / plBeta - 1.0);
        } else {
          let otherSpecies = plSpecies(sIdx, u.particleLifeSpecies);
          let a = particleLifeIn[selfSpecies * 6 + otherSpecies];
          plForce += dir * a * (1.0 - abs(2.0 * r - 1.0 - plBeta) / (1.0 - plBeta));
        }
      }
    }
    vel += plForce * u.particleLifeStrength * u.delta * 45.0;
    // Meander (Phase AA1): the WGSL twin of the GLSL Particle
    // Life block's internal wander term, formula for formula
    // (own-index phase via plHash, sines of the particle's own
    // position, * delta * 30, gated by the REP meander permit
    // bit 14). It applies from this home only while the
    // standalone chunk does NOT stand — while the standalone
    // stands, the standalone block right after this Particle
    // Life block applies the term exactly once, mirroring the
    // GLSL chunk selection. Placement note: the GLSL
    // standalone applies at its force-order position (by
    // default after the block's friction); the WGSL pass has
    // no force order, so its standalone home is immediately
    // after this block — still after the friction at the end
    // of this block, like the WebGL default.
    if (u.meanderStandaloneEnabled < 0.5 && u.meanderAmount > 0.0) {
      let mPhase = plHash(f32(idx) + 17.17) * 6.2831853;
      let mScale = 0.02 * max(u.meanderScale, 0.001);
      let mTime = u.time * 0.7;
      let mVec = vec3f(
        sin(pos.y * mScale + mPhase + mTime),
        sin(pos.z * mScale + mPhase * 1.7 + mTime),
        sin(pos.x * mScale + mPhase * 2.3 + mTime));
      vel += mVec * u.meanderAmount * u.delta * 30.0 * livePermitMeander;
    }
    // Obstacle avoidance (Round 84 gap 2, M1): the WGSL twin
    // of the GLSL Phase AB block, formula for formula (range
    // = the vision range, or the interaction radius while it
    // is 0; quadratic proximity weight; * delta * 45).
    if (u.lifeAvoid > 0.0 && u.sdfEnabled > 0.5) {
      let aRange = select(plRadius, u.lifeVisionRange, u.lifeVisionRange > 0.0);
      let aSd = kaloSdfDistance(pos);
      if (aSd < aRange) {
        let aw = clamp(1.0 - aSd / aRange, 0.0, 1.0);
        vel += kaloSdfNormal(pos) * (u.lifeAvoid * aw * aw) * u.delta * 45.0;
      }
    }
    vel *= pow(clamp(u.particleLifeFriction, 0.0, 1.0), u.delta * 60.0);
  }

  // Meander standalone (Grammar 2.0 stage 2, B7): the WGSL
  // twin of the GLSL standalone 'meander' chunk — the same
  // wander law as the in-block term above, applied from here
  // while the standalone stands (enable key on + amount
  // above zero), so the wander runs with Particle Life off
  // and still applies exactly once with it on.
  if (u.meanderStandaloneEnabled > 0.5 && u.meanderAmount > 0.0) {
    let mPhase = plHash(f32(idx) + 17.17) * 6.2831853;
    let mScale = 0.02 * max(u.meanderScale, 0.001);
    let mTime = u.time * 0.7;
    let mVec = vec3f(
      sin(pos.y * mScale + mPhase + mTime),
      sin(pos.z * mScale + mPhase * 1.7 + mTime),
      sin(pos.x * mScale + mPhase * 2.3 + mTime));
    vel += mVec * u.meanderAmount * u.delta * 30.0 * livePermitMeander;
  }

  // Strange attractors (all 12 WebGL types, verbatim force laws).
  if (u.attractorEnabled > 0.5) {
    let ap = pos / max(0.1, u.attractorScale);
    var dv = vec3f(0.0);
    if (u.attractorType == 0) { // Lorenz
      dv = vec3f(10.0*(ap.y-ap.x), ap.x*(28.0-ap.z)-ap.y, ap.x*ap.y-2.667*ap.z);
    } else if (u.attractorType == 1) { // Rossler
      dv = vec3f(-(ap.y+ap.z), ap.x+0.2*ap.y, 0.2+ap.z*(ap.x-5.7));
    } else if (u.attractorType == 3) { // Halvorsen
      dv = vec3f(-1.4*ap.x - 4.0*ap.y - 4.0*ap.z - ap.y*ap.y,
                 -1.4*ap.y - 4.0*ap.z - 4.0*ap.x - ap.z*ap.z,
                 -1.4*ap.z - 4.0*ap.x - 4.0*ap.y - ap.x*ap.x);
    } else if (u.attractorType == 4) { // Chen
      dv = vec3f(35.0*(ap.y-ap.x), -7.0*ap.x - ap.x*ap.z + 28.0*ap.y, ap.x*ap.y - 3.0*ap.z);
    } else if (u.attractorType == 5) { // Lu
      dv = vec3f(36.0*(ap.y-ap.x), -ap.x*ap.z + 20.0*ap.y, ap.x*ap.y - 3.0*ap.z);
    } else if (u.attractorType == 6) { // Aizawa
      let zb = ap.z - 0.7;
      dv = vec3f(zb*ap.x - 3.5*ap.y,
                 3.5*ap.x + zb*ap.y,
                 0.6 + 0.95*ap.z - (ap.z*ap.z*ap.z)/3.0 - (ap.x*ap.x + ap.y*ap.y)*(1.0 + 0.25*ap.z) + 0.1*ap.z*ap.x*ap.x*ap.x);
    } else if (u.attractorType == 7) { // Sprott F
      dv = vec3f(ap.y + ap.z, -ap.x + 0.5*ap.y, ap.x*ap.x - ap.z);
    } else if (u.attractorType == 8) { // Rabinovich-Fabrikant
      dv = vec3f(ap.y*(ap.z - 1.0 + ap.x*ap.x) + 0.1*ap.x,
                 ap.x*(3.0*ap.z + 1.0 - ap.x*ap.x) + 0.1*ap.y,
                 -2.0*ap.z*(0.14 + ap.x*ap.y));
    } else if (u.attractorType == 9) { // De Jong map
      let mp = vec2f(sin(1.4*ap.y) - cos(-2.3*ap.x), sin(2.4*ap.x) - cos(-2.1*ap.y));
      dv = vec3f(mp - ap.xy, -0.5*ap.z);
    } else if (u.attractorType == 10) { // Ikeda map
      let r2 = dot(ap.xy, ap.xy);
      let tt = 0.4 - 6.0/(1.0 + r2);
      let ct = cos(tt); let st = sin(tt);
      let mp = vec2f(1.0, 0.0) + 0.918 * vec2f(ap.x*ct - ap.y*st, ap.x*st + ap.y*ct);
      dv = vec3f(mp - ap.xy, -0.5*ap.z);
    } else if (u.attractorType == 11) { // Chua
      let fx = -0.714*ap.x - 0.2145*(abs(ap.x + 1.0) - abs(ap.x - 1.0));
      dv = vec3f(15.6*(ap.y - ap.x - fx), ap.x - ap.y + ap.z, -28.0*ap.y);
    } else { // Thomas (2)
      dv = vec3f(sin(ap.y)-0.208*ap.x, sin(ap.z)-0.208*ap.y, sin(ap.x)-0.208*ap.z);
    }
    vel += normalize(dv + vec3f(0.0001)) * u.attractorStrength * u.delta * 40.0 * livePermitAttractor;
  }

  // Strange attractor unit 2 (Phase 27, 9-6 stage 1):
  // the same 12 laws, driven by the attractor2* fields.
  if (u.attractor2Enabled > 0.5) {
    let ap = pos / max(0.1, u.attractor2Scale);
    var dv = vec3f(0.0);
    if (u.attractor2Type == 0) { // Lorenz
      dv = vec3f(10.0*(ap.y-ap.x), ap.x*(28.0-ap.z)-ap.y, ap.x*ap.y-2.667*ap.z);
    } else if (u.attractor2Type == 1) { // Rossler
      dv = vec3f(-(ap.y+ap.z), ap.x+0.2*ap.y, 0.2+ap.z*(ap.x-5.7));
    } else if (u.attractor2Type == 3) { // Halvorsen
      dv = vec3f(-1.4*ap.x - 4.0*ap.y - 4.0*ap.z - ap.y*ap.y,
                 -1.4*ap.y - 4.0*ap.z - 4.0*ap.x - ap.z*ap.z,
                 -1.4*ap.z - 4.0*ap.x - 4.0*ap.y - ap.x*ap.x);
    } else if (u.attractor2Type == 4) { // Chen
      dv = vec3f(35.0*(ap.y-ap.x), -7.0*ap.x - ap.x*ap.z + 28.0*ap.y, ap.x*ap.y - 3.0*ap.z);
    } else if (u.attractor2Type == 5) { // Lu
      dv = vec3f(36.0*(ap.y-ap.x), -ap.x*ap.z + 20.0*ap.y, ap.x*ap.y - 3.0*ap.z);
    } else if (u.attractor2Type == 6) { // Aizawa
      let zb = ap.z - 0.7;
      dv = vec3f(zb*ap.x - 3.5*ap.y,
                 3.5*ap.x + zb*ap.y,
                 0.6 + 0.95*ap.z - (ap.z*ap.z*ap.z)/3.0 - (ap.x*ap.x + ap.y*ap.y)*(1.0 + 0.25*ap.z) + 0.1*ap.z*ap.x*ap.x*ap.x);
    } else if (u.attractor2Type == 7) { // Sprott F
      dv = vec3f(ap.y + ap.z, -ap.x + 0.5*ap.y, ap.x*ap.x - ap.z);
    } else if (u.attractor2Type == 8) { // Rabinovich-Fabrikant
      dv = vec3f(ap.y*(ap.z - 1.0 + ap.x*ap.x) + 0.1*ap.x,
                 ap.x*(3.0*ap.z + 1.0 - ap.x*ap.x) + 0.1*ap.y,
                 -2.0*ap.z*(0.14 + ap.x*ap.y));
    } else if (u.attractor2Type == 9) { // De Jong map
      let mp = vec2f(sin(1.4*ap.y) - cos(-2.3*ap.x), sin(2.4*ap.x) - cos(-2.1*ap.y));
      dv = vec3f(mp - ap.xy, -0.5*ap.z);
    } else if (u.attractor2Type == 10) { // Ikeda map
      let r2 = dot(ap.xy, ap.xy);
      let tt = 0.4 - 6.0/(1.0 + r2);
      let ct = cos(tt); let st = sin(tt);
      let mp = vec2f(1.0, 0.0) + 0.918 * vec2f(ap.x*ct - ap.y*st, ap.x*st + ap.y*ct);
      dv = vec3f(mp - ap.xy, -0.5*ap.z);
    } else if (u.attractor2Type == 11) { // Chua
      let fx = -0.714*ap.x - 0.2145*(abs(ap.x + 1.0) - abs(ap.x - 1.0));
      dv = vec3f(15.6*(ap.y - ap.x - fx), ap.x - ap.y + ap.z, -28.0*ap.y);
    } else { // Thomas (2)
      dv = vec3f(sin(ap.y)-0.208*ap.x, sin(ap.z)-0.208*ap.y, sin(ap.x)-0.208*ap.z);
    }
    vel += normalize(dv + vec3f(0.0001)) * u.attractor2Strength * u.delta * 40.0 * livePermitAttractor;
  }

  // Strange attractor unit 3 (Phase 29, 9-6 stage 2):
  // the same 12 laws, driven by the attractor3* fields.
  if (u.attractor3Enabled > 0.5) {
    let ap = pos / max(0.1, u.attractor3Scale);
    var dv = vec3f(0.0);
    if (u.attractor3Type == 0) { // Lorenz
      dv = vec3f(10.0*(ap.y-ap.x), ap.x*(28.0-ap.z)-ap.y, ap.x*ap.y-2.667*ap.z);
    } else if (u.attractor3Type == 1) { // Rossler
      dv = vec3f(-(ap.y+ap.z), ap.x+0.2*ap.y, 0.2+ap.z*(ap.x-5.7));
    } else if (u.attractor3Type == 3) { // Halvorsen
      dv = vec3f(-1.4*ap.x - 4.0*ap.y - 4.0*ap.z - ap.y*ap.y,
                 -1.4*ap.y - 4.0*ap.z - 4.0*ap.x - ap.z*ap.z,
                 -1.4*ap.z - 4.0*ap.x - 4.0*ap.y - ap.x*ap.x);
    } else if (u.attractor3Type == 4) { // Chen
      dv = vec3f(35.0*(ap.y-ap.x), -7.0*ap.x - ap.x*ap.z + 28.0*ap.y, ap.x*ap.y - 3.0*ap.z);
    } else if (u.attractor3Type == 5) { // Lu
      dv = vec3f(36.0*(ap.y-ap.x), -ap.x*ap.z + 20.0*ap.y, ap.x*ap.y - 3.0*ap.z);
    } else if (u.attractor3Type == 6) { // Aizawa
      let zb = ap.z - 0.7;
      dv = vec3f(zb*ap.x - 3.5*ap.y,
                 3.5*ap.x + zb*ap.y,
                 0.6 + 0.95*ap.z - (ap.z*ap.z*ap.z)/3.0 - (ap.x*ap.x + ap.y*ap.y)*(1.0 + 0.25*ap.z) + 0.1*ap.z*ap.x*ap.x*ap.x);
    } else if (u.attractor3Type == 7) { // Sprott F
      dv = vec3f(ap.y + ap.z, -ap.x + 0.5*ap.y, ap.x*ap.x - ap.z);
    } else if (u.attractor3Type == 8) { // Rabinovich-Fabrikant
      dv = vec3f(ap.y*(ap.z - 1.0 + ap.x*ap.x) + 0.1*ap.x,
                 ap.x*(3.0*ap.z + 1.0 - ap.x*ap.x) + 0.1*ap.y,
                 -2.0*ap.z*(0.14 + ap.x*ap.y));
    } else if (u.attractor3Type == 9) { // De Jong map
      let mp = vec2f(sin(1.4*ap.y) - cos(-2.3*ap.x), sin(2.4*ap.x) - cos(-2.1*ap.y));
      dv = vec3f(mp - ap.xy, -0.5*ap.z);
    } else if (u.attractor3Type == 10) { // Ikeda map
      let r2 = dot(ap.xy, ap.xy);
      let tt = 0.4 - 6.0/(1.0 + r2);
      let ct = cos(tt); let st = sin(tt);
      let mp = vec2f(1.0, 0.0) + 0.918 * vec2f(ap.x*ct - ap.y*st, ap.x*st + ap.y*ct);
      dv = vec3f(mp - ap.xy, -0.5*ap.z);
    } else if (u.attractor3Type == 11) { // Chua
      let fx = -0.714*ap.x - 0.2145*(abs(ap.x + 1.0) - abs(ap.x - 1.0));
      dv = vec3f(15.6*(ap.y - ap.x - fx), ap.x - ap.y + ap.z, -28.0*ap.y);
    } else { // Thomas (2)
      dv = vec3f(sin(ap.y)-0.208*ap.x, sin(ap.z)-0.208*ap.y, sin(ap.x)-0.208*ap.z);
    }
    vel += normalize(dv + vec3f(0.0001)) * u.attractor3Strength * u.delta * 40.0 * livePermitAttractor;
  }

  // Strange attractor unit 4 (Phase 29, 9-6 stage 2):
  // the same 12 laws, driven by the attractor4* fields.
  if (u.attractor4Enabled > 0.5) {
    let ap = pos / max(0.1, u.attractor4Scale);
    var dv = vec3f(0.0);
    if (u.attractor4Type == 0) { // Lorenz
      dv = vec3f(10.0*(ap.y-ap.x), ap.x*(28.0-ap.z)-ap.y, ap.x*ap.y-2.667*ap.z);
    } else if (u.attractor4Type == 1) { // Rossler
      dv = vec3f(-(ap.y+ap.z), ap.x+0.2*ap.y, 0.2+ap.z*(ap.x-5.7));
    } else if (u.attractor4Type == 3) { // Halvorsen
      dv = vec3f(-1.4*ap.x - 4.0*ap.y - 4.0*ap.z - ap.y*ap.y,
                 -1.4*ap.y - 4.0*ap.z - 4.0*ap.x - ap.z*ap.z,
                 -1.4*ap.z - 4.0*ap.x - 4.0*ap.y - ap.x*ap.x);
    } else if (u.attractor4Type == 4) { // Chen
      dv = vec3f(35.0*(ap.y-ap.x), -7.0*ap.x - ap.x*ap.z + 28.0*ap.y, ap.x*ap.y - 3.0*ap.z);
    } else if (u.attractor4Type == 5) { // Lu
      dv = vec3f(36.0*(ap.y-ap.x), -ap.x*ap.z + 20.0*ap.y, ap.x*ap.y - 3.0*ap.z);
    } else if (u.attractor4Type == 6) { // Aizawa
      let zb = ap.z - 0.7;
      dv = vec3f(zb*ap.x - 3.5*ap.y,
                 3.5*ap.x + zb*ap.y,
                 0.6 + 0.95*ap.z - (ap.z*ap.z*ap.z)/3.0 - (ap.x*ap.x + ap.y*ap.y)*(1.0 + 0.25*ap.z) + 0.1*ap.z*ap.x*ap.x*ap.x);
    } else if (u.attractor4Type == 7) { // Sprott F
      dv = vec3f(ap.y + ap.z, -ap.x + 0.5*ap.y, ap.x*ap.x - ap.z);
    } else if (u.attractor4Type == 8) { // Rabinovich-Fabrikant
      dv = vec3f(ap.y*(ap.z - 1.0 + ap.x*ap.x) + 0.1*ap.x,
                 ap.x*(3.0*ap.z + 1.0 - ap.x*ap.x) + 0.1*ap.y,
                 -2.0*ap.z*(0.14 + ap.x*ap.y));
    } else if (u.attractor4Type == 9) { // De Jong map
      let mp = vec2f(sin(1.4*ap.y) - cos(-2.3*ap.x), sin(2.4*ap.x) - cos(-2.1*ap.y));
      dv = vec3f(mp - ap.xy, -0.5*ap.z);
    } else if (u.attractor4Type == 10) { // Ikeda map
      let r2 = dot(ap.xy, ap.xy);
      let tt = 0.4 - 6.0/(1.0 + r2);
      let ct = cos(tt); let st = sin(tt);
      let mp = vec2f(1.0, 0.0) + 0.918 * vec2f(ap.x*ct - ap.y*st, ap.x*st + ap.y*ct);
      dv = vec3f(mp - ap.xy, -0.5*ap.z);
    } else if (u.attractor4Type == 11) { // Chua
      let fx = -0.714*ap.x - 0.2145*(abs(ap.x + 1.0) - abs(ap.x - 1.0));
      dv = vec3f(15.6*(ap.y - ap.x - fx), ap.x - ap.y + ap.z, -28.0*ap.y);
    } else { // Thomas (2)
      dv = vec3f(sin(ap.y)-0.208*ap.x, sin(ap.z)-0.208*ap.y, sin(ap.x)-0.208*ap.z);
    }
    vel += normalize(dv + vec3f(0.0001)) * u.attractor4Strength * u.delta * 40.0 * livePermitAttractor;
  }

  // Lévy flight: rare heavy-tailed impulses, tick-quantised gate.
  if (u.levyEnabled > 0.5) {
    let tick = floor(u.time * u.levyRate);
    let h = hash3(vec3f(vUv * 913.7, tick * 17.31 + 4.7));
    if (h.x > 0.96) {
      let dir = h - 0.5;
      let dl = length(dir);
      if (dl > 0.01) {
        let mag = min(pow(max(h.y, 0.002), -1.2), 60.0) * u.levyStrength * 1.5;
        vel += (dir / dl) * mag;
      }
    }
  }

  // Vortex
  if (u.vortexEnabled > 0.5) {
    let axis = normalize(vec3f(sin(u.vortexTilt), cos(u.vortexTilt), 0.0));
    let tangent = cross(axis, pos);
    let tLen = length(tangent);
    if (tLen > 0.001) { vel += (tangent / tLen) * u.vortexStrength * u.delta * 80.0 * livePermitVortex; }
  }

  // Wind (directional + vnoise gust)
  if (u.windEnabled > 0.5) {
    let gust = vec3f(
      vnoise(pos * 0.01 + vec3f(u.time * 0.3, 0.0, 0.0)),
      vnoise(pos * 0.01 + vec3f(1.7, u.time * 0.25, 0.0)),
      vnoise(pos * 0.01 + vec3f(0.0, 3.1, u.time * 0.2))
    ) * u.windGust;
    vel += (normalize(vec3f(u.windX, u.windY, u.windZ) + vec3f(0.0001)) * u.windStrength + gust) * u.delta * 30.0 * rulePermitWind;
  }

  // Gravity well(s): count 1 is the legacy single well at the
  // origin; counts 2-4 ride a slowly rotating ring.
  if (u.wellEnabled > 0.5) {
    if (u.wellCount <= 1) {
      let toCenter = -pos;
      let d = length(toCenter) + u.wellSoftening;
      vel += (toCenter / (d * d)) * u.wellStrength * u.delta * 2000.0 * livePermitWell;
      let tangent2 = cross(normalize(toCenter + vec3f(0.001, 0.0, 0.0)), vec3f(0.0, 1.0, 0.0));
      vel += tangent2 * u.wellOrbit * u.delta * 50.0 * livePermitWell;
    } else {
      for (var wi = 0; wi < 4; wi++) {
        if (wi >= u.wellCount) { break; }
        let wa = u.time * 0.35 + f32(wi) * 6.2831853 / f32(u.wellCount);
        let wellPos = vec3f(cos(wa), 0.35 * sin(wa * 1.3), sin(wa)) * u.wellSpread;
        let toWell = wellPos - pos;
        let wd = length(toWell) + u.wellSoftening;
        vel += (toWell / (wd * wd)) * u.wellStrength * u.delta * 2000.0 * livePermitWell;
        let wellTangent = cross(normalize(toWell + vec3f(0.001, 0.0, 0.0)), vec3f(0.0, 1.0, 0.0));
        vel += wellTangent * u.wellOrbit * u.delta * 50.0 * livePermitWell;
      }
    }
  }

  // Elastic spring toward the origin
  if (u.elasticEnabled > 0.5) {
    vel -= pos * u.elasticStrength * u.delta * 2.0;
  }

  // Magnetic / Lorentz
  if (u.magneticEnabled > 0.5) {
    let B = normalize(vec3f(u.magneticBX, u.magneticBY, u.magneticBZ) + vec3f(0.0001));
    vel += cross(vel, B) * u.magneticStrength * u.delta * 0.8;
  }

  // SPH over the strided sample set.
  if (u.sphEnabled > 0.5) {
    var density = 0.0;
    var pressureForce = vec3f(0.0);
    var viscForce = vec3f(0.0);
    let h2 = u.sphRadius * u.sphRadius;
    let stride = texSizeF / f32(u.nBodySamples);
    for (var i = 0; i < 64; i++) {
      if (i >= u.nBodySamples) { break; }
      let si = f32(i) * stride;
      let sIdx = u32(si);
      let sUv = (vec2f(f32(sIdx % texSizeU), f32(sIdx / texSizeU)) + 0.5) / texSizeF;
      if (length(sUv - vUv) < 1.5 / texSizeF) { continue; }
      let oPos = posIn[sIdx].xyz;
      let oVel = velIn[sIdx].xyz;
      let r = pos - oPos;
      let r2 = dot(r, r);
      if (r2 < h2 && r2 > 0.001) {
        let q = sqrt(r2) / u.sphRadius;
        let w = max(0.0, 1.0 - q * q);
        density += w;
        let pressure = u.sphPressure * max(0.0, density - u.sphRestDensity);
        pressureForce += normalize(r + vec3f(0.0001)) * pressure * w;
        viscForce += (oVel - vel) * w * u.sphViscosity;
      }
    }
    vel += (pressureForce + viscForce) * u.delta * 15.0;
  }

  // Vector fields (all 7 WebGL types, verbatim).
  if (u.vFieldEnabled > 0.5) {
    let p = pos * u.vFieldScale;
    let pr = length(p) + 0.001;
    var f = vec3f(0.0);
    if (u.vFieldType == 0) { // dipole
      let r3 = pow(pr, 3.0);
      f = vec3f(3.0*p.x*p.y, 3.0*p.y*p.y - dot(p,p), 3.0*p.y*p.z) / r3;
    } else if (u.vFieldType == 1) { // saddle
      f = vec3f(p.x, -p.y, sin(p.z * 3.14159));
    } else if (u.vFieldType == 2) { // spiral sink
      f = vec3f(-p.x - p.z, p.x - p.y, -p.z * 0.5);
    } else if (u.vFieldType == 4) { // ABC flow
      f = vec3f(1.732*sin(p.z) + cos(p.y),
                1.414*sin(p.x) + 1.732*cos(p.z),
                sin(p.y) + 1.414*cos(p.x));
    } else if (u.vFieldType == 5) { // double gyre
      let q = p.xy * 0.5 + vec2f(1.0, 0.5);
      let at = 0.1 * sin(u.time * 0.4);
      let fx = at * q.x * q.x + (1.0 - 2.0 * at) * q.x;
      let dfx = 2.0 * at * q.x + (1.0 - 2.0 * at);
      let piA = 3.14159 * 0.35;
      f = vec3f(-piA * sin(3.14159 * fx) * cos(3.14159 * q.y),
                 piA * cos(3.14159 * fx) * sin(3.14159 * q.y) * dfx,
                 0.3 * sin(p.x * 0.8 + u.time * 0.3));
    } else if (u.vFieldType == 6) { // Worley (cellular)
      let cell = floor(p);
      var f1 = 8.0; var f2 = 8.0; var nearDir = vec3f(0.0);
      // (WGSL requires a braced body for every for loop, so the
      // GLSL braceless triple nest is spelled out with braces.)
      for (var i = -1; i <= 1; i++) {
      for (var j = -1; j <= 1; j++) {
      for (var k = -1; k <= 1; k++) {
        let g = cell + vec3f(f32(i), f32(j), f32(k));
        let fp = g + hash3(g * 1.37);
        let d = fp - p;
        let dist = dot(d, d);
        if (dist < f1) { f2 = f1; f1 = dist; nearDir = d; }
        else if (dist < f2) { f2 = dist; }
      }
      }
      }
      f = nearDir * (sqrt(f2) - sqrt(f1) + 0.05);
    } else { // source-sink (3)
      f = p / (pr * pr * pr);
    }
    vel += normalize(f + vec3f(0.0001)) * u.vFieldStrength * u.delta * 30.0;
  }

  // Spring to spawn position (initial-position buffer).
  if (u.springEnabled > 0.5) {
    let spawnPos = initPosIn[idx].xyz;
    vel += (spawnPos - pos) * u.springStrength * u.delta * 3.0;
  }

  // Morph target attraction (Phase R): the same force law as the
  // WebGL velocity shader — each particle owns one baked target
  // point (morphIn, same index layout as posIn; xyz in world units,
  // w = baked replica orbit phase in radians). The cloud orbits
  // around Y by time * orbitSpeed (+ phase * gain), and the velocity
  // is relaxed toward the velocity covering the fraction mf of the
  // remaining distance this step. morphEnabled = 0 skips the block
  // entirely, leaving the legacy step untouched.
  if (u.morphEnabled > 0.5) {
    let mTexel = morphIn[idx];
    var mTarget = mTexel.xyz;
    let mAng = u.time * u.morphOrbitSpeed + mTexel.w * u.morphReplicaPhaseGain;
    let mCos = cos(mAng);
    let mSin = sin(mAng);
    mTarget = vec3f(mTarget.x * mCos - mTarget.z * mSin,
                    mTarget.y,
                    mTarget.x * mSin + mTarget.z * mCos);
    let mf = 1.0 - exp(-u.morphStrength * u.delta * 3.0);
    let vWant = (mTarget - pos) * (mf / max(u.delta * u.speed * 60.0, 0.001));
    vel += (vWant - vel) * clamp(mf + u.delta * 6.0, 0.0, 1.0) * rulePermitMorph;

    // OBJ normal initial velocity (Phase O, ported in Phase X3):
    // an emission-style kick along the particle's baked sample
    // normal (companion buffer, rotated by the same orbit angle
    // as the target). The envelope runs from the last (re)bake /
    // speed-key change (morphKickStart). The WebGL shader's second
    // trigger — full strength on the age-respawn frame — fires
    // here too since Phase 15 ported the age lifecycle to the
    // position pass: a just-wrapped age (posIn.w near the restart
    // value, tested exactly as WebGL tests it) is the signal.
    // Speed 0 skips the block.
    if (u.morphObjNormalSpeed > 0.0) {
      var mNormal = morphNormalIn[idx].xyz;
      mNormal = vec3f(mNormal.x * mCos - mNormal.z * mSin,
                      mNormal.y,
                      mNormal.x * mSin + mNormal.z * mCos);
      var kickEnv = exp(-max(u.time - u.morphKickStart, 0.0) * 4.5);
      if (u.ageEnabled > 0.5 && posIn[idx].w < u.delta * 1.5) { kickEnv = 1.0; }
      if (kickEnv > 0.003) {
        vel = mix(vel, mNormal * u.morphObjNormalSpeed, clamp(kickEnv * 0.45, 0.0, 0.45));
      }
    }
  }

  // SDF collider — velocity reflection (same shapes as WebGL).
  if (u.sdfEnabled > 0.5) {
    let sc = vec3f(u.sdfX, u.sdfY, u.sdfZ);
    var sd = 0.0; var sn = vec3f(0.0);
    if (u.sdfShape == 0) {
      sd = length(pos - sc) - u.sdfSize;
      sn = normalize(pos - sc + vec3f(0.0001));
    } else if (u.sdfShape == 1) {
      let q = abs(pos - sc) - vec3f(u.sdfSize);
      sd = length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
      let dq = pos - sc; let aq = abs(dq); let dd = aq - vec3f(u.sdfSize);
      if (max(dd.x, max(dd.y, dd.z)) > 0.0) { sn = normalize(max(dd, vec3f(0.0)) * sign(dq)); }
      else if (dd.x > dd.y && dd.x > dd.z) { sn = vec3f(sign(dq.x), 0.0, 0.0); }
      else if (dd.y > dd.z) { sn = vec3f(0.0, sign(dq.y), 0.0); }
      else { sn = vec3f(0.0, 0.0, sign(dq.z)); }
    } else if (u.sdfShape == 2) {
      let lp = pos - sc; let r2 = u.sdfSize * 0.35;
      let ringD = length(lp.xz) - u.sdfSize;
      sd = length(vec2f(ringD, lp.y)) - r2;
      let lxz = length(lp.xz) + 0.001;
      sn = normalize(vec3f(lp.x / lxz * ringD, lp.y, lp.z / lxz * ringD));
    } else if (u.sdfShape == 4) {
      sd = gyroidField(pos, sc, u.sdfSize) * u.sdfSize * 0.227;
      sn = gyroidNormal(pos, sc, u.sdfSize);
    } else {
      let yc = clamp(pos.y - sc.y, -u.sdfSize, u.sdfSize);
      let dp = vec3f(pos.x - sc.x, pos.y - sc.y - yc, pos.z - sc.z);
      sd = length(dp) - u.sdfSize * 0.4;
      sn = normalize(dp + vec3f(0.0001));
    }
    if (sd < 2.0) {
      let vn = dot(vel, sn);
      if (vn < 0.0) { vel -= sn * vn * (1.0 + u.sdfBounce); }
    }
  }

  // Mouse force (modes 0-2; mode 3 = paint, handled below).
  if (u.mouseEnabled > 0.5) {
    let mousePos = vec3f(u.mousePosX, u.mousePosY, u.mousePosZ);
    let toMouse = mousePos - pos;
    let md = length(toMouse);
    if (md < u.mouseRadius && md > 0.001) {
      var falloff = (1.0 - md / u.mouseRadius);
      falloff *= falloff;
      let dir = normalize(toMouse);
      if (u.mouseMode == 0) { // attract
        vel += dir * falloff * u.mouseStrength * u.delta * 200.0;
      } else if (u.mouseMode == 1) { // repel
        vel -= dir * falloff * u.mouseStrength * u.delta * 200.0;
      } else if (u.mouseMode == 2) { // swirl
        let swirl = cross(dir, vec3f(0.0, 1.0, 0.001));
        vel += normalize(swirl) * falloff * u.mouseStrength * u.delta * 150.0;
      }
    }
  }

  // Pointer paint (B3): gated particles receive a fresh random
  // velocity; the position pass teleports them to the brush under
  // the same gate.
  if (u.mouseEnabled > 0.5 && u.mouseMode == 3) {
    let paintTick = floor(u.time * 30.0);
    let paintGate = paintHash(vUv, paintTick);
    if (paintGate < u.mousePaintRate * 0.008) {
      let paintHashDir = hash3(vec3f(vUv * 517.3, paintTick * 3.71));
      let paintSpeedMix = fract(paintGate * 91.7 + paintTick * 0.013);
      vel = normalize(paintHashDir + vec3f(0.0001)) * (6.0 + 26.0 * paintSpeedMix) * max(u.mouseStrength, 0.05);
    }
  }

  // Floor bounce (B3): the position pass clamps penetration.
  if (u.floorEnabled > 0.5 && pos.y < u.floorY + 0.5 && vel.y < 0.0) {
    vel.y = -vel.y * u.floorBounce;
    vel.x *= 0.92;
    vel.z *= 0.92;
  }

  // Fluid field coupling (Phase 25): the legacy (non-FLIP) branch
  // of the WebGL velocity pass, verbatim — the field's y component
  // drives the particle's z. The 2D FLIP branch never reaches
  // this path ('flip' still routes to WebGL in the registry);
  // in 3D mode the WebGL pass applies this same legacy coupling
  // alongside its FLIP3D block below.
  if (fu.enabled > 0.5) {
    var fieldUv = pos.xz / (u.bounceRadius * fu.scale) * 0.5 + 0.5;
    fieldUv = clamp(fieldUv, vec2f(0.001), vec2f(0.999));
    let fieldVel = fluidSample(fieldUv);
    vel.x += fieldVel.x * fu.influence * u.delta * 300.0;
    vel.z += fieldVel.y * fu.influence * u.delta * 300.0;
  }

  // FLIP 3D coupling (Phase 26): G2P transfer from the atlas
  // solver's previous step, placed where the WebGL tail puts
  // its FLIP3D block (after the legacy field and the Pyro
  // coupling — Pyro has no WGSL path, so the field block is the
  // immediate predecessor here). PIC takes the grid velocity
  // itself; FLIP takes the particle velocity plus the grid's
  // change this step (projected minus the pre-projection
  // base). The domain fade drops the transfer at the cube
  // faces, where the grid holds no liquid.
  // WC-KI1 wiring: while the DEM<->FLIP pair stands the couple
  // flag carries 2 (the step writes it), and DEM-owned
  // particles skip this G2P — their grid impulse arrives once,
  // through the DEM boundary application after the DEM
  // lifecycle; applying both would double-count the exchange
  // and break the pair's impulse ledger. Flag values 0 / 1 are
  // the legacy form and never load the kind texture.
  let coupleDemOwned = f3u.couple > 1.5
    && textureLoad(demKindTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0).r > 0.5;
  if (f3u.couple > 0.5 && !coupleDemOwned) {
    let cellPos = ((pos / (2.0 * f3u.halfExtent)) + 0.5) * f3u.gridN - 0.5;
    let dFade = min(cellPos, vec3f(f3u.gridN - 1.0) - cellPos);
    let fade = clamp(min(dFade.x, min(dFade.y, dFade.z)) + 0.5, 0.0, 1.0);
    if (fade > 0.0) {
      let gridVel = flipSampleVel(cellPos).xyz;
      let baseVel = flipSampleBase(cellPos).xyz;
      let picVel = gridVel * f3u.velScale;
      let flipVel = vel + (gridVel - baseVel) * f3u.velScale;
      let targetVel = mix(picVel, flipVel, f3u.blend);
      vel = mix(vel, targetVel, f3u.transfer * fade);
    }
  }

  let spd = length(vel);
  if (spd > 350.0) { vel *= 350.0 / spd; }
  // The legacy drag, gated by the live drag permit (bit 8)
  // exactly as the WebGL tail's gated drag block multiplies
  // its rate by grpDrag. livePermitDrag is 1 unless live
  // rules gate it, so the stock step is unchanged.
  vel *= (1.0 - 1.1 * livePermitDrag * u.delta);

  let dist = length(pos);
  if (dist > u.bounceRadius) {
    let n = pos / dist;
    let vn = dot(vel, n);
    if (vn > 0.0) { vel -= n * vn * (1.0 + u.bounce); }
  }
  // Rule velocity effects (VEL-EFFECTS-WGSL): the fx
  // carrier's aggregate for this particle, applied in the
  // twin's fixed order — pin, then scale, then cap, then
  // align, then rand — the twin of the WebGL velocity
  // tail's fx block. The block sits at the tail, after
  // every accumulation stage, so the pin's zeroing (the
  // block's first stage) is not undone by the transfer /
  // clamp / drag / bounce stages above it; the stages
  // inside the block preserve a zero velocity exactly as
  // the twin's do. This block is the pin's only
  // velocity-side carrier on this route (the provisional
  // direct tail zeroing of RULE-SWITCH-WGSL plan B was
  // removed when this block stood — the definition
  // owner's unification, 2026-12-07).
  if (u.ruleVelFxEnabled > 0.5) {
    let fxCell = vec2i(i32(idx % texSizeU), i32(idx / texSizeU));
    let fxA = textureLoad(fxTex, fxCell, 0);
    let fxB = textureLoad(fxTex, fxCell + vec2i(0, i32(texSizeU)), 0);
    let fxC = textureLoad(fxTex, fxCell + vec2i(0, i32(texSizeU) * 2), 0);
    if (fxC.w > 0.5) { vel = vec3f(0.0); }
    vel *= fxA.r;
    var fxSpd = length(vel);
    if (fxA.g < 1.0e29 && fxSpd > fxA.g && fxSpd > 0.0) {
      vel *= fxA.g / fxSpd;
      fxSpd = fxA.g;
    }
    if (fxA.b > 0.0 && fxSpd > 0.0) {
      let fxDir = fxB.xyz;
      let fxDl = length(fxDir);
      if (fxDl > 0.0) {
        let fxU = vel / fxSpd;
        let fxN = fxU + (fxDir / fxDl - fxU) * fxA.b;
        let fxNl = length(fxN);
        if (fxNl > 0.0) { vel = (fxN / fxNl) * fxSpd; }
      }
    }
    if (fxC.r > 0.0 && fxSpd > 0.0) {
      let fxStream = u32(fxC.g + 0.5) * 65536u + u32(fxC.b + 0.5);
      let fxRandDir = kaloRuleRandDirectionWgsl(idx, fxStream);
      let fxU = vel / fxSpd;
      let fxN = fxU + (fxRandDir - fxU) * fxC.r;
      let fxNl = length(fxN);
      if (fxNl > 0.0) { vel = (fxN / fxNl) * fxSpd; }
    }
  }
  // SDF stick (U1-7): a held particle does not move — its
  // velocity is zeroed as the pass's last word (the state
  // read is the previous step's: the stick step runs after
  // this pass). TS twin: stickVelocityOverride in
  // lib/gpgpuStick.ts.
  if (u.stickEnabled > 0.5) {
    let stickState = textureLoad(stickTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0);
    if (stickState.a > 0.0) { vel = vec3f(0.0); }
  }

  velOut[idx] = vec4f(vel, phaseState);
}
`;

const POS_WGSL = /* wgsl */ `
struct Uniforms {
  texSize : u32,
  delta   : f32,
  speed   : f32,
  bounceRadius : f32,
  time    : f32,
  verletEnabled : f32,
  sdfEnabled : f32,
  sdfShape : i32,
  sdfX : f32,
  sdfY : f32,
  sdfZ : f32,
  sdfSize : f32,
  floorEnabled : f32,
  floorY : f32,
  mouseEnabled : f32,
  mousePosX : f32,
  mousePosY : f32,
  mousePosZ : f32,
  mouseRadius : f32,
  mouseMode : i32,
  mousePaintRate : f32,
  // Age lifecycle (Phase 15, UE5 #18): appended at the buffer's
  // tail (indices 21-29) — see stepWebGPUCompute.
  ageEnabled : f32,
  ageMax : f32,
  ageReplicaCount : f32,
  ageReplicaStep : f32,
  replicaAgeBase : f32,
  emitLightEnabled : f32,
  emitLightPosX : f32,
  emitLightPosY : f32,
  emitLightPosZ : f32,
  // Particle rules (G10 stage 3): buffer index 30, appended
  // at the tail (31 is the alignment pad, left 0) — the
  // total stays 128 bytes.
  particleRuleKillEnabled : f32,
  // Live particle rules (Grammar 2.0 stage 1, WGSL slice):
  // index 31 — the G10 pad slot, put to work as a packed
  // flag word so the buffer stays 128 bytes: bit 0 = the
  // live kill (REP mask bit 5) is consumed, bit 1 = the live
  // true-kill (REP mask bit 6, latched) is consumed, bit 2 =
  // the live pin (REP mask bit 15, latched) is consumed.
  particleRuleLiveFlags : f32,
};
@group(0) @binding(0) var<uniform>             u      : Uniforms;
@group(0) @binding(1) var<storage, read>       posIn  : array<vec4f>;
@group(0) @binding(2) var<storage, read>       velIn  : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> posOut : array<vec4f>;
@group(0) @binding(4) var<storage, read>       prevPosIn : array<vec4f>;
// Particle rules (G10 stage 3): the baked attribute texture,
// the same mirror the velocity pass binds at its binding 13.
@group(0) @binding(5) var attrTex : texture_2d<f32>;
// Live rule aggregate (Grammar 2.0 stage 1, WGSL slice): the
// same published REP texture the velocity pass binds at its
// binding 14. A 1x1 placeholder is bound while no REP exists
// (the live flag word is then 0 and it is never loaded).
@group(0) @binding(6) var liveTex : texture_2d<f32>;
// SDF stick (U1-7): the stick state texture (anchor +
// remaining hold), consumed under bit 3 of the position
// flag word. A 1x1 placeholder is bound while no stick
// state stands (the bit is then 0 and it is never loaded).
@group(0) @binding(7) var stickTex : texture_2d<f32>;


fn hash1(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + vec3f(33.33));
  return fract((p3.x + p3.y) * p3.z);
}

// dmHash11: the same hash the velocity shader defines and the
// WebGL passes share. paintHash below already called it, but the
// definition was missing from this module (the position pipeline
// could not compile) — restored in Phase 15.
fn dmHash11(n: f32) -> f32 {
  var p3 = fract(vec3f(n) * vec3f(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + vec3f(33.33));
  return fract((p3.x + p3.y) * p3.z);
}

// The WebGL position pass's hash1 (dmHash11 over the 127.1 /
// 311.7 dot) — the age respawn placement draws use it verbatim.
fn hash1Age(p: vec2f) -> f32 {
  return dmHash11(p.x * 127.1 + p.y * 311.7);
}

fn gyroidField(p: vec3f, sc: vec3f, size: f32) -> f32 {
  let q = (p - sc) * (3.14159265 / max(size, 1.0));
  return sin(q.x) * cos(q.y) + sin(q.y) * cos(q.z) + sin(q.z) * cos(q.x);
}
fn gyroidNormal(p: vec3f, sc: vec3f, size: f32) -> vec3f {
  let q = (p - sc) * (3.14159265 / max(size, 1.0));
  let g = vec3f(
    cos(q.x) * cos(q.y) - sin(q.z) * sin(q.x),
    cos(q.y) * cos(q.z) - sin(q.x) * sin(q.y),
    cos(q.z) * sin(q.x) - sin(q.y) * sin(q.z)
  );
  return normalize(g + vec3f(0.0001));
}

fn paintHash(uv: vec2f, tick: f32) -> f32 {
  return dmHash11(dot(uv * 913.7 + vec2f(tick * 17.31, tick * 7.77), vec2f(127.1, 311.7)));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  let texSizeU = u.texSize;
  if (idx >= texSizeU * texSizeU) { return; }
  let texSizeF = f32(texSizeU);
  let vUv = (vec2f(f32(idx % texSizeU), f32(idx / texSizeU)) + 0.5) / texSizeF;
  var pos = posIn[idx].xyz;
  var age = posIn[idx].w;
  let vel = velIn[idx].xyz;

  // Live particle rule true-kill (Grammar 2.0 stage 1, WGSL
  // slice): bit 6 of the REP mask is latched by the REP, so
  // this test is stable — park the particle off-screen with
  // its age frozen (the spawn gate's parking form, the same
  // vec4 the WebGL position pass writes) and return before
  // any integration or respawn, so it never revives. The
  // WebGL segment sits right after the spawn gate, where pos
  // / age are the loaded values; this pass has no spawn gate,
  // so the loaded-values point is here, ahead of the Verlet
  // block. While the DEM engine replaces this pass the
  // true-kill is not consumed (declared in the registry).
  if ((u32(u.particleRuleLiveFlags + 0.5) & 2u) != 0u) {
    let liveMaskTk = u32(textureLoad(liveTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0).r + 0.5);
    if ((liveMaskTk & 64u) != 0u) {
      posOut[idx] = vec4f(0.0, -99999.0, 0.0, age);
      return;
    }
  }

  // Live particle rule pin hold (RULE-SWITCH-WGSL): bit 15
  // of the REP mask is the pin latch — write the loaded
  // position back verbatim with its age frozen and return
  // before any integration or respawn, the same early-return
  // form as the true-kill segment above and as the WebGL
  // position pass's pin segment. While the DEM engine
  // replaces this pass the pin is not consumed (declared in
  // the registry).
  if ((u32(u.particleRuleLiveFlags + 0.5) & 4u) != 0u) {
    let liveMaskPin = u32(textureLoad(liveTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0).r + 0.5);
    if ((liveMaskPin & 32768u) != 0u) {
      posOut[idx] = vec4f(pos, age);
      return;
    }
  }

  // Verlet integration (Phase X3): prevPosIn holds the frame-start
  // positions, copied in the step encoder before this pass —
  // the same state the WebGL blit pass prepares.
  if (u.verletEnabled > 0.5) {
    let prevPos = prevPosIn[idx].xyz;
    pos = pos + (pos - prevPos) * 0.98 + vel * u.delta * u.speed * 30.0;
  } else {
    pos += vel * u.delta * u.speed * 60.0;
  }

  let dist = length(pos);
  if (dist > u.bounceRadius * 1.05) { pos = normalize(pos) * u.bounceRadius * 1.05; }

  // SDF collider — position push-out (same shapes as WebGL).
  if (u.sdfEnabled > 0.5) {
    let sc = vec3f(u.sdfX, u.sdfY, u.sdfZ);
    var sd = 0.0; var sn = vec3f(0.0);
    if (u.sdfShape == 0) {
      sd = length(pos - sc) - u.sdfSize;
      sn = normalize(pos - sc + vec3f(0.0001));
    } else if (u.sdfShape == 1) {
      let q = abs(pos - sc) - vec3f(u.sdfSize);
      sd = length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
      let dq = pos - sc; let aq = abs(dq); let dd = aq - vec3f(u.sdfSize);
      if (max(dd.x, max(dd.y, dd.z)) > 0.0) { sn = normalize(max(dd, vec3f(0.0)) * sign(dq)); }
      else if (dd.x > dd.y && dd.x > dd.z) { sn = vec3f(sign(dq.x), 0.0, 0.0); }
      else if (dd.y > dd.z) { sn = vec3f(0.0, sign(dq.y), 0.0); }
      else { sn = vec3f(0.0, 0.0, sign(dq.z)); }
    } else if (u.sdfShape == 2) {
      let lp = pos - sc; let r2 = u.sdfSize * 0.35;
      let ringD = length(lp.xz) - u.sdfSize;
      sd = length(vec2f(ringD, lp.y)) - r2;
      let lxz = length(lp.xz) + 0.001;
      sn = normalize(vec3f(lp.x / lxz * ringD, lp.y, lp.z / lxz * ringD));
    } else if (u.sdfShape == 4) {
      sd = gyroidField(pos, sc, u.sdfSize) * u.sdfSize * 0.227;
      sn = gyroidNormal(pos, sc, u.sdfSize);
    } else {
      let yc = clamp(pos.y - sc.y, -u.sdfSize, u.sdfSize);
      let dp = vec3f(pos.x - sc.x, pos.y - sc.y - yc, pos.z - sc.z);
      sd = length(dp) - u.sdfSize * 0.4;
      sn = normalize(dp + vec3f(0.0001));
    }
    if (sd < 0.0) { pos -= sn * sd; }
  }

  // Floor clamp (B3): penetration resolved as
  // floorY + (floorY - y) * 0.1; the velocity pass owns the bounce.
  if (u.floorEnabled > 0.5 && pos.y < u.floorY) {
    pos.y = u.floorY + (u.floorY - pos.y) * 0.1;
  }

  // Pointer paint (B3): gated particles are re-emitted at the
  // brush position with a hash offset inside the brush disc.
  if (u.mouseEnabled > 0.5 && u.mouseMode == 3) {
    let paintTick = floor(u.time * 30.0);
    let paintGate = paintHash(vUv, paintTick);
    if (paintGate < u.mousePaintRate * 0.008) {
      let paintOffset = vec3f(
        hash1(vUv + paintTick * 0.731),
        hash1(vUv + paintTick * 1.317 + 4.7),
        hash1(vUv + paintTick * 2.113 + 9.1)
      ) - 0.5;
      pos = vec3f(u.mousePosX, u.mousePosY, u.mousePosZ) + paintOffset * u.mouseRadius * 0.7;
    }
  }

  // SDF stick (U1-7): a held particle is pinned to its
  // capture anchor — after the integration, clamps,
  // push-out and paint above, before the lifecycle blocks
  // below, so an age respawn / rule kill on this very step
  // still rewrites the position (the WebGL pass's doRespawn
  // exemption, in structural form). TS twin:
  // stickPositionPin in lib/gpgpuStick.ts.
  if ((u32(u.particleRuleLiveFlags + 0.5) & 8u) != 0u) {
    let stickState = textureLoad(stickTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0);
    if (stickState.a > 0.0) { pos = stickState.xyz; }
  }

  // Age lifecycle (Phase 15, UE5 #18): advance + wrap respawn,
  // ported from the WebGL position pass — the same placement law
  // (hash ball, emit-light variant at 5% radius) and the same
  // replica restart age. The lifecycle's other entries (spawn
  // gate, kill conditions, emission curve, group kill) stay
  // WebGL-only and are declared in the capability registry, so a
  // config combining them with age still routes to WebGL.
  if (u.ageEnabled > 0.5) {
    age += u.delta;
    if (age > u.ageMax) {
      let r = u.bounceRadius * (0.05 + hash1Age(vUv + vec2f(age)) * 0.9);
      let th = hash1Age(vUv + vec2f(1.3)) * 6.2832;
      let phi = acos(2.0 * hash1Age(vUv + vec2f(2.7)) - 1.0);
      if (u.emitLightEnabled > 0.5) {
        let jr = r * 0.05;
        pos = vec3f(u.emitLightPosX, u.emitLightPosY, u.emitLightPosZ)
          + vec3f(jr * sin(phi) * cos(th), jr * sin(phi) * sin(th), jr * cos(phi));
      } else {
        pos = vec3f(r * sin(phi) * cos(th), r * sin(phi) * sin(th), r * cos(phi));
      }
      // Replica restart age: idx is the texel index, the same
      // contiguous mapping the WebGL pass derives from vUv.
      var replicaIdx = 0.0;
      if (u.ageReplicaCount > 1.5) {
        replicaIdx = floor(f32(idx) * u.ageReplicaCount / max(texSizeF * texSizeF, 1.0));
      }
      age = replicaIdx * u.ageReplicaStep * u.ageMax + u.replicaAgeBase;
    }
  }

  // Particle rules (G10 stage 3): the kill bit of the baked
  // mask (slot 3, bit 5). A set bit respawns the particle
  // through the age block's placement law above (hash ball,
  // emit-light variant, replica restart age) — the WGSL twin
  // of the WebGL pass, where the rule kill is a plain OR into
  // the shared respawn block. Runs regardless of the age
  // lifecycle switch, as in WebGL. While the DEM engine
  // replaces this pass the kill is not consumed (declared in
  // the capability registry).
  if (u.particleRuleKillEnabled > 0.5) {
    let ruleMask = u32(textureLoad(attrTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0).a + 0.5);
    if ((ruleMask & 32u) != 0u) {
      let r = u.bounceRadius * (0.05 + hash1Age(vUv + vec2f(age)) * 0.9);
      let th = hash1Age(vUv + vec2f(1.3)) * 6.2832;
      let phi = acos(2.0 * hash1Age(vUv + vec2f(2.7)) - 1.0);
      if (u.emitLightEnabled > 0.5) {
        let jr = r * 0.05;
        pos = vec3f(u.emitLightPosX, u.emitLightPosY, u.emitLightPosZ)
          + vec3f(jr * sin(phi) * cos(th), jr * sin(phi) * sin(th), jr * cos(phi));
      } else {
        pos = vec3f(r * sin(phi) * cos(th), r * sin(phi) * sin(th), r * cos(phi));
      }
      var replicaIdx = 0.0;
      if (u.ageReplicaCount > 1.5) {
        replicaIdx = floor(f32(idx) * u.ageReplicaCount / max(texSizeF * texSizeF, 1.0));
      }
      age = replicaIdx * u.ageReplicaStep * u.ageMax + u.replicaAgeBase;
    }
  }

  // Live particle rule kill (Grammar 2.0 stage 1, WGSL
  // slice): bit 5 of the REP mask, composed with the baked
  // kill by OR (design section 7 — both use the unified
  // "kill = bit set" polarity), respawning through the same
  // placement law as the baked block above, verbatim. Runs
  // after the baked block, as the WebGL pass splices its
  // live segment after the baked one; a particle either
  // block respawns lands on the same law. While the DEM
  // engine replaces this pass the live kill is not consumed
  // (declared in the registry).
  if ((u32(u.particleRuleLiveFlags + 0.5) & 1u) != 0u) {
    let liveMask = u32(textureLoad(liveTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0).r + 0.5);
    if ((liveMask & 32u) != 0u) {
      let r = u.bounceRadius * (0.05 + hash1Age(vUv + vec2f(age)) * 0.9);
      let th = hash1Age(vUv + vec2f(1.3)) * 6.2832;
      let phi = acos(2.0 * hash1Age(vUv + vec2f(2.7)) - 1.0);
      if (u.emitLightEnabled > 0.5) {
        let jr = r * 0.05;
        pos = vec3f(u.emitLightPosX, u.emitLightPosY, u.emitLightPosZ)
          + vec3f(jr * sin(phi) * cos(th), jr * sin(phi) * sin(th), jr * cos(phi));
      } else {
        pos = vec3f(r * sin(phi) * cos(th), r * sin(phi) * sin(th), r * cos(phi));
      }
      var replicaIdx = 0.0;
      if (u.ageReplicaCount > 1.5) {
        replicaIdx = floor(f32(idx) * u.ageReplicaCount / max(texSizeF * texSizeF, 1.0));
      }
      age = replicaIdx * u.ageReplicaStep * u.ageMax + u.replicaAgeBase;
    }
  }
  posOut[idx] = vec4f(pos, age);
}
`;

// ---------------------------------------------------------------------
// Grains DEM engine (solver research stage 2-1): a force-based DEM
// solver with per-contact history, ported from the proven
// off-product spike (kalokagathia-pro/dem-spike) into the WGSL
// pipeline as an additional engine next to the position-based
// legacy solver. Design of record:
// kalokagathia-pro/GRAINS_DEM_INTEGRATION_DESIGN.md.
//
// Frame shape while DEM is active (the standard position pass is
// SKIPPED — DEM owns the position/velocity update):
//   velocity pass (external forces incl. this frame's gravity)
//   -> DEM lifecycle (age advance + wrap respawn ported from
//      POS_WGSL, generation counter, history invalidation,
//      product->physical velocity conversion)
//   -> S substeps x (grid build -> force/torque -> integrate)
//      at a fixed dt with an accumulator; contact forces only —
//      gravity already arrived through the velocity pass
//      (operator splitting), so the substeps add none.
//   -> DEM finalize (physical->product velocity conversion,
//      safety valves: sphere clamp backstop, SDF push-out,
//      floor deep-penetration rescue, pointer paint + history
//      clear) and the previous-position snapshot refresh.
// The floor and the bounce sphere are DEM contacts (the floor
// with its own history slot); terrain / Mesh SDF stay positional
// push-outs outside the substeps, as the design specifies.
//
// Ki-10 Sleeping under DEM ownership (wave C remainder):
// while Sleeping consumption is enabled, the lifecycle and
// integrate passes also read the Sleeping state (the
// DEM_FLAG_SLEEP_MASK uniform bit) and keep sleepers
// motionless — spin zeroed in the lifecycle, force / torque
// integration skipped in the integrate — so the consumption
// contract (a sleeper's velocity reads as zero everywhere
// downstream; the particle contributes but does not move)
// holds while DEM owns the position / velocity update too.
// The grid still registers sleepers (neighbours' contacts
// see them), the force pass still evaluates their contacts
// (its per-particle contributions are consumed only by the
// masked integrate), and the finalize valves stay
// positional backstops that act only on already-invalid
// positions.
// ---------------------------------------------------------------------

// 512 bytes (model 7): the struct itself is 384 bytes — the
// legacy 60 slots plus the sub-sphere table (8 vec4f) and the
// third principal inertia. The buffer size only needs to cover
// the struct; 512 keeps 16-byte alignment headroom.
const DEM_UNIFORM_BYTES = 512;
// Storage buffers bound by the DEM force pass (uniform excluded):
// pos, vel, angVel, hist, boundaryHist, contrib, cellCount,
// cellSlots, stats, quat (model 5). Force and torque contributions
// share ONE buffer (forces in the first N*S slots, torques in the
// second N*S) because real devices can cap storage buffers per
// shader stage at 10. The device must grant at least this many
// storage buffers per shader stage (init requests the adapter
// maximum; the step checks the granted limit before activating).
const DEM_REQUIRED_STORAGE_BUFFERS = 10;

const DEM_COMMON_WGSL = /* wgsl */ `
struct DemUniforms {
  texSize : u32,
  nPart : u32,
  historySlots : u32,
  cellCap : u32,
  gridDimX : u32,
  gridDimY : u32,
  gridDimZ : u32,
  flags : u32,
  dt : f32,
  kn : f32,
  kt : f32,
  cnPair : f32,
  cnFloor : f32,
  ctPair : f32,
  ctFloor : f32,
  muS : f32,
  muFloor : f32,
  rolling : f32,
  radius : f32,
  mass : f32,
  inertia : f32,
  localDamping : f32,
  cellSize : f32,
  gridMinX : f32,
  gridMinY : f32,
  gridMinZ : f32,
  delta : f32,
  speed : f32,
  bounceRadius : f32,
  time : f32,
  floorEnabled : f32,
  floorY : f32,
  sdfEnabled : f32,
  sdfShape : i32,
  sdfX : f32,
  sdfY : f32,
  sdfZ : f32,
  sdfSize : f32,
  mouseEnabled : f32,
  mouseMode : i32,
  mousePosX : f32,
  mousePosY : f32,
  mousePosZ : f32,
  mouseRadius : f32,
  mousePaintRate : f32,
  ageEnabled : f32,
  ageMax : f32,
  ageReplicaCount : f32,
  ageReplicaStep : f32,
  replicaAgeBase : f32,
  emitLightEnabled : f32,
  emitLightPosX : f32,
  emitLightPosY : f32,
  emitLightPosZ : f32,
  diameter : f32,
  clumpOffset : f32,
  inertiaPar : f32,
  inertiaPerp : f32,
  circumRadius : f32,
  subCount : f32,
  subTable : array<vec4f, 8>,
  inertiaZ : f32,
};
@group(0) @binding(0) var<uniform> du : DemUniforms;

const DEM_MAX_SLOTS : i32 = 16;
// flags bits
const DEM_FLAG_CLEAR_HISTORY : u32 = 1u;
const DEM_FLAG_SLEEP_MASK : u32 = 2u;
// WC-KI1 wiring: the particle-kind mask (the Ki-10 mask's
// sibling). While DEM_FLAG_KIND_MASK stands, the DEM passes
// own only the DEM-designated particles (dKind == 1); liquid
// particles (dKind == 0) are skipped by the lifecycle / grid /
// integrate / finalize passes and keep the standard position
// pass's results. The force pass needs no mask: the grid pass
// never registers liquid sub-spheres, so no DEM thread ever
// sees a liquid neighbour, and a liquid thread's own writes
// land in its own (never consumed) rows. While the flag is 0
// dKind is bound but never read and DEM behaviour is the
// legacy form bit for bit.
const DEM_FLAG_KIND_MASK : u32 = 4u;
// Ki-10 Sleeping state (lib/webgpuSleeping.ts), read-only
// twin of SleepState: 12 bytes per particle (calm timer,
// sleeping flag, woken flag). The DEM passes never write
// it — the state machine stays its only writer — and only
// the lifecycle / integrate shaders bind it (dSleep). The
// declaration lives in the common block so the layout has
// one home; the other shaders carry it unused.
struct DemSleepSlot { timer : f32, sleeping : u32, woken : u32, };

fn demCellOf(p: vec3f) -> i32 {
  var c = vec3i(floor((p - vec3f(du.gridMinX, du.gridMinY, du.gridMinZ)) / du.cellSize));
  c = clamp(c, vec3i(0), vec3i(i32(du.gridDimX) - 1, i32(du.gridDimY) - 1, i32(du.gridDimZ) - 1));
  return (c.y * i32(du.gridDimZ) + c.z) * i32(du.gridDimX) + c.x;
}
fn demCellCoord(idx: i32) -> vec3i {
  let dx = i32(du.gridDimX);
  let dz = i32(du.gridDimZ);
  let x = idx % dx;
  let z = (idx / dx) % dz;
  let y = idx / (dx * dz);
  return vec3i(x, y, z);
}
// Sphere clump (model 5): quaternion helpers, the WGSL twins of
// lib/rigidBodies.ts (quat layout (x, y, z, w), Hamilton product).
fn demQuatMul(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(
    a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z);
}
fn demQuatConj(q: vec4f) -> vec4f { return vec4f(-q.xyz, q.w); }
fn demQuatRotate(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
// Sub-spheres per grain (1 = single sphere, the legacy solver).
fn demSubCount() -> u32 { return u32(du.subCount + 0.5); }
// Sub-sphere table (model 7): the plan resolves the active
// clump template into per-sub-sphere local centres (centroid-
// relative, principal frame) and radii, uploaded as vec4f
// (xyz = centre, w = radius). Shape 0 fills the table with the
// model-5 dumbbell values — sub-sphere a at -/+ clumpOffset * R
// on the local x axis with radius R, a single origin entry
// while the clump is off — so this lookup is the one code path
// for every shape and reproduces the legacy values.
fn demSubLocalOffset(a: u32) -> vec3f {
  return du.subTable[a].xyz;
}
fn demSubRadius(a: u32) -> f32 {
  return du.subTable[a].w;
}
`;

const DEM_GRID_WGSL = DEM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read>       dPos      : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> cellCount : array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> cellSlots : array<u32>;
@group(0) @binding(4) var<storage, read_write> dStats    : array<atomic<u32>>;
@group(0) @binding(5) var<storage, read>       dQuat     : array<vec4f>;
@group(0) @binding(6) var<storage, read>       dKind     : array<u32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  // One thread per SUB-SPHERE (model 5): the registered point is
  // the sub-sphere's world centre and the stored id is the
  // sub-sphere index (grain * S + a). With S = 1 this is exactly
  // the legacy per-grain registration.
  let sid = gid.x;
  let S = demSubCount();
  if (sid >= du.nPart * S) { return; }
  let i = sid / S;
  let a = sid % S;
  // WC-KI1 kind mask: liquid sub-spheres never register, so
  // the cell lists hold DEM particles only (this is what
  // purifies the force pass's neighbour set).
  if ((du.flags & DEM_FLAG_KIND_MASK) != 0u && dKind[i] == 0u) { return; }
  let centre = dPos[i].xyz + demQuatRotate(dQuat[i], demSubLocalOffset(a));
  let cell = demCellOf(centre);
  let slot = atomicAdd(&cellCount[cell], 1u);
  if (slot < du.cellCap) {
    cellSlots[u32(cell) * du.cellCap + slot] = sid;
  } else {
    // Cell overflow: the candidate is dropped for this substep
    // (counted; the design accepts the drop, never a wrap).
    atomicAdd(&dStats[0], 1u);
  }
}
`;

const DEM_FORCE_WGSL = DEM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read>       dPos     : array<vec4f>;
@group(0) @binding(2) var<storage, read>       dVel     : array<vec4f>;
@group(0) @binding(3) var<storage, read>       dAngVel  : array<vec4f>;
struct DemSlot { partner : i32, gen : u32, xi : vec3f, uroll : vec3f, };
@group(0) @binding(4) var<storage, read_write> dHist    : array<DemSlot>;
struct DemBoundaryHist { xi : vec3f, uroll : vec3f, };
@group(0) @binding(5) var<storage, read_write> dBHist   : array<DemBoundaryHist>;
// Force/torque contributions share one buffer (storage-buffer
// count cap): forces at [0, N*S), torques at [N*S, 2*N*S).
@group(0) @binding(6) var<storage, read_write> dContrib  : array<vec4f>;
@group(0) @binding(7) var<storage, read_write> cellCount : array<atomic<u32>>;
@group(0) @binding(8) var<storage, read>       cellSlots : array<u32>;
@group(0) @binding(9) var<storage, read_write> dStats    : array<atomic<u32>>;
@group(0) @binding(10) var<storage, read>      dQuat     : array<vec4f>;

// One contact evaluation (the spike's contact law, verbatim in
// structure). Accumulates force/torque on particle i in locals.
// n points from i toward the other body. xi/ur are the history
// state (tangential spring displacement / rolling spring
// displacement), updated in place. trScale is the rolling torque
// cap per unit normal force (pair: rolling * the harmonic
// diameter 2 rI rJ / (rI + rJ) — rolling * R for equal radii;
// boundary: 2 * rolling * rI — the design's boundary doubling).
// rBar is the rolling spring's effective radius (the harmonic
// mean rI rJ / (rI + rJ) for pairs, rI at boundaries). rI / rO are
// the lever arms from each body's centre of mass to the contact
// point (model 5 generalization: for a single sphere they are
// R * n and -R * n, the legacy values; for a clump sub-sphere
// they add the rotated centre offset).
fn demContact(i: u32, n: vec3f, overlap: f32,
              vO: vec3f, wO: vec3f,
              rI: vec3f, rO: vec3f,
              cn: f32, ct: f32, mu: f32, rBar: f32, trScale: f32,
              xiIn: vec3f, urIn: vec3f,
              F: ptr<function, vec3f>, T: ptr<function, vec3f>,
              xiOut: ptr<function, vec3f>, urOut: ptr<function, vec3f>) {
  let vI = dVel[i].xyz;
  let wI = dAngVel[i].xyz;
  let vcI = vI + cross(wI, rI);
  let vcO = vO + cross(wO, rO);
  let vRel = vcO - vcI;
  let vn = dot(vRel, n);
  var fnMag = du.kn * overlap - cn * vn;
  fnMag = max(fnMag, 0.0);
  var Ftot = -fnMag * n;
  // Tangential Cundall-Strack history spring.
  var xi = xiIn - n * dot(xiIn, n);
  let vt = vRel - vn * n;
  xi = xi + vt * du.dt;
  var ftSpring = du.kt * xi;
  let ftMax = mu * fnMag;
  let ftLen = length(ftSpring);
  if (ftLen > ftMax && ftLen > 1e-12) {
    xi = xi * (ftMax / ftLen);
    ftSpring = du.kt * xi;
  }
  let Ft = ftSpring + ct * vt;
  Ftot = Ftot + Ft;
  // Rolling resistance: elastic-plastic spring on relative spin.
  var ur = urIn - n * dot(urIn, n);
  let wRel = wI - wO;
  ur = ur + cross(n, wRel) * rBar * du.dt;
  let kr = du.kt * rBar;
  var Troll = -kr * cross(ur, n);
  let trMax = trScale * fnMag;
  let trLen = length(Troll);
  if (trLen > trMax && trLen > 1e-12) {
    Troll = Troll * (trMax / trLen);
    ur = -cross(n, Troll) / kr;
  }
  *F = *F + Ftot;
  *T = *T + cross(rI, Ftot) + Troll;
  *xiOut = xi;
  *urOut = ur;
}

@compute @workgroup_size(128)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  // One thread per SUB-SPHERE (model 5): grain i = sid / S,
  // sub-sphere a = sid % S. The history rows, the boundary
  // history and the force/torque contribution slot all belong
  // to the sub-sphere; the cluster state (centre, velocity,
  // spin, orientation) stays per grain.
  let sid = gid.x;
  let S = demSubCount();
  if (sid >= du.nPart * S) { return; }
  let i = sid / S;
  let a = sid % S;
  let offI = demQuatRotate(dQuat[i], demSubLocalOffset(a));
  let rI = demSubRadius(a);
  let pI = dPos[i].xyz + offI;
  let K = i32(du.historySlots);
  // Load this sub-sphere's history slots into locals (only this
  // thread ever touches them — the gather discipline).
  var partners: array<i32, 16>;
  var gens: array<u32, 16>;
  var xis: array<vec3f, 16>;
  var urs: array<vec3f, 16>;
  var seen: array<bool, 16>;
  for (var s = 0; s < DEM_MAX_SLOTS; s++) {
    if (s >= K) { break; }
    let sl = dHist[sid * u32(K) + u32(s)];
    partners[s] = sl.partner;
    gens[s] = sl.gen;
    xis[s] = sl.xi;
    urs[s] = sl.uroll;
    seen[s] = false;
  }
  var F = vec3f(0.0);
  var T = vec3f(0.0);
  let myCell = demCellCoord(demCellOf(pI));
  for (var dz = -1; dz <= 1; dz++) {
  for (var dy = -1; dy <= 1; dy++) {
  for (var dx = -1; dx <= 1; dx++) {
    let cc = myCell + vec3i(dx, dy, dz);
    if (any(cc < vec3i(0)) || any(cc >= vec3i(i32(du.gridDimX), i32(du.gridDimY), i32(du.gridDimZ)))) { continue; }
    let cIdx = (cc.y * i32(du.gridDimZ) + cc.z) * i32(du.gridDimX) + cc.x;
    let cnt = min(atomicLoad(&cellCount[cIdx]), du.cellCap);
    for (var s2 = 0u; s2 < cnt; s2++) {
      let sJ = cellSlots[u32(cIdx) * du.cellCap + s2];
      let j = sJ / S;
      // Sub-spheres of the same clump never interact.
      if (j == i) { continue; }
      let b = sJ % S;
      let rJ = demSubRadius(b);
      let reach = rI + rJ;
      let offJ = demQuatRotate(dQuat[j], demSubLocalOffset(b));
      let d = (dPos[j].xyz + offJ) - pI;
      let dist2 = dot(d, d);
      if (dist2 >= reach * reach || dist2 < 1e-12) { continue; }
      let dist = sqrt(dist2);
      let n = d / dist;
      let overlap = reach - dist;
      let genJ = u32(dAngVel[j].w + 0.5);
      // Find the slot for partner sub-sphere sJ (the key packs
      // grain * S + sub; generation must match — a respawned
      // partner's old spring is void), else claim a free or
      // stale slot, else count a slot overflow and evaluate
      // the contact without history this substep.
      var si = -1;
      var freeSi = -1;
      for (var s3 = 0; s3 < DEM_MAX_SLOTS; s3++) {
        if (s3 >= K) { break; }
        if (partners[s3] == i32(sJ) && gens[s3] == genJ) { si = s3; break; }
        if (freeSi < 0 && (partners[s3] < 0 || (partners[s3] == i32(sJ) && gens[s3] != genJ))) { freeSi = s3; }
      }
      var xi = vec3f(0.0);
      var ur = vec3f(0.0);
      if (si >= 0) {
        xi = xis[si]; ur = urs[si];
      } else if (freeSi >= 0) {
        si = freeSi;
        partners[si] = i32(sJ);
        gens[si] = genJ;
      } else {
        atomicAdd(&dStats[1], 1u);
      }
      var xiO = xi;
      var urO = ur;
      demContact(i, n, overlap, dVel[j].xyz, dAngVel[j].xyz,
                 offI + rI * n, offJ - rJ * n,
                 du.cnPair, du.ctPair, du.muS, rI * rJ / reach, du.rolling * (2.0 * rI * rJ / reach),
                 xi, ur, &F, &T, &xiO, &urO);
      if (si >= 0) {
        xis[si] = xiO; urs[si] = urO; seen[si] = true;
      }
    }
  }}}
  // Floor contact (boundary history slot 0, history included).
  if (du.floorEnabled > 0.5 && pI.y - du.floorY < rI) {
    var bh = dBHist[sid * 2u];
    var xiO = bh.xi;
    var urO = bh.uroll;
    demContact(i, vec3f(0.0, -1.0, 0.0), rI - (pI.y - du.floorY),
               vec3f(0.0), vec3f(0.0),
               offI + rI * vec3f(0.0, -1.0, 0.0), vec3f(0.0),
               du.cnFloor, du.ctFloor, du.muFloor, rI, 2.0 * du.rolling * rI,
               bh.xi, bh.uroll, &F, &T, &xiO, &urO);
    bh.xi = xiO; bh.uroll = urO;
    dBHist[sid * 2u] = bh;
  }
  // Bounce-sphere contact (boundary history slot 1).
  let distC = length(pI);
  if (du.bounceRadius > 0.0 && distC > du.bounceRadius - rI && distC > 1e-6) {
    let n = pI / distC;
    var bh = dBHist[sid * 2u + 1u];
    var xiO = bh.xi;
    var urO = bh.uroll;
    demContact(i, n, distC + rI - du.bounceRadius,
               vec3f(0.0), vec3f(0.0),
               offI + rI * n, vec3f(0.0),
               du.cnFloor, du.ctFloor, du.muFloor, rI, 2.0 * du.rolling * rI,
               bh.xi, bh.uroll, &F, &T, &xiO, &urO);
    bh.xi = xiO; bh.uroll = urO;
    dBHist[sid * 2u + 1u] = bh;
  }
  // Free the slots whose contact ended this substep.
  for (var s = 0; s < DEM_MAX_SLOTS; s++) {
    if (s >= K) { break; }
    if (partners[s] >= 0 && !seen[s]) {
      partners[s] = -1;
      xis[s] = vec3f(0.0);
      urs[s] = vec3f(0.0);
    }
    dHist[sid * u32(K) + u32(s)] = DemSlot(partners[s], gens[s], xis[s], urs[s]);
  }
  // This sub-sphere's contribution (torque about the cluster
  // centre of mass — the lever arms already include the offset).
  dContrib[sid] = vec4f(F, 0.0);
  dContrib[du.nPart * S + sid] = vec4f(T, 0.0);
}
`;

const DEM_INTEGRATE_WGSL = DEM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> dPos    : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dVel    : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> dAngVel : array<vec4f>;
@group(0) @binding(4) var<storage, read>       dContrib : array<vec4f>;
@group(0) @binding(5) var<storage, read_write> dQuat    : array<vec4f>;
@group(0) @binding(6) var<storage, read>       dSleep  : array<DemSleepSlot>;
@group(0) @binding(7) var<storage, read>       dKind   : array<u32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= du.nPart) { return; }
  // WC-KI1 kind mask: liquid particles are not integrated
  // here (their contributions are never consumed; the
  // position pass owns their posOut / velOut).
  if ((du.flags & DEM_FLAG_KIND_MASK) != 0u && dKind[i] == 0u) { return; }
  // Ki-10 DEM sleep mask (wave C remainder): while
  // Sleeping consumption is on (DEM_FLAG_SLEEP_MASK), a
  // sleeping particle's contact forces must not move it —
  // the consumption contract is that a sleeper's velocity
  // reads as zero everywhere downstream and the particle
  // contributes but does not move. Velocity and spin are
  // written back as zero (the .w channels — the velocity
  // pass's phase state and the generation counter — are
  // preserved); position and orientation keep the values
  // the lifecycle pass wrote this frame.
  if ((du.flags & DEM_FLAG_SLEEP_MASK) != 0u && dSleep[i].sleeping == 1u) {
    dVel[i] = vec4f(vec3f(0.0), dVel[i].w);
    dAngVel[i] = vec4f(vec3f(0.0), dAngVel[i].w);
    return;
  }
  var p = dPos[i];
  var v = dVel[i].xyz;
  var w = dAngVel[i].xyz;
  // Aggregate this cluster's sub-sphere contributions (model 5;
  // with S = 1 the single slot is the legacy per-grain value).
  let S = demSubCount();
  var F = vec3f(0.0);
  var Tq = vec3f(0.0);
  for (var a = 0u; a < S; a++) {
    F += dContrib[i * S + a].xyz;
    Tq += dContrib[du.nPart * S + i * S + a].xyz;
  }
  if (du.localDamping > 0.0) {
    // Cundall local damping: oppose motion with alpha * |net
    // force|, component-wise (the spike's form, verbatim).
    F = F - du.localDamping * abs(F) * sign(v);
    Tq = Tq - du.localDamping * abs(Tq) * sign(w);
  }
  v = v + (F / du.mass) * du.dt;
  // Angular update in the body frame (the obbInertiaResponse
  // chain): world torque/spin -> conjugate rotation -> per-axis
  // division by the principal moments (I_par, I_perp, I_z) ->
  // rotate back. On the legacy path I_z = I_perp (axis
  // symmetry), and with all three equal to the legacy scalar
  // this reduces to the legacy w += (Tq / inertia) * dt. No
  // gyro term (v1 approximation, design section 3).
  var q = dQuat[i];
  let qc = demQuatConj(q);
  var wBody = demQuatRotate(qc, w);
  let tBody = demQuatRotate(qc, Tq);
  wBody += tBody * vec3f(1.0 / du.inertiaPar, 1.0 / du.inertiaPerp, 1.0 / du.inertiaZ) * du.dt;
  w = demQuatRotate(q, wBody);
  p = vec4f(p.xyz + v * du.dt, p.w);
  // Orientation: q = normalize(q + 0.5 * dt * ([w, 0] * q)),
  // the rigidBodies.ts substep form.
  let dq = demQuatMul(vec4f(w, 0.0), q);
  q = q + 0.5 * du.dt * dq;
  let qLen = length(q);
  if (qLen > 1e-12) { q = q / qLen; }
  dQuat[i] = q;
  dPos[i] = p;
  dVel[i] = vec4f(v, dVel[i].w);
  dAngVel[i] = vec4f(w, dAngVel[i].w);
}
`;

const DEM_LIFECYCLE_WGSL = DEM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read>       dPosIn  : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dVel    : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> dPosOut : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> dAngVel : array<vec4f>;
@group(0) @binding(5) var<storage, read_write> dHist   : array<DemSlot>;
@group(0) @binding(6) var<storage, read_write> dBHist  : array<DemBoundaryHist>;
@group(0) @binding(7) var<storage, read>       dPrevPos : array<vec4f>;
@group(0) @binding(8) var<storage, read_write> dQuat   : array<vec4f>;
@group(0) @binding(9) var<storage, read>       dSleep  : array<DemSleepSlot>;
@group(0) @binding(10) var<storage, read>      dKind   : array<u32>;
struct DemSlot { partner : i32, gen : u32, xi : vec3f, uroll : vec3f, };
struct DemBoundaryHist { xi : vec3f, uroll : vec3f, };

fn demHash11(n: f32) -> f32 {
  var p3 = fract(vec3f(n) * vec3f(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + vec3f(33.33));
  return fract((p3.x + p3.y) * p3.z);
}
fn demHash1Age(p: vec2f) -> f32 {
  return demHash11(p.x * 127.1 + p.y * 311.7);
}
// Deterministic scattered orientation for a grain (Shoemake's
// uniform-quaternion construction from three hash values, keyed
// by grain index and generation): respawns and the initial
// scatter never share one fabric direction.
fn demHashQuat(idx: u32, gen: f32) -> vec4f {
  let s = f32(idx) * 17.17 + gen * 131.31;
  let u1 = demHash11(s + 1.7);
  let u2 = demHash11(s + 9.3);
  let u3 = demHash11(s + 27.9);
  let r1 = sqrt(max(1.0 - u1, 0.0));
  let r2 = sqrt(u1);
  let t1 = 6.2831853 * u2;
  let t2 = 6.2831853 * u3;
  return vec4f(r1 * sin(t1), r1 * cos(t1), r2 * sin(t2), r2 * cos(t2));
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= du.nPart) { return; }
  // WC-KI1 kind mask: a liquid particle is not seeded,
  // converted or age-advanced here — the standard position
  // pass (which runs before the DEM group while the pair
  // stands) owns its frame, and this pass must not overwrite
  // its posOut / velOut.
  if ((du.flags & DEM_FLAG_KIND_MASK) != 0u && dKind[idx] == 0u) { return; }
  let texSizeF = f32(du.texSize);
  let vUv = (vec2f(f32(idx % du.texSize), f32(idx / du.texSize)) + 0.5) / texSizeF;
  var pos = dPosIn[idx].xyz;
  var age = dPosIn[idx].w;
  var respawned = false;
  // Age advance + wrap respawn, ported verbatim from POS_WGSL
  // (the same placement law and replica restart age).
  if (du.ageEnabled > 0.5) {
    age += du.delta;
    if (age > du.ageMax) {
      let r = du.bounceRadius * (0.05 + demHash1Age(vUv + vec2f(age)) * 0.9);
      let th = demHash1Age(vUv + vec2f(1.3)) * 6.2832;
      let phi = acos(2.0 * demHash1Age(vUv + vec2f(2.7)) - 1.0);
      if (du.emitLightEnabled > 0.5) {
        let jr = r * 0.05;
        pos = vec3f(du.emitLightPosX, du.emitLightPosY, du.emitLightPosZ)
          + vec3f(jr * sin(phi) * cos(th), jr * sin(phi) * sin(th), jr * cos(phi));
      } else {
        pos = vec3f(r * sin(phi) * cos(th), r * sin(phi) * sin(th), r * cos(phi));
      }
      var replicaIdx = 0.0;
      if (du.ageReplicaCount > 1.5) {
        replicaIdx = floor(f32(idx) * du.ageReplicaCount / max(texSizeF * texSizeF, 1.0));
      }
      age = replicaIdx * du.ageReplicaStep * du.ageMax + du.replicaAgeBase;
      respawned = true;
    }
  }
  var w = dAngVel[idx].xyz;
  var gen = dAngVel[idx].w;
  let clearAll = (du.flags & DEM_FLAG_CLEAR_HISTORY) != 0u;
  var clearHist = clearAll || respawned;
  if (!clearHist) {
    // Teleport rule (design section 7): a displacement beyond
    // one grain diameter since the previous frame's final
    // position voids this particle's contact history.
    let disp = length(dPosIn[idx].xyz - dPrevPos[idx].xyz);
    if (disp > du.diameter) { clearHist = true; }
  }
  if (respawned) { gen += 1.0; w = vec3f(0.0); }
  if (clearAll) { w = vec3f(0.0); }
  // Ki-10 DEM sleep mask: a sleeping particle's spin is
  // zeroed here, before the substeps, so the force pass
  // never reads a stale spin from a sleeping neighbour —
  // spin is part of the velocity state the consumption
  // contract zeroes for every downstream reader. The
  // generation counter is preserved.
  if ((du.flags & DEM_FLAG_SLEEP_MASK) != 0u && dSleep[idx].sleeping == 1u) {
    w = vec3f(0.0);
  }
  if (clearHist) {
    let K = u32(du.historySlots);
    let S = demSubCount();
    for (var a = 0u; a < S; a++) {
      let row = (idx * S + a) * K;
      for (var s = 0u; s < K; s++) {
        dHist[row + s] = DemSlot(-1, 0u, vec3f(0.0), vec3f(0.0));
      }
      dBHist[(idx * S + a) * 2u] = DemBoundaryHist(vec3f(0.0), vec3f(0.0));
      dBHist[(idx * S + a) * 2u + 1u] = DemBoundaryHist(vec3f(0.0), vec3f(0.0));
    }
    // Orientation restarts from the deterministic scatter —
    // this is also what initialises dQuat on the first stepped
    // frame (the buffer is zero-filled until then, and the
    // init frame always takes the clear-all path above).
    dQuat[idx] = demHashQuat(idx, gen);
  }
  dAngVel[idx] = vec4f(w, gen);
  // Product velocity (world per frame) -> physical (world/s).
  let vPhys = dVel[idx].xyz * (du.speed * 60.0);
  dVel[idx] = vec4f(vPhys, dVel[idx].w);
  dPosOut[idx] = vec4f(pos, age);
}
`;

const DEM_FINALIZE_WGSL = DEM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> dPos    : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dVel    : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> dAngVel : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> dHist   : array<DemSlot>;
@group(0) @binding(5) var<storage, read_write> dBHist  : array<DemBoundaryHist>;
@group(0) @binding(6) var<storage, read>       dKind   : array<u32>;
struct DemSlot { partner : i32, gen : u32, xi : vec3f, uroll : vec3f, };
struct DemBoundaryHist { xi : vec3f, uroll : vec3f, };

fn demHash1(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + vec3f(33.33));
  return fract((p3.x + p3.y) * p3.z);
}
fn demHash11(n: f32) -> f32 {
  var p3 = fract(vec3f(n) * vec3f(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + vec3f(33.33));
  return fract((p3.x + p3.y) * p3.z);
}
fn demPaintHash(uv: vec2f, tick: f32) -> f32 {
  return demHash11(dot(uv * 913.7 + vec2f(tick * 17.31, tick * 7.77), vec2f(127.1, 311.7)));
}
fn demGyroidField(p: vec3f, sc: vec3f, size: f32) -> f32 {
  let q = (p - sc) * (3.14159265 / max(size, 1.0));
  return sin(q.x) * cos(q.y) + sin(q.y) * cos(q.z) + sin(q.z) * cos(q.x);
}
fn demGyroidNormal(p: vec3f, sc: vec3f, size: f32) -> vec3f {
  let q = (p - sc) * (3.14159265 / max(size, 1.0));
  let g = vec3f(
    cos(q.x) * cos(q.y) - sin(q.z) * sin(q.x),
    cos(q.y) * cos(q.z) - sin(q.x) * sin(q.y),
    cos(q.z) * sin(q.x) - sin(q.y) * sin(q.z)
  );
  return normalize(g + vec3f(0.0001));
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= du.nPart) { return; }
  // WC-KI1 kind mask: no safety valves and no velocity
  // conversion for liquid particles — the position pass
  // already applied its own, and converting here would
  // corrupt the velocity it produced.
  if ((du.flags & DEM_FLAG_KIND_MASK) != 0u && dKind[idx] == 0u) { return; }
  let texSizeF = f32(du.texSize);
  let vUv = (vec2f(f32(idx % du.texSize), f32(idx / du.texSize)) + 0.5) / texSizeF;
  var pos = dPos[idx].xyz;
  let age = dPos[idx].w;

  // Safety valves (positional, outside the substeps — the
  // design keeps terrain / Mesh SDF as push-outs, not DEM
  // contacts). Sphere clamp backstop: the legacy formula.
  // Model 5: the valves stay centre-based but are widened by
  // the clump's extra reach (circumRadius - radius, 0 while the
  // clump is off, so every expression below is legacy-exact).
  let extraR = du.circumRadius - du.radius;
  let dist = length(pos);
  let clampR = max(du.bounceRadius * 1.05 - extraR, 0.0);
  if (dist > clampR) { pos = normalize(pos) * clampR; }

  // SDF collider push-out (same shapes as POS_WGSL).
  if (du.sdfEnabled > 0.5) {
    let sc = vec3f(du.sdfX, du.sdfY, du.sdfZ);
    var sd = 0.0; var sn = vec3f(0.0);
    if (du.sdfShape == 0) {
      sd = length(pos - sc) - du.sdfSize;
      sn = normalize(pos - sc + vec3f(0.0001));
    } else if (du.sdfShape == 1) {
      let q = abs(pos - sc) - vec3f(du.sdfSize);
      sd = length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
      let dq = pos - sc; let aq = abs(dq); let dd = aq - vec3f(du.sdfSize);
      if (max(dd.x, max(dd.y, dd.z)) > 0.0) { sn = normalize(max(dd, vec3f(0.0)) * sign(dq)); }
      else if (dd.x > dd.y && dd.x > dd.z) { sn = vec3f(sign(dq.x), 0.0, 0.0); }
      else if (dd.y > dd.z) { sn = vec3f(0.0, sign(dq.y), 0.0); }
      else { sn = vec3f(0.0, 0.0, sign(dq.z)); }
    } else if (du.sdfShape == 2) {
      let lp = pos - sc; let r2 = du.sdfSize * 0.35;
      let ringD = length(lp.xz) - du.sdfSize;
      sd = length(vec2f(ringD, lp.y)) - r2;
      let lxz = length(lp.xz) + 0.001;
      sn = normalize(vec3f(lp.x / lxz * ringD, lp.y, lp.z / lxz * ringD));
    } else if (du.sdfShape == 4) {
      sd = demGyroidField(pos, sc, du.sdfSize) * du.sdfSize * 0.227;
      sn = demGyroidNormal(pos, sc, du.sdfSize);
    } else {
      let yc = clamp(pos.y - sc.y, -du.sdfSize, du.sdfSize);
      let dp = vec3f(pos.x - sc.x, pos.y - sc.y - yc, pos.z - sc.z);
      sd = length(dp) - du.sdfSize * 0.4;
      sn = normalize(dp + vec3f(0.0001));
    }
    if (sd < extraR) { pos -= sn * (sd - extraR); }
  }

  // Floor deep-penetration rescue (the sustained behaviour is
  // the DEM floor contact's; this only rescues a centre that
  // somehow crossed the plane itself).
  if (du.floorEnabled > 0.5 && pos.y < du.floorY) {
    pos.y = du.floorY + du.circumRadius;
  }

  // Pointer paint (ported from POS_WGSL): painted particles
  // teleport, so their contact history is voided.
  if (du.mouseEnabled > 0.5 && du.mouseMode == 3) {
    let paintTick = floor(du.time * 30.0);
    let paintGate = demPaintHash(vUv, paintTick);
    if (paintGate < du.mousePaintRate * 0.008) {
      let paintOffset = vec3f(
        demHash1(vUv + paintTick * 0.731),
        demHash1(vUv + paintTick * 1.317 + 4.7),
        demHash1(vUv + paintTick * 2.113 + 9.1)
      ) - 0.5;
      pos = vec3f(du.mousePosX, du.mousePosY, du.mousePosZ) + paintOffset * du.mouseRadius * 0.7;
      let K = u32(du.historySlots);
      let S = demSubCount();
      for (var a = 0u; a < S; a++) {
        let row = (idx * S + a) * K;
        for (var s = 0u; s < K; s++) {
          dHist[row + s] = DemSlot(-1, 0u, vec3f(0.0), vec3f(0.0));
        }
        dBHist[(idx * S + a) * 2u] = DemBoundaryHist(vec3f(0.0), vec3f(0.0));
        dBHist[(idx * S + a) * 2u + 1u] = DemBoundaryHist(vec3f(0.0), vec3f(0.0));
      }
      dAngVel[idx] = vec4f(0.0, 0.0, 0.0, dAngVel[idx].w);
    }
  }

  dPos[idx] = vec4f(pos, age);
  // Physical (world/s) -> product velocity (world per frame);
  // vel.w (the velocity pass's phase state) is preserved.
  dVel[idx] = vec4f(dVel[idx].xyz / (du.speed * 60.0), dVel[idx].w);
}
`;

// WC-KI1 wiring: the DEM boundary application — the grid's
// return to the DEM-owned particles (design sections 3.1 /
// 3.4). Dispatched by the step inside the DEM group, after
// the lifecycle and before the substeps, once per frame step
// (outside the substeps): each DEM particle samples the
// PREVIOUS step's couple pair (the same pair the velocity
// pass consumed this step — the standing one-step ledger),
// evaluates the same PIC/FLIP form as the velocity pass's
// couple block, and applies J = m_dem * dv to its own
// velocity. The negated impulse is deposited into the
// reaction channel over the splat stencil with the deposit
// pass's quantised mass-weights, so the next step's composite
// adds exactly -sum(J) (weighted) back into the grid: the
// ledger's two sides are the same numbers with opposite
// signs. The grid solve itself stays an external force in
// its own ledger (the composite's solveDelta side), exactly
// as the CPU twin separates it. No angular impulse: the grid
// side of the pair exchanges linear momentum only (design
// section 3.4, out of scope).
// The velocity the lifecycle leaves is physical (world/s);
// the couple form is evaluated in product velocity
// (world/frame) and dv is converted back with the lifecycle's
// own factor (speed * 60), so the application composes with
// the conversion instead of bypassing it.
const DEM_BOUNDARY_UNIFORM_BYTES = 64;
const DEM_BOUNDARY_WGSL = /* wgsl */ `
struct DemBoundaryUniforms {
  texSize : u32,
  nPart : u32,
  gridN : f32,
  atlasW : f32,
  tilesX : f32,
  halfExtent : f32,
  velScale : f32,
  blend : f32,
  transfer : f32,
  demMass : f32,
  speedFactor : f32,
  fixedScale : f32,
};
@group(0) @binding(0) var<uniform>             bu : DemBoundaryUniforms;
@group(0) @binding(1) var<storage, read>       dPos : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dVel : array<vec4f>;
@group(0) @binding(3) var<storage, read>       dKind : array<u32>;
@group(0) @binding(4) var coupleVelTex : texture_2d<f32>;
@group(0) @binding(5) var coupleBaseTex : texture_2d<f32>;
@group(0) @binding(6) var<storage, read_write> reactionI : array<atomic<i32>>;

fn bTexelXY(cellRaw: vec3f) -> vec2i {
  let c = clamp(cellRaw, vec3f(0.0), vec3f(bu.gridN - 1.0));
  let z = u32(c.z);
  let tileX = z % u32(bu.tilesX);
  let tileY = z / u32(bu.tilesX);
  let tx = tileX * u32(bu.gridN) + u32(c.x);
  let ty = tileY * u32(bu.gridN) + u32(c.y);
  return vec2i(i32(tx), i32(ty));
}
fn bTexelOf(cellRaw: vec3f) -> u32 {
  let xy = bTexelXY(cellRaw);
  return u32(xy.y) * u32(bu.atlasW) + u32(xy.x);
}
fn bFetchVel(cell: vec3f) -> vec4f {
  return textureLoad(coupleVelTex, bTexelXY(cell), 0);
}
fn bFetchBase(cell: vec3f) -> vec4f {
  return textureLoad(coupleBaseTex, bTexelXY(cell), 0);
}
fn bTri(c000: vec4f, c100: vec4f, c010: vec4f, c110: vec4f,
        c001: vec4f, c101: vec4f, c011: vec4f, c111: vec4f, f: vec3f) -> vec4f {
  return mix(mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y),
             mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y), f.z);
}
fn bSampleVel(p: vec3f) -> vec4f {
  let pc = clamp(p, vec3f(0.0), vec3f(bu.gridN - 1.0));
  let b = floor(pc);
  let f = pc - b;
  return bTri(
    bFetchVel(b), bFetchVel(b + vec3f(1.0, 0.0, 0.0)),
    bFetchVel(b + vec3f(0.0, 1.0, 0.0)), bFetchVel(b + vec3f(1.0, 1.0, 0.0)),
    bFetchVel(b + vec3f(0.0, 0.0, 1.0)), bFetchVel(b + vec3f(1.0, 0.0, 1.0)),
    bFetchVel(b + vec3f(0.0, 1.0, 1.0)), bFetchVel(b + vec3f(1.0, 1.0, 1.0)), f);
}
fn bSampleBase(p: vec3f) -> vec4f {
  let pc = clamp(p, vec3f(0.0), vec3f(bu.gridN - 1.0));
  let b = floor(pc);
  let f = pc - b;
  return bTri(
    bFetchBase(b), bFetchBase(b + vec3f(1.0, 0.0, 0.0)),
    bFetchBase(b + vec3f(0.0, 1.0, 0.0)), bFetchBase(b + vec3f(1.0, 1.0, 0.0)),
    bFetchBase(b + vec3f(0.0, 0.0, 1.0)), bFetchBase(b + vec3f(1.0, 0.0, 1.0)),
    bFetchBase(b + vec3f(0.0, 1.0, 1.0)), bFetchBase(b + vec3f(1.0, 1.0, 1.0)), f);
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= bu.nPart) { return; }
  if (dKind[i] == 0u) { return; }
  let pos = dPos[i].xyz;
  let vPhys = dVel[i].xyz;
  let vProd = vPhys / bu.speedFactor;
  // The velocity pass's couple evaluation, verbatim in form:
  // same cell position, same domain fade, same PIC/FLIP mix.
  let cellPos = ((pos / (2.0 * bu.halfExtent)) + 0.5) * bu.gridN - 0.5;
  let dFade = min(cellPos, vec3f(bu.gridN - 1.0) - cellPos);
  let fade = clamp(min(dFade.x, min(dFade.y, dFade.z)) + 0.5, 0.0, 1.0);
  if (fade <= 0.0) { return; }
  let gridVel = bSampleVel(cellPos).xyz;
  let baseVel = bSampleBase(cellPos).xyz;
  let picVel = gridVel * bu.velScale;
  let flipVel = vProd + (gridVel - baseVel) * bu.velScale;
  let targetVel = mix(picVel, flipVel, bu.blend);
  let dv = (targetVel - vProd) * (bu.transfer * fade);
  dVel[i] = vec4f(vPhys + dv * bu.speedFactor, dVel[i].w);
  // Reaction deposit: -J = -demMass * dv over the splat
  // stencil, momentum weighted by the SAME quantised
  // mass-weight the deposit pass uses for this particle, so
  // the composite's reaction term is the deposit-form sum of
  // -J. The channel's w component stays 0 (no mass).
  let g = cellPos;
  let base = floor(g);
  let frac = g - base;
  for (var oz = 0; oz <= 1; oz++) {
    for (var oy = 0; oy <= 1; oy++) {
      for (var ox = 0; ox <= 1; ox++) {
        let off = vec3f(f32(ox), f32(oy), f32(oz));
        let axisW = mix(1.0 - frac, frac, off);
        let w = axisW.x * axisW.y * axisW.z;
        let cell = base + off;
        if (w <= 0.0 || cell.x < 0.0 || cell.y < 0.0 || cell.z < 0.0
            || cell.x > bu.gridN - 1.0 || cell.y > bu.gridN - 1.0 || cell.z > bu.gridN - 1.0) {
          continue;
        }
        let mq = i32(round(bu.demMass * w * bu.fixedScale));
        if (mq <= 0) { continue; }
        let t = bTexelOf(cell) * 4u;
        atomicAdd(&reactionI[t + 0u], i32(round(-dv.x * f32(mq))));
        atomicAdd(&reactionI[t + 1u], i32(round(-dv.y * f32(mq))));
        atomicAdd(&reactionI[t + 2u], i32(round(-dv.z * f32(mq))));
      }
    }
  }
}
`;

// ---------------------------------------------------------------------
// MPM sand solver (GS-18 W2): a Drucker–Prager sand solver in
// the stress-space form (the PoC's dpv=6), ported from the
// proven PoC (kalokagathia-pro/mpm-poc/mpm.js dpv=6 + mpm3d.js)
// as a dedicated WGSL pass group. Design of record:
// kalokagathia-pro/showcase-stage1/work-gs18-w2-prep-design.md;
// the resolution point / CPU twin is lib/gpgpuMpm.ts.
//
// Frame shape while MPM is active (replacement form, the DEM
// shape): the velocity pass's forces do not act on the
// particles that frame — the step seeds posOut / velOut from
// posIn / velIn, then runs S substeps of
//   clear -> p2g -> gridUpdate -> g2p (HOTSPOT-03: the clear is
//   folded into the grid pass and both run on touched nodes only;
//   see the sparse-grid note at MPM_SPARSE_META_FLOATS below)
// and the standard position pass is skipped. Gravity is added
// inside gridUpdate (the shared gravity key, applied as
// gravity x 9.8 downward — the velocity pass's own law).
//
// Determinism: the grid accumulation is i32 fixed-point atomic
// adds at scale 1e9 (the 3D PoC's measured requirement); no f32
// atomic adds anywhere on the path. The constitutive return is
// closed-form (no iteration). The grid's y = 0 layer is
// zeroed, but particles clamp to min + 3dx and their
// stencils reach only y >= 2, so the floor acts free-slip
// for particles by default; the tangential constraint
// reaches particles only through the opt-in weak form
// (floorNoslipLowest, at the y = 2 layer). Every face
// removes the outward normal component within a 3-node band
// (the PoC's rule).
// ---------------------------------------------------------------------

const MPM_UNIFORM_BYTES = 256;
// Storage buffers bound by the widest MPM pass (p2g: pos, vel,
// stateF, stateC, gridMomMass, stats, sparse — HOTSPOT-03 added
// the sparse touched-node buffer, raising the widest pass from
// 6 storage buffers to 7). The device must grant
// at least this many per shader stage (init requests the
// adapter maximum; the step checks before engaging).
const MPM_REQUIRED_STORAGE_BUFFERS = 7;
/** Stats buffer size in bytes: words 0-1 are the shipped
 *  projection / apex counters; words 2-7 are the U5-2
 *  (#531) foundation reason record (the layout note is at
 *  the WGSL record constants in MPM_COMMON_WGSL). The sand
 *  path reads only words 0-1, exactly as before. */
const MPM_STATS_BYTES = 32;

const MPM_COMMON_WGSL = /* wgsl */ `
struct MpmUniforms {
  nPart : u32,
  gridDimX : u32,
  gridDimY : u32,
  gridDimZ : u32,
  dt : f32,
  mu : f32,
  bulkK : f32,
  eta : f32,
  etaPsi : f32,
  tensileCutoff : f32,
  hardening : f32,
  pMass : f32,
  pVol : f32,
  gravityAccel : f32,
  invDx : f32,
  dx : f32,
  domainMinX : f32,
  domainMinY : f32,
  domainMinZ : f32,
  scale : f32,
  floorNoslipLowest : u32,
  // U5-2 (#531): the snow law's constants (Stomakhin Table
  // 2). Zero on the sand path; the sand shaders do not read
  // them. On the foundation path the bulkK slot above
  // carries lambda (the snow shaders read it as such).
  thetaC : f32,
  thetaS : f32,
  xi : f32,
};
@group(0) @binding(0) var<uniform> u : MpmUniforms;

fn mpmNodeId(x: i32, y: i32, z: i32) -> u32 {
  return u32(x + i32(u.gridDimX) * (y + i32(u.gridDimY) * z));
}
fn mpmWeights1(f: f32) -> vec3f {
  return vec3f(
    0.5 * (1.5 - f) * (1.5 - f),
    0.75 - (f - 1.0) * (f - 1.0),
    0.5 * (f - 0.5) * (f - 0.5));
}
// Saturating fixed-point conversion for the grid atomics
// (GS-12): converting an out-of-range f32 to i32 is undefined
// in WGSL, so round and clamp to the i32 range first — the
// CPU twin's i32() clamp semantics in lib/gpgpuMpm.ts. The
// upper bound is the largest f32 below 2^31. In-range values
// convert exactly as the plain i32(round(v)) did.
fn mpmQuantize(v: f32) -> i32 {
  return i32(clamp(round(v), -2147483648.0, 2147483520.0));
}
// Matrix helpers on the array-of-columns form (the 3D PoC's
// aMul / aTrans, verbatim in structure).
fn mpmMul(A: array<vec3f, 3>, B: array<vec3f, 3>) -> array<vec3f, 3> {
  var C: array<vec3f, 3>;
  for (var j = 0; j < 3; j++) {
    C[j] = A[0] * B[j].x + A[1] * B[j].y + A[2] * B[j].z;
  }
  return C;
}
fn mpmTrans(A: array<vec3f, 3>) -> array<vec3f, 3> {
  return array<vec3f, 3>(
    vec3f(A[0].x, A[1].x, A[2].x),
    vec3f(A[0].y, A[1].y, A[2].y),
    vec3f(A[0].z, A[1].z, A[2].z));
}
fn mpmIdent() -> array<vec3f, 3> {
  return array<vec3f, 3>(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
}
struct MpmSvd { U: array<vec3f, 3>, sig: vec3f, V: array<vec3f, 3> };
fn mpmSvd3(F: array<vec3f, 3>) -> MpmSvd {
  // Jacobi eigendecomposition of B = F^T F (the 3D PoC's form):
  // fixed 10 sweeps over the three index pairs.
  var a = mpmMul(mpmTrans(F), F);
  var v = mpmIdent();
  for (var sweep = 0; sweep < 10; sweep++) {
    for (var pair = 0; pair < 3; pair++) {
      var p = 0; var q = 1;
      if (pair == 1) { p = 0; q = 2; }
      if (pair == 2) { p = 1; q = 2; }
      let apq = a[q][p];
      if (abs(apq) < 1e-12) { continue; }
      let app = a[p][p];
      let aqq = a[q][q];
      let tau = (aqq - app) / (2.0 * apq);
      var t: f32;
      if (tau >= 0.0) { t = 1.0 / (tau + sqrt(1.0 + tau * tau)); }
      else { t = -1.0 / (-tau + sqrt(1.0 + tau * tau)); }
      let c = 1.0 / sqrt(1.0 + t * t);
      let s = t * c;
      var J = mpmIdent();
      J[p][p] = c; J[q][q] = c; J[q][p] = s; J[p][q] = -s;
      a = mpmMul(mpmTrans(J), mpmMul(a, J));
      v = mpmMul(v, J);
    }
  }
  let evals = vec3f(a[0][0], a[1][1], a[2][2]);
  let sig = sqrt(max(evals, vec3f(0.0, 0.0, 0.0)));
  let sigInv = vec3f(
    select(0.0, 1.0 / sig.x, sig.x > 1e-5),
    select(0.0, 1.0 / sig.y, sig.y > 1e-5),
    select(0.0, 1.0 / sig.z, sig.z > 1e-5));
  var diagInv = mpmIdent();
  diagInv[0] = vec3f(sigInv.x, 0.0, 0.0);
  diagInv[1] = vec3f(0.0, sigInv.y, 0.0);
  diagInv[2] = vec3f(0.0, 0.0, sigInv.z);
  let Sinv = mpmMul(v, mpmMul(diagInv, mpmTrans(v)));
  let R = mpmMul(F, Sinv);
  var out: MpmSvd;
  out.U = mpmMul(R, v);
  out.sig = sig;
  out.V = v;
  return out;
}
struct MpmConstResult { tau: vec3f, eNew: vec3f, projected: u32, apex: u32 };
// The dpv=6 return mapping in principal Hencky space (the CPU
// twin is mpmConstitutiveStep in lib/gpgpuMpm.ts — same
// formulas): s = 2 mu (e - tr/3), P = -K tr, q = sqrt(1.5 s.s),
// f = q - eta P; apex when P < -cutoff; otherwise the closed-
// form radial return with the non-associated potential etaPsi.
// A radial return with qn < 0 (overshoot, only possible in the
// tensile band) falls to the apex projection, like the twin.
fn mpmConstitutive(e: vec3f, mu: f32, bulkK: f32) -> MpmConstResult {
  let trE = e.x + e.y + e.z;
  let s = 2.0 * mu * (e - vec3f(trE / 3.0));
  let P = -bulkK * trE;
  let q = sqrt(1.5 * dot(s, s));
  var out: MpmConstResult;
  out.tau = s - vec3f(P);
  out.eNew = e;
  out.projected = 0u;
  out.apex = 0u;
  let f = q - u.eta * P;
  if (f <= 0.0) { return out; }
  if (P < -u.tensileCutoff) {
    out.tau = vec3f(0.0);
    out.eNew = vec3f(0.0);
    out.apex = 1u;
    return out;
  }
  out.projected = 1u;
  let dg = f / (3.0 * mu + u.eta * bulkK * u.etaPsi);
  let qn = q - 3.0 * mu * dg;
  // Overshoot guard (twin: mpmConstitutiveStep in
  // lib/gpgpuMpm.ts): qn < 0 would scale s by a negative
  // ratio and flip the deviator’s direction — drop the
  // trial state to the apex projection instead.
  if (qn < 0.0) {
    out.tau = vec3f(0.0);
    out.eNew = vec3f(0.0);
    out.projected = 0u;
    out.apex = 1u;
    return out;
  }
  let Pn = P + bulkK * u.etaPsi * dg;
  var sn = vec3f(0.0);
  if (q > 1e-12) { sn = s * (qn / q); }
  out.eNew = sn / (2.0 * mu) - vec3f(Pn / (3.0 * bulkK));
  out.tau = sn - vec3f(Pn);
  return out;
}

// ── U5-2 stage 1+2 (#531): the foundation reason record and
// the snow law's shader forms. The record lives in the stats
// buffer's words 2..7 (the TS side widens the buffer to 32
// bytes): word 2 = reason bits (one bit per condition, S-n
// -> bit (n-1), OR-combined so the record does not depend on
// execution order), word 3 = reserved (the failing substep's
// ordinal is derived on the CPU side from word 6: substeps
// commit in order, so the failing attempt is the
// (committed generation + 1)-th), word 4 = smallest failing
// particle index, word 5 = failing particle count, word 6 =
// last committed generation, word 7 = the stop latch (set
// by the commit pass; every foundation pass reads it and
// no-ops while it stands, so a stop takes effect at the
// substep boundary — M-1 §5's snapshot rule).
const MPM_REASON_S1 : u32 = 1u;
const MPM_REASON_S2 : u32 = 2u;
const MPM_REASON_S3 : u32 = 4u;
const MPM_REASON_S4 : u32 = 8u;
const MPM_REASON_S7 : u32 = 64u;
const MPM_STOP_MASK : u32 = 1u | 2u | 8u | 16u;
// S-3 / S-4 lines (pre-registered, prereg-u52-q08 §3 and
// the §3 supplement).
const MPM_S3_SIGMA_MIN : f32 = 1e-3;
const MPM_S4_RESIDUAL_MAX : f32 = 1e-4;
const MPM_S4_SIGMA_MIN : f32 = 1e-5;

fn mpmDet3(M: array<vec3f, 3>) -> f32 {
  return M[0].x * (M[1].y * M[2].z - M[1].z * M[2].y)
       - M[0].y * (M[1].x * M[2].z - M[1].z * M[2].x)
       + M[0].z * (M[1].x * M[2].y - M[1].y * M[2].x);
}
fn mpmDiag3(d: vec3f) -> array<vec3f, 3> {
  var M = mpmIdent();
  M[0] = vec3f(d.x, 0.0, 0.0);
  M[1] = vec3f(0.0, d.y, 0.0);
  M[2] = vec3f(0.0, 0.0, d.z);
  return M;
}
fn mpmFinite3(v: vec3f) -> bool {
  return v.x == v.x && v.y == v.y && v.z == v.z
    && abs(v.x) <= 3.402823e38 && abs(v.y) <= 3.402823e38 && abs(v.z) <= 3.402823e38;
}
fn mpmFiniteMat(M: array<vec3f, 3>) -> bool {
  return mpmFinite3(M[0]) && mpmFinite3(M[1]) && mpmFinite3(M[2]);
}
// Relative reconstruction residual of a decomposition:
// ||U diag(sig) V^T - F||_F / ||F||_F in the stored form
// (the S-4 reading; the twin's is mpmSnowPlasticUpdate's).
fn mpmSvdResidual(F: array<vec3f, 3>, sv: MpmSvd) -> f32 {
  let rec = mpmMul(mpmMul(sv.U, mpmDiag3(sv.sig)), mpmTrans(sv.V));
  var num = 0.0;
  var den = 0.0;
  for (var j = 0; j < 3; j++) {
    let d = rec[j] - F[j];
    num += dot(d, d);
    den += dot(F[j], F[j]);
  }
  return sqrt(num) / max(sqrt(den), 1e-30);
}
// Snow Kirchhoff stress (Stomakhin eq. (1), the fixed-
// corotational form of lib/gpgpuMpmElastic.ts): P = 2 mu
// (Fe - R) + lambda (Je - 1) cof(Fe); tau = P Fe^T, with
// Je = det Fe the ELASTIC volume ratio (CC 111 point #2).
// mu / lambda arrive pre-scaled by the hardening of the
// committed Fp generation.
fn mpmSnowTau(Fe: array<vec3f, 3>, mu: f32, lambda: f32) -> array<vec3f, 3> {
  let sv = mpmSvd3(Fe);
  let R = mpmMul(sv.U, mpmTrans(sv.V));
  let dc = vec3f(sv.sig.y * sv.sig.z, sv.sig.x * sv.sig.z, sv.sig.x * sv.sig.y);
  let cof = mpmMul(mpmMul(sv.U, mpmDiag3(dc)), mpmTrans(sv.V));
  let Je = mpmDet3(Fe);
  var P: array<vec3f, 3>;
  for (var j = 0; j < 3; j++) {
    P[j] = 2.0 * mu * (Fe[j] - R[j]) + lambda * (Je - 1.0) * cof[j];
  }
  return mpmMul(mpmTrans(Fe), P);
}
// Load a state matrix (Fe / Fp / C) from its 3 vec4f rows
// (the stored form: array column c = (r0c, r1c, r2c), the
// shipped p2g's loading pattern).
fn mpmLoadMat(r0: vec4f, r1: vec4f, r2: vec4f) -> array<vec3f, 3> {
  return array<vec3f, 3>(
    vec3f(r0.x, r1.x, r2.x), vec3f(r0.y, r1.y, r2.y), vec3f(r0.z, r1.z, r2.z));
}
// Store a state matrix into 3 vec4f rows (the shipped p2g's
// write-back pattern); w0 lands in row 0's w.
fn mpmStoreMat(M: array<vec3f, 3>, w0: f32) -> array<vec4f, 3> {
  return array<vec4f, 3>(
    vec4f(M[0].x, M[1].x, M[2].x, w0),
    vec4f(M[0].y, M[1].y, M[2].y, 0.0),
    vec4f(M[0].z, M[1].z, M[2].z, 0.0));
}
`;


// -------------------------------------------------------------------
// HOTSPOT-03 — MPM sparse grid (touched-node restriction).
//
// Design: P2G claims every in-bounds stencil node it visits in a
// per-substep touched list (epoch-stamp dedup: atomicExchange of
// the node's stamp against the current epoch has exactly one
// winner per node per substep, and only the winner appends). The
// grid update then runs ONLY over that list (indirect dispatch
// sized by a one-thread prep pass), and each grid thread clears
// its own node's gridMomMass slot after use, so the full-buffer
// enc.clearBuffer of the shipped form is gone and gridMomMass is
// all-zero again at every substep boundary (buffers are zero-
// initialised at creation, which seeds the invariant).
//
// Bit-identity argument (the design goal):
//  - gridMomMass: P2G's atomic adds are unchanged, in formula and
//    order-freedom (i32 fixed point). Untouched nodes hold zero,
//    exactly as after a full clear. Touched nodes accumulate the
//    same integers as the shipped form.
//  - gridVel of touched nodes: computed by the same formula, from
//    the same accumulation, by exactly one thread per node.
//  - gridVel of UNtouched nodes is the one place the physical
//    buffer differs: the shipped form rewrites every node with
//    the mass==0 background (gravity is added even when mass is
//    zero, so untouched nodes with y >= 3 hold (0, dt*g, 0) after
//    boundary rules, NOT zero), while the sparse form leaves the
//    stale entry in place. That difference is unobservable: the
//    only reader of gridVel is G2P, a particle's G2P stencil is
//    computed from the same position with the same base/fx as its
//    P2G stencil, so every node G2P reads was claimed by P2G in
//    the same substep and holds the freshly computed value. A
//    node whose stencil weight is exactly zero contributes
//    0 * v = 0 whatever v is, and it is claimed anyway. Parked
//    particles are skipped by G2P before any gather, and P2G's
//    out-of-bounds stencil nodes are skipped by both passes.
//  - The next substep's grid pass rewrites every node it reads
//    before G2P runs (pass order in the encoder), so a stale
//    entry can never leak into a later substep either: a node is
//    read by G2P only in a substep where it was touched, and in
//    that substep the grid pass wrote it first.
//
// Sparse buffer layout (u32 words, one buffer):
//   [0] append counter (atomicAdd by P2G claim winners)
//   [1] snapshot count (written by the prep pass; read by grid)
//   [2] current epoch (starts at 1; the prep pass increments it
//       after each substep, skipping 0 — stamps are zero at
//       creation, so epoch 0 would read as "already claimed")
//   [3] spare
//   [4 .. 4+nodes)            epoch stamps, one per node
//   [4+nodes .. 4+2*nodes)    touched node ids (capacity = nodes,
//                             an upper bound on distinct claims)
// Epoch wrap: the epoch is a u32; after 2^31 substeps the TS side
// clears the stamp region inside the encoder and rewrites the
// epoch word to 1 via queue.writeBuffer before the frame's
// submit (see the step loop), so a wrapped epoch can never alias
// a live stamp.
// -------------------------------------------------------------------
const MPM_SPARSE_META_WORDS = 4;

// One-thread prep pass between p2g and grid (HOTSPOT-03):
// snapshots the append counter for the grid pass, resets it for
// the next substep, writes the grid pass's indirect dispatch
// arguments (ceil(count / 256), 1, 1), and advances the epoch.
const MPM_PREP_GRID_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> sparse : array<atomic<u32>>;
@group(0) @binding(1) var<storage, read_write> indirectArgs : array<u32>;

@compute @workgroup_size(1)
fn main() {
  let cnt = atomicLoad(&sparse[0]);
  atomicStore(&sparse[1], cnt);
  atomicStore(&sparse[0], 0u);
  indirectArgs[0] = (cnt + 255u) / 256u;
  indirectArgs[1] = 1u;
  indirectArgs[2] = 1u;
  var e = atomicLoad(&sparse[2]) + 1u;
  if (e == 0u) { e = 1u; }
  atomicStore(&sparse[2], e);
}
`;

const MPM_INIT_WGSL = MPM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> stateF : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> stateC : array<vec4f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.nPart) { return; }
  // State layout per particle (3 vec4f each): stateF rows of F
  // in row-major order with Jp in slot 0's w:
  //   [F00 F01 F02 Jp] [F10 F11 F12 -] [F20 F21 F22 -]
  // stateC rows of C likewise (w unused). Init: F = I, Jp = 1,
  // C = 0 (design section 1.3).
  stateF[i * 3u + 0u] = vec4f(1.0, 0.0, 0.0, 1.0);
  stateF[i * 3u + 1u] = vec4f(0.0, 1.0, 0.0, 0.0);
  stateF[i * 3u + 2u] = vec4f(0.0, 0.0, 1.0, 0.0);
  stateC[i * 3u + 0u] = vec4f(0.0);
  stateC[i * 3u + 1u] = vec4f(0.0);
  stateC[i * 3u + 2u] = vec4f(0.0);
}
`;

const MPM_P2G_WGSL = MPM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read>       mPos      : array<vec4f>;
@group(0) @binding(2) var<storage, read>       mVel      : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> stateF    : array<vec4f>;
@group(0) @binding(4) var<storage, read>       stateC    : array<vec4f>;
@group(0) @binding(5) var<storage, read_write> gridMomMass : array<atomic<i32>>;
@group(0) @binding(6) var<storage, read_write> mpmStats  : array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> sparse    : array<atomic<u32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.nPart) { return; }
  let pos = mPos[i].xyz;
  let vel = mVel[i].xyz;
  let f0 = stateF[i * 3u + 0u];
  let f1 = stateF[i * 3u + 1u];
  let f2 = stateF[i * 3u + 2u];
  let Jp = f0.w;
  // F / C as column arrays: column c = (F0c, F1c, F2c).
  var F = array<vec3f, 3>(
    vec3f(f0.x, f1.x, f2.x), vec3f(f0.y, f1.y, f2.y), vec3f(f0.z, f1.z, f2.z));
  let c0 = stateC[i * 3u + 0u];
  let c1 = stateC[i * 3u + 1u];
  let c2 = stateC[i * 3u + 2u];
  let C = array<vec3f, 3>(
    vec3f(c0.x, c1.x, c2.x), vec3f(c0.y, c1.y, c2.y), vec3f(c0.z, c1.z, c2.z));
  // F update (MPM88 order, at P2G): F = (I + dt C) F.
  var incr = mpmIdent();
  for (var cc = 0; cc < 3; cc++) { incr[cc] = incr[cc] + u.dt * C[cc]; }
  F = mpmMul(incr, F);
  let sv = mpmSvd3(F);
  let e = log(max(sv.sig, vec3f(1e-6)));
  let harden = exp(u.hardening * (1.0 - Jp));
  let res = mpmConstitutive(e, u.mu * harden, u.bulkK * harden);
  if (res.projected != 0u) { atomicAdd(&mpmStats[0], 1u); }
  if (res.apex != 0u) { atomicAdd(&mpmStats[1], 1u); }
  // F = U diag(exp(eNew)) V^T; stress tau = U diag(tau) U^T
  // (the returned Hencky stress — reading it back through a
  // fixed-corotational formula would distort it, the PoC's
  // measured rule).
  var diagSig = mpmIdent();
  let sigN = exp(res.eNew);
  diagSig[0] = vec3f(sigN.x, 0.0, 0.0);
  diagSig[1] = vec3f(0.0, sigN.y, 0.0);
  diagSig[2] = vec3f(0.0, 0.0, sigN.z);
  let Fn = mpmMul(sv.U, mpmMul(diagSig, mpmTrans(sv.V)));
  stateF[i * 3u + 0u] = vec4f(Fn[0].x, Fn[1].x, Fn[2].x, Jp);
  stateF[i * 3u + 1u] = vec4f(Fn[0].y, Fn[1].y, Fn[2].y, 0.0);
  stateF[i * 3u + 2u] = vec4f(Fn[0].z, Fn[1].z, Fn[2].z, 0.0);
  var diagTau = mpmIdent();
  diagTau[0] = vec3f(res.tau.x, 0.0, 0.0);
  diagTau[1] = vec3f(0.0, res.tau.y, 0.0);
  diagTau[2] = vec3f(0.0, 0.0, res.tau.z);
  let tauT = mpmMul(sv.U, mpmMul(diagTau, mpmTrans(sv.U)));
  // affine = -dt * (4 pVol invDx^2) * tau + pMass * C
  let coef = 4.0 * u.pVol * u.invDx * u.invDx;
  var aff: array<vec3f, 3>;
  for (var cc = 0; cc < 3; cc++) {
    aff[cc] = (-u.dt * coef) * tauT[cc] + u.pMass * C[cc];
  }
  let dmin = vec3f(u.domainMinX, u.domainMinY, u.domainMinZ);
  let gx = (pos - dmin) * u.invDx;
  let base = vec3i(floor(gx - 0.5));
  let fx = gx - vec3f(base);
  let wx = mpmWeights1(fx.x); let wy = mpmWeights1(fx.y); let wz = mpmWeights1(fx.z);
  for (var ox = 0; ox < 3; ox++) {
    for (var oy = 0; oy < 3; oy++) {
      for (var oz = 0; oz < 3; oz++) {
        let node = base + vec3i(ox, oy, oz);
        if (node.x < 0 || node.y < 0 || node.z < 0
          || node.x >= i32(u.gridDimX) || node.y >= i32(u.gridDimY) || node.z >= i32(u.gridDimZ)) { continue; }
        let dpos = (vec3f(f32(ox), f32(oy), f32(oz)) - fx) * u.dx;
        let weight = wx[ox] * wy[oy] * wz[oz];
        let mom = weight * (u.pMass * vel + aff[0] * dpos.x + aff[1] * dpos.y + aff[2] * dpos.z);
        let nid = mpmNodeId(node.x, node.y, node.z);
        // HOTSPOT-03: claim the node for this substep's touched
        // list. atomicExchange against the current epoch has
        // exactly one winner per node; only the winner appends.
        // The claim is unconditional (even a zero-weight visit
        // claims), so the touched set is a superset of every
        // node G2P can read with a non-zero weight.
        let epoch = atomicLoad(&sparse[2]);
        if (atomicExchange(&sparse[4u + nid], epoch) != epoch) {
          let slot = atomicAdd(&sparse[0], 1u);
          let totalNodes = u.gridDimX * u.gridDimY * u.gridDimZ;
          atomicStore(&sparse[4u + totalNodes + slot], nid);
        }
        let id = nid * 4u;
        atomicAdd(&gridMomMass[id + 0u], mpmQuantize(mom.x * u.scale));
        atomicAdd(&gridMomMass[id + 1u], mpmQuantize(mom.y * u.scale));
        atomicAdd(&gridMomMass[id + 2u], mpmQuantize(mom.z * u.scale));
        atomicAdd(&gridMomMass[id + 3u], mpmQuantize(weight * u.pMass * u.scale));
      }
    }
  }
}
`;

const MPM_GRID_WGSL = MPM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> gridMomMass : array<atomic<i32>>;
@group(0) @binding(2) var<storage, read_write> gridVel : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> sparse : array<atomic<u32>>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  // HOTSPOT-03: this pass is dispatched indirectly with
  // ceil(touched / 256) workgroups and walks the touched list
  // written by p2g, instead of sweeping every grid node. The
  // per-node formula below is the shipped one, unchanged; the
  // node id comes from the list instead of the invocation id.
  let slot = gid.x;
  let touched = atomicLoad(&sparse[1]);
  if (slot >= touched) { return; }
  let total = u.gridDimX * u.gridDimY * u.gridDimZ;
  let id = atomicLoad(&sparse[4u + total + slot]);
  let mass = atomicLoad(&gridMomMass[id * 4u + 3u]);
  var v = vec3f(0.0);
  if (mass != 0) {
    v = vec3f(
      f32(atomicLoad(&gridMomMass[id * 4u + 0u])),
      f32(atomicLoad(&gridMomMass[id * 4u + 1u])),
      f32(atomicLoad(&gridMomMass[id * 4u + 2u]))) / f32(mass);
  }
  v.y += u.dt * u.gravityAccel;
  let gx = i32(u.gridDimX); let gy = i32(u.gridDimY); let gz = i32(u.gridDimZ);
  let x = i32(id % u.gridDimX);
  let y = i32((id / u.gridDimX) % u.gridDimY);
  let z = i32(id / (u.gridDimX * u.gridDimY));
  // Boundary rules (design section 1.2): the y == 0 layer is
  // zeroed, but particles clamp to min + 3dx and their
  // stencils reach only y >= 2, so the floor acts free-slip
  // for particles by default; the tangential constraint is
  // the opt-in weak form at y == 2 below. Every face removes
  // the outward normal component within the PoC's 3-node
  // band.
  if (y == 0) {
    v = vec3f(0.0);
  } else {
    if (x < 3 && v.x < 0.0) { v.x = 0.0; }
    if (x > gx - 4 && v.x > 0.0) { v.x = 0.0; }
    if (y < 3 && v.y < 0.0) { v.y = 0.0; }
    if (y > gy - 4 && v.y > 0.0) { v.y = 0.0; }
    if (z < 3 && v.z < 0.0) { v.z = 0.0; }
    if (z > gz - 4 && v.z > 0.0) { v.z = 0.0; }
    // Floor weak form (opt-in, GS-18 premise retake
    // section 7): at the lowest stencil node layer
    // (y == 2), zero the tangential components after
    // the normal removal above.
    if (u.floorNoslipLowest != 0u && y == 2) { v.x = 0.0; v.z = 0.0; }
  }
  gridVel[id] = vec4f(v, 0.0);
  // HOTSPOT-03: clear this node's accumulation for the next
  // substep. This thread is the node's only grid visitor and
  // g2p never reads gridMomMass, so folding the clear in here
  // replaces the shipped full-buffer enc.clearBuffer with
  // touched-node traffic only, and gridMomMass is all-zero
  // again when the pass ends.
  atomicStore(&gridMomMass[id * 4u + 0u], 0);
  atomicStore(&gridMomMass[id * 4u + 1u], 0);
  atomicStore(&gridMomMass[id * 4u + 2u], 0);
  atomicStore(&gridMomMass[id * 4u + 3u], 0);
}
`;

const MPM_G2P_WGSL = MPM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read>       gridVel : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> stateC  : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> mPos    : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> mVel    : array<vec4f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.nPart) { return; }
  let posW = mPos[i].w;
  let velW = mVel[i].w;
  var pos = mPos[i].xyz;
  // Parked particles (the state-cache sentinel position) are
  // not part of the scene: exit before the gather and the
  // clamp below can warp the sentinel into the domain
  // (GS-15). The test is the codebase's existing exact-
  // sentinel form (STATE_CACHE_PARKED_POSITION, the same
  // value the position pass writes for parked particles); a
  // real particle can never hold it, because positions are
  // clamped into the domain (size at most 100).
  if (all(pos == vec3f(0.0, -99999.0, 0.0))) { return; }
  let dmin = vec3f(u.domainMinX, u.domainMinY, u.domainMinZ);
  let gx = (pos - dmin) * u.invDx;
  let base = vec3i(floor(gx - 0.5));
  let fx = gx - vec3f(base);
  let wx = mpmWeights1(fx.x); let wy = mpmWeights1(fx.y); let wz = mpmWeights1(fx.z);
  var vel = vec3f(0.0);
  var C: array<vec3f, 3>;
  C[0] = vec3f(0.0); C[1] = vec3f(0.0); C[2] = vec3f(0.0);
  let factor = 4.0 * u.invDx * u.invDx;
  for (var ox = 0; ox < 3; ox++) {
    for (var oy = 0; oy < 3; oy++) {
      for (var oz = 0; oz < 3; oz++) {
        let node = base + vec3i(ox, oy, oz);
        if (node.x < 0 || node.y < 0 || node.z < 0
          || node.x >= i32(u.gridDimX) || node.y >= i32(u.gridDimY) || node.z >= i32(u.gridDimZ)) { continue; }
        let dpos = (vec3f(f32(ox), f32(oy), f32(oz)) - fx) * u.dx;
        let weight = wx[ox] * wy[oy] * wz[oz];
        let gv = gridVel[mpmNodeId(node.x, node.y, node.z)].xyz;
        vel += weight * gv;
        C[0] += factor * weight * gv * dpos.x;
        C[1] += factor * weight * gv * dpos.y;
        C[2] += factor * weight * gv * dpos.z;
      }
    }
  }
  pos += u.dt * vel;
  let lo = dmin + vec3f(3.0 * u.dx);
  let hi = dmin + vec3f(f32(u.gridDimX) * u.dx, f32(u.gridDimY) * u.dx, f32(u.gridDimZ) * u.dx) - vec3f(3.0 * u.dx);
  pos = clamp(pos, lo, hi);
  mPos[i] = vec4f(pos, posW);
  mVel[i] = vec4f(vel, velW);
  stateC[i * 3u + 0u] = vec4f(C[0].x, C[1].x, C[2].x, 0.0);
  stateC[i * 3u + 1u] = vec4f(C[0].y, C[1].y, C[2].y, 0.0);
  stateC[i * 3u + 2u] = vec4f(C[0].z, C[1].z, C[2].z, 0.0);
}
`;

// Fluid field advection (Phase 25): the WGSL twin of
// FLUID_ADVECT_FRAG (components/gpgpuShaderSimulationFluid.ts) —
// Semi-Lagrangian backward trace + 5-point Laplacian diffusion +
// exponential decay + optional vortex/perturbation forcing, one
// dispatch per frame over the resident 64x64 ping-pong grid.
// Sampling is manual bilinear with RepeatWrapping, matching the
// WebGL field render targets (LinearFilter + Repeat).
const FLUID_WGSL = /* wgsl */ `
struct FluidUniforms {
  delta        : f32,
  diffuse      : f32,
  decay        : f32,
  strength     : f32,
  time         : f32,
  extForce     : f32,
  influence    : f32,
  scale        : f32,
  enabled      : f32,
};

@group(0) @binding(0) var<uniform>             fu : FluidUniforms;
@group(0) @binding(1) var<storage, read>       fluidIn : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> fluidOut : array<vec4f>;

fn fluidWrap64(i: i32) -> i32 { return ((i % 64) + 64) % 64; }
fn fluidTexel(x: i32, y: i32) -> vec2f {
  return fluidIn[u32(fluidWrap64(y) * 64 + fluidWrap64(x))].xy;
}
fn fluidSample(uv: vec2f) -> vec2f {
  let p = uv * 64.0 - 0.5;
  let base = floor(p);
  let fr = p - base;
  let x0 = i32(base.x);
  let y0 = i32(base.y);
  let c00 = fluidTexel(x0, y0);
  let c10 = fluidTexel(x0 + 1, y0);
  let c01 = fluidTexel(x0, y0 + 1);
  let c11 = fluidTexel(x0 + 1, y0 + 1);
  return mix(mix(c00, c10, fr.x), mix(c01, c11, fr.x), fr.y);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= 64u || gid.y >= 64u) { return; }
  let idx = gid.y * 64u + gid.x;
  let uv = (vec2f(f32(gid.x), f32(gid.y)) + 0.5) / 64.0;
  let vel = fluidIn[idx].xy;
  let ts = 1.0 / 64.0;
  // Semi-Lagrangian backward trace
  let backPos = uv - vel * fu.delta * ts * 80.0;
  let advVel = fluidSample(backPos);
  // 5-point Laplacian diffusion
  let vL = fluidSample(uv + vec2f(-ts, 0.0));
  let vR = fluidSample(uv + vec2f(ts, 0.0));
  let vB = fluidSample(uv + vec2f(0.0, -ts));
  let vT = fluidSample(uv + vec2f(0.0, ts));
  let lap = vL + vR + vB + vT - 4.0 * advVel;
  var newVel = advVel + fu.diffuse * lap;
  // Exponential decay
  newVel *= 1.0 - fu.decay * fu.delta * 60.0;
  // External forcing: rotating vortex + periodic perturbation
  if (fu.extForce > 0.5) {
    let c = uv - 0.5;
    let r = length(c) + 0.001;
    let rot = vec2f(-c.y, c.x) / (r * r + 0.1);
    newVel += rot * fu.strength * fu.delta * 2.0;
    let t = fu.time * 0.3;
    let perturb = vec2f(sin(uv.y * 6.2832 + t), cos(uv.x * 6.2832 - t)) * fu.strength * 0.3 * fu.delta;
    newVel += perturb;
  }
  fluidOut[idx] = vec4f(newVel, 0.0, 1.0);
}
`;

// FLIP 3D solver (Phase 26): the WGSL twin of the atlas-packed
// solver in components/gpgpuShaderSimulationFlip3d.ts, stepped
// by the orchestration twin in stepWebGPUCompute (the buffer
// discipline of components/gpgpuFlip3dPasses.ts, verbatim). The
// grid lives in storage buffers indexed by atlas texel — tile =
// z slice, per-cell ClampToEdge (pyroFetch semantics) — so the
// sampling is manual everywhere, the twin of the WebGL pass's
// uManualTrilinear path (mathematically the same lerps as the
// hardware path). One module, eleven entry points; each pass
// gets its own explicit bind group layout in init.
//
// P2G is the one scatter: WGSL has no float atomics and no
// additive blending, so the transfer buffer is fixed-point
// (array<atomic<i32>>, scale 2^10). Integer addition commutes,
// so the accumulation is order-independent — deterministic,
// where the WebGL blend accumulation is not. Composite / phi
// read the deposits back as value / 2^10.
// -------------------------------------------------------------------
// U5-2 stage 1+2 (#531) — the foundation pass group and the
// snow law's passes. The pass order per substep is the
// timing-(a) order of determination Q-03: p2g-snow (stress
// from the committed generation; Fe/Fp are NOT written) ->
// prep -> grid (the shipped passes, unchanged) -> g2p-snow
// (candidate pos/vel/C) -> material (candidate Fe/Fp;
// failures marked in the reason record) -> commit (the
// generation advances, or the stop latch rises). A frame
// ends with the present pass, which publishes the committed
// generation's positions / velocities (and restores them
// when the latch stands). The sand pass group above is not
// modified by this unit.
// -------------------------------------------------------------------

// Foundation init: Fe = Fp = I and C = 0 in BOTH generations
// (the role exchange must never read an unwritten side).
// Row 0's w carries Jp (= 1) in the Fp rows and mirrors it
// in the Fe rows (the sand F slot's precedent: p2g reads Jp
// from the Fe rows, so the snow p2g needs no Fp binding).
const MPM_INIT_FOUNDATION_WGSL = MPM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> stateF  : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> stateFeB : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> stateFpA : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> stateFpB : array<vec4f>;
@group(0) @binding(5) var<storage, read_write> stateC  : array<vec4f>;
@group(0) @binding(6) var<storage, read_write> stateCB : array<vec4f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u.nPart) { return; }
  let r0 = vec4f(1.0, 0.0, 0.0, 1.0);
  let r1 = vec4f(0.0, 1.0, 0.0, 0.0);
  let r2 = vec4f(0.0, 0.0, 1.0, 0.0);
  let z = vec4f(0.0);
  stateF[i * 3u + 0u] = r0; stateF[i * 3u + 1u] = r1; stateF[i * 3u + 2u] = r2;
  stateFeB[i * 3u + 0u] = r0; stateFeB[i * 3u + 1u] = r1; stateFeB[i * 3u + 2u] = r2;
  stateFpA[i * 3u + 0u] = r0; stateFpA[i * 3u + 1u] = r1; stateFpA[i * 3u + 2u] = r2;
  stateFpB[i * 3u + 0u] = r0; stateFpB[i * 3u + 1u] = r1; stateFpB[i * 3u + 2u] = r2;
  stateC[i * 3u + 0u] = z; stateC[i * 3u + 1u] = z; stateC[i * 3u + 2u] = z;
  stateCB[i * 3u + 0u] = z; stateCB[i * 3u + 1u] = z; stateCB[i * 3u + 2u] = z;
}
`;

const MPM_P2G_SNOW_WGSL = MPM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read>       mPos      : array<vec4f>;
@group(0) @binding(2) var<storage, read>       mVel      : array<vec4f>;
@group(0) @binding(3) var<storage, read>       stateF    : array<vec4f>;
@group(0) @binding(4) var<storage, read>       stateC    : array<vec4f>;
@group(0) @binding(5) var<storage, read_write> gridMomMass : array<atomic<i32>>;
@group(0) @binding(6) var<storage, read_write> mpmStats  : array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> sparse    : array<atomic<u32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  // Foundation gate: while the stop latch stands the
  // substep does not happen.
  if (atomicLoad(&mpmStats[7]) != 0u) { return; }
  let i = gid.x;
  if (i >= u.nPart) { return; }
  let pos = mPos[i].xyz;
  let vel = mVel[i].xyz;
  let f0 = stateF[i * 3u + 0u];
  let f1 = stateF[i * 3u + 1u];
  let f2 = stateF[i * 3u + 2u];
  // Jp of the committed generation, mirrored in the Fe
  // rows' row-0 w (see the foundation init).
  let Jp = f0.w;
  let Fe = mpmLoadMat(f0, f1, f2);
  let C = mpmLoadMat(
    stateC[i * 3u + 0u], stateC[i * 3u + 1u], stateC[i * 3u + 2u]);
  // Stress from the committed generation only (timing (a)):
  // Fe is not updated in this pass. The hardening reads the
  // committed Fp's Jp (source point #7); on this path the
  // uniform's bulkK slot carries lambda (see the step).
  let h = exp(u.xi * (1.0 - Jp));
  let tauT = mpmSnowTau(Fe, u.mu * h, u.bulkK * h);
  // affine = -dt * (4 pVol invDx^2) * tau + pMass * C
  let coef = 4.0 * u.pVol * u.invDx * u.invDx;
  var aff: array<vec3f, 3>;
  for (var cc = 0; cc < 3; cc++) {
    aff[cc] = (-u.dt * coef) * tauT[cc] + u.pMass * C[cc];
  }
  let dmin = vec3f(u.domainMinX, u.domainMinY, u.domainMinZ);
  let gx = (pos - dmin) * u.invDx;
  let base = vec3i(floor(gx - 0.5));
  let fx = gx - vec3f(base);
  let wx = mpmWeights1(fx.x); let wy = mpmWeights1(fx.y); let wz = mpmWeights1(fx.z);
  for (var ox = 0; ox < 3; ox++) {
    for (var oy = 0; oy < 3; oy++) {
      for (var oz = 0; oz < 3; oz++) {
        let node = base + vec3i(ox, oy, oz);
        if (node.x < 0 || node.y < 0 || node.z < 0
          || node.x >= i32(u.gridDimX) || node.y >= i32(u.gridDimY) || node.z >= i32(u.gridDimZ)) { continue; }
        let dpos = (vec3f(f32(ox), f32(oy), f32(oz)) - fx) * u.dx;
        let weight = wx[ox] * wy[oy] * wz[oz];
        let mom = weight * (u.pMass * vel + aff[0] * dpos.x + aff[1] * dpos.y + aff[2] * dpos.z);
        let nid = mpmNodeId(node.x, node.y, node.z);
        // Touched-list claim (the shipped HOTSPOT-03 form).
        let epoch = atomicLoad(&sparse[2]);
        if (atomicExchange(&sparse[4u + nid], epoch) != epoch) {
          let slot = atomicAdd(&sparse[0], 1u);
          let totalNodes = u.gridDimX * u.gridDimY * u.gridDimZ;
          atomicStore(&sparse[4u + totalNodes + slot], nid);
        }
        // S-7 (diagnostic only, determination Q-09): a
        // contribution at or beyond the i32 range saturates
        // in mpmQuantize; record that it happened.
        if (abs(mom.x * u.scale) >= 2147483648.0 || abs(mom.y * u.scale) >= 2147483648.0
          || abs(mom.z * u.scale) >= 2147483648.0
          || abs(weight * u.pMass * u.scale) >= 2147483648.0) {
          atomicOr(&mpmStats[2], MPM_REASON_S7);
        }
        let id = nid * 4u;
        atomicAdd(&gridMomMass[id + 0u], mpmQuantize(mom.x * u.scale));
        atomicAdd(&gridMomMass[id + 1u], mpmQuantize(mom.y * u.scale));
        atomicAdd(&gridMomMass[id + 2u], mpmQuantize(mom.z * u.scale));
        atomicAdd(&gridMomMass[id + 3u], mpmQuantize(weight * u.pMass * u.scale));
      }
    }
  }
}
`;

const MPM_G2P_SNOW_WGSL = MPM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read>       gridVel : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> stateC  : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> mPos    : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> mVel    : array<vec4f>;
@group(0) @binding(5) var<storage, read_write> mpmStats : array<atomic<u32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (atomicLoad(&mpmStats[7]) != 0u) { return; }
  let i = gid.x;
  if (i >= u.nPart) { return; }
  let posW = mPos[i].w;
  let velW = mVel[i].w;
  var pos = mPos[i].xyz;
  // Parked particles (the shipped GS-15 sentinel rule) are
  // not part of the scene: no gather, no candidate C.
  if (all(pos == vec3f(0.0, -99999.0, 0.0))) { return; }
  let dmin = vec3f(u.domainMinX, u.domainMinY, u.domainMinZ);
  let gx = (pos - dmin) * u.invDx;
  let base = vec3i(floor(gx - 0.5));
  let fx = gx - vec3f(base);
  let wx = mpmWeights1(fx.x); let wy = mpmWeights1(fx.y); let wz = mpmWeights1(fx.z);
  var vel = vec3f(0.0);
  var C: array<vec3f, 3>;
  C[0] = vec3f(0.0); C[1] = vec3f(0.0); C[2] = vec3f(0.0);
  let factor = 4.0 * u.invDx * u.invDx;
  for (var ox = 0; ox < 3; ox++) {
    for (var oy = 0; oy < 3; oy++) {
      for (var oz = 0; oz < 3; oz++) {
        let node = base + vec3i(ox, oy, oz);
        if (node.x < 0 || node.y < 0 || node.z < 0
          || node.x >= i32(u.gridDimX) || node.y >= i32(u.gridDimY) || node.z >= i32(u.gridDimZ)) { continue; }
        let dpos = (vec3f(f32(ox), f32(oy), f32(oz)) - fx) * u.dx;
        let weight = wx[ox] * wy[oy] * wz[oz];
        let gv = gridVel[mpmNodeId(node.x, node.y, node.z)].xyz;
        vel += weight * gv;
        C[0] += factor * weight * gv * dpos.x;
        C[1] += factor * weight * gv * dpos.y;
        C[2] += factor * weight * gv * dpos.z;
      }
    }
  }
  pos += u.dt * vel;
  let lo = dmin + vec3f(3.0 * u.dx);
  let hi = dmin + vec3f(f32(u.gridDimX) * u.dx, f32(u.gridDimY) * u.dx, f32(u.gridDimZ) * u.dx) - vec3f(3.0 * u.dx);
  pos = clamp(pos, lo, hi);
  mPos[i] = vec4f(pos, posW);
  mVel[i] = vec4f(vel, velW);
  let stored = mpmStoreMat(C, 0.0);
  stateC[i * 3u + 0u] = stored[0];
  stateC[i * 3u + 1u] = stored[1];
  stateC[i * 3u + 2u] = stored[2];
  // S-1 (kinematics half): a non-finite candidate position
  // or velocity fails the substep at the commit boundary.
  // (The clamp above maps infinities into the domain and
  // NaN propagates; both are caught here — clamp(NaN) is
  // NaN in WGSL, and an infinity clamped to hi/lo is a
  // finite but wrong value produced from a non-finite
  // velocity, which the velocity check catches.)
  if (!mpmFinite3(pos) || !mpmFinite3(vel)) {
    atomicOr(&mpmStats[2], MPM_REASON_S1);
    atomicAdd(&mpmStats[5], 1u);
    atomicMin(&mpmStats[4], i);
  }
}
`;

const MPM_MATERIAL_WGSL = MPM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read>       candC   : array<vec4f>;
@group(0) @binding(2) var<storage, read>       stateF  : array<vec4f>;
@group(0) @binding(3) var<storage, read>       stateFp : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> candF   : array<vec4f>;
@group(0) @binding(5) var<storage, read_write> candFp  : array<vec4f>;
@group(0) @binding(6) var<storage, read_write> mpmStats : array<atomic<u32>>;
@group(0) @binding(7) var<storage, read>       mPos    : array<vec4f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (atomicLoad(&mpmStats[7]) != 0u) { return; }
  let i = gid.x;
  if (i >= u.nPart) { return; }
  // Parked particles are not judged: g2p wrote no candidate
  // C for them, so their candidate C is stale by design.
  if (all(mPos[i].xyz == vec3f(0.0, -99999.0, 0.0))) { return; }
  let Fe = mpmLoadMat(
    stateF[i * 3u + 0u], stateF[i * 3u + 1u], stateF[i * 3u + 2u]);
  let Fp = mpmLoadMat(
    stateFp[i * 3u + 0u], stateFp[i * 3u + 1u], stateFp[i * 3u + 2u]);
  let C = mpmLoadMat(
    candC[i * 3u + 0u], candC[i * 3u + 1u], candC[i * 3u + 2u]);
  // Trial Fe = (I + dt C) Fe (source eq. (11), the velocity
  // gradient carried by C), in the stored form.
  var incr = mpmIdent();
  for (var cc = 0; cc < 3; cc++) { incr[cc] = incr[cc] + u.dt * C[cc]; }
  let trial = mpmMul(Fe, incr);
  var stopBits = 0u;
  var diagBits = 0u;
  if (!mpmFiniteMat(trial)) {
    stopBits |= MPM_REASON_S1;
  } else if (mpmDet3(trial) <= 0.0) {
    // S-2: inversion, read from det directly (singular
    // values are non-negative by construction — Q-08 §2).
    stopBits |= MPM_REASON_S2;
  }
  if (stopBits == 0u) {
    let sv = mpmSvd3(trial);
    let sigMin = min(sv.sig.x, min(sv.sig.y, sv.sig.z));
    if (sigMin <= MPM_S4_SIGMA_MIN) {
      stopBits |= MPM_REASON_S4;
    } else if (mpmSvdResidual(trial, sv) > MPM_S4_RESIDUAL_MAX) {
      stopBits |= MPM_REASON_S4;
    }
    if (sigMin < MPM_S3_SIGMA_MIN) { diagBits |= MPM_REASON_S3; }
    if (stopBits == 0u) {
      // The clamp (source §5/§7) and the plastic move:
      // Fe+ = U diag(clamped) V^T; Fp+ = (Fe+)^{-1} trial Fp
      // (eq. (12)), so the total F is preserved.
      let sc = clamp(sv.sig, vec3f(1.0 - u.thetaC), vec3f(1.0 + u.thetaS));
      let FeNext = mpmMul(mpmMul(sv.U, mpmDiag3(sc)), mpmTrans(sv.V));
      let Minv = mpmMul(mpmMul(sv.V, mpmDiag3(vec3f(1.0) / sc)), mpmTrans(sv.U));
      let FpNext = mpmMul(mpmMul(Fp, trial), Minv);
      if (!mpmFiniteMat(FeNext) || !mpmFiniteMat(FpNext)) {
        stopBits |= MPM_REASON_S1;
      } else if (mpmDet3(FpNext) <= 0.0) {
        stopBits |= MPM_REASON_S2;
      } else {
        let JpNext = mpmDet3(FpNext);
        let feStored = mpmStoreMat(FeNext, JpNext);
        candF[i * 3u + 0u] = feStored[0];
        candF[i * 3u + 1u] = feStored[1];
        candF[i * 3u + 2u] = feStored[2];
        let fpStored = mpmStoreMat(FpNext, JpNext);
        candFp[i * 3u + 0u] = fpStored[0];
        candFp[i * 3u + 1u] = fpStored[1];
        candFp[i * 3u + 2u] = fpStored[2];
      }
    }
  }
  if (diagBits != 0u) { atomicOr(&mpmStats[2], diagBits); }
  if (stopBits != 0u) {
    atomicOr(&mpmStats[2], stopBits);
    atomicAdd(&mpmStats[5], 1u);
    atomicMin(&mpmStats[4], i);
  }
}
`;

// The commit pass (one thread, at the substep boundary):
// when the record carries a stop bit, the latch rises and
// the generation does NOT advance — the candidate is
// discarded by never being bound as committed (the CPU-side
// role bookkeeping is corrected against word 6 at the
// stats settle). Otherwise the committed generation
// advances by one.
const MPM_COMMIT_WGSL = MPM_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> mpmStats : array<atomic<u32>>;

@compute @workgroup_size(1)
fn main() {
  let bits = atomicLoad(&mpmStats[2]);
  if ((bits & MPM_STOP_MASK) != 0u) {
    atomicStore(&mpmStats[7], 1u);
  } else {
    atomicStore(&mpmStats[6], atomicLoad(&mpmStats[6]) + 1u);
  }
}
`;

// The present pass: publishes the committed generation's
// positions / velocities. mode 1 = force snapshot (the init
// frame, before the substeps); mode 0 = auto: snapshot
// while no stop stands, restore while the latch stands.
const MPM_PRESENT_UNIFORM_BYTES = 16;
const MPM_PRESENT_WGSL = /* wgsl */ `
struct MpmPresentUniforms {
  mode : u32,
  nPart : u32,
};
@group(0) @binding(0) var<uniform> pu : MpmPresentUniforms;
@group(0) @binding(1) var<storage, read>       mpmStatsWords : array<u32>;
@group(0) @binding(2) var<storage, read_write> mPos : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> mVel : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> posCommitted : array<vec4f>;
@group(0) @binding(5) var<storage, read_write> velCommitted : array<vec4f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= pu.nPart) { return; }
  if (pu.mode == 1u || mpmStatsWords[7] == 0u) {
    posCommitted[i] = mPos[i];
    velCommitted[i] = mVel[i];
  } else {
    mPos[i] = posCommitted[i];
    mVel[i] = velCommitted[i];
  }
}
`;

const FLIP3D_FIXED_SCALE = 1024.0;
// WC-KI1 wiring (DEM<->FLIP pair, design WC_KI1_DEM_FLIP_DESIGN_20261207):
// the DEM deposit channel and the reaction channel are fixed-point
// at scale 2^8, not 2^10 — their deposits carry a particle MASS
// factor (the DEM plan's mass reaches ~512 for the largest grains)
// on top of the trilinear weight, so the coarser scale keeps the
// per-cell accumulation two orders of magnitude inside i32 while
// the weight-quantisation step (1/256 of a mass-weighted unit)
// stays far below the composite's other error sources. The
// quantise-the-weight-first discipline is the splat's own: the
// momentum deposit is computed FROM the quantised mass-weight, so
// the composite's ratio is a true weighted average bounded by the
// depositors' velocities.
const FLIP3D_DEM_FIXED_SCALE = 256.0;
// The liquid density for the composite's mass weighting, in the
// DEM plan's own mass convention: the plan's unit mass is the
// R = 0.5 reference sphere (lib/gpgpuGrains.ts
// GRAINS_DEM_REFERENCE_RADIUS, mass = (R / 0.5)^3), whose volume
// is (4/3) * pi * 0.5^3 = pi / 6, so the implied density is
// 6 / pi mass per unit volume. The composite's liquid particle
// mass is DEM_FLIP_LIQUID_DENSITY * domainVolume / particleCount
// — the twin's m_l = rho * particle volume (design section 4) on
// the same mass basis as the DEM side, so the registration's
// calibration scale stays 1 (design section 3.6). This is a
// definition, not a calibration dial.
const DEM_FLIP_LIQUID_DENSITY = 6.0 / Math.PI;
const FLIP3D_WGSL_COMMON = /* wgsl */ `
struct FlipU {
  gridN        : f32,
  atlasW       : u32,
  atlasH       : u32,
  tilesX       : u32,
  avgWeight    : f32,
  delta        : f32,
  alpha        : f32,
  sigma        : f32,
  epsilon      : f32,
  maxSpeed     : f32,
  bounceRadius : f32,
  fluidScale   : f32,
  particleCount : u32,
  // WC-KI1 wiring: the composite's mass weighting. liquidMass is
  // the per-particle liquid mass (see DEM_FLIP_LIQUID_DENSITY);
  // demCouple is 1 exactly while the DEM<->FLIP pair's grid side
  // stands (the step's engagement condition) and gates every
  // DEM-channel read, so a disengaged step's composite is the
  // legacy form bit for bit; demMass is the DEM plan's particle
  // mass, the deposit pass's mass-weight factor.
  liquidMass   : f32,
  demCouple    : u32,
  demMass      : f32,
};
fn flipTexelOf(u: FlipU, cellRaw: vec3f) -> u32 {
  let c = clamp(cellRaw, vec3f(0.0), vec3f(u.gridN - 1.0));
  let z = u32(c.z);
  let tileX = z % u.tilesX;
  let tileY = z / u.tilesX;
  let tx = tileX * u32(u.gridN) + u32(c.x);
  let ty = tileY * u32(u.gridN) + u32(c.y);
  return ty * u.atlasW + tx;
}
// Per-texel kernel addressing: returns (cellX, cellY, cellZ,
// outsideFlag) for an atlas texel index. Texels whose slice
// index reaches gridN (the 96^3 layout has spare tiles) are
// outside and take each pass's documented outside value.
fn flipCellOfTexel(u: FlipU, idx: u32) -> vec4f {
  let tx = idx % u.atlasW;
  let ty = idx / u.atlasW;
  let n = u32(u.gridN);
  let tileX = tx / n;
  let cx = tx % n;
  let tileY = ty / n;
  let cy = ty % n;
  let z = tileY * u.tilesX + tileX;
  return vec4f(f32(cx), f32(cy), f32(z), select(0.0, 1.0, z >= n));
}
fn flipAtlasTexels(u: FlipU) -> u32 { return u.atlasW * u.atlasH; }
`;

const FLIP3D_SPLAT_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       posIn : array<vec4f>;
@group(0) @binding(2) var<storage, read>       velIn : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> transferI : array<atomic<i32>>;
// WC-KI1 wiring: the particle-kind mask (1 = DEM-owned, see
// updateWebGPUDemKindData). Bound on every splat; while no kind
// data stands the buffer is all zeros (every particle liquid)
// and while the pair is disengaged (u.demCouple == 0) it is
// never read, so the legacy splat is bit-identical.
@group(0) @binding(4) var<storage, read>       kindIn : array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= u.particleCount) { return; }
  // DEM-owned particles deposit through the dedicated DEM
  // channel (FLIP3D_DEPOSIT_WGSL), never the liquid transfer:
  // the liquid occupancy (phi) must not see them.
  if (u.demCouple != 0u && kindIn[idx] != 0u) { return; }
  let pos = posIn[idx].xyz;
  let vel = velIn[idx].xyz;
  let extent = u.bounceRadius * u.fluidScale;
  let g = (pos / (2.0 * extent) + 0.5) * u.gridN - 0.5;
  let base = floor(g);
  let frac = g - base;
  for (var oz = 0; oz <= 1; oz++) {
    for (var oy = 0; oy <= 1; oy++) {
      for (var ox = 0; ox <= 1; ox++) {
        let off = vec3f(f32(ox), f32(oy), f32(oz));
        let axisW = mix(1.0 - frac, frac, off);
        let w = axisW.x * axisW.y * axisW.z;
        let cell = base + off;
        if (w <= 0.0 || cell.x < 0.0 || cell.y < 0.0 || cell.z < 0.0
            || cell.x > u.gridN - 1.0 || cell.y > u.gridN - 1.0 || cell.z > u.gridN - 1.0) {
          continue;
        }
        let t = flipTexelOf(u, cell) * 4u;
        // Quantise the WEIGHT first and weight the momentum by
        // the quantised weight: the composite's momentum/weight
        // ratio is then a true weighted average of deposited
        // velocities, bounded by the fastest depositor. The
        // naive form (round(vel*w*S) beside round(w*S)) lets a
        // fast particle's momentum survive rounding in a corner
        // whose weight rounds to ~0, and the composite divides
        // it by that near-zero weight — fabricated grid
        // velocities far above any particle's, which the G2P
        // coupling then injects back (the Phase 26 gate's
        // runaway: transfer ratio 187 vs particle max 43).
        let wq = i32(round(w * ${FLIP3D_FIXED_SCALE}));
        if (wq <= 0) { continue; }
        atomicAdd(&transferI[t + 0u], i32(round(vel.x * f32(wq))));
        atomicAdd(&transferI[t + 1u], i32(round(vel.y * f32(wq))));
        atomicAdd(&transferI[t + 2u], i32(round(vel.z * f32(wq))));
        atomicAdd(&transferI[t + 3u], wq);
      }
    }
  }
}
`;

// WC-KI1 wiring: the DEM deposit — the FLIP block's own pass
// (design section 3.2 rule 2: the grid's writers live in the
// FLIP block; the DEM side only decides the input). DEM-owned
// particles deposit MOMENTUM into the dedicated DEM channel:
// per corner, the mass-weight mq = round(m_dem * w * S_dem) is
// quantised FIRST and the momentum deposit is vel * mq, exactly
// the splat's quantise-the-weight-first discipline with the
// mass folded into the weight. Read back at / S_dem the channel
// holds (sum w * m * vel, sum w * m) per cell, which the
// composite mass-weights against the liquid transfer. The
// stencil (frame-start positions, out-of-domain corners
// dropped) is the splat's own.
const FLIP3D_DEPOSIT_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       posIn : array<vec4f>;
@group(0) @binding(2) var<storage, read>       velIn : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> demTransferI : array<atomic<i32>>;
@group(0) @binding(4) var<storage, read>       kindIn : array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= u.particleCount) { return; }
  if (kindIn[idx] == 0u) { return; }
  let pos = posIn[idx].xyz;
  let vel = velIn[idx].xyz;
  let extent = u.bounceRadius * u.fluidScale;
  let g = (pos / (2.0 * extent) + 0.5) * u.gridN - 0.5;
  let base = floor(g);
  let frac = g - base;
  for (var oz = 0; oz <= 1; oz++) {
    for (var oy = 0; oy <= 1; oy++) {
      for (var ox = 0; ox <= 1; ox++) {
        let off = vec3f(f32(ox), f32(oy), f32(oz));
        let axisW = mix(1.0 - frac, frac, off);
        let w = axisW.x * axisW.y * axisW.z;
        let cell = base + off;
        if (w <= 0.0 || cell.x < 0.0 || cell.y < 0.0 || cell.z < 0.0
            || cell.x > u.gridN - 1.0 || cell.y > u.gridN - 1.0 || cell.z > u.gridN - 1.0) {
          continue;
        }
        let t = flipTexelOf(u, cell) * 4u;
        let mq = i32(round(u.demMass * w * ${FLIP3D_DEM_FIXED_SCALE}));
        if (mq <= 0) { continue; }
        atomicAdd(&demTransferI[t + 0u], i32(round(vel.x * f32(mq))));
        atomicAdd(&demTransferI[t + 1u], i32(round(vel.y * f32(mq))));
        atomicAdd(&demTransferI[t + 2u], i32(round(vel.z * f32(mq))));
        atomicAdd(&demTransferI[t + 3u], mq);
      }
    }
  }
}
`;

const FLIP3D_TRANSFER_READ = /* wgsl */ `
fn flipTransferAt(cell: vec3f) -> vec4f {
  let t = flipTexelOf(u, cell) * 4u;
  return vec4f(f32(atomicLoad(&transferI[t + 0u])),
               f32(atomicLoad(&transferI[t + 1u])),
               f32(atomicLoad(&transferI[t + 2u])),
               f32(atomicLoad(&transferI[t + 3u]))) / ${FLIP3D_FIXED_SCALE};
}
`;

const FLIP3D_COMPOSITE_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read_write> transferI : array<atomic<i32>>;
@group(0) @binding(2) var<storage, read_write> dataOut : array<vec4f>;
// WC-KI1 wiring: the DEM deposit channel and the reaction
// channel (both fixed-point at FLIP3D_DEM_FIXED_SCALE; the
// reaction channel's w component is always 0 — a reaction is a
// momentum correction, not matter). Bound on every composite;
// read only while u.demCouple stands.
@group(0) @binding(3) var<storage, read_write> demTransferI : array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> reactionI : array<atomic<i32>>;
${FLIP3D_TRANSFER_READ}
fn flipDemAt(cell: vec3f) -> vec4f {
  let t = flipTexelOf(u, cell) * 4u;
  return vec4f(f32(atomicLoad(&demTransferI[t + 0u])),
               f32(atomicLoad(&demTransferI[t + 1u])),
               f32(atomicLoad(&demTransferI[t + 2u])),
               f32(atomicLoad(&demTransferI[t + 3u]))) / ${FLIP3D_DEM_FIXED_SCALE};
}
fn flipReactionAt(cell: vec3f) -> vec4f {
  let t = flipTexelOf(u, cell) * 4u;
  return vec4f(f32(atomicLoad(&reactionI[t + 0u])),
               f32(atomicLoad(&reactionI[t + 1u])),
               f32(atomicLoad(&reactionI[t + 2u])),
               f32(atomicLoad(&reactionI[t + 3u]))) / ${FLIP3D_DEM_FIXED_SCALE};
}
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(0.0); return; }
  let tr = flipTransferAt(co.xyz);
  let w = tr.w;
  var vel = select(vec3f(0.0), tr.xyz / w, w > 1e-6);
  let cov = clamp(w / max(u.avgWeight, 1e-4), 0.0, 1.0);
  if (u.demCouple != 0u) {
    // Mass-weighted composite (design section 3.2): the cell
    // velocity is the total momentum over the total mass, the
    // liquid part from the liquid transfer at the defined
    // per-particle liquid mass, the DEM part from the DEM
    // channel (already mass-weighted at deposit), plus the
    // previous step's reaction deposits (the -J ledger of the
    // boundary applications, design section 3.4). The coverage
    // stays the LIQUID coverage: the DEM channel never feeds
    // phi's occupancy.
    let dm = flipDemAt(co.xyz);
    let rx = flipReactionAt(co.xyz);
    let mLiq = w * u.liquidMass;
    let mTot = mLiq + dm.w;
    if (mTot > 1e-6) {
      vel = (tr.xyz * u.liquidMass + dm.xyz + rx.xyz) / mTot;
    }
  }
  dataOut[idx] = vec4f(vel, cov);
}
`;

const FLIP3D_PHI_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read_write> transferI : array<atomic<i32>>;
@group(0) @binding(2) var<storage, read_write> dataOut : array<vec4f>;
${FLIP3D_TRANSFER_READ}
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(1.0, 0.0, 0.0, 1.0); return; }
  let cell = co.xyz;
  var sum = 0.0;
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        let w = flipTransferAt(cell + vec3f(f32(dx), f32(dy), f32(dz))).w;
        sum += clamp(w / max(u.avgWeight, 1e-4), 0.0, 1.0);
      }
    }
  }
  let chi = sum / 27.0;
  let phi = (0.5 - chi) * 2.0;
  dataOut[idx] = vec4f(phi, chi, 0.0, 1.0);
}
`;

const FLIP3D_PHI_ADVECT_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       phiIn : array<vec4f>;
@group(0) @binding(2) var<storage, read>       velIn : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> transferI : array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> dataOut : array<vec4f>;
${FLIP3D_TRANSFER_READ}
fn fetchPhi(cell: vec3f) -> vec4f { return phiIn[flipTexelOf(u, cell)]; }
fn samplePhi(p: vec3f) -> vec4f {
  let pc = clamp(p, vec3f(0.0), vec3f(u.gridN - 1.0));
  let b = floor(pc);
  let f = pc - b;
  let c000 = fetchPhi(b);
  let c100 = fetchPhi(b + vec3f(1.0, 0.0, 0.0));
  let c010 = fetchPhi(b + vec3f(0.0, 1.0, 0.0));
  let c110 = fetchPhi(b + vec3f(1.0, 1.0, 0.0));
  let c001 = fetchPhi(b + vec3f(0.0, 0.0, 1.0));
  let c101 = fetchPhi(b + vec3f(1.0, 0.0, 1.0));
  let c011 = fetchPhi(b + vec3f(0.0, 1.0, 1.0));
  let c111 = fetchPhi(b + vec3f(1.0, 1.0, 1.0));
  return mix(mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y),
             mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y), f.z);
}
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(1.0, 0.0, 0.0, 1.0); return; }
  let cell = co.xyz;
  let vel = velIn[flipTexelOf(u, cell)].xyz;
  let back = cell - vel * u.delta;
  let adv = samplePhi(back).rg;
  let occ = clamp(flipTransferAt(cell).w / max(u.avgWeight, 1e-4), 0.0, 1.0);
  let chi = max(adv.y, occ);
  let phi = (0.5 - chi) * 2.0;
  dataOut[idx] = vec4f(phi, chi, 0.0, 1.0);
}
`;

const FLIP3D_VISCOSITY_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       velStar : array<vec4f>;
@group(0) @binding(2) var<storage, read>       velIter : array<vec4f>;
@group(0) @binding(3) var<storage, read>       phiIn : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> dataOut : array<vec4f>;
fn fetchIter(cell: vec3f) -> vec4f { return velIter[flipTexelOf(u, cell)]; }
fn fetchPhi(cell: vec3f) -> vec4f { return phiIn[flipTexelOf(u, cell)]; }
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(0.0); return; }
  let cell = co.xyz;
  let iter = fetchIter(cell).xyz;
  if (fetchPhi(cell).g < 0.5) { dataOut[idx] = vec4f(iter, 1.0); return; }
  var sum = vec3f(0.0);
  sum += select(iter, fetchIter(cell + vec3f(1.0, 0.0, 0.0)).xyz, fetchPhi(cell + vec3f(1.0, 0.0, 0.0)).g >= 0.5);
  sum += select(iter, fetchIter(cell - vec3f(1.0, 0.0, 0.0)).xyz, fetchPhi(cell - vec3f(1.0, 0.0, 0.0)).g >= 0.5);
  sum += select(iter, fetchIter(cell + vec3f(0.0, 1.0, 0.0)).xyz, fetchPhi(cell + vec3f(0.0, 1.0, 0.0)).g >= 0.5);
  sum += select(iter, fetchIter(cell - vec3f(0.0, 1.0, 0.0)).xyz, fetchPhi(cell - vec3f(0.0, 1.0, 0.0)).g >= 0.5);
  sum += select(iter, fetchIter(cell + vec3f(0.0, 0.0, 1.0)).xyz, fetchPhi(cell + vec3f(0.0, 0.0, 1.0)).g >= 0.5);
  sum += select(iter, fetchIter(cell - vec3f(0.0, 0.0, 1.0)).xyz, fetchPhi(cell - vec3f(0.0, 0.0, 1.0)).g >= 0.5);
  let star = velStar[flipTexelOf(u, cell)].xyz;
  let outVel = (star + u.alpha * sum) / (1.0 + 6.0 * u.alpha);
  dataOut[idx] = vec4f(outVel, 1.0);
}
`;

const FLIP3D_SURFACE_FN = /* wgsl */ `
// Span between a cell's edge-clamped taps along one axis
// (2 interior, 1 at an edge); differences divide by it
// instead of a uniform 2 (MED-09D, review S1 B-4 family).
fn flipTapSpan(c: f32) -> f32 {
  return min(c + 1.0, u.gridN - 1.0) - max(c - 1.0, 0.0);
}
fn flipNormalAt(cell: vec3f) -> vec3f {
  // MED-10: clamp the centre like the CPU twin's
  // clampCell — flipTexelOf clamps each fetch, so without
  // this an out-of-range centre collapses its gradient
  // instead of reading the edge cell's own gradient.
  let c = clamp(cell, vec3f(0.0), vec3f(u.gridN - 1.0));
  let g = vec3f(
    (fetchPhi(c + vec3f(1.0, 0.0, 0.0)).r - fetchPhi(c - vec3f(1.0, 0.0, 0.0)).r) / max(flipTapSpan(c.x), 1.0),
    (fetchPhi(c + vec3f(0.0, 1.0, 0.0)).r - fetchPhi(c - vec3f(0.0, 1.0, 0.0)).r) / max(flipTapSpan(c.y), 1.0),
    (fetchPhi(c + vec3f(0.0, 0.0, 1.0)).r - fetchPhi(c - vec3f(0.0, 0.0, 1.0)).r) / max(flipTapSpan(c.z), 1.0)
  );
  let len = length(g);
  return select(vec3f(0.0), g / len, len >= 1e-9);
}
fn flipCurvatureAt(cell: vec3f) -> f32 {
  let nxp = flipNormalAt(cell + vec3f(1.0, 0.0, 0.0)).x;
  let nxm = flipNormalAt(cell - vec3f(1.0, 0.0, 0.0)).x;
  let nyp = flipNormalAt(cell + vec3f(0.0, 1.0, 0.0)).y;
  let nym = flipNormalAt(cell - vec3f(0.0, 1.0, 0.0)).y;
  let nzp = flipNormalAt(cell + vec3f(0.0, 0.0, 1.0)).z;
  let nzm = flipNormalAt(cell - vec3f(0.0, 0.0, 1.0)).z;
  return (nxp - nxm) / max(flipTapSpan(cell.x), 1.0)
    + (nyp - nym) / max(flipTapSpan(cell.y), 1.0)
    + (nzp - nzm) / max(flipTapSpan(cell.z), 1.0);
}
`;

const FLIP3D_CURVATURE_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       phiIn : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dataOut : array<vec4f>;
fn fetchPhi(cell: vec3f) -> vec4f { return phiIn[flipTexelOf(u, cell)]; }
${FLIP3D_SURFACE_FN}
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(0.0); return; }
  let cell = co.xyz;
  let phi = fetchPhi(cell).r;
  let kappa = select(flipCurvatureAt(cell), 0.0, abs(phi) > 2.0);
  dataOut[idx] = vec4f(kappa, 0.0, 0.0, 1.0);
}
`;

const FLIP3D_TENSION_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       velIn : array<vec4f>;
@group(0) @binding(2) var<storage, read>       phiIn : array<vec4f>;
@group(0) @binding(3) var<storage, read>       curvIn : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> dataOut : array<vec4f>;
fn fetchPhi(cell: vec3f) -> vec4f { return phiIn[flipTexelOf(u, cell)]; }
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(0.0); return; }
  let cell = co.xyz;
  var vel = velIn[flipTexelOf(u, cell)].xyz;
  let phiChi = fetchPhi(cell).rg;
  if (abs(phiChi.r) <= 2.0 && phiChi.g > 0.001) {
    let gradChi = vec3f(
      (fetchPhi(cell + vec3f(1.0, 0.0, 0.0)).g - fetchPhi(cell - vec3f(1.0, 0.0, 0.0)).g) / max(min(cell.x + 1.0, u.gridN - 1.0) - max(cell.x - 1.0, 0.0), 1.0),
      (fetchPhi(cell + vec3f(0.0, 1.0, 0.0)).g - fetchPhi(cell - vec3f(0.0, 1.0, 0.0)).g) / max(min(cell.y + 1.0, u.gridN - 1.0) - max(cell.y - 1.0, 0.0), 1.0),
      (fetchPhi(cell + vec3f(0.0, 0.0, 1.0)).g - fetchPhi(cell - vec3f(0.0, 0.0, 1.0)).g) / max(min(cell.z + 1.0, u.gridN - 1.0) - max(cell.z - 1.0, 0.0), 1.0)
    );
    let kappa = curvIn[flipTexelOf(u, cell)].r;
    vel += u.delta * u.sigma * kappa * gradChi;
  }
  dataOut[idx] = vec4f(vel, 1.0);
}
`;

const FLIP3D_CURL_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       velIn : array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dataOut : array<vec4f>;
fn fetchVel(cell: vec3f) -> vec4f { return velIn[flipTexelOf(u, cell)]; }
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(0.0); return; }
  let cell = co.xyz;
  let duz_dy = (fetchVel(cell + vec3f(0.0, 1.0, 0.0)).z - fetchVel(cell - vec3f(0.0, 1.0, 0.0)).z) * 0.5;
  let duy_dz = (fetchVel(cell + vec3f(0.0, 0.0, 1.0)).y - fetchVel(cell - vec3f(0.0, 0.0, 1.0)).y) * 0.5;
  let dux_dz = (fetchVel(cell + vec3f(0.0, 0.0, 1.0)).x - fetchVel(cell - vec3f(0.0, 0.0, 1.0)).x) * 0.5;
  let duz_dx = (fetchVel(cell + vec3f(1.0, 0.0, 0.0)).z - fetchVel(cell - vec3f(1.0, 0.0, 0.0)).z) * 0.5;
  let duy_dx = (fetchVel(cell + vec3f(1.0, 0.0, 0.0)).y - fetchVel(cell - vec3f(1.0, 0.0, 0.0)).y) * 0.5;
  let dux_dy = (fetchVel(cell + vec3f(0.0, 1.0, 0.0)).x - fetchVel(cell - vec3f(0.0, 1.0, 0.0)).x) * 0.5;
  let w = vec3f(duz_dy - duy_dz, dux_dz - duz_dx, duy_dx - dux_dy);
  dataOut[idx] = vec4f(w, length(w));
}
`;

const FLIP3D_VORTICITY_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       velIn : array<vec4f>;
@group(0) @binding(2) var<storage, read>       curlIn : array<vec4f>;
@group(0) @binding(3) var<storage, read_write> dataOut : array<vec4f>;
fn fetchCurl(cell: vec3f) -> vec4f { return curlIn[flipTexelOf(u, cell)]; }
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(0.0); return; }
  let cell = co.xyz;
  var vel = velIn[flipTexelOf(u, cell)].xyz;
  let eta = vec3f(
    fetchCurl(cell + vec3f(1.0, 0.0, 0.0)).w - fetchCurl(cell - vec3f(1.0, 0.0, 0.0)).w,
    fetchCurl(cell + vec3f(0.0, 1.0, 0.0)).w - fetchCurl(cell - vec3f(0.0, 1.0, 0.0)).w,
    fetchCurl(cell + vec3f(0.0, 0.0, 1.0)).w - fetchCurl(cell - vec3f(0.0, 0.0, 1.0)).w
  ) * 0.5;
  let etaLen = length(eta);
  if (etaLen > 1e-6) {
    let w = fetchCurl(cell).xyz;
    vel += u.epsilon * cross(eta / etaLen, w) * u.delta;
  }
  if (cell.x <= 0.0 || cell.x >= u.gridN - 1.0) { vel.x = 0.0; }
  if (cell.y <= 0.0 || cell.y >= u.gridN - 1.0) { vel.y = 0.0; }
  if (cell.z <= 0.0 || cell.z >= u.gridN - 1.0) { vel.z = 0.0; }
  dataOut[idx] = vec4f(clamp(vel, vec3f(-u.maxSpeed), vec3f(u.maxSpeed)), 1.0);
}
`;

const FLIP3D_JACOBI_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       velIn : array<vec4f>;
@group(0) @binding(2) var<storage, read>       presIn : array<vec4f>;
@group(0) @binding(3) var<storage, read>       phiIn : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> dataOut : array<vec4f>;
fn fetchVel(cell: vec3f) -> vec4f { return velIn[flipTexelOf(u, cell)]; }
fn fetchPres(cell: vec3f) -> vec4f { return presIn[flipTexelOf(u, cell)]; }
fn fetchPhi(cell: vec3f) -> vec4f { return phiIn[flipTexelOf(u, cell)]; }
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(0.0); return; }
  let cell = co.xyz;
  if (fetchPhi(cell).g < 0.5) { dataOut[idx] = vec4f(0.0); return; }
  let vC = fetchVel(cell).xyz;
  let div = (vC.x - fetchVel(cell - vec3f(1.0, 0.0, 0.0)).x)
          + (vC.y - fetchVel(cell - vec3f(0.0, 1.0, 0.0)).y)
          + (vC.z - fetchVel(cell - vec3f(0.0, 0.0, 1.0)).z);
  var sum = 0.0;
  var count = 0.0;
  var nb = cell + vec3f(1.0, 0.0, 0.0);
  if (nb.x < u.gridN) { count += 1.0; if (fetchPhi(nb).g >= 0.5) { sum += fetchPres(nb).r; } }
  nb = cell - vec3f(1.0, 0.0, 0.0);
  if (nb.x >= 0.0) { count += 1.0; if (fetchPhi(nb).g >= 0.5) { sum += fetchPres(nb).r; } }
  nb = cell + vec3f(0.0, 1.0, 0.0);
  if (nb.y < u.gridN) { count += 1.0; if (fetchPhi(nb).g >= 0.5) { sum += fetchPres(nb).r; } }
  nb = cell - vec3f(0.0, 1.0, 0.0);
  if (nb.y >= 0.0) { count += 1.0; if (fetchPhi(nb).g >= 0.5) { sum += fetchPres(nb).r; } }
  nb = cell + vec3f(0.0, 0.0, 1.0);
  if (nb.z < u.gridN) { count += 1.0; if (fetchPhi(nb).g >= 0.5) { sum += fetchPres(nb).r; } }
  nb = cell - vec3f(0.0, 0.0, 1.0);
  if (nb.z >= 0.0) { count += 1.0; if (fetchPhi(nb).g >= 0.5) { sum += fetchPres(nb).r; } }
  let p = select(0.0, (sum - div) / count, count > 0.0);
  dataOut[idx] = vec4f(p, 0.0, 0.0, 1.0);
}
`;

const FLIP3D_SUBTRACT_WGSL = /* wgsl */ `
${FLIP3D_WGSL_COMMON}
@group(0) @binding(0) var<uniform>             u : FlipU;
@group(0) @binding(1) var<storage, read>       velIn : array<vec4f>;
@group(0) @binding(2) var<storage, read>       presIn : array<vec4f>;
@group(0) @binding(3) var<storage, read>       phiIn : array<vec4f>;
@group(0) @binding(4) var<storage, read_write> dataOut : array<vec4f>;
fn fetchPres(cell: vec3f) -> vec4f { return presIn[flipTexelOf(u, cell)]; }
fn fetchPhi(cell: vec3f) -> vec4f { return phiIn[flipTexelOf(u, cell)]; }
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= flipAtlasTexels(u)) { return; }
  let co = flipCellOfTexel(u, idx);
  if (co.w > 0.5) { dataOut[idx] = vec4f(0.0); return; }
  let cell = co.xyz;
  var vel = velIn[flipTexelOf(u, cell)].xyz;
  if (fetchPhi(cell).g < 0.5) { dataOut[idx] = vec4f(vel, 1.0); return; }
  let pC = fetchPres(cell).r;
  let pX = select(0.0, fetchPres(cell + vec3f(1.0, 0.0, 0.0)).r, fetchPhi(cell + vec3f(1.0, 0.0, 0.0)).g >= 0.5);
  let pY = select(0.0, fetchPres(cell + vec3f(0.0, 1.0, 0.0)).r, fetchPhi(cell + vec3f(0.0, 1.0, 0.0)).g >= 0.5);
  let pZ = select(0.0, fetchPres(cell + vec3f(0.0, 0.0, 1.0)).r, fetchPhi(cell + vec3f(0.0, 0.0, 1.0)).g >= 0.5);
  vel -= vec3f(pX - pC, pY - pC, pZ - pC);
  dataOut[idx] = vec4f(vel, 1.0);
}
`;

export const WEBGPU_FLUID_SIZE = 64;

/** The analytic vortex the WebGL runtime seeds both fluid targets
 * with (useGpgpuRuntime.ts), as a flat RGBA field — the WebGPU
 * grid's initial state, byte-identical in value. */
export function createFluidInitialFieldData(size: number = WEBGPU_FLUID_SIZE): Float32Array {
  const data = new Float32Array(size * size * 4);
  for (let fi = 0; fi < size * size; fi++) {
    const fu = (fi % size) / size - 0.5;
    const fv = Math.floor(fi / size) / size - 0.5;
    const fr = Math.sqrt(fu * fu + fv * fv) + 0.001;
    data[fi * 4 + 0] = -fv / (fr * fr + 0.1) * 0.08;
    data[fi * 4 + 1] = fu / (fr * fr + 0.1) * 0.08;
    data[fi * 4 + 2] = 0;
    data[fi * 4 + 3] = 1;
  }
  return data;
}

export type WebGPUComputeState = {
  device: GPUDevice;
  /** Hardware capability registry (foundation Ki-17): built once at init from the adapter snapshot; read-only afterwards. Solver feature resolution stays in webgpuComputeFoundation.ts — this is the hardware axis next to it. */
  capabilities?: CapabilityRegistry | null;
  /** Stage-2 audit C2: timestamp-query step timer (lib/gpuTimestampDiag.ts). Created at init only when the device carries the feature; null otherwise. Inert unless the ?diag=1 surface arms it. */
  gpuStepTimer?: GpuStepTimer | null;
  velPipeline: GPUComputePipeline;
  posPipeline: GPUComputePipeline;
  posABuf: GPUBuffer;
  posBBuf: GPUBuffer;
  velABuf: GPUBuffer;
  velBBuf: GPUBuffer;
  /** Baked morph target cloud (Phase R), same layout as pos buffers. */
  morphBuf: GPUBuffer;
  /** Baked morph companion normals (Phase O data, bound in Phase X3). */
  morphNormalBuf: GPUBuffer;
  /** Initial (spawn) positions for the spring force (Phase X3). */
  initPosBuf: GPUBuffer;
  /** Frame-start positions for the Verlet integrator (Phase X3). */
  prevPosBuf: GPUBuffer;
  /** Particle Life 6x6 species matrix, flattened (Phase X3). */
  particleLifeBuf: GPUBuffer;
  velUBuf: GPUBuffer;
  posUBuf: GPUBuffer;
  stagingBuf: GPUBuffer;
  /** Velocity twin of stagingBuf (Stage 0 S7, plan A1): the
   * diagnostic readback pair needs velocities as well as
   * positions. MAP_READ staging only — not a compute binding,
   * so it does not consume a storage-buffer slot. */
  velStagingBuf: GPUBuffer;
  texSize: number;
  /** 事前確保済みuniformバッファ（毎フレームの new Float32Array を避ける） */
  velUData: Float32Array<ArrayBuffer>;
  posUData: Float32Array<ArrayBuffer>;
  /** HOTSPOT-25: cached integer views over the pre-allocated uniform
   *  buffers above (was a new Int32Array/Uint32Array view per step).
   *  A typed-array view is a pure alias of the same buffer, so the
   *  written values are bit-identical. */
  velUDataI: Int32Array<ArrayBuffer>;
  velUDataU32: Uint32Array<ArrayBuffer>;
  posUDataI: Int32Array<ArrayBuffer>;
  posUDataU32: Uint32Array<ArrayBuffer>;
  flipUDataU32: Uint32Array<ArrayBuffer>;
  /** 最後に書き込んだ Particle Life 行列（参照が変わった時だけ再送する） */
  lastParticleLifeMatrix: Float32Array | null;
  /** stagingBuf への readback mapAsync が未解決の間は true */
  readbackPending: boolean;
  /** velStagingBuf への readback mapAsync が未解決の間は true */
  velReadbackPending: boolean;
  /** Diagnostic snapshot support (Stage 0 S7, plan A1).
   * diagFrameCounter counts stepWebGPUCompute calls (1-based).
   * diagStagedFrame is the frame whose pos+vel pair currently
   * sits in stagingBuf/velStagingBuf (-1 while the two staging
   * buffers hold different frames, i.e. no valid pair).
   * diagSnapshot is the latest completed pair readback. */
  diagFrameCounter: number;
  diagStagedFrame: number;
  /** Per-buffer staged frames (DEM S62 supply fix): the
   * frame whose copy most recently landed in stagingBuf /
   * velStagingBuf, recorded independently at copy time.
   * diagStagedFrame above keeps its pair meaning; these two
   * survive asymmetric steps so a mirror read can be
   * labelled with the step its bytes came from. */
  diagPosFrame: number;
  diagVelFrame: number;
  /** Pair halves captured from the display mirror's own
   * readbacks (DEM S62 supply fix). Promoted into
   * diagSnapshot by captureDiagMirrorHalf when both halves
   * carry the same frame. Only ever filled from a real map
   * result — a timed-out mirror read contributes nothing. */
  diagMirrorPos: WebGPUDiagMirrorHalf | null;
  diagMirrorVel: WebGPUDiagMirrorHalf | null;
  /** True once a diagnostic consumer has asked for the
   * pair (refresh / pair readback). While true, the step's
   * mirror site also takes the velocity mirror read so the
   * pair can be assembled; production frames without a
   * diagnostic hook never set it and see no extra read. */
  diagPairWanted: boolean;
  /** An on-demand paired capture (captureWebGPUDiagSnapshotOnDemand)
   * is in flight. Collapses concurrent kicks into one capture. */
  diagOnDemandPending: boolean;
  diagSnapshot: WebGPUDiagSnapshot | null;
  /** A diagnostic pair mapAsync is in flight. While true both
   * readbackPending flags are held so the display mirror cannot
   * touch either staging buffer mid-pair. */
  diagReadbackPending: boolean;
  /** Fluid field (Phase 25): the advection pipeline (third
   * pipeline), its uniform block, and the resident ping-pong
   * grid. The grid buffers are created lazily on the first
   * fluid-enabled step — a fluid-off state allocates none of
   * them and never dispatches the pass. */
  fluidPipeline: GPUComputePipeline;
  fluidUBuf: GPUBuffer;
  fluidUData: Float32Array<ArrayBuffer>;
  /** Placeholder bound at the velocity pass's fluid binding
   * while no grid exists (never sampled: fu.enabled is 0). */
  fluidDummyBuf: GPUBuffer;
  fluidABuf: GPUBuffer | null;
  fluidBBuf: GPUBuffer | null;
  fluidPingIsA: boolean;
  /** FLIP 3D (Phase 26): the eleven solver pipelines, the
   * shared per-pass uniform slots, the velocity coupling
   * uniform block, and the lazily created atlas grid (created
   * on the first flip3d-active step, recreated when the
   * resolved resolution changes). A flip3d-off state allocates
   * no grid buffers and never dispatches a solver pass. */
  flip3dPipelines: Flip3dPipelines;
  flipUBuf: GPUBuffer;
  flipUData: Float32Array<ArrayBuffer>;
  flipVelUBuf: GPUBuffer;
  flipVelUData: Float32Array<ArrayBuffer>;
  /** 1x1 placeholder bound at the velocity pass's FLIP texture
   * bindings while no grid exists (never loaded: couple is 0). */
  flipDummyTex: GPUTexture;
  flipGrid: Flip3dGridState | null;
  /** SDF stick (U1-7): the lazily built stick state (two
   *  state textures + kernel pipeline + uniform block), or
   *  null until the first stick-enabled step. */
  stick: WebGPUStickState | null;
  /** Named-attribute bake mirror (Phase 28, 9-5): rgba32float,
   * texSize x texSize; zeros until the first bake upload. */
  attrTexture: GPUTexture;
  /** WC-KI1 wiring: the particle-kind separation carriers
   * (design section 3.7 first proposal). demKindData is the
   * CPU-side mask (1 = DEM-owned, 0 = liquid; null = no
   * designation stands, the pre-wiring world); demKindBuf is
   * its storage-buffer mirror read by the FLIP splat /
   * deposit and the DEM passes, demKindTex its texture mirror
   * read by the velocity pass (whose storage budget is full —
   * the couple pair's own reason for riding textures). Both
   * mirrors are written only by updateWebGPUDemKindData, from
   * the one CPU array, so they cannot disagree. Zero-filled
   * at creation: all-liquid. */
  demKindData: Uint32Array | null;
  demKindBuf: GPUBuffer;
  demKindTex: GPUTexture;
  /** Live rule aggregate placeholder (Grammar 2.0 stage 1,
   * WGSL slice): 1x1 rgba32float bound at the velocity /
   * position live bindings while no REP exists (never
   * loaded: the live flags are 0). */
  liveDummyTex: GPUTexture;
  /** WGSL REP state (Grammar 2.0 stage 1, WGSL slice):
   * lazily created on the first live-rule step (see
   * ensureLiveRepState); a live-rules-off state allocates
   * nothing and dispatches nothing. */
  liveRep: LiveRepState | null;
  liveFx: LiveFxState | null;
  /** Grains DEM engine (stage 2-1): lazily created on the
   * first DEM-active step (see ensureGrainsDemState); a
   * DEM-off state allocates nothing and dispatches nothing. */
  dem: GrainsDemState | null;
  /** MPM sand solver (GS-18 W2): lazily created on the first
   * MPM-active step (see ensureMpmState); an MPM-off state
   * allocates nothing and dispatches nothing. */
  mpm: MpmState | null;
  /** Foundation Ki-2 GPU free list / alive list (wave C, see
   * lib/webgpuFreeList.ts): lazily created on the first
   * ensureWebGPUFreeList call; a state no consumer has
   * ensured allocates nothing and dispatches nothing, and no
   * existing pass reads it yet — Ki-10 is the first consumer. */
  freeList: WebgpuFreeListState | null;
  /** Foundation Ki-10 particle Sleeping state machine
   * (wave C, see lib/webgpuSleeping.ts): lazily created on
   * the first ensureWebGPUSleeping call; a state no
   * consumer has ensured allocates nothing and dispatches
   * nothing. Consumption is the sleepingConsumer stage
   * below (wave C, lib/webgpuSleepingConsumer.ts). */
  sleeping: WebgpuSleepingState | null;
  /** Foundation Ki-10 consumption stage (wave C, see
   * lib/webgpuSleepingConsumer.ts): the per-step wiring
   * that lets the solver consume the Sleeping state —
   * the state machine steps on the velocity pass's
   * output and its apply pass zeroes sleeper velocities,
   * the Ki-2 alive flags are rebuilt from the sleep
   * state, and the read-only attribute-slot copy is
   * republished. sleepingConsumption is the opt-in gate:
   * it starts false and only
   * enableWebGPUSleepingConsumption turns it on, so a
   * state nobody enabled behaves exactly as before (the
   * step's consumption block dispatches nothing).
   * sleepingConsumer holds the stage's own GPU
   * resources, created by the enable call, never by the
   * frame loop. */
  sleepingConsumption: boolean;
  sleepingConsumer: WebgpuSleepingConsumerState | null;
  /** Adaptive SPH stage 1 (foundation Ki-10 remainder):
   * the SPH neighbour grid (lib/webgpuSphGrid.ts), created
   * lazily by the step the first time a frame runs with
   * SPH + the adaptive key on, and recreated when the
   * grid plan changes. Null while no adaptive frame has
   * run, so a state that never enables the key allocates
   * nothing and dispatches nothing. */
  sphGrid: WebgpuSphGridState | null;
  /** The velocity pipeline for the grid variant shader
   * (buildSphGridVelWgsl(VEL_WGSL, true)), created lazily
   * on the first adaptive frame and reused after; the
   * stock velPipeline serves every other frame. */
  sphVelPipeline: GPUComputePipeline | null;
  /** Adaptive SPH stage 2 (foundation Ki-10 remainder):
   * the per-particle adaptive state and the split /
   * merge judge (lib/webgpuSphState.ts), created lazily
   * by the step on the same gate as the stage-1 grid.
   * Null while no adaptive frame has run. */
  sphState: WebgpuSphStateState | null;
  /** Adaptive SPH automatic engagement (C-group C6,
   * lib/webgpuSphGridAuto.ts): the premise monitor's
   * state, created lazily by the step while the
   * automatic key is on and the manual key is off.
   * Null while no automatic frame has run. */
  sphGridAuto: SphGridAutoState | null;
  /** DFSPH liquid solver (#479, U4-4 stage 1):
   * lib/webgpuLiquidDfsph.ts, created lazily by the step
   * the first time a frame actually solves the liquid on
   * this route and recreated when the grid plan changes.
   * Null while no liquid frame has run. */
  liquid: WebGPULiquidState | null;
  /** D-5 measurement arming for the liquid solver: starts
   * false and only armWebGPULiquidMeasure turns it on, so
   * an unarmed state encodes no measurement dispatches. */
  liquidMeasureArmed: boolean;
};

type Flip3dPipelines = {
  splat: GPUComputePipeline;
  deposit: GPUComputePipeline;
  composite: GPUComputePipeline;
  phi: GPUComputePipeline;
  phiAdvect: GPUComputePipeline;
  viscosity: GPUComputePipeline;
  curvature: GPUComputePipeline;
  tension: GPUComputePipeline;
  curl: GPUComputePipeline;
  vorticity: GPUComputePipeline;
  jacobi: GPUComputePipeline;
  subtract: GPUComputePipeline;
};

type Flip3dGridState = {
  resolution: number;
  atlasW: number;
  atlasH: number;
  tilesX: number;
  texels: number;
  velA: GPUBuffer;
  velB: GPUBuffer;
  presA: GPUBuffer;
  presB: GPUBuffer;
  transferI: GPUBuffer;
  phiA: GPUBuffer;
  phiB: GPUBuffer;
  scratch: GPUBuffer;
  curv: GPUBuffer;
  /** Viscosity's fixed star copy: the WebGL runner binds the
   * live velocity as uVelStar while alternating writes include
   * that same buffer — legal as a WebGL feedback loop, but a
   * WebGPU validation error (one buffer bound read + read_write
   * in a single dispatch, which invalidates the whole command
   * buffer; the Phase 26 gate's viscosity stage proved it).
   * The WGSL step copies velLive here once per step instead. */
  star: GPUBuffer;
  /** Previous step's projected velocity / pre-projection base
   * (the velocity coupling's sources, published at step end
   * via copyBufferToTexture — textures, not storage buffers,
   * because the velocity stage's storage-buffer budget is
   * already at the default limit of 8). */
  coupleVelTex: GPUTexture;
  coupleBaseTex: GPUTexture;
  /** WC-KI1 wiring: the DEM deposit channel and the reaction
   * channel (fixed-point i32, FLIP3D_DEM_FIXED_SCALE), atlas-
   * sized like transferI and allocated with the grid whether
   * or not the pair ever engages — the composite binds them
   * unconditionally and reads them only while the pair's grid
   * side stands. demTransferI is written and consumed inside
   * one step's FLIP block; reactionI accumulates during a
   * step's DEM group and is consumed by the NEXT step's
   * composite, after which the step clears it (reactionDirty
   * tracks the pending clear). */
  demTransferI: GPUBuffer;
  reactionI: GPUBuffer;
  reactionDirty: boolean;
  velPingIsA: boolean;
  phiPingIsA: boolean;
  framesStepped: number;
};

/** Grains DEM engine state (stage 2-1): the pass pipelines,
 * the shared uniform block, and the solver-owned buffers
 * (angular velocity + generation counter, per-particle contact
 * history slots, boundary history, force / torque accumulation,
 * the uniform grid, overflow statistics, and the previous-frame
 * position snapshot the teleport rule compares against). The
 * particle position / velocity themselves stay in the shared
 * ping-pong buffers: the DEM passes work on posOut / velOut in
 * place and the standard position pass is skipped while DEM is
 * active. */
type GrainsDemState = {
  /** texSize | K | grid signature; a change recreates the state. */
  signature: string;
  pipelines: {
    grid: GPUComputePipeline;
    force: GPUComputePipeline;
    integrate: GPUComputePipeline;
    lifecycle: GPUComputePipeline;
    pulseLifecycle?: GPUComputePipeline;
    finalize: GPUComputePipeline;
  };
  uBuf: GPUBuffer;
  uData: Float32Array<ArrayBuffer>;
  /** WC-KI1 wiring: the DEM boundary application pass (the
   * DEM<->FLIP pair's return), created with the DEM state —
   * its own pipeline (a hand-built layout: the couple pair
   * rides textures, which the DEM makePipeline's buffer-only
   * form cannot express) and its own uniform block. Bound
   * per dispatch by the step, only while the pair stands. */
  boundaryPipeline: GPUComputePipeline;
  boundaryUBuf: GPUBuffer;
  boundaryUData: Float32Array<ArrayBuffer>;
  /** xyz = angular velocity, w = generation counter. */
  angVelBuf: GPUBuffer;
  /** Grain orientation quaternions (x, y, z, w), model 5. */
  quatBuf: GPUBuffer;
  /** Sub-spheres per grain the buffers were sized for. */
  subCount: number;
  /** Sub-sphere table the clump readback reconstructs centres
   * from (model 7; refreshed from the params every stepped
   * frame, so a same-signature table change — the shape-0
   * clump offset — is picked up without a state recreation). */
  subTable: readonly GrainsDemSubSphere[];
  radius: number;
  histBuf: GPUBuffer;
  boundaryHistBuf: GPUBuffer;
  /** Force contributions in slots [0, N*S), torque contributions
   * in [N*S, 2*N*S) — one buffer, to stay within the per-stage
   * storage-buffer cap on real devices. */
  contribBuf: GPUBuffer;
  cellCountBuf: GPUBuffer;
  cellSlotsBuf: GPUBuffer;
  statsBuf: GPUBuffer;
  statsStagingBuf: GPUBuffer;
  prevPosBuf: GPUBuffer;
  /** Ki-10 DEM sleep mask: placeholder bound as dSleep in
   * the lifecycle / integrate bind groups while no Sleeping
   * state exists (12 zero bytes; the mask flag is 0 then,
   * so the buffer is never read — and zeros would read as
   * "awake" even if it were). */
  sleepDummyBuf: GPUBuffer;
  /** Fixed-dt accumulator remainder (seconds). */
  accumulator: number;
  /** DEM was active on the previous stepped frame. */
  wasActive: boolean;
  /** Full history init pending (state creation / reactivation). */
  needsInit: boolean;
  /** Config-load epoch the history was initialised under. */
  configEpoch: number;
  /** How many full history inits have been dispatched. */
  historyInits: number;
  /** Previous-frame snapshot not yet seeded from posIn. */
  prevSeeded: boolean;
  qualityIndex: number;
  qualityFramesPast: number;
  qualityEmaMs: number;
  qualityMaxSubsteps: number;
  qualityMeasurePending: boolean;
  framesStepped: number;
  substepsLastFrame: number;
  statsPending: boolean;
  statsCache: { cellOverflow: number; slotOverflow: number };
};

/** MPM sand solver state (GS-18 W2): the pass pipelines, the
 * shared uniform block, and the solver-owned buffers — the
 * per-particle deformation state (F + Jp, and the APIC affine
 * matrix C), the fixed-point grid accumulation and grid
 * velocity, and the projection / apex counters. Positions and
 * velocities stay in the shared ping-pong buffers: the MPM
 * passes work on posOut / velOut in place and the standard
 * position pass is skipped while MPM is active. */
/** U5-2 (#531) foundation state: the snow pass group, the
 *  second Fe / Fp / C generations (the role exchange), and
 *  the committed presentation pair. Built lazily by
 *  ensureMpmFoundation on the first foundation frame. */
type MpmFoundationState = {
  pipelines: {
    initFoundation: GPUComputePipeline;
    p2gSnow: GPUComputePipeline;
    g2pSnow: GPUComputePipeline;
    material: GPUComputePipeline;
    commit: GPUComputePipeline;
    present: GPUComputePipeline;
  };
  /** The second Fe generation (stateFBuf is the first). */
  feBBuf: GPUBuffer;
  /** The two Fp generations. */
  fpABuf: GPUBuffer;
  fpBBuf: GPUBuffer;
  /** The second C generation (stateCBuf is the first). */
  cBBuf: GPUBuffer;
  /** The committed generation's presentation pair (the
   *  present pass's snapshot / restore source). */
  posCommittedBuf: GPUBuffer;
  velCommittedBuf: GPUBuffer;
  /** Present-pass uniform buffers, pre-written with mode 0
   *  (auto) and mode 1 (force snapshot) — two buffers,
   *  because queue writes land before the whole submit, so
   *  one buffer cannot carry two modes in one frame. */
  presentUBuf0: GPUBuffer;
  presentUBuf1: GPUBuffer;
  /** CPU role bookkeeping: true when stateFBuf / fpABuf /
   *  stateCBuf are the committed generation. Flipped once
   *  per recorded substep and corrected against the
   *  GPU-side committed generation (stats word 6) whenever
   *  a stop settles. */
  committedIsPrimary: boolean;
  /** CPU-known stop (from the stats settle). While true
   *  the step runs only the present pass (restore) — the
   *  standard position pass does not take the frame (N1). */
  stopped: boolean;
  /** The published reason record (from the settle). */
  record: WebGPUMpmStopRecord | null;
};

type MpmState = {
  /** texSize | grid dims | dx signature; a change recreates. */
  signature: string;
  pipelines: {
    init: GPUComputePipeline;
    p2g: GPUComputePipeline;
    grid: GPUComputePipeline;
    g2p: GPUComputePipeline;
    /** HOTSPOT-03: one-thread prep pass (count snapshot +
     * indirect args + epoch advance) between p2g and grid. */
    prepGrid: GPUComputePipeline;
  };
  uBuf: GPUBuffer;
  uData: Float32Array<ArrayBuffer>;
  /** Per particle 3 vec4f: rows of F, Jp in slot 0's w. */
  stateFBuf: GPUBuffer;
  /** Per particle 3 vec4f: rows of C. */
  stateCBuf: GPUBuffer;
  /** Per node 4 i32: momentum xyz + mass, fixed-point atomic. */
  gridMomMassBuf: GPUBuffer;
  /** Per node vec4f grid velocity. */
  gridVelBuf: GPUBuffer;
  /** HOTSPOT-03 sparse grid: meta + epoch stamps + touched
   * list (layout at MPM_SPARSE_META_WORDS). */
  sparseBuf: GPUBuffer;
  /** HOTSPOT-03: indirect dispatch arguments for the grid
   * pass (3 u32 + padding), written by the prep pass. */
  sparseIndirectBuf: GPUBuffer;
  /** HOTSPOT-03: substeps since the last epoch-stamp reset;
   * drives the 2^31-substep wrap maintenance in the step. */
  sparseEpochSubsteps: number;
  /** Projection / apex counters (2 u32 atomics). */
  statsBuf: GPUBuffer;
  statsStagingBuf: GPUBuffer;
  /** State init (F = I, C = 0, Jp = 1) pending: set at
   * creation and on every off->on transition. */
  needsInit: boolean;
  /** MPM was active on the previous stepped frame. */
  wasActive: boolean;
  /** Config-load epoch the state was initialised under. */
  configEpoch: number;
  framesStepped: number;
  substepsLastFrame: number;
  statsPending: boolean;
  statsCache: { projCount: number; apexCount: number };
  /** Previous raw u32 readback of the stats counters. The
   * published values (statsCache) accumulate on the CPU side
   * by u32 modular differences against this, so a wrap of
   * the GPU-side u32 counters never moves the published
   * values backwards (GS-16). */
  statsRawPrev: { proj: number; apex: number };
  /** A destroy arrived while a stats readback was in
   * flight: the staging buffer's destroy is deferred to
   * the readback's settle (destroying a buffer with a
   * pending mapAsync rejects it and drops the frame's
   * counts, GS-16). */
  statsStagingDestroyDeferred: boolean;
  /** U5-2 (#531) foundation state (snow path); null while
   *  the plan is sand. */
  foundation: MpmFoundationState | null;
  /** The foundation was wanted but could not be built
   *  (pipeline creation failed): the step refuses to engage
   *  the snow plan rather than run it on another path. */
  foundationRefused: boolean;
  /** The last frame's planMpmSubsteps capped flag (the S-6
   *  diagnostic source, published via the stats). */
  planCapped: boolean;
};

/** WGSL REP state (Grammar 2.0 stage 1, WGSL slice): the
 * live rule evaluation pass as a compute pipeline. The
 * pipeline is generated from the rule list (buildRuleEvalWgsl
 * in lib/gpgpuParticleRulesLive.ts), so it is cached by
 * signature and recreated when the signature changes — the
 * recreation IS the reset (both ping-pong buffers and the
 * published texture are re-uploaded with the fixed initial
 * state, design section 8). The aggregate layout matches the
 * WebGL REP target: .r mask / .g state (/255) / .b condition
 * bits / .a display. */
type LiveRepState = {
  pulse?: ReturnType<typeof createRespawnPipelines>;
  /** Rule-list signature the pipeline was built from. */
  signature: string;
  pipeline: GPUComputePipeline;
  uBuf: GPUBuffer;
  uData: Float32Array<ArrayBuffer>;
  /** Ping-pong aggregate buffers (mask / state / bits /
   * display per particle). */
  stateA: GPUBuffer;
  stateB: GPUBuffer;
  /** True while stateA holds the latest evaluation. */
  pingIsA: boolean;
  /** The published copy of the latest evaluation, sampled
   * by the velocity (binding 14) and position (binding 6)
   * passes as a texture — a texture, not a storage buffer,
   * because the velocity stage's storage budget is full. */
  tex: GPUTexture;
  /** Steps taken under the current signature (the interval
   * cadence counts these, as the WebGL wiring counts frames
   * since the REP was built). */
  steps: number;
};

/** REP uniform block: 12 f32 slots (see the RepUniforms
 * struct in the generated WGSL), padded to 48 bytes. */
const LIVE_REP_UNIFORM_BYTES = 48;

// Vel uniform buffer: 164 f32 slots (see the WGSL Uniforms struct
// field order; int fields are written through an Int32Array view).
const VEL_UNIFORM_BYTES = 832;
// Pos uniform buffer: 21 f32 slots.
const POS_UNIFORM_BYTES = 128;

// The device of the latest initWebGPUCompute call; only it
// reports device-health events (audit fix 2). Ownership
// follows CALL order, not acquisition-completion order
// (#458): init is async, so a superseded init can finish
// acquiring its device after the init that replaced it.
// Letting that late completion claim the slot would silence
// the live device — the runtime adopts the latest-called
// init's device, and the stale state is destroyed when it
// lands, which then released this reference to null — so
// the live device's lost / uncaptured-error handlers would
// fail the identity check for the rest of the session.
let latestWebgpuDevice: GPUDevice | null = null;
// Entry sequence of the init call that currently owns
// latestWebgpuDevice. The sequence is kept when the owner
// is destroyed and the reference released, so an even older
// init still in flight cannot claim the empty slot either.
let latestWebgpuDeviceSeq = 0;
let webgpuInitSeq = 0;

/** The latest initialised device (null after it is destroyed).
 * Exposed for diagnostics and for the lazy-init unit's tests. */
export function getLatestWebgpuDevice(): GPUDevice | null {
  return latestWebgpuDevice;
}

// WEBGPU-LAZY-INIT: how many times initWebGPUCompute has been
// entered this session. The lazy gate's acceptance check reads
// this from the browser (a WebGL scene must leave it at 0);
// nothing in the product consumes it.
let webgpuInitCallCount = 0;

export function getWebGPUInitCallCount(): number {
  return webgpuInitCallCount;
}

export async function initWebGPUCompute(
  texSize: number,
  initialPos: Float32Array,
  initialVel: Float32Array,
  morphData?: Float32Array | null,
  morphNormalData?: Float32Array | null,
): Promise<WebGPUComputeState | null> {
  webgpuInitCallCount++;
  const initSeq = ++webgpuInitSeq;
  if (!navigator.gpu) return null;
  let adapter: GPUAdapter | null;
  try {
    adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
  } catch { return null; }
  // Grains DEM precondition (stage 2-1 design, spike finding):
  // the DEM force pass binds ~10 storage buffers, above the
  // default limit on some adapters, so the storage limits are
  // requested at the adapter maximum. Numerically inert for
  // every existing pass.
  // Foundation Ki-17 (capability registry): snapshot the adapter and
  // plan the device request BEFORE creating the device. Only features
  // the adapter actually supports are merged in (the plan never lists
  // an unsupported feature, so requestDevice cannot fail on them);
  // the DEM storage limits above stay exactly as they were. Nothing
  // consumes subgroups yet; timestamp-query is consumed only by the
  // diag step timer (stage-2 audit C2, lib/gpuTimestampDiag.ts) —
  // this still only makes the capabilities available and recorded
  // on the state.
  const capabilityLimits: Record<string, number | undefined> = {};
  for (const name of [
    'maxTextureDimension1D', 'maxTextureDimension2D', 'maxTextureDimension3D',
    'maxTextureArrayLayers', 'maxBindGroups', 'maxBindingsPerBindGroup',
    'maxDynamicUniformBuffersPerPipelineLayout', 'maxDynamicStorageBuffersPerPipelineLayout',
    'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage',
    'maxStorageBuffersPerShaderStage', 'maxStorageTexturesPerShaderStage',
    'maxUniformBuffersPerShaderStage', 'maxUniformBufferBindingSize',
    'maxStorageBufferBindingSize', 'minUniformBufferOffsetAlignment',
    'minStorageBufferOffsetAlignment', 'maxVertexBuffers', 'maxBufferSize',
    'maxVertexAttributes', 'maxVertexBufferArrayStride', 'maxInterStageShaderVariables',
    'maxColorAttachments', 'maxColorAttachmentBytesPerSample',
    'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup',
    'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ',
    'maxComputeWorkgroupsPerDimension',
  ]) {
    const v = (adapter.limits as unknown as Record<string, unknown>)[name];
    if (typeof v === 'number') capabilityLimits[name] = v;
  }
  const capabilities = createCapabilityRegistry({
    features: adapter.features,
    // The installed @webgpu/types predates wgslLanguageFeatures
    // on GPUAdapter; read it defensively like the limits above
    // (absent = the registry records no WGSL language features).
    wgslLanguageFeatures: (adapter as unknown as { wgslLanguageFeatures?: Iterable<string> }).wgslLanguageFeatures,
    limits: capabilityLimits,
    info: adapter.info ? {
      vendor: adapter.info.vendor,
      architecture: adapter.info.architecture,
      isFallbackAdapter: adapter.info.isFallbackAdapter,
    } : null,
  });
  const capabilityPlan = capabilities.planDeviceRequest([
    { id: 'subgroups' },
    { id: 'timestamp-query' },
  ]);
  let device: GPUDevice;
  try {
    device = await adapter.requestDevice({
      ...(capabilityPlan.requiredFeatures.length > 0
        ? { requiredFeatures: capabilityPlan.requiredFeatures as GPUFeatureName[] }
        : {}),
      requiredLimits: {
        maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      },
    });
  } catch (err) {
    // A refused device is a terminal "no WebGPU" outcome,
    // not an exception the caller must absorb: report it
    // and take the same null path as a missing adapter, so
    // the runtime stays on the WebGL path instead of dying
    // silently on an unhandled rejection (audit 2-1).
    console.error('[webgpu] adapter.requestDevice failed; WebGPU compute is unavailable for this session.', err);
    return null;
  }

  // Device health (audit fix 2): a lost device or an
  // uncaptured GPU error must not fail silently. Only the
  // most recently initialised device reports — older devices
  // from previous seeds are expected to go away quietly.
  // The claim is by call order (#458): a superseded init
  // whose acquisition finishes late does not take the slot
  // from the device the runtime adopted.
  if (initSeq > latestWebgpuDeviceSeq) {
    latestWebgpuDevice = device;
    latestWebgpuDeviceSeq = initSeq;
  }
  // Stage-2 audit C2: create the timestamp-query step timer now
  // that the device exists. Null on devices without the feature;
  // either way nothing is timed until the ?diag=1 surface arms it.
  const gpuStepTimer = createGpuStepTimer(device);
  noteGpuStepTimerCreated(gpuStepTimer !== null);
  // A device without a lost promise (a partial
  // implementation or a test double) simply has nothing
  // to attach; init must not die on the receiver itself.
  if (device.lost) {
    device.lost.then((info) => {
      if (device !== latestWebgpuDevice) return;
      if (info.reason === 'destroyed') return;
      console.error('[webgpu] GPU device lost:', info.message || info.reason);
      reportWebgpuDeviceLost(info.message || info.reason);
    });
  }
  device.onuncapturederror = (event) => {
    if (device !== latestWebgpuDevice) return;
    const message = event.error?.message ?? 'unknown GPU error';
    console.error('[webgpu] uncaptured GPU error:', message);
    reportWebgpuUncapturedError(message);
  };

  const N = texSize * texSize;
  const byteSize = N * 4 * 4; // N * vec4f * 4 bytes

  const bufOpts: GPUBufferDescriptor = {
    size: byteSize,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  };
  const posABuf = device.createBuffer(bufOpts);
  const posBBuf = device.createBuffer(bufOpts);
  const velABuf = device.createBuffer(bufOpts);
  const velBBuf = device.createBuffer(bufOpts);

  device.queue.writeBuffer(posABuf, 0, initialPos.buffer as ArrayBuffer, initialPos.byteOffset, initialPos.byteLength);
  device.queue.writeBuffer(velABuf, 0, initialVel.buffer as ArrayBuffer, initialVel.byteOffset, initialVel.byteLength);

  // Morph target buffer (Phase R): always allocated (the velocity
  // bind group references it unconditionally); filled with the baked
  // cloud when one is supplied, zeros otherwise (never read while
  // morphEnabled = 0).
  const morphBuf = device.createBuffer(bufOpts);
  if (morphData && morphData.byteLength === byteSize) {
    device.queue.writeBuffer(morphBuf, 0, morphData.buffer as ArrayBuffer, morphData.byteOffset, morphData.byteLength);
  }

  // Morph companion normals (Phase O data): same allocation rule;
  // read only inside the morph block while the kick speed is > 0.
  const morphNormalBuf = device.createBuffer(bufOpts);
  if (morphNormalData && morphNormalData.byteLength === byteSize) {
    device.queue.writeBuffer(morphNormalBuf, 0, morphNormalData.buffer as ArrayBuffer, morphNormalData.byteOffset, morphNormalData.byteLength);
  }

  // Spring force source: the spawn positions are the initial
  // positions themselves (the WebGL path reads its init-position
  // texture, which holds this same data).
  const initPosBuf = device.createBuffer(bufOpts);
  device.queue.writeBuffer(initPosBuf, 0, initialPos.buffer as ArrayBuffer, initialPos.byteOffset, initialPos.byteLength);

  // Verlet previous positions: seeded with the initial positions;
  // refreshed from the frame-start positions on every step while
  // Verlet is enabled.
  const prevPosBuf = device.createBuffer(bufOpts);
  device.queue.writeBuffer(prevPosBuf, 0, initialPos.buffer as ArrayBuffer, initialPos.byteOffset, initialPos.byteLength);

  // CAND43-PREMISE-ACCOUNTING (M1): declare the main state set.
  // morph / morphNormal / initPos are static inputs (uploaded
  // once, never rewritten by a pass); the rest evolve. Uniform
  // blocks and readback staging buffers are not state and stay
  // unregistered (see lib/gpuStateAccounting.ts).
  registerGpuState('wgpu:posA', 'position', posABuf.size);
  registerGpuState('wgpu:posB', 'position', posBBuf.size);
  registerGpuState('wgpu:velA', 'velocity', velABuf.size);
  registerGpuState('wgpu:velB', 'velocity', velBBuf.size);
  registerGpuState('wgpu:prevPos', 'position', prevPosBuf.size);
  registerGpuState('wgpu:morph', 'static-input', morphBuf.size);
  registerGpuState('wgpu:morphNormal', 'static-input', morphNormalBuf.size);
  registerGpuState('wgpu:initPos', 'static-input', initPosBuf.size);

  // Particle Life species matrix (36 f32): zeros until the first
  // step supplies one; read only while Particle Life is enabled.
  const particleLifeBuf = device.createBuffer({
    size: 36 * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  const stagingBuf = device.createBuffer({
    size: byteSize,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });

  // Velocity readback staging (Stage 0 S7, plan A1): same
  // allocation rule as stagingBuf; filled from velOut alongside
  // the position copy in stepWebGPUCompute.
  const velStagingBuf = device.createBuffer({
    size: byteSize,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });

  // Uniform buffers (vel 592 bytes incl. the Phase X3 force
  // fields and the Phase 20 steering set, pos 96 bytes)
  const velUBuf = device.createBuffer({ size: VEL_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const posUBuf = device.createBuffer({ size: POS_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // HOTSPOT-17: the vel/pos/fluid pipelines and the FLIP /
  // DEM / MPM / live-rule pipelines below are built through
  // the per-device pipeline cache (lib/webgpuPipelineCache.ts):
  // recreating this state on the same device reuses the
  // immutable pipelines instead of recompiling every WGSL
  // module. The bind-group-layout descriptors stay the data
  // they were — the cache derives its key from them and
  // creates the layouts itself on a miss.
  const velBGLDesc: GPUBindGroupLayoutDescriptor = {
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 9, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 10, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      { binding: 11, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      { binding: 12, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 13, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      { binding: 14, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      { binding: 18, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      { binding: 19, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      { binding: 20, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
    ],
  };
  const posBGLDesc = positionLayout(false);

  const velPipeline = getOrCreateComputePipeline(device, {
    code: VEL_WGSL, entryPoint: 'main',
    layout: { kind: 'explicit', bindGroupLayoutDescriptors: [velBGLDesc] },
  });
  const posPipeline = getOrCreateComputePipeline(device, {
    code: POS_WGSL, entryPoint: 'main',
    layout: { kind: 'explicit', bindGroupLayoutDescriptors: [posBGLDesc] },
  });

  // Fluid field (Phase 25): third pipeline + its uniform block.
  // The grid buffers themselves stay unallocated until the first
  // fluid-enabled step (see ensureFluidGrid).
  const fluidPipeline = getOrCreateComputePipeline(device, {
    code: FLUID_WGSL, entryPoint: 'main',
    layout: {
      kind: 'explicit',
      bindGroupLayoutDescriptors: [{
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      }],
    },
  });
  const fluidUBuf = device.createBuffer({ size: FLUID_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const fluidUData = new Float32Array(new ArrayBuffer(FLUID_UNIFORM_BYTES));
  const fluidDummyBuf = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  // FLIP 3D (Phase 26): twelve solver pipelines over one shared
  // uniform-slot buffer. The grid buffers stay unallocated
  // until the first flip3d-active step (see ensureFlip3dGrid).
  const makeFlipPipeline = (
    code: string,
    types: Array<'uniform' | 'read-only-storage' | 'storage'>,
  ): GPUComputePipeline => {
    return getOrCreateComputePipeline(device, {
      code, entryPoint: 'main',
      layout: {
        kind: 'explicit',
        bindGroupLayoutDescriptors: [{
          entries: types.map((type, binding) => ({
            binding,
            visibility: GPUShaderStage.COMPUTE,
            buffer: { type },
          })),
        }],
      },
    });
  };
  const RO = 'read-only-storage' as const;
  const RW = 'storage' as const;
  const UN = 'uniform' as const;
  const flip3dPipelines: Flip3dPipelines = {
    splat: makeFlipPipeline(FLIP3D_SPLAT_WGSL, [UN, RO, RO, RW, RO]),
    deposit: makeFlipPipeline(FLIP3D_DEPOSIT_WGSL, [UN, RO, RO, RW, RO]),
    composite: makeFlipPipeline(FLIP3D_COMPOSITE_WGSL, [UN, RW, RW, RW, RW]),
    phi: makeFlipPipeline(FLIP3D_PHI_WGSL, [UN, RW, RW]),
    phiAdvect: makeFlipPipeline(FLIP3D_PHI_ADVECT_WGSL, [UN, RO, RO, RW, RW]),
    viscosity: makeFlipPipeline(FLIP3D_VISCOSITY_WGSL, [UN, RO, RO, RO, RW]),
    curvature: makeFlipPipeline(FLIP3D_CURVATURE_WGSL, [UN, RO, RW]),
    tension: makeFlipPipeline(FLIP3D_TENSION_WGSL, [UN, RO, RO, RO, RW]),
    curl: makeFlipPipeline(FLIP3D_CURL_WGSL, [UN, RO, RW]),
    vorticity: makeFlipPipeline(FLIP3D_VORTICITY_WGSL, [UN, RO, RO, RW]),
    jacobi: makeFlipPipeline(FLIP3D_JACOBI_WGSL, [UN, RO, RO, RO, RW]),
    subtract: makeFlipPipeline(FLIP3D_SUBTRACT_WGSL, [UN, RO, RO, RO, RW]),
  };
  const flipUBuf = device.createBuffer({
    size: FLIP3D_UNIFORM_STRIDE * FLIP3D_UNIFORM_SLOTS,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const flipUData = new Float32Array(new ArrayBuffer(FLIP3D_UNIFORM_STRIDE * FLIP3D_UNIFORM_SLOTS));
  const flipVelUBuf = device.createBuffer({ size: FLIP3D_VEL_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const flipVelUData = new Float32Array(new ArrayBuffer(FLIP3D_VEL_UNIFORM_BYTES));
  // Named-attribute bake mirror (Phase 28, 9-5): created
  // zero-filled at the full texSize so the velocity bind group
  // is always valid; the runtime uploads the bake through
  // updateWebGPUAttrData whenever it (re)builds.
  const attrTexture = device.createTexture({
    size: { width: texSize, height: texSize },
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: attrTexture },
    new Float32Array(texSize * texSize * 4),
    { bytesPerRow: texSize * 16, rowsPerImage: texSize },
    { width: texSize, height: texSize },
  );

  // WC-KI1 wiring: the particle-kind separation carriers
  // (see the state type). Created zero-filled at the full
  // texSize like the attribute mirror, so every bind group
  // that names them is always valid; the runtime uploads the
  // mask through updateWebGPUDemKindData whenever the group
  // designation resolves.
  const demKindBuf = device.createBuffer({
    size: texSize * texSize * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const demKindTex = device.createTexture({
    size: { width: texSize, height: texSize },
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: demKindTex },
    new Float32Array(texSize * texSize * 4),
    { bytesPerRow: texSize * 16, rowsPerImage: texSize },
    { width: texSize, height: texSize },
  );

  const flipDummyTex = device.createTexture({
    size: [1, 1, 1],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  // Live rule aggregate placeholder (Grammar 2.0 stage 1,
  // WGSL slice): bound at the velocity binding 14 / position
  // binding 6 while no WGSL REP exists; the live flags are 0
  // then, so it is never loaded.
  const liveDummyTex = device.createTexture({
    size: [1, 1, 1],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  const velUData = new Float32Array(new ArrayBuffer(VEL_UNIFORM_BYTES));
  const posUData = new Float32Array(new ArrayBuffer(POS_UNIFORM_BYTES));

  return {
    device, capabilities, gpuStepTimer, velPipeline, posPipeline, posABuf, posBBuf, velABuf, velBBuf,
    morphBuf, morphNormalBuf, initPosBuf, prevPosBuf, particleLifeBuf,
    velUBuf, posUBuf, stagingBuf, velStagingBuf, texSize, velUData, posUData,
    velUDataI: new Int32Array(velUData.buffer), velUDataU32: new Uint32Array(velUData.buffer),
    posUDataI: new Int32Array(posUData.buffer), posUDataU32: new Uint32Array(posUData.buffer),
    flipUDataU32: new Uint32Array(flipUData.buffer),
    lastParticleLifeMatrix: null, readbackPending: false,
    velReadbackPending: false,
    diagFrameCounter: 0, diagStagedFrame: -1, diagSnapshot: null, diagReadbackPending: false,
    diagPosFrame: -1, diagVelFrame: -1, diagMirrorPos: null, diagMirrorVel: null, diagPairWanted: false, diagOnDemandPending: false,
    fluidPipeline, fluidUBuf, fluidUData, fluidDummyBuf,
    fluidABuf: null, fluidBBuf: null, fluidPingIsA: true,
    flip3dPipelines, flipUBuf, flipUData, flipVelUBuf, flipVelUData,
    flipDummyTex,
    attrTexture,
    demKindData: null,
    demKindBuf,
    demKindTex,
    liveDummyTex,
    liveRep: null,
    liveFx: null,
    flipGrid: null,
    stick: null,
    dem: null,
    mpm: null,
    freeList: null,
    sleeping: null,
    sleepingConsumption: false,
    sleepingConsumer: null,
    sphGrid: null,
    sphVelPipeline: null,
    sphState: null,
    sphGridAuto: null,
    liquid: null,
    liquidMeasureArmed: false,
  };
}

// Fluid uniform buffer: 9 f32 fields (see the WGSL FluidUniforms
// struct), padded to 48 bytes.
const FLUID_UNIFORM_BYTES = 48;

// FLIP 3D uniform slot: the FlipU struct (16 slots of 4 bytes).
const FLIP3D_UNIFORM_BYTES = 64;
// Slot stride in the shared buffer: uniform binding offsets
// must satisfy minUniformBufferOffsetAlignment (256 on the
// reference Metal adapter — the Phase 26 gate's second round
// proved 64-byte strides invalid), so slots sit 256 apart.
const FLIP3D_UNIFORM_STRIDE = 256;
// Slots: 0 splat, 1 composite, 2 phi, 3 phiAdvect, 4 viscosity,
// 5 tension, 6 generic (curvature / curl / jacobi / subtract),
// 7 vorticity. Jacobi iterations share one slot (same values).
const FLIP3D_UNIFORM_SLOTS = 8;
// Velocity coupling uniform block (Flip3dUniforms, 8 f32 used).
const FLIP3D_VEL_UNIFORM_BYTES = 48;

/** Create the FLIP 3D atlas grid on first use (Phase 26) and
 * seed it zeroed — WebGPU buffers are zero-initialised, the
 * twin of the WebGL targets' zero-copy init. Recreated when
 * the resolved resolution changes (framesStepped resets, like
 * a fresh WebGL target set). */
function ensureFlip3dGrid(state: WebGPUComputeState, resolution: number): Flip3dGridState | null {
  if (state.flipGrid && state.flipGrid.resolution === resolution) return state.flipGrid;
  const layout = PYRO_GRID_LAYOUTS[resolution];
  const size = pyroGridAtlasSize(resolution);
  if (!layout || !size) return null;
  if (state.flipGrid) destroyFlip3dGrid(state.flipGrid);
  const texels = size.width * size.height;
  const opts: GPUBufferDescriptor = {
    size: texels * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  };
  const mk = () => state.device.createBuffer(opts);
  const mkTex = () => state.device.createTexture({
    size: [size.width, size.height, 1],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  state.flipGrid = {
    resolution,
    atlasW: size.width,
    atlasH: size.height,
    tilesX: layout.cols,
    texels,
    velA: mk(), velB: mk(), presA: mk(), presB: mk(),
    transferI: mk(), phiA: mk(), phiB: mk(), scratch: mk(), curv: mk(), star: mk(),
    coupleVelTex: mkTex(), coupleBaseTex: mkTex(),
    demTransferI: mk(), reactionI: mk(), reactionDirty: false,
    velPingIsA: true,
    phiPingIsA: true,
    framesStepped: 0,
  };
  // CAND43-PREMISE-ACCOUNTING (M1): the grid's buffers plus the
  // two coupling textures (rgba32float, texels x 16 bytes) as
  // one aggregate entry.
  {
    const g = state.flipGrid;
    registerGpuState(
      'wgpu:flipGrid',
      'grid',
      g.velA.size + g.velB.size + g.presA.size + g.presB.size
        + g.transferI.size + g.phiA.size + g.phiB.size + g.scratch.size
        + g.curv.size + g.star.size + g.demTransferI.size + g.reactionI.size
        + g.coupleVelTex.width * g.coupleVelTex.height * 16
        + g.coupleBaseTex.width * g.coupleBaseTex.height * 16,
    );
  }
  noteFlip3dGridAllocated('webgpu', resolution);
  return state.flipGrid;
}

function destroyFlip3dGrid(grid: Flip3dGridState): void {
  grid.velA.destroy();
  grid.velB.destroy();
  grid.presA.destroy();
  grid.presB.destroy();
  grid.transferI.destroy();
  grid.phiA.destroy();
  grid.phiB.destroy();
  grid.scratch.destroy();
  grid.curv.destroy();
  grid.star.destroy();
  grid.coupleVelTex.destroy();
  grid.coupleBaseTex.destroy();
  grid.demTransferI.destroy();
  grid.reactionI.destroy();
  unregisterGpuState('wgpu:flipGrid');
  noteFlip3dGridAllocated('webgpu', 0);
}

/** Create the Grains DEM state on first use (stage 2-1) and
 * recreate it when its signature (pool size, history slots,
 * grid, grain radius) changes — recreation is one of the full
 * history-init triggers in the design's lifecycle rules, as are
 * state creation itself and a DEM off->on transition (both set
 * needsInit, which the next lifecycle dispatch consumes as the
 * clear-history flag). Buffers are WebGPU zero-initialised; the
 * init dispatch rewrites the history slots to the proper empty
 * marker before any force pass reads them. */
function ensureGrainsDemState(
  state: WebGPUComputeState,
  dem: WebGPUGrainsDemParams,
): GrainsDemState | null {
  const signature = [
    state.texSize, dem.historySlots, dem.gridDim,
    dem.cellSize.toFixed(4), dem.radius.toFixed(4), dem.subCount,
    dem.clumpShape,
  ].join('|');
  if (state.dem && state.dem.signature === signature) return state.dem;
  if (state.dem) destroyGrainsDemState(state.dem);
  const { device } = state;
  const N = state.texSize * state.texSize;
  const cells = dem.gridDim * dem.gridDim * dem.gridDim;
  const makePipeline = (
    code: string,
    types: Array<'uniform' | 'read-only-storage' | 'storage'>,
  ): GPUComputePipeline => {
    return getOrCreateComputePipeline(device, {
      code, entryPoint: 'main',
      layout: {
        kind: 'explicit',
        bindGroupLayoutDescriptors: [{
          entries: types.map((type, binding) => ({
            binding,
            visibility: GPUShaderStage.COMPUTE,
            buffer: { type },
          })),
        }],
      },
    });
  };
  const RO = 'read-only-storage' as const;
  const RW = 'storage' as const;
  const UN = 'uniform' as const;
  const storageOpts = (size: number): GPUBufferDescriptor => ({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  try {
    // WC-KI1 wiring: the boundary application pipeline. Its
    // layout is hand-built (the couple pair rides textures,
    // which the buffer-only makePipeline above cannot
    // express); it is created with the DEM state and bound
    // per dispatch by the step.
    const boundaryPipeline = getOrCreateComputePipeline(device, {
      code: DEM_BOUNDARY_WGSL, entryPoint: 'main',
      layout: {
        kind: 'explicit',
        bindGroupLayoutDescriptors: [{
          entries: [
            { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
            { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
            { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
            { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
            { binding: 4, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
            { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
            { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          ],
        }],
      },
    });
    const boundaryUBuf = device.createBuffer({ size: DEM_BOUNDARY_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const boundaryUData = new Float32Array(new ArrayBuffer(DEM_BOUNDARY_UNIFORM_BYTES));
    state.dem = {
      signature,
      pipelines: {
        grid: makePipeline(DEM_GRID_WGSL, [UN, RO, RW, RW, RW, RO, RO]),
        force: makePipeline(DEM_FORCE_WGSL, [UN, RO, RO, RO, RW, RW, RW, RW, RO, RW, RO]),
        integrate: makePipeline(DEM_INTEGRATE_WGSL, [UN, RW, RW, RW, RO, RW, RO, RO]),
        lifecycle: makePipeline(DEM_LIFECYCLE_WGSL, [UN, RO, RW, RW, RW, RW, RW, RO, RW, RO, RO]),
        finalize: makePipeline(DEM_FINALIZE_WGSL, [UN, RW, RW, RW, RW, RW, RO]),
      },
      uBuf: device.createBuffer({ size: DEM_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      uData: new Float32Array(new ArrayBuffer(DEM_UNIFORM_BYTES)),
      boundaryPipeline,
      boundaryUBuf,
      boundaryUData,
      angVelBuf: device.createBuffer(storageOpts(N * 16)),
      quatBuf: device.createBuffer(storageOpts(N * 16)),
      subCount: dem.subCount,
      subTable: dem.subTable,
      radius: dem.radius,
      histBuf: device.createBuffer(storageOpts(N * dem.subCount * dem.historySlots * 48)),
      boundaryHistBuf: device.createBuffer(storageOpts(N * dem.subCount * 2 * 32)),
      contribBuf: device.createBuffer(storageOpts(2 * N * dem.subCount * 16)),
      cellCountBuf: device.createBuffer(storageOpts(cells * 4)),
      cellSlotsBuf: device.createBuffer(storageOpts(cells * GRAINS_DEM_CELL_CAPACITY * 4)),
      statsBuf: device.createBuffer(storageOpts(16)),
      statsStagingBuf: device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
      prevPosBuf: device.createBuffer(storageOpts(N * 16)),
      sleepDummyBuf: device.createBuffer({ size: 12, usage: GPUBufferUsage.STORAGE }),
      accumulator: 0,
      wasActive: false,
      needsInit: true,
      configEpoch: -1,
      historyInits: 0,
      prevSeeded: false,
      qualityIndex: 0,
      qualityFramesPast: 0,
      qualityEmaMs: 0,
      qualityMaxSubsteps: dem.maxSubsteps,
      qualityMeasurePending: false,
      framesStepped: 0,
      substepsLastFrame: 0,
      statsPending: false,
      statsCache: { cellOverflow: 0, slotOverflow: 0 },
    };
  } catch {
    state.dem = null;
    return null;
  }
  // CAND43-PREMISE-ACCOUNTING (M1): the DEM state as one
  // aggregate entry — the same buffer set destroyGrainsDemState
  // tears down (uniform blocks and the readback staging buffer
  // excluded, per the accounting module's rules).
  {
    const d = state.dem;
    registerGpuState(
      'wgpu:dem',
      'solver-state',
      d.angVelBuf.size + d.quatBuf.size + d.histBuf.size
        + d.boundaryHistBuf.size + d.contribBuf.size
        + d.cellCountBuf.size + d.cellSlotsBuf.size + d.statsBuf.size
        + d.prevPosBuf.size + d.sleepDummyBuf.size,
    );
  }
  return state.dem;
}

function destroyGrainsDemState(dem: GrainsDemState): void {
  dem.uBuf.destroy();
  dem.boundaryUBuf.destroy();
  dem.angVelBuf.destroy();
  dem.quatBuf.destroy();
  dem.histBuf.destroy();
  dem.boundaryHistBuf.destroy();
  dem.contribBuf.destroy();
  dem.cellCountBuf.destroy();
  dem.cellSlotsBuf.destroy();
  dem.statsBuf.destroy();
  dem.statsStagingBuf.destroy();
  dem.prevPosBuf.destroy();
  dem.sleepDummyBuf.destroy();
  unregisterGpuState('wgpu:dem');
}

/** Create the MPM solver state on first use and recreate it
 * when its signature (pool size, grid dims, cell size,
 * material id and state-schema version) changes —
 * recreation is a full state-init trigger, as are
 * state creation itself and an MPM off->on transition (both
 * set needsInit, which the next step's init dispatch
 * consumes). Buffers are WebGPU zero-initialised; the init
 * dispatch writes F = I / C = 0 / Jp = 1 before any p2g pass
 * reads them. */
function ensureMpmState(
  state: WebGPUComputeState,
  mpm: WebGPUMpmParams,
): MpmState | null {
  const signature = [
    state.texSize, mpm.gridDimX, mpm.gridDimY, mpm.gridDimZ,
    mpm.dx.toFixed(6), mpm.domainMinX.toFixed(4), mpm.domainMinY.toFixed(4), mpm.domainMinZ.toFixed(4),
    mpm.materialId ?? '', mpm.stateSchemaVersion ?? '',
  ].join('|');
  if (state.mpm && state.mpm.signature === signature) return state.mpm;
  if (state.mpm) destroyMpmState(state.mpm);
  const { device } = state;
  const N = state.texSize * state.texSize;
  const nodes = mpm.gridDimX * mpm.gridDimY * mpm.gridDimZ;
  const makePipeline = (
    code: string,
    types: Array<'uniform' | 'read-only-storage' | 'storage'>,
  ): GPUComputePipeline => {
    return getOrCreateComputePipeline(device, {
      code, entryPoint: 'main',
      layout: {
        kind: 'explicit',
        bindGroupLayoutDescriptors: [{
          entries: types.map((type, binding) => ({
            binding,
            visibility: GPUShaderStage.COMPUTE,
            buffer: { type },
          })),
        }],
      },
    });
  };
  const RO = 'read-only-storage' as const;
  const RW = 'storage' as const;
  const UN = 'uniform' as const;
  const storageOpts = (size: number): GPUBufferDescriptor => ({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  try {
    state.mpm = {
      signature,
      pipelines: {
        init: makePipeline(MPM_INIT_WGSL, [UN, RW, RW]),
        p2g: makePipeline(MPM_P2G_WGSL, [UN, RO, RO, RW, RO, RW, RW, RW]),
        grid: makePipeline(MPM_GRID_WGSL, [UN, RW, RW, RW]),
        g2p: makePipeline(MPM_G2P_WGSL, [UN, RO, RW, RW, RW]),
        prepGrid: makePipeline(MPM_PREP_GRID_WGSL, [RW, RW]),
      },
      uBuf: device.createBuffer({ size: MPM_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      uData: new Float32Array(new ArrayBuffer(MPM_UNIFORM_BYTES)),
      stateFBuf: device.createBuffer(storageOpts(N * 48)),
      stateCBuf: device.createBuffer(storageOpts(N * 48)),
      gridMomMassBuf: device.createBuffer(storageOpts(nodes * 16)),
      gridVelBuf: device.createBuffer(storageOpts(nodes * 16)),
      sparseBuf: device.createBuffer(storageOpts((MPM_SPARSE_META_WORDS + nodes * 2) * 4)),
      sparseIndirectBuf: device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST }),
      sparseEpochSubsteps: 0,
      statsBuf: device.createBuffer(storageOpts(MPM_STATS_BYTES)),
      statsStagingBuf: device.createBuffer({ size: MPM_STATS_BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
      needsInit: true,
      wasActive: false,
      configEpoch: -1,
      framesStepped: 0,
      substepsLastFrame: 0,
      statsPending: false,
      statsCache: { projCount: 0, apexCount: 0 },
      statsRawPrev: { proj: 0, apex: 0 },
      statsStagingDestroyDeferred: false,
      foundation: null,
      foundationRefused: false,
      planCapped: false,
    };
  } catch {
    state.mpm = null;
    return null;
  }
  // HOTSPOT-03: seed the sparse epoch at 1 (stamps are zero-
  // initialised; epoch 0 would read as already-claimed). The
  // write is queued before any step submit that uses it.
  device.queue.writeBuffer(state.mpm.sparseBuf, 8, new Uint32Array([1]));
  // CAND43-PREMISE-ACCOUNTING (M1): the MPM state as one
  // aggregate entry — the same buffer set destroyMpmState
  // tears down (uniform block and readback staging excluded).
  {
    const m = state.mpm;
    registerGpuState(
      'wgpu:mpm',
      'solver-state',
      m.stateFBuf.size + m.stateCBuf.size + m.gridMomMassBuf.size
        + m.gridVelBuf.size + m.sparseBuf.size + m.sparseIndirectBuf.size
        + m.statsBuf.size,
    );
  }
  return state.mpm;
}

/** Create the DFSPH liquid state on first use (#479) and
 * recreate it when its signature (pool size, grid plan)
 * changes. Creation failure leaves the state null, so the
 * step simply does not engage the liquid group. */
function ensureWebGPULiquidState(
  state: WebGPUComputeState,
  liquid: WebGPULiquidParams,
): WebGPULiquidState | null {
  const plan = resolveLiquidGridPlan(liquid.bounceRadius, liquid.grainsSize, liquid.radius);
  const signature = `${state.texSize}|${liquidGridPlanKey(plan)}`;
  if (state.liquid && state.liquid.signature === signature) return state.liquid;
  if (state.liquid) destroyWebGPULiquidState(state.liquid);
  try {
    state.liquid = createWebGPULiquidState(state.device, state.texSize, plan);
  } catch {
    state.liquid = null;
  }
  return state.liquid;
}

/** Arm the DFSPH D-5 measurement form for this compute
 * state. Arming is explicit and diagnostic-only; while it
 * is off the liquid step encodes no residual dispatches. */
export function armWebGPULiquidMeasure(state: WebGPUComputeState): void {
  state.liquidMeasureArmed = true;
}

/** Disarm the DFSPH D-5 measurement form. */
export function disarmWebGPULiquidMeasure(state: WebGPUComputeState): void {
  state.liquidMeasureArmed = false;
}

/** The latest folded DFSPH measurement residuals, or null
 * while no liquid state stands. */
export function getWebGPULiquidMeasure(
  state: WebGPUComputeState,
): WebGPULiquidState['measureCache'] | null {
  return state.liquid ? state.liquid.measureCache : null;
}

function destroyMpmState(mpm: MpmState): void {
  if (mpm.foundation) {
    const f = mpm.foundation;
    f.feBBuf.destroy();
    f.fpABuf.destroy();
    f.fpBBuf.destroy();
    f.cBBuf.destroy();
    f.posCommittedBuf.destroy();
    f.velCommittedBuf.destroy();
    f.presentUBuf0.destroy();
    f.presentUBuf1.destroy();
    unregisterGpuState('wgpu:mpm-foundation');
    mpm.foundation = null;
  }
  mpm.uBuf.destroy();
  mpm.stateFBuf.destroy();
  mpm.stateCBuf.destroy();
  mpm.gridMomMassBuf.destroy();
  mpm.gridVelBuf.destroy();
  mpm.sparseBuf.destroy();
  mpm.sparseIndirectBuf.destroy();
  mpm.statsBuf.destroy();
  unregisterGpuState('wgpu:mpm');
  if (mpm.statsPending) {
    // A stats readback is in flight on the staging buffer:
    // destroying it now would reject the pending mapAsync
    // and drop the frame's counts. The readback's settle
    // performs the destroy instead (GS-16).
    mpm.statsStagingDestroyDeferred = true;
  } else {
    mpm.statsStagingBuf.destroy();
  }
}

/** Build the U5-2 (#531) foundation state (the snow pass
 *  group, the second Fe/Fp/C generations, the committed
 *  presentation pair) on first foundation use. Failure sets
 *  foundationRefused: the step then refuses to engage the
 *  snow plan — snow never runs on the sand path. */
function ensureMpmFoundation(
  state: WebGPUComputeState,
  ms: MpmState,
): MpmFoundationState | null {
  if (ms.foundation) return ms.foundation;
  if (ms.foundationRefused) return null;
  const { device } = state;
  const N = state.texSize * state.texSize;
  const makePipeline = (
    code: string,
    types: Array<'uniform' | 'read-only-storage' | 'storage'>,
  ): GPUComputePipeline => {
    return getOrCreateComputePipeline(device, {
      code, entryPoint: 'main',
      layout: {
        kind: 'explicit',
        bindGroupLayoutDescriptors: [{
          entries: types.map((type, binding) => ({
            binding,
            visibility: GPUShaderStage.COMPUTE,
            buffer: { type },
          })),
        }],
      },
    });
  };
  const RO = 'read-only-storage' as const;
  const RW = 'storage' as const;
  const UN = 'uniform' as const;
  const storageOpts = (size: number): GPUBufferDescriptor => ({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  try {
    const presentUBuf0 = device.createBuffer({ size: MPM_PRESENT_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const presentUBuf1 = device.createBuffer({ size: MPM_PRESENT_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(presentUBuf0, 0, new Uint32Array([0, N, 0, 0]));
    device.queue.writeBuffer(presentUBuf1, 0, new Uint32Array([1, N, 0, 0]));
    ms.foundation = {
      pipelines: {
        initFoundation: makePipeline(MPM_INIT_FOUNDATION_WGSL, [UN, RW, RW, RW, RW, RW, RW]),
        p2gSnow: makePipeline(MPM_P2G_SNOW_WGSL, [UN, RO, RO, RO, RO, RW, RW, RW]),
        g2pSnow: makePipeline(MPM_G2P_SNOW_WGSL, [UN, RO, RW, RW, RW, RW]),
        material: makePipeline(MPM_MATERIAL_WGSL, [UN, RO, RO, RO, RW, RW, RW, RO]),
        commit: makePipeline(MPM_COMMIT_WGSL, [UN, RW]),
        present: makePipeline(MPM_PRESENT_WGSL, [UN, RO, RW, RW, RW, RW]),
      },
      feBBuf: device.createBuffer(storageOpts(N * 48)),
      fpABuf: device.createBuffer(storageOpts(N * 48)),
      fpBBuf: device.createBuffer(storageOpts(N * 48)),
      cBBuf: device.createBuffer(storageOpts(N * 48)),
      posCommittedBuf: device.createBuffer(storageOpts(N * 16)),
      velCommittedBuf: device.createBuffer(storageOpts(N * 16)),
      presentUBuf0,
      presentUBuf1,
      committedIsPrimary: true,
      stopped: false,
      record: null,
    };
  } catch {
    ms.foundationRefused = true;
    return null;
  }
  {
    const f = ms.foundation;
    registerGpuState(
      'wgpu:mpm-foundation',
      'solver-state',
      f.feBBuf.size + f.fpABuf.size + f.fpBBuf.size + f.cBBuf.size
        + f.posCommittedBuf.size + f.velCommittedBuf.size,
    );
  }
  return ms.foundation;
}

/** Create the resident fluid grid on first use and seed both
 *  sides with the analytic vortex (Phase 25). */
function ensureFluidGrid(state: WebGPUComputeState): void {
  if (state.fluidABuf && state.fluidBBuf) return;
  const byteSize = WEBGPU_FLUID_SIZE * WEBGPU_FLUID_SIZE * 16;
  const opts: GPUBufferDescriptor = {
    size: byteSize,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  };
  state.fluidABuf = state.device.createBuffer(opts);
  state.fluidBBuf = state.device.createBuffer(opts);
  // CAND43-PREMISE-ACCOUNTING (M1): the MAC velocity grid pair
  // (unregistered by destroyWebGPUCompute with the main set).
  registerGpuState('wgpu:fluidA', 'field', state.fluidABuf.size);
  registerGpuState('wgpu:fluidB', 'field', state.fluidBBuf.size);
  const init = createFluidInitialFieldData();
  state.device.queue.writeBuffer(state.fluidABuf, 0, init.buffer as ArrayBuffer, init.byteOffset, init.byteLength);
  state.device.queue.writeBuffer(state.fluidBBuf, 0, init.buffer as ArrayBuffer, init.byteOffset, init.byteLength);
  state.fluidPingIsA = true;
}

/** Replace the baked morph cloud of a live state (Phase R): called
 * when the morph bake is rebuilt (target / scale / seed / … change)
 * after the state was created. */
export function updateWebGPUMorphData(state: WebGPUComputeState, morphData: Float32Array): void {
  const byteSize = state.texSize * state.texSize * 16;
  if (morphData.byteLength !== byteSize) return;
  state.device.queue.writeBuffer(state.morphBuf, 0, morphData.buffer as ArrayBuffer, morphData.byteOffset, morphData.byteLength);
}

/** Replace the baked morph companion normals of a live state
 * (Phase X3): the normals are rebuilt by the same bake that
 * produces the target cloud, so the two updates travel together. */
export function updateWebGPUMorphNormalData(state: WebGPUComputeState, normalData: Float32Array): void {
  const byteSize = state.texSize * state.texSize * 16;
  if (normalData.byteLength !== byteSize) return;
  state.device.queue.writeBuffer(state.morphNormalBuf, 0, normalData.buffer as ArrayBuffer, normalData.byteOffset, normalData.byteLength);
}

/** Mirror the named-attribute bake into the velocity pass's
 * attribute texture (Phase 28, 9-5): the exact Float32Array the
 * WebGL passes bind as uAttrTex (the group-gate-adjusted copy),
 * uploaded verbatim so the WGSL steering state mode reads the
 * same slot values as the GLSL chunk. A size mismatch (stale
 * bake from a previous texSize) is ignored — the init path
 * re-uploads the current bake when the state lands. */
export function updateWebGPUAttrData(state: WebGPUComputeState, attrData: Float32Array): void {
  const byteSize = state.texSize * state.texSize * 16;
  if (attrData.byteLength !== byteSize) return;
  state.device.queue.writeTexture(
    { texture: state.attrTexture },
    attrData.buffer as ArrayBuffer,
    { bytesPerRow: state.texSize * 16, rowsPerImage: state.texSize },
    { width: state.texSize, height: state.texSize },
  );
}

/** Publish the particle-kind separation mask (WC-KI1 wiring,
 * design section 3.7 first proposal): kindData[i] = 1 marks
 * particle i as DEM-owned, 0 as liquid. The mask is resolved
 * by the runtime from the group framework
 * (lib/gpgpuGroups.ts resolveDemKindMembership, over the same
 * attribute bake the attribute mirror carries) and uploaded
 * here into both GPU carriers — the storage buffer the FLIP
 * splat / deposit and the DEM passes read, and the texture
 * the velocity pass reads — from this one CPU array, so the
 * carriers cannot disagree. Passing null (no designation
 * stands) clears both carriers back to all-liquid and drops
 * the CPU copy, so the step's engagement condition falls back
 * to the pre-wiring form everywhere. A size mismatch (a stale
 * mask from a previous texSize) is ignored, the attribute
 * mirror's own rule. */
export function updateWebGPUDemKindData(state: WebGPUComputeState, kindData: Uint32Array | null): void {
  const N = state.texSize * state.texSize;
  if (kindData && kindData.length !== N) return;
  state.demKindData = kindData ? kindData.slice() : null;
  const bufData = new Uint32Array(N);
  const texData = new Float32Array(N * 4);
  if (kindData) {
    for (let i = 0; i < N; i += 1) {
      const k = kindData[i] ? 1 : 0;
      bufData[i] = k;
      texData[i * 4] = k;
    }
  }
  state.device.queue.writeBuffer(state.demKindBuf, 0, bufData);
  state.device.queue.writeTexture(
    { texture: state.demKindTex },
    texData,
    { bytesPerRow: state.texSize * 16, rowsPerImage: state.texSize },
    { width: state.texSize, height: state.texSize },
  );
}

/** Seed a live state with restored particle arrays — the
 * initial-state applier's WebGPU route (GS-18 product-path
 * premise fix). The writes are exactly the ones
 * initWebGPUCompute seeds a fresh state with, applied to
 * the standing state: positions into the current ping-pong
 * input (per the caller's ping flag), the spawn-position
 * buffer and the Verlet previous-position buffer;
 * velocities into the current velocity input. The output
 * side is left alone, exactly as at init, where the first
 * step writes it. Solver-owned states whose per-particle
 * state derives from the particles (the MPM F / C state,
 * the DEM history) are flagged for re-initialisation,
 * mirroring the config-epoch discipline in the step: their
 * next step re-derives from the seeded positions instead
 * of continuing from state built against the old ones. A
 * size mismatch refuses (false) and writes nothing, so the
 * caller can surface the reason rather than applying
 * partially. */
export function seedWebGPUComputeState(
  state: WebGPUComputeState,
  pingIsA: boolean,
  posData: Float32Array,
  velData: Float32Array,
): boolean {
  const byteSize = state.texSize * state.texSize * 16;
  if (posData.byteLength !== byteSize || velData.byteLength !== byteSize) return false;
  const { device } = state;
  const posIn = pingIsA ? state.posABuf : state.posBBuf;
  const velIn = pingIsA ? state.velABuf : state.velBBuf;
  device.queue.writeBuffer(posIn, 0, posData.buffer as ArrayBuffer, posData.byteOffset, posData.byteLength);
  device.queue.writeBuffer(velIn, 0, velData.buffer as ArrayBuffer, velData.byteOffset, velData.byteLength);
  device.queue.writeBuffer(state.initPosBuf, 0, posData.buffer as ArrayBuffer, posData.byteOffset, posData.byteLength);
  device.queue.writeBuffer(state.prevPosBuf, 0, posData.buffer as ArrayBuffer, posData.byteOffset, posData.byteLength);
  if (state.mpm) state.mpm.needsInit = true;
  if (state.dem) state.dem.needsInit = true;
  return true;
}

/** Per-frame morph parameters for stepWebGPUCompute (Phase R;
 * the kick fields joined in Phase X3). */
export interface WebGPUMorphParams {
  enabled: boolean;
  strength: number;
  orbitSpeed: number;
  replicaPhaseGain: number;
  /** OBJ normal kick speed (Phase O); 0 skips the kick block. */
  objNormalSpeed: number;
  /** Sim time of the last morph (re)bake / kick-speed change. */
  kickStart: number;
}

/** Per-frame force parameters for stepWebGPUCompute (Phase X3):
 * a flat mirror of the WebGL velocity/position uniform set. Every
 * group is inert unless its `*Enabled` flag is set, matching the
 * WebGL branch's gating. Enum fields carry the same integer ids
 * the WebGL branch resolves from the config's string unions. */
/** Per-frame live rule parameters for stepWebGPUCompute
 * (Grammar 2.0 stage 1, WGSL slice): the generated WGSL REP
 * program and its identity. The step (re)builds the REP
 * pipeline when the signature changes — the rebuild is the
 * reset — and evaluates it on the interval cadence, exactly
 * as the WebGL wiring rebuilds / re-runs its REP. */
export interface WebGPULiveRuleEvalParams {
  /** The generated REP program (buildRuleEvalWgsl). */
  wgsl: string;
  /** Rule-list signature (rules / groups / names / texSize). */
  signature: string;
  /** Evaluation interval in steps (>= 1). */
  interval: number;
  /** U7-7 P-3: the program keeps the membership texels in
   *  the upper half of the REP arrays, which are then
   *  allocated at twice the particle count. */
  groupSplit?: boolean;
}

export interface WebGPUForceParams {
  // Particle rules (G10 stage 3): optional — the pass layer
  // sets them while effective rules exist (velocity permits /
  // position kill consuming the baked mask).
  particleRulesEnabled?: boolean;
  particleRuleKillEnabled?: boolean;
  // Live particle rules (Grammar 2.0 stage 1, WGSL slice):
  // optional — the pass layer sets them while the WGSL REP
  // stands (buildRuleEvalWgsl non-null). liveRulesEnabled
  // turns on the velocity consumption (permits AND +
  // extension gates), the kill / true-kill / pin flags the
  // position consumption (packed into the position uniform's
  // flag word by the step), and liveRuleEval carries the REP
  // program itself.
  liveRulesEnabled?: boolean;
  liveRuleKillEnabled?: boolean;
  liveRuleTrueKillEnabled?: boolean;
  liveRulePinnedEnabled?: boolean;
  liveRuleEval?: WebGPULiveRuleEvalParams | null;
  // Rule velocity effects (VEL-EFFECTS-WGSL): the fx
  // program the step evaluates on the REP's cadence,
  // immediately after the REP, and the velocity flag that
  // turns the tail's fx block on. Both are set together
  // by the pass layer (the block never stands without the
  // program, nor the program without the REP's output to
  // read).
  liveRuleFxEval?: WebGPULiveRuleEvalParams | null;
  ruleVelFxEnabled?: boolean;
  // Density repulsion (XP §2-08): the operator's enable
  // and resolved plan (lib/gpgpuDensityRepel.ts).
  densityRepelEnabled?: boolean;
  densityRepelPlan?: {
    strength: number;
    radius: number;
    restDensity: number;
    stride: number;
    samples: number;
    sampleScale: number;
  };
  audioBlast: number;
  // Audio swirl (Golden Showcase GS-01, candidate E):
  // optional — the pass layer sets it from the same composed
  // blast (blast x gpgpuAudioSwirl). Absent = 0, the
  // tangential term never applies.
  audioSwirl?: number;
  nBodyEnabled: boolean; nBodyStrength: number; nBodySoftening: number; nBodyRepulsion: number; nBodySamples: number;
  curlEnabled: boolean; curlStrength: number; curlScale: number; curlSymmetry: number; curlMode: number; curlOctaves: number;
  boidsEnabled: boolean; boidsSeparation: number; boidsAlignment: number; boidsCohesion: number; boidsRadius: number;
  attractorEnabled: boolean; attractorType: number; attractorStrength: number; attractorScale: number;
  attractor2Enabled: boolean; attractor2Type: number; attractor2Strength: number; attractor2Scale: number;
  attractor3Enabled: boolean; attractor3Type: number; attractor3Strength: number; attractor3Scale: number;
  attractor4Enabled: boolean; attractor4Type: number; attractor4Strength: number; attractor4Scale: number;
  levyEnabled: boolean; levyStrength: number; levyRate: number;
  kuramotoEnabled: boolean; kuramotoCoupling: number; kuramotoSpread: number; kuramotoRadius: number;
  particleLifeEnabled: boolean; particleLifeStrength: number; particleLifeRadius: number; particleLifeFriction: number; particleLifeSpecies: number;
  particleLifeMatrix: Float32Array | null;
  // Meander (Grammar 2.0 stage 2, B7 follow-up): optional —
  // the pass layer sets them from the same config keys the
  // WebGL uniforms read (amount / scale verbatim; the
  // standalone flag from meanderStandaloneActive). Absent =
  // amount 0, the wander term never applies.
  particleLifeMeanderAmount?: number;
  particleLifeMeanderScale?: number;
  meanderStandaloneEnabled?: boolean;
  vortexEnabled: boolean; vortexStrength: number; vortexTilt: number;
  windEnabled: boolean; windStrength: number; windX: number; windY: number; windZ: number; windGust: number;
  wellEnabled: boolean; wellStrength: number; wellSoftening: number; wellOrbit: number; wellCount: number; wellSpread: number;
  elasticEnabled: boolean; elasticStrength: number;
  magneticEnabled: boolean; magneticStrength: number; magneticBX: number; magneticBY: number; magneticBZ: number;
  sphEnabled: boolean; sphPressure: number; sphViscosity: number; sphRadius: number; sphRestDensity: number;
  // Adaptive SPH stage 1 (foundation Ki-10 remainder):
  // optional — when true (and sphEnabled), the step builds
  // the SPH grid and runs the velocity pass's grid variant
  // (lib/webgpuSphGrid.ts). Absent / false = the stock
  // sampled supply, bit-identical. WebGPU route only.
  sphAdaptiveEnabled?: boolean;
  // C-group C7 key-ification (plan A): the particle Sleeping
  // calm threshold (lib/webgpuSleeping.ts sleepSpeed), driven
  // by the registry key gpgpuParticleSleepSpeed (default 2.5,
  // resolved by the scene passes). Absent = the sleeping
  // state's stored config stands (the module default, whose
  // sleepSpeed is the same 2.5), so default behaviour is
  // unchanged.
  particleSleepSpeed?: number;
  // Adaptive SPH automatic engagement (C-group C6):
  // optional — when true (and sphEnabled, and the manual
  // flag above is off), the step runs the premise
  // monitor (lib/webgpuSphGridAuto.ts): the grid is
  // built as a probe and the grid supply engages only
  // in scenes whose consumed stats readbacks confirm
  // zero overflow drops. Absent / false = the monitor
  // never runs. WebGPU route only.
  sphAdaptiveAutoEnabled?: boolean;
  vFieldEnabled: boolean; vFieldType: number; vFieldStrength: number; vFieldScale: number;
  springEnabled: boolean; springStrength: number;
  sdfEnabled: boolean; sdfShape: number; sdfX: number; sdfY: number; sdfZ: number; sdfSize: number; sdfBounce: number;
  // SDF stick (U1-7): the resolved stick plan (optional —
  // the pass layer sets the three together while the plan
  // stands; lib/gpgpuStick.ts resolveSdfStick).
  stickEnabled?: boolean; stickHoldSeconds?: number; stickCaptureDistance?: number;
  floorEnabled: boolean; floorY: number; floorBounce: number;
  mouseEnabled: boolean; mousePos: { x: number; y: number; z: number }; mouseStrength: number; mouseRadius: number; mouseMode: number; mousePaintRate: number;
  verletEnabled: boolean;
  // Age lifecycle (Phase 15, UE5 #18): the position-pass respawn
  // law's parameters, mirroring the WebGL uniform derivations.
  ageEnabled: boolean; ageMax: number; ageReplicaCount: number; ageReplicaStep: number; replicaAgeBase: number;
  emitLightEnabled: boolean; emitLightPos: { x: number; y: number; z: number };
  // Crowd steering (Phase 20 stage 2): structurally the
  // SteeringSeekResolved of lib/steering.ts. Phase 28 (9-5)
  // put stateSlot / stateThreshold to work: mode 3 reads the
  // mirrored attribute bake at binding 13.
  steeringSeek: WebGPUSteeringParams | null;
  // Obstacle avoidance (Round 84 gap 2, M1): the WGSL twins
  // of the GLSL Phase 15 / Phase AB terms read the same keys
  // the WebGL uniforms use.
  steerAvoid: number;
  steerAvoidRange: number;
  particleLifeAvoid: number;
  particleLifeVisionRange: number;
  // Crowd state machine (Round 84 gap 2): structurally the
  // CrowdResolved of lib/steering.ts.
  crowd: WebGPUCrowdParams | null;
}

/** Per-frame crowd parameters for stepWebGPUCompute (Round 84
 * gap 2): structurally the CrowdResolved of lib/steering.ts. */
export interface WebGPUCrowdParams {
  enabled: boolean;
  /** Resolved by the caller via crowdAvoidStrength (the
   *  steer-avoid key while positive, else 1). */
  avoidStrength: number;
  avoidRange: number;
  avoidHysteresis: number;
  idleSpeed: number;
  idleSpeedOut: number;
  idleRadius: number;
  idleDamping: number;
  laneCount: number;
  laneWidth: number;
  laneOffset: number;
  laneLateralGain: number;
  laneLookAheadScale: number;
  /** Carried for structural parity with CrowdResolved. The
   *  WGSL route has no mesh SDF subsystem (the mesh colliders
   *  are WebGL-only), so the flag is not consumed here: the
   *  WGSL crowd evaluates the analytic obstacle only. */
  multiObstacleEnabled: boolean;
}

/** Per-frame fluid field parameters for stepWebGPUCompute
 * (Phase 25): the same config values the WebGL branch assigns to
 * the advection material and the velocity pass's fluid uniforms. */
export interface WebGPUFluidParams {
  enabled: boolean;
  diffuse: number;
  decay: number;
  strength: number;
  influence: number;
  scale: number;
  extForce: boolean;
}

/** Per-frame FLIP 3D parameters for stepWebGPUCompute
 * (Phase 26): the same config values the WebGL branch feeds
 * runFlip3dPasses / applyFlip3dCoupleUniforms, with the same
 * clamps applied by the caller. `active` is flip3dActive
 * (mode '3d' + flip on + fluid on); `resolution` is the shared
 * resolveFlip3dResolution result (0 while inactive). */
export interface WebGPUFlip3dParams {
  active: boolean;
  resolution: number;
  pressureIterations: number;
  viscosity: number;
  surfaceTension: number;
  vorticityEnabled: boolean;
  vorticityEpsilon: number;
  blend: number;
  transfer: number;
  bounceRadius: number;
  fluidScale: number;
  count: number;
}

/** Per-frame Grains DEM parameters for stepWebGPUCompute
 * (stage 2-1): the resolved plan values from
 * resolveGrainsDemPlan / resolveGrainsDemGrid
 * (lib/gpgpuGrains.ts) plus the boundary / lifecycle subsets
 * the DEM passes consume. `active` is the plan's verdict; the
 * step additionally checks the device storage-buffer limit
 * before running the DEM group. */
export interface WebGPUGrainsDemParams {
  active: boolean;
  radius: number;
  mass: number;
  inertia: number;
  /** Sphere clump (model 5): sub-sphere centre offset in units
   * of R on the local x axis; 0 = single sphere (legacy).
   * Inert while clumpShape > 0. */
  clumpOffset: number;
  /** Clump template selector (model 7): 0 = legacy path,
   * 1 = tetrahedron, 2 = three-sphere chain. Part of the DEM
   * state signature: a change recreates the state (history
   * reset), even when the sub-sphere count is unchanged. */
  clumpShape: number;
  /** Sub-spheres per grain (from the plan). */
  subCount: number;
  /** Sub-sphere table (model 7): centroid-relative local
   * centres in the principal frame + radii, world units,
   * subCount entries. Uploaded into the uniform every frame. */
  subTable: readonly GrainsDemSubSphere[];
  /** Body-frame inertia about the template x axis. */
  inertiaPar: number;
  /** Body-frame inertia about the template y axis. */
  inertiaPerp: number;
  /** Body-frame inertia about the template z axis (model 7). */
  inertiaZ: number;
  /** Circumscribed radius R * (1 + clumpOffset). */
  circumRadius: number;
  kn: number;
  kt: number;
  cn: number;
  ct: number;
  muS: number;
  muFloor: number;
  rollingFriction: number;
  localDamping: number;
  historySlots: number;
  maxSubsteps: number;
  autoQuality: boolean;
  cellSize: number;
  gridDim: number;
  floorEnabled: boolean;
  floorY: number;
  sdfEnabled: boolean;
  sdfShape: number;
  sdfX: number;
  sdfY: number;
  sdfZ: number;
  sdfSize: number;
  mouseEnabled: boolean;
  mousePos: { x: number; y: number; z: number };
  mouseRadius: number;
  mouseMode: number;
  mousePaintRate: number;
  ageEnabled: boolean;
  ageMax: number;
  ageReplicaCount: number;
  ageReplicaStep: number;
  replicaAgeBase: number;
  emitLightEnabled: boolean;
  emitLightPos: { x: number; y: number; z: number };
  /** Config-load epoch (lib/gpgpuGrains.ts): a change since the
   * DEM state was initialised re-initialises the contact
   * history (preset-switch rule, design section 7). Optional:
   * absent means the epoch rule never fires. */
  configEpoch?: number;
}

/** Live DEM statistics for diagnostics / gates: cumulative
 * overflow counters (read back asynchronously; values lag by a
 * frame or two) plus the CPU-side stepping state. */
export interface WebGPUGrainsDemStats {
  active: boolean;
  framesStepped: number;
  substepsLastFrame: number;
  qualityMaxSubsteps: number;
  cellOverflow: number;
  slotOverflow: number;
  historyInits: number;
}

export function getWebGPUGrainsDemStats(state: WebGPUComputeState): WebGPUGrainsDemStats {
  const dem = state.dem;
  if (!dem) {
    return { active: false, framesStepped: 0, substepsLastFrame: 0, qualityMaxSubsteps: 0, cellOverflow: 0, slotOverflow: 0, historyInits: 0 };
  }
  return {
    active: dem.wasActive,
    framesStepped: dem.framesStepped,
    substepsLastFrame: dem.substepsLastFrame,
    qualityMaxSubsteps: dem.qualityMaxSubsteps,
    cellOverflow: dem.statsCache.cellOverflow,
    slotOverflow: dem.statsCache.slotOverflow,
    historyInits: dem.historyInits,
  };
}

/** Per-frame MPM parameters for stepWebGPUCompute (GS-18 W2):
 * the resolved plan values from resolveMpm / planMpmSubsteps
 * (lib/gpgpuMpm.ts). `active` is the plan's verdict; the step
 * additionally checks the device storage-buffer limit and the
 * DEM precedence (the two replacement solvers never own the
 * same frame — DEM, the older certified path, wins) before
 * running the MPM group. */
export interface WebGPUMpmParams {
  active: boolean;
  /** Substeps this frame and their dt (the caller's
   * planMpmSubsteps result, guard pair applied). */
  substeps: number;
  subDt: number;
  /** Lamé mu and bulk modulus K (hardening applies inside the
   * constitutive via Jp). */
  mu: number;
  bulkK: number;
  /** Cone factors at the plan's alignment (alpha applied). */
  eta: number;
  etaPsi: number;
  tensileCutoff: number;
  hardening: number;
  particleMass: number;
  particleVolume: number;
  /** Fixed-point scale of the grid atomics (the plan's
   *  derived value from resolveMpm, GS-12): written to the
   *  uniform scale slot; 1e9 unless the plan's node-mass
   *  bound forced it down. */
  fixedScale: number;
  gridDimX: number;
  gridDimY: number;
  gridDimZ: number;
  domainMinX: number;
  domainMinY: number;
  domainMinZ: number;
  dx: number;
  /** Floor weak form (GS-18 premise retake §7): when true,
   *  the grid pass zeroes the tangential components at the
   *  lowest stencil node layer (y = 2) after the normal
   *  removal. False keeps the shipped floor form verbatim. */
  floorNoslipLowest: boolean;
  /** Config-load epoch (the DEM rule): a change since the
   * state was initialised re-initialises the solver state.
   * Optional: absent means the epoch rule never fires. */
  configEpoch?: number;
  /** Material identity of the resolved plan (U5-1 stage 2,
   * hole 3-a): the registry material id and the material's
   * state-schema version. Both are part of the state
   * signature in ensureMpmState, so switching the material
   * (or a state-schema change under the same material)
   * recreates the solver state and the new material starts
   * from the initial state instead of reading the previous
   * material's F / C / Jp under a different meaning.
   * Optional: absent reads as empty, which still keys the
   * state consistently for legacy callers. */
  materialId?: string;
  stateSchemaVersion?: string;
  /** U5-2 (#531): the stage-1 foundation path. True only
   *  for the complete-form snow law (ResolvedMpm.foundation);
   *  absent / false keeps the shipped sand path as-is. */
  foundation?: boolean;
  /** Lamé lambda (the snow path; the step writes it into
   *  the uniform's bulkK slot, which the snow shaders read
   *  as lambda). */
  lambda?: number;
  /** Snow law constants (Stomakhin 2013 Table 2). */
  thetaC?: number;
  thetaS?: number;
  xi?: number;
  /** S-6 diagnostic source (M-1 point N6): the caller's
   *  planMpmSubsteps capped flag for this frame, published
   *  through the stats' stop record bits. */
  planCapped?: boolean;
}

/** Live MPM statistics for diagnostics / gates: the cumulative
 * projection / apex counters (read back asynchronously; values
 * lag by a frame or two) plus the CPU-side stepping state.
 * The firing rates are counters / (framesStepped x substeps
 * x N) at the caller's accounting. */
/** The foundation reason record (U5-2 #531, determination
 *  Q-11): the combined reason bits (the MPM_REASON_* values
 *  of lib/gpgpuMpm.ts, with the S-6 diagnostic bit folded in
 *  from the plan's capped flag), the failing substep's
 *  ordinal, the smallest failing particle index, the
 *  failing particle count, and the last committed
 *  generation. Values lag by a frame or two (the readback
 *  is asynchronous). */
export interface WebGPUMpmStopRecord {
  bits: number;
  failedSubstepOrdinal: number;
  minParticle: number;
  failCount: number;
  committedGeneration: number;
  stopped: boolean;
}

export interface WebGPUMpmStats {
  active: boolean;
  framesStepped: number;
  substepsLastFrame: number;
  projCount: number;
  apexCount: number;
  /** U5-2 (#531): the foundation reason record (snow
   *  path); null while no foundation state exists. */
  stopRecord: WebGPUMpmStopRecord | null;
  /** The foundation was wanted but could not be built. */
  foundationRefused: boolean;
}

export function getWebGPUMpmStats(state: WebGPUComputeState): WebGPUMpmStats {
  const mpm = state.mpm;
  if (!mpm) {
    return {
      active: false, framesStepped: 0, substepsLastFrame: 0,
      projCount: 0, apexCount: 0, stopRecord: null, foundationRefused: false,
    };
  }
  const f = mpm.foundation;
  let stopRecord: WebGPUMpmStopRecord | null = null;
  if (f) {
    const s6 = mpm.planCapped ? 32 : 0;
    stopRecord = f.record
      ? { ...f.record, bits: f.record.bits | s6 }
      : {
        bits: s6, failedSubstepOrdinal: 0, minParticle: -1,
        failCount: 0, committedGeneration: 0, stopped: false,
      };
  }
  return {
    active: mpm.wasActive,
    framesStepped: mpm.framesStepped,
    substepsLastFrame: mpm.substepsLastFrame,
    projCount: mpm.statsCache.projCount,
    apexCount: mpm.statsCache.apexCount,
    stopRecord,
    foundationRefused: mpm.foundationRefused,
  };
}

/** Release operation (3) of determination Q-10 for the GPU
 *  foundation path: clear the stop latch and the reason
 *  record and resume from the committed generation (the
 *  failed substep's candidate was never committed, so
 *  nothing is rewound). Explicit only — nothing in the
 *  solver calls this automatically. Returns false when no
 *  stop stands. */
export function retryWebGPUMpmFromCommitted(state: WebGPUComputeState): boolean {
  const ms = state.mpm;
  const f = ms?.foundation;
  if (!ms || !f || !f.stopped) return false;
  // Clear the record words 2-5 and the latch (word 7),
  // leaving the committed generation (word 6) untouched:
  // the role parity is defined against it.
  const q = state.device.queue;
  q.writeBuffer(ms.statsBuf, 8, new Uint32Array([0, 0]));
  q.writeBuffer(ms.statsBuf, 16, new Uint32Array([4294967295, 0]));
  q.writeBuffer(ms.statsBuf, 28, new Uint32Array([0]));
  f.stopped = false;
  f.record = null;
  return true;
}


/** The steering subset stepWebGPUCompute consumes (Phase 20). */
export interface WebGPUSteeringParams {
  active: boolean;
  modeId: number;
  strength: number;
  maxSpeed: number;
  maxForce: number;
  target: { x: number; y: number; z: number };
  target1: { x: number; y: number; z: number };
  slowingRadius: number;
  stateSlot: number;
  stateThreshold: number;
  path: readonly { x: number; y: number; z: number }[];
  pathPacked: Float32Array;
  pathLookAhead: number;
  pathRadius: number;
}

/** (Re)create the WGSL REP state when the signature changed
 * (Grammar 2.0 stage 1, WGSL slice). Both ping-pong buffers
 * and the published texture are seeded with the REP's
 * initial state — full permit (all force bits set), state
 * 0, condition bits 0, display 0 — the value the WebGL REP
 * starts from (its state starts cleared and the REP has not
 * run yet). Recreation on a signature change IS the reset:
 * the WebGL wiring rebuilds its REP the same way when the
 * rule list changes. */
/** The explicit bind group layout shared by the live REP
 * and fx pipelines. Both generated programs declare all
 * six bindings unconditionally (uniform / sim position /
 * sim velocity / attribute texture / previous aggregate /
 * output), but the sim buffers are only *read* while a
 * live rule condition references a sim variable — with an
 * 'auto' pipeline layout the unread bindings drop out of
 * the reflected layout, the step's bind groups (which
 * always supply all six entries) fail validation, and the
 * invalid command buffer silently discards the whole
 * frame's compute, freezing the simulation at its initial
 * state (FIX-RULESWITCH-PIN-RELEASE: the column-79 defect,
 * where the WebGPU route stayed frozen under a pin rule
 * and a release in the same list could not unfreeze it).
 * The explicit layout — the same discipline as the
 * velocity / position passes' layouts above — keeps
 * every declared binding present regardless of which
 * conditions the current rule list carries. */
function liveRepBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout(liveRepBglDesc());
}

/** The layout above as plain descriptor data (HOTSPOT-17):
 * the device pipeline cache derives the live pipelines'
 * layout key from this data (canonicalDescriptorKey),
 * while the layout object itself is still built by
 * liveRepBindGroupLayout from the same data — one source
 * of truth for the six entries, consumed in both forms.
 * A builder rather than a module-level constant: the
 * entries reference GPUShaderStage, which exists only
 * where a device does, so the descriptor is built on
 * first pipeline creation, never during module
 * evaluation. */
function liveRepBglDesc(pulse = false): GPUBindGroupLayoutDescriptor {
  return {
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ...(pulse ? [storageEntry(6, true)] : []),
    ],
  };
}

function ensureLiveRepState(
  state: WebGPUComputeState,
  evalParams: WebGPULiveRuleEvalParams,
): LiveRepState {
  const existing = state.liveRep;
  if (existing && existing.signature === evalParams.signature) return existing;
  if (existing) destroyLiveRepState(existing);
  const { device } = state;
  // HOTSPOT-17 (hand-composed with FIX-RULESWITCH-PIN-RELEASE):
  // the pipeline now comes from the device pipeline cache,
  // but the layout stays the explicit shared one — the
  // cache treats it as a custom layout whose key is the
  // canonical serialisation of liveRepBglDesc() and whose
  // factory builds exactly the pipeline layout that was
  // created inline here before, so the column-79 fix is
  // preserved verbatim; only the re-creation is skipped
  // when the same program is requested again.
  const pulse = evalParams.wgsl.includes('respawnKind');
  const pipeline = getOrCreateComputePipeline(device, {
    code: evalParams.wgsl,
    entryPoint: 'main',
    layout: pulse ? {
      kind: 'explicit', bindGroupLayoutDescriptors: [liveRepBglDesc(true)],
    } : {
      kind: 'custom',
      key: canonicalDescriptorKey(liveRepBglDesc()),
      createLayout: () => device.createPipelineLayout({ bindGroupLayouts: [liveRepBindGroupLayout(device)] }),
    },
  });
  const count = state.texSize * state.texSize;
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
  // U7-7 P-3: [0, count) is the REP output, [count, 2 count)
  // the membership texels while the storage is separated;
  // only the first part is ever published to the texture.
  const texels = evalParams.groupSplit ? count * 2 : count;
  const stateA = device.createBuffer({ size: texels * 16, usage });
  const stateB = device.createBuffer({ size: texels * 16, usage });
  const initial = new Float32Array(texels * 4);
  for (let i = 0; i < texels; i++) initial[i * 4] = LIVE_RULE_MASK_FULL_PERMIT;
  device.queue.writeBuffer(stateA, 0, initial);
  device.queue.writeBuffer(stateB, 0, initial);
  const tex = device.createTexture({
    size: [state.texSize, state.texSize, 1],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: tex },
    initial,
    { bytesPerRow: state.texSize * 16, rowsPerImage: state.texSize },
    [state.texSize, state.texSize, 1],
  );
  const rep: LiveRepState = {
    pulse: pulse ? createRespawnPipelines(device, count) : undefined,
    signature: evalParams.signature,
    pipeline,
    uBuf: device.createBuffer({ size: LIVE_REP_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    uData: new Float32Array(LIVE_REP_UNIFORM_BYTES / 4),
    stateA,
    stateB,
    pingIsA: true,
    tex,
    steps: 0,
  };
  state.liveRep = rep;
  // CAND43-PREMISE-ACCOUNTING (M1): the live rule-evaluation
  // state pair plus its carrier texture (rgba32float).
  registerGpuState(
    'wgpu:liveRep',
    'solver-state',
    (rep.pulse?.kind.size ?? 0) + rep.stateA.size + rep.stateB.size + rep.tex.width * rep.tex.height * 16,
  );
  return rep;
}

function destroyLiveRepState(rep: LiveRepState): void {
  rep.pulse?.kind.destroy();
  rep.uBuf.destroy();
  rep.stateA.destroy();
  rep.stateB.destroy();
  rep.tex.destroy();
  unregisterGpuState('wgpu:liveRep');
}

/** The velocity-effects pass state (VEL-EFFECTS-WGSL):
 *  the fx program's pipeline, its uniform block (the REP
 *  uniform layout — the two programs read the same
 *  values), the effects array the program writes (three
 *  parts stacked, 3N vec4s) and the carrier texture the
 *  step publishes it into for the velocity pass. Unlike
 *  the REP the pass carries no state of its own, so there
 *  is no ping-pong: the array is rewritten whole on every
 *  evaluation frame. */
interface LiveFxState {
  signature: string;
  pipeline: GPUComputePipeline;
  uBuf: GPUBuffer;
  uData: Float32Array<ArrayBuffer>;
  outBuf: GPUBuffer;
  tex: GPUTexture;
  /** Pose bridge (VEL-EFFECTS-POSE-BRIDGE): MAP_READ
   * staging for the carrier readback that feeds the
   * draw's uRuleVelFxTex on the WebGPU route — the same
   * staging discipline as the position readback. */
  stagingBuf: GPUBuffer;
  /** A carrier mapAsync is in flight. */
  readbackPending: boolean;
  /** Evaluations so far (one per REP evaluation frame
   * while the fx stands). */
  evalCount: number;
  /** The evaluation whose data the staging buffer
   * currently holds (0 while nothing was staged). */
  stagedEval: number;
  /** The evaluation the last completed carrier readback
   * consumed. stagedEval === readEval means the bridge
   * already holds the newest carrier. */
  readEval: number;
}

function ensureLiveFxState(
  state: WebGPUComputeState,
  evalParams: WebGPULiveRuleEvalParams,
): LiveFxState {
  const existing = state.liveFx;
  if (existing && existing.signature === evalParams.signature) return existing;
  if (existing) destroyLiveFxState(existing);
  const { device } = state;
  // HOTSPOT-17: the same cache route as the REP pipeline
  // above, against the same explicit shared layout (see
  // ensureLiveRepState for the composition note).
  const pulse = evalParams.wgsl.includes('respawnKind');
  const pipeline = getOrCreateComputePipeline(device, {
    code: evalParams.wgsl,
    entryPoint: 'main',
    layout: pulse ? {
      kind: 'explicit', bindGroupLayoutDescriptors: [liveRepBglDesc(true)],
    } : {
      kind: 'custom',
      key: canonicalDescriptorKey(liveRepBglDesc()),
      createLayout: () => device.createPipelineLayout({ bindGroupLayouts: [liveRepBindGroupLayout(device)] }),
    },
  });
  const count = state.texSize * state.texSize;
  const outBuf = device.createBuffer({
    size: count * 3 * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const tex = device.createTexture({
    size: [state.texSize, state.texSize * 3, 1],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  // The neutral aggregate, so the carrier is valid before
  // the first evaluation (which lands in the same step,
  // before the velocity pass): scale 1, no cap, no align,
  // no pose override, no rand, unpinned.
  const initial = new Float32Array(count * 3 * 4);
  for (let i = 0; i < count; i++) {
    initial[i * 4] = 1; initial[i * 4 + 1] = 1e30; initial[i * 4 + 2] = 0; initial[i * 4 + 3] = -1;
    const b = (count + i) * 4;
    initial[b] = 0; initial[b + 1] = 1; initial[b + 2] = 0; initial[b + 3] = 0;
  }
  device.queue.writeTexture(
    { texture: tex },
    initial,
    { bytesPerRow: state.texSize * 16, rowsPerImage: state.texSize * 3 },
    [state.texSize, state.texSize * 3, 1],
  );
  const fx: LiveFxState = {
    signature: evalParams.signature,
    pipeline,
    uBuf: device.createBuffer({ size: LIVE_REP_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    uData: new Float32Array(LIVE_REP_UNIFORM_BYTES / 4),
    outBuf,
    tex,
    stagingBuf: device.createBuffer({
      size: count * 3 * 16,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    }),
    readbackPending: false,
    evalCount: 0,
    stagedEval: 0,
    readEval: 0,
  };
  state.liveFx = fx;
  // CAND43-PREMISE-ACCOUNTING (M1): the live effect-aggregate
  // output plus its carrier texture (rgba32float); the readback
  // staging buffer is not state and stays unregistered.
  registerGpuState(
    'wgpu:liveFx',
    'solver-state',
    fx.outBuf.size + fx.tex.width * fx.tex.height * 16,
  );
  return fx;
}

function destroyLiveFxState(fx: LiveFxState): void {
  fx.uBuf.destroy();
  fx.outBuf.destroy();
  fx.tex.destroy();
  fx.stagingBuf.destroy();
  unregisterGpuState('wgpu:liveFx');
}


// ---------------------------------------------------------------------
// SDF stick (U1-7): the WGSL half of the stick twin (the law
// lives in lib/gpgpuStick.ts; the WebGL half is
// components/gpgpuStickPass.ts). A dedicated kernel owns the
// per-particle state (anchor + remaining hold) in two
// rgba32float textures swapped per step, because the
// velocity / position data rides storage buffers whose
// binding budget is already full — the state instead travels
// as textures (sampled by the two consumer kernels, written
// only here). The kernel runs after the velocity pass (it
// reads the frame-start positions and the fresh velOut) and
// before the position pass (which pins from the state this
// step writes) — the same order as the WebGL route.

export interface WebGPUStickState {
  texA: GPUTexture;
  texB: GPUTexture;
  /** The texture holding the latest step's state. */
  current: GPUTexture;
  pipeline: GPUComputePipeline;
  uBuf: GPUBuffer;
  uData: Float32Array<ArrayBuffer>;
  uDataI: Int32Array;
  texSize: number;
  /** The next dispatch restarts the state (first dispatch,
   *  or the first after the twin stood down). */
  fresh: boolean;
}

const STICK_WGSL = /* wgsl */ `
struct StickUniforms {
  delta : f32,
  holdSeconds : f32,
  captureDistance : f32,
  reset : f32,
  sdfEnabled : f32,
  sdfShape : i32,
  sdfX : f32,
  sdfY : f32,
  sdfZ : f32,
  sdfSize : f32,
  texSize : u32,
  pad0 : f32,
};
@group(0) @binding(0) var<uniform> su : StickUniforms;
@group(0) @binding(1) var<storage, read> sPosIn : array<vec4f>;
@group(0) @binding(2) var<storage, read> sVelIn : array<vec4f>;
@group(0) @binding(3) var stickInTex : texture_2d<f32>;
@group(0) @binding(4) var stickOutTex : texture_storage_2d<rgba32float, write>;

fn stickGyroidField(p: vec3f, sc: vec3f, size: f32) -> f32 {
  let q = (p - sc) * (3.14159265 / max(size, 1.0));
  return sin(q.x) * cos(q.y) + sin(q.y) * cos(q.z) + sin(q.z) * cos(q.x);
}
fn stickGyroidNormal(p: vec3f, sc: vec3f, size: f32) -> vec3f {
  let q = (p - sc) * (3.14159265 / max(size, 1.0));
  let g = vec3f(
    cos(q.x) * cos(q.y) - sin(q.z) * sin(q.x),
    cos(q.y) * cos(q.z) - sin(q.x) * sin(q.y),
    cos(q.z) * sin(q.x) - sin(q.y) * sin(q.z)
  );
  return normalize(g + vec3f(0.0001));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= su.texSize * su.texSize) { return; }
  let coords = vec2i(i32(idx % su.texSize), i32(idx / su.texSize));
  var prev = textureLoad(stickInTex, coords, 0);
  if (su.reset > 0.5) { prev = vec4f(0.0); }
  let pos = sPosIn[idx].xyz;
  let vel = sVelIn[idx].xyz;
  var remaining = prev.a;
  var held = remaining > 0.0;
  // Hold break (STICK_BREAK_EPSILON in lib/gpgpuStick.ts,
  // mirrored as a literal): the particle is no longer where
  // the pin left it — something else moved it.
  if (held && length(pos - prev.xyz) > 0.001) { held = false; }
  var outState = vec4f(0.0);
  if (held) {
    remaining -= su.delta;
    if (remaining > 0.0) { outState = vec4f(prev.xyz, remaining); }
  } else if (su.sdfEnabled > 0.5) {
    // The analytic SDF block, branch-identical to the
    // velocity / position kernels' (and the GLSL passes').
    let sc = vec3f(su.sdfX, su.sdfY, su.sdfZ);
    var sd = 0.0;
    var sn = vec3f(0.0, 1.0, 0.0);
    if (su.sdfShape == 0) {
      sd = length(pos - sc) - su.sdfSize;
      sn = normalize(pos - sc + vec3f(0.0001));
    } else if (su.sdfShape == 1) {
      let q = abs(pos - sc) - vec3f(su.sdfSize);
      sd = length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
      let dq = pos - sc; let dd = abs(dq) - vec3f(su.sdfSize);
      if (max(dd.x, max(dd.y, dd.z)) > 0.0) { sn = normalize(max(dd, vec3f(0.0)) * sign(dq)); }
      else if (dd.x > dd.y && dd.x > dd.z) { sn = vec3f(sign(dq.x), 0.0, 0.0); }
      else if (dd.y > dd.z) { sn = vec3f(0.0, sign(dq.y), 0.0); }
      else { sn = vec3f(0.0, 0.0, sign(dq.z)); }
    } else if (su.sdfShape == 2) {
      let lp = pos - sc; let r2 = su.sdfSize * 0.35;
      let ringD = length(lp.xz) - su.sdfSize;
      sd = length(vec2f(ringD, lp.y)) - r2;
      let lxz = length(lp.xz) + 0.001;
      sn = normalize(vec3f(lp.x / lxz * ringD, lp.y, lp.z / lxz * ringD));
    } else if (su.sdfShape == 4) {
      sd = stickGyroidField(pos, sc, su.sdfSize) * su.sdfSize * 0.227;
      sn = stickGyroidNormal(pos, sc, su.sdfSize);
    } else {
      let yc = clamp(pos.y - sc.y, -su.sdfSize, su.sdfSize);
      let dp = vec3f(pos.x - sc.x, pos.y - sc.y - yc, pos.z - sc.z);
      sd = length(dp) - su.sdfSize * 0.4;
      sn = normalize(dp + vec3f(0.0001));
    }
    if (sd <= su.captureDistance) {
      let vn = dot(vel, sn);
      if (vn <= 0.0) { outState = vec4f(pos - sn * sd, su.holdSeconds); }
    }
  }
  textureStore(stickOutTex, coords, outState);
}
`;

function ensureWebGPUStickState(state: WebGPUComputeState): WebGPUStickState | null {
  if (state.stick && state.stick.texSize === state.texSize) return state.stick;
  try {
    const { device, texSize } = state;
    if (state.stick) {
      state.stick.texA.destroy();
      state.stick.texB.destroy();
      state.stick.uBuf.destroy();
    }
    // 0x04 | 0x08 | 0x02 = TEXTURE_BINDING |
    // STORAGE_BINDING | COPY_DST (the numeric form is
    // the codebase idiom where the @webgpu/types member
    // is possibly-undefined; see RESTIR_TEX_USAGE).
    const usage = 0x04 | 0x08 | 0x02;
    const texA = device.createTexture({ size: [texSize, texSize, 1], format: 'rgba32float', usage });
    const texB = device.createTexture({ size: [texSize, texSize, 1], format: 'rgba32float', usage });
    // Deterministic start: both targets zeroed (a = 0 = no
    // holds) through a one-off copy from a zeroed buffer
    // (a mapped-at-creation range starts zeroed).
    const zeroBuf = device.createBuffer({
      size: texSize * texSize * 16,
      usage: GPUBufferUsage.COPY_SRC,
      mappedAtCreation: true,
    });
    zeroBuf.getMappedRange();
    zeroBuf.unmap();
    const initEnc = device.createCommandEncoder();
    const zeroSrc = { buffer: zeroBuf, bytesPerRow: texSize * 16, rowsPerImage: texSize };
    initEnc.copyBufferToTexture(zeroSrc, { texture: texA }, [texSize, texSize, 1]);
    initEnc.copyBufferToTexture(zeroSrc, { texture: texB }, [texSize, texSize, 1]);
    device.queue.submit([initEnc.finish()]);
    zeroBuf.destroy();
    // Built here, not at module level: the lib reads the
    // WebGPU globals at call time (velBGLDesc /
    // posBGLDesc follow the same rule).
    const stickBglDesc: GPUBindGroupLayoutDescriptor = {
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } },
      ],
    };
    const pipeline = getOrCreateComputePipeline(device, {
      code: STICK_WGSL, entryPoint: 'main',
      layout: { kind: 'explicit', bindGroupLayoutDescriptors: [stickBglDesc] },
    });
    const uData = new Float32Array(12);
    const uBuf = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    state.stick = {
      texA, texB, current: texA, pipeline, uBuf,
      uData, uDataI: new Int32Array(uData.buffer),
      texSize, fresh: true,
    };
    return state.stick;
  } catch {
    state.stick = null;
    return null;
  }
}

export function stepWebGPUCompute(
  state: WebGPUComputeState,
  pingIsA: boolean,
  deltaIn: number,
  time: number,
  gravity: number,
  turbulence: number,
  bounceRadius: number,
  bounce: number,
  speed: number,
  morph?: WebGPUMorphParams | null,
  forces?: WebGPUForceParams | null,
  fluid?: WebGPUFluidParams | null,
  flip3d?: WebGPUFlip3dParams | null,
  dem?: WebGPUGrainsDemParams | null,
  mpm?: WebGPUMpmParams | null,
  liquid?: WebGPULiquidParams | null,
): void {
  const { device, velPipeline, posPipeline, posABuf, posBBuf, velABuf, velBBuf, morphBuf, morphNormalBuf, initPosBuf, prevPosBuf, particleLifeBuf, velUBuf, posUBuf, texSize } = state;
  const N = texSize * texSize;

  // XP section 5-24 product track (2026-12-11): while the DEM
  // plan is active, cap the frame delta at the DEM frame
  // quantum the accumulator can consume (maxSubsteps x
  // GRAINS_DEM_DT). The DEM receives gravity only through the
  // velocity pass (operator splitting; the substeps add none)
  // and the lifecycle converts product velocity with the fixed
  // (speed x 60) factor, so an uncapped live delta - the app
  // loop's rAF delta, clamped to 0.05 s there - delivers
  // delta / (1/60) times the gravity impulse per unit of DEM
  // time while the accumulator drops the excess time: the
  // pile is over-driven every frame and never settles. The
  // cap keeps the velocity pass, the conversion and the
  // accumulator in one time convention. At a delta at or
  // below the quantum (the certified harness's fixed 1/60
  // step included) this is a no-op.
  const delta = dem && dem.active
    ? Math.min(deltaIn, Math.max(1, Math.floor(dem.maxSubsteps)) * GRAINS_DEM_DT)
    : deltaIn;

  // Diagnostic snapshot support (Stage 0 S7, plan A1): number
  // this step so the staging copies at the end of the step can
  // be attributed to it as a pos+vel pair.
  state.diagFrameCounter += 1;
  const diagStepFrame = state.diagFrameCounter;

  // SDF stick (U1-7): the twin stands while the pass layer's
  // resolved plan says so, except while the DEM plan
  // replaces the position pass (the WebGL suppression
  // family's WebGPU member — no consumption then at all).
  // While the twin is down an existing state is marked
  // fresh, so a later re-enable restarts the holds instead
  // of resuming stale anchors.
  const stickOn = !!(forces && forces.stickEnabled) && !(dem && dem.active);
  if (state.stick && !stickOn) state.stick.fresh = true;

  const posIn  = pingIsA ? posABuf : posBBuf;
  const posOut = pingIsA ? posBBuf : posABuf;
  const velIn  = pingIsA ? velABuf : velBBuf;
  const velOut = pingIsA ? velBBuf : velABuf;

  // Write vel uniforms into pre-allocated buffer (no new Float32Array per frame)
  const velU = state.velUData;
  const velI = state.velUDataI;
  velU[1] = delta; velU[2] = time; velU[3] = gravity;
  velU[4] = turbulence; velU[5] = bounceRadius; velU[6] = bounce; velU[7] = speed;
  velU[8] = morph && morph.enabled ? 1 : 0;
  velU[9] = morph ? morph.strength : 0;
  velU[10] = morph ? morph.orbitSpeed : 0;
  velU[11] = morph ? morph.replicaPhaseGain : 0;
  velU[12] = morph ? morph.objNormalSpeed : 0;
  velU[13] = morph ? morph.kickStart : 0;
  const f = forces;
  velU[14] = f ? f.audioBlast : 0;
  velU[15] = f && f.nBodyEnabled ? 1 : 0;
  velU[16] = f ? f.nBodyStrength : 0;
  velU[17] = f ? f.nBodySoftening : 0;
  velU[18] = f ? f.nBodyRepulsion : 0;
  velI[19] = f ? f.nBodySamples : 2;
  velU[20] = f && f.curlEnabled ? 1 : 0;
  velU[21] = f ? f.curlStrength : 0;
  velU[22] = f ? f.curlScale : 0;
  velI[23] = f ? f.curlSymmetry : 0;
  velI[24] = f ? f.curlMode : 0;
  velI[25] = f ? f.curlOctaves : 1;
  velU[26] = f && f.boidsEnabled ? 1 : 0;
  velU[27] = f ? f.boidsSeparation : 0;
  velU[28] = f ? f.boidsAlignment : 0;
  velU[29] = f ? f.boidsCohesion : 0;
  velU[30] = f ? f.boidsRadius : 0;
  velU[31] = f && f.attractorEnabled ? 1 : 0;
  velI[32] = f ? f.attractorType : 0;
  velU[33] = f ? f.attractorStrength : 0;
  velU[34] = f ? f.attractorScale : 0;
  velU[35] = f && f.levyEnabled ? 1 : 0;
  velU[36] = f ? f.levyStrength : 0;
  velU[37] = f ? f.levyRate : 0;
  velU[38] = f && f.kuramotoEnabled ? 1 : 0;
  velU[39] = f ? f.kuramotoCoupling : 0;
  velU[40] = f ? f.kuramotoSpread : 0;
  velU[41] = f ? f.kuramotoRadius : 0;
  velU[42] = f && f.particleLifeEnabled ? 1 : 0;
  velU[43] = f ? f.particleLifeStrength : 0;
  velU[44] = f ? f.particleLifeRadius : 0;
  velU[45] = f ? f.particleLifeFriction : 0;
  velI[46] = f ? f.particleLifeSpecies : 2;
  velU[47] = f && f.vortexEnabled ? 1 : 0;
  velU[48] = f ? f.vortexStrength : 0;
  velU[49] = f ? f.vortexTilt : 0;
  velU[50] = f && f.windEnabled ? 1 : 0;
  velU[51] = f ? f.windStrength : 0;
  velU[52] = f ? f.windX : 0;
  velU[53] = f ? f.windY : 0;
  velU[54] = f ? f.windZ : 0;
  velU[55] = f ? f.windGust : 0;
  velU[56] = f && f.wellEnabled ? 1 : 0;
  velU[57] = f ? f.wellStrength : 0;
  velU[58] = f ? f.wellSoftening : 0;
  velU[59] = f ? f.wellOrbit : 0;
  velI[60] = f ? f.wellCount : 1;
  velU[61] = f ? f.wellSpread : 0;
  velU[62] = f && f.elasticEnabled ? 1 : 0;
  velU[63] = f ? f.elasticStrength : 0;
  velU[64] = f && f.magneticEnabled ? 1 : 0;
  velU[65] = f ? f.magneticStrength : 0;
  velU[66] = f ? f.magneticBX : 0;
  velU[67] = f ? f.magneticBY : 0;
  velU[68] = f ? f.magneticBZ : 0;
  velU[69] = f && f.sphEnabled ? 1 : 0;
  velU[70] = f ? f.sphPressure : 0;
  velU[71] = f ? f.sphViscosity : 0;
  velU[72] = f ? f.sphRadius : 0;
  velU[73] = f ? f.sphRestDensity : 0;
  velU[74] = f && f.vFieldEnabled ? 1 : 0;
  velI[75] = f ? f.vFieldType : 3;
  velU[76] = f ? f.vFieldStrength : 0;
  velU[77] = f ? f.vFieldScale : 0;
  velU[78] = f && f.springEnabled ? 1 : 0;
  velU[79] = f ? f.springStrength : 0;
  velU[80] = f && f.sdfEnabled ? 1 : 0;
  velI[81] = f ? f.sdfShape : 0;
  velU[82] = f ? f.sdfX : 0;
  velU[83] = f ? f.sdfY : 0;
  velU[84] = f ? f.sdfZ : 0;
  velU[85] = f ? f.sdfSize : 0;
  velU[86] = f ? f.sdfBounce : 0;
  velU[87] = f && f.floorEnabled ? 1 : 0;
  velU[88] = f ? f.floorY : 0;
  velU[89] = f ? f.floorBounce : 0;
  velU[90] = f && f.mouseEnabled ? 1 : 0;
  velU[91] = f ? f.mousePos.x : 0;
  velU[92] = f ? f.mousePos.y : 0;
  velU[93] = f ? f.mousePos.z : 0;
  velU[94] = f ? f.mouseStrength : 0;
  velU[95] = f ? f.mouseRadius : 0;
  velI[96] = f ? f.mouseMode : 0;
  velU[97] = f ? f.mousePaintRate : 0;
  velU[98] = f && f.ageEnabled ? 1 : 0;
  // Crowd steering (Phase 20 stage 2): indices 99-113, path
  // points at 116 + 4 per point (vec3f stride 16 bytes).
  const st = f ? f.steeringSeek : null;
  velU[99] = st && st.active ? 1 : 0;
  velI[100] = st ? st.modeId : 0;
  velU[101] = st ? st.strength : 0;
  velU[102] = st ? st.maxSpeed : 0;
  velU[103] = st ? st.maxForce : 0;
  velU[104] = st ? st.target.x : 0;
  velU[105] = st ? st.target.y : 0;
  velU[106] = st ? st.target.z : 0;
  velU[107] = st ? st.target1.x : 0;
  velU[108] = st ? st.target1.y : 0;
  velU[109] = st ? st.target1.z : 0;
  velU[110] = st ? st.slowingRadius : 0;
  velI[111] = st ? Math.min(st.path.length, 8) : 0;
  velU[112] = st ? st.pathLookAhead : 0;
  velU[113] = st ? st.pathRadius : 0;
  velU[114] = 0; velU[115] = 0;
  for (let pi = 0; pi < 8; pi++) {
    velU[116 + pi * 4] = st ? st.pathPacked[pi * 3] : 0;
    velU[116 + pi * 4 + 1] = st ? st.pathPacked[pi * 3 + 1] : 0;
    velU[116 + pi * 4 + 2] = st ? st.pathPacked[pi * 3 + 2] : 0;
    velU[116 + pi * 4 + 3] = 0;
  }
  // Strange attractor unit 2 (Phase 27): indices 148-151,
  // appended at the end of the uniform block.
  velU[148] = f && f.attractor2Enabled ? 1 : 0;
  velI[149] = f ? f.attractor2Type : 0;
  velU[150] = f ? f.attractor2Strength : 0;
  velU[151] = f ? f.attractor2Scale : 0;
  // Steering state mode (Phase 28, 9-5): indices 152-153.
  velI[152] = st ? st.stateSlot : 0;
  velU[153] = st ? st.stateThreshold : 0.5;
  // Strange attractor units 3 and 4 (Phase 29): indices
  // 156-163 (154-155 are the Phase 28 alignment pads, left 0).
  velU[156] = f && f.attractor3Enabled ? 1 : 0;
  velI[157] = f ? f.attractor3Type : 0;
  velU[158] = f ? f.attractor3Strength : 0;
  velU[159] = f ? f.attractor3Scale : 0;
  velU[160] = f && f.attractor4Enabled ? 1 : 0;
  velI[161] = f ? f.attractor4Type : 0;
  velU[162] = f ? f.attractor4Strength : 0;
  velU[163] = f ? f.attractor4Scale : 0;
  // Obstacle avoidance + crowd (Round 84 gap 2): indices
  // 164-183 (181-183 are the alignment pads, left 0).
  velU[164] = f ? f.steerAvoid : 0;
  velU[165] = f ? f.steerAvoidRange : 0;
  velU[166] = f ? f.particleLifeAvoid : 0;
  velU[167] = f ? f.particleLifeVisionRange : 0;
  const cw = f ? f.crowd : null;
  velU[168] = cw && cw.enabled ? 1 : 0;
  velU[169] = cw ? cw.avoidRange : 0;
  velU[170] = cw ? cw.avoidHysteresis : 0.2;
  velU[171] = cw ? cw.avoidStrength : 1;
  velU[172] = cw ? cw.idleSpeed : 0.05;
  velU[173] = cw ? cw.idleSpeedOut : 0.1;
  velU[174] = cw ? cw.idleRadius : 0;
  velU[175] = cw ? cw.idleDamping : 0.9;
  velI[176] = cw ? cw.laneCount : 1;
  velU[177] = cw ? cw.laneWidth : 20;
  velU[178] = cw ? cw.laneOffset : 0;
  velU[179] = cw ? cw.laneLateralGain : 1;
  velU[180] = cw ? cw.laneLookAheadScale : 1;
  // Particle rules (G10 stage 3): index 184 (185-187 pads, left 0).
  velU[184] = f && f.particleRulesEnabled ? 1 : 0;
  // Live rules (Grammar 2.0 stage 1, WGSL slice): index 185
  // (the repurposed G10 pad slot; the buffer stays 752).
  velU[185] = f && f.liveRulesEnabled ? 1 : 0;
  // Audio swirl (Golden Showcase GS-01, candidate E): index
  // 186 (the repurposed second G10 pad slot; buffer stays 768).
  velU[186] = f ? (f.audioSwirl ?? 0) : 0;
  // Meander (Grammar 2.0 stage 2, B7 follow-up): indices
  // 188-190, appended at the struct tail (191 is the pad).
  velU[188] = f ? (f.particleLifeMeanderAmount ?? 0) : 0;
  velU[189] = f ? (f.particleLifeMeanderScale ?? 1) : 1;
  velU[190] = f && f.meanderStandaloneEnabled ? 1 : 0;
  velU[192] = f && f.ruleVelFxEnabled ? 1 : 0;
  // Density repulsion (XP §2-08): indices 196-202,
  // appended at the tail (203 is the pad, left 0).
  velU[196] = f && f.densityRepelEnabled ? 1 : 0;
  velU[197] = f?.densityRepelPlan?.strength ?? 1;
  velU[198] = f?.densityRepelPlan?.radius ?? 40;
  velU[199] = f?.densityRepelPlan?.stride ?? 1;
  velU[200] = f?.densityRepelPlan?.samples ?? 1;
  velU[201] = f?.densityRepelPlan?.sampleScale ?? 1;
  velU[202] = f?.densityRepelPlan?.restDensity ?? 2;
  // SDF stick (U1-7): index 204 (205-207 are the pads).
  velU[204] = stickOn ? 1 : 0;
  state.velUDataU32[0] = texSize; // texSizeはu32なのでUint32Arrayビューで書く
  device.queue.writeBuffer(velUBuf, 0, velU);

  // Particle Life matrix: resent only when the caller hands over a
  // new array (the pass layer caches by preset/species/seed).
  if (f && f.particleLifeMatrix && f.particleLifeMatrix !== state.lastParticleLifeMatrix) {
    if (f.particleLifeMatrix.byteLength === 36 * 4) {
      device.queue.writeBuffer(particleLifeBuf, 0, f.particleLifeMatrix.buffer as ArrayBuffer, f.particleLifeMatrix.byteOffset, f.particleLifeMatrix.byteLength);
      state.lastParticleLifeMatrix = f.particleLifeMatrix;
    }
  }

  // Write pos uniforms into pre-allocated buffer
  const posU = state.posUData;
  const posI = state.posUDataI;
  posU[1] = delta; posU[2] = speed; posU[3] = bounceRadius; posU[4] = time;
  posU[5] = f && f.verletEnabled ? 1 : 0;
  posU[6] = f && f.sdfEnabled ? 1 : 0;
  posI[7] = f ? f.sdfShape : 0;
  posU[8] = f ? f.sdfX : 0;
  posU[9] = f ? f.sdfY : 0;
  posU[10] = f ? f.sdfZ : 0;
  posU[11] = f ? f.sdfSize : 0;
  posU[12] = f && f.floorEnabled ? 1 : 0;
  posU[13] = f ? f.floorY : 0;
  posU[14] = f && f.mouseEnabled ? 1 : 0;
  posU[15] = f ? f.mousePos.x : 0;
  posU[16] = f ? f.mousePos.y : 0;
  posU[17] = f ? f.mousePos.z : 0;
  posU[18] = f ? f.mouseRadius : 0;
  posI[19] = f ? f.mouseMode : 0;
  posU[20] = f ? f.mousePaintRate : 0;
  // Age lifecycle (Phase 15): indices 21-29, matching the fields
  // appended to the position Uniforms struct.
  posU[21] = f && f.ageEnabled ? 1 : 0;
  posU[22] = f ? f.ageMax : 0;
  posU[23] = f ? f.ageReplicaCount : 1;
  posU[24] = f ? f.ageReplicaStep : 0;
  posU[25] = f ? f.replicaAgeBase : 0;
  posU[26] = f && f.emitLightEnabled ? 1 : 0;
  posU[27] = f ? f.emitLightPos.x : 0;
  posU[28] = f ? f.emitLightPos.y : 0;
  posU[29] = f ? f.emitLightPos.z : 0;
  // Particle rules (G10 stage 3): index 30 (31 is the pad, left 0).
  posU[30] = f && f.particleRuleKillEnabled ? 1 : 0;
  // Live rules (Grammar 2.0 stage 1, WGSL slice): index 31 —
  // the repurposed G10 pad slot, packed as a flag word
  // (bit 0 = live kill, bit 1 = live true-kill, bit 2 = live
  // pin, bit 3 = SDF stick (U1-7)) so the buffer stays
  // 128 bytes.
  posU[31] = ((f && f.liveRuleKillEnabled ? 1 : 0) | (f && f.liveRuleTrueKillEnabled ? 2 : 0) | (f && f.liveRulePinnedEnabled ? 4 : 0) | (stickOn ? 8 : 0));
  state.posUDataU32[0] = texSize;
  device.queue.writeBuffer(posUBuf, 0, posU);

  // Fluid field (Phase 25): write the shared fluid uniform block
  // every frame (the velocity pass reads fu.enabled/influence/
  // scale from the same buffer), then — only while the field is
  // enabled — run the advection dispatch BEFORE the velocity
  // pass so the velocity pass samples this frame's field, the
  // WebGL pass order. The grid ping-pong flips here; the velocity
  // pass binds the side just written.
  const fluidU = state.fluidUData;
  const fluidOn = Boolean(fluid && fluid.enabled);
  fluidU[0] = delta;
  fluidU[1] = fluid ? fluid.diffuse : 0;
  fluidU[2] = fluid ? fluid.decay : 0;
  fluidU[3] = fluid ? fluid.strength : 0;
  fluidU[4] = time;
  fluidU[5] = fluid && fluid.extForce ? 1 : 0;
  fluidU[6] = fluid ? fluid.influence : 0;
  fluidU[7] = fluid ? fluid.scale : 0;
  fluidU[8] = fluidOn ? 1 : 0;
  device.queue.writeBuffer(state.fluidUBuf, 0, fluidU);

  const enc = device.createCommandEncoder();

  // Stage-2 audit C2: bracket this step with GPU timestamps only
  // while the ?diag=1 surface has armed the timer. Unarmed (or no
  // timer on this device) the passes below receive `undefined`
  // descriptors, exactly the pre-C2 calls.
  const stepTimer = state.gpuStepTimer ?? null;
  const stepTiming = Boolean(stepTimer && gpuTimestampDiagArmed());

  // GPUTIMER-01: per-section descriptors (G1..G8). Each helper
  // returns `undefined` while unarmed, so every pass below keeps
  // its pre-GPUTIMER-01 descriptor shape; while armed it hands
  // the timer's writes for that section — both edges for a
  // single-pass section, the begin edge for the first pass of a
  // multi-pass section, the end edge for its last pass.
  const tsSectionDesc = (section: GpuTimestampSectionId): GPUComputePassDescriptor | undefined =>
    stepTiming ? { timestampWrites: stepTimer!.sectionWrites(section) } : undefined;
  const tsBeginDesc = (section: GpuTimestampSectionId): GPUComputePassDescriptor | undefined =>
    stepTiming ? { timestampWrites: stepTimer!.sectionBeginWrites(section) } : undefined;
  const tsEndDesc = (section: GpuTimestampSectionId): GPUComputePassDescriptor | undefined =>
    stepTiming ? { timestampWrites: stepTimer!.sectionEndWrites(section) } : undefined;

  let fluidReadBuf: GPUBuffer = state.fluidDummyBuf;
  if (fluidOn) {
    ensureFluidGrid(state);
    const fIn = state.fluidPingIsA ? state.fluidABuf! : state.fluidBBuf!;
    const fOut = state.fluidPingIsA ? state.fluidBBuf! : state.fluidABuf!;
    const fluidBG = device.createBindGroup({
      layout: state.fluidPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: state.fluidUBuf } },
        { binding: 1, resource: { buffer: fIn } },
        { binding: 2, resource: { buffer: fOut } },
      ],
    });
    const fluidPass = enc.beginComputePass(tsSectionDesc('fluid'));
    fluidPass.setPipeline(state.fluidPipeline);
    fluidPass.setBindGroup(0, fluidBG);
    fluidPass.dispatchWorkgroups(WEBGPU_FLUID_SIZE / 8, WEBGPU_FLUID_SIZE / 8);
    fluidPass.end();
    state.fluidPingIsA = !state.fluidPingIsA;
    fluidReadBuf = fOut;
  }

  // FLIP 3D (Phase 26): the solver steps BEFORE the velocity
  // pass, from the frame-start particle buffers (posIn / velIn
  // above — the same state the WebGL runner's P2G reads), and
  // the velocity pass couples from the PREVIOUS step's pair
  // (coupleVelTex / coupleBaseTex, refreshed at the end of
  // this step) — the WebGL frame order, where runFlip3dPasses steps
  // after runSimulationPasses and applyFlip3dCoupleUniforms
  // fills from the last completed step. The step is skipped
  // entirely (no grid, no dispatch) while flip3d is inactive
  // or the clamped dt is 0, mirroring the WebGL runner.
  const f3 = flip3d;
  const f3Active = Boolean(f3 && f3.active && f3.resolution > 0);
  const f3Dt = Math.min(Math.max(delta, 0), 0.05);
  let f3Grid: Flip3dGridState | null = null;
  if (f3Active) {
    f3Grid = ensureFlip3dGrid(state, f3!.resolution);
  }
  // WC-KI1 wiring (DEM<->FLIP pair): the engagement condition,
  // computed once here because every consumer keys off it —
  // the FLIP block's deposit dispatch and composite branch,
  // the velocity pass's DEM-owned couple skip, the DEM kind
  // masks and boundary application, and the position pass's
  // early run for the liquid set. The DEM state is ensured
  // HERE (not only inside the DEM group below) so a state-
  // creation failure reads as disengaged everywhere instead
  // of leaving the FLIP side engaged against a DEM group
  // that will never run; the DEM group re-ensures and gets
  // this same state back.
  //   grid side: the FLIP solver steps this frame, the DEM
  //     group can run, and a kind mask stands.
  //   pair side: grid side + a previous step's couple pair
  //     exists to consume (the velocity couple flag's own
  //     condition), plus a nonzero speed factor for the
  //     boundary application's velocity conversion.
  const demWantedEarly = Boolean(dem && dem.active);
  const demStatePre = demWantedEarly
    && state.device.limits.maxStorageBuffersPerShaderStage >= DEM_REQUIRED_STORAGE_BUFFERS
    ? ensureGrainsDemState(state, dem!)
    : null;
  const demKindPresent = state.demKindData !== null && state.demKindData.length === N;
  const demFlipGridSide = Boolean(f3Active && f3Grid && f3Dt > 0 && demStatePre && demKindPresent);
  const demFlipPairSide = demFlipGridSide && f3Grid!.framesStepped > 0 && speed !== 0;
  const flipVelU = state.flipVelUData;
  {
    const halfExtent = Math.max(1e-3, (f3 ? f3.bounceRadius : 0) * (f3 ? f3.fluidScale : 0));
    const res = f3Grid ? f3Grid.resolution : 32;
    // WC-KI1 wiring: while the pair stands the flag carries 2
    // (couple on + DEM-owned particles skip this pass's G2P;
    // their return is the DEM boundary application).
    flipVelU[0] = demFlipPairSide ? 2 : (f3Active && f3Grid && f3Grid.framesStepped > 0 ? 1 : 0);
    flipVelU[1] = f3 ? f3.blend : 0;
    flipVelU[2] = f3 ? f3.transfer : 0;
    flipVelU[3] = (2 * halfExtent / res) / 60;
    flipVelU[4] = halfExtent;
    flipVelU[5] = res;
    flipVelU[6] = f3Grid ? f3Grid.atlasW : 256;
    flipVelU[7] = f3Grid ? f3Grid.tilesX : 8;
    device.queue.writeBuffer(state.flipVelUBuf, 0, flipVelU);
  }
  let f3PendingCouple: { projected: GPUBuffer; base: GPUBuffer } | null = null;
  if (f3Active && f3Grid && f3Dt > 0) {
    const grid = f3Grid;
    const P = state.flip3dPipelines;
    const fu2 = state.flipUData;
    const fu2i = state.flipUDataU32;
    const avgWeight = Math.max(1, f3!.count) / (grid.resolution ** 3);
    // WC-KI1 wiring: the composite's liquid mass basis (see
    // DEM_FLIP_LIQUID_DENSITY) — rho * domain volume / count,
    // over the same half-extent the velocity coupling uniform
    // carries.
    const demFlipLiquidMass = (DEM_FLIP_LIQUID_DENSITY
      * Math.pow(2 * Math.max(1e-3, f3!.bounceRadius * f3!.fluidScale), 3))
      / Math.max(1, f3!.count);
    for (let s = 0; s < FLIP3D_UNIFORM_SLOTS; s++) {
      const o = s * (FLIP3D_UNIFORM_STRIDE / 4);
      fu2[o] = grid.resolution;
      fu2i[o + 1] = grid.atlasW;
      fu2i[o + 2] = grid.atlasH;
      fu2i[o + 3] = grid.tilesX;
      fu2[o + 4] = avgWeight;
      fu2[o + 5] = f3Dt;
      fu2[o + 6] = f3!.viscosity * f3Dt;
      fu2[o + 7] = f3!.surfaceTension;
      fu2[o + 8] = f3!.vorticityEpsilon;
      fu2[o + 9] = 4.0 * grid.resolution;
      fu2[o + 10] = f3!.bounceRadius;
      fu2[o + 11] = f3!.fluidScale;
      fu2i[o + 12] = N;
      fu2[o + 13] = demFlipLiquidMass;
      fu2i[o + 14] = demFlipGridSide ? 1 : 0;
      fu2[o + 15] = dem ? dem.mass : 0;
    }
    device.queue.writeBuffer(state.flipUBuf, 0, fu2);

    // HOTSPOT-22: step-local bind-group cache for the FLIP grid
    // passes. The viscosity loop (fixed 4 iterations) and the
    // pressure Jacobi loop (up to 32 iterations) ping-pong
    // between exactly two buffer combinations each, so creating
    // a fresh bind group on every iteration was pure churn:
    // a bind group is an immutable descriptor of the same
    // buffers, so the alternating pair is created once per
    // step and reused. The cache lives for this step only (it
    // is created here, alongside gridPass) because the buffer
    // combinations are step-local state; the descriptor
    // contents handed to the GPU are unchanged.
    const flipBgIds = new WeakMap<object, number>();
    let flipBgNextId = 1;
    const flipBgId = (obj: object): number => {
      let id = flipBgIds.get(obj);
      if (id === undefined) { id = flipBgNextId++; flipBgIds.set(obj, id); }
      return id;
    };
    const flipBgCache = new Map<string, GPUBindGroup>();
    const gridPass = (pipeline: GPUComputePipeline, slot: number, bufs: GPUBuffer[], workgroups: number, tsDesc?: GPUComputePassDescriptor) => {
      const cacheKey = `${flipBgId(pipeline)}|${slot}|${bufs.map((b) => flipBgId(b)).join(',')}`;
      let bg = flipBgCache.get(cacheKey);
      if (!bg) {
        bg = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: state.flipUBuf, offset: slot * FLIP3D_UNIFORM_STRIDE, size: FLIP3D_UNIFORM_BYTES } },
            ...bufs.map((buffer, i) => ({ binding: i + 1, resource: { buffer } })),
          ],
        });
        flipBgCache.set(cacheKey, bg);
      }
      const pass = enc.beginComputePass(tsDesc);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(workgroups);
      pass.end();
    };
    const texelGroups = Math.ceil(grid.texels / 256);

    // 0. Clears (FLIP rule: transfer and pressure restart at 0).
    // The DEM deposit channel restarts with them (it is written
    // and consumed inside this block); the reaction channel is
    // NOT cleared here — it holds the previous step's boundary
    // deposits for this step's composite and is cleared right
    // after the composite consumes it.
    enc.clearBuffer(grid.transferI);
    enc.clearBuffer(grid.presA);
    enc.clearBuffer(grid.presB);
    enc.clearBuffer(grid.demTransferI);

    // 1. P2G splat (fixed-point scatter, see FLIP3D_SPLAT_WGSL).
    // GPUTIMER-01: the FLIP section's begin write rides this
    // first pass of the block; its end write rides the last one
    // (the gradient subtraction below). Middle passes carry no
    // timestamp writes.
    gridPass(P.splat, 0, [posIn, velIn, grid.transferI, state.demKindBuf], Math.ceil(N / 64), tsBeginDesc('flip'));

    // 1b. WC-KI1 wiring: the DEM deposit (FLIP-block-owned, see
    // FLIP3D_DEPOSIT_WGSL) — DEM-owned particles' momentum
    // into the dedicated channel, only while the pair's grid
    // side stands.
    if (demFlipGridSide) {
      gridPass(P.deposit, 0, [posIn, velIn, grid.demTransferI, state.demKindBuf], Math.ceil(N / 64));
    }

    // 2. Composite into the free velocity buffer.
    const velCur = grid.velPingIsA ? grid.velA : grid.velB;
    const velFree = grid.velPingIsA ? grid.velB : grid.velA;
    gridPass(P.composite, 1, [grid.transferI, velFree, grid.demTransferI, grid.reactionI], texelGroups);
    // The reaction channel's contents are consumed by the
    // composite above; clear them for this step's boundary
    // application (in the DEM group below) to accumulate into.
    if (grid.reactionDirty) {
      enc.clearBuffer(grid.reactionI);
      grid.reactionDirty = false;
    }
    let velLive: GPUBuffer = velFree;
    let velSpare: GPUBuffer = velCur;

    // 3. Phi build into the free phi buffer, advect into the
    // other, which becomes the step's phi.
    const phiFree = grid.phiPingIsA ? grid.phiB : grid.phiA;
    const phiOther = grid.phiPingIsA ? grid.phiA : grid.phiB;
    gridPass(P.phi, 2, [grid.transferI, phiFree], texelGroups);
    gridPass(P.phiAdvect, 3, [phiFree, velLive, grid.transferI, phiOther], texelGroups);
    grid.phiPingIsA = phiOther === grid.phiA;
    const phiBuf = phiOther;

    // 4. Viscosity (fixed 4 Jacobi iterations — an even count,
    // so the result lands back in the live buffer).
    if (f3!.viscosity > 0) {
      // The star term is the fixed pre-viscosity velocity; it
      // rides in its own buffer so no dispatch binds one buffer
      // as both read and read_write (see Flip3dGridState.star).
      enc.copyBufferToBuffer(velLive, 0, grid.star, 0, grid.texels * 16);
      let iter: GPUBuffer = velLive;
      let write: GPUBuffer = grid.scratch;
      for (let i = 0; i < FLIP3D_VISCOSITY_ITERATIONS; i++) {
        gridPass(P.viscosity, 4, [grid.star, iter, phiBuf, write], texelGroups);
        const swap = iter; iter = write; write = swap;
      }
      velLive = iter;
      velSpare = velLive === grid.scratch ? velSpare : grid.scratch;
    }

    // 5. Surface tension (CSF): curvature baked from phi, then
    // the force applied into the scratch, which becomes live.
    if (f3!.surfaceTension > 0) {
      gridPass(P.curvature, 6, [phiBuf, grid.curv], texelGroups);
      gridPass(P.tension, 5, [velLive, phiBuf, grid.curv, grid.scratch], texelGroups);
      velSpare = velLive;
      velLive = grid.scratch;
    }

    // 6. Vorticity confinement (the DL keys, 3D form).
    const vorticityActive = Boolean(f3!.vorticityEnabled && f3!.vorticityEpsilon > 0);
    if (vorticityActive) {
      gridPass(P.curl, 6, [velLive, grid.curv], texelGroups);
      const written = grid.scratch === velLive ? velSpare : grid.scratch;
      gridPass(P.vorticity, 7, [velLive, grid.curv, written], texelGroups);
      velSpare = velLive;
      velLive = written;
    }

    // The pre-projection velocity (the coupling's FLIP base).
    const baseVelBuf = velLive;

    // 7. Pressure projection: Jacobi ping-pong from the cleared
    // pair, divergence recomputed from the fixed live velocity.
    const iterations = Math.max(0, Math.min(32, Math.round(f3!.pressureIterations)));
    let presIn: GPUBuffer = grid.presA;
    let presOut: GPUBuffer = grid.presB;
    for (let i = 0; i < iterations; i++) {
      gridPass(P.jacobi, 6, [velLive, presIn, phiBuf, presOut], texelGroups);
      const swap = presIn; presIn = presOut; presOut = swap;
    }

    // 8. Gradient subtraction into a velocity buffer that is
    // not the live one.
    const projected: GPUBuffer = velLive === grid.velA ? grid.velB : grid.velA;
    gridPass(P.subtract, 6, [velLive, presIn, phiBuf, projected], texelGroups, tsEndDesc('flip'));
    grid.velPingIsA = projected === grid.velA;
    grid.framesStepped += 1;
    noteFlip3dGridStepped('webgpu', grid.resolution, grid.framesStepped);
    setFlip3dRuntimeStatus({
      active: true,
      resolution: grid.resolution,
      passesPerStep: flip3dPassCount({
        pressureIterations: iterations,
        viscosity: f3!.viscosity,
        surfaceTension: f3!.surfaceTension,
        vorticity: vorticityActive,
      }),
      framesStepped: grid.framesStepped,
      ...flip3dDecisionStatusFields('webgpu'),
    });
    f3PendingCouple = { projected, base: baseVelBuf };
  }

  // Live rule evaluation (Grammar 2.0 stage 1, WGSL slice):
  // the WGSL REP, ahead of the velocity pass so its freshly
  // published aggregate is what the velocity / position
  // passes consume this step — the WebGL wiring evaluates
  // its REP before the sim passes too. It reads the
  // frame-start sim buffers (the previous step's outputs,
  // pingIsA selects them) and the mirrored attribute bake,
  // exactly the state the WebGL REP reads. Evaluation runs
  // on the interval cadence only (steps % interval === 0,
  // counted from the REP's build, as the WebGL wiring counts
  // frames since build); between evaluations the published
  // texture keeps the previous aggregate. While no live
  // rules stand, this block dispatches nothing and the live
  // flags are 0.
  const liveEval = f?.liveRuleEval ?? null;
  if (!liveEval && state.liveRep) {
    destroyLiveRepState(state.liveRep);
    state.liveRep = null;
  }
  if (liveEval) {
    const rep = ensureLiveRepState(state, liveEval);
    const interval = Math.max(1, Math.floor(liveEval.interval) || 1);
    if (rep.steps % interval === 0) {
      const ru = rep.uData;
      new Uint32Array(ru.buffer)[0] = state.texSize;
      ru[1] = time;
      ru[2] = Math.max(f?.ageMax ?? 0, 0.001);
      ru[3] = Math.max(bounceRadius, 0.001);
      ru[4] = f?.sdfEnabled ? 1 : 0;
      new Int32Array(ru.buffer)[5] = f?.sdfShape ?? 0;
      ru[6] = f?.sdfX ?? 0;
      ru[7] = f?.sdfY ?? 0;
      ru[8] = f?.sdfZ ?? 0;
      ru[9] = f?.sdfSize ?? 0;
      ru[10] = 0;
      ru[11] = 0;
      device.queue.writeBuffer(rep.uBuf, 0, ru);
      const prev = rep.pingIsA ? rep.stateA : rep.stateB;
      const next = rep.pingIsA ? rep.stateB : rep.stateA;
      const repBind = device.createBindGroup({
        layout: rep.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: rep.uBuf } },
          { binding: 1, resource: { buffer: posIn } },
          { binding: 2, resource: { buffer: velIn } },
          { binding: 3, resource: state.attrTexture.createView() },
          { binding: 4, resource: { buffer: prev } },
          { binding: 5, resource: { buffer: next } },
          ...(rep.pulse ? [{ binding: 6, resource: { buffer: rep.pulse.kind } }] : []),
        ],
      });
      const repPass = enc.beginComputePass(tsSectionDesc('replica'));
      repPass.setPipeline(rep.pipeline);
      repPass.setBindGroup(0, repBind);
      repPass.dispatchWorkgroups(Math.ceil(N / 64));
      repPass.end();
      // Publish: the passes sample a texture, not the
      // storage buffer (the velocity stage's storage budget
      // is full) — the FLIP couple pair's copyBufferToTexture
      // precedent.
      enc.copyBufferToTexture(
        { buffer: next, bytesPerRow: state.texSize * 16, rowsPerImage: state.texSize },
        { texture: rep.tex },
        [state.texSize, state.texSize, 1],
      );
      // Velocity effects (VEL-EFFECTS-WGSL): evaluated on
      // the same cadence, immediately after the REP,
      // reading the REP's new output (next) as its state /
      // pin carry-in source — the WebGL wiring's placement
      // (the fx pass runs on the REP's evaluation frames,
      // right after it). Between evaluations the published
      // carrier keeps the previous aggregate.
      const fxEval = f?.liveRuleFxEval ?? null;
      if (fxEval) {
        const fx = ensureLiveFxState(state, fxEval);
        const fu = fx.uData;
        new Uint32Array(fu.buffer)[0] = state.texSize;
        fu[1] = time;
        fu[2] = Math.max(f?.ageMax ?? 0, 0.001);
        fu[3] = Math.max(bounceRadius, 0.001);
        fu[4] = f?.sdfEnabled ? 1 : 0;
        new Int32Array(fu.buffer)[5] = f?.sdfShape ?? 0;
        fu[6] = f?.sdfX ?? 0;
        fu[7] = f?.sdfY ?? 0;
        fu[8] = f?.sdfZ ?? 0;
        fu[9] = f?.sdfSize ?? 0;
        fu[10] = 0;
        fu[11] = 0;
        device.queue.writeBuffer(fx.uBuf, 0, fu);
        const fxBind = device.createBindGroup({
          layout: fx.pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: fx.uBuf } },
            { binding: 1, resource: { buffer: posIn } },
            { binding: 2, resource: { buffer: velIn } },
            { binding: 3, resource: state.attrTexture.createView() },
            { binding: 4, resource: { buffer: next } },
            { binding: 5, resource: { buffer: fx.outBuf } },
            ...(rep.pulse && fxEval.wgsl.includes('respawnKind')
              ? [{ binding: 6, resource: { buffer: rep.pulse.kind } }] : []),
          ],
        });
        const fxPass = enc.beginComputePass(tsSectionDesc('fx'));
        fxPass.setPipeline(fx.pipeline);
        fxPass.setBindGroup(0, fxBind);
        fxPass.dispatchWorkgroups(Math.ceil(N / 64));
        fxPass.end();
        enc.copyBufferToTexture(
          { buffer: fx.outBuf, bytesPerRow: state.texSize * 16, rowsPerImage: state.texSize * 3 },
          { texture: fx.tex },
          [state.texSize, state.texSize * 3, 1],
        );
        // Pose bridge: stage the carrier for the CPU
        // readback that feeds the draw. Evaluation frames
        // only (the carrier's own cadence), and only
        // while no earlier carrier map is in flight —
        // the position readback's contention discipline;
        // a skipped stage simply keeps the previous
        // evaluation on the bridge until the next one.
        fx.evalCount++;
        if (!fx.readbackPending && fx.stagingBuf.mapState === 'unmapped') {
          enc.copyBufferToBuffer(fx.outBuf, 0, fx.stagingBuf, 0, N * 3 * 16);
          fx.stagedEval = fx.evalCount;
        }
      }
      if (rep.pulse) enc.clearBuffer(rep.pulse.kind);
      rep.pingIsA = !rep.pingIsA;
    }
    rep.steps++;
  }

  // Adaptive SPH stage 1 (foundation Ki-10 remainder):
  // with SPH on and the adaptive key on, build the SPH
  // grid over the positions the velocity pass is about to
  // read, so the pass's grid variant can scan true
  // neighbours. With the key off (or SPH off) nothing is
  // ensured, built, or dispatched and the velocity pass
  // below is the stock one, bit-identical. The stats copy
  // is queued only while no earlier readback is pending
  // (the DEM stats rule) and consumed after the submit.
  let sphGrid: WebgpuSphGridState | null = null;
  let sphStatsCopyQueued = false;
  let sphJudgeCountersCopyQueued = false;
  let sphAutoDecision: SphGridAutoDecision | null = null;
  // Bypass reset drive (FIX-C6-BYPASS-RESET-WIRING, #230):
  // the pure module's bypass branch — the reset that
  // clears a latched scene judgement and a promoted phase
  // when the manual key is on or the automatic key is off
  // — was unreachable from the wiring while
  // decideSphGridAuto was called only inside the automatic
  // route below, with the flags fixed to manualOn: false /
  // autoOn: true. Drive it here, ahead of the step gate,
  // on every frame the gate will not take the automatic
  // route (SPH off, the manual key on, or the automatic
  // key off), with the keys resolved exactly as the gate
  // resolves them, so the call lands on the module's
  // bypass branch and the reset actually runs. The
  // decision the module returns on this path is
  // deliberately not taken: the manual route's supply
  // stays resolved by the gate exactly as before, and the
  // step accounting (noteSphGridAutoStep) stays on the
  // automatic route only. A frame the gate sends down the
  // automatic route skips the drive entirely, and a
  // configuration that never engaged the automatic route
  // has no state to drive, so nothing is called and the
  // frame is unchanged.
  const sphAutoBypassState = state.sphGridAuto;
  if (
    sphAutoBypassState
    && !(f && f.sphEnabled && !f.sphAdaptiveEnabled && f.sphAdaptiveAutoEnabled)
  ) {
    decideSphGridAuto(sphAutoBypassState, {
      manualOn: Boolean(f && f.sphAdaptiveEnabled),
      autoOn: Boolean(f && f.sphEnabled && f.sphAdaptiveAutoEnabled),
      planKey: sphAutoBypassState.planKey ?? '',
      gridPlanKey: null,
      lastDrops: null,
      readbacks: 0,
    });
  }
  if (f && f.sphEnabled && f.sphAdaptiveEnabled) {
    sphGrid = ensureWebGPUSphGrid(state, f.sphRadius, bounceRadius);
    if (sphGrid) {
      // Candidate 30 part 2 (cross-step grid reuse, the
      // design-A twin in lib/webgpuSphGridReuse): while
      // the theoretical displacement bound stays under
      // half the plan's skin and no position writer
      // outside the bound stands, the previous step's
      // grid may stand, and the build — and the judge,
      // which by design reads the grid built this step —
      // is skipped. Every other step, and every step
      // while the bound cannot be proven (on this route
      // the common case; see the module header), builds
      // exactly as stock.
      const sphReuseState = getSphGridReuseState(state);
      const sphDecision = decideSphGridReuse(sphReuseState, {
        planKey: sphGrid.planKey,
        gridToken: sphGrid,
        dt: delta,
        maxSpeed: 0,
        posSpeed: speed,
        cellSize: sphGrid.plan.cellSize,
        sphRadius: f.sphRadius,
        blocked: Boolean(
          f.ageEnabled || f.particleRuleKillEnabled || f.liveRuleKillEnabled || f.liveRuleTrueKillEnabled
          || f.sdfEnabled || f.verletEnabled || f.ruleVelFxEnabled
          || (f.mouseEnabled && f.mouseMode === 3)
          // A build that dropped registrations (cell
          // overflow) already serves an incomplete pair
          // set; reuse would extend that window, so an
          // overflowed last build blocks reuse until a
          // clean build stands (the premise check's
          // stats-counter monitoring condition).
          || sphGrid.statsCache.overflowDrops > 0,
        ),
      });
      if (sphDecision === 'reuse') {
        noteSphGridReused(sphReuseState, delta);
      } else {
        sphStatsCopyQueued = !sphGrid.statsPending;
        encodeSphGridBuild(sphGrid, enc, posIn, sphStatsCopyQueued);
        noteSphGridBuilt(sphReuseState, sphGrid.planKey, sphGrid);
        // Adaptive SPH stage 2 (lib/webgpuSphState.ts):
        // the split / merge judge runs over the grid just
        // built and the positions it was built from, so
        // its classification reads the same neighbour
        // supply as the velocity pass below. The judge is
        // classification only — nothing consumes its
        // candidates until stage 3, and its counters are
        // published through the diag surface
        // (getWebGPUSphJudgeStats). The state init is
        // encoded once, on the first adaptive frame,
        // before the first judge. If the state cannot be
        // created the step simply runs without the judge;
        // the force path is unaffected either way.
        const sphState = ensureWebGPUSphState(state, f.sphRadius);
        if (sphState) {
          if (!sphState.initialized) encodeSphStateInit(sphState, enc);
          sphJudgeCountersCopyQueued = !sphState.countersPending;
          encodeSphJudge(sphState, enc, sphGrid, posIn, sphJudgeCountersCopyQueued);
        }
      }
    }
  } else if (f && f.sphEnabled && f.sphAdaptiveAutoEnabled) {
    // Adaptive SPH automatic engagement (C-group C6,
    // lib/webgpuSphGridAuto.ts): with the manual key off
    // and the automatic key on, the premise monitor
    // decides whether this step builds the grid and
    // whether the velocity pass below may use the grid
    // supply. The supply engages only after a consumed
    // stats readback confirms zero overflow drops for
    // the scene; a drop observation latches the scene
    // back to the stock supply and stops the probe
    // builds. The judge follows the build, as in the
    // manual block above. With both keys off this branch
    // never runs and the step is the stock one,
    // bit-identical.
    if (!state.sphGridAuto) state.sphGridAuto = createSphGridAutoState();
    const autoParticleCount = state.texSize * state.texSize;
    const autoPlanKey = sphGridPlanKey(
      resolveSphGrid(f.sphRadius, bounceRadius, autoParticleCount),
      autoParticleCount,
    );
    const autoGrid = state.sphGrid;
    sphAutoDecision = decideSphGridAuto(state.sphGridAuto, {
      manualOn: false,
      autoOn: true,
      planKey: autoPlanKey,
      gridPlanKey: autoGrid ? autoGrid.planKey : null,
      lastDrops: autoGrid && autoGrid.statsCache.readbacks > 0
        ? autoGrid.statsCache.overflowDrops
        : null,
      readbacks: autoGrid ? autoGrid.statsCache.readbacks : 0,
    });
    if (sphAutoDecision.build) {
      sphGrid = ensureWebGPUSphGrid(state, f.sphRadius, bounceRadius);
      if (sphGrid) {
        sphStatsCopyQueued = !sphGrid.statsPending;
        encodeSphGridBuild(sphGrid, enc, posIn, sphStatsCopyQueued);
        const sphState = ensureWebGPUSphState(state, f.sphRadius);
        if (sphState) {
          if (!sphState.initialized) encodeSphStateInit(sphState, enc);
          sphJudgeCountersCopyQueued = !sphState.countersPending;
          encodeSphJudge(sphState, enc, sphGrid, posIn, sphJudgeCountersCopyQueued);
        }
      }
    }
  } else {
    // The adaptive path stood down this step: positions
    // keep moving without the grid being consumed, so a
    // standing grid must not survive into a later step
    // (the design-A wiring's !sortWanted discipline).
    invalidateSphGridReuseFor(state);
  }

  // Velocity pass
  const velEntries: GPUBindGroupEntry[] = [
    { binding: 0, resource: { buffer: velUBuf } },
    { binding: 1, resource: { buffer: posIn } },
    { binding: 2, resource: { buffer: velIn } },
    { binding: 3, resource: { buffer: velOut } },
    { binding: 4, resource: { buffer: morphBuf } },
    { binding: 5, resource: { buffer: morphNormalBuf } },
    { binding: 6, resource: { buffer: initPosBuf } },
    { binding: 7, resource: { buffer: particleLifeBuf } },
    { binding: 8, resource: { buffer: fluidReadBuf } },
    { binding: 9, resource: { buffer: state.fluidUBuf } },
    { binding: 10, resource: (f3Grid ? f3Grid.coupleVelTex : state.flipDummyTex).createView() },
    { binding: 11, resource: (f3Grid ? f3Grid.coupleBaseTex : state.flipDummyTex).createView() },
    { binding: 12, resource: { buffer: state.flipVelUBuf } },
    { binding: 13, resource: state.attrTexture.createView() },
    { binding: 14, resource: (state.liveRep?.tex ?? state.liveDummyTex).createView() },
    { binding: 18, resource: (state.liveFx?.tex ?? state.liveDummyTex).createView() },
    { binding: 19, resource: state.demKindTex.createView() },
    { binding: 20, resource: (state.stick ? state.stick.current : state.flipDummyTex).createView() },
  ];
  let activeVelPipeline = velPipeline;
  let sphGridSupplied = false;
  if (sphGrid && (sphAutoDecision === null || sphAutoDecision.gridSupply)) {
    const variant = ensureWebGPUSphVelPipeline(state);
    if (variant) {
      activeVelPipeline = variant;
      sphGridSupplied = true;
      velEntries.push(
        { binding: 15, resource: { buffer: sphGrid.cellCountBuf } },
        { binding: 16, resource: { buffer: sphGrid.cellSlotsBuf } },
        { binding: 17, resource: { buffer: sphGrid.paramsBuf } },
      );
    }
  }
  if (sphAutoDecision && state.sphGridAuto) {
    noteSphGridAutoStep(
      state.sphGridAuto,
      sphAutoDecision.build && sphGrid !== null,
      sphGridSupplied,
    );
  }
  const velBG = device.createBindGroup({
    layout: activeVelPipeline.getBindGroupLayout(0),
    entries: velEntries,
  });
  const velPass = enc.beginComputePass(tsSectionDesc('velocity'));
  velPass.setPipeline(activeVelPipeline);
  velPass.setBindGroup(0, velBG);
  velPass.dispatchWorkgroups(Math.ceil(N / 64));
  velPass.end();

  // Verlet: snapshot the frame-start positions (the state the
  // WebGL blit pass prepares from posIn before the step).
  if (f && f.verletEnabled) {
    enc.copyBufferToBuffer(posIn, 0, prevPosBuf, 0, N * 16);
  }

  // Foundation Ki-10 consumption (wave C, see
  // lib/webgpuSleepingConsumer.ts): while a consumer has
  // enabled it (enableWebGPUSleepingConsumption), the
  // Sleeping state machine steps on this frame's
  // velocity-pass output and its apply pass zeroes
  // sleeper velocities in velOut, so every downstream
  // reader (the position pass, the DEM group, the
  // readback copies) sees sleepers as present but
  // motionless — their positions still feed the density
  // / neighbour terms on the next step, and with zero
  // velocity the position pass does not move them (the
  // integration skip). The Ki-2 alive flags are then
  // rebuilt from the sleep state (awake = sleeping flag
  // 0) and compacted, and the read-only attribute-slot
  // copy is republished. Inputs the product does not
  // have (external acceleration, a CSR neighbour list,
  // impulse batches, boundary versions) are not passed —
  // the state machine omits those phases, exactly as
  // the CPU core omits them. The block is skipped on a
  // zero-delta step (the state machine requires dt > 0).
  // While the gate is off nothing here dispatches and
  // default behaviour is unchanged.
  if (state.sleepingConsumption && state.sleeping && state.sleepingConsumer && delta > 0) {
    // C-group C7 key-ification (plan A): the calm threshold is
    // key-driven. The resolved key value is applied to the
    // state's stored config at this single encode site, so
    // the params write in encodeSleepingStep carries it.
    // Absent (or not a finite non-negative number) the stored
    // config stands — its sleepSpeed is the module default
    // 2.5, the key's default — so default behaviour is
    // bit-identical.
    if (f && typeof f.particleSleepSpeed === 'number'
      && Number.isFinite(f.particleSleepSpeed) && f.particleSleepSpeed >= 0) {
      state.sleeping.config.sleepSpeed = f.particleSleepSpeed;
    }
    encodeSleepingStep(device, state.sleeping, enc, {
      dt: delta, velocities: velOut, velOut,
    });
    if (state.freeList) {
      encodeSleepingAliveRebuild(state.sleepingConsumer, state.freeList, enc);
    }
    encodeSleepingAttrPublish(state.sleepingConsumer, enc);
  }

  // DFSPH liquid (#479, U4-4 stage 1): after the velocity
  // pass (and the gated consumption that rewrites its
  // output) and before the position pass — the WebGL
  // runner's order. The engagement judgment is D-6's
  // shared liquidWgpuSolveStands, the same function the
  // pass layer's position-gain site reads, so the two
  // cannot drift. While the solve does not stand, an
  // existing liquid state is destroyed (the product's
  // disable-destroys-the-pass discipline); while it
  // stands, the state is ensured lazily and the step is
  // encoded into this step's encoder, correcting velOut
  // in place for the position pass to integrate.
  let liquidMeasureCopyQueued = false;
  const liquidStands = liquidWgpuSolveStands(
    liquid,
    state.device.limits.maxStorageBuffersPerShaderStage,
  );
  if (!liquidStands && state.liquid) {
    destroyWebGPULiquidState(state.liquid);
    state.liquid = null;
  }
  if (liquidStands && liquid && delta > 0) {
    const liquidState = ensureWebGPULiquidState(state, liquid);
    if (liquidState) {
      liquidMeasureCopyQueued = encodeWebGPULiquidStep(liquidState, enc, {
        posIn,
        vel: velOut,
        params: liquid,
        measure: state.liquidMeasureArmed,
      });
    }
  }

  // The standard position pass, factored into a closure
  // because the WC-KI1 wiring runs it at two possible points:
  // while the pair's grid side stands it runs HERE, before
  // the DEM group — liquid particles keep its results, and
  // the DEM lifecycle then overwrites the DEM-owned
  // particles' posOut from the frame-start state (its seeding
  // is unconditional), so DEM ownership is unaffected.
  // Otherwise it runs at its legacy point below, after the
  // DEM / MPM groups, exactly as before.
  // SDF stick (U1-7): the position pass binds the stick
  // state texture the stick step below produces (the dummy
  // while no state stands — bit 3 of the flag word is then
  // 0 and it is never loaded).
  let stickPosTex: GPUTexture = state.flipDummyTex;
  const pulse = state.liveRep?.pulse;
  if (pulse) {
    const pack = enc.beginComputePass();
    pack.setPipeline(pulse.pack);
    pack.setBindGroup(0, device.createBindGroup({
      layout: pulse.pack.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: state.demKindBuf } },
        { binding: 1, resource: { buffer: pulse.kind } },
      ],
    }));
    pack.dispatchWorkgroups(Math.ceil(N / 64));
    pack.end();
  }
  let posPassRan = false;
  const runPositionPass = () => {
    const posBG = device.createBindGroup({
      layout: (pulse?.position ?? posPipeline).getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: posUBuf } },
        { binding: 1, resource: { buffer: posIn } },
        { binding: 2, resource: { buffer: velOut } },
        { binding: 3, resource: { buffer: posOut } },
        { binding: 4, resource: { buffer: prevPosBuf } },
        { binding: 5, resource: state.attrTexture.createView() },
        { binding: 6, resource: (state.liveRep?.tex ?? state.liveDummyTex).createView() },
        { binding: 7, resource: stickPosTex.createView() },
        ...(pulse ? [{ binding: 8, resource: { buffer: pulse.kind } }] : []),
      ],
    });
    const posPass = enc.beginComputePass(tsSectionDesc('position'));
    posPass.setPipeline(pulse?.position ?? posPipeline);
    posPass.setBindGroup(0, posBG);
    posPass.dispatchWorkgroups(Math.ceil(N / 64));
    posPass.end();
    posPassRan = true;
  };
  // SDF stick (U1-7): the stick state step — after the
  // velocity pass (it reads the frame-start positions and
  // the fresh velOut) and before the position pass (which
  // pins from the state this step writes), the WGSL half of
  // the twin in lib/gpgpuStick.ts. While the twin is down
  // nothing dispatches and both kernel gates stay off.
  if (stickOn) {
    const stick = ensureWebGPUStickState(state);
    if (stick) {
      const su = stick.uData;
      const suI = stick.uDataI;
      su[0] = delta;
      su[1] = f && typeof f.stickHoldSeconds === 'number' ? f.stickHoldSeconds : 2.0;
      su[2] = f && typeof f.stickCaptureDistance === 'number' ? f.stickCaptureDistance : 0.5;
      su[3] = stick.fresh ? 1 : 0;
      su[4] = f && f.sdfEnabled ? 1 : 0;
      suI[5] = f ? f.sdfShape : 0;
      su[6] = f ? f.sdfX : 0;
      su[7] = f ? f.sdfY : 0;
      su[8] = f ? f.sdfZ : 0;
      su[9] = f ? f.sdfSize : 0;
      suI[10] = texSize;
      device.queue.writeBuffer(stick.uBuf, 0, su);
      const stickInTex = stick.current;
      const stickOutTex = stick.current === stick.texA ? stick.texB : stick.texA;
      const stickBG = device.createBindGroup({
        layout: stick.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: stick.uBuf } },
          { binding: 1, resource: { buffer: posIn } },
          { binding: 2, resource: { buffer: velOut } },
          { binding: 3, resource: stickInTex.createView() },
          { binding: 4, resource: stickOutTex.createView() },
        ],
      });
      // No timestamp section of its own: the sections
      // are a fixed set of eight with fixed slots
      // (lib/gpuTimestampDiag.ts).
      const stickPassEnc = enc.beginComputePass();
      stickPassEnc.setPipeline(stick.pipeline);
      stickPassEnc.setBindGroup(0, stickBG);
      stickPassEnc.dispatchWorkgroups(Math.ceil(N / 64));
      stickPassEnc.end();
      stick.current = stickOutTex;
      stick.fresh = false;
      stickPosTex = stickOutTex;
    }
  }

  if (demFlipGridSide) runPositionPass();

  // Grains DEM (stage 2-1): while the DEM plan is active and
  // the device granted enough storage buffers, the DEM pass
  // group REPLACES the standard position pass (the velocity
  // pass above already ran; DEM owns the position/velocity
  // update from here). Any failure to engage — no plan, low
  // device limit, state creation failure, or an accumulator
  // that yields zero substeps this frame — falls through to
  // the standard position pass, so a DEM config can never end
  // up with an unwritten posOut.
  const demWanted = Boolean(dem && dem.active);
  if (!demWanted && state.dem) state.dem.wasActive = false;
  let demRan = false;
  let demStatsCopyQueued = false;
  if (demWanted && state.device.limits.maxStorageBuffersPerShaderStage >= DEM_REQUIRED_STORAGE_BUFFERS) {
    const ds = ensureGrainsDemState(state, dem!);
    if (ds) {
      // The readback reconstructs from the state's table copy;
      // refresh it from the live params (the signature already
      // guarantees the sub-sphere count matches the buffers).
      ds.subTable = dem!.subTable;
      // Preset-switch rule (design section 7): a config load
      // since the last stepped frame re-initialises the DEM
      // history, even when the load did not reseed particles.
      if (dem!.configEpoch !== undefined && dem!.configEpoch !== ds.configEpoch) {
        ds.configEpoch = dem!.configEpoch;
        ds.needsInit = true;
      }
      const cap = dem!.autoQuality
        ? Math.min(dem!.maxSubsteps, ds.qualityMaxSubsteps)
        : dem!.maxSubsteps;
      const acc = grainsDemAccumulate(ds.accumulator, delta, cap);
      ds.accumulator = acc.accumulator;
      if (acc.substeps > 0) {
        const u = ds.uData;
        const u32 = new Uint32Array(u.buffer);
        const uI = new Int32Array(u.buffer);
        const clearHistory = ds.needsInit || !ds.wasActive;
        u32[0] = texSize; u32[1] = N; u32[2] = dem!.historySlots; u32[3] = GRAINS_DEM_CELL_CAPACITY;
        u32[4] = dem!.gridDim; u32[5] = dem!.gridDim; u32[6] = dem!.gridDim;
        // Ki-10 DEM sleep mask: gated on exactly the
        // consumption block's condition above, so while the
        // gate is off the flag stays 0, dSleep is never
        // read, and DEM behaviour is unchanged.
        const demSleepMask = Boolean(
          state.sleepingConsumption && state.sleeping && state.sleepingConsumer && delta > 0,
        );
        u32[7] = (clearHistory ? 1 : 0) | (demSleepMask ? 2 : 0);
        // WC-KI1 kind mask: engages exactly while the pair's
        // grid side stands (the step's demFlipGridSide); while
        // 0, dKind is bound but never read and the DEM group
        // owns the whole pool as before.
        if (demFlipGridSide) u32[7] |= 4;
        u[8] = GRAINS_DEM_DT; u[9] = dem!.kn; u[10] = dem!.kt;
        u[11] = dem!.cn; u[12] = dem!.cn * Math.SQRT2; u[13] = dem!.ct; u[14] = dem!.ct * Math.SQRT2;
        u[15] = dem!.muS; u[16] = dem!.muFloor; u[17] = dem!.rollingFriction;
        u[18] = dem!.radius; u[19] = dem!.mass; u[20] = dem!.inertia;
        u[21] = dem!.localDamping; u[22] = dem!.cellSize;
        const gridSpan = dem!.gridDim * dem!.cellSize;
        u[23] = -gridSpan / 2; u[24] = -gridSpan / 2; u[25] = -gridSpan / 2;
        u[26] = delta; u[27] = speed; u[28] = bounceRadius; u[29] = time;
        u[30] = dem!.floorEnabled ? 1 : 0; u[31] = dem!.floorY;
        u[32] = dem!.sdfEnabled ? 1 : 0; uI[33] = dem!.sdfShape;
        u[34] = dem!.sdfX; u[35] = dem!.sdfY; u[36] = dem!.sdfZ; u[37] = dem!.sdfSize;
        u[38] = dem!.mouseEnabled ? 1 : 0; uI[39] = dem!.mouseMode;
        u[40] = dem!.mousePos.x; u[41] = dem!.mousePos.y; u[42] = dem!.mousePos.z;
        u[43] = dem!.mouseRadius; u[44] = dem!.mousePaintRate;
        u[45] = dem!.ageEnabled ? 1 : 0; u[46] = dem!.ageMax;
        u[47] = dem!.ageReplicaCount; u[48] = dem!.ageReplicaStep; u[49] = dem!.replicaAgeBase;
        u[50] = dem!.emitLightEnabled ? 1 : 0;
        u[51] = dem!.emitLightPos.x; u[52] = dem!.emitLightPos.y; u[53] = dem!.emitLightPos.z;
        u[54] = dem!.radius * 2;
        u[55] = dem!.clumpOffset; u[56] = dem!.inertiaPar; u[57] = dem!.inertiaPerp;
        u[58] = dem!.circumRadius; u[59] = dem!.subCount;
        // Sub-sphere table (model 7): eight vec4f slots from
        // u[60] (xyz = local centre, w = radius). Entries past
        // the active count are zeroed every frame — they are
        // never indexed (every shader loop is bounded by
        // subCount), the zeros just keep stale shapes out.
        for (let a = 0; a < 8; a++) {
          const s = dem!.subTable[a];
          u[60 + a * 4] = s ? s.x : 0;
          u[61 + a * 4] = s ? s.y : 0;
          u[62 + a * 4] = s ? s.z : 0;
          u[63 + a * 4] = s ? s.r : 0;
        }
        u[92] = dem!.inertiaZ;
        device.queue.writeBuffer(ds.uBuf, 0, u);

        const P = ds.pipelines;
        const makeDemBindGroup = (pipeline: GPUComputePipeline, bufs: GPUBuffer[]) => device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: ds.uBuf } },
            ...bufs.map((buffer, i) => ({ binding: i + 1, resource: { buffer } })),
          ],
        });
        const dispatchDem = (pipeline: GPUComputePipeline, bg: GPUBindGroup, groups: number, tsDesc?: GPUComputePassDescriptor) => {
          const pass = enc.beginComputePass(tsDesc);
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bg);
          pass.dispatchWorkgroups(groups);
          pass.end();
        };
        const particleGroups256 = Math.ceil(N / 256);
        // Ki-10 DEM sleep mask: the lifecycle / integrate
        // bind groups always carry a dSleep buffer — the
        // sleep state's when one exists, the DEM state's
        // zero dummy otherwise (never read while the mask
        // flag is 0; its zeros also read as awake).
        const sleepBuf = state.sleeping ? state.sleeping.sleepStateBuf : ds.sleepDummyBuf;
        if (!ds.prevSeeded) {
          enc.copyBufferToBuffer(posIn, 0, ds.prevPosBuf, 0, N * 16);
          ds.prevSeeded = true;
        }
        // GPUTIMER-01: the DEM section's begin write rides the
        // lifecycle pass (the group's first pass); its end write
        // rides the finalize pass below (the group's last).
        if (pulse) {
          P.pulseLifecycle ??= getOrCreateComputePipeline(device, {
            code: lifecycleRespawnWgsl(), entryPoint: 'main',
            layout: { kind: 'explicit', bindGroupLayoutDescriptors: [{
              entries: [
                { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
                ...Array.from({ length: 10 }, (_, i) => storageEntry(i + 1, [1, 7, 9].includes(i + 1))),
              ],
            }] },
          });
          dispatchDem(P.pulseLifecycle, makeDemBindGroup(P.pulseLifecycle, [
            posIn, velOut, posOut, ds.angVelBuf, ds.histBuf, ds.boundaryHistBuf,
            ds.prevPosBuf, ds.quatBuf, sleepBuf, pulse.kind,
          ]), particleGroups256, tsBeginDesc('dem'));
        } else {
          dispatchDem(P.lifecycle, makeDemBindGroup(P.lifecycle, [posIn, velOut, posOut, ds.angVelBuf, ds.histBuf, ds.boundaryHistBuf, ds.prevPosBuf, ds.quatBuf, sleepBuf, state.demKindBuf]), particleGroups256, tsBeginDesc('dem'));
        }
        // WC-KI1 wiring: the boundary application — once per
        // frame step, after the lifecycle (the velocities it
        // leaves are in the physical form) and before the
        // substeps. Its uniform mirrors the velocity coupling
        // block's own values, read back from flipVelU (the
        // single source both consumers share), plus the DEM
        // plan's mass and the lifecycle's conversion factor.
        if (demFlipPairSide && f3Grid) {
          const bU = ds.boundaryUData;
          const bU32 = new Uint32Array(bU.buffer);
          bU32[0] = texSize; bU32[1] = N;
          bU[2] = flipVelU[5]; bU[3] = flipVelU[6]; bU[4] = flipVelU[7];
          bU[5] = flipVelU[4]; bU[6] = flipVelU[3]; bU[7] = flipVelU[1];
          bU[8] = flipVelU[2]; bU[9] = dem!.mass; bU[10] = speed * 60;
          bU[11] = FLIP3D_DEM_FIXED_SCALE;
          device.queue.writeBuffer(ds.boundaryUBuf, 0, bU);
          const bBG = device.createBindGroup({
            layout: ds.boundaryPipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: ds.boundaryUBuf } },
              { binding: 1, resource: { buffer: posOut } },
              { binding: 2, resource: { buffer: velOut } },
              { binding: 3, resource: { buffer: state.demKindBuf } },
              { binding: 4, resource: f3Grid.coupleVelTex.createView() },
              { binding: 5, resource: f3Grid.coupleBaseTex.createView() },
              { binding: 6, resource: { buffer: f3Grid.reactionI } },
            ],
          });
          const bPass = enc.beginComputePass();
          bPass.setPipeline(ds.boundaryPipeline);
          bPass.setBindGroup(0, bBG);
          bPass.dispatchWorkgroups(particleGroups256);
          bPass.end();
          f3Grid.reactionDirty = true;
        }
        const subTotal = N * dem!.subCount;
        // The three substep bind groups are created once and
        // reused across the whole loop (HOTSPOT-06, the same
        // optimisation GS-17 applied to MPM): the bound buffers
        // are the same objects for every substep, so per-substep
        // creation (3 x substeps per frame) was pure churn.
        const gridBG = makeDemBindGroup(P.grid, [posOut, ds.cellCountBuf, ds.cellSlotsBuf, ds.statsBuf, ds.quatBuf, state.demKindBuf]);
        const forceBG = makeDemBindGroup(P.force, [posOut, velOut, ds.angVelBuf, ds.histBuf, ds.boundaryHistBuf, ds.contribBuf, ds.cellCountBuf, ds.cellSlotsBuf, ds.statsBuf, ds.quatBuf]);
        const integrateBG = makeDemBindGroup(P.integrate, [posOut, velOut, ds.angVelBuf, ds.contribBuf, ds.quatBuf, sleepBuf, state.demKindBuf]);
        for (let s = 0; s < acc.substeps; s++) {
          enc.clearBuffer(ds.cellCountBuf);
          dispatchDem(P.grid, gridBG, Math.ceil(subTotal / 256));
          dispatchDem(P.force, forceBG, Math.ceil(subTotal / 128));
          dispatchDem(P.integrate, integrateBG, particleGroups256);
        }
        dispatchDem(P.finalize, makeDemBindGroup(P.finalize, [posOut, velOut, ds.angVelBuf, ds.histBuf, ds.boundaryHistBuf, state.demKindBuf]), particleGroups256, tsEndDesc('dem'));
        enc.copyBufferToBuffer(posOut, 0, ds.prevPosBuf, 0, N * 16);
        demRan = true;
        ds.framesStepped += 1;
        ds.substepsLastFrame = acc.substeps;
        if (clearHistory) ds.historyInits += 1;
        ds.needsInit = false;
        ds.wasActive = true;
        if (!ds.statsPending && ds.statsStagingBuf.mapState === 'unmapped') {
          enc.copyBufferToBuffer(ds.statsBuf, 0, ds.statsStagingBuf, 0, 16);
          demStatsCopyQueued = true;
        }
      }
    }
  }

  // MPM sand solver (GS-18 W2): while the MPM plan is active
  // and the device granted enough storage buffers, the MPM
  // pass group REPLACES the standard position pass — the same
  // replacement shape as DEM. The two replacement solvers
  // never own the same frame: DEM (the older certified path)
  // takes precedence, so the MPM group engages only when DEM
  // was not wanted at all. The velocity pass above already
  // ran, but the MPM group does not consume its output: it
  // seeds posOut / velOut from posIn / velIn and adds gravity
  // itself inside gridUpdate (stopping point 6, the judged
  // replacement form — other force keys are inert while MPM
  // is active). Any failure to engage falls through to the
  // standard position pass, so an MPM config can never end up
  // with an unwritten posOut.
  const mpmWanted = Boolean(mpm && mpm.active) && !demWanted;
  if (!mpmWanted && state.mpm) state.mpm.wasActive = false;
  let mpmRan = false;
  let mpmStatsCopyQueued = false;
  if (mpmWanted && state.device.limits.maxStorageBuffersPerShaderStage >= MPM_REQUIRED_STORAGE_BUFFERS) {
    const ms = ensureMpmState(state, mpm!);
    // U5-2 (#531): the foundation (snow) path engages only
    // when its pass group could be built. A refused
    // foundation leaves the whole MPM block disengaged (the
    // standard position pass runs, and the refusal is
    // published through the stats) rather than running the
    // snow plan on the sand path.
    const foundationOn = Boolean(ms && mpm!.foundation && ensureMpmFoundation(state, ms));
    if (ms) ms.planCapped = Boolean(mpm!.planCapped);
    if (ms && mpm!.substeps > 0 && mpm!.subDt > 0 && (!mpm!.foundation || foundationOn)) {
      if (mpm!.configEpoch !== undefined && mpm!.configEpoch !== ms.configEpoch) {
        ms.configEpoch = mpm!.configEpoch;
        ms.needsInit = true;
      }
      const u = ms.uData;
      const u32 = new Uint32Array(u.buffer);
      u32[0] = N; u32[1] = mpm!.gridDimX; u32[2] = mpm!.gridDimY; u32[3] = mpm!.gridDimZ;
      u[4] = mpm!.subDt; u[5] = mpm!.mu; u[6] = mpm!.bulkK; u[7] = mpm!.eta;
      u[8] = mpm!.etaPsi; u[9] = mpm!.tensileCutoff; u[10] = mpm!.hardening;
      u[11] = mpm!.particleMass; u[12] = mpm!.particleVolume;
      // The shared gravity key, applied exactly as the
      // velocity pass applies it (gravity x 9.8, downward).
      u[13] = -9.8 * gravity;
      u[14] = 1 / mpm!.dx; u[15] = mpm!.dx;
      u[16] = mpm!.domainMinX; u[17] = mpm!.domainMinY; u[18] = mpm!.domainMinZ;
      u[19] = mpm!.fixedScale;
      u32[20] = mpm!.floorNoslipLowest ? 1 : 0;
      // U5-2 (#531): on the foundation path the bulkK slot
      // carries lambda (the snow shaders read it as such);
      // the snow constants ride the uniform tail (zero, and
      // unread, on the sand path).
      if (foundationOn) u[6] = mpm!.lambda ?? mpm!.bulkK;
      u[21] = mpm!.thetaC ?? 0; u[22] = mpm!.thetaS ?? 0; u[23] = mpm!.xi ?? 0;
      device.queue.writeBuffer(ms.uBuf, 0, u);

      const P = ms.pipelines;
      const makeMpmBindGroup = (pipeline: GPUComputePipeline, bufs: GPUBuffer[]) => device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: ms.uBuf } },
          ...bufs.map((buffer, i) => ({ binding: i + 1, resource: { buffer } })),
        ],
      });
      const dispatchMpm = (pipeline: GPUComputePipeline, bg: GPUBindGroup, groups: number, tsDesc?: GPUComputePassDescriptor) => {
        const pass = enc.beginComputePass(tsDesc);
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(groups);
        pass.end();
      };
      const particleGroups64 = Math.ceil(N / 64);
      // Seed the owned buffers from the frame-start state
      // (the DEM lifecycle's seeding role).
      enc.copyBufferToBuffer(posIn, 0, posOut, 0, N * 16);
      enc.copyBufferToBuffer(velIn, 0, velOut, 0, N * 16);
      // GPUTIMER-01: the MPM section's begin write rides the
      // group's first pass — the init pass when it runs, the
      // first substep's p2g otherwise; its end write rides the
      // last substep's g2p.
      const mpmInitRuns = ms.needsInit || !ms.wasActive;
      const F = ms.foundation;
      let foundationInitRan = false;
      if (mpmInitRuns) {
        if (foundationOn && F) {
          // Foundation init: both generations to the initial
          // state and the reason record cleared (the writes
          // are queued before this frame's submit; word 4 is
          // the u32 max the record's atomicMin expects, word
          // 6 the generation, which restarts at 0 = primary).
          // The force snapshot of the seeded positions
          // follows after the bind-group setup below.
          const q = device.queue;
          q.writeBuffer(ms.statsBuf, 8, new Uint32Array([0, 0]));
          q.writeBuffer(ms.statsBuf, 16, new Uint32Array([4294967295, 0, 0, 0]));
          dispatchMpm(F.pipelines.initFoundation, makeMpmBindGroup(F.pipelines.initFoundation,
            [ms.stateFBuf, F.feBBuf, F.fpABuf, F.fpBBuf, ms.stateCBuf, F.cBBuf]), particleGroups64, tsBeginDesc('mpm'));
          F.committedIsPrimary = true;
          F.stopped = false;
          F.record = null;
          foundationInitRan = true;
        } else {
          dispatchMpm(P.init, makeMpmBindGroup(P.init, [ms.stateFBuf, ms.stateCBuf]), particleGroups64, tsBeginDesc('mpm'));
        }
        ms.needsInit = false;
      }
      const nodeCount = mpm!.gridDimX * mpm!.gridDimY * mpm!.gridDimZ;
      // The three substep bind groups are created once and
      // reused across the whole loop (GS-17): the bound
      // buffers are the same objects for every substep, so
      // per-substep creation (3 x substeps per frame) was
      // pure churn.
      const p2gBG = makeMpmBindGroup(P.p2g, [posOut, velOut, ms.stateFBuf, ms.stateCBuf, ms.gridMomMassBuf, ms.statsBuf, ms.sparseBuf]);
      const gridBG = makeMpmBindGroup(P.grid, [ms.gridMomMassBuf, ms.gridVelBuf, ms.sparseBuf]);
      const g2pBG = makeMpmBindGroup(P.g2p, [ms.gridVelBuf, ms.stateCBuf, posOut, velOut]);
      // The prep pass binds no uniform block (its layout starts
      // at the sparse buffer), so its bind group is built
      // directly instead of via makeMpmBindGroup.
      const prepBG = device.createBindGroup({
        layout: P.prepGrid.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: ms.sparseBuf } },
          { binding: 1, resource: { buffer: ms.sparseIndirectBuf } },
        ],
      });
      const dispatchMpmIndirect = (pipeline: GPUComputePipeline, bg: GPUBindGroup, indirectBuf: GPUBuffer, tsDesc?: GPUComputePassDescriptor) => {
        const pass = enc.beginComputePass(tsDesc);
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroupsIndirect(indirectBuf, 0);
        pass.end();
      };
      // HOTSPOT-03 epoch-wrap maintenance: after 2^31 substeps
      // the u32 epoch could alias a live stamp. Clear the stamp
      // region inside the encoder and restart the epoch at 1;
      // the queue write lands before this frame's submit. This
      // runs at most once per 2^31 substeps (days of continuous
      // MPM stepping), never in ordinary frames.
      if (ms.sparseEpochSubsteps > 2147483648) {
        enc.clearBuffer(ms.sparseBuf, MPM_SPARSE_META_WORDS * 4, nodeCount * 4);
        device.queue.writeBuffer(ms.sparseBuf, 8, new Uint32Array([1]));
        ms.sparseEpochSubsteps = 0;
      }
      // U5-2 (#531): the present pass's bind group (mode 0 =
      // auto, mode 1 = force snapshot; see MPM_PRESENT_WGSL).
      const presentBG = (mode: 0 | 1) => device.createBindGroup({
        layout: F!.pipelines.present.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: mode === 1 ? F!.presentUBuf1 : F!.presentUBuf0 } },
          { binding: 1, resource: { buffer: ms.statsBuf } },
          { binding: 2, resource: { buffer: posOut } },
          { binding: 3, resource: { buffer: velOut } },
          { binding: 4, resource: { buffer: F!.posCommittedBuf } },
          { binding: 5, resource: { buffer: F!.velCommittedBuf } },
        ],
      });
      if (foundationInitRan && F) {
        dispatchMpm(F.pipelines.present, presentBG(1), particleGroups64);
      }
      if (foundationOn && F && F.stopped) {
        // Stopped (CPU-known): the present pass restores the
        // committed generation and nothing else runs — the
        // standard position pass does not take the frame
        // (N1), and the history is not initialised.
        dispatchMpm(F.pipelines.present, presentBG(0), particleGroups64);
      } else if (foundationOn && F) {
        // Timing (a) (determination Q-03): p2g reads the
        // committed generation and writes no Fe/Fp; the
        // material pass writes the candidate generation from
        // the candidate C of the same substep; the commit
        // pass advances the generation (or raises the latch).
        // The role exchange is bookkeeping only — no copies.
        for (let s = 0; s < mpm!.substeps; s++) {
          const committed = F.committedIsPrimary
            ? { fe: ms.stateFBuf, fp: F.fpABuf, c: ms.stateCBuf }
            : { fe: F.feBBuf, fp: F.fpBBuf, c: F.cBBuf };
          const candidate = F.committedIsPrimary
            ? { fe: F.feBBuf, fp: F.fpBBuf, c: F.cBBuf }
            : { fe: ms.stateFBuf, fp: F.fpABuf, c: ms.stateCBuf };
          dispatchMpm(F.pipelines.p2gSnow, makeMpmBindGroup(F.pipelines.p2gSnow,
            [posOut, velOut, committed.fe, committed.c, ms.gridMomMassBuf, ms.statsBuf, ms.sparseBuf]),
            particleGroups64, !mpmInitRuns && s === 0 ? tsBeginDesc('mpm') : undefined);
          dispatchMpm(P.prepGrid, prepBG, 1);
          dispatchMpmIndirect(P.grid, gridBG, ms.sparseIndirectBuf);
          dispatchMpm(F.pipelines.g2pSnow, makeMpmBindGroup(F.pipelines.g2pSnow,
            [ms.gridVelBuf, candidate.c, posOut, velOut, ms.statsBuf]), particleGroups64);
          dispatchMpm(F.pipelines.material, makeMpmBindGroup(F.pipelines.material,
            [candidate.c, committed.fe, committed.fp, candidate.fe, candidate.fp, ms.statsBuf, posOut]), particleGroups64);
          dispatchMpm(F.pipelines.commit, makeMpmBindGroup(F.pipelines.commit, [ms.statsBuf]), 1);
          F.committedIsPrimary = !F.committedIsPrimary;
        }
        dispatchMpm(F.pipelines.present, presentBG(0), particleGroups64, tsEndDesc('mpm'));
      } else {
      for (let s = 0; s < mpm!.substeps; s++) {
        // No full-buffer clear: the grid pass clears each
        // touched node's accumulation itself (HOTSPOT-03), and
        // untouched nodes are already zero.
        dispatchMpm(P.p2g, p2gBG, particleGroups64, !mpmInitRuns && s === 0 ? tsBeginDesc('mpm') : undefined);
        dispatchMpm(P.prepGrid, prepBG, 1);
        dispatchMpmIndirect(P.grid, gridBG, ms.sparseIndirectBuf);
        dispatchMpm(P.g2p, g2pBG, particleGroups64, s === mpm!.substeps - 1 ? tsEndDesc('mpm') : undefined);
      }
      }
      ms.sparseEpochSubsteps += mpm!.substeps;
      mpmRan = true;
      ms.framesStepped += 1;
      ms.substepsLastFrame = foundationOn && F && F.stopped ? 0 : mpm!.substeps;
      ms.wasActive = true;
      if (!ms.statsPending && ms.statsStagingBuf.mapState === 'unmapped') {
        enc.copyBufferToBuffer(ms.statsBuf, 0, ms.statsStagingBuf, 0, MPM_STATS_BYTES);
        mpmStatsCopyQueued = true;
      }
    }
  }

  // Position pass (skipped while the DEM or MPM group ran,
  // or while the pair stood and it already ran early).
  if (!demRan && !mpmRan && !posPassRan) {
    runPositionPass();
  }

  // Candidate 30 part 2: the DEM / MPM groups write
  // positions outside the velocity bound the SPH grid
  // reuse decision relies on, so a step in which either
  // group ran voids any standing SPH grid reuse before
  // the next step's decision.
  if (demRan || mpmRan) invalidateSphGridReuseFor(state);

  // FLIP 3D (Phase 26): publish this step's projected / base
  // pair into the coupling textures — after the velocity pass
  // above has consumed the previous step's pair, so the copies
  // land for the NEXT step, the WebGL one-step-behind order.
  // bytesPerRow is atlasW * 16, a multiple of 256 for every
  // layout (atlasW 256 / 384 / 512 / 960).
  if (f3PendingCouple && f3Grid) {
    const srcLayout = { bytesPerRow: f3Grid.atlasW * 16, rowsPerImage: f3Grid.atlasH };
    enc.copyBufferToTexture(
      { buffer: f3PendingCouple.projected, ...srcLayout },
      { texture: f3Grid.coupleVelTex },
      [f3Grid.atlasW, f3Grid.atlasH, 1],
    );
    enc.copyBufferToTexture(
      { buffer: f3PendingCouple.base, ...srcLayout },
      { texture: f3Grid.coupleBaseTex },
      [f3Grid.atlasW, f3Grid.atlasH, 1],
    );
  }

  // Copy posOut to staging for readback
  // mapAsync が未解決 / mapped の間は stagingBuf を触らない
  const posCopyQueued = !state.readbackPending && state.stagingBuf.mapState === 'unmapped';
  if (posCopyQueued) {
    enc.copyBufferToBuffer(posOut, 0, state.stagingBuf, 0, N * 16);
  }
  // Copy velOut to its staging twin (Stage 0 S7, plan A1), with
  // the same guard. The diagnostic snapshot is only ever taken
  // from a step where BOTH copies were queued, so the pair is
  // guaranteed to come from the same simulation step; a step
  // that queues exactly one copy invalidates the staged pair.
  const velCopyQueued = !state.velReadbackPending && state.velStagingBuf.mapState === 'unmapped';
  if (velCopyQueued) {
    enc.copyBufferToBuffer(velOut, 0, state.velStagingBuf, 0, N * 16);
  }
  if (posCopyQueued) state.diagPosFrame = diagStepFrame;
  if (velCopyQueued) state.diagVelFrame = diagStepFrame;
  if (posCopyQueued && velCopyQueued) {
    state.diagStagedFrame = diagStepFrame;
  } else if (posCopyQueued !== velCopyQueued) {
    state.diagStagedFrame = -1;
  }
  const demQualityT0 = demRan && dem && dem.autoQuality ? performance.now() : 0;
  if (stepTiming && stepTimer) stepTimer.resolveInto(enc);
  device.queue.submit([enc.finish()]);
  if (stepTiming && stepTimer) stepTimer.poll();

  // Grains DEM: consume the queued overflow-stats readback and
  // feed the auto-quality ladder with the GPU queue drain time
  // (submit -> work-done). Both are fire-and-forget; failures
  // keep the last known values / ladder level.
  if (demStatsCopyQueued && state.dem) {
    const ds = state.dem;
    ds.statsPending = true;
    noteCpuReadback('webgpu-dem-stats');
    ds.statsStagingBuf.mapAsync(GPUMapMode.READ, 0, 16)
      .then(() => {
        const view = new Uint32Array(ds.statsStagingBuf.getMappedRange(0, 16));
        ds.statsCache.cellOverflow = view[0];
        ds.statsCache.slotOverflow = view[1];
        ds.statsStagingBuf.unmap();
      })
      .catch(() => { /* keep the last known values */ })
      .finally(() => { ds.statsPending = false; });
  }
  // MPM (GS-18 W2): consume the queued projection / apex
  // counter readback into the state cache, where the diag
  // surface reads it (getWebGPUMpmStats). Fire-and-forget
  // like the DEM stats above; failures keep the last values.
  if (mpmStatsCopyQueued && state.mpm) {
    const ms = state.mpm;
    ms.statsPending = true;
    noteCpuReadback('webgpu-mpm-stats');
    ms.statsStagingBuf.mapAsync(GPUMapMode.READ, 0, MPM_STATS_BYTES)
      .then(() => {
        const view = new Uint32Array(ms.statsStagingBuf.getMappedRange(0, MPM_STATS_BYTES));
        // Cumulative publication (GS-16): the GPU counters
        // are u32 and wrap at 2^32 firings; accumulate the
        // modular difference against the previous raw read
        // so the published values never go backwards.
        ms.statsCache.projCount += (view[0] - ms.statsRawPrev.proj) >>> 0;
        ms.statsCache.apexCount += (view[1] - ms.statsRawPrev.apex) >>> 0;
        ms.statsRawPrev.proj = view[0];
        ms.statsRawPrev.apex = view[1];
        // U5-2 (#531): the foundation reason record (words
        // 2..7). The failing substep's ordinal is derived:
        // substeps commit in order, so the failing attempt
        // is the (committed generation + 1)-th.
        if (ms.foundation && view.length >= 8) {
          const f = ms.foundation;
          const stoppedNow = view[7] !== 0;
          f.record = {
            bits: view[2],
            failedSubstepOrdinal: stoppedNow ? view[6] + 1 : 0,
            minParticle: view[4] === 4294967295 ? -1 : view[4],
            failCount: view[5],
            committedGeneration: view[6],
            stopped: stoppedNow,
          };
          if (stoppedNow && !f.stopped) {
            f.stopped = true;
            // Correct the role bookkeeping against the
            // GPU-side record: the committed generation is
            // the primary set exactly when its number is
            // even (generation 0 = the primary set).
            f.committedIsPrimary = view[6] % 2 === 0;
          }
        }
        ms.statsStagingBuf.unmap();
      })
      .catch(() => { /* keep the last known values */ })
      .finally(() => {
        ms.statsPending = false;
        if (ms.statsStagingDestroyDeferred) {
          ms.statsStagingDestroyDeferred = false;
          ms.statsStagingBuf.destroy();
        }
      });
  }
  // Adaptive SPH stage 1: consume the queued grid stats
  // readback (overflow drops of the last build) into the
  // grid state's cache, where the diag surface reads it
  // (getWebGPUSphGridStats). Fire-and-forget like the DEM
  // stats above; failures keep the last known values.
  if (sphStatsCopyQueued && state.sphGrid) {
    noteCpuReadback('webgpu-sph-grid-stats');
    consumeSphGridStatsReadback(state.sphGrid);
  }
  // Adaptive SPH stage 2: consume the queued judge
  // counters readback (candidate counts of the last
  // judge run) into the state cache, where the diag
  // surface reads it (getWebGPUSphJudgeStats).
  // Fire-and-forget like the grid stats above.
  if (sphJudgeCountersCopyQueued && state.sphState) {
    noteCpuReadback('webgpu-sph-judge-counters');
    consumeSphJudgeCountersReadback(state.sphState);
  }
  // DFSPH measurement (D-5): consume the queued residual
  // readback into the liquid state's cache, where the
  // diag surface reads it (getWebGPULiquidMeasure).
  // Fire-and-forget like the stats above.
  if (liquidMeasureCopyQueued && state.liquid) {
    noteCpuReadback('webgpu-liquid-measure');
    consumeWebGPULiquidMeasureReadback(state.liquid);
  }
  if (demQualityT0 > 0 && state.dem && dem && !state.dem.qualityMeasurePending) {
    const ds = state.dem;
    const keyMax = dem.maxSubsteps;
    ds.qualityMeasurePending = true;
    device.queue.onSubmittedWorkDone()
      .then(() => {
        const ms = performance.now() - demQualityT0;
        ds.qualityEmaMs = ds.qualityEmaMs === 0 ? ms : ds.qualityEmaMs * 0.9 + ms * 0.1;
        const stepQ = grainsDemQualityStep(ds.qualityIndex, ds.qualityEmaMs, ds.qualityFramesPast, keyMax);
        ds.qualityIndex = stepQ.ladderIndex;
        ds.qualityFramesPast = stepQ.framesPast;
        ds.qualityMaxSubsteps = stepQ.maxSubsteps;
      })
      .catch(() => { /* the ladder keeps its level */ })
      .finally(() => { ds.qualityMeasurePending = false; });
  }
}

/** DEM S62 supply fix: capture one half of the diagnostic
 * pair from a display mirror readback's real map result.
 * `frame` is the staged-frame record read when the mirror
 * call started; it cannot advance while that staging buffer
 * is mapped or a readback is pending (the step queues no
 * copy then), so it names the step `data` came from. When
 * both halves carry the same frame they are promoted into
 * diagSnapshot and cleared. Called ONLY from the mirror
 * readbacks' real-map path — a timed-out or failed read
 * never reaches here, so no substitute data can promote. */
function captureDiagMirrorHalf(
  state: WebGPUComputeState,
  kind: 'pos' | 'vel',
  frame: number,
  data: Float32Array,
): void {
  if (frame < 0) return;
  if (kind === 'pos') state.diagMirrorPos = { frame, data };
  else state.diagMirrorVel = { frame, data };
  const snap = assembleWebGPUDiagPair(state.diagMirrorPos, state.diagMirrorVel, performance.now());
  if (snap && (!state.diagSnapshot || snap.frame > state.diagSnapshot.frame)) {
    state.diagSnapshot = snap;
    state.diagMirrorPos = null;
    state.diagMirrorVel = null;
    // DEM-7: the wanted pair has been delivered; release
    // the pair request so the mirror cadence stops taking
    // the velocity readback every frame.
    state.diagPairWanted = false;
  }
}

/** Async readback of position data. Returns Float32Array (RGBA per particle).
 *  lastResult: 前フレームのデータ。mapAsyncがタイムアウトした場合に返すフォールバック。
 */
export async function readbackWebGPUPositions(
  state: WebGPUComputeState,
  lastResult?: Float32Array,
): Promise<Float32Array> {
  const N = state.texSize * state.texSize;
  const TIMEOUT_MS = 100;
  const fallback = lastResult ?? new Float32Array(N * 4);

  if (state.readbackPending || state.stagingBuf.mapState !== 'unmapped') {
    return fallback;
  }
  const stagedFrameAtEntry = state.diagPosFrame;

  state.readbackPending = true;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  noteCpuReadback('webgpu-positions');
  const mapPromise = state.stagingBuf.mapAsync(GPUMapMode.READ, 0, N * 16)
    .then(() => {
      if (timedOut) {
        if (state.stagingBuf.mapState === 'mapped') {
          state.stagingBuf.unmap();
        }
        return fallback;
      }

      const range = state.stagingBuf.getMappedRange(0, N * 16);
      const result = new Float32Array(range.slice(0));
      state.stagingBuf.unmap();
      captureDiagMirrorHalf(state, 'pos', stagedFrameAtEntry, result);
      return result;
    })
    .catch(() => fallback)
    .finally(() => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      state.readbackPending = false;
    });

  const timeoutPromise = new Promise<Float32Array>((resolve) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      resolve(fallback);
    }, TIMEOUT_MS);
  });

  return Promise.race([mapPromise, timeoutPromise]);
}

/** Async readback of the fx carrier (VEL-EFFECTS-POSE-BRIDGE).
 *  Mirror of readbackWebGPUPositions over the fx staging
 *  buffer, with the bridge's own cadence rule on top: the
 *  staging buffer only gains data on fx evaluation frames,
 *  so a call while the staged evaluation is already read
 *  (or none was staged) performs no map at all and returns
 *  the fallback — the non-evaluation frames cost the draw
 *  nothing. lastResult: the carrier the bridge already
 *  holds, returned unchanged on contention / timeout /
 *  no-new-data, so the draw keeps the previous evaluation.
 */
export async function readbackWebGPUFxCarrier(
  state: WebGPUComputeState,
  lastResult?: Float32Array,
): Promise<Float32Array | null> {
  const fx = state.liveFx;
  const fallback: Float32Array | null = lastResult ?? null;
  if (!fx) return fallback;
  const bytes = state.texSize * state.texSize * 3 * 16;
  if (fx.readbackPending || fx.stagingBuf.mapState !== 'unmapped') {
    return fallback;
  }
  if (fx.stagedEval === 0 || fx.stagedEval === fx.readEval) {
    return fallback;
  }
  const stagedEvalAtEntry = fx.stagedEval;

  fx.readbackPending = true;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  noteCpuReadback('webgpu-fx-carrier');
  const mapPromise = fx.stagingBuf.mapAsync(GPUMapMode.READ, 0, bytes)
    .then(() => {
      if (timedOut) {
        if (fx.stagingBuf.mapState === 'mapped') {
          fx.stagingBuf.unmap();
        }
        return fallback;
      }
      const range = fx.stagingBuf.getMappedRange(0, bytes);
      const result = new Float32Array(range.slice(0));
      fx.stagingBuf.unmap();
      fx.readEval = stagedEvalAtEntry;
      return result;
    })
    .catch(() => fallback)
    .finally(() => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      fx.readbackPending = false;
    });

  const timeoutPromise = new Promise<Float32Array | null>((resolve) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      resolve(fallback);
    }, 100);
  });

  return Promise.race([mapPromise, timeoutPromise]);
}

/** Async readback of velocity data. Returns Float32Array (RGBA per particle).
 *  Mirror of readbackWebGPUPositions over velStagingBuf.
 *  lastResult: 前フレームのデータ。mapAsyncがタイムアウトした場合に返すフォールバック。
 */
export async function readbackWebGPUVelocities(
  state: WebGPUComputeState,
  lastResult?: Float32Array,
): Promise<Float32Array> {
  const N = state.texSize * state.texSize;
  const TIMEOUT_MS = 100;
  const fallback = lastResult ?? new Float32Array(N * 4);

  if (state.velReadbackPending || state.velStagingBuf.mapState !== 'unmapped') {
    return fallback;
  }
  const stagedFrameAtEntry = state.diagVelFrame;

  state.velReadbackPending = true;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  noteCpuReadback('webgpu-velocities');
  const mapPromise = state.velStagingBuf.mapAsync(GPUMapMode.READ, 0, N * 16)
    .then(() => {
      if (timedOut) {
        if (state.velStagingBuf.mapState === 'mapped') {
          state.velStagingBuf.unmap();
        }
        return fallback;
      }

      const range = state.velStagingBuf.getMappedRange(0, N * 16);
      const result = new Float32Array(range.slice(0));
      state.velStagingBuf.unmap();
      captureDiagMirrorHalf(state, 'vel', stagedFrameAtEntry, result);
      return result;
    })
    .catch(() => fallback)
    .finally(() => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      state.velReadbackPending = false;
    });

  const timeoutPromise = new Promise<Float32Array>((resolve) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      resolve(fallback);
    }, TIMEOUT_MS);
  });

  return Promise.race([mapPromise, timeoutPromise]);
}

/** Diagnostic snapshot refresh (Stage 0 S7, plan A1).
 * Fire-and-forget: when the staging buffers hold a pos+vel pair
 * from one step (diagStagedFrame >= 0) that has not been read
 * back yet, map both and store the pair as state.diagSnapshot.
 * Unlike the display-mirror readbacks above, this maps the two
 * buffers directly and stores NO fallback data — a failed or
 * contended attempt simply keeps the previous snapshot, so a
 * snapshot's frame label always names the step its bytes came
 * from. Both readbackPending flags are held for the duration so
 * nothing else can touch either staging buffer mid-pair. The
 * store is monotone in frame: a pair whose maps complete late
 * never rewinds a newer snapshot stored meanwhile (for example
 * by the on-demand route) — the same guard the on-demand
 * store below carries.
 * Called from the ?diag=1 hook's captureState(); a no-op cost
 * when no hook asks. */
export function refreshWebGPUDiagSnapshot(state: WebGPUComputeState): void {
  state.diagPairWanted = true;
  if (state.diagReadbackPending) return;
  const frame = state.diagStagedFrame;
  if (frame < 0) return;
  if (state.diagSnapshot && state.diagSnapshot.frame === frame) return;
  if (state.readbackPending || state.velReadbackPending) return;
  if (state.stagingBuf.mapState !== 'unmapped' || state.velStagingBuf.mapState !== 'unmapped') return;

  const N = state.texSize * state.texSize;
  state.diagReadbackPending = true;
  state.readbackPending = true;
  state.velReadbackPending = true;

  const mapOne = (buf: GPUBuffer): Promise<Float32Array> => {
    noteCpuReadback('webgpu-diag-snapshot');
    return buf.mapAsync(GPUMapMode.READ, 0, N * 16).then(() => {
      // Once mapAsync has resolved the buffer is mapped, so
      // the read must unmap even when getMappedRange / slice
      // throws — a buffer left mapped would make the entry
      // mapState guard above refuse every later refresh.
      try {
        const range = buf.getMappedRange(0, N * 16);
        return new Float32Array(range.slice(0));
      } finally {
        buf.unmap();
      }
    });
  };

  Promise.all([mapOne(state.stagingBuf), mapOne(state.velStagingBuf)])
    .then(([positions, velocities]) => {
      if (!state.diagSnapshot || frame >= state.diagSnapshot.frame) {
        state.diagSnapshot = { positions, velocities, frame, capturedAtMs: performance.now() };
      }
      // DEM-7: the wanted pair has been delivered; release
      // the pair request (see captureDiagMirrorHalf).
      state.diagPairWanted = false;
    })
    .catch(() => { /* keep the previous snapshot */ })
    .finally(() => {
      state.diagReadbackPending = false;
      state.readbackPending = false;
      state.velReadbackPending = false;
    });
}

/** On-demand diagnostic pair capture (DEM S62 follow-up:
 * snapshot freshness defect, column 12 attempt 1). The two
 * older routes can starve in heavy scenes: the staged-pair
 * refresh needs both shared staging buffers free at call
 * time, and the mirror assembly needs the two mirror maps
 * to land on the same step — under a 16k-particle DEM load
 * the mirror maps time out or skew across steps, so no new
 * pair ever promotes and consumers keep serving the last
 * one. This route is the floor that always progresses: it
 * copies the CURRENT ping buffers (pingIsA selects them,
 * exactly as the next step will read them) into throwaway
 * staging buffers and maps both, never touching the shared
 * staging pair or the mirror cadence. The copies queue
 * after every step submitted so far, so the bytes are the
 * output of the step the frame label names
 * (state.diagFrameCounter, read in the same synchronous
 * run as the submit, so no step can interleave between
 * the label and the copies). A failed or contended attempt
 * keeps the previous snapshot. Concurrent kicks collapse
 * through diagOnDemandPending. */
export async function captureWebGPUDiagSnapshotOnDemand(
  state: WebGPUComputeState,
  pingIsA: boolean,
): Promise<WebGPUDiagSnapshot | null> {
  if (state.diagOnDemandPending) return state.diagSnapshot;
  const frame = state.diagFrameCounter;
  // Frame contract (FIX-R2-DEM-CONTRACT-F2, following
  // FIX-R2-DEM-CONTRACT on the assembly side): the frame
  // counter is 1-based — it is 0-initialised and
  // pre-incremented per step, so frame 0 names no step.
  // A kick before the first step must not store the
  // pre-step initial buffers as a frame-0 snapshot (the
  // initial state would be mislabelled with a frame
  // label); only stepped frames (>= 1) may be captured.
  if (frame < 1) return state.diagSnapshot;
  if (state.diagSnapshot && state.diagSnapshot.frame >= frame) return state.diagSnapshot;
  state.diagOnDemandPending = true;
  const N = state.texSize * state.texSize;
  const posBuf = pingIsA ? state.posABuf : state.posBBuf;
  const velBuf = pingIsA ? state.velABuf : state.velBBuf;
  let stagingPos: GPUBuffer | undefined;
  let stagingVel: GPUBuffer | undefined;
  try {
    stagingPos = state.device.createBuffer({
      size: N * 16,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    stagingVel = state.device.createBuffer({
      size: N * 16,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = state.device.createCommandEncoder();
    enc.copyBufferToBuffer(posBuf, 0, stagingPos, 0, N * 16);
    enc.copyBufferToBuffer(velBuf, 0, stagingVel, 0, N * 16);
    state.device.queue.submit([enc.finish()]);
    const read = async (buf: GPUBuffer): Promise<Float32Array> => {
      noteCpuReadback('webgpu-diag-snapshot-ondemand');
      await buf.mapAsync(GPUMapMode.READ, 0, N * 16);
      const out = new Float32Array(buf.getMappedRange(0, N * 16).slice(0));
      buf.unmap();
      return out;
    };
    const [positions, velocities] = await Promise.all([read(stagingPos), read(stagingVel)]);
    if (!state.diagSnapshot || frame >= state.diagSnapshot.frame) {
      state.diagSnapshot = { positions, velocities, frame, capturedAtMs: performance.now() };
      // DEM-7: the wanted pair has been delivered; release
      // the pair request (see captureDiagMirrorHalf).
      state.diagPairWanted = false;
    }
    return state.diagSnapshot;
  } catch {
    return state.diagSnapshot;
  } finally {
    stagingPos?.destroy();
    stagingVel?.destroy();
    state.diagOnDemandPending = false;
  }
}

/** Await the diagnostic pair staged by the latest stepped
 * frame (ETC-DIAG). The shared frame provider behind the
 * deterministic capture and the state-cache capture is called
 * from the render job's awaited per-frame hook, right after a
 * step: serving whichever snapshot happened to complete
 * earlier would mislabel an older step's state as this step's
 * sample, so this kicks the refresh and waits until the
 * stored snapshot covers the target frame — the frame
 * staged at call time, or the latest stepped frame when
 * nothing is staged (DEM S62 supply fix). The
 * pair's frame label therefore names the step its bytes came
 * from (at or after the target frame — a later step may have
 * staged a newer pair while waiting, which is still the
 * current stepped state, never an older one). Returns null
 * when no pair covering the target completes within
 * timeoutMs; callers must treat null as "no valid
 * readback" and refuse, never as licence to read another
 * route's targets. */
export async function readbackWebGPUDiagSnapshotPair(
  state: WebGPUComputeState,
  timeoutMs = 20000,
  pingIsA?: boolean,
): Promise<WebGPUDiagSnapshot | null> {
  // DEM S62 supply fix: the target is the frame staged at
  // call time when one is staged. In heavy scenes the
  // staging is invalidated by asymmetric steps almost
  // immediately, so when nothing is staged the target is
  // the latest stepped frame and the wait below is served
  // by the mirror-read assembly (captureDiagMirrorHalf):
  // the pair is built from the display mirror's own
  // readbacks, keyed by the per-buffer staged-frame
  // records, instead of depending on a staged pair
  // surviving in the buffers until a consumer arrives.
  const stagedAtEntry = state.diagStagedFrame;
  const target = stagedAtEntry >= 0 ? stagedAtEntry : state.diagFrameCounter;
  if (target < 0) return null;
  // DEM-7: the pair request is raised only once a target
  // exists (an unstepped state never raises it), and the
  // wait releases it on either return — fulfillment or
  // timeout — so a finished diagnostic session does not
  // leave the velocity mirror readback running every
  // frame. While the wait is live the loop re-raises it
  // through refresh each iteration, so another consumer's
  // delivery releasing it cannot starve this wait.
  state.diagPairWanted = true;
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    refreshWebGPUDiagSnapshot(state);
    const snap = state.diagSnapshot;
    if (snap && snap.frame >= target) {
      state.diagPairWanted = false;
      return snap;
    }
    if (performance.now() >= deadline) {
      state.diagPairWanted = false;
      return null;
    }
    if (pingIsA !== undefined) {
      // Freshness floor: when the staged / mirror routes
      // do not serve the target (heavy scenes starve both),
      // capture the pair on demand from the current ping
      // buffers instead of only polling.
      await captureWebGPUDiagSnapshotOnDemand(state, pingIsA);
    }
    // The timer wait runs on EVERY iteration, not only on
    // the polling path: while an on-demand capture is in
    // flight, captureWebGPUDiagSnapshotOnDemand collapses
    // to an immediately-resolved return, so awaiting it
    // alone yields only one microtask and the loop would
    // spin without ever reaching the task queue — starving
    // the very mapAsync completions (delivered as tasks)
    // it waits for until the deadline. Yielding to a timer
    // each iteration keeps the historical 5ms cadence on
    // both paths.
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Diagnostic placement write port (DEM angle re-measure
 * premise work, registration DEM_PLAN10_ANGLE_REMEASURE
 * section 3; placement sheet approved 2026-12-01).
 * Diag-only: the only caller is the ?diag=1 hook's
 * writeParticlePlacement entry; no production path calls
 * this and no config key gates it.
 *
 * Writes positions and velocities for the slot range
 * [start, start + count) into the CURRENT PING'S INPUT
 * buffers (pingIsA selects them, exactly as the next
 * step will read them), so the write lands before the
 * next step's lifecycle pass. Velocities are PRODUCT
 * units (world per frame): the lifecycle pass converts
 * dVel by (speed x 60) itself, so callers author values
 * in the same units the config uses (the P1 pour's
 * vel.y = -0.55 is such a value).
 *
 * DEM angular velocity (approved form (a)): while a DEM
 * state exists, the range's angular velocity xyz is
 * zeroed in the same call — the teleport rule clears
 * history and re-inits orientation on displacement but
 * does not zero spin, and the registration's premise
 * check 6-1 expects the zeroing. The generation counter
 * in w is preserved exactly (read-modify-write), and a
 * post-write readback verifies both facts on the device
 * before returning; the before/after w samples are
 * returned as evidence for small ranges.
 *
 * The written particles are then ordinary particles:
 * on the next step the lifecycle's teleport rule sees
 * the displacement against prevPos and clears their
 * contact history and re-inits their orientation. */
export async function writeWebGPUParticlePlacement(
  state: WebGPUComputeState,
  pingIsA: boolean,
  start: number,
  positions: ArrayLike<number>,
  velocities: ArrayLike<number>,
): Promise<
  | {
      ok: true;
      start: number;
      count: number;
      demActive: boolean;
      angVelZeroed: boolean | null;
      genPreserved: boolean | null;
      angVelWBefore: number[] | null;
      angVelWAfter: number[] | null;
      /** Device readback of the input pos/vel range from
       *  before the write (first slot, xyz). The
       *  lifecycle's teleport rule measures displacement
       *  against the previous frame's final positions,
       *  so this is the value the written position is
       *  compared against on the next step. */
      posBefore: number[] | null;
      /** Largest |readback - authored| across the whole
       *  pos/vel range after the write; 0 means the
       *  buffers the next step will read hold exactly
       *  the authored values (premise check 6-1's
       *  readback confirmation, taken on the device
       *  because the diag snapshot pair does not
       *  complete in live DEM scenes). */
      posVelMaxDeviation: number | null;
    }
  | { ok: false; error: string }
> {
  const N = state.texSize * state.texSize;
  if (!Number.isInteger(start) || start < 0 || start >= N) {
    return { ok: false, error: `start ${start} out of range [0, ${N})` };
  }
  if (positions == null || velocities == null) {
    return { ok: false, error: 'positions and velocities are required' };
  }
  if (positions.length !== velocities.length || positions.length % 4 !== 0) {
    return { ok: false, error: 'positions and velocities must be equal-length xyzw arrays' };
  }
  const count = positions.length / 4;
  if (count < 1 || start + count > N) {
    return { ok: false, error: `range [${start}, ${start + count}) exceeds particle count ${N}` };
  }
  const posData = Float32Array.from(positions as ArrayLike<number>);
  const velData = Float32Array.from(velocities as ArrayLike<number>);
  // Finiteness is checked on the converted arrays: what
  // would land in the buffers is the float32 values, so
  // an input beyond float32 range (e.g. 1e39) is refused
  // as the Infinity it converts to. A non-finite input
  // writes nothing and is refused with a formed error.
  for (let i = 0; i < posData.length; i++) {
    if (!Number.isFinite(posData[i]) || !Number.isFinite(velData[i])) {
      return { ok: false, error: 'positions and velocities must contain only finite values' };
    }
  }
  const posBuf = pingIsA ? state.posABuf : state.posBBuf;
  const velBuf = pingIsA ? state.velABuf : state.velBBuf;
  const byteOffset = start * 16;
  // Device readback of a slot range of any state buffer
  // (copy + map through a throwaway staging buffer).
  const readRange = async (buf: GPUBuffer): Promise<Float32Array | null> => {
    let staging: GPUBuffer | undefined;
    try {
      staging = state.device.createBuffer({
        size: count * 16,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const enc = state.device.createCommandEncoder();
      enc.copyBufferToBuffer(buf, byteOffset, staging, 0, count * 16);
      state.device.queue.submit([enc.finish()]);
      noteCpuReadback('webgpu-placement-readback');
      await staging.mapAsync(GPUMapMode.READ, 0, count * 16);
      const out = new Float32Array(staging.getMappedRange(0, count * 16).slice(0));
      staging.unmap();
      return out;
    } catch {
      return null;
    } finally {
      staging?.destroy();
    }
  };
  const posBeforeRead = await readRange(posBuf);
  const posBefore = posBeforeRead ? [posBeforeRead[0], posBeforeRead[1], posBeforeRead[2]] : null;
  state.device.queue.writeBuffer(posBuf, byteOffset, posData.buffer as ArrayBuffer, posData.byteOffset, posData.byteLength);
  state.device.queue.writeBuffer(velBuf, byteOffset, velData.buffer as ArrayBuffer, velData.byteOffset, velData.byteLength);
  // DEM-3 (REVIEW2): the writes above replaced the current
  // ping input buffers' contents, so every diagnostic
  // artifact derived from the pre-write buffers is stale.
  // While paused (the frame counter does not advance) the
  // on-demand freshness short-circuit
  // (diagSnapshot.frame >= diagFrameCounter) would keep
  // serving the pre-write snapshot as current. Invalidate
  // all of it — back to the creation-time "no valid record"
  // values — so the next capture re-reads the post-write
  // ping buffers through the on-demand route.
  state.diagSnapshot = null;
  state.diagStagedFrame = -1;
  state.diagPosFrame = -1;
  state.diagVelFrame = -1;
  state.diagMirrorPos = null;
  state.diagMirrorVel = null;
  const posAfterRead = await readRange(posBuf);
  const velAfterRead = await readRange(velBuf);
  let posVelMaxDeviation: number | null = null;
  if (posAfterRead && velAfterRead) {
    posVelMaxDeviation = 0;
    for (let i = 0; i < count * 4; i++) {
      posVelMaxDeviation = Math.max(
        posVelMaxDeviation,
        Math.abs(posAfterRead[i] - posData[i]),
        Math.abs(velAfterRead[i] - velData[i]),
      );
    }
  }

  const dem = state.dem;
  if (!dem) {
    return { ok: true, start, count, demActive: false, angVelZeroed: null, genPreserved: null, angVelWBefore: null, angVelWAfter: null, posBefore, posVelMaxDeviation };
  }
  // Read-modify-write the angular velocity range: zero
  // xyz, preserve w (the generation counter) exactly.
  const readAngVelRange = (): Promise<Float32Array | null> => readRange(dem.angVelBuf);
  const before = await readAngVelRange();
  if (!before) return { ok: false, error: 'angVel readback failed before write' };
  const zeroed = new Float32Array(count * 4);
  const wBefore: number[] = [];
  for (let i = 0; i < count; i++) {
    zeroed[i * 4 + 3] = before[i * 4 + 3];
    if (i < 8) wBefore.push(before[i * 4 + 3]);
  }
  state.device.queue.writeBuffer(dem.angVelBuf, byteOffset, zeroed.buffer as ArrayBuffer, zeroed.byteOffset, zeroed.byteLength);
  const after = await readAngVelRange();
  if (!after) return { ok: false, error: 'angVel readback failed after write' };
  let angVelZeroed = true;
  let genPreserved = true;
  const wAfter: number[] = [];
  for (let i = 0; i < count; i++) {
    if (after[i * 4] !== 0 || after[i * 4 + 1] !== 0 || after[i * 4 + 2] !== 0) angVelZeroed = false;
    if (after[i * 4 + 3] !== before[i * 4 + 3]) genPreserved = false;
    if (i < 8) wAfter.push(after[i * 4 + 3]);
  }
  return { ok: true, start, count, demActive: true, angVelZeroed, genPreserved, angVelWBefore: wBefore, angVelWAfter: wAfter, posBefore, posVelMaxDeviation };
}

/** Foundation Ki-2 (wave C): lazily create the GPU free list
 * / alive list state (capacity = the particle pool size,
 * texSize^2). No existing pass consumes it yet and the frame
 * loop never ensures it, so a state whose consumers never
 * call this allocates nothing and dispatches nothing. */
export function ensureWebGPUFreeList(state: WebGPUComputeState): WebgpuFreeListState {
  if (!state.freeList) {
    state.freeList = createWebgpuFreeList(state.device, state.texSize * state.texSize);
  }
  return state.freeList;
}

export function getWebGPUFreeList(state: WebGPUComputeState): WebgpuFreeListState | null {
  return state.freeList;
}

/** Foundation Ki-10 (wave C): lazily create the particle
 * Sleeping state machine state (capacity = the particle
 * pool size, texSize^2; thresholds start from the module's
 * defaults — sleepSpeed is key-driven (C-group C7)). No
 * existing pass consumes it yet
 * and the frame loop never ensures it, so a state whose
 * consumers never call this allocates nothing and
 * dispatches nothing. */
export function ensureWebGPUSleeping(state: WebGPUComputeState): WebgpuSleepingState {
  if (!state.sleeping) {
    state.sleeping = createWebgpuSleeping(state.device, state.texSize * state.texSize);
  }
  return state.sleeping;
}

export function getWebGPUSleeping(state: WebGPUComputeState): WebgpuSleepingState | null {
  return state.sleeping;
}

/** Adaptive SPH stage 1 (foundation Ki-10 remainder):
 * the velocity shader's full binding table — the stock
 * bindings 0..14 (identical to the hand-written velBGL
 * in createWebGPUCompute) plus the grid variant's
 * 15/16/17 and the stock texture bindings 18/19/20
 * (fxTex / demKindTex / stickTex, also in the stock
 * velBGL). The variant's bind group layout is built
 * from this table with the Ki-2 table-driven builder;
 * the variant's single entry point statically uses all
 * twenty-one, so the full table is its minimal layout.
 * (#526: binding 20's row was missing while VEL_WGSL
 * declares stickTex there — the variant pipeline failed
 * validation; the correspondence is pinned by
 * scripts/vel-variant-bindings-526.test.mjs.) */
const VEL_VARIANT_BINDINGS: readonly FreeListBindingDecl[] = [
  { binding: 0, name: 'u', type: 'uniform' },
  { binding: 1, name: 'posIn', type: 'read-only-storage' },
  { binding: 2, name: 'velIn', type: 'read-only-storage' },
  { binding: 3, name: 'velOut', type: 'storage' },
  { binding: 4, name: 'morphIn', type: 'read-only-storage' },
  { binding: 5, name: 'morphNormalIn', type: 'read-only-storage' },
  { binding: 6, name: 'initPosIn', type: 'read-only-storage' },
  { binding: 7, name: 'particleLifeIn', type: 'read-only-storage' },
  { binding: 8, name: 'fluidIn', type: 'read-only-storage' },
  { binding: 9, name: 'fu', type: 'uniform' },
  { binding: 10, name: 'flipVelTex', type: 'texture' },
  { binding: 11, name: 'flipBaseTex', type: 'texture' },
  { binding: 12, name: 'f3u', type: 'uniform' },
  { binding: 13, name: 'attrTex', type: 'texture' },
  { binding: 14, name: 'liveTex', type: 'texture' },
  { binding: 15, name: 'sphCellCount', type: 'read-only-storage' },
  { binding: 16, name: 'sphCellSlots', type: 'read-only-storage' },
  { binding: 17, name: 'sg', type: 'uniform' },
  { binding: 18, name: 'fxTex', type: 'texture' },
  { binding: 19, name: 'demKindTex', type: 'texture' },
  { binding: 20, name: 'stickTex', type: 'texture' },
];
const VEL_VARIANT_USED_BINDINGS: readonly number[] =
  VEL_VARIANT_BINDINGS.map((d) => d.binding);

/** Create (once) the velocity pipeline for the grid
 * variant shader. Returns null when the variant cannot
 * be assembled or the pipeline cannot be created — the
 * step then keeps the stock pipeline for that frame, so
 * a variant failure degrades to the pre-stage-1
 * behaviour instead of breaking the frame. */
function ensureWebGPUSphVelPipeline(state: WebGPUComputeState): GPUComputePipeline | null {
  if (state.sphVelPipeline) return state.sphVelPipeline;
  try {
    // HOTSPOT-17: the variant pipeline goes through the
    // device cache too. Its layout is built by the Ki-2
    // table builder, so the cache key is derived from the
    // same tables the builder consumes (the decl list and
    // the used-binding list, canonically serialised), and
    // the builder runs only on a cache miss.
    state.sphVelPipeline = getOrCreateComputePipeline(state.device, {
      code: buildSphGridVelWgsl(VEL_WGSL, true),
      entryPoint: 'main',
      layout: {
        kind: 'custom',
        key: canonicalDescriptorKey([VEL_VARIANT_BINDINGS, VEL_VARIANT_USED_BINDINGS]),
        createLayout: () => state.device.createPipelineLayout({
          bindGroupLayouts: [createEntryPointBindGroupLayout(
            state.device,
            VEL_VARIANT_BINDINGS,
            VEL_VARIANT_USED_BINDINGS,
          )],
        }),
      },
    });
  } catch {
    state.sphVelPipeline = null;
  }
  return state.sphVelPipeline;
}

// Candidate 30 part 2 (cross-step SPH grid reuse): one
// decision state per compute state, keyed by the state
// object (a new compute state starts cold and builds).
// The state only ever SKIPS a grid build while the
// displacement bound in lib/webgpuSphGridReuse holds;
// every in-doubt step builds exactly as stock.
const sphGridReuseStates = new WeakMap<WebGPUComputeState, SphGridReuseState>();
function getSphGridReuseState(state: WebGPUComputeState): SphGridReuseState {
  let st = sphGridReuseStates.get(state);
  if (!st) { st = createSphGridReuseState(); sphGridReuseStates.set(state, st); }
  return st;
}
function invalidateSphGridReuseFor(state: WebGPUComputeState): void {
  const st = sphGridReuseStates.get(state);
  if (st) invalidateSphGridReuse(st);
}

/** Adaptive SPH stage 1: ensure the SPH grid state for
 * this step's (sphRadius, bounceRadius), recreating it
 * when the resolved plan changes (the DEM signature
 * rule). Returns null when creation fails — the step
 * then runs the stock velocity pass. */
export function ensureWebGPUSphGrid(
  state: WebGPUComputeState,
  sphRadius: number,
  bounceRadius: number,
): WebgpuSphGridState | null {
  const particleCount = state.texSize * state.texSize;
  const plan = resolveSphGrid(sphRadius, bounceRadius, particleCount);
  const key = sphGridPlanKey(plan, particleCount);
  if (state.sphGrid && state.sphGrid.planKey === key) return state.sphGrid;
  if (state.sphGrid) destroyWebgpuSphGrid(state.sphGrid);
  try {
    state.sphGrid = createWebgpuSphGrid(state.device, plan, particleCount);
  } catch {
    state.sphGrid = null;
  }
  return state.sphGrid;
}

export function getWebGPUSphGrid(state: WebGPUComputeState): WebgpuSphGridState | null {
  return state.sphGrid;
}

/** The grid stats surface for the diag hook (the
 * calibration ladder's L4 reads the overflow drop count
 * from here): the last consumed readback of the grid's
 * stats block, plus the plan it belongs to. Read-only —
 * the values come from the fire-and-forget readback the
 * step queues on adaptive frames; nothing here touches
 * the GPU. `active` is false while no adaptive frame has
 * built a grid on this state. */
export function getWebGPUSphGridStats(state: WebGPUComputeState): {
  active: boolean;
  overflowDrops: number;
  statsReadbacks: number;
  cells: number;
  cap: number;
  capClampedByBudget: boolean;
  particleCount: number;
  planKey: string | null;
} {
  const grid = state.sphGrid;
  if (!grid) {
    return {
      active: false,
      overflowDrops: 0,
      statsReadbacks: 0,
      cells: 0,
      cap: 0,
      capClampedByBudget: false,
      particleCount: state.texSize * state.texSize,
      planKey: null,
    };
  }
  return {
    active: true,
    overflowDrops: grid.statsCache.overflowDrops,
    statsReadbacks: grid.statsCache.readbacks,
    cells: grid.plan.cellCount,
    cap: grid.plan.cap,
    capClampedByBudget: grid.plan.capClampedByBudget,
    particleCount: grid.particleCount,
    planKey: grid.planKey,
  };
}

/** The automatic-engagement surface for the diag hook
 * (C-group C6): the premise monitor's phase and
 * counters, read-only. `active` is false while no
 * automatic frame has run on this state. */
export function getWebGPUSphGridAutoStats(state: WebGPUComputeState): {
  active: boolean;
  phase: 'probing' | 'promoted' | 'latched' | null;
  planKey: string | null;
  builds: number;
  gridSupplySteps: number;
  switches: number;
  staleSteps: number;
} {
  const auto = state.sphGridAuto;
  if (!auto) {
    return {
      active: false,
      phase: null,
      planKey: null,
      builds: 0,
      gridSupplySteps: 0,
      switches: 0,
      staleSteps: 0,
    };
  }
  return {
    active: true,
    phase: auto.phase,
    planKey: auto.planKey,
    builds: auto.builds,
    gridSupplySteps: auto.gridSupplySteps,
    switches: auto.switches,
    staleSteps: auto.staleSteps,
  };
}

/** Adaptive SPH stage 2: ensure the per-particle
 * adaptive state (lib/webgpuSphState.ts) for this
 * step. The pool size is fixed per compute state, so
 * the state is created once and kept; `sphRadius` only
 * seeds the initial per-particle h at creation (h is
 * retained per particle afterwards). Returns null when
 * creation fails — the step then runs without the
 * judge, exactly as a grid failure runs the stock
 * velocity pass. */
export function ensureWebGPUSphState(
  state: WebGPUComputeState,
  sphRadius: number,
): WebgpuSphStateState | null {
  const particleCount = state.texSize * state.texSize;
  if (state.sphState && state.sphState.particleCount === particleCount) {
    return state.sphState;
  }
  if (state.sphState) destroyWebgpuSphState(state.sphState);
  try {
    state.sphState = createWebgpuSphState(state.device, particleCount, Math.max(sphRadius, 0.001));
  } catch {
    state.sphState = null;
  }
  return state.sphState;
}

export function getWebGPUSphState(state: WebGPUComputeState): WebgpuSphStateState | null {
  return state.sphState;
}

/** The judge surface for the diag hook (the stage-4
 * calibration ladder reads the candidate counts from
 * here): the last consumed readback of the judge
 * counters, plus the state's shape. Read-only — the
 * values come from the fire-and-forget readback the
 * step queues on adaptive frames; nothing here touches
 * the GPU. `active` is false while no adaptive frame
 * has created the state on this compute state. */
export function getWebGPUSphJudgeStats(state: WebGPUComputeState): {
  active: boolean;
  splitCandidates: number;
  mergeCandidates: number;
  uncertain: number;
  judgedAlive: number;
  countersReadbacks: number;
  particleCount: number;
  initH: number;
} {
  const sphState = state.sphState;
  if (!sphState) {
    return {
      active: false,
      splitCandidates: 0,
      mergeCandidates: 0,
      uncertain: 0,
      judgedAlive: 0,
      countersReadbacks: 0,
      particleCount: state.texSize * state.texSize,
      initH: 0,
    };
  }
  return {
    active: true,
    splitCandidates: sphState.countersCache.splitCandidates,
    mergeCandidates: sphState.countersCache.mergeCandidates,
    uncertain: sphState.countersCache.uncertain,
    judgedAlive: sphState.countersCache.judgedAlive,
    countersReadbacks: sphState.countersCache.readbacks,
    particleCount: sphState.particleCount,
    initH: sphState.initH,
  };
}

/** Foundation Ki-10 consumption (wave C): turn the
 * per-step Sleeping consumption on for this state (see
 * lib/webgpuSleepingConsumer.ts). Ensures the Sleeping
 * state and the Ki-2 free list, creates the consumer
 * state, and initialises whichever of the two was fresh
 * (Sleeping init zeroes the sleep state; Ki-2 init
 * builds the full alive set — GPU buffers start zeroed,
 * so the pre-init state already reads as all-awake and
 * the first consumed step's alive-flag rebuild overwrites
 * the flags wholesale either way). Idempotent: a repeat
 * call only re-arms the gate. Until this is called the
 * step's consumption block dispatches nothing and
 * default behaviour is unchanged; the runtime does not
 * call it yet, so enablement stays with the future
 * consuming stage. */
export function enableWebGPUSleepingConsumption(state: WebGPUComputeState): void {
  const freshSleeping = state.sleeping === null;
  const sl = ensureWebGPUSleeping(state);
  const freshFreeList = state.freeList === null;
  const fl = ensureWebGPUFreeList(state);
  if (!state.sleepingConsumer) {
    state.sleepingConsumer = createWebgpuSleepingConsumer(state.device, sl, fl);
  }
  if (freshSleeping || freshFreeList) {
    const enc = state.device.createCommandEncoder();
    if (freshSleeping) encodeSleepingInit(sl, enc);
    if (freshFreeList) encodeFreeListInit(fl, enc);
    state.device.queue.submit([enc.finish()]);
  }
  state.sleepingConsumption = true;
}

/** Turn the consumption gate off. The Sleeping and
 * consumer states are kept (destroyed with the compute
 * state); while the gate is off the state machine is
 * frozen — nothing steps, rebuilds or republishes —
 * and re-enabling resumes from the kept state. */
export function disableWebGPUSleepingConsumption(state: WebGPUComputeState): void {
  state.sleepingConsumption = false;
}

/** The read-only attribute-slot copy of the sleep state
 * (lib/webgpuSleepingConsumer.ts: one vec4f per
 * particle, .r = packed sleep state), or null while
 * the consumption stage has never been enabled on this
 * state. Attribute consumers (the Ki-3 view) bind it
 * read-only; the frame loop refreshes it on every
 * consumed step. */
export function getWebGPUSleepingAttrCopy(state: WebGPUComputeState): GPUBuffer | null {
  return state.sleepingConsumer ? state.sleepingConsumer.attrBuf : null;
}

/** Staging buffers for the clump readback, one per compute state. */
const clumpQuatStagingBufs = new WeakMap<WebGPUComputeState, GPUBuffer>();

/** Rotate a vector by a quaternion (x, y, z, w): the TS twin of
 *  demQuatRotate / lib/rigidBodies.ts quatRotate. */
function quatRotateVec4(
  qx: number, qy: number, qz: number, qw: number,
  vx: number, vy: number, vz: number,
): [number, number, number] {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/** Async readback of the DEM sub-sphere world centres (model 5,
 * the gate yardstick): N * S vec4 entries in grain-major order
 * (grain i's sub-spheres are consecutive), reconstructed on the
 * CPU from the grain centres (the position readback) and the
 * orientation buffer. The w component carries the grain's age,
 * matching the position readback. While the clump is off (or no
 * DEM state exists) this is exactly readbackWebGPUPositions. */
export async function readbackWebGPUClumpPositions(
  state: WebGPUComputeState,
  lastResult?: Float32Array,
): Promise<Float32Array> {
  const centres = await readbackWebGPUPositions(state, lastResult);
  const ds = state.dem;
  const N = state.texSize * state.texSize;
  if (!ds || ds.subCount <= 1) return centres;
  const S = ds.subCount;
  let staging = clumpQuatStagingBufs.get(state);
  if (!staging) {
    staging = state.device.createBuffer({
      size: N * 16,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    clumpQuatStagingBufs.set(state, staging);
  }
  if (staging.mapState !== 'unmapped') return centres;
  const enc = state.device.createCommandEncoder();
  enc.copyBufferToBuffer(ds.quatBuf, 0, staging, 0, N * 16);
  state.device.queue.submit([enc.finish()]);
  let quats: Float32Array;
  try {
    noteCpuReadback('webgpu-clump-quats');
    await staging.mapAsync(GPUMapMode.READ, 0, N * 16);
    quats = new Float32Array(staging.getMappedRange(0, N * 16).slice(0));
    staging.unmap();
  } catch {
    return centres;
  }
  const out = new Float32Array(N * S * 4);
  for (let i = 0; i < N; i++) {
    let qx = quats[i * 4];
    let qy = quats[i * 4 + 1];
    let qz = quats[i * 4 + 2];
    let qw = quats[i * 4 + 3];
    if (qx * qx + qy * qy + qz * qz + qw * qw < 0.5) {
      // Uninitialised orientation (no DEM step yet): identity.
      qx = 0; qy = 0; qz = 0; qw = 1;
    }
    const cx = centres[i * 4];
    const cy = centres[i * 4 + 1];
    const cz = centres[i * 4 + 2];
    const age = centres[i * 4 + 3];
    for (let a = 0; a < S; a++) {
      // Table-based reconstruction (model 7): the state's table
      // carries the same centroid-relative local centres the
      // solver consumed (shape 0 = the model-5 dumbbell values).
      const s = ds.subTable[a];
      const [ox, oy, oz] = quatRotateVec4(qx, qy, qz, qw, s.x, s.y, s.z);
      const o = (i * S + a) * 4;
      out[o] = cx + ox;
      out[o + 1] = cy + oy;
      out[o + 2] = cz + oz;
      out[o + 3] = age;
    }
  }
  return out;
}

export function destroyWebGPUCompute(state: WebGPUComputeState): void {
  clumpQuatStagingBufs.get(state)?.destroy();
  clumpQuatStagingBufs.delete(state);
  // CAND43-PREMISE-ACCOUNTING (M1): drop the main set's and the
  // fluid grid's entries (the sub-states unregister themselves
  // through their own destroy functions below).
  unregisterGpuState('wgpu:posA');
  unregisterGpuState('wgpu:posB');
  unregisterGpuState('wgpu:velA');
  unregisterGpuState('wgpu:velB');
  unregisterGpuState('wgpu:prevPos');
  unregisterGpuState('wgpu:morph');
  unregisterGpuState('wgpu:morphNormal');
  unregisterGpuState('wgpu:initPos');
  unregisterGpuState('wgpu:fluidA');
  unregisterGpuState('wgpu:fluidB');
  state.posABuf.destroy();
  state.posBBuf.destroy();
  state.velABuf.destroy();
  state.velBBuf.destroy();
  state.morphBuf.destroy();
  state.morphNormalBuf.destroy();
  state.initPosBuf.destroy();
  state.prevPosBuf.destroy();
  state.particleLifeBuf.destroy();
  state.velUBuf.destroy();
  state.posUBuf.destroy();
  state.stagingBuf.destroy();
  state.velStagingBuf.destroy();
  state.fluidUBuf.destroy();
  state.fluidDummyBuf.destroy();
  state.fluidABuf?.destroy();
  state.fluidBBuf?.destroy();
  state.flipUBuf.destroy();
  state.flipVelUBuf.destroy();
  state.flipDummyTex.destroy();
  state.attrTexture.destroy();
  state.demKindBuf.destroy();
  state.demKindTex.destroy();
  state.liveDummyTex.destroy();
  if (state.liveRep) destroyLiveRepState(state.liveRep);
  if (state.liveFx) destroyLiveFxState(state.liveFx);
  if (state.flipGrid) destroyFlip3dGrid(state.flipGrid);
  if (state.dem) destroyGrainsDemState(state.dem);
  if (state.mpm) destroyMpmState(state.mpm);
  if (state.freeList) destroyWebgpuFreeList(state.freeList);
  if (state.sleepingConsumer) destroyWebgpuSleepingConsumer(state.sleepingConsumer);
  if (state.sleeping) destroyWebgpuSleeping(state.sleeping);
  if (state.sphGrid) destroyWebgpuSphGrid(state.sphGrid);
  if (state.sphState) destroyWebgpuSphState(state.sphState);
  if (state.liquid) destroyWebGPULiquidState(state.liquid);
  // WEBGPU-LAZY-INIT (lifecycle): the device itself is part of
  // the state's lifecycle. Until now the buffers and textures
  // were destroyed but the GPUDevice was left for the GC, and
  // latestWebgpuDevice kept a strong reference to it past the
  // last destroy. Release the reference first (the lost
  // handler ignores non-latest devices and 'destroyed'
  // losses, so this cannot trigger a spurious recovery), then
  // destroy the device; the step timer's query set and buffers
  // are device-owned and are invalidated with it.
  if (latestWebgpuDevice === state.device) latestWebgpuDevice = null;
  state.device.destroy();
}

function positionLayout(pulse: boolean): GPUBindGroupLayoutDescriptor {
  return {
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      { binding: 6, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      { binding: 7, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      ...(pulse ? [storageEntry(8)] : []),
    ],
  };

}

function storageEntry(binding: number, read = false): GPUBindGroupLayoutEntry {
  return { binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: read ? 'read-only-storage' : 'storage' } };
}

// The lifecycle kind word is binary. Use a packed working copy so FLIP,
// grid and sleep consumers retain their original 0/1 mask. Bit 1 holds
// earlier steps, bit 2 the standard position pass's provisional decision.
// In mixed frames DEM replaces only the grains' provisional decisions.
const PACK_KIND_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> kind : array<u32>;
@group(0) @binding(1) var<storage, read_write> packedKind : array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&kind)) { return; }
  packedKind[i] = kind[i] | select(0u, 2u, (packedKind[i] & 6u) != 0u);
}
`;

export function positionRespawnWgsl(): string {
  return '@group(0) @binding(8) var<storage, read_write> packedKind : array<u32>;\n'
    + POS_WGSL.replaceAll('age = replicaIdx * u.ageReplicaStep',
      'packedKind[idx] |= 4u;\n      age = replicaIdx * u.ageReplicaStep');
}

export function lifecycleRespawnWgsl(): string {
  return DEM_LIFECYCLE_WGSL
    .replace('var<storage, read>      dKind', 'var<storage, read_write> dKind')
    .replace('dKind[idx] == 0u', '(dKind[idx] & 1u) == 0u')
    .replace('var respawned = false;', 'dKind[idx] &= 3u;\n  var respawned = false;')
    .replace('respawned = true;', 'respawned = true; dKind[idx] |= 2u;');
}

function createRespawnPipelines(device: GPUDevice, count: number) {
  const pipeline = (code: string, layout: GPUBindGroupLayoutDescriptor) =>
    getOrCreateComputePipeline(device, {
      code, entryPoint: 'main', layout: { kind: 'explicit', bindGroupLayoutDescriptors: [layout] },
    });
  return {
    position: pipeline(positionRespawnWgsl(), positionLayout(true)),
    pack: pipeline(PACK_KIND_WGSL, { entries: [storageEntry(0, true), storageEntry(1)] }),
    kind: device.createBuffer({ size: count * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }),
  };
}
