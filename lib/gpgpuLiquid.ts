/**
 * Liquid solver foundation (Limit plan stage 6, L0; design
 * STAGE6_L0_DESIGN_DRAFT §2/§4/§5, decisions STAGE6_DECISIONS
 * 1–2: main pool, DFSPH-first with the CFL substep mechanism
 * built in from L0/L1).
 *
 * This module is the single resolution point for the
 * `gpgpuLiquid*` keys and the CPU twin's scaffolding:
 *
 *   - `resolveLiquid(config)` — the keys, clamped. The radius
 *     and rest density are NOT liquid keys: the solver reads
 *     the existing `gpgpuSphRadius` / `gpgpuSphRestDensity`
 *     as its h / ρ0 (design §5.2).
 *   - `liquidSolverActive(config)` — the enable key only.
 *     While it is off, no liquid pass stands, no shader
 *     variant is selected and the stock strings stay
 *     byte-identical (the Orient channel's discipline).
 *   - The solver state type, mirroring the render-target
 *     packing the design fixes for L1 (design §2.3):
 *       liquidStateA (ping-pong): .xyz = predicted position,
 *                                 .w   = predicted density ρ*
 *       liquidStateB:             .x   = coefficient α,
 *                                 .y   = divergence error,
 *                                 .z   = κ (divergence),
 *                                 .w   = current density ρ
 *     L0 caps the solver at these two targets; a design that
 *     needs more stops and re-does the packing (design §2.3).
 *   - `liquidSolverStep` — the EMPTY solver step of L0: it
 *     runs the resolved iteration counts and returns the
 *     input state unchanged (identity). The L0 completion
 *     definition is that this empty solver agrees with the
 *     current SPH twin; the DFSPH density/divergence passes
 *     land in L1/L2 behind this same signature.
 *   - The three fixed scenes (dam break / static pool /
 *     droplet) as pure twin-side data, for the solver tests
 *     and the K1 comparison. The dam-break and static-pool
 *     grids reproduce the K1 reference harness
 *     (kalokagathia-pro/kaggle-k1-liquid-method/k1_sweep.py):
 *     same spacing, support radius, box, extents and particle
 *     counts (672 / 780). Two documented differences: the
 *     jitter stream is this repo's mulberry32 (the K1 harness
 *     draws from numpy's PCG64 — the streams are not
 *     bit-equal, the magnitude ±5% of spacing and the seed
 *     1234 are shared), and the droplet scene is new twin-side
 *     data with no K1 counterpart (exact grid, no jitter).
 *
 *   - The DFSPH twin (L1, bottom of this file): a pure,
 *     deterministic port of the K1 reference solver
 *     (k1_sweep.py's DFSPH half) over flat [x, y] arrays,
 *     with the same constants, kernels, α/κ correction form,
 *     boundary and speed clamps. It exists for K1 comparison
 *     and as the numerical reference for the shader passes;
 *     the L0 empty step above stays the identity regardless.
 *
 * Everything here is inert at the key defaults: the solver
 * is disabled and nothing consumes this module's state yet.
 */
import type { ParticleConfig } from '../types';
import { createSeededRng } from './seededRng';
import {
  adaptiveStepParamsFromTolerance,
  decideAdaptiveStep,
  type AdaptiveStepDecision,
} from './adaptiveStepControl';

// ── Key resolution ──────────────────────────────────────────

export interface ResolvedLiquid {
  /** DFSPH density-solver iterations per substep, 1–8. */
  densityIterations: number;
  /** DFSPH divergence-solver iterations per substep, 1–8. */
  divergenceIterations: number;
  /** CFL cap on one substep, in seconds (design decision 2:
   *  sub_dt ≤ 0.002s class). Always > 0 after resolution.
   *  GS-17: this is the EFFECTIVE value — the stored key is
   *  the λ=1 cap and resolution multiplies it by √λ (the
   *  Froude derivation), so the plan / CFL / adaptive paths
   *  that read this field follow the scale unchanged. */
  substepMaxDt: number;
  /** Cap on the derived substep count, 1–16. */
  maxSubsteps: number;
  /** Relative density/divergence error early-out threshold.
   *  0 is not a valid value ("always run all iterations" is
   *  NOT read into it): resolution pushes it to the lower
   *  bound instead (design §5.2). */
  errorTolerance: number;
  /** CFL substep estimation (stage 6, FPS round 2): while
   *  on, the frame's substep count may be REDUCED below the
   *  key-derived count when the measured maximum speed says
   *  the CFL step covers the frame in fewer substeps. It can
   *  never raise the count above the key-derived plan (the
   *  fixed derivation stays the ceiling — fast flows run
   *  exactly as before). Off at rest: the derivation is the
   *  fixed one, byte for byte. */
  cflEnabled: boolean;
  /** The CFL number of the velocity term, dt ≤ cflNumber ·
   *  spacing / |v|max. 0.4 is Bender & Koschier's value,
   *  verified verbatim against [BK15]/[BK17] by the B-2
   *  prototype (project-newaxis-prototypes, cflEstimator). */
  cflNumber: number;
  /** Floor on the CFL-reduced substep count: while the CFL
   *  estimation stands, the count never drops below this
   *  value (itself clamped to the fixed plan, which stays
   *  the ceiling). 1 is the pre-floor behaviour verbatim —
   *  the estimation may relax all the way to a single
   *  substep. Higher floors trade the FPS round-2 saving
   *  back for the fixed plan's per-frame solve depth: the
   *  gate's scene-B physics (tail KE decay, surface
   *  retention) did not hold at one substep, so the floor
   *  is the registered dial for re-measuring at 2 and 3.
   *  Read only inside the CFL path: with the estimation
   *  off, the derivation is the fixed one regardless. */
  cflMinSubsteps: number;
  /** Adaptive substep control (Layer 1 WP12, phase C full
   *  form): while on, the density error measured at the
   *  frame's final substep is judged against errorTolerance
   *  by the adaptive-step grammar (lib/adaptiveStepControl)
   *  and the verdict adjusts the NEXT frame's plan — the
   *  count may only rise above the plan the fixed / CFL
   *  derivation settled (that plan stays the floor) and
   *  never past maxSubsteps, so one substep's dt never
   *  exceeds what the settled plan already allowed and
   *  the registered substepMaxDt cap keeps its meaning.
   *  Off at rest: the derivation is the fixed / CFL one,
   *  byte for byte — the opt-in is what makes consuming
   *  errorTolerance in the derivation legitimate, since
   *  the tolerance has no "unset" state (phase C scope
   *  memo §2). */
  adaptiveEnabled: boolean;
  /** Froude scale λ (GS-17): the dimensionless length
   *  ratio stored by gpgpuLiquidFroudeScale, clamped to
   *  LIQUID_FROUDE_SCALE_MIN..MAX at resolution. 1 at
   *  rest, where every derivation below is the identity. */
  froudeScale: number;
  /** Effective speed clamp [m/s] (GS-17): LIQUID_MAX_SPEED
   *  · √λ, derived at resolution. The paper-form stage-end
   *  clamp, the saturation diagnostic and the GPU pass's
   *  uMaxSpeed all read this value, never the raw constant.
   *  At λ=1 it is LIQUID_MAX_SPEED exactly. */
  maxSpeed: number;
  /** Effective explode threshold [m/s] (GS-17):
   *  LIQUID_EXPLODE_SPEED · √λ, derived at resolution.
   *  At λ=1 it is LIQUID_EXPLODE_SPEED exactly. */
  explodeSpeed: number;
  /** Paper-form Jacobi update relaxation at the start of
   *  the ω window (stage6 L2 ω adoption): the update
   *  coefficient of liquidPaperPressureStage /
   *  liquidPaperPressureStageEta ramps linearly from this
   *  value back to LIQUID_PAPER_RELAXATION over the first
   *  paperOmegaWindowFrames frames of a pressure state's
   *  life (see liquidPaperOmegaForFrame). A solver
   *  constant carried on the resolution — like
   *  LIQUID_PAPER_RELAXATION itself, it is NOT a config
   *  key: the adoption corrects the solver's mathematics,
   *  it is not a user feature, and it is always on. At
   *  LIQUID_PAPER_RELAXATION the ramp is the identity and
   *  the form is the pre-adoption solver, byte for byte. */
  paperOmegaStart: number;
  /** Length of the ω window in frames, counted from the
   *  pressure state's creation (the moment the initial
   *  configuration is placed; a scene restart restarts
   *  the window). The registered readings are all at
   *  dt = 1/60, where the frame count and the solver time
   *  agree; widening the form to variable dt would need
   *  the key re-based on solver time. */
  paperOmegaWindowFrames: number;
}

export const LIQUID_ITERATIONS_MIN = 1;
export const LIQUID_ITERATIONS_MAX = 8;
export const LIQUID_MAX_SUBSTEPS_MIN = 1;
export const LIQUID_MAX_SUBSTEPS_MAX = 16;
/** Positive lower bound for the CFL cap: a zero or negative
 *  cap would make the substep derivation divide by zero. */
export const LIQUID_SUBSTEP_MAX_DT_MIN = 0.0001;
export const LIQUID_SUBSTEP_MAX_DT_MAX = 0.1;
export const LIQUID_ERROR_TOLERANCE_MIN = 0.0001;
export const LIQUID_ERROR_TOLERANCE_MAX = 1;
/** CFL number bounds: 0.4 (Bender & Koschier) is the
 *  default; the range keeps a mis-set key from either
 *  disabling the estimation by stealth (→ 0 would demand
 *  unbounded substeps, silently clamped to the ceiling) or
 *  relaxing it past the verified value's neighbourhood. */
export const LIQUID_CFL_NUMBER_MIN = 0.05;
export const LIQUID_CFL_NUMBER_MAX = 1;
export const LIQUID_CFL_NUMBER_DEFAULT = 0.4;
/** CFL substep floor bounds: 1 is the pre-floor behaviour
 *  (the estimation may relax to a single substep); the top
 *  matches the substep cap's own range, and resolution
 *  additionally clamps the floor to each frame's fixed
 *  plan, so a floor can never raise a plan above the
 *  fixed derivation. */
export const LIQUID_CFL_MIN_SUBSTEPS_MIN = 1;
export const LIQUID_CFL_MIN_SUBSTEPS_MAX = 16;
export const LIQUID_CFL_MIN_SUBSTEPS_DEFAULT = 1;
/** Froude scale λ bounds (GS-17): the scale key stores the
 *  dimensionless length ratio against the λ=1 reference
 *  configuration. 0.01–100 covers the registered
 *  verification scales (0.01 / 1 / 10) with headroom on
 *  both sides; the derived quantities (the speed caps and
 *  the substep dt cap) follow by √λ at resolution (see
 *  resolveLiquid). */
export const LIQUID_FROUDE_SCALE_MIN = 0.01;
export const LIQUID_FROUDE_SCALE_MAX = 100;
export const LIQUID_FROUDE_SCALE_DEFAULT = 1;
/** Step-down discipline of the CFL controller, taken from
 *  the B-2 prototype's minimum configuration (material
 *  §7.2): a one-step reduction must be comfortable by this
 *  margin for LIQUID_CFL_COOL_FRAMES consecutive frames
 *  before it applies; increases apply immediately. */
export const LIQUID_CFL_RELAX_MARGIN = 1.25;
export const LIQUID_CFL_COOL_FRAMES = 8;
/** Support radius → particle spacing of the solver's own
 *  derivation (liquidSolverDerived in gpgpuLiquidPass.ts:
 *  spacing = 0.4 · h). The CFL term's representative length
 *  is the spacing — the particle diameter of [BK15]'s CFL
 *  condition — so the plan takes spacing, never h. */
export const LIQUID_SPACING_PER_SUPPORT = 0.4;

export function clampLiquidIterations(v: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(LIQUID_ITERATIONS_MIN, Math.min(LIQUID_ITERATIONS_MAX, Math.round(v)));
}

export function clampLiquidMaxSubsteps(v: number): number {
  if (!Number.isFinite(v)) return 12;
  return Math.max(LIQUID_MAX_SUBSTEPS_MIN, Math.min(LIQUID_MAX_SUBSTEPS_MAX, Math.round(v)));
}

export function clampLiquidSubstepMaxDt(v: number): number {
  if (!Number.isFinite(v)) return 0.002;
  return Math.max(LIQUID_SUBSTEP_MAX_DT_MIN, Math.min(LIQUID_SUBSTEP_MAX_DT_MAX, v));
}

export function clampLiquidFroudeScale(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return LIQUID_FROUDE_SCALE_DEFAULT;
  return Math.max(LIQUID_FROUDE_SCALE_MIN, Math.min(LIQUID_FROUDE_SCALE_MAX, v));
}

export function clampLiquidErrorTolerance(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return LIQUID_ERROR_TOLERANCE_MIN;
  return Math.max(LIQUID_ERROR_TOLERANCE_MIN, Math.min(LIQUID_ERROR_TOLERANCE_MAX, v));
}

export function clampLiquidCflNumber(v: number): number {
  if (!Number.isFinite(v)) return LIQUID_CFL_NUMBER_DEFAULT;
  return Math.max(LIQUID_CFL_NUMBER_MIN, Math.min(LIQUID_CFL_NUMBER_MAX, v));
}

export function clampLiquidCflMinSubsteps(v: number): number {
  if (!Number.isFinite(v)) return LIQUID_CFL_MIN_SUBSTEPS_DEFAULT;
  return Math.max(LIQUID_CFL_MIN_SUBSTEPS_MIN, Math.min(LIQUID_CFL_MIN_SUBSTEPS_MAX, Math.round(v)));
}

