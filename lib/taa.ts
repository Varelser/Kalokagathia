// TAA temporal anti-aliasing stage (next-term plan 2, TAA
// track — AREA3 design brief candidate A): the 'taa' post
// stage, inserted immediately before 'output-grade' in every
// profile. The scene render carries a sub-pixel Halton jitter
// on its projection (components/TaaJitterCapture.tsx applies
// it to the scene draw only), and this stage accumulates the
// finished linear frame over the shared history base
// (lib/temporalHistory.ts) — reprojection by the previous
// camera + scene depth, the particle velocity field added
// where it has coverage, disocclusion rejection by depth
// disagreement, and the stage's own clamp: the history colour
// is limited to the current frame's 3x3 neighbourhood min/max
// (the brief's neighbourhood clamp — the history base's
// design note reserves the clamp as the one piece each
// consumer adds; the single variance exception is the luma
// interval of FIX-NP2TAA-CLAMP-FORM-B2 below, inside this
// min/max frame).
// FIX-NP2TAA-CLAMP-FORM adds a second min/max box over the
// same neighbourhood, built in YCoCg (luma / chroma) space,
// and applies it to the RGB-clamped colour in sequence (a
// sequential projection - RGB box first, then the YCoCg
// box - not a projection onto the two boxes' intersection):
// the second box still moves a colour the RGB box alone
// passes wherever the neighbourhood's colours vary along a
// correlated direction (the RGB box alone spans from the
// darkest gap to the brightest point of a particle cloud and
// lets an old colour sit inside it unclipped).
// FIX-NP2TAA-CLAMP-FORM-B2 (#286) narrows the second box's
// luma (Y) range only: the Y range is no longer the
// neighbourhood's Y min/max itself but the interval J_Y —
// the min/max range intersected with the current frame's
// neighbourhood Y mean ± k·σ (population standard
// deviation), widened to always contain the pixel's own
// current-frame Y. The determined re-pin (the commander's
// fixed text): a variance application to the TAA history is
// admitted only on the Y axis of YCoCg, only with the
// current-frame min/max as the mandatory outer frame and
// only inside it; the statistics come from the current
// frame's neighbourhood alone, never mixed with history.
// Every other variance application (other axes, other
// places) and any call of the SVGF base's clamp functions
// remain prohibited. The Co / Cg ranges and the RGB stages
// are unchanged by this unit.
// FIX-NP2TAA-NEGATIVE-COLOR adds a third step to the
// sequence: after the YCoCg box, the colour is limited to
// the RGB box once more. The YCoCg projection alone can
// carry a colour back outside the RGB box (the recorded
// counterexamples: a history of (0.05, 0, 0) came back with
// a blue of -0.0125, below the box's floor, and
// (0.8, 0.9, 0.8) came back with a blue of 0.85, above the
// box's ceiling of 0.8), so the two-step form could write
// a negative linear colour into the history even when
// every neighbourhood colour is non-negative — with a
// half-float history that negative reaches the downstream
// grades, where ACES turns a deep enough negative into a
// bright point. The third step makes the RGB box a
// guarantee of this stage's clamp: the clamped colour
// always lies inside it. The form is still a sequential
// projection, not the two boxes' intersection — the final
// RGB clamp can in turn move a colour outside the YCoCg
// box.
//
// The stage is the history base's second consumer (the SVGF
// stage is the first). It holds its OWN TemporalHistory
// instance — the two stages sit at different stack positions
// over different inputs, so one ping-pong cannot serve both
// within a frame; what is shared is the base's class, GLSL
// chunk, CPU twins and accumulation mathematics, never a
// second history mechanism (T1 design memo,
// NEXT_TERM_PLAN2_TAA_T1_DESIGN.md §4).
//
// LIVE ONLY, by construction (the deterministic renderer
// never runs the composer, and the jitter hook never applies
// during a deterministic job) — see lib/temporalHistory.ts.

import { SCENE_DEPTH_GLSL } from './sceneDepth';
import {
  TEMPORAL_HISTORY_GLSL,
  TEMPORAL_HISTORY_MAX_SAMPLES,
} from './temporalHistory';

