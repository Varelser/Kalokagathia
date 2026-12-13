/**
 * XPBD goals — GPU supply (UNIFICATION stage 2).
 *
 * Stage 1 (lib/xpbdGoals.ts) authored goals as data —
 * distance / volume / angle / anchor over arbitrary
 * particle indices — with a sequential CPU projection.
 * This module packs them for the GPU substep splice, in
 * the table supplies' discipline:
 *
 *   - the goal texture: one texel per goal, (i0, i1, i2,
 *     i3) particle indices over a fixed 256-wide layout;
 *   - the parameter texture: (target, compliance, kindId,
 *     indexCount); the anchor texture: (targetPos, 0);
 *   - the adjacency texture: per pool texel, up to
 *     maxGoalDegree slots of (goalIndex + 1, cornerSlot)
 *     in the pool-mirroring layout.
 *
 * The GPU form is snapshot-Jacobi (λ pass + apply pass,
 * the other table solvers' discipline), NOT the stage-1
 * sequential order; the twins below are the Jacobi form
 * the shaders carry, over the same evaluateXpbdGoal
 * evaluations, so the behaviour is provable at this layer.
 */
import type { ParticleConfig } from '../types';
import {
  evaluateXpbdGoal,
  parseXpbdGoals,
  xpbdGoalSupplyKindId,
  type XpbdGoal,
  XPBD_GOAL_MAX,
} from './xpbdGoals';
import { generateBindGoals, parseBindConstraints } from './gpgpuBindConstraints';
import {
  xpbdAlphaTilde,
  xpbdDeltaLambda,
  XPBD_JACOBI_RELAXATION,
} from './xpbdConstraints';

/** Goal texture layout width (texels per row). */
export const XPBD_GOAL_TEX_WIDTH = 256;

export function xpbdGoalsLive(config: ParticleConfig): boolean {
  return !!config.gpgpuVellumEnabled
    && config.gpgpuVellumSolverMode === 'xpbd'
    && (parseXpbdGoals(config.gpgpuXpbdGoals).length > 0
      || parseBindConstraints(config.gpgpuBindConstraints).defs.length > 0);
}

export function xpbdGoalsSupplySignature(config: ParticleConfig, texSize: number, bindInputIdentity?: string): string {
  if (!xpbdGoalsLive(config)) return '';
  const text = `${config.gpgpuXpbdGoals ?? ''}\n${config.gpgpuBindConstraints ?? ''}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const base = [texSize, text.length, (h >>> 0).toString(36)].join('|');
  // RULE-BIND-WIRE: while bind definitions exist, the
  // generation inputs' identity joins the signature so a
  // re-bake or a group edit regenerates the supply. With
  // no definitions the string is exactly the stage-1 form.
  if (bindInputIdentity && parseBindConstraints(config.gpgpuBindConstraints).defs.length > 0) {
    return `${base}|b:${bindInputIdentity}`;
  }
  return base;
}

/** The scene-side identity of the bind generation inputs:
 *  the initial-position texture, the bake attribute
 *  texture, and a hash of the group definitions text. */
export function xpbdBindGenerationIdentity(initId: string, bakeId: string, groupsText: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < groupsText.length; i++) {
    h ^= groupsText.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${initId}.${bakeId}.${(h >>> 0).toString(36)}`;
}

/** Widest adjacency texture this supply will allocate.
 *  Same ceiling as the vellum-tet supply
 *  (FIX-R2-S2-TETWIDTH): a texture dimension above the
 *  platform maximum would fail allocation silently, so the
 *  width is decided here, before any buffer exists. */
export const XPBD_GOALS_ADJ_TEX_MAX_WIDTH = 16384;

/** The adjacency texture width for a pool and goal
 *  degree, or null when it would exceed
 *  XPBD_GOALS_ADJ_TEX_MAX_WIDTH. */
export function xpbdGoalsAdjTexWidth(texSize: number, maxGoalDegree: number): number | null {
  const width = Math.max(0, Math.floor(texSize)) * Math.max(1, Math.floor(maxGoalDegree));
  return width <= XPBD_GOALS_ADJ_TEX_MAX_WIDTH ? width : null;
}

