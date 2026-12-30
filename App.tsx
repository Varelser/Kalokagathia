import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { AppBodyScene } from './components/AppBodyScene';
import { AppModeGate } from './components/AppModeGate';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { safeApplySharedConfig } from './lib/safeApplySharedConfig';
import { LazyChunkBoundary } from './components/LazyChunkBoundary';
import { importWithRetry } from './lib/lazyImportRetry';

// Phase DK step C: the mode players are split out of the initial bundle.
// Only the player for the active mode is ever rendered (early returns
// below), so each becomes a lazy chunk fetched on demand for that mode.
// R1 M-1: transient import() failures are retried; a final failure is caught by
// LazyChunkBoundary at the render site below.
const AppEmbedPlayer = React.lazy(() =>
  importWithRetry(() => import('./components/AppEmbedPlayer')).then((m) => ({ default: m.AppEmbedPlayer })),
);
// R1 M-1: transient import() failures are retried; a final failure is caught by
// LazyChunkBoundary at the render site below.
const AppKioskPlayer = React.lazy(() =>
  importWithRetry(() => import('./components/AppKioskPlayer')).then((m) => ({ default: m.AppKioskPlayer })),
);
// R1 M-1: transient import() failures are retried; a final failure is caught by
// LazyChunkBoundary at the render site below.
const AppStreamPlayer = React.lazy(() =>
  importWithRetry(() => import('./components/AppStreamPlayer')).then((m) => ({ default: m.AppStreamPlayer })),
);
import { isEmbedMode } from './lib/embedMode';
import { isKioskMode } from './lib/kioskMode';
import { getStreamBackground, isStreamMode } from './lib/streamMode';
import { useKioskMode } from './lib/useKioskMode';
import type { ParticleConfig, PresetLibraryData, PresetRecord, PresetSequenceItem } from './types';
import {
  getInterLayerContactAmount,
  hasPersistedPresetRecords,
  hasPersistedPresetSequence,
  LIBRARY_SCOPE,
  loadInitialPrivateConfig,
  loadPresetSequence,
  normalizeConfig,
  presetSequenceEquals,
  PUBLIC_PRESET_LIBRARY,
} from './lib/appState';
import { loadStarterPresetLibrary, useStarterPresetLibraryState } from './lib/lazyStarterLibrary';
import { getHydratedPayload, useStorageHydrated } from './lib/storageDb';
import { hasPersistedProjectPayload, isRecoveredProject, loadProjectData } from './lib/projectState';
import { applySurfacePaintProjectBlock } from './lib/surfacePaintStore';
import { PROJECT_STORAGE_KEY } from './lib/projectStateShared';
import { quarantineRawPayload, restoreFailureMessage, tryRun } from './lib/bootRestoreGuard';
import { loadGeneratedPresetGuarded } from './lib/guardedGeneratedLoad';
import {
  SHARE_APPLY_FAILED_MESSAGE,
  SHARE_DECODE_FAILED_MESSAGE,
  SHARE_FETCH_FAILED_MESSAGE,
  recordShareFetchFailure,
  runShareApply,
  type ShareFailureCounter,
} from './lib/shareApplyGuard';
import { useStableCallbacks } from './lib/useStableCallbacks';
import { useAppControlPanelBridge } from './lib/useAppControlPanelBridge';
import { useAppLayerPreview } from './lib/useAppLayerPreview';
import { useAppPresetActions } from './lib/useAppPresetActions';
import { useAppSnapshots } from './lib/useAppSnapshots';
import { useAudioController } from './lib/useAudioController';
import { useExportController } from './lib/useExportController';
import { useAppUiState } from './lib/useAppUiState';
import { useLibraryTransfer } from './lib/useLibraryTransfer';
import { useConfigHistory } from './lib/useConfigHistory';
import { useConfigUndoRedo } from './lib/useConfigUndoRedo';
import { createPointCloudCaptureState, type PointCloudCaptureState } from './lib/pointCloudExport';
import { usePresetLibrary } from './lib/usePresetLibrary';
import { usePresetTransition } from './lib/usePresetTransition';
import { requestSceneAutoRotationReset } from './lib/sceneAutoRotationReset';
import { useUserPresets } from './lib/useUserPresets';
import { useProjectTransfer } from './lib/useProjectTransfer';
import { useSequenceController } from './lib/useSequenceController';
import { usePointCachePlayback } from './lib/usePointCachePlayback';
import { decodeConfigPayload, enterSharedView, fetchCatalogPreset, isSharedView, parseShareHash, presetSessionDeclarations } from './lib/shareLink';
import { setSessionUserParameters } from './lib/userParameters';
import { maybeWarnHeavyPreset } from './lib/gpuTierWarnings';
import { initGpuTier } from './lib/gpuTier';
import { PERSIST_NOTICE_MESSAGE, requestPersistentStorageOnce, shouldShowPersistNotice } from './lib/platformFeatures';
import { useGpuTierFeatureWarnings } from './lib/useGpuTierFeatureWarnings';
import { GpuTierWarningHost } from './components/GpuTierWarningHost';
import { FirstRunTutorial } from './components/FirstRunTutorial';
import { AUDIO_BRIDGE_MODE_PARAM, AUDIO_BRIDGE_MODE_VALUE } from './lib/audioBridge';

