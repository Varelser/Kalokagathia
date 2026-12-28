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
//
// PBR wave 2 bundle A (PBR-W2-BUNDLE-A, 2026-12-07): the
// sheen / anisotropy / iridescence lobes join this model in all
// three implementations (TS twin, GLSL chunk, WGSL chunk),
// ported from the prototype's adopted Phase B forms
// (kalokagathia-pbr-prototype/webgpu.html). Every strength
// defaults to 0 and at 0 each lobe is skipped entirely, so the
// shading is the pre-W2 model. Boundaries, matching the
// prototype: anisotropy replaces the GGX distribution only
// (evaluation side; sampling is untouched), iridescence mixes
// the direct-light Fresnel toward the thin-film Fresnel by
// strength * (1 - metallic) and never touches the environment
// term, and the sheen colour is the base albedo. The raster
// route has no scene IOR of its own, so its film substrate is
// the dielectric base 1.5 (the PT route passes its scene IOR).
// The raster route also keeps its own physical convention
// (diffuse / PI): the prototype PT evaluator's folded xPI
// convention is NOT carried into this route's sheen term.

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
  /** PBR-W2 bundle A: sheen strength (0 = the pre-W2 model). */
  sheen: number;
  sheenRoughness: number;
  /** PBR-W2 bundle A: anisotropy strength (0 = isotropic GGX). */
  anisotropy: number;
  /** Anisotropy frame rotation, in turns (0..1). */
  anisotropyRotation: number;
  /** PBR-W2 bundle A: thin-film iridescence strength (0 = off). */
  iridescence: number;
  /** Thin-film IOR (KHR_materials_iridescence, default 1.3). */
  iridescenceIor: number;
  /** Thin-film thickness in nm (single value, default 400). */
  iridescenceThickness: number;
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
  gpgpuPbrSheen?: number;
  gpgpuPbrSheenRoughness?: number;
  gpgpuPbrAnisotropy?: number;
  gpgpuPbrAnisotropyRotation?: number;
  gpgpuPbrIridescence?: number;
  gpgpuPbrIridescenceIor?: number;
  gpgpuPbrIridescenceThickness?: number;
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
  sheen: 0,
  sheenRoughness: 0.5,
  anisotropy: 0,
  anisotropyRotation: 0,
  iridescence: 0,
  iridescenceIor: 1.3,
  iridescenceThickness: 400,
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
    sheen: clamp(config.gpgpuPbrSheen ?? 0, 0, 1),
    sheenRoughness: clamp(config.gpgpuPbrSheenRoughness ?? 0.5, 0, 1),
    anisotropy: clamp(config.gpgpuPbrAnisotropy ?? 0, 0, 1),
    anisotropyRotation: clamp(config.gpgpuPbrAnisotropyRotation ?? 0, 0, 1),
    iridescence: clamp(config.gpgpuPbrIridescence ?? 0, 0, 1),
    iridescenceIor: clamp(config.gpgpuPbrIridescenceIor ?? 1.3, 1, 3),
    iridescenceThickness: clamp(config.gpgpuPbrIridescenceThickness ?? 400, 0, 1000),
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
const vCross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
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

/** Sheen Charlie distribution (Estevez & Kulla 2017), the
 *  prototype's adopted form: a = clamp(roughness, 0.03, 1) and
 *  sin^2(h) floored at 1/128. */
export function pbrSheenCharlieD(ndh: number, sheenRoughness: number): number {
  const a = clamp(sheenRoughness, 0.03, 1);
  const a2 = a * a;
  const sin2h = Math.max(1 - ndh * ndh, 0.0078125);
  return ((2 + 1 / a2) * Math.pow(sin2h, 0.5 / a2)) / (2 * Math.PI);
}

/** Neubelt sheen visibility: 1 / (4 * (ndl + ndv - ndl * ndv)). */
export function pbrSheenVisibility(ndl: number, ndv: number): number {
  return 1 / Math.max(4 * (ndl + ndv - ndl * ndv), 0.0001);
}

/** Anisotropic GGX distribution (KHR_materials_anisotropy,
 *  the Filament aspect mapping), the prototype's adopted form:
 *  the tangent frame is built from the normal (Y reference, X
 *  when |N.y| > 0.9) and rotated by `rotation` turns. At
 *  anisotropy 0 it is numerically the isotropic pbrDGGX. */
