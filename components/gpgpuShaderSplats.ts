import { SPLAT_CUTOFF_SIGMA } from "../lib/gpgpuSplat";
import { OIT_ACCUM_UNIFORMS_GLSL, OIT_WEIGHT_GLSL } from "../lib/oitComposite";
import { SCENE_DEPTH_GLSL } from "../lib/sceneDepth";

// ── Gaussian splat draw (Layer 1 WP7 Phase C1) ─────────────
// An independent instanced-quad primitive alongside the
// points draw (NOT a variant of it: GL_POINTS cannot draw
// anisotropic ellipses). The CPU twins live in
// lib/gpgpuSplat.ts; the terms below are kept term for term
// with them.
//
// Per instance, the vertex resolves the particle uv through
// the shared depth-sort texture when one is bound (the
// points draw's consumption form verbatim; with no sort
// bound, uSortEnabled is false and aTexCoord is used as-is),
// reads the centre from the pool position texture and the
// scale / opacity / rotation from the two dedicated
// parameter textures, composes Σ = R · diag(s²) · Rᵀ,
// projects it through the EWA Jacobian of the perspective
// divide at the centre, and expands the quad corner along
// the projected ellipse's principal axes (radius =
// SPLAT_CUTOFF_SIGMA · √λ). The fragment receives the corner
// in sigma units (vEllip = position.xy · cutoff), so the
// Gaussian weight is exp(−½·|vEllip|²) and the cutoff
// discard is |vEllip|² > cutoff².
//
// The colour starts from the single tint uColor (the
// gpgpuSplatColor key — a tint, not a colour feature, so the
// colour master does not gate it, exactly like gpgpuColor on
// the points draw). Phase C2 adds the per-splat colour
// source: the Phase CL attribute colour drive, shared with
// the points draw — the three colour slots' RAW values
// multiply the tint while uAttrColorEnabled is on. The
// supply (gpgpuVisualUpdates) resolves the drive from the
// colour-master-resolved config, so with the master off the
// drive is off and the splat keeps its single tint. Phase C3
// adds the columns form's DC colour (uSplatColorTex): the
// column set's RAW colorR/G/B values multiply the tint while
// uSplatColorEnabled is on — a colour feature, so the supply
// enables it only while the colour master is on
// (splatColumnsColorActive in lib/gpgpuSplatColumns.ts);
// with the master off the columns splat also keeps its tint.

const CUTOFF = SPLAT_CUTOFF_SIGMA.toFixed(1);
const CUTOFF_SQ = (SPLAT_CUTOFF_SIGMA * SPLAT_CUTOFF_SIGMA).toFixed(1);

const SPLAT_VERT_HEAD_CORE = /* glsl */ `
  precision highp float;
  attribute vec2 aTexCoord;
  uniform sampler2D uCenterTex;
  uniform sampler2D uSplatParamTex;
  uniform sampler2D uSplatRotTex;
  uniform sampler2D uSortTex;
  uniform bool uSortEnabled;
  uniform vec3 uColor;
  uniform float uScaleMul;
  uniform float uOpacityMul;
`;

const SPLAT_VERT_HEAD_COLOR = /* glsl */ `  // Attribute colour drive (Phase CL, shared with the points
  // draw): the colour slots hold the RAW colorR / colorG /
  // colorB values, resolved CPU-side from the slot names;
  // disabled leaves the colour at exactly the tint.
  uniform sampler2D uAttrTex;
  uniform bool      uAttrColorEnabled;
  // Columns DC colour (Phase C3): the column set's RAW
  // colorR / colorG / colorB payload; disabled (the pool
  // form, or the colour master off) leaves the colour at
  // exactly the tint path above.
  uniform sampler2D uSplatColorTex;
  uniform bool      uSplatColorEnabled;
  uniform int       uAttrColorSlotR;
  uniform int       uAttrColorSlotG;
  uniform int       uAttrColorSlotB;
`;

const SPLAT_VERT_HEAD_VARYING = /* glsl */ `  varying vec2 vEllip;
  varying vec4 vColor;
`;

const SPLAT_VERT_HEAD_ATTR_CHANNEL = /* glsl */ `  // Attribute channel picker: identical to the points draw's
  // copy — R/G/B/A are attribute slots 0/1/2/3
  // (buildAttributeData in lib/gpgpuAttributes.ts).
  float kaloAttrChannel(vec4 a, int slot) {
    if (slot == 0) return a.r;
    if (slot == 1) return a.g;
    if (slot == 2) return a.b;
    return a.a;
  }
`;

