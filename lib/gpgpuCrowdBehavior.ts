import { dmHash11 } from './gpgpuRandom';
import {
  visionSees,
  pursueCoefficient,
  evadeCoefficient,
  type ParticleLifeBehaviorOptions,
  type Vec3Like,
} from './particleLifeBehavior';
import { evaluateGpgpuGroup, parseGpgpuGroups, type GpgpuGroupDef } from './gpgpuGroups';

/**
 * Crowd authoring unit 2 (behaviour generalisation): the
 * pinned target-selection semantics, the authorable state
 * definitions with their transition table, the group
 * behaviour reference, and the individual-variation
 * placement.
 *
 * TARGET SELECTION, pinned (the semantics this unit
 * fixes): for the pursue role, the candidates are the
 * visible neighbours of the prey species; for the evade
 * role, of the predator species (the cyclic chain in
 * lib/particleLifeBehavior.ts). "Visible" is visionSees:
 * within the vision range (or the interaction radius as
 * the fallback) and inside the vision cone around the
 * velocity (the cone is skipped for a stationary particle
 * or a full-circle angle). THE TARGET IS THE NEAREST
 * visible candidate; ties break by the lower index. This
 * selection is distinct from the force law: the behaviour
 * force still aggregates every visible candidate with the
 * triangular band weight (particleLifeBehaviorForce) —
 * the selection names the primary target for state and
 * reporting purposes, it does not change the force.
 *
 * STATES: the definition is an entity key: a list of
 * named states (each carrying pursue / evade / meander
 * strengths) and a transition table. A transition's
 * condition reads a named metric supplied by the caller
 * (the WP28 condition side supplies the metrics; this
 * unit owns the state side and never invents conditions).
 * Evaluation is deterministic: transitions are tried in
 * authoring order, the first match wins. The DEFAULT
 * definition below carries the three legacy modes with
 * no transitions, so an empty key behaves exactly as the
 * fixed legacy set did.
 */

export type CrowdBehaviorRole = 'pursue' | 'evade';

export function selectBehaviorTarget(
  self: { pos: Vec3Like; vel: Vec3Like; species: number },
  others: ReadonlyArray<{ pos: Vec3Like; species: number }>,
  speciesCount: number,
  radius: number,
  opts: ParticleLifeBehaviorOptions,
  role: CrowdBehaviorRole,
): number {
  const plRadius = Math.max(1, radius);
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < others.length; i++) {
    const other = others[i];
    const coefficient = role === 'pursue'
      ? pursueCoefficient(self.species, other.species, speciesCount)
      : evadeCoefficient(self.species, other.species, speciesCount);
    if (coefficient === 0) continue;
    const diff = {
      x: other.pos.x - self.pos.x,
      y: other.pos.y - self.pos.y,
      z: other.pos.z - self.pos.z,
    };
    const d = Math.hypot(diff.x, diff.y, diff.z);
    if (!(d > 0.001) || d >= plRadius) continue;
    if (!visionSees(diff, self.vel, opts.visionRange, opts.visionAngleDeg, plRadius)) continue;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

// ── State definitions ──────────────────────────────────

export interface CrowdStateDef {
  name: string;
  pursue: number;
  evade: number;
  meander: number;
}

export type CrowdTransitionOp = '>' | '>=' | '<' | '<=' | '==';

export interface CrowdTransitionDef {
  from: string;
  to: string;
  metric: string;
  op: CrowdTransitionOp;
  value: number;
}

export interface CrowdBehaviorDefinition {
  states: CrowdStateDef[];
  transitions: CrowdTransitionDef[];
}

export const CROWD_STATES_MAX_STATES = 16;
export const CROWD_STATES_MAX_TRANSITIONS = 64;

/** The legacy fixed set as a definition: the three modes,
 *  no transitions. An empty entity key resolves to this. */
export const DEFAULT_CROWD_BEHAVIOR: CrowdBehaviorDefinition = {
  states: [
    { name: 'wander', pursue: 0, evade: 0, meander: 1 },
    { name: 'pursue', pursue: 1, evade: 0, meander: 0 },
    { name: 'evade', pursue: 0, evade: 1, meander: 0 },
  ],
  transitions: [],
};

const clampStrength = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(4, Math.max(0, n)) : 0;
};

