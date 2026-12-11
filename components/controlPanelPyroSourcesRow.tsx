import React from 'react';
import type { ParticleConfig } from '../types';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { parsePyroSources, pyroSourceColliderRef } from '../lib/pyroSources';
import {
  PYRO_SOURCE_WINDOW_NAME,
  buildPyroSourceWindowSlice,
  buildPyroSourceWindowUrl,
  createPyroSourceWindowSessionId,
  isPyroSourceWindowClientMessage,
  pickPyroSourceWindowPatch,
  pyroSourceWindowFeatures,
  type PyroSourceWindowHostMessage,
} from '../lib/pyroSourceWindow';

interface PyroSourcesRowProps {
  config: ParticleConfig;
  updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'];
}

/**
 * Pyro Grid block's summary row for the source list (WP23 smoke
 * rows): the panel shows only the summary (how many sources, or
 * that the legacy single source is in effect) plus the control
 * that opens the editor window; the editing surface itself is
 * the standalone window (components/PyroSourcesWindow.tsx).
 * This component is also the host side of the window bridge:
 * it owns the config and answers the window's patches.
 */
export const PyroSourcesRow: React.FC<PyroSourcesRowProps> = ({ config, updateConfig }) => {
  const { count, colliderRefCount } = React.useMemo(() => {
    const parsed = parsePyroSources(config.gpgpuPyroSources);
    const refs = parsed.filter((s) => pyroSourceColliderRef(s) !== 'none').length;
    return { count: parsed.length, colliderRefCount: refs };
  }, [config.gpgpuPyroSources]);
  const [windowOpen, setWindowOpen] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const windowRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const openRef = React.useRef(false);
  const configRef = React.useRef(config);
  configRef.current = config;
  const lastEchoedRef = React.useRef<string | null>(null);

  const postToWindow = React.useCallback((message: PyroSourceWindowHostMessage) => {
    const target = windowRef.current;
    if (!target || target.closed || typeof window === 'undefined') return;
    target.postMessage(message, window.location.origin);
  }, []);

  // Answer the window: ready -> connect with the slice; patch ->
  // apply through updateConfig; closed -> mark closed.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isPyroSourceWindowClientMessage(event.data)) return;
      if (event.data.sessionId !== sessionRef.current) return;
      if (event.data.type === 'pyro-source-window-ready') {
        lastEchoedRef.current = configRef.current.gpgpuPyroSources;
        postToWindow({
          type: 'pyro-source-window-connect',
          sessionId: event.data.sessionId,
          slice: buildPyroSourceWindowSlice(configRef.current),
        });
      } else if (event.data.type === 'pyro-source-window-patch') {
        const patch = pickPyroSourceWindowPatch(event.data.patch);
        if (typeof patch.gpgpuPyroSources === 'string') {
          lastEchoedRef.current = patch.gpgpuPyroSources;
          updateConfig('gpgpuPyroSources', patch.gpgpuPyroSources);
        }
      } else if (event.data.type === 'pyro-source-window-closed') {
        openRef.current = false;
        setWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToWindow, updateConfig]);

  // Echo slice changes that did not come from the window itself.
  React.useEffect(() => {
    if (!windowOpen) return;
    if (lastEchoedRef.current === config.gpgpuPyroSources) return;
    lastEchoedRef.current = config.gpgpuPyroSources;
    if (!sessionRef.current) return;
    postToWindow({
      type: 'pyro-source-window-slice',
      sessionId: sessionRef.current,
      slice: buildPyroSourceWindowSlice(config),
    });
  }, [windowOpen, config, postToWindow]);

  // Notice when the user closes the window themselves.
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
    const sessionId = sessionRef.current ?? createPyroSourceWindowSessionId();
    sessionRef.current = sessionId;
    const popup = window.open(
      buildPyroSourceWindowUrl(window.location.href, sessionId),
      PYRO_SOURCE_WINDOW_NAME,
      pyroSourceWindowFeatures(),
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
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <span className="text-xs text-neutral-300">
          放出源リスト: {count > 0
            ? (colliderRefCount > 0
              ? `${count} 件（うちコライダ共有 ${colliderRefCount} 件）`
              : `${count} 件（リストが有効）`)
            : '未使用（従来の単一源）'}
        </span>
        {windowOpen ? (
          <span className="flex gap-1">
            <button
              type="button"
              onClick={() => windowRef.current?.focus()}
              className="px-2 py-0.5 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
            >
              編集ウィンドウへ
            </button>
            <button
              type="button"
              onClick={closeWindow}
              className="px-2 py-0.5 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
            >
              閉じる
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={openWindow}
            className="px-2 py-0.5 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
          >
            別ウィンドウで編集
          </button>
        )}
      </div>
      {status && <span className="text-[11px] text-amber-300">{status}</span>}
    </div>
  );
};