export interface XpbdGoalsGpuSupply {
  goals: readonly XpbdGoal[];
  /** Bind candidates the caps turned away during
   *  generation / merging (RULE-BIND; 0 without binds). */
  bindCapped: number;
  goalCount: number;
  maxGoalDegree: number;
  goalData: Float32Array;
  paramData: Float32Array;
  anchorData: Float32Array;
  goalTexWidth: number;
  goalTexHeight: number;
  adjData: Float32Array;
  adjTexWidth: number;
  adjTexHeight: number;
  invMassData: Float32Array;
}

/** The scene-supplied inputs bind generation needs
 *  (RULE-BIND): the pool's initial positions (RGBA) and
 *  the group membership over the initial state. */
export interface XpbdBindGenerationInput {
  positions: ArrayLike<number>;
  membersByGroup: ReadonlyMap<string, readonly number[]>;
}

export function buildXpbdGoalsGpuSupply(
  config: ParticleConfig,
  texSize: number,
  bindInput?: XpbdBindGenerationInput,
): XpbdGoalsGpuSupply | null {
  if (!xpbdGoalsLive(config)) return null;
  const authored = parseXpbdGoals(config.gpgpuXpbdGoals);
  // RULE-BIND: generated distance goals merge after the
  // authored ones; the supply cap counts the overflow.
  let bindCapped = 0;
  let generated: XpbdGoal[] = [];
  if (bindInput) {
    const { defs } = parseBindConstraints(config.gpgpuBindConstraints);
    if (defs.length > 0) {
      const gen = generateBindGoals(defs, bindInput.membersByGroup, bindInput.positions, texSize * texSize);
      generated = gen.goals;
      bindCapped = gen.capped;
    }
  }
  const merged = [...authored, ...generated];
  if (merged.length > XPBD_GOAL_MAX) bindCapped += merged.length - XPBD_GOAL_MAX;
  const goals = merged.slice(0, XPBD_GOAL_MAX);
  if (goals.length === 0) return null;
  const poolCount = texSize * texSize;
  // A goal referencing a texel outside the pool can never
  // be addressed by the passes — reject the whole supply
  // rather than truncating silently (the mesh rule).
  for (const goal of goals) {
    for (const idx of goal.indices) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= poolCount) return null;
    }
  }
  const goalTexWidth = XPBD_GOAL_TEX_WIDTH;
  const goalTexHeight = Math.max(1, Math.ceil(goals.length / goalTexWidth));
  const goalData = new Float32Array(goalTexWidth * goalTexHeight * 4);
  const paramData = new Float32Array(goalTexWidth * goalTexHeight * 4);
  const anchorData = new Float32Array(goalTexWidth * goalTexHeight * 4);
  goals.forEach((goal, gi) => {
    for (let k = 0; k < 4; k++) goalData[gi * 4 + k] = goal.indices[k] ?? 0;
    paramData[gi * 4] = goal.target;
    paramData[gi * 4 + 1] = goal.compliance;
    paramData[gi * 4 + 2] = xpbdGoalSupplyKindId(goal);
    paramData[gi * 4 + 3] = goal.indices.length;
    if (goal.targetPos) {
      anchorData[gi * 4] = goal.targetPos[0];
      anchorData[gi * 4 + 1] = goal.targetPos[1];
      anchorData[gi * 4 + 2] = goal.targetPos[2];
    }
  });

  // Adjacency in the pool-mirroring layout.
  const degree = new Int32Array(poolCount);
  for (const goal of goals) for (const idx of goal.indices) degree[idx] += 1;
  let maxGoalDegree = 0;
  for (let i = 0; i < poolCount; i++) maxGoalDegree = Math.max(maxGoalDegree, degree[i]);
  const adjTexWidth = xpbdGoalsAdjTexWidth(texSize, maxGoalDegree);
  if (adjTexWidth === null) return null;
  const adjTexHeight = texSize;
  const adjData = new Float32Array(adjTexWidth * adjTexHeight * 4);
  const cursor = new Int32Array(poolCount);
  goals.forEach((goal, gi) => {
    goal.indices.forEach((idx, corner) => {
      const slot = cursor[idx]++;
      const x = (idx % texSize) + slot * texSize;
      const y = Math.floor(idx / texSize);
      const o = (y * adjTexWidth + x) * 4;
      adjData[o] = gi + 1;
      adjData[o + 1] = corner;
    });
  });

  // The fallback inverse masses (all live). The scene
  // prefers the tet / mesh supplies' texture when one
  // stands, so dormant texels stay dormant.
  const invMassData = new Float32Array(poolCount * 4);
  for (let i = 0; i < poolCount; i++) invMassData[i * 4] = 1;

  return {
    goals,
    bindCapped,
    goalCount: goals.length,
    maxGoalDegree,
    goalData,
    paramData,
    anchorData,
    goalTexWidth,
    goalTexHeight,
    adjData,
    adjTexWidth,
    adjTexHeight,
    invMassData,
  };
}

