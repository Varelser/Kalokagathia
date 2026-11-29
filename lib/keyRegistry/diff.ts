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
    return Math.abs(current - d) > Math.max(1e-6, 1e-6 * Math.abs(d));
  }
  if (entry.persistence?.emptySentinelConfirmed) {
    return rawFromReader !== undefined && rawFromReader !== '';
  }
  if (Array.isArray(d) || (d !== null && typeof d === 'object')) {
    return JSON.stringify(current ?? d) !== JSON.stringify(d);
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
    for (const k of Object.keys(v as Record<string, unknown>).sort()) o[k] = canonicalValue((v as Record<string, unknown>)[k]);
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

export function resolveLayers(
  entries: readonly KeyRegistryEntry[],
  basePreset: ConfigState,
  patchStack: PatchLayer[],
  userEdits: ConfigState,
): ResolvedLayers {
  const state: ConfigState = {};
  const provenance: Record<string, string> = {};
  const conflicts: LayerConflict[] = [];
  for (const e of entries) { state[e.key] = e.default; provenance[e.key] = 'default'; }
  const apply = (obj: ConfigState | null | undefined, src: string) => {
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (!(k in state)) continue;
      if (provenance[k] !== 'default' && JSON.stringify(state[k]) !== JSON.stringify(v)) {
        conflicts.push({ key: k, from: provenance[k], to: src });
      }
      state[k] = v; provenance[k] = src;
    }
  };
  apply(basePreset, 'base');
  const ordered = [...(patchStack ?? [])].sort((a, b) => (CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category]) || String(a.id).localeCompare(String(b.id)));
  for (const p of ordered) apply(p.ops, `patch:${p.id}`);
  apply(userEdits, 'user');
  return { state, provenance, conflicts, recipe: recipeHash(state, entries) };
}
