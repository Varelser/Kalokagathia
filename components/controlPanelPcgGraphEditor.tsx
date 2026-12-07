import React from 'react';

import type { ParticleConfig } from '../types';
import {
  PCG_DEFAULT_GRAPH,
  PCG_GRAPH_MAX_NODES,
  PCG_NODE_OPS,
  addPcgNode,
  removePcgNode,
  resolvePcgGraph,
  serializePcgGraph,
  type PcgNode,
  type PcgNodeKind,
} from '../lib/pcgGraph';
import { Toggle } from './controlPanelParts';
import type { UpdateConfig } from './controlPanelGlobalDisplayEffectsShared';
import { useT, type UiStringId } from '../lib/i18n';

/**
 * PCG rule graph editor (Phase 18 stage 3, 2nd step): a dedicated
 * minimal editor whose skeleton follows the Motion DAG editor
 * (node rows in execution order) but with NO free pin wiring —
 * the preceding-register reference IS the node order, so rows are
 * reordered with up/down buttons. The existing DagEditor and the
 * Motion DAG are not touched. Closed by default; while the graph
 * is disabled or untouched ('' = default graph) the scatter bake
 * is bit-identical to the legacy fixed-order pipeline.
 */

const KIND_LABEL_IDS: Record<PcgNode['kind'], UiStringId> = {
  sampler: 'graph.pcg.kindSampler',
  filter: 'graph.pcg.kindFilter',
  transformer: 'graph.pcg.kindTransformer',
};

const OP_LABEL_IDS: Record<string, UiStringId> = {
  candidates: 'graph.pcg.opCandidates',
  density: 'graph.pcg.opDensity',
  'height-band': 'graph.pcg.opHeightBand',
  slope: 'graph.pcg.opSlope',
  species: 'graph.pcg.opSpecies',
  'align-normal': 'graph.pcg.opAlignNormal',
};

