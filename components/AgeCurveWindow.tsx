import React from 'react';
import {
  AGE_CURVE_TARGETS,
  ageCurveToFreeCurvePoints,
  type AgeCurveTarget,
} from '../lib/gpgpuAgeFreeCurves';
import {
  evaluateFreeCurve,
  flattenFreeCurvePoints,
  normalizeFreeCurvePoints,
} from '../lib/freeCurve';
import {
  AGE_CURVE_WINDOW_SESSION_PARAM,
  isAgeCurveWindowHostMessage,
  type AgeCurveWindowClientMessage,
  type AgeCurveWindowPatch,
  type AgeCurveWindowSlice,
} from '../lib/ageCurveWindow';
import { FreeCurveEditor } from './controlPanelGlobalDisplayGpgpuForcesCore';
import { Toggle } from './controlPanelParts';

const TARGET_LABELS: Record<AgeCurveTarget, string> = {
  size: 'サイズ',
  opacity: '不透明度',
  velocity: '速度',
  force: 'フォース',
  rotation: '回転',
};

const DEFAULT_SLICE: AgeCurveWindowSlice = {
  size: { freeEnabled: false, freePoints: [0, 1, 1, 1], points5: [1, 1, 1, 1, 1] },
  opacity: { freeEnabled: false, freePoints: [0, 1, 1, 1], points5: [1, 1, 1, 1, 1] },
  velocity: { freeEnabled: false, freePoints: [0, 1, 1, 1], points5: [1, 1, 1, 1, 1] },
  force: { freeEnabled: false, freePoints: [0, 1, 1, 1], points5: [1, 1, 1, 1, 1] },
  rotation: { freeEnabled: false, freePoints: [0, 1, 1, 1], points5: [1, 1, 1, 1, 1] },
};

/** A small shape display of a curve in the common form. */
export const AgeCurveSparkline: React.FC<{ flatPoints: number[]; width?: number; height?: number }> = ({
  flatPoints, width = 96, height = 28,
}) => {
  const points = normalizeFreeCurvePoints(flatPoints);
  const samples: string[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const v = Math.min(4, Math.max(0, evaluateFreeCurve(points, t)));
    samples.push(`${(t * width).toFixed(1)},${(height - 2 - (v / 4) * (height - 4)).toFixed(1)}`);
  }
  return (
    <svg width={width} height={height} className="rounded border border-white/10 bg-black/30" aria-hidden="true">
      <polyline points={samples.join(' ')} fill="none" stroke="rgba(255,255,255,0.75)" strokeWidth="1.2" />
    </svg>
  );
};

/**
 * Lifetime (age) curve editor window: the standalone
 * window that authors the five age targets' free curves
 * (the common control-point form). The host (the Age
 * Curves block in the panel) owns the config; this window
 * edits the slice and sends patches back, per
 * lib/ageCurveWindow.ts. The fixed 5-point curves stay
 * panel-authored — the window can adopt their re-read
 * form into the free points, never rewrite them.
 */
