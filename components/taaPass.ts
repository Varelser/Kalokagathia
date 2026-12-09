// TAA temporal anti-aliasing pass (next-term plan 2, TAA
// track — AREA3 brief candidate A): the 'taa' post stage,
// immediately before 'output-grade'. One half over the shared
// history base (lib/temporalHistory.ts): temporal accumulation
// of the finished linear frame (reprojection + neighbourhood-
// clamped EMA + moments). The sub-pixel jitter that makes the
// accumulation an anti-aliasing stage is applied to the scene
// render's projection by components/TaaJitterCapture.tsx; this
// pass only mixes, so its input here is the jittered frame and
// the camera it is handed still carries the jittered
// projection at composite time (the jitter hook restores it at
// the start of the next frame), which keeps the current
// frame's inverse view-projection consistent with the image.
//
// The stage is the history base's second consumer (SVGF is
// the first) and holds its OWN TemporalHistory instance: the
// two stages sit at different stack positions over different
// inputs, so one ping-pong cannot serve both within a frame
// (T1 design memo §4). Simultaneous SVGF + TAA is allowed;
// each stage accumulates at its own position.
//
// Supply discipline (the motion-blur binding rule, shared
// with the SVGF stage): the velocity / depth / previous-
// camera sources are read from their shared stores HERE, at
// composite time — never assigned from React render. The
// captures mount while this stage is on (components/
// AppScene.tsx), so by composite time the current frame's
// depth and velocity are published. Degradation is explicit,
// never silent invention:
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
  TAA_ACCUM_FRAG,
  TAA_DEPTH_REJECT_ABS,
  TAA_DEPTH_REJECT_REL,
  TAA_MAX_SAMPLES,
} from '../lib/taa';
import { TemporalHistory } from '../lib/temporalHistory';
import { getMotionVelocitySource } from '../lib/motionBlur';
import { getSceneDepthSource } from '../lib/sceneDepth';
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

export class TaaPass extends Pass {
  /** The live scene camera, assigned by the host (the SVGF
   *  pass's viewCamera form): the current frame's inverse
   *  view-projection is derived from it at composite time. */
  viewCamera: THREE.Camera | null = null;

  private history = new TemporalHistory();

  private accumMaterial: THREE.ShaderMaterial;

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
    super('TaaPass');
    this.accumMaterial = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: TAA_ACCUM_FRAG,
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
        uMaxSamples: { value: TAA_MAX_SAMPLES },
        uDepthRejectRel: { value: TAA_DEPTH_REJECT_REL },
        uDepthRejectAbs: { value: TAA_DEPTH_REJECT_ABS },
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
    const texel = new THREE.Vector2(1 / Math.max(1, width), 1 / Math.max(1, height));
    (this.accumMaterial.uniforms.uTexel.value as THREE.Vector2).copy(texel);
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

    // Temporal accumulation (two sub-renders over one
    // decision path: colour, then moments).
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

    this.present(renderer, this.history.colorRead.texture, outputBuffer);
  }

  override setSize(width: number, height: number): void {
    this.fullWidth = Math.max(1, width);
    this.fullHeight = Math.max(1, height);
    this.syncSize(this.fullWidth, this.fullHeight);
  }

  override dispose(): void {
    this.history.dispose();
    this.accumMaterial.dispose();
    this.copyMaterial.dispose();
    super.dispose();
  }
}
