// Weighted Blended OIT foundation (Wave C, foundation item 6,
// stage 1 — the base only). Stage 1 builds the shared base the
// accumulation draws and the composite quad will stand on in
// stage 2:
//
//  1. A tiny shared store holding the two accumulation targets
//     (weighted colour sum + revealage), published by
//     components/OitAccumulationCapture.tsx and read by the
//     stage-2 composite. It follows the lib/sceneDepth.ts
//     precedent: the store is null whenever the OIT key is off
//     (the capture never mounts then) or the device cannot
//     render to a float target, and every consumer treats null
//     as "legacy sorted composite verbatim", so the default
//     render is unchanged.
//  2. The target size policy: the drawing-buffer size capped
//     per GPU tier (the two RGBA16F targets cost 16 bytes per
//     pixel — about 133 MB at 4K — so an uncapped target is
//     not an option). Pure function, unit-tested.
//  3. The weight math (TS) + its GLSL twin: the isolated
//     verification's tent weight w = alpha * max(0.01,
//     (1 - |z|)^2) with z the view depth normalised around the
//     pool centre by the bounce radius. Both halves must never
//     drift apart (the lib/sceneDepth.ts discipline).
//  4. The float-renderability probe (K6-3): RGBA16F rendering
//     is extension-gated even on WebGL2, and the capability
//     registry (lib/capabilityRegistry.ts) catalogues WebGPU
//     features only, so the check is local to the real GL
//     context. No extension -> no targets -> store stays null
//     -> the legacy sorted composite runs (an RGBA8
//     accumulation fallback is deliberately NOT taken: its
//     dynamic range would make supported and unsupported
//     devices render different pictures).
//
// Stage 1 scope: nothing reads the store yet and no draw
// consumes the weight — the base is fixed here so stage 2
// (accumulation variant draws + composite quad, K6-4 / K6-8 /
// K6-9) assembles on pinned formulas.

import React from 'react';
import type * as THREE from 'three';
import type { GpuTier } from './gpuTier';

// ---------------------------------------------------------------------------
// Target size policy (K6-2)

export const OIT_TIER_PIXEL_CAPS: Record<GpuTier, number> = {
  entry: 1920 * 1080,
  standard: 2560 * 1440,
  high: 3840 * 2160,
  flagship: 3840 * 2160 * 2,
};

export interface OitTargetSize {
  width: number;
  height: number;
  /** Effective scale against the drawing buffer (1 when the
   *  buffer fits the tier cap). The stage-2 composite quad
   *  reflects this in its UVs. */
  scale: number;
}

/**
 * Drawing-buffer size -> accumulation target size under the
 * tier's pixel cap. Over the cap, the size shrinks
 * isotropically (aspect preserved) so width * height stays
 * within the cap. Degenerate input (non-finite or < 1 on
 * either axis) yields a harmless 1x1 target.
 */
export function oitTargetSize(bufferWidth: number, bufferHeight: number, tier: GpuTier): OitTargetSize {
  const bw = Math.floor(bufferWidth);
  const bh = Math.floor(bufferHeight);
  if (!Number.isFinite(bw) || !Number.isFinite(bh) || bw < 1 || bh < 1) {
    return { width: 1, height: 1, scale: 1 };
  }
  const cap = OIT_TIER_PIXEL_CAPS[tier] ?? OIT_TIER_PIXEL_CAPS.standard;
  const pixels = bw * bh;
  if (pixels <= cap) return { width: bw, height: bh, scale: 1 };
  const rawScale = Math.sqrt(cap / pixels);
  const width = Math.max(1, Math.floor(bw * rawScale));
  const height = Math.max(1, Math.floor(bh * rawScale));
  return { width, height, scale: width / bw };
}

// ---------------------------------------------------------------------------
// Float renderability (K6-3)

