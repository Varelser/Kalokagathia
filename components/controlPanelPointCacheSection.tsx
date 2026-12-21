/**
 * Point Cache — the settings page's 環境 B14 pane body.
 *
 * UI-RELOC-7 (2026-12-21): moved here from the Play (Home) tab
 * (formerly PointCacheSection in controlPanelPlayTabTools.tsx)
 * under the approved Home→Settings relocation (杉承認; the stage-5
 * "no panel section is removed by this page" design was changed for
 * this section). The component body — the point-cache import port
 * (a numbered binary-PLY sequence plus a v2 manifest, imported as
 * an animated attribute point cloud), the playback switches and
 * the Retimer block — is unchanged from the Play tab form: same
 * strings (play.tools.*), same lib/pointCache store, same config
 * writes through updateConfig. (The State Cache section, which
 * loads back onto the same point-cache playback path, stays on
 * the Play tab.)
 */
import React from 'react';
import { Film } from 'lucide-react';
import type { ParticleConfig } from '../types';
import { useT } from '../lib/i18n';
import {
  loadPointCacheFromFiles,
  setPointCache,
  setPointCacheError,
  usePointCache,
  usePointCachePlaybackState,
  usePointCacheStatus,
  POINT_CACHE_MAX_FRAMES,
  POINT_CACHE_MAX_POINTS,
} from '../lib/pointCache';
import { resolveCacheRetimerFromConfig } from '../lib/cacheRetimer';
import { flattenFreeCurvePoints, normalizeFreeCurvePoints } from '../lib/freeCurve';
import { FreeCurveEditor } from './controlPanelGlobalDisplayGpgpuForcesCore';
import { Slider, Toggle } from './controlPanelParts';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { SectionTitle } from './controlPanelPlayTabShared';

