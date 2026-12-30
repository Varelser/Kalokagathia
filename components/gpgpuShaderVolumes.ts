import {
  validateGeomCustomFragmentGlslCode,
  validateGeomCustomVertexGlslCode,
} from "../lib/geomCustomGlsl";
import { IBL_GLSL_HELPERS } from "../lib/iblGlsl";
import { LIGHT_SHADOW_GLSL } from "../lib/lightShadowMap";
import { ageFreeEvalGlsl, ageFreeIntegralGlsl } from "../lib/gpgpuAgeFreeCurves";
import { PBR_MATERIAL_GLSL, PBR_GEOM_APPLY_GLSL } from "../lib/gpgpuPbrMaterial";
import { GM_ASSIGN_GEOM, GM_ASSIGN_PBR, GM_FRAG_GEOM_UNIFORMS, GM_FRAG_VARYING, GM_VERT_UNIFORMS, GM_VERT_VARYING, gmRewriteFragment, gmRewritePbrChunk, gmVertCompute } from '../lib/gpgpuGroupMaterialGlsl';

// ── Volumetric sphere sprite vertex ──
// ── Volumetric sphere sprite vertex (builder form, Phase 30
// stage 3): the stock string is the builder with no options —
// the shadow variant splices the LIGHT_SHADOW_GLSL chunk + a
// varying + the factor compute at the sphere centre, mirroring
// the other receivers. Off assembles byte-identically.
export interface VolumetricShaderVariantOptions {
  shadowMap?: boolean;
}

const VOLUMETRIC_VERT_HEAD = /* glsl */ `
  precision highp float;
  attribute vec2 aTexCoord;
  uniform sampler2D uPosTex;
  uniform float uRadius;
  uniform float uRingOffsetZ;
  varying vec3 vWorldCenter;
  varying vec3 vQuadPos;
`;

const VOLUMETRIC_VERT_SHADOWMAP_VARYING = /* glsl */ `  varying float vShadowMapMul;
`;

const VOLUMETRIC_VERT_BODY_A = /* glsl */ `  void main() {
    vec3 center = texture2D(uPosTex, aTexCoord).xyz;
    center.z -= uRingOffsetZ;
    vWorldCenter = center;
`;

const VOLUMETRIC_VERT_SHADOWMAP_COMPUTE = /* glsl */ `    // True shadow map (Phase 30 stage 3): sample the
    // light-viewpoint depth at the sphere centre (after the
    // ring offset — the centre the quad is drawn around).
    vShadowMapMul = kaloShadowFactor(center);
`;

const VOLUMETRIC_VERT_BODY_B = /* glsl */ `    // Billboard: derive camera axes from cameraPosition
    vec3 toCamera = normalize(cameraPosition - center);
    vec3 up       = abs(toCamera.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 right    = normalize(cross(toCamera, up));
    up            = normalize(cross(right, toCamera));
    vec3 worldPos = center + (right * position.x + up * position.y) * uRadius;
    vQuadPos      = worldPos;
    gl_Position   = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export function buildVolumetricVert(options?: VolumetricShaderVariantOptions): string {
  const shadowMap = !!options?.shadowMap;
  return VOLUMETRIC_VERT_HEAD
    + (shadowMap ? VOLUMETRIC_VERT_SHADOWMAP_VARYING : '')
    + (shadowMap ? LIGHT_SHADOW_GLSL : '')
    + VOLUMETRIC_VERT_BODY_A
    + (shadowMap ? VOLUMETRIC_VERT_SHADOWMAP_COMPUTE : '')
    + VOLUMETRIC_VERT_BODY_B;
}

export const VOLUMETRIC_VERT = buildVolumetricVert();

export const VOLUMETRIC_VERT_PHASE30 = buildVolumetricVert({ shadowMap: true });


// ── Volumetric sphere sprite fragment (ray-marched density) ──
const VOLUMETRIC_FRAG_HEAD = /* glsl */ `
  precision highp float;
  uniform vec3  uColor;
  uniform float uRadius;
  uniform float uDensity;
  uniform float uOpacity;
  uniform float uSteps;
  // Fog self-shadow (Phase Z): secondary march from each sample
  // toward the Phase T light position through the same analytic
  // density — the GLSL twin of fogSampleTransmittance /
  // fogSelfShadowFactor in lib/shadowOcclusion.ts. Strength 0
  // skips the march entirely (legacy bit-identical).
  uniform float uFogSelfShadow;
  uniform float uFogShadowSteps;
  uniform vec3  uLightPos;
  // Fog phase + multi-scatter (Wave C, foundation item 7
  // stage 2): HG phase on each sample's weight and a WRITE
  // gain on the colour — the GLSL side of fogVolumeMarch in
  // lib/shadowOcclusion.ts. Both terms are exact identities
  // at the keys' default 0 (phase factor 1, gain 1), carried
  // by the uniform values alone; the coefficient is
  // provisional (stage 3 calibrates the fog side
  // independently, K7-4).
  uniform float uFogPhaseG;
  uniform float uFogMultiScatter;
  uniform float uFogMultiScatterCoef;
  // Henyey-Greenstein phase factor, normalised so g = 0 is
  // exactly 1. The expression exists once per side; the CPU
  // twin is pyroPhaseHG in lib/pyroVolumeMath.ts, re-exported
  // as fogPhaseHG in lib/shadowOcclusion.ts.
  float kaloPhaseHG(float cosTheta, float g) {
    float g2 = g * g;
    return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5);
  }
  varying vec3 vWorldCenter;
  varying vec3 vQuadPos;
`;

const VOLUMETRIC_FRAG_SHADOWMAP_VARYING = /* glsl */ `  varying float vShadowMapMul;
  uniform float uShadowMapStrength;
