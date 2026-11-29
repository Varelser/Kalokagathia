// Read-time Adapter — TypeScript port of the Phase 1B adapter
// (registry-phase45 impl/adapter.mjs). Builds a read-only rename
// mapping from the registry's lifecycle data (replacedBy /
// transform). Stored data is never rewritten; the mapping is a
// pure, deterministic, idempotent function of the input config.
// With the current registry there are no renames, so the adapter
// is the identity map (unknown keys are preserved and reported).
import type { KeyRegistryEntry } from './index';

export interface AdapterRename {
  newKey: string;
  transform: string | null;
}

export interface KeyAdapter {
  renames: Map<string, AdapterRename>;
  known: Set<string>;
}

export interface AdapterConflict {
  from: string;
  to: string;
  resolution: 'new-key-wins';
}

export interface AdapterResult {
  config: Record<string, unknown>;
  conflicts: AdapterConflict[];
  unknownKeys: string[];
}

export function buildAdapter(entries: readonly KeyRegistryEntry[]): KeyAdapter {
  const renames = new Map<string, AdapterRename>();
  for (const e of entries) {
    if (e.lifecycle?.replacedBy) {
      renames.set(e.key, { newKey: e.lifecycle.replacedBy, transform: e.lifecycle?.transform ?? null });
    }
  }
  const known = new Set(entries.map((e) => e.key));
  return { renames, known };
}

const TRANSFORMS: Record<string, (v: unknown) => unknown> = {
  // Transforms are named pure functions only (no arbitrary code).
  stringToNumber: (v) => (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)) ? Number(v) : v),
  identity: (v) => v,
};

export function applyAdapter(input: Record<string, unknown> | null | undefined, adapter: KeyAdapter): AdapterResult {
  const out: Record<string, unknown> = {};
  const conflicts: AdapterConflict[] = [];
  const unknownKeys: string[] = [];
  for (const [k, v] of Object.entries(input ?? {})) {
    const r = adapter.renames.get(k);
    if (r) {
      const fn = r.transform ? (TRANSFORMS[r.transform] ?? TRANSFORMS.identity) : TRANSFORMS.identity;
      const nv = fn(v);
      if (Object.prototype.hasOwnProperty.call(out, r.newKey) || Object.prototype.hasOwnProperty.call(input ?? {}, r.newKey)) {
        conflicts.push({ from: k, to: r.newKey, resolution: 'new-key-wins' });
      } else {
        out[r.newKey] = nv;
      }
      continue;
    }
    out[k] = v;
    if (!adapter.known.has(k)) unknownKeys.push(k);
  }
  return { config: out, conflicts, unknownKeys };
}
