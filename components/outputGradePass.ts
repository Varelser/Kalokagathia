// Output grade pass (Kinetix integration B2): final-stage exposure
// multiplier plus an optional ACES filmic tone curve, mirroring the
// Kinetix output stage (ACESFilmicToneMapping + exposure on the
// renderer). Implemented as a shader pass instead of touching the
// renderer so the stage only exists when the user opts in — with the
// defaults (exposure 1.0, 'legacy', brand duotone off) the stage is
// inactive and the composer output is unchanged. The ACES curve is
// the standard Narkowicz fit, re-implemented here. Pro-2 adds the
// brand monochrome duotone to the same stage (see FRAG).

import { Pass } from 'postprocessing';
import * as THREE from 'three';
import { SILVER_CURVE_DEFAULTS, SILVER_CURVE_GLSL } from '../lib/silverCurve';
import { BLUE_NOISE_SIZE, blueNoiseTexture } from '../lib/blueNoise';

// Matches postprocessing's shared fullscreen vertex shader convention
// (see feedbackPass.ts): vUv is derived from clip-space position.
const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

const FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uExposure;
uniform float uAces;
uniform float uSilver;
uniform float uSilverMono;
uniform float uBnEnabled;
uniform sampler2D uBnTex;
uniform float uBrandEnabled;
uniform vec3 uBrandColor;
uniform float uBrandMid;
uniform float uReservedEnabled;
uniform float uReservedFloor;
uniform float uReservedCeiling;
varying vec2 vUv;

