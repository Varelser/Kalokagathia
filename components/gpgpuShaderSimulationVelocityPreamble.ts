import { PYRO_GRID_SAMPLING, PYRO_GRID_UNIFORMS, PYRO_GRID_WORLD } from './gpgpuShaderPyroGrid';
import { ageFreeEvalGlsl } from '../lib/gpgpuAgeFreeCurves';
import { localTimeUniformsGlsl } from '../lib/gpgpuLocalTime';

// ── Velocity sim fragment, part 1 of 5: preamble: precision + all uniform declarations ──
// Split from gpgpuShaderSimulationVelocity.ts in Phase AV
// (behaviour-zero maintenance): this chunk is a verbatim slice
// of the original SIM_VEL_FRAG template literal. The shell
// module concatenates all five chunks in order; the assembled
// string is pinned byte-for-byte by phaseav_test.mjs.
const VEL_FRAG_PREAMBLE_HEAD = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uVelTex;
  uniform float uDelta;
  uniform float uTime;
  uniform float uGravity;
  uniform float uTurbulence;
  uniform float uBounceRadius;
  uniform float uBounce;
  uniform float uAudioBlast;
  uniform bool  uNBodyEnabled;
  uniform float uNBodyStrength;
  uniform float uNBodySoftening;
  uniform float uNBodyRepulsion;
  uniform int   uNBodySamples;
  uniform float uTexSizeF;
  uniform bool  uCurlEnabled;
  uniform float uCurlStrength;
  uniform float uCurlScale;
  uniform int   uCurlSymmetry;
  uniform int   uCurlMode;
  uniform int   uCurlOctaves;
  uniform bool  uBoidsEnabled;
  uniform float uBoidsSeparation;
  uniform float uBoidsAlignment;
  uniform float uBoidsCohesion;
  uniform float uBoidsRadius;
  uniform bool  uAttractorEnabled;
  uniform int   uAttractorType;
  uniform float uAttractorStrength;
  uniform float uAttractorScale;
  uniform int   uAttractorSpaceMode;
  uniform bool  uLevyEnabled;
  uniform float uLevyStrength;
  uniform float uLevyRate;
  uniform bool  uKuramotoEnabled;
  uniform float uKuramotoCoupling;
  uniform float uKuramotoSpread;
  uniform float uKuramotoRadius;
  uniform bool  uParticleLifeEnabled;
  uniform float uParticleLifeStrength;
  uniform float uParticleLifeRadius;
  uniform float uParticleLifeFriction;
  uniform int   uParticleLifeSpecies;
  uniform float uParticleLifeMatrix[36];
  uniform float uParticleLifePursue;
  uniform float uParticleLifeEvade;
  uniform float uParticleLifeVisionRange;
  uniform float uParticleLifeVisionAngle;
  uniform float uParticleLifeMaxSpeed;
  uniform float uParticleLifeMeanderAmount;
  uniform float uParticleLifeMeanderScale;
  uniform float uParticleLifeAvoid;
  // General steering avoidance (Phase 15): same law, all
  // particles, own range (0 = 1.5 * uSdfSize fallback).
  uniform float uSteerAvoid;
  uniform float uSteerAvoidRange;
  // Lifecycle grammar (Phase AB): spawn gate (burst < 1 holds part
  // of the pool parked until the release threshold crosses its
  // hash) and the pool-wide drag rate / max speed. uDragRate's
  // default 1.1 is the legacy fixed damping; uMaxSpeed 0 = off.
  uniform float uSpawnRate;
  uniform float uSpawnBurst;
  uniform float uSpawnTime;
  // Spawn pulse (Phase AH): interval 0 = off — spawnPulseTime then
  // returns max(t, 0) and the threshold expression below is the
  // legacy one verbatim. TS twin: spawnPulseTime in
  // lib/gpgpuLifecycle.ts.
  uniform float uSpawnPulseInterval;
  uniform float uSpawnPulseDuty;
  // Pulse cycles + probability, spawn order and the spawn burst
  // event (Phase AX): cycles 0 (unlimited) with probability 1
  // makes spawnPulseTimeEx delegate to the legacy spawnPulseTime;
  // order mode 0 reads the legacy spawnHash instead of the baked
  // distance texture; the event is disabled by default. TS twins:
  // lib/gpgpuLifecycle.ts.
  uniform float uSpawnPulseCycles;
  uniform float uSpawnPulseProbability;
  uniform sampler2D uSpawnOrderTex;
  uniform int uSpawnOrderMode;
  uniform bool uSpawnEventEnabled;
  uniform float uSpawnEventTime;
  uniform float uSpawnEventCount;
  uniform float uSpawnEventSpeed;
  uniform float uSpawnEventSpread;
  uniform float uDragRate;
  uniform float uMaxSpeed;
  // Signal & time grammar (Phase AC): the curl field's evolution
  // speed (1 = legacy rate, an exact IEEE identity) and the age
  // curves aimed at the simulation itself. The passes suppress a
  // curve whose points are all 1 (identity) by clearing its
  // Enabled uniform, so a flat curve takes the legacy path.
  uniform float uCurlSpeed;
  uniform bool  uAgeCurveVelocityEnabled;
  uniform float uAgeCurveVelocity[5];
  uniform bool  uAgeCurveForceEnabled;
  uniform float uAgeCurveForce[5];
  uniform bool  uVortexEnabled;
  uniform float uVortexStrength;
  uniform float uVortexTilt;
  uniform bool  uWindEnabled;
  uniform float uWindStrength;
  uniform float uWindX;
  uniform float uWindY;
  uniform float uWindZ;
  uniform float uWindGust;
  // Wind volume (Phase AL): a placed sphere localising the wind
  // above with the light-style falloff. TS twin:
  // lib/gpgpuWindVolume.ts. Disabled = the block is skipped and
  // the pass is verbatim legacy.
  uniform bool  uWindVolumeEnabled;
  uniform vec3  uWindVolumePos;
  uniform float uWindVolumeRadius;
  uniform float uWindVolumeStrength;
  // Terrain slope flow (Phase AE): the derived gradient bake of
  // the live terrain (RG = unit downhill direction, B = slope
  // magnitude normalised by the field's own maximum). Resolved
  // CPU-side (enabled key AND terrain mesh on AND plane mode AND
  // texture ready), so a false uniform is the exact legacy path.
  uniform bool  uSlopeForceEnabled;
  uniform float uSlopeForceStrength;
  uniform sampler2D uSlopeTex;
  uniform float uSlopeExtent;
  // Terrain collider (Phase AI): the derived collider bake
  // (RG = 16-bit packed height, B/A = gradient components).
  // Resolved CPU-side like the slope force (enabled key AND
  // terrain mesh on AND plane mode AND texture ready), so a
  // false uniform is the exact legacy path.
  uniform bool  uTerrainColliderEnabled;
  uniform sampler2D uTerrainColliderTex;
  uniform float uTerrainExtent;
  uniform float uTerrainHeightWorld;
  uniform float uTerrainGradScale;
  uniform float uTerrainTexSize;
  uniform float uTerrainBounce;
  uniform float uTerrainFriction;
  // Named attributes + group gate (Phase AK): the static
  // attribute texture (lib/gpgpuAttributes.ts) in the global
  // texel layout. Resolved CPU-side (texture built AND a
  // velocity consumer active), so false uniforms are the exact
  // legacy path.
  uniform sampler2D uAttrTex;
  uniform bool  uAttrEnabled;
  uniform bool  uAttrForceEnabled;
  uniform int   uAttrForceSlot;
  uniform float uAttrForceAmount;
  uniform bool  uGroupEnabled;
  uniform int   uGroupSlot;
  uniform int   uGroupMode;
  uniform float uGroupLow;
  uniform float uGroupHigh;
  uniform int   uGroupTarget;
  uniform bool  uGroupInvert;
  uniform bool  uWellEnabled;
  uniform float uWellStrength;
  uniform float uWellSoftening;
  uniform float uWellOrbit;
  uniform int   uWellCount;
  uniform float uWellSpread;
  uniform bool  uElasticEnabled;
  uniform float uElasticStrength;
  uniform bool  uMagneticEnabled;
  uniform float uMagneticStrength;
  uniform float uMagneticBX;
  uniform float uMagneticBY;
  uniform float uMagneticBZ;
  uniform bool  uSphEnabled;
  uniform float uSphPressure;
  uniform float uSphViscosity;
  uniform float uSphRadius;
  uniform float uSphRestDensity;
  uniform float uSphSurfaceTension;
  uniform float uSphSurfaceSelectivity;
  // Grains (Phase AQ): DEM-style penalty contact + Coulomb
  // friction over the shared subsample neighbourhood. Disabled
  // is the exact legacy path (the block is skipped whole).
  uniform bool  uGrainsEnabled;
  uniform float uGrainsSize;
  uniform float uGrainsStiffness;
  uniform float uGrainsFriction;
  uniform float uGrainsCohesion;
  uniform float uGrainsRestitution;
  uniform float uGrainsRestDamping;
`;
const VEL_FRAG_PREAMBLE_GRAINS_SCAN = /* glsl */ `  // Neighbourhood scan (Phase 19): 0 = the AQ subsample above;
  // 1 = the complete scan over the whole position texture (the
  // Grains loops' candidate plan switches; SPH is untouched).
  uniform int   uGrainsNeighborhood;
`;
const VEL_FRAG_PREAMBLE_GRAINS_CELL = /* glsl */ `  // Cell sort (Phase 19 fix2): the complete neighbourhood's
  // fast path. uGrainsSortTex holds the pool sorted DESCENDING
  // by spatial cell key (the bitonic output order), built once
  // per frame from the frame-start positions by the passes;
  // uGrainsCellSort is true only on frames where that sort
  // actually ran — otherwise the Grains loops keep the
  // complete-scan fallback branch. The grid is resolved
  // CPU-side (grainsCellGrid in lib/gpgpuGrains.ts): cell size
  // >= grain diameter, every dim <= 256 so keys stay exact in
  // float32. TS twin: grainsNeighborsViaCellSearch there.
  uniform sampler2D uGrainsSortTex;
  uniform bool  uGrainsCellSort;
  uniform float uGrainsCellOrigin;
  uniform float uGrainsCellSize;
  uniform vec3  uGrainsCellDims;
  float grainsCellKeyAt(float idx) {
    vec2 uv = (vec2(mod(idx, uTexSizeF), floor(idx / uTexSizeF)) + 0.5) / uTexSizeF;
    return texture2D(uGrainsSortTex, uv).z;
  }
  // First index whose key is <= K in the descending order, or
  // the pool size when every key is greater.
  float grainsCellLowerBound(float K) {
    float total = uTexSizeF * uTexSizeF;
    float lo = 0.0;
    float hi = total;
    for (int s = 0; s < 24; s++) {
      if (lo >= hi) break;
      float mid = floor((lo + hi) * 0.5);
      if (grainsCellKeyAt(mid) > K) lo = mid + 1.0;
      else hi = mid;
    }
    return lo;
  }
  vec3 grainsCellOf(vec3 p) {
    return clamp(floor((p - uGrainsCellOrigin) / uGrainsCellSize), vec3(0.0), uGrainsCellDims - vec3(1.0));
  }
  float grainsCellKeyOf(vec3 cell) {
    return (cell.x * uGrainsCellDims.y + cell.y) * uGrainsCellDims.z + cell.z;
  }
