import type { ParticleConfig } from '../types';
import { sampleAttrColumn, sampleAttrColumnRaw, type AttrPointCloud } from './attrPointCloud';
import {
  astReferencesVariable,
  compileExpression,
  evaluateCompiledExpressionWithVars,
  EXPRESSION_MAX_LENGTH,
  type ExpressionCompileResult,
} from './expression';
import { densityNormalised, DENSITY_VAR_NAME } from './gpgpuDensity';
import { dmHash11 } from './gpgpuRandom';

/**
 * Named point attributes (Phase AK).
 *
 * The GPGPU pool's per-particle data used to be a fixed layout —
 * position (xyz + age) and velocity (xyz + phase) — plus the
 * Particle Life species derived from the texel index. This module
 * adds the missing general mechanism: FOUR named scalar attributes
 * per particle (one RGBA texture), generated deterministically at
 * spawn / bake time and carried through the pipeline —
 *
 *   generation  buildAttributeData (this module) bakes the values
 *               from the initial cloud, the morph bake and the
 *               registered attribute point cloud;
 *   transform   the velocity pass reads the texture (the force
 *               drive and the group gate below);
 *   render      the points readout reads the same texture (the
 *               size / brightness drives).
 *
 * The texture is a STATIC DataTexture (the initPosTex supply
 * pattern): the position / velocity layout is untouched, and the
 * runtime only builds the texture while at least one consumer is
 * active, so a config that never touches the attribute keys pays
 * nothing and renders bit-identically.
 *
 * Each slot has a NAME (config gpgpuAttrNames) and a SOURCE
 * (config gpgpuAttrSources). The name is functional, not just a
 * label: the 'data' source reads the point-cloud column whose
 * name matches the slot's name (case-insensitive).
 *
 * GLSL twins: the channel picker (kaloAttrChannel), the species
 * derivation (plSpecies in the velocity / points shaders — the
 * hash below is the same plHash) and the group membership test
 * live in components/gpgpuShaderSimulationVelocity.ts and
 * components/gpgpuShaderPoints.ts and must stay numerically
 * identical to the functions here; the unit tests pin both sides
 * by pinning these.
 */

export const ATTR_SLOT_COUNT = 4;

/**
 * Extended slots (Phase 18 stage 1): slots 4..7 live in a
 * SECOND RGBA texture (the ext bake below), so the first
 * texture's layout — and every existing consumer of slots
 * 0..3 — is untouched. The ext texture is built only while a
 * consumer actually reads it (resolveAttrExtConsumers): the
 * dynamic / feedback / chain passes can reference the ext
 * slot names as read-only inputs, and their results flow into
 * slots 0..3, which is how ext values reach the existing
 * drives. The GLSL drive selectors stay 0..3 in this stage
 * (the points / velocity shaders keep their single-texture
 * channel picker); widening them is recorded as a remaining
 * constraint in PHASE18_STAGE1_RECORD.md.
 */
export const ATTR_EXT_SLOT_OFFSET = 4;
export const ATTR_SLOT_COUNT_TOTAL = 8;
/** Ext slot default names. NOT e/f/g/h: 'e' is the expression
 *  language's Euler constant and 'p' is the feedback variable,
 *  so both spellings are inert as slot names (built-in wins);
 *  i/j/k/l collide with nothing. */
export const DEFAULT_ATTR_NAMES2: readonly string[] = ['i', 'j', 'k', 'l'];

/**
 * Sim-quantity variables (Phase 18 stage 1): the expression
 * language gains three reserved names that read the CURRENT
 * simulation state instead of bake-time data —
 *   vel — speed, length of the velocity texture's xyz (raw
 *         world units per second, NOT clamped);
 *   age — the particle's age, position texture w normalised
 *         by ageMax and clamped to [0, 1];
 *   rad — distance from the origin, position xyz length
 *         normalised by the bounce radius, clamped to [0, 1].
 * The names are reserved exactly like x / t: a slot carrying
 * one of these names can never shadow the sim quantity (the
 * built-in wins, the Phase BI discipline). At bake time (CPU)
 * the same names read the INITIAL state — vel from the seeded
 * initial velocities, age / rad from the seeded positions —
 * which is the frame-0 value of the GPU definition, so one
 * expression keeps one meaning across the bake and the passes.
 * Density is NOT among them: it has its own reserved name
 * (`den`, Phase 22 stage 1 — see lib/gpgpuDensity.ts) because
 * its supply belongs to another subsystem (a dedicated
 * density texture on the GPU side, the densityNormalised
 * twin here at bake time).
 */
export const ATTR_SIM_VAR_NAMES: readonly string[] = ['vel', 'age', 'rad'];

export interface AttrSimValues {
  vel: number;
  age: number;
  rad: number;
}

/** The CPU twin of the passes' sim-variable sampling. */
export function attrSimValues(
  px: number,
  py: number,
  pz: number,
  ageRaw: number,
  vx: number,
  vy: number,
  vz: number,
  ageMax: number,
  bounceRadius: number,
): AttrSimValues {
  const ageDenom = flooredDenom(ageMax, 0.001);
  const radiusDenom = flooredDenom(bounceRadius, 0.001);
  return {
    vel: Math.sqrt(vx * vx + vy * vy + vz * vz),
    age: clamp01(ageRaw / ageDenom),
    rad: clamp01(Math.sqrt(px * px + py * py + pz * pz) / radiusDenom),
  };
}

/**
 * Colour drive (Phase CL): when all three colour names are
 * assigned to slots (config gpgpuAttrNames) and the drive is
 * enabled (config gpgpuAttrColorEnabled), the draw pass tints
 * each point by the RAW values of those columns — the bake
 * writes them unnormalised (see buildAttributeData's
 * colorRawSlots). The slot assignment is the single source of
 * truth: if any of the three names is missing from the slots,
 * the drive resolves off entirely.
 */
export const ATTR_COLOR_SLOT_NAMES: readonly string[] = ['colorR', 'colorG', 'colorB'];

/** Slot indices of [colorR, colorG, colorB], or null when any
 *  of the three names is not assigned to a slot. */
