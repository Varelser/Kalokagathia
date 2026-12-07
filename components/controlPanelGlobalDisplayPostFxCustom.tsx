import React from 'react';

import { useT } from '../lib/i18n';
import { Toggle } from './controlPanelParts';
import {
  CUSTOM_POST_GLSL_EXAMPLE,
  customPostStageLabel,
  parseCustomPostStages,
  serializeCustomPostStages,
  useCustomPostGlslStatus,
} from '../lib/customPostGlsl';
import {
  POST_GLSL_REPLACEMENT_EXAMPLE,
  usePostGlslReplacementStatus,
} from '../lib/glslReplacementPoints';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';

// Custom Post GLSL (Phase BX): the panel block for the second
// GLSL injection point. Same shape as the Custom Force block —
// a draft textarea with an explicit Apply button, so a
// half-typed snippet never reaches the compile check — plus the
// luminance-lock toggle that belongs to this point's contract.
//
// Layer 1 WP11 phase D1: the snippet document may author
// several stages (`// @stage` blocks, executed in document
// order); the stage list below the textarea reorders them by
// rewriting the draft document (lib/customPostGlsl.ts
// serializeCustomPostStages), still behind the same Apply
// button. Phase D2/C: the point also has a full-fragment
// replacement form — the 著述形式 toggle switches the editor
// between the snippet stages and the replacement code, which
// IS the whole fragment (host declarations supplied; the code
// defines main and writes gl_FragColor). Each form keeps its
// own code key and its own status store.
export const CustomPostGlslBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const status = useCustomPostGlslStatus();
  const replaceStatus = usePostGlslReplacementStatus();
  const [draft, setDraft] = React.useState(config.postCustomGlslCode);
  const dirty = draft !== config.postCustomGlslCode;
  const [replaceDraft, setReplaceDraft] = React.useState(config.postCustomGlslReplacementCode);
  const replaceDirty = replaceDraft !== config.postCustomGlslReplacementCode;
  const parsedDraft = React.useMemo(() => parseCustomPostStages(draft), [draft]);
  const moveStage = (index: number, direction: -1 | 1) => {
    if (!parsedDraft.ok) return;
    const stages = [...parsedDraft.stages];
    const target = index + direction;
    if (target < 0 || target >= stages.length) return;
    [stages[index], stages[target]] = [stages[target], stages[index]];
    setDraft(serializeCustomPostStages(stages.map((stage, i) => ({ ...stage, index: i }))));
  };
  const replacement = config.postCustomGlslReplacementEnabled;
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Custom Post GLSL</div>
      <Toggle label="Custom Post GLSL (GLSL)" value={config.postCustomGlslEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('postCustomGlslEnabled', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.postFxCustom.description')}
      </div>
      {config.postCustomGlslEnabled && (
        <>
          <Toggle
            label={t('global.postFxCustom.authoringFormat')}
            value={replacement}
            options={[{ label: t('global.postFxCustom.formSnippet'), val: false }, { label: t('global.postFxCustom.formReplace'), val: true }]}
            onChange={(v) => updateConfig('postCustomGlslReplacementEnabled', v)}
          />
          {!replacement && (
            <>
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.postFxCustom.snippetNote')}
              </div>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                spellCheck={false}
                rows={7}
                className="mt-2 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
                placeholder={t('global.postFxCustom.snippetPlaceholder')}
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  onClick={() => updateConfig('postCustomGlslCode', draft)}
                  disabled={!dirty}
                  className="px-3 py-1.5 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
                >
                  {t('global.postFxCustom.apply')}
                </button>
                <button
                  onClick={() => setDraft(CUSTOM_POST_GLSL_EXAMPLE)}
                  className="px-3 py-1.5 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors"
                >
                  {t('global.postFxCustom.loadExample')}
                </button>
                {dirty && <span className="text-[10px] text-amber-200/80">{t('global.postFxCustom.unappliedChanges')}</span>}
              </div>
              {parsedDraft.ok && parsedDraft.stages.length >= 2 && (
                <div className="mt-3">
                  <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.postFxCustom.stageOrder')}</div>
                  {parsedDraft.stages.map((stage, index) => (
                    <div key={index} className="mt-1 flex items-center gap-2">
                      <span className="flex-1 text-[10px] text-white/75">
                        {index + 1}. {customPostStageLabel(stage)}
                        {stage.sampling && <span className="text-white/40">{t('global.postFxCustom.samplingContract')}</span>}
                      </span>
                      <button
                        onClick={() => moveStage(index, -1)}
                        disabled={index === 0}
                        className="px-2 py-0.5 rounded-full border border-white/25 text-white/80 text-[10px] hover:bg-white/10 transition-colors disabled:opacity-40"
                      >
                        ↑
                      </button>
                      <button
                        onClick={() => moveStage(index, 1)}
                        disabled={index === parsedDraft.stages.length - 1}
                        className="px-2 py-0.5 rounded-full border border-white/25 text-white/80 text-[10px] hover:bg-white/10 transition-colors disabled:opacity-40"
                      >
                        ↓
                      </button>
                    </div>
                  ))}
                  <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                    {t('global.postFxCustom.stageOrderNote')}
                  </div>
                </div>
              )}
              <Toggle
                label={t('global.postFxCustom.luminanceLock')}
                value={config.postCustomGlslLumaLock}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('postCustomGlslLumaLock', v)}
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.postFxCustom.lumaLockNote')}
              </div>
              {status.state === 'active' && <p className="mt-2 text-[10px] text-emerald-200/80">{t('global.postFxCustom.active')}</p>}
              {status.state === 'error' && (
                <p className="mt-2 text-[10px] leading-relaxed text-red-300/90">{t('global.postFxCustom.applyError', { message: status.message })}</p>
              )}
            </>
          )}
          {replacement && (
            <>
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.postFxCustom.replaceNote')}
              </div>
              <textarea
                value={replaceDraft}
                onChange={(event) => setReplaceDraft(event.target.value)}
                spellCheck={false}
                rows={9}
                className="mt-2 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
                placeholder={t('global.postFxCustom.replacePlaceholder')}
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  onClick={() => updateConfig('postCustomGlslReplacementCode', replaceDraft)}
                  disabled={!replaceDirty}
                  className="px-3 py-1.5 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
                >
                  {t('global.postFxCustom.apply')}
                </button>
                <button
                  onClick={() => setReplaceDraft(POST_GLSL_REPLACEMENT_EXAMPLE)}
                  className="px-3 py-1.5 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors"
                >
                  {t('global.postFxCustom.loadExample')}
                </button>
                {replaceDirty && <span className="text-[10px] text-amber-200/80">{t('global.postFxCustom.unappliedChanges')}</span>}
              </div>
              {replaceStatus.state === 'active' && <p className="mt-2 text-[10px] text-emerald-200/80">{t('global.postFxCustom.replaceActive')}</p>}
              {replaceStatus.state === 'error' && (
                <p className="mt-2 text-[10px] leading-relaxed text-red-300/90">{t('global.postFxCustom.applyError', { message: replaceStatus.message })}</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
