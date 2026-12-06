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
  parseShapeStack,
  type ShapeStackSpec,
  type ShapeStackSourceKind,
} from '../lib/gpgpuShapeStack';
import { GPGPU_MORPH_TARGETS } from '../lib/gpgpuMorphTargets';
import type { DeformOp } from '../lib/gpgpuDeformStack';
import type { DistOp } from '../lib/gpgpuDistribution';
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

const STACK_SOURCE_KINDS: readonly ShapeStackSourceKind[] = ['emit', 'shape', 'path', 'text', 'graph'];
const EMIT_SHAPE_KINDS = ['sphere', 'disc', 'ring', 'box', 'shell', 'cone', 'light'] as const;
const DEFORM_KINDS = ['bend', 'twist', 'taper', 'noise', 'ffd'] as const;
const DIST_KINDS = ['power', 'invert', 'stratify', 'cluster'] as const;

function defaultStackSpec(): ShapeStackSpec {
  return {
    source: {
      kind: 'emit', shape: 'sphere', radius: 0, lightPos: null,
      target: 'shell', worldScale: 1, jitter: 0,
      svg: '', subpathMode: 'proportional',
      text: '', flatness: 0, graphName: '',
    },
    deform: [],
    distribution: [],
    distributionRadius: 0,
  };
}

function defaultDeformOp(): DeformOp {
  return {
    op: 'bend', axis: 'x', dir: 'y', amount: 0.5, center: [0, 0, 0],
    frequency: 1, evolution: 0, range: 1,
    ffdDivisions: 1, ffdMin: [-1, -1, -1], ffdMax: [1, 1, 1],
    ffdPoints: Array.from({ length: 24 }, () => 0),
  };
}

