import React from 'react';
import { flushSync } from 'react-dom';
import {
  ControlPanelFooter,
  ControlPanelRail,
  ControlPanelShelf,
  ControlPanelTopBar,
  ControlPanelTransportBar,
  EdgeCloseButton,
  EdgePinButton,
  MG_EDGE_PANEL_CLASS,
  getTabTier,
  getTabsForTier,
  mgFadeClass,
  mgGlassStyle,
  type EdgeFxProps,
  type PanelTier,
} from './controlPanelChrome';
import { buildPlaySectionReveal } from './controlPanelPlayTab';
import { playSectionPinsSheet } from './controlPanelPlayTab';
import { ControlPanelContent, DECK_MODE_STORAGE_KEY, loadDeckMode, type DeckMode } from './controlPanelTabs';
import { CommandPalette, type PaletteCommand } from './CommandPalette';
import { ControlPanelProps } from './controlPanelTypes';
import type { ShellEdgeState, ShellHoverEdge } from './AppRootLayout';
import { useControlPanelState } from './useControlPanelState';
import { NodeGraphWindowHostContext, useNodeGraphWindowHost } from './useNodeGraphWindowHost';
import { toggleFullscreen } from '../lib/platformFeatures';
import { encodeConfigPayload } from '../lib/shareLink';
import { getUserParameters } from '../lib/userParameters';
import { filterGpgpuGroupsForLink, parseGpgpuGroups, serializeGpgpuGroups } from '../lib/gpgpuGroups';
import { buildEmbedSnippet } from '../lib/embedMode';
import { buildStreamUrl } from '../lib/streamMode';
import { normalizeConfig } from '../lib/appStateConfig';
import type { ParticleConfig } from '../types';
import { recordRecentItem } from '../lib/recentItems';
import { publishHud } from '../lib/hudState';
import { MACRO_DEFINITIONS, buildMacroPatch } from '../lib/macroControls';
import { pickSceneCanvas } from '../lib/sceneCanvasPick';
import { ControlPanelSettingsPage } from './controlPanelSettingsPage';
import type { ControlPanelTab } from './controlPanelParts';
import { PARAMETER_CATALOG, type ParameterCatalogEntry } from '../lib/parameterCatalog';
import {
  fontStackFor,
  loadUiFont,
  loadUiLanguage,
  loadUiMonochrome,
  loadUiVisualDensity,
  monochromeFilterFor,
  saveUiFont,
  saveUiLanguage,
  saveUiMonochrome,
  saveUiVisualDensity,
  type UiFontId,
  type UiLanguage,
  type UiMonochrome,
  type UiVisualDensity,
} from '../lib/uiAppearance';
import { setUiLanguageNow, t as tShell } from '../lib/i18n';
import { OPEN_SETTINGS_EVENT, type OpenSettingsEventDetail } from './transportStream';
import { shouldRaiseEdgeOnFocus, useFocusHandoff } from '../lib/edgeFocus';
import {
  nextSheetHeightVh,
  nextTabIndex,
  shouldMoveFocusIntoOpenedPanel,
  shouldReleaseEdgeOnBlur,
  singleKeyShortcutsEnabled,
  spaceBelongsToTarget,
  isTextEntryTarget,
} from '../lib/a11yShell';
import {
  loadWorkspaces,
  saveWorkspaces,
  sanitizeWorkspaceConfig,
  type WorkspaceDictionary,
  type WorkspaceEntry,
} from '../lib/workspaces';

/**
 * Four-edge layout (2026-11-13): persisted collapse state for the
 * independently collapsible edges (top header, left rail, right shelf).
 * The detail sheet's open state stays App-owned (isOpen), as before.
 * Defaults: header + rail open; the shelf starts open on wide screens
 * (≥1024px, where it costs little canvas) and closed on narrow ones.
 *
 * UI shell stage 1 (2026-11-30): the state itself moved up to
 * AppRootLayout, which owns the root grid tracks the edges drive.
 * ControlPanel receives the state and the toggle through the `shell`
 * prop (see ControlPanelShellProps below).
 *
 * UI shell stage 2 (2026-12-01, prototype): the edges open on hover
 * and can be pinned open; the default is all-closed and the stage-1
 * kalokagathia.edges.v1 key is no longer read (branch-1 decision
 * (i)). Pin state persists in kalokagathia.edgePins.v1, owned by
 * AppRootLayout like the rest of the shell state. UI prototype stage 4 /
 * item 5: one store for all pins, sheet included (lib/shellPinStore.ts,
 * kalokagathia.edgePins.v2).
 */

/**
 * Detail-sheet height (2026-11-13 addendum): the sheet's default height is
 * a CSS default (30dvh desktop / 45dvh mobile, styles.css --mg-sheet-h).
 * Dragging the sheet's top-edge grab handle stores a user-chosen height
 * (dvh, clamped 18–50) in this small settings key; double-clicking the
 * handle clears the key and returns to the CSS default. Not an IndexedDB
 * payload key. UI shell stage 1: the value itself is owned by
 * AppRootLayout (it sizes the sheet's grid track) and arrives via the
 * shell prop; the drag handlers below still clamp and persist it here,
 * with the same key and format as before.
 */
const SHEET_HEIGHT_STORAGE_KEY = 'kalokagathia.sheetHeight.v1';
const SHEET_HEIGHT_MIN_VH = 18;
const SHEET_HEIGHT_MAX_VH = 50;
// REVIEW2 S5/C-1: a NaN input (from a 0-height viewport division)
// must never reach the sheet-height state — the bare Math.min/
// Math.max pair passes NaN straight through, and the value then
// propagates to the CSS variable and localStorage. Finite inputs
// clamp exactly as before, and the infinities keep the bare pair's
// own mapping (+Infinity to the max, -Infinity to the min — those
// inputs were never defective); only NaN, the one input with no
// direction, falls back to the CSS default height (30dvh).
const clampSheetHeight = (vh: number) => (Number.isFinite(vh)
  ? Math.min(SHEET_HEIGHT_MAX_VH, Math.max(SHEET_HEIGHT_MIN_VH, vh))
  : (vh > 0 ? SHEET_HEIGHT_MAX_VH : vh < 0 ? SHEET_HEIGHT_MIN_VH : 30));

// REVIEW2 S5/B-11: hover-driven deck opacity only makes sense on a
// device with a real hover-capable pointer. On touch-primary devices
// a tap synthesizes pointer/mouse events whose matching leave never
// arrives, which used to pin the deck opaque for the whole session.
const hoverCapable = (): boolean => typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(hover: hover)').matches;

/**
 * Phase 2: run a deck content update (tab / tier switch) inside a View
 * Transition when the browser supports it. The root (including the
 * WebGL canvas) swaps instantly and is never cross-faded. Falls back to
 * a plain update where startViewTransition is unavailable (older
 * Safari/Firefox) and for prefers-reduced-motion users.
 * UI shell stage 1: layout-affecting open/close (edge toggles, sheet
 * open/close) deliberately does NOT go through here any more — the
 * stage-1 grid tracks animate those instead.
 */
const runDeckTransition = (update: () => void) => {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  const reduceMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (typeof doc.startViewTransition === 'function' && !reduceMotion) {
    doc.startViewTransition(() => {
      flushSync(update);
    });
  } else {
    update();
  }
};

/**
 * UI shell stage 1: layout state owned by AppRootLayout and handed to
 * the deck. `edges` / `onToggleEdge` replace the local edges state;
 * `sheetHeightVh` / `onSheetHeightVhChange` replace the local sheet
 * height state (a React.Dispatch so the drag handlers can keep using
 * updater functions); `onSheetDragActiveChange` lets the layout root
 * suspend the grid track transition while the sheet height is dragged.
 *
 * UI shell stage 2 (prototype): `edges` is now the EFFECTIVE open
 * state (pinned OR hovered) computed by the root. The deck reports
 * per-edge hover through `onEdgeHoverChange` (the root applies the
 * 320ms delayed close), toggles pins through `onTogglePin`, and reads
 * `pinnedEdges` to mark the pin toggles. The bottom sheet's pin stays
 * the App-owned isOpen. BOTTOMBAR-STOW: `transportOpen` is the
 * transport bar's effective open state (hovered on desktop, forced
 * open below the desktop width), computed by the root; the stage-2
 * sheet peek on bottom hover is gone, so the sheet renders only
 * while isOpen.
 */
export interface ControlPanelShellProps {
  edges: ShellEdgeState;
  pinnedEdges: ShellEdgeState;
  onTogglePin: (key: keyof ShellEdgeState) => void;
  onEdgeHoverChange: (edge: ShellHoverEdge, hovering: boolean) => void;
  /** UI prototype stage 1 / A + K: open / close an edge independently
   *  of its pin. Desktop: transient open (folds when the pointer goes
   *  back to the canvas); close also releases the pin. ≤640px: the
   *  stage-1 click semantics (pin / isOpen).
   *  UI prototype stage 4 / item 2: `origin` marks where a sheet open
   *  came from; a keyboard-origin sheet is not auto-folded. Omitted =
   *  inferred by the root from the latest keydown / pointerdown. */
  onOpenEdge: (edge: ShellHoverEdge, origin?: 'keyboard' | 'pointer') => void;
  onCloseEdge: (edge: ShellHoverEdge) => void;
  /** UI prototype stage 1 / A: the sheet's effective open state
   *  (pinned isOpen OR hovered / transiently opened). */
  sheetOpen: boolean;
  /** UI prototype stage 1 / D: whether the header's second row shows. */
  headerRow2: boolean;
  /** UI shell stage 3c: the top panel (camera / background groups)
   *  under the always bar; owned by AppRootLayout because it sizes
   *  the top grid track. */
  topPanelOpen: boolean;
  onToggleTopPanel: () => void;
  transportOpen: boolean;
  /** COMMAND-PALETTE-TRACK: the command palette's open state and
   *  its visible-result count, owned by AppRootLayout because they
   *  size the palette grid track; the deck wires them through to
   *  CommandPalette unchanged. */
  paletteOpen: boolean;
  onPaletteOpenChange: (open: boolean) => void;
  onPaletteVisibleCountChange: (count: number) => void;
  /** SETTINGS-PAGE-TRACK: the settings page's open state, owned by
   *  AppRootLayout because at ≥641px it sizes the settings grid
   *  track (the page is a track surface there, not an overlay). */
  settingsOpen: boolean;
  onSettingsOpenChange: (open: boolean) => void;
  sheetHeightVh: number | null;
  onSheetHeightVhChange: React.Dispatch<React.SetStateAction<number | null>>;
  onSheetDragActiveChange: (active: boolean) => void;
  /** STREAM-RELOCATE-TO-BAND (#310): the shell no longer carries
   *  a renderer ref. The canvas recorder is owned by
   *  TransportStreamHost (mounted by AppRootLayout itself), so
   *  the STREAM-WIDGET-SHELF (2026-12-10) hand-down through this
   *  props path is retired. No config key is involved. */
  /** UI prototype stage 2 / I: the sheet's content-fitted height in
   *  px (desktop, no user-dragged height). The root caps it at the
   *  former fixed default (30dvh), so the sheet only ever shrinks to
   *  its content; null = not measured (falls back to 30dvh).
   *  (settingsOpen / onSettingsOpenChange are declared above —
   *  SETTINGS-PAGE-TRACK.) */
  onSheetAutoHeightChange: (px: number | null) => void;
}

