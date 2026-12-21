import * as THREE from 'three';
import {
  registerGpuState,
  renderTargetBytes,
  unregisterGpuState,
} from '../lib/gpuStateAccounting';

/**
 * Stick state pass (unit U1-7, XP section 2-11 / tyFlow
 * section 5-24) — the WebGL half of the analytic SDF stick
 * twin (the law lives in lib/gpgpuStick.ts; the WGSL half is
 * the stick kernel in lib/webgpuCompute.ts).
 *
 * Why a dedicated pass: the stick state (anchor + remaining
 * hold) must survive across frames per particle, and neither
 * sim texture has a spare channel (velocity w is the
 * Kuramoto phase, position w is age). The pass owns a
 * ping-pong pair of float targets, one texel per particle:
 *
 *   .rgb = anchor position (the surface projection at
 *          capture)
 *   .a   = remaining hold seconds (a > 0 = held, a = 0 =
 *          free; the anchor is meaningless while a = 0)
 *
 * The runner (runSimulationPasses) drives it between the
 * velocity render and the position render — the same slot
 * the contact pass occupies — reading the frame-start
 * position (posIn) and the fresh velocity (velOut):
 *
 *   - a held particle whose frame-start position moved away
 *     from its anchor (respawn / teleport) loses the hold
 *     (the distance test; the position pin writes the anchor
 *     bit-exactly, so a standing hold sits at distance ~0);
 *   - otherwise the countdown runs: remaining -= delta, and
 *     reaching zero releases the hold (the state written is
 *     all-zero);
 *   - a free particle is captured when the analytic SDF says
 *     it is at the surface (sd <= captureDistance, the solid
 *     interior included) and not moving away (vn <= 0): the
 *     anchor is the surface projection pos - n * sd and the
 *     remaining hold starts at holdSeconds.
 *
 * Consumption: the velocity material's stick variant zeroes
 * a held particle's velocity at its tail (reading the state
 * the previous step left), and the position material's stick
 * variant pins a held particle's position to the anchor as
 * its last word (reading the state this step's pass wrote;
 * a particle that respawned on that step is exempt — its
 * rebirth stands, and the distance test above clears the
 * stale hold on the next step).
 *
 * Suppression: while a solver resolution stands that the
 * state step cannot mirror (Verlet / Grains projection /
 * Vellum / Rigid / the liquid solve — the contact pass's
 * family), the runner suppresses the pass instead: it does
 * not run, the accumulation restarts on the next run, and
 * readers bind the zero texture (no holds). Replica stacks
 * are never handed the pass (the contact precedent).
 *
 * The class mirrors GpgpuContactPass (targets, init
 * material, reset / suppress / texture discipline, GPU state
 * accounting) so the two passes behave identically as
 * infrastructure.
 */

const STICK_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const STICK_INIT_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  void main() {
    gl_FragColor = vec4(0.0);
  }
