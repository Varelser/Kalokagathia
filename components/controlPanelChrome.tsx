import React from 'react';
import {
  Bot,
  Search,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Clapperboard,
  ClipboardCopy,
  Code,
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
  PictureInPicture2,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Scan,
  Settings,
  Share2,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  Zap,
} from 'lucide-react';
import type * as THREE from 'three';
import type { ParticleConfig, PresetRecord } from '../types';
import { CanvasStreamWidget } from './canvasStreamWidget';
import { formatElapsed, useCanvasStream } from '../lib/useCanvasStream';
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
import { MACRO_DEFINITIONS, getMacroUpdates, getMacroValue } from '../lib/macroControls';
import { NOTE_GUIDE_URL } from '../lib/noteBacklinks';
import { PresetShelf, ShelfFavorites } from './controlPanelPlayTab';
import { ShelfPreviewFrame } from './controlPanelShelfPreview';
import type { GeneratedPresetEntry } from '../lib/generatedCollection';
import { ControlPanelUserPresets } from './controlPanelUserPresets';
import type { UseUserPresetsResult } from '../lib/useUserPresets';
import { summarizeExecutionEngines } from '../lib/executionDiagnostics';
import { recordRecentItem } from '../lib/recentItems';
import { hudZoomPercent, publishHud } from '../lib/hudState';
import { CAMERA_DISTANCE_MAX, CAMERA_DISTANCE_MIN } from '../lib/appStateConfigNormalization';
import { getCaptureExportOptions, setCaptureExportOptions } from './sceneCapture';
import { PBR_EXPORT_CANCEL_EVENT, PBR_EXPORT_PROGRESS_EVENT } from '../lib/gpgpuPbrExportEvents';
import { useT } from '../lib/i18n';
import type { UiStringId } from '../lib/uiStrings';
import {
  CAPTURE_ASPECT_PRESETS,
  CAPTURE_IMAGE_FORMATS,
  captureFormatSpec,
  type CaptureAspectPreset,
  type CaptureImageFormat,
} from '../lib/captureExport';