`;

const VOLUMETRIC_FRAG_BODY_A = /* glsl */ `  void main() {
    vec3 rayDir = normalize(vQuadPos - cameraPosition);
    vec3 oc = cameraPosition - vWorldCenter;
    float b    = dot(oc, rayDir);
    float c    = dot(oc, oc) - uRadius * uRadius;
    float disc = b * b - c;
    if (disc < 0.0) discard;
    float sqrtD = sqrt(disc);
    float t0 = max(-b - sqrtD, 0.0);
    float t1 = -b + sqrtD;
    if (t1 < 0.0) discard;
    int nSteps   = int(uSteps);
    float segLen = (t1 - t0) / uSteps;
    float accumulated = 0.0;
    for (int i = 0; i < 32; i++) {
      if (i >= nSteps) break;
      float t   = t0 + (float(i) + 0.5) * segLen;
      vec3 p    = cameraPosition + rayDir * t;
      float d   = length(p - vWorldCenter) / uRadius;
      float w   = exp(-d * d * 4.0);
      // Per-sample direction to the (point) light: the
      // self-shadow march below consumes it, and so does the
      // item-7 phase factor after it — the twin fogVolumeMarch
      // applies them in this order (shadow factor, then phase).
      vec3 toLightW = uLightPos - p;
      float ll = length(toLightW);
      vec3 toLight = ll > 0.0001 ? toLightW / ll : vec3(0.0, 1.0, 0.0);
      if (uFogSelfShadow > 0.0) {
        vec3 sampleN = (p - vWorldCenter) / uRadius;
        int nShadow = int(uFogShadowSteps);
        float seg2 = 1.0 / uFogShadowSteps;
        float acc2 = 0.0;
        for (int j = 0; j < 16; j++) {
          if (j >= nShadow) break;
          vec3 q = sampleN + toLight * ((float(j) + 0.5) * seg2);
          acc2 += exp(-dot(q, q) * 4.0) * seg2;
        }
        float tr = exp(-acc2 * uDensity);
        float mixed = mix(1.0, tr, min(uFogSelfShadow, 1.0));
        float factor = uFogSelfShadow > 1.0 ? mixed * pow(tr, uFogSelfShadow - 1.0) : mixed;
        w *= factor;
      }
      // Foundation item 7 (Wave C stage 2): HG phase on the
      // sample weight. w is both the source term and the
      // extinction of this shader, so the phase modulates
      // alpha as well as brightness (the approximation the
      // K7-2 material records). Exactly 1 at g = 0.
      w *= kaloPhaseHG(dot(rayDir, toLight), uFogPhaseG);
      accumulated += w * segLen;
    }
    float fogBody = 1.0 - exp(-accumulated * uDensity);
    float alpha = fogBody * uOpacity;
    if (alpha < 0.005) discard;
    // Foundation item 7 (Wave C stage 2): multi-scatter WRITE
    // gain (twin fogVolumeMarch): colour only, alpha is not
    // touched. Exactly 1 at strength 0.
    float fogMsGain = 1.0 + uFogMultiScatter * uFogMultiScatterCoef * fogBody;
`;

const VOLUMETRIC_FRAG_WRITE = /* glsl */ `    gl_FragColor = vec4(uColor * fogMsGain, alpha);
`;

const VOLUMETRIC_FRAG_SHADOWMAP_WRITE = /* glsl */ `    // True shadow map (Phase 30 stage 3): the centre's shadow
    // factor scales the colour, like the other receivers.
    vec3 volCol = uColor * mix(1.0, vShadowMapMul, uShadowMapStrength);
    // Foundation item 7 (Wave C stage 2): the multi-scatter
    // WRITE gain composes on top (exactly 1 at strength 0).
    volCol *= fogMsGain;
    gl_FragColor = vec4(volCol, alpha);
`;

const VOLUMETRIC_FRAG_BODY_B = /* glsl */ `  }
`;

export function buildVolumetricFrag(options?: VolumetricShaderVariantOptions): string {
  const shadowMap = !!options?.shadowMap;
  return VOLUMETRIC_FRAG_HEAD
    + (shadowMap ? VOLUMETRIC_FRAG_SHADOWMAP_VARYING : '')
    + VOLUMETRIC_FRAG_BODY_A
    + (shadowMap ? VOLUMETRIC_FRAG_SHADOWMAP_WRITE : VOLUMETRIC_FRAG_WRITE)
    + VOLUMETRIC_FRAG_BODY_B;
}

export const VOLUMETRIC_FRAG = buildVolumetricFrag();

export const VOLUMETRIC_FRAG_PHASE30 = buildVolumetricFrag({ shadowMap: true });


// ── Instanced geometry vertex ──
const GEOM_VERT_HEAD = /* glsl */ `
  precision highp float;
  attribute vec2 aTexCoord;
  uniform sampler2D uPosTex;
  uniform sampler2D uVelTex;
  uniform float uRingOffsetZ;
  uniform float uGeomScale;
  uniform float uVelocityAlign;
  uniform float uTime;
  uniform float uSpinSpeed;
  // Spin random range (Phase AH): per-instance speed multiplier in
  // [1 - r, 1 + r] from a second texel hash. 0 = multiplier exactly
  // 1 (the hash is skipped), so the default spin is bit-identical.
  // TS twin: lib/gpgpuSpinRandom.ts.
  uniform float uSpinRandom;
  uniform float uMeshStretch;
  // Rotation over Lifetime (Phase AC): the age curve multiplies
  // the spin RATE; the angle is the curve's closed-form integral
  // over the particle's age (see kaloCurveIntegral5 below and the
  // TS twin integrateAgeCurve in lib/ageCurve.ts). The passes
  // suppress an all-ones curve, so a flat curve is the legacy spin.
  uniform bool  uAgeEnabled;
  uniform float uAgeMax;
  uniform bool  uAgeCurveRotationEnabled;
  uniform float uAgeCurveRotation[5];
  // Density compensation (Phase DN, DA6): same formula as the
  // points draw; the per-instance pixel size is estimated from
  // the projected scale (see estimateSolidSizePx in
  // lib/densityComp.ts). Disabled yields exactly 1.0.
  uniform bool  uDensityCompEnabled;
  uniform float uDensityTarget;
  uniform float uDensityCount;
  uniform vec2  uViewportSizePx;
`;
const GEOM_VERT_CRACK_UNIFORMS = /* glsl */ `  // Vellum crack visualisation (Phase 19 stage 3): same flag
  // rule as the points draw — dead-link texels darken. Off
  // (default) leaves vCrack at exactly 0.
  uniform bool  uVellumCrackEnabled;
  uniform sampler2D uVellumStateTex;
  uniform int   uVellumMode;
  uniform float uTexSizeF;