export function resolveLiquid(
  config: Pick<ParticleConfig, 'gpgpuLiquidDensityIterations' | 'gpgpuLiquidDivergenceIterations' | 'gpgpuLiquidSubstepMaxDt' | 'gpgpuLiquidMaxSubsteps' | 'gpgpuLiquidErrorTolerance' | 'gpgpuLiquidCflEnabled' | 'gpgpuLiquidCflNumber' | 'gpgpuLiquidCflMinSubsteps' | 'gpgpuLiquidAdaptiveEnabled' | 'gpgpuLiquidFroudeScale'>,
): ResolvedLiquid {
  // GS-17 Froude derivation: the scale key stores λ alone;
  // every dimensioned cap follows by √λ here, at the single
  // resolution point, so no consumer can assemble an
  // inconsistent state. Gravity is NOT derived (Froude
  // similarity fixes g across scales — exponent 0; the
  // fixed-value judgement is registered in the GS-17
  // preregistration). At λ=1 each derivation is the
  // identity, byte for byte.
  const froudeScale = clampLiquidFroudeScale(config.gpgpuLiquidFroudeScale ?? LIQUID_FROUDE_SCALE_DEFAULT);
  const froudeSqrt = Math.sqrt(froudeScale);
  return {
    densityIterations: clampLiquidIterations(config.gpgpuLiquidDensityIterations ?? 2, 2),
    divergenceIterations: clampLiquidIterations(config.gpgpuLiquidDivergenceIterations ?? 2, 2),
    substepMaxDt: clampLiquidSubstepMaxDt((config.gpgpuLiquidSubstepMaxDt ?? 0.002) * froudeSqrt),
    maxSubsteps: clampLiquidMaxSubsteps(config.gpgpuLiquidMaxSubsteps ?? 12),
    errorTolerance: clampLiquidErrorTolerance(config.gpgpuLiquidErrorTolerance ?? 0.01),
    cflEnabled: !!config.gpgpuLiquidCflEnabled,
    cflNumber: clampLiquidCflNumber(config.gpgpuLiquidCflNumber ?? LIQUID_CFL_NUMBER_DEFAULT),
    cflMinSubsteps: clampLiquidCflMinSubsteps(config.gpgpuLiquidCflMinSubsteps ?? LIQUID_CFL_MIN_SUBSTEPS_DEFAULT),
    adaptiveEnabled: !!config.gpgpuLiquidAdaptiveEnabled,
    froudeScale,
    maxSpeed: LIQUID_MAX_SPEED * froudeSqrt,
    explodeSpeed: LIQUID_EXPLODE_SPEED * froudeSqrt,
    paperOmegaStart: LIQUID_PAPER_OMEGA_START,
    paperOmegaWindowFrames: LIQUID_PAPER_OMEGA_WINDOW_FRAMES,
  };
}

/** The liquid solver (pass group + velocity variant) stands
 *  only while the enable key is on. */
export function liquidSolverActive(
  config: Pick<ParticleConfig, 'gpgpuLiquidEnabled'>,
): boolean {
  return !!config.gpgpuLiquidEnabled;
}

// ── Substep derivation (design §4.4) ────────────────────────

export interface LiquidSubstepPlan {
  /** Substeps per frame, 1..resolved.maxSubsteps. Derived
   *  deterministically from the frame dt and the keys only —
   *  never from wall-clock load (design §4.3 C8). */
  count: number;
  /** frameDt / count (equal split, so frame boundaries stay
   *  exactly where they were without substeps). */
  subDt: number;
  /** True when the cap bit and subDt still exceeds the CFL
   *  cap: not silently stretched — L1 records this as a
   *  diagnostic (design §4.4). */
  capped: boolean;
}

export function planLiquidSubsteps(frameDt: number, liquid: ResolvedLiquid): LiquidSubstepPlan {
  const dt = Number.isFinite(frameDt) && frameDt > 0 ? frameDt : 0;
  if (dt === 0) return { count: 1, subDt: 0, capped: false };
  const wanted = Math.ceil(dt / liquid.substepMaxDt);
  const count = Math.max(1, Math.min(liquid.maxSubsteps, wanted));
  const subDt = dt / count;
  return { count, subDt, capped: subDt > liquid.substepMaxDt };
}

// ── CFL substep estimation (stage 6, FPS round 2) ─────────
//
// The velocity term of Bender & Koschier's CFL condition,
// in the B-2 prototype's verified form (cflEstimator.ts in
// project-newaxis-prototypes): dtCfl = cflNumber · L / |v|max
// with L the particle spacing (the diameter of [BK15]'s
// condition; the solver's spacing is LIQUID_SPACING_PER_
// SUPPORT · h). The prototype's acceleration and stiffness
// terms are NOT carried over: [BK15]/[BK17] control the
// DFSPH step by the velocity term alone, the prototype's
// own sweep could not isolate its (borrowed, unverified)
// acceleration term's contribution, and the solver-internal
// pressure accelerations are dt-dependent, so as an input
// they would be circular. What IS carried over is the
// prototype's asymmetric hysteresis (LiquidCflSubstep
// Controller below) and its determinism discipline: the
// estimate is a function of a max-reduction and integer
// arithmetic on it, never of wall-clock load (design
// §4.3 C8 holds — the input is the simulation's own state).
//
// The fixed derivation stays the ceiling: the CFL plan can
// only return counts at or below planLiquidSubsteps' count,
// so whenever the CFL condition demands at least the fixed
// count (fast flow), the plan is the fixed plan verbatim.
// A registered floor (gpgpuLiquidCflMinSubsteps, default 1)
// bounds the reduction from below inside the CFL path
// only; at its default the plan and the controller behave
// exactly as they did before the floor existed.

export interface LiquidCflPlan extends LiquidSubstepPlan {
  /** True when the CFL estimation actually set the count
   *  (enabled, a finite measured speed, and a requirement
   *  below the fixed ceiling). False = the fixed plan. */
  cflApplied: boolean;
  /** The CFL step bound in seconds (Infinity when no
   *  finite speed was measured, 0 when the speed is
   *  unbounded — both resolve to the fixed plan). */
  dtCfl: number;
  /** Raw substep requirement ceil(frameDt / dtCfl) before
   *  the ceiling is applied (Infinity at an unbounded
   *  speed). */
  required: number;
}

/** The CFL step bound for a measured maximum speed.
 *  A non-positive or non-finite speed bound resolves
 *  defensively: a measured 0 means nothing moves (an
 *  unbounded step is safe — Infinity), an unmeasurable
 *  speed (NaN / Infinity from a failed readback) means
 *  no relaxation is justified (0 — the fixed plan). */
export function liquidCflStepDt(cflNumber: number, spacing: number, vMax: number): number {
  if (Number.isNaN(vMax)) return 0;
  if (!Number.isFinite(vMax)) return 0;
  if (vMax <= 0) return Number.POSITIVE_INFINITY;
  return (cflNumber * spacing) / vMax;
}

export function planLiquidSubstepsCfl(
  frameDt: number,
  liquid: ResolvedLiquid,
  vMax: number,
  spacing: number,
): LiquidCflPlan {
  const base = planLiquidSubsteps(frameDt, liquid);
  const dt = Number.isFinite(frameDt) && frameDt > 0 ? frameDt : 0;
  if (!liquid.cflEnabled || dt === 0 || !(spacing > 0)) {
    return { ...base, cflApplied: false, dtCfl: Number.POSITIVE_INFINITY, required: base.count };
  }
  const dtCfl = liquidCflStepDt(liquid.cflNumber, spacing, vMax);
  const required = dtCfl === Number.POSITIVE_INFINITY ? 1
    : dtCfl > 0 ? Math.ceil(dt / dtCfl)
    : Number.POSITIVE_INFINITY;
  // The registered floor (cflMinSubsteps) bounds the
  // reduction from below, itself bounded by the fixed
  // plan: floor 1 reproduces the pre-floor plan exactly,
  // and no floor can lift the count past the ceiling.
  const floorRaw = Number.isFinite(liquid.cflMinSubsteps) ? Math.floor(liquid.cflMinSubsteps) : 1;
  const floor = Math.max(1, Math.min(base.count, floorRaw));
  const count = Math.max(floor, Math.min(base.count, required));
  return {
    count,
    subDt: dt / count,
    capped: base.capped && count >= base.count,
    cflApplied: count < base.count,
    dtCfl,
    required,
  };
}

/** Asymmetric-hysteresis controller over the pure CFL plan
 *  (B-2 prototype minimum configuration, §7.2, adapted):
 *  the prototype holds the solver's fixed count as a FLOOR
 *  and only ever adds substeps for safety; here the fixed
 *  count is the CEILING and the controller only smooths
 *  reductions — an increase of the requirement applies
 *  immediately, a decrease steps down by exactly one after
 *  LIQUID_CFL_COOL_FRAMES consecutive frames in which the
 *  one-step-down count is comfortable with the relax
 *  margin. The state is a deterministic function of the
 *  observed requirement sequence. One instance per solver.
 *
 *  The registered substep floor (minSubsteps, the
 *  gpgpuLiquidCflMinSubsteps key resolved) enters through
 *  the requirement itself: the observed requirement is
 *  raised to the floor BEFORE the hysteresis sees it, so
 *  the returned count can never pass below the floor and
 *  no separate floor rule is needed in the step-down
 *  logic — a decrease chases the floored requirement and
 *  stops exactly at it. The floor does NOT bypass the
 *  hysteresis on the way down: descending toward the
 *  floor still takes one step per cool window and still
 *  needs the relax-margin comfort of the step landed on.
 *  Raising the floor mid-run behaves like any requirement
 *  increase (it applies immediately), which is the safe
 *  direction. A floor above the ceiling is clamped to
 *  the ceiling — the fixed plan stays the ceiling. */
export class LiquidCflSubstepController {
  private prev: number | null = null;
  private cool = 0;

  /** Feed one frame's pure CFL plan; returns the substep
   *  count to run (minSubsteps..ceiling). minSubsteps
   *  defaults to 1, the pre-floor behaviour verbatim. */
  observe(frameDt: number, dtCfl: number, required: number, ceiling: number, minSubsteps = 1): number {
    const cap = Math.max(1, Math.floor(ceiling));
    const min = Math.max(1, Math.min(cap, Number.isFinite(minSubsteps) ? Math.floor(minSubsteps) : 1));
    const req = Math.max(min, Math.min(cap, Math.ceil(required)));
    if (this.prev === null) {
      this.prev = req;
      this.cool = 0;
      return this.prev;
    }
    if (this.prev > cap) this.prev = cap;
    if (req > this.prev) {
      this.prev = req;
      this.cool = 0;
    } else if (req < this.prev) {
      // Comfortable = the one-step-down step still meets
      // the CFL bound with the relax margin to spare.
      const comfort = dtCfl === Number.POSITIVE_INFINITY ? 1
        : dtCfl > 0 ? Math.ceil((frameDt * LIQUID_CFL_RELAX_MARGIN) / dtCfl)
        : Number.POSITIVE_INFINITY;
      this.cool = this.prev - 1 >= comfort ? this.cool + 1 : 0;
      if (this.cool >= LIQUID_CFL_COOL_FRAMES) {
        this.prev -= 1;
        this.cool = 0;
      }
    } else {
      this.cool = 0;
    }
    return this.prev;
  }

  reset(): void {
    this.prev = null;
    this.cool = 0;
  }

  get current(): number | null {
    return this.prev;
  }
}

// ── Adaptive substep control (Layer 1 WP12, phase C) ──────
//
// The applied form of the phase-A grammar, behind the
// opt-in key (ResolvedLiquid.adaptiveEnabled). The runner
// measures the pool-wide mean density error at the frame's
// final substep (the pass's density-error reduction — the
// quantity errorTolerance is stated in) and feeds it here;
// the verdict judges the substep dt that frame actually
// ran and stores the decided next dt. The NEXT frame's
// plan determination applies the stored target AFTER the
// fixed derivation and the CFL段 have settled the base
// plan (composition order: fixed → CFL → adaptive).
//
// Two grammar adaptations, both forced by the runner's
// shape (phase C scope memo §1.3 / recovery note):
//   - No reject-and-restep: the runner lands each stage's
//     correction over the velocity output in place and
//     keeps no pre-solve copy, so a rejection cannot be
//     retried inside the frame. The decision's shrink
//     factor is therefore applied to the next frame like
//     any other verdict — 'reject' degrades to the
//     strongest shrink, which is exactly the factor
//     decideAdaptiveStep already assigns it.
//   - The settled base plan is the floor: the applied
//     count never drops below the base plan's count, so
//     the adaptive段 can never relax a step past what the
//     fixed / CFL derivation allowed (the substepMaxDt
//     cap and the CFL floor keep their registered
//     meanings; the adaptive段 does not route around the
//     gate-verified CFL floor). "Grow" is relative to the
//     step the previous frame actually ran: after a
//     shrink raised the count, a grow verdict walks it
//     back down toward the base plan. The ceiling is
//     maxSubsteps, the same hard cap the fixed derivation
//     itself honours.
//
// The state is a deterministic function of the measured
// error sequence — the simulation's own state, never
// wall-clock load (design §4.3 C8 holds). An unmeasurable
// error (NaN from a failed readback, or a non-positive
// step) justifies no adjustment: any pending target is
// dropped and the next frame runs its settled base plan,
// the same degradation discipline as the CFL estimation's
// unmeasurable speed resolving to the fixed plan.

export class LiquidAdaptiveSubstepController {
  private pendingNextDt: number | null = null;
  private last: AdaptiveStepDecision | null = null;

  /** Judge one frame's measured mean density error
   *  against the resolved tolerance, for the substep dt
   *  that frame ran. Stores the decided next dt for the
   *  next frame's plan determination and returns the
   *  decision (null when the measurement cannot be
   *  judged — the pending target is dropped). */
  observe(errorEstimate: number, subDt: number, liquid: ResolvedLiquid): AdaptiveStepDecision | null {
    if (!Number.isFinite(errorEstimate) || errorEstimate < 0 || !(subDt > 0)) {
      this.pendingNextDt = null;
      this.last = null;
      return null;
    }
    const decision = decideAdaptiveStep({
      errorEstimate,
      dt: subDt,
      params: adaptiveStepParamsFromTolerance(liquid.errorTolerance),
    });
    this.pendingNextDt = decision.nextDt;
    this.last = decision;
    return decision;
  }

  /** Apply the pending target to this frame's settled
   *  base plan (fixed / CFL). Returns the base plan
   *  object itself when no target is pending or the
   *  target settles on the base count. */
  apply(frameDt: number, base: LiquidSubstepPlan, liquid: ResolvedLiquid): LiquidSubstepPlan {
    if (this.pendingNextDt === null || !(frameDt > 0) || !(this.pendingNextDt > 0)) return base;
    const wanted = Math.ceil(frameDt / this.pendingNextDt);
    const count = Math.max(base.count, Math.min(liquid.maxSubsteps, wanted));
    if (count === base.count) return base;
    const subDt = frameDt / count;
    return { count, subDt, capped: subDt > liquid.substepMaxDt };
  }

  reset(): void {
    this.pendingNextDt = null;
    this.last = null;
  }

  /** The most recent decision, or null when none stands
   *  (never observed, reset, or dropped as unjudgeable). */
  get current(): AdaptiveStepDecision | null {
    return this.last;
  }

  /** The stored next-frame substep-dt target, or null. */
  get pending(): number | null {
    return this.pendingNextDt;
  }
}

// ── Solver state (design §2.3 packing) ──────────────────────

/** One particle's liquid-solver state. The field order is
 *  the render-target packing of design §2.3; the helpers
 *  below convert to/from the two targets' channel tuples. */
export interface LiquidParticleState {
  /** liquidStateA .xyz — predicted position x*. */
  predictedPosition: [number, number, number];
  /** liquidStateA .w — predicted density ρ*. */
  predictedDensity: number;
  /** liquidStateB .x — DFSPH coefficient α. */
  alpha: number;
  /** liquidStateB .y — divergence error. */
  divergenceError: number;
  /** liquidStateB .z — κ of the divergence solve. */
  kappaDivergence: number;
  /** liquidStateB .w — current density ρ. The density read
   *  port for diagnostics and the stage-6 downstream
   *  (surface tension / foam / skinning). NOT the expression
   *  language's `den` supply (lib/gpgpuDensity.ts), which is
   *  a separate statistic by that module's own contract. */
  density: number;
}

