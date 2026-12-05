import React from 'react';
import {
  GpgpuScriptBakeStore,
  SCRIPT_CONFIG_DEFAULTS,
  SCRIPT_FORMAT_VERSION,
  SCRIPT_SOURCE_MAX_LENGTH,
  SCRIPT_TARGETS,
  hashScriptSource,
  staticCheckScript,
  validateScriptConfig,
  type GpgpuScriptConfigSlice,
  type GpgpuScriptTarget,
} from '../lib/gpgpuScriptBake';
import {
  SCRIPT_BAKE_WINDOW_SESSION_PARAM,
  isScriptBakeWindowHostMessage,
  type ScriptBakeWindowClientMessage,
  type ScriptBakeWindowPatch,
} from '../lib/scriptBakeWindow';

const TARGET_LABELS: Record<GpgpuScriptTarget, string> = {
  attrBake: '属性ベイク',
  initialState: '初期状態生成',
  fieldBake: 'フィールドベイク',
  emitterList: '放出リスト生成',
};

// If the host never answers a bake request (its tab was
// closed, reloaded, or its handler threw), the bake button
// must not stay disabled forever (audit 2-4).
const BAKE_RESULT_TIMEOUT_MS = 120000;

/**
 * Script bake authoring window (script bundle, authoring
 * window unit): the standalone window that authors the six
 * gpgpuScript* keys. The host (the Script Bake block) owns
 * the config; this window edits the slice and sends patches
 * back, per lib/scriptBakeWindow.ts.
 *
 * The window shows the foundation's results — the static
 * check, the whole-slice validation, the recorded hashes —
 * and names the standing state plainly: while the current
 * slice fails validation, the last working version is what
 * stands. The validation pass runs locally; the Worker
 * bake runs on the host side at the window's request
 * (SCRIPT-WINDOW stage 2) and its result returns here.
 */