const OPS: ReadonlyArray<CrowdTransitionOp> = ['>', '>=', '<', '<=', '=='];

/** Tolerant parse of the states entity key. '' or a
 *  malformed payload resolves to the default definition
 *  (a copy), so the legacy behaviour is the floor. */
export function parseCrowdBehavior(data: string | null | undefined): CrowdBehaviorDefinition {
  const fallback = (): CrowdBehaviorDefinition => ({
    states: DEFAULT_CROWD_BEHAVIOR.states.map((s) => ({ ...s })),
    transitions: [],
  });
  if (!data) return fallback();
  let parsed: unknown;
  try { parsed = JSON.parse(data); } catch { return fallback(); }
  if (!parsed || typeof parsed !== 'object') return fallback();
  const root = parsed as Record<string, unknown>;
  if (!Array.isArray(root.states)) return fallback();
  const states: CrowdStateDef[] = [];
  const names = new Set<string>();
  for (const raw of root.states) {
    if (states.length >= CROWD_STATES_MAX_STATES) break;
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Record<string, unknown>;
    if (typeof s.name !== 'string' || s.name.length === 0 || names.has(s.name)) continue;
    names.add(s.name);
    states.push({
      name: s.name.slice(0, 40),
      pursue: clampStrength(s.pursue),
      evade: clampStrength(s.evade),
      meander: clampStrength(s.meander),
    });
  }
  if (states.length === 0) return fallback();
  const transitions: CrowdTransitionDef[] = [];
  if (Array.isArray(root.transitions)) {
    for (const raw of root.transitions) {
      if (transitions.length >= CROWD_STATES_MAX_TRANSITIONS) break;
      if (!raw || typeof raw !== 'object') continue;
      const t = raw as Record<string, unknown>;
      if (typeof t.from !== 'string' || typeof t.to !== 'string' || typeof t.metric !== 'string') continue;
      if (t.from !== '*' && !names.has(t.from)) continue;
      if (!names.has(t.to)) continue;
      if (!OPS.includes(t.op as CrowdTransitionOp)) continue;
      const value = typeof t.value === 'number' ? t.value : Number(t.value);
      if (!Number.isFinite(value)) continue;
      transitions.push({ from: t.from, to: t.to, metric: t.metric.slice(0, 40), op: t.op as CrowdTransitionOp, value });
    }
  }
  return { states, transitions };
}

export function serializeCrowdBehavior(definition: CrowdBehaviorDefinition): string {
  return JSON.stringify(definition);
}

/** The behaviour strengths of one state, or null. */
export function resolveCrowdState(
  definition: CrowdBehaviorDefinition,
  stateName: string,
): CrowdStateDef | null {
  return definition.states.find((s) => s.name === stateName) ?? null;
}

/**
 * One transition step: the first transition (in authoring
 * order) whose source matches the current state (or '*')
 * and whose condition holds against the supplied metrics
 * decides the next state. A metric the caller did not
 * supply never fires its transition.
 */
export function evaluateCrowdTransition(
  definition: CrowdBehaviorDefinition,
  currentState: string,
  metrics: Readonly<Record<string, number>>,
): string {
  for (const t of definition.transitions) {
    if (t.from !== '*' && t.from !== currentState) continue;
    const metric = metrics[t.metric];
    if (typeof metric !== 'number' || !Number.isFinite(metric)) continue;
    const holds = t.op === '>' ? metric > t.value
      : t.op === '>=' ? metric >= t.value
      : t.op === '<' ? metric < t.value
      : t.op === '<=' ? metric <= t.value
      : metric === t.value;
    if (holds) return t.to;
  }
  return currentState;
}

/** The behaviour state a group assigns to its members
 *  (the reference on the group definition), or null. */
