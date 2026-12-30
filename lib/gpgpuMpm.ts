// GS-18 W2 — MPM (material point method) solver, product form.
//
// A Drucker–Prager sand solver in the stress-space form (the PoC's
// dpv=6: Hencky-stress yield, non-associated return solved inside
// the projection, apex treatment by the tensile cutoff), ported
// from the proven PoC (kalokagathia-pro/mpm-poc/mpm.js dpv=6 and
// mpm3d.js) into the product as a WGSL compute path group next to
// the FLIP 3D and Grains DEM dedicated solvers. Design of record:
// kalokagathia-pro/showcase-stage1/work-gs18-w2-prep-design.md and
// the W3 placement sheet (work-gs18-w3-placement-sheet-final.md).
// Registration: expanded-ruler/GOLDEN_SHOWCASE_STAGE1_PREREG_GS18.md.
//
// This module is the single resolution point (the liquid solver's
// lib/gpgpuLiquid.ts shape): key clamps, the plan derivation
// (grid, domain, substeps with the CFL guard pair), the activity
// verdict, and the CPU twin of the WGSL solver. The twin carries
// the premise-stage element regression (the D-1 single-element
// suite driven through the twin's constitutive function) and the
// small-scene re-measurement of the cone alignment (A / C); the
// WGSL passes in lib/webgpuCompute.ts implement the same formulas.
//
// Frame shape while MPM is active (replacement form, the DEM
// shape): the MPM pass group owns the shared ping-pong posOut /
// velOut and the standard position pass is skipped; the standard
// velocity pass's forces do not act on the particles that frame
// (gravity is added inside the MPM grid update from the shared
// gravity key, exactly the acceleration the velocity pass would
// have applied: gravity × 9.8 downward). Other force keys are
// inert while MPM is active (stopping point 6, judged form).
//
// Determinism: the grid accumulation is i32 fixed-point atomic
// adds at scale 1e9 everywhere (the 3D PoC's measured requirement:
// at 1e6 most momentum contributions round to zero and particles
// freeze). No f32 atomic adds anywhere on the path. The twin
// mirrors the quantisation so its grid values agree with the
// WGSL path's up to the f32/f64 arithmetic difference.

import type { ParticleConfig } from '../types';
import { mpmMaterialByPreset } from './gpgpuMpmMaterials';
import { mpmFixedCorotationalStress } from './gpgpuMpmElastic';

/** Feature name requested on the WebGPU compute route while the
 *  MPM plan is active (lib/webgpuComputeFoundation.ts). MPM is a
 *  WebGPU-only solver: there is no WebGL counterpart. */
export const MPM_FEATURE = 'mpm';

/** Fixed-point scale of the grid atomics (design §1.4; the 3D
 *  PoC's measured value). Single scale for mass and momentum
 *  (stopping point 8, settled at implementation start: the
 *  measured headroom at the registered scene's scale is ~200x —
 *  see the twin's overflow diagnostics — so no split is taken).
 *  This is the CAP: a plan whose particle mass is large enough
 *  that a node's accumulated mass could leave the i32 range at
 *  this scale derives a smaller per-plan scale instead (see
 *  deriveMpmFixedScale, GS-12). */
export const MPM_FIXED_SCALE = 1e9;

/** Node-mass budget of the fixed-point accumulation: a grid
 *  node receives mass from at most 64 particle stencils, so
 *  the accumulated scaled node mass is bounded by
 *  64 × particleMass × scale. Keeping that bound at 2^30
 *  (half the i32 range) leaves the same factor of headroom
 *  for the momentum terms, whose affine part adds on top of
 *  the mass-weighted velocity. */
export const MPM_NODE_MASS_BUDGET = 2 ** 30;
export const MPM_NODE_MASS_SOURCES = 64;

/** Per-plan fixed-point scale (GS-12): the largest integer
 *  scale, at most MPM_FIXED_SCALE, whose node-mass bound
 *  64 × particleMass × scale stays within the budget. Plans
 *  whose particle mass is small (the default plan and the
 *  registered GS-18 scenes among them) keep the conventional
 *  1e9 exactly, so their numerics are unchanged; the scale
 *  only drops for configurations whose accumulation could
 *  not be shown to stay inside the i32 range. */
export function deriveMpmFixedScale(particleMass: number): number {
  if (!(particleMass > 0) || !Number.isFinite(particleMass)) return MPM_FIXED_SCALE;
  const budget = Math.floor(MPM_NODE_MASS_BUDGET / (MPM_NODE_MASS_SOURCES * particleMass));
  return Math.max(1, Math.min(MPM_FIXED_SCALE, budget));
}

/** Node-count cap of the grid resolution (design §1.3). A plan
 *  whose derived node count exceeds the cap reduces its
 *  effective resolution uniformly at resolution time (the FLIP
 *  resolution form); the plan exposes both the requested and
 *  the effective values so a scene record can pin both. */
export const MPM_NODE_CAP = 2 ** 19;

/** Reference substep dt of the PoC / registered scene family
 *  (E = 1e5 Pa, rho = 1000, dx ~ 1/128). The CFL guard pair's
 *  default max-dt is taken from this level (placement sheet
 *  §3 #13: the liquid default 0.002 s is NOT carried over). */
export const MPM_REFERENCE_DT = 2.5e-4;

// ── Key clamps (placement sheet §3) ─────────────────────────

export const MPM_GRID_RESOLUTION_MIN = 32;
export const MPM_GRID_RESOLUTION_MAX = 256;
export const MPM_GRID_RESOLUTION_DEFAULT = 128;
export const MPM_SUBSTEPS_MIN = 1;
export const MPM_SUBSTEPS_MAX = 240;
export const MPM_SUBSTEPS_DEFAULT = 64;
export const MPM_PHI_MIN = 5;
export const MPM_PHI_MAX = 60;
export const MPM_PHI_DEFAULT = 35;
export const MPM_E_MIN = 1e4;
export const MPM_E_MAX = 1e7;
export const MPM_E_DEFAULT = 1.0e5;
export const MPM_NU_MIN = 0;
export const MPM_NU_MAX = 0.49;
export const MPM_NU_DEFAULT = 0.3;
export const MPM_DENSITY_MIN = 100;
export const MPM_DENSITY_MAX = 5000;
export const MPM_DENSITY_DEFAULT = 1000;
/** Stomakhin 2013 Table 2 snow defaults (U5-2 stage 2,
 *  pre-registration prereg-u52-stage2-snow-20261227.md §1):
 *  E0 = 1.4e5 Pa, nu = 0.2, rho0 = 400 kg/m3. resolveMpm
 *  applies them when the config carries the global defaults
 *  above; any other value is the user's explicit value. */
export const MPM_SNOW_E_DEFAULT = 1.4e5;
export const MPM_SNOW_NU_DEFAULT = 0.2;
export const MPM_SNOW_DENSITY_DEFAULT = 400;
/** Snow law constants (Table 2 author values; part of the
 *  law's formula version, not config keys — prereg §1). */
export const MPM_SNOW_THETA_C = 2.5e-2;
export const MPM_SNOW_THETA_S = 7.5e-3;
export const MPM_SNOW_XI = 10;
export const MPM_ALPHA_SCALE_MIN = 0.5;
export const MPM_ALPHA_SCALE_MAX = 3.0;
export const MPM_ALPHA_SCALE_DEFAULT = 1.0;
export const MPM_DOMAIN_SIZE_MIN = 0.1;
export const MPM_DOMAIN_SIZE_MAX = 100;
export const MPM_DOMAIN_SIZE_DEFAULT = 2.0;
export const MPM_SUBSTEP_MAX_DT_MIN = 1e-5;
export const MPM_SUBSTEP_MAX_DT_MAX = 0.01;
export const MPM_SUBSTEP_MAX_DT_DEFAULT = MPM_REFERENCE_DT;
export const MPM_MAX_SUBSTEPS_MIN = 1;
export const MPM_MAX_SUBSTEPS_MAX = 960;
export const MPM_MAX_SUBSTEPS_DEFAULT = 240;

function clampMpm(value: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(hi, Math.max(lo, value)) : fallback;
}
function clampMpmInt(value: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(hi, Math.max(lo, Math.round(value))) : fallback;
}

// ── Cone alignment (stopping point 1: the A / C choice is the
// commander's, after the W2-internal re-measurement; the plan
// carries the alignment so both forms run without code changes) ──

/** Drucker–Prager cone alignment of the yield invariant
 *  eta = eta(phi):
 *    A — plane-strain match:      eta = 3 sinφ / sqrt(3 + sin²φ)
 *    B — triaxial-compression:    eta = 6 sinφ / (3 − sinφ)  (the PoC / D-1 base form)
 *    C — triaxial-extension:      eta = 6 sinφ / (3 + sinφ)
 *  eta_psi uses the same form at psi = max(0, phi − 30°). */
export type MpmAlignment = 'A' | 'B' | 'C';

export function mpmEta(alignment: MpmAlignment, sinAngle: number): number {
  const s = sinAngle;
  if (alignment === 'A') return (3 * s) / Math.sqrt(3 + s * s);
  if (alignment === 'C') return (6 * s) / (3 + s);
  return (6 * s) / (3 - s);
}

/** The cone alignment the shipped plan resolves to until the
 *  re-measurement is judged. B is the PoC / D-1 base form (the
 *  registered characteristic note — effective angle ~3–5° below
 *  the input phi — was recorded against this family); the
 *  re-measurement compares A and C against it. Changing this
 *  constant is the calibration act that retires the temporary
 *  alpha-scale key (placement sheet §3 #11). */
export const MPM_DEFAULT_ALIGNMENT: MpmAlignment = 'B';

// ── Plan ────────────────────────────────────────────────────

export type MpmConfigSlice = Pick<ParticleConfig,
  'gpgpuMpmEnabled' | 'gpgpuMpmGridResolution' | 'gpgpuMpmSubsteps'
  | 'gpgpuMpmMaterialPreset' | 'gpgpuMpmPhi' | 'gpgpuMpmTensileCutoff'
  | 'gpgpuMpmHardening' | 'gpgpuMpmYoungsModulus' | 'gpgpuMpmPoissonRatio'
  | 'gpgpuMpmDensity' | 'gpgpuMpmAlphaScale' | 'gpgpuMpmDomainSize'
  | 'gpgpuMpmSubstepMaxDt' | 'gpgpuMpmMaxSubsteps'
  | 'gpgpuMpmFloorNoslipLowest'>;

