import React from 'react';

import { useT } from '../lib/i18n';
import type { GlobalDisplayScriptBakeSectionProps } from './controlPanelGlobalDisplayEffectsShared';
import { GlobalDisplayGpgpuForcesCoreSection } from './controlPanelGlobalDisplayGpgpuForcesCore';
import { GlobalDisplayGpgpuForcesMorphSection } from './controlPanelGlobalDisplayGpgpuForcesMorph';
import { GlobalDisplayGpgpuForcesAuxColorSection } from './controlPanelGlobalDisplayGpgpuForcesAuxColor';
import { GlobalDisplayGpgpuForcesMapsSection } from './controlPanelGlobalDisplayGpgpuForcesMaps';
import { GpgpuForceOrderGraph } from './controlPanelGpgpuForceOrderGraph';

// TD §7 stage 2 (Phase 34): the forces unit coexists as the
// classic slider sections (節) and the force-order graph
// (グラフ), switched here at the unit level — the same
// coexistence pattern as the Audio tab in stage 1.
const FORCES_VIEW_STORAGE_KEY = 'kalokagathia.gpgpuForcesView.v1';
type ForcesView = 'panel' | 'graph';
const loadForcesView = (): ForcesView => {
  try {
    return localStorage.getItem(FORCES_VIEW_STORAGE_KEY) === 'graph' ? 'graph' : 'panel';
  } catch {
    return 'panel';
  }
};

export const GlobalDisplayGpgpuForcesSection: React.FC<GlobalDisplayScriptBakeSectionProps> = ({
  config,
  stampScriptBakeOutputHash,
  updateConfig,
}) => {
  const t = useT();
  const [view, setView] = React.useState<ForcesView>(loadForcesView);
  const changeView = (next: ForcesView) => {
    setView(next);
    try { localStorage.setItem(FORCES_VIEW_STORAGE_KEY, next); } catch { /* storage unavailable */ }
  };
  // A settings-search reveal aimed at this tab cannot land while
  // the forces unit shows the graph (the rows are not rendered).
  // Switch this visit to the panel view so the reveal finds its
  // row; the stored preference is left untouched, so the graph
  // comes back on the next mount exactly as saved.
  React.useEffect(() => {
    if (view !== 'graph') return;
    const onReveal = (e: Event) => {
      const d = (e as CustomEvent).detail as { tab?: string } | undefined;
      if (d?.tab === 'global') setView('panel');
    };
    window.addEventListener('kalokagathia:reveal-setting', onReveal);
    return () => window.removeEventListener('kalokagathia:reveal-setting', onReveal);
  }, [view]);
  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <span className="text-[10px] uppercase tracking-widest text-white/45">{t('global.gpgpuForces.viewLabel')}</span>
        <span className="flex items-center gap-1 rounded-md bg-[#171717] p-1" title={t('global.gpgpuForces.viewTitle')}>
          {(['panel', 'graph'] as ForcesView[]).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => changeView(v)}
              className={`rounded px-2.5 py-1 text-[10px] tracking-wider transition-colors ${
                view === v ? 'bg-white/[0.14] text-white' : 'text-[#a3a3a3] hover:text-white'
              }`}
            >
              {v === 'panel' ? t('tabs.viewPanel') : t('tabs.viewGraph')}
            </button>
          ))}
        </span>
      </div>
      {view === 'graph' ? (
        <>
          <div className="mb-4 flex items-center gap-3 rounded-md bg-[#171717] px-3 py-2">
            <span className="flex-1 text-[11px] leading-relaxed text-white/60">
              スライダ設定（Life System・N-Body Gravity など）は節表示にあります。
            </span>
            <button
              type="button"
              onClick={() => changeView('panel')}
              className="rounded bg-white/[0.14] px-2.5 py-1 text-[10px] tracking-wider text-white transition-colors hover:bg-white/[0.22]"
            >
              節で開く
            </button>
          </div>
          <GpgpuForceOrderGraph config={config} updateConfig={updateConfig} />
        </>
      ) : (
        <>
          <GlobalDisplayGpgpuForcesCoreSection config={config} updateConfig={updateConfig} />
          <GlobalDisplayGpgpuForcesMorphSection config={config} updateConfig={updateConfig} />
          <GlobalDisplayGpgpuForcesAuxColorSection config={config} updateConfig={updateConfig} />
          <GlobalDisplayGpgpuForcesMapsSection config={config} updateConfig={updateConfig} stampScriptBakeOutputHash={stampScriptBakeOutputHash} />
        </>
      )}
    </>
  );
};
