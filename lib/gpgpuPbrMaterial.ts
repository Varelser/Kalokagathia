// PBR material model (PBR-1): the Principled BSDF core of the
// isolated PBR prototype (~/workspace/kalokagathia-pbr-prototype/,
// index.html GLSL + webgpu.html WGSL, DESIGN_SHEET.md), ported
// into the product's TS / GLSL / WGSL structure. Manifest:
// kalokagathia-pro/infra-separation/manifests/2026-12-02-PBR-1.md.
//
// Model (identical in the TS twin, the GLSL chunk and the WGSL
// chunk below):
//   F0 = mix(vec3(0.08 * specularLevel), baseColor, metallic)
//        — specularLevel 0.5 reproduces the prototype's 0.04.
//   direct = (kd * baseColor / PI + D*G*F / (4 * ndv * ndl))
//            * ndl * atten,  kd = (1 - F) * (1 - metallic)
//   D = GGX (a = rough^2), G = Smith-Schlick with k = a^2 / 2
//        (the prototype's "quality" branch, used for both lobes),
//   F = Schlick. Clearcoat adds a second GGX lobe (F0 = 0.04,
//        G with roughness 0.25) scaled by clearcoat, its lobe
//        roughness taken directly from clearcoatRoughness.
//   SSS = baseColor * pow(clamp((ndl + 0.6) / 1.6, 0, 1), 3)
//         * atten * subsurface * 0.55 (wrap lighting).
//   env = (envMap(R, rough) * envBRDF(F0) + envMap(N, 1) *
//          baseColor * (1 - metallic) * 0.6) * envIntensity,
//        envBRDF = the prototype's Lazarov rational fit,
//        envMap = the prototype's procedural environment
//        (gradient + sun + strip lights + cloud noise), sharp /
//        blur pair mixed by clamp(rough * 1.15, 0, 1).
//
// Product adaptations (recorded in PBR_1_INTEGRATION_RECORD.md):
//   - Attenuation uses the product 3D light's radius falloff
//     (lib/gpgpuLight.ts kaloLightFalloff) instead of the
//     prototype's intensity * 60 / dist^2, which was scaled to
//     the demo scene only. The light position / intensity /
//     radius come from the existing gpgpuLight* keys; while
//     gpgpuLightEnabled is false the direct term is zero and
//     only the environment term remains.
//   - The environment sun direction is the light position
//     direction (the prototype drives uSunDir from its light
//     position the same way), guarded to +Y at the origin.
//   - Transmission / IOR are NOT part of PBR-1 (no keys); they
//     live on the path-tracing side (PBR-2).
//   - The prototype's demo tone mapping is not ported; the
//     product post pipeline owns tone mapping.
//
// Acceptance rule: gpgpuPbrEnabled defaults OFF and the shader
// variants stand only while a target predicate below is true,
// so with the feature off every shader string is byte-identical
// to the stock build (phase18 pins the stock strings).

export type PbrTarget = 'points' | 'geometry' | 'both';

export const PBR_TARGET_VALUES: readonly PbrTarget[] = ['points', 'geometry', 'both'];

/** The prototype's base colour [0.62, 0.62, 0.64] as an sRGB hex string. */
export const PBR_DEFAULT_BASE_COLOR_HEX = '#9e9ea3';

export interface PbrMaterialParams {
  /** Linear-space base colour (albedo). */
  baseColor: [number, number, number];
  metallic: number;
  roughness: number;
  specularLevel: number;
  clearcoat: number;
  clearcoatRoughness: number;
  subsurface: number;
  envIntensity: number;
}

export interface PbrLightParams {
  pos: [number, number, number];
  intensity: number;
  radius: number;
}

export interface PbrConfigLike {
  gpgpuPbrEnabled?: boolean;
  gpgpuPbrTarget?: string;
  gpgpuPbrBaseColor?: string;
  gpgpuPbrMetallic?: number;
  gpgpuPbrRoughness?: number;
  gpgpuPbrSpecularLevel?: number;
  gpgpuPbrClearcoat?: number;
  gpgpuPbrClearcoatRoughness?: number;
  gpgpuPbrSubsurface?: number;
  gpgpuPbrEnvIntensity?: number;
}

const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