export interface ResolvedMpm {
  /** True when the MPM solver owns the particle update. */
  active: boolean;
  /** Why the solver is inactive (diagnostics; empty when active). */
  inactiveReason: string;
  /** Material preset (registry key; 0 = sand — see
   *  lib/gpgpuMpmMaterials.ts). The target is the integers
   *  0-999: an unregistered integer resolves inactive
   *  (stopping point 9), and a negative value or a fraction
   *  below 0.5 resolves inactive as an invalid value
   *  (stage 2, hole 1-b) instead of rounding onto a
   *  registered material. For an invalid value this field
   *  carries the clamped diagnostic number only; `active`
   *  is false. */
  materialPreset: number;
  /** Internal friction angle phi (degrees, key value clamped). */
  phiDeg: number;
  /** Dilatancy psi = max(0, phi − 30°) (derived, never a key). */
  psiDeg: number;
  /** Tensile cutoff (stress units); apex projection fires when
   *  the trial pressure P < −cutoff (the PoC's pCut form). */
  tensileCutoff: number;
  /** Hardening coefficient. For sand Jp never updates, so the
   *  factor exp(hardening × (1 − Jp)) stays 1 — the key is
   *  registered because the registration names it (sheet §3 #7). */
  hardening: number;
  /** Lamé parameters and bulk modulus from E / nu. */
  mu: number;
  lambda: number;
  bulkK: number;
  density: number;
  /** Cone factors at the resolved alignment, alpha applied to
   *  eta only (the flow potential etaPsi is not scaled: alpha
   *  calibrates the yield cone's size, psi governs dilatancy). */
  alignment: MpmAlignment;
  alphaScale: number;
  eta: number;
  etaPsi: number;
  /** Domain: the cube centred on the origin whose side is the
   *  domain-size key (the longest-axis extent; placement sheet
   *  §8-2's form is recorded in the W2 implementation record as
   *  the implementation form taken, pending ratification).
   *  The floor is the domain's bottom face (no-slip, registered
   *  §2 skeleton); particles rest at min + 3·dx by the g2p clamp,
   *  the same effective floor as the PoC (floorY = 3/grid). */
  domainSize: number;
  domainMin: { x: number; y: number; z: number };
  /** Grid: requested longest-axis cell count (key), effective
   *  count after the node cap, per-axis counts, cell size. */
  gridResolution: number;
  gridResolutionEffective: number;
  resolutionCapped: boolean;
  gridDim: { x: number; y: number; z: number };
  nodeCount: number;
  dx: number;
  invDx: number;
  /** Particle volume / mass of the solver's own derivation:
   *  spacing = dx/2, pVol = spacing³, pMass = pVol × density
   *  (the PoC's placement). */
  particleSpacing: number;
  particleVolume: number;
  particleMass: number;
  /** Fixed-point scale of this plan's grid atomics, derived
   *  from the particle mass (deriveMpmFixedScale): 1e9 unless
   *  the node-mass bound forces it down (GS-12). */
  fixedScale: number;
  /** Substep guard pair (placement sheet §3 #13/#14). */
  substeps: number;
  substepMaxDt: number;
  maxSubsteps: number;
  /** Floor weak form (GS-18 premise retake §7): when true,
   *  the grid update zeroes the tangential components at the
   *  lowest stencil node layer (y = 2) after the normal
   *  removal. False (the key's default) keeps the shipped
   *  floor form verbatim. */
  floorNoslipLowest: boolean;
  /** U5-2 (#531): the constitutive family and the stage-1
   *  foundation mechanism. 'drucker-prager' is the shipped
   *  sand law (mechanism off — the sand path is structurally
   *  untouched); 'stomakhin-snow' is the complete-form snow
   *  law standing on the foundation. The fields describe
   *  the material the preset resolves to; they act only
   *  while the plan is active. */
  constitutiveKind: 'drucker-prager' | 'stomakhin-snow';
  /** True when the stage-1 foundation mechanism (H-4:
   *  candidate/committed generations, the material pass,
   *  stop conditions, the reason record) applies to this
   *  plan. Only the complete-form snow law takes it
   *  (determination Q-12: the mechanism does not pass sand
   *  by default). */
  foundation: boolean;
  /** Snow law constants (Stomakhin 2013 Table 2); zero for
   *  non-snow plans. */
  snowThetaC: number;
  snowThetaS: number;
  snowXi: number;
}

export function resolveMpm(
  config: MpmConfigSlice,
  alignment: MpmAlignment = MPM_DEFAULT_ALIGNMENT,
): ResolvedMpm {
  const enabled = Boolean(config.gpgpuMpmEnabled);
  // The preset resolves over a wide range on purpose: the
  // panel catalog offers only 0 (sand), but a stored value
  // outside the scope must survive to the inactivity check
  // below instead of being clamped into scope.
  const rawMaterialPreset = config.gpgpuMpmMaterialPreset ?? 0;
  const materialPreset = clampMpmInt(rawMaterialPreset, 0, 999, 0);
  // Hole 1-b (stage 2): the preset's target is the integers
  // 0-999. A negative value, or a fraction below 0.5 (which
  // the rounding above would drop onto the integer below —
  // 0.4 onto sand), resolves INACTIVE with the invalid-value
  // reason below instead of silently becoming the material
  // below it. Fractions of 0.5 and above keep the legacy
  // rounding: they land on an integer >= 1, which the
  // registry check below resolves inactive as unregistered.
  // Non-finite and non-number values are not judged here:
  // upstream normalization already maps them to 0 for every
  // key alike, and that shared rule is out of this unit's
  // scope (the remainder recorded in the determination).
  const rawPresetFraction = typeof rawMaterialPreset === 'number'
    ? rawMaterialPreset - Math.floor(rawMaterialPreset)
    : 0;
  const materialPresetValueInvalid = Number.isFinite(rawMaterialPreset)
    && (rawMaterialPreset < 0 || (rawPresetFraction > 0 && rawPresetFraction < 0.5));
  const phiDeg = clampMpm(config.gpgpuMpmPhi ?? MPM_PHI_DEFAULT, MPM_PHI_MIN, MPM_PHI_MAX, MPM_PHI_DEFAULT);
  const psiDeg = Math.max(0, phiDeg - 30);
  // U5-2 stage 2 (#531): the registered material's Table 2
  // defaults (snow) replace the global defaults when the
  // config carries exactly the global default values — the
  // form a default config materialises; any other value is
  // the user's explicit value and is taken as-is (the
  // substitution rule of prereg-u52-stage2-snow §1, stated
  // in the snow registration).
  const materialReg = mpmMaterialByPreset(materialPreset);
  const isSnow = !!materialReg && materialReg.constitutiveId === 'stomakhin-2013-snow';
  const eRaw = config.gpgpuMpmYoungsModulus ?? MPM_E_DEFAULT;
  const E = clampMpm(isSnow && eRaw === MPM_E_DEFAULT ? MPM_SNOW_E_DEFAULT : eRaw,
    MPM_E_MIN, MPM_E_MAX, isSnow ? MPM_SNOW_E_DEFAULT : MPM_E_DEFAULT);
  const nuRaw = config.gpgpuMpmPoissonRatio ?? MPM_NU_DEFAULT;
  const nu = clampMpm(isSnow && nuRaw === MPM_NU_DEFAULT ? MPM_SNOW_NU_DEFAULT : nuRaw,
    MPM_NU_MIN, MPM_NU_MAX, isSnow ? MPM_SNOW_NU_DEFAULT : MPM_NU_DEFAULT);
  const mu = E / (2 * (1 + nu));
  const lambda = (E * nu) / ((1 + nu) * (1 - 2 * nu));
  const bulkK = lambda + (2 * mu) / 3;
  const densityRaw = config.gpgpuMpmDensity ?? MPM_DENSITY_DEFAULT;
  const density = clampMpm(isSnow && densityRaw === MPM_DENSITY_DEFAULT ? MPM_SNOW_DENSITY_DEFAULT : densityRaw,
    MPM_DENSITY_MIN, MPM_DENSITY_MAX, isSnow ? MPM_SNOW_DENSITY_DEFAULT : MPM_DENSITY_DEFAULT);
  const alphaScale = clampMpm(config.gpgpuMpmAlphaScale ?? MPM_ALPHA_SCALE_DEFAULT, MPM_ALPHA_SCALE_MIN, MPM_ALPHA_SCALE_MAX, MPM_ALPHA_SCALE_DEFAULT);
  const sinPhi = Math.sin((phiDeg * Math.PI) / 180);
  const sinPsi = Math.sin((psiDeg * Math.PI) / 180);
  const eta = alphaScale * mpmEta(alignment, sinPhi);
  const etaPsi = mpmEta(alignment, sinPsi);

  const domainSize = clampMpm(config.gpgpuMpmDomainSize ?? MPM_DOMAIN_SIZE_DEFAULT, MPM_DOMAIN_SIZE_MIN, MPM_DOMAIN_SIZE_MAX, MPM_DOMAIN_SIZE_DEFAULT);
  const gridResolution = clampMpmInt(config.gpgpuMpmGridResolution ?? MPM_GRID_RESOLUTION_DEFAULT, MPM_GRID_RESOLUTION_MIN, MPM_GRID_RESOLUTION_MAX, MPM_GRID_RESOLUTION_DEFAULT);
  // Node cap (design §1.3): the cube grid's node count is
  // (res+1)^3 in node terms; the cap is applied to the cell
  // count res^3 as the design's accounting (192×112×12 cells
  // ≈ 2^18). Reduce the effective resolution uniformly.
  let gridResolutionEffective = gridResolution;
  while (
    gridResolutionEffective > MPM_GRID_RESOLUTION_MIN
    && gridResolutionEffective ** 3 > MPM_NODE_CAP
  ) {
    gridResolutionEffective -= 1;
  }
  const resolutionCapped = gridResolutionEffective !== gridResolution;
  const dx = domainSize / gridResolutionEffective;
  const particleSpacing = dx / 2;
  const particleVolume = particleSpacing ** 3;
  const substeps = clampMpmInt(config.gpgpuMpmSubsteps ?? MPM_SUBSTEPS_DEFAULT, MPM_SUBSTEPS_MIN, MPM_SUBSTEPS_MAX, MPM_SUBSTEPS_DEFAULT);

  let inactiveReason = '';
  if (!enabled) inactiveReason = 'enable key off';
  else if (materialPresetValueInvalid) inactiveReason = 'material preset value invalid (integers 0-999 only)';
  else if (!materialReg) inactiveReason = 'material preset out of scope (sand only)';

  return {
    active: inactiveReason === '',
    inactiveReason,
    materialPreset,
    phiDeg,
    psiDeg,
    tensileCutoff: Math.max(0, clampMpm(config.gpgpuMpmTensileCutoff ?? 0, 0, Number.MAX_VALUE, 0)),
    hardening: Math.max(0, clampMpm(config.gpgpuMpmHardening ?? 0, 0, Number.MAX_VALUE, 0)),
    mu,
    lambda,
    bulkK,
    density,
    alignment,
    alphaScale,
    eta,
    etaPsi,
    domainSize,
    domainMin: { x: -domainSize / 2, y: -domainSize / 2, z: -domainSize / 2 },
    gridResolution,
    gridResolutionEffective,
    resolutionCapped,
    gridDim: { x: gridResolutionEffective, y: gridResolutionEffective, z: gridResolutionEffective },
    nodeCount: gridResolutionEffective ** 3,
    dx,
    invDx: 1 / dx,
    particleSpacing,
    particleVolume,
    particleMass: particleVolume * density,
    fixedScale: deriveMpmFixedScale(particleVolume * density),
    substeps,
    substepMaxDt: clampMpm(config.gpgpuMpmSubstepMaxDt ?? MPM_SUBSTEP_MAX_DT_DEFAULT, MPM_SUBSTEP_MAX_DT_MIN, MPM_SUBSTEP_MAX_DT_MAX, MPM_SUBSTEP_MAX_DT_DEFAULT),
    maxSubsteps: clampMpmInt(config.gpgpuMpmMaxSubsteps ?? MPM_MAX_SUBSTEPS_DEFAULT, MPM_MAX_SUBSTEPS_MIN, MPM_MAX_SUBSTEPS_MAX, MPM_MAX_SUBSTEPS_DEFAULT),
    floorNoslipLowest: Boolean(config.gpgpuMpmFloorNoslipLowest),
    constitutiveKind: isSnow ? 'stomakhin-snow' : 'drucker-prager',
    foundation: isSnow,
    snowThetaC: isSnow ? MPM_SNOW_THETA_C : 0,
    snowThetaS: isSnow ? MPM_SNOW_THETA_S : 0,
    snowXi: isSnow ? MPM_SNOW_XI : 0,
  };
}

