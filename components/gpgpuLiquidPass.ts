import * as THREE from 'three';
import {
  registerGpuState,
  renderTargetBytes,
  unregisterGpuState,
} from '../lib/gpuStateAccounting';
import {
  LIQUID_MAX_SPEED,
  LIQUID_PAPER_MIN_DIVERGENCE_NEIGHBORS,
  LIQUID_PAPER_RELAXATION,
  LIQUID_SPACING_PER_SUPPORT,
  LiquidAdaptiveSubstepController,
  LiquidCflSubstepController,
  liquidPaperFactorEpsilon,
} from '../lib/gpgpuLiquid';
import { noteCheckpointLiquidSubsteps } from '../lib/gpgpuCheckpointBridge';

/**
 * Liquid solver state pass (Limit plan stage 6, L0-4 / L1-2 /
 * L2 paper-form port).
 *
 * The DFSPH solver's state home, built as the Orient pass's
 * structural twin (dedicated render targets, built only while
 * the solver is enabled, never an input sampler of the
 * velocity fragment — STAGE6_L0_DESIGN_DRAFT §2.2). Two
 * pairs (four targets) is the L0 ceiling for new liquid
 * render targets; the L2 port stays inside it (packing
 * review, STAGE6_L2_PACKING_REVIEW candidate (a)).
 *
 * L2 replaces the L1-2 K1-form pass group with the paper
 * form of Bender & Koschier ([BK15] SCA 2015 / [BK17] TVCG
 * 2017, Algorithms 2/3 — the production SPlisHSPlasH form):
 * accumulated Jacobi pressure iterations with warm start,
 * the factor of [BK17] eq. (11) in its vol² form with
 * per-particle volumes V_j = m / ρ_j, stage order
 * divergence → density, and a single Δv = Δt · a(q_final)
 * application per stage. The formula set mirrors the CPU
 * twin's paper-form section in lib/gpgpuLiquid.ts
 * (liquidPaper*) term for term. Two documented departures,
 * both inherited from the L1-2 design, not from drift:
 *   - gravity is NOT applied here: the frame's velocity
 *     pass already applied the external forces to the
 *     velocity this group reads (operator splitting). The
 *     twin applies gravity inside its substep only because
 *     the K1 harness has no separate force pass.
 *   - the twin's wall clamp has no counterpart here: the
 *     box it clamps to is the twin scene's, and the product
 *     pool's boundary belongs to the position pass (the
 *     integration connection is L3's).
 *
 * State packing (v2 — the signature in sceneGpgpuSystem is
 * `liquid-state-v2|…`):
 *
 *   liquidStateA (ping-pong pair, Float RGBA / Nearest)
 *     .xyz  working position x*
 *     .w    density ρ at x* (written by the density pass at
 *           every substep head; the advance pass copies it
 *           through)
 *   liquidStateB (ping-pong pair, Float RGBA / Nearest)
 *     .x    factor (α/ρ of [BK17] eq. (11), UNSCALED — the
 *           1/Δt^power scaling happens in the update pass)
 *     .y    q_den — the density stage's p/ρ², PARKED here
 *           between stages / substeps / frames (warm start)
 *     .z    q_div — the divergence stage's p/ρ², parked
 *     .w    current density ρ — the density read port for
 *           diagnostics and the stage-6 downstream consumers
 *           (surface tension / foam / skinning). This is NOT
 *           the attribute `den` supply in lib/gpgpuDensity.ts.
 *
 * Warm start and the run() contract: the two q fields are
 * the solver's only frame-crossing state. run() therefore
 * seeds stateB ONLY on the first call after construction
 * (or a signature rebuild); later calls re-seed stateA's
 * working positions from the frame positions and leave
 * stateB untouched, so the q parking survives across
 * frames. The scene and the runner both call run() once
 * per frame (the L1-2 double execution): under this
 * contract the second call re-seeds stateA from the same
 * frame positions — identical input, identical result —
 * and preserves stateB, so the double call is idempotent
 * and harmless by construction.
 *
 * Per substep the runner drives:
 *   evaluateDensity()  → density pass: stateA write becomes
 *                        (x*, ρ) at the substep's starting
 *                        positions; factor pass: stateB
 *                        write becomes (factor, q_den
 *                        parked copy-through, q_div parked
 *                        copy-through, ρ)
 *   solveStage(1, …)   → divergence stage (source pass,
 *                        Jacobi iterations at the key's cap,
 *                        stage-end accel + Δv into the
 *                        caller's spare target — the runner
 *                        blits it back over velOut — and a
 *                        closing commit that parks the
 *                        stage's final q into stateB)
 *   solveStage(0, …)   → density stage, same shape, on the
 *                        velocities the divergence stage
 *                        left behind, with its own closing
 *                        commit
 *   advancePositions() → stateA write: x* += v · subDt
 *                        (the solver's working position for
 *                        the next substep; posOut is never
 *                        written by this group)
 *
 * Stage iteration bookkeeping (packing review §3 (a)): a
 * stage's three roles — current q (with its source riding
 * in .y and the divergence suppress flag in .w), pressure
 * acceleration a, operator value Aq — rotate over three
 * scratch targets: the stateA write side, the stateB write
 * side and the caller's spare target (prevPosRT, on loan;
 * the liquid block is the runner's last consumer of it).
 * The rotation plan is a pure function of the iteration
 * cap (planLiquidStageRotation): the initial role offset
 * is chosen so the final q always lands in pool index 0
 * (the stateA write side), the stage-end acceleration in
 * pool index 1 (the stateB write side — never the spare,
 * which is the Δv landing target), and the corrected
 * velocity in pool index 2 (the spare). Determinism: the
 * plan depends on the cap and nothing else.
 *
 * η (the error tolerance key) is NOT evaluated in this
 * production pass list (packing review §5): the iteration
 * keys act as fixed caps issued by the CPU loop, exactly
 * as registered in GATE_STAGE6_L2_PREREG_V2 §2.1. The gate
 * reconstructs η reach from diagnostic readbacks of the
 * stage textures this class exposes (stageFinalQTextures /
 * stageLastAqTextures: the final q texture carries the
 * stage's source in .y, the last Aq texture its operator
 * value in .x).
 *
 * Respawn discipline (design §2.2): a particle whose age
 * (position texture .w) is below frameDt × 1.5 while the
 * age system is on has just wrapped — the density pass
 * pins it to its current position at rest density, the
 * factor pass returns factor 0 with both q channels reset
 * to 0 (the twin's zero initial pressure state) and
 * advancePositions pins its working position instead of
 * integrating it.
 *
 * Initialisation law (the CPU twin's paper-form initial
 * pressure state is zero, liquidPaperInitialPressureState):
 *   A = (current position, rest density)
 *   B = (0, 0, 0, rest density)
 * The rest density is gpgpuSphRestDensity — the liquid
 * solver deliberately has no radius / rest-density key of
 * its own (design §5.1). Its h is gpgpuSphRadius, and the
 * mass follows the paper twin's 3D lattice ratio
 * (spacing = 0.4 · h, mass = spacing³).
 *
 * Neighbour search is the Grains cell sort's (§3.3): the
 * pass's own shaders receive the sort supply (sorted entry
 * texture + grid) as their own uniforms and walk the 27
 * cells exactly like the velocity fragment's CELL_OPEN —
 * entries are (uv.x, uv.y, cellKey, 1) sorted DESCENDING by
 * key, each cell located by binary search. The velocity
 * fragment's sampler budget is untouched (this group has
 * its own: at most 4 samplers per shader).
 *
 * Lifecycle mirrors GpgpuOrientPass: the scene builds the
 * pass only while liquidSolverActive(config) holds on the
 * WebGL route, rebuilds it when the signature changes, and
 * disposes it otherwise. The returned texture is stable
 * between runs.
 */
const LIQUID_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const LIQUID_INIT_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uPosTex;
uniform bool uHasPos;
uniform float uRestDensity;
// 0 = liquidStateA (working position / density)
// 1 = liquidStateB (factor / q_den / q_div / density)
uniform int uInitKind;

