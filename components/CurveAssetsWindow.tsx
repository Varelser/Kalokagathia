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
  PARAM_LAYERS_MAX,
  PARAM_LAYER_CLIPS_MAX,
  parseParamCurveDocument,
  parseParamCurves,
  type ParamCurveProblem,
  type ParamCurveTrack,
} from '../lib/gpgpuParamCurves';
import { useT, type UiStringId } from '../lib/i18n';

/* ------------------------------------------------------------------ */
/* TIME-LAYERING authoring: the layers half of the param-curves        */
/* document. The window keeps layers as RAW parsed records (not the    */
/* grammar's effective form) so that entries the grammar drops stay    */
/* visible here — greyed, with their reason — and unrelated edits      */
/* never silently rewrite or erase them. The grammar                   */
/* (lib/gpgpuParamCurves.ts) stays the single source of truth for      */
/* what is effective and why the rest is not.                          */
/* ------------------------------------------------------------------ */

type RawRecord = Record<string, unknown>;

const isRawRecord = (v: unknown): v is RawRecord => typeof v === 'object' && v !== null;
const rawLayerClips = (layer: unknown): RawRecord[] =>
  isRawRecord(layer) && Array.isArray(layer.clips) ? (layer.clips as RawRecord[]) : [];
const rawLayerName = (layer: unknown): string =>
  isRawRecord(layer) && typeof layer.name === 'string' ? layer.name : '';
const rawLayerMode = (layer: unknown): string =>
  isRawRecord(layer) && typeof layer.mode === 'string' ? layer.mode : '';
const rawLayerWeight = (layer: unknown): number => {
  const w = isRawRecord(layer) ? Number(layer.weight) : NaN;
  return Number.isFinite(w) ? w : 1;
};
const rawLayerMuted = (layer: unknown): boolean => isRawRecord(layer) && layer.muted === true;
const rawClipParam = (clip: RawRecord): string => (typeof clip.param === 'string' ? clip.param : '');
const rawClipStart = (clip: RawRecord): number => Number(clip.start);
const rawClipEnd = (clip: RawRecord): number => Number(clip.end);

/** The raw layers array of a param-curves document, exactly
 *  as authored (entries the grammar would drop included, in
 *  document order — problem indices refer to this order). */
function parseRawLayers(data: string | null | undefined): unknown[] {
  if (!data) return [];
  try {
    const parsed = JSON.parse(data) as { layers?: unknown } | null;
    return parsed && Array.isArray(parsed.layers) ? [...parsed.layers] : [];
  } catch {
    return [];
  }
}

/** Serialize tracks + raw layers back into one document,
 *  under the same law as the grammar's serializer: '' when
 *  both are empty, the layers key omitted when there are
 *  no layers. */
function serializeLayeredDocument(tracks: readonly ParamCurveTrack[], layers: readonly unknown[]): string {
  if (tracks.length === 0 && layers.length === 0) return '';
  const doc: { tracks: ParamCurveTrack[]; layers?: unknown[] } = { tracks: [...tracks] };
  if (layers.length > 0) doc.layers = [...layers];
  return JSON.stringify(doc);
}

