import React from 'react';
import { Slider, Toggle } from './controlPanelParts';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { useT } from '../lib/i18n';
import type { ParticleConfig } from '../types';
import { strokePointCount } from '../lib/surfaceBrush';
import { particleDisplayIsDisplaced } from '../lib/surfacePaintParticles';
import { SURFACE_PAINT_RESOLUTIONS } from '../lib/surfacePaintMesh';
import {
  clearSurfacePaint,
  discardUnappliedSurfacePaint,
  getSurfacePaintVersion,
  replaySurfaceStrokes,
  strokeDocumentState,
  subscribeSurfacePaintView,
  surfaceUnavailable,
  unappliedSurfacePaint,
} from '../lib/surfacePaintStore';

const STATE_TEXT = {
  'mesh-hidden': 'global.surfacePaint.stateMeshHidden',
  'no-mesh': 'global.surfacePaint.stateNoMesh',
  'mesh-deformed': 'global.surfacePaint.stateDeformed',
  'no-copy': 'global.surfacePaint.stateNoCopy',
  'too-many-triangles': 'global.surfacePaint.stateTooMany',
} as const;

const UNAPPLIED_TEXT = {
  'mesh-changed': 'global.surfacePaint.unappliedMesh',
  'layout-changed': 'global.surfacePaint.unappliedLayout',
  'broken-data': 'global.surfacePaint.unappliedBroken',
} as const;

const STROKE_TEXT = {
  'other-surface': 'global.surfacePaint.strokeOther',
  full: 'global.surfacePaint.strokeFull',
  unreadable: 'global.surfacePaint.strokeUnreadable',
} as const;

const buttonClass = 'rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10 disabled:opacity-40';

const Note: React.FC<{ children: React.ReactNode; alert?: boolean }> = ({ children, alert }) => (
  <div role={alert ? 'status' : undefined} className={`mt-1 text-[9px] leading-relaxed ${alert ? 'text-white/80' : 'text-white/40'}`}>
    {children}
  </div>
);

/** Surface paint controls (U7-7 B), below the OBJ mesh they act on. */
export const SurfacePaintBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.surfacePaint.toggle')} value={config.gpgpuSurfacePaintEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSurfacePaintEnabled', v)} />
      {config.gpgpuSurfacePaintEnabled && <SurfacePaintControls config={config} updateConfig={updateConfig} />}
    </div>
  );
};

