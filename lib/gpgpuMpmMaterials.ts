// U5-1 stage 1 — the MPM material contract registry (the
// three-layer contract of determination-u51-stage1-20261222.md).
//
// Layer 1 — preset: what the user selects. A material is
//   selected BY NAME in the authoring surfaces; the saved
//   value stays the legacy preset number so old saves keep
//   their meaning (0 is always sand; numbers are never
//   reordered, and an unregistered number is never silently
//   replaced by sand — resolveMpm resolves it inactive with
//   a reason, the shipped form this registry inherits).
// Layer 2 — constitutive law: the registered fixed
//   implementation behind a preset, with its own versions
//   (common-spec version / constitutive id+version /
//   parameter version). A formula change under the same
//   name is a new version, never an in-place rewrite.
// Layer 3 — state and history: what each state slot MEANS,
//   its initial value and its update timing, per law. Slots
//   with the same name do not share a meaning by default;
//   the entries below are the collated product semantics
//   (stage-1 step 1: the collation of record is the U5-1
//   stage-1 implementation record).
//
// Registration is descriptive: this module changes no
// computation. resolveMpm consults mpmMaterialByPreset for
// the preset identification only, and every verdict it
// returns is the pre-registry verdict (pinned by
// scripts/u51-mpm-materials.test.mjs, verification A).
// The live/bake capability flags are the measured product
// state at registration time, stated per material so a
// later material does not inherit sand's answers.
//
// U5-2 stage 2 (#531, 2026-12-27) appends snow below. For
// snow the registration is not descriptive-only: resolveMpm
// reads the snow entry's constitutive id to apply the
// Table 2 defaults rule (pre-registration
// prereg-u52-stage2-snow-20261227.md §1). Sand's verdicts
// are unchanged — the rule fires only for the snow id.

import type { ParticleConfig } from '../types';

/** One state slot of a constitutive law (layer 3). */
export interface MpmStateSlot {
  /** Slot name as carried by the solver / checkpoint. */
  name: string;
  /** What the slot means for this law (collated semantics). */
  meaning: string;
  /** Initial value at state creation. */
  initial: string;
  /** When the slot is written. */
  updateTiming: string;
}

/** The five live/bake capabilities of determination item 6,
 *  stated per material (answer-548's split: generation,
 *  playback and strict resume are different capabilities). */
export interface MpmMaterialCapabilities {
  /** The solver stands and steps the material live. */
  live: boolean;
  /** A bake of the scene can be generated while it runs. */
  bakeGeneration: boolean;
  /** A generated bake can be played back. */
  bakePlayback: boolean;
  /** A mid-run state can be restored and stepped on
   *  strictly (the resume the checkpoint contract names). */
  resume: boolean;
  /** State can move between the live and bake paths. */
  transfer: boolean;
  /** The measured basis for the flags above. */
  note: string;
}

export interface MpmMaterialRegistration {
  /** Material identifier (the name authoring selects by). */
  id: string;
  /** Legacy preset number (the saved value; never reused). */
  preset: number;
  nameJa: string;
  nameEn: string;
  /** Common-spec version (units, stress scale, update
   *  order, commit timing — the shared contract's version). */
  specVersion: string;
  /** Constitutive law id and its formula version. */
  constitutiveId: string;
  formulaVersion: string;
  /** Parameter-set version (the keys' meanings and ranges). */
  parameterVersion: string;
  /** State-schema version (slot meanings, component order,
   *  initial values, update timings). */
  stateSchemaVersion: string;
  /** The elastic law the constitutive step uses. */
  elasticLaw: string;
  /** The plastic projection and its branch conditions. */
  plasticProjection: string;
  /** Hardening: whether this law's hardening acts, and why. */
  hardening: { acts: boolean; note: string };
  /** Layer-3 state contract (this law's slots). */
  state: MpmStateSlot[];
  /** Config keys this material actually uses. */
  usedKeys: ReadonlyArray<keyof ParticleConfig>;
  /** Registered keys this material does NOT act on (the
   *  authoring surfaces show these as non-acting). */
  inertKeys: ReadonlyArray<{ key: keyof ParticleConfig; note: string }>;
  /** Execution paths the law is implemented on. */
  paths: ReadonlyArray<'webgpu' | 'webgl'>;
  capabilities: MpmMaterialCapabilities;
}

