// PBR export renderer (PBR-2 + PBR-3): the WebGPU compute path
// tracer of the isolated PBR prototype (~/workspace/kalokagathia-
// pbr-prototype/, webgpu.html + bench/gate.mjs, DESIGN_SHEET.md
// addendum), ported into the product's TS / WGSL structure.
// Manifests: kalokagathia-pro/infra-separation/manifests/
// 2026-12-02-PBR-2.md (Phase C body) and 2026-12-02-PBR-3.md
// (Phase B extensions; placement sheet PBR3_SHEET.html in the
// prototype folder). Phase C formal gate on the prototype:
// GATE_PASS 12/12 (iMac real GPU, 2026-12-01).
//
// Scope ported here (the prototype's Phase C form):
//   - compute path tracing over two scene shapes: a single
//     sphere + ground plane ("mesh"), and a particle cloud
//     traversed through a uniform grid (DDA, no stack) — the
//     product counterpart of the points draw's sphere kind.
//   - one key light sampled as a disc (soft shadows), the
//     procedural environment of PBR-1 as the image-based light,
//     GGX reflection / cosine diffuse bounces, Russian roulette.
//   - transmission + IOR (the PBR-1 hand-off): refraction /
//     reflection branching, Beer absorption inside the medium,
//     the tier>=3 RGB band dispersion, and the analytic ground
//     caustic. Transmission / IOR are renderer parameters, not
//     product keys (the manifest estimates ~3 new keys, all of
//     them render-side); they ride the scene object below.
//   - AOVs 0..5 (Beauty / Diffuse / Specular / Normal / Depth /
//     ID), generated inside the PT pass. Diffuse + Specular sum
//     to Beauty in linear space (the gate's identity check).
//   - float accumulation (linear HDR sums + sample counts) with
//     the tone map applied once at present time — per-sample
//     tone mapping loses energy through the dispersion band
//     mask (prototype finding, see the header of webgpu.html).
//   - video renders: the cloud rotates a quarter turn over the
//     frame range and motion blur mixes extra samples taken
//     half a step earlier into the same linear accumulation
//     (planPbrVideoFrames below is the pure plan of it).
//
// Phase B extensions (PBR-3, ported 2026-12-02; every one is
// opt-in and defaults to the Phase C behaviour above):
//   multiple lights (B1, up to 4 area lights; 'single' /
//   'studio' presets or a caller-supplied array — the data
//   path for the separate-window light editor, whose placement
//   the sheet decided; the editor itself ships with the
//   export-wiring unit), adaptive sampling (B2, per-pixel
//   targets from the standard error of the mean), the a-trous
//   denoiser (B3, first-hit normal + depth guides), random-
//   walk SSS (B4), participating fog (B5, delta tracking,
//   Henyey-Greenstein phase), hero-wavelength spectral
//   sampling (B6, CIE 1931 tint + Cauchy IOR; the sheet's
//   claim boundary stands — no UI copy claims the dispersion
//   rainbow is image-separated), procedural textures and
//   cryptomatte (B7, AOV channels 6 / 7), the ReSTIR DI
//   reservoir core for direct light (B8; spatiotemporal reuse
//   is out of scope, as in the prototype stage) and physical
//   photon caustics (B9, casters are the mesh sphere only).
//   PBR-3 adaptations are recorded in
//   PBR_3_INTEGRATION_RECORD.md: the fog occlusion volume in
//   cloud mode is the grid's bounding sphere (the prototype's
//   fixed shell sphere does not exist for product clouds), the
//   SSS walk runs in world space around the hit sphere (the
//   cloud's rotation applies to the walk frame in mesh mode
//   trivially; in cloud mode the centre is rotated into world
//   space first), the physical-caustic ground term keys its
//   attenuation to the key light's disc-sampled values (the
//   product's direct-light form), and the SSS branch
//   probability while enabled is the
//   prototype's toggle value 0.85 (PBR_RENDER_SSS_PROBABILITY)
//   because the sheet allocates an enable key + a radius key,
//   not a probability key. The prototype's numeric results are
//   not the port's results: a real-GPU check of the ported
//   form is a separate frame (handed over in the record).
//
// Product adaptations (recorded in PBR_2_INTEGRATION_RECORD.md):
//   - Key names follow the product family rule: the manifest's
//     renderQuality / renderSamples / renderPbrFull land as
//     gpgpuPbrRenderQuality / gpgpuPbrRenderSamples /
//     gpgpuPbrRenderFull (renderQuality already exists as an
//     unrelated view_display key, and PBR-1 set the gpgpuPbr
//     prefix precedent for the prototype's bare names).
//   - The material parameters are shared with PBR-1
//     (resolvePbrMaterial of lib/gpgpuPbrMaterial.ts); the PT
//     direct light keeps the prototype's own form (disc-sampled
//     area light, attenuation 1 / (1 + 0.012 d^2)) because the
//     export renderer is a separate, higher-quality path by
//     design (DESIGN_SHEET addendum: preview = light
//     approximation, export = full-quality PBR renderer; the
//     difference is made explicit as render quality).
//   - The grid parameters (min / cell / dim) are uniforms, not
//     shader constants: product scenes are not the prototype's
//     fixed shell. buildPbrParticleGrid derives them from the
//     particle bounds; given the prototype's values it reproduces
//     the prototype's grid exactly.
//   - The renderer's device is requested with
//     maxStorageBuffersPerShaderStage raised to
//     min(10, adapter maximum) — the PT compute stage binds up
//     to 10 storage buffers in its full (Phase B) form. This is
//     separate from the Ki-2 determination for the simulation
//     passes (which stays untouched; the simulation device in
//     lib/webgpuCompute.ts already requests the adapter maximum
//     for its DEM passes).
//   - Verified-review S3 fixes applied during this port (the
//     findings are recorded in PBR_2_INTEGRATION_RECORD.md):
//     #1 no `let` variable is reassigned in the WGSL (WGSL
//     makes `let` immutable; kaloPtNoise's f and the
//     transmission branch's refr are `var`), #7 the camera
//     basis switches its reference axis near the poles,
//     #8 the derived grid widens its cells past 64^3 instead of
//     clipping and an empty cloud stays finite, #9 the cloud
//     rotation centre is the rotCenter uniform (not a shader
//     constant) and the ground caustic is not gated by the
//     direct-light visibility, #10 the legacy light follows
//     lib/gpgpuLightUnits.ts (enabled only when === true,
//     intensity fallback 1) and renderer resolutions are
//     clamped to >= 1.
//
// Acceptance rule: gpgpuPbrRenderFull defaults OFF. While off,
// nothing in the product mounts or runs this renderer and the
// render is bit-identical to the stock build (phase18 pins the
// stock shader strings; this module adds no shader variants to
// the existing draws).

import type { PackedBlas, PackedCurveBlas, PackedTlas } from './gpgpuPbrBvh';
import {
  hexToLinearRgb,
  type PbrConfigLike,
  type PbrMaterialParams,
} from './gpgpuPbrMaterial';
import { resolveLayeredPbrMaterial, resolveLayeredPbrMaterialParts } from './gpgpuMaterialLayers';
import { computeParticleLayerMaterials } from './gpgpuMaterialLayerMasks';
import { parsePbrLightsDocument } from './gpgpuPbrLights';
import { buildEnvMipChain } from './gpgpuPbrHdr';
import {
  getOrCreateComputePipeline,
  type PipelineCacheDevice,
} from './webgpuPipelineCache';
import { createCapabilityRegistry } from './capabilityRegistry';
import { PBR_OIDN_WGSL, planPbrOidnPasses, PBR_OIDN_WEIGHTS_BYTES, pbrOidnRunBufferBytes, pbrOidnLimitBreach } from './gpgpuPbrOidn';
import {
  buildPbrFastPathPrelude,
  resolvePbrFastPathModes,
  type PbrFastPathModes,
  type PbrFastPathOptions,
} from './gpgpuFastPath';

export type { PbrFastPathModes, PbrFastPathOptions } from './gpgpuFastPath';
export { pbrFastPathOptionsFromConfig } from './gpgpuFastPath';

export interface PbrRenderConfigLike extends PbrConfigLike {
  gpgpuPbrRenderFull?: boolean;
  gpgpuPbrRenderQuality?: number;
  gpgpuPbrRenderSamples?: number;
  // PBR-3 extension keys (placement sheet PBR3_SHEET, 19 keys).
  gpgpuPbrSssEnabled?: boolean;
  gpgpuPbrSssRadius?: number;
  gpgpuPbrTexMode?: string;
  gpgpuPbrTexScale?: number;
  gpgpuPbrTexStrength?: number;
  /** Phase B unit B: image texture (albedo modulation). */
  gpgpuPbrImageTexture?: boolean;
  gpgpuPbrImageTextureScale?: number;
  gpgpuPbrEnvImage?: boolean;
  gpgpuPbrRenderAdaptive?: boolean;
  gpgpuPbrRenderAdaptiveTau?: number;
  gpgpuPbrRenderDenoise?: boolean;
  /** (24): BVH geometry path (mesh instances) in the PT renderer. */
  gpgpuPbrRenderBvh?: boolean;
  gpgpuPbrBvhMaterials?: boolean;
  gpgpuPbrCausticParticles?: boolean;
  /** (24): strand curves as PT geometry (needs the BVH path). */
  gpgpuPbrRenderStrandCurves?: boolean;
  gpgpuPbrPcgSampler?: boolean;
  /** PBR-W2 bundle B: hair material (Chiang 2016); tilt in degrees. */
  gpgpuHairRoughness?: number;
  gpgpuHairMelanin?: number;
  gpgpuHairPheomelanin?: number;
  gpgpuHairTilt?: number;
  gpgpuPbrRenderSpectral?: boolean;
  gpgpuPbrRenderDispersion?: number;
  gpgpuPbrRenderCryptomatte?: boolean;
  gpgpuPbrRenderRestir?: boolean;
  gpgpuPbrRenderRestirTemporal?: boolean;
  gpgpuPbrRenderRestirSpatial?: boolean;
  gpgpuPbrRenderCausticMode?: string;
  gpgpuPbrRenderDenoiseModel?: string;
  gpgpuPbrRenderCausticScale?: number;
  gpgpuPbrLightPreset?: string;
  gpgpuPbrFogEnabled?: boolean;
  gpgpuPbrFogColor?: string;
  gpgpuPbrFogDensity?: number;
  gpgpuPbrFogAnisotropy?: number;
  gpgpuPbrFogGrid?: boolean;
  gpgpuPbrManyLights?: boolean;
  gpgpuPbrEmissive?: boolean;
  gpgpuPbrEmissiveColor?: string;
  gpgpuPbrEmissiveIntensity?: number;
}

export interface PbrRenderParams {
  /** Master switch: export renders use the full-quality PT path. */
  full: boolean;
  /** Quality tier (the prototype's tier): 1..4, default 3. */
  quality: number;
  /** Samples per pixel for a still export, default 256. */
  samples: number;
  /** Bounce cap derived from the tier (3 / 4 / 5). */
  bounces: number;
  /** Depth-of-field aperture derived from the tier (0 below tier 4). */
  aperture: number;
}

const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

/** Tier derivation, exactly the prototype's: tier>=4 → 5 bounces
 * and aperture 0.5; tier>=3 → 4 bounces; below → 3 bounces. */
export function pbrRenderTierDerived(quality: number): { bounces: number; aperture: number } {
  const tier = clamp(Math.round(quality || 0), 1, 4);
  return {
    bounces: tier >= 4 ? 5 : tier >= 3 ? 4 : 3,
    aperture: tier >= 4 ? 0.5 : 0,
  };
}

export const PBR_RENDER_DEFAULTS = {
  full: false,
  quality: 3,
  samples: 256,
} as const;

/** Resolve the render parameters from a config (clamped to the key ranges). */
export function resolvePbrRenderParams(config: PbrRenderConfigLike): PbrRenderParams {
  const quality = clamp(Math.round(config.gpgpuPbrRenderQuality ?? PBR_RENDER_DEFAULTS.quality), 1, 4);
  const derived = pbrRenderTierDerived(quality);
  return {
    full: config.gpgpuPbrRenderFull === true,
    quality,
    samples: clamp(Math.round(config.gpgpuPbrRenderSamples ?? PBR_RENDER_DEFAULTS.samples), 4, 4096),
    bounces: derived.bounces,
    aperture: derived.aperture,
  };
}

/** Predicate: the export PT path stands only while opted in. */
export function pbrRenderFullActive(config: PbrRenderConfigLike): boolean {
  return config.gpgpuPbrRenderFull === true;
}

// ── Phase B extensions (PBR-3) ──────────────────────────────

export type PbrRenderTexMode = 'none' | 'checker' | 'bands';
export type PbrRenderDenoiseModel = 'svgf' | 'oidn';
export function normalizePbrDenoiseModel(value: unknown): PbrRenderDenoiseModel {
  return value === 'oidn' ? 'oidn' : 'svgf';
}
export type PbrRenderCausticMode = 'approx' | 'physical' | 'off';
export type PbrRenderLightPreset = 'single' | 'studio';

/** The prototype's fog colour (linear [0.9, 0.92, 0.95]) as an
 * sRGB hex string: hexToLinearRgb applies the sRGB EOTF, so
 * resolving this hex returns the prototype's linear values
 * (within 0.005 per channel; the dedicated test pins it). The
 * key is a NEW key (gpgpuPbrFogColor), not a share of an
 * existing environment-colour key: the existing colour keys
 * are the canvas background fills (backgroundColor /
 * backgroundHex / backgroundGradientColorA / B) and the post
 * pass's ambient tint (ambientColor), and neither the layer
 * fog keys nor the gpgpuFog* medium keys carry a colour — none
 * of them means "the scattering colour of the medium", which
 * is what the prototype's fogColor is (it multiplies the
 * throughput at volume events and tints the inscatter). The
 * judgement and its grounds are recorded in
 * PBR_3_INTEGRATION_RECORD.md. */
export const PBR_RENDER_FOG_COLOR_HEX = '#f4f6f9';

/** SSS branch probability while the SSS key is enabled: the
 * prototype's toggle value (its UI switches sss 0 ↔ 0.85). The
 * sheet allocates an enable key + a radius key, so the
 * probability is a renderer constant, not a key. */
export const PBR_RENDER_SSS_PROBABILITY = 0.85;

/** Kernel-ready resolution of the 19 PBR-3 extension keys. */
export interface PbrRenderExtensions {
  /** B4: random-walk SSS branch probability (0 = off). */
  sss: number;
  /** B4: mean free path of the walk (world units). */
  sssRadius: number;
  /** B7: procedural texture mode. */
  texMode: PbrRenderTexMode;
  /** B7: texture cell frequency. */
  texScale: number;
  /** B7: pattern-cell albedo factor (the prototype's texB). */
  texStrength: number;
  /** Phase B unit B: image texture stands (albedo modulation
   *  by a user image; the image itself arrives through the
   *  renderer's setAlbedoImage, never through the config). */
  imageTexture: boolean;
  /** Phase B unit B: image texture UV repeat scale. */
  imageTexScale: number;
  /** Phase B unit C: HDRI environment image stands (the
   *  image itself arrives through the renderer's
   *  setEnvironmentImage, never through the config). */
  envImage: boolean;
  /** Phase B unit D: the mesh sphere emits (Le term plus,
   *  when a light slot is free, registration as a sampled
   *  light). */
  emissive: boolean;
  /** Phase B unit D: emission colour (linear RGB). */
  emissiveColor: [number, number, number];
  /** Phase B unit D: emission intensity (radiance scale). */
  emissiveIntensity: number;
  /** Phase B unit E (#228): the many-lights path stands;
   *  the kernel samples the lights texture instead of this
   *  writer's uniform array. Unit D's registration condition
   *  (in the uniform writer below) reads this flag: while it
   *  stands there is no emissive registration, which is what
   *  keeps the registration invariant. */
  manyLights: boolean;
  /** B2: variance-based adaptive sampling stands. */
  adaptive: boolean;
  /** B2: relative standard-error threshold for more samples. */
  adaptiveTau: number;
  /** B3: à-trous denoise after accumulation. */
  denoise: boolean;
  /** B6: hero-wavelength spectral sampling stands. */
  spectral: boolean;
  /** B6: Cauchy dispersion strength multiplier. */
  dispersion: number;
  /** B7: cryptomatte AOV channels (6 / 7) stand. */
  cryptomatte: boolean;
  /** B8: ReSTIR reservoir direct light stands. */
  restir: boolean;
  /** Unit F: the previous batch's merged record of this
   * pixel joins the merge (temporal reuse). */
  restirTemporal: boolean;
  /** Unit F: the previous batch's merged records of the
   * 4 neighbours join the merge (spatial reuse). */
  restirSpatial: boolean;
  /** (24): BVH geometry path stands (mesh instances via TLAS/BLAS). */
  bvh: boolean;
  bvhMaterials: boolean;
  causticParticles: boolean;
  /** (24): strand curves stand as PT geometry (curve BLAS). */
  strandCurves: boolean;
  /** Phase B unit A: PCG hash sampler stands (default: the LCG sampler). */
  pcgSampler: boolean;
  /** B9: caustic mode ('approx' = the Phase C analytic term). */
  causticMode: PbrRenderCausticMode;
  /** Phase B unit H: denoise model (default 'svgf' = B3). */
  denoiseModel: PbrRenderDenoiseModel;
  /** B9: physical caustic flux scale (prototype calibration). */
  causticScale: number;
  /** B1: light preset that seeds the scene's lights array. */
  lightPreset: PbrRenderLightPreset;
  /** B5: homogeneous fog stands. */
  fogEnabled: boolean;
  /** B5: medium colour (linear RGB). */
  fogColor: [number, number, number];
  /** B5: medium density (extinction coefficient). */
  fogDensity: number;
  /** B5: Henyey-Greenstein anisotropy g. */
  fogAnisotropy: number;
  /** Phase B unit G: the fog density comes from the
   * particle grid density field (heterogeneous medium). */
  fogGrid: boolean;
}

/** Every extension off = the Phase C behaviour. */
export const PBR_RENDER_EXTENSIONS_OFF: PbrRenderExtensions = {
  sss: 0,
  sssRadius: 1.2,
  texMode: 'none',
  texScale: 2,
  imageTexture: false,
  imageTexScale: 1,
  envImage: false,
  emissive: false,
  emissiveColor: [1, 1, 1],
  emissiveIntensity: 1,
  texStrength: 0.35,
  adaptive: false,
  adaptiveTau: 0.03,
  denoise: false,
  spectral: false,
  dispersion: 1,
  cryptomatte: false,
  restir: false,
  restirTemporal: false,
  restirSpatial: false,
  bvh: false,
  bvhMaterials: false,
  causticParticles: false,
  strandCurves: false,
  pcgSampler: false,
  causticMode: 'approx',
  denoiseModel: 'svgf',
  causticScale: 1450,
  lightPreset: 'single',
  fogEnabled: false,
  fogColor: hexToLinearRgb(PBR_RENDER_FOG_COLOR_HEX),
  fogDensity: 0.03,
  fogAnisotropy: 0,
  fogGrid: false,
  manyLights: false,
};

export function normalizePbrTexMode(value: unknown): PbrRenderTexMode {
  return value === 'checker' || value === 'bands' ? value : 'none';
}

export function normalizePbrCausticMode(value: unknown): PbrRenderCausticMode {
  return value === 'physical' || value === 'off' ? value : 'approx';
}

export function normalizePbrLightPreset(value: unknown): PbrRenderLightPreset {
  return value === 'studio' ? value : 'single';
}

/** Resolve the extension keys from a config (clamped to the
 * catalog ranges; unknown enum values fall back to the
 * conventional-behaviour value). */
export function resolvePbrRenderExtensions(config: PbrRenderConfigLike): PbrRenderExtensions {
  return {
    sss: config.gpgpuPbrSssEnabled === true ? PBR_RENDER_SSS_PROBABILITY : 0,
    sssRadius: clamp(config.gpgpuPbrSssRadius ?? 1.2, 0.05, 10),
    texMode: normalizePbrTexMode(config.gpgpuPbrTexMode),
    texScale: clamp(config.gpgpuPbrTexScale ?? 2, 0.1, 20),
    imageTexture: config.gpgpuPbrImageTexture === true,
    imageTexScale: clamp(config.gpgpuPbrImageTextureScale ?? 1, 0.05, 20),
    envImage: config.gpgpuPbrEnvImage === true,
    emissive: config.gpgpuPbrEmissive === true,
    emissiveColor: hexToLinearRgb(config.gpgpuPbrEmissiveColor ?? '#ffffff'),
    emissiveIntensity: clamp(config.gpgpuPbrEmissiveIntensity ?? 1, 0, 8),
    texStrength: clamp(config.gpgpuPbrTexStrength ?? 0.35, 0, 1),
    adaptive: config.gpgpuPbrRenderAdaptive === true,
    adaptiveTau: clamp(config.gpgpuPbrRenderAdaptiveTau ?? 0.03, 0.005, 0.2),
    denoise: config.gpgpuPbrRenderDenoise === true,
    spectral: config.gpgpuPbrRenderSpectral === true,
    dispersion: clamp(config.gpgpuPbrRenderDispersion ?? 1, 0, 3),
    cryptomatte: config.gpgpuPbrRenderCryptomatte === true,
    restir: config.gpgpuPbrRenderRestir === true,
    restirTemporal: config.gpgpuPbrRenderRestirTemporal === true,
    restirSpatial: config.gpgpuPbrRenderRestirSpatial === true,
    bvh: config.gpgpuPbrRenderBvh === true,
    bvhMaterials: config.gpgpuPbrBvhMaterials === true,
    causticParticles: config.gpgpuPbrCausticParticles === true,
    strandCurves: config.gpgpuPbrRenderStrandCurves === true,
    pcgSampler: config.gpgpuPbrPcgSampler === true,
    causticMode: normalizePbrCausticMode(config.gpgpuPbrRenderCausticMode),
    denoiseModel: normalizePbrDenoiseModel(config.gpgpuPbrRenderDenoiseModel),
    causticScale: clamp(config.gpgpuPbrRenderCausticScale ?? 1450, 0, 10000),
    lightPreset: normalizePbrLightPreset(config.gpgpuPbrLightPreset),
    fogEnabled: config.gpgpuPbrFogEnabled === true,
    fogColor: hexToLinearRgb(config.gpgpuPbrFogColor ?? PBR_RENDER_FOG_COLOR_HEX),
    fogDensity: clamp(config.gpgpuPbrFogDensity ?? 0.03, 0, 0.5),
    fogAnisotropy: clamp(config.gpgpuPbrFogAnisotropy ?? 0, -0.95, 0.95),
    fogGrid: config.gpgpuPbrFogGrid === true,
    manyLights: config.gpgpuPbrManyLights === true,
  };
}

/** WGSL value of the texture mode (0 none / 1 checker / 2 bands). */
export function pbrRenderTexModeValue(mode: PbrRenderTexMode): number {
  return mode === 'checker' ? 1 : mode === 'bands' ? 2 : 0;
}

/** WGSL value of the caustic mode (the prototype's numbering:
 * 0 analytic / 1 physical / 2 off). */
export function pbrRenderCausticModeValue(mode: PbrRenderCausticMode): number {
  return mode === 'physical' ? 1 : mode === 'off' ? 2 : 0;
}

/**
 * The lights array for a preset (B1). 'single' is the legacy
 * key light alone (the pre-B1 behaviour); 'studio' adds the
 * prototype's cool fill and warm rim around the same key
 * light. A caller-supplied scene.lights array bypasses the
 * preset (the separate-window editor's data path).
 */
export function pbrRenderLightsForPreset(
  preset: PbrRenderLightPreset,
  keyLight: PbrRenderLight,
): PbrRenderLight[] {
  if (preset === 'studio') {
    return [
      keyLight,
      { pos: [-13, 9.35, 9], col: [0.62, 0.74, 1.0], intensity: 0.85, radius: 2.6 },
      { pos: [2, 20.35, -14], col: [1.0, 0.82, 0.60], intensity: 1.25, radius: 1.2 },
    ];
  }
  return [keyLight];
}

// ── CPU twins of the Phase B kernel statistics ──────────────

/** B2 planner (TS twin of the prototype's computeTargets):
 * per-pixel sample targets from the running mean and the
 * standard error of the mean. Pixels whose relative error
 * exceeds tau ask for more samples; converged pixels keep the
 * current count. The squares buffer's w channel carries the
 * squared luminance sums (the kernel accumulates them). */
export function computePbrAdaptiveTargets(
  sum: Float32Array,
  sq: Float32Array,
  cur: number,
  opts: { tau: number; max: number },
): Uint32Array {
  const n = Math.floor(sum.length / 4);
  const out = new Uint32Array(n);
  const tau = Math.max(0.0001, opts.tau || 0.03);
  const max = Math.max(cur, Math.round(opts.max) || cur);
  for (let i = 0; i < n; i++) {
    const mr = sum[i * 4] / cur;
    const mg = sum[i * 4 + 1] / cur;
    const mb = sum[i * 4 + 2] / cur;
    const lum = 0.2126 * mr + 0.7152 * mg + 0.0722 * mb;
    const vlum = Math.max(0, sq[i * 4 + 3] / cur - lum * lum);
    const se = Math.sqrt(vlum / cur);
    let target = cur;
    if (se > tau * Math.max(lum, 0.01)) {
      target = Math.min(max, Math.ceil(vlum / (tau * tau * Math.max(lum * lum, 0.0001)) || cur));
    }
    out[i] = target;
  }
  return out;
}

/** B6 tint twin: the prototype's CIE 1931 piecewise-Gaussian
 * response of a hero wavelength, normalised by its own green
 * peak so a mid-spectrum path keeps unit energy. */
export function pbrRenderSpecTint(lambda: number): [number, number, number] {
  const g = (mu: number, s1: number, s2: number): number => {
    const d = lambda - mu;
    const s = d < 0 ? s1 : s2;
    return Math.exp((-d * d) / (2 * s * s));
  };
  const x = 1.056 * g(599.8, 37.9, 31.0) + 0.362 * g(442.0, 16.0, 26.7) - 0.065 * g(501.1, 20.4, 26.2);
  const y = 0.821 * g(568.8, 46.9, 40.5) + 0.286 * g(530.9, 16.3, 31.1);
  const z = 1.217 * g(437.0, 11.8, 36.0) + 0.681 * g(459.0, 26.0, 13.8);
  const s = Math.max(y, 1e-4);
  return [x / s, y / s, z / s];
}

/** B5 phase function twin (Henyey-Greenstein). */
export function pbrRenderPhaseHG(cosT: number, g: number): number {
  const d = 1 + g * g - 2 * g * cosT;
  return (1 - g * g) / (4 * Math.PI * Math.pow(Math.max(d, 1e-6), 1.5));
}

/** B7 texture twin: the albedo factor of the procedural
 * pattern at a point (1 = untextured). */
export function pbrRenderTexFactor(
  p: [number, number, number],
  mode: PbrRenderTexMode,
  scale: number,
  strength: number,
): number {
  if (mode === 'none') return 1;
  if (mode === 'bands') {
    const s = Math.sin(p[1] * scale * Math.PI);
    return s > 0 ? 1 : strength;
  }
  const cx = Math.floor(p[0] * scale);
  const cy = Math.floor(p[1] * scale);
  const cz = Math.floor(p[2] * scale);
  const parity = (((cx + cy + cz) % 2) + 2) % 2;
  return parity === 0 ? 1 : strength;
}

/** B7 cryptomatte key twin (the kernel's key derivation):
 * ground 2, mesh sphere 1, a particle = 100 + (centre hash mod
 * 100000), miss 0. The hash reproduces the WGSL u32 arithmetic
 * exactly (Math.imul + unsigned shifts). */
export function pbrRenderCryptoKeyForHit(hit: {
  kind: 'miss' | 'ground' | 'sphere' | 'particle';
  center?: [number, number, number];
}): number {
  if (hit.kind === 'ground') return 2;
  if (hit.kind === 'sphere') return 1;
  if (hit.kind !== 'particle' || !hit.center) return 0;
  const c = hit.center;
  const hx = Math.floor(c[0] * 73856093) >>> 0;
  const hy = Math.floor(c[1] * 19349663) >>> 0;
  const hz = Math.floor(c[2] * 83492791) >>> 0;
  let h = (hx ^ hy ^ hz) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return 100 + (h % 100000);
}

/** Cryptomatte present (AOV 6 / 7), CPU twin of the present
 * shader's crypto branch: a hashed colour of the selected key,
 * weighted by its coverage of the pixel's samples. The crypto
 * accumulation carries (k1, cnt1, k2, cnt2) per pixel. */
export function presentPbrCrypto(
  crypto: Float32Array,
  width: number,
  height: number,
  channel: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const fract = (x: number): number => x - Math.floor(x);
  for (let i = 0; i < width * height; i++) {
    const k1 = crypto[i * 4];
    const c1 = crypto[i * 4 + 1];
    const k2 = crypto[i * 4 + 2];
    const c2 = crypto[i * 4 + 3];
    const key = channel === 7 ? k2 : k1;
    const cov = (channel === 7 ? c2 : c1) / Math.max(c1 + c2, 1);
    out[i * 4] = Math.round(255 * Math.min(1, Math.max(0, fract(key * 0.61803398875) * cov + 0.08)));
    out[i * 4 + 1] = Math.round(255 * Math.min(1, Math.max(0, fract(key * 0.31830988) * cov + 0.08)));
    out[i * 4 + 2] = Math.round(255 * Math.min(1, Math.max(0, fract(key * 0.14112001) * cov + 0.08)));
    out[i * 4 + 3] = 255;
  }
  return out;
}

// ── requiredLimits (storage buffers) ────────────────────────

/** Storage-buffer ceiling the PT renderer asks for (the full
 * Phase B compute form binds 10; the Phase C form binds 5). */
export const PBR_RENDER_STORAGE_BUFFER_LIMIT = 10;

/** The limit actually requested: min(10, adapter maximum). */
export function pbrRenderStorageBufferLimit(adapterMax: number): number {
  const max = Number.isFinite(adapterMax) ? Math.floor(adapterMax) : 0;
  return Math.max(0, Math.min(PBR_RENDER_STORAGE_BUFFER_LIMIT, max));
}

/** Adapter byte limits a device request can raise (the
 * WebGPU limits maxStorageBufferBindingSize / maxBufferSize). */
export interface PbrRenderAdapterByteLimits {
  maxStorageBufferBindingSize: number;
  maxBufferSize: number;
}