/** The state a particle (re)starts from: prediction = the
 *  particle's position, density = rest density, no errors,
 *  no coefficients yet. */
export function liquidInitialState(
  position: readonly [number, number, number],
  restDensity: number,
): LiquidParticleState {
  return {
    predictedPosition: [position[0], position[1], position[2]],
    predictedDensity: restDensity,
    alpha: 0,
    divergenceError: 0,
    kappaDivergence: 0,
    density: restDensity,
  };
}

/** liquidStateA channels: [x*.x, x*.y, x*.z, ρ*]. */
export function liquidStateAChannels(state: LiquidParticleState): [number, number, number, number] {
  return [state.predictedPosition[0], state.predictedPosition[1], state.predictedPosition[2], state.predictedDensity];
}

/** liquidStateB channels: [α, divergence error, κ, ρ]. */
export function liquidStateBChannels(state: LiquidParticleState): [number, number, number, number] {
  return [state.alpha, state.divergenceError, state.kappaDivergence, state.density];
}

export function liquidStateFromChannels(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): LiquidParticleState {
  return {
    predictedPosition: [a[0], a[1], a[2]],
    predictedDensity: a[3],
    alpha: b[0],
    divergenceError: b[1],
    kappaDivergence: b[2],
    density: b[3],
  };
}

// ── Empty solver step (L0) ──────────────────────────────────

/**
 * The L0 empty solver: runs the resolved density and
 * divergence iteration counts and returns the input state
 * UNCHANGED (a fresh object with identical values — the step
 * is pure). However many iterations are configured, the
 * result is the identity; the DFSPH correction terms land in
 * L1/L2 behind this signature.
 */
export function liquidSolverStep(
  state: LiquidParticleState,
  liquid: ResolvedLiquid,
): LiquidParticleState {
  let current = state;
  for (let i = 0; i < liquid.densityIterations; i += 1) {
    // L0: no density correction yet (identity by design).
    current = current;
  }
  for (let i = 0; i < liquid.divergenceIterations; i += 1) {
    // L0: no divergence correction yet (identity by design).
    current = current;
  }
  return {
    predictedPosition: [current.predictedPosition[0], current.predictedPosition[1], current.predictedPosition[2]],
    predictedDensity: current.predictedDensity,
    alpha: current.alpha,
    divergenceError: current.divergenceError,
    kappaDivergence: current.kappaDivergence,
    density: current.density,
  };
}

/** The empty solver over a whole pool, in index order. */
export function liquidSolverStepAll(
  states: readonly LiquidParticleState[],
  liquid: ResolvedLiquid,
): LiquidParticleState[] {
  return states.map((s) => liquidSolverStep(s, liquid));
}

// ── Fixed scenes (twin-side pure data) ──────────────────────

/** Shared scene constants, identical to the K1 harness. */
export const LIQUID_SCENE_SEED = 1234;
export const LIQUID_SCENE_SPACING = 0.018;
export const LIQUID_SCENE_SUPPORT_RADIUS = 0.045;
export const LIQUID_SCENE_BOX = { width: 1.0, height: 0.8 } as const;

export type LiquidSceneId = 'damBreak' | 'staticPool' | 'droplet';

export interface LiquidSceneDefinition {
  id: LiquidSceneId;
  /** Initial particle positions, [x, y] pairs in row-major
   *  grid order (y rows outer, x fastest — the K1 harness's
   *  meshgrid ravel order). */
  positions: ReadonlyArray<readonly [number, number]>;
  particleCount: number;
}

/** numpy.arange-style axis: count = ceil((stop-start)/step),
 *  values = start + i*step. This reproduces the K1 harness's
 *  axis lengths exactly (a naive v += step loop loses the
 *  last dam-break column to floating-point drift). */
function sceneAxis(start: number, stop: number, step: number): number[] {
  const n = Math.ceil((stop - start) / step);
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) out.push(start + i * step);
  return out;
}

function gridScene(
  id: LiquidSceneId,
  x0: number, x1: number, y0: number, y1: number,
  jitter: boolean,
): LiquidSceneDefinition {
  const xs = sceneAxis(x0, x1, LIQUID_SCENE_SPACING);
  const ys = sceneAxis(y0, y1, LIQUID_SCENE_SPACING);
  const rng = createSeededRng(LIQUID_SCENE_SEED);
  const positions: Array<readonly [number, number]> = [];
  for (const y of ys) {
    for (const x of xs) {
      if (jitter) {
        // K1 magnitude: uniform ±5% of the spacing, drawn per
        // particle in (x, y) order. The stream is mulberry32,
        // not K1's numpy PCG64 (see the module header).
        const jx = (rng() * 2 - 1) * 0.05 * LIQUID_SCENE_SPACING;
        const jy = (rng() * 2 - 1) * 0.05 * LIQUID_SCENE_SPACING;
        positions.push([x + jx, y + jy]);
      } else {
        positions.push([x, y]);
      }
    }
  }
  return { id, positions, particleCount: positions.length };
}

/** K1 dam_break: a liquid block on the left that collapses.
 *  Extents x [0.04, 0.40), y [0.04, 0.60) → 672 particles. */
export function liquidSceneDamBreak(): LiquidSceneDefinition {
  return gridScene('damBreak', 0.04, 0.40, 0.04, 0.60, true);
}

/** K1 static_pool: a shallow pool at rest.
 *  Extents x [0.04, 0.96), y [0.04, 0.30) → 780 particles. */
export function liquidSceneStaticPool(): LiquidSceneDefinition {
  return gridScene('staticPool', 0.04, 0.96, 0.04, 0.30, true);
}

/** Droplet (twin-only, no K1 counterpart): an exact grid
 *  disc of radius 0.18 centred at (0.5, 0.55), no jitter. */
export function liquidSceneDroplet(): LiquidSceneDefinition {
  const cx = 0.5;
  const cy = 0.55;
  const radius = 0.18;
  const positions: Array<readonly [number, number]> = [];
  const steps = Math.ceil((radius * 2) / LIQUID_SCENE_SPACING);
  for (let iy = 0; iy <= steps; iy += 1) {
    for (let ix = 0; ix <= steps; ix += 1) {
      const x = cx - radius + ix * LIQUID_SCENE_SPACING;
      const y = cy - radius + iy * LIQUID_SCENE_SPACING;
      if (Math.hypot(x - cx, y - cy) <= radius) positions.push([x, y]);
    }
  }
  return { id: 'droplet', positions, particleCount: positions.length };
}

/** All three fixed scenes, in registration order. */
export const LIQUID_SCENES: ReadonlyArray<() => LiquidSceneDefinition> = [
  liquidSceneDamBreak,
  liquidSceneStaticPool,
  liquidSceneDroplet,
];

// ── DFSPH twin (L1) ─────────────────────────────────────────
//
// A pure, deterministic port of the K1 reference solver's
// DFSPH half (kalokagathia-pro/kaggle-k1-liquid-method/
// k1_sweep.py: build_pairs / kernel_w / kernel_grad /
// compute_density / compute_divergence / _dfsph_substep /
// dfsph_step / apply_boundary / clamp_speed), over flat
// [x0, y0, x1, y1, …] Float64Arrays. Constants, kernel forms,
// the α / κ correction, the boundary and the speed clamp are
// K1's exactly; the substep count comes from the L0
// derivation (planLiquidSubsteps with the resolved keys —
// at the defaults dt=1/60 → 9 and dt=1/120 → 5, matching
// the K1 CSV's substeps column).
//
// KNOWN DIFFERENCE (by design, see the module header): the
// scene jitter stream is mulberry32, not K1's numpy PCG64,
// so trajectories are NOT bit-equal to K1's. The port targets
// agreement in the metrics' behaviour (density error falling
// monotonically with iterations, iter-8 band ≈ 0.10–0.12 at
// dt=1/60 over 1 s), not in the digits.
//
// Neighbour search is a brute-force O(n²) scan (the fixed
// scenes cap at 780 particles). Pairs are emitted in
// particle-index order (i ascending, then j ascending) and
// every reduction accumulates in pair order, so the sums'
// order — and therefore the result — is fixed.

/** Gravity [m/s²], y only (K1 GRAVITY). */
export const LIQUID_GRAVITY = -9.81;
/** Speed clamp [m/s] (K1 VMAX, a safety clamp in both
 *  reference methods). */
export const LIQUID_MAX_SPEED = 10;
/** Above this speed a run counts as exploded (K1
 *  EXPLODE_SPEED; a metric-side judgement, not a clamp). */
export const LIQUID_EXPLODE_SPEED = 20;
/** GS-17: LIQUID_MAX_SPEED / LIQUID_EXPLODE_SPEED above stay
 *  the λ=1 reference values and are not rewritten. The
 *  values the paper form and the 3D metrics actually use
 *  are the Froude derivations (× √λ) resolved once in
 *  resolveLiquid and carried on ResolvedLiquid (maxSpeed /
 *  explodeSpeed). The K1 (2D) twin below keeps reading the
 *  raw constants (registered judgement J1). */
/** Particle mass: SPACING², the scale at which a rest
 *  lattice's density is ≈ ρ0 after calibration (K1). */
export const LIQUID_MASS = LIQUID_SCENE_SPACING * LIQUID_SCENE_SPACING;
/** Poly6 coefficient, 2D form: 4 / (π h⁸). */
export const LIQUID_POLY6_COEF = 4 / (Math.PI * LIQUID_SCENE_SUPPORT_RADIUS ** 8);
/** Spiky gradient coefficient, 2D form: −30 / (π h⁴). */
export const LIQUID_SPIKY_COEF = -30 / (Math.PI * LIQUID_SCENE_SUPPORT_RADIUS ** 4);
/** Poly6 at r = 0: COEF · (h²)³. */
export const LIQUID_KERNEL_W_ZERO = LIQUID_POLY6_COEF * (LIQUID_SCENE_SUPPORT_RADIUS * LIQUID_SCENE_SUPPORT_RADIUS) ** 3;

/** Ordered neighbour pairs within the support radius, in
 *  particle-index order. `vec` is pos_i − pos_j (the K1
 *  orientation: the gradient points from j towards i). */
export interface LiquidPairs {
  count: number;
  idxI: Int32Array;
  idxJ: Int32Array;
  vecX: Float64Array;
  vecY: Float64Array;
  dist: Float64Array;
}

export function liquidBuildPairs(positions: Float64Array, particleCount: number): LiquidPairs {
  const h = LIQUID_SCENE_SUPPORT_RADIUS;
  const idxI: number[] = [];
  const idxJ: number[] = [];
  const vecX: number[] = [];
  const vecY: number[] = [];
  const dist: number[] = [];
  for (let i = 0; i < particleCount; i += 1) {
    const xi = positions[2 * i];
    const yi = positions[2 * i + 1];
    for (let j = 0; j < particleCount; j += 1) {
      if (j === i) continue;
      const dx = xi - positions[2 * j];
      const dy = yi - positions[2 * j + 1];
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < h && d > 0) {
        idxI.push(i);
        idxJ.push(j);
        vecX.push(dx);
        vecY.push(dy);
        dist.push(d);
      }
    }
  }
  return {
    count: idxI.length,
    idxI: Int32Array.from(idxI),
    idxJ: Int32Array.from(idxJ),
    vecX: Float64Array.from(vecX),
    vecY: Float64Array.from(vecY),
    dist: Float64Array.from(dist),
  };
}

/** Poly6 kernel value at distance d (K1 kernel_w). */
export function liquidKernelW(d: number): number {
  const h2 = LIQUID_SCENE_SUPPORT_RADIUS * LIQUID_SCENE_SUPPORT_RADIUS;
  return LIQUID_POLY6_COEF * (h2 - d * d) ** 3;
}

/** Spiky kernel gradient for one pair: factor · vec, with
 *  factor = SPIKY_COEF · (h − d)² / d (K1 kernel_grad). */
export function liquidKernelGrad(vecX: number, vecY: number, d: number): [number, number] {
  const factor = (LIQUID_SPIKY_COEF * (LIQUID_SCENE_SUPPORT_RADIUS - d) ** 2) / d;
  return [vecX * factor, vecY * factor];
}

function liquidPairGradients(pairs: LiquidPairs): { gradX: Float64Array; gradY: Float64Array } {
  const gradX = new Float64Array(pairs.count);
  const gradY = new Float64Array(pairs.count);
  for (let p = 0; p < pairs.count; p += 1) {
    const [gx, gy] = liquidKernelGrad(pairs.vecX[p], pairs.vecY[p], pairs.dist[p]);
    gradX[p] = gx;
    gradY[p] = gy;
  }
  return { gradX, gradY };
}

/** Density ρ_i = m · (W(0) + Σ_j W_ij) (K1 compute_density). */
export function liquidComputeDensity(pairs: LiquidPairs, particleCount: number, mass: number): Float64Array {
  const rho = new Float64Array(particleCount).fill(mass * LIQUID_KERNEL_W_ZERO);
  for (let p = 0; p < pairs.count; p += 1) {
    rho[pairs.idxI[p]] += mass * liquidKernelW(pairs.dist[p]);
  }
  return rho;
}

/** Divergence div_i = Σ_j vol · (v_j − v_i) · ∇W_ij, with a
 *  uniform particle volume vol = m / ρ0 (K1
 *  compute_divergence). */
export function liquidComputeDivergence(
  pairs: LiquidPairs,
  gradX: Float64Array,
  gradY: Float64Array,
  velocities: Float64Array,
  volume: number,
  particleCount: number,
): Float64Array {
  const div = new Float64Array(particleCount);
  for (let p = 0; p < pairs.count; p += 1) {
    const i = pairs.idxI[p];
    const j = pairs.idxJ[p];
    const dvx = velocities[2 * j] - velocities[2 * i];
    const dvy = velocities[2 * j + 1] - velocities[2 * i + 1];
    div[i] += volume * (dvx * gradX[p] + dvy * gradY[p]);
  }
  return div;
}

/** Rest density calibration, K1's rule: the median of the
 *  initial configuration's densities (per scene, fixed for
 *  the run). */
