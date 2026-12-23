import * as THREE from 'three';
import { buildNBodyAccelFragment } from './gpgpuShaderSimulationNBodyPhysics';
import { SORT_BITONIC_FRAG } from './gpgpuShaderSimulationSort';
import {
  NBODY_TREE_AGGREGATE_FRAG,
  NBODY_TREE_BOUNDS_FRAG,
  NBODY_TREE_BUILD_FRAG,
  NBODY_TREE_KEY_FRAG,
  NBODY_TREE_VERT,
  buildNBodyTreeAccelFragment,
} from './gpgpuShaderSimulationNBodyTree';
import {
  NBODY_TREE_AGGREGATE_PASSES,
  NBODY_TREE_THETA,
} from '../lib/gpgpuNBodyTree';

const NBODY_PHYSICS_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** U6-1: the tree path's GPU resources, built lazily
 *  on the first tree step (see ensureTree). */
interface NBodyTreeResources {
  boundsMinRTs: THREE.WebGLRenderTarget[];
  boundsMaxRTs: THREE.WebGLRenderTarget[];
  sortRTs: THREE.WebGLRenderTarget[];
  nodeSets: THREE.WebGLRenderTarget[][];
  boundsMat: THREE.ShaderMaterial;
  keyMat: THREE.ShaderMaterial;
  bitonicMat: THREE.ShaderMaterial;
  buildMat: THREE.ShaderMaterial;
  aggMat: THREE.ShaderMaterial;
  treeAccelMat: THREE.ShaderMaterial;
}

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
 *
 * U6-1 (tree half): with the tree opt-in on, runAccel's
 * tree branch replaces the all-pairs evaluation with
 * the Barnes–Hut walk over a Morton / LBVH tree built
 * from the same frame-start positions, into the same
 * carrier half under the same write-side discipline —
 * the consumers cannot tell the two evaluations apart.
 * The tree resources are built lazily on the first
 * tree step and disposed with the pass. The all-pairs
 * fragment above stays the reference and the OFF form,
 * byte-identical.
 */
export class GpgpuNBodyPhysicsPass {
  private target: THREE.WebGLRenderTarget;
  private mat: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private geo: THREE.PlaneGeometry;
  private mesh: THREE.Mesh;
  private seeded = false;
  private prevSide = 0;
  private curSide = 0;
  private tree: NBodyTreeResources | null = null;

