import React from 'react';

import { Toggle } from './controlPanelParts';
import {
  SCRIPT_TARGETS,
  hashScriptSource,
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
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { buildScriptBakeInputsForConfig, executeScriptBakeRun } from '../lib/gpgpuScriptBakeHost';
import { createDefaultScriptBakeRunner } from '../lib/gpgpuScriptBakeWorkerFactory';

const TARGET_LABELS: Record<GpgpuScriptTarget, string> = {
  attrBake: '属性ベイク',
  initialState: '初期状態生成',
  fieldBake: 'フィールドベイク',
  emitterList: '放出リスト生成',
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
export const ScriptBakeBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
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
            summary: `ベイク実行: 失敗 — 設定全体の検証: ${runValidation.error}`,
            outputHash: '',
          });
          return;
        }
        if (event.data.source !== sliceRef.current.gpgpuScriptSource) {
          lastEchoedRef.current = JSON.stringify(runSlice);
          updateConfig('gpgpuScriptSource', event.data.source);
        }
        setStatus('スクリプトベイクを実行中…');
        void (async () => {
          try {
            const inputs = buildScriptBakeInputsForConfig(configRef.current);
            const outcome = await executeScriptBakeRun({
              slice: runSlice,
              inputs,
              createRunner: createDefaultScriptBakeRunner,
            });
            if (outcome.ok) updateConfig('gpgpuScriptOutputHash', outcome.outputHash);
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
  }, [postToWindow, updateConfig]);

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
      setStatus('ポップアップがブロックされました。ブラウザのアドレスバー付近でこのサイトのポップアップを許可してから、もう一度押してください。');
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
        ベイク段の計算（属性ベイク／初期状態生成／検証支援）だけに使う Python スクリプトの受け皿です。ソースの編集・対象の選択・検証と結果の確認は別ウィンドウの著述面で行います（大きな編集面を格納に押し込まないため）。取り込み時に静的検査を行い、検査・実行に失敗した場合は直前の動作版のベイク出力を維持します。
      </div>
      <div className="mt-2 flex items-center justify-between">
        <span className="text-[11px] text-white/70">
          対象: {TARGET_LABELS[config.gpgpuScriptTarget]} ／ 出力ハッシュ: {config.gpgpuScriptOutputHash ? '記録あり' : '未記録'}
          {config.gpgpuScriptSource ? ` ／ ソース: ${hashScriptSource(config.gpgpuScriptSource).slice(0, 12)}…` : ' ／ ソース: 未記入'}
        </span>
        {windowOpen ? (
          <span className="flex gap-1">
            <button
              type="button"
              onClick={() => windowRef.current?.focus()}
              className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
            >
              著述ウィンドウへ
            </button>
            <button
              type="button"
              onClick={closeWindow}
              className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
            >
              閉じる
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={openWindow}
            className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
          >
            別ウィンドウで編集
          </button>
        )}
      </div>
      {status && <div className="mt-1 text-[11px] text-amber-300">{status}</div>}
      {!sliceValidation.ok && (
        <div className="mt-1 text-[9px] leading-relaxed text-red-300/90">
          現在の設定が検証で拒否されています: {sliceValidation.error}。ベイク側では最後に動いた版が立っています。
        </div>
      )}
      <div className="mt-1 text-[9px] text-white/35">
        対象の選択肢: {SCRIPT_TARGETS.map((t) => TARGET_LABELS[t]).join(' / ')}
      </div>
    </div>
  );
};
