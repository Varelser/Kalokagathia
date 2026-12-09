// Volume albedo source + demodulated guide for the SVGF
// stage's second stage (WC-KI9P2 SVGF2): the recorded
// stage-2 albedo separation (foundation-impl/ki9-svgf/
// PREMISE_CHECK.md premise #14 — the volume colour is
// integrated with the lighting inside the march, so the
// separation is a second-stage work).
//
// What the separation can and cannot do at this stage's
// position is recorded in the unit's S1 design memo: the
// SVGF input is the finished frame (particle colour and
// volume colour already composited), so the original-form
// demodulation of the whole frame (signal = albedo ×
// illumination, divided out and re-multiplied on the
// signal path) is not algebraically constructible from
// the signals publishable here. This module therefore
// carries the GUIDE form: the march's own albedo image
// (the march integrates the medium's base colour with the
// same weights as the colour — the albedo variant of
// buildPyroVolumeFrag in components/gpgpuShaderPyroVolume.ts,
// twin pyroVolumeShadeMarch in lib/pyroVolumeMath.ts) is
// captured by components/VolumeAlbedoCapture.tsx and used
// by the à-trous filter ONLY as its luminance guide: the
// edge-stopping differences are computed on the
// demodulated guide image g = F / mix(1, Av, coverage),
// so medium-colour steps (the temperature LUT's colour
// variation) stop stopping the filter while illumination
// steps (self-shadow, phase) still do. The signal path
// and the accumulation clamp are untouched.
//
// Degradation is explicit: no source reads as "no
// demodulation", the guide is the frame itself and the
// à-trous runs the pre-stage-2 form verbatim.

import type * as THREE from 'three';

/**
 * CPU twin of the demodulated guide (the GLSL twin is
 * SVGF_ALBEDO_GLSL below; the two must never drift apart).
 * `texel` is the captured albedo texel (Av · c, c) with
 * c = alpha · uOpacity — the volume's own blend factor in
 * the finished frame: rgb/a recovers the volume albedo Av,
 * and the demodulation factor is mixed by the coverage c
 * (no volume -> factor 1, full volume -> factor Av).
 */
export function svgfDemodulatedGuideColor(
  color: readonly [number, number, number],
  texel: readonly [number, number, number, number],
): [number, number, number] {
  const coverage = Math.min(1, Math.max(0, texel[3]));
  if (coverage < 1e-4) return [color[0], color[1], color[2]];
  const denom = Math.max(texel[3], 1e-4);
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    const albedo = texel[i] / denom;
    const factor = 1 + (Math.max(albedo, 1e-3) - 1) * coverage;
    out[i] = color[i] / factor;
  }
  return out;
}

/** GLSL twin of svgfDemodulatedGuideColor (same formula,
 *  same edge rules). The `ready` flag folds the no-source
 *  case into the same expression: with ready 0 the colour
 *  returns unchanged. Declares no uniforms of its own. */
export const SVGF_ALBEDO_GLSL = /* glsl */ `
vec3 kaloSvgfDemodulatedGuide(vec3 color, vec4 albedoTexel, float ready) {
  if (ready < 0.5) return color;
  float coverage = clamp(albedoTexel.a, 0.0, 1.0);
  if (coverage < 0.0001) return color;
  vec3 albedo = albedoTexel.rgb / max(albedoTexel.a, 0.0001);
  vec3 factor = mix(vec3(1.0), max(albedo, vec3(0.001)), coverage);
  return color / factor;
}
`;

// ---------------------------------------------------------------------------
// Captured albedo source (capture publishes, the SVGF pass
// reads at composite time). Null whenever the volume does
// not stand in the frame — the pass then runs the
// pre-stage-2 à-trous form verbatim.

export interface SvgfAlbedoSource {
  /** RGBA16F: rgb = Av · (alpha · uOpacity), a = alpha · uOpacity. */
  texture: THREE.Texture;
}

let currentSource: SvgfAlbedoSource | null = null;

export function setSvgfAlbedoSource(next: SvgfAlbedoSource | null): void {
  currentSource = next;
}

export function getSvgfAlbedoSource(): SvgfAlbedoSource | null {
  return currentSource;
}
