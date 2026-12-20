/**
 * GPU Diagnostics — the settings page's 環境 B8 pane body.
 *
 * UI-RELOC-1 (2026-12-20): moved here from the Play (Home) tab
 * (formerly GpuDiagnosticsSection in controlPanelPlayTabStage.tsx)
 * under the approved Home→Settings relocation (杉承認; the stage-5
 * "no panel section is removed by this page" design was changed for
 * this section). The component body — tier display and override,
 * CPU fallback setting, the diagnostics run/report and the
 * software-rendering "lighten" action — is unchanged from the Play
 * tab form: same strings (play.stage.*), same stores, same writes.
 */
import React from 'react';
import { Monitor } from 'lucide-react';
import type { ParticleConfig } from '../types';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { collectGpuDiagnostics, type GpuDiagnosticsReport } from '../lib/gpuDiagnostics';
import { GPU_TIER_LABELS_JA, getMaxGpgpuTexSize, redetectGpuTier, setGpuTierOverride, type GpuTier } from '../lib/gpuTier';
import { useGpuTierInfo } from '../lib/useGpuTierInfo';
import { setCpuFallbackSetting, useCpuFallback, type CpuFallbackSetting } from '../lib/cpuFallback';
import { getRaymarchDefaults } from '../lib/raymarchDefaults';
import { SectionTitle } from './controlPanelPlayTabShared';
import { useT } from '../lib/i18n';