/** The WebGPU spec default byte limits. Devices that do not
 * report their negotiated limits (mock devices in tests) read
 * as these values. */
export const PBR_RENDER_DEFAULT_DEVICE_LIMITS: PbrRenderAdapterByteLimits = {
  maxStorageBufferBindingSize: 134217728,
  maxBufferSize: 268435456,
};

/** The requiredLimits object for the renderer's device request.
 * The storage-buffer count stays at the renderer's own ceiling;
 * when the adapter's byte limits are supplied they are requested
 * at the adapter maximum, so the stride-8 guide buffer (32 B per
 * pixel since unit H) and the OIDN tensor buffers stay bindable
 * at large resolutions wherever the adapter supports them.
 * Non-finite adapter values are omitted rather than requested. */
export function pbrRenderRequiredLimits(
  adapterMaxStorageBuffers: number,
  adapterByteLimits?: PbrRenderAdapterByteLimits,
): { maxStorageBuffersPerShaderStage: number; maxStorageBufferBindingSize?: number; maxBufferSize?: number } {
  const out: { maxStorageBuffersPerShaderStage: number; maxStorageBufferBindingSize?: number; maxBufferSize?: number } = {
    maxStorageBuffersPerShaderStage: pbrRenderStorageBufferLimit(adapterMaxStorageBuffers),
  };
  if (adapterByteLimits) {
    if (Number.isFinite(adapterByteLimits.maxStorageBufferBindingSize)) {
      out.maxStorageBufferBindingSize = Math.max(0, Math.floor(adapterByteLimits.maxStorageBufferBindingSize));
    }
    if (Number.isFinite(adapterByteLimits.maxBufferSize)) {
      out.maxBufferSize = Math.max(0, Math.floor(adapterByteLimits.maxBufferSize));
    }
  }
  return out;
}

/** Whether an adapter can bind the trace kernel at all: it
 * bundles PBR_RENDER_STORAGE_BUFFER_LIMIT storage buffers in
 * one stage, so an adapter capped below that (e.g. 8) can
 * never build the pipeline — the branch is made explicit here
 * instead of surfacing as a deep validation error (review
 * PBR-4). */
export function pbrRenderStorageBuffersSupported(adapterMax: number): boolean {
  return Number.isFinite(adapterMax) && Math.floor(adapterMax) >= PBR_RENDER_STORAGE_BUFFER_LIMIT;
}

// ── Scene description ───────────────────────────────────────

type V3 = [number, number, number];

export interface PbrRenderLight {
  pos: V3;
  /** Light colour (linear RGB); white when unspecified (the
   * legacy key light is white). */
  col?: V3;
  intensity: number;
  /** Disc radius sampled for soft shadows (prototype: 1.6). */
  radius: number;
}

export interface PbrRenderCamera {
  pos: V3;
  target: V3;
  /** Focal divisor of the prototype (ndc / focal): 3.1152. */
  focal: number;
  /** Distance the aperture defocuses around (prototype derives
   * it from the camera distance; the caller supplies it). */
  focusDist: number;
}

export interface PbrParticleGrid {
  /** (start, count) per cell, gridDim^3 * 2 entries. */
  cells: Uint32Array;
  /** Particle indices per cell range. */
  entries: Uint32Array;
  /** Particle data for the GPU: (x, y, z, radius) per particle. */
  particleData: Float32Array;
  /** Per-particle speed magnitudes (mask unit 2), aligned
   *  with particleData; absent when the scene's source has
   *  no simulation data. */
  speeds?: Float32Array;
  /** Per-particle ages in seconds (mask unit 2), aligned
   *  with particleData; absent likewise. */
  ages?: Float32Array;
  gridMin: V3;
  gridCell: number;
  gridDim: number;
  count: number;
}

export interface PbrRenderScene {
  material: PbrMaterialParams;
  /** Dielectric transmission (0..1); a renderer parameter, not
   * a product key (see the header). Default 0. */
  transmission: number;
  /** Index of refraction; a renderer parameter. Default 1.5. */
  ior: number;
  light: PbrRenderLight;
  /** All lights of the scene (B1, at most 4 reach the kernel);
   * lights[0] is the key light (= light). Seeded from the
   * light preset by pbrRenderSceneFromConfig; a caller may
   * supply its own array (the separate-window editor's data
   * path). Unspecified = the key light alone. */
  lights?: PbrRenderLight[];
  /** Phase B extension resolution (PBR-3); unspecified = every
   * extension off (the Phase C behaviour). */
  extensions?: PbrRenderExtensions;
  /** PBR-W2 bundle B: the hair material; unspecified = the
   * approved defaults (PBR_HAIR_DEFAULTS). */
  hair?: PbrHairParams;
  /** Environment rotation (radians) of the prototype. */
  envRot: number;
  camera: PbrRenderCamera;
  /** The single-sphere scene ("mesh" mode); null in cloud mode. */
  mesh: { center: V3; radius: number } | null;
  /** The particle cloud ("particles" mode); null in mesh mode. */
  particles: PbrParticleGrid | null;
  /** Mask evaluation (unit 1): per-particle materials,
   *  6 floats per particle (see
   *  lib/gpgpuMaterialLayerMasks.ts). Present only when
   *  the layer document carries an evaluated mask and
   *  the scene has particles; absent = the flat
   *  composition in `material` serves every hit. */
  layerMats?: Float32Array;
  /** AOV selector 0..7 (0..5: Beauty / Diffuse / Specular /
   * Normal / Depth / ID; 6 / 7: cryptomatte first / second key,
   * presented from the crypto accumulation). */
  aov: number;
  /** Cloud rotation (radians) for video frames; 0 for stills. */
  rot: number;
  /** Centre the cloud rotation turns about (the prototype's
   * shell centre). A uniform in the product port — the
   * prototype hardcodes it in the shader (verified review
   * S3 #9). */
  rotCenter: V3;
}

/** The prototype's demonstration scene defaults (mesh mode). */
export const PBR_RENDER_PROTOTYPE_MESH = {
  center: [0, 6.35, 0] as V3,
  radius: 6.2,
};

/** Build a render scene from a product config: the material and
 * the light come from the PBR-1 keys and the Phase T light keys,
 * exactly the parameters the preview material uses (the export
 * difference is the renderer, not the parameters). */
export function pbrRenderSceneFromConfig(
  config: PbrRenderConfigLike & {
    gpgpuLightPosX?: number; gpgpuLightPosY?: number; gpgpuLightPosZ?: number;
    gpgpuLightIntensity?: number; gpgpuLightEnabled?: boolean;
    gpgpuPbrLights?: string;
  },
  overrides: Partial<PbrRenderScene> & { camera: PbrRenderCamera },
): PbrRenderScene {
  const material = resolveLayeredPbrMaterial(config);
  const extensions = resolvePbrRenderExtensions(config);
  const hair = resolvePbrHairParams(config);
  const lightPos: V3 = [
    config.gpgpuLightPosX ?? 0,
    config.gpgpuLightPosY ?? 0,
    config.gpgpuLightPosZ ?? 0,
  ];
  const keyLight: PbrRenderLight = {
    pos: lightPos,
    col: [1, 1, 1],
    // Canonical alignment (lib/gpgpuLightUnits.ts): the legacy
    // light unit stands only when gpgpuLightEnabled === true,
    // and the intensity fallback is 1. An earlier draft treated
    // "unspecified" as enabled with the prototype's 2.2, which
    // diverged from the product's resolution (verified review
    // S3 #10).
    intensity: config.gpgpuLightEnabled === true
      ? (Number.isFinite(config.gpgpuLightIntensity) ? (config.gpgpuLightIntensity as number) : 1)
      : 0,
    radius: 1.6,
  };
  // Custom light array (unit PBR-LIGHT-WINDOW): a document
  // in gpgpuPbrLights that parses to at least one valid
  // light wins over the preset resolution, and its first
  // light takes the key-light seat (the B1 law: lights[0]
  // is the key light). No document — or one whose items all
  // dropped — leaves the preset exactly as before. Broken
  // items are reported by lib/gpgpuPbrLights.ts's parser;
  // the scene consumes only the surviving lights.
  const customLights = parsePbrLightsDocument(config.gpgpuPbrLights).lights;
  const sceneLights: PbrRenderLight[] = customLights.length > 0
    ? customLights
    : pbrRenderLightsForPreset(extensions.lightPreset, keyLight);
  const scene: PbrRenderScene = {
    material,
    transmission: 0,
    ior: 1.5,
    light: sceneLights[0],
    lights: sceneLights,
    extensions,
    hair,
    envRot: 0.6,
    mesh: { center: [...PBR_RENDER_PROTOTYPE_MESH.center] as V3, radius: PBR_RENDER_PROTOTYPE_MESH.radius },
    particles: null,
    aov: 0,
    rot: 0,
    rotCenter: [...PBR_RENDER_PROTOTYPE_MESH.center] as V3,
    ...overrides,
    // camera / material stay as resolved above unless explicitly replaced.
    ...(overrides.material ? { material: overrides.material } : {}),
  };
  // A caller-supplied lights array re-seats the key light
  // (lights[0]) unless the key light itself was also replaced.
  if (overrides.lights && overrides.lights.length > 0 && !overrides.light) {
    scene.light = overrides.lights[0];
  }
  // Mask evaluation (unit 1): per-particle materials for a
  // masked layer document over a particle scene. A caller
  // that replaces the material wholesale opts out of the
  // document's masks as well.
  if (scene.particles && !overrides.material) {
    const parts = resolveLayeredPbrMaterialParts(config);
    const layerMats = computeParticleLayerMaterials(parts.base, parts.layers, scene.particles);
    if (layerMats) scene.layerMats = layerMats;
  }
  return scene;
}

// ── Particle grid (TS twin of the prototype's buildGrid) ────

/**
 * Uniform grid over a particle cloud: each particle is
 * registered in every cell its bounding box overlaps. The ray
 * traversal (WGSL kaloPtGridHit) walks the grid with a DDA —
 * no stack, bounded loop (the prototype's BVH spilled its local
 * stack array on the Metal backend and hung; see webgpu.html).
 *
 * With gridMin / gridCell / gridDim given, the layout is exactly
 * the prototype's for the same cloud; without them the bounds
 * are derived from the cloud (cell = one particle diameter).
 * Two derived-bounds guards (verified review S3 #8): if the
 * cloud spans more than 64 cells per axis, the cells widen so
 * the whole cloud stays inside the traversal range (clamping
 * the dimension alone would clip the outer particles out of
 * every ray), and an empty cloud yields a finite degenerate
 * grid instead of Infinity bounds.
 */
export function buildPbrParticleGrid(
  centers: Float32Array,
  radius: number,
  opts?: {
    gridMin?: V3; gridCell?: number; gridDim?: number;
    /** Mask unit 2: per-particle speed magnitudes / ages,
     *  aligned with centers. Arrays shorter than the
     *  particle count are ignored. */
    speeds?: Float32Array; ages?: Float32Array;
  },
): PbrParticleGrid {
  const count = Math.floor(centers.length / 3);
  const r = Math.max(radius, 1e-6);
  let gridMin: V3;
  let gridCell: number;
  let gridDim: number;
  if (opts?.gridMin && opts?.gridCell && opts?.gridDim) {
    gridMin = [...opts.gridMin] as V3;
    gridCell = opts.gridCell;
    gridDim = opts.gridDim;
  } else if (count === 0) {
    gridMin = [0, 0, 0];
    gridCell = 0.4;
    gridDim = 1;
  } else {
    const lo: V3 = [Infinity, Infinity, Infinity];
    const hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
      for (let a = 0; a < 3; a++) {
        const v = centers[i * 3 + a];
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
      }
    }
    const extent: V3 = [
      (hi[0] + r) - (lo[0] - r),
      (hi[1] + r) - (lo[1] - r),
      (hi[2] + r) - (lo[2] - r),
    ];
    gridCell = 2 * r;
    let needed = 1;
    for (let a = 0; a < 3; a++) needed = Math.max(needed, Math.ceil(extent[a] / gridCell));
    if (needed > 64) {
      gridCell = Math.max(extent[0], extent[1], extent[2]) / 64;
      needed = 1;
      for (let a = 0; a < 3; a++) needed = Math.max(needed, Math.ceil(extent[a] / gridCell));
    }
    gridDim = Math.max(1, Math.min(64, needed));
    gridMin = [lo[0] - r, lo[1] - r, lo[2] - r];
  }
  const cellOf = (v: number, a: number): number =>
    Math.max(0, Math.min(gridDim - 1, Math.floor((v - gridMin[a]) / gridCell)));
  const counts = new Uint32Array(gridDim * gridDim * gridDim);
  const ranges: Array<[[number, number, number], [number, number, number]]> = [];
  for (let i = 0; i < count; i++) {
    const c: V3 = [centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2]];
    const lo: [number, number, number] = [cellOf(c[0] - r, 0), cellOf(c[1] - r, 1), cellOf(c[2] - r, 2)];
    const hi: [number, number, number] = [cellOf(c[0] + r, 0), cellOf(c[1] + r, 1), cellOf(c[2] + r, 2)];
    ranges.push([lo, hi]);
    for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++)
      counts[(z * gridDim + y) * gridDim + x]++;
  }
  const starts = new Uint32Array(counts.length);
  let sum = 0;
  for (let i = 0; i < counts.length; i++) { starts[i] = sum; sum += counts[i]; }
  const entries = new Uint32Array(sum);
  const cursor = starts.slice();
  for (let i = 0; i < count; i++) {
    const [lo, hi] = ranges[i];
    for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) {
      const ci = (z * gridDim + y) * gridDim + x;
      entries[cursor[ci]++] = i;
    }
  }
  const cells = new Uint32Array(counts.length * 2);
  for (let i = 0; i < counts.length; i++) { cells[i * 2] = starts[i]; cells[i * 2 + 1] = counts[i]; }
  const particleData = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    particleData[i * 4] = centers[i * 3];
    particleData[i * 4 + 1] = centers[i * 3 + 1];
    particleData[i * 4 + 2] = centers[i * 3 + 2];
    particleData[i * 4 + 3] = r;
  }
  const grid: PbrParticleGrid = { cells, entries, particleData, gridMin, gridCell, gridDim, count };
  if (opts?.speeds && opts.speeds.length >= count) grid.speeds = opts.speeds;
  if (opts?.ages && opts.ages.length >= count) grid.ages = opts.ages;
  return grid;
}

/** Extract particle centres (xyz) from a diagnostic position
 * array (RGBA per particle: x, y, z, age) — the supply route
 * from the product's WebGPU diagnostic snapshot / bake data. */
export function pbrParticlesFromDiagPositions(positions: Float32Array): Float32Array {
  const count = Math.floor(positions.length / 4);
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    out[i * 3] = positions[i * 4];
    out[i * 3 + 1] = positions[i * 4 + 1];
    out[i * 3 + 2] = positions[i * 4 + 2];
  }
  return out;
}

/** The prototype's particle cloud placement (6,000 Fibonacci-
 * sphere points on the R=6.2 shell) — kept as the reference
 * cloud for tests and for a self-contained export scene. */
export function pbrPrototypeCloudCenters(count = 6000): Float32Array {
  const SHELL_C: V3 = [0, 6.35, 0];
  const SHELL_R = 6.2;
  const out = new Float32Array(count * 3);
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / Math.max(count - 1, 1)) * 2;
    const r = Math.sqrt(Math.max(1 - y * y, 0));
    const t = ga * i;
    out[i * 3] = Math.cos(t) * r * SHELL_R + SHELL_C[0];
    out[i * 3 + 1] = y * SHELL_R + SHELL_C[1];
    out[i * 3 + 2] = Math.sin(t) * r * SHELL_R + SHELL_C[2];
  }
  return out;
}

// ── Uniform block (TS twin of the WGSL struct layout) ───────

/** Byte size of the KaloPtU uniform struct (512, 16-aligned):
 * the Phase C block occupies bytes 0..255 unchanged (sampleStart
 * stays at byte 160); the Phase B block appends at byte 256 and
 * the PBR-W2 bundle A block (sheen / anisotropy / iridescence)
 * appends at byte 480; the PBR-1 material block (specularLevel /
 * clearcoat / clearcoatRoughness / subsurface) appends at byte 624. */
export const PBR_RENDER_UNIFORM_SIZE = 640;

/** Byte offset of the photonTotal field inside the uniform
 * block (the renderer patches it per photon batch). */
export const PBR_RENDER_PHOTON_TOTAL_OFFSET = 444;
/** Byte offset of the restirGen word (the reused pad1 slot,
 * index 57) in the uniform block; the renderers patch it per
 * scene like the photon total. Unit F (#285 rev2, 2026-12-16):
 * no new uniform bytes — float 115 (the padB2 slot) carries
 * the spatial reuse flag, float 127 (the padW2A slot) the
 * temporal reuse flag, and pad1 carries the generation. (F's
 * original design put both flags at floats 114 / 115; float
 * 114 has carried unit E's manyLights flag since #228, so the
 * temporal flag moved to the free padW2A slot.) */
export const PBR_RENDER_RESTIR_GEN_OFFSET = 228;

/** Unit F: FNV-1a signature of a built uniform block, used
 * to detect scene changes for the record generation counter.
 * The words that change per batch or per renderer patch are
 * excluded: sampleStart (index 40), restirGen itself (57),
 * the photon total (float 111) and the BVH flag words
 * (128 / 129, patched after the build; BVH installs advance
 * the generation through their own setters instead). */
export function pbrRestirSceneSignature(buf: ArrayBuffer): number {
  const u = new Uint32Array(buf);
  let h = 0x811c9dc5;
  for (let i = 0; i < u.length; i++) {
    if (i === 40 || i === 57 || i === 111 || i === 128 || i === 129) continue;
    h ^= u[i] >>> 0;
    h = Math.imul(h, 0x01000193);
    h ^= h >>> 13;
  }
  return h >>> 0;
}
/** (24): byte offset of the BVH flag words (bvhMode, strandCurves) in the uniform. */
export const PBR_RENDER_BVH_FLAGS_OFFSET = 512;

/** PBR-W2 bundle B: the hair material of a scene (Chiang 2016
 * far field, melanin form). Tilt is stored in radians here;
 * the config key carries degrees. IOR is fixed at 1.55 (the
 * approved sheet keeps it out of the key set). */
export interface PbrHairParams {
  roughness: number;
  melanin: number;
  pheomelanin: number;
  tilt: number;
}

export const PBR_HAIR_DEFAULTS: PbrHairParams = {
  roughness: 0.3,
  melanin: 0.6,
  pheomelanin: 0.0,
  tilt: -2 * Math.PI / 180,
};

export function resolvePbrHairParams(config: PbrRenderConfigLike): PbrHairParams {
  const num = (v: number | undefined, d: number): number =>
    (Number.isFinite(v) ? (v as number) : d);
  return {
    roughness: num(config.gpgpuHairRoughness, PBR_HAIR_DEFAULTS.roughness),
    melanin: num(config.gpgpuHairMelanin, PBR_HAIR_DEFAULTS.melanin),
    pheomelanin: num(config.gpgpuHairPheomelanin, PBR_HAIR_DEFAULTS.pheomelanin),
    tilt: num(config.gpgpuHairTilt, -2) * Math.PI / 180,
  };
}

/** Phase B unit G: resolution of the fog density field. */
export const PBR_FOG_GRID_DIM = 32;

/** IEEE 754 half-precision encoding of a finite float. */
export function pbrFloatToHalfBits(v: number): number {
  if (!Number.isFinite(v)) return v > 0 ? 0x7c00 : 0xfc00;
  const f = new Float32Array(1);
  const u = new Uint32Array(f.buffer);
  f[0] = v;
  const x = u[0];
  const sign = (x >> 16) & 0x8000;
  const exp = ((x >> 23) & 0xff) - 112;
  const frac = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const m = frac | 0x800000;
    const shift = 14 - exp;
    let half = sign | (m >> shift);
    if ((m >> (shift - 1)) & 1 && ((m & ((1 << shift) - 1)) !== 0 || (half & 1) !== 0)) half += 1;
    return half;
  }
  if (exp >= 31) return sign | 0x7c00;
  let half = sign | (exp << 10) | (frac >> 13);
  if ((frac >> 12) & 1 && ((frac & 0xfff) !== 0 || (half & 1) !== 0)) half += 1;
  return half;
}

/** Phase B unit G: build the normalized fog density field
 * from the particle grid: every particle is splatted with
 * trilinear weights into a 32^3 field over the grid box, the
 * field is normalized by its maximum (so the shader's local
 * extinction is fogDensity * field, with fogDensity as the
 * majorant), and the result is half-float encoded for an
 * r16float texture_3d. Returns null for an empty grid. */
export function buildPbrFogDensityField(grid: PbrParticleGrid | null): Uint16Array | null {
  if (!grid || grid.gridDim <= 0) return null;
  const dim = PBR_FOG_GRID_DIM;
  const field = new Float32Array(dim * dim * dim);
  const span = grid.gridCell * grid.gridDim;
  if (!(span > 0)) return null;
  const count = Math.floor(grid.particleData.length / 4);
  const at = (x: number, y: number, z: number): number => (z * dim + y) * dim + x;
  for (let i = 0; i < count; i++) {
    const fx = ((grid.particleData[i * 4] - grid.gridMin[0]) / span) * dim - 0.5;
    const fy = ((grid.particleData[i * 4 + 1] - grid.gridMin[1]) / span) * dim - 0.5;
    const fz = ((grid.particleData[i * 4 + 2] - grid.gridMin[2]) / span) * dim - 0.5;
    const bx = Math.min(Math.max(Math.floor(fx), 0), dim - 2);
    const by = Math.min(Math.max(Math.floor(fy), 0), dim - 2);
    const bz = Math.min(Math.max(Math.floor(fz), 0), dim - 2);
    const wx = Math.min(Math.max(fx - bx, 0), 1);
    const wy = Math.min(Math.max(fy - by, 0), 1);
    const wz = Math.min(Math.max(fz - bz, 0), 1);
    for (let dz = 0; dz <= 1; dz++) {
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          const w = (dx ? wx : 1 - wx) * (dy ? wy : 1 - wy) * (dz ? wz : 1 - wz);
          field[at(bx + dx, by + dy, bz + dz)] += w;
        }
      }
    }
  }
  let max = 0;
  for (let i = 0; i < field.length; i++) if (field[i] > max) max = field[i];
  const out = new Uint16Array(dim * dim * dim);
  if (max > 0) {
    for (let i = 0; i < field.length; i++) out[i] = pbrFloatToHalfBits(field[i] / max);
  }
  return out;
}

/** The fog occlusion volume in particle mode (B5): the grid's
 * bounding sphere — the product adaptation of the prototype's
 * fixed shell sphere (see the header). In mesh mode the kernel
 * tests the mesh sphere itself and this returns radius 0. */
export function pbrRenderFogVolume(grid: PbrParticleGrid | null): { center: V3; radius: number } {
  if (!grid || grid.gridDim <= 0) return { center: [0, 0, 0], radius: 0 };
  const span = grid.gridCell * grid.gridDim;
  return {
    center: [
      grid.gridMin[0] + span / 2,
      grid.gridMin[1] + span / 2,
      grid.gridMin[2] + span / 2,
    ],
    radius: (span * Math.sqrt(3)) / 2,
  };
}

/**
 * Build the uniform block for one accumulation batch. The
 * layout mirrors struct KaloPtU in PBR_RENDER_COMPUTE_WGSL
 * field for field (vec3f slots are 16-byte aligned; the scalar
 * after a vec3f packs at +12). The dedicated test pins every
 * offset used here.
 */