/** Relative depth disagreement beyond which a reprojected
 *  history sample is rejected as disoccluded / mismatched.
 *  The same tolerance as the SVGF stage (the shared base's
 *  recorded form). */
export const TAA_DEPTH_REJECT_REL = 0.05;

/** Absolute floor of the depth rejection tolerance (world
 *  units), shared with the SVGF stage. */
export const TAA_DEPTH_REJECT_ABS = 0.01;

export interface TaaSettings {
  enabled: boolean;
}

/** The settings are a single opt-in key (placement sheet,
 *  next-term plan 2 §3.1): enabled is a literal-true
 *  predicate, and every constant of the stage lives here /
 *  in lib/temporalHistory.ts as a named constant, not a key. */
export function resolveTaaSettings(config: { postTaaEnabled?: unknown }): TaaSettings {
  return { enabled: config?.postTaaEnabled === true };
}

/**
 * The stage predicate (postFxStack's activation rule, the
 * stack-wide "a stage exists only when it would change a
 * pixel"): literally enabled. Accumulation always changes
 * pixels while it stands, so no second term is needed (the
 * brush-accum / chroma-key form).
 */
export function taaOn(config: { postTaaEnabled?: unknown }): boolean {
  return resolveTaaSettings(config).enabled;
}

// ---------------------------------------------------------------------------
// Halton jitter (CPU twins). The jitter hook
// (components/TaaJitterCapture.tsx) applies the offset of the
// frame's sequence index to the scene projection; the pass
// itself never needs the offset (the matrices carry it), but
// the phase is published below so a measurement can state it
// as a condition (the flicker regression lock's premise).

/** Radical inverse of `index` (>= 0) in the given base — the
 *  Halton sequence's building block. Non-finite / negative
 *  inputs degrade to 0. */
export function haltonRadicalInverse(index: number, base: number): number {
  if (!Number.isFinite(index) || !Number.isFinite(base) || base < 2) return 0;
  let i = Math.max(0, Math.floor(index));
  if (i === 0) return 0;
  let result = 0;
  let fraction = 1 / base;
  while (i > 0) {
    result += fraction * (i % base);
    i = Math.floor(i / base);
    fraction /= base;
  }
  return result;
}

/** Sub-pixel jitter offset, in pixels, for the given sequence
 *  index (>= 1): Halton(2, 3) centred on zero, so each
 *  component lies in [-0.5, 0.5). Index 0 (and invalid input)
 *  yields the zero offset — no jitter. */
export function taaJitterOffsetPx(sequenceIndex: number): { x: number; y: number } {
  if (!Number.isFinite(sequenceIndex) || sequenceIndex < 1) return { x: 0, y: 0 };
  const i = Math.floor(sequenceIndex);
  return {
    x: haltonRadicalInverse(i, 2) - 0.5,
    y: haltonRadicalInverse(i, 3) - 0.5,
  };
}

/** CPU twin of the accumulation shader's neighbourhood clamp:
 *  limit one history colour to the current frame's 3x3
 *  neighbourhood [min, max] box, per channel. */
export function taaClampToNeighbourhood(
  value: readonly [number, number, number],
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): [number, number, number] {
  return [
    Math.min(Math.max(value[0], min[0]), max[0]),
    Math.min(Math.max(value[1], min[1]), max[1]),
    Math.min(Math.max(value[2], min[2]), max[2]),
  ];
}

/** YCoCg (luma / chroma) transform of a linear RGB colour —
 *  the space the clamp-form box is built in
 *  (FIX-NP2TAA-CLAMP-FORM). The transform is linear and
 *  exactly invertible (taaFromYCoCg); it carries no
 *  parameters. Co is the red / blue chroma axis, Cg the
 *  green chroma axis. */
export function taaToYCoCg(
  rgb: readonly [number, number, number],
): [number, number, number] {
  const [r, g, b] = rgb;
  return [
    0.25 * r + 0.5 * g + 0.25 * b,
    0.5 * r - 0.5 * b,
    -0.25 * r + 0.5 * g - 0.25 * b,
  ];
}

