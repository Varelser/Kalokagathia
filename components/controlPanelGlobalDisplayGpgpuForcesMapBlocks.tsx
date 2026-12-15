import React from 'react';

import { Slider, Toggle } from './controlPanelParts';
import { useT, type UiStringId } from '../lib/i18n';
import { AGE_CURVE_POINT_MAX, AGE_CURVE_PRESETS, normalizeAgeCurvePoints } from '../lib/ageCurve';
import { extractLumaMap, extractTextLumaMap } from './controlPanelPartsSourceMediaUtils';
import { textLayoutOptionsFromTextMap } from '../lib/textColumnLayout';
import {
  afMapSource,
  getNoiseFieldLuma,
  getPathRasterLuma,
  isAfMapSource,
  parseAfMapSource,
  parsePathRasterFillMode,
  pathRasterStrokeRadius,
  rasterizePathGeometryLuma,
  PATH_RASTER_FILL_EVENODD_SOURCE,
  PATH_RASTER_FILL_NONZERO_SOURCE,
  REACTION_FIELD_LAYER3_SOURCE,
  TEXT_RASTER_LAYER3_SOURCE,
  type AfMapSourceKind,
} from '../lib/mapSourceSupply';
import {
  GENERALIZED_DERIVED_KINDS,
  GENERALIZED_DERIVED_SOURCES,
  HAND_DRAWN_MASK_SOURCE,
  TERRAIN_DERIVED_KINDS,
  generalizedDerivedSource,
  getGeneralizedDerivedMapCanvas,
  getTerrainDerivedMapCanvas,
  handDrawnMaskBytes,
  isGeneralizedDerivedSource,
  isTerrainDerivedSource,
  parseGeneralizedDerivedSource,
  parseTerrainDerivedSource,
  terrainDerivedSource,
  terrainOptionsFromConfig,
  type GeneralizedDerivedSourceId,
  type TerrainDerivedMapKind,
} from '../lib/terrainDerivedMaps';
import { combineLumaMaps, normalizeMaskBoolOp } from '../lib/shapeBoolean';
import {
  contoursToPathGeometry,
  contoursToSvgText,
  normalizeVectorBoolOp,
  svgTextToContours,
  validateContours,
} from '../lib/vectorBoolean';
import { runVectorBoolean } from '../lib/csg';
import { saveBlobFile } from '../lib/platformFeatures';
import type { ParticleConfig } from '../types';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';

/**
 * One age curve (Phase U): an enable toggle, five sliders at the
 * fixed age positions t = 0 / .25 / .5 / .75 / 1, and preset chips
 * that write a whole point list at once. Deliberately NOT a curve
 * editor — the five sliders are the whole surface.
 */
export const AgeCurveBlock: React.FC<{
  title: string;
  enabled: boolean;
  points: number[];
  onToggle: (v: boolean) => void;
  onPoints: (v: number[]) => void;
}> = ({ title, enabled, points, onToggle, onPoints }) => {
  const clean = normalizeAgeCurvePoints(points);
  const labels = ['t=0', 't=0.25', 't=0.5', 't=0.75', 't=1'];
  return (
    <div className="mb-3">
      <Toggle label={title} value={enabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={onToggle} />
      {enabled && (
        <>
          <div className="mb-2 mt-1 flex flex-wrap gap-1.5">
            {AGE_CURVE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                onClick={() => onPoints([...preset.points])}
                className="rounded-full border border-white/15 px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
              >
                {preset.label}
              </button>
            ))}
          </div>
          {clean.map((value, i) => (
            <Slider
              key={labels[i]}
              label={labels[i]}
              value={value}
              min={0}
              max={AGE_CURVE_POINT_MAX}
              step={0.05}
              onChange={(v) => {
                const next = [...clean];
                next[i] = v;
                onPoints(next);
              }}
            />
          ))}
        </>
      )}
    </div>
  );
};

