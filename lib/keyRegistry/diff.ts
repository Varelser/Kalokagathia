// Diff filter + recipe canonical hash + layer composition —
// TypeScript port of the Phase 1B diff module (registry-phase45
// impl/diff.mjs), implementing spec §1.3: whole-key replacement
// only, category order fixed (geometry < physics < field <
// optics < camera < composite), provenance and conflicts
// recorded, and the recipe hash taken over float32-normalised
// values so the same effective settings always hash identically.
// Tooling only for now (export/import); the preset internal
// format is unchanged.
import type { KeyRegistryEntry } from './index';
import { sha256Hex } from './sha256';

export type ConfigState = Record<string, unknown>;

export function isChanged(entry: KeyRegistryEntry, current: unknown, rawFromReader?: string): boolean {
  const d = entry.default;
  if (typeof d === 'number' && typeof current === 'number') {
    // NaN made Math.abs NaN and every comparison false ("unchanged").
    if (Number.isNaN(current)) return true;
    return Math.abs(current - d) > Math.max(1e-6, 1e-6 * Math.abs(d));
  }
  if (entry.persistence?.emptySentinelConfirmed && rawFromReader !== undefined) {
    // A supplied raw decides by presence. With no raw supplied the
    // caller has no reader information: fall through to the value
    // comparison instead of always reporting "not changed".
    return rawFromReader !== '';
  }
  if (Array.isArray(d) || (d !== null && typeof d === 'object')) {
    // Only an absent (undefined) value falls back to the default; an
    // explicit null is a real value and differs from the default.
    return JSON.stringify(current === undefined ? d : current) !== JSON.stringify(d);
  }
  return current !== d;
}

export function computeDiff(state: ConfigState, entries: readonly KeyRegistryEntry[], rawMap: Record<string, string | undefined> = {}): string[] {
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const diff: string[] = [];
  for (const k of Object.keys(state).sort()) {
    const e = byKey.get(k);
    if (!e) continue;
    if (isChanged(e, state[k], rawMap[k])) diff.push(k);
  }
  return diff;
}

/** float32 canonical form: numbers pass through Math.fround before stringifying. */
export function canonicalValue(v: unknown): unknown {
  if (typeof v === 'number') return Math.fround(v);
  if (Array.isArray(v)) return v.map(canonicalValue);
  if (v !== null && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    // defineProperty: a '__proto__' key must land as an own property,
    // not as the prototype (plain assignment silently lost the key).
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      Object.defineProperty(o, k, {
        value: canonicalValue((v as Record<string, unknown>)[k]),
        enumerable: true, writable: true, configurable: true,
      });
    }
    return o;
  }
  return v;
}

export interface RecipeHash {
  diff: Record<string, unknown>;
  canonicalJson: string;
  hash: string;
}

export function recipeHash(state: ConfigState, entries: readonly KeyRegistryEntry[]): RecipeHash {
  const defaults = new Map(entries.map((e) => [e.key, e.default]));
  const diff: Record<string, unknown> = {};
  for (const k of Object.keys(state).sort()) {
    if (!defaults.has(k)) continue;
    const cv = canonicalValue(state[k]);
    const dv = canonicalValue(defaults.get(k));
    if (JSON.stringify(cv) !== JSON.stringify(dv)) diff[k] = cv;
  }
  const canonicalJson = JSON.stringify(diff);
  return { diff, canonicalJson, hash: sha256Hex(canonicalJson) };
}

export const CATEGORY_RANK: Record<string, number> = { geometry: 0, physics: 1, field: 2, optics: 3, camera: 4, composite: 5 };

export interface PatchLayer {
  id: string;
  category: string;
  ops: ConfigState;
}

export interface LayerConflict {
  key: string;
  from: string;
  to: string;
}

export interface ResolvedLayers {
  state: ConfigState;
  provenance: Record<string, string>;
  conflicts: LayerConflict[];
  recipe: RecipeHash;
}

/** Deep clone for plain config data (arrays and
 *  plain objects recursively; anything else shared).
 *  Same rule as the loader's cloneDefault. */
export function cloneConfigValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(cloneConfigValue);
  if (v && typeof v === 'object') {
    const proto = Object.getPrototypeOf(v) as unknown;
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = cloneConfigValue(val);
      return out;
    }
  }
  return v;
}

export function resolveLayers(
  entries: readonly KeyRegistryEntry[],
  basePreset: ConfigState,
  patchStack: PatchLayer[],
  userEdits: ConfigState,
): ResolvedLayers {
  const state: ConfigState = {};
  const provenance: Record<string, string> = {};
  const conflicts: LayerConflict[] = [];
  // Defaults and applied values are cloned on the
  // way in (REVIEW S6 #11): the direct assignment
  // left the resolved state pointing at the
  // registry's own default objects (and at the
  // layers' objects), so mutating the state rewrote
  // both. An undefined layer value reads as "not
  // specified", like the loader's candidate.
  for (const e of entries) { state[e.key] = cloneConfigValue(e.default); provenance[e.key] = 'default'; }
  const apply = (obj: ConfigState | null | undefined, src: string) => {
    for (const [k, v] of Object.entries(obj ?? {})) {
      // Own-property check: `in` also matches prototype keys
      // ('toString', 'constructor', '__proto__'), which are not
      // registry keys and must not be applied.
      if (!Object.prototype.hasOwnProperty.call(state, k)) continue;
      if (v === undefined) continue;
      if (provenance[k] !== 'default' && JSON.stringify(state[k]) !== JSON.stringify(v)) {
        conflicts.push({ key: k, from: provenance[k], to: src });
      }
      state[k] = cloneConfigValue(v); provenance[k] = src;
    }
  };
  apply(basePreset, 'base');
  // Unknown categories rank after every known category: subtracting
  // an undefined rank produced NaN and left the order unspecified.
  const rankOf = (c: string): number => CATEGORY_RANK[c] ?? Number.MAX_SAFE_INTEGER;
  const ordered = [...(patchStack ?? [])].sort((a, b) => (rankOf(a.category) - rankOf(b.category)) || String(a.id).localeCompare(String(b.id)));
  for (const p of ordered) apply(p.ops, `patch:${p.id}`);
  apply(userEdits, 'user');
  return { state, provenance, conflicts, recipe: recipeHash(state, entries) };
}
