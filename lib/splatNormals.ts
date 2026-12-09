// Splat normals for the SVGF stage's second stage
// (WC-KI9P2 SVGF2): the recorded stage-2 derivation the
// minimal form deferred (foundation-impl/ki9-svgf/
// PREMISE_CHECK.md premise #7 / §3-1 / §5 item 4).
//
// A Gaussian splat is a flattened ellipsoid: its covariance
// Σ = R · diag(s²) · Rᵀ has its smallest eigenvalue along
// the rotation column of the smallest scale, and that minor
// axis is the splat's plane normal. This module holds
//   1. the CPU twins of the derivation (axis pick, view
//      transform, camera-facing orientation, anisotropy
//      strength) — the vertex variant in
//      components/gpgpuShaderSplats.ts (normalCapture) is
//      their GLSL form, term for term;
//   2. the à-trous normal-guide weight (twin + GLSL chunk)
//      consumed by lib/svgf.ts;
//   3. two tiny shared stores in the tree's established
//      forms: the draw supply (the draw-assets hook
//      publishes the mirror-draw material + geometry while
//      the SVGF key stands — the lib/oitComposite.ts supply
//      form) and the captured normal source (the capture
//      publishes, the SVGF pass reads at composite time —
//      the lib/sceneDepth.ts source form, imperative side).
//
// Degradation is explicit: no supply / no source / zero
// coverage all read as "no normal guide", and the à-trous
// weight falls back to exactly 1 (the pre-stage-2 form).

import type * as THREE from 'three';
import { quatToMat3Columns, type Quat } from './gpgpuOrient';

export type SplatNormalVec3 = [number, number, number];

/**
 * Index of the covariance's minor axis: the smallest scale
 * component, ties resolved x, then y (the GLSL ternary's
 * order in the normalCapture vertex variant).
 */
export function splatNormalAxisIndex(scale: readonly [number, number, number]): 0 | 1 | 2 {
  const [x, y, z] = scale;
  return x <= y && x <= z ? 0 : y <= z ? 1 : 2;
}

/**
 * Anisotropy strength of a splat's plane normal:
 * 1 − sMin/sMax. A flat splat (sMin ≪ sMax) reads 1; an
 * isotropic splat (sMin = sMax) reads 0 — its "plane" is
 * undefined, so its normal must not stop the filter. A
 * zero-scale splat reads 0.
 */
export function splatAnisotropyStrength(scale: readonly [number, number, number]): number {
  const sMin = Math.min(scale[0], scale[1], scale[2]);
  const sMax = Math.max(scale[0], scale[1], scale[2]);
  return sMax > 0 ? 1 - sMin / sMax : 0;
}

/**
 * The splat's plane normal in the drawn world frame: the
 * rotation column of the smallest scale (the columns of
 * quatToMat3Columns are the images of the local axes, unit
 * by construction; normalised defensively). The scale is
 * the shader's resolved splatScale (param.xyz clamped at 0,
 * times uScaleMul) — a uniform positive factor changes
 * neither the axis nor the strength.
 */
export function splatNormalFromScaleQuat(
  scale: readonly [number, number, number],
  quat: Quat,
): { normal: SplatNormalVec3; strength: number } {
  const cols = quatToMat3Columns(quat);
  const axis = splatNormalAxisIndex(scale);
  const cx = cols[axis * 3];
  const cy = cols[axis * 3 + 1];
  const cz = cols[axis * 3 + 2];
  const len = Math.hypot(cx, cy, cz) || 1;
  return {
    normal: [cx / len, cy / len, cz / len],
    strength: splatAnisotropyStrength(scale),
  };
}

/**
 * World -> view rotation of a direction: viewRot · n with
 * viewRot given as 9 column-major values (the GLSL
 * mat3(modelViewMatrix) twin — its columns are the first
 * three columns of the modelView matrix).
 */
export function splatNormalToView(
  normal: readonly [number, number, number],
  viewRotColumns: ArrayLike<number>,
): SplatNormalVec3 {
  const [nx, ny, nz] = normal;
  return [
    viewRotColumns[0] * nx + viewRotColumns[3] * ny + viewRotColumns[6] * nz,
    viewRotColumns[1] * nx + viewRotColumns[4] * ny + viewRotColumns[7] * nz,
    viewRotColumns[2] * nx + viewRotColumns[5] * ny + viewRotColumns[8] * nz,
  ];
}

/**
 * Orient a view-space normal toward the camera: the camera
 * looks down −z, so a facing normal has z > 0; a normal
 * pointing away is negated (a splat's plane has no signed
 * side — the minor axis is an axis, not a direction).
 */
