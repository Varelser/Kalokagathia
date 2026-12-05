// xpbdGoals.ts — goal-based constraint authoring (the
// Kangaroo face of the unification framework; placement
// sheet: solver-unification).
//
// A goal is a target stated as data: {kind, indices, target,
// compliance, groupId?}. Every goal exposes the XPBD pair
// (C, ∇C) and is projected with the shared machinery of
// lib/xpbdConstraints.ts (xpbdAlphaTilde / xpbdDeltaLambda) —
// "projection onto a goal" IS the XPBD projection; this module
// adds no new integration scheme.
//
// Kinds (stage 1):
//   distance — C = |p_i − p_j| − L
//   volume   — C = signedVolume(tet) − V (gradient from the
//              determinant definition)
//   angle    — C = ∠(p_i, p_j, p_k) − θ, vertex at j
//              (analytic gradient, derived below)
//   anchor   — C = |p_i − target| (target is a position)
//
// Stage 1 scope: definitions and evaluation (a CPU projection
// pass over a position array). GPU substep wiring is a later
// stage; nothing here changes any frame behaviour. groupId is
// carried in the definition for the wiring stage's group
// resolution (WP28 groups); evaluation works on explicit
// index tuples.

import { xpbdAlphaTilde, xpbdDeltaLambda } from './xpbdConstraints';

export type XpbdGoalKind = 'distance' | 'volume' | 'angle' | 'anchor' | 'collide';

/** Collider shape for a 'collide' goal (SOLVER-GOAL-COLLIDE). */
export type XpbdGoalShape = 'sphere' | 'plane';

/** True for the inequality goals: their projection applies
 *  only while the constraint is violated (the multiplier is
 *  clamped at zero in every lambda computation). */
export function xpbdGoalIsInequality(goal: XpbdGoal): boolean {
  return goal.kind === 'collide';
}

export interface XpbdGoal {
  id: string;
  kind: XpbdGoalKind;
  /** Particle indices: distance 2, volume 4 (tet), angle 3
   *  (vertex in the middle), anchor 1. */
  indices: number[];
  /** distance: length; volume: volume; angle: radians;
   *  anchor: unused (the target is targetPos). */
  target: number;
  /** Anchor only: the target position. */
  targetPos?: [number, number, number];
  /** XPBD compliance α (>= 0; 0 = rigid). */
  compliance: number;
  /** Optional WP28 group reference for the wiring stage. */
  groupId?: string;
  /** Collider shape, required for kind 'collide'. For
   *  'sphere', targetPos is the centre and target the
   *  radius. For 'plane', targetPos is the unit normal
   *  (normalised at parse) and target the signed offset d
   *  of the plane n·x = d; the free half-space is n·x ≥ d. */
  shape?: XpbdGoalShape;
}

export const XPBD_GOAL_MAX = 512;

/** Stable numeric ids for the goal kinds (the GPU
 *  supply's parameter texture carries these). */
export const XPBD_GOAL_KIND_IDS: Record<XpbdGoalKind, number> = {
  distance: 0,
  volume: 1,
  angle: 2,
  anchor: 3,
  collide: 4,
};

/** The supply kind id for one goal: the collide kind splits
 *  by shape in the supply (4 sphere, 5 plane) because the
 *  GPU form keys its evaluation off this single number. */
export function xpbdGoalSupplyKindId(goal: XpbdGoal): number {
  if (goal.kind === 'collide') return goal.shape === 'plane' ? 5 : 4;
  return xpbdGoalKindId(goal.kind);
}

export function xpbdGoalKindId(kind: XpbdGoalKind): number {
  return XPBD_GOAL_KIND_IDS[kind];
}

const GOAL_INDEX_COUNT: Record<XpbdGoalKind, number> = {
  distance: 2, volume: 4, angle: 3, anchor: 1, collide: 1,
};

