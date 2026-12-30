import React from 'react';

import { Slider, Toggle } from './controlPanelParts';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { useT } from '../lib/i18n';
import { STREAKLET_COUNT_MAX, STREAKLET_SEED_MAX, STREAKLET_SIZE_MAX, isPointFamilyGeomMode } from '../lib/gpgpuParticleType';
import { OBJ_GEOM_TRIANGLE_BUDGET, describeObjGeomSource } from '../lib/objMesh';
import { downscaledDataUrl, loadPickedImage } from './controlPanelGlobalDisplayGpgpuForcesMapBlocks';

/** Opacity map row (WP27): a plain image pick for the
 *  geometry opacity map — file to a downscaled data URL,
 *  preview, clear. (The derived-source buttons of the
 *  layer MapSourceBlock do not belong to this channel.) */
const OpacityMapRow: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const source = config.gpgpuOpacityMapSource;
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const img = await loadPickedImage(file);
      const url = downscaledDataUrl(img, 256);
      if (url) updateConfig('gpgpuOpacityMapSource', url);
    } catch {
      // Unreadable file: keep the previous source untouched.
    }
  };
  return (
    <div className="mb-2 mt-2 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-1 text-[9px] font-bold uppercase tracking-widest text-white/50">{t('global.gpgpuAdvancedRender.opacityMapHeading')}</div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
          {t('global.gpgpuAdvancedRender.openImage')}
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
              onClick={() => updateConfig('gpgpuOpacityMapSource', '')}
              className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
            >
              {t('global.gpgpuAdvancedRender.clear')}
            </button>
          </>
        )}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuAdvancedRender.opacityMapNote')}
      </div>
    </div>
  );
};