`;
const VEL_FRAG_PREAMBLE_MID = /* glsl */ `  // Vellum (Phase AR): the pressure force + velocity damping
  // of the constraint solver (the projection itself lives in a
  // dedicated pass). uVellumEnabled false is the exact legacy
  // path — both blocks below are skipped whole. The pressure
  // reads the texel neighbours of uPosTex: right / up in grid
  // space (shell mode wraps x, like the projection pass).
  uniform bool  uVellumEnabled;
  uniform int   uVellumMode;
  uniform float uVellumPressure;
  uniform float uVellumDamping;
  // Rigid bodies (Phase AU): while the CPU rigid body solver is
  // bound, this pass writes the rigid velocity of the particle's
  // point on its body — body linear velocity + ω × (rotated
  // local offset) — converted to the velocity texture's units
  // (world / s ÷ 60, the position pass's integration scale).
  // Body texture rows: 0 = position + radius, 1 = quaternion,
  // 2 = linear velocity + sleep flag, 3 = angular velocity.
  // False (default) keeps every statement below verbatim.
  uniform bool  uRigidEnabled;
  uniform sampler2D uRigidCellTex;
  uniform sampler2D uRigidBodyTex;
  // Pyro (Phase AS): the particle-side temperature / buoyancy
  // solver. The temperature is a pure function of the normalised
  // age (derived below, next to ageNorm) — no new textures, no
  // new passes. uPyroEnabled false skips every Pyro block whole
  // and the curl modulation factor stays the literal 1.0, so the
  // disabled path is verbatim legacy.
  uniform bool  uPyroEnabled;
  uniform float uPyroTemperature;
  uniform float uPyroBuoyancy;
  uniform float uPyroCooling;
  uniform float uPyroDisturbance;
  uniform float uPyroDisturbanceHeat;
  uniform bool  uVFieldEnabled;
  uniform int   uVFieldType;
  uniform float uVFieldStrength;
  uniform float uVFieldScale;
  uniform bool  uSpringEnabled;
  uniform float uSpringStrength;
  uniform sampler2D uInitPosTex;
  uniform bool  uMorphEnabled;
  uniform sampler2D uMorphTex;
  uniform sampler2D uMorphNormalTex;
  uniform float uMorphObjNormalSpeed;
  uniform float uMorphKickStart;
  uniform bool  uAgeEnabled;
  uniform float uAgeMax;
  uniform float uMorphStrength;
  uniform float uMorphOrbitSpeed;
  uniform float uMorphReplicaPhaseGain;
  // Replica independent simulation (Phase W2): per-stack field
  // seed / clock offsets (zero in the shared path, where they are
  // exact neutrals) and the stack-mode remap of this stack's
  // texels onto the global layout for the textures that live
  // there (morph targets / normals / initial positions).
  uniform vec3  uReplicaSeedOffset;
  uniform float uReplicaTimeOffset;
  uniform float uStackMode;
  uniform float uStackGlobalStart;
  uniform float uStackGlobalTexSizeF;
  uniform float uSpeed;
  uniform bool  uSdfEnabled;
  uniform int   uSdfShape;
  uniform float uSdfX;
  uniform float uSdfY;
  uniform float uSdfZ;
  uniform float uSdfSize;
  uniform float uSdfBounce;
  // Mesh SDF collider (Phase BY): the baked signed-distance grid
  // of the imported OBJ mesh (lib/meshSdfCollider.ts), R16F 3D
  // texture holding NORMALISED distances. Resolved CPU-side
  // (enabled key AND bake complete), so a false uniform is the
  // exact legacy path. uMeshSdfOrigin / uMeshSdfDomainWorld map
  // world → texture space; uMeshSdfScale is the morph world
  // scale W (normalised distance × W = world distance).
  uniform bool  uMeshSdfEnabled;
  uniform sampler3D uMeshSdfTex;
  uniform vec3  uMeshSdfOrigin;
  uniform float uMeshSdfDomainWorld;
  uniform float uMeshSdfScale;
  uniform float uMeshSdfVoxelWorld;
  uniform float uMeshSdfBounce;
  uniform float uMeshSdfFriction;
  // Multi-body mesh SDF: up to 4 bodies packed as a 2x2 atlas in
  // the SAME uMeshSdfTex slot (no extra sampler). Guarded by
  // uMeshSdfMultiEnabled; when false the arrays are never read
  // and the single-body path above is exact.
  uniform bool  uMeshSdfMultiEnabled;
  uniform int   uMeshSdfBodyCount;
  uniform vec3  uMeshSdfBodyOrigin[4];
  uniform float uMeshSdfBodyDomain[4];
  uniform float uMeshSdfBodyScale[4];
  uniform float uMeshSdfBodyVoxel[4];
  uniform vec2  uMeshSdfBodyCell[4];
  uniform float uMeshSdfBodyBounce[4];
  uniform float uMeshSdfBodyFriction[4];
  uniform bool  uFloorEnabled;
  uniform float uFloorY;
  uniform float uFloorBounce;
  uniform bool  uMouseEnabled;
  uniform vec3  uMousePos;
  uniform float uMouseStrength;
  uniform float uMouseRadius;
  uniform int   uMouseMode;
  uniform float uMousePaintRate;
  // Multi-touch interference (Phase AO): world positions of all
  // tracked pointers (index 0 = the primary, same value as
  // uMousePos). uMouseCount stays 0 unless the CPU side resolved
  // multi-touch on, which keeps the block below inert and the
  // legacy path bit-identical.
  uniform vec3  uMousePosMulti[4];
  uniform int   uMouseCount;
  uniform bool  uFluidEnabled;
  uniform sampler2D uFluidTex;
  uniform float uFluidInfluence;
  uniform float uFluidScale;
  // FLIP layer (Phase AT): uFlipBaseTex carries this frame's
  // composite grid velocity BEFORE the pressure projection, so
  // the pass can form the FLIP increment (projected - base)
  // against uFluidTex (the projected field). uFlipEnabled is
  // only ever true together with uFluidEnabled, and only the
  // CPU side's FLIP field pipeline sets it — off, the fluid
  // block below is the legacy external-force sample verbatim.
  uniform bool  uFlipEnabled;
  uniform sampler2D uFlipBaseTex;
  uniform float uFlipBlend;
  uniform float uFlipTransfer;
  // Pyro grid coupling (Phase CB): G2P transfer from the grid
  // solver's atlas fields, in the FLIP pattern but on all three
  // components (the grid solves y motion too, unlike the 2.5D
  // FLIP field). uPyroGridCouple is only ever true while the
  // grid is enabled, stepped, and its blend key is above 0 —
  // set by applyPyroGridCoupleUniforms on the CPU side; off,
  // the block in the main tail never runs. The atlas sampling
  // and the world->grid mapping are the grid solver's own
  // shared chunks (PYRO_GRID_*), not a second copy.
  uniform bool  uPyroGridCouple;
  uniform sampler2D uPyroGridVelTex;
  uniform sampler2D uPyroGridBaseTex;
  uniform float uPyroGridBlend;
  uniform float uPyroGridTransfer;
  uniform float uPyroGridVelScale;
  ${PYRO_GRID_UNIFORMS}
  ${PYRO_GRID_SAMPLING}
  ${PYRO_GRID_WORLD}
`;
const VEL_FRAG_PREAMBLE_FLIP3D = /* glsl */ `  // FLIP 3D coupling (Phase 19 stage 2): G2P transfer from the
  // atlas-packed 3D FLIP solver, in the same PIC/FLIP pattern
  // as the Pyro coupling above but with its OWN atlas uniforms
  // (the two grids may run at different resolutions in the same
  // pass, so the shared uGridN family cannot serve both).
  // uFlip3dCouple is only ever true while the FLIP mode is
  // '3d', the solver has stepped, and the couple fill ran — set
  // by applyFlip3dCoupleUniforms; off, the block in the main
  // tail never runs.
  uniform bool  uFlip3dCouple;
  uniform float uFlip3dBlend;
  uniform float uFlip3dTransfer;
  uniform float uFlip3dVelScale;
  uniform vec4  uFlip3dBounds;
  uniform float uFlip3dGridN;
  uniform vec2  uFlip3dAtlasSize;
  uniform vec2  uFlip3dAtlasTiles;
  // Atlas merge (案B): the projected and base fields live in
  // ONE merged atlas bound through the (otherwise dead) 2D
  // FLIP slot uFlipBaseTex — Vel in the first tile half, Base
  // offset by uFlip3dBaseTileOffset tiles (the single-layout
  // tile capacity, cols x rows). The offset enters ONLY here,
  // in the UV generation layer: grid-space clamp / floor /
  // fraction are settled before it, so the interpolation
  // weights and the domain fade keep their meaning, and the
  // manual trilinear path and the hardware path share the
  // same transform.
  uniform float uFlip3dBaseTileOffset;
  uniform bool  uFlip3dManualTrilinear;
  vec2 flip3dUvOfCell(vec3 cell, float zOff) {
    float z = cell.z + zOff;
    vec2 tile = vec2(mod(z, uFlip3dAtlasTiles.x), floor(z / uFlip3dAtlasTiles.x));
    return (tile * uFlip3dGridN + cell.xy + 0.5) / uFlip3dAtlasSize;
  }
  vec4 flip3dFetch(sampler2D tex, vec3 cell, float zOff) {
    vec3 c = clamp(cell, vec3(0.0), vec3(uFlip3dGridN - 1.0));
    return texture2D(tex, flip3dUvOfCell(c, zOff));
  }
  vec4 flip3dSample(sampler2D tex, vec3 p, float zOff) {
    vec3 pc = clamp(p, vec3(0.0), vec3(uFlip3dGridN - 1.0));
    vec3 b = floor(pc);
    vec3 f = pc - b;
    if (uFlip3dManualTrilinear) {
      vec4 c000 = flip3dFetch(tex, b, zOff);
      vec4 c100 = flip3dFetch(tex, b + vec3(1.0, 0.0, 0.0), zOff);
      vec4 c010 = flip3dFetch(tex, b + vec3(0.0, 1.0, 0.0), zOff);
      vec4 c110 = flip3dFetch(tex, b + vec3(1.0, 1.0, 0.0), zOff);
      vec4 c001 = flip3dFetch(tex, b + vec3(0.0, 0.0, 1.0), zOff);
      vec4 c101 = flip3dFetch(tex, b + vec3(1.0, 0.0, 1.0), zOff);
      vec4 c011 = flip3dFetch(tex, b + vec3(0.0, 1.0, 1.0), zOff);
      vec4 c111 = flip3dFetch(tex, b + vec3(1.0, 1.0, 1.0), zOff);
      return mix(mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y),
                 mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y), f.z);
    }
    float z1 = min(b.z + 1.0, uFlip3dGridN - 1.0);
    vec2 tile0 = vec2(mod(b.z + zOff, uFlip3dAtlasTiles.x), floor((b.z + zOff) / uFlip3dAtlasTiles.x));
    vec2 tile1 = vec2(mod(z1 + zOff, uFlip3dAtlasTiles.x), floor((z1 + zOff) / uFlip3dAtlasTiles.x));
    vec2 xy = pc.xy + 0.5;
    vec4 s0 = texture2D(tex, (tile0 * uFlip3dGridN + xy) / uFlip3dAtlasSize);
    vec4 s1 = texture2D(tex, (tile1 * uFlip3dGridN + xy) / uFlip3dAtlasSize);
    return mix(s0, s1, f.z);
  }
  vec3 flip3dCellOfWorld(vec3 worldPos) {
    return ((worldPos - uFlip3dBounds.xyz) / (2.0 * uFlip3dBounds.w) + 0.5) * uFlip3dGridN - 0.5;
  }
  float flip3dDomainFade(vec3 cellPos) {
    vec3 d = min(cellPos, vec3(uFlip3dGridN - 1.0) - cellPos);
    float m = min(d.x, min(d.y, d.z));
    return clamp(m + 0.5, 0.0, 1.0);
  }
`;
const VEL_FRAG_PREAMBLE_AUDIO_SWIRL = /* glsl */ `  // Audio swirl (Golden Showcase GS-01, candidate E): the
  // tangential carrier of the composed audio blast —
  // uAudioSwirl = blast x gpgpuAudioSwirl, resolved on the
  // CPU side (components/gpgpuExecutionRouting.ts). One
  // float, no sampler: the texture-unit count is unchanged.
  uniform float uAudioSwirl;
`;
const VEL_FRAG_PREAMBLE_SPAWN_KIN = /* glsl */ `  // Same-system spawn (SPAWN stage 2): the frame drive's
  // birth-velocity supply (lib/gpgpuSpawnKinDrive.ts) —
  // xyz the child's velocity, w the birth flag (1 on the
  // one step the birth applies).
  uniform sampler2D uSpawnKinBirthVelTex;
  uniform bool uSpawnKinBirthEnabled;
`;
const VEL_FRAG_PREAMBLE_CROWD_BEHAVIOR = /* glsl */ `  // Crowd behaviour (CROWD-BEHAVIOR stage 2): the
  // per-particle multipliers for the particle-life
  // behaviour terms — rgb = (pursue, evade, meander)
  // scales (state strengths x individual variation),
  // baked over the attribute data by
  // lib/gpgpuCrowdBehavior.ts.
  uniform sampler2D uCrowdBehaviorTex;
`;
const VEL_FRAG_PREAMBLE_OCEAN = /* glsl */ `  // Ocean live supply (OCEAN stage 2): the per-frame
  // height / surface-flow texture (lib/gpgpuOcean.ts
  // buildOceanTextureData) — R height, G flow x, B flow z.
  // One sampler, paid for by the spawn-order give-back
  // (and the slope give-back in combination —
  // velocitySlopeSamplerReturned counts it as an addition).
  uniform sampler2D uOceanTex;
  uniform float uOceanExtent;
  uniform float uOceanBuoyancy;
`;
const VEL_FRAG_PREAMBLE_NBODY_PHYSICS = /* glsl */ `  // GS-19 physics mode (N-Body): the acceleration carrier
  // the acceleration pass fills (both step generations in
  // ONE doubled-width texture; uNBodyAccelCurSide selects
  // the current step's half — see
  // components/gpgpuShaderSimulationNBodyPhysics). One
  // sampler, paid for by the spawn-order give-back (this
  // variant joins that predicate's set, and the slope
  // give-back counts it as an addition in combination).
  // uNBodyPhysicsActive is the runtime gate: true only
  // while the acceleration pass stands behind the material
  // (the main pool); replica stacks keep it false and the
  // force chunk runs its legacy sampled form.
  // uNBodyPhysicsFirstStep gates the completion term on
  // the seeding step, which has no previous acceleration.
  uniform sampler2D uNBodyAccelTex;
  uniform float uNBodyAccelCurSide;
  uniform bool  uNBodyPhysicsActive;
  uniform bool  uNBodyPhysicsFirstStep;
