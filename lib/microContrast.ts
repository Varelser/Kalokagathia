/**
 * Micro-contrast (Area 3, Phase 3C — GS-13-3CD): an
 * optional post stage that lifts local contrast in the
 * mid-tones while leaving the global tone curve alone.
 *
 * Definition (implementation-design addendum, the
 * controlling text): on the log domain L_log (log2
 * luminance, EV), a 5x5 separable bilateral filter
 * (sigma_r ~= 1.0 EV) estimates the local base; the
 * detail d = L_log - base is added back scaled by the
 * strength and by the mid-tone mask w_mid = 4y(1-y),
 * where y is the log luminance normalized over the
 * silver curve's EV domain (SILVER_CURVE_DEFAULTS:
 * -10..+6.5 EV, the same domain the tone curve uses).
 * The filtered luminance ratio is applied to RGB, so
 * hue is untouched; in monochrome use it is a pure
 * luminance operation.
 *
 * The pass (components/microContrastPass.ts) runs the
 * two separable halves as two shader passes over an
 * internal target. This module holds the shader text,
 * the key resolution, and a CPU reference of the same
 * math that the dedicated test pins the shader text
 * against (constants and structure).
 */
import { SILVER_CURVE_DEFAULTS } from './silverCurve';

export const MICRO_CONTRAST_SIGMA_R_EV = 1.0;
export const MICRO_CONTRAST_SIGMA_S_PX = 1.0;
export const MICRO_CONTRAST_RADIUS = 2;

export interface MicroContrastSettings {
  enabled: boolean;
  strength: number;
}

export function resolveMicroContrastSettings(config: {
  postMicroContrastEnabled?: unknown;
  postMicroContrastStrength?: unknown;
} | null | undefined): MicroContrastSettings {
  const enabled = config?.postMicroContrastEnabled === true;
  const raw = config?.postMicroContrastStrength;
  const strength = typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(2, Math.max(0, raw))
    : 1;
  return { enabled, strength };
}

/** Spatial weights for offsets -2..2 (Gaussian, sigma in px). */
export function microContrastSpatialWeights(): number[] {
  const s = MICRO_CONTRAST_SIGMA_S_PX;
  const w: number[] = [];
  for (let k = -MICRO_CONTRAST_RADIUS; k <= MICRO_CONTRAST_RADIUS; k++) {
    w.push(Math.exp(-(k * k) / (2 * s * s)));
  }
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((v) => v / sum);
}

export function microContrastRangeWeight(deltaEv: number): number {
  const s = MICRO_CONTRAST_SIGMA_R_EV;
  return Math.exp(-(deltaEv * deltaEv) / (2 * s * s));
}

/** y in [0,1]: log luminance normalized over the silver EV domain. */
export function microContrastMaskY(luma: number): number {
  const l = Math.log2(Math.max(luma, 1e-6));
  const y = (l - SILVER_CURVE_DEFAULTS.minEv)
    / (SILVER_CURVE_DEFAULTS.maxEv - SILVER_CURVE_DEFAULTS.minEv);
  return Math.min(1, Math.max(0, y));
}

export function microContrastMidMask(luma: number): number {
  const y = microContrastMaskY(luma);
  return 4 * y * (1 - y);
}

/**
 * CPU reference of the full filter on a luma plane
 * (linear values, row-major). Two separable bilateral
 * halves, then the masked detail add-back. The test
 * pins: strength 0 is the identity, a flat field is
 * unchanged at any strength, a step edge keeps its
 * mean level (bilateral range weight blocks bleed),
 * and the mask peaks at mid-grey (0.18 linear).
 */