export function buildPbrRenderUniformData(
  scene: PbrRenderScene,
  params: PbrRenderParams,
  sampleStart: number,
  resX: number,
  resY: number,
): ArrayBuffer {
  const buf = new ArrayBuffer(PBR_RENDER_UNIFORM_SIZE);
  const f = new Float32Array(buf);
  const u = new Uint32Array(buf);
  const cam = scene.camera;
  const tgt = cam.target;
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
  ];
  const norm = (a: V3): V3 => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
  };
  const fwd = norm(sub(tgt, cam.pos));
  // Reference axis: world Y degenerates when the camera looks
  // straight up / down (cross = 0, and the norm fallback would
  // come back parallel to fwd, collapsing up to zero) — switch
  // to X near the poles (verified review S3 #7).
  const refUp: V3 = Math.abs(fwd[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const right = norm(cross(fwd, refUp));
  const up = cross(right, fwd);
  const lp = scene.light.pos;
  const sun = norm(lp);
  const put3 = (off: number, v: V3): void => { f[off] = v[0]; f[off + 1] = v[1]; f[off + 2] = v[2]; f[off + 3] = 0; };
  put3(0, cam.pos); put3(4, fwd); put3(8, right); put3(12, up); put3(16, lp); put3(20, sun);
  const m = scene.material;
  f[24] = m.baseColor[0]; f[25] = m.baseColor[1]; f[26] = m.baseColor[2]; f[27] = m.metallic;
  f[28] = m.roughness; f[29] = m.envIntensity; f[30] = scene.light.intensity; f[31] = scene.transmission;
  // S3 #10 remainder (rebuilt, #196): a non-positive or
  // non-finite ior would divide by zero (or flip sign) in the
  // kernel's 1.0 / ior terms, so fall back to the physical
  // default 1.5. The check runs on the value as stored in
  // float32: a finite double such as 1e39 still becomes
  // Infinity in the f32 slot, so the double itself is not
  // what has to be tested. The claim covers only the u.ior
  // written here (f[32]); ior uses outside this choke point
  // (e.g. iridescenceIor at f[125]) are not covered by this
  // unit's claim and are a separate unit's scope.
  const iorF32 = Math.fround(scene.ior);
  f[32] = (Number.isFinite(iorF32) && iorF32 > 0) ? scene.ior : 1.5;
  f[33] = params.quality; f[34] = scene.envRot; f[35] = params.bounces;
  f[36] = params.aperture; f[37] = cam.focusDist; f[38] = scene.particles ? 1 : 0;
  f[39] = scene.particles ? scene.particles.particleData[3] ?? 0.2 : 0.2;
  u[40] = sampleStart >>> 0; u[41] = resX >>> 0; u[42] = resY >>> 0; u[43] = clamp(Math.round(scene.aov), 0, 7);
  f[44] = scene.rot; f[45] = scene.light.radius; f[46] = cam.focal > 0 ? cam.focal : 3.1152;
  const mesh = scene.mesh ?? { center: PBR_RENDER_PROTOTYPE_MESH.center, radius: PBR_RENDER_PROTOTYPE_MESH.radius };
  put3(48, mesh.center); f[51] = mesh.radius;
  const grid = scene.particles;
  put3(52, grid ? grid.gridMin : ([0, 0, 0] as V3));
  f[55] = grid ? grid.gridCell : 0.4;
  u[56] = grid ? grid.gridDim : 32;
  put3(60, scene.rotCenter ?? PBR_RENDER_PROTOTYPE_MESH.center);
  // Phase B block (bytes 256..479): the lights array (struct
  // stride 32 bytes = 8 floats: pos xyz, intensity, col rgb,
  // radius), then the extension scalars in struct order.
  const ext = scene.extensions ?? PBR_RENDER_EXTENSIONS_OFF;
  const lightCap = ext.manyLights ? PBR_MANY_LIGHTS_MAX : 4;
  const lights = (scene.lights && scene.lights.length > 0 ? scene.lights : [scene.light]).slice(0, lightCap);
  // Phase B unit D: an emissive mesh sphere also stands in
  // the light list as a sampled light when a slot is free
  // (the placement sheet's decision: a full list leaves the
  // Le term only, existing lights are never displaced).
  // The registration stands only while the registered light
  // takes part through the delivery path the kernel actually
  // samples: this writer's array is that path, but under the
  // many-lights path (unit E, #228) the kernel samples the
  // lights texture, which this registration does not reach,
  // so there is no registration (and no registered flag)
  // there. The diffuse-continuation Le weight (0.5) presumes
  // a participating registered light; this condition is what
  // keeps that invariant.
  let emissiveRegistered = false;
  if (ext.emissive && ext.manyLights !== true && lights.length < lightCap) {
    lights.push({
      pos: mesh.center,
      col: ext.emissiveColor,
      intensity: ext.emissiveIntensity,
      radius: mesh.radius,
    });
    emissiveRegistered = true;
  }
  for (let i = 0; i < 4; i++) {
    const lg = lights[Math.min(i, lights.length - 1)];
    const base = 64 + i * 8;
    f[base] = lg.pos[0]; f[base + 1] = lg.pos[1]; f[base + 2] = lg.pos[2];
    f[base + 3] = lg.intensity;
    const col = lg.col ?? [1, 1, 1];
    f[base + 4] = col[0]; f[base + 5] = col[1]; f[base + 6] = col[2];
    f[base + 7] = lg.radius;
  }
  u[96] = lights.length;
  u[97] = ext.adaptive ? 1 : 0;
  u[98] = ext.spectral ? 1 : 0;
  f[99] = ext.dispersion;
  f[100] = ext.fogColor[0]; f[101] = ext.fogColor[1]; f[102] = ext.fogColor[2];
  f[103] = ext.fogEnabled ? ext.fogDensity : 0;
  f[104] = ext.fogAnisotropy;
  u[105] = ext.restir ? 1 : 0;
  u[106] = pbrRenderCausticModeValue(ext.causticMode);
  u[107] = pbrRenderTexModeValue(ext.texMode);
  f[108] = ext.texScale;
  f[109] = ext.texStrength;
  f[110] = ext.causticScale;
  f[111] = 0; // photonTotal: patched by the renderer per photon batch
  f[112] = ext.sss;
  f[113] = ext.sssRadius;
  f[114] = ext.manyLights ? 1 : 0; f[115] = ext.restirSpatial ? 1 : 0;
  const vol = pbrRenderFogVolume(grid);
  f[116] = vol.center[0]; f[117] = vol.center[1]; f[118] = vol.center[2];
  f[119] = vol.radius;
  // PBR-W2 bundle A block (bytes 480..511): the wave-2 material
  // lobes from the scene material, in struct order; the last
  // float carries unit F's temporal reuse flag (#285 rev2:
  // the padW2A slot, free in both struct declarations).
  f[120] = m.sheen; f[121] = m.sheenRoughness;
  f[122] = m.anisotropy; f[123] = m.anisotropyRotation;
  f[124] = m.iridescence;
  // #277 (FIX-PBR-IOR-OUTSIDE-CHOKEPOINT): guard the
  // iridescence IOR at its f32 write, in the same form as
  // the #196 guard for f[32] (u.ior): judge the value AS
  // STORED in f32 (Math.fround) and fall back to the
  // material default 1.3 when it is not finite and
  // positive. The authoring path clamps this value to
  // [1, 3] (gpgpuPbrMaterial), but a directly built scene
  // bypasses that clamp, and the shader-side
  // max(u.iridescenceIor, 1.0) cannot repair Infinity
  // (a finite f64 such as 1e39 overflows f32) or NaN.
  // This unit's claim is limited to u.iridescenceIor as
  // written into f[125].
  const iridIorF32 = Math.fround(m.iridescenceIor);
  f[125] = (Number.isFinite(iridIorF32) && iridIorF32 > 0) ? m.iridescenceIor : 1.3;
  f[126] = m.iridescenceThickness; f[127] = ext.restirTemporal ? 1 : 0;
  // PBR-W2 bundle B block (bytes 528..543): the hair material
  // from the scene, in struct order. Floats 128..131 stay zero
  // here; the renderer patches the (24) BVH flags there.
  const hair = scene.hair ?? PBR_HAIR_DEFAULTS;
  f[132] = hair.roughness; f[133] = hair.melanin;
  f[134] = hair.pheomelanin; f[135] = hair.tilt;
  // Mask evaluation block (bytes 544..559): the switch the
  // kernel reads before touching the per-particle material
  // texture (binding 17).
  u[136] = scene.layerMats ? 1 : 0;
  // Phase B unit A: the sampler switch rides the mask block's
  // first padding float (struct field samplerPcg).
  f[137] = scene.extensions?.pcgSampler ? 1 : 0;
  // Phase B unit H: the OIDN albedo-guide gate rides the mask
  // block's second padding float (struct field oidnGuides).
  f[138] = scene.extensions?.denoiseModel === 'oidn' ? 1 : 0;
  // Phase B unit B: the image texture scale rides the BVH
  // row's spare float (byte 524), the stand flag the mask
  // block's last spare float (byte 556).
  f[131] = ext.imageTexture ? ext.imageTexScale : 0;
  f[139] = ext.imageTexture ? 1 : 0;
  // Phase B unit C: the HDRI environment switch rides the
  // BVH row's first spare float (byte 520).
  f[130] = ext.envImage ? 1 : 0;
  // Phase B unit D block (bytes 560..591): the emissive
  // colour / intensity / stand / registered flag.
  f[140] = ext.emissiveColor[0]; f[141] = ext.emissiveColor[1]; f[142] = ext.emissiveColor[2];
  f[143] = ext.emissiveIntensity;
  u[144] = ext.emissive ? 1 : 0;
  u[145] = emissiveRegistered ? 1 : 0;
  f[146] = 0; f[147] = 0;
  // Phase B unit G block (bytes 592..623): the fog grid
  // flag, alignment padding, the grid box (min + span).
  f[148] = ext.fogGrid && grid ? 1 : 0;
  // Phase B unit I: the actual particle count rides the
  // G block's first padding float (struct field
  // causticParticleCount), taken from the scene's grid
  // (0 when the scene has no particles). The photon kernel
  // gates its particle-caster branch on this count, never
  // on the particle buffer's length: an empty scene
  // installs a one-element stand-in buffer, and the
  // stand-in's zeroed entry would otherwise replace the
  // mesh caster (centre at the origin, radius 0).
  f[149] = scene.particles ? scene.particles.count : 0;
  f[150] = ext.bvhMaterials ? 1 : 0; f[151] = ext.causticParticles ? 1 : 0;
  put3(152, grid ? grid.gridMin : ([0, 0, 0] as V3));
  f[155] = grid ? grid.gridCell * grid.gridDim : 0;
  // PBR-1 material block (bytes 624..639): the specular /
  // clearcoat / subsurface scalars of the scene material, in
  // struct order. The specularLevel transfer carries the
  // material default fallback (0.5, the resolvePbrMaterial
  // default): a hand-built scene whose material omits the
  // field lands on 0.5 instead of undefined -> NaN
  // (FIX-PBR-SPECULARLEVEL-GL-FIXED, #278; the form mirrors
  // FIX-R2-PBR-PRESENTGUARD (#196), finding 3).
  f[156] = m.specularLevel ?? 0.5; f[157] = m.clearcoat;
  f[158] = m.clearcoatRoughness; f[159] = m.subsurface;
  return buf;
}

/** Phase B unit E: the many-lights cap and the lights data
 * texture packing. The texture carries the SAME list the
 * uniform writer resolves (document/preset list, capped, with
 * the unit D emissive registration applied under the same
 * rule), two texels per light: A = (pos xyz, intensity),
 * B = (col rgb, radius). 512 texels wide = 256 lights. */
export const PBR_MANY_LIGHTS_MAX = 256;

export function packPbrLightsTextureData(scene: PbrRenderScene): Float32Array {
  const ext = scene.extensions ?? PBR_RENDER_EXTENSIONS_OFF;
  const cap = ext.manyLights ? PBR_MANY_LIGHTS_MAX : 4;
  const lights = (scene.lights && scene.lights.length > 0 ? scene.lights : [scene.light]).slice(0, cap);
  if (ext.emissive && ext.manyLights !== true && lights.length < cap) {
    const mesh = scene.mesh ?? { center: PBR_RENDER_PROTOTYPE_MESH.center, radius: PBR_RENDER_PROTOTYPE_MESH.radius };
    lights.push({ pos: mesh.center, col: ext.emissiveColor, intensity: ext.emissiveIntensity, radius: mesh.radius });
  }
  const data = new Float32Array(512 * 4);
  for (let i = 0; i < lights.length; i++) {
    const lg = lights[i];
    const o = i * 8;
    data[o] = lg.pos[0]; data[o + 1] = lg.pos[1]; data[o + 2] = lg.pos[2]; data[o + 3] = lg.intensity;
    const col = lg.col ?? [1, 1, 1];
    data[o + 4] = col[0]; data[o + 5] = col[1]; data[o + 6] = col[2]; data[o + 7] = lg.radius;
  }
  return data;
}

/** Resolution guard for renderer creation: both axes are
 * floored and clamped to at least 1 (a 0 axis would underflow
 * the present shader's resX-1u / resY-1u — verified review
 * S3 #10, host side). */
export function pbrRenderClampResolution(resX: number, resY: number): { resX: number; resY: number } {
  const c = (v: number): number => Math.max(1, Math.floor(Number.isFinite(v) ? v : 1));
  return { resX: c(resX), resY: c(resY) };
}

// ── Present tone map (TS twin) + video plan ─────────────────

/** ACES filmic approximation of the present shader (one channel). */
export function pbrRenderAces(x: number): number {
  const v = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return Math.max(0, Math.min(1, v));
}

/** Present conversion of one linear channel (ACES + gamma 1/2.2). */
export function pbrRenderPresentChannel(linear: number): number {
  return Math.pow(pbrRenderAces(Math.max(linear, 0)), 0.4545);
}

export interface PbrVideoFramePass { rotation: number; samples: number }
export interface PbrVideoFrame { rotation: number; passes: PbrVideoFramePass[] }

/**
 * The pure plan of the prototype's video render: `frames`
 * frames, the cloud rotates a quarter turn in total, and with
 * motion blur each frame adds a 4-sample pass half a step
 * earlier — 12 + 4 samples in one linear accumulation give
 * exactly the 0.75 / 0.25 mix of the two means.
 */
export function planPbrVideoFrames(
  frames: number,
  samplesPerFrame: number,
  motionBlur: boolean,
): PbrVideoFrame[] {
  const n = Math.max(1, Math.floor(frames));
  const per = Math.max(4, Math.floor(samplesPerFrame));
  const step = (Math.PI * 2 / n) * 0.25;
  const out: PbrVideoFrame[] = [];
  for (let fr = 0; fr < n; fr++) {
    const th = fr * step;
    const passes: PbrVideoFramePass[] = [{ rotation: th, samples: per }];
    if (motionBlur) passes.push({ rotation: th - step / 2, samples: 4 });
    out.push({ rotation: th, passes });
  }
  return out;
}

// ── WGSL: the PT compute kernel (Phase C + Phase B form) ────
//
// Ported from the prototype's WGSL_PT (see the header). Storage
// bindings: 0 uniform, 1 accum (float sums + counts), 2 parts,
// 3 cells, 4 entries, 5 aovAcc, and the Phase B set — 6 sqAcc
// (squared sums for B2), 7 targets (B2 per-pixel targets),
// 8 guideAcc (B3 first-hit normal + depth), 9 cryptoAcc (B7
// top-2 keys + counts), 10 causticGrid (B9 photon grid, read
// here, written by the photon kernel). The environment
// functions are the PT path's own (kaloPt prefix): the PT
// environment carries the envRot rotation that PBR-1's raster
// chunks do not, and the two families must never double-define
// a name in one module.

export const PBR_RENDER_COMPUTE_WGSL = /* wgsl */ `
struct KaloPtLight { pos: vec3f, intensity: f32, col: vec3f, radius: f32 };
struct KaloPtU {
  camPosW: vec3f, camFwd: vec3f, camRight: vec3f, camUp: vec3f,
  lightPosW: vec3f, sunDir: vec3f,
  baseColor: vec3f, metallic: f32,
  roughness: f32, envIntensity: f32, lightIntensity: f32, transmission: f32,
  ior: f32, quality: f32, envRot: f32, bounces: f32,
  aperture: f32, focusDist: f32, mode: f32, pRadius: f32,
  sampleStart: u32, resX: u32, resY: u32, aov: u32,
  rot: f32, lightRadius: f32, focal: f32, padF: f32, meshCenter: vec3f, meshRadius: f32,
  gridMin: vec3f, gridCell: f32,
  gridDim: u32, restirGen: u32, pad2: u32, pad3: u32,
  rotCenter: vec3f, padR: f32,
  // Phase B block (PBR-3), bytes 256..479.
  lights: array<KaloPtLight, 4>,
  lightCount: u32, adapt: u32, spectral: u32, specDisp: f32,
  fogColor: vec3f, fogDensity: f32,
  fogG: f32, restir: u32, causticMode: u32, texMode: u32,
  texScale: f32, texB: f32, causticScale: f32, photonTotal: f32,
  sss: f32, sssRadius: f32, manyLights: f32, restirSpatial: f32,
  volCenter: vec3f, volRadius: f32,
  sheen: f32, sheenRoughness: f32, anisotropy: f32, anisotropyRotation: f32,
  iridescence: f32, iridescenceIor: f32, iridescenceThickness: f32, restirTemporal: f32,
  // (24) block (bytes 512..527): BVH path flags, patched by the
  // renderer per scene (extension on AND data installed).
  bvhMode: u32, strandCurves: u32, envImage: f32, texImageScale: f32,
  hairRough: f32, hairMelanin: f32, hairPheo: f32, hairTilt: f32,
  // Mask evaluation (unit 1) block (bytes 544..559).
  layerMask: u32, samplerPcg: f32, oidnGuides: f32, texImage: f32,
  // Phase B unit D block (bytes 560..591).
  emissiveCol: vec3f, emissiveIntensity: f32,
  emissive: u32, emissiveReg: u32, padD1: f32, padD2: f32,
  // Phase B unit G block (bytes 592..623).
  fogGrid: f32, causticParticleCount: f32, bvhMaterials: f32, causticParticles: f32,
  fogBoxMin: vec3f, fogBoxSpan: f32,
  specularLevel: f32, clearcoat: f32, clearcoatRoughness: f32, subsurface: f32,
};
@group(0) @binding(0) var<uniform> u: KaloPtU;
@group(0) @binding(1) var<storage, read_write> accum: array<f32>;
@group(0) @binding(2) var<storage, read> parts: array<vec4f>;
@group(0) @binding(3) var<storage, read> cells: array<vec2u>;
@group(0) @binding(4) var<storage, read> entries: array<u32>;
@group(0) @binding(5) var<storage, read_write> aovAcc: array<f32>;
@group(0) @binding(6) var<storage, read_write> sqAcc: array<f32>;
@group(0) @binding(7) var<storage, read> targets: array<u32>;
@group(0) @binding(8) var<storage, read_write> guideAcc: array<f32>;
@group(0) @binding(9) var<storage, read_write> cryptoAcc: array<f32>;
@group(0) @binding(10) var<storage, read> causticGrid: array<u32>;
// ---- (24): two-level BVH (TLAS over instances, BLAS over
// triangles) plus a curve BLAS (capsule segments, leaf type 3).
// Texture-resident packing as in gpgpuPbrBvh.ts. The traversal
// is the prototype's form (fixed local stacks, guarded loops).
@group(0) @binding(11) var bvhNodes: texture_2d<f32>;
@group(0) @binding(12) var bvhTris: texture_2d<f32>;
@group(0) @binding(13) var bvhTop: texture_2d<f32>;
@group(0) @binding(14) var bvhInst: texture_2d<f32>;
@group(0) @binding(15) var bvhCurves: texture_2d<f32>;
@group(0) @binding(16) var bvhCurveNodes: texture_2d<f32>;
// Mask evaluation (unit 1): per-particle materials, two
// texels per particle (1024 texels per row): texel 0 =
// (baseColor rgb, metallic), texel 1 = (roughness,
// envIntensity, 0, 0). Bound always; read only when
// u.layerMask == 1.
@group(0) @binding(17) var layerMats: texture_2d<f32>;
@group(0) @binding(18) var albedoTex: texture_2d<f32>;
@group(0) @binding(19) var albedoSampler: sampler;
// Phase B unit C: the HDRI environment image (equirect,
// rgba16float, host-built box mip chain). Bound always;
// read only when u.envImage stands.
@group(0) @binding(20) var envTex: texture_2d<f32>;
@group(0) @binding(21) var envSampler: sampler;
// Phase B unit G: the fog density field (r16float 32^3,
// host-splatted from the particle grid, max-normalized).
// Bound always; read only when u.fogGrid stands.
@group(0) @binding(30) var fogTex: texture_3d<f32>;
@group(0) @binding(31) var fogSampler: sampler;
@group(0) @binding(26) var restirPrevData0: texture_2d<f32>;
@group(0) @binding(27) var restirPrevData1: texture_2d<f32>;
@group(0) @binding(28) var restirPrevData2: texture_2d<f32>;
@group(0) @binding(29) var restirPrevMeta: texture_2d<u32>;
@group(0) @binding(32) var restirCurData0: texture_storage_2d<rgba32float, write>;
@group(0) @binding(33) var restirCurData1: texture_storage_2d<rgba32float, write>;
@group(0) @binding(34) var restirCurData2: texture_storage_2d<rgba32float, write>;
@group(0) @binding(35) var restirCurMeta: texture_storage_2d<rgba32uint, write>;
fn kaloPtLayerMat(pi: u32, k: u32) -> vec4f {
  let idx = pi * 2u + k;
  return textureLoad(layerMats, vec2u(idx % 1024u, idx / 1024u), 0);
}
// Phase B unit K: per-instance BVH material records, in the
// layerMats layout (texel 0 = (baseColor rgb, metallic),
// texel 1 = (roughness, envIntensity, reserved, reserved)).
fn kaloPtBvhMat(mi: u32, k: u32) -> vec4f {
  let idx = mi * 2u + k;
  return textureLoad(bvhMats, vec2u(idx % 1024u, idx / 1024u), 0);
}
fn kaloBvhTexel(t: texture_2d<f32>, i: i32) -> vec4f {
  return textureLoad(t, vec2i(i % 4096, i / 4096), 0);
}
// Phase B unit E: the full light list (rgba32float, two
// texels per light, at most 256 lights). Bound always; read
// only when u.manyLights stands.
@group(0) @binding(24) var lightsTex: texture_2d<f32>;
@group(0) @binding(25) var bvhMats: texture_2d<f32>;
fn kaloPtLightAt(li: i32) -> KaloPtLight {
  if (u.manyLights > 0.5) {
    let a = textureLoad(lightsTex, vec2i(li * 2, 0), 0);
    let b = textureLoad(lightsTex, vec2i(li * 2 + 1, 0), 0);
    return KaloPtLight(a.xyz, a.w, b.xyz, b.w);
  }
  return u.lights[li];
}
struct KaloBvhNode { mn: vec3f, mx: vec3f, a: i32, b: i32, typ: i32 };
fn kaloBvhNode(t: texture_2d<f32>, i: i32) -> KaloBvhNode {
  let A = kaloBvhTexel(t, i * 3); let B = kaloBvhTexel(t, i * 3 + 1); let C = kaloBvhTexel(t, i * 3 + 2);
  return KaloBvhNode(A.xyz, B.xyz, i32(floor(A.w + 0.5)), i32(floor(B.w + 0.5)), i32(floor(C.x + 0.5)));
}
fn kaloBvhAabb(mn: vec3f, mx: vec3f, ro: vec3f, ird: vec3f, tMax: f32) -> bool {
  let t0 = (mn - ro) * ird; let t1 = (mx - ro) * ird;
  let tsm = min(t0, t1); let tbg = max(t0, t1);
  let tmin = max(max(tsm.x, tsm.y), tsm.z);
  let tmax = min(min(tbg.x, tbg.y), tbg.z);
  return tmax >= max(tmin, 0.0) && tmin < tMax;
}
fn kaloBvhTri(ro: vec3f, rd: vec3f, v0: vec3f, v1: vec3f, v2: vec3f, tMax: f32) -> f32 {
  let e1 = v1 - v0; let e2 = v2 - v0;
  let pv = cross(rd, e2); let det = dot(e1, pv);
  if (abs(det) < 1e-9) { return -1.0; }
  let inv = 1.0 / det;
  let tv = ro - v0; let uu = dot(tv, pv) * inv;
  if (uu < -0.000001 || uu > 1.000001) { return -1.0; }
  let qv = cross(tv, e1); let vv = dot(rd, qv) * inv;
  if (vv < -0.000001 || uu + vv > 1.000001) { return -1.0; }
  let t = dot(e2, qv) * inv;
  if (t > 0.003 && t < tMax) { return t; }
  return -1.0;
}
fn kaloBvhCurve(ro: vec3f, rd: vec3f, p0: vec3f, p1: vec3f, r: f32, tMax: f32, axOut: ptr<function, vec3f>) -> f32 {
  let d = p1 - p0; let L = length(d); let dh = d / max(L, 1e-6);
  let m = ro - p0;
  let rdD = dot(rd, dh); let mD = dot(m, dh);
  var bestT = -1.0; var bestAx = p0;
  let a = dot(rd, rd) - rdD * rdD;
  let bq = dot(rd, m) - rdD * mD;
  let cq = dot(m, m) - mD * mD - r * r;
  if (a > 1e-9) {
    let disc = bq * bq - a * cq;
    if (disc >= 0.0) {
      let sq = sqrt(disc);
      for (var sgn = 0; sgn < 2; sgn++) {
        let t = (-bq + select(-sq, sq, sgn == 1)) / a;
        if (t > 0.003 && t < tMax) {
          let s = mD + t * rdD;
          if (s >= 0.0 && s <= L && (bestT < 0.0 || t < bestT)) { bestT = t; bestAx = p0 + dh * s; }
        }
      }
    }
  }
  for (var cap = 0; cap < 2; cap++) {
    let cc = select(p0, p1, cap == 1);
    let oc = ro - cc;
    let aq = dot(rd, rd); let b2 = dot(oc, rd); let c2 = dot(oc, oc) - r * r;
    let disc = b2 * b2 - aq * c2;
    if (disc >= 0.0) {
      let t = (-b2 - sqrt(disc)) / aq;
      if (t > 0.003 && t < tMax && (bestT < 0.0 || t < bestT)) { bestT = t; bestAx = cc; }
    }
  }
  *axOut = bestAx;
  return bestT;
}
fn kaloBvhRotYcs(v: vec3f, cs: vec2f) -> vec3f {
  return vec3f(cs.x * v.x + cs.y * v.z, v.y, -cs.y * v.x + cs.x * v.z);
}
struct KaloBvhHit { t: f32, n: vec3f, prim: i32, tan: vec3f, strand: i32, curve: bool, mat: i32 };
fn kaloBlasHit(ro: vec3f, rd: vec3f, tSeed: f32) -> KaloBvhHit {
  var best = KaloBvhHit(tSeed, vec3f(0.0, 1.0, 0.0), -1, vec3f(0.0, 1.0, 0.0), -1, false, -1);
  let ird = 1.0 / rd;
  var stack: array<i32, 40>;
  var sp = 0; stack[0] = 0; sp = 1;
  var guard = 0;
  while (sp > 0 && guard < 512) {
    guard += 1;
    sp -= 1; let ni = stack[sp];
    let nd = kaloBvhNode(bvhNodes, ni);
    if (!kaloBvhAabb(nd.mn, nd.mx, ro, ird, best.t)) { continue; }
    if (nd.typ == 1) {
      for (var k = 0; k < 8; k++) {
        if (k >= nd.b) { break; }
        let ti = nd.a + k;
        let v0 = kaloBvhTexel(bvhTris, ti * 3).xyz;
        let v1 = kaloBvhTexel(bvhTris, ti * 3 + 1).xyz;
        let v2 = kaloBvhTexel(bvhTris, ti * 3 + 2).xyz;
        let t = kaloBvhTri(ro, rd, v0, v1, v2, best.t);
        if (t > 0.0) {
          best.t = t; best.prim = ti;
          best.n = normalize(cross(v1 - v0, v2 - v0));
        }
      }
    } else {
      if (sp <= 37) { stack[sp] = nd.a; sp += 1; stack[sp] = nd.b; sp += 1; }
    }
  }
  return best;
}
fn kaloBlasAny(ro: vec3f, rd: vec3f, tMax: f32) -> bool {
  let ird = 1.0 / rd;
  var stack: array<i32, 40>;
  var sp = 0; stack[0] = 0; sp = 1;
  var guard = 0;
  while (sp > 0 && guard < 512) {
    guard += 1;
    sp -= 1; let ni = stack[sp];
    let nd = kaloBvhNode(bvhNodes, ni);
    if (!kaloBvhAabb(nd.mn, nd.mx, ro, ird, tMax)) { continue; }
    if (nd.typ == 1) {
      for (var k = 0; k < 8; k++) {
        if (k >= nd.b) { break; }
        let ti = nd.a + k;
        let t = kaloBvhTri(ro, rd, kaloBvhTexel(bvhTris, ti * 3).xyz, kaloBvhTexel(bvhTris, ti * 3 + 1).xyz, kaloBvhTexel(bvhTris, ti * 3 + 2).xyz, tMax);
        if (t > 0.0) { return true; }
      }
    } else {
      if (sp <= 37) { stack[sp] = nd.a; sp += 1; stack[sp] = nd.b; sp += 1; }
    }
  }
  return false;
}
fn kaloPtTraceBvh(ro: vec3f, rd: vec3f, tSeed: f32) -> KaloBvhHit {
  var best = KaloBvhHit(tSeed, vec3f(0.0, 1.0, 0.0), -1, vec3f(0.0, 1.0, 0.0), -1, false, -1);
  let ird = 1.0 / rd;
  var stack: array<i32, 32>;
  var sp = 0; stack[0] = 0; sp = 1;
  var guard = 0;
  while (sp > 0 && guard < 256) {
    guard += 1;
    sp -= 1; let ni = stack[sp];
    let nd = kaloBvhNode(bvhTop, ni);
    if (!kaloBvhAabb(nd.mn, nd.mx, ro, ird, best.t)) { continue; }
    if (nd.typ == 2) {
      for (var k = 0; k < 8; k++) {
        if (k >= nd.b) { break; }
        let ii = nd.a + k;
        let iA = kaloBvhTexel(bvhInst, ii * 2); let iB = kaloBvhTexel(bvhInst, ii * 2 + 1);
        let csI = vec2f(iB.x, -iB.y);
        let roL = kaloBvhRotYcs(ro - iA.xyz, csI) / iA.w;
        let rdL = kaloBvhRotYcs(rd, csI) / iA.w;
        let bh = kaloBlasHit(roL, rdL, best.t);
        if (bh.prim >= 0) {
          best.t = bh.t; best.prim = bh.prim;
          best.n = normalize(kaloBvhRotYcs(bh.n, iB.xy));
          best.tan = normalize(kaloBvhRotYcs(bh.tan, iB.xy));
          best.strand = bh.strand; best.curve = bh.curve;
          best.mat = i32(floor(iB.z + 0.5));
        }
      }
    } else {
      if (sp <= 29) { stack[sp] = nd.a; sp += 1; stack[sp] = nd.b; sp += 1; }
    }
  }
  if (best.prim >= 0 && dot(best.n, rd) > 0.0) { best.n = -best.n; }
  return best;
}
fn kaloPtCurveHit(ro: vec3f, rd: vec3f, tSeed: f32) -> KaloBvhHit {
  var best = KaloBvhHit(tSeed, vec3f(0.0, 1.0, 0.0), -1, vec3f(0.0, 1.0, 0.0), -1, false, -1);
  let ird = 1.0 / rd;
  var stack: array<i32, 40>;
  var sp = 0; stack[0] = 0; sp = 1;
  var guard = 0;
  while (sp > 0 && guard < 512) {
    guard += 1;
    sp -= 1; let ni = stack[sp];
    let nd = kaloBvhNode(bvhCurveNodes, ni);
    if (!kaloBvhAabb(nd.mn, nd.mx, ro, ird, best.t)) { continue; }
    if (nd.typ == 3) {
      for (var k = 0; k < 8; k++) {
        if (k >= nd.b) { break; }
        let ci = nd.a + k;
        let cA = kaloBvhTexel(bvhCurves, ci * 2); let cB = kaloBvhTexel(bvhCurves, ci * 2 + 1);
        var ax = vec3f(0.0);
        let t = kaloBvhCurve(ro, rd, cA.xyz, cB.xyz, cA.w, best.t, &ax);
        if (t > 0.0) {
          best.t = t; best.prim = ci; best.curve = true;
          best.strand = i32(floor(cB.w + 0.5));
          best.tan = normalize(cB.xyz - cA.xyz);
          best.n = normalize((ro + rd * t) - ax);
        }
      }
    } else {
      if (sp <= 37) { stack[sp] = nd.a; sp += 1; stack[sp] = nd.b; sp += 1; }
    }
  }
  if (best.prim >= 0 && dot(best.n, rd) > 0.0) { best.n = -best.n; }
  return best;
}
fn kaloPtBvhOccluded(ro: vec3f, rd: vec3f, tMax: f32) -> bool {
  // Mesh instances via the TLAS any-hit walk.
  {
    let ird = 1.0 / rd;
    var stack: array<i32, 32>;
    var sp = 0; stack[0] = 0; sp = 1;
    var guard = 0;
    while (sp > 0 && guard < 256) {
      guard += 1;
      sp -= 1; let ni = stack[sp];
      let nd = kaloBvhNode(bvhTop, ni);
      if (!kaloBvhAabb(nd.mn, nd.mx, ro, ird, tMax)) { continue; }
      if (nd.typ == 2) {
        for (var k = 0; k < 8; k++) {
          if (k >= nd.b) { break; }
          let ii = nd.a + k;
          let iA = kaloBvhTexel(bvhInst, ii * 2); let iB = kaloBvhTexel(bvhInst, ii * 2 + 1);
          let csI = vec2f(iB.x, -iB.y);
          let roL = kaloBvhRotYcs(ro - iA.xyz, csI) / iA.w;
          let rdL = kaloBvhRotYcs(rd, csI) / iA.w;
          if (kaloBlasAny(roL, rdL, tMax)) { return true; }
        }
      } else {
        if (sp <= 29) { stack[sp] = nd.a; sp += 1; stack[sp] = nd.b; sp += 1; }
      }
    }
  }
  if (u.strandCurves > 0u) {
    let ch = kaloPtCurveHit(ro, rd, tMax);
    if (ch.prim >= 0) { return true; }
  }
  return false;
}


var<private> gSeed: u32;
// Phase B unit A: two sampler forms behind u.samplerPcg. The
// default form is the original LCG, byte-identical to before.
// The PCG form is the prototype's hash (Jarzynski & Olano 2020,
// RXS-M-XS output over the PCG LCG step; constants verified
// against the published sources): the linearly-seeded LCG
// streams are shifts of one cycle, the PCG scramble decorrelates
// them. The PCG float conversion divides by 2^32 (not 2^32 - 1
// as in the prototype); the 32-bit word itself is identical to
// the prototype's. The division alone does not keep the result
// below 1.0: in f32, words from 2^32 - 128 up round to exactly
// 1.0 (about 3e-8 per draw, measured in the 2026-12-14 advance
// check), which the product's indexing / log uses do not
// tolerate, so the converted draw is clamped to 0.99999994,
// the largest f32 below 1.
fn kaloPtSeed(px: u32, py: u32, s: u32) {
  if (u.samplerPcg > 0.5) {
    var x = px * 1973u + py * 9277u + s * 26699u + 1442695041u;
    x = x * 747796405u + 2891336453u;
    let w = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
    gSeed = (w >> 22u) ^ w;
  } else {
    gSeed = px * 1973u + py * 9277u + s * 26699u + 1u;
  }
}
fn kaloPtRnd() -> f32 {
  if (u.samplerPcg > 0.5) {
    gSeed = gSeed * 747796405u + 2891336453u;
    let w = ((gSeed >> ((gSeed >> 28u) + 4u)) ^ gSeed) * 277803737u;
    return min(f32((w >> 22u) ^ w) * (1.0 / 4294967296.0), 0.99999994);
  }
  gSeed = gSeed * 1664525u + 1013904223u;
  return f32(gSeed >> 8u) / 16777216.0;
}
fn kaloPtHash(p: vec3f) -> f32 {
  return fract(sin(dot(p, vec3f(127.1, 311.7, 74.7))) * 43758.5453);
}
fn kaloPtNoise(p: vec3f) -> f32 {
  let i = floor(p); var f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(kaloPtHash(i), kaloPtHash(i + vec3f(1, 0, 0)), f.x),
        mix(kaloPtHash(i + vec3f(0, 1, 0)), kaloPtHash(i + vec3f(1, 1, 0)), f.x), f.y),
    mix(mix(kaloPtHash(i + vec3f(0, 0, 1)), kaloPtHash(i + vec3f(1, 0, 1)), f.x),
        mix(kaloPtHash(i + vec3f(0, 1, 1)), kaloPtHash(i + vec3f(1, 1, 1)), f.x), f.y), f.z);
}
fn kaloPtEnvHash2(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn kaloPtEnvNoise2(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let g = f * f * (3.0 - 2.0 * f);
  return mix(mix(kaloPtEnvHash2(i), kaloPtEnvHash2(i + vec2f(1.0, 0.0)), g.x),
             mix(kaloPtEnvHash2(i + vec2f(0.0, 1.0)), kaloPtEnvHash2(i + vec2f(1.0, 1.0)), g.x), g.y);
}
// FIX-F2-ENV: the environment functions are the prototype's
// (kalokagathia-pbr-prototype webgpu.html WGSL_PT), verbatim
// under the product's kaloPt* prefix. The ported copies that
// stood here before were ~1/10 as bright (gradient tops 0.05 /
// 0.055 against the prototype's 0.50-0.60 / 0.42-0.47, with the
// sun / strip / cloud / horizon terms missing), which is the
// main factor of the shipcheck F2 failure.
fn kaloPtEnvSharp(d: vec3f) -> vec3f {
  let up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  var base = mix(vec3f(0.02, 0.02, 0.022), vec3f(0.50, 0.53, 0.60), pow(up, 1.8));
  let sd = max(dot(d, u.sunDir), 0.0);
  let sun = vec3f(1.0, 0.95, 0.88) * (pow(sd, 900.0) * 22.0 + pow(sd, 90.0) * 1.6 + pow(sd, 7.0) * 0.28);
  let strip1 = pow(max(dot(d, normalize(vec3f(-0.45, 0.75, 0.35))), 0.0), 24.0) * 2.4;
  let strip2 = pow(max(dot(d, normalize(vec3f(0.8, 0.15, -0.4))), 0.0), 90.0) * 3.6;
  let az = atan2(d.z, d.x);
  let cl = kaloPtEnvNoise2(vec2f(az * 2.2 + 3.0, d.y * 7.0)) * kaloPtEnvNoise2(vec2f(az * 5.0 - 1.0, d.y * 13.0 + 2.0));
  let cloudBand = smoothstep(0.05, 0.35, d.y) * (1.0 - smoothstep(0.45, 0.8, d.y));
  base += vec3f(0.16, 0.16, 0.17) * cl * cloudBand;
  base -= vec3f(0.05, 0.05, 0.05) * smoothstep(0.55, 0.85, cl) * cloudBand;
  let horizon = vec3f(1.0, 0.84, 0.60) * pow(1.0 - abs(d.y), 6.0) * 0.10;
  return base + sun + vec3f(strip1 + strip2) + horizon;
}
fn kaloPtEnvBlur(d: vec3f) -> vec3f {
  let up = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  let base = mix(vec3f(0.03, 0.03, 0.035), vec3f(0.42, 0.43, 0.47), pow(up, 1.3));
  let soft = pow(max(dot(d, normalize(vec3f(-0.3, 0.7, 0.3))), 0.0), 3.0) * 0.7;
  let sd = max(dot(d, u.sunDir), 0.0);
  let glow = vec3f(1.0, 0.90, 0.74) * pow(sd, 3.0) * 0.20;
  let horizon = vec3f(1.0, 0.82, 0.56) * pow(1.0 - abs(d.y), 5.0) * 0.07;
  return base + vec3f(soft) + glow + horizon;
}
fn kaloPtEnvMap(d: vec3f, rough: f32) -> vec3f {
  let cr = cos(u.envRot); let sr = sin(u.envRot);
  let dr = vec3f(d.x * cr - d.z * sr, d.y, d.x * sr + d.z * cr);
  // Phase B unit C: the HDRI environment image. The UV is
  // the three.js equirect convention (the WGSL twin of
  // iblEnvironment.ts's equirectUvForDirection), with v
  // flipped for the texture's row order (the file's first
  // scanline is the zenith); the mip level follows the same
  // rough * 1.15 blend factor as the procedural pair, mapped
  // onto the chain. The chain is a box filter, not a GGX
  // prefilter (recorded in the unit C placement sheet).
  if (u.envImage > 0.5) {
    let uv = vec2f(
      atan2(dr.z, dr.x) * 0.15915494 + 0.5,
      0.5 - asin(clamp(dr.y, -1.0, 1.0)) * 0.31830989,
    );
    let maxLod = f32(textureNumLevels(envTex) - 1u);
    return textureSampleLevel(envTex, envSampler, uv, clamp(rough * 1.15, 0.0, 1.0) * maxLod).rgb;
  }
  // FIX-F2-ENV: the prototype's mix factor (rough * 1.15).
  return mix(kaloPtEnvSharp(dr), kaloPtEnvBlur(dr), clamp(rough * 1.15, 0.0, 1.0));
}
fn kaloPtDGgx(nh: f32, r: f32) -> f32 {
  let a = max(r * r, 1e-3); let a2 = a * a;
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d);
}
// PBR-W2 bundle A: the sheen / anisotropy / iridescence lobes
// (the prototype's adopted Phase B forms; TS twins in
// lib/gpgpuPbrMaterial.ts). Strength 0 skips each lobe.
fn kaloPtSheenDV(ndh: f32, ndl: f32, ndv: f32) -> f32 {
  let aS = clamp(u.sheenRoughness, 0.03, 1.0);
  let aS2 = aS * aS;
  let sin2h = max(1.0 - ndh * ndh, 0.0078125);
  let dCharlie = (2.0 + 1.0 / aS2) * pow(sin2h, 0.5 / aS2) / (2.0 * 3.14159265);
  let vNeubelt = 1.0 / max(4.0 * (ndl + ndv - ndl * ndv), 1e-4);
  return dCharlie * vNeubelt;
}
fn kaloPtDaniso(N: vec3f, Hv: vec3f, rough: f32) -> f32 {
  let ndh = max(dot(N, Hv), 0.0);
  let alpha = max(rough * rough, 1e-4);
  let aspect = sqrt(max(1.0 - 0.9 * u.anisotropy, 0.01));
  let ax = max(alpha / aspect, 1e-4);
  let ay = max(alpha * aspect, 1e-4);
  var refv = vec3f(0.0, 1.0, 0.0);
  if (abs(N.y) > 0.9) { refv = vec3f(1.0, 0.0, 0.0); }
  let T0 = normalize(refv - N * dot(refv, N));
  let B0 = cross(N, T0);
  let th = u.anisotropyRotation * 6.2831853;
  let T = T0 * cos(th) + B0 * sin(th);
  let B = B0 * cos(th) - T0 * sin(th);
  let tdh = dot(T, Hv); let bdh = dot(B, Hv);
  let q = (tdh * tdh) / (ax * ax) + (bdh * bdh) / (ay * ay) + ndh * ndh;
  return 1.0 / (3.14159265 * ax * ay * q * q);
}
fn kaloPtFilmFresnel(cosT: f32) -> vec3f {
  // The film substrate is this route's scene IOR (u.ior).
  let n0 = 1.0; let n1 = max(u.iridescenceIor, 1.0); let n2 = u.ior;
  let sinT0 = sqrt(max(1.0 - cosT * cosT, 0.0));
  let cosT1 = sqrt(max(1.0 - (sinT0 / n1) * (sinT0 / n1), 0.0));
  let cosT2 = sqrt(max(1.0 - (sinT0 / n2) * (sinT0 / n2), 0.0));
  let rs01 = (n0 * cosT - n1 * cosT1) / (n0 * cosT + n1 * cosT1);
  let rp01 = (n1 * cosT - n0 * cosT1) / (n1 * cosT + n0 * cosT1);
  let rs12 = (n1 * cosT1 - n2 * cosT2) / (n1 * cosT1 + n2 * cosT2);
  let rp12 = (n2 * cosT1 - n1 * cosT2) / (n2 * cosT1 + n1 * cosT2);
  let ph = 4.0 * 3.14159265 * n1 * u.iridescenceThickness * cosT1 / vec3f(650.0, 550.0, 450.0);
  let ec = cos(ph); let es = sin(ph);
  let ns = vec3f(rs01) + vec3f(rs12) * ec; let nsi = vec3f(rs12) * es;
  let ds = vec3f(1.0) + vec3f(rs01 * rs12) * ec; let dsi = vec3f(rs01 * rs12) * es;
  let Rs = (ns * ns + nsi * nsi) / (ds * ds + dsi * dsi);
  let np = vec3f(rp01) + vec3f(rp12) * ec; let npi = vec3f(rp12) * es;
  let dp = vec3f(1.0) + vec3f(rp01 * rp12) * ec; let dpi = vec3f(rp01 * rp12) * es;
  let Rp = (np * np + npi * npi) / (dp * dp + dpi * dpi);
  return clamp(0.5 * (Rs + Rp), vec3f(0.0), vec3f(1.0));
}
fn kaloPtAces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
fn kaloPtSphHit(ro: vec3f, rd: vec3f, c: vec3f, r: f32) -> f32 {
  let oc = ro - c;
  let b = dot(oc, rd);
  let cc = dot(oc, oc) - r * r;
  let h = b * b - cc;
  if (h < 0.0) { return -1.0; }
  let s = sqrt(h);
  let t0 = -b - s;
  if (t0 > 1e-3) { return t0; }
  let t1 = -b + s;
  if (t1 > 1e-3) { return t1; }
  return -1.0;
}
// Grid DDA: returns the nearest particle hit (index packed in
// the returned .y of vec2f(hitT, index+1)); index -1 = no hit.
fn kaloPtGridCellAt(cx: i32, cy: i32, cz: i32) -> u32 {
  let d = i32(u.gridDim);
  let x = clamp(cx, 0, d - 1); let y = clamp(cy, 0, d - 1); let z = clamp(cz, 0, d - 1);
  return u32((z * d + y) * d + x);
}
fn kaloPtGridClip(ro: vec3f, rd: vec3f, tMax: f32) -> vec2f {
  let bmin = u.gridMin; let bmax = u.gridMin + vec3f(f32(u.gridDim) * u.gridCell);
  var t0 = 0.0; var t1 = tMax;
  for (var a = 0; a < 3; a++) {
    let inv = 1.0 / rd[a];
    var ta = (bmin[a] - ro[a]) * inv; var tb = (bmax[a] - ro[a]) * inv;
    if (ta > tb) { let tmp = ta; ta = tb; tb = tmp; }
    t0 = max(t0, ta); t1 = min(t1, tb);
    if (t1 < t0) { return vec2f(-1.0, -1.0); }
  }
  return vec2f(t0, t1);
}
fn kaloPtGridHit(ro: vec3f, rd: vec3f, tMax: f32, anyHit: bool) -> vec2f {
  let clip = kaloPtGridClip(ro, rd, tMax);
  if (clip.x < 0.0) { return vec2f(-1.0, -1.0); }
  var bestT = tMax; var bestIdx = -1.0;
  // REVIEW2B-S3-8: the start offset is capped at half the chord
  // inside the grid - a grazing ray whose chord (clip.y - clip.x)
  // is shorter than 1e-4 would otherwise start outside the grid
  // (past bmax), land in an out-of-range start cell and test no
  // particle at all.
  let nudge = min(1e-4, 0.5 * (clip.y - clip.x));
  var p = ro + rd * (clip.x + nudge);
  let d = i32(u.gridDim);
  // REVIEW2B-S3-8: clamp the start cell into the grid - entry
  // exactly through the max face can floor to gridDim and would
  // lose the entry cell itself. In-range start cells are
  // unaffected.
  var cell = clamp(vec3i(floor((p - u.gridMin) / u.gridCell)), vec3i(0), vec3i(d - 1));
  let step = vec3i(sign(rd));
  let inv = vec3f(1.0) / max(abs(rd), vec3f(1e-9));
  var tDelta = u.gridCell * inv;
  var tNext = vec3f(0.0);
  for (var a = 0; a < 3; a++) {
    let boundary = u.gridMin[a] + f32(cell[a] + select(0, 1, step[a] > 0)) * u.gridCell;
    tNext[a] = select(1e30, abs((boundary - ro[a]) * inv[a]), abs(rd[a]) > 1e-9);
  }
  // REVIEW2B-S3-8: the DDA cap follows the grid size - a ray
  // crossing the grid diagonally visits up to 3 * gridDim - 2
  // cells (190 at gridDim 64), so the fixed cap of 160 cut the
  // traversal short and never tested the far cells.
  for (var it = 0; it < 3 * d; it++) {
    if (cell.x < 0 || cell.y < 0 || cell.z < 0 || cell.x >= d || cell.y >= d || cell.z >= d) { break; }
    let cr = cells[kaloPtGridCellAt(cell.x, cell.y, cell.z)];
    for (var k = 0u; k < cr.y; k++) {
      let pi = entries[cr.x + k];
      let pp = parts[pi];
      let t = kaloPtSphHit(ro, rd, pp.xyz, pp.w);
      if (t > 1e-3 && t < bestT) {
        bestT = t; bestIdx = f32(pi);
        if (anyHit) { return vec2f(bestT, bestIdx + 1.0); }
      }
    }
    let tCell = min(tNext.x, min(tNext.y, tNext.z));
    if (tCell > bestT && bestIdx >= 0.0) { break; }
    if (tNext.x <= tNext.y && tNext.x <= tNext.z) { cell.x += step.x; tNext.x += tDelta.x; }
    else if (tNext.y <= tNext.z) { cell.y += step.y; tNext.y += tDelta.y; }
    else { cell.z += step.z; tNext.z += tDelta.z; }
  }
  return vec2f(select(-1.0, bestT, bestIdx >= 0.0), bestIdx + 1.0);
}
fn kaloPtRotY(v: vec3f, a: f32) -> vec3f {
  let c = cos(a); let s = sin(a);
  return vec3f(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}
// Zero-safe normalize (S3 #10 remainder, rebuilt #196): a
// degenerate input (coincident points, opposing L + V, a zero
// cross factor) would otherwise poison the sample with NaN;
// fall back to +Y when the length is not above 1e-6 — the
// same threshold and comparison direction as the material
// twin's vNorm (lib/gpgpuPbrMaterial.ts). The numeric claim
// is agreement within tolerance, not bit identity: v / l and
// the twin's v * (1 / l) can differ by ulps, and a legitimate
// vector of length <= 1e-6 also falls back to +Y. The
// within-tolerance claim is further limited for subnormal
// inputs: a GPU may flush subnormal f32 values to zero, so
// components or lengths in the subnormal range are not
// guaranteed to match the JS-side twin (not fixed here; a
// stated limit of the claim only).
fn kaloPtSafeNorm(v: vec3f) -> vec3f {
  let l = length(v);
  if (l > 1e-6) { return v / l; }
  return vec3f(0.0, 1.0, 0.0);
}
fn kaloPtTangent(n: vec3f) -> vec3f {
  let a = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(n.y) > 0.9);
  return kaloPtSafeNorm(cross(a, n));
}
fn kaloPtGgxDir(n: vec3f, v: vec3f, rough: f32) -> vec3f {
  let a = max(rough * rough, 1e-3);
  let u1 = kaloPtRnd(); let u2 = kaloPtRnd();
  let phi = 6.2831853 * u1;
  let cth = sqrt((1.0 - u2) / (1.0 + (a * a - 1.0) * u2));
  let sth = sqrt(max(1.0 - cth * cth, 0.0));
  let t = kaloPtTangent(n); let b = cross(n, t);
  let h = kaloPtSafeNorm(t * (sth * cos(phi)) + b * (sth * sin(phi)) + n * cth);
  return reflect(-v, h);
}
fn kaloPtCosDir(n: vec3f) -> vec3f {
  let u1 = kaloPtRnd(); let u2 = kaloPtRnd();
  let phi = 6.2831853 * u1;
  let r = sqrt(u2);
  let t = kaloPtTangent(n); let b = cross(n, t);
  return kaloPtSafeNorm(t * (r * cos(phi)) + b * (r * sin(phi)) + n * sqrt(max(1.0 - u2, 0.0)));
}
// Single area light (disc sampling = soft shadows).
fn kaloPtLightPoint(n: vec3f) -> vec3f {
  let c = u.lightPosW;
  if (u.lightRadius <= 0.001) { return c; }
  let toL = kaloPtSafeNorm(c - n);
  let t = kaloPtTangent(toL); let b = cross(toL, t);
  let a = 6.2831853 * kaloPtRnd(); let r = u.lightRadius * sqrt(kaloPtRnd());
  return c + (t * cos(a) + b * sin(a)) * r;
}
fn kaloPtVisToPoint(p: vec3f, targetPoint: vec3f) -> f32 {
  let lv = targetPoint - p; let dl = length(lv); let ld = lv / max(dl, 1e-6);
  var vis = 1.0;
  if (u.mode > 0.5) {
    let ro2 = kaloPtRotY(p - u.rotCenter, -u.rot) + u.rotCenter;
    let ld2 = kaloPtRotY(ld, -u.rot);
    let h = kaloPtGridHit(ro2, ld2, dl, true);
    vis = select(1.0, 0.0, h.y > 0.5);
  } else {
    let th = kaloPtSphHit(p, ld, u.meshCenter, u.meshRadius);
    vis = select(1.0, 0.0, th > 1e-3 && th < dl);
  }
  if (vis > 0.5 && u.bvhMode > 0u && kaloPtBvhOccluded(p, ld, dl)) { vis = 0.0; }
  return vis;
}
fn kaloPtLightVis(p: vec3f) -> f32 {
  let lv = u.lightPosW - p; let dl = length(lv); let ld = lv / max(dl, 1e-6);
  var vis = 1.0;
  if (u.mode > 0.5) {
    let ro2 = kaloPtRotY(p - u.rotCenter, -u.rot) + u.rotCenter;
    let ld2 = kaloPtRotY(ld, -u.rot);
    let h = kaloPtGridHit(ro2, ld2, dl, true);
    vis = select(1.0, 0.0, h.y > 0.5);
  } else {
    let th = kaloPtSphHit(p, ld, u.meshCenter, u.meshRadius);
    vis = select(1.0, 0.0, th > 1e-3 && th < dl);
  }
  if (vis > 0.5 && u.bvhMode > 0u && kaloPtBvhOccluded(p, ld, dl)) { vis = 0.0; }
  return vis;
}
// ── Phase B helpers (PBR-3) ────────────────────────────────
// Disc-sampled point on an arbitrary light of the B1 array
// (kaloPtLightPoint above stays the key-light form).
fn kaloPtLightPointAt(lg: KaloPtLight, p: vec3f) -> vec3f {
  let c = lg.pos;
  if (lg.radius <= 0.001) { return c; }
  let toL = kaloPtSafeNorm(c - p);
  let t = kaloPtTangent(toL); let b = cross(toL, t);
  let a = 6.2831853 * kaloPtRnd(); let r = lg.radius * sqrt(kaloPtRnd());
  return c + (t * cos(a) + b * sin(a)) * r;
}
// B6: CIE 1931 piecewise-Gaussian response of a hero
// wavelength, normalised by its own green peak.
fn kaloPtSpecTint(lam: f32) -> vec3f {
  let x = 1.056 * kaloPtGauss(lam, 599.8, 37.9, 31.0) + 0.362 * kaloPtGauss(lam, 442.0, 16.0, 26.7) - 0.065 * kaloPtGauss(lam, 501.1, 20.4, 26.2);
  let y = 0.821 * kaloPtGauss(lam, 568.8, 46.9, 40.5) + 0.286 * kaloPtGauss(lam, 530.9, 16.3, 31.1);
  let z = 1.217 * kaloPtGauss(lam, 437.0, 11.8, 36.0) + 0.681 * kaloPtGauss(lam, 459.0, 26.0, 13.8);
  return vec3f(x, y, z) / max(y, 1e-4);
}
fn kaloPtGauss(x: f32, mu: f32, s1: f32, s2: f32) -> f32 {
  let d = x - mu;
  let s = select(s2, s1, d < 0.0);
  return exp((-d * d) / (2.0 * s * s));
}
// B5: Henyey-Greenstein phase + direction sampling.
fn kaloPtPhaseHG(cosT: f32, g: f32) -> f32 {
  let d = 1.0 + g * g - 2.0 * g * cosT;
  return (1.0 - g * g) / (4.0 * 3.14159265 * pow(max(d, 1e-6), 1.5));
}
fn kaloPtHgDir(d: vec3f, g: f32) -> vec3f {
  var cosT = 0.0;
  if (abs(g) < 0.001) { cosT = 1.0 - 2.0 * kaloPtRnd(); }
  else {
    let t = (1.0 - g * g) / (1.0 - g + 2.0 * g * kaloPtRnd());
    cosT = clamp((1.0 + g * g - t * t) / (2.0 * g), -1.0, 1.0);
  }
  let sinT = sqrt(max(1.0 - cosT * cosT, 0.0));
  let phi = 6.2831853 * kaloPtRnd();
  let t = kaloPtTangent(d); let b = cross(d, t);
  return normalize(t * (sinT * cos(phi)) + b * (sinT * sin(phi)) + d * cosT);
}
fn kaloPtIsoDir() -> vec3f {
  let z = kaloPtRnd() * 2.0 - 1.0;
  let a = 6.2831853 * kaloPtRnd();
  let r = sqrt(max(1.0 - z * z, 0.0));
  return vec3f(r * cos(a), z, r * sin(a));
}
// B7: procedural texture factor (3D checker / horizontal
// bands) at a point; 1 = untextured.
// Phase B unit B: the image texture factor of a surface hit
// (1 = untextured). Mesh and particle hits take spherical UVs
// from the shading normal (each particle proxy sphere carries
// the whole image); ground hits take planar world-XZ UVs. The
// kernel is a compute shader, so sampling is explicit-LOD 0
// (no mip chain in this stage).
fn kaloPtImageFactor(p: vec3f, n: vec3f, isGround: bool) -> vec3f {
  if (u.texImage < 0.5) { return vec3f(1.0); }
  var uv = vec2f(0.0);
  if (isGround) {
    uv = p.xz * (0.05 * u.texImageScale);
  } else {
    uv = vec2f(atan2(n.z, n.x) * 0.15915494 + 0.5, acos(clamp(n.y, -1.0, 1.0)) * 0.31830989) * u.texImageScale;
  }
  return textureSampleLevel(albedoTex, albedoSampler, fract(uv), 0.0).rgb;
}

fn kaloPtTexFactor(p: vec3f) -> f32 {
  if (u.texMode == 0u) { return 1.0; }
  if (u.texMode == 2u) {
    let s = sin(p.y * u.texScale * 3.14159265);
    return select(u.texB, 1.0, s > 0.0);
  }
  let cx = i32(floor(p.x * u.texScale));
  let cy = i32(floor(p.y * u.texScale));
  let cz = i32(floor(p.z * u.texScale));
  let par = ((cx + cy + cz) % 2 + 2) % 2;
  return select(u.texB, 1.0, par == 0);
}
// B7: cryptomatte key of a particle centre (u32 hash identical
// to the TS twin pbrRenderCryptoKeyForHit).
fn kaloPtCryptoKey(c: vec3f) -> f32 {
  var h = u32(floor(c.x * 73856093.0)) ^ u32(floor(c.y * 19349663.0)) ^ u32(floor(c.z * 83492791.0));
  h = (h ^ (h >> 13u)) * 0x5bd1e995u;
  h = h ^ (h >> 15u);
  return 100.0 + f32(h % 100000u);
}
// B7: merge (key, count) into a top-2 pair (ties keep the
// incumbent; a third key replaces the smaller count).
fn kaloPtCryptoMerge(k1: ptr<function, f32>, c1: ptr<function, f32>, k2: ptr<function, f32>, c2: ptr<function, f32>, key: f32, cnt: f32) {
  if (cnt <= 0.0) { return; }
  if (*c1 == 0.0 || *k1 == key) { *k1 = key; *c1 += cnt; return; }
  if (*c2 == 0.0 || *k2 == key) { *k2 = key; *c2 += cnt; return; }
  if (*c1 <= *c2) { *k1 = key; *c1 = cnt; } else { *k2 = key; *c2 = cnt; }
}
// B4: random-walk SSS inside the hit sphere (centre cen,
// radius rad). On success ro / rd / thr are replaced by the
// exit state; on failure the path is absorbed (returns false).
fn kaloPtWalkSss(p0: vec3f, nIn: vec3f, front: bool, cen: vec3f, rad: f32, albW: vec3f, ro: ptr<function, vec3f>, rd: ptr<function, vec3f>, thr: ptr<function, vec3f>) -> bool {
  let din = select(nIn, -nIn, front);
  var p = p0 + din * 1e-3;
  var dir = kaloPtCosDir(din);
  var wth = vec3f(1.0);
  for (var s = 0; s < 24; s++) {
    let step = -log(max(kaloPtRnd(), 1e-6)) * u.sssRadius;
    let oc = p - cen;
    let bq = dot(oc, dir);
    let cq = dot(oc, oc) - rad * rad;
    let hq = bq * bq - cq;
    if (hq < 0.0) { return false; }
    let tex = -bq + sqrt(hq);
    if (step >= tex) {
      let ep = p + dir * tex;
      let en = normalize(ep - cen);
      *ro = ep + en * 1e-3;
      *rd = dir;
      *thr = *thr * wth;
      return true;
    }
    p = p + dir * step;
    wth *= albW;
    dir = kaloPtIsoDir();
  }
  return false;
}
// B5: occlusion of a fog sample point against the scene (mesh
// sphere, or the grid's bounding sphere in cloud mode — the
// product adaptation of the prototype's fixed shell sphere).
fn kaloPtVolOccl(p: vec3f, lp: vec3f) -> f32 {
  let lv = lp - p; let dl = length(lv); let ld = lv / max(dl, 1e-6);
  if (u.mode > 0.5) {
    let th = kaloPtSphHit(p, ld, u.volCenter, u.volRadius);
    return select(1.0, 0.0, th > 1e-3 && th < dl);
  }
  let th = kaloPtSphHit(p, ld, u.meshCenter, u.meshRadius);
  return select(1.0, 0.0, th > 1e-3 && th < dl);
}
// B5: delta tracking through the homogeneous medium along
// (ro, rd) up to tMax. On a volume event the ray state is
// scattered in place and true is returned (the caller restarts
// the segment; volume events do not consume a bounce, so the
// Beer-Lambert factor holds in expectation). With no event,
// thr carries the segment transmittance and false returns.
// Phase B unit G: normalized density of the fog grid at p
// (0 outside the grid box).
fn kaloPtFogGridAt(p: vec3f) -> f32 {
  let rel = (p - u.fogBoxMin) / max(u.fogBoxSpan, 1e-6);
  if (any(rel < vec3f(0.0)) || any(rel > vec3f(1.0))) { return 0.0; }
  return textureSampleLevel(fogTex, fogSampler, rel, 0.0).r;
}
// Phase B unit G: slab clip of the ray against the fog grid
// box; (tEnter, tExit), empty when tEnter > tExit.
fn kaloPtFogBoxInterval(ro: vec3f, rd: vec3f) -> vec2f {
  let bmin = u.fogBoxMin;
  let bmax = u.fogBoxMin + vec3f(u.fogBoxSpan);
  var t0 = 0.0;
  var t1 = 1e30;
  for (var a = 0; a < 3; a++) {
    let o = ro[a];
    let d = rd[a];
    if (abs(d) < 1e-9) {
      if (o < bmin[a] || o > bmax[a]) { return vec2f(1.0, 0.0); }
    } else {
      var ta = (bmin[a] - o) / d;
      var tb = (bmax[a] - o) / d;
      if (ta > tb) { let tmp = ta; ta = tb; tb = tmp; }
      t0 = max(t0, ta);
      t1 = min(t1, tb);
    }
  }
  return vec2f(t0, t1);
}
fn kaloPtSampleFog(ro: ptr<function, vec3f>, rd: ptr<function, vec3f>, tMax: f32, thr: ptr<function, vec3f>, col: ptr<function, vec3f>, aov: ptr<function, vec3f>, firstHit: bool) -> bool {
  // Phase B unit G: heterogeneous medium. The free flight is
  // Woodcock-tracked against the majorant u.fogDensity (the
  // density field is max-normalized, so the local extinction
  // is fogDensity * field <= fogDensity); on the no-event
  // exit the segment transmittance inside the box is the
  // marched optical depth of the field. Outside the box the
  // density is zero and the segment is clear. The event body
  // is the B5 one.
  if (u.fogGrid > 0.5) {
    let densG = u.fogDensity;
    let iv = kaloPtFogBoxInterval(*ro, *rd);
    let t0 = iv.x;
    let t1 = min(iv.y, tMax);
    if (t0 < t1) {
      var t = t0;
      var eventP = vec3f(0.0);
      var hasEvent = false;
      for (var e = 0; e < 200; e++) {
        let step = -log(max(kaloPtRnd(), 1e-6)) / densG;
        t += step;
        if (t >= t1) { break; }
        let p = *ro + *rd * t;
        if (kaloPtRnd() < kaloPtFogGridAt(p)) { eventP = p; hasEvent = true; break; }
      }
      if (hasEvent) {
        *thr *= u.fogColor;
        if (firstHit) {
          let lg = u.lights[0];
          let lp = kaloPtLightPointAt(lg, eventP);
          let lv = lp - eventP; let dl = length(lv); let ld = lv / max(dl, 1e-6);
          let ph = kaloPtPhaseHG(dot(*rd, ld), u.fogG);
          let occ = kaloPtVolOccl(eventP, lp);
          let att = lg.intensity / (1.0 + 0.012 * dl * dl);
          let insc = *thr * u.fogColor * (kaloPtEnvBlur(*rd) * 0.35 + lg.col * (ph * 6.2831853 * att * occ));
          *col += insc;
          if (u.aov == 1u) { *aov += insc; }
        }
        *ro = eventP;
        *rd = kaloPtHgDir(*rd, u.fogG);
        return true;
      }
      let cell = max(u.fogBoxSpan / 32.0, 1e-4);
      var steps = i32(ceil((t1 - t0) / cell));
      steps = min(steps, 512);
      let dt = (t1 - t0) / f32(steps);
      var tau = 0.0;
      for (var s = 0; s < steps; s++) {
        let p = *ro + *rd * (t0 + (f32(s) + 0.5) * dt);
        tau += kaloPtFogGridAt(p) * dt;
      }
      *thr *= exp(-densG * tau);
    }
    return false;
  }
  let dens = u.fogDensity;
  var t = 0.0;
  for (var e = 0; e < 10; e++) {
    let step = -log(max(kaloPtRnd(), 1e-6)) / dens;
    if (t + step >= tMax) {
      *thr *= exp(-dens * tMax);
      return false;
    }
    t += step;
    let p = *ro + *rd * t;
    *thr *= u.fogColor;
    if (firstHit) {
      let lg = u.lights[0];
      let lp = kaloPtLightPointAt(lg, p);
      let lv = lp - p; let dl = length(lv); let ld = lv / max(dl, 1e-6);
      let ph = kaloPtPhaseHG(dot(*rd, ld), u.fogG);
      let occ = kaloPtVolOccl(p, lp);
      let att = lg.intensity / (1.0 + 0.012 * dl * dl);
      let insc = *thr * u.fogColor * (kaloPtEnvBlur(*rd) * 0.35 + lg.col * (ph * 6.2831853 * att * occ));
      *col += insc;
      if (u.aov == 1u) { *aov += insc; }
    }
    *ro = p;
    *rd = kaloPtHgDir(*rd, u.fogG);
    return true;
  }
  return false;
}
struct KaloPtTraceOut {
  col: vec3f, aov: vec3f, depth: f32, idv: f32, gn: vec3f, gd: f32, ckey: f32, galb: vec3f,
  // Unit F: the primary hit's merged reservoir record
  // (method A: the completed weight W is stored directly).
  // rValid is 0 unless the merge produced a winner.
  rLp: vec3f, rW: f32, rHitP: vec3f, rWSum: f32,
  rN: vec3f, rC: f32, rLi: u32, rValid: u32,
};

// PBR-W2 bundle B: hair BSDF (Chiang 2016 far field, melanin
// form), evaluated at curve hits. Longitudinal lobes are
// Gaussians in sin(theta) with tilted-incidence centres
// (width ratios 1 : 0.707 : 1.414 after PBRT). The azimuthal
// part runs the exact 2D optics of the circular section
// (refraction in, chord absorption, internal reflection,
// refraction out) for the R / TT / TRT classes, scored
// against the light's azimuth with a Gaussian of width
// betaN (the production approximation in place of the exact
// Jacobian). Absorption from melanin (Chiang / d'Eon
// coefficients); IOR fixed at 1.55. Continuation sampling
// covers the R class only (recorded truncation).
fn kaloHairSigmaA() -> vec3f {
  let eu = vec3f(0.419, 0.697, 1.370);
  let ph = vec3f(0.187, 0.404, 1.050);
  return mix(eu, ph, clamp(u.hairPheo, 0.0, 1.0)) * (u.hairMelanin * 2.2);
}
fn kaloHairFresnel(cosI: f32) -> f32 {
  let f0 = 0.046647;
  return f0 + (1.0 - f0) * pow(1.0 - clamp(cosI, 0.0, 1.0), 5.0);
}
struct KaloHairPath { outA: vec2f, att: vec3f, ok: bool };
fn kaloHairPath2D(p: i32, a: vec2f, sigA: vec3f) -> KaloHairPath {
  var res = KaloHairPath(vec2f(0.0), vec3f(0.0), false);
  let nE = vec2f(1.0, 0.0);
  let cosI = clamp(-a.x, 0.0, 1.0);
  let Fi = kaloHairFresnel(cosI);
  if (p == 0) {
    res.outA = reflect(a, nE);
    res.att = vec3f(Fi);
    res.ok = true;
    return res;
  }
  let t1 = refract(a, nE, 1.0 / 1.55);
  if (dot(t1, t1) < 0.5) { return res; }
  let e1 = vec2f(1.0, 0.0);
  let s1 = -2.0 * dot(e1, t1);
  let e2 = e1 + t1 * s1;
  let cos2 = clamp(dot(t1, e2), 0.0, 1.0);
  let F2 = kaloHairFresnel(cos2);
  if (p == 1) {
    let t2 = refract(t1, -e2, 1.55);
    if (dot(t2, t2) < 0.5) { return res; }
    res.outA = t2;
    res.att = vec3f((1.0 - Fi) * (1.0 - F2)) * exp(-sigA * s1);
    res.ok = true;
    return res;
  }
  let t2i = reflect(t1, e2);
  let s2 = -2.0 * dot(e2, t2i);
  let e3 = e2 + t2i * s2;
  let t3 = refract(t2i, -e3, 1.55);
  if (dot(t3, t3) < 0.5) { return res; }
  let cos3 = clamp(dot(t2i, e3), 0.0, 1.0);
  let F3 = kaloHairFresnel(cos3);
  res.outA = t3;
  res.att = vec3f((1.0 - Fi) * F2 * (1.0 - F3)) * exp(-sigA * (s1 + s2));
  res.ok = true;
  return res;
}
fn kaloHairGaussSin(x: f32, c: f32, beta: f32) -> f32 {
  let d = x - c;
  return exp(-d * d / (2.0 * beta * beta)) / (beta * 2.5066283);
}
fn kaloHairEval(T: vec3f, U: vec3f, rd: vec3f, L: vec3f) -> vec3f {
  let W = normalize(cross(T, U));
  let si = dot(rd, T);
  let ci = sqrt(max(1.0 - si * si, 0.0));
  var aIn = vec2f(dot(rd, U), dot(rd, W));
  let al = length(aIn);
  if (al < 1e-5) { return vec3f(0.0); }
  aIn /= al;
  let sigA = kaloHairSigmaA();
  let so = dot(L, T);
  let aOutL = vec2f(dot(L, U), dot(L, W));
  let lo = length(aOutL);
  let betaM = max(u.hairRough, 0.02);
  let betaN = 0.22 + betaM * 0.8;
  let ta = u.hairTilt;
  var f = vec3f(0.0);
  for (var p = 0; p < 3; p++) {
    let hp2 = kaloHairPath2D(p, aIn, sigA);
    if (!hp2.ok || lo < 1e-5) { continue; }
    var cen = 0.0; var bet = betaM;
    if (p == 0) { cen = -si * cos(2.0 * ta) + ci * sin(2.0 * ta); bet = betaM; }
    if (p == 1) { cen = -si / 1.55 + ci * ta * 0.5; bet = betaM * 0.7071; }
    if (p == 2) { cen = -si * cos(3.0 * ta) + ci * sin(3.0 * ta); bet = betaM * 1.4142; }
    let mp = kaloHairGaussSin(so, cen, bet);
    let cosD = clamp(dot(hp2.outA, aOutL / lo), -1.0, 1.0);
    let dAng = acos(cosD);
    let nAz = exp(-dAng * dAng / (2.0 * betaN * betaN)) / (betaN * 2.5066283);
    f += hp2.att * (mp * nAz);
  }
  return f / max(ci, 0.25);
}
fn kaloHairDirect(hp: vec3f, T: vec3f, U: vec3f, rd: vec3f, tint: vec3f) -> vec3f {
  var sum = vec3f(0.0);
  for (var li = 0; li < 256; li++) {
    if (li >= i32(u.lightCount)) { break; }
    let lg = kaloPtLightAt(li);
    let lp = kaloPtLightPointAt(lg, hp);
    var lv = lp - hp; let dl = length(lv); let ld = lv / max(dl, 1e-6);
    let vis = kaloPtVisToPoint(hp + U * 0.03, lp);
    if (vis <= 0.001) { continue; }
    let att = lg.intensity / (1.0 + 0.012 * dl * dl);
    sum += lg.col * tint * kaloHairEval(T, U, rd, ld) * (att * vis);
  }
  return sum;
}

// Phase B unit L: medium-stack helpers for kaloPtTrace
// (fixed capacity 4; id 0 = air, 1 = mesh sphere medium,
// 2 = particle medium; Schmidt & Budge priority-stack
// discipline in last-in form).
fn kaloPtMedTop(stack: ptr<function, array<u32, 4>>, depth: ptr<function, i32>) -> u32 {
  if (*depth > 0) { return (*stack)[*depth - 1]; }
  return 0u;
}
fn kaloPtMedPush(stack: ptr<function, array<u32, 4>>, depth: ptr<function, i32>, id: u32) {
  if (*depth < 4) { (*stack)[*depth] = id; *depth += 1; }
}
fn kaloPtMedPop(stack: ptr<function, array<u32, 4>>, depth: ptr<function, i32>, id: u32) {
  var i = *depth - 1;
  while (i >= 0) {
    if ((*stack)[i] == id) {
      for (var j = i; j + 1 < *depth; j++) { (*stack)[j] = (*stack)[j + 1]; }
      *depth -= 1;
      break;
    }
    i -= 1;
  }
}
fn kaloPtMedFarAfterPop(stack: ptr<function, array<u32, 4>>, depth: ptr<function, i32>, id: u32) -> u32 {
  // The medium that becomes current when the topmost
  // entry equal to id is removed (the removal itself is
  // kaloPtMedPop's job).
  var idx = -1;
  for (var i = *depth - 1; i >= 0; i--) {
    if ((*stack)[i] == id) { idx = i; break; }
  }
  if (idx < 0) { return kaloPtMedTop(stack, depth); }
  if (idx < *depth - 1) { return (*stack)[*depth - 1]; }
  if (*depth >= 2) { return (*stack)[*depth - 2]; }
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
struct KaloPtCand { cd: vec3f, cs: vec3f, phat: f32 };
fn kaloPtEvalCand(lg: KaloPtLight, lp2: vec3f, hitP: vec3f, n: vec3f, v: vec3f, albT: vec3f, f0: vec3f, rough: f32, metal: f32, trans: f32, specTintV: vec3f) -> KaloPtCand {
  var r: KaloPtCand;
  r.cd = vec3f(0.0); r.cs = vec3f(0.0); r.phat = 0.0;
  let lv2 = lp2 - hitP; let dl2 = length(lv2); let ld2 = lv2 / max(dl2, 1e-6);
  let ndl2 = max(dot(n, ld2), 0.0);
  if (ndl2 <= 0.0) { return r; }
  let att2 = lg.intensity / (1.0 + 0.012 * dl2 * dl2);
  let hv2 = kaloPtSafeNorm(v + ld2);
  let ndh2r = max(dot(n, hv2), 0.0);
  var dgr = kaloPtDGgx(ndh2r, rough);
  if (u.anisotropy > 0.001) { dgr = kaloPtDaniso(n, hv2, rough); }
  let sp2 = dgr * pow(ndh2r, 3.0);
  // FIX-F6-GLASS: the prototype's (1 - transmission) gate on
  // the direct diffuse — the reservoir target carries the
  // same diffuse as the plain loop.
  let cd = albT * (1.0 - metal) * (1.0 - trans) * ndl2 * att2 * lg.col * specTintV;
  var f0r = f0;
  if (u.iridescence > 0.001) {
    f0r = mix(f0, kaloPtFilmFresnel(max(dot(hv2, v), 0.0)), u.iridescence * (1.0 - metal));
  }
  var cs = f0r * sp2 * 6.0 * ndl2 * att2 * lg.col * specTintV;
  if (u.sheen > 0.001) {
    // The candidate carries the same sheen lobe as the
    // plain loop (the Wave2-18 rule), in the plain loop's
    // own folded form.
    cs += albT * kaloPtSheenDV(ndh2r, ndl2, max(dot(n, v), 0.0)) * ndl2 * att2 * lg.col * specTintV * 3.14159265 * u.sheen;
  }
  r.cd = cd; r.cs = cs;
  r.phat = max(cd.r + cs.r, max(cd.g + cs.g, cd.b + cs.b));
  return r;
}

// Unit F: one stored record of the previous batch.
struct KaloPtRestirRec {
  lp: vec3f, w: f32, hitP: vec3f, wSum: f32,
  nrm: vec3f, c: f32, li: u32, gen: u32, batch: u32, flags: u32,
};
fn kaloPtRestirLoad(idx: u32) -> KaloPtRestirRec {
  let tc = vec2i(i32(idx % u.resX), i32(idx / u.resX));
  let v0 = textureLoad(restirPrevData0, tc, 0);
  let v1 = textureLoad(restirPrevData1, tc, 0);
  let v2 = textureLoad(restirPrevData2, tc, 0);
  let m = textureLoad(restirPrevMeta, tc, 0);
  var r: KaloPtRestirRec;
  r.lp = v0.xyz; r.w = v0.w;
  r.hitP = v1.xyz; r.wSum = v1.w;
  r.nrm = v2.xyz; r.c = v2.w;
  r.li = m.x; r.gen = m.y; r.batch = m.z; r.flags = m.w;
  return r;
}

// Unit F: the record validity checks of design 3.5 that do
// not need the destination point: the record stands, belongs
// to the current generation, is not from the future, and is
// at most 4 batches old. (The spatial geometry checks —
// source point within 2% of meshRadius, normal agreement
// 0.9 — are applied at the collection site, which knows the
// destination point.)
fn kaloPtRestirUsable(r: KaloPtRestirRec, curBatch: u32) -> bool {
  return (r.flags & 1u) != 0u
    && r.gen == u.restirGen
    && r.batch <= curBatch
    && (curBatch - r.batch) <= 4u
    && r.li < u.lightCount;
}

fn kaloPtTrace(ro0: vec3f, rd0: vec3f, pxIdx: u32, px: u32, py: u32) -> KaloPtTraceOut {
  var out: KaloPtTraceOut;
  out.col = vec3f(0.0); out.aov = vec3f(0.0); out.depth = 0.0; out.idv = 0.0;
  out.gn = vec3f(0.0); out.gd = 80.0; out.ckey = 0.0; out.galb = vec3f(0.0);
  out.rLp = vec3f(0.0); out.rW = 0.0; out.rHitP = vec3f(0.0); out.rWSum = 0.0;
  out.rN = vec3f(0.0); out.rC = 0.0; out.rLi = 0u; out.rValid = 0u;
  var alb = u.baseColor;
  var metal = u.metallic;
  var rough = max(u.roughness, 0.03);
  // Dielectric F0 = 0.08 * specularLevel (#196; 0.5 reproduces
  // the former 0.04). The #196 claim covers this WebGPU compute
  // path only; the GL path (lib/gpgpuPbrRenderGl.ts) had its
  // own fixed 0.04 dielectric F0, which was handled separately
  // by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278).
  var f0 = mix(vec3f(0.08 * u.specularLevel), alb, metal);
  // Mask evaluation (unit 1): the env intensity follows the
  // current hit's material when per-particle materials are
  // active; starts at the flat value either way.
  var envInt = u.envIntensity;
  let trans = clamp(u.transmission, 0.0, 1.0);
  // B6: hero wavelength for this path (one wavelength tints
  // every light / environment / fog contribution; the
  // dielectric IOR follows Cauchy's equation around u.ior).
  var heroLambda = 0.0;
  var waveB = -1.0; // FIX-F6-GLASS: per-path hero band (the prototype's 'wave').
  var specTintV = vec3f(1.0);
  var iorL = u.ior;
  if (u.spectral == 1u) {
    heroLambda = 380.0 + 320.0 * kaloPtRnd();
    specTintV = kaloPtSpecTint(heroLambda);
    iorL = 1.0 + (u.ior - 1.0) * (1.0 + u.specDisp * 0.03 * (555.0 - heroLambda) / 175.0);
  }
  var ro = ro0; var rd = rd0;
  var thr = vec3f(1.0);
  var first = true;
  var lastSpec = false;
  // FIX-F6-GLASS: interior state for the Beer term below (the
  // prototype's 'inside': set by the transmission branch,
  // cleared by the ground hit and the opaque bounces).
  // Phase B unit L: the boolean is now the depth of a fixed
  // medium stack (capacity 4): entering a dielectric pushes
  // its medium id, exiting pops it, opaque bounces and the
  // ground / hair hits clear it, and a reflection at an
  // interface leaves it unchanged. The boolean form this
  // replaces set its state from !front on a reflection.
  // The two forms agree (the Beer gate and eta alike)
  // only along paths that start outside a medium, whose
  // crossings the trace fully registers, and that never
  // reflect at a face of a different medium while inside
  // a medium. On untracked paths (a start inside a
  // medium, a missed exit crossing) the state itself is
  // untracked; and on a registered path that reflects at
  // another medium's front face from inside, the boolean
  // form drops the medium (inside set to false) where the
  // stack keeps it — a difference that follows the stack
  // semantics, recorded as a known difference outside
  // the agreement condition, not a defect. The
  // differences are pinned by the dedicated test
  // (correction 2026-12-14; X4 reflection 2026-12-14).
  var medStack: array<u32, 4>;
  var medDepth = 0;
  var caust = 0.0;
  // FIX-F2-ENV: the loop bound follows the prototype's form —
  // segments run while b <= bounces (bounces + 1 segments,
  // loop cap 9). The ported form stopped one segment earlier
  // (b >= bounces), which starved inter-particle transport
  // (the shipcheck F3 shortfall) while leaving the mesh value
  // nearly untouched.
  let nB = i32(u.bounces + 0.5);
  for (var b = 0; b < 9; b++) {
    if (b > nB) { break; }
    var hitT = 1e30; var hitN = vec3f(0.0, 1.0, 0.0); var isGround = false; var hitP = vec3f(0.0); var hitIdx = -1.0;
    // (24): BVH hit state. hitTan / hitStrand are the hit record
    // the hair BSDF (bundle B) consumes; in this unit a curve hit
    // shades with the subject material's opaque form.
    var hitBvh = false; var hitCurve = false; var hitStrand = -1; var hitTan = vec3f(0.0, 1.0, 0.0); var hitMat = -1;
    if (u.mode > 0.5) {
      // Cloud ray: rotate the camera ray into the grid's rest
      // frame, then intersect unrotated particles.
      let ctr = u.rotCenter;
      let ro2 = kaloPtRotY(ro - ctr, -u.rot) + ctr;
      let rd2 = kaloPtRotY(rd, -u.rot);
      let gh = kaloPtGridHit(ro2, rd2, hitT, false);
      if (gh.y > 0.5) {
        hitT = gh.x; hitIdx = gh.y - 1.0;
        let pp = parts[u32(hitIdx)];
        hitP = ro + rd * hitT;
        let hp2 = ro2 + rd2 * hitT;
        hitN = kaloPtRotY(normalize(hp2 - pp.xyz), u.rot);
      }
    } else {
      let tm = kaloPtSphHit(ro, rd, u.meshCenter, u.meshRadius);
      if (tm > 1e-3) { hitT = tm; hitP = ro + rd * hitT; hitN = normalize(hitP - u.meshCenter); }
    }
    if (abs(rd.y) > 1e-6) {
      let tg = -ro.y / rd.y;
      if (tg > 1e-3 && tg < hitT) { hitT = tg; hitP = ro + rd * tg; hitN = vec3f(0.0, 1.0, 0.0); isGround = true; hitIdx = -1.0; }
    }
    // (24): BVH geometry competes on t with the analytic /
    // grid / ground hits above (world space in both modes).
    if (u.bvhMode > 0u) {
      let bh = kaloPtTraceBvh(ro, rd, hitT);
      if (bh.prim >= 0) {
        hitT = bh.t; hitP = ro + rd * hitT; hitN = bh.n;
        isGround = false; hitIdx = -1.0;
        hitBvh = true; hitCurve = false; hitStrand = bh.strand; hitTan = bh.tan; hitMat = bh.mat;
      }
      if (u.strandCurves > 0u) {
        let ch = kaloPtCurveHit(ro, rd, hitT);
        if (ch.prim >= 0) {
          hitT = ch.t; hitP = ro + rd * hitT; hitN = ch.n;
          isGround = false; hitIdx = -1.0;
          hitBvh = true; hitCurve = true; hitStrand = ch.strand; hitTan = ch.tan; hitMat = -1;
        }
      }
    }
    // The hit sphere (centre + radius) for the SSS walk: the
    // mesh sphere, or the hit particle rotated into world
    // space in cloud mode.
    var hitC = u.meshCenter; var hitR = u.meshRadius;
    if (hitIdx >= 0.0) {
      let ppw = parts[u32(hitIdx)];
      hitR = ppw.w;
      hitC = select(ppw.xyz, kaloPtRotY(ppw.xyz - u.rotCenter, u.rot) + u.rotCenter, u.mode > 0.5);
    }
    // B5: the participating medium along this segment (delta
    // tracking). A volume event scatters the ray in place and
    // restarts the segment without consuming the bounce.
    if (u.fogDensity > 0.0) {
      let segT = select(80.0, hitT, hitT < 1e29);
      var roF = ro; var rdF = rd; var thrF = thr;
      var colF = out.col; var aovF = out.aov;
      let fogged = kaloPtSampleFog(&roF, &rdF, segT, &thrF, &colF, &aovF, first);
      out.col = colF; out.aov = aovF;
      if (fogged) {
        ro = roF; rd = rdF; thr = thrF;
        b -= 1;
        continue;
      }
      thr = thrF;
    }
    if (hitT > 1e29) {
      // Environment: on the first bounce this is the beauty
      // background; split into the AOV channels by the last
      // bounce kind so diffuse + specular = beauty holds.
      // FIX-F2-ENV: the prototype samples a miss at a fixed
      // roughness of 0.3 (no lastSpec split).
      let env = kaloPtEnvMap(rd, 0.3) * envInt * specTintV;
      out.col += thr * env;
      if (u.aov == 1u && !lastSpec) { out.aov += thr * env; }
      if (u.aov == 2u && lastSpec) { out.aov += thr * env; }
      break;
    }
    let front = dot(rd, hitN) < 0.0;
    let n = select(-hitN, hitN, front);
    // Mask evaluation (unit 1): a particle hit takes its own
    // folded material when the scene carries per-particle
    // materials. Ground / mesh / BVH / curve hits cleared
    // hitIdx, so this fires exactly for particle hits.
    if (u.layerMask == 1u && hitIdx >= 0.0) {
      let lpi = u32(hitIdx + 0.5);
      let lm0 = kaloPtLayerMat(lpi, 0u);
      let lm1 = kaloPtLayerMat(lpi, 1u);
      alb = lm0.rgb; metal = lm0.a; rough = max(lm1.r, 0.03);
      envInt = lm1.g;
      f0 = mix(vec3f(0.08 * u.specularLevel), alb, metal);
    }
    // Phase B unit K: a BVH hit whose instance carries a
    // material record reads the record instead of the scene
    // material (the mask evaluation's BVH form). Reserved
    // record slots (transmission / ior) are not read in v1.
    if (u.bvhMaterials > 0.5 && hitBvh && hitMat >= 0) {
      let bm0 = kaloPtBvhMat(u32(hitMat), 0u);
      let bm1 = kaloPtBvhMat(u32(hitMat), 1u);
      alb = bm0.rgb; metal = bm0.a; rough = max(bm1.r, 0.03);
      envInt = bm1.g;
      f0 = mix(vec3f(0.08 * u.specularLevel), alb, metal);
    }
    // B7: the surface albedo carries the procedural texture.
    var texP = hitP;
    if (u.mode > 0.5 && u.rot != 0.0) { texP = kaloPtRotY(hitP - u.rotCenter, -u.rot) + u.rotCenter; }
    let albT = alb * kaloPtTexFactor(texP) * kaloPtImageFactor(hitP, n, isGround);
    if (first) {
      out.depth = hitT;
      out.idv = select(1.0, 0.0, isGround);
      if (hitIdx >= 0.0) { out.idv = 2.0 + fract(hitIdx * 0.61803398875) * 6.0; }
      // B3 guides + B7 cryptomatte key of the first hit.
      out.gn = n; out.gd = hitT; out.galb = albT;
      out.ckey = select(1.0, 2.0, isGround);
      if (hitIdx >= 0.0) { out.ckey = kaloPtCryptoKey(parts[u32(hitIdx)].xyz); }
      if (u.aov == 3u) { out.aov = n * 0.5 + 0.5; return out; }
      // FIX-F5-AOV: the AOV semantics channels follow the
      // prototype gate's definitions (the port had drifted):
      // depth is 1 - clamp(t / 34) and the ID channel is a
      // grayscale constant per first-hit kind (ground 0.25,
      // particle 0.50, mesh 0.85), not the idv palette.
      if (u.aov == 4u) { out.aov = vec3f(1.0 - clamp(hitT / 34.0, 0.0, 1.0)); return out; }
      if (u.aov == 5u) { out.aov = vec3f(select(select(0.85, 0.5, hitIdx >= 0.0), 0.25, isGround)); return out; }
    }
    // Direct light, next-event estimation. The key light
    // (lights[0]) keeps the Phase C form below; B1 adds the
    // remaining lights, B8 replaces the sum with the reservoir.
    let lp = kaloPtLightPointAt(u.lights[0], hitP);
    let lv = lp - hitP; let dl = length(lv); let ld = lv / max(dl, 1e-6);
    let ndl = max(dot(n, ld), 0.0);
    // FIX-F2-ENV: visibility rays start at the prototype's
    // origin offset (hitP + n * 0.03, bounce origins below use
    // 0.02). The ported 1e-3 offsets left the origins inside
    // the near field of the dense particle cloud, where
    // neighbouring spheres (centre spacing below the diameter,
    // so the cloud overlaps) spuriously occluded the light —
    // worth about -2% on the particles centre mean (shipcheck
    // F3) and nothing measurable on the single mesh sphere.
    let vis = kaloPtVisToPoint(hitP + n * 0.03, lp);
    let att = u.lights[0].intensity / (1.0 + 0.012 * dl * dl);
    if (hitCurve) {
      // PBR-W2 bundle B: the hair BSDF replaces the surface
      // shading at curve hits. Direct light via the Chiang
      // evaluation over all lights (visibility carries the
      // (24) BVH occlusion); continuation sampled from the
      // R class only (recorded truncation). Hair rides
      // neither AOV bucket (the prototype's recorded form).
      out.col += thr * kaloHairDirect(hitP, hitTan, hitN, rd, specTintV);
      let W2 = normalize(cross(hitTan, hitN));
      var aIn2 = vec2f(dot(rd, hitN), dot(rd, W2));
      let al2 = length(aIn2);
      if (al2 < 1e-5) { thr = vec3f(0.0); }
      else {
        aIn2 /= al2;
        let hpR = kaloHairPath2D(0, aIn2, kaloHairSigmaA());
        let si2 = dot(rd, hitTan);
        let ci2 = sqrt(max(1.0 - si2 * si2, 0.0));
        let cenR = -si2 * cos(2.0 * u.hairTilt) + ci2 * sin(2.0 * u.hairTilt);
        let g1 = max(kaloPtRnd(), 1e-6);
        let g2 = kaloPtRnd();
        let gs = sqrt(-2.0 * log(g1)) * cos(6.2831853 * g2);
        let soS = clamp(cenR + gs * max(u.hairRough, 0.02), -0.999, 0.999);
        let coS = sqrt(1.0 - soS * soS);
        rd = normalize(hitTan * soS + (hitN * hpR.outA.x + W2 * hpR.outA.y) * coS);
        thr *= hpR.att / max(ci2, 0.25);
        ro = hitP + hitN * 0.02;
        lastSpec = true;
        medDepth = 0;
      }
    } else if (isGround) {
      // The caustic term is added ungated: it is light that
      // arrives THROUGH the sphere, so multiplying it by the
      // ground point's direct-light visibility would cancel it
      // exactly where the sphere's shadow puts it (verified
      // review S3 #9). Where the point is lit (vis 1) or no
      // caustic stands (caust 0) this equals the prototype's
      // gated form unchanged.
      let gtex = kaloPtTexFactor(vec3f(hitP.x, 0.0, hitP.z));
      // Phase B unit B: the ground branch never reads albT,
      // so the image factor multiplies here directly, beside
      // the procedural factor it mirrors.
      let gimg = kaloPtImageFactor(hitP, n, true);
      // FIX-F2-ENV: the ground's direct light follows the
      // prototype's form — each light contributes
      // col * ndl * att * (0.10 + 0.90 * vis), and the sum takes
      // a +0.30 environment term inside the 0.055 * gtex factor.
      // The caustic term stays folded into the key light's
      // factor, ungated (review S3 #9 above): at vis 1 the
      // factor is 1.0 + caust exactly as before.
      var glight = u.lights[0].col * specTintV * (ndl * att * (0.10 + 0.90 * vis + caust));
      // REVIEW2B-S3-9: caust is consumed here - clear it so a
      // later ground hit on the same path (the ground hit
      // continues the path by GGX reflection) does not add the
      // same caustic a second time. The primary flow (the first
      // hit computes it, the first ground hit applies it) is
      // unchanged; single-ground-hit paths are identical.
      caust = 0.0;
      for (var li = 1; li < 256; li++) {
        if (li >= i32(u.lightCount)) { break; }
        let lg = kaloPtLightAt(li);
        let lp2 = kaloPtLightPointAt(lg, hitP);
        let lv2 = lp2 - hitP; let dl2 = length(lv2); let ld2 = lv2 / max(dl2, 1e-6);
        let ndl2 = max(ld2.y, 0.0);
        if (ndl2 > 0.0) {
          let vis2 = kaloPtVisToPoint(hitP + n * 0.03, lp2);
          let att2 = lg.intensity / (1.0 + 0.012 * dl2 * dl2);
          glight += lg.col * specTintV * (ndl2 * att2 * (0.10 + 0.90 * vis2));
        }
      }
      var gdir = thr * vec3f(0.055) * gtex * gimg * (glight + vec3f(0.30));
      if (u.causticMode == 1u && trans > 0.01) {
        // B9 physical caustics: bilinear read of the photon
        // grid, keyed to the key light's sampled attenuation
        // (the product's direct-light form).
        let btint = pow(clamp(u.baseColor, vec3f(0.03), vec3f(1.0)), vec3f(0.8));
        let guv = (hitP.xz + vec2f(22.0)) / 44.0 * 256.0 - 0.5;
        let g0 = vec2i(floor(guv)); let gf = fract(guv);
        var gv = 0.0;
        for (var oy = 0; oy < 2; oy++) {
          for (var ox = 0; ox < 2; ox++) {
            let cx = clamp(g0.x + ox, 0, 255); let cy = clamp(g0.y + oy, 0, 255);
            let wgt = select(1.0 - gf.x, gf.x, ox == 1) * select(1.0 - gf.y, gf.y, oy == 1);
            gv += f32(causticGrid[cy * 256 + cx]) * wgt;
          }
        }
        let caustic = (gv / 4096.0) / max(u.photonTotal, 1.0) * u.causticScale * trans;
        gdir += thr * btint * specTintV * (caustic * att * ndl);
      }
      out.col += gdir;
      if (u.aov == 1u) { out.aov += gdir; }
      // FIX-F2-ENV: the prototype's ground bounce — throughput
      // 0.40 * gtex and a GGX reflection at roughness 0.30
      // instead of a cosine bounce; a reflected ray that dives
      // below the plane ends the path, as in the prototype.
      thr *= vec3f(0.40) * gtex * gimg;
      ro = hitP + n * 0.02;
      rd = kaloPtGgxDir(n, -rd, 0.30); lastSpec = true;
      medDepth = 0;
      if (rd.y < 0.0) { break; }
    } else {
      // Phase B unit D: the emissive term (Le) of the mesh
      // sphere. Front faces only (a transmission exit hit
      // does not emit). The weight is the v1 balance form:
      // full for camera and specular-chain arrivals (the
      // light sampler cannot reach those paths), one half
      // when the sphere also stands in the light list (the
      // direct loops sample the same surface there).
      if (u.emissive > 0u && !isGround && hitIdx < 0.0 && !hitBvh && dot(hitN, rd) < 0.0) {
        var leW = 1.0;
        if (b > 0 && !lastSpec && u.emissiveReg > 0u) { leW = 0.5; }
        out.col += thr * u.emissiveCol * (u.emissiveIntensity * leW);
      }
      // FIX-F6-GLASS: Beer absorption for the segment just
      // travelled inside the medium, in the prototype's form —
      // pow of the clamped base colour over the segment length,
      // applied at every interior hit before the direct light.
      // The ported form applied an exp factor once, inside the
      // transmission branch at the exit hit only.
      if (medDepth > 0) {
        let absorb = pow(clamp(alb, vec3f(0.03), vec3f(1.0)), vec3f(hitT * 0.14));
        thr *= absorb;
      }
      // Phase B unit L: a crossing whose far side is the
      // same medium as the near side is not an interface —
      // the stack updates (reference-counted) and the ray
      // passes straight through: no direct light and no
      // bounce selection at the internal surface.
      var medPass = false;
      if (trans > 0.01 && metal < 0.5 && !hitBvh) {
        let hitMed = select(1u, 2u, hitIdx >= 0.0);
        var nearMed = kaloPtMedTop(&medStack, &medDepth);
        var farMed = hitMed;
        if (!front) {
          nearMed = hitMed;
          farMed = kaloPtMedFarAfterPop(&medStack, &medDepth, hitMed);
        }
        if (nearMed == farMed && nearMed != 0u) {
          if (front) { kaloPtMedPush(&medStack, &medDepth, hitMed); }
          else { kaloPtMedPop(&medStack, &medDepth, hitMed); }
          ro = hitP + rd * 0.02;
          lastSpec = true;
          medPass = true;
        }
      }
      if (!medPass) {
      let v = -rd;
      var dirDif = vec3f(0.0);
      var dirSpc = vec3f(0.0);
      if (u.restir == 1u && u.lightCount > 0u) {
        // B8: the ReSTIR DI reservoir core — one unshadowed
        // candidate per light, a single visibility ray for the
        // winner, W = wSum / max(phat, 1e-9) — the weight
        // estimates the full light sum F (no 1/L factor;
        // B8 weight convention as determined 2026-12-14).
        var wSum = 0.0; var winPhat = 0.0;
        var winCd = vec3f(0.0); var winCs = vec3f(0.0); var winLp = vec3f(0.0);
        var winLi = -1;
        for (var li = 0; li < 256; li++) {
          if (li >= i32(u.lightCount)) { break; }
          let lg = kaloPtLightAt(li);
          let lp2 = kaloPtLightPointAt(lg, hitP);
          let ev = kaloPtEvalCand(lg, lp2, hitP, n, v, albT, f0, rough, metal, trans, specTintV);
          let phat = ev.phat;
          if (phat <= 0.0) { continue; }
          wSum += phat;
          if (kaloPtRnd() * wSum < phat) { winPhat = phat; winCd = ev.cd; winCs = ev.cs; winLp = lp2; winLi = li; }
        }
        let reuseF = first && (u.restirTemporal > 0.5 || u.restirSpatial > 0.5);
        if (!reuseF) {
          if (winPhat > 0.0) {
            let visW = kaloPtVisToPoint(hitP + n * 0.03, winLp);
            let wgt = wSum / max(winPhat, 1e-9);
            dirDif = thr * winCd * visW * wgt;
            dirSpc = thr * winCs * visW * wgt;
          }
        } else {
          // Unit F: merge the initial reservoir with the
          // previous batch's records (primary hits only).
          // Explicit merge denominator (theory note A-4,
          // conclusion 2): every source is re-evaluated at
          // this point, a_s = c_s * W_s * h_d(Y_s), A = sum
          // a_s, C = sum c_s, the winner is drawn in
          // proportion to a_s, and the completed weight is
          // W_d = A / (C * max(h_d(Y_d), 1e-9)), so the
          // invariant W_d * C * h_d(Y_d) = A holds by
          // construction. The initial reservoir always takes
          // part with c = 1 (the support-coverage floor);
          // reused sources are capped at M_CAP = 20 per
          // batch (D1, same cap for time and space). The
          // confidence C is a merge weight, NOT an
          // independent sample count (design 3.7), and the
          // stored C is the uncapped sum — the cap applies
          // when the record is used as a source. A source
          // that passes the validity checks but re-evaluates
          // to h_d = 0 adds its confidence but no
          // contribution and cannot win; a source that fails
          // the checks adds neither (design 3.5). Spatial
          // reuse can carry a structural negative bias where
          // the source's and destination's supports disagree
          // (design 3.7); temporal reuse at the same pixel of
          // the same scene has matching support and does not
          // carry that bias, given generation invalidation.
          // The 1e-9 floor changes the estimator on tiny
          // target domains exactly as in the initial
          // reservoir (B8 floor, kept).
          let curBatch = u.sampleStart / 4u;
          var cLp: array<vec3f, 5>;
          var cW: array<f32, 5>;
          var cCf: array<f32, 5>;
          var cLi: array<i32, 5>;
          var nC = 0;
          if (u.restirTemporal > 0.5) {
            let rec = kaloPtRestirLoad(pxIdx);
            if (kaloPtRestirUsable(rec, curBatch)) {
              cLp[nC] = rec.lp; cW[nC] = rec.w; cCf[nC] = rec.c; cLi[nC] = i32(rec.li); nC += 1;
            }
          }
          if (u.restirSpatial > 0.5) {
            // The 4 neighbours of the PREVIOUS batch only
            // (the current batch is never read), in the
            // fixed order left, right, up, down (D4). The
            // selection is deterministic and draws nothing.
            for (var k = 0; k < 4; k++) {
              var nx = i32(px); var ny = i32(py);
              if (k == 0) { nx -= 1; } else if (k == 1) { nx += 1; } else if (k == 2) { ny -= 1; } else { ny += 1; }
              if (nx < 0 || ny < 0 || nx >= i32(u.resX) || ny >= i32(u.resY)) { continue; }
              let rec = kaloPtRestirLoad(u32(ny) * u.resX + u32(nx));
              if (!kaloPtRestirUsable(rec, curBatch)) { continue; }
              if (distance(rec.hitP, hitP) > 0.02 * u.meshRadius) { continue; }
              if (dot(rec.nrm, n) < 0.9) { continue; }
              cLp[nC] = rec.lp; cW[nC] = rec.w; cCf[nC] = rec.c; cLi[nC] = i32(rec.li); nC += 1;
            }
          }
          var sA: array<f32, 6>;
          var sCd: array<vec3f, 6>;
          var sCs: array<vec3f, 6>;
          var sLp: array<vec3f, 6>;
          var sH: array<f32, 6>;
          var sLi: array<i32, 6>;
          var nSrc = 0;
          var mA = 0.0; var mC = 0.0;
          if (winPhat > 0.0) {
            // Source 0: the initial reservoir itself,
            // c_0 = 1, a_0 = W_0 * h_d(Y_0) = wSum (the
            // reservoir identity), kept in the factored
            // form so the invariant reads uniformly.
            let w0 = wSum / max(winPhat, 1e-9);
            let a0 = 1.0 * w0 * winPhat;
            sA[nSrc] = a0; sCd[nSrc] = winCd; sCs[nSrc] = winCs; sLp[nSrc] = winLp; sH[nSrc] = winPhat; sLi[nSrc] = winLi;
            nSrc += 1; mA += a0; mC += 1.0;
          }
          for (var k = 0; k < nC; k++) {
            let ev = kaloPtEvalCand(kaloPtLightAt(cLi[k]), cLp[k], hitP, n, v, albT, f0, rough, metal, trans, specTintV);
            let ck = min(cCf[k], 20.0);
            let ak = ck * cW[k] * ev.phat;
            sA[nSrc] = ak; sCd[nSrc] = ev.cd; sCs[nSrc] = ev.cs; sLp[nSrc] = cLp[k]; sH[nSrc] = ev.phat; sLi[nSrc] = cLi[k];
            nSrc += 1; mA += ak; mC += ck;
          }
          if (mA > 0.0) {
            // One draw from this sample's stream, continuing
            // behind the initial reservoir's draws.
            var win = 0;
            for (var k = 0; k < nSrc; k++) { if (sA[k] > 0.0) { win = k; } }
            let pick = kaloPtRnd() * mA;
            var run = 0.0;
            for (var k = 0; k < nSrc; k++) {
              run += sA[k];
              if (pick < run) { win = k; break; }
            }
            let wD = mA / (mC * max(sH[win], 1e-9));
            let visW = kaloPtVisToPoint(hitP + n * 0.03, sLp[win]);
            dirDif = thr * sCd[win] * visW * wD;
            dirSpc = thr * sCs[win] * visW * wD;
            out.rLp = sLp[win]; out.rW = wD;
            out.rHitP = hitP; out.rWSum = mA;
            out.rN = n; out.rC = mC;
            out.rLi = u32(sLi[win]); out.rValid = 1u;
          }
        }
      } else {
        for (var li = 0; li < 256; li++) {
          if (li >= i32(u.lightCount)) { break; }
          let lg = kaloPtLightAt(li);
          let lp2 = kaloPtLightPointAt(lg, hitP);
          let lv2 = lp2 - hitP; let dl2 = length(lv2); let ld2 = lv2 / max(dl2, 1e-6);
          let ndl2 = max(dot(n, ld2), 0.0);
          if (ndl2 <= 0.0) { continue; }
          let vis2 = kaloPtVisToPoint(hitP + n * 0.03, lp2);
          let att2 = lg.intensity / (1.0 + 0.012 * dl2 * dl2);
          let hv2 = kaloPtSafeNorm(v + ld2);
          // FIX-F2-ENV: the prototype's direct specular form
          // (D * 0.22 * Schlick-F * PI * ndl, folded convention),
          // replacing f0 * D * ndh^3 * 6.0 with no ndl factor.
          let ndh2 = max(dot(n, hv2), 0.0);
          let hdv2 = max(dot(hv2, v), 0.0);
          var fres2 = f0 + (vec3f(1.0) - f0) * pow(1.0 - hdv2, 5.0);
          if (u.iridescence > 0.001) {
            fres2 = mix(fres2, kaloPtFilmFresnel(hdv2), u.iridescence * (1.0 - metal));
          }
          var dSpc2 = kaloPtDGgx(ndh2, rough);
          if (u.anisotropy > 0.001) { dSpc2 = kaloPtDaniso(n, hv2, rough); }
          let sp2v = fres2 * (dSpc2 * 0.22 * 3.14159265 * ndl2);
          // FIX-F6-GLASS: the prototype's (1 - transmission)
          // gate on the direct diffuse (a fully transmissive
          // surface has no direct diffuse of its own).
          dirDif += thr * (albT * (1.0 - metal) * (1.0 - trans) * ndl2) * vis2 * att2 * lg.col * specTintV;
          dirSpc += thr * sp2v * vis2 * att2 * lg.col * specTintV;
          if (u.sheen > 0.001) {
            // PBR-W2 (15): Charlie + Neubelt sheen on the
            // surface albedo, the prototype's folded form; it
            // rides the specular side (the AOV split follows).
            dirSpc += thr * albT * kaloPtSheenDV(ndh2, ndl2, max(dot(n, v), 0.0)) * ndl2 * vis2 * att2 * lg.col * specTintV * 3.14159265 * u.sheen;
          }
        }
      }
      let dirAll = dirDif + dirSpc;
      out.col += dirAll;
      if (u.aov == 1u) { out.aov += dirDif; }
      if (u.aov == 2u) { out.aov += dirSpc; }
      // Analytic caustic: focused light through the dielectric.
      // B9: stands only in causticMode 'approx' (0); 'physical'
      // reads the photon grid on the ground, 'off' removes it.
      // REVIEW2B-S3-9: gate the term to mesh mode. The analytic
      // caustic is computed from the mesh sphere's uniforms
      // (u.meshCenter / u.meshRadius); with no mode gate it also
      // stood in cloud mode (u.mode > 0.5), where the hit is a
      // particle and the term came from a sphere the path never
      // touched. The formula is unchanged - the gate only keeps
      // the term from standing where its geometry does not exist.
      if (trans > 0.01 && b == 0 && front && !hitBvh && u.causticMode == 0u && u.mode < 0.5) {
        let refr = refract(rd, n, 1.0 / iorL);
        if (dot(refr, refr) > 0.5) {
          let exitP = hitP + refr * (u.meshRadius * 1.15);
          let cg = kaloPtSphHit(exitP, ld, u.meshCenter, u.meshRadius);
          var tg2 = -1.0;
          if (cg < 0.0 && abs(ld.y) > 1e-6) { tg2 = -(exitP.y) / ld.y; }
          if (tg2 > 0.0) {
            let gp = exitP + ld * tg2;
            let rr = length(gp.xz - u.meshCenter.xz);
            let ring = exp(-pow((rr - u.meshRadius * 0.55) / (u.meshRadius * 0.30), 2.0));
            caust = ring * 1.6 * vis;
          }
        }
      }
      // FIX-F2-ENV: the Schlick F at this hit, shared by the
      // prototype-form bounce selection below.
      let fsch = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
      // BSDF sampling: the B4 SSS walk first while it stands,
      // then the transmission branch, else GGX / cosine.
      if (u.sss > 0.0 && !hitBvh && kaloPtRnd() < u.sss) {
        var nro = ro; var nrd = rd; var nthr = thr;
        let sssOk = kaloPtWalkSss(hitP, n, front, hitC, hitR, clamp(albT, vec3f(0.02), vec3f(1.0)), &nro, &nrd, &nthr);
        ro = nro; rd = nrd; thr = nthr; lastSpec = false;
        medDepth = 0;
        if (!sssOk) { break; }
      } else if (trans > 0.01 && metal < 0.5 && !hitBvh && kaloPtRnd() < trans) {
        // FIX-F6-GLASS: the prototype's transmission branch
        // form — metallic gate, a Schlick split to a mirror
        // reflection inside the branch, a per-path hero band
        // (throughput x3 in one channel, deta 0.988/1.0/1.012)
        // and 0.02 ray origins on both outcomes. The ported
        // form had no metallic gate, fell back to a GGX
        // reflection on refraction failure, and drew the
        // dispersion band per hit (a ~0.5/channel tint
        // compounding at every internal hit). Beer stands at
        // the top of the hit processing now, also in the
        // prototype's form; 'inside' follows the prototype
        // (refraction keeps the entering state, the mirror
        // reflection negates it).
        // Phase B unit L: the IOR ratio is taken against
        // the medium on the far side of the interface (the
        // stack top after the crossing), not always air.
        let hitMed = select(1u, 2u, hitIdx >= 0.0);
        var nearMed = kaloPtMedTop(&medStack, &medDepth);
        var farMed = hitMed;
        if (!front) {
          nearMed = hitMed;
          farMed = kaloPtMedFarAfterPop(&medStack, &medDepth, hitMed);
        }
        let eta = select(iorL, 1.0, nearMed == 0u) / select(iorL, 1.0, farMed == 0u);
        var refr = refract(rd, n, eta);
        if (dot(refr, refr) < 0.001 || kaloPtRnd() < fsch) {
          rd = normalize(reflect(rd, n)); lastSpec = true;
          ro = hitP + n * 0.02;
          // (unit L: a reflection does not cross the
          // interface — the medium stack is unchanged.)
        } else {
          if (u.quality > 2.5 && u.spectral == 0u) {
            if (waveB < 0.0) {
              waveB = kaloPtRnd();
              if (waveB < 0.3333) { thr *= vec3f(3.0, 0.0, 0.0); }
              else if (waveB < 0.6667) { thr *= vec3f(0.0, 3.0, 0.0); }
              else { thr *= vec3f(0.0, 0.0, 3.0); }
            }
            var deta = 1.0;
            if (waveB < 0.3333) { deta = 0.988; } else if (waveB >= 0.6667) { deta = 1.012; }
            let refr2 = refract(rd, n, eta * deta);
            if (dot(refr2, refr2) > 0.001) { refr = refr2; }
          }
          rd = normalize(refr);
          ro = hitP - n * 0.02;
          lastSpec = true;
          if (front) { kaloPtMedPush(&medStack, &medDepth, hitMed); }
          else { kaloPtMedPop(&medStack, &medDepth, hitMed); }
        }
      } else if (kaloPtRnd() < clamp(0.25 + 0.75 * max(metal, fsch), 0.05, 1.0)) {
        // FIX-F2-ENV: the prototype's bounce selection
        // (specProb from Fsch) and throughputs — specular
        // mix(Fsch, alb, metal), diffuse alb * (1 - metal) *
        // (1 - trans) — replacing the fixed 50/50 choice with
        // a 0.9 specular throughput.
        rd = kaloPtGgxDir(n, v, rough); lastSpec = true;
        thr *= mix(vec3f(fsch), albT, metal);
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
      let p = max(thr.r, max(thr.g, thr.b));
      if (kaloPtRnd() > p) { break; }
      thr /= max(p, 0.05);
    }
  }
  return out;
}

@compute @workgroup_size(8, 8)
fn kaloPtMain(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= u.resX || gid.y >= u.resY) { return; }
  let idx = gid.y * u.resX + gid.x;
  let SPP = 4u;
  var acc = vec3f(0.0); var aovA = vec3f(0.0);
  var gAcc = vec4f(0.0);
  var aAcc = vec3f(0.0);
  var ck1 = 0.0; var cc1 = 0.0; var ck2 = 0.0; var cc2 = 0.0;
  var added = 0u;
  var lastT: KaloPtTraceOut;
  var tracedLast = false;
  for (var s = 0u; s < SPP; s++) {
    kaloPtSeed(gid.x, gid.y, u.sampleStart + s);
    // B2: pixels whose adaptive target is already met add no
    // further samples (their seeds stay aligned: the seed is
    // set before the skip, exactly as an untraced sample).
    if (u.adapt == 1u && (u.sampleStart + s) >= targets[idx]) { continue; }
    let jx = (f32(gid.x) + kaloPtRnd()) / f32(u.resX) * 2.0 - 1.0;
    let jy = 1.0 - (f32(gid.y) + kaloPtRnd()) / f32(u.resY) * 2.0;
    var ro = u.camPosW;
    var rd = normalize(u.camFwd + u.camRight * (jx / u.focal) + u.camUp * (jy / u.focal));
    if (u.aperture > 0.001) {
      let aa = 6.2831853 * kaloPtRnd(); let rr = u.aperture * 0.05 * sqrt(kaloPtRnd());
      let off = u.camRight * (cos(aa) * rr) + u.camUp * (sin(aa) * rr);
      ro = u.camPosW + off;
      let fp = u.camPosW + rd * u.focusDist;
      rd = normalize(fp - ro);
    }
    let t = kaloPtTrace(ro, rd, idx, gid.x, gid.y);
    if (s == SPP - 1u) { lastT = t; tracedLast = true; }
    acc += t.col;
    aovA += t.aov;
    added += 1u;
    gAcc += vec4f(t.gn, t.gd);
    aAcc += t.galb;
    if (u.adapt == 1u) {
      let lum = dot(t.col, vec3f(0.2126, 0.7152, 0.0722));
      sqAcc[idx * 4u + 0u] += t.col.r * t.col.r;
      sqAcc[idx * 4u + 1u] += t.col.g * t.col.g;
      sqAcc[idx * 4u + 2u] += t.col.b * t.col.b;
      sqAcc[idx * 4u + 3u] += lum * lum;
    }
    kaloPtCryptoMerge(&ck1, &cc1, &ck2, &cc2, t.ckey, 1.0);
  }
  // Unit F (I2): the batch's record for this pixel is the
  // LAST sample's merged result. A pixel whose last sample
  // was skipped by the adaptive rule writes nothing, so its
  // previous record stands and ages out by the batch-gap
  // rule. Written only when reuse stands, so reuse-off
  // batches never touch the record textures.
  if (tracedLast && u.restir == 1u && (u.restirTemporal > 0.5 || u.restirSpatial > 0.5)) {
    let tc = vec2i(i32(gid.x), i32(gid.y));
    textureStore(restirCurData0, tc, vec4f(lastT.rLp, lastT.rW));
    textureStore(restirCurData1, tc, vec4f(lastT.rHitP, lastT.rWSum));
    textureStore(restirCurData2, tc, vec4f(lastT.rN, lastT.rC));
    textureStore(restirCurMeta, tc, vec4u(lastT.rLi, u.restirGen, u.sampleStart / 4u, lastT.rValid));
  }
  accum[idx * 4u + 0u] += acc.r;
  accum[idx * 4u + 1u] += acc.g;
  accum[idx * 4u + 2u] += acc.b;
  accum[idx * 4u + 3u] += f32(added);
  aovAcc[idx * 4u + 0u] += aovA.r;
  aovAcc[idx * 4u + 1u] += aovA.g;
  aovAcc[idx * 4u + 2u] += aovA.b;
  aovAcc[idx * 4u + 3u] += f32(added);
  guideAcc[idx * 8u + 0u] += gAcc.x;
  guideAcc[idx * 8u + 1u] += gAcc.y;
  guideAcc[idx * 8u + 2u] += gAcc.z;
  guideAcc[idx * 8u + 3u] += gAcc.w;
  // Phase B unit H: the OIDN albedo guide (second half of the
  // stride-8 guide record) accumulates only when the denoise
  // model selects it (zero cost otherwise).
  if (u.oidnGuides > 0.5) {
    guideAcc[idx * 8u + 4u] += aAcc.x;
    guideAcc[idx * 8u + 5u] += aAcc.y;
    guideAcc[idx * 8u + 6u] += aAcc.z;
  }
  // B7: fold this batch's top-2 into the pixel's stored pair.
  var bk1 = cryptoAcc[idx * 4u + 0u]; var bc1 = cryptoAcc[idx * 4u + 1u];
  var bk2 = cryptoAcc[idx * 4u + 2u]; var bc2 = cryptoAcc[idx * 4u + 3u];
  kaloPtCryptoMerge(&bk1, &bc1, &bk2, &bc2, ck1, cc1);
  kaloPtCryptoMerge(&bk1, &bc1, &bk2, &bc2, ck2, cc2);
  cryptoAcc[idx * 4u + 0u] = bk1;
  cryptoAcc[idx * 4u + 1u] = bc1;
  cryptoAcc[idx * 4u + 2u] = bk2;
  cryptoAcc[idx * 4u + 3u] = bc2;
}
`;

// ── WGSL: present (tone map once, at the end) ───────────────

export const PBR_RENDER_PRESENT_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> accum: array<f32>;
@group(0) @binding(1) var<uniform> pb: vec4f;
@group(0) @binding(2) var<storage, read> aovAcc: array<f32>;
@group(0) @binding(3) var<storage, read> cryptoAcc: array<f32>;
@group(0) @binding(4) var<storage, read> denIn: array<f32>;
@group(0) @binding(5) var<uniform> pb2: vec4f;
fn kaloPtAces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
@fragment
fn kaloPtPresentMain(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let resX = max(u32(pb.y), 1u); let resY = max(u32(pb.z), 1u);
  let x = min(u32(pos.x), resX - 1u); let y = min(u32(pos.y), resY - 1u);
  let idx = (y * resX + x) * 4u;
  let total = max(pb.x, 1.0);
  let aov = pb.w;
  if (aov > 5.5) {
    // B7 cryptomatte (AOV 6 / 7): hashed colour of the
    // selected key, weighted by its sample coverage.
    let k1 = cryptoAcc[idx]; let c1 = cryptoAcc[idx + 1u];
    let k2 = cryptoAcc[idx + 2u]; let c2 = cryptoAcc[idx + 3u];
    let key = select(k1, k2, aov > 6.5);
    let cov = select(c1, c2, aov > 6.5) / max(c1 + c2, 1.0);
    let col = vec3f(fract(key * 0.61803398875), fract(key * 0.31830988), fract(key * 0.14112001));
    return vec4f(clamp(col * cov + vec3f(0.08), vec3f(0.0), vec3f(1.0)), 1.0);
  }
  if (pb2.x > 0.5 && aov < 0.5) {
    // B3: the denoised beauty (denIn carries filtered sums at
    // the accumulation count scale, like accum).
    let lin = vec3f(denIn[idx], denIn[idx + 1u], denIn[idx + 2u]) / max(denIn[idx + 3u], 1.0);
    return vec4f(pow(kaloPtAces(lin), vec3f(0.4545)), 1.0);
  }
  if (aov > 2.5) {
    // Data AOVs (Normal / Depth / ID) present raw.
    let c = vec3f(aovAcc[idx], aovAcc[idx + 1u], aovAcc[idx + 2u]) / total;
    return vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), 1.0);
  }
  if (aov > 0.5) {
    let lin = vec3f(aovAcc[idx], aovAcc[idx + 1u], aovAcc[idx + 2u]) / total;
    return vec4f(pow(kaloPtAces(lin), vec3f(0.4545)), 1.0);
  }
  let lin = vec3f(accum[idx], accum[idx + 1u], accum[idx + 2u]) / total;
  return vec4f(pow(kaloPtAces(lin), vec3f(0.4545)), 1.0);
}
`;

// ── WGSL: B9 photon kernel (physical caustics) ──────────────
//
// Photons leave the key light's disc, refract through the mesh
// sphere twice and land on the ground grid (256x256 over the
// [-22, 22]^2 square, fixed point x4096 per photon). Casters
// are the mesh sphere only (the prototype stage's scope). The
// struct copy below is this module's own (separate shader
// module, same uniform buffer).

export const PBR_RENDER_PHOTON_WGSL = /* wgsl */ `
struct KaloPtLight { pos: vec3f, intensity: f32, col: vec3f, radius: f32 };
struct KaloPtU {
  camPosW: vec3f, camFwd: vec3f, camRight: vec3f, camUp: vec3f,
  lightPosW: vec3f, sunDir: vec3f,
  baseColor: vec3f, metallic: f32,
  roughness: f32, envIntensity: f32, lightIntensity: f32, transmission: f32,
  ior: f32, quality: f32, envRot: f32, bounces: f32,
  aperture: f32, focusDist: f32, mode: f32, pRadius: f32,
  sampleStart: u32, resX: u32, resY: u32, aov: u32,
  rot: f32, lightRadius: f32, focal: f32, padF: f32, meshCenter: vec3f, meshRadius: f32,
  gridMin: vec3f, gridCell: f32,
  gridDim: u32, restirGen: u32, pad2: u32, pad3: u32,
  rotCenter: vec3f, padR: f32,
  lights: array<KaloPtLight, 4>,
  lightCount: u32, adapt: u32, spectral: u32, specDisp: f32,
  fogColor: vec3f, fogDensity: f32,
  fogG: f32, restir: u32, causticMode: u32, texMode: u32,
  texScale: f32, texB: f32, causticScale: f32, photonTotal: f32,
  sss: f32, sssRadius: f32, manyLights: f32, restirSpatial: f32,
  volCenter: vec3f, volRadius: f32,
  sheen: f32, sheenRoughness: f32, anisotropy: f32, anisotropyRotation: f32,
  iridescence: f32, iridescenceIor: f32, iridescenceThickness: f32, restirTemporal: f32,
  // (24) block (bytes 512..527): BVH path flags, patched by the
  // renderer per scene (extension on AND data installed).
  bvhMode: u32, strandCurves: u32, envImage: f32, texImageScale: f32,
  hairRough: f32, hairMelanin: f32, hairPheo: f32, hairTilt: f32,
  // Mask evaluation (unit 1) block (bytes 544..559).
  layerMask: u32, samplerPcg: f32, oidnGuides: f32, texImage: f32,
  // Phase B unit D block (bytes 560..591).
  emissiveCol: vec3f, emissiveIntensity: f32,
  emissive: u32, emissiveReg: u32, padD1: f32, padD2: f32,
  // Phase B unit G block (bytes 592..623).
  fogGrid: f32, causticParticleCount: f32, bvhMaterials: f32, causticParticles: f32,
  fogBoxMin: vec3f, fogBoxSpan: f32,
  specularLevel: f32, clearcoat: f32, clearcoatRoughness: f32, subsurface: f32,
};
@group(0) @binding(0) var<uniform> u: KaloPtU;
@group(0) @binding(1) var<storage, read_write> causticGridW: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read> phParts: array<vec4f>;
@group(0) @binding(3) var<storage, read> phCum: array<f32>;

