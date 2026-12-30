import * as THREE from 'three';
import {
  registerGpuState,
  renderTargetBytes,
  unregisterGpuState,
} from '../lib/gpuStateAccounting';
import type { GpgpuRuleEvalBindings } from './gpgpuRuleEvalPass';

/**
 * Velocity-effects pass — the GPU consumption stage of the
 * rule action vocabulary expansion (vel-scale / vel-cap /
 * vel-align / pose).
 *
 * A stateless sibling of the REP: its three fragments are
 * generated from the live rule list
 * (lib/gpgpuParticleRulesLive.ts buildRuleVelEffectsFragment,
 * parts 0, 1 and 2) and compose the twin's effects aggregate
 * per particle:
 *
 *   A: (velScale, velCap, alignAmount, poseSize)
 *      — velCap's no-cap sentinel is 1e30, poseSize's
 *        no-override sentinel is -1;
 *   B: (alignDir.xyz, poseAlign ? 1 : 0);
 *   C: (randAmount, randStreamHi, randStreamLo, 0)
 *      — the winning rand rule's stream split into 16-bit
 *        halves (a float channel holds only 24 bits
 *        exactly); the fourth channel stays reserved.
 *
 * Carrier form (enablement, ETC-SAMPLER R1 — the
 * merged-supply atlas discipline): the three parts share
 * ONE render target, texSize wide and 3 * texSize tall —
 * part A renders into the bottom texSize rows, part B into
 * the rows above it, part C into the top rows — so the
 * velocity pass consumes the aggregate through a single
 * sampler (uRuleVelFxTex) instead of three. Each part
 * renders through the target viewport restricted to its
 * third, so the fragments' vUv semantics are the plain
 * square's, exactly as in the REP's merged targets.
 *
 * Unlike the REP the pass carries no state of its own: the
 * aggregate is a pure function of the frame's inputs, so
 * there is no ping-pong and no initial state. Conditions
 * that read `state` read it from the REP's held output,
 * which the wiring passes in as uPrevTex — the pass runs on
 * the REP's evaluation frames, immediately after it (the
 * set-attr stage's placement), and between evaluations the
 * held carrier stands, exactly like the REP's output.
 *
 * The consumer is the velocity pass's tail block
 * (VEL_FRAG_TAIL_RULE_VEL_EFFECTS_BLOCK), which applies the
 * twin's order — scale → cap → align → rand — to the
 * velocity.
 * Pose's draw-side consumption reads the same carrier
 * (a separate follow-up; not wired here).
 *
 * The wiring owns the lifecycle as for the REP: the pass is
 * built only while all three generated fragments are non-null,
 * rebuilt when their signature changes, and disposed
 * otherwise. While it does not exist, the velocity material
 * is supplied a null texture and its enable stays off, so
 * the frame is the legacy one.
 */

const RULE_VEL_EFFECTS_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

function makeCarrierTarget(texSize: number): THREE.WebGLRenderTarget {
  const rt = new THREE.WebGLRenderTarget(texSize, texSize * 3, {
    type: THREE.FloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
  rt.viewport.set(0, 0, texSize, texSize);
  rt.scissor.set(0, 0, texSize, texSize);
  rt.scissorTest = true;
  return rt;
}

function makeMaterial(fragmentShader: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uAttrTex: { value: null as THREE.Texture | null },
      uExtTex: { value: null as THREE.Texture | null },
      uPosTex: { value: null as THREE.Texture | null },
      uVelTex: { value: null as THREE.Texture | null },
      uAgeDenom: { value: 1 },
      uRadiusDenom: { value: 1 },
      uDenTex: { value: null as THREE.Texture | null },
      // WP28 stage 3 aggregate supply (defect F, 2026-12-01):
      // the same held vec4 array the REP pass binds — the fx
      // fragment declares it while a condition reads an
      // aggregate variable.
      uAggData: {
        value: Array.from({ length: 16 }, () => new THREE.Vector4()),
      },
      ...(fragmentShader.includes('uRespawnTex') ? {
        uRespawnTex: { value: null as THREE.Texture | null },
        uRespawnEnabled: { value: 0 },
      } : {}),
      uHitTex: { value: null as THREE.Texture | null },
      uPredHoldTex: { value: null as THREE.Texture | null },
      uPredActivationTime: { value: 0 },
      uSdfEnabled: { value: false },
      uSdfShape: { value: 0 },
      uSdfX: { value: 0 },
      uSdfY: { value: 0 },
      uSdfZ: { value: 0 },
      uSdfSize: { value: 0 },
      uPrevTex: { value: null as THREE.Texture | null },
      // U7-7 P-3: declared by the separated form only.
      uPrevYScale: { value: 1 },
      uMemberPrevTex: { value: null as THREE.Texture | null },
      uPreyTexSizeF: { value: 1 },
      uPreySpecies: { value: 4 },
      uPreyRange: { value: 120 },
      uTime: { value: 0 },
    },
    vertexShader: RULE_VEL_EFFECTS_VERT,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
  });
}

export class GpgpuRuleVelEffectsPass {
  private rt: THREE.WebGLRenderTarget;
  private matA: THREE.ShaderMaterial;
  private matB: THREE.ShaderMaterial;
  private matC: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private geo: THREE.PlaneGeometry;
  private mesh: THREE.Mesh;
  private readonly texSize: number;

