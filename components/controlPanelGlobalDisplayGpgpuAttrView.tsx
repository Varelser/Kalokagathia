import React from 'react';

import { useT } from '../lib/i18n';
import { Toggle } from './controlPanelParts';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { allColumnStats, rowValues, tableFromLastBake } from '../lib/attrView';
import { normalizeAttrNames } from '../lib/gpgpuAttributes';
import { getLastAttrBake, getLastAttrBakeExt } from '../lib/gpgpuGroupBridge';

/**
 * Attribute View (Foundation Ki-3, stage 1; Wave B wiring).
 *
 * Shows the most recent attribute bake — base slots 0..3 from
 * the group bridge plus extension slots 4..7 when the ext bake
 * was published — as per-slot statistics and the first rows of
 * values. Discipline (Ki-3 README): the table is rebuilt only
 * when the bake object changes (or the user asks for a
 * refresh); nothing is computed while the viewer is disabled,
 * and the canvas render is never touched.
 */
const ROW_LIMIT = 40;

const fmt = (v: number | null): string => {
  if (v === null || !Number.isFinite(v)) return '—';
  if (v !== 0 && (Math.abs(v) >= 10000 || Math.abs(v) < 0.001)) return v.toExponential(2);
  return String(Math.round(v * 10000) / 10000);
};

export const AttributeViewSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const enabled = config.gpgpuAttrDebuggerEnabled;
  const [refreshTick, setRefreshTick] = React.useState(0);
  const bake = enabled ? getLastAttrBake() : null;
  const ext = enabled ? getLastAttrBakeExt() : null;
  const names = normalizeAttrNames(config.gpgpuAttrNames);

  const view = React.useMemo(() => {
    if (!enabled || !bake) return null;
    const table = tableFromLastBake(bake, names, ext ? { data: ext.data, slotNames: ext.slotNames } : null);
    if (!table) return null;
    return { table, stats: allColumnStats(table) };
    // names/ext identity: names is rebuilt per render, so the
    // memo keys on the bake/ext objects and the refresh tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, bake, ext, refreshTick]);

  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">{t('global.gpgpuAttrView.heading')}</div>
      <Toggle
        label={t('global.gpgpuAttrView.debuggerLabel')}
        value={enabled}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => updateConfig('gpgpuAttrDebuggerEnabled', v)}
      />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuAttrView.description')}
      </div>
      {enabled && (
        <div className="mt-2">
          <button
            onClick={() => setRefreshTick((t) => t + 1)}
            className="px-3 py-1.5 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10"
          >
            {t('global.gpgpuAttrView.reload')}
          </button>
          {!bake && (
            <p className="mt-2 text-[11px] text-white/35">{t('global.gpgpuAttrView.noBake')}</p>
          )}
          {view && (
            <>
              <p className="mt-2 text-[11px] text-white/55">
                {t('global.gpgpuAttrView.particleSlotCount', { count: view.table.count.toLocaleString(), slots: view.table.slotNames.length })}
                {ext ? t('global.gpgpuAttrView.extIncluded') : t('global.gpgpuAttrView.extNotBaked')}
              </p>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-[10px] text-white/70">
                  <thead>
                    <tr className="text-left text-white/40">
                      <th className="pr-2 py-0.5 font-medium">{t('global.gpgpuAttrView.colSlot')}</th>
                      <th className="pr-2 py-0.5 font-medium">{t('global.gpgpuAttrView.colValid')}</th>
                      <th className="pr-2 py-0.5 font-medium">{t('global.gpgpuAttrView.colMin')}</th>
                      <th className="pr-2 py-0.5 font-medium">{t('global.gpgpuAttrView.colMax')}</th>
                      <th className="pr-2 py-0.5 font-medium">{t('global.gpgpuAttrView.colMean')}</th>
                      <th className="py-0.5 font-medium">{t('global.gpgpuAttrView.colMedian')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.stats.map((s) => (
                      <tr key={s.slot} className="border-t border-white/5">
                        <td className="pr-2 py-0.5">{s.slot + 1}: {s.name}</td>
                        <td className="pr-2 py-0.5">{s.valid.toLocaleString()}</td>
                        <td className="pr-2 py-0.5">{fmt(s.min)}</td>
                        <td className="pr-2 py-0.5">{fmt(s.max)}</td>
                        <td className="pr-2 py-0.5">{fmt(s.mean)}</td>
                        <td className="py-0.5">{fmt(s.median)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-[10px] text-white/55">
                  <thead>
                    <tr className="text-left text-white/40">
                      <th className="pr-2 py-0.5 font-medium">#</th>
                      {view.table.slotNames.map((n, s) => (
                        <th key={s} className="pr-2 py-0.5 font-medium">{n}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: Math.min(ROW_LIMIT, view.table.count) }, (_, i) => (
                      <tr key={i} className="border-t border-white/5">
                        <td className="pr-2 py-0.5 text-white/35">{i}</td>
                        {rowValues(view.table, i).map((v, s) => (
                          <td key={s} className="pr-2 py-0.5">{fmt(v)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {view.table.count > ROW_LIMIT && (
                <p className="mt-1 text-[9px] text-white/35">{t('global.gpgpuAttrView.rowLimitNote', { limit: ROW_LIMIT })}</p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
