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
// MED-26 (S8 #7): the colour-master gated set is the product's
// published constant — this file previously carried a private
// seven-key copy that never gated node colour or splat SH1, so a
// registry-loaded config could diverge from normalizeConfig.
import { COLOR_MASTER_FEATURE_KEYS } from '../appStateConfigNormalization';
import { findParticleMaterial, parseParticleMaterialsScene } from '../gpgpuParticleMaterials';

export type ConfigMap = Record<string, unknown>;


function cloneDefault(v: unknown): unknown {
  // Deep for plain data (REVIEW S6 #11): a one-level
  // copy left nested arrays/objects shared with the
  // registry entry, so mutating a loaded value's
  // nested structure rewrote the default itself.
  // Non-plain objects (class instances and the like)
  // are not config data and keep the shared treatment.
  if (Array.isArray(v)) return v.map(cloneDefault);
  if (v && typeof v === 'object') {
    const proto = Object.getPrototypeOf(v) as unknown;
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = cloneDefault(val);
      return out;
    }
  }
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
  // A registry without an array synthPattern default must not make
  // load() throw: degrade to an empty pattern instead.
  const defaultPattern: number[] = Array.isArray(defaults.synthPattern)
    ? (defaults.synthPattern as number[])
    : [];

  function normalizeSynthPattern(candidate: unknown): number[] {
    if (!Array.isArray(candidate)) return [...defaultPattern];
    return Array.from({ length: defaultPattern.length }, (_, i) => {
      const v = candidate[i];
      // NaN passed the typeof check and propagated through the clamp;
      // non-finite values fall back to the default element.
      return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(15, Math.round(v))) : defaultPattern[i];
    });
  }

  function load(candidate: ConfigMap | null | undefined): ConfigMap {
    // Deep-cloned on the way in, and a candidate key
    // explicitly set to undefined reads as "not
    // specified" (REVIEW S6 #11): the spread form let
    // undefined erase the default, and shared nested
    // values let a result mutate the defaults.
    const merged: ConfigMap = {};
    for (const [k, v] of Object.entries(defaults)) merged[k] = cloneDefault(v);
    for (const [k, v] of Object.entries(candidate ?? {})) {
      if (v === undefined) continue;
      merged[k] = cloneDefault(v);
    }
    for (const k of arrayKeys) {
      // The fallback must not assume the default is an array either:
      // spreading a non-iterable default threw TypeError.
      merged[k] = Array.isArray(merged[k]) ? cloneDefault(merged[k]) : cloneDefault(defaults[k]);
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
    // PM-2: the scene particle material, mirrored from
    // normalizeConfig's resolveSceneParticleMaterial step so a
    // registry-loaded config resolves identically.
    if (typeof merged.gpgpuParticleMaterials === 'string' && merged.gpgpuParticleMaterials) {
      const scene = parseParticleMaterialsScene(merged.gpgpuParticleMaterials);
      const def = scene.sceneMaterialId ? findParticleMaterial(scene.defs, scene.sceneMaterialId) : null;
      if (def) {
        for (const k of Object.keys(def.channels)) {
          merged[k] = def.channels[k as keyof typeof def.channels];
        }
      }
    }
    if (merged.particleColor === merged.backgroundColor) {
      merged.backgroundColor = merged.particleColor === 'black' ? 'white' : 'black';
    }
    return merged;
  }

  return { load, defaults, arrayKeys };
}