export interface OitFloatSupport {
  colorBufferHalfFloat: boolean;
  colorBufferFloat: boolean;
  /** RGBA16F is renderable — either extension suffices (the
   *  half-float form is the narrower requirement). */
  supported: boolean;
}

export function oitFloatSupportFromExtensions(colorBufferHalfFloat: boolean, colorBufferFloat: boolean): OitFloatSupport {
  return {
    colorBufferHalfFloat,
    colorBufferFloat,
    supported: colorBufferHalfFloat || colorBufferFloat,
  };
}

/** Probe the REAL renderer context (not a throwaway probe
 *  canvas): the capability that matters is the one of the
 *  context that will actually draw into the targets. */
export function probeOitFloatSupport(gl: WebGLRenderingContext | WebGL2RenderingContext): OitFloatSupport {
  return oitFloatSupportFromExtensions(
    gl.getExtension('EXT_color_buffer_half_float') !== null,
    gl.getExtension('EXT_color_buffer_float') !== null,
  );
}

// ---------------------------------------------------------------------------
// Weight math (K6-6) — TS side; the GLSL twin is below and the
// two are pinned against each other by the unit tests.

export interface OitDepthRange {
  /** View-space depth of the pool centre (the world origin):
   *  the forward distance from the camera, -(view * origin).z. */
  centerViewDepth: number;
  /** Tent half-width: the pool's bounce radius (guarded to a
   *  positive finite value). */
  radius: number;
}

/**
 * Depth range for the weight's normalisation. The centre is
 * the world origin (the pool centre) projected onto the
 * camera forward: centerViewDepth = -(cameraPosition ·
 * forward) for a unit forward. A near/far-linear mapping was
 * rejected: the product's near 0.1 / far 10000 range would
 * crush the whole particle cloud to z ~ 0 and the tent would
 * discriminate nothing; the centre-based range keeps the
 * isolated verification's tent shape intact.
 */
export function oitDepthRange(
  cameraPosition: { x: number; y: number; z: number },
  cameraForward: { x: number; y: number; z: number },
  bounceRadius: number,
): OitDepthRange {
  const fx = cameraForward.x;
  const fy = cameraForward.y;
  const fz = cameraForward.z;
  const len = Math.hypot(fx, fy, fz);
  let centerViewDepth = 0;
  if (Number.isFinite(len) && len > 0) {
    centerViewDepth = -((cameraPosition.x * fx + cameraPosition.y * fy + cameraPosition.z * fz) / len);
  }
  const radius = Number.isFinite(bounceRadius) && bounceRadius > 0 ? bounceRadius : 1;
  return { centerViewDepth, radius };
}

/** View depth normalised to [-1, 1] around the centre
 *  (0 at the pool centre, ±1 at one bounce radius fore/aft). */
export function oitNormalizedDepth(viewDepth: number, centerViewDepth: number, radius: number): number {
  const r = radius > 0 ? radius : 1;
  const z = (viewDepth - centerViewDepth) / r;
  return z <= -1 ? -1 : z >= 1 ? 1 : z;
}

/**
 * The OIT weight: alpha * max(0.01, (1 - |z|)^2) * scale.
 * Peak 1 at the pool centre, a 0.01 floor at (and beyond) one
 * bounce radius, linear in alpha and in scale (the
 * gpgpuOitWeightScale key connects as `scale` in stage 2).
 */
export function oitWeight(alpha: number, viewDepth: number, centerViewDepth: number, radius: number, scale: number): number {
  const t = 1 - Math.abs(oitNormalizedDepth(viewDepth, centerViewDepth, radius));
  const tent = t * t;
  return alpha * Math.max(0.01, tent) * scale;
}

/** GLSL twin of the two functions above (same formulas, same
 *  edge rules). The stage-2 OIT variant fragments splice this
 *  chunk; it declares no uniforms of its own. */
