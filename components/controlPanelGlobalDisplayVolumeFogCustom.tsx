import React from 'react';

import { useT } from '../lib/i18n';
import { Toggle } from './controlPanelParts';
import {
  VOLUME_FOG_GLSL_EXAMPLE,
  useVolumeFogGlslStatus,
} from '../lib/volumeFogGlsl';
import {
  VOLUME_FOG_REPLACEMENT_EXAMPLE,
  useVolumeFogReplacementStatus,
} from '../lib/glslReplacementPoints';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';

// Volume Fog Fragment GLSL (Phase CE): the panel block for the
// fifth GLSL injection point. Same shape as the other GLSL
// blocks — a draft textarea with an explicit Apply button, so
// a half-typed snippet never reaches the compile check.
//
// Layer 1 WP11 phase D2/C: the point also has a full-fragment
// replacement form — the 著述形式 toggle switches the editor
// between the snippet and the replacement code, which IS the
// whole fragment on every slice (host declarations supplied;
// the code defines main and writes gl_FragColor). Each form
// keeps its own code key and its own status store.
export const VolumeFogGlslBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const status = useVolumeFogGlslStatus();
  const replaceStatus = useVolumeFogReplacementStatus();
  const [draft, setDraft] = React.useState(config.volumeFogGlslCode);
  const dirty = draft !== config.volumeFogGlslCode;
  const [replaceDraft, setReplaceDraft] = React.useState(config.volumeFogGlslReplacementCode);
  const replaceDirty = replaceDraft !== config.volumeFogGlslReplacementCode;
  const replacement = config.volumeFogGlslReplacementEnabled;
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Volume Fog GLSL</div>
      <Toggle label="Volume Fog Fragment (GLSL)" value={config.volumeFogGlslEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('volumeFogGlslEnabled', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.volumeFogCustom.description')}
      </div>
      {config.volumeFogGlslEnabled && (
        <>
          <Toggle
            label={t('global.volumeFogCustom.authoringFormat')}
            value={replacement}
            options={[{ label: t('global.volumeFogCustom.formSnippet'), val: false }, { label: t('global.volumeFogCustom.formReplace'), val: true }]}
            onChange={(v) => updateConfig('volumeFogGlslReplacementEnabled', v)}
          />
          {!replacement && (
            <>
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.volumeFogCustom.snippetNote')}
              </div>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                spellCheck={false}
                rows={7}
                className="mt-2 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
                placeholder={t('global.volumeFogCustom.snippetPlaceholder')}
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  onClick={() => updateConfig('volumeFogGlslCode', draft)}
                  disabled={!dirty}
                  className="px-3 py-1.5 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
                >
                  {t('global.volumeFogCustom.apply')}
                </button>
                <button
                  onClick={() => setDraft(VOLUME_FOG_GLSL_EXAMPLE)}
                  className="px-3 py-1.5 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors"
                >
                  {t('global.volumeFogCustom.loadExample')}
                </button>
                {dirty && <span className="text-[10px] text-amber-200/80">{t('global.volumeFogCustom.unappliedChanges')}</span>}
              </div>
              {status.state === 'active' && <p className="mt-2 text-[10px] text-emerald-200/80">{t('global.volumeFogCustom.active')}</p>}
              {status.state === 'error' && (
                <p className="mt-2 text-[10px] leading-relaxed text-red-300/90">{t('global.volumeFogCustom.applyError', { message: status.message })}</p>
              )}
            </>
          )}
          {replacement && (
            <>
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.volumeFogCustom.replaceNote')}
              </div>
              <textarea
                value={replaceDraft}
                onChange={(event) => setReplaceDraft(event.target.value)}
                spellCheck={false}
                rows={9}
                className="mt-2 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
                placeholder={t('global.volumeFogCustom.replacePlaceholder')}
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  onClick={() => updateConfig('volumeFogGlslReplacementCode', replaceDraft)}
                  disabled={!replaceDirty}
                  className="px-3 py-1.5 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
                >
                  {t('global.volumeFogCustom.apply')}
                </button>
                <button
                  onClick={() => setReplaceDraft(VOLUME_FOG_REPLACEMENT_EXAMPLE)}
                  className="px-3 py-1.5 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors"
                >
                  {t('global.volumeFogCustom.loadExample')}
                </button>
                {replaceDirty && <span className="text-[10px] text-amber-200/80">{t('global.volumeFogCustom.unappliedChanges')}</span>}
              </div>
              {replaceStatus.state === 'active' && <p className="mt-2 text-[10px] text-emerald-200/80">{t('global.volumeFogCustom.replaceActive')}</p>}
              {replaceStatus.state === 'error' && (
                <p className="mt-2 text-[10px] leading-relaxed text-red-300/90">{t('global.volumeFogCustom.applyError', { message: replaceStatus.message })}</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