export function liquidCalibrateRestDensity(positions: Float64Array, particleCount: number, mass: number): number {
  const rho = liquidComputeDensity(liquidBuildPairs(positions, particleCount), particleCount, mass);
  const sorted = Float64Array.from(rho).sort();
  const mid = Math.floor(particleCount / 2);
  return particleCount % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Speed clamp (K1 clamp_speed): |v| capped at VMAX. */
function liquidClampSpeed(velocities: Float64Array, particleCount: number): void {
  for (let i = 0; i < particleCount; i += 1) {
    const vx = velocities[2 * i];
    const vy = velocities[2 * i + 1];
    const speed = Math.sqrt(vx * vx + vy * vy);
    if (speed > LIQUID_MAX_SPEED) {
      const scale = LIQUID_MAX_SPEED / speed;
      velocities[2 * i] = vx * scale;
      velocities[2 * i + 1] = vy * scale;
    }
  }
}

/** Wall clamp (K1 apply_boundary): positions held inside
 *  the box by half a spacing; the velocity component
 *  pointing out of a touched wall is zeroed. */
function liquidApplyBoundary(positions: Float64Array, velocities: Float64Array, particleCount: number): void {
  const pad = 0.5 * LIQUID_SCENE_SPACING;
  const limits = [LIQUID_SCENE_BOX.width, LIQUID_SCENE_BOX.height];
  for (let axis = 0; axis < 2; axis += 1) {
    const limit = limits[axis];
    for (let i = 0; i < particleCount; i += 1) {
      const k = 2 * i + axis;
      if (positions[k] < pad) {
        positions[k] = pad;
        if (velocities[k] < 0) velocities[k] = 0;
      } else if (positions[k] > limit - pad) {
        positions[k] = limit - pad;
        if (velocities[k] > 0) velocities[k] = 0;
      }
    }
  }
}

/** One DFSPH substep (K1 _dfsph_substep), in place on the
 *  caller's arrays. Pairs, gradients, density and α are
 *  computed ONCE from the substep's starting positions; the
 *  two iteration stages then correct velocities against
 *  that fixed neighbourhood:
 *    α_i = 1 / (Σ_j vol·|∇W|² + |Σ_j vol·∇W|²)
 *    κ   = α · err / dt²,  v −= dt · Σ_j vol·(κ_i + κ_j)·∇W
 *  Density stage err = ρ + dt·(dρ/dt) − ρ0 with
 *  dρ/dt = Σ_j m·(v_i − v_j)·∇W; divergence stage
 *  err = −div·ρ0·dt. */
function liquidDfsphSubstep(
  positions: Float64Array,
  velocities: Float64Array,
  subDt: number,
  densityIterations: number,
  divergenceIterations: number,
  mass: number,
  restDensity: number,
  particleCount: number,
): void {
  for (let i = 0; i < particleCount; i += 1) velocities[2 * i + 1] += LIQUID_GRAVITY * subDt;
  const pairs = liquidBuildPairs(positions, particleCount);
  const { gradX, gradY } = liquidPairGradients(pairs);
  const rho = liquidComputeDensity(pairs, particleCount, mass);
  const volume = mass / restDensity;

  const denom = new Float64Array(particleCount);
  const sumGX = new Float64Array(particleCount);
  const sumGY = new Float64Array(particleCount);
  for (let p = 0; p < pairs.count; p += 1) {
    const i = pairs.idxI[p];
    denom[i] += volume * (gradX[p] * gradX[p] + gradY[p] * gradY[p]);
    sumGX[i] += volume * gradX[p];
    sumGY[i] += volume * gradY[p];
  }
  const alpha = new Float64Array(particleCount);
  for (let i = 0; i < particleCount; i += 1) {
    denom[i] += sumGX[i] * sumGX[i] + sumGY[i] * sumGY[i];
    alpha[i] = 1 / Math.max(denom[i], 1e-12);
  }

  const correct = (errAbs: Float64Array): void => {
    const kappa = new Float64Array(particleCount);
    for (let i = 0; i < particleCount; i += 1) kappa[i] = (alpha[i] * errAbs[i]) / (subDt * subDt);
    const dvX = new Float64Array(particleCount);
    const dvY = new Float64Array(particleCount);
    for (let p = 0; p < pairs.count; p += 1) {
      const coef = volume * (kappa[pairs.idxI[p]] + kappa[pairs.idxJ[p]]);
      dvX[pairs.idxI[p]] += coef * gradX[p];
      dvY[pairs.idxI[p]] += coef * gradY[p];
    }
    for (let i = 0; i < particleCount; i += 1) {
      velocities[2 * i] -= subDt * dvX[i];
      velocities[2 * i + 1] -= subDt * dvY[i];
    }
    liquidClampSpeed(velocities, particleCount);
  };

  // Density stage: erase the predicted density error.
  for (let it = 0; it < densityIterations; it += 1) {
    const err = new Float64Array(particleCount);
    for (let p = 0; p < pairs.count; p += 1) {
      const i = pairs.idxI[p];
      const j = pairs.idxJ[p];
      const dvx = velocities[2 * i] - velocities[2 * j];
      const dvy = velocities[2 * i + 1] - velocities[2 * j + 1];
      err[i] += mass * (dvx * gradX[p] + dvy * gradY[p]);
    }
    for (let i = 0; i < particleCount; i += 1) err[i] = rho[i] + subDt * err[i] - restDensity;
    correct(err);
  }

  // Divergence stage: erase the density change the
  // divergence would create over dt (−div · ρ0 · dt).
  for (let it = 0; it < divergenceIterations; it += 1) {
    const div = liquidComputeDivergence(pairs, gradX, gradY, velocities, volume, particleCount);
    const err = new Float64Array(particleCount);
    for (let i = 0; i < particleCount; i += 1) err[i] = -div[i] * restDensity * subDt;
    correct(err);
  }

  for (let i = 0; i < particleCount; i += 1) {
    positions[2 * i] += subDt * velocities[2 * i];
    positions[2 * i + 1] += subDt * velocities[2 * i + 1];
  }
  liquidApplyBoundary(positions, velocities, particleCount);
}

// ── Frame-level API (pure) ──────────────────────────────────

/** Metrics of one frame's END state, measured the way K1's
 *  run_point measures them (pairs rebuilt on the new
 *  positions): relative density error |ρ − ρ0| / ρ0 and
 *  |divergence|, plus the stability judgement (finite,
 *  no speed above EXPLODE_SPEED, no particle escaped past
 *  the box by more than h). */
export interface LiquidFrameMetrics {
  densityErrMean: number;
  densityErrMax: number;
  divergenceMean: number;
  divergenceMax: number;
  maxSpeed: number;
  escapedParticles: number;
  stable: boolean;
}

export function liquidMeasureFrame(
  positions: Float64Array,
  velocities: Float64Array,
  particleCount: number,
  mass: number,
  restDensity: number,
): LiquidFrameMetrics {
  const h = LIQUID_SCENE_SUPPORT_RADIUS;
  let finite = true;
  let maxSpeed = 0;
  let escapedParticles = 0;
  for (let i = 0; i < particleCount; i += 1) {
    const x = positions[2 * i];
    const y = positions[2 * i + 1];
    const vx = velocities[2 * i];
    const vy = velocities[2 * i + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(vx) || !Number.isFinite(vy)) finite = false;
    const speed = Math.sqrt(vx * vx + vy * vy);
    if (speed > maxSpeed) maxSpeed = speed;
    if (x < -h || x > LIQUID_SCENE_BOX.width + h || y < -h || y > LIQUID_SCENE_BOX.height + h) escapedParticles += 1;
  }
  const pairs = liquidBuildPairs(positions, particleCount);
  const { gradX, gradY } = liquidPairGradients(pairs);
  const rho = liquidComputeDensity(pairs, particleCount, mass);
  const div = liquidComputeDivergence(pairs, gradX, gradY, velocities, mass / restDensity, particleCount);
  let errSum = 0;
  let errMax = 0;
  let divSum = 0;
  let divMax = 0;
  for (let i = 0; i < particleCount; i += 1) {
    const err = Math.abs(rho[i] - restDensity) / restDensity;
    const d = Math.abs(div[i]);
    errSum += err;
    if (err > errMax) errMax = err;
    divSum += d;
    if (d > divMax) divMax = d;
  }
  return {
    densityErrMean: errSum / particleCount,
    densityErrMax: errMax,
    divergenceMean: divSum / particleCount,
    divergenceMax: divMax,
    maxSpeed,
    escapedParticles,
    stable: finite && maxSpeed <= LIQUID_EXPLODE_SPEED && escapedParticles === 0,
  };
}

export interface LiquidFrameResult {
  /** New positions (fresh arrays; inputs are not mutated). */
  positions: Float64Array;
  velocities: Float64Array;
  /** Substeps the frame was split into (planLiquidSubsteps). */
  substeps: number;
  /** True when the substep cap bit (design §4.4). */
  capped: boolean;
  /** End-of-frame metrics, K1's measurement convention. */
  metrics: LiquidFrameMetrics;
}

/**
 * Advance one frame with the DFSPH twin (K1 dfsph_step):
 * the frame dt is split by planLiquidSubsteps and each
 * substep runs the resolved density/divergence iteration
 * counts. Pure: the inputs are copied, never mutated.
 */
export function liquidDfsphStepFrame(
  positions: Float64Array,
  velocities: Float64Array,
  particleCount: number,
  frameDt: number,
  liquid: ResolvedLiquid,
  restDensity: number,
  mass: number = LIQUID_MASS,
): LiquidFrameResult {
  const pos = Float64Array.from(positions);
  const vel = Float64Array.from(velocities);
  const plan = planLiquidSubsteps(frameDt, liquid);
  if (plan.subDt > 0) {
    for (let s = 0; s < plan.count; s += 1) {
      liquidDfsphSubstep(pos, vel, plan.subDt, liquid.densityIterations, liquid.divergenceIterations, mass, restDensity, particleCount);
    }
  }
  return {
    positions: pos,
    velocities: vel,
    substeps: plan.count,
    capped: plan.capped,
    metrics: liquidMeasureFrame(pos, vel, particleCount, mass, restDensity),
  };
}

/** A scene as a frame-API starting point: flat positions,
 *  zero velocities, K1 mass, and the rest density
 *  calibrated from the scene itself (K1's median rule). */
export interface LiquidSceneFrame {
  positions: Float64Array;
  velocities: Float64Array;
  particleCount: number;
  mass: number;
  restDensity: number;
}

export function liquidSceneFrame(scene: LiquidSceneDefinition): LiquidSceneFrame {
  const positions = new Float64Array(scene.particleCount * 2);
  scene.positions.forEach(([x, y], i) => {
    positions[2 * i] = x;
    positions[2 * i + 1] = y;
  });
  return {
    positions,
    velocities: new Float64Array(scene.particleCount * 2),
    particleCount: scene.particleCount,
    mass: LIQUID_MASS,
    restDensity: liquidCalibrateRestDensity(positions, scene.particleCount, LIQUID_MASS),
  };
}

/** Bridge back to the L0 state type: per-particle
 *  LiquidParticleState from a frame's flat positions and a
 *  density array (e.g. liquidComputeDensity's output), with
 *  predicted position = position (z = 0) and the DFSPH
 *  coefficients zeroed (they are substep-internal). */
export function liquidStatesFromFrame(
  positions: Float64Array,
  densities: Float64Array,
  particleCount: number,
): LiquidParticleState[] {
  const out: LiquidParticleState[] = [];
  for (let i = 0; i < particleCount; i += 1) {
    const state = liquidInitialState([positions[2 * i], positions[2 * i + 1], 0], densities[i]);
    state.predictedDensity = densities[i];
    out.push(state);
  }
  return out;
}


// ── DFSPH paper form, 3D (L2) ───────────────────────────────
//
// A second DFSPH formulation next to the K1 twin above: the
// dimensionally consistent form of the original papers,
// implemented as NEW functions (the K1 twin's
// liquidDfsphSubstep is unchanged). Sources:
//
//   [BK15] Bender & Koschier, "Divergence-Free Smoothed
//     Particle Hydrodynamics", SCA 2015.
//   [BK17] Bender & Koschier, "Divergence-Free SPH for
//     Incompressible and Viscous Fluids", IEEE TVCG 2017
//     (journal version; its Algorithms 2/3 present the
//     solver in the accumulated-pressure form used here).
//   The iteration structure, stage order and warm start
//   follow the authors' own implementation (SPlisHSPlasH,
//   SPlisHSPlasH/DFSPH/TimeStepDFSPH.cpp), which is the
//   production reading of [BK17] Alg. 2/3: the state
//   variable is p/ρ², the pressure acceleration is
//   a_i = −Σ_j V_j (p_i/ρ_i² + p_j/ρ_j²) ∇W_ij, and each
//   Jacobi iteration updates
//     p/ρ² := max(p/ρ² − 0.5 · (s − (A p/ρ²)) · α/ρ, 0)
//   with the UNCLAMPED residual (the min(·, 0) clamp in the
//   reference code feeds only its error average). One
//   production constant is deliberately NOT ported: the
//   warm-start pressure cap (0.00025 on p·Δt²) is tied to
//   the reference's ρ0 = 1000 unit system and has no
//   counterpart in the papers.
//
// The formula set (all 3D, all consistent in length):
//   ρ_i   = Σ_j m_j W_ij  (self term included)
//   Dρ_i/Dt = Σ_j m_j (v_i − v_j) · ∇W_ij        [BK15 eq. 6]
//   V_j   = m_j / ρ_j  (current volumes)
//   α_i/ρ_i = 1 / ( Σ_j ‖V_j ∇W_ij‖² + ‖Σ_j V_j ∇W_ij‖² )
//                                                  [BK17 eq. 11]
//   (the factor below; its denominator's first term carries
//   V_j² through the norm — the volume-squared form whose
//   absence in the K1 α made that α scale-inconsistent,
//   see STAGE6_L2_DIAGNOSIS)
//   density stage:  s_i = 1 − (ρ_i/ρ0 + Δt · D̂_i),
//     D̂_i = Σ_j V_j (v_i − v_j) · ∇W_ij = (Dρ_i/Dt)/ρ-ish
//     rate in rest-density-normalised form [BK17 §3.3];
//     the solve drives the predicted density ρ_i* =
//     ρ_i + Δt·Dρ_i/Dt back to ρ0, with the Δt² placement
//     of [BK17] (factor pre-scaled by 1/Δt²).
//   divergence stage: s_i = −max(D̂_i, 0) (compression
//     only), factor pre-scaled by 1/Δt [BK17 §3.2 eq. 9/11];
//     particles with fewer than 20 neighbours are skipped
//     (particle-deficiency guard of the reference code).
//   Δv_i  = Δt · a_i(p/ρ²) applied ONCE per stage, after
//     the iterations [BK15 eq. 9 form].
//   warm start: p/ρ² is carried across substeps in a
//     LiquidPaperPressureState; a stage initialises
//     p/ρ² = 0.5 · (previous p/ρ²) where the source is
//     active, else 0 (the reference's USE_WARMSTART /
//     USE_WARMSTART_V branches).
//   stage order per substep (the reference step()):
//     divergence solve → gravity → density solve → advect.
//   kernels (task-prescribed, the K1 lineage's pair):
//     Poly6  W(d)  = 315/(64π h⁹) · (h² − d²)³
//     Spiky  ∇W    = −45/(π h⁶) · (h − d)² · (x_i − x_j)/d
//     (the papers' own simulations use the cubic spline
//     kernel [BK15 §3.4]; the Poly6/Spiky pair is kept for
//     continuity with the K1 twin — a documented deviation,
//     see STAGE6_L2_REFORM_RECORD.)
//   mass m = ρ0,nominal · spacing³ with ρ0,nominal = 1;
//     ρ0 itself is calibrated per scene by the median rule
//     (the density scale is a gauge freedom: ρ0 → c·ρ0,
//     m → c·m leaves the dynamics invariant).
//
// Scenes are 3D grids defined in SPACING UNITS, so one
// definition serves both scales of the L2 verification:
// the twin scale (spacing 0.018, h 0.045 — the L1 scenes'
// constants) and the product scale (spacing 4, h 10 — the
// L2 gate's). Box dimensions scale with S = spacing/0.018;
// gravity (−9.81) and the speed clamp (10) do NOT scale —
// they are the product's absolute constants, which is
// exactly the asymmetry the L2 diagnosis is about.
// Two scene choices differ from the 2D twin scenes, both
// measured (STAGE6_L2_REFORM_RECORD): the grids carry NO
// jitter (a ±5% jitter seeds local +4% density excesses;
// correcting one in a single substep needs Δv ~ ε·s/Δt,
// which is ~0.4 m/s at the twin scale but ~86 m/s at the
// product scale — the jitter, not the solver, blows the
// product-scale clamp), and the block starts in contact
// with the floor (bottom layer at pad + 0.05·spacing) so
// the "static pool" is static from the first frame at
// both scales. The pool fills ~90% of the floor so its
// resting state needs no lateral spreading; the dam
// spans the full depth so it collapses along x only.
//
// Neighbour search emits pairs in the 2D twin's order
// (i ascending, then j ascending) with all reductions in
// pair order, so the results are deterministic; a cell
// grid accelerates the search without changing the pair
// sequence (candidates are sorted back into index order,
// verified pair-for-pair against the brute-force scan).

/** Warm-start / Jacobi relaxation of the reference solver:
 *  p/ρ² starts at 0.5 × its previous value and each
 *  iteration moves it by 0.5 × residual × factor. The
 *  warm-start seed keeps this value at every frame; the
 *  UPDATE coefficient is windowed (see
 *  LIQUID_PAPER_OMEGA_START). */
export const LIQUID_PAPER_RELAXATION = 0.5;
/** Start value of the windowed Jacobi update relaxation ω
 *  (stage6 L2 ω adoption, design
 *  STAGE6_L2_OMEGA_ADOPTION_DESIGN_20261207, gate approval
 *  2026-12-07): for the first
 *  LIQUID_PAPER_OMEGA_WINDOW_FRAMES frames of a pressure
 *  state's life the update coefficient ramps linearly
 *  from this value back to LIQUID_PAPER_RELAXATION; from
 *  the window's end on it IS LIQUID_PAPER_RELAXATION, so
 *  the settled state's mathematics is the pre-adoption
 *  solver unchanged. The mechanism reading it answers
 *  (measured by the ω strength scan, ω0 = 0.25 / 0.125 /
 *  0.0625): solving the pressure system at full strength
 *  against the initial configuration manufactures a
 *  correction overshoot that becomes part of the
 *  pool/product density-error floor; the path-dependent
 *  share is real but bounded (~0.03 of settled level),
 *  and most of the floor remains a property of the
 *  settled state. 0.125 is the scan's measured point
 *  inside the gate-fixed candidate region [0.125, 0.25]
 *  (at 0.125 the gains had not yet shrunk, the iteration
 *  increment is at the map's interior minimum, and the
 *  interior shrinkage is the region's largest). A solver
 *  constant, not a config key (see
 *  ResolvedLiquid.paperOmegaStart). */
export const LIQUID_PAPER_OMEGA_START = 0.125;
/** Window length of the ω ramp, in frames counted from
 *  the pressure state's creation. 60 frames is the
 *  measured generation window: frames 1–60 hold ~all of
 *  the transient's clamp contact and of the accounting's
 *  generation term. */
export const LIQUID_PAPER_OMEGA_WINDOW_FRAMES = 60;

/** The Jacobi update relaxation ω for the frame with
 *  1-based index `frame` in a pressure state's life:
 *  ω(f) = ω0 + (LIQUID_PAPER_RELAXATION − ω0)·(f−1)/(W−1)
 *  for f < W, and LIQUID_PAPER_RELAXATION for f ≥ W
 *  (W = the resolved window length). Constant within a
 *  frame — every substep and both stages of the frame
 *  use the same value. With ω0 = LIQUID_PAPER_RELAXATION
 *  the value is LIQUID_PAPER_RELAXATION at every frame,
 *  exactly (the disabled form of the adoption design's
 *  verification, a test-level check, not a setting). */
export function liquidPaperOmegaForFrame(liquid: ResolvedLiquid, frame: number): number {
  const start = liquid.paperOmegaStart;
  const window = liquid.paperOmegaWindowFrames;
  if (!(frame < window)) return LIQUID_PAPER_RELAXATION;
  return start + (LIQUID_PAPER_RELAXATION - start) * (frame - 1) / (window - 1);
}
/** Relative size of the factor guard: the guard threshold
 *  is this fraction of the scene's own denominator scale
 *  (see liquidPaperFactorEpsilon), so its effect is the
 *  same at any length scale. */
export const LIQUID_PAPER_FACTOR_EPSILON_RELATIVE = 1e-6;

/** The factor guard threshold for a scene (a denominator
 *  at or below it yields factor 0 — the reference code's
 *  m_eps guard), in the relative form
 *  Dmin = cε · (ρ0/h)² with cε =
 *  LIQUID_PAPER_FACTOR_EPSILON_RELATIVE. The prescription
 *  is written for the paper's m-form denominator, whose
 *  dimension is [ρ0² L⁻²]; the denominator guarded here
 *  is the implementation's V-form (that denominator
 *  divided by ρ0², the authors' α/ρ normalisation), and
 *  with the scenes' ρ0 ≈ 1 gauge the two readings of the
 *  threshold differ by a factor ρ0² ≈ 0.96 — immaterial
 *  for a guard. What matters is the scaling: a fixed
 *  absolute threshold changes its relative effect by the
 *  squared scale ratio between scenes (a fixed 1e-5 is
 *  ~3e-9 of a typical denominator at the twin scale,
 *  ~1.4e-4 at the product scale), which is the same
 *  dimensional-inconsistency pattern as the reference
 *  code's fixed m_eps and the stock shader's
 *  max(denom, 1e-12), both written inside one unit
 *  system; (ρ0/h)² instead scales exactly as the
 *  denominator does, because ρ0 is scale-free across the
 *  scene family (the calibration returns the same value
 *  at both scales) and h carries the L⁻². (Clamp audit:
 *  this guard is the only numerical epsilon in the
 *  paper-form section, and it is relative. The remaining
 *  absolute constants are physical, not numerical:
 *  LIQUID_MAX_SPEED / LIQUID_EXPLODE_SPEED are the
 *  product's m/s constants, shared with the K1 twin; the
 *  boundary pad and scene offsets are spacing-relative;
 *  the divergence neighbour guard is a dimensionless
 *  count.) */
export function liquidPaperFactorEpsilon(restDensity: number, supportRadius: number): number {
  return LIQUID_PAPER_FACTOR_EPSILON_RELATIVE * (restDensity / supportRadius) ** 2;
}
/** Divergence-solve particle-deficiency guard, 3D (the
 *  reference skips particles with fewer neighbours). */
export const LIQUID_PAPER_MIN_DIVERGENCE_NEIGHBORS = 20;

/** Poly6 coefficient, 3D form: 315 / (64π h⁹). */
export function liquidPaperPoly6Coefficient(supportRadius: number): number {
  return 315 / (64 * Math.PI * supportRadius ** 9);
}

/** Spiky gradient coefficient, 3D form: −45 / (π h⁶). */
export function liquidPaperSpikyCoefficient(supportRadius: number): number {
  return -45 / (Math.PI * supportRadius ** 6);
}

/** Poly6 kernel value at distance d (3D). */
export function liquidPaperKernelW(d: number, supportRadius: number): number {
  return liquidPaperPoly6Coefficient(supportRadius) * (supportRadius * supportRadius - d * d) ** 3;
}

/** Ordered neighbour pairs within the support radius, in
 *  particle-index order (the 2D twin's determinism
 *  discipline). `vec` is pos_i − pos_j. */
export interface LiquidPairs3D {
  count: number;
  idxI: Int32Array;
  idxJ: Int32Array;
  vecX: Float64Array;
  vecY: Float64Array;
  vecZ: Float64Array;
  dist: Float64Array;
}

export function liquidPaperBuildPairs3D(
  positions: Float64Array,
  particleCount: number,
  supportRadius: number,
): LiquidPairs3D {
  // Cell-grid acceleration with the brute-force pair ORDER
  // preserved exactly: candidates from the 27 neighbour
  // cells are sorted back into ascending j before the
  // distance filter, so the emitted pairs — and therefore
  // every reduction's accumulation order — are identical
  // to the O(n^2) scan the 2D twin uses. (Verified pair-for
  // -pair against the brute-force scan; see the L2 record.)
  const cells = new Map<string, number[]>();
  const cellKey = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;
  for (let i = 0; i < particleCount; i += 1) {
    const key = cellKey(
      Math.floor(positions[3 * i] / supportRadius),
      Math.floor(positions[3 * i + 1] / supportRadius),
      Math.floor(positions[3 * i + 2] / supportRadius),
    );
    const bucket = cells.get(key);
    if (bucket) bucket.push(i);
    else cells.set(key, [i]);
  }
  const idxI: number[] = [];
  const idxJ: number[] = [];
  const vecX: number[] = [];
  const vecY: number[] = [];
  const vecZ: number[] = [];
  const dist: number[] = [];
  const candidates: number[] = [];
  for (let i = 0; i < particleCount; i += 1) {
    const xi = positions[3 * i];
    const yi = positions[3 * i + 1];
    const zi = positions[3 * i + 2];
    const cx = Math.floor(xi / supportRadius);
    const cy = Math.floor(yi / supportRadius);
    const cz = Math.floor(zi / supportRadius);
    candidates.length = 0;
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let oz = -1; oz <= 1; oz += 1) {
          const bucket = cells.get(cellKey(cx + ox, cy + oy, cz + oz));
          if (bucket) for (const j of bucket) candidates.push(j);
        }
      }
    }
    candidates.sort((a, b) => a - b);
    for (const j of candidates) {
      if (j === i) continue;
      const dx = xi - positions[3 * j];
      const dy = yi - positions[3 * j + 1];
      const dz = zi - positions[3 * j + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < supportRadius && d > 0) {
        idxI.push(i);
        idxJ.push(j);
        vecX.push(dx);
        vecY.push(dy);
        vecZ.push(dz);
        dist.push(d);
      }
    }
  }
  return {
    count: idxI.length,
    idxI: Int32Array.from(idxI),
    idxJ: Int32Array.from(idxJ),
    vecX: Float64Array.from(vecX),
    vecY: Float64Array.from(vecY),
    vecZ: Float64Array.from(vecZ),
    dist: Float64Array.from(dist),
  };
}

