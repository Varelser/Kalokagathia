import React from 'react';
import type { Layer2Type, ParticleConfig } from '../types';
import { DEFAULT_CONFIG } from '../lib/appState';
import {
  NODE_GRAPH_WINDOW_SESSION_PARAM,
  applyNodeGraphMotionArray,
  isNodeGraphWindowHostMessage,
  mergeNodeGraphWindowSlice,
  pickNodeGraphWindowPatch,
  saveNodeGraphWindowGeometry,
  type NodeGraphMotionArrayKey,
  type NodeGraphWindowClientMessage,
  type NodeGraphWindowPatch,
} from '../lib/nodeGraphWindow';
import { GraphSection } from './controlPanelPlayTabGraph';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { useT } from '../lib/i18n';

/**
 * The Play tab's node graph in its own window (unit U3).
 *
 * This window is a guest of the main app: it renders the
 * same GraphSection, but its config is a slice mirrored from
 * the host over the bridge in lib/nodeGraphWindow.ts (host
 * side: components/useNodeGraphWindowHost.ts). Every write
 * the section makes is applied locally at once (so editing
 * feels direct) and sent to the host — key writes as one
 * batched patch, motion-array writes as their own message.
 * The host applies them through its own updateConfig /
 * updateMotionArray and echoes the resulting slice back,
 * which is how edits made in the main window (and the host's
 * own side effects and locks) reach this one.
 *
 * Closing this window changes nothing in the host config:
 * it only tells the host the window is gone.
 */
export const NodeGraphWindow: React.FC = () => {
  const t = useT();
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'node-graph-window-local';
    return new URLSearchParams(window.location.search).get(NODE_GRAPH_WINDOW_SESSION_PARAM) ?? 'node-graph-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);

  const [config, setConfig] = React.useState<ParticleConfig>(() => ({ ...DEFAULT_CONFIG }));
  const [isPublicLibrary, setIsPublicLibrary] = React.useState(false);
  const [connected, setConnected] = React.useState(false);
  const connectedRef = React.useRef(false);
  const pendingPatchRef = React.useRef<NodeGraphWindowPatch>({});
  const flushScheduledRef = React.useRef(false);

  const postToHost = React.useCallback((message: NodeGraphWindowClientMessage) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  // Host -> window: connect (initial slice) and slice echoes.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isNodeGraphWindowHostMessage(event.data)) return;
      if (event.data.sessionId !== sessionId) return;
      setIsPublicLibrary(event.data.isPublicLibrary);
      if (event.data.type === 'node-graph-window-connect') {
        connectedRef.current = true;
        setConnected(true);
      }
      const slice = event.data.slice;
      setConfig((prev) => mergeNodeGraphWindowSlice(prev as unknown as Record<string, unknown>, slice) as unknown as ParticleConfig);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [sessionId]);

  // Ask the host for the initial slice; retry a few times in
  // case this window finished loading before the host's
  // listener was ready.
  React.useEffect(() => {
    if (!hasOpener) return;
    postToHost({ type: 'node-graph-window-ready', sessionId });
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (connectedRef.current || attempts > 5) {
        window.clearInterval(timer);
        return;
      }
      postToHost({ type: 'node-graph-window-ready', sessionId });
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
      saveNodeGraphWindowGeometry(window.localStorage, geometry);
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(report, 300);
    };
    const poll = window.setInterval(report, 1500);
    const onUnload = () => {
      report();
      postToHost({ type: 'node-graph-window-closed', sessionId });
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
    document.title = t('graph.nodeWindow.documentTitle');
  }, [t]);

  // The canvas grows with the window (the in-panel height
  // stays 668px; here the point of the window is size).
  const [canvasHeight, setCanvasHeight] = React.useState(() =>
    typeof window !== 'undefined' ? Math.max(668, window.innerHeight - 200) : 668,
  );
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setCanvasHeight(Math.max(668, window.innerHeight - 200));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const updateConfig = React.useCallback<ControlPanelContentProps['updateConfig']>((key, value) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
    pendingPatchRef.current = { ...pendingPatchRef.current, [key]: value };
    if (!flushScheduledRef.current) {
      flushScheduledRef.current = true;
      queueMicrotask(() => {
        flushScheduledRef.current = false;
        const patch = pickNodeGraphWindowPatch(pendingPatchRef.current);
        pendingPatchRef.current = {};
        if (Object.keys(patch).length > 0) {
          postToHost({ type: 'node-graph-window-patch', sessionId, patch });
        }
      });
    }
  }, [postToHost, sessionId]);

  const updateMotionArray = React.useCallback((key: NodeGraphMotionArrayKey, index: number, value: Layer2Type) => {
    setConfig((prev) => ({ ...prev, [key]: applyNodeGraphMotionArray(prev[key], index, value) }));
    postToHost({ type: 'node-graph-window-motion-array', sessionId, key, index, value });
  }, [postToHost, sessionId]);

  return (
    <div className="min-h-screen bg-neutral-950 text-white">
      <div className="mx-auto max-w-[1600px] px-5 py-4">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h1 className="text-[13px] font-bold uppercase tracking-widest">{t('graph.nodeWindow.title')}</h1>
          <span className="text-[10px] text-white/40">
            {!hasOpener
              ? t('graph.nodeWindow.notOpened')
              : connected
                ? t('graph.nodeWindow.linked')
                : t('graph.nodeWindow.connecting')}
          </span>
        </div>
        {!hasOpener ? (
          <div className="rounded border border-white/20 bg-white/5 px-4 py-3">
            <p className="text-[12px] leading-relaxed text-white/70">
              {t('graph.nodeWindow.notOpenedNote')}
            </p>
          </div>
        ) : !connected ? (
          <p className="text-[12px] text-white/50">{t('graph.nodeWindow.receiving')}</p>
        ) : (
          <GraphSection
            config={config}
            updateConfig={updateConfig}
            updateMotionArray={updateMotionArray}
            isPublicLibrary={isPublicLibrary}
            canvasHeight={canvasHeight}
            embeddedInGraphWindow
          />
        )}
      </div>
    </div>
  );
};