`;

const STICK_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;

  uniform sampler2D uPosTex;
  uniform sampler2D uVelTex;
  uniform sampler2D uPrevTex;
  uniform float uDelta;
  uniform float uHoldSeconds;
  uniform float uCaptureDistance;
  uniform float uReset;
  // Analytic SDF (the sim passes' block, verbatim shape set).
  uniform bool  uSdfEnabled;
  uniform int   uSdfShape;
  uniform float uSdfX;
  uniform float uSdfY;
  uniform float uSdfZ;
  uniform float uSdfSize;

  // Gyroid SDF (B3) — identical formulation to the position
  // shader's copy.
  float gyroidField(vec3 p, vec3 sc, float size) {
    vec3 q = (p - sc) * (3.14159265 / max(size, 1.0));
    return sin(q.x) * cos(q.y) + sin(q.y) * cos(q.z) + sin(q.z) * cos(q.x);
  }
  vec3 gyroidNormal(vec3 p, vec3 sc, float size) {
    vec3 q = (p - sc) * (3.14159265 / max(size, 1.0));
    vec3 g = vec3(
      cos(q.x) * cos(q.y) - sin(q.z) * sin(q.x),
      cos(q.y) * cos(q.z) - sin(q.x) * sin(q.y),
      cos(q.z) * cos(q.x) - sin(q.y) * sin(q.z)
    );
    return normalize(g + vec3(0.0001));
  }

  void main() {
    vec4 prev = texture2D(uPrevTex, vUv);
    if (uReset > 0.5) prev = vec4(0.0);
    vec3 pos = texture2D(uPosTex, vUv).xyz;
    vec3 vel = texture2D(uVelTex, vUv).xyz;
    float remaining = prev.a;
    vec3 anchor = prev.xyz;
    bool held = remaining > 0.0;
    // Hold break (lib/gpgpuStick.ts STICK_BREAK_EPSILON,
    // mirrored as a literal): the particle is no longer
    // where the pin left it — something else moved it.
    if (held && length(pos - anchor) > 0.001) held = false;
    if (held) {
      remaining -= uDelta;
      if (remaining <= 0.0) {
        gl_FragColor = vec4(0.0);
        return;
      }
      gl_FragColor = vec4(anchor, remaining);
      return;
    }
    if (uSdfEnabled) {
      vec3 sc = vec3(uSdfX, uSdfY, uSdfZ);
      float sd; vec3 sn;
      if (uSdfShape == 0) {
        sd = length(pos - sc) - uSdfSize;
        sn = normalize(pos - sc + vec3(0.0001));
      } else if (uSdfShape == 1) {
        vec3 q = abs(pos - sc) - vec3(uSdfSize);
        sd = length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
        vec3 dq = pos - sc; vec3 aq = abs(dq); vec3 dd = aq - vec3(uSdfSize);
        if (max(dd.x, max(dd.y, dd.z)) > 0.0) sn = normalize(max(dd, 0.0) * sign(dq));
        else if (dd.x > dd.y && dd.x > dd.z) sn = vec3(sign(dq.x), 0.0, 0.0);
        else if (dd.y > dd.z) sn = vec3(0.0, sign(dq.y), 0.0);
        else sn = vec3(0.0, 0.0, sign(dq.z));
      } else if (uSdfShape == 2) {
        vec3 lp = pos - sc; float r2 = uSdfSize * 0.35;
        float ringD = length(lp.xz) - uSdfSize;
        sd = length(vec2(ringD, lp.y)) - r2;
        float lxz = length(lp.xz) + 0.001;
        sn = normalize(vec3(lp.x / lxz * ringD, lp.y, lp.z / lxz * ringD));
      } else if (uSdfShape == 4) {
        sd = gyroidField(pos, sc, uSdfSize) * uSdfSize * 0.227;
        sn = gyroidNormal(pos, sc, uSdfSize);
      } else {
        float yc = clamp(pos.y - sc.y, -uSdfSize, uSdfSize);
        vec3 dp = vec3(pos.x - sc.x, pos.y - sc.y - yc, pos.z - sc.z);
        sd = length(dp) - uSdfSize * 0.4;
        sn = normalize(dp + vec3(0.0001));
      }
      if (sd <= uCaptureDistance) {
        float vn = dot(vel, sn);
        if (vn <= 0.0) {
          gl_FragColor = vec4(pos - sn * sd, uHoldSeconds);
          return;
        }
      }
    }
    gl_FragColor = vec4(0.0);
  }
`;

export interface GpgpuStickBindings {
  /** Frame-start position texture (posIn). */
  posTex: THREE.Texture;
  /** Fresh velocity texture (velOut). */
  velTex: THREE.Texture;
  /** Step delta (seconds), the same value the sim passes
   *  receive. */
  delta: number;
  /** Resolved hold duration (seconds). */
  holdSeconds: number;
  /** Resolved capture distance (world units). */
  captureDistance: number;
  /** The analytic SDF resolution, exactly as the sim passes
   *  receive it. Null = collider off (no captures). */
  sdf: {
    enabled: boolean;
    shape: number;
    x: number;
    y: number;
    z: number;
    size: number;
  } | null;
}

