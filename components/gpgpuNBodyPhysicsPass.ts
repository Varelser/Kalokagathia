import * as THREE from 'three';
import { buildNBodyAccelFragment } from './gpgpuShaderSimulationNBodyPhysics';

const NBODY_PHYSICS_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * GS-19 (product-path introduction): the acceleration
 * pass of the N-Body physics mode (design candidate B),
 * built as the Liquid pass's structural kin (dedicated
 * render target, built only while the mode stands, its
 * own fullscreen quad).
 *
 * The carrier is ONE target of doubled width: the left
 * and right halves hold two consecutive steps'
 * accelerations. Each step, runAccel evaluates the
 * all-pairs sum at the frame-start positions into the
 * half opposite the previous step's, and the velocity /
 * position passes read both halves through the single
 * uNBodyAccelTex sampler (uNBodyAccelCurSide names the
 * current step's half). One carrier = one extra sampler
 * in each consumer — the velocity fragment's unit budget
 * has exactly one unit of headroom at the WebGL floor,
 * and two separate targets would not fit.
 *
 * Step state: `seeded` is false from construction (and
 * after invalidate()) — the first step after seeding has
 * no previous acceleration, so the velocity pass's
 * completion term is gated off for that step
 * (uNBodyPhysicsFirstStep) and only the drift's half
 * term advances the state; from the second step the
 * full kick-drift-kick form stands. completeStep() is
 * called by the runner once the position render has
 * consumed the pair.
 *
 * Known characteristic (recorded, not hidden): a
 * mid-session re-application of initial data does not
 * reset `seeded` — the next step's completion pairs the
 * fresh current acceleration with the pre-application
 * one (a bounded one-step half-kick error that
 * self-corrects on the following step). Pool rebuilds
 * recreate this pass through the scene's signature, so
 * they always start unseeded.
 */
export class GpgpuNBodyPhysicsPass {
  private target: THREE.WebGLRenderTarget;
  private mat: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private geo: THREE.PlaneGeometry;
  private seeded = false;
  private prevSide = 0;
  private curSide = 0;

  constructor(texSize: number) {
    this.target = new THREE.WebGLRenderTarget(texSize * 2, texSize, {
      type: THREE.FloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uPosTex: { value: null as THREE.Texture | null },
        uTexSizeF: { value: texSize },
        uNBodySoftening: { value: 2.0 },
        uNBodyAccelWriteSide: { value: 0 },
      },
      vertexShader: NBODY_PHYSICS_VERT,
      fragmentShader: buildNBodyAccelFragment(),
      depthTest: false,
      depthWrite: false,
    });
    this.geo = new THREE.PlaneGeometry(2, 2);
    const mesh = new THREE.Mesh(this.geo, this.mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** The carrier texture (both generations). */
  get texture(): THREE.Texture {
    return this.target.texture;
  }

  /** Which half holds the current step's acceleration
   *  (valid after runAccel). */
  get currentSide(): number {
    return this.curSide;
  }

  /** True while the current step has no previous
   *  acceleration to complete with (the seeding step). */
  get isFirstStep(): boolean {
    return !this.seeded;
  }

  /** Evaluate the all-pairs acceleration at the given
   *  frame-start positions into the current half. */
  runAccel(gl: THREE.WebGLRenderer, posTex: THREE.Texture, softening: number): void {
    const writeSide = this.seeded ? 1 - this.prevSide : 0;
    const u = this.mat.uniforms;
    u.uPosTex.value = posTex;
    u.uNBodySoftening.value = softening;
    u.uNBodyAccelWriteSide.value = writeSide;
    const prev = gl.getRenderTarget();
    gl.setRenderTarget(this.target);
    gl.render(this.scene, this.cam);
    gl.setRenderTarget(prev);
    this.curSide = writeSide;
  }

  /** Close the step: the current half becomes the
   *  previous half for the next step. */
  completeStep(): void {
    this.prevSide = this.curSide;
    this.seeded = true;
  }

  /** Forget the previous acceleration (the next step is
   *  a seeding step again). */
  invalidate(): void {
    this.seeded = false;
  }

  dispose(): void {
    this.target.dispose();
    this.mat.dispose();
    this.geo.dispose();
  }
}
