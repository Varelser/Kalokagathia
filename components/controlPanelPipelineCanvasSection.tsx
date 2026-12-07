import React from 'react';
import { Workflow } from 'lucide-react';
import type { ParticleConfig } from '../types';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { SectionTitle } from './controlPanelPlayTabShared';
import {
  pipelineNodeDefinition,
  PIPELINE_NODE_DEFINITIONS,
  type PipelineConversionProposal,
  type PipelineGraph,
  type PipelineGraphNode,
} from '../lib/pipelineGraph';
import { t, useT } from '../lib/i18n';
import { GPGPU_FORCE_CHUNK_NAMES } from '../lib/gpgpuForceOrder';
import {
  groupAssetGraphOfNode,
  instantiateGroupAsset,
  parseGroupAssets,
  removeGroupAsset,
  serializeGroupAssets,
  upsertGroupAsset,
} from '../lib/pipelineGroupAssets';
import { analyzePipelineWebGpuCoverage } from '../lib/pipelineCross';
import { parseGpgpuGroups, groupTreeSummary } from '../lib/gpgpuGroups';
import { normalizeAttrExprs } from '../lib/gpgpuAttributes';
import {
  loadPipelineCore,
  savePipelineGraphToConfig,
} from '../lib/pipelinePersist';
import { parseNamedLists, parseNamedTrees } from '../lib/gpgpuNamedLists';
import {
  PIPELINE_WINDOW_NAME,
  buildPipelineGraphWindowUrl,
  buildPipelineWindowSlice,
  createPipelineWindowSessionId,
  isPipelineWindowClientMessage,
  loadPipelineWindowGeometry,
  loadPipelineWindowPreset,
  pipelineWindowFeatures,
  resolvePipelineWindowGeometry,
  savePipelineWindowPreset,
  type PipelineWindowPreset,
} from '../lib/pipelineGraphWindow';
import {
  addPipelineNode,
  applyPipelineConversionForWire,
  connectPipelineNodes,
  defaultPipelineCanvasLayoutStorage,
  disconnectPipelineEdge,
  layoutPipelineCanvasNodes,
  loadPipelineCanvasLayout,
  movePipelineColumnRow,
  persistPipelineCanvasLayout,
  pipelineColumnRows,
  pipelinePaletteKinds,
  projectPipelineCanvas,
  removePipelineNode,
  setPipelineNodeEnabled,
  updatePipelineNode,
  type PipelineCanvasLayout,
} from '../lib/pipelineCanvas';

/**
 * Pipeline canvas section (limit plan stage 5, slice S4):
 * the editable wiring canvas for the pipeline graph, next
 * to the Designer section in the Play tab (the Designer
 * showed the flow read-only; this is the same graph family
 * grown editable, per STAGE4's handover to stage 5).
 *
 * Decisions: STAGE5_DECISIONS.md.
 *   - 分岐A/C: one core, two views. The canvas view and the
 *     column view below edit the SAME graph state, and every
 *     edit saves through savePipelineGraphToConfig (S3),
 *     which writes the graph key and the compiled row-list
 *     keys together. Nothing here writes config keys
 *     directly.
 *   - 分岐B: a rule-box opens into its fine-grained fragment
 *     (a view projection via projectPipelineCanvas — the
 *     stored core keeps the box) and closes back into one
 *     box.
 *   - 分岐D: a type-mismatched wire is refused and the
 *     conversion proposal is shown; the conversion node is
 *     inserted only when the user presses the accept button.
 *   - Node positions are a view preference in localStorage
 *     (the Motion DAG editor's discipline); they never enter
 *     the config.
 *
 * Unused = legacy: with gpgpuPipelineGraph '' and no
 * row-list content the section shows the empty core and
 * writes nothing until the user actually edits.
 */

const NODE_W = 184;

interface Wire {
  from: string;
  to: string;
  fromPort?: string;
  toPort?: string;
}

interface WireStart {
  from: string;
  fromPort?: string;
}

const KIND_BADGE: Record<string, string> = Object.fromEntries(
  Object.values(PIPELINE_NODE_DEFINITIONS).map((def) => [def.kind, def.label]),
);

/** Display-only summary of a save's slot assignment:
 *  which attribute channels were written, and which
 *  output requests were refused (with the compiler's
 *  reason codes). Editing stays on the graph itself. */
const slotStatusNote = (slots: {
  assignments: readonly { name: string; slot: number }[];
  rejections: readonly { name: string; reason: string }[];
} | null): string => {
  if (!slots) return '';
  const parts: string[] = [];
  if (slots.assignments.length > 0) {
    parts.push(t('graph.pipeline.slotAssignments', { list: slots.assignments.map((a) => `${a.name}→${a.slot}`).join(t('graph.pipeline.listSeparator')) }));
  }
  if (slots.rejections.length > 0) {
    parts.push(t('graph.pipeline.slotRejections', { list: slots.rejections.map((r) => t('graph.pipeline.slotRejectionItem', { name: r.name, reason: r.reason })).join(t('graph.pipeline.listSeparator')) }));
  }
  return parts.length > 0 ? t('graph.pipeline.slotNote', { parts: parts.join(' / ') }) : '';
};