export function resolveAttrColorSlots(names: readonly string[]): [number, number, number] | null {
  const normalized = normalizeAttrNames([...names]);
  const slots: number[] = [];
  for (const colorName of ATTR_COLOR_SLOT_NAMES) {
    const slot = normalized.findIndex((n) => n.trim().toLowerCase() === colorName.toLowerCase());
    if (slot < 0) return null;
    slots.push(slot);
  }
  return [slots[0], slots[1], slots[2]];
}

export type AttrSource =
  | 'hash'
  | 'index'
  | 'species'
  | 'radius'
  | 'height'
  | 'age'
  | 'target'
  | 'data';

export const ATTR_SOURCES: readonly AttrSource[] = [
  'hash',
  'index',
  'species',
  'radius',
  'height',
  'age',
  'target',
  'data',
];

export const ATTR_SOURCE_LABELS: Record<AttrSource, string> = {
  hash: 'Hash （決定的ハッシュ）',
  index: 'Index （粒子番号）',
  species: 'Species （種）',
  radius: 'Radius （初期半径）',
  height: 'Height （初期高さ）',
  age: 'Age （初期年齢）',
  target: 'Target （ベイク先の半径）',
  data: 'Data （点群の同名列）',
};

export const DEFAULT_ATTR_NAMES: readonly string[] = ['a', 'b', 'c', 'd'];
export const DEFAULT_ATTR_SOURCES: readonly AttrSource[] = ['hash', 'species', 'radius', 'height'];

/** Coerce arbitrary input into exactly 4 slot names. */
export function normalizeAttrNames(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : [];
  const names: string[] = [];
  for (let slot = 0; slot < ATTR_SLOT_COUNT; slot++) {
    const value = raw[slot];
    const name = typeof value === 'string' ? value.trim().slice(0, 24) : '';
    names.push(name || DEFAULT_ATTR_NAMES[slot]);
  }
  return names;
}

/** Coerce arbitrary input into the ext slots' 4 names (slots 4..7). */
export function normalizeAttrNames2(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : [];
  const names: string[] = [];
  for (let slot = 0; slot < ATTR_SLOT_COUNT; slot++) {
    const value = raw[slot];
    const name = typeof value === 'string' ? value.trim().slice(0, 24) : '';
    names.push(name || DEFAULT_ATTR_NAMES2[slot]);
  }
  return names;
}

/**
 * Names an attribute expression can never use for a slot: the
 * expression language's own built-ins (mirrors the
 * normalizeExtraVars discipline in lib/expression.ts), the
 * feedback variable p, and the sim-quantity names. A slot
 * carrying one of these names is inert as a variable.
 */
const ATTR_EXPR_RESERVED_NAMES: ReadonlySet<string> = new Set([
  'x', 't', 'pi', 'tau', 'e',
  'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sqrt', 'pow', 'exp', 'log', 'floor', 'ceil', 'round', 'sign',
  'fract', 'mod', 'min', 'max', 'clamp', 'lerp', 'smoothstep',
  'p',
  ...ATTR_SIM_VAR_NAMES,
  DENSITY_VAR_NAME,
]);

/**
 * Resolve an expression variable name to a slot index 0..7
 * across both name sets (first match wins, the bake's
 * duplicate-name rule extended), or -1 when the name is
 * reserved or unassigned.
 */
export function resolveAttrNameSlot(
  name: string,
  names: readonly string[],
  names2: readonly string[],
): number {
  const key = name.trim().toLowerCase();
  if (!key || ATTR_EXPR_RESERVED_NAMES.has(key)) return -1;
  const all = [...normalizeAttrNames(names), ...normalizeAttrNames2(names2)];
  for (let slot = 0; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
    if (all[slot].toLowerCase() === key) return slot;
  }
  return -1;
}

function compileAttrExprForScan(expr: string, lowerNames8: string[]): ExpressionCompileResult {
  return compileExpression(expr, [...lowerNames8, ...ATTR_SIM_VAR_NAMES, DENSITY_VAR_NAME, 'p']);
}

/** Do any of these expressions read an ext slot (4..7) by name? */
export function attrExprsReferenceExtSlot(
  exprsInput: readonly string[] | unknown,
  names: readonly string[],
  names2: readonly string[],
): boolean {
  const exprs = normalizeAttrExprs(exprsInput);
  const lowerNames8 = [
    ...normalizeAttrNames(names).map((n) => n.toLowerCase()),
    ...normalizeAttrNames2(names2).map((n) => n.toLowerCase()),
  ];
  // Candidate variable names: the ext names that actually
  // resolve to slots 4..7 (an ext name shadowed by an earlier
  // first-set name of the same spelling resolves there instead).
  const candidates = new Set<string>();
  for (let slot = ATTR_EXT_SLOT_OFFSET; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
    const key = lowerNames8[slot];
    if (resolveAttrNameSlot(key, names, names2) === slot) candidates.add(key);
  }
  if (candidates.size === 0) return false;
  for (const expr of exprs) {
    if (expr.trim().length === 0) continue;
    const compiled = compileAttrExprForScan(expr, lowerNames8);
    if (!compiled.ok) continue;
    for (const candidate of candidates) {
      if (astReferencesVariable(compiled.ast, candidate)) return true;
    }
  }
  return false;
}

/** Do any of these expressions read the density variable den?
 *  (Phase 22 stage 1 — mirrors attrExprsReferenceSimVar.) */
export function attrExprsReferenceDensity(
  exprsInput: readonly string[] | unknown,
  names: readonly string[],
  names2: readonly string[] = [],
): boolean {
  const exprs = normalizeAttrExprs(exprsInput);
  const lowerNames8 = [
    ...normalizeAttrNames(names).map((n) => n.toLowerCase()),
    ...normalizeAttrNames2(names2).map((n) => n.toLowerCase()),
  ];
  for (const expr of exprs) {
    if (expr.trim().length === 0) continue;
    const compiled = compileAttrExprForScan(expr, lowerNames8);
    if (!compiled.ok) continue;
    if (astReferencesVariable(compiled.ast, DENSITY_VAR_NAME)) return true;
  }
  return false;
}

