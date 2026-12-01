// Glitch pass (Phase AM): horizontal bands of the frame
// displaced sideways by a deterministic hash of (band, time
// quantum), plus a fine per-row jitter — the block-displacement
// / scanline-slice grammar (the data-mosh part of the audit
// row, frame-to-frame motion transfer, is out of scope). The
// time quantum comes from the pass's own frame counter, so a
// deterministic render reproduces the pattern frame for frame.
// Amount 0 makes every shift exactly 0 (the sampled UV is the
// identity), and the stage only exists while
// postGlitchEnabled is on. The hash grammar is the GLSL twin
// of lib/glitchField.ts.

import { Pass } from 'postprocessing';
import * as THREE from 'three';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

const FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uAmount;
uniform float uBands;
uniform float uQuantum;
uniform float uHeight;
uniform float uBlocks;
uniform float uChannelShift;
uniform float uChannelDrop;
varying vec2 vUv;

float hash1(float x) {
  vec3 p3 = fract(vec3(x) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  float band = floor(vUv.y * uBands);
  float h = hash1(band * 12.9898 + uQuantum * 78.233);
  float gate = hash1(band * 39.425 + uQuantum * 11.135 + 7.77);
  float shift = gate > 0.55 ? (h * 2.0 - 1.0) * uAmount : 0.0;
  float row = floor(vUv.y * uHeight);
  shift += (hash1(row * 3.717 + uQuantum * 51.31) * 2.0 - 1.0) * uAmount * 0.12;
  vec2 uv = vec2(fract(vUv.x + shift), vUv.y);
  // 2D block corruption: gated blocks take their own 2D
  // shift, scaled by uBlocks (0 = inert).
  float blockX = floor(vUv.x * uBands);
  float blockGate = hash1(blockX * 17.17 + band * 29.29 + uQuantum * 3.71);
  if (blockGate > 0.6) {
    float hx = hash1(blockX * 41.13 + band * 13.73 + uQuantum * 91.17);
    float hy = hash1(blockX * 7.93 + band * 53.31 + uQuantum * 47.53 + 3.19);
    uv += vec2(hx * 2.0 - 1.0, hy * 2.0 - 1.0) * uBlocks * 0.15;
    uv = vec2(fract(uv.x), fract(uv.y));
  }
  // Per-channel corruption: R leads, B trails; one
  // channel may drop per band (both inert at 0).
  vec3 col;
  col.r = texture2D(tDiffuse, vec2(fract(uv.x + uChannelShift), uv.y)).r;
  col.g = texture2D(tDiffuse, uv).g;
  col.b = texture2D(tDiffuse, vec2(fract(uv.x - uChannelShift), uv.y)).b;
  float dropGate = hash1(band * 23.77 + uQuantum * 67.31 + 5.13);
  if (dropGate < uChannelDrop * 0.5) {
    float which = mod(floor(hash1(band * 59.19 + uQuantum * 19.87 + 9.41) * 3.0), 3.0);
    if (which < 0.5) col.r = 0.0;
    else if (which < 1.5) col.g = 0.0;
    else col.b = 0.0;
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

export class GlitchPass extends Pass {
  amount = 0.08;

  bands = 24;

  /** Steps per second; the quantum advances at this rate. */
  rate = 8;

  /** Extension (rendering family): 2D block strength,
   *  per-channel shift and drop. All 0 = legacy glitch. */
  blocks = 0;

  channelShift = 0;

  channelDrop = 0;

  private frameCount = 0;

  private material: THREE.ShaderMaterial;

  constructor() {
    super('GlitchPass');
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        tDiffuse: { value: null },
        uAmount: { value: this.amount },
        uBands: { value: this.bands },
        uQuantum: { value: 0 },
        uHeight: { value: 1 },
        uBlocks: { value: this.blocks },
        uChannelShift: { value: this.channelShift },
        uChannelDrop: { value: this.channelDrop },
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
    this.frameCount += 1;
    // The deterministic renderer assumes ~60 fps; the quantum
    // is a pure function of the pass's own frame count.
    const quantum = Math.floor((this.frameCount * this.rate) / 60);
    this.material.uniforms.tDiffuse.value = inputBuffer.texture;
    this.material.uniforms.uAmount.value = this.amount;
    this.material.uniforms.uBands.value = this.bands;
    this.material.uniforms.uQuantum.value = quantum;
    this.material.uniforms.uBlocks.value = this.blocks;
    this.material.uniforms.uChannelShift.value = this.channelShift;
    this.material.uniforms.uChannelDrop.value = this.channelDrop;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  override setSize(_width: number, height: number): void {
    this.material.uniforms.uHeight.value = Math.max(1, height);
  }

  override dispose(): void {
    this.material.dispose();
    super.dispose();
  }
}
