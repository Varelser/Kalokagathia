import type { ParticleConfig } from '../types';

export const APP_STATE_DEFAULT_GPGPU: Partial<ParticleConfig> = {
  // GPGPU Layer
  gpgpuEnabled: false,
  gpgpuCount: 65536,
  gpgpuGravity: 0.2,
  gpgpuTurbulence: 0.4,
  gpgpuBounce: 0.65,
  gpgpuBounceRadius: 150,
  // Boundary clamp radius override (GS-06 plan 1 option B):
  // 0 = off, the legacy bounceRadius * 1.05 clamp applies and
  // the position variant is never selected. See
  // types/configGpgpu.ts.
  gpgpuBoundaryClampRadius: 0,
  gpgpuSeed: 1,
  gpgpuCustomForceEnabled: false,
  gpgpuCustomForceCode: '',
  gpgpuCustomForceCtrlValues: {},
  gpgpuForceOrder: '',
  gpgpuSize: 1.5,
  gpgpuSpeed: 1.0,
  gpgpuColor: '#88aaff',
  // Colour master switch (Layer 1 WP7 Phase A): default off —
  // see types/configGpgpu.ts. Off keeps every colour feature
  // resolved off and the draw byte-identical to the legacy
  // monochrome strings.
  gpgpuColorMasterEnabled: false,
  // Gaussian splat draw (Layer 1 WP7 Phase C1): default off —
  // see types/configGpgpu.ts. The scale / opacity multipliers
  // are neutral at 1 and the tint is white, so even the
  // enabled path starts from the baked parameters verbatim.
  gpgpuSplatEnabled: false,
  // Analytic anti-aliasing for the splat fragment (Area 3,
  // Phase 3B): default off — the stock fragment renders
  // byte-identically until the user opts in.
  gpgpuSplatAaEnabled: false,
  // Distance LOD (plan (3) unit S4): default off — the
  // splat supply stays byte-identical until opted in.
  gpgpuSplatLodEnabled: false,
  gpgpuSplatLodDistance: 1,
  gpgpuSplatStreamEnabled: false,
  gpgpuSplatStreamBudget: 1048576,
  // Splat-to-mesh conversion (ANGELO-SPLAT-MESH): default off —
  // the conversion path is never called until opted in.
  splatMeshEnabled: false,
  splatMeshTriangleBudget: 20000,
  // Point-cloud atlas supply (GS-14 stage 2, unit 3 =
  // R-A): default off — the points draw stays on the grid
  // supply until opted in.
  gpgpuAttrCloudAtlasEnabled: false,
  gpgpuSplatSh1Enabled: false,
  gpgpuSplatScale: 1,
  gpgpuSplatOpacity: 1,
  gpgpuSplatColor: '#ffffff',
  // Phase C2 supply: no slot named — the parameter bake stays
  // the uniform one until a slot (or 'velocity') is authored.
  gpgpuSplatScaleAttr: '',
  gpgpuSplatOpacityAttr: '',
  gpgpuOpacity: 0.7,
  gpgpuAudioReactive: false,
  gpgpuAudioBlast: 1.5,
  // Golden Showcase GS-01: treble blast gain. 0 = treble does
  // not contribute to the blast (pre-key behaviour, identical).
  gpgpuAudioTrebleBlast: 0,
  // Golden Showcase GS-01 (candidate E): tangential blast
  // gain. 0 = no swirl force is built or applied (pre-key
  // behaviour, identical).
  gpgpuAudioSwirl: 0,
  gpgpuTrailEnabled: false,
  gpgpuTrailLength: 8,
  gpgpuTrailFade: 0.75,
  gpgpuTrailVelocityScale: 1.0,
  // Trail mechanism (stage 4, S6): 'history' (default) is
  // the legacy snapshot ring, byte-identical. 'aux' drives
  // the level-1 Aux pool as the trail source; the emit keys
  // are read only in that mode.
  gpgpuTrailMode: 'history' as const,
  gpgpuTrailEmitInterval: 2,
  gpgpuTrailEmitRate: 1.0,
  gpgpuTrailAuxLife: 0,
  gpgpuGeomMode: 'point' as const,
  // Streaklet type (U7-7 M stage 2): inert unless gpgpuGeomMode
  // is 'streaklet'.
  gpgpuStreakletCount: 8,
  gpgpuStreakletSize: 4,
  gpgpuStreakletSeed: 1,
  gpgpuGeomVelocityAlign: false,
  gpgpuGeomScale: 1.0,
  // Geometry material extras + point shape (Kinetix integration B1b)
  gpgpuGeomEnvReflect: 0.0,
  // Image-based lighting (Phase AL): 0 = legacy fragment path.
  gpgpuGeomIblIntensity: 0.0,
  gpgpuGeomMetalness: 0.0,
  gpgpuGeomRoughness: 1.0,
  gpgpuGeomOpacity: 1.0,
  gpgpuOpacityMapSource: '',
  gpgpuSceneEnvIntensity: 0.0,
  // GEOM custom GLSL (Phase 16 stage 4): off / empty = stock shaders.
  gpgpuGeomCustomVertexEnabled: false,
  gpgpuGeomCustomVertexCode: '',
  gpgpuGeomCustomFragmentEnabled: false,
  gpgpuGeomCustomFragmentCode: '',
  // Foliage split (Phase 16 stage 5): 'follow' = gpgpuGeomMode.
  gpgpuGeomSpecies2Mode: 'follow' as const,
  gpgpuGeomSpecies3Mode: 'follow' as const,
  gpgpuGeomSpecies4Mode: 'follow' as const,
  // Per-zone OBJ sources (stage 4 S1): '' = follow gpgpuMorphObjSource.
  gpgpuGeomSpecies2ObjSource: '',
  gpgpuGeomSpecies3ObjSource: '',
  gpgpuGeomSpecies4ObjSource: '',
  gpgpuSpeciesSet: '',
  gpgpuPlacement: '',
  // Rule-based scatter placement (ANGELO-SCATTER): default
  // off with an empty spec — placement stays legacy verbatim.
  gpgpuRuleScatterEnabled: false,
  gpgpuRuleScatterSpec: '',
  gpgpuGeomSpinSpeed: 0.0,
  gpgpuGeomSpinRandom: 0,
  gpgpuGeomStretch: 0.0,
  gpgpuPointShape: 'soft' as const,
  gpgpuNBodyEnabled: false,
  gpgpuNBodyStrength: 1.0,
  gpgpuNBodyRepulsion: 5.0,
  gpgpuNBodySoftening: 2.0,
  gpgpuNBodySampleCount: 16,
  gpgpuNBodyPhysicsMode: false,
  gpgpuNBodyTreeMode: false,
  gpgpuVelColorEnabled: false,
  gpgpuVelColorHueMin: 200,
  gpgpuVelColorHueMax: 360,
  gpgpuVelColorSaturation: 0.9,
  gpgpuExtensionsEnabled: false,
  gpgpuAgeEnabled: false,
  gpgpuAgeMax: 8.0,
  gpgpuAgeMaxJitter: 0,
  gpgpuAgeFadeIn: 0.1,
  gpgpuAgeFadeOut: 0.2,
  // Lifecycle grammar (Phase AB): burst 1 disables the spawn gate
  // (whole pool live at t = 0, the legacy behaviour); kills off;
  // drag 1.1 is the legacy fixed damping; max speed 0 = uncapped.
  gpgpuSpawnRate: 1.0,
  gpgpuSpawnBurst: 1.0,
  gpgpuSpawnPulseInterval: 0,
  gpgpuSpawnPulseDuty: 0.3,
  // Pulse cycles + probability (Phase AX): 0 cycles = unlimited,
  // probability 1 = every cycle fires — both legacy.
  gpgpuSpawnPulseCycles: 0,
  gpgpuSpawnPulseProbability: 1,
  // Spawn order (Phase AX): 'hash' = the legacy hash order.
  gpgpuSpawnOrderMode: 'hash' as const,
  // Spawn burst event (Phase AX): disabled = no event.
  gpgpuSpawnEventEnabled: false,
  gpgpuSpawnEventTime: 2,
  gpgpuSpawnEventCount: 0.3,
  gpgpuSpawnEventSpeed: 2,
  gpgpuSpawnEventSpread: 0.5,
  // Spawn allocator (Grammar 2.0 stage 2, E2): absolute rate
  // 0 = off (the legacy fraction rate drives the gate);
  // envelope disabled with the identity curve; rule spawn
  // gate off. Every default keeps the shipped behaviour.
  gpgpuSpawnRateAbsolute: 0,
  gpgpuSpawnEnvelopeEnabled: false,
  gpgpuSpawnEnvelopeStart: 0,
  gpgpuSpawnEnvelopeStop: 0,
  gpgpuSpawnEnvelopeCurve: [0, 1, 1, 1],
  gpgpuSpawnRuleGateEnabled: false,
  gpgpuSpawnKinEnabled: false,
  gpgpuSpawnKinOnDeath: false,
  gpgpuSpawnKinOnCollision: false,
  gpgpuSpawnKinMaxTotal: 4096,
  gpgpuSpawnKinPerTrigger: 4,
  gpgpuSpawnKinMaxGeneration: 1,
  gpgpuCrowdFlowEnabled: false,
  gpgpuCrowdFlowStrength: 1,
  gpgpuCrowdPopulate: '',
  gpgpuCrowdStates: '',
  gpgpuCrowdVariation: 0,
  // Emission curve (Phase AJ): disabled, identity curve, 8 s period.
  gpgpuFreeCurvePoints: [0, 1, 1, 1],
  gpgpuEmissionCurveEnabled: false,
  gpgpuEmissionCurvePeriod: 8,
  // Named point attributes (Phase AK): slot names / generation
  // sources, every drive off (slot -1), group disabled — while no
  // consumer is active the attribute texture is never built and
  // the legacy path runs verbatim.
  gpgpuAttrNames: ['a', 'b', 'c', 'd'],
  gpgpuAttrSources: ['hash', 'species', 'radius', 'height'],
  // Bake-time attribute arithmetic (Phase BI): all empty = no
  // arithmetic, the bake is the legacy one bit-for-bit.
  gpgpuAttrExprs: ['', '', '', ''],
  // Dynamic attribute re-evaluation (Phase BO): disabled and a
  // 1-frame interval — while disabled the pass is never built
  // and the bake is the legacy one bit-for-bit.
  gpgpuAttrDynEnabled: false,
  gpgpuAttrDynInterval: 1,
  // Attribute feedback (Phase BV): disabled — while disabled
  // (or while no expression references p) the feedback pass is
  // never built and the stage-2 / bake behaviour is bit-for-bit
  // the legacy one.
  gpgpuAttrFeedbackEnabled: false,
  // Extended attribute slots (Phase 18 stage 1): names /
  // sources mirror the first set's defaults; while no enabled
  // pass reads an ext slot name the second texture is never
  // built, so these keys are inert at the defaults.
  gpgpuAttrNames2: ['i', 'j', 'k', 'l'],
  gpgpuAttrDefinitions: '',
  gpgpuAttrSources2: ['hash', 'species', 'radius', 'height'],
  gpgpuAttrExprs2: ['', '', '', ''],
  // Attribute chain stage (Phase 18 stage 1): disabled and all
  // expressions empty — the chain pass is never built and the
  // stage-1 texture reaches consumers verbatim.
  gpgpuAttrChainEnabled: false,
  gpgpuAttrChainExprs: ['', '', '', ''],
  // Attribute channel mappings (Layer 1 WP2 phase B2): the
  // mapping table (lib/gpgpuAttrMappings.ts). '' = no mappings
  // = the mapping stage is never built.
  gpgpuAttrMappings: '',
  gpgpuAttrSizeSlot: -1,
  gpgpuAttrSizeAmount: 1,
  gpgpuAttrBrightSlot: -1,
  gpgpuAttrBrightAmount: 1,
  // Colour drive (Phase CL): disabled — while disabled (or
  // while any of colorR/G/B is unassigned) the draw runs the
  // legacy path bit-identically.
  gpgpuAttrColorEnabled: false,
  gpgpuAttrForceSlot: -1,
  gpgpuAttrForceAmount: 1,
  gpgpuGroupEnabled: false,
  gpgpuGroupSlot: 0,
  gpgpuGroupMode: 'above' as const,
  gpgpuGroupLow: 0.25,
  gpgpuGroupHigh: 0.75,
  gpgpuGroupTarget: 'all' as const,
  gpgpuGroupInvert: false,
  gpgpuGroupsData: '',
  gpgpuParticleMaterials: '',
  gpgpuNamedLists: '',
  gpgpuParticleRules: '',
  gpgpuParticleRulesLive: '',
  gpgpuLifecycle: '',
  gpgpuRuleSets: '',
  gpgpuGroupRelations: '',
  gpgpuModuleStack: '',
  gpgpuMaterialLayers: '',
  // Neural material particles (Batch 3 Unit 6): opt-in, disabled by default.
  gpgpuNeuralMaterialEnabled: false,
  gpgpuNeuralMaterials: '',
  gpgpuParamCurves: '',
  // Pipeline graph (limit plan stage 5, slice S3): the
  // graph representation of the live rules + force order
  // (lib/pipelinePersist.ts). '' = no graph saved = the
  // row-list keys alone are the configuration, exactly as
  // before this key existed.
  gpgpuPipelineGraph: '',
  gpgpuPipelineGroupAssets: '',
  gpgpuPipelineGraphDefinitions: '',
  gpgpuRuleEvalInterval: 1,
  gpgpuRuleGroupSplitEnabled: false,
  gpgpuGroupRef: '',
  gpgpuGroupKillEnabled: false,
  gpgpuGroupColorEnabled: false,
  gpgpuKillBoundary: false,
  gpgpuKillMask: false,
  // Collision life (Phase 15): 0 / off = no contact cost.
  gpgpuCollisionLifeLoss: 0,
  gpgpuCollisionKill: false,
  gpgpuDrag: 1.1,
  gpgpuMaxSpeed: 0,
  gpgpuCurlEnabled: false,
  gpgpuCurlStrength: 1.0,
  gpgpuCurlScale: 0.008,
  gpgpuCurlSymmetry: 'none' as const,
  // Curl flavour + octaves (B3): legacy field by default.
  gpgpuCurlMode: 'curl' as const,
  gpgpuCurlOctaves: 1,
  gpgpuCurlSpeed: 1.0,
  gpgpuBoidsEnabled: false,
  gpgpuBoidsSeparation: 1.0,
  gpgpuBoidsAlignment: 0.5,
  gpgpuBoidsCohesion: 0.3,
  gpgpuBoidsRadius: 30.0,
  gpgpuDensityRepelEnabled: false,
  gpgpuDensityRepelStrength: 1.0,
  gpgpuDensityRepelRadius: 40.0,
  gpgpuAttractorEnabled: false,
  gpgpuAttractorType: 'lorenz' as const,
  gpgpuAttractorStrength: 1.0,
  gpgpuAttractorScale: 8.0,
  gpgpuAttractorSpaceMode: 'legacy' as const,
  // Strange Attractor unit 2 (Phase 27, 9-6 stage 1): the
  // '2号機' second parameter set, Aux2-style. The defaults
  // mirror unit 1 and the unit is disabled, so every existing
  // config behaves exactly as before; the shader chunk and
  // uniforms exist only in the attractor2 variant string.
  gpgpuAttractor2Enabled: false,
  gpgpuAttractor2Type: 'lorenz' as const,
  gpgpuAttractor2Strength: 1.0,
  gpgpuAttractor2Scale: 8.0,
  gpgpuAttractor2SpaceMode: 'legacy' as const,
  // Strange Attractor units 3 and 4 (Phase 29, 9-6 stage 2):
  // the replication machinery generalised — same defaults
  // discipline as unit 2 (mirror unit 1, disabled), so every
  // existing config behaves exactly as before; the shader
  // chunks and uniforms exist only in the attractor3 /
  // attractor4 variant strings.
  gpgpuAttractor3Enabled: false,
  gpgpuAttractor3Type: 'lorenz' as const,
  gpgpuAttractor3Strength: 1.0,
  gpgpuAttractor3Scale: 8.0,
  gpgpuAttractor3SpaceMode: 'legacy' as const,
  gpgpuAttractor4Enabled: false,
  gpgpuAttractor4Type: 'lorenz' as const,
  gpgpuAttractor4Strength: 1.0,
  gpgpuAttractor4Scale: 8.0,
  gpgpuAttractor4SpaceMode: 'legacy' as const,
  // Vortex
  gpgpuVortexEnabled: false,
  gpgpuVortexStrength: 1.0,
  gpgpuVortexTilt: 0.0,
  // Wind
  gpgpuWindEnabled: false,
  gpgpuWindStrength: 1.0,
  gpgpuWindX: 1.0,
  gpgpuWindY: 0.0,
  gpgpuWindZ: 0.0,
  gpgpuWindGust: 0.3,
  // Wind volume (Phase AL): placed sphere localising the wind.
  gpgpuWindVolumeEnabled: false,
  gpgpuWindVolumeX: 0.0,
  gpgpuWindVolumeY: 0.0,
  gpgpuWindVolumeZ: 0.0,
  gpgpuWindVolumeRadius: 60.0,
  gpgpuWindVolumeStrength: 1.0,
  // XP §3 wind mass/size link (unit xp3-wind-mass): -1 = off.
  gpgpuWindMassSlot: -1,
  // Field instances + layers (Grammar 2.0 stage 2, B1):
  // serialised JSON lists, empty = no instances (verbatim
  // legacy). See lib/gpgpuFieldInstances.ts.
  gpgpuFieldInstances: '',
  gpgpuFieldLayers: '',
  // Gravity Well
  gpgpuWellEnabled: false,
  gpgpuWellStrength: 1.0,
  gpgpuWellSoftening: 10.0,
  gpgpuWellOrbit: 0.5,
  // Multiple wells (B3): 1 = legacy single well at the origin.
  gpgpuWellCount: 1,
  gpgpuWellSpread: 70.0,
  // Elastic Spring
  gpgpuElasticEnabled: false,
  gpgpuElasticStrength: 0.5,
  // Magnetic
  gpgpuMagneticEnabled: false,
  gpgpuMagneticStrength: 1.0,
  gpgpuMagneticBX: 0.0,
  gpgpuMagneticBY: 1.0,
  gpgpuMagneticBZ: 0.0,
  // SPH Fluid
  gpgpuSphEnabled: false,
  gpgpuSphAdaptiveEnabled: false,
  // Particle Sleeping calm threshold (C-group C7 key-ification,
  // plan A): drives the sleepSpeed of lib/webgpuSleeping.ts
  // through the wiring. Default 2.5 = the value the internal
  // constant carried, so default behaviour is unchanged.
  gpgpuParticleSleepSpeed: 2.5,
  gpgpuSphAdaptiveAutoEnabled: false,
  gpgpuSpeculativeSimEnabled: false,
  gpgpuSphPressure: 3.0,
  gpgpuSphViscosity: 0.5,
  gpgpuSphRadius: 40.0,
  gpgpuSphRestDensity: 2.0,
  // Surface tension (Phase AB, cohesion approximation): 0 = off.
  gpgpuSphSurfaceTension: 0,
  // Surface selectivity (Phase 15): 0 = isotropic cohesion (AB).
  gpgpuSphSurfaceSelectivity: 0,
  // Surface tension, Akinci form (Phase 24): 0 = off. An
  // independent second model beside the AB cohesion above —
  // the two add, and each can be zeroed on its own.
  gpgpuSphSurfaceTensionAkinci: 0,
  // Akinci coefficient mode (surface force family):
  // 'coefficient' = the key is the strength (legacy).
  gpgpuSphSurfaceTensionAkinciMode: 'coefficient',
  // Sheeter (surface force family): 0 = off (chunk absent).
  gpgpuSheeterStrength: 0,
  gpgpuSheeterSurfaceThreshold: 0.15,
  gpgpuSheeterRange: 40.0,
  // Grains (Phase AQ, DEM-style contact solver): disabled = off.
  gpgpuGrainsEnabled: false,
  gpgpuGrainsSize: 8.0,
  gpgpuGrainsStiffness: 2.0,
  gpgpuGrainsFriction: 0.6,
  gpgpuGrainsCohesion: 0,
  gpgpuGrainsRestitution: 0,
  gpgpuGrainsRestDamping: 0.5,
  // Angle of repose, direct (Phase BB): 0 = off (friction rules).
  gpgpuGrainsReposeAngle: 0,
  // Position projection (Phase 19): full strength while Grains
  // is on; Grains off never reaches the segment.
  gpgpuGrainsProjection: 1,
  // Neighbourhood scan (Phase 19): 0 = legacy subsample.
  gpgpuGrainsNeighborhood: 0,
  // Pile solver (Grains Stage C): off by default — the H8
  // density recipe (iterations 3, h = 2 x grain size, rho0 =
  // FCC lattice density x 1.1, XSPH 0.5 with the settle gate)
  // runs only while this is on AND Grains itself is on.
  gpgpuGrainsPileEnabled: false,
  gpgpuPbfDensityEnabled: false,
  gpgpuPbfDensityCompliance: 0,
  gpgpuGrainsIterations: 3,
  gpgpuGrainsSupportScale: 2.0,
  gpgpuGrainsRestDensityFactor: 1.1,
  gpgpuGrainsXsphStrength: 0.5,
  gpgpuGrainsVelocityBlend: 1.0,
  gpgpuGrainsDemEnabled: false,
  gpgpuGrainsDemSubsteps: 64,
  gpgpuGrainsDemStiffness: 1.0,
  gpgpuGrainsDemTangentialRatio: 0.5,
  gpgpuGrainsDemRollingFriction: 0.46,
  gpgpuGrainsDemClump: 0,
  gpgpuGrainsDemClumpShape: 0,
  gpgpuGrainsDemLocalDamping: 0,
  gpgpuGrainsDemHistorySlots: 12,
  gpgpuGrainsDemAutoQuality: false,
  // MPM sand solver (GS-18 W2): off by default — no preset
  // enables it, and an off config is bit-identical to before.
  // Resolved in lib/gpgpuMpm.ts (resolveMpm).
  gpgpuMpmEnabled: false,
  gpgpuMpmGridResolution: 128,
  gpgpuMpmSubsteps: 64,
  gpgpuMpmMaterialPreset: 0,
  gpgpuMpmPhi: 35,
  gpgpuMpmTensileCutoff: 0,
  gpgpuMpmHardening: 0,
  gpgpuMpmYoungsModulus: 100000,
  gpgpuMpmPoissonRatio: 0.3,
  gpgpuMpmDensity: 1000,
  gpgpuMpmAlphaScale: 1.0,
  gpgpuMpmDomainSize: 2.0,
  gpgpuMpmSubstepMaxDt: 0.00025,
  gpgpuMpmMaxSubsteps: 240,
  gpgpuMpmFloorNoslipLowest: false,
  // Pyro (Phase AS, particle-side temperature / buoyancy solver):
  // disabled = off. Buoyancy is in gravity units (1.2 at full
  // temperature out-lifts the default gravity 0.2 and gravity 1.0
  // alike); Cooling is the exponent of the age cooling curve.
  gpgpuPyroEnabled: false,
  gpgpuPyroTemperature: 1.0,
  gpgpuPyroBuoyancy: 1.2,
  gpgpuPyroCooling: 1.0,
  gpgpuPyroDisturbance: 1.0,
  gpgpuPyroDisturbanceHeat: 1.0,
  // Phase CA: Pyro grid solver (see types/configGpgpu.ts).
  // Disabled = no allocation, no passes, bit-identical output.
  gpgpuPyroGridEnabled: false,
  gpgpuPyroGridResolution: 0,
  gpgpuPyroGridJacobiIterations: 16,
  // Phase CB: coupling / vorticity / combustion (all inert at 0).
  gpgpuPyroGridBlend: 0,
  gpgpuPyroGridTransfer: 1.0,
  gpgpuPyroVorticityEpsilon: 0,
  gpgpuPyroFuelRate: 0,
  // WP23 smoke rows: authored source list for the grid solver
  // (JSON, lib/pyroSources.ts). '' = inactive: the legacy single
  // source runs, bit-identical.
  gpgpuPyroSources: '',
  gpgpuPyroShapes: '',
  // WP23 V5: radiative cooling of the grid temperature field
  // (Stefan-Boltzmann shape, twin in lib/pyroGrid.ts).
  // 0 = off, bit-identical output.
  gpgpuPyroRadiativeCooling: 0,
  // U2-3: V3 species combustion wiring (second scalar atlas).
  // false = the shipped fuel-only reaction, bit-identical.
  gpgpuPyroSpeciesEnabled: false,
  // U7-4 V9: uprez detail stage (see types/configGpgpu.ts).
  // false = the stage does not exist, bit-identical output.
  gpgpuPyroUprezEnabled: false,
  gpgpuPyroUprezStrength: 0.5,
  gpgpuPyroUprezSeed: 0,
  gpgpuPyroVolumeRender: 'fog' as const,
  gpgpuPyroVolumeSteps: 0,
  gpgpuPyroVolumeDensity: 1.0,
  gpgpuPyroVolumeShadowSteps: 0,
  // Foundation Ki-7 (multi-scatter approximation, stage 1):
  // both 0 = the current single-scatter formula, bit-identical.
  // The shader terms land in Wave C; the keys are inert until then.
  gpgpuPyroVolumeMultiScatter: 0,
  gpgpuPyroVolumePhaseG: 0,
  // Phase CC: CSG panel state (see types/configGpgpu.ts).
  // Disabled = no worker, no WASM, bit-identical output.
  gpgpuCsgEnabled: false,
  gpgpuCsgPrimitiveA: 'cube' as const,
  gpgpuCsgPrimitiveB: 'sphere' as const,
  gpgpuCsgOperation: 'difference' as const,
  gpgpuCsgSizeA: 2,
  gpgpuCsgSizeB: 2,
  gpgpuCsgSegments: 32,
  gpgpuCsgOffsetAX: 0,
  gpgpuCsgOffsetAY: 0,
  gpgpuCsgOffsetAZ: 0,
  gpgpuCsgOffsetBX: 1,
  gpgpuCsgOffsetBY: 0,
  gpgpuCsgOffsetBZ: 0,
  gpgpuCsgExtrudeProfile: 'square' as const,
  gpgpuCsgExtrudeHeight: 1,
  gpgpuCsgExtrudeTwist: 0,
  gpgpuCsgExtrudeScaleTop: 1,
  gpgpuCsgExtrudeDivisions: 0,
  gpgpuCsgMeshObjText: `v 1.4700 0.0000 0.0000
v 1.3470 0.0000 0.2970
v 1.0500 0.0000 0.4200
v 0.7530 0.0000 0.2970
v 0.6300 0.0000 0.0000
v 0.7530 0.0000 -0.2970
v 1.0500 0.0000 -0.4200
v 1.3470 0.0000 -0.2970
v 1.3244 0.6378 0.0000
v 1.2136 0.5844 0.2970
v 0.9460 0.4556 0.4200
v 0.6784 0.3267 0.2970
v 0.5676 0.2733 0.0000
v 0.6784 0.3267 -0.2970
v 0.9460 0.4556 -0.4200
v 1.2136 0.5844 -0.2970
v 0.9165 1.1493 0.0000
v 0.8398 1.0531 0.2970
v 0.6547 0.8209 0.4200
v 0.4695 0.5887 0.2970
v 0.3928 0.4926 0.0000
v 0.4695 0.5887 -0.2970
v 0.6547 0.8209 -0.4200
v 0.8398 1.0531 -0.2970
v 0.3271 1.4331 0.0000
v 0.2997 1.3132 0.2970
v 0.2336 1.0237 0.4200
v 0.1676 0.7341 0.2970
v 0.1402 0.6142 0.0000
v 0.1676 0.7341 -0.2970
v 0.2336 1.0237 -0.4200
v 0.2997 1.3132 -0.2970
v -0.3271 1.4331 0.0000
v -0.2997 1.3132 0.2970
v -0.2336 1.0237 0.4200
v -0.1676 0.7341 0.2970
v -0.1402 0.6142 0.0000
v -0.1676 0.7341 -0.2970
v -0.2336 1.0237 -0.4200
v -0.2997 1.3132 -0.2970
v -0.9165 1.1493 0.0000
v -0.8398 1.0531 0.2970
v -0.6547 0.8209 0.4200
v -0.4695 0.5887 0.2970
v -0.3928 0.4926 0.0000
v -0.4695 0.5887 -0.2970
v -0.6547 0.8209 -0.4200
v -0.8398 1.0531 -0.2970
v -1.3244 0.6378 0.0000
v -1.2136 0.5844 0.2970
v -0.9460 0.4556 0.4200
v -0.6784 0.3267 0.2970
v -0.5676 0.2733 0.0000
v -0.6784 0.3267 -0.2970
v -0.9460 0.4556 -0.4200
v -1.2136 0.5844 -0.2970
v -1.4700 0.0000 0.0000
v -1.3470 0.0000 0.2970
v -1.0500 0.0000 0.4200
v -0.7530 0.0000 0.2970
v -0.6300 0.0000 0.0000
v -0.7530 0.0000 -0.2970
v -1.0500 0.0000 -0.4200
v -1.3470 0.0000 -0.2970
v -1.3244 -0.6378 0.0000
v -1.2136 -0.5844 0.2970
v -0.9460 -0.4556 0.4200
v -0.6784 -0.3267 0.2970
v -0.5676 -0.2733 0.0000
v -0.6784 -0.3267 -0.2970
v -0.9460 -0.4556 -0.4200
v -1.2136 -0.5844 -0.2970
v -0.9165 -1.1493 0.0000
v -0.8398 -1.0531 0.2970
v -0.6547 -0.8209 0.4200
v -0.4695 -0.5887 0.2970
v -0.3928 -0.4926 0.0000
v -0.4695 -0.5887 -0.2970
v -0.6547 -0.8209 -0.4200
v -0.8398 -1.0531 -0.2970
v -0.3271 -1.4331 0.0000
v -0.2997 -1.3132 0.2970
v -0.2336 -1.0237 0.4200
v -0.1676 -0.7341 0.2970
v -0.1402 -0.6142 0.0000
v -0.1676 -0.7341 -0.2970
v -0.2336 -1.0237 -0.4200
v -0.2997 -1.3132 -0.2970
v 0.3271 -1.4331 0.0000
v 0.2997 -1.3132 0.2970
v 0.2336 -1.0237 0.4200
v 0.1676 -0.7341 0.2970
v 0.1402 -0.6142 0.0000
v 0.1676 -0.7341 -0.2970
v 0.2336 -1.0237 -0.4200
v 0.2997 -1.3132 -0.2970
v 0.9165 -1.1493 0.0000
v 0.8398 -1.0531 0.2970
v 0.6547 -0.8209 0.4200
v 0.4695 -0.5887 0.2970
v 0.3928 -0.4926 0.0000
v 0.4695 -0.5887 -0.2970
v 0.6547 -0.8209 -0.4200
v 0.8398 -1.0531 -0.2970
v 1.3244 -0.6378 0.0000
v 1.2136 -0.5844 0.2970
v 0.9460 -0.4556 0.4200
v 0.6784 -0.3267 0.2970
v 0.5676 -0.2733 0.0000
v 0.6784 -0.3267 -0.2970
v 0.9460 -0.4556 -0.4200
v 1.2136 -0.5844 -0.2970
f 1 9 2
f 9 10 2
f 2 10 3
f 10 11 3
f 3 11 4
f 11 12 4
f 4 12 5
f 12 13 5
f 5 13 6
f 13 14 6
f 6 14 7
f 14 15 7
f 7 15 8
f 15 16 8
f 8 16 1
f 16 9 1
f 9 17 10
f 17 18 10
f 10 18 11
f 18 19 11
f 11 19 12
f 19 20 12
f 12 20 13
f 20 21 13
f 13 21 14
f 21 22 14
f 14 22 15
f 22 23 15
f 15 23 16
f 23 24 16
f 16 24 9
f 24 17 9
f 17 25 18
f 25 26 18
f 18 26 19
f 26 27 19
f 19 27 20
f 27 28 20
f 20 28 21
f 28 29 21
f 21 29 22
f 29 30 22
f 22 30 23
f 30 31 23
f 23 31 24
f 31 32 24
f 24 32 17
f 32 25 17
f 25 33 26
f 33 34 26
f 26 34 27
f 34 35 27
f 27 35 28
f 35 36 28
f 28 36 29
f 36 37 29
f 29 37 30
f 37 38 30
f 30 38 31
f 38 39 31
f 31 39 32
f 39 40 32
f 32 40 25
f 40 33 25
f 33 41 34
f 41 42 34
f 34 42 35
f 42 43 35
f 35 43 36
f 43 44 36
f 36 44 37
f 44 45 37
f 37 45 38
f 45 46 38
f 38 46 39
f 46 47 39
f 39 47 40
f 47 48 40
f 40 48 33
f 48 41 33
f 41 49 42
f 49 50 42
f 42 50 43
f 50 51 43
f 43 51 44
f 51 52 44
f 44 52 45
f 52 53 45
f 45 53 46
f 53 54 46
f 46 54 47
f 54 55 47
f 47 55 48
f 55 56 48
f 48 56 41
f 56 49 41
f 49 57 50
f 57 58 50
f 50 58 51
f 58 59 51
f 51 59 52
f 59 60 52
f 52 60 53
f 60 61 53
f 53 61 54
f 61 62 54
f 54 62 55
f 62 63 55
f 55 63 56
f 63 64 56
f 56 64 49
f 64 57 49
f 57 65 58
f 65 66 58
f 58 66 59
f 66 67 59
f 59 67 60
f 67 68 60
f 60 68 61
f 68 69 61
f 61 69 62
f 69 70 62
f 62 70 63
f 70 71 63
f 63 71 64
f 71 72 64
f 64 72 57
f 72 65 57
f 65 73 66
f 73 74 66
f 66 74 67
f 74 75 67
f 67 75 68
f 75 76 68
f 68 76 69
f 76 77 69
f 69 77 70
f 77 78 70
f 70 78 71
f 78 79 71
f 71 79 72
f 79 80 72
f 72 80 65
f 80 73 65
f 73 81 74
f 81 82 74
f 74 82 75
f 82 83 75
f 75 83 76
f 83 84 76
f 76 84 77
f 84 85 77
f 77 85 78
f 85 86 78
f 78 86 79
f 86 87 79
f 79 87 80
f 87 88 80
f 80 88 73
f 88 81 73
f 81 89 82
f 89 90 82
f 82 90 83
f 90 91 83
f 83 91 84
f 91 92 84
f 84 92 85
f 92 93 85
f 85 93 86
f 93 94 86
f 86 94 87
f 94 95 87
f 87 95 88
f 95 96 88
f 88 96 81
f 96 89 81
f 89 97 90
f 97 98 90
f 90 98 91
f 98 99 91
f 91 99 92
f 99 100 92
f 92 100 93
f 100 101 93
f 93 101 94
f 101 102 94
f 94 102 95
f 102 103 95
f 95 103 96
f 103 104 96
f 96 104 89
f 104 97 89
f 97 105 98
f 105 106 98
f 98 106 99
f 106 107 99
f 99 107 100
f 107 108 100
f 100 108 101
f 108 109 101
f 101 109 102
f 109 110 102
f 102 110 103
f 110 111 103
f 103 111 104
f 111 112 104
f 104 112 97
f 112 105 97
f 105 1 106
f 1 2 106
f 106 2 107
f 2 3 107
f 107 3 108
f 3 4 108
f 108 4 109
f 4 5 109
f 109 5 110
f 5 6 110
f 110 6 111
f 6 7 111
f 111 7 112
f 7 8 112
f 112 8 105
f 8 1 105`,
  gpgpuCsgExtrudeCustomText: '0, 1.1\n-0.2939, 0.4045\n-1.0462, 0.3399\n-0.4755, -0.1545\n-0.6466, -0.8899\n0, -0.5\n0.6466, -0.8899\n0.4755, -0.1545\n1.0462, 0.3399\n0.2939, 0.4045',
  gpgpuCsgFinish: 'none' as const,
  gpgpuCsgRefineDivisions: 2,
  gpgpuCsgMeshObjTextB: '',
  gpgpuCsgMorphBackupObjText: '',
  gpgpuCsgHistoryJson: '',
  // Vector Field
  gpgpuVFieldEnabled: false,
  gpgpuVFieldType: 'spiral' as const,
  gpgpuVFieldStrength: 1.0,
  gpgpuVFieldScale: 0.005,
  gpgpuLevyEnabled: false,
  gpgpuLevyStrength: 2.0,
  gpgpuLevyRate: 6.0,
  gpgpuKuramotoEnabled: false,
  gpgpuKuramotoCoupling: 2.0,
  gpgpuKuramotoSpread: 1.0,
  gpgpuKuramotoRadius: 60,
  gpgpuKuramotoInfluence: 0.8,
  // Particle Life
  gpgpuParticleLifeEnabled: false,
  gpgpuParticleLifePreset: 'cells' as const,
  gpgpuParticleLifeSpecies: 4,
  gpgpuParticleLifeStrength: 1.0,
  gpgpuParticleLifeRadius: 60,
  gpgpuParticleLifeFriction: 0.85,
  gpgpuParticleLifeSeed: 1,
  // Group force house (unit U2-2): off by default — no
  // declared pair is fed, no variant stands.
  gpgpuGroupForceEnabled: false,
  gpgpuGroupForceStrength: 1.0,
  gpgpuGroupForceRadius: 60,
  gpgpuGroupForceCollideStrength: 1.0,
  // Shape collision (unit U3-5): off by default — no shape
  // is drawn, no variant stands.
  gpgpuShapeCollisionEnabled: false,
  gpgpuShapeCollisionData: '',
  gpgpuShapeCollisionRestitution: 0.2,
  gpgpuShapeCollisionFriction: 0.4,
  gpgpuShapeCollisionProjection: 1.0,
  // Behaviour semantics (Phase AA1): all behaviour terms off /
  // uncapped by default — the matrix-only legacy behaviour.
  gpgpuParticleLifePursue: 0,
  gpgpuParticleLifeEvade: 0,
  // Predator-Prey semantics (stage 2 B6): off by default —
  // no generated rules, no REP neighbourhood supply.
  gpgpuPredationEnabled: false,
  gpgpuPredationOutcome: 'kill' as const,
  gpgpuPredationBirth: true,
  gpgpuPredationStrike: 1,
  // B6 follow-up: persistence + activation grace, both at
  // the identity (1 evaluation = the original immediate
  // strike; 0 seconds = no grace window).
  gpgpuPredationStrikeFrames: 1,
  gpgpuPredationGraceSeconds: 0,
  gpgpuParticleLifeVisionRange: 120,
  gpgpuParticleLifeVisionAngle: 360,
  gpgpuParticleLifeMaxSpeed: 0,
  gpgpuParticleLifeMeanderAmount: 0,
  gpgpuParticleLifeMeanderScale: 1,
  // Meander promotion (stage 2 B7): standalone chunk off —
  // the wander term stays inside the Particle Life block.
  gpgpuMeanderEnabled: false,
  // Obstacle avoidance (Phase AB): 0 = off (Steering stays
  // pursue / evade only, the Phase AA behaviour).
  gpgpuParticleLifeAvoid: 0,
  // General steering avoidance (Phase 15): 0 = off.
  gpgpuSteerAvoid: 0,
  gpgpuSteerAvoidRange: 0,
  // Crowd state machine + lanes (Round 84 gap 2, stage 1):
  // off = byte-identical; defaults per spec R84-02 §1.4/§2.
  gpgpuCrowdEnabled: false,
  gpgpuCrowdAvoidRange: 0,
  gpgpuCrowdOrcaEnabled: false,
  gpgpuCrowdOrcaTimeHorizon: 2,
  gpgpuCrowdOrcaRadius: 0,
  gpgpuCrowdAvoidHysteresis: 0.2,
  gpgpuCrowdIdleSpeed: 0.05,
  gpgpuCrowdIdleSpeedOut: 0.1,
  gpgpuCrowdIdleRadius: 0,
  gpgpuCrowdIdleDamping: 0.9,
  gpgpuCrowdLaneCount: 1,
  gpgpuCrowdLaneWidth: 20,
  gpgpuCrowdLaneOffset: 0,
  gpgpuCrowdLaneLateralGain: 1,
  gpgpuCrowdLaneLookAheadScale: 1,
  gpgpuCrowdMultiObstacleEnabled: false,
  // Crowd steering (Phase 20 stage 2): off = byte-identical.
  gpgpuSteerSeekEnabled: false,
  gpgpuSteerSeekMode: 'seek' as const,
  gpgpuSteerSeekStrength: 1,
  gpgpuSteerSeekMaxSpeed: 1,
  gpgpuSteerSeekMaxForce: 0,
  gpgpuSteerSeekTargetX: 0,
  gpgpuSteerSeekTargetY: 0,
  gpgpuSteerSeekTargetZ: 0,
  gpgpuSteerSeekTarget1X: 0,
  gpgpuSteerSeekTarget1Y: 0,
  gpgpuSteerSeekTarget1Z: 0,
  gpgpuSteerSeekSlowingRadius: 50,
  gpgpuSteerSeekStateSlot: 0,
  gpgpuSteerSeekStateThreshold: 0.5,
  gpgpuSteerSeekPath: '',
  gpgpuSteerSeekPathLookAhead: 20,
  gpgpuSteerSeekPathRadius: 0,
  gpgpuSteerSeekPaths: '',
  gpgpuSteerSeekPathSvg: '',
  gpgpuSteerSeekPathSvgScale: 100,
  gpgpuSteerSeekPathSlot: -1,
  gpgpuCurveAssets: '',
  gpgpuShapeGraphAssets: '',
  gpgpuShapeAuthoring: '',
  gpgpuShapeStack: '',
  gpgpuXpbdGoals: '',
  gpgpuBindConstraints: '',
  gpgpuSolverProfile: '',
  gpgpuCurveSweepEnabled: false,
  gpgpuCurveSweepRadius: 0.05,
  gpgpuCurveSweepSides: 8,
  gpgpuPathFollowEnabled: false,
  gpgpuPathFollowStrength: 1,
  gpgpuPathFollowPathIndex: 0,
  gpgpuPathFollowSpeeds: [],
  gpgpuPathFollowAttachEnabled: false,
  gpgpuPathFollowAttachStrength: 1,
  gpgpuPathFollowAttachRadius: 0,
  gpgpuPathFollowAttachRelease: 0,
  // Speed / relative drag / Spin (stage 2, B3): all inert at
  // these defaults (target 0 = off, drag rate 0 = off, spin
  // disabled) — see lib/gpgpuSpeedDragSpin.ts.
  gpgpuTargetSpeed: 0,
  gpgpuTargetSpeedBlend: 1,
  gpgpuTargetSpeedSlot: -1,
  gpgpuRelDragRate: 0,
  gpgpuRelDragWindSpeed: 30,
  gpgpuRelDragSlot: -1,
  gpgpuSpinEnabled: false,
  gpgpuSpinSpeed: 0,
  gpgpuSpinRandom: 0,
  gpgpuSpinDamping: 0,
  gpgpuSpinSlot: -1,
  // Orientation channel (stage 4, S2): disabled at rest —
  // no pass stands and the geometry vertex keeps its stock
  // string. Speed is rad/s (1.0 when enabled).
  gpgpuOrientEnabled: false,
  gpgpuOrientMode: 'axis' as const,
  gpgpuOrientSpeed: 1,
  gpgpuOrientRandom: 0,
  gpgpuOrientDamping: 0,
  gpgpuOrientSlot: -1,
  // Liquid solver (stage 6, L0): disabled at rest — no pass
  // stands and the stock shader strings stay byte-identical.
  // The iteration / substep defaults only take effect while
  // gpgpuLiquidEnabled is on.
  gpgpuLiquidEnabled: false,
  gpgpuLiquidSortReuseXFrame: true,
  gpgpuLiquidDensityIterations: 2,
  gpgpuLiquidDivergenceIterations: 2,
  gpgpuLiquidSubstepMaxDt: 0.002,
  gpgpuLiquidMaxSubsteps: 12,
  gpgpuLiquidErrorTolerance: 0.01,
  gpgpuLiquidCflEnabled: false,
  gpgpuLiquidCflNumber: 0.4,
  gpgpuLiquidCflMinSubsteps: 3,
  gpgpuLiquidAdaptiveEnabled: false,
  gpgpuLiquidFroudeScale: 1,
  // Spring (to spawn pos)
  gpgpuSpringEnabled: false,
  gpgpuSpringStrength: 1.0,
  // Morph Targets (Kinetix integration B1a)
  gpgpuMorphEnabled: false,
  gpgpuMorphTarget: 'trefoil' as const,
  // Morph text font (E3): '' = the layer-2 TextMap family
  // (legacy). A family name here is saved with the config so
  // text morph / text emission presets reproduce.
  gpgpuMorphTextFont: '',
  gpgpuMorphNoiseMapEnabled: false,
  gpgpuMorphStrength: 3.0,
  gpgpuMorphScale: 1.0,
  gpgpuMorphJitter: 0.12,
  gpgpuMorphOrbitSpeed: 0.3,
  gpgpuMorphSvgSource: '',
  gpgpuMorphObjSource: '',
  // OBJ modes (Phase O): surface / 0 reproduce Phase J bit-for-bit.
  gpgpuMorphObjSampleMode: 'surface' as const,
  gpgpuMorphObjNormalSpeed: 0,
  gpgpuMorphReplicaCount: 1,
  gpgpuMorphReplicaSpacing: 0.6,
  gpgpuMorphReplicaAxis: 'x' as const,
  gpgpuMorphReplicaRotation: 0,
  gpgpuMorphReplicaScaleStep: 1,
  gpgpuMorphReplicaPhaseStep: 0,
  gpgpuMorphReplicaAgeStep: 0,
  // Replica independent sim (Phase W2): off by default = the
  // shared simulation, bit-identical to v1.25.0.
  gpgpuMorphReplicaIndependent: false,
  gpgpuMorphReplicaDivergence: 1,
  // Terrain (Phase L): seeded fBm height field for the 'terrain'
  // morph target. Only read when the target is 'terrain'.
  gpgpuMorphTerrainAmplitude: 0.55,
  gpgpuMorphTerrainFrequency: 1.6,
  gpgpuMorphTerrainOctaves: 4,
  gpgpuMorphTerrainSeed: 0,
  // Terrain recipes (Phase AI): 'fbm' default = the Phase L field.
  gpgpuMorphTerrainKind: 'fbm' as const,
  gpgpuMorphTerrainTerraceSteps: 6,
  // Terrain erosion (Phase AP): Water 0 + Thermal 0 = the grammar
  // resolves to null and the field stays the analytic original.
  gpgpuMorphTerrainErosionWater: 0,
  gpgpuMorphTerrainErosionDroplets: 1,
  gpgpuMorphTerrainErosionDeposit: 0.3,
  gpgpuMorphTerrainErosionThermal: 0,
  gpgpuMorphTerrainErosionTalus: 0.5,
  gpgpuMorphTerrainErosionThermalPasses: 24,
  gpgpuMorphTerrainErosionSeed: 0,
  // Erosion mask (Phase 20 stage 3): off by default (identity).
  gpgpuMorphTerrainErosionMaskMode: 'off' as const,
  gpgpuMorphTerrainErosionMaskImageGrid: [],
  gpgpuMorphTerrainErosionMaskDrawnGrid: [],
  gpgpuMorphTerrainErosionMaskStrength: 1,
  gpgpuMorphTerrainErosionMaskInvert: false,
  gpgpuMorphTerrainErosionMaskLow: 0,
  gpgpuMorphTerrainErosionMaskHigh: 1,
  // Terrain scatter grammar (Phase AI): off by default; the
  // sub-keys at these values resolve to the legacy tiling anyway.
  gpgpuMorphScatterEnabled: false,
  gpgpuMorphScatterDensity: 1,
  gpgpuMorphScatterHeightMin: 0,
  gpgpuMorphScatterHeightMax: 1,
  gpgpuMorphScatterSlopeMax: 1,
  gpgpuMorphScatterAlignNormal: 0,
  gpgpuMorphScatterSpecies: 1,
  // Scatter finishing (Phase AX): all 0 = the Phase AI bake verbatim.
  gpgpuMorphScatterScaleRandom: 0,
  gpgpuMorphScatterRotRandom: 0,
  gpgpuMorphScatterBend: 0,
  // PCG rule graph (Phase 18 stage 3): off and default graph.
  gpgpuPcgGraphEnabled: false,
  gpgpuPcgGraphData: '',
  // Terrain collider (Phase AI): off by default = legacy path.
  gpgpuTerrainColliderEnabled: false,
  gpgpuTerrainColliderBounce: 0.5,
  gpgpuTerrainColliderFriction: 0.25,
  // Path placement (Phase S): 'off' default = legacy random pick.
  // Only read when the morph target is 'svg'.
  gpgpuMorphPathMode: 'off' as const,
  gpgpuMorphPathWriteOnStart: 0,
  gpgpuMorphPathWriteOnEnd: 1,
  gpgpuMorphPathTaper: 0,
  gpgpuMorphPathTaperShape: 'linear' as const,
  gpgpuMorphPathSubpathMode: 'proportional' as const,
  // Path offset (Phase AM): 0 = the authored geometry itself.
  gpgpuMorphPathOffset: 0,
  gpgpuMorphTextOnPathEnabled: false,
  gpgpuMorphTextOnPathDelay: 0,
  gpgpuMorphTextOnPathSize: 1,
  // Per-glyph deformation (Phase AM): all 0 = AF2 bake verbatim.
  gpgpuMorphTextOnPathGlyphScale: 0,
  gpgpuMorphTextOnPathGlyphRotate: 0,
  gpgpuMorphTextOnPathGlyphFade: 0,
  // Vertical text on path (Phase 17): OFF = AF2 single-line layout.
  gpgpuMorphTextOnPathVertical: false,
  // Contour target (Phase AM): trace the TextMap raster at the
  // media threshold by default.
  gpgpuMorphContourSource: 'text' as const,
  gpgpuMorphContourThreshold: 0.3,
  gpgpuMorphPolygonSides: 6,
  // Freestyle edges (render family): threshold 35 degrees,
  // all three classes on — the classic freestyle line set.
  gpgpuFreestyleCreaseAngle: 35,
  gpgpuFreestyleSilhouette: true,
  gpgpuFreestyleCrease: true,
  gpgpuFreestyleBorder: true,
  // Voronoi fracture (Phase AG): off = legacy bake bit-identical.
  gpgpuMorphFractureEnabled: false,
  gpgpuMorphFractureCells: 12,
  gpgpuMorphFractureSeed: 1,
  gpgpuMorphFractureGap: 0.25,
  // Fragment collection (Phase 17 stage 4): '' = no saved division.
  gpgpuFragmentCollectionJson: '',
  // Fragment restore (Phase 20 stage 1): off = saved division never applied.
  gpgpuFragmentCollectionRestoreEnabled: false,
  // Morph-surface fibers (Phase AG): off = nothing drawn.
  gpgpuMorphFiberEnabled: false,
  gpgpuMorphFiberCount: 600,
  gpgpuMorphFiberLength: 0.35,
  gpgpuMorphFiberCurl: 0.4,
  // Fiber grooming (Phase AL): zero direction / 0 var = AG behaviour.
  gpgpuMorphFiberGroomX: 0.0,
  gpgpuMorphFiberGroomY: 0.0,
  gpgpuMorphFiberGroomZ: 0.0,
  gpgpuMorphFiberGroomAlign: 0.0,
  gpgpuMorphFiberLengthVar: 0.0,
  // Fiber root source / groom field (Phase 15): defaults = AG/AL paths.
  gpgpuMorphFiberRootSource: 'morph' as const,
  gpgpuMorphFiberGroomField: 'uniform' as const,
  gpgpuMorphFiberGroomFieldScale: 1.0,
  gpgpuMorphFiberSource: 'parametric' as const,
  gpgpuMorphFiberGuideRadius: 0.5,
  gpgpuMorphFiberGroomMap: '',
  // Dynamic strands (E03 stage 1): defaults reproduce the S1a
  // twin's registered scenario; Enabled false = inert.
  gpgpuStrandEnabled: false,
  gpgpuStrandCount: 64,
  gpgpuStrandSegments: 8,
  gpgpuStrandLength: 80,
  gpgpuStrandRootSpacing: 12,
  gpgpuStrandStretch: 1.0,
  gpgpuStrandBend: 0.9,
  gpgpuStrandDamping: 0.01,
  gpgpuStrandTwistTorque: 0,
  gpgpuStrandTwistRigidity: 1000,
  gpgpuStrandRibbonWidth: 0,
  gpgpuStrandScatterEnabled: false,
  gpgpuStrandScatterRoughness: 7.5,
  gpgpuStrandScatterShift: -7.5,
  gpgpuStrandScatterAbsorption: 0.5,
  gpgpuStrandScatterIndex: 1.55,
  // Shape stamping (Phase AA3): only read in path mode 'stamp'.
  gpgpuMorphStampSpacing: 0.125,
  gpgpuMorphStampSize: 0.18,
  gpgpuMorphStampShape: 'disc' as const,
  gpgpuMorphStampAlign: true,
  // Form-dedicated deformation (Phase AA2): all amounts 0 = the
  // bake skips the deformation entirely (bit-identical legacy).
  gpgpuMorphDisperseAmount: 0,
  gpgpuMorphDisperseDirection: 'radial' as const,
  gpgpuMorphTwistAmount: 0,
  gpgpuMorphTwistAxis: 'y' as const,
  gpgpuMorphFractalAmount: 0,
  gpgpuMorphFractalFrequency: 1.5,
  gpgpuMorphFractalEvolution: 0,
  // Terrain Mesh (Phase P): disabled by default — mounts nothing.
  gpgpuTerrainMeshEnabled: false,
  gpgpuTerrainMeshDisplay: 'shaded' as const,
  gpgpuTerrainMeshTunnel: false,
  gpgpuTerrainMeshTexture: 'none' as const,
  gpgpuTerrainMeshScale: 1,
  gpgpuTerrainMeshOpacity: 1,
  gpgpuTerrainMeshBrightness: 1,
  // Terrain texture detail (Phase V): '' dedicated image = legacy
  // background-image reuse; repeat 1 / offsets 0 = identity UV.
  gpgpuTerrainTextureImage: '',
  gpgpuTerrainTextureRepeat: 1,
  gpgpuTerrainTextureOffsetX: 0,
  gpgpuTerrainTextureOffsetY: 0,
  // Terrain Dynamic Paint (Batch 3 Unit 1): opt-in, disabled by default.
  gpgpuTerrainPaintEnabled: false,
  gpgpuTerrainPaintInput: 'brush' as const,
  gpgpuTerrainPaintCanvasGrid: [],
  gpgpuTerrainPaintColor: '#2b6cb0',
  gpgpuTerrainPaintSteps: 16,
  gpgpuTerrainPaintSpread: 0.35,
  gpgpuTerrainPaintDry: 0.25,
  gpgpuTerrainPaintColorDry: 0.2,
  // Tunnel cruise (Phase V): 0 = the legacy static tunnel.
  gpgpuTunnelSpeed: 0,
  // Terrain slope force (Phase AE): off by default; resolved
  // CPU-side against the live terrain (mesh on, plane mode).
  gpgpuSlopeForceEnabled: false,
  gpgpuSlopeForceStrength: 1.0,
  // Optical flow force (GS-07 premise work): off by default;
  // resolved CPU-side against the registered flow field.
  gpgpuFlowForceEnabled: false,
  gpgpuFlowForceStrength: 1.0,
  // OBJ Mesh (Phase V): disabled by default — mounts nothing.
  gpgpuObjMeshEnabled: false,
  gpgpuObjMeshDisplay: 'wireframe' as const,
  gpgpuObjMeshRepeat: 1,
  gpgpuObjMeshScale: 1,
  gpgpuObjMeshPosX: 0,
  gpgpuObjMeshPosY: 0,
  gpgpuObjMeshPosZ: 0,
  gpgpuObjMeshRotY: 0,
  gpgpuObjMeshOpacity: 1,
  // OBJ repetition grammar (Phase AA3): grid / 0 / 1 = Phase V layout.
  gpgpuObjMeshRepeatMode: 'grid' as const,
  gpgpuObjMeshRepeatRotation: 0,
  gpgpuObjMeshRepeatScaleStep: 1,
  gpgpuObjMeshDeformMode: 'off' as const,
  gpgpuObjMeshDeformAmount: 0.4,
  gpgpuObjMeshDeformFrequency: 1,
  gpgpuObjMeshDeformSpeed: 0.5,
  // Surface paint (U7-7 B): off = the OBJ mesh as before.
  gpgpuSurfacePaintEnabled: false,
  gpgpuSurfacePaintCopy: 0,
  gpgpuSurfacePaintResolution: 2048,
  gpgpuSurfacePaintRadius: 3,
  gpgpuSurfacePaintAmount: 0.5,
  gpgpuSurfacePaintColor: '#2b6cb0',
  gpgpuSurfacePaintWetness: 0.5,
  gpgpuSurfacePaintContactDistance: 1,
  gpgpuSurfacePaintFromParticles: false,
  gpgpuSurfaceBrushEnabled: false,
  gpgpuSurfaceBrushStroke: '',
  gpgpuSurfaceBrushCount: 8,
  gpgpuSurfaceBrushHeight: 10,
  gpgpuSurfaceBrushSpeed: 20,
  gpgpuSurfaceBrushSpread: 6,
  gpgpuSurfaceBrushForceX: 0,
  gpgpuSurfaceBrushForceY: -30,
  gpgpuSurfaceBrushForceZ: 0,
  gpgpuSurfaceBrushLife: 2,
  gpgpuSurfaceBrushSeed: 1,
  // Verlet Integration
  gpgpuVerletEnabled: false,
  // Vellum constraint solver (Phase AR): all defaults keep the
  // solver off and every legacy path verbatim.
  gpgpuVellumEnabled: false,
  gpgpuVellumMode: 'sheet' as const,
  gpgpuVellumTopologySource: 'grid' as const,
  gpgpuVellumStiffness: 0.8,
  gpgpuVellumBend: 0.3,
  gpgpuVellumSubsteps: 2,
  gpgpuVellumStripRows: 4,
  gpgpuVellumPin: 'top' as const,
  gpgpuVellumPressure: 0,
  gpgpuVellumTear: 0,
  gpgpuVellumDamping: 0.05,
  // Constraint usages (Phase BB): 0 = off (legacy position-only).
  gpgpuVellumStitch: 0,
  gpgpuVellumGlue: 0,
  gpgpuVellumGlueBreak: 0,
  // XPBD completion (Phase 19 stage 3): 'legacy' + zeros keep
  // every new pass uncreated and the frame verbatim legacy.
  gpgpuVellumSolverMode: 'legacy' as const,
  gpgpuVellumCompliance: 0,
  gpgpuVellumBendCompliance: 0,
  gpgpuVellumVolumeEnabled: false,
  gpgpuVellumVolumeRatio: 1,
  gpgpuVellumVolumeCompliance: 0,
  gpgpuVellumTearGap: 0,
  gpgpuVellumFractureSurface: false,
  gpgpuVellumSelfCollide: false,
  gpgpuVellumSelfThickness: 0.05,
  gpgpuVellumTetEnabled: false,
  gpgpuVellumTetCompliance: 0,
  gpgpuVellumTetRelaxSeconds: 0,
  // Tension map (ANGELO-TENSION, lib/tensionMap.ts): default off —
  // while off the module is never called and behaviour is
  // byte-identical. Palette defaults to the monochrome register.
  tensionMapEnabled: false,
  tensionMapPalette: 'mono' as const,
  // SDF Collider
  gpgpuSdfEnabled: false,
  gpgpuSdfShape: 'sphere' as const,
  gpgpuSdfX: 0.0,
  gpgpuSdfY: 0.0,
  gpgpuSdfZ: 0.0,
  gpgpuSdfSize: 80.0,
  gpgpuSdfBounce: 0.5,
  // SDF Stick (U1-7): off by default (no state pass, no
  // shader variant, legacy path verbatim).
  gpgpuSdfStickEnabled: false,
  gpgpuSdfStickHoldSeconds: 2.0,
  gpgpuSdfStickCaptureDistance: 0.5,
  // Scene Depth Collider (UE5 #12): off by default (no depth
  // capture mount, no shader variant, legacy path verbatim).
  gpgpuDepthCollisionEnabled: false,
  gpgpuDepthCollisionBounce: 0.4,
  gpgpuDepthCollisionFriction: 0.1,
  gpgpuDepthCollisionMargin: 0.05,
  // Mesh SDF Collider (Phase BY): off by default (no bake, no
  // texture, legacy path).
  gpgpuMeshSdfEnabled: false,
  gpgpuMeshSdfResolution: 64,
  gpgpuMeshSdfBounce: 0.5,
  gpgpuMeshSdfFriction: 0.25,
  // SDF Expression (Forma phase 1): off by default (no bake, no
  // texture, legacy path). The authored expression tree (JSON)
  // is baked into the mesh SDF's grid contract — see
  // lib/gpgpuSdfExpression.ts / lib/sdfExpressionCollider.ts.
  gpgpuSdfExprEnabled: false,
  gpgpuSdfExprSource: '',
  gpgpuSdfExprResolution: 64,
  gpgpuSdfExprBounce: 0.5,
  gpgpuSdfExprFriction: 0.25,
  gpgpuSdfExprFillEnabled: false,
  // Multi-body mesh SDF: master off by default (no atlas bake, no
  // texture change, single-body path identical).
  gpgpuMeshSdfMultiEnabled: false,
  gpgpuMeshSdfBody2ObjSource: '',
  gpgpuMeshSdfBody2OffsetX: 0,
  gpgpuMeshSdfBody2OffsetY: 0,
  gpgpuMeshSdfBody2OffsetZ: 0,
  gpgpuMeshSdfBody2Scale: 1,
  gpgpuMeshSdfBody2Bounce: 0.5,
  gpgpuMeshSdfBody2Friction: 0.25,
  gpgpuMeshSdfBody3ObjSource: '',
  gpgpuMeshSdfBody3OffsetX: 0,
  gpgpuMeshSdfBody3OffsetY: 0,
  gpgpuMeshSdfBody3OffsetZ: 0,
  gpgpuMeshSdfBody3Scale: 1,
  gpgpuMeshSdfBody3Bounce: 0.5,
  gpgpuMeshSdfBody3Friction: 0.25,
  gpgpuMeshSdfBody4ObjSource: '',
  gpgpuMeshSdfBody4OffsetX: 0,
  gpgpuMeshSdfBody4OffsetY: 0,
  gpgpuMeshSdfBody4OffsetZ: 0,
  gpgpuMeshSdfBody4Scale: 1,
  gpgpuMeshSdfBody4Bounce: 0.5,
  gpgpuMeshSdfBody4Friction: 0.25,
  // Point cache playback (Phase BZ): off by default (the driver
  // never runs, the attribute cloud is never touched).
  pointCacheEnabled: false,
  pointCacheLoop: true,
  pointCacheBundledSample: false,
  // Retimer (stage 3 S2): off by default; the identity
  // values below keep even the enabled path legacy-exact.
  pointCacheRetimerEnabled: false,
  pointCacheRetimerRate: 1,
  pointCacheRetimerStartFrame: 0,
  pointCacheRetimerEndFrame: -1,
  pointCacheRetimerReverse: false,
  pointCacheRetimerInterpolation: 'inherit',
  // Speed curve (S2 follow-up): off by default, and the
  // stored curve is the identity asset, so even enabling
  // the curve alone keeps the legacy mapping bit-exact.
  pointCacheRetimerSpeedCurveEnabled: false,
  pointCacheRetimerSpeedCurvePoints: [0, 1, 1, 1],
  // Skinning (stage 3 S6): export-action parameters only;
  // nothing reads them unless the isosurface export runs.
  stateCacheSkinningResolution: 32,
  stateCacheSkinningIsoLevel: 0.35,
  stateCacheSkinningMaxParticles: 8192,
  // Trail geometry (stage 3 S7): export-action parameters
  // only; nothing reads them unless the trail export runs.
  stateCacheTrailRadius: 2,
  stateCacheTrailRadialSegments: 8,
  stateCacheTrailMaxParticles: 256,
  stateCacheTrailMaxFrames: 240,
  stateCacheTrailWeaveEnabled: false,
  // Floor bounce (B3): off by default.
  gpgpuFloorEnabled: false,
  gpgpuFloorY: -110.0,
  gpgpuFloorBounce: 0.62,
  // Aux event emission (B3): off by default.
  gpgpuAuxMode: 'none' as const,
  gpgpuAuxCount: 4096,
  gpgpuAuxIntensity: 1.0,
  gpgpuAuxLife: 0.75,
  gpgpuAuxSpeed: 26.0,
  gpgpuAuxSize: 1.1,
  // Child-emitter independence (Phase Q): defaults = legacy shared
  // behaviour (gravity x1, no extra drag, no curl, colour inherited).
  gpgpuAuxGravityScale: 1.0,
  gpgpuAuxDrag: 0,
  gpgpuAuxCurl: 0,
  gpgpuAuxColor: '',
  // Child emitter (Grammar 2.0 stage 1, slice 1D-2): read only
  // while gpgpuAuxMode is 'emit' (rate 30/s, sphere, spread 0.5).
  gpgpuAuxEmitRate: 30,
  gpgpuAuxEmitShape: 'sphere' as const,
  gpgpuAuxEmitSpread: 0.5,
  // Spawn inheritance (Grammar 2.0 stage 1, slice 1D-1): defaults
  // reproduce the legacy behaviour (velocity coefficients x1,
  // no inherited colour in the draw, inheritance texture on).
  gpgpuAuxInheritVelScale: 1.0,
  gpgpuAuxInheritColor: 0,
  gpgpuAuxInheritSlots: 1,
  // GS-03 gap closure, unit 1: slot inheritance rates default
  // to 1 (full verbatim inheritance, the legacy behaviour) and
  // the lineage texture defaults to off (never generated).
  gpgpuAuxInheritSlot0Mix: 1,
  gpgpuAuxInheritSlot1Mix: 1,
  gpgpuAuxInheritSlot2Mix: 1,
  gpgpuAuxLineageEnabled: 0,
  // GS-03 consumer side (A5): the cohort colour mix defaults
  // to 0 (no cohort colouring; the draw is as before).
  gpgpuAuxLineageColor: 0,
  // GS-03 gap closure, unit 2: the Aux-side REP defaults to
  // off (the second rule instance never stands).
  gpgpuAuxRulesEnabled: 0,
  // Aux chain (Phase W1): depth 1 + Aux2 'none' = the legacy
  // single-pool chain. The Aux2 defaults mirror the level-1
  // defaults (intensity 1, life 0.75, speed 26, size 1.1, gravity
  // scale 1, drag 0, curl 0, colour inherited) so opting into a
  // chain starts from the same behaviour one level down.
  gpgpuAuxDepth: 1,
  gpgpuAux2Mode: 'none' as const,
  gpgpuAux2Intensity: 1.0,
  gpgpuAux2Life: 0.75,
  gpgpuAux2Speed: 26.0,
  gpgpuAux2Size: 1.1,
  gpgpuAux2GravityScale: 1.0,
  gpgpuAux2Drag: 0,
  gpgpuAux2Curl: 0,
  gpgpuAux2Color: '',
  // Child emitter (slice 1D-2): the Aux2 counterparts, read
  // only while gpgpuAux2Mode is 'emit'.
  gpgpuAux2EmitRate: 30,
  gpgpuAux2EmitShape: 'sphere' as const,
  gpgpuAux2EmitSpread: 0.5,
  // Emission Shape
  gpgpuEmitShape: 'sphere' as const,
  // Respawn shape (Grammar 2.0 stage 2, E1): 'auto' keeps the
  // legacy respawn placement (origin ball, or the light ball
  // while the emit shape is 'light'); naming a shape places
  // respawns through the shared bake shape law of that shape
  // (lib/gpgpuEmitShapes.ts).
  gpgpuRespawnShape: 'auto' as const,
  // Distribution operators (stage 2, B5): '' = no layer over
  // the shape law (bit-identical). See lib/gpgpuDistribution.ts.
  gpgpuEmitDistribution: '',
  // Deform stack (Layer 1 WP8, phases A + D): '' = no stack
  // over the final placed point (bit-identical).
  // See lib/gpgpuDeformStack.ts.
  gpgpuEmitDeform: '',
  // Local time (Layer 1 WP9, phase D): '' = no local time
  // (bit-identical). See lib/gpgpuLocalTime.ts.
  gpgpuLocalTimeGroups: '',
  // Script bake (C1, Layer 1 WP11, phase B): OFF = no script
  // bake (bit-identical). See lib/gpgpuScriptBake.ts.
  gpgpuScriptEnabled: false,
  gpgpuScriptTarget: 'attrBake' as const,
  gpgpuScriptSource: '',
  gpgpuScriptSeed: 0,
  gpgpuScriptFormatVersion: 1,
  gpgpuScriptOutputHash: '',
  // Shader seed (stage 2, B5): 0 = off (the opt-in of
  // STAGE2_DESIGN judgment 3). See lib/gpgpuRandom.ts.
  gpgpuShaderSeed: 0,
  // Deterministic mode (Golden Showcase GS-04): false =
  // off, the legacy realtime path (bit-identical). See
  // lib/gpgpuDeterministicMeasure.ts.
  gpgpuDeterministicMode: false,
  gpgpuDeterministicFps: 60,
  // Emission source (Grammar 2.0 stage 2, E3): 'shape' is the
  // legacy analytic placement (bit-identical). 'morph' /
  // 'bitmap' place (re)births from a sample cloud, 'path' on
  // the steering path polyline (lib/gpgpuEmissionSource.ts).
  gpgpuEmitSource: 'shape' as const,
  // Bitmap emission cloud (E3): the ported CPU media sampler's
  // defaults (threshold 0.45 / depth 0.65, the layer sampler's
  // media defaults).
  gpgpuEmitBitmapThreshold: 0.45,
  gpgpuEmitBitmapDepth: 0.65,
  gpgpuEmitBitmapInvert: false,
  // Path emission (E3): bake initial speed along the tangent.
  gpgpuEmitPathSpeed: 6,
  gpgpuSecondaryEmission: '',
  gpgpuSecondarySpeedMin: 0,
  gpgpuSecondaryAgeMin: 0,
  gpgpuSecondaryLife: 1,
  gpgpuSecondarySpread: 0.35,
  // Emission mask (E3): raster-mask gating of placements.
  gpgpuEmitMaskEnabled: false,
  // Emitter transform (stage 2, E0): position / rotation
  // (degrees) / uniform scale of the emitter frame, applied
  // to placements on both the bake and the respawn. All
  // defaults together are the identity transform.
  gpgpuEmitterPosX: 0,
  gpgpuEmitterPosY: 0,
  gpgpuEmitterPosZ: 0,
  gpgpuEmitterRotX: 0,
  gpgpuEmitterRotY: 0,
  gpgpuEmitterRotZ: 0,
  gpgpuEmitterScale: 1,
  // Emitter initial velocity (stage 2, E2): 'cube' = the
  // legacy bake scatter; the directed defaults mirror the
  // spawn event's (+Y axis, speed 2, spread 0.5).
  gpgpuEmitterVelMode: 'cube',
  gpgpuEmitterVelDirX: 0,
  gpgpuEmitterVelDirY: 1,
  gpgpuEmitterVelDirZ: 0,
  gpgpuEmitterVelSpeed: 2,
  gpgpuEmitterVelSpread: 0.5,
  // Emitter list (Layer 1 WP4 phase D1): '' = no list — the
  // single-emitter keys above rule (lib/gpgpuEmitterList.ts).
  gpgpuEmitters: '',
  // 3D Light (Phase T): disabled by default — the draw path is
  // bit-identical to before until the user opts in (and intensity 0
  // stays an exact identity even when enabled).
  gpgpuLightEnabled: false,
  gpgpuLightPosX: 0,
  gpgpuLightPosY: 0,
  gpgpuLightPosZ: 0,
  gpgpuLightIntensity: 1,
  gpgpuLightRadius: 3,
  gpgpuLightConeEnabled: false,
  gpgpuLightConeAngleDeg: 30,
  gpgpuLightDirX: 0,
  gpgpuLightDirY: -1,
  gpgpuLightDirZ: 0,
  // Light units 2-4 (stage 2, E4): disabled, mirroring unit
  // 1's intensity / radius defaults — the unit list resolves
  // to the single legacy light until a unit is opted in.
  gpgpuLight2Enabled: false,
  gpgpuLight2PosX: 0,
  gpgpuLight2PosY: 0,
  gpgpuLight2PosZ: 0,
  gpgpuLight2Intensity: 1,
  gpgpuLight2Radius: 3,
  gpgpuLight3Enabled: false,
  gpgpuLight3PosX: 0,
  gpgpuLight3PosY: 0,
  gpgpuLight3PosZ: 0,
  gpgpuLight3Intensity: 1,
  gpgpuLight3Radius: 3,
  gpgpuLight4Enabled: false,
  gpgpuLight4PosX: 0,
  gpgpuLight4PosY: 0,
  gpgpuLight4PosZ: 0,
  gpgpuLight4Intensity: 1,
  gpgpuLight4Radius: 3,
  // PBR material (PBR-1): disabled by default — while off, no
  // shader variant stands and the render is bit-identical.
  // Defaults mirror the prototype's material (base colour
  // [0.62, 0.62, 0.64] as sRGB hex, roughness 0.35, env 0.9).
  gpgpuPbrEnabled: false,
  gpgpuPbrTarget: 'points' as const,
  gpgpuPbrBaseColor: '#9e9ea3',
  gpgpuPbrMetallic: 0,
  gpgpuPbrRoughness: 0.35,
  gpgpuPbrSpecularLevel: 0.5,
  gpgpuPbrClearcoat: 0.25,
  gpgpuPbrClearcoatRoughness: 0.25,
  gpgpuPbrSubsurface: 0.15,
  gpgpuPbrSheen: 0,
  gpgpuPbrSheenRoughness: 0.5,
  gpgpuPbrAnisotropy: 0,
  gpgpuPbrAnisotropyRotation: 0,
  gpgpuPbrIridescence: 0,
  gpgpuPbrIridescenceIor: 1.3,
  gpgpuPbrIridescenceThickness: 400,
  gpgpuPbrEnvIntensity: 0.9,
  // PBR export renderer (PBR-2): off by default — while off,
  // the path tracer never mounts and the product is
  // bit-identical. Quality 3 and 256 samples are the
  // prototype's defaults.
  gpgpuPbrRenderFull: false,
  gpgpuPbrRenderQuality: 3,
  gpgpuPbrRenderSamples: 256,
  // PBR-3 extensions (PT拡張群 B1〜B9): all defaults are the
  // PBR-2 behaviour (every extension off / conventional).
  gpgpuPbrSssEnabled: false,
  gpgpuPbrSssRadius: 1.2,
  gpgpuPbrTexMode: 'none' as const,
  gpgpuPbrTexScale: 2,
  gpgpuPbrImageTexture: false,
  gpgpuPbrImageTextureScale: 1,
  gpgpuPbrEnvImage: false,
  gpgpuPbrTexStrength: 0.35,
  gpgpuPbrRenderAdaptive: false,
  gpgpuPbrRenderAdaptiveTau: 0.03,
  gpgpuPbrRenderDenoise: false,
  gpgpuPbrRenderBvh: false,
  gpgpuPbrExportFormat: 'png' as const,
  gpgpuSubgroupsFastPath: false,
  gpgpuF16Storage: false,
  gpgpuPbrRenderStrandCurves: false,
  gpgpuPbrPcgSampler: false,
  gpgpuHairRoughness: 0.3,
  gpgpuHairMelanin: 0.6,
  gpgpuHairPheomelanin: 0,
  gpgpuHairTilt: -2,
  gpgpuPbrRenderSpectral: false,
  gpgpuPbrRenderDispersion: 1,
  gpgpuPbrRenderCryptomatte: false,
  gpgpuPbrRenderRestir: false,
  gpgpuPbrRenderRestirTemporal: false,
  gpgpuPbrRenderRestirSpatial: false,
  gpgpuPbrRenderCausticMode: 'approx' as const,
  gpgpuPbrRenderDenoiseModel: 'svgf' as const,
  gpgpuPbrRenderCausticScale: 1450,
  gpgpuPbrLightPreset: 'single' as const,
  gpgpuPbrLights: '',
  gpgpuPbrFogEnabled: false,
  gpgpuPbrFogColor: '#f4f6f9',
  gpgpuPbrFogDensity: 0.03,
  gpgpuPbrFogAnisotropy: 0,
  gpgpuPbrFogGrid: false,
  gpgpuPbrManyLights: false,
  gpgpuPbrBvhMaterials: false,
  gpgpuPbrCausticParticles: false,
  gpgpuPbrEmissive: false,
  gpgpuPbrEmissiveColor: '#ffffff',
  gpgpuPbrEmissiveIntensity: 1,
  // Emit light unit (stage 2, E4): 1 = the legacy light
  // position, so 'light'-shape bakes stay bit-identical.
  gpgpuEmitLightUnit: 1,
  // Visible light volume + trail (Phase Y): both off by default
  // (and volume intensity 0) — the scene mounts nothing extra and
  // the render is bit-identical to v1.29.0 until opted in.
  gpgpuLightVolumeEnabled: false,
  gpgpuLightVolumeShape: 'cone' as const,
  gpgpuLightVolumeIntensity: 0,
  gpgpuLightVolumeLength: 120,
  gpgpuLightVolumeAngle: 28,
  gpgpuLightVolumeSteps: 12,
  gpgpuLightVolumeSoftness: 0.5,
  // Light volume depth intersection (Layer 1 WP7 Phase B):
  // 0 = the stock fragment string and no capture for the
  // volume's own sake; > 0 assembles the depth-intersection
  // variant and mounts the scene depth capture.
  gpgpuLightVolumeDepthIntersect: 0,
  // Light volume particle density (Layer 1 WP7 Phase D):
  // 0 = the non-density fragment string and no density supply
  // bound for the volume's sake; > 0 assembles the density
  // variant and attenuates the beam by the density field.
  gpgpuLightVolumeDensity: 0,
  // Scene depth occlusion (Phase 16 stage 1): 0 = no depth capture.
  gpgpuDepthOcclusion: 0,
  gpgpuLightTrailEnabled: false,
  gpgpuLightTrailWidth: 6,
  gpgpuLightTrailFade: 1.5,
  // Occlusion-map shadow + fog self-shadow (Phase Z): shadow off
  // and strength / self-shadow 0 by default — nothing bakes, no
  // receiver changes, and the render is bit-identical to v1.30.0
  // until opted in.
  gpgpuShadowEnabled: false,
  gpgpuShadowStrength: 0,
  gpgpuShadowSoftness: 0.5,
  gpgpuShadowSourceTerrain: true,
  gpgpuShadowSourceObj: true,
  gpgpuFogSelfShadow: 0,
  gpgpuFogShadowSteps: 4,
  // Foundation Ki-7 (fog side): both 0 = current formula.
  gpgpuFogMultiScatter: 0,
  gpgpuFogPhaseG: 0,
  gpgpuShadowMapStrength: 0,
  gpgpuShadowMapBias: 0.001,
  gpgpuShadowMapSoftness: 1,
  gpgpuShadowMapCastParticles: false,
  gpgpuShadowMapParticleSize: 1,
  // Shadow-map light unit (Layer 1 WP7 Phase B): 0 = auto
  // (first enabled unit, unit 1 while none is enabled — the
  // legacy read); 1..4 names the capture's unit explicitly.
  gpgpuShadowMapLightUnit: 0,
  // Color over Lifetime
  gpgpuAgeColorEnabled: false,
  gpgpuAgeColorYoung: '#00aaff',
  gpgpuAgeColorOld: '#ff4400',
  // Kinetix Color gradient (B2): disabled by default — monochrome /
  // legacy colour behaviour is unchanged until the user opts in.
  // Default stops are the Kinetix 'nebula' gradient values.
  gpgpuGradEnabled: false,
  gpgpuNodeColorGraph: '',
  gpgpuNodeColorEnabled: false,
  gpgpuGradDriver: 'life' as const,
  gpgpuGradStart: '#e0f2fe',
  gpgpuGradMid: '#38bdf8',
  gpgpuGradEnd: '#8b5cf6',
  gpgpuGradQuarter: '',
  gpgpuGradThreeQuarter: '',
  gpgpuGradQuarterPos: 0.25,
  gpgpuGradThreeQuarterPos: 0.75,
  // Arbitrary stop list (Phase BE): both empty = the ramp is derived
  // from the legacy keys above, so existing configs stay bit-identical.
  // When the pair resolves (>= 2 valid pairs), the list alone defines
  // the ramp and the legacy colour keys are not consulted.
  gpgpuGradStopPositions: [],
  gpgpuGradStopColors: [],
  gpgpuGradPreset: 'nebula',
  gpgpuGradSpatialScale: 0.008,
  gpgpuGradImageSource: '',
  // Sprite image (Phase U): empty = procedural point shapes as before.
  gpgpuSpriteImage: '',
  // Sprite sheet (Phase AD): 1x1 = the legacy single image,
  // bit-identical; age-driven frames are the default mode.
  gpgpuSpriteSheetCols: 1,
  gpgpuSpriteSheetRows: 1,
  gpgpuSpriteFrameMode: 'age' as const,
  gpgpuSpriteFrameFps: 12,
  // Sprite frame channel drive (stage 4, S3): inert unless
  // the frame mode is 'channel'.
  gpgpuSpriteFrameChannel: 'ageRatio' as const,
  gpgpuSpriteFrameSlot: -1,
  gpgpuSpriteFrameRange: 1,
  gpgpuSpriteLoop: true,
  // Sprite rotation (Phase AX): all 0 = un-rotated legacy sampling.
  gpgpuSpriteRotInitial: 0,
  gpgpuSpriteRotSpeed: 0,
  gpgpuSpriteRotDamping: 0,
  gpgpuSpriteRotRandom: 0,
  // Sprite shading (unit sprite-smoke-shading, candidate A):
  // off = the stock shape block, bit-identical. On stands the
  // fragment variant that shades the shape by a pseudo-normal
  // from its own height field with a wrap diffuse; strength 1
  // is the full shade and the light (0.5, 0.7) is the layer
  // SDF ball light's default direction.
  gpgpuSpriteShadeEnabled: false,
  gpgpuSpriteShadeStrength: 1,
  gpgpuSpriteShadeLightX: 0.5,
  gpgpuSpriteShadeLightY: 0.7,
  gpgpuBlendMode: 'additive' as const,
  // Foundation Ki-6 (Weighted Blended OIT): off = the current
  // sorted Normal/Additive composite, bit-identical. The
  // composite-stage wiring lands in Wave C; inert until then.
  gpgpuOitEnabled: false,
  gpgpuOitWeightScale: 1,
  // Foundation Ki-3 (attribute viewer, stage 1): off = the
  // viewer is not even built; the canvas render is unchanged.
  gpgpuAttrDebuggerEnabled: false,
  // Size over Lifetime
  gpgpuAgeSizeEnabled: false,
  gpgpuAgeSizeStart: 2.0,
  gpgpuAgeSizeEnd: 0.2,
  gpgpuAgeSizeCurve: 'linear' as const,
  // Age curves (Phase U): disabled by default; the all-ones point
  // lists are the identity multiplier even when enabled.
  gpgpuAgeCurveSizeEnabled: false,
  gpgpuAgeCurveSizePoints: [1, 1, 1, 1, 1],
  gpgpuAgeCurveOpacityEnabled: false,
  gpgpuAgeCurveOpacityPoints: [1, 1, 1, 1, 1],
  // Age curve drive targets (Phase AC): disabled by default and
  // all-ones points, so both layers of the identity hold.
  gpgpuAgeCurveVelocityEnabled: false,
  gpgpuAgeCurveVelocityPoints: [1, 1, 1, 1, 1],
  gpgpuAgeCurveForceEnabled: false,
  gpgpuAgeCurveForcePoints: [1, 1, 1, 1, 1],
  gpgpuAgeCurveRotationEnabled: false,
  gpgpuAgeCurveRotationPoints: [1, 1, 1, 1, 1],
  // Age free curves (Grammar 2.0 stage 2, B4): free mode off
  // and the identity asset ([0,1, 1,1] = flat 1) per target, so
  // both layers of the identity hold here too.
  gpgpuAgeCurveSizeFreeEnabled: false,
  gpgpuAgeCurveSizeFreePoints: [0, 1, 1, 1],
  gpgpuAgeCurveOpacityFreeEnabled: false,
  gpgpuAgeCurveOpacityFreePoints: [0, 1, 1, 1],
  gpgpuAgeCurveVelocityFreeEnabled: false,
  gpgpuAgeCurveVelocityFreePoints: [0, 1, 1, 1],
  gpgpuAgeCurveForceFreeEnabled: false,
  gpgpuAgeCurveForceFreePoints: [0, 1, 1, 1],
  gpgpuAgeCurveRotationFreeEnabled: false,
  gpgpuAgeCurveRotationFreePoints: [0, 1, 1, 1],
  // Layer Maps per property (Phase U): 0 = no modulation.
  gpgpuMapSizeAmount: 0,
  gpgpuMapOpacityAmount: 0,
  // Per-property Layer Map sources + raster mask (Phase X): every
  // source '' (common-map fallback), displacement 0 and mask 'off'
  // reproduce the Phase W2 behaviour bit-for-bit.
  gpgpuMapSizeSource: '',
  gpgpuMapOpacitySource: '',
  gpgpuMapColorSource: '',
  gpgpuMapDisplaceSource: '',
  gpgpuMapDisplaceAmount: 0,
  // Noise field map (Phase AY): amounts 0 and evolve 0 — no
  // consumer samples the field, so the draw is bit-identical;
  // colour joins through the 'noise' gradient driver value.
  gpgpuNoiseMapScale: 0.01,
  gpgpuNoiseMapEvolve: 0,
  gpgpuNoiseFieldSupplyTime: 0,
  gpgpuNoiseMapSizeAmount: 0,
  gpgpuNoiseMapDisplaceAmount: 0,
  // Noise field grammar (Phase BJ): kind 'perlin' and a single
  // octave are the Phase AY field exactly.
  gpgpuNoiseMapKind: 'perlin',
  gpgpuNoiseMapOctaves: 1,
  gpgpuFieldGen: '',
  gpgpuOceanEnabled: false,
  gpgpuOceanWindSpeed: 10,
  gpgpuOceanWindDirection: 0,
  gpgpuOceanWaveHeight: 0.5,
  gpgpuOceanGridSize: 128,
  gpgpuOceanExtent: 20,
  gpgpuOceanModifierEnabled: false,
  gpgpuOceanChop: 1,
  gpgpuOceanTimeScale: 1,
  gpgpuMaskSource: '',
  gpgpuMaskMode: 'off' as const,
  gpgpuMaskThreshold: 0.5,
  gpgpuMaskInvert: false,
  gpgpuMaskMap: [],
  gpgpuMaskMapWidth: 0,
  gpgpuMaskMapHeight: 0,
  // Raster-mask Boolean composition (Phase BF): the operand grid
  // is captured like the mask itself; composition runs only when
  // the user presses the combine button in the UI (capture-time,
  // never per frame), so the defaults keep every existing render
  // bit-identical.
  gpgpuMaskBoolOp: 'union' as const,
  gpgpuMaskBoolOperandMap: [],
  gpgpuMaskBoolOperandWidth: 0,
  gpgpuMaskBoolOperandHeight: 0,
  // Vector Boolean (Phase 17 stage 2): derived keys only — the
  // composition runs in the CSG worker on the UI button press
  // and stores its result SVG here; the defaults (no B, no
  // result) keep every existing render bit-identical.
  gpgpuVectorBoolOp: 'union' as const,
  gpgpuVectorBoolSourceB: '',
  gpgpuVectorBoolResultSvg: '',
  // Text extrusion (Phase 17 stage 3): input keys only — the
  // extrusion runs on the UI button press; the defaults (empty
  // text) keep every existing render bit-identical. Flatness
  // 0.001 is PATH_ARC_EPSILON (lib/pathGeometry.ts), read in
  // glyph (em) units by lib/textExtrude.ts.
  gpgpuTextExtrudeText: '',
  gpgpuTextExtrudeDepth: 0.4,
  gpgpuTextExtrudeFlatness: 0.001,
  gpgpuTextWritingMode: 'horizontal',
  gpgpuTextLetterSpacing: 0,
  gpgpuTextLinePitch: 0,
  gpgpuTextAlign: 'start',
  // Typesetting rules (text grammar stage 2): off = the
  // stage-1 layout exactly.
  gpgpuTextTypesettingRules: false,
  // Text assets: '' = the empty document (no assets).
  gpgpuTextAssets: '',
  gpgpuPathRasterStrokeWidth: 0.045,
  // Mouse Force
  gpgpuMouseEnabled: false,
  gpgpuMouseStrength: 2.0,
  gpgpuMouseRadius: 150.0,
  gpgpuMouseMode: 'attract' as const,
  gpgpuMousePaintRate: 0.6,
  gpgpuMouseMultiTouch: false,
  // Streak Rendering
  gpgpuStreakEnabled: false,
  gpgpuStreakLength: 15.0,
  gpgpuStreakOpacity: 0.6,
  // Sort-based Transparency
  gpgpuSortEnabled: false,
  // Fluid Advection
  gpgpuFluidEnabled: false,
  gpgpuFluidDiffuse: 0.02,
  gpgpuFluidDecay: 0.01,
  gpgpuFluidStrength: 1.0,
  gpgpuFluidInfluence: 0.8,
  gpgpuFluidScale: 1.5,
  gpgpuFluidExtForce: false,
  gpgpuFlipEnabled: false,
  gpgpuFlipBlend: 0.95,
  gpgpuFlipPressureIterations: 16,
  gpgpuFlipTransfer: 1.0,
  gpgpuFlipVorticityEnabled: false,
  gpgpuFlipVorticityEpsilon: 0.5,
  gpgpuFlipMode: '2d' as const,
  gpgpuFlip3dScheme: 'flip' as const,
  gpgpuFlip3dResolution: 0,
  gpgpuFlip3dExtendedResolutionEnabled: false,
  gpgpuFlipViscosity: 0,
  gpgpuFlipSurfaceTension: 0,
  gpgpuFlipBoundary: 'free-slip' as const,
  gpgpuFlipSlipFriction: 0,
  // Reseeding (GS-06): off by default — identity. The numeric
  // defaults are the appendix's adopted operation parameters.
  gpgpuFlipReseedEnabled: false,
  gpgpuFlipReseedInterval: 10,
  gpgpuFlipReseedTarget: 8,
  gpgpuFlipReseedMaxMove: 0.25,
  gpgpuFlipReseedGuardEnabled: false,
  // Parked hold (GS-06, judgment 2): scene construction,
  // independent of reseeding — off by default (identity).
  gpgpuFlipParkedHoldEnabled: false,
  gpgpuDensityCompEnabled: false,
  gpgpuDensityCompTarget: 0.5,
  // Whitewater (Phase BC): off by default — identity.
  gpgpuWhitewaterEnabled: false,
  gpgpuWhitewaterAmount: 1.0,
  gpgpuWhitewaterThreshold: 0.3,
  gpgpuWhitewaterLife: 0.7,
  gpgpuWhitewaterSize: 1.6,
  // Whitewater separation (#465): off by default — identity.
  // The per-population enables default on so that turning the
  // separation on brings both populations up; each stays
  // inert while the separation (or whitewater itself) is off.
  gpgpuWhitewaterSeparationEnabled: false,
  gpgpuWhitewaterSplashEnabled: true,
  gpgpuWhitewaterSplashAmount: 1.0,
  gpgpuWhitewaterSplashThreshold: 1.2,
  gpgpuWhitewaterSplashLife: 1.1,
  gpgpuWhitewaterSplashSize: 1.3,
  gpgpuWhitewaterMistEnabled: true,
  gpgpuWhitewaterMistAmount: 1.0,
  gpgpuWhitewaterMistThreshold: 2.2,
  gpgpuWhitewaterMistLife: 4.0,
  gpgpuWhitewaterMistSize: 3.4,
  // Whitewater groups (U4-5): off by default — identity. The
  // per-group enables default on so that turning the groups
  // on brings both groups up; each stays inert while the
  // groups key (or whitewater itself) is off.
  gpgpuWhitewaterGroupsEnabled: false,
  gpgpuWhitewaterBubbleEnabled: true,
  gpgpuWhitewaterBubbleAmount: 1.0,
  gpgpuWhitewaterBubbleThreshold: 0.9,
  gpgpuWhitewaterBubbleLife: 1.6,
  gpgpuWhitewaterBubbleSize: 0.9,
  gpgpuWhitewaterSprayEnabled: true,
  gpgpuWhitewaterSprayAmount: 1.0,
  gpgpuWhitewaterSprayThreshold: 1.6,
  gpgpuWhitewaterSprayLife: 0.9,
  gpgpuWhitewaterSpraySize: 1.0,
  // Rigid bodies (Phase AU): off by default — identity.
  gpgpuRigidEnabled: false,
  gpgpuRigidRestitution: 0.2,
  gpgpuRigidFriction: 0.5,
  gpgpuRigidGlueEnabled: true,
  gpgpuRigidGlueStrength: 45,
  gpgpuRigidStartSleeping: false,
  gpgpuRigidFloorTerrain: false,
  gpgpuRigidFloorMultiSample: false,
  gpgpuRigidStaticBoxes: '',
  // XPBD joints + stress breaking (Phase 20 stage 1): off by
  // default — identity.
  gpgpuRigidJointEnabled: false,
  gpgpuRigidJointCompliance: 0,
  gpgpuRigidJointBreakThreshold: 0,
  gpgpuRigidJointAnchorEnabled: false,
  gpgpuRigidJointAngleLimitDeg: 0,
  gpgpuRigidJointAuthored: '',
  gpgpuRigidStressBreakEnabled: false,
  gpgpuRigidStressPropagation: 0.5,
  gpgpuRigidConvexEnabled: false,
  // OBB box inertia (Round 84 gap 6, stage 1): off by default.
  gpgpuRigidConvexInertia: false,
  // Field force coupling (Round 84 gap 3, stage 1): off by
  // default — identity. Scale 1.0 is the raw conversion
  // (10-30x gravity); the working range is found by calibration.
  gpgpuRigidForceEnabled: false,
  gpgpuRigidForceSource: 'curl',
  gpgpuRigidForceScale: 1,
  // Coupling stage 1b/2: all off by default — identity.
  gpgpuRigidForceTorque: false,
  gpgpuRigidForceWakeThreshold: 0,
  gpgpuRigidFreeEnabled: false,
  gpgpuRigidFreeFraction: 0.25,
  gpgpuRigidFreeReaction: false,
  // Cluster colouring (Phase 20 stage 1): off = legacy draw.
  gpgpuRigidClusterColorEnabled: false,
  // WebGPU Compute Backend
  gpgpuWebGPUEnabled: false,
  gpgpuExecutionPreference: 'auto',
  // Metaballs
  gpgpuMetaballEnabled: false,
  gpgpuMetaballResolution: 28,
  gpgpuMetaballStrength: 1.2,
  gpgpuMetaballIsoLevel: 80,
  gpgpuMetaballColor: '#88aaff',
  gpgpuMetaballStyle: 'classic',
  gpgpuMetaballOpacity: 0.75,
  gpgpuMetaballWireframe: false,
  gpgpuMetaballParticleLimit: 1024,
  gpgpuMetaballMetalness: 0.5,
  gpgpuMetaballRoughness: 0.2,
  gpgpuMetaballSubtract: 12,
  gpgpuMetaballUpdateSkip: 1,
  // Ribbon Trail
  gpgpuRibbonEnabled: false,
  gpgpuRibbonWidth: 4.0,
  gpgpuRibbonTaper: 0.8,
  gpgpuRibbonOpacity: 0.5,
  gpgpuRibbonMaxSegLen: 80.0,
  // Tube Trail
  gpgpuTubeEnabled: false,
  gpgpuTubeRadius: 3.0,
  gpgpuTubeOpacity: 0.6,
  gpgpuTubeDrawFraction: 1,
  // Smooth Tube
  gpgpuSmoothTubeEnabled: false,
  gpgpuSmoothTubeCount: 32,
  gpgpuSmoothTubeRadius: 2.0,
  gpgpuSmoothTubeTaper: 0,
  gpgpuSmoothTubeHistory: 12,
  gpgpuSmoothTubeColor: '#aaccff',
  gpgpuSmoothTubeOpacity: 0.7,
  gpgpuSmoothTubeSectionShape: 'circle' as const,
  gpgpuSmoothTubeSectionSides: 6,
  gpgpuSmoothTubeSectionInnerRatio: 0.6,
  // Section / ribbon profiles (Phase AM): identity curve assets.
  gpgpuSmoothTubeSectionProfile: [0, 1, 1, 1],
  gpgpuSmoothTubeWidthProfile: [0, 1, 1, 1],
  gpgpuSmoothTubeHeightProfile: [0, 1, 1, 1],
  gpgpuFieldGlyphEnabled: false,
  gpgpuFieldGlyphGrid: 16,
  gpgpuFieldGlyphLength: 0.5,
  // Volumetric Ray Marching
  gpgpuVolumetricEnabled: false,
  gpgpuVolumetricRadius: 12.0,
  gpgpuVolumetricDensity: 2.0,
  gpgpuVolumetricColor: '#aaccff',
  gpgpuVolumetricOpacity: 0.8,
  gpgpuVolumetricSteps: 8,
};