/** Sand — preset 0, the shipped dpv=6 path, registered as
 *  the first layer-2 entry. The registration adds the
 *  description only; the computation is the shipped one. */
export const MPM_MATERIAL_SAND: MpmMaterialRegistration = {
  id: 'sand',
  preset: 0,
  nameJa: '砂',
  nameEn: 'Sand',
  specVersion: '1',
  constitutiveId: 'drucker-prager-stress-space',
  formulaVersion: 'dpv=6',
  parameterVersion: '1',
  stateSchemaVersion: '1',
  elasticLaw:
    'Hencky (log-strain) elasticity in principal space: the principal Kirchhoff stress is tau_i = 2*mu*(e_i - trE/3) - P with P = -K*trE (mpmConstitutiveStep in lib/gpgpuMpm.ts; the WGSL twin mpmConstitutive in lib/webgpuCompute.ts).',
  plasticProjection:
    'Three branches on f = q - eta*P (q the deviatoric Hencky-stress norm): f <= 0 passes through elastically; P < -tensileCutoff projects to the apex (stress and elastic strain reset to zero, the PoC dpv=6 pCut form carried into the product); otherwise a closed-form radial return with the non-associated potential etaPsi, and a radial return that overshoots (qn < 0) falls to the same apex landing.',
  hardening: {
    acts: false,
    note:
      'The hardening key is registered and resolved, but for sand Jp never updates (it stays at its initial value 1), so the factor exp(hardening * (1 - Jp)) is identically 1 in both the CPU twin and the WGSL path: the key is inert for this material and reserved for later materials.',
  },
  state: [
    {
      name: 'F',
      meaning:
        'The particle deformation gradient AS KEPT BY THE SOLVER: the elastic part after the return mapping (the post-projection Fe of the Klár form), rebuilt every substep from the returned principal log strains as F = U diag(exp(eNew)) V^T. It is not the total F and not a plastic part: the discarded part of the trial deformation is not retained anywhere. The bake checkpoint mpm section slot named "fp" is this quantity under that name — the product carries no separate plastic deformation gradient Fp.',
      initial: 'Identity (I).',
      updateTiming:
        'Once per substep, inside p2g: the trial F <- (I + dt*C) * F is formed from the previous substep\'s C, decomposed (SVD), returned by the constitutive step, and the rebuilt F is committed before the grid update of the same substep.',
    },
    {
      name: 'C',
      meaning:
        'The APIC affine velocity matrix of the particle (the grid-velocity gradient gathered at g2p). A transfer/update quantity, not a stress and not plastic state.',
      initial: 'Zero matrix.',
      updateTiming:
        'Once per substep, at g2p (gathered from the updated grid velocity); consumed by the next substep\'s p2g to advance F.',
    },
    {
      name: 'Jp',
      meaning:
        'A reserved scalar slot carried in the w component of the F state rows. For sand it carries no information: it is NOT the Stomakhin det(Fp) and NOT an additive strain scalar — it never changes, and its only consumer is the hardening factor exp(hardening * (1 - Jp)), which is therefore identically 1.',
      initial: '1.',
      updateTiming:
        'Never updated for sand: written once at state init (F = I, C = 0, Jp = 1) and carried verbatim by every p2g write-back, in both the CPU twin and the WGSL path.',
    },
  ],
  usedKeys: [
    'gpgpuMpmEnabled',
    'gpgpuMpmGridResolution',
    'gpgpuMpmSubsteps',
    'gpgpuMpmMaterialPreset',
    'gpgpuMpmPhi',
    'gpgpuMpmTensileCutoff',
    'gpgpuMpmYoungsModulus',
    'gpgpuMpmPoissonRatio',
    'gpgpuMpmDensity',
    'gpgpuMpmAlphaScale',
    'gpgpuMpmDomainSize',
    'gpgpuMpmSubstepMaxDt',
    'gpgpuMpmMaxSubsteps',
    'gpgpuMpmFloorNoslipLowest',
  ],
  inertKeys: [
    {
      key: 'gpgpuMpmHardening',
      note: 'Inert for sand: Jp never updates, so the hardening factor is identically 1 (see the hardening entry above). Reserved for later materials.',
    },
  ],
  paths: ['webgpu'],
  capabilities: {
    live: true,
    bakeGeneration: true,
    bakePlayback: true,
    resume: false,
    transfer: false,
    note:
      'Measured at registration: the WGSL solver stands live (WebGPU only; there is no WebGL counterpart). The state-cache bake records the shared position/velocity the MPM pass group writes, so a bake of a running MPM scene can be generated and played back as a position cache — the solver state itself is not part of that bake. Strict resume is not available: the checkpoint format (lib/bakeV21Checkpoint.ts) has an mpm section, but no live code writes it from the running solver, and the restore planner (lib/gpgpuCheckpointBridge.ts) refuses checkpoints carrying an mpm section and refuses the WebGPU route. No live<->bake state transfer path exists.',
  },
};

