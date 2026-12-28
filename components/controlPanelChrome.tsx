import React from 'react';
import {
  Bot,
  Search,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clapperboard,
  Download,
  ExternalLink,
  Globe,
  Haze,
  Layers,
  Library,
  LucideIcon,
  Maximize,
  Minimize,
  Minus,
  Moon,
  Music,
  Pause,
  Pin,
  PictureInPicture2,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Scan,
  Settings,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  Zap,
} from 'lucide-react';
import type { ParticleConfig, PresetRecord } from '../types';
import { ControlPanelTab } from './controlPanelParts';
import type { UpdateConfig } from './controlPanelTabsShared';
import {
  getDocumentPictureInPicture,
  isDocumentPipSupported,
  isPngClipboardSupported,
  openCanvasPictureInPicture,
  toggleFullscreen,
} from '../lib/platformFeatures';
import { useWakeLock } from '../lib/useWakeLock';
import { nextTabIndex, progressAria } from '../lib/a11yShell';
import { MACRO_DEFINITIONS, buildMacroPatch, formatParticleCount, getMacroState } from '../lib/macroControls';
import { NOTE_GUIDE_URL } from '../lib/noteBacklinks';
import { PLAY_SECTIONS, PresetShelf, ShelfFavorites } from './controlPanelPlayTab';
import type { PlaySectionCategory, PlaySectionDescriptor } from './controlPanelPlayTab';
import { useHomeFieldEnabled } from '../lib/homeFieldStore';
import { ShelfPreviewFrame } from './controlPanelShelfPreview';
import type { GeneratedPresetEntry } from '../lib/generatedCollection';
import { ControlPanelUserPresets } from './controlPanelUserPresets';
import type { UseUserPresetsResult } from '../lib/useUserPresets';
import { summarizeExecutionEngines } from '../lib/executionDiagnostics';
import { loadRecentItems, recordRecentItem } from '../lib/recentItems';
import { hudZoomPercent, publishHud } from '../lib/hudState';
import { CAMERA_DISTANCE_MAX, CAMERA_DISTANCE_MIN } from '../lib/appStateConfigNormalization';
import { getCaptureExportOptions, setCaptureExportOptions } from './sceneCapture';
import { PBR_EXPORT_CANCEL_EVENT, PBR_EXPORT_PROGRESS_EVENT } from '../lib/gpgpuPbrExportEvents';
import { useT } from '../lib/i18n';
import type { UiStringId } from '../lib/uiStrings';
import {
  TransportStreamRow,
  TransportStreamStripIndicator,
  TransportStreamToggle,
  useTransportStreamState,
} from './transportStream';
import {
  CAPTURE_ASPECT_PRESETS,
  CAPTURE_IMAGE_FORMATS,
  captureFormatSpec,
  type CaptureAspectPreset,
  type CaptureImageFormat,
} from '../lib/captureExport';

export const CONTROL_PANEL_TABS: { id: ControlPanelTab; icon: LucideIcon; label: string; shortLabel: string; description: string }[] = [
  // UI prototype stage 3 / F: the `play` tab is named "Home" so the
  // word "Play" belongs to the transport verb only (tab id unchanged,
  // nothing persisted changes); the tier formerly labelled "Play" is
  // "Simple". Layers are called "Layer N" everywhere (no "L1").
  { id: 'play', icon: SlidersHorizontal, label: 'Home', shortLabel: 'Home', description: 'Pick a preset, bend it with macro knobs, and see the expression map.' },
  { id: 'global', icon: Globe, label: 'Main', shortLabel: 'Main', description: 'Presets, sequence flow, export, and global display controls.' },
  { id: 'layer1', icon: Layers, label: 'Layer 1', shortLabel: 'Layer 1', description: 'Primary point cloud density, source layout, and motion tuning.' },
  { id: 'layer2', icon: Zap, label: 'Layer 2', shortLabel: 'Layer 2', description: 'Secondary reactive structure, lines, and physics-driven accents.' },
  { id: 'layer3', icon: Sparkles, label: 'Layer 3', shortLabel: 'Layer 3', description: 'Tertiary detail field, auxiliary sparks, and fine motion shaping.' },
  { id: 'ambient', icon: Haze, label: 'Ambient', shortLabel: 'Amb', description: 'Atmosphere, supporting particles, and space-filling texture.' },
  { id: 'audio', icon: Music, label: 'Audio FX', shortLabel: 'FX', description: 'Audio input, analysis, routing, and reactive deformation controls.' },
  // The AI tab's description is intentionally empty here: the render
  // site resolves it through the dictionary ('chrome.aiTabDescription')
  // so it follows the UI language (F1 unit 11; same data-emptying shape
  // as unit 10's SPECTRUM_BANDS Level range).
  { id: 'ai', icon: Bot, label: 'AI', shortLabel: 'AI', description: '' },
];

/**
 * Progressive-disclosure tiers (roadmap Phase 6B). Play shows only the
 * Play tab; Design adds the everyday structure tabs (Main + layers);
 * Lab reveals everything, including the specialist Ambient and Audio FX
 * tabs. Tiers only filter which tabs are offered — no state or data is
 * tied to them.
 */
export type PanelTier = 'play' | 'design' | 'lab';

/** Tier glosses are dictionary ids (F1 unit 11), resolved through
 *  lib/i18n wherever a gloss is rendered — the same ID-keeping shape
 *  as the generation axis glosses (play.* glossId). */
export const PANEL_TIERS: { id: PanelTier; label: string; gloss: UiStringId }[] = [
  { id: 'play', label: 'Simple', gloss: 'chrome.tierPlayGloss' },
  { id: 'design', label: 'Design', gloss: 'chrome.tierDesignGloss' },
  { id: 'lab', label: 'Lab', gloss: 'chrome.tierLabGloss' },
];

const TAB_TIER: Record<ControlPanelTab, PanelTier> = {
  play: 'play',
  global: 'design',
  layer1: 'design',
  layer2: 'design',
  layer3: 'design',
  ambient: 'lab',
  audio: 'lab',
  ai: 'play',
};

const TIER_RANK: Record<PanelTier, number> = { play: 0, design: 1, lab: 2 };

export function getTabTier(tab: ControlPanelTab): PanelTier {
  return TAB_TIER[tab];
}

export function getTabsForTier(tier: PanelTier) {
  return CONTROL_PANEL_TABS.filter((tab) => TIER_RANK[TAB_TIER[tab.id]] <= TIER_RANK[tier]);
}

/**
 * Four-edge layout (2026-11-13): shared chrome for the edge panels.
 * Every edge is a gloss surface (Phase 2 Variant B tokens) that overlays
 * the canvas edge; the centre stays canvas-only. EdgeFx carries the
 * deck-wide hover/focus handlers (the idle auto-fade is deck-wide, as it
 * was for the single sheet), and mgGlassStyle applies the gloss-boost
 * tint sampled from the scene behind the deck.
 */
export interface EdgeFxProps {
  /** UI prototype stage 1 / K: edge marker for the root's pointer watcher. */
  'data-mg-edge'?: string;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onPointerDown: () => void;
  onFocusCapture: (event: React.FocusEvent) => void;
  onBlurCapture: (event: React.FocusEvent) => void;
}

export const MG_EDGE_PANEL_CLASS =
  'pointer-events-auto overflow-hidden rounded-[18px] border border-white/[0.12] shadow-[0_25px_50px_-12px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.12)] backdrop-blur-[20px]';

export const mgGlassStyle = (glossBoost: number): React.CSSProperties => ({
  backgroundImage: `linear-gradient(118deg, rgba(255,255,255,${(0.065 - 0.02 * glossBoost).toFixed(3)}), rgba(10,10,10,${(0.88 + 0.08 * glossBoost).toFixed(3)}) 45%, rgba(255,255,255,0.03))`,
});

export const mgFadeClass = (faded: boolean): string =>
  `transition-opacity duration-500 ${faded ? 'opacity-[0.22]' : 'opacity-100'}`;

/**
 * UI prototype stage 1 / B: marker class for the stowed strips. At
 * ≥641px styles.css strips the frame (border, radius, shadow, blur,
 * glass background) and shrinks the strip, leaving a hairline and text
 * only; below 641px the class has no rules, so the mobile strips are
 * unchanged. The panel class itself is untouched (open panels keep
 * their glass surface).
 */
export const MG_EDGE_STOWED_CLASS = 'mg-edge-stowed';

/**
 * R6 F-26: WCAG 2.2 target size (2.5.8, 24x24). The small icon buttons
 * keep their drawn size; an invisible pseudo-element grows the hit area
 * by 4px on every side. No layout change.
 */
export const HIT_AREA_CLASS = "relative before:absolute before:-inset-1 before:content-['']";

/**
 * UI prototype stage 1 / K: the pin is its own control, separate from
 * open / close. Text-like (no box): an outlined pin at low contrast,
 * tilted, while unpinned; a filled, upright pin in the accent colour
 * with a "PINNED" caption while pinned, so the state reads at a
 * glance and is never mistaken for a close chevron.
 */
export const EdgePinButton: React.FC<{
  pinned: boolean;
  onToggle: () => void;
  testid: string;
  /** Formerly hid the "Pinned" caption on narrow edges. UI prototype
   *  stage 8 / item 1: the caption is retired everywhere (the pin icon,
   *  filled + upright, carries the state), so this is now a no-op kept
   *  for the existing call sites. */
  compact?: boolean;
  className?: string;
}> = ({ pinned, onToggle, testid, className = 'flex' }) => {
  const t = useT();
  return (
    <button
      type="button"
      data-testid={testid}
      aria-pressed={pinned}
      onClick={onToggle}
      className={`${className} ${HIT_AREA_CLASS} shrink-0 items-center gap-1 px-1 py-1 text-[10px] uppercase tracking-[0.14em] transition-colors ${
        // UI prototype stage 3 / J: no accent colour — pinned reads by
        // full white + fill + upright + caption, unpinned by 40% white.
        pinned ? 'font-semibold text-white hover:text-white/85' : 'text-white/40 hover:text-white/85'
      }`}
      // R6 F-08: a toggle button keeps ONE name; aria-pressed carries
      // the state (a flipping label + aria-pressed read inverted).
      title={pinned ? t('common.unpin') : t('common.pin')}
      aria-label={t('common.pin')}
    >
      <Pin
        size={13}
        strokeWidth={1.5}
        className={`transition-transform ${pinned ? 'rotate-0' : 'rotate-45'}`}
        fill={pinned ? 'currentColor' : 'none'}
        aria-hidden="true"
      />
    </button>
  );
};

/**
 * UI prototype stage 1 / K: the close (fold) control. It always folds
 * the edge now and releases its pin; the chevron points the way the
 * edge folds. Text-like, no box.
 */
export const EdgeCloseButton: React.FC<{
  onClose: () => void;
  testid: string;
  direction: 'up' | 'down' | 'left' | 'right';
  title?: string;
}> = ({ onClose, testid, direction, title }) => {
  const t = useT();
  const Icon = direction === 'up' ? ChevronUp : direction === 'down' ? ChevronDown : direction === 'left' ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      data-testid={testid}
      onClick={onClose}
      className={`${HIT_AREA_CLASS} flex shrink-0 items-center justify-center px-1 py-1 text-white/55 transition-colors hover:text-white`}
      title={title ?? t('chrome.collapse')}
      aria-label={title ?? t('chrome.collapse')}
    >
      <Icon size={15} strokeWidth={1.5} aria-hidden="true" />
    </button>
  );
};

