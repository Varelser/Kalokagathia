import { PARTICLE_SHAPE_GLSL } from './particleShapeGlsl';
import { DM_HASH11_GLSL_INDENTED } from '../lib/gpgpuRandom';
import { LIGHT_SHADOW_GLSL } from '../lib/lightShadowMap';
import { ageFreeEvalGlsl } from '../lib/gpgpuAgeFreeCurves';
import { EXTRA_LIGHT_UNITS, lightUnitComputeGlsl, lightUnitUniformsGlsl } from '../lib/gpgpuLightUnits';
import { OIT_ACCUM_UNIFORMS_GLSL, OIT_WEIGHT_GLSL } from '../lib/oitComposite';
import { SCENE_DEPTH_GLSL } from '../lib/sceneDepth';
import { PBR_MATERIAL_GLSL, PBR_POINTS_APPLY_GLSL, PBR_POINTS_APPLY_LAYERMAT_GLSL, pbrPointsApplyNodeGlsl } from '../lib/gpgpuPbrMaterial';
import { GM_ASSIGN_OPACITY, GM_ASSIGN_PBR, GM_FRAG_VARYING, GM_VERT_UNIFORMS, GM_VERT_VARYING, gmRewritePbrChunk, gmVertCompute } from '../lib/gpgpuGroupMaterialGlsl';

// Sprite sheet (Phase AD): GLSL twins of lib/spriteSheet.ts
// (spriteFrameIndex / spriteSheetUv — same formulas, so the
// unit tests pin the shader too). Mode: 0 age, 1 fps, 2 random.
// Mode 3 (channel, stage 4 S3) never reaches this function:
// the spriteFrameChannel variant that stands whenever the
// config mode is 'channel' replaces the call below with the
// vertex-decided vSpriteFrame.
const SPRITE_SHEET_GLSL = /* glsl */ `
  float kaloSpriteFrame(float cols, float rows, float mode, float fps, bool loop, float normAge, float timeSeconds, float seed) {
    float total = cols * rows;
    if (total <= 1.0) return 0.0;
    if (mode > 1.5) {
      return floor(clamp(seed, 0.0, 0.999999) * total);
    }
    float raw;
    if (mode > 0.5) {
      raw = floor(max(timeSeconds, 0.0) * fps);
    } else {
      raw = floor(clamp(normAge, 0.0, 1.0) * total);
    }
    if (loop) return mod(raw, total);
    return min(raw, total - 1.0);
  }
  vec2 kaloSpriteSheetUv(vec2 pointCoord, float cols, float rows, float frame) {
    float col = mod(frame, cols);
    float row = floor(frame / cols);
    return vec2((col + pointCoord.x) / cols, 1.0 - (row + pointCoord.y) / rows);
  }
`;

// Phase U shared helpers: the 5-point age curve (GLSL twin of
// lib/ageCurve.ts evaluateAgeCurve — same knots at t = 0/.25/.5/.75/1,
// same piecewise-linear blend, so an all-ones curve is exactly 1.0)
// and the per-property Layer Map factor (mix(1, luma, amount): 0 is
// identity, 1 makes the sampled luminance the multiplier itself).
const AGE_CURVE_GLSL = /* glsl */ `
  float kaloEvalCurve5(float t, float p0, float p1, float p2, float p3, float p4) {
    float x = clamp(t, 0.0, 1.0) * 4.0;
    float v = p0;
    v = mix(v, p1, clamp(x, 0.0, 1.0));
    v = mix(v, p2, clamp(x - 1.0, 0.0, 1.0));
    v = mix(v, p3, clamp(x - 2.0, 0.0, 1.0));
    v = mix(v, p4, clamp(x - 3.0, 0.0, 1.0));
    return v;
  }
  float kaloMapFactor(sampler2D tex, vec2 worldXy, float scale, float amount) {
    vec2 mapUv = clamp(worldXy * scale + 0.5, 0.0, 1.0);
    float luma = dot(texture2D(tex, mapUv).rgb, vec3(0.2126, 0.7152, 0.0722));
    return mix(1.0, luma, amount);
  }
  // Raw map luminance at a world position (Phase X: displacement
  // and the fragment mask clip share the map UV rule).
  float kaloMapLuma(sampler2D tex, vec2 worldXy, float scale) {
    vec2 mapUv = clamp(worldXy * scale + 0.5, 0.0, 1.0);
    return dot(texture2D(tex, mapUv).rgb, vec3(0.2126, 0.7152, 0.0722));
  }
`;

// Noise field map (Phase AY): the engine's scalar noise field as
// a map source. hash3 / vnoise are copied verbatim from the
// velocity pass helpers, so the map reads the SAME field the curl
// force is built from; kaloNoiseMap01 maps it to [0, 1] at
// worldPos * scale + the evolution offset (direction * evolve *
// time — evolve 0 is a static field). The field is a pure
// function of (position, time), so the deterministic render
// reproduces it exactly. TS twin: lib/noiseFieldMap.ts
// (sampleNoiseField01).
// Phase BJ: the field carries a kind (0 perlin / 1 turbulence /
// 2 ridge — the octave reading) and an fBm octave count (loop
// capped at 5, cut by the octaves uniform), the same definition
// as the TS twin. Kind 0 with 1 octave reduces to the Phase AY
// expression above exactly (one term, amplitude sum 1, identity
// reading, the perlin 0.5 + 0.5 * v mapping).
const NOISE_MAP_GLSL = /* glsl */ `
${DM_HASH11_GLSL_INDENTED}  vec3 kaloNoiseHash3(vec3 p) {
    p = vec3(dot(p,vec3(127.1,311.7,74.7)),dot(p,vec3(269.5,183.3,246.1)),dot(p,vec3(113.5,271.9,124.6)));
    return -1.0 + 2.0 * vec3(dmHash11(p.x), dmHash11(p.y), dmHash11(p.z));
  }
  float kaloNoiseValue(vec3 p) {
    vec3 i = floor(p); vec3 f = fract(p); vec3 u = f*f*(3.0-2.0*f);
    return mix(mix(mix(dot(kaloNoiseHash3(i),f),dot(kaloNoiseHash3(i+vec3(1,0,0)),f-vec3(1,0,0)),u.x),
                   mix(dot(kaloNoiseHash3(i+vec3(0,1,0)),f-vec3(0,1,0)),dot(kaloNoiseHash3(i+vec3(1,1,0)),f-vec3(1,1,0)),u.x),u.y),
               mix(mix(dot(kaloNoiseHash3(i+vec3(0,0,1)),f-vec3(0,0,1)),dot(kaloNoiseHash3(i+vec3(1,0,1)),f-vec3(1,0,1)),u.x),
                   mix(dot(kaloNoiseHash3(i+vec3(0,1,1)),f-vec3(0,1,1)),dot(kaloNoiseHash3(i+vec3(1,1,1)),f-vec3(1,1,1)),u.x),u.y),u.z);
  }
  float kaloNoiseOctave(float v, float kind) {
    if (kind > 1.5) return 1.0 - abs(v);
    if (kind > 0.5) return abs(v);
    return v;
  }
  float kaloNoiseMap01(vec3 worldPos, float scale, float evolve, float time, float kind, float octaves) {
    vec3 p = worldPos * scale + vec3(0.31, 0.47, 0.19) * (evolve * max(time, 0.0));
    float sum = 0.0;
    float ampSum = 0.0;
    float amp = 1.0;
    float freq = 1.0;
    for (int i = 0; i < 5; i++) {
      if (float(i) >= octaves) break;
      sum += amp * kaloNoiseOctave(kaloNoiseValue(p * freq), kind);
      ampSum += amp;
      amp *= 0.5;
      freq *= 2.0;
    }
    float v = sum / ampSum;
    if (kind < 0.5) v = 0.5 + 0.5 * v;
    return clamp(v, 0.0, 1.0);
  }
`;

// 3D light (Phase T): GLSL twins of lib/gpgpuLight.ts — the same
// falloff ((1-(d/R)^2)^2 inside the radius, 0 outside) and the same
// cone feather (smoothstep from the half angle out to 1.25x it,
// clamped at 180 degrees), so the JS reference and the shader agree
// value for value. The multiplier is 1 + intensity * falloff *
// cone: exactly 1 at / beyond the radius, so unlit particles are
// untouched.
const LIGHT_GLSL = /* glsl */ `
  float kaloLightFalloff(float d, float radius) {
    if (radius <= 0.0 || d >= radius) return 0.0;
    float x = 1.0 - (d / radius) * (d / radius);
    return x * x;
  }
  float kaloLightConeFactor(float cosAngle, float halfAngleDeg) {
    if (halfAngleDeg <= 0.0) return cosAngle >= 1.0 ? 1.0 : 0.0;
    if (halfAngleDeg >= 180.0) return 1.0;
    float inner = cos(radians(halfAngleDeg));
    float outer = cos(radians(min(halfAngleDeg * 1.25, 180.0)));
    return smoothstep(outer, inner, cosAngle);
  }
  float kaloLightMultiplier(vec3 worldPos, vec3 lightPos, float intensity, float radius, bool coneEnabled, float coneAngleDeg, vec3 coneDir) {
    vec3 toP = worldPos - lightPos;
    float d = length(toP);
    float f = kaloLightFalloff(d, radius);
    if (coneEnabled && d > 0.0) {
      f *= kaloLightConeFactor(dot(toP / d, coneDir), coneAngleDeg);
    }
    return 1.0 + intensity * f;
  }
`;

// ── Draw vertex (main points) ──
const DRAW_VERT_HEAD = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uVelTex;
  uniform sampler2D uSortTex;
  uniform bool      uSortEnabled;
  uniform float uSize;
  // Ring (attractor space mode): draw-side -z offset of the
  // sampled position; 0 unless ring is active.
  uniform float uRingOffsetZ;
  uniform bool  uAgeEnabled;
  uniform float uAgeMax;
  uniform bool  uAgeSizeEnabled;
  uniform int   uAgeSizeCurve;
  uniform bool  uKuramotoEnabled;
  uniform float uKuramotoInfluence;
  uniform float uAgeSizeStart;
  uniform float uAgeSizeEnd;
  // Age curve (Phase U): size multiplier over normalised age.
  uniform bool  uAgeCurveSizeEnabled;
  uniform float uAgeCurveSize[5];
  // Layer Map (Phase U): the gradient image sampled by particle
  // position (same uniforms the fragment's image driver uses).
  uniform sampler2D uGradImageTex;
  uniform bool      uGradImageReady;
  uniform float     uGradImageScale;
  uniform float     uMapSizeAmount;
  // Per-property map + displacement (Phase X): when the size map
  // has its own source its texture is ready here and takes priority
  // over the common gradient image; displacement samples its own
  // (or the fallback common) texture and offsets the point radially
  // by (luma - 0.5) * amount * radius. Amount 0 / not ready keeps
  // the legacy position bit-exact.
  uniform sampler2D uMapSizeTex;
  uniform bool      uMapSizeReady;
  uniform sampler2D uMapDisplaceTex;
  uniform bool      uMapDisplaceReady;
  uniform float     uMapDisplaceAmount;
  uniform float     uMapDisplaceRadius;
  // Noise field map (Phase AY): the field as a source for size
  // and displacement. Amounts 0 (defaults) skip the evaluation
  // entirely, so the legacy draw is bit-identical; the field
  // parameters are shared with the fragment's gradient driver.
  uniform float     uNoiseMapScale;
  uniform float     uNoiseMapEvolve;
  uniform float     uNoiseMapTime;
  uniform float     uNoiseMapSizeAmount;
  uniform float     uNoiseMapDisplaceAmount;
  uniform float     uNoiseMapKind;
  uniform float     uNoiseMapOctaves;
  // 3D light (Phase T): brightness multiplier from the light object.
  uniform bool  uLightEnabled;
  uniform vec3  uLightPos;
  uniform float uLightIntensity;
  uniform float uLightRadius;
  uniform bool  uLightConeEnabled;
  uniform float uLightConeAngleDeg;
  uniform vec3  uLightConeDir;
  // Occlusion-map shadow (Phase Z): the baked occlusion grid
  // (lib/shadowOcclusion.ts) sampled by world XZ; the G channel
  // holds the baked surface height so the vertex can attenuate
  // the occlusion by height above the surface — the same formula
  // as shadowHeightAttenuation / bakedShadowMultiplier in the TS
  // reference. Disabled / strength 0 yields exactly 1.0.
  uniform bool      uShadowEnabled;
  uniform float     uShadowStrength;
  uniform sampler2D uShadowMap;
  uniform bool      uShadowReady;
  uniform float     uShadowExtent;
  uniform float     uShadowHeightScale;
  uniform bool  uParticleLifeEnabled;
  uniform int   uParticleLifeSpecies;
  uniform float uTexSizeF;
  // Named attributes (Phase AK): the static attribute texture
  // (lib/gpgpuAttributes.ts) in the global texel layout. The
  // passes resolve uAttrEnabled off unless the texture exists
  // and a draw drive is active, so the default draw is
  // bit-identical (vAttrBright stays exactly 1.0).
  uniform sampler2D uAttrTex;
  uniform bool      uAttrEnabled;
  uniform int       uAttrSizeSlot;
  uniform float     uAttrSizeAmount;
  uniform int       uAttrBrightSlot;
  uniform float     uAttrBrightAmount;
  // Colour drive (Phase CL): the three colour slots hold the
  // RAW colorR / colorG / colorB values (resolved CPU-side from
  // the slot names); disabled leaves vAttrColor at exactly
  // vec3(1.0), so the fragment's multiply is a bit-exact
  // identity on the legacy path.
  uniform bool      uAttrColorEnabled;
  uniform int       uAttrColorSlotR;
  uniform int       uAttrColorSlotG;
  uniform int       uAttrColorSlotB;
  // Group colour gating (Phase DG): the named group referenced
  // by the Gate Group gates the colour drive — members keep the
  // attribute colour, non-members stay at exactly vec3(1.0).
  // Same uniforms the velocity force gate uses.
  uniform bool      uGroupColorEnabled;
  uniform int       uGroupSlot;
  uniform int       uGroupMode;
  uniform float     uGroupLow;
  uniform float     uGroupHigh;
  uniform bool      uGroupInvert;
  // Density compensation (Phase DN, DA6): alpha multiplier that
  // keeps the apparent coverage at the target density rho when
  // the count / point size / viewport change. Disabled yields
  // exactly 1.0 (bit-identical legacy draw). TS twin:
  // lib/densityComp.ts (densityCompMultiplier).
  uniform bool      uDensityCompEnabled;
  uniform float     uDensityTarget;
  uniform float     uDensityCount;
  uniform vec2      uViewportSizePx;
`;
const DRAW_VERT_CRACK_UNIFORMS = /* glsl */ `  // Vellum crack visualisation (Phase 19 stage 3): while the
  // tear gap is on, texels touching a dead structural link are
  // flagged in the vertex (vCrack) — the fragment darkens them
  // and the point grows slightly, giving the torn seam a
  // visible thickness. Disabled (the default) leaves vCrack at
  // exactly 0 and the draw bit-identical.
  uniform bool      uVellumCrackEnabled;
  uniform sampler2D uVellumStateTex;
  uniform int       uVellumMode;
`;
const DRAW_VERT_CLUSTER_UNIFORMS = /* glsl */ `  // Rigid cluster colouring (Phase 20 stage 1): while on, the
  // particle's body index comes from the rigid cell texture
  // (.w, the same texture the position pass consumes) and the
  // per-body cluster colour from the 64x1 LUT (row = body
  // index). The fragment replaces the base colour with it —
  // age / velocity colour and the gradient still win over it,
  // in the legacy priority order.
  uniform bool      uClusterColorEnabled;
  uniform sampler2D uClusterCellTex;
  uniform sampler2D uClusterColorLutTex;
