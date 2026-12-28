import React from 'react';
import type * as THREE from 'three';
import { AppScene } from './AppScene';
import { AppErrorBoundary } from './AppErrorBoundary';
import { registerErrorBoundaryRetryOverride } from './AppErrorBoundary';
import { CpuFallbackScene } from './CpuFallbackScene';
import { setCpuFallbackSetting, useCpuFallback } from '../lib/cpuFallback';
import { bootSafeMode, resetSafeMode, useSafeMode } from '../lib/safeMode';
import { dismissGpuDeviceNotice, gpuDeviceNoticeVisible, useGpuDeviceHealth } from '../lib/gpuDeviceHealth';
import { getCanvasRecoverySnapshot, installCreationJournalSurface, noteCanvasRecoveryContextCreationFailed, noteCanvasRecoverySceneSubtreeReplaced, requestCanvasRebuild, uninstallCreationJournalSurface, useCanvasRecovery } from '../lib/gpgpuCanvasRecovery';
import { requestRecoveryManualReload, useRecoveryStage3 } from '../lib/gpgpuRecoveryStage3';
import { contextResumeNoticeVisible, dismissContextResumeNotice, useContextResumeNotice } from '../lib/webglContextResume';
import { useT } from '../lib/i18n';
import { FLIP3D_GRAINS_DOWNGRADE_NOTICE, useFlip3dGrainsDowngrade } from '../lib/flip3dAtlasDowngrade';
import { useVelocityUnitDowngrade, velocityUnitDowngradeNotice } from '../lib/velocityUnitDowngrade';
import { extensionProjectNoticeText } from '../lib/gpgpuExtensionProject';
import { useExtensionProjectNotice } from '../lib/useExtensionHooks';
import { AppComparePreview } from './AppComparePreview';
import { ControlPanelHud } from './controlPanelHud';
import { AppExecutionDiagnosticsOverlay } from './AppExecutionDiagnosticsOverlay';
import { TransportStreamHost } from './transportStream';
import { getInterLayerContactAmount } from '../lib/appState';
import type { ParticleConfig } from '../types';
import type { ComparePreviewOrientation, ControlPanelProps } from './controlPanelTypes';

// Phase DK step A: the control panel code is split out of the initial
// bundle. The lazy load is triggered from the panelReady effect below
// (first frame rendered, then the first idle window, hard cap 800ms —
// the same scheduling as lib/lazyStarterLibrary).
const ControlPanel = React.lazy(() =>
  import('./ControlPanel').then((m) => ({ default: m.ControlPanel })),
);
import type { PointCloudCaptureState } from '../lib/pointCloudExport';
import type { AudioLevels } from '../lib/audioControllerTypes';
import { loadShellPins, writeShellPins } from '../lib/shellPinStore';
import {
  focusVisibleWithin,
  isTextEntryTarget,
  shouldCloseAllEdgesOnEscape,
  shouldFoldSheetOnPointer,
  shouldToggleCinemaOnH,
  singleKeyShortcutsEnabled,
} from '../lib/a11yShell';

/**
 * UI shell stage 1 (2026-11-30): the four-edge open/close state and the
 * detail-sheet height live at the layout root, not in ControlPanel,
 * because the root grid tracks are driven by them. They are passed down
 * to the deck through ControlPanel's `shell` prop.
 *
 * UI shell stage 2 (2026-12-01, prototype): the edges open on hover and
 * can be pinned open with a click; the effective open state is
 * pinned OR hovered. The stage-1 persisted key
 * (kalokagathia.edges.v1) is intentionally NOT read any more
 * (branch-1 decision (i): read-and-discard) — everyone starts
 * all-closed with handles only, and only edges the user explicitly
 * pins come back on the next load. Pin state is UI state, so it lives
 * in a new small localStorage key (kalokagathia.edgePins.v1 — since
 * UI prototype stage 4 / item 5 the unified v2 key that also holds the
 * sheet pin, see lib/shellPinStore.ts); no
 * config keys are added and the sheet height key is unchanged
 * (kalokagathia.sheetHeight.v1).
 */
export interface ShellEdgeState {
  header: boolean;
  rail: boolean;
  shelf: boolean;
}

/** Edges that can report hover: the three pinnable edges plus the
 *  bottom sheet (whose pin is App-owned isOpen, so it only hovers)
 *  and the transport bar (BOTTOMBAR-STOW: it stows to a slim strip
 *  and opens on hover like the other edges, but has no pin — the
 *  bottom edge's pinned-open surface is the sheet, via isOpen). */
export type ShellHoverEdge = keyof ShellEdgeState | 'sheet' | 'transport';

// UI prototype stage 4 / item 5: the edge pins and the sheet pin share
// one store (lib/shellPinStore.ts, kalokagathia.edgePins.v2, migrated
// from kalokagathia.edgePins.v1). The root reads / writes the three edge
// fields; the sheet field is written from App's isPanelOpen.
const loadEdgePins = (): ShellEdgeState => {
  const { header, rail, shelf } = loadShellPins();
  return { header, rail, shelf };
};

/** COMMAND-PALETTE-TRACK (2026-12-10): palette track sizing. The
 *  row height and the card chrome are the measured geometry of
 *  CommandPalette's card (unit probe on the mini, 1440x900: input
 *  row 49px + footer 33.5px + card borders 2px = 84.5px of chrome;
 *  one result row 48.5px); the card itself is height-filled to
 *  the track with its result list flexing (internal scroll), so
 *  these constants set the stage size, never an overflow over
 *  the scene cell. */
const PALETTE_STAGE_MAX_ROWS = 8;
const PALETTE_ROW_PX = 48.5;
const PALETTE_CHROME_PX = 84.5;

/** R5-F10: the one desktop / touch boundary of this file. Every
 *  runtime check is `matches` or `!matches` of this query, never a
 *  second `(max-width: 640px)` query: at a fractional viewport width
 *  (browser zoom, e.g. 640.5px) the min-641 and max-640 queries are
 *  both false, so a paired form leaves such a width in neither state. */
const DESKTOP_MEDIA_QUERY = '(min-width: 641px)';

/** R5-F17: the all-closed hover record (the reset value when the
 *  viewport leaves desktop width). */
const NO_EDGE_HOVER: Record<ShellHoverEdge, boolean> = {
  header: false,
  rail: false,
  shelf: false,
  sheet: false,
  transport: false,
};