export const AgeCurveWindow: React.FC = () => {
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'age-curve-window-local';
    return new URLSearchParams(window.location.search).get(AGE_CURVE_WINDOW_SESSION_PARAM) ?? 'age-curve-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);
  const [connected, setConnected] = React.useState(!hasOpener);
  const [slice, setSlice] = React.useState<AgeCurveWindowSlice>(DEFAULT_SLICE);
  const [target, setTarget] = React.useState<AgeCurveTarget>('size');
  const lastSliceRef = React.useRef<string>('');

  const postToHost = React.useCallback((message: AgeCurveWindowClientMessage) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  const sendPatch = React.useCallback((patch: AgeCurveWindowPatch) => {
    setSlice((current) => {
      const next = { ...current };
      for (const t of AGE_CURVE_TARGETS) {
        const entry = patch[t];
        if (entry) next[t] = { ...current[t], ...entry };
      }
      return next;
    });
    postToHost({ type: 'age-curve-window-patch', sessionId, patch });
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isAgeCurveWindowHostMessage(event.data)) return;
      if (event.data.sessionId !== sessionId) return;
      const incoming = event.data.slice;
      const key = JSON.stringify(incoming);
      if (key !== lastSliceRef.current) {
        lastSliceRef.current = key;
        setSlice(incoming);
      }
      setConnected(true);
    };
    window.addEventListener('message', onMessage);
    postToHost({ type: 'age-curve-window-ready', sessionId });
    return () => window.removeEventListener('message', onMessage);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUnload = () => postToHost({ type: 'age-curve-window-closed', sessionId });
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    document.title = 'Kalokagathia — 寿命カーブ';
  }, []);

  const closeWindow = React.useCallback(() => {
    postToHost({ type: 'age-curve-window-closed', sessionId });
    if (typeof window !== 'undefined') window.close();
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeWindow]);

  const current = slice[target];
  const effectiveFlat = current.freeEnabled
    ? flattenFreeCurvePoints(normalizeFreeCurvePoints(current.freePoints))
    : ageCurveToFreeCurvePoints(current.points5);

  return (
    <div className="min-h-screen bg-[#101014] p-5 text-white">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <div className="text-[13px] font-bold uppercase tracking-widest">Lifetime Curves（寿命カーブ）</div>
          <div className="mt-1 text-[11px] leading-relaxed text-white/55">
            年齢で変わる量（サイズ・不透明度・速度・フォース・回転）の自由曲線を編集します。自由曲線が ON の対象は、5点カーブの代わりにこの曲線で評価されます。5点カーブ自体はパネル側の著述のまま残ります。
          </div>
          {!connected && <div className="mt-1 text-[11px] text-amber-200/80">本体と未接続です（単独で開いた場合は表示のみ）。</div>}
        </div>
        <button
          onClick={closeWindow}
          className="rounded-full border border-white/20 px-3 py-1 text-[11px] text-white/70 hover:bg-white/10"
          aria-label="閉じる"
        >
          ×
        </button>
      </div>

      <div className="mb-4 flex flex-wrap gap-1.5">
        {AGE_CURVE_TARGETS.map((t) => (
          <button
            key={t}
            onClick={() => setTarget(t)}
            className={`rounded-full border px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest transition-colors ${
              t === target ? 'border-white/60 bg-white/15 text-white' : 'border-white/15 text-white/55 hover:bg-white/5'
            }`}
          >
            {TARGET_LABELS[t]}
          </button>
        ))}
      </div>

      <div className="mb-4 flex items-center gap-4">
        <AgeCurveSparkline flatPoints={effectiveFlat} width={180} height={54} />
        <div className="text-[11px] leading-relaxed text-white/55">
          {current.freeEnabled
            ? '現在の有効な曲線は自由曲線です。'
            : '現在の有効な曲線は5点カーブ（共通の形へ読み替えた表示）です。'}
        </div>
      </div>

      <Toggle
        label={`Free Curve（${TARGET_LABELS[target]}）`}
        value={current.freeEnabled}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => sendPatch({ [target]: { freeEnabled: v } })}
      />
      {current.freeEnabled && (
        <div className="mt-3">
          <FreeCurveEditor
            points={normalizeFreeCurvePoints(current.freePoints)}
            onChange={(pts) => sendPatch({ [target]: { freePoints: flattenFreeCurvePoints(pts) } })}
          />
        </div>
      )}
      <div className="mt-5 border-t border-white/10 pt-4">
        <button
          onClick={() => sendPatch({
            [target]: { freePoints: ageCurveToFreeCurvePoints(current.points5), freeEnabled: true },
          })}
          className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/75 hover:bg-white/10"
        >
          現在の5点カーブを読み替えて自由曲線にする
        </button>
        <div className="mt-2 text-[10px] leading-relaxed text-white/40">
          読み替えは評価が一致する形（5点をその位置のまま制御点にする）で行われ、5点カーブ自体は書き換えません。
        </div>
      </div>
    </div>
  );
};
