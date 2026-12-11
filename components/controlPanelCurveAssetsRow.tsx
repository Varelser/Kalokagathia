import React from 'react';
import type { ParticleConfig } from '../types';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { parseCurveAsset } from '../lib/gpgpuCurveAssets';
import { parseParamCurveDocument } from '../lib/gpgpuParamCurves';
import { useT } from '../lib/i18n';
import { buildSweepObjFromCurveAssets } from '../lib/pathSweep';
import { Slider, Toggle } from './controlPanelPartsInputs';
import {
  CURVE_ASSET_WINDOW_NAME,
  buildCurveAssetWindowSlice,
  buildCurveAssetWindowUrl,
  createCurveAssetWindowSessionId,
  curveAssetWindowFeatures,
  isCurveAssetWindowClientMessage,
  pickCurveAssetWindowPatch,
  type CurveAssetWindowHostMessage,
} from '../lib/curveAssetWindow';

interface CurveAssetsRowProps {
  config: ParticleConfig;
  updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'];
}

/**
 * Path Assets block's summary row for the curve assets
 * (path bundle): the panel shows only the summary (how
 * many curves) plus the control that opens the editor
 * window; the editing surface itself is the standalone
 * window (components/CurveAssetsWindow.tsx). This
 * component is also the host side of the window bridge:
 * it owns the config and answers the window's patches.
 * Mirrors controlPanelPyroSourcesRow.tsx.
 */
export const CurveAssetsRow: React.FC<CurveAssetsRowProps> = ({ config, updateConfig }) => {
  const count = React.useMemo(
    () => parseCurveAsset(config.gpgpuCurveAssets).curves.length,
    [config.gpgpuCurveAssets],
  );
  const tt = useT();
  const layerCount = React.useMemo(
    () => parseParamCurveDocument(config.gpgpuParamCurves).layers.length,
    [config.gpgpuParamCurves],
  );
  const [windowOpen, setWindowOpen] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const windowRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const openRef = React.useRef(false);
  const configRef = React.useRef(config);
  configRef.current = config;
  const lastEchoedRef = React.useRef<string | null>(null);
  const lastEchoedCurvesRef = React.useRef<string | null>(null);

  const postToWindow = React.useCallback((message: CurveAssetWindowHostMessage) => {
    const target = windowRef.current;
    if (!target || target.closed || typeof window === 'undefined') return;
    target.postMessage(message, window.location.origin);
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isCurveAssetWindowClientMessage(event.data)) return;
      if (event.data.sessionId !== sessionRef.current) return;
      if (event.data.type === 'curve-asset-window-ready') {
        lastEchoedRef.current = configRef.current.gpgpuCurveAssets;
        lastEchoedCurvesRef.current = configRef.current.gpgpuParamCurves;
        postToWindow({
          type: 'curve-asset-window-connect',
          sessionId: event.data.sessionId,
          slice: buildCurveAssetWindowSlice(configRef.current),
        });
      } else if (event.data.type === 'curve-asset-window-patch') {
        const patch = pickCurveAssetWindowPatch(event.data.patch);
        if (typeof patch.gpgpuCurveAssets === 'string') {
          lastEchoedRef.current = patch.gpgpuCurveAssets;
          updateConfig('gpgpuCurveAssets', patch.gpgpuCurveAssets);
        }
        if (typeof patch.gpgpuParamCurves === 'string') {
          lastEchoedCurvesRef.current = patch.gpgpuParamCurves;
          updateConfig('gpgpuParamCurves', patch.gpgpuParamCurves);
        }
      } else if (event.data.type === 'curve-asset-window-closed') {
        openRef.current = false;
        setWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToWindow, updateConfig]);

  React.useEffect(() => {
    if (!windowOpen) return;
    if (
      lastEchoedRef.current === config.gpgpuCurveAssets &&
      lastEchoedCurvesRef.current === config.gpgpuParamCurves
    ) {
      return;
    }
    lastEchoedRef.current = config.gpgpuCurveAssets;
    lastEchoedCurvesRef.current = config.gpgpuParamCurves;
    if (!sessionRef.current) return;
    postToWindow({
      type: 'curve-asset-window-slice',
      sessionId: sessionRef.current,
      slice: buildCurveAssetWindowSlice(config),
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
    const sessionId = sessionRef.current ?? createCurveAssetWindowSessionId();
    sessionRef.current = sessionId;
    const popup = window.open(
      buildCurveAssetWindowUrl(window.location.href, sessionId),
      CURVE_ASSET_WINDOW_NAME,
      curveAssetWindowFeatures(),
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
    <div className="flex flex-col gap-1 mt-3">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Curves (ベジェ・カーブ資産)</div>
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-white/70">
          カーブ資産: {count > 0 ? `${count} 本（パス資産の第4の源として供給）` : '未使用'}
        </span>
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
      <span className="text-[11px] text-white/70">
        {layerCount > 0 ? tt('track.layers.summaryCount', { count: layerCount }) : tt('track.layers.summaryNone')}
      </span>
      {status && <span className="text-[11px] text-amber-300">{status}</span>}
      <div className="mt-2 border-t border-white/10 pt-2">
        <Toggle label="Sweep （掃引生成）" value={config.gpgpuCurveSweepEnabled} options={[{ label: 'Off', val: false }, { label: 'On', val: true }]} onChange={(v) => updateConfig('gpgpuCurveSweepEnabled', v)} />
        {config.gpgpuCurveSweepEnabled && (
          <>
            <Slider label="Sweep Radius （断面半径）" value={config.gpgpuCurveSweepRadius} min={0.01} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuCurveSweepRadius', v)} />
            <Slider label="Sweep Sides （断面の分割）" value={config.gpgpuCurveSweepSides} min={3} max={12} step={1} onChange={(v) => updateConfig('gpgpuCurveSweepSides', Math.round(v))} />
            <button
              type="button"
              disabled={count === 0}
              onClick={() => {
                const built = buildSweepObjFromCurveAssets(config.gpgpuCurveAssets, Math.max(0.01, config.gpgpuBounceRadius), {
                  radius: config.gpgpuCurveSweepRadius,
                  sides: config.gpgpuCurveSweepSides,
                  widthProfileFlat: config.gpgpuSmoothTubeWidthProfile,
                  heightProfileFlat: config.gpgpuSmoothTubeHeightProfile,
                });
                if (!built) {
                  setStatus('掃引を生成できませんでした（経路の長さが不足しています）。');
                  return;
                }
                updateConfig('gpgpuMorphObjSource', built.objText);
                setStatus(`掃引を生成し、形状資産（Morph の OBJ ソース）へ下ろしました（${built.curveCount} 本、頂点 ${built.vertexCount.toLocaleString()}、面 ${built.triangleCount.toLocaleString()}）。`);
              }}
              className="mt-1 px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50 disabled:opacity-30"
            >
              掃引を生成して形状資産へ下ろす
            </button>
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              確定操作でのみ生成します（著述の変更には即時追随しません）。断面の幅・高さのプロファイルは履歴チューブと共通の自由曲線（Smooth Tube の Width／Height Profile）を使います。生成結果は Morph の OBJ ソースを置き換えます。
            </div>
          </>
        )}
      </div>
    </div>
  );
};