export const PipelineCanvasSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  isPublicLibrary: boolean;
  /** Canvas viewport height. The in-panel default is 430;
   *  the separate graph window passes a window-sized value. */
  canvasHeight?: number;
  /** True when this section is itself rendered inside the
   *  separate graph window: no nested window controls. */
  embeddedInGraphWindow?: boolean;
}> = ({ config, updateConfig, isPublicLibrary, canvasHeight: canvasHeightProp, embeddedInGraphWindow }) => {
  const t = useT();
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;

  const configSlice = React.useMemo(() => ({
    gpgpuPipelineGraph: config.gpgpuPipelineGraph,
    gpgpuParticleRulesLive: config.gpgpuParticleRulesLive,
    gpgpuForceOrder: config.gpgpuForceOrder,
  }), [config.gpgpuPipelineGraph, config.gpgpuParticleRulesLive, config.gpgpuForceOrder]);

  const [graph, setGraph] = React.useState<PipelineGraph>(() => loadPipelineCore(configSlice).graph);
  const loadedFromRef = React.useRef(configSlice);
  // Resync when the config changes from OUTSIDE this section
  // (preset load, row-list adoption): our own saves write
  // exactly the graph we already hold, so they do not reload.
  React.useEffect(() => {
    const prev = loadedFromRef.current;
    if (prev.gpgpuPipelineGraph === configSlice.gpgpuPipelineGraph
      && prev.gpgpuParticleRulesLive === configSlice.gpgpuParticleRulesLive
      && prev.gpgpuForceOrder === configSlice.gpgpuForceOrder) return;
    loadedFromRef.current = configSlice;
    setGraph(loadPipelineCore(configSlice).graph);
    setOpenBoxes([]);
    setPending(null);
  }, [configSlice]);

  const [view, setView] = React.useState<'canvas' | 'column'>('canvas');
  const [openBoxes, setOpenBoxes] = React.useState<string[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [paletteKind, setPaletteKind] = React.useState('expression');
  const [assetName, setAssetName] = React.useState('');
  const [assetPick, setAssetPick] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [pending, setPending] = React.useState<{ proposal: PipelineConversionProposal; wire: Wire } | null>(null);

  const [layout, setLayout] = React.useState<PipelineCanvasLayout>(() => {
    const storage = defaultPipelineCanvasLayoutStorage();
    return storage ? loadPipelineCanvasLayout(storage) : {};
  });
  const persistLayout = (next: PipelineCanvasLayout) => {
    setLayout(next);
    const storage = defaultPipelineCanvasLayoutStorage();
    if (storage) persistPipelineCanvasLayout(storage, next);
  };

  // -- separate graph window (host side) -------------------------------------
  // The wiring canvas can be popped out into its own window
  // (lib/pipelineGraphWindow.ts). While it is open, this
  // panel does not render a second copy of the graph: it
  // shows that the canvas lives in the other window, and
  // the two sides stay in sync over the bridge — patches
  // from the window land through the same `write` path as
  // any other edit, and config changes here are echoed to
  // the window as slices.
  const [graphWindowOpen, setGraphWindowOpen] = React.useState(false);
  const [graphWindowPreset, setGraphWindowPreset] = React.useState<PipelineWindowPreset>(() =>
    typeof window !== 'undefined' ? loadPipelineWindowPreset(window.localStorage) : 'last',
  );
  const graphWindowRef = React.useRef<Window | null>(null);
  const graphWindowSessionRef = React.useRef<string | null>(null);
  const graphWindowOpenRef = React.useRef(false);
  const configRef = React.useRef(config);
  configRef.current = config;
  const writeRef = React.useRef(write);
  writeRef.current = write;

  const postToGraphWindow = React.useCallback((message: unknown) => {
    const popup = graphWindowRef.current;
    if (!popup || popup.closed || typeof window === 'undefined') return false;
    popup.postMessage(message, window.location.origin);
    return true;
  }, []);

  React.useEffect(() => {
    if (embeddedInGraphWindow || typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isPipelineWindowClientMessage(event.data)) return;
      if (event.data.sessionId !== graphWindowSessionRef.current) return;
      if (event.data.type === 'pipeline-window-ready') {
        postToGraphWindow({
          type: 'pipeline-window-connect',
          sessionId: event.data.sessionId,
          slice: buildPipelineWindowSlice(configRef.current),
          isPublicLibrary,
        });
      } else if (event.data.type === 'pipeline-window-patch') {
        for (const key of Object.keys(event.data.patch) as (keyof ParticleConfig)[]) {
          writeRef.current(key, event.data.patch[key] as ParticleConfig[keyof ParticleConfig]);
        }
      } else if (event.data.type === 'pipeline-window-closed') {
        graphWindowOpenRef.current = false;
        setGraphWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [embeddedInGraphWindow, isPublicLibrary, postToGraphWindow]);

  // Echo config changes to the open window.
  const graphWindowSliceJson = React.useMemo(
    () => JSON.stringify(buildPipelineWindowSlice(config)),
    [config],
  );
  const lastEchoedSliceJsonRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!graphWindowOpen) return;
    if (lastEchoedSliceJsonRef.current === graphWindowSliceJson) return;
    lastEchoedSliceJsonRef.current = graphWindowSliceJson;
    postToGraphWindow({
      type: 'pipeline-window-slice',
      sessionId: graphWindowSessionRef.current,
      slice: buildPipelineWindowSlice(configRef.current),
    });
  }, [graphWindowOpen, graphWindowSliceJson, postToGraphWindow]);

  // Notice when the user closes the window themselves.
  React.useEffect(() => {
    if (!graphWindowOpen) return;
    const timer = window.setInterval(() => {
      if (graphWindowRef.current?.closed) {
        graphWindowOpenRef.current = false;
        setGraphWindowOpen(false);
      }
    }, 600);
    return () => window.clearInterval(timer);
  }, [graphWindowOpen]);

  const openGraphWindow = () => {
    if (typeof window === 'undefined') return;
    const existing = graphWindowRef.current;
    if (existing && !existing.closed) {
      existing.focus();
      return;
    }
    const sessionId = graphWindowSessionRef.current ?? createPipelineWindowSessionId();
    graphWindowSessionRef.current = sessionId;
    const screen = window.screen as Screen & { availLeft?: number; availTop?: number };
    const avail = {
      left: screen.availLeft ?? 0,
      top: screen.availTop ?? 0,
      width: screen.availWidth || screen.width,
      height: screen.availHeight || screen.height,
    };
    const geometry = resolvePipelineWindowGeometry(
      graphWindowPreset,
      avail,
      loadPipelineWindowGeometry(window.localStorage),
    );
    const popup = window.open(
      buildPipelineGraphWindowUrl(window.location.href, sessionId),
      PIPELINE_WINDOW_NAME,
      pipelineWindowFeatures(geometry),
    );
    if (!popup) {
      setStatus(t('graph.pipeline.popupBlocked'));
      return;
    }
    graphWindowRef.current = popup;
    lastEchoedSliceJsonRef.current = null;
    graphWindowOpenRef.current = true;
    setGraphWindowOpen(true);
    setStatus(t('graph.pipeline.windowOpened'));
    popup.focus();
  };

  const focusGraphWindow = () => {
    graphWindowRef.current?.focus();
  };

  const closeGraphWindow = () => {
    graphWindowRef.current?.close();
    graphWindowOpenRef.current = false;
    setGraphWindowOpen(false);
  };

  const changeGraphWindowPreset = (preset: PipelineWindowPreset) => {
    setGraphWindowPreset(preset);
    if (typeof window !== 'undefined') savePipelineWindowPreset(window.localStorage, preset);
  };

  // 分岐F (S5): WebGPU route coverage for the current graph,
  // attributed per node with reasons. Pure analysis — the
  // configuration always saves; this only surfaces what
  // would be disabled on the WebGPU route and why.
  const webgpuCoverage = React.useMemo(() => analyzePipelineWebGpuCoverage(graph, {
    names: config.gpgpuAttrNames,
    names2: config.gpgpuAttrNames2,
    groupDefs: parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
    attrDynamicActive: (
      (config.gpgpuAttrDynEnabled && normalizeAttrExprs(config.gpgpuAttrExprs).some((e) => e.trim().length > 0))
      || (config.gpgpuAttrFeedbackEnabled && normalizeAttrExprs(config.gpgpuAttrExprs).some((e) => e.trim().length > 0))
      || (config.gpgpuAttrChainEnabled && normalizeAttrExprs(config.gpgpuAttrChainExprs).some((e) => e.trim().length > 0))
    ),
  }), [graph, config.gpgpuAttrNames, config.gpgpuAttrNames2, config.gpgpuGroupsData,
    config.gpgpuAttrDynEnabled, config.gpgpuAttrFeedbackEnabled, config.gpgpuAttrChainEnabled,
    config.gpgpuAttrExprs, config.gpgpuAttrChainExprs]);
  const webgpuDisabled = webgpuCoverage.nodes.filter((n) => n.disabled || n.reasons.length > 0);

  /** One save path for both views: S3's graph save, or a refusal message. */
  const commit = (next: PipelineGraph, message: string) => {
    const result = savePipelineGraphToConfig(next, {
      attrNames: config.gpgpuAttrNames,
      attrNames2: config.gpgpuAttrNames2,
      attrExprs: config.gpgpuAttrExprs,
      namedLists: parseNamedLists(config.gpgpuNamedLists),
      namedTrees: parseNamedTrees(config.gpgpuNamedLists),
    });
    if (!result.ok || !result.patch) {
      setStatus(t('graph.pipeline.saveFailed', { reason: result.reason ?? 'invalid-graph' }));
      return;
    }
    loadedFromRef.current = {
      gpgpuPipelineGraph: result.patch.gpgpuPipelineGraph,
      gpgpuParticleRulesLive: result.patch.gpgpuParticleRulesLive,
      gpgpuForceOrder: result.patch.gpgpuForceOrder,
    };
    setGraph(next);
    write('gpgpuPipelineGraph', result.patch.gpgpuPipelineGraph);
    write('gpgpuParticleRulesLive', result.patch.gpgpuParticleRulesLive);
    write('gpgpuForceOrder', result.patch.gpgpuForceOrder);
    // Slot claims ride the same save (pipelinePersist's
    // slot discipline): the attribute keys are written
    // only when the patch carries them — a graph without
    // channel writes never touches the attribute surface.
    if (result.patch.gpgpuAttrNames) write('gpgpuAttrNames', result.patch.gpgpuAttrNames);
    if (result.patch.gpgpuAttrExprs) write('gpgpuAttrExprs', result.patch.gpgpuAttrExprs);
    setStatus(message + slotStatusNote(result.slots));
  };

  const projection = React.useMemo(
    () => projectPipelineCanvas(graph, openBoxes),
    [graph, openBoxes],
  );
  const positions = React.useMemo(
    () => layoutPipelineCanvasNodes(projection, layout),
    [projection, layout],
  );
  const rows = React.useMemo(() => pipelineColumnRows(graph), [graph]);
  const selected: PipelineGraphNode | null = React.useMemo(
    () => graph.nodes.find((n) => n.id === selectedId) ?? null,
    [graph, selectedId],
  );

  // -- canvas geometry ---------------------------------------------------------
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const canvasPoint = (event: { clientX: number; clientY: number }) => {
    const el = canvasRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return { x: event.clientX - rect.left + el.scrollLeft, y: event.clientY - rect.top + el.scrollTop };
  };
  const [dragNode, setDragNode] = React.useState<{ id: string; dx: number; dy: number } | null>(null);
  const [wireDrag, setWireDrag] = React.useState<{ wire: WireStart; x: number; y: number } | null>(null);

  const portPos = (nodeId: string, direction: 'input' | 'output', index: number) => {
    const p = positions[nodeId] ?? { x: 12, y: 12 };
    return direction === 'output'
      ? { x: p.x + NODE_W, y: p.y + 30 + index * 16 }
      : { x: p.x, y: p.y + 30 + index * 16 };
  };
  const wirePath = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const bend = Math.max(30, Math.abs(to.x - from.x) / 2);
    return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`;
  };

  React.useEffect(() => {
    if (!dragNode && !wireDrag) return;
    const onMove = (event: PointerEvent) => {
      const point = canvasPoint(event);
      if (dragNode) {
        persistLayout({
          ...layout,
          [dragNode.id]: { x: Math.max(0, point.x - dragNode.dx), y: Math.max(0, point.y - dragNode.dy) },
        });
      }
      if (wireDrag) setWireDrag({ ...wireDrag, x: point.x, y: point.y });
    };
    const onUp = (event: PointerEvent) => {
      if (wireDrag) {
        const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-pipeline-input]');
        if (hit) {
          const wire: Wire = {
            ...wireDrag.wire,
            to: hit.getAttribute('data-node') ?? '',
            toPort: hit.getAttribute('data-port') ?? undefined,
          };
          attemptWire(wire);
        }
      }
      setDragNode(null);
      setWireDrag(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragNode, wireDrag, graph, layout]);

  // -- editing actions -----------------------------------------------------------
  const attemptWire = (wire: Wire) => {
    if (isPublicLibrary) return;
    const result = connectPipelineNodes(graph, wire);
    if (result.ok) {
      setPending(null);
      commit(result.graph, t('graph.pipeline.wired'));
      return;
    }
    if (result.proposal) {
      setPending({ proposal: result.proposal, wire });
      setStatus(t('graph.pipeline.typeMismatch'));
      return;
    }
    setPending(null);
    setStatus(t('graph.pipeline.wireFailed', { reason: result.reason }));
  };

  const acceptProposal = () => {
    if (!pending) return;
    const next = applyPipelineConversionForWire(graph, pending.wire, pending.proposal);
    if (!next) {
      setStatus(t('graph.pipeline.proposalFailed'));
      return;
    }
    setPending(null);
    commit(next, t('graph.pipeline.conversionInserted'));
  };

  const handleAdd = () => {
    const params = paletteKind === 'force-chunk'
      ? { chunk: GPGPU_FORCE_CHUNK_NAMES.find((name) => !graph.nodes.some((n) => n.params?.chunk === name)) ?? 'wind' }
      : paletteKind === 'expression'
        ? { expr: '' }
        : undefined;
    const result = addPipelineNode(graph, paletteKind, params ? { params } : undefined);
    if (!result) {
      setStatus(t('graph.pipeline.nodeAddFailed'));
      return;
    }
    setSelectedId(result.node.id);
    commit(result.graph, t('graph.pipeline.nodeAdded', { label: result.node.label }));
  };

  // -- group assets (node bundle, reuse grammar) -----------------------------
  // Reuse is by copy: importing inserts a cluster node with
  // a deep copy of the asset's subgraph plus a provenance
  // note; saving reads the selected cluster's embedded
  // graph into the asset document (same name = version +1).
  const groupAssets = React.useMemo(
    () => parseGroupAssets(config.gpgpuPipelineGroupAssets).assets,
    [config.gpgpuPipelineGroupAssets],
  );

  const handleSaveAsset = () => {
    const name = assetName.trim();
    if (!selected || selected.kind !== 'cluster') {
      setStatus(t('graph.pipeline.assetOnlyCluster'));
      return;
    }
    if (!name) {
      setStatus(t('graph.pipeline.assetNameRequired'));
      return;
    }
    const body = groupAssetGraphOfNode(selected);
    if (!body) {
      setStatus(t('graph.pipeline.assetNoSubgraph'));
      return;
    }
    const next = upsertGroupAsset(parseGroupAssets(config.gpgpuPipelineGroupAssets), name, body);
    if (!next) {
      setStatus(t('graph.pipeline.assetSaveFailed'));
      return;
    }
    write('gpgpuPipelineGroupAssets', serializeGroupAssets(next));
    const saved = next.assets.find((a) => a.name === name);
    setStatus(t('graph.pipeline.assetSaved', { name, version: saved?.version ?? 1 }));
  };

  const handleImportAsset = () => {
    const asset = groupAssets.find((a) => a.name === assetPick) ?? groupAssets[0];
    if (!asset) {
      setStatus(t('graph.pipeline.assetNoneToImport'));
      return;
    }
    const result = instantiateGroupAsset(graph, asset);
    if (!result) {
      setStatus(t('graph.pipeline.assetImportFailed'));
      return;
    }
    setSelectedId(result.node.id);
    commit(result.graph, t('graph.pipeline.assetImported', { name: asset.name, version: asset.version }));
  };

  const handleRemoveAsset = () => {
    const asset = groupAssets.find((a) => a.name === assetPick) ?? groupAssets[0];
    if (!asset) return;
    const next = removeGroupAsset(parseGroupAssets(config.gpgpuPipelineGroupAssets), asset.name);
    write('gpgpuPipelineGroupAssets', serializeGroupAssets(next));
    setStatus(t('graph.pipeline.assetRemoved', { name: asset.name }));
  };

  const handleRemove = (nodeId: string) => {
    const next = removePipelineNode(graph, nodeId);
    if (!next) return;
    setOpenBoxes(openBoxes.filter((id) => id !== nodeId));
    if (selectedId === nodeId) setSelectedId(null);
    commit(next, t('graph.pipeline.nodeRemoved'));
  };

  const handleToggle = (node: PipelineGraphNode) => {
    const next = setPipelineNodeEnabled(graph, node.id, !node.enabled);
    if (next) commit(next, node.enabled ? t('graph.pipeline.nodeDisabled', { label: node.label }) : t('graph.pipeline.nodeEnabled', { label: node.label }));
  };

  const handleMoveRow = (nodeId: string, delta: -1 | 1) => {
    const next = movePipelineColumnRow(graph, nodeId, delta);
    if (next) commit(next, t('graph.pipeline.rowOrderChanged'));
  };

  const toggleBox = (boxId: string, open: boolean) => {
    setOpenBoxes(open ? [...openBoxes, boxId] : openBoxes.filter((id) => id !== boxId));
  };

  const isFragmentNode = (node: PipelineGraphNode): string | null => {
    for (const boxId of openBoxes) {
      if (node.id === `${boxId}:cond` || node.id === `${boxId}:action`) return boxId;
    }
    return null;
  };

  const baseCanvasHeight = canvasHeightProp ?? 430;
  const canvasHeight = Math.max(
    baseCanvasHeight,
    ...projection.nodes.map((n) => (positions[n.id]?.y ?? 0) + 130),
  );

  const buttonClass = 'px-3 py-1 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30';
  const smallButtonClass = 'px-2 py-0.5 rounded bg-white/10 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/20 disabled:opacity-30';

  return (
    <section>
      <SectionTitle icon={<Workflow size={12} />}>{t('graph.pipeline.title')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('graph.pipeline.description')}
      </p>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button onClick={() => setView('canvas')}
          className={view === 'canvas' ? 'px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest' : buttonClass}>
          {t('graph.pipeline.viewCanvas')}
        </button>
        <button onClick={() => setView('column')}
          className={view === 'column' ? 'px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest' : buttonClass}>
          {t('graph.pipeline.viewColumn')}
        </button>
        <span className="text-[10px] text-white/40">
          {t('graph.pipeline.countSummary', { nodes: graph.nodes.length, edges: graph.edges.length })}
          {graph.nodes.length === 0 ? t('graph.pipeline.countUnused') : ''}
        </span>
        {(() => {
          // WP28 stage 2: read-only summary of the group tree
          // (display only — authoring lives in the graph window).
          const defs = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
          if (defs.length === 0 || !defs.some((d) => d.parentId !== undefined)) return null;
          const summary = groupTreeSummary(defs);
          return (
            <span className="text-[10px] text-white/40">
              {t('graph.pipeline.groupTreeSummary', { roots: summary.roots, depth: summary.depth, maxChildren: summary.maxChildren })}
            </span>
          );
        })()}
        {(() => {
          // WP28 stage 3: read-only summary of the group
          // aggregate supply state (display only).
          const aggCount = graph.nodes.filter((n) => n.kind === 'group-aggregate').length;
          if (aggCount === 0) return null;
          return (
            <span className="text-[10px] text-white/40">
              {t('graph.pipeline.aggregateSupply', { count: aggCount })}
            </span>
          );
        })()}
        {!embeddedInGraphWindow && (
          <>
            <span className="flex-1" />
            <select value={graphWindowPreset} onChange={(event) => changeGraphWindowPreset(event.target.value as PipelineWindowPreset)}
              disabled={graphWindowOpen} aria-label={t('graph.pipeline.windowPresetAria')}
              className="rounded border border-white/15 bg-neutral-900 px-2 py-1 text-[10px] text-white/80 disabled:opacity-40">
              <option value="last" className="bg-neutral-900">{t('graph.pipeline.windowPresetLast')}</option>
              <option value="right-half" className="bg-neutral-900">{t('graph.pipeline.windowPresetRight')}</option>
              <option value="left-half" className="bg-neutral-900">{t('graph.pipeline.windowPresetLeft')}</option>
              <option value="full" className="bg-neutral-900">{t('graph.pipeline.windowPresetFull')}</option>
            </select>
            <button onClick={openGraphWindow} className={buttonClass}>{t('graph.pipeline.openWindow')}</button>
          </>
        )}
      </div>

      {graphWindowOpen ? (
        <div className="rounded border border-white/20 bg-white/5 px-4 py-3">
          <p className="text-[12px] font-bold text-white/90">{t('graph.pipeline.windowOpenTitle')}</p>
          <p className="mt-1 text-[11px] leading-relaxed text-white/55">
            {t('graph.pipeline.windowOpenNote')}
          </p>
          <div className="mt-2 flex gap-2">
            <button onClick={focusGraphWindow} className={buttonClass}>{t('graph.pipeline.focusWindow')}</button>
            <button onClick={closeGraphWindow} className={buttonClass}>{t('graph.pipeline.closeWindow')}</button>
          </div>
        </div>
      ) : view === 'canvas' ? (
        <div>
          <div
            ref={canvasRef}
            className="relative overflow-auto rounded border border-white/10 bg-black/30"
            style={{ height: baseCanvasHeight, backgroundImage: 'radial-gradient(rgba(255,255,255,0.07) 1px, transparent 1px)', backgroundSize: '18px 18px' }}
          >
            <svg className="pointer-events-none absolute left-0 top-0" width={1200} height={canvasHeight}>
              {projection.edges.filter((e) => e.kind === 'data').map((edge) => {
                const fromNode = projection.nodes.find((n) => n.id === edge.from);
                const toNode = projection.nodes.find((n) => n.id === edge.to);
                if (!fromNode || !toNode) return null;
                const fromDef = pipelineNodeDefinition(fromNode.kind);
                const toDef = pipelineNodeDefinition(toNode.kind);
                const fromIndex = Math.max(0, fromDef?.outputs.findIndex((p) => p.name === edge.fromPort) ?? 0);
                const toIndex = Math.max(0, toDef?.inputs.findIndex((p) => p.name === edge.toPort) ?? 0);
                return (
                  <path key={edge.id} d={wirePath(portPos(edge.from, 'output', fromIndex), portPos(edge.to, 'input', toIndex))}
                    fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth={1.2} />
                );
              })}
              {wireDrag && (
                <line x1={portPos(wireDrag.wire.from, 'output', 0).x} y1={portPos(wireDrag.wire.from, 'output', 0).y}
                  x2={wireDrag.x} y2={wireDrag.y} stroke="#fff" strokeWidth={1.2} strokeDasharray="4 3" />
              )}
            </svg>
            {projection.nodes.map((node) => {
              const def = pipelineNodeDefinition(node.kind);
              if (!def) return null;
              const p = positions[node.id] ?? { x: 12, y: 12 };
              const fragmentOf = isFragmentNode(node);
              const isBox = node.kind === 'rule-box';
              const dimmed = !node.enabled || node.dangling === true;
              return (
                <div
                  key={node.id}
                  className={`absolute rounded border bg-neutral-900/95 shadow ${selectedId === node.id ? 'border-white' : 'border-white/25'}`}
                  style={{ left: p.x, top: p.y, width: NODE_W, opacity: dimmed ? 0.5 : 1 }}
                  onClick={() => { if (!fragmentOf) setSelectedId(node.id); }}
                >
                  <div
                    className="flex cursor-move items-center justify-between px-2 py-1"
                    onPointerDown={(event) => {
                      if ((event.target as HTMLElement).closest('button')) return;
                      const point = canvasPoint(event);
                      setDragNode({ id: node.id, dx: point.x - p.x, dy: point.y - p.y });
                    }}
                  >
                    <span className="text-[9px] font-bold uppercase tracking-wider text-white/85">
                      {KIND_BADGE[node.kind] ?? node.kind}
                    </span>
                    <span className="flex items-center gap-1">
                      {isBox && (
                        <button onClick={() => toggleBox(node.id, true)} disabled={isPublicLibrary}
                          className="px-1 py-0.5 text-[8px] rounded bg-white/10 text-white/60">{t('graph.pipeline.openBox')}</button>
                      )}
                      {fragmentOf && (
                        <button onClick={() => toggleBox(fragmentOf, false)}
                          className="px-1 py-0.5 text-[8px] rounded bg-white text-black font-bold">{t('graph.pipeline.closeFragment')}</button>
                      )}
                      {!fragmentOf && (
                        <>
                          <button onClick={() => handleToggle(node)} disabled={isPublicLibrary}
                            className="px-1 py-0.5 text-[8px] rounded bg-white/10 text-white/60">
                            {node.enabled ? t('graph.pipeline.disable') : t('graph.pipeline.enable')}
                          </button>
                          <button onClick={() => handleRemove(node.id)} disabled={isPublicLibrary}
                            className="px-1 py-0.5 text-[8px] rounded bg-white/10 text-white/60">✕</button>
                        </>
                      )}
                    </span>
                  </div>
                  <div className="px-2 pb-1 text-[10px] text-white/90">
                    {node.label.length > 26 ? `${node.label.slice(0, 26)}…` : node.label}
                  </div>
                  <div className="relative px-2 pb-2">
                    {def.inputs.map((port, i) => (
                      <div key={port.name} className="flex items-center gap-1 text-[9px] text-white/45">
                        <span
                          data-pipeline-input
                          data-node={node.id}
                          data-port={port.name}
                          className="absolute h-3 w-3 rounded-full border border-black bg-white/80"
                          style={{ left: -7, top: 24 + i * 16 }}
                        />
                        <span>{port.name}</span>
                        <span className="text-white/30">{port.type}</span>
                      </div>
                    ))}
                    {def.outputs.map((port, i) => (
                      <div key={port.name} className="flex items-center justify-end gap-1 text-[9px] text-white/45">
                        <span>{port.name}</span>
                        <span className="text-white/30">{port.type}</span>
                        <button
                          aria-label={`output ${node.id}.${port.name}`}
                          disabled={isPublicLibrary || Boolean(fragmentOf)}
                          onPointerDown={(event) => {
                            event.preventDefault();
                            const point = canvasPoint(event);
                            setWireDrag({ wire: { from: node.id, fromPort: port.name }, x: point.x, y: point.y });
                          }}
                          className="absolute h-3 w-3 cursor-crosshair rounded-full border border-black bg-white"
                          style={{ right: -7, top: 24 + i * 16 }}
                        />
                      </div>
                    ))}
                    {def.inputs.length === 0 && def.outputs.length === 0 && (
                      <div className="text-[9px] text-white/35">{t('graph.pipeline.noPorts')}</div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1">
            <select value={paletteKind} onChange={(event) => setPaletteKind(event.target.value)}
              disabled={isPublicLibrary} aria-label={t('graph.pipeline.paletteKindAria')}
              className="rounded border border-white/15 bg-neutral-900 px-2 py-1 text-[10px] text-white/80">
              {pipelinePaletteKinds().map((kind) => (
                <option key={kind} value={kind} className="bg-neutral-900">
                  {KIND_BADGE[kind] ?? kind}{t('graph.pipeline.kindOptionSuffix', { kind })}
                </option>
              ))}
            </select>
            <button onClick={handleAdd} disabled={isPublicLibrary} className={smallButtonClass}>{t('graph.pipeline.addNode')}</button>
            <button onClick={() => { persistLayout({}); }} className={smallButtonClass}>{t('graph.pipeline.autoLayout')}</button>
            <span className="text-[9px] text-white/40">{t('graph.pipeline.wiringHint')}</span>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1">
            <span className="text-[10px] text-white/60">{t('graph.pipeline.groupAssetsLabel')}</span>
            <select value={assetPick || groupAssets[0]?.name || ''} onChange={(event) => setAssetPick(event.target.value)}
              disabled={isPublicLibrary || groupAssets.length === 0} aria-label={t('graph.pipeline.importAssetAria')}
              className="rounded border border-white/15 bg-neutral-900 px-2 py-1 text-[10px] text-white/80 disabled:opacity-40">
              {groupAssets.map((asset) => (
                <option key={asset.name} value={asset.name} className="bg-neutral-900">
                  {t('graph.pipeline.assetOption', { name: asset.name, version: asset.version })}
                </option>
              ))}
            </select>
            <button onClick={handleImportAsset} disabled={isPublicLibrary || groupAssets.length === 0} className={smallButtonClass}>{t('graph.pipeline.import')}</button>
            <button onClick={handleRemoveAsset} disabled={isPublicLibrary || groupAssets.length === 0} className={smallButtonClass}>{t('graph.pipeline.removeAsset')}</button>
            <input type="text" value={assetName} onChange={(event) => setAssetName(event.target.value)}
              placeholder={t('graph.pipeline.assetNamePlaceholder')} aria-label={t('graph.pipeline.assetNameAria')} disabled={isPublicLibrary}
              className="w-28 rounded border border-white/15 bg-neutral-900 px-2 py-1 text-[10px] text-white/80 disabled:opacity-40" />
            <button onClick={handleSaveAsset} disabled={isPublicLibrary || !selected || selected.kind !== 'cluster'} className={smallButtonClass}>{t('graph.pipeline.saveAsAsset')}</button>
            <span className="text-[9px] text-white/40">{t('graph.pipeline.importNote')}</span>
          </div>

          {graph.edges.length > 0 && (
            <div className="mt-3 flex flex-col gap-1">
              {graph.edges.map((edge) => (
                <div key={edge.id} className="flex flex-wrap items-center gap-2 rounded border border-white/10 px-2 py-1">
                  <span className="text-[10px] text-white/70">
                    {edge.from}{edge.fromPort ? `.${edge.fromPort}` : ''} → {edge.to}{edge.toPort ? `.${edge.toPort}` : ''}
                    <span className="ml-2 text-white/35">{edge.kind}</span>
                  </span>
                  <span className="flex-1" />
                  <button onClick={() => {
                    const next = disconnectPipelineEdge(graph, edge.id);
                    if (next) commit(next, t('graph.pipeline.disconnected'));
                  }} disabled={isPublicLibrary} className={smallButtonClass}>{t('graph.pipeline.disconnect')}</button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div>
            <p className="text-[10px] uppercase tracking-widest text-white/40 mb-2">{t('graph.pipeline.rulesHeading')}</p>
            {rows.rules.length === 0 && <p className="text-[11px] text-white/35">{t('graph.pipeline.noRules')}</p>}
            {rows.rules.map((node, i) => (
              <div key={node.id} className="flex items-center gap-2 rounded border border-white/10 px-2 py-1.5 mb-1">
                <span className="text-[10px] text-white/35">{i + 1}</span>
                <span className="text-[11px] text-white/85">{node.label}</span>
                <span className="text-[9px] text-white/30">{KIND_BADGE[node.kind] ?? node.kind}</span>
                <span className="flex-1" />
                <button onClick={() => handleMoveRow(node.id, -1)} disabled={isPublicLibrary || i === 0} className={smallButtonClass}>▲</button>
                <button onClick={() => handleMoveRow(node.id, 1)} disabled={isPublicLibrary || i === rows.rules.length - 1} className={smallButtonClass}>▼</button>
                <button onClick={() => handleToggle(node)} disabled={isPublicLibrary} className={smallButtonClass}>{node.enabled ? t('graph.pipeline.disable') : t('graph.pipeline.enable')}</button>
                <button onClick={() => handleRemove(node.id)} disabled={isPublicLibrary} className={smallButtonClass}>{t('settings.delete')}</button>
              </div>
            ))}
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-widest text-white/40 mb-2">{t('graph.pipeline.forcesHeading')}</p>
            {rows.forces.length === 0 && <p className="text-[11px] text-white/35">{t('graph.pipeline.noForces')}</p>}
            {rows.forces.map((node, i) => (
              <div key={node.id} className="flex items-center gap-2 rounded border border-white/10 px-2 py-1.5 mb-1">
                <span className="text-[10px] text-white/35">{i + 1}</span>
                <span className="text-[11px] text-white/85">{String(node.params?.chunk ?? node.label)}</span>
                <span className="flex-1" />
                <button onClick={() => handleMoveRow(node.id, -1)} disabled={isPublicLibrary || i === 0} className={smallButtonClass}>▲</button>
                <button onClick={() => handleMoveRow(node.id, 1)} disabled={isPublicLibrary || i === rows.forces.length - 1} className={smallButtonClass}>▼</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {!graphWindowOpen && graph.nodes.length > 0 && webgpuDisabled.length > 0 && (
        <div className="mt-3 rounded border border-white/20 bg-white/5 px-3 py-2">
          <p className="text-[11px] font-bold text-white/90">
            {t('graph.pipeline.webgpuNoticeTitle')}
          </p>
          {webgpuDisabled.map((n) => (
            <p key={n.nodeId} className="text-[11px] leading-relaxed text-white/60">
              {n.ruleId ?? n.nodeId}: {n.reasons.map((r) => r.message).join(' ')}
            </p>
          ))}
        </div>
      )}

      {!graphWindowOpen && pending && (
        <div className="mt-3 rounded border-2 border-white/50 bg-white/5 px-3 py-2">
          <p className="text-[11px] font-bold text-white/90">{t('graph.pipeline.proposalTitle')}</p>
          <p className="text-[11px] leading-relaxed text-white/60">
            {t('graph.pipeline.proposalBody', { from: pending.proposal.fromType, to: pending.proposal.toType, reason: pending.proposal.reason })}
          </p>
          <div className="flex gap-2 mt-2">
            <button onClick={acceptProposal} disabled={isPublicLibrary}
              className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30">
              {t('graph.pipeline.insertKinds', { kinds: pending.proposal.insertNodeKinds.map((k) => KIND_BADGE[k] ?? k).join(' → ') || t('graph.pipeline.conversionFallback') })}
            </button>
            <button onClick={() => setPending(null)} className={buttonClass}>{t('graph.pipeline.cancelProposal')}</button>
          </div>
        </div>
      )}

      {!graphWindowOpen && selected && (
        <div className="mt-3 rounded border border-white/10 px-3 py-2">
          <p className="text-[10px] uppercase tracking-widest text-white/40 mb-2">
            {t('graph.pipeline.selectedHeading', { kind: KIND_BADGE[selected.kind] ?? selected.kind, id: selected.id })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input type="text" value={selected.label} aria-label={t('graph.pipeline.nodeLabelAria')}
              disabled={isPublicLibrary}
              onChange={(event) => {
                const next = updatePipelineNode(graph, selected.id, { label: event.target.value });
                if (next) setGraph(next);
              }}
              onBlur={() => commit(graph, t('graph.pipeline.labelChanged'))}
              className="w-44 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            />
            {selected.kind === 'expression' && (
              <input type="text" value={String(selected.params?.expr ?? '')} aria-label={t('graph.pipeline.exprAria')}
                placeholder={t('graph.pipeline.exprPlaceholder')} disabled={isPublicLibrary}
                onChange={(event) => {
                  const next = updatePipelineNode(graph, selected.id, {
                    params: { ...(selected.params ?? {}), expr: event.target.value },
                  });
                  if (next) setGraph(next);
                }}
                onBlur={() => commit(graph, t('graph.pipeline.exprChanged'))}
                className="w-64 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
              />
            )}
            {selected.kind === 'force-chunk' && (
              <select value={String(selected.params?.chunk ?? '')} aria-label={t('graph.pipeline.forceChunkAria')}
                disabled={isPublicLibrary}
                onChange={(event) => {
                  const next = updatePipelineNode(graph, selected.id, {
                    params: { ...(selected.params ?? {}), chunk: event.target.value },
                  });
                  if (next) commit(next, t('graph.pipeline.forceChunkChanged'));
                }}
                className="rounded border border-white/15 bg-neutral-900 px-2 py-1 text-[10px] text-white/80">
                {GPGPU_FORCE_CHUNK_NAMES.map((name) => (
                  <option key={name} value={name} className="bg-neutral-900">{name}</option>
                ))}
              </select>
            )}
            {selected.kind === 'rule-box' && !openBoxes.includes(selected.id) && (
              <button onClick={() => toggleBox(selected.id, true)} className={smallButtonClass}>{t('graph.pipeline.openBoxButton')}</button>
            )}
            {selected.kind === 'rule-box' && openBoxes.includes(selected.id) && (
              <button onClick={() => toggleBox(selected.id, false)} className={smallButtonClass}>{t('graph.pipeline.closeBoxButton')}</button>
            )}
          </div>
        </div>
      )}

      {status && <p className="text-[11px] text-white/55 mt-3">{status}</p>}
    </section>
  );
};