export function parseXpbdGoals(data: string | null | undefined): XpbdGoal[] {
  if (!data) return [];
  try {
    const raw = JSON.parse(data) as unknown;
    if (!Array.isArray(raw)) return [];
    const out: XpbdGoal[] = [];
    for (const entry of raw) {
      if (out.length >= XPBD_GOAL_MAX) break;
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.id !== 'string' || e.id.length === 0) continue;
      if (e.kind !== 'distance' && e.kind !== 'volume' && e.kind !== 'angle' && e.kind !== 'anchor' && e.kind !== 'collide') continue;
      const kind = e.kind as XpbdGoalKind;
      if (!Array.isArray(e.indices) || e.indices.length !== GOAL_INDEX_COUNT[kind]) continue;
      if (!e.indices.every((i) => Number.isInteger(i) && (i as number) >= 0)) continue;
      const target = typeof e.target === 'number' && Number.isFinite(e.target) ? e.target : 0;
      const compliance = typeof e.compliance === 'number' && Number.isFinite(e.compliance)
        ? Math.max(0, e.compliance) : 0;
      const goal: XpbdGoal = {
        id: e.id, kind, indices: e.indices as number[], target, compliance,
      };
      if (kind === 'anchor') {
        if (!Array.isArray(e.targetPos) || e.targetPos.length !== 3
          || !e.targetPos.every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
        goal.targetPos = e.targetPos as [number, number, number];
      }
      if (kind === 'collide') {
        if (e.shape !== 'sphere' && e.shape !== 'plane') continue;
        if (!Array.isArray(e.targetPos) || e.targetPos.length !== 3
          || !e.targetPos.every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
        goal.shape = e.shape;
        goal.targetPos = e.targetPos as [number, number, number];
        if (goal.shape === 'plane') {
          // The plane normal is stored unit-length so the
          // CPU twin and the GPU form evaluate the same
          // plane.
          const nl = Math.hypot(goal.targetPos[0], goal.targetPos[1], goal.targetPos[2]);
          if (!(nl > 1e-12)) continue;
          goal.targetPos = [
            goal.targetPos[0] / nl, goal.targetPos[1] / nl, goal.targetPos[2] / nl,
          ];
        }
      }
      if (typeof e.groupId === 'string' && e.groupId.length > 0) goal.groupId = e.groupId;
      if (out.some((g) => g.id === goal.id)) continue;
      out.push(goal);
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeXpbdGoals(goals: readonly XpbdGoal[]): string {
  if (goals.length === 0) return '';
  return JSON.stringify(goals.slice(0, XPBD_GOAL_MAX));
}

type Vec3 = { x: number; y: number; z: number };
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x,
});
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);

export interface XpbdGoalEvaluation {
  /** Constraint value C. */
  c: number;
  /** Gradient ∇C per involved index, aligned with goal.indices. */
  grads: Vec3[];
}

/** Signed volume of the tet (a, b, c, d), in the same
 *  convention as the constitutive unit: det(b−a, c−a, d−a)/6. */
export function tetSignedVolume(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number {
  return dot(sub(b, a), cross(sub(c, a), sub(d, a))) / 6;
}

export function evaluateXpbdGoal(
  goal: XpbdGoal,
  positions: readonly Vec3[],
): XpbdGoalEvaluation | null {
  const p = goal.indices.map((i) => positions[i]);
  if (p.some((v) => !v)) return null;
  switch (goal.kind) {
    case 'distance': {
      const d = sub(p[0], p[1]);
      const l = len(d);
      if (l < 1e-12) return { c: -goal.target, grads: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }] };
      const g = { x: d.x / l, y: d.y / l, z: d.z / l };
      return { c: l - goal.target, grads: [g, { x: -g.x, y: -g.y, z: -g.z }] };
    }
    case 'volume': {
      const [a, b, c, d] = p;
      const v = tetSignedVolume(a, b, c, d);
      // From V = det(b−a, c−a, d−a)/6 (the constitutive
      // unit's convention): ∇_b = ((c−a)×(d−a))/6,
      // ∇_c = ((d−a)×(b−a))/6, ∇_d = ((b−a)×(c−a))/6,
      // ∇_a = −(∇_b + ∇_c + ∇_d).
      const gb = cross(sub(c, a), sub(d, a));
      const gc = cross(sub(d, a), sub(b, a));
      const gd = cross(sub(b, a), sub(c, a));
      const s = 1 / 6;
      const grads = [
        { x: -(gb.x + gc.x + gd.x) * s, y: -(gb.y + gc.y + gd.y) * s, z: -(gb.z + gc.z + gd.z) * s },
        { x: gb.x * s, y: gb.y * s, z: gb.z * s },
        { x: gc.x * s, y: gc.y * s, z: gc.z * s },
        { x: gd.x * s, y: gd.y * s, z: gd.z * s },
      ];
      return { c: v - goal.target, grads };
    }
    case 'angle': {
      // Vertex at p[1]. u = p0 − p1, v = p2 − p1, θ = angle
      // between them. With û, v̂ unit vectors and c = û·v̂:
      // ∇_u θ = −(v̂ − c·û) / (|u|·sinθ), ∇_v θ symmetric,
      // ∇_vertex = −(∇_u + ∇_v). Singular at sinθ = 0.
      const u = sub(p[0], p[1]);
      const v = sub(p[2], p[1]);
      const lu = len(u), lv = len(v);
      if (lu < 1e-12 || lv < 1e-12) return { c: 0, grads: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }] };
      const uh = { x: u.x / lu, y: u.y / lu, z: u.z / lu };
      const vh = { x: v.x / lv, y: v.y / lv, z: v.z / lv };
      const c = Math.max(-1, Math.min(1, dot(uh, vh)));
      const theta = Math.acos(c);
      const sin = Math.sin(theta);
      if (sin < 1e-9) {
        return { c: theta - goal.target, grads: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }] };
      }
      const gu = {
        x: -(vh.x - c * uh.x) / (lu * sin),
        y: -(vh.y - c * uh.y) / (lu * sin),
        z: -(vh.z - c * uh.z) / (lu * sin),
      };
      const gv = {
        x: -(uh.x - c * vh.x) / (lv * sin),
        y: -(uh.y - c * vh.y) / (lv * sin),
        z: -(uh.z - c * vh.z) / (lv * sin),
      };
      const gj = { x: -(gu.x + gv.x), y: -(gu.y + gv.y), z: -(gu.z + gv.z) };
      return { c: theta - goal.target, grads: [gu, gj, gv] };
    }
    case 'anchor': {
      if (!goal.targetPos) return null;
      const t = { x: goal.targetPos[0], y: goal.targetPos[1], z: goal.targetPos[2] };
      const d = sub(p[0], t);
      const l = len(d);
      if (l < 1e-12) return { c: 0, grads: [{ x: 0, y: 0, z: 0 }] };
      return { c: l, grads: [{ x: d.x / l, y: d.y / l, z: d.z / l }] };
    }
    case 'collide': {
      // Inequality: C < 0 while violated, C ≥ 0 while free.
      // The lambda computations clamp at zero, so a free
      // particle is never pulled toward the collider.
      if (!goal.targetPos) return null;
      if (goal.shape === 'plane') {
        const n = { x: goal.targetPos[0], y: goal.targetPos[1], z: goal.targetPos[2] };
        return { c: dot(n, p[0]) - goal.target, grads: [n] };
      }
      const c = { x: goal.targetPos[0], y: goal.targetPos[1], z: goal.targetPos[2] };
      const d = sub(p[0], c);
      const l = len(d);
      if (l < 1e-12) return { c: -goal.target, grads: [{ x: 0, y: 1, z: 0 }] };
      return { c: l - goal.target, grads: [{ x: d.x / l, y: d.y / l, z: d.z / l }] };
    }
  }
}