var<private> gPhSeed: u32;
fn kaloPhSeed(s: u32) {
  if (u.samplerPcg > 0.5) {
    var x = s * 2654435761u + 1442695041u;
    x = x * 747796405u + 2891336453u;
    let w = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
    gPhSeed = (w >> 22u) ^ w;
  } else {
    gPhSeed = s * 2654435761u + 1u;
  }
}
fn kaloPhRnd() -> f32 {
  if (u.samplerPcg > 0.5) {
    gPhSeed = gPhSeed * 747796405u + 2891336453u;
    let w = ((gPhSeed >> ((gPhSeed >> 28u) + 4u)) ^ gPhSeed) * 277803737u;
    return min(f32((w >> 22u) ^ w) * (1.0 / 4294967296.0), 0.99999994);
  }
  gPhSeed = gPhSeed * 1664525u + 1013904223u;
  return f32(gPhSeed >> 8u) / 16777216.0;
}
fn kaloPhSphHit(ro: vec3f, rd: vec3f, c: vec3f, r: f32) -> f32 {
  let oc = ro - c;
  let b = dot(oc, rd);
  let cc = dot(oc, oc) - r * r;
  let h = b * b - cc;
  if (h < 0.0) { return -1.0; }
  let s = sqrt(h);
  let t0 = -b - s;
  if (t0 > 1e-3) { return t0; }
  let t1 = -b + s;
  if (t1 > 1e-3) { return t1; }
  return -1.0;
}
fn kaloPhRotY(v: vec3f, a: f32) -> vec3f {
  let c = cos(a); let s = sin(a);
  return vec3f(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}
fn kaloPhTangent(n: vec3f) -> vec3f {
  let a = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(n.y) > 0.9);
  return normalize(cross(a, n));
}