export const ControlPanel: React.FC<ControlPanelProps & { shell: ControlPanelShellProps }> = (props) => {
  // Four-edge layout (2026-11-13): the deck chrome is split across the
  // four screen edges (top header, left rail, right preset shelf, bottom
  // transport bar + detail sheet) and the centre is canvas-only. isOpen
  // (App-owned) is the detail sheet's expanded state. The Basic/Pro deck
  // mode is lifted here so the top header can switch it at any time —
  // same state, same localStorage key ControlPanelContent has always
  // used. UI shell stage 1: the edge collapse state and the sheet
  // height are owned by AppRootLayout (they drive the root grid
  // tracks) and arrive via the shell prop. UI shell stage 2: `edges`
  // is the effective open state (pinned OR hovered); the deck reports
  // hover and pin toggles back through the same prop.
  const edges = props.shell.edges;
  const togglePin = props.shell.onTogglePin;
  // UI prototype stage 1 / A: every command that used to pin the sheet
  // open (setIsOpen(true)) now opens it transiently through the root;
  // the pin itself is the sheet's own pin button. The ref keeps
  // callbacks with empty dependency lists current.
  // Unit #484 (H-3) exception: opening a work-surface section from
  // the shelf Home field pins the sheet (handleOpenHomeSection calls
  // setIsOpen(true) right after the reveal). Those sections are where
  // the work continues, so a sheet that folds when the pointer leaves
  // for the canvas would strand it mid-task; the two read-only
  // sections (Clean Output, History) stay transient. Unpinning still
  // belongs to the sheet's own pin button, as everywhere else.
  const openSheet = React.useCallback((origin?: 'keyboard' | 'pointer') => props.shell.onOpenEdge('sheet', origin), [props.shell.onOpenEdge]);
  const closeSheet = React.useCallback(() => props.shell.onCloseEdge('sheet'), [props.shell.onCloseEdge]);
  const openSheetRef = React.useRef(openSheet);
  openSheetRef.current = openSheet;
  const sheetOpen = props.shell.sheetOpen;
  // Detail-sheet height override (null = CSS default 30dvh / 45dvh).
  const sheetHeightVh = props.shell.sheetHeightVh;
  const setSheetHeightVh = props.shell.onSheetHeightVhChange;
  const sheetDragRef = React.useRef<{ startY: number; startVh: number; currentVh: number | null } | null>(null);
  const handleSheetResizeStart = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const panel = event.currentTarget.closest('.mg-sheet-panel');
    // REVIEW2 S5/C-1: guard the division — in a 0-height viewport
    // (hidden iframe, extreme resize) it yields NaN/Infinity.
    const measured = panel && window.innerHeight > 0
      ? (panel.getBoundingClientRect().height / window.innerHeight) * 100
      : null;
    sheetDragRef.current = {
      startY: event.clientY,
      startVh: clampSheetHeight(sheetHeightVh ?? measured ?? 30),
      // REVIEW2-S5-CLEANUP (C-3): the value the drag has pushed
      // to state so far (the pre-drag state until the first
      // move). handleSheetResizeEnd persists this value — the
      // write lives in the handler, not in a state updater.
      currentVh: sheetHeightVh,
    };
    // Stage 1: the layout root suspends the grid track transition while
    // dragging, so the sheet track follows the pointer instantly.
    props.shell.onSheetDragActiveChange(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* capture unsupported — move/up on the handle still work nearby */
    }
  }, [sheetHeightVh]);
  const handleSheetResizeMove = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = sheetDragRef.current;
    if (!drag) return;
    // REVIEW2 S5/C-1: same 0-height guard as the drag start — a single
    // move in a 0-height viewport would poison the stored height.
    if (!(window.innerHeight > 0)) return;
    const deltaVh = ((drag.startY - event.clientY) / window.innerHeight) * 100;
    const nextVh = clampSheetHeight(drag.startVh + deltaVh);
    drag.currentVh = nextVh;
    setSheetHeightVh(nextVh);
  }, []);
  const handleSheetResizeEnd = React.useCallback(() => {
    const drag = sheetDragRef.current;
    if (!drag) return;
    sheetDragRef.current = null;
    props.shell.onSheetDragActiveChange(false);
    // REVIEW2-S5-CLEANUP (C-3): the persisted value is the last
    // one the move handler pushed to state, tracked on the drag
    // ref — the write itself happens here in the handler, not
    // inside a state updater (updaters must stay pure;
    // StrictMode may evaluate them more than once).
    // REVIEW2 S5/C-1: never persist a non-finite height ("NaN" in
    // storage would be dropped on load, but the live session's CSS
    // variable is already broken by then).
    if (drag.currentVh != null && Number.isFinite(drag.currentVh)) {
      try {
        localStorage.setItem(SHEET_HEIGHT_STORAGE_KEY, String(Math.round(drag.currentVh * 10) / 10));
      } catch {
        /* storage unavailable */
      }
    }
  }, []);
  const handleSheetResizeReset = React.useCallback(() => {
    sheetDragRef.current = null;
    props.shell.onSheetDragActiveChange(false);
    setSheetHeightVh(null);
    try {
      localStorage.removeItem(SHEET_HEIGHT_STORAGE_KEY);
    } catch {
      /* storage unavailable */
    }
  }, []);
  // R6 F-12: keyboard resize for the separator (arrows ±1vh, Shift ±5vh,
  // Home / End = min / max, Enter / Delete = back to the default).
  const handleSheetResizeKey = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === 'Delete') {
      event.preventDefault();
      handleSheetResizeReset();
      return;
    }
    const panel = event.currentTarget.closest('.mg-sheet-panel');
    const measured = panel && window.innerHeight > 0
      ? (panel.getBoundingClientRect().height / window.innerHeight) * 100
      : 30;
    const next = nextSheetHeightVh(
      event.key,
      event.shiftKey,
      clampSheetHeight(sheetHeightVh ?? measured),
      SHEET_HEIGHT_MIN_VH,
      SHEET_HEIGHT_MAX_VH,
    );
    if (next === null) return;
    event.preventDefault();
    setSheetHeightVh(next);
    try {
      localStorage.setItem(SHEET_HEIGHT_STORAGE_KEY, String(next));
    } catch {
      /* storage unavailable */
    }
  }, [sheetHeightVh, handleSheetResizeReset, setSheetHeightVh]);
  // R6 F-07: arrow / Home / End navigation across the sheet's tabs
  // (automatic activation — focusing a tab selects it).
  const handleSheetTablistKey = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const from = tabs.indexOf(event.target as HTMLButtonElement);
    if (from < 0) return;
    const to = nextTabIndex(event.key, from, tabs.length);
    if (to === null) return;
    event.preventDefault();
    tabs[to].focus();
    tabs[to].click();
  }, []);
  const [deckMode, setDeckMode] = React.useState<DeckMode>(loadDeckMode);
  const chooseDeckMode = React.useCallback((mode: DeckMode) => {
    setDeckMode(mode);
    try {
      localStorage.setItem(DECK_MODE_STORAGE_KEY, mode);
    } catch {
      /* storage unavailable */
    }
  }, []);

  // REVIEW2 S5/E-1: the deck is fully opaque only while hovered or
  // focused (deckActive below); the initial value is false so a first
  // visit does not boot with the panels fully opaque before any hover.
  // The other three edges' stowed defaults were already integrated;
  // this initial value was the remaining piece.
  const [deckHover, setDeckHover] = React.useState(false);
  const [deckFocus, setDeckFocus] = React.useState(false);
  // Gloss auto-adjust (idea 6): sample the scene behind the deck and deepen the
  // glass tint on bright scenes so text stays readable; dark scenes keep v7 gloss.
  const [glossBoost, setGlossBoost] = React.useState(0);
  React.useEffect(() => {
    let cancelled = false;
    // REVIEW2-S5-CLEANUP (E-6): the sampling frame is owned
    // here and cancelled on cleanup — the cancelled flag alone
    // let one last frame draw after unmount.
    let rafId: number | null = null;
    const sample = () => {
      try {
        // U1 finding 17: skip while the tab is hidden (nothing visible to
        // adapt to) and sample the largest canvas, not just the first.
        if (typeof document.hidden === 'boolean' && document.hidden) return;
        const canvas = pickSceneCanvas(document.querySelectorAll('canvas'));
        if (!canvas || canvas.width === 0) return;
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (cancelled) return;
          try {
            const c2 = document.createElement('canvas');
            c2.width = 8;
            c2.height = 8;
            const ctx = c2.getContext('2d');
            if (!ctx) return;
            const w = canvas.width;
            const h = canvas.height;
            // The deck overlays the bottom edge now: sample the bottom band.
            ctx.drawImage(canvas, 0, h * 0.78, w, h * 0.22, 0, 0, 8, 8);
            const data = ctx.getImageData(0, 0, 8, 8).data;
            let sum = 0;
            for (let i = 0; i < data.length; i += 4) {
              sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
            }
            const lum = sum / 64;
            const boost = Math.max(0, Math.min(1, (lum - 0.35) / 0.5));
            const stepped = Math.round(boost * 20) / 20;
            setGlossBoost((prev) => (Math.abs(prev - stepped) >= 0.05 ? stepped : prev));
          } catch {
            /* sampling unavailable */
          }
        });
      } catch {
        /* ignore */
      }
    };
    sample();
    const id = window.setInterval(sample, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      if (rafId != null) cancelAnimationFrame(rafId);
    };
  }, []);
  const deckActive = deckHover || deckFocus;
  const {
    config,
    contactAmount,
    libraryScope,
    setConfig,
    isOpen,
    setIsOpen,
  } = props;
  const isPublicLibrary = libraryScope === 'public';
  const {
    activeTab,
    applyPerformancePreset,
    applyConfigPatch,
    applyScreenFxPreset,
    audioActionLabel,
    draggingSequenceItemId,
    dropTargetSequenceItemId,
    editingPresetId,
    editingPresetName,
    formatPresetDate,
    handleCreatePreset,
    handleLibraryFileChange,
    handleSequenceDragEnd,
    handleSequenceDragOver,
    handleSequenceDragStart,
    handleSequenceDrop,
    handleStartRename,
    handleSubmitRename,
    libraryImportMode,
    libraryInputRef,
    lockedPanelClass,
    panelTier,
    presetName,
    setActiveTab,
    setPanelTier,
    setEditingPresetId,
    setEditingPresetName,
    setLibraryImportMode,
    setPresetName,
    stampScriptBakeOutputHash,
    updateConfig,
    updateLayer1Array,
    updateLayerArray,
    updateMotionArray,
    updatePositionArray,
  } = useControlPanelState({
    audioSourceMode: props.audioSourceMode,
    config,
    isAudioActive: props.isAudioActive,
    isPublicLibrary,
    onCreatePreset: props.onCreatePreset,
    onImportLibrary: props.onImportLibrary,
    onRenamePreset: props.onRenamePreset,
    onReorderSequenceItem: props.onReorderSequenceItem,
    layerLockState: props.layerLockState,
    setConfig,
  });

  // Unit U3: host side of the node graph's separate window.
  // Kept here (not in the Play tab) so the bridge survives
  // tab switches and a folded sheet while the window is open.
  const nodeGraphWindowHost = useNodeGraphWindowHost({
    config,
    isPublicLibrary,
    updateConfig,
    updateMotionArray,
  });

  const selectTier = (tier: PanelTier) => {
    setPanelTier(tier);
    if (!getTabsForTier(tier).some((tab) => tab.id === activeTab)) {
      setActiveTab('play');
    }
  };

  const handleSelectTier = (tier: PanelTier) => {
    runDeckTransition(() => selectTier(tier));
  };

  // UI prototype stage 3 / H (EXPORT-TAB-RELOCATE, #311): the
  // sheet's Export tab. A view switch local to the sheet (transient
  // UI state; no config key, nothing persisted, ControlPanelTab
  // unchanged): while it is on, the sheet shows the export cluster
  // (ControlPanelFooter) instead of the active tab's sections.
  // Selecting any regular tab — from the strip, the palette or a
  // reveal — returns to the sections.
  const [sheetExportView, setSheetExportView] = React.useState(false);

  const jumpToTab = (tab: typeof activeTab) => {
    setSheetExportView(false);
    const needed = getTabTier(tab);
    const rank = { play: 0, design: 1, lab: 2 } as const;
    if (rank[needed] > rank[panelTier]) {
      setPanelTier(needed);
    }
    setActiveTab(tab);
  };

  const handleJumpToTab = (tab: typeof activeTab) => {
    runDeckTransition(() => jumpToTab(tab));
  };

  /* Stage 5: keep the ref pointed at the current render's jumpToTab
   * (see the declaration near the settings-page state above). */
  /* jumpToTab is defined further down this component; the stage-5
   * callbacks reach it through this always-current ref instead of
   * capturing a stale render's closure. */
  const jumpToTabRef = React.useRef<((tab: ControlPanelTab) => void) | null>(null);
  jumpToTabRef.current = jumpToTab;

  /* UI shell stage 5 (2026-12-02, prototype): the settings page
   * (index surface) and everything it needs from here.
   *
   * - The changed-vs-baseline keys are computed HERE (lifted from
   *   ControlPanelContent, identical logic) and passed to both the
   *   panel content and the settings page: one source, no double
   *   management (D-06 idea 3). The panel keeps its own computation
   *   only as a fallback when the prop is absent.
   * - Appearance (font / monochrome / language / visual density) is
   *   display-only state in localStorage (lib/uiAppearance); the
   *   font stack and the monochrome filter apply to the deck root
   *   only — the canvas is never filtered (D-09 §2).
   * - Workspaces (lib/workspaces) snapshot UI state + config;
   *   applying writes through the same setConfig + normalizeConfig
   *   path as every other restore. */
  // SETTINGS-PAGE-TRACK: the open state itself is owned by
  // AppRootLayout and arrives through the shell prop (at ≥641px the
  // page takes a grid track, so the layout root sizes it); the
  // setters below keep their stage-5 call sites unchanged.
  // (UI prototype stage 2 / E: the same move seen from the deck
  // side — every existing opener below keeps calling
  // setSettingsOpen.)
  const settingsOpen = props.shell.settingsOpen;
  const setSettingsOpen = props.shell.onSettingsOpenChange;
  // U2: open the settings page at a row from outside the deck (the
  // transport band's stream-settings link dispatches
  // OPEN_SETTINGS_EVENT; same window-event pattern as open-palette).
  const [settingsJump, setSettingsJump] = React.useState<{ anchor: string; nonce: number } | null>(null);
  React.useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const detail = (event as CustomEvent<OpenSettingsEventDetail>).detail;
      if (detail?.anchor) setSettingsJump({ anchor: detail.anchor, nonce: Date.now() });
      setSettingsOpen(true);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
  }, [setSettingsOpen]);
  // A jump request belongs to one opening: once the page closes (by
  // any path), an ordinary reopen starts at its default pane again.
  React.useEffect(() => {
    if (!settingsOpen) setSettingsJump(null);
  }, [settingsOpen]);
  const baselineRef = React.useRef<{ id: string | null; snap: Record<string, unknown> } | null>(null);
  const baselineTransRef = React.useRef(false);
  // U1 finding 8: the baseline lives in a ref (written in an effect), so
  // changedKeys — memoised on [config] — kept comparing against the OLD
  // baseline after a preset switch until the next config change. The
  // version bumps whenever the baseline is replaced and joins the memo
  // dependencies. The bump cannot loop: the replace condition is false
  // on the re-run (id now matches, transition flag already recorded).
  const [baselineVersion, setBaselineVersion] = React.useState(0);
  React.useEffect(() => {
    const wasTransitioning = baselineTransRef.current;
    baselineTransRef.current = props.isPresetTransitioning;
    const base = baselineRef.current;
    if (
      (!base || base.id !== props.activePresetId || (wasTransitioning && !props.isPresetTransitioning)) &&
      !props.isPresetTransitioning
    ) {
      baselineRef.current = {
        id: props.activePresetId,
        snap: { ...(config as unknown as Record<string, unknown>) },
      };
      setBaselineVersion((v) => v + 1);
    }
  }, [props.activePresetId, config, props.isPresetTransitioning]);
  const changedKeys = React.useMemo(() => {
    const base = baselineRef.current;
    if (!base) return [] as string[];
    const cfg = config as unknown as Record<string, unknown>;
    return PARAMETER_CATALOG.filter((e) => cfg[e.key] !== base.snap[e.key]).map((e) => e.key);
  }, [config, baselineVersion]);

  const [uiFont, setUiFontState] = React.useState<UiFontId | null>(() => loadUiFont());
  const [uiMonochrome, setUiMonochromeState] = React.useState<UiMonochrome>(() => loadUiMonochrome());
  const [uiLanguage, setUiLanguageState] = React.useState<UiLanguage>(() => loadUiLanguage());
  const [uiDensity, setUiDensityState] = React.useState<UiVisualDensity>(() => loadUiVisualDensity());
  const changeUiFont = React.useCallback((font: UiFontId) => {
    setUiFontState(font);
    saveUiFont(font);
  }, []);
  const changeUiMonochrome = React.useCallback((mode: UiMonochrome) => {
    setUiMonochromeState(mode);
    saveUiMonochrome(mode);
  }, []);
  const changeUiLanguage = React.useCallback((language: UiLanguage) => {
    setUiLanguageState(language);
    saveUiLanguage(language);
    // Stage 7: push the choice into the reactive dictionary store so
    // every subscribed surface re-renders in the new language in
    // place — no reload, no scene remount.
    setUiLanguageNow(language);
  }, []);

  // Stage 7: keep the document language in step (screen readers,
  // browser UI, and any locale-sensitive defaults follow it).
  React.useEffect(() => {
    document.documentElement.lang = uiLanguage === 'ja' ? 'ja' : 'en';
  }, [uiLanguage]);
  const changeUiDensity = React.useCallback((density: UiVisualDensity) => {
    setUiDensityState(density);
    saveUiVisualDensity(density);
  }, []);

  const [workspaceDict, setWorkspaceDict] = React.useState<WorkspaceDictionary>(() => loadWorkspaces());
  const persistWorkspaces = React.useCallback((next: WorkspaceDictionary) => {
    setWorkspaceDict(next);
    saveWorkspaces(next);
  }, []);
  const handleSaveWorkspace = React.useCallback(
    (name: string) => {
      const entry: WorkspaceEntry = {
        savedAt: new Date().toISOString(),
        ui: {
          deckMode,
          edgePins: { ...props.shell.pinnedEdges },
          sheetHeightVh,
          activeTab,
        },
        config: JSON.parse(JSON.stringify(config)) as ParticleConfig,
      };
      persistWorkspaces({
        ...workspaceDict,
        current: name,
        items: { ...workspaceDict.items, [name]: entry },
      });
    },
    [config, deckMode, props.shell.pinnedEdges, sheetHeightVh, activeTab, workspaceDict, persistWorkspaces],
  );
  const handleApplyWorkspace = React.useCallback(
    (name: string): string[] => {
      const entry = workspaceDict.items[name];
      if (!entry) return [];
      const { config: cleanConfig, skippedKeys } = sanitizeWorkspaceConfig(entry.config);
      setConfig(normalizeConfig(cleanConfig));
      chooseDeckMode(entry.ui.deckMode);
      (Object.keys(entry.ui.edgePins) as (keyof ShellEdgeState)[]).forEach((edge) => {
        if (props.shell.pinnedEdges[edge] !== entry.ui.edgePins[edge]) togglePin(edge);
      });
      setSheetHeightVh(entry.ui.sheetHeightVh);
      try {
        if (entry.ui.sheetHeightVh == null) window.localStorage.removeItem(SHEET_HEIGHT_STORAGE_KEY);
        else window.localStorage.setItem(SHEET_HEIGHT_STORAGE_KEY, String(Math.round(entry.ui.sheetHeightVh * 10) / 10));
      } catch {
        /* storage unavailable */
      }
      const validTabs = getTabsForTier('lab').map((t) => t.id);
      if ((validTabs as string[]).includes(entry.ui.activeTab)) {
        props.shell.onOpenEdge('sheet');
        jumpToTabRef.current?.(entry.ui.activeTab as ControlPanelTab);
      }
      persistWorkspaces({ ...workspaceDict, current: name });
      return skippedKeys;
    },
    // jumpToTab is defined below in this component; it is only
    // called from inside the callback body (after first render),
    // so it is intentionally not a dependency here.
    [workspaceDict, persistWorkspaces, setConfig, chooseDeckMode, props.shell.pinnedEdges, togglePin],
  );
  const handleDeleteWorkspace = React.useCallback(
    (name: string) => {
      const items = { ...workspaceDict.items };
      delete items[name];
      persistWorkspaces({
        ...workspaceDict,
        current: workspaceDict.current === name ? null : workspaceDict.current,
        items,
      });
    },
    [workspaceDict, persistWorkspaces],
  );
  const handleClearPins = React.useCallback(() => {
    (Object.keys(props.shell.pinnedEdges) as (keyof ShellEdgeState)[]).forEach((edge) => {
      if (props.shell.pinnedEdges[edge]) togglePin(edge);
    });
  }, [props.shell.pinnedEdges, togglePin]);

  /* Reveal from the settings page goes through the exact same path
   * CommandPalette uses (open sheet, jump tab, pending reveal +
   * event), so there is one reveal mechanism, not two. */
  const dispatchReveal = React.useCallback(
    (detail: { key?: string; tab: ControlPanelTab; label: string }) => {
      setSettingsOpen(false);
      openSheetRef.current();
      jumpToTabRef.current?.(detail.tab);
      (window as unknown as Record<string, unknown>).__mgPendingReveal = { ...detail, at: Date.now() };
      window.dispatchEvent(new CustomEvent('kalokagathia:reveal-setting', { detail }));
    },
    // jumpToTab: see the note on handleApplyWorkspace above.
    [],
  );
  const handleSettingsRevealEntry = React.useCallback(
    (entry: ParameterCatalogEntry) => {
      dispatchReveal({ key: entry.key as string, tab: entry.tab, label: entry.label });
    },
    [dispatchReveal],
  );
  const handleSettingsRevealKey = React.useCallback(
    (key: string, tab: ControlPanelTab, label: string) => {
      dispatchReveal({ key, tab, label });
    },
    [dispatchReveal],
  );
  const handleSettingsRevealSection = React.useCallback(
    (tab: ControlPanelTab, label: string) => {
      dispatchReveal({ tab, label });
    },
    [dispatchReveal],
  );
  /* Unit #483 (H-2): the shelf Home field's section rows report
   * their section id here; the reveal detail is assembled from the
   * shared Play section list (controlPanelPlayTab) and fired on the
   * same single dispatchReveal path as every other reveal. Unit
   * #485 (H-4): an accepted open is also recorded as a section
   * recent — the label is the heading text resolved at record
   * time, exactly the detail's label. The recording lives here,
   * not in dispatchReveal, so settings-search / palette reveals
   * and rail tab switches never record. */
  const handleOpenHomeSection = React.useCallback(
    (sectionId: string) => {
      const detail = buildPlaySectionReveal(sectionId);
      if (detail) recordRecentItem({ kind: 'section', id: sectionId, label: detail.label });
      if (detail) dispatchReveal(detail);
      // Unit #484 (H-3): a work-surface section pins the sheet in
      // the same handling, right after the reveal fires; the
      // descriptor list carries the per-section line. setIsOpen is
      // the stable App-owned useState setter, so it needs no
      // dependency entry here.
      if (detail && playSectionPinsSheet(sectionId)) setIsOpen(true);
    },
    [dispatchReveal],
  );

  const activePresetName = props.presets.find((preset) => preset.id === props.activePresetId)?.name ?? null;

  // UI shell stage 3a / D-06 idea 2: preset loads are recorded into
  // the shared recent-items list (the automatic half of よく使う).
  // The wrappers keep every load path (shelf, palette, sheet
  // sections, [ ] keys) recording identically; the underlying App
  // handlers are untouched.
  const handleLoadPresetRecorded = React.useCallback((presetId: string) => {
    const preset = props.presets.find((entry) => entry.id === presetId);
    recordRecentItem({ kind: 'preset', id: presetId, label: preset?.name ?? presetId });
    // UI shell stage 4: the preset-switch notification (the shell
    // prototype's toast). Published on the same wrapper every load
    // path funnels through, so shelf / palette / [ ] keys all
    // notify identically. Display-only; the load itself is below.
    publishHud({ kind: 'preset', label: tShell('chrome.presetHudLabel'), value: preset?.name ?? presetId });
    props.onLoadPreset(presetId);
  }, [props.presets, props.onLoadPreset]);
  const handleLoadGeneratedPresetRecorded = React.useCallback(async (presetId: string): Promise<boolean> => {
    if (!props.onLoadGeneratedPreset) return false;
    const ok = await props.onLoadGeneratedPreset(presetId);
    if (ok) {
      recordRecentItem({ kind: 'generated', id: presetId, label: presetId });
      publishHud({ kind: 'preset', label: tShell('chrome.presetHudLabel'), value: presetId, sub: tShell('chrome.generatedCollection') });
    }
    return ok;
  }, [props.onLoadGeneratedPreset]);
  // Depiction-mode switches (top bar segment + favorites re-apply)
  // record as mode items; the write itself is the ordinary key.
  const handleViewModeSelect = React.useCallback((mode: 'perspective' | 'orthographic') => {
    updateConfig('viewMode', mode);
    recordRecentItem({ kind: 'mode', id: mode, label: mode === 'perspective' ? '3D (Persp)' : '2D (Ortho)' });
  }, [updateConfig]);
  // Favorites re-apply for macros: the same derived writes the
  // transport MacroStrip performs.
  const handleApplyMacro = React.useCallback((macroId: string, position: number) => {
    const definition = MACRO_DEFINITIONS.find((entry) => entry.id === macroId);
    if (!definition) return;
    // U1 finding 4: one atomic patch (lock / public-library guards are
    // applied per key inside applyConfigPatch).
    applyConfigPatch(buildMacroPatch(definition, position));
  }, [applyConfigPatch]);

  // Share (four-edge layout: the action lives in the top header now; the
  // logic is unchanged from the deck-header era). Builds the cleanest
  // URL for the current scene — catalog share page when the config is
  // untouched, #p= when the preset is clean, an inline #c= payload
  // otherwise — then prefers the OS share sheet, falls back to the
  // clipboard, then to a prompt.
  const [shareNote, setShareNote] = React.useState('');
  // REVIEW2 S5/B-10: link resolution is async (a catalog fetch plus
  // payload encoding). Without a guard, a slow resolution applies the
  // scene as it was when the action started and overwrites a newer
  // action's note. Each share/embed/stream action takes a sequence
  // number and snapshots the scene identity; on completion it
  // proceeds only if it is still the latest action and the scene
  // (preset id + config object) is unchanged since it started.
  const shareSeqRef = React.useRef(0);
  const shareSceneRef = React.useRef({ activePresetId: props.activePresetId, config });
  shareSceneRef.current = { activePresetId: props.activePresetId, config };
  // U1 finding 7: `sceneBound: false` is for actions whose result
  // is built from a snapshot taken when the action started (the OBS URL
  // copy): they only need to be the latest action, not an unchanged
  // scene — otherwise copying while a macro is moving the config
  // silently did nothing.
  const beginShareAction = (options?: { sceneBound?: boolean }): (() => boolean) => {
    const seq = ++shareSeqRef.current;
    const presetId = props.activePresetId;
    const configSnapshot = config;
    const sceneBound = options?.sceneBound !== false;
    return () => seq === shareSeqRef.current
      && (!sceneBound || (shareSceneRef.current.activePresetId === presetId
        && shareSceneRef.current.config === configSnapshot));
  };
  // REVIEW2-S5-CLEANUP (E-6): the note's auto-clear timer is
  // owned here — every write goes through these helpers, so a
  // re-trigger cancels the previous timer instead of letting it
  // erase the newer note early, a sticky write (a failure that
  // stays until the next action) is never erased by a stale
  // timer, and unmount clears the timer outright.
  const shareNoteTimer = React.useRef<number | null>(null);
  const clearShareNoteTimer = () => {
    if (shareNoteTimer.current != null) {
      window.clearTimeout(shareNoteTimer.current);
      shareNoteTimer.current = null;
    }
  };
  const flashShareNote = (message: string) => {
    setShareNote(message);
    clearShareNoteTimer();
    shareNoteTimer.current = window.setTimeout(() => {
      shareNoteTimer.current = null;
      setShareNote('');
    }, 3000);
  };
  const stickyShareNote = (message: string) => {
    clearShareNoteTimer();
    setShareNote(message);
  };
  React.useEffect(() => () => clearShareNoteTimer(), []);
  // Shared resolution for the share link and the embed snippet: the
  // share hash for the current scene ('#p=<id>' for a clean preset,
  // '#c=<payload>' for an adjusted scene) plus whether the scene is an
  // untouched catalog preset (whose share URL is the /share/<id> page).
  const resolveSceneLink = async (): Promise<{ hash: string; catalogClean: boolean } | null> => {
    const { activePresetId, isPresetDirty } = props;
    // For catalog presets, decide clean/dirty against the normalized record:
    // the library's isPresetDirty stringifies the raw record, which never
    // matches the normalized live config for fetched/imported records.
    const canonical = (o: Record<string, unknown>) => Object.keys(o).sort().map((k) => `${k}=${JSON.stringify(o[k])}`).join('|');
    let catalogClean: boolean | null = null;
    if (activePresetId) {
      try {
        const r = await fetch(`/presets/${encodeURIComponent(activePresetId)}.json`);
        // REVIEW2 S5/B-10: a JSON-shaped error body (404/500) is not
        // a preset record — only a successful response may be parsed.
        // MED-18R: the content-type match is case-insensitive — an
        // ‘Application/JSON’ response is a preset record too.
        if (r.ok && (r.headers.get('content-type') || '').toLowerCase().includes('json')) {
          const rec = (await r.json()) as { config?: Record<string, unknown> } | null;
          if (rec?.config) {
            catalogClean = canonical(normalizeConfig(rec.config) as unknown as Record<string, unknown>)
              === canonical(config as unknown as Record<string, unknown>);
          }
        }
      } catch {
        catalogClean = null;
      }
    }
    if (activePresetId && catalogClean === true) {
      return { hash: `#p=${activePresetId}`, catalogClean: true };
    }
    if (activePresetId && catalogClean === null && !isPresetDirty) {
      return { hash: `#p=${activePresetId}`, catalogClean: false };
    }
    // Phase CV ruling: share links carry predicate group
    // definitions only — frozen snapshots (and composites that
    // depend on them) stay in local saves and presets. When the
    // gate's group is dropped, the link falls back to the legacy
    // single-condition gate.
    let shareConfig: unknown = config;
    if (config.gpgpuGroupsData) {
      const { defs: keptDefs, droppedIds } = filterGpgpuGroupsForLink(parseGpgpuGroups(config.gpgpuGroupsData));
      if (droppedIds.length > 0) {
        shareConfig = {
          ...config,
          gpgpuGroupsData: serializeGpgpuGroups(keptDefs) ?? '',
          ...(droppedIds.includes(config.gpgpuGroupRef) ? { gpgpuGroupRef: '' } : {}),
        };
      }
    }
    const payload = await encodeConfigPayload('Monosphere scene', shareConfig, getUserParameters());
    if (payload) return { hash: `#c=${payload}`, catalogClean: false };
    return null;
  };
  const handleShare = async () => {
    const { activePresetId } = props;
    const origin = window.location.origin;
    const isCurrentAction = beginShareAction();
    const resolved = await resolveSceneLink();
    if (!isCurrentAction()) return;
    if (!resolved) {
      stickyShareNote(tShell('chrome.shareFailed'));
      return;
    }
    const url = resolved.catalogClean && activePresetId
      ? `${origin}/share/${activePresetId}`
      : `${origin}/${resolved.hash}`;
    // Web Share (tech batch): prefer the OS share sheet where the browser
    // offers one; a user dismissal (AbortError) ends the flow quietly, any
    // other failure falls back to the clipboard copy below.
    const navWithShare = navigator as Navigator & { share?: (data: ShareData) => Promise<void> };
    if (typeof navWithShare.share === 'function') {
      try {
        await navWithShare.share({ title: 'Kalokagathia', url });
        if (!isCurrentAction()) return;
        flashShareNote(tShell('chrome.shared'));
        return;
      } catch (error) {
        if ((error as DOMException | null)?.name === 'AbortError') {
          stickyShareNote('');
          return;
        }
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      if (!isCurrentAction()) return;
      flashShareNote(tShell('chrome.shareCopied'));
    } catch {
      if (!isCurrentAction()) return;
      window.prompt(tShell('chrome.sharePrompt'), url);
      stickyShareNote('');
      return;
    }
  };

  // Embed code (ultimate Wave 3): copy an <iframe> snippet for the
  // current scene, built from the same resolution as the share link —
  // the embed player URL (/?embed=1 + the share hash), never the
  // /share/<id> OGP page. Clipboard first, prompt fallback, mirroring
  // handleShare's notice pattern.
  const handleCopyEmbed = async () => {
    const isCurrentAction = beginShareAction();
    const resolved = await resolveSceneLink();
    if (!isCurrentAction()) return;
    if (!resolved) {
      flashShareNote(tShell('chrome.embedFailed'));
      return;
    }
    const snippet = buildEmbedSnippet(window.location.origin, resolved.hash);
    try {
      await navigator.clipboard.writeText(snippet);
      if (!isCurrentAction()) return;
      flashShareNote(tShell('chrome.embedCopied'));
    } catch {
      if (!isCurrentAction()) return;
      window.prompt(tShell('chrome.embedPrompt'), snippet);
      stickyShareNote('');
      return;
    }
  };

  // Stream URL (Phase 8): copy the OBS Browser Source URL for the
  // current scene (/?stream=1 + the share hash), resolved exactly like
  // the embed code. The copied URL is the transparent variant; the
  // chroma-key variant is the same URL with &bg=key (noted in the
  // button's title text and the README's stream note).
  const handleCopyStream = async () => {
    const isCurrentAction = beginShareAction({ sceneBound: false });
    const resolved = await resolveSceneLink();
    if (!isCurrentAction()) return;
    if (!resolved) {
      flashShareNote(tShell('chrome.streamFailed'));
      return;
    }
    const url = buildStreamUrl(window.location.origin, resolved.hash);
    try {
      await navigator.clipboard.writeText(url);
      if (!isCurrentAction()) return;
      flashShareNote(tShell('chrome.streamCopied'));
    } catch {
      if (!isCurrentAction()) return;
      window.prompt(tShell('chrome.streamPrompt'), url);
      stickyShareNote('');
      return;
    }
  };

  // Deck-wide hover/focus tracking for the idle auto-fade: every edge
  // panel spreads these handlers and shares the faded state.
  // UI shell stage 2: the handlers are built per edge, so the same
  // enter/leave/focus events also drive the root's hover-open state
  // for that edge (focus opens an edge for keyboard users; blur to
  // outside the edge releases it, with the root's delayed close).
  const makeEdgeFx = (edge: ShellHoverEdge): EdgeFxProps => ({
    // UI prototype stage 1 / K: marks the edge element for the root's
    // pointer watcher (close-suppression release, transient sheet fold).
    'data-mg-edge': edge,
    // REVIEW2 S5/B-11: on touch-primary devices the synthesized
    // enter/pointer events of a tap must not raise the deck's hover
    // state (no leave follows them there); the root's edge hover-open
    // notification is unchanged. Focus anywhere inside the edge —
    // buttons and links included, not just text-entry elements —
    // counts as operating the deck, so it stays fully opaque until
    // focus leaves the edge (the blur handler below).
    onMouseEnter: () => { if (hoverCapable()) setDeckHover(true); props.shell.onEdgeHoverChange(edge, true); },
    // B-11 completion (found by this unit's probe): the focus raise
    // above can outlive the focus itself. When the focused control
    // is the header's own toggle, the focus-triggered edge opening
    // swaps the top bar variant and unmounts the button; focus then
    // falls back to the body without a blur the capture handler can
    // see, and deckFocus would pin the deck opaque for the rest of
    // the session. So when the mouse leaves an edge, release the
    // focus raise too if focus is no longer inside any edge panel.
    // A keyboard user whose focus is still inside an edge keeps the
    // deck raised; this only clears a raise whose focus is gone.
    onMouseLeave: () => {
      setDeckHover(false);
      const ae = document.activeElement;
      if (!ae || ae === document.body || !(ae instanceof Element) || !ae.closest('.mg-edge, .mg-sheet')) {
        setDeckFocus(false);
      }
      props.shell.onEdgeHoverChange(edge, false);
    },
    onPointerDown: () => { if (hoverCapable()) setDeckHover(true); },
    onFocusCapture: (e) => {
      setDeckFocus(true);
      // R6 F-01: focus on a stowed strip must not open the edge (that would
      // unmount the focused button); Enter/Space opens it via onOpen.
      if (shouldRaiseEdgeOnFocus(edge, e.target as Element)) props.shell.onEdgeHoverChange(edge, true);
    },
    onBlurCapture: (e) => {
      // R6 F-04: Alt-Tab (window blur, relatedTarget null) is not the
      // user leaving the edge; keep it open until focus really moves.
      if (shouldReleaseEdgeOnBlur({
        relatedTargetInsideEdge: e.currentTarget.contains(e.relatedTarget as Node),
        documentHasFocus: typeof document === 'undefined' || document.hasFocus(),
      })) { setDeckFocus(false); props.shell.onEdgeHoverChange(edge, false); }
    },
  });
  // B-11 completion (same unmount gap as the mouse-leave note
  // above): when the raised control unmounts, no blur reaches the
  // capture handler, so watch for the user's next move at the
  // document level instead — focus landing outside every edge
  // panel, or a pointer press outside them (the touch user's way
  // of moving on), ends the focus raise. Moves inside an edge are
  // untouched, and in every mounted-control case the blur handler
  // above has already released the raise before these fire.
  React.useEffect(() => {
    const releaseIfOutside = (target: EventTarget | null) => {
      if (target instanceof Element && !target.closest('.mg-edge, .mg-sheet')) setDeckFocus(false);
    };
    const onFocusIn = (e: FocusEvent) => releaseIfOutside(e.target);
    const onPointerDownDoc = (e: PointerEvent) => releaseIfOutside(e.target);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('pointerdown', onPointerDownDoc, true);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('pointerdown', onPointerDownDoc, true);
    };
  }, []);
  const headerFx = makeEdgeFx('header');
  const railFx = makeEdgeFx('rail');
  const shelfFx = makeEdgeFx('shelf');
  const sheetFx = makeEdgeFx('sheet');
  // BOTTOMBAR-STOW: the transport bar reports its own edge, so
  // hovering the bottom edge raises the bar (which stows to a strip)
  // instead of peeking the sheet.
  const transportFx = makeEdgeFx('transport');
  const deckFaded = !deckActive;
  // UI prototype stage 1 / A: the sheet renders while effectively open
  // (pinned isOpen OR hovered / transiently opened, root-computed).
  const sheetVisible = sheetOpen;
  // R6 F-02: hand focus to a stable control when the focused one unmounts.
  useFocusHandoff(edges.header, '[data-mg-edge="header"]', 'top-collapse', 'top-expand');
  useFocusHandoff(edges.rail, '[data-mg-edge="rail"]', 'rail-collapse', 'rail-expand');
  useFocusHandoff(edges.shelf, '[data-mg-edge="shelf"]', 'shelf-close', 'shelf-open');
  useFocusHandoff(sheetVisible, '[data-mg-edge="sheet"]', null, 'sheet-toggle');
  useFocusHandoff(settingsOpen, '[data-testid="settings-page"]', null, 'top-settings');
  // The 詳細 control in the transport reports hover for the sheet edge,
  // so resting on it opens the sheet (desktop; the root ignores hover
  // below 641px). It carries its own data-mg-edge so the root's
  // pointer watcher treats it as part of the sheet edge.
  const sheetTriggerFx = {
    'data-mg-edge': 'sheet',
    onMouseEnter: () => props.shell.onEdgeHoverChange('sheet', true),
    onMouseLeave: () => props.shell.onEdgeHoverChange('sheet', false),
  };

  const handleSelectBarTab = (tab: typeof activeTab) => {
    setSheetExportView(false);
    if (sheetOpen) {
      runDeckTransition(() => setActiveTab(tab));
    } else {
      // Opening the sheet changes the layout: no View Transition
      // (stage-1 decision 6) — the grid track transition animates.
      openSheet();
      setActiveTab(tab);
    }
  };

  // Keyboard shortcuts (tech batch, desktop): Space = play/pause,
  // [ / ] = previous/next preset in shelf order, F = fullscreen,
  // B = expand/collapse the bottom sheet. Text entry is never hijacked:
  // the handler bows out when focus is in an input / textarea / select /
  // contenteditable, and with any modifier held. When a button has focus,
  // Space keeps its native meaning (it clicks that button — for the play
  // button that IS play/pause), so the shortcut only claims Space when
  // focus is on the canvas / page body.
  const shortcutStateRef = React.useRef({
    activePresetId: props.activePresetId,
    sheetOpen,
    openSheet,
    closeSheet,
    onLoadPreset: handleLoadPresetRecorded,
    presets: props.presets,
    togglePlay: props.togglePlay,
  });
  shortcutStateRef.current = {
    activePresetId: props.activePresetId,
    sheetOpen,
    openSheet,
    closeSheet,
    onLoadPreset: handleLoadPresetRecorded,
    presets: props.presets,
    togglePlay: props.togglePlay,
  };
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (isTextEntryTarget(target)) return;
      // R6 F-11 (WCAG 2.1.4): single-key shortcuts can be switched off.
      if (!singleKeyShortcutsEnabled()) return;
      const state = shortcutStateRef.current;
      if (event.code === 'Space') {
        if (event.repeat) return;
        if (spaceBelongsToTarget(target)) return;
        event.preventDefault();
        state.togglePlay();
        return;
      }
      if (event.key === '[' || event.key === ']') {
        // U1 finding 6: holding the key must not auto-repeat preset loads
        // (Space and F/B already ignore repeats).
        if (event.repeat) return;
        const list = state.presets;
        if (list.length === 0) return;
        const index = list.findIndex((preset) => preset.id === state.activePresetId);
        const nextIndex = event.key === ']'
          ? (index < 0 ? 0 : (index + 1) % list.length)
          : (index < 0 ? list.length - 1 : (index - 1 + list.length) % list.length);
        const next = list[nextIndex];
        if (next && next.id !== state.activePresetId) state.onLoadPreset(next.id);
        return;
      }
      if (event.repeat) return;
      if (event.key === 'f' || event.key === 'F') {
        toggleFullscreen();
      } else if (event.key === 'b' || event.key === 'B') {
        // UI prototype stage 1 / A: B opens transiently / closes.
        // Stage 4 / item 2: a B-key open is keyboard-origin, so the
        // root does not auto-fold it (only B / close / Esc close it).
        if (state.sheetOpen) state.closeSheet();
        else state.openSheet('keyboard');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // D-06 idea 1 (Sugi 2026-12-01): operation commands are palette
  // search targets too. Every `run` below is the exact handler the
  // visible top-bar control uses — the palette adds no second
  // execution path. Titles come from the shell dictionary (current
  // UI language); keywords carry both languages' terms.
  const paletteCommands: PaletteCommand[] = [
    { id: 'settings', title: tShell('palette.cmdSettings'), keywords: 'settings config 設定 せってい セッティング', run: () => setSettingsOpen(true) },
    { id: 'node-graph', title: tShell('palette.cmdNodeGraph'), keywords: 'node graph wiring pipeline ノードグラフ 配線', run: () => { openSheet(); jumpToTab('play'); } },
    { id: 'camera-background', title: tShell('palette.cmdCameraBackground'), keywords: 'camera background カメラ 背景', run: () => props.shell.onToggleTopPanel() },
    { id: 'undo', title: tShell('palette.cmdUndo'), keywords: 'undo 元に戻す アンドゥ', run: () => props.onUndoConfig?.() },
    { id: 'redo', title: tShell('palette.cmdRedo'), keywords: 'redo やり直す リドゥ', run: () => props.onRedoConfig?.() },
    { id: 'share', title: tShell('palette.cmdShare'), keywords: 'share link 共有 リンク', run: () => { void handleShare(); } },
    { id: 'embed', title: tShell('palette.cmdEmbed'), keywords: 'embed iframe 埋め込み コード', run: () => { void handleCopyEmbed(); } },
    { id: 'stream', title: tShell('palette.cmdStream'), keywords: 'stream obs url 配信', run: () => { void handleCopyStream(); } },
  ];

  /* UI prototype stage 2 / I: content-fitted default sheet height.
   * The fixed 30dvh default left the lower half of the sheet empty
   * when a tab's content is one row. While the sheet is open on a
   * desktop width and the user has NOT dragged a height
   * (sheetHeightVh == null), measure the natural content height —
   * chrome (resize grip + tab strip) plus the content's own extent,
   * which does not depend on the track height — and report it to the
   * root, which caps it at the former 30dvh. The measurement runs in a
   * short settle window after open / tab / mode changes only (lazy
   * sections mount within it); folding sections afterwards does NOT
   * resize the sheet, so the canvas does not jump while working. */
  const sheetRef = React.useRef<HTMLDivElement>(null);
  // R6 F-03: a keyboard user who opens the sheet (B, sheet-toggle, a rail
  // tab) lands inside it — the sheet follows the transport in DOM order,
  // so without this the next Tab walked away from the new panel. Only
  // :focus-visible activations count; hover / pointer opens never steal
  // focus. (CC-1's edgeFocus.ts handles the CLOSE direction; this is the
  // OPEN direction and is self-contained.)
  React.useEffect(() => {
    if (!sheetVisible) return;
    const sheet = sheetRef.current;
    if (!sheet || typeof document === 'undefined') return;
    const active = document.activeElement;
    let activeIsFocusVisible = false;
    try { activeIsFocusVisible = Boolean(active && active !== document.body && active.matches(':focus-visible')); } catch { activeIsFocusVisible = true; }
    if (shouldMoveFocusIntoOpenedPanel({
      activeIsFocusVisible,
      activeInsideDeck: Boolean(active?.closest?.('.mg-deck, .mg-edge, .mg-sheet')),
      alreadyInsidePanel: Boolean(active && sheet.contains(active)),
    })) sheet.focus({ preventScroll: true });
  }, [sheetVisible]);
  const reportSheetAutoHeight = props.shell.onSheetAutoHeightChange;
  React.useEffect(() => {
    if (!sheetOpen || sheetHeightVh != null) return undefined;
    if (!window.matchMedia('(min-width: 641px)').matches) return undefined;
    const measure = () => {
      const sheet = sheetRef.current;
      const panel = sheet?.querySelector<HTMLElement>('.mg-sheet-panel');
      const scroll = panel?.querySelector<HTMLElement>('.mg-content-scroll');
      if (!panel || !scroll) return;
      const scrollRect = scroll.getBoundingClientRect();
      let contentBottom = 0;
      for (const child of Array.from(scroll.children) as HTMLElement[]) {
        if (getComputedStyle(child).position === 'fixed') continue;
        const rect = child.getBoundingClientRect();
        const marginBottom = parseFloat(getComputedStyle(child).marginBottom) || 0;
        contentBottom = Math.max(contentBottom, rect.bottom + marginBottom - scrollRect.top + scroll.scrollTop);
      }
      const padBottom = parseFloat(getComputedStyle(scroll).paddingBottom) || 0;
      const chrome = panel.getBoundingClientRect().height - scroll.clientHeight;
      const natural = Math.ceil(chrome + contentBottom + padBottom);
      if (natural > 0) reportSheetAutoHeight(Math.max(112, natural));
    };
    const timers = [0, 120, 400, 900].map((ms) => window.setTimeout(measure, ms));
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [sheetOpen, sheetHeightVh, activeTab, deckMode, reportSheetAutoHeight]);

  return (
    <NodeGraphWindowHostContext.Provider value={nodeGraphWindowHost}>
    <div
      data-font={uiFont ?? undefined}
      data-density={uiDensity}
      data-mono={uiMonochrome}
      style={
        {
          ...(sheetHeightVh == null ? {} : { '--mg-sheet-h': `${sheetHeightVh}dvh` }),
          ...(uiFont ? { fontFamily: fontStackFor(uiFont) } : {}),
          ...(monochromeFilterFor(uiMonochrome) ? { filter: monochromeFilterFor(uiMonochrome) } : {}),
        } as React.CSSProperties
      }
      className={`mg-deck pointer-events-none absolute inset-0 z-50 flex flex-col gap-2 p-2 text-white sm:p-3 ${edges.header ? 'mg-header-open' : ''}`}
    >
      <CommandPalette isOpen={props.shell.paletteOpen} onOpenChange={props.shell.onPaletteOpenChange} onVisibleCountChange={props.shell.onPaletteVisibleCountChange} presets={props.presets} commands={paletteCommands} onLoadPreset={handleLoadPresetRecorded} onJumpToTab={(tab) => { openSheet(); jumpToTab(tab); }} onRevealParameter={(entry) => { (window as unknown as { __mgPendingReveal?: unknown }).__mgPendingReveal = { ...entry, at: Date.now() }; window.dispatchEvent(new CustomEvent('kalokagathia:reveal-setting', { detail: entry })); }} />
      <ControlPanelTopBar
        activePresetName={activePresetName}
        collapsed={!edges.header}
        config={config}
        deckMode={deckMode}
        faded={deckFaded}
        fx={headerFx}
        glossBoost={glossBoost}
        isPublicLibrary={isPublicLibrary}
        onDeckModeChange={chooseDeckMode}
        onSelectTier={handleSelectTier}
        onShare={() => { void handleShare(); }}
        onCopyEmbed={() => { void handleCopyEmbed(); }}
        onCopyStream={() => { void handleCopyStream(); }}
        onOpen={() => props.shell.onOpenEdge('header')}
        onClose={() => props.shell.onCloseEdge('header')}
        onTogglePin={() => togglePin('header')}
        pinned={props.shell.pinnedEdges.header}
        row2={props.shell.headerRow2}
        shareNote={shareNote}
        tier={panelTier}
        topPanelOpen={props.shell.topPanelOpen}
        onToggleTopPanel={props.shell.onToggleTopPanel}
        onOpenNodeGraph={() => { openSheet(); jumpToTab('play'); }}
        onViewModeSelect={handleViewModeSelect}
        updateConfig={updateConfig}
        canRedo={props.canRedoConfig ?? false}
        canUndo={props.canUndoConfig ?? false}
        onRedo={props.onRedoConfig}
        onUndo={props.onUndoConfig}
        onOpenSettings={() => setSettingsOpen(true)}
        workspaceName={workspaceDict.current}
      />
      {/* UI shell stage 1: at ≥641px the deck root and this middle row
          are both display:contents (styles.css), so the rail becomes a
          direct grid child of the root; the spacer is display:none
          there. At ≤640px this row is exactly the pre-stage-1 flex row
          (rail stretched full height, spacer absorbing the slack). */}
      <div className="mg-deck-midrow pointer-events-none flex min-h-0 flex-1 items-stretch gap-2">
        <ControlPanelRail
          activeTab={activeTab}
          collapsed={!edges.rail}
          config={config}
          faded={deckFaded}
          fx={railFx}
          glossBoost={glossBoost}
          isPlaying={props.isPlaying}
          onSelectTab={handleSelectBarTab}
          onOpen={() => props.shell.onOpenEdge('rail')}
          onClose={() => props.shell.onCloseEdge('rail')}
          onTogglePin={() => togglePin('rail')}
          pinned={props.shell.pinnedEdges.rail}
          tier={panelTier}
          updateConfig={updateConfig}
        />
        <div className="mg-deck-spacer min-w-0 flex-1" aria-hidden="true" />
      </div>
      <div className={`mg-shelf-anchor pointer-events-none ${edges.shelf ? 'mg-shelf-anchor-open' : 'mg-shelf-anchor-closed'}`}>
        <ControlPanelShelf
          activePresetId={props.activePresetId}
          faded={deckFaded}
          fx={shelfFx}
          glossBoost={glossBoost}
          isPublicLibrary={isPublicLibrary}
          onLoadPreset={handleLoadPresetRecorded}
          onLoadGeneratedPreset={handleLoadGeneratedPresetRecorded}
          onOpen={() => props.shell.onOpenEdge('shelf')}
          onClose={() => props.shell.onCloseEdge('shelf')}
          onTogglePin={() => togglePin('shelf')}
          open={edges.shelf}
          pinned={props.shell.pinnedEdges.shelf}
          presets={props.presets}
          userPresets={props.userPresets}
          formatPresetDate={formatPresetDate}
          onApplyMode={handleViewModeSelect}
          onApplyMacro={handleApplyMacro}
          onSave={props.onSave}
          onOpenHomeSection={handleOpenHomeSection}
        />
      </div>
      {sheetVisible && (
        <div {...sheetFx} className={`mg-sheet w-full shrink-0 ${mgFadeClass(deckFaded)}`} id="mg-sheet" role="region" aria-label={tShell('chrome.landmarkSheet')} tabIndex={-1} ref={sheetRef}>
          <div style={mgGlassStyle(glossBoost)} className={`mg-sheet-panel mg-panel-open ${MG_EDGE_PANEL_CLASS} flex w-full flex-col`}>
              <div
                id="sheet-resize-handle"
                data-testid="sheet-resize-handle"
                className="mg-sheet-resize"
                role="separator"
                aria-orientation="horizontal"
                aria-label={tShell('chrome.sheetResizeAria')}
                aria-valuemin={SHEET_HEIGHT_MIN_VH}
                aria-valuemax={SHEET_HEIGHT_MAX_VH}
                aria-valuenow={Math.round(clampSheetHeight(sheetHeightVh ?? 30))}
                aria-valuetext={tShell('chrome.sheetResizeValue', { vh: Math.round(clampSheetHeight(sheetHeightVh ?? 30)) })}
                tabIndex={0}
                onKeyDown={handleSheetResizeKey}
                title={tShell('chrome.sheetResizeTitle')}
                onPointerDown={handleSheetResizeStart}
                onPointerMove={handleSheetResizeMove}
                onPointerUp={handleSheetResizeEnd}
                onPointerCancel={handleSheetResizeEnd}
                onDoubleClick={handleSheetResizeReset}
              >
                <span className="mg-sheet-resize-grip" aria-hidden="true" />
              </div>
              {/* UI shell stage 3b: the sheet carries its own tab
                  strip (the tier's tabs, text-only form), so the
                  open sheet is self-contained — switching inside
                  the sheet and selecting from the rail drive the
                  same activeTab state, and the tier / Basic-Pro
                  filtering is unchanged. The sections themselves
                  are moved as-is; nothing inside them is touched. */}
              <div className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-white/10 px-3 py-1">
                {/* R6 F-07: only tabs inside the tablist (roving tabindex,
                    arrows / Home / End); pin + close sit beside it. */}
                <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5" role="tablist" aria-label={tShell('tabs.sheetTabsAria')} onKeyDown={handleSheetTablistKey}>
                {getTabsForTier(panelTier).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`sheet-tab-btn-${tab.id}`}
                    aria-selected={!sheetExportView && activeTab === tab.id}
                    aria-controls="mg-sheet-tabpanel"
                    tabIndex={!sheetExportView && activeTab === tab.id ? 0 : -1}
                    data-testid={`sheet-tab-${tab.id}`}
                    onClick={() => handleSelectBarTab(tab.id)}
                    title={tab.description}
                    className={`px-1.5 py-1 text-[11px] tracking-wider transition-colors ${
                      !sheetExportView && activeTab === tab.id
                        ? 'font-semibold text-white underline decoration-white/70 underline-offset-4'
                        : 'text-white/45 hover:text-white/85'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
                {/* UI prototype stage 3 / H: the export cluster's home —
                    the last tab of the strip, after a divider, offered
                    in every tier (it is not a parameter tab). */}
                <span className="mx-1 h-3.5 shrink-0 border-l border-white/15" aria-hidden="true" />
                <button
                  type="button"
                  role="tab"
                  id="sheet-tab-btn-export"
                  aria-selected={sheetExportView}
                  aria-controls="mg-sheet-tabpanel"
                  tabIndex={sheetExportView ? 0 : -1}
                  data-testid="sheet-tab-export"
                  onClick={() => {
                    if (!sheetOpen) openSheet();
                    setSheetExportView(true);
                  }}
                  title={tShell('export.tabTitle')}
                  className={`px-1.5 py-1 text-[11px] tracking-wider transition-colors ${
                    sheetExportView
                      ? 'font-semibold text-white underline decoration-white/70 underline-offset-4'
                      : 'text-white/45 hover:text-white/85'
                  }`}
                >
                  {tShell('export.tab')}
                </button>
                </div>
                {/* UI prototype stage 1 / K: pin and close are separate
                    controls; the pin keeps the sheet open (App-owned
                    isOpen), close folds it and releases the pin. */}
                <span className="flex-1" />
                <EdgePinButton testid="sheet-pin" pinned={isOpen} onToggle={() => setIsOpen(!isOpen)} />
                <EdgeCloseButton testid="sheet-close" direction="down" onClose={closeSheet} title={tShell('chrome.collapseSheet')} />
              </div>
              {sheetExportView && (
                <div className="min-h-0 flex-1 overflow-y-auto" role="tabpanel" id="mg-sheet-tabpanel" aria-labelledby="sheet-tab-btn-export">
                  <ControlPanelFooter config={config} isPublicLibrary={isPublicLibrary} updateConfig={updateConfig} />
                </div>
              )}
              {/* Kept mounted (hidden) while the export view shows, so
                  the sections keep their local state across the switch. */}
              <div
                className={sheetExportView ? 'hidden' : 'contents'}
                {...(sheetExportView ? {} : { role: 'tabpanel', id: 'mg-sheet-tabpanel', 'aria-labelledby': `sheet-tab-btn-${activeTab}` })}
              >
              <ControlPanelContent
                activeTab={activeTab}
                config={config}
                changedKeys={changedKeys}
                contactAmount={contactAmount}
                deckMode={deckMode}
                onDeckModeChange={chooseDeckMode}
                isPublicLibrary={isPublicLibrary}
                lockedPanelClass={lockedPanelClass}
                updateConfig={updateConfig}
                applyPerformancePreset={applyPerformancePreset}
                applyScreenFxPreset={applyScreenFxPreset}
                stampScriptBakeOutputHash={stampScriptBakeOutputHash}
                presetName={presetName}
                setPresetName={setPresetName}
                handleCreatePreset={handleCreatePreset}
                activePresetId={props.activePresetId}
                onOverwritePreset={props.onOverwritePreset}
                isPresetTransitioning={props.isPresetTransitioning}
                onStopPresetTransition={props.onStopPresetTransition}
                presetBlendDuration={props.presetBlendDuration}
                onPresetBlendDurationChange={props.onPresetBlendDurationChange}
                libraryInputRef={libraryInputRef}
                handleLibraryFileChange={handleLibraryFileChange}
                handleProjectFileChange={props.handleProjectFileChange}
                onDismissProjectNotice={props.onDismissProjectNotice}
                onExportLibrary={props.onExportLibrary}
                onExportProject={props.onExportProject}
                onPickProjectFile={props.onPickProjectFile}
                savedProjectFileName={props.savedProjectFileName}
                onReloadSavedProjectFile={props.onReloadSavedProjectFile}
                onForgetSavedProjectFile={props.onForgetSavedProjectFile}
                onPickLibraryFile={props.onPickLibraryFile}
                savedLibraryFileName={props.savedLibraryFileName}
                onReloadSavedLibraryFile={props.onReloadSavedLibraryFile}
                onForgetSavedLibraryFile={props.onForgetSavedLibraryFile}
                libraryImportMode={libraryImportMode}
                setLibraryImportMode={setLibraryImportMode}
                libraryNotice={props.libraryNotice}
                onDismissLibraryNotice={props.onDismissLibraryNotice}
                sequenceLoopEnabled={props.sequenceLoopEnabled}
                onSequenceLoopEnabledChange={props.onSequenceLoopEnabledChange}
                isSequencePlaying={props.isSequencePlaying}
                onStartSequencePlayback={props.onStartSequencePlayback}
                onStopSequencePlayback={props.onStopSequencePlayback}
                presetSequence={props.presetSequence}
                activeSequenceItemId={props.activeSequenceItemId}
                sequenceSinglePassDuration={props.sequenceSinglePassDuration}
                onLoadSequenceItem={props.onLoadSequenceItem}
                sequenceStepProgress={props.sequenceStepProgress}
                draggingSequenceItemId={draggingSequenceItemId}
                dropTargetSequenceItemId={dropTargetSequenceItemId}
                handleSequenceDragStart={handleSequenceDragStart}
                handleSequenceDragOver={handleSequenceDragOver}
                handleSequenceDrop={handleSequenceDrop}
                handleSequenceDragEnd={handleSequenceDragEnd}
                presets={props.presets}
                projectInputRef={props.projectInputRef}
                projectManifest={props.projectManifest}
                projectNotice={props.projectNotice}
                projectImportMode={props.projectImportMode}
                setProjectImportMode={props.setProjectImportMode}
                pendingProjectMerge={props.pendingProjectMerge}
                onConfirmProjectMerge={props.onConfirmProjectMerge}
                onCancelProjectMerge={props.onCancelProjectMerge}
                layerFocusMode={props.layerFocusMode}
                comparePreviewEnabled={props.comparePreviewEnabled}
                onSetComparePreviewEnabled={props.onSetComparePreviewEnabled}
                comparePreviewOrientation={props.comparePreviewOrientation}
                onSetComparePreviewOrientation={props.onSetComparePreviewOrientation}
                comparePreviewSlotIndex={props.comparePreviewSlotIndex}
                onSetComparePreviewSlotIndex={props.onSetComparePreviewSlotIndex}
                onSetLayerFocusMode={props.onSetLayerFocusMode}
                layerMuteState={props.layerMuteState}
                onToggleLayerMute={props.onToggleLayerMute}
                layerLockState={props.layerLockState}
                onToggleLayerLock={props.onToggleLayerLock}
                snapshotSlots={props.snapshotSlots}
                onCaptureSnapshot={props.onCaptureSnapshot}
                onLoadSnapshot={props.onLoadSnapshot}
                onMorphSnapshot={props.onMorphSnapshot}
                onClearSnapshot={props.onClearSnapshot}
                onRenameSnapshot={props.onRenameSnapshot}
                onSetSnapshotNote={props.onSetSnapshotNote}
                compareReferenceConfig={props.compareReferenceConfig}
                onRenameSequenceItem={props.onRenameSequenceItem}
                onSequenceHoldChange={props.onSequenceHoldChange}
                onSequenceTransitionChange={props.onSequenceTransitionChange}
                onSequenceTransitionEasingChange={props.onSequenceTransitionEasingChange}
                onSequenceDriveModeChange={props.onSequenceDriveModeChange}
                onSequenceDriveStrengthModeChange={props.onSequenceDriveStrengthModeChange}
                onSequenceDriveStrengthOverrideChange={props.onSequenceDriveStrengthOverrideChange}
                onSequenceDriveMultiplierChange={props.onSequenceDriveMultiplierChange}
                onCaptureSequenceKeyframe={props.onCaptureSequenceKeyframe}
                onResetSequenceKeyframe={props.onResetSequenceKeyframe}
                onDuplicateSequenceItem={props.onDuplicateSequenceItem}
                onMoveSequenceItem={props.onMoveSequenceItem}
                onRemoveSequenceItem={props.onRemoveSequenceItem}
                videoExportMode={props.videoExportMode}
                onVideoExportModeChange={props.onVideoExportModeChange}
                videoFps={props.videoFps}
                onVideoFpsChange={props.onVideoFpsChange}
                videoDurationSeconds={props.videoDurationSeconds}
                onVideoDurationSecondsChange={props.onVideoDurationSecondsChange}
                isVideoRecording={props.isVideoRecording}
                onStartVideoRecording={props.onStartVideoRecording}
                onStopVideoRecording={props.onStopVideoRecording}
                isFrameExporting={props.isFrameExporting}
                onStartFrameExport={props.onStartFrameExport}
                onStopFrameExport={props.onStopFrameExport}
                videoNotice={props.videoNotice}
                onDismissVideoNotice={props.onDismissVideoNotice}
                frameNotice={props.frameNotice}
                onDismissFrameNotice={props.onDismissFrameNotice}
                editingPresetId={editingPresetId}
                editingPresetName={editingPresetName}
                setEditingPresetId={setEditingPresetId}
                setEditingPresetName={setEditingPresetName}
                handleSubmitRename={handleSubmitRename}
                handleStartRename={handleStartRename}
                onLoadPreset={handleLoadPresetRecorded}
                onRandomize={props.onRandomize}
                onApplyConfig={props.onApplyConfig}
                onApplyConfigSilent={props.onApplyConfigSilent}
                userPresets={props.userPresets}
                onSaveBredPreset={props.onSaveBredPreset}
                onSyncApplyPresets={props.onSyncApplyPresets}
                onSyncNotice={props.onSyncNotice}
                onJumpToTab={handleJumpToTab}
                configHistoryEntries={props.configHistoryEntries}
                onClearConfigHistory={props.onClearConfigHistory}
                pointCloudCaptureRef={props.pointCloudCaptureRef}
                formatPresetDate={formatPresetDate}
                isPresetDirty={props.isPresetDirty}
                onTransitionToPreset={props.onTransitionToPreset}
                onAddPresetToSequence={props.onAddPresetToSequence}
                onDuplicatePreset={props.onDuplicatePreset}
                onDeletePreset={props.onDeletePreset}
                updatePositionArray={updatePositionArray}
                updateLayerArray={updateLayerArray}
                updateLayer1Array={updateLayer1Array}
                updateMotionArray={updateMotionArray}
                audioSourceMode={props.audioSourceMode}
                onAudioSourceModeChange={props.onAudioSourceModeChange}
                audioLevelsRef={props.audioLevelsRef}
                isAudioActive={props.isAudioActive}
                stopAudio={props.stopAudio}
                startAudio={props.startAudio}
                audioActionLabel={audioActionLabel}
                audioNotice={props.audioNotice}
                onDismissAudioNotice={props.onDismissAudioNotice}
              />
              </div>
          </div>
        </div>
      )}
      <ControlPanelTransportBar
        config={config}
        expanded={sheetOpen}
        faded={deckFaded}
        fx={transportFx}
        open={props.shell.transportOpen}
        glossBoost={glossBoost}
        isPlaying={props.isPlaying}
        isPublicLibrary={isPublicLibrary}
        applyConfigPatch={applyConfigPatch}
        playbackBusy={props.isPresetTransitioning || props.isSequencePlaying}
        streamNote={shareNote}
        onCopyStream={() => { void handleCopyStream(); }}
        onOpen={() => props.shell.onOpenEdge('transport', 'pointer')}
        onRandomize={props.onRandomize}
        onReset={props.onReset}
        onToggleExpanded={() => (sheetOpen ? closeSheet() : openSheet())}
        sheetTriggerFx={sheetTriggerFx}
        togglePlay={props.togglePlay}
      />
      {/* UI shell stage 5: the settings page (index surface).
          SETTINGS-PAGE-TRACK: at ≥641px the page is no longer an
          overlay — AppRootLayout gives it a right-edge grid track
          and the scene cell shrinks beside it (the standing rule:
          drawn content must never be hidden); at ≤640px it keeps
          the full-screen overlay form. Either way it stays INSIDE
          the deck root, so the appearance settings (font /
          monochrome) apply to it too. Closed with × / Esc.
          (UI prototype stage 2 / E: the same corner — at ≥641px the
          deck root is display:contents and the corner is a grid
          child in its own `settings` column, styles.css.) */}
      {settingsOpen && (
        <ControlPanelSettingsPage
          config={config}
          updateConfig={updateConfig}
          isPublicLibrary={isPublicLibrary}
          changedKeys={changedKeys}
          deckMode={deckMode}
          onDeckModeChange={chooseDeckMode}
          pinnedEdges={props.shell.pinnedEdges}
          onClearPins={handleClearPins}
          onResetSheetHeight={handleSheetResizeReset}
          appearance={{
            font: uiFont,
            onFontChange: changeUiFont,
            monochrome: uiMonochrome,
            onMonochromeChange: changeUiMonochrome,
            language: uiLanguage,
            onLanguageChange: changeUiLanguage,
            visualDensity: uiDensity,
            onVisualDensityChange: changeUiDensity,
          }}
          workspaceNames={Object.keys(workspaceDict.items).sort()}
          currentWorkspace={workspaceDict.current}
          workspaceSavedAt={Object.fromEntries(
            Object.entries(workspaceDict.items).map(([name, entry]) => [name, entry.savedAt.slice(0, 10)]),
          )}
          onSaveWorkspace={handleSaveWorkspace}
          onApplyWorkspace={handleApplyWorkspace}
          onDeleteWorkspace={handleDeleteWorkspace}
          applyPerformancePreset={applyPerformancePreset}
          videoFps={props.videoFps}
          onVideoFpsChange={props.onVideoFpsChange}
          videoDurationSeconds={props.videoDurationSeconds}
          onVideoDurationSecondsChange={props.onVideoDurationSecondsChange}
          videoExportMode={props.videoExportMode}
          onVideoExportModeChange={props.onVideoExportModeChange}
          onClose={() => setSettingsOpen(false)}
          onRevealCatalogEntry={handleSettingsRevealEntry}
          onRevealKey={handleSettingsRevealKey}
          onRevealSection={handleSettingsRevealSection}
          jumpRequest={settingsJump}
        />
      )}
    </div>
    </NodeGraphWindowHostContext.Provider>
  );
};