/** The MPM solver stands only while its enable key is on and
 *  the material preset is in scope (sand). Mirrors
 *  liquidSolverActive's single-verdict shape. */
export function mpmActive(config: MpmConfigSlice): boolean {
  return resolveMpm(config).active;
}

/** The checkpoint record for a resolved plan (stage 2, item
 *  2-C): the constitutive id and formula version a checkpoint
 *  carrying this plan's MPM state records in its meta (the
 *  optional mpmConstitutiveId / mpmFormulaVersion fields of
 *  lib/bakeV21Checkpoint.ts), so stored state stays traceable
 *  to the exact law and formula version that produced it.
 *  Undefined when the plan does not resolve to a registered
 *  material — an inactive plan produces no state to record. */
export function mpmCheckpointConstitutiveRecord(
  plan: ResolvedMpm,
): { mpmConstitutiveId: string; mpmFormulaVersion: string } | undefined {
  if (!plan.active) return undefined;
  const material = mpmMaterialByPreset(plan.materialPreset);
  if (!material) return undefined;
  return {
    mpmConstitutiveId: material.constitutiveId,
    mpmFormulaVersion: material.formulaVersion,
  };
}

// ── Substep plan (the CFL guard pair, stopping point 5) ─────

export interface MpmSubstepPlan {
  /** Effective substeps this frame. */
  count: number;
  /** frameDt / count. */
  subDt: number;
  /** The scene-fixed requested count (key #3, clamped). */
  requested: number;
  /** CFL floor: ceil(frameDt / substepMaxDt). */
  cflFloor: number;
  /** True when the guard pair changed the count away from the
   *  requested value (floor raised it, or the cap cut it). The
   *  registered scene's premise check requires this to be
   *  false at the scene's fixed values (placement sheet §7). */
  guardFired: boolean;
  /** True when the cap bit and subDt still exceeds the max-dt
   *  (recorded, never silently stretched — the liquid form). */
  capped: boolean;
}

export function planMpmSubsteps(frameDt: number, mpm: ResolvedMpm): MpmSubstepPlan {
  const dt = Number.isFinite(frameDt) && frameDt > 0 ? frameDt : 0;
  const requested = mpm.substeps;
  if (dt === 0) {
    return { count: requested, subDt: 0, requested, cflFloor: 0, guardFired: false, capped: false };
  }
  const cflFloor = Math.max(1, Math.ceil(dt / mpm.substepMaxDt));
  const wanted = Math.max(requested, cflFloor);
  const count = Math.max(1, Math.min(mpm.maxSubsteps, wanted));
  const subDt = dt / count;
  return {
    count,
    subDt,
    requested,
    cflFloor,
    guardFired: count !== requested,
    capped: subDt > mpm.substepMaxDt,
  };
}

// ── Constitutive step (dpv=6, stress-space Drucker–Prager) ──
//
// One particle's return mapping in principal Hencky (log-strain)
// space, tension-positive strains, pressure P compression-
// positive — the PoC dpv=6 formulas verbatim, in 3D invariants:
//   s_i = 2μ (e_i − trE/3),  P = −K trE,  q = sqrt(1.5 s·s)
//   τ_i = s_i − P,           f = q − η P
//   f ≤ 0            → elastic: τ and e pass through.
//   P < −cutoff      → apex: τ = 0, e = 0 (the PoC's pCut form).
//   otherwise        → dg = f / (3μ + η K η_ψ),
//                      q_n = q − 3μ dg,  P_n = P + K η_ψ dg,
//                      s_n = s (q_n/q),  e_n,i = s_n,i/(2μ) − P_n/(3K),
//                      τ_n,i = s_n,i − P_n.
  //   A radial return with q_n < 0 (overshoot — only possible
  //   in the tensile band −cutoff ≤ P < 0, where the negative
  //   ratio q_n/q would flip the deviator’s direction and the
  //   returned state would sit outside the cone while f reads
  //   ≈ 0 on its extension) falls to the apex projection.
// The return is closed-form (no iteration), so there is no
// non-convergence failure mode (design §3.1). The WGSL p2g pass
// implements this same function on the SVD frame's singular
// values; the element regression (premise §6-2) drives THIS
// function, and the twin/WGSL agreement is a premise-stage item.

export interface MpmConstitutiveParams {
  mu: number;
  bulkK: number;
  eta: number;
  etaPsi: number;
  tensileCutoff: number;
}

export interface MpmConstitutiveResult {
  /** Principal Kirchhoff (Hencky) stresses, tension-positive. */
  tau: [number, number, number];
  /** Returned principal log strains (the elastic part the
   *  solver rebuilds F from). */
  eNew: [number, number, number];
  /** Yield value after the return (≈ 0 when projected). */
  fAfter: number;
  projected: boolean;
  apex: boolean;
}

export function mpmConstitutiveStep(
  e: readonly [number, number, number],
  p: MpmConstitutiveParams,
): MpmConstitutiveResult {
  const trE = e[0] + e[1] + e[2];
  const s: [number, number, number] = [
    2 * p.mu * (e[0] - trE / 3),
    2 * p.mu * (e[1] - trE / 3),
    2 * p.mu * (e[2] - trE / 3),
  ];
  const P = -p.bulkK * trE;
  const q = Math.sqrt(1.5 * (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]));
  const tauTrial: [number, number, number] = [s[0] - P, s[1] - P, s[2] - P];
  const f = q - p.eta * P;
  if (f <= 0) {
    return { tau: tauTrial, eNew: [e[0], e[1], e[2]], fAfter: f, projected: false, apex: false };
  }
  if (P < -p.tensileCutoff) {
    return { tau: [0, 0, 0], eNew: [0, 0, 0], fAfter: 0, projected: false, apex: true }; // apex branch: fAfter is zero (integration rewrite of the erasing-op literal '-p.eta * 0', value identical)
  }
  const dg = f / (3 * p.mu + p.eta * p.bulkK * p.etaPsi);
  const qn = q - 3 * p.mu * dg;
  // Overshoot guard: qn < 0 means the radial return overshot
  // the cone’s apex — scaling s by qn/q would flip the
  // deviator’s direction. Drop the trial state to the apex
  // projection (same landing as the P < −cutoff branch).
  if (qn < 0) {
    return { tau: [0, 0, 0], eNew: [0, 0, 0], fAfter: 0, projected: false, apex: true };
  }
  const Pn = P + p.bulkK * p.etaPsi * dg;
  const ratio = q > 1e-12 ? qn / q : 0;
  const sn: [number, number, number] = [s[0] * ratio, s[1] * ratio, s[2] * ratio];
  const eNew: [number, number, number] = [
    sn[0] / (2 * p.mu) - Pn / (3 * p.bulkK),
    sn[1] / (2 * p.mu) - Pn / (3 * p.bulkK),
    sn[2] / (2 * p.mu) - Pn / (3 * p.bulkK),
  ];
  const tau: [number, number, number] = [sn[0] - Pn, sn[1] - Pn, sn[2] - Pn];
  return { tau, eNew, fAfter: qn - p.eta * Pn, projected: true, apex: false };
}

// ── SVD3 (Jacobi eigendecomposition + polar factor) ─────────
//
// The 3D PoC's form (mpm3d.js): fixed 10 sweeps over the three
// index pairs of B = FᵀF, V from the accumulated rotations,
// sigma = sqrt(eigenvalues), U = (F · V Σ⁻¹ Vᵀ) · V. Fixed
// sweep count (stopping point 7, settled at implementation
// start): the iteration count never depends on the input, so
// the cost is predictable and the result is a deterministic
// function of the input on a given device. Matrices are
// row-major number[9] (m[r*3+c]); the WGSL twin works on
// mat3x3 columns with the same arithmetic.

export interface MpmSvd3 {
  U: number[];
  sig: [number, number, number];
  V: number[];
}