void main() {
  vec3 pos = uHasPos ? texture2D(uPosTex, vUv).xyz : vec3(0.0);
  if (uInitKind == 0) {
    gl_FragColor = vec4(pos, uRestDensity);
    return;
  }
  gl_FragColor = vec4(0.0, 0.0, 0.0, uRestDensity);
}
`;

// Cell-sort supply, duplicated from the velocity preamble's
// GRAINS_CELL helpers (the same duplication
// GRAINS_CELL_KEY_FRAG already makes): the sort texture
// holds the pool sorted DESCENDING by cell key, entries
// (uv.x, uv.y, key, 1); the grid is resolved CPU-side
// (grainsCellGrid in lib/gpgpuGrains.ts, cell size >= h for
// the liquid supply so the 27-cell window covers the
// support sphere completely).
const LIQUID_CELL_GLSL = /* glsl */ `
uniform sampler2D uSortTex;
uniform float uTexSizeF;
uniform float uCellOrigin;
uniform float uCellSize;
uniform vec3 uCellDims;
float liquidCellKeyAt(float idx) {
  vec2 uv = (vec2(mod(idx, uTexSizeF), floor(idx / uTexSizeF)) + 0.5) / uTexSizeF;
  return texture2D(uSortTex, uv).z;
}
// First index whose key is <= K in the descending order, or
// the pool size when every key is greater.
float liquidCellLowerBound(float K) {
  float total = uTexSizeF * uTexSizeF;
  float lo = 0.0;
  float hi = total;
  for (int s = 0; s < 24; s++) {
    if (lo >= hi) break;
    float mid = floor((lo + hi) * 0.5);
    if (liquidCellKeyAt(mid) > K) lo = mid + 1.0;
    else hi = mid;
  }
  return lo;
}
vec3 liquidCellOf(vec3 p) {
  return clamp(floor((p - uCellOrigin) / uCellSize), vec3(0.0), uCellDims - vec3(1.0));
}
float liquidCellKeyOf(vec3 cell) {
  return (cell.x * uCellDims.y + cell.y) * uCellDims.z + cell.z;
}
`;

// DFSPH kernels, paper form (twin: liquidPaperKernelW /
// liquidPaperPairGradients in lib/gpgpuLiquid.ts).
// Coefficients are resolved CPU-side from h: Poly6
// 315 / (64π h⁹), Spiky −45 / (π h⁶). Volumes are
// per-particle, V_j = m / ρ_j with ρ_j read from the
// stateA density channel — the [BK17] eq. (11) volume, not
// a constant. (A ρ_j of exactly 0 cannot occur — the
// density pass's self term m·W(0) bounds ρ below — the
// ternary only keeps the division total.)
const LIQUID_KERNEL_GLSL = /* glsl */ `
uniform float uRadius;
uniform float uMass;
uniform float uRestDensity;
uniform float uPoly6Coef;
uniform float uSpikyCoef;
uniform float uKernelWZero;
float liquidKernelW(float d) {
  float t = uRadius * uRadius - d * d;
  return uPoly6Coef * t * t * t;
}
vec3 liquidKernelGrad(vec3 r, float d) {
  float hd = uRadius - d;
  return r * (uSpikyCoef * hd * hd / d);
}
float liquidVolume(float rhoJ) {
  return rhoJ > 0.0 ? uMass / rhoJ : 0.0;
}
`;

// The 27-cell candidate walk's opening, mirroring the
// velocity fragment's VEL_FRAG_SPH_GRAINS_CELL_OPEN: the
// candidate SET is the brute-force set inside h (the
// per-candidate test below is the twin's pair condition,
// d < h and d > 0); only the accumulation order differs
// (cell order, the design §3.3 fixed order). The walk body
// and close are per-shader. The including shader declares
// `vec3 pos` (the centre particle's working position)
// before this block. Stage 6 L3: the velocity fragment's
// 1.5-texel neighbourhood exclusion (a candidate whose
// texel lies within 1.5 texels of the centre's is skipped
// unconditionally) is NOT carried here — the formula
// audit (§3-1) found it in every liquid walk and nowhere
// in the twin, whose pair condition (j ≠ i, here the
// d > 0 half of the test) is the only exclusion. The
// other solvers' walks keep their own convention (the
// pile / position walks are separate texts, untouched).
const LIQUID_WALK_OPEN_GLSL = /* glsl */ `
  vec3 myCell = liquidCellOf(pos);
  for (int gz = -1; gz <= 1; gz++)
  for (int gy = -1; gy <= 1; gy++)
  for (int gx = -1; gx <= 1; gx++) {
    vec3 cell = myCell + vec3(float(gx), float(gy), float(gz));
    if (cell.x < 0.0 || cell.y < 0.0 || cell.z < 0.0
      || cell.x >= uCellDims.x || cell.y >= uCellDims.y || cell.z >= uCellDims.z) continue;
    float cellKey = liquidCellKeyOf(cell);
    float start = liquidCellLowerBound(cellKey);
    float total = uTexSizeF * uTexSizeF;
    for (float k = start; k < total; k += 1.0) {
      vec4 entry = texture2D(uSortTex, (vec2(mod(k, uTexSizeF), floor(k / uTexSizeF)) + 0.5) / uTexSizeF);
      if (entry.z < cellKey) break;
      vec2 sUv = entry.xy;
      vec3 oPos = texture2D(uStateATex, sUv).xyz;
      vec3 r = pos - oPos;
      float d = length(r);
      if (d < uRadius && d > 0.0) {
`;

// Density pass (twin: liquidPaperComputeDensity3D):
// ρ_i = m · (W(0) + Σ_j W_ij) at the substep's starting
// positions, written into the stateA write side as
// (position copy-through, ρ) so every later walk of this
// substep reads per-particle volumes V_j = m / ρ_j from
// stateA's .w. A just-respawned particle is pinned to its
// current position at rest density (design §2.2).
export const LIQUID_DENSITY_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStateATex;
uniform sampler2D uFramePosTex;
uniform bool uAgeEnabled;
uniform float uFrameDt;
${LIQUID_CELL_GLSL}
${LIQUID_KERNEL_GLSL}
void main() {
  vec4 framePos = texture2D(uFramePosTex, vUv);
  if (uAgeEnabled && framePos.w < uFrameDt * 1.5) {
    gl_FragColor = vec4(framePos.xyz, uRestDensity);
    return;
  }
  vec3 pos = texture2D(uStateATex, vUv).xyz;
  float wSum = 0.0;
${LIQUID_WALK_OPEN_GLSL}
        wSum += liquidKernelW(d);
      }
    }
  }
  float rho = uMass * (uKernelWZero + wSum);
  gl_FragColor = vec4(pos, rho);
}
`;

// Factor pass (twin: liquidPaperFactor): the [BK17]
// eq. (11) denominator in its vol² form,
//   denom = Σ_j ‖V_j ∇W_ij‖² + ‖Σ_j V_j ∇W_ij‖²,
// guarded by the RELATIVE threshold
// uFactorEps = 1e-6 · (ρ0/h)² (liquidPaperFactorEpsilon —
// the twin's guard function itself): a denominator at or
// below it yields factor 0, exactly the twin's
// `denom > eps ? 1/denom : 0`. Writes stateB:
// (factor, q_den parked, q_div parked, ρ) — the parked q
// channels are copied through from the stateB read side,
// so the warm-start home survives the evaluation. A
// just-respawned particle returns to the initial state
// instead (factor 0, both q reset to 0, ρ = ρ0 — design
// §2.2 reset discipline).
export const LIQUID_EVAL_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStateATex;
uniform sampler2D uStateBTex;
uniform sampler2D uFramePosTex;
uniform bool uAgeEnabled;
uniform float uFrameDt;
uniform float uFactorEps;
${LIQUID_CELL_GLSL}
${LIQUID_KERNEL_GLSL}
void main() {
  if (uAgeEnabled && texture2D(uFramePosTex, vUv).w < uFrameDt * 1.5) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, uRestDensity);
    return;
  }
  vec4 parked = texture2D(uStateBTex, vUv);
  vec4 stateA = texture2D(uStateATex, vUv);
  vec3 pos = stateA.xyz;
  float term1 = 0.0;
  vec3 sumG = vec3(0.0);
${LIQUID_WALK_OPEN_GLSL}
        float volJ = liquidVolume(texture2D(uStateATex, sUv).w);
        vec3 vg = volJ * liquidKernelGrad(r, d);
        term1 += dot(vg, vg);
        sumG += vg;
      }
    }
  }
  float denom = term1 + dot(sumG, sumG);
  float factor = denom > uFactorEps ? 1.0 / denom : 0.0;
  gl_FragColor = vec4(factor, parked.y, parked.z, stateA.w);
}
`;

// Source pass (twin: the source assembly at the head of
// liquidPaperPressureStage's call sites in
// liquidPaperDfsphSubstep3D): computes the normalised
// density rate D̂ = Σ_j V_j (v_i − v_j) · ∇W_ij from the
// stage's incoming velocities and assembles the stage's
// fixed source plus its warm-started q:
//   mode 1 (divergence): source = −max(D̂, 0); particles
//     with fewer than uMinNeighbours neighbours are
//     suppressed (source 0, q pinned at 0, flag 1 — the
//     reference's particle-deficiency guard).
//   mode 0 (density): source = 1 − (ρ/ρ0 + subDt · D̂).
//   q0 = 0.5 · q_parked when source < 0 and not suppressed,
//     else 0 (the reference's warm start).
// Output (q0, source, 0, suppress flag) goes to the stage
// rotation's Q target; the update pass carries .y and .w
// through every iteration.
export const LIQUID_SOURCE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStateATex;
uniform sampler2D uStateBTex;
uniform sampler2D uVelTex;
uniform int uMode;
uniform float uSubDt;
uniform float uRelaxation;
uniform float uMinNeighbours;
${LIQUID_CELL_GLSL}
${LIQUID_KERNEL_GLSL}
void main() {
  vec4 stateA = texture2D(uStateATex, vUv);
  vec3 pos = stateA.xyz;
  vec3 vel = texture2D(uVelTex, vUv).xyz;
  float rate = 0.0;
  float neighbours = 0.0;
${LIQUID_WALK_OPEN_GLSL}
        float volJ = liquidVolume(texture2D(uStateATex, sUv).w);
        vec3 oVel = texture2D(uVelTex, sUv).xyz;
        rate += volJ * dot(vel - oVel, liquidKernelGrad(r, d));
        neighbours += 1.0;
      }
    }
  }
  vec4 stateB = texture2D(uStateBTex, vUv);
  float parked = uMode == 0 ? stateB.y : stateB.z;
  float source = 0.0;
  float suppressed = 0.0;
  if (uMode == 1) {
    if (neighbours < uMinNeighbours) {
      suppressed = 1.0;
    } else {
      source = -max(rate, 0.0);
    }
  } else {
    source = 1.0 - (stateA.w / uRestDensity + uSubDt * rate);
  }
  float q0 = (source < 0.0 && suppressed < 0.5) ? uRelaxation * parked : 0.0;
  gl_FragColor = vec4(q0, source, 0.0, suppressed);
}
`;

