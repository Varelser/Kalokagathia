/**
 * UI shell stage 5 (prototype): S1 appearance preferences — font,
 * monochrome mode, language and visual density.
 *
 * All four are UI state, not config: each lives in its own small
 * localStorage key (D-09 sheet, decided 2026-12-01: one key per
 * setting, `kalokagathia.<name>.v1` naming, short string values, and a
 * stored value that is not recognised is reset to the default and
 * written back once, so reads stay simple). Nothing here is written
 * into config, presets or project files (D-09 §3-3: S1 settings are
 * per-device and are NOT bundled into project exports — the D-06
 * workspace bundle in lib/workspaces.ts deliberately excludes these
 * keys too).
 *
 * Language: the choice itself lives in S1 (plan §6-7, decided), the
 * default follows the browser language, and the full-UI dictionary
 * sweep that makes the choice visible everywhere is stage 7. This
 * module only owns the stored preference.
 */

export type UiFontId = 'inter' | 'noto-sans-jp' | 'zen-kaku-gothic-new' | 'ibm-plex-sans-jp' | 'manrope';
export type UiMonochrome = 'off' | 'grayscale' | 'binary';
export type UiLanguage = 'ja' | 'en';
export type UiVisualDensity = 'comfortable' | 'compact';

export const FONT_STORAGE_KEY = 'kalokagathia.font.v1';
export const MONOCHROME_STORAGE_KEY = 'kalokagathia.monochrome.v1';
export const LANGUAGE_STORAGE_KEY = 'kalokagathia.language.v1';
export const VISUAL_DENSITY_STORAGE_KEY = 'kalokagathia.visualDensity.v1';

export const UI_FONT_OPTIONS: { id: UiFontId; label: string; stack: string }[] = [
  // Inter / Manrope carry no Japanese glyphs: Japanese falls back to
  // Noto Sans JP in the same stack (D-09 sheet §1, decided).
  { id: 'inter', label: 'Inter', stack: "'Inter', 'Noto Sans JP', sans-serif" },
  { id: 'noto-sans-jp', label: 'Noto Sans JP', stack: "'Noto Sans JP', sans-serif" },
  { id: 'zen-kaku-gothic-new', label: 'Zen Kaku Gothic New', stack: "'Zen Kaku Gothic New', 'Noto Sans JP', sans-serif" },
  { id: 'ibm-plex-sans-jp', label: 'IBM Plex Sans JP', stack: "'IBM Plex Sans JP', sans-serif" },
  { id: 'manrope', label: 'Manrope', stack: "'Manrope', 'Noto Sans JP', sans-serif" },
];

const FONT_IDS = new Set<string>(UI_FONT_OPTIONS.map((option) => option.id));
const MONOCHROME_VALUES = new Set<string>(['off', 'grayscale', 'binary']);
const LANGUAGE_VALUES = new Set<string>(['ja', 'en']);
const DENSITY_VALUES = new Set<string>(['comfortable', 'compact']);

/** Read a validated small-string UI key; an unrecognised stored value
 *  is reset to the default and written back (D-09 §3-2, decided). */
const loadValidated = (key: string, valid: Set<string>, fallback: string): string => {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    if (valid.has(raw)) return raw;
    localStorage.setItem(key, fallback);
    return fallback;
  } catch {
    return fallback;
  }
};

const saveRaw = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
};

/** Font: null means "no choice stored yet" — the deck keeps the
 *  product's current (default) font stack untouched. */
export const loadUiFont = (): UiFontId | null => {
  try {
    const raw = localStorage.getItem(FONT_STORAGE_KEY);
    if (raw == null) return null;
    if (FONT_IDS.has(raw)) return raw as UiFontId;
    localStorage.removeItem(FONT_STORAGE_KEY);
    return null;
  } catch {
    return null;
  }
};
export const saveUiFont = (font: UiFontId) => saveRaw(FONT_STORAGE_KEY, font);
export const fontStackFor = (font: UiFontId): string =>
  UI_FONT_OPTIONS.find((option) => option.id === font)?.stack ?? UI_FONT_OPTIONS[1].stack;

/** Monochrome: the decided default (2026-11-30) is "UI only,
 *  grayscale (階調あり)". An absent key therefore reads as
 *  'grayscale'; the deck applies it to the UI subtree only. */
export const loadUiMonochrome = (): UiMonochrome =>
  loadValidated(MONOCHROME_STORAGE_KEY, MONOCHROME_VALUES, 'grayscale') as UiMonochrome;
export const saveUiMonochrome = (mode: UiMonochrome) => saveRaw(MONOCHROME_STORAGE_KEY, mode);

/** CSS filter applied to the deck (UI only — the canvas is a sibling
 *  subtree and is never filtered; canvas monochrome is a separate
 *  matter per D-09 §2-2).
 *
 *  Stage 6: 'grayscale' keeps the filter (gradations are the point of
 *  that mode). 'binary' no longer uses a filter at all: the deck root
 *  carries data-mono="binary" and styles.css thresholds the deck's
 *  tokens and neutral utilities to pure black / pure white instead.
 *  The token route is what lets semantic colours (error red, warning
 *  amber, success emerald, the sky changed-dot) survive — a deck-wide
 *  filter greyed them along with everything else. */
export const monochromeFilterFor = (mode: UiMonochrome): string | undefined => {
  if (mode === 'grayscale') return 'grayscale(1)';
  return undefined;
};

export const defaultUiLanguage = (): UiLanguage => {
  try {
    return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('ja') ? 'ja' : 'en';
  } catch {
    return 'ja';
  }
};
export const loadUiLanguage = (): UiLanguage =>
  loadValidated(LANGUAGE_STORAGE_KEY, LANGUAGE_VALUES, defaultUiLanguage()) as UiLanguage;
export const saveUiLanguage = (language: UiLanguage) => saveRaw(LANGUAGE_STORAGE_KEY, language);

/** Visual density (D-06 idea 7): a separate axis from Basic/Pro
 *  content density. Stage 5 provided the S1 home for the default;
 *  stage 6 applies the spacing through the deck root's data-density
 *  attribute and the density rules in styles.css. Font sizes are
 *  never scaled — the 11px readability floor holds in both densities. */
export const loadUiVisualDensity = (): UiVisualDensity =>
  loadValidated(VISUAL_DENSITY_STORAGE_KEY, DENSITY_VALUES, 'comfortable') as UiVisualDensity;
export const saveUiVisualDensity = (density: UiVisualDensity) => saveRaw(VISUAL_DENSITY_STORAGE_KEY, density);