`;
const DRAW_VERT_SHADOWTUNNEL_UNIFORMS = /* glsl */ `  // Tunnel occlusion bake (Round 83/84 gap 7): the Phase Z
  // occlusion grid baked over the tunnel surface instead of
  // the plane (lib/shadowOcclusion.ts bakeTunnelShadowOcclusionMap).
  // Present only in the tunnel variant; the stock strings never
  // declare these, so tunnel-off draws stay byte-identical.
  uniform sampler2D uShadowTunnelMap;
  uniform bool      uShadowTunnelReady;
`;
const DRAW_VERT_MID_A = /* glsl */ `  attribute vec2 aTexCoord;
  varying float vSpeed;
  varying float vNormAge;
  // Sprite rotation (Phase AX): the raw particle age, for the
  // fragment's age-driven sprite angle (lib/spriteRotation.ts).
  varying float vAge;
  varying float vPhaseMix;
  varying float vPlBright;
  varying float vAttrBright;
  varying vec3 vAttrColor;
  varying float vSeed;
  varying vec3 vWorldPos;
  varying float vLightMul;
  varying float vShadowMul;
  varying float vDensityMul;
`;
const DRAW_VERT_CRACK_VARYING = /* glsl */ `  varying float vCrack;
`;
const DRAW_VERT_CLUSTER_VARYING = /* glsl */ `  varying vec3 vClusterColor;
  varying float vClusterOn;
`;
const DRAW_VERT_SHADOWMAP_VARYING = /* glsl */ `  // True shadow map (Phase 23, wiring stage 2): the raw
  // light-viewpoint depth factor at the particle's world
  // position (1 = lit, also 1 while the capture is not ready
  // or the particle is outside the shadow frustum). The
  // fragment unions it with the Phase Z occlusion factor.
  varying float vShadowMapMul;
`;
const DRAW_VERT_SHADOWTUNNEL_FN = /* glsl */ `  // Tunnel shadow sample (Round 83/84 gap 7): the twin of
  // bakedTunnelShadowMultiplier in lib/shadowOcclusion.ts.
  // Returns the tunnel-bake multiplier when the point is inside
  // the tube region (radial distance <= extent + half the
  // height scale, |z| <= extent), or -1.0 when the plane bake
  // result (already in vShadowMul) must be kept. The inverse
  // transform is theta normalised into [0, 1) by fract (the
  // bake's theta = u * 2*pi) and z into [0, 1]; the height
  // attenuation runs radially outward from the baked wall
  // surface radius. uShadowExtent is the tunnel radius and
  // uShadowHeightScale is 2 * amplitude * worldScale, exactly
  // as in the plane path.
  float kaloShadowTunnelMultiplier(vec3 worldPos) {
    float rho = length(worldPos.xy);
    if (rho > uShadowExtent + uShadowHeightScale * 0.5 || abs(worldPos.z) > uShadowExtent) return -1.0;
    float u = fract(atan(worldPos.y, worldPos.x) / 6.28318530718);
    float v = clamp(worldPos.z / (2.0 * uShadowExtent) + 0.5, 0.0, 1.0);
    vec4 baked = texture2D(uShadowTunnelMap, vec2(u, v));
    float surfaceH = (baked.g - 0.5) * uShadowHeightScale;
    float rSurface = uShadowExtent - surfaceH;
    float above = max(rho - rSurface, 0.0);
    float atten = exp(-above / max(1.0, uShadowExtent * 0.35));
    return 1.0 - uShadowStrength * baked.r * atten;
  }