// Acceleration pass (twin: liquidPaperPressureAccel):
// a_i = −Σ_j V_j (q_i + q_j) ∇W_ij for the stage's current
// q (read from the rotation's Q texture). Output
// (a.xyz, 0) goes to the rotation's A target — and, once
// more after the last iteration, to the stage-end target.
export const LIQUID_ACCEL_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStateATex;
uniform sampler2D uStageTex;
${LIQUID_CELL_GLSL}
${LIQUID_KERNEL_GLSL}
void main() {
  vec3 pos = texture2D(uStateATex, vUv).xyz;
  float qI = texture2D(uStageTex, vUv).x;
  vec3 acc = vec3(0.0);
${LIQUID_WALK_OPEN_GLSL}
        float volJ = liquidVolume(texture2D(uStateATex, sUv).w);
        float qJ = texture2D(uStageTex, sUv).x;
        acc -= volJ * (qI + qJ) * liquidKernelGrad(r, d);
      }
    }
  }
  gl_FragColor = vec4(acc, 0.0);
}
`;

// Operator pass (twin: liquidPaperApplyOperator):
// (Aq)_i = Σ_j V_j (a_i − a_j) · ∇W_ij for the acceleration
// field in the rotation's A texture. Output (Aq, 0, 0, 0)
// goes to the rotation's Aq target.
export const LIQUID_OPERATOR_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStateATex;
uniform sampler2D uStageTex;
${LIQUID_CELL_GLSL}
${LIQUID_KERNEL_GLSL}
void main() {
  vec3 pos = texture2D(uStateATex, vUv).xyz;
  vec3 aI = texture2D(uStageTex, vUv).xyz;
  float aq = 0.0;
${LIQUID_WALK_OPEN_GLSL}
        float volJ = liquidVolume(texture2D(uStateATex, sUv).w);
        vec3 aJ = texture2D(uStageTex, sUv).xyz;
        aq += volJ * dot(aI - aJ, liquidKernelGrad(r, d));
      }
    }
  }
  gl_FragColor = vec4(aq, 0.0, 0.0, 0.0);
}
`;

// Update pass (twin: the Jacobi update inside
// liquidPaperPressureStage): with the stage's factor
// pre-scaled by 1/uDtScale (uDtScale = subDt for the
// divergence stage, subDt² for the density stage),
//   residuum = source − (Aq) · uDtScale   (UNCLAMPED —
//     the min(·, 0) of the reference is its error
//     bookkeeping only, never the update)
//   q ← max(q − relaxation · residuum · factor/uDtScale, 0)
// Suppressed particles (flag .w) keep their q untouched.
// No neighbour walk — a pointwise pass. Output
// (q', source, 0, flag) goes to the rotation's A target
// (the acceleration there is dead once the operator pass
// has read it); source and flag ride through.
export const LIQUID_UPDATE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStageTex;
uniform sampler2D uAqTex;
uniform sampler2D uStateBTex;
uniform float uDtScale;
uniform float uRelaxation;
void main() {
  vec4 qState = texture2D(uStageTex, vUv);
  float q = qState.x;
  if (qState.w < 0.5) {
    float aq = texture2D(uAqTex, vUv).x;
    float factor = texture2D(uStateBTex, vUv).x;
    float residuum = qState.y - aq * uDtScale;
    q = max(q - uRelaxation * residuum * (factor / uDtScale), 0.0);
  }
  gl_FragColor = vec4(q, qState.y, 0.0, qState.w);
}
`;

// Stage-end velocity application (twin: the single
// Δv = Δt · a(q_final) at the tail of
// liquidPaperPressureStage, plus its speed clamp):
// v += subDt · a, then |v| is clamped to the twin's
// LIQUID_MAX_SPEED. Pointwise — the acceleration field is
// already per-particle. Writes the corrected velocity
// (the input velocity's .w is carried verbatim) into the
// caller's spare target; the runner lands it over velOut.
export const LIQUID_APPLY_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uVelTex;
uniform sampler2D uAccelTex;
uniform float uSubDt;
uniform float uMaxSpeed;
void main() {
  vec4 velIn = texture2D(uVelTex, vUv);
  vec3 vel = velIn.xyz + uSubDt * texture2D(uAccelTex, vUv).xyz;
  float speed = length(vel);
  if (speed > uMaxSpeed) vel *= uMaxSpeed / speed;
  gl_FragColor = vec4(vel, velIn.w);
}
`;