export const GpuDiagnosticsSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}> = ({ config, updateConfig }) => {
  const t = useT();
  const [report, setReport] = React.useState<GpuDiagnosticsReport | null>(null);
  const [running, setRunning] = React.useState(false);
  const [lightened, setLightened] = React.useState(false);
  const tierInfo = useGpuTierInfo();
  const cpuFallback = useCpuFallback();
  const tierRaymarchDefaults = getRaymarchDefaults(tierInfo.tier);
  const tierGpgpuCap = getMaxGpgpuTexSize(tierInfo.tier);

  const runDiagnostics = async () => {
    setRunning(true);
    try {
      setReport(await collectGpuDiagnostics());
    } finally {
      setRunning(false);
    }
  };

  const applyLighten = () => {
    updateConfig('layer2Count', Math.max(200, Math.floor(config.layer2Count * 0.5)));
    updateConfig('layer3Count', Math.max(200, Math.floor(config.layer3Count * 0.5)));
    updateConfig('gpgpuCount', Math.max(4096, Math.floor(config.gpgpuCount * 0.25)));
    setLightened(true);
  };

  const rows: Array<{ label: string; value: string; warn?: boolean }> = report ? [
    { label: 'WebGL2', value: report.webgl2 ? t('play.stage.supported') : t('play.stage.diagWebgl2Unavailable'), warn: !report.webgl2 },
    { label: 'Renderer', value: report.renderer ?? t('play.stage.unknown') },
    { label: t('play.stage.diagRenderMethod'), value: report.softwareRendering ? t('play.stage.diagSoftwareRendering') : t('play.stage.diagGpuRendering'), warn: report.softwareRendering },
    { label: t('play.stage.diagFloatColorBuffer'), value: report.colorBufferFloat ? t('play.stage.diagFloatSupported') : report.colorBufferHalfFloat ? t('play.stage.diagHalfOnly') : t('play.stage.diagNone'), warn: !report.colorBufferFloat && !report.colorBufferHalfFloat },
    { label: t('play.stage.diagMaxTexture'), value: report.maxTextureSize ? `${report.maxTextureSize}px` : t('play.stage.unknown') },
    { label: t('play.stage.diagFragmentHighp'), value: report.fragmentHighp ? t('play.stage.supported') : t('play.stage.diagUnsupported'), warn: !report.fragmentHighp },
    { label: 'WebGPU', value: report.webgpu === 'supported' ? t('play.stage.diagWebgpuSupported', { adapter: report.webgpuAdapter ?? 'adapter' }) : report.webgpu === 'no-adapter' ? t('play.stage.diagWebgpuNoAdapter') : t('play.stage.diagWebgpuUnsupported') },
  ] : [];

  return (
    <section className="space-y-4">
      <SectionTitle icon={<Monitor size={12} />}>{t('play.stage.diagTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45">
        {t('play.stage.diagIntro')}
      </p>
      <div className="space-y-1.5 rounded border border-white/10 bg-black/20 p-3">
        <div className="flex items-baseline justify-between gap-3 text-[11px]">
          <span className="shrink-0 text-white/40">{t('play.stage.gpuTierLabel')}</span>
          <span className="text-right text-white/80">
            {GPU_TIER_LABELS_JA[tierInfo.tier]}
            <span className="text-white/40">{t('play.stage.diagDetected', { detected: GPU_TIER_LABELS_JA[tierInfo.detectedTier], override: tierInfo.override ? t('play.stage.diagOverrideSuffix') : '' })}</span>
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-3 text-[11px]">
          <span className="shrink-0 text-white/40">Renderer</span>
          <span className="text-right text-white/75">{tierInfo.renderer ?? t('play.stage.unknown')}</span>
        </div>
        <div className="flex items-baseline justify-between gap-3 text-[11px]">
          <span className="shrink-0 text-white/40">{t('play.stage.raymarchDefaultsLabel')}</span>
          <span className="text-right text-white/75">{t('play.stage.diagScaleSteps', { scale: tierRaymarchDefaults.renderScale, steps: tierRaymarchDefaults.maxSteps })}</span>
        </div>
        <div className="flex items-baseline justify-between gap-3 text-[11px]">
          <span className="shrink-0 text-white/40">{t('play.stage.gpgpuCapLabel')}</span>
          <span className="text-right text-white/75">{tierGpgpuCap}</span>
        </div>
        <p className="pt-1 text-[11px] leading-relaxed text-white/40">
          {t('play.stage.diagTierNote')}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {([null, 'entry', 'standard', 'high', 'flagship'] as Array<GpuTier | null>).map((option) => {
            const isActive = tierInfo.override === option;
            return (
              <button
                key={option ?? 'auto'}
                type="button"
                onClick={() => setGpuTierOverride(option)}
                className={`rounded-full border px-2.5 py-1 text-[10px] transition ${isActive ? 'border-amber-200/50 bg-amber-200/15 text-amber-100' : 'border-white/15 bg-white/5 text-white/65 hover:bg-white/10'}`}
              >
                {option === null ? t('play.stage.auto') : GPU_TIER_LABELS_JA[option]}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => redetectGpuTier()}
            className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] text-white/65 transition hover:bg-white/10"
          >
            {t('play.stage.redetect')}
          </button>
        </div>
        <div className="space-y-1.5 border-t border-white/10 pt-2.5">
          <div className="flex items-baseline justify-between gap-3 text-[11px]">
            <span className="shrink-0 text-white/40">{t('play.stage.cpuFallbackLabel')}</span>
            <span className="text-right text-white/80">
              {cpuFallback.active ? t('play.stage.cpuFallbackActive') : t('settings.solverDisabled')}
              {cpuFallback.active && cpuFallback.fps !== null && (
                <span className="text-white/40">{t('play.stage.diagFpsParticles', { fps: cpuFallback.fps, count: cpuFallback.particleCount?.toLocaleString() ?? '' })}</span>
              )}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-white/40">
            {t('play.stage.cpuFallbackNote')}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {([
              { value: 'auto', label: t('play.stage.auto') },
              { value: 'on', label: t('play.stage.cpuFallbackForceOn') },
              { value: 'off', label: 'OFF' },
            ] as Array<{ value: CpuFallbackSetting; label: string }>).map((option) => {
              const isActive = cpuFallback.setting === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setCpuFallbackSetting(option.value)}
                  className={`rounded-full border px-2.5 py-1 text-[10px] transition ${isActive ? 'border-amber-200/50 bg-amber-200/15 text-amber-100' : 'border-white/15 bg-white/5 text-white/65 hover:bg-white/10'}`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={() => { void runDiagnostics(); }}
        disabled={running}
        className="rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] text-white/75 transition hover:bg-white/10 disabled:opacity-40"
      >
        {running ? t('play.stage.diagRunning') : report ? t('play.stage.diagAgain') : t('play.stage.diagRun')}
      </button>
      {report && (
        <div className="space-y-1.5">
          {rows.map((row) => (
            <div key={row.label} className="flex items-baseline justify-between gap-3 text-[11px]">
              <span className="shrink-0 text-white/40">{row.label}</span>
              <span className={`text-right ${row.warn ? 'text-amber-200/90' : 'text-white/75'}`}>{row.value}</span>
            </div>
          ))}
          {!report.webgl2 && (
            <p className="pt-1 text-[11px] leading-relaxed text-red-200/85">{t('play.stage.diagNoWebgl2')}</p>
          )}
          {report.webgl2 && report.softwareRendering && (
            <div className="space-y-2 pt-1">
              <p className="text-[11px] leading-relaxed text-amber-200/85">
                {t('play.stage.diagSoftwareNote')}
              </p>
              <button
                type="button"
                onClick={applyLighten}
                disabled={lightened}
                className="rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] text-white/75 transition hover:bg-white/10 disabled:opacity-40"
              >
                {lightened ? t('play.stage.diagLightened') : t('play.stage.diagLighten')}
              </button>
            </div>
          )}
          {report.webgl2 && !report.softwareRendering && (
            <p className="pt-1 text-[11px] text-white/50">{t('play.stage.diagGpuOk')}</p>
          )}
        </div>
      )}
    </section>
  );
};
