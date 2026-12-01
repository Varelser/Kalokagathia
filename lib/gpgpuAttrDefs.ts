/**
 * Attribute definitions as entities (WP28 stage 4: the
 * attribute generalisation).
 *
 * Until this module, the attribute model was two fixed name
 * lists — `gpgpuAttrNames` (slots 0..3) and `gpgpuAttrNames2`
 * (slots 4..7) — names only, eight slots, no generation
 * semantics of their own. A definition carries the full
 * triple the stage-4 sheet fixes:
 *
 *   { name, expression, stage }
 *
 *   - name: the attribute's name (the slot's label and the
 *     identifier other definitions reference it by);
 *   - expression: the generation expression (scalar; the
 *     expression engine's grammar). It may reference OTHER
 *     DEFINITIONS BY NAME — that is how staged computation
 *     is authored: a definition's value is computed from
 *     the values of the definitions it references;
 *   - stage: the application stage (a non-negative integer
 *     ordering group). A definition may only reference
 *     definitions of its own or an earlier stage.
 *
 * The list is held by the JSON list key
 * `gpgpuAttrDefinitions`, under the designer section's
 * management like the other entity keys (groups, named
 * lists). Definitions map to slots by order: the first
 * eight definitions are slots 0..7; further definitions
 * are retained as authored data with no slot (the runtime
 * texture has eight channels — reported, not hidden).
 *
 * Compatibility: while the entity key is empty, the two
 * legacy name lists read as name-only definitions
 * (expression '', stage 0) in slot order, so every existing
 * saved configuration behaves as the same 8-slot attribute
 * set it always was.
 *
 * Evaluation (`evaluateAttrDefinitions`) is the staged CPU
 * evaluation: definitions run in the resolved order (stage
 * ascending, dependencies first), each expression reading
 * the base variables plus the values computed so far. A
 * non-finite result keeps the base value (or 0) and is
 * reported — the attribute-write pass's discipline.
 * Problems are reported, never silently repaired.
 */
import {
  astReferencesVariable,
  compileExpression,
  evaluateCompiledExpressionWithVars,
} from './expression';
import { ATTR_SLOT_COUNT_TOTAL, normalizeAttrNames, normalizeAttrNames2 } from './gpgpuAttributes';

export interface AttrDefinition {
  name: string;
  /** Generation expression; '' = name-only (no generation). */
  expression: string;
  /** Application stage (ordering group), >= 0. */
  stage: number;
}

export const ATTR_DEFINITIONS_MAX = 32;
export const ATTR_DEFINITION_NAME_MAX = 64;

/** Sanitise one raw entry; null drops it. */
export function sanitizeAttrDefinition(raw: unknown): AttrDefinition | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, ATTR_DEFINITION_NAME_MAX) : '';
  if (!name) return null;
  const expression = typeof r.expression === 'string' ? r.expression : '';
  const stageRaw = typeof r.stage === 'number' && Number.isFinite(r.stage) ? Math.round(r.stage) : 0;
  return { name, expression, stage: Math.max(0, stageRaw) };
}

/**
 * Parse the entity key's JSON list. Invalid entries are
 * dropped (the entity keys' discipline), duplicate names
 * keep the first, and the list is capped.
 */
export function parseAttrDefinitions(data: string | null | undefined): AttrDefinition[] {
  if (!data) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: AttrDefinition[] = [];
  const seen = new Set<string>();
  for (const raw of parsed) {
    const def = sanitizeAttrDefinition(raw);
    if (!def || seen.has(def.name)) continue;
    seen.add(def.name);
    out.push(def);
    if (out.length >= ATTR_DEFINITIONS_MAX) break;
  }
  return out;
}

export function serializeAttrDefinitions(defs: readonly AttrDefinition[]): string {
  if (defs.length === 0) return '';
  return JSON.stringify(defs.map((d) => ({ name: d.name, expression: d.expression, stage: d.stage })));
}

/** The legacy name lists read as name-only definitions, in
 *  slot order (names first, then names2). */
export function attrDefinitionsFromLegacyNames(
  names: readonly string[] | unknown,
  names2: readonly string[] | unknown,
): AttrDefinition[] {
  const all = [...normalizeAttrNames(names), ...normalizeAttrNames2(names2)];
  return all.map((name) => ({ name, expression: '', stage: 0 }));
}

/**
 * The effective definition list: the entity key's list when
 * it is non-empty, otherwise the legacy names read as
 * definitions (the compatibility read).
 */
export function resolveAttrDefinitions(
  data: string | null | undefined,
  names: readonly string[] | unknown,
  names2: readonly string[] | unknown,
): AttrDefinition[] {
  const own = parseAttrDefinitions(data);
  return own.length > 0 ? own : attrDefinitionsFromLegacyNames(names, names2);
}

/** The slot a definition maps to by order, or -1 when it
 *  has no slot (beyond the runtime's channel count). */