@compute @workgroup_size(64)
fn kaloPhMain(@builtin(global_invocation_id) gid: vec3u) {
  kaloPhSeed(gid.x + u.sampleStart + u32(u.photonTotal));
  let lg = u.lights[0];
  var cen = u.meshCenter;
  var rad = u.meshRadius;
  if (u.causticParticles > 0.5) {
    // Phase B unit I: particle casters. Pick one particle with
    // probability exactly proportional to its disc area
    // (binary search over the host-built cumulative r^2 table
    // at binding 3), then cast through it on the shared path
    // below, exactly like the analytic sphere. The pick runs
    // only when the host's actual particle count (uniform
    // causticParticleCount) is non-zero: the buffer length is
    // not a signal, because an empty scene installs a
    // one-element stand-in buffer whose zeroed entry would
    // replace the mesh caster (§5.5 fix).
    let pn = u32(u.causticParticleCount);
    if (pn > 0u) {
      let tgt = kaloPhRnd() * phCum[pn - 1u];
      var lo = 0u; var hi = pn - 1u;
      while (lo < hi) {
        let mid = (lo + hi) / 2u;
        if (phCum[mid] <= tgt) { lo = mid + 1u; } else { hi = mid; }
      }
      let pick = phParts[lo];
      cen = pick.xyz;
      if (u.mode > 0.5) {
        cen = kaloPhRotY(cen - u.rotCenter, u.rot) + u.rotCenter;
      }
      rad = pick.w;
    }
  }
  // Origin: a point on the key light's disc, facing the sphere.
  let toC = normalize(cen - lg.pos);
  let lt = kaloPhTangent(toC); let lb = cross(toC, lt);
  let la = 6.2831853 * kaloPhRnd(); let lr = lg.radius * sqrt(kaloPhRnd());
  let origin = lg.pos + (lt * cos(la) + lb * sin(la)) * lr;
  // Aim at a jittered point inside the sphere's disc.
  let ja = 6.2831853 * kaloPhRnd(); let jr = rad * 0.95 * sqrt(kaloPhRnd());
  let aim = cen + (lt * cos(ja) + lb * sin(ja)) * jr;
  let dir = normalize(aim - origin);
  let t1 = kaloPhSphHit(origin, dir, cen, rad);
  if (t1 < 0.0) { return; }
  let p1 = origin + dir * t1;
  let n1 = normalize(p1 - cen);
  let r1 = refract(dir, n1, 1.0 / u.ior);
  if (dot(r1, r1) < 0.5) { return; }
  let t2 = kaloPhSphHit(p1 - n1 * 1e-3, r1, cen, rad);
  if (t2 < 0.0) { return; }
  let p2 = (p1 - n1 * 1e-3) + r1 * t2;
  let n2 = -normalize(p2 - cen);
  let r2 = refract(r1, n2, u.ior);
  if (dot(r2, r2) < 0.5) { return; }
  if (abs(r2.y) < 1e-6) { return; }
  let tg = -p2.y / r2.y;
  if (tg < 0.0) { return; }
  let gp = p2 + r2 * tg;
  let gx = i32((gp.x + 22.0) / 44.0 * 256.0);
  let gz = i32((gp.z + 22.0) / 44.0 * 256.0);
  if (gx < 0 || gx > 255 || gz < 0 || gz > 255) { return; }
  atomicAdd(&causticGridW[gz * 256 + gx], 4096u);
}
`;

// ── WGSL: B3 à-trous denoiser ───────────────────────────────
//
// Edge-stopping wavelet filter over the accumulated beauty
// (src carries linear sums + counts; the filter works on the
// per-pixel means, and dst carries the filtered mean at the
// src count scale, so chained iterations and the guide
// division stay consistent). Guides are the first-hit normal
// + depth sums of guideAcc (divided by the src counts). With
// useVar, the luminance weight is driven by the B2 variance
// instead of a fixed threshold.

export const PBR_RENDER_DENOISE_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> denSrc: array<f32>;
@group(0) @binding(1) var<storage, read> denGuide: array<f32>;
@group(0) @binding(2) var<storage, read_write> denDst: array<f32>;
@group(0) @binding(3) var<storage, read> denSq: array<f32>;
@group(0) @binding(4) var<uniform> du: vec4f;

fn kaloDnMean(idx: u32) -> vec3f {
  let n = max(denSrc[idx * 4u + 3u], 1.0);
  return vec3f(denSrc[idx * 4u], denSrc[idx * 4u + 1u], denSrc[idx * 4u + 2u]) / n;
}
fn kaloDnGuideN(idx: u32) -> vec3f {
  let n = max(denSrc[idx * 4u + 3u], 1.0);
  return vec3f(denGuide[idx * 8u], denGuide[idx * 8u + 1u], denGuide[idx * 8u + 2u]) / n;
}
fn kaloDnGuideD(idx: u32) -> f32 {
  let n = max(denSrc[idx * 4u + 3u], 1.0);
  return denGuide[idx * 8u + 3u] / n;
}

@compute @workgroup_size(8, 8)
fn kaloDnMain(@builtin(global_invocation_id) gid: vec3u) {
  let resX = u32(du.x); let resY = u32(du.y);
  if (gid.x >= resX || gid.y >= resY) { return; }
  let step = i32(du.z);
  let useVar = du.w > 0.5;
  let idx = gid.y * resX + gid.x;
  let c0 = kaloDnMean(idx);
  let n0 = kaloDnGuideN(idx);
  let d0 = kaloDnGuideD(idx);
  let lum0 = dot(c0, vec3f(0.2126, 0.7152, 0.0722));
  var varLum = 0.0;
  if (useVar) {
    let cnt = max(denSrc[idx * 4u + 3u], 1.0);
    varLum = max(denSq[idx * 4u + 3u] / cnt - lum0 * lum0, 0.0);
  }
  var sum = vec3f(0.0);
  var wsum = 0.0;
  for (var oy = -2; oy <= 2; oy++) {
    for (var ox = -2; ox <= 2; ox++) {
      let kx = clamp(i32(gid.x) + ox * step, 0, i32(resX) - 1);
      let ky = clamp(i32(gid.y) + oy * step, 0, i32(resY) - 1);
      let kidx = u32(ky) * resX + u32(kx);
      let ck = kaloDnMean(kidx);
      let nk = kaloDnGuideN(kidx);
      let dk = kaloDnGuideD(kidx);
      let kw = f32((2 - abs(ox)) * (2 - abs(oy))) / 4.0 + 0.25;
      var wl = 0.0;
      if (useVar) {
        wl = exp(-abs(dot(ck, vec3f(0.2126, 0.7152, 0.0722)) - lum0) / max(sqrt(varLum) * 1.5, 1e-3));
      } else {
        wl = 1.0 / (1.0 + abs(dot(ck, vec3f(0.2126, 0.7152, 0.0722)) - lum0) * 12.0);
      }
      let wn = select(pow(clamp(dot(n0, nk) / max(length(n0) * length(nk), 1e-9), 0.0, 1.0), 32.0), 1.0, dot(n0, n0) < 0.01);
      let wd = exp(-abs(dk - d0) * 0.08);
      let w = kw * wl * wn * wd;
      sum += ck * w;
      wsum += w;
    }
  }
  let outv = sum / max(wsum, 1e-6);
  let cnt0 = max(denSrc[idx * 4u + 3u], 1.0);
  denDst[idx * 4u + 0u] = outv.r * cnt0;
  denDst[idx * 4u + 1u] = outv.g * cnt0;
  denDst[idx * 4u + 2u] = outv.b * cnt0;
  denDst[idx * 4u + 3u] = cnt0;
}
`;

