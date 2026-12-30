/**
 * State Cache export defaults — the settings page's env B16 pane body.
 *
 * UI-RELOC-9 (2026-12-21): the export-default half of the Play
 * tab's State Cache section — the parameter editors for the
 * skinning (stage 3, slice S6) and trail geometry (stage 3,
 * slice S7) exports — moved here under the approved
 * Home→Settings relocation. This is a partial relocation: the
 * section itself stays on the Play tab with capture / save /
 * load, the initial-state and checkpoint blocks, the dedicated
 * playback, and every export action (format choice, save
 * button, status, and the validation note that depends on the
 * held cache) as the operation surface. What moved is only the
 * defaults the exports read: the stateCacheSkinning* /
 * stateCacheTrail* config keys. The config is the single
 * store — the Play-side export handlers resolve the parameters
 * from the same config at export time
 * (resolveStateCacheSkinningFromConfig /
 * resolveStateCacheTrailFromConfig in lib/stateCacheSkinning.ts
 * / lib/stateCacheTrailGeometry.ts), so a value edited here is
 * the value the next export uses. The editor bodies (sliders
 * and number inputs, labels, ranges, steps) are unchanged from
 * the Play tab form: same strings (play.tools.*), same writes
 * through updateConfig. The panel-local operation choices
 * (export format, PRT frame) are not defaults and stayed with
 * the section.
 */
import React from 'react';
import type { ParticleConfig } from '../types';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { useT } from '../lib/i18n';
import { Slider } from './controlPanelParts';

export const StateCacheExportSettingsSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}> = ({ config, updateConfig }) => {
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const t = useT();
  return (
    <div>
      <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.skinningTitle')}</p>
      <Slider
        label={t('play.tools.skinningResolutionLabel')}
        value={config.stateCacheSkinningResolution}
        min={8}
        max={96}
        step={1}
        onChange={(v) => write('stateCacheSkinningResolution', v)}
      />
      <Slider
        label={t('play.tools.skinningIsoLevelLabel')}
        value={config.stateCacheSkinningIsoLevel}
        min={0.05}
        max={2}
        step={0.05}
        onChange={(v) => write('stateCacheSkinningIsoLevel', v)}
      />
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <label className="flex items-center gap-1 text-[10px] text-white/50">
          {t('play.tools.maxParticlesLabel')}
          <input type="number" min={1} step={1} value={config.stateCacheSkinningMaxParticles}
            onChange={(event) => write('stateCacheSkinningMaxParticles', Number(event.target.value))}
            className="w-24 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
        </label>
      </div>
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.trailTitle')}</p>
        <Slider
          label={t('play.tools.trailRadiusLabel')}
          value={config.stateCacheTrailRadius}
          min={0.1}
          max={20}
          step={0.1}
          onChange={(v) => write('stateCacheTrailRadius', v)}
        />
        <Slider
          label={t('play.tools.trailRadialSegmentsLabel')}
          value={config.stateCacheTrailRadialSegments}
          min={3}
          max={32}
          step={1}
          onChange={(v) => write('stateCacheTrailRadialSegments', v)}
        />
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.maxParticlesLabel')}
            <input type="number" min={1} step={1} value={config.stateCacheTrailMaxParticles}
              onChange={(event) => write('stateCacheTrailMaxParticles', Number(event.target.value))}
              className="w-24 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
          </label>
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.trailMaxFramesLabel')}
            <input type="number" min={2} step={1} value={config.stateCacheTrailMaxFrames}
              onChange={(event) => write('stateCacheTrailMaxFrames', Number(event.target.value))}
              className="w-24 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
          </label>
        </div>
        <label className="flex items-center gap-2 text-[11px] text-white/60 mb-3">
          <input
            type="checkbox"
            checked={config.stateCacheTrailWeaveEnabled}
            onChange={(event) => write('stateCacheTrailWeaveEnabled', event.target.checked)}
            className="accent-white"
          />
          {t('play.tools.trailWeaveLabel')}
        </label>
      </div>
    </div>
  );
};