const SPLAT_VERT_HEAD_QUAT = /* glsl */ `  // Term for term with quatToMat3Columns in lib/gpgpuOrient.ts
  // (GLSL mat3 constructor order = column-major: the three
  // columns of the rotation matrix) — the same helper text
  // the geometry vertex uses for uOrientTex.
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

// The stock head is the concatenation of the segments above,
// in this order — splitting it changes no byte of the stock
// string (pinned by scripts/layer1-wp7-splat-primitive).
// The Monochrome Fast Path head (Area 3, Phase 3A) drops the
// colour segments: with the colour master off, the attribute
// colour drive and the columns DC colour are guaranteed
// inactive by the resolution layer (splatFastPathEligible in
// lib/appStateConfigNormalization.ts), so the specialised
// variant carries neither their uniforms nor the channel
// picker — the static-specialisation form of the design's
// ENABLE_COLOR override, in this tree's builder discipline.
const SPLAT_VERT_HEAD = SPLAT_VERT_HEAD_CORE + SPLAT_VERT_HEAD_COLOR
  + SPLAT_VERT_HEAD_VARYING + SPLAT_VERT_HEAD_ATTR_CHANNEL + SPLAT_VERT_HEAD_QUAT;

// Pre-exposure (Area 3, Phase 3A RG segment): the fast variant
// scales its accumulated luma by uPreExposure so the RG16F
// accumulation keeps headroom below the f16 ceiling; the
// expansion pass divides it back out. Only the fast head
// carries the uniform — the stock string stays byte-identical.
const SPLAT_VERT_HEAD_FAST_PREEXPOSURE = /* glsl */ `uniform float uPreExposure;
`;

const SPLAT_VERT_HEAD_FAST = SPLAT_VERT_HEAD_CORE
  + SPLAT_VERT_HEAD_VARYING + SPLAT_VERT_HEAD_QUAT
  + SPLAT_VERT_HEAD_FAST_PREEXPOSURE;

const SPLAT_VERT_BODY_MAIN = /* glsl */ `
  void main() {
    vec2 particleUv = uSortEnabled ? texture2D(uSortTex, aTexCoord).xy : aTexCoord;
    vec3 center = texture2D(uCenterTex, particleUv).xyz;
    vec4 param = texture2D(uSplatParamTex, particleUv);
    vec4 quat = texture2D(uSplatRotTex, particleUv);
    vec3 splatScale = max(param.xyz, vec3(0.0)) * uScaleMul;
    float opacity = clamp(param.w, 0.0, 1.0) * uOpacityMul;
    // Σ = R · diag(s²) · Rᵀ (splatCovariance in the twin),
    // composed as the sum of the columns' outer products —
    // the tree's shader dialect has no matrix-transpose
    // builtin in use.
    mat3 rot = kaloQuatMat3(quat);
    vec3 rc0 = rot[0] * (splatScale.x * splatScale.x);
    vec3 rc1 = rot[1] * (splatScale.y * splatScale.y);
    vec3 rc2 = rot[2] * (splatScale.z * splatScale.z);
    mat3 cov = mat3(
      rc0 * rot[0][0] + rc1 * rot[1][0] + rc2 * rot[2][0],
      rc0 * rot[0][1] + rc1 * rot[1][1] + rc2 * rot[2][1],
      rc0 * rot[0][2] + rc1 * rot[1][2] + rc2 * rot[2][2]);
    vec4 mvCenter = modelViewMatrix * vec4(center, 1.0);
    // Σv = W · Σ · Wᵀ (splatViewCovariance in the twin):
    // column j of the result is W · Σ · (row j of W).
    mat3 viewRot = mat3(modelViewMatrix);
    vec3 wr0 = vec3(viewRot[0][0], viewRot[1][0], viewRot[2][0]);
    vec3 wr1 = vec3(viewRot[0][1], viewRot[1][1], viewRot[2][1]);
    vec3 wr2 = vec3(viewRot[0][2], viewRot[1][2], viewRot[2][2]);
    mat3 covView = mat3(
      viewRot * (cov * wr0),
      viewRot * (cov * wr1),
      viewRot * (cov * wr2));
    // EWA Jacobian of the perspective divide at the centre
    // (splatProjectionJacobian in the twin).
    float tx = mvCenter.x;
    float ty = mvCenter.y;
    float tz = mvCenter.z;
    float tzSafe = tz < -0.0001 ? tz : -0.0001;
    vec3 j0 = vec3(projectionMatrix[0][0] / -tzSafe, 0.0, projectionMatrix[0][0] * tx / (tzSafe * tzSafe));
    vec3 j1 = vec3(0.0, projectionMatrix[1][1] / -tzSafe, projectionMatrix[1][1] * ty / (tzSafe * tzSafe));
    vec3 cj0 = covView * j0;
    vec3 cj1 = covView * j1;
    float pa = dot(j0, cj0);
    float pb = dot(j0, cj1);
    float pc = dot(j1, cj1);
    // Principal axes of the projected covariance
    // (splatEllipseFromCov2 in the twin).
    float mid = 0.5 * (pa + pc);
    float diff = 0.5 * (pa - pc);
    float disc = sqrt(diff * diff + pb * pb);
    float lambda1 = max(mid + disc, 0.0);
    float lambda2 = max(mid - disc, 0.0);
    float theta = 0.5 * atan(2.0 * pb, pa - pc);
    vec2 axis1 = vec2(cos(theta), sin(theta));
    vec2 axis2 = vec2(-sin(theta), cos(theta));
    float radius1 = ${CUTOFF} * sqrt(lambda1);
    float radius2 = ${CUTOFF} * sqrt(lambda2);
    // Centres at or behind the near plane collapse to a
    // degenerate quad (their clip position is clipped
    // regardless; zero radii keep the Jacobian's clamped
    // depth from painting a mirrored ellipse).
    if (tz > -0.01) {
      radius1 = 0.0;
      radius2 = 0.0;
    }
    vec4 clip = projectionMatrix * mvCenter;
    vec2 offset = axis1 * (position.x * radius1) + axis2 * (position.y * radius2);
    gl_Position = clip + vec4(offset * clip.w, 0.0, 0.0);
    vEllip = position.xy * ${CUTOFF};
`;

const SPLAT_VERT_BODY_COLOR = /* glsl */ `    vec3 splatColor = uColor;
    if (uSplatColorEnabled) {
      splatColor *= texture2D(uSplatColorTex, particleUv).rgb;
    }
    if (uAttrColorEnabled) {
      vec4 attrData = texture2D(uAttrTex, particleUv);
      splatColor *= vec3(
        kaloAttrChannel(attrData, uAttrColorSlotR),
        kaloAttrChannel(attrData, uAttrColorSlotG),
        kaloAttrChannel(attrData, uAttrColorSlotB));
    }
    vColor = vec4(splatColor, opacity);
  }
