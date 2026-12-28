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
 *
 * U7-2 stage 1 (Unity §2, the attribute generalisation):
 * definitions now carry three optional fields — `kind`
 * ('scalar' | 'vector'; a vector occupies three consecutive
 * slots, one per component), `unit` (a free-form unit
 * label) and `defaultValue` (the value a definition keeps
 * when no slot base exists and the fallback a non-finite
 * result keeps). All three are absent from legacy data, so
 * existing scalar definitions serialise and behave exactly
 * as before.
 *
 * The same stage wires the evaluation into the product's
 * execution path: `applyAttrDefinitionsToBake` runs the
 * staged evaluation over the attribute bake (slots 0..7),
 * so a definition's computed value is what the passes, the
 * group / crowd / display supplies and the aux inheritance
 * write all read. The expression context there carries the
 * sim quantities (vel / age / rad) and the density (den)
 * per particle, with x bound to the definition's own base
 * value — the slot-expression discipline generalised. The
 * sim quantities a definition reads at bake time are the
 * seeded initial state's values: the runtime passes read
 * the live sim state, whose per-frame values the bake (a
 * static, init-time product) cannot carry — the one-frame
 * lag of the live path is structural, and is stated as such
 * in the key's user-facing description rather than treated
 * as a defect to repair.
 */
import {
  astReferencesVariable,
  compileExpression,
  evaluateCompiledExpressionWithVars,
} from './expression';
import {
  ATTR_EXT_SLOT_OFFSET,
  ATTR_SLOT_COUNT_TOTAL,
  attrSimValues,
  normalizeAttrNames,
  normalizeAttrNames2,
} from './gpgpuAttributes';
import { densityNormalised, DENSITY_VAR_NAME } from './gpgpuDensity';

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

/**
 * U7-2 stage 1: the bake-environment names a definition
 * expression may read — the sim quantities (vel / age /
 * rad) and the density (den). They are caller-supplied
 * variables, never definitions: the bake application
 * supplies them per particle, and the pure evaluator reads
 * them from baseVars. They join the compile-time known set
 * (so an expression reading one is not an unknown
 * reference) without joining the dependency set.
 */
const ATTR_DEFINITION_CONTEXT_VARS: readonly string[] = ['vel', 'age', 'rad', DENSITY_VAR_NAME];

/** The value shape a definition occupies in the slots. */
export type AttrDefinitionKind = 'scalar' | 'vector';

export interface AttrDefinition {
  name: string;
  /** Generation expression; '' = name-only (no generation). */
  expression: string;
  /** Application stage (ordering group), >= 0. */
  stage: number;
  /**
   * U7-2 stage 1: value shape. Absent = 'scalar' (one
   * slot). 'vector' occupies three consecutive slots, one
   * per component; the expression is evaluated once per
   * component with x bound to that component's base value,
   * and a reference to the definition's name from another
   * definition reads the FIRST component's computed value.
   */
  kind?: AttrDefinitionKind;
  /** U7-2 stage 1: free-form unit label (display and
   *  documentation only; never read by evaluation). */
  unit?: string;
  /**
   * U7-2 stage 1: the definition's declared default. Used
   * as the base value when no slot base exists (an
   * unslotted definition) and as the value a non-finite
   * result keeps. Absent = 0, the historical default.
   */
  defaultValue?: number;
}

export const ATTR_DEFINITIONS_MAX = 32;
/**
 * FIX-S4-ATTRDEF: the cap matches the slot namespace
 * (normalizeAttrNames slices slot names to 24). At 64 a
 * definition name could never survive the trip into a
 * slot, so references silently diverged.
 */
export const ATTR_DEFINITION_NAME_MAX = 24;

/** U7-2 stage 1: unit labels are display text; the cap
 *  keeps a pasted document from bloating the entity key. */
export const ATTR_DEFINITION_UNIT_MAX = 16;

/** The slot width a definition occupies (scalar 1,
 *  vector 3). */