/** Do any of these expressions read a sim-quantity variable? */
export function attrExprsReferenceSimVar(
  exprsInput: readonly string[] | unknown,
  names: readonly string[],
  names2: readonly string[] = [],
): boolean {
  const exprs = normalizeAttrExprs(exprsInput);
  const lowerNames8 = [
    ...normalizeAttrNames(names).map((n) => n.toLowerCase()),
    ...normalizeAttrNames2(names2).map((n) => n.toLowerCase()),
  ];
  for (const expr of exprs) {
    if (expr.trim().length === 0) continue;
    const compiled = compileAttrExprForScan(expr, lowerNames8);
    if (!compiled.ok) continue;
    for (const simName of ATTR_SIM_VAR_NAMES) {
      if (astReferencesVariable(compiled.ast, simName)) return true;
    }
  }
  return false;
}

/**
 * Coerce arbitrary input into exactly 4 bake-time expression
 * strings (Phase BI). Non-strings become '' (no arithmetic) and
 * each entry is capped at the expression language's length
 * limit; '' is the identity element — with all four empty the
 * bake never touches the expression code path at all.
 */
export function normalizeAttrExprs(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : [];
  const exprs: string[] = [];
  for (let slot = 0; slot < ATTR_SLOT_COUNT; slot++) {
    const value = raw[slot];
    exprs.push(typeof value === 'string' ? value.slice(0, EXPRESSION_MAX_LENGTH) : '');
  }
  return exprs;
}

/** HOTSPOT-04 memoization: the signature key for an expression
 *  list — exactly `JSON.stringify(normalizeAttrExprs(input))`,
 *  which the render paths recomputed on every render. Config
 *  expression arrays are treated as immutable by the app, so the
 *  key is cached per array identity in a WeakMap (entries die
 *  with the array; nothing accumulates). Non-array inputs are
 *  computed directly. The returned string is byte-identical to
 *  the uncached expression. */
const attrExprsKeyCache = new WeakMap<object, string>();
export const attrExprsKeyCacheStats = { hits: 0, misses: 0 };

export function attrExprsKey(input: unknown): string {
  if (Array.isArray(input)) {
    const hit = attrExprsKeyCache.get(input);
    if (hit !== undefined) {
      attrExprsKeyCacheStats.hits += 1;
      return hit;
    }
    attrExprsKeyCacheStats.misses += 1;
    const key = JSON.stringify(normalizeAttrExprs(input));
    attrExprsKeyCache.set(input, key);
    return key;
  }
  return JSON.stringify(normalizeAttrExprs(input));
}

/** Coerce arbitrary input into exactly 4 valid sources. */
export function normalizeAttrSources(input: unknown): AttrSource[] {
  const raw = Array.isArray(input) ? input : [];
  const sources: AttrSource[] = [];
  for (let slot = 0; slot < ATTR_SLOT_COUNT; slot++) {
    const value = raw[slot];
    sources.push(
      typeof value === 'string' && (ATTR_SOURCES as readonly string[]).includes(value)
        ? (value as AttrSource)
        : DEFAULT_ATTR_SOURCES[slot],
    );
  }
  return sources;
}

/** Clamp a slot selector: -1 (off) or 0..3. Non-finite → -1. */
export function normalizeAttrSlot(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return -1;
  const slot = Math.round(value);
  return slot >= 0 && slot < ATTR_SLOT_COUNT ? slot : -1;
}

/**
 * Resolve the stage-2 re-evaluation interval (Phase BO, config
 * gpgpuAttrDynInterval): whole frames, clamped to 1..240.
 * Non-finite / non-number input resolves to 1 (every frame).
 */
export function resolveAttrDynInterval(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(240, Math.round(value)));
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * FIX-S4-NAN: a denominator floored with Math.max(x,
 * floor) still propagates NaN (Math.max returns NaN when
 * any argument is NaN), so one NaN config quantity used
 * to poison every value derived from it. NaN falls back
 * to the floor itself; finite values — Infinity
 * included — keep the exact previous behaviour.
 */
function flooredDenom(value: number, floor: number): number {
  return Number.isNaN(value) ? floor : Math.max(value, floor);
}

/**
 * The Particle Life hash (GLSL plHash in the velocity and points
 * shaders): the Phase DM vector hash11 of (index * 3.71 + 17.17),
 * the plHash seed composition. JS
 * doubles vs GLSL floats differ in the last bits, so this twin is
 * used for the 'hash' / 'species' attribute VALUES (where a 1-ulp
 * difference is invisible), never for cross-pass agreement — the
 * sim and the draw derive species inside GLSL on both sides.
 */

export function attrHash(index: number): number {
  return dmHash11(index * 3.71 + 17.17);
}

/** Species of a texel index, normalised to [0, 1] (plSpecies twin). */
export function attrSpeciesValue(index: number, speciesCount: number): number {
  const count = Math.max(2, Math.min(6, Math.round(speciesCount) || 4));
  const species = Math.min(Math.floor(attrHash(index + 17.17) * count), count - 1);
  return species / (count - 1);
}

export type AttrGroupMode = 'below' | 'above' | 'band';

/**
 * Group membership (Phase AK-2): 1 when the attribute value is in
 * the selected range, else 0; invert flips it. Boundaries are
 * inclusive on both sides — the GLSL twin composes the same test
 * from step() calls (step(av, high) is 1 exactly when av <= high).
 */
export function groupMembership(
  value: number,
  mode: AttrGroupMode,
  low: number,
  high: number,
  invert: boolean,
): number {
  let member: boolean;
  if (mode === 'below') member = value <= high;
  else if (mode === 'above') member = value >= low;
  else member = value >= low && value <= high;
  const m = member ? 1 : 0;
  return invert ? 1 - m : m;
}