`;

// Monochrome Fast Path body tail (Area 3, Phase 3A): the
// colour assembly is replaced by the tint's Rec.709
// luminance — the same weights the output grade's
// monochrome duotone uses. With the colour drives off the
// colour path's rgb is exactly the tint, so this variant's
// output equals the colour path's luminance by linearity
// (the Phase 3A equivalence gate's object). The fragment
// shader is shared with the colour path unchanged.
const SPLAT_VERT_BODY_FAST_TAIL = /* glsl */ `    float splatLuma = dot(uColor, vec3(0.2126, 0.7152, 0.0722));
    vColor = vec4(vec3(splatLuma * uPreExposure), opacity);
  }
`;

const SPLAT_VERT_BODY = SPLAT_VERT_BODY_MAIN + SPLAT_VERT_BODY_COLOR;

const SPLAT_VERT_BODY_FAST = SPLAT_VERT_BODY_MAIN + SPLAT_VERT_BODY_FAST_TAIL;

const SPLAT_FRAG_BODY = /* glsl */ `
  precision highp float;
  varying vec2 vEllip;
  varying vec4 vColor;
  void main() {
    float d2 = dot(vEllip, vEllip);
    if (d2 > ${CUTOFF_SQ}) discard;
    float alpha = vColor.a * exp(-0.5 * d2);
    gl_FragColor = vec4(vColor.rgb, alpha);
  }
