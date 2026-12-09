// SVGF temporal denoise pass (Wave C, foundation item 9
// body — WC-KI9P2 remainder): the 'svgf' post stage. Two
// halves over the shared history base (lib/temporalHistory.ts):
//   1. temporal accumulation into the history targets
//      (reprojection + variance-clamped EMA + moments), and
//   2. a 3-iteration à-trous filter (variance + depth
//      gradient guides; second stage, WC-KI9P2 SVGF2: plus
//      the splat-normal guide and the demodulated
//      luminance guide, each read from its shared store
//      here and degrading to the first-stage form when no
//      source stands) whose result is presented.
// The stage exists in the stack only while the opt-in key
// stands (lib/postFxStack.ts), so a disabled configuration
// never constructs a frame cost here.
//
// Supply discipline (the motion-blur binding rule): the
// velocity / depth / previous-camera sources are read from
// their shared stores HERE, at composite time — never
// assigned from React render. The captures mount while this
// stage is on (components/AppScene.tsx), so by composite
// time the current frame's depth and velocity are published.
// Degradation is explicit, never silent invention:
//   - no depth source -> no reprojection basis exists, so
//     the frame passes through untouched and the history is
//     dropped (the stage is a bit-identical passthrough);
//   - no previous camera (first frames, chain break,
//     deterministic job boundary) or a frame-chain gap ->
//     the accumulation primes the history from the current
//     frame alone and the frame itself passes through;
//   - no velocity source -> camera reprojection only.
// LIVE ONLY, by construction (see lib/temporalHistory.ts).

import { Pass } from 'postprocessing';
import * as THREE from 'three';
import {
  SVGF_ACCUM_FRAG,
  SVGF_ATROUS_FRAG,
  SVGF_ATROUS_ITERATIONS,
  SVGF_ATROUS_PHI_DEPTH_REL,
  SVGF_ATROUS_PHI_LUMA,
  SVGF_ATROUS_PHI_NORMAL,
  SVGF_CLAMP_GAMMA,
  SVGF_DEPTH_REJECT_ABS,
  SVGF_DEPTH_REJECT_REL,
  SVGF_MAX_SAMPLES,
} from '../lib/svgf';
import { TemporalHistory } from '../lib/temporalHistory';
import { getMotionVelocitySource } from '../lib/motionBlur';
import { getSceneDepthSource } from '../lib/sceneDepth';
import { getSplatNormalSource } from '../lib/splatNormals';
import { getSvgfAlbedoSource } from '../lib/svgfAlbedo';
import { getPrevCameraMatrix } from '../lib/prevCameraMatrix';
import { getSharedFrameIndex } from '../lib/frameIndex';

// Matches postprocessing's shared fullscreen vertex shader
// convention (see feedbackPass.ts).
const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

const COPY_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb, 1.0);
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

export class SvgfPass extends Pass {
  /** The live scene camera, assigned by the host (the
   *  ordered-dither pass's viewCamera form): the current
   *  frame's inverse view-projection is derived from it at
   *  composite time. */
  viewCamera: THREE.Camera | null = null;

  private history = new TemporalHistory();