export function svd3(F: readonly number[]): MpmSvd3 {
  // B = Fᵀ F (symmetric PSD), stored as 3 columns of vec3.
  const b00 = F[0] * F[0] + F[3] * F[3] + F[6] * F[6];
  const b01 = F[0] * F[1] + F[3] * F[4] + F[6] * F[7];
  const b02 = F[0] * F[2] + F[3] * F[5] + F[6] * F[8];
  const b11 = F[1] * F[1] + F[4] * F[4] + F[7] * F[7];
  const b12 = F[1] * F[2] + F[4] * F[5] + F[7] * F[8];
  const b22 = F[2] * F[2] + F[5] * F[5] + F[8] * F[8];
  // a = columns of B; v = columns of the accumulated rotation.
  const a = [
    [b00, b01, b02],
    [b01, b11, b12],
    [b02, b12, b22],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const pairs: Array<[number, number]> = [[0, 1], [0, 2], [1, 2]];
  for (let sweep = 0; sweep < 10; sweep++) {
    for (const [p, q] of pairs) {
      const apq = a[q][p];
      const app = a[p][p];
      const aqq = a[q][q];
      // Scale-relative skip (E01-2, applied here as the same
      // defect on the coupling path): an absolute 1e-12 threshold
      // skips every rotation for a tiny F, leaving V axis-aligned.
      if (Math.abs(apq) <= 1e-12 * Math.sqrt(Math.abs(app * aqq))) continue;
      const tau = (aqq - app) / (2 * apq);
      const t = tau >= 0
        ? 1 / (tau + Math.sqrt(1 + tau * tau))
        : -1 / (-tau + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;
      // J (matrix entries): J[p][p]=J[q][q]=c, J[p][q]=s,
      // J[q][p]=−s — the rotation that zeroes a[p][q] under
      // a ← Jᵀ (a J) for tau = (aqq − app) / (2 apq). The PoC
      // writes the same entries in column-array indexing
      // (J[q][p] there names the (row p, col q) entry); the
      // WGSL twin keeps the column form verbatim.
      // The update is applied directly to the p/q columns and
      // rows (the classical two-sided Jacobi update — the same
      // arithmetic as the full products, arranged to touch
      // only the rotated plane; the twin's scene cost is
      // dominated by this loop).
      for (let r = 0; r < 3; r++) {
        const arp = a[r][p], arq = a[r][q];
        a[r][p] = c * arp - s * arq;
        a[r][q] = s * arp + c * arq;
      }
      for (let cc = 0; cc < 3; cc++) {
        const pac = a[p][cc], qac = a[q][cc];
        a[p][cc] = c * pac - s * qac;
        a[q][cc] = s * pac + c * qac;
      }
      // v ← v J (columns p and q, same column form).
      for (let r = 0; r < 3; r++) {
        const vrp = v[r][p], vrq = v[r][q];
        v[r][p] = c * vrp - s * vrq;
        v[r][q] = s * vrp + c * vrq;
      }
    }
  }
  const sig: [number, number, number] = [
    Math.sqrt(Math.max(a[0][0], 0)),
    Math.sqrt(Math.max(a[1][1], 0)),
    Math.sqrt(Math.max(a[2][2], 0)),
  ];
  // V as row-major matrix (columns are the eigenvectors).
  const V = [
    v[0][0], v[0][1], v[0][2],
    v[1][0], v[1][1], v[1][2],
    v[2][0], v[2][1], v[2][2],
  ];
  // Sinv = V diag(1/sig) Vᵀ; R = F · Sinv; U = R · V.
  const sigInv = sig.map((s) => (s > 1e-5 ? 1 / s : 0));
  const Sinv = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let cc = 0; cc < 3; cc++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += V[r * 3 + k] * sigInv[k] * V[cc * 3 + k];
      Sinv[r * 3 + cc] = sum;
    }
  }
  const R = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let cc = 0; cc < 3; cc++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += F[r * 3 + k] * Sinv[k * 3 + cc];
      R[r * 3 + cc] = sum;
    }
  }
  const U = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let cc = 0; cc < 3; cc++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += R[r * 3 + k] * V[k * 3 + cc];
      U[r * 3 + cc] = sum;
    }
  }
  // Degenerate axes (E01-1): sigInv zeroes axes with sig <= 1e-5,
  // which leaves the corresponding U column at zero — not a
  // rotation — and silently defeats the splat coupling's
  // SIGMA_MIN clamp (a clamped axis still maps to zero through a
  // zero column). Complete the frame so U is always a proper
  // rotation: normalize the surviving columns, rebuild a missing
  // column from the cross product of the other two (cyclic order
  // keeps det = +1), and if two are missing rebuild a
  // perpendicular pair around the survivor; if none survive, the
  // identity.
  {
    const col = (k: number): [number, number, number] => [U[k], U[3 + k], U[6 + k]];
    const setCol = (k: number, v: [number, number, number]) => { U[k] = v[0]; U[3 + k] = v[1]; U[6 + k] = v[2]; };
    const norm = (v: [number, number, number]) => Math.hypot(v[0], v[1], v[2]);
    const cross = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
      a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
    ];
    const good: number[] = [];
    for (let k = 0; k < 3; k++) {
      const n = norm(col(k));
      if (n > 1e-9) { const c = col(k); setCol(k, [c[0] / n, c[1] / n, c[2] / n]); good.push(k); }
    }
    if (good.length === 2) {
      const missing = 3 - good[0] - good[1];
      setCol(missing, cross(col((missing + 1) % 3), col((missing + 2) % 3)));
    } else if (good.length === 1) {
      const i = good[0];
      const ci = col(i);
      const axes: Array<[number, number, number]> = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      let ref = axes[0]; let best = Infinity;
      for (const a of axes) {
        const d = Math.abs(a[0] * ci[0] + a[1] * ci[1] + a[2] * ci[2]);
        if (d < best) { best = d; ref = a; }
      }
      const d = ref[0] * ci[0] + ref[1] * ci[1] + ref[2] * ci[2];
      const raw: [number, number, number] = [ref[0] - d * ci[0], ref[1] - d * ci[1], ref[2] - d * ci[2]];
      const n = norm(raw);
      const j = (i + 1) % 3;
      const k = (i + 2) % 3;
      setCol(j, [raw[0] / n, raw[1] / n, raw[2] / n]);
      // (i, j, k) is a cyclic triple, so u_k = u_i x u_j keeps
      // the frame right-handed (det = +1).
      setCol(k, cross(col(i), col(j)));
    } else if (good.length === 0) {
      for (let i = 0; i < 9; i++) U[i] = i % 4 === 0 ? 1 : 0;
    }
  }
  return { U, sig, V };
}

// ── CPU twin of the WGSL solver ─────────────────────────────
//
// A full f64 mirror of the WGSL pass group (p2g / gridUpdate /
// g2p) over an explicit grid, with the grid accumulation
// quantised to i32 fixed point at MPM_FIXED_SCALE exactly as
// the WGSL atomics do (integer sums are order-independent, so
// the twin's grid state is the WGSL path's grid state up to the
// f32 rounding of the per-particle terms). The twin exists for
// the premise-stage element regression and the W2-internal
// small-scene re-measurement; it is not a runtime fallback (the
// solver is WebGPU-only).

export interface MpmTwinGrid {
  dim: { x: number; y: number; z: number };
  /** Domain min corner (solver units). */
  min: { x: number; y: number; z: number };
  dx: number;
}

export interface MpmTwinState {
  count: number;
  pos: Float64Array;
  vel: Float64Array;
  F: Float64Array;
  C: Float64Array;
  Jp: Float64Array;
  grid: MpmTwinGrid;
  /** Quantised grid accumulation (integer-valued f64). */
  gridMomMass: Float64Array;
  gridVel: Float64Array;
  projCount: number;
  apexCount: number;
  /** Fixed-point headroom diagnostics (stopping point 8): the
   *  largest scaled node mass / momentum seen, and whether any
   *  accumulation exceeded the i32 range. */
  maxScaledMass: number;
  maxScaledMom: number;
  overflowEvents: number;
}

export function createMpmTwinState(
  positions: ArrayLike<number>,
  grid: MpmTwinGrid,
): MpmTwinState {
  const count = Math.floor(positions.length / 3);
  const pos = new Float64Array(count * 3);
  const view = (positions as Float64Array).subarray
    ? (positions as Float64Array).subarray(0, count * 3)
    : Array.from(positions).slice(0, count * 3);
  pos.set(view);
  const F = new Float64Array(count * 9);
  for (let i = 0; i < count; i++) {
    F[i * 9 + 0] = 1;
    F[i * 9 + 4] = 1;
    F[i * 9 + 8] = 1;
  }
  const nodes = grid.dim.x * grid.dim.y * grid.dim.z;
  return {
    count,
    pos,
    vel: new Float64Array(count * 3),
    F,
    C: new Float64Array(count * 9),
    Jp: new Float64Array(count).fill(1),
    grid,
    gridMomMass: new Float64Array(nodes * 4),
    gridVel: new Float64Array(nodes * 3),
    projCount: 0,
    apexCount: 0,
    maxScaledMass: 0,
    maxScaledMom: 0,
    overflowEvents: 0,
  };
}

function mpmWeights1(f: number): [number, number, number] {
  return [
    0.5 * (1.5 - f) * (1.5 - f),
    0.75 - (f - 1) * (f - 1),
    0.5 * (f - 0.5) * (f - 0.5),
  ];
}

export interface MpmTwinStepParams {
  dt: number;
  mu: number;
  bulkK: number;
  eta: number;
  etaPsi: number;
  tensileCutoff: number;
  hardening: number;
  particleMass: number;
  particleVolume: number;
  /** Fixed-point scale of the quantised accumulation.
   *  Optional: absent keeps the conventional MPM_FIXED_SCALE
   *  (1e9) — the form the overflow defect reproduces against;
   *  a plan passes its derived scale here (GS-12). */
  fixedScale?: number;
  /** Signed vertical acceleration (gravity × −9.8 in product
   *  terms; the twin takes the resolved value). */
  gravityAccel: number;
  /** Floor weak form (GS-18 premise retake §7): when true,
   *  gridUpdate zeroes the tangential components (vx, vz) at
   *  the lowest stencil node layer (y = 2) after the normal
   *  removal — the twin-side floorNoslipLowest variant of
   *  record-gs18-floor-weak-form.md. Absent / false keeps
   *  the shipped floor form bit-identical. */
  floorNoslipLowest?: boolean;
}

/** One substep of the twin: p2g (F update + constitutive +
 *  quantised scatter), gridUpdate (normalise, gravity, boundary
 *  rules), g2p (APIC gather, advect, clamp). Mirrors the WGSL
 *  pass group formula for formula. */
