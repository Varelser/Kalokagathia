import React from 'react';
import type * as THREE from 'three';
import { AppScene } from './AppScene';
import { CpuFallbackScene } from './CpuFallbackScene';
import { setCpuFallbackSetting, useCpuFallback } from '../lib/cpuFallback';
import { bootSafeMode, resetSafeMode, useSafeMode } from '../lib/safeMode';
import { dismissGpuDeviceNotice, gpuDeviceNoticeVisible, useGpuDeviceHealth } from '../lib/gpuDeviceHealth';
import { requestCanvasRebuild, useCanvasRecovery } from '../lib/gpgpuCanvasRecovery';
import { requestRecoveryManualReload, useRecoveryStage3 } from '../lib/gpgpuRecoveryStage3';
import { useT } from '../lib/i18n';
import { FLIP3D_GRAINS_DOWNGRADE_NOTICE, useFlip3dGrainsDowngrade } from '../lib/flip3dAtlasDowngrade';
import { useVelocityUnitDowngrade, velocityUnitDowngradeNotice } from '../lib/velocityUnitDowngrade';
import { extensionProjectNoticeText } from '../lib/gpgpuExtensionProject';
import { useExtensionProjectNotice } from '../lib/useExtensionHooks';
import { AppComparePreview } from './AppComparePreview';
import { ControlPanelHud } from './controlPanelHud';
import { AppExecutionDiagnosticsOverlay } from './AppExecutionDiagnosticsOverlay';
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
 * in a new small localStorage key (kalokagathia.edgePins.v1); no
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

