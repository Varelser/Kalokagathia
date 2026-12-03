/**
 * Workspaces (D-06 idea 8, decided 2026-12-01): named bundles of the
 * current working posture — UI state plus the scene config — that can
 * be saved, re-applied and carried to another machine inside the
 * project file.
 *
 * Scope (decided): UI state + config only. Camera and separate-window
 * geometry are NOT included. The S1 appearance keys (font /
 * monochrome / language, lib/uiAppearance.ts) are also excluded:
 * D-09 §3-3 keeps S1 settings per-device and out of project exports,
 * and a workspace is a project-file passenger, so it follows the
 * same line.
 *
 * Storage (decided): one localStorage dictionary key,
 * `kalokagathia.workspaces.v1` (UI key +1, no config key), holding
 * { version, current, items }. The same sanitized shape is what
 * buildProjectData bundles into the project file and what project
 * import merges back.
 *
 * Applying a workspace never silently drops data: config keys the
 * current product no longer knows are reported back as "skipped"
 * (the D-06 sheet's reason-giving requirement), and the caller shows
 * them. UI state is applied by the caller (ControlPanel / root own
 * the live state); this module only owns the stored shape.
 */

import type { ParticleConfig } from '../types';
import { DEFAULT_CONFIG } from './appStateConfigDefaults';

export const WORKSPACES_STORAGE_KEY = 'kalokagathia.workspaces.v1';
export const WORKSPACE_BUNDLE_VERSION = 1;

export interface WorkspaceUiState {
  deckMode: 'basic' | 'pro';
  edgePins: { header: boolean; rail: boolean; shelf: boolean };
  sheetHeightVh: number | null;
  activeTab: string;
}

export interface WorkspaceEntry {
  savedAt: string;
  ui: WorkspaceUiState;
  config: ParticleConfig;
}

export interface WorkspaceDictionary {
  version: number;
  current: string | null;
  items: Record<string, WorkspaceEntry>;
}

const EMPTY_DICTIONARY: WorkspaceDictionary = { version: WORKSPACE_BUNDLE_VERSION, current: null, items: {} };

const KNOWN_CONFIG_KEYS = new Set(Object.keys(DEFAULT_CONFIG as unknown as Record<string, unknown>));

const sanitizeUi = (value: unknown): WorkspaceUiState | null => {
  if (!value || typeof value !== 'object') return null;
  const ui = value as Partial<WorkspaceUiState>;
  const pins = (ui.edgePins ?? {}) as Partial<WorkspaceUiState['edgePins']>;
  return {
    deckMode: ui.deckMode === 'pro' ? 'pro' : 'basic',
    edgePins: {
      header: pins.header === true,
      rail: pins.rail === true,
      shelf: pins.shelf === true,
    },
    sheetHeightVh: typeof ui.sheetHeightVh === 'number' && Number.isFinite(ui.sheetHeightVh) ? ui.sheetHeightVh : null,
    activeTab: typeof ui.activeTab === 'string' ? ui.activeTab : 'play',
  };
};

/** Keep only config keys the current product knows; return the
 *  dropped key names so the caller can show them (never silent). */
export const sanitizeWorkspaceConfig = (
  value: unknown,
): { config: Partial<ParticleConfig>; skippedKeys: string[] } => {
  if (!value || typeof value !== 'object') return { config: {}, skippedKeys: [] };
  const config: Record<string, unknown> = {};
  const skippedKeys: string[] = [];
  for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
    if (KNOWN_CONFIG_KEYS.has(key)) config[key] = entryValue;
    else skippedKeys.push(key);
  }
  return { config: config as Partial<ParticleConfig>, skippedKeys };
};

export const sanitizeWorkspaceEntry = (value: unknown): WorkspaceEntry | null => {
  if (!value || typeof value !== 'object') return null;
  const entry = value as Partial<WorkspaceEntry>;
  const ui = sanitizeUi(entry.ui);
  if (!ui || !entry.config || typeof entry.config !== 'object') return null;
  // The stored config is kept as-is (it is just data): unknown keys
  // are only dropped — and reported — at apply time, so a workspace
  // written by a newer product version can be carried and applied
  // with its skipped keys shown, never silently lost at load.
  return {
    savedAt: typeof entry.savedAt === 'string' ? entry.savedAt : '',
    ui,
    config: entry.config as ParticleConfig,
  };
};

export const sanitizeWorkspaceDictionary = (value: unknown): WorkspaceDictionary => {
  if (!value || typeof value !== 'object') return { ...EMPTY_DICTIONARY };
  const raw = value as Partial<WorkspaceDictionary>;
  const items: Record<string, WorkspaceEntry> = {};
  if (raw.items && typeof raw.items === 'object') {
    for (const [name, entry] of Object.entries(raw.items)) {
      const clean = sanitizeWorkspaceEntry(entry);
      if (clean && name.trim()) items[name] = clean;
    }
  }
  const current = typeof raw.current === 'string' && raw.current in items ? raw.current : null;
  return { version: WORKSPACE_BUNDLE_VERSION, current, items };
};

export const loadWorkspaces = (storage?: Storage): WorkspaceDictionary => {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return { ...EMPTY_DICTIONARY };
    const raw = store.getItem(WORKSPACES_STORAGE_KEY);
    if (!raw) return { ...EMPTY_DICTIONARY };
    return sanitizeWorkspaceDictionary(JSON.parse(raw) as unknown);
  } catch {
    return { ...EMPTY_DICTIONARY };
  }
};

export const saveWorkspaces = (dictionary: WorkspaceDictionary, storage?: Storage) => {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    store?.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(dictionary));
  } catch {
    /* storage unavailable */
  }
};

/** The bundle shape carried inside project files: the dictionary
 *  itself (already sanitized on load/save). */
export type WorkspaceBundle = WorkspaceDictionary;

export const getWorkspaceBundleForExport = (): WorkspaceBundle | null => {
  const dictionary = loadWorkspaces();
  return Object.keys(dictionary.items).length > 0 ? dictionary : null;
};

/** Merge a bundle received from a project file into the local
 *  dictionary. Same-name entries are overwritten by the imported
 *  ones; the local "current" pointer is kept. Returns the imported
 *  names. */
export const mergeWorkspaceBundle = (bundle: unknown): string[] => {
  const incoming = sanitizeWorkspaceDictionary(bundle);
  const names = Object.keys(incoming.items);
  if (names.length === 0) return [];
  const local = loadWorkspaces();
  const merged: WorkspaceDictionary = {
    version: WORKSPACE_BUNDLE_VERSION,
    current: local.current,
    items: { ...local.items, ...incoming.items },
  };
  saveWorkspaces(merged);
  return names;
};