export function pbrDAniso(N: V3, H: V3, rough: number, anisotropy: number, rotation: number): number {
  const ndh = Math.max(vDot(N, H), 0);
  const alpha = Math.max(rough * rough, 0.0001);
  const aspect = Math.sqrt(Math.max(1 - 0.9 * anisotropy, 0.01));
  const ax = Math.max(alpha / aspect, 0.0001);
  const ay = Math.max(alpha * aspect, 0.0001);
  const refv: V3 = Math.abs(N[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const T0 = vNorm(vAdd(refv, vScale(N, -vDot(refv, N))));
  const B0 = vCross(N, T0);
  const th = rotation * 6.2831853;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const T = vAdd(vScale(T0, c), vScale(B0, s));
  const B = vAdd(vScale(B0, c), vScale(T0, -s));
  const tdh = vDot(T, H);
  const bdh = vDot(B, H);
  const q = (tdh * tdh) / (ax * ax) + (bdh * bdh) / (ay * ay) + ndh * ndh;
  return 1 / (Math.PI * ax * ay * q * q);
}

/** Thin-film Fresnel (Belcour & Barla 2017), the prototype's
 *  adopted three-wavelength form (650 / 550 / 450 nm): the
 *  complex-amplitude Airy sum r = (r01 + r12 e) / (1 + r01 r12 e)
 *  per polarisation, R = |r|^2, returned as 0.5 * (Rs + Rp).
 *  baseIor is the substrate IOR: the raster route's dielectric
 *  base 1.5, the PT route's scene IOR. */
export function pbrFilmFresnel(cosT: number, filmIor: number, thicknessNm: number, baseIor: number): V3 {
  const n0 = 1;
  const n1 = Math.max(filmIor, 1);
  const n2 = baseIor;
  const sinT0 = Math.sqrt(Math.max(1 - cosT * cosT, 0));
  const cosT1 = Math.sqrt(Math.max(1 - (sinT0 / n1) * (sinT0 / n1), 0));
  const cosT2 = Math.sqrt(Math.max(1 - (sinT0 / n2) * (sinT0 / n2), 0));
  const rs01 = (n0 * cosT - n1 * cosT1) / (n0 * cosT + n1 * cosT1);
  const rp01 = (n1 * cosT - n0 * cosT1) / (n1 * cosT + n0 * cosT1);
  const rs12 = (n1 * cosT1 - n2 * cosT2) / (n1 * cosT1 + n2 * cosT2);
  const rp12 = (n2 * cosT1 - n1 * cosT2) / (n2 * cosT1 + n1 * cosT2);
  const out: V3 = [0, 0, 0];
  const lambda: V3 = [650, 550, 450];
  for (let i = 0; i < 3; i++) {
    const ph = (4 * Math.PI * n1 * thicknessNm * cosT1) / lambda[i];
    const ec = Math.cos(ph);
    const es = Math.sin(ph);
    const ns = rs01 + rs12 * ec;
    const nsi = rs12 * es;
    const ds = 1 + rs01 * rs12 * ec;
    const dsi = rs01 * rs12 * es;
    const Rs = (ns * ns + nsi * nsi) / (ds * ds + dsi * dsi);
    const np = rp01 + rp12 * ec;
    const npi = rp12 * es;
    const dp = 1 + rp01 * rp12 * ec;
    const dpi = rp01 * rp12 * es;
    const Rp = (np * np + npi * npi) / (dp * dp + dpi * dpi);
    out[i] = clamp(0.5 * (Rs + Rp), 0, 1);
  }
  return out;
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
  const az = (d[0] === 0 && d[2] === 0) ? 0 : Math.atan2(d[2], d[0]);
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
    const D = params.anisotropy > 0.001
      ? pbrDAniso(N, H, rough, params.anisotropy, params.anisotropyRotation)
      : pbrDGGX(ndh, rough);
    const G = pbrGSchlick(ndv, rough) * pbrGSchlick(ndl, rough);
    let F = pbrFSchlick(vdh, f0);
    if (params.iridescence > 0.001) {
      // PBR-W2 (17): the direct-light Fresnel mixes toward the
      // thin-film Fresnel; the substrate is this route's
      // dielectric base IOR 1.5. The environment term below
      // keeps the plain Fresnel (the prototype's boundary).
      const film = pbrFilmFresnel(vdh, params.iridescenceIor, params.iridescenceThickness, 1.5);
      F = mix3(F, film, params.iridescence * (1 - params.metallic));
    }
    const spec = vScale(F, (D * G) / Math.max(4 * ndv * ndl, 0.001));
    const kd = vScale(vAdd([1, 1, 1], vScale(F, -1)), 1 - params.metallic);
    col = vAdd(col, vScale(vAdd(vScale(vMul(kd, params.baseColor), 1 / Math.PI), spec), ndl * atten));
    if (params.sheen > 0.001) {
      // PBR-W2 (15): Charlie + Neubelt sheen on the base
      // albedo, in this route's physical convention (no folded
      // PI factor — see the header note).
      const dvS = pbrSheenCharlieD(ndh, params.sheenRoughness) * pbrSheenVisibility(ndl, Math.max(vDot(N, V), 0));
      col = vAdd(col, vScale(params.baseColor, dvS * ndl * atten * params.sheen));
    }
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
uniform float uPbrSheen;
uniform float uPbrSheenRoughness;
uniform float uPbrAnisotropy;
uniform float uPbrAnisotropyRotation;
uniform float uPbrIridescence;
uniform float uPbrIridescenceIor;
uniform float uPbrIridescenceThickness;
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
vec3 kaloPbrSafeNorm(vec3 v) {
  float l = length(v);
  return l > 1e-6 ? v / l : vec3(0.0, 1.0, 0.0);
}
vec3 kaloPbrEnvSharp(vec3 d) {
  float up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 base = mix(vec3(0.02, 0.02, 0.022), vec3(0.50, 0.53, 0.60), pow(up, 1.8));
  float sd = max(dot(d, kaloPbrSunDir()), 0.0);
  vec3 sun = vec3(1.0, 0.95, 0.88) * (pow(sd, 900.0) * 22.0 + pow(sd, 90.0) * 1.6 + pow(sd, 7.0) * 0.28);
  float strip1 = pow(max(dot(d, normalize(vec3(-0.45, 0.75, 0.35))), 0.0), 24.0) * 2.4;
  float strip2 = pow(max(dot(d, normalize(vec3(0.8, 0.15, -0.4))), 0.0), 90.0) * 3.6;
  float az = (d.x == 0.0 && d.z == 0.0) ? 0.0 : atan(d.z, d.x);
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
// PBR-W2 bundle A lobes (TS twins: pbrSheenCharlieD /
// pbrSheenVisibility / pbrDAniso / pbrFilmFresnel).
float kaloPbrSheenCharlieD(float ndh, float sheenRoughness) {
  float a = clamp(sheenRoughness, 0.03, 1.0); float a2 = a * a;
  float sin2h = max(1.0 - ndh * ndh, 0.0078125);
  return (2.0 + 1.0 / a2) * pow(sin2h, 0.5 / a2) / (2.0 * KALO_PBR_PI);
}
float kaloPbrSheenVisibility(float ndl, float ndv) {
  return 1.0 / max(4.0 * (ndl + ndv - ndl * ndv), 0.0001);
}
float kaloPbrDAniso(vec3 N, vec3 H, float rough) {
  float ndh = max(dot(N, H), 0.0);
  float alpha = max(rough * rough, 0.0001);
  float aspect = sqrt(max(1.0 - 0.9 * uPbrAnisotropy, 0.01));
  float ax = max(alpha / aspect, 0.0001);
  float ay = max(alpha * aspect, 0.0001);
  vec3 refv = vec3(0.0, 1.0, 0.0);
  if (abs(N.y) > 0.9) { refv = vec3(1.0, 0.0, 0.0); }
  vec3 T0 = normalize(refv - N * dot(refv, N));
  vec3 B0 = cross(N, T0);
  float th = uPbrAnisotropyRotation * 6.2831853;
  vec3 T = T0 * cos(th) + B0 * sin(th);
  vec3 B = B0 * cos(th) - T0 * sin(th);
  float tdh = dot(T, H); float bdh = dot(B, H);
  float q = (tdh * tdh) / (ax * ax) + (bdh * bdh) / (ay * ay) + ndh * ndh;
  return 1.0 / (KALO_PBR_PI * ax * ay * q * q);
}
vec3 kaloPbrFilmFresnel(float cosT) {
  // Substrate: this route's dielectric base IOR 1.5.
  float n0 = 1.0; float n1 = max(uPbrIridescenceIor, 1.0); float n2 = 1.5;
  float sinT0 = sqrt(max(1.0 - cosT * cosT, 0.0));
  float cosT1 = sqrt(max(1.0 - (sinT0 / n1) * (sinT0 / n1), 0.0));
  float cosT2 = sqrt(max(1.0 - (sinT0 / n2) * (sinT0 / n2), 0.0));
  float rs01 = (n0 * cosT - n1 * cosT1) / (n0 * cosT + n1 * cosT1);
  float rp01 = (n1 * cosT - n0 * cosT1) / (n1 * cosT + n0 * cosT1);
  float rs12 = (n1 * cosT1 - n2 * cosT2) / (n1 * cosT1 + n2 * cosT2);
  float rp12 = (n2 * cosT1 - n1 * cosT2) / (n2 * cosT1 + n1 * cosT2);
  vec3 ph = 4.0 * KALO_PBR_PI * n1 * uPbrIridescenceThickness * cosT1 / vec3(650.0, 550.0, 450.0);
  vec3 ec = cos(ph); vec3 es = sin(ph);
  vec3 ns = vec3(rs01) + vec3(rs12) * ec; vec3 nsi = vec3(rs12) * es;
  vec3 ds = vec3(1.0) + vec3(rs01 * rs12) * ec; vec3 dsi = vec3(rs01 * rs12) * es;
  vec3 Rs = (ns * ns + nsi * nsi) / (ds * ds + dsi * dsi);
  vec3 np = vec3(rp01) + vec3(rp12) * ec; vec3 npi = vec3(rp12) * es;
  vec3 dp = vec3(1.0) + vec3(rp01 * rp12) * ec; vec3 dpi = vec3(rp01 * rp12) * es;
  vec3 Rp = (np * np + npi * npi) / (dp * dp + dpi * dpi);
  return clamp(0.5 * (Rs + Rp), 0.0, 1.0);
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
// Mask evaluation unit 3: the shade body reads the four
// layer-touchable fields from parameters so the points
// variant can substitute per-particle values (the PT
// kernel does the same at its shade site). Every other
// uniform is read directly, exactly as before.
vec3 kaloPbrShadeM(vec3 N, vec3 worldPos, vec3 lmBaseColor, float lmMetallic, float lmRoughness, float lmEnvIntensity) {
  vec3 V = kaloPbrSafeNorm(cameraPosition - worldPos);
  vec3 toLight = uPbrLightPos - worldPos;
  float dist = length(toLight);
  vec3 L = dist > 0.0001 ? toLight / dist : vec3(0.0, 1.0, 0.0);
  float atten = uPbrLightIntensity * kaloPbrLightFalloff(dist, uPbrLightRadius);
  float rough = clamp(lmRoughness, 0.03, 1.0);
  vec3 f0 = mix(vec3(0.08 * uPbrSpecularLevel), lmBaseColor, lmMetallic);
  vec3 col = vec3(0.0);
  float ndl = dot(N, L);
  if (ndl > 0.0 && atten > 0.0) {
    vec3 H = kaloPbrSafeNorm(L + V);
    float ndv = max(dot(N, V), 0.0001);
    float ndh = max(dot(N, H), 0.0);
    float vdh = max(dot(V, H), 0.0);
    float D = uPbrAnisotropy > 0.001 ? kaloPbrDAniso(N, H, rough) : kaloPbrDGGX(ndh, rough);
    float G = kaloPbrGSchlick(ndv, rough) * kaloPbrGSchlick(ndl, rough);
    vec3 F = kaloPbrFSchlick(vdh, f0);
    if (uPbrIridescence > 0.001) {
      F = mix(F, kaloPbrFilmFresnel(vdh), uPbrIridescence * (1.0 - lmMetallic));
    }
    vec3 spec = (D * G) * F / max(4.0 * ndv * ndl, 0.001);
    vec3 kd = (vec3(1.0) - F) * (1.0 - lmMetallic);
    col += (kd * lmBaseColor / KALO_PBR_PI + spec) * ndl * atten;
    if (uPbrSheen > 0.001) {
      float dvS = kaloPbrSheenCharlieD(ndh, uPbrSheenRoughness) * kaloPbrSheenVisibility(ndl, max(dot(N, V), 0.0));
      col += lmBaseColor * dvS * ndl * atten * uPbrSheen;
    }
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
      col += lmBaseColor * wrap * atten * uPbrSubsurface * 0.55;
    }
  }
  float ndvA = max(dot(N, V), 0.0);
  vec2 eab = kaloPbrEnvBRDF(ndvA, rough);
  vec3 R = reflect(-V, N);
  vec3 envSpec = kaloPbrEnvMap(R, rough) * (f0 * eab.x + eab.y);
  vec3 envDiff = kaloPbrEnvMap(N, 1.0) * lmBaseColor * (1.0 - lmMetallic);
  col += (envSpec + envDiff * 0.6) * lmEnvIntensity;
  return col;
}
vec3 kaloPbrShade(vec3 N, vec3 worldPos) {
  return kaloPbrShadeM(N, worldPos, uPbrBaseColor, uPbrMetallic, uPbrRoughness, uPbrEnvIntensity);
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
    vec3 pbrN = kaloPbrSafeNorm(pbrWorldFromView * pbrNView);
    col = kaloPbrShade(pbrN, vWorldPos);
    }
`;

/** Points apply, layer-material form (mask unit 3): while
 *  the per-particle material texture is enabled, the four
 *  layer-touchable fields come from the vertex varyings;
 *  otherwise the flat uniforms apply — the selection is
 *  per-particle, so a texture that covers only part of the
 *  cloud still leaves the rest flat. Spliced only while the
 *  layerMat draw variant stands. */
export const PBR_POINTS_APPLY_LAYERMAT_GLSL = /* glsl */ `    { // PBR material with per-particle layer materials.
    vec2 pbrPc = pc * 2.0;
    float pbrR2 = dot(pbrPc, pbrPc);
    vec3 pbrNView = vec3(pbrPc.x, -pbrPc.y, sqrt(max(1.0 - pbrR2, 0.0)));
    mat3 pbrVm = mat3(viewMatrix);
    mat3 pbrWorldFromView = mat3(
      pbrVm[0][0], pbrVm[1][0], pbrVm[2][0],
      pbrVm[0][1], pbrVm[1][1], pbrVm[2][1],
      pbrVm[0][2], pbrVm[1][2], pbrVm[2][2]);
    vec3 pbrN = kaloPbrSafeNorm(pbrWorldFromView * pbrNView);
    vec3 lmBase = vLayerMatOn > 0.5 ? vLayerBaseColor : uPbrBaseColor;
    float lmMetal = vLayerMatOn > 0.5 ? vLayerScalars.x : uPbrMetallic;
    float lmRough = vLayerMatOn > 0.5 ? vLayerScalars.y : uPbrRoughness;
    float lmEnv = vLayerMatOn > 0.5 ? vLayerScalars.z : uPbrEnvIntensity;
    col = kaloPbrShadeM(pbrN, vWorldPos, lmBase, lmMetal, lmRough, lmEnv);
    }
`;

/** Points apply, node-material form (U7-2 stage 2):
 *  while the node colour graph stands, its result is
 *  NOT replaced — the current `col` (the graph's
 *  colour, with the crack / shadow shading multipliers
 *  above already applied) becomes the PBR base colour,
 *  so the graph and PBR compose instead of the PBR
 *  silently overwriting the graph. The graph's wired
 *  material outputs supply the metallic / roughness;
 *  unwired channels fall back to the same selection
 *  the stock chunks make (the layer varyings while
 *  the layer-material variant stands, else the flat
 *  uniforms). Built by a function so the wired
 *  channels are fixed at assembly time. */
export function pbrPointsApplyNodeGlsl(opts: {
  layerMat: boolean;
  metallic: boolean;
  roughness: boolean;
}): string {
  const metal = opts.metallic
    ? 'kaloNodeMetallic()'
    : opts.layerMat
      ? '(vLayerMatOn > 0.5 ? vLayerScalars.x : uPbrMetallic)'
      : 'uPbrMetallic';
  const rough = opts.roughness
    ? 'kaloNodeRoughness()'
    : opts.layerMat
      ? '(vLayerMatOn > 0.5 ? vLayerScalars.y : uPbrRoughness)'
      : 'uPbrRoughness';
  const env = opts.layerMat
    ? '(vLayerMatOn > 0.5 ? vLayerScalars.z : uPbrEnvIntensity)'
    : 'uPbrEnvIntensity';
  return `    { // PBR material with the node colour graph:
    // the graph's colour is the base colour (never
    // silently replaced); wired material outputs
    // drive the metallic / roughness channels.
    vec2 pbrPc = pc * 2.0;
    float pbrR2 = dot(pbrPc, pbrPc);
    vec3 pbrNView = vec3(pbrPc.x, -pbrPc.y, sqrt(max(1.0 - pbrR2, 0.0)));
    mat3 pbrVm = mat3(viewMatrix);
    mat3 pbrWorldFromView = mat3(
      pbrVm[0][0], pbrVm[1][0], pbrVm[2][0],
      pbrVm[0][1], pbrVm[1][1], pbrVm[2][1],
      pbrVm[0][2], pbrVm[1][2], pbrVm[2][2]);
    vec3 pbrN = kaloPbrSafeNorm(pbrWorldFromView * pbrNView);
    col = kaloPbrShadeM(pbrN, vWorldPos, col, ${metal}, ${rough}, ${env});
    }
`;
}

/** Geometry apply chunk: spliced right after GEOM_FRAG_MID. */
export const PBR_GEOM_APPLY_GLSL = /* glsl */ `    // PBR material (PBR-1): the interpolated surface normal is
    // shaded by the Principled BSDF core, replacing the stock
    // colour sum; the crack / shadow-map / opacity stages below
    // still apply on top of the result.
    col = kaloPbrShade(kaloPbrSafeNorm(vWorldNormal), vWorldPos);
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
  sheen: f32,
  sheenRoughness: f32,
  anisotropy: f32,
  anisotropyRotation: f32,
  iridescence: f32,
  iridescenceIor: f32,
  iridescenceThickness: f32,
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
fn kaloPbrSafeNorm(v: vec3f) -> vec3f {
  let l = length(v);
  if (l > 1e-6) { return v / l; }
  return vec3f(0.0, 1.0, 0.0);
}
fn kaloPbrEnvSharp(d: vec3f, sunDir: vec3f) -> vec3f {
  let up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  var base = mix(vec3f(0.02, 0.02, 0.022), vec3f(0.50, 0.53, 0.60), pow(up, 1.8));
  let sd = max(dot(d, sunDir), 0.0);
  let sun = vec3f(1.0, 0.95, 0.88) * (pow(sd, 900.0) * 22.0 + pow(sd, 90.0) * 1.6 + pow(sd, 7.0) * 0.28);
  let strip1 = pow(max(dot(d, normalize(vec3f(-0.45, 0.75, 0.35))), 0.0), 24.0) * 2.4;
  let strip2 = pow(max(dot(d, normalize(vec3f(0.8, 0.15, -0.4))), 0.0), 90.0) * 3.6;
  var az = 0.0;
  if (d.x != 0.0 || d.z != 0.0) { az = atan2(d.z, d.x); }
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
// PBR-W2 bundle A lobes (TS twins: pbrSheenCharlieD /
// pbrSheenVisibility / pbrDAniso / pbrFilmFresnel).
fn kaloPbrSheenCharlieD(ndh: f32, sheenRoughness: f32) -> f32 {
  let a = clamp(sheenRoughness, 0.03, 1.0); let a2 = a * a;
  let sin2h = max(1.0 - ndh * ndh, 0.0078125);
  return (2.0 + 1.0 / a2) * pow(sin2h, 0.5 / a2) / (2.0 * KALO_PBR_PI);
}
fn kaloPbrSheenVisibility(ndl: f32, ndv: f32) -> f32 {
  return 1.0 / max(4.0 * (ndl + ndv - ndl * ndv), 0.0001);
}
fn kaloPbrDAniso(p: KaloPbrParams, N: vec3f, H: vec3f, rough: f32) -> f32 {
  let ndh = max(dot(N, H), 0.0);
  let alpha = max(rough * rough, 0.0001);
  let aspect = sqrt(max(1.0 - 0.9 * p.anisotropy, 0.01));
  let ax = max(alpha / aspect, 0.0001);
  let ay = max(alpha * aspect, 0.0001);
  var refv = vec3f(0.0, 1.0, 0.0);
  if (abs(N.y) > 0.9) { refv = vec3f(1.0, 0.0, 0.0); }
  let T0 = normalize(refv - N * dot(refv, N));
  let B0 = cross(N, T0);
  let th = p.anisotropyRotation * 6.2831853;
  let T = T0 * cos(th) + B0 * sin(th);
  let B = B0 * cos(th) - T0 * sin(th);
  let tdh = dot(T, H); let bdh = dot(B, H);
  let q = (tdh * tdh) / (ax * ax) + (bdh * bdh) / (ay * ay) + ndh * ndh;
  return 1.0 / (KALO_PBR_PI * ax * ay * q * q);
}
fn kaloPbrFilmFresnel(p: KaloPbrParams, cosT: f32) -> vec3f {
  // Substrate: this route's dielectric base IOR 1.5.
  let n0 = 1.0; let n1 = max(p.iridescenceIor, 1.0); let n2 = 1.5;
  let sinT0 = sqrt(max(1.0 - cosT * cosT, 0.0));
  let cosT1 = sqrt(max(1.0 - (sinT0 / n1) * (sinT0 / n1), 0.0));
  let cosT2 = sqrt(max(1.0 - (sinT0 / n2) * (sinT0 / n2), 0.0));
  let rs01 = (n0 * cosT - n1 * cosT1) / (n0 * cosT + n1 * cosT1);
  let rp01 = (n1 * cosT - n0 * cosT1) / (n1 * cosT + n0 * cosT1);
  let rs12 = (n1 * cosT1 - n2 * cosT2) / (n1 * cosT1 + n2 * cosT2);
  let rp12 = (n2 * cosT1 - n1 * cosT2) / (n2 * cosT1 + n1 * cosT2);
  let ph = 4.0 * KALO_PBR_PI * n1 * p.iridescenceThickness * cosT1 / vec3f(650.0, 550.0, 450.0);
  let ec = cos(ph); let es = sin(ph);
  let ns = vec3f(rs01) + vec3f(rs12) * ec; let nsi = vec3f(rs12) * es;
  let ds = vec3f(1.0) + vec3f(rs01 * rs12) * ec; let dsi = vec3f(rs01 * rs12) * es;
  let Rs = (ns * ns + nsi * nsi) / (ds * ds + dsi * dsi);
  let np = vec3f(rp01) + vec3f(rp12) * ec; let npi = vec3f(rp12) * es;
  let dp = vec3f(1.0) + vec3f(rp01 * rp12) * ec; let dpi = vec3f(rp01 * rp12) * es;
  let Rp = (np * np + npi * npi) / (dp * dp + dpi * dpi);
  return clamp(0.5 * (Rs + Rp), vec3f(0.0), vec3f(1.0));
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
  let V = kaloPbrSafeNorm(camPos - worldPos);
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
    let H = kaloPbrSafeNorm(L + V);
    let ndv = max(dot(N, V), 0.0001);
    let ndh = max(dot(N, H), 0.0);
    let vdh = max(dot(V, H), 0.0);
    var D = kaloPbrDGGX(ndh, rough);
    if (p.anisotropy > 0.001) { D = kaloPbrDAniso(p, N, H, rough); }
    let G = kaloPbrGSchlick(ndv, rough) * kaloPbrGSchlick(ndl, rough);
    var F = kaloPbrFSchlick(vdh, f0);
    if (p.iridescence > 0.001) {
      F = mix(F, kaloPbrFilmFresnel(p, vdh), p.iridescence * (1.0 - p.metallic));
    }
    let spec = (D * G) * F / max(4.0 * ndv * ndl, 0.001);
    let kd = (vec3f(1.0) - F) * (1.0 - p.metallic);
    col += (kd * p.baseColor / KALO_PBR_PI + spec) * ndl * atten;
    if (p.sheen > 0.001) {
      let dvS = kaloPbrSheenCharlieD(ndh, p.sheenRoughness) * kaloPbrSheenVisibility(ndl, max(dot(N, V), 0.0));
      col += p.baseColor * dvS * ndl * atten * p.sheen;
    }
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
