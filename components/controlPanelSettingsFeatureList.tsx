/**
 * Feature list — the feature-list part of the settings page's
 * 環境 B18 pane (「アップデートと機能」), below the update entries.
 *
 * #494 (2026-12-24): the list is generated from the app's registered
 * data by lib/appFeatureList (preset-shelf tag derivation, the
 * solver-family / render-mode / operator / parameter registries) and
 * this component only renders the generated groups — it holds no
 * feature names of its own, so the list cannot drift from the
 * registries. The preset tags are derived from the starter library,
 * which loads lazily as elsewhere in the app; until it arrives the
 * tag group is simply absent and appears once the data is there.
 * #493's update entries (lib/appUpdateNotes and its component) are
 * untouched by this unit.
 */
import React, { useMemo } from 'react';
import { APP_FEATURE_LIST_TITLE, buildAppFeatureListFromRegistries } from '../lib/appFeatureList';
import { useUiLanguage } from '../lib/i18n';
import { useStarterPresetLibrary } from '../lib/lazyStarterLibrary';

export const AppFeatureListSection: React.FC<{ isPublicLibrary: boolean }> = ({ isPublicLibrary }) => {
  const language = useUiLanguage();
  const starterLibrary = useStarterPresetLibrary(!isPublicLibrary);
  const groups = useMemo(
    () => buildAppFeatureListFromRegistries(starterLibrary?.presets ?? []),
    [starterLibrary],
  );
  const separator = language === 'en' ? ', ' : '、';
  return (
    <div className="mg-settings-span">
      <h4 className="py-3 text-xs font-semibold tracking-wider text-white/90">
        {language === 'en' ? APP_FEATURE_LIST_TITLE.en : APP_FEATURE_LIST_TITLE.ja}
      </h4>
      {groups.filter((group) => group.items.length > 0).map((group) => (
        <article key={group.id} className="border-b border-white/5 py-3">
          <h5 className="text-[11px] font-semibold tracking-wider text-white/80">
            {language === 'en' ? group.title.en : group.title.ja}
          </h5>
          <p className="mt-2 text-[11px] leading-relaxed text-white/60">
            {group.items.join(separator)}
          </p>
        </article>
      ))}
    </div>
  );
};
