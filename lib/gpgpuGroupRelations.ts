/**
 * Group relations (unit BLACKBOX-RELATIONS part 2,
 * TP §1-06 / XP §4-20): declared relations between two
 * named groups, held in the `gpgpuGroupRelations` entity
 * key ('' = no relations = legacy behaviour everywhere).
 *
 * The general grammar holds the declaration and the
 * resolution mouth only; the physics stays in the houses
 * that already own it (the placement sheet's rule):
 *
 *  - 'predation' resolves toward the predation house
 *    (lib/gpgpuPredation.ts). That house resolves species
 *    indices, not named groups, so a declared pair is
 *    reported in the house's terms and is NOT fed into
 *    its resolution — the house itself is unchanged.
 *  - 'pursue' / 'evade' resolve toward the crowd
 *    behaviour house (lib/gpgpuCrowdBehavior.ts), whose
 *    roles are pursue / evade between behaviour states.
 *    A group reaches that house through the behaviour
 *    state it assigns (GpgpuGroupDef.behaviorState), so
 *    the resolution mouth returns the state pair.
 *  - 'exclude' has no house today: declaration and
 *    resolution only.
 *  - 'attract' / 'repel' / 'collide' resolve toward the
 *    group force house (lib/gpgpuGroupForce.ts, unit
 *    U2-2). A group reaches that house through the
 *    Particle Life species it assigns
 *    (GpgpuGroupDef.particleLifeSpecies), so the
 *    resolution mouth returns the species pair for
 *    every relation.
 *
 * Relations naming unknown groups, self-relations, and
 * exact duplicates drop at resolution.
 */

import type { GpgpuGroupDef } from './gpgpuGroups';

export type GroupRelationKind = 'predation' | 'pursue' | 'evade' | 'exclude' | 'attract' | 'repel' | 'collide';

export interface GroupRelationDef {
  /** Source group id (the actor side: predator / pursuer). */
  from: string;
  /** Target group id. */
  to: string;
  kind: GroupRelationKind;
  /** Force-house terms (unit U2-2): the declared strength
   *  of an attract / repel relation, in the Particle Life
   *  matrix range [-1, 1]. Absent = full strength (1).
   *  Ignored by the other kinds. */
  weight?: number;
}

export const GROUP_RELATION_KINDS: readonly GroupRelationKind[] = ['predation', 'pursue', 'evade', 'exclude', 'attract', 'repel', 'collide'];
export const GROUP_RELATIONS_MAX = 64;
export const GROUP_RELATIONS_MAX_CHARS = 100_000;

export type GroupRelationHouse = 'predation' | 'crowd' | 'force' | 'none';

/** The house each kind resolves toward. */
export const GROUP_RELATION_HOUSES: Readonly<Record<GroupRelationKind, GroupRelationHouse>> = {
  predation: 'predation',
  pursue: 'crowd',
  evade: 'crowd',
  exclude: 'none',
  attract: 'force',
  repel: 'force',
  collide: 'force',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseGroupRelations(data: string | null | undefined): GroupRelationDef[] {
  if (typeof data !== 'string' || data.length === 0) return [];
  if (data.length > GROUP_RELATIONS_MAX_CHARS) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: GroupRelationDef[] = [];
  for (const raw of parsed) {
    if (out.length >= GROUP_RELATIONS_MAX) break;
    if (!isRecord(raw)) continue;
    if (typeof raw.from !== 'string' || typeof raw.to !== 'string') continue;
    if (!GROUP_RELATION_KINDS.includes(raw.kind as GroupRelationKind)) continue;
    const entry: GroupRelationDef = { from: raw.from, to: raw.to, kind: raw.kind as GroupRelationKind };
    if (typeof raw.weight === 'number' && Number.isFinite(raw.weight)) {
      entry.weight = Math.max(-1, Math.min(1, raw.weight));
    }
    out.push(entry);
  }
  return out;
}

export function serializeGroupRelations(relations: readonly GroupRelationDef[] | null | undefined): string {
  if (!relations || relations.length === 0) return '';
  const valid = parseGroupRelations(JSON.stringify(relations));
  if (valid.length === 0) return '';
  const text = JSON.stringify(valid);
  return text.length > GROUP_RELATIONS_MAX_CHARS ? '' : text;
}

export interface ResolvedGroupRelation extends GroupRelationDef {
  fromName: string;
  toName: string;
  house: GroupRelationHouse;
  /** Crowd-house terms: the behaviour states the two
   *  groups assign, when the kind resolves to the crowd
   *  house and both groups assign one. Null otherwise. */
  fromState: string | null;
  toState: string | null;
  /** Force-house terms (unit U2-2): the Particle Life
   *  species the two groups assign, reported for every
   *  relation (the force house consumes the pair; the
   *  other houses ignore it). Null when a group assigns
   *  no species. */
  fromSpecies: number | null;
  toSpecies: number | null;
}

/**
 * The resolution mouth: validate the declarations against
 * the group definitions and describe each surviving
 * relation in its house's terms. Unknown groups,
 * self-relations and duplicates drop.
 */
export function resolveGroupRelations(
  data: string | null | undefined,
  groupDefs: readonly GpgpuGroupDef[],
): ResolvedGroupRelation[] {
  const byId = new Map(groupDefs.map((d) => [d.id, d] as const));
  const seen = new Set<string>();
  const out: ResolvedGroupRelation[] = [];
  for (const relation of parseGroupRelations(data)) {
    if (relation.from === relation.to) continue;
    const from = byId.get(relation.from);
    const to = byId.get(relation.to);
    if (!from || !to) continue;
    const key = `${relation.from}${relation.to}${relation.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const house = GROUP_RELATION_HOUSES[relation.kind];
    out.push({
      ...relation,
      fromName: from.name,
      toName: to.name,
      house,
      fromState: house === 'crowd' ? (from.behaviorState ?? null) : null,
      toState: house === 'crowd' ? (to.behaviorState ?? null) : null,
      fromSpecies: from.particleLifeSpecies ?? null,
      toSpecies: to.particleLifeSpecies ?? null,
    });
  }
  return out;
}