// Pressure state commit: at a stage's end, that stage's
// final q field moves home into its stateB parking
// channel: stateB becomes (factor, q_den, q_div, ρ) with
// every other channel copied through from the stateB read
// side (the uMode flag selects which parking channel the
// stage texture feeds). Per-stage, not per-substep: the
// second stage's rotation reuses all three scratch
// targets, so the first stage's final q would not survive
// to a substep-end commit. No neighbour walk — a pure
// channel move.
export const LIQUID_COMMIT_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStateBTex;
uniform sampler2D uQTex;
uniform int uMode;
void main() {
  vec4 stateB = texture2D(uStateBTex, vUv);
  float q = texture2D(uQTex, vUv).x;
  float qDen = uMode == 0 ? q : stateB.y;
  float qDiv = uMode == 1 ? q : stateB.z;
  gl_FragColor = vec4(stateB.x, qDen, qDiv, stateB.w);
}
`;

// Checkpoint restore (RealFlow option 4): both parked q
// channels move home into stateB in one pass — the commit
// pass's twin with both channels fed from the restore
// texture (uQTex .x = q_den, .y = q_div) and factor / ρ
// copied through from the stateB read side, exactly like a
// stage commit. The density pass refreshes factor and ρ at
// the next substep head before anything consumes them, so
// the copy-through lanes need no values of their own.
export const LIQUID_RESTORE_Q_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStateBTex;
uniform sampler2D uQTex;
void main() {
  vec4 stateB = texture2D(uStateBTex, vUv);
  vec2 q = texture2D(uQTex, vUv).xy;
  gl_FragColor = vec4(stateB.x, q.x, q.y, stateB.w);
}
`;

// Working-position advance (twin: the position integration
// at the tail of liquidPaperDfsphSubstep3D, minus its wall
// clamp — see the header): x* += v · subDt into the stateA
// write side, with A.w carrying the current density from
// stateB (the density pass recomputes it at the next
// substep head regardless). A just-respawned particle is
// pinned to its current position at rest density instead
// (design §2.2).
export const LIQUID_ADVANCE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStateATex;
uniform sampler2D uStateBTex;
uniform sampler2D uVelTex;
uniform sampler2D uFramePosTex;
uniform bool uAgeEnabled;
uniform float uFrameDt;
uniform float uSubDt;
uniform float uRestDensity;
void main() {
  vec4 framePos = texture2D(uFramePosTex, vUv);
  if (uAgeEnabled && framePos.w < uFrameDt * 1.5) {
    gl_FragColor = vec4(framePos.xyz, uRestDensity);
    return;
  }
  vec4 stateA = texture2D(uStateATex, vUv);
  vec3 vel = texture2D(uVelTex, vUv).xyz;
  float rho = texture2D(uStateBTex, vUv).w;
  gl_FragColor = vec4(stateA.xyz + vel * uSubDt, rho);
}
`;

// Maximum-speed reduction for the CFL substep estimation
// (stage 6, FPS round 2): rendered into a 1×1 target, the
// single fragment walks every texel of the velocity texture
// in row-major order and keeps the largest speed. A max is
// exact in IEEE arithmetic and the walk order is fixed, so
// the measured value is a deterministic function of the
// velocity texture — two runs of the same scene measure
// the same sequence (the gate's determinism item is not
// put at risk by the readback).
export const LIQUID_MAXSPEED_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uVelTex;
uniform float uTexSizeF;
void main() {
  float m = 0.0;
  for (float y = 0.0; y < uTexSizeF; y += 1.0) {
    for (float x = 0.0; x < uTexSizeF; x += 1.0) {
      vec3 v = texture2D(uVelTex, (vec2(x, y) + 0.5) / uTexSizeF).xyz;
      m = max(m, length(v));
    }
  }
  gl_FragColor = vec4(m, 0.0, 0.0, 1.0);
}
`;