/** Inverse of taaToYCoCg. */
export function taaFromYCoCg(
  ycocg: readonly [number, number, number],
): [number, number, number] {
  const [y, co, cg] = ycocg;
  return [y + co - cg, y + cg, y - co - cg];
}

/** CPU twin of the accumulation shader's clamp form
 *  (FIX-NP2TAA-CLAMP-FORM): limit one history colour first
 *  to the neighbourhood's RGB min/max box, then to the same
 *  neighbourhood's YCoCg min/max box, then to the RGB box
 *  once more (FIX-NP2TAA-NEGATIVE-COLOR) - a sequential
 *  projection (RGB box, then the YCoCg box, then the RGB
 *  box again), not a projection onto the two boxes'
 *  intersection: the second clamp can move a colour back
 *  outside the first box, so the third clamp restores the
 *  first box as a guarantee; the result is guaranteed to
 *  lie inside the RGB box, but not necessarily inside the
 *  YCoCg box.
 *  `min` / `max` are the RGB box; `chromaMin` / `chromaMax`
 *  are the YCoCg box.
 *  A colour the RGB box alone would pass unchanged can
 *  still be moved by the YCoCg box when it sits off the
 *  neighbourhood's colour direction; a colour that differs
 *  from the neighbourhood only along that direction (a pure
 *  brightness step at the same chromaticity) is not moved
 *  beyond what the RGB box does. */
export function taaClampToNeighbourhoodForm(
  value: readonly [number, number, number],
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  chromaMin: readonly [number, number, number],
  chromaMax: readonly [number, number, number],
): [number, number, number] {
  const rgbClamped = taaClampToNeighbourhood(value, min, max);
  const ycocg = taaToYCoCg(rgbClamped);
  const chromaClamped: [number, number, number] = [
    Math.min(Math.max(ycocg[0], chromaMin[0]), chromaMax[0]),
    Math.min(Math.max(ycocg[1], chromaMin[1]), chromaMax[1]),
    Math.min(Math.max(ycocg[2], chromaMin[2]), chromaMax[2]),
  ];
  return taaClampToNeighbourhood(taaFromYCoCg(chromaClamped), min, max);
}

/** The number of standard deviations of the luma variance
 *  interval J_Y (FIX-NP2TAA-CLAMP-FORM-B2): the interval is
 *  the neighbourhood Y mean ± this many population standard
 *  deviations, intersected with the Y min/max box and
 *  widened to contain the pixel's own current-frame Y. The
 *  value was fixed before the verification frame by the
 *  design's selection rule over the candidates
 *  {0.5, 1.0, 1.5} on the mini-GPU rehearsal (the unit's
 *  implementation record); it is a named constant of this
 *  stage, not a config key. */
export const TAA_VARIANCE_CLAMP_K = 0.5;

/** The luma variance interval J_Y (FIX-NP2TAA-CLAMP-FORM-B2):
 *  given the current frame's neighbourhood Y samples, the
 *  centre pixel's own Y (`centreY`) and the neighbourhood's
 *  Y min/max box [boxLo, boxHi] (I_Y), return
 *    [ max(I_Y.lo, min(μ − kσ, Yc)),
 *      min(I_Y.hi, max(μ + kσ, Yc)) ]
 *  with μ / σ the samples' mean and population standard
 *  deviation and k = TAA_VARIANCE_CLAMP_K. J_Y always lies
 *  inside I_Y, is never empty and always contains Yc (the
 *  centre is one of the samples, as in the shader), so a
 *  history colour equal to the current colour is never
 *  moved by the Y clamp; σ = 0 makes J_Y coincide with I_Y.
 *  If μ, σ or Yc is not finite the interval falls back to
 *  I_Y unchanged (the pre-B2 range); an empty sample set
 *  also yields I_Y. */