  private workTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];

  private accumMaterial: THREE.ShaderMaterial;

  private atrousMaterial: THREE.ShaderMaterial;

  private copyMaterial: THREE.ShaderMaterial;

  private fullWidth = 1;

  private fullHeight = 1;

  /** Shared frame index of the frame that last wrote the
   *  history; the previous-camera snapshot must carry exactly
   *  this index for the chain to be continuous. */
  private lastFrameIndex = -1;

  private invViewProjection = new THREE.Matrix4();

  private prevViewProjection = new THREE.Matrix4();

  private prevView = new THREE.Matrix4();

  private scratchViewProjection = new THREE.Matrix4();

  constructor() {
    super('SvgfPass');
    this.workTargets = [makeWorkTarget(1, 1), makeWorkTarget(1, 1)];
    this.accumMaterial = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: SVGF_ACCUM_FRAG,
      uniforms: {
        tDiffuse: { value: null },
        tHistColor: { value: null },
        tHistMoments: { value: null },
        tDepth: { value: null },
        tVelocity: { value: null },
        uInvViewProjection: { value: this.invViewProjection },
        uPrevViewProjection: { value: this.prevViewProjection },
        uPrevView: { value: this.prevView },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uNear: { value: 0.1 },
        uFar: { value: 10000 },
        uDepthReady: { value: 0 },
        uVelocityReady: { value: 0 },
        uReset: { value: 1 },
        uOutputMode: { value: 0 },
        uMaxSamples: { value: SVGF_MAX_SAMPLES },
        uClampGamma: { value: SVGF_CLAMP_GAMMA },
        uDepthRejectRel: { value: SVGF_DEPTH_REJECT_REL },
        uDepthRejectAbs: { value: SVGF_DEPTH_REJECT_ABS },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.atrousMaterial = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: SVGF_ATROUS_FRAG,
      uniforms: {
        tColor: { value: null },
        tMoments: { value: null },
        tDepth: { value: null },
        tNormal: { value: null },
        tAlbedo: { value: null },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uStride: { value: 1 },
        uNear: { value: 0.1 },
        uFar: { value: 10000 },
        uDepthReady: { value: 0 },
        uNormalReady: { value: 0 },
        uAlbedoReady: { value: 0 },
        uPhiLuma: { value: SVGF_ATROUS_PHI_LUMA },
        uPhiDepthRel: { value: SVGF_ATROUS_PHI_DEPTH_REL },
        uPhiDepthAbs: { value: SVGF_DEPTH_REJECT_ABS },
        uPhiNormal: { value: SVGF_ATROUS_PHI_NORMAL },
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
    this.fullscreenMaterial = this.copyMaterial;
    this.needsSwap = true;
  }

  private syncSize(width: number, height: number): void {
    this.history.setSize(width, height);
    for (const target of this.workTargets) {
      if (target.width !== width || target.height !== height) {
        target.setSize(width, height);
      }
    }
    const texel = new THREE.Vector2(1 / Math.max(1, width), 1 / Math.max(1, height));
    (this.accumMaterial.uniforms.uTexel.value as THREE.Vector2).copy(texel);
    (this.atrousMaterial.uniforms.uTexel.value as THREE.Vector2).copy(texel);
  }

  private present(
    renderer: THREE.WebGLRenderer,
    texture: THREE.Texture,
    outputBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.copyMaterial.uniforms.tDiffuse.value = texture;
    this.fullscreenMaterial = this.copyMaterial;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  override render(
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget,
    outputBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.syncSize(inputBuffer.width, inputBuffer.height);
    const frameIndex = getSharedFrameIndex();
    const depthSource = getSceneDepthSource();

    if (!depthSource) {
      // No depth, no reprojection: pass through and drop the
      // history so a later frame never trusts a stale one.
      this.history.invalidate();
      this.lastFrameIndex = frameIndex;
      this.present(renderer, inputBuffer.texture, outputBuffer);
      return;
    }

    const velocitySource = getMotionVelocitySource();
    const prevCam = getPrevCameraMatrix();
    const sizeMismatch = prevCam !== null
      && (prevCam.width !== inputBuffer.width || prevCam.height !== inputBuffer.height);
    const chainGap = prevCam !== null
      && this.lastFrameIndex >= 0
      && prevCam.frameIndex !== this.lastFrameIndex;
    const reset = !this.history.valid || prevCam === null || sizeMismatch || chainGap || !this.viewCamera;

    // -- 1. temporal accumulation (two sub-renders over one
    //       decision path: colour, then moments) -----------
    const acc = this.accumMaterial.uniforms;
    acc.tDiffuse.value = inputBuffer.texture;
    acc.tHistColor.value = this.history.colorRead.texture;
    acc.tHistMoments.value = this.history.momentsRead.texture;
    acc.tDepth.value = depthSource.texture;
    acc.tVelocity.value = velocitySource ? velocitySource.texture : null;
    acc.uNear.value = depthSource.near;
    acc.uFar.value = depthSource.far;
    acc.uDepthReady.value = 1;
    acc.uVelocityReady.value = velocitySource ? 1 : 0;
    acc.uReset.value = reset ? 1 : 0;
    if (prevCam) {
      this.prevViewProjection.fromArray(prevCam.viewProjection);
      this.prevView.fromArray(prevCam.view);
    }
    if (this.viewCamera) {
      const cam = this.viewCamera as THREE.PerspectiveCamera;
      this.scratchViewProjection.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      this.invViewProjection.copy(this.scratchViewProjection).invert();
    }
    this.fullscreenMaterial = this.accumMaterial;
    acc.uOutputMode.value = 0;
    renderer.setRenderTarget(this.history.colorWrite);
    renderer.render(this.scene, this.camera);
    acc.uOutputMode.value = 1;
    renderer.setRenderTarget(this.history.momentsWrite);
    renderer.render(this.scene, this.camera);
    this.history.swap();
    this.lastFrameIndex = frameIndex;

    if (reset) {
      // Primed only: this frame's own image is the output.
      this.present(renderer, inputBuffer.texture, outputBuffer);
      return;
    }

    // -- 2. à-trous (variance + depth gradient guides;
    //       second stage: + splat-normal and demodulated
    //       luminance guides, each absent-source = the
    //       first-stage form) --------------------------------
    const atr = this.atrousMaterial.uniforms;
    atr.tMoments.value = this.history.momentsRead.texture;
    atr.tDepth.value = depthSource.texture;
    atr.uNear.value = depthSource.near;
    atr.uFar.value = depthSource.far;
    atr.uDepthReady.value = 1;
    const normalSource = getSplatNormalSource();
    atr.tNormal.value = normalSource ? normalSource.texture : null;
    atr.uNormalReady.value = normalSource ? 1 : 0;
    const albedoSource = getSvgfAlbedoSource();
    atr.tAlbedo.value = albedoSource ? albedoSource.texture : null;
    atr.uAlbedoReady.value = albedoSource ? 1 : 0;
    this.fullscreenMaterial = this.atrousMaterial;
    let source: THREE.Texture = this.history.colorRead.texture;
    for (let i = 0; i < SVGF_ATROUS_ITERATIONS; i += 1) {
      const target = this.workTargets[i % 2];
      atr.tColor.value = source;
      atr.uStride.value = 2 ** i;
      renderer.setRenderTarget(target);
      renderer.render(this.scene, this.camera);
      source = target.texture;
    }
    this.present(renderer, source, outputBuffer);
  }

  override setSize(width: number, height: number): void {
    this.fullWidth = Math.max(1, width);
    this.fullHeight = Math.max(1, height);
    this.syncSize(this.fullWidth, this.fullHeight);
  }

  override dispose(): void {
    this.history.dispose();
    for (const target of this.workTargets) target.dispose();
    this.accumMaterial.dispose();
    this.atrousMaterial.dispose();
    this.copyMaterial.dispose();
    super.dispose();
  }
}
