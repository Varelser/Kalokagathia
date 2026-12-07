// Glitch pass (Phase AM): horizontal bands of the frame
// displaced sideways by a deterministic hash of (band, time
// quantum), plus a fine per-row jitter — the block-displacement
// / scanline-slice grammar. The time quantum comes from the
// pass's own frame counter, so a deterministic render
// reproduces the pattern frame for frame. Amount 0 makes
// every shift exactly 0 (the sampled UV is the identity),
// and the stage only exists while postGlitchEnabled is on.
// The hash grammar is the GLSL twin of lib/glitchField.ts.
//
// Data-mosh core (frame-to-frame transfer): while the mosh
// strength is above 0 the pass holds its own previous
// output in a ping-pong pair of targets (the feedback
// pass's shape) and, in blocks whose gate hash clears 0.6,
// mixes that previous frame back into the current one —
// sampled at a UV dragged along the block's own
// displacement field and damped by the decay, so old
// content smears along the motion and fades. At strength 0
// the pass takes the legacy direct path below and never
// touches the held frame, so the default output is
// bit-identical to the pre-transfer glitch.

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
uniform sampler2D tPrev;
uniform float uAmount;
uniform float uBands;
uniform float uQuantum;
uniform float uHeight;
uniform float uBlocks;
uniform float uChannelShift;
uniform float uChannelDrop;
uniform float uMosh;
uniform float uMoshDrag;
uniform float uMoshDecay;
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
  // Frame-to-frame transfer (data-mosh core): gated blocks
  // mix the held previous frame back in, sampled at a UV
  // dragged along the block's own displacement field (the
  // block grammar's hx / hy, without its gate) and damped
  // by uMoshDecay. The host folds "no valid held frame"
  // into uMosh 0, so this term is exactly inert then and
  // at strength 0.
  if (uMosh > 0.0) {
    float moshGate = hash1(blockX * 23.31 + band * 51.77 + uQuantum * 29.13 + 8.53);
    if (moshGate > 0.6) {
      float mhx = hash1(blockX * 41.13 + band * 13.73 + uQuantum * 91.17);
      float mhy = hash1(blockX * 7.93 + band * 53.31 + uQuantum * 47.53 + 3.19);
      vec2 prevUv = uv - vec2(mhx * 2.0 - 1.0, mhy * 2.0 - 1.0) * uMoshDrag * 0.15;
      prevUv = vec2(fract(prevUv.x), fract(prevUv.y));
      vec3 prevCol = texture2D(tPrev, prevUv).rgb * uMoshDecay;
      col = mix(col, prevCol, uMosh);
    }
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

const COPY_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb, 1.0);
}
`;

function makeTarget(width: number, height: number) {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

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

  /** Extension (data-mosh core): frame-to-frame transfer
   *  strength, drag and decay. Strength 0 = no transfer:
   *  the pass keeps the legacy direct path and the held
   *  frame is never read or written. */
  mosh = 0;

  moshDrag = 0.5;

  moshDecay = 0.9;

  private frameCount = 0;

  private material: THREE.ShaderMaterial;

  private copyMaterial: THREE.ShaderMaterial;

  private readTarget: THREE.WebGLRenderTarget;

  private writeTarget: THREE.WebGLRenderTarget;

  /** Whether the read target holds a real previous output
   *  yet. False on the first transferred frame and after a
   *  resize (setSize reallocates the targets); the transfer
   *  term is folded off while false. */
  private prevValid = false;

  constructor() {
    super('GlitchPass');
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        tDiffuse: { value: null },
        tPrev: { value: null },
        uAmount: { value: this.amount },
        uBands: { value: this.bands },
        uQuantum: { value: 0 },
        uHeight: { value: 1 },
        uBlocks: { value: this.blocks },
        uChannelShift: { value: this.channelShift },
        uChannelDrop: { value: this.channelDrop },
        uMosh: { value: 0 },
        uMoshDrag: { value: this.moshDrag },
        uMoshDecay: { value: this.moshDecay },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.copyMaterial = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: COPY_FRAG,
      uniforms: { tDiffuse: { value: null } },
      depthTest: false,
      depthWrite: false,
    });
    this.readTarget = makeTarget(1, 1);
    this.writeTarget = makeTarget(1, 1);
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
    const uniforms = this.material.uniforms;
    uniforms.tDiffuse.value = inputBuffer.texture;
    uniforms.uAmount.value = this.amount;
    uniforms.uBands.value = this.bands;
    uniforms.uQuantum.value = quantum;
    uniforms.uBlocks.value = this.blocks;
    uniforms.uChannelShift.value = this.channelShift;
    uniforms.uChannelDrop.value = this.channelDrop;
    if (this.mosh <= 0) {
      // Legacy direct path: no held frame is read or
      // written, and the output is the pre-transfer glitch
      // bit for bit. A later strength raise starts from an
      // invalid held frame, never from a stale one.
      this.prevValid = false;
      uniforms.uMosh.value = 0;
      this.fullscreenMaterial = this.material;
      renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
      renderer.render(this.scene, this.camera);
      return;
    }
    // Transfer path: composite into the write target with
    // the held previous output as tPrev (the term itself is
    // folded off until a previous output exists), present
    // the composite, then hold it for the next frame.
    uniforms.tPrev.value = this.readTarget.texture;
    uniforms.uMosh.value = this.prevValid ? this.mosh : 0;
    uniforms.uMoshDrag.value = this.moshDrag;
    uniforms.uMoshDecay.value = this.moshDecay;
    this.fullscreenMaterial = this.material;
    renderer.setRenderTarget(this.writeTarget);
    renderer.render(this.scene, this.camera);
    this.copyMaterial.uniforms.tDiffuse.value = this.writeTarget.texture;
    this.fullscreenMaterial = this.copyMaterial;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
    const swap = this.readTarget;
    this.readTarget = this.writeTarget;
    this.writeTarget = swap;
    this.prevValid = true;
  }

  override setSize(width: number, height: number): void {
    this.material.uniforms.uHeight.value = Math.max(1, height);
    this.readTarget.setSize(width, height);
    this.writeTarget.setSize(width, height);
    // The targets were reallocated; whatever they held is
    // gone, so the next transferred frame starts unheld.
    this.prevValid = false;
  }

  override dispose(): void {
    this.readTarget.dispose();
    this.writeTarget.dispose();
    this.copyMaterial.dispose();
    this.material.dispose();
    super.dispose();
  }
}