export function taaLumaVarianceInterval(
  samplesY: readonly number[],
  centreY: number,
  boxLo: number,
  boxHi: number,
): [number, number] {
  const n = samplesY.length;
  if (n === 0) return [boxLo, boxHi];
  let sum = 0;
  let sqSum = 0;
  for (const y of samplesY) {
    sum += y;
    sqSum += y * y;
  }
  const mean = sum / n;
  const variance = Math.max(sqSum / n - mean * mean, 0);
  const sigma = Math.sqrt(variance);
  if (!Number.isFinite(mean) || !Number.isFinite(sigma) || !Number.isFinite(centreY)) {
    return [boxLo, boxHi];
  }
  return [
    Math.max(boxLo, Math.min(mean - TAA_VARIANCE_CLAMP_K * sigma, centreY)),
    Math.min(boxHi, Math.max(mean + TAA_VARIANCE_CLAMP_K * sigma, centreY)),
  ];
}

/** CPU twin of the accumulation shader's B2 clamp form
 *  (FIX-NP2TAA-CLAMP-FORM-B2): the composed sequential
 *  projection (RGB box, then the YCoCg box, then the RGB
 *  box again — the FIX-NP2TAA-NEGATIVE-COLOR third step)
 *  with the second box's Y range replaced by the luma
 *  variance interval J_Y (taaLumaVarianceInterval).
 *  `samplesY` are the Y values of the same neighbourhood
 *  samples the two boxes were built from, and `centreY` is
 *  the centre pixel's own current-frame Y (one of the
 *  samples, as in the shader). The Co / Cg ranges are the
 *  neighbourhood box's, exactly as in
 *  taaClampToNeighbourhoodForm, and the two RGB stages are
 *  the same clamp. The final RGB clamp can in turn move
 *  the colour's Y back outside J_Y — the guarantee of the
 *  composed form is the RGB box, as in the base form. */
export function taaClampToNeighbourhoodFormB2(
  value: readonly [number, number, number],
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  chromaMin: readonly [number, number, number],
  chromaMax: readonly [number, number, number],
  samplesY: readonly number[],
  centreY: number,
): [number, number, number] {
  const rgbClamped = taaClampToNeighbourhood(value, min, max);
  const ycocg = taaToYCoCg(rgbClamped);
  const [jyLo, jyHi] = taaLumaVarianceInterval(samplesY, centreY, chromaMin[0], chromaMax[0]);
  const chromaClamped: [number, number, number] = [
    Math.min(Math.max(ycocg[0], jyLo), jyHi),
    Math.min(Math.max(ycocg[1], chromaMin[1]), chromaMax[1]),
    Math.min(Math.max(ycocg[2], chromaMin[2]), chromaMax[2]),
  ];
  return taaClampToNeighbourhood(taaFromYCoCg(chromaClamped), min, max);
}

/** CPU twin of the accumulation shader's age-on-clamp
 *  discount (FIX-NP2TAA-AGE-ON-CLAMP): the share of the
 *  stored sample count that survives the neighbourhood
 *  clamp, from how far the clamp moved the history colour
 *  against the box's diagonal extent. No movement keeps the
 *  share whole (1); a movement large against the box drives
 *  the share toward 0; a collapsed box with any movement
 *  keeps nothing (the history sat entirely outside the one
 *  colour the current frame allows). Non-finite inputs
 *  degrade to 1 (no discount on bad data). */
export function taaClampAgeKeepFactor(
  hist: readonly [number, number, number],
  clamped: readonly [number, number, number],
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): number {
  const move = Math.hypot(clamped[0] - hist[0], clamped[1] - hist[1], clamped[2] - hist[2]);
  if (!(move > 0) || !Number.isFinite(move)) return 1;
  const extent = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!Number.isFinite(extent)) return 1;
  return extent / (extent + move);
}

/** CPU twin of the accumulation shader's discounted sample
 *  count: the stored count scaled by the clamp's keep
 *  factor, plus the new sample, capped at the stage maximum
 *  (the same shared cap as the undiscounted count — a
 *  pixel the clamp did not move matures to exactly the same
 *  count as before this fix). */
export function taaSampleCountAfterClamp(previousCount: number, keepFactor: number): number {
  const prev = Number.isFinite(previousCount) ? Math.max(0, previousCount) : 0;
  const keep = Number.isFinite(keepFactor) ? Math.min(1, Math.max(0, keepFactor)) : 1;
  return Math.min(prev * keep + 1, TEMPORAL_HISTORY_MAX_SAMPLES);
}