export function crowdStateForGroup(
  groups: ReadonlyArray<GpgpuGroupDef>,
  groupId: string,
): string | null {
  const group = groups.find((g) => g.id === groupId);
  return group?.behaviorState ?? null;
}

/**
 * Individual variation: a deterministic per-particle
 * factor in [1 - variation, 1 + variation] for behaviour
 * strengths. variation = 0 (the default) is exactly 1 for
 * every particle — no variation, the legacy behaviour.
 */
export function crowdVariationFactor(index: number, variation: number): number {
  const v = Number.isFinite(variation) ? Math.min(1, Math.max(0, variation)) : 0;
  if (v === 0) return 1;
  const h = dmHash11((index + 17.17) * 3.71 + 17.17);
  return 1 + v * (h * 2 - 1);
}

// ── Live supply (stage 2) ──────────────────────────────
//
// The per-particle multipliers the velocity pass consumes:
// (pursue, evade, meander) scales for the particle-life
// behaviour terms. A particle's current state is the one
// its group assignment names (transitions need caller-
// supplied metrics — the WP28 condition side — and never
// fire without them, so the assigned state stands). An
// unassigned particle keeps multipliers (1, 1, 1): the
// global behaviour terms reach it exactly as before, so
// authoring a definition alone changes nothing. Every
// multiplier carries the individual-variation factor.

/** The config slice the supply reads. */
export interface CrowdBehaviorSupplyConfig {
  gpgpuCrowdStates?: string;
  gpgpuCrowdVariation?: number;
  gpgpuGroupsData?: string;
}

/** The group assignments that resolve: group id → state,
 *  in authoring order. */
export function crowdBehaviorAssignments(
  config: CrowdBehaviorSupplyConfig,
): Array<{ groupId: string; state: CrowdStateDef }> {
  const definition = parseCrowdBehavior(config.gpgpuCrowdStates);
  const groups = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
  const out: Array<{ groupId: string; state: CrowdStateDef }> = [];
  for (const group of groups) {
    if (!group.behaviorState) continue;
    const state = resolveCrowdState(definition, group.behaviorState);
    if (state) out.push({ groupId: group.id, state });
  }
  return out;
}

/**
 * Whether the live supply stands at all: individual
 * variation above zero, or at least one group assignment
 * that resolves. Otherwise the frame is the legacy one
 * and no supply is built.
 */
export function crowdBehaviorSupplyStands(config: CrowdBehaviorSupplyConfig): boolean {
  const variation = Number.isFinite(config.gpgpuCrowdVariation) ? Math.max(0, config.gpgpuCrowdVariation ?? 0) : 0;
  if (variation > 0) return true;
  return crowdBehaviorAssignments(config).length > 0;
}

/**
 * The multiplier bake over the attribute data (RGBA
 * interleaved, `count` particles): the first assignment
 * (authoring order) whose membership covers the particle
 * decides its state; membership uses the shared group
 * evaluator, so it agrees with every other group consumer.
 * Returns null when the supply does not stand.
 */
export function buildCrowdBehaviorMultipliers(
  config: CrowdBehaviorSupplyConfig,
  attrData: Float32Array,
  count: number,
): Float32Array | null {
  if (!crowdBehaviorSupplyStands(config)) return null;
  const variation = Number.isFinite(config.gpgpuCrowdVariation) ? Math.max(0, config.gpgpuCrowdVariation ?? 0) : 0;
  const groups = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
  const assignments = crowdBehaviorAssignments(config);
  const memberships = assignments.map((a) => evaluateGpgpuGroup(groups, a.groupId, attrData, count));
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    let r = 1, g = 1, b = 1;
    for (let k = 0; k < assignments.length; k++) {
      const membership = memberships[k];
      if (membership && membership[i] === 1) {
        r = assignments[k].state.pursue;
        g = assignments[k].state.evade;
        b = assignments[k].state.meander;
        break;
      }
    }
    const factor = crowdVariationFactor(i, variation);
    out[i * 4] = r * factor;
    out[i * 4 + 1] = g * factor;
    out[i * 4 + 2] = b * factor;
    out[i * 4 + 3] = 1;
  }
  return out;
}