// Point cache (Phase BZ): a numbered binary-PLY sequence plus a
// v2 manifest, imported as an animated attribute point cloud.
// Playback follows the shared sequence clock (design A) — the
// transport is the sequence's own Play / Stop; this section is
// the import port plus the three config switches.
export const PointCacheSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  isPublicLibrary: boolean;
}> = ({ config, updateConfig, isPublicLibrary }) => {
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const t = useT();
  const cache = usePointCache();
  const status = usePointCacheStatus();
  const playback = usePointCachePlaybackState();
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = new Map<string, ArrayBuffer>();
    for (const file of Array.from(fileList)) {
      files.set(file.name, await file.arrayBuffer());
    }
    const result = loadPointCacheFromFiles(files);
    if (result.ok) {
      const manifestFile = [...files.keys()].find((n) => n.toLowerCase().endsWith('.json')) ?? 'manifest.json';
      setPointCache(result.cache, manifestFile);
    } else {
      setPointCacheError(result.error);
    }
  };

  const frameTotal = cache?.manifest.frameCount ?? (config.pointCacheBundledSample ? 48 : 0);
  // Retimer (stage 3 S2): validate the configured range
  // against the current source so an invalid range shows
  // its refusal reason here (the driver falls back to the
  // un-retimed mapping while it is invalid).
  const retimerCheck = resolveCacheRetimerFromConfig(config, frameTotal);

  return (
    <section>
      <SectionTitle icon={<Film size={12} />}>{t('play.tools.pointCacheTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.tools.pointCacheDescription', { maxPoints: POINT_CACHE_MAX_POINTS.toLocaleString(), maxFrames: POINT_CACHE_MAX_FRAMES })}
      </p>
      <Toggle
        label={t('play.tools.pointCachePlaybackLabel')}
        value={config.pointCacheEnabled}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => write('pointCacheEnabled', v)}
      />
      <Toggle
        label={t('play.tools.pointCacheLoopLabel')}
        value={config.pointCacheLoop}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => write('pointCacheLoop', v)}
      />
      <Toggle
        label={t('play.tools.pointCacheBundledSampleLabel')}
        value={config.pointCacheBundledSample}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => write('pointCacheBundledSample', v)}
      />
      <Toggle
        label={t('play.tools.pointCacheRetimerLabel')}
        value={config.pointCacheRetimerEnabled}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => write('pointCacheRetimerEnabled', v)}
      />
      <p className="text-[11px] leading-relaxed text-white/45 mb-4 -mt-2">
        {t('play.tools.pointCacheRetimerDescription')}
      </p>
      {config.pointCacheRetimerEnabled && (
        <>
          <Slider
            label={t('play.tools.pointCacheRetimerRateLabel')}
            value={config.pointCacheRetimerRate}
            min={0.1}
            max={4}
            step={0.05}
            onChange={(v) => write('pointCacheRetimerRate', v)}
          />
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <label className="flex items-center gap-1 text-[10px] text-white/50">
              {t('play.tools.retimerStartFrame')}
              <input type="number" min={0} step={1} value={config.pointCacheRetimerStartFrame}
                onChange={(event) => write('pointCacheRetimerStartFrame', Number(event.target.value))}
                className="w-20 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
            </label>
            <label className="flex items-center gap-1 text-[10px] text-white/50">
              {t('play.tools.retimerEndFrame')}
              <input type="number" min={-1} step={1} value={config.pointCacheRetimerEndFrame}
                onChange={(event) => write('pointCacheRetimerEndFrame', Number(event.target.value))}
                className="w-20 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
            </label>
          </div>
          <Toggle
            label={t('play.tools.pointCacheRetimerReverseLabel')}
            value={config.pointCacheRetimerReverse}
            options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
            onChange={(v) => write('pointCacheRetimerReverse', v)}
          />
          <Toggle
            label={t('play.tools.pointCacheRetimerInterpolationLabel')}
            value={config.pointCacheRetimerInterpolation}
            options={[
              { label: t('play.tools.pointCacheRetimerInterpolationInherit'), val: 'inherit' as const },
              { label: 'Linear', val: 'linear' as const },
              { label: 'Nearest', val: 'nearest' as const },
            ]}
            onChange={(v) => write('pointCacheRetimerInterpolation', v)}
          />
          <Toggle
            label={t('play.tools.pointCacheRetimerSpeedCurveLabel')}
            value={config.pointCacheRetimerSpeedCurveEnabled}
            options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
            onChange={(v) => write('pointCacheRetimerSpeedCurveEnabled', v)}
          />
          {config.pointCacheRetimerSpeedCurveEnabled && (
            <>
              <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('play.tools.pointCacheSpeedCurveHeading')}</div>
              <FreeCurveEditor
                points={normalizeFreeCurvePoints(config.pointCacheRetimerSpeedCurvePoints)}
                onChange={(points) => write('pointCacheRetimerSpeedCurvePoints', flattenFreeCurvePoints(points))}
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('play.tools.pointCacheSpeedCurveNote')}
              </div>
            </>
          )}
          {frameTotal > 0 && !retimerCheck.ok && (
            <p className="text-[11px] text-red-300/90 mb-3">
              {t('play.tools.pointCacheRetimerError', { error: retimerCheck.error })}
            </p>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button
          onClick={() => fileRef.current?.click()}
          disabled={isPublicLibrary}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
        >
          {t('play.tools.pointCacheChooseFiles')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,.ply"
          multiple
          className="hidden"
          onChange={(event) => {
            void handleFiles(event.target.files);
            event.target.value = '';
          }}
        />
        {cache && (
          <button
            onClick={() => setPointCache(null)}
            disabled={isPublicLibrary}
            className="px-3 py-2 rounded-full text-[10px] uppercase tracking-widest text-white/35 hover:text-white/80 disabled:opacity-30"
          >
            {t('play.tools.pointCacheClear')}
          </button>
        )}
      </div>
      {status.kind === 'error' && (
        <p className="text-[11px] text-red-300/90">{t('play.tools.loadFailed', { message: status.message })}</p>
      )}
      {status.kind === 'ready' && (
        <p className="text-[11px] text-white/55">
          {t('play.tools.pointCacheStatusLine', { name: status.bundled ? t('play.tools.bundledSample') : status.sourceName, count: status.count.toLocaleString(), frameCount: status.frameCount, fps: status.fps })}
        </p>
      )}
      {status.kind === 'empty' && config.pointCacheBundledSample && (
        <p className="text-[11px] text-white/55">{t('play.tools.pointCacheBundledSource')}</p>
      )}
      {status.kind === 'empty' && !config.pointCacheBundledSample && (
        <p className="text-[11px] text-white/35">{t('play.tools.pointCacheEmpty')}</p>
      )}
      {config.pointCacheEnabled && (cache || config.pointCacheBundledSample) && (
        <p className="text-[11px] text-white/55 mt-1">
          {playback.suspended
            ? t('play.tools.pointCacheSuspended')
            : playback.running
              ? t('play.tools.pointCachePlaying', { frame: playback.frameFloat.toFixed(1), total: frameTotal })
              : t('play.tools.pointCacheStopped', { frame: playback.frameFloat.toFixed(1), total: frameTotal })}
        </p>
      )}
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.publicBuildUnavailable')}</p>}
    </section>
  );
};