function liquidPaperPairGradients(
  pairs: LiquidPairs3D,
  supportRadius: number,
): { gradX: Float64Array; gradY: Float64Array; gradZ: Float64Array } {
  const gradX = new Float64Array(pairs.count);
  const gradY = new Float64Array(pairs.count);
  const gradZ = new Float64Array(pairs.count);
  const coef = liquidPaperSpikyCoefficient(supportRadius);
  for (let p = 0; p < pairs.count; p += 1) {
    const factor = (coef * (supportRadius - pairs.dist[p]) ** 2) / pairs.dist[p];
    gradX[p] = pairs.vecX[p] * factor;
    gradY[p] = pairs.vecY[p] * factor;
    gradZ[p] = pairs.vecZ[p] * factor;
  }
  return { gradX, gradY, gradZ };
}

/** Reference-factor (material keying) compensation
 *  strength (a solver constant, not a settings key):
 *  1 = the corrected form; 0 = the estimator returns its
 *  current form unchanged (the disabled form — the
 *  assignment is never consulted, so the current form is
 *  returned exactly). */
export const LIQUID_PAPER_REFERENCE_MATERIAL_COMPENSATION = 1;

/** The reference-lattice field of one scene: the current
 *  estimator's own readings on the scene's initial lattice
 *  placement, normalised by the calibrated rest density,
 *  γ(k) = ρ_ref(k) / ρ0, held in the scene's grid order
 *  (z layers outer, y rows, x fastest). The field is the
 *  construction material of the per-particle assignment
 *  (liquidPaperReferenceAssignment3D); it is never looked
 *  up by position at run time. */
export interface LiquidPaperReferenceField3D {
  originX: number;
  originY: number;
  originZ: number;
  spacing: number;
  nx: number;
  ny: number;
  nz: number;
  gamma: Float64Array;
}

/** Density ρ_i = m · (W(0) + Σ_j W_ij), 3D Poly6.
 *
 *  With a per-particle reference assignment given (and
 *  the compensation strength not 0), each reading is
 *  divided by the factor assigned to that particle at
 *  scene resolution, ρ̂_i = ρ_i / γ_i: the reference-
 *  factor boundary compensation in its material-keying
 *  form. γ_i = γ(k_i) is the reference field's value at
 *  the lattice point particle i occupied in the initial
 *  placement — a resolved constant carried by the
 *  particle, constant along its trajectory (dγ_i/dt = 0
 *  identically; no velocity-coupled source term exists).
 *  The lookup reads the particle's index and the
 *  assignment only: neither the current density nor the
 *  current position is an input, so the corrected
 *  estimator is a pure function of the configuration
 *  and the particles' identities. Its meaning becomes
 *  the density relative to the particle's own initial
 *  neighbourhood. With no assignment, or strength 0,
 *  the current form is returned unchanged (the
 *  accumulation order is untouched). */
export function liquidPaperComputeDensity3D(
  pairs: LiquidPairs3D,
  particleCount: number,
  mass: number,
  supportRadius: number,
  referenceGamma: Float64Array | null = null,
  strength: number = LIQUID_PAPER_REFERENCE_MATERIAL_COMPENSATION,
): Float64Array {
  const rho = new Float64Array(particleCount).fill(mass * liquidPaperKernelW(0, supportRadius));
  for (let p = 0; p < pairs.count; p += 1) {
    rho[pairs.idxI[p]] += mass * liquidPaperKernelW(pairs.dist[p], supportRadius);
  }
  if (strength !== 0 && referenceGamma !== null) {
    for (let i = 0; i < particleCount; i += 1) {
      rho[i] /= referenceGamma[i];
    }
  }
  return rho;
}

/** Rest density calibration, the K1 median rule, 3D.
 *  The calibration anchor reads the UNCORRECTED estimator
 *  (strength 0, no assignment): ρ0 stays the current
 *  form's calibrated value, bit-identical to the
 *  registered values, and the (a) check centres are not
 *  replaced. The exception is scoped to this anchor
 *  only — every other reading, (c) included, is taken
 *  with the corrected estimator. */
