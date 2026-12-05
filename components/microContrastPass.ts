// Micro-contrast pass (Area 3 Phase 3C, GS-13-3CD): the
// 'micro-contrast' post stage. A 5x5 separable bilateral
// filter on the log2 luminance estimates the local base;
// the detail (original minus base) is added back scaled
// by the strength and the mid-tone mask 4y(1-y), y being
// the log luminance normalized over the silver curve's
// EV domain. The result is applied to RGB as a luminance
// ratio, so hue is untouched. Math and constants live in
// lib/microContrast.ts; the design's controlling text is
// the AREA3_PHASE3A_IMPL_DESIGN.md addendum.
//
// Two sub-passes over one internal target (horizontal
// bilateral, then vertical bilateral + add-back), the
// same internal-target shape as cellularPass.ts. The
// stage exists in the stack only while it would change a
// pixel (lib/postFxStack.ts), so an off or zero-strength
// configuration never constructs a frame cost here.

import { Pass } from 'postprocessing';
import * as THREE from 'three';
import {
  MICRO_CONTRAST_H_FRAG,
  MICRO_CONTRAST_V_FRAG,
  MICRO_CONTRAST_SIGMA_R_EV,
} from '../lib/microContrast';
import { SILVER_CURVE_DEFAULTS } from '../lib/silverCurve';

// Matches postprocessing's shared fullscreen vertex shader
// convention (see feedbackPass.ts).
const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

function makeWorkTarget(width: number, height: number) {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

export class MicroContrastPass extends Pass {
  strength = 1;

  private workTarget: THREE.WebGLRenderTarget;

  private hMaterial: THREE.ShaderMaterial;

  private vMaterial: THREE.ShaderMaterial;

  private fullWidth = 1;

  private fullHeight = 1;

  constructor() {
    super('MicroContrastPass');
    this.workTarget = makeWorkTarget(1, 1);
    this.hMaterial = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: MICRO_CONTRAST_H_FRAG,
      uniforms: {
        tDiffuse: { value: null },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uSigmaR: { value: MICRO_CONTRAST_SIGMA_R_EV },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.vMaterial = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: MICRO_CONTRAST_V_FRAG,
      uniforms: {
        tDiffuse: { value: null },
        tOrig: { value: null },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uSigmaR: { value: MICRO_CONTRAST_SIGMA_R_EV },
        uStrength: { value: this.strength },
        uMinEv: { value: SILVER_CURVE_DEFAULTS.minEv },
        uMaxEv: { value: SILVER_CURVE_DEFAULTS.maxEv },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.fullscreenMaterial = this.vMaterial;
    this.needsSwap = true;
  }

  private syncSize(): void {
    if (this.workTarget.width !== this.fullWidth || this.workTarget.height !== this.fullHeight) {
      this.workTarget.setSize(this.fullWidth, this.fullHeight);
    }
    const texel = new THREE.Vector2(1 / this.fullWidth, 1 / this.fullHeight);
    (this.hMaterial.uniforms.uTexel.value as THREE.Vector2).copy(texel);
    (this.vMaterial.uniforms.uTexel.value as THREE.Vector2).copy(texel);
  }

  override render(
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget,
    outputBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.syncSize();
    this.hMaterial.uniforms.tDiffuse.value = inputBuffer.texture;
    this.fullscreenMaterial = this.hMaterial;
    renderer.setRenderTarget(this.workTarget);
    renderer.render(this.scene, this.camera);

    this.vMaterial.uniforms.tDiffuse.value = this.workTarget.texture;
    this.vMaterial.uniforms.tOrig.value = inputBuffer.texture;
    this.vMaterial.uniforms.uStrength.value = this.strength;
    this.fullscreenMaterial = this.vMaterial;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  override setSize(width: number, height: number): void {
    this.fullWidth = Math.max(1, width);
    this.fullHeight = Math.max(1, height);
    this.syncSize();
  }

  override dispose(): void {
    this.workTarget.dispose();
    this.hMaterial.dispose();
    this.vMaterial.dispose();
    super.dispose();
  }
}
