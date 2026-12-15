import React from 'react';

import { Toggle } from './controlPanelParts';
import {
  SCRIPT_TARGETS,
  hashScriptSource,
  scriptAttrDeclaredChannels,
  validateScriptConfig,
  type GpgpuScriptConfigSlice,
  type GpgpuScriptTarget,
} from '../lib/gpgpuScriptBake';
import {
  SCRIPT_BAKE_WINDOW_NAME,
  buildScriptBakeWindowSlice,
  buildScriptBakeWindowUrl,
  createScriptBakeWindowSessionId,
  isScriptBakeWindowClientMessage,
  pickScriptBakeWindowPatch,
  scriptBakeWindowFeatures,
  type ScriptBakeWindowHostMessage,
} from '../lib/scriptBakeWindow';
import { t as tText, useT, type UiStringId } from '../lib/i18n';
import type { GlobalDisplayScriptBakeSectionProps } from './controlPanelGlobalDisplayEffectsShared';
import { buildScriptBakeInputsForConfig, executeScriptBakeRun } from '../lib/gpgpuScriptBakeHost';
import { createDefaultScriptBakeRunner } from '../lib/gpgpuScriptBakeWorkerFactory';

const TARGET_LABELS: Record<GpgpuScriptTarget, UiStringId> = {
  attrBake: 'global.gpgpuScriptBake.targetAttrBake',
  initialState: 'global.gpgpuScriptBake.targetInitialState',
  fieldBake: 'global.gpgpuScriptBake.targetFieldBake',
  emitterList: 'global.gpgpuScriptBake.targetEmitterList',
};