const SHEET_HEIGHT_STORAGE_KEY = 'kalokagathia.sheetHeight.v1';
const SHEET_HEIGHT_MIN_VH = 18;
const SHEET_HEIGHT_MAX_VH = 50;
const clampShellSheetHeight = (vh: number) => Math.min(SHEET_HEIGHT_MAX_VH, Math.max(SHEET_HEIGHT_MIN_VH, vh));
const loadSheetHeight = (): number | null => {
  try {
    const raw = localStorage.getItem(SHEET_HEIGHT_STORAGE_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? clampShellSheetHeight(value) : null;
  } catch {
    return null;
  }
};

export type AppRootLayoutProps = {
  audioRef: React.MutableRefObject<AudioLevels>;
  compareConfig: ParticleConfig | null;
  comparePreviewEnabled: boolean;
  comparePreviewOrientation: ComparePreviewOrientation;
  comparePreviewSlotIndex: number;
  config: ParticleConfig;
  controlPanelProps: ControlPanelProps;
  displayConfig: ParticleConfig;
  isPlaying: boolean;
  isSequencePlaying: boolean;
  rendererRef: React.MutableRefObject<THREE.WebGLRenderer | null>;
  saveTrigger: number;
  sequenceStepProgress: number;
  pointCloudCaptureRef: React.RefObject<PointCloudCaptureState>;
};

export const AppRootLayout: React.FC<AppRootLayoutProps> = ({
  audioRef,
  compareConfig,
  comparePreviewEnabled,
  comparePreviewOrientation,
  comparePreviewSlotIndex,
  config,
  controlPanelProps,
  displayConfig,
  isPlaying,
  isSequencePlaying,
  rendererRef,
  saveTrigger,
  sequenceStepProgress,
  pointCloudCaptureRef,
}) => {
  const t = useT();
  // Perf stage 4: two-phase mount. The scene canvas mounts and paints
  // first; the control deck (top bar / rail / shelf / sheet / transport)
  // mounts after the first frame plus an idle window (Phase DK step A),
  // so its large DOM tree — and now its code chunk as well — stays out
  // of the first-paint task. All panel state lives in App, and the deck
  // is a fixed overlay (the canvas is absolute inset-0), so the swap
  // causes no layout shift.
  const [panelReady, setPanelReady] = React.useState(false);
  React.useEffect(() => {
    // Phase DK step A: the panel now mounts only after the scene has
    // rendered its first frame ('kalokagathia:first-frame', dispatched by
    // both the WebGL scene and the CPU fallback) and an idle window opens
    // (hard cap 800ms, mirroring lib/lazyStarterLibrary). Mounting renders
    // the React.lazy ControlPanel, which starts the chunk download at
    // that point instead of in the initial bundle.
    let cancelled = false;
    let idleId = 0;
    let timer = 0;
    let fallbackTimer = 0;
    let scheduled = false;
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      const win = window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleId = win.requestIdleCallback(() => { if (!cancelled) setPanelReady(true); }, { timeout: 800 });
      } else {
        timer = window.setTimeout(() => { if (!cancelled) setPanelReady(true); }, 250);
      }
    };
    window.addEventListener('kalokagathia:first-frame', schedule, { once: true });
    // FIX-S5-LOCK (B-2): the first-frame event was the only
    // path to panelReady — if the scene never dispatches it
    // (a renderer that fails before its first frame), the
    // control deck never mounts and the app is a dead
    // canvas. A bounded fallback runs the same schedule
    // after 3s; the event path clears it when it fires
    // first, and schedule() itself is idempotent.
    fallbackTimer = window.setTimeout(schedule, 3000);
    return () => {
      cancelled = true;
      window.removeEventListener('kalokagathia:first-frame', schedule);
      window.clearTimeout(fallbackTimer);
      const win = window as unknown as { cancelIdleCallback?: (id: number) => void };
      if (idleId) win.cancelIdleCallback?.(idleId);
      if (timer) window.clearTimeout(timer);
    };
  }, []);
  // CPU fallback (2026-11-15): on software renderers / missing WebGL
  // (or when forced manually / via ?cpu=1) the WebGL canvas is not
  // mounted at all and the Canvas 2D degraded renderer takes its place.
  // The deck, shelf and transport below are untouched either way.
  const cpuFallback = useCpuFallback();
  // UI shell stage 2: the root owns the pin state (persisted in
  // kalokagathia.edgePins.v2 via lib/shellPinStore.ts) and the transient hover state for all
  // edges; the effective open state handed to the deck and used
  // for the grid tracks is pinned OR hovered. The sheet's pin is the
  // App-owned isOpen (controlPanelProps); its hover record (set by
  // hover, or by openEdge('sheet') for a command / keyboard / click
  // open) opens the sheet on desktop widths (sheetOpen below), and
  // the deck also reports it for the auto-fade. Plain setState on
  // toggle — layout open/close does not run inside a View Transition
  // (stage-1 sheet decision 6); the grid track transition animates
  // instead.
  const [edgePins, setEdgePins] = React.useState<ShellEdgeState>(loadEdgePins);
  // REVIEW2-S5-CLEANUP (C-3): the pins persistence write lives in
  // the event handlers, not inside the setEdgePins updater —
  // updaters must stay pure (StrictMode may evaluate them more
  // than once, multiplying the write). Handlers read the current
  // pins from this mirror, refreshed on every render and updated
  // synchronously by the handlers themselves, so back-to-back
  // toggles still compose exactly.
  const edgePinsRef = React.useRef(edgePins);
  edgePinsRef.current = edgePins;
  const persistEdgePins = React.useCallback((next: ShellEdgeState) => {
    writeShellPins({ header: next.header, rail: next.rail, shelf: next.shelf });
  }, []);
  const [edgeHover, setEdgeHover] = React.useState<Record<ShellHoverEdge, boolean>>({
    header: false,
    rail: false,
    shelf: false,
    sheet: false,
    transport: false,
  });
  const edgeCloseTimers = React.useRef<Partial<Record<ShellHoverEdge, number>>>({});
  const edgeHoverRef = React.useRef(edgeHover);
  edgeHoverRef.current = edgeHover;
  // UI prototype stage 1 / K: an explicit close (the chevron button)
  // while the pointer is still over the edge would be undone by the
  // very next mouseenter on the stowed strip that replaces the panel.
  // A closed edge therefore ignores hover-open until the pointer has
  // left that edge once (a leave event, or a pointer move whose target
  // is outside every [data-mg-edge="<edge>"] element — see the
  // document listener below, which also covers an edge that unmounted
  // under the pointer and so never reports its leave).
  const edgeSuppressed = React.useRef<Partial<Record<ShellHoverEdge, boolean>>>({});
  // A command-opened sheet (rail tab, B, palette, reveal) gets a short
  // grace before the canvas-fold below may act, so the pointer can
  // travel across the canvas to the sheet (1200ms, prototype value).
  const sheetFoldGraceUntil = React.useRef(0);
  // UI prototype stage 4 / item 2 (decided): a sheet opened from the
  // keyboard (B, or any command whose triggering input was a key — the
  // palette's Enter, Enter/Space on a focused control, the settings
  // search's Enter) is NOT auto-folded. Only a pointer-origin open
  // (hover, or a click on a strip / tab / palette row) keeps the stage-1
  // auto-fold. The origin of the current transient open is recorded
  // when the sheet goes from closed to open (a keyboard open on an
  // already open sheet upgrades it to keyboard-held) and is cleared when
  // the sheet closes (close button, B, Esc). The ref is what the fold
  // paths read; the state mirror only feeds data-sheet-open-origin on
  // the root so the origin is observable.
  type SheetOpenOrigin = 'keyboard' | 'pointer' | 'hover';
  const sheetOpenOriginRef = React.useRef<SheetOpenOrigin | null>(null);
  const [sheetOpenOrigin, setSheetOpenOriginState] = React.useState<SheetOpenOrigin | null>(null);
  const setSheetOpenOrigin = React.useCallback((origin: SheetOpenOrigin | null) => {
    sheetOpenOriginRef.current = origin;
    setSheetOpenOriginState(origin);
  }, []);
  // Input-modality tracker: the last trusted keydown / pointerdown seen
  // (capture phase, so it runs before any handler that opens the sheet).
  // A command open with no explicit origin counts as keyboard when the
  // latest input was a key within the last second.
  const lastInput = React.useRef<{ kind: 'keyboard' | 'pointer'; at: number }>({ kind: 'pointer', at: 0 });
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.isTrusted) return;
      lastInput.current = { kind: 'keyboard', at: performance.now() };
    };
    const onPointer = (event: PointerEvent) => {
      if (!event.isTrusted) return;
      lastInput.current = { kind: 'pointer', at: performance.now() };
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, []);
  const resolveOpenOrigin = (explicit?: 'keyboard' | 'pointer'): 'keyboard' | 'pointer' => {
    if (explicit) return explicit;
    const last = lastInput.current;
    return last.kind === 'keyboard' && performance.now() - last.at < 1000 ? 'keyboard' : 'pointer';
  };
  const handleEdgeHoverChange = React.useCallback((edge: ShellHoverEdge, hovering: boolean) => {
    // Hover-open is a desktop behaviour: at ≤640px the deck is the
    // touch overlay and its edges stay click-driven, exactly as in
    // stage 1 (a tap has no reliable enter/leave pair).
    if (typeof window !== 'undefined' && !window.matchMedia(DESKTOP_MEDIA_QUERY).matches) return;
    if (hovering && edgeSuppressed.current[edge]) return;
    if (!hovering) edgeSuppressed.current[edge] = false;
    // Stage 4 / item 2: a keyboard-opened sheet ignores the hover
    // leave (no delayed close); it closes only on an explicit close.
    if (edge === 'sheet' && !hovering && sheetOpenOriginRef.current === 'keyboard') return;
    if (edge === 'sheet' && hovering && !edgeHoverRef.current.sheet && sheetOpenOriginRef.current === null) {
      setSheetOpenOrigin('hover');
    }
    const timers = edgeCloseTimers.current;
    if (timers[edge]) {
      window.clearTimeout(timers[edge]);
      timers[edge] = undefined;
    }
    if (hovering) {
      setEdgeHover((prev) => (prev[edge] ? prev : { ...prev, [edge]: true }));
    } else {
      // Delayed close (320ms — the confirmed prototype's value):
      // skimming an edge or crossing between handle and panel must
      // not slam it shut.
      timers[edge] = window.setTimeout(() => {
        setEdgeHover((prev) => (prev[edge] ? { ...prev, [edge]: false } : prev));
      }, 320);
    }
  }, [setSheetOpenOrigin]);
  // UI shell stage 3c: the top panel (camera / background quick
  // groups under the always bar) is transient UI state owned here
  // because it sizes the top grid track. It is not persisted and no
  // config key is involved; closing all edges (Esc) also closes it.
  const [topPanelOpen, setTopPanelOpen] = React.useState(false);
  const toggleTopPanel = React.useCallback(() => {
    setTopPanelOpen((prev) => !prev);
  }, []);
  // COMMAND-PALETTE-TRACK (2026-12-10): the command palette's open
  // state lives here because it sizes a dedicated palette track in
  // the root grid — the card sits in that track under the top bar
  // instead of overlaying the canvas on a scrim. Transient UI state
  // like topPanelOpen: not persisted and no config key is involved.
  // The palette reports its visible result count; the track is the
  // card chrome plus one row per visible result, capped at
  // PALETTE_STAGE_MAX_ROWS rows and at 34dvh of list height, plus
  // the card's 8px bottom margin inside the track.
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [paletteVisibleRows, setPaletteVisibleRows] = React.useState(PALETTE_STAGE_MAX_ROWS);
  const handlePaletteOpenChange = React.useCallback((open: boolean) => {
    setPaletteOpen(open);
  }, []);
  const handlePaletteVisibleCountChange = React.useCallback((count: number) => {
    setPaletteVisibleRows(Math.max(1, Math.min(PALETTE_STAGE_MAX_ROWS, count)));
  }, []);
  // SETTINGS-PAGE-TRACK: the settings page's open state also lives
  // here (the same placement as the top panel above): at ≥641px the
  // page is a surface inside a right-edge grid track, so the layout
  // root needs the state to size that track — opening the page
  // shrinks the scene cell instead of covering the canvas (the
  // standing rule: drawn content must never be hidden). Transient
  // UI state like the top panel's: not persisted, no config key.
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const toggleEdgePin = React.useCallback((key: keyof ShellEdgeState) => {
    const next = { ...edgePinsRef.current, [key]: !edgePinsRef.current[key] };
    edgePinsRef.current = next;
    setEdgePins(next);
    persistEdgePins(next);
  }, [persistEdgePins]);
  const setSheetOpenRef = React.useRef(controlPanelProps.setIsOpen);
  setSheetOpenRef.current = controlPanelProps.setIsOpen;
  // Esc closes everything (stage-2 acceptance): hover opens end, pins
  // are released and the sheet closes — the confirmed prototype's
  // semantics. Pin state after Esc is the all-unpinned state, which is
  // also what gets persisted.
  const closeAllEdges = React.useCallback(() => {
    Object.values(edgeCloseTimers.current).forEach((timer) => {
      if (timer) window.clearTimeout(timer);
    });
    edgeCloseTimers.current = {};
    setTopPanelOpen(false);
    setEdgeHover({ header: false, rail: false, shelf: false, sheet: false, transport: false });
    setSheetOpenOrigin(null);
    const pins = edgePinsRef.current;
    if (pins.header || pins.rail || pins.shelf) {
      const next: ShellEdgeState = { header: false, rail: false, shelf: false };
      edgePinsRef.current = next;
      setEdgePins(next);
      persistEdgePins(next);
    }
    setSheetOpenRef.current(false);
  }, [persistEdgePins, setSheetOpenOrigin]);
  const closeAllEdgesRef = React.useRef(closeAllEdges);
  closeAllEdgesRef.current = closeAllEdges;
  // UI prototype stage 1 / A + K: open and close are separate from the
  // pin. On desktop an explicit open (a strip click, a rail tab, B, the
  // palette, a reveal) is a transient open — the same state a hover
  // produces — so it folds again once the pointer leaves for the
  // canvas; only a pin keeps an edge open. Below 641px there is no
  // hover, so open/close keep the stage-1 click semantics (the pin /
  // the App-owned isOpen is the open state there).
  const isDesktopNow = () => typeof window === 'undefined' || window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
  const openEdge = React.useCallback((edge: ShellHoverEdge, origin?: 'keyboard' | 'pointer') => {
    if (!isDesktopNow()) {
      if (edge === 'sheet') setSheetOpenRef.current(true);
      else if (edge !== 'transport' && !edgePinsRef.current[edge]) toggleEdgePin(edge);
      return;
    }
    edgeSuppressed.current[edge] = false;
    if (edge === 'sheet') {
      sheetFoldGraceUntil.current = performance.now() + 1200;
      // Stage 4 / item 2: record where this open came from. Keyboard
      // always wins (it upgrades an already open sheet); a pointer open
      // only sets the origin when the sheet was closed.
      const resolved = resolveOpenOrigin(origin);
      if (resolved === 'keyboard') setSheetOpenOrigin('keyboard');
      else if (!edgeHoverRef.current.sheet) setSheetOpenOrigin('pointer');
    }
    const timers = edgeCloseTimers.current;
    if (timers[edge]) {
      window.clearTimeout(timers[edge]);
      timers[edge] = undefined;
    }
    setEdgeHover((prev) => (prev[edge] ? prev : { ...prev, [edge]: true }));
  }, [toggleEdgePin, setSheetOpenOrigin]);
  const closeEdge = React.useCallback((edge: ShellHoverEdge) => {
    const timers = edgeCloseTimers.current;
    if (timers[edge]) {
      window.clearTimeout(timers[edge]);
      timers[edge] = undefined;
    }
    if (isDesktopNow()) edgeSuppressed.current[edge] = true;
    setEdgeHover((prev) => (prev[edge] ? { ...prev, [edge]: false } : prev));
    if (edge === 'sheet') {
      setSheetOpenOrigin(null);
      setSheetOpenRef.current(false);
    } else if (edge !== 'transport' && edgePinsRef.current[edge]) toggleEdgePin(edge);
  }, [toggleEdgePin, setSheetOpenOrigin]);
  // Document-level pointer watcher (passive, ref checks only):
  //  - releases a K-suppression once the pointer is outside that edge;
  //  - folds a transiently opened sheet once the pointer is over the
  //    scene (a command-opened sheet never saw a mouseenter, so it has
  //    no mouseleave to fold it — the canvas is "away from the edge").
  //    The usual 320ms delayed close applies, and entering the sheet
  //    cancels it.
  React.useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const suppressed = edgeSuppressed.current;
      (Object.keys(suppressed) as ShellHoverEdge[]).forEach((edge) => {
        if (suppressed[edge] && !target?.closest(`[data-mg-edge="${edge}"]`)) suppressed[edge] = false;
      });
      if (
        edgeHoverRef.current.sheet
        && sheetOpenOriginRef.current !== 'keyboard'
        && !edgeCloseTimers.current.sheet
        && performance.now() >= sheetFoldGraceUntil.current
        && target?.closest('.mg-scene-cell')
        && !target.closest('[data-mg-edge]')
        // R6 F-04: keyboard focus inside the sheet keeps it open.
        && shouldFoldSheetOnPointer(focusVisibleWithin(document.querySelector('.mg-sheet')))
      ) {
        handleEdgeHoverChange('sheet', false);
      }
    };
    document.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => document.removeEventListener('pointermove', onPointerMove);
  }, [handleEdgeHoverChange]);
  // TOUCH-TRANSPORT-FIX (unit 4): a transport bar opened by a tap
  // (≥641px on a touch device: a phone in landscape, a tablet) has no
  // reliable mouseleave to fold it. A touch / pen press outside the
  // transport and the sheet folds it through the usual 320ms delayed
  // close — the same path a mouse leave takes. Mouse input is ignored
  // here, so the desktop hover behaviour is unchanged.
  React.useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' || !edgeHoverRef.current.transport) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-mg-edge="transport"], [data-mg-edge="sheet"]')) return;
      handleEdgeHoverChange('transport', false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [handleEdgeHoverChange]);
  // R6 F-05: Esc context for the window-level handler (filled in once
  // paletteOpen / cinema exist, below).
  const escapeCtxRef = React.useRef({ paletteOpen: false, cinema: false });
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldCloseAllEdgesOnEscape(event, escapeCtxRef.current)) return;
      closeAllEdgesRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  React.useEffect(() => () => {
    Object.values(edgeCloseTimers.current).forEach((timer) => {
      if (timer) window.clearTimeout(timer);
    });
  }, []);
  const edges: ShellEdgeState = {
    header: edgePins.header || edgeHover.header,
    rail: edgePins.rail || edgeHover.rail,
    shelf: edgePins.shelf || edgeHover.shelf,
  };
  // R5-V6: the top panel lives inside the header, so it ends with the
  // header's open state. Without this the independent flag survived the
  // header folding and brought the panel back (154px track) the next time
  // the pointer merely touched the header. Only the open -> folded edge
  // closes it: a command-palette toggle made while the header is stowed
  // is left as it was.
  const headerWasOpenRef = React.useRef(false);
  React.useEffect(() => {
    if (headerWasOpenRef.current && !edges.header) setTopPanelOpen(false);
    headerWasOpenRef.current = edges.header;
  }, [edges.header]);
  // BOTTOMBAR-STOW: the transport bar stows like the other edges.
  // Its open state is hover-only on desktop (no pin), and below the
  // desktop width it is forced open — the strip is never rendered
  // there, so the full bar stays permanently visible exactly as
  // before (the decided mobile form). The width is subscribed via
  // matchMedia so crossing the 641px boundary re-derives it.
  const [desktopWidth, setDesktopWidth] = React.useState<boolean>(
    () => typeof window === 'undefined' || window.matchMedia('(min-width: 641px)').matches,
  );
  React.useEffect(() => {
    const mq = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const onChange = () => {
      setDesktopWidth(mq.matches);
      // R5-F17: hover is a desktop-only state. When the viewport leaves
      // desktop width (resize, rotation) no leave event will ever
      // arrive for an edge that was hover-open, and handleEdgeHoverChange
      // returns early at this width, so the hover record is cleared here
      // together with its pending close timers and K-suppressions.
      if (!mq.matches) {
        Object.values(edgeCloseTimers.current).forEach((timer) => {
          if (timer) window.clearTimeout(timer);
        });
        edgeCloseTimers.current = {};
        edgeSuppressed.current = {};
        setEdgeHover((prev) => (Object.values(prev).some(Boolean) ? NO_EDGE_HOVER : prev));
      }
    };
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  // UI prototype stage 1 / A: the transport also stays raised while the
  // pointer is in the sheet, so the sheet does not drop by the
  // transport's open/stowed difference under the pointer.
  const transportOpen = edgeHover.transport || edgeHover.sheet || !desktopWidth;
  const [sheetHeightVh, setSheetHeightVh] = React.useState<number | null>(loadSheetHeight);
  const [sheetDragging, setSheetDragging] = React.useState(false);
  // UI prototype stage 2 / I: content-fitted default sheet height (px),
  // reported by the deck while no height has been dragged. Capped at
  // the former fixed default 30dvh in the track below, so the sheet
  // can only get shorter than before, never taller.
  const [sheetAutoPx, setSheetAutoPx] = React.useState<number | null>(null);
  // UI prototype stage 2 / E: the settings corner takes its own grid
  // column at ≥641px (styles.css). (settingsOpen itself is declared
  // above with the other track states — SETTINGS-PAGE-TRACK.)
  const [cinema, setCinema] = React.useState(false);
  escapeCtxRef.current = { paletteOpen, cinema };
  // #304-3 composition (landing judgment (a)): the cinema-linked
  // close of the settings track is NOT taken — the track width and
  // the root class key off settingsOpen directly (the product form
  // pinned by settings-page-track). settingsTrackOpen remains only
  // as a layoutSignature component, so a cinema toggle still runs
  // the scene freeze like any other layout change.
  const settingsTrackOpen = settingsOpen && !cinema;
  // UI prototype stage 1 / A: the sheet folds like the other edges.
  // Its effective open state is pinned (the App-owned isOpen, now only
  // set by the sheet's pin button and by the ≤640px click path) OR
  // hovered/transiently opened (the transport's 詳細 control on hover
  // or click, rail tabs, B, the palette). On desktop the transient
  // part folds when the pointer leaves for the canvas.
  const sheetOpen = controlPanelProps.isOpen || (desktopWidth && edgeHover.sheet);
  // Stage 4 / item 2: whatever ended the transient open (delayed hover
  // close, canvas fold, close button, Esc) also ends its origin.
  React.useEffect(() => {
    if (!edgeHover.sheet && sheetOpenOriginRef.current !== null) setSheetOpenOrigin(null);
  }, [edgeHover.sheet, setSheetOpenOrigin]);
  // UI prototype stage 1 / D: the header is two rows. Row 1 (title,
  // tier, Basic/Pro, 3D/2D) is the open header; row 2 (the rest) shows
  // while the pointer / focus is on the header, while the top panel
  // (whose toggle lives in row 2) is open, and always below 641px
  // (no hover there).
  const headerRow2 = edges.header && (edgeHover.header || topPanelOpen || !desktopWidth);
  // Delayed follow (stage-1 sheet, item 4): while the grid tracks
  // animate (0.22s) the scene wrapper keeps its current pixel size, so
  // the WebGL / CPU canvases are not re-allocated mid-animation; when
  // the animation completes the wrapper is released and the renderers
  // follow the new cell size exactly once per open/close. During a
  // sheet-height drag the signature keeps changing, which keeps the
  // freeze alive until 280ms after the last move.
  const sceneFreezeRef = React.useRef<HTMLDivElement>(null);
  const [frozenSceneSize, setFrozenSceneSize] = React.useState<{ width: number; height: number } | null>(null);
  // (Union of both sides: UI prototype stage 2 / E adds headerRow2,
  // sheetAutoPx and settingsTrackOpen; COMMAND-PALETTE-TRACK and
  // SETTINGS-PAGE-TRACK add the palette parts and the settingsOpen
  // tail both product tests pin. The order of the parts does not
  // matter — the signature is only compared for change.)
  const layoutSignature = `${edges.header}|${headerRow2}|${edges.rail}|${edges.shelf}|${sheetOpen}|${sheetHeightVh}|${sheetAutoPx}|${settingsTrackOpen}|${topPanelOpen}|${transportOpen}|${paletteOpen}|${paletteVisibleRows}|${settingsOpen}`;
  const layoutSignatureRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (layoutSignatureRef.current === layoutSignature) return;
    const firstSeen = layoutSignatureRef.current === null;
    layoutSignatureRef.current = layoutSignature;
    if (firstSeen) return;
    // FIX-S5-LOCK (B-3): the signature is consumed at this
    // point, so every exit below must either arm a fresh
    // freeze with its release timer or release a freeze
    // left over from the previous change. The early
    // returns used to strand a previous freeze forever:
    // the prior run's cleanup had already cleared its
    // release timer, and the bailing run armed no new one
    // (the scene wrapper then kept a stale pixel size
    // indefinitely).
    const release = () => { setFrozenSceneSize(null); };
    if (typeof window === 'undefined') { release(); return; }
    if (!window.matchMedia(DESKTOP_MEDIA_QUERY).matches) { release(); return; }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { release(); return; }
    const el = sceneFreezeRef.current;
    if (!el) { release(); return undefined; }
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) { release(); return undefined; }
    setFrozenSceneSize({ width: rect.width, height: rect.height });
    const timer = window.setTimeout(() => setFrozenSceneSize(null), 280);
    return () => window.clearTimeout(timer);
  }, [layoutSignature]);
  // #445 (FIX-REMOUNT-CONTEXT-CREATION): a WebGL context
  // creation refusal on the main scene's canvas is
  // reported to the recovery layer. The refusal's own
  // signal is the canvas's webglcontextcreationerror
  // event — the renderer constructor's throw is caught
  // by the scene error boundary (or unmounts the Canvas
  // under it), and nothing else in the product hears
  // about it: in #444's identification the episode then
  // sat out the whole 6 s observation window on that
  // single attempt. The listener sits on the document in
  // the capture phase and scopes itself, at event time,
  // to canvases inside the scene wrapper (the compare
  // preview's canvases live outside it), so it survives
  // the wrapper's key-driven remounts below. Only a
  // rebuild's C08 wait acts on it; the layer's in-window
  // creation retry then re-asks for the mount, and the
  // wrapper's key (generation + mountAttempt) remounts
  // the wrapper — boundary included — for the fresh
  // attempt.
  React.useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onCreationError = (event: Event): void => {
      const host = sceneFreezeRef.current;
      if (!host) return;
      if (!(event.target instanceof Node)) return;
      if (!host.contains(event.target)) return;
      const snapshot = getCanvasRecoverySnapshot();
      if (snapshot.phase !== 'rebuilding-c08') return;
      // #470 stage 1 (FIX-470-CREATION-JOURNAL): the
      // refused canvas element's own size rides along
      // as journal detail — which size was asked for
      // is part of separating a refusal's circumstances.
      const refusedCanvas = event.target as Partial<HTMLCanvasElement>;
      noteCanvasRecoveryContextCreationFailed(
        snapshot.generation,
        (event as WebGLContextEvent).statusMessage || 'webglcontextcreationerror',
        {
          canvasWidth: typeof refusedCanvas.width === 'number' ? refusedCanvas.width : undefined,
          canvasHeight: typeof refusedCanvas.height === 'number' ? refusedCanvas.height : undefined,
        },
      );
    };
    document.addEventListener('webglcontextcreationerror', onCreationError, true);
    return () => {
      document.removeEventListener('webglcontextcreationerror', onCreationError, true);
    };
  }, []);
  // Grid track sizes (styles.css, stage-1 block). Open edges take their
  // full geometry (root pad 12 + panel + gap 8); closed edges take a
  // track sized to their collapsed strip plus its margins, so the
  // strip sits inside its own track instead of overflowing the scene
  // cell (REVIEW2 S5/E-2, the same rule S2-E2-FIX applied to the
  // transport: an edge never overlaps the canvas, even stowed). The
  // closed sizes are margin + strip + margin from styles.css and
  // controlPanelChrome; the CURRENT values are the stage 1 / B ones
  // listed below (R5-F12: 28px top, 26px rail, 26px shelf, 26px
  // transport — the earlier 48 / 46 / 50 / 38 figures no longer
  // apply). The sheet track
  // mirrors the panel height rule (min(--mg-sheet-h, 880px)) plus its
  // 8px top margin. The transport track was permanently 68px
  // (8 + 48 + 12), sheet open or closed (S2-E2-FIX, 2026-12-02): the
  // stage-1 form made it in-flow only while the sheet was open and let
  // the scene cell span down over it while closed, which the E-2 rule
  // (the transport never overlaps the canvas, even stowed) forbids —
  // the shipcheck measured a 48.0px overlap on the real GPU.
  // BOTTOMBAR-STOW keeps that rule and gives the transport the same
  // stowed form as the other edges: open it is 68px (8 + 48 + 12);
  // stowed it was first 38px (8 + 18 strip + 12) and is now 26px
  // (stage 1 / B below), so the strip sits inside its own track and
  // the scene cell grows instead of being covered.
  // UI prototype stage 1 / B: the stowed strips lose their frame,
  // shadow and glass (styles.css .mg-edge-stowed, ≥641px) and shrink,
  // so the stowed tracks shrink with them — strip + margins:
  //   top       5 + 18 + 5  = 28px (was 48)
  //   rail      6 + 16 + 4  = 26px (was 46)
  //   shelf     4 + 16 + 6  = 26px (was 50)
  //   transport 4 + 16 + 6  = 26px (was 38)
  // The strips still sit inside their own tracks (E-2 rule kept: no
  // edge overlaps the canvas, even stowed).
  // UI prototype stage 1 / D: the open header is 60px with row 1 only
  // (12 + 40 + 8), 96px with row 2 (12 + 40 + 36 + 8), and the top
  // panel adds its measured 58px under row 2 as before (118 − 60).
  // UI prototype stage 2 / I: with no dragged height the sheet height is
  // its measured content, capped at the former 30dvh default (null
  // measurement = the former 30dvh exactly).
  const sheetHeightExpr = sheetHeightVh != null
    ? `${sheetHeightVh}dvh`
    : sheetAutoPx != null ? `${sheetAutoPx}px, 30dvh` : '30dvh';
  // UI prototype stage 2 / E: the settings corner column. It sits right
  // of the shelf column and spans the scene + sheet rows. (The
  // prototype's width was clamp(560px, 46vw, 860px) + 12px; the
  // product form below is clamp(400px, 40vw, 680px) —
  // SETTINGS-PAGE-TRACK.)
  const shellTrackStyle = {
    // Stage 3c + UI prototype stage 1 / D: the top track grows by
    // the top panel's height when the panel is open; with row 2
    // shown it is 96px (12 + 40 + 36 + 8), 154px with the top panel
    // added, 60px with row 1 only, and the stowed strip takes 28px
    // (stage 1 / B sizes above).
    '--mg-track-top': edges.header ? (headerRow2 ? (topPanelOpen ? '154px' : '96px') : '60px') : '28px',
    '--mg-track-palette': paletteOpen ? `calc(${PALETTE_CHROME_PX + 8}px + min(${paletteVisibleRows * PALETTE_ROW_PX}px, 34dvh))` : '0px',
    '--mg-track-rail': edges.rail ? '72px' : '26px',
    // UI prototype stage 9 / item 1: the open shelf track widened
    // 340px -> 440px (anchor 320 -> 420 + margins 8 / 12); the scene
    // cell shrinks, the shelf does not overlay the canvas. (The
    // shelf's panel is the 420px anchor, not the earlier 320px.)
    '--mg-track-shelf': edges.shelf ? '440px' : '26px',
    '--mg-track-sheet': sheetOpen ? `calc(min(${sheetHeightExpr}, 880px) + 8px)` : '0px',
    '--mg-track-transport': transportOpen ? '68px' : '26px',
    // SETTINGS-PAGE-TRACK: the settings track (right edge, right of
    // the shelf column) is 0px while the page is closed — the page
    // is not rendered then, so nothing overflows the scene cell.
    // Open, it takes clamp(400px, 40vw, 680px): wide enough for the
    // index surface's label + control rows (the earlier 320px shelf
    // panel was too narrow for them), capped so the scene keeps the
    // majority of wide viewports. The width is a transient layout
    // value held here, like the other track sizes — not persisted.
    // (#304-3 composition, landing judgment (a): the prototype's
    // wider calc(clamp(560px, 46vw, 860px) + 12px) form and its
    // cinema-linked close are not taken; the product form above is
    // the one settings-page-track pins.)
    '--mg-track-settings': settingsOpen ? 'clamp(400px, 40vw, 680px)' : '0px',
    // R5-F14: the root reads displayConfig like the scene does, so the
    // two cannot disagree while config and displayConfig differ.
    ...(displayConfig.backgroundHex ? { backgroundColor: displayConfig.backgroundHex } : {}),
  } as React.CSSProperties;
  // Safe mode (Phase 15, Abyssal B): boot the crash-flag ladder
  // once per page load (idempotent). A previous session that never
  // reached its survival point advances the ladder one step.
  bootSafeMode();
  const safeMode = useSafeMode();
  const flip3dGrainsDowngrade = useFlip3dGrainsDowngrade();
  const velocityUnitDowngrade = useVelocityUnitDowngrade();
  const extensionProjectNotice = useExtensionProjectNotice();
  const gpuHealth = useGpuDeviceHealth();
  // Canvas-remount recovery (FIX-GS16-RECOVERY-U2-REBUILD):
  // the layout keys the main scene by the recovery layer's
  // generation, so the layer's rebuild request remounts the
  // Canvas (and only the main scene — the compare preview
  // below is not keyed).
  const canvasRecovery = useCanvasRecovery();
  // #470 stage 1 (FIX-470-CREATION-JOURNAL): the
  // layout's own observation for the creation journal.
  // When the scene subtree's key below changes, the
  // previous subtree unmounts in the same commit; the
  // journal records when that commit landed, as the
  // product-side proxy for the old tree's release stage
  // (the browser's internal release completion is not
  // observable from product code). Observation only —
  // the note changes no recovery behaviour.
  const sceneSubtreeKey = `${canvasRecovery.generation}:${canvasRecovery.mountAttempt}`;
  const prevSceneSubtreeKeyRef = React.useRef(sceneSubtreeKey);
  React.useEffect(() => {
    if (prevSceneSubtreeKeyRef.current === sceneSubtreeKey) return;
    prevSceneSubtreeKeyRef.current = sceneSubtreeKey;
    noteCanvasRecoverySceneSubtreeReplaced(canvasRecovery.generation, canvasRecovery.mountAttempt);
  }, [sceneSubtreeKey, canvasRecovery.generation, canvasRecovery.mountAttempt]);
  // #470 supplement (FIX-470-CREATION-JOURNAL-DIAG-EXPOSURE):
  // the creation journal's read-only window surface,
  // installed only under ?diag=1 (the same gate as the
  // __kaloDiag hook and __kaloBench) so the real-GPU
  // confirmation kit can read an episode's journal. The
  // layout outlives the remounted scene subtree — the
  // __kaloDiag hook's home — so the surface stays
  // readable across a rebuild, including while a refused
  // creation leaves the scene unmounted. The surface is
  // a single reader and offers no write path; it is
  // removed on unmount. A non-diag run never reaches any
  // of this.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('diag') !== '1') return;
    installCreationJournalSurface();
    return () => {
      uninstallCreationJournalSurface();
    };
  }, []);
  const recoveryStage3 = useRecoveryStage3();
  // Same-context resume judgment (#530): the latest
  // judgment the runtime published for a same-context
  // restore; the notice below speaks only for the two
  // outcomes that lose the scene's place.
  const contextResume = useContextResumeNotice();
  // The resume notice is a button-less status banner (the
  // stack's status-banner form): it clears itself after a
  // dwell instead of taking a dismiss button.
  React.useEffect(() => {
    if (!contextResumeNoticeVisible(contextResume)) return;
    const timer = window.setTimeout(() => dismissContextResumeNotice(), 30000);
    return () => window.clearTimeout(timer);
  }, [contextResume]);
  // Scene boundary retry routing (#530): registered for
  // the 'scene' label (the boundary's call site keeps its
  // pinned bare form). While a WebGL loss episode is open,
  // the retry goes to the recovery layer instead of
  // remounting the subtree from scratch — a fresh mount
  // presupposes a fresh context, which is what a blocked
  // page refuses. The routing mirrors the health banner's
  // own actions: the third stage's manual reload when it
  // stands, the layer's rebuild while it can be requested,
  // otherwise hold (the layer is working; its own remount
  // recreates the boundary with the subtree). With no
  // episode open the retry keeps its classic form.
  React.useEffect(() => registerErrorBoundaryRetryOverride('scene', () => {
    if (!gpuHealth.webglLost && canvasRecovery.phase === 'idle') return false;
    if (canvasRecovery.phase === 'failed' && recoveryStage3.mode === 'manual') {
      requestRecoveryManualReload();
      return true;
    }
    if (canvasRecovery.canRequestRebuild) {
      requestCanvasRebuild();
      return true;
    }
    return true;
  }), [gpuHealth.webglLost, canvasRecovery.phase, canvasRecovery.canRequestRebuild, recoveryStage3.mode]);
  // (cinema state is declared above, next to the settings corner
  // state — UI prototype stage 2 / E.)
  const [hint, setHint] = React.useState(false);
  const [cursorIdle, setCursorIdle] = React.useState(false);
  const idleTimer = React.useRef<number | null>(null);
  // REVIEW2-S5-CLEANUP (E-6): the cinema hint's auto-hide timer
  // is owned here — re-entering cinema cancels the previous
  // timer instead of letting it hide the fresh hint early, and
  // unmount clears it so no setState lands after the layout
  // is gone.
  const hintTimer = React.useRef<number | null>(null);
  const flashHint = React.useCallback(() => {
    setHint(true);
    if (hintTimer.current != null) window.clearTimeout(hintTimer.current);
    hintTimer.current = window.setTimeout(() => {
      hintTimer.current = null;
      setHint(false);
    }, 2600);
  }, []);
  React.useEffect(() => () => {
    if (hintTimer.current != null) window.clearTimeout(hintTimer.current);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        setCinema(false);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (isTextEntryTarget(target)) return;
      if (event.key.toLowerCase() === 'h') {
        // R6 F-11: no auto-repeat flip-flop, and WCAG 2.1.4 opt-out.
        if (!shouldToggleCinemaOnH(event) || !singleKeyShortcutsEnabled()) return;
        if (!cinema) {
          flashHint();
          setCursorIdle(false);
        }
        setCinema(!cinema);
      } else if (event.key === 'Escape') {
        setCinema(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cinema, flashHint]);

  // Mobile/touch (item 9): cinema mode was keyboard-only (H key), which a
  // touch device cannot send. The deck's 鑑賞 button dispatches this event;
  // while in cinema on a small screen, tapping the canvas exits (the hint
  // text says so), since every overlay is pointer-events:none then.
  React.useEffect(() => {
    const onToggleCinema = () => {
      if (!cinema) {
        flashHint();
        setCursorIdle(false);
      }
      setCinema(!cinema);
    };
    window.addEventListener('kalokagathia:toggle-cinema', onToggleCinema);
    return () => window.removeEventListener('kalokagathia:toggle-cinema', onToggleCinema);
  }, [cinema, flashHint]);

  React.useEffect(() => {
    if (!cinema) return undefined;
    const arm = () => {
      if (idleTimer.current) window.clearTimeout(idleTimer.current);
      idleTimer.current = window.setTimeout(() => setCursorIdle(true), 2500);
    };
    const onMove = () => {
      setCursorIdle(false);
      arm();
    };
    arm();
    window.addEventListener('mousemove', onMove);
    return () => {
      window.removeEventListener('mousemove', onMove);
      if (idleTimer.current) window.clearTimeout(idleTimer.current);
    };
  }, [cinema]);

  return (
  <div
    onClick={() => {
      // Tap-to-exit cinema on small screens only (desktop keeps H / Esc and
      // click-through orbiting exactly as before).
      if (cinema && !window.matchMedia(DESKTOP_MEDIA_QUERY).matches) setCinema(false);
    }}
    style={shellTrackStyle}
    data-sheet-open-origin={sheetOpenOrigin ?? undefined}
    className={`mg-root relative w-full h-screen ${displayConfig.backgroundColor === 'white' ? 'bg-white' : 'bg-black'}${cinema ? ' mg-cinema' : ''}${cinema && cursorIdle ? ' cursor-none' : ''}${edges.header ? ' mg-header-open' : ''}${edges.rail ? ' mg-rail-open' : ''}${edges.shelf ? ' mg-shelf-open' : ''}${sheetOpen ? ' mg-sheet-open' : ''}${sheetDragging ? ' mg-shell-dragging' : ''}${settingsOpen ? ' mg-settings-open' : ''}`}>
    {/* R5-V2 / R5-F15: the five status banners share one stack. The
        stack is pointer-events-none so a banner can never swallow a
        wheel, drag or click meant for the canvas / header beneath it;
        only the two banners that carry buttons opt back in. It is a
        flex column, so a banner whose text wraps pushes the next one
        down instead of being overlapped (the previous per-banner
        `top` was a hand-added 36px per banner). Order, colours and
        actions are unchanged: safe mode, flip3d, velocity unit,
        extension project, GPU device. */}
    {(safeMode.level > 0 || flip3dGrainsDowngrade.active || velocityUnitDowngrade.active || extensionProjectNotice.active || gpuDeviceNoticeVisible(gpuHealth) || contextResumeNoticeVisible(contextResume)) && (
      <div
        data-testid="shell-notice-stack"
        className="pointer-events-none absolute left-1/2 top-2 z-[999] flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 flex-col items-center gap-1.5"
      >
        {safeMode.level > 0 && (
          <div role="status" className="pointer-events-auto flex max-w-full items-center gap-3 rounded border border-amber-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-amber-200">
            <span>
              {safeMode.crashedLastTime
                ? `${t('app.safeModePrefix')}${t('app.safeModeBanner', { level: safeMode.level, step: safeMode.step.name })}`
                : t('app.safeModeBannerPlain', { level: safeMode.level, step: safeMode.step.name })}
            </span>
            <button
              type="button"
              className="underline"
              onClick={() => { resetSafeMode(); window.location.reload(); }}
            >
              {t('app.returnToNormal')}
            </button>
          </div>
        )}
        {flip3dGrainsDowngrade.active && (
          <div role="status" className="flex max-w-full items-center gap-3 rounded border border-sky-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-sky-200">
            <span>{FLIP3D_GRAINS_DOWNGRADE_NOTICE}</span>
          </div>
        )}
        {velocityUnitDowngrade.active && (
          <div role="status" className="flex max-w-full items-center gap-3 rounded border border-sky-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-sky-200">
            <span>{velocityUnitDowngradeNotice(velocityUnitDowngrade)}</span>
          </div>
        )}
        {extensionProjectNotice.active && (
          <div role="status" className="flex max-w-full items-center gap-3 rounded border border-amber-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-amber-200">
            <span>{extensionProjectNoticeText(extensionProjectNotice)}</span>
          </div>
        )}
        {gpuDeviceNoticeVisible(gpuHealth) && (
          <div role="alert" className="pointer-events-auto flex max-w-full items-center gap-3 rounded border border-red-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-red-200">
            <span>
              {gpuHealth.webglLost
                ? canvasRecovery.rebuilding
                  ? t('app.webglRebuilding')
                  : canvasRecovery.phase === 'failed'
                    ? t('app.webglRebuildFailed')
                    : t('app.webglContextLost')
                : gpuHealth.webgpuLost
                  ? t('app.gpuDeviceLost')
                  : t('app.gpuUncapturedError')}
            </span>
            {gpuHealth.webglLost && canvasRecovery.phase === 'failed' && recoveryStage3.mode === 'manual' && (
              <button
                type="button"
                className="underline"
                onClick={() => requestRecoveryManualReload()}
              >
                {t('app.webglManualReloadAction')}
              </button>
            )}
            {gpuHealth.webglLost && canvasRecovery.canRequestRebuild && (
              <button
                type="button"
                className="underline"
                onClick={() => requestCanvasRebuild()}
              >
                {t('app.webglRebuildAction')}
              </button>
            )}
            {!gpuHealth.webglLost && (
              <button
                type="button"
                className="underline"
                onClick={() => dismissGpuDeviceNotice()}
              >
                {t('app.gpuNoticeDismiss')}
              </button>
            )}
          </div>
        )}
        {contextResumeNoticeVisible(contextResume) && contextResume.judgment && (
          <div role="status" className="flex max-w-full items-center gap-3 rounded border border-amber-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-amber-200">
            <span>
              {contextResume.judgment.outcome === 'resume-failed'
                ? t('app.webglResumeFailed', { reason: contextResume.judgment.reason ?? '' })
                : t('app.webglRestartedFromSeed')}
            </span>
          </div>
        )}

      </div>
    )}
    <div className="mg-scene-cell">
      <div
        key={sceneSubtreeKey}
        ref={sceneFreezeRef}
        className="mg-scene-freeze"
        style={frozenSceneSize ? { width: frozenSceneSize.width, height: frozenSceneSize.height } : undefined}
      >
      <AppErrorBoundary label="scene">
      {cpuFallback.active || safeMode.step.fallback ? (
        <CpuFallbackScene
          config={displayConfig}
          isPlaying={isPlaying}
          reason={cpuFallback.active ? cpuFallback.reason : 'safe-mode'}
          onExit={cpuFallback.active
            ? (cpuFallback.reason === 'query' ? null : () => setCpuFallbackSetting('off'))
            : () => { resetSafeMode(); window.location.reload(); }}
        />
      ) : (
        <AppScene
          key={canvasRecovery.generation}
          dynResEnabled
          audioRef={audioRef}
          config={displayConfig}
          interLayerContactAmount={getInterLayerContactAmount(displayConfig)}
          isPlaying={isPlaying}
          isSequencePlaying={isSequencePlaying}
          rendererRef={rendererRef}
          saveTrigger={saveTrigger}
          sequenceStepProgress={sequenceStepProgress}
          pointCloudCaptureRef={pointCloudCaptureRef}
        />
      )}
      </AppErrorBoundary>
      <AppComparePreview
        audioRef={audioRef}
        compareConfig={compareConfig}
        comparePreviewEnabled={comparePreviewEnabled}
        comparePreviewOrientation={comparePreviewOrientation}
        comparePreviewSlotIndex={comparePreviewSlotIndex}
        isPlaying={isPlaying}
        isSequencePlaying={isSequencePlaying}
        sequenceStepProgress={sequenceStepProgress}
      />
      </div>
      {/* UI shell stage 4: the auto-dismiss HUD lives in the scene
          cell (not the freeze wrapper, whose size is held during
          track animations) so it always hugs the visible scene
          area. Display-only, pointer-events:none. */}
      <ControlPanelHud />
    </div>
    {panelReady && (
      <AppErrorBoundary label="deck" placement="bottom">
      <React.Suspense fallback={null}>
        <ControlPanel
          {...controlPanelProps}
          shell={{
            edges,
            pinnedEdges: edgePins,
            onTogglePin: toggleEdgePin,
            onEdgeHoverChange: handleEdgeHoverChange,
            onOpenEdge: openEdge,
            onCloseEdge: closeEdge,
            sheetOpen,
            headerRow2,
            topPanelOpen,
            onToggleTopPanel: toggleTopPanel,
            transportOpen,
            paletteOpen,
            onPaletteOpenChange: handlePaletteOpenChange,
            onPaletteVisibleCountChange: handlePaletteVisibleCountChange,
            settingsOpen,
            onSettingsOpenChange: setSettingsOpen,
            sheetHeightVh,
            onSheetHeightVhChange: setSheetHeightVh,
            onSheetDragActiveChange: setSheetDragging,
            onSheetAutoHeightChange: setSheetAutoPx,
          }}
        />
      </React.Suspense>
      </AppErrorBoundary>
    )}
    {/* UI prototype stage 1 / C: the transport stream host renders
        nothing; it owns the canvas recorder and publishes its
        state to the transport band. STREAM-RELOCATE-TO-BAND
        (#310): this mount overturns STREAM-WIDGET-SHELF
        (2026-12-10), which had placed the stream section in the
        shelf's export cluster — the recorder's owner is this host
        now, and the shelf holds no stream state. (The mount was
        not taken in #304-3; the relocation was split off as this
        unit.) */}
    <TransportStreamHost rendererRef={rendererRef} />
    <AppExecutionDiagnosticsOverlay config={config} />
    {cinema && hint && (
      <div role="status" className="mg-cinema-hint pointer-events-none absolute bottom-6 left-1/2 z-[90] -translate-x-1/2 rounded-full border border-white/20 bg-black/55 px-4 py-2 text-[11px] tracking-wider text-white/85 backdrop-blur-md">
        {t('app.viewingModeHint')}
      </div>
    )}
  </div>
  );
};
