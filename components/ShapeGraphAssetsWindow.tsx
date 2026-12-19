import React from 'react';
import {
  SHAPE_GRAPH_ASSET_MAX,
  diagnoseShapeGraphAssets,
  duplicateShapeGraphAsset,
  parseShapeGraphAssets,
  registerShapeGraphAsset,
  removeShapeGraphAsset,
  renameShapeGraphAsset,
  serializeShapeGraphAssets,
  shapeGraphOutputNodes,
  type ShapeGraphAssetDef,
  type ShapeGraphAssetIssueReason,
  type ShapeGraphAssetWriteReason,
} from '../lib/gpgpuShapeGraph';
import { parsePipelineGraph } from '../lib/pipelineGraph';
import {
  SHAPE_GRAPH_ASSET_WINDOW_SESSION_PARAM,
  isShapeGraphAssetWindowHostMessage,
  type ShapeGraphAssetWindowClientMessage,
} from '../lib/shapeGraphAssetWindow';
import { useT, type UiStringId } from '../lib/i18n';

/**
 * Shape graph asset management window (SHAPE-REGISTRY-A):
 * the standalone browser window that manages the recipe-
 * form shape assets (config key gpgpuShapeGraphAssets) —
 * list, rename, delete, duplicate — and registers the
 * graph currently being authored on the host's wiring
 * canvas as a new named asset. The host (the summary row
 * in the Pipeline Canvas section) owns the config; this
 * window edits the slice and sends patches back, per
 * lib/shapeGraphAssetWindow.ts. Graph editing itself
 * stays on the existing graph surfaces.
 *
 * Every refused write and every stored item the reader
 * dropped is shown with its reason — nothing is discarded
 * silently (acceptance rule 3).
 */
