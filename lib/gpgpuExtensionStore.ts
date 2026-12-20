import { sha256Hex } from './keyRegistry/sha256';

/**
 * Extension store (EXT-1, EXT-METHOD-DESIGN) — the registry for
 * extension packages the product accepts under the extension
 * acceptance method (expanded-ruler/ext-method-design-20261206.md).
 *
 * Separation discipline (the whole point of this module):
 * - Records live under their OWN storage key
 *   (`kalokagathia.extensions.v1`), never in the product config
 *   and never in the key registry: the registry total and
 *   fingerprint do not move with extensions.
 * - Registration never enables: a freshly registered (or
 *   re-registered) package starts disabled, and enabling is an
 *   explicit act on the management surface (EXT-2).
 * - Whether an extension is actually referenced is decided by
 *   isExtensionReferenced: the product master switch (owned by
 *   EXT-2) AND the record's own enabled flag must both be on.
 *   With the master switch off, nothing here is referenced,
 *   whatever the store holds.
 *
 * This module is the pure/store layer: validation, the record
 * list, persistence and the React read hook. The management
 * surface and the master-switch key live in EXT-2.
 */

export const EXTENSIONS_STORAGE_KEY = 'kalokagathia.extensions.v1';

/** The product's extension API version. Method changes bump it. */
export const EXT_API_VERSION = 1;

/** Serialized package size cap (bytes of UTF-8 JSON). */
export const EXT_PACKAGE_MAX_BYTES = 2_000_000;

/** Namespaces the product reserves for itself. */
export const EXT_RESERVED_NAMESPACES: readonly string[] = ['kalokagathia', 'product', 'system'];

export type ExtensionKind =
  | 'preset-bundle'
  | 'rule-set'
  | 'data-tree'
  | 'module-stack'
  | 'param-curves'
  | 'shape-stack'
  | 'script-operator';

export const EXTENSION_KINDS: readonly ExtensionKind[] = [
  'preset-bundle',
  'rule-set',
  'data-tree',
  'module-stack',
  'param-curves',
  'shape-stack',
  'script-operator',
];

/** One authored artefact inside a package. `data` is the artefact
 *  in its existing authoring format; `keys` lists the product
 *  config keys the artefact references (validated at intake). */
export interface ExtensionItem {
  name: string;
  keys?: string[];
  data: unknown;
}

export interface ExtensionManifest {
  /** namespace.name — lowercase, namespaced, never reserved. */
  id: string;
  name: string;
  nameEn: string;
  /** semver-shaped: major.minor.patch */
  version: string;
  kind: ExtensionKind;
  /** Inclusive extension-API range this package accepts. */
  apiMin: number;
  apiMax: number;
}

export interface ExtensionPackage {
  manifest: ExtensionManifest;
  items: ExtensionItem[];
}

export interface ExtensionRecord {
  manifest: ExtensionManifest;
  items: ExtensionItem[];
  /** sha256 of the canonical package JSON (for project refs). */
  contentHash: string;
  enabled: boolean;
}

export type ExtensionValidation =
  | { ok: true; pkg: ExtensionPackage; contentHash: string }
  | { ok: false; errors: string[] };

const ID_PATTERN = /^[a-z][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Canonical JSON for hashing: manifest + items, keys sorted. */
export function canonicalExtensionJson(pkg: ExtensionPackage): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (isPlainObject(v)) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) out[k] = sort(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(sort({ manifest: pkg.manifest, items: pkg.items }));
}

export function extensionContentHash(pkg: ExtensionPackage): string {
  return sha256Hex(canonicalExtensionJson(pkg));
}

/**
 * Validate a candidate package (design D2/D4). Every rejection
 * reason is collected and returned — intake never fails silently.
 * `knownKeys` is the product's config key set, supplied by the
 * caller so this module stays decoupled from the registry.
 */
