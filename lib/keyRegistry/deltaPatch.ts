// Delta Patch file format — TypeScript port of the Phase 1D
// format (registry-phase45 impl1d/delta_patch.mjs), spec §1.3:
// whole-key replacement only (no per-element array patching),
// sentinel values ('[]'/'{}') must be listed in
// explicitEmptySentinels, composition follows the fixed
// category order via diff.ts resolveLayers. This is an
// export/import tool format; the preset internal format is
// unchanged (migration is a separate decision gated on an
// equivalence check over the preset library).
import type { KeyRegistryEntry } from './index';
import { canonicalValue, resolveLayers, type ConfigState, type ResolvedLayers } from './diff';
import { sha256Hex } from './sha256';

export const PATCH_FORMAT = 'kalokagathia-delta-patch';
export const PATCH_VERSION = 1;
export const CATEGORIES = ['geometry', 'physics', 'field', 'optics', 'camera', 'composite'];

export interface DeltaPatch {
  format: string;
  version: number;
  id: string;
  category: string;
  explicitEmptySentinels: string[];
  ops: ConfigState;
  hash?: string;
}

function canonicalOps(ops: ConfigState | null | undefined): ConfigState {
  const o: ConfigState = {};
  // defineProperty: a '__proto__' key must land as an own property,
  // not as the prototype (plain assignment silently lost the key).
  for (const k of Object.keys(ops ?? {}).sort()) {
    Object.defineProperty(o, k, {
      value: canonicalValue((ops ?? {})[k]),
      enumerable: true, writable: true, configurable: true,
    });
  }
  return o;
}

/** Canonical patch hash: sha256 of the canonical JSON of {category, float32-normalised ops}. */
export function patchHash(patch: Pick<DeltaPatch, 'category' | 'ops'>): string {
  const canonicalJson = JSON.stringify({ category: patch.category, ops: canonicalOps(patch.ops) });
  return sha256Hex(canonicalJson);
}

function primitiveTypeOk(t: string, v: unknown): boolean | null {
  if (t === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (t === 'boolean') return typeof v === 'boolean';
  if (t === 'string') return typeof v === 'string';
  if (t === 'array') return Array.isArray(v);
  if (t === 'object') return v !== null && typeof v === 'object' && !Array.isArray(v);
  if (t === 'null') return v === null;
  if (t === 'undefined') return v === undefined;
  return null; // Not a primitive type name.
}

function typeOk(entry: KeyRegistryEntry, v: unknown): boolean {
  const t = entry.type;
  const single = typeof t === 'string' ? primitiveTypeOk(t, v) : null;
  if (single !== null) return single;
  if (typeof t === 'string' && t.includes('|')) {
    // Union: validate member by member. Quoted literals match exactly,
    // null/undefined and primitive type names keep their meaning. A
    // union with no interpretable member (named types only) defers.
    let interpretable = false;
    for (const rawMember of t.split('|')) {
      const member = rawMember.trim();
      const lit = /^'([^']*)'$/.exec(member);
      if (lit) {
        interpretable = true;
        if (v === lit[1]) return true;
        continue;
      }
      const prim = primitiveTypeOk(member, v);
      if (prim !== null) {
        interpretable = true;
        if (prim) return true;
      }
    }
    return interpretable ? false : true;
  }
  return true; // Uninterpretable types defer to range validation below.
}

export interface PatchValidation {
  ok: boolean;
  errors: string[];
}

