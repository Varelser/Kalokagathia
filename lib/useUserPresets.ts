import { useCallback, useEffect, useRef, useState } from 'react';
import type { ParticleConfig, PresetRecord } from '../types';
import { normalizeConfig } from './appState';
import type { Notice } from './audioControllerTypes';
import { maybeWarnHeavyPreset } from './gpuTierWarnings';
import { persistPresetRecordsVerifiedIdb } from './presetLibraryPersist';
import { createPresetRecord, duplicatePresetRecord } from './presetRecordFactory';
import { requestSceneAutoRotationReset } from './sceneAutoRotationReset';
import { getHydratedPayload, useStorageHydrated } from './storageDb';
import {
  USER_PRESET_LIMIT,
  USER_PRESETS_STORAGE_KEY,
  checkUserPresetCapacity,
  loadUserPresetRecords,
  parseUserPresetRecords,
} from './userPresetStore';

type UseUserPresetsArgs = {
  /**
   * Public scope only (decided 2026-11-30): in private scope the hook is
   * disabled — it touches no storage, persists nothing, and the panel
   * never renders the block — so the existing library behaviour there is
   * completely unchanged.
   */
  enabled: boolean;
  config: ParticleConfig;
  applyConfigInstant: (nextConfig: PresetRecord['config'], nextPresetId?: string | null) => boolean;
  applyConfigMorph: (targetConfig: PresetRecord['config'], durationSeconds: number, nextPresetId?: string | null) => boolean;
  presetBlendDuration: number;
};

export type UseUserPresetsResult = {
  userPresets: PresetRecord[];
  activeUserPresetId: string | null;
  userPresetNotice: Notice | null;
  userPresetLimit: number;
  isUserPresetLimitReached: boolean;
  dismissUserPresetNotice: () => void;
  createUserPreset: (name: string) => PresetRecord | null;
  overwriteUserPreset: (presetId: string) => void;
  renameUserPreset: (presetId: string, nextName: string) => void;
  duplicateUserPreset: (presetId: string) => void;
  deleteUserPreset: (presetId: string) => void;
  loadUserPreset: (presetId: string) => void;
  transitionToUserPreset: (presetId: string) => void;
};

/**
 * State + persistence for the visitor's own presets in the public build.
 * Deliberately separate from usePresetLibrary: that hook owns the
 * bundled/starter library semantics (including the public read-only
 * guard, which this hook never weakens — it only ever reads/writes the
 * user-preset payload key). Loading a user preset applies through the
 * same applyConfigInstant / applyConfigMorph paths as the library, with
 * a null library preset id so the bundled library's active-preset
 * tracking is untouched; which user preset is active is tracked here.
 */
