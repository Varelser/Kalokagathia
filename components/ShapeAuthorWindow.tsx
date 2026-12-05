import React from 'react';
import {
  SHAPE_AUTHORING_MAX_STEPS,
  parseShapeAuthoring,
  serializeShapeAuthoring,
  summarizeShapeAuthoring,
  type ShapeAuthoringDef,
  type ShapeAuthoringOperand,
  type ShapeAuthoringStep,
} from '../lib/gpgpuShapeAuthoring';
import { CSG_OPERATION_KINDS, CSG_PRIMITIVE_KINDS, type CsgOperationKind, type CsgPrimitiveKind } from '../lib/csgCore';
import {
  SHAPE_AUTHOR_WINDOW_SESSION_PARAM,
  isShapeAuthorWindowHostMessage,
  type ShapeAuthorWindowClientMessage,
  type ShapeAuthorWindowPatch,
  type ShapeAuthorWindowSlice,
} from '../lib/shapeAuthorWindow';

const OP_LABELS: Record<CsgOperationKind, string> = {
  union: '和 (union)',
  difference: '差 (difference)',
  intersection: '積 (intersection)',
};

function defaultPrimitive(): ShapeAuthoringOperand {
  return { type: 'primitive', kind: 'sphere', size: 2, segments: 32, offset: [0, 0, 0] };
}

function defaultExtrude(): ShapeAuthoringOperand {
  return { type: 'extrude', profile: 'circle', size: 2, segments: 24, height: 1, divisions: 1, twistDegrees: 0, scaleTop: 1, offset: [0, 0, 0] };
}

function defaultLoft(): ShapeAuthoringOperand {
  return {
    type: 'loft',
    sections: [
      { profile: 'circle', size: 2, segments: 24, z: 0, scale: 1, rotationDegrees: 0 },
      { profile: 'circle', size: 1.2, segments: 24, z: 1.5, scale: 1, rotationDegrees: 0 },
    ],
    pointsPerSection: 24,
    offset: [0, 0, 0],
  };
}

const numCls = 'w-20 rounded bg-black/40 border border-white/15 px-1.5 py-1 font-mono text-[11px] outline-none focus:border-white/40';
const selCls = 'rounded bg-black/40 border border-white/15 px-1.5 py-1 text-[11px] outline-none focus:border-white/40';
const btnCls = 'px-2 py-1 rounded border border-white/25 text-[10px] hover:border-white/50 disabled:opacity-40';

/**
 * Shape authoring window (SHAPE-AUTHOR stage 1): the
 * standalone window that authors the gpgpuShapeAuthoring
 * operation sequence. The host (the CSG block in the panel)
 * owns the config; this window edits the def and sends the
 * serialised entity back as a patch, per
 * lib/shapeAuthorWindow.ts. Stage 1 is the authoring surface
 * only — evaluating the sequence into a surface is the
 * later surface-connection stage.
 */