/** Registry-checked validation. Problems come back as {ok:false, errors} rather than exceptions. */
export function validatePatch(patch: DeltaPatch | null | undefined, entries: readonly KeyRegistryEntry[]): PatchValidation {
  const errors: string[] = [];
  if (!patch || typeof patch !== 'object') return { ok: false, errors: ['patch is not an object'] };
  if (patch.format !== PATCH_FORMAT) errors.push(`format must be ${PATCH_FORMAT}`);
  if (patch.version !== PATCH_VERSION) errors.push(`version must be ${PATCH_VERSION}`);
  if (!patch.id || typeof patch.id !== 'string') errors.push('id is required (string)');
  if (!CATEGORIES.includes(patch.category)) errors.push(`category must be one of ${CATEGORIES.join('/')}`);
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const sentinels = new Set(patch.explicitEmptySentinels ?? []);
  for (const s of sentinels) if (!Object.prototype.hasOwnProperty.call(patch.ops ?? {}, s)) errors.push(`explicitEmptySentinels lists ${s} but it is not in ops`);
  for (const [k, v] of Object.entries(patch.ops ?? {})) {
    const e = byKey.get(k);
    if (!e) { errors.push(`unknown key: ${k}`); continue; }
    // A sentinel string on an array/object key is the explicit-empty
    // marker, not a typed value: the sentinel rule below judges it.
    // Without this exemption a correctly declared sentinel always
    // failed the type check first and could never validate.
    const sentinelShaped = (v === '[]' || v === '{}') && (e.type === 'array' || e.type === 'object')
      && (sentinels.has(k) || e.persistence?.emptySentinelConfirmed === true);
    if (!sentinelShaped && !typeOk(e, v)) errors.push(`type mismatch: ${k} expects ${e.type}`);
    if (e.range && typeof v === 'number') {
      // theme2 (2-A): min/max/step are individually optional (open-ended
      // numeric inputs carry no max; clamp ranges carry no step), and a
      // discrete range carries allowedValues instead of bounds. Each
      // present constraint is enforced; absent ones constrain nothing.
      if (typeof e.range.min === 'number' && v < e.range.min) errors.push(`out of range: ${k}=${v} not in [${e.range.min}, ${e.range.max}]`);
      if (typeof e.range.max === 'number' && v > e.range.max) errors.push(`out of range: ${k}=${v} not in [${e.range.min}, ${e.range.max}]`);
      if (Array.isArray(e.range.allowedValues) && !e.range.allowedValues.includes(v)) errors.push(`out of range: ${k}=${v} not in allowedValues [${e.range.allowedValues.join(', ')}]`);
    }
    if (e.persistence?.emptySentinelConfirmed && (v === '[]' || v === '{}') && !sentinels.has(k)) {
      errors.push(`sentinel value for ${k} must be listed in explicitEmptySentinels`);
    }
  }
  if (patch.hash !== undefined && patch.hash !== patchHash(patch)) errors.push('hash mismatch');
  return { ok: errors.length === 0, errors };
}

export function createPatch(
  init: { id: string; category: string; ops: ConfigState; explicitEmptySentinels?: string[] },
  entries: readonly KeyRegistryEntry[],
): DeltaPatch {
  const patch: DeltaPatch = {
    format: PATCH_FORMAT, version: PATCH_VERSION, id: init.id, category: init.category,
    explicitEmptySentinels: [...(init.explicitEmptySentinels ?? [])].sort(), ops: canonicalOps(init.ops),
  };
  patch.hash = patchHash(patch);
  const v = validatePatch(patch, entries);
  if (!v.ok) throw new Error(`invalid patch: ${v.errors.join('; ')}`);
  return patch;
}

/** Canonical serialization (keys sorted; re-reading yields the same hash). */
export function serializePatch(patch: DeltaPatch): string {
  const ordered: DeltaPatch = {
    format: patch.format, version: patch.version, id: patch.id, category: patch.category,
    explicitEmptySentinels: [...(patch.explicitEmptySentinels ?? [])].sort(),
    ops: canonicalOps(patch.ops), hash: patch.hash ?? patchHash(patch),
  };
  return JSON.stringify(ordered, null, 2) + '\n';
}

export function parsePatch(text: string, entries: readonly KeyRegistryEntry[]): DeltaPatch {
  const patch = JSON.parse(text) as DeltaPatch;
  const v = validatePatch(patch, entries);
  if (!v.ok) throw new Error(`invalid patch file: ${v.errors.join('; ')}`);
  return patch;
}

/** Apply patch files under the §1.3 composition (Defaults -> Base -> Category order -> User). */
export function applyPatchFiles(
  entries: readonly KeyRegistryEntry[],
  basePreset: ConfigState,
  patches: DeltaPatch[],
  userEdits: ConfigState,
): ResolvedLayers {
  const stack = (patches ?? []).map((p) => ({ id: p.id, category: p.category, ops: p.ops }));
  return resolveLayers(entries, basePreset, stack, userEdits);
}
