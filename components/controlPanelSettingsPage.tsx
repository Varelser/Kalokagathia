/**
 * UI shell stage 5 (prototype): the settings page — an index
 * surface (索引面), not a second home for settings.
 *
 * SETTINGS-PAGE-TRACK: at ≥641px the page is a surface inside the
 * root layout's right-edge settings track (AppRootLayout owns the
 * open state and the track; the canvas stays visible beside it).
 * The full-screen overlay form remains only at ≤640px. Placement
 * lives in styles.css (.mg-settings-page); the contents below are
 * unchanged from stage 5.
 *
 * What lives here (PLAN_UI_SHELL stage 5 + branch3-sorting §8):
 *  - 環境 tab: S1 (work environment / UI defaults, incl. font,
 *    monochrome, language preference, visual-density default and
 *    the D-06 workspace save/apply controls), S2 (export defaults),
 *    S3 (determinism / measurement fixed settings), B4 (render
 *    quality profile detail), B5 (MIDI / OSC setting values —
 *    summary + panel entries; connection state stays panel-side),
 *    B6 (user parameter declarations, the existing section embedded;
 *    the Global-tab entrance also remains).
 *  - 共通 tab: B1 solver entries (summary + reveal into the panel;
 *    enable toggles and major amounts stay panel-canonical, deep
 *    rows are reached by search).
 *  - レイヤー / 音 tabs: the tab's primary rows (BASIC_PRIMARY_KEYS)
 *    as editable rows (B2/B3 decided form); the rest is search.
 *
 * Search is mandatory and reaches EVERYTHING: page rows jump inside
 * the page; panel-side items close the page and go through the same
 * reveal path CommandPalette uses (single index — lib/settingsIndex
 * extends the one catalog, no private second index). All config
 * writes go through the existing updateConfig + normalization only;
 * no panel section is removed by this page.
 *
 * No long scroll: groups are folded with summary headings, tabs
 * split the catalog, and search jumps directly to a row.
 */

import React from 'react';
import { X } from 'lucide-react';
import type { ParticleConfig } from '../types';
import type { UpdateConfig } from './controlPanelTabsShared';
import type { ControlPanelTab } from './controlPanelParts';
import type { ShellEdgeState } from './AppRootLayout';
import { Slider, Toggle } from './controlPanelPartsInputs';
import { UserParametersSection } from './controlPanelUserParameters';
import { SettingsExtensionsSection } from './controlPanelSettingsExtensions';
import { useUserParameters } from '../lib/userParameters';
import { loadMidiAssignments } from '../lib/midiControl';
import { loadOscAssignments, DEFAULT_OSC_BRIDGE_URL } from '../lib/oscControl';
import {
  UI_FONT_OPTIONS,
  type UiFontId,
  type UiLanguage,
  type UiMonochrome,
  type UiVisualDensity,
} from '../lib/uiAppearance';
import type { ParameterCatalogEntry } from '../lib/parameterCatalog';
import {
  SETTINGS_PAGE_TABS,
  SOLVER_ENTRIES,
  pageRowsForTab,
  searchSettingsIndex,
  solverCatalogRows,
  solverDisplayName,
  type SettingsPageTab,
  type SettingsSearchResult,
} from '../lib/settingsIndex';
import { catalogDescription, catalogLabel, useT, useUiLanguage, type UiStringId } from '../lib/i18n';
import { publishHud } from '../lib/hudState';

const SETTINGS_TAB_STRING: Record<SettingsPageTab, UiStringId> = {
  env: 'settings.tabEnv',
  global: 'settings.tabGlobal',
  layer1: 'tab.layer1',
  layer2: 'tab.layer2',
  layer3: 'tab.layer3',
  audio: 'settings.tabAudio',
};

export interface SettingsPageAppearance {
  font: UiFontId | null;
  onFontChange: (font: UiFontId) => void;
  monochrome: UiMonochrome;
  onMonochromeChange: (mode: UiMonochrome) => void;
  language: UiLanguage;
  onLanguageChange: (language: UiLanguage) => void;
  visualDensity: UiVisualDensity;
  onVisualDensityChange: (density: UiVisualDensity) => void;
}

