// SVGF temporal denoise stage (Wave C, foundation item 9
// body — WC-KI9P2 remainder): the 'svgf' post stage. The
// volume march now emits intentionally noisy low-step frames
// (premise 1 rotated the march jitter per frame, so the noise
// is temporal), and this stage removes it in time, not in
// space: a temporal accumulation over the shared history base
// (lib/temporalHistory.ts) — reprojection by the previous
// camera + scene depth, particle velocity added where the
// velocity field has coverage, disocclusion rejection by
// depth disagreement, variance clamping of the history colour
// (the product form of the isolated scene's rejection: the
// premise check settled that the fixed luminance threshold is
// replaced by the variance-based form) — followed by a
// 3-iteration à-trous filter guided by the accumulated
// variance and the depth gradient.
//
// Scope of this unit: the accumulation target is the finished
// frame at the stage's position in the stack (after the
// volume composite, before bloom). The depth guide only
// reaches the surfaces the depth capture can see (the depth
// base's recorded precision wall — particles and volumes do
// not write depth), everywhere else the variance guide works
// alone.
//
// Second stage (WC-KI9P2 SVGF2): the à-trous filter gains
// the two recorded stage-2 guides — the splat-normal guide
// (lib/splatNormals.ts, derived from the splats' covariance
// minor axes) and the demodulated luminance guide (the
// volume's separated albedo, lib/svgfAlbedo.ts) — which
// extend edge-stopping into exactly the region the depth
// guide cannot reach. Both are guides only: the signal
// path and the accumulation below are unchanged from the
// first stage's passed form, and with no guide source
// published the à-trous weights reduce to the first
// stage's form exactly.
//
// LIVE ONLY, by construction (the deterministic renderer
// never runs the composer) — see lib/temporalHistory.ts.

import { SCENE_DEPTH_GLSL } from './sceneDepth';
import {
  TEMPORAL_HISTORY_GLSL,
  TEMPORAL_HISTORY_CLAMP_GAMMA,
  TEMPORAL_HISTORY_MAX_SAMPLES,
} from './temporalHistory';
import { SPLAT_NORMAL_GLSL } from './splatNormals';
import { SVGF_ALBEDO_GLSL } from './svgfAlbedo';

/** Relative depth disagreement beyond which a reprojected
 *  history sample is rejected as disoccluded / mismatched. */
export const SVGF_DEPTH_REJECT_REL = 0.05;

/** Absolute floor of the depth rejection tolerance (world
 *  units), so near geometry is not held to an impossibly
 *  tight relative bound. */
export const SVGF_DEPTH_REJECT_ABS = 0.01;

/** À-trous iterations (strides 1, 2, 4) — the isolated
 *  scene's verified core used the same 3 iterations. */
export const SVGF_ATROUS_ITERATIONS = 3;

/** Variance-guide strength of the à-trous luminance weight:
 *  w = exp(-|dL| / (PHI * sigma + eps)), sigma being the
 *  accumulated luminance standard deviation at the centre
 *  pixel. */
export const SVGF_ATROUS_PHI_LUMA = 1.0;

/** Depth-guide tolerance of the à-trous weight, relative to
 *  the centre pixel's view depth (with SVGF_DEPTH_REJECT_ABS
 *  as the absolute floor, shared with the rejection). */
export const SVGF_ATROUS_PHI_DEPTH_REL = 0.05;

/** Normal-guide exponent of the à-trous weight (second
 *  stage): w *= (1 − s) + s · pow(max(dot(n̂c, n̂n), 0), PHI)
 *  with s the weaker decoded anisotropy strength of the
 *  pair (lib/splatNormals.ts). 32 halves the weight at a
 *  ~12° plane change under full strength. */
export const SVGF_ATROUS_PHI_NORMAL = 32;

export interface SvgfSettings {
  enabled: boolean;
}

/** The settings are a single opt-in key (placement sheet,
 *  WC-KI9P2 remainder): enabled is a literal-true predicate,
 *  and every constant of the filter lives here / in
 *  lib/temporalHistory.ts as a named constant, not a key. */
export function resolveSvgfSettings(config: { postSvgfEnabled?: unknown }): SvgfSettings {
  return { enabled: config?.postSvgfEnabled === true };
}

/**
 * The stage predicate (postFxStack's activation rule, the
 * stack-wide "a stage exists only when it would change a
 * pixel"): literally enabled. Accumulation always changes
 * pixels while it stands, so no second term is needed (the
 * brush-accum / chroma-key form).
 */
export function svgfOn(config: { postSvgfEnabled?: unknown }): boolean {
  return resolveSvgfSettings(config).enabled;
}

// ---------------------------------------------------------------------------
// Accumulation (temporal) shader. One fragment, two output
// modes (uOutputMode 0 = colour + sample count, 1 = moments +
// view depth): both modes run the identical decision path
// over the identical inputs, so the accept / reject decision
// and the blend weight cannot diverge between the colour and
// the moments it describes.