export function liquidPaperCalibrateRestDensity3D(
  positions: Float64Array,
  particleCount: number,
  mass: number,
  supportRadius: number,
): number {
  const rho = liquidPaperComputeDensity3D(
    liquidPaperBuildPairs3D(positions, particleCount, supportRadius),
    particleCount,
    mass,
    supportRadius,
    null,
    0,
  );
  const sorted = Float64Array.from(rho).sort();
  const mid = Math.floor(particleCount / 2);
  return particleCount % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Normalised density rate D̂_i = Σ_j V_j (v_i − v_j)·∇W_ij
 *  with current volumes V_j = m_j/ρ_j (the [BK17] rate
 *  behind both solver sources). */
function liquidPaperDensityRate(
  pairs: LiquidPairs3D,
  gradX: Float64Array,
  gradY: Float64Array,
  gradZ: Float64Array,
  velocities: Float64Array,
  volumes: Float64Array,
  particleCount: number,
): Float64Array {
  const out = new Float64Array(particleCount);
  for (let p = 0; p < pairs.count; p += 1) {
    const i = pairs.idxI[p];
    const j = pairs.idxJ[p];
    out[i] += volumes[j] * (
      (velocities[3 * i] - velocities[3 * j]) * gradX[p]
      + (velocities[3 * i + 1] - velocities[3 * j + 1]) * gradY[p]
      + (velocities[3 * i + 2] - velocities[3 * j + 2]) * gradZ[p]
    );
  }
  return out;
}

/** The DFSPH factor α_i/ρ_i ([BK17] eq. 11) and the
 *  neighbour counts (for the divergence guard). */
function liquidPaperFactor(
  pairs: LiquidPairs3D,
  gradX: Float64Array,
  gradY: Float64Array,
  gradZ: Float64Array,
  volumes: Float64Array,
  particleCount: number,
  factorEpsilon: number,
): { factor: Float64Array; neighborCount: Int32Array } {
  const term1 = new Float64Array(particleCount);
  const sumX = new Float64Array(particleCount);
  const sumY = new Float64Array(particleCount);
  const sumZ = new Float64Array(particleCount);
  const neighborCount = new Int32Array(particleCount);
  for (let p = 0; p < pairs.count; p += 1) {
    const i = pairs.idxI[p];
    const j = pairs.idxJ[p];
    const ax = volumes[j] * gradX[p];
    const ay = volumes[j] * gradY[p];
    const az = volumes[j] * gradZ[p];
    term1[i] += ax * ax + ay * ay + az * az;
    sumX[i] += ax;
    sumY[i] += ay;
    sumZ[i] += az;
    neighborCount[i] += 1;
  }
  const factor = new Float64Array(particleCount);
  for (let i = 0; i < particleCount; i += 1) {
    const denom = term1[i] + sumX[i] * sumX[i] + sumY[i] * sumY[i] + sumZ[i] * sumZ[i];
    factor[i] = denom > factorEpsilon ? 1 / denom : 0;
  }
  return { factor, neighborCount };
}

/** Pressure acceleration a_i = −Σ_j V_j (q_i + q_j) ∇W_ij
 *  for a p/ρ² field q. */
function liquidPaperPressureAccel(
  pairs: LiquidPairs3D,
  gradX: Float64Array,
  gradY: Float64Array,
  gradZ: Float64Array,
  volumes: Float64Array,
  pressureRho2: Float64Array,
  particleCount: number,
): { accX: Float64Array; accY: Float64Array; accZ: Float64Array } {
  const accX = new Float64Array(particleCount);
  const accY = new Float64Array(particleCount);
  const accZ = new Float64Array(particleCount);
  for (let p = 0; p < pairs.count; p += 1) {
    const i = pairs.idxI[p];
    const j = pairs.idxJ[p];
    const coef = volumes[j] * (pressureRho2[i] + pressureRho2[j]);
    accX[i] -= coef * gradX[p];
    accY[i] -= coef * gradY[p];
    accZ[i] -= coef * gradZ[p];
  }
  return { accX, accY, accZ };
}

/** (A q)_i = Σ_j V_j (a_i − a_j) · ∇W_ij for the pressure
 *  acceleration field a(q) — the Jacobi operator of
 *  [BK17] Alg. 2/3 (compute_aij_pj in the reference). */
function liquidPaperApplyOperator(
  pairs: LiquidPairs3D,
  gradX: Float64Array,
  gradY: Float64Array,
  gradZ: Float64Array,
  volumes: Float64Array,
  accX: Float64Array,
  accY: Float64Array,
  accZ: Float64Array,
  particleCount: number,
): Float64Array {
  const out = new Float64Array(particleCount);
  for (let p = 0; p < pairs.count; p += 1) {
    const i = pairs.idxI[p];
    const j = pairs.idxJ[p];
    out[i] += volumes[j] * (
      (accX[i] - accX[j]) * gradX[p]
      + (accY[i] - accY[j]) * gradY[p]
      + (accZ[i] - accZ[j]) * gradZ[p]
    );
  }
  return out;
}

/** Stage-end speed clamp. The cap is the caller's resolved
 *  effective value (ResolvedLiquid.maxSpeed — GS-17), never
 *  the raw LIQUID_MAX_SPEED constant. */
function liquidPaperClampSpeed3D(velocities: Float64Array, particleCount: number, maxSpeed: number): void {
  for (let i = 0; i < particleCount; i += 1) {
    const vx = velocities[3 * i];
    const vy = velocities[3 * i + 1];
    const vz = velocities[3 * i + 2];
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (speed > maxSpeed) {
      const scale = maxSpeed / speed;
      velocities[3 * i] = vx * scale;
      velocities[3 * i + 1] = vy * scale;
      velocities[3 * i + 2] = vz * scale;
    }
  }
}

/** One Jacobi pressure stage (density or divergence):
 *  fixed source s over the stage, factor pre-scaled by
 *  1/Δt^power, warm-started p/ρ², unclamped-residual
 *  updates projected to p/ρ² ≥ 0, and a single Δv = Δt·a
 *  application at the end. `suppress` (the divergence
 *  stage's particle-deficiency guard) zeroes a particle's
 *  source and every residual. Returns the stage's final
 *  p/ρ² (the warm-start seed for the next substep). The
 *  update coefficient is the caller's `omega` (the
 *  frame's windowed ω, liquidPaperOmegaForFrame); the
 *  warm-start seed keeps LIQUID_PAPER_RELAXATION. */
function liquidPaperPressureStage(
  pairs: LiquidPairs3D,
  gradX: Float64Array,
  gradY: Float64Array,
  gradZ: Float64Array,
  volumes: Float64Array,
  factor: Float64Array,
  velocities: Float64Array,
  particleCount: number,
  subDt: number,
  iterations: number,
  source: Float64Array,
  suppress: Uint8Array | null,
  dtPower: 1 | 2,
  warm: Float64Array,
  maxSpeed: number,
  omega: number,
): Float64Array {
  const scaled = new Float64Array(particleCount);
  const dtScale = dtPower === 2 ? subDt * subDt : subDt;
  for (let i = 0; i < particleCount; i += 1) scaled[i] = factor[i] / dtScale;
  const pressureRho2 = new Float64Array(particleCount);
  for (let i = 0; i < particleCount; i += 1) {
    if (source[i] < 0 && !(suppress && suppress[i])) {
      pressureRho2[i] = warm[i] > 0 ? LIQUID_PAPER_RELAXATION * warm[i] : 0;
    }
  }
  for (let it = 0; it < iterations; it += 1) {
    const { accX, accY, accZ } = liquidPaperPressureAccel(pairs, gradX, gradY, gradZ, volumes, pressureRho2, particleCount);
    const applied = liquidPaperApplyOperator(pairs, gradX, gradY, gradZ, volumes, accX, accY, accZ, particleCount);
    for (let i = 0; i < particleCount; i += 1) {
      if (suppress && suppress[i]) continue;
      const residuum = source[i] - applied[i] * dtScale;
      pressureRho2[i] = Math.max(pressureRho2[i] - omega * residuum * scaled[i], 0);
    }
  }
  const { accX, accY, accZ } = liquidPaperPressureAccel(pairs, gradX, gradY, gradZ, volumes, pressureRho2, particleCount);
  for (let i = 0; i < particleCount; i += 1) {
    velocities[3 * i] += subDt * accX[i];
    velocities[3 * i + 1] += subDt * accY[i];
    velocities[3 * i + 2] += subDt * accZ[i];
  }
  liquidPaperClampSpeed3D(velocities, particleCount, maxSpeed);
  return pressureRho2;
}

/** The warm-start pressure state carried across substeps
 *  and frames (the reference solver's persistent p/ρ²
 *  fields). Zero-filled at scene start. */
export interface LiquidPaperPressureState {
  density: Float64Array;
  divergence: Float64Array;
  /** Frames advanced since this state was created. The
   *  ω window is keyed on this count: the state's
   *  creation IS the moment the initial configuration is
   *  placed, so a scene restart restarts the window, and
   *  the window keys on the initial configuration's age,
   *  not on the application's clock. Advanced once per
   *  stepped frame by the frame functions (both forms
   *  identically); a frame that does not step
   *  (subDt = 0) does not age the configuration. */
  frame: number;
}

export function liquidPaperInitialPressureState(particleCount: number): LiquidPaperPressureState {
  return {
    density: new Float64Array(particleCount),
    divergence: new Float64Array(particleCount),
    frame: 0,
  };
}

/** Box boundary, the K1 lineage's clamp in 3D: positions
 *  held inside the box by half a spacing; the velocity
 *  component pointing out of a touched wall is zeroed. */
function liquidPaperApplyBoundary3D(
  positions: Float64Array,
  velocities: Float64Array,
  particleCount: number,
  spacing: number,
  box: { width: number; height: number; depth: number },
): void {
  const pad = 0.5 * spacing;
  const limits = [box.width, box.height, box.depth];
  for (let axis = 0; axis < 3; axis += 1) {
    const limit = limits[axis];
    for (let i = 0; i < particleCount; i += 1) {
      const k = 3 * i + axis;
      if (positions[k] < pad) {
        positions[k] = pad;
        if (velocities[k] < 0) velocities[k] = 0;
      } else if (positions[k] > limit - pad) {
        positions[k] = limit - pad;
        if (velocities[k] > 0) velocities[k] = 0;
      }
    }
  }
}

/** One paper-form DFSPH substep, in place on the caller's
 *  arrays and pressure state. Neighbourhood, density,
 *  volumes and factor are computed ONCE from the substep's
 *  starting positions; the stages then run in the
 *  reference order (divergence → gravity → density). */
function liquidPaperDfsphSubstep3D(
  positions: Float64Array,
  velocities: Float64Array,
  subDt: number,
  densityIterations: number,
  divergenceIterations: number,
  mass: number,
  restDensity: number,
  particleCount: number,
  spacing: number,
  supportRadius: number,
  box: { width: number; height: number; depth: number },
  pressureState: LiquidPaperPressureState,
  maxSpeed: number,
  omega: number,
  referenceGamma: Float64Array | null,
): void {
  const pairs = liquidPaperBuildPairs3D(positions, particleCount, supportRadius);
  const { gradX, gradY, gradZ } = liquidPaperPairGradients(pairs, supportRadius);
  const rho = liquidPaperComputeDensity3D(pairs, particleCount, mass, supportRadius, referenceGamma);
  const volumes = new Float64Array(particleCount);
  for (let i = 0; i < particleCount; i += 1) volumes[i] = mass / rho[i];
  const { factor, neighborCount } = liquidPaperFactor(
    pairs, gradX, gradY, gradZ, volumes, particleCount,
    liquidPaperFactorEpsilon(restDensity, supportRadius),
  );

  // Divergence stage on the incoming velocities.
  {
    const rate = liquidPaperDensityRate(pairs, gradX, gradY, gradZ, velocities, volumes, particleCount);
    const source = new Float64Array(particleCount);
    const suppress = new Uint8Array(particleCount);
    for (let i = 0; i < particleCount; i += 1) {
      if (neighborCount[i] < LIQUID_PAPER_MIN_DIVERGENCE_NEIGHBORS) {
        suppress[i] = 1;
      } else {
        source[i] = -Math.max(rate[i], 0);
      }
    }
    pressureState.divergence = liquidPaperPressureStage(
      pairs, gradX, gradY, gradZ, volumes, factor, velocities, particleCount,
      subDt, divergenceIterations, source, suppress, 1, pressureState.divergence,
      maxSpeed, omega,
    );
  }

  for (let i = 0; i < particleCount; i += 1) velocities[3 * i + 1] += LIQUID_GRAVITY * subDt;

  // Density stage on the predicted velocities.
  {
    const rate = liquidPaperDensityRate(pairs, gradX, gradY, gradZ, velocities, volumes, particleCount);
    const source = new Float64Array(particleCount);
    for (let i = 0; i < particleCount; i += 1) {
      source[i] = 1 - (rho[i] / restDensity + subDt * rate[i]);
    }
    pressureState.density = liquidPaperPressureStage(
      pairs, gradX, gradY, gradZ, volumes, factor, velocities, particleCount,
      subDt, densityIterations, source, null, 2, pressureState.density,
      maxSpeed, omega,
    );
  }

  for (let i = 0; i < particleCount; i += 1) {
    positions[3 * i] += subDt * velocities[3 * i];
    positions[3 * i + 1] += subDt * velocities[3 * i + 1];
    positions[3 * i + 2] += subDt * velocities[3 * i + 2];
  }
  liquidPaperApplyBoundary3D(positions, velocities, particleCount, spacing, box);
}

// ── 3D scenes (spacing-unit definitions) ────────────────────

export type LiquidScene3DId = 'pool3d' | 'damBreak3d';

export interface LiquidScene3DDefinition {
  id: LiquidScene3DId;
  /** Initial particle positions, flat [x, y, z] triples in
   *  grid order (z layers outer, y rows, x fastest). */
  positions: Float64Array;
  particleCount: number;
  spacing: number;
  /** Support radius h = 2.5 · spacing. */
  supportRadius: number;
  box: { width: number; height: number; depth: number };
  /** Lattice counts of the grid fill, present only for
   *  scenes built on a regular lattice (liquidGridScene3D).
   *  Scenes whose initial placement is not a lattice fill
   *  carry no counts, and no reference assignment is built
   *  for them (the compensation factor stays ≡ 1). */
  gridCounts?: { nx: number; ny: number; nz: number };
}

function liquidGridScene3D(
  id: LiquidScene3DId,
  spacing: number,
  nx: number,
  ny: number,
  nz: number,
  box: { width: number; height: number; depth: number },
  x0: number,
  z0: number,
): LiquidScene3DDefinition {
  const positions = new Float64Array(nx * ny * nz * 3);
  // Bottom layer in contact with the floor: pad (0.5
  // spacing) + 0.05 spacing, so the block starts at rest
  // on the boundary at both scales.
  const y0 = 0.55 * spacing;
  let w = 0;
  for (let iz = 0; iz < nz; iz += 1) {
    for (let iy = 0; iy < ny; iy += 1) {
      for (let ix = 0; ix < nx; ix += 1) {
        positions[w] = x0 + ix * spacing;
        positions[w + 1] = y0 + iy * spacing;
        positions[w + 2] = z0 + iz * spacing;
        w += 3;
      }
    }
  }
  return {
    id,
    positions,
    particleCount: nx * ny * nz,
    spacing,
    supportRadius: 2.5 * spacing,
    box,
    gridCounts: { nx, ny, nz },
  };
}

/** Static pool, 3D: a 24 × 10 × 12 block filling ~90% of
 *  the floor of its box, at rest. One spacing-unit
 *  definition for both L2 scales (S = spacing / 0.018
 *  scales the box; at the twin scale the box is
 *  0.45 × 0.8 × 0.23, at the product scale
 *  100 × 177.8 × 51.1). */
export function liquidScenePool3D(spacing: number): LiquidScene3DDefinition {
  const scale = spacing / LIQUID_SCENE_SPACING;
  const nx = 24;
  const nz = 12;
  const box = { width: 0.45 * scale, height: 0.8 * scale, depth: 0.23 * scale };
  const x0 = (box.width - (nx - 1) * spacing) / 2;
  const z0 = (box.depth - (nz - 1) * spacing) / 2;
  return liquidGridScene3D('pool3d', spacing, nx, 10, nz, box, x0, z0);
}

/** Dam break, 3D: a 10 × 12 × 12 block against the left
 *  wall, spanning (nearly) the full depth so the collapse
 *  runs along x; the box leaves ~10 spacings of runout. */
export function liquidSceneDamBreak3D(spacing: number): LiquidScene3DDefinition {
  const scale = spacing / LIQUID_SCENE_SPACING;
  const nz = 12;
  const box = { width: 0.36 * scale, height: 0.8 * scale, depth: 0.234 * scale };
  const x0 = spacing;
  const z0 = (box.depth - (nz - 1) * spacing) / 2;
  return liquidGridScene3D('damBreak3d', spacing, 10, 12, nz, box, x0, z0);
}

/** Build the reference-lattice field of a scene: the
 *  current (uncorrected) estimator applied once to the
 *  scene's initial placement — the identical point set —
 *  normalised by the calibrated rest density. Reading the
 *  uncorrected estimator here is the construction itself
 *  (the field is the estimator's own reading on the
 *  scene definition's standard configuration), not the
 *  calibration anchor's exception. Scenes whose initial
 *  placement is not a lattice fill carry no field (null)
 *  and the factor stays ≡ 1 for them. */
export function liquidPaperBuildReferenceField3D(
  scene: LiquidScene3DDefinition,
  mass: number,
  restDensity: number,
): LiquidPaperReferenceField3D | null {
  const counts = scene.gridCounts;
  if (counts === undefined) return null;
  const rhoRef = liquidPaperComputeDensity3D(
    liquidPaperBuildPairs3D(scene.positions, scene.particleCount, scene.supportRadius),
    scene.particleCount,
    mass,
    scene.supportRadius,
  );
  const gamma = new Float64Array(scene.particleCount);
  for (let k = 0; k < scene.particleCount; k += 1) gamma[k] = rhoRef[k] / restDensity;
  return {
    originX: scene.positions[0],
    originY: scene.positions[1],
    originZ: scene.positions[2],
    spacing: scene.spacing,
    nx: counts.nx,
    ny: counts.ny,
    nz: counts.nz,
    gamma,
  };
}

/** The material-keying assignment of a scene: γ_i =
 *  γ(k_i), the reference field's value at the lattice
 *  point particle i occupied in the initial placement.
 *  The lattice point is recovered from the particle's
 *  initial position against the field's origin and
 *  spacing, so the assignment is a deterministic
 *  function of the scene definition (the initial
 *  placement and the field) alone — no run-time state
 *  of any kind is read, and the result is a resolved
 *  constant per particle, carried unchanged for the
 *  whole run. */
export function liquidPaperReferenceAssignment3D(
  field: LiquidPaperReferenceField3D,
  initialPositions: Float64Array,
  particleCount: number,
): Float64Array {
  const gamma = new Float64Array(particleCount);
  for (let i = 0; i < particleCount; i += 1) {
    const kx = Math.round((initialPositions[3 * i] - field.originX) / field.spacing);
    const ky = Math.round((initialPositions[3 * i + 1] - field.originY) / field.spacing);
    const kz = Math.round((initialPositions[3 * i + 2] - field.originZ) / field.spacing);
    gamma[i] = field.gamma[(kz * field.ny + ky) * field.nx + kx];
  }
  return gamma;
}

/** A 3D scene as a frame-API starting point: flat
 *  positions, zero velocities, mass = spacing³
 *  (ρ0,nominal = 1) and the rest density calibrated from
 *  the scene itself (the median rule). */
export interface LiquidSceneFrame3D {
  scene: LiquidScene3DDefinition;
  positions: Float64Array;
  velocities: Float64Array;
  particleCount: number;
  mass: number;
  restDensity: number;
  /** The scene's resolved per-particle reference
   *  assignment γ_i = γ(k_i), built once at frame
   *  creation from the initial placement (null for
   *  scenes without a lattice fill). A resolved
   *  constant: never recomputed or updated at run
   *  time, and carried unchanged by frame copies. */
  referenceGamma: Float64Array | null;
}

export function liquidSceneFrame3D(scene: LiquidScene3DDefinition): LiquidSceneFrame3D {
  const mass = scene.spacing ** 3;
  const restDensity = liquidPaperCalibrateRestDensity3D(scene.positions, scene.particleCount, mass, scene.supportRadius);
  const referenceField = liquidPaperBuildReferenceField3D(scene, mass, restDensity);
  return {
    scene,
    positions: Float64Array.from(scene.positions),
    velocities: new Float64Array(scene.particleCount * 3),
    particleCount: scene.particleCount,
    mass,
    restDensity,
    referenceGamma: referenceField === null
      ? null
      : liquidPaperReferenceAssignment3D(referenceField, scene.positions, scene.particleCount),
  };
}

// ── Frame-level API (pure) ──────────────────────────────────

/** Metrics of one frame's END state, the K1 measurement
 *  convention carried to 3D (pairs rebuilt on the new
 *  positions): relative density error, |D̂| (the
 *  normalised density rate), the stability judgement of
 *  the 2D twin (finite, no speed above EXPLODE_SPEED, no
 *  escaped particles) and, separately, the count of
 *  particles saturated at the speed clamp
 *  (|v| ≥ 0.999 · the resolved clamp — LIQUID_MAX_SPEED
 *  at λ=1) — saturation is reported, not folded into
 *  `stable`, so a run can be stable yet visibly clamped. */
export interface LiquidFrameMetrics3D {
  densityErrMean: number;
  densityErrMax: number;
  divergenceMean: number;
  divergenceMax: number;
  maxSpeed: number;
  escapedParticles: number;
  saturatedParticles: number;
  stable: boolean;
}

/** Frame metrics. The two thresholds are the resolved
 *  effective values (GS-17, form A): clampSpeed is the
 *  saturation diagnostic's reference (0.999 × the value the
 *  stage-end clamp actually applies) and explodeSpeed is
 *  the stable judgement's limit. Both default to the λ=1
 *  constants, so existing callers and tests keep the
 *  pre-GS-17 behaviour unchanged. */
export function liquidMeasureFrame3D(
  frame: LiquidSceneFrame3D,
  clampSpeed: number = LIQUID_MAX_SPEED,
  explodeSpeed: number = LIQUID_EXPLODE_SPEED,
): LiquidFrameMetrics3D {
  const { positions, velocities, particleCount, mass, restDensity } = frame;
  const { supportRadius, box } = frame.scene;
  let finite = true;
  let maxSpeed = 0;
  let escapedParticles = 0;
  let saturatedParticles = 0;
  for (let i = 0; i < particleCount; i += 1) {
    const x = positions[3 * i];
    const y = positions[3 * i + 1];
    const z = positions[3 * i + 2];
    const vx = velocities[3 * i];
    const vy = velocities[3 * i + 1];
    const vz = velocities[3 * i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)
      || !Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) finite = false;
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (speed > maxSpeed) maxSpeed = speed;
    if (speed >= 0.999 * clampSpeed) saturatedParticles += 1;
    if (x < -supportRadius || x > box.width + supportRadius
      || y < -supportRadius || y > box.height + supportRadius
      || z < -supportRadius || z > box.depth + supportRadius) escapedParticles += 1;
  }
  const pairs = liquidPaperBuildPairs3D(positions, particleCount, supportRadius);
  const { gradX, gradY, gradZ } = liquidPaperPairGradients(pairs, supportRadius);
  const rho = liquidPaperComputeDensity3D(pairs, particleCount, mass, supportRadius, frame.referenceGamma);
  const volumes = new Float64Array(particleCount);
  for (let i = 0; i < particleCount; i += 1) volumes[i] = mass / rho[i];
  const rate = liquidPaperDensityRate(pairs, gradX, gradY, gradZ, velocities, volumes, particleCount);
  let errSum = 0;
  let errMax = 0;
  let divSum = 0;
  let divMax = 0;
  for (let i = 0; i < particleCount; i += 1) {
    const err = Math.abs(rho[i] - restDensity) / restDensity;
    const d = Math.abs(rate[i]);
    errSum += err;
    if (err > errMax) errMax = err;
    divSum += d;
    if (d > divMax) divMax = d;
  }
  return {
    densityErrMean: errSum / particleCount,
    densityErrMax: errMax,
    divergenceMean: divSum / particleCount,
    divergenceMax: divMax,
    maxSpeed,
    escapedParticles,
    saturatedParticles,
    stable: finite && maxSpeed <= explodeSpeed && escapedParticles === 0,
  };
}

