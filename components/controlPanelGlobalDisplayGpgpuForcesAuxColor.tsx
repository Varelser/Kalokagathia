import React from 'react';

import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';

import { Slider, Toggle } from './controlPanelParts';
import { useT } from '../lib/i18n';
import { KINETIX_COLOR_GRADIENTS, getKinetixGradientPreset, legacyGradientStopsList, resolveGradientStopsList } from '../lib/kinetixGradients';
import { GradImageBlock } from './controlPanelGlobalDisplayGpgpuForcesMapBlocks';
import { NodeColorRow } from './controlPanelNodeColorRow';

/**
 * Arbitrary gradient stop list (Phase BE). While the config pair
 * resolves, the list alone defines the ramp and this editor replaces
 * the legacy colour controls (preset selection included, so presets
 * cannot be applied until the list is cleared). While it does not
 * resolve, a seed button turns the current legacy ramp into a list
 * without changing the look.
 */
const GradStopListBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const stops = resolveGradientStopsList(config.gpgpuGradStopPositions, config.gpgpuGradStopColors);
  const writeStops = (next: { pos: number; color: string }[]) => {
    updateConfig('gpgpuGradStopPositions', next.map((s) => s.pos));
    updateConfig('gpgpuGradStopColors', next.map((s) => s.color));
  };
  if (!stops) {
    return (
      <div className="mt-3">
        <button
          type="button"
          onClick={() => writeStops(legacyGradientStopsList(config.gpgpuGradStart, config.gpgpuGradMid, config.gpgpuGradEnd, config.gpgpuGradQuarter, config.gpgpuGradThreeQuarter, config.gpgpuGradQuarterPos, config.gpgpuGradThreeQuarterPos))}
          className="w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90"
        >
          {t('global.gpgpuForcesAuxColor.gradStopEditButton')}
        </button>
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuForcesAuxColor.gradStopSeedNote')}
        </div>
      </div>
    );
  }
  const addStop = () => {
    let gapStart = 0;
    let gap = -1;
    for (let i = 0; i < stops.length - 1; i++) {
      const g = stops[i + 1].pos - stops[i].pos;
      if (g > gap) { gap = g; gapStart = i; }
    }
    const next = [...stops];
    next.splice(gapStart + 1, 0, { pos: (stops[gapStart].pos + stops[gapStart + 1].pos) / 2, color: stops[gapStart].color });
    writeStops(next);
  };
  return (
    <div className="mt-3">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.gradStopsHeading')}</div>
      {stops.map((stop, i) => (
        <div key={i} className="flex items-start gap-2">
          <div className="flex-1">
            <Slider label={`Stop ${i + 1}`} value={stop.pos} min={0} max={1} step={0.01} onChange={(v) => writeStops(stops.map((s, j) => (j === i ? { ...s, pos: v } : s)))} />
          </div>
          <input type="color" value={stop.color} onChange={(e) => writeStops(stops.map((s, j) => (j === i ? { ...s, color: e.target.value } : s)))} className="mt-5 h-8 w-12 cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
          <button type="button" disabled={stops.length <= 2} onClick={() => writeStops(stops.filter((_, j) => j !== i))} className="mt-5 cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 disabled:cursor-not-allowed disabled:opacity-30">{t('settings.delete')}</button>
        </div>
      ))}
      <div className="flex gap-2">
        <button type="button" disabled={stops.length >= 16} onClick={addStop} className="flex-1 cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 disabled:cursor-not-allowed disabled:opacity-30">{t('global.gpgpuForcesAuxColor.addStop')}</button>
        <button type="button" onClick={() => { updateConfig('gpgpuGradStopPositions', []); updateConfig('gpgpuGradStopColors', []); }} className="flex-1 cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90">{t('global.gpgpuForcesAuxColor.backToLegacyStops')}</button>
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesAuxColor.gradStopListNote')}
      </div>
    </div>
  );
};

