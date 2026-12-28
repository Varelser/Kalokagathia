/**
 * Materials catalog — the constitutive-law shelf (#491).
 *
 * The shelf entries are data derived from the layer-2
 * registry (lib/materialCatalog.ts); this component only
 * renders them and holds no material names or numbers of its
 * own. Picking a row writes the entry's preset number through
 * the existing application path — the same updateConfig the
 * parameter catalog's numeric control writes — so resolveMpm
 * picks the selection up unchanged. Rows are text only, in
 * the house selector style.
 */
import React from 'react';
import { Layers } from 'lucide-react';
import type { ParticleConfig } from '../types';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { SectionTitle } from './controlPanelPlayTabShared';
import { MATERIAL_CATALOG_ENTRIES } from '../lib/materialCatalog';
import { useT, useUiLanguage } from '../lib/i18n';

export const MaterialCatalogSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}> = ({ config, updateConfig }) => {
  const t = useT();
  const language = useUiLanguage();
  const selectedPreset = config.gpgpuMpmMaterialPreset ?? 0;
  return (
    <section>
      <SectionTitle icon={<Layers size={12} />}>{t('play.materials.title')}</SectionTitle>
      <p className="mb-3 text-[11px] leading-relaxed text-white/50">
        {t('play.materials.description')}
      </p>
      <div className="flex flex-wrap gap-x-3 gap-y-1.5">
        {MATERIAL_CATALOG_ENTRIES.map((entry) => {
          const selected = entry.preset === selectedPreset;
          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => updateConfig('gpgpuMpmMaterialPreset', entry.preset)}
              className={`px-2.5 py-1 text-[10px] tracking-wide transition-colors ${
                selected
                  ? 'font-semibold text-white underline decoration-white/70 underline-offset-4'
                  : 'text-white/45 hover:text-white/85'
              }`}
            >
              {language === 'en' ? entry.nameEn : entry.nameJa}
            </button>
          );
        })}
      </div>
    </section>
  );
};
