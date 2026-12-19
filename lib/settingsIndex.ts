/**
 * UI shell stage 5 (prototype): the settings page's single index.
 *
 * One index, two surfaces: the settings page's own search and the
 * panel-side reveal both resolve through the parameter catalog —
 * the page never grows a second, private index (plan stage 5:
 * 索引の単一化). The catalog (lib/parameterCatalog.ts) stays the
 * single source for row-able parameters; this module adds, on top
 * of it:
 *
 *  - the stage-5 small-sheet classification of which catalog rows
 *    the page itself carries as editable rows (the rest are reached
 *    by search + reveal into the panel, exactly like CommandPalette);
 *  - the non-catalog config keys (no row metadata anywhere), which
 *    the plan requires to be findable by name and reveal-able to
 *    their owning section as the minimum bar;
 *  - section entries (solvers, MIDI / OSC) whose home is a panel
 *    section, so search can land there too.
 *
 * Classification (stage-5 small sheet, following branch3-sorting §8
 * and PLAN_UI_SHELL stage 5):
 *  - S1/S2/S3/B4/B6 live on the page's 環境 tab as native controls.
 *  - B1 solvers: the page carries an entry per solver (summary +
 *    reveal into the panel section). Enable toggles and major
 *    amounts stay panel-canonical; deep rows are reached by search.
 *  - B2/B3 (layer2/layer3) and the layer1/audio tabs: the page
 *    carries the tab's 主要行 — the product's own primary set
 *    (BASIC_PRIMARY_KEYS, the same allowlist Basic mode uses) —
 *    as editable rows. Everything else: search + reveal.
 */

import type { ParticleConfig } from '../types';
import { PARAMETER_CATALOG, type ParameterCatalogEntry } from './parameterCatalog';
import { BASIC_PRIMARY_KEYS } from './basicPrimaryParameters';
import { DEFAULT_CONFIG } from './appStateConfigDefaults';
import { AI_PARAM_SPECS } from './aiControlCatalog';
import { PANEL_TOGGLES } from './panelToggleEntries';
import { catalogLabel, catalogMatchesSearch, getUiLanguageNow, t as i18nT, translate as i18nTranslate, type UiLanguage } from './i18n';
import { ENV_ROWS, PLAY_SECTION_ENTRIES } from './settingsDeclarations';
import type { ControlPanelTab } from '../components/controlPanelParts';

export type SettingsPageTab = 'env' | 'global' | 'layer1' | 'layer2' | 'layer3' | 'audio';

export const SETTINGS_PAGE_TABS: { id: SettingsPageTab; label: string }[] = [
  { id: 'env', label: '環境' },
  { id: 'global', label: '共通' },
  // UI prototype stage 3 / F: layers are called "Layer N" everywhere.
  { id: 'layer1', label: 'Layer 1' },
  { id: 'layer2', label: 'Layer 2' },
  { id: 'layer3', label: 'Layer 3' },
  { id: 'audio', label: '音' },
];

/** B1 solver entries (branch3 B1: about 380 deep keys across the
 *  solvers; the page carries the entry, the panel keeps the body). */
export interface SolverEntryDef {
  prefix: string;
  name: string;
  nameEn: string;
  enableKey: keyof ParticleConfig | null;
}

export const SOLVER_ENTRIES: SolverEntryDef[] = [
  { prefix: 'gpgpuLiquid', name: '液体 Liquid', nameEn: 'Liquid', enableKey: 'gpgpuLiquidEnabled' },
  { prefix: 'gpgpuFlip', name: 'FLIP 流体', nameEn: 'FLIP fluid', enableKey: 'gpgpuFlipEnabled' },
  { prefix: 'gpgpuSph', name: 'SPH 粒子法', nameEn: 'SPH particles', enableKey: 'gpgpuSphEnabled' },
  { prefix: 'gpgpuGrains', name: '粉体 Grains', nameEn: 'Grains', enableKey: 'gpgpuGrainsEnabled' },
  { prefix: 'gpgpuVellum', name: '布 Vellum', nameEn: 'Vellum cloth', enableKey: null },
  { prefix: 'gpgpuRigid', name: '剛体 Rigid', nameEn: 'Rigid bodies', enableKey: null },
  { prefix: 'gpgpuPyro', name: '煙・炎 Pyro', nameEn: 'Pyro (smoke & fire)', enableKey: 'gpgpuPyroEnabled' },
  { prefix: 'gpgpuAttractor', name: '吸引場 Attractor', nameEn: 'Attractor field', enableKey: 'gpgpuAttractorEnabled' },
  { prefix: 'gpgpuBoids', name: '群れ Boids', nameEn: 'Boids flock', enableKey: 'gpgpuBoidsEnabled' },
  { prefix: 'gpgpuCsg', name: 'CSG 形状', nameEn: 'CSG shapes', enableKey: 'gpgpuCsgEnabled' },
  { prefix: 'gpgpuMesh', name: 'メッシュ Mesh', nameEn: 'Mesh', enableKey: null },
  { prefix: 'gpgpuSteer', name: '操舵 Steer', nameEn: 'Steering', enableKey: null },
];