export function useUserPresets({
  enabled,
  config,
  applyConfigInstant,
  applyConfigMorph,
  presetBlendDuration,
}: UseUserPresetsArgs): UseUserPresetsResult {
  const storageHydrated = useStorageHydrated(enabled);
  const [storageReady, setStorageReady] = useState<boolean>(() => !enabled);
  const userEditedRef = useRef(false);
  const persistFailedRef = useRef(false);
  const persistRunRef = useRef(0);

  const [userPresets, setUserPresetsState] = useState<PresetRecord[]>(() => (
    enabled ? loadUserPresetRecords() : []
  ));
  const setUserPresets = useCallback((updater: (prev: PresetRecord[]) => PresetRecord[]) => {
    userEditedRef.current = true;
    setUserPresetsState(updater);
  }, []);
  const [activeUserPresetId, setActiveUserPresetId] = useState<string | null>(null);
  const [userPresetNotice, setUserPresetNotice] = useState<Notice | null>(null);

  // IndexedDB fill-in, mirroring usePresetLibrary: once hydration has
  // settled, the IndexedDB payload is authoritative. An untouched list
  // is replaced wholesale; records created in the brief pre-hydration
  // window stay in front so no edit is lost. Runs once, then unlocks
  // persistence.
  useEffect(() => {
    if (!enabled || !storageHydrated || storageReady) {
      return;
    }
    const raw = getHydratedPayload(USER_PRESETS_STORAGE_KEY);
    if (typeof raw === 'string') {
      const fromIdb = parseUserPresetRecords(raw);
      setUserPresetsState((prev) => {
        if (!userEditedRef.current) {
          return fromIdb;
        }
        const idbIds = new Set(fromIdb.map((preset) => preset.id));
        const userOnly = prev.filter((preset) => !idbIds.has(preset.id));
        return [...userOnly, ...fromIdb];
      });
    }
    setStorageReady(true);
  }, [enabled, storageHydrated, storageReady]);

  // Verified persistence, same helper and failure surfacing as the
  // library. An emptied list IS persisted once the visitor has edited:
  // the stored "[]" reads back as "no user presets", so deleting the
  // last record cannot resurrect it on the next visit.
  useEffect(() => {
    if (!enabled || !storageReady || typeof window === 'undefined') {
      return;
    }
    if (userPresets.length === 0 && !userEditedRef.current) {
      return;
    }
    const runId = ++persistRunRef.current;
    persistPresetRecordsVerifiedIdb(USER_PRESETS_STORAGE_KEY, userPresets)
      .then((result) => {
        if (runId !== persistRunRef.current) {
          return;
        }
        if (!result.ok) {
          console.warn(`Failed to persist ${USER_PRESETS_STORAGE_KEY}:`, result.reason);
          if (!persistFailedRef.current) {
            persistFailedRef.current = true;
            setUserPresetNotice({
              tone: 'error',
              message: '自分のプリセットの保存に失敗しました（ブラウザの保存容量不足の可能性があります）。古いプリセットを削除してからお試しください。',
            });
          }
        } else {
          persistFailedRef.current = false;
        }
      })
      .catch((error) => {
        if (runId !== persistRunRef.current) {
          return;
        }
        console.warn(`Failed to persist ${USER_PRESETS_STORAGE_KEY}:`, error);
        if (!persistFailedRef.current) {
          persistFailedRef.current = true;
          setUserPresetNotice({
            tone: 'error',
            message: '自分のプリセットの保存に失敗しました（ブラウザの保存容量不足の可能性があります）。古いプリセットを削除してからお試しください。',
          });
        }
      });
  }, [enabled, storageReady, userPresets]);

  const dismissUserPresetNotice = useCallback(() => {
    setUserPresetNotice(null);
  }, []);

  const createUserPreset = useCallback((name: string): PresetRecord | null => {
    if (!enabled) {
      return null;
    }
    const capacity = checkUserPresetCapacity(userPresets);
    if (!capacity.ok) {
      setUserPresetNotice({
        tone: 'error',
        message: `自分のプリセットは最大 ${USER_PRESET_LIMIT} 件までです。古いプリセットを削除してから保存してください。`,
      });
      return null;
    }
    const preset = createPresetRecord(config, name, userPresets.length);
    setUserPresets((prev) => [preset, ...prev]);
    setActiveUserPresetId(preset.id);
    return preset;
  }, [config, enabled, setUserPresets, userPresets]);

  const overwriteUserPreset = useCallback((presetId: string) => {
    if (!enabled) {
      return;
    }
    // Overwriting never grows the list, so the save limit does not
    // apply here (see checkUserPresetCapacity).
    const now = new Date().toISOString();
    setUserPresets((prev) => prev.map((preset) => (
      preset.id === presetId
        ? { ...preset, config: normalizeConfig(config), updatedAt: now }
        : preset
    )));
    setActiveUserPresetId(presetId);
  }, [config, enabled, setUserPresets]);

  const renameUserPreset = useCallback((presetId: string, nextName: string) => {
    if (!enabled) {
      return;
    }
    const trimmedName = nextName.trim();
    if (!trimmedName) {
      return;
    }
    const now = new Date().toISOString();
    setUserPresets((prev) => prev.map((preset) => (
      preset.id === presetId
        ? { ...preset, name: trimmedName, updatedAt: now }
        : preset
    )));
  }, [enabled, setUserPresets]);

  const duplicateUserPreset = useCallback((presetId: string) => {
    if (!enabled) {
      return;
    }
    const capacity = checkUserPresetCapacity(userPresets);
    if (!capacity.ok) {
      setUserPresetNotice({
        tone: 'error',
        message: `自分のプリセットは最大 ${USER_PRESET_LIMIT} 件までです。古いプリセットを削除してから複製してください。`,
      });
      return;
    }
    const sourcePreset = userPresets.find((preset) => preset.id === presetId);
    if (!sourcePreset) {
      return;
    }
    const duplicate = duplicatePresetRecord(sourcePreset);
    setUserPresets((prev) => [duplicate, ...prev]);
    setActiveUserPresetId(duplicate.id);
    requestSceneAutoRotationReset();
    applyConfigInstant(normalizeConfig(duplicate.config), null);
  }, [applyConfigInstant, enabled, setUserPresets, userPresets]);

  const deleteUserPreset = useCallback((presetId: string) => {
    if (!enabled) {
      return;
    }
    setUserPresets((prev) => prev.filter((preset) => preset.id !== presetId));
    setActiveUserPresetId((prev) => (prev === presetId ? null : prev));
  }, [enabled, setUserPresets]);

  const loadUserPreset = useCallback((presetId: string) => {
    if (!enabled) {
      return;
    }
    const preset = userPresets.find((entry) => entry.id === presetId);
    if (!preset) {
      return;
    }
    maybeWarnHeavyPreset(preset);
    requestSceneAutoRotationReset();
    if (applyConfigInstant(preset.config, null)) {
      setActiveUserPresetId(presetId);
    }
  }, [applyConfigInstant, enabled, userPresets]);

  const transitionToUserPreset = useCallback((presetId: string) => {
    if (!enabled) {
      return;
    }
    const preset = userPresets.find((entry) => entry.id === presetId);
    if (!preset) {
      return;
    }
    maybeWarnHeavyPreset(preset);
    requestSceneAutoRotationReset();
    if (applyConfigMorph(preset.config, presetBlendDuration, null)) {
      setActiveUserPresetId(presetId);
    }
  }, [applyConfigMorph, enabled, presetBlendDuration, userPresets]);

  return {
    userPresets,
    activeUserPresetId,
    userPresetNotice,
    userPresetLimit: USER_PRESET_LIMIT,
    isUserPresetLimitReached: userPresets.length >= USER_PRESET_LIMIT,
    dismissUserPresetNotice,
    createUserPreset,
    overwriteUserPreset,
    renameUserPreset,
    duplicateUserPreset,
    deleteUserPreset,
    loadUserPreset,
    transitionToUserPreset,
  };
}