function defaultDistOp(): DistOp {
  return { op: 'power', a: 1, b: 0 };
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
  const [slice, setSlice] = React.useState<ShapeAuthorWindowSlice>({ gpgpuShapeAuthoring: '', gpgpuShapeStack: '' });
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

  // ---- Shape stack (SHAPE-STACK-WIRE) ----
  // The draft is local so an in-progress description that
  // does not parse yet (a path source before its SVG text,
  // a text source before its string) is not lost when the
  // host refuses the patch; it commits automatically as
  // soon as the grammar can parse it.
  const [stackDraft, setStackDraft] = React.useState<ShapeStackSpec | null>(null);
  const [stackDirty, setStackDirty] = React.useState(false);
  React.useEffect(() => {
    if (!stackDirty) setStackDraft(parseShapeStack(slice.gpgpuShapeStack));
  }, [slice.gpgpuShapeStack, stackDirty]);
  const stackParses = !stackDraft || parseShapeStack(JSON.stringify(stackDraft)) !== null;
  const updateStack = (next: ShapeStackSpec | null) => {
    setStackDraft(next);
    const raw = next ? JSON.stringify(next) : '';
    if (!next || parseShapeStack(raw)) {
      setStackDirty(false);
      sendPatch({ gpgpuShapeStack: raw });
    } else {
      setStackDirty(true);
    }
  };
  const applyStack = () => {
    if (!stackDraft || !stackParses) return;
    setStackDirty(false);
    sendPatch({ gpgpuShapeStack: JSON.stringify(stackDraft) });
  };
  const snum = (label: string, value: number, apply: (v: number) => void, step = 0.1) => (
    <label className="flex items-center gap-1 text-[10px] text-white/55">
      {label}
      <input
        type="number"
        value={value}
        step={step}
        onChange={(event) => {
          const v = Number(event.target.value);
          if (Number.isFinite(v)) apply(v);
        }}
        className={numCls}
      />
    </label>
  );
  const vec3 = (value: readonly [number, number, number], apply: (v: [number, number, number]) => void) => (
    <span className="flex items-center gap-1">
      {(['x', 'y', 'z'] as const).map((axis, ai) => (
        <label key={axis} className="flex items-center gap-1 text-[10px] text-white/55">
          {axis}
          <input
            type="number"
            value={value[ai]}
            step={0.1}
            onChange={(event) => {
              const v = Number(event.target.value);
              if (!Number.isFinite(v)) return;
              const next: [number, number, number] = [value[0], value[1], value[2]];
              next[ai] = v;
              apply(next);
            }}
            className={numCls}
          />
        </label>
      ))}
    </span>
  );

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
        <div className="border-t border-white/10 pt-4 flex flex-col gap-3">
          <h2 className="text-sm font-bold tracking-widest uppercase">Shape Stack — 形状スタック（源＋変形＋分布）</h2>
          <div className="text-[11px] text-white/55">
            放出源で「stack」を選んだ時に初期雲になる点集合の著述です。源を1つ置き、変形の列と分布の列を重ねます（どちらの列も最大8件）。
          </div>
          {!stackDraft ? (
            <div>
              <button type="button" className={btnCls} onClick={() => updateStack(defaultStackSpec())}>
                スタックを作成
              </button>
            </div>
          ) : (
            <>
              <div className="rounded border border-white/12 bg-black/30 p-2.5 flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-white/60">源</span>
                  <select
                    value={stackDraft.source.kind}
                    onChange={(event) => updateStack({ ...stackDraft, source: { ...stackDraft.source, kind: event.target.value as ShapeStackSourceKind } })}
                    className={selCls}
                  >
                    {STACK_SOURCE_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                  </select>
                </div>
                {stackDraft.source.kind === 'emit' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={stackDraft.source.shape}
                      onChange={(event) => updateStack({ ...stackDraft, source: { ...stackDraft.source, shape: event.target.value as typeof stackDraft.source.shape } })}
                      className={selCls}
                    >
                      {EMIT_SHAPE_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                    </select>
                    {snum('半径（0=自動）', stackDraft.source.radius, (v) => updateStack({ ...stackDraft, source: { ...stackDraft.source, radius: v } }))}
                    {stackDraft.source.shape === 'light' && (
                      <span className="flex items-center gap-1">
                        <span className="text-[10px] text-white/55">光の位置</span>
                        {vec3(
                          stackDraft.source.lightPos ? [stackDraft.source.lightPos.x, stackDraft.source.lightPos.y, stackDraft.source.lightPos.z] : [0, 0, 0],
                          (v) => updateStack({ ...stackDraft, source: { ...stackDraft.source, lightPos: { x: v[0], y: v[1], z: v[2] } } }),
                        )}
                      </span>
                    )}
                  </div>
                )}
                {stackDraft.source.kind === 'shape' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={stackDraft.source.target}
                      onChange={(event) => updateStack({ ...stackDraft, source: { ...stackDraft.source, target: event.target.value as typeof stackDraft.source.target } })}
                      className={selCls}
                    >
                      {GPGPU_MORPH_TARGETS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                    </select>
                    {snum('スケール', stackDraft.source.worldScale, (v) => updateStack({ ...stackDraft, source: { ...stackDraft.source, worldScale: v } }))}
                    {snum('ジッタ', stackDraft.source.jitter, (v) => updateStack({ ...stackDraft, source: { ...stackDraft.source, jitter: v } }))}
                  </div>
                )}
                {stackDraft.source.kind === 'path' && (
                  <div className="flex flex-col gap-2">
                    <textarea
                      value={stackDraft.source.svg}
                      onChange={(event) => updateStack({ ...stackDraft, source: { ...stackDraft.source, svg: event.target.value } })}
                      placeholder="SVG 文書（パスを含む）"
                      rows={3}
                      className="w-full rounded bg-black/40 border border-white/15 px-1.5 py-1 font-mono text-[11px] outline-none focus:border-white/40"
                    />
                    <span className="flex items-center gap-2">
                      <span className="text-[10px] text-white/55">サブパスの歩き方</span>
                      <select
                        value={stackDraft.source.subpathMode}
                        onChange={(event) => updateStack({ ...stackDraft, source: { ...stackDraft.source, subpathMode: event.target.value as typeof stackDraft.source.subpathMode } })}
                        className={selCls}
                      >
                        <option value="proportional">proportional</option>
                        <option value="even">even</option>
                        <option value="first">first</option>
                      </select>
                    </span>
                  </div>
                )}
                {stackDraft.source.kind === 'text' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={stackDraft.source.text}
                      onChange={(event) => updateStack({ ...stackDraft, source: { ...stackDraft.source, text: event.target.value } })}
                      placeholder="文字列"
                      className="w-48 rounded bg-black/40 border border-white/15 px-1.5 py-1 text-[11px] outline-none focus:border-white/40"
                    />
                    {snum('平坦化（0=自動）', stackDraft.source.flatness, (v) => updateStack({ ...stackDraft, source: { ...stackDraft.source, flatness: v } }))}
                    <span className="text-[9px] text-white/35">フォントは本体側で読み込んだセッションフォントを使います</span>
                  </div>
                )}
                {stackDraft.source.kind === 'graph' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={stackDraft.source.graphName}
                      onChange={(event) => updateStack({ ...stackDraft, source: { ...stackDraft.source, graphName: event.target.value } })}
                      placeholder="形状グラフ資産の名前"
                      className="w-48 rounded bg-black/40 border border-white/15 px-1.5 py-1 text-[11px] outline-none focus:border-white/40"
                    />
                  </div>
                )}
              </div>
              <div className="flex flex-col gap-2">
                <div className="text-[11px] text-white/60">変形の列</div>
                {stackDraft.deform.map((op, i) => {
                  const setOp = (next: DeformOp) => updateStack({ ...stackDraft, deform: stackDraft.deform.map((o, j) => (j === i ? next : o)) });
                  return (
                    <div key={i} className="rounded border border-white/12 bg-black/30 p-2.5 flex flex-wrap items-center gap-2">
                      <select value={op.op} onChange={(event) => setOp({ ...op, op: event.target.value as DeformOp['op'] })} className={selCls}>
                        {DEFORM_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                      </select>
                      {(op.op === 'bend' || op.op === 'twist' || op.op === 'taper') && (
                        <select value={op.axis} onChange={(event) => setOp({ ...op, axis: event.target.value as DeformOp['axis'] })} className={selCls}>
                          <option value="x">x</option>
                          <option value="y">y</option>
                          <option value="z">z</option>
                        </select>
                      )}
                      {op.op === 'bend' && (
                        <select value={op.dir} onChange={(event) => setOp({ ...op, dir: event.target.value as DeformOp['dir'] })} className={selCls}>
                          <option value="x">→x</option>
                          <option value="y">→y</option>
                          <option value="z">→z</option>
                        </select>
                      )}
                      {op.op !== 'ffd' && snum('量', op.amount, (v) => setOp({ ...op, amount: v }))}
                      {(op.op === 'bend' || op.op === 'twist' || op.op === 'taper') && vec3(op.center, (v) => setOp({ ...op, center: v }))}
                      {op.op === 'taper' && snum('範囲', op.range, (v) => setOp({ ...op, range: v }))}
                      {op.op === 'noise' && snum('周波数', op.frequency, (v) => setOp({ ...op, frequency: v }))}
                      {op.op === 'noise' && snum('位相', op.evolution, (v) => setOp({ ...op, evolution: v }))}
                      {op.op === 'ffd' && snum('分割', op.ffdDivisions, (v) => setOp({ ...op, ffdDivisions: Math.max(1, Math.min(3, Math.floor(v))) }), 1)}
                      <span className="flex-1" />
                      <button type="button" className={btnCls} disabled={i === 0} onClick={() => { const col = stackDraft.deform.slice(); const [moved] = col.splice(i, 1); col.splice(i - 1, 0, moved); updateStack({ ...stackDraft, deform: col }); }}>↑</button>
                      <button type="button" className={btnCls} disabled={i === stackDraft.deform.length - 1} onClick={() => { const col = stackDraft.deform.slice(); const [moved] = col.splice(i, 1); col.splice(i + 1, 0, moved); updateStack({ ...stackDraft, deform: col }); }}>↓</button>
                      <button type="button" className={btnCls} onClick={() => updateStack({ ...stackDraft, deform: stackDraft.deform.filter((_, j) => j !== i) })}>削除</button>
                    </div>
                  );
                })}
                <div>
                  <button type="button" className={btnCls} disabled={stackDraft.deform.length >= 8} onClick={() => updateStack({ ...stackDraft, deform: [...stackDraft.deform, defaultDeformOp()] })}>
                    変形を追加
                  </button>
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <div className="text-[11px] text-white/60">分布の列</div>
                {stackDraft.distribution.map((op, i) => {
                  const setOp = (next: DistOp) => updateStack({ ...stackDraft, distribution: stackDraft.distribution.map((o, j) => (j === i ? next : o)) });
                  return (
                    <div key={i} className="rounded border border-white/12 bg-black/30 p-2.5 flex flex-wrap items-center gap-2">
                      <select value={op.op} onChange={(event) => setOp({ ...op, op: event.target.value as DistOp['op'] })} className={selCls}>
                        {DIST_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                      </select>
                      {snum(op.op === 'power' ? '指数' : op.op === 'stratify' ? '帯の数' : op.op === 'cluster' ? 'セクタ数' : 'a', op.a, (v) => setOp({ ...op, a: v }))}
                      {op.op === 'cluster' && snum('強さ', op.b, (v) => setOp({ ...op, b: v }))}
                      <span className="flex-1" />
                      <button type="button" className={btnCls} disabled={i === 0} onClick={() => { const col = stackDraft.distribution.slice(); const [moved] = col.splice(i, 1); col.splice(i - 1, 0, moved); updateStack({ ...stackDraft, distribution: col }); }}>↑</button>
                      <button type="button" className={btnCls} disabled={i === stackDraft.distribution.length - 1} onClick={() => { const col = stackDraft.distribution.slice(); const [moved] = col.splice(i, 1); col.splice(i + 1, 0, moved); updateStack({ ...stackDraft, distribution: col }); }}>↓</button>
                      <button type="button" className={btnCls} onClick={() => updateStack({ ...stackDraft, distribution: stackDraft.distribution.filter((_, j) => j !== i) })}>削除</button>
                    </div>
                  );
                })}
                <div>
                  <button type="button" className={btnCls} disabled={stackDraft.distribution.length >= 8} onClick={() => updateStack({ ...stackDraft, distribution: [...stackDraft.distribution, defaultDistOp()] })}>
                    分布を追加
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {snum('分布の半径（0=自動）', stackDraft.distributionRadius, (v) => updateStack({ ...stackDraft, distributionRadius: v }))}
                <span className="flex-1" />
                {stackDirty && (
                  <button type="button" className={btnCls} disabled={!stackParses} onClick={applyStack}>
                    記述を適用
                  </button>
                )}
                <button type="button" className={btnCls} onClick={() => updateStack(null)}>
                  スタックを解除
                </button>
              </div>
              {stackDirty && (
                <div className="text-[11px] text-amber-200/90">現在の記述はまだ解釈できません（源の必須項目を埋めると自動で適用されます）。</div>
              )}
            </>
          )}
        </div>
        <div className="text-[11px] leading-relaxed text-white/55 border-t border-white/10 pt-3">
          このウィンドウは著述だけを行います。演算列は「評価してモーフへ取り込む」で表面化します。形状スタックは、放出源で stack を選んだ時に初期雲として消費されます。
          セッション中のメッシュは設定に書けないため、被演算子は基本形状と押し出しのみです。
        </div>
      </div>
    </div>
  );
};