/** sRGB hex (#rrggbb) → linear-space RGB (sRGB EOTF), three-free. */
export function hexToLinearRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-fA-F]{6})$/.exec((hex ?? '').trim());
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  const srgb: [number, number, number] = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  return [
    srgb[0] <= 0.04045 ? srgb[0] / 12.92 : Math.pow((srgb[0] + 0.055) / 1.055, 2.4),
    srgb[1] <= 0.04045 ? srgb[1] / 12.92 : Math.pow((srgb[1] + 0.055) / 1.055, 2.4),
    srgb[2] <= 0.04045 ? srgb[2] / 12.92 : Math.pow((srgb[2] + 0.055) / 1.055, 2.4),
  ];
}

export const PBR_MATERIAL_DEFAULTS: PbrMaterialParams = {
  baseColor: hexToLinearRgb(PBR_DEFAULT_BASE_COLOR_HEX),
  metallic: 0,
  roughness: 0.35,
  specularLevel: 0.5,
  clearcoat: 0.25,
  clearcoatRoughness: 0.25,
  subsurface: 0.15,
  envIntensity: 0.9,
};

/** Resolve the material parameters from a config (clamped to the key ranges). */
export function resolvePbrMaterial(config: PbrConfigLike): PbrMaterialParams {
  return {
    baseColor: hexToLinearRgb(config.gpgpuPbrBaseColor ?? PBR_DEFAULT_BASE_COLOR_HEX),
    metallic: clamp(config.gpgpuPbrMetallic ?? 0, 0, 1),
    roughness: clamp(config.gpgpuPbrRoughness ?? 0.35, 0.03, 1),
    specularLevel: clamp(config.gpgpuPbrSpecularLevel ?? 0.5, 0, 1),
    clearcoat: clamp(config.gpgpuPbrClearcoat ?? 0.25, 0, 1),
    clearcoatRoughness: clamp(config.gpgpuPbrClearcoatRoughness ?? 0.25, 0, 1),
    subsurface: clamp(config.gpgpuPbrSubsurface ?? 0.15, 0, 1),
    envIntensity: clamp(config.gpgpuPbrEnvIntensity ?? 0.9, 0, 2),
  };
}

export function normalizePbrTarget(value: unknown): PbrTarget {
  return value === 'geometry' || value === 'both' ? value : 'points';
}

/** Points-draw variant predicate: enabled AND the target covers points. */
export function pbrPointsActive(config: PbrConfigLike): boolean {
  if (config.gpgpuPbrEnabled !== true) return false;
  const t = normalizePbrTarget(config.gpgpuPbrTarget);
  return t === 'points' || t === 'both';
}

/** Geometry-draw variant predicate: enabled AND the target covers geometry. */
export function pbrGeometryActive(config: PbrConfigLike): boolean {
  if (config.gpgpuPbrEnabled !== true) return false;
  const t = normalizePbrTarget(config.gpgpuPbrTarget);
  return t === 'geometry' || t === 'both';
}

// ── TS twin of the shader model ─────────────────────────────

type V3 = [number, number, number];
const vAdd = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vScale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const vMul = (a: V3, b: V3): V3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const vDot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vLen = (a: V3): number => Math.sqrt(vDot(a, a));
const vNorm = (a: V3): V3 => { const l = vLen(a); return l > 1e-6 ? vScale(a, 1 / l) : [0, 1, 0]; };
const mix3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const fract = (x: number): number => x - Math.floor(x);

export function pbrDGGX(ndh: number, rough: number): number {
  const a = rough * rough;
  const a2 = a * a;
  const d = ndh * ndh * (a2 - 1) + 1;
  return a2 / (Math.PI * d * d);
}

export function pbrGSchlick(x: number, rough: number): number {
  const a = rough * rough;
  const k = (a * a) / 2;
  return x / (x * (1 - k) + k);
}

export function pbrFSchlick(cos: number, f0: V3): V3 {
  const m = 1 - cos;
  const m2 = m * m;
  const m5 = m2 * m2 * m;
  return [f0[0] + (1 - f0[0]) * m5, f0[1] + (1 - f0[1]) * m5, f0[2] + (1 - f0[2]) * m5];
}

/** Lazarov environment BRDF fit: returns [scale, bias]. */
export function pbrEnvBRDF(ndv: number, rough: number): [number, number] {
  const c0: [number, number, number, number] = [-1, -0.0275, -0.572, 0.022];
  const c1: [number, number, number, number] = [1, 0.0425, 1.04, -0.04];
  const r: [number, number, number, number] = [
    rough * c0[0] + c1[0], rough * c0[1] + c1[1], rough * c0[2] + c1[2], rough * c0[3] + c1[3],
  ];
  const a004 = Math.min(r[0] * r[0], Math.pow(2, -9.28 * ndv)) * r[0] + r[1];
  return [-1.04 * a004 + r[2], 1.04 * a004 + r[3]];
}