export const ShapeGraphAssetsWindow: React.FC = () => {
  const t = useT();
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'shape-graph-asset-window-local';
    return new URLSearchParams(window.location.search).get(SHAPE_GRAPH_ASSET_WINDOW_SESSION_PARAM) ?? 'shape-graph-asset-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);
  const [connected, setConnected] = React.useState(!hasOpener);
  const [assetsRaw, setAssetsRaw] = React.useState('');
  const [graphRaw, setGraphRaw] = React.useState('');
  const lastSentRef = React.useRef<string | null>(null);
  const [nameDraft, setNameDraft] = React.useState('');
  const [outputDraft, setOutputDraft] = React.useState('');
  const [renameDrafts, setRenameDrafts] = React.useState<Record<string, string>>({});
  const [notice, setNotice] = React.useState('');

  const postToHost = React.useCallback((message: ShapeGraphAssetWindowClientMessage) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isShapeGraphAssetWindowHostMessage(event.data)) return;
      if (event.data.sessionId !== sessionId) return;
      const incoming = event.data.slice.gpgpuShapeGraphAssets ?? '';
      if (incoming !== lastSentRef.current) {
        lastSentRef.current = incoming;
        setAssetsRaw(incoming);
      }
      setGraphRaw(event.data.slice.gpgpuPipelineGraph ?? '');
      setConnected(true);
    };
    window.addEventListener('message', onMessage);
    postToHost({ type: 'shape-graph-asset-window-ready', sessionId });
    return () => window.removeEventListener('message', onMessage);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUnload = () => postToHost({ type: 'shape-graph-asset-window-closed', sessionId });
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    document.title = `Kalokagathia — ${t('graph.shapeAssets.windowTitle')}`;
  }, [t]);

  const closeWindow = React.useCallback(() => {
    postToHost({ type: 'shape-graph-asset-window-closed', sessionId });
    if (typeof window !== 'undefined') window.close();
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeWindow]);

  const commit = React.useCallback((next: ShapeGraphAssetDef[]) => {
    const serialized = serializeShapeGraphAssets(next);
    lastSentRef.current = serialized;
    setAssetsRaw(serialized);
    postToHost({ type: 'shape-graph-asset-window-patch', sessionId, patch: { gpgpuShapeGraphAssets: serialized } });
  }, [postToHost, sessionId]);

  const writeReasonText = (reason: ShapeGraphAssetWriteReason): string => {
    const ids: Record<ShapeGraphAssetWriteReason, UiStringId> = {
      'invalid-name': 'graph.shapeAssets.reasonInvalidName',
      'duplicate-name': 'graph.shapeAssets.reasonDuplicateName',
      'over-limit': 'graph.shapeAssets.reasonOverLimit',
      'graph-invalid': 'graph.shapeAssets.reasonGraphInvalid',
      'output-node-missing': 'graph.shapeAssets.reasonOutputMissing',
      'output-node-not-shape-output': 'graph.shapeAssets.reasonOutputNotShapeOutput',
      'not-found': 'graph.shapeAssets.reasonNotFound',
    };
    return t(ids[reason], { max: SHAPE_GRAPH_ASSET_MAX });
  };

  const issueReasonText = (reason: ShapeGraphAssetIssueReason): string => {
    const ids: Record<ShapeGraphAssetIssueReason, UiStringId> = {
      'not-an-object': 'graph.shapeAssets.reasonNotAnObject',
      'invalid-name': 'graph.shapeAssets.reasonInvalidName',
      'missing-fields': 'graph.shapeAssets.reasonMissingFields',
      'duplicate-name': 'graph.shapeAssets.reasonDuplicateName',
      'over-limit': 'graph.shapeAssets.reasonOverLimit',
      'broken-json': 'graph.shapeAssets.reasonBrokenJson',
      'not-a-list': 'graph.shapeAssets.reasonNotAList',
      'graph-invalid': 'graph.shapeAssets.reasonGraphInvalid',
    };
    return t(ids[reason], { max: SHAPE_GRAPH_ASSET_MAX });
  };

  const diagnosis = React.useMemo(() => diagnoseShapeGraphAssets(assetsRaw), [assetsRaw]);
  const assets = diagnosis.assets;
  const droppedIssues = diagnosis.issues.filter((issue) => !issue.kept);
  const invalidGraphNames = new Set(
    diagnosis.issues.filter((issue) => issue.kept && issue.reason === 'graph-invalid').map((issue) => issue.name),
  );

  const currentGraph = React.useMemo(() => parsePipelineGraph(graphRaw), [graphRaw]);
  const outputNodes = React.useMemo(() => shapeGraphOutputNodes(graphRaw) ?? [], [graphRaw]);

  React.useEffect(() => {
    if (outputNodes.length > 0 && !outputNodes.some((n) => n.id === outputDraft)) {
      setOutputDraft(outputNodes[0].id);
    }
  }, [outputNodes, outputDraft]);

  const nodeCountOf = (def: ShapeGraphAssetDef): number | null => {
    const parsed = parsePipelineGraph(def.graph);
    return parsed ? parsed.nodes.length : null;
  };

  const applyWrite = (result: ReturnType<typeof registerShapeGraphAsset>, doneMessage?: string) => {
    if (result.ok) {
      commit(result.assets);
      setNotice(doneMessage ?? '');
    } else {
      setNotice(writeReasonText(result.reason));
    }
  };

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 p-4">
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-sm font-semibold">{t('graph.shapeAssets.windowTitle')}</h1>
        <button
          type="button"
          onClick={closeWindow}
          className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
        >
          {t('graph.shapeAssets.closeWindow')} (Esc)
        </button>
      </div>
      <p className="text-xs text-neutral-400 mb-4">{t('graph.shapeAssets.windowIntro')}</p>
      {!connected && (
        <p className="text-xs text-amber-300 mb-4">{t('graph.shapeAssets.waitingConnect')}</p>
      )}

      <div className="rounded border border-neutral-800 bg-neutral-900 p-3 mb-4">
        <div className="text-xs font-semibold mb-1">{t('graph.shapeAssets.registerTitle')}</div>
        <p className="text-[11px] text-neutral-400 mb-2">{t('graph.shapeAssets.registerNote')}</p>
        {currentGraph ? (
          <p className="text-[11px] text-neutral-300 mb-2">
            {t('graph.shapeAssets.currentGraph', { nodes: currentGraph.nodes.length })}
          </p>
        ) : (
          <p className="text-[11px] text-amber-300 mb-2">{t('graph.shapeAssets.noGraph')}</p>
        )}
        {currentGraph && outputNodes.length === 0 && (
          <p className="text-[11px] text-amber-300 mb-2">{t('graph.shapeAssets.noOutputs')}</p>
        )}
        <div className="flex items-center gap-2 flex-wrap">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-neutral-400">{t('graph.shapeAssets.nameLabel')}</span>
            <input
              type="text"
              value={nameDraft}
              placeholder={t('graph.shapeAssets.namePlaceholder')}
              onChange={(event) => setNameDraft(event.target.value)}
              className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-neutral-400">{t('graph.shapeAssets.outputLabel')}</span>
            <select
              value={outputDraft}
              disabled={outputNodes.length === 0}
              onChange={(event) => setOutputDraft(event.target.value)}
              className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
            >
              {outputNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label || n.id}{n.name ? ` (${n.name})` : ''}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={!currentGraph || outputNodes.length === 0}
            onClick={() => {
              const result = registerShapeGraphAsset(
                parseShapeGraphAssets(assetsRaw),
                nameDraft,
                graphRaw,
                outputDraft,
              );
              if (result.ok) {
                commit(result.assets);
                setNotice(t('graph.shapeAssets.registered', { name: nameDraft }));
                setNameDraft('');
              } else {
                setNotice(writeReasonText(result.reason));
              }
            }}
            className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40 self-end"
          >
            {t('graph.shapeAssets.registerButton')}
          </button>
        </div>
        <p className="text-[11px] text-neutral-500 mt-2">{t('graph.shapeAssets.nameRule')}</p>
        {notice && <p className="text-[11px] text-amber-200 mt-2">{notice}</p>}
      </div>

      <div className="text-xs font-semibold mb-2">{t('graph.shapeAssets.listTitle')}</div>
      {assets.length === 0 && (
        <p className="text-xs text-neutral-400">{t('graph.shapeAssets.emptyNote')}</p>
      )}
      <div className="flex flex-col gap-2">
        {assets.map((def) => {
          const count = nodeCountOf(def);
          return (
            <div key={def.name} className="rounded border border-neutral-800 bg-neutral-900 p-3">
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="text"
                  value={renameDrafts[def.name] ?? def.name}
                  onChange={(event) => setRenameDrafts((prev) => ({ ...prev, [def.name]: event.target.value }))}
                  className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
                />
                <button
                  type="button"
                  onClick={() => applyWrite(renameShapeGraphAsset(assets, def.name, renameDrafts[def.name] ?? def.name))}
                  className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
                >
                  {t('graph.shapeAssets.renameApply')}
                </button>
                <button
                  type="button"
                  onClick={() => applyWrite(duplicateShapeGraphAsset(assets, def.name))}
                  className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
                >
                  {t('graph.shapeAssets.duplicate')}
                </button>
                <button
                  type="button"
                  onClick={() => applyWrite(removeShapeGraphAsset(assets, def.name))}
                  className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-red-900"
                >
                  {t('graph.shapeAssets.delete')}
                </button>
              </div>
              <p className="text-[11px] text-neutral-400 mt-1">
                {t('graph.shapeAssets.outputNode', { id: def.outputNodeId })}
                {count !== null ? ` · ${t('graph.shapeAssets.nodeCount', { count })}` : ''}
              </p>
              {invalidGraphNames.has(def.name) && (
                <p className="text-[11px] text-amber-300 mt-1">{t('graph.shapeAssets.graphInvalidWarning')}</p>
              )}
            </div>
          );
        })}
      </div>

      {droppedIssues.length > 0 && (
        <div className="mt-4 rounded border border-amber-900 bg-neutral-900 p-3">
          <div className="text-xs font-semibold mb-1">{t('graph.shapeAssets.issuesTitle')}</div>
          {droppedIssues.map((issue, i) => (
            <p key={i} className="text-[11px] text-amber-200">
              {t('graph.shapeAssets.issueItem', {
                name: issue.name ?? t('graph.shapeAssets.issueUnnamed'),
                reason: issueReasonText(issue.reason),
              })}
            </p>
          ))}
        </div>
      )}
    </div>
  );
};
