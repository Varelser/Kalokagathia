import React from 'react';
import type { ParticleConfig } from '../types';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { parseShapeAuthoring, summarizeShapeAuthoring } from '../lib/gpgpuShapeAuthoring';
import { parseShapeStack } from '../lib/gpgpuShapeStack';
import { evaluateShapeAuthoringForSurface } from '../lib/gpgpuShapeAuthorSurface';
import { buildIndexedObjText } from '../lib/csgCore';
import { planMorphRestore, planMorphTakeIn } from '../lib/csgSceneImport';
import {
  SHAPE_AUTHOR_WINDOW_NAME,
  buildShapeAuthorWindowSlice,
  buildShapeAuthorWindowUrl,
  createShapeAuthorWindowSessionId,
  isShapeAuthorWindowClientMessage,
  pickShapeAuthorWindowPatch,
  shapeAuthorWindowFeatures,
  type ShapeAuthorWindowHostMessage,
  type ShapeAuthorWindowSlice,
} from '../lib/shapeAuthorWindow';

/**
 * Shape authoring host row (SHAPE-AUTHOR stage 1): the panel
 * side is a SUMMARY only — whether an operation sequence is
 * authored and its shape — plus the entry to the authoring
 * window (components/ShapeAuthorWindow.tsx). This component
 * is also the host side of the window bridge: it owns the
 * config, validates every patch through the authoring
 * grammar (an unusable patch is refused and the standing
 * value is echoed back), and echoes external changes to
 * the window.
 */