export interface BuildAttributeDataArgs {
  texSize: number;
  /** Seeded initial positions (xyz + age), from buildGpgpuInitialData. */
  posData: Float32Array;
  /**
   * Seeded initial velocities (xyz + phase), from the same
   * build (Phase 18 stage 1): the bake-time value of the sim
   * variable vel. Absent = velocities read as 0.
   */
  velData?: Float32Array | null;
  ageMax: number;
  bounceRadius: number;
  /**
   * Density scale for the `den` expression variable
   * (Phase 22 stage 1): the SPH interaction radius and rest
   * density from config. Absent = the config defaults
   * (40 / 2.0). Only consulted when an expression reads den.
   */
  sphRadius?: number;
  sphRestDensity?: number;
  /** Particle Life species count (for the 'species' source). */
  speciesCount: number;
  /** Morph bake cloud (xyz + alpha) or null (for 'target'). */
  morphData?: Float32Array | null;
  /** World-units multiplier of the morph bake (for 'target'). */
  morphWorldScale?: number;
  /** Registered attribute point cloud (for 'data'). */
  cloud?: AttrPointCloud | null;
  names: string[];
  sources: AttrSource[];
  /**
   * Bake-time arithmetic per slot (Phase BI, config
   * gpgpuAttrExprs). An empty string means no arithmetic for
   * that slot; when ALL slots are empty the bake runs the
   * legacy path verbatim (the expression code is never
   * entered), which is the structural identity guarantee.
   */
  exprs?: readonly string[];
  /**
   * Colour drive slots (Phase CL): slots whose 'data' values
   * are baked RAW (sampleAttrColumnRaw) instead of normalised,
   * and which skip the bake-time expression stage (expressions
   * clamp to [0, 1] and would falsify the colour; the slots'
   * raw values still serve as variables for the OTHER slots'
   * expressions). Null / absent = the legacy bake verbatim.
   */
  colorRawSlots?: readonly number[] | null;
}

/**
 * Bake the attribute texture data (RGBA per texel, values 0..1).
 * A pure function of its arguments — the same inputs reproduce the
 * same texture bit-for-bit, which is what the deterministic render
 * relies on.
 */
export function buildAttributeData(args: BuildAttributeDataArgs): Float32Array {
  const { texSize, posData, ageMax, bounceRadius, speciesCount } = args;
  const names = normalizeAttrNames(args.names);
  const sources = normalizeAttrSources(args.sources);
  const count = texSize * texSize;
  const out = new Float32Array(count * ATTR_SLOT_COUNT);
  const radiusDenom = flooredDenom(bounceRadius, 0.001);
  const ageDenom = flooredDenom(ageMax, 0.001);
  const morphData = args.morphData ?? null;
  const morphScale = flooredDenom(args.morphWorldScale ?? 0, 0.001);
  const cloud = args.cloud ?? null;
  const colorRaw = new Set(args.colorRawSlots ?? []);
  // Bake-time arithmetic (Phase BI): compile each non-empty
  // slot expression ONCE per bake, with the slot names
  // (lowercased — the tokenizer lowercases identifiers) as the
  // extra variables. When every expression is empty this whole
  // block is skipped and the per-particle loop below runs the
  // legacy path verbatim, so the default bake is bit-identical.
  const exprs = normalizeAttrExprs(args.exprs);
  const hasExprs = exprs.some((expr) => expr.trim().length > 0);
  const lowerNames = hasExprs ? names.map((name) => name.toLowerCase()) : [];
  // Phase 18 stage 1: the sim-quantity names join the extra
  // variables, so a bake expression may read vel / age / rad
  // (the initial state — see ATTR_SIM_VAR_NAMES). Expressions
  // that never mention them evaluate exactly as before.
  const compiledExprs: (ExpressionCompileResult | null)[] = hasExprs
    ? exprs.map((expr) => (expr.trim().length > 0 ? compileExpression(expr, [...lowerNames, ...ATTR_SIM_VAR_NAMES, DENSITY_VAR_NAME]) : null))
    : [];
  // Density (Phase 22 stage 1): computed per particle only
  // when some compiled expression actually reads den.
  const usesDen = compiledExprs.some(
    (c) => c !== null && c.ok && astReferencesVariable(c.ast, DENSITY_VAR_NAME),
  );
  const velData = args.velData ?? null;
  for (let i = 0; i < count; i++) {
    const px = posData[i * 4] ?? 0;
    const py = posData[i * 4 + 1] ?? 0;
    const pz = posData[i * 4 + 2] ?? 0;
    const radius = clamp01(Math.sqrt(px * px + py * py + pz * pz) / radiusDenom);
    const values: number[] = [0, 0, 0, 0];
    for (let slot = 0; slot < ATTR_SLOT_COUNT; slot++) {
      let value = 0;
      switch (sources[slot]) {
        case 'hash':
          value = attrHash(i);
          break;
        case 'index':
          value = count > 1 ? i / (count - 1) : 0;
          break;
        case 'species':
          value = attrSpeciesValue(i, speciesCount);
          break;
        case 'radius':
          value = radius;
          break;
        case 'height':
          value = clamp01(py / radiusDenom * 0.5 + 0.5);
          break;
        case 'age':
          value = clamp01((posData[i * 4 + 3] ?? 0) / ageDenom);
          break;
        case 'target': {
          if (morphData) {
            const tx = morphData[i * 4] ?? 0;
            const ty = morphData[i * 4 + 1] ?? 0;
            const tz = morphData[i * 4 + 2] ?? 0;
            value = clamp01(Math.sqrt(tx * tx + ty * ty + tz * tz) / morphScale);
          }
          break;
        }
        case 'data':
          value = colorRaw.has(slot)
            ? sampleAttrColumnRaw(cloud, names[slot], i)
            : sampleAttrColumn(cloud, names[slot], i);
          break;
      }
      values[slot] = value;
    }
    // Density for this particle (Phase 22 stage 1): computed
    // once, only when an expression reads den.
    const denValue = usesDen
      ? densityNormalised(posData, texSize, i, args.sphRadius ?? 40, args.sphRestDensity ?? 2.0)
      : 0;
    if (hasExprs) {
      // Slots are processed in order 0 → 3. The environment for
      // slot k is: x = slot k's own source value, t = 0, and
      // each slot name → that slot's CURRENT value (slots
      // already processed hold their arithmetic result, the
      // rest — including slot k itself — hold their source
      // value). Duplicate names (after lowercasing) resolve to
      // the FIRST matching slot. A failed compile or a
      // non-finite result leaves the slot at its source value
      // (the Phase AJ fallback discipline: never throw, never
      // inject NaN); finite results are clamped to [0, 1].
      for (let slot = 0; slot < ATTR_SLOT_COUNT; slot++) {
        const compiled = compiledExprs[slot];
        if (!compiled || !compiled.ok || colorRaw.has(slot)) continue;
        const sourceValue = values[slot];
        const vars: Record<string, number> = { x: sourceValue, t: 0 };
        for (let s = 0; s < ATTR_SLOT_COUNT; s++) {
          const key = lowerNames[s];
          if (!(key in vars)) vars[key] = values[s];
        }
        // Sim quantities (Phase 18 stage 1): assigned AFTER the
        // slot names so the reserved names win over a slot that
        // happens to carry the same spelling (built-in wins).
        const sim = attrSimValues(
          px, py, pz, posData[i * 4 + 3] ?? 0,
          velData ? (velData[i * 4] ?? 0) : 0,
          velData ? (velData[i * 4 + 1] ?? 0) : 0,
          velData ? (velData[i * 4 + 2] ?? 0) : 0,
          ageMax, bounceRadius,
        );
        vars.vel = sim.vel;
        vars.age = sim.age;
        vars.rad = sim.rad;
        if (usesDen) vars.den = denValue;
        const result = evaluateCompiledExpressionWithVars(compiled.ast, vars);
        values[slot] = Number.isFinite(result) ? clamp01(result) : sourceValue;
      }
    }
    for (let slot = 0; slot < ATTR_SLOT_COUNT; slot++) {
      out[i * ATTR_SLOT_COUNT + slot] = values[slot];
    }
  }
  return out;
}

