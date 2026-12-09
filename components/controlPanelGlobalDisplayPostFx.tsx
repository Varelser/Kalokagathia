import React from 'react';

import type { ParticleConfig } from '../types';
import { buildPostFxStackPatch, getPostFxStackBundleById, POST_FX_STACK_BUNDLES, inferPostFxStackBundleId } from '../lib/postFxLibrary';
import { getOrderedActivePostFxStageIds } from '../lib/postFxStack';
import { Slider, Toggle } from './controlPanelParts';
import { useT } from '../lib/i18n';
import { CustomPostGlslBlock } from './controlPanelGlobalDisplayPostFxCustom';
import { GlslSharedSnippetsBlock } from './controlPanelGlobalDisplayGlslSharedSnippets';
import { PostFxStackGraph } from './controlPanelPostFxStackGraph';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';

// TD §7 stage 3 (Phase 35): the PostFx unit coexists as
// the classic slider section (節) and the stage-order
// graph (グラフ), switched here at the unit level.
const POSTFX_VIEW_STORAGE_KEY = 'kalokagathia.postFxView.v1';
type PostFxView = 'panel' | 'graph';
const loadPostFxView = (): PostFxView => {
  try {
    return localStorage.getItem(POSTFX_VIEW_STORAGE_KEY) === 'graph' ? 'graph' : 'panel';
  } catch {
    return 'panel';
  }
};

