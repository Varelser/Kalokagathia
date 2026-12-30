/**
 * Modulation — the settings page's env B17 pane body.
 *
 * UI-RELOC-10 (2026-12-22): the Play tab's Modulation section
 * (modulation sources — LFO / audio / noise / value noise /
 * envelope / expression / data / user parameters — routed onto
 * parameters, with the CHOP chain editor) moved here under the
 * approved Home→Settings relocation. The section body is
 * unchanged from the Play tab form (it lived in
 * components/controlPanelPlayTabStage.tsx): same strings
 * (play.stage.mod*), same writes. The config stays the single
 * store — every edit writes the `modulationSetup` key through
 * updateConfig (the first edit promotes the resolved setup into
 * the work, WP9 Phase C), the carry row moves setups between
 * that key and the `modulationGraph` key, and the runtime
 * resolves both from the same config
 * (components/useAppSceneTemporalConfig.ts), so a value edited
 * here is the value the scene plays.
 *
 * Mount timing changes with the move: the LFO level meter's
 * 120 ms interval and the Noise Link status poll (500 ms;
 * reading the status also opens the BroadcastChannel receiver
 * in lib/noiseLink) used to start when the Play tab's
 * DeferredMount fired; they now start when this pane is opened
 * on the settings page. Nothing else changes — the section is
 * mounted only while its surface is shown, as before.
 */
import React from 'react';
import { Activity } from 'lucide-react';
import type { ParticleConfig } from '../types';
import { PARAMETER_CATALOG } from '../lib/parameterCatalog';
import { getNoiseLinkStatus, type NoiseLinkStatus } from '../lib/noiseLink';
import { NAMED_SIGNAL_NAME_MAX_LENGTH, getNamedSignalNames, getNamedSignalValue, isNamedSignalLive, isNamedSignalName } from '../lib/namedSignals';
import { AUDIO_BAND_OPTIONS, ENVELOPE_TRIGGER_OPTIONS, LFO_WAVEFORM_OPTIONS, NOISE_SOURCE_OPTIONS, createStarterModulationRoutes, describeModulationSource, evaluateLfo, fireModulationEnvelope, parseModulationSetupJson, serializeModulationSetup, setModulationSetup, useResolvedModulationSetup, type EnvelopeTrigger, type LfoWaveform, type ModulationChainOp, type ModulationRoute, type ModulationSetup, type ModulationSource, type NoiseSourceId } from '../lib/modulation';
import { compileExpression } from '../lib/expression';
import { EXPRESSION_PARAM_REF_NAMES } from '../lib/expressionParamRefs';
import { useDataTable } from '../lib/dataTable';
import { findUserParameterByName, useUserParameters } from '../lib/userParameters';
import { Slider } from './controlPanelParts';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { SectionTitle, TAB_SHORT_LABELS } from './controlPanelPlayTabShared';
import { useT } from '../lib/i18n';

const MOD_SELECT_CLASS =
  'w-full bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40';

/**
 * Name editor for a named external signal (U7-7 E stage 2): pick one
 * of the names received so far, or type the address by hand. The
 * received names and the current value are polled at the Noise link
 * status rate.
 */
