// Phase 19 stage 4 — Pyro volume raymarch math (CPU mirrors).
//
// The raymarch path for the Pyro grid's density field lives in
// components/gpgpuShaderPyroVolume.ts (GLSL) and
// components/scenePyroVolumeSystem.tsx (box mesh + material).
// This module is the shared, unit-testable half: the ray x box
// interval, the Beer-Lambert accumulation the fragment shader
// performs, the tier step table, and the config resolution.
// The solver files (lib/pyroGrid.ts, the grid shaders and the
// grid passes) are untouched by this stage — the render path
// only READS the scalar atlas through the existing
// PyroGridFogFeed.

import type { GpuTier } from './gpuTier';
import { blueNoiseSample } from './blueNoise';

/** Render-path selector values for gpgpuPyroVolumeRender. */
export type PyroVolumeRenderMode = 'fog' | 'raymarch';

/**
 * Resolve the render mode. Anything that is not exactly
 * 'raymarch' resolves to the legacy 'fog' path, so a missing or
 * corrupt key can never mount the new system.
 */
export function pyroVolumeRenderMode(config: { gpgpuPyroVolumeRender?: unknown }): PyroVolumeRenderMode {
  return config.gpgpuPyroVolumeRender === 'raymarch' ? 'raymarch' : 'fog';
}

/**
 * The new system mounts only in raymarch mode AND while the
 * grid solver itself is enabled (the feed is empty otherwise).
 * With the default 'fog' this is always false, which is the
 * structural half of the stage's bit-identity guarantee.
 */
export function pyroVolumeActive(config: { gpgpuPyroVolumeRender?: unknown; gpgpuPyroGridEnabled?: unknown }): boolean {
  return pyroVolumeRenderMode(config) === 'raymarch' && config.gpgpuPyroGridEnabled === true;
}

/** Tier defaults for the march step count (design 4-2). */
export const PYRO_VOLUME_TIER_STEPS: Readonly<Record<GpuTier, number>> = {
  entry: 16,
  standard: 24,
  high: 32,
  flagship: 32,
};

export const PYRO_VOLUME_STEPS_MIN = 8;
export const PYRO_VOLUME_STEPS_MAX = 64;

/**
 * Resolve the effective step count: a manual key in
 * [8, 64] wins; 0 (or anything out of range that is not a
 * finite number) falls back to the tier default.
 */
export function resolvePyroVolumeSteps(tier: GpuTier, override: number): number {
  if (Number.isFinite(override) && override >= PYRO_VOLUME_STEPS_MIN && override <= PYRO_VOLUME_STEPS_MAX) {
    return Math.floor(override);
  }
  return PYRO_VOLUME_TIER_STEPS[tier] ?? PYRO_VOLUME_TIER_STEPS.standard;
}

/** Clamp the self-shadow march step count to [0, 8]. */
export function clampPyroVolumeShadowSteps(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(8, Math.max(0, Math.floor(v)));
}

/** Clamp the extinction scale; negative / non-finite -> 0. */
export function clampPyroVolumeDensity(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(8, Math.max(0, v));
}

export interface Vec3Like { x: number; y: number; z: number }

const AXES = ['x', 'y', 'z'] as const;

/**
 * Ray x axis-aligned box interval (slab method), the CPU twin
 * of the GLSL in gpgpuShaderPyroVolume.ts. `dir` need not be
 * normalised; the returned [t0, t1] are in the same parameter
 * units as `origin + t * dir`. A ray starting inside the box
 * yields t0 = 0. Returns null when the ray misses the box or
 * the box lies entirely behind the origin.
 */
export function rayBoxInterval(
  origin: Vec3Like,
  dir: Vec3Like,
  center: Vec3Like,
  halfExtent: number,
): [number, number] | null {
  let t0 = -Infinity;
  let t1 = Infinity;
  for (const axis of AXES) {
    const lo = center[axis] - halfExtent;
    const hi = center[axis] + halfExtent;
    const d = dir[axis];
    const o = origin[axis];
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return null;
      continue;
    }
    let ta = (lo - o) / d;
    let tb = (hi - o) / d;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }
  if (t1 < 0) return null;
  return [Math.max(0, t0), t1];
}

/**
 * Deterministic per-pixel march jitter in [0, 1): the CPU twin
 * of the fragment shader's jitter (Wave C, foundation item 9
 * premise 1). Both sides sample the shared 128x128 blue-noise
 * rank field (lib/blueNoise.ts) at the frame-rotated offset, so
 * the twin is exact — same bytes, same texel — and the phase
 * rotates with the shared frame index (lib/frameIndex.ts)
 * instead of staying fixed per pixel. `frame` defaults to 0,
 * the pre-temporal fixed phase.
 */
