// Aux full-emitter placement (U3-6b).
//
// Design: kalokagathia-pro/expanded-ruler/design-u3-6-parent-child-
// 20261220.md §5-3 / §6 (U3-6b row) and the confirmed design points
// D1-D8 (design-materials-u3-6b-20261221.md appendices).
//
// A spawn element is a FULL emitter, not just a mode: a child born
// at one of its levels is placed by the element's own law — its
// shape sampled in its local frame, composed by its effective
// transform (scale -> rot -> pos, the item 3-2 order), then
// expressed in the PARENT particle's local frame and added to the
// parent's position. The parent frame is D3: local +Y is the
// parent's frame-start velocity direction, built with the Aux
// disc basis law (helper |axis.y| < 0.9 ? (0,1,0) : (1,0,0),
// bu = normalize(cross(axis, helper)), bv = cross(axis, bu),
// X = bv / Y = axis / Z = bu — right-handed). At or below the
// 0.001 speed threshold (NaN included: `pl > 0.001` is false for
// NaN) the fixed world basis stands.
//
// The element transform touches PLACEMENT ONLY (D5): the child's
// initial velocity is the stock Aux event law, never scaled or
// rotated by the element — the GLSL placement text in
// components/gpgpuShaderAux.ts (AUX_PLACE_GLSL) mirrors the twin
// below term for term and carries no velocity input.
//
// Point equivalence (D6): an element whose EFFECTIVE form has
// scale == 0 and pos == (0,0,0) places every child exactly on
// the parent, indistinguishable from the legacy point spawn —
// while EVERY spawn element of a level set is point-equivalent
// the placement variant is not assembled at all (item 15: the
// assembled shaders stay byte-identical to U3-6a).
//
// The `from` filter (D1 / D2): a spawn element whose `from`
// names a BIRTH element watches only the main particles born
// from that element. Membership is the birth-time assignment,
// carried as DATA (the birth tag, D7: rewritten on every birth
// path — bake, respawn, state-frame restore — and transported
// with the position texture's ping-pong discipline), never a
// GLSL re-evaluation of the assignment hash. This module holds
// the CPU side of that contract: the plan's per-level filter
// index and the predicates the shader-variant selection reads.

import type { ParticleConfig } from '../types';
import {
  resolveAuxLevelPlan,
  type AuxLevelPlanConfig,
} from './auxChain';
import { sampleEmitShape, EMIT_SHAPE_IDS, type EmitLightPos } from './gpgpuEmitShapes';
import { applyEmitterTransform, emitterRotScaleElements } from './gpgpuEmitter';
import {
  effectiveEmitterElement,
  emitterElementToDef,
  parseEmitterList,
  type EmitterListConfigSlice,
  type GpgpuEmitterListElement,
} from './gpgpuEmitterList';
import { resolveLightUnit } from './gpgpuLightUnits';

export type AuxFullPlacementConfig = AuxLevelPlanConfig & EmitterListConfigSlice;

type Vec3 = readonly [number, number, number];