const SignalSourceEditor: React.FC<{
  name: string;
  onChange: (name: string) => void;
}> = ({ name, onChange }) => {
  const t = useT();
  const [names, setNames] = React.useState<string[]>(getNamedSignalNames);
  const [live, setLive] = React.useState(false);
  const [value, setValue] = React.useState(0);
  React.useEffect(() => {
    const poll = () => {
      const next = getNamedSignalNames();
      setNames((prev) => (prev.length === next.length && prev.every((entry, i) => entry === next[i]) ? prev : next));
      setLive(isNamedSignalLive(name));
      setValue(getNamedSignalValue(name));
    };
    poll();
    const id = window.setInterval(poll, 500);
    return () => window.clearInterval(id);
  }, [name]);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <select
          value={names.includes(name) ? name : ''}
          onChange={(event) => {
            if (event.target.value) onChange(event.target.value);
          }}
          className={MOD_SELECT_CLASS}
          aria-label={t('play.stage.signalPickAria')}
        >
          <option value="" className="bg-neutral-900">
            {names.length > 0 ? t('play.stage.signalPickPlaceholder') : t('play.stage.signalNoneReceived')}
          </option>
          {names.map((entry) => (
            <option key={entry} value={entry} className="bg-neutral-900">
              {entry}
            </option>
          ))}
        </select>
        <input
          value={name}
          onChange={(event) => onChange(event.target.value)}
          maxLength={NAMED_SIGNAL_NAME_MAX_LENGTH}
          className="w-full bg-black/30 border border-white/10 rounded px-2 py-1.5 font-mono text-[11px] outline-none focus:border-white/40"
          placeholder="/fader1"
          aria-label={t('play.stage.signalNameAria')}
          spellCheck={false}
        />
      </div>
      {isNamedSignalName(name) ? (
        <p className="font-mono text-[10px] text-white/50">
          {live ? t('play.stage.signalLive', { value: value.toFixed(2) }) : t('play.stage.signalSilent')}
        </p>
      ) : (
        <p className="text-[10px] text-amber-300/90 leading-relaxed">{t('play.stage.signalNameInvalid')}</p>
      )}
      <p className="text-[10px] text-white/40 leading-relaxed">{t('play.stage.signalNote')}</p>
    </div>
  );
};

/**
 * Parameter editors for one modulation source (Phase AJ refactor:
 * shared by the route's own source and an expression's wrapped
 * input, so both levels expose the same fields).
 */
const SourceParamEditors: React.FC<{
  source: ModulationSource;
  onChange: (source: ModulationSource) => void;
  routeId?: string;
}> = ({ source, onChange, routeId }) => {
  const t = useT();
  const dataTable = useDataTable();
  const declarations = useUserParameters();
  if (source.kind === 'vnoise') {
    return (
      <div className="grid grid-cols-3 gap-2">
        <Slider label="Seed" value={source.seed} min={0} max={9999} step={1} onChange={(v) => onChange({ ...source, seed: Math.round(v) })} />
        <Slider label="Rate" value={source.rate} min={0.02} max={4} step={0.01} onChange={(v) => onChange({ ...source, rate: v })} />
        <Slider label="Octaves" value={source.octaves} min={1} max={4} step={1} onChange={(v) => onChange({ ...source, octaves: Math.round(v) })} />
      </div>
    );
  }
  if (source.kind === 'envelope') {
    return (
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2 items-start">
          <select
            value={source.trigger}
            onChange={(event) => onChange({ ...source, trigger: event.target.value as EnvelopeTrigger })}
            className={MOD_SELECT_CLASS}
            aria-label={t('play.stage.envTriggerAria')}
          >
            {ENVELOPE_TRIGGER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value} className="bg-neutral-900">
                {option.label}
              </option>
            ))}
          </select>
          {source.trigger === 'manual' ? (
            <button
              onClick={() => routeId && fireModulationEnvelope(routeId, performance.now() / 1000)}
              className="px-3 py-1.5 rounded bg-white text-black text-[11px] font-bold hover:bg-gray-200 transition-colors"
            >
              {t('play.stage.envTriggerButton')}
            </button>
          ) : (
            <span className="text-[10px] text-white/40 leading-relaxed">
              {source.trigger === 'audio' ? t('play.stage.envAudioNote') : t('play.stage.envMidiNote')}
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Slider label="Attack (s)" value={source.attack} min={0.005} max={1} step={0.005} onChange={(v) => onChange({ ...source, attack: v })} />
          <Slider label="Decay (s)" value={source.decay} min={0.05} max={4} step={0.05} onChange={(v) => onChange({ ...source, decay: v })} />
        </div>
      </div>
    );
  }
  if (source.kind === 'data') {
    return (
      <div className="space-y-2">
        {dataTable ? (
          <select
            value={source.column}
            onChange={(event) => onChange({ ...source, column: event.target.value })}
            className={MOD_SELECT_CLASS}
            aria-label={t('play.stage.dataColumnAria')}
          >
            {dataTable.columns.map((name) => (
              <option key={name} value={name} className="bg-neutral-900">
                {t('play.stage.dataColumnOption', { name, rows: dataTable.rows.length })}
              </option>
            ))}
          </select>
        ) : (
          <p className="text-[10px] text-white/40 leading-relaxed">
            {t('play.stage.dataNoColumn')}
          </p>
        )}
        <Slider label={t('play.stage.dataRateLabel')} value={source.rate} min={0.05} max={60} step={0.05} onChange={(v) => onChange({ ...source, rate: v })} />
      </div>
    );
  }
  if (source.kind === 'uparam') {
    // User parameter (Layer 1 WP10 phases A/C): the source reads
    // a declared public parameter by its declared name (label),
    // resolved against the CURRENT config at apply time. The
    // declarations live in their own setup store (Global tab's
    // User Parameters section); until a name resolves the source
    // samples neutral, so an undeclared name is inert — the data
    // column's discipline.
    const resolved = findUserParameterByName(declarations, source.name);
    return (
      <div className="space-y-2">
        {declarations.length > 0 ? (
          <select
            value={resolved ? resolved.label : ''}
            onChange={(event) => onChange({ ...source, name: event.target.value })}
            className={MOD_SELECT_CLASS}
            aria-label={t('play.stage.uparamAria')}
          >
            <option value="" className="bg-neutral-900">
              {t('play.stage.uparamSelectPlaceholder')}
            </option>
            {declarations.map((declaration) => (
              <option key={declaration.id} value={declaration.label} className="bg-neutral-900">
                {t('play.stage.uparamOption', { label: declaration.label, key: declaration.key })}
              </option>
            ))}
          </select>
        ) : (
          <p className="text-[10px] text-white/40 leading-relaxed">
            {t('play.stage.uparamNone')}
          </p>
        )}
        {declarations.length > 0 && !resolved && (
          <p className="text-[10px] text-amber-300/90 leading-relaxed">
            {source.name
              ? t('play.stage.uparamNotFound', { name: source.name })
              : t('play.stage.uparamUnspecified')}
          </p>
        )}
      </div>
    );
  }
  if (source.kind === 'signal') {
    return <SignalSourceEditor name={source.name} onChange={(name) => onChange({ ...source, name })} />;
  }
  return null;
};