/**
 * UI shell stage 3c: a text-only segment control for the top bar —
 * no box, no frame (branch-4 decision). The selected option reads by
 * three cues together: full-white text, semibold, and an underline;
 * unselected options sit at 45% white and brighten on hover. The hit
 * area stays button-sized even though the visible form is just text.
 */
const TextSeg: React.FC<{
  caption?: string;
  options: { value: string; label: string; testid?: string }[];
  value: string;
  onChange: (value: string) => void;
  title?: string;
}> = ({ caption, options, value, onChange, title }) => (
  <div className="flex shrink-0 items-center gap-1" title={title} role="group" aria-label={title ?? caption}>
    {caption && <span className="mr-0.5 text-[9px] uppercase tracking-[0.14em] text-white/35">{caption}</span>}
    {options.map((option, index) => (
      <React.Fragment key={option.value}>
        {index > 0 && <span className="text-[10px] text-white/20" aria-hidden="true">|</span>}
        <button
          type="button"
          data-testid={option.testid}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`px-1 py-1 text-[11px] tracking-wider transition-colors ${
            value === option.value
              ? 'font-semibold text-white underline decoration-white/70 underline-offset-4'
              : 'text-white/45 hover:text-white/85'
          }`}
        >
          {option.label}
        </button>
      </React.Fragment>
    ))}
  </div>
);

const TopSegDivider: React.FC = () => <span className="h-4 shrink-0 border-l border-white/10" aria-hidden="true" />;

/**
 * TOP edge — the slim header bar (~40px). Carries the scope/title, the
 * active preset name, the Play/Design/Lab tier switch, the Basic/Pro
 * deck-mode switch and the share action (moved out of the content
 * header). Collapsed it shrinks to a slim strip with just the title and
 * a restore chevron. The middle cluster scrolls horizontally when the
 * bar is too narrow; the title and the action cluster never scroll away.
 *
 * UI shell stage 3c (branch-4 candidate A, decided): the always-bar is
 * the exhaustive home of the root depiction switches, all in the
 * text-only form — tier, Basic/Pro, [3D|2D] (config.viewMode),
 * [WebGL|WebGPU] (wired to the gpgpuWebGPUEnabled sub-switch: the
 * first-move form; the wiring destination stays a §6 small decision,
 * recorded in the stage-3 report), the "effective: ..." label (summarized
 * from the same execution routing the diagnostics read, so the two
 * can never disagree), and render quality. The node-graph entrance
 * also lives here (its window itself is the separate PipelineGraph
 * feature). The camera/background toggle opens the top panel: a second row
 * of summary-headed groups (camera control, background + dependents,
 * deterministic background) whose details stay in the classic
 * sections — the panel carries entrances and quick switches only.
 */