`;
const GEOM_VERT_MID_A = /* glsl */ `  varying vec3 vNormal;
  varying float vDensityMul;
`;
const GEOM_VERT_CRACK_VARYING = /* glsl */ `  varying float vCrack;
`;
const GEOM_VERT_SHADOWMAP_VARYING = /* glsl */ `  // True shadow map (Phase 24, wiring stage 3): the raw
  // light-viewpoint depth factor at the instance vertex's
  // world position (1 = lit, also 1 while the capture is not
  // ready or the vertex is outside the shadow frustum). The
  // fragment mixes it in by the shadow-map strength.
  varying float vShadowMapMul;
`;
const GEOM_VERT_MID_B = /* glsl */ `  // Image-based lighting (Phase AL): world-space normal / position
  // for the equirect sampling in GEOM_FRAG. Written always, read
  // only inside the IBL branch, so the legacy look is untouched.
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  // Closed-form integral of the 5-point age curve from 0 to t
  // (trapezoids + the exact quadratic on the partial segment).
  float kaloCurveIntegral5(float t, float p0, float p1, float p2, float p3, float p4) {
    float x = clamp(t, 0.0, 1.0);
    float h = 0.25;
    float a0 = h * (p0 + p1) * 0.5;
    float a1 = h * (p1 + p2) * 0.5;
    float a2 = h * (p2 + p3) * 0.5;
    if (x <= h) { float f = x / h; return h * (p0 * f + (p1 - p0) * f * f * 0.5); }
    if (x <= 2.0 * h) { float f = (x - h) / h; return a0 + h * (p1 * f + (p2 - p1) * f * f * 0.5); }
    if (x <= 3.0 * h) { float f = (x - 2.0 * h) / h; return a0 + a1 + h * (p2 * f + (p3 - p2) * f * f * 0.5); }
    float f = (x - 3.0 * h) / h;
    return a0 + a1 + a2 + h * (p3 * f + (p4 - p3) * f * f * 0.5);
  }
  // The plain 5-point curve value (same blend as everywhere else).
  float kaloEvalCurve5(float t, float p0, float p1, float p2, float p3, float p4) {
    float x = clamp(t, 0.0, 1.0) * 4.0;
    float v = p0;
    v = mix(v, p1, clamp(x, 0.0, 1.0));
    v = mix(v, p2, clamp(x - 1.0, 0.0, 1.0));
    v = mix(v, p3, clamp(x - 2.0, 0.0, 1.0));
    v = mix(v, p4, clamp(x - 3.0, 0.0, 1.0));
    return v;
  }

  mat3 lookRot(vec3 dir) {
    vec3 up = abs(dir.y) < 0.99 ? vec3(0,1,0) : vec3(1,0,0);
    vec3 r  = normalize(cross(dir, up));
    vec3 u  = cross(r, dir);
    return mat3(r, u, dir);
  }

  mat3 rotYMat(float a) {
    float c = cos(a);
    float s = sin(a);
    return mat3(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c);
  }

  void main() {
    vec3 instancePos = texture2D(uPosTex, aTexCoord).xyz;
    instancePos.z -= uRingOffsetZ;
    vec3 vel         = texture2D(uVelTex, aTexCoord).xyz;
    float spd = length(vel);
    // Self-rotation (Kinetix integration B1b): each instance spins
    // around its local Y with a per-instance phase so the swarm does
    // not rotate in lockstep. spinSpeed == 0 yields angle 0 exactly,
    // i.e. the legacy un-rotated geometry.
    vec3 phaseP3 = fract(vec3(aTexCoord.x * 127.1 + aTexCoord.y * 311.7) * vec3(0.1031, 0.1030, 0.0973));
    phaseP3 += dot(phaseP3, phaseP3.yxz + 33.33);
    float phase = fract((phaseP3.x + phaseP3.y) * phaseP3.z);
    // Spin random range (Phase AH): fold the per-instance
    // multiplier into the speed once, so the plain path and the
    // age-curve integral path below both consume the same
    // effective speed. uSpinRandom == 0 keeps effSpin == uSpinSpeed
    // exactly (multiplier branch skipped).
    float effSpin = uSpinSpeed;
    if (uSpinRandom > 0.0) {
      vec3 spinP3 = fract(vec3((aTexCoord.x + 19.19) * 127.1 + (aTexCoord.y + 7.77) * 311.7) * vec3(0.1031, 0.1030, 0.0973));
      spinP3 += dot(spinP3, spinP3.yxz + 33.33);
      float spinHash2 = fract((spinP3.x + spinP3.y) * spinP3.z);
      effSpin = uSpinSpeed * mix(1.0 - uSpinRandom, 1.0 + uSpinRandom, spinHash2);
    }
    float spinAng = effSpin == 0.0 ? 0.0 : uTime * effSpin + phase * 6.2831853;
    if (effSpin != 0.0 && uAgeCurveRotationEnabled) {
      if (uAgeEnabled) {
        // Integrate the rate over the particle's own age: the
        // angle is spinSpeed × [ageMax × C(age/ageMax)] plus the
        // tail beyond max age at the final point's rate. A forced
        // age reset (kill/respawn) restarts the angle — the spin
        // phase jumps there, by design of an age-driven rate.
        float ageSec = texture2D(uPosTex, aTexCoord).w;
        float ageMax = max(uAgeMax, 0.001);
        float whole = ageMax * kaloCurveIntegral5(1.0, uAgeCurveRotation[0], uAgeCurveRotation[1], uAgeCurveRotation[2], uAgeCurveRotation[3], uAgeCurveRotation[4]);
        float integ = ageSec <= ageMax
          ? ageMax * kaloCurveIntegral5(ageSec / ageMax, uAgeCurveRotation[0], uAgeCurveRotation[1], uAgeCurveRotation[2], uAgeCurveRotation[3], uAgeCurveRotation[4])
          : whole + (ageSec - ageMax) * uAgeCurveRotation[4];
        spinAng = effSpin * integ + phase * 6.2831853;
      } else {
        // Age tracking off: the midpoint value as a constant rate
        // multiplier (the points shader's 0.5 convention).
        spinAng = uTime * effSpin * kaloEvalCurve5(0.5, uAgeCurveRotation[0], uAgeCurveRotation[1], uAgeCurveRotation[2], uAgeCurveRotation[3], uAgeCurveRotation[4]) + phase * 6.2831853;
      }
    }
    mat3 spin = rotYMat(spinAng);
    // Velocity stretch (meshStretch, B1b): elongates the geometry
    // along its local Z (the axis velocity alignment points along the
    // velocity) in proportion to speed. 0 disables it entirely.
    vec3 scaled = position * uGeomScale;
    if (uMeshStretch > 0.001) {
      scaled.z *= 1.0 + min(spd * 0.02, 3.0) * uMeshStretch;
    }
    mat3 rot = mat3(1.0);
    if (uVelocityAlign > 0.5 || uMeshStretch > 0.001) {
      if (spd > 0.01) rot = lookRot(vel / spd);
    }
    mat3 totalRot = rot * spin;
    vec3 local = totalRot * scaled;
    vNormal = normalize(normalMatrix * totalRot * normal);
    vWorldNormal = totalRot * normal;
    vWorldPos = instancePos + local;
    // Density compensation (Phase DN): projected pixel diameter
    // of the instance. pixels-per-world-unit comes from the
    // projection matrix (m[1][1] = 1/tan(fov/2)); the world
    // diameter is uGeomScale (base geometries are ~unit size).
    if (uDensityCompEnabled) {
      vec4 mvC = modelViewMatrix * vec4(instancePos, 1.0);
      float distC = max(-mvC.z, 0.001);
      float sizePx = uGeomScale * (uViewportSizePx.y * 0.5 * projectionMatrix[1][1] / distC);
      sizePx = max(sizePx, 0.001);
      vDensityMul = clamp(uDensityTarget * (uViewportSizePx.x * uViewportSizePx.y) / (max(uDensityCount, 1.0) * sizePx * sizePx), 0.0, 1.0);
    } else {
      vDensityMul = 1.0;
    }
`;
const GEOM_VERT_CRACK_COMPUTE = /* glsl */ `    vCrack = 0.0;
    if (uVellumCrackEnabled) {
      vec2 tc = floor(aTexCoord * uTexSizeF);
      float dead = 0.0;
      dead = max(dead, 1.0 - texture2D(uVellumStateTex, aTexCoord).r);
      dead = max(dead, 1.0 - texture2D(uVellumStateTex, aTexCoord).g);
      vec2 leftUv = (tc + vec2(-1.0, 0.0) + 0.5) / uTexSizeF;
      vec2 downUv = (tc + vec2(0.0, -1.0) + 0.5) / uTexSizeF;
      if (uVellumMode == 1) leftUv.x = fract(leftUv.x);
      if (tc.x > 0.5 || uVellumMode == 1) dead = max(dead, 1.0 - texture2D(uVellumStateTex, leftUv).r);
      if (tc.y > 0.5) dead = max(dead, 1.0 - texture2D(uVellumStateTex, downUv).g);
      vCrack = dead;
    }
`;
const GEOM_VERT_SHADOWMAP_COMPUTE = /* glsl */ `    // True shadow map (Phase 24, wiring stage 3): sample the
    // light-viewpoint depth at vWorldPos as the mid chunk
    // left it — a custom vertex snippet spliced at the seam
    // inside the mid chunk moves vWorldPos first, so the
    // sampled position follows the drawn surface.
    vShadowMapMul = kaloShadowFactor(vWorldPos);
`;
const GEOM_VERT_TAIL = /* glsl */ `    gl_Position = projectionMatrix * modelViewMatrix * vec4(instancePos + local, 1.0);
  }