export function validateExtensionPackage(input: unknown, knownKeys: ReadonlySet<string>): ExtensionValidation {
  const errors: string[] = [];
  if (!isPlainObject(input)) return { ok: false, errors: ['package is not an object'] };
  const manifestRaw = input.manifest;
  const itemsRaw = input.items;
  if (!isPlainObject(manifestRaw)) return { ok: false, errors: ['manifest is missing or not an object'] };
  const m = manifestRaw as Record<string, unknown>;

  if (typeof m.id !== 'string' || !ID_PATTERN.test(m.id)) {
    errors.push('manifest.id must be "namespace.name" in lowercase letters, digits and hyphens');
  } else {
    const ns = m.id.split('.')[0];
    if (EXT_RESERVED_NAMESPACES.includes(ns)) errors.push(`manifest.id namespace "${ns}" is reserved`);
  }
  if (typeof m.name !== 'string' || m.name.length === 0) errors.push('manifest.name is required');
  if (typeof m.nameEn !== 'string' || m.nameEn.length === 0) errors.push('manifest.nameEn is required');
  if (typeof m.version !== 'string' || !VERSION_PATTERN.test(m.version)) {
    errors.push('manifest.version must be major.minor.patch');
  }
  if (typeof m.kind !== 'string' || !(EXTENSION_KINDS as readonly string[]).includes(m.kind)) {
    errors.push(`manifest.kind must be one of: ${EXTENSION_KINDS.join(', ')}`);
  }
  const apiMin = m.apiMin;
  const apiMax = m.apiMax;
  if (typeof apiMin !== 'number' || typeof apiMax !== 'number' || apiMin > apiMax) {
    errors.push('manifest.apiMin/apiMax must be numbers with apiMin <= apiMax');
  } else if (EXT_API_VERSION < apiMin || EXT_API_VERSION > apiMax) {
    errors.push(`extension API ${EXT_API_VERSION} is outside the package range ${apiMin}-${apiMax}`);
  }

  if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
    errors.push('items must be a non-empty array');
  } else {
    itemsRaw.forEach((item, i) => {
      if (!isPlainObject(item)) { errors.push(`items[${i}] is not an object`); return; }
      if (typeof item.name !== 'string' || item.name.length === 0) errors.push(`items[${i}].name is required`);
      if (!('data' in item)) errors.push(`items[${i}].data is required`);
      if (m.kind === 'script-operator' && 'data' in item) {
        const data = (item as Record<string, unknown>).data;
        const code = typeof data === 'object' && data !== null && !Array.isArray(data)
          ? (data as Record<string, unknown>).code
          : undefined;
        if (typeof code !== 'string' || code.length === 0) {
          errors.push(`items[${i}] of a script-operator package must carry a non-empty string data.code`);
        }
      }
      if (item.keys !== undefined) {
        if (!Array.isArray(item.keys) || item.keys.some((k) => typeof k !== 'string')) {
          errors.push(`items[${i}].keys must be an array of strings`);
        } else {
          for (const k of item.keys as string[]) {
            if (!knownKeys.has(k)) errors.push(`items[${i}] references unknown config key "${k}"`);
          }
        }
      }
    });
  }

  if (errors.length > 0) return { ok: false, errors };

  const pkg: ExtensionPackage = {
    manifest: {
      id: m.id as string,
      name: m.name as string,
      nameEn: m.nameEn as string,
      version: m.version as string,
      kind: m.kind as ExtensionKind,
      apiMin: apiMin as number,
      apiMax: apiMax as number,
    },
    items: itemsRaw as ExtensionItem[],
  };
  const bytes = new TextEncoder().encode(JSON.stringify(pkg)).length;
  if (bytes > EXT_PACKAGE_MAX_BYTES) {
    return { ok: false, errors: [`package is ${bytes} bytes, over the ${EXT_PACKAGE_MAX_BYTES} byte cap`] };
  }
  return { ok: true, pkg, contentHash: extensionContentHash(pkg) };
}

