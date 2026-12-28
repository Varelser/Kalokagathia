// Phase 19 stage 4 — Pyro volume raymarch shaders.
//
// The new render path for the Pyro grid's density field: a
// single box mesh over the grid domain, marched per fragment
// through the solver's scalar atlas (density .r / temperature
// .g) with Beer-Lambert accumulation. The atlas sampling and
// the world<->cell mapping are the solver's own shared chunks
// (PYRO_GRID_SAMPLING / PYRO_GRID_WORLD) — the solver files
// are NOT modified by this stage; this shader only reads the
// atlas the existing PyroGridFogFeed publishes.
//
// The accumulation structure follows VOLUMETRIC_FRAG
// (components/gpgpuShaderVolumes.ts) — ray interval, then
// alpha = 1 - exp(-sum sigma * segLen) front-to-back — with
// two changes the design requires: the interval is against
// the domain CUBE (not a sphere) and the density is sampled
// from the atlas (not the analytic exp(-d^2 * 4)). The CPU
// twins of both halves live in lib/pyroVolumeMath.ts (ray /
// accumulation) and lib/shadowOcclusion.ts
// (cubeSampleTransmittance, self-shadow march).
//
// Density normalisation: sigma = density * uPyroVolumeDensity
// / (2 * halfExtent), so a full domain crossing at density 1
// and scale 1 accumulates optical depth 1. The grid's raw
// density is unbounded (the fog path clamps it at 24); the
// march clamps each sample the same way before scaling.

import { PYRO_GRID_SAMPLING, PYRO_GRID_UNIFORMS, PYRO_GRID_WORLD } from './gpgpuShaderPyroGrid';
import { SCENE_DEPTH_GLSL } from '../lib/sceneDepth';

