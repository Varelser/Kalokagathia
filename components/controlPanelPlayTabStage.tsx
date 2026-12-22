import React from 'react';
import { ArrowLeftRight, Monitor } from 'lucide-react';
import type { ParticleConfig, PresetRecord } from '../types';
import { closeCleanOutput, isCleanOutputOpen, openCleanOutput } from '../lib/cleanOutput';
import { applyTransitionEasing, interpolateConfig } from '../lib/appState';
import { SectionTitle } from './controlPanelPlayTabShared';
import { useT } from '../lib/i18n';

export interface StageDeck {
  name: string;
  config: ParticleConfig;
}

export const CleanOutputSection: React.FC = () => {
  const t = useT();
  const [isOpen, setIsOpen] = React.useState(false);
  const [message, setMessage] = React.useState('');

  React.useEffect(() => {
    const timer = window.setInterval(() => setIsOpen(isCleanOutputOpen()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const toggle = () => {
    if (isCleanOutputOpen()) {
      closeCleanOutput();
      setIsOpen(false);
      setMessage(t('play.stage.cleanClosedMsg'));
      return;
    }
    const status = openCleanOutput();
    if (status.state === 'open') {
      setIsOpen(true);
      setMessage(t('play.stage.cleanOpenedMsg'));
    } else if (status.state === 'blocked') {
      setMessage(t('play.stage.cleanBlockedMsg'));
    } else {
      setMessage(t('play.stage.cleanNoCanvasMsg'));
    }
  };

  return (
    <section>
      <SectionTitle icon={<Monitor size={12} />}>{t('play.stage.cleanTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-3">
        {t('play.stage.cleanIntro')}
      </p>
      <button
        onClick={toggle}
        className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors"
      >
        {isOpen ? t('play.stage.cleanClose') : t('play.stage.cleanOpen')}
      </button>
      {message && <p className="text-[11px] text-white/55 mt-2">{message}</p>}
    </section>
  );
};

export const StageSection: React.FC<{
  config: ParticleConfig;
  presets: PresetRecord[];
  isPublicLibrary: boolean;
  onApplyConfig?: (config: ParticleConfig) => void;
}> = ({ config, presets, isPublicLibrary, onApplyConfig }) => {
  const t = useT();
  const [deckA, setDeckA] = React.useState<StageDeck | null>(null);
  const [deckB, setDeckB] = React.useState<StageDeck | null>(null);
  const [mix, setMix] = React.useState(0);
  const [fadeSeconds, setFadeSeconds] = React.useState(3);
  const fadeRef = React.useRef<number | null>(null);
  const mixRef = React.useRef(0);
  mixRef.current = mix;

  const stopFade = React.useCallback(() => {
    if (fadeRef.current !== null) {
      cancelAnimationFrame(fadeRef.current);
      fadeRef.current = null;
    }
  }, []);

  React.useEffect(() => stopFade, [stopFade]);

  const applyMix = React.useCallback(
    (nextMix: number, deckAConfig: ParticleConfig | null, deckBConfig: ParticleConfig | null) => {
      const clamped = Math.min(1, Math.max(0, nextMix));
      setMix(clamped);
      if (deckAConfig && deckBConfig && onApplyConfig) {
        onApplyConfig(interpolateConfig(deckAConfig, deckBConfig, clamped));
      }
    },
    [onApplyConfig],
  );

  const loadPreset = (side: 'A' | 'B', presetId: string) => {
    const preset = presets.find((candidate) => candidate.id === presetId);
    if (!preset) return;
    stopFade();
    if (side === 'A') {
      setDeckA({ name: preset.name, config: preset.config });
      if (deckB) applyMix(mixRef.current, preset.config, deckB.config);
    } else {
      setDeckB({ name: preset.name, config: preset.config });
      if (deckA) applyMix(mixRef.current, deckA.config, preset.config);
    }
  };

  const captureCurrent = (side: 'A' | 'B') => {
    stopFade();
    const deck = { name: t('play.stage.currentScene'), config };
    if (side === 'A') {
      setDeckA(deck);
      if (deckB) applyMix(mixRef.current, deck.config, deckB.config);
    } else {
      setDeckB(deck);
      if (deckA) applyMix(mixRef.current, deckA.config, deck.config);
    }
  };

  const autoFade = (target: number) => {
    if (!deckA || !deckB || !onApplyConfig) return;
    stopFade();
    const from = mixRef.current;
    const durationMs = Math.max(100, fadeSeconds * 1000);
    const startedAt = performance.now();
    const tick = (now: number) => {
      const linear = Math.min(1, (now - startedAt) / durationMs);
      const eased = applyTransitionEasing(linear, 'ease-in-out');
      applyMix(from + (target - from) * eased, deckA.config, deckB.config);
      if (linear < 1) {
        fadeRef.current = requestAnimationFrame(tick);
      } else {
        fadeRef.current = null;
      }
    };
    fadeRef.current = requestAnimationFrame(tick);
  };

  const selectClass =
    'w-full bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40';
  const canPerform = Boolean(deckA && deckB && onApplyConfig) && !isPublicLibrary;

  const deckCard = (side: 'A' | 'B', deck: StageDeck | null) => (
    <div className="rounded-xl border border-white/10 bg-white/5 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="shrink-0 text-[11px] font-semibold tracking-wide">Deck {side}</span>
        {deck && (
          <span className="min-w-0 truncate font-mono text-[9px] uppercase tracking-wider text-white/40">
            {deck.config.layer2Type} / {deck.config.layer3Type}
          </span>
        )}
      </div>
      <select
        value=""
        onChange={(event) => {
          if (event.target.value) loadPreset(side, event.target.value);
        }}
        className={selectClass}
        aria-label={t('play.stage.deckLoadAria', { side })}
      >
        <option value="" className="bg-neutral-900">
          {deck ? deck.name : t('play.stage.deckSelectPreset')}
        </option>
        {presets.map((preset) => (
          <option key={preset.id} value={preset.id} className="bg-neutral-900">
            {preset.name}
          </option>
        ))}
      </select>
      <button
        onClick={() => captureCurrent(side)}
        className="w-full py-1.5 rounded-lg border border-white/15 text-white/60 text-[10px] uppercase tracking-widest hover:bg-white/10 transition-colors"
      >
        {t('play.stage.deckCapture')}
      </button>
    </div>
  );

  return (
    <section>
      <SectionTitle icon={<ArrowLeftRight size={12} />}>{t('play.stage.stageTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.stage.stageIntro')}
      </p>
      <div className={isPublicLibrary ? 'pointer-events-none opacity-60' : ''}>
        <div className="grid grid-cols-2 gap-2 mb-4">
          {deckCard('A', deckA)}
          {deckCard('B', deckB)}
        </div>
        <div className="rounded-xl border border-white/10 bg-white/5 p-3 space-y-3">
          <div className="flex items-center justify-between gap-3 text-[10px] uppercase tracking-widest text-white/50">
            <span className="min-w-0 truncate" title={deckA?.name}>A {deckA?.name ?? '—'}</span>
            <span className="shrink-0 font-mono text-white/80">{Math.round(mix * 100)}%</span>
            <span className="min-w-0 truncate text-right" title={deckB?.name}>B {deckB?.name ?? '—'}</span>
          </div>
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(mix * 1000)}
            disabled={!canPerform}
            onChange={(event) => {
              stopFade();
              if (deckA && deckB) applyMix(Number(event.target.value) / 1000, deckA.config, deckB.config);
            }}
            className="w-full h-2 bg-current rounded-lg appearance-none cursor-pointer focus:outline-none opacity-70 hover:opacity-100 transition-opacity disabled:cursor-not-allowed"
            style={{ accentColor: 'currentColor' }}
            aria-label={t('play.stage.crossfaderAria')}
          />
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                stopFade();
                if (deckA && deckB) applyMix(0, deckA.config, deckB.config);
              }}
              disabled={!canPerform}
              className="px-3 py-1.5 rounded-full bg-white/10 text-white/70 text-[10px] font-bold uppercase tracking-widest hover:bg-white/20 transition-colors disabled:opacity-40"
            >
              {t('play.stage.switchToA')}
            </button>
            <button
              onClick={() => autoFade(mixRef.current < 0.5 ? 1 : 0)}
              disabled={!canPerform}
              className="px-3 py-1.5 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
            >
              {t('play.stage.autoFade')}
            </button>
            <button
              onClick={() => {
                stopFade();
                if (deckA && deckB) applyMix(1, deckA.config, deckB.config);
              }}
              disabled={!canPerform}
              className="px-3 py-1.5 rounded-full bg-white/10 text-white/70 text-[10px] font-bold uppercase tracking-widest hover:bg-white/20 transition-colors disabled:opacity-40"
            >
              {t('play.stage.switchToB')}
            </button>
            <span className="ml-auto flex items-center gap-1 text-[10px] text-white/40">
              {([1, 2, 4, 8] as const).map((seconds) => (
                <button
                  key={seconds}
                  onClick={() => setFadeSeconds(seconds)}
                  className={`px-2 py-1 rounded-full ${fadeSeconds === seconds ? 'bg-white text-black font-bold' : 'bg-white/10 text-white/60'}`}
                >
                  {seconds}s
                </button>
              ))}
            </span>
          </div>
        </div>
        {!onApplyConfig && <p className="text-[11px] text-white/35 mt-2">{t('play.stage.stageCannotApply')}</p>}
      </div>
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-1">{t('play.stage.stagePublicNote')}</p>}
    </section>
  );
};
