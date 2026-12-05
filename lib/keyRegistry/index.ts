// Key registry — product-side read-only access (領域1 A, 2026-11-29).
//
// The registry data (key_registry.json) is GENERATED: it is the
// mechanical extraction of the product key set (same method as
// scripts/validate-keys.mjs) merged with the reviewed enrichment
// (ranges / labels / units / solver attribution / sentinel
// confirmations) from the Phase 1B registry. Do not edit the JSON
// by hand — when the product key set changes, regenerate it (see
// kalokagathia-pro/INTEGRATION_REGISTRY_A_RECORD.md) and re-record
// the fingerprint below together with validate-keys.
//
// This module is data + lookup only. Nothing in the runtime reads
// it yet; the reader/adapter layer (領域1 B) builds on it.
import registryJson from './key_registry.json';

export interface KeyRegistryRange {
  min: number;
  max: number;
  step: number;
}

export interface KeyRegistryEntry {
  key: string;
  canonicalPath: string | null;
  inLegacyFingerprint: boolean;
  tier: string;
  module: string;
  moduleConfidence: string;
  type: string;
  tsType: string;
  default: unknown;
  defaultRaw: string | null;
  defaultKind: string;
  unit: string | null;
  range: KeyRegistryRange | null;
  persistence: {
    storageType: string;
    legacyStringEmptyDefault: boolean;
    policy: string;
    emptySentinel: string | null;
    emptySentinelConfirmed: boolean;
  };
  gpu: unknown;
  affects: string[];
  ui: {
    control: string | null;
    disclosureTier: number;
    disclosureTierConfidence: string;
    tab: string | null;
    label: string | null;
    aliases: string[];
    keywords: string[];
  };
  lifecycle: {
    addedIn: string | null;
    deprecatedIn: string | null;
    replacedBy: string | null;
    transform: string | null;
  };
  sources: {
    defaultsFile: string | null;
    typesFile: string | null;
    inDefaults: boolean;
    inTypes: boolean;
    inArrayKeys: boolean;
  };
  reviewPriority: string;
  defaultSource: string;
  rangeSource: string | null;
}

interface KeyRegistryFile {
  schemaVersion: string;
  productVersion: string;
  keyCount: number;
  legacyFingerprint: { algorithm: string; value: string; match: boolean };
  keys: KeyRegistryEntry[];
}

const registry = registryJson as unknown as KeyRegistryFile;

/** Integrity of the generated file (REVIEW S6 #13):
 *  the header's keyCount must equal the number of
 *  key entries, and keys must be unique. Returns the
 *  list of problems (empty when sound). Exported so
 *  the generation side and tests can run the same
 *  check without importing broken data. */
export function validateKeyRegistryFile(file: KeyRegistryFile): string[] {
  const problems: string[] = [];
  if (file.keyCount !== file.keys.length) {
    problems.push(`keyCount mismatch: header says ${file.keyCount}, file carries ${file.keys.length} keys`);
  }
  const seen = new Set<string>();
  for (const e of file.keys) {
    if (seen.has(e.key)) problems.push(`duplicate key: "${e.key}"`);
    seen.add(e.key);
  }
  return problems;
}

const registryProblems = validateKeyRegistryFile(registry);
if (registryProblems.length > 0) {
  throw new Error(`key registry integrity: ${registryProblems.join('; ')}`);
}

export const KEY_REGISTRY: readonly KeyRegistryEntry[] = registry.keys;
export const KEY_REGISTRY_KEY_COUNT: number = registry.keyCount;
export const KEY_REGISTRY_FINGERPRINT: string = registry.legacyFingerprint.value;

const byKey = new Map<string, KeyRegistryEntry>(registry.keys.map((e) => [e.key, e]));

export function getKeyEntry(key: string): KeyRegistryEntry | undefined {
  return byKey.get(key);
}

export function hasKeyEntry(key: string): boolean {
  return byKey.has(key);
}