// ---------------------------------------------------------------------------
// Jitter phase store: the jitter hook publishes the phase it
// applied for the frame now being drawn (null while no jitter
// is in force — TAA off, or a deterministic job). Measurement
// surfaces read it to state the jitter condition; the stage
// itself does not consume it.

export interface TaaJitterPhase {
  /** Sequence index of the applied offset (>= 1). */
  index: number;
  /** Applied offset in pixels, each component in [-0.5, 0.5). */
  offsetX: number;
  offsetY: number;
}

let currentJitterPhase: TaaJitterPhase | null = null;

export function noteTaaJitterPhase(phase: TaaJitterPhase | null): void {
  currentJitterPhase = phase;
}

export function getTaaJitterPhase(): TaaJitterPhase | null {
  return currentJitterPhase;
}

export function resetTaaJitterPhase(): void {
  currentJitterPhase = null;
}

// ---------------------------------------------------------------------------
// Accumulation (temporal) shader. One fragment, two output
// modes (uOutputMode 0 = colour + sample count, 1 = moments +
// view depth): both modes run the identical decision path
// over the identical inputs, so the accept / reject decision
// and the blend weight cannot diverge between the colour and
// the moments it describes (the SVGF stage's form). The one
// piece that is this stage's own is the clamp: the history
// colour is limited to the current frame's 3x3 neighbourhood
// min/max as the outer frame, with the single admitted
// variance interval inside it on the luma axis
// (FIX-NP2TAA-CLAMP-FORM-B2, below).
//
// Clamp form (FIX-NP2TAA-CLAMP-FORM): the history colour is
// additionally limited to the same neighbourhood's min/max
// box in YCoCg (luma / chroma) space, applied in sequence
// after the RGB box (a sequential projection, not a
// projection onto the two min/max boxes' intersection).
// FIX-NP2TAA-NEGATIVE-COLOR adds one more step in sequence:
// the result is limited to the RGB box again, so the
// clamped colour always lies inside the RGB box (the
// YCoCg step alone can carry a colour back outside it,
// below zero included).
// The RGB box
// of a point-cloud neighbourhood spans from the darkest gap
// to the brightest point, and an old colour anywhere inside
// that span passed the clamp unmoved; the YCoCg box is
// narrower across the neighbourhood's colour direction, so
// an old colour off that direction is clipped (and the
// age-on-clamp discount below sees the movement). Both
// boxes are built from the current frame alone — no history
// statistics feed either box.
//
// Luma variance interval (FIX-NP2TAA-CLAMP-FORM-B2): the
// YCoCg box's Y range is narrowed to J_Y — the Y min/max
// (the mandatory outer frame) intersected with the
// neighbourhood Y mean ± k·σ (population standard
// deviation), widened to always contain the centre pixel's
// own current Y. The statistics are accumulated in the same
// neighbourhood loop from the current frame alone; the
// Co / Cg ranges and the RGB stages are unchanged. A
// history colour equal to the current colour has its Y
// inside J_Y by construction, so a static pixel is never
// moved by the narrowed range; if the mean, the deviation
// or the centre Y is not finite, the range falls back to
// the Y min/max itself.
//
// Age-on-clamp (FIX-NP2TAA-AGE-ON-CLAMP): the clamp also
// discounts the sample count it stores. A history colour the
// clamp had to move is partly the current frame's colour
// already, so counting it as a fully matured sample would
// pin the blend weight at the cap (about 1/25) and hold the
// replaced colour in place (the NP2-TAA (c) ghost residual).
// The stored count is scaled by the share of the history the
// clamp kept; an unmoved history is untouched, so a static
// pixel matures to the cap exactly as before.

