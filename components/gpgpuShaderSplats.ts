import { SPLAT_CUTOFF_SIGMA } from "../lib/gpgpuSplat";
import { SH_DEGREE_0_BASIS } from "../lib/gaussianSplattingExport";
import { SH_DEGREE_1_BASIS, SH_DEGREE_2_BASIS, SH_DEGREE_3_BASIS, shRestBlockRows } from "../lib/gpgpuSplatSh";
import { OIT_ACCUM_UNIFORMS_GLSL, OIT_WEIGHT_GLSL } from "../lib/oitComposite";
import { SCENE_DEPTH_GLSL } from "../lib/sceneDepth";
import { DM_HASH11_GLSL_INDENTED } from "../lib/gpgpuRandom";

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
// GS-15 premise work adds one Fast Path sub-variant for
// exactly that master-off state: when the columns payload
// carries a per-splat shY (file ingest only), the vertex
// composes the colour from Y = shY · SH_DEGREE_0_BASIS + 0.5
// instead of the tint's luminance (the shYPath option).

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

// Splat normal capture head (WC-KI9P2 SVGF2 — the SVGF
// second stage): the colour varyings are replaced by the
// derived plane normal and the splat opacity; the colour
// segments (attribute drive / columns DC) are absent, as
// on the Fast Path head — the variant derives geometry
// only. Only the normal variant declares these.
const SPLAT_VERT_HEAD_VARYING_NORMAL = /* glsl */ `  varying vec2 vEllip;
  varying vec3 vNormal;
  varying float vSplatOpacity;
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

// SH monochrome head (GS-15 premise work): the Fast Path
// head plus the one uniform the SH variant reads — the
// columns colour payload, whose fourth component carries
// the per-splat shY for ingested sets (SplatColumns.hasShY).
// Only the SH variant declares it; the Fast Path string
// above stays byte-identical.
const SPLAT_VERT_HEAD_FAST_SHY = /* glsl */ `  uniform sampler2D uSplatColorTex;
`;

const SPLAT_VERT_HEAD_FAST_SH = SPLAT_VERT_HEAD_CORE
  + SPLAT_VERT_HEAD_VARYING + SPLAT_VERT_HEAD_QUAT
  + SPLAT_VERT_HEAD_FAST_PREEXPOSURE + SPLAT_VERT_HEAD_FAST_SHY;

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

// Splat normal capture body tail (WC-KI9P2 SVGF2): replaces
// the colour assembly over the stock geometry main. The
// covariance's minor axis — the rotation column of the
// smallest scale — is the splat's plane normal (the CPU
// twin is splatNormalFromScaleQuat + splatNormalToView +
// splatNormalOrientView in lib/splatNormals.ts, term for
// term): carried to view space by the same viewRot the
// covariance projection uses, oriented toward the camera
// (view space looks down −z, so a facing normal has
// z > 0), and scaled by the anisotropy strength
// 1 − sMin/sMax, so a near-isotropic splat (no defined
// plane) contributes a near-zero normal. `rot` here is the
// spin-composed rotation when the spin variant stands —
// the normal follows the drawn orientation exactly.
const SPLAT_VERT_NORMAL_TAIL = /* glsl */ `    vec3 splatNormalAxis = splatScale.x <= splatScale.y && splatScale.x <= splatScale.z
      ? rot[0] : (splatScale.y <= splatScale.z ? rot[1] : rot[2]);
    float splatScaleMin = min(splatScale.x, min(splatScale.y, splatScale.z));
    float splatScaleMax = max(splatScale.x, max(splatScale.y, splatScale.z));
    float splatAniso = splatScaleMax > 0.0 ? 1.0 - splatScaleMin / splatScaleMax : 0.0;
    vec3 splatNormalView = viewRot * splatNormalAxis;
    if (splatNormalView.z < 0.0) splatNormalView = -splatNormalView;
    vNormal = splatNormalView * splatAniso;
    vSplatOpacity = opacity;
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