export function attrDefinitionSlotWidth(def: AttrDefinition): number {
  return def.kind === 'vector' ? 3 : 1;
}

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
  const def: AttrDefinition = { name, expression, stage: Math.max(0, stageRaw) };
  // U7-2 stage 1: the optional fields are carried ONLY
  // when the raw entry declares a non-default value, so a
  // legacy entry round-trips through parse + serialize
  // byte-identically (no new keys appear on old data).
  if (r.kind === 'vector') def.kind = 'vector';
  if (typeof r.unit === 'string') {
    const unit = r.unit.trim().slice(0, ATTR_DEFINITION_UNIT_MAX);
    if (unit) def.unit = unit;
  }
  if (typeof r.defaultValue === 'number' && Number.isFinite(r.defaultValue) && r.defaultValue !== 0) {
    def.defaultValue = r.defaultValue;
  }
  return def;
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
  return JSON.stringify(defs.map((d) => {
    const out: AttrDefinition = { name: d.name, expression: d.expression, stage: d.stage };
    // U7-2 stage 1: optional fields serialise only when
    // present, so definitions without them keep the exact
    // legacy byte shape.
    if (d.kind !== undefined) out.kind = d.kind;
    if (d.unit !== undefined) out.unit = d.unit;
    if (d.defaultValue !== undefined) out.defaultValue = d.defaultValue;
    return out;
  }));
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
    const compiled = compileExpression(def.expression, [...names, ...ATTR_DEFINITION_CONTEXT_VARS]);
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
 * The base value a definition starts from and falls back
 * to: the caller's variable of the same name when present,
 * otherwise the definition's declared defaultValue
 * (U7-2 stage 1), otherwise 0.
 */
export function attrDefinitionBaseValue(
  def: AttrDefinition,
  baseVars: Record<string, number>,
): number {
  return baseVars[def.name] ?? def.defaultValue ?? 0;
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
    if (!(def.name in values)) values[def.name] = attrDefinitionBaseValue(def, baseVars);
    // Seed the evaluation variables with the same default
    // the values map gets: the two were asymmetric, and an
    // expression reading a name the base vars do not carry
    // (and whose definition has not run yet) read an
    // uninitialised variable instead of that default.
    if (!(def.name in vars)) vars[def.name] = values[def.name];
  }
  for (const def of ordered) {
    if (!def.expression.trim()) {
      values[def.name] = attrDefinitionBaseValue(def, baseVars);
      vars[def.name] = values[def.name];
      continue;
    }
    const compiled = compileExpression(def.expression, [...names, ...ATTR_DEFINITION_CONTEXT_VARS]);
    if (!compiled.ok) continue; // already reported by the ordering pass
    const v = evaluateCompiledExpressionWithVars(compiled.ast, vars);
    if (!Number.isFinite(v)) {
      allProblems.push({ name: def.name, reason: 'non-finite', detail: `expression produced ${v}` });
      values[def.name] = attrDefinitionBaseValue(def, baseVars);
    } else {
      values[def.name] = v;
    }
    vars[def.name] = values[def.name];
  }
  return { values, problems: allProblems };
}

/** The slot span a definition occupies, by order. */
export interface AttrDefinitionSlotSpan {
  /** First slot index (0..7). */
  start: number;
  /** Slots occupied (scalar 1, vector 3). */
  width: number;
}

/**
 * U7-2 stage 1: definitions map to slots by order, each
 * occupying its kind's width (scalar 1, vector 3). The
 * first definition that does not fit in the remaining
 * slots — and every definition after it — gets null (no
 * slot): the order is the contract, so a later, narrower
 * definition is never promoted past one that did not fit.
 * This generalises the stage-4 rule "the first eight
 * definitions are slots 0..7" to typed definitions.
 */
export function attrDefinitionSlotSpans(
  defs: readonly AttrDefinition[],
): (AttrDefinitionSlotSpan | null)[] {
  const spans: (AttrDefinitionSlotSpan | null)[] = [];
  let cursor = 0;
  let closed = false;
  for (const def of defs) {
    const width = attrDefinitionSlotWidth(def);
    if (closed || cursor + width > ATTR_SLOT_COUNT_TOTAL) {
      closed = true;
      spans.push(null);
      continue;
    }
    spans.push({ start: cursor, width });
    cursor += width;
  }
  return spans;
}

/** The definitions that carry no slot (see
 *  attrDefinitionSlotSpans). Reported to the user, never
 *  hidden — the designer section lists them by name. */
export function attrDefinitionsUnslotted(defs: readonly AttrDefinition[]): AttrDefinition[] {
  const spans = attrDefinitionSlotSpans(defs);
  return defs.filter((_, i) => spans[i] === null);
}