export const GlobalDisplayPostFxSection: React.FC<GlobalDisplayEffectsSharedProps> = ({
  config,
  updateConfig,
}) => {
  const [view, setView] = React.useState<PostFxView>(loadPostFxView);
  const changeView = (next: PostFxView) => {
    setView(next);
    try { localStorage.setItem(POSTFX_VIEW_STORAGE_KEY, next); } catch { /* storage unavailable */ }
  };
  const t = useT();
  const activePostStackBundle = getPostFxStackBundleById(inferPostFxStackBundleId(config));
  const activePostStages = getOrderedActivePostFxStageIds(config).map((stage) => stage.replace(/-/g, ' '));

  const applyPostFxStackBundle = (bundleId: string) => {
    const patch = buildPostFxStackPatch(bundleId);
    (Object.keys(patch) as Array<keyof typeof patch>).forEach((key) => {
      const value = patch[key];
      if (typeof value !== 'undefined') {
        updateConfig(key as keyof ParticleConfig, value as ParticleConfig[keyof ParticleConfig]);
      }
    });
  };

  return (
    <>
      <div className="mt-5 rounded border border-white/10 bg-white/5 p-3">
        <div className="mb-3 text-[10px] uppercase tracking-widest font-bold text-white/70">Post Processing</div>
        <div className="mb-4 flex items-center gap-2">
          <span className="text-[10px] uppercase tracking-widest text-white/45">{t('global.postFx.viewLabel')}</span>
          <span className="flex items-center gap-1 rounded-md bg-[#171717] p-1" title={t('global.postFx.viewTitle')}>
            {(['panel', 'graph'] as PostFxView[]).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => changeView(v)}
                className={`rounded px-2.5 py-1 text-[10px] tracking-wider transition-colors ${
                  view === v ? 'bg-white/[0.14] text-white' : 'text-[#a3a3a3] hover:text-white'
                }`}
              >
                {v === 'panel' ? t('tabs.viewPanel') : t('tabs.viewGraph')}
              </button>
            ))}
          </span>
        </div>
        {view === 'graph' ? (
          <PostFxStackGraph config={config} updateConfig={updateConfig} />
        ) : (
          <>
        <Toggle
          label="Stack Profile"
          value={config.postFxStackProfile}
          options={[
            { label: 'Manual', val: 'manual' },
            { label: 'Praxis', val: 'touch-feedback' },
            { label: 'Konis', val: 'particular-glow' },
            { label: 'Retro', val: 'retro-feedback' },
            { label: 'Dream', val: 'dream-smear' },
          ]}
          onChange={(v) => updateConfig('postFxStackProfile', v)}
        />
        <div className="mt-3 rounded border border-white/10 bg-black/20 p-2">
          <div className="mb-2 flex items-center justify-between gap-2 text-[9px] uppercase tracking-widest text-white/40">
            <span>Independent post stacks</span>
            <span>{activePostStackBundle ? activePostStackBundle.label : 'Custom'}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {POST_FX_STACK_BUNDLES.map((bundle) => {
              const active = activePostStackBundle?.id === bundle.id;
              return (
                <button
                  key={bundle.id}
                  onClick={() => applyPostFxStackBundle(bundle.id)}
                  title={bundle.summary}
                  className={`rounded border px-2 py-2 text-left transition-colors ${active ? 'border-cyan-300/40 bg-cyan-400/10 text-cyan-100' : 'border-white/10 bg-black/10 text-white/70 hover:bg-white/5'}`}
                >
                  <div className="text-[9px] uppercase tracking-widest">{bundle.label}</div>
                  <div className="mt-1 text-[9px] leading-relaxed text-white/45">{bundle.emphasis.join(' · ')}</div>
                </button>
              );
            })}
          </div>
          <div className="mt-2 text-[9px] text-white/40">
            Active order · {activePostStages.length > 0 ? activePostStages.join(' → ') : 'No post stages enabled'}
          </div>
        </div>
        <Toggle
          label="Bloom"
          value={config.postBloomEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postBloomEnabled', v)}
        />
        {config.postBloomEnabled && (
          <>
            <Slider label="Bloom Intensity" value={config.postBloomIntensity} min={0} max={5} step={0.05} onChange={(v) => updateConfig('postBloomIntensity', v)} />
            <Slider label="Bloom Radius" value={config.postBloomRadius} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postBloomRadius', v)} />
            <Slider label="Luminance Threshold" value={config.postBloomThreshold} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postBloomThreshold', v)} />
          </>
        )}
        <Toggle
          label="Chromatic Aberration"
          value={config.postChromaticAberrationEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postChromaticAberrationEnabled', v)}
        />
        {config.postChromaticAberrationEnabled && (
          <Slider label="CA Offset" value={config.postChromaticAberrationOffset} min={0} max={0.01} step={0.0001} onChange={(v) => updateConfig('postChromaticAberrationOffset', v)} />
        )}
        <Toggle label="Depth of Field" value={config.postDofEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('postDofEnabled', v)} />
        {config.postDofEnabled && (
          <>
            <Slider label="Focus Distance" value={config.postDofFocusDistance} min={0} max={1} step={0.001} onChange={(v) => updateConfig('postDofFocusDistance', v)} />
            <Slider label="Focal Length" value={config.postDofFocalLength} min={0.001} max={0.3} step={0.001} onChange={(v) => updateConfig('postDofFocalLength', v)} />
            <Slider label="Bokeh Scale" value={config.postDofBokehScale} min={0.1} max={10} step={0.1} onChange={(v) => updateConfig('postDofBokehScale', v)} />
            <Toggle label={t('global.postFx.dofTrackParticles')} value={config.postDofTrackParticles} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('postDofTrackParticles', v)} />
            {config.postDofTrackParticles && (
              <Slider label={t('global.postFx.dofTrackZone')} value={config.postDofTrackZone} min={0} max={3} step={1} onChange={(v) => updateConfig('postDofTrackZone', Math.round(v))} />
            )}
          </>
        )}
        <Toggle label="Motion Blur" value={config.postMbEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('postMbEnabled', v)} />
        {config.postMbEnabled && (
          <>
            <div className="mt-1 mb-2 text-[9px] text-white/40 leading-relaxed">
              {t('global.postFx.mbNote')}
            </div>
            <Slider label="MB Strength" value={config.postMbStrength} min={0} max={4} step={0.05} onChange={(v) => updateConfig('postMbStrength', v)} />
            <Slider label="MB Samples" value={config.postMbSamples} min={1} max={16} step={1} onChange={(v) => updateConfig('postMbSamples', Math.round(v))} />
            <Toggle label={t('global.postFx.mbParticleOnly')} value={config.postMbParticleOnly} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('postMbParticleOnly', v)} />
          </>
        )}
        <Toggle
          label="Noise"
          value={config.postNoiseEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postNoiseEnabled', v)}
        />
        {config.postNoiseEnabled && (
          <Slider label="Noise Opacity" value={config.postNoiseOpacity} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postNoiseOpacity', v)} />
        )}
        <Toggle
          label="Vignette"
          value={config.postVignetteEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postVignetteEnabled', v)}
        />
        {config.postVignetteEnabled && (
          <>
            <Slider label="Vignette Offset" value={config.postVignetteOffset} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postVignetteOffset', v)} />
            <Slider label="Vignette Darkness" value={config.postVignetteDarkness} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postVignetteDarkness', v)} />
          </>
        )}
        <Toggle
          label="Brightness / Contrast"
          value={config.postBrightnessContrastEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postBrightnessContrastEnabled', v)}
        />
        {config.postBrightnessContrastEnabled && (
          <>
            <Slider label="Brightness" value={config.postBrightness} min={-1} max={1} step={0.01} onChange={(v) => updateConfig('postBrightness', v)} />
            <Slider label="Contrast" value={config.postContrastAmount} min={-1} max={1} step={0.01} onChange={(v) => updateConfig('postContrastAmount', v)} />
          </>
        )}
        <Toggle
          label="Feedback (GPU)"
          value={config.postFeedbackEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postFeedbackEnabled', v)}
        />
        {config.postFeedbackEnabled && (
          <>
            <Slider label="Feedback Decay" value={config.postFeedbackDecay} min={0} max={0.97} step={0.01} onChange={(v) => updateConfig('postFeedbackDecay', v)} />
            <Slider label="Feedback Zoom" value={config.postFeedbackZoom} min={0.95} max={1.05} step={0.001} onChange={(v) => updateConfig('postFeedbackZoom', v)} />
            <Slider label="Feedback Rotation" value={config.postFeedbackRotation} min={-0.1} max={0.1} step={0.001} onChange={(v) => updateConfig('postFeedbackRotation', v)} />
            <Toggle
              label={t('global.postFx.feedbackMask')}
              value={config.postFeedbackMaskEnabled}
              options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
              onChange={(v) => updateConfig('postFeedbackMaskEnabled', v)}
            />
            {config.postFeedbackMaskEnabled && (
              <>
                <Slider label="Feedback Mask Strength" value={config.postFeedbackMaskStrength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postFeedbackMaskStrength', v)} />
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                  {config.gpgpuMaskSource
                    ? t('global.postFx.feedbackMaskNoteActive')
                    : t('global.postFx.feedbackMaskNoteNoSource')}
                </div>
              </>
            )}
          </>
        )}
        <Toggle
          label="Kaleidoscope / Mirror"
          value={config.postKaleidoscopeEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postKaleidoscopeEnabled', v)}
        />
        {config.postKaleidoscopeEnabled && (
          <>
            <Slider label="Kaleidoscope Segments" value={config.postKaleidoscopeSegments} min={2} max={16} step={1} onChange={(v) => updateConfig('postKaleidoscopeSegments', v)} />
            <Slider label="Kaleidoscope Rotation" value={config.postKaleidoscopeRotation} min={-3.14} max={3.14} step={0.01} onChange={(v) => updateConfig('postKaleidoscopeRotation', v)} />
          </>
        )}
        <Toggle
          label={t('global.postFx.fractal')}
          value={config.postFractalEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postFractalEnabled', v)}
        />
        {config.postFractalEnabled && (
          <>
            <Toggle
              label="Fractal Kind"
              value={config.postFractalKind}
              options={[{ label: 'Mandelbrot', val: 'mandelbrot' as const }, { label: 'Julia', val: 'julia' as const }]}
              onChange={(v) => updateConfig('postFractalKind', v)}
            />
            <Slider label="Fractal Center X" value={config.postFractalCenterX} min={-2} max={2} step={0.01} onChange={(v) => updateConfig('postFractalCenterX', v)} />
            <Slider label="Fractal Center Y" value={config.postFractalCenterY} min={-2} max={2} step={0.01} onChange={(v) => updateConfig('postFractalCenterY', v)} />
            <Slider label="Fractal Zoom" value={config.postFractalZoom} min={0.05} max={1000} step={0.05} onChange={(v) => updateConfig('postFractalZoom', v)} />
            <Slider label="Fractal Iterations" value={config.postFractalIterations} min={1} max={256} step={1} onChange={(v) => updateConfig('postFractalIterations', Math.round(v))} />
            {config.postFractalKind === 'julia' && (
              <>
                <Slider label="Julia Constant X" value={config.postFractalJuliaX} min={-2} max={2} step={0.005} onChange={(v) => updateConfig('postFractalJuliaX', v)} />
                <Slider label="Julia Constant Y" value={config.postFractalJuliaY} min={-2} max={2} step={0.005} onChange={(v) => updateConfig('postFractalJuliaY', v)} />
              </>
            )}
            <Slider label="Fractal Mix" value={config.postFractalMix} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postFractalMix', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.fractalNote')}
            </div>
          </>
        )}
        <Toggle
          label={t('global.postFx.composite')}
          value={config.postCompositeEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postCompositeEnabled', v)}
        />
        {config.postCompositeEnabled && (
          <>
            <Toggle
              label={t('global.postFx.compositeSource')}
              value={config.postCompositeSource}
              options={[{ label: 'Text Raster', val: 'text-raster' as const }, { label: 'Text Raster (Layer 3)', val: 'text-raster:layer3' as const }, { label: 'Path Raster', val: 'path-raster' as const }, { label: 'Edge Output', val: 'edge-output' as const }, { label: 'Noise Field', val: 'noise-field' as const }, { label: 'Reaction Field', val: 'reaction-field' as const }, { label: 'Reaction Field (Layer 3)', val: 'reaction-field:layer3' as const }]}
              onChange={(v) => updateConfig('postCompositeSource', v)}
            />
            <Toggle
              label={t('global.postFx.compositeMode')}
              value={config.postCompositeMode}
              options={[{ label: 'Normal', val: 'normal' as const }, { label: 'Multiply', val: 'multiply' as const }, { label: 'Screen', val: 'screen' as const }, { label: 'Overlay', val: 'overlay' as const }, { label: 'Soft Light', val: 'soft-light' as const }, { label: 'Difference', val: 'difference' as const }, { label: 'Add', val: 'add' as const }, { label: 'Subtract', val: 'subtract' as const }]}
              onChange={(v) => updateConfig('postCompositeMode', v)}
            />
            <Slider label="Composite Mix" value={config.postCompositeMix} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postCompositeMix', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.compositeNote')}
            </div>
          </>
        )}
        <Toggle
          label={t('global.postFx.glitch')}
          value={config.postGlitchEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postGlitchEnabled', v)}
        />
        {config.postGlitchEnabled && (
          <>
            <Slider label="Glitch Amount" value={config.postGlitchAmount} min={0} max={0.25} step={0.005} onChange={(v) => updateConfig('postGlitchAmount', v)} />
            <Slider label="Glitch Bands" value={config.postGlitchBands} min={2} max={128} step={1} onChange={(v) => updateConfig('postGlitchBands', Math.round(v))} />
            <Slider label="Glitch Rate" value={config.postGlitchRate} min={0.5} max={30} step={0.5} onChange={(v) => updateConfig('postGlitchRate', v)} />
            <Slider label={t('global.postFx.glitchBlocks')} value={config.postGlitchBlocks} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postGlitchBlocks', v)} />
            <Slider label={t('global.postFx.glitchChannelShift')} value={config.postGlitchChannelShift} min={0} max={0.1} step={0.002} onChange={(v) => updateConfig('postGlitchChannelShift', v)} />
            <Slider label={t('global.postFx.glitchChannelDrop')} value={config.postGlitchChannelDrop} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postGlitchChannelDrop', v)} />
            <Slider label={t('global.postFx.glitchMosh')} value={config.postGlitchMosh} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postGlitchMosh', v)} />
            <Slider label={t('global.postFx.glitchMoshDrag')} value={config.postGlitchMoshDrag} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postGlitchMoshDrag', v)} />
            <Slider label={t('global.postFx.glitchMoshDecay')} value={config.postGlitchMoshDecay} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postGlitchMoshDecay', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.glitchNote')}
            </div>
          </>
        )}
        <Toggle
          label={t('global.postFx.pixelSort')}
          value={config.postPixelSortEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postPixelSortEnabled', v)}
        />
        {config.postPixelSortEnabled && (
          <>
            <Toggle
              label="Pixel Sort Direction"
              value={config.postPixelSortDirection}
              options={[{ label: 'Horizontal', val: 'horizontal' as const }, { label: 'Vertical', val: 'vertical' as const }]}
              onChange={(v) => updateConfig('postPixelSortDirection', v)}
            />
            <Slider label="Pixel Sort Low" value={config.postPixelSortLow} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postPixelSortLow', v)} />
            <Slider label="Pixel Sort High" value={config.postPixelSortHigh} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postPixelSortHigh', v)} />
            <Slider label="Pixel Sort Passes" value={config.postPixelSortPasses} min={1} max={64} step={1} onChange={(v) => updateConfig('postPixelSortPasses', Math.round(v))} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.pixelSortNote')}
            </div>
          </>
        )}
        <Toggle
          label={t('global.postFx.cellular')}
          value={config.postCellularEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postCellularEnabled', v)}
        />
        {config.postCellularEnabled && (
          <>
            <Toggle
              label="Cellular Rule"
              value={config.postCellularRule}
              options={[{ label: 'Life', val: 'life' as const }, { label: 'HighLife', val: 'highlife' as const }, { label: 'Day & Night', val: 'daynight' as const }, { label: 'Seeds', val: 'seeds' as const }, { label: 'Maze', val: 'maze' as const }, { label: 'Coral', val: 'coral' as const }]}
              onChange={(v) => updateConfig('postCellularRule', v)}
            />
            <Slider label="Cellular Cell Size" value={config.postCellularCellSize} min={1} max={16} step={1} onChange={(v) => updateConfig('postCellularCellSize', Math.round(v))} />
            <Slider label="Cellular Seed Threshold" value={config.postCellularSeedThreshold} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postCellularSeedThreshold', v)} />
            <Slider label="Cellular Mix" value={config.postCellularMix} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postCellularMix', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.cellularNote')}
            </div>
          </>
        )}
        <Toggle
          label="Slit Scan (temporal bands)"
          value={config.postSlitScanEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postSlitScanEnabled', v)}
        />
        {config.postSlitScanEnabled && (
          <>
            <Slider label="Slit Scan Bands" value={config.postSlitScanBands} min={4} max={64} step={1} onChange={(v) => updateConfig('postSlitScanBands', v)} />
            <Slider label="Slit Scan Cycle" value={config.postSlitScanCycle} min={2} max={120} step={1} onChange={(v) => updateConfig('postSlitScanCycle', v)} />
          </>
        )}
        <Toggle
          label="Radial Blur"
          value={config.postRadialBlurEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postRadialBlurEnabled', v)}
        />
        {config.postRadialBlurEnabled && (
          <Slider label="Radial Blur Strength" value={config.postRadialBlurStrength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postRadialBlurStrength', v)} />
        )}
        <div className="mb-1 mt-4 text-[9px] uppercase tracking-widest opacity-60">LightFX (Auge / Aster / Phos)</div>
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.postFx.lightFxNote')}
        </div>
        <Slider label="Light Position X" value={config.postLightX} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postLightX', v)} />
        <Slider label="Light Position Y" value={config.postLightY} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postLightY', v)} />
        <Toggle
          label={t('global.postFx.auge')}
          value={config.postShineEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postShineEnabled', v)}
        />
        {config.postShineEnabled && (
          <>
            <Slider label="Auge Intensity" value={config.postShineIntensity} min={0} max={3} step={0.05} onChange={(v) => updateConfig('postShineIntensity', v)} />
            <Slider label="Auge Length" value={config.postShineLength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postShineLength', v)} />
            <Slider label="Auge Threshold" value={config.postShineThreshold} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postShineThreshold', v)} />
            <Slider label="Auge Density Attenuation" value={config.postShineDensity} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postShineDensity', v)} />
          </>
        )}
        <Toggle
          label={t('global.postFx.aster')}
          value={config.postStarglowEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postStarglowEnabled', v)}
        />
        {config.postStarglowEnabled && (
          <>
            <Slider label="Aster Intensity" value={config.postStarglowIntensity} min={0} max={3} step={0.05} onChange={(v) => updateConfig('postStarglowIntensity', v)} />
            <Slider label="Aster Length" value={config.postStarglowLength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postStarglowLength', v)} />
            <Slider label="Aster Threshold" value={config.postStarglowThreshold} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postStarglowThreshold', v)} />
            <Slider label={t('global.postFx.asterShimmer')} value={config.postStarglowShimmer} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postStarglowShimmer', v)} />
            <Slider label="Aster Shimmer Speed" value={config.postStarglowShimmerSpeed} min={0.1} max={4} step={0.05} onChange={(v) => updateConfig('postStarglowShimmerSpeed', v)} />
            <Toggle
              label={t('global.postFx.asterDiagonal')}
              value={config.postStarglowDiagonal}
              options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
              onChange={(v) => updateConfig('postStarglowDiagonal', v)}
            />
          </>
        )}
        <Toggle
          label={t('global.postFx.phos')}
          value={config.postLuxEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postLuxEnabled', v)}
        />
        {config.postLuxEnabled && (
          <>
            <Slider label="Lux Intensity" value={config.postLuxIntensity} min={0} max={3} step={0.05} onChange={(v) => updateConfig('postLuxIntensity', v)} />
            <Slider label="Lux Size" value={config.postLuxSize} min={0.02} max={1} step={0.01} onChange={(v) => updateConfig('postLuxSize', v)} />
            <Slider label={t('global.postFx.luxConeLength')} value={config.postLuxConeLength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postLuxConeLength', v)} />
            {config.postLuxConeLength > 0.001 && (
              <>
                <Slider label="Lux Cone Angle (deg)" value={config.postLuxConeAngle} min={0} max={360} step={1} onChange={(v) => updateConfig('postLuxConeAngle', v)} />
                <Slider label="Lux Cone Spread (deg)" value={config.postLuxConeSpread} min={5} max={90} step={1} onChange={(v) => updateConfig('postLuxConeSpread', v)} />
              </>
            )}
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.luxNote')}
            </div>
          </>
        )}
        <div className="mb-1 mt-4 text-[9px] uppercase tracking-widest opacity-60">Tone Grade / Edge / Displace (Phase AD)</div>
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.postFx.toneGradeNote')}
        </div>
        <Toggle
          label={t('global.postFx.posterize')}
          value={config.postPosterizeEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postPosterizeEnabled', v)}
        />
        {config.postPosterizeEnabled && (
          <Slider label="Posterize Levels" value={config.postPosterizeLevels} min={2} max={64} step={1} onChange={(v) => updateConfig('postPosterizeLevels', v)} />
        )}
        <Toggle
          label={t('global.postFx.orderedDither')}
          value={config.postDitherEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postDitherEnabled', v)}
        />
        {config.postDitherEnabled && (
          <>
            <Toggle
              label={t('global.postFx.ditherMode')}
              value={config.postDitherMode}
              options={[{ label: 'Bayer', val: 'bayer' as const }, { label: 'Diffusion', val: 'diffusion' as const }]}
              onChange={(v) => updateConfig('postDitherMode', v)}
            />
            <Slider label="Dither Strength" value={config.postDitherStrength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postDitherStrength', v)} />
            <Toggle
              label={t('global.postFx.ditherAnchor')}
              value={config.postDitherAnchor}
              options={[{ label: 'Screen', val: 'screen' as const }, { label: 'World', val: 'world' as const }]}
              onChange={(v) => updateConfig('postDitherAnchor', v)}
            />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.ditherNote')}
            </div>
          </>
        )}
        <Toggle
          label={t('global.postFx.moire')}
          value={config.postMoireEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postMoireEnabled', v)}
        />
        {config.postMoireEnabled && (
          <>
            <Toggle
              label="Moire Pattern"
              value={config.postMoirePattern}
              options={[{ label: 'Grid', val: 'grid' as const }, { label: 'Rings', val: 'rings' as const }, { label: 'Lines', val: 'lines' as const }]}
              onChange={(v) => updateConfig('postMoirePattern', v)}
            />
            <Slider label="Moire Spacing (px)" value={config.postMoireSpacing} min={2} max={64} step={0.5} onChange={(v) => updateConfig('postMoireSpacing', v)} />
            <Slider label="Moire Angle (deg)" value={config.postMoireAngle} min={-45} max={45} step={0.1} onChange={(v) => updateConfig('postMoireAngle', v)} />
            <Slider label="Moire Phase" value={config.postMoirePhase} min={0} max={6.2832} step={0.01} onChange={(v) => updateConfig('postMoirePhase', v)} />
            <Slider label="Moire Mix" value={config.postMoireMix} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postMoireMix', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.moireNote')}
            </div>
          </>
        )}
        <Toggle
          label={t('global.postFx.halftone')}
          value={config.postHalftoneEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postHalftoneEnabled', v)}
        />
        {config.postHalftoneEnabled && (
          <>
            <Slider label="Halftone Cell Size (px)" value={config.postHalftoneCellSize} min={3} max={64} step={1} onChange={(v) => updateConfig('postHalftoneCellSize', v)} />
            <Slider label="Halftone Angle (deg)" value={config.postHalftoneAngle} min={0} max={90} step={1} onChange={(v) => updateConfig('postHalftoneAngle', v)} />
          </>
        )}
        <Toggle
          label={t('global.postFx.edgeDetect')}
          value={config.postEdgeEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postEdgeEnabled', v)}
        />
        {config.postEdgeEnabled && (
          <>
            <Slider label="Edge Threshold" value={config.postEdgeThreshold} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postEdgeThreshold', v)} />
            <Toggle
              label="Edge Mode"
              value={config.postEdgeMode}
              options={[{ label: 'Overlay', val: 'overlay' }, { label: 'Edge Only', val: 'only' }]}
              onChange={(v) => updateConfig('postEdgeMode', v)}
            />
          </>
        )}
        <Toggle
          label={t('global.postFx.displace')}
          value={config.postDisplaceEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postDisplaceEnabled', v)}
        />
        {config.postDisplaceEnabled && (
          <>
            <Slider label="Displace Amount" value={config.postDisplaceAmount} min={-1} max={1} step={0.01} onChange={(v) => updateConfig('postDisplaceAmount', v)} />
            <Toggle
              label="Displace Channel"
              value={config.postDisplaceChannel}
              options={[
                { label: 'R→X / G→Y', val: 'red-green' },
                { label: 'Luma', val: 'luma' },
                { label: 'Red', val: 'red' },
                { label: 'Green', val: 'green' },
                { label: 'Blue', val: 'blue' },
              ]}
              onChange={(v) => updateConfig('postDisplaceChannel', v)}
            />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.displaceNote')}
            </div>
          </>
        )}
        <div className="mb-1 mt-4 text-[9px] uppercase tracking-widest opacity-60">Output Grade</div>
        <Toggle
          label="Tone Mapping"
          value={config.postToneMapping}
          options={[{ label: 'Legacy', val: 'legacy' }, { label: 'ACES', val: 'aces' }, { label: 'Silver', val: 'silver' }]}
          onChange={(v) => updateConfig('postToneMapping', v)}
        />
        <Toggle
          label="Blue Noise Dither (BN-TPDF)"
          value={config.postBnDitherEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postBnDitherEnabled', v)}
        />
        <Toggle
          label="Micro Contrast"
          value={config.postMicroContrastEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postMicroContrastEnabled', v)}
        />
        <Toggle
          label="SVGF Temporal Denoise"
          value={config.postSvgfEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postSvgfEnabled', v)}
        />
        {config.postSvgfEnabled && (
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.postFx.svgfNote')}
          </div>
        )}
        <Toggle
          label="TAA Temporal Anti-Aliasing"
          value={config.postTaaEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postTaaEnabled', v)}
        />
        {config.postTaaEnabled && (
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.postFx.taaNote')}
          </div>
        )}
        {config.postMicroContrastEnabled && (
          <Slider label="Micro Contrast Strength" value={config.postMicroContrastStrength} min={0} max={2} step={0.05} onChange={(v) => updateConfig('postMicroContrastStrength', v)} />
        )}
        <Slider label="Exposure" value={config.postExposure} min={0.1} max={3} step={0.01} onChange={(v) => updateConfig('postExposure', v)} />
        {(Math.abs(config.postExposure - 1) > 0.001 || config.postToneMapping === 'aces') && (
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.postFx.outputGradeNote', { exposure: config.postExposure.toFixed(2), aces: config.postToneMapping === 'aces' ? ' + ACES' : '' })}
          </div>
        )}
        <Toggle
          label={t('global.postFx.brandColor')}
          value={config.postBrandColorEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postBrandColorEnabled', v)}
        />
        {config.postBrandColorEnabled && (
          <>
            <div className="mb-2 flex items-center gap-2">
              <input
                type="color"
                value={/^#[0-9a-fA-F]{6}$/.test(config.postBrandColor) ? config.postBrandColor : '#c8372d'}
                onChange={(e) => updateConfig('postBrandColor', e.target.value)}
                className="h-8 w-14 cursor-pointer rounded border border-white/20 bg-transparent p-0.5"
              />
              <div className="flex-1 text-[10px] text-white/50">Brand color {config.postBrandColor}</div>
            </div>
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.brandColorNote')}
            </div>
          </>
        )}
        <Toggle
          label={t('global.postFx.reservedPalette')}
          value={config.postReservedPaletteEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postReservedPaletteEnabled', v)}
        />
        {config.postReservedPaletteEnabled && (
          <>
            <Slider label={t('global.postFx.reservedFloor')} value={config.postReservedFloor} min={0} max={0.45} step={0.01} onChange={(v) => updateConfig('postReservedFloor', v)} />
            <Slider label={t('global.postFx.reservedCeiling')} value={config.postReservedCeiling} min={0.55} max={1} step={0.01} onChange={(v) => updateConfig('postReservedCeiling', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.reservedPaletteNote')}
            </div>
          </>
        )}
        <div className="mb-1 mt-4 text-[9px] uppercase tracking-widest opacity-60">{t('global.postFx.chromaKeyHeading')}</div>
        <Toggle
          label="Chroma Key"
          value={config.postChromaKeyEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('postChromaKeyEnabled', v)}
        />
        {config.postChromaKeyEnabled && (
          <>
            <div className="mb-2 flex items-center gap-2">
              <input
                type="color"
                value={/^#[0-9a-fA-F]{6}$/.test(config.postChromaKeyColor) ? config.postChromaKeyColor : '#00ff00'}
                onChange={(e) => updateConfig('postChromaKeyColor', e.target.value)}
                className="h-8 w-14 cursor-pointer rounded border border-white/20 bg-transparent p-0.5"
              />
              <div className="flex-1 text-[10px] text-white/50">Key color {config.postChromaKeyColor}</div>
            </div>
            <Slider label={t('global.postFx.chromaKeySimilarity')} value={config.postChromaKeySimilarity} min={0} max={1} step={0.005} onChange={(v) => updateConfig('postChromaKeySimilarity', v)} />
            <Slider label={t('global.postFx.chromaKeySmoothness')} value={config.postChromaKeySmoothness} min={0} max={0.5} step={0.005} onChange={(v) => updateConfig('postChromaKeySmoothness', v)} />
            <Slider label={t('global.postFx.chromaKeySpill')} value={config.postChromaKeySpill} min={0} max={1} step={0.01} onChange={(v) => updateConfig('postChromaKeySpill', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.chromaKeyNote')}
            </div>
          </>
        )}
        <div className="mb-1 mt-4 text-[9px] uppercase tracking-widest opacity-60">{t('global.postFx.brushAccumHeading')}</div>
        <Toggle
          label="Brush Accumulation"
          value={config.layer1BrushAccumEnabled}
          options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
          onChange={(v) => updateConfig('layer1BrushAccumEnabled', v)}
        />
        {config.layer1BrushAccumEnabled && (
          <>
            <Slider label={t('global.postFx.brushDecay')} value={config.layer1BrushAccumDecay} min={0} max={0.99} step={0.01} onChange={(v) => updateConfig('layer1BrushAccumDecay', v)} />
            <Slider label={t('global.postFx.brushStrength')} value={config.layer1BrushAccumStrength} min={0} max={2} step={0.05} onChange={(v) => updateConfig('layer1BrushAccumStrength', v)} />
            <Toggle label={t('global.postFx.brushOverlap')} value={config.layer1BrushAccumBlend} options={[{ label: 'Max', val: 'max' }, { label: 'Add', val: 'add' }, { label: 'Screen', val: 'screen' }]} onChange={(v) => updateConfig('layer1BrushAccumBlend', v)} />
            <Toggle label={t('global.postFx.brushProfile')} value={config.layer1BrushAccumProfile} options={[{ label: 'Flat', val: 'flat' }, { label: 'Round', val: 'round' }, { label: 'Sharp', val: 'sharp' }]} onChange={(v) => updateConfig('layer1BrushAccumProfile', v)} />
            <Slider label={t('global.postFx.brushFieldFollow')} value={config.layer1BrushAccumFieldFollow} min={0} max={1} step={0.01} onChange={(v) => updateConfig('layer1BrushAccumFieldFollow', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.postFx.brushAccumNote')}
            </div>
          </>
        )}
        <CustomPostGlslBlock config={config} updateConfig={updateConfig} />
        <GlslSharedSnippetsBlock config={config} updateConfig={updateConfig} />
          </>
        )}
      </div>
    </>
  );
};