export interface ControlPanelSettingsPageProps {
  config: ParticleConfig;
  updateConfig: UpdateConfig;
  isPublicLibrary: boolean;
  /** The panel's own changed-vs-baseline keys (lifted to
   *  ControlPanel in stage 5): one source for both surfaces. */
  changedKeys: string[];
  deckMode: 'basic' | 'pro';
  onDeckModeChange: (mode: 'basic' | 'pro') => void;
  pinnedEdges: ShellEdgeState;
  onClearPins: () => void;
  onResetSheetHeight: () => void;
  appearance: SettingsPageAppearance;
  workspaceNames: string[];
  currentWorkspace: string | null;
  workspaceSavedAt: Record<string, string>;
  onSaveWorkspace: (name: string) => void;
  /** Returns config keys skipped during apply (unknown to this
   *  product version) so the page can show them — never silent. */
  onApplyWorkspace: (name: string) => string[];
  onDeleteWorkspace: (name: string) => void;
  applyPerformancePreset: (mode: 'editing' | 'balanced' | 'cinematic') => void;
  videoFps: number;
  onVideoFpsChange: (fps: number) => void;
  videoDurationSeconds: number;
  onVideoDurationSecondsChange: (seconds: number) => void;
  videoExportMode: 'current' | 'sequence';
  onVideoExportModeChange: (mode: 'current' | 'sequence') => void;
  onClose: () => void;
  onRevealCatalogEntry: (entry: ParameterCatalogEntry) => void;
  onRevealKey: (key: string, tab: ControlPanelTab, label: string) => void;
  onRevealSection: (tab: ControlPanelTab, label: string) => void;
}

/** Text-only selector (branch-4 decided form: no boxes, selection is
 *  weight + brightness + underline). */
