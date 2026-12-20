import React from 'react';
import type { ParticleConfig } from '../types';
import type { UpdateConfig } from './controlPanelTabsShared';
import { Toggle } from './controlPanelPartsInputs';
import { useT, useUiLanguage } from '../lib/i18n';
import { DEFAULT_CONFIG } from '../lib/appStateConfigDefaults';
import {
  EXTENSION_PERSIST_FAILED_MESSAGE,
  registerExtensionPackage,
  removeExtension,
  setExtensionEnabledDetailed,
} from '../lib/gpgpuExtensionStore';
import { useExtensionRecords } from '../lib/useExtensionHooks';
import { buildExtensionWindowUrl, EXTENSION_WINDOW_NAME } from '../lib/extensionWindow';

const KNOWN_KEYS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_CONFIG as unknown as Record<string, unknown>));

/**
 * Settings page "Extensions" section (EXT-2, EXT-METHOD-DESIGN):
 * the management surface for the extension acceptance method.
 * The master switch is the product key gpgpuExtensionsEnabled
 * (default off — with it off, no extension is referenced,
 * whatever the store holds). Registration never enables:
 * enabling is the explicit per-record act below. Intake
 * failures are listed with their reasons — never silent.
 */
export const SettingsExtensionsSection: React.FC<{
  config: ParticleConfig;
  updateConfig: UpdateConfig;
}> = ({ config, updateConfig }) => {
  const t = useT();
  const language = useUiLanguage();
  const records = useExtensionRecords();
  const [loadErrors, setLoadErrors] = React.useState<string[]>([]);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const masterOn = config.gpgpuExtensionsEnabled === true;

  const onFile = (file: File | null) => {
    if (!file) return;
    void file.text().then((text) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        setLoadErrors([t('settings.extLoadNotJson')]);
        return;
      }
      const result = registerExtensionPackage(parsed, KNOWN_KEYS);
      setLoadErrors(result.ok ? [] : result.errors);
    });
  };

  return (
    <div>
      <div data-settings-anchor="env-gpgpuExtensionsEnabled">
        <Toggle
          label={t('settings.extMasterLabel')}
          value={masterOn}
          options={[
            { label: t('common.off'), val: false },
            { label: t('common.on'), val: true },
          ]}
          onChange={(val) => updateConfig('gpgpuExtensionsEnabled', val)}
        />
      </div>
      <p className="mb-3 text-[11px] leading-relaxed text-white/50">{t('settings.extBody')}</p>

      <div className="mb-3">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="text-xs text-white/70 underline-offset-4 hover:text-white"
        >
          {t('settings.extLoad')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => { onFile(e.target.files?.[0] ?? null); e.target.value = ''; }}
        />
      </div>
      {loadErrors.length > 0 && (
        <ul className="mb-3 list-disc pl-5 text-[11px] leading-relaxed text-red-300">
          {loadErrors.map((err, i) => <li key={i}>{err}</li>)}
        </ul>
      )}

      {records.length === 0 ? (
        <p className="text-[11px] text-white/40">{t('settings.extEmpty')}</p>
      ) : (
        <div>
          {records.map((record) => (
            <div key={record.manifest.id} className="mb-3 border-t border-white/10 pt-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-xs font-medium text-white/90">
                  {language === 'en' ? record.manifest.nameEn : record.manifest.name}
                </span>
                <span className="text-[11px] text-white/45">{record.manifest.id}</span>
                <span className="text-[11px] text-white/45">v{record.manifest.version}</span>
                <span className="text-[11px] text-white/45">{record.manifest.kind}</span>
                <span className="text-[11px] text-white/60">
                  {record.enabled ? t('settings.extEnabled') : t('settings.extDisabled')}
                  {!masterOn && record.enabled ? ` (${t('settings.extMasterOffNote')})` : ''}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-4">
                <button
                  type="button"
                  onClick={() => {
                    const result = setExtensionEnabledDetailed(record.manifest.id, !record.enabled);
                    if (result.ok) setLoadErrors([]);
                    else setLoadErrors([result.reason === 'hash-mismatch' ? t('settings.extEnableHashMismatch') : EXTENSION_PERSIST_FAILED_MESSAGE]);
                  }}
                  className="text-xs text-white/70 underline-offset-4 hover:text-white"
                >
                  {record.enabled ? t('settings.extDisable') : t('settings.extEnable')}
                </button>
                <button
                  type="button"
                  onClick={() => { window.open(buildExtensionWindowUrl(record.manifest.id), EXTENSION_WINDOW_NAME); }}
                  className="text-xs text-white/70 underline-offset-4 hover:text-white"
                >
                  {t('settings.extView')}
                </button>
                <button
                  type="button"
                  onClick={() => setLoadErrors(removeExtension(record.manifest.id) ? [] : [EXTENSION_PERSIST_FAILED_MESSAGE])}
                  className="text-xs text-white/70 underline-offset-4 hover:text-white"
                >
                  {t('settings.extRemove')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