const PBR_RENDER_FULLSCREEN_WGSL = /* wgsl */ `
@vertex
fn kaloPtPresentVs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  var p = vec2f(-1.0, -1.0);
  if (vi == 1u) { p = vec2f(3.0, -1.0); }
  if (vi == 2u) { p = vec2f(-1.0, 3.0); }
  return vec4f(p, 0.0, 1.0);
}
`;

// ── Renderer (device + buffers + accumulation) ──────────────
//
// The execution half. Everything GPU-touching goes through the
// minimal structural types below (the product has no @webgpu
// types dependency); on a host without WebGPU,
// requestPbrRenderDevice returns null and the caller falls back
// to the raster export (the acceptance rule: this renderer only
// ever ADDS a path).

interface PbrGpuTexture {
  createView: () => PbrGpuTextureView;
  destroy?: () => void;
}
// A texture view is passed to a bind group as the resource
// itself (the WebGPU binding-resource union), unlike buffers
// which ride in a { buffer } record.
type PbrGpuTextureView = object;
interface PbrGpuBuffer {
  destroy?: () => void;
  mapAsync?: (mode: number) => Promise<void>;
  getMappedRange?: () => ArrayBuffer;
  unmap?: () => void;
}
interface PbrGpuDevice {
  queue: {
    writeBuffer: (b: PbrGpuBuffer, off: number, data: ArrayBuffer) => void;
    writeTexture: (dest: { texture: PbrGpuTexture }, data: ArrayBuffer, layout: { bytesPerRow: number; rowsPerImage: number }, size: [number, number]) => void;
    submit: (cmds: unknown[]) => void;
  };
  /** Negotiated device features (real GPUDevice only; mock
   *  devices in tests omit it and read as "no features"). */
  features?: { has: (name: string) => boolean };
  /** Negotiated device limits (real GPUDevice only). The
   *  storage-buffer count reads as unbounded when unreported
   *  (the device is not refused at the door); the byte limits
   *  read as the WebGPU spec defaults when unreported (see
   *  PBR_RENDER_DEFAULT_DEVICE_LIMITS). Devices created outside
   *  requestPbrRenderDevice should be requested with the same
   *  raised limits for the OIDN path to stand at large
   *  resolutions. (One merged field: the count arrived with the
   *  storage-buffer support work, the byte limits with unit H;
   *  the #205 landing merged the two declarations.) */
  limits?: { maxStorageBuffersPerShaderStage?: number } & Partial<PbrRenderAdapterByteLimits>;
  createBuffer: (desc: { size: number; usage: number }) => PbrGpuBuffer;
  createShaderModule: (desc: { code: string }) => unknown;
  createComputePipeline: (desc: { layout: string; compute: { module: unknown; entryPoint: string } }) => { getBindGroupLayout: (i: number) => unknown };
  createTexture: (desc: { size: [number, number]; format: string; usage: number; mipLevelCount?: number }) => PbrGpuTexture;
  createBindGroup: (desc: { layout: unknown; entries: Array<{ binding: number; resource: { buffer: PbrGpuBuffer } | PbrGpuTextureView }> }) => unknown;
  createCommandEncoder: () => {
    beginComputePass: () => { setPipeline: (p: unknown) => void; setBindGroup: (i: number, g: unknown) => void; dispatchWorkgroups: (x: number, y: number) => void; end: () => void };
    copyBufferToBuffer: (s: PbrGpuBuffer, so: number, d: PbrGpuBuffer, dof: number, size: number) => void;
    clearBuffer?: (b: PbrGpuBuffer) => void;
    finish: () => unknown;
  };
}