export const OIT_WEIGHT_GLSL = /* glsl */ `
float kaloOitNormalizedDepth(float viewDepth, float centerViewDepth, float radius) {
  float r = radius > 0.0 ? radius : 1.0;
  return clamp((viewDepth - centerViewDepth) / r, -1.0, 1.0);
}
float kaloOitWeight(float alpha, float viewDepth, float centerViewDepth, float radius, float scale) {
  float t = 1.0 - abs(kaloOitNormalizedDepth(viewDepth, centerViewDepth, radius));
  return alpha * max(0.01, t * t) * scale;
}
`;

// ---------------------------------------------------------------------------
// Stage 2 (K6-4 / K6-7 / K6-9): the accumulation variants'
// shared uniform block, the scene-depth occlusion softness,
// and the composite quad's shaders + CPU twin.
//
// The accumulation fragment form (pinned against the isolated
// verification in foundation-impl/gpu-scenes, which passed on
// the real GPU): with W = kaloOitWeight(alpha, ...) — the
// weight already carries alpha once — the accumulation pass
// (blend ONE / ONE) writes
//   vec4(col * alpha * W, alpha * W)
// and the revealage pass (blend ZERO / ONE_MINUS_SRC_COLOR)
// writes vec4(alpha) — the PLAIN alpha, no weight — so the
// revealage target accumulates prod(1 - alpha). The product
// reads the revealage from the ALPHA channel: stage 1 fixed
// the reveal clear at (0, 0, 0, 1) (the isolated scene cleared
// (1, 1, 1, 1) and read .r; the product (1 - src) factor runs
// on every channel, so the product of (1 - alpha) lands in .a
// and .rgb stays 0 — the same math, a different channel).

/** Uniform declarations shared by the points and splat
 *  accumulation fragments (stage 2). The capture feeds every
 *  entry per frame through the shared uniform dictionaries;
 *  uOitMode selects the pass (0 = accumulation, 1 = revealage)
 *  and is switched by the capture between the two draws. */
export const OIT_ACCUM_UNIFORMS_GLSL = /* glsl */ `
  uniform float uOitMode;
  uniform float uOitCenterDepth;
  uniform float uOitRadius;
  uniform float uOitWeightScale;
  uniform sampler2D uOitSceneDepth;
  uniform float uOitDepthReady;
  uniform float uOitCamNear;
  uniform float uOitCamFar;
  uniform vec2 uOitResolution;
  uniform float uOitDepthSoftness;
`;

/** Scene-depth occlusion softness (K6-7 stage 2): the fade
 *  runs over this fraction of the pool's bounce radius — wide
 *  enough to hide the depth base's quantisation at grazing
 *  angles, narrow enough to stay a wall edge. A fixed fraction
 *  of the same radius the weight normalises by, so the two
 *  depth treatments scale together. */
export const OIT_OCCLUSION_SOFTNESS_FRACTION = 0.1;

export function oitOcclusionSoftness(radius: number): number {
  const r = Number.isFinite(radius) && radius > 0 ? radius : 1;
  return r * OIT_OCCLUSION_SOFTNESS_FRACTION;
}

// ---------------------------------------------------------------------------
// Composite (K6-1 / K6-9): the scene-graph quad reduces the
// two targets to (avg, 1 - revealage) and draws it with
// NormalBlending where the legacy draws stood. The reduction
// never names the background: the framebuffer's existing
// content plays the BG role of avg * (1 - rev) + BG * rev, so
// the same form is valid on the opaque path, on the
// EffectComposer path and on the composer's-free deterministic
// path (K6-1's whole point), including transparent-background
// exports — the decided K6-9 rule is that NO legacy fallback
// is taken for transparent backgrounds, because the quad's
// written alpha follows the same NormalBlending equation the
// legacy draws it replaces wrote, and the one matte mode that
// un-premultiplies (deterministic 'unmult') renders on an
// opaque black background, where the opaque form is exact.

