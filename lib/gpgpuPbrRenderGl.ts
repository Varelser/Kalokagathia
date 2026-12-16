// PBR export renderer, WebGL2 fallback path (PBR-4): the
// WebGL2 port of the WebGPU path tracer of
// lib/gpgpuPbrRender.ts (PBR-2 + PBR-3), for hosts where
// WebGPU is unavailable. Manifest:
// kalokagathia-pro/infra-separation/manifests/2026-12-02-PBR-4.md
// (Phase A: the WebGL float-accumulation fix of the isolated
// prototype, ~/workspace/kalokagathia-pbr-prototype/, index.html
// is the WebGL2 reference build).
//
// Surface decision (commander, 2026-12-02; candidates in
// kalokagathia-pro/PBR4_SURFACE_CANDIDATES.md): candidate A —
// this module is the export renderer's reserve path. It
// implements the same PbrRenderer interface as the WebGPU
// renderer, so a caller picks it only when
// requestPbrRenderDevice() returned null (see
// createPbrExportRenderer below, which encodes exactly that
// order). On a host WITH WebGPU nothing changes: the WebGPU
// renderer is chosen and this module's code never runs (the
// PBR-2 acceptance rule — this renderer only ever ADDS a
// path). Sub-decision: the reserve path stops at WebGL2.
// There is NO WebGL1 tier in the product: where WebGL2 (or
// its float ladder below) is unavailable the selector returns
// null and the caller keeps the existing raster export
// fallback, exactly as before PBR-4.
//
// The Phase A defect this unit carries the fix for has two
// layers, and neither exists on the product's current faces
// (verified in the candidates document): (1) an RGBA8 running
// average quantises each new sample's contribution below
// 1 LSB and biases the mean with the sample count, and
// (2) averaging per-sample tone-mapped / gamma-encoded values
// is not the linear mean, so bright samples lose energy. The
// port therefore keeps the WebGPU path's shape, which is the
// fixed form: linear HDR SUMS accumulated into a float
// framebuffer (the sample count rides the alpha channel),
// and the tone map applied once at present time (the present
// shader is exported as PBR_RENDER_GL_PRESENT_GLSL for hosts
// that present into a canvas; readLinear / readAovLinear
// expose the same linear sums to CPU presenters).
//
// Accumulation format ladder (pbrRenderGlAccumulationFormat,
// the prototype's ladder minus its WebGL1 rung):
//   float32 — EXT_color_buffer_float + EXT_float_blend:
//     RGBA32F targets, additive blending of the batch sums.
//   float16 — EXT_color_buffer_half_float: RGBA16F targets,
//     the same additive blending (the prototype's shipped
//     simplification of its design sheet's ping-pong form).
//   neither — no renderer (null), the raster fallback stands.
// Readback mirrors the ladder: FLOAT reads on the float32
// rung, HALF_FLOAT reads + pbrRenderGlDecodeHalfFloat on the
// float16 rung.
//
// Port notes (where the GLSL form necessarily differs from
// the WGSL original, and why the numbers still line up):
//   - The kernel vocabulary is translated function for
//     function from PBR_RENDER_COMPUTE_WGSL /
//     PBR_RENDER_PHOTON_WGSL / PBR_RENDER_DENOISE_WGSL: same
//     LCG seeds (the seed is set before the adaptive skip, as
//     in the original), same trace, same Phase B extensions.
//     The uniform block is declared in the same field order
//     and is fed by the SAME buildPbrRenderUniformData
//     buffer: std140 layout of the declaration below matches
//     struct KaloPtU's WGSL layout offset for offset (the
//     dedicated test pins the field order and the two patched
//     offsets, sampleStart at byte 160 and photonTotal at
//     byte 444).
//   - Storage buffers become data textures of width
//     PBR_RENDER_GL_DATA_TEX_WIDTH (1024): parts RGBA32F,
//     cells RG32UI, entries / targets R32UI, fetched with
//     texelFetch at (i mod 1024, i div 1024) — the buffer's
//     element order is preserved exactly.
//   - The accumulation buffers become the four colour
//     attachments of one MRT framebuffer (beauty / AOV /
//     guides / squares), accumulated with additive blending;
//     the batch-local sums are computed per fragment exactly
//     as the compute kernel computes them per invocation.
//   - Cryptomatte is the fifth attachment but PING-PONGS:
//     the kernel folds the batch's top-2 into the stored
//     pair, and a texture cannot be read and written in the
//     same draw, so two crypto textures alternate as the
//     read source / write target per batch (the write uses
//     replace blending; the other four add).
//   - The B9 photon kernel becomes a POINTS draw: the vertex
//     shader runs the photon walk per vertex and positions a
//     1px point on the landed ground cell (a clipped position
//     + a fragment discard for photons that never land), and
//     additive blending adds 1.0 per photon into an R32F /
//     R16F grid. The grid stores photon COUNTS directly; the
//     WGSL grid stores count x 4096 fixed point and the trace
//     divides by 4096, so the two cancel and the trace below
//     reads the count as-is.
//   - Row orientation: texture row r is buffer row r (the
//     trace writes fragment row = buffer row, and readPixels
//     returns texture row 0 first), so the linear readbacks
//     have exactly the WebGPU buffers' layout. Only the
//     present shader flips Y (WebGL's canvas row 0 is the
//     bottom; the buffer's row 0 is the image top).
//   - The cryptomatte key hash converts through int
//     (uint(int(floor(...)))) so negative particle centres
//     wrap modulo 2^32 exactly like the TS twin
//     pbrRenderCryptoKeyForHit (Math.floor(...) >>> 0).
//
// The prototype's numeric results are not this port's
// results: parity with the WGSL path (centre mean within
// the prototype's V1 tolerance) is a real-GPU check in a
// separate frame, handed over in PBR4_INTEGRATION_RECORD.md.
// No new keys: the accumulation form is a quality property,
// not an option (placement sheet, manifest).

import {
  PBR_RENDER_EXTENSIONS_OFF,
  PBR_RENDER_PHOTON_TOTAL_OFFSET,
  PBR_RENDER_RESTIR_GEN_OFFSET,
  PBR_RENDER_UNIFORM_SIZE,
  buildPbrRenderUniformData,
  buildPbrFogDensityField,
  packPbrLightsTextureData,
  PBR_FOG_GRID_DIM,
  computePbrAdaptiveTargets,
  createPbrRenderer,
  pbrRenderClampResolution,
  pbrRestirSceneSignature,
  requestPbrRenderDevice,
} from './gpgpuPbrRender.ts';
import { PBR_FAST_PATH_OFF } from './gpgpuFastPath.ts';
import type {
  PbrParticleGrid,
  PbrRenderParams,
  PbrRenderScene,
  PbrRenderer,
} from './gpgpuPbrRender.ts';

/** Byte offset of sampleStart inside the uniform block (the
 * batch seed patch; mirrors the WebGPU renderer's literal). */
const PBR_RENDER_GL_SAMPLE_START_OFFSET = 160;

// ── Accumulation format ladder ──────────────────────────────

export type PbrRenderGlFormat = 'float32' | 'float16';

/** The ladder as a pure function of the three extension
 * probes, so the dedicated test can pin every rung without a
 * GL context: float32 needs renderable AND blendable 32F;
 * float16 needs the half-float colour buffer extension;
 * otherwise there is no WebGL2 reserve path (null). */
export function pbrRenderGlAccumulationFormat(probe: {
  colorBufferFloat: boolean;
  floatBlend: boolean;
  colorBufferHalfFloat: boolean;
}): PbrRenderGlFormat | null {
  if (probe.colorBufferFloat && probe.floatBlend) return 'float32';
  if (probe.colorBufferHalfFloat) return 'float16';
  return null;
}

/** Sample ceiling of the float16 accumulation stage (PBR-5):
 * the accumulation carries the sample count in alpha and sums
 * linearly, FP16 represents integers exactly only up to 2048,
 * and the sum grows toward the 65504 ceiling with the count —
 * so the float16 stage stops accumulating at 2048 samples.
 * Recorded remainder: a single extremely bright sample can
 * still push the sum past the ceiling inside the cap; that is
 * the design trade-off the review finding recorded, not
 * something this cap claims to solve. */
export const PBR_RENDER_GL_FLOAT16_SAMPLE_CAP = 2048;

/** The accumulation ceiling for a reserve-path format. */
export function pbrRenderGlSampleCap(format: PbrRenderGlFormat): number {
  return format === 'float16' ? PBR_RENDER_GL_FLOAT16_SAMPLE_CAP : Infinity;
}

/** Batches (of 4 samples) one accumulate() call may add: the
 * float32 form keeps the standing Math.max(1, round(n / 4));
 * the float16 form is clamped to the remaining cap budget in
 * whole batches and returns 0 once the cap is reached. */
export function pbrRenderGlAccumulateBatches(
  format: PbrRenderGlFormat,
  currentTotal: number,
  requestedSamples: number,
): number {
  if (format !== 'float16') return Math.max(1, Math.round(requestedSamples / 4));
  const remaining = pbrRenderGlSampleCap(format) - currentTotal;
  if (remaining <= 0) return 0;
  return Math.min(Math.max(1, Math.round(requestedSamples / 4)), Math.floor(remaining / 4));
}

export interface PbrRenderGlContext {
  gl: WebGL2RenderingContext;
  format: PbrRenderGlFormat;
}

/** Acquire a WebGL2 context for the reserve path and resolve
 * its ladder rung. Returns null when WebGL2 itself is absent
 * (WebGL1 hosts included — by the sub-decision they keep the
 * raster fallback) or when no float rung stands. The canvas
 * is caller-supplied where a host already owns one; a fresh
 * offscreen canvas is created otherwise. */
export function requestPbrRenderGlContext(
  canvas?: HTMLCanvasElement | null,
): PbrRenderGlContext | null {
  const cv = canvas
    ?? (typeof document !== 'undefined' ? document.createElement('canvas') : null);
  if (!cv) return null;
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = cv.getContext('webgl2', {
      antialias: false,
      depth: false,
      stencil: false,
      alpha: false,
      preserveDrawingBuffer: false,
    }) as WebGL2RenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const format = pbrRenderGlAccumulationFormat({
    colorBufferFloat: gl.getExtension('EXT_color_buffer_float') != null,
    floatBlend: gl.getExtension('EXT_float_blend') != null,
    colorBufferHalfFloat: gl.getExtension('EXT_color_buffer_half_float') != null,
  });
  if (!format) return null;
  return { gl, format };
}

/** IEEE 754 half → float decode of a whole readback (the
 * float16 rung's readPixels returns HALF_FLOAT data). Pure;
 * pinned by the dedicated test (normals, subnormals, Inf,
 * NaN). */
export function pbrRenderGlDecodeHalfFloat(src: Uint16Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const h = src[i];
    const sign = (h & 0x8000) !== 0 ? -1 : 1;
    const exp = (h >> 10) & 0x1f;
    const frac = h & 0x3ff;
    if (exp === 0) {
      out[i] = sign * frac * (2 ** -24);
    } else if (exp === 0x1f) {
      out[i] = frac === 0 ? sign * Infinity : NaN;
    } else {
      out[i] = sign * (1 + frac / 1024) * (2 ** (exp - 15));
    }
  }
  return out;
}

// ── GLSL: shared chunks ─────────────────────────────────────

/** Width of every data texture (the storage buffers' linear
 * element order wraps at this width). */
export const PBR_RENDER_GL_DATA_TEX_WIDTH = 1024;

const PBR_RENDER_GL_UNIFORM_BLOCK_GLSL = /* glsl */ `
struct KaloPtLight { vec3 pos; float intensity; vec3 col; float radius; };
layout(std140) uniform KaloPtU {
  vec3 camPosW; vec3 camFwd; vec3 camRight; vec3 camUp;
  vec3 lightPosW; vec3 sunDir;
  vec3 baseColor; float metallic;
  float roughness; float envIntensity; float lightIntensity; float transmission;
  float ior; float quality; float envRot; float bounces;
  float aperture; float focusDist; float mode; float pRadius;
  uint sampleStart; uint resX; uint resY; uint aov;
  float rot; float lightRadius; float focal; float padF; vec3 meshCenter; float meshRadius;
  vec3 gridMin; float gridCell;
  uint gridDim; uint restirGen; uint pad2; uint pad3;
  vec3 rotCenter; float padR;
  KaloPtLight lights[4];
  uint lightCount; uint adapt; uint spectral; float specDisp;
  vec3 fogColor; float fogDensity;
  float fogG; uint restir; uint causticMode; uint texMode;
  float texScale; float texB; float causticScale; float photonTotal;
  float sss; float sssRadius; float manyLights; float restirSpatial;
  vec3 volCenter; float volRadius;
  float sheen; float sheenRoughness; float anisotropy; float anisotropyRotation;
  float iridescence; float iridescenceIor; float iridescenceThickness; float restirTemporal;
  // (24) / hair / mask blocks (bytes 512..559): declared so
  // the std140 offsets stay aligned with the WGSL layout;
  // the GL path does not read them.
  uint bvhMode; uint strandCurves; float envImage; float texImageScale;
  float hairRough; float hairMelanin; float hairPheo; float hairTilt;
  uint layerMask; float padL1; float padL2; float texImage;
  // Phase B unit D block (bytes 560..591).
  vec3 emissiveCol; float emissiveIntensity;
  uint emissive; uint emissiveReg; float padD1; float padD2;
  // Phase B unit G block (bytes 592..623).
  float fogGrid; float causticParticleCount; float bvhMaterials; float causticParticles;
  vec3 fogBoxMin; float fogBoxSpan;
  float specularLevel; float clearcoat; float clearcoatRoughness; float subsurface;
} u;
`;

/** Fullscreen triangle, the twin of the WGSL present VS. */
export const PBR_RENDER_GL_VERTEX_GLSL = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(-1.0, -1.0);
  if (gl_VertexID == 1) { p = vec2(3.0, -1.0); }
  if (gl_VertexID == 2) { p = vec2(-1.0, 3.0); }
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

// ── GLSL: path tracer (fragment twin of the compute kernel) ──

