// Temporal history base (Wave C, foundation item 9 body —
// WC-KI9P2 remainder): the shared frame-history foundation for
// the temporal stages. It owns the ping-pong history targets
// (accumulated colour + luminance moments + view depth), the
// accumulation mathematics, the reprojection (previous-frame
// view-projection + scene depth, with the particle velocity
// field added where it has coverage) and the validity rules.
//
// SHARED DESIGN (recorded premise): this base is built for two
// consumers, not one. The SVGF stage (components/svgfPass.ts)
// is the first; the TAA stage of the next term (AREA3 brief,
// candidate A: Halton jitter + reprojection + neighbourhood
// clamp, inserted immediately before 'output-grade') is the
// second — it will read the same history colour target and
// reprojection chunk and add only its own clamp, instead of
// growing a second history. The connection point is this
// module's public surface: the TemporalHistory class, the
// TEMPORAL_HISTORY_GLSL chunk and the CPU twins below.
//
// LIVE ONLY, by construction: the deterministic renderer draws
// the scene directly and never runs the composer, so no
// history stage appears in deterministic exports (the same
// rule as the feedback / brush-accum stages). The previous-
// camera store additionally publishes null while a
// deterministic job is active, so a history consumer that does
// run sees "no history" and passes the frame through.

import * as THREE from 'three';

/** Accumulation cap: the EMA weight of a new sample is
 *  1 / min(previousCount + 1, MAX), so a static pixel converges
 *  to the mean of the last MAX frames (the isolated SVGF
 *  scene's verified core used the same cap of 24). */
export const TEMPORAL_HISTORY_MAX_SAMPLES = 24;

/** Half-width of the variance clamp box, in sigmas of the
 *  current frame's 3x3 neighbourhood (per channel). */
export const TEMPORAL_HISTORY_CLAMP_GAMMA = 1.0;

/** Sample count after folding one more frame into a history
 *  that already holds `previousCount` samples. */
export function temporalSampleCountAfter(previousCount: number): number {
  const prev = Number.isFinite(previousCount) ? Math.max(0, Math.floor(previousCount)) : 0;
  return Math.min(prev + 1, TEMPORAL_HISTORY_MAX_SAMPLES);
}

/** EMA weight given to the new sample. */
export function temporalBlendAlpha(previousCount: number): number {
  return 1 / temporalSampleCountAfter(previousCount);
}

/** Rec.709 luminance — the product's luma convention (the same
 *  weights the feedback stage uses). */
export function temporalLuminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Variance from accumulated first / second luminance moments.
 *  Never negative; non-finite inputs degrade to 0. */
export function temporalMomentsVariance(m1: number, m2: number): number {
  if (!Number.isFinite(m1) || !Number.isFinite(m2)) return 0;
  return Math.max(m2 - m1 * m1, 0);
}

/** Clamp one channel into the box mean ± gamma * sigma. A
 *  non-positive sigma collapses the box onto the mean. */
export function temporalClampScalar(value: number, mean: number, sigma: number, gamma: number): number {
  const half = Math.max(0, gamma) * Math.max(0, sigma);
  return Math.min(Math.max(value, mean - half), mean + half);
}

/** Depth rejection predicate: the reprojected surface's
 *  expected previous-frame view depth and the depth stored in
 *  the history disagree beyond the relative threshold (with a
 *  small absolute floor for near geometry). Non-finite values
 *  always reject — a history that cannot be checked is not
 *  trusted. */
export function temporalDepthRejects(
  expectedPrevDepth: number,
  storedDepth: number,
  relativeThreshold: number,
  absoluteFloor: number,
): boolean {
  if (!Number.isFinite(expectedPrevDepth) || !Number.isFinite(storedDepth)) return true;
  const tolerance = Math.max(relativeThreshold * Math.abs(expectedPrevDepth), absoluteFloor);
  return Math.abs(expectedPrevDepth - storedDepth) > tolerance;
}

function applyMat4(m: ArrayLike<number>, x: number, y: number, z: number, w: number): [number, number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}

export interface TemporalReprojection {
  /** History UV to sample (after the velocity offset). */
  u: number;
  v: number;
  /** The surface's view depth in the previous frame's view
   *  space — compared against the stored history depth. */
  expectedPrevDepth: number;
  /** False when the surface reprojects behind the previous
   *  camera or outside the previous frame. */
  inside: boolean;
}

/** CPU twin of the reprojection in TEMPORAL_HISTORY_GLSL:
 *  unproject the current pixel (uv, raw depth-buffer value)
 *  into world space with the current frame's inverse
 *  view-projection, project it into the previous frame, and
 *  offset by the particle velocity (uv per frame, the
 *  motionBlur field's decoded units). Matrices are
 *  column-major (THREE.Matrix4.elements layout). */