export interface LiquidFrameResult3D {
  /** New positions / velocities / pressure state (fresh
   *  arrays; the inputs are not mutated). */
  positions: Float64Array;
  velocities: Float64Array;
  pressureState: LiquidPaperPressureState;
  /** Substeps the frame was split into (planLiquidSubsteps). */
  substeps: number;
  /** True when the substep cap bit (design §4.4). */
  capped: boolean;
  /** End-of-frame metrics. */
  metrics: LiquidFrameMetrics3D;
}

/**
 * Advance one frame with the paper-form DFSPH solver: the
 * frame dt is split by planLiquidSubsteps (the same L0
 * derivation the K1 twin uses) and each substep runs the
 * resolved density/divergence iteration counts. Pure: the
 * frame's arrays and the pressure state are copied, never
 * mutated; thread the result's fields into the next call.
 */
export function liquidPaperDfsphStepFrame(
  frame: LiquidSceneFrame3D,
  pressureState: LiquidPaperPressureState,
  frameDt: number,
  liquid: ResolvedLiquid,
): LiquidFrameResult3D {
  const pos = Float64Array.from(frame.positions);
  const vel = Float64Array.from(frame.velocities);
  const state: LiquidPaperPressureState = {
    density: Float64Array.from(pressureState.density),
    divergence: Float64Array.from(pressureState.divergence),
    frame: pressureState.frame,
  };
  const plan = planLiquidSubsteps(frameDt, liquid);
  if (plan.subDt > 0) {
    const omega = liquidPaperOmegaForFrame(liquid, state.frame + 1);
    for (let s = 0; s < plan.count; s += 1) {
      liquidPaperDfsphSubstep3D(
        pos, vel, plan.subDt,
        liquid.densityIterations, liquid.divergenceIterations,
        frame.mass, frame.restDensity, frame.particleCount,
        frame.scene.spacing, frame.scene.supportRadius, frame.scene.box,
        state, liquid.maxSpeed, omega, frame.referenceGamma,
      );
    }
    state.frame += 1;
  }
  const nextFrame: LiquidSceneFrame3D = { ...frame, positions: pos, velocities: vel };
  return {
    positions: pos,
    velocities: vel,
    pressureState: state,
    substeps: plan.count,
    capped: plan.capped,
    metrics: liquidMeasureFrame3D(nextFrame, liquid.maxSpeed, liquid.explodeSpeed),
  };
}

// ── η-reach measurement (L2 re-registration, PREREG V2 §2) ──
//
// The re-registered characteristic yardstick for the paper
// form (GATE_STAGE6_L2_PREREG_V2 §2): instead of the
// density error at FIXED iteration counts 2/4/8 — a
// yardstick built for the broken K1 form, whose monotone
// decrease the production form provably does not have —
// each pressure stage is measured by how many Jacobi
// iterations it needs until its residual (the mean
// predicted relative density error) falls to a target η,
// the papers' own reporting form ([BK17]; T3
// eta-iterations: at η = 0.1% the reference reports mean
// 4.5 density / 2.8 divergence iterations).
//
// The measurement mode below is a VARIANT of the stage /
// substep / frame functions above: the iteration math is
// term-for-term the production stage's (same warm start,
// same unclamped-residual update, same single Δv
// application), with two additions that do not touch the
// state — after every update the stage residual is
// evaluated from the same operator application the next
// update would use, and the stage stops early once the
// residual reaches etaStop. With etaStop < 0 (early stop
// disabled) and cap = N the variant reproduces the fixed-N
// stage exactly (pinned by stage6-liquid-l2eta.test.mjs).
//
// Residual definition (per stage, per substep): with q_k
// the p/ρ² field after k updates, r_k is the stage's
// remaining COMPRESSION-side predicted density error,
// aggregated exactly as the reference implementation
// aggregates its stopping error (SPlisHSPlasH
// TimeStepDFSPH.cpp, pressureSolveIteration /
// divergenceSolveIteration):
//   residuum_i = min(source_i − (A q_k)_i · dtScale, 0)
//   avg err    = −mean_i(residuum_i)
//              = mean_i max(−(source_i − (A q_k)_i·dtScale), 0),
// checked against eta = maxError · 0.01 · ρ0 (their
// maxError is in percent). The min(·, 0) keeps only the
// compression side: the expansion side is the free
// surface's summation-density deficiency, which the
// non-negative pressure cannot correct and which the
// papers' η therefore does not count (a two-sided mean
// |residuum| has a floor of ~0.05 in these scenes from
// the surface particles alone and attains no η at any
// iteration count — measured, see STAGE6_L2_ETA_RECORD).
// The mean is over ALL particles; the divergence
// stage's suppressed particles (particle-deficiency
// guard) contribute 0, as in the reference. For the
// density stage the residuum is already a relative
// density error (the source is 1 − ρ*/ρ0); the
// divergence stage's source is a RATE (1/T) and the
// reference checks it against eta/dt, so here its
// residual is multiplied by the substep dt — the
// relative density change the remaining divergence
// would produce over the substep, the same "predicted
// density error" reading PREREG V2 §2.1 prescribes.
// (One convention difference: the reference evaluates
// the residuum with the pre-update field inside each
// pass; here r_k is the post-update field's residual.
// The reach counts the updates actually applied.)
// The reach of an η level is the first k with r_k ≤ η
// (k = 0 means the warm-started field already satisfied
// η at stage entry); −1 when no k ≤ cap reaches it
// (張り付き / stuck).