export function microContrastReference(
  luma: Float32Array, width: number, height: number, strength: number,
): Float32Array {
  const log = new Float32Array(luma.length);
  for (let i = 0; i < luma.length; i++) log[i] = Math.log2(Math.max(luma[i], 1e-6));
  const w = microContrastSpatialWeights();
  const r = MICRO_CONTRAST_RADIUS;
  const half = new Float32Array(luma.length);
  const base = new Float32Array(luma.length);
  const bilateral = (
    src: Float32Array, dst: Float32Array, horizontal: boolean,
  ) => {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const c = src[y * width + x];
        let sum = 0;
        let wsum = 0;
        for (let k = -r; k <= r; k++) {
          const nx = horizontal ? Math.min(width - 1, Math.max(0, x + k)) : x;
          const ny = horizontal ? y : Math.min(height - 1, Math.max(0, y + k));
          const v = src[ny * width + nx];
          const wgt = w[k + r] * microContrastRangeWeight(v - c);
          sum += wgt * v;
          wsum += wgt;
        }
        dst[y * width + x] = sum / wsum;
      }
    }
  };
  bilateral(log, half, true);
  bilateral(half, base, false);
  const out = new Float32Array(luma.length);
  for (let i = 0; i < luma.length; i++) {
    const d = log[i] - base[i];
    const m = microContrastMidMask(luma[i]);
    out[i] = Math.pow(2, log[i] + strength * m * d);
  }
  return out;
}

const HELPERS = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uTexel;
uniform float uSigmaR;
varying vec2 vUv;
float lumaOf(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float logLumaOf(vec3 c) { return log2(max(lumaOf(c), 1e-6)); }
float rangeWeight(float deltaEv) {
  return exp(-(deltaEv * deltaEv) / (2.0 * uSigmaR * uSigmaR));
}
float spatialWeight(float k) {
  float s = ${MICRO_CONTRAST_SIGMA_S_PX.toFixed(2)};
  return exp(-(k * k) / (2.0 * s * s));
}
`;

/** Horizontal half: outputs the bilaterally filtered log luma in .r (linear-packed as 2^l in .rgb for the V half's reuse). */
export const MICRO_CONTRAST_H_FRAG = /* glsl */ `
${HELPERS}
void main() {
  float c = logLumaOf(texture2D(tDiffuse, vUv).rgb);
  float sum = 0.0;
  float wsum = 0.0;
  for (int k = -2; k <= 2; k++) {
    vec2 uv = vUv + vec2(float(k) * uTexel.x, 0.0);
    float v = logLumaOf(texture2D(tDiffuse, uv).rgb);
    float wgt = spatialWeight(float(k)) * rangeWeight(v - c);
    sum += wgt * v;
    wsum += wgt;
  }
  float l = sum / wsum;
  gl_FragColor = vec4(vec3(pow(2.0, l)), 1.0);
}
`;

/** Vertical half + masked detail add-back against the original input (tOrig). */
export const MICRO_CONTRAST_V_FRAG = /* glsl */ `
${HELPERS}
uniform sampler2D tOrig;
uniform float uStrength;
uniform float uMinEv;
uniform float uMaxEv;
void main() {
  float c = logLumaOf(texture2D(tDiffuse, vUv).rgb);
  float sum = 0.0;
  float wsum = 0.0;
  for (int k = -2; k <= 2; k++) {
    vec2 uv = vUv + vec2(0.0, float(k) * uTexel.y);
    float v = logLumaOf(texture2D(tDiffuse, uv).rgb);
    float wgt = spatialWeight(float(k)) * rangeWeight(v - c);
    sum += wgt * v;
    wsum += wgt;
  }
  float base = sum / wsum;
  vec3 orig = texture2D(tOrig, vUv).rgb;
  float lOrig = logLumaOf(orig);
  float detail = lOrig - base;
  float y = clamp((lOrig - uMinEv) / (uMaxEv - uMinEv), 0.0, 1.0);
  float mask = 4.0 * y * (1.0 - y);
  float lOut = lOrig + uStrength * mask * detail;
  float lumaIn = max(lumaOf(orig), 1e-6);
  float scale = pow(2.0, lOut) / lumaIn;
  gl_FragColor = vec4(orig * scale, 1.0);
}
`;