`;

// Analytic anti-aliasing variant (Area 3, Phase 3B): selected
// only on the monochrome Fast Path, as the 3B pipeline's AA
// stage. Two treatments, both driven by the exact per-pixel
// footprint of the sigma-space coordinates taken from the
// hardware derivatives (no viewport uniform needed):
//  1. EWA-style dilation — the Gaussian is widened by the
//     pixel variance and its energy kept (amplitude divided
//     by the dilation), so no splat renders with an effective
//     footprint below about one pixel: the minimum-footprint
//     guarantee against sub-pixel sparkle.
//  2. The hard cutoff rim is softened over its last pixel of
//     radius instead of stepping from exp(-C^2/2) to zero.
// For large splats the footprint tends to zero and both
// treatments vanish, so the change concentrates exactly on
// the small, alias-prone splats. The stock fragment above
// stays byte-identical for the colour path.
const SPLAT_FRAG_BODY_AA = /* glsl */ `
  precision highp float;
  varying vec2 vEllip;
  varying vec4 vColor;
  void main() {
    float d2 = dot(vEllip, vEllip);
    if (d2 > ${CUTOFF_SQ}) discard;
    float d = sqrt(d2);
    vec2 stepX = vec2(dFdx(vEllip.x), dFdx(vEllip.y));
    vec2 stepY = vec2(dFdy(vEllip.x), dFdy(vEllip.y));
    float foot = sqrt(max(dot(stepX, stepX), dot(stepY, stepY)));
    float dil = 1.0 + foot * foot;
    float alpha = vColor.a * exp(-0.5 * d2 / dil) / dil;
    alpha *= 1.0 - smoothstep(${CUTOFF} - foot, ${CUTOFF}, d);
    gl_FragColor = vec4(vColor.rgb, alpha);
  }
`;

// Spin channel (Layer 1 WP8, phase D): while the Spin
// channel stands (gpgpuSpinEnabled), the accumulated angle
// composes outside the authored / Orient quaternion — the
// geometry draw's align ∘ spin ∘ orient order, with the
// tree's Y-axis spin convention (gpgpuShaderVolumes.ts).
// The splat draw was the one posture consumer the channel
// had not reached: its rotation came from uSplatRotTex
// alone. A variant like every other consumer's — the
// default string contains neither the uniform nor the
// composition.
const SPLAT_VERT_SPIN_UNIFORMS = /* glsl */ `
  uniform sampler2D uSpinTex;
`;

const SPLAT_VERT_SPIN_SEGMENT = /* glsl */ `    // Spin channel (Layer 1 WP8, phase D): compose the
    // accumulated spin outside the base rotation.
    {
      float spinA = texture2D(uSpinTex, particleUv).x;
      float spinC = cos(spinA);
      float spinS = sin(spinA);
      rot = mat3(spinC, 0.0, spinS, 0.0, 1.0, 0.0, -spinS, 0.0, spinC) * rot;
    }
`;

// Weighted Blended OIT view depth (Wave C, foundation item
// 6, stage 1 — K6-6): while the variant stands, the vertex
// declares vViewDepth and writes the centre's view depth
// (-mvCenter.z) immediately after the clip position is
// formed in BODY_MAIN. The default string contains neither
// the declaration nor the write. Stage 1 wires the varying
// only; the splat OIT fragment (a whole-string variant like
// SPLAT_FRAG_BODY_AA, carrying the matching declaration) is
// stage 2, so the fragment side is untouched here.
const SPLAT_VERT_OIT_DEPTH_VARYING = /* glsl */ `
  varying float vViewDepth;
`;

const SPLAT_VERT_CLIP_LINE = /* glsl */ `    vec4 clip = projectionMatrix * mvCenter;
`;
const SPLAT_VERT_OIT_DEPTH_WRITE = /* glsl */ `    vec4 clip = projectionMatrix * mvCenter;
    vViewDepth = -mvCenter.z;