`;
const VEL_FRAG_PREAMBLE_FLOW = /* glsl */ `  // Optical flow (GS-07 premise work): the media flow field
  // supplied through lib/mapSourceSupply ('flow-field') —
  // RG = unit direction in world XY, B = speed normalised by
  // the supply's encoding max, the terrain slope bake's
  // encoding discipline. The image plane spans
  // [-uFlowExtent, +uFlowExtent] in world XY.
  uniform bool  uFlowForceEnabled;
  uniform float uFlowForceStrength;
  uniform sampler2D uFlowTex;
  uniform float uFlowExtent;
`;
const VEL_FRAG_PREAMBLE_STEERING = /* glsl */ `  // Crowd steering (Phase 20 stage 2): the uniform set of the
  // 'steer-seek' force chunk — the GPU twin of lib/steering.ts
  // (seek / arrive / path following / two-state switching).
  // Mode ids: 0 seek, 1 arrive, 2 path, 3 state. The path is a
  // fixed 8-point uniform array (STEERING_PATH_MAX in
  // lib/steering.ts); PathCount 0 leaves the path mode inert.
  uniform bool  uSteerSeekEnabled;
  uniform int   uSteerSeekMode;
  uniform float uSteerSeekStrength;
  uniform float uSteerSeekMaxSpeed;
  uniform float uSteerSeekMaxForce;
  uniform vec3  uSteerSeekTarget;
  uniform vec3  uSteerSeekTarget1;
  uniform float uSteerSeekSlowingRadius;
  uniform int   uSteerSeekStateSlot;
  uniform float uSteerSeekStateThreshold;
  uniform vec3  uSteerSeekPath[8];
  uniform int   uSteerSeekPathCount;
  uniform float uSteerSeekPathLookAhead;
  uniform float uSteerSeekPathRadius;
`;
const VEL_FRAG_PREAMBLE_CROWD = /* glsl */ `  // Crowd state machine + lanes (Round 84 gap 2, stage 1):
  // the uniform set of the crowd variant of the 'steer-seek'
  // force chunk — the GPU twin of the crowd section of
  // lib/steering.ts (crowdStateFor / crowdLaneIndex /
  // crowdLaneCenterOffset / crowdLaneLookAhead /
  // crowdLateralDir). Spliced in only behind this option, in
  // the Phase 19 manner. AvoidRange 0 = the Phase 15 fallback
  // (1.5 * SDF size) resolved in the chunk; IdleRadius 0 = the
  // steer slowing radius; AvoidStrength is resolved on the CPU
  // (crowdAvoidStrength: the steer-avoid key while positive,
  // else 1).
  uniform float uCrowdAvoidRange;
  uniform float uCrowdAvoidHysteresis;
  uniform float uCrowdAvoidStrength;
  uniform float uCrowdIdleSpeed;
  uniform float uCrowdIdleSpeedOut;
  uniform float uCrowdIdleRadius;
  uniform float uCrowdIdleDamping;
  uniform int   uCrowdLaneCount;
  uniform float uCrowdLaneWidth;
  uniform float uCrowdLaneOffset;
  uniform float uCrowdLaneLateralGain;
  uniform float uCrowdLaneLookAheadScale;
  // Multi-obstacle stage: while true the crowd chunk also
  // evaluates the mesh SDF colliders as obstacles (the atlas
  // bodies / the single mesh body, over the already-bound
  // uMeshSdfTex — no new sampler). False = the analytic
  // primitive only, the Gate 43 behaviour.
  uniform bool  uCrowdMultiObstacleEnabled;
`;
const VEL_FRAG_PREAMBLE_RULE_LIVE = /* glsl */ `  // Live particle rules (Grammar 2.0 stage 1, slice 1A): the
  // rule evaluation pass's output texture (lib/
  // gpgpuParticleRulesLive.ts, components/gpgpuRuleEvalPass.ts).
  // Spliced in only behind this option, in the Phase 19
  // manner — the default preamble stays byte-identical. The
  // enabled flag is resolved CPU-side (REP texture exists AND
  // a consumed live action exists), so a false uniform keeps
  // the exact legacy path even in this variant string.
  uniform sampler2D uRuleLiveTex;
  uniform bool  uRuleLiveEnabled;
`;
const VEL_FRAG_PREAMBLE_RULE_LIVE_RETURNED = /* glsl */ `  // Live particle rules — returned (B-REM-4 plan 4'):
  // the rule evaluation pass does not stand for this
  // configuration (no consumed live action), so no REP
  // texture exists, uRuleLiveEnabled resolves false, and
  // the live segment below runs its gates-at-1.0 form —
  // the uRuleLiveTex sampler is returned. The enabled
  // flag itself stays declared (it is not a sampler).
  uniform bool  uRuleLiveEnabled;
`;
const VEL_FRAG_PREAMBLE_MERGED = /* glsl */ `  // Merged supply (Grammar 2.0 stage 2, texture-unit
  // follow-up): ONE sampler serves both the live aggregate
  // and the column data — the REP's taller target carries
  // the live square in its bottom texSize rows and the
  // column data in the strip above (lib/gpgpuMergedSupply.ts,
  // components/gpgpuRuleEvalPass.ts blitColumn). Spliced in
  // only while the merged supply stands (REP + column supply
  // both present), INSTEAD of the live and column preamble
  // chunks; the spawn-order give-back applies as in both
  // parent variants, so the program measures 16 units where
  // the unmerged pair measured 17. uColWidth stays: the
  // merged fetch remaps the column layout's linear texel
  // index into the strip.
  uniform sampler2D uMergedTex;
  uniform float uMergedTexHeight;
  uniform float uColWidth;
  uniform bool  uRuleLiveEnabled;
`;
const VEL_FRAG_PREAMBLE_RULE_VEL_FX = /* glsl */ `  // Rule velocity effects (action vocabulary expansion,
  // GPU consumption stage): the velocity-effects pass's
  // output, carried on ONE texture (components/
  // gpgpuRuleVelEffectsPass.ts): the carrier is texSize
  // wide and 3 * texSize tall — the bottom third is part A
  // (velScale, velCap, alignAmount, poseSize), the middle
  // third is part B (alignDir.xyz, poseAlign), the top
  // third is part C (randAmount, randStreamHi, randStreamLo,
  // 0) — so the three logical effect textures ride a single
  // sampler (ETC-SAMPLER R1,
  // the merged-supply atlas form). Spliced in only behind
  // this option, in the Phase 19 manner — the default
  // preamble stays byte-identical. TEXTURE-UNIT ACCOUNTING:
  // this variant spends the one carrier sampler and gives
  // TWO units back — the spawn-order unit (R2 stage 1,
  // shared with the live variant, which always stands
  // alongside: an fx rule is a live rule) and the slope
  // unit (R2 stage 2: the slope declaration is returned
  // below and the slope force derives its vector from the
  // collider bake — see VEL_FRAG_FORCE_SLOPE_DERIVED in
  // the main-forces module). Every combination this
  // variant stands in therefore stays at the 16-unit
  // floor; combined with the flow variant the count would
  // still reach 17, so the resolution drops this variant
  // while the flow force stands on a <=16-unit GPU
  // (ETC-SAMPLER R4 — lib/gpgpuRuleVelEffects.ts).
  uniform sampler2D uRuleVelFxTex;
  uniform bool  uRuleVelFxEnabled;
  // The twin's deterministic rand stream, mirrored in uint
  // (RULE-RANDOM-GPU): the hash core is bit-exact with
  // ruleRandHash in lib/gpgpuParticleRulesLive.ts — the
  // flip3d reseed mirror's discipline (Math.imul is uint
  // multiply modulo 2^32) — and only the final [0, 1)
  // conversion runs at shader precision. The direction
  // mirrors ruleRandDirection: the hash components mapped
  // to [-1, 1), normalised, with the same (0, 1, 0)
  // fallback for a degenerate draw.
float kaloRuleRandHash(uint index, uint stream, uint component) {
  uint h = index ^ stream ^ (component * 0x9E3779B1u);
  h = (h ^ (h >> 15u)) * 0x85EBCA6Bu;
  h ^= h >> 13u;
  h *= 0xC2B2AE35u;
  h ^= h >> 16u;
  return float(h) * (1.0 / 4294967296.0);
}
vec3 kaloRuleRandDirection(uint index, uint stream) {
  vec3 d = vec3(
    kaloRuleRandHash(index, stream, 0u) * 2.0 - 1.0,
    kaloRuleRandHash(index, stream, 1u) * 2.0 - 1.0,
    kaloRuleRandHash(index, stream, 2u) * 2.0 - 1.0);
  float l = length(d);
  if (!(l > 1e-6)) return vec3(0.0, 1.0, 0.0);
  return d / l;
}
`;
const VEL_FRAG_PREAMBLE_SPAWN_ALLOC = /* glsl */ `  // Spawn allocator (Grammar 2.0 stage 2, slice E2): the
  // gate's effective rate (the absolute rate's fraction
  // equivalent, or the legacy fraction) and the envelope
  // clock the threshold runs on — accumulated CPU-side by
  // advanceSpawnEnvelopeClock in lib/gpgpuSpawnAllocator.ts;
  // with the envelope disabled the clock IS uSpawnTime.
  // Spliced in only behind this option — the default
  // preamble stays byte-identical.
  uniform float uSpawnRateEff;
  uniform float uSpawnClockTime;
  uniform float uSpawnClockPrev;
`;
const VEL_FRAG_PREAMBLE_SPAWN_EVENT_DEMAND = /* glsl */ `  // Spawn event demand (Layer 1 WP4, phase C): the
  // cumulative authored-event demand due at uSpawnTime and
  // at uSpawnTime - uDelta, resolved CPU-side
  // (spawnEventDemandDueBy over the authored list in
  // lib/gpgpuSpawnAllocator.ts) as fractions of the pool.
  // The gate line gains the due fraction, so a firing event
  // releases its demand of parked slots in gate-value order
  // — the same particles the position pass activates through
  // its respawn block. Floats only: no sampler is spent.
  // Spliced in only behind this option — the default
  // preamble stays byte-identical.
  uniform float uSpawnEventDueFrac;
  uniform float uSpawnEventDuePrevFrac;
`;
const VEL_FRAG_PREAMBLE_EMITTER_VEL = /* glsl */ `  // Emitter initial velocity (Grammar 2.0 stage 2, slice
  // E2): the directed port's authored base direction (the
  // CPU-normalised axis from resolveEmitterBaseDirection in
  // lib/gpgpuEmitter.ts), speed and spread. Consumed by
  // kaloEmitterVelocity in the helpers and the activation
  // segment in the main forces head. Spliced in only behind
  // this option — the default preamble stays byte-identical.
  uniform vec3  uEmitterVelDir;
  uniform float uEmitterVelSpeed;
  uniform float uEmitterVelSpread;
`;
const VEL_FRAG_PREAMBLE_EMITTER_LIST = /* glsl */ `  // Emitter list (Layer 1 WP4, phase D3): the emitters
  // section of the shared column texture (lib/
  // gpgpuEmitterList.ts: the section base and the packed
  // element count, supplied from getColumnSupply like the
  // position pass's pair of the same names). Consumed by
  // kaloEmitterVelocityList in the helpers and the
  // activation segment in the main forces head. Spliced in
  // only behind this option — the default preamble stays
  // byte-identical.
  uniform float uEmittersBase;
  uniform int   uEmitterCount;
`;
const VEL_FRAG_PREAMBLE_COLUMN = /* glsl */ `  // Column-data texture (Grammar 2.0 stage 2, B1/B2): ONE
  // RGBA float texture carries every column-shaped supply
  // (field instances / layers from B1, path headers / points
  // from B2; later slices append their own sections), laid
  // out by the CPU-side allocator (lib/gpgpuFieldInstances.ts
  // / lib/gpgpuPathAssets.ts) and addressed in texel units
  // through the section base uniforms of the consuming
  // variants below. Spliced in once, behind either consuming
  // option, in the Phase 19 manner — the default preamble
  // stays byte-identical. A variant carrying this sampler
  // gives the spawn-order unit back (see the note at
  // VEL_FRAG_SPAWN_ORDER_DECL_STOCK), so the program stays
  // inside the 16-unit floor.
  uniform sampler2D uColTex;
  uniform float uColWidth;
  uniform float uColHeight;
