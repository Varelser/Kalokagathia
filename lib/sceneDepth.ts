// Scene depth foundation (Phase 16 stage 1, candidate A — the
// minimal / safe depth base). Candidates B and C were precision
// walls when this file was written; both landed in Phase 22 —
// shadow maps (candidate B) in lib/lightShadowMap.ts (stage 4,
// terrain receiving first) and the Shine density texture
// (candidate C) in lib/particleDensity.ts (stage 2). This file
// remains the CAMERA-viewpoint depth base only.
//
// What lives here:
//  1. Pure depth math (TS) + its GLSL twin: reconstructing a
//     view-space depth from a depth-buffer value, and the soft
//     depth fade factor consumers multiply by. Both halves are
//     unit-testable / unit-tested (scripts/phase16-depth-geom-
//     foliage.test.mjs) and must never drift apart.
//  2. A tiny shared store holding the captured depth source
//     (texture + camera near/far). It follows the established
//     lib/attrPointCloud.ts precedent: the capture component
//     (components/SceneDepthCapture.tsx) publishes, consumers
//     (LightVolume, the LightFx Lux cone) read. The store is
//     null whenever gpgpuDepthOcclusion is 0 — the capture never
//     mounts then — and every consumer treats null as "legacy
//     formula verbatim", so the default render is unchanged.

import React from 'react';
import type * as THREE from 'three';

// ---------------------------------------------------------------------------
// Pure depth math

/**
 * View-space distance (positive, camera-forward) reconstructed
 * from a raw depth-buffer value in [0, 1] for a perspective
 * camera with the given near/far planes. Standard three.js
 * perspectiveDepthToViewZ inverted:
 *   viewZ = (near * far) / ((far - near) * depth - far)
 * and the distance is -viewZ. depth 0 (near plane) -> near,
 * depth 1 (far plane) -> far.
 */
export function viewDepthFromDepthBuffer(depth01: number, near: number, far: number): number {
  const d = Math.min(1, Math.max(0, depth01));
  const viewZ = (near * far) / ((far - near) * d - far);
  return -viewZ;
}

/**
 * Soft occlusion fade between a scene surface and the fragment
 * being shaded, both expressed as view-space distances:
 *  - scene at or behind the fragment (+ softness) -> 1 (visible)
 *  - scene in front of the fragment                -> 0 (occluded)
 *  - in between                                     -> linear ramp
 * softness <= 0 is the hard step: sceneDepth > fragDepth -> 1,
 * otherwise 0 (equality counts as occluded — the surface IS the
 * fragment's plane). Non-finite inputs degrade to 1 (never hide
 * a fragment on bad data).
 */
export function depthFadeFactor(sceneDepth: number, fragDepth: number, softness: number): number {
  if (!Number.isFinite(sceneDepth) || !Number.isFinite(fragDepth)) return 1;
  if (!(softness > 0)) return sceneDepth > fragDepth ? 1 : 0;
  const f = (sceneDepth - fragDepth) / softness;
  return f <= 0 ? 0 : f >= 1 ? 1 : f;
}

/** GLSL twin of the two functions above (same formulas, same
 *  edge rules). Consumers splice this chunk into their fragment
 *  shaders; it declares no uniforms of its own. */