export const PBR_RENDER_GL_TRACE_GLSL = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
precision highp usampler2D;
${PBR_RENDER_GL_UNIFORM_BLOCK_GLSL}
uniform sampler2D uPartsTex;
uniform usampler2D uCellsTex;
uniform usampler2D uEntriesTex;
uniform usampler2D uTargetsTex;
uniform sampler2D uCausticTex;
uniform sampler2D uCryptoTex;
uniform sampler3D uFogTex;
// Phase B unit E: the full light list (rgba32float, two
// texels per light, at most 256 lights). Bound always on
// unit 7; read only when u.manyLights stands.
uniform sampler2D uLightsTex;
// Unit F (#285 rev2): the previous batch's merged records.
// Bound on units 8 / 9 / 10 (6 is the fog volume's, 7 the
// light list's); the dummy texture stands in while reuse is
// off, and its zero meta fails the validity checks.
uniform sampler2D uRestirPrevA;
uniform sampler2D uRestirPrevB;
uniform sampler2D uRestirPrevC;
KaloPtLight kaloPtLightAt(int li) {
  if (u.manyLights > 0.5) {
    vec4 a = texelFetch(uLightsTex, ivec2(li * 2, 0), 0);
    vec4 b = texelFetch(uLightsTex, ivec2(li * 2 + 1, 0), 0);
    return KaloPtLight(a.xyz, a.w, b.xyz, b.w);
  }
  return u.lights[li];
}
layout(location = 0) out vec4 outAccum;
layout(location = 1) out vec4 outAov;
layout(location = 2) out vec4 outGuide;
layout(location = 3) out vec4 outSq;
layout(location = 4) out vec4 outCrypto;
layout(location = 5) out vec4 outRestirA;
layout(location = 6) out vec4 outRestirB;
layout(location = 7) out vec4 outRestirC;

vec4 kaloPtPart(uint i) {
  return texelFetch(uPartsTex, ivec2(int(i & 1023u), int(i >> 10u)), 0);
}
uvec2 kaloPtCell(uint i) {
  return texelFetch(uCellsTex, ivec2(int(i & 1023u), int(i >> 10u)), 0).rg;
}
uint kaloPtEntry(uint i) {
  return texelFetch(uEntriesTex, ivec2(int(i & 1023u), int(i >> 10u)), 0).r;
}