export function stepMpmTwin(state: MpmTwinState, p: MpmTwinStepParams): void {
  const { dim, min, dx } = state.grid;
  const invDx = 1 / dx;
  const nodes = dim.x * dim.y * dim.z;
  const mm = state.gridMomMass;
  mm.fill(0);
  const scale = p.fixedScale ?? MPM_FIXED_SCALE;
  const coef = 4 * p.particleVolume * invDx * invDx;
  const nodeId = (x: number, y: number, z: number) => x + dim.x * (y + dim.y * z);
  const i32 = (v: number) => {
    const r = Math.round(v);
    if (r > 2147483647 || r < -2147483648) state.overflowEvents += 1;
    return Math.max(-2147483648, Math.min(2147483647, r));
  };

  // p2g
  for (let i = 0; i < state.count; i++) {
    const b3 = i * 3;
    const b9 = i * 9;
    const px = state.pos[b3], py = state.pos[b3 + 1], pz = state.pos[b3 + 2];
    const vx = state.vel[b3], vy = state.vel[b3 + 1], vz = state.vel[b3 + 2];
    const Cold = Array.from(state.C.subarray(b9, b9 + 9));
    const Fold = Array.from(state.F.subarray(b9, b9 + 9));
    // F ← (I + dt·C)·F
    const F = Array.from({ length: 9 }, () => 0);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        let sum = Fold[r * 3 + c];
        for (let k = 0; k < 3; k++) sum += p.dt * Cold[r * 3 + k] * Fold[k * 3 + c];
        F[r * 3 + c] = sum;
      }
    }
    const sv = svd3(F);
    const e: [number, number, number] = [
      Math.log(Math.max(sv.sig[0], 1e-6)),
      Math.log(Math.max(sv.sig[1], 1e-6)),
      Math.log(Math.max(sv.sig[2], 1e-6)),
    ];
    const harden = Math.exp(p.hardening * (1 - state.Jp[i]));
    const res = mpmConstitutiveStep(e, {
      mu: p.mu * harden,
      bulkK: p.bulkK * harden,
      eta: p.eta,
      etaPsi: p.etaPsi,
      tensileCutoff: p.tensileCutoff,
    });
    if (res.projected) state.projCount += 1;
    if (res.apex) state.apexCount += 1;
    // F ← U diag(exp(eNew)) Vᵀ
    const sigN = res.eNew.map((v) => Math.exp(v));
    const Fnew = Array.from({ length: 9 }, () => 0);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let k = 0; k < 3; k++) sum += sv.U[r * 3 + k] * sigN[k] * sv.V[c * 3 + k];
        Fnew[r * 3 + c] = sum;
      }
    }
    state.F.set(Fnew, b9);
    // Kirchhoff stress tensor τ = U diag(tau) Uᵀ
    const tauT = Array.from({ length: 9 }, () => 0);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let k = 0; k < 3; k++) sum += sv.U[r * 3 + k] * res.tau[k] * sv.U[c * 3 + k];
        tauT[r * 3 + c] = sum;
      }
    }
    // affine = −dt · coef · τ + pMass · C
    const aff = Array.from({ length: 9 }, () => 0);
    for (let k = 0; k < 9; k++) aff[k] = -p.dt * coef * tauT[k] + p.particleMass * Cold[k];

    const gx = (px - min.x) * invDx, gy = (py - min.y) * invDx, gz = (pz - min.z) * invDx;
    const baseX = Math.floor(gx - 0.5), baseY = Math.floor(gy - 0.5), baseZ = Math.floor(gz - 0.5);
    const fx = gx - baseX, fy = gy - baseY, fz = gz - baseZ;
    const wx = mpmWeights1(fx), wy = mpmWeights1(fy), wz = mpmWeights1(fz);
    for (let ox = 0; ox < 3; ox++) {
      for (let oy = 0; oy < 3; oy++) {
        for (let oz = 0; oz < 3; oz++) {
          const nx = baseX + ox, ny = baseY + oy, nz = baseZ + oz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= dim.x || ny >= dim.y || nz >= dim.z) continue;
          const w = wx[ox] * wy[oy] * wz[oz];
          const dpx = (ox - fx) * dx, dpy = (oy - fy) * dx, dpz = (oz - fz) * dx;
          // (affine · dpos): affine is row-major; (A d)_r = Σ_c A[r*3+c] d_c
          const adx = aff[0] * dpx + aff[1] * dpy + aff[2] * dpz;
          const ady = aff[3] * dpx + aff[4] * dpy + aff[5] * dpz;
          const adz = aff[6] * dpx + aff[7] * dpy + aff[8] * dpz;
          const id = nodeId(nx, ny, nz) * 4;
          mm[id + 0] += i32(w * (p.particleMass * vx + adx) * scale);
          mm[id + 1] += i32(w * (p.particleMass * vy + ady) * scale);
          mm[id + 2] += i32(w * (p.particleMass * vz + adz) * scale);
          mm[id + 3] += i32(w * p.particleMass * scale);
        }
      }
    }
  }
  for (let n = 0; n < nodes; n++) {
    const m = Math.abs(mm[n * 4 + 3]);
    if (m > state.maxScaledMass) state.maxScaledMass = m;
    for (let c = 0; c < 3; c++) {
      const v = Math.abs(mm[n * 4 + c]);
      if (v > state.maxScaledMom) state.maxScaledMom = v;
    }
  }

  // gridUpdate
  const gv = state.gridVel;
  for (let z = 0; z < dim.z; z++) {
    for (let y = 0; y < dim.y; y++) {
      for (let x = 0; x < dim.x; x++) {
        const n = nodeId(x, y, z);
        const id4 = n * 4;
        const id3 = n * 3;
        let vx = 0, vy = 0, vz = 0;
        const mass = mm[id4 + 3];
        if (mass !== 0) {
          vx = mm[id4 + 0] / mass;
          vy = mm[id4 + 1] / mass;
          vz = mm[id4 + 2] / mass;
        }
        vy += p.dt * p.gravityAccel;
        // Boundary rules (design §1.2): the floor layer is
        // no-slip (velocity fixed to 0); every face removes the
        // outward normal component within the PoC's 3-node band.
        if (y === 0) {
          vx = 0; vy = 0; vz = 0;
        } else {
          if (x < 3 && vx < 0) vx = 0;
          if (x > dim.x - 4 && vx > 0) vx = 0;
          if (y < 3 && vy < 0) vy = 0;
          if (y > dim.y - 4 && vy > 0) vy = 0;
          if (z < 3 && vz < 0) vz = 0;
          if (z > dim.z - 4 && vz > 0) vz = 0;
          // Floor weak form (opt-in, GS-18 premise retake
          // §7): at the lowest stencil node layer (y = 2 —
          // particles clamp to min + 3*dx, so no stencil
          // reaches y = 0/1), zero the tangential components
          // after the normal removal above.
          if (p.floorNoslipLowest === true && y === 2) {
            vx = 0; vz = 0;
          }
        }
        gv[id3] = vx; gv[id3 + 1] = vy; gv[id3 + 2] = vz;
      }
    }
  }

  // g2p
  const lo = { x: min.x + 3 * dx, y: min.y + 3 * dx, z: min.z + 3 * dx };
  const hi = {
    x: min.x + dim.x * dx - 3 * dx,
    y: min.y + dim.y * dx - 3 * dx,
    z: min.z + dim.z * dx - 3 * dx,
  };
  for (let i = 0; i < state.count; i++) {
    const b3 = i * 3;
    const b9 = i * 9;
    const px = state.pos[b3], py = state.pos[b3 + 1], pz = state.pos[b3 + 2];
    const gx = (px - min.x) * invDx, gy = (py - min.y) * invDx, gz = (pz - min.z) * invDx;
    const baseX = Math.floor(gx - 0.5), baseY = Math.floor(gy - 0.5), baseZ = Math.floor(gz - 0.5);
    const fx = gx - baseX, fy = gy - baseY, fz = gz - baseZ;
    const wx = mpmWeights1(fx), wy = mpmWeights1(fy), wz = mpmWeights1(fz);
    let vx = 0, vy = 0, vz = 0;
    const Cn = Array.from({ length: 9 }, () => 0);
    const factor = 4 * invDx * invDx;
    for (let ox = 0; ox < 3; ox++) {
      for (let oy = 0; oy < 3; oy++) {
        for (let oz = 0; oz < 3; oz++) {
          const nx = baseX + ox, ny = baseY + oy, nz = baseZ + oz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= dim.x || ny >= dim.y || nz >= dim.z) continue;
          const w = wx[ox] * wy[oy] * wz[oz];
          const dpx = (ox - fx) * dx, dpy = (oy - fy) * dx, dpz = (oz - fz) * dx;
          const id3 = nodeId(nx, ny, nz) * 3;
          const gvx = gv[id3], gvy = gv[id3 + 1], gvz = gv[id3 + 2];
          vx += w * gvx; vy += w * gvy; vz += w * gvz;
          // C += factor · w · (gv ⊗ dpos)  (row-major: C[r*3+c] += f·w·gv_r·d_c)
          Cn[0] += factor * w * gvx * dpx; Cn[1] += factor * w * gvx * dpy; Cn[2] += factor * w * gvx * dpz;
          Cn[3] += factor * w * gvy * dpx; Cn[4] += factor * w * gvy * dpy; Cn[5] += factor * w * gvy * dpz;
          Cn[6] += factor * w * gvz * dpx; Cn[7] += factor * w * gvz * dpy; Cn[8] += factor * w * gvz * dpz;
        }
      }
    }
    state.vel[b3] = vx; state.vel[b3 + 1] = vy; state.vel[b3 + 2] = vz;
    state.pos[b3] = Math.min(hi.x, Math.max(lo.x, px + p.dt * vx));
    state.pos[b3 + 1] = Math.min(hi.y, Math.max(lo.y, py + p.dt * vy));
    state.pos[b3 + 2] = Math.min(hi.z, Math.max(lo.z, pz + p.dt * vz));
    state.C.set(Cn, b9);
  }
}

// ── Scene recipe + deposit ruler (W4 materials) ─────────────
//
// The column-collapse scene recipe (registered §2): a regular
// lattice at the solver's particle spacing (dx/2) filling a
// column of half-width L0 and height H0 = a · L0 on the domain
// floor, thin in z (plane strain by scene construction: the
// slab is a few layers thick and the domain's z faces are its
// walls). Deterministic: no jitter (the registration's
// reproducibility reading — identical recipe values and keys).