`;

// ── Phase 19 gate fix: string-level shader variants ──
// On the target GPU, ANY code-text change in these shaders
// breaks bit-identity with v2.00 — even code gated off by a
// false uniform (measured, see PHASE19_GATE_DIAGNOSIS). The
// Phase 19 additions therefore sit behind builder options:
// the default exports below are byte-identical to v2.00 and
// the *_PHASE19 exports are byte-identical to the Phase 19
// strings (both pinned by scripts/phase18-shader-hash.mjs).
const GEOM_VERT_SPIN_UNIFORMS = /* glsl */ `  // Spin channel (Grammar 2.0 stage 2, B3): the accumulated
  // angle state texture (components/gpgpuSpinPass.ts); its
  // .x replaces the analytic spin angle below while the
  // channel stands.
  uniform sampler2D uSpinTex;
`;
const GEOM_VERT_ORIENT_UNIFORMS = /* glsl */ `  // Orientation channel (Limit plan stage 4, S2): the
  // accumulated quaternion posture texture
  // (components/gpgpuOrientPass.ts), composed innermost
  // below. kaloQuatMat3 is term for term with quatToMat3Columns
  // in lib/gpgpuOrient.ts (GLSL mat3 constructor order =
  // column-major: the three columns of the rotation matrix).
  uniform sampler2D uOrientTex;
  mat3 kaloQuatMat3(vec4 q) {
    float x = q.x;
    float y = q.y;
    float z = q.z;
    float w = q.w;
    return mat3(
      1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + z * w), 2.0 * (x * z - y * w),
      2.0 * (x * y - z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + x * w),
      2.0 * (x * z + y * w), 2.0 * (y * z - x * w), 1.0 - 2.0 * (x * x + y * y));
  }
