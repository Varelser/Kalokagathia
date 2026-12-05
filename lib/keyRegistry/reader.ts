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
  // The entry may declare WHICH empty sentinel it
  // uses ('[]' or '{}'); when it does, the other
  // shape is an ordinary value for this key, not an
  // explicit empty (REVIEW S6 #8). When it declares
  // none (null — every currently confirmed entry),
  // both shapes keep the legacy meaning: there is no
  // declared kind to honour.
  const declared = entry.persistence.emptySentinel;
  if (declared === '[]' || declared === '{}') return raw === declared;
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
export function setExplicitEmpty(entry: KeyRegistryEntry, stores: KeyStores, kind?: '[]' | '{}'): ResolvedKey {
  // The kind comes from the entry's declaration
  // (REVIEW S6 #8): an unconfirmed entry has no
  // sentinel to write, and an explicit kind that
  // contradicts the declaration would write a value
  // the reader does not recognize as this key's
  // explicit empty.
  if (!entry?.persistence?.emptySentinelConfirmed) {
    throw new Error(`キー "${entry?.key}" は空センチネルが確認されていないため、明示空を書き込めません。`);
  }
  const declared = entry.persistence.emptySentinel;
  const use = kind ?? (declared === '[]' || declared === '{}' ? declared : '[]');
  if ((declared === '[]' || declared === '{}') && use !== declared) {
    throw new Error(`キー "${entry.key}" の空センチネルは "${declared}" で、"${use}" は宣言と矛盾します。`);
  }
  const k = entry.key;
  if (stores.config instanceof Map) stores.config.set(k, use); else stores.config[k] = use;
  return resolveKey(entry, stores);
}