export const TAA_ACCUM_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tHistColor;
uniform sampler2D tHistMoments;
uniform sampler2D tDepth;
uniform sampler2D tVelocity;
uniform mat4 uInvViewProjection;
uniform mat4 uPrevViewProjection;
uniform mat4 uPrevView;
uniform vec2 uTexel;
uniform float uNear;
uniform float uFar;
uniform float uDepthReady;
uniform float uVelocityReady;
uniform float uReset;
uniform float uOutputMode;
uniform float uMaxSamples;
uniform float uDepthRejectRel;
uniform float uDepthRejectAbs;
varying vec2 vUv;
${SCENE_DEPTH_GLSL}
${TEMPORAL_HISTORY_GLSL}
vec3 kaloTaaToYCoCg(vec3 c) {
  return vec3(0.25 * c.r + 0.5 * c.g + 0.25 * c.b,
              0.5 * c.r - 0.5 * c.b,
              -0.25 * c.r + 0.5 * c.g - 0.25 * c.b);
}
vec3 kaloTaaFromYCoCg(vec3 c) {
  return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}
void main() {
  vec3 cur = texture2D(tDiffuse, vUv).rgb;
  float curLuma = kaloTemporalLuminance(cur);
  float depth01 = uDepthReady > 0.5 ? texture2D(tDepth, vUv).r : 1.0;
  float viewDepth = kaloViewDepthFromBuffer(depth01, uNear, uFar);

  // Neighbourhood range of the current frame (3x3): the clamp
  // box of the history colour (this stage's own clamp form).
  // The second range is the same neighbourhood in YCoCg
  // (luma / chroma) space — the clamp form's box
  // (FIX-NP2TAA-CLAMP-FORM). The luma statistics beside it
  // feed the variance interval J_Y (FIX-NP2TAA-CLAMP-FORM-B2).
  vec3 nMin = cur;
  vec3 nMax = cur;
  vec3 cMin = kaloTaaToYCoCg(cur);
  vec3 cMax = cMin;
  // Luma statistics of the same neighbourhood (B2): the sum
  // and the squared sum of Y over the same samples the two
  // boxes are built from, centre sample included.
  float curY = cMin.x;
  float ySum = curY;
  float ySqSum = curY * curY;
  float yCount = 1.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec3 s = texture2D(tDiffuse, vUv + vec2(float(dx), float(dy)) * uTexel).rgb;
      nMin = min(nMin, s);
      nMax = max(nMax, s);
      vec3 sYcocg = kaloTaaToYCoCg(s);
      cMin = min(cMin, sYcocg);
      cMax = max(cMax, sYcocg);
      ySum += sYcocg.x;
      ySqSum += sYcocg.x * sYcocg.x;
      yCount += 1.0;
    }
  }

  bool accepted = false;
  vec3 histColor = vec3(0.0);
  float histCount = 0.0;
  float histM1 = 0.0;
  float histM2 = 0.0;
  if (uReset < 0.5 && uDepthReady > 0.5) {
    vec3 world = kaloTemporalWorldFromDepth(vUv, depth01, uInvViewProjection);
    vec4 prevClip = uPrevViewProjection * vec4(world, 1.0);
    vec4 prevViewPos = uPrevView * vec4(world, 1.0);
    float expectedPrevDepth = -prevViewPos.z;
    vec2 vel = vec2(0.0);
    if (uVelocityReady > 0.5) {
      vel = kaloTemporalDecodeVelocity(texture2D(tVelocity, vUv));
    }
    if (prevClip.w > 0.0) {
      vec2 histUv = prevClip.xy / prevClip.w * 0.5 + 0.5 - vel;
      if (histUv.x >= 0.0 && histUv.x <= 1.0 && histUv.y >= 0.0 && histUv.y <= 1.0) {
        vec4 h = texture2D(tHistColor, histUv);
        vec4 hm = texture2D(tHistMoments, histUv);
        float tolerance = max(uDepthRejectRel * abs(expectedPrevDepth), uDepthRejectAbs);
        if (h.a >= 0.5 && abs(expectedPrevDepth - hm.b) <= tolerance) {
          accepted = true;
          histColor = h.rgb;
          histCount = h.a;
          histM1 = hm.r;
          histM2 = hm.g;
        }
      }
    }
  }

  float newCount;
  vec3 newColor;
  float newM1;
  float newM2;
  if (accepted) {
    vec3 clamped = clamp(histColor, nMin, nMax);
    // Clamp form (FIX-NP2TAA-CLAMP-FORM): limit the same
    // colour to the neighbourhood's YCoCg box as well, in
    // sequence after the RGB box (a sequential projection,
    // not a projection onto the two min/max boxes'
    // intersection). A colour the RGB box passed can still
    // be moved here; the age-on-clamp discount below is
    // computed from the final clamped colour, so it sees
    // this movement too.
    // B2 (#286): the box's Y range is the variance interval
    // J_Y — the Y min/max (the mandatory outer frame)
    // intersected with mean ± k·sigma of the neighbourhood
    // Y, widened to always contain the centre pixel's own
    // current Y (curY), so a history colour equal to the
    // current colour is never moved by the Y range. The
    // Co / Cg ranges are the box's, unchanged. If the mean,
    // the deviation or curY is not finite (x - x != 0.0
    // catches both NaN and the infinities), the Y range
    // falls back to the min/max itself.
    vec3 clampedYcocg = kaloTaaToYCoCg(clamped);
    float yMean = ySum / yCount;
    float ySigma = sqrt(max(ySqSum / yCount - yMean * yMean, 0.0));
    float jyLo = cMin.x;
    float jyHi = cMax.x;
    if (yMean - yMean == 0.0 && ySigma - ySigma == 0.0 && curY - curY == 0.0) {
      jyLo = max(cMin.x, min(yMean - ${TAA_VARIANCE_CLAMP_K.toFixed(1)} * ySigma, curY));
      jyHi = min(cMax.x, max(yMean + ${TAA_VARIANCE_CLAMP_K.toFixed(1)} * ySigma, curY));
    }
    clamped = kaloTaaFromYCoCg(vec3(
      clamp(clampedYcocg.x, jyLo, jyHi),
      clamp(clampedYcocg.y, cMin.y, cMax.y),
      clamp(clampedYcocg.z, cMin.z, cMax.z)));
    // Negative colour (FIX-NP2TAA-NEGATIVE-COLOR): limit
    // the colour to the RGB box once more. The YCoCg step
    // above can carry a colour back outside the RGB box —
    // below its floor (a negative linear colour the history
    // would carry downstream) or above its ceiling — so the
    // sequence closes by restoring the RGB box as a
    // guarantee. The age-on-clamp discount below reads the
    // movement of this final colour, as before.
    clamped = clamp(clamped, nMin, nMax);
    // Age-on-clamp (FIX-NP2TAA-AGE-ON-CLAMP): discount the
    // stored count by the share of the history the clamp
    // kept — the movement it imposed on the colour, against
    // the box's diagonal extent. No movement keeps the count
    // whole (a static pixel inside the box matures to the
    // cap exactly as before); a movement large against the
    // box drives the effective count toward zero, so the
    // pixel re-weights toward the current frame instead of
    // holding the replaced colour at the matured weight.
    float clampMove = length(clamped - histColor);
    float boxExtent = length(nMax - nMin);
    float ageKeep = clampMove <= 0.0 ? 1.0 : boxExtent / (boxExtent + clampMove);
    newCount = min(histCount * ageKeep + 1.0, uMaxSamples);
    float alpha = 1.0 / newCount;
    newColor = mix(clamped, cur, alpha);
    newM1 = mix(histM1, curLuma, alpha);
    newM2 = mix(histM2, curLuma * curLuma, alpha);
  } else {
    // No usable history (first frame, chain break, rejected
    // sample): the current frame primes the history alone.
    newCount = 1.0;
    newColor = cur;
    newM1 = curLuma;
    newM2 = curLuma * curLuma;
  }

  if (uOutputMode < 0.5) {
    gl_FragColor = vec4(newColor, newCount);
  } else {
    // The stored depth is the CURRENT frame's view depth at
    // this pixel (the SVGF stage's reasoning, shared): on an
    // accepted sample the reprojected surface is by
    // construction the surface this pixel now shows, so next
    // frame's depth check compares like with like.
    gl_FragColor = vec4(newM1, newM2, viewDepth, 1.0);
  }
}
`;

/** Re-exported so the pass and the tests pin the same value
 *  the shader is fed with. */
export const TAA_MAX_SAMPLES = TEMPORAL_HISTORY_MAX_SAMPLES;
