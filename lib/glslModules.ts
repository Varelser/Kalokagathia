/**
 * Multi-stage GLSL modules (U7-2 stage 3, UE5 #29).
 *
 * One authored part — a module — that holds entries into
 * several GLSL injection points at once, across the spawn,
 * update and drawing stages. Before this unit a snippet
 * lived at exactly one point: the shared-snippet grammar
 * (lib/glslSharedSnippets.ts) lets one definition be reused
 * at many points, but no single part could carry its own
 * per-stage entries as one named, validated whole.
 *
 * A module definition is data:
 *
 *   { id, entries: [{ pointId, code }, ...] }
 *
 * — one entry per injection point it touches (a point may
 * appear at most once). The layer provides:
 *
 *   - a registry on the same discipline as the point
 *     registry in lib/glslInjection.ts (last wins, warned);
 *   - structural validation that refuses a definition
 *     wholesale with a reason (bad id, no entries, a
 *     duplicated point, code over the point's own cap);
 *   - collation against the live point registry: each
 *     entry resolves to its point's stage, the covered
 *     stage list is derived, and an unknown point is
 *     reported — never silently dropped;
 *   - a document grammar (parse / serialize, JSON) so a
 *     set of modules can be stored as one document. The
 *     grammar lives inside the document alone: no config
 *     key is added by this unit;
 *   - per-entry snippet resolution under the CONSUMING
 *     point's own forbidden-token list: the entry is
 *     scanned against that list first, then expansion
 *     delegates to resolveGlslSnippet (the reasons are
 *     contract-specific and stay with the point, exactly
 *     as the shared-snippet wiring does). This layer
 *     invents no token list of its own.
 *
 * Pure functions only — no UI, no config keys, no
 * execution-path wiring.
 */

import {
  getGlslInjection,
  resolveGlslSnippet,
  validateGlslSnippet,
  GLSL_INJECTION_STAGES,
  GLSL_SNIPPET_MAX_LENGTH,
  type GlslForbiddenToken,
  type GlslInjectionContract,
  type GlslInjectionStage,
  type GlslSnippetResolution,
} from './glslInjection';
import type { GlslSharedSnippetSet } from './glslSharedSnippets';

// ---------------------------------------------------------------------------
// The definition shape
// ---------------------------------------------------------------------------

export interface GlslModuleEntry {
  /** An injection point id (a contract id of
   *  lib/glslInjection.ts), e.g. 'gpgpu-spawn-glsl'. */
  pointId: string;
  /** The snippet for that point, in the point's own
   *  snippet form (may carry `// @use` directives). */
  code: string;
}

export interface GlslModuleDef {
  id: string;
  entries: readonly GlslModuleEntry[];
}

export const GLSL_MODULE_ID_MAX_LENGTH = 64;
const MODULE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** A module holds at most one entry per point; the cap
 *  keeps a document entry sane (points number in the
 *  dozens at most). */
export const GLSL_MODULE_MAX_ENTRIES = 32;

export const GLSL_MODULE_DOCUMENT_MAX_CHARS = 200_000;
export const GLSL_MODULE_FORMAT = 'glsl-modules-v1';

// ---------------------------------------------------------------------------
// Structural validation (refuse wholesale, with a reason)
// ---------------------------------------------------------------------------

export interface GlslModuleValidation {
  ok: boolean;
  error?: string;
}