export const SCENE_DEPTH_GLSL = /* glsl */ `
float kaloViewDepthFromBuffer(float depth01, float nearPlane, float farPlane) {
  float d = clamp(depth01, 0.0, 1.0);
  float viewZ = (nearPlane * farPlane) / ((farPlane - nearPlane) * d - farPlane);
  return -viewZ;
}
float kaloDepthFadeFactor(float sceneDepth, float fragDepth, float softness) {
  if (softness <= 0.0) return sceneDepth > fragDepth ? 1.0 : 0.0;
  return clamp((sceneDepth - fragDepth) / softness, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Shared depth-source store (capture publishes, consumers read)

export interface SceneDepthSource {
  /** Depth texture of the opaque scene (THREE.DepthTexture). */
  texture: THREE.Texture;
  /** Camera planes the depth was captured with. */
  near: number;
  far: number;
}

let currentSource: SceneDepthSource | null = null;
const listeners = new Set<() => void>();

export function setSceneDepthSource(next: SceneDepthSource | null): void {
  const prev = currentSource;
  if (
    prev === next ||
    (prev !== null && next !== null && prev.texture === next.texture && prev.near === next.near && prev.far === next.far)
  ) {
    return;
  }
  currentSource = next;
  for (const listener of listeners) listener();
}

export function getSceneDepthSource(): SceneDepthSource | null {
  return currentSource;
}

function subscribeSceneDepthSource(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSceneDepthSource(): SceneDepthSource | null {
  return React.useSyncExternalStore(subscribeSceneDepthSource, getSceneDepthSource, getSceneDepthSource);
}

// ---------------------------------------------------------------------------
// Camera snapshot store (UE5 #12, unit ue5-12-depth-collision):
// the capture publishes, alongside the depth source, the
// camera matrices the depth was captured with, so a consumer
// can reconstruct world-space surface points from the depth
// texture. The two halves are published back to back from the
// same capture pass, as a pair from the same frame: the depth
// collider (lib/gpgpuDepthCollision.ts) reads them together
// and never mixes a texture with another frame's matrices —
// if the capture mounts later than a consumer in the frame
// order, the pair the consumer reads is simply the previous
// frame's pair, still internally consistent. While a
// deterministic capture job is active the capture holds this
// store null (the lib/prevCameraMatrix.ts discipline), so
// the depth collider never fires inside a deterministic job.
// The store shares the source store's listener set; the
// existing source consumers are unaffected (their value's
// identity rules are unchanged).

export interface SceneDepthCameraSnapshot {
  /** projection * view of the capture camera. */
  viewProjection: THREE.Matrix4;
  /** Inverse of viewProjection (world reconstruction). */
  inverseViewProjection: THREE.Matrix4;
  /** World-space position of the capture camera. */
  cameraPosition: THREE.Vector3;
}

let currentCameraSnapshot: SceneDepthCameraSnapshot | null = null;

export function setSceneDepthCameraSnapshot(next: SceneDepthCameraSnapshot | null): void {
  if (currentCameraSnapshot === next) return;
  currentCameraSnapshot = next;
  for (const listener of listeners) listener();
}

export function getSceneDepthCameraSnapshot(): SceneDepthCameraSnapshot | null {
  return currentCameraSnapshot;
}

export function useSceneDepthCameraSnapshot(): SceneDepthCameraSnapshot | null {
  return React.useSyncExternalStore(subscribeSceneDepthSource, getSceneDepthCameraSnapshot, getSceneDepthCameraSnapshot);
}

// ---------------------------------------------------------------------------
// Particle depth supply (TAA-SPLAT-DEPTH-FIX): the capture's
// re-render only records surfaces whose materials write depth,
// and every particle draw material is depthWrite:false for the
// main render (blended surfaces must not self-occlude there).
// The temporal history's acceptance test, however, consumes
// this depth as the scene's surface depth: in particle-only
// scenes the published texture was uniformly the clear value,
// so the stored view depth carried no per-pixel scene depth at
// all and acceptance could not see the presented surface. The
// Gaussian splat draw therefore marks its object with
// SCENE_DEPTH_PARTICLE_USERDATA, and the capture raises
// depthWrite on the marked materials for its own render only
// (restored immediately after, even on throw), so the published
// depth carries the particle surfaces' per-pixel depth while
// the main render is untouched. A marked material whose
// opacity uniform (uOpacity / uOpacityMul) is exactly 0
// presents nothing this frame and is skipped, so an invisible
// path never writes depth.

export const SCENE_DEPTH_PARTICLE_USERDATA = 'kaloSceneDepthParticle';

export interface SceneDepthMaterialLike {
  depthWrite: boolean;
  uniforms?: Record<string, { value: unknown } | undefined>;
}

export interface SceneDepthNodeLike {
  userData?: Record<string, unknown>;
  material?: SceneDepthMaterialLike | SceneDepthMaterialLike[];
  traverse?: (cb: (obj: SceneDepthNodeLike) => void) => void;
}

function materialPresentsSurface(material: SceneDepthMaterialLike): boolean {
  const uniforms = material.uniforms;
  if (!uniforms) return true;
  for (const key of ['uOpacity', 'uOpacityMul']) {
    const entry = uniforms[key];
    if (entry && typeof entry.value === 'number' && entry.value === 0) return false;
  }
  return true;
}

/** Materials of every object under `root` marked as a particle
 *  depth supplier, deduplicated, invisible (opacity 0) ones
 *  excluded. Structural typing only -- no three.js import -- so
 *  the unit test can drive it with plain fakes. */
export function collectSceneDepthParticleMaterials(root: SceneDepthNodeLike): SceneDepthMaterialLike[] {
  const out: SceneDepthMaterialLike[] = [];
  const seen = new Set<SceneDepthMaterialLike>();
  const visit = (obj: SceneDepthNodeLike) => {
    if (obj.userData && obj.userData[SCENE_DEPTH_PARTICLE_USERDATA]) {
      const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      for (const mat of mats) {
        if (!seen.has(mat) && materialPresentsSurface(mat)) {
          seen.add(mat);
          out.push(mat);
        }
      }
    }
  };
  if (typeof root.traverse === 'function') root.traverse(visit);
  else visit(root);
  return out;
}

/** Runs `fn` with depthWrite raised on every marked particle
 *  material under `root`, restoring each material's previous
 *  value afterwards (including when `fn` throws). */
export function withSceneDepthParticleWrite<T>(root: SceneDepthNodeLike, fn: () => T): T {
  const mats = collectSceneDepthParticleMaterials(root);
  const prev = mats.map((m) => m.depthWrite);
  for (const mat of mats) mat.depthWrite = true;
  try {
    return fn();
  } finally {
    mats.forEach((mat, i) => {
      mat.depthWrite = prev[i];
    });
  }
}