const AppBody: React.FC = () => {
  const isPublicLibraryMode = LIBRARY_SCOPE === 'public';
  // Embed mode (ultimate Wave 3, lib/embedMode): ?embed=1 boots the
  // chrome-free player for iframes on external sites. Every hook below
  // still runs unchanged — config, the share-link effect (including the
  // starter-library #p= safeguard) and playback are identical — only
  // the final render swaps the four-edge deck for the embed player, so
  // ControlPanel and its lazy panel chunks never mount.
  const embedMode = isEmbedMode();
  // Kiosk mode (ultimate Wave 5, lib/kioskMode): ?kiosk=1 boots the
  // canvas-only exhibition mode with an auto-rotating attract loop.
  // When both params are present KIOSK TAKES PRECEDENCE over embed
  // (the render branch below checks kiosk first): an exhibition
  // terminal must never show the embed control cluster.
  const kioskMode = isKioskMode();
  // Stream mode (Phase 8, lib/streamMode): ?stream=1 boots the
  // pure-picture player for OBS Browser Sources — canvas only, no
  // controls at all, transparent by default (bg=key/bg=black for the
  // solid variants). Precedence: KIOSK > STREAM > EMBED — the render
  // branch below checks kiosk, then stream, then embed, because a
  // stream surface must never grow the embed player's control cluster
  // either. Hooks and share-link handling run exactly as in embed.
  const streamMode = isStreamMode();
  const streamBackground = getStreamBackground();
  const [config, setConfig] = useState<ParticleConfig>(() => (
    isPublicLibraryMode ? normalizeConfig(PUBLIC_PRESET_LIBRARY.currentConfig) : loadInitialPrivateConfig()
  ));
  // The starter library (largest data chunk) loads lazily in private mode
  // only; public mode renders from PUBLIC_PRESET_LIBRARY immediately and
  // never downloads it. In private mode the initial config/sequence start
  // from persisted state or a placeholder and are filled in on arrival by
  // the effect further below (presets/active fill lives in usePresetLibrary).
  const { library: starterLibrary, error: starterLibraryError } = useStarterPresetLibraryState(!isPublicLibraryMode);
  const initialConfigRef = useRef<ParticleConfig | null>(null);
  if (initialConfigRef.current === null) {
    initialConfigRef.current = config;
  }
  // REVIEW2-ZOOM-FIX (finding 3): the config object the starter
  // fill-in below installs, and the run-once flag for the
  // autosave restore that follows it.
  const starterConfigRef = useRef<ParticleConfig | null>(null);
  const autosaveRestoreDoneRef = useRef(false);
  const hadPersistedPresetsRef = useRef<boolean | null>(null);
  const hadPersistedSequenceRef = useRef<boolean | null>(null);
  const ui = useAppUiState();
  // IndexedDB hydration (Phase 1 renewal): kicked off at the root so the
  // one-time localStorage → IndexedDB migration runs once, without
  // blocking first paint. Storage consumers gate their writes on the
  // settled flag (see usePresetLibrary / useSequencePlayback), and the
  // storageDb write queue itself waits for hydration before touching
  // IndexedDB, so nothing here can race the migration copy.
  const storageHydrated = useStorageHydrated(true);
  // The had-persisted latches are taken here, on the first render in
  // which hydration has settled — not during the first render. Before
  // settling, getHydratedPayload is always undefined, so a payload
  // that lives only in IndexedDB (an oversized library or sequence
  // with no localStorage mirror) would latch "nothing persisted" and
  // the starter fill-ins would treat a returning visitor as a first
  // visit. Consumers read these refs at effect time or in later
  // renders, and every fill-in effect gates on the settled flag
  // itself, so deferring the latch changes nothing pre-settle.
  if (hadPersistedPresetsRef.current === null && storageHydrated) {
    hadPersistedPresetsRef.current = !isPublicLibraryMode && hasPersistedPresetRecords();
  }
  if (hadPersistedSequenceRef.current === null && storageHydrated) {
    hadPersistedSequenceRef.current = !isPublicLibraryMode && hasPersistedPresetSequence();
  }
  useEffect(() => { initGpuTier(); }, []);
  // Perf stage 5: mark the visit so index.html's static poster (a capture
  // of the default scene, shown only to first-time visitors) stays off for
  // returning users, whose restored scene would not match it.
  useEffect(() => {
    try { localStorage.setItem('kalokagathia.visited.v1', '1'); } catch { /* storage unavailable */ }
  }, []);
  useGpuTierFeatureWarnings(config);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const pointCloudCaptureRef = useRef<PointCloudCaptureState>(createPointCloudCaptureState());
  const initialPresetSequenceRef = useRef<PresetSequenceItem[] | null>(null);
  const projectInputRef = useRef<HTMLInputElement | null>(null);

  const {
    activePresetId,
    handleCreatePreset,
    handleDeletePreset,
    handleDismissLibraryNotice,
    handleDuplicatePreset,
    handleOverwritePreset,
    handleRandomize,
    handleRenamePreset,
    handleSaveBredPreset,
    isPresetDirty,
    libraryNotice,
    presetBlendDuration,
    presets,
    setActivePresetId,
    setLibraryNotice,
    setPresets,
    setPresetBlendDuration,
    validPresetIds,
  } = usePresetLibrary({
    config,
    isPublicLibraryMode,
    setConfig,
  });

  // Latest valid preset ids, mirrored into a ref for the starter
  // fill-in effect below: that effect must not re-run when presets are
  // added or removed (REVIEW2 S5/B-6), so it reads the ids from here
  // instead of listing them as a dependency.
  const validPresetIdsRef = useRef(validPresetIds);
  // R1 L-4: assigned in an effect, not during render. It is declared before
  // the starter fill-in effect, so within a commit it runs first and the
  // fill-in still reads the latest ids.
  useEffect(() => {
    validPresetIdsRef.current = validPresetIds;
  }, [validPresetIds]);

  // L-6: a failed starter-library load used to be console-only.
  useEffect(() => {
    if (!starterLibraryError) return;
    setLibraryNotice({
      tone: 'error',
      message: 'スターターライブラリを読み込めませんでした。通信状態を確認して再読み込みしてください。',
    });
  }, [starterLibraryError, setLibraryNotice]);

  // Ask the browser to keep this origin's storage persistent so the
  // IndexedDB payloads survive storage-pressure eviction. R1 L-7: the
  // outcome used to be console-only; an opt-in, once-only note now exists
  // (localStorage key kalokagathia.persistNotice = '1').
  useEffect(() => {
    requestPersistentStorageOnce((result) => {
      const storage = tryRun(() => window.localStorage);
      if (shouldShowPersistNotice(result, storage.ok ? storage.value : null)) {
        setLibraryNotice({ tone: 'error', message: PERSIST_NOTICE_MESSAGE });
      }
    });
  }, [setLibraryNotice]);

  const {
    applyConfigInstant,
    applyConfigMorph,
    latestConfigRef,
    stopPresetTransition,
  } = usePresetTransition({
    config,
    setActivePresetId,
    setConfig,
    setIsPresetTransitioning: ui.setIsPresetTransitioning,
  });

  // User presets (My Presets): the visitor's own saved presets in the
  // public build, stored separately from the bundled library (which
  // stays read-only there). In private scope the hook is disabled and
  // completely inert, so private behaviour is unchanged.
  const userPresets = useUserPresets({
    enabled: isPublicLibraryMode,
    config,
    applyConfigInstant,
    applyConfigMorph,
    presetBlendDuration,
  });

  const { entries: configHistoryEntries, clearHistory: clearConfigHistory } = useConfigHistory(config);

  // Share links: /#p=<presetId> applies a preset (local library first, then
  // /presets/<id>.json), /#c=<payload> applies an inline config snapshot.
  // Opening via a share link enters shared view (AI relay off) — see lib/shareLink.
  // REVIEW2 S5/B-7: the handled marker used to be a boolean set at the
  // top of the effect, so the first run consumed the link even while
  // its async work was still in flight — under a React StrictMode
  // remount the surviving run was the skipped one — and hash changes
  // after startup were never seen at all. The marker now records WHICH
  // hash was fully handled, every async continuation checks a
  // cancellation flag cleared by the effect cleanup, and a hashchange
  // subscription re-runs the effect when a new link arrives.
  const shareHandledHashRef = useRef<string | null>(null);
  // MED-18R fix (2026-12-14): while a #p= link waits for a preset
  // that is not in the library yet, this records the hash and the
  // scene (config object) as it was when the wait began. A late
  // resolution may only replace the scene while it is still that
  // scene — see shareSceneEdited inside the effect.
  // Claim limit: while the preset is still missing and the scene
  // is untouched, every `presets` change re-runs the effect and
  // retries the starter/catalog resolution. There is deliberately
  // no retry count or interval cap (a cap would cut off presets
  // published much later, which is the point of the wait); the
  // retry is bounded by actual library changes, and the miss path
  // itself changes no state, so it cannot re-trigger itself.
  const sharePendingRef = useRef<{ hash: string; scene: ParticleConfig } | null>(null);
  // R1 L-2: network failures of the catalog fetch per link (a miss is not a failure).
  const shareFetchFailureRef = useRef<ShareFailureCounter>({ hash: null, count: 0 });
  const [shareHash, setShareHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onHashChange = () => setShareHash(window.location.hash);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  useEffect(() => {
    if (shareHandledHashRef.current === shareHash) return;
    const parsed = parseShareHash(shareHash);
    if (!parsed) {
      shareHandledHashRef.current = shareHash;
      sharePendingRef.current = null;
      return;
    }
    if (parsed.kind === 'preset') {
      const pending = sharePendingRef.current;
      if (pending && pending.hash === shareHash && !isSharedView()) {
        // MED-18R fix: the visitor left shared view while this link
        // was still waiting for its preset. Withdraw the pending
        // application instead of pulling them back into shared view
        // (the enterSharedView below is the only way back in, and
        // this effect re-runs on every `presets` change) and stop
        // retrying against a scene they have taken over.
        shareHandledHashRef.current = shareHash;
        sharePendingRef.current = null;
        return;
      }
      if (!pending || pending.hash !== shareHash) {
        sharePendingRef.current = { hash: shareHash, scene: latestConfigRef.current };
      }
    } else {
      sharePendingRef.current = null;
    }
    let cancelled = false;
    const notifyShareFailure = (reason: string) => {
      setLibraryNotice({ tone: 'error', message: `共有リンクの設定を適用できませんでした（${reason}）` });
    };
    // R1 M-5: apply failures are reported as such (they used to be folded into
    // the "malformed payload" / "starter load failed" catches and vanish).
    // The hash is always settled by the callers, so a failing link cannot loop.
    const reportShareApplyFailure = (error: unknown) => {
      console.warn('[kalokagathia] share link could not be applied:', error);
      setLibraryNotice({ tone: 'error', message: SHARE_APPLY_FAILED_MESSAGE });
    };
    enterSharedView();
    if (parsed.kind === 'config') {
      decodeConfigPayload(parsed.payload).then((data) => {
        if (cancelled) return;
        shareHandledHashRef.current = shareHash;
        runShareApply(() => {
          if (data?.config) {
            requestSceneAutoRotationReset();
            safeApplySharedConfig(data.config, (c) => applyConfigMorph(c, presetBlendDuration, null), notifyShareFailure);
          }
          // Phase 18 stage 5: bundled declarations become the
          // session-only overlay (never localStorage); exitSharedView
          // discards them.
          if (data?.userParameters && data.userParameters.length > 0) setSessionUserParameters(data.userParameters);
        }, reportShareApplyFailure);
      }).catch((error) => {
        // Malformed payload: keep the default scene. The hash still
        // counts as handled — otherwise every later effect re-run
        // would retry the same broken payload. (Apply errors no longer
        // land here: they are caught by runShareApply above.)
        if (cancelled) return;
        shareHandledHashRef.current = shareHash;
        console.warn('[kalokagathia] share link payload could not be decoded:', error);
        setLibraryNotice({ tone: 'error', message: SHARE_DECODE_FAILED_MESSAGE });
      });
      return () => { cancelled = true; };
    }
    // Phase 21 stage 1 (#p= propagation): declarations bundled in
    // the resolved preset record become the session-only overlay,
    // exactly like #c= bundles. Records without declarations leave
    // the overlay untouched — the legacy behaviour.
    // MED-18R fix: true when the scene has changed since this link
    // started waiting, by anything other than the app installing
    // its own untouched defaults — the initial placeholder or the
    // starter fill-in object, the same identity test those installs
    // use. Any other change means the visitor has taken over the
    // scene, so a late resolution must not morph over their work.
    const shareSceneEdited = (): boolean => {
      const pending = sharePendingRef.current;
      if (!pending || pending.hash !== shareHash) return false;
      const scene = latestConfigRef.current;
      return (
        scene !== pending.scene &&
        scene !== initialConfigRef.current &&
        scene !== starterConfigRef.current
      );
    };
    const applyPresetDeclarations = (rec: PresetRecord) => {
      const bundled = presetSessionDeclarations(rec);
      if (bundled.length > 0) setSessionUserParameters(bundled);
    };
    const local = presets.find((preset) => preset.id === parsed.id);
    if (local) {
      if (shareSceneEdited()) {
        // The preset arrived after the visitor started editing:
        // withdraw the pending application and stop retrying.
        shareHandledHashRef.current = shareHash;
        sharePendingRef.current = null;
        return;
      }
      runShareApply(() => {
        requestSceneAutoRotationReset();
        safeApplySharedConfig(local.config, (c) => applyConfigMorph(c, presetBlendDuration, local.id), notifyShareFailure);
        applyPresetDeclarations(local);
      }, reportShareApplyFailure);
      // Settled whether or not the apply threw: a throw here used to escape
      // the effect (whole-app crash) and, unsettled, re-run on every reload.
      shareHandledHashRef.current = shareHash;
      sharePendingRef.current = null;
      return;
    }
    // Perf stage 4: the starter library now loads on an idle schedule,
    // so a #p= link to a starter preset can arrive before the library
    // (and before `presets` contains it). Resolve the starter library
    // explicitly before falling back to the catalog fetch — this also
    // closes the same race that existed with the old immediate load.
    void (async () => {
      if (!isPublicLibraryMode) {
        // R1 M-5: the try covers ONLY the library load. It used to wrap the
        // apply as well, so an apply failure was misread as "starter load
        // failed" and fell through to a second, unrelated fetch.
        let starter: PresetLibraryData | null = null;
        try {
          starter = await loadStarterPresetLibrary();
        } catch {
          /* starter load failed: fall through to the catalog fetch */
        }
        if (cancelled) return;
        if (starter) {
          const hit = starter.presets.find((preset) => preset.id === parsed.id);
          if (hit) {
            if (!isSharedView() || shareSceneEdited()) {
              // Withdrawn while the starter library was loading:
              // settle the hash so the retry stops here.
              shareHandledHashRef.current = shareHash;
              sharePendingRef.current = null;
              return;
            }
            runShareApply(() => {
              setPresets((prev) => (prev.some((preset) => preset.id === hit.id) ? prev : [...prev, hit]));
              requestSceneAutoRotationReset();
              safeApplySharedConfig(hit.config, (c) => applyConfigMorph(c, presetBlendDuration, hit.id), notifyShareFailure);
              applyPresetDeclarations(hit);
            }, reportShareApplyFailure);
            shareHandledHashRef.current = shareHash;
            sharePendingRef.current = null;
            return;
          }
        }
      }
      if (cancelled) return;
      fetchCatalogPreset(parsed.id)
        .then((rec) => {
          if (cancelled) return;
          if (!isSharedView() || shareSceneEdited()) {
            // MED-18R fix: withdrawn while the fetch was in flight —
            // the visitor left shared view, or started editing the
            // scene this link was waiting to replace. Settle the
            // hash so the retry stops instead of morphing over
            // their work on a later pass.
            shareHandledHashRef.current = shareHash;
            sharePendingRef.current = null;
            return;
          }
          if (rec) {
            shareHandledHashRef.current = shareHash;
            sharePendingRef.current = null;
            setPresets((prev) => (prev.some((preset) => preset.id === rec.id) ? prev : [...prev, rec]));
            requestSceneAutoRotationReset();
            safeApplySharedConfig(rec.config, (c) => applyConfigMorph(c, presetBlendDuration, rec.id), notifyShareFailure);
            applyPresetDeclarations(rec);
          }
          // MED-18R: a catalog miss does not settle the hash. The
          // default scene stays, but the marker stays unset, so a
          // later pass can still land the link if the preset appears
          // in the local library afterwards (this effect re-runs
          // when `presets` changes).
        }, (error) => {
          // R1 L-2 / M-5: the catalog fetch itself failed (offline, 5xx, bad
          // JSON). It used to vanish silently and, with the hash unsettled,
          // re-fetch on every `presets` change. A small retry budget keeps
          // the "wait for a late preset" design; once it is spent the link
          // is settled and the visitor is told.
          if (cancelled) return;
          console.warn('[kalokagathia] share link preset fetch failed:', error);
          if (recordShareFetchFailure(shareFetchFailureRef.current, shareHash)) {
            shareHandledHashRef.current = shareHash;
            sharePendingRef.current = null;
            setLibraryNotice({ tone: 'error', message: SHARE_FETCH_FAILED_MESSAGE });
          }
        })
        .catch((error) => {
          // Errors thrown by the .then handler above (the apply). The
          // handler settles the hash before applying, so no retry loop.
          if (!cancelled) reportShareApplyFailure(error);
        });
    })().catch((error) => {
      // R1 L-5: the IIFE body itself (e.g. a synchronous throw from
      // fetchCatalogPreset) used to become an unhandled rejection.
      if (cancelled) return;
      console.warn('[kalokagathia] share link resolution failed:', error);
      shareHandledHashRef.current = shareHash;
      sharePendingRef.current = null;
      setLibraryNotice({ tone: 'error', message: SHARE_FETCH_FAILED_MESSAGE });
    });
    return () => { cancelled = true; };
  }, [applyConfigMorph, isPublicLibraryMode, latestConfigRef, presetBlendDuration, presets, setLibraryNotice, setPresets, shareHash]);

  if (initialPresetSequenceRef.current === null) {
    // R1 L-4: render-time load; a throw degrades to an empty sequence
    // (the starter fill-in below then supplies the default) instead of
    // failing the render.
    const loadedSequence = isPublicLibraryMode
      ? { ok: true as const, value: PUBLIC_PRESET_LIBRARY.presetSequence }
      : tryRun(() => loadPresetSequence(validPresetIds));
    initialPresetSequenceRef.current = loadedSequence.ok ? loadedSequence.value : [];
  }

  const interLayerContactAmount = useMemo(() => getInterLayerContactAmount(config), [config]);

  const {
    audioRef,
    audioNotice,
    dismissAudioNotice,
    handleAudioSourceModeChange,
    isAudioActive,
    microphoneStreamRef,
    sharedAudioStreamRef,
    startAudio,
    stopAudio,
    synthEngineRef,
  } = useAudioController({
    config,
    latestConfigRef,
    setConfig,
  });

  const {
    activeSequenceItemId,
    handleAddPresetToSequence,
    handleCaptureSequenceKeyframe,
    handleDuplicateSequenceItem,
    handleLoadSequenceItem,
    handleMoveSequenceItem,
    handleRemoveSequenceItem,
    handleRenameSequenceItem,
    handleReorderSequenceItem,
    handleResetSequenceKeyframe,
    handleSequenceDriveModeChange,
    handleSequenceDriveMultiplierChange,
    handleSequenceDriveStrengthModeChange,
    handleSequenceDriveStrengthOverrideChange,
    handleSequenceHoldChange,
    handleSequenceTransitionChange,
    handleSequenceTransitionEasingChange,
    handleStartSequencePlayback,
    handleStopSequencePlayback,
    isSequencePlaying,
    presetSequence,
    sequenceLoopEnabled,
    sequenceSinglePassDuration,
    sequenceStepProgress,
    setActiveSequenceItemId,
    setPresetSequence,
    setSequenceLoopEnabled,
    stopSequencePlayback,
  } = useSequenceController({
    applyConfigInstant,
    applyConfigMorph,
    config,
    hadPersistedSequence: hadPersistedSequenceRef.current ?? false,
    initialPresetSequence: initialPresetSequenceRef.current,
    initialSequenceLoopEnabled: isPublicLibraryMode ? PUBLIC_PRESET_LIBRARY.sequenceLoopEnabled : true,
    isPresetTransitioning: ui.isPresetTransitioning,
    isPublicLibraryMode,
    latestConfigRef,
    presetBlendDuration,
    presets,
    setLibraryNotice,
    validPresetIds,
  });

  // Global undo/redo (ultimate Wave 2): watches the live config and
  // commits settled states; sequence playback suspends recording (its
  // steps are a performance, not edits). Restores stop playback and any
  // in-flight morph, then apply instantly.
  const {
    canRedo: canRedoConfig,
    canUndo: canUndoConfig,
    redo: redoConfig,
    undo: undoConfig,
  } = useConfigUndoRedo({
    applyConfig: (nextConfig: ParticleConfig) => {
      // #292 exception: undo / redo restores deliberately do NOT
      // request an auto-rotation reset; the accumulated rotation
      // is kept (issuing lives at the other apply call sites).
      stopSequencePlayback();
      applyConfigInstant(nextConfig, null);
    },
    config,
    suspended: isSequencePlaying,
  });

  // Point cache playback (Phase BZ): follows the shared sequence
  // clock and drives the attribute point cloud frame by frame.
  // A no-op unless pointCacheEnabled is on and a cache source
  // (a loaded file cache, or the bundled sample) exists.
  usePointCachePlayback({
    enabled: config.pointCacheEnabled,
    loop: config.pointCacheLoop,
    bundledSample: config.pointCacheBundledSample,
    retimer: {
      pointCacheRetimerEnabled: config.pointCacheRetimerEnabled,
      pointCacheRetimerRate: config.pointCacheRetimerRate,
      pointCacheRetimerStartFrame: config.pointCacheRetimerStartFrame,
      pointCacheRetimerEndFrame: config.pointCacheRetimerEndFrame,
      pointCacheRetimerReverse: config.pointCacheRetimerReverse,
      pointCacheRetimerInterpolation: config.pointCacheRetimerInterpolation,
      pointCacheRetimerSpeedCurveEnabled: config.pointCacheRetimerSpeedCurveEnabled,
      pointCacheRetimerSpeedCurvePoints: config.pointCacheRetimerSpeedCurvePoints,
    },
  });

  // Kiosk attract loop (ultimate Wave 5): a no-op unless ?kiosk=1.
  // It rotates presets — the visitor's own sequence when one exists,
  // else a default spread of the starter sequence — through the same
  // applyConfigMorph engine sequence playback uses, without touching
  // the shared (persisted) sequence state. See lib/useKioskMode.
  const kiosk = useKioskMode({
    active: kioskMode,
    activePresetId,
    applyConfigMorph,
    isPublicLibraryMode,
    presetSequence,
    presets,
    starterLibrary,
  });

  // Starter fill-in (private mode): reproduce the old synchronous initial
  // state once the lazy starter library arrives. The config is only replaced
  // while it is still the untouched initial placeholder, and the sequence
  // only while it still equals its initial value, so anything the visitor
  // (or a share link) changed in the meantime is kept.
  //
  // REVIEW2 S5/B-6: this effect used to list validPresetIds as a
  // dependency, so adding or removing a preset re-ran the fill-in, and
  // its "untouched" test compared sequence ids only — edits to an
  // item's label, hold / transition seconds, easing, drive fields or
  // keyframe config were invisible to it and could be overwritten by
  // the starter sequence on such a re-run. The fill-in is a one-shot
  // on starter arrival: the latest valid ids are read through
  // validPresetIdsRef instead of a dependency, and the untouched test
  // compares full item content (presetSequenceEquals).
  useEffect(() => {
    if (isPublicLibraryMode || !starterLibrary) {
      return;
    }
    // R1 L-3: the filled config is created and recorded ONCE, outside the
    // updater. The updater used to assign the ref itself; React (StrictMode)
    // may run an updater twice and keep the first result, leaving the ref
    // pointing at a different object than the adopted state. The updater
    // now only returns the already-recorded object, so a repeat is harmless.
    if (starterConfigRef.current === null) {
      starterConfigRef.current = loadInitialPrivateConfig(starterLibrary);
    }
    setConfig((prev) => (prev === initialConfigRef.current ? starterConfigRef.current! : prev));
    if (!hadPersistedSequenceRef.current) {
      // Old fallback semantics: the starter sequence filtered by the valid
      // preset ids — the starter ids themselves when presets also came from
      // the starter fallback, otherwise the persisted library's ids.
      const filterIds = hadPersistedPresetsRef.current
        ? validPresetIdsRef.current
        : new Set(starterLibrary.presets.map((preset) => preset.id));
      const starterSequence = loadPresetSequence(filterIds, starterLibrary);
      setPresetSequence((prev) => {
        const initial = initialPresetSequenceRef.current ?? [];
        return presetSequenceEquals(prev, initial) ? starterSequence : prev;
      });
    }
  }, [isPublicLibraryMode, starterLibrary, setConfig, setPresetSequence]);

  // REVIEW2-ZOOM-FIX (finding 3): restore the autosaved
  // currentConfig at boot. The autosave (useProjectTransfer) has
  // always written the full project payload — measured on the
  // base tree, the IndexedDB copy lands within ~400ms of the
  // last edit — but nothing ever read currentConfig back: the
  // boot config came from the starter library alone, so every
  // edit that lives only in currentConfig (the rail-set zoom
  // among them) reset to the starter scene on reload. Presets
  // and the sequence have their own restore paths and are not
  // touched here; only currentConfig is applied. The restore
  // runs once, after storage hydration settles, and only while
  // the config is still the untouched initial placeholder or
  // the starter fill-in object — anything the visitor already
  // changed is kept, and a share link (which owns the initial
  // config when a hash is present) wins outright.
  useEffect(() => {
    if (isPublicLibraryMode || autosaveRestoreDoneRef.current || !storageHydrated) {
      return;
    }
    autosaveRestoreDoneRef.current = true;
    if (parseShareHash(window.location.hash)) return;
    if (!hasPersistedProjectPayload()) return;
    const saved = loadProjectData();
    // R1 M-9: copy the raw payload aside (never overwrites an earlier copy)
    // before anything can replace it — the next autosave writes the starter
    // scene over the unreadable data.
    const quarantineRaw = (): boolean => {
      const raw = tryRun(() => getHydratedPayload(PROJECT_STORAGE_KEY) ?? window.localStorage.getItem(PROJECT_STORAGE_KEY));
      return raw.ok && quarantineRawPayload(raw.value, window.localStorage);
    };
    if (!saved) return;
    // A payload that exists but no longer parses makes loadProjectData fall
    // back to a synthesized "Recovered Project" with a default config; never
    // let that replace the starter scene. R1 M-9: decided by the identity
    // flag (isRecoveredProject), not by the name — a real project the visitor
    // named "Recovered Project" is restored — and the visitor is told.
    if (isRecoveredProject(saved)) {
      const quarantined = quarantineRaw();
      setLibraryNotice({ tone: 'error', message: restoreFailureMessage('unreadable', quarantined) });
      return;
    }
    // R1 M-3: normalizeConfig used to run inside the setConfig updater, i.e.
    // during render; a throw failed the whole render and — the data living in
    // IndexedDB — every following load. Computed here, guarded.
    const restored = tryRun(() => normalizeConfig(saved.currentConfig));
    if (!restored.ok) {
      console.warn('[kalokagathia] autosaved config could not be normalized:', restored.error);
      const quarantined = quarantineRaw();
      setLibraryNotice({ tone: 'error', message: restoreFailureMessage('broken-config', quarantined) });
      return;
    }
    const restoredConfig = restored.value;
    applySurfacePaintProjectBlock(saved.surfacePaint);
    setConfig((prev) => (
      prev === initialConfigRef.current || prev === starterConfigRef.current
        ? restoredConfig
        : prev
    ));
  }, [isPublicLibraryMode, storageHydrated, setConfig, setLibraryNotice]);

  const {
    dismissFrameNotice,
    dismissVideoNotice,
    frameNotice,
    isFrameExporting,
    isVideoRecording,
    startFrameExport,
    startVideoRecording,
    stopFrameExport,
    stopVideoRecording,
    videoNotice,
  } = useExportController({
    config,
    stopSequencePlayback,
    handleStartSequencePlayback,
    presetSequenceLength: presetSequence.length,
    rendererRef,
    sequenceLoopEnabled,
    sequenceSinglePassDuration,
    setSequenceLoopEnabled,
    microphoneStreamRef,
    sharedAudioStreamRef,
    synthEngineRef,
    videoDurationSeconds: ui.videoDurationSeconds,
    videoExportMode: ui.videoExportMode,
    videoFps: ui.videoFps,
  });

  const {
    handleExportLibrary,
    handleForgetSavedLibraryFile,
    handleImportLibrary,
    handlePickLibraryFile,
    handleReloadSavedLibraryFile,
    savedLibraryFileName,
  } = useLibraryTransfer({
    activePresetId,
    config,
    isPublicLibraryMode,
    presetBlendDuration,
    presetSequence,
    presets,
    sequenceLoopEnabled,
    setActivePresetId,
    setActiveSequenceItemId,
    setConfig,
    setLibraryNotice,
    setPresetBlendDuration,
    setPresetSequence,
    setPresets,
    setSequenceLoopEnabled,
    stopPresetTransition,
    stopSequencePlayback,
    validPresetIds,
  });

  const {
    cancelPendingProjectMerge,
    confirmPendingProjectMerge,
    dismissProjectNotice,
    handleExportProject,
    handleForgetSavedProjectFile,
    handleImportProject,
    handlePickProjectFile,
    handleReloadSavedProjectFile,
    pendingProjectMerge,
    projectImportMode,
    projectManifest,
    projectNotice,
    savedProjectFileName,
    setProjectImportMode,
  } = useProjectTransfer({
    activePresetId,
    config,
    isPanelOpen: ui.isPanelOpen,
    isPlaying: ui.isPlaying,
    isPublicLibraryMode,
    presetBlendDuration,
    presetSequence,
    presets,
    sequenceLoopEnabled,
    setActivePresetId,
    setConfig,
    setIsPanelOpen: ui.setIsPanelOpen,
    setIsPlaying: ui.setIsPlaying,
    setPresetBlendDuration,
    setPresetSequence,
    setPresets,
    setSequenceLoopEnabled,
    setVideoDurationSeconds: ui.setVideoDurationSeconds,
    setVideoExportMode: ui.setVideoExportMode,
    setVideoFps: ui.setVideoFps,
    stopPresetTransition,
    stopSequencePlayback,
    validPresetIds,
    videoDurationSeconds: ui.videoDurationSeconds,
    videoExportMode: ui.videoExportMode,
    videoFps: ui.videoFps,
  });

  const {
    compareConfig,
    handleCaptureSnapshot,
    handleClearSnapshot,
    handleLoadSnapshot,
    handleMorphSnapshot,
    handleProjectFileChange,
    handleRenameSnapshot,
    handleSetSnapshotNote,
    snapshotSlots,
  } = useAppSnapshots({
    applyConfigInstant,
    applyConfigMorph,
    comparePreviewEnabled: ui.comparePreviewEnabled,
    comparePreviewSlotIndex: ui.comparePreviewSlotIndex,
    config,
    handleImportProject,
    presetBlendDuration,
  });

  const {
    displayConfig,
    toggleLayerLock,
    toggleLayerMute,
  } = useAppLayerPreview({
    config,
    layerFocusMode: ui.layerFocusMode,
    layerMuteState: ui.layerMuteState,
    setLayerFocusMode: ui.setLayerFocusMode,
    setLayerLockState: ui.setLayerLockState,
    setLayerMuteState: ui.setLayerMuteState,
  });

  const { handleLoadPreset, handleTransitionToPreset } = useAppPresetActions({
    applyConfigInstant,
    applyConfigMorph,
    presetBlendDuration,
    presets,
    stopSequencePlayback,
  });

  // Generated-collection shelf loads: the same RESOLUTION path share
  // links use — a record already in the library loads normally; otherwise
  // it is fetched from /presets/<id>.json (fetchCatalogPreset, the exact
  // helper the share effect uses) and appended to the library. The apply
  // itself is the shelf's standard instant load (the same verb as
  // handleLoadPreset), NOT the share flow's morph: hot-morphing into a
  // heavy post-processing configuration can crash the postprocessing
  // composer under SwiftShader (Pass.setRenderer reading .alpha of
  // null), while the instant load of the same record is clean — and
  // instant is what every other shelf card does. The share-link flow
  // itself is unchanged (cold morph at load). Resolves false when the
  // record cannot be fetched (the shelf shows a quiet note).
  const isSequencePlayingRef = useRef(isSequencePlaying);
  const isPresetTransitioningRef = useRef(ui.isPresetTransitioning);
  useEffect(() => {
    isSequencePlayingRef.current = isSequencePlaying;
    isPresetTransitioningRef.current = ui.isPresetTransitioning;
  }, [isSequencePlaying, ui.isPresetTransitioning]);
  const handleLoadGeneratedPreset = useCallback(
    // R1 M-4: failures are contained and a result that arrives after the
    // visitor started editing no longer overwrites their scene (see
    // lib/guardedGeneratedLoad). While a sequence plays or a morph runs the
    // config is rewritten by the app itself, so the edit guard is off then.
    (presetId: string): Promise<boolean> => loadGeneratedPresetGuarded({
      presetId,
      hasPreset: (id) => presets.some((preset) => preset.id === id),
      loadExisting: handleLoadPreset,
      fetchPreset: fetchCatalogPreset,
      getConfig: () => latestConfigRef.current,
      guardEdits: !isSequencePlayingRef.current && !isPresetTransitioningRef.current,
      stopSequencePlayback,
      warnHeavy: maybeWarnHeavyPreset,
      addToLibrary: (rec) => setPresets((prev) => (prev.some((preset) => preset.id === rec.id) ? prev : [...prev, rec])),
      applyInstant: (rec) => {
        requestSceneAutoRotationReset();
        applyConfigInstant(rec.config, rec.id);
      },
      notify: setLibraryNotice,
    }),
    [applyConfigInstant, handleLoadPreset, latestConfigRef, presets, setLibraryNotice, setPresets, stopSequencePlayback],
  );

  // R1 M-7: these five handlers used to be rebuilt inline on every render and
  // handed to ControlPanel, whose take-playback effect lists onApplyConfig and
  // onApplyConfigSilent as dependencies — each tick's config write re-rendered
  // App and re-armed the playback interval. useStableCallbacks keeps one
  // identity per handler and always calls the latest closure.
  const stableHandlers = useStableCallbacks({
    onApplyConfig: (nextConfig: ParticleConfig) => {
      requestSceneAutoRotationReset();
      applyConfigInstant(nextConfig, null);
    },
    // #293: the take-playback ticks' entry — the same instant
    // apply WITHOUT the reset request. A playback tick is the
    // continuation of one performance, not a new config document,
    // so the take's own rotation speeds keep accumulating across
    // the whole playback. Playback start / loop base applies and
    // scrub keep using onApplyConfig above.
    onApplyConfigSilent: (nextConfig: ParticleConfig) => {
      applyConfigInstant(nextConfig, null);
    },
    onSaveBredPreset: (bredConfig: ParticleConfig, name: string) => {
      const record = handleSaveBredPreset(bredConfig, name);
      if (record) {
        requestSceneAutoRotationReset();
        applyConfigInstant(record.config, record.id);
      }
    },
    onSyncApplyPresets: (nextPresets: PresetRecord[]) => {
      setPresets(nextPresets);
    },
    onSyncNotice: (notice: { tone: 'success' | 'error'; message: string }) => {
      setLibraryNotice(notice);
    },
  });

  const controlPanelProps = useAppControlPanelBridge({
    activePresetId,
    activeSequenceItemId,
    audioNotice,
    audioLevelsRef: audioRef,
    audioSourceMode: config.audioSourceMode,
    comparePreviewEnabled: ui.comparePreviewEnabled,
    comparePreviewOrientation: ui.comparePreviewOrientation,
    comparePreviewSlotIndex: ui.comparePreviewSlotIndex,
    compareReferenceConfig: compareConfig,
    config,
    contactAmount: interLayerContactAmount,
    frameNotice,
    handleProjectFileChange,
    isAudioActive,
    isFrameExporting,
    isOpen: ui.isPanelOpen,
    isPlaying: ui.isPlaying,
    isPresetDirty,
    isPresetTransitioning: ui.isPresetTransitioning,
    isPublicLibraryMode,
    isSequencePlaying,
    isVideoRecording,
    layerFocusMode: ui.layerFocusMode,
    layerLockState: ui.layerLockState,
    layerMuteState: ui.layerMuteState,
    libraryNotice,
    libraryScope: LIBRARY_SCOPE,
    onAddPresetToSequence: handleAddPresetToSequence,
    ...stableHandlers,
    userPresets,
    configHistoryEntries,
    onClearConfigHistory: clearConfigHistory,
    canRedoConfig,
    canUndoConfig,
    onRedoConfig: redoConfig,
    onUndoConfig: undoConfig,
    pointCloudCaptureRef,
    onAudioSourceModeChange: handleAudioSourceModeChange,
    onCaptureSequenceKeyframe: handleCaptureSequenceKeyframe,
    onCaptureSnapshot: handleCaptureSnapshot,
    onClearSnapshot: handleClearSnapshot,
    onCreatePreset: handleCreatePreset,
    onDeletePreset: handleDeletePreset,
    onDismissAudioNotice: dismissAudioNotice,
    onDismissFrameNotice: dismissFrameNotice,
    onDismissLibraryNotice: handleDismissLibraryNotice,
    onCancelProjectMerge: cancelPendingProjectMerge,
    onConfirmProjectMerge: confirmPendingProjectMerge,
    onDismissProjectNotice: dismissProjectNotice,
    onPickProjectFile: handlePickProjectFile,
    savedProjectFileName,
    onReloadSavedProjectFile: handleReloadSavedProjectFile,
    onForgetSavedProjectFile: handleForgetSavedProjectFile,
    onPickLibraryFile: handlePickLibraryFile,
    savedLibraryFileName,
    onReloadSavedLibraryFile: handleReloadSavedLibraryFile,
    onForgetSavedLibraryFile: handleForgetSavedLibraryFile,
    onDismissVideoNotice: dismissVideoNotice,
    onDuplicatePreset: handleDuplicatePreset,
    onDuplicateSequenceItem: handleDuplicateSequenceItem,
    onExportLibrary: handleExportLibrary,
    onExportProject: handleExportProject,
    onImportLibrary: handleImportLibrary,
    onLoadPreset: handleLoadPreset,
    onLoadGeneratedPreset: handleLoadGeneratedPreset,
    onLoadSequenceItem: handleLoadSequenceItem,
    onLoadSnapshot: handleLoadSnapshot,
    onMorphSnapshot: handleMorphSnapshot,
    onMoveSequenceItem: handleMoveSequenceItem,
    onOverwritePreset: handleOverwritePreset,
    onPresetBlendDurationChange: setPresetBlendDuration,
    onRandomize: handleRandomize,
    onRemoveSequenceItem: handleRemoveSequenceItem,
    onRenamePreset: handleRenamePreset,
    onRenameSequenceItem: handleRenameSequenceItem,
    onRenameSnapshot: handleRenameSnapshot,
    onReorderSequenceItem: handleReorderSequenceItem,
    onResetSequenceKeyframe: handleResetSequenceKeyframe,
    onSequenceDriveModeChange: handleSequenceDriveModeChange,
    onSequenceDriveMultiplierChange: handleSequenceDriveMultiplierChange,
    onSequenceDriveStrengthModeChange: handleSequenceDriveStrengthModeChange,
    onSequenceDriveStrengthOverrideChange: handleSequenceDriveStrengthOverrideChange,
    onSequenceHoldChange: handleSequenceHoldChange,
    onSequenceLoopEnabledChange: setSequenceLoopEnabled,
    onSequenceTransitionChange: handleSequenceTransitionChange,
    onSequenceTransitionEasingChange: handleSequenceTransitionEasingChange,
    onSetComparePreviewEnabled: ui.setComparePreviewEnabled,
    onSetComparePreviewOrientation: ui.setComparePreviewOrientation,
    onSetComparePreviewSlotIndex: ui.setComparePreviewSlotIndex,
    onSetLayerFocusMode: ui.setLayerFocusMode,
    onSetSnapshotNote: handleSetSnapshotNote,
    onStartFrameExport: startFrameExport,
    onStartSequencePlayback: handleStartSequencePlayback,
    onStartVideoRecording: startVideoRecording,
    onStopFrameExport: stopFrameExport,
    onStopPresetTransition: stopPresetTransition,
    onStopSequencePlayback: handleStopSequencePlayback,
    onStopVideoRecording: stopVideoRecording,
    onToggleLayerLock: toggleLayerLock,
    onToggleLayerMute: toggleLayerMute,
    onTransitionToPreset: handleTransitionToPreset,
    onVideoDurationSecondsChange: ui.setVideoDurationSeconds,
    onVideoExportModeChange: ui.setVideoExportMode,
    onVideoFpsChange: ui.setVideoFps,
    presetBlendDuration,
    presetSequence,
    presets,
    pendingProjectMerge,
    projectImportMode,
    projectInputRef,
    projectManifest,
    projectNotice,
    setProjectImportMode,
    sequenceLoopEnabled,
    sequenceSinglePassDuration,
    sequenceStepProgress,
    setConfig,
    setIsOpen: ui.setIsPanelOpen,
    setIsPlaying: ui.setIsPlaying,
    setSaveTrigger: ui.setSaveTrigger,
    snapshotSlots,
    startAudio,
    stopAudio,
    videoDurationSeconds: ui.videoDurationSeconds,
    videoExportMode: ui.videoExportMode,
    videoFps: ui.videoFps,
    videoNotice,
  });

  if (kioskMode) {
    return (
      <LazyChunkBoundary mode="auto">
      <React.Suspense fallback={null}>
      <AppKioskPlayer
        audioRef={audioRef}
        config={config}
        displayConfig={displayConfig}
        hintVisible={kiosk.hintVisible}
        onExitKiosk={kiosk.exitKiosk}
        paused={kiosk.paused}
        rendererRef={rendererRef}
        rotationReady={kiosk.rotationReady}
        saveTrigger={ui.saveTrigger}
        sequenceStepProgress={kiosk.stepProgress}
        pointCloudCaptureRef={pointCloudCaptureRef}
      />
      </React.Suspense>
      </LazyChunkBoundary>
    );
  }

  if (streamMode) {
    return (
      <LazyChunkBoundary mode="auto">
      <React.Suspense fallback={null}>
      <AppStreamPlayer
        audioRef={audioRef}
        background={streamBackground}
        config={config}
        displayConfig={displayConfig}
        isSequencePlaying={isSequencePlaying}
        rendererRef={rendererRef}
        saveTrigger={ui.saveTrigger}
        sequenceStepProgress={sequenceStepProgress}
        pointCloudCaptureRef={pointCloudCaptureRef}
      />
      </React.Suspense>
      </LazyChunkBoundary>
    );
  }

  if (embedMode) {
    return (
      <LazyChunkBoundary mode="manual">
      <React.Suspense fallback={null}>
      <AppEmbedPlayer
        audioRef={audioRef}
        config={config}
        displayConfig={displayConfig}
        isPlaying={ui.isPlaying}
        isSequencePlaying={isSequencePlaying}
        onTogglePlay={() => ui.setIsPlaying((playing) => !playing)}
        rendererRef={rendererRef}
        saveTrigger={ui.saveTrigger}
        sequenceStepProgress={sequenceStepProgress}
        pointCloudCaptureRef={pointCloudCaptureRef}
        embedControl={{
          config,
          // Script API (Phase AO): validated changes only, applied
          // through the same setConfig every other surface uses.
          applyValue: (key, value) => {
            setConfig((prev) => ({ ...prev, [key]: value } as ParticleConfig));
          },
          // ID-only preset application (library + starters); an
          // unknown ID is dropped, never resolved to raw config.
          applyPresetById: (id) => {
            const hit = presets.find((preset) => preset.id === id)
              ?? starterLibrary?.presets.find((preset) => preset.id === id);
            if (!hit) return false;
            requestSceneAutoRotationReset();
            applyConfigMorph(hit.config, presetBlendDuration, hit.id);
            return true;
          },
          getState: () => ({ presetId: activePresetId, isPlaying: ui.isPlaying }),
        }}
      />
      </React.Suspense>
      </LazyChunkBoundary>
    );
  }

  return (
    <>
    <AppBodyScene
      audioRef={audioRef}
      compareConfig={compareConfig}
      comparePreviewEnabled={ui.comparePreviewEnabled}
      comparePreviewOrientation={ui.comparePreviewOrientation}
      comparePreviewSlotIndex={ui.comparePreviewSlotIndex}
      config={config}
      controlPanelProps={controlPanelProps}
      displayConfig={displayConfig}
      isPlaying={ui.isPlaying}
      isSequencePlaying={isSequencePlaying}
      rendererRef={rendererRef}
      saveTrigger={ui.saveTrigger}
      sequenceStepProgress={sequenceStepProgress}
      pointCloudCaptureRef={pointCloudCaptureRef}
    />
    <GpuTierWarningHost />
    {/* KCB4: first-visit tutorial card. Renders null unless this is a
        first visit with no seen flag, so kiosk/stream/embed branches
        above (which return earlier) and returning visitors never see
        any change. */}
    <FirstRunTutorial />
    </>
  );
};

export default function App() {
  return (
    <AppErrorBoundary label="app" fullscreen>
      <AppModeGate appModeParam={AUDIO_BRIDGE_MODE_PARAM} appModeValue={AUDIO_BRIDGE_MODE_VALUE}>
        <AppBody />
      </AppModeGate>
    </AppErrorBoundary>
  );
}