export function attrDefinitionSlotIndex(index: number): number {
  return index >= 0 && index < ATTR_SLOT_COUNT_TOTAL ? index : -1;
}

export type AttrDefinitionProblemReason =
  | 'expression-invalid'
  | 'unknown-reference'
  | 'stage-conflict'
  | 'cycle'
  | 'non-finite';

export interface AttrDefinitionProblem {
  name: string;
  reason: AttrDefinitionProblemReason;
  detail: string;
}

export interface AttrDefinitionOrder {
  /** Definitions in evaluation order (stage ascending,
   *  dependencies first). Definitions with problems are
   *  excluded from the order. */
  ordered: AttrDefinition[];
  problems: AttrDefinitionProblem[];
}

/**
 * Resolve the evaluation order. Each expression is compiled
 * with every definition name as a variable; references to
 * definition names become dependencies. A reference to a
 * later stage is a stage conflict; an unresolvable
 * identifier is an unknown reference (the compile fails
 * only for identifiers outside the known set — names that
 * are neither definitions nor the engine's built-ins are
 * caught by the compile step and reported the same way).
 */
export function orderAttrDefinitions(defs: readonly AttrDefinition[]): AttrDefinitionOrder {
  const problems: AttrDefinitionProblem[] = [];
  const byName = new Map(defs.map((d) => [d.name, d]));
  const names = defs.map((d) => d.name);
  const deps = new Map<string, string[]>();
  const broken = new Set<string>();
  for (const def of defs) {
    if (!def.expression.trim()) {
      deps.set(def.name, []);
      continue;
    }
    const compiled = compileExpression(def.expression, names);
    if (!compiled.ok) {
      problems.push({ name: def.name, reason: 'expression-invalid', detail: compiled.error ?? 'compile failed' });
      broken.add(def.name);
      continue;
    }
    const refs = names.filter((n) => n !== def.name && astReferencesVariable(compiled.ast, n));
    for (const ref of refs) {
      const target = byName.get(ref);
      if (target && target.stage > def.stage) {
        problems.push({
          name: def.name,
          reason: 'stage-conflict',
          detail: `references '${ref}' of stage ${target.stage} from stage ${def.stage}`,
        });
        broken.add(def.name);
      }
    }
    deps.set(def.name, refs);
  }
  // Topological order: stage ascending as the primary key,
  // dependencies first within the resolution. Definitions
  // that depend on a broken definition cannot be ordered
  // either (reported as part of the same failure surface —
  // they keep their own entry only when they are the root).
  const ordered: AttrDefinition[] = [];
  const placed = new Set<string>();
  const visiting = new Set<string>();
  const visit = (def: AttrDefinition): boolean => {
    if (placed.has(def.name)) return true;
    if (broken.has(def.name)) return false;
    if (visiting.has(def.name)) {
      problems.push({ name: def.name, reason: 'cycle', detail: 'dependency cycle' });
      broken.add(def.name);
      return false;
    }
    visiting.add(def.name);
    for (const ref of deps.get(def.name) ?? []) {
      const target = byName.get(ref);
      if (target && !visit(target)) {
        visiting.delete(def.name);
        return false;
      }
    }
    visiting.delete(def.name);
    placed.add(def.name);
    ordered.push(def);
    return true;
  };
  const byStage = [...defs].sort((a, b) => a.stage - b.stage);
  for (const def of byStage) visit(def);
  return { ordered, problems };
}

/**
 * The staged CPU evaluation. `baseVars` carries the
 * caller's variables (x / t and any slot inputs by name).
 * Each definition with an expression computes its value
 * from the base variables plus the values computed so far;
 * name-only definitions take their base value (or 0). A
 * non-finite result keeps the base value (or 0) and is
 * reported. Returns every definition's value by name.
 */
export function evaluateAttrDefinitions(
  defs: readonly AttrDefinition[],
  baseVars: Record<string, number>,
): { values: Record<string, number>; problems: AttrDefinitionProblem[] } {
  const { ordered, problems } = orderAttrDefinitions(defs);
  const allProblems = [...problems];
  const vars: Record<string, number> = { ...baseVars };
  const values: Record<string, number> = {};
  const names = defs.map((d) => d.name);
  for (const def of defs) {
    if (!(def.name in values)) values[def.name] = baseVars[def.name] ?? 0;
  }
  for (const def of ordered) {
    if (!def.expression.trim()) {
      values[def.name] = baseVars[def.name] ?? 0;
      vars[def.name] = values[def.name];
      continue;
    }
    const compiled = compileExpression(def.expression, names);
    if (!compiled.ok) continue; // already reported by the ordering pass
    const v = evaluateCompiledExpressionWithVars(compiled.ast, vars);
    if (!Number.isFinite(v)) {
      allProblems.push({ name: def.name, reason: 'non-finite', detail: `expression produced ${v}` });
      values[def.name] = baseVars[def.name] ?? 0;
    } else {
      values[def.name] = v;
    }
    vars[def.name] = values[def.name];
  }
  return { values, problems: allProblems };
}
