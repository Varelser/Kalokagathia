import React from 'react';
import {
  CURVE_ASSET_MAX_ANCHORS,
  CURVE_ASSET_MAX_CURVES,
  parseCurveAsset,
  sampleCurveToPoints,
  serializeCurveAsset,
  type CurveAnchor,
  type CurveDef,
} from '../lib/gpgpuCurveAssets';
import {
  CURVE_ASSET_WINDOW_SESSION_PARAM,
  isCurveAssetWindowHostMessage,
  type CurveAssetWindowClientMessage,
} from '../lib/curveAssetWindow';
import { PARAMETER_CATALOG } from '../lib/parameterCatalog';
import {
  PARAM_CURVES_MAX_TRACKS,
  parseParamCurves,
  serializeParamCurves,
  type ParamCurveTrack,
} from '../lib/gpgpuParamCurves';

/**
 * Curve asset editor window (path bundle, curve asset
 * unit): the standalone browser window that authors the
 * Bézier curve asset (config key gpgpuCurveAssets). The
 * host (the Path Assets block) owns the config; this
 * window edits the slice and sends patches back, per
 * lib/curveAssetWindow.ts.
 *
 * The preview is the XY plane: anchors and their handle
 * endpoints are draggable points, the sampled curve is
 * drawn through them. Z and exact values are edited in
 * the numeric fields below. Handles are offsets from
 * their anchor (a zero offset is a corner).
 */