const TextOptions = <T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) => (
  <div className="mb-4">
    <div className="mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{label}</div>
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={`py-0.5 text-xs transition-colors ${
            value === option.value
              ? 'font-semibold text-white underline decoration-white/70 underline-offset-4'
              : 'text-white/45 hover:text-white/85'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  </div>
);

const GroupSection: React.FC<{
  id: string;
  title: string;
  summary: string;
  open: boolean;
  onToggle: (id: string) => void;
  children: React.ReactNode;
}> = ({ id, title, summary, open, onToggle, children }) => (
  <section className="border-b border-white/10" data-settings-group={id}>
    <button
      type="button"
      onClick={() => onToggle(id)}
      aria-expanded={open}
      className="flex w-full items-baseline gap-3 px-1 py-3 text-left"
    >
      <span className={`text-[10px] text-white/40 transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
      <span className="shrink-0 text-xs font-semibold tracking-wider text-white/90">{title}</span>
      <span className="min-w-0 truncate text-[11px] text-white/45">{summary}</span>
    </button>
    {open && <div className="px-1 pb-4 pl-6">{children}</div>}
  </section>
);

const CatalogRow: React.FC<{
  entry: ParameterCatalogEntry;
  config: ParticleConfig;
  updateConfig: UpdateConfig;
  changed: boolean;
  locked: boolean;
}> = ({ entry, config, updateConfig, changed, locked }) => {
  const t = useT();
  const language = useUiLanguage();
  const description = catalogDescription(entry.key as string, language);
  return (
    <div data-settings-anchor={`row-${entry.key as string}`} className={locked ? 'pointer-events-none opacity-60' : ''}>
      <div className="relative">
        {changed && <span className="absolute -left-3 top-1 h-1.5 w-1.5 rounded-full bg-white" aria-label={t('settings.changedAria')} />}
        <Slider
          label={catalogLabel(entry.key as string, entry.label, language)}
          value={Number(config[entry.key] ?? 0)}
          min={entry.min}
          max={entry.max}
          step={entry.step}
          onChange={(value) => updateConfig(entry.key, value as ParticleConfig[typeof entry.key])}
        />
      </div>
      {description && <p className="-mt-3 mb-3 text-[10px] leading-relaxed text-white/40">{description}</p>}
    </div>
  );
};

export const ControlPanelSettingsPage: React.FC<ControlPanelSettingsPageProps> = (props) => {
  const {
    config,
    updateConfig,
    isPublicLibrary,
    changedKeys,
    appearance,
    onClose,
  } = props;
  const t = useT();
  const language = useUiLanguage();
  const [activeTab, setActiveTab] = React.useState<SettingsPageTab>('env');
  const [query, setQuery] = React.useState('');
  const [changedOnly, setChangedOnly] = React.useState(false);
  const [openGroups, setOpenGroups] = React.useState<Record<string, boolean>>({ s1: true });
  const [workspaceNameInput, setWorkspaceNameInput] = React.useState('');
  const [applyNote, setApplyNote] = React.useState<string | null>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const timer = window.setTimeout(() => searchRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        /* D-06 (6): an Escape that starts inside the slider's
         * direct-input field belongs to that field (it cancels the
         * edit, handled by the field's own capture listener); the
         * page must not close. Return without stopPropagation so
         * the field's listener still receives the event. */
        const target = event.target as HTMLElement | null;
        if (target?.closest?.('[data-testid="slider-direct-input"]')) return;
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const changedSet = React.useMemo(() => new Set(changedKeys), [changedKeys]);
  const declarations = useUserParameters();

  const midiOscSummary = React.useMemo(() => {
    try {
      const storage = typeof window !== 'undefined' ? window.localStorage : undefined;
      return {
        midiCount: loadMidiAssignments(storage).length,
        oscCount: loadOscAssignments(storage).length,
      };
    } catch {
      return { midiCount: 0, oscCount: 0 };
    }
  }, []);

  const toggleGroup = React.useCallback((id: string) => {
    setOpenGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  /** Jump to a row/entry inside the page: switch tab, open its
   *  group if any, scroll and flash. */
  const jumpInsidePage = React.useCallback((pageTab: SettingsPageTab, anchor: string) => {
    setActiveTab(pageTab);
    setQuery('');
    if (pageTab === 'env') {
      const group = anchor.startsWith('env-gpgpuExtensions') ? 'b7' : anchor.startsWith('env-export') ? 's2' : anchor.startsWith('env-gpgpuDeterministic') || anchor.startsWith('env-deterministic') ? 's3' : anchor.startsWith('env-renderQuality') ? 'b4' : 's1';
      setOpenGroups((prev) => ({ ...prev, [group]: true }));
    }
    const tryFind = () => {
      const root = rootRef.current;
      if (!root) return;
      const el = root.querySelector(`[data-settings-anchor="${anchor}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('mg-flash');
      window.setTimeout(() => el.classList.remove('mg-flash'), 1900);
    };
    [60, 240, 600].forEach((ms) => window.setTimeout(tryFind, ms));
  }, []);

  const runSearchResult = React.useCallback((result: SettingsSearchResult) => {
    if (result.kind === 'page-row') {
      jumpInsidePage(result.pageTab, result.anchor);
    } else if (result.kind === 'reveal-catalog') {
      props.onRevealCatalogEntry(result.entry);
    } else if (result.kind === 'reveal-key') {
      props.onRevealKey(result.key, result.tab, result.title);
    } else {
      props.onRevealSection(result.tab, result.label);
    }
  }, [jumpInsidePage, props]);

  const searchResults = React.useMemo(
    () => (query.trim() ? searchSettingsIndex(query, 40, changedOnly ? changedSet : null) : []),
    [query, changedOnly, changedSet],
  );

  const pinnedList = [
    props.pinnedEdges.header && t('settings.edgeTop'),
    props.pinnedEdges.rail && t('settings.edgeLeft'),
    props.pinnedEdges.shelf && t('settings.edgeRight'),
  ].filter(Boolean).join('・');

  const fontLabel = appearance.font
    ? UI_FONT_OPTIONS.find((option) => option.id === appearance.font)?.label ?? appearance.font
    : t('settings.fontDefault');
  const monoLabel = appearance.monochrome === 'off' ? t('common.off') : appearance.monochrome === 'grayscale' ? t('settings.monoShortGrayscale') : t('settings.monoShortBinary');
  const densityLabel = appearance.visualDensity === 'compact' ? t('settings.densityCompact') : t('settings.densityComfortable');

  const renderCatalogTab = (tab: Exclude<SettingsPageTab, 'env' | 'global'>) => {
    const rows = pageRowsForTab(tab).filter((entry) => !changedOnly || changedSet.has(entry.key as string));
    return (
      <div>
        <p className="px-1 py-3 text-[11px] leading-relaxed text-white/45">
          {t('settings.primaryRowsNote')}
        </p>
        {rows.map((entry) => (
          <CatalogRow
            key={entry.key as string}
            entry={entry}
            config={config}
            updateConfig={updateConfig}
            changed={changedSet.has(entry.key as string)}
            locked={isPublicLibrary}
          />
        ))}
        {rows.length === 0 && <p className="px-1 py-2 text-[11px] text-white/40">{t('settings.noRows')}</p>}
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      data-testid="settings-page"
      className="mg-settings-page pointer-events-auto flex flex-col bg-[#0a0a0a]/97 text-white backdrop-blur-xl"
      role="dialog"
      aria-label={t('settings.titleAria')}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/10 px-4 py-3 sm:px-6">
        <h2 className="text-sm font-semibold tracking-widest">{t('settings.title')}</h2>
        <div className="relative min-w-0 flex-1 sm:max-w-md">
          <input
            ref={searchRef}
            data-testid="settings-search"
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('settings.searchPlaceholder')}
            className="w-full rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm outline-none placeholder:text-white/30 focus:border-white/35"
          />
        </div>
        <button
          type="button"
          data-testid="settings-changed-only"
          onClick={() => setChangedOnly((prev) => !prev)}
          aria-pressed={changedOnly}
          className={`text-xs transition-colors ${
            changedOnly ? 'font-semibold text-white underline decoration-white/70 underline-offset-4' : 'text-white/50 hover:text-white/85'
          }`}
        >
          {t('settings.changedOnly')}{changedKeys.length > 0 ? ` (${changedKeys.length})` : ''}
        </button>
        <button
          type="button"
          data-testid="settings-close"
          onClick={onClose}
          aria-label={t('settings.closeAria')}
          className="rounded-full p-1.5 text-white/60 transition-colors hover:bg-white/10 hover:text-white"
        >
          <X size={18} />
        </button>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-1 border-b border-white/10 px-4 sm:px-6" role="tablist" aria-label={t('settings.tabsAria')}>
        {SETTINGS_PAGE_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            data-testid={`settings-tab-${tab.id}`}
            onClick={() => { setActiveTab(tab.id); setQuery(''); }}
            className={`px-2.5 py-2.5 text-xs tracking-wider transition-colors ${
              activeTab === tab.id
                ? 'font-semibold text-white underline decoration-white/70 underline-offset-4'
                : 'text-white/45 hover:text-white/85'
            }`}
          >
            {t(SETTINGS_TAB_STRING[tab.id])}
          </button>
        ))}
      </div>

      <div className="mg-settings-scroll min-h-0 flex-1 overflow-y-auto px-4 sm:px-6" data-testid="settings-scroll">
        <div className="mx-auto max-w-3xl pb-10">
          {query.trim() ? (
            <div className="py-3">
              {searchResults.length === 0 && (
                <p className="px-1 py-3 text-xs text-white/40">{t('settings.noMatches')}</p>
              )}
              {searchResults.map((result) => (
                <button
                  key={result.id}
                  type="button"
                  onClick={() => runSearchResult(result)}
                  className="flex w-full items-baseline justify-between gap-3 border-b border-white/5 px-1 py-2.5 text-left hover:bg-white/5"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium text-white/90">{result.title}</span>
                    <span className="block truncate text-[10px] text-white/35">{result.hint}</span>
                  </span>
                  <span className="shrink-0 text-[10px] text-white/40">{result.kind === 'page-row' ? t('settings.resultOnPage') : t('settings.resultToPanel')}</span>
                </button>
              ))}
            </div>
          ) : activeTab === 'env' ? (
            <>
              <GroupSection
                id="s1"
                title={t('settings.s1Title')}
                summary={t('settings.s1Summary', {
                  mode: props.deckMode === 'pro' ? 'Pro' : 'Basic',
                  font: fontLabel,
                  mono: monoLabel,
                  density: densityLabel,
                  workspacePart: props.currentWorkspace ? t('settings.s1SummaryWorkspace', { name: props.currentWorkspace }) : '',
                })}
                open={!!openGroups.s1}
                onToggle={toggleGroup}
              >
                <TextOptions
                  label={t('settings.deckModeLabel')}
                  value={props.deckMode}
                  options={[
                    { value: 'basic', label: 'Basic' },
                    { value: 'pro', label: 'Pro' },
                  ]}
                  onChange={props.onDeckModeChange}
                />
                <div className="mb-4">
                  <div className="mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('settings.edgePinsHeading')}</div>
                  <p className="mb-1.5 text-[11px] text-white/50">
                    {t('settings.edgePinsCurrent', { list: pinnedList || t('settings.none') })}
                  </p>
                  <button
                    type="button"
                    disabled={!pinnedList}
                    onClick={props.onClearPins}
                    className="text-xs text-white/60 underline-offset-4 hover:text-white disabled:opacity-30"
                  >
                    {t('settings.unpinAll')}
                  </button>
                </div>
                <div className="mb-4">
                  <div className="mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('settings.sheetHeightHeading')}</div>
                  <button
                    type="button"
                    onClick={props.onResetSheetHeight}
                    className="text-xs text-white/60 underline-offset-4 hover:text-white"
                  >
                    {t('settings.resetDefault')}
                  </button>
                </div>
                <TextOptions
                  label={t('settings.fontLabel')}
                  value={appearance.font ?? 'noto-sans-jp'}
                  options={UI_FONT_OPTIONS.map((option) => ({ value: option.id, label: option.label }))}
                  onChange={appearance.onFontChange}
                />
                <TextOptions
                  label={t('settings.monoLabel')}
                  value={appearance.monochrome}
                  options={[
                    { value: 'off' as UiMonochrome, label: t('settings.monoOff') },
                    { value: 'grayscale' as UiMonochrome, label: t('settings.monoGrayscale') },
                    { value: 'binary' as UiMonochrome, label: t('settings.monoBinary') },
                  ]}
                  onChange={appearance.onMonochromeChange}
                />
                <p className="-mt-2 mb-4 text-[10px] leading-relaxed text-white/40">
                  {t('settings.monoNote')}
                </p>
                <TextOptions
                  label={t('settings.languageLabel')}
                  value={appearance.language}
                  options={[
                    { value: 'ja' as UiLanguage, label: '日本語' },
                    { value: 'en' as UiLanguage, label: 'English' },
                  ]}
                  onChange={appearance.onLanguageChange}
                />
                <p className="-mt-2 mb-4 text-[10px] leading-relaxed text-white/40">
                  {t('settings.languageNote')}
                </p>
                <TextOptions
                  label={t('settings.densityLabel')}
                  value={appearance.visualDensity}
                  options={[
                    { value: 'comfortable' as UiVisualDensity, label: t('settings.densityComfortable') },
                    { value: 'compact' as UiVisualDensity, label: t('settings.densityCompact') },
                  ]}
                  onChange={appearance.onVisualDensityChange}
                />
                <p className="-mt-2 mb-4 text-[10px] leading-relaxed text-white/40">
                  {t('settings.densityNote')}
                </p>
                <div className="mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('settings.workspacesHeading')}</div>
                <p className="mb-2 text-[11px] leading-relaxed text-white/50">
                  {t('settings.workspacesNote')}
                </p>
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={workspaceNameInput}
                    onChange={(event) => setWorkspaceNameInput(event.target.value)}
                    placeholder={t('settings.workspaceNamePlaceholder')}
                    data-testid="workspace-name-input"
                    className="min-w-0 flex-1 rounded-md border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs outline-none placeholder:text-white/30 focus:border-white/35"
                  />
                  <button
                    type="button"
                    data-testid="workspace-save"
                    disabled={!workspaceNameInput.trim() || isPublicLibrary}
                    onClick={() => {
                      const name = workspaceNameInput.trim();
                      if (!name) return;
                      props.onSaveWorkspace(name);
                      setWorkspaceNameInput('');
                      setApplyNote(t('settings.workspaceSaved', { name }));
                      publishHud({ kind: 'value', label: t('settings.workspaceHudLabel'), value: name });
                    }}
                    className="rounded-md bg-[#f5f5f5] px-3 py-1.5 text-xs font-bold text-black disabled:opacity-30"
                  >
                    {t('settings.workspaceSaveCurrent')}
                  </button>
                </div>
                {props.workspaceNames.length === 0 && (
                  <p className="text-[11px] text-white/40">{t('settings.workspacesEmpty')}</p>
                )}
                {props.workspaceNames.map((name) => (
                  <div key={name} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/5 py-2">
                    <span className={`text-xs ${props.currentWorkspace === name ? 'font-semibold text-white' : 'text-white/75'}`}>
                      {name}
                      {props.currentWorkspace === name && <span className="ml-2 text-[10px] text-white/45">{t('settings.workspaceCurrent')}</span>}
                    </span>
                    <span className="text-[10px] text-white/35">{props.workspaceSavedAt[name] ?? ''}</span>
                    <span className="ml-auto flex gap-3">
                      <button
                        type="button"
                        disabled={isPublicLibrary}
                        onClick={() => {
                          const skipped = props.onApplyWorkspace(name);
                          setApplyNote(
                            skipped.length > 0
                              ? t('settings.workspaceAppliedSkipped', { name, skipped: skipped.join(', ') })
                              : t('settings.workspaceApplied', { name }),
                          );
                          publishHud({ kind: 'value', label: t('settings.workspaceHudLabel'), value: name });
                        }}
                        className="text-xs text-white/70 underline-offset-4 hover:text-white disabled:opacity-30"
                      >
                        {t('settings.apply')}
                      </button>
                      <button
                        type="button"
                        onClick={() => props.onDeleteWorkspace(name)}
                        className="text-xs text-white/40 underline-offset-4 hover:text-white"
                      >
                        {t('settings.delete')}
                      </button>
                    </span>
                  </div>
                ))}
                {applyNote && <p className="mt-2 text-[11px] text-white/60">{applyNote}</p>}
              </GroupSection>

              <GroupSection
                id="s2"
                title={t('settings.s2Title')}
                summary={t('settings.s2Summary', {
                  scale: config.exportScale,
                  transparent: config.exportTransparent ? t('common.on') : t('common.off'),
                  fps: props.videoFps,
                  seconds: props.videoDurationSeconds,
                })}
                open={!!openGroups.s2}
                onToggle={toggleGroup}
              >
                <div data-settings-anchor="env-exportScale">
                  <TextOptions
                    label={t('settings.exportScaleLabel')}
                    value={String(config.exportScale)}
                    options={[
                      { value: '1', label: '1x' },
                      { value: '2', label: '2x' },
                      { value: '4', label: '4x' },
                      { value: '8', label: '8x' },
                    ]}
                    onChange={(value) => updateConfig('exportScale', Number(value))}
                  />
                </div>
                <div data-settings-anchor="env-exportTransparent" className={isPublicLibrary ? 'pointer-events-none opacity-60' : ''}>
                  <Toggle
                    label={t('settings.exportTransparentLabel')}
                    value={config.exportTransparent}
                    options={[
                      { label: t('common.off'), val: false },
                      { label: t('common.on'), val: true },
                    ]}
                    onChange={(value) => updateConfig('exportTransparent', value)}
                  />
                </div>
                <div className={isPublicLibrary ? 'pointer-events-none opacity-60' : ''}>
                  <Slider
                    label={t('settings.videoFpsLabel')}
                    value={props.videoFps}
                    min={12}
                    max={60}
                    step={1}
                    onChange={props.onVideoFpsChange}
                  />
                  <Slider
                    label={t('settings.videoDurationLabel')}
                    value={props.videoDurationSeconds}
                    min={1}
                    max={300}
                    step={1}
                    onChange={props.onVideoDurationSecondsChange}
                  />
                  <Toggle
                    label={t('settings.videoTargetLabel')}
                    value={props.videoExportMode}
                    options={[
                      { label: t('settings.videoTargetCurrent'), val: 'current' as const },
                      { label: t('settings.videoTargetSequence'), val: 'sequence' as const },
                    ]}
                    onChange={props.onVideoExportModeChange}
                  />
                </div>
                <p className="text-[10px] leading-relaxed text-white/40">{t('settings.s2Note')}</p>
              </GroupSection>

              <GroupSection
                id="s3"
                title={t('settings.s3Title')}
                summary={t('settings.s3Summary', {
                  mode: config.gpgpuDeterministicMode ? t('common.on') : t('common.off'),
                  fps: config.gpgpuDeterministicFps,
                  bg: config.deterministicBackgroundMode,
                })}
                open={!!openGroups.s3}
                onToggle={toggleGroup}
              >
                <div data-settings-anchor="env-gpgpuDeterministicMode" className={isPublicLibrary ? 'pointer-events-none opacity-60' : ''}>
                  <Toggle
                    label={t('settings.detModeLabel')}
                    value={config.gpgpuDeterministicMode}
                    options={[
                      { label: t('common.off'), val: false },
                      { label: t('common.on'), val: true },
                    ]}
                    onChange={(value) => updateConfig('gpgpuDeterministicMode', value)}
                  />
                </div>
                <div data-settings-anchor="env-gpgpuDeterministicFps" className={isPublicLibrary ? 'pointer-events-none opacity-60' : ''}>
                  <Slider
                    label={t('settings.detFpsLabel')}
                    value={config.gpgpuDeterministicFps}
                    min={1}
                    max={240}
                    step={1}
                    onChange={(value) => updateConfig('gpgpuDeterministicFps', value)}
                  />
                </div>
                <div data-settings-anchor="env-deterministicBackgroundMode">
                  <TextOptions
                    label={t('settings.detBgLabel')}
                    value={config.deterministicBackgroundMode}
                    options={[
                      { value: 'opaque', label: t('common.opaque') },
                      { value: 'transparent', label: t('common.transparent') },
                      { value: 'unmult', label: 'UnMult' },
                    ]}
                    onChange={(value) => updateConfig('deterministicBackgroundMode', value)}
                  />
                </div>
              </GroupSection>

              <GroupSection
                id="b4"
                title={t('settings.b4Title')}
                summary={t('settings.b4Summary', { quality: config.renderQuality })}
                open={!!openGroups.b4}
                onToggle={toggleGroup}
              >
                <div data-settings-anchor="env-renderQuality">
                  <TextOptions
                    label={t('settings.renderQualityLabel')}
                    value={config.renderQuality}
                    options={[
                      { value: 'draft', label: t('settings.qualityDraft') },
                      { value: 'balanced', label: t('settings.qualityBalanced') },
                      { value: 'cinematic', label: t('settings.qualityCinematic') },
                    ]}
                    onChange={(value) => updateConfig('renderQuality', value)}
                  />
                </div>
                <div className="mb-2 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('settings.perfPresetsHeading')}</div>
                <div className={`flex flex-wrap gap-3 ${isPublicLibrary ? 'pointer-events-none opacity-60' : ''}`}>
                  {([
                    { mode: 'editing' as const, label: 'Optimize Edit' },
                    { mode: 'balanced' as const, label: 'Balanced' },
                    { mode: 'cinematic' as const, label: 'Cinematic' },
                  ]).map((preset) => (
                    <button
                      key={preset.mode}
                      type="button"
                      onClick={() => props.applyPerformancePreset(preset.mode)}
                      className="text-xs text-white/60 underline-offset-4 hover:text-white"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-[10px] leading-relaxed text-white/40">
                  {t('settings.b4Note')}
                </p>
              </GroupSection>

              <GroupSection
                id="b5"
                title={t('settings.b5Title')}
                summary={t('settings.b5Summary', { midi: midiOscSummary.midiCount, osc: midiOscSummary.oscCount })}
                open={!!openGroups.b5}
                onToggle={toggleGroup}
              >
                <p className="mb-3 text-[11px] leading-relaxed text-white/50">
                  {t('settings.b5Body')}
                </p>
                <div className="flex flex-wrap gap-4">
                  <button
                    type="button"
                    onClick={() => props.onRevealSection('play', 'MIDI Control')}
                    className="text-xs text-white/70 underline-offset-4 hover:text-white"
                  >
                    {t('settings.openMidiSection')}
                  </button>
                  <button
                    type="button"
                    onClick={() => props.onRevealSection('play', 'OSC Control')}
                    className="text-xs text-white/70 underline-offset-4 hover:text-white"
                  >
                    {t('settings.openOscSection')}
                  </button>
                </div>
                <p className="mt-3 text-[10px] text-white/35">{t('settings.oscBridgeUrl', { url: DEFAULT_OSC_BRIDGE_URL })}</p>
              </GroupSection>

              <GroupSection
                id="b6"
                title={t('settings.b6Title')}
                summary={t('settings.b6Summary', { count: declarations.length })}
                open={!!openGroups.b6}
                onToggle={toggleGroup}
              >
                <p className="mb-2 text-[11px] leading-relaxed text-white/50">
                  {t('settings.b6Body')}
                </p>
                <UserParametersSection config={config} isPublicLibrary={isPublicLibrary} updateConfig={updateConfig} />
              </GroupSection>

              <GroupSection
                id="b7"
                title={t('settings.extTitle')}
                summary={t('settings.extSummary')}
                open={!!openGroups.b7}
                onToggle={toggleGroup}
              >
                <SettingsExtensionsSection config={config} updateConfig={updateConfig} />
              </GroupSection>
            </>
          ) : activeTab === 'global' ? (
            <div>
              <p className="px-1 py-3 text-[11px] leading-relaxed text-white/45">
                {t('settings.solversIntro')}
              </p>
              {SOLVER_ENTRIES.map((solver) => {
                const rows = solverCatalogRows(solver.prefix);
                const enabled = solver.enableKey ? Boolean(config[solver.enableKey]) : null;
                return (
                  <div
                    key={solver.prefix}
                    data-settings-anchor={`solver-${solver.prefix}`}
                    className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-white/5 px-1 py-3"
                  >
                    <span className="text-xs font-medium text-white/90">{solverDisplayName(solver, language)}</span>
                    <span className="text-[11px] text-white/45">
                      {enabled == null ? t('settings.solverEnabledPanel') : enabled ? t('settings.solverEnabled') : t('settings.solverDisabled')}
                      {t('settings.solverDeepRows', { count: rows.length })}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const first = rows[0];
                        if (first) props.onRevealCatalogEntry(first);
                        else props.onRevealSection('global', solver.name.split(' ').pop() ?? solver.name);
                      }}
                      className="ml-auto text-xs text-white/70 underline-offset-4 hover:text-white"
                    >
                      {t('common.openInPanel')}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            renderCatalogTab(activeTab)
          )}
        </div>
      </div>
    </div>
  );
};