// ---------------------------------------------------------------------------
// Jacobi twins of the GPU passes (the verification route).
// ---------------------------------------------------------------------------

/** λ pass twin: one Δλ per goal from the position snapshot. */
export function simulateXpbdGoalsLambdaPass(args: {
  goals: readonly XpbdGoal[];
  /** Flat xyz positions over the pool. */
  pos: ArrayLike<number>;
  invMass: ArrayLike<number>;
  dtSub: number;
}): Float32Array {
  const out = new Float32Array(args.goals.length);
  const vec = (i: number) => ({
    x: args.pos[i * 3],
    y: args.pos[i * 3 + 1],
    z: args.pos[i * 3 + 2],
  });
  args.goals.forEach((goal, gi) => {
    const positions: { x: number; y: number; z: number }[] = [];
    for (const idx of goal.indices) positions[idx] = vec(idx);
    const ev = evaluateXpbdGoal(goal, positions);
    if (!ev) return;
    const alphaTilde = xpbdAlphaTilde(goal.compliance, args.dtSub);
    let denom = 0;
    for (let k = 0; k < goal.indices.length; k++) {
      const w = args.invMass[goal.indices[k]] ?? 0;
      const g = ev.grads[k];
      denom += w * (g.x * g.x + g.y * g.y + g.z * g.z);
    }
    if (denom + alphaTilde <= 0) return;
    const dl = xpbdDeltaLambda(ev.c, 0, alphaTilde, denom);
    out[gi] = goal.kind === 'collide' && dl < 0 ? 0 : dl;
  });
  return out;
}

/** Apply pass twin: Jacobi corrections + relaxation. */
export function simulateXpbdGoalsApplyPass(args: {
  goals: readonly XpbdGoal[];
  lambdas: ArrayLike<number>;
  pos: ArrayLike<number>;
  invMass: ArrayLike<number>;
}): Float32Array {
  const out = new Float32Array(args.pos.length);
  for (let i = 0; i < args.pos.length; i++) out[i] = args.pos[i];
  const delta = new Float32Array(args.pos.length);
  const vec = (i: number) => ({
    x: args.pos[i * 3],
    y: args.pos[i * 3 + 1],
    z: args.pos[i * 3 + 2],
  });
  args.goals.forEach((goal, gi) => {
    const lambda = args.lambdas[gi];
    if (lambda === 0) return;
    const positions: { x: number; y: number; z: number }[] = [];
    for (const idx of goal.indices) positions[idx] = vec(idx);
    const ev = evaluateXpbdGoal(goal, positions);
    if (!ev) return;
    goal.indices.forEach((idx, k) => {
      const w = args.invMass[idx] ?? 0;
      if (w === 0) return;
      delta[idx * 3] += w * lambda * ev.grads[k].x;
      delta[idx * 3 + 1] += w * lambda * ev.grads[k].y;
      delta[idx * 3 + 2] += w * lambda * ev.grads[k].z;
    });
  });
  for (let i = 0; i < out.length; i++) out[i] += delta[i] * XPBD_JACOBI_RELAXATION;
  return out;
}