vec3 acesFilmic(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
${SILVER_CURVE_GLSL}
void main() {
  vec3 color = texture2D(tDiffuse, vUv).rgb * uExposure;
  if (uAces > 0.5) {
    color = acesFilmic(color);
  }
  if (uSilver > 0.5 && uSilverMono > 0.5) {
    // Silver-gelatin curve (Area 3 Phase 3B): monochrome only,
    // per the design brief's branch decision — the luma runs
    // through the log-domain S-curve (exposure already applied
    // above, so the curve's own multiplier is 1) and the frame
    // becomes the curved luma. Colour rendering keeps the
    // legacy / ACES paths untouched.
    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = vec3(silverGelatinCurve(luma, 1.0));
  }
  if (uBrandEnabled > 0.5) {
    // Brand monochrome (Pro-2): single-colour duotone. Luminance is
    // remapped through a black -> brand -> white ramp; the ramp's
    // midpoint sits at the brand colour's own luminance so a bright
    // brand colour keeps its dark tones and a dark one keeps its
    // highlights, instead of crushing one end of the monochrome scale.
    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    float mid = clamp(uBrandMid, 0.02, 0.98);
    color = luma < mid
      ? mix(vec3(0.0), uBrandColor, luma / mid)
      : mix(uBrandColor, vec3(1.0), (luma - mid) / (1.0 - mid));
  }
  if (uReservedEnabled > 0.5) {
    // Reserved palette ramp (Phase 15, ink): the finished frame is
    // remapped into [floor, ceiling] as the stage's last word, so
    // the extremes of the range stay reserved — no pixel can reach
    // pure white or pure black, whatever the earlier stages did.
    float lo = clamp(uReservedFloor, 0.0, 0.45);
    float hi = clamp(uReservedCeiling, 0.55, 1.0);
    color = mix(vec3(lo), vec3(hi), clamp(color, 0.0, 1.0));
  }
  if (uBnEnabled > 0.5) {
    // BN-TPDF (Area 3, Phase 3B): the stage's true last word.
    // Two taps of the blue-noise rank field at a fixed offset
    // (fixed phase — no temporal animation, per the flicker
    // registration) form a triangular PDF of ±1 LSB at the
    // 8-bit output, decorrelating the quantisation error
    // spatially instead of letting it band or crawl. The
    // reserved ramp above clamps its range to [0.03, 0.94] at
    // the widest, so ±1/255 here can never reach pure black
    // or white either.
    vec2 bnUv = gl_FragCoord.xy / ${BLUE_NOISE_SIZE}.0;
    float n1 = texture2D(uBnTex, bnUv).r;
    float n2 = texture2D(uBnTex, bnUv + vec2(0.754877666, 0.569840291)).r;
    color += vec3((n1 + n2 - 1.0) / 255.0);
  }
  gl_FragColor = vec4(color, 1.0);
}
`;

export class OutputGradePass extends Pass {
  exposure = 1.0;

  aces = false;

  /** Silver-gelatin curve (Area 3 Phase 3B); monochrome-gated by the host. */
  silver = false;

  silverMono = true;

  silverContrast = SILVER_CURVE_DEFAULTS.contrast;

  silverToeGamma = SILVER_CURVE_DEFAULTS.toeGamma;

  silverShoulderGamma = SILVER_CURVE_DEFAULTS.shoulderGamma;

  /** BN-TPDF final dither (Area 3 Phase 3B); host gates it to the silver pipeline. */
  bnEnabled = false;

  brandEnabled = false;

  brandColor = new THREE.Color('#c8372d');

  reservedEnabled = false;

  reservedFloor = 0.03;

  reservedCeiling = 0.94;

  private material: THREE.ShaderMaterial;

  constructor() {
    super('OutputGradePass');
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        tDiffuse: { value: null },
        uExposure: { value: this.exposure },
        uAces: { value: 0 },
        uSilver: { value: 0 },
        uSilverMono: { value: 1 },
        uBnEnabled: { value: 0 },
        uBnTex: { value: blueNoiseTexture() },
        uSilverMinEv: { value: SILVER_CURVE_DEFAULTS.minEv },
        uSilverMaxEv: { value: SILVER_CURVE_DEFAULTS.maxEv },
        uSilverPivotY: { value: SILVER_CURVE_DEFAULTS.pivotY },
        uSilverContrast: { value: SILVER_CURVE_DEFAULTS.contrast },
        uSilverToeGamma: { value: SILVER_CURVE_DEFAULTS.toeGamma },
        uSilverShoulderGamma: { value: SILVER_CURVE_DEFAULTS.shoulderGamma },
        uBrandEnabled: { value: 0 },
        uBrandColor: { value: new THREE.Color('#c8372d') },
        uBrandMid: { value: 0.18 },
        uReservedEnabled: { value: 0 },
        uReservedFloor: { value: 0.03 },
        uReservedCeiling: { value: 0.94 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.fullscreenMaterial = this.material;
    this.needsSwap = true;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget,
    outputBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.material.uniforms.tDiffuse.value = inputBuffer.texture;
    this.material.uniforms.uExposure.value = this.exposure;
    this.material.uniforms.uAces.value = this.aces ? 1 : 0;
    this.material.uniforms.uSilver.value = this.silver ? 1 : 0;
    this.material.uniforms.uSilverMono.value = this.silverMono ? 1 : 0;
    this.material.uniforms.uBnEnabled.value = this.bnEnabled ? 1 : 0;
    this.material.uniforms.uSilverContrast.value = this.silverContrast;
    this.material.uniforms.uSilverToeGamma.value = this.silverToeGamma;
    this.material.uniforms.uSilverShoulderGamma.value = this.silverShoulderGamma;
    this.material.uniforms.uBrandEnabled.value = this.brandEnabled ? 1 : 0;
    (this.material.uniforms.uBrandColor.value as THREE.Color).copy(this.brandColor);
    this.material.uniforms.uBrandMid.value =
      0.2126 * this.brandColor.r + 0.7152 * this.brandColor.g + 0.0722 * this.brandColor.b;
    this.material.uniforms.uReservedEnabled.value = this.reservedEnabled ? 1 : 0;
    this.material.uniforms.uReservedFloor.value = this.reservedFloor;
    this.material.uniforms.uReservedCeiling.value = this.reservedCeiling;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  override dispose(): void {
    this.material.dispose();
    super.dispose();
  }
}
