/**
 * Keyboard Shortcuts — the settings page's 環境 B9 pane body.
 *
 * UI-RELOC-2 (2026-12-20): moved here from the Play (Home) tab
 * (formerly KeyboardShortcutsSection in controlPanelPlayTabGraph.tsx)
 * under the approved Home→Settings relocation (杉承認; the stage-5
 * "no panel section is removed by this page" design was changed for
 * this section, following UI-RELOC-1). The component body — the
 * static shortcut reference list — is unchanged from the Play tab
 * form: same strings (play.graph.*), no state, no writes.
 */
import React from 'react';
import { Keyboard } from 'lucide-react';
import { useT } from '../lib/i18n';
import { SectionTitle } from './controlPanelPlayTabShared';

export const KeyboardShortcutsSection: React.FC = () => {
  const t = useT();
  return (
  <section>
    <SectionTitle icon={<Keyboard size={12} />}>{t('play.graph.shortcutsTitle')}</SectionTitle>
    <ul className="space-y-1.5 text-[11px] leading-relaxed text-white/55">
      <li><span className="font-mono text-white/85">Space</span> — {t('play.graph.shortcutPlayPause')}</li>
      <li><span className="font-mono text-white/85">[</span> / <span className="font-mono text-white/85">]</span> — {t('play.graph.shortcutPrevNext')}</li>
      <li><span className="font-mono text-white/85">F</span> — {t('play.graph.shortcutFullscreen')}</li>
      <li><span className="font-mono text-white/85">B</span> — {t('play.graph.shortcutSheet')}</li>
    </ul>
    <p className="mt-3 text-[11px] leading-relaxed text-white/45">
      {t('play.graph.shortcutNote')}
    </p>
  </section>
  );
};
