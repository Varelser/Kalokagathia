import React from 'react';
import { getExtensionRecord } from '../lib/gpgpuExtensionStore';
import { useExtensionRecords } from '../lib/useExtensionHooks';
import { parseExtensionWindowId } from '../lib/extensionWindow';
import { useT } from '../lib/i18n';

/**
 * Extension viewer window (EXT-2): shows one registered
 * package's manifest and items, read-only. The record comes
 * from the extension store (same origin), so what the window
 * shows is exactly what the host registered. A missing id
 * (removed after the window was opened, or a hand-typed URL)
 * is stated plainly — never a silent blank.
 */
export const ExtensionWindow: React.FC = () => {
  const t = useT();
  useExtensionRecords();
  const id = typeof window !== 'undefined' ? parseExtensionWindowId(window.location.search) : null;
  const record = id ? getExtensionRecord(id) : undefined;

  return (
    <div className="min-h-screen bg-[#101010] px-6 py-5 text-white">
      <div className="mb-4 flex items-baseline justify-between gap-4">
        <h1 className="text-sm font-semibold tracking-wider">{t('settings.extWindowTitle')}</h1>
        <button
          type="button"
          onClick={() => window.close()}
          className="text-xs text-white/60 underline-offset-4 hover:text-white"
        >
          {t('settings.extWindowClose')}
        </button>
      </div>
      {!record ? (
        <p className="text-xs leading-relaxed text-white/60">{t('settings.extWindowMissing')}</p>
      ) : (
        <div>
          <dl className="mb-5 grid grid-cols-[7rem_1fr] gap-y-1 text-xs">
            <dt className="text-white/45">ID</dt>
            <dd>{record.manifest.id}</dd>
            <dt className="text-white/45">{t('settings.extName')}</dt>
            <dd>{record.manifest.name} / {record.manifest.nameEn}</dd>
            <dt className="text-white/45">{t('settings.extVersion')}</dt>
            <dd>{record.manifest.version}</dd>
            <dt className="text-white/45">{t('settings.extKind')}</dt>
            <dd>{record.manifest.kind}</dd>
            <dt className="text-white/45">API</dt>
            <dd>{record.manifest.apiMin} – {record.manifest.apiMax}</dd>
            <dt className="text-white/45">{t('settings.extState')}</dt>
            <dd>{record.enabled ? t('settings.extEnabled') : t('settings.extDisabled')}</dd>
            <dt className="text-white/45">Hash</dt>
            <dd className="break-all">{record.contentHash}</dd>
          </dl>
          <div className="mb-2 text-[10px] uppercase tracking-widest font-medium text-white/65">
            {t('settings.extItems', { count: record.items.length })}
          </div>
          {record.items.map((item, i) => (
            <div key={i} className="mb-4 border-t border-white/10 pt-3">
              <div className="mb-1 text-xs font-medium text-white/90">{item.name}</div>
              {item.keys && item.keys.length > 0 && (
                <div className="mb-1 text-[11px] text-white/45">keys: {item.keys.join(', ')}</div>
              )}
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-[11px] leading-relaxed text-white/70">
                {JSON.stringify(item.data, null, 2)}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