function pbrEnvHash(px: number, py: number): number {
  return fract(Math.sin(px * 127.1 + py * 311.7) * 43758.5453);
}

function pbrEnvNoise(px: number, py: number): number {
  const ix = Math.floor(px); const iy = Math.floor(py);
  const fx = px - ix; const fy = py - iy;
  const gx = fx * fx * (3 - 2 * fx); const gy = fy * fy * (3 - 2 * fy);
  const a = pbrEnvHash(ix, iy); const b = pbrEnvHash(ix + 1, iy);
  const c = pbrEnvHash(ix, iy + 1); const d = pbrEnvHash(ix + 1, iy + 1);
  return (a + (b - a) * gx) + ((c + (d - c) * gx) - (a + (b - a) * gx)) * gy;
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

export function pbrEnvSharp(d: V3, sunDir: V3): V3 {
  const up = clamp(d[1] * 0.5 + 0.5, 0, 1);
  let base = mix3([0.02, 0.02, 0.022], [0.5, 0.53, 0.6], Math.pow(up, 1.8));
  const sd = Math.max(vDot(d, sunDir), 0);
  const sun = vScale([1, 0.95, 0.88], Math.pow(sd, 900) * 22 + Math.pow(sd, 90) * 1.6 + Math.pow(sd, 7) * 0.28);
  const strip1 = Math.pow(Math.max(vDot(d, vNorm([-0.45, 0.75, 0.35])), 0), 24) * 2.4;
  const strip2 = Math.pow(Math.max(vDot(d, vNorm([0.8, 0.15, -0.4])), 0), 90) * 3.6;
  const az = Math.atan2(d[2], d[0]);
  const cl = pbrEnvNoise(az * 2.2 + 3, d[1] * 7) * pbrEnvNoise(az * 5 - 1, d[1] * 13 + 2);
  const cloudBand = smoothstep(0.05, 0.35, d[1]) * (1 - smoothstep(0.45, 0.8, d[1]));
  base = vAdd(base, vScale([0.16, 0.16, 0.17], cl * cloudBand));
  base = vAdd(base, vScale([0.05, 0.05, 0.05], -smoothstep(0.55, 0.85, cl) * cloudBand));
  const horizon = vScale([1, 0.84, 0.6], Math.pow(1 - Math.abs(d[1]), 6) * 0.1);
  return vAdd(vAdd(vAdd(base, sun), [strip1 + strip2, strip1 + strip2, strip1 + strip2]), horizon);
}

export function pbrEnvBlur(d: V3, sunDir: V3): V3 {
  const up = clamp(d[1] * 0.5 + 0.5, 0, 1);
  const base = mix3([0.03, 0.03, 0.035], [0.42, 0.43, 0.47], Math.pow(up, 1.3));
  const soft = Math.pow(Math.max(vDot(d, vNorm([-0.3, 0.7, 0.3])), 0), 3) * 0.7;
  const sd = Math.max(vDot(d, sunDir), 0);
  const glow = vScale([1, 0.9, 0.74], Math.pow(sd, 3) * 0.2);
  const horizon = vScale([1, 0.82, 0.56], Math.pow(1 - Math.abs(d[1]), 5) * 0.07);
  return vAdd(vAdd(base, [soft, soft, soft]), vAdd(glow, horizon));
}

export function pbrEnvMap(d: V3, rough: number, sunDir: V3): V3 {
  return mix3(pbrEnvSharp(d, sunDir), pbrEnvBlur(d, sunDir), clamp(rough * 1.15, 0, 1));
}

/** The product light's radius falloff (same law as lib/gpgpuLight.ts:
 * 0 at / beyond the radius and for radius <= 0, (1 - (d/R)^2)^2
 * inside — FIX-S3-ATTEN; the three implementations in this file
 * (TS, GLSL, WGSL) all carry this law). */
export function pbrLightFalloff(dist: number, radius: number): number {
  if (!(radius > 0) || dist >= radius) return 0;
  const q = (dist / radius) * (dist / radius);
  const x = 1 - q;
  return x * x;
}

/** Full BSDF evaluation, mirroring kaloPbrShade in the GLSL chunk. */
export function shadePbrMaterial(
  params: PbrMaterialParams,
  normal: V3,
  worldPos: V3,
  cameraPos: V3,
  light: PbrLightParams,
): V3 {
  const N = vNorm(normal);
  const V = vNorm([cameraPos[0] - worldPos[0], cameraPos[1] - worldPos[1], cameraPos[2] - worldPos[2]]);
  const toLight: V3 = [light.pos[0] - worldPos[0], light.pos[1] - worldPos[1], light.pos[2] - worldPos[2]];
  const dist = vLen(toLight);
  const L = dist > 0.0001 ? vScale(toLight, 1 / dist) : ([0, 1, 0] as V3);
  const atten = light.intensity * pbrLightFalloff(dist, light.radius);
  const rough = clamp(params.roughness, 0.03, 1);
  const f0 = mix3(vScale([1, 1, 1], 0.08 * params.specularLevel), params.baseColor, params.metallic);
  let col: V3 = [0, 0, 0];
  const ndl = vDot(N, L);
  if (ndl > 0 && atten > 0) {
    const H = vNorm(vAdd(L, V));
    const ndv = Math.max(vDot(N, V), 0.0001);
    const ndh = Math.max(vDot(N, H), 0);
    const vdh = Math.max(vDot(V, H), 0);
    const D = pbrDGGX(ndh, rough);
    const G = pbrGSchlick(ndv, rough) * pbrGSchlick(ndl, rough);
    const F = pbrFSchlick(vdh, f0);
    const spec = vScale(F, (D * G) / Math.max(4 * ndv * ndl, 0.001));
    const kd = vScale(vAdd([1, 1, 1], vScale(F, -1)), 1 - params.metallic);
    col = vAdd(col, vScale(vAdd(vScale(vMul(kd, params.baseColor), 1 / Math.PI), spec), ndl * atten));
    if (params.clearcoat > 0.001) {
      const ccRough = clamp(params.clearcoatRoughness, 0.03, 1);
      const Dc = pbrDGGX(ndh, ccRough);
      const Fc = pbrFSchlick(vdh, [0.04, 0.04, 0.04]);
      const Gc = pbrGSchlick(ndv, 0.25) * pbrGSchlick(ndl, 0.25);
      const specC = vScale(Fc, (Dc * Gc) / Math.max(4 * ndv * ndl, 0.001));
      col = vAdd(col, vScale(specC, ndl * atten * params.clearcoat));
    }
    if (params.subsurface > 0.001) {
      const wrap = Math.pow(clamp((ndl + 0.6) / 1.6, 0, 1), 3);
      col = vAdd(col, vScale(params.baseColor, wrap * atten * params.subsurface * 0.55));
    }
  }
  const sunDir = vLen(light.pos) > 0.001 ? vNorm(light.pos) : ([0, 1, 0] as V3);
  const ndvA = Math.max(vDot(N, V), 0);
  const eab = pbrEnvBRDF(ndvA, rough);
  const R: V3 = [
    2 * vDot(N, V) * N[0] - V[0],
    2 * vDot(N, V) * N[1] - V[1],
    2 * vDot(N, V) * N[2] - V[2],
  ];
  const envSpec = vScale(pbrEnvMap(R, rough, sunDir), 1);
  const envSpecScaled: V3 = [
    envSpec[0] * (f0[0] * eab[0] + eab[1]),
    envSpec[1] * (f0[1] * eab[0] + eab[1]),
    envSpec[2] * (f0[2] * eab[0] + eab[1]),
  ];
  const envDiff = vScale(pbrEnvMap(N, 1, sunDir), 1);
  const envDiffScaled = vScale(vMul(envDiff, params.baseColor), (1 - params.metallic) * 0.6);
  col = vAdd(col, vScale(vAdd(envSpecScaled, envDiffScaled), params.envIntensity));
  return col;
}

// ── GLSL chunk (points + geometry fragment variants) ────────
//
// Spliced into a fragment shader only while the matching PBR
// variant stands; the stock strings never contain it. The
// uniforms exist on the draw / geometry materials from creation
// (inert defaults) and are filled per frame by
// syncVisualUniforms from resolvePbrMaterial + the gpgpuLight*
// keys (intensity 0 while gpgpuLightEnabled is false).

export const PBR_MATERIAL_GLSL = /* glsl */ `
// PBR material (PBR-1): Principled BSDF core — see
// lib/gpgpuPbrMaterial.ts for the model and the TS twin.
uniform vec3 uPbrBaseColor;
uniform float uPbrMetallic;
uniform float uPbrRoughness;
uniform float uPbrSpecularLevel;
uniform float uPbrClearcoat;
uniform float uPbrClearcoatRoughness;
uniform float uPbrSubsurface;
uniform float uPbrEnvIntensity;
uniform vec3 uPbrLightPos;
uniform float uPbrLightIntensity;
uniform float uPbrLightRadius;

const float KALO_PBR_PI = 3.14159265;

float kaloPbrEnvHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float kaloPbrEnvNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 g = f * f * (3.0 - 2.0 * f);
  return mix(mix(kaloPbrEnvHash(i), kaloPbrEnvHash(i + vec2(1.0, 0.0)), g.x),
             mix(kaloPbrEnvHash(i + vec2(0.0, 1.0)), kaloPbrEnvHash(i + vec2(1.0, 1.0)), g.x), g.y);
}
vec3 kaloPbrSunDir() {
  float l = length(uPbrLightPos);
  return l > 0.001 ? uPbrLightPos / l : vec3(0.0, 1.0, 0.0);
}
vec3 kaloPbrEnvSharp(vec3 d) {
  float up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 base = mix(vec3(0.02, 0.02, 0.022), vec3(0.50, 0.53, 0.60), pow(up, 1.8));
  float sd = max(dot(d, kaloPbrSunDir()), 0.0);
  vec3 sun = vec3(1.0, 0.95, 0.88) * (pow(sd, 900.0) * 22.0 + pow(sd, 90.0) * 1.6 + pow(sd, 7.0) * 0.28);
  float strip1 = pow(max(dot(d, normalize(vec3(-0.45, 0.75, 0.35))), 0.0), 24.0) * 2.4;
  float strip2 = pow(max(dot(d, normalize(vec3(0.8, 0.15, -0.4))), 0.0), 90.0) * 3.6;
  float az = atan(d.z, d.x);
  float cl = kaloPbrEnvNoise(vec2(az * 2.2 + 3.0, d.y * 7.0)) * kaloPbrEnvNoise(vec2(az * 5.0 - 1.0, d.y * 13.0 + 2.0));
  float cloudBand = smoothstep(0.05, 0.35, d.y) * (1.0 - smoothstep(0.45, 0.8, d.y));
  base += vec3(0.16, 0.16, 0.17) * cl * cloudBand;
  base -= vec3(0.05, 0.05, 0.05) * smoothstep(0.55, 0.85, cl) * cloudBand;
  vec3 horizon = vec3(1.0, 0.84, 0.60) * pow(1.0 - abs(d.y), 6.0) * 0.10;
  return base + sun + vec3(strip1 + strip2) + horizon;
}
vec3 kaloPbrEnvBlur(vec3 d) {
  float up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 base = mix(vec3(0.03, 0.03, 0.035), vec3(0.42, 0.43, 0.47), pow(up, 1.3));
  float soft = pow(max(dot(d, normalize(vec3(-0.3, 0.7, 0.3))), 0.0), 3.0) * 0.7;
  float sd = max(dot(d, kaloPbrSunDir()), 0.0);
  vec3 glow = vec3(1.0, 0.90, 0.74) * pow(sd, 3.0) * 0.20;
  vec3 horizon = vec3(1.0, 0.82, 0.56) * pow(1.0 - abs(d.y), 5.0) * 0.07;
  return base + vec3(soft) + glow + horizon;
}
vec3 kaloPbrEnvMap(vec3 d, float rough) {
  return mix(kaloPbrEnvSharp(d), kaloPbrEnvBlur(d), clamp(rough * 1.15, 0.0, 1.0));
}
float kaloPbrDGGX(float ndh, float rough) {
  float a = rough * rough; float a2 = a * a; float dd = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / (KALO_PBR_PI * dd * dd);
}
float kaloPbrGSchlick(float x, float rough) {
  float a = rough * rough; float k = a * a / 2.0;
  return x / (x * (1.0 - k) + k);
}
vec3 kaloPbrFSchlick(float c, vec3 f0) {
  float m = 1.0 - c; float m2 = m * m;
  return f0 + (1.0 - f0) * (m2 * m2 * m);
}
vec2 kaloPbrEnvBRDF(float ndv, float rough) {
  vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = rough * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * ndv)) * r.x + r.y;
  return vec2(-1.04, 1.04) * a004 + r.zw;
}
float kaloPbrLightFalloff(float dist, float radius) {
  if (radius <= 0.0 || dist >= radius) return 0.0;
  float q = (dist / radius) * (dist / radius);
  float x = 1.0 - q;
  return x * x;
}
vec3 kaloPbrShade(vec3 N, vec3 worldPos) {
  vec3 V = normalize(cameraPosition - worldPos);
  vec3 toLight = uPbrLightPos - worldPos;
  float dist = length(toLight);
  vec3 L = dist > 0.0001 ? toLight / dist : vec3(0.0, 1.0, 0.0);
  float atten = uPbrLightIntensity * kaloPbrLightFalloff(dist, uPbrLightRadius);
  float rough = clamp(uPbrRoughness, 0.03, 1.0);
  vec3 f0 = mix(vec3(0.08 * uPbrSpecularLevel), uPbrBaseColor, uPbrMetallic);
  vec3 col = vec3(0.0);
  float ndl = dot(N, L);
  if (ndl > 0.0 && atten > 0.0) {
    vec3 H = normalize(L + V);
    float ndv = max(dot(N, V), 0.0001);
    float ndh = max(dot(N, H), 0.0);
    float vdh = max(dot(V, H), 0.0);
    float D = kaloPbrDGGX(ndh, rough);
    float G = kaloPbrGSchlick(ndv, rough) * kaloPbrGSchlick(ndl, rough);
    vec3 F = kaloPbrFSchlick(vdh, f0);
    vec3 spec = (D * G) * F / max(4.0 * ndv * ndl, 0.001);
    vec3 kd = (vec3(1.0) - F) * (1.0 - uPbrMetallic);
    col += (kd * uPbrBaseColor / KALO_PBR_PI + spec) * ndl * atten;
    if (uPbrClearcoat > 0.001) {
      float ccRough = clamp(uPbrClearcoatRoughness, 0.03, 1.0);
      float Dc = kaloPbrDGGX(ndh, ccRough);
      vec3 Fc = kaloPbrFSchlick(vdh, vec3(0.04));
      float Gc = kaloPbrGSchlick(ndv, 0.25) * kaloPbrGSchlick(ndl, 0.25);
      vec3 specC = (Dc * Gc) * Fc / max(4.0 * ndv * ndl, 0.001);
      col += specC * ndl * atten * uPbrClearcoat;
    }
    if (uPbrSubsurface > 0.001) {
      float wrap = pow(clamp((ndl + 0.6) / 1.6, 0.0, 1.0), 3.0);
      col += uPbrBaseColor * wrap * atten * uPbrSubsurface * 0.55;
    }
  }
  float ndvA = max(dot(N, V), 0.0);
  vec2 eab = kaloPbrEnvBRDF(ndvA, rough);
  vec3 R = reflect(-V, N);
  vec3 envSpec = kaloPbrEnvMap(R, rough) * (f0 * eab.x + eab.y);
  vec3 envDiff = kaloPbrEnvMap(N, 1.0) * uPbrBaseColor * (1.0 - uPbrMetallic);
  col += (envSpec + envDiff * 0.6) * uPbrEnvIntensity;
  return col;
}
`;

/** Points apply chunk: spliced right before the stock output line. */
export const PBR_POINTS_APPLY_GLSL = /* glsl */ `    { // PBR material (PBR-1): the point sprite is shaded as a
    // sphere by the Principled BSDF core; the stock colour is
    // replaced, exactly as the prototype applies the model (the
    // OIT output-line swap still applies after this block).
    vec2 pbrPc = pc * 2.0;
    float pbrR2 = dot(pbrPc, pbrPc);
    vec3 pbrNView = vec3(pbrPc.x, -pbrPc.y, sqrt(max(1.0 - pbrR2, 0.0)));
    mat3 pbrVm = mat3(viewMatrix);
    mat3 pbrWorldFromView = mat3(
      pbrVm[0][0], pbrVm[1][0], pbrVm[2][0],
      pbrVm[0][1], pbrVm[1][1], pbrVm[2][1],
      pbrVm[0][2], pbrVm[1][2], pbrVm[2][2]);
    vec3 pbrN = normalize(pbrWorldFromView * pbrNView);
    col = kaloPbrShade(pbrN, vWorldPos);
    }
`;

/** Geometry apply chunk: spliced right after GEOM_FRAG_MID. */
export const PBR_GEOM_APPLY_GLSL = /* glsl */ `    // PBR material (PBR-1): the interpolated surface normal is
    // shaded by the Principled BSDF core, replacing the stock
    // colour sum; the crack / shadow-map / opacity stages below
    // still apply on top of the result.
    col = kaloPbrShade(normalize(vWorldNormal), vWorldPos);
`;

// ── WGSL chunk (WebGPU route; consumed by PBR-2) ────────────
//
// The same model in WGSL, parameterised by a KaloPbrParams
// struct so the WebGPU passes can embed it without a uniform
// block of their own. PBR-1 lands the chunk and pins it with
// the dedicated test; the WebGPU path-tracing passes consume
// it from PBR-2 on.

export const PBR_MATERIAL_WGSL = /* wgsl */ `
// PBR material (PBR-1): Principled BSDF core — WGSL twin of
// the GLSL chunk in lib/gpgpuPbrMaterial.ts.
struct KaloPbrParams {
  baseColor: vec3f,
  metallic: f32,
  roughness: f32,
  specularLevel: f32,
  clearcoat: f32,
  clearcoatRoughness: f32,
  subsurface: f32,
  envIntensity: f32,
  lightPos: vec3f,
  lightIntensity: f32,
  lightRadius: f32,
}
const KALO_PBR_PI: f32 = 3.14159265;
fn kaloPbrEnvHash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn kaloPbrEnvNoise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let g = f * f * (3.0 - 2.0 * f);
  return mix(mix(kaloPbrEnvHash(i), kaloPbrEnvHash(i + vec2f(1.0, 0.0)), g.x),
             mix(kaloPbrEnvHash(i + vec2f(0.0, 1.0)), kaloPbrEnvHash(i + vec2f(1.0, 1.0)), g.x), g.y);
}
fn kaloPbrSunDir(p: KaloPbrParams) -> vec3f {
  let l = length(p.lightPos);
  if (l > 0.001) { return p.lightPos / l; }
  return vec3f(0.0, 1.0, 0.0);
}
fn kaloPbrEnvSharp(d: vec3f, sunDir: vec3f) -> vec3f {
  let up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  var base = mix(vec3f(0.02, 0.02, 0.022), vec3f(0.50, 0.53, 0.60), pow(up, 1.8));
  let sd = max(dot(d, sunDir), 0.0);
  let sun = vec3f(1.0, 0.95, 0.88) * (pow(sd, 900.0) * 22.0 + pow(sd, 90.0) * 1.6 + pow(sd, 7.0) * 0.28);
  let strip1 = pow(max(dot(d, normalize(vec3f(-0.45, 0.75, 0.35))), 0.0), 24.0) * 2.4;
  let strip2 = pow(max(dot(d, normalize(vec3f(0.8, 0.15, -0.4))), 0.0), 90.0) * 3.6;
  let az = atan2(d.z, d.x);
  let cl = kaloPbrEnvNoise(vec2f(az * 2.2 + 3.0, d.y * 7.0)) * kaloPbrEnvNoise(vec2f(az * 5.0 - 1.0, d.y * 13.0 + 2.0));
  let cloudBand = smoothstep(0.05, 0.35, d.y) * (1.0 - smoothstep(0.45, 0.8, d.y));
  base += vec3f(0.16, 0.16, 0.17) * cl * cloudBand;
  base -= vec3f(0.05, 0.05, 0.05) * smoothstep(0.55, 0.85, cl) * cloudBand;
  let horizon = vec3f(1.0, 0.84, 0.60) * pow(1.0 - abs(d.y), 6.0) * 0.10;
  return base + sun + vec3f(strip1 + strip2) + horizon;
}
fn kaloPbrEnvBlur(d: vec3f, sunDir: vec3f) -> vec3f {
  let up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  let base = mix(vec3f(0.03, 0.03, 0.035), vec3f(0.42, 0.43, 0.47), pow(up, 1.3));
  let soft = pow(max(dot(d, normalize(vec3f(-0.3, 0.7, 0.3))), 0.0), 3.0) * 0.7;
  let sd = max(dot(d, sunDir), 0.0);
  let glow = vec3f(1.0, 0.90, 0.74) * pow(sd, 3.0) * 0.20;
  let horizon = vec3f(1.0, 0.82, 0.56) * pow(1.0 - abs(d.y), 5.0) * 0.07;
  return base + vec3f(soft) + glow + horizon;
}
fn kaloPbrEnvMap(d: vec3f, rough: f32, sunDir: vec3f) -> vec3f {
  return mix(kaloPbrEnvSharp(d, sunDir), kaloPbrEnvBlur(d, sunDir), clamp(rough * 1.15, 0.0, 1.0));
}
fn kaloPbrDGGX(ndh: f32, rough: f32) -> f32 {
  let a = rough * rough; let a2 = a * a; let dd = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / (KALO_PBR_PI * dd * dd);
}
fn kaloPbrGSchlick(x: f32, rough: f32) -> f32 {
  let a = rough * rough; let k = a * a / 2.0;
  return x / (x * (1.0 - k) + k);
}
fn kaloPbrFSchlick(c: f32, f0: vec3f) -> vec3f {
  let m = 1.0 - c; let m2 = m * m;
  return f0 + (1.0 - f0) * (m2 * m2 * m);
}
fn kaloPbrEnvBRDF(ndv: f32, rough: f32) -> vec2f {
  let c0 = vec4f(-1.0, -0.0275, -0.572, 0.022);
  let c1 = vec4f(1.0, 0.0425, 1.04, -0.04);
  let r = rough * c0 + c1;
  let a004 = min(r.x * r.x, exp2(-9.28 * ndv)) * r.x + r.y;
  return vec2f(-1.04, 1.04) * a004 + r.zw;
}
fn kaloPbrLightFalloff(dist: f32, radius: f32) -> f32 {
  if (radius <= 0.0 || dist >= radius) { return 0.0; }
  let q = (dist / radius) * (dist / radius);
  let x = 1.0 - q;
  return x * x;
}
fn kaloPbrShade(p: KaloPbrParams, N: vec3f, worldPos: vec3f, camPos: vec3f) -> vec3f {
  let V = normalize(camPos - worldPos);
  let toLight = p.lightPos - worldPos;
  let dist = length(toLight);
  var L = vec3f(0.0, 1.0, 0.0);
  if (dist > 0.0001) { L = toLight / dist; }
  let atten = p.lightIntensity * kaloPbrLightFalloff(dist, p.lightRadius);
  let rough = clamp(p.roughness, 0.03, 1.0);
  let f0 = mix(vec3f(0.08 * p.specularLevel), p.baseColor, p.metallic);
  var col = vec3f(0.0);
  let ndl = dot(N, L);
  if (ndl > 0.0 && atten > 0.0) {
    let H = normalize(L + V);
    let ndv = max(dot(N, V), 0.0001);
    let ndh = max(dot(N, H), 0.0);
    let vdh = max(dot(V, H), 0.0);
    let D = kaloPbrDGGX(ndh, rough);
    let G = kaloPbrGSchlick(ndv, rough) * kaloPbrGSchlick(ndl, rough);
    let F = kaloPbrFSchlick(vdh, f0);
    let spec = (D * G) * F / max(4.0 * ndv * ndl, 0.001);
    let kd = (vec3f(1.0) - F) * (1.0 - p.metallic);
    col += (kd * p.baseColor / KALO_PBR_PI + spec) * ndl * atten;
    if (p.clearcoat > 0.001) {
      let ccRough = clamp(p.clearcoatRoughness, 0.03, 1.0);
      let Dc = kaloPbrDGGX(ndh, ccRough);
      let Fc = kaloPbrFSchlick(vdh, vec3f(0.04));
      let Gc = kaloPbrGSchlick(ndv, 0.25) * kaloPbrGSchlick(ndl, 0.25);
      let specC = (Dc * Gc) * Fc / max(4.0 * ndv * ndl, 0.001);
      col += specC * ndl * atten * p.clearcoat;
    }
    if (p.subsurface > 0.001) {
      let wrap = pow(clamp((ndl + 0.6) / 1.6, 0.0, 1.0), 3.0);
      col += p.baseColor * wrap * atten * p.subsurface * 0.55;
    }
  }
  let sunDir = kaloPbrSunDir(p);
  let ndvA = max(dot(N, V), 0.0);
  let eab = kaloPbrEnvBRDF(ndvA, rough);
  let R = reflect(-V, N);
  let envSpec = kaloPbrEnvMap(R, rough, sunDir) * (f0 * eab.x + eab.y);
  let envDiff = kaloPbrEnvMap(N, 1.0, sunDir) * p.baseColor * (1.0 - p.metallic);
  col += (envSpec + envDiff * 0.6) * p.envIntensity;
  return col;
}
`;
