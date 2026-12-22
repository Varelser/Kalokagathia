import * as THREE from 'three';
import { RIGID_BODY_MAX } from '../lib/rigidBodies';

// U3-1 (rigid ⇄ free two-way coupling), design §4-1..§4-3 / #2:
// the GPU side of the free particles' contact reaction.
//
//   new part 1  the capture target: a two-output (MRT) target the
//               velocity pass renders into while the reaction
//               stands. Output 0 is the velocity exactly as the
//               pass writes it (copied verbatim into velOut by
//               the runner — velOut itself stays single-output);
//               output 1 is (v0.xyz, reach mark) written by the
//               capture form of the reflection segment.
//   new part 2  the per-sphere aggregate: stage 0 `gather` renders
//               B columns × T rows; fragment (b, row) walks the
//               row's T texels in x-ascending order and sums the
//               twin exchange δv = −n·vn·(1+e) (v0 fixed, the
//               velocity pass's own predicate) for body b; the
//               `reduce` stages then fold rows with a fixed 4:1
//               tree (a short last group passes through) down to
//               B × 1. The fold order is the one the TS twin
//               aggregateRigidReaction(reduceFactor 4) replays.
//   new part 3  the small synchronous readback of the B × 1 row
//               (B ≤ RIGID_BODY_MAX texels, ≤ 4 KB).
//
// The reflection law itself is not touched here (the capture
// form keeps it character-for-character) and nothing in this
// module runs unless the scene resolves the reaction active
// (lib/rigidParticleReaction: resolveRigidFreeReaction).

export const RIGID_REACTION_REDUCE_FACTOR = 4;

const REACTION_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Stage 0. The body-table read is the velocity pass's own
// expression (texture2D at the texel centre of row 0), the
// predicate and the increment are the velocity pass's reflection
// segment with v0 (the captured loop-entry velocity) in place of
// the running vel — the twin's per-exchange semantics.
const GATHER_FRAG = /* glsl */ `
uniform sampler2D uPosTex;
uniform sampler2D uCaptureTex;
uniform sampler2D uRigidBodyTex;
uniform int uTexSize;
uniform float uRigidFreeBounce;
void main() {
  int b = int(gl_FragCoord.x);
  int row = int(gl_FragCoord.y);
  vec4 bp = texture2D(uRigidBodyTex, vec2((float(b) + 0.5) / 256.0, 0.125));
  vec3 acc = vec3(0.0);
  float cnt = 0.0;
  for (int x = 0; x < 8192; x++) {
    if (x >= uTexSize) break;
    vec4 cap = texelFetch(uCaptureTex, ivec2(x, row), 0);
    if (!(cap.w > 0.5)) continue;
    vec3 pos = texelFetch(uPosTex, ivec2(x, row), 0).xyz;
    vec3 d = pos - bp.xyz;
    float dist = length(d);
    if (dist < bp.w && dist > 0.000001) {
      vec3 n = d / dist;
      float vn = dot(cap.xyz, n);
      if (vn < 0.0) {
        acc += -(n * vn * (1.0 + uRigidFreeBounce));
        cnt += 1.0;
      }
    }
  }
  gl_FragColor = vec4(acc, cnt);
}
`;

// Reduce stage: rows y·4 .. y·4+3 of the source summed left to
// right; rows past the source height are skipped (the short last
// group passes through).
const REDUCE_FRAG = /* glsl */ `
uniform sampler2D uSrc;
uniform int uSrcHeight;
void main() {
  int b = int(gl_FragCoord.x);
  int y0 = int(gl_FragCoord.y) * ${RIGID_REACTION_REDUCE_FACTOR};
  vec4 acc = texelFetch(uSrc, ivec2(b, y0), 0);
  for (int k = 1; k < ${RIGID_REACTION_REDUCE_FACTOR}; k++) {
    int yy = y0 + k;
    if (yy < uSrcHeight) acc += texelFetch(uSrc, ivec2(b, yy), 0);
  }
  gl_FragColor = acc;
}
`;

function makeFloatRT(w: number, h: number, count = 1): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(w, h, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.FloatType,
    depthBuffer: false,
    stencilBuffer: false,
    count,
  });
}

/** Heights of the reduce chain for a texSize: T, ceil(T/4), … , 1. */
export function rigidReactionChainHeights(texSize: number): number[] {
  const out = [Math.max(1, Math.floor(texSize))];
  while (out[out.length - 1] > 1) out.push(Math.ceil(out[out.length - 1] / RIGID_REACTION_REDUCE_FACTOR));
  return out;
}