export function splatNormalOrientView(normal: readonly [number, number, number]): SplatNormalVec3 {
  return normal[2] < 0
    ? [-normal[0], -normal[1], -normal[2]]
    : [normal[0], normal[1], normal[2]];
}

/**
 * The à-trous normal-guide weight between two captured
 * texels of the form (n · strength · w, w) — the coverage-
 * weighted accumulation the normal capture renders. The
 * decoded value rgb/a is the coverage-averaged
 * strength-weighted normal: its direction is the plane
 * orientation and its length (≤ 1) is the averaged
 * anisotropy strength. The weight is
 *   (1 − s) + s · pow(max(dot(n̂c, n̂n), 0), phi),
 * s = min(|a|, |b|): full-strength aligned normals pass
 * (1), full-strength perpendicular normals stop (0), and
 * weak / uncovered texels degrade to 1 (no guide). The
 * GLSL twin is SPLAT_NORMAL_GLSL below; the two must never
 * drift apart.
 */
export function splatNormalGuideWeight(
  center: readonly [number, number, number, number],
  neighbor: readonly [number, number, number, number],
  phi: number,
): number {
  if (center[3] < 1e-4 || neighbor[3] < 1e-4) return 1;
  const ax = center[0] / center[3];
  const ay = center[1] / center[3];
  const az = center[2] / center[3];
  const bx = neighbor[0] / neighbor[3];
  const by = neighbor[1] / neighbor[3];
  const bz = neighbor[2] / neighbor[3];
  const la = Math.hypot(ax, ay, az);
  const lb = Math.hypot(bx, by, bz);
  if (la < 1e-4 || lb < 1e-4) return 1;
  const d = Math.min(1, Math.max(0, (ax * bx + ay * by + az * bz) / (la * lb)));
  const s = Math.min(la, lb);
  return (1 - s) + s * Math.pow(d, phi);
}

/** GLSL twin of splatNormalGuideWeight (same formula, same
 *  edge rules). Declares no uniforms of its own; consumers
 *  splice it into their fragment shaders. */
export const SPLAT_NORMAL_GLSL = /* glsl */ `
float kaloSplatNormalWeight(vec4 centerTexel, vec4 neighborTexel, float phi) {
  if (centerTexel.a < 0.0001 || neighborTexel.a < 0.0001) return 1.0;
  vec3 a = centerTexel.rgb / centerTexel.a;
  vec3 b = neighborTexel.rgb / neighborTexel.a;
  float la = length(a);
  float lb = length(b);
  if (la < 0.0001 || lb < 0.0001) return 1.0;
  float d = clamp(dot(a / la, b / lb), 0.0, 1.0);
  float s = min(la, lb);
  return (1.0 - s) + s * pow(d, phi);
}
`;

// ---------------------------------------------------------------------------
// Captured normal source (capture publishes, the SVGF pass
// reads at composite time). Null whenever the capture does
// not stand or the splat draw is inactive — the pass then
// runs the pre-stage-2 à-trous form verbatim.

export interface SplatNormalSource {
  /** RGBA16F: rgb = Σ (normal · strength · w), a = Σ w. */
  texture: THREE.Texture;
}

let currentSource: SplatNormalSource | null = null;

export function setSplatNormalSource(next: SplatNormalSource | null): void {
  currentSource = next;
}

export function getSplatNormalSource(): SplatNormalSource | null {
  return currentSource;
}

// ---------------------------------------------------------------------------
// Draw supply (stage 2): the draw-assets hook publishes the
// normal variant material + geometry for the capture to
// draw with, while the SVGF key stands (the OIT supply's
// form in lib/oitComposite.ts). The variant material SHARES
// its uniform dictionary with the main splat draw material,
// so the per-frame bindings the scene loop writes are
// exactly what the mirror draw reads; the capture writes
// nothing into the dictionary. Not a React store: the only
// reader is the capture, imperatively, inside its frame
// callback.

export interface SplatNormalDrawSupply {
  splatGeometry: THREE.InstancedBufferGeometry;
  /** Splat normal variant (shares splatMat's uniforms). */
  splatMaterial: THREE.ShaderMaterial;
  /** Splat input form; only the pool form's draw is mirrored
   *  (the columns form keeps its independent path — the OIT
   *  accumulation's K6-5 reach, inherited). */
  splatForm: 'pool' | 'columns';
  /** Render-plan activity of the splat draw. */
  splatActive: boolean;
}

let currentSupply: SplatNormalDrawSupply | null = null;

export function setSplatNormalDrawSupply(next: SplatNormalDrawSupply | null): void {
  currentSupply = next;
}

export function getSplatNormalDrawSupply(): SplatNormalDrawSupply | null {
  return currentSupply;
}