// SH monochrome body tail (GS-15 premise work): instead of
// the tint's luminance, the colour is composed from the
// per-splat single-coefficient SH carried in the colour
// payload's fourth component — Y = shY * SH_DEGREE_0_BASIS
// + 0.5, the degree-0 reconstruction (the same constant the
// GLB reader reconstructs colours with). shY itself is the
// Rec.709-weighted sum of the splat's degree-0 coefficients
// (lib/gaussianSplatIngest.ts), so this variant's output is
// the colour path's Rec.709 luminance of the DC colour by
// construction — the GS-15 gate-2 equivalence's object. The
// fragment side is unchanged (the luminance rides vColor,
// so the analytic-AA variant serves as-is).
const SPLAT_VERT_BODY_FAST_SH_TAIL = /* glsl */ `    float splatY = texture2D(uSplatColorTex, particleUv).a * ${SH_DEGREE_0_BASIS} + 0.5;
    vColor = vec4(vec3(splatY * uPreExposure), opacity);
  }
`;

// Degree-1 SH colour (colour bundle S5, stage 1): the
// uniforms the SH colour variant reads — the coefficient
// payload texture ((texSize * 3) × texSize, texel k of a
// splat holds coefficient k for R/G/B) and the payload
// grid side. Only the SH colour variant declares them.
const SPLAT_VERT_SH1_UNIFORMS = /* glsl */ `  uniform sampler2D uSplatSh1Tex;
  uniform float uSplatSh1TexSize;
`;

// The colour-enabled block's SH form: the DC colour the
// payload carries is extended by the degree-1 term for
// the view direction (camera to splat centre, in the
// drawn world frame — modelMatrix carries the centre
// there). Term for term the twin in lib/gpgpuSplatSh.ts,
// including the clamp at zero.
const SPLAT_VERT_BODY_COLOR_SH1_BLOCK = /* glsl */ `    vec3 splatColor = uColor;
    if (uSplatColorEnabled) {
      vec3 dcColor = texture2D(uSplatColorTex, particleUv).rgb;
      vec3 shDir = normalize((modelMatrix * vec4(center, 1.0)).xyz - cameraPosition);
      float shTexelX = floor(particleUv.x * uSplatSh1TexSize) * 3.0;
      float shRowY = (floor(particleUv.y * uSplatSh1TexSize) + 0.5) / uSplatSh1TexSize;
      vec3 shC0 = texture2D(uSplatSh1Tex, vec2((shTexelX + 0.5) / (uSplatSh1TexSize * 3.0), shRowY)).rgb;
      vec3 shC1 = texture2D(uSplatSh1Tex, vec2((shTexelX + 1.5) / (uSplatSh1TexSize * 3.0), shRowY)).rgb;
      vec3 shC2 = texture2D(uSplatSh1Tex, vec2((shTexelX + 2.5) / (uSplatSh1TexSize * 3.0), shRowY)).rgb;
      vec3 shColor = max(dcColor + ${SH_DEGREE_1_BASIS} * (-shDir.y * shC0 + shDir.z * shC1 - shDir.x * shC2), vec3(0.0));
      splatColor *= shColor;
    }
`;

// Bands 2/3 (stage 2, U2-7): the rest payload's uniforms,
// declared only in the extended SH variant below.
const SPLAT_VERT_SHREST_UNIFORMS = /* glsl */ `  uniform sampler2D uSplatShRestTex;
  uniform float uSplatShRestTexSize;
`;