export function pyroVolumeJitter(px: number, py: number, frame = 0): number {
  return blueNoiseSample(px, py, frame);
}

export interface BeerLambertResult {
  /** Accumulated opacity in [0, 1]. */
  alpha: number;
  /** Remaining transmittance in [0, 1]. */
  transmittance: number;
  /** Density-weighted mean temperature of the absorbed light. */
  temperature: number;
}

/**
 * Beer-Lambert accumulation, the CPU twin of the fragment
 * march: for each sample, optical depth tau = density *
 * densityScale * segLen, sample alpha = 1 - exp(-tau), and the
 * running colour/alpha accumulate front-to-back with the
 * running transmittance. Mirrors the shader's early-out: once
 * transmittance drops below 0.02 the remaining samples no
 * longer change the result (the loop still walks them here so
 * the mirror stays a pure function of its inputs; the returned
 * values are identical).
 */
export function pyroVolumeBeerLambert(
  densities: ArrayLike<number>,
  temperatures: ArrayLike<number>,
  segLen: number,
  densityScale: number,
): BeerLambertResult {
  let transmittance = 1;
  let alpha = 0;
  let tempAccum = 0;
  const n = Math.min(densities.length, temperatures.length);
  for (let i = 0; i < n; i += 1) {
    const sigma = Math.max(0, densities[i]) * densityScale;
    const a = 1 - Math.exp(-sigma * segLen);
    const w = transmittance * a;
    alpha += w;
    tempAccum += w * Math.max(0, temperatures[i]);
    transmittance *= 1 - a;
  }
  return {
    alpha,
    transmittance,
    temperature: alpha > 1e-12 ? tempAccum / alpha : 0,
  };
}

/**
 * Cube-domain transmittance toward a light direction, the CPU
 * twin of the fragment shader's self-shadow march: steps from
 * `from` along `dir` (normalised) for `segmentLength` world
 * units in `steps` equal steps, sampling density through the
 * caller's field function (world position -> density).
 */
export function pyroVolumeCubeTransmittance(
  sampleDensity: (p: Vec3Like) => number,
  from: Vec3Like,
  dir: Vec3Like,
  segmentLength: number,
  steps: number,
  densityScale: number,
): number {
  if (steps <= 0 || segmentLength <= 0) return 1;
  const segLen = segmentLength / steps;
  let transmittance = 1;
  for (let i = 0; i < steps; i += 1) {
    const t = (i + 0.5) * segLen;
    const d = sampleDensity({
      x: from.x + dir.x * t,
      y: from.y + dir.y * t,
      z: from.z + dir.z * t,
    });
    transmittance *= Math.exp(-Math.max(0, d) * densityScale * segLen);
  }
  return transmittance;
}

// ── Wave C, foundation item 7 stage 1: phase + multi-scatter twins ──
//
// The functions below are the CPU twins of the foundation-item-7
// terms whose product form was fixed by the K7-2 decision (see
// kalokagathia-pro/INTEGRATION_WAVE_C_KI67_PLAN.md §1 and §6).
// Stage 1 builds ONLY the twins; the GLSL side of
// components/gpgpuShaderPyroVolume.ts gains the matching terms
// in stage 2, wired to the keys gpgpuPyroVolumeMultiScatter /
// gpgpuPyroVolumePhaseG that wave B already registered. The
// identity discipline (C-2) is carried by the uniform values:
// pyroPhaseHG(c, 0) is exactly 1 and the multi-scatter gain is
// exactly 1 at strength 0, so at the keys' defaults the shade
// march below reproduces the current fragment formula
// term-for-term.

/**
 * Multi-scatter coefficient for the Pyro shade march,
 * calibrated in stage 3 (K7-4). The provisional 0.45 carried
 * over from the isolated verification scene only had the
 * direction and order of its gain verified there (the form's
 * own output measured 1.08x at albedo 0.85); against a Monte
 * Carlo multi-bounce reference of that same scene (delta
 * tracking + next-event estimation, its single-scatter term
 * regression-checked against the isolated CPU reference to
 * within 0.4%), the true gain at the canonical scene is
 * 1.74x, and a weighted least-squares fit of this
 * coefficient over a density x albedo grid (48 scenes)
 * gives 4.13. The per-scene implied coefficients span
 * 1.7..18 (median 5.2): the single-coefficient form cannot
 * be exact everywhere — the residual structure is recorded
 * in kalokagathia-pro/INTEGRATION_WAVE_C_RECORD.md (stage 3).
 */
