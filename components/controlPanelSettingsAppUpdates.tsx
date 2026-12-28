/**
 * App Updates — the settings page's 環境 B18 pane body.
 *
 * #493 (2026-12-23): the 「アップデートと機能」 section. The entries
 * are data (lib/appUpdateNotes, one entry per shipped version,
 * newest first) and this component only reads them — per the
 * standing operation, each shipment adds one entry to the data and
 * the display form does not change. The feature list (#494) joins
 * this same pane later; it is not part of this unit.
 */
import React from 'react';
import { APP_UPDATE_ENTRIES } from '../lib/appUpdateNotes';
import { useUiLanguage } from '../lib/i18n';

export const AppUpdatesSection: React.FC = () => {
  const language = useUiLanguage();
  return (
    <div className="mg-settings-span">
      {APP_UPDATE_ENTRIES.map((entry) => (
        <article key={entry.version} className="border-b border-white/5 py-3">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h4 className="text-xs font-semibold tracking-wider text-white/90">v{entry.version}</h4>
            <span className="text-[10px] text-white/35">{entry.date}</span>
          </div>
          <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-white/60">
            {entry.items.map((item) => (
              <li key={item.en}>{language === 'en' ? item.en : item.ja}</li>
            ))}
          </ul>
        </article>
      ))}
    </div>
  );
};
