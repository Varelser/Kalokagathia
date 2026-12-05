// solverFamilyRegistry.ts — the common registry of solver
// families (the Nucleus face of the unification framework;
// placement sheet: solver-unification).
//
// A family is registered as data: which constraint kinds it
// solves, over which particle sets. A profile names a set of
// families to run as one framework. Stage 1 scope: the
// registry, the built-in profiles and profile validation —
// unified execution (actually switching families under one
// profile) is stage 2, designed together with the coupling
// (WP20) placement. The selected profile key defaults to
// empty = the legacy per-family execution, bit-identical.

export interface SolverFamilyDef {
  id: string;
  label: string;
  /** Constraint kinds this family solves (XPBD kind names and
   *  goal kinds from lib/xpbdGoals.ts). */
  constraintKinds: readonly string[];
  summary: string;
}

export const SOLVER_FAMILIES: readonly SolverFamilyDef[] = [
  {
    id: 'vellum-mesh',
    label: 'Vellum Mesh (cloth)',
    constraintKinds: ['distance', 'volume', 'joint-distance'],
    summary: 'The mesh XPBD solver over the connection table (CLOTH-GPU line).',
  },
  {
    id: 'vellum-tet',
    label: 'Vellum Tet (constitutive)',
    constraintKinds: ['volume'],
    summary: 'Tetrahedral volume constraints with viscoelastic rest-volume relaxation (CONSTITUTIVE).',
  },
  {
    id: 'xpbd-goals',
    label: 'XPBD Goals',
    constraintKinds: ['distance', 'volume', 'angle', 'anchor'],
    summary: 'Goal-based authoring over the shared XPBD machinery (lib/xpbdGoals.ts).',
  },
  {
    id: 'particle-life',
    label: 'Particle Life',
    constraintKinds: [],
    summary: 'The species-matrix force system; constraint-free, registered for profile completeness.',
  },
];

export interface SolverProfileEntry {
  familyId: string;
  /** Optional WP28 group reference the family runs over. */
  groupId?: string;
}

export interface SolverProfile {
  name: string;
  entries: readonly SolverProfileEntry[];
}

export const SOLVER_PROFILES: readonly SolverProfile[] = [
  {
    name: 'unified-cloth-tet',
    entries: [{ familyId: 'vellum-mesh' }, { familyId: 'vellum-tet' }],
  },
  {
    name: 'goals-only',
    entries: [{ familyId: 'xpbd-goals' }],
  },
];

export function solverFamily(id: string): SolverFamilyDef | null {
  return SOLVER_FAMILIES.find((f) => f.id === id) ?? null;
}

export function solverProfile(name: string): SolverProfile | null {
  if (!name) return null;
  return SOLVER_PROFILES.find((p) => p.name === name) ?? null;
}

export interface SolverProfileValidation {
  ok: boolean;
  problems: string[];
  /** Constraint kinds claimed by more than one family
   *  over colliding scopes (a warning class: returned
   *  separately from problems and never affects `ok`
   *  by itself). */
  overlaps: string[];
}

export function validateSolverProfile(
  profile: SolverProfile,
  knownGroupIds?: ReadonlySet<string>,
): SolverProfileValidation {
  const problems: string[] = [];
  const overlaps: string[] = [];
  const seenPairs = new Set<string>(); // familyId + scope
  const claims = new Map<string, Map<string, string>>(); // kind -> scope -> familyId
  const reportedOverlaps = new Set<string>();
  for (const entry of profile.entries) {
    const family = solverFamily(entry.familyId);
    if (!family) {
      problems.push(`unknown family: ${entry.familyId}`);
      continue;
    }
    // Duplicate = the same family listed again for the
    // SAME scope (REVIEW S6 #9): the unscoped repeat
    // keeps its original message; a scoped repeat is
    // now caught too. The same family over DIFFERENT
    // groups is the legitimate use of group scoping.
    const scope = entry.groupId ?? '*';
    const pairKey = `${entry.familyId}@${scope}`;
    if (seenPairs.has(pairKey)) {
      problems.push(entry.groupId
        ? `family listed twice for the same group scope: ${entry.familyId} (${entry.groupId})`
        : `family listed twice without a group scope: ${entry.familyId}`);
    }
    seenPairs.add(pairKey);
    if (entry.groupId && knownGroupIds && !knownGroupIds.has(entry.groupId)) {
      problems.push(`unknown group: ${entry.groupId}`);
    }
    for (const kind of family.constraintKinds) {
      let byScope = claims.get(kind);
      if (!byScope) { byScope = new Map(); claims.set(kind, byScope); }
      // A claim collides with another family's claim
      // over the same scope, and also across the
      // wildcard boundary: a '*' claim covers every
      // group, so it collides with any group claim
      // over the same kind (and vice versa). The
      // overlap is reported at the narrower scope.
      for (const [priorScope, priorFamily] of byScope) {
        if (priorFamily === entry.familyId) continue;
        if (priorScope !== scope && priorScope !== '*' && scope !== '*') continue;
        const at = scope === '*' ? priorScope : scope;
        const msg = `${kind} over ${at}: ${priorFamily} and ${entry.familyId}`;
        if (!reportedOverlaps.has(msg)) {
          reportedOverlaps.add(msg);
          overlaps.push(msg);
        }
      }
      if (!byScope.has(scope)) byScope.set(scope, entry.familyId);
    }
  }
  return { ok: problems.length === 0, problems, overlaps };
}

/** Stage 2 (unified execution): resolve the authored
 *  profile name to the set of families it bundles. An
 *  empty or unknown name resolves to null — the legacy
 *  per-family execution, untouched. While a set stands,
 *  the table families (vellum-mesh / vellum-tet /
 *  xpbd-goals) run only when the set contains them; their
 *  own toggles and authoring arm them, the profile is the
 *  execution gate. particle-life carries no constraints
 *  and is never gated. */
export function resolveProfileFamilies(
  profileName: string | null | undefined,
): ReadonlySet<string> | null {
  const profile = solverProfile(profileName ?? '');
  if (!profile) return null;
  return new Set(profile.entries.map((e) => e.familyId));
}