export const PYRO_VOLUME_MULTI_SCATTER_COEF = 4.13;

/**
 * Henyey-Greenstein phase function in the normalisation where
 * g = 0 gives exactly 1: (1 - g^2) / (1 + g^2 - 2 g c)^1.5.
 * The pure twin of the GLSL `kaloPhaseHG` the shader gains in
 * stage 2; the expression exists exactly once on the CPU side
 * (lib/shadowOcclusion.ts re-exports it as fogPhaseHG). At
 * g = 0 the result is exactly 1 for every c (pow(1, 1.5) = 1),
 * which is what makes the phase term an identity at the key's
 * default. `g` is the key value (-0.9..0.9); no clamping is
 * applied here, matching the shader.
 */
export function pyroPhaseHG(cosTheta: number, g: number): number {
  const g2 = g * g;
  return (1 - g2) / Math.pow(1 + g2 - 2 * g * cosTheta, 1.5);
}

export interface PyroShadeMarchOptions {
  /** March segment length (world units), (t1 - t0) / steps. */
  segLen: number;
  /**
   * Extinction normalisation of the shader: uPyroVolumeDensity
   * divided by (2 * halfExtent). Per-sample optical depth is
   * dens * norm * segLen.
   */
  norm: number;
  /** uColor as [r, g, b]; doubles as the medium albedo. */
  color: readonly [number, number, number];
  /** uPyroTempAmount. Default 0. */
  tempAmount?: number;
  /**
   * Phase anisotropy g (key gpgpuPyroVolumePhaseG). Default 0,
   * where the phase factor is exactly 1 and the march is the
   * legacy formula.
   */
  phaseG?: number;
  /**
   * dot(rayDir, lightDir) for this fragment. The light is
   * directional, so the shader evaluates the phase once per
   * fragment outside the loop; the twin does the same.
   * Default 1 (forward).
   */
  phaseCos?: number;
  /**
   * Multi-scatter strength (key gpgpuPyroVolumeMultiScatter,
   * 0..2). Default 0, where the gain is exactly 1 and the
   * light-transmittance column is never read for this term
   * (the K7-6 branch shape: the term only exists above 0).
   */
  multiScatter?: number;
  /**
   * Calibration coefficient of the multi-scatter gain.
   * Default PYRO_VOLUME_MULTI_SCATTER_COEF (stage-3 calibrated).
   */
  multiScatterCoef?: number;
  /**
   * Per-sample light transmittance Ts: the shader's raw
   * lTrans BEFORE the 0.65 shade mix (producible with
   * pyroVolumeCubeTransmittance). It drives the shade mix
   * when `selfShadow` is on, and the multiAcc accumulation
   * whenever multiScatter > 0. Missing entries read as 1.
   */
  lightTransmittance?: ArrayLike<number> | null;
  /**
   * Whether the self-shadow march ran for this fragment
   * (shadowSteps > 0 in the shader): shade = mix(1, Ts, 0.65).
   * When false the shade stays 1 even if a Ts column is
   * supplied for the multi-scatter term alone (the K7-6
   * branch-extension shape). Default: true when a Ts column
   * is supplied.
   */
  selfShadow?: boolean;
}

export interface PyroShadeMarchResult {
  /** Front-to-back accumulated colour, before the alpha divide. */
  colorAcc: [number, number, number];
  /** colorAcc / max(alpha, 1e-4): the fragment colour before uOpacity. */
  color: [number, number, number];
  /** Accumulated opacity in [0, 1]. */
  alpha: number;
  /** Remaining transmittance in [0, 1]. */
  transmittance: number;
  /**
   * Multi-scatter accumulator, sum of transmittance * dens *
   * Ts * segLen over the gated samples (the isolated form's
   * multiAcc). Always accumulated when multiScatter > 0 so
   * callers can inspect it; 0 when the strength is 0.
   */
  multiAcc: number;
  /**
   * Albedo accumulator (WC-KI9P2 SVGF2 separation): sum of
   * transmittance * a * baseColour over the gated samples —
   * the march's weights applied to the medium's base colour
   * alone (no shading factor, no temperature emission). The
   * weights telescope (their sum is alpha), so for a uniform
   * base colour the separated albedo is that colour exactly.
   */
  albedoAcc: [number, number, number];
  /** albedoAcc / max(alpha, 1e-4): the volume's albedo image. */
  albedo: [number, number, number];
}