export interface BuildAttributeDataExtArgs {
  texSize: number;
  posData: Float32Array;
  velData?: Float32Array | null;
  ageMax: number;
  bounceRadius: number;
  /** Density scale for `den` (see BuildAttributeDataArgs). */
  sphRadius?: number;
  sphRestDensity?: number;
  speciesCount: number;
  morphData?: Float32Array | null;
  morphWorldScale?: number;
  cloud?: AttrPointCloud | null;
  /** The stage-1 bake output (slots 0..3) from buildAttributeData. */
  firstBake: Float32Array;
  names: string[];
  names2: string[];
  sources2: AttrSource[];
  /** Bake-time arithmetic for slots 4..7 (config gpgpuAttrExprs2). */
  exprs2?: readonly string[];
}

/**
 * Bake the ext slots 4..7 (Phase 18 stage 1) into their own
 * RGBA array (the second attribute texture's data). The source
 * switch is a twin of buildAttributeData's — same sources, same
 * values — reading the ext names / sources; the arithmetic
 * stage then evaluates the ext expressions in slot order
 * 4 → 7 against an environment of ALL eight slot names (slots
 * 0..3 hold their finished bake values from firstBake, slots
 * 4..7 their current values) plus x / t = 0 and the sim
 * quantities, with the same fallback discipline (failed compile
 * or non-finite result keeps the source value; finite results
 * clamp to [0, 1]). Pure like the stage-1 bake.
 */
export function buildAttributeDataExt(args: BuildAttributeDataExtArgs): Float32Array {
  const { texSize, posData, ageMax, bounceRadius, speciesCount } = args;
  const names = normalizeAttrNames(args.names);
  const names2 = normalizeAttrNames2(args.names2);
  const sources2 = normalizeAttrSources(args.sources2);
  const count = texSize * texSize;
  const out = new Float32Array(count * ATTR_SLOT_COUNT);
  const radiusDenom = flooredDenom(bounceRadius, 0.001);
  const ageDenom = flooredDenom(ageMax, 0.001);
  const morphData = args.morphData ?? null;
  const morphScale = flooredDenom(args.morphWorldScale ?? 0, 0.001);
  const cloud = args.cloud ?? null;
  const velData = args.velData ?? null;
  const firstBake = args.firstBake;
  const exprs2 = normalizeAttrExprs(args.exprs2);
  const hasExprs = exprs2.some((expr) => expr.trim().length > 0);
  const lowerNames8 = hasExprs
    ? [...names.map((n) => n.toLowerCase()), ...names2.map((n) => n.toLowerCase())]
    : [];
  const compiledExprs: (ExpressionCompileResult | null)[] = hasExprs
    ? exprs2.map((expr) => (expr.trim().length > 0 ? compileExpression(expr, [...lowerNames8, ...ATTR_SIM_VAR_NAMES, DENSITY_VAR_NAME]) : null))
    : [];
  const usesDenExt = compiledExprs.some(
    (c) => c !== null && c.ok && astReferencesVariable(c.ast, DENSITY_VAR_NAME),
  );
  for (let i = 0; i < count; i++) {
    const px = posData[i * 4] ?? 0;
    const py = posData[i * 4 + 1] ?? 0;
    const pz = posData[i * 4 + 2] ?? 0;
    const radius = clamp01(Math.sqrt(px * px + py * py + pz * pz) / radiusDenom);
    const values: number[] = [
      firstBake[i * 4] ?? 0,
      firstBake[i * 4 + 1] ?? 0,
      firstBake[i * 4 + 2] ?? 0,
      firstBake[i * 4 + 3] ?? 0,
      0, 0, 0, 0,
    ];
    for (let s = 0; s < ATTR_SLOT_COUNT; s++) {
      const slot = ATTR_EXT_SLOT_OFFSET + s;
      let value = 0;
      switch (sources2[s]) {
        case 'hash':
          value = attrHash(i);
          break;
        case 'index':
          value = count > 1 ? i / (count - 1) : 0;
          break;
        case 'species':
          value = attrSpeciesValue(i, speciesCount);
          break;
        case 'radius':
          value = radius;
          break;
        case 'height':
          value = clamp01(py / radiusDenom * 0.5 + 0.5);
          break;
        case 'age':
          value = clamp01((posData[i * 4 + 3] ?? 0) / ageDenom);
          break;
        case 'target': {
          if (morphData) {
            const tx = morphData[i * 4] ?? 0;
            const ty = morphData[i * 4 + 1] ?? 0;
            const tz = morphData[i * 4 + 2] ?? 0;
            value = clamp01(Math.sqrt(tx * tx + ty * ty + tz * tz) / morphScale);
          }
          break;
        }
        case 'data':
          value = sampleAttrColumn(cloud, names2[s], i);
          break;
      }
      values[slot] = value;
    }
    if (hasExprs) {
      for (let s = 0; s < ATTR_SLOT_COUNT; s++) {
        const slot = ATTR_EXT_SLOT_OFFSET + s;
        const compiled = compiledExprs[s];
        if (!compiled || !compiled.ok) continue;
        const sourceValue = values[slot];
        const vars: Record<string, number> = { x: sourceValue, t: 0 };
        for (let k = 0; k < ATTR_SLOT_COUNT_TOTAL; k++) {
          const key = lowerNames8[k];
          if (!(key in vars)) vars[key] = values[k];
        }
        const sim = attrSimValues(
          px, py, pz, posData[i * 4 + 3] ?? 0,
          velData ? (velData[i * 4] ?? 0) : 0,
          velData ? (velData[i * 4 + 1] ?? 0) : 0,
          velData ? (velData[i * 4 + 2] ?? 0) : 0,
          ageMax, bounceRadius,
        );
        vars.vel = sim.vel;
        vars.age = sim.age;
        vars.rad = sim.rad;
        if (usesDenExt) {
          vars.den = densityNormalised(
            posData, texSize, i,
            args.sphRadius ?? 40, args.sphRestDensity ?? 2.0,
          );
        }
        const result = evaluateCompiledExpressionWithVars(compiled.ast, vars);
        values[slot] = Number.isFinite(result) ? clamp01(result) : sourceValue;
      }
    }
    for (let s = 0; s < ATTR_SLOT_COUNT; s++) {
      out[i * ATTR_SLOT_COUNT + s] = values[ATTR_EXT_SLOT_OFFSET + s];
    }
  }
  return out;
}

