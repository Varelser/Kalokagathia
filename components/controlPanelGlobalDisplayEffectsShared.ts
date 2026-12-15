import type { ParticleConfig } from '../types';
import type { ControlPanelContentProps } from './controlPanelTabsShared';

export type UpdateConfig = ControlPanelContentProps['updateConfig'];
export type ApplyScreenFxPreset = ControlPanelContentProps['applyScreenFxPreset'];
export type StampScriptBakeOutputHash = ControlPanelContentProps['stampScriptBakeOutputHash'];

export interface GlobalDisplayEffectsSharedProps {
  config: ParticleConfig;
  updateConfig: UpdateConfig;
}

export interface GlobalDisplayScreenFxSectionProps extends GlobalDisplayEffectsSharedProps {
  applyScreenFxPreset: ApplyScreenFxPreset;
}

export interface GlobalDisplayEffectsSectionProps extends GlobalDisplayScreenFxSectionProps {
  stampScriptBakeOutputHash: StampScriptBakeOutputHash;
}

export interface GlobalDisplayScriptBakeSectionProps extends GlobalDisplayEffectsSharedProps {
  stampScriptBakeOutputHash: StampScriptBakeOutputHash;
}
