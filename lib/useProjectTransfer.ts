import { Dispatch, SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import type { ParticleConfig, PresetRecord, PresetSequenceItem, ProjectData, ProjectManifest } from '../types';
import { buildProjectManifest, buildProjectData, buildProjectDataAsync, saveProjectData } from './projectState';
import { AutosaveScheduler, stringifyJsonChunked } from './projectAutosaveAsync';
import { registerRecoveryFlushPort } from './gpgpuRecoveryFlushPort';
import {
  buildProjectExportFileName,
  buildProjectImportNotice,
  buildProjectMergeNotice,
  inspectProjectDataText,
  prepareImportedProjectData,
  serializeProjectData,
  type PendingProjectMerge,
  type ProjectImportMode,
} from './projectTransferShared';
import type { Notice } from './audioControllerTypes';
import {
  isOpenFilePickerSupported,
  pickOpenFile,
  queryFileHandlePermission,
  requestFileHandlePermission,
  saveBlobFile,
} from './platformFeatures';
import {
  deleteFileHandleRecord,
  loadFileHandleRecord,
  saveFileHandleRecord,
  PROJECT_FILE_HANDLE_KEY,
} from './fileHandleStore';
import { mergeWorkspaceBundle } from './workspaces';
import { DEFAULT_CONFIG } from './appStateConfigDefaults';
import { applyExtensionProjectBlock } from './gpgpuExtensionProject';
import { mergeStoredPresetReuseUnits } from './presetReuseUnits';
import { applySurfacePaintProjectBlock, subscribeSurfacePaintSave, subscribeSurfaceStroke } from './surfacePaintStore';

const EXTENSION_KNOWN_KEYS: ReadonlySet<string> = new Set(
  Object.keys(DEFAULT_CONFIG as unknown as Record<string, unknown>),
);

type UseProjectTransferArgs = {
  activePresetId: string | null;
  config: ParticleConfig;
  isPanelOpen: boolean;
  isPlaying: boolean;
  isPublicLibraryMode: boolean;
  presetBlendDuration: number;
  presetSequence: PresetSequenceItem[];
  presets: PresetRecord[];
  sequenceLoopEnabled: boolean;
  setActivePresetId: Dispatch<SetStateAction<string | null>>;
  setConfig: Dispatch<SetStateAction<ParticleConfig>>;
  setIsPanelOpen: Dispatch<SetStateAction<boolean>>;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  setPresetBlendDuration: Dispatch<SetStateAction<number>>;
  setPresetSequence: Dispatch<SetStateAction<PresetSequenceItem[]>>;
  setPresets: Dispatch<SetStateAction<PresetRecord[]>>;
  setSequenceLoopEnabled: Dispatch<SetStateAction<boolean>>;
  setVideoDurationSeconds: Dispatch<SetStateAction<number>>;
  setVideoExportMode: Dispatch<SetStateAction<'current' | 'sequence'>>;
  setVideoFps: Dispatch<SetStateAction<number>>;
  stopPresetTransition: () => void;
  stopSequencePlayback: () => void;
  validPresetIds: Set<string>;
  videoDurationSeconds: number;
  videoExportMode: 'current' | 'sequence';
  videoFps: number;
};

// Autosave starvation guard: a continuous edit stream keeps
// re-arming the 300ms debounce below, so without a bound the
// save could be postponed indefinitely. The max-wait timer is
// armed once at the start of a burst (and never re-armed by
// later edits in the same burst) and forces a flush at most
// this long after the burst began.
const AUTOSAVE_MAX_WAIT_MS = 2000;
/** Surface paint: how soon to look again when a save is running. */
const AUTOSAVE_PAINT_RETRY_MS = 250;

export function useProjectTransfer({
  activePresetId,
  config,
  isPanelOpen,
  isPlaying,
  isPublicLibraryMode,
  presetBlendDuration,
  presetSequence,
  presets,
  sequenceLoopEnabled,
  setActivePresetId,
  setConfig,
  setIsPanelOpen,
  setIsPlaying,
  setPresetBlendDuration,
  setPresetSequence,
  setPresets,
  setSequenceLoopEnabled,
  setVideoDurationSeconds,
  setVideoExportMode,
  setVideoFps,
  stopPresetTransition,
  stopSequencePlayback,
  validPresetIds,
  videoDurationSeconds,
  videoExportMode,
  videoFps,
}: UseProjectTransferArgs) {
  const [projectNotice, setProjectNotice] = useState<Notice | null>(null);
  const [projectImportMode, setProjectImportMode] = useState<ProjectImportMode>('replace');
  const [pendingProjectMerge, setPendingProjectMerge] = useState<PendingProjectMerge | null>(null);

  // FSA-OPEN-HANDLES: the persisted handle of the last project file
  // opened through the picker, surfaced as a reconnect row. Only the
  // name/timestamp live in state; the handle itself is re-loaded from
  // lib/fileHandleStore.ts at reload time so it can never go stale.
  const [savedProjectFile, setSavedProjectFile] = useState<{ name: string; savedAt: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadFileHandleRecord(PROJECT_FILE_HANDLE_KEY).then((record) => {
      if (!cancelled && record) {
        setSavedProjectFile({ name: record.name, savedAt: record.savedAt });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const buildSnapshot = useCallback((name?: string): ProjectData => buildProjectData({
    name,
    config,
    activePresetId,
    presetBlendDuration,
    sequenceLoopEnabled,
    presets,
    presetSequence,
    ui: {
      isPlaying,
      isPanelOpen,
      videoExportMode,
      videoDurationSeconds,
      videoFps,
    },
  }), [
    activePresetId,
    config,
    isPanelOpen,
    isPlaying,
    presetBlendDuration,
    presetSequence,
    presets,
    sequenceLoopEnabled,
    videoDurationSeconds,
    videoExportMode,
    videoFps,
  ]);

  // Perf stage 4: the manifest is a display-only statistics snapshot for
  // one section of the Main tab, but buildProjectManifest walks the whole
  // library (coverage scorecards over every preset config). Computing it
  // synchronously on every render taxed the initial mount and every
  // animation frame of a preset morph. It is now computed off the render
  // path: debounced 300ms after the inputs settle, reading the latest
  // inputs from a ref, and null until the first computation lands.
  const [projectManifest, setProjectManifest] = useState<ProjectManifest | null>(null);
  const manifestInputsRef = useRef({ config, presets, presetSequence });
  manifestInputsRef.current = { config, presets, presetSequence };
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const latest = manifestInputsRef.current;
      setProjectManifest(buildProjectManifest(latest.config, latest.presets, latest.presetSequence));
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [config, presets, presetSequence]);

  // Perf stage 5 (GS-07 write-cost defect): the autosave used to run the
  // full project rebuild (normalizeConfig over every library preset) plus
  // a ~34MB JSON.stringify synchronously on EVERY config change, because
  // buildSnapshot depends on config. One key write cost ~0.9s of main
  // thread, which also starved any continuous writer (the 24fps media
  // sampler collapsed to ~1 sample/s). It now follows the same shape as
  // the display manifest above: debounced 300ms after the inputs settle,
  // reading the latest snapshot builder from a ref, so a burst of writes
  // coalesces into a single save of the latest state. A pending save is
  // flushed when the page hides or unloads, so the debounce window never
  // loses the tail of an edit session. Save format and destination are
  // unchanged.
  const autosaveSnapshotRef = useRef(buildSnapshot);
  autosaveSnapshotRef.current = buildSnapshot;
  // Perf stage 6 (GS-07 write-cost defect): the stage-5 shape
  // coalesced bursts, but the flush itself still ran the full
  // rebuild (normalizeConfig over every preset plus the
  // manifest) and the ~34MB stringify as ONE synchronous task
  // (~1.1s on the frame machine), repeating on every max-wait
  // cycle while edits continued during playback. The timer
  // path now goes through an async scheduler that builds and
  // serializes in yielded slices (buildProjectDataAsync /
  // stringifyJsonChunked, output identical to the synchronous
  // path) and writes through the same saveProjectData. The
  // synchronous flush below remains for pagehide / beforeunload
  // / visibilitychange / unmount, where an async save cannot
  // be awaited: it writes the latest state immediately and
  // supersedes any in-flight async run, so the data-preservation
  // semantics (pending changes saved within the max-wait bound,
  // tail flushed on hide/exit) are unchanged.
  const autosaveInputsRef = useRef<Parameters<typeof buildProjectData>[0] | null>(null);
  autosaveInputsRef.current = {
    name: 'Autosave Project',
    config,
    activePresetId,
    presetBlendDuration,
    sequenceLoopEnabled,
    presets,
    presetSequence,
    ui: {
      isPlaying,
      isPanelOpen,
      videoExportMode,
      videoDurationSeconds,
      videoFps,
    },
  };
  const autosaveSchedulerRef = useRef<AutosaveScheduler<Parameters<typeof buildProjectData>[0], ProjectData> | null>(null);
  if (autosaveSchedulerRef.current === null) {
    autosaveSchedulerRef.current = new AutosaveScheduler({
      build: (input) => buildProjectDataAsync(input),
      serialize: (data) => stringifyJsonChunked(data),
      save: (data, serialized) => {
        saveProjectData(data, serialized);
      },
      isEnabled: () => !autosavePublicModeRef.current,
    });
  }
  const autosavePublicModeRef = useRef(isPublicLibraryMode);
  autosavePublicModeRef.current = isPublicLibraryMode;
  const autosaveTimerRef = useRef<number | null>(null);
  const autosaveMaxWaitTimerRef = useRef<number | null>(null);
  const autosavePaintTimerRef = useRef<number | null>(null);
  const autosavePendingRef = useRef(false);

  const clearAutosaveTimers = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (autosaveMaxWaitTimerRef.current !== null) {
      window.clearTimeout(autosaveMaxWaitTimerRef.current);
      autosaveMaxWaitTimerRef.current = null;
    }
    if (autosavePaintTimerRef.current !== null) {
      window.clearTimeout(autosavePaintTimerRef.current);
      autosavePaintTimerRef.current = null;
    }
  }, []);

  // Timer-path flush (debounce / max-wait): hand the latest
  // inputs to the async scheduler. The pending flag is consumed
  // here; edits that arrive during a run re-arm the timers via
  // the scheduling effect and are picked up as the next request,
  // so the latest state is always what eventually lands.
  const requestAutosaveAsync = useCallback(() => {
    clearAutosaveTimers();
    if (!autosavePendingRef.current) return;
    autosavePendingRef.current = false;
    if (autosavePublicModeRef.current) return;
    const input = autosaveInputsRef.current;
    if (input === null) return;
    autosaveSchedulerRef.current?.request(input);
  }, [clearAutosaveTimers]);

  // Synchronous flush for hide / unload / unmount: writes the
  // latest snapshot immediately (an async run cannot be awaited
  // there) and supersedes any in-flight async run so its result
  // can never overwrite this newer write. Also runs when the
  // scheduler holds unsaved work even if the pending flag was
  // already consumed by a timer-path request.
  const flushAutosave = useCallback(() => {
    clearAutosaveTimers();
    const scheduler = autosaveSchedulerRef.current;
    const schedulerBusy = scheduler !== null && (scheduler.isRunning || scheduler.hasPendingInput);
    scheduler?.supersede();
    if (!autosavePendingRef.current && !schedulerBusy) return;
    autosavePendingRef.current = false;
    if (autosavePublicModeRef.current) return;
    saveProjectData(autosaveSnapshotRef.current('Autosave Project'));
  }, [clearAutosaveTimers]);

  // Third stage (FIX-GS16-RECOVERY-U3-OFFPAGE): the recovery
  // layer calls this same synchronous flush through its flush
  // port right before the automatic reload fires, so the
  // reload cannot discard a save still inside the debounce
  // window above or inside an in-flight async run.
  useEffect(() => registerRecoveryFlushPort(flushAutosave), [flushAutosave]);

  useEffect(() => {
    if (isPublicLibraryMode) return;
    autosavePendingRef.current = true;
    if (autosaveMaxWaitTimerRef.current === null) {
      autosaveMaxWaitTimerRef.current = window.setTimeout(() => {
        autosaveMaxWaitTimerRef.current = null;
        requestAutosaveAsync();
      }, AUTOSAVE_MAX_WAIT_MS);
    }
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      requestAutosaveAsync();
    }, 300);
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [buildSnapshot, requestAutosaveAsync, isPublicLibraryMode]);

  // Surface paint (U7-7 B) is written from the frame loop, not
  // through config, so it arms the autosave itself: one save per
  // max-wait window while painting goes on. A request discards the
  // run in flight, and particles can paint without a pause, so a
  // run that takes longer than the window would never be written;
  // the paint timer therefore waits for the run to finish. The
  // pending flag stays set meanwhile, so the flush on hide / exit
  // still covers paint that has not been saved.
  useEffect(() => {
    const save = () => {
      autosavePaintTimerRef.current = null;
      if (autosaveSchedulerRef.current?.isRunning) {
        autosavePaintTimerRef.current = window.setTimeout(save, AUTOSAVE_PAINT_RETRY_MS);
        return;
      }
      requestAutosaveAsync();
    };
    return subscribeSurfacePaintSave(() => {
      if (autosavePublicModeRef.current) return;
      autosavePendingRef.current = true;
      if (autosavePaintTimerRef.current === null) {
        autosavePaintTimerRef.current = window.setTimeout(save, AUTOSAVE_MAX_WAIT_MS);
      }
    });
  }, [requestAutosaveAsync]);

  // A completed brush stroke becomes part of the config.
  useEffect(() => subscribeSurfaceStroke((text) => {
    setConfig((prev) => ({ ...prev, gpgpuSurfaceBrushStroke: text }));
  }), [setConfig]);

  // Unmount flush: the scheduling effect's cleanup above only
  // clears the debounce timer, which used to discard a save
  // still pending inside the 300ms window whenever the hook
  // unmounted without a pagehide. This effect's cleanup runs
  // after it (declaration order) with the pending flag still
  // set, so the flush saves the latest snapshot. flushAutosave
  // is stable, so this cleanup runs on unmount only.
  useEffect(() => {
    return () => {
      flushAutosave();
    };
  }, [flushAutosave]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushAutosave();
    };
    window.addEventListener('pagehide', flushAutosave);
    window.addEventListener('beforeunload', flushAutosave);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushAutosave);
      window.removeEventListener('beforeunload', flushAutosave);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [flushAutosave]);

  const handleExportProject = useCallback(async () => {
    if (isPublicLibraryMode) {
      setProjectNotice({ tone: 'error', message: 'Project export is disabled in the public build.' });
      return;
    }

    try {
      const payload = buildSnapshot('Workspace Project');
      const blob = new Blob([serializeProjectData(payload)], { type: 'application/json' });
      // File System Access picker where available; anchor download else.
      const result = await saveBlobFile(blob, buildProjectExportFileName(payload.exportedAt), {
        description: 'JSON project',
        accept: { 'application/json': ['.json'] },
      });
      if (result !== 'cancelled') {
        setProjectNotice({ tone: 'success', message: 'Project exported.' });
      }
    } catch (error) {
      console.error('Project export failed:', error);
      setProjectNotice({ tone: 'error', message: 'Project export failed.' });
    }
  }, [buildSnapshot, isPublicLibraryMode]);

  const handleImportProject = useCallback(async (file: File, modeOverride?: ProjectImportMode) => {
    if (isPublicLibraryMode) {
      setProjectNotice({ tone: 'error', message: 'Project import is disabled in the public build.' });
      return;
    }

    try {
      const text = await file.text();
      const inspection = inspectProjectDataText(text);
      if (!inspection.parsed) {
        setProjectNotice({ tone: 'error', message: inspection.message ?? 'Invalid project JSON.' });
        return;
      }
      const parsed = inspection.parsed;
      const mode = modeOverride ?? projectImportMode;

      if (mode === 'merge') {
        const prepared = prepareImportedProjectData(parsed, {
          importMode: 'merge',
          existingPresetIds: validPresetIds,
          existingSequenceIds: new Set(presetSequence.map((item) => item.id)),
        });
        setPendingProjectMerge({
          fileName: file.name,
          parsed,
          prepared,
        });
        return;
      }

      setPendingProjectMerge(null);
      stopSequencePlayback();
      stopPresetTransition();

      const prepared = prepareImportedProjectData(parsed, {
        importMode: 'replace',
      });

      // UI shell stage 5: merge any workspaces bundled in the file
      // into the local store (same names are overwritten by the
      // imported copy). Importing never switches the environment —
      // applying one stays an explicit settings-page action.
      if (parsed.workspaces) {
        mergeWorkspaceBundle(parsed.workspaces);
      }

      // EXT-3: register any bundled declarative extensions and
      // reconcile the project's references; anything that cannot
      // be honoured is published to the notice store (never a
      // silent skip), whether the cause is a missing package, a
      // changed one, or the master switch being off.
      applyExtensionProjectBlock(
        parsed.extensions,
        EXTENSION_KNOWN_KEYS,
        parsed.currentConfig.gpgpuExtensionsEnabled === true,
      );

      // Bundled reuse units merge into local storage (same-ID units
      // updated, others preserved), mirroring workspaces.
      if (parsed.reuseUnits) {
        mergeStoredPresetReuseUnits(parsed.reuseUnits, 'merge');
      }

      // The painted surfaces are replaced with the file's (none
      // when it has none), like the config they belong to.
      applySurfacePaintProjectBlock(parsed.surfacePaint);

      setPresets(prepared.importedPresets);
      setPresetSequence(prepared.importedSequence);
      setConfig(prepared.project.currentConfig);
      setActivePresetId(prepared.remappedActivePresetId);
      setPresetBlendDuration(prepared.project.presetBlendDuration);
      setSequenceLoopEnabled(prepared.project.sequenceLoopEnabled);
      setIsPlaying(prepared.project.ui.isPlaying);
      setIsPanelOpen(prepared.project.ui.isPanelOpen);
      setVideoExportMode(prepared.project.ui.videoExportMode);
      setVideoDurationSeconds(prepared.project.ui.videoDurationSeconds);
      setVideoFps(prepared.project.ui.videoFps);
      setProjectNotice({
        tone: 'success',
        message: buildProjectImportNotice(prepared.project, prepared.importedPresets.length, prepared.diagnostics),
      });
    } catch (error) {
      console.error('Project import failed:', error);
      setProjectNotice({ tone: 'error', message: 'Project import failed.' });
    }
  }, [
    isPublicLibraryMode,
    presetSequence,
    projectImportMode,
    setActivePresetId,
    setConfig,
    setIsPanelOpen,
    setIsPlaying,
    setPresetBlendDuration,
    setPresetSequence,
    setPresets,
    setSequenceLoopEnabled,
    setVideoDurationSeconds,
    setVideoExportMode,
    setVideoFps,
    stopPresetTransition,
    stopSequencePlayback,
    validPresetIds,
  ]);

  const confirmPendingProjectMerge = useCallback(() => {
    if (!pendingProjectMerge) return;
    const { parsed, prepared } = pendingProjectMerge;

    stopSequencePlayback();
    stopPresetTransition();

    if (parsed.workspaces) {
      mergeWorkspaceBundle(parsed.workspaces);
    }

    if (parsed.extensions) {
      applyExtensionProjectBlock(
        parsed.extensions,
        EXTENSION_KNOWN_KEYS,
        config.gpgpuExtensionsEnabled === true,
      );
    }

    if (parsed.reuseUnits) {
      mergeStoredPresetReuseUnits(parsed.reuseUnits, 'merge');
    }

    setPresets((prev) => [...prev, ...prepared.importedPresets]);
    setPresetSequence((prev) => [...prev, ...prepared.importedSequence]);
    setPendingProjectMerge(null);
    setProjectNotice({
      tone: 'success',
      message: buildProjectMergeNotice(
        prepared.project,
        prepared.importedPresets.length,
        prepared.importedSequence.length,
        prepared.diagnostics,
      ),
    });
  }, [
    config.gpgpuExtensionsEnabled,
    pendingProjectMerge,
    setPresetSequence,
    setPresets,
    stopPresetTransition,
    stopSequencePlayback,
  ]);

  // FSA-OPEN-HANDLES: Load-button entry point. In the public build the
  // picker is never opened (same guard as handleImportProject, checked
  // first); without the picker API the caller-provided fallback runs
  // (the classic hidden <input type="file"> click), so behaviour on
  // unsupported browsers is identical to before. On a successful pick
  // the handle is persisted for the reconnect row and the file flows
  // through the unchanged handleImportProject.
  const handlePickProjectFile = useCallback(async (fallbackOpen: () => void) => {
    if (isPublicLibraryMode) {
      setProjectNotice({ tone: 'error', message: 'Project import is disabled in the public build.' });
      return;
    }
    if (!isOpenFilePickerSupported()) {
      fallbackOpen();
      return;
    }
    const picked = await pickOpenFile({
      description: 'JSON project',
      accept: { 'application/json': ['.json'] },
    });
    if (picked === 'cancelled') return;
    if (picked === null) {
      fallbackOpen();
      return;
    }
    const savedAt = Date.now();
    void saveFileHandleRecord(PROJECT_FILE_HANDLE_KEY, picked.handle).then((saved) => {
      if (saved) setSavedProjectFile({ name: picked.handle.name, savedAt });
    });
    await handleImportProject(picked.file);
  }, [handleImportProject, isPublicLibraryMode]);

  // FSA-OPEN-HANDLES: re-open the persisted project file. Permission is
  // always re-checked; a 'prompt' state is escalated through
  // requestPermission (this runs from the row's click, i.e. a user
  // gesture). 'unsupported' (no permission API on the handle) proceeds
  // to getFile directly — getFile itself enforces access and its
  // failure lands in the catch below.
  const handleReloadSavedProjectFile = useCallback(async () => {
    const record = await loadFileHandleRecord(PROJECT_FILE_HANDLE_KEY);
    if (!record) {
      setSavedProjectFile(null);
      return;
    }
    let permission = await queryFileHandlePermission(record.handle, 'read');
    if (permission === 'prompt') {
      permission = await requestFileHandlePermission(record.handle, 'read');
    }
    if (permission === 'denied') {
      setProjectNotice({ tone: 'error', message: 'Access to the saved project file was not granted.' });
      return;
    }
    try {
      const file = await record.handle.getFile();
      await handleImportProject(file);
    } catch (error) {
      console.error('Saved project file reload failed:', error);
      await deleteFileHandleRecord(PROJECT_FILE_HANDLE_KEY);
      setSavedProjectFile(null);
      setProjectNotice({ tone: 'error', message: 'The saved project file is no longer available.' });
    }
  }, [handleImportProject]);

  const handleForgetSavedProjectFile = useCallback(async () => {
    await deleteFileHandleRecord(PROJECT_FILE_HANDLE_KEY);
    setSavedProjectFile(null);
  }, []);
  const cancelPendingProjectMerge = useCallback(() => {
    setPendingProjectMerge(null);
  }, []);

  const dismissProjectNotice = useCallback(() => setProjectNotice(null), []);

  return {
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
    savedProjectFileName: savedProjectFile?.name ?? null,
    setProjectImportMode,
  };
}