  constructor(texSize: number, fragmentA: string, fragmentB: string, fragmentC: string) {
    this.texSize = texSize;
    this.rt = makeCarrierTarget(texSize);
    // CAND43-PREMISE-ACCOUNTING (M1): the velocity-effects carrier state.
    registerGpuState('ruleVelFx', 'solver-state', renderTargetBytes(this.rt));
    this.matA = makeMaterial(fragmentA);
    this.matB = makeMaterial(fragmentB);
    this.matC = makeMaterial(fragmentC);
    this.geo = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(this.geo, this.matA);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  private renderPart(gl: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, part: 0 | 1 | 2): void {
    this.mesh.material = mat;
    const prev = gl.getRenderTarget();
    this.rt.viewport.set(0, part * this.texSize, this.texSize, this.texSize);
    this.rt.scissor.set(0, part * this.texSize, this.texSize, this.texSize);
    gl.setRenderTarget(this.rt);
    gl.render(this.scene, this.cam);
    gl.setRenderTarget(prev);
    this.rt.viewport.set(0, 0, this.texSize, this.texSize);
    this.rt.scissor.set(0, 0, this.texSize, this.texSize);
    this.mesh.material = this.matA;
  }

  private bind(
    mat: THREE.ShaderMaterial,
    bindings: GpgpuRuleEvalBindings,
    prevTex: THREE.Texture | null,
    memberTex: THREE.Texture | null,
  ): void {
    const u = mat.uniforms;
    u.uAttrTex.value = bindings.attrTex;
    u.uExtTex.value = bindings.extTex ?? null;
    u.uPosTex.value = bindings.posTex ?? null;
    u.uVelTex.value = bindings.velTex ?? null;
    if (typeof bindings.ageDenom === 'number') u.uAgeDenom.value = bindings.ageDenom;
    if (typeof bindings.radiusDenom === 'number') u.uRadiusDenom.value = bindings.radiusDenom;
    u.uDenTex.value = bindings.denTex ?? null;
    if (bindings.aggData && Array.isArray(u.uAggData.value)) {
      const target = u.uAggData.value as THREE.Vector4[];
      for (let i = 0; i < target.length; i += 1) {
        const src = bindings.aggData[i];
        if (src) target[i].copy(src);
        else target[i].set(0, 0, 0, 0);
      }
    }
    if (u.uRespawnTex) {
      u.uRespawnTex.value = bindings.respawnTex ?? null;
      u.uRespawnEnabled.value = bindings.respawnTex ? 1 : 0;
    }
    u.uHitTex.value = bindings.hitTex ?? null;
    u.uPredHoldTex.value = bindings.holdTex ?? null;
    if (bindings.sdf) {
      u.uSdfEnabled.value = bindings.sdf.enabled;
      u.uSdfShape.value = bindings.sdf.shape;
      u.uSdfX.value = bindings.sdf.x;
      u.uSdfY.value = bindings.sdf.y;
      u.uSdfZ.value = bindings.sdf.z;
      u.uSdfSize.value = bindings.sdf.size;
    }
    if (bindings.predation) {
      u.uPreySpecies.value = bindings.predation.species;
      u.uPreyRange.value = bindings.predation.range;
      if (typeof bindings.predation.activationTime === 'number') {
        u.uPredActivationTime.value = bindings.predation.activationTime;
      }
    }
    u.uPrevTex.value = prevTex;
    const prevImage = prevTex?.image as { width?: number; height?: number } | undefined;
    u.uPrevYScale.value = prevImage?.width && prevImage.height ? prevImage.width / prevImage.height : 1;
    u.uMemberPrevTex.value = memberTex;
    u.uTime.value = bindings.time;
  }

  /**
   * Evaluate once into the carrier and return its texture:
   * the bottom third holds A = (velScale, velCap,
   * alignAmount, poseSize), the middle third B =
   * (alignDir.xyz, poseAlign), the top third C =
   * (randAmount, randStreamHi, randStreamLo, 0). `prevTex`
   * is the REP's held output (the
   * `state` conditions read it); it may be null while no REP
   * stands (an fx-only rule list builds no REP fragment),
   * in which case state reads see the empty texture binding.
   * `memberTex` is the REP's membership texture, read by
   * group conditions while the separated storage stands
   * (U7-7 P-3).
   */
  run(
    gl: THREE.WebGLRenderer,
    bindings: GpgpuRuleEvalBindings,
    prevTex: THREE.Texture | null,
    memberTex: THREE.Texture | null = null,
  ): THREE.Texture {
    this.bind(this.matA, bindings, prevTex, memberTex);
    this.renderPart(gl, this.matA, 0);
    this.bind(this.matB, bindings, prevTex, memberTex);
    this.renderPart(gl, this.matB, 1);
    this.bind(this.matC, bindings, prevTex, memberTex);
    this.renderPart(gl, this.matC, 2);
    return this.rt.texture;
  }

  dispose(): void {
    this.rt.dispose();
    unregisterGpuState('ruleVelFx');
    this.matA.dispose();
    this.matB.dispose();
    this.matC.dispose();
    this.geo.dispose();
  }
}
