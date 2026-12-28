import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { FFT_SIZES } from '../lib/gpgpuFft';
import { oceanActive, resolveOceanParams } from '../lib/gpgpuOcean';
import { resolveOceanModifierParams } from '../lib/gpgpuOceanModifier';

/** Ocean generator (ocean unit, stage 1): the panel row
 *  for the sea-surface field in the field system — the
 *  enable switch and the spectrum's authored parameters
 *  (wind, wave height, grid and extent). The field itself
 *  is generated through the FFT shared component
 *  (lib/gpgpuOcean.ts); the surface's own rendering is a
 *  later stage of the draw system. */
export function OceanRow({ config, updateConfig }: GlobalDisplayEffectsSharedProps) {
  const active = oceanActive(config);
  const params = resolveOceanParams(config);
  const modParams = resolveOceanModifierParams(config);
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] text-white/70">Ocean（海面の場）</span>
        <button
          type="button"
          onClick={() => updateConfig('gpgpuOceanEnabled', !active)}
          className="rounded border border-white/15 px-2 py-0.5 text-[9px] text-white/60 hover:bg-white/10"
        >
          {active ? 'オフにする' : 'オンにする'}
        </button>
      </div>
      <div className="mt-0.5 text-[9px] leading-relaxed text-white/40">
        {active
          ? `Phillips スペクトル／格子 ${params.size}／広がり ${params.extent}。変位の場は FFT 共有部品で生成され、粒子への接続（浮力・表面の流れ）の標本化の口を持ちます。海面そのものの表示は描画系統の別の段です。`
          : '未使用 — 海面の場は立っていません。'}
      </div>
      {active && (
        <div className="mt-2 space-y-1">
          <div className="flex items-center justify-between gap-2 text-[9px] text-white/50">
            <span>風速 Wind Speed</span>
            <input
              type="number" min={0.1} max={60} step={0.5} value={config.gpgpuOceanWindSpeed}
              onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateConfig('gpgpuOceanWindSpeed', v); }}
              className="w-16 rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[9px] text-white/50">
            <span>風向 Wind Direction（度）</span>
            <input
              type="number" min={0} max={359} step={5} value={config.gpgpuOceanWindDirection}
              onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateConfig('gpgpuOceanWindDirection', v); }}
              className="w-16 rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[9px] text-white/50">
            <span>波高 Wave Height（場の標準偏差）</span>
            <input
              type="number" min={0} max={10} step={0.05} value={config.gpgpuOceanWaveHeight}
              onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateConfig('gpgpuOceanWaveHeight', v); }}
              className="w-16 rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[9px] text-white/50">
            <span>格子 Grid Size</span>
            <select
              value={config.gpgpuOceanGridSize}
              onChange={(e) => updateConfig('gpgpuOceanGridSize', Number(e.target.value))}
              className="rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
            >
              {FFT_SIZES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-between gap-2 text-[9px] text-white/50">
            <span>広がり Extent（ワールド単位）</span>
            <input
              type="number" min={1} max={1000} step={1} value={config.gpgpuOceanExtent}
              onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateConfig('gpgpuOceanExtent', v); }}
              className="w-16 rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
            />
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[10px] text-white/70">モディファイア Modifier（水平変位の著述）</span>
            <button
              type="button"
              onClick={() => updateConfig('gpgpuOceanModifierEnabled', !modParams.enabled)}
              className="rounded border border-white/15 px-2 py-0.5 text-[9px] text-white/60 hover:bg-white/10"
            >
              {modParams.enabled ? 'オフにする' : 'オンにする'}
            </button>
          </div>
          <div className="text-[9px] leading-relaxed text-white/40">
            {modParams.enabled
              ? '海面の場へ水平変位（尖り）を重ねます。表示メッシュと粒子の両方へ同じ変位が掛かります。'
              : '未使用 — 海面は場のまま表示・供給されます。'}
          </div>
          {modParams.enabled && (
            <>
              <div className="flex items-center justify-between gap-2 text-[9px] text-white/50">
                <span>尖り Choppiness（水平変位の強さ）</span>
                <input
                  type="number" min={0} max={4} step={0.1} value={config.gpgpuOceanChop}
                  onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateConfig('gpgpuOceanChop', v); }}
                  className="w-16 rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[9px] text-white/50">
                <span>時刻の倍率 Time Scale</span>
                <input
                  type="number" min={0} max={4} step={0.1} value={config.gpgpuOceanTimeScale}
                  onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateConfig('gpgpuOceanTimeScale', v); }}
                  className="w-16 rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
                />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