export const PcgGraphEditorBlock: React.FC<{
  config: ParticleConfig;
  updateConfig: UpdateConfig;
}> = ({ config, updateConfig }) => {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  const [addKind, setAddKind] = React.useState<PcgNodeKind>('filter');
  const [addOp, setAddOp] = React.useState<string>(PCG_NODE_OPS.filter[0]);
  const nodes = resolvePcgGraph(config.gpgpuPcgGraphData);
  const isDefault = config.gpgpuPcgGraphData === '';
  const atMaxNodes = nodes.length >= PCG_GRAPH_MAX_NODES;
  const atMinNodes = nodes.length <= 1;

  const commit = (next: PcgNode[]) => {
    updateConfig('gpgpuPcgGraphData', serializePcgGraph(next));
  };
  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= nodes.length) return;
    const next = [...nodes];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    // Register references follow position: re-point each node's
    // input at the node directly before it (the default wiring),
    // so a reorder never leaves a forward reference behind.
    commit(next.map((n, i) => (i === 0 ? { ...n, input: undefined } : { ...n, input: next[i - 1].id })));
  };
  const toggleNode = (index: number) => {
    commit(nodes.map((n, i) => (i === index ? { ...n, enabled: !n.enabled } : n)));
  };
  const setParam = (index: number, key: 'attempts' | 'strength', value: number) => {
    commit(nodes.map((n, i) => (i === index ? { ...n, params: { ...n.params, [key]: value } } : n)));
  };
  const changeAddKind = (kind: PcgNodeKind) => {
    setAddKind(kind);
    setAddOp(PCG_NODE_OPS[kind][0]);
  };
  const addNode = () => {
    // addPcgNode validates the result; null = refused (cap reached
    // or unknown kind/op) and leaves the graph untouched.
    const next = addPcgNode(nodes, addKind, addOp);
    if (next) commit(next);
  };
  const removeNode = (index: number) => {
    // removePcgNode re-points inputs at the preceding node and
    // validates; null = refused (last node) and leaves it untouched.
    const next = removePcgNode(nodes, index);
    if (next) commit(next);
  };

  return (
    <div className="mt-2">
      <Toggle
        label={t('graph.pcg.toggleLabel')}
        value={config.gpgpuPcgGraphEnabled}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => updateConfig('gpgpuPcgGraphEnabled', v)}
      />
      {config.gpgpuPcgGraphEnabled && (
        <>
          <button
            type="button"
            className="mt-1 text-[9px] uppercase tracking-widest opacity-70 hover:opacity-100"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? t('graph.pcg.closeNodes') : t('graph.pcg.openNodes')}
          </button>
          {open && (
            <div className="mt-1 space-y-1">
              {nodes.map((node, index) => (
                <div key={node.id} className="rounded border border-white/10 px-2 py-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[9px]">
                      {index + 1}. {t(KIND_LABEL_IDS[node.kind])}: {OP_LABEL_IDS[node.op] ? t(OP_LABEL_IDS[node.op]) : node.op}
                      <span className="opacity-50">{t('graph.pcg.inputNote', { input: index === 0 ? t('graph.pcg.inputTerrain') : nodes[index - 1].id })}</span>
                    </span>
                    <span className="flex gap-1">
                      <button type="button" className="px-1 text-[9px] opacity-70 hover:opacity-100" onClick={() => move(index, -1)}>↑</button>
                      <button type="button" className="px-1 text-[9px] opacity-70 hover:opacity-100" onClick={() => move(index, 1)}>↓</button>
                      <button type="button" className="px-1 text-[9px] opacity-70 hover:opacity-100" onClick={() => toggleNode(index)}>
                        {node.enabled ? t('graph.pcg.enabled') : t('graph.pcg.disabled')}
                      </button>
                      <button
                        type="button"
                        className="px-1 text-[9px] opacity-70 hover:opacity-100 disabled:opacity-30"
                        disabled={atMinNodes}
                        title={atMinNodes ? t('graph.pcg.deleteTitleLast') : t('graph.pcg.deleteTitle')}
                        onClick={() => removeNode(index)}
                      >
                        {t('settings.delete')}
                      </button>
                    </span>
                  </div>
                  {node.kind === 'sampler' && (
                    <label className="mt-1 flex items-center gap-2 text-[9px] opacity-80">
                      {t('graph.pcg.attemptsLabel')}
                      <input
                        type="number" min={1} max={10} step={1}
                        value={node.params?.attempts ?? 5}
                        onChange={(e) => setParam(index, 'attempts', Math.round(Number(e.target.value) || 5))}
                        className="w-14 bg-white/10 px-1"
                      />
                    </label>
                  )}
                  {(node.kind === 'filter' || node.op === 'align-normal') && (
                    <label className="mt-1 flex items-center gap-2 text-[9px] opacity-80">
                      {t('graph.pcg.strengthLabel')}
                      <input
                        type="number" min={0} max={1} step={0.05}
                        value={node.params?.strength ?? 1}
                        onChange={(e) => setParam(index, 'strength', Number(e.target.value))}
                        className="w-14 bg-white/10 px-1"
                      />
                    </label>
                  )}
                </div>
              ))}
              <div className="rounded border border-white/10 px-2 py-1">
                <div className="flex flex-wrap items-center gap-2 text-[9px]">
                  <span className="opacity-80">{t('graph.pcg.addNodeLabel')}</span>
                  <select
                    value={addKind}
                    onChange={(e) => changeAddKind(e.target.value as PcgNodeKind)}
                    className="bg-white/10 px-1"
                    aria-label={t('graph.pcg.addKindAria')}
                  >
                    {(Object.keys(PCG_NODE_OPS) as PcgNodeKind[]).map((kind) => (
                      <option key={kind} value={kind}>{t(KIND_LABEL_IDS[kind])}</option>
                    ))}
                  </select>
                  <select
                    value={addOp}
                    onChange={(e) => setAddOp(e.target.value)}
                    className="bg-white/10 px-1"
                    aria-label={t('graph.pcg.addOpAria')}
                  >
                    {PCG_NODE_OPS[addKind].map((op) => (
                      <option key={op} value={op}>{OP_LABEL_IDS[op] ? t(OP_LABEL_IDS[op]) : op}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="px-1 opacity-70 hover:opacity-100 disabled:opacity-30"
                    disabled={atMaxNodes}
                    title={atMaxNodes ? t('graph.pcg.addTitleMax', { max: PCG_GRAPH_MAX_NODES }) : t('graph.pcg.addTitle')}
                    onClick={addNode}
                  >
                    {t('graph.pcg.add')}
                  </button>
                  <span className="opacity-50">{t('graph.pcg.nodeCount', { count: nodes.length, max: PCG_GRAPH_MAX_NODES })}</span>
                </div>
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                  {t('graph.pcg.addNote', { max: PCG_GRAPH_MAX_NODES })}
                </div>
              </div>
              <button
                type="button"
                className="text-[9px] opacity-70 hover:opacity-100"
                onClick={() => commit(PCG_DEFAULT_GRAPH.map((n) => ({ ...n })))}
              >
                {t('graph.pcg.resetDefault')}
              </button>
              <div className="text-[9px] leading-relaxed text-white/40">
                {isDefault
                  ? t('graph.pcg.stateDefault')
                  : t('graph.pcg.stateCustom')}
              </div>
            </div>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('graph.pcg.description')}
          </div>
        </>
      )}
    </div>
  );
};