/** Iteration cap of the η measurement (PREREG V2 §2.1:
 *  a substep that reaches the cap without attaining η is
 *  counted as stuck). */
export const LIQUID_PAPER_ETA_ITERATION_CAP = 50;
/** The two registered η levels: 1% (the product key
 *  gpgpuLiquidErrorTolerance's default) and 0.1% (the
 *  papers' / T3 reporting level). */
export const LIQUID_PAPER_ETA_LEVELS: ReadonlyArray<number> = [0.01, 0.001];

interface LiquidPaperStageEtaOutcome {
  /** The stage's final p/ρ² (warm-start seed, as in the
   *  production stage). */
  pressureRho2: Float64Array;
  /** Jacobi updates actually applied. */
  iterations: number;
  /** Residual trace r_0 .. r_iterations. */
  residuals: Float64Array;
}

/** One Jacobi pressure stage in η-measurement form. The
 *  arithmetic mirrors liquidPaperPressureStage exactly;
 *  the only differences are the residual evaluation after
 *  each update and the early stop at etaStop (a negative
 *  etaStop never triggers, since residuals are ≥ 0). */
function liquidPaperPressureStageEta(
  pairs: LiquidPairs3D,
  gradX: Float64Array,
  gradY: Float64Array,
  gradZ: Float64Array,
  volumes: Float64Array,
  factor: Float64Array,
  velocities: Float64Array,
  particleCount: number,
  subDt: number,
  cap: number,
  etaStop: number,
  source: Float64Array,
  suppress: Uint8Array | null,
  dtPower: 1 | 2,
  warm: Float64Array,
  maxSpeed: number,
  omega: number,
): LiquidPaperStageEtaOutcome {
  const scaled = new Float64Array(particleCount);
  const dtScale = dtPower === 2 ? subDt * subDt : subDt;
  for (let i = 0; i < particleCount; i += 1) scaled[i] = factor[i] / dtScale;
  const pressureRho2 = new Float64Array(particleCount);
  for (let i = 0; i < particleCount; i += 1) {
    if (source[i] < 0 && !(suppress && suppress[i])) {
      pressureRho2[i] = warm[i] > 0 ? LIQUID_PAPER_RELAXATION * warm[i] : 0;
    }
  }
  // The divergence residual is a rate; × subDt turns it
  // into the predicted relative density change over the
  // substep (see the section header).
  const residualScale = dtPower === 1 ? subDt : 1;
  const residuals: number[] = [];
  let iterations = 0;
  for (;;) {
    const { accX, accY, accZ } = liquidPaperPressureAccel(pairs, gradX, gradY, gradZ, volumes, pressureRho2, particleCount);
    const applied = liquidPaperApplyOperator(pairs, gradX, gradY, gradZ, volumes, accX, accY, accZ, particleCount);
    // Reference error aggregation: only the compression
    // side counts (min(residuum, 0) in the reference);
    // suppressed particles contribute 0 and the mean is
    // over all particles (see the section header).
    let errSum = 0;
    for (let i = 0; i < particleCount; i += 1) {
      if (suppress && suppress[i]) continue;
      errSum += Math.max(-(source[i] - applied[i] * dtScale), 0);
    }
    const residual = particleCount > 0 ? (residualScale * errSum) / particleCount : 0;
    residuals.push(residual);
    if (residual <= etaStop || iterations >= cap) break;
    for (let i = 0; i < particleCount; i += 1) {
      if (suppress && suppress[i]) continue;
      const residuum = source[i] - applied[i] * dtScale;
      pressureRho2[i] = Math.max(pressureRho2[i] - omega * residuum * scaled[i], 0);
    }
    iterations += 1;
  }
  const { accX, accY, accZ } = liquidPaperPressureAccel(pairs, gradX, gradY, gradZ, volumes, pressureRho2, particleCount);
  for (let i = 0; i < particleCount; i += 1) {
    velocities[3 * i] += subDt * accX[i];
    velocities[3 * i + 1] += subDt * accY[i];
    velocities[3 * i + 2] += subDt * accZ[i];
  }
  liquidPaperClampSpeed3D(velocities, particleCount, maxSpeed);
  return { pressureRho2, iterations, residuals: Float64Array.from(residuals) };
}

/** First trace index whose residual is ≤ eta, or −1
 *  (stuck at the cap). */
function liquidPaperEtaReach(residuals: Float64Array, eta: number): number {
  for (let k = 0; k < residuals.length; k += 1) {
    if (residuals[k] <= eta) return k;
  }
  return -1;
}

/** η bookkeeping for one substep: the residual traces of
 *  both stages, the iterations actually performed, and
 *  the reach of each registered η level (−1 = stuck). */
export interface LiquidPaperEtaSubstepRecord {
  divergenceIterations: number;
  densityIterations: number;
  divergenceResiduals: Float64Array;
  densityResiduals: Float64Array;
  divergenceReach: Float64Array;
  densityReach: Float64Array;
}

/** One paper-form DFSPH substep in η-measurement form:
 *  the same stage order and shared neighbourhood as
 *  liquidPaperDfsphSubstep3D, with both stages run in the
 *  η variant (early stop at etaStop, cap per stage). */
function liquidPaperDfsphSubstep3DEta(
  positions: Float64Array,
  velocities: Float64Array,
  subDt: number,
  cap: number,
  etaStop: number,
  etaLevels: ReadonlyArray<number>,
  mass: number,
  restDensity: number,
  particleCount: number,
  spacing: number,
  supportRadius: number,
  box: { width: number; height: number; depth: number },
  pressureState: LiquidPaperPressureState,
  maxSpeed: number,
  omega: number,
  referenceGamma: Float64Array | null,
): LiquidPaperEtaSubstepRecord {
  const pairs = liquidPaperBuildPairs3D(positions, particleCount, supportRadius);
  const { gradX, gradY, gradZ } = liquidPaperPairGradients(pairs, supportRadius);
  const rho = liquidPaperComputeDensity3D(pairs, particleCount, mass, supportRadius, referenceGamma);
  const volumes = new Float64Array(particleCount);
  for (let i = 0; i < particleCount; i += 1) volumes[i] = mass / rho[i];
  const { factor, neighborCount } = liquidPaperFactor(
    pairs, gradX, gradY, gradZ, volumes, particleCount,
    liquidPaperFactorEpsilon(restDensity, supportRadius),
  );

  let divergence: LiquidPaperStageEtaOutcome;
  {
    const rate = liquidPaperDensityRate(pairs, gradX, gradY, gradZ, velocities, volumes, particleCount);
    const source = new Float64Array(particleCount);
    const suppress = new Uint8Array(particleCount);
    for (let i = 0; i < particleCount; i += 1) {
      if (neighborCount[i] < LIQUID_PAPER_MIN_DIVERGENCE_NEIGHBORS) {
        suppress[i] = 1;
      } else {
        source[i] = -Math.max(rate[i], 0);
      }
    }
    divergence = liquidPaperPressureStageEta(
      pairs, gradX, gradY, gradZ, volumes, factor, velocities, particleCount,
      subDt, cap, etaStop, source, suppress, 1, pressureState.divergence,
      maxSpeed, omega,
    );
    pressureState.divergence = divergence.pressureRho2;
  }

  for (let i = 0; i < particleCount; i += 1) velocities[3 * i + 1] += LIQUID_GRAVITY * subDt;

  let density: LiquidPaperStageEtaOutcome;
  {
    const rate = liquidPaperDensityRate(pairs, gradX, gradY, gradZ, velocities, volumes, particleCount);
    const source = new Float64Array(particleCount);
    for (let i = 0; i < particleCount; i += 1) {
      source[i] = 1 - (rho[i] / restDensity + subDt * rate[i]);
    }
    density = liquidPaperPressureStageEta(
      pairs, gradX, gradY, gradZ, volumes, factor, velocities, particleCount,
      subDt, cap, etaStop, source, null, 2, pressureState.density,
      maxSpeed, omega,
    );
    pressureState.density = density.pressureRho2;
  }

  for (let i = 0; i < particleCount; i += 1) {
    positions[3 * i] += subDt * velocities[3 * i];
    positions[3 * i + 1] += subDt * velocities[3 * i + 1];
    positions[3 * i + 2] += subDt * velocities[3 * i + 2];
  }
  liquidPaperApplyBoundary3D(positions, velocities, particleCount, spacing, box);

  const reachOf = (residuals: Float64Array): Float64Array => {
    const out = new Float64Array(etaLevels.length);
    for (let l = 0; l < etaLevels.length; l += 1) out[l] = liquidPaperEtaReach(residuals, etaLevels[l]);
    return out;
  };
  return {
    divergenceIterations: divergence.iterations,
    densityIterations: density.iterations,
    divergenceResiduals: divergence.residuals,
    densityResiduals: density.residuals,
    divergenceReach: reachOf(divergence.residuals),
    densityReach: reachOf(density.residuals),
  };
}

export interface LiquidPaperEtaOptions {
  /** Per-stage iteration cap (default
   *  LIQUID_PAPER_ETA_ITERATION_CAP = 50). */
  cap?: number;
  /** η levels to score (default LIQUID_PAPER_ETA_LEVELS
   *  = [0.01, 0.001]). */
  etaLevels?: ReadonlyArray<number>;
  /** Residual at which a stage stops early (default the
   *  smallest η level). A negative value disables the
   *  early stop: every stage runs the full cap, which at
   *  cap = N reproduces the fixed-N solver exactly. */
  etaStop?: number;
}

export interface LiquidPaperEtaFrameResult {
  positions: Float64Array;
  velocities: Float64Array;
  pressureState: LiquidPaperPressureState;
  substeps: number;
  capped: boolean;
  metrics: LiquidFrameMetrics3D;
  /** One η record per substep, in substep order. */
  etaRecords: LiquidPaperEtaSubstepRecord[];
}

/**
 * Advance one frame in η-measurement form: the frame dt
 * is split by planLiquidSubsteps (the resolved liquid's
 * substep plan, as in the fixed form — its iteration
 * counts are NOT used; the stages run under the η
 * options). Pure, like liquidPaperDfsphStepFrame.
 */
export function liquidPaperDfsphStepFrameEta(
  frame: LiquidSceneFrame3D,
  pressureState: LiquidPaperPressureState,
  frameDt: number,
  liquid: ResolvedLiquid,
  options: LiquidPaperEtaOptions = {},
): LiquidPaperEtaFrameResult {
  const cap = options.cap ?? LIQUID_PAPER_ETA_ITERATION_CAP;
  const etaLevels = options.etaLevels ?? LIQUID_PAPER_ETA_LEVELS;
  const etaStop = options.etaStop ?? Math.min(...etaLevels);
  const pos = Float64Array.from(frame.positions);
  const vel = Float64Array.from(frame.velocities);
  const state: LiquidPaperPressureState = {
    density: Float64Array.from(pressureState.density),
    divergence: Float64Array.from(pressureState.divergence),
    frame: pressureState.frame,
  };
  const plan = planLiquidSubsteps(frameDt, liquid);
  const etaRecords: LiquidPaperEtaSubstepRecord[] = [];
  if (plan.subDt > 0) {
    const omega = liquidPaperOmegaForFrame(liquid, state.frame + 1);
    for (let s = 0; s < plan.count; s += 1) {
      etaRecords.push(liquidPaperDfsphSubstep3DEta(
        pos, vel, plan.subDt, cap, etaStop, etaLevels,
        frame.mass, frame.restDensity, frame.particleCount,
        frame.scene.spacing, frame.scene.supportRadius, frame.scene.box,
        state, liquid.maxSpeed, omega, frame.referenceGamma,
      ));
    }
    state.frame += 1;
  }
  const nextFrame: LiquidSceneFrame3D = { ...frame, positions: pos, velocities: vel };
  return {
    positions: pos,
    velocities: vel,
    pressureState: state,
    substeps: plan.count,
    capped: plan.capped,
    metrics: liquidMeasureFrame3D(nextFrame, liquid.maxSpeed, liquid.explodeSpeed),
    etaRecords,
  };
}

/** Run-level η summary over a set of substep records:
 *  per η level, the mean reach with stuck substeps
 *  counted at the cap (the "iterations the solver would
 *  burn" reading), the mean over reached substeps only,
 *  and the stuck rate; plus the mean iterations actually
 *  performed under the run's etaStop. */
export interface LiquidPaperEtaSummary {
  substeps: number;
  etaLevels: ReadonlyArray<number>;
  densityMeanReach: Float64Array;
  densityMeanReachReachedOnly: Float64Array;
  densityStuckRate: Float64Array;
  divergenceMeanReach: Float64Array;
  divergenceMeanReachReachedOnly: Float64Array;
  divergenceStuckRate: Float64Array;
  densityMeanIterations: number;
  divergenceMeanIterations: number;
}

export function liquidPaperSummarizeEta(
  records: ReadonlyArray<LiquidPaperEtaSubstepRecord>,
  etaLevels: ReadonlyArray<number>,
  cap: number,
): LiquidPaperEtaSummary {
  const levels = etaLevels.length;
  const summarise = (pick: (r: LiquidPaperEtaSubstepRecord) => Float64Array) => {
    const meanReach = new Float64Array(levels);
    const meanReached = new Float64Array(levels);
    const stuckRate = new Float64Array(levels);
    for (let l = 0; l < levels; l += 1) {
      let sumAll = 0;
      let sumReached = 0;
      let reached = 0;
      for (const r of records) {
        const v = pick(r)[l];
        if (v < 0) {
          sumAll += cap;
        } else {
          sumAll += v;
          sumReached += v;
          reached += 1;
        }
      }
      const n = records.length;
      meanReach[l] = n > 0 ? sumAll / n : 0;
      meanReached[l] = reached > 0 ? sumReached / reached : Number.NaN;
      stuckRate[l] = n > 0 ? (n - reached) / n : 0;
    }
    return { meanReach, meanReached, stuckRate };
  };
  const density = summarise((r) => r.densityReach);
  const divergence = summarise((r) => r.divergenceReach);
  let dIt = 0;
  let vIt = 0;
  for (const r of records) {
    dIt += r.densityIterations;
    vIt += r.divergenceIterations;
  }
  const n = records.length;
  return {
    substeps: n,
    etaLevels,
    densityMeanReach: density.meanReach,
    densityMeanReachReachedOnly: density.meanReached,
    densityStuckRate: density.stuckRate,
    divergenceMeanReach: divergence.meanReach,
    divergenceMeanReachReachedOnly: divergence.meanReached,
    divergenceStuckRate: divergence.stuckRate,
    densityMeanIterations: n > 0 ? dIt / n : 0,
    divergenceMeanIterations: n > 0 ? vIt / n : 0,
  };
}
