import React from 'react';

import type { GlobalDisplayEffectsSharedProps, GlobalDisplayScriptBakeSectionProps } from './controlPanelGlobalDisplayEffectsShared';

import { Slider, Toggle } from './controlPanelParts';
import { AgeCurveBlock, MapSourceBlock, MaskSourceBlock } from './controlPanelGlobalDisplayGpgpuForcesMapBlocks';
import { flattenFreeCurvePoints, normalizeFreeCurvePoints } from '../lib/freeCurve';
import { useFlip3dDecisionRecord } from '../lib/flip3d';
import {
  AGE_CURVE_TARGET_KEYS,
  AGE_CURVE_TARGETS,
  ageCurveToFreeCurvePoints,
} from '../lib/gpgpuAgeFreeCurves';
import {
  AGE_CURVE_WINDOW_NAME,
  ageCurveWindowFeatures,
  buildAgeCurveWindowSlice,
  buildAgeCurveWindowUrl,
  createAgeCurveWindowSessionId,
  isAgeCurveWindowClientMessage,
  pickAgeCurveWindowPatch,
  type AgeCurveWindowHostMessage,
} from '../lib/ageCurveWindow';
import { AgeCurveSparkline } from './AgeCurveWindow';
import { CustomForceBlock, SimpleLfoBlock } from './controlPanelGlobalDisplayGpgpuForcesCustom';
import { FieldGenRow } from './controlPanelFieldGenRow';
import { OceanRow } from './controlPanelOceanRow';
import { ParticleVertexGlslBlock } from './controlPanelGlobalDisplayParticleVertexCustom';
import { ParticleFragmentGlslBlock } from './controlPanelGlobalDisplayParticleFragmentCustom';
import { VolumeFogGlslBlock } from './controlPanelGlobalDisplayVolumeFogCustom';
import { GeomCustomFragmentGlslBlock, GeomCustomVertexGlslBlock } from './controlPanelGlobalDisplayGpgpuGeomCustom';
import { GlslSharedSnippetsBlock } from './controlPanelGlobalDisplayGlslSharedSnippets';
import { ScriptBakeBlock } from './controlPanelGlobalDisplayGpgpuScriptBake';
import { useT } from '../lib/i18n';

/** Age free curve (Grammar 2.0 stage 2, B4): one target's
 *  free-mode switch. While the free mode is on, the target's
 *  evaluation source is its free control-point asset
 *  instead of its 5 points. The editing surface itself
 *  lives in the Age Curves window (lifetime curve editor
 *  unit); this block is the summary form. Rendered only
 *  while the target itself is enabled. */