export function validateGlslModuleDef(def: unknown): GlslModuleValidation {
  if (typeof def !== 'object' || def === null || Array.isArray(def)) {
    return { ok: false, error: 'モジュール定義がオブジェクトではありません' };
  }
  const record = def as Record<string, unknown>;
  if (typeof record.id !== 'string'
    || record.id.length === 0
    || record.id.length > GLSL_MODULE_ID_MAX_LENGTH
    || !MODULE_ID_PATTERN.test(record.id)) {
    return { ok: false, error: `モジュール id が不正です: ${String(record.id)}` };
  }
  if (!Array.isArray(record.entries) || record.entries.length === 0) {
    return { ok: false, error: `モジュール '${record.id}' に入口がありません` };
  }
  if (record.entries.length > GLSL_MODULE_MAX_ENTRIES) {
    return { ok: false, error: `モジュール '${record.id}' の入口が多すぎます（最大 ${GLSL_MODULE_MAX_ENTRIES} 件）` };
  }
  const seen = new Set<string>();
  for (const raw of record.entries) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { ok: false, error: `モジュール '${record.id}' の入口がオブジェクトではありません` };
    }
    const entry = raw as Record<string, unknown>;
    if (typeof entry.pointId !== 'string' || entry.pointId.length === 0) {
      return { ok: false, error: `モジュール '${record.id}' の入口に pointId がありません` };
    }
    if (typeof entry.code !== 'string') {
      return { ok: false, error: `モジュール '${record.id}' の入口 '${entry.pointId}' の code が文字列ではありません` };
    }
    if (seen.has(entry.pointId)) {
      return { ok: false, error: `モジュール '${record.id}' に差し込み口 '${entry.pointId}' の入口が重複しています` };
    }
    seen.add(entry.pointId);
    // When the point is registered, its own length cap is
    // part of the structural contract (the token scan stays
    // with the consuming point, at resolution time).
    const contract = getGlslInjection(entry.pointId);
    if (contract) {
      const lengthCheck = validateGlslSnippet(entry.code, [], contract.maxLength);
      if (!lengthCheck.ok) {
        return { ok: false, error: `モジュール '${record.id}' の入口 '${entry.pointId}': ${lengthCheck.error}` };
      }
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// The registry (same discipline as the point registry)
// ---------------------------------------------------------------------------

const MODULE_REGISTRY = new Map<string, GlslModuleDef>();

/**
 * Register a module definition. Structurally invalid
 * definitions are refused (warned, not stored) and the
 * call returns false. Re-registering an id keeps the
 * last-wins behaviour of the point registry, with the
 * same development warning.
 */
export function registerGlslModule(def: GlslModuleDef): boolean {
  const validation = validateGlslModuleDef(def);
  if (!validation.ok) {
    if (typeof console !== 'undefined') {
      console.warn(`[glslModules] refusing invalid module definition: ${validation.error}`);
    }
    return false;
  }
  if (MODULE_REGISTRY.has(def.id) && typeof console !== 'undefined') {
    console.warn(`[glslModules] duplicate registration for '${def.id}' — the later definition wins`);
  }
  MODULE_REGISTRY.set(def.id, def);
  return true;
}

export function getGlslModule(id: string): GlslModuleDef | undefined {
  return MODULE_REGISTRY.get(id);
}

export function listGlslModules(): GlslModuleDef[] {
  return Array.from(MODULE_REGISTRY.values());
}

// ---------------------------------------------------------------------------
// Collation against the live point registry
// ---------------------------------------------------------------------------

export interface GlslModuleEntryCollation {
  pointId: string;
  /** The point's stage, or null when the point is not
   *  registered (reported in unknownPointIds). */
  stage: GlslInjectionStage | null;
  contract: GlslInjectionContract | null;
}

export interface GlslModuleCollation {
  moduleId: string;
  entries: GlslModuleEntryCollation[];
  /** Distinct covered stages, in the foundation's stage
   *  order. Only registered points contribute. */
  stages: GlslInjectionStage[];
  /** Entry point ids with no registered contract. */
  unknownPointIds: string[];
}

export function collateGlslModule(def: GlslModuleDef): GlslModuleCollation {
  const entries: GlslModuleEntryCollation[] = [];
  const unknownPointIds: string[] = [];
  const covered = new Set<GlslInjectionStage>();
  for (const entry of def.entries) {
    const contract = getGlslInjection(entry.pointId) ?? null;
    if (contract) {
      covered.add(contract.stage);
    } else {
      unknownPointIds.push(entry.pointId);
    }
    entries.push({ pointId: entry.pointId, stage: contract?.stage ?? null, contract });
  }
  return {
    moduleId: def.id,
    entries,
    stages: GLSL_INJECTION_STAGES.filter((stage) => covered.has(stage)),
    unknownPointIds,
  };
}

/** The module's entry for one point, or null. */
export function glslModuleEntryForPoint(
  def: GlslModuleDef,
  pointId: string,
): GlslModuleEntry | null {
  return def.entries.find((entry) => entry.pointId === pointId) ?? null;
}

/** The stages a module holds entries into (registered
 *  points only), in the foundation's stage order. */
export function glslModuleStages(def: GlslModuleDef): GlslInjectionStage[] {
  return collateGlslModule(def).stages;
}

// ---------------------------------------------------------------------------
// Per-entry resolution
// ---------------------------------------------------------------------------

/**
 * Resolve one module entry's snippet against a shared
 * definition set, under the consuming point's own
 * forbidden-token list. The length cap is the point
 * contract's own when the point is registered, else the
 * shared default. The module layer adds nothing to the
 * scan: the verdict is the point's own, exactly as if the
 * snippet had been written at the point directly.
 */
export function resolveGlslModuleEntry(
  entry: GlslModuleEntry,
  defs: GlslSharedSnippetSet,
  forbiddenTokens: readonly GlslForbiddenToken[],
): GlslSnippetResolution {
  const contract = getGlslInjection(entry.pointId);
  const maxLength = contract?.maxLength ?? GLSL_SNIPPET_MAX_LENGTH;
  // The shared resolver validates the EXPANDED body: a code
  // with no @use directive resolves to itself unchecked.
  // The entry itself is therefore scanned against the
  // point's token list and cap first, so a forbidden token
  // is refused whether or not the entry uses directives.
  const ownCheck = validateGlslSnippet(entry.code, forbiddenTokens, maxLength);
  if (!ownCheck.ok) return { ok: false, error: ownCheck.error };
  return resolveGlslSnippet(entry.code, defs, forbiddenTokens, maxLength);
}

// ---------------------------------------------------------------------------
// Document grammar (JSON; refuse wholesale with a reason)
// ---------------------------------------------------------------------------

export interface GlslModulesDocument {
  format: typeof GLSL_MODULE_FORMAT;
  modules: GlslModuleDef[];
}

export type GlslModulesParseResult =
  | { ok: true; modules: GlslModuleDef[] }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse a glsl-modules-v1 document. Any defect — bad JSON,
 * a wrong format tag, a duplicate module id, a
 * structurally invalid definition — refuses the whole
 * document with a reason; nothing is partially applied.
 */
export function parseGlslModulesDocument(text: string): GlslModulesParseResult {
  if (typeof text !== 'string' || text.length === 0) {
    return { ok: false, error: '文書が空です' };
  }
  if (text.length > GLSL_MODULE_DOCUMENT_MAX_CHARS) {
    return { ok: false, error: `文書が長すぎます（最大 ${GLSL_MODULE_DOCUMENT_MAX_CHARS} 文字）` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSON として読めません' };
  }
  if (!isRecord(parsed) || parsed.format !== GLSL_MODULE_FORMAT || !Array.isArray(parsed.modules)) {
    return { ok: false, error: `形式が ${GLSL_MODULE_FORMAT} ではありません` };
  }
  const modules: GlslModuleDef[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.modules) {
    const validation = validateGlslModuleDef(raw);
    if (!validation.ok) return { ok: false, error: validation.error as string };
    const def = raw as unknown as GlslModuleDef;
    if (seen.has(def.id)) {
      return { ok: false, error: `モジュール id が重複しています: ${def.id}` };
    }
    seen.add(def.id);
    modules.push({
      id: def.id,
      entries: def.entries.map((entry) => ({ pointId: entry.pointId, code: entry.code })),
    });
  }
  return { ok: true, modules };
}

/**
 * Serialise a set of module definitions into a
 * glsl-modules-v1 document. Throws on a structurally
 * invalid definition or a duplicate id (the same
 * discipline as serializePipelineGraph): a document that
 * could not be parsed back is never written.
 */
export function serializeGlslModulesDocument(modules: readonly GlslModuleDef[]): string {
  const seen = new Set<string>();
  for (const def of modules) {
    const validation = validateGlslModuleDef(def);
    if (!validation.ok) throw new Error(validation.error);
    if (seen.has(def.id)) throw new Error(`モジュール id が重複しています: ${def.id}`);
    seen.add(def.id);
  }
  const document: GlslModulesDocument = {
    format: GLSL_MODULE_FORMAT,
    modules: modules.map((def) => ({
      id: def.id,
      entries: def.entries.map((entry) => ({ pointId: entry.pointId, code: entry.code })),
    })),
  };
  return JSON.stringify(document, null, 2);
}