`;
// The total-rotation composition line in GEOM_VERT_MID_B:
// the orient splice extends it in place, after the legacy
// align / spin terms have been computed.
const GEOM_VERT_TOTALROT_ANCHOR = /* glsl */ `    mat3 totalRot = rot * spin;`;
const GEOM_VERT_TOTALROT_ORIENT = /* glsl */ `    mat3 totalRot = rot * spin;
    // Orientation channel (S2): the accumulated posture
    // composes innermost (align ∘ spin ∘ orient), so the
    // posture tumbles the base geometry in instance space
    // before the legacy spin and velocity alignment act.
    totalRot = totalRot * kaloQuatMat3(texture2D(uOrientTex, aTexCoord));`;
// The analytic angle's last consumer line in GEOM_VERT_MID_B:
// the override is spliced in directly in front of it, after
// every analytic term (plain / age-curve) has been computed.
const GEOM_VERT_SPIN_ANCHOR = /* glsl */ `    mat3 spin = rotYMat(spinAng);`;
const GEOM_VERT_SPIN_OVERRIDE = /* glsl */ `    // Spin channel (B3): the accumulated state replaces the
    // analytic angle (the state was initialised from the
    // same phase hash, so the replacement is continuous with
    // the legacy distribution of angles).
    spinAng = texture2D(uSpinTex, aTexCoord).x;
    mat3 spin = rotYMat(spinAng);`;

export interface GeomShaderVariantOptions {
  vellumCrack?: boolean;
  /** True shadow map (Phase 24, wiring stage 3): splices the
   *  LIGHT_SHADOW_GLSL chunk (lib/lightShadowMap.ts) into the
   *  vertex, computes kaloShadowFactor(vWorldPos) there and
   *  passes it to the fragment as vShadowMapMul, which mixes
   *  it in by uShadowMapStrength. Off (the default) assembles
   *  the Phase 19 strings byte-identically — the chunk is
   *  never part of the stock strings. */
  shadowMap?: boolean;
  /** Spin channel (Grammar 2.0 stage 2, B3): splices the
   *  spin state texture uniform into the vertex and overrides
   *  the analytic spin angle with the accumulated state. Off
   *  (the default) assembles the stock strings
   *  byte-identically — no uSpinTex uniform appears. */
  spinChannel?: boolean;
  /** Orientation channel (Limit plan stage 4, S2): splices
   *  the posture state texture uniform + the quaternion
   *  matrix helper into the vertex and composes the posture
   *  innermost — totalRot = velocityAlign ∘ spin ∘ orient —
   *  so the legacy terms keep their exact meaning and an
   *  identity posture is an exact no-op. Off (the default)
   *  assembles the stock strings byte-identically — no
   *  uOrientTex uniform appears. */
  orientChannel?: boolean;
  /** Age free curve, rotation (Grammar 2.0 stage 2, B4):
   *  splices the rotation target's free-curve uniform set +
   *  evaluation / integral functions into the vertex and
   *  replaces the 5-point evaluations (integral, midpoint
   *  value and the beyond-max-age tail rate) with the free
   *  ones. Off (the default) assembles the stock strings
   *  byte-identically — no FreeT/FreeV uniform appears. */
  ageFreeRotation?: boolean;
  /** Opacity map (WP27): declares uOpacityMap and multiplies
   *  the final alpha by the map's luminance at the world XY
   *  projection. Off (the default) assembles the stock string
   *  byte-identically. */
  opacityMap?: boolean;
  /** PBR material (PBR-1): splices the Principled BSDF core
   *  (lib/gpgpuPbrMaterial.ts) into the fragment and shades
   *  the interpolated surface normal with it right after
   *  GEOM_FRAG_MID, replacing the stock colour sum (the
   *  crack / shadow-map / opacity stages still apply after).
   *  Stands only while pbrGeometryActive(config); off (the
   *  default) assembles the stock strings byte-identically. */
  pbr?: boolean;
  /** Group materials (PM-G): see the draw shader's
   *  option of the same name. Off (the default) assembles
   *  the stock strings byte-identically. */
  groupMaterials?: boolean;
  /** Textured polygon (U7-7 M stage 2): the plate's own UV
   *  attribute travels to the fragment, where the sprite image
   *  supplies the surface colour (colour master on) or the
   *  luminance (off) and the alpha; the solids' lighting then
   *  acts on that colour. Instances without the plate attribute
   *  keep the plain colour. Off (the default) assembles the
   *  stock strings byte-identically. */
  texturedPlate?: boolean;
}

const GEOM_VERT_PLATE_DECL = /* glsl */ `  // Textured polygon (U7-7 M stage 2): (u, v, 1) on the plate,
  // (0, 0, 0) on every other base geometry.
  attribute vec3 aPlateUv;
  varying vec3 vPlateUv;
`;
// lookRot() builds a left-handed basis (right x up = -dir), so
// a velocity-aligned instance is mirrored. The untextured solids
// do not show it; an image would read reversed from its front.
// The u axis follows the basis' handedness, so the image reads
// correctly from the side the normal points to and mirrored from
// the back, with and without velocity alignment.
const GEOM_VERT_PLATE_COMPUTE = /* glsl */ `    vPlateUv = aPlateUv;
    if (dot(cross(totalRot[0], totalRot[1]), totalRot[2]) < 0.0) vPlateUv.x = 1.0 - vPlateUv.x;