export const ControlPanelTopBar: React.FC<{
  activePresetName: string | null;
  collapsed: boolean;
  config: ParticleConfig;
  deckMode: 'basic' | 'pro';
  faded: boolean;
  fx: EdgeFxProps;
  glossBoost: number;
  isPublicLibrary: boolean;
  onDeckModeChange: (mode: 'basic' | 'pro') => void;
  onSelectTier: (tier: PanelTier) => void;
  onShare: () => void;
  /** Embed snippet copy (ultimate Wave 3). Optional: when the handler
   *  is absent the button is not rendered at all. */
  onCopyEmbed?: () => void;
  /** Stream URL copy (Phase 8): the OBS Browser Source URL for the
   *  current scene. Optional, same pattern as onCopyEmbed. */
  onCopyStream?: () => void;
  /** UI prototype stage 1 / K: open, close and pin are separate. */
  onOpen: () => void;
  onClose: () => void;
  onTogglePin: () => void;
  /** UI shell stage 2: whether this edge is pinned open. */
  pinned: boolean;
  /** UI prototype stage 1 / D: whether the second row shows. */
  row2: boolean;
  shareNote: string;
  tier: PanelTier;
  /** UI shell stage 3c: the top panel (camera / background groups). */
  topPanelOpen: boolean;
  onToggleTopPanel: () => void;
  /** Node-graph entrance: reveals the Play tab section that owns the
   *  separate-window launcher (the window itself is not duplicated). */
  onOpenNodeGraph: () => void;
  /** View-mode switch with recent-items recording (D-06 idea 2). */
  onViewModeSelect: (mode: 'perspective' | 'orthographic') => void;
  updateConfig: UpdateConfig;
  /** Global config undo/redo (ultimate Wave 2). Optional: when the
   *  handlers are absent the buttons are not rendered at all. */
  canRedo?: boolean;
  canUndo?: boolean;
  onRedo?: () => void;
  onUndo?: () => void;
  /** UI shell stage 5: settings page (index surface) entrance and
   *  the current workspace name shown as text on the top bar
   *  (D-06 idea 8: environment name display lives on the top bar,
   *  save/apply controls live on the settings page S1). */
  onOpenSettings?: () => void;
  workspaceName?: string | null;
}> = ({
  activePresetName,
  collapsed,
  config,
  deckMode,
  faded,
  fx,
  glossBoost,
  isPublicLibrary,
  onDeckModeChange,
  onSelectTier,
  onShare,
  onCopyEmbed,
  onCopyStream,
  onOpen,
  onClose,
  onTogglePin,
  pinned,
  row2,
  shareNote,
  tier,
  topPanelOpen,
  onToggleTopPanel,
  onOpenNodeGraph,
  onViewModeSelect,
  updateConfig,
  canRedo = false,
  canUndo = false,
  onRedo,
  onUndo,
  onOpenSettings,
  workspaceName,
}) => {
  const t = useT();
  const effectiveEngines = React.useMemo(() => summarizeExecutionEngines(config), [config]);
  if (collapsed) {
    return (
      <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-topbar ${MG_EDGE_PANEL_CLASS} ${MG_EDGE_STOWED_CLASS} ${mgFadeClass(faded)} flex h-7 shrink-0 items-center gap-2 px-3`}>
        {/* UI prototype stage 3 / J: the status dot is white (was green). */}
        <span className="h-1.5 w-1.5 rounded-full bg-white/80" aria-hidden="true" />
        <span className="text-[10px] font-light uppercase tracking-[0.2em] text-white/70">Kalokagathia</span>
        <span className="flex-1" />
        <button
          type="button"
          data-testid="top-expand"
          onClick={onOpen}
          className={`${HIT_AREA_CLASS} flex items-center justify-center p-1 text-white/55 transition-colors hover:text-white`}
          title={t('chrome.openHeader')}
          aria-label={t('chrome.openHeader')}
        >
          <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    );
  }
  return (
    <div {...fx} role="region" aria-label={t('chrome.landmarkHeader')} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-topbar ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex shrink-0 flex-col`}>
      {/* UI prototype stage 1 / D — row 1: title, the loaded preset name,
          tier, Basic/Pro, 3D/2D (plus the fold control).
          UI prototype stage 4 / item 1 (decided): the preset name stays
          on row 1 at every width (it was md-only). It uses the text-only
          vocabulary of the bar — the TextSeg caption form (9px uppercase,
          white 35%) followed by the name as plain 11px text — with no
          box, no fill and no icon. */}
      <div className="mg-topbar-row1 flex h-10 items-center gap-2 px-3 sm:px-4">
      <div className="flex shrink-0 items-center gap-2">
        <span className="h-1.5 w-1.5 rounded-full bg-white/80" aria-hidden="true" />
        <span className="hidden text-[10px] uppercase tracking-[0.18em] text-white/45 min-[420px]:block">
          {isPublicLibrary ? 'Exhibition' : 'Studio'}
        </span>
        <span className="text-xs font-light uppercase tracking-[0.2em] text-white/80">Kalokagathia</span>
      </div>
      {activePresetName && (
        <div data-testid="top-preset" className="flex min-w-0 max-w-[120px] shrink items-center gap-1 sm:max-w-[220px]" title={`${t('chrome.presetHudLabel')}: ${activePresetName}`}>
          <span className="mr-0.5 hidden shrink-0 text-[9px] uppercase tracking-[0.14em] text-white/35 min-[420px]:inline">{t('chrome.presetHudLabel')}</span>
          <span data-testid="top-preset-name" className="min-w-0 truncate text-[11px] tracking-wider text-white/70">{activePresetName}</span>
        </div>
      )}
      <div className="mg-topbar-scroll flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
        <TextSeg
          title={t('chrome.tierTitle')}
          value={tier}
          onChange={(value) => onSelectTier(value as PanelTier)}
          options={PANEL_TIERS.map((entry) => ({ value: entry.id, label: entry.label, testid: `top-tier-${entry.id}` }))}
        />
        <TopSegDivider />
        <TextSeg
          title={t('chrome.deckModeTitle')}
          value={deckMode}
          onChange={(value) => onDeckModeChange(value as 'basic' | 'pro')}
          options={[
            { value: 'basic', label: t('chrome.deckBasic'), testid: 'top-mode-basic' },
            { value: 'pro', label: t('chrome.deckPro'), testid: 'top-mode-pro' },
          ]}
        />
        <TopSegDivider />
        <TextSeg
          caption={t('chrome.captionView')}
          title={t('chrome.viewModeTitle')}
          value={config.viewMode}
          onChange={(value) => onViewModeSelect(value as 'perspective' | 'orthographic')}
          options={[
            { value: 'perspective', label: '3D', testid: 'top-view-3d' },
            { value: 'orthographic', label: '2D', testid: 'top-view-2d' },
          ]}
        />
      </div>
      {pinned && !row2 && (
        <span role="img" aria-label={t('chrome.pinnedState')} title={t('chrome.pinnedState')} className="flex shrink-0 items-center text-white/80">
          <Pin size={11} fill="currentColor" aria-hidden="true" />
        </span>
      )}
      <EdgeCloseButton testid="top-collapse" direction="up" onClose={onClose} title={t('chrome.collapseHeader')} />
      </div>
      {/* UI prototype stage 1 / D — row 2 (hover): execution, quality,
          node graph, camera/background, search, workspace, settings,
          undo/redo, share, embed, stream, pin. */}
      {row2 && (
      <div data-testid="top-row2" className="mg-topbar-row2 flex h-9 items-center gap-2 border-t border-white/[0.06] px-3 sm:px-4">
      <div className="mg-topbar-scroll flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
        <TextSeg
          caption={t('chrome.captionExecution')}
          title={t('chrome.backendTitle')}
          value={config.gpgpuWebGPUEnabled ? 'webgpu' : 'webgl'}
          onChange={(value) => updateConfig('gpgpuWebGPUEnabled', value === 'webgpu')}
          options={[
            { value: 'webgl', label: 'WebGL', testid: 'top-backend-webgl' },
            { value: 'webgpu', label: 'WebGPU', testid: 'top-backend-webgpu' },
          ]}
        />
        <span
          data-testid="top-effective-label"
          className="shrink-0 whitespace-nowrap text-[11px] tracking-wider text-white/60"
          title={t('chrome.effectiveTitle')}
        >
          {t('chrome.effective', { engines: effectiveEngines })}
        </span>
        <TopSegDivider />
        <TextSeg
          caption={t('chrome.captionQuality')}
          title={t('chrome.qualityTitle')}
          value={config.renderQuality}
          onChange={(value) => updateConfig('renderQuality', value as ParticleConfig['renderQuality'])}
          options={[
            { value: 'draft', label: 'Draft', testid: 'top-quality-draft' },
            { value: 'balanced', label: 'Balanced', testid: 'top-quality-balanced' },
            { value: 'cinematic', label: 'Cinematic', testid: 'top-quality-cinematic' },
          ]}
        />
        <TopSegDivider />
        <button
          type="button"
          data-testid="top-node-graph"
          onClick={onOpenNodeGraph}
          className="hidden shrink-0 px-1 py-1 text-[11px] tracking-wider text-white/55 transition-colors hover:text-white md:block"
          title={t('chrome.nodeGraphTitle')}
        >
          {t('chrome.nodeGraph')}
        </button>
        <button
          type="button"
          data-testid="top-panel-toggle"
          aria-expanded={topPanelOpen}
          aria-controls="mg-top-panel"
          onClick={onToggleTopPanel}
          className={`flex shrink-0 items-center gap-0.5 px-1 py-1 text-[11px] tracking-wider transition-colors hover:text-white ${
            topPanelOpen ? 'font-semibold text-white underline decoration-white/70 underline-offset-4' : 'text-white/55'
          }`}
          title={t('chrome.cameraBackgroundTitle')}
        >
          {t('chrome.cameraBackground')}
          {topPanelOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
      </div>
      {/* UI prototype stage 3 / G: every action here is text-only (TextSeg vocabulary: 45% white, brighter on hover; no box, no hover fill). */}
      <div className="mg-topbar-actions flex shrink-0 items-center gap-1.5">
        {/* UI prototype stage 3 / J: the result note is white (was emerald); brightness + its own position carry it. */}
        {/* R6 F-14: the note is announced at every width (a persistent
            polite live region, visually hidden); the visible copy stays
            lg-only and is aria-hidden so it is not read twice. */}
        <span role="status" aria-live="polite" data-testid="top-share-note-live" className="sr-only">{shareNote}</span>
        {shareNote && <span data-testid="top-share-note" aria-hidden="true" className="hidden text-[10px] font-semibold tracking-wider text-white/90 lg:inline">{shareNote}</span>}
        <button
          type="button"
          data-testid="top-search"
          onClick={() => window.dispatchEvent(new CustomEvent('kalokagathia:open-palette'))}
          className="flex items-center justify-center p-1.5 text-white/55 transition-colors hover:text-white"
          title={t('chrome.searchTitle')}
          aria-label={t('chrome.searchTitle')}
        >
          <Search size={14} />
        </button>
        {onOpenSettings && (
          <>
            <button
              type="button"
              data-testid="top-workspace-name"
              onClick={onOpenSettings}
              className="hidden max-w-[140px] truncate px-1 py-1 text-[11px] tracking-wider text-white/55 transition-colors hover:text-white md:block"
              title={t('chrome.workspaceTitle')}
            >
              {workspaceName ?? t('chrome.noWorkspace')}
            </button>
            <button
              type="button"
              data-testid="top-settings"
              onClick={onOpenSettings}
              className="flex items-center justify-center p-1.5 text-white/55 transition-colors hover:text-white"
              title={t('chrome.settingsTitle')}
              aria-label={t('chrome.settingsTitle')}
            >
              <Settings size={14} />
            </button>
          </>
        )}
        {onUndo && (
          <button
            type="button"
            data-testid="top-undo"
            onClick={canUndo ? onUndo : undefined}
            aria-disabled={!canUndo}
            className="flex items-center justify-center p-1.5 text-white/55 transition-colors hover:text-white aria-disabled:cursor-default aria-disabled:opacity-30 aria-disabled:hover:text-white/55"
            title={t('chrome.undoTitle')}
            aria-label={t('chrome.undoTitle')}
          >
            <Undo2 size={14} />
          </button>
        )}
        {onRedo && (
          <button
            type="button"
            data-testid="top-redo"
            onClick={canRedo ? onRedo : undefined}
            aria-disabled={!canRedo}
            className="flex items-center justify-center p-1.5 text-white/55 transition-colors hover:text-white aria-disabled:cursor-default aria-disabled:opacity-30 aria-disabled:hover:text-white/55"
            title={t('chrome.redoTitle')}
            aria-label={t('chrome.redoTitle')}
          >
            <Redo2 size={14} />
          </button>
        )}
        <button
          type="button"
          data-testid="top-share"
          onClick={onShare}
          className="flex shrink-0 items-center justify-center px-1 py-1 text-[11px] tracking-wider text-white/45 transition-colors hover:text-white/85"
          title={t('chrome.shareTitle')}
        >
          {t('chrome.share')}
        </button>
        {onCopyEmbed && (
          <button
            type="button"
            data-testid="top-embed"
            onClick={onCopyEmbed}
            className="flex shrink-0 items-center justify-center px-1 py-1 text-[11px] tracking-wider text-white/45 transition-colors hover:text-white/85"
            title={t('chrome.embedTitle')}
          >
            {t('chrome.embed')}
          </button>
        )}
        {onCopyStream && (
          <button
            type="button"
            data-testid="top-stream"
            onClick={onCopyStream}
            className="flex shrink-0 items-center justify-center px-1 py-1 text-[11px] tracking-wider text-white/45 transition-colors hover:text-white/85"
            title={t('chrome.streamTitle')}
          >
            {t('chrome.stream')}
          </button>
        )}
        <EdgePinButton testid="top-pin" pinned={pinned} onToggle={onTogglePin} />
      </div>
      </div>
      )}
      {topPanelOpen && (
        <div
          data-testid="top-panel"
          id="mg-top-panel"
          className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-white/10 px-3 py-2 sm:px-4"
        >
          <TextSeg
            caption={t('chrome.captionCamera')}
            title={t('chrome.cameraModeTitle')}
            value={config.cameraControlMode}
            onChange={(value) => updateConfig('cameraControlMode', value as ParticleConfig['cameraControlMode'])}
            options={[
              { value: 'auto', label: 'Auto', testid: 'top-camera-auto' },
              { value: 'hybrid', label: 'Hybrid', testid: 'top-camera-hybrid' },
              { value: 'manual', label: 'Manual', testid: 'top-camera-manual' },
            ]}
          />
          <TopSegDivider />
          <TextSeg
            caption={t('chrome.captionBackground')}
            title={t('chrome.backgroundTitle')}
            value={config.backgroundMode}
            onChange={(value) => updateConfig('backgroundMode', value as ParticleConfig['backgroundMode'])}
            options={[
              { value: 'solid', label: t('chrome.bgSolid'), testid: 'top-bg-solid' },
              { value: 'gradient', label: t('chrome.bgGradient'), testid: 'top-bg-gradient' },
              { value: 'image', label: t('chrome.bgImage'), testid: 'top-bg-image' },
            ]}
          />
          {config.backgroundMode === 'gradient' && (
            <TextSeg
              caption={t('chrome.captionShape')}
              value={config.backgroundGradientType}
              onChange={(value) => updateConfig('backgroundGradientType', value as ParticleConfig['backgroundGradientType'])}
              options={[
                { value: 'linear', label: t('chrome.gradLinear'), testid: 'top-bg-grad-linear' },
                { value: 'radial', label: t('chrome.gradRadial'), testid: 'top-bg-grad-radial' },
              ]}
            />
          )}
          {config.backgroundMode === 'image' && (
            <>
              <TextSeg
                caption={t('chrome.captionFit')}
                value={config.backgroundImageFit}
                onChange={(value) => updateConfig('backgroundImageFit', value as ParticleConfig['backgroundImageFit'])}
                options={[
                  { value: 'cover', label: 'Cover', testid: 'top-bg-fit-cover' },
                  { value: 'fit', label: 'Fit', testid: 'top-bg-fit-fit' },
                ]}
              />
              <TextSeg
                caption={t('chrome.captionProjection')}
                value={config.backgroundImageProjection}
                onChange={(value) => updateConfig('backgroundImageProjection', value as ParticleConfig['backgroundImageProjection'])}
                options={[
                  { value: 'flat', label: t('chrome.projFlat'), testid: 'top-bg-proj-flat' },
                  { value: 'equirect', label: '360°', testid: 'top-bg-proj-equirect' },
                ]}
              />
            </>
          )}
          <TopSegDivider />
          <TextSeg
            caption={t('chrome.captionDetBg')}
            title={t('chrome.detBgTitle')}
            value={config.deterministicBackgroundMode}
            onChange={(value) => updateConfig('deterministicBackgroundMode', value as ParticleConfig['deterministicBackgroundMode'])}
            options={[
              { value: 'opaque', label: t('common.opaque'), testid: 'top-detbg-opaque' },
              { value: 'transparent', label: t('common.transparent'), testid: 'top-detbg-transparent' },
              { value: 'unmult', label: 'UnMult', testid: 'top-detbg-unmult' },
            ]}
          />
        </div>
      )}
    </div>
  );
};

/**
 * LEFT edge — the vertical rail (~52px). The tier-filtered tab switch
 * (Home / MAIN / Layer 1 / Layer 2 / Layer 3 / Ambient / Audio FX / AI)
 * as icon+label buttons, and at its bottom the platform utility cluster
 * from the tech batch (Wake Lock, Document PiP, Fullscreen) plus the
 * cinema toggle. UI prototype stage 4 / item 3 (decided): the stage-3 F
 * removal of the rail tab list is withdrawn — the rail selects tabs as
 * it did at the end of stage 2; the sheet's own tab strip stays too.
 * The labels are the stage-3 unified names (tab.shortLabel).
 * Collapsed it shrinks to a slim strip with a restore chevron. On small
 * screens it is a compact icon strip (labels hidden).
 */
export const ControlPanelRail: React.FC<{
  activeTab: ControlPanelTab;
  collapsed: boolean;
  config: ParticleConfig;
  faded: boolean;
  fx: EdgeFxProps;
  glossBoost: number;
  isPlaying: boolean;
  onSelectTab: (tab: ControlPanelTab) => void;
  /** UI prototype stage 1 / K: open, close and pin are separate. */
  onOpen: () => void;
  onClose: () => void;
  onTogglePin: () => void;
  /** UI shell stage 2: whether this edge is pinned open. */
  pinned: boolean;
  tier: PanelTier;
  updateConfig: UpdateConfig;
}> = ({ activeTab, collapsed, config, faded, fx, glossBoost, isPlaying, onSelectTab, onOpen, onClose, onTogglePin, pinned, tier, updateConfig }) => {
  const t = useT();
  // Platform tech batch (2026-11-13): wake lock follows playback, the PiP
  // button mirrors the canvas into a Document PiP window, and the
  // fullscreen button tracks fullscreenchange. Each control hides itself
  // where the browser lacks the API.
  const wakeLock = useWakeLock(isPlaying);
  const pipSupported = isDocumentPipSupported();
  const [pipOpen, setPipOpen] = React.useState(false);
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  React.useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFullscreenChange);
    onFullscreenChange();
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);
  const handlePipToggle = async () => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return;
    const opened = await openCanvasPictureInPicture(canvas, () => setPipOpen(false));
    if (opened) setPipOpen(Boolean(getDocumentPictureInPicture()?.window));
  };
  if (collapsed) {
    return (
      <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-rail ${MG_EDGE_PANEL_CLASS} ${MG_EDGE_STOWED_CLASS} ${mgFadeClass(faded)} flex w-[26px] shrink-0 flex-col items-center py-2`}>
        <button
          type="button"
          data-testid="rail-expand"
          onClick={onOpen}
          className={`${HIT_AREA_CLASS} flex items-center justify-center p-1 text-white/55 transition-colors hover:text-white`}
          title={t('chrome.openRail')}
          aria-label={t('chrome.openRail')}
        >
          <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    );
  }
  // UI prototype stage 3 / G: utility toggles in the text-only
  // vocabulary — on = full white with an underline bar, off = 45%
  // white; no filled box.
  const utilityButtonClass = (active: boolean) =>
    `flex items-center justify-center border-b p-2 transition-colors ${
      active ? 'border-white/70 text-white' : 'border-transparent text-white/45 hover:text-white/85'
    }`;
  return (
    <div {...fx} role="region" aria-label={t('chrome.landmarkRail')} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-rail ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex w-10 shrink-0 flex-col items-center gap-1 py-2 min-[641px]:w-[52px]`}>
      {/* UI prototype stage 1 / K: pin and fold side by side; the
          pin is compact here (the rail is too narrow for a caption —
          the filled accent pin is the pinned cue). */}
      <div className="mb-1 flex shrink-0 items-center justify-center gap-0">
        <EdgePinButton testid="rail-pin" compact className="hidden min-[641px]:flex" pinned={pinned} onToggle={onTogglePin} />
        <EdgeCloseButton testid="rail-collapse" direction="left" onClose={onClose} title={t('chrome.collapseRail')} />
      </div>
      {/* UI prototype stage 4 / item 3: the stage-2 rail tab list,
          restored as it was (stage-3 F withdrawn). */}
      {/* The tab list scrolls inside the rail when the middle row is
          short (detail sheet open, Lab tier shows eight tabs); the
          utility cluster below stays pinned and always reachable. */}
      <div className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto">
        {getTabsForTier(tier).map((tab) => (
          <button
            key={tab.id}
            onClick={() => onSelectTab(tab.id)}
            data-testid={`rail-tab-${tab.id}`}
            aria-pressed={activeTab === tab.id}
            className={`flex w-8 shrink-0 flex-col items-center gap-0.5 rounded-md px-1 py-1.5 transition-colors min-[641px]:w-11 ${
              activeTab === tab.id
                ? 'font-semibold text-white'
                : 'text-[#a3a3a3] hover:text-white focus-visible:text-white'
            }`}
            title={tab.id === 'ai' ? t('chrome.aiTabDescription') : tab.description}
            aria-label={tab.label}
          >
            <tab.icon size={15} aria-hidden="true" />
            <span className={`hidden text-[9px] uppercase tracking-wider min-[641px]:block ${activeTab === tab.id ? 'underline decoration-white/70 underline-offset-4' : ''}`}>{tab.shortLabel}</span>
          </button>
        ))}
      </div>
      {/* UI shell stage 3d: the display cluster (zoom) is aggregated
          on the left edge. The rail's role is destination selection
          plus display utilities; the content itself lives in the
          sheet / shelf panels. Zoom writes go through the ordinary
          cameraDistance config key (the v2.30.1 rig adopts external
          movement into its base, so button zoom and wheel zoom stay
          in step), clamped to the canonical config range
          (CAMERA_DISTANCE_MIN/MAX = 10..5000, REVIEW2-ZOOM-FIX).
          The readout is relative to the default distance
          (60 = 100%) and uses hudZoomPercent like every other
          zoom display — the label previously had its own
          unclamped formula and showed 0% for out-of-range values
          (finding 5). */}
      <div className="flex shrink-0 flex-col items-center gap-0.5 border-t border-white/10 pt-1.5" title={t('chrome.zoomGroupTitle')}>
        <button
          type="button"
          data-testid="rail-zoom-in"
          onClick={() => {
            const next = Math.max(CAMERA_DISTANCE_MIN, Math.round(config.cameraDistance * 0.8 * 10) / 10);
            updateConfig('cameraDistance', next);
            publishHud({ kind: 'zoom', label: t('chrome.zoomLabel'), value: `${hudZoomPercent(next)}%` });
          }}
          className="flex items-center justify-center p-1.5 text-white/55 transition-colors hover:text-white"
          title={t('chrome.zoomInTitle')}
          aria-label={t('chrome.zoomInTitle')}
        >
          <Plus size={14} />
        </button>
        <span data-testid="rail-zoom-label" className="text-[9px] tabular-nums tracking-wide text-white/55">
          {hudZoomPercent(config.cameraDistance)}%
        </span>
        <button
          type="button"
          data-testid="rail-zoom-out"
          onClick={() => {
            const next = Math.min(CAMERA_DISTANCE_MAX, Math.round(config.cameraDistance * 1.25 * 10) / 10);
            updateConfig('cameraDistance', next);
            publishHud({ kind: 'zoom', label: t('chrome.zoomLabel'), value: `${hudZoomPercent(next)}%` });
          }}
          className="flex items-center justify-center p-1.5 text-white/55 transition-colors hover:text-white"
          title={t('chrome.zoomOutTitle')}
          aria-label={t('chrome.zoomOutTitle')}
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          data-testid="rail-zoom-reset"
          onClick={() => {
            updateConfig('cameraDistance', 60);
            publishHud({ kind: 'zoom', label: t('chrome.zoomLabel'), value: '100%' });
          }}
          className="flex items-center justify-center p-1.5 text-white/45 transition-colors hover:text-white"
          title={t('chrome.zoomResetTitle')}
          aria-label={t('chrome.zoomResetTitle')}
        >
          <Scan size={13} />
        </button>
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1 pt-1">
        {wakeLock.supported && (
          <button
            type="button"
            data-testid="rail-wakelock"
            aria-pressed={wakeLock.enabled}
            onClick={wakeLock.toggle}
            className={utilityButtonClass(wakeLock.enabled)}
            title={wakeLock.enabled ? t('chrome.wakeLockOn') : t('chrome.wakeLockOff')}
            aria-label={t('chrome.wakeLockLabel')}
          >
            <Moon size={16} />
          </button>
        )}
        {pipSupported && (
          <button
            type="button"
            data-testid="rail-pip"
            aria-pressed={pipOpen}
            onClick={() => { void handlePipToggle(); }}
            className={utilityButtonClass(pipOpen)}
            title={t('chrome.pipTitle')}
            aria-label={t('chrome.pipTitle')}
          >
            <PictureInPicture2 size={16} />
          </button>
        )}
        <button
          type="button"
          data-testid="rail-fullscreen"
          aria-pressed={isFullscreen}
          onClick={toggleFullscreen}
          className={utilityButtonClass(isFullscreen)}
          title={isFullscreen ? t('chrome.fullscreenExit') : t('chrome.fullscreenEnter')}
          aria-label={t('chrome.fullscreenEnter')}
        >
          {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>
        <button
          type="button"
          data-testid="cinema-toggle"
          onClick={() => window.dispatchEvent(new CustomEvent('kalokagathia:toggle-cinema'))}
          className="flex items-center justify-center border-b border-transparent p-2 text-white/45 transition-colors hover:text-white/85"
          title={t('chrome.viewingModeTitle')}
          aria-label={t('chrome.viewingModeTitle')}
        >
          <Clapperboard size={16} />
        </button>
      </div>
    </div>
  );
};