/** Display name of a solver entry in the given language (stage 7). */
export const solverDisplayName = (solver: SolverEntryDef, language: UiLanguage): string =>
  language === 'en' ? solver.nameEn : solver.name;

export const solverCatalogRows = (prefix: string): ParameterCatalogEntry[] =>
  PARAMETER_CATALOG.filter((entry) => entry.tab === 'global' && String(entry.key).startsWith(prefix));

/** Catalog rows the page itself carries as editable rows for a
 *  catalog tab: the tab's primary set (BASIC_PRIMARY_KEYS). */
export const pageRowsForTab = (tab: Exclude<SettingsPageTab, 'env' | 'global'>): ParameterCatalogEntry[] => {
  const primary = BASIC_PRIMARY_KEYS[tab];
  if (!primary) return [];
  return PARAMETER_CATALOG.filter((entry) => entry.tab === tab && primary.has(entry.key as string));
};

export const catalogRowsForTab = (tab: ControlPanelTab): ParameterCatalogEntry[] =>
  PARAMETER_CATALOG.filter((entry) => entry.tab === tab);

/** A key the page carries natively on the 環境 tab (S2/S3/B4 rows
 *  that are also catalog rows would double-list; none of the S keys
 *  are catalog rows today, but keep the guard). */
export const ENV_NATIVE_KEYS = new Set<string>(
  ENV_ROWS.flatMap((row) => (row.configKey ? [row.configKey] : [])),
);

/** Owning panel tab guess for a non-catalog key (prefix heuristic;
 *  the reveal lands on the tab and the panel's own reveal pass then
 *  looks for the row by name). */
export const guessPanelTab = (key: string): ControlPanelTab => {
  if (key.startsWith('layer2')) return 'layer2';
  if (key.startsWith('layer3')) return 'layer3';
  if (key.startsWith('layer1') || key === 'baseSize' || key === 'sphereRadius') return 'layer1';
  if (key.startsWith('audio') || key.startsWith('synth')) return 'audio';
  if (key.startsWith('ambient')) return 'ambient';
  return 'global';
};

export type SettingsSearchResult =
  | { kind: 'page-row'; id: string; title: string; hint: string; pageTab: SettingsPageTab; anchor: string }
  | { kind: 'reveal-catalog'; id: string; title: string; hint: string; entry: ParameterCatalogEntry }
  | { kind: 'reveal-key'; id: string; title: string; hint: string; key: string; tab: ControlPanelTab }
  | { kind: 'reveal-section'; id: string; title: string; hint: string; tab: ControlPanelTab; label: string };

const AI_GLOSS_BY_KEY = new Map<string, string>(AI_PARAM_SPECS.map((spec) => [spec.key as string, spec.gloss]));

/** Is this catalog entry carried by the page as an editable row?
 *  Returns the page anchor when yes. */
export const pageAnchorForCatalogEntry = (entry: ParameterCatalogEntry): { pageTab: SettingsPageTab; anchor: string } | null => {
  if (entry.tab === 'layer1' || entry.tab === 'layer2' || entry.tab === 'layer3' || entry.tab === 'audio') {
    const primary = BASIC_PRIMARY_KEYS[entry.tab];
    if (primary?.has(entry.key as string)) {
      return { pageTab: entry.tab, anchor: `row-${entry.key as string}` };
    }
  }
  return null;
};

const CATALOG_KEY_SET = new Set<string>(PARAMETER_CATALOG.map((entry) => entry.key as string));

/** All config keys with no catalog row (no row metadata): findable
 *  by key name (and by AI gloss where one exists), reveal to the
 *  owning tab. Built once from the defaults — the same key universe
 *  normalizeConfig accepts. */
export const NON_CATALOG_KEYS: string[] = Object.keys(DEFAULT_CONFIG as unknown as Record<string, unknown>)
  .filter((key) => !CATALOG_KEY_SET.has(key))
  .sort();