`;

export interface SplatShaderOptions {
  /** Spin channel variant (Layer 1 WP8, phase D). */
  spinChannel?: boolean;
  /**
   * Monochrome Fast Path variant (Area 3, Phase 3A): the
   * colour segments are absent from the string and the tint
   * is projected to its Rec.709 luminance in the vertex.
   * Only ever selected while splatFastPathEligible holds
   * (colour master off), where the colour path's output is
   * the tint alone, so the two variants agree in luminance.
   */
  monochromeFastPath?: boolean;
  /**
   * Weighted Blended OIT view depth (Wave C, item 6, stage
   * 1 — K6-6): declares vViewDepth and writes -mvCenter.z
   * after the clip line. Off (the default) assembles the
   * stock strings byte-identically.
   */
  oitDepth?: boolean;
  /**
   * Weighted Blended OIT accumulation (Wave C, item 6,
   * stage 2 — K6-4): the vertex side of the accumulation
   * variant; implies oitDepth (the accumulation fragment
   * weights by the varying). Only the accumulation
   * capture's private material ever builds this variant.
   */
  oitAccum?: boolean;
}

export function buildSplatVert(options?: SplatShaderOptions): string {
  const fastPath = options?.monochromeFastPath === true;
  const head = fastPath ? SPLAT_VERT_HEAD_FAST : SPLAT_VERT_HEAD;
  let body = fastPath ? SPLAT_VERT_BODY_FAST : SPLAT_VERT_BODY;
  let out = head;
  if (options?.spinChannel) {
    out += SPLAT_VERT_SPIN_UNIFORMS;
    body = body.replace(
      '    mat3 rot = kaloQuatMat3(quat);\n',
      '    mat3 rot = kaloQuatMat3(quat);\n' + SPLAT_VERT_SPIN_SEGMENT,
    );
  }
  if (options?.oitDepth || options?.oitAccum) {
    out += SPLAT_VERT_OIT_DEPTH_VARYING;
    body = body.replace(SPLAT_VERT_CLIP_LINE, SPLAT_VERT_OIT_DEPTH_WRITE);
  }
  return out + body;
}

// Weighted Blended OIT accumulation fragment (Wave C, item
// 6, stage 2 — K6-4 / K6-7): a whole-string variant like
// SPLAT_FRAG_BODY_AA, carrying the vViewDepth declaration
// stage 1 left for it. The Gaussian alpha (stock form, or
// the analytic-AA form mirrored line for line) is faded by
// the scene depth where a source stands (Pyro's form), then
// the two passes write the pinned forms: accumulation
// (col * a * W, a * W) with W = kaloOitWeight(a, ...) — alpha
// carried once inside W, the isolated verification's form —
// and revealage vec4(a) for the (ZERO, ONE_MINUS_SRC_COLOR)
// product of the plain alpha.
const SPLAT_FRAG_OIT_HEAD = /* glsl */ `
  precision highp float;
  varying vec2 vEllip;
  varying vec4 vColor;
  varying float vViewDepth;
${OIT_ACCUM_UNIFORMS_GLSL}${OIT_WEIGHT_GLSL}${SCENE_DEPTH_GLSL}
  void main() {
    float d2 = dot(vEllip, vEllip);
    if (d2 > ${CUTOFF_SQ}) discard;
`;

const SPLAT_FRAG_OIT_ALPHA = /* glsl */ `    float oitAlpha = vColor.a * exp(-0.5 * d2);
`;

const SPLAT_FRAG_OIT_ALPHA_AA = /* glsl */ `    float d = sqrt(d2);
    vec2 stepX = vec2(dFdx(vEllip.x), dFdx(vEllip.y));
    vec2 stepY = vec2(dFdy(vEllip.x), dFdy(vEllip.y));
    float foot = sqrt(max(dot(stepX, stepX), dot(stepY, stepY)));
    float dil = 1.0 + foot * foot;
    float oitAlpha = vColor.a * exp(-0.5 * d2 / dil) / dil;
    oitAlpha *= 1.0 - smoothstep(${CUTOFF} - foot, ${CUTOFF}, d);
`;

const SPLAT_FRAG_OIT_TAIL = /* glsl */ `    if (uOitDepthReady > 0.5) {
      float oitSceneDepth = kaloViewDepthFromBuffer(texture2D(uOitSceneDepth, gl_FragCoord.xy / uOitResolution).x, uOitCamNear, uOitCamFar);
      oitAlpha *= kaloDepthFadeFactor(oitSceneDepth, vViewDepth, uOitDepthSoftness);
    }
    float oitW = kaloOitWeight(oitAlpha, vViewDepth, uOitCenterDepth, uOitRadius, uOitWeightScale);
    if (uOitMode < 0.5) {
      gl_FragColor = vec4(vColor.rgb * oitAlpha * oitW, oitAlpha * oitW);
    } else {
      gl_FragColor = vec4(oitAlpha);
    }
  }
`;

export function buildSplatFrag(options?: { analyticAa?: boolean; oitAccum?: boolean }): string {
  if (options?.oitAccum === true) {
    return SPLAT_FRAG_OIT_HEAD
      + (options?.analyticAa === true ? SPLAT_FRAG_OIT_ALPHA_AA : SPLAT_FRAG_OIT_ALPHA)
      + SPLAT_FRAG_OIT_TAIL;
  }
  return options?.analyticAa === true ? SPLAT_FRAG_BODY_AA : SPLAT_FRAG_BODY;
}

export const SPLAT_VERT = buildSplatVert();
export const SPLAT_VERT_OIT_DEPTH = buildSplatVert({ oitDepth: true });
export const SPLAT_FRAG = buildSplatFrag();
export const SPLAT_FRAG_OIT_ACCUM = buildSplatFrag({ oitAccum: true });