/** True when the stored record's content still hashes to its recorded
 *  contentHash. */
function recordHashMatches(record: ExtensionRecord): boolean {
  return record.contentHash === extensionContentHash({ manifest: record.manifest, items: record.items });
}

/** Structural check of a persisted manifest (R3 M6). Intake already
 *  validated these fields; a hand-edited or corrupted store must not get
 *  past that just because it is read back through a cast. */
function isWellFormedStoredManifest(m: unknown): m is ExtensionManifest {
  if (!isPlainObject(m)) return false;
  return typeof m.id === 'string' && ID_PATTERN.test(m.id)
    && typeof m.name === 'string'
    && typeof m.nameEn === 'string'
    && typeof m.version === 'string' && VERSION_PATTERN.test(m.version)
    && typeof m.kind === 'string' && (EXTENSION_KINDS as readonly string[]).includes(m.kind)
    && typeof m.apiMin === 'number' && typeof m.apiMax === 'number'
    && Number.isFinite(m.apiMin) && Number.isFinite(m.apiMax) && m.apiMin <= m.apiMax;
}

/** Parse the persisted record list. Anything malformed is dropped
 *  entry by entry; a broken store never breaks the product.
 *
 *  R3 M6: records are re-checked on load. Structurally invalid ones are
 *  dropped. A record that was saved enabled but is no longer acceptable —
 *  its API range excludes this product's EXT_API_VERSION, or its content
 *  no longer matches its contentHash — is kept (it is the user's data)
 *  but comes back DISABLED, so a stale or tampered store can never switch
 *  an extension on by itself. The hash is only recomputed for records
 *  saved enabled, to keep startup cheap, and only when `verifyHash` is set:
 *  the store's own load path sets it, while the bare parser stays
 *  hash-agnostic (scripts/ext1-extension-store.test.mjs case 5 pins
 *  that a record with a placeholder hash round-trips as stored). */
export function parseExtensionRecords(raw: string | null, options: { verifyHash?: boolean } = {}): ExtensionRecord[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ExtensionRecord[] = [];
    for (const entry of parsed) {
      if (!isPlainObject(entry)) continue;
      if (!isWellFormedStoredManifest(entry.manifest) || !Array.isArray(entry.items)) continue;
      if (!entry.items.every((item) => isPlainObject(item) && typeof item.name === 'string' && 'data' in item)) continue;
      const record: ExtensionRecord = {
        manifest: entry.manifest,
        items: entry.items as ExtensionItem[],
        contentHash: typeof entry.contentHash === 'string' ? entry.contentHash : '',
        enabled: entry.enabled === true,
      };
      if (record.enabled) {
        const inRange = EXT_API_VERSION >= record.manifest.apiMin && EXT_API_VERSION <= record.manifest.apiMax;
        if (!inRange || (options.verifyHash === true && !recordHashMatches(record))) record.enabled = false;
      }
      out.push(record);
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeExtensionRecords(records: readonly ExtensionRecord[]): string {
  return JSON.stringify(records);
}

function readRaw(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(EXTENSIONS_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** true = persisted (or there is no storage at all, e.g. Node/SSR, where the
 *  store is memory-only by design). false = storage exists but the write
 *  threw (quota exceeded / blocked) — the caller must roll back and report. */
function writeRaw(raw: string): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true;
    window.localStorage.setItem(EXTENSIONS_STORAGE_KEY, raw);
    return true;
  } catch {
    return false;
  }
}

export const EXTENSION_PERSIST_FAILED_MESSAGE =
  'could not save extensions to browser storage (quota exceeded or storage blocked); the change was not applied';

let records: ExtensionRecord[] = parseExtensionRecords(readRaw(), { verifyHash: true });
const listeners = new Set<() => void>();

/** Apply `next` only if it can be persisted. On a write failure the
 *  in-memory list is left exactly as it was (memory never diverges from
 *  storage) and false is returned; listeners are notified only on success. */
function commit(next: ExtensionRecord[]): boolean {
  if (!writeRaw(serializeExtensionRecords(next))) return false;
  records = next;
  for (const l of listeners) l();
  return true;
}

/** Re-read the list from storage and notify subscribers (R3 M5). Called on
 *  the browser `storage` event, which fires in the OTHER tabs when one tab
 *  writes. It deliberately does not write back, so tabs cannot ping-pong. */
export function reloadExtensionRecordsFromStorage(raw: string | null = readRaw()): void {
  records = parseExtensionRecords(raw, { verifyHash: true });
  for (const l of listeners) l();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event: StorageEvent) => {
    // key === null is storage.clear() in another tab.
    if (event.key !== null && event.key !== EXTENSIONS_STORAGE_KEY) return;
    reloadExtensionRecordsFromStorage(event.key === null ? null : event.newValue);
  });
}

