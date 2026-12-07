import React from 'react';

import { Slider, Toggle } from './controlPanelParts';
import { SAMPLE_SVG_STAR, sampleSvgPointCloud } from '../lib/svgMorph';
import { SAMPLE_OBJ_SPHERE, SAMPLE_OBJ_TORUS_KNOT, parseObjGeometry, isObjClosedMesh } from '../lib/objMorph';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { useT } from '../lib/i18n';

export const MorphSvgImportBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const source = config.gpgpuMorphSvgSource;
  const cloud = React.useMemo(() => (source ? sampleSvgPointCloud(source) : null), [source]);
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    updateConfig('gpgpuMorphSvgSource', text.slice(0, 200_000));
  };
  return (
    <div className="mb-3 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-2 flex flex-wrap gap-2">
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
          {t('global.gpgpuForcesImportBlocks.svgOpenFile')}
          <input
            type="file"
            accept=".svg,image/svg+xml,text/plain"
            className="hidden"
            onChange={(event) => {
              void handleFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
        <button
          onClick={() => updateConfig('gpgpuMorphSvgSource', SAMPLE_SVG_STAR)}
          className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
        >
          {t('global.gpgpuForcesImportBlocks.svgSampleStar')}
        </button>
        {source && (
          <button
            onClick={() => updateConfig('gpgpuMorphSvgSource', '')}
            className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
          >
            {t('global.gpgpuForcesImportBlocks.clear')}
          </button>
        )}
      </div>
      <textarea
        value={source}
        onChange={(event) => updateConfig('gpgpuMorphSvgSource', event.target.value.slice(0, 200_000))}
        spellCheck={false}
        rows={4}
        className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
        placeholder={t('global.gpgpuForcesImportBlocks.svgPlaceholder')}
      />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {source
          ? cloud
            ? t('global.gpgpuForcesImportBlocks.svgSampled', { count: cloud.length / 2 })
            : t('global.gpgpuForcesImportBlocks.svgNoShape')
          : t('global.gpgpuForcesImportBlocks.svgIntro')}
      </div>
    </div>
  );
};

/**
 * OBJ import controls for the morph 'obj' target (Phase J). Like the
 * SVG source, the OBJ source text is stored in the config itself
 * (gpgpuMorphObjSource), so it survives reloads with the project and
 * travels with presets. The surface cloud is re-sampled from the
 * source at bake time; the status line below runs the same parser so
 * what it reports is what the bake will use. When the source is empty
 * or unusable the bake falls back to a sphere shell — the status line
 * states that explicitly instead of failing silently.
 */

export const MorphObjImportBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const source = config.gpgpuMorphObjSource;
  const geometry = React.useMemo(() => (source ? parseObjGeometry(source) : null), [source]);
  const sampleMode = config.gpgpuMorphObjSampleMode;
  // Volume needs a closed mesh to define an interior; the sampler
  // falls back to surface otherwise, and this block says so up front
  // (same verdict function the sampler itself uses).
  const volumeFallsBack = sampleMode === 'volume' && geometry !== null && !isObjClosedMesh(geometry);
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    updateConfig('gpgpuMorphObjSource', text.slice(0, 200_000));
  };
  return (
    <div className="mb-3 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-2 flex flex-wrap gap-2">
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
          {t('global.gpgpuForcesImportBlocks.objOpenFile')}
          <input
            type="file"
            accept=".obj,text/plain"
            className="hidden"
            onChange={(event) => {
              void handleFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
        <button
          onClick={() => updateConfig('gpgpuMorphObjSource', SAMPLE_OBJ_SPHERE)}
          className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
        >
          {t('global.gpgpuForcesImportBlocks.objSampleSphere')}
        </button>
        <button
          onClick={() => updateConfig('gpgpuMorphObjSource', SAMPLE_OBJ_TORUS_KNOT)}
          className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
        >
          {t('global.gpgpuForcesImportBlocks.objSampleKnot')}
        </button>
        {source && (
          <button
            onClick={() => updateConfig('gpgpuMorphObjSource', '')}
            className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
          >
            {t('global.gpgpuForcesImportBlocks.clear')}
          </button>
        )}
      </div>
      <textarea
        value={source}
        onChange={(event) => updateConfig('gpgpuMorphObjSource', event.target.value.slice(0, 200_000))}
        spellCheck={false}
        rows={4}
        className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
        placeholder={t('global.gpgpuForcesImportBlocks.objPlaceholder')}
      />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {source
          ? geometry
            ? t('global.gpgpuForcesImportBlocks.objRead', { vertexCount: geometry.vertexCount, faceCount: geometry.faceCount, triangleCount: geometry.triangleCount })
            : t('global.gpgpuForcesImportBlocks.objNoGeometry')
          : t('global.gpgpuForcesImportBlocks.objIntro')}
      </div>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesImportBlocks.sampleModeHeading')}</div>
      <select
        value={sampleMode}
        onChange={(e) => updateConfig('gpgpuMorphObjSampleMode', e.target.value as typeof config.gpgpuMorphObjSampleMode)}
        className="mb-2 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
      >
        <option value="surface">{t('global.gpgpuForcesImportBlocks.sampleSurface')}</option>
        <option value="vertices">{t('global.gpgpuForcesImportBlocks.sampleVertices')}</option>
        <option value="volume">{t('global.gpgpuForcesImportBlocks.sampleVolume')}</option>
      </select>
      <Slider label={t('global.gpgpuForcesImportBlocks.normalSpeed')} value={config.gpgpuMorphObjNormalSpeed} min={0} max={80} step={1} onChange={(v) => updateConfig('gpgpuMorphObjNormalSpeed', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {sampleMode === 'vertices'
          ? t('global.gpgpuForcesImportBlocks.sampleVerticesNote')
          : sampleMode === 'volume'
            ? volumeFallsBack
              ? t('global.gpgpuForcesImportBlocks.sampleVolumeFallback')
              : t('global.gpgpuForcesImportBlocks.sampleVolumeNote')
            : t('global.gpgpuForcesImportBlocks.sampleSurfaceNote')}
        {' '}{t('global.gpgpuForcesImportBlocks.normalSpeedNote')}
      </div>
    </div>
  );
};

/**
 * Dedicated terrain texture image controls (Phase V). Same
 * placement manners as the sprite image block: the picked image is
 * downscaled to <=256px and stored in the config as a data URL
 * (gpgpuTerrainTextureImage), so it persists with presets. While a
 * dedicated image is set it takes precedence over the Horizon
 * background image; while it is empty the background image is used
 * exactly as before Phase V — the status line says which source is
 * live instead of switching silently.
 */

export const TerrainTextureImageBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const source = config.gpgpuTerrainTextureImage;
  const fallback = config.backgroundImageSource;
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('image load failed'));
        el.src = url;
      });
      const scale = Math.min(1, 256 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
      canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      updateConfig('gpgpuTerrainTextureImage', canvas.toDataURL('image/png'));
    } catch {
      // Unreadable file: keep the previous source untouched.
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  return (
    <div className="mb-3 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesImportBlocks.terrainHeading')}</div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
          {t('global.gpgpuForcesImportBlocks.openImage')}
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(event) => {
              void handleFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
        {source && (
          <>
            <img src={source} alt="" className="h-8 w-8 rounded border border-white/20 object-cover" />
            <button
              onClick={() => updateConfig('gpgpuTerrainTextureImage', '')}
              className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
            >
              {t('global.gpgpuForcesImportBlocks.clear')}
            </button>
          </>
        )}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {source
          ? t('global.gpgpuForcesImportBlocks.terrainSet')
          : fallback
            ? t('global.gpgpuForcesImportBlocks.terrainFallbackBg')
            : t('global.gpgpuForcesImportBlocks.terrainNone')}
      </div>
    </div>
  );
};

/**
 * OBJ Mesh controls (Phase V): the polygon face of the imported
 * OBJ. The data source is the morph import's gpgpuMorphObjSource —
 * shared, never duplicated — so this block carries only the mesh
 * system's own keys. With no usable source the scene component
 * draws nothing; the status line here says so explicitly, using
 * the same parser verdict as the renderer.
 */

export const ObjMeshBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const source = config.gpgpuMorphObjSource;
  const geometry = React.useMemo(() => (source ? parseObjGeometry(source) : null), [source]);
  const enabled = config.gpgpuObjMeshEnabled;
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesImportBlocks.objMeshToggle')} value={enabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuObjMeshEnabled', v)} />
      {enabled && (
        <>
          {!geometry && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpuForcesImportBlocks.objMeshNoGeometry')}
            </div>
          )}
          {geometry && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpuForcesImportBlocks.objMeshDraws', { vertexCount: geometry.vertexCount, triangleCount: geometry.triangleCount })}
            </div>
          )}
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesImportBlocks.displayHeading')}</div>
          <Toggle label="Display" value={config.gpgpuObjMeshDisplay} options={[{ label: 'Wireframe', val: 'wireframe' as const }, { label: 'Solid', val: 'solid' as const }]} onChange={(v) => updateConfig('gpgpuObjMeshDisplay', v)} />
          <Slider label={t('global.gpgpuForcesImportBlocks.repeat')} value={config.gpgpuObjMeshRepeat} min={1} max={64} step={1} onChange={(v) => updateConfig('gpgpuObjMeshRepeat', Math.round(v))} />
          <Toggle label={t('global.gpgpuForcesImportBlocks.repeatMode')} value={config.gpgpuObjMeshRepeatMode} options={[{ label: 'Grid', val: 'grid' as const }, { label: 'Radial', val: 'radial' as const }]} onChange={(v) => updateConfig('gpgpuObjMeshRepeatMode', v)} />
          <Slider label={t('global.gpgpuForcesImportBlocks.repeatRotation')} value={config.gpgpuObjMeshRepeatRotation} min={-180} max={180} step={5} onChange={(v) => updateConfig('gpgpuObjMeshRepeatRotation', v)} />
          <Slider label={t('global.gpgpuForcesImportBlocks.repeatScaleStep')} value={config.gpgpuObjMeshRepeatScaleStep} min={0.5} max={1.5} step={0.05} onChange={(v) => updateConfig('gpgpuObjMeshRepeatScaleStep', v)} />
          <Toggle label={t('global.gpgpuForcesImportBlocks.deform')} value={config.gpgpuObjMeshDeformMode} options={[{ label: 'Off', val: 'off' as const }, { label: t('global.gpgpuForcesImportBlocks.deformWave'), val: 'wave' as const }, { label: t('global.gpgpuForcesImportBlocks.deformTwist'), val: 'twist' as const }, { label: t('global.gpgpuForcesImportBlocks.deformBend'), val: 'bend' as const }]} onChange={(v) => updateConfig('gpgpuObjMeshDeformMode', v)} />
          {config.gpgpuObjMeshDeformMode !== 'off' && (
            <>
              <Slider label={t('global.gpgpuForcesImportBlocks.deformAmount')} value={config.gpgpuObjMeshDeformAmount} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuObjMeshDeformAmount', v)} />
              <Slider label={t('global.gpgpuForcesImportBlocks.deformFrequency')} value={config.gpgpuObjMeshDeformFrequency} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuObjMeshDeformFrequency', v)} />
              <Slider label={t('global.gpgpuForcesImportBlocks.deformSpeed')} value={config.gpgpuObjMeshDeformSpeed} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuObjMeshDeformSpeed', v)} />
            </>
          )}
          <Slider label={t('global.gpgpuForcesImportBlocks.scale')} value={config.gpgpuObjMeshScale} min={0.25} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuObjMeshScale', v)} />
          <Slider label="Position X" value={config.gpgpuObjMeshPosX} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuObjMeshPosX', v)} />
          <Slider label="Position Y" value={config.gpgpuObjMeshPosY} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuObjMeshPosY', v)} />
          <Slider label="Position Z" value={config.gpgpuObjMeshPosZ} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuObjMeshPosZ', v)} />
          <Slider label={t('global.gpgpuForcesImportBlocks.rotationY')} value={config.gpgpuObjMeshRotY} min={-180} max={180} step={5} onChange={(v) => updateConfig('gpgpuObjMeshRotY', v)} />
          <Slider label={t('global.gpgpuForcesImportBlocks.opacity')} value={config.gpgpuObjMeshOpacity} min={0.05} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuObjMeshOpacity', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesImportBlocks.objMeshNote')}
          </div>
        </>
      )}
    </div>
  );
};