/**
 * One XPBD projection pass over all goals (sequential,
 * Gauss-Seidel in authoring order). Returns the largest |C|
 * remaining after the pass. Positions are updated in place.
 */
export function applyXpbdGoals(
  goals: readonly XpbdGoal[],
  positions: Vec3[],
  invMasses: readonly number[],
  dtSub: number,
): number {
  let maxResidual = 0;
  for (const goal of goals) {
    const ev = evaluateXpbdGoal(goal, positions);
    if (!ev) continue;
    const alphaTilde = xpbdAlphaTilde(goal.compliance, dtSub);
    let denom = 0;
    for (let k = 0; k < goal.indices.length; k++) {
      const w = invMasses[goal.indices[k]] ?? 0;
      denom += w * dot(ev.grads[k], ev.grads[k]);
    }
    if (denom + alphaTilde <= 0) continue;
    let dLambda = xpbdDeltaLambda(ev.c, 0, alphaTilde, denom);
    if (xpbdGoalIsInequality(goal) && dLambda < 0) dLambda = 0;
    for (let k = 0; k < goal.indices.length; k++) {
      const idx = goal.indices[k];
      const w = invMasses[idx] ?? 0;
      if (w === 0) continue;
      positions[idx] = {
        x: positions[idx].x + w * dLambda * ev.grads[k].x,
        y: positions[idx].y + w * dLambda * ev.grads[k].y,
        z: positions[idx].z + w * dLambda * ev.grads[k].z,
      };
    }
    const after = evaluateXpbdGoal(goal, positions);
    if (after) {
      const res = xpbdGoalIsInequality(goal) ? Math.max(0, -after.c) : Math.abs(after.c);
      maxResidual = Math.max(maxResidual, res);
    }
  }
  return maxResidual;
}
