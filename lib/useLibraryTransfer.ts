import { Dispatch, SetStateAction, useCallback, useEffect, useState } from 'react';
import type { ParticleConfig, PresetLibraryData, PresetRecord, PresetSequenceItem } from '../types';
import {
  createPresetId,
  createSequenceItemId,
  normalizeConfig,
  normalizeSequenceDriveMode,
  normalizeSequenceDriveMultiplier,
  normalizeSequenceDriveStrengthMode,
  normalizeSequenceDriveStrengthOverride,
  normalizeSequenceTransitionEasing,
  parsePresetLibraryData,
  PRESET_LIBRARY_VERSION,
} from './appState';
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
  LIBRARY_FILE_HANDLE_KEY,
} from './fileHandleStore';
import { getPresetReuseUnitsBundleForExport, mergeStoredPresetReuseUnits } from './presetReuseUnits';

type UseLibraryTransferArgs = {
  activePresetId: string | null;
  config: ParticleConfig;
  isPublicLibraryMode: boolean;
  presetBlendDuration: number;
  presetSequence: PresetSequenceItem[];
  presets: PresetRecord[];
  sequenceLoopEnabled: boolean;
  setActivePresetId: Dispatch<SetStateAction<string | null>>;
  setActiveSequenceItemId: Dispatch<SetStateAction<string | null>>;
  setConfig: Dispatch<SetStateAction<ParticleConfig>>;
  setLibraryNotice: Dispatch<SetStateAction<Notice | null>>;
  setPresetBlendDuration: Dispatch<SetStateAction<number>>;
  setPresetSequence: Dispatch<SetStateAction<PresetSequenceItem[]>>;
  setPresets: Dispatch<SetStateAction<PresetRecord[]>>;
  setSequenceLoopEnabled: Dispatch<SetStateAction<boolean>>;
  stopPresetTransition: () => void;
  stopSequencePlayback: () => void;
  validPresetIds: Set<string>;
};

