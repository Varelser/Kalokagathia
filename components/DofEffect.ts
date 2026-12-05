// DofEffect — GS-14 候補 A の採用分 (A-3／A-5／A-6) を適用した
// 被写界深度 (DOF) 段の自前実装。
//
// 出典と複写部: postprocessing 6.39 の DepthOfFieldEffect を継承する。
// 折り込みマテリアルのシェーダとカーネル生成、Kawase の描画列、
// update() のパス列はライブラリ原文の複写である (各所に明記)。
// ライブラリの版上げ時は、専用テスト
// (scripts/gs14-dof-a356.test.mjs) で DOF の画素差分を取り直すこと。
//
// 採用分 (設計: showcase-stage1/work-gs14-perf-candidate-a-dof-design.md、
// 実験記録: work-gs14-perf-candidate-a-dof-experiment.md):
//   A-3 マスクパスを Far ベースのギャザーへ折り込む (マスクは
//       テクセルごとの乗算、ギャザーは64タップの単純平均のため
//       分配法則で一致。α も一致)
//   A-5 Kawase ブラー列の最終コピー描画を省き、最終段が書いた
//       RT を near CoC の消費先へ直接つなぐ
//   A-6 CoC 系 RT (CoC／CoCBlurred／Kawase A／B) を RGBA8 から
//       RG8 へ (現行でも CoC は r/g に 8bit 保持のため量子化は同一)
// 不採用の A-1 (Far フィル半解像度化)／A-2 (マスク半解像度化) の
// コード経路は含まない。CoC の式・黄金角64点カーネル・Kawase
// カーネル列・合成式・内部解像度 0.5 はライブラリ原文のまま。
// 効果: draws/frame 13 → 11。出力はライブラリ形と画素差分 0。
//
// パラメータ写像は製品の実効構成に合わせる:
//   - focalLength はコンストラクタ引数として渡し、ライブラリの
//     focusRange として解決される
//   - focusDistance と bokehScale は呼び出し側がライブ代入する
//   - maskFunction は @react-three/postprocessing の <DepthOfField>
//     ラッパーが常時設定していた MULTIPLY_RGB_SET_ALPHA に固定する
//   - resolutionScale は 0.5 (ライブラリ既定の明示)

import { DepthOfFieldEffect, MaskFunction } from 'postprocessing';
import * as THREE from 'three';

// postprocessing の共通頂点シェーダ (src/shaders/common.vert 相当、
// バンドル内の common_default を原文複写)。
const COMMON_VERT = /* glsl */ `varying vec2 vUv;void main(){vUv=position.xy*0.5+0.5;gl_Position=vec4(position.xy,1.0,1.0);}`;

// BokehMaterial の convolution.bokeh.frag (PASS == 1、背景側) を原文
// 複写し、タップごとに MaskMaterial (MULTIPLY_RGB_SET_ALPHA) の
// マスク積を折り込んだもの。マスク側の式は mask.frag の
// mask = clamp(texture(maskTexture, uv).g * strength, 0.0, 1.0)、
// 出力 = vec4(mask * input.rgb, mask) を 1 タップ分に展開した形。
const FOLDED_FAR_BOKEH_FRAG = /* glsl */ `#ifdef FRAMEBUFFER_PRECISION_HIGH
uniform mediump sampler2D inputBuffer;
#else
uniform lowp sampler2D inputBuffer;
#endif
uniform vec4 kernel64[32];
uniform lowp sampler2D cocBuffer;
uniform vec2 texelSize;
uniform float scale;
uniform float maskStrength;
varying vec2 vUv;
float maskAt(const in vec2 uv) {
  return clamp(texture2D(cocBuffer, uv).g * maskStrength, 0.0, 1.0);
}
vec4 maskedTexel(const in vec2 uv) {
  vec4 texel = texture2D(inputBuffer, uv);
  float m = maskAt(uv);
  return vec4(texel.rgb * m, m);
}
void main() {
  float coc = texture2D(cocBuffer, vUv).g * scale;
  if (coc == 0.0) {
    gl_FragColor = maskedTexel(vUv);
  } else {
    vec2 step = texelSize * coc;
    vec4 acc = vec4(0.0);
    for (int i = 0; i < 32; ++i) {
      vec4 kernel = kernel64[i];
      vec2 uv = step * kernel.xy + vUv;
      acc += maskedTexel(uv);
      uv = step * kernel.zw + vUv;
      acc += maskedTexel(uv);
    }
    gl_FragColor = acc / 64.0;
  }
}`;