/**
 * Full shade march, the CPU twin of the PYRO_VOLUME_FRAG loop
 * including the foundation-item-7 terms in their decided
 * product form:
 *
 *   shade       = selfShadow ? mix(1, Ts, 0.65) : 1
 *   sampleColor = uColor * (0.35 + 0.65 * shade * hg)
 *               + uColor * min(temp, 3) * tempAmount
 *   albedoAcc  += transmittance * a * uColor   (SVGF2 separation)
 *   multiAcc   += transmittance * dens * Ts * segLen   (ms > 0)
 *   gain[c]     = 1 + ms * coef * uColor[c]^2 * multiAcc
 *   colorAcc   *= gain        (after the loop, before the divide)
 *
 * Inputs are the shader's per-sample values: `densities` is
 * the shader's `dens` (atlas density clamped at 24, times the
 * domain fade) and `temperatures` is `s.g * fade` (the twin
 * applies the shader's min(., 3) cap itself). The loop mirrors
 * the shader's control flow exactly, including the dens >
 * 0.001 gate and the transmittance < 0.02 early-out. At
 * phaseG = 0 and multiScatter = 0 the result is the legacy
 * march, term for term.
 */
export function pyroVolumeShadeMarch(
  densities: ArrayLike<number>,
  temperatures: ArrayLike<number>,
  options: PyroShadeMarchOptions,
): PyroShadeMarchResult {
  const { segLen, norm } = options;
  const color = options.color;
  const tempAmount = options.tempAmount ?? 0;
  const phaseG = options.phaseG ?? 0;
  const multiScatter = options.multiScatter ?? 0;
  const coef = options.multiScatterCoef ?? PYRO_VOLUME_MULTI_SCATTER_COEF;
  const tsColumn = options.lightTransmittance ?? null;
  const selfShadow = options.selfShadow ?? (tsColumn !== null);
  // Directional light: the phase is a per-fragment constant,
  // evaluated once outside the loop exactly as in the shader.
  const hg = pyroPhaseHG(options.phaseCos ?? 1, phaseG);
  let transmittance = 1;
  let multiAcc = 0;
  const colorAcc: [number, number, number] = [0, 0, 0];
  const albedoAcc: [number, number, number] = [0, 0, 0];
  const n = Math.min(densities.length, temperatures.length);
  for (let i = 0; i < n; i += 1) {
    const dens = densities[i];
    if (dens > 0.001) {
      const ts = tsColumn !== null && i < tsColumn.length ? tsColumn[i] : 1;
      const shade = selfShadow ? 1.0 * (1.0 - 0.65) + ts * 0.65 : 1.0;
      const a = 1 - Math.exp(-dens * norm * segLen);
      const base = 0.35 + 0.65 * shade * hg;
      const temp = Math.min(temperatures[i], 3.0);
      const w = transmittance * a;
      colorAcc[0] += w * (color[0] * base + color[0] * temp * tempAmount);
      colorAcc[1] += w * (color[1] * base + color[1] * temp * tempAmount);
      colorAcc[2] += w * (color[2] * base + color[2] * temp * tempAmount);
      albedoAcc[0] += w * color[0];
      albedoAcc[1] += w * color[1];
      albedoAcc[2] += w * color[2];
      if (multiScatter > 0) {
        multiAcc += transmittance * dens * ts * segLen;
      }
      transmittance *= 1 - a;
      if (transmittance < 0.02) break; // early termination (shader)
    }
  }
  if (multiScatter > 0) {
    // Isolated form L * (1 + coef * albedo^2 * multiAcc), with
    // uColor standing in for the albedo per component (K7-2
    // decision: component-wise, never a luminance collapse).
    colorAcc[0] *= 1 + multiScatter * coef * color[0] * color[0] * multiAcc;
    colorAcc[1] *= 1 + multiScatter * coef * color[1] * color[1] * multiAcc;
    colorAcc[2] *= 1 + multiScatter * coef * color[2] * color[2] * multiAcc;
  }
  const alpha = 1 - transmittance;
  const denom = Math.max(alpha, 1e-4);
  return {
    colorAcc,
    color: [colorAcc[0] / denom, colorAcc[1] / denom, colorAcc[2] / denom],
    alpha,
    transmittance,
    multiAcc,
    albedoAcc,
    albedo: [albedoAcc[0] / denom, albedoAcc[1] / denom, albedoAcc[2] / denom],
  };
}
