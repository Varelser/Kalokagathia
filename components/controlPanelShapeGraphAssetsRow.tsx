import React from 'react';
import type { ParticleConfig } from '../types';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import {
  SHAPE_GRAPH_ASSET_MAX,
  diagnoseShapeGraphAssets,
} from '../lib/gpgpuShapeGraph';
import {
  SHAPE_GRAPH_ASSET_WINDOW_NAME,
  buildShapeGraphAssetWindowSlice,
  buildShapeGraphAssetWindowUrl,
  createShapeGraphAssetWindowSessionId,
  isShapeGraphAssetWindowClientMessage,
  pickShapeGraphAssetWindowPatch,
  shapeGraphAssetWindowFeatures,
  type ShapeGraphAssetWindowHostMessage,
} from '../lib/shapeGraphAssetWindow';
import { useT } from '../lib/i18n';

interface ShapeGraphAssetsRowProps {
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}

/**
 * Pipeline Canvas section's summary row for the shape
 * graph assets (SHAPE-REGISTRY-A): the panel shows only
 * the summary (how many assets, plus a note when stored
 * items were dropped on load) and the control that opens
 * the management window; the management surface itself
 * is the standalone window (components/
 * ShapeGraphAssetsWindow.tsx). This component is also
 * the host side of the window bridge: it owns the config
 * and answers the window's patches. Mirrors
 * controlPanelCurveAssetsRow.tsx.
 */
export const ShapeGraphAssetsRow: React.FC<ShapeGraphAssetsRowProps> = ({ config, updateConfig }) => {
  const t = useT();
  const diagnosis = React.useMemo(
    () => diagnoseShapeGraphAssets(config.gpgpuShapeGraphAssets),
    [config.gpgpuShapeGraphAssets],
  );
  const count = diagnosis.assets.length;
  const droppedCount = diagnosis.issues.filter((issue) => !issue.kept).length;
  const [windowOpen, setWindowOpen] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const windowRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const configRef = React.useRef(config);
  configRef.current = config;
  const lastEchoedRef = React.useRef<string | null>(null);

  const postToWindow = React.useCallback((message: ShapeGraphAssetWindowHostMessage) => {
    const target = windowRef.current;
    if (!target || target.closed || typeof window === 'undefined') return;
    target.postMessage(message, window.location.origin);
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isShapeGraphAssetWindowClientMessage(event.data)) return;
      if (event.data.sessionId !== sessionRef.current) return;
      if (event.data.type === 'shape-graph-asset-window-ready') {
        const slice = buildShapeGraphAssetWindowSlice(configRef.current);
        lastEchoedRef.current = `${slice.gpgpuShapeGraphAssets}\n${slice.gpgpuPipelineGraph}`;
        postToWindow({
          type: 'shape-graph-asset-window-connect',
          sessionId: event.data.sessionId,
          slice: buildShapeGraphAssetWindowSlice(configRef.current),
        });
      } else if (event.data.type === 'shape-graph-asset-window-patch') {
        const patch = pickShapeGraphAssetWindowPatch(event.data.patch);
        if (typeof patch.gpgpuShapeGraphAssets === 'string') {
          lastEchoedRef.current = `${patch.gpgpuShapeGraphAssets}\n${configRef.current.gpgpuPipelineGraph}`;
          updateConfig('gpgpuShapeGraphAssets', patch.gpgpuShapeGraphAssets);
        }
      } else if (event.data.type === 'shape-graph-asset-window-closed') {
        setWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToWindow, updateConfig]);

  React.useEffect(() => {
    if (!windowOpen) return;
    const slice = buildShapeGraphAssetWindowSlice(config);
    const echoKey = `${slice.gpgpuShapeGraphAssets}\n${slice.gpgpuPipelineGraph}`;
    if (lastEchoedRef.current === echoKey) return;
    lastEchoedRef.current = echoKey;
    if (!sessionRef.current) return;
    postToWindow({
      type: 'shape-graph-asset-window-slice',
      sessionId: sessionRef.current,
      slice,
    });
  }, [windowOpen, config, postToWindow]);

  React.useEffect(() => {
    if (!windowOpen) return;
    const timer = window.setInterval(() => {
      if (windowRef.current?.closed) setWindowOpen(false);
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
    const sessionId = sessionRef.current ?? createShapeGraphAssetWindowSessionId();
    sessionRef.current = sessionId;
    const popup = window.open(
      buildShapeGraphAssetWindowUrl(window.location.href, sessionId),
      SHAPE_GRAPH_ASSET_WINDOW_NAME,
      shapeGraphAssetWindowFeatures(),
    );
    if (!popup) {
      setStatus(t('graph.shapeAssets.popupBlocked'));
      return;
    }
    windowRef.current = popup;
    lastEchoedRef.current = null;
    setWindowOpen(true);
    setStatus('');
    popup.focus();
  };

  const closeWindow = () => {
    windowRef.current?.close();
    setWindowOpen(false);
  };

  return (
    <div className="flex flex-col gap-1 mt-3">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('graph.shapeAssets.heading')}</div>
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-white/70">
          {count > 0
            ? t('graph.shapeAssets.summaryCount', { count, max: SHAPE_GRAPH_ASSET_MAX })
            : t('graph.shapeAssets.summaryNone')}
        </span>
        {windowOpen ? (
          <span className="flex gap-1">
            <button
              type="button"
              onClick={() => windowRef.current?.focus()}
              className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
            >
              {t('graph.shapeAssets.focusWindow')}
            </button>
            <button
              type="button"
              onClick={closeWindow}
              className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
            >
              {t('graph.shapeAssets.closeWindow')}
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={openWindow}
            className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
          >
            {t('graph.shapeAssets.openEditor')}
          </button>
        )}
      </div>
      {droppedCount > 0 && (
        <span className="text-[11px] text-amber-300">{t('graph.shapeAssets.droppedNote', { count: droppedCount })}</span>
      )}
      {status && <span className="text-[11px] text-amber-300">{status}</span>}
    </div>
  );
};