/**
 * Do the channel mappings read an ext slot? The mappings
 * module (lib/gpgpuAttrMappings.ts) is the semantic source:
 * an entry consumes the ext texture exactly when it resolves
 * (source → target → writability → duplication, in that
 * order) and its source is an ext slot — the condition under
 * which buildAttrMappingFragment emits the uSrc2 reads. The
 * scan is mirrored here (rather than imported) because the
 * mappings module itself builds on this one; the parse
 * mirrors parseAttrMappings (malformed items dropped, the
 * 64-entry cap) and the resolution mirrors
 * resolveAttrMappings step for step.
 */
export function attrMappingsReferenceExtSlot(
  mappingsInput: unknown,
  names: readonly string[],
  names2: readonly string[],
): boolean {
  if (typeof mappingsInput !== 'string' || !mappingsInput) return false;
  let raw: unknown;
  try {
    raw = JSON.parse(mappingsInput);
  } catch {
    return false;
  }
  if (!Array.isArray(raw)) return false;
  const claimedTargets = new Set<number>();
  let parsed = 0;
  for (const item of raw) {
    if (parsed >= 64) break; // ATTR_MAPPINGS_MAX_ENTRIES
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    if (typeof e.from !== 'string' || typeof e.to !== 'string') continue;
    const from = e.from.trim();
    const to = e.to.trim();
    if (!from || !to) continue;
    if (e.expr !== undefined && typeof e.expr !== 'string') continue;
    parsed += 1;
    const fromSlot = resolveAttrNameSlot(from, names, names2);
    if (fromSlot < 0) continue;
    const toSlot = resolveAttrNameSlot(to, names, names2);
    if (toSlot < 0) continue;
    if (toSlot >= ATTR_EXT_SLOT_OFFSET) continue;
    if (claimedTargets.has(toSlot)) continue;
    claimedTargets.add(toSlot);
    if (fromSlot >= ATTR_EXT_SLOT_OFFSET) return true;
  }
  return false;
}

/**
 * Does the definition list read an ext slot? Definitions map
 * to slots by order (lib/gpgpuAttrDefs.ts), so a definition
 * whose expression references the name of a definition at
 * index 4..7 reads an extended slot. The extraction mirrors
 * orderAttrDefinitions: compile with every definition name,
 * references are the names the AST actually uses, and a
 * self-reference is not a dependency. The parse mirrors
 * parseAttrDefinitions / sanitizeAttrDefinition (name
 * trimmed to 64 chars, first duplicate wins, 32-entry cap);
 * the legacy-names fallback needs no scan because name-only
 * definitions have no expressions and reference nothing.
 */
export function attrDefinitionsReferenceExtSlot(definitionsInput: unknown): boolean {
  if (typeof definitionsInput !== 'string' || !definitionsInput) return false;
  let raw: unknown;
  try {
    raw = JSON.parse(definitionsInput);
  } catch {
    return false;
  }
  if (!Array.isArray(raw)) return false;
  const defs: { name: string; expression: string }[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (defs.length >= 32) break; // ATTR_DEFINITIONS_MAX
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 64) : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    defs.push({ name, expression: typeof r.expression === 'string' ? r.expression : '' });
  }
  const names = defs.map((d) => d.name);
  for (const def of defs) {
    if (!def.expression.trim()) continue;
    // U7-2 stage 1: the bake-environment names (the sim
    // quantities and den) are known variables to a
    // definition expression, exactly as in
    // orderAttrDefinitions — without them an expression
    // reading one failed to compile here and its ext
    // references were missed.
    const compiled = compileExpression(def.expression, [...names, ...ATTR_SIM_VAR_NAMES, DENSITY_VAR_NAME]);
    if (!compiled.ok) continue;
    for (let idx = ATTR_EXT_SLOT_OFFSET; idx < ATTR_SLOT_COUNT_TOTAL && idx < names.length; idx++) {
      if (names[idx] !== def.name && astReferencesVariable(compiled.ast, names[idx])) return true;
    }
  }
  return false;
}

