// Registry-driven loader — TypeScript port of the Phase 1B
// registry loader (registry-phase45 impl/registry_loader.mjs).
// Reconstructs the semantics of the product's normalizeConfig
// from registry data alone:
//   merged = {...registryDefaults, ...candidate}
//   array keys (registry sources.inArrayKeys) fall back to a copy
//   of the default when the candidate value is not an array
//   synthPattern / color-master / contrast rules are named
//   exceptions carried over from the legacy loader (documented
//   here as data-driven exceptions, as in the original).
// Defaults come from the registry entries themselves: their
// default values were reconciled against the runtime
// DEFAULT_CONFIG during Phase 1B (runtime side wins), and the
// product test (scripts/key-registry-loader.test.mjs) re-verifies
// that equivalence plus a 0-ULP regression against the real
// normalizeConfig over the preset library. Coexists with the
// current loader; the runtime does not load through this yet.
import type { KeyRegistryEntry } from './index';

export type ConfigMap = Record<string, unknown>;

const COLOR_MASTER_FEATURE_KEYS = [
  'gpgpuVelColorEnabled', 'gpgpuAgeColorEnabled', 'gpgpuGradEnabled',
  'gpgpuAttrColorEnabled', 'gpgpuGroupColorEnabled',
  'gpgpuRigidClusterColorEnabled', 'gpgpuAuxInheritColor',
];

function cloneDefault(v: unknown): unknown {
  if (Array.isArray(v)) return [...v];
  if (v && typeof v === 'object') return { ...(v as Record<string, unknown>) };
  return v;
}

export interface KeyLoader {
  load: (candidate: ConfigMap | null | undefined) => ConfigMap;
  defaults: ConfigMap;
  arrayKeys: string[];
}

export function buildLoader(entries: readonly KeyRegistryEntry[]): KeyLoader {
  const defaults: ConfigMap = {};
  for (const e of entries) defaults[e.key] = cloneDefault(e.default);
  const arrayKeys = entries.filter((e) => e.sources.inArrayKeys).map((e) => e.key);
  const defaultPattern = defaults.synthPattern as number[];

  function normalizeSynthPattern(candidate: unknown): number[] {
    if (!Array.isArray(candidate)) return [...defaultPattern];
    return Array.from({ length: defaultPattern.length }, (_, i) => {
      const v = candidate[i];
      return typeof v === 'number' ? Math.max(0, Math.min(15, Math.round(v))) : defaultPattern[i];
    });
  }

  function load(candidate: ConfigMap | null | undefined): ConfigMap {
    const merged: ConfigMap = { ...defaults, ...(candidate ?? {}) };
    for (const k of arrayKeys) {
      merged[k] = Array.isArray(merged[k]) ? [...(merged[k] as unknown[])] : [...(defaults[k] as unknown[])];
    }
    merged.synthPattern = normalizeSynthPattern(merged.synthPattern);
    if (merged.gpgpuColorMasterEnabled !== true) {
      const anyOn = COLOR_MASTER_FEATURE_KEYS.some((k) => (k === 'gpgpuAuxInheritColor'
        ? (merged[k] as number) > 0
        : merged[k] === true));
      if (anyOn) {
        for (const k of COLOR_MASTER_FEATURE_KEYS) merged[k] = k === 'gpgpuAuxInheritColor' ? 0 : false;
      }
    }
    if (merged.particleColor === merged.backgroundColor) {
      merged.backgroundColor = merged.particleColor === 'black' ? 'white' : 'black';
    }
    return merged;
  }

  return { load, defaults, arrayKeys };
}
