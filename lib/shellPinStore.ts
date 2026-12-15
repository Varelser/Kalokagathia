/**
 * UI prototype stage 4 / item 5 (decided): one store for every shell pin.
 *
 * Before stage 4 the pins were saved in two places:
 *  - header / rail / shelf: localStorage `kalokagathia.edgePins.v1`
 *    (AppRootLayout), restored on every load;
 *  - the bottom sheet: App's `ui.isPanelOpen`, written into the project
 *    data (autosave + project file). The autosave restore on startup only
 *    restores the config, so this value came back only through an
 *    explicit project-file import.
 *
 * All four pins now live in one localStorage key,
 * `kalokagathia.edgePins.v2` = { header, rail, shelf, sheet }. Pins are UI
 * state (stage-2 rule: no config keys, a small localStorage key).
 *
 * Migration (read the old form once, write the new form):
 *  - v2 present → used as is (v1 is not read).
 *  - v2 absent, v1 present → header / rail / shelf are taken from v1,
 *    `sheet` is false (what the old code showed on a reload: the sheet
 *    started closed), v2 is written and v1 is removed.
 *  - neither → all unpinned.
 * The project format is unchanged: `ui.isPanelOpen` is still written on
 * save / export from the sheet pin, and a project-file import still sets
 * the sheet pin from it (which is then stored here).
 */
export interface ShellPinState {
  header: boolean;
  rail: boolean;
  shelf: boolean;
  sheet: boolean;
}

export const SHELL_PINS_STORAGE_KEY = 'kalokagathia.edgePins.v2';
export const LEGACY_EDGE_PINS_STORAGE_KEY = 'kalokagathia.edgePins.v1';

const allUnpinned = (): ShellPinState => ({ header: false, rail: false, shelf: false, sheet: false });

const getStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

const readObject = (storage: Storage, key: string): Record<string, unknown> | null => {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const normalize = (value: Record<string, unknown>): ShellPinState => ({
  header: value.header === true,
  rail: value.rail === true,
  shelf: value.shelf === true,
  sheet: value.sheet === true,
});

/** Reads the unified pins, migrating the v1 key on first use. */
export function loadShellPins(): ShellPinState {
  const storage = getStorage();
  if (!storage) return allUnpinned();
  const current = readObject(storage, SHELL_PINS_STORAGE_KEY);
  if (current) return normalize(current);
  const legacy = readObject(storage, LEGACY_EDGE_PINS_STORAGE_KEY);
  if (!legacy) return allUnpinned();
  const migrated: ShellPinState = { ...normalize(legacy), sheet: false };
  try {
    storage.setItem(SHELL_PINS_STORAGE_KEY, JSON.stringify(migrated));
    // Only drop the old key once the new one is written.
    storage.removeItem(LEGACY_EDGE_PINS_STORAGE_KEY);
  } catch {
    /* storage unavailable: keep v1, the next load migrates again */
  }
  return migrated;
}

/** Merges `patch` into the unified pins and stores the result. */
export function writeShellPins(patch: Partial<ShellPinState>): void {
  const storage = getStorage();
  if (!storage) return;
  const next: ShellPinState = { ...loadShellPins(), ...patch };
  try {
    storage.setItem(SHELL_PINS_STORAGE_KEY, JSON.stringify(normalize(next as unknown as Record<string, unknown>)));
  } catch {
    /* storage unavailable */
  }
}