/**
 * A-3 用: マスク折り込み済みの Far ベース (PASS=1) マテリアル。
 * カーネル生成は BokehMaterial.generateKernel の原文複写
 * (黄金角 2.39996323、80 点から 64 点/16 点への振り分け規則も同一)。
 */
class FoldedFarBokehMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      name: 'FoldedFarBokehMaterial',
      uniforms: {
        inputBuffer: new THREE.Uniform(null),
        cocBuffer: new THREE.Uniform(null),
        texelSize: new THREE.Uniform(new THREE.Vector2()),
        kernel64: new THREE.Uniform(null),
        kernel16: new THREE.Uniform(null),
        scale: new THREE.Uniform(1),
        maskStrength: new THREE.Uniform(1),
      },
      blending: THREE.NoBlending,
      toneMapped: false,
      depthWrite: false,
      depthTest: false,
      fragmentShader: FOLDED_FAR_BOKEH_FRAG,
      vertexShader: COMMON_VERT,
    });
    this.generateKernel();
  }

  set inputBuffer(value: THREE.Texture | null) {
    this.uniforms.inputBuffer.value = value;
  }

  set cocBuffer(value: THREE.Texture | null) {
    this.uniforms.cocBuffer.value = value;
  }

  setSize(width: number, height: number): void {
    (this.uniforms.texelSize.value as THREE.Vector2).set(1 / width, 1 / height);
  }

  private generateKernel(): void {
    const GOLDEN_ANGLE = 2.39996323;
    const points64 = new Float64Array(128);
    const points16 = new Float64Array(32);
    let i64 = 0;
    let i16 = 0;
    for (let i = 0, sqrt80 = Math.sqrt(80); i < 80; ++i) {
      const theta = i * GOLDEN_ANGLE;
      const r = Math.sqrt(i) / sqrt80;
      const u = r * Math.cos(theta);
      const v = r * Math.sin(theta);
      if (i % 5 === 0) {
        points16[i16++] = u;
        points16[i16++] = v;
      } else {
        points64[i64++] = u;
        points64[i64++] = v;
      }
    }
    this.uniforms.kernel64.value = points64;
    this.uniforms.kernel16.value = points16;
  }
}

// DepthOfFieldEffect の内部 (型定義では非公開だが実行時は公開
// プロパティ) へアクセスするための構造的型。
interface FullscreenPassLike {
  fullscreenMaterial: THREE.ShaderMaterial & {
    setSize: (width: number, height: number) => void;
    cocBuffer?: THREE.Texture;
  };
  render: (
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget | null,
    outputBuffer: THREE.WebGLRenderTarget,
    deltaTime?: number,
    stencilTest?: boolean,
  ) => void;
  setSize: (width: number, height: number) => void;
}

interface KawaseInternals {
  renderTargetA: THREE.WebGLRenderTarget;
  renderTargetB: THREE.WebGLRenderTarget;
  blurMaterial: {
    kernelSequence: ArrayLike<number>;
    kernel: number;
    inputBuffer: THREE.Texture | null;
  };
  fullscreenMaterial: THREE.Material | null;
  scene: THREE.Scene;
  camera: THREE.Camera;
}

interface DofInternals {
  renderTarget: THREE.WebGLRenderTarget;
  renderTargetMasked: THREE.WebGLRenderTarget;
  renderTargetNear: THREE.WebGLRenderTarget;
  renderTargetFar: THREE.WebGLRenderTarget;
  renderTargetCoC: THREE.WebGLRenderTarget;
  renderTargetCoCBlurred: THREE.WebGLRenderTarget;
  cocPass: FullscreenPassLike;
  maskPass: FullscreenPassLike;
  bokehNearBasePass: FullscreenPassLike;
  bokehNearFillPass: FullscreenPassLike;
  bokehFarBasePass: FullscreenPassLike;
  bokehFarFillPass: FullscreenPassLike;
  target: THREE.Vector3 | null;
}

export interface DofEffectOptions {
  focusDistance?: number;
  focalLength?: number;
  bokehScale?: number;
  resolutionScale?: number;
}

export class DofEffect extends DepthOfFieldEffect {
  private foldedFarBaseMaterial: FoldedFarBokehMaterial;

