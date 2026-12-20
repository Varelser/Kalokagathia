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
import { catalogDescription, catalogLabel, catalogMatchesSearch, getUiLanguageNow, t as i18nT, translate as i18nTranslate, type UiLanguage } from './i18n';
import type { ControlPanelTab } from '../components/controlPanelParts';
import { ENV_ROWS, PLAY_SECTION_ENTRIES } from './settingsDeclarations';
import {
  EXT_OPERATION_DECLS,
  PANEL_OWNER_TAB_RULES,
} from './settingsIndexDeclarations';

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
export const guessPanelTab = (key: string): ControlPanelTab =>
  PANEL_OWNER_TAB_RULES.find((rule) => rule.test(key))?.tab ?? 'global';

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
  if (trimmed.includes('レイヤ')) {
    const alias = trimmed
      .replace(/レイヤー?[ \u3000]?(?=[0-9])/g, 'Layer ')
      .replace(/レイヤー?/g, 'Layer');
    if (alias !== trimmed) forms.push(alias);
  }
  return forms;
};


/* ------------------------------------------------------------------ *
 * R2: matching, scoring and result assembly
 * ------------------------------------------------------------------ */

/** 2-4 表記ゆれ: NFKC（全角英数→半角）・小文字・カタカナ→ひらがな・長音符の除去。
 *  比較専用で、表示文字列は変えない。 */
const normalizeCache = new Map<string, string>();
export const normalizeSearchText = (text: string): string => {
  const hit = normalizeCache.get(text);
  if (hit !== undefined) return hit;
  const folded = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/ー/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  normalizeCache.set(text, folded);
  return folded;
};

const NON_ASCII = /\P{ASCII}/u;

interface Field {
  text: string;
  weight: number;
}

interface QueryForm {
  phrase: string;
  tokens: string[];
}

const toQueryForms = (forms: string[]): QueryForm[] =>
  forms.map((form) => {
    const phrase = normalizeSearchText(form);
    return { phrase, tokens: phrase.split(' ').filter(Boolean) };
  });

/** 0 = 不一致。完全一致 > 前方一致 > 語頭一致 > 部分一致。
 *  フレーズ一致が無くても、複数語の query は「全語がどこかの欄に含まれる」(AND) で拾う。 */