const PBR_GPU_USAGE = {
  STORAGE: 0x80, UNIFORM: 0x40, COPY_DST: 0x08, COPY_SRC: 0x04, MAP_READ: 0x01,
} as const;

/** Request a device for the export renderer, with the storage-
 * buffer limit and the two byte limits raised per
 * pbrRenderRequiredLimits. Returns null when WebGPU is
 * unavailable.
 *
 * Next-plan (1) stage 1: the fast-path features (subgroups /
 * shader-f16) are planned through the capability registry and
 * requested only when the adapter reports them, so the request
 * can never fail on an unsupported feature; on adapters without
 * them the descriptor is exactly the pre-fast-path form. The
 * features are inert until a renderer opts in (see
 * createPbrRenderer's options). */
export async function requestPbrRenderDevice(): Promise<unknown | null> {
  const nav = (globalThis as {
    navigator?: {
      gpu?: {
        requestAdapter: () => Promise<{
          limits: { maxStorageBuffersPerShaderStage: number; maxStorageBufferBindingSize: number; maxBufferSize: number };
          features?: Iterable<string>;
          wgslLanguageFeatures?: Iterable<string>;
          requestDevice: (d: {
            requiredLimits: Record<string, number>;
            requiredFeatures?: string[];
          }) => Promise<unknown>;
        } | null>;
      };
    };
  }).navigator;
  if (!nav?.gpu) return null;
  const adapter = await nav.gpu.requestAdapter();
  if (!adapter) return null;
  if (!pbrRenderStorageBuffersSupported(adapter.limits.maxStorageBuffersPerShaderStage)) return null;
  const limits = pbrRenderRequiredLimits(adapter.limits.maxStorageBuffersPerShaderStage, adapter.limits);
  const capabilities = createCapabilityRegistry({
    features: adapter.features ?? [],
    wgslLanguageFeatures: adapter.wgslLanguageFeatures ?? [],
    limits: {},
  });
  const plan = capabilities.planDeviceRequest([
    { id: 'subgroups' },
    { id: 'shader-f16' },
  ]);
  return adapter.requestDevice({
    requiredLimits: {
      maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage,
      ...(limits.maxStorageBufferBindingSize !== undefined
        ? { maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize }
        : {}),
      ...(limits.maxBufferSize !== undefined
        ? { maxBufferSize: limits.maxBufferSize }
        : {}),
    },
    ...(plan.requiredFeatures.length > 0
      ? { requiredFeatures: plan.requiredFeatures }
      : {}),
  });
}

export interface PbrBvhInstall {
  blas: PackedBlas;
  tlas: PackedTlas;
  /** Phase B unit K: per-instance material records in the
   *  layerMats layout (2 texels per record, 1024-wide,
   *  1024x64 texels total). Read only while the scene's
   *  bvhMaterials extension stands. */
  materials?: Float32Array;
}

export interface PbrRenderer {
  /** Next-plan (1) stage 1: the fast-path modes this renderer
   *  resolved at creation (option x negotiated device feature).
   *  'fallback' means the option is on but the feature is absent
   *  and the portable path is in use — reported, never silent. */
  fastPathModes(): PbrFastPathModes;
  /** Write the scene uniform for the next accumulation batch. */
  setScene(scene: PbrRenderScene, params: PbrRenderParams, sampleStart: number): void;
  /** (24): install (or clear, with null) the BVH mesh data
   *  (BLAS + TLAS). The path stands only while data is installed
   *  AND the scene's bvh extension is on. */
  setBvhData(data: PbrBvhInstall | null): void;
  /** (24): install (or clear, with null) the strand curve BLAS
   *  (the supply bridge's packed output). */
  setStrandCurveData(data: PackedCurveBlas | null): void;
  /** Phase B unit B: install a user image (raw RGBA8 bytes,
   *  row-major, width*height*4) as the albedo texture. The
   *  image is sampled only while the scene's imageTexture
   *  extension stands. */
  setAlbedoImage(width: number, height: number, data: Uint8Array): void;
  /** Phase B unit B: drop the installed image (back to the
   *  1x1 white stand-in). */
  clearAlbedoImage(): void;
  /** Phase B unit C: install an HDRI environment image
   *  (linear RGB floats, row-major, top scanline first;
   *  3 floats per pixel). A box-filtered mip chain is built
   *  on the host. The image is sampled only while the
   *  scene's envImage extension stands. */
  setEnvironmentImage(width: number, height: number, data: Float32Array): void;
  /** Phase B unit C: drop the installed environment image
   *  (back to the 1x1 black stand-in). */
  clearEnvironmentImage(): void;
  /** Accumulate `samples` more samples per pixel (batches of 4). */
  accumulate(samples: number): void;
  /** Total samples accumulated so far per pixel. */
  totalSamples(): number;
  /** Read back the linear accumulation (RGBA per pixel). */
  readLinear(): Promise<Float32Array>;
  /** Read back the AOV accumulation (RGBA per pixel). */
  readAovLinear(): Promise<Float32Array>;
  /** Mean of the linear accumulation over a centred square. */
  readCenterMean(half: number): Promise<[number, number, number]>;
  /** Clear every accumulation buffer (beauty / AOV / squares /
   * guides / crypto / photon grid) and reset the counters. */
  clearAccumulation(): void;
  /** B2: run the adaptive round loop (base 16 samples, then
   * rounds whose per-pixel targets come from
   * computePbrAdaptiveTargets) up to the params' sample cap. */
  renderAdaptive(maxRounds?: number): Promise<void>;
  /** B3: run the à-trous denoise over the current accumulation. */
  runDenoise(iterations?: number): void;
  /** Phase B unit H: run the OIDN UNet over the current
   * accumulation (beauty + normal/albedo guides) with the given
   * weights bytes; the result lands where readDenoised() reads.
   * Returns false when the model is not OIDN, the weights are
   * malformed, the resolution is not divisible by 16, or the
   * plan's buffers exceed the device limits. */
  runDenoiseOidn(weights: ArrayBuffer): boolean;
  /** Read back the squared sums (B2; w = squared luminance). */
  readSquares(): Promise<Float32Array>;
  /** Read back the cryptomatte accumulation (k1, c1, k2, c2). */
  readCrypto(): Promise<Float32Array>;
  /** Read back the denoised accumulation (sums format, like
   * readLinear); the raw accumulation while no denoise ran. */
  readDenoised(): Promise<Float32Array>;
  /** Total photons dispatched so far (B9). */
  totalPhotons(): number;
  dispose(): void;
}

/**
 * Create the renderer over an existing device (the caller owns
 * device creation so the requiredLimits choice stays in one
 * place — requestPbrRenderDevice). Buffers are allocated for
 * resX × resY pixels; the particle buffers start as
 * one-element dummies at the compute shader's minimum binding
 * sizes so the bind group passes WebGPU validation, and are
 * reallocated when a cloud scene is first set.
 */