uint gSeed;
void kaloPtSeed(uint px, uint py, uint s) {
  gSeed = px * 1973u + py * 9277u + s * 26699u + 1u;
}
float kaloPtRnd() {
  gSeed = gSeed * 1664525u + 1013904223u;
  return float(gSeed >> 8u) / 16777216.0;
}
float kaloPtHash(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
}
float kaloPtNoise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(kaloPtHash(i), kaloPtHash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(kaloPtHash(i + vec3(0.0, 1.0, 0.0)), kaloPtHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(kaloPtHash(i + vec3(0.0, 0.0, 1.0)), kaloPtHash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(kaloPtHash(i + vec3(0.0, 1.0, 1.0)), kaloPtHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
float kaloPtEnvHash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float kaloPtEnvNoise2(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 g = f * f * (3.0 - 2.0 * f);
  return mix(mix(kaloPtEnvHash2(i), kaloPtEnvHash2(i + vec2(1.0, 0.0)), g.x),
             mix(kaloPtEnvHash2(i + vec2(0.0, 1.0)), kaloPtEnvHash2(i + vec2(1.0, 1.0)), g.x), g.y);
}
// FIX-F2-ENV: the environment functions are the prototype's,
// verbatim — the same replacement as the WebGPU path in
// lib/gpgpuPbrRender.ts, so the F10 cross-check compares two
// paths carrying the same environment (the dim copies that
// stood here were the same ~1/10-bright port as the WGSL side).
vec3 kaloPtEnvSharp(vec3 d) {
  float up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 base = mix(vec3(0.02, 0.02, 0.022), vec3(0.50, 0.53, 0.60), pow(up, 1.8));
  float sd = max(dot(d, u.sunDir), 0.0);
  vec3 sun = vec3(1.0, 0.95, 0.88) * (pow(sd, 900.0) * 22.0 + pow(sd, 90.0) * 1.6 + pow(sd, 7.0) * 0.28);
  float strip1 = pow(max(dot(d, normalize(vec3(-0.45, 0.75, 0.35))), 0.0), 24.0) * 2.4;
  float strip2 = pow(max(dot(d, normalize(vec3(0.8, 0.15, -0.4))), 0.0), 90.0) * 3.6;
  float az = atan(d.z, d.x);
  float cl = kaloPtEnvNoise2(vec2(az * 2.2 + 3.0, d.y * 7.0)) * kaloPtEnvNoise2(vec2(az * 5.0 - 1.0, d.y * 13.0 + 2.0));
  float cloudBand = smoothstep(0.05, 0.35, d.y) * (1.0 - smoothstep(0.45, 0.8, d.y));
  base += vec3(0.16, 0.16, 0.17) * cl * cloudBand;
  base -= vec3(0.05, 0.05, 0.05) * smoothstep(0.55, 0.85, cl) * cloudBand;
  vec3 horizon = vec3(1.0, 0.84, 0.60) * pow(1.0 - abs(d.y), 6.0) * 0.10;
  return base + sun + vec3(strip1 + strip2) + horizon;
}
vec3 kaloPtEnvBlur(vec3 d) {
  float up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 base = mix(vec3(0.03, 0.03, 0.035), vec3(0.42, 0.43, 0.47), pow(up, 1.3));
  float soft = pow(max(dot(d, normalize(vec3(-0.3, 0.7, 0.3))), 0.0), 3.0) * 0.7;
  float sd = max(dot(d, u.sunDir), 0.0);
  vec3 glow = vec3(1.0, 0.90, 0.74) * pow(sd, 3.0) * 0.20;
  vec3 horizon = vec3(1.0, 0.82, 0.56) * pow(1.0 - abs(d.y), 5.0) * 0.07;
  return base + vec3(soft) + glow + horizon;
}
vec3 kaloPtEnvMap(vec3 d, float rough) {
  float cr = cos(u.envRot); float sr = sin(u.envRot);
  vec3 dr = vec3(d.x * cr - d.z * sr, d.y, d.x * sr + d.z * cr);
  // FIX-F2-ENV: the prototype's mix factor (rough * 1.15).
  return mix(kaloPtEnvSharp(dr), kaloPtEnvBlur(dr), clamp(rough * 1.15, 0.0, 1.0));
}
float kaloPtDGgx(float nh, float r) {
  float a = max(r * r, 1e-3); float a2 = a * a;
  float d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d);
}
// PBR-W2 bundle A: the sheen / anisotropy / iridescence lobes,
// mirrored from the WebGPU path (lib/gpgpuPbrRender.ts).
float kaloPtSheenDV(float ndh, float ndl, float ndv) {
  float aS = clamp(u.sheenRoughness, 0.03, 1.0);
  float aS2 = aS * aS;
  float sin2h = max(1.0 - ndh * ndh, 0.0078125);
  float dCharlie = (2.0 + 1.0 / aS2) * pow(sin2h, 0.5 / aS2) / (2.0 * 3.14159265);
  float vNeubelt = 1.0 / max(4.0 * (ndl + ndv - ndl * ndv), 1e-4);
  return dCharlie * vNeubelt;
}
float kaloPtDaniso(vec3 N, vec3 Hv, float rough) {
  float ndh = max(dot(N, Hv), 0.0);
  float alpha = max(rough * rough, 1e-4);
  float aspect = sqrt(max(1.0 - 0.9 * u.anisotropy, 0.01));
  float ax = max(alpha / aspect, 1e-4);
  float ay = max(alpha * aspect, 1e-4);
  vec3 refv = vec3(0.0, 1.0, 0.0);
  if (abs(N.y) > 0.9) { refv = vec3(1.0, 0.0, 0.0); }
  vec3 T0 = normalize(refv - N * dot(refv, N));
  vec3 B0 = cross(N, T0);
  float th = u.anisotropyRotation * 6.2831853;
  vec3 T = T0 * cos(th) + B0 * sin(th);
  vec3 B = B0 * cos(th) - T0 * sin(th);
  float tdh = dot(T, Hv); float bdh = dot(B, Hv);
  float q = (tdh * tdh) / (ax * ax) + (bdh * bdh) / (ay * ay) + ndh * ndh;
  return 1.0 / (3.14159265 * ax * ay * q * q);
}
vec3 kaloPtFilmFresnel(float cosT) {
  // The film substrate is this route's scene IOR (u.ior).
  float n0 = 1.0; float n1 = max(u.iridescenceIor, 1.0); float n2 = u.ior;
  float sinT0 = sqrt(max(1.0 - cosT * cosT, 0.0));
  float cosT1 = sqrt(max(1.0 - (sinT0 / n1) * (sinT0 / n1), 0.0));
  float cosT2 = sqrt(max(1.0 - (sinT0 / n2) * (sinT0 / n2), 0.0));
  float rs01 = (n0 * cosT - n1 * cosT1) / (n0 * cosT + n1 * cosT1);
  float rp01 = (n1 * cosT - n0 * cosT1) / (n1 * cosT + n0 * cosT1);
  float rs12 = (n1 * cosT1 - n2 * cosT2) / (n1 * cosT1 + n2 * cosT2);
  float rp12 = (n2 * cosT1 - n1 * cosT2) / (n2 * cosT1 + n1 * cosT2);
  vec3 ph = 4.0 * 3.14159265 * n1 * u.iridescenceThickness * cosT1 / vec3(650.0, 550.0, 450.0);
  vec3 ec = cos(ph); vec3 es = sin(ph);
  vec3 ns = vec3(rs01) + vec3(rs12) * ec; vec3 nsi = vec3(rs12) * es;
  vec3 ds = vec3(1.0) + vec3(rs01 * rs12) * ec; vec3 dsi = vec3(rs01 * rs12) * es;
  vec3 Rs = (ns * ns + nsi * nsi) / (ds * ds + dsi * dsi);
  vec3 np = vec3(rp01) + vec3(rp12) * ec; vec3 npi = vec3(rp12) * es;
  vec3 dp = vec3(1.0) + vec3(rp01 * rp12) * ec; vec3 dpi = vec3(rp01 * rp12) * es;
  vec3 Rp = (np * np + npi * npi) / (dp * dp + dpi * dpi);
  return clamp(0.5 * (Rs + Rp), 0.0, 1.0);
}
float kaloPtSphHit(vec3 ro, vec3 rd, vec3 c, float r) {
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  float cc = dot(oc, oc) - r * r;
  float h = b * b - cc;
  if (h < 0.0) { return -1.0; }
  float s = sqrt(h);
  float t0 = -b - s;
  if (t0 > 1e-3) { return t0; }
  float t1 = -b + s;
  if (t1 > 1e-3) { return t1; }
  return -1.0;
}
uint kaloPtGridCellAt(int cx, int cy, int cz) {
  int d = int(u.gridDim);
  int x = clamp(cx, 0, d - 1); int y = clamp(cy, 0, d - 1); int z = clamp(cz, 0, d - 1);
  return uint((z * d + y) * d + x);
}
vec2 kaloPtGridClip(vec3 ro, vec3 rd, float tMax) {
  vec3 bmin = u.gridMin; vec3 bmax = u.gridMin + vec3(float(u.gridDim) * u.gridCell);
  float t0 = 0.0; float t1 = tMax;
  for (int a = 0; a < 3; a++) {
    float inv = 1.0 / rd[a];
    float ta = (bmin[a] - ro[a]) * inv; float tb = (bmax[a] - ro[a]) * inv;
    if (ta > tb) { float tmp = ta; ta = tb; tb = tmp; }
    t0 = max(t0, ta); t1 = min(t1, tb);
    if (t1 < t0) { return vec2(-1.0, -1.0); }
  }
  return vec2(t0, t1);
}
vec2 kaloPtGridHit(vec3 ro, vec3 rd, float tMax, bool anyHit) {
  vec2 clip = kaloPtGridClip(ro, rd, tMax);
  if (clip.x < 0.0) { return vec2(-1.0, -1.0); }
  float bestT = tMax; float bestIdx = -1.0;
  // REVIEW2B-S3-8: the start offset is capped at half the chord
  // inside the grid - a grazing ray whose chord (clip.y - clip.x)
  // is shorter than 1e-4 would otherwise start outside the grid
  // (past bmax), land in an out-of-range start cell and test no
  // particle at all.
  float nudge = min(1e-4, 0.5 * (clip.y - clip.x));
  vec3 p = ro + rd * (clip.x + nudge);
  int d = int(u.gridDim);
  // REVIEW2B-S3-8: clamp the start cell into the grid - entry
  // exactly through the max face can floor to gridDim and would
  // lose the entry cell itself. In-range start cells are
  // unaffected.
  ivec3 cell = clamp(ivec3(floor((p - u.gridMin) / u.gridCell)), ivec3(0), ivec3(d - 1));
  ivec3 step = ivec3(sign(rd));
  vec3 inv = vec3(1.0) / max(abs(rd), vec3(1e-9));
  vec3 tDelta = u.gridCell * inv;
  vec3 tNext = vec3(0.0);
  for (int a = 0; a < 3; a++) {
    float boundary = u.gridMin[a] + float(cell[a] + (step[a] > 0 ? 1 : 0)) * u.gridCell;
    tNext[a] = abs(rd[a]) > 1e-9 ? abs((boundary - ro[a]) * inv[a]) : 1e30;
  }
  // REVIEW2B-S3-8: the DDA cap follows the grid size - a ray
  // crossing the grid diagonally visits up to 3 * gridDim - 2
  // cells (190 at gridDim 64), so the fixed cap of 160 cut the
  // traversal short and never tested the far cells.
  for (int it = 0; it < 3 * d; it++) {
    if (cell.x < 0 || cell.y < 0 || cell.z < 0 || cell.x >= d || cell.y >= d || cell.z >= d) { break; }
    uvec2 cr = kaloPtCell(kaloPtGridCellAt(cell.x, cell.y, cell.z));
    for (uint k = 0u; k < cr.y; k++) {
      uint pi = kaloPtEntry(cr.x + k);
      vec4 pp = kaloPtPart(pi);
      float t = kaloPtSphHit(ro, rd, pp.xyz, pp.w);
      if (t > 1e-3 && t < bestT) {
        bestT = t; bestIdx = float(pi);
        if (anyHit) { return vec2(bestT, bestIdx + 1.0); }
      }
    }
    float tCell = min(tNext.x, min(tNext.y, tNext.z));
    if (tCell > bestT && bestIdx >= 0.0) { break; }
    if (tNext.x <= tNext.y && tNext.x <= tNext.z) { cell.x += step.x; tNext.x += tDelta.x; }
    else if (tNext.y <= tNext.z) { cell.y += step.y; tNext.y += tDelta.y; }
    else { cell.z += step.z; tNext.z += tDelta.z; }
  }
  return vec2(bestIdx >= 0.0 ? bestT : -1.0, bestIdx + 1.0);
}
vec3 kaloPtRotY(vec3 v, float a) {
  float c = cos(a); float s = sin(a);
  return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}
vec3 kaloPtTangent(vec3 n) {
  vec3 a = abs(n.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  return normalize(cross(a, n));
}
vec3 kaloPtGgxDir(vec3 n, vec3 v, float rough) {
  float a = max(rough * rough, 1e-3);
  float u1 = kaloPtRnd(); float u2 = kaloPtRnd();
  float phi = 6.2831853 * u1;
  float cth = sqrt((1.0 - u2) / (1.0 + (a * a - 1.0) * u2));
  float sth = sqrt(max(1.0 - cth * cth, 0.0));
  vec3 t = kaloPtTangent(n); vec3 b = cross(n, t);
  vec3 h = normalize(t * (sth * cos(phi)) + b * (sth * sin(phi)) + n * cth);
  return reflect(-v, h);
}
vec3 kaloPtCosDir(vec3 n) {
  float u1 = kaloPtRnd(); float u2 = kaloPtRnd();
  float phi = 6.2831853 * u1;
  float r = sqrt(u2);
  vec3 t = kaloPtTangent(n); vec3 b = cross(n, t);
  return normalize(t * (r * cos(phi)) + b * (r * sin(phi)) + n * sqrt(max(1.0 - u2, 0.0)));
}
vec3 kaloPtLightPoint(vec3 n) {
  vec3 c = u.lightPosW;
  if (u.lightRadius <= 0.001) { return c; }
  vec3 toL = normalize(c - n);
  vec3 t = kaloPtTangent(toL); vec3 b = cross(toL, t);
  float a = 6.2831853 * kaloPtRnd(); float r = u.lightRadius * sqrt(kaloPtRnd());
  return c + (t * cos(a) + b * sin(a)) * r;
}
float kaloPtVisToPoint(vec3 p, vec3 target) {
  vec3 lv = target - p; float dl = length(lv); vec3 ld = lv / max(dl, 1e-6);
  if (u.mode > 0.5) {
    vec3 ro2 = kaloPtRotY(p - u.rotCenter, -u.rot) + u.rotCenter;
    vec3 ld2 = kaloPtRotY(ld, -u.rot);
    vec2 h = kaloPtGridHit(ro2, ld2, dl, true);
    return h.y > 0.5 ? 0.0 : 1.0;
  }
  float th = kaloPtSphHit(p, ld, u.meshCenter, u.meshRadius);
  return (th > 1e-3 && th < dl) ? 0.0 : 1.0;
}
vec3 kaloPtLightPointAt(KaloPtLight lg, vec3 p) {
  vec3 c = lg.pos;
  if (lg.radius <= 0.001) { return c; }
  vec3 toL = normalize(c - p);
  vec3 t = kaloPtTangent(toL); vec3 b = cross(toL, t);
  float a = 6.2831853 * kaloPtRnd(); float r = lg.radius * sqrt(kaloPtRnd());
  return c + (t * cos(a) + b * sin(a)) * r;
}
float kaloPtGauss(float x, float mu, float s1, float s2) {
  float d = x - mu;
  float s = d < 0.0 ? s1 : s2;
  return exp((-d * d) / (2.0 * s * s));
}
vec3 kaloPtSpecTint(float lam) {
  float x = 1.056 * kaloPtGauss(lam, 599.8, 37.9, 31.0) + 0.362 * kaloPtGauss(lam, 442.0, 16.0, 26.7) - 0.065 * kaloPtGauss(lam, 501.1, 20.4, 26.2);
  float y = 0.821 * kaloPtGauss(lam, 568.8, 46.9, 40.5) + 0.286 * kaloPtGauss(lam, 530.9, 16.3, 31.1);
  float z = 1.217 * kaloPtGauss(lam, 437.0, 11.8, 36.0) + 0.681 * kaloPtGauss(lam, 459.0, 26.0, 13.8);
  return vec3(x, y, z) / max(y, 1e-4);
}
float kaloPtPhaseHG(float cosT, float g) {
  float d = 1.0 + g * g - 2.0 * g * cosT;
  return (1.0 - g * g) / (4.0 * 3.14159265 * pow(max(d, 1e-6), 1.5));
}
vec3 kaloPtHgDir(vec3 d, float g) {
  float cosT = 0.0;
  if (abs(g) < 0.001) { cosT = 1.0 - 2.0 * kaloPtRnd(); }
  else {
    float t = (1.0 - g * g) / (1.0 - g + 2.0 * g * kaloPtRnd());
    cosT = clamp((1.0 + g * g - t * t) / (2.0 * g), -1.0, 1.0);
  }
  float sinT = sqrt(max(1.0 - cosT * cosT, 0.0));
  float phi = 6.2831853 * kaloPtRnd();
  vec3 t = kaloPtTangent(d); vec3 b = cross(d, t);
  return normalize(t * (sinT * cos(phi)) + b * (sinT * sin(phi)) + d * cosT);
}
vec3 kaloPtIsoDir() {
  float z = kaloPtRnd() * 2.0 - 1.0;
  float a = 6.2831853 * kaloPtRnd();
  float r = sqrt(max(1.0 - z * z, 0.0));
  return vec3(r * cos(a), z, r * sin(a));
}
float kaloPtTexFactor(vec3 p) {
  if (u.texMode == 0u) { return 1.0; }
  if (u.texMode == 2u) {
    float s = sin(p.y * u.texScale * 3.14159265);
    return s > 0.0 ? 1.0 : u.texB;
  }
  int cx = int(floor(p.x * u.texScale));
  int cy = int(floor(p.y * u.texScale));
  int cz = int(floor(p.z * u.texScale));
  int par = ((cx + cy + cz) % 2 + 2) % 2;
  return par == 0 ? 1.0 : u.texB;
}
float kaloPtCryptoKey(vec3 c) {
  uint h = uint(int(floor(c.x * 73856093.0))) ^ uint(int(floor(c.y * 19349663.0))) ^ uint(int(floor(c.z * 83492791.0)));
  h = (h ^ (h >> 13u)) * 0x5bd1e995u;
  h = h ^ (h >> 15u);
  return 100.0 + float(h % 100000u);
}
void kaloPtCryptoMerge(inout float k1, inout float c1, inout float k2, inout float c2, float key, float cnt) {
  if (cnt <= 0.0) { return; }
  if (c1 == 0.0 || k1 == key) { k1 = key; c1 += cnt; return; }
  if (c2 == 0.0 || k2 == key) { k2 = key; c2 += cnt; return; }
  if (c1 <= c2) { k1 = key; c1 = cnt; } else { k2 = key; c2 = cnt; }
}
bool kaloPtWalkSss(vec3 p0, vec3 nIn, bool front, vec3 cen, float rad, vec3 albW, inout vec3 ro, inout vec3 rd, inout vec3 thr) {
  vec3 din = front ? -nIn : nIn;
  vec3 p = p0 + din * 1e-3;
  vec3 dir = kaloPtCosDir(din);
  vec3 wth = vec3(1.0);
  for (int s = 0; s < 24; s++) {
    float step = -log(max(kaloPtRnd(), 1e-6)) * u.sssRadius;
    vec3 oc = p - cen;
    float bq = dot(oc, dir);
    float cq = dot(oc, oc) - rad * rad;
    float hq = bq * bq - cq;
    if (hq < 0.0) { return false; }
    float tex = -bq + sqrt(hq);
    if (step >= tex) {
      vec3 ep = p + dir * tex;
      vec3 en = normalize(ep - cen);
      ro = ep + en * 1e-3;
      rd = dir;
      thr = thr * wth;
      return true;
    }
    p = p + dir * step;
    wth *= albW;
    dir = kaloPtIsoDir();
  }
  return false;
}
float kaloPtVolOccl(vec3 p, vec3 lp) {
  vec3 lv = lp - p; float dl = length(lv); vec3 ld = lv / max(dl, 1e-6);
  if (u.mode > 0.5) {
    float th = kaloPtSphHit(p, ld, u.volCenter, u.volRadius);
    return (th > 1e-3 && th < dl) ? 0.0 : 1.0;
  }
  float th = kaloPtSphHit(p, ld, u.meshCenter, u.meshRadius);
  return (th > 1e-3 && th < dl) ? 0.0 : 1.0;
}
float kaloPtFogGridAt(vec3 p) {
  vec3 rel = (p - u.fogBoxMin) / max(u.fogBoxSpan, 1e-6);
  if (any(lessThan(rel, vec3(0.0))) || any(greaterThan(rel, vec3(1.0)))) { return 0.0; }
  return texture(uFogTex, rel).r;
}
vec2 kaloPtFogBoxInterval(vec3 ro, vec3 rd) {
  vec3 bmin = u.fogBoxMin;
  vec3 bmax = u.fogBoxMin + vec3(u.fogBoxSpan);
  float t0 = 0.0;
  float t1 = 1e30;
  for (int a = 0; a < 3; a++) {
    float o = ro[a];
    float d = rd[a];
    if (abs(d) < 1e-9) {
      if (o < bmin[a] || o > bmax[a]) { return vec2(1.0, 0.0); }
    } else {
      float ta = (bmin[a] - o) / d;
      float tb = (bmax[a] - o) / d;
      if (ta > tb) { float tmp = ta; ta = tb; tb = tmp; }
      t0 = max(t0, ta);
      t1 = min(t1, tb);
    }
  }
  return vec2(t0, t1);
}
bool kaloPtSampleFog(inout vec3 ro, inout vec3 rd, float tMax, inout vec3 thr, inout vec3 col, inout vec3 aov, bool firstHit) {
  if (u.fogGrid > 0.5) {
    float densG = u.fogDensity;
    vec2 iv = kaloPtFogBoxInterval(ro, rd);
    float t0 = iv.x;
    float t1 = min(iv.y, tMax);
    if (t0 < t1) {
      float t = t0;
      vec3 eventP = vec3(0.0);
      bool hasEvent = false;
      for (int e = 0; e < 200; e++) {
        float step = -log(max(kaloPtRnd(), 1e-6)) / densG;
        t += step;
        if (t >= t1) { break; }
        vec3 p = ro + rd * t;
        if (kaloPtRnd() < kaloPtFogGridAt(p)) { eventP = p; hasEvent = true; break; }
      }
      if (hasEvent) {
        thr *= u.fogColor;
        if (firstHit) {
          KaloPtLight lg = u.lights[0];
          vec3 lp = kaloPtLightPointAt(lg, eventP);
          vec3 lv = lp - eventP; float dl = length(lv); vec3 ld = lv / max(dl, 1e-6);
          float ph = kaloPtPhaseHG(dot(rd, ld), u.fogG);
          float occ = kaloPtVolOccl(eventP, lp);
          float att = lg.intensity / (1.0 + 0.012 * dl * dl);
          vec3 insc = thr * u.fogColor * (kaloPtEnvBlur(rd) * 0.35 + lg.col * (ph * 6.2831853 * att * occ));
          col += insc;
          if (u.aov == 1u) { aov += insc; }
        }
        ro = eventP;
        rd = kaloPtHgDir(rd, u.fogG);
        return true;
      }
      float cell = max(u.fogBoxSpan / 32.0, 1e-4);
      int steps = int(ceil((t1 - t0) / cell));
      steps = min(steps, 512);
      float dt = (t1 - t0) / float(steps);
      float tau = 0.0;
      for (int s = 0; s < steps; s++) {
        vec3 p = ro + rd * (t0 + (float(s) + 0.5) * dt);
        tau += kaloPtFogGridAt(p) * dt;
      }
      thr *= exp(-densG * tau);
    }
    return false;
  }
  float dens = u.fogDensity;
  float t = 0.0;
  for (int e = 0; e < 10; e++) {
    float step = -log(max(kaloPtRnd(), 1e-6)) / dens;
    if (t + step >= tMax) {
      thr *= exp(-dens * tMax);
      return false;
    }
    t += step;
    vec3 p = ro + rd * t;
    thr *= u.fogColor;
    if (firstHit) {
      KaloPtLight lg = u.lights[0];
      vec3 lp = kaloPtLightPointAt(lg, p);
      vec3 lv = lp - p; float dl = length(lv); vec3 ld = lv / max(dl, 1e-6);
      float ph = kaloPtPhaseHG(dot(rd, ld), u.fogG);
      float occ = kaloPtVolOccl(p, lp);
      float att = lg.intensity / (1.0 + 0.012 * dl * dl);
      vec3 insc = thr * u.fogColor * (kaloPtEnvBlur(rd) * 0.35 + lg.col * (ph * 6.2831853 * att * occ));
      col += insc;
      if (u.aov == 1u) { aov += insc; }
    }
    ro = p;
    rd = kaloPtHgDir(rd, u.fogG);
    return true;
  }
  return false;
}
struct KaloPtTraceOut {
  vec3 col; vec3 aov; float depth; float idv; vec3 gn; float gd; float ckey;
  // Unit F: the primary hit's merged reservoir record
  // (rValid is 0 unless the merge produced a winner).
  vec3 rLp; float rW; vec3 rHitP; vec3 rN; float rC; uint rLi; uint rValid;
};
// Phase B unit L: medium-stack helpers, mirrored from
// the WebGPU path (fixed capacity 4; id 0 = air, 1 =
// mesh sphere medium, 2 = particle medium).
uint kaloPtMedTop(in uint s[4], int d) { return d > 0 ? s[d - 1] : 0u; }
void kaloPtMedPush(inout uint s[4], inout int d, uint id) {
  if (d < 4) { s[d] = id; d += 1; }
}
void kaloPtMedPop(inout uint s[4], inout int d, uint id) {
  for (int i = d - 1; i >= 0; i--) {
    if (s[i] == id) {
      for (int j = i; j + 1 < d; j++) { s[j] = s[j + 1]; }
      d -= 1;
      break;
    }
  }
}
uint kaloPtMedFarAfterPop(in uint s[4], int d, uint id) {
  int idx = -1;
  for (int i = d - 1; i >= 0; i--) {
    if (s[i] == id) { idx = i; break; }
  }
  if (idx < 0) { return kaloPtMedTop(s, d); }
  if (idx < d - 1) { return s[d - 1]; }
  if (d >= 2) { return s[d - 2]; }
  return 0u;
}
// Unit F: one candidate evaluation of the B8 reservoir
// target at a shading point — the exact arithmetic of the
// reservoir loop body, factored out so the merge step can
// re-evaluate a stored winner at the destination point
// (h_d(Y_s)) with the destination's own context. Consumes
// no random draws: the light point is an input, so the
// initial reservoir built from it keeps the pre-F draw
// sequence exactly (stage-0 equivalence).
struct KaloPtCand { vec3 cd; vec3 cs; float phat; };
KaloPtCand kaloPtEvalCand(KaloPtLight lg, vec3 lp2, vec3 hitP, vec3 n, vec3 v, vec3 albT, vec3 f0, float rough, float metal, float trans, vec3 specTintV) {
  KaloPtCand r;
  r.cd = vec3(0.0); r.cs = vec3(0.0); r.phat = 0.0;
  vec3 lv2 = lp2 - hitP; float dl2 = length(lv2); vec3 ld2 = lv2 / max(dl2, 1e-6);
  float ndl2 = max(dot(n, ld2), 0.0);
  if (ndl2 <= 0.0) { return r; }
  float att2 = lg.intensity / (1.0 + 0.012 * dl2 * dl2);
  vec3 hv2 = normalize(v + ld2);
  float ndh2r = max(dot(n, hv2), 0.0);
  float dgr = kaloPtDGgx(ndh2r, rough);
  if (u.anisotropy > 0.001) { dgr = kaloPtDaniso(n, hv2, rough); }
  float sp2 = dgr * pow(ndh2r, 3.0);
  // FIX-F6-GLASS: the prototype's (1 - transmission) gate
  // on the direct diffuse (the reservoir target), mirrored
  // from the WebGPU path.
  vec3 cd = albT * (1.0 - metal) * (1.0 - trans) * ndl2 * att2 * lg.col * specTintV;
  vec3 f0r = f0;
  if (u.iridescence > 0.001) {
    f0r = mix(f0, kaloPtFilmFresnel(max(dot(hv2, v), 0.0)), u.iridescence * (1.0 - metal));
  }
  vec3 cs = f0r * sp2 * 6.0 * ndl2 * att2 * lg.col * specTintV;
  if (u.sheen > 0.001) {
    cs += albT * kaloPtSheenDV(ndh2r, ndl2, max(dot(n, v), 0.0)) * ndl2 * att2 * lg.col * specTintV * 3.14159265 * u.sheen;
  }
  r.cd = cd; r.cs = cs;
  r.phat = max(cd.r + cs.r, max(cd.g + cs.g, cd.b + cs.b));
  return r;
}

// Unit F: one stored record of the previous batch. The meta
// word is float-bit packed into texture B's fourth channel:
// bit 31 valid, bits 30..7 batch, bits 6..4 winner light.
// The generation is not stored — the host clears both sets
// when the generation advances (the same observable
// invalidation as the WGSL generation check).
struct KaloPtRestirRec {
  vec3 lp; float w; vec3 hitP; vec3 nrm; float c; uint li; uint batch; bool valid;
};
KaloPtRestirRec kaloPtRestirLoad(uint nx, uint ny) {
  ivec2 tc = ivec2(int(nx), int(ny));
  vec4 ra = texelFetch(uRestirPrevA, tc, 0);
  vec4 rb = texelFetch(uRestirPrevB, tc, 0);
  vec4 rc = texelFetch(uRestirPrevC, tc, 0);
  uint meta = floatBitsToUint(rb.w);
  KaloPtRestirRec r;
  r.lp = ra.xyz; r.w = ra.w;
  r.hitP = rb.xyz;
  r.nrm = rc.xyz; r.c = rc.w;
  r.li = (meta >> 4u) & 7u;
  r.batch = (meta >> 7u) & 0xFFFFFFu;
  r.valid = (meta & 0x80000000u) != 0u;
  return r;
}
bool kaloPtRestirUsable(KaloPtRestirRec r, uint curBatch) {
  return r.valid && r.batch <= curBatch && (curBatch - r.batch) <= 4u && r.li < u.lightCount;
}

KaloPtTraceOut kaloPtTrace(vec3 ro0, vec3 rd0, uint px, uint py) {
  KaloPtTraceOut traceOut;
  traceOut.col = vec3(0.0); traceOut.aov = vec3(0.0); traceOut.depth = 0.0; traceOut.idv = 0.0;
  traceOut.gn = vec3(0.0); traceOut.gd = 80.0; traceOut.ckey = 0.0;
  traceOut.rLp = vec3(0.0); traceOut.rW = 0.0; traceOut.rHitP = vec3(0.0);
  traceOut.rN = vec3(0.0); traceOut.rC = 0.0; traceOut.rLi = 0u; traceOut.rValid = 0u;
  vec3 alb = u.baseColor;
  float metal = u.metallic;
  float rough = max(u.roughness, 0.03);
  vec3 f0 = mix(vec3(0.08 * u.specularLevel), alb, metal);
  float trans = clamp(u.transmission, 0.0, 1.0);
  float heroLambda = 0.0;
  float waveB = -1.0; // FIX-F6-GLASS: per-path hero band (the prototype's 'wave').
  vec3 specTintV = vec3(1.0);
  float iorL = u.ior;
  if (u.spectral == 1u) {
    heroLambda = 380.0 + 320.0 * kaloPtRnd();
    specTintV = kaloPtSpecTint(heroLambda);
    iorL = 1.0 + (u.ior - 1.0) * (1.0 + u.specDisp * 0.03 * (555.0 - heroLambda) / 175.0);
  }
  vec3 ro = ro0; vec3 rd = rd0;
  vec3 thr = vec3(1.0);
  bool first = true;
  bool lastSpec = false;
  // FIX-F6-GLASS: interior state for the Beer term below,
  // mirrored from the WebGPU path.
  // Phase B unit L: the boolean is now the depth of a
  // fixed medium stack (capacity 4), mirrored from the
  // WebGPU path. (The two forms agree only along paths
  // that start outside a medium, whose crossings the
  // trace fully registers, and that never reflect at a
  // face of a different medium while inside a medium;
  // see the WebGPU comment. Correction 2026-12-14;
  // X4 reflection 2026-12-14.)
  uint medStack[4];
  int medDepth = 0;
  float caust = 0.0;
  // FIX-F2-ENV: the prototype's loop bound (segments run
  // while b <= bounces), mirrored from the WebGPU path.
  int nB = int(u.bounces + 0.5);
  for (int b = 0; b < 9; b++) {
    if (b > nB) { break; }
    float hitT = 1e30; vec3 hitN = vec3(0.0, 1.0, 0.0); bool isGround = false; vec3 hitP = vec3(0.0); float hitIdx = -1.0;
    if (u.mode > 0.5) {
      vec3 ctr = u.rotCenter;
      vec3 ro2 = kaloPtRotY(ro - ctr, -u.rot) + ctr;
      vec3 rd2 = kaloPtRotY(rd, -u.rot);
      vec2 gh = kaloPtGridHit(ro2, rd2, hitT, false);
      if (gh.y > 0.5) {
        hitT = gh.x; hitIdx = gh.y - 1.0;
        vec4 pp = kaloPtPart(uint(hitIdx));
        hitP = ro + rd * hitT;
        vec3 hp2 = ro2 + rd2 * hitT;
        hitN = kaloPtRotY(normalize(hp2 - pp.xyz), u.rot);
      }
    } else {
      float tm = kaloPtSphHit(ro, rd, u.meshCenter, u.meshRadius);
      if (tm > 1e-3) { hitT = tm; hitP = ro + rd * hitT; hitN = normalize(hitP - u.meshCenter); }
    }
    if (abs(rd.y) > 1e-6) {
      float tg = -ro.y / rd.y;
      if (tg > 1e-3 && tg < hitT) { hitT = tg; hitP = ro + rd * tg; hitN = vec3(0.0, 1.0, 0.0); isGround = true; hitIdx = -1.0; }
    }
    vec3 hitC = u.meshCenter; float hitR = u.meshRadius;
    if (hitIdx >= 0.0) {
      vec4 ppw = kaloPtPart(uint(hitIdx));
      hitR = ppw.w;
      hitC = u.mode > 0.5 ? kaloPtRotY(ppw.xyz - u.rotCenter, u.rot) + u.rotCenter : ppw.xyz;
    }
    if (u.fogDensity > 0.0) {
      float segT = hitT < 1e29 ? hitT : 80.0;
      vec3 roF = ro; vec3 rdF = rd; vec3 thrF = thr;
      vec3 colF = traceOut.col; vec3 aovF = traceOut.aov;
      bool fogged = kaloPtSampleFog(roF, rdF, segT, thrF, colF, aovF, first);
      traceOut.col = colF; traceOut.aov = aovF;
      if (fogged) {
        ro = roF; rd = rdF; thr = thrF;
        b -= 1;
        continue;
      }
      thr = thrF;
    }
    if (hitT > 1e29) {
      // FIX-F2-ENV: fixed miss roughness 0.3, as the prototype.
      vec3 env = kaloPtEnvMap(rd, 0.3) * u.envIntensity * specTintV;
      traceOut.col += thr * env;
      if (u.aov == 1u && !lastSpec) { traceOut.aov += thr * env; }
      if (u.aov == 2u && lastSpec) { traceOut.aov += thr * env; }
      break;
    }
    bool front = dot(rd, hitN) < 0.0;
    vec3 n = front ? hitN : -hitN;
    vec3 texP = hitP;
    if (u.mode > 0.5 && u.rot != 0.0) { texP = kaloPtRotY(hitP - u.rotCenter, -u.rot) + u.rotCenter; }
    vec3 albT = alb * kaloPtTexFactor(texP);
    if (first) {
      traceOut.depth = hitT;
      traceOut.idv = isGround ? 0.0 : 1.0;
      if (hitIdx >= 0.0) { traceOut.idv = 2.0 + fract(hitIdx * 0.61803398875) * 6.0; }
      traceOut.gn = n; traceOut.gd = hitT;
      traceOut.ckey = isGround ? 2.0 : 1.0;
      if (hitIdx >= 0.0) { traceOut.ckey = kaloPtCryptoKey(kaloPtPart(uint(hitIdx)).xyz); }
      if (u.aov == 3u) { traceOut.aov = n * 0.5 + 0.5; return traceOut; }
      // FIX-F5-AOV: prototype gate AOV definitions, mirrored
      // from the WebGPU path (depth 1 - clamp(t / 34); ID is a
      // grayscale constant: ground 0.25, particle 0.50, mesh
      // 0.85), not the idv palette.
      if (u.aov == 4u) { traceOut.aov = vec3(1.0 - clamp(hitT / 34.0, 0.0, 1.0)); return traceOut; }
      if (u.aov == 5u) { traceOut.aov = vec3(isGround ? 0.25 : (hitIdx >= 0.0 ? 0.5 : 0.85)); return traceOut; }
    }
    vec3 lp = kaloPtLightPointAt(u.lights[0], hitP);
    vec3 lv = lp - hitP; float dl = length(lv); vec3 ld = lv / max(dl, 1e-6);
    float ndl = max(dot(n, ld), 0.0);
    // FIX-F2-ENV: the prototype's origin offsets (visibility
    // 0.03, bounces 0.02), mirrored from the WebGPU path.
    float vis = kaloPtVisToPoint(hitP + n * 0.03, lp);
    float att = u.lights[0].intensity / (1.0 + 0.012 * dl * dl);
    if (isGround) {
      float gtex = kaloPtTexFactor(vec3(hitP.x, 0.0, hitP.z));
      // FIX-F2-ENV: the prototype's ground form, mirrored from
      // the WebGPU path — per-light (0.10 + 0.90 * vis) factors
      // and a +0.30 environment term inside the 0.055 * gtex
      // factor; the caustic stays folded into the key light.
      vec3 glight = u.lights[0].col * specTintV * (ndl * att * (0.10 + 0.90 * vis + caust));
      for (int li = 1; li < 256; li++) {
        if (li >= int(u.lightCount)) { break; }
        KaloPtLight lg = kaloPtLightAt(li);
        vec3 lp2 = kaloPtLightPointAt(lg, hitP);
        vec3 lv2 = lp2 - hitP; float dl2 = length(lv2); vec3 ld2 = lv2 / max(dl2, 1e-6);
        float ndl2 = max(ld2.y, 0.0);
        if (ndl2 > 0.0) {
          float vis2 = kaloPtVisToPoint(hitP + n * 0.03, lp2);
          float att2 = lg.intensity / (1.0 + 0.012 * dl2 * dl2);
          glight += lg.col * specTintV * (ndl2 * att2 * (0.10 + 0.90 * vis2));
        }
      }
      vec3 gdir = thr * vec3(0.055) * gtex * (glight + vec3(0.30));
      if (u.causticMode == 1u && trans > 0.01) {
        vec3 btint = pow(clamp(u.baseColor, vec3(0.03), vec3(1.0)), vec3(0.8));
        vec2 guv = (hitP.xz + vec2(22.0)) / 44.0 * 256.0 - 0.5;
        ivec2 g0 = ivec2(floor(guv)); vec2 gf = fract(guv);
        float gv = 0.0;
        for (int oy = 0; oy < 2; oy++) {
          for (int ox = 0; ox < 2; ox++) {
            int cx = clamp(g0.x + ox, 0, 255); int cy = clamp(g0.y + oy, 0, 255);
            float wgt = (ox == 1 ? gf.x : 1.0 - gf.x) * (oy == 1 ? gf.y : 1.0 - gf.y);
            gv += texelFetch(uCausticTex, ivec2(cx, cy), 0).r * wgt;
          }
        }
        float caustic = gv / max(u.photonTotal, 1.0) * u.causticScale * trans;
        gdir += thr * btint * specTintV * (caustic * att * ndl);
      }
      traceOut.col += gdir;
      if (u.aov == 1u) { traceOut.aov += gdir; }
      // FIX-F2-ENV: the prototype's ground bounce (0.40 * gtex
      // throughput, GGX reflection at roughness 0.30, path ends
      // if the reflected ray dives below the plane).
      thr *= vec3(0.40) * gtex;
      ro = hitP + n * 0.02;
      rd = kaloPtGgxDir(n, -rd, 0.30); lastSpec = true;
      medDepth = 0;
      if (rd.y < 0.0) { break; }
    } else {
      // Phase B unit D: the emissive term (Le) of the mesh
      // sphere, mirrored from the WebGPU path (the GL path
      // has no BVH hits, so the mesh gate needs no hitBvh).
      if (u.emissive > 0u && !isGround && hitIdx < 0.0 && dot(hitN, rd) < 0.0) {
        float leW = 1.0;
        if (b > 0 && !lastSpec && u.emissiveReg > 0u) { leW = 0.5; }
        traceOut.col += thr * u.emissiveCol * (u.emissiveIntensity * leW);
      }
      // FIX-F6-GLASS: Beer absorption for the segment just
      // travelled inside the medium, in the prototype's form,
      // mirrored from the WebGPU path.
      if (medDepth > 0) {
        vec3 absorb = pow(clamp(alb, vec3(0.03), vec3(1.0)), vec3(hitT * 0.14));
        thr *= absorb;
      }
      // Phase B unit L: same-medium crossings pass
      // straight through, mirrored from the WebGPU path.
      bool medPass = false;
      if (trans > 0.01 && metal < 0.5) {
        uint hitMed = hitIdx >= 0.0 ? 2u : 1u;
        uint nearMed = kaloPtMedTop(medStack, medDepth);
        uint farMed = hitMed;
        if (!front) {
          nearMed = hitMed;
          farMed = kaloPtMedFarAfterPop(medStack, medDepth, hitMed);
        }
        if (nearMed == farMed && nearMed != 0u) {
          if (front) { kaloPtMedPush(medStack, medDepth, hitMed); }
          else { kaloPtMedPop(medStack, medDepth, hitMed); }
          ro = hitP + rd * 0.02;
          lastSpec = true;
          medPass = true;
        }
      }
      if (!medPass) {
      vec3 v = -rd;
      vec3 dirDif = vec3(0.0);
      vec3 dirSpc = vec3(0.0);
      if (u.restir == 1u && u.lightCount > 0u) {
        float wSum = 0.0; float winPhat = 0.0;
        vec3 winCd = vec3(0.0); vec3 winCs = vec3(0.0); vec3 winLp = vec3(0.0);
        int winLi = -1;
        for (int li = 0; li < 256; li++) {
          if (li >= int(u.lightCount)) { break; }
          KaloPtLight lg = kaloPtLightAt(li);
          vec3 lp2 = kaloPtLightPointAt(lg, hitP);
          KaloPtCand ev = kaloPtEvalCand(lg, lp2, hitP, n, v, albT, f0, rough, metal, trans, specTintV);
          float phat = ev.phat;
          if (phat <= 0.0) { continue; }
          wSum += phat;
          if (kaloPtRnd() * wSum < phat) {
            winPhat = phat; winCd = ev.cd; winCs = ev.cs; winLp = lp2; winLi = li;
          }
        }
        bool reuseF = first && (u.restirTemporal > 0.5 || u.restirSpatial > 0.5);
        if (!reuseF) {
          if (winPhat > 0.0) {
            float visW = kaloPtVisToPoint(hitP + n * 0.03, winLp);
            // B8 weight convention: W = wSum / max(phat, 1e-9) (no 1/L).
            float wgt = wSum / max(winPhat, 1e-9);
            dirDif = thr * winCd * visW * wgt;
            dirSpc = thr * winCs * visW * wgt;
          }
        } else {
          // Unit F: merge the initial reservoir with the
          // previous batch's records (primary hits only) —
          // the explicit merge denominator of the WGSL
          // kernel, mirrored: a_s = c_s * W_s * h_d(Y_s),
          // A = sum a_s, C = sum c_s, the winner drawn in
          // proportion to a_s, W_d = A / (C * max(h_d(Y_d),
          // 1e-9)). The initial reservoir always takes part
          // with c = 1; reused sources are capped at
          // M_CAP = 20 per batch (D1). The confidence C is
          // a merge weight, NOT an independent sample count
          // (design 3.7); a source that passes the validity
          // checks but re-evaluates to h_d = 0 adds its
          // confidence but no contribution, and a source
          // that fails the checks adds neither (design
          // 3.5). Spatial reuse can carry a structural
          // negative bias where supports disagree (design
          // 3.7); temporal reuse at the same pixel does
          // not, given generation invalidation (host-side
          // here: the record sets are cleared when the
          // generation advances).
          uint curBatch = u.sampleStart / 4u;
          vec3 cLp[5]; float cW[5]; float cCf[5]; int cLi[5];
          int nC = 0;
          if (u.restirTemporal > 0.5) {
            KaloPtRestirRec rec = kaloPtRestirLoad(px, py);
            if (kaloPtRestirUsable(rec, curBatch)) {
              cLp[nC] = rec.lp; cW[nC] = rec.w; cCf[nC] = rec.c; cLi[nC] = int(rec.li); nC += 1;
            }
          }
          if (u.restirSpatial > 0.5) {
            // The 4 neighbours of the PREVIOUS batch only,
            // in the fixed order left, right, up, down
            // (D4); the selection draws nothing.
            for (int k = 0; k < 4; k++) {
              int nx = int(px); int ny = int(py);
              if (k == 0) { nx -= 1; } else if (k == 1) { nx += 1; } else if (k == 2) { ny -= 1; } else { ny += 1; }
              if (nx < 0 || ny < 0 || nx >= int(u.resX) || ny >= int(u.resY)) { continue; }
              KaloPtRestirRec rec = kaloPtRestirLoad(uint(nx), uint(ny));
              if (!kaloPtRestirUsable(rec, curBatch)) { continue; }
              if (distance(rec.hitP, hitP) > 0.02 * u.meshRadius) { continue; }
              if (dot(rec.nrm, n) < 0.9) { continue; }
              cLp[nC] = rec.lp; cW[nC] = rec.w; cCf[nC] = rec.c; cLi[nC] = int(rec.li); nC += 1;
            }
          }
          float sA[6]; vec3 sCd[6]; vec3 sCs[6]; vec3 sLp[6]; float sH[6]; int sLi[6];
          int nSrc = 0;
          float mA = 0.0; float mC = 0.0;
          if (winPhat > 0.0) {
            float w0 = wSum / max(winPhat, 1e-9);
            float a0 = 1.0 * w0 * winPhat;
            sA[nSrc] = a0; sCd[nSrc] = winCd; sCs[nSrc] = winCs; sLp[nSrc] = winLp; sH[nSrc] = winPhat; sLi[nSrc] = winLi;
            nSrc += 1; mA += a0; mC += 1.0;
          }
          for (int k = 0; k < nC; k++) {
            KaloPtCand ev = kaloPtEvalCand(kaloPtLightAt(cLi[k]), cLp[k], hitP, n, v, albT, f0, rough, metal, trans, specTintV);
            float ck = min(cCf[k], 20.0);
            float ak = ck * cW[k] * ev.phat;
            sA[nSrc] = ak; sCd[nSrc] = ev.cd; sCs[nSrc] = ev.cs; sLp[nSrc] = cLp[k]; sH[nSrc] = ev.phat; sLi[nSrc] = cLi[k];
            nSrc += 1; mA += ak; mC += ck;
          }
          if (mA > 0.0) {
            int win = 0;
            for (int k = 0; k < nSrc; k++) { if (sA[k] > 0.0) { win = k; } }
            float pick = kaloPtRnd() * mA;
            float run = 0.0;
            for (int k = 0; k < nSrc; k++) {
              run += sA[k];
              if (pick < run) { win = k; break; }
            }
            float wD = mA / (mC * max(sH[win], 1e-9));
            float visW = kaloPtVisToPoint(hitP + n * 0.03, sLp[win]);
            dirDif = thr * sCd[win] * visW * wD;
            dirSpc = thr * sCs[win] * visW * wD;
            traceOut.rLp = sLp[win]; traceOut.rW = wD;
            traceOut.rHitP = hitP;
            traceOut.rN = n; traceOut.rC = mC;
            traceOut.rLi = uint(sLi[win]); traceOut.rValid = 1u;
          }
        }
      } else {
        for (int li = 0; li < 256; li++) {
          if (li >= int(u.lightCount)) { break; }
          KaloPtLight lg = kaloPtLightAt(li);
          vec3 lp2 = kaloPtLightPointAt(lg, hitP);
          vec3 lv2 = lp2 - hitP; float dl2 = length(lv2); vec3 ld2 = lv2 / max(dl2, 1e-6);
          float ndl2 = max(dot(n, ld2), 0.0);
          if (ndl2 <= 0.0) { continue; }
          float vis2 = kaloPtVisToPoint(hitP + n * 0.03, lp2);
          float att2 = lg.intensity / (1.0 + 0.012 * dl2 * dl2);
          vec3 hv2 = normalize(v + ld2);
          // FIX-F2-ENV: the prototype's direct specular form
          // (D * 0.22 * Schlick-F * PI * ndl), mirrored from the
          // WebGPU path.
          float ndh2 = max(dot(n, hv2), 0.0);
          float hdv2 = max(dot(hv2, v), 0.0);
          vec3 fres2 = f0 + (vec3(1.0) - f0) * pow(1.0 - hdv2, 5.0);
          if (u.iridescence > 0.001) {
            fres2 = mix(fres2, kaloPtFilmFresnel(hdv2), u.iridescence * (1.0 - metal));
          }
          float dSpc2 = kaloPtDGgx(ndh2, rough);
          if (u.anisotropy > 0.001) { dSpc2 = kaloPtDaniso(n, hv2, rough); }
          vec3 sp2v = fres2 * (dSpc2 * 0.22 * 3.14159265 * ndl2);
          // FIX-F6-GLASS: the prototype's (1 - transmission)
          // gate on the direct diffuse, mirrored from the
          // WebGPU path.
          dirDif += thr * (albT * (1.0 - metal) * (1.0 - trans) * ndl2) * vis2 * att2 * lg.col * specTintV;
          dirSpc += thr * sp2v * vis2 * att2 * lg.col * specTintV;
          if (u.sheen > 0.001) {
            dirSpc += thr * albT * kaloPtSheenDV(ndh2, ndl2, max(dot(n, v), 0.0)) * ndl2 * vis2 * att2 * lg.col * specTintV * 3.14159265 * u.sheen;
          }
        }
      }
      vec3 dirAll = dirDif + dirSpc;
      traceOut.col += dirAll;
      if (u.aov == 1u) { traceOut.aov += dirDif; }
      if (u.aov == 2u) { traceOut.aov += dirSpc; }
      if (trans > 0.01 && b == 0 && front && u.causticMode == 0u) {
        vec3 refr = refract(rd, n, 1.0 / iorL);
        if (dot(refr, refr) > 0.5) {
          vec3 exitP = hitP + refr * (u.meshRadius * 1.15);
          float cg = kaloPtSphHit(exitP, ld, u.meshCenter, u.meshRadius);
          float tg2 = -1.0;
          if (cg < 0.0 && abs(ld.y) > 1e-6) { tg2 = -(exitP.y) / ld.y; }
          if (tg2 > 0.0) {
            vec3 gp = exitP + ld * tg2;
            float rr = length(gp.xz - u.meshCenter.xz);
            float ring = exp(-pow((rr - u.meshRadius * 0.55) / (u.meshRadius * 0.30), 2.0));
            caust = ring * 1.6 * vis;
          }
        }
      }
      // FIX-F2-ENV: the Schlick F at this hit, shared by the
      // prototype-form bounce selection below.
      float fsch = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
      if (u.sss > 0.0 && kaloPtRnd() < u.sss) {
        vec3 nro = ro; vec3 nrd = rd; vec3 nthr = thr;
        bool sssOk = kaloPtWalkSss(hitP, n, front, hitC, hitR, clamp(albT, vec3(0.02), vec3(1.0)), nro, nrd, nthr);
        ro = nro; rd = nrd; thr = nthr; lastSpec = false;
        medDepth = 0;
        if (!sssOk) { break; }
      } else if (trans > 0.01 && metal < 0.5 && kaloPtRnd() < trans) {
        // FIX-F6-GLASS: the prototype's transmission branch
        // form, mirrored from the WebGPU path (metallic gate,
        // Schlick split to a mirror reflection, per-path hero
        // band, 0.02 origins; Beer at the hit processing top).
        // Phase B unit L: IOR ratio against the far-side
        // medium, mirrored from the WebGPU path.
        uint hitMed = hitIdx >= 0.0 ? 2u : 1u;
        uint nearMed = kaloPtMedTop(medStack, medDepth);
        uint farMed = hitMed;
        if (!front) {
          nearMed = hitMed;
          farMed = kaloPtMedFarAfterPop(medStack, medDepth, hitMed);
        }
        float eta = (nearMed == 0u ? 1.0 : iorL) / (farMed == 0u ? 1.0 : iorL);
        vec3 refr = refract(rd, n, eta);
        if (dot(refr, refr) < 0.001 || kaloPtRnd() < fsch) {
          rd = normalize(reflect(rd, n)); lastSpec = true;
          ro = hitP + n * 0.02;
          // (unit L: a reflection leaves the stack unchanged.)
        } else {
          if (u.quality > 2.5 && u.spectral == 0u) {
            if (waveB < 0.0) {
              waveB = kaloPtRnd();
              if (waveB < 0.3333) { thr *= vec3(3.0, 0.0, 0.0); }
              else if (waveB < 0.6667) { thr *= vec3(0.0, 3.0, 0.0); }
              else { thr *= vec3(0.0, 0.0, 3.0); }
            }
            float deta = 1.0;
            if (waveB < 0.3333) { deta = 0.988; } else if (waveB >= 0.6667) { deta = 1.012; }
            vec3 refr2 = refract(rd, n, eta * deta);
            if (dot(refr2, refr2) > 0.001) { refr = refr2; }
          }
          rd = normalize(refr);
          ro = hitP - n * 0.02;
          lastSpec = true;
          if (front) { kaloPtMedPush(medStack, medDepth, hitMed); }
          else { kaloPtMedPop(medStack, medDepth, hitMed); }
        }
      } else if (kaloPtRnd() < clamp(0.25 + 0.75 * max(metal, fsch), 0.05, 1.0)) {
        // FIX-F2-ENV: the prototype's bounce selection and
        // throughputs, mirrored from the WebGPU path.
        rd = kaloPtGgxDir(n, v, rough); lastSpec = true;
        thr *= mix(vec3(fsch), albT, metal);
        ro = hitP + n * 0.02;
        medDepth = 0;
      } else {
        rd = kaloPtCosDir(n); lastSpec = false;
        thr *= albT * (1.0 - metal) * (1.0 - trans);
        ro = hitP + n * 0.02;
        medDepth = 0;
      }
      }
    }
    first = false;
    // FIX-F2-ENV: Russian roulette starts at b > 2 with the
    // prototype's 0.05 throughput floor (was b > 1 / 1e-4).
    if (b > 2) {
      float p = max(thr.r, max(thr.g, thr.b));
      if (kaloPtRnd() > p) { break; }
      thr /= max(p, 0.05);
    }
  }
  return traceOut;
}

void main() {
  uint px = uint(gl_FragCoord.x);
  uint py = uint(gl_FragCoord.y);
  uint idx = py * u.resX + px;
  uint target = texelFetch(uTargetsTex, ivec2(int(idx & 1023u), int(idx >> 10u)), 0).r;
  vec3 acc = vec3(0.0); vec3 aovA = vec3(0.0);
  vec4 gAcc = vec4(0.0); vec4 sqA = vec4(0.0);
  float ck1 = 0.0; float cc1 = 0.0; float ck2 = 0.0; float cc2 = 0.0;
  uint added = 0u;
  KaloPtTraceOut lastT;
  bool tracedLast = false;
  for (uint s = 0u; s < 4u; s++) {
    kaloPtSeed(px, py, u.sampleStart + s);
    if (u.adapt == 1u && (u.sampleStart + s) >= target) { continue; }
    float jx = (float(px) + kaloPtRnd()) / float(u.resX) * 2.0 - 1.0;
    float jy = 1.0 - (float(py) + kaloPtRnd()) / float(u.resY) * 2.0;
    vec3 ro = u.camPosW;
    vec3 rd = normalize(u.camFwd + u.camRight * (jx / u.focal) + u.camUp * (jy / u.focal));
    if (u.aperture > 0.001) {
      float aa = 6.2831853 * kaloPtRnd(); float rr = u.aperture * 0.05 * sqrt(kaloPtRnd());
      vec3 off = u.camRight * (cos(aa) * rr) + u.camUp * (sin(aa) * rr);
      ro = u.camPosW + off;
      vec3 fp = u.camPosW + rd * u.focusDist;
      rd = normalize(fp - ro);
    }
    KaloPtTraceOut t = kaloPtTrace(ro, rd, px, py);
    if (s == 3u) { lastT = t; tracedLast = true; }
    acc += t.col;
    aovA += t.aov;
    added += 1u;
    gAcc += vec4(t.gn, t.gd);
    if (u.adapt == 1u) {
      float lum = dot(t.col, vec3(0.2126, 0.7152, 0.0722));
      sqA += vec4(t.col * t.col, lum * lum);
    }
    kaloPtCryptoMerge(ck1, cc1, ck2, cc2, t.ckey, 1.0);
  }
  outAccum = vec4(acc, float(added));
  outAov = vec4(aovA, float(added));
  outGuide = gAcc;
  outSq = sqA;
  vec4 prev = texelFetch(uCryptoTex, ivec2(int(px), int(py)), 0);
  float bk1 = prev.x; float bc1 = prev.y; float bk2 = prev.z; float bc2 = prev.w;
  kaloPtCryptoMerge(bk1, bc1, bk2, bc2, ck1, cc1);
  kaloPtCryptoMerge(bk1, bc1, bk2, bc2, ck2, cc2);
  outCrypto = vec4(bk1, bc1, bk2, bc2);
  // Unit F (I2): the batch's record is the LAST sample's
  // merged result. The host routes these outputs and
  // attaches the write set only while reuse stands; a
  // pixel whose last sample was skipped by the adaptive
  // rule copies its previous record through, so the record
  // stands and ages out by the batch-gap rule.
  if (u.restir == 1u && (u.restirTemporal > 0.5 || u.restirSpatial > 0.5)) {
    if (tracedLast) {
      uint rValidBit = (lastT.rValid != 0u && lastT.rLi < 8u) ? 1u : 0u;
      uint meta = (rValidBit << 31u) | (((u.sampleStart / 4u) & 0xFFFFFFu) << 7u) | ((lastT.rLi & 7u) << 4u);
      outRestirA = vec4(lastT.rLp, lastT.rW);
      outRestirB = vec4(lastT.rHitP, uintBitsToFloat(meta));
      outRestirC = vec4(lastT.rN, lastT.rC);
    } else {
      outRestirA = texelFetch(uRestirPrevA, ivec2(int(px), int(py)), 0);
      outRestirB = texelFetch(uRestirPrevB, ivec2(int(px), int(py)), 0);
      outRestirC = texelFetch(uRestirPrevC, ivec2(int(px), int(py)), 0);
    }
  } else {
    outRestirA = vec4(0.0); outRestirB = vec4(0.0); outRestirC = vec4(0.0);
  }
}
`;

// ── GLSL: B9 photon walk (vertex twin of the photon kernel) ──

export const PBR_RENDER_GL_PHOTON_VERTEX_GLSL = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${PBR_RENDER_GL_UNIFORM_BLOCK_GLSL}
flat out int vHit;
uint gPhSeed;
void kaloPhSeed(uint s) { gPhSeed = s * 2654435761u + 1u; }
float kaloPhRnd() {
  gPhSeed = gPhSeed * 1664525u + 1013904223u;
  return float(gPhSeed >> 8u) / 16777216.0;
}
float kaloPhSphHit(vec3 ro, vec3 rd, vec3 c, float r) {
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  float cc = dot(oc, oc) - r * r;
  float h = b * b - cc;
  if (h < 0.0) { return -1.0; }
  float s = sqrt(h);
  float t0 = -b - s;
  if (t0 > 1e-3) { return t0; }
  float t1 = -b + s;
  if (t1 > 1e-3) { return t1; }
  return -1.0;
}
vec3 kaloPhTangent(vec3 n) {
  vec3 a = abs(n.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  return normalize(cross(a, n));
}
void kaloPhMiss() {
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  gl_PointSize = 1.0;
  vHit = 0;
}
void main() {
  uint i = uint(gl_VertexID);
  kaloPhSeed(i + u.sampleStart + uint(u.photonTotal));
  KaloPtLight lg = u.lights[0];
  vec3 cen = u.meshCenter;
  float rad = u.meshRadius;
  vec3 toC = normalize(cen - lg.pos);
  vec3 lt = kaloPhTangent(toC); vec3 lb = cross(toC, lt);
  float la = 6.2831853 * kaloPhRnd(); float lr = lg.radius * sqrt(kaloPhRnd());
  vec3 origin = lg.pos + (lt * cos(la) + lb * sin(la)) * lr;
  float ja = 6.2831853 * kaloPhRnd(); float jr = rad * 0.95 * sqrt(kaloPhRnd());
  vec3 aim = cen + (lt * cos(ja) + lb * sin(ja)) * jr;
  vec3 dir = normalize(aim - origin);
  float t1 = kaloPhSphHit(origin, dir, cen, rad);
  if (t1 < 0.0) { kaloPhMiss(); return; }
  vec3 p1 = origin + dir * t1;
  vec3 n1 = normalize(p1 - cen);
  vec3 r1 = refract(dir, n1, 1.0 / u.ior);
  if (dot(r1, r1) < 0.5) { kaloPhMiss(); return; }
  float t2 = kaloPhSphHit(p1 - n1 * 1e-3, r1, cen, rad);
  if (t2 < 0.0) { kaloPhMiss(); return; }
  vec3 p2 = (p1 - n1 * 1e-3) + r1 * t2;
  vec3 n2 = -normalize(p2 - cen);
  vec3 r2 = refract(r1, n2, u.ior);
  if (dot(r2, r2) < 0.5) { kaloPhMiss(); return; }
  if (abs(r2.y) < 1e-6) { kaloPhMiss(); return; }
  float tg = -p2.y / r2.y;
  if (tg < 0.0) { kaloPhMiss(); return; }
  vec3 gp = p2 + r2 * tg;
  int gx = int((gp.x + 22.0) / 44.0 * 256.0);
  int gz = int((gp.z + 22.0) / 44.0 * 256.0);
  if (gx < 0 || gx > 255 || gz < 0 || gz > 255) { kaloPhMiss(); return; }
  gl_Position = vec4((float(gx) + 0.5) / 256.0 * 2.0 - 1.0, (float(gz) + 0.5) / 256.0 * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vHit = 1;
}
`;

export const PBR_RENDER_GL_PHOTON_FRAGMENT_GLSL = /* glsl */ `#version 300 es
precision highp float;
flat in int vHit;
layout(location = 0) out vec4 outPhoton;
void main() {
  if (vHit == 0) { discard; }
  outPhoton = vec4(1.0, 0.0, 0.0, 0.0);
}
`;

// ── GLSL: B3 à-trous denoiser (fragment twin) ───────────────

export const PBR_RENDER_GL_DENOISE_GLSL = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uDenSrc;
uniform sampler2D uDenGuide;
uniform sampler2D uDenSq;
uniform vec4 uDenParams;
layout(location = 0) out vec4 outDen;
vec3 denMean(ivec2 p) {
  vec4 s = texelFetch(uDenSrc, p, 0);
  float n = max(s.w, 1.0);
  return s.rgb / n;
}
vec3 denGuideN(ivec2 p) {
  float n = max(texelFetch(uDenSrc, p, 0).w, 1.0);
  return texelFetch(uDenGuide, p, 0).rgb / n;
}
float denGuideD(ivec2 p) {
  float n = max(texelFetch(uDenSrc, p, 0).w, 1.0);
  return texelFetch(uDenGuide, p, 0).w / n;
}
void main() {
  int resX = int(uDenParams.x); int resY = int(uDenParams.y);
  int step = int(uDenParams.z); bool useVar = uDenParams.w > 0.5;
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec3 c0 = denMean(ip);
  vec3 n0 = denGuideN(ip);
  float d0 = denGuideD(ip);
  float lum0 = dot(c0, vec3(0.2126, 0.7152, 0.0722));
  float varLum = 0.0;
  if (useVar) {
    float cnt = max(texelFetch(uDenSrc, ip, 0).w, 1.0);
    varLum = max(texelFetch(uDenSq, ip, 0).w / cnt - lum0 * lum0, 0.0);
  }
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int oy = -2; oy <= 2; oy++) {
    for (int ox = -2; ox <= 2; ox++) {
      ivec2 kp = ivec2(clamp(ip.x + ox * step, 0, resX - 1), clamp(ip.y + oy * step, 0, resY - 1));
      vec3 ck = denMean(kp);
      vec3 nk = denGuideN(kp);
      float dk = denGuideD(kp);
      float kw = float((2 - abs(ox)) * (2 - abs(oy))) / 4.0 + 0.25;
      float wl = 0.0;
      if (useVar) {
        wl = exp(-abs(dot(ck, vec3(0.2126, 0.7152, 0.0722)) - lum0) / max(sqrt(varLum) * 1.5, 1e-3));
      } else {
        wl = 1.0 / (1.0 + abs(dot(ck, vec3(0.2126, 0.7152, 0.0722)) - lum0) * 12.0);
      }
      float wn = dot(n0, n0) < 0.01 ? 1.0 : pow(clamp(dot(n0, nk) / max(length(n0) * length(nk), 1e-9), 0.0, 1.0), 32.0);
      float wd = exp(-abs(dk - d0) * 0.08);
      float w = kw * wl * wn * wd;
      sum += ck * w;
      wsum += w;
    }
  }
  vec3 outv = sum / max(wsum, 1e-6);
  float cnt0 = max(texelFetch(uDenSrc, ip, 0).w, 1.0);
  outDen = vec4(outv * cnt0, cnt0);
}
`;

// ── GLSL: present (tone map once, at the end) ───────────────
//
// Fragment twin of PBR_RENDER_PRESENT_WGSL for hosts that
// present into a canvas. uPresent carries (total, resX, resY,
// aov) and uPresent2.x the denoise-active flag, mirroring the
// WGSL pb / pb2 uniforms. The only geometric difference is
// the Y flip documented in the header.

export const PBR_RENDER_GL_PRESENT_GLSL = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uAccumTex;
uniform sampler2D uAovTex;
uniform sampler2D uCryptoTex;
uniform sampler2D uDenTex;
uniform vec4 uPresent;
uniform vec4 uPresent2;
layout(location = 0) out vec4 fragColor;
vec3 kaloPtAces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3(0.0), vec3(1.0));
}
void main() {
  int resX = int(uPresent.y); int resY = int(uPresent.z);
  int x = min(int(gl_FragCoord.x), resX - 1);
  int yTop = min(int(gl_FragCoord.y), resY - 1);
  ivec2 tp = ivec2(x, resY - 1 - yTop);
  float total = max(uPresent.x, 1.0);
  float aov = uPresent.w;
  vec4 acc = texelFetch(uAccumTex, tp, 0);
  vec4 aovA = texelFetch(uAovTex, tp, 0);
  if (aov > 5.5) {
    vec4 cry = texelFetch(uCryptoTex, tp, 0);
    float key = aov > 6.5 ? cry.z : cry.x;
    float cov = (aov > 6.5 ? cry.w : cry.y) / max(cry.y + cry.w, 1.0);
    vec3 col = vec3(fract(key * 0.61803398875), fract(key * 0.31830988), fract(key * 0.14112001));
    fragColor = vec4(clamp(col * cov + vec3(0.08), vec3(0.0), vec3(1.0)), 1.0);
    return;
  }
  if (uPresent2.x > 0.5 && aov < 0.5) {
    vec4 den = texelFetch(uDenTex, tp, 0);
    vec3 lin = den.rgb / max(den.w, 1.0);
    fragColor = vec4(pow(kaloPtAces(lin), vec3(0.4545)), 1.0);
    return;
  }
  if (aov > 2.5) {
    fragColor = vec4(clamp(aovA.rgb / total, vec3(0.0), vec3(1.0)), 1.0);
    return;
  }
  if (aov > 0.5) {
    fragColor = vec4(pow(kaloPtAces(aovA.rgb / total), vec3(0.4545)), 1.0);
    return;
  }
  fragColor = vec4(pow(kaloPtAces(acc.rgb / total), vec3(0.4545)), 1.0);
}
`;

/** The present pipeline's shader sources (vertex + fragment),
 * for hosts that present into a canvas context — the twin of
 * PBR_RENDER_PRESENT_MODULE_WGSL. */
export const PBR_RENDER_GL_PRESENT_MODULE_GLSL =
  `${PBR_RENDER_GL_VERTEX_GLSL}\n${PBR_RENDER_GL_PRESENT_GLSL}`;

// ── Renderer (context + targets + accumulation) ─────────────
//
// The execution half, mirroring createPbrRenderer's semantics
// field for field: the same scene / params objects, the same
// batch discipline (4 samples per batch, the seed base patched
// per batch), the same photon pre-pass condition and batch
// size, the same adaptive loop and denoise ping-pong. The
// execution differences are only the ones the header records
// (textures for buffers, MRT + blending for accumulation, the
// crypto ping-pong, POINTS for photons).

/** Per-draw-buffer blending surfaces. The entry points are
 * WebGL2 core in the specification, but hosts differ in where
 * they actually stand: some expose them on the context itself,
 * others only on an extension object — EXT_draw_buffers_indexed
 * (core names) or OES_draw_buffers_indexed (OES-suffixed
 * names; the only form the ANGLE / Metal stack on the current
 * gate host provides, where the context itself never grows
 * them). The TS DOM lib bundled with this repo declares only
 * the OES-suffixed extension interface; declare the core-name
 * surfaces structurally (the minimal-typing approach the
 * WebGPU side of PBR-2 uses for its device surface). */
interface PbrRenderGlDrawBufferBlend {
  blendFunci: (buf: number, src: number, dst: number) => void;
}

type PbrRenderGlBlendFunci = (buf: number, src: number, dst: number) => void;

/** Resolve the per-draw-buffer blend entry point from
 * whichever surface the host provides it on, in the order:
 * the context itself (core form), the EXT extension object
 * (core names), the OES extension object (suffixed names).
 * Returns null when no surface provides it — creation keeps
 * its explicit failure; there is no fallback accumulation
 * path without indexed blending. */
function pbrRenderGlResolveBlendFunci(
  gl: WebGL2RenderingContext,
): PbrRenderGlBlendFunci | null {
  const core = (gl as WebGL2RenderingContext & Partial<PbrRenderGlDrawBufferBlend>)
    .blendFunci;
  if (typeof core === 'function') {
    return (buf, src, dst) => { core.call(gl, buf, src, dst); };
  }
  const ext = gl.getExtension('EXT_draw_buffers_indexed') as unknown as
    Partial<PbrRenderGlDrawBufferBlend> | null;
  if (ext && typeof ext.blendFunci === 'function') {
    const f = ext.blendFunci;
    return (buf, src, dst) => { f.call(ext, buf, src, dst); };
  }
  const oes = gl.getExtension('OES_draw_buffers_indexed');
  if (oes && typeof oes.blendFunciOES === 'function') {
    const f = oes.blendFunciOES;
    return (buf, src, dst) => { f.call(oes, buf, src, dst); };
  }
  return null;
}

function pbrRenderGlCompile(
  gl: WebGL2RenderingContext,
  type: number,
  src: string,
): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('PBR-4 WebGL2: shader allocation failed');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) ?? '(no log)';
    gl.deleteShader(sh);
    throw new Error(`PBR-4 WebGL2: shader compile failed: ${log}`);
  }
  return sh;
}