export function getExtensionRecords(): readonly ExtensionRecord[] {
  return records;
}

export function getExtensionRecord(id: string): ExtensionRecord | undefined {
  return records.find((r) => r.manifest.id === id);
}

/**
 * Register a validated package. Re-registering the same id
 * replaces the record (design D4: versions do not coexist) and
 * always lands disabled — enabling is a separate explicit act.
 */
export function registerExtension(pkg: ExtensionPackage, contentHash: string): ExtensionRecord | null {
  const record: ExtensionRecord = { manifest: pkg.manifest, items: pkg.items, contentHash, enabled: false };
  const ok = commit([...records.filter((r) => r.manifest.id !== pkg.manifest.id), record]);
  return ok ? record : null;
}

/** Validate then register. On failure nothing is stored and the
 *  reasons come back to the caller to show. */
export function registerExtensionPackage(input: unknown, knownKeys: ReadonlySet<string>): ExtensionValidation & { record?: ExtensionRecord } {
  const v = validateExtensionPackage(input, knownKeys);
  if (!v.ok) return v;
  const record = registerExtension(v.pkg, v.contentHash);
  if (!record) return { ok: false, errors: [EXTENSION_PERSIST_FAILED_MESSAGE] };
  return { ...v, record };
}

export function removeExtension(id: string): boolean {
  const next = records.filter((r) => r.manifest.id !== id);
  if (next.length === records.length) return false;
  return commit(next);
}

export type SetExtensionEnabledResult =
  | { ok: true }
  | { ok: false; reason: 'not-found' | 'hash-mismatch' | 'persist-failed' };

/** Same operation as setExtensionEnabled, but says WHY it failed so the UI can
 *  tell a hash-mismatch refusal apart from a storage failure. */
export function setExtensionEnabledDetailed(id: string, enabled: boolean): SetExtensionEnabledResult {
  const idx = records.findIndex((r) => r.manifest.id === id);
  if (idx < 0) return { ok: false, reason: 'not-found' };
  // R3 M6: never switch on a record whose content no longer matches its hash.
  if (enabled && !recordHashMatches(records[idx])) return { ok: false, reason: 'hash-mismatch' };
  if (!commit(records.map((r, i) => (i === idx ? { ...r, enabled } : r)))) return { ok: false, reason: 'persist-failed' };
  return { ok: true };
}

export function setExtensionEnabled(id: string, enabled: boolean): boolean {
  return setExtensionEnabledDetailed(id, enabled).ok;
}

/**
 * The one place that decides whether an extension counts
 * (design D4b): the product master switch AND the record's own
 * enabled flag. Master off ⇒ never referenced, whatever the
 * store holds.
 */
export function isExtensionReferenced(record: ExtensionRecord, masterEnabled: boolean): boolean {
  return masterEnabled && record.enabled;
}

export function subscribeExtensionRecords(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// The React read hook (useExtensionRecords) lives in
// lib/useExtensionHooks.ts: this module stays React-free pure
// logic (the userPresetStore separation), so Node-side bundles
// that shim 'react' can include it.