export const ScriptBakeWindow: React.FC = () => {
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'script-bake-window-local';
    return new URLSearchParams(window.location.search).get(SCRIPT_BAKE_WINDOW_SESSION_PARAM) ?? 'script-bake-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);
  const [connected, setConnected] = React.useState(!hasOpener);
  const [slice, setSlice] = React.useState<GpgpuScriptConfigSlice>({ ...SCRIPT_CONFIG_DEFAULTS });
  const [draft, setDraft] = React.useState(SCRIPT_CONFIG_DEFAULTS.gpgpuScriptSource);
  const [runResult, setRunResult] = React.useState<string | null>(null);
  const [bakeRunning, setBakeRunning] = React.useState(false);
  const bakeTimerRef = React.useRef<number | null>(null);
  const lastSliceRef = React.useRef<string>('');
  const draftDirtyRef = React.useRef(false);

  const postToHost = React.useCallback((message: ScriptBakeWindowClientMessage) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  const sendPatch = React.useCallback((patch: ScriptBakeWindowPatch) => {
    setSlice((current) => ({ ...current, ...patch }));
    postToHost({ type: 'script-bake-window-patch', sessionId, patch });
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isScriptBakeWindowHostMessage(event.data)) return;
      if (event.data.sessionId !== sessionId) return;
      if (event.data.type === 'script-bake-window-bake-result') {
        if (bakeTimerRef.current !== null) {
          window.clearTimeout(bakeTimerRef.current);
          bakeTimerRef.current = null;
        }
        setBakeRunning(false);
        setRunResult(event.data.summary);
        setConnected(true);
        return;
      }
      const incoming = event.data.slice;
      const key = JSON.stringify(incoming);
      if (key !== lastSliceRef.current) {
        lastSliceRef.current = key;
        setSlice(incoming);
        if (!draftDirtyRef.current) setDraft(incoming.gpgpuScriptSource);
      }
      setConnected(true);
    };
    window.addEventListener('message', onMessage);
    postToHost({ type: 'script-bake-window-ready', sessionId });
    return () => {
      window.removeEventListener('message', onMessage);
      if (bakeTimerRef.current !== null) {
        window.clearTimeout(bakeTimerRef.current);
        bakeTimerRef.current = null;
      }
    };
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUnload = () => postToHost({ type: 'script-bake-window-closed', sessionId });
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    document.title = 'Kalokagathia — スクリプトベイク';
  }, []);

  const closeWindow = React.useCallback(() => {
    postToHost({ type: 'script-bake-window-closed', sessionId });
    if (typeof window !== 'undefined') window.close();
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeWindow]);

  const dirty = draft !== slice.gpgpuScriptSource;
  draftDirtyRef.current = dirty;
  const draftCheck = staticCheckScript(draft);
  const candidate: GpgpuScriptConfigSlice = { ...slice, gpgpuScriptSource: draft };
  const sliceValidation = validateScriptConfig(candidate);
  const shareInfo = React.useMemo(() => {
    try {
      const store = new GpgpuScriptBakeStore(slice);
      return store.toSharePayload(true);
    } catch {
      return null;
    }
  }, [slice]);

  const runBake = () => {
    // SCRIPT-WINDOW stage 2: the host runs the Worker
    // bake (this window owns no Worker); the result comes
    // back as a bake-result message.
    if (!postToHost({ type: 'script-bake-window-run-bake', sessionId, source: draft })) {
      setRunResult('ベイク実行: ホスト（本体の画面）と接続していないため実行できません。');
      return;
    }
    setBakeRunning(true);
    setRunResult('ベイク実行中…（ホスト側で Worker が実行しています）');
    if (bakeTimerRef.current !== null) window.clearTimeout(bakeTimerRef.current);
    bakeTimerRef.current = window.setTimeout(() => {
      bakeTimerRef.current = null;
      setBakeRunning(false);
      setRunResult('ベイク実行: ホストから結果が返りませんでした（タイムアウト）。本体の画面が開いているか確認して、もう一度試してください。');
    }, BAKE_RESULT_TIMEOUT_MS);
  };

  const runValidation = () => {
    const lines: string[] = [];
    lines.push(draftCheck.ok ? '静的検査: 合格' : `静的検査: ${draftCheck.error}`);
    lines.push(sliceValidation.ok ? '設定全体の検証: 合格' : `設定全体の検証: ${sliceValidation.error}`);
    if (!slice.gpgpuScriptEnabled) {
      lines.push('スクリプトは無効です。有効化しない限り、ベイク側でも何も採用されません（従来動作と同一）。');
    }
    setRunResult(lines.join('\n'));
  };

  return (
    <div className="min-h-screen bg-[#101014] text-white/90 p-5 font-sans">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-sm font-bold tracking-widest uppercase">Script Bake (Python / C1) — 著述ウィンドウ</h1>
        <button
          type="button"
          onClick={closeWindow}
          className="px-3 py-1 text-[11px] rounded border border-white/25 hover:border-white/50"
        >
          閉じる (× / Esc)
        </button>
      </div>
      {!connected && (
        <div className="mb-3 text-[11px] text-amber-200/90">ホスト（本体の画面）との接続を待っています…</div>
      )}
      <div className="flex flex-col gap-4 max-w-[820px]">
        <label className="flex items-center gap-2 text-[12px]">
          <input
            type="checkbox"
            checked={slice.gpgpuScriptEnabled}
            onChange={(event) => sendPatch({ gpgpuScriptEnabled: event.target.checked })}
          />
          Script Bake (Python) を有効にする
        </label>
        <label className="flex flex-col gap-1 text-[12px]">
          <span className="text-white/60">Target (対象)</span>
          <select
            value={slice.gpgpuScriptTarget}
            onChange={(event) => sendPatch({ gpgpuScriptTarget: event.target.value as GpgpuScriptTarget })}
            className="rounded bg-black/40 border border-white/15 px-2 py-1.5 text-[12px] outline-none focus:border-white/40"
          >
            {SCRIPT_TARGETS.map((target) => (
              <option key={target} value={target}>{TARGET_LABELS[target]} ({target})</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px]">
          <span className="text-white/60">Seed (シード)</span>
          <input
            type="number"
            value={slice.gpgpuScriptSeed}
            min={0}
            max={4294967295}
            step={1}
            onChange={(event) => {
              const next = Math.floor(Number(event.target.value));
              if (Number.isFinite(next)) sendPatch({ gpgpuScriptSeed: next });
            }}
            className="rounded bg-black/40 border border-white/15 px-2 py-1.5 font-mono text-[12px] outline-none focus:border-white/40"
          />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-[12px] text-white/60">Source (ソース)</span>
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            spellCheck={false}
            rows={16}
            className="w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[11px] leading-relaxed outline-none focus:border-white/40"
            placeholder={'# 例: import math\n# 属性ベイクでは宣言チャンネルごとの列を返します'}
          />
          <div className="text-[10px] text-white/50">
            {draft.length} / {SCRIPT_SOURCE_MAX_LENGTH} 文字
            {draftCheck.ok ? ' ・ 静的検査: 合格' : ` ・ 静的検査: ${draftCheck.error}`}
          </div>
          <div className="flex items-center gap-2 mt-1">
            <button
              type="button"
              onClick={() => sendPatch({ gpgpuScriptSource: draft })}
              disabled={!dirty}
              className="px-3 py-1.5 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
            >
              適用
            </button>
            {dirty && <span className="text-[10px] text-amber-200/80">未適用の変更があります</span>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={runValidation}
            className="px-3 py-1.5 rounded border border-white/30 text-[11px] hover:border-white/60"
          >
            検証を実行
          </button>
          <button
            type="button"
            onClick={runBake}
            disabled={bakeRunning}
            className="px-3 py-1.5 rounded border border-white/30 text-[11px] hover:border-white/60 disabled:opacity-40"
          >
            ベイク実行
          </button>
          <span className="text-[10px] text-white/45">検証は静的検査と設定全体の検証をいまの入力に対して実行します。ベイク実行はホスト側で Worker を起動し、いまの下書きのソースでベイクして結果と出力ハッシュを返します。</span>
        </div>
        {runResult && (
          <pre className="rounded bg-black/40 border border-white/15 p-2 font-mono text-[11px] whitespace-pre-wrap">{runResult}</pre>
        )}
        <div className="text-[11px] leading-relaxed text-white/55 border-t border-white/10 pt-3">
          <div>保存形式バージョン: {slice.gpgpuScriptFormatVersion}（現行 {SCRIPT_FORMAT_VERSION}）</div>
          <div>ソースのハッシュ (SHA-256): {slice.gpgpuScriptSource ? hashScriptSource(slice.gpgpuScriptSource) : '—'}</div>
          <div>出力ハッシュ (gpgpuScriptOutputHash): {slice.gpgpuScriptOutputHash || '—（まだベイク出力が記録されていません）'}</div>
          {shareInfo && (
            <div>
              共有ペイロードの契約: 既定ではソースを含みません。ソースを含む場合は gpgpuScriptIncluded: {String(shareInfo.gpgpuScriptIncluded)}、
              requiresRunConfirmation: {String(shareInfo.requiresRunConfirmation ?? false)} となり、受信側は実行前に確認が必要です。
            </div>
          )}
          {!sliceValidation.ok && (
            <div className="text-red-300/90 mt-1">
              現在の設定が検証で拒否されています: {sliceValidation.error}。この間、ベイク側では最後に動いた版が立っています（いま立っているのは前の版です）。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