/** Snow — preset 1, the Stomakhin 2013 law (U5-2 stage 2,
 *  #531), appended second. The law stands on the stage-1
 *  foundation (candidate / committed generations, the
 *  material pass, stop conditions, the reason record);
 *  sand's registration above is unchanged. */
export const MPM_MATERIAL_SNOW: MpmMaterialRegistration = {
  id: 'snow',
  preset: 1,
  nameJa: '雪',
  nameEn: 'Snow',
  specVersion: '1',
  constitutiveId: 'stomakhin-2013-snow',
  formulaVersion: 'snow=1',
  parameterVersion: '1',
  stateSchemaVersion: '1',
  elasticLaw:
    'Fixed-corotational elasticity (Stomakhin eq. (1)): Psi = mu ||Fe - R||^2_F + (lambda/2) (J_E - 1)^2, where J_E = det Fe is the ELASTIC volume ratio, not the total J (CC 111 collation point #2), via lib/gpgpuMpmElastic.ts. mu and lambda are scaled by the hardening h read from the committed Fp generation (source point #7).',
  plasticProjection:
    'Singular-value clamp (Stomakhin §5/§7): the trial Fe = (I + dt*C) Fe is decomposed and its singular values are clamped to [1 - thetaC, 1 + thetaS] with thetaC = 2.5e-2 and thetaS = 7.5e-3 (Table 2); the excess moves to Fp as Fp <- (Fe+)^{-1} * trial * Fp (eq. (12)), so the total deformation F = Fe * Fp is preserved.',
  hardening: {
    acts: true,
    note:
      'h = exp(xi (1 - Jp)) with xi = 10 (Table 2) scales BOTH mu and lambda (eq. (2)). Jp = det Fp updates every substep in the material pass, so unlike sand the factor is live. The config key gpgpuMpmHardening is NOT this coefficient: xi is a constant of the law (the formula version), not a config key.',
  },
  state: [
    {
      name: 'Fe',
      meaning:
        'The elastic deformation gradient of the complete form F = Fe * Fp (the Stomakhin split, source §5). The stress reads this slot and the Fp slot only. Its rows carry the same generation\'s Jp mirrored in row 0\'s w (the sand F slot\'s precedent), so the snow p2g reads Jp from this slot without binding the Fp buffer.',
      initial: 'Identity (I).',
      updateTiming:
        'Once per substep, in the material pass (after g2p; stage-1 timing (a)): rebuilt as the clamped decomposition of the trial Fe into the candidate generation, and committed only when the substep commits.',
    },
    {
      name: 'Fp',
      meaning:
        'The plastic deformation gradient of the complete form. It carries the part of the deformation the clamp removed from Fe; the total F = Fe * Fp is preserved by the update.',
      initial:
        'Identity (I) — fresh snow is Fe = Fp = I (stage-2 pre-registration §2; the source states no initialisation, CC 111 point #8, so this is a registered design decision).',
      updateTiming:
        'Once per substep, in the material pass: Fp <- (Fe+)^{-1} * trial * Fp, into the candidate generation.',
    },
    {
      name: 'C',
      meaning:
        'The APIC affine velocity matrix of the particle (the grid-velocity gradient gathered at g2p); for snow it is also the velocity gradient of the trial-Fe update (eq. (11) with grad v carried by C). A transfer/update quantity, not a stress and not plastic state.',
      initial: 'Zero matrix.',
      updateTiming:
        'Once per substep, at g2p into the candidate generation; consumed by the material pass of the SAME substep (timing (a) — L and dt close inside one substep, and the Fe the splat path receives is the same generation as the positions).',
    },
    {
      name: 'Jp',
      meaning:
        'Jp = det Fp, the Stomakhin plastic volume ratio, carried in the w component of the Fp state rows (row 0); the material pass mirrors the same value into the Fe rows\' row-0 w (see the Fe entry). The hardening factor reads it. It is a derived value — the stored Fp is authoritative. NO upper or lower limits are imposed: the source states none (CC 111 point #11; stage-2 pre-registration §3).',
      initial: '1.',
      updateTiming:
        'Once per substep, in the material pass, from det of the updated Fp.',
    },
  ],
  usedKeys: [
    'gpgpuMpmEnabled',
    'gpgpuMpmGridResolution',
    'gpgpuMpmSubsteps',
    'gpgpuMpmMaterialPreset',
    'gpgpuMpmYoungsModulus',
    'gpgpuMpmPoissonRatio',
    'gpgpuMpmDensity',
    'gpgpuMpmDomainSize',
    'gpgpuMpmSubstepMaxDt',
    'gpgpuMpmMaxSubsteps',
    'gpgpuMpmFloorNoslipLowest',
  ],
  inertKeys: [
    {
      key: 'gpgpuMpmPhi',
      note: 'Inert for snow: the Stomakhin law has no friction cone; phi belongs to the Drucker-Prager family.',
    },
    {
      key: 'gpgpuMpmTensileCutoff',
      note: 'Inert for snow: the law has no apex projection and no tensile cutoff.',
    },
    {
      key: 'gpgpuMpmAlphaScale',
      note: 'Inert for snow: the cone-size calibration belongs to the Drucker-Prager family.',
    },
    {
      key: 'gpgpuMpmHardening',
      note: 'Inert for snow: hardening is internal to the law: h = exp(xi (1 - Jp)) with xi a formula constant (see the hardening entry above), not this key.',
    },
  ],
  paths: ['webgpu'],
  capabilities: {
    live: true,
    bakeGeneration: true,
    bakePlayback: true,
    resume: false,
    transfer: false,
    note:
      'Measured at registration (#531): the WGSL solver stands live on the stage-1 foundation (WebGPU only; no WebGL counterpart). Bake generation and playback ride the shared position cache exactly as the sand ones do — the solver state itself is not part of that bake. Strict resume is NOT available in this unit: the checkpoint mpm section and the restore path are the scope of the stage-4 (save) unit (determination Q-14/Q-15), and the restore planner (lib/gpgpuCheckpointBridge.ts) still refuses checkpoints carrying an mpm section and refuses the WebGPU route. No live<->bake state transfer path exists.',
  },
};

/** The layer-2 registry, in preset order. Stage 1 registered
 *  sand; U5-2 stage 2 (#531) appended snow. Later materials
 *  append, never reorder. */
export const MPM_MATERIAL_REGISTRY: ReadonlyArray<MpmMaterialRegistration> = [
  MPM_MATERIAL_SAND,
  MPM_MATERIAL_SNOW,
];

/** Layer-1 identification: the registered material a legacy
 *  preset number selects, or undefined when the number is
 *  not registered (resolveMpm resolves those inactive —
 *  never a silent substitution). */
export function mpmMaterialByPreset(preset: number): MpmMaterialRegistration | undefined {
  return MPM_MATERIAL_REGISTRY.find((m) => m.preset === preset);
}

/** Identification by material id (the authoring name). */
export function mpmMaterialById(id: string): MpmMaterialRegistration | undefined {
  return MPM_MATERIAL_REGISTRY.find((m) => m.id === id);
}