function makeTarget(texSize: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(texSize, texSize, {
    type: THREE.FloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

export class GpgpuStickPass {
  private rtA: THREE.WebGLRenderTarget;
  private rtB: THREE.WebGLRenderTarget;
  private mat: THREE.ShaderMaterial;
  private initMat: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private geo: THREE.PlaneGeometry;
  private mesh: THREE.Mesh;
  /** The target holding the latest step's state. */
  private current: THREE.WebGLRenderTarget;
  private initialised = false;
  /** While suppressed the readers bind the zero texture. */
  private suppressed = false;
  /** The next run restarts the state (first run, or the
   *  first run after a reset / suppression). */
  private stale = true;
  private zeroTex: THREE.DataTexture;

  constructor(texSize: number) {
    this.rtA = makeTarget(texSize);
    this.rtB = makeTarget(texSize);
    registerGpuState('stick:a', 'solver-state', renderTargetBytes(this.rtA));
    registerGpuState('stick:b', 'solver-state', renderTargetBytes(this.rtB));
    this.current = this.rtA;
    this.zeroTex = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
    this.zeroTex.minFilter = THREE.NearestFilter;
    this.zeroTex.magFilter = THREE.NearestFilter;
    this.zeroTex.needsUpdate = true;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uPosTex: { value: null as THREE.Texture | null },
        uVelTex: { value: null as THREE.Texture | null },
        uPrevTex: { value: null as THREE.Texture | null },
        uDelta: { value: 0 },
        uHoldSeconds: { value: 0 },
        uCaptureDistance: { value: 0 },
        uReset: { value: 1 },
        uSdfEnabled: { value: false },
        uSdfShape: { value: 0 },
        uSdfX: { value: 0 },
        uSdfY: { value: 0 },
        uSdfZ: { value: 0 },
        uSdfSize: { value: 0 },
      },
      vertexShader: STICK_VERT,
      fragmentShader: STICK_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.initMat = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: STICK_VERT,
      fragmentShader: STICK_INIT_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.geo = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  private renderTo(gl: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, mat: THREE.ShaderMaterial): void {
    this.mesh.material = mat;
    const prev = gl.getRenderTarget();
    gl.setRenderTarget(target);
    gl.render(this.scene, this.cam);
    gl.setRenderTarget(prev);
    this.mesh.material = this.mat;
  }

  /** Zero both targets; the next run restarts the state. */
  reset(gl: THREE.WebGLRenderer): void {
    this.renderTo(gl, this.rtA, this.initMat);
    this.renderTo(gl, this.rtB, this.initMat);
    this.current = this.rtA;
    this.initialised = true;
    this.suppressed = false;
    this.stale = true;
  }

  /**
   * The texture the sim passes bind: the latest step's
   * state, or the zero texture while suppressed (no holds
   * read — the fixed solver-configuration semantics).
   */
  get texture(): THREE.Texture {
    return this.suppressed ? this.zeroTex : this.current.texture;
  }

  /** The render target holding the latest step's state
   *  (gate / diag readback support, mirroring the contact
   *  pass). */
  get currentTarget(): THREE.WebGLRenderTarget {
    return this.current;
  }

  get isSuppressed(): boolean {
    return this.suppressed;
  }

  /** Mark the pass suppressed (a solver configuration the
   *  state step cannot mirror). No GPU work; the state
   *  restarts on the next run. */
  suppress(): void {
    this.suppressed = true;
    this.stale = true;
  }

  /**
   * Advance the stick state by one step: read the previous
   * state, write the other target, and return the texture
   * holding the new state.
   */
  run(gl: THREE.WebGLRenderer, bindings: GpgpuStickBindings): THREE.Texture {
    if (!this.initialised) this.reset(gl);
    const read = this.current;
    const write = read === this.rtA ? this.rtB : this.rtA;
    const u = this.mat.uniforms;
    u.uPosTex.value = bindings.posTex;
    u.uVelTex.value = bindings.velTex;
    u.uDelta.value = bindings.delta;
    u.uHoldSeconds.value = bindings.holdSeconds;
    u.uCaptureDistance.value = bindings.captureDistance;
    u.uReset.value = this.stale ? 1 : 0;
    if (bindings.sdf) {
      u.uSdfEnabled.value = bindings.sdf.enabled;
      u.uSdfShape.value = bindings.sdf.shape;
      u.uSdfX.value = bindings.sdf.x;
      u.uSdfY.value = bindings.sdf.y;
      u.uSdfZ.value = bindings.sdf.z;
      u.uSdfSize.value = bindings.sdf.size;
    } else {
      u.uSdfEnabled.value = false;
    }
    u.uPrevTex.value = read.texture;
    this.renderTo(gl, write, this.mat);
    this.current = write;
    this.suppressed = false;
    this.stale = false;
    return write.texture;
  }

  dispose(): void {
    this.rtA.dispose();
    this.rtB.dispose();
    unregisterGpuState('stick:a');
    unregisterGpuState('stick:b');
    this.mat.dispose();
    this.initMat.dispose();
    this.geo.dispose();
    this.zeroTex.dispose();
  }
}
