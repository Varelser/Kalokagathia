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

/** The layer-2 registry, in preset order. Stage 1 registers
 *  sand only; later materials append, never reorder. */
export const MPM_MATERIAL_REGISTRY: ReadonlyArray<MpmMaterialRegistration> = [
  MPM_MATERIAL_SAND,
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