/** Load an image file element from a picked file (shared helper). */
export async function loadPickedImage(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image load failed'));
      el.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Render a numeric luma grid as a grayscale PNG data URL
 *  (Phase BF: the Boolean-combined mask's image side, so the
 *  draw clip follows the combined grid exactly like an imported
 *  mask image — the dual representation the supplies all use). */
function lumaMapDataUrl(map: ArrayLike<number>, width: number, height: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    const v = Math.round(Math.min(1, Math.max(0, map[i] || 0)) * 255);
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

/** Downscale an image to <= maxPx and return a JPEG data URL. */

export function downscaledDataUrl(img: HTMLImageElement, maxPx: number): string {
  const scale = Math.min(1, maxPx / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.87);
}

/**
 * One per-property Layer Map source (Phase X): same import flow
 * as the common gradient image (downscaled data URL in config),
 * with an explicit "未設定 = 共通マップ" state instead of a
 * silent fallback.
 */

const DERIVED_KIND_LABELS: Record<TerrainDerivedMapKind, UiStringId> = {
  normal: 'global.gpgpuForcesMapBlocks.derivedKind.normal',
  slope: 'global.gpgpuForcesMapBlocks.derivedKind.slope',
  curvature: 'global.gpgpuForcesMapBlocks.derivedKind.curvature',
  flow: 'global.gpgpuForcesMapBlocks.derivedKind.flow',
  deposit: 'global.gpgpuForcesMapBlocks.derivedKind.deposit',
  erosion: 'global.gpgpuForcesMapBlocks.derivedKind.erosion',
  moisture: 'global.gpgpuForcesMapBlocks.derivedKind.moisture',
};

/** Generalized derived sources (Layer 1 WP7 phase E): the
 *  differential kinds off non-terrain height material. */
const GENERALIZED_SOURCE_LABELS: Record<GeneralizedDerivedSourceId, UiStringId> = {
  noise: 'global.gpgpuForcesMapBlocks.generalizedSource.noise',
  drawn: 'global.gpgpuForcesMapBlocks.generalizedSource.drawn',
  image: 'global.gpgpuForcesMapBlocks.generalizedSource.image',
};

const AF_SOURCE_KIND_LABELS: Record<AfMapSourceKind, UiStringId> = {
  text: 'global.gpgpuForcesMapBlocks.afKind.text',
  path: 'global.gpgpuForcesMapBlocks.afKind.path',
  edge: 'global.gpgpuForcesMapBlocks.afKind.edge',
  noise: 'global.gpgpuForcesMapBlocks.afKind.noise',
  // GS-07 premise work: the flow field is a 2-component vector
  // field consumed by the dedicated flow force — it resolves
  // through the supply but is not offered in the scalar source
  // picker (AF_SOURCE_KINDS below stays unchanged).
  flow: 'global.gpgpuForcesMapBlocks.afKind.flow',
  // E02: the reaction-diffusion field is a LIVE supply (the
  // simulation's current texture), offered in the picker; the
  // layer-3 variant rides the extra button below.
  reaction: 'global.gpgpuForcesMapBlocks.afKind.reaction',
};

const AF_SOURCE_KINDS: readonly AfMapSourceKind[] = ['text', 'path', 'edge', 'noise', 'reaction'];

/** Internal supply picker (Phase AF): the current text, the
 *  authored SVG path and the post chain's edge field as map /
 *  mask sources. Like the terrain derived supply, choosing one
 *  stores a sentinel that resolves live — the assignment tracks
 *  the text / path / frame instead of freezing a picture. The
 *  edge supply reads the previous frame's field (one frame of
 *  lag) and works whether or not the edge display is on. */

const AfSourceButtons: React.FC<{
  source: string;
  onPick: (kind: AfMapSourceKind) => void;
  /** Phase AF2: fill variants of the path supply. Optional —
   *  blocks that cannot capture a numeric grid for the fill
   *  still offer them through the plain source string. */
  onPickFill?: (mode: 'evenodd' | 'nonzero') => void;
  /** E02: the layer-3 variant of the reaction field supply.
   *  Optional like the fill variants — blocks pass it to offer
   *  the second RD layer's field. */
  onPickReactionLayer3?: () => void;
  /** The layer-3 variant of the text raster supply: rasterises
   *  the layer-3 TextMap settings. Optional like the reaction
   *  variant — blocks pass it to offer the second layer's text. */
  onPickTextLayer3?: () => void;
}> = ({ source, onPick, onPickFill, onPickReactionLayer3, onPickTextLayer3 }) => {
  const t = useT();
  return (
  <div className="mt-2 flex flex-wrap items-center gap-1.5">
    <span className="text-[9px] font-bold uppercase tracking-widest text-white/40">{t('global.gpgpuForcesMapBlocks.internalSupply')}</span>
    {AF_SOURCE_KINDS.map((kind) => {
      const active = parseAfMapSource(source) === kind
        && (kind !== 'path' || parsePathRasterFillMode(source) === 'none')
        && (kind !== 'reaction' || source !== REACTION_FIELD_LAYER3_SOURCE)
        && (kind !== 'text' || source !== TEXT_RASTER_LAYER3_SOURCE);
      return (
        <button
          key={kind}
          onClick={() => onPick(kind)}
          className={`rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-widest transition-colors ${active ? 'border-white/70 bg-white/20 text-white' : 'border-white/15 text-white/60 hover:bg-white/10'}`}
        >
          {t(AF_SOURCE_KIND_LABELS[kind])}
        </button>
      );
    })}
    {onPickReactionLayer3 && (
      <button
        onClick={onPickReactionLayer3}
        className={`rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-widest transition-colors ${source === REACTION_FIELD_LAYER3_SOURCE ? 'border-white/70 bg-white/20 text-white' : 'border-white/15 text-white/60 hover:bg-white/10'}`}
      >
        {t('global.gpgpuForcesMapBlocks.reactionFieldLayer3')}
      </button>
    )}
    {onPickTextLayer3 && (
      <button
        onClick={onPickTextLayer3}
        className={`rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-widest transition-colors ${source === TEXT_RASTER_LAYER3_SOURCE ? 'border-white/70 bg-white/20 text-white' : 'border-white/15 text-white/60 hover:bg-white/10'}`}
      >
        文字ラスタ（Layer 3）
      </button>
    )}
    {onPickFill && (
      <>
        {(['evenodd', 'nonzero'] as const).map((mode) => {
          const fillSource = mode === 'evenodd' ? PATH_RASTER_FILL_EVENODD_SOURCE : PATH_RASTER_FILL_NONZERO_SOURCE;
          const active = source === fillSource;
          return (
            <button
              key={mode}
              onClick={() => onPickFill(mode)}
              className={`rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-widest transition-colors ${active ? 'border-white/70 bg-white/20 text-white' : 'border-white/15 text-white/60 hover:bg-white/10'}`}
            >
              {mode === 'evenodd' ? t('global.gpgpuForcesMapBlocks.pathFillEvenOdd') : t('global.gpgpuForcesMapBlocks.pathFillNonZero')}
            </button>
          );
        })}
      </>
    )}
  </div>
  );
};

/** Small picker row for the terrain derived maps (Phase AE):
 *  choosing one stores the sentinel source, which resolves to
 *  the live bake — the assignment tracks the terrain parameters
 *  instead of freezing a picture. */

const DerivedSourceButtons: React.FC<{
  source: string;
  onPick: (kind: TerrainDerivedMapKind) => void;
  onPickHandDrawn?: () => void;
  onPickGeneralized?: (source: GeneralizedDerivedSourceId, kind: TerrainDerivedMapKind) => void;
}> = ({ source, onPick, onPickHandDrawn, onPickGeneralized }) => {
  const t = useT();
  return (
  <>
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="text-[9px] font-bold uppercase tracking-widest text-white/40">{t('global.gpgpuForcesMapBlocks.terrainDerived')}</span>
      {TERRAIN_DERIVED_KINDS.map((kind) => {
        const active = parseTerrainDerivedSource(source) === kind;
        return (
          <button
            key={kind}
            onClick={() => onPick(kind)}
            className={`rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-widest transition-colors ${active ? 'border-white/70 bg-white/20 text-white' : 'border-white/15 text-white/60 hover:bg-white/10'}`}
          >
            {t(DERIVED_KIND_LABELS[kind])}
          </button>
        );
      })}
      {onPickHandDrawn && (
        <button
          onClick={onPickHandDrawn}
          className={`rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-widest transition-colors ${source === HAND_DRAWN_MASK_SOURCE ? 'border-white/70 bg-white/20 text-white' : 'border-white/15 text-white/60 hover:bg-white/10'}`}
        >
          {t('global.gpgpuForcesMapBlocks.handDrawnMask')}
        </button>
      )}
    </div>
    {onPickGeneralized && (
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-[9px] font-bold uppercase tracking-widest text-white/40">{t('global.gpgpuForcesMapBlocks.derivedGeneralized')}</span>
        {GENERALIZED_DERIVED_SOURCES.map((sourceId) => (
          <span key={sourceId} className="flex items-center gap-1">
            <span className="text-[9px] font-bold uppercase tracking-widest text-white/40">{t(GENERALIZED_SOURCE_LABELS[sourceId])}</span>
            {GENERALIZED_DERIVED_KINDS.map((kind) => {
              const parsed = parseGeneralizedDerivedSource(source);
              const active = parsed !== null && parsed.source === sourceId && parsed.kind === kind;
              return (
                <button
                  key={kind}
                  onClick={() => onPickGeneralized(sourceId, kind)}
                  className={`rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-widest transition-colors ${active ? 'border-white/70 bg-white/20 text-white' : 'border-white/15 text-white/60 hover:bg-white/10'}`}
                >
                  {t(DERIVED_KIND_LABELS[kind])}
                </button>
              );
            })}
          </span>
        ))}
      </div>
    )}
  </>
  );
};

/**
 * Terrain derived maps (Phase AE): previews + PNG export of the
 * normal / slope / curvature bakes of the CURRENT field, and the
 * slope force that runs particles downhill along the same bake.
 * The previews are regenerated from the pure bake whenever the
 * field parameters change (deterministic — same params, same
 * picture, bit for bit).
 */

export const TerrainDerivedMapsBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const seed = config.gpgpuSeed;
  // Phase 20 stage 3: the previews read the SAME terrain options
  // as the PNG export (terrainOptionsFromConfig — generation
  // recipe, terrace steps, erosion and its mask, the tunnel
  // strip). Previously the preview built a bare
  // {amplitude, frequency, octaves, seed} object, so it showed
  // the un-eroded fbm field while the export showed the carved
  // landscape — the two disagreed.
  const terrainKey = JSON.stringify(terrainOptionsFromConfig(config));
  const previews = React.useMemo(() => {
    const terrain = terrainOptionsFromConfig(config);
    const out = {} as Record<TerrainDerivedMapKind, string>;
    for (const kind of TERRAIN_DERIVED_KINDS) {
      const canvas = getTerrainDerivedMapCanvas(kind, terrain, seed);
      out[kind] = canvas ? canvas.toDataURL('image/png') : '';
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terrainKey, seed]);
  const exportPng = (kind: TerrainDerivedMapKind) => {
    const canvas = getTerrainDerivedMapCanvas(kind, terrainOptionsFromConfig(config), seed);
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (blob) void saveBlobFile(blob, `kalokagathia-terrain-${kind}.png`, { description: 'PNG image', accept: { 'image/png': ['.png'] } });
    }, 'image/png');
  };
  return (
    <div className="mt-3 border-t border-white/10 pt-3">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMapBlocks.derivedMapsHeading')}</div>
      <div className="flex flex-wrap gap-2">
        {TERRAIN_DERIVED_KINDS.map((kind) => (
          <div key={kind} className="flex flex-col items-center gap-1">
            {previews[kind]
              ? <img src={previews[kind]} alt="" className="h-16 w-16 rounded border border-white/20 object-cover" />
              : <div className="h-16 w-16 rounded border border-white/20" />}
            <div className="text-[9px] font-bold uppercase tracking-widest text-white/50">{t(DERIVED_KIND_LABELS[kind])} {kind}</div>
            <button
              onClick={() => exportPng(kind)}
              className="rounded-full border border-white/15 px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
            >
              {t('global.gpgpuForcesMapBlocks.pngExport')}
            </button>
          </div>
        ))}
      </div>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMapBlocks.slopeForceHeading')}</div>
      <Toggle label={t('global.gpgpuForcesMapBlocks.slopeForceToggle')} value={config.gpgpuSlopeForceEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSlopeForceEnabled', v)} />
      {config.gpgpuSlopeForceEnabled && (
        <Slider label={t('global.gpgpuForcesMapBlocks.strength')} value={config.gpgpuSlopeForceStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuSlopeForceStrength', v)} />
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMapBlocks.flowForceHeading')}</div>
      <Toggle label={t('global.gpgpuForcesMapBlocks.flowForceToggle')} value={config.gpgpuFlowForceEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFlowForceEnabled', v)} />
      {config.gpgpuFlowForceEnabled && (
        <Slider label={t('global.gpgpuForcesMapBlocks.strength')} value={config.gpgpuFlowForceStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuFlowForceStrength', v)} />
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesMapBlocks.flowForceNote')}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesMapBlocks.derivedMapsNote')}
      </div>
    </div>
  );
};

export const MapSourceBlock: React.FC<{
  title: string;
  source: string;
  onSource: (v: string) => void;
  config: ParticleConfig;
  updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'];
}> = ({ title, source, onSource, config, updateConfig }) => {
  const t = useT();
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const img = await loadPickedImage(file);
      const url = downscaledDataUrl(img, 256);
      if (url) onSource(url);
    } catch {
      // Unreadable file: keep the previous source untouched.
    }
  };
  return (
    <div className="mb-2 mt-2 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-1 text-[9px] font-bold uppercase tracking-widest text-white/50">{title}</div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
          {t('global.gpgpuForcesMapBlocks.openImage')}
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
            {!isTerrainDerivedSource(source) && !isAfMapSource(source) && !isGeneralizedDerivedSource(source) && <img src={source} alt="" className="h-8 w-8 rounded border border-white/20 object-cover" />}
            <button
              onClick={() => onSource('')}
              className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
            >
              {t('global.gpgpuForcesMapBlocks.clear')}
            </button>
          </>
        )}
      </div>
      <DerivedSourceButtons source={source} onPick={(kind) => onSource(terrainDerivedSource(kind))} onPickHandDrawn={() => onSource(HAND_DRAWN_MASK_SOURCE)} onPickGeneralized={(sourceId, kind) => onSource(generalizedDerivedSource(sourceId, kind))} />
      <AfSourceButtons
        source={source}
        onPick={(kind) => onSource(afMapSource(kind))}
        onPickFill={(mode) => onSource(mode === 'evenodd' ? PATH_RASTER_FILL_EVENODD_SOURCE : PATH_RASTER_FILL_NONZERO_SOURCE)}
        onPickReactionLayer3={() => onSource(REACTION_FIELD_LAYER3_SOURCE)}
        onPickTextLayer3={() => onSource(TEXT_RASTER_LAYER3_SOURCE)}
      />
      {parseAfMapSource(source) === 'path' && (
        <Slider label={t('global.gpgpuForcesMapBlocks.pathStrokeWidth')} value={config.gpgpuPathRasterStrokeWidth} min={0.005} max={0.2} step={0.005} onChange={(v) => updateConfig('gpgpuPathRasterStrokeWidth', v)} />
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {isTerrainDerivedSource(source)
          ? t('global.gpgpuForcesMapBlocks.mapTerrainDerivedSet', { kind: t(DERIVED_KIND_LABELS[parseTerrainDerivedSource(source) ?? 'slope']) })
          : isGeneralizedDerivedSource(source)
          ? t('global.gpgpuForcesMapBlocks.mapGeneralizedSet', { source: t(GENERALIZED_SOURCE_LABELS[parseGeneralizedDerivedSource(source)?.source ?? 'noise']), kind: t(DERIVED_KIND_LABELS[parseGeneralizedDerivedSource(source)?.kind ?? 'slope']) })
          : isAfMapSource(source)
          ? parseAfMapSource(source) === 'text'
            ? source === TEXT_RASTER_LAYER3_SOURCE
              ? '文字ラスタ（Layer 3）を設定済み: 現在のテキスト設定（Layer 3 TextMap）に追随する内部供給です。'
              : t('global.gpgpuForcesMapBlocks.mapTextRasterSet')
            : parseAfMapSource(source) === 'path'
              ? parsePathRasterFillMode(source) !== 'none'
                ? t('global.gpgpuForcesMapBlocks.mapPathFillSet', { fillRule: t(parsePathRasterFillMode(source) === 'evenodd' ? 'global.gpgpuForcesMapBlocks.fillRuleEvenOdd' : 'global.gpgpuForcesMapBlocks.fillRuleNonZero') })
                : t('global.gpgpuForcesMapBlocks.mapPathRasterSet')
              : parseAfMapSource(source) === 'noise'
              ? t('global.gpgpuForcesMapBlocks.mapNoiseSliceSet')
              : parseAfMapSource(source) === 'reaction'
              ? source === REACTION_FIELD_LAYER3_SOURCE
                ? t('global.gpgpuForcesMapBlocks.mapReactionLayer3Set')
                : t('global.gpgpuForcesMapBlocks.mapReactionSet')
              : t('global.gpgpuForcesMapBlocks.mapEdgeSet')
          : source ? t('global.gpgpuForcesMapBlocks.mapDedicatedImageSet') : t('global.gpgpuForcesMapBlocks.mapUnsetUsesCommon')}
      </div>
    </div>
  );
};

/**
 * Raster mask source (Phase X): importing an image stores both
 * the data URL (for the draw shader's fragment clip and the
 * preview) and the numeric luma map captured at <=128px (for the
 * deterministic bake and media placement), following the
 * layer2MediaLumaMap precedent. Clearing removes both.
 */

export const MaskSourceBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const source = config.gpgpuMaskSource;
  // Vector Boolean (Phase 17 stage 2): transient run state only;
  // the durable outputs live in the gpgpuVectorBool* keys.
  const [vectorBusy, setVectorBusy] = React.useState(false);
  const [vectorStatus, setVectorStatus] = React.useState('');
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const img = await loadPickedImage(file);
      const url = downscaledDataUrl(img, 256);
      if (!url) return;
      const iw = img.naturalWidth || 1;
      const ih = img.naturalHeight || 1;
      const scale = Math.min(1, 128 / Math.max(iw, ih));
      const w = Math.max(1, Math.round(iw * scale));
      const h = Math.max(1, Math.round(ih * scale));
      const map = extractLumaMap(img, w, h);
      updateConfig('gpgpuMaskSource', url);
      updateConfig('gpgpuMaskMap', map);
      updateConfig('gpgpuMaskMapWidth', w);
      updateConfig('gpgpuMaskMapHeight', h);
    } catch {
      // Unreadable file: keep the previous mask untouched.
    }
  };
  const clear = () => {
    updateConfig('gpgpuMaskSource', '');
    updateConfig('gpgpuMaskMap', []);
    updateConfig('gpgpuMaskMapWidth', 0);
    updateConfig('gpgpuMaskMapHeight', 0);
  };
  // Terrain derived supply (Phase AE): the sentinel source makes
  // the draw clip / kill mask follow the live terrain bake; the
  // numeric luma map is captured from the same bake (128px, the
  // image-import convention) for the bake / placement consumers.
  const applyDerived = (kind: TerrainDerivedMapKind) => {
    const canvas = getTerrainDerivedMapCanvas(kind, terrainOptionsFromConfig(config), config.gpgpuSeed);
    updateConfig('gpgpuMaskSource', terrainDerivedSource(kind));
    if (canvas) {
      const map = extractLumaMap(canvas, 128, 128);
      updateConfig('gpgpuMaskMap', map);
      updateConfig('gpgpuMaskMapWidth', 128);
      updateConfig('gpgpuMaskMapHeight', 128);
    }
  };
  const applyGeneralized = (sourceId: GeneralizedDerivedSourceId, kind: TerrainDerivedMapKind) => {
    const canvas = getGeneralizedDerivedMapCanvas(sourceId, kind, config);
    updateConfig('gpgpuMaskSource', generalizedDerivedSource(sourceId, kind));
    if (canvas) {
      const map = extractLumaMap(canvas, 128, 128);
      updateConfig('gpgpuMaskMap', map);
      updateConfig('gpgpuMaskMapWidth', 128);
      updateConfig('gpgpuMaskMapHeight', 128);
    }
  };
  // Hand-drawn mask supply (Round 83 gap 1): the painted grid
  // becomes the kill-mask source; the numeric luma map is the
  // grid itself (129, its own side — the capture convention
  // carries width/height alongside).
  const applyHandDrawn = () => {
    const built = handDrawnMaskBytes(config.gpgpuMorphTerrainErosionMaskDrawnGrid);
    updateConfig('gpgpuMaskSource', HAND_DRAWN_MASK_SOURCE);
    if (built) {
      const map: number[] = new Array(built.size * built.size);
      for (let i = 0; i < map.length; i++) map[i] = built.bytes[i * 4] / 255;
      updateConfig('gpgpuMaskMap', map);
      updateConfig('gpgpuMaskMapWidth', built.size);
      updateConfig('gpgpuMaskMapHeight', built.size);
    }
  };
  // Internal supply (Phase AF): text and path capture their
  // numeric luma grid at assignment time (128px, the image-import
  // convention) for the bake / placement consumers, exactly like
  // the terrain derived supply; the GPU consumers (draw clip /
  // kill / Layer Maps) resolve the live sentinel texture. The
  // edge field is a live frame product and has no numeric grid:
  // bake / placement consumers keep their legacy behaviour while
  // the GPU consumers sample the captured field. The noise field
  // (Phase BJ) is a pure function of its definition keys, so it
  // captures its static slice the same way text and path do.
  const applyAf = (kind: AfMapSourceKind) => {
    updateConfig('gpgpuMaskSource', afMapSource(kind));
    if (kind === 'noise') {
      const luma = getNoiseFieldLuma(config, 128);
      updateConfig('gpgpuMaskMap', Array.from(luma));
      updateConfig('gpgpuMaskMapWidth', 128);
      updateConfig('gpgpuMaskMapHeight', 128);
    } else if (kind === 'text') {
      const map = extractTextLumaMap(
        config.layer2TextMapText,
        128,
        128,
        config.layer2TextMapFontFamily,
        config.layer2TextMapWeight,
        config.layer2TextMapSize,
        config.layer2TextMapPadding,
        config.layer2TextMapInvert,
        textLayoutOptionsFromTextMap(config),
      );
      updateConfig('gpgpuMaskMap', map);
      updateConfig('gpgpuMaskMapWidth', 128);
      updateConfig('gpgpuMaskMapHeight', 128);
    } else if (kind === 'path') {
      const luma = getPathRasterLuma(config, 128);
      if (luma) {
        updateConfig('gpgpuMaskMap', Array.from(luma));
        updateConfig('gpgpuMaskMapWidth', 128);
        updateConfig('gpgpuMaskMapHeight', 128);
      } else {
        updateConfig('gpgpuMaskMap', []);
        updateConfig('gpgpuMaskMapWidth', 0);
        updateConfig('gpgpuMaskMapHeight', 0);
      }
    } else {
      updateConfig('gpgpuMaskMap', []);
      updateConfig('gpgpuMaskMapWidth', 0);
      updateConfig('gpgpuMaskMapHeight', 0);
    }
  };
  // Path fill supply (Phase AF2): same capture convention as the
  // stroke raster, with the fill mode carried by the source
  // string and the numeric grid rasterised with that fill rule.
  const applyAfFill = (mode: 'evenodd' | 'nonzero') => {
    updateConfig('gpgpuMaskSource', mode === 'evenodd' ? PATH_RASTER_FILL_EVENODD_SOURCE : PATH_RASTER_FILL_NONZERO_SOURCE);
    const luma = getPathRasterLuma(config, 128, mode);
    if (luma) {
      updateConfig('gpgpuMaskMap', Array.from(luma));
      updateConfig('gpgpuMaskMapWidth', 128);
      updateConfig('gpgpuMaskMapHeight', 128);
    } else {
      updateConfig('gpgpuMaskMap', []);
      updateConfig('gpgpuMaskMapWidth', 0);
      updateConfig('gpgpuMaskMapHeight', 0);
    }
  };
  // Reaction field, layer-3 variant (E02): a live field has no
  // static luma to capture (the edge supply's terms), so the
  // numeric grid is cleared exactly as applyAf's else branch
  // leaves it for edge.
  const applyAfReactionLayer3 = () => {
    updateConfig('gpgpuMaskSource', REACTION_FIELD_LAYER3_SOURCE);
    updateConfig('gpgpuMaskMap', []);
    updateConfig('gpgpuMaskMapWidth', 0);
    updateConfig('gpgpuMaskMapHeight', 0);
  };
  // Text raster, layer-3 variant: the numeric grid is captured
  // from the layer-3 TextMap settings, exactly as applyAf's text
  // branch captures layer 2's. Layer 3 has no vertical-layout
  // keys, so no layout options are passed (the horizontal
  // layout draws identically in both rasterisers).
  const applyAfTextLayer3 = () => {
    updateConfig('gpgpuMaskSource', TEXT_RASTER_LAYER3_SOURCE);
    const map = extractTextLumaMap(
      config.layer3TextMapText,
      128,
      128,
      config.layer3TextMapFontFamily,
      config.layer3TextMapWeight,
      config.layer3TextMapSize,
      config.layer3TextMapPadding,
      config.layer3TextMapInvert,
    );
    updateConfig('gpgpuMaskMap', map);
    updateConfig('gpgpuMaskMapWidth', 128);
    updateConfig('gpgpuMaskMapHeight', 128);
  };
  // Boolean operand capture (Phase BF): the same capture paths
  // as the mask supplies above, writing the operand grid (B)
  // instead of the mask itself. Only the numeric grid is stored
  // — B has no live source, it is a frozen capture by design.
  const setOperand = (map: number[], width: number, height: number) => {
    updateConfig('gpgpuMaskBoolOperandMap', map);
    updateConfig('gpgpuMaskBoolOperandWidth', width);
    updateConfig('gpgpuMaskBoolOperandHeight', height);
  };
  const clearOperand = () => setOperand([], 0, 0);
  const handleOperandFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const img = await loadPickedImage(file);
      const iw = img.naturalWidth || 1;
      const ih = img.naturalHeight || 1;
      const scale = Math.min(1, 128 / Math.max(iw, ih));
      const w = Math.max(1, Math.round(iw * scale));
      const h = Math.max(1, Math.round(ih * scale));
      setOperand(extractLumaMap(img, w, h), w, h);
    } catch {
      // Unreadable file: keep the previous operand untouched.
    }
  };
  const captureOperandDerived = (kind: TerrainDerivedMapKind) => {
    const canvas = getTerrainDerivedMapCanvas(kind, terrainOptionsFromConfig(config), config.gpgpuSeed);
    if (canvas) setOperand(extractLumaMap(canvas, 128, 128), 128, 128);
  };
  const captureOperandText = () => {
    setOperand(
      extractTextLumaMap(
        config.layer2TextMapText,
        128,
        128,
        config.layer2TextMapFontFamily,
        config.layer2TextMapWeight,
        config.layer2TextMapSize,
        config.layer2TextMapPadding,
        config.layer2TextMapInvert,
        textLayoutOptionsFromTextMap(config),
      ),
      128,
      128,
    );
  };
  const captureOperandPathFill = (mode: 'evenodd' | 'nonzero') => {
    const luma = getPathRasterLuma(config, 128, mode);
    if (luma) setOperand(Array.from(luma), 128, 128);
  };
  // Boolean composition (Phase BF): combine A (the current mask
  // map) with the stored operand B under the selected op and
  // write the result back as the mask — numeric grid plus a
  // rendered data URL, the same dual representation the image
  // import stores, so the GPU clip follows the combined grid.
  // B is kept, so another op can be composed onto the result.
  const applyBool = () => {
    const combined = combineLumaMaps(
      config.gpgpuMaskMap,
      config.gpgpuMaskMapWidth,
      config.gpgpuMaskMapHeight,
      config.gpgpuMaskBoolOperandMap,
      config.gpgpuMaskBoolOperandWidth,
      config.gpgpuMaskBoolOperandHeight,
      normalizeMaskBoolOp(config.gpgpuMaskBoolOp),
    );
    if (!combined) return;
    updateConfig('gpgpuMaskMap', Array.from(combined));
    updateConfig('gpgpuMaskSource', lumaMapDataUrl(combined, config.gpgpuMaskMapWidth, config.gpgpuMaskMapHeight));
  };
  // Vector Boolean composition (Phase 17 stage 2): the geometric
  // counterpart of the raster Boolean above. A is the morph SVG
  // source, B is the vector-B SVG text; both are parsed into
  // contours in the same normalised frame, validated on this
  // thread, and composed in the CSG worker (CrossSection) only
  // on this button press. A result that fails validation is
  // reported and never written to the result key.
  const applyVectorBool = async () => {
    if (vectorBusy) return;
    const aContours = svgTextToContours(config.gpgpuMorphSvgSource);
    if (!aContours) {
      setVectorStatus(t('global.gpgpuForcesMapBlocks.vectorNoClosedA'));
      return;
    }
    const bContours = svgTextToContours(config.gpgpuVectorBoolSourceB);
    if (!bContours) {
      setVectorStatus(t('global.gpgpuForcesMapBlocks.vectorNoClosedB'));
      return;
    }
    const va = validateContours(aContours, 'A');
    if (!va.ok) {
      setVectorStatus(va.reason);
      return;
    }
    const vb = validateContours(bContours, 'B');
    if (!vb.ok) {
      setVectorStatus(vb.reason);
      return;
    }
    setVectorBusy(true);
    setVectorStatus(t('global.gpgpuForcesMapBlocks.vectorComposing'));
    try {
      const result = await runVectorBoolean(aContours, bContours, normalizeVectorBoolOp(config.gpgpuVectorBoolOp));
      if (result.contours.length === 0) {
        updateConfig('gpgpuVectorBoolResultSvg', '');
        setVectorStatus(t('global.gpgpuForcesMapBlocks.vectorEmptyResult'));
        return;
      }
      updateConfig('gpgpuVectorBoolResultSvg', contoursToSvgText(result.contours));
      setVectorStatus(
        t('global.gpgpuForcesMapBlocks.vectorComposed', { area: result.area.toFixed(4), islands: result.islandCount, holes: result.holeCount, contours: result.contours.length }),
      );
    } catch (e) {
      setVectorStatus(e instanceof Error ? e.message : t('global.gpgpuForcesMapBlocks.vectorFailed'));
    } finally {
      setVectorBusy(false);
    }
  };
  // Take the stored vector result into the mask: the result
  // contours become a PathGeometry and are rasterised with the
  // even-odd fill (holes stay holes) through the same supply
  // function the path fill uses, then stored like applyBool.
  const takeVectorResultIntoMask = () => {
    const contours = svgTextToContours(config.gpgpuVectorBoolResultSvg);
    if (!contours) {
      setVectorStatus(t('global.gpgpuForcesMapBlocks.vectorNoResult'));
      return;
    }
    const geom = contoursToPathGeometry(contours);
    if (!geom) {
      setVectorStatus(t('global.gpgpuForcesMapBlocks.vectorConvertFailed'));
      return;
    }
    const luma = rasterizePathGeometryLuma(geom, 128, pathRasterStrokeRadius(config), 'evenodd');
    updateConfig('gpgpuMaskMap', Array.from(luma));
    updateConfig('gpgpuMaskMapWidth', 128);
    updateConfig('gpgpuMaskMapHeight', 128);
    updateConfig('gpgpuMaskSource', lumaMapDataUrl(luma, 128, 128));
    setVectorStatus(t('global.gpgpuForcesMapBlocks.vectorTakenIntoMask'));
  };
  return (
    <div className="mb-2 mt-2 rounded border border-white/10 bg-white/5 p-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
          {t('global.gpgpuForcesMapBlocks.openMaskImage')}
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
        {(source || config.gpgpuMaskMap.length > 0) && (
          <>
            {source && !isTerrainDerivedSource(source) && !isAfMapSource(source) && !isGeneralizedDerivedSource(source) && <img src={source} alt="" className="h-8 w-8 rounded border border-white/20 object-cover" />}
            <button
              onClick={clear}
              className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
            >
              {t('global.gpgpuForcesMapBlocks.clear')}
            </button>
          </>
        )}
      </div>
      <DerivedSourceButtons source={source} onPick={applyDerived} onPickHandDrawn={applyHandDrawn} onPickGeneralized={applyGeneralized} />
      <AfSourceButtons source={source} onPick={applyAf} onPickFill={applyAfFill} onPickReactionLayer3={applyAfReactionLayer3} onPickTextLayer3={applyAfTextLayer3} />
      {parseAfMapSource(source) === 'path' && (
        <Slider label={t('global.gpgpuForcesMapBlocks.pathStrokeWidth')} value={config.gpgpuPathRasterStrokeWidth} min={0.005} max={0.2} step={0.005} onChange={(v) => updateConfig('gpgpuPathRasterStrokeWidth', v)} />
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {isTerrainDerivedSource(source)
          ? t('global.gpgpuForcesMapBlocks.maskTerrainDerivedSupplying', { kind: t(DERIVED_KIND_LABELS[parseTerrainDerivedSource(source) ?? 'slope']), width: config.gpgpuMaskMapWidth, height: config.gpgpuMaskMapHeight })
          : isGeneralizedDerivedSource(source)
          ? t('global.gpgpuForcesMapBlocks.maskGeneralizedSupplying', { source: t(GENERALIZED_SOURCE_LABELS[parseGeneralizedDerivedSource(source)?.source ?? 'noise']), kind: t(DERIVED_KIND_LABELS[parseGeneralizedDerivedSource(source)?.kind ?? 'slope']), width: config.gpgpuMaskMapWidth, height: config.gpgpuMaskMapHeight })
          : isAfMapSource(source)
          ? parseAfMapSource(source) === 'text'
            ? source === TEXT_RASTER_LAYER3_SOURCE
              ? `文字ラスタ（Layer 3）をマスクに供給中: 描画 clip と Kill はLayer 3のテキスト設定に追随し、輝度マップ（${config.gpgpuMaskMapWidth}×${config.gpgpuMaskMapHeight}）はベイク用に選択時点の文字から抽出済みです。文字を変えたら選び直してください。`
              : t('global.gpgpuForcesMapBlocks.maskTextSupplying', { width: config.gpgpuMaskMapWidth, height: config.gpgpuMaskMapHeight })
            : parseAfMapSource(source) === 'path'
              ? parsePathRasterFillMode(source) !== 'none'
                ? config.gpgpuMaskMap.length > 0
                  ? t('global.gpgpuForcesMapBlocks.maskPathFillSupplying', { fillRule: t(parsePathRasterFillMode(source) === 'evenodd' ? 'global.gpgpuForcesMapBlocks.fillRuleEvenOdd' : 'global.gpgpuForcesMapBlocks.fillRuleNonZero'), width: config.gpgpuMaskMapWidth, height: config.gpgpuMaskMapHeight })
                  : t('global.gpgpuForcesMapBlocks.maskPathFillNoSvg')
                : config.gpgpuMaskMap.length > 0
                ? t('global.gpgpuForcesMapBlocks.maskPathRasterSupplying', { width: config.gpgpuMaskMapWidth, height: config.gpgpuMaskMapHeight })
                : t('global.gpgpuForcesMapBlocks.maskPathRasterNoSvg')
              : parseAfMapSource(source) === 'noise'
              ? t('global.gpgpuForcesMapBlocks.maskNoiseSupplying', { width: config.gpgpuMaskMapWidth, height: config.gpgpuMaskMapHeight })
              : parseAfMapSource(source) === 'reaction'
              ? source === REACTION_FIELD_LAYER3_SOURCE
                ? t('global.gpgpuForcesMapBlocks.maskReactionLayer3Supplying')
                : t('global.gpgpuForcesMapBlocks.maskReactionSupplying')
              : t('global.gpgpuForcesMapBlocks.maskEdgeSupplying')
          : source
          ? t('global.gpgpuForcesMapBlocks.maskSet', { width: config.gpgpuMaskMapWidth, height: config.gpgpuMaskMapHeight })
          : config.gpgpuMaskMap.length > 0
            ? t('global.gpgpuForcesMapBlocks.maskLumaOnlySet', { width: config.gpgpuMaskMapWidth, height: config.gpgpuMaskMapHeight })
            : t('global.gpgpuForcesMapBlocks.maskUnset')}
      </div>
      {/* Boolean composition (Phase BF): soft Boolean ops over
          the captured luminance grids — A is the current mask,
          B is the stored operand. Capture-time, like every
          supply above; nothing is recomputed per frame. */}
      <div className="mt-3 border-t border-white/10 pt-2">
        <div className="mb-1 text-[9px] font-bold uppercase tracking-widest text-white/50">{t('global.gpgpuForcesMapBlocks.boolComposeHeading')}</div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
            {t('global.gpgpuForcesMapBlocks.openOperandImage')}
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(event) => {
                void handleOperandFile(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </label>
          <button
            onClick={captureOperandText}
            className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
          >
            {t('global.gpgpuForcesMapBlocks.currentTextToB')}
          </button>
          <button
            onClick={() => captureOperandPathFill('evenodd')}
            className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
          >
            {t('global.gpgpuForcesMapBlocks.pathFillEvenOddToB')}
          </button>
          <button
            onClick={() => captureOperandPathFill('nonzero')}
            className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
          >
            {t('global.gpgpuForcesMapBlocks.pathFillNonZeroToB')}
          </button>
          {config.gpgpuMaskBoolOperandMap.length > 0 && (
            <button
              onClick={clearOperand}
              className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
            >
              {t('global.gpgpuForcesMapBlocks.clearB')}
            </button>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[9px] font-bold uppercase tracking-widest text-white/40">{t('global.gpgpuForcesMapBlocks.terrainToB')}</span>
          {TERRAIN_DERIVED_KINDS.map((kind) => (
            <button
              key={kind}
              onClick={() => captureOperandDerived(kind)}
              className="rounded-full border border-white/15 px-2.5 py-1 text-[10px] font-bold tracking-widest text-white/60 transition-colors hover:bg-white/10"
            >
              {t(DERIVED_KIND_LABELS[kind])}
            </button>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            value={config.gpgpuMaskBoolOp}
            onChange={(e) => updateConfig('gpgpuMaskBoolOp', normalizeMaskBoolOp(e.target.value))}
            className="cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="union">{t('global.gpgpuForcesMapBlocks.boolOpUnion')}</option>
            <option value="difference">{t('global.gpgpuForcesMapBlocks.boolOpDifference')}</option>
            <option value="intersection">{t('global.gpgpuForcesMapBlocks.boolOpIntersection')}</option>
            <option value="xor">{t('global.gpgpuForcesMapBlocks.boolOpXor')}</option>
          </select>
          <button
            onClick={applyBool}
            disabled={config.gpgpuMaskMap.length === 0}
            className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t('global.gpgpuForcesMapBlocks.composeApplyMask')}
          </button>
        </div>
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuForcesMapBlocks.boolComposeNote')
            + (config.gpgpuMaskBoolOperandMap.length > 0
              ? t('global.gpgpuForcesMapBlocks.boolOperandCaptured', { width: config.gpgpuMaskBoolOperandWidth, height: config.gpgpuMaskBoolOperandHeight })
              : t('global.gpgpuForcesMapBlocks.boolOperandEmpty'))}
        </div>
      </div>
      {/* Vector Boolean composition (Phase 17 stage 2): closed
          vector shapes composed geometrically (CrossSection in
          the CSG worker), not on a luminance grid — contours
          stay smooth and holes stay holes. A is the morph SVG
          source; B is the SVG text below. */}
      <div className="mt-3 border-t border-white/10 pt-2">
        <div className="mb-1 text-[9px] font-bold uppercase tracking-widest text-white/50">{t('global.gpgpuForcesMapBlocks.vectorBoolHeading')}</div>
        <div className="text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuForcesMapBlocks.vectorANote', { state: config.gpgpuMorphSvgSource ? t('global.gpgpuForcesMapBlocks.stateConfigured') : t('global.gpgpuForcesMapBlocks.stateUnconfigured') })}
        </div>
        <textarea
          value={config.gpgpuVectorBoolSourceB}
          onChange={(e) => updateConfig('gpgpuVectorBoolSourceB', e.target.value)}
          placeholder={t('global.gpgpuForcesMapBlocks.vectorBPlaceholder')}
          rows={3}
          className="mt-2 w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[10px] leading-relaxed text-white/90 outline-none focus:border-white/40"
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            value={config.gpgpuVectorBoolOp}
            onChange={(e) => updateConfig('gpgpuVectorBoolOp', normalizeVectorBoolOp(e.target.value))}
            className="cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="union">{t('global.gpgpuForcesMapBlocks.boolOpUnion')}</option>
            <option value="difference">{t('global.gpgpuForcesMapBlocks.boolOpDifference')}</option>
            <option value="intersection">{t('global.gpgpuForcesMapBlocks.boolOpIntersection')}</option>
            <option value="xor">{t('global.gpgpuForcesMapBlocks.boolOpXor')}</option>
          </select>
          <button
            onClick={() => void applyVectorBool()}
            disabled={vectorBusy}
            className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t('global.gpgpuForcesMapBlocks.runVectorBool')}
          </button>
          <button
            onClick={takeVectorResultIntoMask}
            disabled={vectorBusy || !config.gpgpuVectorBoolResultSvg}
            className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t('global.gpgpuForcesMapBlocks.takeResultIntoMask')}
          </button>
        </div>
        {vectorStatus && (
          <div className="mt-1 text-[9px] leading-relaxed text-white/50">{vectorStatus}</div>
        )}
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuForcesMapBlocks.vectorBoolNote')}
        </div>
      </div>
    </div>
  );
};

/**
 * Image source controls for the gradient 'image' driver (Phase A).
 * The picked image is downscaled to <=256px and stored in the config
 * as a data URL (gpgpuGradImageSource), so — like the SVG morph
 * source — it persists with presets / projects. The point shader
 * samples the image by particle position (world XY over the bounce
 * sphere). While no image is set the driver falls back to the life
 * gradient; the status line below states that explicitly instead of
 * falling back silently.
 */

export const GradImageBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const source = config.gpgpuGradImageSource;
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
      updateConfig('gpgpuGradImageSource', canvas.toDataURL('image/jpeg', 0.87));
    } catch {
      // Unreadable file: keep the previous source untouched.
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  return (
    <div className="mb-3 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
          {t('global.gpgpuForcesMapBlocks.openImage')}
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
              onClick={() => updateConfig('gpgpuGradImageSource', '')}
              className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
            >
              {t('global.gpgpuForcesMapBlocks.clear')}
            </button>
          </>
        )}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {source
          ? t('global.gpgpuForcesMapBlocks.gradImageSet')
          : t('global.gpgpuForcesMapBlocks.gradImageUnset')}
      </div>
    </div>
  );
};

/**
 * SVG import controls for the morph 'svg' target (Pro-2). The SVG
 * source text is stored in the config itself (gpgpuMorphSvgSource),
 * so — like the TextMap text — it survives reloads with the project
 * and travels with presets. The point cloud is re-sampled from the
 * source at bake time; the status line below runs the same sampler
 * so what it reports is what the bake will use.
 */