export const CONTROL_PANEL_TABS: { id: ControlPanelTab; icon: LucideIcon; label: string; shortLabel: string; description: string }[] = [
  { id: 'play', icon: SlidersHorizontal, label: 'Play', shortLabel: 'Play', description: 'Pick a preset, bend it with macro knobs, and see the expression map.' },
  { id: 'global', icon: Globe, label: 'Main', shortLabel: 'Main', description: 'Presets, sequence flow, export, and global display controls.' },
  { id: 'layer1', icon: Layers, label: 'Layer 1', shortLabel: 'L1', description: 'Primary point cloud density, source layout, and motion tuning.' },
  { id: 'layer2', icon: Zap, label: 'Layer 2', shortLabel: 'L2', description: 'Secondary reactive structure, lines, and physics-driven accents.' },
  { id: 'layer3', icon: Sparkles, label: 'Layer 3', shortLabel: 'L3', description: 'Tertiary detail field, auxiliary sparks, and fine motion shaping.' },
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
  { id: 'play', label: 'Play', gloss: 'chrome.tierPlayGloss' },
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
  <div className="flex shrink-0 items-center gap-1" title={title}>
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
  onToggleCollapsed: () => void;
  /** UI shell stage 2: whether this edge is pinned open (the toggle
   *  button now toggles the pin, not a plain collapse). */
  pinned: boolean;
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
  onToggleCollapsed,
  pinned,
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
      <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-topbar ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex h-7 shrink-0 items-center gap-2 px-3`}>
        <span className="h-1.5 w-1.5 rounded-full bg-[#9cffc1]" aria-hidden="true" />
        <span className="text-[10px] font-light uppercase tracking-[0.2em] text-white/70">Kalokagathia</span>
        <span className="flex-1" />
        <button
          type="button"
          data-testid="top-expand"
          onClick={onToggleCollapsed}
          className="flex items-center justify-center rounded-md p-1 text-white/75 transition-colors hover:bg-white/10 hover:text-white"
          title={t('chrome.openHeader')}
        >
          <ChevronDown size={14} />
        </button>
      </div>
    );
  }
  return (
    <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-topbar ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex shrink-0 flex-col`}>
      <div className="flex h-10 items-center gap-2 px-3 sm:px-4">
      <div className="flex shrink-0 items-center gap-2">
        <span className="h-1.5 w-1.5 rounded-full bg-[#9cffc1]" aria-hidden="true" />
        <span className="hidden text-[10px] uppercase tracking-[0.18em] text-white/45 min-[420px]:block">
          {isPublicLibrary ? 'Exhibition' : 'Studio'}
        </span>
        <span className="text-xs font-light uppercase tracking-[0.2em] text-white/80">Kalokagathia</span>
      </div>
      {activePresetName && (
        <div className="hidden min-w-0 max-w-[170px] shrink truncate text-[11px] tracking-wider text-white/50 md:block" title={activePresetName}>
          {activePresetName}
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
        <TopSegDivider />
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
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="top-node-graph"
          onClick={onOpenNodeGraph}
          className="hidden px-1 py-1 text-[11px] tracking-wider text-white/55 transition-colors hover:text-white md:block"
          title={t('chrome.nodeGraphTitle')}
        >
          {t('chrome.nodeGraph')}
        </button>
        <button
          type="button"
          data-testid="top-panel-toggle"
          aria-expanded={topPanelOpen}
          onClick={onToggleTopPanel}
          className={`flex items-center gap-0.5 px-1 py-1 text-[11px] tracking-wider transition-colors hover:text-white ${
            topPanelOpen ? 'font-semibold text-white underline decoration-white/70 underline-offset-4' : 'text-white/55'
          }`}
          title={t('chrome.cameraBackgroundTitle')}
        >
          {t('chrome.cameraBackground')}
          {topPanelOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
        {shareNote && <span className="hidden text-[10px] tracking-wider text-emerald-300/90 lg:inline">{shareNote}</span>}
        <button
          type="button"
          data-testid="top-search"
          onClick={() => window.dispatchEvent(new CustomEvent('kalokagathia:open-palette'))}
          className="flex items-center justify-center rounded-md p-1.5 text-white/75 transition-colors hover:bg-white/10 hover:text-white"
          title={t('chrome.searchTitle')}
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
              className="flex items-center justify-center rounded-md p-1.5 text-white/75 transition-colors hover:bg-white/10 hover:text-white"
              title={t('chrome.settingsTitle')}
            >
              <Settings size={14} />
            </button>
          </>
        )}
        {onUndo && (
          <button
            type="button"
            data-testid="top-undo"
            onClick={onUndo}
            disabled={!canUndo}
            className="flex items-center justify-center rounded-md p-1.5 text-white/75 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-white/75"
            title={t('chrome.undoTitle')}
          >
            <Undo2 size={14} />
          </button>
        )}
        {onRedo && (
          <button
            type="button"
            data-testid="top-redo"
            onClick={onRedo}
            disabled={!canRedo}
            className="flex items-center justify-center rounded-md p-1.5 text-white/75 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-white/75"
            title={t('chrome.redoTitle')}
          >
            <Redo2 size={14} />
          </button>
        )}
        <button
          type="button"
          data-testid="top-share"
          onClick={onShare}
          className="flex items-center justify-center gap-1.5 rounded-md bg-[#171717] px-2.5 py-1.5 text-[10px] tracking-wider text-white/75 transition-colors hover:bg-[#f5f5f5] hover:text-black"
          title={t('chrome.shareTitle')}
        >
          <Share2 size={13} />
          <span className="hidden sm:inline">{t('chrome.share')}</span>
        </button>
        {onCopyEmbed && (
          <button
            type="button"
            data-testid="top-embed"
            onClick={onCopyEmbed}
            className="flex items-center justify-center gap-1.5 rounded-md bg-[#171717] px-2.5 py-1.5 text-[10px] tracking-wider text-white/75 transition-colors hover:bg-[#f5f5f5] hover:text-black"
            title={t('chrome.embedTitle')}
          >
            <Code size={13} />
            <span className="hidden sm:inline">{t('chrome.embed')}</span>
          </button>
        )}
        {onCopyStream && (
          <button
            type="button"
            data-testid="top-stream"
            onClick={onCopyStream}
            className="flex items-center justify-center gap-1.5 rounded-md bg-[#171717] px-2.5 py-1.5 text-[10px] tracking-wider text-white/75 transition-colors hover:bg-[#f5f5f5] hover:text-black"
            title={t('chrome.streamTitle')}
          >
            <Clapperboard size={13} />
            <span className="hidden sm:inline">{t('chrome.stream')}</span>
          </button>
        )}
        <button
          type="button"
          data-testid="top-collapse"
          aria-pressed={pinned}
          onClick={onToggleCollapsed}
          className={`flex items-center justify-center rounded-md p-1.5 text-white/75 transition-colors hover:bg-white/10 hover:text-white ${pinned ? 'bg-white/15 text-white' : ''}`}
          title={pinned ? t('common.unpin') : t('common.pin')}
        >
          <ChevronUp size={15} />
        </button>
      </div>
      </div>
      {topPanelOpen && (
        <div
          data-testid="top-panel"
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
 * (PLAY / MAIN / L1 / L2 / L3 / Ambient / Audio FX / AI) as icon+label
 * buttons, and at its bottom the platform utility cluster from the tech
 * batch (Wake Lock, Document PiP, Fullscreen) plus the cinema toggle.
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
  onToggleCollapsed: () => void;
  /** UI shell stage 2: whether this edge is pinned open. */
  pinned: boolean;
  tier: PanelTier;
  updateConfig: UpdateConfig;
}> = ({ activeTab, collapsed, config, faded, fx, glossBoost, isPlaying, onSelectTab, onToggleCollapsed, pinned, tier, updateConfig }) => {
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
      <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-rail ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex w-[26px] shrink-0 flex-col items-center py-2`}>
        <button
          type="button"
          data-testid="rail-expand"
          onClick={onToggleCollapsed}
          className="flex items-center justify-center rounded-md p-1 text-white/75 transition-colors hover:bg-white/10 hover:text-white"
          title={t('chrome.openRail')}
        >
          <ChevronRight size={14} />
        </button>
      </div>
    );
  }
  const utilityButtonClass = (active: boolean) =>
    `flex items-center justify-center rounded-md p-2 transition-colors ${
      active ? 'bg-[#f5f5f5] text-black' : 'text-white/75 hover:bg-[#f5f5f5] hover:text-black'
    }`;
  return (
    <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-rail ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex w-10 shrink-0 flex-col items-center gap-1 py-2 min-[641px]:w-[52px]`}>
      <button
        type="button"
        data-testid="rail-collapse"
        aria-pressed={pinned}
        onClick={onToggleCollapsed}
        className={`mb-1 flex shrink-0 items-center justify-center rounded-md p-1 text-white/60 transition-colors hover:bg-white/10 hover:text-white ${pinned ? 'bg-white/15 text-white' : ''}`}
        title={pinned ? t('common.unpin') : t('common.pin')}
      >
        <ChevronLeft size={14} />
      </button>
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
          >
            <tab.icon size={15} />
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
          className="flex items-center justify-center rounded-md p-1.5 text-white/75 transition-colors hover:bg-white/10 hover:text-white"
          title={t('chrome.zoomInTitle')}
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
          className="flex items-center justify-center rounded-md p-1.5 text-white/75 transition-colors hover:bg-white/10 hover:text-white"
          title={t('chrome.zoomOutTitle')}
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
          className="flex items-center justify-center rounded-md p-1.5 text-white/60 transition-colors hover:bg-white/10 hover:text-white"
          title={t('chrome.zoomResetTitle')}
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
        >
          {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>
        <button
          type="button"
          data-testid="cinema-toggle"
          onClick={() => window.dispatchEvent(new CustomEvent('kalokagathia:toggle-cinema'))}
          className="flex items-center justify-center rounded-md p-2 text-white/60 transition-colors hover:bg-white/10 hover:text-white"
          title={t('chrome.viewingModeTitle')}
        >
          <Clapperboard size={16} />
        </button>
      </div>
    </div>
  );
};

/**
 * The macro mini-sliders for the bottom transport bar: the same eight
 * perceptual macros that used to head the Play tab (lib/macroControls
 * definitions, derived positions, writes through updateConfig), as
 * compact labelled range inputs in one horizontally scrolling row.
 */
const MacroStrip: React.FC<{
  config: ParticleConfig;
  isPublicLibrary: boolean;
  updateConfig: UpdateConfig;
}> = ({ config, isPublicLibrary, updateConfig }) => {
  const t = useT();
  const macroRecordRef = React.useRef<Record<string, number>>({});
  const applyMacro = React.useCallback(
    (definitionId: string, position: number) => {
      const definition = MACRO_DEFINITIONS.find((entry) => entry.id === definitionId);
      if (!definition) return;
      const write = updateConfig as (key: keyof ParticleConfig, value: number) => void;
      getMacroUpdates(definition, position).forEach(({ key, value }) => write(key, value));
      // UI shell stage 4: macro operations are slider operations —
      // echo the position to the auto-dismiss HUD on every move (the
      // recent-items recording below keeps its own throttle).
      publishHud({ kind: 'value', label: definition.label, value: `${Math.round(position * 100)}%` });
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
    [updateConfig],
  );
  return (
    <div
      data-testid="transport-macros"
      className={`mg-macro-scroll flex min-w-0 flex-1 items-center gap-4 overflow-x-auto px-1 ${isPublicLibrary ? 'pointer-events-none opacity-50' : ''}`}
      title={t('chrome.macroTitle')}
    >
      {MACRO_DEFINITIONS.map((definition) => (
        <label
          key={definition.id}
          className="flex shrink-0 items-center gap-2"
          title={t('chrome.macroRangeTitle', { label: definition.label, gloss: definition.gloss, low: definition.lowLabel, high: definition.highLabel })}
        >
          <span className="text-[9px] uppercase tracking-[0.14em] text-white/50">{definition.label}</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={getMacroValue(config, definition)}
            data-testid={`transport-macro-${definition.id}`}
            aria-label={`${definition.label} · ${definition.gloss}`}
            onChange={(event) => applyMacro(definition.id, Number(event.target.value))}
            className="w-[72px]"
          />
        </label>
      ))}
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
  onRandomize: () => void;
  onReset: () => void;
  onToggleExpanded: () => void;
  togglePlay: () => void;
  updateConfig: UpdateConfig;
}> = ({
  config,
  expanded,
  faded,
  fx,
  glossBoost,
  isPlaying,
  isPublicLibrary,
  open,
  onRandomize,
  onReset,
  onToggleExpanded,
  togglePlay,
  updateConfig,
}) => {
  const t = useT();
  if (!open) {
    return (
      <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-transportbar ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex h-[18px] shrink-0 items-center gap-2 px-3 sm:px-4`}>
        <button
          type="button"
          onClick={togglePlay}
          data-testid="transport-play-toggle"
          className={`flex shrink-0 items-center justify-center gap-1.5 font-semibold transition-colors ${
            isPlaying
              ? 'text-white/85 hover:text-white'
              : 'text-red-400 hover:text-red-300'
          }`}
          title={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? <Pause size={12} /> : <Play size={12} />}
          <span className="text-[10px] uppercase">{isPlaying ? 'Pause' : 'Play'}</span>
        </button>
        <span className="flex-1" />
        <ChevronUp size={12} className="shrink-0 text-white/40" aria-hidden="true" />
      </div>
    );
  }
  return (
  <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-transportbar ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex h-12 shrink-0 items-center gap-2 px-3 sm:px-4`}>
    <button
      onClick={togglePlay}
      data-testid="transport-play-toggle"
      className={`flex shrink-0 items-center justify-center gap-1.5 rounded-md px-3 py-2 font-semibold transition-colors ${
        isPlaying
          ? 'bg-[#f5f5f5] text-black hover:bg-[#262626] hover:text-white'
          : 'bg-red-500/80 text-white hover:bg-red-500'
      }`}
      title={isPlaying ? 'Pause' : 'Play'}
    >
      {isPlaying ? <Pause size={15} /> : <Play size={15} />}
      <span className="hidden text-[11px] uppercase sm:inline">{isPlaying ? 'Pause' : 'Play'}</span>
    </button>
    <button
      onClick={onRandomize}
      disabled={isPublicLibrary}
      data-testid="transport-randomize"
      className="flex shrink-0 items-center justify-center rounded-md bg-[#171717] p-2 text-white/75 transition-colors hover:bg-[#f5f5f5] hover:text-black disabled:cursor-not-allowed disabled:opacity-30"
      title={isPublicLibrary ? 'Locked in public build' : 'Randomize'}
    >
      <Shuffle size={16} />
    </button>
    <button
      onClick={onReset}
      disabled={isPublicLibrary}
      data-testid="transport-reset"
      className="flex shrink-0 items-center justify-center rounded-md bg-[#171717] p-2 text-white/75 transition-colors hover:bg-[#f5f5f5] hover:text-black disabled:cursor-not-allowed disabled:opacity-30"
      title={isPublicLibrary ? 'Locked in public build' : 'Reset'}
    >
      <RefreshCw size={16} />
    </button>
    <MacroStrip config={config} isPublicLibrary={isPublicLibrary} updateConfig={updateConfig} />
    <button
      type="button"
      data-testid="sheet-toggle"
      aria-expanded={expanded}
      onClick={onToggleExpanded}
      className="flex shrink-0 items-center justify-center gap-1 rounded-md p-2 text-white/75 transition-colors hover:bg-white/10 hover:text-white"
      title={expanded ? t('chrome.collapseSheetTitle') : t('chrome.expandSheetTitle')}
    >
      {expanded ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
      <span className="hidden text-[11px] tracking-wider sm:inline">{expanded ? t('chrome.collapse') : t('chrome.details')}</span>
    </button>
  </div>
  );
};

/**
 * RIGHT edge — the preset shelf as its own collapsible side panel
 * (~320px when open): header, the scrollable shelf (search, category
 * chips, tag chips, preset cards with pins), and the export cluster
 * (Save Image / Copy PNG / Transparent BG / Resolution — the deck
 * footer) pinned at the panel bottom, with the Live Canvas Stream
 * section (STREAM-WIDGET-SHELF, 2026-12-10) directly under it.
 * Collapsed it is a slim handle strip on the right edge, which also
 * carries the recording indicator (red dot + elapsed) while a
 * stream recording is in progress. On small screens the open panel
 * becomes a near-full-width overlay drawer (styles.css).
 */
export const ControlPanelShelf: React.FC<{
  activePresetId: string | null;
  config: ParticleConfig;
  faded: boolean;
  fx: EdgeFxProps;
  glossBoost: number;
  isPublicLibrary: boolean;
  onLoadPreset: (presetId: string) => void;
  onLoadGeneratedPreset?: (presetId: string) => Promise<boolean>;
  onSave: () => void;
  onToggleOpen: () => void;
  open: boolean;
  /** UI shell stage 2: whether this edge is pinned open. */
  pinned: boolean;
  presets: PresetRecord[];
  updateConfig: UpdateConfig;
  /** UI shell stage 3a: the user tab hosts the existing user
   *  presets block (public build only, same guard as the Main tab). */
  userPresets?: UseUserPresetsResult;
  formatPresetDate?: (value: string) => string;
  /** D-06 idea 2: re-apply targets for the favorites tab. */
  onApplyMode: (mode: 'perspective' | 'orthographic') => void;
  onApplyMacro: (macroId: string, position: number) => void;
  /** STREAM-WIDGET-SHELF (2026-12-10): the scene renderer ref.
   *  The shelf owns the canvas stream state (the section in the
   *  export cluster below renders it, and the stowed handle shows
   *  the recording indicator), so the hook lives here, above the
   *  open/stowed branch — recording continues while the shelf is
   *  stowed. */
  rendererRef: React.RefObject<THREE.WebGLRenderer | null>;
}> = ({
  activePresetId,
  config,
  faded,
  fx,
  glossBoost,
  isPublicLibrary,
  onLoadPreset,
  onLoadGeneratedPreset,
  onSave,
  onToggleOpen,
  open,
  pinned,
  presets,
  updateConfig,
  userPresets,
  formatPresetDate,
  onApplyMode,
  onApplyMacro,
  rendererRef,
}) => {
  const t = useT();
  // STREAM-WIDGET-SHELF: the canvas stream state (recording engine
  // is lib/useCanvasStream.ts, unchanged). Called unconditionally
  // above the open/stowed branch so a recording in progress keeps
  // its timer — and its handle indicator — while the shelf is
  // stowed.
  const stream = useCanvasStream(rendererRef);
  // STREAM-WIDGET-SHELF download fix (2026-12-12): the finished
  // recording's automatic download fires here — beside the stream
  // state, which this shelf owns and which survives stowing — so
  // it fires exactly once per recording, when downloadUrl first
  // appears. It used to live in <CanvasStreamWidget>, but that
  // section unmounts every time the shelf is stowed, so its
  // effect re-fired the same .webm download on every reopen.
  // The widget keeps only the manual "Download Again" button.
  React.useEffect(() => {
    if (!stream.downloadUrl || !stream.downloadName) return;
    const anchor = document.createElement('a');
    anchor.href = stream.downloadUrl;
    anchor.download = stream.downloadName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }, [stream.downloadUrl, stream.downloadName]);
  // UI shell stage 3a: the shelf panel's contents are reorganized
  // into tabs — favorites (D-06: pins + recent, the head group) /
  // presets (the classic shelf) / user (user presets). The
  // tab choice is transient UI state; nothing is persisted and no
  // config key is involved.
  const [shelfTab, setShelfTab] = React.useState<'favorites' | 'presets' | 'user'>('favorites');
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
        onClick={onToggleOpen}
        className={`mg-edge mg-shelf-handle ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex h-full w-full flex-col items-center gap-2 py-3 text-white/70 transition-colors hover:text-white`}
        title={t('chrome.openShelf')}
      >
        <ChevronLeft size={14} />
        <Library size={15} />
        <span className="text-[9px] uppercase tracking-[0.2em] [writing-mode:vertical-rl]">Shelf</span>
        {stream.isRecording && (
          <span data-testid="shelf-rec-indicator" className="flex flex-col items-center gap-1.5 text-red-300">
            <Circle size={8} className="fill-red-400 text-red-400 animate-pulse" />
            <span className="font-mono text-[9px] [writing-mode:vertical-rl]">{formatElapsed(stream.elapsed)}</span>
          </span>
        )}
      </button>
    );
  }
  return (
    <div {...fx} style={mgGlassStyle(glossBoost)} className={`mg-edge mg-shelf-panel ${MG_EDGE_PANEL_CLASS} ${mgFadeClass(faded)} flex h-full w-full flex-col`}>
      <div className="flex shrink-0 items-center gap-2 border-b border-white/10 bg-white/[0.02] px-4 py-2.5">
        <Library size={13} className="shrink-0 text-white/50" />
        <span className="min-w-0 text-[11px] font-semibold uppercase leading-[1.3] tracking-[0.14em] text-white/75">{t('chrome.shelfHeading')}</span>
        <span className="flex-1" />
        <a
          href="/catalog/"
          target="_blank"
          rel="noreferrer"
          data-testid="shelf-catalog-link"
          className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-[10px] uppercase tracking-[0.14em] text-white/55 transition-colors hover:bg-white/10 hover:text-white"
          title={t('chrome.catalogTitle')}
        >
          Catalog
          <ExternalLink size={12} />
        </a>
        <button
          type="button"
          data-testid="shelf-close"
          aria-pressed={pinned}
          onClick={onToggleOpen}
          className={`flex items-center justify-center rounded-md p-1.5 text-white/75 transition-colors hover:bg-white/10 hover:text-white ${pinned ? 'bg-white/15 text-white' : ''}`}
          title={pinned ? t('common.unpin') : t('common.pin')}
        >
          <ChevronRight size={15} />
        </button>
      </div>
      <div className="flex shrink-0 items-center gap-1 border-b border-white/10 px-4 py-1.5" role="tablist" aria-label={t('chrome.shelfTabsAria')}>
        {([
          { id: 'favorites', label: t('chrome.shelfFavorites') },
          { id: 'presets', label: t('chrome.shelfPresets') },
          { id: 'user', label: t('chrome.shelfUser') },
        ] as const).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={shelfTab === tab.id}
            data-testid={`shelf-tab-${tab.id}`}
            onClick={() => setShelfTab(tab.id)}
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
      {shelfTab === 'presets' && (
        <div className="shrink-0 px-4 pt-3">
          <ShelfPreviewFrame
            preset={hoverPreview?.type === 'preset' ? hoverPreview.preset : shelfActivePreset}
            note={hoverPreview?.type === 'generated' ? t('chrome.generatedHoverNote') : null}
            noteTitle={hoverPreview?.type === 'generated' ? hoverPreview.entry.name : null}
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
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
      <ControlPanelFooter config={config} isPublicLibrary={isPublicLibrary} onSave={onSave} updateConfig={updateConfig} />
      <CanvasStreamWidget stream={stream} />
    </div>
  );
};

export const ControlPanelFooter: React.FC<{
  config: ParticleConfig;
  isPublicLibrary: boolean;
  onSave: () => void;
  updateConfig: <K extends keyof ParticleConfig>(key: K, value: ParticleConfig[K]) => void;
}> = ({ config, isPublicLibrary, onSave, updateConfig }) => {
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
  return (
  <div className="mg-footer border-t border-white/10 bg-black/30 px-5 py-5 sm:px-6">
    <button
      onClick={onSave}
      data-testid="deck-save"
      disabled={pbrProgress.active}
      className="mg-save-btn flex w-full items-center justify-center gap-2 rounded-lg bg-[#f5f5f5] py-3 text-black transition-colors hover:bg-[#262626] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
    >
      <Download size={16} /> Save Image (High-Res)
    </button>
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] uppercase tracking-[0.18em] text-white/45" data-testid="deck-pbr-aov">
      <span>AOV</span>
      {[['diffuse', 'Diffuse'], ['specular', 'Specular'], ['normal', 'Normal'], ['depth', 'Depth'], ['id', 'ID']].map(([key, label]) => (
        <label key={key} className="flex cursor-pointer items-center gap-1 normal-case tracking-normal text-white/70">
          <input
            type="checkbox"
            data-testid={`deck-pbr-aov-${key}`}
            checked={captureAov.includes(key)}
            onChange={(e) => setCaptureAov((prev) => (e.target.checked ? [...prev, key] : prev.filter((k) => k !== key)))}
          />
          {label}
        </label>
      ))}
    </div>
    {pbrProgress.active && (
      <div className="mt-3 rounded-lg bg-[#171717] px-3 py-2" data-testid="deck-pbr-progress">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-[0.24em] text-white/45">
          <span>{t('chrome.pbrRendering')}</span>
          <span className="font-mono normal-case tracking-normal text-white/70">{pbrProgress.done} / {pbrProgress.total}</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-white/80 transition-all"
            style={{ width: `${pbrProgress.total > 0 ? Math.min(100, (pbrProgress.done / pbrProgress.total) * 100) : 0}%` }}
          />
        </div>
        <button
          type="button"
          data-testid="deck-pbr-cancel"
          onClick={() => window.dispatchEvent(new CustomEvent(PBR_EXPORT_CANCEL_EVENT))}
          className="mt-2 flex items-center justify-center gap-2 rounded-lg border border-white/25 px-4 py-1.5 text-[11px] tracking-wider text-white/80 transition-colors hover:bg-white/10 hover:text-white"
        >
          {t('chrome.pbrCancel')}
        </button>
      </div>
    )}
    {copySupported && (
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          data-testid="deck-copy-png"
          onClick={() => {
            stickyCopyNote(t('chrome.copying'));
            window.dispatchEvent(new CustomEvent('kalokagathia:copy-png'));
          }}
          className="flex items-center justify-center gap-2 rounded-lg border border-white/25 px-4 py-2 text-[11px] tracking-wider text-white/80 transition-colors hover:bg-white/10 hover:text-white"
          title={t('chrome.copyPngTitle')}
        >
          <ClipboardCopy size={14} /> Copy PNG
        </button>
        {copyNote && <span className="text-[10px] tracking-wider text-emerald-300/90">{copyNote}</span>}
      </div>
    )}
    <div className="mg-footer-secondary mt-4 grid gap-3 lg:grid-cols-[1fr_auto] lg:items-center">
      <div className="flex items-center justify-between px-3 py-2 text-[10px] uppercase tracking-[0.24em] text-white/45">
        <span>Transparent BG</span>
        <button
          onClick={() => updateConfig('exportTransparent', !config.exportTransparent)}
          disabled={isPublicLibrary}
          className={`relative h-5 w-9 rounded-full transition-colors ${config.exportTransparent ? 'bg-white' : 'bg-white/20'} disabled:cursor-not-allowed disabled:opacity-30`}
        >
          <div className={`absolute top-0.5 h-4 w-4 rounded-full bg-black transition-all ${config.exportTransparent ? 'left-[18px]' : 'left-0.5'}`} />
        </button>
      </div>
      <div className="flex items-center justify-between px-3 py-2 text-[10px] uppercase tracking-[0.24em] text-white/45 lg:justify-end lg:gap-4">
        <span>Resolution</span>
        <div className="flex gap-3 font-mono">
          <button disabled={isPublicLibrary} onClick={() => updateConfig('exportScale', 1)} className={`${config.exportScale === 1 ? 'text-white underline' : ''} disabled:no-underline disabled:opacity-30`}>1x</button>
          <button disabled={isPublicLibrary} onClick={() => updateConfig('exportScale', 2)} className={`${config.exportScale === 2 ? 'text-white underline' : ''} disabled:no-underline disabled:opacity-30`}>2x</button>
          <button disabled={isPublicLibrary} onClick={() => updateConfig('exportScale', 4)} className={`${config.exportScale === 4 ? 'text-white underline' : ''} disabled:no-underline disabled:opacity-30`}>4x</button>
          <button disabled={isPublicLibrary} onClick={() => updateConfig('exportScale', 8)} className={`${config.exportScale === 8 ? 'text-white underline' : ''} disabled:no-underline disabled:opacity-30`}>8x</button>
        </div>
      </div>
    </div>
    <div className="mg-footer-secondary mt-3 grid gap-3 sm:grid-cols-2">
      <div className="flex items-center justify-between gap-3 px-3 py-2 text-[10px] uppercase tracking-[0.24em] text-white/45">
        <span>Format</span>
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
      <div className="flex items-center justify-between gap-3 px-3 py-2 text-[10px] uppercase tracking-[0.24em] text-white/45">
        <span>Aspect</span>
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
              {preset === 'original' ? 'Original' : preset}
            </option>
          ))}
        </select>
      </div>
    </div>
    <div className="mt-4 text-center">
      <a
        href={NOTE_GUIDE_URL}
        target="_blank"
        rel="noreferrer"
        className="text-[10px] tracking-wider text-white/45 underline decoration-white/25 underline-offset-4 transition-colors hover:text-white"
      >
        {t('chrome.noteGuide')}
      </a>
    </div>
  </div>
  );
};