// The rest texels' fetch lines for one splat: block texel
// t (three per block row, at the splat's grid cell in the
// (texSize * 3) x (texSize * rows) payload) holds
// coefficient t + 3 for (R, G, B). Generated per degree
// because the texel count and the block height are
// variant constants.
function splatShRestFetchLines(degree: number): string {
  const rows = shRestBlockRows(degree);
  const perChannel = degree >= 3 ? 12 : 5;
  let out = `      float shRestRowBase = floor(particleUv.y * uSplatShRestTexSize) * ${rows}.0;\n`;
  for (let t = 0; t < perChannel; t++) {
    const fx = ((t % 3) + 0.5).toFixed(1);
    const fy = (Math.floor(t / 3) + 0.5).toFixed(1);
    out += `      vec3 shR${t + 3} = texture2D(uSplatShRestTex, vec2((shTexelX + ${fx}) / (uSplatShRestTexSize * 3.0), (shRestRowBase + ${fy}) / (uSplatShRestTexSize * ${rows}.0))).rgb;\n`;
  }
  return out;
}

// The extended SH colour block (stage 2): the degree-1
// block plus the bands 2/3 terms over the rest payload,
// term for term with evaluateSplatShExtendedColor in
// lib/gpgpuSplatSh.ts, including the clamp at zero. The
// degree-1 block above stays byte-identical for sets
// whose data stops at degree 1.
function splatShExtendedBlock(degree: number): string {
  const band2 = `${SH_DEGREE_2_BASIS[0]} * (shDir.x * shDir.y) * shR3
        + ${SH_DEGREE_2_BASIS[1]} * (shDir.y * shDir.z) * shR4
        + ${SH_DEGREE_2_BASIS[2]} * (2.0 * shDir.z * shDir.z - shDir.x * shDir.x - shDir.y * shDir.y) * shR5
        + ${SH_DEGREE_2_BASIS[3]} * (shDir.x * shDir.z) * shR6
        + ${SH_DEGREE_2_BASIS[4]} * (shDir.x * shDir.x - shDir.y * shDir.y) * shR7`;
  const band3 = `${SH_DEGREE_3_BASIS[0]} * (shDir.y * (3.0 * shDir.x * shDir.x - shDir.y * shDir.y)) * shR8
        + ${SH_DEGREE_3_BASIS[1]} * (shDir.x * shDir.y * shDir.z) * shR9
        + ${SH_DEGREE_3_BASIS[2]} * (shDir.y * (4.0 * shDir.z * shDir.z - shDir.x * shDir.x - shDir.y * shDir.y)) * shR10
        + ${SH_DEGREE_3_BASIS[3]} * (shDir.z * (2.0 * shDir.z * shDir.z - 3.0 * shDir.x * shDir.x - 3.0 * shDir.y * shDir.y)) * shR11
        + ${SH_DEGREE_3_BASIS[4]} * (shDir.x * (4.0 * shDir.z * shDir.z - shDir.x * shDir.x - shDir.y * shDir.y)) * shR12
        + ${SH_DEGREE_3_BASIS[5]} * (shDir.z * (shDir.x * shDir.x - shDir.y * shDir.y)) * shR13
        + ${SH_DEGREE_3_BASIS[6]} * (shDir.x * (shDir.x * shDir.x - 3.0 * shDir.y * shDir.y)) * shR14`;
  return `    vec3 splatColor = uColor;
    if (uSplatColorEnabled) {
      vec3 dcColor = texture2D(uSplatColorTex, particleUv).rgb;
      vec3 shDir = normalize((modelMatrix * vec4(center, 1.0)).xyz - cameraPosition);
      float shTexelX = floor(particleUv.x * uSplatSh1TexSize) * 3.0;
      float shRowY = (floor(particleUv.y * uSplatSh1TexSize) + 0.5) / uSplatSh1TexSize;
      vec3 shC0 = texture2D(uSplatSh1Tex, vec2((shTexelX + 0.5) / (uSplatSh1TexSize * 3.0), shRowY)).rgb;
      vec3 shC1 = texture2D(uSplatSh1Tex, vec2((shTexelX + 1.5) / (uSplatSh1TexSize * 3.0), shRowY)).rgb;
      vec3 shC2 = texture2D(uSplatSh1Tex, vec2((shTexelX + 2.5) / (uSplatSh1TexSize * 3.0), shRowY)).rgb;
${splatShRestFetchLines(degree)}      vec3 shColor = max(dcColor + ${SH_DEGREE_1_BASIS} * (-shDir.y * shC0 + shDir.z * shC1 - shDir.x * shC2)
        + ${band2}${degree >= 3 ? `
        + ${band3}` : ''}, vec3(0.0));
      splatColor *= shColor;
    }
`;
}

