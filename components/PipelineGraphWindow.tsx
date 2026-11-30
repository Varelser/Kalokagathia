import React from 'react';
import type { ParticleConfig } from '../types';
import { DEFAULT_CONFIG } from '../lib/appState';
import {
  PIPELINE_WINDOW_SESSION_PARAM,
  isPipelineWindowHostMessage,
  pickPipelineWindowPatch,
  savePipelineWindowGeometry,
  type PipelineWindowPatch,
  type PipelineWindowSliceKey,
} from '../lib/pipelineGraphWindow';
import { PipelineCanvasSection } from './controlPanelPipelineCanvasSection';
import type { UpdateConfig } from './controlPanelTabsShared';

/**
 * The wiring canvas in its own window (stage 5 follow-up).
 *
 * This window is a guest of the main app: it renders the
 * same PipelineCanvasSection, but its config is a slice
 * mirrored from the host over the bridge in
 * lib/pipelineGraphWindow.ts. Every write the section
 * makes is applied locally at once (so editing feels
 * direct) and sent to the host as one batched patch; the
 * host applies it to the real config and echoes the
 * resulting slice back, which is how edits made in the
 * main window reach this one.
 *
 * The window also keeps its own geometry up to date in
 * localStorage, so the "前回の大きさと場所" preset can
 * reopen it where the user left it.
 */
export const PipelineGraphWindow: React.FC = () => {
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'pipeline-window-local';
    return new URLSearchParams(window.location.search).get(PIPELINE_WINDOW_SESSION_PARAM) ?? 'pipeline-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);

  const [config, setConfig] = React.useState<ParticleConfig>(() => ({ ...DEFAULT_CONFIG }));
  const [isPublicLibrary, setIsPublicLibrary] = React.useState(false);
  const [connected, setConnected] = React.useState(false);
  const connectedRef = React.useRef(false);
  const pendingPatchRef = React.useRef<PipelineWindowPatch>({});
  const flushScheduledRef = React.useRef(false);

  const postToHost = React.useCallback((message: unknown) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  // Host -> window: connect (initial slice) and slice echoes.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isPipelineWindowHostMessage(event.data)) return;
      if (event.data.sessionId !== sessionId) return;
      if (event.data.type === 'pipeline-window-connect') {
        setIsPublicLibrary(event.data.isPublicLibrary);
        connectedRef.current = true;
        setConnected(true);
      }
      const slice = event.data.slice;
      setConfig((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const key of Object.keys(slice) as PipelineWindowSliceKey[]) {
          if (JSON.stringify(prev[key]) !== JSON.stringify(slice[key])) {
            (next as Record<string, unknown>)[key] = slice[key];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [sessionId]);

  // Ask the host for the initial slice; retry a few times in
  // case this window finished loading before the host's
  // listener was ready.
  React.useEffect(() => {
    if (!hasOpener) return;
    postToHost({ type: 'pipeline-window-ready', sessionId });
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (connectedRef.current || attempts > 5) {
        window.clearInterval(timer);
        return;
      }
      postToHost({ type: 'pipeline-window-ready', sessionId });
    }, 800);
    return () => window.clearInterval(timer);
  }, [hasOpener, postToHost, sessionId]);

  // Keep the stored geometry current (resize + move), and
  // tell the host when this window goes away.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    let lastJson = '';
    let timer: number | undefined;
    const report = () => {
      const geometry = {
        left: window.screenX,
        top: window.screenY,
        width: window.outerWidth,
        height: window.outerHeight,
      };
      const json = JSON.stringify(geometry);
      if (json === lastJson) return;
      lastJson = json;
      savePipelineWindowGeometry(window.localStorage, geometry);
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(report, 300);
    };
    const poll = window.setInterval(report, 1500);
    const onUnload = () => {
      report();
      postToHost({ type: 'pipeline-window-closed', sessionId });
    };
    window.addEventListener('resize', schedule);
    window.addEventListener('beforeunload', onUnload);
    report();
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    document.title = 'Kalokagathia — 配線キャンバス';
  }, []);

  // The canvas grows with the window (the in-panel default
  // stays 430px; here the point of the window is size).
  const [canvasHeight, setCanvasHeight] = React.useState(() =>
    typeof window !== 'undefined' ? Math.max(430, window.innerHeight - 320) : 430,
  );
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setCanvasHeight(Math.max(430, window.innerHeight - 320));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const updateConfig = React.useCallback<UpdateConfig>((key, value) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
    pendingPatchRef.current = { ...pendingPatchRef.current, [key]: value };
    if (!flushScheduledRef.current) {
      flushScheduledRef.current = true;
      queueMicrotask(() => {
        flushScheduledRef.current = false;
        const patch = pickPipelineWindowPatch(pendingPatchRef.current);
        pendingPatchRef.current = {};
        if (Object.keys(patch).length > 0) {
          postToHost({ type: 'pipeline-window-patch', sessionId, patch });
        }
      });
    }
  }, [postToHost, sessionId]);

  return (
    <div className="min-h-screen bg-neutral-950 text-white">
      <div className="mx-auto max-w-[1400px] px-5 py-4">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h1 className="text-[13px] font-bold uppercase tracking-widest">Pipeline Canvas · 配線キャンバス（別ウィンドウ）</h1>
          <span className="text-[10px] text-white/40">
            {!hasOpener
              ? 'メイン画面から開かれていません'
              : connected
                ? 'メイン画面と連動中 — こちらの編集は本体へ、その場で反映されます'
                : 'メイン画面と接続しています…'}
          </span>
        </div>
        {!hasOpener ? (
          <div className="rounded border border-white/20 bg-white/5 px-4 py-3">
            <p className="text-[12px] leading-relaxed text-white/70">
              このウィンドウは、メイン画面の「配線キャンバス」にある「別ウィンドウで開く」から開くものです。
              単独で開いても本体と連動しないため、編集はできません。このウィンドウを閉じて、メイン画面から開き直してください。
            </p>
          </div>
        ) : !connected ? (
          <p className="text-[12px] text-white/50">メイン画面からの構成を受け取っています…</p>
        ) : (
          <PipelineCanvasSection
            config={config}
            updateConfig={updateConfig}
            isPublicLibrary={isPublicLibrary}
            canvasHeight={canvasHeight}
            embeddedInGraphWindow
          />
        )}
      </div>
    </div>
  );
};