/** Below this accumulated alpha the pixel counts as uncovered
 *  (the isolated verification's 1e-4 guard): the composite
 *  discards instead of dividing by ~0. */
export const OIT_COMPOSITE_MIN_ACCUM = 1e-4;

/** CPU twin of the composite fragment below: returns the
 *  (rgb, alpha) the quad writes, or null where the fragment
 *  discards (accumulated alpha at or under the guard). */
export function oitCompositeColor(
  accumR: number, accumG: number, accumB: number, accumA: number, reveal: number,
): [number, number, number, number] | null {
  if (!(accumA > OIT_COMPOSITE_MIN_ACCUM)) return null;
  return [accumR / accumA, accumG / accumA, accumB / accumA, 1 - reveal];
}

export const OIT_COMPOSITE_VERT_GLSL = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
  }
`;

export const OIT_COMPOSITE_FRAG_GLSL = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D uAccumTex;
  uniform sampler2D uRevealTex;
  void main() {
    vec4 acc = texture2D(uAccumTex, vUv);
    if (acc.a <= ${OIT_COMPOSITE_MIN_ACCUM}) discard;
    float rev = texture2D(uRevealTex, vUv).a;
    gl_FragColor = vec4(acc.rgb / acc.a, 1.0 - rev);
  }
`;

// ---------------------------------------------------------------------------
// Capture diag state (the lib/motionBlur.ts note* discipline:
// every skip leaves its reason here instead of failing
// silently). The ?diag=1 hook exposure is a stage-2 follow-up
// (the hook table lives in the GPGPU system component).

export type OitCaptureSkipReason = 'float-unsupported' | 'bad-buffer';

export interface OitCaptureDiagState {
  framesSeen: number;
  framesPublished: number;
  skips: Record<OitCaptureSkipReason, number>;
  lastSkipReason: OitCaptureSkipReason | null;
}

const oitCaptureDiag: OitCaptureDiagState = {
  framesSeen: 0,
  framesPublished: 0,
  skips: { 'float-unsupported': 0, 'bad-buffer': 0 },
  lastSkipReason: null,
};

export function noteOitCaptureFrame(): void {
  oitCaptureDiag.framesSeen += 1;
}

export function noteOitCaptureSkip(reason: OitCaptureSkipReason): void {
  oitCaptureDiag.skips[reason] += 1;
  oitCaptureDiag.lastSkipReason = reason;
}

export function noteOitCapturePublished(): void {
  oitCaptureDiag.framesPublished += 1;
  oitCaptureDiag.lastSkipReason = null;
}

export function getOitCaptureDiag(): OitCaptureDiagState {
  return { ...oitCaptureDiag, skips: { ...oitCaptureDiag.skips } };
}

// ---------------------------------------------------------------------------
// Shared composite-source store (capture publishes, the
// stage-2 composite reads). Null = "no accumulation exists"
// for every consumer.

export interface OitCompositeSource {
  /** Weighted colour sum: rgb = sum(color * alpha * w),
   *  a = sum(alpha * w), with w = oitWeight (alpha included
   *  once — see the stage-2 note above). */
  accumTexture: THREE.Texture;
  /** Revealage: product of (1 - alpha) over the accumulated
   *  draws (plain alpha, no weight), held in the alpha
   *  channel and cleared to 1 ("nothing covered"). */
  revealTexture: THREE.Texture;
  width: number;
  height: number;
  /** Effective scale against the drawing buffer (from
   *  oitTargetSize). Informational for consumers: the targets
   *  always cover the full frame (an isotropic shrink), so
   *  the composite quad samples with the plain fullscreen UV. */
  scale: number;
  /** Stage 2: whether the points draw's content stands in
   *  the targets this frame (it was Normal-blended and
   *  accumulated). The render outputs hide exactly the main
   *  draws these flags name and show the composite quad while
   *  either stands. Absent (stage-1 publishers) = false. */
  points?: boolean;
  /** Stage 2: same for the pool-form splat draw. */
  splat?: boolean;
}

