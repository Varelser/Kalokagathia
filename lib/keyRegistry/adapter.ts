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
  /** 'new-key-wins': the input itself carried an
   *  authored value for the target key, which stays.
   *  'first-rename-wins': two renames landed on the
   *  same target and the earlier one (in input order)
   *  stayed — the input held no authored target. */
  resolution: 'new-key-wins' | 'first-rename-wins';
}

export interface AdapterResult {
  config: Record<string, unknown>;
  conflicts: AdapterConflict[];
  unknownKeys: string[];
  /** Registry-side defects met on the way (unknown
   *  transform names, rename cycles). The affected
   *  values are preserved, never dropped. */
  problems: string[];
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
  const src = input ?? {};
  const out: Record<string, unknown> = {};
  const conflicts: AdapterConflict[] = [];
  const unknownKeys: string[] = [];
  const problems: string[] = [];
  const has = (o: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(o, key);
  for (const [k, v] of Object.entries(src)) {
    const r = adapter.renames.get(k);
    if (r) {
      // Follow the rename chain to its final key,
      // applying each step's transform in order
      // (REVIEW S6 #10: the one-pass form left the
      // intermediate old key in the output, so the
      // result was not the documented idempotent
      // map). A cycle is a registry defect: report it
      // and keep the original pair untouched.
      let curKey = k;
      let curVal = v;
      const seen = new Set<string>([k]);
      let step: AdapterRename | undefined = r;
      let cycle = false;
      while (step) {
        if (step.transform) {
          const fn = TRANSFORMS[step.transform];
          if (!fn) {
            problems.push(`unknown transform "${step.transform}" for key "${curKey}" (treated as identity)`);
          }
          curVal = (fn ?? TRANSFORMS.identity)(curVal);
        }
        curKey = step.newKey;
        if (seen.has(curKey)) { cycle = true; break; }
        seen.add(curKey);
        step = adapter.renames.get(curKey);
      }
      if (cycle) {
        problems.push(`rename cycle detected at "${k}"`);
        out[k] = v;
        continue;
      }
      // The final key never has a rename of its own,
      // so an authored value for it in the input
      // stays put: that is the only 'new-key-wins'.
      // A target already filled by an earlier rename
      // is a rename merge, not a new key.
      if (has(src, curKey)) {
        conflicts.push({ from: k, to: curKey, resolution: 'new-key-wins' });
      } else if (has(out, curKey)) {
        conflicts.push({ from: k, to: curKey, resolution: 'first-rename-wins' });
      } else {
        out[curKey] = curVal;
      }
      continue;
    }
    out[k] = v;
    if (!adapter.known.has(k)) unknownKeys.push(k);
  }
  return { config: out, conflicts, unknownKeys, problems };
}
