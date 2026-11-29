// Command-palette search index — TypeScript port of the Phase
// 1B palette module (registry-phase45 impl/palette.mjs), design
// §1.3.5: weighted partial matching over label / aliases / key /
// keywords (label prefix 100, alias 80, key prefix 70, key
// substring 60, keyword 40; ties broken by key name).
// This is the search machinery only. Connecting it to a palette
// UI is a separate step whose placement is decided when it is
// connected (per the feature-intake rule); nothing in the UI
// references this module yet.
import type { KeyRegistryEntry } from './index';

export interface PaletteEntry {
  key: string;
  label: string | null;
  aliases: string[];
  keywords: string[];
  module: string;
  disclosureTier: number;
}

export interface PaletteHit extends PaletteEntry {
  score: number;
}

export function buildSearchIndex(entries: readonly KeyRegistryEntry[]): PaletteEntry[] {
  return entries.map((e) => ({
    key: e.key,
    label: e.ui?.label ?? null,
    aliases: e.ui?.aliases ?? [],
    keywords: e.ui?.keywords ?? [],
    module: e.module,
    disclosureTier: e.ui?.disclosureTier ?? 2,
  }));
}

export function searchPalette(index: readonly PaletteEntry[], query: string, limit = 20): PaletteHit[] {
  const q = String(query ?? '').toLowerCase();
  if (!q) return [];
  const scored: PaletteHit[] = [];
  for (const e of index) {
    let score = -1;
    if (e.label && e.label.toLowerCase().startsWith(q)) score = 100;
    else if (e.aliases.some((a) => a.toLowerCase().includes(q))) score = 80;
    else if (e.key.toLowerCase().includes(q)) score = e.key.toLowerCase().startsWith(q) ? 70 : 60;
    else if (e.keywords.some((a) => a.toLowerCase().includes(q))) score = 40;
    if (score >= 0) scored.push({ ...e, score });
  }
  scored.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  return scored.slice(0, limit);
}