const SurfacePaintControls: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  React.useSyncExternalStore(subscribeSurfacePaintView, getSurfacePaintVersion, getSurfacePaintVersion);
  const state = surfaceUnavailable(config);
  const unapplied = Object.entries(unappliedSurfacePaint(config.gpgpuMorphObjSource)) as [keyof typeof UNAPPLIED_TEXT, number][];
  return (
    <>
      <Note>{t('global.surfacePaint.note')}</Note>
      {state && state !== 'off' && <Note alert>{t(STATE_TEXT[state])}</Note>}
      {unapplied.map(([reason, count]) => <Note key={reason} alert>{t(UNAPPLIED_TEXT[reason], { count })}</Note>)}
      <Slider label={t('global.surfacePaint.copy')} value={config.gpgpuSurfacePaintCopy} min={0} max={63} step={1} onChange={(v) => updateConfig('gpgpuSurfacePaintCopy', Math.round(v))} />
      <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.surfacePaint.resolution')}</div>
      <select
        aria-label={t('global.surfacePaint.resolution')}
        value={config.gpgpuSurfacePaintResolution}
        onChange={(e) => updateConfig('gpgpuSurfacePaintResolution', Number(e.target.value))}
        className="mb-1 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
      >
        {SURFACE_PAINT_RESOLUTIONS.map((n) => <option key={n} value={n}>{`${n} × ${n}`}</option>)}
      </select>
      <Note>{t('global.surfacePaint.resolutionNote')}</Note>
      <label className="mt-2 flex items-center justify-between text-[10px] uppercase tracking-widest text-white/70">
        {t('global.surfacePaint.color')}
        <input type="color" value={config.gpgpuSurfacePaintColor} onChange={(e) => updateConfig('gpgpuSurfacePaintColor', e.target.value)} className="h-6 w-10 cursor-pointer border-0 bg-transparent" />
      </label>
      <Slider label={t('global.surfacePaint.radius')} value={config.gpgpuSurfacePaintRadius} min={0.5} max={60} step={0.5} onChange={(v) => updateConfig('gpgpuSurfacePaintRadius', v)} />
      <Slider label={t('global.surfacePaint.amount')} value={config.gpgpuSurfacePaintAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSurfacePaintAmount', v)} />
      <Slider label={t('global.surfacePaint.wetness')} value={config.gpgpuSurfacePaintWetness} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuSurfacePaintWetness', v)} />
      <Slider label={t('global.surfacePaint.contact')} value={config.gpgpuSurfacePaintContactDistance} min={0.05} max={20} step={0.05} onChange={(v) => updateConfig('gpgpuSurfacePaintContactDistance', v)} />
      <Toggle label={t('global.surfacePaint.fromParticles')} value={config.gpgpuSurfacePaintFromParticles} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSurfacePaintFromParticles', v)} />
      {config.gpgpuSurfacePaintFromParticles && (
        <Note alert={particleDisplayIsDisplaced(config)}>
          {t(particleDisplayIsDisplaced(config) ? 'global.surfacePaint.particlesDisplaced' : 'global.surfacePaint.fromParticlesNote')}
        </Note>
      )}
      <Toggle label={t('global.surfacePaint.brush')} value={config.gpgpuSurfaceBrushEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSurfaceBrushEnabled', v)} />
      {config.gpgpuSurfaceBrushEnabled && <SurfaceBrushControls config={config} updateConfig={updateConfig} />}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={buttonClass} onClick={() => clearSurfacePaint(config)}>{t('global.surfacePaint.clearPaint')}</button>
        {unapplied.length > 0 && (
          <button type="button" className={buttonClass} onClick={() => discardUnappliedSurfacePaint(config.gpgpuMorphObjSource)}>{t('global.surfacePaint.discard')}</button>
        )}
      </div>
    </>
  );
};

type BrushSlider = [
  key: 'gpgpuSurfaceBrushCount' | 'gpgpuSurfaceBrushHeight' | 'gpgpuSurfaceBrushSpeed' | 'gpgpuSurfaceBrushSpread'
  | 'gpgpuSurfaceBrushForceX' | 'gpgpuSurfaceBrushForceY' | 'gpgpuSurfaceBrushForceZ' | 'gpgpuSurfaceBrushLife' | 'gpgpuSurfaceBrushSeed',
  label: Parameters<ReturnType<typeof useT>>[0], min: number, max: number, step: number,
];

const BRUSH_SLIDERS: readonly BrushSlider[] = [
  ['gpgpuSurfaceBrushCount', 'global.surfacePaint.count', 1, 64, 1],
  ['gpgpuSurfaceBrushHeight', 'global.surfacePaint.height', 0, 200, 1],
  ['gpgpuSurfaceBrushSpeed', 'global.surfacePaint.speed', 0, 400, 1],
  ['gpgpuSurfaceBrushSpread', 'global.surfacePaint.spread', 0, 400, 1],
  ['gpgpuSurfaceBrushForceX', 'global.surfacePaint.forceX', -1000, 1000, 5],
  ['gpgpuSurfaceBrushForceY', 'global.surfacePaint.forceY', -1000, 1000, 5],
  ['gpgpuSurfaceBrushForceZ', 'global.surfacePaint.forceZ', -1000, 1000, 5],
  ['gpgpuSurfaceBrushLife', 'global.surfacePaint.life', 0, 10, 0.05],
  ['gpgpuSurfaceBrushSeed', 'global.surfacePaint.seed', 0, 9999, 1],
];

const useStrokeState = (config: ParticleConfig) => {
  const { gpgpuSurfaceBrushStroke: strokes, gpgpuMorphObjSource: source, gpgpuSurfacePaintCopy: copy } = config;
  // Parsing the strokes only depends on these three.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return React.useMemo(() => strokeDocumentState(config), [strokes, source, copy]);
};

const SurfaceBrushControls: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const { doc, refusal } = useStrokeState(config);
  return (
    <>
      <Note>{t('global.surfacePaint.brushNote')}</Note>
      {BRUSH_SLIDERS.map(([key, label, min, max, step]) => (
        <Slider key={key} label={t(label)} value={config[key]} min={min} max={max} step={step} onChange={(v) => updateConfig(key, v)} />
      ))}
      {refusal && <Note alert>{t(STROKE_TEXT[refusal])}</Note>}
      {doc && <Note>{t('global.surfacePaint.strokes', { strokes: doc.strokes.length, points: strokePointCount(doc) })}</Note>}
      {config.gpgpuSurfaceBrushStroke && (
        <div className="mt-1 flex flex-wrap gap-2">
          <button type="button" className={buttonClass} disabled={!doc || refusal === 'other-surface'} onClick={() => replaySurfaceStrokes(config)}>{t('global.surfacePaint.replay')}</button>
          <button type="button" className={buttonClass} onClick={() => updateConfig('gpgpuSurfaceBrushStroke', '')}>{t('global.surfacePaint.clearStrokes')}</button>
        </div>
      )}
    </>
  );
};