`;

const GEOM_AGE_CURVE5_INTEGRAL_WHOLE_CALL = /* glsl */ `kaloCurveIntegral5(1.0, uAgeCurveRotation[0], uAgeCurveRotation[1], uAgeCurveRotation[2], uAgeCurveRotation[3], uAgeCurveRotation[4])`;
const GEOM_AGE_FREE_INTEGRAL_WHOLE_CALL = /* glsl */ `kaloAgeFreeIntegralRotation(1.0)`;
const GEOM_AGE_CURVE5_INTEGRAL_PART_CALL = /* glsl */ `kaloCurveIntegral5(ageSec / ageMax, uAgeCurveRotation[0], uAgeCurveRotation[1], uAgeCurveRotation[2], uAgeCurveRotation[3], uAgeCurveRotation[4])`;
const GEOM_AGE_FREE_INTEGRAL_PART_CALL = /* glsl */ `kaloAgeFreeIntegralRotation(ageSec / ageMax)`;
const GEOM_AGE_CURVE5_MID_CALL = /* glsl */ `kaloEvalCurve5(0.5, uAgeCurveRotation[0], uAgeCurveRotation[1], uAgeCurveRotation[2], uAgeCurveRotation[3], uAgeCurveRotation[4])`;
const GEOM_AGE_FREE_MID_CALL = /* glsl */ `kaloEvalAgeFreeRotation(0.5)`;
const GEOM_AGE_CURVE5_TAIL_CALL = /* glsl */ `(ageSec - ageMax) * uAgeCurveRotation[4]`;
const GEOM_AGE_FREE_TAIL_CALL = /* glsl */ `(ageSec - ageMax) * kaloEvalAgeFreeRotation(1.0)`;

export function buildGeomVertShader(options?: GeomShaderVariantOptions): string {
  const crack = !!options?.vellumCrack;
  const shadowMap = !!options?.shadowMap;
  const spinChannel = !!options?.spinChannel;
  const orientChannel = !!options?.orientChannel;
  const ageFreeRotation = !!options?.ageFreeRotation;
  const texturedPlate = !!options?.texturedPlate;
  const gm = !!options?.groupMaterials;
  let midB = spinChannel
    ? GEOM_VERT_MID_B.replace(GEOM_VERT_SPIN_ANCHOR, GEOM_VERT_SPIN_OVERRIDE)
    : GEOM_VERT_MID_B;
  if (orientChannel) {
    midB = midB.replace(GEOM_VERT_TOTALROT_ANCHOR, GEOM_VERT_TOTALROT_ORIENT);
  }
  if (ageFreeRotation) {
    midB = midB
      .replace(GEOM_AGE_CURVE5_INTEGRAL_WHOLE_CALL, GEOM_AGE_FREE_INTEGRAL_WHOLE_CALL)
      .replace(GEOM_AGE_CURVE5_INTEGRAL_PART_CALL, GEOM_AGE_FREE_INTEGRAL_PART_CALL)
      .replace(GEOM_AGE_CURVE5_MID_CALL, GEOM_AGE_FREE_MID_CALL)
      .replace(GEOM_AGE_CURVE5_TAIL_CALL, GEOM_AGE_FREE_TAIL_CALL);
  }
  return GEOM_VERT_HEAD
    + (gm ? GM_VERT_UNIFORMS : '')
    + (crack ? GEOM_VERT_CRACK_UNIFORMS : '')
    + (spinChannel ? GEOM_VERT_SPIN_UNIFORMS : '')
    + (orientChannel ? GEOM_VERT_ORIENT_UNIFORMS : '')
    + (ageFreeRotation ? ageFreeEvalGlsl('rotation') + ageFreeIntegralGlsl('rotation') : '')
    + GEOM_VERT_MID_A
    + (texturedPlate ? GEOM_VERT_PLATE_DECL : '')
    + (gm ? GM_VERT_VARYING : '')
    + (crack ? GEOM_VERT_CRACK_VARYING : '')
    + (shadowMap ? GEOM_VERT_SHADOWMAP_VARYING : '')
    + (shadowMap ? LIGHT_SHADOW_GLSL : '')
    + midB
    + (texturedPlate ? GEOM_VERT_PLATE_COMPUTE : '')
    + (crack ? GEOM_VERT_CRACK_COMPUTE : '')
    + (gm ? gmVertCompute('aTexCoord') : '')
    + (shadowMap ? GEOM_VERT_SHADOWMAP_COMPUTE : '')
    + GEOM_VERT_TAIL;
}

export const GEOM_VERT = buildGeomVertShader();
export const GEOM_VERT_PHASE19 = buildGeomVertShader({ vellumCrack: true });
export const GEOM_VERT_PHASE24 = buildGeomVertShader({ shadowMap: true });

// ── Instanced geometry fragment (Lambert + specular) ──
const GEOM_FRAG_HEAD = /* glsl */ `
  precision highp float;
  uniform vec3  uColor;
  uniform float uOpacity;
  uniform float uEnvReflect;
  // Image-based lighting (Phase AL): equirect environment sampled
  // as diffuse + reflection light. Single-tap approximation (no
  // roughness mip chain — recorded in the phase report). The
  // direction -> UV mapping is the three.js equirect convention,
  // TS twin equirectUvForDirection in lib/iblEnvironment.ts.
  uniform sampler2D uIblMap;
  uniform float uIblIntensity;
  uniform float uIblYaw;
  // PBR grammar (Phase 16 stage 2): F0 / specular width only.
  // Defaults uMetalness 0 / uRoughness 1 take the legacy fallback
  // branch below and reproduce pow(ndh, 24) * 0.35 exactly.
  // TS twin: geomSpecular in lib/materialGrammar.ts.
  uniform float uMetalness;
  uniform float uRoughness;
  varying vec3 vNormal;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vDensityMul;
`;
const GEOM_FRAG_CRACK_VARYING = /* glsl */ `  varying float vCrack;
`;
const GEOM_FRAG_SHADOWMAP_VARYING = /* glsl */ `  // True shadow map (Phase 24, wiring stage 3): the vertex
  // factor (lib/lightShadowMap.ts kaloShadowFactor) and the
  // strength it is mixed by. The remaining shadow-map
  // uniforms live in the vertex only (the factor is computed
  // there); this stage declares just what the apply below
  // consumes.
  varying float vShadowMapMul;
  uniform float uShadowMapStrength;