`;
const VEL_FRAG_PREAMBLE_FIELDS = /* glsl */ `  // Field instances (Grammar 2.0 stage 2, B1):
  // uFieldLayerAttrEnabled is resolved CPU-side (attribute
  // texture present AND a layer naming a slot has members),
  // so a false uniform keeps the layer weight unmodulated
  // inside this variant string.
  uniform float uColFieldsBase;
  uniform float uColLayersBase;
  uniform int   uFieldInstanceCount;
  uniform bool  uFieldLayerAttrEnabled;
`;
const VEL_FRAG_PREAMBLE_FIELDS_EXT = /* glsl */ `  // Field instances, extended grammar (Layer 1 WP5 phase D):
  // the extension sections' bases over the same column
  // texture, and the gates' attribute discipline —
  // uFieldExtAttrEnabled is resolved CPU-side (attribute
  // texture present AND the extension standing), so a false
  // uniform keeps every group gate fully open inside this
  // variant string. Floats / bool only — no sampler is
  // spent. Spliced in only behind the fieldExt option, after
  // the B1 field set.
  uniform float uColFieldExtBase;
  uniform float uColLayerExtBase;
  uniform bool  uFieldExtAttrEnabled;
`;
const VEL_FRAG_PREAMBLE_PATHS = /* glsl */ `  // Path assets (Grammar 2.0 stage 2, B2): the path headers
  // and point lists of lib/gpgpuPathAssets.ts, addressed over
  // the shared column texture above. uPathAssetSlot is the
  // resolved selection slot (-1 = every particle follows
  // path 0). Spliced in only behind this option, in the
  // Phase 19 manner — the default preamble stays
  // byte-identical.
  uniform float uColPathsBase;
  uniform float uColPathHeadersBase;
  uniform int   uPathAssetCount;
  uniform int   uPathAssetSlot;
`;
const VEL_FRAG_PREAMBLE_PATH_FOLLOW = /* glsl */ `  // Path follow (PATH-FOLLOW): the main pool's own follow
  // force over the shared column texture's path sections —
  // the enable + strength + the CPU-resolved selection
  // (index, per-path speed, look-ahead = speed x 0.25 s),
  // and the attachment hold's set (enable, spring strength,
  // the two attribute slots carrying the state, resolved by
  // name in lib/gpgpuPathFollow.ts). Floats / bools / ints
  // only — the sampler is the shared column texture above,
  // whose give-back this variant shares. Spliced in only
  // behind this option, after the B2 path set — the default
  // preamble stays byte-identical.
  uniform bool  uPathFollowEnabled;
  uniform float uPathFollowStrength;
  uniform float uPathFollowSpeed;
  uniform int   uPathFollowIndex;
  uniform float uPathFollowLookAhead;
  uniform bool  uPathFollowAttachEnabled;
  uniform float uPathFollowAttachStrength;
  uniform float uPathFollowAttachRadius;
  uniform float uPathFollowAttachRelease;
  uniform int   uPathFollowAttachArcSlot;
  uniform int   uPathFollowAttachPathSlot;
`;
const VEL_FRAG_PREAMBLE_REL_DRAG = /* glsl */ `  // Relative-velocity drag (Grammar 2.0 stage 2, B3): the
  // wind velocity vector (legacy wind direction keys at the
  // new key's velocity-unit magnitude, resolved CPU-side in
  // lib/gpgpuSpeedDragSpin.ts), the relaxation rate (1/s) and
  // the attribute slot multiplying the rate per particle
  // (-1 = no modulation). Floats only — no sampler is spent,
  // so the variant stays inside the 16-unit floor without a
  // give-back. Spliced in only behind this option — the
  // default preamble stays byte-identical.
  uniform vec3  uRelDragWindVel;
  uniform float uRelDragRate;
  uniform int   uRelDragSlot;
`;
const VEL_FRAG_PREAMBLE_WIND_MASS = /* glsl */ `  // Wind mass / size link (XP §3, unit xp3-wind-mass): the
  // attribute slot multiplying the wind's effect per particle
  // (-1 = no modulation). One int uniform only — no sampler
  // is spent, so the variant stays inside the 16-unit floor
  // without a give-back. Spliced in only behind this option —
  // the default preamble stays byte-identical.
  uniform int   uWindMassSlot;
`;
const VEL_FRAG_PREAMBLE_DEPTH_COLLISION = /* glsl */ `  // Scene depth collider (UE5 #12, unit
  // ue5-12-depth-collision): the captured scene depth and
  // its camera pair (lib/sceneDepth.ts), read by the tail's
  // depth response block. Spliced in only behind this
  // option — the default preamble stays byte-identical and
  // no sampler is spent.
  uniform sampler2D uDepthTex;
  uniform mat4      uDepthViewProjection;
  uniform mat4      uDepthInvViewProjection;
  uniform vec3      uDepthCameraPosition;
  uniform vec2      uDepthTexSize;
  uniform bool      uDepthCollisionLive;
  uniform float     uDepthCollisionBounce;
  uniform float     uDepthCollisionFriction;
  uniform float     uDepthCollisionMargin;
`;
const VEL_FRAG_PREAMBLE_GROUP_FORCE = /* glsl */ `  // Group force house (unit U2-2): the declared
  // group-relation forces over the Particle Life species
  // identity — the enable flag, the strength / radius /
  // collide-strength scalars and the two stride-6 pair
  // tables (weights and collide flags). Floats and float
  // arrays only — no sampler is spent, so the variant
  // stays inside the 16-unit floor without a give-back.
  // Spliced in only behind this option — the default
  // preamble stays byte-identical.
  uniform float uGroupForceEnabled;
  uniform float uGroupForceStrength;
  uniform float uGroupForceRadius;
  uniform float uGroupForceCollideStrength;
  uniform float uGroupForceMatrix[36];
  uniform float uGroupForceCollide[36];
`;
const VEL_FRAG_PREAMBLE_STICK = /* glsl */ `  // SDF stick (U1-7, unit u1-7-stick): the stick state
  // texture (anchor + remaining hold, lib/gpgpuStick.ts),
  // read by the tail's hold override. Spliced in only
  // behind this option — the default preamble stays
  // byte-identical and no sampler is spent.
  uniform sampler2D uStickTex;
  uniform bool      uStickEnabled;