export function createPbrRenderer(
  device: unknown,
  resXIn: number,
  resYIn: number,
  fastPathOptions?: PbrFastPathOptions,
): PbrRenderer {
  const dev = device as PbrGpuDevice;
  const reportedMax = dev.limits?.maxStorageBuffersPerShaderStage;
  if (typeof reportedMax === 'number' && !pbrRenderStorageBuffersSupported(reportedMax)) {
    throw new Error(
      `createPbrRenderer: device reports maxStorageBuffersPerShaderStage=${reportedMax},`
      + ` below the required ${PBR_RENDER_STORAGE_BUFFER_LIMIT} storage buffers per shader stage`,
    );
  }
  const { resX, resY } = pbrRenderClampResolution(resXIn, resYIn);
  const accBytes = resX * resY * 4 * 4;
  const mk = (size: number, usage: number): PbrGpuBuffer =>
    dev.createBuffer({ size: Math.max(size, 4), usage });
  const uniformBuf = mk(PBR_RENDER_UNIFORM_SIZE, PBR_GPU_USAGE.UNIFORM | PBR_GPU_USAGE.COPY_DST);
  const accumBuf = mk(accBytes, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_SRC | PBR_GPU_USAGE.COPY_DST);
  const aovBuf = mk(accBytes, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_SRC | PBR_GPU_USAGE.COPY_DST);
  // Phase B buffers (PBR-3): squared sums + per-pixel targets
  // (B2), first-hit guides (B3), cryptomatte pairs (B7), the
  // photon grid (B9, 256x256 u32) and the denoise ping-pong
  // pair + its uniform (B3).
  const sqBuf = mk(accBytes, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_SRC | PBR_GPU_USAGE.COPY_DST);
  const targetsBuf = mk(resX * resY * 4, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST);
  // Phase B unit H: the guide buffer is stride 8 since unit H
  // (normal xyz + depth | albedo rgb + pad). The albedo half is
  // written only when the denoise model selects OIDN. A separate
  // buffer is impossible: the main kernel already binds the
  // device's 10 storage buffers.
  const guideBuf = mk(accBytes * 2, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_SRC | PBR_GPU_USAGE.COPY_DST);
  const cryptoBuf = mk(accBytes, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_SRC | PBR_GPU_USAGE.COPY_DST);
  const causticBuf = mk(256 * 256 * 4, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST);
  // Phase B unit I: cumulative r^2 table for the photon
  // pass's area-proportional particle pick (binding 3);
  // rebuilt with the particle grid in setScene.
  let causticCumBuf = dev.createBuffer({ size: 4, usage: PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST });
  const denA = mk(accBytes, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_SRC);
  const denB = mk(accBytes, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_SRC);
  const denUni = mk(16, PBR_GPU_USAGE.UNIFORM | PBR_GPU_USAGE.COPY_DST);
  // WebGPU validation requires every bound buffer to cover
  // the shader's minimum binding size, which for a storage
  // array is one element: parts (array<vec4f>) 16 bytes,
  // cells (array<vec2u>) 8, entries (array<u32>) 4. The grid
  // buffers therefore start as one-element dummies at exactly
  // those sizes (mirroring the GL renderer's 1x1 grid
  // textures) and keep the same floor when a scene
  // reallocates them, so an empty cloud cannot shrink a
  // buffer below the minimum either.
  const gridMinBytes = { parts: 16, cells: 8, entries: 4 };
  const gridBufs: { parts: PbrGpuBuffer; cells: PbrGpuBuffer; entries: PbrGpuBuffer } = {
    parts: mk(gridMinBytes.parts, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST),
    cells: mk(gridMinBytes.cells, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST),
    entries: mk(gridMinBytes.entries, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST),
  };
  // (24): BVH textures. The layout is the prototype's texture-
  // resident packing (see gpgpuPbrBvh.ts); 1x1 dummies stand in
  // until data is installed so the bind group always validates,
  // mirroring the grid buffers' minimum-size dummies.
  const BVH_TEX_USAGE = 0x04 | 0x02; // TEXTURE_BINDING | COPY_DST
  const mkBvhTex = (w: number, h: number): PbrGpuTexture =>
    dev.createTexture({ size: [w, h], format: 'rgba32float', usage: BVH_TEX_USAGE });
  // Mock devices (the GL test harness) may lack createTexture;
  // the dummy view is then a placeholder object — a real device
  // always provides createTexture, and installs require it.
  const dummyTex: PbrGpuTexture | null = typeof dev.createTexture === 'function'
    ? mkBvhTex(1, 1)
    : null;
  const dummyView: PbrGpuTextureView = dummyTex ? dummyTex.createView() : {};
  let bvhTexReal: { nodes: PbrGpuTexture; tris: PbrGpuTexture; top: PbrGpuTexture; inst: PbrGpuTexture } | null = null;
  let curveTexReal: { curves: PbrGpuTexture; curveNodes: PbrGpuTexture } | null = null;
  let bvhViews = { nodes: dummyView, tris: dummyView, top: dummyView, inst: dummyView, curves: dummyView, curveNodes: dummyView };
  let bvhInstalled = false;
  let curveInstalled = false;
  // Mask evaluation (unit 1): the per-particle material
  // texture (binding 17). The dummy view stands in until a
  // scene with layerMats is set, mirroring the BVH textures.
  let layerMatsTex: PbrGpuTexture | null = null;
  let layerMatsView: PbrGpuTextureView = dummyView;
  // Phase B unit K: per-instance BVH material records texture.
  let bvhMatsTex: PbrGpuTexture | null = null;
  let bvhMatsView: PbrGpuTextureView = dummyView;
  let uploadedLayerMats: Float32Array | null = null;
  // Phase B unit B: the image (albedo) texture, binding 18,
  // and its sampler, binding 19. A 1x1 white texture stands
  // until setAlbedoImage installs a real one, so the trace
  // bind group always holds valid resources. TEXTURE_BINDING
  // | COPY_DST, the BVH textures' usage pair.
  const ALBEDO_TEX_USAGE = 0x04 | 0x02;
  let albedoTexObj: PbrGpuTexture | null = null;
  let albedoView: PbrGpuTextureView = dummyView;
  const albedoSampler = (dev as unknown as { createSampler?: (desc: unknown) => unknown }).createSampler?.({
    magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat',
  }) ?? {};
  const installWhiteAlbedo = (): void => {
    if (typeof dev.createTexture !== 'function') return;
    albedoTexObj?.destroy?.();
    albedoTexObj = dev.createTexture({ size: [1, 1], format: 'rgba8unorm-srgb', usage: ALBEDO_TEX_USAGE });
    dev.queue.writeTexture({ texture: albedoTexObj }, new Uint8Array([255, 255, 255, 255]).buffer as ArrayBuffer, { bytesPerRow: 4, rowsPerImage: 1 }, [1, 1]);
    albedoView = albedoTexObj.createView();
  };
  installWhiteAlbedo();
  // Phase B unit C: the HDRI environment texture, binding
  // 20, and its sampler, binding 21. A 1x1 black texture
  // stands in until setEnvironmentImage installs a real one,
  // so the trace bind group always holds valid resources.
  const ENV_TEX_USAGE = 0x04 | 0x02;
  let envTexObj: PbrGpuTexture | null = null;
  let envView: PbrGpuTextureView = dummyView;
  const envSampler = (dev as unknown as { createSampler?: (desc: unknown) => unknown }).createSampler?.({
    magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge',
  }) ?? {};
  const installBlackEnv = (): void => {
    if (typeof dev.createTexture !== 'function') return;
    envTexObj?.destroy?.();
    envTexObj = dev.createTexture({ size: [1, 1], format: 'rgba16float', usage: ENV_TEX_USAGE });
    const buf = new Uint8Array(256);
    dev.queue.writeTexture({ texture: envTexObj }, buf.buffer as ArrayBuffer, { bytesPerRow: 256, rowsPerImage: 1 }, [1, 1]);
    envView = envTexObj.createView();
  };
  installBlackEnv();

  // Phase B unit G: the fog density field texture, binding
  // 30, and its sampler, binding 31. A 1x1x1 zero texture
  // stands in until setScene installs a real field, so the
  // trace bind group always holds valid resources.
  const FOG_TEX_USAGE = 0x04 | 0x02;
  let fogTexObj: PbrGpuTexture | null = null;
  let fogView: PbrGpuTextureView = dummyView;
  let fogFieldInstalled = false;
  const fogSampler = (dev as unknown as { createSampler?: (desc: unknown) => unknown }).createSampler?.({
    magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge',
  }) ?? {};
  const installFogStandIn = (): void => {
    if (typeof dev.createTexture !== 'function') return;
    // #288: destroy the replaced texture (a real field when
    // setScene drops back to the stand-in) before re-creating.
    fogTexObj?.destroy?.();
    fogTexObj = dev.createTexture({ size: [1, 1, 1], dimension: '3d', format: 'r16float', usage: FOG_TEX_USAGE } as unknown as { size: [number, number]; format: string; usage: number });
    const buf = new Uint8Array(256);
    dev.queue.writeTexture({ texture: fogTexObj }, buf.buffer as ArrayBuffer, { bytesPerRow: 256, rowsPerImage: 1 }, [1, 1, 1] as unknown as [number, number]);
    fogView = fogTexObj.createView();
    fogFieldInstalled = false;
  };
  installFogStandIn();
  // Phase B unit E: the lights data texture (binding 24,
  // rgba32float 512x1, two texels per light). Created once;
  // setScene rewrites its contents in place when the
  // many-lights extension stands, so the view never changes
  // and the bind group needs no rebuild for it.
  const LIGHTS_TEX_USAGE = 0x04 | 0x02;
  let lightsTexObj: PbrGpuTexture | null = null;
  let lightsView: PbrGpuTextureView = dummyView;
  if (typeof dev.createTexture === 'function') {
    lightsTexObj = dev.createTexture({ size: [512, 1], format: 'rgba32float', usage: LIGHTS_TEX_USAGE } as unknown as { size: [number, number]; format: string; usage: number });
    dev.queue.writeTexture({ texture: lightsTexObj }, new Float32Array(512 * 4).buffer as ArrayBuffer, { bytesPerRow: 512 * 16, rowsPerImage: 1 }, [512, 1] as unknown as [number, number]);
    lightsView = lightsTexObj.createView();
  }
  const installLightsTexture = (sc: PbrRenderScene): void => {
    if (!lightsTexObj) return;
    const data = packPbrLightsTextureData(sc);
    dev.queue.writeTexture({ texture: lightsTexObj }, data.buffer as ArrayBuffer, { bytesPerRow: 512 * 16, rowsPerImage: 1 }, [512, 1] as unknown as [number, number]);
  };
  const installFogField = (g: PbrParticleGrid): boolean => {
    if (typeof dev.createTexture !== 'function') return false;
    const field = buildPbrFogDensityField(g);
    if (!field) return false;
    fogTexObj?.destroy?.();
    fogTexObj = dev.createTexture({ size: [PBR_FOG_GRID_DIM, PBR_FOG_GRID_DIM, PBR_FOG_GRID_DIM], dimension: '3d', format: 'r16float', usage: FOG_TEX_USAGE } as unknown as { size: [number, number]; format: string; usage: number });
    const paddedRow = 256;
    const buf = new Uint8Array(paddedRow * PBR_FOG_GRID_DIM * PBR_FOG_GRID_DIM);
    const src = new Uint8Array(field.buffer, field.byteOffset, field.byteLength);
    const rowBytes = PBR_FOG_GRID_DIM * 2;
    for (let yz = 0; yz < PBR_FOG_GRID_DIM * PBR_FOG_GRID_DIM; yz++) {
      buf.set(src.subarray(yz * rowBytes, (yz + 1) * rowBytes), yz * paddedRow);
    }
    dev.queue.writeTexture({ texture: fogTexObj }, buf.buffer as ArrayBuffer, { bytesPerRow: paddedRow, rowsPerImage: PBR_FOG_GRID_DIM }, [PBR_FOG_GRID_DIM, PBR_FOG_GRID_DIM, PBR_FOG_GRID_DIM] as unknown as [number, number]);
    fogView = fogTexObj.createView();
    fogFieldInstalled = true;
    return true;
  };
  const writeBvhTex = (tex: PbrGpuTexture, data: Float32Array, h: number): void => {
    dev.queue.writeTexture({ texture: tex }, data.buffer as ArrayBuffer, { bytesPerRow: 4096 * 16, rowsPerImage: h }, [4096, h]);
  };
  // HOTSPOT-17: the three pipelines are 'auto'-layout, so
  // their identity is exactly (WGSL source, entry point) —
  // they are built through the per-device pipeline cache
  // (lib/webgpuPipelineCache.ts) and a second renderer on
  // the same device reuses them instead of recompiling.
  // The narrowed device type above lacks createBindGroupLayout
  // / createPipelineLayout, which an 'auto' request never
  // calls; the cast only widens the type, not the behaviour.
  const cacheDevice = dev as unknown as PipelineCacheDevice;
  // Next-plan (1) stage 1: resolve the fast-path modes from the
  // options and the negotiated device features, and prepend the
  // precision prelude to the two atomic-consuming modules (main
  // trace + photon). Both-off yields an empty prelude, so the
  // shader sources stay byte-identical to the pre-fast-path form.
  // No kernel consumes the prelude's alias or helpers yet. The
  // prelude is part of the WGSL source strings below, hence part
  // of the pipeline cache identity (HOTSPOT-17) as well.
  const fastPathModes = resolvePbrFastPathModes(dev.features, fastPathOptions);
  const fastPathPrelude = buildPbrFastPathPrelude(fastPathModes);
  const pipeline = getOrCreateComputePipeline(cacheDevice, {
    code: fastPathPrelude + PBR_RENDER_COMPUTE_WGSL, entryPoint: 'kaloPtMain', layout: { kind: 'auto' },
  });
  const photonPipeline = getOrCreateComputePipeline(cacheDevice, {
    code: fastPathPrelude + PBR_RENDER_PHOTON_WGSL, entryPoint: 'kaloPhMain', layout: { kind: 'auto' },
  });
  let photonBindGroup = dev.createBindGroup({
    layout: photonPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: { buffer: causticBuf } },
      { binding: 2, resource: { buffer: gridBufs.parts } },
      { binding: 3, resource: { buffer: causticCumBuf } },
    ],
  });
  const denoisePipeline = getOrCreateComputePipeline(cacheDevice, {
    code: PBR_RENDER_DENOISE_WGSL, entryPoint: 'kaloDnMain', layout: { kind: 'auto' },
  });
  // Unit F: the merged-record ping-pong (bindings 26..29 read / 32..35 write).
  // Allocated lazily the first time a scene stands reuse up
  // (design 3.8: with reuse off the textures are never
  // allocated); 1x1 dummy sets stand in until then so the
  // bind groups always validate. restirParity selects which
  // set the next batch reads as the previous batch. Each set
  // is four textures (three rgba32float data planes and one
  // rgba32uint meta plane) and serves both directions —
  // sampled as the previous batch, storage-written as the
  // current batch — so every texture carries TEXTURE_BINDING
  // | STORAGE_BINDING. (Revision 2026-12-14: this store was
  // two storage buffers until the stage-6 rehearsal showed
  // the trace pipeline exceeding the per-stage storage-
  // buffer limit; see the WGSL binding comment.)
  let bindGroups: [unknown, unknown] = [null, null];
  interface PbrRestirTexSet { data: [PbrGpuTexture, PbrGpuTexture, PbrGpuTexture]; meta: PbrGpuTexture }
  interface PbrRestirViewSet { data: [PbrGpuTextureView, PbrGpuTextureView, PbrGpuTextureView]; meta: PbrGpuTextureView }
  const RESTIR_TEX_USAGE = 0x04 | 0x08; // TEXTURE_BINDING | STORAGE_BINDING
  const mkRestirTexSet = (w: number, h: number): PbrRestirTexSet => ({
    data: [
      dev.createTexture({ size: [w, h], format: 'rgba32float', usage: RESTIR_TEX_USAGE }),
      dev.createTexture({ size: [w, h], format: 'rgba32float', usage: RESTIR_TEX_USAGE }),
      dev.createTexture({ size: [w, h], format: 'rgba32float', usage: RESTIR_TEX_USAGE }),
    ],
    meta: dev.createTexture({ size: [w, h], format: 'rgba32uint', usage: RESTIR_TEX_USAGE }),
  });
  const restirViewSet = (s: PbrRestirTexSet): PbrRestirViewSet => ({
    data: [s.data[0].createView(), s.data[1].createView(), s.data[2].createView()],
    meta: s.meta.createView(),
  });
  const dummyRestirViews: PbrRestirViewSet = { data: [dummyView, dummyView, dummyView], meta: dummyView };
  let restirTexs: [PbrRestirTexSet, PbrRestirTexSet] | null = null;
  let restirDummyTexs: [PbrRestirTexSet, PbrRestirTexSet] | null = null;
  let restirParity = 0;
  let restirSig: number | null = null;
  let restirGen = 0;
  const patchRestirGen = (): void => {
    const b = new ArrayBuffer(4);
    new Uint32Array(b)[0] = restirGen >>> 0;
    dev.queue.writeBuffer(uniformBuf, PBR_RENDER_RESTIR_GEN_OFFSET, b);
  };
  const bumpRestirGen = (): void => {
    restirGen = (restirGen + 1) >>> 0;
    patchRestirGen();
  };
  const ensureRestirTexs = (): void => {
    if (restirTexs) return;
    // Mock devices (the GL test harness) may lack
    // createTexture; the dummy views then stand in, as with
    // the BVH textures. A real device always provides it.
    if (typeof dev.createTexture !== 'function') return;
    restirTexs = [mkRestirTexSet(resX, resY), mkRestirTexSet(resX, resY)];
    rebuildBindGroup();
  };

  let total = 0;
  let sampleCursor = 0;
  let uploadedGrid: PbrParticleGrid | null = null;
  // Phase B renderer state (PBR-3).
  let currentScene: PbrRenderScene | null = null;
  let currentParams: PbrRenderParams | null = null;
  let photonTotal = 0;
  let sqValid = false;
  let denoiseOut: PbrGpuBuffer | null = null;
  let oidnWeightsBuf: PbrGpuBuffer | null = null;

  const rebuildBindGroup = (): void => {
    if (!restirDummyTexs && typeof dev.createTexture === 'function') {
      restirDummyTexs = [mkRestirTexSet(1, 1), mkRestirTexSet(1, 1)];
    }
    const setA = restirTexs ? restirViewSet(restirTexs[0]) : (restirDummyTexs ? restirViewSet(restirDummyTexs[0]) : dummyRestirViews);
    const setB = restirTexs ? restirViewSet(restirTexs[1]) : (restirDummyTexs ? restirViewSet(restirDummyTexs[1]) : dummyRestirViews);
    const mkGroup = (prev: PbrRestirViewSet, cur: PbrRestirViewSet): unknown => dev.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: { buffer: accumBuf } },
        { binding: 2, resource: { buffer: gridBufs.parts } },
        { binding: 3, resource: { buffer: gridBufs.cells } },
        { binding: 4, resource: { buffer: gridBufs.entries } },
        { binding: 5, resource: { buffer: aovBuf } },
        { binding: 6, resource: { buffer: sqBuf } },
        { binding: 7, resource: { buffer: targetsBuf } },
        { binding: 8, resource: { buffer: guideBuf } },
        { binding: 9, resource: { buffer: cryptoBuf } },
        { binding: 10, resource: { buffer: causticBuf } },
        { binding: 11, resource: bvhViews.nodes },
        { binding: 12, resource: bvhViews.tris },
        { binding: 13, resource: bvhViews.top },
        { binding: 14, resource: bvhViews.inst },
        { binding: 15, resource: bvhViews.curves },
        { binding: 16, resource: bvhViews.curveNodes },
        { binding: 17, resource: layerMatsView },
        { binding: 18, resource: albedoView },
        { binding: 19, resource: albedoSampler as PbrGpuTextureView },
        { binding: 20, resource: envView },
        { binding: 21, resource: envSampler as PbrGpuTextureView },
        { binding: 24, resource: lightsView },
        { binding: 25, resource: bvhMatsView },
        { binding: 30, resource: fogView },
        { binding: 31, resource: fogSampler as PbrGpuTextureView },
        { binding: 26, resource: prev.data[0] },
        { binding: 27, resource: prev.data[1] },
        { binding: 28, resource: prev.data[2] },
        { binding: 29, resource: prev.meta },
        { binding: 32, resource: cur.data[0] },
        { binding: 33, resource: cur.data[1] },
        { binding: 34, resource: cur.data[2] },
        { binding: 35, resource: cur.meta },
      ],
    });
    bindGroups = [mkGroup(setA, setB), mkGroup(setB, setA)];

    // Phase B unit I: the photon pass reads the particle
    // buffer too; its bind group follows the grid swaps.
    photonBindGroup = dev.createBindGroup({
      layout: photonPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: { buffer: causticBuf } },
        { binding: 2, resource: { buffer: gridBufs.parts } },
        { binding: 3, resource: { buffer: causticCumBuf } },
      ],
    });
  };
  rebuildBindGroup();

  const patchPhotonTotal = (): void => {
    const b = new ArrayBuffer(4);
    new Float32Array(b)[0] = photonTotal;
    dev.queue.writeBuffer(uniformBuf, PBR_RENDER_PHOTON_TOTAL_OFFSET, b);
  };

  const dispatchPhotons = (count: number): void => {
    photonTotal += count;
    patchPhotonTotal();
    const enc = dev.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(photonPipeline);
    pass.setBindGroup(0, photonBindGroup);
    pass.dispatchWorkgroups(Math.ceil(count / 64), 1);
    pass.end();
    dev.queue.submit([enc.finish()]);
  };

  const readback = async (src: PbrGpuBuffer): Promise<Float32Array> => {
    const stage = dev.createBuffer({ size: accBytes, usage: PBR_GPU_USAGE.MAP_READ | PBR_GPU_USAGE.COPY_DST });
    const enc = dev.createCommandEncoder();
    enc.copyBufferToBuffer(src, 0, stage, 0, accBytes);
    dev.queue.submit([enc.finish()]);
    await stage.mapAsync!(PBR_GPU_USAGE.MAP_READ);
    const out = new Float32Array(stage.getMappedRange!().slice(0));
    stage.unmap!();
    stage.destroy?.();
    return out;
  };

  return {
    fastPathModes() {
      return fastPathModes;
    },
    setBvhData(data) {
      bumpRestirGen();
      if (!data) {
        bvhInstalled = false;
        bvhViews = { ...bvhViews, nodes: dummyView, tris: dummyView, top: dummyView, inst: dummyView };
        bvhMatsView = dummyView;
        rebuildBindGroup();
        return;
      }
      if (!bvhTexReal) {
        bvhTexReal = { nodes: mkBvhTex(4096, 64), tris: mkBvhTex(4096, 64), top: mkBvhTex(4096, 16), inst: mkBvhTex(4096, 4) };
      }
      writeBvhTex(bvhTexReal.nodes, data.blas.nodesData, 64);
      writeBvhTex(bvhTexReal.tris, data.blas.trisData, 64);
      writeBvhTex(bvhTexReal.top, data.tlas.topData, 16);
      writeBvhTex(bvhTexReal.inst, data.tlas.instData, 4);
      bvhViews = { ...bvhViews, nodes: bvhTexReal.nodes.createView(), tris: bvhTexReal.tris.createView(), top: bvhTexReal.top.createView(), inst: bvhTexReal.inst.createView() };
      if (data.materials) {
        if (!bvhMatsTex) bvhMatsTex = mkBvhTex(1024, 64);
        // Not writeBvhTex: that helper hardcodes the BVH
        // arenas 4096-wide layout; the records texture is
        // 1024 wide like layerMats.
        dev.queue.writeTexture({ texture: bvhMatsTex }, data.materials.buffer as ArrayBuffer, { bytesPerRow: 1024 * 16, rowsPerImage: 64 }, [1024, 64]);
        bvhMatsView = bvhMatsTex.createView();
      } else {
        bvhMatsView = dummyView;
      }
      bvhInstalled = true;
      rebuildBindGroup();
    },
    setStrandCurveData(data) {
      bumpRestirGen();
      if (!data) {
        curveInstalled = false;
        bvhViews = { ...bvhViews, curves: dummyView, curveNodes: dummyView };
        rebuildBindGroup();
        return;
      }
      if (!curveTexReal) {
        curveTexReal = { curves: mkBvhTex(4096, 16), curveNodes: mkBvhTex(4096, 64) };
      }
      writeBvhTex(curveTexReal.curves, data.curvesData, 16);
      writeBvhTex(curveTexReal.curveNodes, data.nodesData, 64);
      bvhViews = { ...bvhViews, curves: curveTexReal.curves.createView(), curveNodes: curveTexReal.curveNodes.createView() };
      curveInstalled = true;
      rebuildBindGroup();
    },
    setScene(scene, params, sampleStart) {
      const uniformData = buildPbrRenderUniformData(scene, params, sampleStart, resX, resY);
      // Unit F: a scene-signature change advances the record
      // generation, so the kernel refuses every record the
      // previous scene left (design 3.6); the generation word
      // is written into the block before the upload. The
      // record textures stand up lazily on the first scene
      // that asks for reuse.
      const sig = pbrRestirSceneSignature(uniformData);
      if (restirSig === null) restirSig = sig;
      else if (sig !== restirSig) { restirSig = sig; restirGen = (restirGen + 1) >>> 0; }
      new Uint32Array(uniformData)[57] = restirGen >>> 0;
      dev.queue.writeBuffer(uniformBuf, 0, uniformData);
      const ext0 = scene.extensions ?? PBR_RENDER_EXTENSIONS_OFF;
      if (ext0.restir && (ext0.restirTemporal || ext0.restirSpatial)) ensureRestirTexs();
      sampleCursor = sampleStart;
      currentScene = scene;
      currentParams = params;
      patchPhotonTotal();
      // (24): the BVH flag words are patched like the photon
      // total: the path stands only when the extension is on AND
      // data is installed.
      {
        const fb = new ArrayBuffer(8);
        const fu = new Uint32Array(fb);
        fu[0] = scene.extensions?.bvh === true && bvhInstalled ? 1 : 0;
        fu[1] = scene.extensions?.strandCurves === true && curveInstalled ? 1 : 0;
        dev.queue.writeBuffer(uniformBuf, PBR_RENDER_BVH_FLAGS_OFFSET, fb);
      }
      if (scene.particles && scene.particles !== uploadedGrid) {
        const g = scene.particles;
        const swap = (old: PbrGpuBuffer, bytes: ArrayBuffer, minBytes: number): PbrGpuBuffer => {
          const nb = dev.createBuffer({ size: Math.max(bytes.byteLength, minBytes), usage: PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST });
          dev.queue.writeBuffer(nb, 0, bytes);
          old.destroy?.();
          return nb;
        };
        gridBufs.parts = swap(gridBufs.parts, g.particleData.buffer as ArrayBuffer, gridMinBytes.parts);
        gridBufs.cells = swap(gridBufs.cells, g.cells.buffer as ArrayBuffer, gridMinBytes.cells);
        gridBufs.entries = swap(gridBufs.entries, g.entries.buffer as ArrayBuffer, gridMinBytes.entries);
        {
          const pd = g.particleData;
          const cum = new Float32Array(pd.length / 4);
          let run = 0;
          for (let i = 0; i < cum.length; i++) { const rr = pd[i * 4 + 3]; run += rr * rr; cum[i] = run; }
          const nb = dev.createBuffer({ size: Math.max(cum.byteLength, 4), usage: PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST });
          dev.queue.writeBuffer(nb, 0, cum.buffer as ArrayBuffer);
          causticCumBuf.destroy?.();
          causticCumBuf = nb;
        }
        uploadedGrid = g;
        bumpRestirGen();
        // Phase B unit G: (re)build the fog density field
        // for the new grid when the extension stands; drop
        // back to the stand-in when it does not.
        if (scene.extensions?.fogGrid === true) {
          installFogField(g);
        } else if (fogFieldInstalled) {
          installFogStandIn();
        }
        rebuildBindGroup();
      }
      // Phase B unit G: the extension toggled on without
      // a grid change still needs its field installed.
      if (scene.extensions?.fogGrid === true && !fogFieldInstalled && scene.particles) {
        if (installFogField(scene.particles)) rebuildBindGroup();
      }
      // Phase B unit E: refresh the lights data texture
      // whenever the many-lights extension stands.
      if (scene.extensions?.manyLights === true) {
        installLightsTexture(scene);
      }
      // Mask evaluation (unit 1): upload the per-particle
      // materials as a 1024-wide rgba32float texture, two
      // texels per particle.
      if (scene.layerMats !== uploadedLayerMats) {
        uploadedLayerMats = scene.layerMats ?? null;
        bumpRestirGen();
        layerMatsTex?.destroy?.();
        layerMatsTex = null;
        layerMatsView = dummyView;
        if (scene.layerMats && typeof dev.createTexture === 'function') {
          const count = scene.particles ? scene.particles.count : Math.floor(scene.layerMats.length / 6);
          const texels = count * 2;
          const height = Math.max(1, Math.ceil(texels / 1024));
          const packed = new Float32Array(1024 * height * 4);
          for (let i = 0; i < count; i++) {
            const src = i * 6;
            const t0 = i * 2 * 4;
            const t1 = t0 + 4;
            packed[t0] = scene.layerMats[src];
            packed[t0 + 1] = scene.layerMats[src + 1];
            packed[t0 + 2] = scene.layerMats[src + 2];
            packed[t0 + 3] = scene.layerMats[src + 3];
            packed[t1] = scene.layerMats[src + 4];
            packed[t1 + 1] = scene.layerMats[src + 5];
          }
          layerMatsTex = mkBvhTex(1024, height);
          dev.queue.writeTexture({ texture: layerMatsTex }, packed.buffer as ArrayBuffer, { bytesPerRow: 1024 * 16, rowsPerImage: height }, [1024, height]);
          layerMatsView = layerMatsTex.createView();
        }
        rebuildBindGroup();
      }
    },
    setAlbedoImage(width: number, height: number, data: Uint8Array) {
      if (typeof dev.createTexture !== 'function') return;
      bumpRestirGen();
      const w = Math.max(1, Math.floor(width));
      const h = Math.max(1, Math.floor(height));
      const rowBytes = w * 4;
      // writeTexture rows must be 256-byte aligned; pad on
      // the host side so any image width installs.
      const paddedRow = Math.ceil(rowBytes / 256) * 256;
      const buf = new Uint8Array(paddedRow * h);
      for (let y = 0; y < h; y++) {
        buf.set(data.subarray(y * rowBytes, Math.min(data.length, (y + 1) * rowBytes)), y * paddedRow);
      }
      albedoTexObj?.destroy?.();
      albedoTexObj = dev.createTexture({ size: [w, h], format: 'rgba8unorm-srgb', usage: ALBEDO_TEX_USAGE });
      dev.queue.writeTexture({ texture: albedoTexObj }, buf.buffer as ArrayBuffer, { bytesPerRow: paddedRow, rowsPerImage: h }, [w, h]);
      albedoView = albedoTexObj.createView();
      rebuildBindGroup();
    },
    clearAlbedoImage() {
      bumpRestirGen();
      installWhiteAlbedo();
      rebuildBindGroup();
    },
    setEnvironmentImage(width: number, height: number, data: Float32Array) {
      if (typeof dev.createTexture !== 'function') return;
      const chain = buildEnvMipChain(width, height, data);
      envTexObj?.destroy?.();
      envTexObj = dev.createTexture({
        size: [chain.width, chain.height], format: 'rgba16float', usage: ENV_TEX_USAGE, mipLevelCount: chain.levels.length,
      });
      chain.levels.forEach((level, levelIndex) => {
        // writeTexture rows must be 256-byte aligned; pad on
        // the host side so any level width installs.
        const rowBytes = level.width * 8;
        const paddedRow = Math.ceil(rowBytes / 256) * 256;
        const buf = new Uint8Array(paddedRow * level.height);
        const src = new Uint8Array(level.data.buffer, level.data.byteOffset, rowBytes * level.height);
        for (let y = 0; y < level.height; y++) {
          buf.set(src.subarray(y * rowBytes, (y + 1) * rowBytes), y * paddedRow);
        }
        dev.queue.writeTexture(
          { texture: envTexObj as PbrGpuTexture, mipLevel: levelIndex } as unknown as { texture: PbrGpuTexture },
          buf.buffer as ArrayBuffer, { bytesPerRow: paddedRow, rowsPerImage: level.height }, [level.width, level.height],
        );
      });
      envView = envTexObj.createView();
      rebuildBindGroup();
    },
    clearEnvironmentImage() {
      installBlackEnv();
      rebuildBindGroup();
    },
    accumulate(samples) {
      // B9: while physical caustics stand over a transmissive
      // mesh scene, each accumulate call first traces a photon
      // batch into the ground grid (65,536 photons, the
      // prototype's batch size).
      const ext = currentScene?.extensions ?? PBR_RENDER_EXTENSIONS_OFF;
      if (currentScene && ext.causticMode === 'physical'
        && currentScene.transmission > 0.01
        && (currentScene.mesh || (ext.causticParticles && currentScene.particles))) {
        dispatchPhotons(65536);
      }
      if (ext.adaptive) sqValid = true;
      const batches = Math.max(1, Math.round(samples / 4));
      for (let i = 0; i < batches; i++) {
        // Advance the seed base (byte offset 160 = sampleStart)
        // so batches never repeat the same 4 samples.
        const seedBuf = new ArrayBuffer(4);
        new Uint32Array(seedBuf)[0] = sampleCursor >>> 0;
        dev.queue.writeBuffer(uniformBuf, 160, seedBuf);
        sampleCursor += 4;
        const enc = dev.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroups[restirParity]);
        pass.dispatchWorkgroups(Math.ceil(resX / 8), Math.ceil(resY / 8));
        pass.end();
        dev.queue.submit([enc.finish()]);
        total += 4;
        // Unit F: the batch just wrote its records into the
        // current set; the next batch reads them as the
        // previous batch.
        restirParity ^= 1;
      }
    },
    totalSamples: () => total,
    readLinear: () => readback(accumBuf),
    readAovLinear: () => readback(aovBuf),
    async readCenterMean(half) {
      const lin = await readback(accumBuf);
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
      // clearBuffer requires COPY_DST on every cleared
      // buffer (WebGPU validation); the buffers below are
      // allocated with COPY_DST for exactly this.
      const enc = dev.createCommandEncoder();
      if (enc.clearBuffer) {
        for (const b of [accumBuf, aovBuf, sqBuf, guideBuf, cryptoBuf, causticBuf]) enc.clearBuffer(b);
      }
      dev.queue.submit([enc.finish()]);
      total = 0;
      photonTotal = 0;
      sqValid = false;
      denoiseOut = null;
      patchPhotonTotal();
      // Unit F: clearing the accumulation discards the
      // record history with it (design 3.6).
      bumpRestirGen();
    },
    async renderAdaptive(maxRounds = 12) {
      if (!currentScene || !currentParams) return;
      const ext = currentScene.extensions ?? PBR_RENDER_EXTENSIONS_OFF;
      const max = currentParams.samples;
      const self = this as PbrRenderer;
      if (total === 0) self.accumulate(16);
      for (let round = 0; round < maxRounds; round++) {
        if (total >= max) break;
        const sum = await readback(accumBuf);
        const sq = await readback(sqBuf);
        const targets = computePbrAdaptiveTargets(sum, sq, total, { tau: ext.adaptiveTau, max });
        let maxTarget = 0;
        for (let i = 0; i < targets.length; i++) if (targets[i] > maxTarget) maxTarget = targets[i];
        dev.queue.writeBuffer(targetsBuf, 0, targets.buffer as ArrayBuffer);
        if (maxTarget <= total) break;
        self.accumulate(Math.min(maxTarget - total, 64));
      }
    },
    runDenoise(iterations = 4) {
      const iters = Math.max(1, Math.round(iterations));
      for (let i = 0; i < iters; i++) {
        const uni = new ArrayBuffer(16);
        const uf = new Float32Array(uni);
        uf[0] = resX; uf[1] = resY; uf[2] = 1 << i; uf[3] = sqValid && i === 0 ? 1 : 0;
        dev.queue.writeBuffer(denUni, 0, uni);
        const src = i === 0 ? accumBuf : (i % 2 === 1 ? denA : denB);
        const dst = i % 2 === 0 ? denA : denB;
        const bg = dev.createBindGroup({
          layout: denoisePipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: src } },
            { binding: 1, resource: { buffer: guideBuf } },
            { binding: 2, resource: { buffer: dst } },
            { binding: 3, resource: { buffer: sqBuf } },
            { binding: 4, resource: { buffer: denUni } },
          ],
        });
        const enc = dev.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(denoisePipeline);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(Math.ceil(resX / 8), Math.ceil(resY / 8));
        pass.end();
        dev.queue.submit([enc.finish()]);
        denoiseOut = dst;
      }
    },
    runDenoiseOidn(weights: ArrayBuffer) {
      const ext = currentScene?.extensions ?? PBR_RENDER_EXTENSIONS_OFF;
      if (ext.denoiseModel !== 'oidn') return false;
      if (!weights || weights.byteLength !== PBR_OIDN_WEIGHTS_BYTES) return false;
      const plan = planPbrOidnPasses(resX, resY);
      if (!plan) return false;
      // Revision (2026-12-14): pre-flight the run's byte counts
      // against the device's negotiated limits. WebGPU reports
      // oversize allocations and bindings as validation errors,
      // not exceptions, so without this check the passes below
      // would submit against invalid buffers and still return
      // true (a silent failure). On a breach nothing is
      // allocated and the caller's SVGF result stays in place.
      const breach = pbrOidnLimitBreach(
        pbrOidnRunBufferBytes(plan, resX, resY),
        {
          maxStorageBufferBindingSize:
            dev.limits?.maxStorageBufferBindingSize ?? PBR_RENDER_DEFAULT_DEVICE_LIMITS.maxStorageBufferBindingSize,
          maxBufferSize:
            dev.limits?.maxBufferSize ?? PBR_RENDER_DEFAULT_DEVICE_LIMITS.maxBufferSize,
        },
      );
      if (breach) return false;
      // Weights upload, cached per renderer instance.
      if (!oidnWeightsBuf) {
        oidnWeightsBuf = mk(weights.byteLength, PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST);
        dev.queue.writeBuffer(oidnWeightsBuf, 0, weights);
      }
      const tensors = new Map<string, PbrGpuBuffer>();
      const mkTensor = (name: string): PbrGpuBuffer => {
        let b = tensors.get(name);
        if (!b) { b = mk(Math.max(plan.tensors[name] * 4, 4), PBR_GPU_USAGE.STORAGE | PBR_GPU_USAGE.COPY_DST); tensors.set(name, b); }
        return b;
      };
      const external = (name: string): PbrGpuBuffer => {
        if (name === 'accum') return accumBuf;
        if (name === 'guide') return guideBuf;
        if (name === 'albedo') return guideBuf;
        if (name === 'weights') return oidnWeightsBuf as PbrGpuBuffer;
        return denA;
      };
      const resolveBuf = (ref: string): PbrGpuBuffer =>
        (ref === 'accum' || ref === 'guide' || ref === 'albedo' || ref === 'weights' || ref === 'denoiseOut') ? external(ref) : mkTensor(ref);
      const uni = mk(48, PBR_GPU_USAGE.UNIFORM | PBR_GPU_USAGE.COPY_DST);
      try {
        for (const pass of plan.passes) {
          const ab = new ArrayBuffer(48);
          const uu = new Uint32Array(ab); const uf = new Float32Array(ab);
          const U = pass.uniform;
          uu[0] = U.cIn ?? 0; uu[1] = U.cOut ?? 0; uu[2] = U.h; uu[3] = U.w;
          uu[4] = U.wOff ?? 0; uu[5] = U.bOff ?? 0; uu[6] = U.relu ?? 0; uu[7] = U.pool ?? 0;
          uu[8] = U.cA ?? 0; uf[9] = 1; uu[10] = U.swap ?? 0;
          dev.queue.writeBuffer(uni, 0, ab);
          const pipe = getOrCreateComputePipeline(cacheDevice, {
            code: PBR_OIDN_WGSL, entryPoint: pass.entry, layout: { kind: 'auto' },
          });
          const entries = Object.entries(pass.inputs).map(([binding, ref]) => ({
            binding: Number(binding),
            resource: { buffer: resolveBuf(ref as string) },
          }));
          entries.push({ binding: 0, resource: { buffer: uni } });
          entries.sort((a, b) => a.binding - b.binding);
          const bg = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
          const enc = dev.createCommandEncoder();
          const cp = enc.beginComputePass();
          cp.setPipeline(pipe);
          cp.setBindGroup(0, bg);
          cp.dispatchWorkgroups(Math.ceil(pass.count / 256), 1);
          cp.end();
          dev.queue.submit([enc.finish()]);
        }
        denoiseOut = denA;
        return true;
      } finally {
        for (const b of tensors.values()) b.destroy?.();
        uni.destroy?.();
      }
    },
    readSquares: () => readback(sqBuf),
    readCrypto: () => readback(cryptoBuf),
    readDenoised: () => readback(denoiseOut ?? accumBuf),
    totalPhotons: () => photonTotal,
    dispose() {
      for (const b of [uniformBuf, accumBuf, aovBuf, sqBuf, targetsBuf, guideBuf, cryptoBuf, causticBuf, causticCumBuf, denA, denB, denUni, gridBufs.parts, gridBufs.cells, gridBufs.entries]) b.destroy?.();
      layerMatsTex?.destroy?.();
      oidnWeightsBuf?.destroy?.();
      albedoTexObj?.destroy?.();
      // Unit F: the record texture sets (and their dummies).
      for (const s of [...(restirTexs ?? []), ...(restirDummyTexs ?? [])]) {
        for (const t of [...s.data, s.meta]) t.destroy?.();
      }
      if (bvhTexReal) for (const t of Object.values(bvhTexReal)) t.destroy?.();
      if (curveTexReal) for (const t of Object.values(curveTexReal)) t.destroy?.();
      dummyTex?.destroy?.();
      // #288: the fog density texture; cleared so a repeated
      // dispose does not destroy it a second time.
      fogTexObj?.destroy?.();
      fogTexObj = null;
      // Residual texture leaks (#296): the environment, BVH
      // materials and lights textures were never destroyed.
      envTexObj?.destroy?.();
      envTexObj = null;
      bvhMatsTex?.destroy?.();
      bvhMatsTex = null;
      lightsTexObj?.destroy?.();
      lightsTexObj = null;
    },
  };
}

/** The present pipeline's shader source (vertex + fragment), for
 * hosts that present into a canvas context. Exported so the
 * dedicated test can pin the tone-map-once structure. */
export const PBR_RENDER_PRESENT_MODULE_WGSL = `${PBR_RENDER_FULLSCREEN_WGSL}\n${PBR_RENDER_PRESENT_WGSL}`;