/**
 * Whether the ext attribute texture (slots 4..7) has any
 * reader at all: an enabled GPU pass (dynamic / feedback /
 * chain) whose expressions reference an ext slot name, a
 * channel mapping that reads an ext slot as its source, or
 * a definition whose expression references a definition
 * sitting in an ext slot. While this is false the runtime
 * never builds the second texture, so an untouched config
 * pays nothing (the build-only-while-consumed discipline of
 * the first texture, extended).
 */
export function resolveAttrExtConsumers(
  config: Pick<
    ParticleConfig,
    | 'gpgpuAttrDynEnabled'
    | 'gpgpuAttrFeedbackEnabled'
    | 'gpgpuAttrChainEnabled'
    | 'gpgpuAttrExprs'
    | 'gpgpuAttrChainExprs'
    | 'gpgpuAttrNames'
    | 'gpgpuAttrNames2'
    | 'gpgpuAttrMappings'
    | 'gpgpuAttrDefinitions'
  >,
): boolean {
  const names = normalizeAttrNames(config.gpgpuAttrNames);
  const names2 = normalizeAttrNames2(config.gpgpuAttrNames2);
  if (
    (config.gpgpuAttrDynEnabled || config.gpgpuAttrFeedbackEnabled)
    && attrExprsReferenceExtSlot(config.gpgpuAttrExprs, names, names2)
  ) {
    return true;
  }
  if (
    config.gpgpuAttrChainEnabled
    && attrExprsReferenceExtSlot(config.gpgpuAttrChainExprs, names, names2)
  ) {
    return true;
  }
  if (attrMappingsReferenceExtSlot(config.gpgpuAttrMappings, names, names2)) {
    return true;
  }
  if (attrDefinitionsReferenceExtSlot(config.gpgpuAttrDefinitions)) {
    return true;
  }
  // U7-2 stage 1 note: a definition merely OCCUPYING an
  // ext slot is deliberately NOT a consumer here — this
  // resolution is reader-based (the fix-s4 pins). The
  // definition application's write side is served by the
  // runtime's own local ext build inside the first bake
  // effect, keyed on the span walk, not by this texture.
  return false;
}

export interface AttrConsumers {
  /** Points readout: size driven by a slot (slot >= 0, amount != 0). */
  sizeActive: boolean;
  /** Points readout: brightness driven by a slot. */
  brightActive: boolean;
  /** Velocity pass: built-in force delta scaled by a slot. */
  forceActive: boolean;
  /** Velocity pass: group gate enabled (attribute texture needed). */
  groupActive: boolean;
  /** Points readout: colour drive enabled AND all three colour
   *  names assigned to slots (Phase CL). */
  colorActive: boolean;
  /** Position pass: named-group kill enabled AND a group
   *  referenced (Phase DG). Non-members respawn. */
  groupKillActive: boolean;
  /** Points readout: named-group colour gating enabled AND a
   *  group referenced AND the colour drive itself active
   *  (Phase DG). The attribute colour applies to members only. */
  groupColorActive: boolean;
  /** Velocity pass: crowd steering state mode (Phase 20 stage 2)
   *  reads a slot to switch between its two targets. */
  steerStateActive: boolean;
  /** Any consumer at all — the attribute texture is built only then. */
  anyActive: boolean;
}

/**
 * Which consumers a config actually engages. A drive is active
 * only when its slot is selected AND its amount is non-zero, so
 * both the "off" states keep the passes on their legacy paths.
 */
export function resolveAttrConsumers(
  config: Pick<
    ParticleConfig,
    | 'gpgpuAttrSizeSlot'
    | 'gpgpuAttrSizeAmount'
    | 'gpgpuAttrBrightSlot'
    | 'gpgpuAttrBrightAmount'
    | 'gpgpuAttrForceSlot'
    | 'gpgpuAttrForceAmount'
    | 'gpgpuGroupEnabled'
    | 'gpgpuGroupRef'
    | 'gpgpuGroupKillEnabled'
    | 'gpgpuGroupColorEnabled'
    | 'gpgpuAttrColorEnabled'
    | 'gpgpuAttrNames'
    | 'gpgpuSteerSeekEnabled'
    | 'gpgpuSteerSeekMode'
  >,
): AttrConsumers {
  const sizeActive = normalizeAttrSlot(config.gpgpuAttrSizeSlot) >= 0 && (config.gpgpuAttrSizeAmount || 0) !== 0;
  const brightActive = normalizeAttrSlot(config.gpgpuAttrBrightSlot) >= 0 && (config.gpgpuAttrBrightAmount || 0) !== 0;
  const forceActive = normalizeAttrSlot(config.gpgpuAttrForceSlot) >= 0 && (config.gpgpuAttrForceAmount || 0) !== 0;
  // Phase CV: a named-group reference also activates the group
  // consumer (its membership is baked into a texture the gate
  // samples instead of the legacy predicate). An empty ref keeps
  // exactly the Phase AK behaviour.
  const groupActive = !!config.gpgpuGroupEnabled
    || (typeof config.gpgpuGroupRef === 'string' && config.gpgpuGroupRef.length > 0);
  const colorActive = !!config.gpgpuAttrColorEnabled
    && resolveAttrColorSlots(normalizeAttrNames(config.gpgpuAttrNames)) !== null;
  // Phase DG: the group kill / group colour consumers ride the
  // shared reference. Without a reference there is no group, so
  // both stay inactive and the passes keep their legacy paths.
  const hasGroupRef = typeof config.gpgpuGroupRef === 'string' && config.gpgpuGroupRef.length > 0;
  const groupKillActive = !!config.gpgpuGroupKillEnabled && hasGroupRef;
  const groupColorActive = !!config.gpgpuGroupColorEnabled && hasGroupRef && colorActive;
  // Phase 20 stage 2: the steering state mode is a velocity-pass
  // slot reader like the force drive — it needs the texture
  // built and the velocity pass's uAttrEnabled raised.
  const steerStateActive = !!config.gpgpuSteerSeekEnabled && config.gpgpuSteerSeekMode === 'state';
  return {
    sizeActive,
    brightActive,
    forceActive,
    groupActive,
    colorActive,
    groupKillActive,
    groupColorActive,
    steerStateActive,
    anyActive: sizeActive || brightActive || forceActive || groupActive || colorActive || steerStateActive,
  };
}

