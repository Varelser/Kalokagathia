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

/**
 * FIX-S4-ATTRDEF: names a definition can never carry —
 * the expression engine's own built-ins. The tokenizer
 * lowercases identifiers and compileExpression strips
 * extra variables that collide with these, so a
 * definition named after one could never be referenced,
 * yet evaluating it would overwrite the environment's
 * own x / t. The bake-environment names (p and the
 * sim quantities vel / age / rad / den) are NOT in this
 * set: in this system they are ordinary caller-supplied
 * variables (a definition may carry one, as the stage-4
 * fixtures do), and the slot side gates them separately
 * when definitions flow into slots
 * (ATTR_EXPR_RESERVED_NAMES in lib/gpgpuAttributes.ts).
 */
const ATTR_DEFINITION_RESERVED_NAMES: ReadonlySet<string> = new Set([
  'x', 't', 'pi', 'tau', 'e',
  'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sqrt', 'pow', 'exp', 'log', 'floor', 'ceil', 'round', 'sign',
  'fract', 'mod', 'min', 'max', 'clamp', 'lerp', 'smoothstep',
]);

function isAttrDefinitionReservedName(name: string): boolean {
  return ATTR_DEFINITION_RESERVED_NAMES.has(name.trim().toLowerCase());
}

export interface AttrDefinition {
  name: string;
  /** Generation expression; '' = name-only (no generation). */
  expression: string;
  /** Application stage (ordering group), >= 0. */
  stage: number;
}

export const ATTR_DEFINITIONS_MAX = 32;
/**
 * FIX-S4-ATTRDEF: the cap matches the slot namespace
 * (normalizeAttrNames slices slot names to 24). At 64 a
 * definition name could never survive the trip into a
 * slot, so references silently diverged.
 */
export const ATTR_DEFINITION_NAME_MAX = 24;

/** Sanitise one raw entry; null drops it. */
export function sanitizeAttrDefinition(raw: unknown): AttrDefinition | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  // FIX-S4-ATTRDEF: names are expression identifiers —
  // the tokenizer lowercases them and the slot side
  // matches case-insensitively, so the stored name is
  // normalised to lowercase here (an authored 'Foo'
  // could otherwise never be matched by a reference,
  // and its dependency edges were silently dropped).
  // A reserved name (an expression engine built-in)
  // drops the entry: it could never be referenced, and
  // evaluating it would overwrite the environment's
  // own variables.
  const name = typeof r.name === 'string' ? r.name.trim().toLowerCase().slice(0, ATTR_DEFINITION_NAME_MAX) : '';
  if (!name || isAttrDefinitionReservedName(name)) return null;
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
  | 'non-finite'
  | 'reserved-name';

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
  // Duplicate names resolve first-wins, exactly as
  // parseAttrDefinitions keeps them. Without this the maps
  // below would be last-wins while the visit keeps the first
  // entry, and the first definition would end up ordered by
  // the second definition's dependencies.
  const unique: AttrDefinition[] = [];
  const seenNames = new Set<string>();
  for (const d of defs) {
    if (seenNames.has(d.name)) continue;
    seenNames.add(d.name);
    unique.push(d);
  }
  const byName = new Map(unique.map((d) => [d.name, d]));
  // Reserved names never join the referenceable set:
  // a reference to one reads the environment's own
  // variable, not the excluded definition.
  const names = unique.filter((d) => !isAttrDefinitionReservedName(d.name)).map((d) => d.name);
  const deps = new Map<string, string[]>();
  const broken = new Set<string>();
  for (const def of unique) {
    // FIX-S4-ATTRDEF: definitions that arrive without
    // the sanitiser (direct construction) get the same
    // gate here — a reserved name is reported and the
    // definition is excluded, so evaluation can never
    // write it over the environment's own variables.
    if (isAttrDefinitionReservedName(def.name)) {
      problems.push({ name: def.name, reason: 'reserved-name', detail: `'${def.name}' is reserved in attribute expressions` });
      broken.add(def.name);
      deps.set(def.name, []);
      continue;
    }
    if (!def.expression.trim()) {
      deps.set(def.name, []);
      continue;
    }
    const compiled = compileExpression(def.expression, names);
    if (!compiled.ok) {
      // The engine reports an unresolvable identifier — a
      // name or a function outside the known set — through
      // its '未知の…' error family; that is the
      // unknown-reference this module's reason union names.
      // Every other compile failure is an expression-invalid.
      const unknownReference = (compiled.error ?? '').startsWith('未知の');
      problems.push({
        name: def.name,
        reason: unknownReference ? 'unknown-reference' : 'expression-invalid',
        detail: compiled.error ?? 'compile failed',
      });
      broken.add(def.name);
      continue;
    }
    // A self-reference stays in the dependency list: it is a
    // cycle of length one, and the visit below reports it as
    // one instead of letting the evaluation read a value that
    // was never computed.
    const refs = names.filter((n) => astReferencesVariable(compiled.ast, n));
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
  const byStage = [...unique].sort((a, b) => a.stage - b.stage);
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
  const names = defs.filter((d) => !isAttrDefinitionReservedName(d.name)).map((d) => d.name);
  for (const def of defs) {
    if (!(def.name in values)) values[def.name] = baseVars[def.name] ?? 0;
    // Seed the evaluation variables with the same default
    // the values map gets: the two were asymmetric, and an
    // expression reading a name the base vars do not carry
    // (and whose definition has not run yet) read an
    // uninitialised variable instead of that default.
    if (!(def.name in vars)) vars[def.name] = values[def.name];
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