const EDGE_PINS_STORAGE_KEY = 'kalokagathia.edgePins.v1';
const loadEdgePins = (): ShellEdgeState => {
  const fallback: ShellEdgeState = { header: false, rail: false, shelf: false };
  try {
    const raw = localStorage.getItem(EDGE_PINS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ShellEdgeState>;
    return {
      header: parsed.header === true,
      rail: parsed.rail === true,
      shelf: parsed.shelf === true,
    };
  } catch {
    return fallback;
  }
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
  // kalokagathia.edgePins.v1) and the transient hover state for all
  // edges; the effective open state handed to the deck and used
  // for the grid tracks is pinned OR hovered. The sheet's pin is the
  // App-owned isOpen (controlPanelProps); its hover record is kept
  // (the deck still reports it for the auto-fade) but, since
  // BOTTOMBAR-STOW, it no longer opens the sheet. Plain setState on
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
    try {
      localStorage.setItem(EDGE_PINS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }, []);
  const [edgeHover, setEdgeHover] = React.useState<Record<ShellHoverEdge, boolean>>({
    header: false,
    rail: false,
    shelf: false,
    sheet: false,
    transport: false,
  });
  const edgeCloseTimers = React.useRef<Partial<Record<ShellHoverEdge, number>>>({});
  const handleEdgeHoverChange = React.useCallback((edge: ShellHoverEdge, hovering: boolean) => {
    // Hover-open is a desktop behaviour: at ≤640px the deck is the
    // touch overlay and its edges stay click-driven, exactly as in
    // stage 1 (a tap has no reliable enter/leave pair).
    if (typeof window !== 'undefined' && !window.matchMedia('(min-width: 641px)').matches) return;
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
  }, []);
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
    const pins = edgePinsRef.current;
    if (pins.header || pins.rail || pins.shelf) {
      const next: ShellEdgeState = { header: false, rail: false, shelf: false };
      edgePinsRef.current = next;
      setEdgePins(next);
      persistEdgePins(next);
    }
    setSheetOpenRef.current(false);
  }, [persistEdgePins]);
  const closeAllEdgesRef = React.useRef(closeAllEdges);
  closeAllEdgesRef.current = closeAllEdges;
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.metaKey || event.ctrlKey || event.altKey) return;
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
    const mq = window.matchMedia('(min-width: 641px)');
    const onChange = () => setDesktopWidth(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const transportOpen = edgeHover.transport || !desktopWidth;
  const [sheetHeightVh, setSheetHeightVh] = React.useState<number | null>(loadSheetHeight);
  const [sheetDragging, setSheetDragging] = React.useState(false);
  // BOTTOMBAR-STOW: the sheet opens only through its own controls
  // (the transport bar's 詳細 toggle, the rail tabs, B, the palette);
  // the stage-2 bottom-hover peek is removed — hovering the bottom
  // edge now raises the transport bar itself.
  const sheetOpen = controlPanelProps.isOpen;
  // Delayed follow (stage-1 sheet, item 4): while the grid tracks
  // animate (0.22s) the scene wrapper keeps its current pixel size, so
  // the WebGL / CPU canvases are not re-allocated mid-animation; when
  // the animation completes the wrapper is released and the renderers
  // follow the new cell size exactly once per open/close. During a
  // sheet-height drag the signature keeps changing, which keeps the
  // freeze alive until 280ms after the last move.
  const sceneFreezeRef = React.useRef<HTMLDivElement>(null);
  const [frozenSceneSize, setFrozenSceneSize] = React.useState<{ width: number; height: number } | null>(null);
  const layoutSignature = `${edges.header}|${edges.rail}|${edges.shelf}|${sheetOpen}|${sheetHeightVh}|${topPanelOpen}|${transportOpen}|${paletteOpen}|${paletteVisibleRows}|${settingsOpen}`;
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
    if (!window.matchMedia('(min-width: 641px)').matches) { release(); return; }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { release(); return; }
    const el = sceneFreezeRef.current;
    if (!el) { release(); return undefined; }
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) { release(); return undefined; }
    setFrozenSceneSize({ width: rect.width, height: rect.height });
    const timer = window.setTimeout(() => setFrozenSceneSize(null), 280);
    return () => window.clearTimeout(timer);
  }, [layoutSignature]);
  // Grid track sizes (styles.css, stage-1 block). Open edges take their
  // full geometry (root pad 12 + panel + gap 8); closed edges take a
  // track sized to their collapsed strip plus its margins, so the
  // strip sits inside its own track instead of overflowing the scene
  // cell (REVIEW2 S5/E-2, the same rule S2-E2-FIX applied to the
  // transport: an edge never overlaps the canvas, even stowed). The
  // closed sizes are margin + strip + margin from styles.css and
  // controlPanelChrome: top 12 + 28 (h-7 strip) + 8 = 48px, rail
  // 12 + 26 (w-[26px] strip) + 8 = 46px, shelf 8 + 30 (handle) + 12
  // = 50px. The sheet track
  // mirrors the panel height rule (min(--mg-sheet-h, 880px)) plus its
  // 8px top margin. The transport track was permanently 68px
  // (8 + 48 + 12), sheet open or closed (S2-E2-FIX, 2026-12-02): the
  // stage-1 form made it in-flow only while the sheet was open and let
  // the scene cell span down over it while closed, which the E-2 rule
  // (the transport never overlaps the canvas, even stowed) forbids —
  // the shipcheck measured a 48.0px overlap on the real GPU.
  // BOTTOMBAR-STOW keeps that rule and gives the transport the same
  // stowed form as the other edges: open it is 68px (8 + 48 + 12);
  // stowed the track is sized to the strip plus its margins,
  // 8 + 18 (h-[18px] strip) + 12 = 38px, so the strip sits inside
  // its own track and the scene cell grows by 30px instead of being
  // covered.
  const shellTrackStyle = {
    // Stage 3c: the top track grows by the top panel's height when
    // the panel is open (measured in the stage-3 probe; the panel is
    // one wrapped row of segment groups under the 40px bar).
    '--mg-track-top': edges.header ? (topPanelOpen ? '118px' : '60px') : '48px',
    '--mg-track-palette': paletteOpen ? `calc(${PALETTE_CHROME_PX + 8}px + min(${paletteVisibleRows * PALETTE_ROW_PX}px, 34dvh))` : '0px',
    '--mg-track-rail': edges.rail ? '72px' : '46px',
    '--mg-track-shelf': edges.shelf ? '340px' : '50px',
    '--mg-track-sheet': sheetOpen ? `calc(min(${sheetHeightVh != null ? `${sheetHeightVh}dvh` : '30dvh'}, 880px) + 8px)` : '0px',
    '--mg-track-transport': transportOpen ? '68px' : '38px',
    // SETTINGS-PAGE-TRACK: the settings track (right edge, right of
    // the shelf column) is 0px while the page is closed — the page
    // is not rendered then, so nothing overflows the scene cell.
    // Open, it takes clamp(400px, 40vw, 680px): wide enough for the
    // index surface's label + control rows (the shelf's 320px panel
    // is too narrow for them), capped so the scene keeps the
    // majority of wide viewports. The width is a transient layout
    // value held here, like the other track sizes — not persisted.
    '--mg-track-settings': settingsOpen ? 'clamp(400px, 40vw, 680px)' : '0px',
    ...(config.backgroundHex ? { backgroundColor: config.backgroundHex } : {}),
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
  const recoveryStage3 = useRecoveryStage3();
  const [cinema, setCinema] = React.useState(false);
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
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      if (event.key.toLowerCase() === 'h') {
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
      if (cinema && window.matchMedia('(max-width: 640px)').matches) setCinema(false);
    }}
    style={shellTrackStyle}
    className={`mg-root relative w-full h-screen ${config.backgroundColor === 'white' ? 'bg-white' : 'bg-black'}${cinema ? ' mg-cinema' : ''}${cinema && cursorIdle ? ' cursor-none' : ''}${edges.header ? ' mg-header-open' : ''}${edges.rail ? ' mg-rail-open' : ''}${edges.shelf ? ' mg-shelf-open' : ''}${sheetOpen ? ' mg-sheet-open' : ''}${sheetDragging ? ' mg-shell-dragging' : ''}${settingsOpen ? ' mg-settings-open' : ''}`}>
    {flip3dGrainsDowngrade.active && (
      <div
        className="absolute left-1/2 z-[999] flex -translate-x-1/2 items-center gap-3 rounded border border-sky-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-sky-200"
        style={{ top: safeMode.level > 0 ? 44 : 8 }}
      >
        <span>{FLIP3D_GRAINS_DOWNGRADE_NOTICE}</span>
      </div>
    )}
    {velocityUnitDowngrade.active && (
      <div
        className="absolute left-1/2 z-[999] flex -translate-x-1/2 items-center gap-3 rounded border border-sky-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-sky-200"
        style={{ top: (safeMode.level > 0 ? 44 : 8) + (flip3dGrainsDowngrade.active ? 36 : 0) }}
      >
        <span>{velocityUnitDowngradeNotice(velocityUnitDowngrade)}</span>
      </div>
    )}
    {extensionProjectNotice.active && (
      <div
        className="absolute left-1/2 z-[999] flex -translate-x-1/2 items-center gap-3 rounded border border-amber-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-amber-200"
        style={{ top: (safeMode.level > 0 ? 44 : 8) + (flip3dGrainsDowngrade.active ? 36 : 0) + (velocityUnitDowngrade.active ? 36 : 0) }}
      >
        <span>{extensionProjectNoticeText(extensionProjectNotice)}</span>
      </div>
    )}
    {gpuDeviceNoticeVisible(gpuHealth) && (
      <div
        className="absolute left-1/2 z-[999] flex -translate-x-1/2 items-center gap-3 rounded border border-red-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-red-200"
        style={{ top: (safeMode.level > 0 ? 44 : 8) + (flip3dGrainsDowngrade.active ? 36 : 0) + (velocityUnitDowngrade.active ? 36 : 0) + (extensionProjectNotice.active ? 36 : 0) }}
      >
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
    {safeMode.level > 0 && (
      <div className="absolute left-1/2 top-2 z-[999] flex -translate-x-1/2 items-center gap-3 rounded border border-amber-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-amber-200">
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
    <div className="mg-scene-cell">
      <div
        ref={sceneFreezeRef}
        className="mg-scene-freeze"
        style={frozenSceneSize ? { width: frozenSceneSize.width, height: frozenSceneSize.height } : undefined}
      >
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
      <React.Suspense fallback={null}>
        <ControlPanel
          {...controlPanelProps}
          shell={{
            edges,
            pinnedEdges: edgePins,
            onTogglePin: toggleEdgePin,
            onEdgeHoverChange: handleEdgeHoverChange,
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
            rendererRef,
          }}
        />
      </React.Suspense>
    )}
    {/* STREAM-WIDGET-SHELF (2026-12-10): the canvas stream UI is
        no longer mounted here as a floating pill over the scene;
        it lives in the shelf's export cluster and receives the
        renderer through the shell prop above. */}
    <AppExecutionDiagnosticsOverlay config={config} />
    {cinema && hint && (
      <div className="mg-cinema-hint pointer-events-none absolute bottom-6 left-1/2 z-[90] -translate-x-1/2 rounded-full border border-white/20 bg-black/55 px-4 py-2 text-[11px] tracking-wider text-white/85 backdrop-blur-md">
        {t('app.viewingModeHint')}
      </div>
    )}
  </div>
  );
};