const AgeFreeCurveBlock: React.FC<{
  freeEnabled: boolean;
  freePoints: number[];
  points5: number[];
  onFreeToggle: (v: boolean) => void;
}> = ({ freeEnabled, freePoints, points5, onFreeToggle }) => {
  const t = useT();
  // Summary only (lifetime curve editor unit): the editing
  // surface moved to the Age Curves window; the panel shows
  // the effective curve's shape and the free point count.
  const effective = freeEnabled
    ? normalizeFreeCurvePoints(freePoints)
    : normalizeFreeCurvePoints(ageCurveToFreeCurvePoints(points5));
  return (
    <div className="mb-3 ml-3 border-l border-white/10 pl-3">
      <Toggle label={t('global.gpgpuForcesMaps.freeCurveToggle')} value={freeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={onFreeToggle} />
      <div className="mt-1 flex items-center gap-3">
        <AgeCurveSparkline flatPoints={flattenFreeCurvePoints(effective)} />
        <div className="text-[9px] leading-relaxed text-white/40">
          {freeEnabled
            ? t('global.gpgpuForcesMaps.freeCurveOn', { count: effective.length })
            : t('global.gpgpuForcesMaps.freeCurveOff')}
        </div>
      </div>
    </div>
  );
};

/**
 * The Age Curves window host (lifetime curve editor unit):
 * owns the bridge to the editor popup. The host stays the
 * single source of truth — patches are picked down to the
 * ten writable free-curve keys and applied through
 * updateConfig; external changes echo back to the window.
 */
const AgeCurveWindowHost: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const slice = buildAgeCurveWindowSlice(config as unknown as Record<string, unknown>);
  const [windowOpen, setWindowOpen] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const windowRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const openRef = React.useRef(false);
  const sliceRef = React.useRef(slice);
  sliceRef.current = slice;
  const configRef = React.useRef(config);
  configRef.current = config;
  const lastEchoedRef = React.useRef<string | null>(null);

  const postToWindow = React.useCallback((message: AgeCurveWindowHostMessage) => {
    const target = windowRef.current;
    if (!target || target.closed || typeof window === 'undefined') return;
    target.postMessage(message, window.location.origin);
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isAgeCurveWindowClientMessage(event.data)) return;
      if (event.data.sessionId !== sessionRef.current) return;
      if (event.data.type === 'age-curve-window-ready') {
        lastEchoedRef.current = JSON.stringify(sliceRef.current);
        postToWindow({
          type: 'age-curve-window-connect',
          sessionId: event.data.sessionId,
          slice: buildAgeCurveWindowSlice(configRef.current as unknown as Record<string, unknown>),
        });
      } else if (event.data.type === 'age-curve-window-patch') {
        const patch = pickAgeCurveWindowPatch(event.data.patch);
        for (const target of AGE_CURVE_TARGETS) {
          const entry = patch[target];
          if (!entry) continue;
          const keys = AGE_CURVE_TARGET_KEYS[target];
          if (entry.freeEnabled !== undefined) updateConfig(keys.freeEnabled, entry.freeEnabled);
          if (entry.freePoints !== undefined) updateConfig(keys.freePoints, entry.freePoints);
        }
      } else if (event.data.type === 'age-curve-window-closed') {
        openRef.current = false;
        setWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToWindow, updateConfig]);

  const sliceJson = JSON.stringify(slice);
  React.useEffect(() => {
    if (!windowOpen) return;
    if (lastEchoedRef.current === sliceJson) return;
    lastEchoedRef.current = sliceJson;
    if (!sessionRef.current) return;
    postToWindow({
      type: 'age-curve-window-slice',
      sessionId: sessionRef.current,
      slice: buildAgeCurveWindowSlice(configRef.current as unknown as Record<string, unknown>),
    });
  }, [windowOpen, sliceJson, postToWindow]);

  React.useEffect(() => {
    if (!windowOpen) return;
    const timer = window.setInterval(() => {
      if (windowRef.current?.closed) {
        openRef.current = false;
        setWindowOpen(false);
      }
    }, 600);
    return () => window.clearInterval(timer);
  }, [windowOpen]);

  const openWindow = () => {
    if (typeof window === 'undefined') return;
    const existing = windowRef.current;
    if (existing && !existing.closed) {
      existing.focus();
      return;
    }
    const sessionId = sessionRef.current ?? createAgeCurveWindowSessionId();
    sessionRef.current = sessionId;
    const popup = window.open(
      buildAgeCurveWindowUrl(window.location.href, sessionId),
      AGE_CURVE_WINDOW_NAME,
      ageCurveWindowFeatures(),
    );
    if (!popup) {
      setStatus(t('global.gpgpuForcesMaps.popupBlocked'));
      return;
    }
    windowRef.current = popup;
    lastEchoedRef.current = null;
    openRef.current = true;
    setWindowOpen(true);
    setStatus('');
    popup.focus();
  };

  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <button
        onClick={openWindow}
        className="rounded-full border border-white/25 px-3 py-1.5 text-[9px] font-bold uppercase tracking-widest text-white/75 hover:bg-white/10"
      >
        {windowOpen ? t('global.gpgpuForcesMaps.windowOpenLabel') : t('global.gpgpuForcesMaps.windowEditLabel')}
      </button>
      {status && <span className="text-[9px] text-amber-200/80">{status}</span>}
    </div>
  );
};