export const ShapeAuthorHostRow: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}> = ({ config, updateConfig }) => {
  const slice: ShapeAuthorWindowSlice = { gpgpuShapeAuthoring: config.gpgpuShapeAuthoring, gpgpuShapeStack: config.gpgpuShapeStack };
  const [windowOpen, setWindowOpen] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const windowRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const openRef = React.useRef(false);
  const sliceRef = React.useRef(slice);
  sliceRef.current = slice;
  const lastEchoedRef = React.useRef<string | null>(null);

  const postToWindow = React.useCallback((message: ShapeAuthorWindowHostMessage) => {
    const target = windowRef.current;
    if (!target || target.closed || typeof window === 'undefined') return;
    target.postMessage(message, window.location.origin);
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isShapeAuthorWindowClientMessage(event.data)) return;
      if (event.data.sessionId !== sessionRef.current) return;
      if (event.data.type === 'shape-author-window-ready') {
        lastEchoedRef.current = JSON.stringify(sliceRef.current);
        postToWindow({
          type: 'shape-author-window-connect',
          sessionId: event.data.sessionId,
          slice: buildShapeAuthorWindowSlice(sliceRef.current),
        });
      } else if (event.data.type === 'shape-author-window-patch') {
        const patch = pickShapeAuthorWindowPatch(event.data.patch);
        if (patch.gpgpuShapeAuthoring === undefined && patch.gpgpuShapeStack === undefined) {
          // Refused: echo the standing value back.
          postToWindow({
            type: 'shape-author-window-slice',
            sessionId: event.data.sessionId,
            slice: buildShapeAuthorWindowSlice(sliceRef.current),
          });
          return;
        }
        lastEchoedRef.current = JSON.stringify({ ...sliceRef.current, ...patch });
        if (patch.gpgpuShapeAuthoring !== undefined) {
          updateConfig('gpgpuShapeAuthoring', patch.gpgpuShapeAuthoring);
        }
        if (patch.gpgpuShapeStack !== undefined) {
          updateConfig('gpgpuShapeStack', patch.gpgpuShapeStack);
        }
      } else if (event.data.type === 'shape-author-window-closed') {
        openRef.current = false;
        setWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToWindow, updateConfig]);

  const sliceJson = JSON.stringify(slice);
  React.useEffect(() => {
    if (!windowOpen) return;
    if (lastEchoedRef.current === sliceJson) return;
    lastEchoedRef.current = sliceJson;
    if (!sessionRef.current) return;
    postToWindow({
      type: 'shape-author-window-slice',
      sessionId: sessionRef.current,
      slice: buildShapeAuthorWindowSlice(sliceRef.current),
    });
  }, [windowOpen, sliceJson, postToWindow]);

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
    const sessionId = sessionRef.current ?? createShapeAuthorWindowSessionId();
    sessionRef.current = sessionId;
    const popup = window.open(
      buildShapeAuthorWindowUrl(window.location.href, sessionId),
      SHAPE_AUTHOR_WINDOW_NAME,
      shapeAuthorWindowFeatures(),
    );
    if (!popup) {
      setStatus('ポップアップがブロックされました。ブラウザのアドレスバー付近でこのサイトのポップアップを許可してから、もう一度押してください。');
      return;
    }
    windowRef.current = popup;
    openRef.current = true;
    setWindowOpen(true);
    setStatus('');
  };

  const { def } = React.useMemo(
    () => parseShapeAuthoring(config.gpgpuShapeAuthoring),
    [config.gpgpuShapeAuthoring],
  );

  const stackSpec = React.useMemo(
    () => parseShapeStack(config.gpgpuShapeStack),
    [config.gpgpuShapeStack],
  );
  const stackSummary = stackSpec
    ? `源 ${stackSpec.source.kind}／変形 ${stackSpec.deform.length}／分布 ${stackSpec.distribution.length}`
    : config.gpgpuShapeStack
      ? '解釈不能'
      : '未設定';

  // Stage 3 (surfacing): evaluate the authored sequence and
  // take the result into the morph path, the CSG section's
  // own take-in shape (backup first, restore offered while
  // the backup stands).
  const [busy, setBusy] = React.useState(false);
  const [backupTaken, setBackupTaken] = React.useState(false);
  const takeIntoMorph = async () => {
    if (def.steps.length === 0 || busy) return;
    setBusy(true);
    try {
      const out = await evaluateShapeAuthoringForSurface(def, config.gpgpuCsgFinish, config.gpgpuCsgRefineDivisions);
      if (!out) {
        setStatus('評価結果が空でした。');
        return;
      }
      const text = buildIndexedObjText(out.mesh.positions, out.mesh.indices, 'shape-author-result');
      const plan = planMorphTakeIn(config.gpgpuMorphObjSource, text);
      updateConfig('gpgpuCsgMorphBackupObjText', plan.backupObjText);
      updateConfig('gpgpuMorphObjSource', plan.morphObjSource);
      updateConfig('gpgpuObjMeshEnabled', true);
      setBackupTaken(true);
      setStatus(
        `評価してモーフ経路へ取り込みました: 体積 ${out.volume.toFixed(4)} / ${out.triangles.toLocaleString()} 三角形（演算 ${out.operationsRun} 回）。` +
          '取り込み前のモーフ OBJ ソースは退避しました（「取り込みを戻す」で復元できます）。',
      );
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const restoreMorphBackup = () => {
    const plan = planMorphRestore(config.gpgpuCsgMorphBackupObjText);
    updateConfig('gpgpuMorphObjSource', plan.morphObjSource);
    setBackupTaken(false);
    setStatus('モーフ経路の OBJ ソースを、取り込み前の退避値に戻しました。');
  };

  return (
    <div className="mb-4">
      <div className="flex items-center gap-3">
        <span className="text-[10px] uppercase tracking-widest font-medium text-white/65">形状の演算列（著述）</span>
        <span className="text-[11px] text-white/75">{summarizeShapeAuthoring(def)}</span>
        <span className="text-[11px] text-white/75">スタック: {stackSummary}</span>
        <button
          type="button"
          onClick={openWindow}
          className="px-3 py-1 rounded border border-white/25 text-[10px] uppercase tracking-widest hover:border-white/50"
        >
          著述ウィンドウを開く
        </button>
        <button
          type="button"
          onClick={takeIntoMorph}
          disabled={def.steps.length === 0 || busy}
          className="px-3 py-1 rounded border border-white/25 text-[10px] uppercase tracking-widest hover:border-white/50 disabled:opacity-40"
        >
          {busy ? '評価中…' : '評価してモーフへ取り込む'}
        </button>
        {backupTaken && (
          <button
            type="button"
            onClick={restoreMorphBackup}
            className="px-3 py-1 rounded border border-white/25 text-[10px] uppercase tracking-widest hover:border-white/50"
          >
            取り込みを戻す
          </button>
        )}
      </div>
      {status && <div className="mt-1 text-[10px] text-amber-200/85">{status}</div>}
      <p className="mt-1 text-[10px] leading-relaxed text-white/40">
        演算の列（CSG の被演算子と演算の並び）を別ウィンドウで組み立てます。「評価してモーフへ取り込む」で列を評価し、結果をモーフ経路（OBJ メッシュ）へ取り込みます。形状スタック（源＋変形＋分布）も同じウィンドウの節で著述し、放出源で stack を選ぶと初期雲として消費されます。
      </p>
    </div>
  );
};
