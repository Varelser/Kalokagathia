import React from 'react';

import { useT } from '../lib/i18n';
import { Slider, Toggle } from './controlPanelParts';
import { CUSTOM_FORCE_CTRL_EXAMPLE, CUSTOM_FORCE_EXAMPLE, useCustomForceStatus } from '../lib/gpgpuCustomForce';
import { extractCustomForceControls, resolveCtrlValues } from '../lib/gpgpuCustomForceControls';
import { VEX_PRESETS } from '../lib/gpgpuVexPresets';
import { serializeModulationSetup, useResolvedModulationSetup } from '../lib/modulation';
import type { ParticleConfig } from '../types';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';

export const CustomForceBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const status = useCustomForceStatus();
  const [draft, setDraft] = React.useState(config.gpgpuCustomForceCode);
  const dirty = draft !== config.gpgpuCustomForceCode;
  // KCB1: sliders are generated from the ctrl() declarations of the
  // APPLIED snippet (the draft's declarations take effect on 適用).
  const appliedCtrls = React.useMemo(
    () => extractCustomForceControls(config.gpgpuCustomForceCode),
    [config.gpgpuCustomForceCode],
  );
  const ctrlValues = resolveCtrlValues(appliedCtrls.decls, config.gpgpuCustomForceCtrlValues);
  const draftCtrlCount = React.useMemo(
    () => extractCustomForceControls(draft).decls.length,
    [draft],
  );
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Custom Force (GLSL)" value={config.gpgpuCustomForceEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCustomForceEnabled', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCustom.description')}
        <br />{t('global.gpgpuForcesCustom.sliderDeclarationIntro')} <span className="font-mono">float speed = ctrl("speed", 0.0, 5.0, 1.0);</span>{t('global.gpgpuForcesCustom.sliderDeclarationOutro')}
      </div>
      {config.gpgpuCustomForceEnabled && (
        <>
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            spellCheck={false}
            rows={7}
            className="mt-2 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
            placeholder={t('global.gpgpuForcesCustom.placeholder')}
          />
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCustom.logosPresets')}</div>
          <div className="flex flex-wrap gap-2">
            {VEX_PRESETS.map((preset) => (
              <button
                key={preset.id}
                onClick={() => { setDraft(preset.code); updateConfig('gpgpuCustomForceCode', preset.code); }}
                title={preset.description}
                className="px-3 py-1.5 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCustom.logosNote')}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button
              onClick={() => updateConfig('gpgpuCustomForceCode', draft)}
              disabled={!dirty}
              className="px-3 py-1.5 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
            >
              {t('global.gpgpuForcesCustom.apply')}
            </button>
            <button
              onClick={() => setDraft(CUSTOM_FORCE_EXAMPLE)}
              className="px-3 py-1.5 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors"
            >
              {t('global.gpgpuForcesCustom.loadExample')}
            </button>
            <button
              onClick={() => setDraft(CUSTOM_FORCE_CTRL_EXAMPLE)}
              className="px-3 py-1.5 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors"
            >
              {t('global.gpgpuForcesCustom.loadCtrlExample')}
            </button>
            {dirty && <span className="text-[10px] text-amber-200/80">{t('global.gpgpuForcesCustom.unappliedChanges')}</span>}
          </div>
          {appliedCtrls.decls.length > 0 && (
            <div className="mt-3 border-t border-white/10 pt-3">
              <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCustom.customControls')}</div>
              {appliedCtrls.decls.map((decl) => (
                <Slider
                  key={decl.id}
                  label={decl.id}
                  value={ctrlValues[decl.id]}
                  min={decl.min}
                  max={decl.max}
                  step={(decl.max - decl.min) / 100}
                  onChange={(v) => updateConfig('gpgpuCustomForceCtrlValues', { ...config.gpgpuCustomForceCtrlValues, [decl.id]: v })}
                />
              ))}
            </div>
          )}
          {!appliedCtrls.ok && (
            <p className="mt-2 text-[10px] leading-relaxed text-red-300/90">{t('global.gpgpuForcesCustom.ctrlError', { error: appliedCtrls.error ?? '' })}</p>
          )}
          {dirty && draftCtrlCount !== appliedCtrls.decls.length && (
            <p className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesCustom.draftCtrlNote', { count: draftCtrlCount })}</p>
          )}
          {status.state === 'active' && <p className="mt-2 text-[10px] text-emerald-200/80">{t('global.gpgpuForcesCustom.active')}</p>}
          {status.state === 'error' && (
            <p className="mt-2 text-[10px] leading-relaxed text-red-300/90">{t('global.gpgpuForcesCustom.applyError', { message: status.message })}</p>
          )}
        </>
      )}
    </div>
  );
};

// Simple LFO (Kinetix integration B3): Kinetix exposes its modulator
// as one target + speed + amount. The modulation engine underneath is
// Kalokagathia's own (LFO x4 routed to any catalogued parameter); this
// block is only the single-target view of it — it owns one route
// (id below) on LFO 0 with a sine wave, and never touches other routes.

const SIMPLE_LFO_ROUTE_ID = 'kinetix-simple-lfo';
const SIMPLE_LFO_TARGETS: { value: keyof ParticleConfig; label: string }[] = [
  { value: 'gpgpuTurbulence', label: 'Turbulence' },
  { value: 'gpgpuVortexStrength', label: 'Swirl (Vortex Strength)' },
  { value: 'gpgpuMorphStrength', label: 'Morph Strength' },
  { value: 'gpgpuSize', label: 'Particle Size' },
  { value: 'gpgpuWellStrength', label: 'Attractor (Well Strength)' },
];

export const SimpleLfoBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  // WP9 Phase C: resolved setup (config key `modulationSetup`
  // when authored, the localStorage store otherwise); edits
  // write into the config key like the Play tab editor.
  const setup = useResolvedModulationSetup(config.modulationSetup);
  const route = setup.routes.find((r) => r.id === SIMPLE_LFO_ROUTE_ID);
  const lfo = setup.lfos[0] ?? { waveform: 'sine' as const, rate: 0.5 };
  const enabled = !!route;
  const write = (next: { target?: keyof ParticleConfig; rate?: number; depth?: number; on?: boolean }) => {
    const on = next.on ?? enabled;
    const routes = setup.routes.filter((r) => r.id !== SIMPLE_LFO_ROUTE_ID);
    if (on) {
      routes.push({
        id: SIMPLE_LFO_ROUTE_ID,
        source: { kind: 'lfo', index: 0 },
        target: next.target ?? route?.target ?? 'gpgpuTurbulence',
        depth: next.depth ?? route?.depth ?? 0.35,
      });
    }
    const lfos = setup.lfos.slice();
    while (lfos.length < 4) lfos.push({ waveform: 'sine', rate: 0.5 });
    lfos[0] = { waveform: 'sine', rate: next.rate ?? lfo.rate };
    updateConfig('modulationSetup', serializeModulationSetup({ ...setup, enabled: on ? true : setup.enabled, lfos, routes }));
  };
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesCustom.simpleLfo')} value={enabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => write({ on: v })} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCustom.simpleLfoNote')}
      </div>
      {enabled && route && (
        <>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Target</div>
          <select
            value={route.target}
            onChange={(e) => write({ target: e.target.value as keyof ParticleConfig })}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            {SIMPLE_LFO_TARGETS.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
          <Slider label="Rate (Hz)" value={lfo.rate} min={0.05} max={3} step={0.05} onChange={(v) => write({ rate: v })} />
          <Slider label={t('global.gpgpuForcesCustom.amount')} value={route.depth} min={0} max={1} step={0.01} onChange={(v) => write({ depth: v })} />
        </>
      )}
    </div>
  );
};