/**
 * TOUCH-TRANSPORT-FIX (unit 4): the rendered thumb width of a
 * .mg-macro-range, mirroring styles.css — the ≥641px thin-line form
 * draws a 2px tick, the ≤640px block a 28px touch thumb. A native
 * range maps its value onto the track minus the thumb, so the touch
 * mapping below uses the same travel and a tap lands where the thumb
 * is drawn.
 */
const macroThumbPx = (): number => (
  typeof window !== 'undefined' && window.matchMedia('(min-width: 641px)').matches ? 2 : 28
);
/** Touch / pen x → macro position (0..1, the input's 0.01 step). */
const macroPositionFromClientX = (input: HTMLInputElement, clientX: number): number => {
  const rect = input.getBoundingClientRect();
  const thumb = macroThumbPx();
  const travel = Math.max(1, rect.width - thumb);
  const raw = (clientX - rect.left - thumb / 2) / travel;
  return Math.min(1, Math.max(0, Math.round(raw * 100) / 100));
};

/**
 * The macro mini-sliders for the bottom transport bar: the same eight
 * perceptual macros that used to head the Play tab (lib/macroControls
 * definitions, derived positions, writes through updateConfig), as
 * compact labelled range inputs in one horizontally scrolling row.
 *
 * TOUCH-TRANSPORT-FIX (unit 4): on touch / pen the sliders are driven
 * by pointer events instead of the native range. Native touch handling
 * left them unusable on phones: at ≥641px (a phone in landscape, a
 * tablet) the thumb is the 2px × 12px tick, WebKit on iOS only drags a
 * range from its thumb and ignores taps on the track, and a horizontal
 * pan that does not start on the thumb scrolls this overflow-x row
 * instead. Here a tap jumps to the tapped position and a drag follows
 * the finger (pointer capture), and the native touch default is
 * cancelled (non-passive touchstart) so the two never fight. Mouse and
 * keyboard keep the native range untouched (pointerType 'mouse' is
 * ignored; touchstart never fires for a mouse). A pan that starts on
 * a label or gap still scrolls the row.
 */
