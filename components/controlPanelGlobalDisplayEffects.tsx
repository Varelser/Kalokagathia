import React from 'react';

import type { GlobalDisplayEffectsSectionProps } from './controlPanelGlobalDisplayEffectsShared';
import { GlobalDisplayGpgpuSection } from './controlPanelGlobalDisplayGpgpu';
import { GlobalDisplayPostFxSection } from './controlPanelGlobalDisplayPostFx';
import { GlobalDisplayScreenFxSection } from './controlPanelGlobalDisplayScreenFx';

export const GlobalDisplayEffectsSection: React.FC<GlobalDisplayEffectsSectionProps> = ({
  applyScreenFxPreset,
  config,
  stampScriptBakeOutputHash,
  updateConfig,
}) => (
  <>
    <GlobalDisplayPostFxSection config={config} updateConfig={updateConfig} />
    <GlobalDisplayGpgpuSection config={config} updateConfig={updateConfig} stampScriptBakeOutputHash={stampScriptBakeOutputHash} />
    <GlobalDisplayScreenFxSection
      applyScreenFxPreset={applyScreenFxPreset}
      config={config}
      updateConfig={updateConfig}
    />
  </>
);
