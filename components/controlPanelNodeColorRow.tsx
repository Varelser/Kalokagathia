import React from 'react';
import type { ParticleConfig } from '../types';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { parseNodeColorGraph } from '../lib/gpgpuNodeColorGraph';
import { compileNodeColorGraph } from '../lib/gpgpuNodeColorCompile';
import {
  NODE_COLOR_WINDOW_NAME,
  buildNodeColorWindowSlice,
  buildNodeColorWindowUrl,
  createNodeColorWindowSessionId,
  isNodeColorWindowClientMessage,
  nodeColorWindowFeatures,
  pickNodeColorWindowPatch,
  type NodeColorWindowHostMessage,
} from '../lib/nodeColorWindow';

interface NodeColorRowProps {
  config: ParticleConfig;
  updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'];
}

/**
 * The colour family's summary row for the node colour
 * graph (node→GLSL stage 1): the enable toggle, the node
 * count / compile state as the summary, and the control
 * that opens the editor window. This component is also
 * the host side of the window bridge (it owns the
 * config). A graph with compile errors is never injected
 * — the row states that plainly instead of hiding it.
 * Mirrors controlPanelCurveAssetsRow.tsx.
 */
export const NodeColorRow: React.FC<NodeColorRowProps> = ({ config, updateConfig }) => {
  const graph = React.useMemo(
    () => parseNodeColorGraph(config.gpgpuNodeColorGraph),
    [config.gpgpuNodeColorGraph],
  );
  const compiled = React.useMemo(
    () => (graph.nodes.length > 0 ? compileNodeColorGraph(graph) : null),
    [graph],
  );
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const [windowOpen, setWindowOpen] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const windowRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const openRef = React.useRef(false);
  const configRef = React.useRef(config);
  configRef.current = config;
  const lastEchoedRef = React.useRef<string | null>(null);

  const postToWindow = React.useCallback((message: NodeColorWindowHostMessage) => {
    const target = windowRef.current;
    if (!target || target.closed || typeof window === 'undefined') return;
    target.postMessage(message, window.location.origin);
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isNodeColorWindowClientMessage(event.data)) return;
      if (event.data.sessionId !== sessionRef.current) return;
      if (event.data.type === 'node-color-window-ready') {
        lastEchoedRef.current = `${configRef.current.gpgpuNodeColorGraph}|${configRef.current.gpgpuNodeColorEnabled}`;
        postToWindow({
          type: 'node-color-window-connect',
          sessionId: event.data.sessionId,
          slice: buildNodeColorWindowSlice(configRef.current),
        });
      } else if (event.data.type === 'node-color-window-patch') {
        const patch = pickNodeColorWindowPatch(event.data.patch);
        if (typeof patch.gpgpuNodeColorGraph === 'string') {
          write('gpgpuNodeColorGraph', patch.gpgpuNodeColorGraph);
        }
        if (typeof patch.gpgpuNodeColorEnabled === 'boolean') {
          write('gpgpuNodeColorEnabled', patch.gpgpuNodeColorEnabled);
        }
        lastEchoedRef.current = `${configRef.current.gpgpuNodeColorGraph}|${configRef.current.gpgpuNodeColorEnabled}`;
      } else if (event.data.type === 'node-color-window-closed') {
        openRef.current = false;
        setWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToWindow, write]);

  React.useEffect(() => {
    if (!windowOpen) return;
    const slice = buildNodeColorWindowSlice(config);
    const key = `${slice.gpgpuNodeColorGraph}|${slice.gpgpuNodeColorEnabled}`;
    if (lastEchoedRef.current === key) return;
    lastEchoedRef.current = key;
    if (!sessionRef.current) return;
    postToWindow({
      type: 'node-color-window-slice',
      sessionId: sessionRef.current,
      slice,
    });
  }, [windowOpen, config, postToWindow]);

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
    const sessionId = sessionRef.current ?? createNodeColorWindowSessionId();
    sessionRef.current = sessionId;
    const popup = window.open(
      buildNodeColorWindowUrl(window.location.href, sessionId),
      NODE_COLOR_WINDOW_NAME,
      nodeColorWindowFeatures(),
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

  const summary = graph.nodes.length === 0
    ? '未使用'
    : compiled?.ok
      ? `ノード ${graph.nodes.length} 件（コンパイル正常）`
      : `ノード ${graph.nodes.length} 件（コンパイルエラー：差し込まれません）`;

  return (
    <div className="flex flex-col gap-1 mt-3">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Node Color Graph (ノード色グラフ)</div>
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-1.5 text-[11px] text-white/70">
          <input
            type="checkbox"
            checked={config.gpgpuNodeColorEnabled}
            onChange={(event) => write('gpgpuNodeColorEnabled', event.target.checked)}
          />
          ノード色グラフ: {summary}
        </label>
        {windowOpen ? (
          <span className="flex gap-1">
            <button
              type="button"
              onClick={() => windowRef.current?.focus()}
              className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
            >
              編集ウィンドウへ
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
      {compiled && !compiled.ok && (
        <span className="text-[11px] text-red-300">{compiled.errors[0]}</span>
      )}
      {status && <span className="text-[11px] text-amber-300">{status}</span>}
    </div>
  );
};
