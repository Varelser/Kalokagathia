/**
 * Texture Pack — the settings page's 環境 B13 pane body.
 *
 * UI-RELOC-6 (2026-12-21): moved here from the Play (Home) tab
 * (formerly TexturePackSection in controlPanelPlayTabTools.tsx)
 * under the approved Home→Settings relocation (杉承認; the stage-5
 * "no panel section is removed by this page" design was changed for
 * this section). The component bodies — the monochrome texture
 * tiles generated from lib/texturePack (the cloud-noise tile follows
 * the textureNoise* config parameters), the layer 2 / 3 apply
 * through getDataSourceUpdates, and the noise parameter editors
 * — are unchanged from the Play tab form: same strings
 * (play.tools.*), same config writes through updateConfig.
 */
import React from 'react';
import { Grid3x3 } from 'lucide-react';
import type { ParticleConfig } from '../types';
import { useT } from '../lib/i18n';
import { getDataSourceUpdates } from '../lib/dataSource';
import { TEXTURE_DEFINITIONS, TEXTURE_MAP_SIZE, generateTextureMap, getTextureDefinition, type NoiseTextureKind } from '../lib/texturePack';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { SectionTitle } from './controlPanelPlayTabShared';

export const TextureThumb: React.FC<{ map: number[] }> = ({ map }) => {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(TEXTURE_MAP_SIZE, TEXTURE_MAP_SIZE);
    for (let i = 0; i < TEXTURE_MAP_SIZE * TEXTURE_MAP_SIZE; i++) {
      const gray = Math.round(Math.min(1, Math.max(0, map[i] ?? 0)) * 255);
      image.data[i * 4] = gray;
      image.data[i * 4 + 1] = gray;
      image.data[i * 4 + 2] = gray;
      image.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  }, [map]);
  return (
    <canvas
      ref={canvasRef}
      width={TEXTURE_MAP_SIZE}
      height={TEXTURE_MAP_SIZE}
      className="w-full aspect-square rounded bg-black border border-white/10"
      style={{ imageRendering: 'pixelated' }}
    />
  );
};

export const TexturePackSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  isPublicLibrary: boolean;
}> = ({ config, updateConfig, isPublicLibrary }) => {
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const t = useT();
  const [layer, setLayer] = React.useState<2 | 3>(2);
  const [applied, setApplied] = React.useState('');
  // Phase AD: the cloud-noise tile is generated from the config
  // parameters (kind / period / octaves); every other tile is a
  // fixed pattern. The defaults reproduce the pre-AD noise map
  // bit-for-bit.
  const noiseParams = React.useMemo(
    () => ({ kind: config.textureNoiseKind, period: config.textureNoisePeriod, octaves: config.textureNoiseOctaves, seed: config.textureNoiseSeed }),
    [config.textureNoiseKind, config.textureNoisePeriod, config.textureNoiseOctaves, config.textureNoiseSeed],
  );
  const maps = React.useMemo(
    () => TEXTURE_DEFINITIONS.map((definition) => ({ definition, map: generateTextureMap(definition.id, noiseParams) })),
    [noiseParams],
  );

  const applyTexture = (id: string, map: number[]) => {
    getDataSourceUpdates(layer, map).forEach(([key, value]) => write(key, value));
    const definition = getTextureDefinition(id);
    setApplied(t('play.tools.textureApplied', { label: definition?.label ?? id, layer }));
  };

  return (
    <section>
      <SectionTitle icon={<Grid3x3 size={12} />}>{t('play.tools.texturePackTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.tools.texturePackDescription')}
      </p>
      <div className="flex items-center gap-2 mb-3">
        <select
          value={layer}
          onChange={(event) => setLayer(Number(event.target.value) as 2 | 3)}
          className="bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40"
        >
          <option value={2} className="bg-neutral-900">{t('play.tools.applyToLayer2')}</option>
          <option value={3} className="bg-neutral-900">{t('play.tools.applyToLayer3')}</option>
        </select>
        {applied && <p className="text-[11px] text-white/55">{applied}</p>}
      </div>
      <div className="mb-3 rounded border border-white/10 bg-black/20 p-2">
        <div className="mb-2 text-[9px] uppercase tracking-widest text-white/40">{t('play.tools.textureNoiseParamsHeading')}</div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={config.textureNoiseKind}
            onChange={(event) => write('textureNoiseKind', event.target.value as NoiseTextureKind)}
            disabled={isPublicLibrary}
            className="bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
          >
            <option value="value" className="bg-neutral-900">{t('play.tools.textureNoiseValue')}</option>
            <option value="ridge" className="bg-neutral-900">{t('play.tools.textureNoiseRidge')}</option>
            <option value="turbulence" className="bg-neutral-900">{t('play.tools.textureNoiseTurbulence')}</option>
          </select>
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.textureNoisePeriod')}
            <input
              type="number"
              min={1}
              max={16}
              step={1}
              value={config.textureNoisePeriod}
              disabled={isPublicLibrary}
              onChange={(event) => write('textureNoisePeriod', Number(event.target.value))}
              className="w-14 bg-white/5 border border-white/10 rounded px-1.5 py-1 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            />
          </label>
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.textureNoiseOctaves')}
            <input
              type="number"
              min={1}
              max={5}
              step={1}
              value={config.textureNoiseOctaves}
              disabled={isPublicLibrary}
              onChange={(event) => write('textureNoiseOctaves', Number(event.target.value))}
              className="w-14 bg-white/5 border border-white/10 rounded px-1.5 py-1 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            />
          </label>
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.textureNoiseSeed')}
            <input
              type="number"
              min={0}
              max={999}
              step={1}
              value={config.textureNoiseSeed}
              disabled={isPublicLibrary}
              onChange={(event) => write('textureNoiseSeed', Number(event.target.value))}
              className="w-14 bg-white/5 border border-white/10 rounded px-1.5 py-1 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            />
          </label>
        </div>
        <p className="mt-1 text-[10px] text-white/35">{t('play.tools.textureNoiseNote')}</p>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {maps.map(({ definition, map }) => (
          <button
            key={definition.id}
            onClick={() => applyTexture(definition.id, map)}
            disabled={isPublicLibrary}
            title={definition.description}
            className="group text-left disabled:opacity-40"
          >
            <TextureThumb map={map} />
            <span className="block mt-1 text-[10px] text-white/60 group-hover:text-white transition-colors">
              {definition.label}
            </span>
          </button>
        ))}
      </div>
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-2">{t('play.tools.publicBuildUnavailable')}</p>}
      <p className="text-[10px] text-white/30 mt-2">
        {t('play.tools.dataCurrentSource', { layer, source: layer === 2 ? config.layer2Source : config.layer3Source, mapNote: (layer === 2 ? config.layer2MediaLumaMap : config.layer3MediaLumaMap).length > 0 ? t('play.tools.textureMapPresent') : '' })}
      </p>
    </section>
  );
};