`;
const GEOM_FRAG_MID = IBL_GLSL_HELPERS + /* glsl */ `
  void main() {
    vec3 N = normalize(vNormal);
    vec3 L = normalize(vec3(0.5, 1.0, 0.8));
    float diff = max(0.0, dot(N, L)) * 0.7 + 0.3;
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 H = normalize(L + V);
    float ndh = max(0.0, dot(N, H));
    vec3 col;
    if (uMetalness <= 0.001 && uRoughness >= 0.999) {
      // Legacy fallback (defaults): bit-identical v1.97.0 specular.
      float spec = pow(ndh, 24.0) * 0.35;
      col = uColor * diff + spec;
    } else {
      vec3 F0 = mix(vec3(0.04), uColor, clamp(uMetalness, 0.0, 1.0));
      float r = clamp(uRoughness, 0.05, 1.0);
      float specExp = min(24.0 / (r * r), 256.0);
      vec3 specCol = pow(ndh, specExp) * 0.35 * (F0 / 0.04);
      col = uColor * diff + specCol;
    }
    // Procedural environment reflection (Kinetix integration B1b):
    // approximates the PMREM environment that gives Kinetix's
    // 'crystal' geometry its look — a vertical gradient environment
    // weighted by fresnel, so silhouette faces pick up bright rims.
    // uEnvReflect == 0 (default) keeps the legacy Lambert look exactly.
    if (uEnvReflect > 0.001) {
      float fres = pow(1.0 - abs(dot(N, V)), 3.0);
      float envGrad = 0.5 + 0.5 * N.y;
      vec3 envCol = mix(vec3(0.04, 0.05, 0.07), vec3(1.0), envGrad);
      col += uEnvReflect * envCol * (0.2 + 0.8 * fres);
    }
    // Image-based lighting (Phase AL): the actual background —
    // equirect image, or the horizon gradient baked as an equirect
    // — sampled by the world normal (diffuse) and the view
    // reflection (fresnel-weighted). uIblIntensity == 0 (default)
    // skips the branch entirely: legacy look, bit-identical.
    if (uIblIntensity > 0.001) {
      vec3 WN = normalize(vWorldNormal);
      vec3 WV = normalize(cameraPosition - vWorldPos);
      vec3 R = reflect(-WV, WN);
      vec3 iblDiff = texture2D(uIblMap, kaloEquirectUv(kaloIblRotYaw(WN, uIblYaw))).rgb;
      vec3 iblRefl = texture2D(uIblMap, kaloEquirectUv(kaloIblRotYaw(R, uIblYaw))).rgb;
      float fresI = pow(1.0 - abs(dot(WN, WV)), 3.0);
      col += uIblIntensity * (iblDiff * uColor * 0.6 + iblRefl * (0.15 + 0.85 * fresI));
    }
`;
const GEOM_FRAG_CRACK_DARKEN = /* glsl */ `    // Vellum crack (Phase 19 stage 3): torn-seam instances
    // darken like the points draw. vCrack is 0 unless flagged.
    col *= 1.0 - 0.45 * vCrack;
`;
const GEOM_FRAG_SHADOWMAP_APPLY = /* glsl */ `    // True shadow map (Phase 24, wiring stage 3): the union
    // with the Phase Z occlusion factor, in the same form as
    // the points receiver (Phase 23 stage 2). The GEOM
    // fragment carries no Phase Z term of its own, so its Z
    // brightness is exactly 1.0 and the union 1 - (1-a)(1-b)
    // reduces to the strength-mixed shadow-map brightness
    // alone — the TS twin is combineShadowBrightness(1.0, f, s)
    // === mix(1.0, f, s) in lib/lightShadowMap.ts. The factor
    // is exactly 1.0 while the capture is not ready, and the
    // mix is exactly 1.0 at strength 0, so this multiply is
    // then a bit-exact identity.
    col *= mix(1.0, vShadowMapMul, uShadowMapStrength);
`;
const GEOM_FRAG_TAIL = /* glsl */ `    gl_FragColor = vec4(col, uOpacity * vDensityMul);
  }
`;
// Opacity channel (WP27): the map variant declares the
// map sampler in the head and multiplies the final alpha
// by the map's luminance, sampled at the world XY
// projection (the normalised morph space's top view — the
// same projection the groom map's CPU sampling uses).
// Final opacity = scalar (uOpacity, already the product
// of the shared and per-system scalars) x map value.
const GEOM_FRAG_OPACITY_MAP_UNIFORM = /* glsl */ `  uniform sampler2D uOpacityMap;
`;
const GEOM_FRAG_OPACITY_MAP_APPLY = /* glsl */ `    vec3 kaloOpacityMapTex = texture2D(uOpacityMap, vWorldPos.xy * 0.5 + 0.5).rgb;
    float kaloOpacityMapFactor = dot(kaloOpacityMapTex, vec3(0.2126, 0.7152, 0.0722));
`;
const GEOM_FRAG_TAIL_OPACITY_MAP = /* glsl */ `    gl_FragColor = vec4(col, uOpacity * vDensityMul * kaloOpacityMapFactor);
  }
`;
const GEOM_FRAG_SEAM_ANCHOR = '    gl_FragColor = vec4(col, uOpacity * vDensityMul);';
const GEOM_FRAG_TAIL_OPACITY_ANCHOR = '    gl_FragColor = vec4(col, uOpacity * vDensityMul * kaloOpacityMapFactor);';

// ── Phase 19 gate fix: string-level shader variants ──
// On the target GPU, ANY code-text change in these shaders
// breaks bit-identity with v2.00 — even code gated off by a
// false uniform (measured, see PHASE19_GATE_DIAGNOSIS). The
// Phase 19 additions therefore sit behind builder options:
// the default exports below are byte-identical to v2.00 and
// the *_PHASE19 exports are byte-identical to the Phase 19
// strings (both pinned by scripts/phase18-shader-hash.mjs).

// Textured polygon (U7-7 M stage 2): the sprite's own supply
// rule on the plate — the colour bake while it is ready (colour
// master on), otherwise the luminance bake over the particle
// colour; the shape alpha is the luminance either way, with the
// sprite's 0.01 cut. While no image is ready the plate is the
// plain colour.
const GEOM_FRAG_PLATE_DECL = /* glsl */ `  uniform sampler2D uPlateTex;
  uniform bool      uPlateReady;
  uniform sampler2D uPlateColorTex;
  uniform bool      uPlateColorReady;
  varying vec3 vPlateUv;
  vec3  kaloPlateColor;
  float kaloPlateAlpha;
`;
const GEOM_FRAG_PLATE_PBR_DECL = 'uniform vec3 uPbrBaseColor;';
const GEOM_FRAG_PLATE_ASSIGN = /* glsl */ `    kaloPlateColor = uColor;
    kaloPlateAlpha = 1.0;
/*__PLATE_PBR_INIT__*/    if (uPlateReady && vPlateUv.z > 0.5) {
      vec4 plateTexel = texture2D(uPlateColorTex, vPlateUv.xy);
      kaloPlateAlpha = uPlateColorReady ? plateTexel.a : texture2D(uPlateTex, vPlateUv.xy).r;
      if (kaloPlateAlpha < 0.01) discard;
      if (uPlateColorReady) {
        kaloPlateColor = plateTexel.rgb;
/*__PLATE_PBR_SET__*/      }
    }