const scoreFields = (queryForms: QueryForm[], fields: Field[]): number => {
  const hays = fields.map((field) => ({ hay: normalizeSearchText(field.text), weight: field.weight }));
  let best = 0;
  for (const form of queryForms) {
    if (!form.phrase) continue;
    for (const { hay, weight } of hays) {
      const at = hay.indexOf(form.phrase);
      if (at < 0) continue;
      const quality = hay === form.phrase ? 100 : at === 0 ? 70 : /[ _\-/(（・]/.test(hay[at - 1] ?? '') || /[a-z][A-Z]/.test(hay.slice(at - 1, at + 1)) ? 50 : 30;
      best = Math.max(best, quality * weight);
    }
    if (form.tokens.length > 1) {
      const joined = hays.map((entry) => entry.hay).join('\n');
      if (form.tokens.every((token) => joined.includes(token))) best = Math.max(best, 10);
    }
  }
  return best;
};

/** 2-6 語境界照合（拡張・節の語）。双方向 includes をやめ、
 *  英数字の語は語頭一致、非 ASCII の語は部分一致。
 *  query が語より長い逆向き（query ⊃ 語）は、3 文字以上の非 ASCII 語に限る。
 *  複数語の query は全語が何かの語に当たったときだけ一致（AND）。 */
const wordHit = (word: string, token: string): boolean => {
  if (word === token) return true;
  if (NON_ASCII.test(word)) {
    return word.includes(token) || (word.length >= 3 && token.includes(word));
  }
  return word.split(' ').some((part) => part.startsWith(token)) || word.startsWith(token);
};
const scoreWords = (queryForms: QueryForm[], words: string[]): number => {
  const normalized = words.map(normalizeSearchText);
  for (const form of queryForms) {
    if (form.tokens.length === 0) continue;
    if (normalized.some((word) => word === form.phrase)) return 60;
    if (form.tokens.every((token) => normalized.some((word) => wordHit(word, token)))) return 40;
  }
  return 0;
};

export interface SettingsSearchOptions {
  /** false: 旧挙動（走査順のまま。スコア整列・ページ内行の先頭固定をしない）。既定 true。 */
  rank?: boolean;
  /** true: changed-only でもソルバ・拡張・節を従来どおり常に出す。既定 false（変更判定できる分だけ絞る）。 */
  legacyChangedOnly?: boolean;
}

export interface SettingsSearchOutcome {
  results: SettingsSearchResult[];
  /** limit で切る前の総件数 */
  total: number;
  /** limit で切り捨てた件数（「ほかN件」） */
  hidden: number;
}

const TAB_HINT_ID = {
  global: 'tab.global',
  play: 'tab.play',
} as const;

/** パネル側の節への入口。表の書式は、ソース文字列を検査する既存テストが固定している。 */
export const sectionEntries = (): { title: string; label: string; tab: ControlPanelTab; words: string[] }[] => [
  { title: i18nT('settings.paramLayersSectionTitle'), label: 'Curves', tab: 'global', words: ['レイヤー', '重ね合わせ', 'ドープシート', 'layer', 'layering', 'dopesheet', 'キーフレーム', 'keyframe', 'トラック', 'track'] },
  { title: i18nT('settings.midiSectionTitle'), label: 'MIDI Control', tab: 'play', words: ['midi', 'ミディ'] },
  { title: i18nT('settings.oscSectionTitle'), label: 'OSC Control', tab: 'play', words: ['osc'] },
  { title: i18nT('settings.groupDisplaySectionTitle'), label: 'Named Groups', tab: 'global', words: ['表示ルール', 'グループ表示', 'group display', 'display rule'] },
  { title: i18nT('settings.shapeAssetsSectionTitle'), label: 'Shape Graph Assets', tab: 'play', words: ['形状資産', '形状グラフ', '登録簿', 'shape graph', 'shape asset', 'registry'] },
  { title: i18nT('settings.pbrLightsSectionTitle'), label: 'PBR Lights', tab: 'global', words: ['ライト', 'light', '照明', 'pbr lights'] },
];

const TOGGLE_BY_KEY = new Map(PANEL_TOGGLES.map((toggle) => [toggle.key, toggle]));

/** 検索を実走して、切り捨て件数も返す。 */
export const searchSettingsIndexDetailed = (
  query: string,
  limit = 40,
  changedOnlyKeys: Set<string> | null = null,
  options: SettingsSearchOptions = {},
): SettingsSearchOutcome => {
  const forms = settingsSearchQueryForms(query);
  if (forms.length === 0) return { results: [], total: 0, hidden: 0 };
  const queryForms = toQueryForms(forms);
  const language = getUiLanguageNow();
  const rank = options.rank !== false;
  const hideUnkeyed = Boolean(changedOnlyKeys) && !options.legacyChangedOnly;
  const scored: { result: SettingsSearchResult; score: number }[] = [];
  const push = (result: SettingsSearchResult, score: number): void => {
    if (score > 0) scored.push({ result, score });
  };
  const changedHasPrefix = (prefix: string): boolean => {
    if (!changedOnlyKeys) return true;
    for (const key of changedOnlyKeys) if (key.startsWith(prefix)) return true;
    return false;
  };

  // 環境タブのネイティブ行（宣言表 lib/settingsDeclarations の ENV_ROWS —
  // ページが data-settings-anchor を描く同じ表）。config 行は表示名
  // （両言語）・別名・キー名で当たり、タイトルは表示名。非 config 行は
  // 変更状態を持たないため、changed-only では 2-7 の整理（hideUnkeyed）
  // に従って隠す。拡張の主開閉行は下の拡張行で扱う。
  for (const row of ENV_ROWS) {
    if (changedOnlyKeys) {
      if (row.configKey) {
        if (!changedOnlyKeys.has(row.configKey)) continue;
      } else if (hideUnkeyed) {
        continue;
      }
    }
    push({
      kind: 'page-row',
      id: row.configKey ? `env:${row.configKey}` : `env:${row.anchor}`,
      title: i18nT(row.labelId),
      hint: i18nT('settings.hintEnvNative'),
      pageTab: 'env',
      anchor: row.anchor,
    }, scoreFields(queryForms, [
      { text: i18nTranslate('ja', row.labelId), weight: 1 }, { text: i18nTranslate('en', row.labelId), weight: 1 },
      ...(row.configKey ? [{ text: row.configKey, weight: 0.8 }] : []),
      ...row.aliases.map((text) => ({ text, weight: 0.8 })),
    ]));
  }

  // 1-3: 拡張パッケージの操作行（宣言は lib/settingsIndexDeclarations）。
  // 行そのものは拡張節の中にあり、着地は節の先頭アンカー（主開閉）に統一する。
  if (!hideUnkeyed) {
    for (const decl of EXT_OPERATION_DECLS) {
      push({
        kind: 'page-row',
        id: `envrow:${decl.id}`,
        title: language === 'en' ? decl.en : decl.ja,
        hint: i18nT('settings.hintEnvNative'),
        pageTab: 'env',
        anchor: decl.anchor,
      }, scoreFields(queryForms, [
        { text: decl.ja, weight: 1 }, { text: decl.en, weight: 1 },
        ...decl.aliases.map((text) => ({ text, weight: 0.8 })),
      ]));
    }
  }

  // パネルのトグル（生成表）
  const emittedToggleKeys = new Set<string>();
  for (const toggle of PANEL_TOGGLES) {
    if (changedOnlyKeys && !changedOnlyKeys.has(toggle.key)) continue;
    const score = scoreFields(queryForms, [
      { text: toggle.label, weight: 1 }, { text: toggle.key, weight: 0.8 },
      ...(toggle.words ?? []).map((text) => ({ text, weight: 0.8 })),
    ]);
    push({
      kind: 'reveal-key',
      id: `key:${toggle.key}`,
      title: toggle.label,
      hint: i18nT('settings.hintReveal', { key: toggle.key }),
      key: toggle.key,
      tab: guessPanelTab(toggle.key),
    }, score);
    // 1-4: ヒットの有無に関わらず、表に載るキーはカタログ側の二重出力から外す
    emittedToggleKeys.add(toggle.key);
  }

  // カタログ（1-4: ページ行を持たず、トグル表にも載るキーは二重に出さない）
  for (const entry of PARAMETER_CATALOG) {
    const key = entry.key as string;
    if (changedOnlyKeys && !changedOnlyKeys.has(key)) continue;
    const page = pageAnchorForCatalogEntry(entry);
    if (!page && emittedToggleKeys.has(key)) continue;
    const gloss = AI_GLOSS_BY_KEY.get(key);
    const jaLabel = catalogLabel(key, entry.label, 'ja');
    const enLabel = catalogLabel(key, entry.label, 'en');
    const descJa = catalogDescription(key, 'ja');
    const descEn = catalogDescription(key, 'en');
    let score = scoreFields(queryForms, [
      { text: entry.label, weight: 1 }, { text: jaLabel, weight: 1 }, { text: enLabel, weight: 1 },
      { text: key, weight: 0.8 },
      { text: descJa ?? '', weight: 0.5 }, { text: descEn ?? '', weight: 0.5 },
      { text: gloss ?? '', weight: 0.5 },
    ]);
    // 旧判定（catalogMatchesSearch）でだけ当たる場合も落とさない
    if (score === 0 && forms.some((form) => catalogMatchesSearch(key, entry.label, form, { foldCase: true }))) score = 5;
    if (score === 0) continue;
    if (page) {
      push({
        kind: 'page-row',
        id: `page:${key}`,
        title: catalogLabel(key, entry.label, language),
        hint: i18nT('settings.hintPageRow', { key }),
        pageTab: page.pageTab,
        anchor: page.anchor,
      }, score);
    } else {
      push({
        kind: 'reveal-catalog',
        id: `reveal:${key}`,
        title: catalogLabel(key, entry.label, language),
        hint: i18nT('settings.hintReveal', { key }),
        entry,
      }, score);
    }
  }

  // カタログ外キー（キー名・gloss）
  for (const key of NON_CATALOG_KEYS) {
    if (ENV_NATIVE_KEYS.has(key)) continue;
    if (emittedToggleKeys.has(key)) continue;
    if (changedOnlyKeys && !changedOnlyKeys.has(key)) continue;
    const gloss = AI_GLOSS_BY_KEY.get(key);
    push({
      kind: 'reveal-key',
      id: `key:${key}`,
      title: gloss ?? key,
      hint: i18nT('settings.hintReveal', { key }),
      key,
      tab: guessPanelTab(key),
    }, scoreFields(queryForms, [{ text: key, weight: 0.8 }, { text: gloss ?? '', weight: 0.5 }]));
  }

  // ソルバ入口（2-7: changed-only では、その prefix のキーが 1 つでも変更されている入口だけ）
  for (const solver of SOLVER_ENTRIES) {
    if (changedOnlyKeys && !options.legacyChangedOnly && !changedHasPrefix(solver.prefix)) continue;
    push({
      kind: 'page-row',
      id: `solver:${solver.prefix}`,
      title: solverDisplayName(solver, language),
      hint: i18nT('settings.hintSolver'),
      pageTab: 'global',
      anchor: `solver-${solver.prefix}`,
    }, scoreFields(queryForms, [
      { text: solver.name, weight: 1 }, { text: solver.nameEn, weight: 1 }, { text: solver.prefix, weight: 0.8 },
    ]));
  }

  // 節（2-7: 変更判定を持てないため changed-only では隠す。3-4: ヒントは実際の着地タブ名）
  if (!hideUnkeyed) {
    for (const section of sectionEntries()) {
      push({
        kind: 'reveal-section',
        id: `section:${section.label}`,
        title: section.title,
        hint: i18nT('settings.hintSectionLanding', { tab: i18nT(TAB_HINT_ID[section.tab as 'global' | 'play']) }),
        tab: section.tab,
        label: section.label,
      }, scoreWords(queryForms, section.words));
    }
  }

  // パネル節のうち config キーを持たない節（宣言表 lib/settingsDeclarations
  // の PLAY_SECTION_ENTRIES、4-1）。タイトル（両言語）・ラベル・語への
  // 部分一致で当てる。
  for (const section of PLAY_SECTION_ENTRIES) {
    push({
      kind: 'reveal-section',
      id: `section:${section.label}`,
      title: i18nT(section.titleId),
      hint: i18nT('settings.hintPlaySection'),
      tab: section.tab,
      label: section.label,
    }, scoreFields(queryForms, [
      { text: i18nTranslate('ja', section.titleId), weight: 1 }, { text: i18nTranslate('en', section.titleId), weight: 1 },
      { text: section.label, weight: 1 },
      ...section.words.map((text) => ({ text, weight: 0.8 })),
    ]));
  }

  let ordered = scored;
  if (rank) {
    // 2-5: ページ内行を先頭に固定し、各群をスコア降順（同点は走査順）に整列してから切る
    const indexed = scored.map((item, index) => ({ ...item, index }));
    indexed.sort((a, b) => {
      const pa = a.result.kind === 'page-row' ? 1 : 0;
      const pb = b.result.kind === 'page-row' ? 1 : 0;
      if (pa !== pb) return pb - pa;
      if (a.score !== b.score) return b.score - a.score;
      return a.index - b.index;
    });
    ordered = indexed;
  }
  const total = ordered.length;
  const results = ordered.slice(0, limit).map((item) => item.result);
  return { results, total, hidden: total - results.length };
};

export const searchSettingsIndex = (
  query: string,
  limit = 40,
  changedOnlyKeys: Set<string> | null = null,
  options: SettingsSearchOptions = {},
): SettingsSearchResult[] => searchSettingsIndexDetailed(query, limit, changedOnlyKeys, options).results;

/* ------------------------------------------------------------------ *
 * R2: solver entry helpers (1-2)
 * ------------------------------------------------------------------ */

/** prefix に属するカタログ外キー（カタログ行を持たないキー）。 */
export const solverNonCatalogKeys = (prefix: string): string[] =>
  NON_CATALOG_KEYS.filter((key) => key.startsWith(prefix));

/** ソルバ入口の「深部 N件」: カタログ行 + カタログ外キー。 */
export const solverDeepCount = (prefix: string): number =>
  solverCatalogRows(prefix).length + solverNonCatalogKeys(prefix).length;

/** 「パネルで開く」の着地: カタログ行があればその先頭行、無ければ
 *  有効化キー → カタログ外キー先頭の順で reveal-key に落とす。
 *  （旧: `name.split(' ').pop()` のラベル推測で節を探していた）。 */
export type SolverRevealTarget =
  | { kind: 'catalog'; entry: ParameterCatalogEntry }
  | { kind: 'key'; key: string; title: string };

export const solverRevealTarget = (solver: SolverEntryDef): SolverRevealTarget | null => {
  const first = solverCatalogRows(solver.prefix)[0];
  if (first) return { kind: 'catalog', entry: first };
  const candidates = [
    ...(solver.enableKey ? [solver.enableKey as string] : []),
    ...solverNonCatalogKeys(solver.prefix),
  ];
  const key = candidates[0];
  if (!key) return null;
  return { kind: 'key', key, title: TOGGLE_BY_KEY.get(key)?.label ?? AI_GLOSS_BY_KEY.get(key) ?? key };
};