export const PYRO_VOLUME_VERT = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const PYRO_VOLUME_FRAG_STOCK = /* glsl */ `
precision highp float;
varying vec3 vWorldPos;
uniform sampler2D uPyroAtlas;
${PYRO_GRID_UNIFORMS}
${PYRO_GRID_SAMPLING}
${PYRO_GRID_WORLD}
uniform float uPyroVolumeDensity;
uniform float uPyroVolumeSteps;
uniform float uPyroVolumeShadowSteps;
uniform vec3 uPyroVolumeLightDir;
uniform float uPyroTempAmount;
// Phase + multi-scatter (Wave C, foundation item 7
// stage 2): the item-7 terms in their K7-2 decided product
// form. Both are exact identities at the keys' default 0
// (phase factor 1, multi-scatter gain 1), carried by the
// uniform values alone. The coefficient is provisional
// (stage 3 calibration, K7-4).
uniform float uPyroVolumePhaseG;
uniform float uPyroVolumeMultiScatter;
uniform float uPyroVolumeMultiScatterCoef;
uniform vec3 uColor;
uniform float uOpacity;
uniform sampler2D uSceneDepth;
uniform float uDepthReady;
uniform float uCamNear;
uniform float uCamFar;
uniform vec3 uCamForward;
uniform vec2 uResolution;
uniform sampler2D uBlueNoise;
uniform float uPyroFrame;
${SCENE_DEPTH_GLSL}

// Ray x domain-cube interval (slab method), the GLSL twin of
// rayBoxInterval in lib/pyroVolumeMath.ts. Returns
// vec2(t0, t1) with t0 clamped to 0 for an inside origin, or
// vec2(-1.0) on a miss.
vec2 pyroVolumeBoxInterval(vec3 ro, vec3 rd, vec3 center, float halfExtent) {
  vec3 bmin = center - vec3(halfExtent);
  vec3 bmax = center + vec3(halfExtent);
  vec3 inv = 1.0 / rd;
  vec3 ta = (bmin - ro) * inv;
  vec3 tb = (bmax - ro) * inv;
  vec3 tmin = min(ta, tb);
  vec3 tmax = max(ta, tb);
  float t0 = max(max(tmin.x, tmin.y), tmin.z);
  float t1 = min(min(tmax.x, tmax.y), tmax.z);
  if (t1 < max(t0, 0.0)) return vec2(-1.0);
  return vec2(max(t0, 0.0), t1);
}

// Temporal blue-noise jitter in [0, 1) (Wave C, foundation
// item 9 premise 1): the march phase samples the shared
// 128x128 void-and-cluster rank field (lib/blueNoise.ts,
// uploaded as uBlueNoise) at the per-frame rotated offset, so
// the phase rotates frame to frame and time-averaged renders
// converge instead of baking in one fixed pattern. The CPU
// twin is pyroVolumeJitter in lib/pyroVolumeMath.ts; both
// sides read the same bytes. The offset steps 37 / 31 are
// coprime with the field size 128 (full 128-frame period) and
// must stay in lockstep with blueNoiseFrameOffset in
// lib/blueNoise.ts. (37 + 31 is not a multiple of 128: the old
// 37 / 91 pair summed to exactly 128 and pinned the walk to
// one anti-diagonal — FIX-S8-NOISE.)
vec2 pyroBlueNoiseOffset(float frame) {
  float f = mod(frame, 128.0);
  return vec2(mod(f * 37.0, 128.0), mod(f * 31.0, 128.0));
}

float pyroVolumeJitter(vec2 fragCoord) {
  vec2 uv = (fragCoord + pyroBlueNoiseOffset(uPyroFrame)) / 128.0;
  return texture2D(uBlueNoise, uv).r;
}

// Henyey-Greenstein phase factor in the normalisation where
// g = 0 gives exactly 1 (Wave C, foundation item 7 stage 2):
// (1 - g^2) / (1 + g^2 - 2 g c)^1.5. The CPU twin is
// pyroPhaseHG in lib/pyroVolumeMath.ts; the expression exists
// once per side and the two are pinned against each other by
// scripts/wavec-ki7-shader-link.test.mjs. Applied to the
// light-dependent part of the sample colour only (the 0.35
// lift and the temperature term are direction-independent).
float kaloPhaseHG(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5);
}

float pyroVolumeDensityAt(vec3 worldPos) {
  vec3 cell = pyroCellOfWorld(worldPos);
  vec4 s = pyroSample(uPyroAtlas, cell);
  return min(s.r, 24.0) * pyroDomainFade(cell);
}

void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorldPos - cameraPosition);
  vec2 interval = pyroVolumeBoxInterval(ro, rd, uPyroGridBounds.xyz, uPyroGridBounds.w);
  if (interval.y < 0.0) discard;
  float t0 = interval.x;
  float t1 = interval.y;
  // Scene-depth clamp (Phase 16 depth base): when a depth
  // source is bound, the march stops at the first opaque
  // surface along the ray, so smoke never draws over geometry
  // in front of it. Unbound (the default) = no clamp, exactly
  // the un-occluded march.
  if (uDepthReady > 0.5) {
    vec2 depthUv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
    float rawDepth = texture2D(uSceneDepth, depthUv).x;
    float viewDepth = kaloViewDepthFromBuffer(rawDepth, uCamNear, uCamFar);
    float forward = max(dot(rd, uCamForward), 1e-4);
    t1 = min(t1, viewDepth / forward);
    if (t1 <= t0) discard;
  }
  int steps = int(clamp(uPyroVolumeSteps, 8.0, 64.0) + 0.5);
  float segLen = (t1 - t0) / float(steps);
  float norm = uPyroVolumeDensity / max(2.0 * uPyroGridBounds.w, 1e-4);
  float jitter = pyroVolumeJitter(gl_FragCoord.xy);
  int shadowSteps = int(clamp(uPyroVolumeShadowSteps, 0.0, 8.0) + 0.5);
  // Foundation item 7 (Wave C stage 2): the phase factor is a
  // per-fragment constant (the light is directional), evaluated
  // once here exactly as the CPU twin pyroVolumeShadeMarch
  // does; multiAcc accumulates the multi-scatter material in
  // the march below.
  float phaseHG = kaloPhaseHG(dot(rd, uPyroVolumeLightDir), uPyroVolumePhaseG);
  float multiAcc = 0.0;
  float transmittance = 1.0;
  vec3 colorAcc = vec3(0.0);
  for (int i = 0; i < 64; i++) {
    if (i >= steps) break;
    float t = t0 + (float(i) + jitter) * segLen;
    vec3 p = ro + rd * t;
    vec3 cell = pyroCellOfWorld(p);
    vec4 s = pyroSample(uPyroAtlas, cell);
    float fade = pyroDomainFade(cell);
    float dens = min(s.r, 24.0) * fade;
    if (dens > 0.001) {
      float shade = 1.0;
      // The raw light transmittance is kept as a variable
      // (Wave C, foundation item 7 stage 2): the shade mix
      // below consumes it, and so does the multi-scatter
      // accumulator. K7-6 branch extension: the secondary
      // march also runs when shadowSteps is 0 but the
      // multi-scatter strength is above 0 — at a fixed
      // 4-step sampling — while the shade mix still applies
      // the transmittance only in the self-shadow case, so
      // at the multi-scatter default 0 nothing changes.
      float lTrans = 1.0;
      int lightSteps = shadowSteps;
      if (lightSteps <= 0 && uPyroVolumeMultiScatter > 0.0) lightSteps = 4;
      if (lightSteps > 0) {
        // Self-shadow: secondary march toward the light over
        // the remaining in-box distance (cubeSampleTransmittance
        // twin in lib/shadowOcclusion.ts).
        vec2 lightInterval = pyroVolumeBoxInterval(p, uPyroVolumeLightDir, uPyroGridBounds.xyz, uPyroGridBounds.w);
        float lightLen = lightInterval.y > 0.0 ? lightInterval.y : 0.0;
        if (lightLen > 0.0) {
          float lSeg = lightLen / float(lightSteps);
          for (int j = 0; j < 8; j++) {
            if (j >= lightSteps) break;
            vec3 lp = p + uPyroVolumeLightDir * ((float(j) + 0.5) * lSeg);
            lTrans *= exp(-pyroVolumeDensityAt(lp) * norm * lSeg);
          }
          if (shadowSteps > 0) shade = mix(1.0, lTrans, 0.65);
        }
      }
      float a = 1.0 - exp(-dens * norm * segLen);
      // Item 7 (K7-2): the phase factor multiplies only the
      // light-dependent 0.65 * shade part; the 0.35 lift and
      // the temperature term stay direction-independent.
      vec3 sampleColor = uColor * (0.35 + 0.65 * shade * phaseHG)
        + uColor * min(s.g * fade, 3.0) * uPyroTempAmount;
      colorAcc += transmittance * a * sampleColor;
      // Item 7 (K7-2 b2): multi-scatter material, accumulated
      // with the transmittance of before this segment's
      // extinction update, exactly as the CPU twin does.
      if (uPyroVolumeMultiScatter > 0.0) {
        multiAcc += transmittance * dens * lTrans * segLen;
      }
      transmittance *= 1.0 - a;
      if (transmittance < 0.02) break; // early termination
    }
  }
  // Foundation item 7 (Wave C stage 2): multi-scatter gain on
  // the accumulated colour, before the alpha divide — the
  // isolated form L * (1 + strength * coef * albedo^2 *
  // multiAcc) with uColor standing in for the albedo per
  // component (K7-2 decision; flat left-to-right expression,
  // the same evaluation order as the CPU twin). The gain is
  // exactly 1 at strength 0; the coefficient is provisional
  // (stage 3 calibration, K7-4).
  if (uPyroVolumeMultiScatter > 0.0) {
    colorAcc *= vec3(1.0) + uPyroVolumeMultiScatter * uPyroVolumeMultiScatterCoef * uColor * uColor * multiAcc;
  }
  float alpha = 1.0 - transmittance;
  if (alpha <= 0.003) discard;
  vec3 color = colorAcc / max(alpha, 1e-4);
  gl_FragColor = vec4(color, alpha * uOpacity);
}
`;