`;
const GEOM_FRAG_PLATE_ALPHA = '\n    gl_FragColor.a *= kaloPlateAlpha;';

/** The plate's rewrite of the main chunk: every read of the
 *  particle colour becomes the plate colour, assigned first. */
function platedGeomFragMid(mid: string, pbr: boolean): string {
  const assign = GEOM_FRAG_PLATE_ASSIGN
    .replace('/*__PLATE_PBR_INIT__*/', pbr ? '    kaloPlatePbrBase = uPbrBaseColor;\n' : '')
    .replace('/*__PLATE_PBR_SET__*/', pbr ? '        kaloPlatePbrBase = plateTexel.rgb;\n' : '');
  return mid
    .replace(/\buColor\b/g, 'kaloPlateColor')
    .replace('  void main() {\n', `  void main() {\n${assign}`);
}

/** The PBR chunk's base colour read, moved to a global the
 *  plate assigns (the declaration itself stays). */
function platedPbrChunk(chunk: string): string {
  const [head, tail] = chunk.split(GEOM_FRAG_PLATE_PBR_DECL);
  return `${head}${GEOM_FRAG_PLATE_PBR_DECL}\nvec3 kaloPlatePbrBase;${tail.replace(/\buPbrBaseColor\b/g, 'kaloPlatePbrBase')}`;
}

export function buildGeomFragShader(options?: GeomShaderVariantOptions): string {
  const crack = !!options?.vellumCrack;
  const shadowMap = !!options?.shadowMap;
  const opacityMap = !!options?.opacityMap;
  const pbr = !!options?.pbr;
  const gm = !!options?.groupMaterials;
  const texturedPlate = !!options?.texturedPlate;
  const baseMid = texturedPlate ? platedGeomFragMid(GEOM_FRAG_MID, pbr) : GEOM_FRAG_MID;
  const mid = gm
    ? baseMid.replace('  void main() {\n', '  void main() {\n/*__GM_ASSIGN__*/')
    : baseMid;
  const pbrChunk = texturedPlate ? platedPbrChunk(PBR_MATERIAL_GLSL) : PBR_MATERIAL_GLSL;
  const stockTail = opacityMap ? GEOM_FRAG_TAIL_OPACITY_MAP : GEOM_FRAG_TAIL;
  const tailAnchor = opacityMap ? GEOM_FRAG_TAIL_OPACITY_ANCHOR : GEOM_FRAG_SEAM_ANCHOR;
  const assembled = GEOM_FRAG_HEAD
    + (gm ? GM_FRAG_VARYING + GM_FRAG_GEOM_UNIFORMS : '')
    + (crack ? GEOM_FRAG_CRACK_VARYING : '')
    + (shadowMap ? GEOM_FRAG_SHADOWMAP_VARYING : '')
    + (opacityMap ? GEOM_FRAG_OPACITY_MAP_UNIFORM : '')
    + (texturedPlate ? GEOM_FRAG_PLATE_DECL : '')
    + (pbr ? (gm ? gmRewritePbrChunk(pbrChunk) : pbrChunk) : '')
    + mid
    + (pbr ? PBR_GEOM_APPLY_GLSL : '')
    + (crack ? GEOM_FRAG_CRACK_DARKEN : '')
    + (shadowMap ? GEOM_FRAG_SHADOWMAP_APPLY : '')
    + (opacityMap ? GEOM_FRAG_OPACITY_MAP_APPLY : '')
    + (texturedPlate ? stockTail.replace(tailAnchor, tailAnchor + GEOM_FRAG_PLATE_ALPHA) : stockTail);
  if (!gm) return assembled;
  // Group materials (PM-G): the scene uniforms the
  // shading reads (opacity, legacy metalness / roughness)
  // become resolved globals; the assign chunk at the top
  // of main sets them from the varyings.
  const rewritten = gmRewriteFragment(assembled, [
    ['uOpacity', 'kaloGmOpacity'],
    ['uMetalness', 'kaloGmGeomMetalness'],
    ['uRoughness', 'kaloGmGeomRoughness'],
  ]);
  return rewritten.replace('/*__GM_ASSIGN__*/', GM_ASSIGN_GEOM + (pbr ? GM_ASSIGN_PBR : ''));
}

export const GEOM_FRAG = buildGeomFragShader();
export const GEOM_FRAG_PHASE19 = buildGeomFragShader({ vellumCrack: true });
export const GEOM_FRAG_PHASE24 = buildGeomFragShader({ shadowMap: true });

// ── GEOM custom GLSL builders (Phase 16 stage 4) ──
//
// buildGeomVert / buildGeomFrag splice a validated user snippet
// into the stock GEOM shaders at their seams (vertex: right
// after the world position is determined; fragment: right after
// the lighting sum, before the final write). The identity rule
// is byte-level: an empty, whitespace-only or statically invalid
// snippet returns the stock string object unchanged, so the
// default render is bit-identical. (The compile check against a
// live GL context happens in useGpgpuMeshAssets before a valid
// snippet ever reaches these builders; the validate re-check
// here is the last line of defence.)

const GEOM_VERT_SEAM_ANCHOR = '    vWorldPos = instancePos + local;\n';

export function buildGeomVert(customVertCode: string, options?: GeomShaderVariantOptions): string {
  // Phase 19 gate fix: the splice base is the requested string
  // variant (default = the v2.00 string; vellumCrack = the Phase
  // 19 string). An empty or invalid snippet returns that base
  // unchanged, exactly as the stock string was returned before.
  const base = buildGeomVertShader(options);
  const code = customVertCode ?? '';
  if (!code.trim()) return base;
  if (!validateGeomCustomVertexGlslCode(code).ok) return base;
  const block = `    { // geom vertex (user GLSL)
    vec3 worldPos = vWorldPos;
    vec3 normal = vWorldNormal;
    vec3 disp = vec3(0.0);
${code}
    local += disp;
    vWorldPos += disp;
    }
`;
  return base.replace(GEOM_VERT_SEAM_ANCHOR, GEOM_VERT_SEAM_ANCHOR + block);
}

export function buildGeomFrag(customFragCode: string, options?: GeomShaderVariantOptions): string {
  const base = buildGeomFragShader(options);
  const code = customFragCode ?? '';
  if (!code.trim()) return base;
  if (!validateGeomCustomFragmentGlslCode(code).ok) return base;
  const block = `    { // geom fragment (user GLSL)
${code}
    }
`;
  const anchor = options?.opacityMap ? GEOM_FRAG_TAIL_OPACITY_ANCHOR : GEOM_FRAG_SEAM_ANCHOR;
  return base.replace(anchor, block + anchor);
}