// Script bake (Layer 1 WP11, phases B/C + the authoring
// window unit): the panel side is now a SUMMARY only —
// whether the script is enabled, its target, and whether
// an output hash is recorded — plus the entry to the
// authoring window (components/ScriptBakeWindow.tsx),
// where the source editing, the checks and the results
// live. This component is also the host side of the
// window bridge: it owns the config, validates every
// patch through the script contract (an invalid merged
// slice is refused and the standing slice is echoed
// back), and echoes external changes to the window.
//
// The script's role is bake-stage computation only; it
// never enters a real-time shader path. Running the
// script (the Worker) is wired from the authoring window
// through this host (SCRIPT-WINDOW stage 2): the window
// asks, the host builds the inputs from the config's own
// initial data, runs the bake, records the output hash
// in the config, and returns the result to the window.
export const ScriptBakeBlock: React.FC<GlobalDisplayScriptBakeSectionProps> = ({ config, stampScriptBakeOutputHash, updateConfig }) => {
  const t = useT();
  const slice: GpgpuScriptConfigSlice = {
    gpgpuScriptEnabled: config.gpgpuScriptEnabled,
    gpgpuScriptTarget: config.gpgpuScriptTarget,
    gpgpuScriptSource: config.gpgpuScriptSource,
    gpgpuScriptSeed: config.gpgpuScriptSeed,
    gpgpuScriptFormatVersion: config.gpgpuScriptFormatVersion,
    gpgpuScriptOutputHash: config.gpgpuScriptOutputHash,
  };
  const sliceValidation = validateScriptConfig(slice);
  const [windowOpen, setWindowOpen] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const windowRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const openRef = React.useRef(false);
  const sliceRef = React.useRef(slice);
  sliceRef.current = slice;
  const configRef = React.useRef(config);
  configRef.current = config;
  const lastEchoedRef = React.useRef<string | null>(null);

  const postToWindow = React.useCallback((message: ScriptBakeWindowHostMessage) => {
    const target = windowRef.current;
    if (!target || target.closed || typeof window === 'undefined') return;
    target.postMessage(message, window.location.origin);
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isScriptBakeWindowClientMessage(event.data)) return;
      if (event.data.sessionId !== sessionRef.current) return;
      if (event.data.type === 'script-bake-window-ready') {
        lastEchoedRef.current = JSON.stringify(sliceRef.current);
        postToWindow({
          type: 'script-bake-window-connect',
          sessionId: event.data.sessionId,
          slice: buildScriptBakeWindowSlice(sliceRef.current),
        });
      } else if (event.data.type === 'script-bake-window-patch') {
        const patch = pickScriptBakeWindowPatch(event.data.patch);
        const merged: GpgpuScriptConfigSlice = { ...sliceRef.current, ...patch };
        const validation = validateScriptConfig(merged);
        if (!validation.ok) {
          // Refused: the standing slice is echoed back so
          // the window shows what actually stands.
          postToWindow({
            type: 'script-bake-window-slice',
            sessionId: event.data.sessionId,
            slice: buildScriptBakeWindowSlice(sliceRef.current),
          });
          return;
        }
        lastEchoedRef.current = JSON.stringify(merged);
        if (patch.gpgpuScriptEnabled !== undefined) updateConfig('gpgpuScriptEnabled', patch.gpgpuScriptEnabled);
        if (patch.gpgpuScriptTarget !== undefined) updateConfig('gpgpuScriptTarget', patch.gpgpuScriptTarget);
        if (patch.gpgpuScriptSource !== undefined) updateConfig('gpgpuScriptSource', patch.gpgpuScriptSource);
        if (patch.gpgpuScriptSeed !== undefined) updateConfig('gpgpuScriptSeed', patch.gpgpuScriptSeed);
      } else if (event.data.type === 'script-bake-window-run-bake') {
        // SCRIPT-WINDOW stage 2: the window asks for a
        // Worker bake of the draft it shows. The executed
        // source stands in the config first (through the
        // same validation as a patch), then the host runs
        // the bake and returns the result.
        const sessionId = event.data.sessionId;
        const runSlice: GpgpuScriptConfigSlice = { ...sliceRef.current, gpgpuScriptSource: event.data.source };
        const runValidation = validateScriptConfig(runSlice);
        if (!runValidation.ok) {
          postToWindow({
            type: 'script-bake-window-bake-result',
            sessionId,
            ok: false,
            summary: tText('global.gpgpuScriptBake.bakeRunValidationError', { error: runValidation.error }),
            outputHash: '',
          });
          return;
        }
        if (!runSlice.gpgpuScriptEnabled) {
          // #250: a run never starts while the script stands
          // disabled — its plan would resolve to null and the
          // bake could only fail, and a completion landing
          // from a disabled start must never be stamped.
          // Refuse up front, in the same result shape as a
          // validation refusal.
          postToWindow({
            type: 'script-bake-window-bake-result',
            sessionId,
            ok: false,
            summary: 'ベイク実行: 失敗 — スクリプトベイクが無効（Off）のため、実行を開始しませんでした',
            outputHash: '',
          });
          return;
        }
        if (event.data.source !== sliceRef.current.gpgpuScriptSource) {
          lastEchoedRef.current = JSON.stringify(runSlice);
          updateConfig('gpgpuScriptSource', event.data.source);
        }
        setStatus(tText('global.gpgpuScriptBake.running'));
        void (async () => {
          try {
            const inputs = buildScriptBakeInputsForConfig(configRef.current);
            const outcome = await executeScriptBakeRun({
              slice: runSlice,
              inputs,
              declaredChannels: scriptAttrDeclaredChannels(configRef.current.gpgpuAttrDefinitions),
              createRunner: createDefaultScriptBakeRunner,
            });
            if (outcome.ok) {
              // #250: the completion stamp goes through the
              // guarded stamp, never a bare updateConfig —
              // the belonging judgment runs inside setConfig's
              // functional form against the LATEST standing
              // config and is the store's one judgment
              // (scriptBakeBelongsTo). The provenance is the
              // slice this run actually executed (runSlice).
              // A bake that no longer belongs (a mid-flight
              // swap of enabled / source / target / seed)
              // leaves the standing config's hash untouched;
              // the window still receives the run's own
              // result below, exactly as before.
              stampScriptBakeOutputHash(outcome.outputHash, {
                sourceHash: hashScriptSource(runSlice.gpgpuScriptSource),
                target: runSlice.gpgpuScriptTarget,
                seed: runSlice.gpgpuScriptSeed,
              });
            }
            setStatus(outcome.summary.split('\n')[0] ?? '');
            postToWindow({
              type: 'script-bake-window-bake-result',
              sessionId,
              ok: outcome.ok,
              summary: outcome.summary,
              outputHash: outcome.outputHash,
            });
          } catch (error) {
            // buildScriptBakeInputsForConfig sits outside
            // executeScriptBakeRun's never-throws contract:
            // a throw here must still answer the window, or
            // its bake button stays disabled (audit 2-4).
            const message = error instanceof Error ? error.message : String(error);
            setStatus(`スクリプトベイクに失敗しました: ${message}`);
            postToWindow({
              type: 'script-bake-window-bake-result',
              sessionId,
              ok: false,
              summary: `ベイク実行: 失敗 — ${message}`,
              outputHash: '',
            });
          }
        })();
      } else if (event.data.type === 'script-bake-window-closed') {
        openRef.current = false;
        setWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToWindow, stampScriptBakeOutputHash, updateConfig]);

  const sliceJson = JSON.stringify(slice);
  React.useEffect(() => {
    if (!windowOpen) return;
    if (lastEchoedRef.current === sliceJson) return;
    lastEchoedRef.current = sliceJson;
    if (!sessionRef.current) return;
    postToWindow({
      type: 'script-bake-window-slice',
      sessionId: sessionRef.current,
      slice: buildScriptBakeWindowSlice(sliceRef.current),
    });
  }, [windowOpen, sliceJson, postToWindow]);

  React.useEffect(() => {
    if (!windowOpen) return;
    const timer = window.setInterval(() => {
      if (windowRef.current?.closed) {
        openRef.current = false;
        setWindowOpen(false);
      }
    }, 600);
    return () => window.clearInterval(timer);
  }, [windowOpen]);

  const openWindow = () => {
    if (typeof window === 'undefined') return;
    const existing = windowRef.current;
    if (existing && !existing.closed) {
      existing.focus();
      return;
    }
    const sessionId = sessionRef.current ?? createScriptBakeWindowSessionId();
    sessionRef.current = sessionId;
    const popup = window.open(
      buildScriptBakeWindowUrl(window.location.href, sessionId),
      SCRIPT_BAKE_WINDOW_NAME,
      scriptBakeWindowFeatures(),
    );
    if (!popup) {
      setStatus(tText('global.gpgpuScriptBake.popupBlocked'));
      return;
    }
    windowRef.current = popup;
    lastEchoedRef.current = null;
    openRef.current = true;
    setWindowOpen(true);
    setStatus('');
    popup.focus();
  };

  const closeWindow = () => {
    windowRef.current?.close();
    openRef.current = false;
    setWindowOpen(false);
  };

  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Script Bake (Python / C1)</div>
      <Toggle label="Script Bake (Python)" value={config.gpgpuScriptEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuScriptEnabled', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuScriptBake.description')}
      </div>
      <div className="mt-2 flex items-center justify-between">
        <span className="text-[11px] text-white/70">
          {t('global.gpgpuScriptBake.targetLabel')} {t(TARGET_LABELS[config.gpgpuScriptTarget])} ／ {t('global.gpgpuScriptBake.outputHashLabel')} {config.gpgpuScriptOutputHash ? t('global.gpgpuScriptBake.hashRecorded') : t('global.gpgpuScriptBake.hashNotRecorded')}
          {config.gpgpuScriptSource ? ` ／ ${t('global.gpgpuScriptBake.sourceHash', { hash: hashScriptSource(config.gpgpuScriptSource).slice(0, 12) })}` : ` ／ ${t('global.gpgpuScriptBake.sourceEmpty')}`}
        </span>
        {windowOpen ? (
          <span className="flex gap-1">
            <button
              type="button"
              onClick={() => windowRef.current?.focus()}
              className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
            >
              {t('global.gpgpuScriptBake.toAuthoringWindow')}
            </button>
            <button
              type="button"
              onClick={closeWindow}
              className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
            >
              {t('global.gpgpuScriptBake.close')}
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={openWindow}
            className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
          >
            {t('global.gpgpuScriptBake.editInWindow')}
          </button>
        )}
      </div>
      {status && <div className="mt-1 text-[11px] text-amber-300">{status}</div>}
      {!sliceValidation.ok && (
        <div className="mt-1 text-[9px] leading-relaxed text-red-300/90">
          {t('global.gpgpuScriptBake.validationRefused', { error: sliceValidation.error ?? '' })}
        </div>
      )}
      <div className="mt-1 text-[9px] text-white/35">
        {t('global.gpgpuScriptBake.targetOptionsLabel')} {SCRIPT_TARGETS.map((target) => t(TARGET_LABELS[target])).join(' / ')}
      </div>
    </div>
  );
};
