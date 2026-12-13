import * as THREE from 'three';
import type { GpgpuAttrPassExtraBindings } from './gpgpuAttrDynPass';

/**
 * Attribute feedback pass (Phase BV).
 *
 * Ping-pong variant of GpgpuAttrDynPass (Phase BO). Where the
 * BO pass owns ONE render target and always reads the bake,
 * this pass owns TWO and feeds its own previous output back as
 * uPrev, which is what the feedback fragment's `p` variable
 * samples (lib/expressionGlslFeedback.ts).
 *
 * State lifecycle (the reset definition Phase BV ships):
 *   - after construction, and whenever the caller reports a new
 *     bake texture object (rebake / reseed), the next run binds
 *     uPrev to the bake itself, so p == x on the first frame —
 *     no clear / copy pass is needed;
 *   - every later run binds uPrev to the texture written by the
 *     previous run and writes into the other target;
 *   - the returned texture is stable between runs (consumers
 *     hold it exactly like the BO pass's output).
 *
 * The state is therefore a pure function of (bake, expression
 * set, evaluation count since reset, sim clock series) — under
 * the deterministic renderer (fixed dt, remounted scene, clock
 * restarted at mount) two exports from the same config agree
 * bit-for-bit, the same envelope BO proved for the stateless
 * pass, extended by the evaluation-count term (brief J3: with
 * an interval the state advances per evaluation, not per
 * frame).
 *
 * The wiring (sceneGpgpuSystem) owns the lifecycle: it builds
 * this pass only while feedback is enabled with at least one
 * compilable p-referencing expression, rebuilds it when the
 * signature (enabled / exprs / names / interval / texSize)
 * changes, and disposes it otherwise. While it exists it takes
 * over the stage-2 re-evaluation from the BO pass (the two
 * never run in the same frame).
 *
 * Ported verbatim from the Phase BU spike
 * (phasebu-work/project-copy/components/gpgpuAttrFeedbackPass.ts);
 * the only changes are this header and the module's place in
 * the production tree.
 */
import {
  claimGpuStateInstanceSuffix,
  registerGpuState,
  renderTargetBytes,
  unregisterGpuState,
} from '../lib/gpuStateAccounting';