export const GlobalDisplayGpgpuAdvancedRenderSection: React.FC<GlobalDisplayEffectsSharedProps> = ({
  config,
  updateConfig,
}) => {
  const t = useT();
  return (
  <>
    {/* Instanced Geometry */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle
        label="Geometry Mode"
        value={config.gpgpuGeomMode}
        options={[{ label: 'Point', val: 'point' }, { label: 'Cube', val: 'cube' }, { label: 'Tetra', val: 'tetra' }, { label: 'Octa', val: 'octa' }, { label: 'Icosa', val: 'icosa' }, { label: 'Torus', val: 'torus' }, { label: 'Cone', val: 'cone' }, { label: 'OBJ', val: 'obj' }, { label: 'Textured Polygon', val: 'quad' }, { label: 'Streaklet', val: 'streaklet' }]}
        onChange={(v) => updateConfig('gpgpuGeomMode', v)}
      />
      {config.gpgpuGeomMode === 'streaklet' && (
        <>
          <Slider label="Streaklet Count" value={config.gpgpuStreakletCount} min={0} max={STREAKLET_COUNT_MAX} step={1} onChange={(v) => updateConfig('gpgpuStreakletCount', Math.round(v))} />
          <Slider label="Streaklet Size" value={config.gpgpuStreakletSize} min={0} max={STREAKLET_SIZE_MAX} step={0.1} onChange={(v) => updateConfig('gpgpuStreakletSize', v)} />
          <Slider label="Streaklet Seed" value={config.gpgpuStreakletSeed} min={0} max={STREAKLET_SEED_MAX} step={1} onChange={(v) => updateConfig('gpgpuStreakletSeed', Math.round(v))} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuAdvancedRender.streakletNote')}
          </div>
        </>
      )}
      {config.gpgpuGeomMode === 'quad' && (
        <SpriteImageBlock config={config} updateConfig={updateConfig} plate />
      )}
      {isPointFamilyGeomMode(config.gpgpuGeomMode) && (
        <>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Point Shape</div>
          <select
            value={config.gpgpuPointShape}
            onChange={(e) => updateConfig('gpgpuPointShape', e.target.value as typeof config.gpgpuPointShape)}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="soft">{t('global.gpgpuAdvancedRender.pointShapeSoft')}</option>
            <option value="sphere">Sphere</option>
            <option value="ring">Ring</option>
            <option value="star">Star</option>
            <option value="hexagon">Hexagon</option>
            <option value="diamond">Diamond</option>
            <option value="flare">Flare</option>
            <option value="cloud">Cloud</option>
            <option value="bokeh">Bokeh</option>
            <option value="crosshair">Crosshair</option>
            <option value="iris">Iris</option>
            <option value="lightning">Lightning</option>
          </select>
          <SpriteImageBlock config={config} updateConfig={updateConfig} />
        </>
      )}
      {config.gpgpuGeomMode === 'obj' && (
        <ObjGeomSourceNote source={config.gpgpuMorphObjSource} />
      )}
      {!isPointFamilyGeomMode(config.gpgpuGeomMode) && (
        <>
          <Slider label="Geom Scale" value={config.gpgpuGeomScale} min={0.1} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuGeomScale', v)} />
          <Toggle label="Velocity Align" value={config.gpgpuGeomVelocityAlign} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGeomVelocityAlign', v)} />
          <Slider label="Env Reflect (Crystal)" value={config.gpgpuGeomEnvReflect} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGeomEnvReflect', v)} />
          <Slider label={t('global.gpgpuAdvancedRender.iblIntensity')} value={config.gpgpuGeomIblIntensity} min={0} max={2} step={0.01} onChange={(v) => updateConfig('gpgpuGeomIblIntensity', v)} />
          <Slider label={t('global.gpgpuAdvancedRender.geomMetalness')} value={config.gpgpuGeomMetalness} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGeomMetalness', v)} />
          <Slider label={t('global.gpgpuAdvancedRender.geomRoughness')} value={config.gpgpuGeomRoughness} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGeomRoughness', v)} />
          <Slider label={t('global.gpgpuAdvancedRender.geomOpacity')} value={config.gpgpuGeomOpacity} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGeomOpacity', v)} />
          <OpacityMapRow config={config} updateConfig={updateConfig} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuAdvancedRender.geomEnvNote')}
          </div>
          <Slider label="Spin Speed" value={config.gpgpuGeomSpinSpeed} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuGeomSpinSpeed', v)} />
          <Slider label={t('global.gpgpuAdvancedRender.spinRandom')} value={config.gpgpuGeomSpinRandom} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGeomSpinRandom', v)} />
          <Slider label="Mesh Stretch" value={config.gpgpuGeomStretch} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuGeomStretch', v)} />
        </>
      )}
      <Slider label={t('global.gpgpuAdvancedRender.sceneEnvIntensity')} value={config.gpgpuSceneEnvIntensity} min={0} max={2} step={0.01} onChange={(v) => updateConfig('gpgpuSceneEnvIntensity', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuAdvancedRender.sceneEnvNote')}
      </div>
    </div>

    {/* Metaballs (Marching Cubes isosurface) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Metaballs (MC Surface)" value={config.gpgpuMetaballEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMetaballEnabled', v)} />
      {config.gpgpuMetaballEnabled && (
        <>
          <div className="mt-1 mb-2 text-[9px] text-white/40 leading-relaxed">
            Marching Cubes isosurface — nearby particles merge into a smooth blob mesh.
          </div>
          <Slider label="Resolution" value={config.gpgpuMetaballResolution} min={16} max={48} step={2} onChange={(v) => updateConfig('gpgpuMetaballResolution', Math.round(v))} />
          <Slider label="Blob Strength" value={config.gpgpuMetaballStrength} min={0.1} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuMetaballStrength', v)} />
          <Slider label="Iso Level" value={config.gpgpuMetaballIsoLevel} min={10} max={200} step={5} onChange={(v) => updateConfig('gpgpuMetaballIsoLevel', v)} />
          <Slider label="Decay (Subtract)" value={config.gpgpuMetaballSubtract} min={0} max={100} step={1} onChange={(v) => updateConfig('gpgpuMetaballSubtract', v)} />
          <Slider label="Opacity" value={config.gpgpuMetaballOpacity} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMetaballOpacity', v)} />
          <Slider label="Metalness" value={config.gpgpuMetaballMetalness} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMetaballMetalness', v)} />
          <Slider label="Roughness" value={config.gpgpuMetaballRoughness} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMetaballRoughness', v)} />
          <Slider label="Update Skip (Frames)" value={config.gpgpuMetaballUpdateSkip} min={1} max={10} step={1} onChange={(v) => updateConfig('gpgpuMetaballUpdateSkip', Math.round(v))} />
          <Slider label="Particle Limit" value={config.gpgpuMetaballParticleLimit} min={64} max={4096} step={64} onChange={(v) => updateConfig('gpgpuMetaballParticleLimit', v)} />
          <div className="mt-2 flex items-center gap-3">
            <label className="text-[10px] text-white/60 uppercase tracking-wider">Color</label>
            <input
              type="color"
              value={config.gpgpuMetaballColor}
              onChange={(e) => updateConfig('gpgpuMetaballColor', e.target.value)}
              className="w-8 h-6 rounded border border-white/20 bg-transparent cursor-pointer"
            />
          </div>
          <div className="mt-2">
            <Toggle label="Wireframe" value={config.gpgpuMetaballWireframe} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMetaballWireframe', v)} />
          </div>
        </>
      )}
    </div>

    {/* Volumetric Ray Marching */}

    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Volumetric (Ray March)" value={config.gpgpuVolumetricEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVolumetricEnabled', v)} />
      {config.gpgpuVolumetricEnabled && (
        <>
          <div className="mt-1 mb-2 text-[9px] text-white/40 leading-relaxed">
            Ray-marched sphere sprites — each particle rendered as a volumetric density cloud.
          </div>
          <Slider label="Radius" value={config.gpgpuVolumetricRadius} min={1} max={60} step={0.5} onChange={(v) => updateConfig('gpgpuVolumetricRadius', v)} />
          <Slider label="Density" value={config.gpgpuVolumetricDensity} min={0.1} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuVolumetricDensity', v)} />
          <Slider label="Opacity" value={config.gpgpuVolumetricOpacity} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuVolumetricOpacity', v)} />
          <Slider label="Steps (quality)" value={config.gpgpuVolumetricSteps} min={4} max={32} step={2} onChange={(v) => updateConfig('gpgpuVolumetricSteps', Math.round(v))} />
          <div className="mt-2 flex items-center gap-3">
            <label className="text-[10px] text-white/60 uppercase tracking-wider">Color</label>
            <input
              type="color"
              value={config.gpgpuVolumetricColor}
              onChange={(e) => updateConfig('gpgpuVolumetricColor', e.target.value)}
              className="w-8 h-6 rounded border border-white/20 bg-transparent cursor-pointer"
            />
          </div>
        </>
      )}
    </div>

    {/* Orientation Channel (Stage 4 S2) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuAdvancedRender.orientationChannel')} value={config.gpgpuOrientEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuOrientEnabled', v)} />
      {config.gpgpuOrientEnabled && (
        <>
          <div className="mt-1 mb-2 text-[9px] text-white/40 leading-relaxed">
            {t('global.gpgpuAdvancedRender.orientNote')}
          </div>
          <Toggle label={t('global.gpgpuAdvancedRender.orientMode')} value={config.gpgpuOrientMode} options={[{ label: t('global.gpgpuAdvancedRender.orientModeAxis'), val: 'axis' as const }, { label: t('global.gpgpuAdvancedRender.orientModeVelocity'), val: 'velocity' as const }]} onChange={(v) => updateConfig('gpgpuOrientMode', v)} />
          <Slider label={t('global.gpgpuAdvancedRender.orientSpeed')} value={config.gpgpuOrientSpeed} min={-12.57} max={12.57} step={0.05} onChange={(v) => updateConfig('gpgpuOrientSpeed', v)} />
          <Slider label={t('global.gpgpuAdvancedRender.orientRandom')} value={config.gpgpuOrientRandom} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuOrientRandom', v)} />
          <Slider label={t('global.gpgpuAdvancedRender.orientDamping')} value={config.gpgpuOrientDamping} min={0} max={10} step={0.05} onChange={(v) => updateConfig('gpgpuOrientDamping', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuAdvancedRender.orientAttrSlotHeading')}</div>
          <select
            value={String(config.gpgpuOrientSlot)}
            onChange={(e) => updateConfig('gpgpuOrientSlot', Number(e.target.value))}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="-1">{t('global.gpgpuAdvancedRender.orientSlotOff')}</option>
            <option value="0">Slot 1</option>
            <option value="1">Slot 2</option>
            <option value="2">Slot 3</option>
            <option value="3">Slot 4</option>
          </select>
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuAdvancedRender.orientSlotNote')}
          </div>
        </>
      )}
    </div>
  </>
  );
};

/**
 * OBJ geometry source note (Phase AO): the 'obj' geometry mode
 * reads the imported OBJ document (the same source the morph
 * system and the OBJ mesh display use). The note states which of
 * the four source states applies — including the octahedron
 * fallback cases — instead of letting the shape change silently.
 */
const ObjGeomSourceNote: React.FC<{ source: string }> = ({ source }) => {
  const t = useT();
  const info = React.useMemo(() => describeObjGeomSource(source), [source]);
  const text =
    info.state === 'empty'
      ? t('global.gpgpuAdvancedRender.objGeomEmpty')
      : info.state === 'invalid'
        ? t('global.gpgpuAdvancedRender.objGeomInvalid')
        : info.state === 'over-budget'
          ? t('global.gpgpuAdvancedRender.objGeomOverBudget', { triangleCount: info.triangleCount, budget: OBJ_GEOM_TRIANGLE_BUDGET })
          : t('global.gpgpuAdvancedRender.objGeomUsed', { triangleCount: info.triangleCount });
  return (
    <div className="mt-2 rounded border border-white/10 bg-white/5 p-2">
      <div className="text-[9px] leading-relaxed text-white/50">{text}</div>
    </div>
  );
};

/**
 * Sprite image controls (Phase U). Same placement manners as the
 * gradient image block: the picked image is downscaled to <=256px
 * and stored in the config as a data URL (gpgpuSpriteImage), so it
 * persists with presets / projects. PNG is used (not JPEG) so an
 * alpha channel survives — the sprite's shape is the image's
 * luminance times its alpha. While a sprite image is set it takes
 * priority over the Point Shape above; the status line says so
 * explicitly instead of switching silently.
 */
const SpriteImageBlock: React.FC<GlobalDisplayEffectsSharedProps & {
  /** Textured polygon: the same image key, without the sheet /
   *  rotation / shading controls, which act on sprites only. */
  plate?: boolean;
}> = ({ config, updateConfig, plate = false }) => {
  const t = useT();
  const source = config.gpgpuSpriteImage;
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
      updateConfig('gpgpuSpriteImage', canvas.toDataURL('image/png'));
    } catch {
      // Unreadable file: keep the previous source untouched.
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  return (
    <div className="mb-3 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuAdvancedRender.spriteImageHeading')}</div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
          {t('global.gpgpuAdvancedRender.openImage')}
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
              onClick={() => updateConfig('gpgpuSpriteImage', '')}
              className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
            >
              {t('global.gpgpuAdvancedRender.clear')}
            </button>
          </>
        )}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {plate
          ? t(source ? 'global.gpgpuAdvancedRender.plateImageSet' : 'global.gpgpuAdvancedRender.plateImageUnset')
          : t(source ? 'global.gpgpuAdvancedRender.spriteSet' : 'global.gpgpuAdvancedRender.spriteUnset')}
      </div>
      {!plate && source && (
        <div className="mt-2 border-t border-white/10 pt-2">
          <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuAdvancedRender.spriteSheetHeading')}</div>
          <Slider label="Sheet Columns" value={config.gpgpuSpriteSheetCols} min={1} max={16} step={1} onChange={(v) => updateConfig('gpgpuSpriteSheetCols', v)} />
          <Slider label="Sheet Rows" value={config.gpgpuSpriteSheetRows} min={1} max={16} step={1} onChange={(v) => updateConfig('gpgpuSpriteSheetRows', v)} />
          <Toggle
            label="Frame Drive"
            value={config.gpgpuSpriteFrameMode}
            options={[{ label: 'Age', val: 'age' }, { label: 'FPS', val: 'fps' }, { label: 'Random', val: 'random' }]}
            onChange={(v) => updateConfig('gpgpuSpriteFrameMode', v)}
          />
          {config.gpgpuSpriteFrameMode === 'fps' && (
            <Slider label="Frame FPS" value={config.gpgpuSpriteFrameFps} min={0.1} max={60} step={0.1} onChange={(v) => updateConfig('gpgpuSpriteFrameFps', v)} />
          )}
          <Toggle
            label="Loop"
            value={config.gpgpuSpriteLoop}
            options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
            onChange={(v) => updateConfig('gpgpuSpriteLoop', v)}
          />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuAdvancedRender.spriteSheetNote')}
          </div>
        </div>
      )}
      {!plate && (
        <>
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuAdvancedRender.spriteRotationHeading')}</div>
        <Slider label={t('global.gpgpuAdvancedRender.spriteRotInitial')} value={config.gpgpuSpriteRotInitial} min={-360} max={360} step={1} onChange={(v) => updateConfig('gpgpuSpriteRotInitial', v)} />
        <Slider label={t('global.gpgpuAdvancedRender.spriteRotSpeed')} value={config.gpgpuSpriteRotSpeed} min={-720} max={720} step={1} onChange={(v) => updateConfig('gpgpuSpriteRotSpeed', v)} />
        <Slider label={t('global.gpgpuAdvancedRender.spriteRotDamping')} value={config.gpgpuSpriteRotDamping} min={0} max={10} step={0.05} onChange={(v) => updateConfig('gpgpuSpriteRotDamping', v)} />
        <Slider label={t('global.gpgpuAdvancedRender.spriteRotRandom')} value={config.gpgpuSpriteRotRandom} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpriteRotRandom', v)} />
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuAdvancedRender.spriteRotNote')}
        </div>
      </div>
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuAdvancedRender.spriteShadeHeading')}</div>
        <Toggle label="Sprite Shading" value={config.gpgpuSpriteShadeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpriteShadeEnabled', v)} />
        {config.gpgpuSpriteShadeEnabled && (
          <>
            <Slider label={t('global.gpgpuAdvancedRender.spriteShadeStrength')} value={config.gpgpuSpriteShadeStrength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpriteShadeStrength', v)} />
            <Slider label={t('global.gpgpuAdvancedRender.spriteShadeLightX')} value={config.gpgpuSpriteShadeLightX} min={-1} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpriteShadeLightX', v)} />
            <Slider label={t('global.gpgpuAdvancedRender.spriteShadeLightY')} value={config.gpgpuSpriteShadeLightY} min={-1} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpriteShadeLightY', v)} />
          </>
        )}
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuAdvancedRender.spriteShadeNote')}
        </div>
      </div>
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuAdvancedRender.oitHeading')}</div>
        <Toggle label="OIT Enabled" value={config.gpgpuOitEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuOitEnabled', v)} />
        {config.gpgpuOitEnabled && (
          <Slider label={t('global.gpgpuAdvancedRender.oitWeightScale')} value={config.gpgpuOitWeightScale} min={0.1} max={10} step={0.05} onChange={(v) => updateConfig('gpgpuOitWeightScale', v)} />
        )}
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuAdvancedRender.oitNote')}
        </div>
      </div>
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuAdvancedRender.atlasHeading')}</div>
        <Toggle label="Point Cloud Atlas" value={config.gpgpuAttrCloudAtlasEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttrCloudAtlasEnabled', v)} />
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuAdvancedRender.atlasNote')}
        </div>
      </div>
        </>
      )}
    </div>
  );
};
