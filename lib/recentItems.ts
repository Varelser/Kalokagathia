/**
 * Recently-used items (D-06 idea 2, decided 2026-12-01): the automatic
 * half of the "よく使う" (frequently used) group. One list holds every
 * kind of target — presets, generated-collection presets, depiction
 * modes (viewMode) and macros — most-recent first, deduplicated by
 * kind+id. The manual half (pins) already exists as
 * kalokagathia.pins.v1 and is not touched here.
 *
 * Storage is a UI-state localStorage key, exactly as the D-06
 * placement sheet decided (UI key +1, no config key):
 * `kalokagathia.recentPresets.v1` — the sheet's provisional name,
 * kept even though the list now also carries modes and macros (the
 * sheet anticipated the widened target set under this one key).
 * Nothing here is written into config, presets or project files, so
 * saved-data compatibility is unconditional.
 */
export type RecentItemKind = 'preset' | 'generated' | 'mode' | 'macro';

export interface RecentItem {
  kind: RecentItemKind;
  /** preset id / generated id / viewMode value / macro definition id. */
  id: string;
  /** Display label captured at record time (names can be renamed). */
  label: string;
  /** Macro only: the position the macro was applied at (0..1). */
  macroPosition?: number;
  at: number;
}

export const RECENT_ITEMS_STORAGE_KEY = 'kalokagathia.recentPresets.v1';
export const RECENT_ITEMS_LIMIT = 12;
export const RECENT_ITEMS_EVENT = 'kalokagathia:recent-items';

const isRecentItem = (value: unknown): value is RecentItem => {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<RecentItem>;
  return (
    (item.kind === 'preset' || item.kind === 'generated' || item.kind === 'mode' || item.kind === 'macro')
    && typeof item.id === 'string'
    && typeof item.label === 'string'
  );
};

export const loadRecentItems = (): RecentItem[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_ITEMS_STORAGE_KEY) || '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isRecentItem).slice(0, RECENT_ITEMS_LIMIT);
  } catch {
    return [];
  }
};

export const recordRecentItem = (item: Omit<RecentItem, 'at'>): RecentItem[] => {
  const next: RecentItem[] = [
    { ...item, at: Date.now() },
    ...loadRecentItems().filter((entry) => !(entry.kind === item.kind && entry.id === item.id)),
  ].slice(0, RECENT_ITEMS_LIMIT);
  try {
    localStorage.setItem(RECENT_ITEMS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable — the in-memory return value still updates the UI */
  }
  try {
    window.dispatchEvent(new CustomEvent(RECENT_ITEMS_EVENT));
  } catch {
    /* non-browser context */
  }
  return next;
};

/** Subscribe to recordings made anywhere in the deck (the recorder and
 *  the reader are different components: transport macros vs the shelf). */
export const subscribeRecentItems = (onChange: () => void): (() => void) => {
  const handler = () => onChange();
  window.addEventListener(RECENT_ITEMS_EVENT, handler);
  return () => window.removeEventListener(RECENT_ITEMS_EVENT, handler);
};