const MacroStrip: React.FC<{
  config: ParticleConfig;
  isPublicLibrary: boolean;
  applyConfigPatch: (patch: Partial<ParticleConfig>) => void;
  /** U1 finding 10: a preset morph / sequence is writing the config. */
  playbackBusy?: boolean;
}> = ({ config, isPublicLibrary, applyConfigPatch, playbackBusy = false }) => {
  const t = useT();
  const macroRecordRef = React.useRef<Record<string, number>>({});
  const touchDragRef = React.useRef<number | null>(null);
  // U1 finding 18/2: while a slider is being operated it shows the
  // operated position, not the value re-derived from the (rounded /
  // clamped / lock-filtered) config, so the thumb no longer jumps back
  // against the user's input. Cleared when the operation ends, at which
  // point the derived position takes over again.
  const [operating, setOperating] = React.useState<{ id: string; position: number } | null>(null);
  const endOperation = React.useCallback(() => { touchDragRef.current = null; setOperating(null); }, []);
  const applyMacro = React.useCallback(
    (definitionId: string, position: number) => {
      const definition = MACRO_DEFINITIONS.find((entry) => entry.id === definitionId);
      if (!definition) return;
      setOperating({ id: definitionId, position });
      // U1 finding 4: one atomic patch per move (was one write per target).
      const patch = buildMacroPatch(definition, position);
      applyConfigPatch(patch);
      // UI shell stage 4: macro operations are slider operations —
      // echo the position to the auto-dismiss HUD on every move (the
      // recent-items recording below keeps its own throttle).
      // U1 finding 11: Density reaches 10M GPU particles in one move; show
      // the resulting count so the jump is visible (no limit applied).
      const gpgpuCount = (patch as { gpgpuCount?: number }).gpgpuCount;
      const hudValue = definition.id === 'density' && typeof gpgpuCount === 'number'
        ? `${Math.round(position * 100)}% · ${formatParticleCount(gpgpuCount)} GPU`
        : `${Math.round(position * 100)}%`;
      publishHud({ kind: 'value', label: definition.label, value: hudValue });
      // D-06 idea 2: macros are one of the favorites targets — record
      // the application (with its position, so re-applying from the
      // favorites tab reproduces it) in the shared recent list. A
      // slider drag fires continuously, so recording is throttled to
      // meaningful moves (≥0.05 from the last recorded position).
      const last = macroRecordRef.current[definition.id];
      if (last === undefined || Math.abs(last - position) >= 0.05) {
        macroRecordRef.current[definition.id] = position;
        recordRecentItem({ kind: 'macro', id: definition.id, label: `${definition.label} · ${definition.gloss}`, macroPosition: position });
      }
    },
    [applyConfigPatch],
  );
  // TOUCH-TRANSPORT-FIX: the pointer id of the touch / pen drag in
  // progress (null when none), and the row element for the
  // non-passive touchstart listener (React registers touchstart as
  // passive, so its preventDefault would be ignored).
  const rowRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const row = rowRef.current;
    if (!row) return undefined;
    const onTouchStart = (event: TouchEvent) => {
      if (event.target instanceof Element && event.target.closest('input.mg-macro-range')) event.preventDefault();
    };
    row.addEventListener('touchstart', onTouchStart, { passive: false });
    return () => row.removeEventListener('touchstart', onTouchStart);
  }, []);
  return (
    <div
      ref={rowRef}
      data-testid="transport-macros"
      data-playback-busy={playbackBusy ? 'true' : undefined}
      className={`mg-macro-scroll flex min-w-0 flex-1 items-center gap-4 overflow-x-auto px-1 ${isPublicLibrary ? 'pointer-events-none opacity-50' : ''}`}
      title={playbackBusy ? `${t('chrome.macroTitle')} — ${t('chrome.macroPlaybackNote')}` : t('chrome.macroTitle')}
    >
      {MACRO_DEFINITIONS.map((definition) => {
        const state = getMacroState(config, definition);
        const position = operating && operating.id === definition.id ? operating.position : state.position;
        const custom = state.custom && !(operating && operating.id === definition.id);
        return (
          <label
            key={definition.id}
            className="group flex shrink-0 items-center gap-1.5"
            title={`${t('chrome.macroRangeTitle', { label: definition.label, gloss: definition.gloss, low: definition.lowLabel, high: definition.highLabel })}${custom ? ` — ${t('chrome.macroCustomNote')}` : ''}`}
          >
            <span className="text-[9px] uppercase tracking-[0.1em] text-white/45 transition-colors group-hover:text-white/85 group-focus-within:text-white">{definition.label}{custom && <span aria-hidden="true" className="ml-0.5 text-white/60">~</span>}</span>
            {/* UI prototype stage 8 / item 2: the round-knob slider is
                rebuilt in the bar's thin-line monochrome form (styles.css
                .mg-macro-range): a 1px line whose filled part (white
                85%) shows the position, and a 2px vertical tick as the
                thumb. It stays a native range input, so the hit area
                (24px tall, the whole 72px width as before), pointer drag and keyboard
                (arrows ±1%, Home / End) are kept; Shift + arrow moves
                ±10%. The value shows only while operating, in the
                auto-dismiss HUD (on grab and on every move). */}
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={position}
              data-testid={`transport-macro-${definition.id}`}
              aria-label={`${definition.label} · ${definition.gloss}`}
              aria-valuetext={custom ? `${Math.round(position * 100)}% (${t('chrome.macroCustomNote')})` : `${Math.round(position * 100)}%`}
              data-macro-custom={custom ? 'true' : undefined}
              disabled={isPublicLibrary}
              onChange={(event) => applyMacro(definition.id, Number(event.target.value))}
              onPointerDown={(event) => {
                publishHud({ kind: 'value', label: definition.label, value: `${Math.round(position * 100)}%` });
                // TOUCH-TRANSPORT-FIX: touch / pen only (see MacroStrip).
                if (event.pointerType === 'mouse') return;
                const input = event.currentTarget;
                touchDragRef.current = event.pointerId;
                try { input.setPointerCapture(event.pointerId); } catch { /* capture is best-effort */ }
                applyMacro(definition.id, macroPositionFromClientX(input, event.clientX));
              }}
              onPointerMove={(event) => {
                if (touchDragRef.current !== event.pointerId) return;
                applyMacro(definition.id, macroPositionFromClientX(event.currentTarget, event.clientX));
              }}
              onPointerUp={endOperation}
              onPointerCancel={endOperation}
              onLostPointerCapture={endOperation}
              onBlur={endOperation}
              onKeyUp={endOperation}
              onKeyDown={(event) => {
                if (!event.shiftKey || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
                event.preventDefault();
                const delta = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 0.1 : -0.1;
                applyMacro(definition.id, Math.min(1, Math.max(0, Math.round((position + delta) * 100) / 100)));
              }}
              className="mg-macro-range w-[72px]"
              style={{ '--mg-fill': `${Math.round(position * 1000) / 10}%` } as React.CSSProperties}
            />
          </label>
        );
      })}
    </div>
  );
};

/**
 * BOTTOM edge — the slim transport bar (~48px): primary play/pause,
 * shuffle, reset, the macro mini-sliders, and the expand handle for the
 * detail sheet that opens upward above it.
 *
 * BOTTOMBAR-STOW: like the other edges, the bar stows when not
 * hovered. `open` is the effective open state from the layout root
 * (hovered on desktop, forced open below the desktop width, so the
 * strip branch below never renders on small screens). Stowed, the
 * bar returns a slim 18px strip that keeps only the play-state
 * button — the same transport-play-toggle testid, so exactly one
 * play control exists at any time — which stays clickable in the
 * strip, plus a passive open hint (chevron) on the right. The strip
 * carries the same mg-transportbar class, so it shares the bar's
 * grid placement and margins and sits inside the 38px stowed track.
 */
export const ControlPanelTransportBar: React.FC<{
  config: ParticleConfig;
  expanded: boolean;
  faded: boolean;
  fx: EdgeFxProps;
  glossBoost: number;
  isPlaying: boolean;
  isPublicLibrary: boolean;
  /** BOTTOMBAR-STOW: effective open state (root-owned). */
  open: boolean;
  /** UI prototype stage 4 / item 6: the stream row's "Copy OBS URL"
   *  runs the same stream copy as the top bar (/?stream=1 + share hash).
   *  (Not taken in #304-3 — the stream relocation was split off as
   *  unit #310, STREAM-RELOCATE-TO-BAND, which takes it here.) */
  onCopyStream: () => void;
  /** TOUCH-TRANSPORT-FIX (unit 4): explicit open for a touch / pen tap
   *  on the stowed strip (the root's openEdge('transport')). Hover-open
   *  relied on the mouseenter a browser may or may not synthesize for a
   *  tap; this is the deterministic tap path. Mouse clicks are ignored
   *  here, so the desktop hover behaviour is unchanged. */
  onOpen?: () => void;
  onRandomize: () => void;
  onReset: () => void;
  onToggleExpanded: () => void;
  /** UI prototype stage 1 / A: hover handlers for the 詳細 control
   *  (it reports hover for the sheet edge, so resting on it opens
   *  the sheet on desktop). */
  sheetTriggerFx?: { 'data-mg-edge': string; onMouseEnter: () => void; onMouseLeave: () => void };
  togglePlay: () => void;
  /** U1 finding 4: atomic multi-key write used by the macro strip. */
  applyConfigPatch: (patch: Partial<ParticleConfig>) => void;
  /** U1 finding 10: preset morph / sequence playback is running. */
  playbackBusy?: boolean;
  /** U1 finding 7: the share-note text, shown in the stream row. */
  streamNote?: string;
}> = ({
  config,
  expanded,
  faded,
  fx,
  glossBoost,
  isPlaying,
  isPublicLibrary,
  open,
  onCopyStream,
  onOpen,
  onRandomize,
  onReset,
  onToggleExpanded,
  sheetTriggerFx,
  togglePlay,
  applyConfigPatch,
  playbackBusy = false,
  streamNote = '',
}) => {
  const t = useT();
  // UI prototype stage 1 / C: the Live Canvas Stream recorder lives in
  // this band (no floating widget over the canvas). The state is
  // published by TransportStreamHost through an external store; this
  // band only subscribes. (Taken by STREAM-RELOCATE-TO-BAND, #310 —
  // #304-3 did not take the stream row and split the relocation off
  // as this unit.)
  const stream = useTransportStreamState();
  // TOUCH-TRANSPORT-FIX: the pointer type of the last press on the
  // stowed strip, so its click opens the bar for touch / pen only.
  const stripPointerType = React.useRef<string>('mouse');
  if (!open) {
    return (
      <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-transportbar ${MG_EDGE_PANEL_CLASS} ${MG_EDGE_STOWED_CLASS} ${mgFadeClass(faded)} flex h-[18px] shrink-0 items-center gap-2 px-3 sm:px-4`}
        // TOUCH-TRANSPORT-FIX: placed after the spread so this wins
        // over fx.onPointerDown, which it still calls.
        onPointerDown={(event) => {
          stripPointerType.current = event.pointerType;
          fx.onPointerDown();
        }}
        onClick={(event) => {
          // The strip's own play toggle keeps its single job.
          if (event.target instanceof Element && event.target.closest('button')) return;
          if (stripPointerType.current === 'mouse') return;
          onOpen?.();
        }}
      >
        <button
          type="button"
          onClick={togglePlay}
          data-testid="transport-play-toggle"
          data-stopped={isPlaying ? undefined : 'true'}
          className={`flex shrink-0 items-center justify-center px-1 transition-colors ${
            // UI prototype stage 3 / J: stopped no longer turns red.
            // Stage 8 / item 1: icon only — the icon shows the action
            // (Pause while playing, Play while stopped); stopped, the
            // Play icon blinks (mg-stopped-blink). The name stays text
            // for assistive tech (aria-label) and hover (title).
            isPlaying
              ? 'text-white/85 hover:text-white'
              : 'text-white hover:text-white/85'
          }`}
          // R6 F-19: the strip's title keeps the English pair (pinned by
          // bottombar-stow.test.mjs); the accessible NAME is localized.
          title={isPlaying ? 'Pause' : 'Play'}
          aria-label={isPlaying ? t('transport.pause') : t('transport.play')}
        >
          {isPlaying
            ? <Pause size={12} strokeWidth={1.5} aria-hidden="true" />
            : <Play size={12} strokeWidth={1.5} className="mg-stopped-blink" aria-hidden="true" />}
        </button>
        <span className="flex-1" />
        {stream && <TransportStreamStripIndicator stream={stream} />}
        <ChevronUp size={12} strokeWidth={1.5} className="shrink-0 text-white/40" aria-hidden="true" />
      </div>
    );
  }
  return (
  <div {...fx} role="region" aria-label={t('chrome.landmarkTransport')} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-transportbar ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex h-12 shrink-0 items-center gap-2 px-3 sm:px-4`}>
    <button
      onClick={togglePlay}
      data-testid="transport-play-toggle"
      data-stopped={isPlaying ? undefined : 'true'}
      // UI prototype stage 8 / item 1: the stage-3 G exception (the
      // play/pause button kept a white box as the primary operation) is
      // overridden by the bar rebuild — no fill, no frame, monochrome
      // thin-line icon like the rest of the bar. The icon names the
      // action: Pause (two bars) while playing, Play (triangle) while
      // stopped; stopped, the icon blinks (mg-stopped-blink) at full
      // white. Slightly larger than the other bar icons as the primary
      // control; the hit area stays button-sized by padding.
      className={`flex h-9 w-9 shrink-0 items-center justify-center transition-colors ${
        isPlaying
          ? 'text-white/85 hover:text-white'
          : 'text-white hover:text-white/85'
      }`}
      title={isPlaying ? t('transport.pause') : t('transport.play')}
      aria-label={isPlaying ? t('transport.pause') : t('transport.play')}
    >
      {isPlaying
        ? <Pause size={18} strokeWidth={1.5} aria-hidden="true" />
        : <Play size={18} strokeWidth={1.5} className="mg-stopped-blink" aria-hidden="true" />}
    </button>
    <button
      onClick={onRandomize}
      disabled={isPublicLibrary}
      data-testid="transport-randomize"
      // UI prototype stage 8 / item 1: icon (was the text label).
      className="flex h-8 w-8 shrink-0 items-center justify-center text-white/45 transition-colors hover:text-white/85 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:text-white/45"
      title={isPublicLibrary ? t('transport.lockedPublic') : `${t('transport.shuffle')} — ${t('transport.shuffleTitle')}`}
      aria-label={t('transport.shuffle')}
    >
      <Shuffle size={15} strokeWidth={1.5} aria-hidden="true" />
    </button>
    <button
      onClick={onReset}
      disabled={isPublicLibrary}
      data-testid="transport-reset"
      className="flex h-8 w-8 shrink-0 items-center justify-center text-white/45 transition-colors hover:text-white/85 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:text-white/45"
      title={isPublicLibrary ? t('transport.lockedPublic') : `${t('transport.reset')} — ${t('transport.resetTitle')}`}
      aria-label={t('transport.reset')}
    >
      <RotateCcw size={15} strokeWidth={1.5} aria-hidden="true" />
    </button>
    {stream?.expanded
      ? <TransportStreamRow stream={stream} onCopyObsUrl={onCopyStream} />
      : <MacroStrip config={config} isPublicLibrary={isPublicLibrary} applyConfigPatch={applyConfigPatch} playbackBusy={playbackBusy} />}
    {/* U1 finding 7: the copy result (shareNote) is also shown in the band —
        the top bar, which used to be its only home, may be stowed. */}
    {stream?.expanded && streamNote && (
      <span data-testid="transport-stream-note" role="status" className="shrink-0 text-[11px] tracking-wider text-white/70">{streamNote}</span>
    )}
    {stream && <TransportStreamToggle stream={stream} />}
    <button
      type="button"
      {...sheetTriggerFx}
      data-testid="sheet-toggle"
      aria-expanded={expanded}
      aria-controls="mg-sheet"
      onClick={onToggleExpanded}
      // UI prototype stage 8 / item 1: icon only (the 詳細 / たたむ
      // caption is retired); the chevron points where the sheet goes.
      className={`flex h-8 w-8 shrink-0 items-center justify-center transition-colors ${expanded ? 'text-white' : 'text-white/55 hover:text-white'}`}
      title={expanded ? t('chrome.collapseSheetTitle') : t('chrome.expandSheetTitle')}
      aria-label={t('chrome.details')}
    >
      {expanded ? <ChevronDown size={18} strokeWidth={1.5} aria-hidden="true" /> : <ChevronUp size={18} strokeWidth={1.5} aria-hidden="true" />}
    </button>
  </div>
  );
};