function clamp01AttrDefValue(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export interface ApplyAttrDefinitionsToBakeArgs {
  defs: readonly AttrDefinition[];
  /** The stage-1 bake (slots 0..3), count * 4 values. */
  firstData: ArrayLike<number>;
  /** The ext bake (slots 4..7), count * 4 values, or null
   *  when the ext bake was not built. Definitions slotted
   *  there then keep their default base (the runtime builds
   *  the ext bake whenever a definition occupies an ext
   *  slot, so this is a fallback for direct callers). */
  extData?: ArrayLike<number> | null;
  /** Particle count (texSize * texSize). */
  count: number;
  texSize: number;
  posData: ArrayLike<number>;
  velData?: ArrayLike<number> | null;
  ageMax: number;
  bounceRadius: number;
  /** Density scale for `den` (the bake's own arguments). */
  sphRadius?: number;
  sphRestDensity?: number;
  /** Slots whose values are written WITHOUT the [0, 1]
   *  clamp (the colour drive's raw slots). */
  rawSlots?: ReadonlySet<number> | null;
}

export interface ApplyAttrDefinitionsToBakeResult {
  /** Slots 0..3 with the definitions applied (a copy;
   *  the input array is never mutated). */
  first: Float32Array;
  /** Slots 4..7 with the definitions applied, or null
   *  when no ext bake was supplied. */
  ext: Float32Array | null;
  problems: AttrDefinitionProblem[];
  /** Definitions with no slot (they hold no value). */
  unslotted: AttrDefinition[];
}

/**
 * U7-2 stage 1: apply the definition list to an attribute
 * bake — the wiring of the staged evaluation into the
 * product's execution path. For each particle, every
 * slotted definition's base value is its span's first
 * baked slot value; definitions evaluate in the resolved
 * order (stage ascending, dependencies first), so a later
 * definition reads the COMPUTED values of the definitions
 * it references — the staged hand-off between blocks. The
 * expression context mirrors the slot-expression stage of
 * the bake itself:
 *
 *   - x is the definition's own base value (for a vector,
 *     the component's own base, evaluated per component);
 *   - the sim quantities vel / age / rad come from
 *     attrSimValues over the seeded initial state, and den
 *     from densityNormalised — computed only when some
 *     expression reads it. Both are assigned AFTER the
 *     definition names, so the reserved names win over a
 *     definition that happens to carry the same spelling
 *     (the bake's own discipline);
 *   - finite results clamp to [0, 1], except in raw slots
 *     (the colour drive's discipline); a non-finite result
 *     keeps the base value and is reported once per
 *     definition.
 *
 * Definitions without a slot are reported in `unslotted`
 * and write no slot value (they still evaluate, so a
 * reference to one reads its computed value — the pure
 * evaluator's semantics). A definition excluded by the
 * ordering pass (invalid expression, cycle, …) keeps its
 * baked base value in its slot and in the reference
 * environment.
 */
export function applyAttrDefinitionsToBake(
  args: ApplyAttrDefinitionsToBakeArgs,
): ApplyAttrDefinitionsToBakeResult {
  const { defs, count } = args;
  const first = Float32Array.from(args.firstData as ArrayLike<number>);
  const ext = args.extData ? Float32Array.from(args.extData as ArrayLike<number>) : null;
  const spans = attrDefinitionSlotSpans(defs);
  const unslotted = defs.filter((_, i) => spans[i] === null);
  const { ordered, problems } = orderAttrDefinitions(defs);
  const allProblems = [...problems];
  const reportedNonFinite = new Set<string>();
  // Unique definitions, first-wins (the parse discipline),
  // excluding reserved names from the referenceable set.
  const unique: AttrDefinition[] = [];
  const seenNames = new Set<string>();
  for (const def of defs) {
    if (seenNames.has(def.name)) continue;
    seenNames.add(def.name);
    unique.push(def);
  }
  const spanByName = new Map<string, AttrDefinitionSlotSpan | null>();
  defs.forEach((def, i) => {
    if (!spanByName.has(def.name)) spanByName.set(def.name, spans[i]);
  });
  const refNames = unique.filter((d) => !isAttrDefinitionReservedName(d.name)).map((d) => d.name);
  const compiledByName = new Map<string, ReturnType<typeof compileExpression>>();
  let usesDen = false;
  for (const def of ordered) {
    if (!def.expression.trim()) continue;
    const compiled = compileExpression(def.expression, [...refNames, ...ATTR_DEFINITION_CONTEXT_VARS]);
    compiledByName.set(def.name, compiled);
    if (compiled.ok && astReferencesVariable(compiled.ast, DENSITY_VAR_NAME)) usesDen = true;
  }
  const rawSlots = args.rawSlots ?? null;
  const slotValue = (slot: number, i: number): number | undefined => {
    if (slot < ATTR_EXT_SLOT_OFFSET) return first[i * 4 + slot];
    return ext ? ext[i * 4 + (slot - ATTR_EXT_SLOT_OFFSET)] : undefined;
  };
  const writeSlot = (slot: number, i: number, value: number): void => {
    if (slot < ATTR_EXT_SLOT_OFFSET) {
      first[i * 4 + slot] = value;
    } else if (ext) {
      ext[i * 4 + (slot - ATTR_EXT_SLOT_OFFSET)] = value;
    }
  };
  for (let i = 0; i < count; i++) {
    const px = args.posData[i * 4] ?? 0;
    const py = args.posData[i * 4 + 1] ?? 0;
    const pz = args.posData[i * 4 + 2] ?? 0;
    // Base values: a slotted definition starts from its
    // span's baked values; an unslotted one from its
    // declared default.
    const baseByName = new Map<string, number[]>();
    for (const def of unique) {
      const span = spanByName.get(def.name) ?? null;
      const width = attrDefinitionSlotWidth(def);
      const comps: number[] = [];
      for (let c = 0; c < width; c++) {
        const baked = span ? slotValue(span.start + c, i) : undefined;
        comps.push(baked ?? def.defaultValue ?? 0);
      }
      baseByName.set(def.name, comps);
    }
    const vars: Record<string, number> = { x: 0, t: 0 };
    for (const def of unique) {
      if (!(def.name in vars)) vars[def.name] = (baseByName.get(def.name) ?? [0])[0];
    }
    // Sim quantities and density AFTER the definition
    // names, so the reserved names win (the bake's own
    // discipline). These are the seeded initial state's
    // values — the bake is an init-time product (see the
    // module header on the structural one-frame lag).
    const sim = attrSimValues(
      px, py, pz, args.posData[i * 4 + 3] ?? 0,
      args.velData ? (args.velData[i * 4] ?? 0) : 0,
      args.velData ? (args.velData[i * 4 + 1] ?? 0) : 0,
      args.velData ? (args.velData[i * 4 + 2] ?? 0) : 0,
      args.ageMax, args.bounceRadius,
    );
    vars.vel = sim.vel;
    vars.age = sim.age;
    vars.rad = sim.rad;
    if (usesDen) {
      vars.den = densityNormalised(args.posData as Float32Array, args.texSize, i, args.sphRadius ?? 40, args.sphRestDensity ?? 2.0);
    }
    for (const def of ordered) {
      const span = spanByName.get(def.name) ?? null;
      const comps = baseByName.get(def.name) ?? [def.defaultValue ?? 0];
      if (!def.expression.trim()) {
        vars[def.name] = comps[0];
        continue;
      }
      const compiled = compiledByName.get(def.name);
      if (!compiled || !compiled.ok) continue; // reported by the ordering pass
      const width = attrDefinitionSlotWidth(def);
      const out: number[] = [];
      for (let c = 0; c < width; c++) {
        const base = comps[c] ?? comps[0];
        vars.x = base;
        const v = evaluateCompiledExpressionWithVars(compiled.ast, vars);
        if (!Number.isFinite(v)) {
          if (!reportedNonFinite.has(def.name)) {
            reportedNonFinite.add(def.name);
            allProblems.push({ name: def.name, reason: 'non-finite', detail: `expression produced ${v}` });
          }
          out.push(base);
          continue;
        }
        const slot = span ? span.start + c : -1;
        out.push(slot >= 0 && rawSlots?.has(slot) ? v : clamp01AttrDefValue(v));
      }
      if (span) {
        for (let c = 0; c < width; c++) writeSlot(span.start + c, i, out[c]);
      }
      vars[def.name] = out[0];
    }
  }
  return { first, ext, problems: allProblems, unslotted };
}