`;
const VEL_FRAG_PREAMBLE_SHAPE_COLLISION = /* glsl */ `  // Shape collision (unit U3-5, lib/gpgpuShapeCollision.ts):
  // shaped particles (sphere / capsule) collide with each
  // other — the enable flag, the restitution / friction
  // scalars, the shape count and the two 8-entry shape
  // tables (params = kind / radius / halfLength / bandEnd,
  // axes = the definition's local axis). Floats and float
  // arrays only — no sampler is spent (the candidate walk
  // reuses the Grains cell sort's sampler and helpers,
  // spliced alongside this set). Spliced in only behind
  // this option — the default preamble stays byte-identical.
  uniform float uShapeCollisionEnabled;
  uniform float uShapeCollisionRestitution;
  uniform float uShapeCollisionFriction;
  uniform float uShapeCollisionCount;
  uniform vec4 uShapeCollisionShapes[8];
  uniform vec4 uShapeCollisionAxes[8];
  float scHash11(float n) {
    vec3 p3 = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yxz + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  // The shape draw (dedicated channel 5.13 / 91.7; the
  // species channels 3.71 / 17.17 are NOT used here).
  // Returns the shape slot or -1 (a point particle).
  int scShapeIndex(float idx) {
    float h = scHash11(idx * 5.13 + 91.7);
    for (int i = 0; i < 8; i++) {
      if (float(i) >= uShapeCollisionCount) break;
      if (h < uShapeCollisionShapes[i].w) return i;
    }
    return -1;
  }
  // The deterministic birth basis (channels 7.77 / 31.3 and
  // 9.31 / 57.57), formula-for-formula with the CPU twin
  // (shapeCollisionBasis in lib/gpgpuShapeCollision.ts).
  mat3 scBasis(float idx) {
    float h1 = scHash11(idx * 7.77 + 31.3);
    float h2 = scHash11(idx * 9.31 + 57.57);
    float th = h1 * 6.28318530718;
    float z = h2 * 2.0 - 1.0;
    float r = sqrt(max(0.0, 1.0 - z * z));
    vec3 a = vec3(r * cos(th), r * sin(th), z);
    vec3 helper = abs(a.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 b = normalize(cross(a, helper));
    vec3 c = cross(b, a);
    return mat3(a, b, c);
  }
  vec3 scWorldAxis(float idx, int slot) {
    return scBasis(idx) * uShapeCollisionAxes[slot].xyz;
  }
  float scSupport(int slot) {
    vec4 p = uShapeCollisionShapes[slot];
    return p.y + (p.x > 0.5 ? p.z : 0.0);
  }
  // Closest points between two segments (the CPU twin's
  // clamped formulation; degenerate segments are points).
  void scClosestSegSeg(vec3 p1, vec3 q1, vec3 p2, vec3 q2, out vec3 c1, out vec3 c2) {
    vec3 d1 = q1 - p1;
    vec3 d2 = q2 - p2;
    vec3 r = p1 - p2;
    float a = dot(d1, d1);
    float e = dot(d2, d2);
    float f = dot(d2, r);
    float s = 0.0;
    float t = 0.0;
    if (a <= 0.000000000001 && e <= 0.000000000001) {
      s = 0.0; t = 0.0;
    } else if (a <= 0.000000000001) {
      s = 0.0; t = clamp(f / e, 0.0, 1.0);
    } else {
      float c = dot(d1, r);
      if (e <= 0.000000000001) {
        t = 0.0; s = clamp(-c / a, 0.0, 1.0);
      } else {
        float b = dot(d1, d2);
        float denom = a * e - b * b;
        s = denom > 0.000000000001 ? clamp((b * f - c * e) / denom, 0.0, 1.0) : 0.0;
        t = (b * s + f) / e;
        if (t < 0.0) { t = 0.0; s = clamp(-c / a, 0.0, 1.0); }
        else if (t > 1.0) { t = 1.0; s = clamp((b - c) / a, 0.0, 1.0); }
      }
    }
    c1 = p1 + d1 * s;
    c2 = p2 + d2 * t;
  }
  // The geometry contract for one pair (A = self): writes
  // the A->B unit normal and the penetration depth and
  // returns true while the surfaces overlap. Degenerate
  // centres take A's axis, or +Y when that is zero too.
  bool scContact(vec3 cA, int sA, float idxA, vec3 cB, int sB, float idxB, out vec3 nrm, out float pen) {
    vec3 axA = scWorldAxis(idxA, sA);
    vec3 axB = scWorldAxis(idxB, sB);
    vec4 pA = uShapeCollisionShapes[sA];
    vec4 pB = uShapeCollisionShapes[sB];
    vec3 a1 = pA.x > 0.5 ? cA - axA * pA.z : cA;
    vec3 a2 = pA.x > 0.5 ? cA + axA * pA.z : cA;
    vec3 b1 = pB.x > 0.5 ? cB - axB * pB.z : cB;
    vec3 b2 = pB.x > 0.5 ? cB + axB * pB.z : cB;
    vec3 c1; vec3 c2;
    scClosestSegSeg(a1, a2, b1, b2, c1, c2);
    vec3 d = c2 - c1;
    float len = length(d);
    if (len > 0.000000001) {
      nrm = d / len;
    } else if (dot(abs(axA), vec3(1.0)) > 0.000000001) {
      nrm = normalize(axA);
    } else {
      nrm = vec3(0.0, 1.0, 0.0);
    }
    float dist = len - (pA.y + pB.y);
    pen = max(0.0, -dist);
    return dist < 0.0;
  }
`;
const VEL_FRAG_PREAMBLE_TARGET_SPEED = /* glsl */ `  // Target speed (Grammar 2.0 stage 2, B3): the tail's
  // final magnitude setting — the target (velocity units),
  // the per-step approach blend (1 = hard set) and the
  // attribute slot multiplying the target per particle
  // (-1 = no modulation). Floats only, like the drag set
  // above. Spliced in only behind this option — the default
  // preamble stays byte-identical.
  uniform float uTargetSpeed;
  uniform float uTargetSpeedBlend;
  uniform int   uTargetSpeedSlot;
`;
// Age free curves (Grammar 2.0 stage 2, B4): the velocity /
// force targets' free-curve uniform sets + evaluation
// functions, generated per target by lib/gpgpuAgeFreeCurves.ts
// (the attractor-unit generator's discipline). Float arrays
// only — no sampler is spent. Spliced in only behind their
// options — the default preamble stays byte-identical.
const VEL_FRAG_PREAMBLE_AGE_FREE_VELOCITY = ageFreeEvalGlsl('velocity');
const VEL_FRAG_PREAMBLE_AGE_FREE_FORCE = ageFreeEvalGlsl('force');
const VEL_FRAG_PREAMBLE_AKINCI = /* glsl */ `  // Surface tension, Akinci form (Phase 24): the strength of
  // the two-term model accumulated inside the SPH sample loop
  // (sphAkinci variant of the SPH/Grains chunk). Spliced in
  // only behind this option, in the Phase 19 manner — the
  // stock preamble carries no trace of it.
  uniform float uSphSurfaceTensionAkinci;
`;
// Surface force family: the Sheeter uniform set (spliced in
// only while the 'sheeter' chunk stands).
const VEL_FRAG_PREAMBLE_SHEETER = /* glsl */ `
uniform float uSheeterStrength;
uniform float uSheeterSurfaceThreshold;
uniform float uSheeterRange;
uniform float uSheeterRestDensity;
`;
// XP §2-08: the density repulsion uniform set (spliced in
// only while the 'density-repel' chunk stands).
const VEL_FRAG_PREAMBLE_DENSITY_REPEL = /* glsl */ `
uniform float uDensityRepelStrength;
uniform float uDensityRepelRadius;
uniform float uDensityRepelStride;
uniform float uDensityRepelSamples;
uniform float uDensityRepelSampleScale;
uniform float uDensityRepelRestDensity;
`;
const VEL_FRAG_PREAMBLE_LIQUID = /* glsl */ `  // Liquid solver (Stage 6, L0): the DFSPH solver's control
  // set — substep length, the density / divergence iteration
  // counts and the error tolerance the iterations stop at.
  // Float / int uniforms only: the solver state lives in its
  // own passes' render targets, so NO sampler is spent here
  // and the fragment's texture-unit count is unchanged.
  // Spliced in only behind the liquidSolver option, in the
  // Phase 19 manner — the stock preamble carries no trace
  // of it.
  uniform bool  uLiquidEnabled;
  uniform float uLiquidSubstepDt;
  uniform int   uLiquidDensityIterations;
  uniform int   uLiquidDivergenceIterations;
  uniform float uLiquidErrorTolerance;
`;
// Local time (Layer 1 WP9, phase D): the per-group time
// factor's entry table — a uniform vec4 array plus a count
// (lib/gpgpuLocalTime.ts: packLocalTimeEntries). Float / int
// uniforms only: NO sampler is spent (the membership reads
// the attribute texture the stock preamble already
// declares), so the fragment's texture-unit count is
// unchanged. Spliced in only behind the localTime option,
// in the Phase 19 manner — the stock preamble carries no
// trace of it.
const VEL_FRAG_PREAMBLE_LOCAL_TIME = localTimeUniformsGlsl();
const VEL_FRAG_PREAMBLE_PILE = /* glsl */ `  // XSPH (Grains Stage C): the pile solver's velocity
  // smoothing — strength + support radius, and the Poly6
  // kernel the segment weights by (TS twin: grainsPoly6 in
  // lib/gpgpuGrains.ts). Spliced in only behind the
  // grainsPileXsph option, in the Phase 19 manner — the stock
  // preamble carries no trace of it.
  uniform float uGrainsXsphStrength;
  uniform float uGrainsSupport;
  float grainsXsphW(float d, float h) {
    if (d >= h) return 0.0;
    float coef = 315.0 / (64.0 * 3.14159265 * pow(h, 9.0));
    float t = h * h - d * d;
    return coef * t * t * t;
  }
`;
// Phase 29 (9-6 stage 2): the attractor unit preamble blocks
// are generated, one per replicated unit. The generator's
// unit-2 output reproduces the historical Phase 27 literal
// byte-for-byte (pinned by the phase29 test); units 3 and 4
// come from the same function.
export function buildAttractorUnitPreamble(unit: number, ordinal: string, phaseNote: string): string {
  return `  // Strange attractor unit ${unit} (${phaseNote}): the
  // ${ordinal} parameter set of the attractor force ('attractor-${unit}'
  // chunk). Spliced in only behind this option, in the
  // Phase 19 manner — the stock preamble carries no trace
  // of it.
  uniform bool  uAttractor${unit}Enabled;
  uniform int   uAttractor${unit}Type;
  uniform float uAttractor${unit}Strength;
  uniform float uAttractor${unit}Scale;
  uniform int   uAttractor${unit}SpaceMode;
`;
}
const VEL_FRAG_PREAMBLE_ATTRACTOR2 = buildAttractorUnitPreamble(2, 'second', 'Phase 27, 9-6 stage 1');
const VEL_FRAG_PREAMBLE_ATTRACTOR3 = buildAttractorUnitPreamble(3, 'third', 'Phase 29, 9-6 stage 2');
const VEL_FRAG_PREAMBLE_ATTRACTOR4 = buildAttractorUnitPreamble(4, 'fourth', 'Phase 29, 9-6 stage 2');
// Coupling stage 2 (rigid ⇄ particle): the free-particle
// uniform set. Spliced in only behind the rigidFree option, in
// the Phase 19 manner — the stock preamble carries no trace of
// it. While uRigidFreeEnabled, texels whose spawn hash falls
// below uRigidFreeFraction are NOT attached to a body: they run
// the normal force path and collide with the body spheres
// (uRigidBodyCount entries of the body texture, row 0).
// uRigidFreeBounce is the restitution for that collision.
const VEL_FRAG_PREAMBLE_RIGID_FREE = /* glsl */ `  uniform bool  uRigidFreeEnabled;
  uniform float uRigidFreeFraction;
  uniform float uRigidBodyCount;
  uniform float uRigidFreeBounce;
`;
const VEL_FRAG_PREAMBLE_TAIL = /* glsl */ `  varying vec2 vUv;

`;

// ── Phase 19 gate fix: string-level shader variants ──
// On the target GPU, ANY code-text change in these shaders
// breaks bit-identity with v2.00 — even code gated off by a
// false uniform (measured, see PHASE19_GATE_DIAGNOSIS). The
// Phase 19 additions therefore sit behind builder options:
// the default exports below are byte-identical to v2.00 and
// the *_PHASE19 exports are byte-identical to the Phase 19
// strings (both pinned by scripts/phase18-shader-hash.mjs).
export interface VelocityPreambleVariantOptions {
  grainsFullScan?: boolean;
  flip3dCouple?: boolean;
  // FIX-R2-GS-FLOORVEL: the domain-floor uniform
  // declaration, only while FLIP 3D is alive.
  domainFloor?: boolean;
  // Golden Showcase GS-01 (candidate E): the audio-swirl
  // uniform. Spliced in only behind this option, in the
  // Phase 19 manner — the default preamble stays
  // byte-identical to v2.00.
  audioSwirl?: boolean;
  // GS-07 premise work: the optical-flow uniform set. Spliced
  // in only behind this option, in the Phase 19 manner — the
  // default preamble stays byte-identical.
  flowForce?: boolean;
  // Same-system spawn (SPAWN stage 2): the frame drive's
  // birth-velocity supply set. Spliced in only behind this
  // option, in the Phase 19 manner — the default preamble
  // stays byte-identical. The set spends one sampler, paid
  // for by the spawn-order give-back (and the slope
  // give-back when it combines with another addition —
  // velocitySlopeSamplerReturned counts it as an addition).
  spawnKin?: boolean;
  // CROWD-BEHAVIOR stage 2: the per-particle behaviour
  // multiplier supply (lib/gpgpuCrowdBehavior.ts). One
  // sampler, paid for like the spawn supply (spawn-order
  // give-back alone, slope give-back when combined —
  // velocitySlopeSamplerReturned counts it as an addition).
  crowdBehavior?: boolean;
  // Ocean live supply (OCEAN stage 2): the height / flow
  // texture set. Same discipline — the default preamble
  // stays byte-identical.
  ocean?: boolean;
  orcaSupply?: boolean;
  // GS-19 physics mode (N-Body): the acceleration carrier
  // uniform set. Spliced in only behind this option, in
  // the Phase 19 manner — the default preamble stays
  // byte-identical. One sampler, paid for by the
  // spawn-order give-back (the option joins
  // velocitySpawnOrderSamplerReturned's set and
  // velocitySlopeSamplerReturned's additions).
  nbodyPhysics?: boolean;
  // B-REM-2 (defect B remainder, 2026-12-02): the mesh SDF
  // sampler give-back. The resident preamble declares
  // uMeshSdfTex unconditionally, but the sampler is only
  // ever sampled while a mesh SDF collider is requested
  // (lib/meshSdfCollider.ts: isMeshSdfRequested — the
  // enable key AND an OBJ source); every other scene pays
  // one texture unit for a sampler nothing reads. While
  // this option stands, the declaration is returned (the
  // helpers' mesh SDF queries resolve to their absent-value
  // stubs — buildVelocityHelpers, same option) and one
  // unit frees, which closes every three-addition
  // combination that does not itself request the mesh SDF
  // (17 -> 16). Resolved in velocityVariantOptions as
  // !(isMeshSdfRequested(config) ||
  // isMeshSdfMultiRequested(config)) — the multi atlas
  // shares this sampler slot (G3-2): the option flips only on
  // config changes, which the existing variant rebuild
  // path already covers, and while a bake is still pending
  // the sampler simply stands (the per-frame uniform
  // resolution is unchanged). Behaviour is unchanged: in
  // exactly the configurations that build this variant,
  // uMeshSdfEnabled and uCrowdMultiObstacleEnabled
  // resolve false, so the stubbed queries are never
  // sampled at runtime — and their absent values (+1e6
  // distance, +Y normal) are the values the stock queries
  // return for a missing body. Four additions still
  // exceed the floor; that class stays a recorded
  // remainder (B-REM-1 / B-REM-3 territory).
  meshSdfSamplerReturned?: boolean;
  // B-REM fluid pair (defect B remainder, 2026-12-03): the
  // fluid sampler give-backs — uFluidTex stands only while
  // the fluid field is requested, uFlipBaseTex only while
  // the fluid field or the FLIP 3D coupling is requested
  // (see the predicates below for the full design).
  // Resolved in velocityVariantOptions.
  fluidSamplerReturned?: boolean;
  flipBaseSamplerReturned?: boolean;
  // B-REM-6 pyro pair (defect B remainder, 2026-12-04):
  // the pyro grid atlas samplers stand only while the
  // coupling is requested (see the predicate below).
  // Resolved in velocityVariantOptions.
  pyroGridSamplerReturned?: boolean;
  // B-REM-7 rigid pair (defect B remainder, 2026-12-04):
  // the rigid body samplers stand only while a reader
  // can stand (see the predicates below). Resolved in
  // velocityVariantOptions.
  rigidCellSamplerReturned?: boolean;
  rigidBodySamplerReturned?: boolean;
  // PATH-FOLLOW: the path-follow uniform set (over the
  // shared column texture — the column chunk and the B2
  // path set splice alongside it). Gated identically (only
  // while the follow force or the attachment hold can act).
  pathFollow?: boolean;
  // Phase 20 stage 2: crowd steering uniform set. Spliced in
  // only behind this option, in the Phase 19 manner — the
  // default preamble stays byte-identical to v2.00.
  steeringSeek?: boolean;
  // Phase 24: the Akinci surface-tension uniform. Same
  // discipline — the default preamble stays byte-identical.
  sphAkinci?: boolean;
  // Stage 6 (L0): the liquid (DFSPH) solver control set.
  // Same discipline — the default preamble stays
  // byte-identical, and the set spends no sampler.
  liquidSolver?: boolean;
  // Layer 1 WP9 (phase D): the local-time entry table.
  // Same discipline — the default preamble stays
  // byte-identical, and the set spends no sampler.
  localTime?: boolean;
  // Grains Stage C: the XSPH uniform set + kernel. Same
  // discipline — the default preamble stays byte-identical.
  grainsPileXsph?: boolean;
  // Phase 27: the attractor unit-2 uniform set. Same
  // discipline — the default preamble stays byte-identical.
  attractor2?: boolean;
  // Phase 29: the attractor unit-3 / unit-4 uniform sets,
  // gated identically.
  attractor3?: boolean;
  attractor4?: boolean;
  // Round 84 gap 2: the crowd state machine uniform set,
  // gated identically (only while the crowd key is on).
  crowd?: boolean;
  // Coupling stage 2: the free-particle uniform set, gated
  // identically (only while the free-particles key is on).
  rigidFree?: boolean;
  // Grammar 2.0 stage 1 (slice 1A): the live-rule texture
  // uniform set, gated identically (only while an effective
  // live rule list exists).
  particleRulesLive?: boolean;
  // B-REM-4 (plan 4', 2026-12-04): while the live variant
  // stands but the rule evaluation pass does not (no
  // consumed live action — resolved in
  // velocityVariantOptions through
  // lib/gpgpuMergedSupply.ts liveRepFragmentStands), the
  // live sampler declaration is returned and the live
  // segment assembles in its gates-at-1.0 form.
  liveSamplerReturned?: boolean;
  // Grammar 2.0 stage 2 (texture-unit follow-up): the merged
  // supply chunk, gated identically (only while the merged
  // supply stands — implies particleRulesLive AND a column
  // consumer; resolved by lib/gpgpuMergedSupply.ts).
  mergedSupply?: boolean;
  // Action vocabulary expansion (GPU consumption stage): the
  // rule velocity-effects uniform set, gated identically
  // (only while the velocity-effects pass stands — resolved
  // by lib/gpgpuRuleVelEffects.ts; implies
  // particleRulesLive).
  ruleVelEffects?: boolean;
  // Grammar 2.0 stage 2 (slice E2): the spawn allocator's
  // effective rate + envelope clock, gated identically (only
  // while the absolute rate key is set or the envelope is on).
  spawnAlloc?: boolean;
  // Layer 1 WP4 (phase C): the spawn event demand's due
  // fractions, gated identically (only while an authored
  // spawn event with a positive demand stands —
  // lib/gpgpuSpawnAllocator.ts:
  // spawnEventDemandVariantActive).
  spawnEventDemand?: boolean;
  // Grammar 2.0 stage 2 (slice E2): the emitter's directed
  // initial velocity uniforms, gated identically (only while
  // the emitter velocity mode is 'directed').
  emitterVelocity?: boolean;
  // Layer 1 WP4 (phase D3): the emitter list's column
  // section uniforms, gated identically (only while an
  // authored emitter list stands — lib/gpgpuEmitterList.ts:
  // emitterListActive). While it stands, the list REPLACES
  // the single-emitter velocity law (the D2 replacement
  // discipline): the single uniforms above are not spliced,
  // and the activation reads each particle's own emitter
  // record over the shared column texture (the column chunk
  // + the spawn-order give-back ride along, as for B1/B2).
  emitterList?: boolean;
  // Grammar 2.0 stage 2 (slice B1): the field-instance
  // column-data uniform set, gated identically (only while
  // at least one field instance resolves).
  fieldInstances?: boolean;
  // Layer 1 WP5 (phase D): the field extension uniform set,
  // gated identically (only while the extended field grammar
  // stands — a daemon kind, a non-default falloff shape, or
  // a resolved group gate; lib/gpgpuFieldInstances.ts:
  // fieldInstancesExtended). Implies fieldInstances.
  fieldExt?: boolean;
  // Layer 1 WP5 (phase D): the generic surface-tension
  // chunk stands (lib/gpgpuLifecycle.ts:
  // genericSurfaceTensionActive). It shares the SPH form's
  // strength uniform, so this option splices the AKINCI
  // preamble set — never in addition to sphAkinci (the two
  // placements are mutually exclusive by construction).
  surfaceTension?: boolean;
  // Surface force family: the Sheeter uniform set, gated
  // identically (only while the Sheeter chunk stands).
  sheeter?: boolean;
  // XP §2-08: the density repulsion uniform set.
  densityRepel?: boolean;
  // Grammar 2.0 stage 2 (slice B2): the path-asset uniform
  // set over the same column texture, gated identically
  // (only while steering follows an extended path asset).
  pathAssets?: boolean;
  crowdPathAssets?: boolean;
  // Grammar 2.0 stage 2 (slice B3): the relative-drag
  // uniform set, gated identically (only while the drag
  // rate key is above zero).
  relDrag?: boolean;
  // XP §3 (unit xp3-wind-mass): the wind mass/size uniform,
  // gated identically (only while a mass slot is set).
  windMass?: boolean;
  // UE5 #12 (unit ue5-12-depth-collision): the scene depth
  // collider uniform set, gated identically (only while
  // the depth collider key is on).
  depthCollision?: boolean;
  // Unit U2-2: the group force house's uniform set, gated
  // identically (only while the house resolves active:
  // enable key on + at least one declared pair).
  groupForce?: boolean;
  // U1-7 (unit u1-7-stick): the stick state uniform set,
  // gated identically (only while the stick key is on).
  stick?: boolean;
  // Unit U3-5: the shape collision uniform set + geometry
  // functions, gated identically (only while the plan
  // resolves active: enable key on + at least one valid
  // shape). While this variant stands without
  // grainsFullScan, the Grains cell helpers are spliced
  // alongside (the shape walk consumes the same sort).
  shapeCollision?: boolean;
  // Grammar 2.0 stage 2 (slice B3): the target-speed
  // uniform set, gated identically (only while the target
  // speed key is above zero).
  targetSpeed?: boolean;
  // Grammar 2.0 stage 2 (slice B4): the age free curves'
  // uniform sets + evaluation functions, gated identically
  // (only while the target's Enabled and FreeEnabled are
  // both on).
  ageFreeVelocity?: boolean;
  ageFreeForce?: boolean;
}

/**
 * Texture-unit fix (Grammar 2.0 stage 1, real-GPU gate
 * finding): the resident preamble already declares 16
 * fragment samplers (15 sampler2D + the mesh SDF sampler3D)
 * — the full TEXTURE_UNIT_FLOOR budget — so the live
 * variant's extra uRuleLiveTex pushed the velocity program
 * to 17 units and it failed validation on the target GPU
 * (FRAGMENT shader texture image units count exceeds
 * MAX_TEXTURE_IMAGE_UNITS(16); see
 * kalokagathia-pro/STAGE1_TEXUNIT_FIX_RECORD.md). The live
 * variant therefore gives the unit back: the spawn-order
 * texture's only velocity read (spawnGateValue's baked
 * max-normalised initial distance) is derivable from the
 * initial-position texture the pass already samples, so in
 * the live variant the sampler declaration is replaced by
 * the normaliser uniform and the helpers derive the value
 * (buildVelocityHelpers, same option). The stock preamble —
 * and therefore every non-live string — is untouched.
 *
 * GS-07 follow-up (2026-12-01, v2.36.0 pre-ship gate
 * finding): the flow variant spends one sampler of its own
 * (uFlowTex) but originally took no give-back, so the flow
 * program measured 17 units and failed validation on the
 * target GPU exactly like the live variant once did. The
 * flow variant now gives the unit back the same way (see
 * kalokagathia-pro/GS07_TEXTURE_UNITS_FIX_RECORD.md).
 */
export const VEL_FRAG_SPAWN_ORDER_DECL_STOCK = '  uniform sampler2D uSpawnOrderTex;';
export const VEL_FRAG_SPAWN_ORDER_DECL_LIVE = '  uniform float uSpawnOrderMaxDist;';

/**
 * Slope give-back (ETC-SAMPLER R2 stage 2, applied by the
 * rule velocity-effects variant): the slope texture's only
 * velocity read (the slope force's downhill vector times
 * its magnitude) is derivable from the terrain collider
 * bake the pass already samples — the two bakes come from
 * the same grid and the same maxGradient
 * (lib/terrainDerivedMaps.ts), the gradient bake's
 * (direction, magnitude) pair multiplies out to
 * -(dx, dz) / maxGradient, and the collider bake carries
 * exactly those components in its B/A channels — so in
 * this variant the slope sampler declaration is replaced
 * by the note below and the slope force chunk assembles
 * its derived form (VEL_FRAG_FORCE_SLOPE_DERIVED). The
 * derivation is NOT byte-identical: both bakes are 8-bit
 * and the components are quantised before the stock form
 * normalises them (absolute error within 2/255 of full
 * scale, and proportionally smaller where the gradient —
 * and therefore the force — is small; see
 * kalokagathia-pro/GS07_TEXTURE_UNITS_FIX_RECORD.md §3).
 * The stock preamble is untouched.
 */
export const VEL_FRAG_SLOPE_DECL_STOCK = '  uniform sampler2D uSlopeTex;';

/**
 * Mesh SDF give-back (B-REM-2, defect B remainder
 * 2026-12-02): while no mesh SDF collider is requested,
 * the resident sampler3D declaration is replaced by the
 * note below and the helpers' mesh SDF queries are
 * stubbed (buildVelocityHelpers resolves through the
 * same option, so the two switch points cannot drift
 * apart). The stock preamble — and therefore every
 * string built without the option — is untouched.
 */
export const VEL_FRAG_MESH_SDF_DECL_STOCK = '  uniform sampler3D uMeshSdfTex;';
export const VEL_FRAG_MESH_SDF_DECL_RETURNED = '  // (uMeshSdfTex returned — B-REM-2: declared only while a mesh SDF collider is requested)';
export const VEL_FRAG_FLUID_DECL_STOCK = '  uniform sampler2D uFluidTex;';
export const VEL_FRAG_FLUID_DECL_RETURNED = '  // (uFluidTex returned — B-REM fluid pair: declared only while the fluid field is requested)';
export const VEL_FRAG_FLIP_BASE_DECL_STOCK = '  uniform sampler2D uFlipBaseTex;';
export const VEL_FRAG_FLIP_BASE_DECL_RETURNED = '  // (uFlipBaseTex returned — B-REM fluid pair: declared only while the fluid field or the FLIP 3D coupling is requested)';
export const VEL_FRAG_RIGID_CELL_DECL_STOCK = '  uniform sampler2D uRigidCellTex;';
export const VEL_FRAG_RIGID_CELL_DECL_RETURNED = '  // (uRigidCellTex returned — B-REM-7 rigid pair: declared only while the rigid solver is requested)';
export const VEL_FRAG_RIGID_BODY_DECL_STOCK = '  uniform sampler2D uRigidBodyTex;';
export const VEL_FRAG_RIGID_BODY_DECL_RETURNED = '  // (uRigidBodyTex returned — B-REM-7 rigid pair: declared only while the rigid solver or the free-particles key is requested)';
export const VEL_FRAG_PYRO_DECL_STOCK = '  uniform sampler2D uPyroGridVelTex;\n  uniform sampler2D uPyroGridBaseTex;';
export const VEL_FRAG_PYRO_DECL_RETURNED = '  // (uPyroGridVelTex / uPyroGridBaseTex returned — B-REM-6 pyro pair: declared only while the pyro grid coupling is requested)';
export function velocityMeshSdfSamplerReturned(options?: {
  meshSdfSamplerReturned?: boolean;
}): boolean {
  return !!options?.meshSdfSamplerReturned;
}

/**
 * B-REM fluid pair (2026-12-03): the fluid sampler
 * give-backs. uFluidTex is read exactly once — inside the
 * main tail's `if (uFluidEnabled)` block — and uFlipEnabled
 * is only ever true together with uFluidEnabled, so while
 * the fluid field is not requested (the gpgpuFluidEnabled
 * key off) both reads are dead: the declaration is dropped
 * here and the tail block is stubbed on the same option
 * (buildVelocityTail). uFlipBaseTex has a second reader —
 * the flip3dCouple tail chunk, whose merged atlas rides
 * this slot — so its give-back additionally requires the
 * couple to be off. Both options are resolved in
 * velocityVariantOptions from config keys only
 * (!gpgpuFluidEnabled, and !flip3dActive(config) for the
 * base), never from runtime state. Behaviour is unchanged:
 * in exactly the returned configurations uFluidEnabled
 * resolves false on the CPU side, so the stubbed block
 * never ran; the flip3d chunk is present exactly while
 * the base sampler stands.
 */
export function velocityFluidSamplerReturned(options?: {
  fluidSamplerReturned?: boolean;
}): boolean {
  return !!options?.fluidSamplerReturned;
}

export function velocityFlipBaseSamplerReturned(options?: {
  flipBaseSamplerReturned?: boolean;
}): boolean {
  return !!options?.flipBaseSamplerReturned;
}

/**
 * B-REM-7 rigid pair (2026-12-04): the rigid sampler
 * give-backs. uRigidCellTex is read exactly once —
 * inside the main-forces head's rigid block — and
 * uRigidBodyTex is read there and in the tail's
 * rigid-free chunk. The rigid block runs only while the
 * solver is bound, and the solver's active flag is the
 * gpgpuRigidEnabled key itself, so the cell give-back
 * resolves as !gpgpuRigidEnabled. The rigid-free chunk
 * stands on the gpgpuRigidFreeEnabled key alone (its
 * gate derives from uRigidEnabled at runtime, but the
 * chunk text reads the body sampler whenever the
 * variant stands), so the body give-back additionally
 * requires the free key to be off — the implication
 * B-REM-3 asked for. Both options are resolved in
 * velocityVariantOptions from config keys only, never
 * from runtime state. Behaviour is unchanged: in
 * exactly the returned configurations uRigidEnabled
 * resolves false on the CPU side, so the stubbed block
 * never ran, and the free chunk is present exactly
 * while the body sampler stands.
 */
export function velocityRigidCellSamplerReturned(options?: {
  rigidCellSamplerReturned?: boolean;
}): boolean {
  return !!options?.rigidCellSamplerReturned;
}

export function velocityRigidBodySamplerReturned(options?: {
  rigidBodySamplerReturned?: boolean;
}): boolean {
  return !!options?.rigidBodySamplerReturned;
}

/**
 * B-REM-6 pyro pair (2026-12-04): the pyro grid sampler
 * give-back. uPyroGridVelTex / uPyroGridBaseTex are read
 * exactly once — inside the main tail's
 * `if (uPyroGridCouple)` block, through pyroSample (which
 * takes the samplers as arguments, so its definition in
 * the shared PYRO_GRID_SAMPLING chunk stays). The CPU
 * couple stands only while the grid is enabled, stepped
 * and blended; the declaration is cut at the coarser
 * "requested" grain — enabled and the blend key above 0 —
 * resolved in velocityVariantOptions from config keys
 * only, never from runtime state (the B-REM-2/5
 * discipline). Behaviour is unchanged: in exactly the
 * returned configurations the couple resolves false on
 * the CPU side (the grid is disabled, or its blend is 0
 * and the couple fill is skipped), so the stubbed block
 * never ran.
 */
export function velocityPyroGridSamplerReturned(options?: {
  pyroGridSamplerReturned?: boolean;
}): boolean {
  return !!options?.pyroGridSamplerReturned;
}

/**
 * B-REM-4 (plan 4', 2026-12-04): the live sampler
 * give-back switch. Resolved in velocityVariantOptions
 * as: the live variant stands AND the rule evaluation
 * pass does not (lib/gpgpuMergedSupply.ts
 * liveRepFragmentStands — the scene's own fragment
 * test). Both switch points (the preamble declaration
 * chunk and the main-forces live segment) resolve
 * through this one predicate so they cannot drift
 * apart.
 */
export function velocityLiveSamplerReturned(options?: {
  liveSamplerReturned?: boolean;
}): boolean {
  return !!options?.liveSamplerReturned;
}
export const VEL_FRAG_SLOPE_DECL_DERIVED = '  // (uSlopeTex returned — ETC-SAMPLER R2 stage 2: the slope force derives from uTerrainColliderTex)';

/**
 * Slope give-back, compositional form (ETC-SAMPLER R2,
 * defect B 2026-12-01): the sampler-adding variants all pay
 * for their sampler with the SAME spawn-order give-back, so
 * two additions standing together measure 17 units and fail
 * validation on a 16-unit GPU — the flow + live pair was
 * the confirmed case (column-11 item 1: shader error, all
 * velocities zero). The additions are: the flow sampler,
 * the live-rule sampler, and the column sampler — the five
 * column variants (field instances / path assets / crowd
 * path assets / emitter list / path follow) SHARE the one
 * column sampler, so any number of them is a single
 * addition, and while the merged supply stands it covers
 * the live and column additions with its one sampler. The
 * slope give-back is the ladder's second rung, so it is
 * taken whenever the spawn-order give-back alone cannot
 * pay: the velocity-effects variant (which pre-pays it, as
 * before) or any two additions standing together. The
 * emitter-list variant is a special case (item 5(b) fix,
 * 2026-12-02): it no longer gives the spawn-order unit
 * back — the order texture's G channel carries its baked
 * assignment — so while no co-standing variant spends the
 * spawn-order unit, it pre-pays this give-back the same
 * way; while one does, it falls back to the hash walk and
 * the additions arithmetic decides, as for any column
 * variant. Three
 * additions still exceed the floor even with both
 * give-backs (unless the merged supply folds two of them);
 * that class needs a further rung or a resolution
 * downgrade and is recorded as a known remainder, not
 * silently fixed here. Both switch points (the preamble
 * declaration and the slope force chunk) resolve through
 * this one predicate so they cannot drift apart.
 */
export function velocitySlopeSamplerReturned(options?: {
  ruleVelEffects?: boolean;
  flowForce?: boolean;
  particleRulesLive?: boolean;
  mergedSupply?: boolean;
  fieldInstances?: boolean;
  pathAssets?: boolean;
  crowdPathAssets?: boolean;
  emitterList?: boolean;
  pathFollow?: boolean;
  spawnKin?: boolean;
  crowdBehavior?: boolean;
  ocean?: boolean;
  orcaSupply?: boolean;
  nbodyPhysics?: boolean;
}): boolean {
  if (options?.ruleVelEffects) return true;
  // Item 5(b) fix (2026-12-02): the emitter-list variant
  // keeps the spawn-order sampler (its G channel carries
  // the baked assignment), so while no co-standing variant
  // spends that unit it pays for its column sampler here.
  // The co-standing set is the unified spawn-order
  // predicate (G3-8), and the merged supply — which
  // covers the column sampler with its own — also
  // suppresses the pre-pay.
  if (options?.emitterList && !options?.mergedSupply
    && !velocitySpawnOrderSamplerReturned(options)) return true;
  let additions = 0;
  if (options?.flowForce) additions += 1;
  // Same-system spawn (SPAWN stage 2): the birth-velocity
  // sampler is one more addition in the same arithmetic —
  // alone it is paid by the spawn-order give-back; combined
  // with any other addition the slope give-back pays the
  // second unit, exactly as for the existing additions.
  // Three additions still exceed the floor even with both
  // give-backs — the known-remainder class above.
  if (options?.spawnKin) additions += 1;
  if (options?.orcaSupply) additions += 1;
  if (options?.crowdBehavior) additions += 1;
  if (options?.ocean) additions += 1;
  // GS-19 physics mode: the acceleration carrier is one
  // more addition in the same arithmetic — alone it is
  // paid by the spawn-order give-back; combined with any
  // other addition the slope give-back pays the second
  // unit, exactly as for the existing additions.
  if (options?.nbodyPhysics) additions += 1;
  if (options?.mergedSupply) {
    additions += 1;
  } else {
    if (options?.particleRulesLive) additions += 1;
    if (options?.fieldInstances || options?.pathAssets || options?.crowdPathAssets
      || options?.emitterList || options?.pathFollow) additions += 1;
  }
  return additions >= 2;
}

/**
 * 5B-REM-0 (2026-12-02): the single source for the
 * spawn-order give-back set. The preamble drops the
 * uSpawnOrderTex declaration while any of these variants
 * stands, and the velocity helpers must derive every
 * spawn-order consumer (the spawn-gate read and the
 * emitter-list law's baked-assignment form) from the
 * same answer. The second-stage variants (spawnKin /
 * crowdBehavior / ocean) joined this set on the
 * preamble side only and the helpers' hand-mirrored
 * set drifted, assembling fragments that sample an
 * undeclared uSpawnOrderTex (compile failure). Both
 * builders resolve through this predicate now; there
 * is no mirror left to drift.
 */
export function velocitySpawnOrderSamplerReturned(options?: {
  particleRulesLive?: boolean;
  fieldInstances?: boolean;
  pathAssets?: boolean;
  crowdPathAssets?: boolean;
  flowForce?: boolean;
  ruleVelEffects?: boolean;
  pathFollow?: boolean;
  spawnKin?: boolean;
  crowdBehavior?: boolean;
  ocean?: boolean;
  orcaSupply?: boolean;
  nbodyPhysics?: boolean;
}): boolean {
  return !!(
    options?.particleRulesLive ||
    options?.fieldInstances ||
    options?.pathAssets ||
    options?.crowdPathAssets ||
    options?.flowForce ||
    options?.ruleVelEffects ||
    options?.pathFollow ||
    options?.spawnKin ||
    options?.crowdBehavior ||
    options?.ocean ||
    options?.orcaSupply ||
    options?.nbodyPhysics
  );
}

/**
 * B-REM-1 (defect B remainder, 2026-12-06): the sampler
 * census of the assembled velocity fragment, as a pure
 * function of the variant options. The arithmetic mirrors
 * buildVelocityPreamble exactly: the resident HEAD + MID
 * declarations measure 16, each give-back predicate above
 * frees its units, and each standing addition spends one
 * (the pyro pair frees two; the merged supply spends one
 * and covers the live and column additions). The dedicated
 * test pins this function against the built fragment's
 * actual declaration count across the option space, so the
 * two cannot drift apart.
 */
export function velocitySamplerCensus(options?: VelocityPreambleVariantOptions): number {
  let n = 16;
  if (velocitySpawnOrderSamplerReturned(options)) n -= 1;
  if (velocitySlopeSamplerReturned(options)) n -= 1;
  if (velocityMeshSdfSamplerReturned(options)) n -= 1;
  if (velocityFluidSamplerReturned(options)) n -= 1;
  if (velocityFlipBaseSamplerReturned(options)) n -= 1;
  if (velocityPyroGridSamplerReturned(options)) n -= 2;
  if (velocityRigidCellSamplerReturned(options)) n -= 1;
  if (velocityRigidBodySamplerReturned(options)) n -= 1;
  if (options?.grainsFullScan) n += 1;
  if (options?.flowForce) n += 1;
  if (options?.spawnKin) n += 1;
  if (options?.crowdBehavior) n += 1;
  if (options?.ocean) n += 1;
  if (options?.orcaSupply) n += 1;
  if (options?.nbodyPhysics) n += 1;
  if (options?.ruleVelEffects) n += 1;
  if (options?.mergedSupply) {
    n += 1;
  } else {
    if (options?.particleRulesLive && !velocityLiveSamplerReturned(options)) n += 1;
    if (options?.fieldInstances || options?.pathAssets || options?.crowdPathAssets
      || options?.emitterList || options?.pathFollow) n += 1;
  }
  return n;
}

/**
 * B-REM-1 (defect B remainder, 2026-12-06; the decision of
 * record, DECISION_LOG 2026-12-02): the priority downgrade,
 * generalised from ETC-SAMPLER R4. The give-back ladder pays
 * for two additions; three or more still exceed the floor
 * on a GPU at the 16-unit floor (TEXTURE_UNIT_FLOOR in
 * lib/flip3dAtlasDowngrade.ts), and no further give-back
 * exists. While the census exceeds the GPU's reported unit
 * count, the resolution therefore drops the standing
 * additions in the decided priority order — fx first, then
 * crowdBehavior, spawnKin, ocean, flow, column, and live
 * last — one class at a time, recomputing the census after
 * each drop (a drop can hand a give-back back), until the
 * fragment fits or nothing droppable remains. Two classes
 * are never dropped here: the emitter list's column (the
 * decision exempts it — while the column stands only
 * through the emitter list, the column class is not
 * droppable) and the classes outside the decided list
 * (the Grains full scan has its own downgrade, and the
 * N-Body physics mode refuses visibly in its panel). A
 * drop is applied only when it strictly reduces the
 * census. Resolution and particle count are never touched.
 * Above the floor, or while the unit count is unknown, the
 * options pass through unchanged. The downgrade is never
 * silent: velocityVariantOptions' caller mirrors the
 * dropped classes into the notice store
 * (lib/velocityUnitDowngrade.ts).
 */
export type VelocityDowngradeClass = 'fx' | 'crowdBehavior' | 'spawnKin' | 'ocean' | 'flow' | 'column' | 'live';
export const VELOCITY_DOWNGRADE_PRIORITY: readonly VelocityDowngradeClass[] = [
  'fx', 'crowdBehavior', 'spawnKin', 'ocean', 'flow', 'column', 'live',
];

function velocityDowngradeDrop(
  options: VelocityPreambleVariantOptions,
  cls: VelocityDowngradeClass,
): VelocityPreambleVariantOptions | null {
  switch (cls) {
    case 'fx':
      return options.ruleVelEffects ? { ...options, ruleVelEffects: false } : null;
    case 'crowdBehavior':
      return options.crowdBehavior ? { ...options, crowdBehavior: false } : null;
    case 'spawnKin':
      return options.spawnKin ? { ...options, spawnKin: false } : null;
    case 'ocean':
      return options.ocean ? { ...options, ocean: false } : null;
    case 'flow':
      return options.flowForce ? { ...options, flowForce: false } : null;
    case 'column': {
      // While the merged supply stands it covers the column
      // sampler with its own; the column class is then not
      // separately droppable (dropping live unwinds the
      // merged supply instead). The emitter list is exempt:
      // it is never switched off here, so a column standing
      // only through the list is not droppable.
      if (options.mergedSupply) return null;
      if (!options.fieldInstances && !options.pathAssets && !options.crowdPathAssets && !options.pathFollow) return null;
      return { ...options, fieldInstances: false, pathAssets: false, crowdPathAssets: false, pathFollow: false };
    }
    case 'live':
      // The merged supply cannot stand without the live
      // supply, so dropping live unwinds it too; a column
      // standing alongside then re-appears as its own
      // addition and the census recomputes honestly.
      return options.particleRulesLive
        ? { ...options, particleRulesLive: false, mergedSupply: false }
        : null;
  }
}

export function resolveVelocityUnitDowngrade(
  options: VelocityPreambleVariantOptions,
  maxTextureImageUnits: number | null | undefined,
): { options: VelocityPreambleVariantOptions; dropped: VelocityDowngradeClass[] } {
  if (maxTextureImageUnits === null || maxTextureImageUnits === undefined || maxTextureImageUnits > 16) {
    return { options, dropped: [] };
  }
  let current = options;
  const dropped: VelocityDowngradeClass[] = [];
  while (velocitySamplerCensus(current) > maxTextureImageUnits) {
    const before = velocitySamplerCensus(current);
    let applied = false;
    for (const cls of VELOCITY_DOWNGRADE_PRIORITY) {
      const next = velocityDowngradeDrop(current, cls);
      if (next && velocitySamplerCensus(next) < before) {
        current = next;
        dropped.push(cls);
        applied = true;
        break;
      }
    }
    if (!applied) break;
  }
  return { options: current, dropped };
}

const VEL_FRAG_PREAMBLE_ORCA = /* glsl */ `
  // Crowd ORCA supply (E04-S1b): the CPU drive's corrected
  // velocity (XZ + mask), consumed by the tail block. The
  // sampler is paid for by the spawn-order give-back (this
  // variant stands in velocitySpawnOrderSamplerReturned)
  // and counted in the slope give-back arithmetic, like
  // the other supply variants.
  uniform sampler2D uOrcaSupplyTex;
  uniform bool uOrcaSupplyEnabled;
`;

// FIX-R2-GS-FLOORVEL (review 2, GS-3): the domain floor
// plane declaration for the velocity pass's floor stop
// segment (the tail chunk). A lone float uniform — it
// spends no texture unit. Only in the domain-floor
// variant (FLIP 3D alive, like the position pass's B2
// clause); the default preamble stays byte-identical.
const VEL_FRAG_PREAMBLE_DOMAIN_FLOOR = /* glsl */ `  // Domain floor (FIX-R2-GS-FLOORVEL): the FLIP grid
  // domain's lower bound, the same mechanism quantity the
  // position pass's B2 clause clamps onto.
  uniform float uDomainFloorY;
`;

export function buildVelocityPreamble(options?: VelocityPreambleVariantOptions): string {
  const assembled = VEL_FRAG_PREAMBLE_HEAD
    + (options?.grainsFullScan ? VEL_FRAG_PREAMBLE_GRAINS_SCAN + VEL_FRAG_PREAMBLE_GRAINS_CELL : '')
    + VEL_FRAG_PREAMBLE_MID
    + (options?.flip3dCouple ? VEL_FRAG_PREAMBLE_FLIP3D : '')
    + (options?.domainFloor ? VEL_FRAG_PREAMBLE_DOMAIN_FLOOR : '')
    + (options?.audioSwirl ? VEL_FRAG_PREAMBLE_AUDIO_SWIRL : '')
    + (options?.flowForce ? VEL_FRAG_PREAMBLE_FLOW : '')
    + (options?.steeringSeek ? VEL_FRAG_PREAMBLE_STEERING : '')
    + (options?.sphAkinci || options?.surfaceTension ? VEL_FRAG_PREAMBLE_AKINCI : '')
    + (options?.sheeter ? VEL_FRAG_PREAMBLE_SHEETER : '')
    + (options?.densityRepel ? VEL_FRAG_PREAMBLE_DENSITY_REPEL : '')
    + (options?.liquidSolver ? VEL_FRAG_PREAMBLE_LIQUID : '')
    + (options?.grainsPileXsph ? VEL_FRAG_PREAMBLE_PILE : '')
    + (options?.attractor2 ? VEL_FRAG_PREAMBLE_ATTRACTOR2 : '')
    + (options?.attractor3 ? VEL_FRAG_PREAMBLE_ATTRACTOR3 : '')
    + (options?.attractor4 ? VEL_FRAG_PREAMBLE_ATTRACTOR4 : '')
    + (options?.crowd ? VEL_FRAG_PREAMBLE_CROWD : '')
    + (options?.rigidFree ? VEL_FRAG_PREAMBLE_RIGID_FREE : '')
    + (options?.spawnKin ? VEL_FRAG_PREAMBLE_SPAWN_KIN : '')
    + (options?.crowdBehavior ? VEL_FRAG_PREAMBLE_CROWD_BEHAVIOR : '')
    + (options?.ocean ? VEL_FRAG_PREAMBLE_OCEAN : '')
    + (options?.orcaSupply ? VEL_FRAG_PREAMBLE_ORCA : '')
    + (options?.nbodyPhysics ? VEL_FRAG_PREAMBLE_NBODY_PHYSICS : '')
    + (options?.mergedSupply ? VEL_FRAG_PREAMBLE_MERGED : '')
    + (options?.particleRulesLive && !options?.mergedSupply ? (velocityLiveSamplerReturned(options) ? VEL_FRAG_PREAMBLE_RULE_LIVE_RETURNED : VEL_FRAG_PREAMBLE_RULE_LIVE) : '')
    + (options?.ruleVelEffects ? VEL_FRAG_PREAMBLE_RULE_VEL_FX : '')
    + (options?.spawnAlloc ? VEL_FRAG_PREAMBLE_SPAWN_ALLOC : '')
    + (options?.spawnEventDemand ? VEL_FRAG_PREAMBLE_SPAWN_EVENT_DEMAND : '')
    + (options?.emitterVelocity && !options?.emitterList ? VEL_FRAG_PREAMBLE_EMITTER_VEL : '')
    + ((options?.fieldInstances || options?.pathAssets || options?.crowdPathAssets || options?.emitterList || options?.pathFollow) && !options?.mergedSupply ? VEL_FRAG_PREAMBLE_COLUMN : '')
    + (options?.emitterList ? VEL_FRAG_PREAMBLE_EMITTER_LIST : '')
    + (options?.fieldInstances ? VEL_FRAG_PREAMBLE_FIELDS : '')
    + (options?.fieldExt ? VEL_FRAG_PREAMBLE_FIELDS_EXT : '')
    + (options?.pathAssets || options?.crowdPathAssets || options?.pathFollow ? VEL_FRAG_PREAMBLE_PATHS : '')
    + (options?.pathFollow ? VEL_FRAG_PREAMBLE_PATH_FOLLOW : '')
    + (options?.relDrag ? VEL_FRAG_PREAMBLE_REL_DRAG : '')
    + (options?.windMass ? VEL_FRAG_PREAMBLE_WIND_MASS : '')
    + (options?.depthCollision ? VEL_FRAG_PREAMBLE_DEPTH_COLLISION : '')
    + (options?.groupForce ? VEL_FRAG_PREAMBLE_GROUP_FORCE : '')
    + (options?.stick ? VEL_FRAG_PREAMBLE_STICK : '')
    + (options?.shapeCollision ? VEL_FRAG_PREAMBLE_SHAPE_COLLISION : '')
    + (options?.shapeCollision && !options?.grainsFullScan ? VEL_FRAG_PREAMBLE_GRAINS_CELL : '')
    + (options?.targetSpeed ? VEL_FRAG_PREAMBLE_TARGET_SPEED : '')
    + (options?.ageFreeVelocity ? VEL_FRAG_PREAMBLE_AGE_FREE_VELOCITY : '')
    + (options?.ageFreeForce ? VEL_FRAG_PREAMBLE_AGE_FREE_FORCE : '')
    + (options?.localTime ? VEL_FRAG_PREAMBLE_LOCAL_TIME : '')
    + VEL_FRAG_PREAMBLE_TAIL;
  // Live variant only: give the texture unit back (see the
  // note at VEL_FRAG_SPAWN_ORDER_DECL_STOCK). The replace
  // target is the stock declaration line, which occurs
  // exactly once in the assembled preamble.
  // B1: the field-instances variant adds one sampler of its
  // own (the column-data texture), so it gives the unit back
  // the same way — the helpers derive the gate value from
  // the initial-position texture (buildVelocityHelpers, same
  // option), and the position pass's field variant derives
  // identically, so the two passes keep picking the same
  // particles.
  // B2: the path-assets variant rides the SAME column
  // texture, so it shares the one give-back — fields + paths
  // together still fit the floor; combined with the live
  // variant (which spends its own sampler) the count reaches
  // 17, the same open combination B1 recorded. The merged
  // supply (texture-unit follow-up) closes that combination:
  // while it stands, the live and column chunks are replaced
  // by the one merged sampler above and the count is 16.
  // D3: the emitter-list variant spends the same column
  // sampler, so it gives the unit back the same way (the
  // merged form is covered by particleRulesLive above).
  // Item 5(b) fix (2026-12-02): the emitter-list variant
  // NO LONGER gives the order unit back — the order
  // texture's G channel now carries the twin's baked
  // per-index emitter assignment, and the list velocity
  // law reads the assignment from it as data instead of
  // re-evaluating the float32 assignment hash (which
  // diverges from the float64 twin). The variant pays
  // for its column sampler with the slope give-back
  // (R2 stage 2) instead, taken alongside the
  // velocity-effects one below. While another variant
  // that does give the order unit back stands alongside
  // the list (live / flow / field / …), the declaration
  // is still dropped and the list law falls back to the
  // hash walk — that combination's budget has no second
  // give-back left; it is recorded as a remainder in the
  // item 5(b) fix record, unchanged from before.
  // GS-07: the flow variant spends the flow-field sampler,
  // so it gives the unit back the same way (2026-12-01 fix —
  // without it the flow program measured 17 units).
  // RULE-ACTION-GPU enablement: the velocity-effects
  // variant spends the one carrier sampler, so it gives
  // the unit back the same way — and takes the slope
  // give-back (R2 stage 2) on top, because the live
  // variant always stands alongside it and the spawn-order
  // give-back is therefore already spent (see
  // VEL_FRAG_SLOPE_DECL_STOCK).
  // Defect B (2026-12-01): the same arithmetic applies to
  // every pair of sampler ADDITIONS (the flow sampler, the
  // live sampler, the shared column sampler) — they all
  // spend the one spawn-order give-back, so two additions
  // (flow + live was the confirmed case) measured 17. The
  // slope give-back is now taken compositionally whenever
  // the spawn-order give-back cannot pay alone
  // (velocitySlopeSamplerReturned).
  const spawnOrderReturned = velocitySpawnOrderSamplerReturned(options);
  const withSpawnOrder = spawnOrderReturned
    ? assembled.replace(VEL_FRAG_SPAWN_ORDER_DECL_STOCK, VEL_FRAG_SPAWN_ORDER_DECL_LIVE)
    : assembled;
  const withSlope = velocitySlopeSamplerReturned(options)
    ? withSpawnOrder.replace(VEL_FRAG_SLOPE_DECL_STOCK, VEL_FRAG_SLOPE_DECL_DERIVED)
    : withSpawnOrder;
  // B-REM-2: the mesh SDF give-back (see the option note).
  // The replace target is the stock declaration line,
  // which occurs exactly once in the assembled preamble.
  const withMeshSdf = velocityMeshSdfSamplerReturned(options)
    ? withSlope.replace(VEL_FRAG_MESH_SDF_DECL_STOCK, VEL_FRAG_MESH_SDF_DECL_RETURNED)
    : withSlope;
  // B-REM fluid pair: the two fluid sampler give-backs
  // (see the predicates above). Each replace target is
  // the stock declaration line, occurring exactly once
  // in the assembled preamble.
  const withFluid = velocityFluidSamplerReturned(options)
    ? withMeshSdf.replace(VEL_FRAG_FLUID_DECL_STOCK, VEL_FRAG_FLUID_DECL_RETURNED)
    : withMeshSdf;
  const withFlipBase = velocityFlipBaseSamplerReturned(options)
    ? withFluid.replace(VEL_FRAG_FLIP_BASE_DECL_STOCK, VEL_FRAG_FLIP_BASE_DECL_RETURNED)
    : withFluid;
  // B-REM-6: the pyro pair give-back (see the predicate
  // above). The replace target is the two stock
  // declaration lines, occurring exactly once.
  const withPyro = velocityPyroGridSamplerReturned(options)
    ? withFlipBase.replace(VEL_FRAG_PYRO_DECL_STOCK, VEL_FRAG_PYRO_DECL_RETURNED)
    : withFlipBase;
  // B-REM-7: the rigid pair give-backs (see the
  // predicates above). Each replace target is the stock
  // declaration line, occurring exactly once.
  const withRigidCell = velocityRigidCellSamplerReturned(options)
    ? withPyro.replace(VEL_FRAG_RIGID_CELL_DECL_STOCK, VEL_FRAG_RIGID_CELL_DECL_RETURNED)
    : withPyro;
  return velocityRigidBodySamplerReturned(options)
    ? withRigidCell.replace(VEL_FRAG_RIGID_BODY_DECL_STOCK, VEL_FRAG_RIGID_BODY_DECL_RETURNED)
    : withRigidCell;
}

export const VEL_FRAG_PREAMBLE = buildVelocityPreamble();
export const VEL_FRAG_PREAMBLE_PHASE19 = buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true });
export const VEL_FRAG_PREAMBLE_PHASE20 = buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true });
export const VEL_FRAG_PREAMBLE_PHASE24 = buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true, sphAkinci: true });
export const VEL_FRAG_PREAMBLE_PHASE27 = buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true, sphAkinci: true, attractor2: true });
export const VEL_FRAG_PREAMBLE_PHASE29 = buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true, sphAkinci: true, attractor2: true, attractor3: true, attractor4: true });
export const VEL_FRAG_PREAMBLE_STAGE6 = buildVelocityPreamble({ grainsFullScan: true, flip3dCouple: true, steeringSeek: true, sphAkinci: true, attractor2: true, attractor3: true, attractor4: true, liquidSolver: true });