export const ShapeAuthorWindow: React.FC = () => {
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'shape-author-window-local';
    return new URLSearchParams(window.location.search).get(SHAPE_AUTHOR_WINDOW_SESSION_PARAM) ?? 'shape-author-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);
  const [connected, setConnected] = React.useState(!hasOpener);
  const [slice, setSlice] = React.useState<ShapeAuthorWindowSlice>({ gpgpuShapeAuthoring: '' });
  const lastSliceRef = React.useRef('');

  const postToHost = React.useCallback((message: ShapeAuthorWindowClientMessage) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  const sendPatch = React.useCallback((patch: ShapeAuthorWindowPatch) => {
    setSlice((current) => ({ ...current, ...patch }));
    postToHost({ type: 'shape-author-window-patch', sessionId, patch });
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isShapeAuthorWindowHostMessage(event.data)) return;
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
    postToHost({ type: 'shape-author-window-ready', sessionId });
    return () => window.removeEventListener('message', onMessage);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUnload = () => postToHost({ type: 'shape-author-window-closed', sessionId });
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    document.title = 'Kalokagathia — 形状著述';
  }, []);

  const closeWindow = React.useCallback(() => {
    postToHost({ type: 'shape-author-window-closed', sessionId });
    if (typeof window !== 'undefined') window.close();
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeWindow]);

  const { def, issues } = React.useMemo(() => parseShapeAuthoring(slice.gpgpuShapeAuthoring), [slice.gpgpuShapeAuthoring]);

  const commit = React.useCallback((next: ShapeAuthoringDef) => {
    sendPatch({ gpgpuShapeAuthoring: serializeShapeAuthoring(next) });
  }, [sendPatch]);

  const updateStep = (index: number, step: ShapeAuthoringStep) => {
    const steps = def.steps.map((s, i) => (i === index ? step : s));
    commit({ steps });
  };

  const removeStep = (index: number) => {
    const steps = def.steps.filter((_, i) => i !== index)
      .map((s, i) => (i === 0 ? { ...s, op: 'union' as CsgOperationKind } : s));
    commit({ steps });
  };

  const moveStep = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= def.steps.length) return;
    const steps = def.steps.slice();
    const [moved] = steps.splice(index, 1);
    steps.splice(target, 0, moved);
    commit({ steps: steps.map((s, i) => (i === 0 ? { ...s, op: 'union' as CsgOperationKind } : s)) });
  };

  const addStep = () => {
    if (def.steps.length >= SHAPE_AUTHORING_MAX_STEPS) return;
    commit({ steps: [...def.steps, { op: 'union', operand: defaultPrimitive() }] });
  };

  const renderOperand = (index: number, operand: ShapeAuthoringOperand, onChange: (o: ShapeAuthoringOperand) => void) => {
    const num = (label: string, value: number, apply: (v: number) => ShapeAuthoringOperand, step = 0.1) => (
      <label className="flex items-center gap-1 text-[10px] text-white/55">
        {label}
        <input
          type="number"
          value={value}
          step={step}
          onChange={(event) => {
            const v = Number(event.target.value);
            if (Number.isFinite(v)) onChange(apply(v));
          }}
          className={numCls}
        />
      </label>
    );
    const offset = (
      <span className="flex items-center gap-1">
        {(['x', 'y', 'z'] as const).map((axis, ai) => (
          <label key={axis} className="flex items-center gap-1 text-[10px] text-white/55">
            {axis}
            <input
              type="number"
              value={operand.offset[ai]}
              step={0.1}
              onChange={(event) => {
                const v = Number(event.target.value);
                if (!Number.isFinite(v)) return;
                const next: [number, number, number] = [operand.offset[0], operand.offset[1], operand.offset[2]];
                next[ai] = v;
                onChange({ ...operand, offset: next });
              }}
              className={numCls}
            />
          </label>
        ))}
      </span>
    );
    return (
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={operand.type}
          onChange={(event) => onChange(event.target.value === 'extrude' ? defaultExtrude() : event.target.value === 'loft' ? defaultLoft() : defaultPrimitive())}
          className={selCls}
        >
          <option value="primitive">基本形状</option>
          <option value="extrude">押し出し</option>
          <option value="loft">ロフト（断面の列）</option>
        </select>
        {operand.type === 'primitive' ? (
          <>
            <select
              value={operand.kind}
              onChange={(event) => onChange({ ...operand, kind: event.target.value as CsgPrimitiveKind })}
              className={selCls}
            >
              {CSG_PRIMITIVE_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
            </select>
            {num('サイズ', operand.size, (v) => ({ ...operand, size: v }))}
            {num('分割', operand.segments, (v) => ({ ...operand, segments: Math.floor(v) }), 1)}
          </>
        ) : operand.type === 'extrude' ? (
          <>
            <select
              value={operand.profile}
              onChange={(event) => onChange({ ...operand, profile: event.target.value as 'square' | 'circle' | 'polygon' })}
              className={selCls}
            >
              <option value="square">square</option>
              <option value="circle">circle</option>
              <option value="polygon">polygon</option>
            </select>
            {num('サイズ', operand.size, (v) => ({ ...operand, size: v }))}
            {num('分割', operand.segments, (v) => ({ ...operand, segments: Math.floor(v) }), 1)}
            {num('高さ', operand.height, (v) => ({ ...operand, height: v }))}
            {num('ねじれ分割', operand.divisions, (v) => ({ ...operand, divisions: Math.floor(v) }), 1)}
            {num('ねじれ(度)', operand.twistDegrees, (v) => ({ ...operand, twistDegrees: v }), 1)}
            {num('上面倍率', operand.scaleTop, (v) => ({ ...operand, scaleTop: v }))}
          </>
        ) : (
          <span className="flex flex-col gap-1.5">
            {num('断面の点数', operand.pointsPerSection, (v) => ({ ...operand, pointsPerSection: Math.floor(v) }), 1)}
            {operand.sections.map((section, si) => {
              const setSection = (patch: Partial<typeof section>) => onChange({
                ...operand,
                sections: operand.sections.map((s, i) => (i === si ? { ...s, ...patch } : s)),
              });
              return (
                <span key={si} className="flex flex-wrap items-center gap-2">
                  <span className="text-[9px] text-white/35">断面 {si + 1}</span>
                  <select
                    value={section.profile}
                    onChange={(event) => setSection({ profile: event.target.value as 'square' | 'circle' | 'polygon' })}
                    className={selCls}
                  >
                    <option value="square">square</option>
                    <option value="circle">circle</option>
                    <option value="polygon">polygon</option>
                  </select>
                  {num('サイズ', section.size, (v) => ({ ...operand, sections: operand.sections.map((s, i) => (i === si ? { ...s, size: v } : s)) }))}
                  {num('分割', section.segments, (v) => ({ ...operand, sections: operand.sections.map((s, i) => (i === si ? { ...s, segments: Math.floor(v) } : s)) }), 1)}
                  {num('高さ z', section.z, (v) => ({ ...operand, sections: operand.sections.map((s, i) => (i === si ? { ...s, z: v } : s)) }))}
                  {num('倍率', section.scale, (v) => ({ ...operand, sections: operand.sections.map((s, i) => (i === si ? { ...s, scale: v } : s)) }))}
                  {num('回転(度)', section.rotationDegrees, (v) => ({ ...operand, sections: operand.sections.map((s, i) => (i === si ? { ...s, rotationDegrees: v } : s)) }), 1)}
                  <button
                    type="button"
                    className={btnCls}
                    disabled={operand.sections.length <= 2}
                    onClick={() => onChange({ ...operand, sections: operand.sections.filter((_, i) => i !== si) })}
                  >
                    断面を削除
                  </button>
                </span>
              );
            })}
            <span>
              <button
                type="button"
                className={btnCls}
                disabled={operand.sections.length >= 8}
                onClick={() => onChange({
                  ...operand,
                  sections: [...operand.sections, { profile: 'circle', size: 1.6, segments: 24, z: (operand.sections[operand.sections.length - 1]?.z ?? 0) + 1, scale: 1, rotationDegrees: 0 }],
                })}
              >
                断面を追加
              </button>
            </span>
          </span>
        )}
        {offset}
        <span className="text-[9px] text-white/35">step {index + 1}</span>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#101014] text-white/90 p-5 font-sans">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-sm font-bold tracking-widest uppercase">Shape Authoring — 形状の演算列</h1>
        <button type="button" onClick={closeWindow} className="px-3 py-1 text-[11px] rounded border border-white/25 hover:border-white/50">
          閉じる (× / Esc)
        </button>
      </div>
      {!connected && (
        <div className="mb-3 text-[11px] text-amber-200/90">ホスト（本体の画面）との接続を待っています…</div>
      )}
      <div className="flex flex-col gap-3 max-w-[860px]">
        <div className="text-[11px] text-white/55">
          演算の列: 最初のステップが土台の固体で、以降のステップは蓄積した結果へ演算を適用します（左から右）。
          現在: {summarizeShapeAuthoring(def)} ／ 上限 {SHAPE_AUTHORING_MAX_STEPS} ステップ。
        </div>
        {def.steps.map((step, index) => (
          <div key={index} className="rounded border border-white/12 bg-black/30 p-2.5 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              {index === 0 ? (
                <span className="text-[11px] text-white/60">土台</span>
              ) : (
                <select
                  value={step.op}
                  onChange={(event) => updateStep(index, { ...step, op: event.target.value as CsgOperationKind })}
                  className={selCls}
                >
                  {CSG_OPERATION_KINDS.map((op) => <option key={op} value={op}>{OP_LABELS[op]}</option>)}
                </select>
              )}
              <span className="flex-1" />
              <button type="button" className={btnCls} disabled={index === 0} onClick={() => moveStep(index, -1)}>↑</button>
              <button type="button" className={btnCls} disabled={index === def.steps.length - 1} onClick={() => moveStep(index, 1)}>↓</button>
              <button type="button" className={btnCls} onClick={() => removeStep(index)}>削除</button>
            </div>
            {renderOperand(index, step.operand, (operand) => updateStep(index, { ...step, operand }))}
          </div>
        ))}
        <div>
          <button type="button" className={btnCls} disabled={def.steps.length >= SHAPE_AUTHORING_MAX_STEPS} onClick={addStep}>
            ステップを追加
          </button>
        </div>
        {issues.length > 0 && (
          <div className="text-[11px] text-red-300/90">読み込み時の注意: {issues.join(' / ')}</div>
        )}
        <div className="text-[11px] leading-relaxed text-white/55 border-t border-white/10 pt-3">
          このウィンドウは著述（演算列の組み立て）だけを行います。列を評価して表面化し、形状スタックへ接続するのは後段の単位です。
          セッション中のメッシュは設定に書けないため、被演算子は基本形状と押し出しのみです。
        </div>
      </div>
    </div>
  );
};