export interface MpmColumnScene {
  positions: Float64Array;
  count: number;
  /** Initial half-width L0 (recipe value). */
  halfWidth: number;
  /** Initial height H0 = a · L0. */
  height: number;
  aspect: number;
  /** Effective floor for particles (domain min y + 3·dx, the
   *  g2p clamp bound — the PoC's floorY convention). */
  floorY: number;
  spacing: number;
}

export function buildMpmColumnScene(args: {
  grid: MpmTwinGrid;
  /** Column half-width L0 (solver units). */
  halfWidth: number;
  /** Aspect ratio a = H0 / L0. */
  aspect: number;
  /** Column centre x (default: domain centre x). */
  centerX?: number;
  /** Slab layers in z (plane strain: 4–8 by the design). */
  zLayers?: number;
}): MpmColumnScene {
  const { grid } = args;
  const spacing = grid.dx / 2;
  const floorY = grid.min.y + 3 * grid.dx;
  const cx = args.centerX ?? grid.min.x + (grid.dim.x * grid.dx) / 2;
  const cz = grid.min.z + (grid.dim.z * grid.dx) / 2;
  const L0 = args.halfWidth;
  const H0 = args.aspect * L0;
  const zLayers = Math.max(1, Math.floor(args.zLayers ?? 6));
  const nx = Math.max(1, Math.floor((2 * L0) / spacing));
  const ny = Math.max(1, Math.floor(H0 / spacing));
  const positions = new Float64Array(nx * ny * zLayers * 3);
  let w = 0;
  for (let iz = 0; iz < zLayers; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        positions[w++] = cx - L0 + (ix + 0.5) * spacing;
        positions[w++] = floorY + (iy + 0.5) * spacing;
        positions[w++] = cz + (iz - (zLayers - 1) / 2) * spacing;
      }
    }
  }
  return {
    positions,
    count: nx * ny * zLayers,
    halfWidth: L0,
    height: H0,
    aspect: args.aspect,
    floorY,
    spacing,
  };
}

/** Max particle speed in a twin state (the settle reading's
 *  numerator; registered §5: settle = every particle's speed
 *  at or below the script's threshold). */
export function mpmMaxSpeed(state: MpmTwinState): number {
  let max = 0;
  for (let i = 0; i < state.count; i++) {
    const vx = state.vel[i * 3], vy = state.vel[i * 3 + 1], vz = state.vel[i * 3 + 2];
    const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (sp > max) max = sp;
  }
  return max;
}

export function mpmHasNaN(state: MpmTwinState): boolean {
  for (let i = 0; i < state.pos.length; i++) {
    if (!Number.isFinite(state.pos[i]) || !Number.isFinite(state.vel[i])) return true;
  }
  return false;
}

// ── Deposit ruler (the D-2 form, generalised) ───────────────
//
// The PoC's established ruler (mpm.js, D-2): per-x-bin surface
// = the 95th percentile of particle heights in the bin; the
// repose angle is a least-squares line fit over the flank bins
// whose surface height above the floor lies between 80% and
// 30% of the peak height, fitted per side (a side with fewer
// than 3 usable bins is "flank not established"); the reading
// is the mean of the established sides. Runout: the toe is the
// outermost bin centre whose surface exceeds the floor by at
// least 2% of the peak height; R = (Lf − L0) / L0 with Lf the
// toe's distance from the column centre. The definitive ruler
// parameters are fixed by the measurement script (registered
// §5); this is the prototype form the W4 script starts from.

export interface MpmDepositReading {
  reposeDeg: number | null;
  flankLeftDeg: number | null;
  flankRightDeg: number | null;
  bothFlanks: boolean;
  peakHeight: number;
  toeX: number;
  runoutRatio: number;
  surface: Float64Array;
}

export function measureMpmDeposit(
  positions: ArrayLike<number>,
  opts: {
    xMin: number;
    xMax: number;
    floorY: number;
    bins?: number;
    percentile?: number;
    columnCenterX: number;
    halfWidth: number;
  },
): MpmDepositReading {
  const bins = opts.bins ?? 48;
  const pct = opts.percentile ?? 95;
  const binW = (opts.xMax - opts.xMin) / bins;
  const binYs: number[][] = Array.from({ length: bins }, () => []);
  const count = Math.floor(positions.length / 3);
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const bin = Math.max(0, Math.min(bins - 1, Math.floor((x - opts.xMin) / binW)));
    binYs[bin].push(y);
  }
  const surface = new Float64Array(bins);
  for (let i = 0; i < bins; i++) {
    const arr = binYs[i].slice().sort((a, b) => a - b);
    if (arr.length === 0) {
      surface[i] = opts.floorY;
      continue;
    }
    surface[i] = arr[Math.min(arr.length - 1, Math.ceil((pct / 100) * arr.length) - 1)];
  }
  let peakBin = 0;
  for (let i = 1; i < bins; i++) if (surface[i] > surface[peakBin]) peakBin = i;
  const peakY = surface[peakBin];
  const H = peakY - opts.floorY;
  const flank = (side: -1 | 1): { deg: number; bins: number } | null => {
    const pts: Array<[number, number]> = [];
    for (let i = peakBin + side; i >= 0 && i < bins; i += side) {
      const h = surface[i] - opts.floorY;
      if (h > 0.8 * H) continue;
      if (h < 0.3 * H) break;
      pts.push([opts.xMin + (i + 0.5) * binW, surface[i]]);
    }
    if (pts.length < 3) return null;
    const m = pts.length;
    let mx = 0, my = 0;
    for (const [x, y] of pts) { mx += x; my += y; }
    mx /= m; my /= m;
    let sxy = 0, sxx = 0;
    for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) * (x - mx); }
    const slope = sxx > 0 ? sxy / sxx : 0;
    return { deg: (Math.atan(Math.abs(slope)) * 180) / Math.PI, bins: m };
  };
  const flL = flank(-1);
  const flR = flank(1);
  const vals: number[] = [];
  if (flL) vals.push(flL.deg);
  if (flR) vals.push(flR.deg);
  // Toe: outermost bin (from the peak outward, both sides; the
  // runout reads the farther toe) above floor + 2% of peak.
  const toeThresh = opts.floorY + 0.02 * H;
  let toeDist = 0;
  for (let i = 0; i < bins; i++) {
    if (surface[i] > toeThresh) {
      const d = Math.abs(opts.xMin + (i + 0.5) * binW - opts.columnCenterX);
      if (d > toeDist) toeDist = d;
    }
  }
  return {
    reposeDeg: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null,
    flankLeftDeg: flL ? flL.deg : null,
    flankRightDeg: flR ? flR.deg : null,
    bothFlanks: Boolean(flL && flR),
    peakHeight: H,
    toeX: toeDist,
    runoutRatio: (toeDist - opts.halfWidth) / opts.halfWidth,
    surface,
  };
}

// ── U5-2 stage 1+2 (#531): the foundation mechanism and the
//    Stomakhin snow law (CPU twin) ──────────────────────────
//
// The stage-1 foundation (determination-u52-constitutive
// Q-01..Q-13; brief-u52-constitutive): candidate / committed
// generations (K1, role exchange — no copy), the material
// update as its own step after g2p (timing (a)), stop
// conditions S-1 / S-2 (mandatory) and S-4 (stop; threshold
// pre-registered), diagnostics S-3 / S-7 (recorded, never
// stopping), and the reason record. The mechanism applies
// ONLY to the complete-form law (snow); the sand twin above
// is structurally untouched (determination Q-12), and the
// snow step below duplicates the grid / g2p arithmetic of
// stepMpmTwin rather than refactoring it, for exactly that
// reason.
//
// The snow law (stage 2; Stomakhin 2013 via the CC 111
// collation, pre-registration prereg-u52-stage2-snow):
// F = Fe * Fp; the trial Fe is formed from the candidate C;
// its singular values are clamped to [1 - thetaC, 1 + thetaS]
// and the excess moves to Fp so the total F is preserved;
// hardening h = exp(xi * (1 - Jp)) scales mu and lambda and
// is read from the COMMITTED Fp generation (source point #7:
// the stress of a substep uses generation n's Fp).

/** Reason-record bits (the record's word 2 on the GPU side;
 *  one bit per condition, S-n -> bit (n-1), combined by OR so
 *  the record does not depend on execution order — M-1 §6). */
export const MPM_REASON_S1_NONFINITE = 1;
export const MPM_REASON_S2_INVERSION = 2;
export const MPM_REASON_S3_DEGENERATE = 4;
export const MPM_REASON_S4_DECOMP = 8;
export const MPM_REASON_S5_MATERIAL = 16;
export const MPM_REASON_S6_OUT_OF_DOMAIN = 32;
export const MPM_REASON_S7_GRID_SATURATION = 64;
/** The bits that stop the run (the rest are diagnostics). */
export const MPM_STOP_MASK =
  MPM_REASON_S1_NONFINITE | MPM_REASON_S2_INVERSION
  | MPM_REASON_S4_DECOMP | MPM_REASON_S5_MATERIAL;

/** S-3 degeneracy line (pre-registered, prereg-u52-q08 §3):
 *  a trial singular value below this is recorded as a
 *  diagnostic; it never stops (the clamp is the law's
 *  designed response to compression). */
export const MPM_S3_SIGMA_MIN = 1e-3;
/** S-4 decomposition line (pre-registered, prereg-u52-q08
 *  §3): a relative SVD reconstruction residual above this
 *  stops the run — a decomposition that cannot reproduce
 *  its input makes every downstream quantity meaningless. */
export const MPM_S4_RESIDUAL_MAX = 1e-4;

function det3x(F: ArrayLike<number>): number {
  return (
    F[0] * (F[4] * F[8] - F[5] * F[7])
    - F[1] * (F[3] * F[8] - F[5] * F[6])
    + F[2] * (F[3] * F[7] - F[4] * F[6])
  );
}

function mul3x(A: ArrayLike<number>, B: ArrayLike<number>): number[] {
  const out = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += A[r * 3 + k] * B[k * 3 + c];
      out[r * 3 + c] = sum;
    }
  }
  return out;
}

/** Snow elastic stress (Kirchhoff tau, row-major) from the
 *  committed Fe with the hardening of the committed Fp:
 *  h = exp(xi * (1 - Jp)) scales mu and lambda (Stomakhin
 *  eq. (2)); the stress form is the fixed-corotational
 *  Psi of source eq. (1) via lib/gpgpuMpmElastic.ts, whose
 *  volumetric term reads J_E (the elastic volume ratio),
 *  not the total J (CC 111 point #2). */