let currentSource: OitCompositeSource | null = null;
const listeners = new Set<() => void>();

export function setOitCompositeSource(next: OitCompositeSource | null): void {
  const prev = currentSource;
  if (
    prev === next ||
    (prev !== null &&
      next !== null &&
      prev.accumTexture === next.accumTexture &&
      prev.revealTexture === next.revealTexture &&
      prev.width === next.width &&
      prev.height === next.height &&
      prev.scale === next.scale &&
      (prev.points === true) === (next.points === true) &&
      (prev.splat === true) === (next.splat === true))
  ) {
    return;
  }
  currentSource = next;
  for (const listener of listeners) listener();
}

export function getOitCompositeSource(): OitCompositeSource | null {
  return currentSource;
}

function subscribeOitCompositeSource(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOitCompositeSource(): OitCompositeSource | null {
  return React.useSyncExternalStore(subscribeOitCompositeSource, getOitCompositeSource, getOitCompositeSource);
}

// ---------------------------------------------------------------------------
// Draw supply (stage 2): the draw-assets hook publishes the
// accumulation variant materials + geometries for the capture
// to draw with, while the OIT key stands. The variant
// materials SHARE their uniform dictionaries with the main
// draw materials, so the per-frame supply the scene loop
// writes (position / velocity / colour / sort bindings) is
// exactly what the accumulation draws read — the capture only
// adds the OIT entries and the pass mode on top. Not a React
// store: the only reader is the capture, imperatively, inside
// its frame callback (the motionBlur sim-frame store's form).

export interface OitDrawSupply {
  pointsGeometry: THREE.BufferGeometry;
  /** Points accumulation variant (shares drawMat's uniforms). */
  pointsMaterial: THREE.ShaderMaterial;
  splatGeometry: THREE.InstancedBufferGeometry;
  /** Splat accumulation variant (shares splatMat's uniforms). */
  splatMaterial: THREE.ShaderMaterial;
  /** The main draws' materials — the capture reads their
   *  CURRENT blending: accumulation replaces a draw only
   *  while it is Normal-blended (K6-4: additive draws are
   *  already order-independent and stay on the legacy path). */
  pointsMainMaterial: THREE.ShaderMaterial;
  splatMainMaterial: THREE.ShaderMaterial;
  /** Splat input form; only the pool form accumulates (the
   *  columns form keeps its independent legacy path, K6-5). */
  splatForm: 'pool' | 'columns';
  /** Render-plan activity of the two draws. */
  pointsActive: boolean;
  splatActive: boolean;
  /** gpgpuOitWeightScale / gpgpuBounceRadius, resolved at
   *  publish time and republished on change. */
  weightScale: number;
  bounceRadius: number;
}

let currentSupply: OitDrawSupply | null = null;

export function setOitDrawSupply(next: OitDrawSupply | null): void {
  currentSupply = next;
}

export function getOitDrawSupply(): OitDrawSupply | null {
  return currentSupply;
}

/** Which of the two draws accumulate on a frame (K6-4 /
 *  K6-8): plan-active AND currently Normal-blended; the
 *  splat only in its pool form (the columns form's
 *  independent path stays legacy, K6-5). The caller passes
 *  THREE.NormalBlending so this stays a pure function of the
 *  supply. The capture computes this per frame and publishes
 *  the result in the composite source's flags; the render
 *  outputs hide exactly the named main draws. */
export function resolveOitAccumulatedDraws(
  supply: OitDrawSupply | null,
  normalBlending: number,
): { points: boolean; splat: boolean } {
  if (!supply) return { points: false, splat: false };
  return {
    points: supply.pointsActive && supply.pointsMainMaterial.blending === normalBlending,
    splat: supply.splatActive && supply.splatForm === 'pool' && supply.splatMainMaterial.blending === normalBlending,
  };
}