const LAYER_REASON_IDS: Record<string, UiStringId> = {
  'clip-track-not-found': 'track.layers.reason.clip-track-not-found',
  'clip-window-invalid': 'track.layers.reason.clip-window-invalid',
  'clip-overlap-in-layer': 'track.layers.reason.clip-overlap-in-layer',
  'layer-mode-invalid': 'track.layers.reason.layer-mode-invalid',
  'multiply-base-zero': 'track.layers.reason.multiply-base-zero',
  'layer-cap-exceeded': 'track.layers.reason.layer-cap-exceeded',
  'clip-cap-exceeded': 'track.layers.reason.clip-cap-exceeded',
};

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
  const [layers, setLayers] = React.useState<unknown[]>([]);
  const [selectedLayer, setSelectedLayer] = React.useState(0);
  const tracksRef = React.useRef<ParamCurveTrack[]>([]);
  const layersRef = React.useRef<unknown[]>([]);
  const lastSentDocRef = React.useRef<string | null>(null);
  const tt = useT();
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
      const incomingDoc = event.data.slice.gpgpuParamCurves ?? '';
      if (incomingDoc !== lastSentDocRef.current) {
        lastSentDocRef.current = incomingDoc;
        const nextTracks = parseParamCurves(incomingDoc);
        tracksRef.current = nextTracks;
        setTracks(nextTracks);
        const nextLayers = parseRawLayers(incomingDoc);
        layersRef.current = nextLayers;
        setLayers(nextLayers);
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

  /* One commit path for the whole param-curves document:
   * tracks and layers travel together, so editing one side
   * can never erase the other. */
  const commitDocument = React.useCallback((nextTracks: ParamCurveTrack[], nextLayers: unknown[]) => {
    tracksRef.current = nextTracks;
    setTracks(nextTracks);
    layersRef.current = nextLayers;
    setLayers(nextLayers);
    const serialized = serializeLayeredDocument(nextTracks, nextLayers);
    lastSentDocRef.current = serialized;
    postToHost({ type: 'curve-asset-window-patch', sessionId, patch: { gpgpuParamCurves: serialized } });
  }, [postToHost, sessionId]);

  const commitTracks = React.useCallback((next: ParamCurveTrack[]) => {
    commitDocument(next, layersRef.current);
  }, [commitDocument]);

  const commitLayers = React.useCallback((next: unknown[]) => {
    commitDocument(tracksRef.current, next);
  }, [commitDocument]);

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

  /* ---- TIME-LAYERING authoring: diagnosis + layer editing ----
   * The diagnosis is the grammar's own parse of the document
   * this window would commit, so the reasons shown are the
   * grammar's reasons, verbatim. Problem indices are raw
   * document indices, which is why the window state keeps the
   * raw layers (see the helpers at the top of this file). */
  const layerDiagnosis = React.useMemo(
    () => parseParamCurveDocument(serializeLayeredDocument(tracks, layers)),
    [tracks, layers],
  );
  const clipProblemByKey = React.useMemo(() => {
    const map = new Map<string, ParamCurveProblem['reason']>();
    for (const p of layerDiagnosis.problems) {
      if (p.layerIndex !== undefined && p.clipIndex !== undefined) {
        map.set(`${p.layerIndex}:${p.clipIndex}`, p.reason);
      }
    }
    return map;
  }, [layerDiagnosis]);
  const droppedLayerIndexes = React.useMemo(() => {
    const set = new Set<number>();
    for (const p of layerDiagnosis.problems) {
      if (p.layerIndex === undefined || p.clipIndex !== undefined) continue;
      if (p.reason === 'layer-mode-invalid' || p.reason === 'layer-cap-exceeded') set.add(p.layerIndex);
    }
    return set;
  }, [layerDiagnosis]);
  const layerProblems = layerDiagnosis.problems.filter((p) => p.layerIndex !== undefined);
  const axisMax = React.useMemo(() => {
    let max = 10;
    for (const t of tracks) max = Math.max(max, t.timeEnd);
    for (const l of layers) {
      for (const c of rawLayerClips(l)) {
        const e = rawClipEnd(c);
        if (Number.isFinite(e)) max = Math.max(max, e);
      }
    }
    return Math.ceil(max);
  }, [tracks, layers]);
  const selLayer = Math.min(selectedLayer, Math.max(0, layers.length - 1));

  const updateLayer = (index: number, patch: RawRecord) => {
    commitLayers(layers.map((l, i) => (i === index && isRawRecord(l) ? { ...l, ...patch } : l)));
  };
  const updateClip = (layerIndex: number, clipIndex: number, patch: RawRecord) => {
    const layer = layers[layerIndex];
    if (!isRawRecord(layer)) return;
    updateLayer(layerIndex, {
      clips: rawLayerClips(layer).map((c, i) => (i === clipIndex ? { ...c, ...patch } : c)),
    });
  };

  const [dragPreview, setDragPreview] = React.useState<{
    layer: number;
    clip: number;
    start: number;
    end: number;
  } | null>(null);
  const laneDragRef = React.useRef<{
    layer: number;
    clip: number;
    kind: 'move' | 'resize';
    startX: number;
    laneWidth: number;
    origStart: number;
    origEnd: number;
  } | null>(null);
  const onClipPointerDown = (
    event: React.PointerEvent,
    layerIndex: number,
    clipIndex: number,
    kind: 'move' | 'resize',
  ) => {
    const lane = (event.currentTarget as HTMLElement).closest('[data-lane]');
    const width = lane?.getBoundingClientRect().width ?? 0;
    const clip = rawLayerClips(layers[layerIndex])[clipIndex];
    if (!clip || width <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    laneDragRef.current = {
      layer: layerIndex,
      clip: clipIndex,
      kind,
      startX: event.clientX,
      laneWidth: width,
      origStart: rawClipStart(clip),
      origEnd: rawClipEnd(clip),
    };
  };
  const onClipPointerMove = (event: React.PointerEvent) => {
    const drag = laneDragRef.current;
    if (!drag) return;
    const dSec = ((event.clientX - drag.startX) / drag.laneWidth) * axisMax;
    const q = (v: number) => Math.round(v / 0.05) * 0.05;
    if (drag.kind === 'move') {
      const start = Math.max(0, q(drag.origStart + dSec));
      setDragPreview({ layer: drag.layer, clip: drag.clip, start, end: start + (drag.origEnd - drag.origStart) });
    } else {
      const end = Math.max(drag.origStart + 0.1, q(drag.origEnd + dSec));
      setDragPreview({ layer: drag.layer, clip: drag.clip, start: drag.origStart, end });
    }
  };
  const onClipPointerUp = () => {
    const drag = laneDragRef.current;
    laneDragRef.current = null;
    if (drag && dragPreview && dragPreview.layer === drag.layer && dragPreview.clip === drag.clip) {
      updateClip(drag.layer, drag.clip, { start: dragPreview.start, end: dragPreview.end });
    }
    setDragPreview(null);
  };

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

      <div className="mt-4 rounded border border-neutral-800 bg-neutral-900 p-3">
        <div className="text-xs font-semibold mb-1">{tt('track.layers.heading')}</div>
        <p className="text-[11px] text-neutral-400 mb-2">{tt('track.layers.intro')}</p>
        {layers.length === 0 && (
          <p className="text-xs text-neutral-400 mb-2">{tt('track.layers.empty')}</p>
        )}
        <div className="flex flex-col gap-1 mb-2">
          {layers.map((layer, li) => {
            const clips = rawLayerClips(layer);
            const mode = rawLayerMode(layer);
            const modeValid = mode === 'replace' || mode === 'add' || mode === 'multiply';
            const muted = rawLayerMuted(layer);
            return (
              <div
                key={li}
                onClick={() => setSelectedLayer(li)}
                className={`flex items-center gap-2 flex-wrap rounded px-2 py-1 ${li === selLayer ? 'bg-neutral-800' : ''} ${muted ? 'opacity-60' : ''}`}
              >
                {isRawRecord(layer) ? (
                  <>
                    <input
                      type="text"
                      value={rawLayerName(layer)}
                      placeholder={tt('track.layers.namePlaceholder')}
                      onChange={(e) => updateLayer(li, { name: e.target.value })}
                      className="w-32 px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
                    />
                    <label className="flex items-center gap-1 text-[11px] text-neutral-300">
                      {tt('track.layers.modeLabel')}
                      <select
                        value={mode}
                        onChange={(e) => updateLayer(li, { mode: e.target.value })}
                        className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
                      >
                        {!modeValid && <option value={mode}>{mode}</option>}
                        <option value="replace">{tt('track.layers.mode.replace')}</option>
                        <option value="add">{tt('track.layers.mode.add')}</option>
                        <option value="multiply">{tt('track.layers.mode.multiply')}</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-1 text-[11px] text-neutral-300">
                      {tt('track.layers.weightLabel')}
                      <input
                        type="number"
                        step={0.05}
                        min={0}
                        max={1}
                        value={rawLayerWeight(layer)}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) updateLayer(li, { weight: Math.min(1, Math.max(0, v)) });
                        }}
                        className="w-16 px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
                      />
                    </label>
                    <label className="flex items-center gap-1 text-[11px] text-neutral-300">
                      <input
                        type="checkbox"
                        checked={muted}
                        onChange={(e) => updateLayer(li, { muted: e.target.checked })}
                      />
                      {tt('track.layers.mutedLabel')}
                    </label>
                    <span className="text-[11px] text-neutral-400">
                      {tt('track.layers.clipCount', { count: clips.length })}
                    </span>
                    <button
                      type="button"
                      disabled={li === 0}
                      onClick={() =>
                        commitLayers(layers.map((l, j) => (j === li - 1 ? layers[li] : j === li ? layers[li - 1] : l)))
                      }
                      className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
                    >
                      {tt('track.layers.moveUp')}
                    </button>
                    <button
                      type="button"
                      disabled={li === layers.length - 1}
                      onClick={() =>
                        commitLayers(layers.map((l, j) => (j === li + 1 ? layers[li] : j === li ? layers[li + 1] : l)))
                      }
                      className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
                    >
                      {tt('track.layers.moveDown')}
                    </button>
                    <button
                      type="button"
                      onClick={() => commitLayers(layers.filter((_, j) => j !== li))}
                      className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-red-900"
                    >
                      {tt('track.layers.deleteLayer')}
                    </button>
                  </>
                ) : (
                  <>
                    <span className="text-[11px] text-neutral-500">{tt('track.layers.brokenLayer')}</span>
                    <button
                      type="button"
                      onClick={() => commitLayers(layers.filter((_, j) => j !== li))}
                      className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-red-900"
                    >
                      {tt('track.layers.deleteLayer')}
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
        <button
          type="button"
          disabled={layers.length >= PARAM_LAYERS_MAX}
          onClick={() => {
            commitLayers([...layers, { name: '', mode: 'replace', weight: 1, muted: false, clips: [] }]);
            setSelectedLayer(layers.length);
          }}
          className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40 mb-3"
        >
          {tt('track.layers.addLayer')}
        </button>

        {layers.length > 0 && (
          <div className="rounded border border-neutral-800 bg-neutral-950 p-2 mb-3">
            <div className="flex gap-2 mb-1">
              <div className="w-[110px] shrink-0" />
              <div className="relative flex-1 h-4">
                {Array.from({ length: Math.floor(axisMax / 5) + 1 }, (_, k) => k * 5).map((sec) => (
                  <span
                    key={sec}
                    className="absolute text-[9px] text-neutral-500"
                    style={{ left: `${(sec / axisMax) * 100}%` }}
                  >
                    {sec}s
                  </span>
                ))}
              </div>
            </div>
            {layers.map((layer, li) => {
              const clips = rawLayerClips(layer);
              const muted = rawLayerMuted(layer);
              const layerDropped = droppedLayerIndexes.has(li);
              return (
                <div key={li} className="flex gap-2 items-center mb-1">
                  <div
                    className={`w-[110px] shrink-0 text-[10px] truncate ${muted || layerDropped ? 'text-neutral-500' : 'text-neutral-300'}`}
                  >
                    {rawLayerName(layer) || `#${li + 1}`} · {rawLayerMode(layer)}
                    {muted ? ` · ${tt('track.layers.mutedLabel')}` : ''}
                  </div>
                  <div data-lane className="relative flex-1 h-7 rounded bg-neutral-900 border border-neutral-800">
                    {clips.map((clip, ci) => {
                      const rawStart = rawClipStart(clip);
                      const rawEnd = rawClipEnd(clip);
                      if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return null;
                      const preview =
                        dragPreview && dragPreview.layer === li && dragPreview.clip === ci ? dragPreview : null;
                      const start = preview ? preview.start : rawStart;
                      const end = preview ? preview.end : rawEnd;
                      const reason = clipProblemByKey.get(`${li}:${ci}`);
                      const dropped = reason !== undefined || layerDropped;
                      const mode = rawLayerMode(layer);
                      const modeClass = dropped
                        ? 'bg-neutral-800 text-neutral-500 border border-dashed border-neutral-600'
                        : mode === 'add'
                          ? 'bg-neutral-400 text-neutral-900'
                          : mode === 'multiply'
                            ? 'bg-neutral-600 text-white'
                            : 'bg-neutral-500 text-white';
                      return (
                        <div
                          key={ci}
                          title={reason ? tt(LAYER_REASON_IDS[reason] ?? 'track.layers.droppedTag') : rawClipParam(clip)}
                          className={`absolute top-[3px] h-[20px] rounded px-1 text-[9px] leading-[20px] truncate select-none ${modeClass} ${muted ? 'opacity-40' : ''}`}
                          style={{
                            left: `${(start / axisMax) * 100}%`,
                            width: `${Math.max(((end - start) / axisMax) * 100, 1.2)}%`,
                            cursor: 'grab',
                            touchAction: 'none',
                          }}
                          onPointerDown={(e) => onClipPointerDown(e, li, ci, 'move')}
                          onPointerMove={onClipPointerMove}
                          onPointerUp={onClipPointerUp}
                        >
                          {rawClipParam(clip)}
                          {dropped ? ` (${tt('track.layers.droppedTag')})` : ''}
                          <span
                            className="absolute right-0 top-0 h-full w-2"
                            style={{ cursor: 'ew-resize' }}
                            onPointerDown={(e) => onClipPointerDown(e, li, ci, 'resize')}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {layers.length > 0 && isRawRecord(layers[selLayer]) && (
          <div className="mb-3">
            {rawLayerClips(layers[selLayer]).map((clip, ci) => {
              const param = rawClipParam(clip);
              const trackParams = tracks.map((t) => t.param);
              const options =
                param === '' || trackParams.includes(param) ? trackParams : [param, ...trackParams];
              const reason = clipProblemByKey.get(`${selLayer}:${ci}`);
              const startValue = rawClipStart(clip);
              const endValue = rawClipEnd(clip);
              return (
                <div key={ci} className="flex items-center gap-2 mb-1 flex-wrap">
                  <select
                    value={param}
                    onChange={(e) => updateClip(selLayer, ci, { param: e.target.value })}
                    className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700 max-w-[220px]"
                  >
                    {options.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1 text-[11px] text-neutral-300">
                    {tt('track.layers.clipStart')}
                    <input
                      type="number"
                      step={0.1}
                      value={Number.isFinite(startValue) ? startValue : ''}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) updateClip(selLayer, ci, { start: v });
                      }}
                      className="w-20 px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[11px] text-neutral-300">
                    {tt('track.layers.clipEnd')}
                    <input
                      type="number"
                      step={0.1}
                      value={Number.isFinite(endValue) ? endValue : ''}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) updateClip(selLayer, ci, { end: v });
                      }}
                      className="w-20 px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      updateLayer(selLayer, {
                        clips: rawLayerClips(layers[selLayer]).filter((_, j) => j !== ci),
                      })
                    }
                    className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-red-900"
                  >
                    {tt('track.layers.deleteClip')}
                  </button>
                  {reason && (
                    <span className="text-[11px] text-red-300">
                      {tt(LAYER_REASON_IDS[reason] ?? 'track.layers.droppedTag')}
                    </span>
                  )}
                </div>
              );
            })}
            {tracks.length === 0 && (
              <p className="text-[11px] text-neutral-400">{tt('track.layers.noTracks')}</p>
            )}
            <button
              type="button"
              disabled={tracks.length === 0 || rawLayerClips(layers[selLayer]).length >= PARAM_LAYER_CLIPS_MAX}
              onClick={() =>
                updateLayer(selLayer, {
                  clips: [
                    ...rawLayerClips(layers[selLayer]),
                    { param: tracks[0]?.param ?? '', start: 0, end: 2 },
                  ],
                })
              }
              className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
            >
              {tt('track.layers.addClip')}
            </button>
          </div>
        )}

        {layerProblems.length > 0 && (
          <div className="rounded border border-red-900/60 bg-red-950/30 p-2">
            <div className="text-[11px] font-semibold text-red-200 mb-1">{tt('track.layers.problemsHeading')}</div>
            {layerProblems.map((p, i) => (
              <div key={i} className="text-[11px] text-red-200">
                {p.clipIndex !== undefined
                  ? tt('track.layers.problemItem', {
                      layer: (p.layerIndex ?? 0) + 1,
                      param: p.param || '—',
                      reason: tt(LAYER_REASON_IDS[p.reason] ?? 'track.layers.droppedTag'),
                    })
                  : tt('track.layers.problemItemLayer', {
                      layer: (p.layerIndex ?? 0) + 1,
                      reason: tt(LAYER_REASON_IDS[p.reason] ?? 'track.layers.droppedTag'),
                    })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
