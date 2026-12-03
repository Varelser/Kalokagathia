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
  /** Constraint kinds claimed by more than one entry over
   *  the same group scope (a warning class, listed in
   *  problems, not a hard failure unless `ok` is false for
   *  other reasons). */
  overlaps: string[];
}

export function validateSolverProfile(
  profile: SolverProfile,
  knownGroupIds?: ReadonlySet<string>,
): SolverProfileValidation {
  const problems: string[] = [];
  const overlaps: string[] = [];
  const seenFamilies = new Set<string>();
  const claims = new Map<string, string>(); // scope+kind -> familyId
  for (const entry of profile.entries) {
    const family = solverFamily(entry.familyId);
    if (!family) {
      problems.push(`unknown family: ${entry.familyId}`);
      continue;
    }
    if (seenFamilies.has(entry.familyId) && !entry.groupId) {
      problems.push(`family listed twice without a group scope: ${entry.familyId}`);
    }
    seenFamilies.add(entry.familyId);
    if (entry.groupId && knownGroupIds && !knownGroupIds.has(entry.groupId)) {
      problems.push(`unknown group: ${entry.groupId}`);
    }
    const scope = entry.groupId ?? '*';
    for (const kind of family.constraintKinds) {
      const key = `${scope}:${kind}`;
      const prior = claims.get(key);
      if (prior && prior !== entry.familyId) {
        overlaps.push(`${kind} over ${scope}: ${prior} and ${entry.familyId}`);
      } else {
        claims.set(key, entry.familyId);
      }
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