export const GlobalDisplayGpgpuForcesAuxColorSection: React.FC<GlobalDisplayEffectsSharedProps> = ({
  config,
  updateConfig,
}) => {
  const t = useT();
  return (
  <>
    {/* Aux Event Emission (B3) — Child Emitter (Phase Q) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.childEmitterHeading')}</div>
      <select
        value={config.gpgpuAuxMode}
        onChange={(e) => updateConfig('gpgpuAuxMode', e.target.value as typeof config.gpgpuAuxMode)}
        className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
      >
        <option value="none">{t('global.gpgpuForcesAuxColor.auxModeNone')}</option>
        <option value="deathBurst">{t('global.gpgpuForcesAuxColor.auxModeDeathBurst')}</option>
        <option value="bounceSplash">{t('global.gpgpuForcesAuxColor.auxModeBounceSplash')}</option>
        <option value="sparkTrail">{t('global.gpgpuForcesAuxColor.auxModeSparkTrail')}</option>
        <option value="birthBurst">{t('global.gpgpuForcesAuxColor.auxModeBirthBurst')}</option>
        <option value="ruleSpawn">{t('global.gpgpuForcesAuxColor.auxModeRuleSpawn')}</option>
        <option value="emit">{t('global.gpgpuForcesAuxColor.auxModeEmit')}</option>
      </select>
      {config.gpgpuAuxMode !== 'none' && (
        <>
          <Slider label="Pool Count" value={config.gpgpuAuxCount} min={256} max={16384} step={256} onChange={(v) => updateConfig('gpgpuAuxCount', Math.round(v))} />
          <Slider label="Intensity" value={config.gpgpuAuxIntensity} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuAuxIntensity', v)} />
          <Slider label="Aux Life (s)" value={config.gpgpuAuxLife} min={0.1} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuAuxLife', v)} />
          <Slider label="Aux Speed" value={config.gpgpuAuxSpeed} min={1} max={80} step={1} onChange={(v) => updateConfig('gpgpuAuxSpeed', v)} />
          <Slider label="Aux Size" value={config.gpgpuAuxSize} min={0.3} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuAuxSize', v)} />
          {config.gpgpuAuxMode === 'emit' && (
            <>
              <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.childEmitterEmitHeading')}</div>
              <select
                value={config.gpgpuAuxEmitShape}
                onChange={(e) => updateConfig('gpgpuAuxEmitShape', e.target.value as typeof config.gpgpuAuxEmitShape)}
                className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
              >
                <option value="sphere">{t('global.gpgpuForcesAuxColor.shapeSphere')}</option>
                <option value="cone">{t('global.gpgpuForcesAuxColor.shapeCone')}</option>
                <option value="disc">{t('global.gpgpuForcesAuxColor.shapeDisc')}</option>
                <option value="point">{t('global.gpgpuForcesAuxColor.shapePointDrift')}</option>
              </select>
              <Slider label="Emit Rate (/s)" value={config.gpgpuAuxEmitRate} min={0} max={240} step={1} onChange={(v) => updateConfig('gpgpuAuxEmitRate', v)} />
              <Slider label="Emit Spread" value={config.gpgpuAuxEmitSpread} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuAuxEmitSpread', v)} />
            </>
          )}
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.childPhysicsHeading')}</div>
          <Slider label={t('global.gpgpuForcesAuxColor.childGravityScale')} value={config.gpgpuAuxGravityScale} min={-3} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuAuxGravityScale', v)} />
          <Slider label={t('global.gpgpuForcesAuxColor.childDrag')} value={config.gpgpuAuxDrag} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuAuxDrag', v)} />
          <Slider label={t('global.gpgpuForcesAuxColor.childCurl')} value={config.gpgpuAuxCurl} min={-5} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuAuxCurl', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.childColorHeading')}{config.gpgpuAuxColor ? '' : t('global.gpgpuForcesAuxColor.inheritedFromParent')}</div>
          <div className="flex items-center gap-2">
            <input type="color" value={config.gpgpuAuxColor || '#ffffff'} onChange={(e) => updateConfig('gpgpuAuxColor', e.target.value)} className="h-8 flex-1 cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
            <button type="button" onClick={() => updateConfig('gpgpuAuxColor', '')} className="cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90">{t('global.gpgpuForcesAuxColor.inheritParent')}</button>
          </div>
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesAuxColor.childPoolNote')}
          </div>
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.chainHeading')}</div>
          <select
            value={String(config.gpgpuAuxDepth)}
            onChange={(e) => updateConfig('gpgpuAuxDepth', Number(e.target.value))}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="1">{t('global.gpgpuForcesAuxColor.depth1')}</option>
            <option value="2">{t('global.gpgpuForcesAuxColor.depth2')}</option>
            <option value="3">{t('global.gpgpuForcesAuxColor.depth3')}</option>
          </select>
          {config.gpgpuAuxDepth >= 2 && (
            <>
              <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.grandchildEventHeading')}</div>
              <select
                value={config.gpgpuAux2Mode}
                onChange={(e) => updateConfig('gpgpuAux2Mode', e.target.value as typeof config.gpgpuAux2Mode)}
                className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
              >
                <option value="none">{t('global.gpgpuForcesAuxColor.aux2ModeNone')}</option>
                <option value="deathBurst">{t('global.gpgpuForcesAuxColor.aux2ModeDeathBurst')}</option>
                <option value="bounceSplash">{t('global.gpgpuForcesAuxColor.aux2ModeBounceSplash')}</option>
                <option value="sparkTrail">{t('global.gpgpuForcesAuxColor.aux2ModeSparkTrail')}</option>
                <option value="birthBurst">{t('global.gpgpuForcesAuxColor.aux2ModeBirthBurst')}</option>
                <option value="emit">{t('global.gpgpuForcesAuxColor.aux2ModeEmit')}</option>
              </select>
              {config.gpgpuAux2Mode !== 'none' && (
                <>
                  <Slider label="Grandchild Intensity" value={config.gpgpuAux2Intensity} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuAux2Intensity', v)} />
                  <Slider label="Grandchild Life (s)" value={config.gpgpuAux2Life} min={0.1} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuAux2Life', v)} />
                  <Slider label="Grandchild Speed" value={config.gpgpuAux2Speed} min={1} max={80} step={1} onChange={(v) => updateConfig('gpgpuAux2Speed', v)} />
                  <Slider label="Grandchild Size" value={config.gpgpuAux2Size} min={0.3} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuAux2Size', v)} />
                  {config.gpgpuAux2Mode === 'emit' && (
                    <>
                      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.grandchildEmitterHeading')}</div>
                      <select
                        value={config.gpgpuAux2EmitShape}
                        onChange={(e) => updateConfig('gpgpuAux2EmitShape', e.target.value as typeof config.gpgpuAux2EmitShape)}
                        className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
                      >
                        <option value="sphere">{t('global.gpgpuForcesAuxColor.shapeSphere')}</option>
                        <option value="cone">{t('global.gpgpuForcesAuxColor.shapeCone')}</option>
                        <option value="disc">{t('global.gpgpuForcesAuxColor.shapeDisc')}</option>
                        <option value="point">{t('global.gpgpuForcesAuxColor.shapePoint')}</option>
                      </select>
                      <Slider label="Grandchild Emit Rate (/s)" value={config.gpgpuAux2EmitRate} min={0} max={240} step={1} onChange={(v) => updateConfig('gpgpuAux2EmitRate', v)} />
                      <Slider label="Grandchild Emit Spread" value={config.gpgpuAux2EmitSpread} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuAux2EmitSpread', v)} />
                    </>
                  )}
                  <Slider label={t('global.gpgpuForcesAuxColor.grandchildGravityScale')} value={config.gpgpuAux2GravityScale} min={-3} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuAux2GravityScale', v)} />
                  <Slider label={t('global.gpgpuForcesAuxColor.grandchildDrag')} value={config.gpgpuAux2Drag} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuAux2Drag', v)} />
                  <Slider label={t('global.gpgpuForcesAuxColor.grandchildCurl')} value={config.gpgpuAux2Curl} min={-5} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuAux2Curl', v)} />
                  <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.grandchildColorHeading')}{config.gpgpuAux2Color ? '' : t('global.gpgpuForcesAuxColor.inheritedFromChild')}</div>
                  <div className="flex items-center gap-2">
                    <input type="color" value={config.gpgpuAux2Color || '#ffffff'} onChange={(e) => updateConfig('gpgpuAux2Color', e.target.value)} className="h-8 flex-1 cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
                    <button type="button" onClick={() => updateConfig('gpgpuAux2Color', '')} className="cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90">{t('global.gpgpuForcesAuxColor.inheritChild')}</button>
                  </div>
                </>
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpuForcesAuxColor.chainNote')}
              </div>
            </>
          )}
        </>
      )}
    </div>

    {/* Colour master (MED-26; panel control added by #486):
        the master gates every colour feature in this
        section — while it is off, all nine feature keys
        below are forced off by the resolution layer and the
        drawing stays monochrome. No new key: this toggles
        the existing gpgpuColorMasterEnabled. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Color Master" value={config.gpgpuColorMasterEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuColorMasterEnabled', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesAuxColor.colorMasterNote')}
      </div>
    </div>

    {/* Node colour graph (node→GLSL stage 1): summary row
        only — the editing surface is its own window. While
        enabled and compiling, the graph replaces the points
        colour decision (the age / gradient paths below). */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <NodeColorRow config={config} updateConfig={updateConfig} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesAuxColor.nodeColorNote')}
      </div>
    </div>

    {/* Color over Lifetime */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Color over Lifetime" value={config.gpgpuAgeColorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAgeColorEnabled', v)} />
      {config.gpgpuAgeColorEnabled && (
        <>
          <div className="flex gap-3 mt-2">
            <div className="flex-1">
              <div className="mb-1 text-[9px] opacity-60 uppercase tracking-widest">Young</div>
              <input type="color" value={config.gpgpuAgeColorYoung} onChange={(e) => updateConfig('gpgpuAgeColorYoung', e.target.value)} className="h-8 w-full cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
            </div>
            <div className="flex-1">
              <div className="mb-1 text-[9px] opacity-60 uppercase tracking-widest">Old</div>
              <input type="color" value={config.gpgpuAgeColorOld} onChange={(e) => updateConfig('gpgpuAgeColorOld', e.target.value)} className="h-8 w-full cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
            </div>
          </div>
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesAuxColor.ageColorNote')}
          </div>
        </>
      )}
    </div>

    {/* Kinetix Color gradient (B2, opt-in) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Kinetix Color Gradient" value={config.gpgpuGradEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGradEnabled', v)} />
      {config.gpgpuGradEnabled && (
        <>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Driver</div>
          <select
            value={config.gpgpuGradDriver}
            onChange={(e) => updateConfig('gpgpuGradDriver', e.target.value as typeof config.gpgpuGradDriver)}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="life">{t('global.gpgpuForcesAuxColor.driverLife')}</option>
            <option value="velocity">{t('global.gpgpuForcesAuxColor.driverVelocity')}</option>
            <option value="spatial">{t('global.gpgpuForcesAuxColor.driverSpatial')}</option>
            <option value="height">{t('global.gpgpuForcesAuxColor.driverHeight')}</option>
            <option value="prism">{t('global.gpgpuForcesAuxColor.driverPrism')}</option>
            <option value="blackbody">{t('global.gpgpuForcesAuxColor.driverBlackbody')}</option>
            <option value="image">{t('global.gpgpuForcesAuxColor.driverImage')}</option>
            <option value="noise">{t('global.gpgpuForcesAuxColor.driverNoise')}</option>
          </select>
          {resolveGradientStopsList(config.gpgpuGradStopPositions, config.gpgpuGradStopColors) !== null ? (
            <GradStopListBlock config={config} updateConfig={updateConfig} />
          ) : (
            <>
          <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Gradient Preset</div>
          <select
            value={config.gpgpuGradPreset}
            onChange={(e) => {
              const preset = getKinetixGradientPreset(e.target.value);
              if (preset) {
                updateConfig('gpgpuGradPreset', preset.id);
                updateConfig('gpgpuGradStart', preset.start);
                updateConfig('gpgpuGradMid', preset.mid);
                updateConfig('gpgpuGradEnd', preset.end);
              } else {
                updateConfig('gpgpuGradPreset', 'custom');
              }
            }}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            {KINETIX_COLOR_GRADIENTS.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
            <option value="custom">Custom</option>
          </select>
          <div className="flex gap-3">
            <div className="flex-1">
              <div className="mb-1 text-[9px] opacity-60 uppercase tracking-widest">Start</div>
              <input type="color" value={config.gpgpuGradStart} onChange={(e) => { updateConfig('gpgpuGradStart', e.target.value); updateConfig('gpgpuGradPreset', 'custom'); }} className="h-8 w-full cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
            </div>
            <div className="flex-1">
              <div className="mb-1 text-[9px] opacity-60 uppercase tracking-widest">Mid</div>
              <input type="color" value={config.gpgpuGradMid} onChange={(e) => { updateConfig('gpgpuGradMid', e.target.value); updateConfig('gpgpuGradPreset', 'custom'); }} className="h-8 w-full cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
            </div>
            <div className="flex-1">
              <div className="mb-1 text-[9px] opacity-60 uppercase tracking-widest">End</div>
              <input type="color" value={config.gpgpuGradEnd} onChange={(e) => { updateConfig('gpgpuGradEnd', e.target.value); updateConfig('gpgpuGradPreset', 'custom'); }} className="h-8 w-full cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
            </div>
          </div>
          <div className="mt-2 flex gap-3">
            <div className="flex-1">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.quarterStopLabel')}</span>
                {config.gpgpuGradQuarter
                  ? <button type="button" onClick={() => updateConfig('gpgpuGradQuarter', '')} className="text-[9px] text-white/50 underline hover:text-white">{t('global.gpgpuForcesAuxColor.resetToUnspecified')}</button>
                  : <span className="text-[9px] text-white/35">{t('global.gpgpuForcesAuxColor.unspecified')}</span>}
              </div>
              <input type="color" value={config.gpgpuGradQuarter || '#000000'} onChange={(e) => { updateConfig('gpgpuGradQuarter', e.target.value); updateConfig('gpgpuGradPreset', 'custom'); }} className="h-8 w-full cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
            </div>
            <div className="flex-1">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesAuxColor.threeQuarterStopLabel')}</span>
                {config.gpgpuGradThreeQuarter
                  ? <button type="button" onClick={() => updateConfig('gpgpuGradThreeQuarter', '')} className="text-[9px] text-white/50 underline hover:text-white">{t('global.gpgpuForcesAuxColor.resetToUnspecified')}</button>
                  : <span className="text-[9px] text-white/35">{t('global.gpgpuForcesAuxColor.unspecified')}</span>}
              </div>
              <input type="color" value={config.gpgpuGradThreeQuarter || '#000000'} onChange={(e) => { updateConfig('gpgpuGradThreeQuarter', e.target.value); updateConfig('gpgpuGradPreset', 'custom'); }} className="h-8 w-full cursor-pointer rounded border border-white/20 bg-transparent p-0.5" />
            </div>
          </div>
          {(config.gpgpuGradQuarter || config.gpgpuGradThreeQuarter) && (
            <>
              {config.gpgpuGradQuarter && (
                <Slider label={t('global.gpgpuForcesAuxColor.quarterStopPosition')} value={config.gpgpuGradQuarterPos} min={0.02} max={0.48} step={0.01} onChange={(v) => updateConfig('gpgpuGradQuarterPos', v)} />
              )}
              {config.gpgpuGradThreeQuarter && (
                <Slider label={t('global.gpgpuForcesAuxColor.threeQuarterStopPosition')} value={config.gpgpuGradThreeQuarterPos} min={0.52} max={0.98} step={0.01} onChange={(v) => updateConfig('gpgpuGradThreeQuarterPos', v)} />
              )}
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesAuxColor.extraStopsNote')}
          </div>
          <GradStopListBlock config={config} updateConfig={updateConfig} />
            </>
          )}
          {config.gpgpuGradDriver === 'spatial' && (
            <Slider label="Spatial Scale" value={config.gpgpuGradSpatialScale} min={0.001} max={0.05} step={0.001} onChange={(v) => updateConfig('gpgpuGradSpatialScale', v)} />
          )}
          {config.gpgpuGradDriver === 'height' && (
            <>
              <Slider label="Height Scale" value={config.gpgpuGradSpatialScale} min={0.001} max={0.05} step={0.001} onChange={(v) => updateConfig('gpgpuGradSpatialScale', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpuForcesAuxColor.heightDriverNote')}
              </div>
            </>
          )}
          {config.gpgpuGradDriver === 'prism' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpuForcesAuxColor.prismDriverNote')}
            </div>
          )}
          {config.gpgpuGradDriver === 'blackbody' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpuForcesAuxColor.blackbodyDriverNote')}
            </div>
          )}
          {config.gpgpuGradDriver === 'image' && (
            <GradImageBlock config={config} updateConfig={updateConfig} />
          )}
          {config.gpgpuGradDriver === 'noise' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpuForcesAuxColor.noiseDriverNote')}
            </div>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesAuxColor.gradientScopeNote')}
          </div>
        </>
      )}
      <div className="mt-3">
        <Toggle
          label="Blend Mode"
          value={config.gpgpuBlendMode}
          options={[{ label: 'Additive', val: 'additive' }, { label: 'Normal', val: 'normal' }]}
          onChange={(v) => updateConfig('gpgpuBlendMode', v)}
        />
      </div>
    </div>

    {/* Size over Lifetime */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Size over Lifetime" value={config.gpgpuAgeSizeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAgeSizeEnabled', v)} />
      {config.gpgpuAgeSizeEnabled && (
        <>
          <Toggle
            label="Curve"
            value={config.gpgpuAgeSizeCurve}
            options={[{ label: 'Linear', val: 'linear' }, { label: 'Bell', val: 'bell' }]}
            onChange={(v) => updateConfig('gpgpuAgeSizeCurve', v)}
          />
          <Slider label="Size at Birth" value={config.gpgpuAgeSizeStart} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuAgeSizeStart', v)} />
          <Slider label="Size at Death" value={config.gpgpuAgeSizeEnd} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuAgeSizeEnd', v)} />
          {config.gpgpuAgeSizeCurve === 'bell' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpuForcesAuxColor.bellCurveNote')}
            </div>
          )}
        </>
      )}
    </div>
  </>
  );
};