/** CHOP chain editor (Phase AJ): up to four stages per route. */
const ChainEditor: React.FC<{
  route: ModulationRoute;
  onChange: (chain: ModulationChainOp[] | undefined) => void;
}> = ({ route, onChange }) => {
  const t = useT();
  const chain = route.chain ?? [];
  const [pendingOp, setPendingOp] = React.useState<'spring' | 'trim' | 'filter'>('spring');
  const updateOp = (index: number, patch: Partial<ModulationChainOp>) => {
    onChange(chain.map((op, i) => (i === index ? ({ ...op, ...patch } as ModulationChainOp) : op)));
  };
  const addOp = () => {
    const op: ModulationChainOp =
      pendingOp === 'spring'
        ? { op: 'spring', freq: 2, damping: 0.35 }
        : pendingOp === 'filter'
          ? { op: 'filter', cutoff: 4 }
          : { op: 'trim', low: 0, high: 1, invert: false };
    onChange([...chain, op]);
  };
  return (
    <div className="space-y-2">
      <p className="text-[10px] uppercase tracking-widest text-white/40">{t('play.stage.chainHeading')}</p>
      {chain.map((op, index) => (
        <div key={index} className="rounded-lg border border-white/10 bg-black/20 p-2 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold">
              {index + 1}. {op.op === 'spring' ? t('play.stage.chainSpring') : op.op === 'filter' ? t('play.stage.chainFilter') : t('play.stage.chainTrim')}
            </span>
            <button
              onClick={() => onChange(chain.filter((_, i) => i !== index))}
              className="text-white/35 hover:text-white/80 text-[10px] uppercase tracking-widest"
            >
              {t('play.stage.chainRemoveStep')}
            </button>
          </div>
          {op.op === 'spring' && (
            <div className="grid grid-cols-2 gap-2">
              <Slider label={t('play.stage.chainFreqLabel')} value={op.freq} min={0.1} max={10} step={0.1} onChange={(v) => updateOp(index, { freq: v })} />
              <Slider label={t('play.stage.chainDampingLabel')} value={op.damping} min={0} max={2} step={0.05} onChange={(v) => updateOp(index, { damping: v })} />
            </div>
          )}
          {op.op === 'filter' && (
            <Slider label={t('play.stage.chainCutoffLabel')} value={op.cutoff} min={0.1} max={40} step={0.1} onChange={(v) => updateOp(index, { cutoff: v })} />
          )}
          {op.op === 'trim' && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <Slider label={t('play.stage.chainLowLabel')} value={op.low} min={0} max={1} step={0.01} onChange={(v) => updateOp(index, { low: v })} />
                <Slider label={t('play.stage.chainHighLabel')} value={op.high} min={0} max={1} step={0.01} onChange={(v) => updateOp(index, { high: v })} />
              </div>
              <label className="flex items-center gap-2 text-[11px] text-white/60">
                <input
                  type="checkbox"
                  checked={op.invert}
                  onChange={(event) => updateOp(index, { invert: event.target.checked })}
                  className="accent-white"
                />
                {t('play.stage.chainInvert')}
              </label>
            </div>
          )}
        </div>
      ))}
      {chain.length < 4 && (
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <select value={pendingOp} onChange={(event) => setPendingOp(event.target.value as 'spring' | 'trim' | 'filter')} className={MOD_SELECT_CLASS} aria-label={t('play.stage.chainAddAria')}>
            <option value="spring" className="bg-neutral-900">{t('play.stage.chainSpring')}</option>
            <option value="trim" className="bg-neutral-900">{t('play.stage.chainTrimRemap')}</option>
            <option value="filter" className="bg-neutral-900">{t('play.stage.chainFilter')}</option>
          </select>
          <button onClick={addOp} className="px-3 py-1.5 rounded bg-white/10 text-white/70 text-[11px] hover:bg-white/20 transition-colors">
            {t('play.stage.chainAddStep')}
          </button>
        </div>
      )}
    </div>
  );
};