const PYRO_VOLUME_GRAD_UNIFORM = /* glsl */ `uniform sampler2D uGradLut;
// Colour ramp expansion: the shared gradient LUT, driven
// by temperature (the volume path's driver is fixed to
// temperature, independent of the points driver key). The
// LUT input is the sample's temperature over the shader's
// own temperature saturation (3.0, the temperature term's
// clamp), so the ramp spans exactly the range the legacy
// temperature term saturates over. U7-5 stage 1 (#486,
// determination C-6) adds the burned-amount component
// (s.a) to the drive on the same saturation scale: while
// the species solver is off, s.a stays 0 by construction
// (the grid solver writes it on species steps only), so
// the drive falls back to temperature alone — exactly
// the pre-#486 form.
`;

const PYRO_VOLUME_SAMPLE_COLOR_STOCK = /* glsl */ `      vec3 sampleColor = uColor * (0.35 + 0.65 * shade * phaseHG)
        + uColor * min(s.g * fade, 3.0) * uPyroTempAmount;`;

const PYRO_VOLUME_SAMPLE_COLOR_GRAD = /* glsl */ `      vec3 pyroBase = texture2D(uGradLut, vec2(clamp((s.g + s.a) * fade / 3.0, 0.0, 1.0), 0.5)).rgb;
      vec3 sampleColor = pyroBase * (0.35 + 0.65 * shade * phaseHG)
        + uColor * min(s.g * fade, 3.0) * uPyroTempAmount;`;