/** U-2 instrumentation (diag only). While `enabled`, the runner
 *  and this pass fence each stage and record the wall time of the
 *  stage; the fences themselves perturb the frame, so profiled
 *  frames are never used for the whole-frame comparison. Off (the
 *  default) costs one boolean check.
 *  The fence is a 1 × 1 synchronous readback of the render target
 *  bound at the mark (the target the stage just rendered into):
 *  measured on Chrome / SwiftShader, gl.finish() returned without
 *  waiting for the queued draws (every stage read ~0 ms and the
 *  whole frame's cost landed on the next real readback), so
 *  finish() is not used as a fence. */
export interface RigidReactionStageTiming {
  /** Velocity pass rendered into the capture target (MRT). */
  captureMs: number;
  /** Output 0 → velOut copy. */
  copyMs: number;
  /** Stage 0 gather (the candidate scan, B × T fragments × T texels). */
  gatherMs: number;
  /** Reduce stages (all of them). */
  reduceMs: number;
  /** The B × 1 readback after a fence (transfer only). */
  readbackMs: number;
  /** Cost of one empty fence (two fences back to back). */
  fenceMs: number;
}

export const rigidReactionProfiler: {
  enabled: boolean;
  last: Partial<RigidReactionStageTiming> & { velocityPlainMs?: number };
} = { enabled: false, last: {} };

const fenceF32 = new Float32Array(4);
const fenceU16 = new Uint16Array(4);
const fenceU8 = new Uint8Array(4);

/** Fence + clock (profiled frames only): a 1 × 1 synchronous
 *  readback of the currently bound target (the default framebuffer
 *  when none is bound), then the wall clock. */
export function rigidReactionProfileMark(gl: THREE.WebGLRenderer): number {
  const target = gl.getRenderTarget();
  if (target) {
    const type = target.texture.type;
    const buf = type === THREE.FloatType ? fenceF32 : type === THREE.HalfFloatType ? fenceU16 : fenceU8;
    gl.readRenderTargetPixels(target, 0, 0, 1, 1, buf);
  } else {
    const ctx = gl.getContext() as WebGL2RenderingContext;
    ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, fenceU8);
  }
  return performance.now();
}

export class GpgpuRigidReactionPass {
  readonly texSize: number;
  /** New part 1: the velocity pass's two-output target. */
  readonly captureTarget: THREE.WebGLRenderTarget;
  private gatherMat: THREE.ShaderMaterial;
  private reduceMat: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private geo: THREE.PlaneGeometry;
  private mesh: THREE.Mesh;
  private chain: THREE.WebGLRenderTarget[] = [];
  private chainBodyCount = 0;
  private readonly heights: number[];
  /** Body count of the aggregate rendered this frame (0 = none
   *  pending: readback() returns null). */
  private pendingBodyCount = 0;
  private readonly buf = new Float32Array(RIGID_BODY_MAX * 4);
  /** CPU wall time of the last readback call (includes the wait
   *  for every GPU command queued before it — the sync wait). */
  lastReadbackCallMs = 0;
  /** Number of aggregates rendered / readbacks taken (diag). */
  aggregates = 0;
  readbacks = 0;