function cross(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/** The placement basis: columns X = bv, Y = axis, Z = bu (D3). */
export interface AuxPlacementBasis {
  x: [number, number, number];
  y: [number, number, number];
  z: [number, number, number];
}

const WORLD_BASIS: AuxPlacementBasis = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/**
 * Twin of the GLSL placement basis in AUX_PLACE_GLSL
 * (components/gpgpuShaderAux.ts), which is the Aux disc basis
 * of auxEmitVelocity (lib/auxEmit.ts) under the D3 assignment.
 * `pl > 0.001` mirrors the GLSL form exactly, so a NaN length
 * falls to the fixed world basis, as does any sub-threshold
 * or zero velocity.
 */
export function auxFullPlacementBasis(parentVel: Vec3): AuxPlacementBasis {
  const pl = Math.hypot(parentVel[0], parentVel[1], parentVel[2]);
  if (pl > 0.001) {
    const axis: [number, number, number] = [parentVel[0] / pl, parentVel[1] / pl, parentVel[2] / pl];
    const helper: [number, number, number] = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const buRaw = cross(axis, helper);
    const buLen = Math.hypot(buRaw[0], buRaw[1], buRaw[2]);
    const bu: [number, number, number] = [buRaw[0] / buLen, buRaw[1] / buLen, buRaw[2] / buLen];
    const bv = cross(axis, bu);
    return { x: bv, y: axis, z: bu };
  }
  return WORLD_BASIS;
}

/**
 * The full placement of one child (item 3-2 order):
 *   local sample (the element's shape law, fed the four draws
 *   in the canonical d.x..d.w order of kaloEmitShapePos)
 *   -> element scale -> element rot -> element pos
 *      (applyEmitterTransform over the effective element)
 *   -> parent basis -> parent position.
 * A pure function of the birth frame's parent state (fixed
 * point 5): an already-born child is never re-placed — later
 * parent motion enters only through later births.
 */
export function auxFullPlacementPosition(args: {
  parentPos: Vec3;
  parentVel: Vec3;
  /** The EFFECTIVE element (hierarchy folded) doing the spawning. */
  element: GpgpuEmitterListElement;
  /** The four shape draws, in kaloEmitShapePos order. */
  draws: readonly [number, number, number, number];
  radius: number;
  lightPos?: EmitLightPos | null;
}): [number, number, number] {
  const { parentPos, parentVel, element, draws, radius } = args;
  let di = 0;
  const sample = sampleEmitShape(element.shape, () => draws[di++], radius, args.lightPos ?? null);
  const transform = emitterElementToDef(element).transform;
  const placed = applyEmitterTransform(transform, sample[0], sample[1], sample[2]);
  const b = auxFullPlacementBasis(parentVel);
  return [
    parentPos[0] + b.x[0] * placed[0] + b.y[0] * placed[1] + b.z[0] * placed[2],
    parentPos[1] + b.x[1] * placed[0] + b.y[1] * placed[1] + b.z[1] * placed[2],
    parentPos[2] + b.x[2] * placed[0] + b.y[2] * placed[1] + b.z[2] * placed[2],
  ];
}

/**
 * Point equivalence (D6): the element's EFFECTIVE scale is 0
 * and its effective pos is exactly (0,0,0) — the single form
 * whose placement is the parent's position itself. Judged on
 * the effective element (hierarchy folded), never the authored
 * values: a parent's fold can create or destroy the form.
 */
export function auxSpawnElementPointEquivalent(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
  index: number,
): boolean {
  const eff = effectiveEmitterElement(elements, index);
  return eff.scale === 0 && eff.pos[0] === 0 && eff.pos[1] === 0 && eff.pos[2] === 0;
}

function planElements(config: Pick<ParticleConfig, 'gpgpuEmitters'>): GpgpuEmitterListElement[] {
  return parseEmitterList(config.gpgpuEmitters ?? '');
}

/** Level 1 carries the placement variant while its spawn
 *  element exists and is not point-equivalent (item 15). */
export function auxFullPlacementLevel1Active(config: AuxFullPlacementConfig): boolean {
  const plan = resolveAuxLevelPlan(config);
  const src = plan.sources.find((s) => s.level === 1);
  if (!src) return false;
  return !auxSpawnElementPointEquivalent(planElements(config), src.elementIndex);
}

/** The shared chain pair carries the placement variant while
 *  ANY active chain level's spawn element is not
 *  point-equivalent; a point-equivalent level inside the
 *  variant still lands exactly on its parent (T12). */
export function auxFullPlacementChainActive(config: AuxFullPlacementConfig): boolean {
  const plan = resolveAuxLevelPlan(config);
  const elements = planElements(config);
  return plan.sources.some((s) => s.level >= 2 && !auxSpawnElementPointEquivalent(elements, s.elementIndex));
}

/**
 * The level-1 birth filter (E1 / E3): the birth-element rank
 * (index into the resolved birth list — the tag value space of
 * emitterAssignmentValues / emitterIndexForIndex) that level
 * 1's spawn element named with `from`, or -1 while level 1 has
 * no birth source.
 */
export function auxLevel1FromBirth(config: AuxFullPlacementConfig): number {
  const plan = resolveAuxLevelPlan(config);
  const src = plan.sources.find((s) => s.level === 1);
  return src?.fromBirthIndex ?? -1;
}

/** Level 1 carries the from-filter variant while its spawn
 *  element names a birth element (independent of placement:
 *  a from-only point element adds the filter alone, T7). */
export function auxFromFilterLevel1Active(config: AuxFullPlacementConfig): boolean {
  return auxLevel1FromBirth(config) >= 0;
}

/** The per-level placement supply the passes bind as uniforms:
 *  the level spawn element's effective shape / pos / rot*scale
 *  (column-major, emitterRotScaleElements) and its resolved
 *  light position (the 'light' shape's centre). Null while the
 *  plan has no such level. */
export interface AuxLevelPlacement {
  shapeId: number;
  pos: [number, number, number];
  /** Column-major rot*scale, 9 elements. */
  rotScale: number[];
  lightPos: EmitLightPos;
}

export function auxLevelPlacement(
  config: AuxFullPlacementConfig,
  level: 1 | 2 | 3,
): AuxLevelPlacement | null {
  const plan = resolveAuxLevelPlan(config);
  const src = plan.sources.find((s) => s.level === level);
  if (!src) return null;
  const elements = planElements(config);
  const eff = effectiveEmitterElement(elements, src.elementIndex);
  const def = emitterElementToDef(eff);
  return {
    shapeId: EMIT_SHAPE_IDS[eff.shape],
    pos: [eff.pos[0], eff.pos[1], eff.pos[2]],
    rotScale: emitterRotScaleElements(def.transform),
    lightPos: resolveLightUnit(config, eff.lightUnit).pos,
  };
}

/** Birth-tag transport cost (D7): two main-pool-sized RGBA32F
 *  targets (ping-pong) at 16 bytes per texel. The Aux texture
 *  size itself is untouched (item 18). */
export function auxBirthTagBytes(texSize: number): number {
  const size = Math.max(0, Math.floor(texSize));
  return 2 * size * size * 16;
}