const ATTR_FEEDBACK_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export class GpgpuAttrFeedbackPass {
  private rts: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readIdx = 0;
  private mat: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private geo: THREE.PlaneGeometry;
  private lastBake: THREE.Texture | null = null;
  private hasState = false;
  // CAND43-SPEC-CORE: the shadow pair + its meta state (the
  // pair-and-meta doubling of design §2.6). Created lazily by
  // the first speculative run; promotion exchanges the whole
  // (pair, readIdx, hasState, lastBake) tuple with the
  // confirmed one (role swap, C_save ~ 0). The confirmed path
  // never reads the shadow pair while it is the shadow.
  private specRts: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private specReadIdx = 0;
  private specLastBake: THREE.Texture | null = null;
  private specHasState = false;
  // FIX-SPEC-SHADOW-MOUNT-ACCOUNTING: the per-instance
  // suffix appended to every accounting id this pass
  // registers (confirmed pair and shadow pair alike), so a
  // second mounted instance never replaces or unregisters
  // this instance's entries.
  private accountSuffix: string;

  constructor(texSize: number, fragmentShader: string) {
    const makeRt = () => new THREE.WebGLRenderTarget(texSize, texSize, {
      type: THREE.FloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.rts = [makeRt(), makeRt()];
    this.accountSuffix = claimGpuStateInstanceSuffix();
    // CAND43-PREMISE-ACCOUNTING (M1): the feedback pair is
    // evolving attribute state (it feeds its own output back).
    registerGpuState('attr:feedbackA' + this.accountSuffix, 'attribute', renderTargetBytes(this.rts[0]));
    registerGpuState('attr:feedbackB' + this.accountSuffix, 'attribute', renderTargetBytes(this.rts[1]));
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uSrc: { value: null as THREE.Texture | null },
        uPrev: { value: null as THREE.Texture | null },
        // Phase 18 stage 1: ext / sim bindings, sampled only
        // when the fragment declares them (see gpgpuAttrDynPass).
        uSrc2: { value: null as THREE.Texture | null },
        uPosTex: { value: null as THREE.Texture | null },
        uVelTex: { value: null as THREE.Texture | null },
        uAgeDenom: { value: 1 },
        uRadiusDenom: { value: 1 },
        uDenTex: { value: null as THREE.Texture | null },
        uTime: { value: 0 },
      },
      vertexShader: ATTR_FEEDBACK_VERT,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
    });
    this.geo = new THREE.PlaneGeometry(2, 2);
    const mesh = new THREE.Mesh(this.geo, this.mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /**
   * Advance the feedback state by one evaluation and return
   * the texture consumers should read. `bake` is the stage-1
   * bake texture; a different bake object than the previous
   * call resets the state (p restarts from the bake).
   */
  run(
    gl: THREE.WebGLRenderer,
    bake: THREE.Texture,
    time: number,
    extra?: GpgpuAttrPassExtraBindings,
  ): THREE.Texture {
    if (bake !== this.lastBake) {
      this.lastBake = bake;
      this.hasState = false;
    }
    const writeIdx = this.readIdx === 0 ? 1 : 0;
    const prevTex = this.hasState ? this.rts[this.readIdx].texture : bake;
    this.renderInto(gl, this.rts[writeIdx], bake, prevTex, time, extra);
    this.readIdx = writeIdx;
    this.hasState = true;
    return this.rts[this.readIdx].texture;
  }

  private renderInto(
    gl: THREE.WebGLRenderer,
    target: THREE.WebGLRenderTarget,
    bake: THREE.Texture,
    prevTex: THREE.Texture,
    time: number,
    extra?: GpgpuAttrPassExtraBindings,
  ): void {
    this.mat.uniforms.uSrc.value = bake;
    this.mat.uniforms.uPrev.value = prevTex;
    if (extra) {
      this.mat.uniforms.uSrc2.value = extra.src2Tex ?? null;
      this.mat.uniforms.uPosTex.value = extra.posTex ?? null;
      this.mat.uniforms.uVelTex.value = extra.velTex ?? null;
      if (typeof extra.ageDenom === 'number') this.mat.uniforms.uAgeDenom.value = extra.ageDenom;
      if (typeof extra.radiusDenom === 'number') this.mat.uniforms.uRadiusDenom.value = extra.radiusDenom;
      this.mat.uniforms.uDenTex.value = extra.denTex ?? null;
    }
    this.mat.uniforms.uTime.value = time;
    const prev = gl.getRenderTarget();
    gl.setRenderTarget(target);
    gl.render(this.scene, this.cam);
    gl.setRenderTarget(prev);
  }

  // CAND43-SPEC-CORE: evaluate one speculative step into the
  // shadow pair. The feedback chain continues from the
  // CONFIRMED state (uPrev is the confirmed pair's current
  // texture, or the bake before the first confirmed run) —
  // the shadow pair's own previous contents are never read,
  // so a miss costs nothing to undo (no restore, C_save ~ 0).
  runSpeculative(
    gl: THREE.WebGLRenderer,
    bake: THREE.Texture,
    time: number,
    extra?: GpgpuAttrPassExtraBindings,
  ): THREE.Texture {
    if (!this.specRts) {
      const makeRt = () => new THREE.WebGLRenderTarget(this.rts[0].width, this.rts[0].height, {
        type: THREE.FloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
        stencilBuffer: false,
      });
      this.specRts = [makeRt(), makeRt()];
      registerGpuState('attr:feedbackSpecA' + this.accountSuffix, 'attribute', renderTargetBytes(this.specRts[0]));
      registerGpuState('attr:feedbackSpecB' + this.accountSuffix, 'attribute', renderTargetBytes(this.specRts[1]));
    }
    if (bake !== this.specLastBake) {
      this.specLastBake = bake;
      this.specHasState = false;
    }
    const writeIdx = this.specReadIdx === 0 ? 1 : 0;
    const prevTex = this.hasState && bake === this.lastBake ? this.rts[this.readIdx].texture : bake;
    this.renderInto(gl, this.specRts[writeIdx], bake, prevTex, time, extra);
    this.specReadIdx = writeIdx;
    this.specHasState = true;
    return this.specRts[this.specReadIdx].texture;
  }

  /** Whether a speculative result is currently held. */
  get hasSpeculative(): boolean {
    return this.specRts !== null && this.specHasState;
  }

  /** Bytes the first speculative run will register for the
   *  shadow pair, or 0 once the pair exists. The scene's
   *  issuance gate adds this to the held shadow bytes so the
   *  VRAM cap judges the post-allocation total
   *  (FIX-SPEC-SHADOW-BUDGET). */
  prospectiveShadowBytes(): number {
    return this.specRts ? 0 : 2 * renderTargetBytes(this.rts[0]);
  }

  // CAND43-SPEC-CORE: promote the shadow pair to the
  // confirmed role: the (pair, readIdx, hasState, lastBake)
  // tuples exchange wholesale. Both pairs share format and
  // size, so the accounting entries stay correct under
  // their ids without re-registration. Returns the new
  // confirmed state texture.
  promoteSpeculative(): THREE.Texture {
    if (!this.specRts) return this.rts[this.readIdx].texture;
    const confirmedRts = this.rts;
    const confirmedReadIdx = this.readIdx;
    const confirmedHasState = this.hasState;
    const confirmedLastBake = this.lastBake;
    this.rts = this.specRts;
    this.readIdx = this.specReadIdx;
    this.hasState = this.specHasState;
    this.lastBake = this.specLastBake;
    this.specRts = confirmedRts;
    this.specReadIdx = confirmedReadIdx;
    this.specHasState = confirmedHasState;
    this.specLastBake = confirmedLastBake;
    return this.rts[this.readIdx].texture;
  }

  /** Drop the held speculative result (its contents are
   *  simply never read; the next speculative run overwrites
   *  the shadow side it writes). */
  discardSpeculative(): void {
    this.specHasState = false;
  }

  /**
   * Layer 1 WP3 S0b (gate measurement support): the render
   * target holding the latest feedback state — the same side
   * `run` last returned the texture of — or null before the
   * first evaluation. Read-only exposure for the ?diag=1 hook,
   * under the same contract as GpgpuAttrDynPass.outputTarget.
   */
  get outputTarget(): THREE.WebGLRenderTarget | null {
    return this.hasState ? this.rts[this.readIdx] : null;
  }

  dispose(): void {
    this.rts[0].dispose();
    this.rts[1].dispose();
    unregisterGpuState('attr:feedbackA' + this.accountSuffix);
    unregisterGpuState('attr:feedbackB' + this.accountSuffix);
    if (this.specRts) {
      this.specRts[0].dispose();
      this.specRts[1].dispose();
      unregisterGpuState('attr:feedbackSpecA' + this.accountSuffix);
      unregisterGpuState('attr:feedbackSpecB' + this.accountSuffix);
    }
    this.mat.dispose();
    this.geo.dispose();
  }
}