// Mean density-error reduction for the WP12 phase C
// diagnostic consumption (Layer 1): rendered into a 1×1
// target, the single fragment walks every texel of the
// stateB density channel (the .w read port — the density
// the last evaluateDensity wrote, carried through the
// stage commits) in row-major order and averages
// |ρ/ρ0 − 1| over the pool: the scalar the resolved error
// tolerance (gpgpuLiquidErrorTolerance) is stated in. The
// walk order is fixed, so the measured value is a
// deterministic function of the stateB texture. Callers:
// the diag hook's adaptive report (phase C minimal form)
// and — while the adaptive opt-in key stands — the runner
// at the frame's final substep (phase C full form). While
// the key is off and no diag consumer asks, the pass never
// renders this, so the solve's pass ledger is unchanged
// by its existence.
export const LIQUID_DENSITY_ERROR_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uStateBTex;
uniform float uTexSizeF;
uniform float uRestDensity;
void main() {
  float sum = 0.0;
  for (float y = 0.0; y < uTexSizeF; y += 1.0) {
    for (float x = 0.0; x < uTexSizeF; x += 1.0) {
      float rho = texture2D(uStateBTex, (vec2(x, y) + 0.5) / uTexSizeF).w;
      sum += abs(rho / uRestDensity - 1.0);
    }
  }
  gl_FragColor = vec4(sum / (uTexSizeF * uTexSizeF), 0.0, 0.0, 1.0);
}
`;

/**
 * Diag introspection registry (same pattern as the orient
 * pass): the most recently constructed liquid pass, so a
 * future diag hook can reach BOTH ping-pong sides and the
 * pass's bookkeeping for read-only captures. Registration
 * never feeds back into rendering.
 */
let activeLiquidPass: GpgpuLiquidPass | null = null;
export function getActiveLiquidPass(): GpgpuLiquidPass | null {
  return activeLiquidPass;
}

export interface GpgpuLiquidPassRunArgs {
  /** Current position texture (working positions initialise
   *  from its .xyz). Null seeds working positions at the
   *  origin. */
  posTex: THREE.Texture | null;
  /** Rest density ρ0 — gpgpuSphRestDensity, the liquid
   *  solver's density reference (design §5.1). */
  restDensity: number;
}

/** The cell-sort supply the solver shaders consume, in the
 *  grains grid's own terms (grainsCellGrid's output): the
 *  sorted entry texture plus the grid the sort was built
 *  with. The supply is resolved once per frame (FPS
 *  optimisation, STAGE6_L2_FPS_PROFILE_RECORD): the
 *  runner's frame sort while it stands on the solver's
 *  own grid, else a single build from the seeded working
 *  positions — the walks judge every candidate by its
 *  current working position, so only the cell membership
 *  is as old as the build. */
export interface LiquidSortSupply {
  sortTex: THREE.Texture;
  origin: number;
  cellSize: number;
  dimX: number;
  dimY: number;
  dimZ: number;
}

/** Solver scalars shared by the pass group: h and ρ0 are
 *  the existing SPH keys (design §5.1); the rest derives. */
export interface LiquidSolverScalars {
  /** Support radius h — gpgpuSphRadius. */
  radius: number;
  /** Rest density ρ0 — gpgpuSphRestDensity. */
  restDensity: number;
}

export interface GpgpuLiquidEvaluateArgs extends LiquidSolverScalars {
  sort: LiquidSortSupply;
  /** Frame-start position texture (its .w is the age the
   *  respawn reset tests). Null disables the reset. */
  framePosTex: THREE.Texture | null;
  ageEnabled: boolean;
  frameDt: number;
}

/** Stage ids, matching the source pass's uMode: 0 = density
 *  stage, 1 = divergence stage. */
export type LiquidStageId = 0 | 1;

/** The paper form's stage order within a substep
 *  (divergence → density — the reference solver's order,
 *  the reverse of the K1 form's). The runner iterates this
 *  list; gravity is NOT inserted between the stages (the
 *  velocity pass already applied it — see the header). */
export const LIQUID_STAGE_ORDER: readonly LiquidStageId[] = [1, 0];

export interface GpgpuLiquidSolveStageArgs extends LiquidSolverScalars {
  sort: LiquidSortSupply;
  /** The velocity texture the stage corrects (velOut's
   *  current contents — the previous stage's landing
   *  included). */
  velTex: THREE.Texture;
  /** The caller's spare target (prevPosRT on loan): the
   *  rotation's third scratch and the corrected velocity's
   *  landing target. */
  spareRT: THREE.WebGLRenderTarget;
  stage: LiquidStageId;
  /** Fixed iteration cap from the stage's key (η is not
   *  evaluated in the production pass list). */
  iterations: number;
  subDt: number;
}

export interface GpgpuLiquidAdvanceArgs {
  velTex: THREE.Texture;
  framePosTex: THREE.Texture | null;
  ageEnabled: boolean;
  frameDt: number;
  subDt: number;
  restDensity: number;
}

interface LiquidDerived {
  mass: number;
  poly6Coef: number;
  spikyCoef: number;
  kernelWZero: number;
}

/** Paper-form derivation from h (lib/gpgpuLiquid.ts
 *  liquidPaper* constants): spacing = 0.4 · h, mass =
 *  spacing³, LIQUID_PAPER Poly6 coefficient
 *  315 / (64π h⁹), Spiky coefficient −45 / (π h⁶),
 *  W(0) = coef · (h²)³. */
export function liquidSolverDerived(radius: number): LiquidDerived {
  const h = Math.max(0.001, radius);
  const spacing = LIQUID_SPACING_PER_SUPPORT * h;
  const h2 = h * h;
  const poly6Coef = 315 / (64 * Math.PI * h2 ** 4 * h);
  return {
    mass: spacing * spacing * spacing,
    poly6Coef,
    spikyCoef: -45 / (Math.PI * h2 ** 3),
    kernelWZero: poly6Coef * h2 ** 3,
  };
}

/** Pool indices of the stage rotation's scratch targets:
 *  0 = stateA write side, 1 = stateB write side, 2 = the
 *  caller's spare target. */
export type LiquidRotationPoolIndex = 0 | 1 | 2;

export interface LiquidStageRotationStep {
  /** Pool index holding the current q during this
   *  iteration (read by the acceleration and update
   *  passes). */
  qTarget: LiquidRotationPoolIndex;
  /** Pool index the acceleration pass writes (read by the
   *  operator pass, then overwritten by the update pass —
   *  the acceleration is dead once the operator has it). */
  accelTarget: LiquidRotationPoolIndex;
  /** Pool index the operator pass writes (read by the
   *  update pass). */
  operatorTarget: LiquidRotationPoolIndex;
  /** Pool index the update pass writes — the next
   *  iteration's qTarget. */
  updateTarget: LiquidRotationPoolIndex;
}

export interface LiquidStageRotationPlan {
  /** Pool index the source pass writes (the first
   *  iteration's qTarget). */
  sourceTarget: LiquidRotationPoolIndex;
  iterations: LiquidStageRotationStep[];
  /** Pool index holding the final q after the last update
   *  — 0 (the stateA write side) by construction. */
  finalQTarget: LiquidRotationPoolIndex;
  /** Pool index the stage-end acceleration writes — 1
   *  (the stateB write side) by construction: never the
   *  spare, which is the Δv landing target, and never the
   *  final q's own target. */
  finalAccelTarget: LiquidRotationPoolIndex;
  /** Pool index the corrected velocity lands in — 2 (the
   *  spare) by construction. */
  applyTarget: LiquidRotationPoolIndex;
}

/**
 * The stage rotation plan, a pure function of the
 * iteration cap (packing review §3 (a)): the three roles
 * (current q / acceleration / operator value) start at
 * pool offsets (q, q+1, q+2) mod 3 and rotate
 * (q, a, aq) → (a, aq, q) every iteration, so after k
 * iterations the current q sits at (q0 + k) mod 3. The
 * initial offset q0 = (−cap) mod 3 is chosen so the final
 * q always lands at pool index 0 whatever the cap — the
 * bookkeeping the tests pin for caps 1 / 2 / 3 / 8.
 */
export function planLiquidStageRotation(iterations: number): LiquidStageRotationPlan {
  const cap = Math.max(0, Math.floor(iterations));
  let q = (((-cap) % 3) + 3) % 3;
  let a = (q + 1) % 3;
  let aq = (q + 2) % 3;
  const sourceTarget = q as LiquidRotationPoolIndex;
  const steps: LiquidStageRotationStep[] = [];
  for (let k = 0; k < cap; k++) {
    steps.push({
      qTarget: q as LiquidRotationPoolIndex,
      accelTarget: a as LiquidRotationPoolIndex,
      operatorTarget: aq as LiquidRotationPoolIndex,
      updateTarget: a as LiquidRotationPoolIndex,
    });
    const nextQ = a;
    const nextA = aq;
    const nextAq = q;
    q = nextQ;
    a = nextA;
    aq = nextAq;
  }
  return {
    sourceTarget,
    iterations: steps,
    finalQTarget: q as LiquidRotationPoolIndex,
    finalAccelTarget: 1,
    applyTarget: 2,
  };
}

export class GpgpuLiquidPass {
  private stateA: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private stateB: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readIdx = 0;
  private bReadIdx = 0;
  private texSize: number;
  private mat: THREE.ShaderMaterial;
  private densityMat: THREE.ShaderMaterial;
  private evalMat: THREE.ShaderMaterial;
  private sourceMat: THREE.ShaderMaterial;
  private accelMat: THREE.ShaderMaterial;
  private operatorMat: THREE.ShaderMaterial;
  private updateMat: THREE.ShaderMaterial;
  private applyMat: THREE.ShaderMaterial;
  private commitMat: THREE.ShaderMaterial;
  private restoreMat: THREE.ShaderMaterial;
  private advanceMat: THREE.ShaderMaterial;
  /** CFL measurement home (stage 6, FPS round 2), created
   *  lazily on the first measureMaxSpeed call — while the
   *  CFL estimation is off, none of this ever stands. */
  private maxSpeedMat: THREE.ShaderMaterial | null = null;
  private maxSpeedTarget: THREE.WebGLRenderTarget | null = null;
  private maxSpeedBuf = new Float32Array(4);
  /** Density-error measurement home (Layer 1 WP12 phase
   *  C), created lazily on the first measureMeanDensityError
   *  call — while neither a diag consumer nor the adaptive
   *  opt-in asks, none of this ever stands. */
  private densityErrorMat: THREE.ShaderMaterial | null = null;
  private densityErrorTarget: THREE.WebGLRenderTarget | null = null;
  private densityErrorBuf = new Float32Array(4);
  /** The CFL substep controller's home: one instance per
   *  solver, fed by the runner only while the CFL keys
   *  stand. Inert (never observed) while they do not. */
  readonly cflController = new LiquidCflSubstepController();
  /** The adaptive substep controller's home (Layer 1
   *  WP12, phase C full form): one instance per solver,
   *  fed by the runner only while the adaptive opt-in
   *  key stands. Inert (never observed, never applied)
   *  while it does not. */
  readonly adaptiveController = new LiquidAdaptiveSubstepController();
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private geo: THREE.PlaneGeometry;
  private hasState = false;
  /** Each stage's final q texture of the current substep
   *  (diag only — the commit reads the texture directly
   *  inside solveStage; null until the stage ran). */
  private finalQTex: Record<LiquidStageId, THREE.Texture | null> = { 0: null, 1: null };
  /** Each stage's last operator (Aq) texture of the
   *  current substep — diag only (the gate's η
   *  reconstruction reads the residual from it and the
   *  final q texture's source channel). */
  private lastAqTex: Record<LiquidStageId, THREE.Texture | null> = { 0: null, 1: null };

  constructor(texSize: number) {
    this.texSize = texSize;
    const makeRt = () => new THREE.WebGLRenderTarget(texSize, texSize, {
      type: THREE.FloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.stateA = [makeRt(), makeRt()];
    this.stateB = [makeRt(), makeRt()];
    // CAND43-PREMISE-ACCOUNTING (M1): the liquid solver's two
    // state pairs (the 1x1 max-speed / density-error readback
    // targets are per-frame statistics, not state, and stay
    // unregistered).
    registerGpuState('liquid:a0', 'field', renderTargetBytes(this.stateA[0]));
    registerGpuState('liquid:a1', 'field', renderTargetBytes(this.stateA[1]));
    registerGpuState('liquid:b0', 'field', renderTargetBytes(this.stateB[0]));
    registerGpuState('liquid:b1', 'field', renderTargetBytes(this.stateB[1]));
    const makeMat = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => new THREE.ShaderMaterial({
      uniforms,
      vertexShader: LIQUID_VERT,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
    });
    const walkUniforms = () => ({
      uSortTex: { value: null as THREE.Texture | null },
      uTexSizeF: { value: texSize },
      uCellOrigin: { value: 0 },
      uCellSize: { value: 1 },
      uCellDims: { value: new THREE.Vector3(1, 1, 1) },
    });
    const kernelUniforms = () => ({
      uRadius: { value: 0 },
      uMass: { value: 0 },
      uRestDensity: { value: 0 },
      uPoly6Coef: { value: 0 },
      uSpikyCoef: { value: 0 },
      uKernelWZero: { value: 0 },
    });
    this.mat = makeMat(LIQUID_INIT_FRAG, {
      uPosTex: { value: null as THREE.Texture | null },
      uHasPos: { value: false },
      uRestDensity: { value: 0 },
      uInitKind: { value: 0 },
    });
    this.densityMat = makeMat(LIQUID_DENSITY_FRAG, {
      uStateATex: { value: null as THREE.Texture | null },
      uFramePosTex: { value: null as THREE.Texture | null },
      uAgeEnabled: { value: false },
      uFrameDt: { value: 0 },
      ...walkUniforms(),
      ...kernelUniforms(),
    });
    this.evalMat = makeMat(LIQUID_EVAL_FRAG, {
      uStateATex: { value: null as THREE.Texture | null },
      uStateBTex: { value: null as THREE.Texture | null },
      uFramePosTex: { value: null as THREE.Texture | null },
      uAgeEnabled: { value: false },
      uFrameDt: { value: 0 },
      uFactorEps: { value: 0 },
      ...walkUniforms(),
      ...kernelUniforms(),
    });
    this.sourceMat = makeMat(LIQUID_SOURCE_FRAG, {
      uStateATex: { value: null as THREE.Texture | null },
      uStateBTex: { value: null as THREE.Texture | null },
      uVelTex: { value: null as THREE.Texture | null },
      uMode: { value: 0 },
      uSubDt: { value: 0 },
      uRelaxation: { value: LIQUID_PAPER_RELAXATION },
      uMinNeighbours: { value: LIQUID_PAPER_MIN_DIVERGENCE_NEIGHBORS },
      ...walkUniforms(),
      ...kernelUniforms(),
    });
    this.accelMat = makeMat(LIQUID_ACCEL_FRAG, {
      uStateATex: { value: null as THREE.Texture | null },
      uStageTex: { value: null as THREE.Texture | null },
      ...walkUniforms(),
      ...kernelUniforms(),
    });
    this.operatorMat = makeMat(LIQUID_OPERATOR_FRAG, {
      uStateATex: { value: null as THREE.Texture | null },
      uStageTex: { value: null as THREE.Texture | null },
      ...walkUniforms(),
      ...kernelUniforms(),
    });
    this.updateMat = makeMat(LIQUID_UPDATE_FRAG, {
      uStageTex: { value: null as THREE.Texture | null },
      uAqTex: { value: null as THREE.Texture | null },
      uStateBTex: { value: null as THREE.Texture | null },
      uDtScale: { value: 0 },
      uRelaxation: { value: LIQUID_PAPER_RELAXATION },
    });
    this.applyMat = makeMat(LIQUID_APPLY_FRAG, {
      uVelTex: { value: null as THREE.Texture | null },
      uAccelTex: { value: null as THREE.Texture | null },
      uSubDt: { value: 0 },
      uMaxSpeed: { value: LIQUID_MAX_SPEED },
    });
    this.commitMat = makeMat(LIQUID_COMMIT_FRAG, {
      uStateBTex: { value: null as THREE.Texture | null },
      uQTex: { value: null as THREE.Texture | null },
      uMode: { value: 0 },
    });
    this.restoreMat = makeMat(LIQUID_RESTORE_Q_FRAG, {
      uStateBTex: { value: null as THREE.Texture | null },
      uQTex: { value: null as THREE.Texture | null },
    });
    this.advanceMat = makeMat(LIQUID_ADVANCE_FRAG, {
      uStateATex: { value: null as THREE.Texture | null },
      uStateBTex: { value: null as THREE.Texture | null },
      uVelTex: { value: null as THREE.Texture | null },
      uFramePosTex: { value: null as THREE.Texture | null },
      uAgeEnabled: { value: false },
      uFrameDt: { value: 0 },
      uSubDt: { value: 0 },
      uRestDensity: { value: 0 },
    });
    this.geo = new THREE.PlaneGeometry(2, 2);
    const mesh = new THREE.Mesh(this.geo, this.mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    activeLiquidPass = this;
  }

  private get writeIdx(): number {
    return this.readIdx === 0 ? 1 : 0;
  }

  private get bWriteIdx(): number {
    return this.bReadIdx === 0 ? 1 : 0;
  }

  private setWalkUniforms(u: Record<string, THREE.IUniform>, sort: LiquidSortSupply): void {
    u.uSortTex.value = sort.sortTex;
    u.uTexSizeF.value = this.texSize;
    u.uCellOrigin.value = sort.origin;
    u.uCellSize.value = sort.cellSize;
    (u.uCellDims.value as THREE.Vector3).set(sort.dimX, sort.dimY, sort.dimZ);
  }

  private setKernelUniforms(u: Record<string, THREE.IUniform>, scalars: LiquidSolverScalars): void {
    const d = liquidSolverDerived(scalars.radius);
    u.uRadius.value = Math.max(0.001, scalars.radius);
    u.uMass.value = d.mass;
    u.uRestDensity.value = scalars.restDensity;
    u.uPoly6Coef.value = d.poly6Coef;
    u.uSpikyCoef.value = d.spikyCoef;
    u.uKernelWZero.value = d.kernelWZero;
  }

  private renderTo(gl: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget): void {
    const mesh = this.scene.children[0] as THREE.Mesh;
    const prevMat = mesh.material;
    mesh.material = mat;
    const prev = gl.getRenderTarget();
    gl.setRenderTarget(target);
    gl.render(this.scene, this.cam);
    gl.setRenderTarget(prev);
    mesh.material = prevMat as THREE.Material;
  }

  /**
   * Seed the solver state and return the liquidStateA
   * texture consumers should read. The FIRST call after
   * construction seeds both ping-pongs from the initial
   * law; every later call re-seeds only stateA's working
   * positions from the given positions and leaves stateB
   * — the q parking — untouched, so the warm start
   * survives across frames (see the header's run()
   * contract: the scene's and the runner's per-frame calls
   * are idempotent under it).
   */
  run(gl: THREE.WebGLRenderer, args: GpgpuLiquidPassRunArgs): THREE.Texture {
    const u = this.mat.uniforms;
    u.uPosTex.value = args.posTex;
    u.uHasPos.value = !!args.posTex;
    u.uRestDensity.value = args.restDensity;
    u.uInitKind.value = 0;
    this.renderTo(gl, this.mat, this.stateA[this.writeIdx]);
    this.readIdx = this.writeIdx;
    if (!this.hasState) {
      u.uInitKind.value = 1;
      this.renderTo(gl, this.mat, this.stateB[this.bWriteIdx]);
      this.bReadIdx = this.bWriteIdx;
      this.hasState = true;
      // A freshly seeded solver starts its CFL history
      // from nothing (the controller's step-down state is
      // a property of a continuous run, not of the keys).
      this.cflController.reset();
      // The adaptive controller's pending target is a
      // property of a continuous run in the same way.
      this.adaptiveController.reset();
    }
    return this.stateA[this.readIdx].texture;
  }

  /** Supply the resolved effective speed clamp (GS-17: the
   *  Froude-derived ResolvedLiquid.maxSpeed). The apply
   *  stage's uMaxSpeed is seeded with the λ=1 constant at
   *  construction and has no other update path; the runner
   *  calls this once per solve step with the current
   *  resolution, so a λ≠1 configuration clamps on the GPU
   *  path exactly as the twin does. Plain assignment, the
   *  same discipline as setKernelUniforms. */
  setMaxSpeed(maxSpeed: number): void {
    this.applyMat.uniforms.uMaxSpeed.value = maxSpeed;
  }

  /** Measure the maximum speed in a velocity texture (the
   *  CFL estimation's input): one reduction render into a
   *  1×1 target plus a 1-texel readback. The value is a
   *  deterministic function of the texture (see
   *  LIQUID_MAXSPEED_FRAG). A failed or non-finite readback
   *  resolves to +Infinity — the plan then keeps the fixed
   *  substep derivation, so a measurement failure degrades
   *  to the pre-CFL behaviour, never below it. Costs one
   *  pass and one small readback per call; the runner calls
   *  it at the solve slot, where the queued work is only
   *  the frame's velocity render and the previous frame's
   *  tail. */
  measureMaxSpeed(gl: THREE.WebGLRenderer, velTex: THREE.Texture): number {
    if (!this.maxSpeedMat || !this.maxSpeedTarget) {
      this.maxSpeedMat = new THREE.ShaderMaterial({
        uniforms: {
          uVelTex: { value: null as THREE.Texture | null },
          uTexSizeF: { value: this.texSize },
        },
        vertexShader: LIQUID_VERT,
        fragmentShader: LIQUID_MAXSPEED_FRAG,
        depthTest: false,
        depthWrite: false,
      });
      this.maxSpeedTarget = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.FloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
        stencilBuffer: false,
      });
    }
    this.maxSpeedMat.uniforms.uVelTex.value = velTex;
    this.renderTo(gl, this.maxSpeedMat, this.maxSpeedTarget);
    try {
      gl.readRenderTargetPixels(this.maxSpeedTarget, 0, 0, 1, 1, this.maxSpeedBuf);
    } catch {
      return Number.POSITIVE_INFINITY;
    }
    const m = this.maxSpeedBuf[0];
    return Number.isFinite(m) && m >= 0 ? m : Number.POSITIVE_INFINITY;
  }

  /** Measure the pool-wide mean density error of the
   *  current state (Layer 1 WP12 phase C, diagnostic
   *  consumption): one reduction render over stateB's
   *  density channel (the .w read port) into a 1×1 target
   *  plus a 1-texel readback, returning the mean of
   *  |ρ/ρ0 − 1| over every pool texel — the quantity the
   *  resolved error tolerance (gpgpuLiquidErrorTolerance)
   *  is stated in, and the error estimate the diag hook's
   *  adaptive report judges. The resources stand lazily
   *  on the first call, so the solve is untouched until a
   *  consumer asks: a diag consumer (the hook's report),
   *  or the runner at the frame's final substep while the
   *  adaptive opt-in key stands (phase C full form — the
   *  measured value feeds the pass's adaptiveController,
   *  never the current frame's plan). A state that has
   *  not been seeded, a
   *  non-positive or non-finite rest density, or a failed
   *  / non-finite readback resolves to NaN — the diag
   *  caller reports the measurement as unavailable rather
   *  than judging a fabricated number. Costs one pass and
   *  one small readback per call. */
  measureMeanDensityError(gl: THREE.WebGLRenderer, restDensity: number): number {
    if (!this.hasState || !Number.isFinite(restDensity) || restDensity <= 0) {
      return Number.NaN;
    }
    if (!this.densityErrorMat || !this.densityErrorTarget) {
      this.densityErrorMat = new THREE.ShaderMaterial({
        uniforms: {
          uStateBTex: { value: null as THREE.Texture | null },
          uTexSizeF: { value: this.texSize },
          uRestDensity: { value: 0 },
        },
        vertexShader: LIQUID_VERT,
        fragmentShader: LIQUID_DENSITY_ERROR_FRAG,
        depthTest: false,
        depthWrite: false,
      });
      this.densityErrorTarget = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.FloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
        stencilBuffer: false,
      });
    }
    this.densityErrorMat.uniforms.uStateBTex.value = this.stateB[this.bReadIdx].texture;
    this.densityErrorMat.uniforms.uRestDensity.value = restDensity;
    this.renderTo(gl, this.densityErrorMat, this.densityErrorTarget);
    try {
      gl.readRenderTargetPixels(this.densityErrorTarget, 0, 0, 1, 1, this.densityErrorBuf);
    } catch {
      return Number.NaN;
    }
    const v = this.densityErrorBuf[0];
    return Number.isFinite(v) && v >= 0 ? v : Number.NaN;
  }

  /** Density + factor evaluation for one substep (see
   *  LIQUID_DENSITY_FRAG / LIQUID_EVAL_FRAG): stateA
   *  becomes (x*, ρ) at the substep's starting positions
   *  and stateB becomes (factor, q_den parked, q_div
   *  parked, ρ). */
  evaluateDensity(gl: THREE.WebGLRenderer, args: GpgpuLiquidEvaluateArgs): void {
    // RealFlow option 4: one density evaluation is one
    // substep — the checkpoint bridge counts them for the
    // checkpoint meta section (a pure counter note; no
    // solver state is touched).
    noteCheckpointLiquidSubsteps(1);
    const du = this.densityMat.uniforms;
    du.uStateATex.value = this.stateA[this.readIdx].texture;
    du.uFramePosTex.value = args.framePosTex;
    du.uAgeEnabled.value = args.ageEnabled && !!args.framePosTex;
    du.uFrameDt.value = args.frameDt;
    this.setWalkUniforms(du, args.sort);
    this.setKernelUniforms(du, args);
    this.renderTo(gl, this.densityMat, this.stateA[this.writeIdx]);
    this.readIdx = this.writeIdx;

    const eu = this.evalMat.uniforms;
    eu.uStateATex.value = this.stateA[this.readIdx].texture;
    eu.uStateBTex.value = this.stateB[this.bReadIdx].texture;
    eu.uFramePosTex.value = args.framePosTex;
    eu.uAgeEnabled.value = args.ageEnabled && !!args.framePosTex;
    eu.uFrameDt.value = args.frameDt;
    eu.uFactorEps.value = liquidPaperFactorEpsilon(args.restDensity, Math.max(0.001, args.radius));
    this.setWalkUniforms(eu, args.sort);
    this.setKernelUniforms(eu, args);
    this.renderTo(gl, this.evalMat, this.stateB[this.bWriteIdx]);
    this.bReadIdx = this.bWriteIdx;

    this.finalQTex = { 0: null, 1: null };
    this.lastAqTex = { 0: null, 1: null };
  }

  /** One pressure stage (see LIQUID_SOURCE_FRAG /
   *  LIQUID_ACCEL_FRAG / LIQUID_OPERATOR_FRAG /
   *  LIQUID_UPDATE_FRAG / LIQUID_APPLY_FRAG): source
   *  assembly with the warm-started q, the fixed-cap
   *  Jacobi iterations over the rotation pool, and the
   *  single stage-end Δv application into the caller's
   *  spare target (the runner lands it over velOut), and
   *  the closing commit that parks the stage's final q
   *  into stateB. */
  solveStage(gl: THREE.WebGLRenderer, args: GpgpuLiquidSolveStageArgs): void {
    const pool: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] = [
      this.stateA[this.writeIdx],
      this.stateB[this.bWriteIdx],
      args.spareRT,
    ];
    const plan = planLiquidStageRotation(args.iterations);
    const dtScale = args.stage === 0 ? args.subDt * args.subDt : args.subDt;

    const su = this.sourceMat.uniforms;
    su.uStateATex.value = this.stateA[this.readIdx].texture;
    su.uStateBTex.value = this.stateB[this.bReadIdx].texture;
    su.uVelTex.value = args.velTex;
    su.uMode.value = args.stage;
    su.uSubDt.value = args.subDt;
    this.setWalkUniforms(su, args.sort);
    this.setKernelUniforms(su, args);
    this.renderTo(gl, this.sourceMat, pool[plan.sourceTarget]);

    const au = this.accelMat.uniforms;
    const ou = this.operatorMat.uniforms;
    const uu = this.updateMat.uniforms;
    for (const step of plan.iterations) {
      au.uStateATex.value = this.stateA[this.readIdx].texture;
      au.uStageTex.value = pool[step.qTarget].texture;
      this.setWalkUniforms(au, args.sort);
      this.setKernelUniforms(au, args);
      this.renderTo(gl, this.accelMat, pool[step.accelTarget]);

      ou.uStateATex.value = this.stateA[this.readIdx].texture;
      ou.uStageTex.value = pool[step.accelTarget].texture;
      this.setWalkUniforms(ou, args.sort);
      this.setKernelUniforms(ou, args);
      this.renderTo(gl, this.operatorMat, pool[step.operatorTarget]);

      uu.uStageTex.value = pool[step.qTarget].texture;
      uu.uAqTex.value = pool[step.operatorTarget].texture;
      uu.uStateBTex.value = this.stateB[this.bReadIdx].texture;
      uu.uDtScale.value = dtScale;
      this.renderTo(gl, this.updateMat, pool[step.updateTarget]);

      this.lastAqTex[args.stage] = pool[step.operatorTarget].texture;
    }
    this.finalQTex[args.stage] = pool[plan.finalQTarget].texture;

    // Stage-end acceleration from the final q, into pool
    // index 1 (never the spare — the Δv landing target).
    au.uStateATex.value = this.stateA[this.readIdx].texture;
    au.uStageTex.value = pool[plan.finalQTarget].texture;
    this.setWalkUniforms(au, args.sort);
    this.setKernelUniforms(au, args);
    this.renderTo(gl, this.accelMat, pool[plan.finalAccelTarget]);

    const pu = this.applyMat.uniforms;
    pu.uVelTex.value = args.velTex;
    pu.uAccelTex.value = pool[plan.finalAccelTarget].texture;
    pu.uSubDt.value = args.subDt;
    this.renderTo(gl, this.applyMat, pool[plan.applyTarget]);

    // Closing commit: park this stage's final q into its
    // stateB channel before the next stage's rotation can
    // reuse the scratch target it sits in (see
    // LIQUID_COMMIT_FRAG).
    const cu = this.commitMat.uniforms;
    cu.uStateBTex.value = this.stateB[this.bReadIdx].texture;
    cu.uQTex.value = pool[plan.finalQTarget].texture;
    cu.uMode.value = args.stage;
    this.renderTo(gl, this.commitMat, this.stateB[this.bWriteIdx]);
    this.bReadIdx = this.bWriteIdx;
  }

  /**
   * Checkpoint restore port (RealFlow option 4, addition
   * only — no existing path changes): park restored q
   * fields into stateB so the next frame's step reads them
   * as the warm start. qTex carries (q_den, q_div) in its
   * .x / .y lanes, one texel per particle. The write lands
   * on the B write side with factor / ρ copied through from
   * the read side — the stage commit's own discipline — and
   * the read side flips to it, so whichever parity the
   * ping-pong stands at, the restored q is what the next
   * density pass copies through and the stages iterate
   * from. hasState is set: the solver state now stands, and
   * run()'s seeding (which preserves the parked q by
   * contract) will not clear it. Call at a frame boundary,
   * before the next step's run().
   */
  restoreSolverState(gl: THREE.WebGLRenderer, qTex: THREE.Texture): void {
    const u = this.restoreMat.uniforms;
    u.uStateBTex.value = this.stateB[this.bReadIdx].texture;
    u.uQTex.value = qTex;
    this.renderTo(gl, this.restoreMat, this.stateB[this.bWriteIdx]);
    this.bReadIdx = this.bWriteIdx;
    this.hasState = true;
  }

  /** Working-position advance (see LIQUID_ADVANCE_FRAG):
   *  stateA becomes (x* + v · subDt, ρ). */
  advancePositions(gl: THREE.WebGLRenderer, args: GpgpuLiquidAdvanceArgs): void {
    const u = this.advanceMat.uniforms;
    u.uStateATex.value = this.stateA[this.readIdx].texture;
    u.uStateBTex.value = this.stateB[this.bReadIdx].texture;
    u.uVelTex.value = args.velTex;
    u.uFramePosTex.value = args.framePosTex;
    u.uAgeEnabled.value = args.ageEnabled && !!args.framePosTex;
    u.uFrameDt.value = args.frameDt;
    u.uSubDt.value = args.subDt;
    u.uRestDensity.value = args.restDensity;
    this.renderTo(gl, this.advanceMat, this.stateA[this.writeIdx]);
    this.readIdx = this.writeIdx;
  }

  /** The render target holding the latest liquidStateA (the
   *  read side of the A ping-pong). */
  get currentTarget(): THREE.WebGLRenderTarget {
    return this.stateA[this.readIdx];
  }

  /** The render target holding the latest liquidStateB (the
   *  read side of the B ping-pong); its .w is the density read
   *  port (design §2.3). */
  get stateBTarget(): THREE.WebGLRenderTarget {
    return this.stateB[this.bReadIdx];
  }

  /** Diag-only introspection: both liquidStateA targets in
   *  storage order. Read-only. */
  get targetsA(): readonly [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] {
    return this.stateA;
  }

  /** Diag-only introspection: both liquidStateB targets in
   *  storage order. Read-only. */
  get targetsB(): readonly [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] {
    return this.stateB;
  }

  /** Diag-only introspection: which side index is the
   *  current read side of both ping-pongs. */
  get readIndex(): number {
    return this.readIdx;
  }

  /** Diag-only introspection: whether run() has produced a
   *  state yet (the pass's hasState bookkeeping, echoed). */
  get stateStarted(): boolean {
    return this.hasState;
  }

  /** Diag-only introspection: the two stages' final q
   *  textures of the most recent substep (null for a stage
   *  that did not run). The gate's η reconstruction reads
   *  each stage's source from the q texture's .y channel.
   *  Read-only. */
  get stageFinalQTextures(): Readonly<Record<LiquidStageId, THREE.Texture | null>> {
    return this.finalQTex;
  }

  /** Diag-only introspection: the two stages' last
   *  operator (Aq) textures of the most recent substep.
   *  Read-only. */
  get stageLastAqTextures(): Readonly<Record<LiquidStageId, THREE.Texture | null>> {
    return this.lastAqTex;
  }

  dispose(): void {
    if (activeLiquidPass === this) activeLiquidPass = null;
    this.stateA[0].dispose();
    this.stateA[1].dispose();
    this.stateB[0].dispose();
    this.stateB[1].dispose();
    unregisterGpuState('liquid:a0');
    unregisterGpuState('liquid:a1');
    unregisterGpuState('liquid:b0');
    unregisterGpuState('liquid:b1');
    this.mat.dispose();
    this.densityMat.dispose();
    this.evalMat.dispose();
    this.sourceMat.dispose();
    this.accelMat.dispose();
    this.operatorMat.dispose();
    this.updateMat.dispose();
    this.applyMat.dispose();
    this.commitMat.dispose();
    this.restoreMat.dispose();
    this.advanceMat.dispose();
    this.maxSpeedMat?.dispose();
    this.maxSpeedTarget?.dispose();
    this.densityErrorMat?.dispose();
    this.densityErrorTarget?.dispose();
    this.geo.dispose();
  }
}