export function temporalReproject(
  u: number,
  v: number,
  depth01: number,
  invViewProjection: ArrayLike<number>,
  prevViewProjection: ArrayLike<number>,
  prevView: ArrayLike<number>,
  velocityU: number,
  velocityV: number,
): TemporalReprojection {
  const ndcX = u * 2 - 1;
  const ndcY = v * 2 - 1;
  const ndcZ = depth01 * 2 - 1;
  const world4 = applyMat4(invViewProjection, ndcX, ndcY, ndcZ, 1);
  const invW = world4[3] !== 0 ? 1 / world4[3] : 0;
  const world: [number, number, number] = [world4[0] * invW, world4[1] * invW, world4[2] * invW];
  const prevClip = applyMat4(prevViewProjection, world[0], world[1], world[2], 1);
  const prevViewPos = applyMat4(prevView, world[0], world[1], world[2], 1);
  const expectedPrevDepth = -prevViewPos[2];
  if (!(prevClip[3] > 0)) {
    return { u: 0, v: 0, expectedPrevDepth, inside: false };
  }
  const prevU = (prevClip[0] / prevClip[3]) * 0.5 + 0.5 - velocityU;
  const prevV = (prevClip[1] / prevClip[3]) * 0.5 + 0.5 - velocityV;
  const inside = prevU >= 0 && prevU <= 1 && prevV >= 0 && prevV <= 1;
  return { u: prevU, v: prevV, expectedPrevDepth, inside };
}

/** GLSL twin of the CPU functions above (same formulas, same
 *  edge rules). The chunk declares functions only; the
 *  consuming shader supplies the uniforms. Luma / variance /
 *  clamp helpers mirror temporalLuminance /
 *  temporalMomentsVariance / temporalClampScalar. */
export const TEMPORAL_HISTORY_GLSL = /* glsl */ `
float kaloTemporalLuminance(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}
float kaloTemporalMomentsVariance(float m1, float m2) {
  return max(m2 - m1 * m1, 0.0);
}
vec3 kaloTemporalClampToBox(vec3 value, vec3 mean, vec3 sigma, float gamma) {
  vec3 halfExtent = max(gamma, 0.0) * max(sigma, vec3(0.0));
  return clamp(value, mean - halfExtent, mean + halfExtent);
}
vec3 kaloTemporalWorldFromDepth(vec2 uv, float depth01, mat4 invViewProjection) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth01 * 2.0 - 1.0, 1.0);
  vec4 world = invViewProjection * clip;
  float invW = abs(world.w) > 1e-8 ? 1.0 / world.w : 0.0;
  return world.xyz * invW;
}
vec2 kaloTemporalDecodeVelocity(vec4 velData) {
  return velData.a > 0.001 ? velData.rg / velData.a : vec2(0.0);
}
`;

function makeHistoryTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

/**
 * The ping-pong history store. Two target pairs:
 *  - colour: rgb = accumulated colour, a = accumulated
 *    sample count (float, capped at TEMPORAL_HISTORY_MAX_SAMPLES)
 *  - moments: r = first luminance moment, g = second
 *    luminance moment, b = view depth of the accumulated
 *    surface (in the view space of the frame that wrote it),
 *    a = 1
 * `valid` is false until a stage has written a frame, and is
 * cleared by resize / invalidation — a consumer must treat an
 * invalid history as "no history" and re-prime it.
 */
export class TemporalHistory {
  private colorTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];

  private momentTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];

  private readIndex = 0;

  valid = false;

  width = 1;

  height = 1;

  constructor() {
    this.colorTargets = [makeHistoryTarget(1, 1), makeHistoryTarget(1, 1)];
    this.momentTargets = [makeHistoryTarget(1, 1), makeHistoryTarget(1, 1)];
  }

  get colorRead(): THREE.WebGLRenderTarget {
    return this.colorTargets[this.readIndex];
  }

  get colorWrite(): THREE.WebGLRenderTarget {
    return this.colorTargets[1 - this.readIndex];
  }

  get momentsRead(): THREE.WebGLRenderTarget {
    return this.momentTargets[this.readIndex];
  }

  get momentsWrite(): THREE.WebGLRenderTarget {
    return this.momentTargets[1 - this.readIndex];
  }

  /** The just-written pair becomes the read pair. */
  swap(): void {
    this.readIndex = 1 - this.readIndex;
    this.valid = true;
  }

  /** Drop the history (chain break, resize, stage restart):
   *  the next frame re-primes from the current image alone. */
  invalidate(): void {
    this.valid = false;
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.width && h === this.height && this.valid) return;
    this.width = w;
    this.height = h;
    for (const target of [...this.colorTargets, ...this.momentTargets]) {
      target.setSize(w, h);
    }
    // A resized history no longer corresponds to the frame —
    // the recorded precision rule (premise 16): invalidate.
    this.invalidate();
  }

  dispose(): void {
    for (const target of [...this.colorTargets, ...this.momentTargets]) {
      target.dispose();
    }
  }
}