/** Search-only aliases for the retired layer notation. UI prototype
 *  stage 5 unified the displayed name 「レイヤーN」 to 「Layer N」
 *  (labels, descriptions, AI glosses, toggle words); the old form is
 *  kept here as a query alias so a search typed the old way still
 *  lands on the same items. The alias is never displayed: it only
 *  adds a second query form that every matcher below also tries.
 *  The alias is emitted in the display casing ("Layer"); since UI
 *  prototype stage 7 every matcher compares case-insensitively, so
 *  the casing no longer matters for the match. Queries without
 *  「レイヤー」 get exactly one form (the trimmed query). */
export const settingsSearchQueryForms = (query: string): string[] => {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const forms = [trimmed];
  if (trimmed.includes('レイヤー')) {
    const alias = trimmed
      .replace(/レイヤー[ \u3000]?(?=[0-9])/g, 'Layer ')
      .replace(/レイヤー/g, 'Layer');
    if (alias !== trimmed) forms.push(alias);
  }
  return forms;
};

export const searchSettingsIndex = (
  query: string,
  limit = 40,
  changedOnlyKeys: Set<string> | null = null,
): SettingsSearchResult[] => {
  const forms = settingsSearchQueryForms(query);
  if (forms.length === 0) return [];
  const needles = forms.map((form) => form.toLowerCase());
  /** UI prototype stage 7: every haystack (keys, English and Japanese
   *  text, toggle words, AI gloss) is compared case-insensitively.
   *  Only the comparison folds case; titles and hints are built from
   *  the items' own text, unchanged. */
  const hitLower = (hay: string): boolean => needles.some((needle) => hay.toLowerCase().includes(needle));
  /** word lists that match in both directions (extensions, sections) */
  const hitWords = (words: string[]): boolean =>
    needles.some((needle) => words.some((word) => {
      const w = word.toLowerCase();
      return w.includes(needle) || needle.includes(w);
    }));
  const results: SettingsSearchResult[] = [];

  // Every native row of the 環境 tab (lib/settingsDeclarations ENV_ROWS —
  // the same table the page renders its anchors from): findable by the
  // label in either language, an alias, or the config key. The title
  // is the localized label, never the raw key. Rows that are not config
  // values (props / localStorage / store state) have no changed-only
  // state, so the changed-only filter hides them.
  for (const row of ENV_ROWS) {
    if (changedOnlyKeys && (!row.configKey || !changedOnlyKeys.has(row.configKey))) continue;
    const hay = [
      i18nTranslate('ja', row.labelId),
      i18nTranslate('en', row.labelId),
      ...row.aliases,
      row.configKey ?? '',
    ].join('\n');
    if (!hitLower(hay)) continue;
    results.push({
      kind: 'page-row',
      id: row.configKey ? `env:${row.configKey}` : `env:${row.anchor}`,
      title: i18nT(row.labelId),
      hint: i18nT('settings.hintEnvNative'),
      pageTab: 'env',
      anchor: row.anchor,
    });
    if (results.length >= limit) return results;
  }

  // Panel toggles (generated index, lib/panelToggleEntries.ts):
  // toggles whose key has no catalog row were findable only by
  // exact key name, and the reveal pass — which matches rows by
  // their visible label — could not land on them. The result
  // title is the panel label itself, for both surfaces. The
  // table is generated from the components by
  // scripts/generate-panel-toggle-index.mjs.
  const emittedToggleKeys = new Set<string>();
  for (const toggle of PANEL_TOGGLES) {
    if (changedOnlyKeys && !changedOnlyKeys.has(toggle.key)) continue;
    const hay = [toggle.label, toggle.key, ...(toggle.words ?? [])].join('\n');
    if (!hitLower(hay)) continue;
    results.push({
      kind: 'reveal-key',
      id: `key:${toggle.key}`,
      title: toggle.label,
      hint: i18nT('settings.hintReveal', { key: toggle.key }),
      key: toggle.key,
      tab: guessPanelTab(toggle.key),
    });
    emittedToggleKeys.add(toggle.key);
    if (results.length >= limit) return results;
  }

  for (const entry of PARAMETER_CATALOG) {
    const gloss = AI_GLOSS_BY_KEY.get(entry.key as string);
    const hit =
      forms.some((form) => catalogMatchesSearch(entry.key as string, entry.label, form, { foldCase: true }))
      || hitLower(gloss ?? '');
    if (!hit) continue;
    if (changedOnlyKeys && !changedOnlyKeys.has(entry.key as string)) continue;
    const page = pageAnchorForCatalogEntry(entry);
    if (page) {
      results.push({
        kind: 'page-row',
        id: `page:${entry.key as string}`,
        title: catalogLabel(entry.key as string, entry.label, getUiLanguageNow()),
        hint: i18nT('settings.hintPageRow', { key: entry.key as string }),
        pageTab: page.pageTab,
        anchor: page.anchor,
      });
    } else {
      results.push({
        kind: 'reveal-catalog',
        id: `reveal:${entry.key as string}`,
        title: catalogLabel(entry.key as string, entry.label, getUiLanguageNow()),
        hint: i18nT('settings.hintReveal', { key: entry.key as string }),
        entry,
      });
    }
    if (results.length >= limit) return results;
  }

  for (const key of NON_CATALOG_KEYS) {
    if (ENV_NATIVE_KEYS.has(key)) continue;
    if (emittedToggleKeys.has(key)) continue;
    if (changedOnlyKeys && !changedOnlyKeys.has(key)) continue;
    const gloss = AI_GLOSS_BY_KEY.get(key);
    if (!hitLower(key) && !hitLower(gloss ?? '')) continue;
    results.push({
      kind: 'reveal-key',
      id: `key:${key}`,
      title: gloss ?? key,
      hint: i18nT('settings.hintReveal', { key }),
      key,
      tab: guessPanelTab(key),
    });
    if (results.length >= limit) return results;
  }

  for (const solver of SOLVER_ENTRIES) {
    if (
      hitLower(solver.name)
      || hitLower(solver.nameEn)
      || hitLower(solver.prefix)
    ) {
      results.push({
        kind: 'page-row',
        id: `solver:${solver.prefix}`,
        title: solverDisplayName(solver, getUiLanguageNow()),
        hint: i18nT('settings.hintSolver'),
        pageTab: 'global',
        anchor: `solver-${solver.prefix}`,
      });
    }
    if (results.length >= limit) return results;
  }

  // The Extensions master row (env tab, EXT-2) is the b7 row of ENV_ROWS above.

  const sectionEntries: { title: string; label: string; tab: ControlPanelTab; words: string[] }[] = [
    { title: i18nT('settings.paramLayersSectionTitle'), label: 'Curves', tab: 'global', words: ['レイヤー', '重ね合わせ', 'ドープシート', 'layer', 'layering', 'dopesheet', 'キーフレーム', 'keyframe', 'トラック', 'track'] },
    { title: i18nT('settings.midiSectionTitle'), label: 'MIDI Control', tab: 'play', words: ['midi', 'ミディ'] },
    { title: i18nT('settings.oscSectionTitle'), label: 'OSC Control', tab: 'play', words: ['osc'] },
    { title: i18nT('settings.groupDisplaySectionTitle'), label: 'Named Groups', tab: 'global', words: ['表示ルール', 'グループ表示', 'group display', 'display rule'] },
    { title: i18nT('settings.shapeAssetsSectionTitle'), label: 'Shape Graph Assets', tab: 'play', words: ['形状資産', '形状グラフ', '登録簿', 'shape graph', 'shape asset', 'registry'] },
    { title: i18nT('settings.pbrLightsSectionTitle'), label: 'PBR Lights', tab: 'global', words: ['ライト', 'light', '照明', 'pbr lights'] },
  ];
  for (const section of sectionEntries) {
    if (hitWords(section.words)) {
      results.push({
        kind: 'reveal-section',
        id: `section:${section.label}`,
        title: section.title,
        hint: i18nT('settings.hintPlaySection'),
        tab: section.tab,
        label: section.label,
      });
    }
  }

  // Panel sections with no config key of their own (declared in
  // lib/settingsDeclarations PLAY_SECTION_ENTRIES). Matched one-way
  // (the query must be contained in a title / label / word) so short
  // words do not produce reverse-containment false hits.
  for (const section of PLAY_SECTION_ENTRIES) {
    const hay = [
      i18nTranslate('ja', section.titleId),
      i18nTranslate('en', section.titleId),
      section.label,
      ...section.words,
    ].join('\n');
    if (!hitLower(hay)) continue;
    results.push({
      kind: 'reveal-section',
      id: `section:${section.label}`,
      title: i18nT(section.titleId),
      hint: i18nT('settings.hintPlaySection'),
      tab: section.tab,
      label: section.label,
    });
  }

  return results.slice(0, limit);
};