/**
 * RIGHT edge — the preset shelf as its own collapsible side panel
 * (~320px when open): header and the scrollable shelf (search,
 * category chips, tag chips, preset cards with pins). Collapsed it
 * is a slim handle strip on the right edge. On small screens the
 * open panel becomes a near-full-width overlay drawer (styles.css).
 * (EXPORT-TAB-RELOCATE, #311: the export cluster — Save Image /
 * Copy PNG / Transparent BG / Resolution, the deck footer — that
 * was pinned at the panel bottom moved into the sheet's Export
 * tab (UI prototype stage 3 / H), reversing the #304-3 composition
 * decision that had not taken the move. The footer definition
 * stays in this file; the sheet renders it — see ControlPanel.tsx.)
 * (STREAM-RELOCATE-TO-BAND, #310: the Live Canvas Stream section
 * that STREAM-WIDGET-SHELF (2026-12-10) had placed directly under
 * the export cluster, and the recording indicator the handle strip
 * carried, moved to the transport band — the recorder is owned by
 * TransportStreamHost, mounted by the layout root, and the shelf
 * holds no stream state and receives no renderer ref.)
 */
const HOME_FIELD_CATEGORIES: { id: PlaySectionCategory; labelId: UiStringId }[] = [
  { id: 'perform', labelId: 'home.categoryPerform' },
  { id: 'edit', labelId: 'home.categoryEdit' },
  { id: 'create', labelId: 'home.categoryCreate' },
  { id: 'output', labelId: 'home.categoryOutput' },
];

/** Unit #485 (H-4): how many section records the field's
 *  よく使う row shows at most (brief §4-5). */
const HOME_FIELD_RECENT_LIMIT = 6;

/**
 * Unit #485 (H-4): the section records in the shared recent-items
 * list, resolved against the section list. Ids the list no longer
 * holds are hidden here (they stay in storage; the count is taken
 * after dropping them), and the rows are the descriptors
 * themselves — the name shown always comes from PLAY_SECTIONS,
 * never from the label captured at record time, so the rows
 * follow the UI language.
 */
const deriveHomeFieldRecentSections = (): PlaySectionDescriptor[] => {
  const out: PlaySectionDescriptor[] = [];
  for (const item of loadRecentItems()) {
    if (item.kind !== 'section') continue;
    const section = PLAY_SECTIONS.find((entry) => entry.id === item.id);
    if (section) out.push(section);
    if (out.length >= HOME_FIELD_RECENT_LIMIT) break;
  }
  return out;
};

/**
 * Unit #482 (H-1): the shelf's Home field — a text-only index of
 * the Play tab's sections, sitting between the shelf's heading row
 * and its tab row (connection point A), outside the scroll area, so
 * it shows on every shelf tab and never scrolls away. The sections
 * come from the shared descriptor list in controlPanelPlayTab
 * (案A): the field and the sheet read the same array, so the two
 * can never drift.
 *
 * Form (brief §1 / §2-1): the category row reuses TextSeg (a
 * single-choice row: underline + weight + aria-pressed, exactly
 * the category row's meaning). The section row is a new text-only
 * row in the same look — TextSeg itself never wraps and always
 * carries a selection, neither of which fits section names — so
 * names wrap, with no box, fill or accent colour. Names are plain
 * text unless the open-section receiver is passed (案乙): with no
 * receiver a name is not a button and not a keyboard stop; H-2
 * (#483) wires the receiver, and a button's accessible name is the
 * section's full heading text (aria-label), not the short name it
 * shows.
 *
 * Unit #485 (H-4): the category row gains a fifth, different-kind
 * row — よく使う — listing the sections most recently opened from
 * this field (lib/recentItems kind 'section', in the shared
 * 12-item list). Its rows take the same text-only form as the
 * category rows and report through the same receiver.
 *
 * Visibility is the settings S1 switch (lib/homeFieldStore,
 * browser storage only, default off): ControlPanelShelf renders
 * this component only when the switch is on, so with the switch
 * off the shelf renders exactly what it rendered before this unit.
 */
export const ControlPanelHomeField: React.FC<{
  /** 案乙 receiver: when passed, section names become buttons
   *  reporting their section id; when absent, plain text. */
  onOpenSection?: (sectionId: string) => void;
}> = ({ onOpenSection }) => {
  const t = useT();
  // The selected category is transient screen state, like the
  // shelf's own tab choice: never persisted. The first category
  // shown is 演奏 (perform), per the brief.
  const [category, setCategory] = React.useState<PlaySectionCategory>('perform');
  // Unit #485 (H-4): the よく使う row is a separate transient
  // selection layered over the four categories. Its rows come
  // from a snapshot of the section records, taken when the field
  // mounts and re-taken whenever the row selection changes: a
  // click never reorders the row under the pointer — the new
  // order shows the next time the field opens or a row is
  // re-selected (brief §4-6).
  const [showRecent, setShowRecent] = React.useState(false);
  const [recentSections, setRecentSections] = React.useState<PlaySectionDescriptor[]>(deriveHomeFieldRecentSections);
  const handleRowChange = (value: string) => {
    setRecentSections(deriveHomeFieldRecentSections());
    if (value === 'recent') {
      setShowRecent(true);
    } else {
      setShowRecent(false);
      setCategory(value as PlaySectionCategory);
    }
  };
  const sections = PLAY_SECTIONS.filter((section) => section.category === category);
  const renderSectionRow = (section: PlaySectionDescriptor) => (
    onOpenSection ? (
      <button
        key={section.id}
        type="button"
        data-testid={`home-field-section-${section.id}`}
        onClick={() => onOpenSection(section.id)}
        aria-label={t(section.titleId)}
        title={t(section.titleId)}
        className="px-1 py-1 text-[11px] tracking-wider text-white/45 transition-colors hover:text-white/85"
      >
        {section.shortName}
      </button>
    ) : (
      <span
        key={section.id}
        data-testid={`home-field-section-${section.id}`}
        title={t(section.titleId)}
        className="px-1 py-1 text-[11px] tracking-wider text-white/55"
      >
        {section.shortName}
      </span>
    )
  );
  return (
    <div className="shrink-0 border-b border-white/10 px-4 py-1.5" role="group" aria-label={t('home.fieldLabel')}>
      <TextSeg
        options={[
          ...HOME_FIELD_CATEGORIES.map((entry) => ({ value: entry.id as string, label: t(entry.labelId) })),
          { value: 'recent', label: t('home.categoryFrequent') },
        ]}
        value={showRecent ? 'recent' : category}
        onChange={handleRowChange}
      />
      {showRecent ? (
        recentSections.length === 0 ? (
          <p className="px-1 py-1 text-[11px] leading-relaxed text-white/40">{t('home.recentEmpty')}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
            {recentSections.map(renderSectionRow)}
          </div>
        )
      ) : (
        <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
          {sections.map(renderSectionRow)}
        </div>
      )}
    </div>
  );
};