  constructor(camera: THREE.Camera, options: DofEffectOptions) {
    super(camera, {
      focusDistance: options.focusDistance,
      focalLength: options.focalLength,
      bokehScale: options.bokehScale,
      resolutionScale: options.resolutionScale ?? 0.5,
    });
    // 製品の実効構成: ラッパーが常に MULTIPLY_RGB_SET_ALPHA を設定する。
    this.maskFunction = MaskFunction.MULTIPLY_RGB_SET_ALPHA;

    const it = this as unknown as DofInternals;
    const kawase = this.blurPass as unknown as KawaseInternals;

    // A-6: CoC 系 RT を RG8 へ。現行でも CoC は RGBA8 の r/g に
    // 8bit で保持されているため、RG8 は同じ量子化で値は同一。
    const toRG = (rt: THREE.WebGLRenderTarget): void => {
      rt.texture.format = THREE.RGFormat;
      rt.texture.needsUpdate = true;
    };
    toRG(it.renderTargetCoC);
    toRG(it.renderTargetCoCBlurred);
    toRG(kawase.renderTargetA);
    toRG(kawase.renderTargetB);

    // A-3: Far ベースのパスのマテリアルを、マスク折り込み済みの
    // ものへ差し替える (マスクパスは以後使わない)。
    const material = new FoldedFarBokehMaterial();
    material.cocBuffer = it.renderTargetCoC.texture;
    this.foldedFarBaseMaterial = material;
    it.bokehFarBasePass.fullscreenMaterial =
      material as unknown as FullscreenPassLike['fullscreenMaterial'];

    // A-5: near CoC の消費先 (合成の nearCoCBuffer と Near 系
    // bokeh の cocBuffer) を、Kawase 列の最終段が書く RT へ
    // 付け替える。MEDIUM のカーネル列 [0,1,1,2] は 4 段で、
    // 最終段 (i=3) は必ず renderTargetB に書く。
    const finalTexture = kawase.renderTargetB.texture;
    const nearCoC = this.uniforms.get('nearCoCBuffer');
    if (nearCoC) nearCoC.value = finalTexture;
    it.bokehNearBasePass.fullscreenMaterial.cocBuffer = finalTexture;
    it.bokehNearFillPass.fullscreenMaterial.cocBuffer = finalTexture;
  }

  // A-5 用: KawaseBlurPass.render の原文のうち最終コピーだけを
  // 省いた複写。ぼかし列の描画列・カーネル適用順は同一。
  private renderKawaseNoCopy(
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget,
  ): void {
    const kawase = this.blurPass as unknown as KawaseInternals;
    const material = kawase.blurMaterial;
    const kernelSequence = material.kernelSequence;
    let previousBuffer: THREE.WebGLRenderTarget = inputBuffer;
    kawase.fullscreenMaterial = material as unknown as THREE.Material;
    for (let i = 0, l = kernelSequence.length; i < l; ++i) {
      const buffer = (i & 1) === 0 ? kawase.renderTargetA : kawase.renderTargetB;
      material.kernel = kernelSequence[i];
      material.inputBuffer = previousBuffer.texture;
      renderer.setRenderTarget(buffer);
      renderer.render(kawase.scene, kawase.camera);
      previousBuffer = buffer;
    }
  }

  override update(
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget,
  ): void {
    const it = this as unknown as DofInternals;
    // 以下はライブラリ update() の複写に、A-3 / A-5 の形だけを
    // 入れたもの。パスの順序・入力・出力先は原文どおり。
    if (it.target !== null) {
      const distance = this.calculateFocusDistance(it.target);
      this.cocMaterial.focusDistance = distance;
    }
    it.cocPass.render(renderer, null, it.renderTargetCoC);
    this.renderKawaseNoCopy(renderer, it.renderTargetCoC);
    const material = this.foldedFarBaseMaterial;
    material.uniforms.scale.value = this.bokehScale;
    material.uniforms.maskStrength.value = this.bokehScale;
    it.bokehFarBasePass.render(renderer, inputBuffer, it.renderTarget);
    it.bokehFarFillPass.render(renderer, it.renderTarget, it.renderTargetFar);
    it.bokehNearBasePass.render(renderer, inputBuffer, it.renderTarget);
    it.bokehNearFillPass.render(renderer, it.renderTarget, it.renderTargetNear);
  }
}
