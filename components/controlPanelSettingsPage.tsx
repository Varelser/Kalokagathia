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
 *    the Global-tab entrance also remains), B8 (GPU diagnostics —
 *    UI-RELOC-1, 2026-12-20: the Play tab's GPU Diagnostics section
 *    itself moved here under the approved Home→Settings relocation),
 *    B9 (keyboard shortcuts — UI-RELOC-2, 2026-12-20: the Play tab's
 *    Keyboard Shortcuts reference section moved here the same way.
 *    The Play tab's Parameter Search section was removed in the same
 *    unit: this page's single-index search already covers every
 *    catalog entry that section reached, so nothing was taken over),
 *    B10 (designer — UI-RELOC-3, 2026-12-20: the Play tab's Designer
 *    section (read-only block composition diagram + named save / load /
 *    delete of compositions into their own storage key) moved here the
 *    same way; the section file is unchanged and its isPublicLibrary
 *    disabling is passed through as before),
 *    B11 (event rules — UI-RELOC-4, 2026-12-20: the Play tab's Event
 *    Rules section (condition -> action rule editor; rules persist to
 *    localStorage under their own storage key, read by the drawing-side
 *    evaluators) moved here the same way; the section file is unchanged
 *    and its isPublicLibrary prop is passed through as before),
 *    B12 (data source — UI-RELOC-5, 2026-12-20: the Play tab's Data
 *    Source section (CSV / JSON and attribute point cloud intake;
 *    registrations land in the in-memory dataSource / dataTable /
 *    attrPointCloud / splat-columns stores and config writes go
 *    through updateConfig) moved here the same way; the section was
 *    extracted into its own file and its config / updateConfig /
 *    isPublicLibrary props are passed through as before),
 *    B13 (texture pack — UI-RELOC-6, 2026-12-21: the Play tab's
 *    Texture Pack section (monochrome texture tiles generated
 *    from lib/texturePack; the cloud-noise tile follows the
 *    textureNoise* config parameters; applying a tile writes the
 *    layer 2 / 3 luma map through getDataSourceUpdates and config
 *    writes go through updateConfig) moved here the same way; the
 *    section was extracted into its own file and its config /
 *    updateConfig / isPublicLibrary props are passed through as
 *    before),
 *    B14 (point cache — UI-RELOC-7, 2026-12-21: the Play tab's
 *    Point Cache section (a numbered binary-PLY sequence plus a
 *    v2 manifest, imported as an animated attribute point cloud;
 *    playback follows the shared sequence clock through the
 *    lib/pointCache store, and the Retimer block validates its
 *    configured range against the current source) moved here the
 *    same way; the section was extracted into its own file and
 *    its config / updateConfig / isPublicLibrary props are passed
 *    through as before. The State Cache section stays on the
 *    Play tab and keeps loading back onto the same point-cache
 *    playback path),
 *    B15 (live bridge setting values — UI-RELOC-8, 2026-12-21:
 *    the Play tab's Live Bridge section is split — the bridge
 *    address and the channel assignment editor (its setting
 *    values) moved here, while the connection state, per-channel
 *    status, bridge events and mesh sending stay on the Play tab
 *    as the operation surface, the B5 doctrine applied to this
 *    section. Both surfaces share the single stores in
 *    lib/ki11Bridge: the session-scoped address store and the
 *    localStorage-backed assignment table),
 *    B16 (state cache export defaults — UI-RELOC-9, 2026-12-21:
 *    the Play tab's State Cache section is split the same way —
 *    only the export-default parameter editors (the
 *    stateCacheSkinning* / stateCacheTrail* config keys) moved
 *    here, while capture / save / load, the initial-state and
 *    checkpoint blocks, the dedicated playback and every export
 *    action stay on the Play tab as the operation surface. The
 *    config keys themselves are the single store: the Play-side
 *    export handlers resolve the parameters from the same
 *    config at export time),
 *    B17 (modulation — UI-RELOC-10, 2026-12-22: the Play tab's
 *    Modulation section (modulation sources — LFO / audio / noise
 *    / value noise / envelope / expression / data / user
 *    parameters — routed onto parameters, with the CHOP chain
 *    editor) moved here the same way; the section was extracted
 *    into its own file and its config / updateConfig /
 *    isPublicLibrary props are passed through as before. The
 *    config keys stay the single store: every edit writes the
 *    modulationSetup key, the carry row moves setups into the
 *    modulationGraph key, and the runtime resolves both from the
 *    same config),
 *    B18 (app updates — #493, 2026-12-23: the 「アップデートと機能」
 *    pane; entries are data in lib/appUpdateNotes — one entry per
 *    shipped version, newest first — and the pane only reads them.
 *    The feature list (#494) joins this pane later).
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
 * no panel section is removed by this page — with the approved
 * UI-RELOC-1 / UI-RELOC-2 / UI-RELOC-3 / UI-RELOC-4 / UI-RELOC-5 /
 * UI-RELOC-6 exceptions above (GPU Diagnostics, Keyboard
 * Shortcuts, Designer, Event Rules, Data Source and Texture Pack,
 * 2026-12-20) and the UI-RELOC-10 exception above (Modulation,
 * 2026-12-22), approved changes to this stage-5 design.
 *
 * No long scroll: groups are folded with summary headings, tabs
 * split the catalog, and search jumps directly to a row.
 *
 * UI prototype stage 2 / E (2026-12-14): the page becomes the
 * settings CORNER. It no longer covers the screen (absolute inset-0
 * z-[90]); at ≥641px it is a grid child in the root's `settings`
 * column, so the scene cell shrinks beside it like any open edge.
 * Layout: search on top, category nav on the left (the six stage-5
 * categories; 環境's former fold groups are its sub-entries, one pane
 * each), content pane on the right. Search still calls the single
 * index (searchSettingsIndex) with the same arguments. Items, keys,
 * and every write path are unchanged — only the arrangement moved.
 * I: the pane switches to two columns when it is ≥600px wide
 * (container query, styles.css).
 */

import React from 'react';
import { Search, X } from 'lucide-react';
import type { ParticleConfig } from '../types';
import type { UpdateConfig } from './controlPanelTabsShared';
import type { ControlPanelTab } from './controlPanelParts';
import type { ShellEdgeState } from './AppRootLayout';
import { Slider, Toggle } from './controlPanelPartsInputs';
import { UserParametersSection } from './controlPanelUserParameters';
import { SettingsExtensionsSection } from './controlPanelSettingsExtensions';
import { DesignerSection } from './controlPanelDesignerSection';
import { EventRulesSection } from './controlPanelEventRules';
import { DataSourceSection } from './controlPanelDataSourceSection';
import { TexturePackSection } from './controlPanelTexturePackSection';
import { PointCacheSection } from './controlPanelPointCacheSection';
import { LiveBridgeSettingsSection } from './controlPanelSettingsLiveBridge';
import { StateCacheExportSettingsSection } from './controlPanelSettingsStateCacheExport';
import { ModulationSettingsSection } from './controlPanelSettingsModulation';
import { GpuDiagnosticsSection } from './controlPanelSettingsGpuDiagnostics';
import { KeyboardShortcutsSection } from './controlPanelSettingsKeyboardShortcuts';
import { AppUpdatesSection } from './controlPanelSettingsAppUpdates';
import { AppFeatureListSection } from './controlPanelSettingsFeatureList';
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
  searchSettingsIndexDetailed,
  solverDeepCount,
  solverDisplayName,
  solverRevealTarget,
  type SettingsPageTab,
  type SettingsSearchResult,
} from '../lib/settingsIndex';
import { ENV_ROW_BY_ANCHOR, type EnvGroupId as DeclaredEnvGroupId } from '../lib/settingsDeclarations';
import { saveHomeFieldEnabled, useHomeFieldEnabled } from '../lib/homeFieldStore';
import { catalogDescription, catalogLabel, useT, useUiLanguage, type UiStringId } from '../lib/i18n';
import { publishHud } from '../lib/hudState';
import { TransportStreamCaptureSettings, useTransportStreamState } from './transportStream';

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
  /** U2: a request to open the page at a 環境 row (e.g. the band's
   *  stream-settings link → `env-stream`). `nonce` changes per
   *  request so a repeated request on an open page jumps again. */
  jumpRequest?: { anchor: string; nonce: number } | null;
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

/* UI prototype stage 2 / E: the settings corner's category model.
 * The six stage-5 page tabs stay the categories (lib/settingsIndex
 * SETTINGS_PAGE_TABS, unchanged); the 環境 category's former fold
 * groups (S1 / S2 / S3 / B4 / B5 / B6 / 拡張) become its sub-entries
 * in the nav, each shown as its own pane (System-Settings form)
 * instead of an accordion. Group ids are the stage-5 ids. */
type EnvGroupId = DeclaredEnvGroupId;
const ENV_GROUP_IDS: EnvGroupId[] = ['s1', 's2', 's3', 'b4', 'b8', 'b9', 'b10', 'b11', 'b12', 'b13', 'b14', 'b15', 'b16', 'b17', 'b5', 'b6', 'b7', 'b18'];
const ENV_GROUP_TITLE: Record<EnvGroupId, UiStringId> = {
  s1: 'settings.s1Title',
  s2: 'settings.s2Title',
  s3: 'settings.s3Title',
  b4: 'settings.b4Title',
  b8: 'settings.b8Title',
  b9: 'settings.b9Title',
  b10: 'settings.b10Title',
  b11: 'settings.b11Title',
  b12: 'settings.b12Title',
  b13: 'settings.b13Title',
  b14: 'settings.b14Title',
  b15: 'settings.b15Title',
  b16: 'settings.b16Title',
  b17: 'settings.b17Title',
  b18: 'settings.b18Title',
  b5: 'settings.b5Title',
  b6: 'settings.b6Title',
  b7: 'settings.extTitle',
};

/** Which 環境 group carries a page anchor (the stage-5 jump mapping,
 *  unchanged). */
const envGroupForAnchor = (anchor: string): EnvGroupId =>
  ENV_ROW_BY_ANCHOR.get(anchor)?.group ?? 's1';

const NavItem: React.FC<{
  active: boolean;
  indent?: boolean;
  testid: string;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ active, indent, testid, onClick, children }) => (
  <button
    type="button"
    data-testid={testid}
    aria-current={active ? 'page' : undefined}
    onClick={onClick}
    className={`max-w-full truncate rounded-md px-1.5 py-1 text-left text-xs tracking-wider transition-colors sm:block sm:w-full sm:whitespace-normal sm:px-2 sm:py-1.5 sm:leading-snug ${indent ? 'sm:pl-5' : ''} ${
      active
        ? 'font-semibold text-white underline decoration-white/70 underline-offset-4 sm:bg-white/[0.07] sm:no-underline'
        : 'text-white/50 hover:text-white/85'
    }`}
  >
    {children}
  </button>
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
  const [envGroup, setEnvGroup] = React.useState<EnvGroupId>('s1');
  const [query, setQuery] = React.useState('');
  const [changedOnly, setChangedOnly] = React.useState(false);
  const [workspaceNameInput, setWorkspaceNameInput] = React.useState('');
  // Unit #482 (H-1): the shelf Home field's visibility switch
  // (browser storage via lib/homeFieldStore, not a config key).
  const homeFieldEnabled = useHomeFieldEnabled();
  const [applyNote, setApplyNote] = React.useState<string | null>(null);
  const [jumpNote, setJumpNote] = React.useState<string | null>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const paneRef = React.useRef<HTMLDivElement>(null);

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

  /** Select a category / 環境 group from the nav: leaves search mode
   *  and starts the pane at the top. */
  const selectCategory = React.useCallback((tab: SettingsPageTab, group?: EnvGroupId) => {
    setActiveTab(tab);
    if (group) setEnvGroup(group);
    setJumpNote(null);
    setQuery('');
    paneRef.current?.scrollTo({ top: 0 });
  }, []);

  /** Jump to a row/entry inside the corner: select its category (and
   *  環境 group), scroll and flash. */
  const jumpTimersRef = React.useRef<number[]>([]);
  const clearJumpTimers = React.useCallback(() => {
    jumpTimersRef.current.forEach((id) => window.clearTimeout(id));
    jumpTimersRef.current = [];
  }, []);
  React.useEffect(() => clearJumpTimers, [clearJumpTimers]);

  const jumpInsidePage = React.useCallback((pageTab: SettingsPageTab, anchor: string) => {
    clearJumpTimers();
    setJumpNote(null);
    setActiveTab(pageTab);
    setQuery('');
    if (pageTab === 'env') setEnvGroup(envGroupForAnchor(anchor));
    // R2 3-1: three tries as before; when none finds the row the user is
    // told (the jump used to end silently). All timers are cleared on a
    // new jump and on unmount.
    const tryFind = (): boolean => {
      const root = rootRef.current;
      const el = root?.querySelector(`[data-settings-anchor="${anchor}"]`);
      if (!el) return false;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('mg-flash');
      jumpTimersRef.current.push(window.setTimeout(() => el.classList.remove('mg-flash'), 1900));
      return true;
    };
    let found = false;
    const delays = [60, 240, 600];
    delays.forEach((ms, index) => {
      jumpTimersRef.current.push(window.setTimeout(() => {
        if (found) return;
        found = tryFind();
        if (!found && index === delays.length - 1) setJumpNote(t('settings.jumpMissing'));
      }, ms));
    });
  }, [clearJumpTimers, t]);

  // U2: open-at-row requests from outside the page (the transport
  // band's stream-settings link) use the same in-page jump as search.
  const jumpRequestNonce = props.jumpRequest?.nonce;
  const jumpRequestAnchor = props.jumpRequest?.anchor;
  React.useEffect(() => {
    if (jumpRequestNonce === undefined || !jumpRequestAnchor) return;
    jumpInsidePage('env', jumpRequestAnchor);
  }, [jumpRequestNonce, jumpRequestAnchor, jumpInsidePage]);

  // U2: the stream recorder's state (owned by TransportStreamHost,
  // mounted by the layout root) — the capture settings row reads and
  // writes it through the same external store the band subscribes to.
  const streamState = useTransportStreamState();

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

  // The single index (lib/settingsIndex), called exactly as in stage 5:
  // same function, same limit, same changed-only filter. The corner
  // adds no private index.
  const searchOutcome = React.useMemo(
    () => (query.trim()
      ? searchSettingsIndexDetailed(query, 40, changedOnly ? changedSet : null)
      : { results: [] as SettingsSearchResult[], total: 0, hidden: 0 }),
    [query, changedOnly, changedSet],
  );
  const searchResults = searchOutcome.results;
  const searchOnPageCount = searchResults.filter((result) => result.kind === 'page-row').length;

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

  const envSummary = (id: EnvGroupId): string => {
    switch (id) {
      case 's1':
        return t('settings.s1Summary', {
          mode: props.deckMode === 'pro' ? 'Pro' : 'Basic',
          font: fontLabel,
          mono: monoLabel,
          density: densityLabel,
          workspacePart: props.currentWorkspace ? t('settings.s1SummaryWorkspace', { name: props.currentWorkspace }) : '',
        });
      case 's2':
        return t('settings.s2Summary', {
          scale: config.exportScale,
          transparent: config.exportTransparent ? t('common.on') : t('common.off'),
          fps: props.videoFps,
          seconds: props.videoDurationSeconds,
        });
      case 's3':
        return t('settings.s3Summary', {
          mode: config.gpgpuDeterministicMode ? t('common.on') : t('common.off'),
          fps: config.gpgpuDeterministicFps,
          bg: config.deterministicBackgroundMode,
        });
      case 'b4':
        return t('settings.b4Summary', { quality: config.renderQuality });
      case 'b8':
        return t('settings.b8Summary');
      case 'b9':
        return t('settings.b9Summary');
      case 'b10':
        return t('settings.b10Summary');
      case 'b11':
        return t('settings.b11Summary');
      case 'b12':
        return t('settings.b12Summary');
      case 'b13':
        return t('settings.b13Summary');
      case 'b14':
        return t('settings.b14Summary');
      case 'b15':
        return t('settings.b15Summary');
      case 'b16':
        return t('settings.b16Summary');
      case 'b17':
        return t('settings.b17Summary');
      case 'b18':
        return t('settings.b18Summary');
      case 'b5':
        return t('settings.b5Summary', { midi: midiOscSummary.midiCount, osc: midiOscSummary.oscCount });
      case 'b6':
        return t('settings.b6Summary', { count: declarations.length });
      default:
        return t('settings.extSummary');
    }
  };

  const lockedClass = isPublicLibrary ? 'pointer-events-none opacity-60' : '';

  const renderEnvGroup = (id: EnvGroupId): React.ReactNode => {
    switch (id) {
      case 's1':
        return (
          <>
            <div data-settings-anchor="env-deckMode">
              <TextOptions
                label={t('settings.deckModeLabel')}
                value={props.deckMode}
                options={[
                  { value: 'basic', label: 'Basic' },
                  { value: 'pro', label: 'Pro' },
                ]}
                onChange={props.onDeckModeChange}
              />
            </div>
            <div className="mb-4" data-settings-anchor="env-edgePins">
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
            <div className="mb-4" data-settings-anchor="env-sheetHeight">
              <div className="mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('settings.sheetHeightHeading')}</div>
              <button
                type="button"
                onClick={props.onResetSheetHeight}
                className="text-xs text-white/60 underline-offset-4 hover:text-white"
              >
                {t('settings.resetDefault')}
              </button>
            </div>
            <div data-settings-anchor="env-font">
              <TextOptions
                label={t('settings.fontLabel')}
                value={appearance.font ?? 'noto-sans-jp'}
                options={UI_FONT_OPTIONS.map((option) => ({ value: option.id, label: option.label }))}
                onChange={appearance.onFontChange}
              />
            </div>
            <div data-settings-anchor="env-monochrome">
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
            </div>
            <div data-settings-anchor="env-language">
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
            </div>
            <div data-settings-anchor="env-density">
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
            </div>
            <div data-settings-anchor="env-homeField">
              <TextOptions
                label={t('settings.homeFieldLabel')}
                value={homeFieldEnabled ? 'on' : 'off'}
                options={[
                  { value: 'off', label: t('common.off') },
                  { value: 'on', label: t('common.on') },
                ]}
                onChange={(value) => saveHomeFieldEnabled(value === 'on')}
              />
              <p className="-mt-2 mb-4 text-[10px] leading-relaxed text-white/40">
                {t('settings.homeFieldNote')}
              </p>
            </div>
            <div className="mg-settings-span" data-settings-anchor="env-workspaces">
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
                  // UI prototype stage 3 / G: no box — an underline-only
                  // field (the hairline is the "write here" cue; it
                  // brightens on focus, and the text caret shows).
                  className="mg-text-field min-w-0 flex-1 border-0 border-b border-white/30 bg-transparent px-0.5 py-1.5 text-xs outline-none placeholder:text-white/35 hover:border-white/55 focus:border-white"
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
            </div>
          </>
        );
      case 's2':
        return (
          <>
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
            <div data-settings-anchor="env-exportTransparent" className={lockedClass}>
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
            <div data-settings-anchor="env-videoFps" className={lockedClass}>
              <Slider
                label={t('settings.videoFpsLabel')}
                value={props.videoFps}
                min={12}
                max={60}
                step={1}
                onChange={props.onVideoFpsChange}
              />
            </div>
            <div data-settings-anchor="env-videoDuration" className={lockedClass}>
              <Slider
                label={t('settings.videoDurationLabel')}
                value={props.videoDurationSeconds}
                min={1}
                max={300}
                step={1}
                onChange={props.onVideoDurationSecondsChange}
              />
            </div>
            <div data-settings-anchor="env-videoTarget" className={lockedClass}>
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
            <p className="mg-settings-span text-[10px] leading-relaxed text-white/40">{t('settings.s2Note')}</p>
            <div data-settings-anchor="env-stream" className="mg-settings-span mt-2 border-t border-white/5 pt-3">
              <div className="mb-2 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('settings.streamTitle')}</div>
              <TransportStreamCaptureSettings stream={streamState} />
              <p className="text-[10px] leading-relaxed text-white/40">{t('settings.streamNote')}</p>
            </div>
          </>
        );
      case 's3':
        return (
          <>
            <div data-settings-anchor="env-gpgpuDeterministicMode" className={lockedClass}>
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
            <div data-settings-anchor="env-gpgpuDeterministicFps" className={lockedClass}>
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
          </>
        );
      case 'b4':
        return (
          <>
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
            <div data-settings-anchor="env-perfPresets">
              <div className="mb-2 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('settings.perfPresetsHeading')}</div>
              <div className={`flex flex-wrap gap-3 ${lockedClass}`}>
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
            </div>
            <p className="mg-settings-span mt-2 text-[10px] leading-relaxed text-white/40">
              {t('settings.b4Note')}
            </p>
          </>
        );
      case 'b8':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-gpuDiagnostics">
            <GpuDiagnosticsSection config={config} updateConfig={updateConfig} />
          </div>
        );
      case 'b9':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-keyboardShortcuts">
            <KeyboardShortcutsSection />
          </div>
        );
      case 'b10':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-designer">
            <DesignerSection config={config} updateConfig={updateConfig} isPublicLibrary={isPublicLibrary} />
          </div>
        );
      case 'b11':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-eventRules">
            <EventRulesSection isPublicLibrary={isPublicLibrary} />
          </div>
        );
      case 'b12':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-dataSource">
            <DataSourceSection config={config} updateConfig={updateConfig} isPublicLibrary={isPublicLibrary} />
          </div>
        );
      case 'b13':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-texturePack">
            <TexturePackSection config={config} updateConfig={updateConfig} isPublicLibrary={isPublicLibrary} />
          </div>
        );
      case 'b14':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-pointCache">
            <PointCacheSection config={config} updateConfig={updateConfig} isPublicLibrary={isPublicLibrary} />
          </div>
        );
      case 'b15':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-liveBridge">
            <LiveBridgeSettingsSection isPublicLibrary={isPublicLibrary} />
          </div>
        );
      case 'b16':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-stateCacheExport">
            <StateCacheExportSettingsSection config={config} updateConfig={updateConfig} />
          </div>
        );
      case 'b17':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-modulation">
            <ModulationSettingsSection config={config} updateConfig={updateConfig} isPublicLibrary={isPublicLibrary} />
          </div>
        );
      case 'b5':
        return (
          <div className="mg-settings-span">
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
          </div>
        );
      case 'b6':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-userParameters">
            <p className="mb-2 text-[11px] leading-relaxed text-white/50">
              {t('settings.b6Body')}
            </p>
            <UserParametersSection config={config} isPublicLibrary={isPublicLibrary} updateConfig={updateConfig} />
          </div>
        );
      case 'b18':
        return (
          <div className="mg-settings-span" data-settings-anchor="env-appUpdates">
            <AppUpdatesSection />
            <AppFeatureListSection isPublicLibrary={isPublicLibrary} />
          </div>
        );
      default:
        return (
          <div className="mg-settings-span">
            <SettingsExtensionsSection config={config} updateConfig={updateConfig} />
          </div>
        );
    }
  };

  const renderCatalogTab = (tab: Exclude<SettingsPageTab, 'env' | 'global'>) => {
    const rows = pageRowsForTab(tab).filter((entry) => !changedOnly || changedSet.has(entry.key as string));
    return (
      <div className="mg-settings-cols">
        <p className="mg-settings-span px-1 py-3 text-[11px] leading-relaxed text-white/45">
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
        {rows.length === 0 && <p className="mg-settings-span px-1 py-2 text-[11px] text-white/40">{t('settings.noRows')}</p>}
      </div>
    );
  };

  /** Category label for a search result landing inside the corner. */
  const pageResultPlace = (result: Extract<SettingsSearchResult, { kind: 'page-row' }>): string =>
    result.pageTab === 'env'
      ? `${t(SETTINGS_TAB_STRING.env)} › ${t(ENV_GROUP_TITLE[envGroupForAnchor(result.anchor)])}`
      : t(SETTINGS_TAB_STRING[result.pageTab]);

  const searching = query.trim().length > 0;

  return (
    <div
      ref={rootRef}
      data-testid="settings-page"
      className="mg-settings-page pointer-events-auto flex flex-col bg-[#0a0a0a]/97 text-white backdrop-blur-xl"
      role="dialog"
      aria-label={t('settings.titleAria')}
    >
      {/* Top: title + the search (reaches every item, page and panel) +
          changed-only + close. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/10 px-4 py-3">
        <h2 className="text-sm font-semibold tracking-widest">{t('settings.title')}</h2>
        <div className="relative min-w-0 flex-1">
          <input
            ref={searchRef}
            data-testid="settings-search"
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('settings.searchPlaceholder')}
            // UI prototype stage 3 / G: no box — a leading search glyph
            // plus an underline-only field (the glyph and the hairline
            // say "type here"; the line goes full white on focus).
            className="mg-text-field w-full border-0 border-b border-white/30 bg-transparent py-1.5 pl-6 pr-1 text-sm outline-none placeholder:text-white/35 hover:border-white/55 focus:border-white"
          />
          <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-0.5 top-1/2 -translate-y-1/2 text-white/45" />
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

      <div className="mg-settings-body">
        {/* Left: category nav (the six stage-5 categories; 環境 lists its
            groups as sub-entries). */}
        <nav className="mg-settings-nav" aria-label={t('settings.tabsAria')} data-testid="settings-nav">
          {SETTINGS_PAGE_TABS.map((tab) => (
            <div key={tab.id} className="mg-settings-nav-group">
              <NavItem
                testid={`settings-tab-${tab.id}`}
                active={!searching && activeTab === tab.id && tab.id !== 'env'}
                onClick={() => selectCategory(tab.id, tab.id === 'env' ? 's1' : undefined)}
              >
                <span className={tab.id === 'env' ? 'text-white/80' : ''}>{t(SETTINGS_TAB_STRING[tab.id])}</span>
              </NavItem>
              {tab.id === 'env' && ENV_GROUP_IDS.map((id) => (
                <NavItem
                  key={id}
                  testid={`settings-nav-env-${id}`}
                  indent
                  active={!searching && activeTab === 'env' && envGroup === id}
                  onClick={() => selectCategory('env', id)}
                >
                  {t(ENV_GROUP_TITLE[id])}
                </NavItem>
              ))}
            </div>
          ))}
        </nav>

        {/* Right: the selected category's content pane, or the search
            results while a query is typed. */}
        <div ref={paneRef} className="mg-settings-scroll mg-settings-pane min-h-0 min-w-0 flex-1 overflow-y-auto px-4 sm:px-6" data-testid="settings-scroll">
          <div className="pb-10">
            {jumpNote && !searching && (
              <p role="status" data-testid="settings-jump-missing" className="px-1 pt-3 text-[11px] text-white/60">{jumpNote}</p>
            )}
            {searching ? (
              <div className="py-3" data-testid="settings-results">
                {searchResults.length > 0 && (
                  <p className="px-1 pb-2 text-[10px] tracking-wider text-white/40" data-testid="settings-results-count">
                    {searchResults.length} · {t('settings.resultOnPage')} {searchOnPageCount} / {t('settings.resultToPanel')} {searchResults.length - searchOnPageCount}
                    {searchOutcome.hidden > 0 && ` · ${t('settings.resultMore', { count: searchOutcome.hidden })}`}
                  </p>
                )}
                {searchResults.length === 0 && (
                  <p className="px-1 py-3 text-xs text-white/40">{t('settings.noMatches')}</p>
                )}
                {searchResults.map((result) => (
                  <button
                    key={result.id}
                    type="button"
                    data-testid="settings-result"
                    data-result-kind={result.kind}
                    onClick={() => runSearchResult(result)}
                    className="flex w-full items-baseline justify-between gap-3 border-b border-white/5 px-1 py-2.5 text-left hover:bg-white/5"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-medium text-white/90">{result.title}</span>
                      <span className="block truncate text-[10px] text-white/35">{result.hint}</span>
                    </span>
                    <span className="shrink-0 text-right text-[10px] text-white/40">
                      {result.kind === 'page-row' ? (
                        <>
                          {t('settings.resultOnPage')}
                          <span className="block text-white/30">{pageResultPlace(result)}</span>
                        </>
                      ) : t('settings.resultToPanel')}
                    </span>
                  </button>
                ))}
              </div>
            ) : activeTab === 'env' ? (
              <section data-settings-group={envGroup}>
                <header className="px-1 pb-3 pt-4">
                  <h3 className="text-xs font-semibold tracking-wider text-white/90">{t(ENV_GROUP_TITLE[envGroup])}</h3>
                  <p className="mt-1 text-[11px] text-white/45">{envSummary(envGroup)}</p>
                </header>
                <div className="mg-settings-cols px-1">
                  {renderEnvGroup(envGroup)}
                </div>
              </section>
            ) : activeTab === 'global' ? (
              <div className="mg-settings-cols">
                <p className="mg-settings-span px-1 py-3 text-[11px] leading-relaxed text-white/45">
                  {t('settings.solversIntro')}
                </p>
                {SOLVER_ENTRIES.map((solver) => {
                  const deepCount = solverDeepCount(solver.prefix);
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
                        {t('settings.solverDeepRows', { count: deepCount })}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          // R2 1-2: catalog row first; otherwise the enable key /
                          // first non-catalog key through the key reveal (no more
                          // label guessing from the display name).
                          const target = solverRevealTarget(solver);
                          if (target?.kind === 'catalog') props.onRevealCatalogEntry(target.entry);
                          else if (target) props.onRevealKey(target.key, 'global', target.title);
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
    </div>
  );
};
