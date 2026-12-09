import * as THREE from 'three';
import type { ParticleReadbackCompactLayout } from '../lib/gpgpuReadbackPlan';

/**
 * Readback compaction pass (HS02-METABALL).
 *
 * The per-frame particle position readback
 * (components/gpgpuDiagnostics.ts's readbackParticlePositions)
 * used to transfer the whole position texture even though the
 * Metaball consumer reads only a strided sample set (and the
 * SmoothTube consumer only a leading prefix). This pass packs
 * exactly the consumed texels — prefix first, then the samples
 * in consumer loop order, per lib/gpgpuReadbackPlan.ts's
 * compact layout — into a small render target, so the readback
 * transfers the packed rows instead of the full texture and
 * the CPU scatters the values back to their original indices.
 * The consumers and the shared buffer layout are unchanged.
 *
 * Same shape as the other supply passes
 * (components/gpgpuAttrDensityPass.ts): a dedicated Scene /
 * OrthographicCamera / PlaneGeometry(2,2) / ShaderMaterial
 * fullscreen pass with depthTest/depthWrite off. The source
 * texture is RGBA / FloatType / NearestFilter (the runtime's
 * makeRT shape), sampled at texel centres, so every packed
 * texel is an exact copy of one source texel. All index
 * arithmetic stays below 2^20 (texSize <= 1024), far inside
 * fp32's exact-integer range (2^24), so shader-side float
 * indices cannot drift.
 *
 * The packing target is reallocated only when the capacity
 * bucket (see the plan module) changes; the material is built
 * once and reused. The pass holds no per-frame state beyond
 * its target: the layout uniforms are recomputed from the
 * plan every frame, so config changes are followed on the
 * next frame automatically.
 */
const COMPACT_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COMPACT_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uPosTex;
uniform float uTexSize;
uniform float uPrefixCount;
uniform float uStride;
uniform float uPackedCount;
uniform float uOutWidth;
void main() {
  float j = floor(gl_FragCoord.y - 0.5) * uOutWidth + floor(gl_FragCoord.x - 0.5);
  if (j >= uPackedCount) {
    // Beyond the packed range: inside the read-back rows only
    // as row padding; never scattered, never read by anyone.
    gl_FragColor = vec4(0.0);
    return;
  }
  float src = j < uPrefixCount ? j : (j - uPrefixCount) * uStride;
  float sx = mod(src, uTexSize);
  float sy = floor(src / uTexSize);
  gl_FragColor = texture2D(uPosTex, vec2(sx + 0.5, sy + 0.5) / uTexSize);
}
`;

export class GpgpuReadbackCompactPass {
  private rt: THREE.WebGLRenderTarget | null = null;
  private bucketTexels = 0;
  private mat: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private geo: THREE.PlaneGeometry;

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uPosTex: { value: null as THREE.Texture | null },
        uTexSize: { value: 0 },
        uPrefixCount: { value: 0 },
        uStride: { value: 1 },
        uPackedCount: { value: 0 },
        uOutWidth: { value: 0 },
      },
      vertexShader: COMPACT_VERT,
      fragmentShader: COMPACT_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.geo = new THREE.PlaneGeometry(2, 2);
    const mesh = new THREE.Mesh(this.geo, this.mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** Render the packing pass for this frame's layout and
   *  return the packing target (read it with
   *  readRenderTargetPixels over (0, 0, outWidth, readRows)).
   *  The renderer's previous target is restored. */
  render(
    gl: THREE.WebGLRenderer,
    posTex: THREE.Texture,
    texSize: number,
    layout: ParticleReadbackCompactLayout,
  ): THREE.WebGLRenderTarget {
    if (!this.rt || this.bucketTexels !== layout.bucketTexels) {
      this.rt?.dispose();
      this.rt = new THREE.WebGLRenderTarget(layout.outWidth, layout.outHeight, {
        type: THREE.FloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
        stencilBuffer: false,
      });
      this.bucketTexels = layout.bucketTexels;
    }
    const u = this.mat.uniforms;
    u.uPosTex.value = posTex;
    u.uTexSize.value = texSize;
    u.uPrefixCount.value = layout.prefixCount;
    u.uStride.value = layout.stride;
    u.uPackedCount.value = layout.packedCount;
    u.uOutWidth.value = layout.outWidth;
    const prev = gl.getRenderTarget();
    gl.setRenderTarget(this.rt);
    gl.render(this.scene, this.cam);
    gl.setRenderTarget(prev);
    return this.rt;
  }

  dispose(): void {
    this.rt?.dispose();
    this.rt = null;
    this.bucketTexels = 0;
    this.mat.dispose();
    this.geo.dispose();
  }
}
