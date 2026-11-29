// Common reader — TypeScript port of the Phase 1B reader
// (registry-phase45 impl/reader.mjs), implementing the §1.2
// decision table: config first, localStorage fallback, reads never
// touch localStorage, and Reset is the only path that clears both
// stores (the zombie-restore guard). Coexists with the current
// normalization; nothing in the runtime reads through this yet.
import type { KeyRegistryEntry } from './index';

export type RawStore = Map<string, string> | Record<string, string>;

export interface KeyStores {
  config: RawStore;
  localStorage: RawStore;
}

export interface ResolvedKey {
  key: string;
  raw: string | undefined;
  source: 'config' | 'localStorage' | 'default';
  explicitlyEmpty: boolean;
  changed: boolean;
}

export function isSentinel(raw: string | undefined, entry: KeyRegistryEntry): boolean {
  if (!entry?.persistence?.emptySentinelConfirmed) return false;
  return raw === '[]' || raw === '{}';
}

function getRaw(store: RawStore, k: string): string | undefined {
  if (store instanceof Map) return store.has(k) ? store.get(k) : undefined;
  return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : undefined;
}

export function resolveKey(entry: KeyRegistryEntry, stores: KeyStores): ResolvedKey {
  const k = entry.key;
  const cRaw = getRaw(stores.config, k);
  const cUnset = cRaw === undefined || cRaw === '';
  if (!cUnset) {
    // A sentinel or non-empty value in config blocks localStorage.
    return { key: k, raw: cRaw, source: 'config', explicitlyEmpty: isSentinel(cRaw, entry), changed: true };
  }
  const lRaw = getRaw(stores.localStorage, k);
  const lUnset = lRaw === undefined || lRaw === '';
  if (!lUnset) {
    return { key: k, raw: lRaw, source: 'localStorage', explicitlyEmpty: isSentinel(lRaw, entry), changed: true };
  }
  return { key: k, raw: undefined, source: 'default', explicitlyEmpty: false, changed: false };
}

/** Reset to Default: the only path that writes config[k]='' AND removes the localStorage entry. */
export function resetKey(entry: KeyRegistryEntry, stores: KeyStores): ResolvedKey {
  const k = entry.key;
  if (stores.config instanceof Map) stores.config.set(k, ''); else stores.config[k] = '';
  if (stores.localStorage instanceof Map) stores.localStorage.delete(k); else delete stores.localStorage[k];
  return resolveKey(entry, stores);
}

/** Write an explicit-empty sentinel into config (an intentional empty value, not an unset). */
export function setExplicitEmpty(entry: KeyRegistryEntry, stores: KeyStores, kind: '[]' | '{}' = '[]'): ResolvedKey {
  const k = entry.key;
  if (stores.config instanceof Map) stores.config.set(k, kind); else stores.config[k] = kind;
  return resolveKey(entry, stores);
}