export function useLibraryTransfer({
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
}: UseLibraryTransferArgs) {
  // FSA-OPEN-HANDLES: the persisted handle of the last library file
  // opened through the picker, surfaced as a reconnect row. Only the
  // name/timestamp live in state; the handle itself is re-loaded from
  // lib/fileHandleStore.ts at reload time so it can never go stale.
  const [savedLibraryFile, setSavedLibraryFile] = useState<{ name: string; savedAt: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadFileHandleRecord(LIBRARY_FILE_HANDLE_KEY).then((record) => {
      if (!cancelled && record) {
        setSavedLibraryFile({ name: record.name, savedAt: record.savedAt });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleExportLibrary = useCallback(async () => {
    if (isPublicLibraryMode) {
      setLibraryNotice({ tone: 'error', message: 'Export from your private workspace build instead.' });
      return;
    }

    const reuseUnits = getPresetReuseUnitsBundleForExport();
    const payload: PresetLibraryData = {
      version: PRESET_LIBRARY_VERSION,
      exportedAt: new Date().toISOString(),
      currentConfig: normalizeConfig(config),
      activePresetId,
      presetBlendDuration,
      sequenceLoopEnabled,
      presets,
      presetSequence,
      ...(reuseUnits ? { reuseUnits } : {}),
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    // File System Access picker where available; anchor download else.
    const result = await saveBlobFile(
      blob,
      `kalokagathia-library-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
      { description: 'JSON library', accept: { 'application/json': ['.json'] } },
    );
    if (result !== 'cancelled') {
      setLibraryNotice({ tone: 'success', message: 'Library exported.' });
    }
  }, [activePresetId, config, isPublicLibraryMode, presetBlendDuration, presetSequence, presets, sequenceLoopEnabled, setLibraryNotice]);

  const handleImportLibrary = useCallback(async (file: File, mode: 'append' | 'replace') => {
    if (isPublicLibraryMode) {
      setLibraryNotice({ tone: 'error', message: 'Import is disabled in the public build.' });
      return;
    }

    try {
      const text = await file.text();
      const parsed = parsePresetLibraryData(JSON.parse(text));

      if (!parsed) {
        setLibraryNotice({ tone: 'error', message: 'Invalid library JSON.' });
        return;
      }

      stopSequencePlayback();
      stopPresetTransition();

      const presetIdMap = new Map<string, string>();
      const importedPresets = parsed.presets.map((preset) => {
        const nextId = validPresetIds.has(preset.id) || presetIdMap.has(preset.id) ? createPresetId() : preset.id;
        presetIdMap.set(preset.id, nextId);
        return { ...preset, id: nextId };
      });

      const importedSequence = parsed.presetSequence
        .map((item) => ({
          id: createSequenceItemId(),
          presetId: presetIdMap.get(item.presetId) ?? item.presetId,
          label: item.label,
          holdSeconds: item.holdSeconds,
          transitionSeconds: item.transitionSeconds,
          transitionEasing: normalizeSequenceTransitionEasing(item.transitionEasing),
          screenSequenceDriveMode: normalizeSequenceDriveMode(item.screenSequenceDriveMode),
          screenSequenceDriveStrengthMode: normalizeSequenceDriveStrengthMode(item.screenSequenceDriveStrengthMode),
          screenSequenceDriveStrengthOverride: normalizeSequenceDriveStrengthOverride(item.screenSequenceDriveStrengthOverride),
          screenSequenceDriveMultiplier: normalizeSequenceDriveMultiplier(item.screenSequenceDriveMultiplier),
          keyframeConfig: item.keyframeConfig ? normalizeConfig(item.keyframeConfig) : null,
        }))
        .filter((item) => importedPresets.some((preset) => preset.id === item.presetId));

      const reuseUnitsResult = parsed.reuseUnits
        ? mergeStoredPresetReuseUnits(parsed.reuseUnits, mode === 'replace' ? 'replace' : 'merge')
        : null;
      const reuseSuffix = reuseUnitsResult && reuseUnitsResult.totalCount > 0
        ? ` (+${reuseUnitsResult.totalCount} reuse units)`
        : '';

      if (mode === 'replace') {
        setPresets(importedPresets);
        setPresetSequence(importedSequence);
        setPresetBlendDuration(parsed.presetBlendDuration);
        setSequenceLoopEnabled(parsed.sequenceLoopEnabled);
        setActivePresetId(parsed.activePresetId ? (presetIdMap.get(parsed.activePresetId) ?? null) : importedPresets[0]?.id ?? null);
        setActiveSequenceItemId(importedSequence[0]?.id ?? null);
        setConfig(normalizeConfig(parsed.currentConfig));
        setLibraryNotice({ tone: 'success', message: `Library imported: ${importedPresets.length} presets replaced${reuseSuffix}.` });
        return;
      }

      setPresets((prev) => [...prev, ...importedPresets]);
      setPresetSequence((prev) => [...prev, ...importedSequence]);
      setLibraryNotice({ tone: 'success', message: `Library imported: ${importedPresets.length} presets appended${reuseSuffix}.` });
    } catch (error) {
      console.error('Library import failed:', error);
      setLibraryNotice({ tone: 'error', message: 'Library import failed.' });
    }
  }, [
    isPublicLibraryMode,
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
  ]);

  // FSA-OPEN-HANDLES: Import-button entry point, mirroring the project
  // side. In the public build the picker is never opened (same guard
  // as handleImportLibrary, checked first); without the picker API the
  // caller-provided fallback runs (the classic hidden <input
  // type="file"> click), so behaviour on unsupported browsers is
  // identical to before. On a successful pick the handle is persisted
  // for the reconnect row and the file flows through the unchanged
  // handleImportLibrary with the caller's current import mode.
  const handlePickLibraryFile = useCallback(async (
    mode: 'append' | 'replace',
    fallbackOpen: () => void,
  ) => {
    if (isPublicLibraryMode) {
      setLibraryNotice({ tone: 'error', message: 'Import is disabled in the public build.' });
      return;
    }
    if (!isOpenFilePickerSupported()) {
      fallbackOpen();
      return;
    }
    const picked = await pickOpenFile({
      description: 'JSON library',
      accept: { 'application/json': ['.json'] },
    });
    if (picked === 'cancelled') return;
    if (picked === null) {
      fallbackOpen();
      return;
    }
    const savedAt = Date.now();
    void saveFileHandleRecord(LIBRARY_FILE_HANDLE_KEY, picked.handle).then((saved) => {
      if (saved) setSavedLibraryFile({ name: picked.handle.name, savedAt });
    });
    await handleImportLibrary(picked.file, mode);
  }, [handleImportLibrary, isPublicLibraryMode, setLibraryNotice]);

  // FSA-OPEN-HANDLES: re-open the persisted library file. Permission is
  // always re-checked; a 'prompt' state is escalated through
  // requestPermission (this runs from the row's click, i.e. a user
  // gesture). 'unsupported' (no permission API on the handle) proceeds
  // to getFile directly — getFile itself enforces access and its
  // failure lands in the catch below.
  const handleReloadSavedLibraryFile = useCallback(async (mode: 'append' | 'replace') => {
    const record = await loadFileHandleRecord(LIBRARY_FILE_HANDLE_KEY);
    if (!record) {
      setSavedLibraryFile(null);
      return;
    }
    let permission = await queryFileHandlePermission(record.handle, 'read');
    if (permission === 'prompt') {
      permission = await requestFileHandlePermission(record.handle, 'read');
    }
    if (permission === 'denied') {
      setLibraryNotice({ tone: 'error', message: 'Access to the saved library file was not granted.' });
      return;
    }
    try {
      const file = await record.handle.getFile();
      await handleImportLibrary(file, mode);
    } catch (error) {
      console.error('Saved library file reload failed:', error);
      await deleteFileHandleRecord(LIBRARY_FILE_HANDLE_KEY);
      setSavedLibraryFile(null);
      setLibraryNotice({ tone: 'error', message: 'The saved library file is no longer available.' });
    }
  }, [handleImportLibrary, setLibraryNotice]);

  const handleForgetSavedLibraryFile = useCallback(async () => {
    await deleteFileHandleRecord(LIBRARY_FILE_HANDLE_KEY);
    setSavedLibraryFile(null);
  }, []);

  return {
    handleExportLibrary,
    handleForgetSavedLibraryFile,
    handleImportLibrary,
    handlePickLibraryFile,
    handleReloadSavedLibraryFile,
    savedLibraryFileName: savedLibraryFile?.name ?? null,
  };
}