export const CurveAssetsWindow: React.FC = () => {
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'curve-asset-window-local';
    return new URLSearchParams(window.location.search).get(CURVE_ASSET_WINDOW_SESSION_PARAM) ?? 'curve-asset-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);
  const [connected, setConnected] = React.useState(!hasOpener);
  const [curves, setCurves] = React.useState<CurveDef[]>([]);
  const [selected, setSelected] = React.useState(0);
  const [selectedAnchor, setSelectedAnchor] = React.useState(0);
  const lastSentRef = React.useRef<string | null>(null);
  const [tracks, setTracks] = React.useState<ParamCurveTrack[]>([]);
  const lastSentTracksRef = React.useRef<string | null>(null);
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const dragRef = React.useRef<{ anchor: number; part: 'p' | 'in' | 'out' } | null>(null);

  const postToHost = React.useCallback((message: CurveAssetWindowClientMessage) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isCurveAssetWindowHostMessage(event.data)) return;
      if (event.data.sessionId !== sessionId) return;
      const incoming = event.data.slice.gpgpuCurveAssets ?? '';
      if (incoming !== lastSentRef.current) {
        lastSentRef.current = incoming;
        setCurves(parseCurveAsset(incoming).curves);
      }
      const incomingTracks = event.data.slice.gpgpuParamCurves ?? '';
      if (incomingTracks !== lastSentTracksRef.current) {
        lastSentTracksRef.current = incomingTracks;
        setTracks(parseParamCurves(incomingTracks));
      }
      setConnected(true);
    };
    window.addEventListener('message', onMessage);
    postToHost({ type: 'curve-asset-window-ready', sessionId });
    return () => window.removeEventListener('message', onMessage);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUnload = () => postToHost({ type: 'curve-asset-window-closed', sessionId });
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    document.title = 'Kalokagathia — カーブ資産';
  }, []);

  const commit = React.useCallback((next: CurveDef[]) => {
    setCurves(next);
    const serialized = serializeCurveAsset({ v: 1, curves: next });
    lastSentRef.current = serialized;
    postToHost({ type: 'curve-asset-window-patch', sessionId, patch: { gpgpuCurveAssets: serialized } });
  }, [postToHost, sessionId]);

  const commitTracks = React.useCallback((next: ParamCurveTrack[]) => {
    setTracks(next);
    const serialized = serializeParamCurves(next);
    lastSentTracksRef.current = serialized;
    postToHost({ type: 'curve-asset-window-patch', sessionId, patch: { gpgpuParamCurves: serialized } });
  }, [postToHost, sessionId]);

  const closeWindow = React.useCallback(() => {
    postToHost({ type: 'curve-asset-window-closed', sessionId });
    if (typeof window !== 'undefined') window.close();
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeWindow]);

  const curve = curves[Math.min(selected, Math.max(0, curves.length - 1))] as CurveDef | undefined;

  const updateCurve = (patch: Partial<CurveDef>) => {
    if (!curve) return;
    commit(curves.map((c, i) => (i === selected ? { ...c, ...patch } : c)));
  };
  const updateAnchor = (index: number, patch: Partial<CurveAnchor>) => {
    if (!curve) return;
    updateCurve({ anchors: curve.anchors.map((a, i) => (i === index ? { ...a, ...patch } : a)) });
  };

  // Preview geometry: fit all anchors (+- handles) into
  // the view box with a margin.
  const view = React.useMemo(() => {
    const pts: [number, number][] = [];
    for (const c of curves) {
      for (const a of c.anchors) {
        pts.push([a.p[0], a.p[1]]);
        pts.push([a.p[0] + a.in[0], a.p[1] + a.in[1]]);
        pts.push([a.p[0] + a.out[0], a.p[1] + a.out[1]]);
      }
    }
    if (pts.length === 0) return { minX: -50, minY: -50, size: 100 };
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const size = Math.max(maxX - minX, maxY - minY, 10) * 1.2;
    return { minX: (minX + maxX) / 2 - size / 2, minY: (minY + maxY) / 2 - size / 2, size };
  }, [curves]);

  const toWorld = (event: React.PointerEvent): [number, number] | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = view.minX + ((event.clientX - rect.left) / rect.width) * view.size;
    const y = view.minY + (1 - (event.clientY - rect.top) / rect.height) * view.size;
    return [x, y];
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || !curve) return;
    const world = toWorld(event);
    if (!world) return;
    const anchor = curve.anchors[drag.anchor];
    if (!anchor) return;
    if (drag.part === 'p') {
      updateAnchor(drag.anchor, { p: [world[0], world[1], anchor.p[2]] });
    } else {
      updateAnchor(drag.anchor, {
        [drag.part]: [world[0] - anchor.p[0], world[1] - anchor.p[1], anchor[drag.part][2]],
      } as Partial<CurveAnchor>);
    }
  };

  const sampled = curve ? sampleCurveToPoints(curve) : [];
  // World (x, y) -> SVG (x, -y): the view box below covers
  // [minX, minX+size] x [-minY-size, -minY] in SVG space.
  const toSvg = (x: number, y: number): [number, number] => [x, -y];
  const sampledPath = sampled
    .map((p, i) => {
      const [sx, sy] = toSvg(p.x, p.y);
      return `${i === 0 ? 'M' : 'L'} ${sx.toFixed(2)} ${sy.toFixed(2)}`;
    })
    .join(' ') + (curve?.closed && sampled.length > 2 ? ' Z' : '');

  const anchor = curve?.anchors[Math.min(selectedAnchor, Math.max(0, (curve?.anchors.length ?? 1) - 1))];

  const numField = (
    label: string,
    value: number,
    onChange: (v: number) => void,
  ) => (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-neutral-400">{label}</span>
      <input
        type="number"
        step={1}
        value={Number.isFinite(value) ? Math.round(value * 100) / 100 : 0}
        onChange={(event) => {
          const v = Number(event.target.value);
          if (Number.isFinite(v)) onChange(v);
        }}
        className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700 w-full"
      />
    </label>
  );

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 p-4">
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-sm font-semibold">カーブ資産（ベジェ）</h1>
        <button
          type="button"
          onClick={closeWindow}
          className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
        >
          閉じる (Esc)
        </button>
      </div>
      <p className="text-xs text-neutral-400 mb-4">
        カーブはパス資産の第4の源として、弧長表つきのパスに変換されて追従・分布・掃引に届きます。ハンドルは制御点からの相対位置です（0 は角）。
        プレビューは XY 平面で、点とハンドル端はドラッグできます。変更は本体の設定へ即時に反映されます。
      </p>
      {!connected && (
        <p className="text-xs text-amber-300 mb-4">本体との接続を待っています…</p>
      )}
      <div className="flex gap-2 mb-3 flex-wrap">
        {curves.map((c, i) => (
          <button
            key={i}
            type="button"
            onClick={() => { setSelected(i); setSelectedAnchor(0); }}
            className={`px-2 py-1 text-xs rounded ${i === selected ? 'bg-neutral-600' : 'bg-neutral-800 hover:bg-neutral-700'}`}
          >
            {c.name || `カーブ ${i + 1}`}{c.closed ? '（閉）' : ''}
          </button>
        ))}
        <button
          type="button"
          disabled={curves.length >= CURVE_ASSET_MAX_CURVES}
          onClick={() => commit([...curves, {
            name: '',
            closed: false,
            anchors: [
              { p: [-40, 0, 0], in: [0, 0, 0], out: [15, 20, 0] },
              { p: [40, 0, 0], in: [-15, 20, 0], out: [0, 0, 0] },
            ],
          }])}
          className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
        >
          カーブを追加
        </button>
      </div>
      {curve && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="text"
              value={curve.name}
              placeholder="カーブ名"
              onChange={(event) => updateCurve({ name: event.target.value })}
              className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
            />
            <label className="flex items-center gap-1 text-xs text-neutral-300">
              <input
                type="checkbox"
                checked={curve.closed}
                onChange={(event) => updateCurve({ closed: event.target.checked })}
              />
              閉じたカーブ
            </label>
            <button
              type="button"
              disabled={curve.anchors.length >= CURVE_ASSET_MAX_ANCHORS}
              onClick={() => {
                const last = curve.anchors[curve.anchors.length - 1];
                updateCurve({ anchors: [...curve.anchors, { p: [last.p[0] + 30, last.p[1], last.p[2]], in: [0, 0, 0], out: [0, 0, 0] }] });
              }}
              className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
            >
              制御点を追加
            </button>
            <button
              type="button"
              onClick={() => commit(curves.filter((_, i) => i !== selected))}
              className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-red-900"
            >
              このカーブを削除
            </button>
          </div>
          <svg
            ref={svgRef}
            viewBox={`${view.minX} ${-view.minY - view.size} ${view.size} ${view.size}`}
            className="w-full rounded border border-neutral-800 bg-neutral-900"
            style={{ height: 380, touchAction: 'none' }}
            onPointerMove={onPointerMove}
            onPointerUp={() => { dragRef.current = null; }}
            onPointerLeave={() => { dragRef.current = null; }}
          >
            {sampledPath && <path d={sampledPath} fill="none" stroke="#e5e5e5" strokeWidth={view.size / 220} />}
            {curve.anchors.map((a, i) => {
              const [hx1, hy1] = toSvg(a.p[0] + a.in[0], a.p[1] + a.in[1]);
              const [hx2, hy2] = toSvg(a.p[0] + a.out[0], a.p[1] + a.out[1]);
              const [px, py] = toSvg(a.p[0], a.p[1]);
              const r = view.size / 90;
              return (
                <g key={i}>
                  <line x1={hx1} y1={hy1} x2={px} y2={py} stroke="#737373" strokeWidth={view.size / 400} />
                  <line x1={px} y1={py} x2={hx2} y2={hy2} stroke="#737373" strokeWidth={view.size / 400} />
                  <circle
                    cx={hx1} cy={hy1} r={r * 0.7} fill="#a3a3a3" style={{ cursor: 'grab' }}
                    onPointerDown={(event) => { event.preventDefault(); setSelectedAnchor(i); dragRef.current = { anchor: i, part: 'in' }; }}
                  />
                  <circle
                    cx={hx2} cy={hy2} r={r * 0.7} fill="#a3a3a3" style={{ cursor: 'grab' }}
                    onPointerDown={(event) => { event.preventDefault(); setSelectedAnchor(i); dragRef.current = { anchor: i, part: 'out' }; }}
                  />
                  <circle
                    cx={px} cy={py} r={r} fill={i === selectedAnchor ? '#ffffff' : '#d4d4d4'} stroke="#171717" style={{ cursor: 'grab' }}
                    onPointerDown={(event) => { event.preventDefault(); setSelectedAnchor(i); dragRef.current = { anchor: i, part: 'p' }; }}
                  />
                </g>
              );
            })}
          </svg>
          {anchor && (
            <div className="rounded border border-neutral-800 bg-neutral-900 p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold">制御点 {Math.min(selectedAnchor, curve.anchors.length - 1) + 1} / {curve.anchors.length}</span>
                <button
                  type="button"
                  disabled={curve.anchors.length <= 2}
                  onClick={() => updateCurve({ anchors: curve.anchors.filter((_, i) => i !== selectedAnchor) })}
                  className="px-2 py-0.5 text-xs rounded bg-neutral-800 hover:bg-red-900 disabled:opacity-40"
                >
                  この制御点を削除
                </button>
              </div>
              <div className="flex gap-1 mb-2 flex-wrap">
                {curve.anchors.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setSelectedAnchor(i)}
                    className={`px-2 py-0.5 text-xs rounded ${i === selectedAnchor ? 'bg-neutral-600' : 'bg-neutral-800 hover:bg-neutral-700'}`}
                  >
                    {i + 1}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {numField('点 X', anchor.p[0], (v) => updateAnchor(selectedAnchor, { p: [v, anchor.p[1], anchor.p[2]] }))}
                {numField('点 Y', anchor.p[1], (v) => updateAnchor(selectedAnchor, { p: [anchor.p[0], v, anchor.p[2]] }))}
                {numField('点 Z', anchor.p[2], (v) => updateAnchor(selectedAnchor, { p: [anchor.p[0], anchor.p[1], v] }))}
                {numField('In X（相対）', anchor.in[0], (v) => updateAnchor(selectedAnchor, { in: [v, anchor.in[1], anchor.in[2]] }))}
                {numField('In Y（相対）', anchor.in[1], (v) => updateAnchor(selectedAnchor, { in: [anchor.in[0], v, anchor.in[2]] }))}
                {numField('In Z（相対）', anchor.in[2], (v) => updateAnchor(selectedAnchor, { in: [anchor.in[0], anchor.in[1], v] }))}
                {numField('Out X（相対）', anchor.out[0], (v) => updateAnchor(selectedAnchor, { out: [v, anchor.out[1], anchor.out[2]] }))}
                {numField('Out Y（相対）', anchor.out[1], (v) => updateAnchor(selectedAnchor, { out: [anchor.out[0], v, anchor.out[2]] }))}
                {numField('Out Z（相対）', anchor.out[2], (v) => updateAnchor(selectedAnchor, { out: [anchor.out[0], anchor.out[1], v] }))}
              </div>
            </div>
          )}
        </div>
      )}
      {curves.length === 0 && (
        <p className="text-xs text-neutral-400">カーブは未登録です（パス資産は従来の3源のまま）。</p>
      )}

      <div className="mt-6 rounded border border-neutral-800 bg-neutral-900 p-3">
        <div className="text-xs font-semibold mb-1">パラメータキーフレーム（トラック）</div>
        <p className="text-[11px] text-neutral-400 mb-2">
          数値パラメータを、上のカーブ資産の形で時間駆動します。カーブは関数として読みます（制御点を x の昇順に並べ、y を線形補間）。値はパラメータの範囲で丸められます。対象は数値パラメータのみです。
        </p>
        {tracks.map((track, i) => (
          <div key={i} className="flex items-center gap-2 mb-1 flex-wrap">
            <select
              value={track.param}
              onChange={(e) => commitTracks(tracks.map((t, j) => (j === i ? { ...t, param: e.target.value } : t)))}
              className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700 max-w-[220px]"
            >
              {PARAMETER_CATALOG.map((entry) => (<option key={entry.key} value={entry.key}>{entry.label}（{entry.key}）</option>))}
            </select>
            <select
              value={track.curve}
              onChange={(e) => commitTracks(tracks.map((t, j) => (j === i ? { ...t, curve: e.target.value } : t)))}
              className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
            >
              <option value="">カーブ未選択</option>
              {curves.map((c) => (<option key={c.name} value={c.name}>{c.name || '（無名）'}</option>))}
            </select>
            <label className="flex items-center gap-1 text-[11px] text-neutral-300">
              開始(秒)
              <input type="number" step={0.5} value={track.timeStart} onChange={(e) => commitTracks(tracks.map((t, j) => (j === i ? { ...t, timeStart: Number(e.target.value) } : t)))} className="w-20 px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700" />
            </label>
            <label className="flex items-center gap-1 text-[11px] text-neutral-300">
              終了(秒)
              <input type="number" step={0.5} value={track.timeEnd} onChange={(e) => commitTracks(tracks.map((t, j) => (j === i ? { ...t, timeEnd: Number(e.target.value) } : t)))} className="w-20 px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700" />
            </label>
            <button type="button" onClick={() => commitTracks(tracks.filter((_, j) => j !== i))} className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-red-900">削除</button>
          </div>
        ))}
        <button
          type="button"
          disabled={tracks.length >= PARAM_CURVES_MAX_TRACKS || curves.length === 0}
          onClick={() => {
            const used = new Set(tracks.map((t) => t.param));
            const entry = PARAMETER_CATALOG.find((e) => !used.has(e.key));
            if (!entry) return;
            commitTracks([...tracks, { param: entry.key, curve: curves[0]?.name ?? '', timeStart: 0, timeEnd: 10 }]);
          }}
          className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
        >
          トラックを追加
        </button>
      </div>
    </div>
  );
};