/**
 * Integrated dependency classification for one attribute
 * expression SET (CGROUP-C3-ATTRDYN-STATIC-HOLD).
 *
 * The dyn / chain stages evaluate a set of four slot
 * expressions as one pass over one texture, so the operative
 * granularity for "may this output be held instead of
 * re-evaluated" is the set: if ANY compilable expression in
 * the set reads a dynamic input, the set is dynamic (the
 * safe-side fold — the pass redraws the whole texture, so a
 * single dynamic slot makes the whole output time-varying).
 *
 * The per-input predicates already exist in isolation
 * (attrExprsReferenceSimVar / attrExprsReferenceDensity above,
 * the builders' astUsesSimVar / astUsesDensityVar); this is
 * the bundle they were missing, plus the one classification
 * that existed nowhere: reads of `t`. In the dyn / chain /
 * feedback generators `t` resolves to uTime (the sim clock),
 * so an expression reading only `t` changes every frame even
 * though it reads no sim variable and no density — a static
 * determination that forgets `t` would hold a moving value.
 *
 * The scan compiles with compileAttrExprForScan, whose
 * extraVars are the union of every generator's bindings
 * (both name sets, the sim names, den, p). The dynamic names
 * are all reserved (a slot can never carry one — see
 * ATTR_EXPR_RESERVED_NAMES), so no dynamic read can hide
 * behind a slot name, and a read the scan sees but a given
 * generator would not bind (e.g. `p` outside the feedback
 * stage, where the expression fails to compile and the slot
 * keeps its bake value) only ever classifies the set MORE
 * dynamic — the safe direction.
 *
 * A slot whose expression fails to compile contributes no
 * reads: every generator skips it the same way (the slot
 * keeps its bake value, which is part of the static input).
 * `x` and slot / ext-slot reads are reads of the input
 * textures themselves — static inputs, tracked by the
 * wiring through texture identity, not by this class.
 */
export interface AttrExprDependencyClass {
  /** Any compilable expression reads `t` (the sim clock). */
  readsTime: boolean;
  /** Any compilable expression reads vel / age / rad. */
  readsSim: boolean;
  /** Any compilable expression reads `den`. */
  readsDensity: boolean;
  /** Any compilable expression reads the feedback variable `p`. */
  readsFeedback: boolean;
  /** At least one non-empty expression compiled. */
  anyCompilable: boolean;
  /**
   * The set's output is a pure function of the bake
   * textures: at least one expression compiles and no
   * compilable expression reads t, a sim variable, den
   * or p. Only then may the wiring hold the output across
   * frames (see attrPassShouldRun).
   */
  isStatic: boolean;
}

export function classifyAttrExprDeps(
  exprsInput: readonly string[] | unknown,
  names: readonly string[],
  names2: readonly string[] = [],
): AttrExprDependencyClass {
  const exprs = normalizeAttrExprs(exprsInput);
  const lowerNames8 = [
    ...normalizeAttrNames(names).map((n) => n.toLowerCase()),
    ...normalizeAttrNames2(names2).map((n) => n.toLowerCase()),
  ];
  let readsTime = false;
  let readsSim = false;
  let readsDensity = false;
  let readsFeedback = false;
  let anyCompilable = false;
  for (const expr of exprs) {
    if (expr.trim().length === 0) continue;
    const compiled = compileAttrExprForScan(expr, lowerNames8);
    if (!compiled.ok) continue;
    anyCompilable = true;
    if (astReferencesVariable(compiled.ast, 't')) readsTime = true;
    for (const simName of ATTR_SIM_VAR_NAMES) {
      if (astReferencesVariable(compiled.ast, simName)) {
        readsSim = true;
        break;
      }
    }
    if (astReferencesVariable(compiled.ast, DENSITY_VAR_NAME)) readsDensity = true;
    if (astReferencesVariable(compiled.ast, 'p')) readsFeedback = true;
  }
  return {
    readsTime,
    readsSim,
    readsDensity,
    readsFeedback,
    anyCompilable,
    isStatic: anyCompilable && !readsTime && !readsSim && !readsDensity && !readsFeedback,
  };
}

/**
 * The execution gate for one attribute subpass under the
 * static hold (CGROUP-C3-ATTRDYN-STATIC-HOLD).
 *
 * A non-static set keeps the legacy cadence EXACTLY: run on
 * frame-counter multiples of the user interval, hold the
 * output between runs. The user interval
 * (gpgpuAttrDynInterval) remains a floor for every set —
 * nothing ever evaluates more often than it allows.
 *
 * A static set's output is a pure function of its input
 * textures (classifyAttrExprDeps), so re-evaluating it while
 * the inputs are unchanged reproduces the identical texture
 * and the run is pure waste: it runs only when it has not
 * run since the pass was (re)built, or when an input changed
 * — an input texture's identity changed (a rebake mints a
 * fresh DataTexture, so identity IS the bake generation), or
 * an upstream stage re-evaluated since this pass last ran
 * (the wiring folds that into `inputChanged` through a run
 * sequence, because an upstream pass's output texture keeps
 * its identity across re-evaluations).
 */
export interface AttrPassHoldGateInput {
  /** The pass's own frame counter (increments once per frame while the pass stands). */
  frame: number;
  /** The resolved user interval (>= 1). */
  interval: number;
  /** The set classified static, composed with upstream staticness for the chain / mapping stages. */
  staticHold: boolean;
  /** The pass has produced an output since it was (re)built. */
  hasOutput: boolean;
  /** An input texture identity changed, or an upstream stage re-evaluated, since this pass last ran. */
  inputChanged: boolean;
}

export function attrPassShouldRun(gate: AttrPassHoldGateInput): boolean {
  if (!gate.staticHold) {
    return gate.frame % gate.interval === 0;
  }
  return !gate.hasOutput || gate.inputChanged;
}