export const ControlPanelShelf: React.FC<{
  activePresetId: string | null;
  faded: boolean;
  fx: EdgeFxProps;
  glossBoost: number;
  isPublicLibrary: boolean;
  onLoadPreset: (presetId: string) => void;
  onLoadGeneratedPreset?: (presetId: string) => Promise<boolean>;
  /** UI prototype stage 1 / K: open, close and pin are separate. */
  onOpen: () => void;
  onClose: () => void;
  onTogglePin: () => void;
  open: boolean;
  /** UI shell stage 2: whether this edge is pinned open. */
  pinned: boolean;
  presets: PresetRecord[];
  /** UI shell stage 3a: the user tab hosts the existing user
   *  presets block (public build only, same guard as the Main tab). */
  userPresets?: UseUserPresetsResult;
  formatPresetDate?: (value: string) => string;
  /** D-06 idea 2: re-apply targets for the favorites tab. */
  onApplyMode: (mode: 'perspective' | 'orthographic') => void;
  onApplyMacro: (macroId: string, position: number) => void;
  /** UI prototype stage 9 / item 2: Save Image sits beside the tabs
   *  (moved from the export view); the existing onSave wiring. */
  onSave: () => void;
  /** STREAM-RELOCATE-TO-BAND (#310): no renderer ref — the shelf
   *  no longer owns the canvas stream state (TransportStreamHost
   *  does), retiring the STREAM-WIDGET-SHELF (2026-12-10) prop. */
  /** Unit #482 (H-1): receiver for the Home field's section names
   *  (案乙). Optional: without it the names are plain text and not
   *  keyboard stops. H-2 wires the actual section opening. */
  onOpenHomeSection?: (sectionId: string) => void;
}> = ({
  activePresetId,
  faded,
  fx,
  glossBoost,
  isPublicLibrary,
  onLoadPreset,
  onLoadGeneratedPreset,
  onOpen,
  onClose,
  onTogglePin,
  open,
  pinned,
  presets,
  userPresets,
  formatPresetDate,
  onApplyMode,
  onApplyMacro,
  onSave,
  onOpenHomeSection,
}) => {
  // UI prototype stage 9 / item 2: Save Image is disabled while a PT
  // export runs, as it was in the export view (same progress event).
  // Same state shape and name as ControlPanelFooter's (only `active`
  // is needed here).
  const [pbrProgress, setPbrProgress] = React.useState<{ active: boolean }>({ active: false });
  React.useEffect(() => {
    const onProgress = (event: Event) => {
      setPbrProgress({ active: (event as CustomEvent<{ active?: boolean }>).detail?.active === true });
    };
    window.addEventListener(PBR_EXPORT_PROGRESS_EVENT, onProgress);
    return () => window.removeEventListener(PBR_EXPORT_PROGRESS_EVENT, onProgress);
  }, []);
  const t = useT();
  // STREAM-RELOCATE-TO-BAND (#310): the shelf no longer owns the
  // canvas stream state. TransportStreamHost (mounted by the
  // layout root) owns it and fires the automatic download beside
  // it; the transport band renders the stream row and the
  // recording indicator. The STREAM-WIDGET-SHELF (2026-12-10)
  // ownership that used to sit here — and the 2026-12-12 download
  // fix that moved the firing to the owner — moved with the state.
  // UI shell stage 3a: the shelf panel's contents are reorganized
  // into tabs — favorites (D-06: pins + recent, the head group) /
  // presets (the classic shelf) / user (user presets). The
  // tab choice is transient UI state; nothing is persisted and no
  // config key is involved.
  const [shelfTab, setShelfTab] = React.useState<'favorites' | 'presets' | 'user'>('favorites');
  // Unit #482 (H-1): the Home field's S1 switch (browser storage,
  // default off). Read here — with the other state, before the
  // stowed early return — so the hook order is stable; the field
  // itself renders only in the open branch, below the heading row.
  const homeFieldEnabled = useHomeFieldEnabled();
  // D-06 idea 4: hover preview for the preset shelf. The state lives
  // here, on the panel side, because the preview frame sits in the
  // panel's fixed header zone (below the tab bar, OUTSIDE the
  // scrollable shelf content), so the shelf's scroll length never
  // grows by the frame. Hover intent is debounced both ways so
  // sweeping across the card grid does not thrash the preview
  // scene; the shelf itself only reports hovers via callbacks.
  const [hoverPreview, setHoverPreview] = React.useState<
    | { type: 'preset'; preset: PresetRecord }
    | { type: 'generated'; entry: GeneratedPresetEntry }
    | null
  >(null);
  const hoverTimerRef = React.useRef<number | null>(null);
  const scheduleHover = React.useCallback((next: typeof hoverPreview, delay: number) => {
    if (hoverTimerRef.current != null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => setHoverPreview(next), delay);
  }, []);
  const hoverPreset = React.useCallback((preset: PresetRecord) => scheduleHover({ type: 'preset', preset }, 120), [scheduleHover]);
  const hoverGenerated = React.useCallback((entry: GeneratedPresetEntry) => scheduleHover({ type: 'generated', entry }, 120), [scheduleHover]);
  const clearHover = React.useCallback(() => scheduleHover(null, 200), [scheduleHover]);
  const shelfActivePreset = React.useMemo(
    () => presets.find((preset) => preset.id === activePresetId) ?? null,
    [presets, activePresetId],
  );
  // Leaving the presets tab drops any pending/shown hover: the
  // frame unmounts with the tab, and a stale hover must not greet
  // the user when the tab is opened again.
  React.useEffect(() => {
    if (shelfTab !== 'presets') {
      if (hoverTimerRef.current != null) window.clearTimeout(hoverTimerRef.current);
      setHoverPreview(null);
    }
  }, [shelfTab]);
  // REVIEW2-S5-CLEANUP (E-6): a hover intent still pending when
  // the shelf unmounts must not fire on an unmounted component.
  React.useEffect(() => () => {
    if (hoverTimerRef.current != null) window.clearTimeout(hoverTimerRef.current);
  }, []);
  if (!open) {
    return (
      <button
        type="button"
        {...fx}
        style={mgGlassStyle(glossBoost)}
        data-testid="shelf-open"
        onClick={onOpen}
        className={`mg-edge mg-shelf-handle ${MG_EDGE_PANEL_CLASS} ${MG_EDGE_STOWED_CLASS} ${mgFadeClass(faded)} flex h-full w-full flex-col items-center gap-2 py-3 text-white/70 transition-colors hover:text-white`}
        title={t('chrome.openShelf')}
      >
        <ChevronLeft size={14} />
        <Library size={15} className="mg-stowed-hide" />
        <span className="text-[9px] uppercase tracking-[0.2em] [writing-mode:vertical-rl]">Shelf</span>
      </button>
    );
  }
  return (
    <div {...fx} role="region" aria-label={t('chrome.landmarkShelf')} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-shelf-panel ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex h-full w-full flex-col`}>
      <div className="flex shrink-0 items-center gap-2 border-b border-white/10 bg-white/[0.02] px-4 py-2.5">
        <Library size={13} className="shrink-0 text-white/50" />
        <span className="min-w-0 text-[11px] font-semibold uppercase leading-[1.3] tracking-[0.14em] text-white/75">{t('chrome.shelfHeading')}</span>
        <span className="flex-1" />
        <a
          href="/catalog/"
          target="_blank"
          rel="noreferrer"
          data-testid="shelf-catalog-link"
          className="flex shrink-0 items-center gap-1 px-1 py-1.5 text-[10px] uppercase tracking-[0.14em] text-white/45 transition-colors hover:text-white/85"
          title={t('chrome.catalogTitle')}
        >
          Catalog
          <ExternalLink size={12} aria-hidden="true" />
          <span className="sr-only">{t('chrome.opensInNewTab')}</span>
        </a>
        <EdgePinButton testid="shelf-pin" pinned={pinned} onToggle={onTogglePin} />
        <EdgeCloseButton testid="shelf-close" direction="right" onClose={onClose} title={t('chrome.collapseShelf')} />
      </div>
      {/* Unit #482 (H-1): the Home field at connection point A —
          between the heading row and the tab row, outside the
          scroll area. Rendered only when the S1 switch is on; with
          it off the shelf's output is unchanged. */}
      {homeFieldEnabled && <ControlPanelHomeField onOpenSection={onOpenHomeSection} />}
      <div className="flex shrink-0 items-center gap-1 border-b border-white/10 px-4 py-1.5">
        {/* R6 F-07: only the tabs live inside the tablist (arrow keys /
            Home / End move between them, roving tabindex); the Save
            action sits beside it, not inside it. */}
        <div className="flex items-center gap-1" role="tablist" aria-label={t('chrome.shelfTabsAria')}>
        {([
          { id: 'favorites', label: t('chrome.shelfFavorites') },
          { id: 'presets', label: t('chrome.shelfPresets') },
          { id: 'user', label: t('chrome.shelfUser') },
        ] as const).map((tab, index, all) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`shelf-tab-btn-${tab.id}`}
            aria-selected={shelfTab === tab.id}
            aria-controls="mg-shelf-tabpanel"
            tabIndex={shelfTab === tab.id ? 0 : -1}
            data-testid={`shelf-tab-${tab.id}`}
            onClick={() => setShelfTab(tab.id)}
            onKeyDown={(event) => {
              const to = nextTabIndex(event.key, index, all.length);
              if (to === null) return;
              event.preventDefault();
              setShelfTab(all[to].id);
              document.getElementById(`shelf-tab-btn-${all[to].id}`)?.focus();
            }}
            className={`px-1.5 py-1 text-[11px] tracking-wider transition-colors ${
              shelfTab === tab.id
                ? 'font-semibold text-white underline decoration-white/70 underline-offset-4'
                : 'text-white/45 hover:text-white/85'
            }`}
          >
            {tab.label}
          </button>
        ))}
        </div>
        <span className="flex-1" />
        {/* UI prototype stage 9 / item 2: Save Image, moved here from the
            export view. Same monochrome thin-line form (icon + label,
            1px underline); vertical padding trimmed (py-2 -> py-0.5) so the
            tab row keeps its height, icon gap / side padding trimmed
            (gap-2 -> gap-1.5, px-1 -> px-0.5) so the Japanese tab labels
            stay on one line. */}
        <button
          type="button"
          onClick={pbrProgress.active ? undefined : onSave}
          data-testid="deck-save"
          aria-disabled={pbrProgress.active}
          className="mg-save-btn flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap border-b border-white/40 px-0.5 py-0.5 text-[13px] font-semibold tracking-wider text-white transition-colors hover:border-white aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
          title={t('export.saveImage')}
        >
          <Download size={16} strokeWidth={1.5} aria-hidden="true" /> {t('export.saveImage')}
        </button>
      </div>
      {shelfTab === 'presets' && (
        <div className="shrink-0 px-4 pt-3">
          <ShelfPreviewFrame
            preset={hoverPreview?.type === 'preset' ? hoverPreview.preset : shelfActivePreset}
            note={hoverPreview?.type === 'generated' ? t('chrome.generatedHoverNote') : null}
            noteTitle={hoverPreview?.type === 'generated' ? hoverPreview.entry.name : null}
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" role="tabpanel" id="mg-shelf-tabpanel" aria-labelledby={`shelf-tab-btn-${shelfTab}`}>
        {shelfTab === 'favorites' && (
          <ShelfFavorites
            presets={presets}
            activePresetId={activePresetId}
            onLoadPreset={onLoadPreset}
            onLoadGeneratedPreset={onLoadGeneratedPreset}
            onApplyMode={onApplyMode}
            onApplyMacro={onApplyMacro}
            active={open}
          />
        )}
        {shelfTab === 'presets' && (
          <PresetShelf bare showPinsBlock={false} presets={presets} activePresetId={activePresetId} onLoadPreset={onLoadPreset} onLoadGeneratedPreset={onLoadGeneratedPreset} onHoverPreset={hoverPreset} onHoverGenerated={hoverGenerated} onHoverClear={clearHover} />
        )}
        {shelfTab === 'user' && (
          isPublicLibrary && userPresets && formatPresetDate ? (
            <ControlPanelUserPresets formatPresetDate={formatPresetDate} userPresetsApi={userPresets} />
          ) : (
            <p className="text-[11px] leading-relaxed text-white/40">
              {t('chrome.userPresetsPublicNote')}
            </p>
          )
        )}
      </div>
      {/* EXPORT-TAB-RELOCATE (#311): the export cluster
          (ControlPanelFooter) is no longer pinned to the shelf
          bottom; it lives in the sheet's "Export" tab
          (ControlPanel.tsx). The definition stays below. */}
    </div>
  );
};

export const ControlPanelFooter: React.FC<{
  config: ParticleConfig;
  isPublicLibrary: boolean;
  updateConfig: <K extends keyof ParticleConfig>(key: K, value: ParticleConfig[K]) => void;
}> = ({ config, isPublicLibrary, updateConfig }) => {
  const t = useT();
  // Copy PNG (tech batch): rendered only where ClipboardItem PNG writes
  // exist. The capture itself runs inside the R3F ScreenshotManager, which
  // listens for the event and reports the outcome back.
  const copySupported = isPngClipboardSupported();
  const [copyNote, setCopyNote] = React.useState('');
  // Export wiring unit 2: PT export progress, driven by the
  // capture path's window events; the cancel button below
  // dispatches the cancel event back.
  const [pbrProgress, setPbrProgress] = React.useState<{ active: boolean; done: number; total: number }>({ active: false, done: 0, total: 0 });
  React.useEffect(() => {
    const onProgress = (event: Event) => {
      const d = (event as CustomEvent<{ active?: boolean; done?: number; total?: number }>).detail;
      setPbrProgress({ active: d?.active === true, done: d?.done ?? 0, total: d?.total ?? 0 });
    };
    window.addEventListener(PBR_EXPORT_PROGRESS_EVENT, onProgress);
    return () => window.removeEventListener(PBR_EXPORT_PROGRESS_EVENT, onProgress);
  }, []);
  // REVIEW2-S5-CLEANUP (E-6): the note's auto-clear timer is
  // owned here — a second result cancels the previous timer
  // instead of letting it erase the newer note early, and
  // unmount clears the timer outright.
  const copyNoteTimer = React.useRef<number | null>(null);
  const clearCopyNoteTimer = () => {
    if (copyNoteTimer.current != null) {
      window.clearTimeout(copyNoteTimer.current);
      copyNoteTimer.current = null;
    }
  };
  const flashCopyNote = (message: string) => {
    setCopyNote(message);
    clearCopyNoteTimer();
    copyNoteTimer.current = window.setTimeout(() => {
      copyNoteTimer.current = null;
      setCopyNote('');
    }, 3000);
  };
  const stickyCopyNote = (message: string) => {
    clearCopyNoteTimer();
    setCopyNote(message);
  };
  React.useEffect(() => () => clearCopyNoteTimer(), []);
  // KCB3: still-image format / aspect / quality. Transient UI state
  // only (no config key): initialised from the shared capture store
  // and pushed back to it while this footer is mounted; the selection
  // stays in the store for the whole session, and the defaults apply
  // only before the first selection.
  const [captureFormat, setCaptureFormat] = React.useState<CaptureImageFormat>(() => getCaptureExportOptions().format);
  const [captureAspect, setCaptureAspect] = React.useState<CaptureAspectPreset>(() => getCaptureExportOptions().aspect);
  const [captureQuality, setCaptureQuality] = React.useState(() => getCaptureExportOptions().quality);
  // Export wiring unit 3: AOV channels saved alongside the
  // beauty on the PT export path (transient options).
  const [captureAov, setCaptureAov] = React.useState<string[]>(() => getCaptureExportOptions().aovChannels ?? []);
  React.useEffect(() => {
    setCaptureExportOptions({ format: captureFormat, aspect: captureAspect, quality: captureQuality, aovChannels: captureAov });
  }, [captureFormat, captureAspect, captureQuality, captureAov]);
  React.useEffect(() => {
    if (!copySupported) return undefined;
    const onResult = (event: Event) => {
      const ok = (event as CustomEvent<{ ok?: boolean }>).detail?.ok;
      flashCopyNote(ok ? t('chrome.pngCopied') : t('chrome.copyFailed'));
    };
    window.addEventListener('kalokagathia:copy-png-result', onResult);
    return () => window.removeEventListener('kalokagathia:copy-png-result', onResult);
  }, [copySupported, t]);
  // UI prototype stage 3 / H: every choice in the export view uses
  // the settings page's TextOptions form (caption above, options as
  // text; selected = full white, semibold, underline; others 45%).
  // AOV is a multi-select in the same form (each option toggles).
  const choiceClass = (selected: boolean) =>
    `py-0.5 text-xs normal-case tracking-normal transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
      selected
        ? 'font-semibold text-white underline decoration-white/70 underline-offset-4'
        : 'text-white/45 hover:text-white/85'
    }`;
  const captionClass = 'mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65';
  const aovOptions: { key: string; label: UiStringId }[] = [
    { key: 'diffuse', label: 'export.aovDiffuse' },
    { key: 'specular', label: 'export.aovSpecular' },
    { key: 'normal', label: 'export.aovNormal' },
    { key: 'depth', label: 'export.aovDepth' },
    { key: 'id', label: 'export.aovId' },
  ];
  return (
  <div className="mg-footer px-5 py-4 sm:px-6" data-testid="deck-export-view">
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {/* UI prototype stage 9 / item 2: Save Image moved to the shelf's
          tab row (ControlPanelShelf, same data-testid and form); the
          export view keeps the copy / format controls. */}
      {copySupported && (
        <span className="flex items-center gap-3">
          <button
            type="button"
            data-testid="deck-copy-png"
            onClick={() => {
              stickyCopyNote(t('chrome.copying'));
              window.dispatchEvent(new CustomEvent('kalokagathia:copy-png'));
            }}
            className="px-1 py-1 text-[11px] tracking-wider text-white/45 transition-colors hover:text-white/85"
            title={t('chrome.copyPngTitle')}
          >
            {t('export.copyPng')}
          </button>
          {/* J: the result note is white (was emerald). */}
          {copyNote && <span data-testid="deck-copy-note" role="status" className="text-[10px] font-semibold tracking-wider text-white/90">{copyNote}</span>}
        </span>
      )}
    </div>
    {pbrProgress.active && (
      <div className="mt-3 rounded-lg bg-[#171717] px-3 py-2" data-testid="deck-pbr-progress">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-[0.24em] text-white/45">
          <span>{t('chrome.pbrRendering')}</span>
          <span className="font-mono normal-case tracking-normal text-white/70" role="status" aria-live="off">{pbrProgress.done} / {pbrProgress.total}</span>
        </div>
        <div
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10"
          role="progressbar"
          aria-label={t('chrome.pbrProgressAria')}
          aria-valuemin={progressAria(pbrProgress.done, pbrProgress.total).min}
          aria-valuemax={progressAria(pbrProgress.done, pbrProgress.total).max}
          aria-valuenow={progressAria(pbrProgress.done, pbrProgress.total).now}
        >
          <div
            className="h-full rounded-full bg-white/80 transition-all"
            style={{ width: `${pbrProgress.total > 0 ? Math.min(100, (pbrProgress.done / pbrProgress.total) * 100) : 0}%` }}
          />
        </div>
        <button
          type="button"
          data-testid="deck-pbr-cancel"
          onClick={() => window.dispatchEvent(new CustomEvent(PBR_EXPORT_CANCEL_EVENT))}
          className="mt-2 px-1 py-1 text-[11px] tracking-wider text-white/60 transition-colors hover:text-white"
        >
          {t('chrome.pbrCancel')}
        </button>
      </div>
    )}
    <div className="mg-footer-secondary mt-4 grid gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
      <div data-testid="deck-pbr-aov">
        <div className={captionClass} id="mg-export-aov-caption">{t('export.aov')}</div>
        <div className="flex flex-wrap gap-x-3 gap-y-1" role="group" aria-labelledby="mg-export-aov-caption">
          {aovOptions.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              data-testid={`deck-pbr-aov-${key}`}
              aria-pressed={captureAov.includes(key)}
              onClick={() => setCaptureAov((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))}
              className={choiceClass(captureAov.includes(key))}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className={captionClass} id="mg-export-transparent-caption">{t('export.transparentBg')}</div>
        <div className="flex flex-wrap gap-x-3 gap-y-1" role="group" aria-labelledby="mg-export-transparent-caption">
          {([false, true] as const).map((value) => (
            <button
              key={String(value)}
              type="button"
              data-testid={`deck-transparent-${value ? 'on' : 'off'}`}
              aria-pressed={config.exportTransparent === value}
              disabled={isPublicLibrary}
              onClick={() => updateConfig('exportTransparent', value)}
              className={choiceClass(config.exportTransparent === value)}
            >
              {value ? t('common.on') : t('common.off')}
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className={captionClass} id="mg-export-scale-caption">{t('export.resolution')}</div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono" role="group" aria-labelledby="mg-export-scale-caption">
          {([1, 2, 4, 8] as const).map((scale) => (
            <button
              key={scale}
              type="button"
              aria-pressed={config.exportScale === scale}
              disabled={isPublicLibrary}
              onClick={() => updateConfig('exportScale', scale)}
              className={choiceClass(config.exportScale === scale)}
            >
              {scale}x
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className={captionClass}>{t('export.format')}</div>
        <span className="flex items-center gap-2">
          <select
            data-testid="deck-capture-format"
            aria-label={t('chrome.stillFormatAria')}
            disabled={isPublicLibrary}
            value={captureFormat}
            onChange={(event) => setCaptureFormat(event.target.value as CaptureImageFormat)}
            className="px-1.5 py-1 font-mono text-[10px] normal-case tracking-normal text-white disabled:opacity-30"
          >
            {CAPTURE_IMAGE_FORMATS.map((format) => (
              <option key={format} value={format} className="bg-[#171717]">
                {format === 'jpeg' ? 'JPEG' : format.toUpperCase()}
              </option>
            ))}
          </select>
          {captureFormatSpec(captureFormat).supportsQuality && (
            <span className="flex items-center gap-1.5 normal-case tracking-normal">
              <input
                data-testid="deck-capture-quality"
                aria-label={t('chrome.stillQualityAria')}
                aria-valuetext={`${Math.round(captureQuality * 100)}%`}
                type="range"
                min={0.5}
                max={1}
                step={0.01}
                disabled={isPublicLibrary}
                value={captureQuality}
                onChange={(event) => setCaptureQuality(Number(event.target.value))}
                className="w-16 accent-white disabled:opacity-30"
              />
              <span className="font-mono text-[10px] text-white/70">{Math.round(captureQuality * 100)}%</span>
            </span>
          )}
        </span>
      </div>
      <div>
        <div className={captionClass}>{t('export.aspect')}</div>
        <select
          data-testid="deck-capture-aspect"
          aria-label={t('chrome.stillAspectAria')}
          disabled={isPublicLibrary}
          value={captureAspect}
          onChange={(event) => setCaptureAspect(event.target.value as CaptureAspectPreset)}
          className="px-1.5 py-1 font-mono text-[10px] normal-case tracking-normal text-white disabled:opacity-30"
        >
          {CAPTURE_ASPECT_PRESETS.map((preset) => (
            <option key={preset} value={preset} className="bg-[#171717]">
              {preset === 'original' ? t('export.aspectOriginal') : preset}
            </option>
          ))}
        </select>
      </div>
    </div>
    <div className="mt-4">
      <a
        href={NOTE_GUIDE_URL}
        target="_blank"
        rel="noreferrer"
        className="text-[10px] tracking-wider text-white/45 underline decoration-white/25 underline-offset-4 transition-colors hover:text-white"
      >
        {t('chrome.noteGuide')}
        <span className="sr-only">{t('chrome.opensInNewTab')}</span>
      </a>
    </div>
  </div>
  );
};