`;
const DRAW_VERT_MID_B = /* glsl */ `
  ${AGE_CURVE_GLSL}

  ${NOISE_MAP_GLSL}

  // Attribute channel picker (Phase AK): identical to the
  // velocity pass's copy — R/G/B/A are attribute slots 0/1/2/3
  // (buildAttributeData in lib/gpgpuAttributes.ts).
  float kaloAttrChannel(vec4 a, int slot) {
    if (slot == 0) return a.r;
    if (slot == 1) return a.g;
    if (slot == 2) return a.b;
    return a.a;
  }

  // Group membership (Phase AK): identical copy of the velocity
  // pass helper — inclusive boundaries composed from step(), so
  // it matches groupMembership in lib/gpgpuAttributes.ts exactly.
  // Modes: 0 below (av <= high), 1 above (av >= low), 2 band.
  float kaloGroupMembership(float av, int mode, float low, float high, bool invert) {
    float m;
    if (mode == 0) m = step(av, high);
    else if (mode == 1) m = step(low, av);
    else m = step(low, av) * step(av, high);
    return invert ? 1.0 - m : m;
  }

  ${LIGHT_GLSL}

  // Phase Z shadow sample: occlusion from the bake, attenuated
  // by height above the baked terrain surface.
  float kaloShadowMultiplier(vec3 worldPos) {
    if (!uShadowEnabled || !uShadowReady || uShadowStrength <= 0.0) return 1.0;
    vec2 uv = clamp(worldPos.xz / (2.0 * uShadowExtent) + 0.5, 0.0, 1.0);
    vec4 baked = texture2D(uShadowMap, uv);
    float surfaceH = (baked.g - 0.5) * uShadowHeightScale;
    float above = max(worldPos.y - surfaceH, 0.0);
    float atten = exp(-above / max(1.0, uShadowExtent * 0.35));
    return 1.0 - uShadowStrength * baked.r * atten;
  }

  // Particle Life species helpers — must match the velocity sim exactly.
  float plHash(float n) {
    return dmHash11(n * 3.71 + 17.17);
  }
  int plSpecies(vec2 uv) {
    float idx = floor(uv.y * uTexSizeF) * uTexSizeF + floor(uv.x * uTexSizeF);
    float h = plHash(idx + 17.17);
    return int(min(floor(h * float(uParticleLifeSpecies)), float(uParticleLifeSpecies - 1)));
  }
  float plBrightness(int s) {
    if (s == 0) return 0.45;
    if (s == 1) return 0.65;
    if (s == 2) return 0.85;
    if (s == 3) return 1.0;
    if (s == 4) return 0.55;
    return 0.75;
  }
  float plSizeMul(int s) {
    if (s == 0) return 1.3;
    if (s == 1) return 1.0;
    if (s == 2) return 0.8;
    if (s == 3) return 1.15;
    if (s == 4) return 0.9;
    return 1.05;
  }
  void main() {
    vec2 particleUv = uSortEnabled ? texture2D(uSortTex, aTexCoord).xy : aTexCoord;
    vec4 posData  = texture2D(uPosTex, particleUv);
    vec3 worldPos = posData.xyz;
    worldPos.z -= uRingOffsetZ;
    // Displacement map (Phase X): the baked point is pushed along
    // its own radial direction by the displacement map's luminance
    // at its position — the map-space twin of the media relief the
    // bake applies to text/image targets. Gated on amount > 0 and a
    // ready texture, so the default path is untouched.
    if (uMapDisplaceAmount > 0.0 && uMapDisplaceReady) {
      float dLuma = kaloMapLuma(uMapDisplaceTex, worldPos.xy, uGradImageScale);
      float rLen = length(worldPos);
      if (rLen > 0.0001) {
        worldPos += (worldPos / rLen) * ((dLuma - 0.5) * uMapDisplaceAmount * uMapDisplaceRadius);
      }
    } else if (uNoiseMapDisplaceAmount > 0.0) {
      // Noise field displacement (Phase AY): while the texture
      // displacement path is inactive, the field value at the
      // particle's own position takes the luminance's place in
      // the same Phase X formula (radial, same radius). A ready
      // texture map keeps priority, mirroring the size map rule.
      float nLuma = kaloNoiseMap01(worldPos, uNoiseMapScale, uNoiseMapEvolve, uNoiseMapTime, uNoiseMapKind, uNoiseMapOctaves);
      float rLen = length(worldPos);
      if (rLen > 0.0001) {
        worldPos += (worldPos / rLen) * ((nLuma - 0.5) * uNoiseMapDisplaceAmount * uMapDisplaceRadius);
      }
    }
    vWorldPos = worldPos;
    // 3D light (Phase T): a pure function of the world position —
    // the simulation is never touched. Disabled means exactly 1.0,
    // so the fragment's multiply is a bit-exact identity.
    vLightMul = uLightEnabled
      ? kaloLightMultiplier(worldPos, uLightPos, uLightIntensity, uLightRadius, uLightConeEnabled, uLightConeAngleDeg, uLightConeDir)
      : 1.0;
    vShadowMul = kaloShadowMultiplier(worldPos);
    vec3 vel      = texture2D(uVelTex, particleUv).xyz;
    vSpeed   = clamp(length(vel) / 80.0, 0.0, 1.0);
    vNormAge = uAgeEnabled ? clamp(posData.w / max(uAgeMax, 0.001), 0.0, 1.0) : 0.5;
    vAge = posData.w;
    vSeed    = dmHash11(dot(aTexCoord, vec2(127.1, 311.7)));
    // Size over lifetime: curve 0 is the legacy linear start->end mix;
    // curve 1 is the Kinetix 'bell' (B1b): end -> start -> end following
    // sin(pi * t), so particles grow after birth and shrink before death.
    float sizeMul = 1.0;
    if (uAgeSizeEnabled) {
      sizeMul = uAgeSizeCurve == 1
        ? mix(uAgeSizeEnd, uAgeSizeStart, sin(3.14159265 * vNormAge))
        : mix(uAgeSizeStart, uAgeSizeEnd, vNormAge);
    }
    // Age curve (Phase U): a multiplier layered on the legacy size
    // path — flat (all-ones) points keep the legacy size bit-exact.
    if (uAgeCurveSizeEnabled) {
      sizeMul *= kaloEvalCurve5(vNormAge, uAgeCurveSize[0], uAgeCurveSize[1], uAgeCurveSize[2], uAgeCurveSize[3], uAgeCurveSize[4]);
    }
    // Named attributes (Phase AK): the size / brightness drives
    // read the particle's own texel of the attribute texture
    // (particleUv — the post-sort texel, like every other
    // per-particle read above). The factor form is mix(1, attr,
    // amount): amount 0 or slot -1 is resolved off CPU-side, and
    // vAttrBright is exactly 1.0 while the drive is off.
    vAttrBright = 1.0;
    vAttrColor = vec3(1.0);
    if (uAttrEnabled) {
      vec4 attrData = texture2D(uAttrTex, particleUv);
      if (uAttrSizeSlot >= 0) {
        sizeMul *= mix(1.0, kaloAttrChannel(attrData, uAttrSizeSlot), uAttrSizeAmount);
      }
      if (uAttrBrightSlot >= 0) {
        vAttrBright = mix(1.0, kaloAttrChannel(attrData, uAttrBrightSlot), uAttrBrightAmount);
      }
      if (uAttrColorEnabled) {
        vAttrColor = vec3(
          kaloAttrChannel(attrData, uAttrColorSlotR),
          kaloAttrChannel(attrData, uAttrColorSlotG),
          kaloAttrChannel(attrData, uAttrColorSlotB));
        // Group colour gating (Phase DG): non-members fall back
        // to the exact legacy identity, so only members are
        // tinted by the attribute colour.
        if (uGroupColorEnabled) {
          float grp = kaloGroupMembership(kaloAttrChannel(attrData, uGroupSlot), uGroupMode, uGroupLow, uGroupHigh, uGroupInvert);
          if (grp < 0.5) vAttrColor = vec3(1.0);
        }
      }
    }
    // Layer Map (Phase U): size modulated by the gradient image's
    // luminance at the particle's own position. Amount 0 (default)
    // skips the fetch entirely, so the legacy path is untouched.
    // Phase X: a dedicated size map, when ready, replaces the
    // common image for this property only.
    if (uMapSizeAmount > 0.0) {
      if (uMapSizeReady) {
        sizeMul *= kaloMapFactor(uMapSizeTex, worldPos.xy, uGradImageScale, uMapSizeAmount);
      } else if (uGradImageReady) {
        sizeMul *= kaloMapFactor(uGradImageTex, worldPos.xy, uGradImageScale, uMapSizeAmount);
      }
    }
    // Noise field map (Phase AY): size modulated by the field
    // value at the particle's own position — the Layer Map
    // factor form with the field as the source. Layers on top of
    // the image map (both may apply); amount 0 skips it.
    if (uNoiseMapSizeAmount > 0.0) {
      sizeMul *= mix(1.0, kaloNoiseMap01(worldPos, uNoiseMapScale, uNoiseMapEvolve, uNoiseMapTime, uNoiseMapKind, uNoiseMapOctaves), uNoiseMapSizeAmount);
    }
    vPhaseMix = 1.0;
    vPlBright = 1.0;
    if (uParticleLifeEnabled) {
      int sp = plSpecies(particleUv);
      sizeMul *= plSizeMul(sp);
      vPlBright = plBrightness(sp);
    }
    if (uKuramotoEnabled) {
      float kPulse = 0.5 + 0.5 * sin(texture2D(uVelTex, particleUv).w);
      sizeMul *= mix(1.0, 0.45 + 1.0 * kPulse, uKuramotoInfluence);
      vPhaseMix = mix(1.0, 0.25 + 0.75 * kPulse, uKuramotoInfluence);
    }
`;
const DRAW_VERT_CRACK_COMPUTE = /* glsl */ `    // Crack flag: any dead structural link touching this
    // texel (own right/up, or the left/down neighbours' owned
    // links). State .r/.g are the survival channels.
    vCrack = 0.0;
    if (uVellumCrackEnabled) {
      vec2 tc = floor(particleUv * uTexSizeF);
      vec2 ts = vec2(uTexSizeF);
      float dead = 0.0;
      dead = max(dead, 1.0 - texture2D(uVellumStateTex, particleUv).r);
      dead = max(dead, 1.0 - texture2D(uVellumStateTex, particleUv).g);
      vec2 leftUv = (tc + vec2(-1.0, 0.0) + 0.5) / ts;
      vec2 downUv = (tc + vec2(0.0, -1.0) + 0.5) / ts;
      if (uVellumMode == 1) leftUv.x = fract(leftUv.x);
      if (tc.x > 0.5 || uVellumMode == 1) dead = max(dead, 1.0 - texture2D(uVellumStateTex, leftUv).r);
      if (tc.y > 0.5) dead = max(dead, 1.0 - texture2D(uVellumStateTex, downUv).g);
      vCrack = dead;
      sizeMul *= 1.0 + 0.35 * vCrack;
    }
`;
const DRAW_VERT_CLUSTER_COMPUTE = /* glsl */ `    // Cluster colour (Phase 20 stage 1): body index from the
    // rigid cell texture at the post-sort texel (particleUv,
    // like every other per-particle read above), then the
    // per-body LUT row. vClusterOn stays 0 while the supply is
    // off, and the fragment keeps the legacy base colour.
    vClusterColor = vec3(1.0);
    vClusterOn = 0.0;
    if (uClusterColorEnabled) {
      float bodyIndex = texture2D(uClusterCellTex, particleUv).w;
      vec4 lutEntry = texture2D(uClusterColorLutTex, vec2((bodyIndex + 0.5) / 256.0, 0.5)); // divisor = RIGID_CLUSTER_COLOR_COUNT (LUT width)
      vClusterColor = lutEntry.rgb;
      vClusterOn = 1.0;
    }
`;
const DRAW_VERT_SHADOWMAP_COMPUTE = /* glsl */ `    // True shadow map (Phase 23, wiring stage 2): sample the
    // light-viewpoint depth at the same worldPos the Phase Z
    // factor above read (nothing moves worldPos in between).
    vShadowMapMul = kaloShadowFactor(worldPos);
`;
const DRAW_VERT_SHADOWTUNNEL_COMPUTE = /* glsl */ `    // Tunnel occlusion (Round 83/84 gap 7): inside the tube
    // region the tunnel bake replaces the plane factor the
    // Phase Z call above produced; outside it the plane
    // factor stands (the function returns -1.0 there).
    if (uShadowEnabled && uShadowTunnelReady && uShadowStrength > 0.0) {
      float tunnelMul = kaloShadowTunnelMultiplier(worldPos);
      if (tunnelMul >= 0.0) vShadowMul = tunnelMul;
    }
`;
const DRAW_VERT_RULE_DISPLAY_UNIFORMS = /* glsl */ `
  // Live display action (Grammar 2.0 stage 1, slice 1C): the
  // REP output texture; its .a channel carries the display
  // override (0 = none, otherwise 1 + size).
  uniform sampler2D uRuleLiveTex;
  uniform bool      uRuleLiveDisplayEnabled;
`;
const DRAW_VERT_RULE_DISPLAY_COMPUTE = /* glsl */ `    // Live display action (Grammar 2.0 1C): a matched display
    // rule scales the point size by its size value (the REP
    // .a encoding minus the flag offset), layered on top of
    // every other size drive above. While the supply is off
    // the factor is never applied.
    if (uRuleLiveDisplayEnabled) {
      float liveDisplay = texture2D(uRuleLiveTex, particleUv).a;
      if (liveDisplay > 0.5) sizeMul *= liveDisplay - 1.0;
    }
`;
// Merged-supply forms (stage 2 texture-unit follow-up):
// while the merged supply stands, the texture bound to
// uRuleLiveTex is the REP's taller target and the display
// read scales particleUv.y by uLiveTexYScale (texSize /
// total height, supplied per frame). Derived from the stock
// chunks by the one sampling change.
const DRAW_VERT_RULE_DISPLAY_UNIFORMS_MERGED = DRAW_VERT_RULE_DISPLAY_UNIFORMS + /* glsl */ `
  uniform float uLiveTexYScale;
`;
const DRAW_VERT_RULE_DISPLAY_COMPUTE_MERGED = DRAW_VERT_RULE_DISPLAY_COMPUTE.replace(
  'texture2D(uRuleLiveTex, particleUv)',
  'texture2D(uRuleLiveTex, vec2(particleUv.x, particleUv.y * uLiveTexYScale))',
);
const DRAW_VERT_GROUP_DISPLAY_UNIFORMS = /* glsl */ `
  // Group display rules (family 7 remainder): the baked
  // per-particle resolution of the groups' display rules
  // (lib/gpgpuGroupDisplay.ts). rgb carries the resolved
  // colour override (the -1 sentinel = no override), a the
  // composed visibility (1 = visible, 0 = hidden).
  uniform sampler2D uGroupDisplayTex;
  uniform bool      uGroupDisplayEnabled;
`;
const DRAW_VERT_GROUP_DISPLAY_COMPUTE = /* glsl */ `    // Group display rules (family 7 remainder): the baked
    // resolution applies after every other colour drive, so
    // an authored group colour takes precedence over the
    // single-reference Group Color for that particle. A
    // hidden particle is mirrored through the camera (the
    // point clips behind it) with its size zeroed as a
    // second guard.
    if (uGroupDisplayEnabled) {
      vec4 grpDisp = texture2D(uGroupDisplayTex, particleUv);
      if (grpDisp.r >= 0.0) vAttrColor = grpDisp.rgb;
      if (grpDisp.a < 0.5) {
        worldPos = cameraPosition * 2.0 - worldPos;
        sizeMul = 0.0;
      }
    }
`;
const DRAW_VERT_SPIN_UNIFORMS = /* glsl */ `
  // Spin channel (Grammar 2.0 stage 2, B3): the accumulated
  // angle state texture (components/gpgpuSpinPass.ts); its
  // .x is the particle's current angle. Read here in the
  // vertex and passed to the fragment, whose analytic sprite
  // rotation this variant replaces.
  uniform sampler2D uSpinTex;
`;
const DRAW_VERT_SPIN_VARYING = /* glsl */ `  varying float vSpinAngle;
`;
const DRAW_VERT_SPIN_COMPUTE = /* glsl */ `    // Spin channel (B3): the accumulated angle for this
    // particle (post-sort texel, like every other
    // per-particle read above).
    vSpinAngle = texture2D(uSpinTex, particleUv).x;
`;
const DRAW_VERT_POSE_UNIFORMS = /* glsl */ `
  // Rule pose (RULE-POSE): the velocity-effects carrier
  // (components/gpgpuRuleVelEffectsPass.ts) — ONE texture,
  // texSize wide and 3 * texSize tall: the bottom third is
  // part A (velScale, velCap, alignAmount, poseSize), the
  // middle third part B (alignDir.xyz, poseAlign). The draw
  // consumes only the pose components; the velocity tail
  // consumes the vel-* components from the same carrier.
  // SAMPLER ACCOUNTING (draw side): this variant spends
  // exactly one vertex sampler and no fragment sampler
  // (the angle is resolved in the vertex and carried by
  // varyings) — see the census in the RULE-POSE test.
  uniform sampler2D uRuleVelFxTex;
  uniform bool      uRulePoseEnabled;
`;
const DRAW_VERT_POSE_VARYING = /* glsl */ `  varying float vPoseAngle;
  varying float vPoseAlign;
`;
const DRAW_VERT_POSE_COMPUTE = /* glsl */ `    // Rule pose (RULE-POSE): the pose half of the fx
    // aggregate for this particle (post-sort texel, like
    // every other per-particle read above). A non-negative
    // poseSize multiplies the point size — layered after
    // the live display override, mirroring the frame order
    // (the fx pass runs after the REP); the -1 sentinel
    // keeps the stock size. While poseAlign stands, the
    // sprite's up axis turns onto the composed align
    // direction: the screen-space angle is resolved here,
    // where the view matrix lives, and passed to the
    // fragment as vPoseAngle (a direction pointing at the
    // camera has no screen direction and never aligns).
    vPoseAngle = 0.0;
    vPoseAlign = 0.0;
    if (uRulePoseEnabled) {
      vec4 poseA = texture2D(uRuleVelFxTex, vec2(particleUv.x, particleUv.y / 3.0));
      if (poseA.w >= 0.0) sizeMul *= poseA.w;
      vec4 poseB = texture2D(uRuleVelFxTex, vec2(particleUv.x, (particleUv.y + 1.0) / 3.0));
      if (poseB.w > 0.5) {
        vec2 poseDirScreen = (modelViewMatrix * vec4(poseB.xyz, 0.0)).xy;
        if (length(poseDirScreen) > 1e-4) {
          vPoseAngle = atan(poseDirScreen.x, poseDirScreen.y);
          vPoseAlign = 1.0;
        }
      }
    }
`;
// Sprite frame channel (Limit plan stage 4, S3): in 'channel'
// frame mode the frame is decided HERE in the vertex — where
// the velocity, the attribute texture and the REP texture
// all live — and passed to the fragment as vSpriteFrame,
// which then only remaps the UV (kaloSpriteSheetUv). The
// fragment gains no sampler. The mapping is the GLSL twin of
// spriteFrameChannelT + the 'channel' case of
// spriteFrameIndex in lib/spriteSheet.ts: raw channel value
// (channel: 0 ageRatio = vNormAge, 1 speed = length(vel),
// 2 attr = kaloAttrChannel of the configured slot, 0 while
// attributes are off or the slot is -1, 3 state = REP .g
// state id, 4 rule = REP .b condition bits), divided by
// uSpriteFrameRange, clamped to [0, 1], then floor(t * total)
// with the sheet's loop wrap / clamp. The sheet uniforms are
// the fragment's own (same names, supplied from the same
// config keys). The REP sampler is declared by the companion
// chunk below only while the rule-display variant does not
// already declare it.
const DRAW_VERT_SPRITE_FRAME_UNIFORMS = /* glsl */ `
  // Sprite frame channel (Limit plan stage 4, S3): the
  // channel drive for the vertex-decided sprite frame.
  uniform float uSpriteFrameChannel;
  uniform int   uSpriteFrameSlot;
  uniform float uSpriteFrameRange;
  uniform float uSpriteSheetCols;
  uniform float uSpriteSheetRows;
  uniform bool  uSpriteSheetLoop;
`;
const DRAW_VERT_SPRITE_FRAME_REP_UNIFORMS = /* glsl */ `
  // Sprite frame channel (S3): the REP texture, read for
  // the state / rule channels (.g state id, .b condition
  // bits). Declared here only while the live display
  // variant (which declares the same sampler) is off.
  uniform sampler2D uRuleLiveTex;
`;
const DRAW_VERT_SPRITE_FRAME_VARYING = /* glsl */ `  varying float vSpriteFrame;
`;
const DRAW_VERT_SPRITE_FRAME_COMPUTE = /* glsl */ `    // Sprite frame channel (S3): the channel value for this
    // particle (post-sort texel, like every other
    // per-particle read above), normalised by the range and
    // mapped to a frame exactly like the CPU twin.
    {
      float sfRaw = vNormAge;
      if (uSpriteFrameChannel > 3.5) {
        sfRaw = floor(clamp(texture2D(uRuleLiveTex, particleUv).b, 0.0, 255.0) + 0.5);
      } else if (uSpriteFrameChannel > 2.5) {
        sfRaw = floor(clamp(texture2D(uRuleLiveTex, particleUv).g, 0.0, 1.0) * 255.0 + 0.5);
      } else if (uSpriteFrameChannel > 1.5) {
        sfRaw = (uAttrEnabled && uSpriteFrameSlot >= 0)
          ? kaloAttrChannel(texture2D(uAttrTex, particleUv), uSpriteFrameSlot)
          : 0.0;
      } else if (uSpriteFrameChannel > 0.5) {
        sfRaw = length(vel);
      }
      float sfTotal = uSpriteSheetCols * uSpriteSheetRows;
      if (sfTotal <= 1.0) {
        vSpriteFrame = 0.0;
      } else {
        float sfFrame = floor(clamp(sfRaw / max(uSpriteFrameRange, 1e-6), 0.0, 1.0) * sfTotal);
        vSpriteFrame = uSpriteSheetLoop ? mod(sfFrame, sfTotal) : min(sfFrame, sfTotal - 1.0);
      }
    }
`;
// Merged-supply form of the sprite frame compute: while the
// merged supply stands, the texture bound to uRuleLiveTex is
// the REP's taller target and the state / rule reads scale
// particleUv.y by uLiveTexYScale (declared by the merged
// display uniforms), exactly like the display read. Derived
// from the stock chunk by the one sampling change.
const DRAW_VERT_SPRITE_FRAME_COMPUTE_MERGED = DRAW_VERT_SPRITE_FRAME_COMPUTE
  .split('texture2D(uRuleLiveTex, particleUv)')
  .join('texture2D(uRuleLiveTex, vec2(particleUv.x, particleUv.y * uLiveTexYScale))');
const DRAW_VERT_TAIL = /* glsl */ `    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    float dist = -mvPos.z;
    gl_PointSize = max(0.5, uSize * sizeMul * (dist > 0.5 ? min(4.0, 500.0 / dist) : 1.0));
    // Density compensation (Phase DN): use the FINAL pixel size
    // (distance attenuation and sizeMul included) so near-large
    // and far-small points are compensated individually. The
    // clamp caps at 1.0: compensation only lowers alpha.
    vDensityMul = uDensityCompEnabled
      ? clamp(uDensityTarget * (uViewportSizePx.x * uViewportSizePx.y) / (max(uDensityCount, 1.0) * gl_PointSize * gl_PointSize), 0.0, 1.0)
      : 1.0;
    gl_Position  = projectionMatrix * mvPos;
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
export interface DrawShaderVariantOptions {
  vellumCrack?: boolean;
  /** Rigid cluster colouring (Phase 20 stage 1): splices the
   *  cell-texture → LUT lookup into the vertex and the base-
   *  colour replacement into the fragment. Off (the default)
   *  assembles the Phase 19 strings byte-identically. */
  /** Group materials (PM-G): splices the resolved
   *  per-particle channel textures into the vertex and the
   *  channel resolution into the fragment. Off (the
   *  default) assembles the stock strings byte-identically. */
  groupMaterials?: boolean;
  clusterColor?: boolean;
  /** True shadow map (Phase 23, wiring stage 2): splices the
   *  LIGHT_SHADOW_GLSL chunk (lib/lightShadowMap.ts) into the
   *  vertex, computes kaloShadowFactor(worldPos) there and
   *  passes it to the fragment as vShadowMapMul, which unions
   *  it with the Phase Z occlusion factor. Off (the default)
   *  assembles the Phase 20 strings byte-identically — the
   *  chunk is never part of the stock strings. */
  shadowMap?: boolean;
  /** Tunnel occlusion bake (Round 83/84 gap 7): splices the
   *  tunnel-bake uniforms + sampler function into the vertex
   *  and overrides the Phase Z factor inside the tube region.
   *  Off (the default) assembles the stock strings
   *  byte-identically — no tunnel uniform appears. */
  shadowTunnel?: boolean;
  /** Live display action (Grammar 2.0 stage 1, slice 1C):
   *  splices the REP texture uniforms into the vertex and
   *  the size-override computation after every other size
   *  drive. Off (the default) assembles the stock strings
   *  byte-identically — no REP uniform appears. */
  ruleDisplay?: boolean;
  /** Group display rules (family 7 remainder): splices the
   *  baked display-resolution texture uniforms into the
   *  vertex and the colour / visibility application after
   *  every other colour drive. Off (the default) assembles
   *  the stock strings byte-identically. */
  groupDisplay?: boolean;
  /** Rule pose (RULE-POSE): splices the velocity-effects
   *  carrier into the vertex (pose size + the align angle
   *  varyings) and the pose override into the fragment's
   *  sprite-rotation block. Off (the default) assembles
   *  the stock strings byte-identically — no carrier
   *  uniform appears. */
  rulePose?: boolean;
  /** Merged supply (stage 2 texture-unit follow-up): the
   *  merged forms of the display uniforms + computation,
   *  gated identically (only while the merged supply stands;
   *  implies ruleDisplay). */
  ruleDisplayMerged?: boolean;
  /** Light units 2-4 (Grammar 2.0 stage 2, E4): splices the
   *  extra units' uniform families (lib/gpgpuLightUnits.ts)
   *  into the vertex and multiplies each enabled unit's
   *  kaloLightMultiplier into vLightMul after the legacy
   *  unit-1 assignment. Off (the default) assembles the stock
   *  strings byte-identically — no uLight2/3/4 uniform appears. */
  lightUnits?: boolean;
  /** Spin channel (Grammar 2.0 stage 2, B3): splices the
   *  spin state texture into the vertex, passes the
   *  accumulated angle as vSpinAngle, and replaces the
   *  fragment's analytic sprite-rotation block with it. Off
   *  (the default) assembles the stock strings
   *  byte-identically — no uSpinTex uniform appears. */
  spinChannel?: boolean;
  /** Sprite frame channel (Limit plan stage 4, S3): splices
   *  the channel-drive uniforms into the vertex, decides the
   *  sprite frame there from the configured channel
   *  (lib/spriteSheet.ts spriteFrameChannelT twin) and passes
   *  it as vSpriteFrame; the fragment's kaloSpriteFrame call
   *  is replaced by that varying. Off (the default, every
   *  legacy frame mode) assembles the stock strings
   *  byte-identically — no vSpriteFrame appears. The vertex
   *  declares the REP sampler itself only while the rule
   *  display variant (which declares it too) is off; the
   *  merged form of the compute applies while the merged
   *  supply stands. */
  spriteFrameChannel?: boolean;
  /** Sprite shading (unit sprite-smoke-shading, candidate
   *  A): splices the shading uniforms + wrap-diffuse helper
   *  into the fragment and replaces the tail's stock shape
   *  block with the shading form (pseudo-normal from the
   *  shape's own height field). Off (the default) assembles
   *  the stock strings byte-identically — no uSpriteShade
   *  uniform appears. */
  spriteShading?: boolean;
  /** Sprite image colour (U7-5 stage 1, #486, determination
   *  C-7): splices the colour-bake uniforms into the
   *  fragment and replaces the tail's shape block with a
   *  form that takes the sprite image's own colour while
   *  the colour bake stands (the colour master on). The
   *  shape's density still comes from the colour bake's
   *  alpha (= the monochrome bake's luminance), so the
   *  silhouette is identical either way. Off (the default)
   *  assembles the stock strings byte-identically — no
   *  uSpriteImageColorTex uniform appears. */
  spriteColor?: boolean;
  /** Streaklet type (U7-7 M stage 2): the vertex draws a main
   *  point plus small points from the aStreaklet table; the
   *  fragment is untouched. Off (the default) assembles the
   *  stock strings byte-identically. */
  streaklet?: boolean;
  /** Age free curve, size (Grammar 2.0 stage 2, B4): splices
   *  the size target's free-curve uniform set + evaluation
   *  function into the vertex and replaces the 5-point size
   *  evaluation with it. Off (the default) assembles the
   *  stock strings byte-identically — no FreeT/FreeV uniform
   *  appears. */
  ageFreeSize?: boolean;
  /** Field generation (field-generation unit): the
   *  generated kaloFieldGen01 (lib/gpgpuFieldGen.ts). While
   *  present, the field sampling mouths (vertex: size and
   *  displacement; fragment: the gradient's noise driver)
   *  read through it instead of the stock kaloNoiseMap01
   *  calls. Absent = stock, byte for byte. */
  fieldGenGlsl?: string;
  /** Age free curve, opacity (Grammar 2.0 stage 2, B4): the
   *  fragment-side counterpart for the opacity target. */
  ageFreeOpacity?: boolean;
  /** Node colour graph (node bundle, node→GLSL stage 1):
   *  the compiled `kaloNodeColor()` chunk (lib/
   *  gpgpuNodeColorCompile.ts) spliced before main, with
   *  its result replacing the colour decision after the
   *  conventional colour paths. Absent (the default)
   *  assembles the stock strings byte-identically. The
   *  caller supplies the chunk only while the feature is
   *  enabled AND the graph compiles — a failed compile is
   *  never spliced (the editor shows the errors). */
  nodeColorGlsl?: string;
  /** Node material outputs (U7-2 stage 2): the compiled
   *  graph chunk also defines `kaloNodeMetallic()` /
   *  `kaloNodeRoughness()`. Only meaningful together
   *  with nodeColorGlsl and pbr: the PBR apply then
   *  takes the graph's colour as its base colour
   *  (instead of silently replacing it) and reads the
   *  wired material outputs as its metallic /
   *  roughness. Absent (the default) assembles the
   *  stock strings byte-identically. */
  nodeMetallic?: boolean;
  nodeRoughness?: boolean;
  /** Weighted Blended OIT view depth (Wave C, foundation
   *  item 6, stage 1 — K6-6): splices the vViewDepth varying
   *  declaration into the vertex and the fragment, and writes
   *  the TAIL's existing `dist` (-mvPos.z) into it in the
   *  vertex. Off (the default) assembles the stock strings
   *  byte-identically — no vViewDepth appears. Stage 1 wires
   *  the varying only; the accumulation fragment that
   *  consumes it (weight + scene-depth occlusion) is stage 2. */
  oitDepth?: boolean;
  /** Weighted Blended OIT accumulation (Wave C, item 6,
   *  stage 2 — K6-4): the fragment becomes the accumulation
   *  variant — it implies oitDepth (the weight consumes the
   *  varying), splices the shared OIT uniform block + weight
   *  twin + scene-depth twin, and replaces the stock output
   *  line with the two-pass output (accumulation /
   *  revealage, selected by uOitMode). Only the accumulation
   *  capture's private material ever builds this variant;
   *  off (the default) assembles the stock strings
   *  byte-identically. */
  oitAccum?: boolean;
  /** PBR material (PBR-1): the fragment gains the Principled
   *  BSDF core (lib/gpgpuPbrMaterial.ts) and the point sprite
   *  is shaded as a sphere, replacing the stock colour right
   *  before the output line. Stands only while
   *  pbrPointsActive(config); off (the default) assembles the
   *  stock strings byte-identically. */
  pbr?: boolean;
  /** Layer materials (mask evaluation unit 3): the vertex
   *  gains the evaluated-material texture reads and the
   *  fragment the per-particle varyings; with pbr, the
   *  apply swaps to the layered form. Stands only while a
   *  material-layer document with a mask exists; off (the
   *  default) assembles the stock strings byte-identically. */
  layerMat?: boolean;
  /** No-seed-varying (GS-14 stage 3, S5): while no
   *  consumer of vSeed can be live — the sprite rotation
   *  drive at rest (or the spin channel carrying the
   *  angle), the gradient driver not prism, no sprite
   *  image, a point shape whose mask ignores the seed,
   *  and no node colour graph reading the seed input —
   *  the vertex drops the vSeed hash and both stages drop
   *  the varying; the fragment's dead reads resolve to
   *  the constant 0.0. The predicate lives in
   *  useGpgpuDrawAssets.ts (noSeedVaryingVariantOn). Off
   *  (the default) assembles the stock strings
   *  byte-identically. */
  noSeedVarying?: boolean;
  /** No-light/shadow-varyings (GS-14 stage 3, S5): while
   *  the 3D light is disabled and the Phase Z shadow
   *  supply is off (disabled or strength 0 — the same
   *  condition that keeps the tunnel variant off),
   *  vLightMul and vShadowMul are identically 1.0: the
   *  vertex drops both computations (the light ternary +
   *  function call, the shadow function call), both
   *  stages drop the varyings, and the fragment drops
   *  the two identity multiplies in its tail. The
   *  predicate lives in useGpgpuDrawAssets.ts
   *  (noLightShadowVaryingsVariantOn). Off (the default)
   *  assembles the stock strings byte-identically. */
  noLightShadowVaryings?: boolean;
  /** No-age-varyings (GS-14 stage 3, S5): while no
   *  consumer of vNormAge / vAge can be live — the age
   *  system, age colour and age curve opacity all off,
   *  the gradient driver not one that reads age, no
   *  sprite image, the sprite rotation drive at rest
   *  (or the spin channel carrying the angle), and no
   *  node colour graph reading the age input — the
   *  vertex keeps vNormAge as a plain global for its own
   *  size drives (same value, no transfer), drops the
   *  vAge write, and the fragment drops both varyings
   *  with its dead reads resolved to constants. The
   *  predicate lives in useGpgpuDrawAssets.ts
   *  (noAgeVaryingsVariantOn). Off (the default)
   *  assembles the stock strings byte-identically. */
  noAgeVaryings?: boolean;
  /** No-speed-fetch (GS-14 stage 2, candidate B): while no
   *  consumer of vSpeed can be live — velocity colour off,
   *  the gradient driver neither velocity (1) nor blackbody
   *  (5), no node colour graph reading the speed input, and
   *  the sprite frame channel off (its compute reads `vel`
   *  itself) — the vertex drops the velocity texture fetch
   *  and the vSpeed computation and writes vSpeed = 0.0
   *  instead. The predicate lives in
   *  useGpgpuDrawAssets.ts (noSpeedFetchVariantOn). Off
   *  (the default) assembles the stock strings
   *  byte-identically. */
  noSpeedFetch?: boolean;
  /** Point-cloud atlas supply (GS-14 stage 2, 10M
   *  foundation unit 3 = R-A): splices the atlas uniforms
   *  into the vertex and reroutes the position fetch (and
   *  the Phase AK attribute fetch) to texelFetch on the
   *  registered cloud's rectangular atlas
   *  (lib/attrPointCloudAtlas.ts) while the uAtlasReady
   *  drive is up; velocity resolves to zero and the age
   *  reads to their neutral values (the atlas carries no
   *  simulation state — its position w is the cloud's
   *  normalised intensity, never an age). The fragment
   *  accepts the option for pairing only: every value it
   *  consumes arrives through the varyings, so its string
   *  never changes. Off (the default) assembles the stock
   *  strings byte-identically — no uAtlas uniform
   *  appears. */
  pointCloudAtlas?: boolean;
}

const DRAW_AGE_CURVE5_SIZE_CALL = /* glsl */ `kaloEvalCurve5(vNormAge, uAgeCurveSize[0], uAgeCurveSize[1], uAgeCurveSize[2], uAgeCurveSize[3], uAgeCurveSize[4])`;
const DRAW_AGE_FREE_SIZE_CALL = /* glsl */ `kaloEvalAgeFreeSize(vNormAge)`;
const DRAW_AGE_CURVE5_OPACITY_CALL = /* glsl */ `kaloEvalCurve5(vNormAge, uAgeCurveOpacity[0], uAgeCurveOpacity[1], uAgeCurveOpacity[2], uAgeCurveOpacity[3], uAgeCurveOpacity[4])`;
const DRAW_AGE_FREE_OPACITY_CALL = /* glsl */ `kaloEvalAgeFreeOpacity(vNormAge)`;

// Weighted Blended OIT view depth (Wave C, item 6 — K6-6):
// the varying declaration for both stages, and the vertex
// write spliced in front of the TAIL's gl_Position line,
// where `dist` (-mvPos.z) is in scope. The replace target is
// the stock TAIL line, verbatim, occurring exactly once in
// the assembled vertex.
const DRAW_VERT_OIT_DEPTH_VARYING = /* glsl */ `  // Weighted Blended OIT (Wave C, item 6): the view depth
  // the stage-2 accumulation fragment weights by.
  varying float vViewDepth;
`;
const DRAW_FRAG_OIT_DEPTH_VARYING = /* glsl */ `  // Weighted Blended OIT (Wave C, item 6): the view depth
  // from the vertex. Stage 1 declares it only; the
  // accumulation fragment that consumes it is stage 2.
  varying float vViewDepth;
`;
const DRAW_VERT_TAIL_POSITION = /* glsl */ `    gl_Position  = projectionMatrix * mvPos;`;

// Streaklet type (U7-7 M stage 2, lib/gpgpuParticleType.ts): one
// vertex per dot, one instance per particle. aStreaklet holds
// (offset x, offset y, diameter) in units of the main point's
// diameter; entry 0 is the main point (0, 0, 1). The offset is
// applied in the screen plane, in the same pixels gl_PointSize
// uses, so the cluster keeps its proportions at every distance
// and resolution.
const DRAW_VERT_STREAKLET_DECL = /* glsl */ `  attribute vec3 aStreaklet;
  uniform float uStreakletSize;
`;
const DRAW_VERT_POINT_SIZE = /* glsl */ `    gl_PointSize = max(0.5, uSize * sizeMul * (dist > 0.5 ? min(4.0, 500.0 / dist) : 1.0));`;
const DRAW_VERT_POINT_SIZE_STREAKLET = /* glsl */ `    float streakletMainPx = uSize * sizeMul * (dist > 0.5 ? min(4.0, 500.0 / dist) : 1.0) * uStreakletSize;
    gl_PointSize = max(0.5, streakletMainPx * aStreaklet.z);`;
const DRAW_VERT_STREAKLET_OFFSET = /* glsl */ `
    gl_Position.xy += aStreaklet.xy * streakletMainPx * 2.0 / max(uViewportSizePx, vec2(1.0)) * gl_Position.w;`;
const DRAW_VERT_OIT_DEPTH_WRITE = /* glsl */ `    vViewDepth = dist;
    gl_Position  = projectionMatrix * mvPos;`;

// Weighted Blended OIT accumulation (Wave C, item 6, stage 2
// — K6-4 / K6-7): the fragment-side chunk (the varying + the
// shared OIT uniforms + the weight and scene-depth twins,
// spliced where the oitDepth varying alone stood in stage 1)
// and the output replacement. The alpha the two passes share
// is the stock output line's alpha expression verbatim; the
// scene-depth fade (Pyro's form: a ready source fades the
// fragment against the opaque scene depth, no source keeps
// the legacy alpha) multiplies it BEFORE the weight, so the
// accumulation and the revealage see the same effective
// alpha. Accumulation writes (col * a * W, a * W) with
// W = kaloOitWeight(a, ...) (alpha carried once inside W —
// the isolated verification's form); revealage writes the
// plain alpha for the (ZERO, ONE_MINUS_SRC_COLOR) product.
const DRAW_FRAG_OIT_ACCUM_CHUNK = /* glsl */ `  // Weighted Blended OIT (Wave C, item 6): the view depth
  // from the vertex, consumed by the accumulation weight.
  varying float vViewDepth;
${OIT_ACCUM_UNIFORMS_GLSL}${OIT_WEIGHT_GLSL}${SCENE_DEPTH_GLSL}`;
const DRAW_FRAG_OUTPUT_LINE = /* glsl */ `    gl_FragColor = vec4(col, shapeAlpha * uOpacity * opacityMul * vPhaseMix * vDensityMul);`;
const DRAW_FRAG_OIT_OUTPUT = /* glsl */ `    float oitAlpha = shapeAlpha * uOpacity * opacityMul * vPhaseMix * vDensityMul;
    if (uOitDepthReady > 0.5) {
      float oitSceneDepth = kaloViewDepthFromBuffer(texture2D(uOitSceneDepth, gl_FragCoord.xy / uOitResolution).x, uOitCamNear, uOitCamFar);
      oitAlpha *= kaloDepthFadeFactor(oitSceneDepth, vViewDepth, uOitDepthSoftness);
    }
    float oitW = kaloOitWeight(oitAlpha, vViewDepth, uOitCenterDepth, uOitRadius, uOitWeightScale);
    if (uOitMode < 0.5) {
      gl_FragColor = vec4(col * oitAlpha * oitW, oitAlpha * oitW);
    } else {
      gl_FragColor = vec4(oitAlpha);
    }`;

// No-speed-fetch variant (GS-14 stage 2, candidate B): the
// stock velocity fetch + vSpeed write inside
// DRAW_VERT_MID_B, verbatim, occurring exactly once in the
// assembled vertex, and the write that replaces them while
// the variant stands. vSpeed is still written (the varying
// is declared in both stages) — with the constant the
// disabled consumers never read.
const DRAW_VERT_SPEED_FETCH = /* glsl */ `    vec3 vel      = texture2D(uVelTex, particleUv).xyz;
    vSpeed   = clamp(length(vel) / 80.0, 0.0, 1.0);`;
const DRAW_VERT_SPEED_OFF = /* glsl */ `    vSpeed   = 0.0;`;

// Point-cloud atlas supply (GS-14 stage 2, unit 3 = R-A):
// the atlas uniform block (spliced into the vertex while
// the variant stands), the stock fetch lines the variant
// reroutes — verbatim, each occurring exactly once in the
// assembled vertex — and their atlas forms. The reroutes
// keep the stock reads in place and override their
// results while uAtlasReady is up, so the stock lines
// stay intact for the other variants' replaces
// (no-speed-fetch, no-age-varyings) to compose with.
const DRAW_VERT_ATLAS_UNIFORMS = /* glsl */ `
  // Point-cloud atlas supply (GS-14 stage 2, unit 3 =
  // R-A): the registered cloud's rectangular atlas
  // (lib/attrPointCloudAtlas.ts) — position texture
  // (unitPositions xyz, normalised intensity w) and the
  // attribute texture (the cloud's normalised columns
  // verbatim). Read by texelFetch at integer coordinates;
  // uAtlasReady is the per-frame supply drive, and while
  // it is down every fetch below keeps the stock grid
  // read exactly.
  uniform sampler2D uAtlasPosTex;
  uniform sampler2D uAtlasAttrTex;
  uniform bool      uAtlasReady;
  uniform vec2      uAtlasDims;
  // The atlas position payload is unit space (bounding
  // radius 1); uAtlasWorldScale carries the same
  // worldScale the morph bake applies when it places
  // unit-space targets into the world
  // (gpgpuMorphScale * gpgpuBounceRadius * 0.48), so
  // the fetched position is scaled into world space at
  // the fetch (FIX-ATLAS-WORLDSCALE). The supply side
  // keeps the cloud itself in unit space.
  uniform float     uAtlasWorldScale;
`;
const DRAW_VERT_POS_FETCH = /* glsl */ `    vec2 particleUv = uSortEnabled ? texture2D(uSortTex, aTexCoord).xy : aTexCoord;
    vec4 posData  = texture2D(uPosTex, particleUv);`;
const DRAW_VERT_POS_FETCH_ATLAS = /* glsl */ `    vec2 particleUv = uSortEnabled ? texture2D(uSortTex, aTexCoord).xy : aTexCoord;
    vec4 posData  = texture2D(uPosTex, particleUv);
    // Atlas supply: while it stands, the position comes
    // from the cloud's own atlas texel — the draw
    // geometry enumerates the atlas texel centres, so
    // the floored coordinate is the point's exact texel.
    ivec2 atlasTexel = ivec2(0);
    if (uAtlasReady) {
      atlasTexel = ivec2(floor(aTexCoord * uAtlasDims));
      posData = texelFetch(uAtlasPosTex, atlasTexel, 0);
      // Unit space -> world space, the placement step
      // every other unit-space consumer performs (the
      // morph bake multiplies by worldScale as it
      // writes); .w is the normalised intensity and is
      // not a position, so only xyz is scaled.
      posData.xyz *= uAtlasWorldScale;
    }`;
const DRAW_VERT_VEL_AGE = /* glsl */ `    vec3 vel      = texture2D(uVelTex, particleUv).xyz;
    vSpeed   = clamp(length(vel) / 80.0, 0.0, 1.0);
    vNormAge = uAgeEnabled ? clamp(posData.w / max(uAgeMax, 0.001), 0.0, 1.0) : 0.5;
    vAge = posData.w;`;
const DRAW_VERT_VEL_AGE_ATLAS = /* glsl */ `    vec3 vel      = texture2D(uVelTex, particleUv).xyz;
    vSpeed   = clamp(length(vel) / 80.0, 0.0, 1.0);
    vNormAge = uAgeEnabled ? clamp(posData.w / max(uAgeMax, 0.001), 0.0, 1.0) : 0.5;
    vAge = posData.w;
    // Atlas supply: the atlas carries no simulation
    // state — speed resolves to zero and the age reads
    // to their neutral values (posData.w here is the
    // cloud's normalised intensity, never an age).
    if (uAtlasReady) {
      vSpeed = 0.0;
      vNormAge = 0.5;
      vAge = 0.0;
    }`;
// The no-age-varyings composition: that variant drops
// the vAge declaration and write, so the atlas override
// must not write vAge either while both stand.
const DRAW_VERT_VEL_AGE_ATLAS_NOAGE = /* glsl */ `    vec3 vel      = texture2D(uVelTex, particleUv).xyz;
    vSpeed   = clamp(length(vel) / 80.0, 0.0, 1.0);
    vNormAge = uAgeEnabled ? clamp(posData.w / max(uAgeMax, 0.001), 0.0, 1.0) : 0.5;
    vAge = posData.w;
    // Atlas supply: as DRAW_VERT_VEL_AGE_ATLAS, minus
    // the vAge write — the no-age-varyings variant drops
    // the varying itself.
    if (uAtlasReady) {
      vSpeed = 0.0;
      vNormAge = 0.5;
    }`;
const DRAW_VERT_ATTR_FETCH = /* glsl */ `      vec4 attrData = texture2D(uAttrTex, particleUv);`;
const DRAW_VERT_ATTR_FETCH_ATLAS = /* glsl */ `      vec4 attrData = texture2D(uAttrTex, particleUv);
      // Atlas supply: the attribute drives read the
      // cloud's own columns from the atlas attribute
      // texture (slot index = cloud column index:
      // x / y / z / intensity).
      if (uAtlasReady) attrData = texelFetch(uAtlasAttrTex, atlasTexel, 0);`;

// No-seed / no-light-shadow / no-age varyings (GS-14
// stage 3, S5): the stock lines the variant transforms
// remove or rewrite, verbatim. Each occurs exactly once
// in its assembled shader (the declarations in the
// MID_A / fragment head blocks, the writes in
// DRAW_VERT_MID_B, the multiplies in DRAW_FRAG_TAIL).
const DRAW_VERT_SEED_WRITE = /* glsl */ `    vSeed    = dmHash11(dot(aTexCoord, vec2(127.1, 311.7)));
`;
const DRAW_VERT_LIGHT_WRITE = /* glsl */ `    vLightMul = uLightEnabled
      ? kaloLightMultiplier(worldPos, uLightPos, uLightIntensity, uLightRadius, uLightConeEnabled, uLightConeAngleDeg, uLightConeDir)
      : 1.0;
`;
const DRAW_VERT_SHADOW_WRITE = /* glsl */ `    vShadowMul = kaloShadowMultiplier(worldPos);
`;
const DRAW_VERT_AGE_WRITE = /* glsl */ `    vAge = posData.w;
`;
const DRAW_VERT_SEED_DECL = /* glsl */ `  varying float vSeed;
`;
const DRAW_VERT_LIGHT_DECL = /* glsl */ `  varying float vLightMul;
`;
const DRAW_VERT_SHADOW_DECL = /* glsl */ `  varying float vShadowMul;
`;
const DRAW_VERT_NORMAGE_DECL = /* glsl */ `  varying float vNormAge;
`;
const DRAW_VERT_NORMAGE_GLOBAL = /* glsl */ `  float vNormAge;
`;
const DRAW_VERT_AGE_DECL_BLOCK = /* glsl */ `  // Sprite rotation (Phase AX): the raw particle age, for the
  // fragment's age-driven sprite angle (lib/spriteRotation.ts).
  varying float vAge;
`;
const DRAW_FRAG_SEED_DECL = /* glsl */ `  varying float vSeed;
`;
const DRAW_FRAG_LIGHT_DECL = /* glsl */ `  varying float vLightMul;
`;
const DRAW_FRAG_SHADOW_DECL = /* glsl */ `  varying float vShadowMul;
`;
const DRAW_FRAG_NORMAGE_DECL = /* glsl */ `  varying float vNormAge;
`;
const DRAW_FRAG_AGE_DECL = /* glsl */ `  varying float vAge;
`;
const DRAW_FRAG_LIGHT_MUL = /* glsl */ `    col *= vLightMul;
`;
const DRAW_FRAG_SHADOW_MUL = /* glsl */ `    col *= vShadowMul;
`;

export function buildDrawVert(options?: DrawShaderVariantOptions): string {
  const crack = !!options?.vellumCrack;
  const layerMat = !!options?.layerMat;
  const streaklet = !!options?.streaklet;
  const cluster = !!options?.clusterColor;
  const shadowMap = !!options?.shadowMap;
  const shadowTunnel = !!options?.shadowTunnel;
  const ruleDisplay = !!options?.ruleDisplay;
  const groupDisplay = !!options?.groupDisplay;
  const ruleDisplayMerged = ruleDisplay && !!options?.ruleDisplayMerged;
  const rulePose = !!options?.rulePose;
  const lightUnits = !!options?.lightUnits;
  const spinChannel = !!options?.spinChannel;
  const spriteFrameChannel = !!options?.spriteFrameChannel;
  const ageFreeSize = !!options?.ageFreeSize;
  const gm = !!options?.groupMaterials;
  const noSeedVarying = !!options?.noSeedVarying;
  // The tunnel compute writes vShadowMul, so the
  // light/shadow variant never stands alongside it (the
  // predicate already implies this: the tunnel requires
  // the shadow supply the variant requires off).
  const noLightShadowVaryings = !!options?.noLightShadowVaryings && !shadowTunnel;
  const noAgeVaryings = !!options?.noAgeVaryings;
  // The sprite frame channel compute reads `vel` itself,
  // so the no-speed-fetch variant never stands alongside it.
  const noSpeedFetch = !!options?.noSpeedFetch && !spriteFrameChannel;
  const pointCloudAtlas = !!options?.pointCloudAtlas;
  // The accumulation variant (stage 2) consumes the view
  // depth, so it stands the oitDepth splices up itself.
  const oitDepth = !!options?.oitDepth || !!options?.oitAccum;
  const vert = DRAW_VERT_HEAD
    + (crack ? DRAW_VERT_CRACK_UNIFORMS : '')
    + (streaklet ? DRAW_VERT_STREAKLET_DECL : '')
    + (layerMat ? DRAW_VERT_LAYERMAT_UNIFORMS : '')
    + (cluster ? DRAW_VERT_CLUSTER_UNIFORMS : '')
    + (gm ? GM_VERT_UNIFORMS : '')
    + (shadowTunnel ? DRAW_VERT_SHADOWTUNNEL_UNIFORMS : '')
    + (ruleDisplay ? (ruleDisplayMerged ? DRAW_VERT_RULE_DISPLAY_UNIFORMS_MERGED : DRAW_VERT_RULE_DISPLAY_UNIFORMS) : '')
    + (groupDisplay ? DRAW_VERT_GROUP_DISPLAY_UNIFORMS : '')
    + (lightUnits ? EXTRA_LIGHT_UNITS.map((n) => lightUnitUniformsGlsl(n)).join('') : '')
    + (spinChannel ? DRAW_VERT_SPIN_UNIFORMS : '')
    + (rulePose ? DRAW_VERT_POSE_UNIFORMS : '')
    + (spriteFrameChannel ? DRAW_VERT_SPRITE_FRAME_UNIFORMS : '')
    + (spriteFrameChannel && !ruleDisplay ? DRAW_VERT_SPRITE_FRAME_REP_UNIFORMS : '')
    + (ageFreeSize ? ageFreeEvalGlsl('size') : '')
    + (pointCloudAtlas ? DRAW_VERT_ATLAS_UNIFORMS : '')
    + DRAW_VERT_MID_A
    + (crack ? DRAW_VERT_CRACK_VARYING : '')
    + (layerMat ? DRAW_VERT_LAYERMAT_VARYING : '')
    + (cluster ? DRAW_VERT_CLUSTER_VARYING : '')
    + (gm ? GM_VERT_VARYING : '')
    + (shadowMap ? DRAW_VERT_SHADOWMAP_VARYING : '')
    + (shadowMap ? LIGHT_SHADOW_GLSL : '')
    + (shadowTunnel ? DRAW_VERT_SHADOWTUNNEL_FN : '')
    + (spinChannel ? DRAW_VERT_SPIN_VARYING : '')
    + (rulePose ? DRAW_VERT_POSE_VARYING : '')
    + (spriteFrameChannel ? DRAW_VERT_SPRITE_FRAME_VARYING : '')
    + (oitDepth ? DRAW_VERT_OIT_DEPTH_VARYING : '')
    + DRAW_VERT_MID_B
    + (crack ? DRAW_VERT_CRACK_COMPUTE : '')
    + (layerMat ? DRAW_VERT_LAYERMAT_COMPUTE : '')
    + (cluster ? DRAW_VERT_CLUSTER_COMPUTE : '')
    + (gm ? gmVertCompute('particleUv') : '')
    + (shadowMap ? DRAW_VERT_SHADOWMAP_COMPUTE : '')
    + (shadowTunnel ? DRAW_VERT_SHADOWTUNNEL_COMPUTE : '')
    + (ruleDisplay ? (ruleDisplayMerged ? DRAW_VERT_RULE_DISPLAY_COMPUTE_MERGED : DRAW_VERT_RULE_DISPLAY_COMPUTE) : '')
    + (rulePose ? DRAW_VERT_POSE_COMPUTE : '')
    + (lightUnits ? EXTRA_LIGHT_UNITS.map((n) => lightUnitComputeGlsl(n)).join('') : '')
    + (spinChannel ? DRAW_VERT_SPIN_COMPUTE : '')
    + (spriteFrameChannel ? (ruleDisplayMerged ? DRAW_VERT_SPRITE_FRAME_COMPUTE_MERGED : DRAW_VERT_SPRITE_FRAME_COMPUTE) : '')
    + (groupDisplay ? DRAW_VERT_GROUP_DISPLAY_COMPUTE : '')
    + DRAW_VERT_TAIL;
  // Age free curve (B4): the size target's evaluation swaps
  // to the free curve while the variant stands. The replace
  // target is the stock call, verbatim, occurring exactly
  // once in the assembled vertex.
  // Point-cloud atlas supply (unit 3 = R-A): the fetch
  // reroutes go first — their replacement texts keep the
  // stock lines at their heads, so the later variants'
  // replaces (no-speed-fetch, no-age-varyings) still find
  // their verbatim targets inside them and compose.
  let out = vert;
  if (pointCloudAtlas) {
    out = out.replace(DRAW_VERT_POS_FETCH, DRAW_VERT_POS_FETCH_ATLAS);
    out = out.replace(DRAW_VERT_VEL_AGE, noAgeVaryings ? DRAW_VERT_VEL_AGE_ATLAS_NOAGE : DRAW_VERT_VEL_AGE_ATLAS);
    out = out.replace(DRAW_VERT_ATTR_FETCH, DRAW_VERT_ATTR_FETCH_ATLAS);
  }
  if (ageFreeSize) out = out.replace(DRAW_AGE_CURVE5_SIZE_CALL, DRAW_AGE_FREE_SIZE_CALL);
  // OIT view depth (K6-6): the write goes immediately in
  // front of the TAIL's gl_Position, where `dist` is in
  // scope. The replace target is the stock line, verbatim,
  // occurring exactly once in the assembled vertex.
  if (oitDepth) out = out.replace(DRAW_VERT_TAIL_POSITION, DRAW_VERT_OIT_DEPTH_WRITE);
  if (streaklet) {
    out = out.replace(DRAW_VERT_POINT_SIZE, DRAW_VERT_POINT_SIZE_STREAKLET);
    out = out.replace(DRAW_VERT_TAIL_POSITION, DRAW_VERT_TAIL_POSITION + DRAW_VERT_STREAKLET_OFFSET);
  }

  // No-seed-varying (GS-14 stage 3, S5): the vSeed hash
  // and the varying leave the vertex while no consumer
  // of vSeed can be live.
  if (noSeedVarying) {
    out = out.replace(DRAW_VERT_SEED_WRITE, '');
    out = out.replace(DRAW_VERT_SEED_DECL, '');
  }
  // No-light/shadow-varyings (GS-14 stage 3, S5): both
  // computations and both varyings leave the vertex
  // while the light is disabled and the shadow supply
  // is off.
  if (noLightShadowVaryings) {
    out = out.replace(DRAW_VERT_LIGHT_WRITE, '');
    out = out.replace(DRAW_VERT_SHADOW_WRITE, '');
    out = out.replace(DRAW_VERT_LIGHT_DECL, '');
    out = out.replace(DRAW_VERT_SHADOW_DECL, '');
  }
  // No-age-varyings (GS-14 stage 3, S5): vNormAge stays
  // as a plain global (the vertex's own size drives and
  // the sprite frame channel compute read the same
  // value; only the transfer leaves), and the vAge
  // write and declaration leave.
  if (noAgeVaryings) {
    out = out.replace(DRAW_VERT_NORMAGE_DECL, DRAW_VERT_NORMAGE_GLOBAL);
    out = out.replace(DRAW_VERT_AGE_WRITE, '');
    out = out.replace(DRAW_VERT_AGE_DECL_BLOCK, '');
  }
  // No-speed-fetch variant (GS-14 stage 2, candidate B):
  // the velocity fetch and the vSpeed computation leave
  // the vertex while no consumer of vSpeed can be live.
  // The replace target is the stock pair, verbatim,
  // occurring exactly once in the assembled vertex.
  if (noSpeedFetch) out = out.replace(DRAW_VERT_SPEED_FETCH, DRAW_VERT_SPEED_OFF);
  // Field generation: the generated function splices right
  // after the noise chunk it builds on, and the vertex's two
  // stock field calls swap to it.
  if (options?.fieldGenGlsl) {
    out = out.replace(
      NOISE_MAP_GLSL,
      `${NOISE_MAP_GLSL}\n${options.fieldGenGlsl}`,
    );
    out = out.split(
      'kaloNoiseMap01(worldPos, uNoiseMapScale, uNoiseMapEvolve, uNoiseMapTime, uNoiseMapKind, uNoiseMapOctaves)',
    ).join('kaloFieldGen01(worldPos)');
  }
  return out;
}

export const DRAW_VERT = buildDrawVert();
export const DRAW_VERT_PHASE19 = buildDrawVert({ vellumCrack: true });
export const DRAW_VERT_PHASE20 = buildDrawVert({ clusterColor: true });
export const DRAW_VERT_PHASE23 = buildDrawVert({ shadowMap: true });
export const DRAW_VERT_SHADOW_TUNNEL = buildDrawVert({ shadowTunnel: true });
export const DRAW_VERT_LIGHT_UNITS = buildDrawVert({ lightUnits: true });
export const DRAW_VERT_OIT_DEPTH = buildDrawVert({ oitDepth: true });
export const DRAW_VERT_OIT_ACCUM = buildDrawVert({ oitAccum: true });

// ── Draw fragment ──
const DRAW_FRAG_HEAD = /* glsl */ `
  precision highp float;
  uniform vec3  uColor;
  uniform float uOpacity;
  uniform bool  uVelColorEnabled;
  uniform float uVelColorHueMin;
  uniform float uVelColorHueMax;
  uniform float uVelColorSaturation;
  uniform bool  uAgeEnabled;
  uniform float uAgeFadeIn;
  uniform float uAgeFadeOut;
  uniform bool  uAgeColorEnabled;
  uniform vec3  uAgeColorYoung;
  uniform vec3  uAgeColorOld;
  uniform bool  uParticleLifeEnabled;
  uniform int   uPointShape;
  // Kinetix Color gradient (B2): 3-stop LUT + driver. Driver ids:
  // 0 life, 1 velocity, 2 spatial, 3 prism, 4 image (samples the
  // user image by particle position; life LUT fallback while no
  // image is ready), 5 blackbody, 6 height (Phase L: world Y mapped
  // through the LUT — terrain-style height shading), 7 noise
  // (Phase AY: the noise field value at the particle position —
  // colour decided by the field, not by age or a random seed).
  uniform bool      uGradEnabled;
  uniform int       uGradDriver;
  uniform sampler2D uGradLut;
  uniform float     uGradSpatialScale;
  uniform float     uGradTime;
  uniform sampler2D uGradImageTex;
  uniform bool      uGradImageReady;
  uniform float     uGradImageScale;
  // Noise field map (Phase AY): shared field parameters (the
  // vertex consumes the same field for size / displacement).
  uniform float     uNoiseMapScale;
  uniform float     uNoiseMapEvolve;
  uniform float     uNoiseMapTime;
  uniform float     uNoiseMapKind;
  uniform float     uNoiseMapOctaves;
  // Age curve (Phase U): opacity multiplier over normalised age.
  uniform bool      uAgeCurveOpacityEnabled;
  uniform float     uAgeCurveOpacity[5];
  // Layer Map (Phase U): opacity modulated by the gradient image.
  uniform float     uMapOpacityAmount;
  // Per-property opacity map + raster mask clip (Phase X): the
  // opacity map replaces the common image for opacity when ready;
  // the mask clip discards fragments whose position falls in a
  // rejected mask region (mode 1 = clip; mode 2 = shape is baked
  // into placement and needs no fragment action).
  uniform sampler2D uMapOpacityTex;
  uniform bool      uMapOpacityReady;
  uniform sampler2D uMaskTex;
  uniform bool      uMaskReady;
  uniform int       uMaskMode;
  uniform float     uMaskThreshold;
  uniform bool      uMaskInvert;
  // Sprite image (Phase U): when ready, the sprite's shape comes
  // from the user image (luminance baked into the texture) instead
  // of the procedural point shapes.
  uniform sampler2D uSpriteImageTex;
  uniform bool      uSpriteImageReady;
  // Sprite sheet (Phase AD): cols x rows flipbook over the sprite
  // image. Mode 0 = age, 1 = fps clock (uGradTime), 2 = per-
  // particle seed. At 1x1 the frame is 0 and the UV remap is the
  // exact identity (see SPRITE_SHEET_GLSL below).
  uniform float     uSpriteSheetCols;
  uniform float     uSpriteSheetRows;
  uniform float     uSpriteSheetMode;
  uniform float     uSpriteSheetFps;
  uniform bool      uSpriteSheetLoop;
  // Sprite rotation (Phase AX): angle = initial + speed · seedMul
  // · ∫exp(−damping·a)da over the particle age (vAge). Initial /
  // speed arrive in radians (converted at the uniform site). Both
  // 0 (the defaults) skip the rotation entirely — the legacy
  // sampling below is then verbatim. TS twin: lib/spriteRotation.ts.
  uniform float     uSpriteRotInitial;
  uniform float     uSpriteRotSpeed;
  uniform float     uSpriteRotDamping;
  uniform float     uSpriteRotRandom;
  varying float vSpeed;
  varying float vNormAge;
  varying float vAge;
  varying float vPhaseMix;
  varying float vPlBright;
  varying float vAttrBright;
  varying vec3 vAttrColor;
  varying float vSeed;
  varying vec3 vWorldPos;
  varying float vLightMul;
  varying float vShadowMul;
  varying float vDensityMul;
`;
const DRAW_FRAG_SPIN_VARYING = /* glsl */ `  // Spin channel (Grammar 2.0 stage 2, B3): the accumulated
  // angle from the vertex (the spin state texture's .x).
  varying float vSpinAngle;
`;
const DRAW_FRAG_SPRITE_FRAME_VARYING = /* glsl */ `  // Sprite frame channel (Limit plan stage 4, S3): the
  // frame the vertex decided from the channel value; the
  // fragment only remaps the UV with it.
  varying float vSpriteFrame;
`;
// Sprite frame channel (S3): while the variant stands, the
// fragment's kaloSpriteFrame call (stock string, verbatim,
// occurring exactly once in the assembled fragment) is
// replaced by the vertex-decided frame. The stock string is
// untouched.
const DRAW_FRAG_SPRITE_FRAME_CALL = /* glsl */ `float spriteFrame = kaloSpriteFrame(uSpriteSheetCols, uSpriteSheetRows, uSpriteSheetMode, uSpriteSheetFps, uSpriteSheetLoop, vNormAge, uGradTime, vSeed);`;
const DRAW_FRAG_SPRITE_FRAME_CALL_CHANNEL = /* glsl */ `float spriteFrame = vSpriteFrame;`;

const DRAW_FRAG_SPRITE_SHADE_DECL = /* glsl */ `uniform float uSpriteShadeStrength;
uniform vec2 uSpriteShadeLightDir;
uniform vec2 uSpriteShadeTexSize;

// Sprite shading (unit sprite-smoke-shading, candidate A):
// wrap diffuse of a pseudo-normal against the configured 2D
// light direction; the light's z is fixed at 0.7, the layer
// point shader's SDF ball lighting form (uSdfLight). The
// wrap (0.5) keeps the terminator soft, the way volume
// sprites shade in DCC tools; the factor never exceeds 1
// and strength 0 returns exactly 1.
float kaloSpriteShadeMul(vec3 spriteN) {
  vec3 spriteL = normalize(vec3(uSpriteShadeLightDir, 0.7));
  float spriteDiff = clamp((dot(spriteN, spriteL) + 0.5) / 1.5, 0.0, 1.0);
  return mix(1.0, 0.3 + 0.7 * spriteDiff, clamp(uSpriteShadeStrength, 0.0, 1.0));
}
`;
const DRAW_FRAG_SHAPE_BLOCK = /* glsl */ `    // Point shape: a ready sprite image (Phase U) takes priority —
    // its baked luminance IS the shape. Otherwise 0 keeps the legacy
    // soft disc exactly; kinds 1..11 use the shared shape masks
    // (Kinetix integration B1b), the same set the layer point shader
    // exposes through sdfShape.
    float shapeAlpha;
    if (uSpriteImageReady) {
      // gl_PointCoord y grows downward; the sprite texture holds the
      // image top at v=1, so v = 1 - y draws the image upright.
      // Phase AD: the sheet remap generalises that UV — at 1x1 it
      // is exactly the legacy expression (frame 0, (0+x)/1,
      // 1-(0+y)/1), so single-image sprites are bit-identical.
      float spriteFrame = kaloSpriteFrame(uSpriteSheetCols, uSpriteSheetRows, uSpriteSheetMode, uSpriteSheetFps, uSpriteSheetLoop, vNormAge, uGradTime, vSeed);
      shapeAlpha = texture2D(uSpriteImageTex, kaloSpriteSheetUv(pc + 0.5, uSpriteSheetCols, uSpriteSheetRows, spriteFrame)).r;
      if (shapeAlpha < 0.01) discard;
    } else if (uPointShape == 0) {
      shapeAlpha = smoothstep(0.5, 0.12, d);
    } else {
      vec2 pq = pc * 2.0;
      pq.y = -pq.y;
      shapeAlpha = particleShapeMask(uPointShape, pq, vSeed);
      if (shapeAlpha < 0.01) discard;
    }
`;
const DRAW_FRAG_SHAPE_BLOCK_SPRITE_SHADE = /* glsl */ `    // Point shape: a ready sprite image (Phase U) takes priority —
    // its baked luminance IS the shape. Otherwise 0 keeps the legacy
    // soft disc exactly; kinds 1..11 use the shared shape masks
    // (Kinetix integration B1b), the same set the layer point shader
    // exposes through sdfShape.
    // Sprite shading variant (unit sprite-smoke-shading,
    // candidate A): while this block stands, the shape's own
    // height field also yields a pseudo-normal — the sprite
    // image's baked luminance by two extra taps on the same
    // sampler, the soft disc analytically, the shape masks
    // by finite differences — and col is multiplied by the
    // wrap diffuse factor (kaloSpriteShadeMul). The alpha
    // shape is untouched; only the colour is shaded.
    float shapeAlpha;
    float spriteShadeMul = 1.0;
    if (uSpriteImageReady) {
      // gl_PointCoord y grows downward; the sprite texture holds the
      // image top at v=1, so v = 1 - y draws the image upright.
      // Phase AD: the sheet remap generalises that UV — at 1x1 it
      // is exactly the legacy expression (frame 0, (0+x)/1,
      // 1-(0+y)/1), so single-image sprites are bit-identical.
      float spriteFrame = kaloSpriteFrame(uSpriteSheetCols, uSpriteSheetRows, uSpriteSheetMode, uSpriteSheetFps, uSpriteSheetLoop, vNormAge, uGradTime, vSeed);
      vec2 spriteUv = kaloSpriteSheetUv(pc + 0.5, uSpriteSheetCols, uSpriteSheetRows, spriteFrame);
      shapeAlpha = texture2D(uSpriteImageTex, spriteUv).r;
      if (shapeAlpha < 0.01) discard;
      vec2 spriteTexel = 1.0 / max(uSpriteShadeTexSize, vec2(1.0));
      float spriteHx = texture2D(uSpriteImageTex, spriteUv + vec2(spriteTexel.x, 0.0)).r;
      float spriteHy = texture2D(uSpriteImageTex, spriteUv + vec2(0.0, spriteTexel.y)).r;
      spriteShadeMul = kaloSpriteShadeMul(normalize(vec3(-(spriteHx - shapeAlpha) * 4.0, -(spriteHy - shapeAlpha) * 4.0, 1.0)));
    } else if (uPointShape == 0) {
      shapeAlpha = smoothstep(0.5, 0.12, d);
      vec2 spriteNp = pc * 2.0;
      spriteShadeMul = kaloSpriteShadeMul(normalize(vec3(spriteNp.x, -spriteNp.y, max(0.001, sqrt(max(0.0, 1.0 - dot(spriteNp, spriteNp)))))));
    } else {
      vec2 pq = pc * 2.0;
      pq.y = -pq.y;
      shapeAlpha = particleShapeMask(uPointShape, pq, vSeed);
      if (shapeAlpha < 0.01) discard;
      float spriteMaskEps = 0.05;
      float spriteMx = particleShapeMask(uPointShape, pq + vec2(spriteMaskEps, 0.0), vSeed);
      float spriteMy = particleShapeMask(uPointShape, pq + vec2(0.0, spriteMaskEps), vSeed);
      spriteShadeMul = kaloSpriteShadeMul(normalize(vec3(-(spriteMx - shapeAlpha) / spriteMaskEps * 0.3, -(spriteMy - shapeAlpha) / spriteMaskEps * 0.3, 1.0)));
    }
    col *= spriteShadeMul;`;
const DRAW_FRAG_SPRITE_COLOR_DECL = /* glsl */ `  // Sprite image colour (U7-5 stage 1, #486, C-7): the
  // colour bake of the sprite image (lib/spriteImageTexture
  // .ts — rgb = the image's colour, a = the same luminance
  // * alpha the monochrome bake carries in .r). Declared
  // only in this variant; the stock string stays
  // byte-identical.
  uniform sampler2D uSpriteImageColorTex;
  uniform bool      uSpriteImageColorReady;
`;
const DRAW_FRAG_SHAPE_BLOCK_SPRITE_COLOR = /* glsl */ `    // Point shape: a ready sprite image (Phase U) takes priority —
    // its baked luminance IS the shape. Otherwise 0 keeps the legacy
    // soft disc exactly; kinds 1..11 use the shared shape masks
    // (Kinetix integration B1b), the same set the layer point shader
    // exposes through sdfShape.
    // Sprite colour variant (#486, C-7): while the colour
    // bake stands, the sprite branch takes the image's own
    // colour into col; the shape alpha comes from the
    // colour bake's alpha channel, which carries exactly
    // the monochrome bake's luminance, so the silhouette
    // is unchanged. While the colour bake is not ready the
    // branch is the stock monochrome read verbatim.
    float shapeAlpha;
    if (uSpriteImageReady) {
      // gl_PointCoord y grows downward; the sprite texture holds the
      // image top at v=1, so v = 1 - y draws the image upright.
      // Phase AD: the sheet remap generalises that UV — at 1x1 it
      // is exactly the legacy expression (frame 0, (0+x)/1,
      // 1-(0+y)/1), so single-image sprites are bit-identical.
      float spriteFrame = kaloSpriteFrame(uSpriteSheetCols, uSpriteSheetRows, uSpriteSheetMode, uSpriteSheetFps, uSpriteSheetLoop, vNormAge, uGradTime, vSeed);
      vec2 spriteUv = kaloSpriteSheetUv(pc + 0.5, uSpriteSheetCols, uSpriteSheetRows, spriteFrame);
      vec4 spriteColorTexel = texture2D(uSpriteImageColorTex, spriteUv);
      shapeAlpha = uSpriteImageColorReady ? spriteColorTexel.a : texture2D(uSpriteImageTex, spriteUv).r;
      if (shapeAlpha < 0.01) discard;
      if (uSpriteImageColorReady) col = spriteColorTexel.rgb;
    } else if (uPointShape == 0) {
      shapeAlpha = smoothstep(0.5, 0.12, d);
    } else {
      vec2 pq = pc * 2.0;
      pq.y = -pq.y;
      shapeAlpha = particleShapeMask(uPointShape, pq, vSeed);
      if (shapeAlpha < 0.01) discard;
    }
`;
const DRAW_FRAG_SHAPE_BLOCK_SPRITE_SHADE_COLOR = /* glsl */ `    // Point shape: a ready sprite image (Phase U) takes priority —
    // its baked luminance IS the shape. Otherwise 0 keeps the legacy
    // soft disc exactly; kinds 1..11 use the shared shape masks
    // (Kinetix integration B1b), the same set the layer point shader
    // exposes through sdfShape.
    // Sprite shading variant (unit sprite-smoke-shading,
    // candidate A): while this block stands, the shape's own
    // height field also yields a pseudo-normal — the sprite
    // image's baked luminance by two extra taps on the same
    // sampler, the soft disc analytically, the shape masks
    // by finite differences — and col is multiplied by the
    // wrap diffuse factor (kaloSpriteShadeMul). The alpha
    // shape is untouched; only the colour is shaded.
    // Sprite colour (#486, C-7) composes on top: the image
    // colour enters col inside the sprite branch, before
    // the shading multiply at the block's tail, so the
    // shading shades the image colour too.
    float shapeAlpha;
    float spriteShadeMul = 1.0;
    if (uSpriteImageReady) {
      // gl_PointCoord y grows downward; the sprite texture holds the
      // image top at v=1, so v = 1 - y draws the image upright.
      // Phase AD: the sheet remap generalises that UV — at 1x1 it
      // is exactly the legacy expression (frame 0, (0+x)/1,
      // 1-(0+y)/1), so single-image sprites are bit-identical.
      float spriteFrame = kaloSpriteFrame(uSpriteSheetCols, uSpriteSheetRows, uSpriteSheetMode, uSpriteSheetFps, uSpriteSheetLoop, vNormAge, uGradTime, vSeed);
      vec2 spriteUv = kaloSpriteSheetUv(pc + 0.5, uSpriteSheetCols, uSpriteSheetRows, spriteFrame);
      vec4 spriteColorTexel = texture2D(uSpriteImageColorTex, spriteUv);
      shapeAlpha = uSpriteImageColorReady ? spriteColorTexel.a : texture2D(uSpriteImageTex, spriteUv).r;
      if (shapeAlpha < 0.01) discard;
      if (uSpriteImageColorReady) col = spriteColorTexel.rgb;
      vec2 spriteTexel = 1.0 / max(uSpriteShadeTexSize, vec2(1.0));
      float spriteHx = texture2D(uSpriteImageTex, spriteUv + vec2(spriteTexel.x, 0.0)).r;
      float spriteHy = texture2D(uSpriteImageTex, spriteUv + vec2(0.0, spriteTexel.y)).r;
      spriteShadeMul = kaloSpriteShadeMul(normalize(vec3(-(spriteHx - shapeAlpha) * 4.0, -(spriteHy - shapeAlpha) * 4.0, 1.0)));
    } else if (uPointShape == 0) {
      shapeAlpha = smoothstep(0.5, 0.12, d);
      vec2 spriteNp = pc * 2.0;
      spriteShadeMul = kaloSpriteShadeMul(normalize(vec3(spriteNp.x, -spriteNp.y, max(0.001, sqrt(max(0.0, 1.0 - dot(spriteNp, spriteNp)))))));
    } else {
      vec2 pq = pc * 2.0;
      pq.y = -pq.y;
      shapeAlpha = particleShapeMask(uPointShape, pq, vSeed);
      if (shapeAlpha < 0.01) discard;
      float spriteMaskEps = 0.05;
      float spriteMx = particleShapeMask(uPointShape, pq + vec2(spriteMaskEps, 0.0), vSeed);
      float spriteMy = particleShapeMask(uPointShape, pq + vec2(0.0, spriteMaskEps), vSeed);
      spriteShadeMul = kaloSpriteShadeMul(normalize(vec3(-(spriteMx - shapeAlpha) / spriteMaskEps * 0.3, -(spriteMy - shapeAlpha) / spriteMaskEps * 0.3, 1.0)));
    }
    col *= spriteShadeMul;`;
const DRAW_FRAG_CRACK_VARYING = /* glsl */ `  varying float vCrack;
`;
const DRAW_VERT_LAYERMAT_UNIFORMS = /* glsl */ `  // Layer materials (mask unit 3): evaluated per-particle
  // materials (packing: lib/gpgpuMaterialLayerTexture.ts).
  uniform sampler2D uLayerMatTexA;
  uniform sampler2D uLayerMatTexB;
  uniform bool      uLayerMatEnabled;
`;
const DRAW_VERT_LAYERMAT_VARYING = /* glsl */ `  varying vec3 vLayerBaseColor;
  varying vec3 vLayerScalars;
  varying float vLayerMatOn;
`;
const DRAW_VERT_LAYERMAT_COMPUTE = /* glsl */ `    // Layer materials (mask unit 3): the particle's own
    // texel of the evaluated-material textures, in the
    // global texel layout like every other per-particle
    // read. Disabled leaves the flag at exactly 0.0 and the
    // fragment falls back to the flat uniforms.
    vLayerMatOn = 0.0;
    vLayerBaseColor = vec3(0.0);
    vLayerScalars = vec3(0.0);
    if (uLayerMatEnabled) {
      vec4 lmA = texture2D(uLayerMatTexA, particleUv);
      vec4 lmB = texture2D(uLayerMatTexB, particleUv);
      vLayerBaseColor = lmA.rgb;
      vLayerScalars = vec3(lmA.a, lmB.x, lmB.y);
      vLayerMatOn = 1.0;
    }
`;
const DRAW_FRAG_LAYERMAT_VARYING = /* glsl */ `  varying vec3 vLayerBaseColor;
  varying vec3 vLayerScalars;
  varying float vLayerMatOn;
`;
const DRAW_FRAG_CLUSTER_VARYING = /* glsl */ `  varying vec3 vClusterColor;
  varying float vClusterOn;
`;
const DRAW_FRAG_SHADOWMAP_VARYING = /* glsl */ `  // True shadow map (Phase 23, wiring stage 2): the vertex
  // factor (lib/lightShadowMap.ts kaloShadowFactor) and the
  // strength it is mixed by. The remaining shadow-map
  // uniforms live in the vertex only (the factor is computed
  // there); this stage declares just what the union below
  // consumes.
  varying float vShadowMapMul;
  uniform float uShadowMapStrength;
`;
const DRAW_FRAG_MID_A = /* glsl */ `
  ${PARTICLE_SHAPE_GLSL}

  ${AGE_CURVE_GLSL}

  ${NOISE_MAP_GLSL}

  ${SPRITE_SHEET_GLSL}

  vec3 hsv2rgb(float h, float s, float v) {
    vec3 p = abs(fract(vec3(h) + vec3(1.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0);
    return v * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), s);
  }

  vec3 hsl2rgb(float h, float s, float l) {
    vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
  }

  // Kinetix blackbody ramp (B2): heat falls as the particle ages and
  // rises with speed; the five stops are Kinetix's smoke / soot /
  // crimson / orange / white-hot values, re-implemented as GLSL.
  vec3 blackbodyColor(float tNorm, float speedNorm) {
    float heat = clamp((1.0 - tNorm) * 0.78 + speedNorm * 0.45, 0.0, 1.0);
    vec3 smoke   = vec3(0.08, 0.09, 0.11);
    vec3 soot    = vec3(0.22, 0.16, 0.18);
    vec3 crimson = vec3(0.84, 0.14, 0.04);
    vec3 orange  = vec3(1.0, 0.56, 0.08);
    vec3 white   = vec3(1.0, 0.96, 0.86);
    if (heat > 0.72) return mix(orange, white, (heat - 0.72) / 0.28);
    if (heat > 0.42) return mix(crimson, orange, (heat - 0.42) / 0.30);
    if (heat > 0.16) return mix(soot, crimson, (heat - 0.16) / 0.26);
    return mix(smoke, soot, heat / 0.16);
  }

  void main() {
    // Sprite rotation (Phase AX): rotate the point coord around
    // the sprite centre by the age-driven angle. Length is
    // rotation-invariant, so the discard circle is unchanged;
    // angle 0 (defaults) skips the rotation verbatim.
    float spriteRotAngle = 0.0;
    if (uSpriteRotInitial != 0.0 || uSpriteRotSpeed != 0.0) {
      float seedMul = 1.0 + (vSeed * 2.0 - 1.0) * uSpriteRotRandom;
      float ageInt = uSpriteRotDamping > 0.0
        ? (1.0 - exp(-uSpriteRotDamping * max(vAge, 0.0))) / uSpriteRotDamping
        : max(vAge, 0.0);
      spriteRotAngle = uSpriteRotInitial + uSpriteRotSpeed * seedMul * ageInt;
    }
    vec2 pc = gl_PointCoord - 0.5;
    if (spriteRotAngle != 0.0) {
      float ca = cos(spriteRotAngle);
      float sa = sin(spriteRotAngle);
      pc = mat2(ca, -sa, sa, ca) * pc;
    }
    float d = length(pc);
    if (d > 0.5) discard;

    vec3 col = uColor;
`;
const DRAW_FRAG_CLUSTER_ASSIGN = /* glsl */ `    // Rigid cluster colouring (Phase 20 stage 1): the cluster
    // colour replaces the BASE colour — the age / velocity
    // paths below and the gradient above them still win, in
    // the legacy priority order. vClusterOn is 0 unless the
    // vertex resolved a cluster colour for this particle.
    if (vClusterOn > 0.5) col = vClusterColor;
`;
const DRAW_FRAG_NODE_COLOR_ASSIGN = /* glsl */ `    // Node colour graph (stage 1): the authored graph's
    // result replaces the colour decision above (base /
    // age / velocity / gradient). The shading multipliers
    // below (particle-life brightness, crack, shadow,
    // light) still apply — they are shading, not the
    // colour decision.
    col = kaloNodeColor();
`;
const DRAW_FRAG_MID_B = /* glsl */ `    if (uAgeColorEnabled) {
      col = mix(uAgeColorYoung, uAgeColorOld, vNormAge);
    } else if (uVelColorEnabled) {
      float hue = mix(uVelColorHueMin, uVelColorHueMax, vSpeed) / 360.0;
      col = hsv2rgb(hue, uVelColorSaturation, 1.0);
    }
    // Kinetix Color gradient sits above the legacy colour paths: when
    // enabled it replaces the colour with the 3-stop LUT (or the prism
    // / blackbody procedural ramps). Kinetix driver semantics:
    // life t = age fraction; velocity t = 1 - normalised speed (fast
    // particles take the start colour); spatial t = distance from the
    // origin scaled; height t = world Y centred and scaled; prism =
    // HSL wheel over age + per-particle seed + time; blackbody = heat
    // ramp above.
    if (uGradEnabled) {
      if (uGradDriver == 3) {
        float hue = fract(vNormAge * 0.65 + vSeed * 0.35 + uGradTime * 0.06);
        col = hsl2rgb(hue, 0.85, 0.6);
      } else if (uGradDriver == 5) {
        col = blackbodyColor(vNormAge, vSpeed);
      } else if (uGradDriver == 4 && uGradImageReady) {
        // Image driver: the particle takes the colour of the user
        // image at its own position — world XY mapped over the
        // bounce sphere (uGradImageScale = 1 / (2 * bounceRadius)),
        // clamped at the edges. Mirrors Kinetix's image colour mode
        // (colour comes from the image, not from a gradient ramp).
        vec2 imageUv = clamp(vWorldPos.xy * uGradImageScale + 0.5, 0.0, 1.0);
        col = texture2D(uGradImageTex, imageUv).rgb;
      } else {
        float gt = vNormAge;
        if (uGradDriver == 1) {
          gt = 1.0 - vSpeed;
        } else if (uGradDriver == 2) {
          gt = clamp(length(vWorldPos) * uGradSpatialScale, 0.0, 1.0);
        } else if (uGradDriver == 6) {
          // Height driver (Phase L): world Y centred on 0, scaled by
          // the same slider the spatial driver uses — valleys take
          // the start colour, peaks the end colour.
          gt = clamp(0.5 + vWorldPos.y * uGradSpatialScale, 0.0, 1.0);
        } else if (uGradDriver == 7) {
          // Noise field driver (Phase AY): the LUT input is the
          // noise field value at the particle's own position —
          // the field is the ramp's data source (map source), and
          // with evolve > 0 the colours drift as the field evolves.
          gt = kaloNoiseMap01(vWorldPos, uNoiseMapScale, uNoiseMapEvolve, uNoiseMapTime, uNoiseMapKind, uNoiseMapOctaves);
        }
        col = texture2D(uGradLut, vec2(gt, 0.5)).rgb;
      }
    }
    // Particle Life: species differ ONLY by brightness (monochrome).
    if (uParticleLifeEnabled) {
      col *= vPlBright;
    }
`;
const DRAW_FRAG_CRACK_DARKEN = /* glsl */ `    // Vellum crack (Phase 19 stage 3): torn-seam texels read
    // darker (a cut face in shadow, monochrome as ever). vCrack
    // is exactly 0 unless the crack flag was computed.
    col *= 1.0 - 0.45 * vCrack;
`;
const DRAW_FRAG_SHADOWMAP_APPLY = /* glsl */ `    // True shadow map (Phase 23, wiring stage 2): union with
    // the Phase Z occlusion factor. Writing a = 1 - vShadowMul
    // (Phase Z shadow amount) and b = 1 - smapLit (shadow-map
    // amount, strength-mixed), the union shadow amount is
    // 1 - (1-a)(1-b), so the combined brightness is
    // (1-a)(1-b) = vShadowMul * smapLit. The vShadowMul half is
    // applied by the tail's multiplier chain right below; this
    // chunk applies the shadow-map half. smapLit is exactly
    // 1.0 at strength 0 or while the capture is not ready, so
    // this multiply is then a bit-exact identity.
    col *= mix(1.0, vShadowMapMul, uShadowMapStrength);
`;
// FIX-R2-PBR-DOUBLELIGHT: the stock tail is split into the
// leading light block and the rest, so the PBR variant can
// take the tail without the light block. The PBR apply chunk
// already applied the direct light once (the PBR core shades
// with the product light's own uniforms), so running the
// tail's vLightMul multiply on top of it counted the same
// direct light twice. The concatenation below is the stock
// tail byte-for-byte, so the non-PBR fragment is unchanged.
const DRAW_FRAG_TAIL_LIGHT = /* glsl */ `    // 3D light (Phase T): brightness from the light object, computed
    // per-particle in the vertex shader from the world position.
    // vLightMul is exactly 1.0 while the light is disabled (or the
    // particle sits outside its radius), so this multiply is a
    // bit-exact identity on the legacy path.
    col *= vLightMul;
`;
const DRAW_FRAG_TAIL_REST = /* glsl */ `    // Occlusion-map shadow (Phase Z): exactly 1.0 while the
    // shadow is disabled or strength is 0, so this multiply is a
    // bit-exact identity on the legacy path.
    col *= vShadowMul;
    // Named attributes (Phase AK): the brightness drive —
    // exactly 1.0 while the drive is off, so this multiply is a
    // bit-exact identity on the legacy path.
    col *= vAttrBright;
    // Colour drive (Phase CL): the per-point colour tint —
    // exactly vec3(1.0) while the drive is off, so this multiply
    // is a bit-exact identity on the legacy path. It sits in the
    // multiplier chain (with brightness / light / shadow) rather
    // than at the colour's assignment, so it tints whichever
    // colour source won instead of being overwritten by it.
    col *= vAttrColor;

    float ageFade = 1.0;
    if (uAgeEnabled) {
      // Fade strengthening (age-flicker fix): the effective fade
      // windows are twice the authored fractions (clamped to the
      // whole life), so the brightness step of a particle being
      // born or dying is spread over twice the time and its peak
      // per-frame slope is halved. An authored 0 keeps the legacy
      // step exactly (the user's explicit no-fade choice), and
      // mid-life is untouched once both windows are passed.
      float ageFadeInEff  = min(uAgeFadeIn * 2.0, 1.0);
      float ageFadeOutEff = min(uAgeFadeOut * 2.0, 1.0);
      ageFade  = smoothstep(0.0, ageFadeInEff, vNormAge);
      ageFade *= smoothstep(1.0, 1.0 - ageFadeOutEff, vNormAge);
    }
    // Age curve (Phase U): a multiplier layered on the legacy fade —
    // flat (all-ones) points keep the legacy alpha bit-exact.
    float opacityMul = ageFade;
    if (uAgeCurveOpacityEnabled) {
      opacityMul *= kaloEvalCurve5(vNormAge, uAgeCurveOpacity[0], uAgeCurveOpacity[1], uAgeCurveOpacity[2], uAgeCurveOpacity[3], uAgeCurveOpacity[4]);
    }
    // Layer Map (Phase U): opacity modulated by the gradient image's
    // luminance at the particle's own position. Phase X: a
    // dedicated opacity map, when ready, replaces the common image
    // for this property only.
    if (uMapOpacityAmount > 0.0) {
      if (uMapOpacityReady) {
        opacityMul *= kaloMapFactor(uMapOpacityTex, vWorldPos.xy, uGradImageScale, uMapOpacityAmount);
      } else if (uGradImageReady) {
        opacityMul *= kaloMapFactor(uGradImageTex, vWorldPos.xy, uGradImageScale, uMapOpacityAmount);
      }
    }
    // Raster mask clip (Phase X): live positions in rejected mask
    // regions are discarded, complementing the bake-time relocation
    // (particles move, so the mask is enforced where they are now).
    if (uMaskMode == 1 && uMaskReady) {
      float mLuma = kaloMapLuma(uMaskTex, vWorldPos.xy, uGradImageScale);
      if (uMaskInvert) mLuma = 1.0 - mLuma;
      if (mLuma < uMaskThreshold) discard;
    }

    // Point shape: a ready sprite image (Phase U) takes priority —
    // its baked luminance IS the shape. Otherwise 0 keeps the legacy
    // soft disc exactly; kinds 1..11 use the shared shape masks
    // (Kinetix integration B1b), the same set the layer point shader
    // exposes through sdfShape.
    float shapeAlpha;
    if (uSpriteImageReady) {
      // gl_PointCoord y grows downward; the sprite texture holds the
      // image top at v=1, so v = 1 - y draws the image upright.
      // Phase AD: the sheet remap generalises that UV — at 1x1 it
      // is exactly the legacy expression (frame 0, (0+x)/1,
      // 1-(0+y)/1), so single-image sprites are bit-identical.
      float spriteFrame = kaloSpriteFrame(uSpriteSheetCols, uSpriteSheetRows, uSpriteSheetMode, uSpriteSheetFps, uSpriteSheetLoop, vNormAge, uGradTime, vSeed);
      shapeAlpha = texture2D(uSpriteImageTex, kaloSpriteSheetUv(pc + 0.5, uSpriteSheetCols, uSpriteSheetRows, spriteFrame)).r;
      if (shapeAlpha < 0.01) discard;
    } else if (uPointShape == 0) {
      shapeAlpha = smoothstep(0.5, 0.12, d);
    } else {
      vec2 pq = pc * 2.0;
      pq.y = -pq.y;
      shapeAlpha = particleShapeMask(uPointShape, pq, vSeed);
      if (shapeAlpha < 0.01) discard;
    }

    gl_FragColor = vec4(col, shapeAlpha * uOpacity * opacityMul * vPhaseMix * vDensityMul);
  }
`;
const DRAW_FRAG_TAIL = DRAW_FRAG_TAIL_LIGHT + DRAW_FRAG_TAIL_REST;
const DRAW_FRAG_TAIL_PBR = /* glsl */ `    // PBR: the direct light was already applied once by the
    // apply chunk above (the PBR core shades with the product
    // light's own uniforms), so the stock tail's light
    // multiplier is omitted here — applying it again would
    // count the same direct light twice.
` + DRAW_FRAG_TAIL_REST;

// ── Phase 19 gate fix: string-level shader variants ──
// On the target GPU, ANY code-text change in these shaders
// breaks bit-identity with v2.00 — even code gated off by a
// false uniform (measured, see PHASE19_GATE_DIAGNOSIS). The
// Phase 19 additions therefore sit behind builder options:
// the default exports below are byte-identical to v2.00 and
// the *_PHASE19 exports are byte-identical to the Phase 19
// strings (both pinned by scripts/phase18-shader-hash.mjs).
// Spin channel (B3): in the spin variant the fragment's
// analytic sprite-rotation block (Phase AX closed form over
// the particle age) is replaced by the accumulated channel
// angle the vertex sampled. The replace target is the whole
// block, verbatim; the stock string is untouched.
const DRAW_FRAG_SPRITE_ROT_BLOCK = /* glsl */ `    float spriteRotAngle = 0.0;
    if (uSpriteRotInitial != 0.0 || uSpriteRotSpeed != 0.0) {
      float seedMul = 1.0 + (vSeed * 2.0 - 1.0) * uSpriteRotRandom;
      float ageInt = uSpriteRotDamping > 0.0
        ? (1.0 - exp(-uSpriteRotDamping * max(vAge, 0.0))) / uSpriteRotDamping
        : max(vAge, 0.0);
      spriteRotAngle = uSpriteRotInitial + uSpriteRotSpeed * seedMul * ageInt;
    }`;
const DRAW_FRAG_SPRITE_ROT_BLOCK_SPIN = /* glsl */ `    // Spin channel (Grammar 2.0 stage 2, B3): the angle is
    // the accumulated state the spin pass integrated, not
    // the Phase AX closed form — the analytic uniforms stay
    // declared (the passes fill them) but drive nothing
    // while the channel stands.
    float spriteRotAngle = vSpinAngle;`;
const DRAW_FRAG_POSE_VARYING = /* glsl */ `  varying float vPoseAngle;
  varying float vPoseAlign;
`;
// Rule pose (RULE-POSE): appended to whichever rotation
// block the fragment carries (analytic or spin channel) —
// while the particle's pose aligns, the vertex-resolved
// align angle replaces the sprite rotation outright.
const DRAW_FRAG_POSE_OVERRIDE = /* glsl */ `
    // Rule pose (RULE-POSE): while this particle's pose
    // aligns, the composed align direction replaces the
    // sprite rotation (analytic or spin-channel alike).
    if (vPoseAlign > 0.5) spriteRotAngle = vPoseAngle;`;

export function buildDrawFrag(options?: DrawShaderVariantOptions): string {
  const crack = !!options?.vellumCrack;
  const layerMat = !!options?.layerMat;
  const cluster = !!options?.clusterColor;
  const shadowMap = !!options?.shadowMap;
  const spinChannel = !!options?.spinChannel;
  const rulePose = !!options?.rulePose;
  const spriteFrameChannel = !!options?.spriteFrameChannel;
  const spriteShading = !!options?.spriteShading;
  const spriteColor = !!options?.spriteColor;
  const ageFreeOpacity = !!options?.ageFreeOpacity;
  const noSeedVarying = !!options?.noSeedVarying;
  const noLightShadowVaryings = !!options?.noLightShadowVaryings;
  const noAgeVaryings = !!options?.noAgeVaryings;
  const oitAccum = !!options?.oitAccum;
  const oitDepth = !!options?.oitDepth || oitAccum;
  const pbr = !!options?.pbr;
  const gm = !!options?.groupMaterials;
  const nodeColorGlsl = typeof options?.nodeColorGlsl === 'string' && options.nodeColorGlsl.length > 0
    ? options.nodeColorGlsl
    : null;
  const nodeMetallic = !!options?.nodeMetallic;
  const nodeRoughness = !!options?.nodeRoughness;
  let midA = DRAW_FRAG_MID_A;
  if (spinChannel) midA = midA.replace(DRAW_FRAG_SPRITE_ROT_BLOCK, DRAW_FRAG_SPRITE_ROT_BLOCK_SPIN);
  if (rulePose) {
    const rotBlock = spinChannel ? DRAW_FRAG_SPRITE_ROT_BLOCK_SPIN : DRAW_FRAG_SPRITE_ROT_BLOCK;
    midA = midA.replace(rotBlock, rotBlock + DRAW_FRAG_POSE_OVERRIDE);
  }
  const frag = DRAW_FRAG_HEAD
    + (crack ? DRAW_FRAG_CRACK_VARYING : '')
    + (cluster ? DRAW_FRAG_CLUSTER_VARYING : '')
    + (gm ? GM_FRAG_VARYING : '')
    + (layerMat ? DRAW_FRAG_LAYERMAT_VARYING : '')
    + (shadowMap ? DRAW_FRAG_SHADOWMAP_VARYING : '')
    + (spinChannel ? DRAW_FRAG_SPIN_VARYING : '')
    + (rulePose ? DRAW_FRAG_POSE_VARYING : '')
    + (spriteFrameChannel ? DRAW_FRAG_SPRITE_FRAME_VARYING : '')
    + (oitAccum ? DRAW_FRAG_OIT_ACCUM_CHUNK : (oitDepth ? DRAW_FRAG_OIT_DEPTH_VARYING : ''))
    + (ageFreeOpacity ? ageFreeEvalGlsl('opacity') : '')
    + (nodeColorGlsl ? `\n${nodeColorGlsl}\n` : '')
    + (pbr ? (gm ? gmRewritePbrChunk(PBR_MATERIAL_GLSL) : PBR_MATERIAL_GLSL) : '')
    + (spriteShading ? DRAW_FRAG_SPRITE_SHADE_DECL : '')
    + (spriteColor ? DRAW_FRAG_SPRITE_COLOR_DECL : '')
    + midA
    + (cluster ? DRAW_FRAG_CLUSTER_ASSIGN : '')
    + (gm ? '/*__GM_ASSIGN__*/' : '')
    + DRAW_FRAG_MID_B
    + (nodeColorGlsl ? DRAW_FRAG_NODE_COLOR_ASSIGN : '')
    + (crack ? DRAW_FRAG_CRACK_DARKEN : '')
    + (shadowMap ? DRAW_FRAG_SHADOWMAP_APPLY : '')
    + (pbr ? (nodeColorGlsl
      ? (gm ? gmRewritePbrChunk(pbrPointsApplyNodeGlsl({ layerMat, metallic: nodeMetallic, roughness: nodeRoughness })) : pbrPointsApplyNodeGlsl({ layerMat, metallic: nodeMetallic, roughness: nodeRoughness }))
      : (layerMat ? (gm ? gmRewritePbrChunk(PBR_POINTS_APPLY_LAYERMAT_GLSL) : PBR_POINTS_APPLY_LAYERMAT_GLSL) : PBR_POINTS_APPLY_GLSL)) : '')
    + (pbr ? DRAW_FRAG_TAIL_PBR : DRAW_FRAG_TAIL);
  // Age free curve (B4): the opacity target's evaluation
  // swaps to the free curve while the variant stands. The
  // replace target is the stock call, verbatim, occurring
  // exactly once in the assembled fragment.
  let out = ageFreeOpacity ? frag.replace(DRAW_AGE_CURVE5_OPACITY_CALL, DRAW_AGE_FREE_OPACITY_CALL) : frag;
  // OIT accumulation (stage 2): the stock output line swaps
  // for the two-pass output. The replace target is the stock
  // line, verbatim, occurring exactly once in the assembled
  // fragment (the TAIL's last line).
  if (oitAccum) out = out.replace(DRAW_FRAG_OUTPUT_LINE, DRAW_FRAG_OIT_OUTPUT);
  // Sprite frame channel (S3): the frame call swaps to the
  // vertex-decided varying while the variant stands. The
  // replace target is the stock call, verbatim, occurring
  // exactly once in the assembled fragment.
  // Sprite shading (unit sprite-smoke-shading, candidate A):
  // the tail's stock shape block swaps for the shading form
  // while the variant stands. The replace target is the stock
  // block, verbatim, occurring exactly once in the assembled
  // fragment. Runs before the sprite frame channel swap so
  // that swap still finds its stock call inside the block.
  if (spriteShading && spriteColor) out = out.replace(DRAW_FRAG_SHAPE_BLOCK, DRAW_FRAG_SHAPE_BLOCK_SPRITE_SHADE_COLOR);
  else if (spriteShading) out = out.replace(DRAW_FRAG_SHAPE_BLOCK, DRAW_FRAG_SHAPE_BLOCK_SPRITE_SHADE);
  else if (spriteColor) out = out.replace(DRAW_FRAG_SHAPE_BLOCK, DRAW_FRAG_SHAPE_BLOCK_SPRITE_COLOR);
  if (spriteFrameChannel) out = out.replace(DRAW_FRAG_SPRITE_FRAME_CALL, DRAW_FRAG_SPRITE_FRAME_CALL_CHANNEL);
  // Field generation: the generated function splices right
  // after the noise chunk it builds on, and the gradient
  // noise driver's stock field call swaps to it.
  if (options?.fieldGenGlsl) {
    out = out.replace(
      NOISE_MAP_GLSL,
      `${NOISE_MAP_GLSL}\n${options.fieldGenGlsl}`,
    );
    out = out.split(
      'kaloNoiseMap01(vWorldPos, uNoiseMapScale, uNoiseMapEvolve, uNoiseMapTime, uNoiseMapKind, uNoiseMapOctaves)',
    ).join('kaloFieldGen01(vWorldPos)');
  }
  // No-age-varyings (GS-14 stage 3, S5): both varyings
  // leave the fragment; the analytic sprite-rotation
  // block — vAge's only reader — collapses to its
  // at-rest form, and the remaining dead reads of
  // vNormAge resolve to its age-disabled value 0.5
  // (vAge's to 0.0). Runs first: the block it replaces
  // still carries the stock vSeed / vAge reads.
  if (noAgeVaryings) {
    out = out.replace(DRAW_FRAG_NORMAGE_DECL, '');
    out = out.replace(DRAW_FRAG_AGE_DECL, '');
    out = out.replace(DRAW_FRAG_SPRITE_ROT_BLOCK, '    float spriteRotAngle = 0.0;');
    out = out.split('vNormAge').join('0.5');
    out = out.split('vAge').join('0.0');
  }
  // No-seed-varying (GS-14 stage 3, S5): the varying
  // leaves the fragment; every remaining read sits in a
  // branch the predicate proved dead (the prism
  // driver, the sprite sheet call, the seed-reading
  // shape masks) and resolves to the constant 0.0.
  if (noSeedVarying) {
    out = out.replace(DRAW_FRAG_SEED_DECL, '');
    out = out.split('vSeed').join('0.0');
  }
  // No-light/shadow-varyings (GS-14 stage 3, S5): the
  // varyings and the tail's two identity multiplies
  // leave the fragment.
  if (noLightShadowVaryings) {
    out = out.replace(DRAW_FRAG_LIGHT_MUL, '');
    out = out.replace(DRAW_FRAG_SHADOW_MUL, '');
    out = out.replace(DRAW_FRAG_LIGHT_DECL, '');
    out = out.replace(DRAW_FRAG_SHADOW_DECL, '');
  }
  // Group materials (PM-G): fill the assign marker and
  // swap the output lines' scene opacity for the resolved
  // global (the pattern occurs exactly once, in the
  // stock or OIT output line).
  if (gm) {
    out = out.replace('/*__GM_ASSIGN__*/', GM_ASSIGN_OPACITY + (pbr ? GM_ASSIGN_PBR : ''));
    out = out.split('shapeAlpha * uOpacity * opacityMul').join('shapeAlpha * kaloGmOpacity * opacityMul');
  }
  return out;
}

export const DRAW_FRAG = buildDrawFrag();
export const DRAW_FRAG_PHASE19 = buildDrawFrag({ vellumCrack: true });
export const DRAW_FRAG_PHASE20 = buildDrawFrag({ clusterColor: true });
export const DRAW_FRAG_PHASE23 = buildDrawFrag({ shadowMap: true });
export const DRAW_FRAG_OIT_DEPTH = buildDrawFrag({ oitDepth: true });
export const DRAW_FRAG_OIT_ACCUM = buildDrawFrag({ oitAccum: true });