export const ModulationSettingsSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  isPublicLibrary: boolean;
}> = ({ config, updateConfig, isPublicLibrary }) => {
  const t = useT();
  // WP9 Phase C: display the resolved setup (config key
  // `modulationSetup` when authored, the localStorage store
  // otherwise) and write every edit into the config key — the
  // first edit promotes the setup into the work.
  const setup = useResolvedModulationSetup(config.modulationSetup);
  const declarations = useUserParameters();
  // TD §7 face 4: a wiring carried in the config (modulationGraph)
  // wins over the edited setup while applied (the runtime resolves
  // the graph before the setup). The editor below still edits the
  // resolved setup; the carry row moves setups between the two
  // homes.
  const carriedSetup = parseModulationSetupJson(config.modulationGraph);
  const localCarryJson = serializeModulationSetup(setup);
  const [nowSec, setNowSec] = React.useState(0);

  React.useEffect(() => {
    if (!setup.enabled) return;
    const id = window.setInterval(() => setNowSec(performance.now() / 1000), 120);
    return () => window.clearInterval(id);
  }, [setup.enabled]);

  // Noise link status (Phase 6.7): polled a couple of times a second
  // so the user can see whether the Noise tab is actually feeding the
  // Noise modulation sources offered below. Reading the status also
  // opens the BroadcastChannel receiver (lazily, in lib/noiseLink).
  const [noiseStatus, setNoiseStatus] = React.useState<NoiseLinkStatus>({
    receiving: false,
    playing: false,
    master: 0,
  });
  React.useEffect(() => {
    const poll = () => {
      const next = getNoiseLinkStatus();
      setNoiseStatus((prev) =>
        prev.receiving === next.receiving && prev.playing === next.playing && prev.master === next.master
          ? prev
          : next,
      );
    };
    poll();
    const id = window.setInterval(poll, 500);
    return () => window.clearInterval(id);
  }, []);

  const update = (next: ModulationSetup) => updateConfig('modulationSetup', serializeModulationSetup(next));

  const setLfo = (index: number, patch: Partial<{ waveform: LfoWaveform; rate: number }>) => {
    update({ ...setup, lfos: setup.lfos.map((lfo, i) => (i === index ? { ...lfo, ...patch } : lfo)) });
  };

  const parseSource = (value: string): ModulationSource => {
    const [kind, rest] = value.split(/:(.*)/).filter(Boolean);
    if (kind === 'audio') {
      return { kind: 'audio', band: rest as 'bass' | 'treble' | 'pulse' | 'bandA' | 'bandB' };
    }
    if (kind === 'noise') {
      return { kind: 'noise', source: rest as NoiseSourceId };
    }
    if (kind === 'vnoise') {
      // Internal value noise (Phase AC) — generated in-app, not
      // the external Noise app link above.
      return { kind: 'vnoise', seed: 1, rate: 0.35, octaves: 2 };
    }
    if (kind === 'envelope') {
      return { kind: 'envelope', trigger: 'manual', attack: 0.01, decay: 0.6 };
    }
    if (kind === 'expr') {
      // Expression (Phase AJ): wraps an LFO by default; the wrapped
      // source is chosen in the expression block below.
      return { kind: 'expr', text: 'x', input: { kind: 'lfo', index: 0 } };
    }
    if (kind === 'data') {
      return { kind: 'data', column: 'col1', rate: 2 };
    }
    if (kind === 'uparam') {
      // User parameter (Layer 1 WP10 phase C): starts on the
      // first declared name when one exists; the name itself is
      // picked in SourceParamEditors below.
      return { kind: 'uparam', name: declarations[0]?.label ?? '' };
    }
    if (kind === 'signal') {
      // Named external signal (U7-7 E stage 2): starts on the first
      // received name when one exists; the name itself is picked or
      // typed in SourceParamEditors below.
      return { kind: 'signal', name: getNamedSignalNames()[0] ?? '' };
    }
    return { kind: 'lfo', index: Number(rest) || 0 };
  };

  const sourceValue = (source: ModulationSource) =>
    source.kind === 'lfo'
      ? `lfo:${source.index}`
      : source.kind === 'noise'
        ? `noise:${source.source}`
        : source.kind === 'vnoise'
          ? 'vnoise:internal'
          : source.kind === 'envelope'
            ? 'envelope:oneshot'
            : source.kind === 'expr'
              ? 'expr:formula'
              : source.kind === 'data'
                ? 'data:column'
                : source.kind === 'uparam'
                  ? 'uparam:param'
                  : source.kind === 'signal'
                    ? 'signal:name'
                    : `audio:${source.band}`;

  const addRoute = () => {
    const route: ModulationRoute = {
      id: `route-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      source: { kind: 'lfo', index: 0 },
      target: 'layer2FlowSpeed',
      depth: 0.3,
    };
    update({ ...setup, enabled: true, routes: [...setup.routes, route] });
  };

  const addStarterRoutes = () => {
    const existing = new Set(setup.routes.map((route) => `${describeModulationSource(route.source)}->${route.target}`));
    const additions = createStarterModulationRoutes().filter(
      (route) => !existing.has(`${describeModulationSource(route.source)}->${route.target}`),
    );
    if (additions.length) update({ ...setup, enabled: true, routes: [...setup.routes, ...additions] });
  };

  const updateRoute = (id: string, patch: Partial<ModulationRoute>) => {
    update({ ...setup, routes: setup.routes.map((route) => (route.id === id ? { ...route, ...patch } : route)) });
  };

  const removeRoute = (id: string) => {
    update({ ...setup, routes: setup.routes.filter((route) => route.id !== id) });
  };

  const selectClass =
    'w-full bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40';
  const tabOrder = ['global', 'layer1', 'layer2', 'layer3', 'ambient', 'audio'] as const;

  return (
    <section>
      <SectionTitle icon={<Activity size={12} />}>{t('play.stage.modTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.stage.modIntro')}
      </p>
      <p className="font-mono text-[10px] text-white/50 mb-4">
        {noiseStatus.receiving
          ? t('play.stage.noiseLinkReceiving', { playing: noiseStatus.playing ? t('play.stage.noiseLinkPlaying') : t('play.stage.noiseLinkStopped'), master: noiseStatus.master.toFixed(2) })
          : t('play.stage.noiseLinkDisconnected')}
      </p>
      <div className={isPublicLibrary ? 'pointer-events-none opacity-60' : ''}>
        <div className="rounded-xl border border-white/10 bg-white/5 p-3 mb-4 space-y-2">
          {carriedSetup ? (
            <>
              <p className="text-[11px] leading-relaxed text-white/60">
                {t('play.stage.modCarriedNote', { count: carriedSetup.routes.length })}
              </p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    // Load into both homes: the local store (the
                    // original TD §7 target) and, per WP9 Phase C,
                    // the config key the editor actually reads — a
                    // local-only write would be shadowed whenever
                    // `modulationSetup` is authored.
                    setModulationSetup(carriedSetup);
                    update(carriedSetup);
                  }}
                  className="px-3 py-1.5 rounded-full bg-white/10 text-white/70 text-[10px] font-bold uppercase tracking-widest hover:bg-white/20 transition-colors"
                >
                  {t('play.stage.modLoadCarried')}
                </button>
                <button
                  onClick={() => updateConfig('modulationGraph', '')}
                  className="px-3 py-1.5 rounded-full text-white/35 text-[10px] uppercase tracking-widest hover:text-white/80"
                >
                  {t('play.stage.modStopCarried')}
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="text-[11px] leading-relaxed text-white/60">
                {t('play.stage.modCarryNote')}
              </p>
              <button
                onClick={() => updateConfig('modulationGraph', localCarryJson)}
                disabled={localCarryJson === ''}
                className="px-3 py-1.5 rounded-full bg-white/10 text-white/70 text-[10px] font-bold uppercase tracking-widest hover:bg-white/20 transition-colors disabled:opacity-40 disabled:hover:bg-white/10"
              >
                {t('play.stage.modCarryCurrent')}
              </button>
            </>
          )}
        </div>
        <div className="flex items-center gap-2 mb-4">
          <button
            onClick={() => update({ ...setup, enabled: !setup.enabled })}
            className={`px-4 py-2 rounded-full text-[10px] font-bold uppercase tracking-widest transition-colors ${
              setup.enabled ? 'bg-white text-black hover:bg-gray-200' : 'bg-white/10 text-white/60 hover:bg-white/20'
            }`}
          >
            {setup.enabled ? t('play.stage.modEngineOn') : t('play.stage.modEngineOff')}
          </button>
          <button
            onClick={addStarterRoutes}
            className="px-4 py-2 rounded-full bg-white/10 text-white/70 text-[10px] font-bold uppercase tracking-widest hover:bg-white/20 transition-colors"
          >
            {t('play.stage.modAddStarter')}
          </button>
          {setup.routes.length > 0 && (
            <button
              onClick={() => update({ ...setup, routes: [] })}
              className="px-4 py-2 rounded-full text-white/35 text-[10px] uppercase tracking-widest hover:text-white/80"
            >
              {t('play.stage.modDeleteAllRoutes')}
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 mb-4">
          {setup.lfos.map((lfo, index) => {
            const level = setup.enabled ? evaluateLfo(lfo, nowSec) : 0.5;
            return (
              <div key={index} className="rounded-xl border border-white/10 bg-white/5 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold">LFO {index + 1}</span>
                  <span className="font-mono text-[10px] text-white/40">{level.toFixed(2)}</span>
                </div>
                <div className="h-1.5 rounded bg-white/10 overflow-hidden">
                  <div className="h-full bg-white/80" style={{ width: `${Math.round(level * 100)}%` }} />
                </div>
                <select
                  value={lfo.waveform}
                  onChange={(event) => setLfo(index, { waveform: event.target.value as LfoWaveform })}
                  className={selectClass}
                  aria-label={t('play.stage.modLfoWaveformAria', { index: index + 1 })}
                >
                  {LFO_WAVEFORM_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value} className="bg-neutral-900">
                      {option.label}
                    </option>
                  ))}
                </select>
                <Slider
                  label="Rate Hz"
                  value={lfo.rate}
                  min={0.01}
                  max={2}
                  step={0.01}
                  onChange={(v) => setLfo(index, { rate: v })}
                />
              </div>
            );
          })}
        </div>

        <div className="space-y-2">
          {setup.routes.map((route) => (
            <div key={route.id} className="rounded-xl border border-white/10 bg-white/5 p-3 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={sourceValue(route.source)}
                  onChange={(event) => updateRoute(route.id, { source: parseSource(event.target.value) })}
                  className={selectClass}
                  aria-label={t('play.stage.modSourceAria')}
                >
                  <optgroup label="LFO">
                    {setup.lfos.map((_, index) => (
                      <option key={index} value={`lfo:${index}`} className="bg-neutral-900">
                        LFO {index + 1}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={t('play.stage.modGroupAudio')}>
                    {AUDIO_BAND_OPTIONS.map((option) => (
                      <option key={option.value} value={`audio:${option.value}`} className="bg-neutral-900">
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={t('play.stage.modGroupNoise')}>
                    {NOISE_SOURCE_OPTIONS.map((option) => (
                      <option key={option.value} value={`noise:${option.value}`} className="bg-neutral-900">
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={t('play.stage.modGroupSignal')}>
                    <option value="signal:name" className="bg-neutral-900">
                      {t('play.stage.modSourceSignal')}
                    </option>
                  </optgroup>
                  <optgroup label={t('play.stage.modGroupGenerated')}>
                    <option value="vnoise:internal" className="bg-neutral-900">
                      {t('play.stage.modSourceVnoise')}
                    </option>
                    <option value="envelope:oneshot" className="bg-neutral-900">
                      {t('play.stage.modSourceEnvelope')}
                    </option>
                  </optgroup>
                  <optgroup label={t('play.stage.modGroupGrammar')}>
                    <option value="expr:formula" className="bg-neutral-900">
                      {t('play.stage.modSourceExpr')}
                    </option>
                    <option value="data:column" className="bg-neutral-900">
                      {t('play.stage.modSourceData')}
                    </option>
                    <option value="uparam:param" className="bg-neutral-900">
                      {t('play.stage.modSourceUparam')}
                    </option>
                  </optgroup>
                </select>
                <select
                  value={route.target}
                  onChange={(event) => updateRoute(route.id, { target: event.target.value as ModulationRoute['target'] })}
                  className={selectClass}
                  aria-label={t('play.stage.modTargetAria')}
                >
                  {tabOrder.map((tab) => (
                    <optgroup key={tab} label={TAB_SHORT_LABELS[tab] ?? tab}>
                      {PARAMETER_CATALOG.filter((entry) => entry.tab === tab).map((entry) => (
                        <option key={`${entry.tab}:${entry.key}`} value={entry.key} className="bg-neutral-900">
                          {entry.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-[1fr_auto] gap-2 items-start">
                <Slider
                  label={t('play.stage.modDepthLabel')}
                  value={route.depth}
                  min={-1}
                  max={1}
                  step={0.05}
                  onChange={(v) => updateRoute(route.id, { depth: v })}
                />
                <button
                  onClick={() => removeRoute(route.id)}
                  className="mt-4 text-white/35 hover:text-white/80 text-[10px] uppercase tracking-widest"
                >
                  {t('settings.delete')}
                </button>
              </div>
              <Slider
                label={t('play.stage.modLagLabel')}
                value={route.lag ?? 0}
                min={0}
                max={2}
                step={0.05}
                onChange={(v) => updateRoute(route.id, { lag: v })}
              />
              {route.source.kind === 'expr' ? (
                <div className="space-y-2">
                  <select
                    value={sourceValue(route.source.input)}
                    onChange={(event) =>
                      updateRoute(route.id, {
                        source: { ...route.source, input: parseSource(event.target.value) } as ModulationSource,
                      })
                    }
                    className={selectClass}
                    aria-label={t('play.stage.modExprInputAria')}
                  >
                    <optgroup label="LFO">
                      {setup.lfos.map((_, index) => (
                        <option key={index} value={`lfo:${index}`} className="bg-neutral-900">
                          {t('play.stage.modInputLfo', { index: index + 1 })}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={t('play.stage.modGroupAudio')}>
                      {AUDIO_BAND_OPTIONS.map((option) => (
                        <option key={option.value} value={`audio:${option.value}`} className="bg-neutral-900">
                          {t('play.stage.modInputLabel', { label: option.label })}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={t('play.stage.modGroupNoise')}>
                      {NOISE_SOURCE_OPTIONS.map((option) => (
                        <option key={option.value} value={`noise:${option.value}`} className="bg-neutral-900">
                          {t('play.stage.modInputLabel', { label: option.label })}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={t('play.stage.modGroupSignal')}>
                      <option value="signal:name" className="bg-neutral-900">
                        {t('play.stage.modInputSignal')}
                      </option>
                    </optgroup>
                    <optgroup label={t('play.stage.modGroupGenerated')}>
                      <option value="vnoise:internal" className="bg-neutral-900">
                        {t('play.stage.modInputVnoise')}
                      </option>
                      <option value="envelope:oneshot" className="bg-neutral-900">
                        {t('play.stage.modInputEnvelope')}
                      </option>
                      <option value="data:column" className="bg-neutral-900">
                        {t('play.stage.modInputData')}
                      </option>
                      <option value="uparam:param" className="bg-neutral-900">
                        {t('play.stage.modInputUparam')}
                      </option>
                    </optgroup>
                  </select>
                  <SourceParamEditors
                    source={route.source.input}
                    routeId={route.id}
                    onChange={(input) => updateRoute(route.id, { source: { ...route.source, input } as ModulationSource })}
                  />
                  <input
                    value={route.source.text}
                    onChange={(event) =>
                      updateRoute(route.id, { source: { ...route.source, text: event.target.value } as ModulationSource })
                    }
                    className="w-full bg-black/30 border border-white/10 rounded px-2 py-1.5 font-mono text-[11px] outline-none focus:border-white/40"
                    placeholder="x*x, smoothstep(0.2, 0.8, x), 0.5+0.5*sin(t)…"
                    aria-label={t('play.stage.exprAria')}
                    spellCheck={false}
                  />
                  {(() => {
                    const compiled = compileExpression(route.source.text, EXPRESSION_PARAM_REF_NAMES);
                    return compiled.ok ? (
                      <p className="text-[10px] text-white/40 leading-relaxed">
                        {t('play.stage.exprNote')}
                      </p>
                    ) : (
                      <p className="text-[10px] text-amber-300/90 leading-relaxed">
                        {t('play.stage.exprError', { error: compiled.error })}
                      </p>
                    );
                  })()}
                </div>
              ) : (
                <SourceParamEditors
                  source={route.source}
                  routeId={route.id}
                  onChange={(source) => updateRoute(route.id, { source })}
                />
              )}
              <ChainEditor route={route} onChange={(chain) => updateRoute(route.id, { chain })} />
            </div>
          ))}
          <button
            onClick={addRoute}
            className="w-full py-2 rounded-xl border border-dashed border-white/20 text-white/60 text-[11px] hover:bg-white/5 transition-colors"
          >
            {t('play.stage.modAddRoute')}
          </button>
        </div>
      </div>
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-1">{t('play.stage.modPublicNote')}</p>}
    </section>
  );
};
