import React from 'react';
import type { ParticleConfig } from '../types';
import { extractLumaMap } from './controlPanelPartsSourceMediaUtils';
import { useT } from '../lib/i18n';

/**
 * Erosion mask image capture (Phase 30, §11-2 T2): importing an
 * image captures its luma grid at 129x129 (the erosion grid
 * size) into the config on assignment — the raster-mask
 * convention (Phase X) — so the deterministic bake consumes
 * numbers, never an async image decode. Row 0 of the grid is
 * the image's top row, which the bake reads as the fz = -E
 * side, matching the derived-map row convention. Clearing
 * removes the grid; mode 'image' without a grid resolves to
 * no mask (the identity) in the bake.
 */
export const ErosionMaskImageBlock: React.FC<{
  config: ParticleConfig;
  updateConfig: <K extends keyof ParticleConfig>(key: K, value: ParticleConfig[K]) => void;
}> = ({ config, updateConfig }) => {
  const t = useT();
  const grid = config.gpgpuMorphTerrainErosionMaskImageGrid;
  const captured = Array.isArray(grid) && grid.length === 129 * 129;
  const [status, setStatus] = React.useState('');
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const url = URL.createObjectURL(file);
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('image load failed'));
        img.src = url;
      });
      const map = extractLumaMap(img, 129, 129);
      URL.revokeObjectURL(url);
      if (map.length !== 129 * 129) {
        setStatus(t('bake.erosionMask.loadFailed'));
        return;
      }
      updateConfig('gpgpuMorphTerrainErosionMaskImageGrid', map);
      setStatus(t('bake.erosionMask.importedMessage'));
    } catch {
      setStatus(t('bake.erosionMask.loadFailed'));
    }
  };
  return (
    <div className="mt-1">
      <div className="flex items-center gap-2">
        <label className="cursor-pointer rounded border border-white/20 px-2 py-1 text-[9px] uppercase tracking-widest hover:bg-white/10">
          {t('bake.erosionMask.selectImage')}
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => { void handleFile(e.target.files?.[0]); e.target.value = ''; }}
          />
        </label>
        {captured && (
          <button
            type="button"
            className="rounded border border-white/20 px-2 py-1 text-[9px] uppercase tracking-widest hover:bg-white/10"
            onClick={() => { updateConfig('gpgpuMorphTerrainErosionMaskImageGrid', []); setStatus(''); }}
          >
            {t('bake.erosionMask.clear')}
          </button>
        )}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {captured
          ? t('bake.erosionMask.importedStatus')
          : t('bake.erosionMask.notImportedStatus')}
        {status ? ` ${status}` : ''}
      </div>
    </div>
  );
};