/**
 * The volume fragment, stock or with the colour ramp
 * expansion (gradient LUT driven by temperature). The
 * variant replaces the flat base colour with the LUT
 * colour; the temperature-brightness term keeps the flat
 * colour's form. Off (the default) returns the stock
 * string byte-identically.
 *
 * Albedo variant (WC-KI9P2 SVGF2 — the SVGF second stage's
 * separation, premise #14): a second accumulator integrates
 * the march's base colour (uColor stock, the LUT colour in
 * the grad form) with the march's own weights
 * (transmittance × segment alpha — the shading factor and
 * the temperature emission are NOT part of the albedo), and
 * the output tail reads it in place of the colour, so the
 * fragment renders the volume's own albedo image
 * (albedoAcc / alpha, alpha · uOpacity). The march's
 * sampling is untouched, so the albedo image is the colour
 * march's exact per-pixel companion. Only the SVGF albedo
 * capture's private material ever builds this variant; off
 * (the default) returns the selected non-albedo string
 * byte-identically.
 */
export function buildPyroVolumeFrag(options?: { gradTemp?: boolean; albedo?: boolean }): string {
  let frag = PYRO_VOLUME_FRAG_STOCK;
  if (options?.gradTemp) {
    frag = frag
      .replace('uniform vec3 uColor;\n', 'uniform vec3 uColor;\n' + PYRO_VOLUME_GRAD_UNIFORM)
      .replace(PYRO_VOLUME_SAMPLE_COLOR_STOCK, PYRO_VOLUME_SAMPLE_COLOR_GRAD);
  }
  if (options?.albedo) {
    const baseExpr = options?.gradTemp ? 'pyroBase' : 'uColor';
    frag = frag
      .replace(
        '  vec3 colorAcc = vec3(0.0);\n',
        '  vec3 colorAcc = vec3(0.0);\n  vec3 albedoAcc = vec3(0.0);\n',
      )
      .replace(
        '      colorAcc += transmittance * a * sampleColor;\n',
        '      colorAcc += transmittance * a * sampleColor;\n'
        + `      albedoAcc += transmittance * a * ${baseExpr};\n`,
      )
      .replace(
        '  vec3 color = colorAcc / max(alpha, 1e-4);\n',
        '  vec3 color = albedoAcc / max(alpha, 1e-4);\n',
      );
  }
  return frag;
}

export const PYRO_VOLUME_FRAG = buildPyroVolumeFrag();