export function mpmSnowStressTau(
  Fe: ArrayLike<number>,
  Jp: number,
  mu: number,
  lambda: number,
  xi: number,
): number[] {
  const h = Math.exp(xi * (1 - Jp));
  return mpmFixedCorotationalStress(Array.from(Fe), mu * h, lambda * h).tau;
}

export interface MpmSnowUpdate {
  ok: boolean;
  /** Stop bits (a subset of MPM_STOP_MASK); 0 when ok. */
  stopBits: number;
  /** Diagnostic bits (S-3); may be set when ok. */
  diagBits: number;
  FeNext: number[];
  FpNext: number[];
  JpNext: number;
}

/** The snow plastic update of one particle (source §5/§7):
 *  trial Fe = (I + dt*C) * Fe (eq. (11), the velocity
 *  gradient carried by C); SVD; clamp the singular values
 *  to [1 - thetaC, 1 + thetaS]; Fe+ = U diag(clamped) V^T;
 *  Fp+ = (Fe+)^{-1} * trial * Fp (eq. (12)), so the total
 *  deformation is preserved. Failure conditions are the
 *  foundation's S-1 / S-2 (declared for snow by the stage-2
 *  pre-registration §4) plus S-4; S-3 is diagnostic only. */
export function mpmSnowPlasticUpdate(args: {
  Fe: ArrayLike<number>;
  Fp: ArrayLike<number>;
  C: ArrayLike<number>;
  dt: number;
  thetaC: number;
  thetaS: number;
}): MpmSnowUpdate {
  const { Fe, Fp, C, dt, thetaC, thetaS } = args;
  const fail = (stopBits: number, diagBits = 0): MpmSnowUpdate => ({
    ok: false,
    stopBits,
    diagBits,
    FeNext: Array.from(Fe),
    FpNext: Array.from(Fp),
    JpNext: det3x(Fp),
  });
  const trial = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = Fe[r * 3 + c];
      for (let k = 0; k < 3; k++) sum += dt * C[r * 3 + k] * Fe[k * 3 + c];
      trial[r * 3 + c] = sum;
    }
  }
  // S-1: a non-finite trial (non-finite C or Fe lands here).
  for (let i = 0; i < 9; i++) {
    if (!Number.isFinite(trial[i])) return fail(MPM_REASON_S1_NONFINITE);
  }
  // S-2: inversion, read from det directly — singular values
  // are non-negative by construction (Q-08 measurement §2).
  if (det3x(trial) <= 0) return fail(MPM_REASON_S2_INVERSION);
  const { U, sig, V } = svd3(trial);
  // S-4 (registered addition, prereg-u52-q08 §3-補): a trial
  // singular value at or below 1e-5 is under the f32 noise
  // floor and outside the WGSL form's completed axes, so the
  // decomposition is not a faithful basis for the update.
  if (Math.min(sig[0], sig[1], sig[2]) <= 1e-5) return fail(MPM_REASON_S4_DECOMP);
  // S-4: the decomposition must reproduce its input.
  let num = 0;
  let den = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += U[r * 3 + k] * sig[k] * V[c * 3 + k];
      num += (sum - trial[r * 3 + c]) ** 2;
      den += trial[r * 3 + c] ** 2;
    }
  }
  const residual = Math.sqrt(num) / Math.max(Math.sqrt(den), 1e-300);
  if (!(residual <= MPM_S4_RESIDUAL_MAX)) return fail(MPM_REASON_S4_DECOMP);
  // S-3: degeneracy is a diagnostic only.
  let diagBits = 0;
  if (Math.min(sig[0], sig[1], sig[2]) < MPM_S3_SIGMA_MIN) {
    diagBits |= MPM_REASON_S3_DEGENERATE;
  }
  const lo = 1 - thetaC;
  const hi = 1 + thetaS;
  const sc = [
    Math.min(hi, Math.max(lo, sig[0])),
    Math.min(hi, Math.max(lo, sig[1])),
    Math.min(hi, Math.max(lo, sig[2])),
  ];
  const FeNext = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += U[r * 3 + k] * sc[k] * V[c * 3 + k];
      FeNext[r * 3 + c] = sum;
    }
  }
  // (Fe+)^{-1} = V diag(1/sc) U^T from the same SVD.
  const inv = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += V[r * 3 + k] * (1 / sc[k]) * U[c * 3 + k];
      inv[r * 3 + c] = sum;
    }
  }
  const FpNext = mul3x(mul3x(inv, trial), Fp);
  for (let i = 0; i < 9; i++) {
    if (!Number.isFinite(FpNext[i]) || !Number.isFinite(FeNext[i])) {
      return fail(MPM_REASON_S1_NONFINITE, diagBits);
    }
  }
  const JpNext = det3x(FpNext);
  if (JpNext <= 0) return fail(MPM_REASON_S2_INVERSION, diagBits);
  return { ok: true, stopBits: 0, diagBits, FeNext, FpNext, JpNext };
}

/** The reason record (determination Q-11): the combined
 *  bits, the failing substep's ordinal, the smallest failing
 *  particle index, the failing particle count, and the last
 *  committed generation. "First failing particle" is not
 *  recorded — under parallel execution it is not
 *  reproducible (M-1 §6); the minimum index is. */
export interface MpmStopReasonRecord {
  bits: number;
  failedSubstepOrdinal: number;
  minParticle: number;
  failCount: number;
  committedGeneration: number;
}

export interface MpmSnowTwinState {
  count: number;
  grid: MpmTwinGrid;
  // Committed generation.
  pos: Float64Array;
  vel: Float64Array;
  C: Float64Array;
  Fe: Float64Array;
  Fp: Float64Array;
  /** Jp = det Fp per particle (committed). */
  Jp: Float64Array;
  // Candidate generation (scratch; never read as state
  // until the role exchange at commit).
  candPos: Float64Array;
  candVel: Float64Array;
  candC: Float64Array;
  candFe: Float64Array;
  candFp: Float64Array;
  candJp: Float64Array;
  gridMomMass: Float64Array;
  gridVel: Float64Array;
  /** Committed generation number (0 = the initial state). */
  generation: number;
  /** Substeps attempted, counting the failing one. */
  substepOrdinal: number;
  stopped: boolean;
  stopReason: MpmStopReasonRecord | null;
  /** Accumulated diagnostic bits (S-3 / S-7). */
  diagBits: number;
  maxScaledMass: number;
  maxScaledMom: number;
  overflowEvents: number;
}

export function createMpmSnowTwinState(
  positions: ArrayLike<number>,
  grid: MpmTwinGrid,
): MpmSnowTwinState {
  const count = Math.floor(positions.length / 3);
  const pos = new Float64Array(count * 3);
  const view = (positions as Float64Array).subarray
    ? (positions as Float64Array).subarray(0, count * 3)
    : Array.from(positions).slice(0, count * 3);
  pos.set(view);
  const ident = () => {
    const a = new Float64Array(count * 9);
    for (let i = 0; i < count; i++) {
      a[i * 9 + 0] = 1;
      a[i * 9 + 4] = 1;
      a[i * 9 + 8] = 1;
    }
    return a;
  };
  const nodes = grid.dim.x * grid.dim.y * grid.dim.z;
  return {
    count,
    grid,
    pos,
    vel: new Float64Array(count * 3),
    C: new Float64Array(count * 9),
    Fe: ident(),
    Fp: ident(),
    Jp: new Float64Array(count).fill(1),
    candPos: new Float64Array(count * 3),
    candVel: new Float64Array(count * 3),
    candC: new Float64Array(count * 9),
    candFe: ident(),
    candFp: ident(),
    candJp: new Float64Array(count).fill(1),
    gridMomMass: new Float64Array(nodes * 4),
    gridVel: new Float64Array(nodes * 3),
    generation: 0,
    substepOrdinal: 0,
    stopped: false,
    stopReason: null,
    diagBits: 0,
    maxScaledMass: 0,
    maxScaledMom: 0,
    overflowEvents: 0,
  };
}

export interface MpmSnowTwinStepParams {
  dt: number;
  mu: number;
  lambda: number;
  thetaC: number;
  thetaS: number;
  xi: number;
  particleMass: number;
  particleVolume: number;
  fixedScale?: number;
  /** Signed vertical acceleration (as in MpmTwinStepParams). */
  gravityAccel: number;
  floorNoslipLowest?: boolean;
}

/** One substep of the snow twin, in the timing-(a) order:
 *  p2g (stress from the committed generation; Fe/Fp are NOT
 *  written) -> grid update -> g2p (candidate pos/vel/C) ->
 *  material update (candidate Fe/Fp; failures marked) ->
 *  commit (role exchange) or stop (candidates discarded,
 *  the committed generation stands bit-exact). Returns true
 *  when the substep committed. A stopped state steps no
 *  further: the standard position update does not run and
 *  the history is not initialised (N1) — release is only by
 *  the explicit operations below (determination Q-10). */
