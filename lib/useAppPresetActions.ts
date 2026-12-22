import { useCallback } from 'react';
import type { PresetRecord } from '../types';
import { maybeWarnHeavyPreset } from './gpuTierWarnings';
import { requestSceneAutoRotationReset } from './sceneAutoRotationReset';
import { fireEventRulesLive } from './eventRules';

type UseAppPresetActionsArgs = {
  applyConfigInstant: (nextConfig: PresetRecord['config'], nextPresetId?: string | null) => boolean;
  applyConfigMorph: (targetConfig: PresetRecord['config'], durationSeconds: number, nextPresetId?: string | null) => boolean;
  presetBlendDuration: number;
  presets: PresetRecord[];
  stopSequencePlayback: () => void;
};

export function useAppPresetActions({
  applyConfigInstant,
  applyConfigMorph,
  presetBlendDuration,
  presets,
  stopSequencePlayback,
}: UseAppPresetActionsArgs) {
  const applyPresetInstant = useCallback((presetId: string) => {
    const preset = presets.find((entry) => entry.id === presetId);
    if (!preset) {
      return false;
    }

    requestSceneAutoRotationReset();
    return applyConfigInstant(preset.config, presetId);
  }, [applyConfigInstant, presets]);

  const applyPresetMorph = useCallback((presetId: string) => {
    const preset = presets.find((entry) => entry.id === presetId);
    if (!preset) {
      return false;
    }

    requestSceneAutoRotationReset();
    return applyConfigMorph(preset.config, presetBlendDuration, presetId);
  }, [applyConfigMorph, presetBlendDuration, presets]);

  const handleLoadPreset = useCallback((presetId: string) => {
    stopSequencePlayback();
    const preset = presets.find((entry) => entry.id === presetId);
    if (preset) maybeWarnHeavyPreset(preset);
    if (applyPresetInstant(presetId)) {
      // #466: typed internal event — scene rules matching
      // 'preset-applied' fire through the live path.
      fireEventRulesLive({ type: 'scene', sceneEvent: 'preset-applied' });
    }
  }, [applyPresetInstant, presets, stopSequencePlayback]);

  const handleTransitionToPreset = useCallback((presetId: string) => {
    stopSequencePlayback();
    const preset = presets.find((entry) => entry.id === presetId);
    if (preset) maybeWarnHeavyPreset(preset);
    if (applyPresetMorph(presetId)) {
      // #466: typed internal event — scene rules matching
      // 'preset-applied' fire through the live path.
      fireEventRulesLive({ type: 'scene', sceneEvent: 'preset-applied' });
    }
  }, [applyPresetMorph, presets, stopSequencePlayback]);

  return {
    handleLoadPreset,
    handleTransitionToPreset,
  };
}