export const SVGF_ACCUM_FRAG = /* glsl */ `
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
uniform float uClampGamma;
uniform float uDepthRejectRel;
uniform float uDepthRejectAbs;
varying vec2 vUv;
${SCENE_DEPTH_GLSL}
${TEMPORAL_HISTORY_GLSL}
void main() {
  vec3 cur = texture2D(tDiffuse, vUv).rgb;
  float curLuma = kaloTemporalLuminance(cur);
  float depth01 = uDepthReady > 0.5 ? texture2D(tDepth, vUv).r : 1.0;
  float viewDepth = kaloViewDepthFromBuffer(depth01, uNear, uFar);

  // Neighbourhood moments of the current frame (3x3), the
  // clamp box of the history colour.
  vec3 mu = vec3(0.0);
  vec3 sq = vec3(0.0);
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec3 s = texture2D(tDiffuse, vUv + vec2(float(dx), float(dy)) * uTexel).rgb;
      mu += s;
      sq += s * s;
    }
  }
  mu /= 9.0;
  sq /= 9.0;
  vec3 sigma = sqrt(max(sq - mu * mu, vec3(0.0)));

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
    vec3 clamped = kaloTemporalClampToBox(histColor, mu, sigma, uClampGamma);
    newCount = min(histCount + 1.0, uMaxSamples);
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
    // this pixel: on an accepted sample the reprojected
    // surface is by construction the surface this pixel now
    // shows, so next frame's depth check compares like with
    // like (its previous-frame view space is this frame's).
    gl_FragColor = vec4(newM1, newM2, viewDepth, 1.0);
  }
}
`;

// ---------------------------------------------------------------------------
// À-trous spatial filter: 3 iterations at strides 1 / 2 / 4
// with the SVGF edge-stopping weights — luminance difference
// weighted by the accumulated variance at the centre pixel,
// and the relative depth difference. With no depth source
// the depth weight is 1 and the variance guide works alone.
// Second stage (WC-KI9P2 SVGF2): two more guides, each with
// an explicit ready flag and a degrade-to-identity rule —
// the splat-normal weight (tNormal; 1 where either texel
// has no coverage) and the demodulated luminance guide
// (tAlbedo: the luminance difference is computed on the
// guide image g = F / mix(1, Av, coverage), so medium-
// colour steps stop stopping the filter while illumination
// steps still do). With neither source ready the filter is
// the first stage's form verbatim.

export const SVGF_ATROUS_FRAG = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tMoments;
uniform sampler2D tDepth;
uniform sampler2D tNormal;
uniform sampler2D tAlbedo;
uniform vec2 uTexel;
uniform float uStride;
uniform float uNear;
uniform float uFar;
uniform float uDepthReady;
uniform float uNormalReady;
uniform float uAlbedoReady;
uniform float uPhiLuma;
uniform float uPhiDepthRel;
uniform float uPhiDepthAbs;
uniform float uPhiNormal;
varying vec2 vUv;
${SCENE_DEPTH_GLSL}
${TEMPORAL_HISTORY_GLSL}
${SPLAT_NORMAL_GLSL}
${SVGF_ALBEDO_GLSL}
void main() {
  vec4 center = texture2D(tColor, vUv);
  vec3 c0 = center.rgb;
  float g0 = kaloTemporalLuminance(kaloSvgfDemodulatedGuide(c0, texture2D(tAlbedo, vUv), uAlbedoReady));
  vec4 nrm0 = texture2D(tNormal, vUv);
  vec4 mom = texture2D(tMoments, vUv);
  float sigma0 = sqrt(kaloTemporalMomentsVariance(mom.r, mom.g));
  float z0 = uDepthReady > 0.5
    ? kaloViewDepthFromBuffer(texture2D(tDepth, vUv).r, uNear, uFar)
    : 0.0;
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 offset = vec2(float(dx), float(dy)) * uStride * uTexel;
      vec3 cn = texture2D(tColor, vUv + offset).rgb;
      float kw = (dx == 0 ? 0.5 : 0.25) * (dy == 0 ? 0.5 : 0.25);
      float gn = kaloTemporalLuminance(kaloSvgfDemodulatedGuide(cn, texture2D(tAlbedo, vUv + offset), uAlbedoReady));
      float w = kw * exp(-abs(gn - g0) / (uPhiLuma * sigma0 + 0.0001));
      if (uNormalReady > 0.5) {
        w *= kaloSplatNormalWeight(nrm0, texture2D(tNormal, vUv + offset), uPhiNormal);
      }
      if (uDepthReady > 0.5) {
        float zn = kaloViewDepthFromBuffer(texture2D(tDepth, vUv + offset).r, uNear, uFar);
        w *= exp(-abs(zn - z0) / max(uPhiDepthRel * abs(z0), uPhiDepthAbs));
      }
      sum += cn * w;
      wsum += w;
    }
  }
  gl_FragColor = vec4(sum / max(wsum, 0.000001), center.a);
}
`;

/** Re-exported so the pass and the tests pin the same values
 *  the shaders are fed with. */
export const SVGF_MAX_SAMPLES = TEMPORAL_HISTORY_MAX_SAMPLES;
export const SVGF_CLAMP_GAMMA = TEMPORAL_HISTORY_CLAMP_GAMMA;