export function stepMpmTwinSnow(
  state: MpmSnowTwinState,
  p: MpmSnowTwinStepParams,
): boolean {
  if (state.stopped) return false;
  state.substepOrdinal += 1;
  const { dim, min, dx } = state.grid;
  const invDx = 1 / dx;
  const nodes = dim.x * dim.y * dim.z;
  const mm = state.gridMomMass;
  mm.fill(0);
  const scale = p.fixedScale ?? MPM_FIXED_SCALE;
  const coef = 4 * p.particleVolume * invDx * invDx;
  const nodeId = (x: number, y: number, z: number) => x + dim.x * (y + dim.y * z);
  const overflowBefore = state.overflowEvents;
  const i32 = (v: number) => {
    const r = Math.round(v);
    if (r > 2147483647 || r < -2147483648) state.overflowEvents += 1;
    return Math.max(-2147483648, Math.min(2147483647, r));
  };

  // p2g (snow): stress from the committed Fe and the
  // hardening of the committed Fp; Fe/Fp are not written.
  for (let i = 0; i < state.count; i++) {
    const b3 = i * 3;
    const b9 = i * 9;
    const px = state.pos[b3], py = state.pos[b3 + 1], pz = state.pos[b3 + 2];
    const vx = state.vel[b3], vy = state.vel[b3 + 1], vz = state.vel[b3 + 2];
    const Cold = Array.from(state.C.subarray(b9, b9 + 9));
    const tauT = mpmSnowStressTau(
      state.Fe.subarray(b9, b9 + 9), state.Jp[i], p.mu, p.lambda, p.xi,
    );
    const aff = Array.from({ length: 9 }, () => 0);
    for (let k = 0; k < 9; k++) aff[k] = -p.dt * coef * tauT[k] + p.particleMass * Cold[k];
    const gx = (px - min.x) * invDx, gy = (py - min.y) * invDx, gz = (pz - min.z) * invDx;
    const baseX = Math.floor(gx - 0.5), baseY = Math.floor(gy - 0.5), baseZ = Math.floor(gz - 0.5);
    const fx = gx - baseX, fy = gy - baseY, fz = gz - baseZ;
    const wx = mpmWeights1(fx), wy = mpmWeights1(fy), wz = mpmWeights1(fz);
    for (let ox = 0; ox < 3; ox++) {
      for (let oy = 0; oy < 3; oy++) {
        for (let oz = 0; oz < 3; oz++) {
          const nx = baseX + ox, ny = baseY + oy, nz = baseZ + oz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= dim.x || ny >= dim.y || nz >= dim.z) continue;
          const w = wx[ox] * wy[oy] * wz[oz];
          const dpx = (ox - fx) * dx, dpy = (oy - fy) * dx, dpz = (oz - fz) * dx;
          const adx = aff[0] * dpx + aff[1] * dpy + aff[2] * dpz;
          const ady = aff[3] * dpx + aff[4] * dpy + aff[5] * dpz;
          const adz = aff[6] * dpx + aff[7] * dpy + aff[8] * dpz;
          const id = nodeId(nx, ny, nz) * 4;
          mm[id + 0] += i32(w * (p.particleMass * vx + adx) * scale);
          mm[id + 1] += i32(w * (p.particleMass * vy + ady) * scale);
          mm[id + 2] += i32(w * (p.particleMass * vz + adz) * scale);
          mm[id + 3] += i32(w * p.particleMass * scale);
        }
      }
    }
  }
  for (let n = 0; n < nodes; n++) {
    const m = Math.abs(mm[n * 4 + 3]);
    if (m > state.maxScaledMass) state.maxScaledMass = m;
    for (let c = 0; c < 3; c++) {
      const v = Math.abs(mm[n * 4 + c]);
      if (v > state.maxScaledMom) state.maxScaledMom = v;
    }
  }
  if (state.overflowEvents > overflowBefore) {
    state.diagBits |= MPM_REASON_S7_GRID_SATURATION;
  }

  // gridUpdate (the sand twin's rules verbatim).
  const gv = state.gridVel;
  for (let z = 0; z < dim.z; z++) {
    for (let y = 0; y < dim.y; y++) {
      for (let x = 0; x < dim.x; x++) {
        const n = nodeId(x, y, z);
        const id4 = n * 4;
        const id3 = n * 3;
        let vx = 0, vy = 0, vz = 0;
        const mass = mm[id4 + 3];
        if (mass !== 0) {
          vx = mm[id4 + 0] / mass;
          vy = mm[id4 + 1] / mass;
          vz = mm[id4 + 2] / mass;
        }
        vy += p.dt * p.gravityAccel;
        if (y === 0) {
          vx = 0; vy = 0; vz = 0;
        } else {
          if (x < 3 && vx < 0) vx = 0;
          if (x > dim.x - 4 && vx > 0) vx = 0;
          if (y < 3 && vy < 0) vy = 0;
          if (y > dim.y - 4 && vy > 0) vy = 0;
          if (z < 3 && vz < 0) vz = 0;
          if (z > dim.z - 4 && vz > 0) vz = 0;
          if (p.floorNoslipLowest === true && y === 2) {
            vx = 0; vz = 0;
          }
        }
        gv[id3] = vx; gv[id3 + 1] = vy; gv[id3 + 2] = vz;
      }
    }
  }

  // g2p into the CANDIDATE generation.
  const lo = { x: min.x + 3 * dx, y: min.y + 3 * dx, z: min.z + 3 * dx };
  const hi = {
    x: min.x + dim.x * dx - 3 * dx,
    y: min.y + dim.y * dx - 3 * dx,
    z: min.z + dim.z * dx - 3 * dx,
  };
  for (let i = 0; i < state.count; i++) {
    const b3 = i * 3;
    const b9 = i * 9;
    const px = state.pos[b3], py = state.pos[b3 + 1], pz = state.pos[b3 + 2];
    const gx = (px - min.x) * invDx, gy = (py - min.y) * invDx, gz = (pz - min.z) * invDx;
    const baseX = Math.floor(gx - 0.5), baseY = Math.floor(gy - 0.5), baseZ = Math.floor(gz - 0.5);
    const fx = gx - baseX, fy = gy - baseY, fz = gz - baseZ;
    const wx = mpmWeights1(fx), wy = mpmWeights1(fy), wz = mpmWeights1(fz);
    let vx = 0, vy = 0, vz = 0;
    const Cn = Array.from({ length: 9 }, () => 0);
    const factor = 4 * invDx * invDx;
    for (let ox = 0; ox < 3; ox++) {
      for (let oy = 0; oy < 3; oy++) {
        for (let oz = 0; oz < 3; oz++) {
          const nx = baseX + ox, ny = baseY + oy, nz = baseZ + oz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= dim.x || ny >= dim.y || nz >= dim.z) continue;
          const w = wx[ox] * wy[oy] * wz[oz];
          const dpx = (ox - fx) * dx, dpy = (oy - fy) * dx, dpz = (oz - fz) * dx;
          const id3 = nodeId(nx, ny, nz) * 3;
          const gvx = gv[id3], gvy = gv[id3 + 1], gvz = gv[id3 + 2];
          vx += w * gvx; vy += w * gvy; vz += w * gvz;
          Cn[0] += factor * w * gvx * dpx; Cn[1] += factor * w * gvx * dpy; Cn[2] += factor * w * gvx * dpz;
          Cn[3] += factor * w * gvy * dpx; Cn[4] += factor * w * gvy * dpy; Cn[5] += factor * w * gvy * dpz;
          Cn[6] += factor * w * gvz * dpx; Cn[7] += factor * w * gvz * dpy; Cn[8] += factor * w * gvz * dpz;
        }
      }
    }
    state.candVel[b3] = vx; state.candVel[b3 + 1] = vy; state.candVel[b3 + 2] = vz;
    state.candPos[b3] = Math.min(hi.x, Math.max(lo.x, px + p.dt * vx));
    state.candPos[b3 + 1] = Math.min(hi.y, Math.max(lo.y, py + p.dt * vy));
    state.candPos[b3 + 2] = Math.min(hi.z, Math.max(lo.z, pz + p.dt * vz));
    state.candC.set(Cn, b9);
  }

  // Material update (its own step; timing (a)). S-1 also
  // covers the candidate kinematics produced by g2p.
  let stopBits = 0;
  let diagBits = 0;
  let minParticle = -1;
  let failCount = 0;
  for (let i = 0; i < state.count; i++) {
    const b3 = i * 3;
    const b9 = i * 9;
    let bits = 0;
    for (let k = 0; k < 3; k++) {
      if (!Number.isFinite(state.candPos[b3 + k]) || !Number.isFinite(state.candVel[b3 + k])) {
        bits |= MPM_REASON_S1_NONFINITE;
      }
    }
    const upd = mpmSnowPlasticUpdate({
      Fe: state.Fe.subarray(b9, b9 + 9),
      Fp: state.Fp.subarray(b9, b9 + 9),
      C: state.candC.subarray(b9, b9 + 9),
      dt: p.dt,
      thetaC: p.thetaC,
      thetaS: p.thetaS,
    });
    bits |= upd.stopBits;
    diagBits |= upd.diagBits;
    if (bits !== 0) {
      stopBits |= bits;
      failCount += 1;
      if (minParticle < 0) minParticle = i;
    } else {
      state.candFe.set(upd.FeNext, b9);
      state.candFp.set(upd.FpNext, b9);
      state.candJp[i] = upd.JpNext;
    }
  }
  state.diagBits |= diagBits;
  if (stopBits !== 0) {
    state.stopped = true;
    state.stopReason = {
      bits: stopBits | diagBits,
      failedSubstepOrdinal: state.substepOrdinal,
      minParticle,
      failCount,
      committedGeneration: state.generation,
    };
    return false;
  }

  // Commit: the role exchange (no copy — Q-04's K1 form).
  const swap = (a: Float64Array, b: Float64Array) => [b, a] as const;
  [state.pos, state.candPos] = swap(state.pos, state.candPos);
  [state.vel, state.candVel] = swap(state.vel, state.candVel);
  [state.C, state.candC] = swap(state.C, state.candC);
  [state.Fe, state.candFe] = swap(state.Fe, state.candFe);
  [state.Fp, state.candFp] = swap(state.Fp, state.candFp);
  [state.Jp, state.candJp] = swap(state.Jp, state.candJp);
  state.generation += 1;
  return true;
}

/** Release operation (3) of determination Q-10: clear the
 *  stop and the reason record and resume from the committed
 *  generation (the candidates of the failed substep were
 *  never committed, so nothing is rewound). Explicit only —
 *  nothing in the solver calls this automatically. */
export function mpmSnowTwinRetryFromCommitted(state: MpmSnowTwinState): boolean {
  if (!state.stopped) return false;
  state.stopped = false;
  state.stopReason = null;
  return true;
}

/** Release operation (1) of determination Q-10: start over
 *  as a new run — the only release that discards the
 *  history (Fe = Fp = I, Jp = 1, generation 0). */
export function mpmSnowTwinReinitialize(
  state: MpmSnowTwinState,
  positions: ArrayLike<number>,
): void {
  const fresh = createMpmSnowTwinState(positions, state.grid);
  state.pos = fresh.pos;
  state.vel = fresh.vel;
  state.C = fresh.C;
  state.Fe = fresh.Fe;
  state.Fp = fresh.Fp;
  state.Jp = fresh.Jp;
  state.candPos = fresh.candPos;
  state.candVel = fresh.candVel;
  state.candC = fresh.candC;
  state.candFe = fresh.candFe;
  state.candFp = fresh.candFp;
  state.candJp = fresh.candJp;
  state.generation = 0;
  state.substepOrdinal = 0;
  state.stopped = false;
  state.stopReason = null;
  state.diagBits = 0;
}