function pbrRenderGlProgram(
  gl: WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string,
): WebGLProgram {
  const vs = pbrRenderGlCompile(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = pbrRenderGlCompile(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('PBR-4 WebGL2: program allocation failed');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? '(no log)';
    gl.deleteProgram(prog);
    throw new Error(`PBR-4 WebGL2: program link failed: ${log}`);
  }
  return prog;
}

/**
 * Create the WebGL2 reserve renderer over an acquired
 * context (requestPbrRenderGlContext). Implements the same
 * PbrRenderer interface as createPbrRenderer; targets are
 * allocated for resX × resY pixels and the grid textures
 * start as 1×1 dummies so the trace program is always
 * well-formed (mirroring the WebGPU renderer's dummy
 * buffers), reallocated when a cloud scene is first set.
 */
export function createPbrRendererGl(
  ctx: PbrRenderGlContext,
  resXIn: number,
  resYIn: number,
): PbrRenderer {
  const gl = ctx.gl;
  const blendFunci = pbrRenderGlResolveBlendFunci(gl);
  if (!blendFunci) {
    throw new Error('PBR-4 WebGL2: per-draw-buffer blending (blendFunci) is unavailable');
  }
  const { resX, resY } = pbrRenderClampResolution(resXIn, resYIn);
  const px = resX * resY;
  const accInternal = ctx.format === 'float32' ? gl.RGBA32F : gl.RGBA16F;
  const causticInternal = ctx.format === 'float32' ? gl.R32F : gl.R16F;

  const mkTex = (
    w: number,
    h: number,
    internal: number,
    format: number,
    type: number,
    data: ArrayBufferView | null,
  ): WebGLTexture => {
    const tex = gl.createTexture();
    if (!tex) throw new Error('PBR-4 WebGL2: texture allocation failed');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  };
  const mkAccumTex = (): WebGLTexture =>
    mkTex(resX, resY, accInternal, gl.RGBA, gl.FLOAT, null);

  // Phase B unit G: the fog density field as an R16F 3D
  // texture (linear filtering is core for half float in
  // WebGL2). A 1x1x1 zero texture stands in until setScene
  // installs a real field.
  const mkTex3d = (
    dim: number,
    data: Uint16Array | null,
  ): WebGLTexture => {
    const tex = gl.createTexture();
    if (!tex) throw new Error('PBR-4 WebGL2: texture allocation failed');
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R16F, dim, dim, dim, 0, gl.RED, gl.HALF_FLOAT, data);
    gl.bindTexture(gl.TEXTURE_3D, null);
    return tex;
  };
  // The stand-in is created lazily and the whole 3D path
  // is skipped when the context offers no texImage3D (the
  // recording mock GL in the test suite); a real WebGL2
  // context always provides it.
  const hasTex3d = typeof (gl as unknown as { texImage3D?: unknown }).texImage3D === 'function';
  let fogTexGl: WebGLTexture | null = hasTex3d ? mkTex3d(1, new Uint16Array(1)) : null;
  let fogFieldInstalledGl = false;
  const installFogFieldGl = (g: PbrParticleGrid): boolean => {
    if (!hasTex3d) return false;
    const field = buildPbrFogDensityField(g);
    if (!field) return false;
    if (fogTexGl) gl.deleteTexture(fogTexGl);
    fogTexGl = mkTex3d(PBR_FOG_GRID_DIM, field);
    fogFieldInstalledGl = true;
    return true;
  };
  // Phase B unit E: the lights data texture on unit 7
  // (RGBA32F 512x1, two texels per light). Created once;
  // setScene rewrites its contents in place when the
  // many-lights extension stands.
  const mkLightsTexGl = (data: Float32Array | null): WebGLTexture => {
    const tex = gl.createTexture();
    if (!tex) throw new Error('PBR-4 WebGL2: texture allocation failed');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 512, 1, 0, gl.RGBA, gl.FLOAT, data);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  };
  let lightsTexGl: WebGLTexture | null = mkLightsTexGl(null);
  const installLightsTextureGl = (sc: PbrRenderScene): void => {
    if (!lightsTexGl) return;
    const data = packPbrLightsTextureData(sc);
    gl.bindTexture(gl.TEXTURE_2D, lightsTexGl);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 1, gl.RGBA, gl.FLOAT, data);
    gl.bindTexture(gl.TEXTURE_2D, null);
  };
  const installFogStandInGl = (): void => {
    if (!hasTex3d) return;
    if (fogTexGl) gl.deleteTexture(fogTexGl);
    fogTexGl = mkTex3d(1, new Uint16Array(1));
    fogFieldInstalledGl = false;
  };

  const accumTex = mkAccumTex();
  const aovTex = mkAccumTex();
  const guideTex = mkAccumTex();
  const sqTex = mkAccumTex();
  const cryptoTexA = mkAccumTex();
  const cryptoTexB = mkAccumTex();
  const denTexA = mkAccumTex();
  const denTexB = mkAccumTex();
  const causticTex = mkTex(256, 256, causticInternal, gl.RED, gl.FLOAT, null);
  const targetsTex = mkTex(
    PBR_RENDER_GL_DATA_TEX_WIDTH,
    Math.max(1, Math.ceil(px / PBR_RENDER_GL_DATA_TEX_WIDTH)),
    gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT,
    new Uint32Array(
      PBR_RENDER_GL_DATA_TEX_WIDTH
      * Math.max(1, Math.ceil(px / PBR_RENDER_GL_DATA_TEX_WIDTH)),
    ),
  );
  let partsTex = mkTex(1, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, new Float32Array(4));
  let cellsTex = mkTex(1, 1, gl.RG32UI, gl.RG_INTEGER, gl.UNSIGNED_INT, new Uint32Array(2));
  let entriesTex = mkTex(1, 1, gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, new Uint32Array(1));

  const mrtFbo = gl.createFramebuffer();
  if (!mrtFbo) throw new Error('PBR-4 WebGL2: framebuffer allocation failed');
  gl.bindFramebuffer(gl.FRAMEBUFFER, mrtFbo);
  const attach = (att: number, tex: WebGLTexture): void => {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, att, gl.TEXTURE_2D, tex, 0);
  };
  attach(gl.COLOR_ATTACHMENT0, accumTex);
  attach(gl.COLOR_ATTACHMENT1, aovTex);
  attach(gl.COLOR_ATTACHMENT2, guideTex);
  attach(gl.COLOR_ATTACHMENT3, sqTex);
  attach(gl.COLOR_ATTACHMENT4, cryptoTexB);
  gl.drawBuffers([
    gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2,
    gl.COLOR_ATTACHMENT3, gl.COLOR_ATTACHMENT4,
  ]);
  const causticFbo = gl.createFramebuffer();
  if (!causticFbo) throw new Error('PBR-4 WebGL2: framebuffer allocation failed');
  gl.bindFramebuffer(gl.FRAMEBUFFER, causticFbo);
  attach(gl.COLOR_ATTACHMENT0, causticTex);
  const denFbo = gl.createFramebuffer();
  if (!denFbo) throw new Error('PBR-4 WebGL2: framebuffer allocation failed');
  const readFbo = gl.createFramebuffer();
  if (!readFbo) throw new Error('PBR-4 WebGL2: framebuffer allocation failed');
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  const uniformBuf = gl.createBuffer();
  if (!uniformBuf) throw new Error('PBR-4 WebGL2: buffer allocation failed');
  gl.bindBuffer(gl.UNIFORM_BUFFER, uniformBuf);
  gl.bufferData(gl.UNIFORM_BUFFER, PBR_RENDER_UNIFORM_SIZE, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.UNIFORM_BUFFER, null);

  const vao = gl.createVertexArray();

  const traceProg = pbrRenderGlProgram(gl, PBR_RENDER_GL_VERTEX_GLSL, PBR_RENDER_GL_TRACE_GLSL);
  const photonProg = pbrRenderGlProgram(
    gl, PBR_RENDER_GL_PHOTON_VERTEX_GLSL, PBR_RENDER_GL_PHOTON_FRAGMENT_GLSL,
  );
  const denoiseProg = pbrRenderGlProgram(gl, PBR_RENDER_GL_VERTEX_GLSL, PBR_RENDER_GL_DENOISE_GLSL);
  for (const prog of [traceProg, photonProg]) {
    const idx = gl.getUniformBlockIndex(prog, 'KaloPtU');
    if (idx !== gl.INVALID_INDEX) gl.uniformBlockBinding(prog, idx, 0);
  }
  gl.useProgram(traceProg);
  const setSampler = (prog: WebGLProgram, name: string, unit: number): void => {
    const loc = gl.getUniformLocation(prog, name);
    if (loc) gl.uniform1i(loc, unit);
  };
  setSampler(traceProg, 'uPartsTex', 0);
  setSampler(traceProg, 'uCellsTex', 1);
  setSampler(traceProg, 'uEntriesTex', 2);
  setSampler(traceProg, 'uTargetsTex', 3);
  setSampler(traceProg, 'uCausticTex', 4);
  setSampler(traceProg, 'uCryptoTex', 5);
  setSampler(traceProg, 'uRestirPrevA', 8);
  setSampler(traceProg, 'uRestirPrevB', 9);
  setSampler(traceProg, 'uRestirPrevC', 10);
  setSampler(traceProg, 'uFogTex', 6);
  setSampler(traceProg, 'uLightsTex', 7);
  gl.useProgram(denoiseProg);
  setSampler(denoiseProg, 'uDenSrc', 0);
  setSampler(denoiseProg, 'uDenGuide', 1);
  setSampler(denoiseProg, 'uDenSq', 2);
  const denParamsLoc = gl.getUniformLocation(denoiseProg, 'uDenParams');
  gl.useProgram(null);

  let total = 0;
  let sampleCursor = 0;
  let uploadedGrid: PbrParticleGrid | null = null;
  let currentScene: PbrRenderScene | null = null;
  let currentParams: PbrRenderParams | null = null;
  let photonTotal = 0;
  let sqValid = false;
  let denoiseOut: WebGLTexture | null = null;
  // Crypto ping-pong: `cryptoRead` holds the stored pair the
  // next batch folds into; `cryptoWrite` is attached as the
  // MRT's fifth output for that batch. Swapped per batch.
  let cryptoRead = cryptoTexA;
  let cryptoWrite = cryptoTexB;
  // Unit F: the merged-record ping-pong — two sets of three
  // RGBA32F textures (A: winner light point + W; B: source
  // hit point + packed meta; C: source normal + C), swapped
  // per batch like the crypto pair. Created lazily the first
  // time a scene stands reuse up, and only on the float32
  // rung: the meta word packs bits into a float channel,
  // which needs exact 32-bit storage. On the float16 rung
  // the reuse flags stay inert — the outputs are never
  // routed and the reads hit the dummy texture, whose zero
  // meta fails the validity checks, so the merge reduces to
  // the initial reservoir. The generation is not stored in
  // the records: when it advances, the host clears both
  // sets, which is the same observable invalidation as the
  // WGSL generation check.
  const restirDummyTex = mkTex(1, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, new Float32Array(4));
  let restirSets: [WebGLTexture[], WebGLTexture[]] | null = null;
  let restirRead: WebGLTexture[] | null = null;
  let restirWrite: WebGLTexture[] | null = null;
  let restirActive = false;
  let restirSig: number | null = null;
  let restirGen = 0;
  const ensureRestirSets = (): void => {
    if (restirSets) return;
    const mkSet = (): WebGLTexture[] => [
      mkTex(resX, resY, gl.RGBA32F, gl.RGBA, gl.FLOAT, null),
      mkTex(resX, resY, gl.RGBA32F, gl.RGBA, gl.FLOAT, null),
      mkTex(resX, resY, gl.RGBA32F, gl.RGBA, gl.FLOAT, null),
    ];
    restirSets = [mkSet(), mkSet()];
    restirRead = restirSets[0];
    restirWrite = restirSets[1];
  };
  const clearRestirSets = (): void => {
    if (!restirSets) return;
    for (const set of restirSets) {
      for (const tex of set) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, denFbo);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0,
        );
        gl.clearBufferfv(gl.COLOR, 0, new Float32Array([0, 0, 0, 0]));
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    restirRead = restirSets[0];
    restirWrite = restirSets[1];
  };
  const bumpRestirGen = (): void => {
    restirGen = (restirGen + 1) >>> 0;
    clearRestirSets();
  };

  const patchPhotonTotal = (): void => {
    gl.bindBuffer(gl.UNIFORM_BUFFER, uniformBuf);
    gl.bufferSubData(
      gl.UNIFORM_BUFFER, PBR_RENDER_PHOTON_TOTAL_OFFSET, new Float32Array([photonTotal]),
    );
    gl.bindBuffer(gl.UNIFORM_BUFFER, null);
  };

  const bindDataTextures = (): void => {
    const units: Array<[number, WebGLTexture]> = [
      [0, partsTex], [1, cellsTex], [2, entriesTex],
      [3, targetsTex], [4, causticTex], [5, cryptoRead],
      [8, restirRead ? restirRead[0] : restirDummyTex],
      [9, restirRead ? restirRead[1] : restirDummyTex],
      [10, restirRead ? restirRead[2] : restirDummyTex],
    ];
    for (const [unit, tex] of units) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    }
    if (fogTexGl) {
      gl.activeTexture(gl.TEXTURE0 + 6);
      gl.bindTexture(gl.TEXTURE_3D, fogTexGl);
    }
    if (lightsTexGl) {
      gl.activeTexture(gl.TEXTURE0 + 7);
      gl.bindTexture(gl.TEXTURE_2D, lightsTexGl);
    }
    gl.activeTexture(gl.TEXTURE0);
  };

  const dispatchPhotons = (count: number): void => {
    photonTotal += count;
    patchPhotonTotal();
    gl.bindFramebuffer(gl.FRAMEBUFFER, causticFbo);
    gl.viewport(0, 0, 256, 256);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(photonProg);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, uniformBuf);
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.bindVertexArray(null);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  const readback = (tex: WebGLTexture): Promise<Float32Array> => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, readFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0,
    );
    let out: Float32Array;
    if (ctx.format === 'float32') {
      out = new Float32Array(px * 4);
      gl.readPixels(0, 0, resX, resY, gl.RGBA, gl.FLOAT, out);
    } else {
      const half = new Uint16Array(px * 4);
      gl.readPixels(0, 0, resX, resY, gl.RGBA, gl.HALF_FLOAT, half);
      out = pbrRenderGlDecodeHalfFloat(half);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return Promise.resolve(out);
  };

  const clearTarget = (fbo: WebGLFramebuffer, drawBuffer: number): void => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.clearBufferfv(gl.COLOR, drawBuffer, new Float32Array([0, 0, 0, 0]));
  };

  const renderer: PbrRenderer = {
    // Next-plan (1): the fast paths are WebGPU-only; the GL
    // fallback renderer always reports them off.
    fastPathModes() {
      return PBR_FAST_PATH_OFF;
    },
    // (24): the BVH geometry path is WebGPU-PT only; the GL
    // fallback renderer accepts and ignores installs.
    setBvhData(_data) {},
    setStrandCurveData(_data) {},
    // Phase B unit B: the GL fallback carries no image
    // texture in this stage (recorded limitation, mirroring
    // unit A's sampler treatment); the stubs satisfy the
    // shared renderer interface.
    setAlbedoImage(_width, _height, _data) {},
    clearAlbedoImage() {},
    setEnvironmentImage(_width, _height, _data) {},
    clearEnvironmentImage() {},
    setScene(scene, params, sampleStart) {
      const uniformData = buildPbrRenderUniformData(scene, params, sampleStart, resX, resY);
      // Unit F: a scene-signature change advances the record
      // generation (the sets are cleared, so no record of
      // the previous scene can be read); the generation word
      // is written into the block for layout parity with the
      // WebGPU renderer before the upload.
      const sig = pbrRestirSceneSignature(uniformData);
      if (restirSig === null) restirSig = sig;
      else if (sig !== restirSig) { restirSig = sig; bumpRestirGen(); }
      new Uint32Array(uniformData)[PBR_RENDER_RESTIR_GEN_OFFSET / 4] = restirGen >>> 0;
      gl.bindBuffer(gl.UNIFORM_BUFFER, uniformBuf);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, uniformData);
      gl.bindBuffer(gl.UNIFORM_BUFFER, null);
      sampleCursor = sampleStart;
      currentScene = scene;
      currentParams = params;
      patchPhotonTotal();
      const extS = scene.extensions ?? PBR_RENDER_EXTENSIONS_OFF;
      restirActive = extS.restir && (extS.restirTemporal || extS.restirSpatial) && ctx.format === 'float32';
      if (restirActive) ensureRestirSets();
      if (scene.particles && scene.particles !== uploadedGrid) {
        const g = scene.particles;
        const w = PBR_RENDER_GL_DATA_TEX_WIDTH;
        // texImage2D needs data for the whole (padded) image:
        // the element count rounds up to full texture rows.
        const pad = (
          data: Float32Array | Uint32Array, elemsPerTexel: number,
        ): Float32Array | Uint32Array => {
          const n = Math.ceil(data.length / elemsPerTexel);
          const total = Math.max(1, Math.ceil(n / w)) * w * elemsPerTexel;
          if (data.length === total) return data;
          const out = data instanceof Float32Array
            ? new Float32Array(total) : new Uint32Array(total);
          out.set(data);
          return out;
        };
        gl.deleteTexture(partsTex);
        gl.deleteTexture(cellsTex);
        gl.deleteTexture(entriesTex);
        partsTex = mkTex(
          w, Math.max(1, Math.ceil(g.particleData.length / 4 / w)),
          gl.RGBA32F, gl.RGBA, gl.FLOAT, pad(g.particleData, 4),
        );
        cellsTex = mkTex(
          w, Math.max(1, Math.ceil(g.cells.length / 2 / w)),
          gl.RG32UI, gl.RG_INTEGER, gl.UNSIGNED_INT, pad(g.cells, 2),
        );
        entriesTex = mkTex(
          w, Math.max(1, Math.ceil(g.entries.length / w)),
          gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, pad(g.entries, 1),
        );
        uploadedGrid = g;
        bumpRestirGen();
        // Phase B unit G: (re)build the fog density field
        // for the new grid when the extension stands; drop
        // back to the stand-in when it does not.
        if (scene.extensions?.fogGrid === true) {
          installFogFieldGl(g);
        } else if (fogFieldInstalledGl) {
          installFogStandInGl();
        }
      }
      // Phase B unit G: the extension toggled on without a
      // grid change still needs its field installed.
      if (scene.extensions?.fogGrid === true && !fogFieldInstalledGl && scene.particles) {
        installFogFieldGl(scene.particles);
      }
      // Phase B unit E: refresh the lights data texture
      // whenever the many-lights extension stands.
      if (scene.extensions?.manyLights === true) {
        installLightsTextureGl(scene);
      }
    },
    accumulate(samples) {
      // PBR-5: through the format cap — once the float16 cap
      // is reached no further batches (and no photon pre-pass)
      // run, and totalSamples() keeps reporting the true count.
      // Declared side effect of this shape: a cap-reached call
      // also skips the sqValid set below; no consumer waits on
      // sqValid (its only reader is runDenoise's parameter),
      // and the flag already stands from earlier calls in any
      // sequence that can reach the cap (clearAccumulation
      // resets the total and the flag together).
      // Caveat on the previous sentence (an estimate from the
      // host sequences identified for this unit, not a proven
      // invariant): "the flag already stands" assumes adaptive
      // was enabled in the calls that reached the cap. A caller
      // that enables adaptive only after the cap is reached,
      // without clearing accumulation first, would leave
      // sqValid unset; the only consequence is that the
      // denoiser does not use the variance estimate — nothing
      // waits on the flag, so no path stalls.
      const batches = pbrRenderGlAccumulateBatches(ctx.format, total, samples);
      if (batches === 0) return;
      // B9 photon pre-pass, the WebGPU renderer's condition
      // and batch size unchanged.
      const ext = currentScene?.extensions ?? PBR_RENDER_EXTENSIONS_OFF;
      if (currentScene && ext.causticMode === 'physical' && currentScene.mesh
        && currentScene.transmission > 0.01) {
        dispatchPhotons(65536);
      }
      if (ext.adaptive) sqValid = true;
      for (let i = 0; i < batches; i++) {
        // Advance the seed base (byte offset 160 =
        // sampleStart) so batches never repeat the same 4
        // samples — the WebGPU renderer's discipline.
        gl.bindBuffer(gl.UNIFORM_BUFFER, uniformBuf);
        gl.bufferSubData(
          gl.UNIFORM_BUFFER, PBR_RENDER_GL_SAMPLE_START_OFFSET,
          new Uint32Array([sampleCursor >>> 0]),
        );
        gl.bindBuffer(gl.UNIFORM_BUFFER, null);
        sampleCursor += 4;
        gl.bindFramebuffer(gl.FRAMEBUFFER, mrtFbo);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT4, gl.TEXTURE_2D, cryptoWrite, 0,
        );
        // Unit F: while reuse stands, the record write set
        // is attached at 5 / 6 / 7 and routed; the record
        // outputs replace (never accumulate).
        if (restirActive && restirWrite) {
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT5, gl.TEXTURE_2D, restirWrite[0], 0,
          );
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT6, gl.TEXTURE_2D, restirWrite[1], 0,
          );
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT7, gl.TEXTURE_2D, restirWrite[2], 0,
          );
          gl.drawBuffers([
            gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2,
            gl.COLOR_ATTACHMENT3, gl.COLOR_ATTACHMENT4, gl.COLOR_ATTACHMENT5,
            gl.COLOR_ATTACHMENT6, gl.COLOR_ATTACHMENT7,
          ]);
        } else {
          gl.drawBuffers([
            gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2,
            gl.COLOR_ATTACHMENT3, gl.COLOR_ATTACHMENT4,
          ]);
        }
        gl.viewport(0, 0, resX, resY);
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        for (let buf = 0; buf < 4; buf++) blendFunci(buf, gl.ONE, gl.ONE);
        // The crypto output replaces: its value already
        // carries the stored pair folded in (read from the
        // ping-pong source), it must not add onto stale data.
        blendFunci(4, gl.ONE, gl.ZERO);
        blendFunci(5, gl.ONE, gl.ZERO);
        blendFunci(6, gl.ONE, gl.ZERO);
        blendFunci(7, gl.ONE, gl.ZERO);
        gl.useProgram(traceProg);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, uniformBuf);
        bindDataTextures();
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
        gl.useProgram(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        const swap = cryptoRead;
        cryptoRead = cryptoWrite;
        cryptoWrite = swap;
        // Unit F: the batch just wrote its records into the
        // write set; it becomes the next batch's read set.
        if (restirSets && restirRead && restirWrite) {
          const swapR = restirRead;
          restirRead = restirWrite;
          restirWrite = swapR;
        }
        total += 4;
      }
    },
    totalSamples: () => total,
    readLinear: () => readback(accumTex),
    readAovLinear: () => readback(aovTex),
    async readCenterMean(half) {
      const lin = await readback(accumTex);
      let sr = 0, sg = 0, sb = 0, n = 0;
      const cx = Math.floor(resX / 2), cy = Math.floor(resY / 2);
      for (let y = cy - half; y < cy + half; y++) for (let x = cx - half; x < cx + half; x++) {
        if (x < 0 || y < 0 || x >= resX || y >= resY) continue;
        const i = (y * resX + x) * 4;
        const cnt = Math.max(lin[i + 3], 1);
        sr += lin[i] / cnt; sg += lin[i + 1] / cnt; sb += lin[i + 2] / cnt; n++;
      }
      return [sr / Math.max(n, 1), sg / Math.max(n, 1), sb / Math.max(n, 1)];
    },
    clearAccumulation() {
      for (let buf = 0; buf < 5; buf++) clearTarget(mrtFbo, buf);
      // The MRT's fifth attachment currently points at
      // cryptoWrite; the other ping-pong texture clears
      // through the denoise FBO as a scratch attachment.
      gl.bindFramebuffer(gl.FRAMEBUFFER, denFbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, cryptoRead, 0,
      );
      gl.clearBufferfv(gl.COLOR, 0, new Float32Array([0, 0, 0, 0]));
      clearTarget(causticFbo, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      cryptoRead = cryptoTexA;
      cryptoWrite = cryptoTexB;
      // Unit F: clearing the accumulation discards the
      // record history with it (design 3.6).
      bumpRestirGen();
      total = 0;
      photonTotal = 0;
      sqValid = false;
      denoiseOut = null;
      patchPhotonTotal();
    },
    async renderAdaptive(maxRounds = 12) {
      if (!currentScene || !currentParams) return;
      const ext = currentScene.extensions ?? PBR_RENDER_EXTENSIONS_OFF;
      const max = Math.min(currentParams.samples, pbrRenderGlSampleCap(ctx.format));
      if (total === 0) renderer.accumulate(16);
      for (let round = 0; round < maxRounds; round++) {
        if (total >= max) break;
        const sum = await readback(accumTex);
        const sq = await readback(sqTex);
        const targets = computePbrAdaptiveTargets(sum, sq, total, { tau: ext.adaptiveTau, max });
        let maxTarget = 0;
        for (let i = 0; i < targets.length; i++) if (targets[i] > maxTarget) maxTarget = targets[i];
        const tw = PBR_RENDER_GL_DATA_TEX_WIDTH;
        const th = Math.max(1, Math.ceil(px / tw));
        const padded = new Uint32Array(tw * th);
        padded.set(targets);
        gl.bindTexture(gl.TEXTURE_2D, targetsTex);
        gl.texImage2D(
          gl.TEXTURE_2D, 0, gl.R32UI, tw, th, 0,
          gl.RED_INTEGER, gl.UNSIGNED_INT, padded,
        );
        gl.bindTexture(gl.TEXTURE_2D, null);
        if (maxTarget <= total) break;
        renderer.accumulate(Math.min(maxTarget - total, 64));
      }
    },
    runDenoiseOidn(_weights: ArrayBuffer) { return false; },
    runDenoise(iterations = 4) {
      const iters = Math.max(1, Math.round(iterations));
      for (let i = 0; i < iters; i++) {
        const src = i === 0 ? accumTex : (i % 2 === 1 ? denTexA : denTexB);
        const dst = i % 2 === 0 ? denTexA : denTexB;
        gl.bindFramebuffer(gl.FRAMEBUFFER, denFbo);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0,
        );
        gl.viewport(0, 0, resX, resY);
        gl.disable(gl.BLEND);
        gl.useProgram(denoiseProg);
        if (denParamsLoc) {
          gl.uniform4f(denParamsLoc, resX, resY, 1 << i, sqValid && i === 0 ? 1 : 0);
        }
        const units: Array<[number, WebGLTexture]> = [[0, src], [1, guideTex], [2, sqTex]];
        for (const [unit, tex] of units) {
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, tex);
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
        gl.useProgram(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        denoiseOut = dst;
      }
    },
    readSquares: () => readback(sqTex),
    readCrypto: () => readback(cryptoRead),
    readDenoised: () => readback(denoiseOut ?? accumTex),
    totalPhotons: () => photonTotal,
    dispose() {
      for (const tex of [
        accumTex, aovTex, guideTex, sqTex, cryptoTexA, cryptoTexB,
        denTexA, denTexB, causticTex, targetsTex, partsTex, cellsTex, entriesTex,
        restirDummyTex,
        ...(restirSets ? [...restirSets[0], ...restirSets[1]] : []),
      ]) gl.deleteTexture(tex);
      if (fogTexGl) { gl.deleteTexture(fogTexGl); fogTexGl = null; }
      if (lightsTexGl) { gl.deleteTexture(lightsTexGl); lightsTexGl = null; }
      for (const fbo of [mrtFbo, causticFbo, denFbo, readFbo]) gl.deleteFramebuffer(fbo);
      for (const prog of [traceProg, photonProg, denoiseProg]) gl.deleteProgram(prog);
      gl.deleteBuffer(uniformBuf);
      gl.deleteVertexArray(vao);
    },
  };
  return renderer;
}

/** The reserve-path selection, in one place: WebGPU first
 * (the product's main path — its behaviour is untouched),
 * then the WebGL2 reserve path of this module, then null,
 * which leaves the caller on the existing raster export
 * fallback exactly as before PBR-4. */
export async function createPbrExportRenderer(
  resX: number,
  resY: number,
  canvas?: HTMLCanvasElement | null,
): Promise<{ renderer: PbrRenderer; backend: 'webgpu' | 'webgl2' } | null> {
  const device = await requestPbrRenderDevice();
  if (device) return { renderer: createPbrRenderer(device, resX, resY), backend: 'webgpu' };
  const ctx = requestPbrRenderGlContext(canvas);
  if (ctx) return { renderer: createPbrRendererGl(ctx, resX, resY), backend: 'webgl2' };
  return null;
}