export const GlobalDisplayGpgpuForcesMapsSection: React.FC<GlobalDisplayScriptBakeSectionProps> = ({
  config,
  stampScriptBakeOutputHash,
  updateConfig,
}) => {
  const t = useT();
  const flip3dRecord = useFlip3dDecisionRecord();
  return (
  <>
    {/* Age Curves (Phase U): fixed-position 5-point curves over the
        normalised age. Each curve multiplies the legacy age path, so
        a flat curve changes nothing. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-white/70">{t('global.gpgpuForcesMaps.ageCurvesHeading')}</div>
      <AgeCurveWindowHost config={config} updateConfig={updateConfig} />
      <AgeCurveBlock
        title={t('global.gpgpuForcesMaps.sizeCurveTitle')}
        enabled={config.gpgpuAgeCurveSizeEnabled}
        points={config.gpgpuAgeCurveSizePoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveSizeEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveSizePoints', v)}
      />
      {config.gpgpuAgeCurveSizeEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveSizeFreeEnabled}
          freePoints={config.gpgpuAgeCurveSizeFreePoints}
          points5={config.gpgpuAgeCurveSizePoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveSizeFreeEnabled', v)}
        />
      )}
      <AgeCurveBlock
        title={t('global.gpgpuForcesMaps.opacityCurveTitle')}
        enabled={config.gpgpuAgeCurveOpacityEnabled}
        points={config.gpgpuAgeCurveOpacityPoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveOpacityEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveOpacityPoints', v)}
      />
      {config.gpgpuAgeCurveOpacityEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveOpacityFreeEnabled}
          freePoints={config.gpgpuAgeCurveOpacityFreePoints}
          points5={config.gpgpuAgeCurveOpacityPoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveOpacityFreeEnabled', v)}
        />
      )}
      <AgeCurveBlock
        title={t('global.gpgpuForcesMaps.velocityCurveTitle')}
        enabled={config.gpgpuAgeCurveVelocityEnabled}
        points={config.gpgpuAgeCurveVelocityPoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveVelocityEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveVelocityPoints', v)}
      />
      {config.gpgpuAgeCurveVelocityEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveVelocityFreeEnabled}
          freePoints={config.gpgpuAgeCurveVelocityFreePoints}
          points5={config.gpgpuAgeCurveVelocityPoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveVelocityFreeEnabled', v)}
        />
      )}
      <AgeCurveBlock
        title={t('global.gpgpuForcesMaps.forceCurveTitle')}
        enabled={config.gpgpuAgeCurveForceEnabled}
        points={config.gpgpuAgeCurveForcePoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveForceEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveForcePoints', v)}
      />
      {config.gpgpuAgeCurveForceEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveForceFreeEnabled}
          freePoints={config.gpgpuAgeCurveForceFreePoints}
          points5={config.gpgpuAgeCurveForcePoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveForceFreeEnabled', v)}
        />
      )}
      <AgeCurveBlock
        title={t('global.gpgpuForcesMaps.rotationCurveTitle')}
        enabled={config.gpgpuAgeCurveRotationEnabled}
        points={config.gpgpuAgeCurveRotationPoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveRotationEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveRotationPoints', v)}
      />
      {config.gpgpuAgeCurveRotationEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveRotationFreeEnabled}
          freePoints={config.gpgpuAgeCurveRotationFreePoints}
          points5={config.gpgpuAgeCurveRotationPoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveRotationFreeEnabled', v)}
        />
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesMaps.ageCurvesNote')}
      </div>
    </div>

    {/* Layer Maps (Phase U): the gradient image modulates size /
        opacity per property, sampled by particle position.
        Phase X: each property can carry its own image (unset =
        the common gradient image), displacement joins the set,
        and a raster mask section follows below. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-white/70">{t('global.gpgpuForcesMaps.layerMapsHeading')}</div>
      <Slider label="Map Size Amount" value={config.gpgpuMapSizeAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMapSizeAmount', v)} />
      <Slider label="Map Opacity Amount" value={config.gpgpuMapOpacityAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMapOpacityAmount', v)} />
      <Slider label="Map Displace Amount" value={config.gpgpuMapDisplaceAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMapDisplaceAmount', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {config.gpgpuGradImageSource
          ? t('global.gpgpuForcesMaps.layerMapCommonSet')
          : t('global.gpgpuForcesMaps.layerMapCommonUnset')}
      </div>
      <MapSourceBlock
        title={t('global.gpgpuForcesMaps.sizeMapTitle')}
        source={config.gpgpuMapSizeSource}
        onSource={(v) => updateConfig('gpgpuMapSizeSource', v)}
        config={config}
        updateConfig={updateConfig}
      />
      <MapSourceBlock
        title={t('global.gpgpuForcesMaps.opacityMapTitle')}
        source={config.gpgpuMapOpacitySource}
        onSource={(v) => updateConfig('gpgpuMapOpacitySource', v)}
        config={config}
        updateConfig={updateConfig}
      />
      <MapSourceBlock
        title={t('global.gpgpuForcesMaps.colorMapTitle')}
        source={config.gpgpuMapColorSource}
        onSource={(v) => updateConfig('gpgpuMapColorSource', v)}
        config={config}
        updateConfig={updateConfig}
      />
      <MapSourceBlock
        title={t('global.gpgpuForcesMaps.displaceMapTitle')}
        source={config.gpgpuMapDisplaceSource}
        onSource={(v) => updateConfig('gpgpuMapDisplaceSource', v)}
        config={config}
        updateConfig={updateConfig}
      />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesMaps.layerMapsFallbackNote')}
      </div>
    </div>

    {/* Noise Field Map (Phase AY): the scalar noise field (the
        same vnoise the curl force is built from) as a map source.
        The field value at the particle's own position drives
        size / displacement here, and colour through the Noise
        gradient driver. Evolve moves the field through time on
        the render clock — no rebake, no snapshot. Amounts 0 keep
        every consumer off. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-white/70">{t('global.gpgpuForcesMaps.noiseFieldHeading')}</div>
      <Slider label="Noise Scale" value={config.gpgpuNoiseMapScale} min={0.001} max={0.1} step={0.001} onChange={(v) => updateConfig('gpgpuNoiseMapScale', v)} />
      <Toggle
        label="Noise Kind"
        value={config.gpgpuNoiseMapKind}
        options={[{ label: 'Perlin', val: 'perlin' }, { label: 'Ridge', val: 'ridge' }, { label: 'Turbulence', val: 'turbulence' }]}
        onChange={(v) => updateConfig('gpgpuNoiseMapKind', v)}
      />
      <Slider label="Noise Octaves" value={config.gpgpuNoiseMapOctaves} min={1} max={5} step={1} onChange={(v) => updateConfig('gpgpuNoiseMapOctaves', Math.round(v))} />
      <Slider label="Noise Evolve" value={config.gpgpuNoiseMapEvolve} min={0} max={4} step={0.01} onChange={(v) => updateConfig('gpgpuNoiseMapEvolve', v)} />
      <Slider label={t('global.gpgpuForcesMaps.noiseSupplyTime')} value={config.gpgpuNoiseFieldSupplyTime} min={0} max={120} step={0.5} onChange={(v) => updateConfig('gpgpuNoiseFieldSupplyTime', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesMaps.noiseSupplyNote')}
      </div>
      <Slider label="Noise Size Amount" value={config.gpgpuNoiseMapSizeAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuNoiseMapSizeAmount', v)} />
      <Slider label="Noise Displace Amount" value={config.gpgpuNoiseMapDisplaceAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuNoiseMapDisplaceAmount', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesMaps.noiseFieldNote')}
      </div>
      {/* Field generation (field-generation unit): a
          definition of how the field is generated (one
          generator + a transform chain). While it stands,
          the sampling mouths above read the generated field
          instead of the stock one. */}
      <div className="mt-3 border-t border-white/5 pt-3">
        <FieldGenRow config={config} updateConfig={updateConfig} />
      </div>
      {/* Ocean generator (ocean unit): the sea-surface
          field as one kind of field, beside field gen. */}
      <div className="mt-3 border-t border-white/5 pt-3">
        <OceanRow config={config} updateConfig={updateConfig} />
      </div>
    </div>

    {/* Raster Mask (Phase X): a luminance image that clips or
        shapes placement — baked into the morph targets and the
        layer media placement, and enforced live by the draw
        shader's fragment clip. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-white/70">{t('global.gpgpuForcesMaps.rasterMaskHeading')}</div>
      <Toggle
        label="Mask Mode"
        value={config.gpgpuMaskMode}
        options={[{ label: 'Off', val: 'off' }, { label: 'Clip', val: 'clip' }, { label: 'Shape', val: 'shape' }]}
        onChange={(v) => updateConfig('gpgpuMaskMode', v)}
      />
      {config.gpgpuMaskMode !== 'off' && (
        <>
          <Slider label="Mask Threshold" value={config.gpgpuMaskThreshold} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMaskThreshold', v)} />
          <Toggle label="Mask Invert" value={config.gpgpuMaskInvert} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMaskInvert', v)} />
        </>
      )}
      <MaskSourceBlock config={config} updateConfig={updateConfig} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesMaps.rasterMaskNote')}
      </div>
    </div>

    {/* Mouse Force */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Mouse Force" value={config.gpgpuMouseEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMouseEnabled', v)} />
      {config.gpgpuMouseEnabled && (
        <>
          <Toggle
            label="Mode"
            value={config.gpgpuMouseMode}
            options={[{ label: 'Attract', val: 'attract' }, { label: 'Repel', val: 'repel' }, { label: 'Swirl', val: 'swirl' }, { label: 'Paint', val: 'paint' }]}
            onChange={(v) => updateConfig('gpgpuMouseMode', v)}
          />
          <Slider label="Strength" value={config.gpgpuMouseStrength} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuMouseStrength', v)} />
          <Slider label="Radius" value={config.gpgpuMouseRadius} min={10} max={500} step={10} onChange={(v) => updateConfig('gpgpuMouseRadius', v)} />
          {config.gpgpuMouseMode === 'paint' && (
            <>
              <Slider label={t('global.gpgpuForcesMaps.paintRate')} value={config.gpgpuMousePaintRate} min={0.05} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuMousePaintRate', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpuForcesMaps.paintNote')}
              </div>
            </>
          )}
          <Toggle label={t('global.gpgpuForcesMaps.multiTouch')} value={config.gpgpuMouseMultiTouch} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMouseMultiTouch', v)} />
          {config.gpgpuMouseMultiTouch && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpuForcesMaps.multiTouchNote')}
            </div>
          )}
        </>
      )}
    </div>

    {/* Sort-based Transparency (GPU Bitonic Sort) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Depth Sort (Alpha)" value={config.gpgpuSortEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSortEnabled', v)} />
      {config.gpgpuSortEnabled && (
        <div className="mt-1 text-[9px] text-white/40">GPU bitonic sort — far particles drawn first. Switches to Normal blending.</div>
      )}
    </div>

    {/* Fluid Advection */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Fluid Advection" value={config.gpgpuFluidEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFluidEnabled', v)} />
      {config.gpgpuFluidEnabled && (
        <>
          <Slider label="Influence" value={config.gpgpuFluidInfluence} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuFluidInfluence', v)} />
          <Slider label="Strength" value={config.gpgpuFluidStrength} min={0} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuFluidStrength', v)} />
          <Slider label="Diffuse" value={config.gpgpuFluidDiffuse} min={0} max={0.2} step={0.002} onChange={(v) => updateConfig('gpgpuFluidDiffuse', v)} />
          <Slider label="Decay" value={config.gpgpuFluidDecay} min={0} max={0.1} step={0.001} onChange={(v) => updateConfig('gpgpuFluidDecay', v)} />
          <Slider label="Scale" value={config.gpgpuFluidScale} min={0.5} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuFluidScale', v)} />
          <Toggle label="Ext. Force (Vortex)" value={config.gpgpuFluidExtForce} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFluidExtForce', v)} />
          <Toggle label="FLIP Layer (2D Pressure)" value={config.gpgpuFlipEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFlipEnabled', v)} />
          {config.gpgpuFlipEnabled && (
            <>
              <Slider label="FLIP Blend (PIC ↔ FLIP)" value={config.gpgpuFlipBlend} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuFlipBlend', v)} />
              <Slider label="Pressure Iterations" value={config.gpgpuFlipPressureIterations} min={0} max={32} step={1} onChange={(v) => updateConfig('gpgpuFlipPressureIterations', v)} />
              <Slider label="Transfer" value={config.gpgpuFlipTransfer} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuFlipTransfer', v)} />
              <div className="mt-1 text-[9px] text-white/40">2D planar FLIP on the field grid: particles &lt;-&gt; grid transfer + pressure projection (incompressible xz flow). No free surface / y-pressure — gravity, SPH and colliders still own the vertical.</div>
              <Toggle
                label={t('global.gpgpuForcesMaps.flipMode')}
                value={config.gpgpuFlipMode}
                options={[{ label: t('global.gpgpuForcesMaps.flipMode2d'), val: '2d' as const }, { label: t('global.gpgpuForcesMaps.flipMode3d'), val: '3d' as const }]}
                onChange={(v) => updateConfig('gpgpuFlipMode', v)}
              />
              {config.gpgpuFlipMode === '3d' && (
                <>
                  <Slider label="3D Resolution (0=Auto)" value={config.gpgpuFlip3dResolution} min={0} max={128} step={1} onChange={(v) => updateConfig('gpgpuFlip3dResolution', v)} />
                  <Toggle
                    label="3D Extended Resolution (128)"
                    value={config.gpgpuFlip3dExtendedResolutionEnabled}
                    options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                    onChange={(v) => updateConfig('gpgpuFlip3dExtendedResolutionEnabled', v)}
                  />
                  {flip3dRecord.requested > 0 && flip3dRecord.resolved !== flip3dRecord.requested && (
                    <div className="mt-1 text-[9px] text-white/40">3D resolution: requested {flip3dRecord.requested} → effective {flip3dRecord.resolved} ({flip3dRecord.extendedBlockedReason || flip3dRecord.reason})</div>
                  )}
                  <Slider label="3D Viscosity" value={config.gpgpuFlipViscosity} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuFlipViscosity', v)} />
                  <Slider label="3D Surface Tension" value={config.gpgpuFlipSurfaceTension} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuFlipSurfaceTension', v)} />
                  <Toggle
                    label="3D Transfer Scheme (転送方式)"
                    value={config.gpgpuFlip3dScheme}
                    options={[{ label: 'PIC', val: 'pic' as const }, { label: 'FLIP (従来)', val: 'flip' as const }, { label: 'APIC', val: 'apic' as const }]}
                    onChange={(v) => updateConfig('gpgpuFlip3dScheme', v)}
                  />
                  <Toggle
                    label="3D Boundary (境界条件)"
                    value={config.gpgpuFlipBoundary}
                    options={[{ label: 'Free Slip (従来)', val: 'free-slip' as const }, { label: 'No Slip', val: 'no-slip' as const }, { label: 'Viscous Slip', val: 'viscous-slip' as const }]}
                    onChange={(v) => updateConfig('gpgpuFlipBoundary', v)}
                  />
                  {config.gpgpuFlipBoundary === 'viscous-slip' && (
                    <Slider label="3D Slip Friction" value={config.gpgpuFlipSlipFriction} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuFlipSlipFriction', v)} />
                  )}
                  <div className="mt-1 text-[9px] text-white/40">3D grid FLIP: y-pressure + free surface solved on the atlas grid; viscosity / surface tension are opt-in (0 = their passes do not exist). The grid-&gt;particle scale conversion differs from 2D, so 3D is aimed at new presets — existing presets keep the 2D mode. Whitewater follows this mode (foam spawns on the 3D free surface).</div>
                  <Toggle label="3D Reseeding" value={config.gpgpuFlipReseedEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFlipReseedEnabled', v)} />
                  {config.gpgpuFlipReseedEnabled && (
                    <>
                      <Slider label="Reseed Interval (steps)" value={config.gpgpuFlipReseedInterval} min={1} max={240} step={1} onChange={(v) => updateConfig('gpgpuFlipReseedInterval', Math.round(v))} />
                      <Slider label="Reseed Target (per cell)" value={config.gpgpuFlipReseedTarget} min={1} max={32} step={1} onChange={(v) => updateConfig('gpgpuFlipReseedTarget', Math.round(v))} />
                      <Slider label="Reseed Max Move" value={config.gpgpuFlipReseedMaxMove} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuFlipReseedMaxMove', v)} />
                      <Toggle label="Reseed Firing Guard" value={config.gpgpuFlipReseedGuardEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFlipReseedGuardEnabled', v)} />
                      <div className="mt-1 text-[9px] text-white/40">Reseeding (GS-06): every Interval steps, particles are deterministically redistributed from over-full cells toward Target per cell inside the surface band; Max Move caps one firing&apos;s share of the pool. Moved particles take the projected grid velocity at their new position (PIC). The firing guard skips a firing whose recent field history reads still. Off = the passes do not exist and the step is bit-identical.</div>
                    </>
                  )}
                </>
              )}
              <Toggle label="Vorticity Confinement" value={config.gpgpuFlipVorticityEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFlipVorticityEnabled', v)} />
              {config.gpgpuFlipVorticityEnabled && (
                <Slider label="Vorticity ε" value={config.gpgpuFlipVorticityEpsilon} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuFlipVorticityEpsilon', v)} />
              )}
              <Toggle label="Whitewater (Foam)" value={config.gpgpuWhitewaterEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuWhitewaterEnabled', v)} />
              {config.gpgpuWhitewaterEnabled && (
                <>
                  <Slider label="Foam Amount" value={config.gpgpuWhitewaterAmount} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuWhitewaterAmount', v)} />
                  <Slider label="Foam Threshold" value={config.gpgpuWhitewaterThreshold} min={0.02} max={2} step={0.01} onChange={(v) => updateConfig('gpgpuWhitewaterThreshold', v)} />
                  <Slider label="Foam Life" value={config.gpgpuWhitewaterLife} min={0.1} max={2.5} step={0.05} onChange={(v) => updateConfig('gpgpuWhitewaterLife', v)} />
                  <Slider label="Foam Size" value={config.gpgpuWhitewaterSize} min={0.4} max={4} step={0.1} onChange={(v) => updateConfig('gpgpuWhitewaterSize', v)} />
                  <div className="mt-1 text-[9px] text-white/40">Foam points spawned where the field&apos;s vorticity + convergence pass the threshold, carried by the flow, short-lived. One-way only — foam never feeds back into the solver. Lives on the 2D field plane; no foam / spray split.</div>
                </>
              )}
            </>
          )}
        </>
      )}
    </div>

    {/* GLSL shared snippet definitions (Layer 1 WP11 phase C, Scratch Pad) */}
    <GlslSharedSnippetsBlock config={config} updateConfig={updateConfig} />

    {/* Custom GLSL Force */}
    <CustomForceBlock config={config} updateConfig={updateConfig} />

    {/* Particle Points Vertex GLSL (Phase CD) */}
    <ParticleVertexGlslBlock config={config} updateConfig={updateConfig} />

    {/* Particle Points Fragment GLSL (Phase CE) */}
    <ParticleFragmentGlslBlock config={config} updateConfig={updateConfig} />

    {/* Volume Fog Fragment GLSL (Phase CE) */}
    <VolumeFogGlslBlock config={config} updateConfig={updateConfig} />

    {/* GEOM Custom GLSL (Phase 16 stage 4) */}
    <GeomCustomVertexGlslBlock config={config} updateConfig={updateConfig} />
    <GeomCustomFragmentGlslBlock config={config} updateConfig={updateConfig} />

    {/* Script Bake (Layer 1 WP11 phase C): the C1 authoring keys */}
    <ScriptBakeBlock config={config} updateConfig={updateConfig} stampScriptBakeOutputHash={stampScriptBakeOutputHash} />

    {/* Simple LFO (B3, Kinetix-style single-target view of the modulation engine) */}
    <SimpleLfoBlock config={config} updateConfig={updateConfig} />
  </>
  );
};