  constructor(private texSize: number) {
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
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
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

  /** Evaluate the acceleration at the given frame-start
   *  positions into the current half: the all-pairs sum
   *  by default, or the tree walk when `tree` is set
   *  (the runner passes the resolved tree gate). */
  runAccel(
    gl: THREE.WebGLRenderer,
    posTex: THREE.Texture,
    softening: number,
    tree = false,
    theta: number = NBODY_TREE_THETA,
  ): void {
    const writeSide = this.seeded ? 1 - this.prevSide : 0;
    if (tree) {
      this.runTreeAccel(gl, posTex, softening, theta, writeSide);
    } else {
      const u = this.mat.uniforms;
      u.uPosTex.value = posTex;
      u.uNBodySoftening.value = softening;
      u.uNBodyAccelWriteSide.value = writeSide;
      this.mesh.material = this.mat;
      const prev = gl.getRenderTarget();
      gl.setRenderTarget(this.target);
      gl.render(this.scene, this.cam);
      gl.setRenderTarget(prev);
    }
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

  private makeTarget(width: number, height: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(width, height, {
      type: THREE.FloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
  }

  private renderTo(
    gl: THREE.WebGLRenderer,
    target: THREE.WebGLRenderTarget,
    mat: THREE.ShaderMaterial,
  ): void {
    this.mesh.material = mat;
    const prev = gl.getRenderTarget();
    gl.setRenderTarget(target);
    gl.render(this.scene, this.cam);
    gl.setRenderTarget(prev);
  }

  /** Build the tree resources on first use: the bounds
   *  pyramid (halving targets down to 1x1), the sort
   *  pair, the two node sets, and the stage materials. */
  private ensureTree(): NBodyTreeResources {
    if (this.tree) return this.tree;
    const texSize = this.texSize;
    const boundsMinRTs: THREE.WebGLRenderTarget[] = [];
    const boundsMaxRTs: THREE.WebGLRenderTarget[] = [];
    for (let s = texSize >> 1; s >= 1; s >>= 1) {
      boundsMinRTs.push(this.makeTarget(s, s));
      boundsMaxRTs.push(this.makeTarget(s, s));
    }
    const nodeSet = (): THREE.WebGLRenderTarget[] => [
      this.makeTarget(texSize, texSize * 2),
      this.makeTarget(texSize, texSize * 2),
      this.makeTarget(texSize, texSize * 2),
      this.makeTarget(texSize, texSize * 2),
    ];
    const stageMat = (
      fragmentShader: string,
      uniforms: Record<string, THREE.IUniform>,
    ): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({
        uniforms,
        vertexShader: NBODY_TREE_VERT,
        fragmentShader,
        depthTest: false,
        depthWrite: false,
      });
    this.tree = {
      boundsMinRTs,
      boundsMaxRTs,
      sortRTs: [this.makeTarget(texSize, texSize), this.makeTarget(texSize, texSize)],
      nodeSets: [nodeSet(), nodeSet()],
      boundsMat: stageMat(NBODY_TREE_BOUNDS_FRAG, {
        uSrcTex: { value: null as THREE.Texture | null },
        uSrcSizeF: { value: texSize },
        uIsMax: { value: 0 },
      }),
      keyMat: stageMat(NBODY_TREE_KEY_FRAG, {
        uPosTex: { value: null as THREE.Texture | null },
        uTreeBoundsMin: { value: new THREE.Vector3() },
        uTreeInvSide: { value: 0 },
      }),
      bitonicMat: stageMat(SORT_BITONIC_FRAG, {
        uSortIn: { value: null as THREE.Texture | null },
        uStep: { value: 0 },
        uStage: { value: 0 },
        uTexSizeF: { value: texSize },
      }),
      buildMat: stageMat(NBODY_TREE_BUILD_FRAG, {
        uPosTex: { value: null as THREE.Texture | null },
        uSortedTex: { value: null as THREE.Texture | null },
        uTexSizeF: { value: texSize },
        uCount: { value: texSize * texSize },
        uNodePart: { value: 0 },
      }),
      aggMat: stageMat(NBODY_TREE_AGGREGATE_FRAG, {
        uNodeA: { value: null as THREE.Texture | null },
        uNodeB: { value: null as THREE.Texture | null },
        uNodeC: { value: null as THREE.Texture | null },
        uNodeD: { value: null as THREE.Texture | null },
        uNodePart: { value: 0 },
        uTexSizeF: { value: texSize },
        uNodeRowsF: { value: texSize * 2 },
        uCount: { value: texSize * texSize },
      }),
      treeAccelMat: stageMat(buildNBodyTreeAccelFragment(), {
        uPosTex: { value: null as THREE.Texture | null },
        uSortedTex: { value: null as THREE.Texture | null },
        uNodeA: { value: null as THREE.Texture | null },
        uNodeB: { value: null as THREE.Texture | null },
        uNodeC: { value: null as THREE.Texture | null },
        uTexSizeF: { value: texSize },
        uNodeRowsF: { value: texSize * 2 },
        uNBodySoftening: { value: 2.0 },
        uTreeTheta: { value: NBODY_TREE_THETA },
        uNBodyAccelWriteSide: { value: 0 },
        uCount: { value: texSize * texSize },
      }),
    };
    return this.tree;
  }

  /** The tree branch of runAccel: bounds reduction and
   *  its 1x1 readback, Morton keys, the bitonic sort
   *  (the stock fragment and stage/step drive), the
   *  node build, the aggregation rounds, and the walk
   *  into the carrier half. */
  private runTreeAccel(
    gl: THREE.WebGLRenderer,
    posTex: THREE.Texture,
    softening: number,
    theta: number,
    writeSide: number,
  ): void {
    const t = this.ensureTree();
    const texSize = this.texSize;
    const count = texSize * texSize;

    // Bounds: reduce the position texture to 1x1 min
    // and max (the two chains separately), then read
    // the two texels back (the same 1x1 readback shape
    // the sort-repair verdict uses).
    let srcTex: THREE.Texture = posTex;
    let srcSize = texSize;
    for (let level = 0; level < t.boundsMinRTs.length; level++) {
      const bu = t.boundsMat.uniforms;
      bu.uSrcTex.value = srcTex;
      bu.uSrcSizeF.value = srcSize;
      bu.uIsMax.value = 0;
      this.renderTo(gl, t.boundsMinRTs[level], t.boundsMat);
      srcTex = t.boundsMinRTs[level].texture;
      srcSize >>= 1;
    }
    srcTex = posTex;
    srcSize = texSize;
    for (let level = 0; level < t.boundsMaxRTs.length; level++) {
      const bu = t.boundsMat.uniforms;
      bu.uSrcTex.value = srcTex;
      bu.uSrcSizeF.value = srcSize;
      bu.uIsMax.value = 1;
      this.renderTo(gl, t.boundsMaxRTs[level], t.boundsMat);
      srcTex = t.boundsMaxRTs[level].texture;
      srcSize >>= 1;
    }
    const minBuf = new Float32Array(4);
    const maxBuf = new Float32Array(4);
    gl.readRenderTargetPixels(
      t.boundsMinRTs[t.boundsMinRTs.length - 1], 0, 0, 1, 1, minBuf,
    );
    gl.readRenderTargetPixels(
      t.boundsMaxRTs[t.boundsMaxRTs.length - 1], 0, 0, 1, 1, maxBuf,
    );
    const side = Math.max(
      maxBuf[0] - minBuf[0],
      maxBuf[1] - minBuf[1],
      maxBuf[2] - minBuf[2],
    );
    const invSide = side > 0 ? 1 / side : 0;

    // Morton keys into sort target A.
    const ku = t.keyMat.uniforms;
    ku.uPosTex.value = posTex;
    (ku.uTreeBoundsMin.value as THREE.Vector3).set(minBuf[0], minBuf[1], minBuf[2]);
    ku.uTreeInvSide.value = invSide;
    this.renderTo(gl, t.sortRTs[0], t.keyMat);

    // Bitonic sort (stock fragment, stock drive shape).
    const logN = Math.log2(count);
    let current = t.sortRTs[0];
    let pingA = true;
    t.bitonicMat.uniforms.uTexSizeF.value = texSize;
    for (let stage = 0; stage < logN; stage++) {
      for (let step = stage; step >= 0; step--) {
        const sIn = pingA ? t.sortRTs[0] : t.sortRTs[1];
        const sOut = pingA ? t.sortRTs[1] : t.sortRTs[0];
        t.bitonicMat.uniforms.uSortIn.value = sIn.texture;
        t.bitonicMat.uniforms.uStep.value = step;
        t.bitonicMat.uniforms.uStage.value = stage;
        this.renderTo(gl, sOut, t.bitonicMat);
        current = sOut;
        pingA = !pingA;
      }
    }
    const sortedTex = current.texture;

    // Node build into set 0, one render per part.
    for (let part = 0; part < 4; part++) {
      const bu = t.buildMat.uniforms;
      bu.uPosTex.value = posTex;
      bu.uSortedTex.value = sortedTex;
      bu.uNodePart.value = part;
      this.renderTo(gl, t.nodeSets[0][part], t.buildMat);
    }

    // Aggregation rounds (ping-pong between the sets).
    let curSet = 0;
    for (let round = 0; round < NBODY_TREE_AGGREGATE_PASSES; round++) {
      const src = t.nodeSets[curSet];
      const dst = t.nodeSets[1 - curSet];
      for (let part = 0; part < 4; part++) {
        const au = t.aggMat.uniforms;
        au.uNodeA.value = src[0].texture;
        au.uNodeB.value = src[1].texture;
        au.uNodeC.value = src[2].texture;
        au.uNodeD.value = src[3].texture;
        au.uNodePart.value = part;
        this.renderTo(gl, dst[part], t.aggMat);
      }
      curSet = 1 - curSet;
    }
    const nodes = t.nodeSets[curSet];

    // The walk into the carrier half.
    const tu = t.treeAccelMat.uniforms;
    tu.uPosTex.value = posTex;
    tu.uSortedTex.value = sortedTex;
    tu.uNodeA.value = nodes[0].texture;
    tu.uNodeB.value = nodes[1].texture;
    tu.uNodeC.value = nodes[2].texture;
    tu.uNBodySoftening.value = softening;
    tu.uTreeTheta.value = theta;
    tu.uNBodyAccelWriteSide.value = writeSide;
    this.renderTo(gl, this.target, t.treeAccelMat);
  }

  dispose(): void {
    if (this.tree) {
      const t = this.tree;
      for (const rt of [
        ...t.boundsMinRTs,
        ...t.boundsMaxRTs,
        ...t.sortRTs,
        ...t.nodeSets[0],
        ...t.nodeSets[1],
      ]) {
        rt.dispose();
      }
      t.boundsMat.dispose();
      t.keyMat.dispose();
      t.bitonicMat.dispose();
      t.buildMat.dispose();
      t.aggMat.dispose();
      t.treeAccelMat.dispose();
      this.tree = null;
    }
    this.target.dispose();
    this.mat.dispose();
    this.geo.dispose();
  }
}
