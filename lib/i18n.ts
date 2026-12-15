/**
 * UI shell stage 7 (prototype): the language foundation — one
 * dictionary, one reactive language state, instant switching.
 *
 * Decided shape (PLAN_UI_SHELL stage 7 / branch3-settings-extras §6,
 * D-02): range C (the whole UI), no staged A→B→C rollout. The stored
 * choice itself lives in S1 (lib/uiAppearance.ts, key
 * `kalokagathia.language.v1`, default = browser language); this
 * module owns the *resolved* language the deck renders with, so a
 * change in the settings page re-renders every subscribed component
 * in place — no reload, no remount of the scene.
 *
 * Lookup order for a UI string: current language → Japanese (the
 * authoring language of the shell copy) → the id itself, so a
 * missing entry degrades to readable text instead of a blank.
 *
 * Catalog text is NOT duplicated into the UI dictionary: parameter
 * labels and descriptions resolve through the catalog helpers below
 * (labels: English is the catalog's own `label`, Japanese lives in
 * lib/parameterLabelsJa.ts; descriptions: Japanese is
 * lib/parameterDescriptions.ts, English is
 * lib/parameterDescriptionsEn.ts). Search indexes match BOTH
 * languages regardless of the display language (plan stage 7).
 *
 * Preset names and preset descriptions are data, not UI text, and
 * stay out of scope (plan stage 7 boundary). Export file names are
 * out of scope; export result messages are UI text.
 */

import React from 'react';
import { loadUiLanguage, type UiLanguage } from './uiAppearance';
import { UI_STRINGS, type UiStringId } from './uiStrings';
import { PARAMETER_LABELS_JA } from './parameterLabelsJa';
import { getParameterDescription } from './parameterDescriptions';
import { getParameterDescriptionEn } from './parameterDescriptionsEn';

export type { UiLanguage };
export type { UiStringId };

/* ------------------------------------------------------------------ */
/* Reactive language state                                             */
/* ------------------------------------------------------------------ */

let currentLanguage: UiLanguage = (() => {
  try {
    return loadUiLanguage();
  } catch {
    return 'ja';
  }
})();

const listeners = new Set<() => void>();

const subscribeUiLanguage = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getUiLanguageNow = (): UiLanguage => currentLanguage;

/** Move the resolved language. ControlPanel calls this from the S1
 *  language control (which also persists the choice); every
 *  useUiLanguage()/useT() subscriber re-renders immediately. */
export const setUiLanguageNow = (language: UiLanguage): void => {
  if (language === currentLanguage) return;
  currentLanguage = language;
  listeners.forEach((listener) => listener());
};

export const useUiLanguage = (): UiLanguage =>
  React.useSyncExternalStore(subscribeUiLanguage, getUiLanguageNow, () => 'ja' as UiLanguage);

/* ------------------------------------------------------------------ */
/* UI string lookup                                                    */
/* ------------------------------------------------------------------ */

const interpolate = (text: string, params?: Record<string, string | number>): string => {
  if (!params) return text;
  return text.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, name: string) =>
    params[name] !== undefined ? String(params[name]) : whole,
  );
};

export const translate = (
  language: UiLanguage,
  id: UiStringId,
  params?: Record<string, string | number>,
): string => {
  const entry = UI_STRINGS[id];
  if (!entry) return id;
  return interpolate(entry[language] ?? entry.ja, params);
};

/** Imperative lookup against the resolved language (event handlers,
 *  DOM passes, non-React modules). React components should prefer
 *  useT() so they re-render on a switch. */
export const t = (id: UiStringId, params?: Record<string, string | number>): string =>
  translate(currentLanguage, id, params);

export const useT = (): ((id: UiStringId, params?: Record<string, string | number>) => string) => {
  const language = useUiLanguage();
  return React.useCallback(
    (id: UiStringId, params?: Record<string, string | number>) => translate(language, id, params),
    [language],
  );
};

/* ------------------------------------------------------------------ */
/* Catalog text (labels + descriptions, both languages searchable)     */
/* ------------------------------------------------------------------ */

/** Display label for a catalog entry in the given language. English
 *  is the catalog's own label; Japanese comes from the stage-7
 *  dictionary keyed by config key, falling back to the English label
 *  (proper-noun-ish labels read the same in both). */
export const catalogLabel = (key: string, englishLabel: string, language: UiLanguage): string =>
  language === 'ja' ? PARAMETER_LABELS_JA[key] ?? englishLabel : englishLabel;

/** Display description for a catalog key in the given language. */
export const catalogDescription = (key: string, language: UiLanguage): string | undefined =>
  language === 'en' ? getParameterDescriptionEn(key) : getParameterDescription(key);

/** Does this catalog entry match a search needle in EITHER language
 *  (label, Japanese label, key, Japanese description, English
 *  description)? Plan stage 7: the parameter search index answers in
 *  the display language's labels — and, by holding both, in the
 *  other language too.
 *  UI prototype stage 7: `foldCase` makes the Japanese label /
 *  description comparisons case-insensitive as well (the settings
 *  search passes it, so 「layer 2」 finds 「Layer 2の…」). Without it the
 *  Japanese comparisons stay case-sensitive, as before. Only the
 *  comparison is folded; no displayed text changes. */
export const catalogMatchesSearch = (
  key: string,
  englishLabel: string,
  query: string,
  options: { foldCase?: boolean } = {},
): boolean => {
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  if (englishLabel.toLowerCase().includes(needle)) return true;
  if (key.toLowerCase().includes(needle)) return true;
  const jaNeedle = options.foldCase ? needle : query.trim();
  const jaHay = (text: string): string => (options.foldCase ? text.toLowerCase() : text);
  const jaLabel = PARAMETER_LABELS_JA[key];
  if (jaLabel && jaHay(jaLabel).includes(jaNeedle)) return true;
  const jaDesc = getParameterDescription(key);
  if (jaDesc && jaHay(jaDesc).includes(jaNeedle)) return true;
  const enDesc = getParameterDescriptionEn(key);
  if (enDesc && enDesc.toLowerCase().includes(needle)) return true;
  return false;
};

/* ------------------------------------------------------------------ */
/* Locale-aware formatting (dates / numbers follow the language)       */
/* ------------------------------------------------------------------ */

export const uiLocale = (language: UiLanguage): string => (language === 'ja' ? 'ja-JP' : 'en-US');

export const formatUiDateTime = (value: Date | number | string, language: UiLanguage = currentLanguage): string =>
  new Date(value).toLocaleString(uiLocale(language));

export const formatUiTime = (
  value: Date | number | string,
  language: UiLanguage = currentLanguage,
  options?: Intl.DateTimeFormatOptions,
): string => new Date(value).toLocaleTimeString(uiLocale(language), options);

export const formatUiNumber = (
  value: number,
  language: UiLanguage = currentLanguage,
  options?: Intl.NumberFormatOptions,
): string => value.toLocaleString(uiLocale(language), options);