const SPLAT_VERT_BODY = SPLAT_VERT_BODY_MAIN + SPLAT_VERT_BODY_COLOR;

const SPLAT_VERT_BODY_FAST = SPLAT_VERT_BODY_MAIN + SPLAT_VERT_BODY_FAST_TAIL;

const SPLAT_VERT_BODY_FAST_SH = SPLAT_VERT_BODY_MAIN + SPLAT_VERT_BODY_FAST_SH_TAIL;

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

// Splat normal capture fragment (WC-KI9P2 SVGF2): writes
// the coverage-weighted normal sum (normal · w, w) with
// the stock Gaussian weight w = opacity · exp(−½·d2) —
// the capture accumulates ONE / ONE, so the stored texel
// decodes as rgb/a (lib/splatNormals.ts). The cutoff
// discard is the stock fragment's.
const SPLAT_FRAG_NORMAL = /* glsl */ `
  precision highp float;
  varying vec2 vEllip;
  varying vec3 vNormal;
  varying float vSplatOpacity;
  void main() {
    float d2 = dot(vEllip, vEllip);
    if (d2 > ${CUTOFF_SQ}) discard;
    float w = vSplatOpacity * exp(-0.5 * d2);
    gl_FragColor = vec4(vNormal * w, w);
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
   * SH monochrome variant (GS-15 premise work): a Fast Path
   * sub-variant whose vertex composes the colour from the
   * per-splat shY (the colour payload's fourth component)
   * instead of the tint's luminance. Only ever selected
   * while splatColumnsShYActive holds (columns form, shY
   * payload present, colour master off — the Fast Path's
   * own eligibility included), where the colour drives are
   * inactive exactly as on the Fast Path. Off (the default)
   * assembles the existing strings byte-identically.
   */
  shYPath?: boolean;
  /**
   * Degree-1 SH colour variant (colour bundle S5, stage
   * 1): the colour path's DC texture read is replaced by
   * the view-dependent degree-1 evaluation over the
   * payload the ingest built (lib/gpgpuSplatSh.ts is the
   * CPU twin). Only ever selected while splatSh1Active
   * holds (columns form, degree-1 payload present, enable
   * key on, colour master on). Off (the default)
   * assembles the existing strings byte-identically.
   */
  sh1Path?: boolean;
  /**
   * The SH degree the sh1Path variant evaluates through
   * (stage 2, U2-7): 2 or 3 extends the colour block with
   * the bands 2/3 terms over the rest payload (the degree
   * is a variant constant, like the payload's block
   * height). Only meaningful with sh1Path; 0/1 (the
   * default) assembles the stage-1 strings byte-identically.
   */
  shDegree?: number;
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
  /**
   * Colour ramp variant (gradient LUT + age colour on the
   * splat path): declares the ramp uniforms and splices the
   * ramp segment into the colour assembly. Selected only
   * while the master-resolved config has the gradient or
   * the age colour on (splatColorRampVariantOn in
   * lib/gpgpuColorRamp.ts) — never with the Fast Path /
   * SH variants (the master is off there by construction).
   * Off (the default) assembles the existing strings
   * byte-identically.
   */
  colorRamp?: boolean;
  /**
   * Splat normal capture variant (WC-KI9P2 SVGF2 — the
   * SVGF second stage): the colour assembly is replaced by
   * the covariance minor-axis derivation (the vNormal /
   * vSplatOpacity varyings) over the stock geometry body.
   * The colour-only axes (Fast Path / SH / colour ramp /
   * SH1 / OIT) do not compose with it — they change no
   * geometry — while the spin axis still composes, since
   * it rotates the splats themselves. Only the normal
   * capture's private material ever builds this variant.
   * Off (the default) assembles the existing strings
   * byte-identically.
   */
  normalCapture?: boolean;
}

const SPLAT_VERT_COLOR_RAMP_UNIFORMS = /* glsl */ `  // Colour ramp expansion (gradient LUT + age colour on
  // the splat path): the same uniform set the points draw's
  // gradient / age colour read. U7-5 stage 1 (#486) added
  // the remaining supplies — the simulation velocity
  // texture (velocity / blackbody, pool form only), the
  // gradient clock and the texel-hash seed (prism), and
  // the noise-field set (noise) — so every authored driver
  // now reaches the forms lib/gpgpuColorRamp.ts states;
  // the supply enables uGradEnabled only for the drivers
  // that reach the active form. Declared only in this
  // variant; the stock string stays byte-identical.
  uniform bool      uGradEnabled;
  uniform int       uGradDriver;
  uniform sampler2D uGradLut;
  uniform float     uGradSpatialScale;
  uniform sampler2D uGradImageTex;
  uniform bool      uGradImageReady;
  uniform float     uGradImageScale;
  uniform sampler2D uVelTex;
  uniform float     uGradTime;
  uniform float     uNoiseMapScale;
  uniform float     uNoiseMapEvolve;
  uniform float     uNoiseMapTime;
  uniform float     uNoiseMapKind;
  uniform float     uNoiseMapOctaves;
  uniform bool      uAgeColorEnabled;
  uniform vec3      uAgeColorYoung;
  uniform vec3      uAgeColorOld;
  uniform bool      uAgeEnabled;
  uniform float     uAgeMax;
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
  vec3 hsl2rgb(float h, float s, float l) {
    vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
  }
  // Kinetix blackbody ramp (B2): the points fragment's copy,
  // verbatim — heat falls as the particle ages and rises
  // with speed.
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
`;

const SPLAT_VERT_COLOR_RAMP_SEGMENT = /* glsl */ `    // Colour ramp expansion: the points draw's priority
    // order — the age colour replaces the assembled colour,
    // then the gradient replaces above it. splatNormAge
    // mirrors the points vertex exactly (the centre texel's
    // w over uAgeMax, 0.5 while age is off); the supply
    // enables the age-dependent features only while the age
    // supply stands (the pool form — the columns centre
    // texture's w is a constant 1, no age). The driver
    // semantics mirror the points fragment term for term:
    // velocity reads the simulation velocity texture at
    // the particle uv (pool form only — the supply keeps
    // uGradEnabled off for it in the columns form), prism
    // is the procedural HSL of age / texel seed / gradient
    // clock, blackbody is the procedural ramp of age and
    // speed, and noise is the field value at the centre.
    float splatNormAge = uAgeEnabled ? clamp(centerTexelW / max(uAgeMax, 0.001), 0.0, 1.0) : 0.5;
    float splatSpeed = 0.0;
    float splatSeed = 0.0;
    if (uGradEnabled && (uGradDriver == 1 || uGradDriver == 5)) {
      splatSpeed = clamp(length(texture2D(uVelTex, particleUv).xyz) / 80.0, 0.0, 1.0);
    }
    if (uGradEnabled && uGradDriver == 3) {
      splatSeed = dmHash11(dot(particleUv, vec2(127.1, 311.7)));
    }
    if (uAgeColorEnabled) {
      splatColor = mix(uAgeColorYoung, uAgeColorOld, splatNormAge);
    }
    if (uGradEnabled) {
      if (uGradDriver == 3) {
        splatColor = hsl2rgb(fract(splatNormAge * 0.65 + splatSeed * 0.35 + uGradTime * 0.06), 0.85, 0.6);
      } else if (uGradDriver == 5) {
        splatColor = blackbodyColor(splatNormAge, splatSpeed);
      } else if (uGradDriver == 4 && uGradImageReady) {
        vec2 rampImageUv = clamp(center.xy * uGradImageScale + 0.5, 0.0, 1.0);
        splatColor = texture2D(uGradImageTex, rampImageUv).rgb;
      } else {
        float gt = splatNormAge;
        if (uGradDriver == 1) {
          gt = 1.0 - splatSpeed;
        } else if (uGradDriver == 2) {
          gt = clamp(length(center) * uGradSpatialScale, 0.0, 1.0);
        } else if (uGradDriver == 6) {
          gt = clamp(0.5 + center.y * uGradSpatialScale, 0.0, 1.0);
        } else if (uGradDriver == 7) {
          gt = kaloNoiseMap01(center, uNoiseMapScale, uNoiseMapEvolve, uNoiseMapTime, uNoiseMapKind, uNoiseMapOctaves);
        }
        splatColor = texture2D(uGradLut, vec2(gt, 0.5)).rgb;
      }
    }
