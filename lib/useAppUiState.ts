import { useEffect, useState } from 'react';
import { loadShellPins, writeShellPins } from './shellPinStore';
import type { ComparePreviewOrientation, LayerFocusMode, LayerToggleState } from '../components/controlPanelTypes';

export function useAppUiState() {
  const [isPlaying, setIsPlaying] = useState(true);
  // A1 (shell block side task, commander decision 2026-12-01/2026-12-02):
  // the detail sheet also starts stored away, matching the shell rule that
  // every edge starts closed. A stored project value still wins on restore
  // (parseProjectData), so projects saved with the sheet open reopen open.
  // UI prototype stage 4 / item 5: isPanelOpen is the sheet's pin, kept in
  // the unified pin store with the edge pins (lib/shellPinStore.ts). It
  // starts from the stored pin (unpinned = closed, so the A1 default holds
  // for anyone who has not pinned the sheet) and every change is stored.
  // A project-file import still sets it from ui.isPanelOpen.
  const [isPanelOpen, setIsPanelOpen] = useState(() => loadShellPins().sheet);
  useEffect(() => {
    writeShellPins({ sheet: isPanelOpen });
  }, [isPanelOpen]);
  const [saveTrigger, setSaveTrigger] = useState(0);
  const [isPresetTransitioning, setIsPresetTransitioning] = useState(false);
  const [videoExportMode, setVideoExportMode] = useState<'current' | 'sequence'>('sequence');
  const [videoDurationSeconds, setVideoDurationSeconds] = useState(8);
  const [videoFps, setVideoFps] = useState(30);
  const [layerFocusMode, setLayerFocusMode] = useState<LayerFocusMode>('all');
  const [layerMuteState, setLayerMuteState] = useState<LayerToggleState>({ layer1: false, layer2: false, layer3: false });
  const [layerLockState, setLayerLockState] = useState<LayerToggleState>({ layer1: false, layer2: false, layer3: false });
  const [comparePreviewEnabled, setComparePreviewEnabled] = useState(false);
  const [comparePreviewOrientation, setComparePreviewOrientation] = useState<ComparePreviewOrientation>('vertical');
  const [comparePreviewSlotIndex, setComparePreviewSlotIndex] = useState(0);

  return {
    comparePreviewEnabled,
    comparePreviewOrientation,
    comparePreviewSlotIndex,
    isPanelOpen,
    isPlaying,
    isPresetTransitioning,
    layerFocusMode,
    layerLockState,
    layerMuteState,
    saveTrigger,
    setComparePreviewEnabled,
    setComparePreviewOrientation,
    setComparePreviewSlotIndex,
    setIsPanelOpen,
    setIsPlaying,
    setIsPresetTransitioning,
    setLayerFocusMode,
    setLayerLockState,
    setLayerMuteState,
    setSaveTrigger,
    setVideoDurationSeconds,
    setVideoExportMode,
    setVideoFps,
    videoDurationSeconds,
    videoExportMode,
    videoFps,
  };
}