  constructor(texSize: number) {
    this.texSize = texSize;
    this.heights = rigidReactionChainHeights(texSize);
    this.captureTarget = makeFloatRT(texSize, texSize, 2);
    this.gatherMat = new THREE.ShaderMaterial({
      uniforms: {
        uPosTex: { value: null as THREE.Texture | null },
        uCaptureTex: { value: null as THREE.Texture | null },
        uRigidBodyTex: { value: null as THREE.Texture | null },
        uTexSize: { value: texSize },
        uRigidFreeBounce: { value: 0 },
      },
      vertexShader: REACTION_VERT,
      fragmentShader: GATHER_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.reduceMat = new THREE.ShaderMaterial({
      uniforms: {
        uSrc: { value: null as THREE.Texture | null },
        uSrcHeight: { value: 1 },
      },
      vertexShader: REACTION_VERT,
      fragmentShader: REDUCE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.geo = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(this.geo, this.gatherMat);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  /** Output 0 of the capture target (the velocity as written). */
  get velocityTexture(): THREE.Texture {
    return this.captureTarget.textures[0];
  }

  /** Output 1 of the capture target ((v0.xyz, reach mark)). */
  get captureTexture(): THREE.Texture {
    return this.captureTarget.textures[1];
  }

  private ensureChain(bodyCount: number): void {
    if (this.chainBodyCount === bodyCount && this.chain.length > 0) return;
    for (const rt of this.chain) rt.dispose();
    this.chain = this.heights.map((h) => makeFloatRT(bodyCount, h));
    this.chainBodyCount = bodyCount;
  }

  /**
   * New part 2: render the gather and the reduce chain for this
   * frame's capture. posTex / bodyTex / bounce must be exactly the
   * inputs the velocity pass used this frame (frame-start positions,
   * the body table written after this frame's rigid step, the rigid
   * restitution). bodyCount 0 renders nothing and leaves no pending
   * readback.
   */
  aggregate(
    gl: THREE.WebGLRenderer,
    posTex: THREE.Texture,
    bodyTex: THREE.Texture,
    bodyCount: number,
    bounce: number,
  ): void {
    const B = Math.max(0, Math.min(RIGID_BODY_MAX, Math.floor(bodyCount)));
    this.pendingBodyCount = 0;
    if (B === 0) return;
    this.ensureChain(B);
    const prof = rigidReactionProfiler.enabled;
    const prevTarget = gl.getRenderTarget();
    const prevAutoClear = gl.autoClear;
    // Every texel of every chain target is written by a fullscreen
    // quad, so the automatic clear is dead work (the
    // RENDER-SPEED-S1 reasoning); restored below.
    gl.autoClear = false;
    try {
      let t0 = prof ? rigidReactionProfileMark(gl) : 0;
      const g = this.gatherMat.uniforms;
      g.uPosTex.value = posTex;
      g.uCaptureTex.value = this.captureTexture;
      g.uRigidBodyTex.value = bodyTex;
      g.uTexSize.value = this.texSize;
      g.uRigidFreeBounce.value = bounce;
      this.mesh.material = this.gatherMat;
      gl.setRenderTarget(this.chain[0]);
      gl.render(this.scene, this.cam);
      if (prof) {
        const t1 = rigidReactionProfileMark(gl);
        rigidReactionProfiler.last.gatherMs = t1 - t0;
        t0 = t1;
      }
      this.mesh.material = this.reduceMat;
      for (let i = 1; i < this.chain.length; i++) {
        this.reduceMat.uniforms.uSrc.value = this.chain[i - 1].texture;
        this.reduceMat.uniforms.uSrcHeight.value = this.heights[i - 1];
        gl.setRenderTarget(this.chain[i]);
        gl.render(this.scene, this.cam);
      }
      if (prof) rigidReactionProfiler.last.reduceMs = rigidReactionProfileMark(gl) - t0;
    } finally {
      gl.autoClear = prevAutoClear;
      gl.setRenderTarget(prevTarget);
    }
    this.pendingBodyCount = B;
    this.aggregates += 1;
  }

  /** True after aggregate() rendered this frame's chain and before
   *  readback() took it. */
  get hasPending(): boolean {
    return this.pendingBodyCount > 0;
  }

  /**
   * New part 3: the synchronous readback of the B × 1 row. Returns
   * { bodyCount, sum (3 per body), count (1 per body) } as fresh
   * arrays, or null when no aggregate is pending. Takes the pending
   * aggregate (a second call returns null).
   */
  readback(gl: THREE.WebGLRenderer): { bodyCount: number; sum: Float32Array; count: Float32Array } | null {
    const B = this.pendingBodyCount;
    if (B === 0) return null;
    this.pendingBodyCount = 0;
    const last = this.chain[this.chain.length - 1];
    const prof = rigidReactionProfiler.enabled;
    let t0 = performance.now();
    if (prof) {
      const prev = gl.getRenderTarget();
      gl.setRenderTarget(last);
      t0 = rigidReactionProfileMark(gl);
      gl.setRenderTarget(prev);
    }
    gl.readRenderTargetPixels(last, 0, 0, B, 1, this.buf);
    const t1 = performance.now();
    if (prof) rigidReactionProfiler.last.readbackMs = t1 - t0;
    else this.lastReadbackCallMs = t1 - t0;
    this.readbacks += 1;
    const sum = new Float32Array(B * 3);
    const count = new Float32Array(B);
    for (let b = 0; b < B; b++) {
      sum[b * 3] = this.buf[b * 4];
      sum[b * 3 + 1] = this.buf[b * 4 + 1];
      sum[b * 3 + 2] = this.buf[b * 4 + 2];
      count[b] = this.buf[b * 4 + 3];
    }
    return { bodyCount: B, sum, count };
  }

  /** Diag only: read one output of the capture target (T × T × 4). */
  readCaptureOutput(gl: THREE.WebGLRenderer, index: 0 | 1, out: Float32Array): void {
    gl.readRenderTargetPixels(this.captureTarget, 0, 0, this.texSize, this.texSize, out, undefined, index);
  }

  dispose(): void {
    this.captureTarget.dispose();
    for (const rt of this.chain) rt.dispose();
    this.chain = [];
    this.chainBodyCount = 0;
    this.pendingBodyCount = 0;
    this.gatherMat.dispose();
    this.reduceMat.dispose();
    this.geo.dispose();
  }
}