`;

export function buildSplatVert(options?: SplatShaderOptions): string {
  const normalCapture = options?.normalCapture === true;
  const fastPath = !normalCapture && options?.monochromeFastPath === true;
  const shYPath = !normalCapture && options?.shYPath === true;
  const head = normalCapture
    ? SPLAT_VERT_HEAD_CORE + SPLAT_VERT_HEAD_VARYING_NORMAL + SPLAT_VERT_HEAD_QUAT
    : shYPath ? SPLAT_VERT_HEAD_FAST_SH : fastPath ? SPLAT_VERT_HEAD_FAST : SPLAT_VERT_HEAD;
  let body = normalCapture
    ? SPLAT_VERT_BODY_MAIN + SPLAT_VERT_NORMAL_TAIL
    : shYPath ? SPLAT_VERT_BODY_FAST_SH : fastPath ? SPLAT_VERT_BODY_FAST : SPLAT_VERT_BODY;
  let out = head;
  if (!normalCapture && options?.sh1Path && !fastPath && !shYPath) {
    out += SPLAT_VERT_SH1_UNIFORMS;
    const shDegree = options?.shDegree ?? 1;
    if (shDegree >= 2) out += SPLAT_VERT_SHREST_UNIFORMS;
    body = body.replace(
      '    vec3 splatColor = uColor;\n'
      + '    if (uSplatColorEnabled) {\n'
      + '      splatColor *= texture2D(uSplatColorTex, particleUv).rgb;\n'
      + '    }\n',
      shDegree >= 2 ? splatShExtendedBlock(shDegree) : SPLAT_VERT_BODY_COLOR_SH1_BLOCK,
    );
  }
  if (!normalCapture && options?.colorRamp && !fastPath && !shYPath) {
    out += SPLAT_VERT_COLOR_RAMP_UNIFORMS;
    body = body.replace(
      '    vec3 center = texture2D(uCenterTex, particleUv).xyz;\n',
      '    vec4 centerTexel = texture2D(uCenterTex, particleUv);\n'
      + '    vec3 center = centerTexel.xyz;\n'
      + '    float centerTexelW = centerTexel.w;\n',
    );
    body = body.replace(
      '    vColor = vec4(splatColor, opacity);\n',
      SPLAT_VERT_COLOR_RAMP_SEGMENT + '    vColor = vec4(splatColor, opacity);\n',
    );
  }
  if (options?.spinChannel) {
    out += SPLAT_VERT_SPIN_UNIFORMS;
    body = body.replace(
      '    mat3 rot = kaloQuatMat3(quat);\n',
      '    mat3 rot = kaloQuatMat3(quat);\n' + SPLAT_VERT_SPIN_SEGMENT,
    );
  }
  if (!normalCapture && (options?.oitDepth || options?.oitAccum)) {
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

export function buildSplatFrag(options?: { analyticAa?: boolean; oitAccum?: boolean; normalCapture?: boolean }): string {
  if (options?.normalCapture === true) {
    return SPLAT_FRAG_NORMAL;
  }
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
export const SPLAT_FRAG_NORMAL_CAPTURE = buildSplatFrag({ normalCapture: true });
