import type { Layer2Type, PresetRecord } from '../types';
import { getMotionGroupName } from '../components/motionCatalog';
import { getConfigPerformanceTier } from './performanceHints';

export const PRESET_CATEGORY_OPTIONS = ['All', 'Fluid', 'Chaos', 'Orbit', 'Pattern', 'Structure', 'Pulse', 'Transform', 'Audio', 'Plexus', 'Burst', 'Heavy'] as const;

/**
 * Display labels for category keys. The option strings double as
 * filter keys, so they stay unchanged; user-facing chips must render
 * through this map (RENAME_MAP_GREEK §2-6: 'Plexus' shows as 'Plegma').
 */
export const PRESET_CATEGORY_LABELS: Partial<Record<string, string>> = {
  Plexus: 'Plegma',
};

export function presetCategoryLabel(category: string): string {
  return PRESET_CATEGORY_LABELS[category] ?? category;
}

function getMotionIds(preset: PresetRecord): Layer2Type[] {
  const motions = new Set<Layer2Type>();
  motions.add(preset.config.layer2Type);
  motions.add(preset.config.layer3Type);
  preset.config.layer2Motions.forEach((motion) => motions.add(motion));
  preset.config.layer3Motions.forEach((motion) => motions.add(motion));
  return [...motions];
}

/**
 * Per-preset memoisation for the derivations below.
 *
 * Preset records are only ever updated immutably (lib/usePresetLibrary.ts
 * builds a fresh object on overwrite / rename, and nothing in components/
 * or lib/ assigns preset.config / preset.name in place), so object
 * identity is a sound cache key: a changed preset is always a different
 * object and is recomputed, while an unchanged preset keeps its derived
 * values across renders. The WeakMap lets entries for discarded records
 * be collected together with them. Consumers treat the returned category
 * array as read-only (.includes / .slice().map() only), so returning the
 * cached array does not change behaviour.
 */
interface PresetCatalogCacheEntry {
  categories?: string[];
  performanceTier?: ReturnType<typeof getConfigPerformanceTier>;
  searchText?: string;
}

const presetCatalogCache = new WeakMap<PresetRecord, PresetCatalogCacheEntry>();

function presetCatalogCacheEntry(preset: PresetRecord): PresetCatalogCacheEntry {
  let entry = presetCatalogCache.get(preset);
  if (entry === undefined) {
    entry = {};
    presetCatalogCache.set(preset, entry);
  }
  return entry;
}

export function getPresetCategories(preset: PresetRecord) {
  const entry = presetCatalogCacheEntry(preset);
  if (entry.categories === undefined) {
    const categories = new Set<string>();

    getMotionIds(preset).forEach((motion) => {
      categories.add(getMotionGroupName(motion));
    });

    if (preset.config.audioEnabled) categories.add('Audio');
    if (preset.config.layer2ConnectionEnabled || preset.config.layer3ConnectionEnabled) categories.add('Plexus');
    if (
      preset.config.layer2Burst > 0.4 ||
      preset.config.layer3Burst > 0.4 ||
      preset.config.layer2SparkEnabled ||
      preset.config.layer3SparkEnabled
    ) {
      categories.add('Burst');
    }
    if (getConfigPerformanceTier(preset.config) === 'heavy') categories.add('Heavy');

    entry.categories = [...categories];
  }
  return entry.categories;
}

export function getPresetPerformanceTier(preset: PresetRecord) {
  const entry = presetCatalogCacheEntry(preset);
  if (entry.performanceTier === undefined) {
    entry.performanceTier = getConfigPerformanceTier(preset.config);
  }
  return entry.performanceTier;
}

export function getPresetSearchText(preset: PresetRecord) {
  const entry = presetCatalogCacheEntry(preset);
  if (entry.searchText === undefined) {
    entry.searchText = [
      preset.name,
      preset.config.layer2Type,
      preset.config.layer3Type,
      ...preset.config.layer2Motions,
      ...preset.config.layer3Motions,
      ...getPresetCategories(preset),
    ].join(' ').toLowerCase();
  }
  return entry.searchText;
}
